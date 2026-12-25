// The region a wall of constant thickness covers along a chain of curves: the curves moved half the thickness to each
// side, lines and arcs exactly, free-form pieces as cubics within 0.1 µm. Where two curves meet at a corner the inner
// sides end where they cross and the outer ones run on to a mitre; an open chain ends square, a closed one gives a ring.
//
// A port of solidcraft crates/sketch/src/thin.rs (offset_seg, offset_freeform, side_path, run_crossing, refine_crossing,
// carrier_crossing, extended, chain_wall, outline_is_clean) at 0b976da3bc2406ccde5b057f049805e1a13a8ab6 (MIT OR
// Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md), for one chain with the same thickness to both sides.
// Upstream unites bands in the sketch where a chain's own two sides make no clean outline; here `bandParts` gives the
// bands, which the kernel unites.

import type { Profile, ProfileSegment, Vec2 } from "../kernel/types.js";
import { loopPolyline, signedArea } from "./profiles.js";
import { reversedSegment } from "./sheets.js";

/** Curve ends this close are one point. */
const MERGE_TOL = 1e-6;
/** A mitre longer than this many wall thicknesses is cut off straight. */
const MITRE_LIMIT = 4;
/** How far a cubic may stray from the exact offset, mm. */
const FIT_TOL = 1e-4;
/** Most cubics the offset of one Bézier piece is made of. */
const MAX_FIT_PIECES = 256;
/** Parts of an outline this close are not taken for clean, unless they are neighbours along it (within CLEAR_SKIP). */
const CLEAR_GAP = 1e-3, CLEAR_SKIP = 1e-2;
/** Most pairs of chords one outline's check compares. */
const MAX_CHECK_WORK = 4_000_000;
/** How close the chords lie that crossings are looked for with. */
const CROSS_TOL = 1e-5;
const TAU = 2 * Math.PI;

const add = (a: Vec2, b: Vec2, s = 1): Vec2 => [a[0] + s * b[0], a[1] + s * b[1]];
const sub = (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]];
const mix = (a: Vec2, b: Vec2, t: number): Vec2 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
const dist = (a: Vec2, b: Vec2): number => Math.hypot(a[0] - b[0], a[1] - b[1]);
const crossed = (a: Vec2, b: Vec2): number => a[0] * b[1] - a[1] * b[0];
const dot = (a: Vec2, b: Vec2): number => a[0] * b[0] + a[1] * b[1];
const left = (a: Vec2): Vec2 => [-a[1], a[0]];
const unit = (a: Vec2): Vec2 => {
  const l = Math.hypot(...a);
  if (!(l > 1e-300)) throw new RangeError("a wall curve has a point without a direction");
  return [a[0] / l, a[1] / l];
};

/** A piece of a side: a parameter from 0 to 1 runs along it. */
type Piece =
  | { readonly kind: "line"; readonly a: Vec2; readonly b: Vec2 }
  | { readonly kind: "arc"; readonly c: Vec2; readonly r: number; readonly start: number; readonly sweep: number }
  | { readonly kind: "bezier"; readonly p: readonly Vec2[]; readonly w?: readonly number[] };

/** A piece's point at `t` and its derivative there. */
function at(s: Piece, t: number): [Vec2, Vec2] {
  if (s.kind === "line") return [mix(s.a, s.b, t), sub(s.b, s.a)];
  if (s.kind === "arc") {
    const a = s.start + s.sweep * t, x = Math.cos(a), y = Math.sin(a);
    return [[s.c[0] + s.r * x, s.c[1] + s.r * y], [-s.r * s.sweep * y, s.r * s.sweep * x]];
  }
  let h = s.p.map((q, i): [number, number, number] => [q[0] * (s.w?.[i] ?? 1), q[1] * (s.w?.[i] ?? 1), s.w?.[i] ?? 1]);
  while (h.length > 2) h = h.slice(1).map((b, i) => [h[i]![0] + (b[0] - h[i]![0]) * t, h[i]![1] + (b[1] - h[i]![1]) * t, h[i]![2] + (b[2] - h[i]![2]) * t]);
  const [a, b] = [h[0]!, h[1]!], n = s.p.length - 1;
  const w = a[2] + (b[2] - a[2]) * t, p: Vec2 = [(a[0] + (b[0] - a[0]) * t) / w, (a[1] + (b[1] - a[1]) * t) / w], dw = n * (b[2] - a[2]);
  return [p, [(n * (b[0] - a[0]) - dw * p[0]) / w, (n * (b[1] - a[1]) - dw * p[1]) / w]];
}
const point = (s: Piece, t: number): Vec2 => at(s, t)[0];
const startOf = (s: Piece): Vec2 => (s.kind === "line" ? s.a : s.kind === "bezier" ? s.p[0]! : point(s, 0));
const endOf = (s: Piece): Vec2 => (s.kind === "line" ? s.b : s.kind === "bezier" ? s.p.at(-1)! : point(s, 1));

/** The part of `s` from `t0` to `t1`, on the line, circle or polynomial it is part of. */
function extended(s: Piece, t0: number, t1: number): Piece {
  if (t0 === 0 && t1 === 1) return s;
  if (s.kind === "line") return { kind: "line", a: mix(s.a, s.b, t0), b: mix(s.a, s.b, t1) };
  if (s.kind === "arc") return { ...s, start: s.start + s.sweep * t0, sweep: s.sweep * (t1 - t0) };
  // The blossom of a cubic (only the sides, which are cubics, are cut).
  const [p0, p1, p2, p3] = s.p as [Vec2, Vec2, Vec2, Vec2];
  const blossom = (u: number, v: number, w: number): Vec2 => {
    const q0 = mix(p0, p1, u), q1 = mix(p1, p2, u), q2 = mix(p2, p3, u);
    return mix(mix(q0, q1, v), mix(q1, q2, v), w);
  };
  return { kind: "bezier", p: [blossom(t0, t0, t0), blossom(t0, t0, t1), blossom(t0, t1, t1), blossom(t1, t1, t1)] };
}

