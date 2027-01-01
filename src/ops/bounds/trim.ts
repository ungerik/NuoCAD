// A face's edges in the parameters of its surface: where along an edge the surface is, with bounds, and whether a box of
// parameters belongs to the face.

import type { FaceNet, NetPiece } from "../../kernel/types.js";
import { exactly, hull, middle, jCosine, jSine, over, minus, plus, times, type Iv, type Jet } from "./interval.js";
import type { Box } from "./search.js";

const EPS = 2 ** -52;
type Two = readonly [Iv, Iv];
type Spot = readonly [number, number];
const wider = (a: number, b: number): Iv => plus([Math.min(a, b), Math.max(a, b)], [0, 0]);

/** The control numbers of a Bezier curve over a part of it. */
function part(c: number[], a: number, b: number): number[] {
  const p = c.length - 1, x = [...c];
  const left = (t: number) => { for (let r = 1; r <= p; r++) for (let i = p; i >= r; i--) x[i] = (1 - t) * x[i - 1]! + t * x[i]!; };
  const right = (t: number) => { for (let r = 1; r <= p; r++) for (let i = 0; i <= p - r; i++) x[i] = (1 - t) * x[i]! + t * x[i + 1]!; };
  if (Math.abs(b) >= Math.abs(1 - a)) left(b), right(a / b);
  else right(a), left((b - a) / (1 - a));
  return x;
}
/** What a polynomial takes on over a part of its range. */
function spread(c: number[], t: Iv, off = 0): Iv {
  const x = part(c, t[0], t[1]), slack = off + 16 * (c.length + 1) * EPS * Math.max(...c.map(Math.abs));
  return [Math.min(...x) - slack, Math.max(...x) + slack];
}
const change = (c: number[]): number[] => (c.length < 2 ? [0] : c.slice(1).map((x, i) => (x - c[i]!) * (c.length - 1)));

/** A piece at a share of its edge: u and v, and their derivatives by that share. */
function pieceAt(p: NetPiece, t: Iv): readonly [Jet, Jet] {
  const w = p.to - p.from, slack = (8 * EPS * (1 + Math.abs(p.from))) / w, s: Iv = [(t[0] - p.from) / w - slack, (t[1] - p.from) / w + slack];
  if (p.kind === "round") {
    const turn = p.end - p.start, a: Jet = { v: plus(exactly(p.start), times(s, exactly(turn))), d: [over(exactly(turn), exactly(w))] }, c = jCosine(a), n = jSine(a);
    return [0, 1].map((k) => ({
      v: plus(exactly(p.center[k]!), plus(times(exactly(p.x[k]!), c.v), times(exactly(p.y[k]!), n.v))),
      d: [plus(times(exactly(p.x[k]!), c.d[0]!), times(exactly(p.y[k]!), n.d[0]!))],
    })) as unknown as readonly [Jet, Jet];
  }
  const rational = p.weights.length > 0, ws = rational ? [...p.weights] : [];
  const weight = rational ? spread(ws, s) : exactly(1), faster = rational ? spread(change(ws), s, 8 * EPS * Math.max(...ws) * ws.length) : exactly(0);
  return [0, 1].map((k) => {
    const c = p.points.map((x, i) => x[k]! * (rational ? ws[i]! : 1)), top = Math.max(...c.map(Math.abs)), v = spread(c, s, rational ? EPS * top : 0), d = spread(change(c), s, 8 * EPS * top * c.length);
    const at = rational ? over(v, weight) : v;
    return { v: at, d: [over(rational ? over(minus(d, times(at, faster)), weight) : d, exactly(w))] };
  }) as unknown as readonly [Jet, Jet];
}

/** An edge on a face: u and v over a range of shares of the edge, from every piece the range meets. */
export function borderAt(pieces: readonly NetPiece[], t: Iv): { readonly u: Jet; readonly v: Jet; readonly smooth: boolean } {
  const hit = pieces.filter((p) => t[1] >= p.from && t[0] <= p.to), all = (hit.length ? hit : pieces).map((p) => pieceAt(p, [Math.max(t[0], p.from === 0 ? t[0] : p.from), Math.min(t[1], p.to === 1 ? t[1] : p.to)]));
  const [first, ...rest] = all as [readonly [Jet, Jet], ...(readonly [Jet, Jet])[]], both = (a: Jet, b: Jet): Jet => ({ v: hull(a.v, b.v), d: a.d.map((x, k) => hull(x, b.d[k]!)) });
  return { u: rest.reduce((a, b) => both(a, b[0]), first[0]), v: rest.reduce((a, b) => both(a, b[1]), first[1]), smooth: !rest.length };
}

/** In how many parts each piece of a border is looked at for what it passes. */
const PARTS = 32;
/** How often such a part is halved for a point near it. */
const HALVED = 16;

