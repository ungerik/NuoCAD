// A face's surface over a box of its parameters, with bounds: where its points and its outward normals are, and how they
// change. What the kernel hands over (faceNets) is the surface itself, so a bound worked out here holds for every point of
// the box, to the kernel's own double precision.
//
// A Bezier patch over a part of its range is a Bezier patch again, whose points all lie within those that control it; its
// derivatives are patches too. Flat and round surfaces are evaluated by their formulas.

import type { FaceNet, NetPatch } from "../../kernel/types.js";
import { exactly, fixed, hull, jCosine, jCross, jDot, jMinus, jPlus, jRoot, jScaled, jSine, jSquared, jTimes, jUnit, minus, over, plus, times, vFixed, vMinus, vPlus, vScaled, vTimes, type Iv, type Jet, type Jet3 } from "./interval.js";

const EPS = 2 ** -52;

/** Control points of a patch in one or two directions, `size` numbers each, those of the second direction first. */
interface Net {
  readonly degree: readonly [number, number];
  readonly size: number;
  readonly at: Float64Array;
  /** How far the numbers may be from the exact ones, by component. */
  readonly off: Float64Array;
}

const sizeOf = (n: Net, k: number): number => { let top = 0; for (let i = k; i < n.at.length; i += n.size) top = Math.max(top, Math.abs(n.at[i]!)); return top; };

/** The derivative along one direction whose range is `width` long. */
function derived(n: Net, along: 0 | 1, width: number): Net {
  const [p, q] = n.degree, d = n.degree[along], size = n.size;
  if (d === 0) return { degree: n.degree, size, at: new Float64Array(n.at.length), off: new Float64Array(size) };
  const degree: [number, number] = along === 0 ? [p - 1, q] : [p, q - 1], rows = degree[0] + 1, columns = degree[1] + 1;
  const at = new Float64Array(rows * columns * size), step = (along === 0 ? q + 1 : 1) * size;
  for (let i = 0; i < rows; i++) for (let j = 0; j < columns; j++) for (let k = 0; k < size; k++) {
    const from = (i * (q + 1) + j) * size + k;
    at[(i * columns + j) * size + k] = ((n.at[from + step]! - n.at[from]!) * d) / width;
  }
  return { degree, size, at, off: Float64Array.from({ length: size }, (_, k) => ((2 * n.off[k]! + 6 * EPS * sizeOf(n, k)) * d) / Math.abs(width)) };
}

/** The control points of a curve over its part from `a` to `b`, in place: `p` + 1 of them, `step` apart. */
function part(c: Float64Array, first: number, step: number, p: number, a: number, b: number): void {
  const at = (i: number) => first + i * step;
  const left = (t: number) => { for (let r = 1; r <= p; r++) for (let i = p; i >= r; i--) c[at(i)] = (1 - t) * c[at(i - 1)]! + t * c[at(i)]!; };
  const right = (t: number) => { for (let r = 1; r <= p; r++) for (let i = 0; i <= p - r; i++) c[at(i)] = (1 - t) * c[at(i)]! + t * c[at(i + 1)]!; };
  if (Math.abs(b) >= Math.abs(1 - a)) left(b), right(a / b);
  else right(a), left((b - a) / (1 - a));
}

const scratch = new Float64Array(4096);
/** What the patch takes on over a part of its range, by component. `from`: of a patch with weights, the place its points are
 *  taken from, so that what the weights do to points far from the origin does not blur them. */