/** `s` starting at `p`, a hair from where it starts: a line's end or a cubic's end with its handle moves, an arc's angle. */
function withStart(s: Piece, p: Vec2): Piece {
  if (s.kind === "line") return { ...s, a: p };
  if (s.kind === "arc") return s;
  return { ...s, p: [p, add(s.p[1]!, sub(p, s.p[0]!)), ...s.p.slice(2)] };
}
function withEnd(s: Piece, p: Vec2): Piece {
  if (s.kind === "line") return { ...s, b: p };
  if (s.kind === "arc") return s;
  return { ...s, p: [...s.p.slice(0, -2), add(s.p.at(-2)!, sub(p, s.p.at(-1)!)), p] };
}

/** Points along `s` whose chords stray at most `tol` from it, evenly spaced in its parameter. */
function polyline(s: Piece, tol: number): Vec2[] {
  let n = 1;
  if (s.kind === "arc") n = Math.ceil(Math.abs(s.sweep) / (2 * Math.acos(Math.max(0, 1 - tol / Math.max(s.r, tol)))) + 1e-9) || 1;
  else if (s.kind === "bezier") {
    // The chord error of n even steps is at most the largest second derivative over 8 n² (each step again checked at its
    // middle for a rational piece, whose bound is not exact).
    let bend = 0;
    for (let i = 0; i + 2 < s.p.length; i++) bend = Math.max(bend, Math.hypot(s.p[i]![0] - 2 * s.p[i + 1]![0] + s.p[i + 2]![0], s.p[i]![1] - 2 * s.p[i + 1]![1] + s.p[i + 2]![1]));
    const d = s.p.length - 1;
    n = Math.ceil(Math.sqrt((d * (d - 1) * bend * (s.w ? 4 : 1)) / (8 * tol))) || 1;
  }
  n = Math.min(n, 2000);
  return Array.from({ length: n + 1 }, (_, i) => (i === 0 ? startOf(s) : i === n ? endOf(s) : point(s, i / n)));
}
const lengthOf = (s: Piece): number => {
  if (s.kind === "line") return dist(s.a, s.b);
  if (s.kind === "arc") return s.r * Math.abs(s.sweep);
  const p = polyline(s, FIT_TOL);
  return p.slice(1).reduce((l, q, i) => l + dist(p[i]!, q), 0);
};

/** One curve piece of the chain, with the name of its curve and whether the chain runs it against the way it was drawn. */
interface Source { readonly piece: Piece; readonly id: string; readonly back: boolean }

/** The chain's curves piece by piece; a spline or an ellipse gives one for each of its Bézier pieces. */
function sources(chain: readonly ProfileSegment[], turned: readonly boolean[]): Source[] {
  return chain.flatMap((s, k): Source[] => {
    const own = (piece: Piece): Source => ({ piece, id: s.curveId, back: turned[k] ?? false });
    if (s.kind === "line") return [own({ kind: "line", a: s.from, b: s.to })];
    if (s.kind === "circle") return [own({ kind: "arc", c: s.center, r: s.r, start: 0, sweep: s.cw ? -TAU : TAU })];
    if (s.kind === "bezier") return s.pieces.map((p, i) => own({ kind: "bezier", p, ...(s.weights?.[i] ? { w: s.weights[i]! } : {}) }));
    const from = Math.atan2(s.from[1] - s.center[1], s.from[0] - s.center[0]), to = Math.atan2(s.to[1] - s.center[1], s.to[0] - s.center[0]);
    const turn = ((((s.ccw ? to - from : from - to) % TAU) + TAU) % TAU) || TAU;
    return [own({ kind: "arc", c: s.center, r: dist(s.from, s.center), start: from, sweep: s.ccw ? turn : -turn })];
  }).filter((s) => lengthOf(s.piece) > 1e-9);
}

/** A curve piece moved to its left by each of `ds` (to its right by a negative one): per distance its pieces, as many for
 *  each and from the same parts of the curve, or none where an arc is moved to its centre or past it. */
function offsets(s: Piece, ds: readonly number[]): Piece[][] {
  if (s.kind === "line") {
    const n = left(unit(sub(s.b, s.a)));
    return ds.map((d) => [{ kind: "line", a: add(s.a, n, d), b: add(s.b, n, d) }]);
  }
  if (s.kind === "arc") {
    return ds.map((d) => {
      const r = s.sweep > 0 ? s.r - d : s.r + d;
      return r <= 1e-6 ? [] : [{ ...s, r }];
    });
  }
  // The exact offset and its derivative: the curve's, scaled by 1 − dκ, which turns back where that reaches 0.
  const exact = (t: number, d: number): [Vec2, Vec2] => {
    const [p, d1] = at(s, t), speed = Math.hypot(...d1), h = 1e-6, t0 = Math.max(0, t - h), t1 = Math.min(1, t + h);
    const n = left(unit(d1)), turn = sub(at(s, t1)[1], at(s, t0)[1]);
    const kappa = crossed(d1, [turn[0] / (t1 - t0), turn[1] / (t1 - t0)]) / speed ** 3, k = 1 - d * kappa;
    if (!(k > 0.05)) throw new RangeError("the wall is thicker than the radius of a curve it follows");
    return [add(p, n, d), [d1[0] * k, d1[1] * k]];
  };
  for (const d of ds) for (let k = 0; k <= 64; k++) exact(k / 64, d);
  const out = ds.map((): Piece[] => []), stack: [number, number][] = [[0, 1]];
  while (stack.length) {
    const [t0, t1] = stack.pop()!, h = (t1 - t0) / 3;
    let error = 0;
    const fits = ds.map((d): Piece => {
      const [q0, v0] = exact(t0, d), [q1, v1] = exact(t1, d), cubic: Piece = { kind: "bezier", p: [q0, add(q0, v0, h), add(q1, v1, -h), q1] };
      for (let k = 1; k < 8; k++) error = Math.max(error, dist(point(cubic, k / 8), exact(t0 + ((t1 - t0) * k) / 8, d)[0]));
      return cubic;
    });
    if (error <= FIT_TOL || out[0]!.length + stack.length >= MAX_FIT_PIECES) {
      if (error > FIT_TOL * 10) throw new RangeError("could not follow a free-form wall curve closely enough");
      fits.forEach((f, i) => out[i]!.push(f));
    } else {
      const m = (t0 + t1) / 2;
      stack.push([m, t1], [t0, m]);
    }
  }
  return out;
}