/** Whether boxes of a face's parameters lie in it: null where one of its edges has no exact form there. */
export function trimOf(net: FaceNet): ((box: Box) => "in" | "out" | "middle" | "edge") | null {
  if (net.borders.some((b) => !b.pieces.length)) return null;
  // Every part of an edge within a box, and the chord between its ends.
  interface Part { readonly p: NetPiece | null; readonly t: Iv; readonly box: Two; readonly a: Spot; readonly b: Spot; readonly straight: boolean }
  const partOf = (p: NetPiece, t: Iv, straight: boolean): Part => {
    const [u, v] = pieceAt(p, t), end = (x: number): Spot => { const [c, d] = pieceAt(p, [x, x]); return [middle(c.v), middle(d.v)]; };
    return { p, t, box: [u.v, v.v], a: end(t[0]), b: end(t[1]), straight };
  };
  const parts: Part[] = [], ends: Spot[] = [];
  // What closes the way from the end of one piece to the start of the next: by rounding they are not the same place, and an edge
  // that is a single place, as at a ball's pole, may be missing. Without it a line could pass between the two and count wrong.
  const close = (a: Spot, b: Spot) => { if (a[0] !== b[0] || a[1] !== b[1]) parts.push({ p: null, t: [0, 1], box: [wider(a[0], b[0]), wider(a[1], b[1])], a, b, straight: true }); };
  for (const border of net.borders) {
    let last: Spot | null = null;
    for (const p of [...border.pieces].sort((x, y) => x.from - y.from)) {
      const straight = p.kind === "bezier" && p.points.length === 2, n = straight ? 1 : PARTS, own = Array.from({ length: n }, (_, k) => partOf(p, [p.from + ((p.to - p.from) * k) / n, p.from + ((p.to - p.from) * (k + 1)) / n], straight));
      if (last) close(last, own[0]!.a); else ends.push(own[0]!.a);
      parts.push(...own);
      last = own[n - 1]!.b;
    }
    ends.push(last!);
  }
  // Edges follow each other where their ends are nearest.
  const pairs = ends.flatMap((a, i) => ends.slice(i + 1).map((b, k) => ({ i, k: i + 1 + k, off: Math.hypot(a[0] - b[0], a[1] - b[1]) }))).sort((x, y) => x.off - y.off), open = new Set(ends.keys());
  for (const { i, k } of pairs) if (open.has(i) && open.has(k)) { open.delete(i); open.delete(k); close(ends[i]!, ends[k]!); }
  const touch = (x: Two, u: Iv, v: Iv): boolean => x[0][0] <= u[1] && x[0][1] >= u[0] && x[1][0] <= v[1] && x[1][1] >= v[0];
  /** A straight edge that passes a box's corner region but not the box. */
  const clear = (p: Part, u: Iv, v: Iv): boolean => {
    if (!p.straight) return false;
    const nx = p.b[1] - p.a[1], ny = p.a[0] - p.b[0], d = [u[0], u[1]].flatMap((x) => [v[0], v[1]].map((y) => (x - p.a[0]) * nx + (y - p.a[1]) * ny)), slack = 1e-12 * (Math.abs(nx) + Math.abs(ny)) * (1 + Math.abs(p.a[0]) + Math.abs(p.a[1]));
    return Math.min(...d) > slack || Math.max(...d) < -slack;
  };
  /** Whether a line from a point along u crosses a part an odd number of times: its chord tells that of a point outside the
   *  part's box, and a part whose box the point is in is halved until it is. Null: too near the edge to tell. */
  const crosses = (x: Part, u: number, v: number, depth = 0): boolean | null => {
    if (touch(x.box, [u, u], [v, v]) && !clear(x, [u, u], [v, v])) {
      if (x.straight || depth >= HALVED) return null;
      const m = (x.t[0] + x.t[1]) / 2, one = crosses(partOf(x.p!, [x.t[0], m], false), u, v, depth + 1), two = crosses(partOf(x.p!, [m, x.t[1]], false), u, v, depth + 1);
      return one === null || two === null ? null : one !== two;
    }
    return x.a[1] > v !== x.b[1] > v && u < x.a[0] + ((v - x.a[1]) / (x.b[1] - x.a[1])) * (x.b[0] - x.a[0]);
  };
  const inside = (u: number, v: number): boolean | null => {
    let odd = false;
    for (const x of parts) { const c = crosses(x, u, v); if (c === null) return null; if (c) odd = !odd; }
    return odd;
  };
  return (box) => {
    const u = box[0]!, v = box[1]!, within = inside(middle(u), middle(v));
    if (within !== null && !parts.some((p) => touch(p.box, u, v) && !clear(p, u, v))) return within ? "in" : "out";
    return within ? "middle" : "edge";
  };
}