function over2(n: Net, s: Iv, t: Iv, from?: readonly number[]): Iv[] {
  const [p, q] = n.degree, size = n.size, total = n.at.length, c = total <= scratch.length ? scratch : new Float64Array(total);
  c.set(n.at);
  if (p > 0) for (let j = 0; j <= q; j++) for (let k = 0; k < size; k++) part(c, j * size + k, (q + 1) * size, p, s[0], s[1]);
  if (q > 0) for (let i = 0; i <= p; i++) for (let k = 0; k < size; k++) part(c, i * (q + 1) * size + k, size, q, t[0], t[1]);
  const out: Iv[] = [];
  for (let k = 0; k < size; k++) {
    const away = k < 3 ? (from?.[k] ?? 0) : 0;
    let lo = Infinity, hi = -Infinity, top = 0;
    for (let i = k; i < total; i += size) {
      const w = away === 0 ? 0 : away * c[i - k + 3]!, x = c[i]! - w;
      lo = Math.min(lo, x);
      hi = Math.max(hi, x);
      top = Math.max(top, Math.abs(n.at[i]!) + (away === 0 ? 0 : Math.abs(away * n.at[i - k + 3]!)));
    }
    const off = n.off[k]! + (away === 0 ? 0 : Math.abs(away) * n.off[3]!) + 16 * (p + q + 1) * EPS * top;
    out.push([lo - off, hi + off]);
  }
  return out;
}

type Iv3 = readonly [Iv, Iv, Iv];
/** A surface's derivatives over a box, by how often along u and along v. */
type Derivatives = readonly (readonly Iv3[])[];

const BINOMIAL = [[1], [1, 1], [1, 2, 1], [1, 3, 3, 1]];

/** A patch with its derivatives up to the third. */
class Patch {
  private readonly nets: Net[][];
  constructor(readonly of: NetPatch) {
    const { points, weights, degree } = of, rational = weights.length > 0, size = rational ? 4 : 3;
    const at = new Float64Array(points.length * size), off = new Float64Array(size);
    points.forEach((p, i) => { const w = rational ? weights[i]! : 1; for (let k = 0; k < 3; k++) at[i * size + k] = p[k]! * w; if (rational) at[i * size + 3] = w; });
    const base: Net = { degree, size, at, off };
    for (let k = 0; k < size; k++) off[k] = rational ? EPS * sizeOf(base, k) : 0;
    const du = of.u[1] - of.u[0], dv = of.v[1] - of.v[0];
    this.nets = [];
    for (let i = 0, row = base; i <= 3; i++, row = derived(row, 0, du)) {
      this.nets.push([row]);
      for (let j = 1; i + j <= 3; j++) this.nets[i]!.push(derived(this.nets[i]![j - 1]!, 1, dv));
    }
  }
  /** The share of the patch's range that parameters are, a little wider than they are for the rounding. */
  private share(x: Iv, [from, to]: readonly [number, number]): Iv {
    const w = to - from, slack = (8 * EPS * (Math.abs(x[0]) + Math.abs(x[1]) + Math.abs(from) + w)) / w;
    return [(x[0] - from) / w - slack, (x[1] - from) / w + slack];
  }
  /** The derivatives up to an order. */
  over(u: Iv, v: Iv, order: 2 | 3): Derivatives {
    const s = this.share(u, this.of.u), t = this.share(v, this.of.v), rational = this.nets[0]![0]!.size === 4, nets = this.nets.slice(0, order + 1).map((row, i) => row.slice(0, order + 1 - i));
    if (!rational) return nets.map((row) => row.map((n) => over2(n, s, t))) as unknown as Derivatives;
    const rough = over2(this.nets[0]![0]!, s, t), from = [0, 1, 2].map((k) => (rough[k]![0] + rough[k]![1]) / (rough[3]![0] + rough[3]![1]));
    const raw = nets.map((row) => row.map((n) => over2(n, s, t, from)));
    // The quotient rule of Leibniz for (w P) / w, the points taken from the middle of the box.
    const out: Iv3[][] = nets.map(() => []);
    for (let sum = 0; sum <= order; sum++) for (let i = 0; i <= sum; i++) {
      const j = sum - i, w = raw[0]![0]![3]!;
      out[i]![j] = [0, 1, 2].map((k) => {
        let x = raw[i]![j]![k]!;
        for (let a = 0; a <= i; a++) for (let b = 0; b <= j; b++) if (a + b > 0) x = minus(x, times(exactly(BINOMIAL[i]![a]! * BINOMIAL[j]![b]!), times(raw[a]![b]![3]!, out[i - a]![j - b]![k]!)));
        return over(x, w);
      }) as unknown as Iv3;
    }
    out[0]![0] = out[0]![0]!.map((x, k) => plus(x, exactly(from[k]!))) as unknown as Iv3;
    return out;
  }
}