/** Where `a` near `u` meets `b` near `w`, past their ends too, by Newton's method. */
function refined(a: Piece, b: Piece, u: number, w: number): [number, number, Vec2] | null {
  for (let i = 0; i < 50; i++) {
    const [p, da] = at(a, u), [q, db] = at(b, w), gap = sub(p, q), det = crossed(da, db);
    if (!(Math.abs(det) > 1e-14 * Math.hypot(...da) * Math.hypot(...db))) return null;
    const du = -crossed(gap, db) / det, dw = crossed(da, gap) / det;
    (u += du), (w += dw);
    if (!(Math.abs(u) < 1e6 && Math.abs(w) < 1e6)) return null;
    if (Math.abs(du) + Math.abs(dw) < 1e-15) break;
  }
  const p = point(a, u), q = point(b, w);
  return dist(p, q) <= 1e-9 * (1 + Math.hypot(...p)) ? [u, w, mix(p, q, 0.5)] : null;
}

const chordsCross = (a: Vec2, b: Vec2, c: Vec2, d: Vec2): boolean => {
  const side = (p: Vec2, q: Vec2, r: Vec2) => crossed(sub(q, p), sub(r, p));
  return side(c, d, a) * side(c, d, b) < 0 && side(a, b, c) * side(a, b, d) < 0;
};
function chordDistance(a: Vec2, b: Vec2, c: Vec2, d: Vec2): number {
  if (chordsCross(a, b, c, d)) return 0;
  const to = (p: Vec2, s: Vec2, e: Vec2) => {
    const v = sub(e, s), l = dot(v, v);
    return dist(p, add(s, v, l > 0 ? Math.min(1, Math.max(0, dot(sub(p, s), v) / l)) : 0));
  };
  return Math.min(to(a, c, d), to(b, c, d), to(c, a, b), to(d, a, b));
}

/** Where two pieces cross within their extents. `joint`: also from the end of `a` and the start of `b`, where offsets that
 *  meet at a slight angle cross closer together than their chords tell. */
function crossings(a: Piece, b: Piece, joint: boolean): [number, number, Vec2][] {
  const out: [number, number, Vec2][] = [];
  const look = (u0: number, w0: number) => {
    const r = refined(a, b, u0, w0);
    if (!r || ![r[0], r[1]].every((t) => t >= -1e-9 && t <= 1 + 1e-9) || out.some(([u, w]) => Math.abs(u - r[0]) <= 1e-9 && Math.abs(w - r[1]) <= 1e-9)) return;
    out.push([Math.min(1, Math.max(0, r[0])), Math.min(1, Math.max(0, r[1])), r[2]]);
  };
  if (joint) look(1, 0);
  const pa = polyline(a, CROSS_TOL), pb = polyline(b, CROSS_TOL);
  const [x0, x1, y0, y1] = [Math.min(...pb.map((p) => p[0])), Math.max(...pb.map((p) => p[0])), Math.min(...pb.map((p) => p[1])), Math.max(...pb.map((p) => p[1]))], g = 4 * CROSS_TOL;
  for (let i = 1; i < pa.length; i++) {
    const [p, q] = [pa[i - 1]!, pa[i]!];
    if (Math.min(p[0], q[0]) > x1 + g || Math.max(p[0], q[0]) < x0 - g || Math.min(p[1], q[1]) > y1 + g || Math.max(p[1], q[1]) < y0 - g) continue;
    for (let j = 1; j < pb.length; j++) {
      const [r, s] = [pb[j - 1]!, pb[j]!];
      if (chordDistance(p, q, r, s) > 2 * CROSS_TOL) continue;
      const dp = sub(q, p), dr = sub(s, r), den = crossed(dp, dr), ok = Math.abs(den) > 1e-12 * Math.hypot(...dp) * Math.hypot(...dr);
      const tp = ok ? Math.min(1, Math.max(0, crossed(sub(r, p), dr) / den)) : 0.5, tr = ok ? Math.min(1, Math.max(0, crossed(sub(r, p), dp) / den)) : 0.5;
      look((i - 1 + tp) / (pa.length - 1), (j - 1 + tr) / (pb.length - 1));
    }
  }
  return out;
}

interface Cut { readonly ia: number; readonly u: number; readonly ib: number; readonly w: number; readonly x: Vec2 }

/** Where run `a`, followed back from its end, and run `b`, followed on from its start, cross nearest their joint. */
function runCrossing(a: readonly Piece[], b: readonly Piece[]): Cut | null {
  let best: { cost: number; cut: Cut } | null = null, walkedA = 0;
  for (let ia = a.length - 1; ia >= 0 && !(best && best.cost <= walkedA); ia--) {
    const la = lengthOf(a[ia]!);
    let walkedB = 0;
    for (let ib = 0; ib < b.length && !(best && best.cost <= walkedA + walkedB); ib++) {
      const lb = lengthOf(b[ib]!);
      for (const [u, w, x] of crossings(a[ia]!, b[ib]!, ia === a.length - 1 && ib === 0)) {
        const cost = walkedA + (1 - u) * la + walkedB + w * lb;
        if (!best || cost < best.cost) best = { cost, cut: { ia, u, ib, w, x } };
      }
      walkedB += lb;
    }
    walkedA += la;
  }
  return best?.cut ?? null;
}

/** Where `a` run on past its end meets `b` run back past its start, when that is at the mitre point to within FIT_TOL. */
function carriersMeet(a: Piece, b: Piece, mitre: Vec2): [number, number, Vec2] | null {
  const pa = endOf(a), pb = startOf(b), la = dist(pa, mitre), lb = dist(pb, mitre), da = Math.hypot(...at(a, 1)[1]), db = Math.hypot(...at(b, 0)[1]);
  if (!(da > 1e-300 && db > 1e-300)) return null;
  const r = refined(a, b, 1 + la / da, -lb / db);
  if (!r) return null;
  const reach = (s: Piece) => (s.kind === "line" ? Infinity : s.kind === "arc" ? Math.min(1, Math.max(0, TAU / Math.abs(s.sweep) - 1)) : 1);
  const [u, w, x] = r, slack = 1e-12 * (1 + la + lb);
  const ok = u >= 1 - 1e-12 && u - 1 <= reach(a) && w <= 1e-12 && -w <= reach(b) && dist(x, mitre) <= FIT_TOL && dist(x, pa) <= 2 * la + slack && dist(x, pb) <= 2 * lb + slack;
  return ok ? [Math.max(u, 1), Math.min(w, 0), x] : null;
}

/** A piece of a side with the source it is an offset of; `leg` for a mitre's leg or the line across a sharp corner: at
 *  which end of the source, as the chain runs it. */
interface SidePiece { readonly piece: Piece; readonly of: number; readonly leg?: "first" | "last" }
interface Side { readonly pieces: readonly SidePiece[]; /** Whether a free-form run is cut short at a corner. */ readonly cutFree: boolean }