/** Whether a place is asked for what its bends are worked out from: as they are there, or with how they change too. */
export type BendOrder = "here" | "over";
/** What a surface's bends are worked out from. */
export interface Bends { readonly su: Jet3; readonly sv: Jet3; readonly suu: Jet3; readonly suv: Jet3; readonly svv: Jet3; readonly n: Jet3 }

/** A surface over a box. */
export interface Place {
  readonly s: Jet3;
  /** The face's outward normal, unit long. */
  readonly n: Jet3;
  /** Whether the surface is one smooth piece there, so that a mean value may be taken over the box. */
  readonly smooth: boolean;
  /** Of a polynomial surface, where asked for: its own derivatives on each patch there. */
  readonly bends?: readonly Bends[];
}

export interface SurfaceOver {
  readonly net: FaceNet;
  /** Null where it has no normal, as at a pole: then nothing is known of the box. */
  at(u: Jet, v: Jet, bends?: BendOrder): Place;
  /** Boxes that together are the range the face takes up, each on one piece of the surface. */
  readonly cells: readonly (readonly [Iv, Iv])[];
}

const jet3 = (of: readonly Iv[], by: readonly (readonly Iv[])[], ps: readonly Jet[]): Jet3 =>
  [0, 1, 2].map((k) => ({ v: of[k]!, d: ps[0]!.d.map((_, m) => by.reduce<Iv>((sum, d, i) => plus(sum, times(d[k]!, ps[i]!.d[m]!)), exactly(0))) })) as unknown as Jet3;
const join = (a: Jet3, b: Jet3): Jet3 => a.map((x, k) => ({ v: hull(x.v, b[k]!.v), d: x.d.map((d, m) => hull(d, b[k]!.d[m]!)) })) as unknown as Jet3;
const turned = (a: Jet3, by: 1 | -1): Jet3 => (by === 1 ? a : vScaled(a, -1));

const meets = (x: Iv, [from, to]: readonly [number, number]): boolean => x[1] >= from && x[0] <= to;
/** Whether a patch is needed for a box: one that the box only touches is not, as another one holds all of it. */
const needed = (x: Iv, r: readonly [number, number]): boolean => (x[1] > x[0] ? x[1] > r[0] && x[0] < r[1] : meets(x, r));
/** The part of `x` in a patch's range, but where no patch lies beyond that end, all of it: an edge may overshoot by rounding. */
const within = (x: Iv, [from, to]: readonly [number, number], first: boolean, last: boolean): Iv => [first ? x[0] : Math.max(x[0], from), last ? x[1] : Math.min(x[1], to)];