/** The side of a chain's wall `d` to its left, from each piece's offset; null when its runs do not make one. */
function sidePath(chain: readonly Source[], closed: boolean, runs: readonly (readonly Piece[])[], d: number): Side | null {
  const n = runs.length;
  type End = { t: number; to: Vec2 | null; leg: Piece | null };
  const heads = runs.map((): End => ({ t: 0, to: null, leg: null })), tails = runs.map((): End => ({ t: 1, to: null, leg: null })), cutAfter = runs.map(() => false);
  let cutFree = false;
  const free = (i: number) => chain[i]!.piece.kind === "bezier";
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const j = (i + 1) % n, a = runs[i]!.at(-1), b = runs[j]![0];
    if (!a || !b) {
      cutAfter[i] = true;
      continue;
    }
    const pa = endOf(a), pb = startOf(b), tail = tails[i]!, head = heads[j]!;
    if (dist(pa, pb) <= MERGE_TOL) {
      // Tangent: the two ends are made one point, a fitted end onto an exact one.
      if (i === j) continue;
      const to = a.kind === b.kind && a.kind !== "arc" ? mix(pa, pb, 0.5) : a.kind === "bezier" || b.kind === "arc" ? pb : pa;
      (tail.to = to), (head.to = to);
      continue;
    }
    const ta = unit(at(a, 1)[1]), tb = unit(at(b, 0)[1]), turn = crossed(ta, tb);
    if (i === j || !(Math.abs(turn) > 1e-9)) return null;
    if (d * turn > 0) {
      cutAfter[i] = true;
      cutFree ||= free(i) || free(j);
      continue;
    }
    const gap = sub(pb, pa), ahead = crossed(gap, tb) / turn, behind = crossed(gap, ta) / turn;
    if (!(ahead >= 0 && behind <= 0)) return null;
    const mitre = add(pa, ta, ahead);
    cutFree ||= free(i) || free(j);
    if (dist(mitre, endOf(chain[i]!.piece)) > MITRE_LIMIT * Math.abs(d)) {
      tail.leg = { kind: "line", a: pa, b: pb };
      continue;
    }
    const meet = carriersMeet(a, b, mitre);
    if (meet) {
      [tail.t, head.t, tail.to] = meet;
      head.to = tail.to;
      continue;
    }
    if (a.kind === "line") tail.to = mitre;
    else tail.leg = { kind: "line", a: pa, b: mitre };
    if (b.kind === "line") head.to = mitre;
    else head.leg = { kind: "line", a: mitre, b: pb };
  }
  const made = runs.map((run, i): SidePiece[] => {
    const head = heads[i]!, tail = tails[i]!, last = run.length - 1;
    const own = run.map((s, k): SidePiece => {
      let piece = extended(s, k === 0 ? head.t : 0, k === last ? tail.t : 1);
      if (k === 0 && head.to) piece = withStart(piece, head.to);
      if (k === last && tail.to) piece = withEnd(piece, tail.to);
      return { piece, of: i };
    });
    const leg = (piece: Piece, at: "first" | "last"): SidePiece => ({ piece, of: i, leg: at });
    return [...(head.leg ? [leg(head.leg, "first")] : []), ...own, ...(tail.leg ? [leg(tail.leg, "last")] : [])];
  });
  const pieces = made.map((m) => m.map((s) => s.piece));
  // The runs still in the side, and where two that follow each other are cut. A run the cuts at its two ends leave nothing
  // of goes, and its neighbours end where they cross each other.
  const alive = runs.flatMap((r, i) => (r.length ? [i] : []));
  const cuts = new Map<string, Cut>(), key = (i: number, j: number) => `${i} ${j}`;
  const joined = (i: number, j: number) => j === (i + 1) % n && (closed || j > i) && !cutAfter[i];
  const length = (i: number) => pieces[i]!.reduce((l, s) => l + lengthOf(s), 0);
  const extent = (k: number) => {
    const m = alive.length, i = alive[k]!;
    const before = closed || k > 0 ? cuts.get(key(alive[(k + m - 1) % m]!, i)) : undefined, after = closed || k + 1 < m ? cuts.get(key(i, alive[(k + 1) % m]!)) : undefined;
    return { first: before?.ib ?? 0, t0: before?.w ?? 0, from: before?.x, last: after?.ia ?? pieces[i]!.length - 1, t1: after?.u ?? 1, to: after?.x };
  };
  for (;;) {
    const m = alive.length;
    if (m === 0 || (m < n && m < 2) || (!closed && (alive[0] !== 0 || alive.at(-1) !== n - 1))) return null;
    let out = -1;
    for (let k = 0; k < (closed ? m : m - 1) && out < 0; k++) {
      const i = alive[k]!, j = alive[(k + 1) % m]!;
      if (joined(i, j) || cuts.has(key(i, j))) continue;
      if (i === j) return null;
      const cut = runCrossing(pieces[i]!, pieces[j]!);
      if (cut) cuts.set(key(i, j), cut);
      else out = length(i) <= length(j) ? i : j;
    }
    for (let k = 0; k < m && out < 0; k++) {
      const e = extent(k);
      if (e.first > e.last || (e.first === e.last && !(e.t0 < e.t1))) out = alive[k]!;
    }
    if (out < 0) break;
    alive.splice(alive.indexOf(out), 1);
  }
  const m = alive.length;
  // What a cut takes away has to fold back on itself: a loop that runs the way the side does is a pocket the wall would fill.
  for (let k = 0; k < (closed ? m : m - 1); k++) {
    const i = alive[k]!, j = alive[(k + 1) % m]!, cut = cuts.get(key(i, j));
    if (!cut) continue;
    const gone: Piece[] = [];
    if (cut.u < 1) gone.push(extended(pieces[i]![cut.ia]!, cut.u, 1));
    gone.push(...pieces[i]!.slice(cut.ia + 1));
    for (let b = (i + 1) % n; b !== j; b = (b + 1) % n) gone.push(...pieces[b]!);
    gone.push(...pieces[j]!.slice(0, cut.ib));
    if (cut.w > 0) gone.push(extended(pieces[j]![cut.ib]!, 0, cut.w));
    const ring = [cut.x, ...gone.flatMap((s) => polyline(s, FIT_TOL))];
    let area = 0, around = 0;
    ring.forEach((p, q) => {
      const next = ring[(q + 1) % ring.length]!;
      area += crossed(sub(p, cut.x), sub(next, cut.x)) / 2;
      around += dist(p, next);
    });
    if (!(area * Math.sign(d) <= 2 * FIT_TOL * around + 1e-12)) return null;
  }
  const out: SidePiece[] = [];
  for (let k = 0; k < m; k++) {
    const e = extent(k);
    let kept = made[alive[k]!]!.flatMap((s, q): SidePiece[] => (q < e.first || q > e.last ? [] : [{ ...s, piece: extended(s.piece, q === e.first ? e.t0 : 0, q === e.last ? e.t1 : 1) }]));
    const stub = (s: SidePiece) => lengthOf(s.piece) <= MERGE_TOL;
    if (kept.every(stub)) return null;
    const a = kept.findIndex((s) => !stub(s)), b = kept.length - [...kept].reverse().findIndex((s) => !stub(s));
    kept = kept.slice(a, b);
    if (e.from) kept[0] = { ...kept[0]!, piece: withStart(kept[0]!.piece, e.from) };
    if (e.to) kept[kept.length - 1] = { ...kept.at(-1)!, piece: withEnd(kept.at(-1)!.piece, e.to) };
    out.push(...kept);
  }
  return { pieces: out, cutFree };
}

/** Whether the wall's two sides are a sound outline: every offset keeps its distance from the chain, and no two parts
 *  of it cross or nearly touch. `loops` are the outline's, each a list of pieces. */
function clean(chain: readonly Source[], sides: readonly Side[], half: number, loops: readonly (readonly Piece[])[]): boolean {
  return keepsDistance(chain, sides, half) && apartFromItself(loops, CLEAR_GAP, MAX_CHECK_WORK);
}

/** Whether every offset of a wall keeps its distance from the chain. */
function keepsDistance(chain: readonly Source[], sides: readonly Side[], half: number): boolean {
  const lines = chain.map((s) => {
    const p = polyline(s.piece, FIT_TOL);
    return { p, x: [Math.min(...p.map((q) => q[0])), Math.max(...p.map((q) => q[0]))] as const, y: [Math.min(...p.map((q) => q[1])), Math.max(...p.map((q) => q[1]))] as const };
  });
  const least = half - 10 * FIT_TOL;
  if (least > 0) {
    for (const s of sides.flatMap((x) => x.pieces)) {
      if (s.leg) continue;
      for (const t of [0.1, 0.3, 0.5, 0.7, 0.9]) {
        const p = point(s.piece, t);
        for (const l of lines) {
          if (p[0] < l.x[0] - half || p[0] > l.x[1] + half || p[1] < l.y[0] - half || p[1] > l.y[1] + half) continue;
          for (let i = 1; i < l.p.length; i++) if (chordDistance(p, p, l.p[i - 1]!, l.p[i]!) < least) return false;
        }
      }
    }
  }
  return true;
}

/** Whether no two parts of an outline cross or come within `gap` of each other, neighbours along it aside; false too when
 *  more than `most` pairs of chords would have to be compared. */
function apartFromItself(loops: readonly (readonly Piece[])[], gap: number, most: number): boolean {
  const chords: { a: Vec2; b: Vec2; loop: number; from: number; to: number }[] = [], lengths: number[] = [];
  loops.forEach((pieces, loop) => {
    let along = 0;
    for (const s of pieces) {
      const p = polyline(s, FIT_TOL);
      for (let i = 1; i < p.length; i++) {
        const l = dist(p[i - 1]!, p[i]!);
        if (!Number.isFinite(l)) return;
        if (l > 0) chords.push({ a: p[i - 1]!, b: p[i]!, loop, from: along, to: (along += l) });
      }
    }
    lengths.push(along);
  });
  chords.sort((p, q) => Math.min(p.a[0], p.b[0]) - Math.min(q.a[0], q.b[0]));
  let work = 0;
  for (const [i, c] of chords.entries()) {
    const right = Math.max(c.a[0], c.b[0]) + gap, low = Math.min(c.a[1], c.b[1]) - gap, high = Math.max(c.a[1], c.b[1]) + gap;
    for (let j = i + 1; j < chords.length; j++) {
      const e = chords[j]!;
      if (Math.min(e.a[0], e.b[0]) > right) break;
      if (++work > most) return false;
      if (Math.min(e.a[1], e.b[1]) > high || Math.max(e.a[1], e.b[1]) < low) continue;
      const [first, second] = c.from <= e.from ? [c, e] : [e, c];
      const along = c.loop === e.loop ? Math.min(second.from - first.to, lengths[c.loop]! - second.to + first.from) : Infinity;
      if (along <= 1e-12) continue;
      if (along <= CLEAR_SKIP ? chordsCross(c.a, c.b, e.a, e.b) : chordDistance(c.a, c.b, e.a, e.b) <= gap) return false;
    }
  }
  return true;
}

/** A side's pieces as profile segments: the pieces of one curve's offset one after another make one segment. */
function segmentsOf(side: Side, chain: readonly Source[], onLeft: boolean): ProfileSegment[] {
  const out: ProfileSegment[] = [];
  for (const { piece, of, leg } of side.pieces) {
    const src = chain[of]!, name = `${src.id}:${onLeft !== src.back ? "left" : "right"}`, corner = leg && chain[leg === "last" ? of + 1 : of - 1]?.id !== src.id, curveId = corner ? mitreName(name, src.back, leg === "last") : name, last = out.at(-1);
    if (piece.kind === "line") out.push({ kind: "line", from: piece.a, to: piece.b, curveId });
    else if (piece.kind === "arc") {
      if (Math.abs(piece.sweep) > TAU - 1e-12) out.push({ kind: "circle", center: piece.c, r: piece.r, curveId, ...(piece.sweep < 0 ? { cw: true } : {}) });
      else out.push({ kind: "arc", from: point(piece, 0), to: point(piece, 1), center: piece.c, mid: point(piece, 0.5), ccw: piece.sweep > 0, curveId });
    } else if (last?.kind === "bezier" && last.curveId === curveId) out[out.length - 1] = { ...last, to: piece.p.at(-1)!, pieces: [...last.pieces, piece.p] };
    else out.push({ kind: "bezier", from: piece.p[0]!, to: piece.p.at(-1)!, pieces: [piece.p], curveId });
  }
  // A closed spline's offset starts in the middle of its curve's pieces where the chain does: one segment all the same.
  const [first, last] = [out[0], out.at(-1)];
  if (out.length > 1 && first?.kind === "bezier" && last?.kind === "bezier" && first.curveId === last.curveId && dist(last.to, first.from) <= MERGE_TOL) {
    out.pop();
    out[0] = { ...last, to: first.to, pieces: [...last.pieces, ...first.pieces] };
  }
  // The ends of neighbours made one point exactly.
  return out.map((s, i) => (i === 0 || s.kind === "circle" ? s : { ...s, from: endPoint(out[i - 1]!) }));
}
const endPoint = (s: ProfileSegment): Vec2 => (s.kind === "circle" ? [s.center[0] + s.r, s.center[1]] : s.to);
const startPoint = (s: ProfileSegment): Vec2 => (s.kind === "circle" ? endPoint(s) : s.from);

const areaOf = (segments: readonly ProfileSegment[]): number => signedArea(loopPolyline({ segments }));
const counterClockwise = (segments: ProfileSegment[]): ProfileSegment[] => (areaOf(segments) < 0 ? [...segments].reverse().map(reversedSegment) : segments);
const flat = (s: ProfileSegment): Piece[] => sources([s], [false]).map((x) => x.piece);

export interface Band {
  /** The wall's section for each half thickness asked for; the sections' segments answer one another in order and name. */
  readonly profiles: readonly Profile[];
  /** Whether a spline or an ellipse is cut or run on at a corner, so a section's free-form segments do not run over the
   *  same part of their curve at every thickness. */
  readonly cutFree: boolean;
}

/** The name of a wall's end: of the curve it lies on, and which end of that it is as the curve was drawn, so a curve added
 *  to the chain, which may turn it round, gives no other end this one's name. `last` for the end of a chain that ends with
 *  the curve, else the start of one that starts with it; `back` when the chain runs the curve against its drawing. */