function patched(net: FaceNet): SurfaceOver {
  const all = net.patches.map((p) => new Patch(p)), side = net.reversed ? -1 : 1;
  const ends = (k: "u" | "v") => [Math.min(...net.patches.map((p) => p[k][0])), Math.max(...net.patches.map((p) => p[k][1]))] as const;
  const eu = ends("u"), ev = ends("v");
  const on = (p: Patch, u: Jet, v: Jet, bends?: BendOrder): Place => {
    const ou = within(u.v, p.of.u, p.of.u[0] === eu[0], p.of.u[1] === eu[1]), ov = within(v.v, p.of.v, p.of.v[0] === ev[0], p.of.v[1] === ev[1]), d = p.over(ou, ov, bends === "over" ? 3 : 2);
    const ps = [u, v], s = jet3(d[0]![0]!, [d[1]![0]!, d[0]![1]!], ps), su = jet3(d[1]![0]!, [d[2]![0]!, d[1]![1]!], ps), sv = jet3(d[0]![1]!, [d[1]![1]!, d[0]![2]!], ps);
    // The normal of an offset is that of the surface it is offset from.
    const own = jUnit(jCross(su, sv)), at = net.offset === null ? s : vPlus(s, vScaled(own, net.offset));
    const n = turned(own, side), second = (i: number, j: number): Jet3 => (bends === "over" ? jet3(d[i]![j]!, [d[i + 1]![j]!, d[i]![j + 1]!], ps) : ([0, 1, 2].map((k) => ({ v: d[i]![j]![k]!, d: ps[0]!.d.map(() => exactly(0)) })) as unknown as Jet3));
    return { s: at, n, smooth: true, ...(bends && net.offset === null ? { bends: [{ su, sv, suu: second(2, 0), suv: second(1, 1), svv: second(0, 2), n }] } : {}) };
  };
  return {
    net,
    at(u, v, bends) {
      const near = (x: Iv, e: readonly [number, number]): Iv => (x[1] < e[0] ? [e[0], e[0]] : x[0] > e[1] ? [e[1], e[1]] : x), cu = near(u.v, eu), cv = near(v.v, ev);
      const hit = all.filter((p) => needed(cu, p.of.u) && needed(cv, p.of.v));
      const places = (hit.length ? hit : all).map((p) => on(p, u, v, bends));
      if (places.length === 1) return places[0]!;
      return places.reduce((a, b) => ({ s: join(a.s, b.s), n: join(a.n, b.n), smooth: false, ...(a.bends && b.bends ? { bends: [...a.bends, ...b.bends] } : {}) }));
    },
    cells: net.patches.flatMap((p) => {
      const cut = (x: readonly [number, number], [from, to]: readonly [number, number]): Iv => [Math.max(x[0], from), Math.min(x[1], to)], u = cut(p.u, net.domain[0]), v = cut(p.v, net.domain[1]);
      return u[1] > u[0] && v[1] > v[0] ? [[u, v] as const] : [];
    }),
  };
}

const split = ([from, to]: readonly [number, number], most: number): Iv[] => { const n = Math.max(1, Math.ceil((to - from) / most)); return Array.from({ length: n }, (_, k) => [from + ((to - from) * k) / n, k === n - 1 ? to : from + ((to - from) * (k + 1)) / n]); };

/** -1 where its frame is left-handed: then that along u × that along v looks the other way than the formula's normal. */
function handOf(net: FaceNet): 1 | -1 {
  const { x, y, axis } = net.place!;
  return (x[1] * y[2] - x[2] * y[1]) * axis[0] + (x[2] * y[0] - x[0] * y[2]) * axis[1] + (x[0] * y[1] - x[1] * y[0]) * axis[2] < 0 ? -1 : 1;
}

/** A flat or round surface, by its formula. */
function formed(net: FaceNet): SurfaceOver {
  const { origin, x, y, axis, sizes: [a, b] } = net.place!, kind = net.kind;
  const hand = handOf(net);
  const way = ((net.reversed ? -1 : 1) * hand) as 1 | -1, away = (net.offset ?? 0) * hand;
  const round = kind !== "plane";
  return {
    net,
    at(u, v) {
      const m = u.d.length, [o, ex, ey, ez] = [origin, x, y, axis].map((p) => vFixed(p, m)) as [Jet3, Jet3, Jet3, Jet3];
      let s: Jet3, n: Jet3;
      if (!round) (s = vPlus(o, vPlus(vTimes(ex, u), vTimes(ey, v)))), (n = ez);
      else {
        const out = vPlus(vTimes(ex, jCosine(u)), vTimes(ey, jSine(u))), k = (c: number) => fixed(exactly(c), m);
        if (kind === "cylinder") (s = vPlus(o, vPlus(vScaled(out, a), vTimes(ez, v)))), (n = out);
        else if (kind === "cone") {
          // OCCT's own: the radius grows with v by the sine of the half angle, and the axis by its cosine.
          const sin = Math.sin(b), cos = Math.cos(b), thin = (c: number): Jet => fixed([c - 4 * EPS, c + 4 * EPS], m), radius = jPlus(k(a), jTimes(v, thin(sin)));
          s = vPlus(o, vPlus(vTimes(out, radius), vTimes(ez, jTimes(v, thin(cos)))));
          n = vPlus(vTimes(out, thin(cos)), vTimes(ez, thin(-sin)));
          // On the other side of its tip the cone's u × v turns round.
          if (radius.v[1] < 0) n = vScaled(n, -1);
        } else if (kind === "sphere") (n = vPlus(vTimes(out, jCosine(v)), vTimes(ez, jSine(v)))), (s = vPlus(o, vScaled(n, a)));
        else (n = vPlus(vTimes(out, jCosine(v)), vTimes(ez, jSine(v)))), (s = vPlus(o, vPlus(vScaled(out, a), vScaled(n, b))));
      }
      return { s: away === 0 ? s : vPlus(s, vScaled(n, away)), n: turned(n, way), smooth: true };
    },
    cells: split(net.domain[0], round ? 0.8 : Infinity).flatMap((u) => split(net.domain[1], kind === "sphere" || kind === "torus" ? 0.8 : Infinity).map((v) => [u, v] as const)),
  };
}