export const endName = (curveId: string, back: boolean, last: boolean): string => `${curveId} ${endOfCurve(back, last)} edge`;
/** Which end of a curve as it was drawn the chain has first, or `last`. */
export const endOfCurve = (back: boolean, last: boolean): "start" | "end" => (last === back ? "start" : "end");
/** The name of the part of a mitre beside the `side` of a curve (`l1:left`), by the end of the curve it is at. */
const mitreName = (side: string, back: boolean, last: boolean): string => `${side} ${endOfCurve(back, last)} mitre`;
/** Whether the first and the last end of a chain are cuts through a curve, which are no ends of it. */
type Seams = readonly [boolean, boolean];
const NO_SEAMS: Seams = [false, false];
/** The names of a chain's two ends, `<curve> seam` where that is a cut. */
const endsOf = (first: { readonly id: string; readonly back: boolean }, last: { readonly id: string; readonly back: boolean }, seams: Seams): readonly [string, string] => [
  seams[0] ? `${first.id} seam` : endName(first.id, first.back, false),
  seams[1] ? `${last.id} seam` : endName(last.id, last.back, true),
];

/** The wall `half` to each side of a chain of curves, for each of `halves`; `turned` says which curves the chain runs
 *  against the way they were drawn, so that left and right are the curve's own. Null when the chain's own two sides make
 *  no clean outline (a wall that crosses itself or is thicker than a curve bends). */
export function thinBand(chain: readonly ProfileSegment[], turned: readonly boolean[], halves: readonly number[], seams = NO_SEAMS): Band | null {
  const from = sources(chain, turned);
  if (!from.length) return null;
  const closed = dist(startOf(from[0]!.piece), endOf(from.at(-1)!.piece)) <= MERGE_TOL;
  const [startsAt, endsAt] = endsOf(from[0]!, from.at(-1)!, seams);
  let runs: Piece[][][];
  try {
    runs = from.map((s) => offsets(s.piece, halves.flatMap((h) => [h, -h])));
  } catch (e) {
    if (e instanceof RangeError) return null;
    throw e;
  }
  const profiles: Profile[] = [];
  let cutFree = false;
  for (const [k, half] of halves.entries()) {
    const l = sidePath(from, closed, runs.map((r) => r[2 * k]!), half), r = sidePath(from, closed, runs.map((x) => x[2 * k + 1]!), -half);
    if (!l || !r) return null;
    cutFree ||= l.cutFree || r.cutFree;
    const ls = segmentsOf(l, from, true), rs = segmentsOf(r, from, false);
    if (closed) {
      const shut = (s: ProfileSegment[]) => s.map((x, i) => (i === s.length - 1 && x.kind !== "circle" ? { ...x, to: startPoint(s[0]!) } : x));
      const [a, b] = [counterClockwise(shut(ls)), counterClockwise(shut(rs))], [outer, hole] = areaOf(a) > areaOf(b) ? [a, b] : [b, a];
      if (!clean(from, [l, r], half, [outer.flatMap(flat), hole.flatMap(flat)])) return null;
      // A hole's outline runs the other way round.
      profiles.push({ outer: { segments: outer }, holes: [{ segments: [...hole].reverse().map(reversedSegment) }], area: areaOf(outer) - areaOf(hole) });
    } else {
      const end = (a: Vec2, b: Vec2, curveId: string): ProfileSegment => ({ kind: "line", from: a, to: b, curveId });
      const loop = [...ls, end(endPoint(ls.at(-1)!), endPoint(rs.at(-1)!), endsAt), ...[...rs].reverse().map(reversedSegment), end(startPoint(rs[0]!), startPoint(ls[0]!), startsAt)];
      const outer = counterClockwise(loop), area = areaOf(outer);
      if (!(area > 1e-10) || !clean(from, [l, r], half, [outer.flatMap(flat)])) return null;
      profiles.push({ outer: { segments: outer }, holes: [], area });
    }
  }
  return { profiles, cutFree };
}

/** The same wall as parts that overlap, for a chain whose wall crosses itself or is thicker than an arc bends: a band
 *  along every curve, and a mitre over the outer side of every corner. Each part for each of `halves`, as thinBand's
 *  profiles. Null when a free-form curve bends tighter than the wall is thick. */
export function bandParts(chain: readonly ProfileSegment[], turned: readonly boolean[], halves: readonly number[], seams = NO_SEAMS): Profile[][] | null {
  const from = sources(chain, turned), parts: Profile[][] = [];
  const closed = dist(startOf(from[0]!.piece), endOf(from.at(-1)!.piece)) <= MERGE_TOL;
  const polygon = (points: Vec2[], names: string[]): Profile => {
    const outer = counterClockwise(points.map((p, i) => ({ kind: "line", from: p, to: points[(i + 1) % points.length]!, curveId: names[i]! })));
    return { outer: { segments: outer }, holes: [], area: Math.abs(areaOf(outer)) };
  };
  for (const [k, s] of chain.entries()) {
    // The curve whole, or, where its own wall crosses itself, piece by piece.
    const ends: Seams = [k > 0 ? chain[k - 1]!.curveId === s.curveId : seams[0], k + 1 < chain.length ? chain[k + 1]!.curveId === s.curveId : seams[1]];
    const whole = thinBand([s], [turned[k]!], halves, ends), pieces = whole ? [whole] : sources([s], [turned[k]!]).map((x, i, all) => {
      const cut: Seams = [i > 0 || ends[0], i + 1 < all.length || ends[1]];
      return s.kind === "bezier" ? thinBand([chainSegment(x)], [x.back], halves, cut) : sector(x, halves, cut);
    });
    for (const band of pieces) {
      if (!band) return null;
      parts.push([...band.profiles]);
    }
  }
  for (const [k, s] of from.entries()) {
    const next = from[k + 1] ?? (closed ? from[0] : undefined);
    if (!next) continue;
    const v = endOf(s.piece), ta = unit(at(s.piece, 1)[1]), tb = unit(at(next.piece, 0)[1]), turn = crossed(ta, tb);
    if (Math.abs(turn) <= 1e-7) continue;
    const side = -Math.sign(turn), [a, b] = [s, next].map((x) => `${x.id}:${side > 0 !== x.back ? "left" : "right"}`) as [string, string];
    // A line's side runs on along the mitre; a curve's own side ends where the curve does. A turn within one curve is no end
    // of it.
    const legs = from[k + 1]?.id === s.id ? [a, b] as const : [mitreName(a, s.back, true), mitreName(b, next.back, false)] as const, beside = [s.piece.kind === "line" ? a : legs[0], next.piece.kind === "line" ? b : legs[1]] as const;
    // A mitre grows with the thickness, so it is one part at every thickness.
    parts.push(halves.map((half) => {
      const pa = add(v, left(ta), side * half), pb = add(v, left(tb), side * half);
      const mitre = add(pa, ta, crossed(sub(pb, pa), tb) / turn), sharp = dist(mitre, v) > MITRE_LIMIT * half;
      return sharp ? polygon([v, pa, pb], ["corner", legs[0], "corner"]) : polygon([v, pa, mitre, pb], ["corner", ...beside, "corner"]);
    }));
  }
  return parts;
}

/** Whether a profile's outline crosses itself or runs back along itself. The kernel takes such a face for sound and counts
 *  what it covers twice, so none may reach it. */
export function crossesItself(profile: Profile): boolean {
  return !apartFromItself([profile.outer, ...profile.holes].map((l) => l.segments.flatMap(flat)), 1e-9, Infinity);
}

/** The wall `half` to each side of a chain of straight chords that bends tighter than the wall is thick: one outline when
 *  the inner sides that fold go, else stretches of the chain that each have one, overlapping by a chord (at a turn so sharp
 *  that two chords have none, their bands with a mitre). Null when even a chord alone has none (a wall too thin for it). */
export function chordParts(chords: readonly ProfileSegment[], turned: readonly boolean[], half: number): Profile[] | null {
  const n = chords.length, closed = n > 2 && dist(startPoint(chords[0]!), endPoint(chords.at(-1)!)) <= MERGE_TOL;
  const all = thinBand(chords, turned, [half]);
  if (all) return [...all.profiles];
  if (n < 2) return null;
  // Round a closed chain the last stretch runs on over the first chord.
  const of = (i: number) => i % n, end = closed ? n : n - 1, out: Profile[] = [];
  // Whether chord `i` runs on from the one before as the same curve: the start of a stretch there is no end of that curve.
  const runsOn = (i: number) => (i > 0 || closed) && chords[of(i)]!.curveId === chords[of(i + n - 1)]!.curveId;
  const seams = (i: number, j: number): Seams => [runsOn(i), j + 1 < n || closed ? runsOn(j + 1) : false];
  const stretch = (i: number, j: number) => {
    const at = Array.from({ length: j - i + 1 }, (_, k) => of(i + k));
    return at.length < n ? thinBand(at.map((k) => chords[k]!), at.map((k) => turned[k]!), [half], seams(i, j))?.profiles : undefined;
  };
  for (let i = 0; i < end; ) {
    let j = i + 1, found = stretch(i, j);
    if (!found) {
      const two = bandParts([chords[i]!, chords[of(j)]!], [turned[i]!, turned[of(j)]!], [half], seams(i, j));
      if (!two) return null;
      out.push(...two.map((p) => p[0]!));
      i = j;
      continue;
    }
    // The longest stretch that has an outline, by halving what is left.
    for (let hi = end; j < hi; ) {
      const m = Math.ceil((j + hi) / 2), longer = stretch(i, m);
      if (longer) (j = m), (found = longer);
      else hi = m - 1;
    }
    out.push(...found);
    i = j;
  }
  return out;
}

/** The band along an arc whose centre the wall reaches: the whole sector out to its other side. Null when it does not
 *  reach it at every thickness. */
function sector(s: Source, halves: readonly number[], seams: Seams): Pick<Band, "profiles"> | null {
  if (s.piece.kind !== "arc") return null;
  const { c, r, start, sweep } = s.piece, name = `${s.id}:${sweep > 0 !== s.back ? "right" : "left"}`;
  if (halves.some((h) => r - h > 1e-6)) return null;
  const [startsAt, endsAt] = endsOf(s, s, seams);
  return {
    profiles: halves.map((half): Profile => {
      const R = r + half, on = (t: number): Vec2 => [c[0] + R * Math.cos(start + sweep * t), c[1] + R * Math.sin(start + sweep * t)];
      if (Math.abs(sweep) > TAU - 1e-12) return { outer: { segments: [{ kind: "circle", center: c, r: R, curveId: name }] }, holes: [], area: Math.PI * R * R };
      const outer = counterClockwise([{ kind: "arc", from: on(0), to: on(1), center: c, mid: on(0.5), ccw: sweep > 0, curveId: name }, { kind: "line", from: on(1), to: c, curveId: endsAt }, { kind: "line", from: c, to: on(0), curveId: startsAt }]);
      return { outer: { segments: outer }, holes: [], area: Math.abs(areaOf(outer)) };
    }),
  };
}

/** A source piece as a profile segment of its own. */
function chainSegment(s: Source): ProfileSegment {
  const { piece, id } = s;
  if (piece.kind !== "bezier") throw new Error("only a free-form curve is taken piece by piece");
  return { kind: "bezier", from: piece.p[0]!, to: piece.p.at(-1)!, pieces: [piece.p], ...(piece.w ? { weights: [piece.w] } : {}), curveId: id };
}