/** Null where the kernel has no exact form of the surface. */
export const surfaceOver = (net: FaceNet): SurfaceOver | null => (net.place ? formed(net) : net.patches.length ? patched(net) : null);

/** The parameters themselves over a box, with respect to themselves. */
export const boxJets = (box: readonly Iv[]): Jet[] => box.map((v, k) => ({ v, d: box.map((_, m) => exactly(m === k ? 1 : 0)) }));

/** The two principal bends of a flat or round surface over a box, 1/mm, positive where the face is hollow seen from outside. */
export function roundBends(net: FaceNet, v: Iv): readonly [Iv, Iv] | null {
  if (!net.place || net.offset !== null) return null;
  const [a, b] = net.place.sizes, sign = exactly((net.reversed ? 1 : -1) * handOf(net)), one = (r: number): Iv => times(sign, over(exactly(1), exactly(r)));
  if (net.kind === "plane") return [exactly(0), exactly(0)];
  if (net.kind === "cylinder") return [one(a), exactly(0)];
  if (net.kind === "sphere") return [one(a), one(a)];
  const m = (at: Iv): Jet => ({ v: at, d: [] });
  if (net.kind === "cone") { const c: Iv = [Math.cos(b) - 4 * EPS, Math.cos(b) + 4 * EPS], r = plus(exactly(a), times(v, [Math.sin(b) - 4 * EPS, Math.sin(b) + 4 * EPS])); return [times(sign, over(c, r)), exactly(0)]; }
  const c = jCosine(m(v)).v;
  return [one(b), times(sign, over(c, plus(exactly(a), times(exactly(b), c))))];
}

/** How far points lie out of a flat or round surface, along the outward normal of its face: their true distance, with its
 *  sign, as long as they are nearer than its axis or middle. */
export function outOf(net: FaceNet, p: Jet3): Jet | null {
  if (!net.place) return null;
  const { origin, x, y, axis, sizes: [a, b] } = net.place, m = p[0].d.length, k = (c: number) => fixed(exactly(c), m), rel = vMinus(p, vFixed(origin, m)), [dx, dy, dz] = [x, y, axis].map((w) => jDot(rel, vFixed(w, m))) as [Jet, Jet, Jet];
  const hand = handOf(net), round = (q: readonly Jet[]): Jet => jRoot(q.map(jSquared).reduce(jPlus)), rho = (): Jet => round([dx, dy]), thin = (c: number): Jet => fixed([c - 4 * EPS, c + 4 * EPS], m);
  const out = net.kind === "plane" ? dz
    : net.kind === "cylinder" ? jMinus(rho(), k(a))
    : net.kind === "sphere" ? jMinus(round([dx, dy, dz]), k(a))
    : net.kind === "cone" ? jMinus(jTimes(jMinus(rho(), k(a)), thin(Math.cos(b))), jTimes(dz, thin(Math.sin(b))))
    : jMinus(round([jMinus(rho(), k(a)), dz]), k(b));
  return jScaled(jMinus(out, k((net.offset ?? 0) * hand)), (net.reversed ? -1 : 1) * hand);
}
