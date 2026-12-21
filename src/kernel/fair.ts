// Fairing a B-spline control net: moving the interior control points to the least-bending shape while the boundary rows
// stay exactly where the design put them. Ported from solidcraft at b01cd951 (crates/kernel-solidcore/src/fair.rs).
//
// The fairness energy is the thin-plate energy of the geometry the net describes, in its own parameters:
// `E = ∫∫ ‖S_uu‖² + 2‖S_uv‖² + ‖S_vv‖² du dv` (a curve, a net one row deep: `∫‖C″‖² dt`). It is quadratic in the control
// points, `E(P) = Pᵀ·G·P`, with `G` the tensor product of one-direction Gram matrices of the basis functions' derivatives,
// each integrated span by span with Gauss–Legendre. Upstream takes four points (exact up to degree 3); here a span takes
// max(4, degree + 1), exact at any degree, because OCCT's fillings are degree 8 and four points left their Gram singular.
//
// One step is the exact minimiser over the interior (the Newton step `G_ff·d = −(G·P)_f`, `G_ff` factorised once by banded
// Cholesky), a fraction `strength` of it applied. Two guarantees are built in: the held control points are bit-identical to
// the input, and no control point leaves the ball of radius `tolerance` about where it started, so by the convex-hull
// property the faired surface is within `tolerance` of the input at the same parameters. A step that does not lower the
// energy is halved, and the run stops when even a hair of one will not.

import type { Vec3 } from "../geom/types.js";

/** Most fairing steps one run takes. */
export const MAX_FAIR_ITERATIONS = 1000;
/** Most control points one run accepts (a 128 × 128 net). */
export const MAX_FAIR_POINTS = 1 << 14;
/** Most entries of the banded system (2²¹ doubles). */
const MAX_FAIR_BAND = 1 << 21;
/** The highest degree a fairing takes (upstream's MAX_SPLINE_DEGREE). */
export const MAX_FAIR_DEGREE = 16;
/** Most knots one direction takes (upstream's MAX_KNOTS). */
const MAX_KNOTS = 1 << 16;
/** The thin-plate energy's terms: (order in u, order in v, weight). */
const SURFACE_ENERGY: readonly (readonly [number, number, number])[] = [[2, 0, 1], [1, 1, 2], [0, 2, 1]];
/** Four-point Gauss–Legendre nodes and weights on [−1, 1] (upstream's GAUSS4, exact to degree 7). */
const GAUSS4: readonly (readonly [number, number])[] = [
  [-0.8611363115940526, 0.3478548451374538],
  [-0.3399810435848563, 0.6521451548625462],
  [0.3399810435848563, 0.6521451548625462],
  [0.8611363115940526, 0.3478548451374538],
];
const GAUSS = new Map<number, readonly (readonly [number, number])[]>([[4, GAUSS4]]);

/** The Gauss–Legendre rule that integrates a Gram entry of `degree` exactly: upstream's four points up to a cubic, and
 *  degree + 1 points above it. Upstream meets bicubic faces; OCCT's fillings are of degree 8, whose products of degree 16
 *  four points leave short of rank, so their system came out singular. Nodes by Newton's method on the Legendre
 *  polynomial. */
function gaussRule(degree: number): readonly (readonly [number, number])[] {
  const n = Math.max(4, degree + 1);
  const known = GAUSS.get(n);
  if (known) return known;
  const rule: [number, number][] = [];
  for (let i = 1; i <= n; i++) {
    let x = Math.cos((Math.PI * (i - 0.25)) / (n + 0.5));
    let dp = 1;
    for (let it = 0; it < 100; it++) {
      let p0 = 1, p1 = x;
      for (let k = 2; k <= n; k++) [p0, p1] = [p1, ((2 * k - 1) * x * p1 - (k - 1) * p0) / k];
      dp = (n * (x * p1 - p0)) / (x * x - 1);
      const dx = p1 / dp;
      x -= dx;
      if (Math.abs(dx) < 1e-16) break;
    }
    rule.push([x, 2 / ((1 - x * x) * dp * dp)]);
  }
  rule.sort((a, b) => a[0] - b[0]);
  GAUSS.set(n, rule);
  return rule;
}
const MAX_HALVINGS = 40;
/** A step smaller than this fraction of the net's size is rounding, not fairing. */
const MIN_STEP = 1e-12;
/** Steps are clamped this far inside the tolerance, so rounding cannot push a control point past it. */
const TOLERANCE_SLACK = 1 - 1e-12;

export interface FairOptions {
  /** The fraction of each step applied, in (0, 1]: 1 is the exact minimiser. */
  readonly strength: number;
  /** Most steps, 1 to MAX_FAIR_ITERATIONS. */
  readonly iterations: number;
  /** Hold the layer next to the boundary as well (two layers at each end): the edges keep their tangent too. */
  readonly keepEdges: boolean;
  /** The farthest a control point may move, mm. */
  readonly tolerance: number;
}

export interface FairReport {
  readonly energyBefore: number;
  readonly energyAfter: number;
  readonly steps: number;
  /** The farthest any control point moved, mm. */
  readonly movement: number;
  /** The energy after each step taken. */
  readonly energyTrace: readonly number[];
}

/** A B-spline control net: `points[j * count[0] + i]` is control point (i, j), i along u; `knots` the flat knot vectors. */
export interface ControlNet {
  readonly degree: readonly [number, number];
  readonly knots: readonly [readonly number[], readonly number[]];
  readonly count: readonly [number, number];
  readonly points: readonly Vec3[];
}

/** A fairing input that cannot be faired: the message says why. */
export class FairError extends Error {}

/** The options checked: upstream's FairOptions::checked. */
export function fairOptionsError(o: FairOptions): string | null {
  if (!(Number.isFinite(o.strength) && o.strength > 0 && o.strength <= 1)) return `the fairing strength ${o.strength} must be greater than 0 and at most 1`;
  if (!(Number.isInteger(o.iterations) && o.iterations >= 1 && o.iterations <= MAX_FAIR_ITERATIONS)) return `${o.iterations} fairing iterations (1 to ${MAX_FAIR_ITERATIONS})`;
  if (!(Number.isFinite(o.tolerance) && o.tolerance > 0)) return `the fairing tolerance ${o.tolerance} must be a positive number of mm`;
  return null;
}

/** One basis function of degree `local.length − 2` on its local knots and its derivatives up to order 2 at `u` (Cox–de
 *  Boor with 0/0 = 0, derivatives by NURBS Book eq. 2.9): `[N, N′, N″]`. */
export function localBasis(local: readonly number[], u: number): [number, number, number] {
  const p = local.length - 2;
  if (p < 0) return [0, 0, 0];
  // ders[k][q][lo]: the k-th derivative of the degree-q function on local[lo .. lo + q + 1].
  const ders: number[][][] = [[], [], []];
  ders[0]![0] = local.slice(0, p + 1).map((a, lo) => (a <= u && u < local[lo + 1]! ? 1 : 0));
  for (let q = 1; q <= p; q++) {
    const prev = ders[0]![q - 1]!;
    ders[0]![q] = Array.from({ length: p + 1 - q }, (_, lo) => {
      const a = local[lo]!, b = local[lo + q]!, c = local[lo + 1]!, d = local[lo + q + 1]!;
      const left = b > a ? ((u - a) / (b - a)) * prev[lo]! : 0;
      const right = d > c ? ((d - u) / (d - c)) * prev[lo + 1]! : 0;
      return left + right;
    });
  }
  for (let k = 1; k <= 2; k++) {
    ders[k]![0] = local.slice(0, p + 1).map(() => 0);
    for (let q = 1; q <= p; q++) {
      const prev = ders[k - 1]![q - 1]!;
      ders[k]![q] = Array.from({ length: p + 1 - q }, (_, lo) => {
        const a = local[lo]!, b = local[lo + q]!, c = local[lo + 1]!, d = local[lo + q + 1]!;
        return q * ((b > a ? prev[lo]! / (b - a) : 0) - (d > c ? prev[lo + 1]! / (d - c) : 0));
      });
    }
  }
  return [ders[0]![p]![0]!, ders[1]![p]![0]!, ders[2]![p]![0]!];
}

/** The Gram matrices of one direction for orders 0, 1 and 2, banded: `g[r][row * (bw + 1) + off]` is
 *  `∫ N_row^(r) N_(row+off)^(r) dt`. */
class Gram {
  readonly g: [Float64Array, Float64Array, Float64Array];
  constructor(readonly degree: number, knots: readonly number[], readonly count: number) {
    const bw = degree;
    this.g = [new Float64Array(count * (bw + 1)), new Float64Array(count * (bw + 1)), new Float64Array(count * (bw + 1))];
    for (let s = degree; s < count; s++) {
      const a = knots[s]!, b = knots[s + 1]!;
      if (!(b > a)) continue;
      for (const [x, w] of gaussRule(degree)) {
        const t = 0.5 * (a + b) + 0.5 * (b - a) * x;
        const first = s - degree;
        const live: [number, number, number][] = [];
        for (let i = first; i <= s; i++) live.push(localBasis(knots.slice(i, i + degree + 2), t));
        const weight = 0.5 * (b - a) * w;
        for (let i = 0; i < live.length; i++)
          for (let k = i; k < live.length; k++)
            for (let r = 0; r < 3; r++) this.g[r]![(first + i) * (bw + 1) + (k - i)]! += weight * live[i]![r]! * live[k]![r]!;
      }
    }
    if (this.g.some((m) => m.some((v) => !Number.isFinite(v)))) throw new FairError("the fairness energy of this net is not a finite number");
  }
  at(r: number, i: number, k: number): number {
    const [row, off] = i <= k ? [i, k - i] : [k, i - k];
    if (off > this.degree || row >= this.count) return 0;
    return this.g[r]![row * (this.degree + 1) + off]!;
  }
}

/** A symmetric banded matrix, upper band: row r holds columns r ..= r + bw. */
class Band {
  readonly a: Float64Array;
  scale = 1;
  constructor(readonly n: number, readonly bw: number) {
    const len = (bw + 1) * n;
    if (len > MAX_FAIR_BAND) throw new FairError(`a fairing system of ${n} unknowns ${bw} apart is too large`);
    this.a = new Float64Array(len);
  }
  private index(r: number, s: number): number {
    const [lo, hi] = r <= s ? [r, s] : [s, r];
    return hi - lo <= this.bw && hi < this.n ? lo * (this.bw + 1) + (hi - lo) : -1;
  }
  get(r: number, s: number): number {
    const i = this.index(r, s);
    return i < 0 ? 0 : this.a[i]!;
  }
  set(r: number, s: number, v: number): void {
    const i = this.index(r, s);
    if (i >= 0) this.a[i] = v;
  }
  add(r: number, s: number, v: number): void {
    if (r > s) return;
    const i = this.index(r, s);
    if (i >= 0) this.a[i]! += v;
  }
  /** A = Uᵀ·U in place, scaled by the largest diagonal first; an error where a pivot is not positive. */
  factorise(): this {
    const { n, bw } = this;
    let scale = 0;
    for (let r = 0; r < n; r++) scale = Math.max(scale, Math.abs(this.get(r, r)));
    if (!(scale > 0) || !Number.isFinite(scale)) throw new FairError("the fairness energy does not depend on any interior control point: nothing to fair");
    this.scale = scale;
    for (let i = 0; i < this.a.length; i++) this.a[i]! /= scale;
    for (let r = 0; r < n; r++) {
      let d = this.get(r, r);
      for (let k = Math.max(0, r - bw); k < r; k++) d -= this.get(k, r) ** 2;
      if (!(d > 0)) throw new FairError("the fairing equations are singular (an interior control point that does not move the geometry)");
      d = Math.sqrt(d);
      this.set(r, r, d);
      for (let s = r + 1; s < Math.min(r + bw + 1, n); s++) {
        let v = this.get(r, s);
        for (let k = Math.max(0, s - bw); k < r; k++) v -= this.get(k, r) * this.get(k, s);
        this.set(r, s, v / d);
      }
    }
    return this;
  }
  /** Solve A·x = b in place with the factorisation. */
  solve(b: Float64Array): void {
    const { n, bw } = this;
    for (let r = 0; r < n; r++) b[r]! /= this.scale;
    for (let r = 0; r < n; r++) {
      let v = b[r]!;
      for (let k = Math.max(0, r - bw); k < r; k++) v -= this.get(k, r) * b[k]!;
      b[r] = v / this.get(r, r);
    }
    for (let r = n - 1; r >= 0; r--) {
      let v = b[r]!;
      for (let s = r + 1; s < Math.min(r + bw + 1, n); s++) v -= this.get(r, s) * b[s]!;
      b[r] = v / this.get(r, r);
    }
    if (b.some((x) => !Number.isFinite(x))) throw new FairError("the fairing step is not a finite number");
  }
}

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const dist = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** The control points of one direction a run may move, [lo, hi). */
function freeSpan(count: number, keep: number): [number, number] {
  if (count === 1) return [0, 1];
  if (count <= 2 * keep) throw new FairError(`fairing a net ${count} control points across one direction and holding ${keep} at each edge leaves nothing to move`);
  return [keep, count - keep];
}

/** Which control points a run may move, and where each sits in the banded system. */
interface Interior {
  readonly points: number[];
  readonly slot: (number | null)[];
  readonly cols: number;
  readonly rows: number;
}

class Net {
  readonly gram: [Gram, Gram];
  readonly terms: (readonly [number, number, number])[];
  constructor(readonly net: ControlNet) {
    const { degree, knots, count, points } = net;
    if (count[0] * count[1] !== points.length) throw new FairError("the surface's control net is not rectangular");
    if (points.length > MAX_FAIR_POINTS) throw new FairError(`fairing ${count[0]} × ${count[1]} control points is too many (at most ${MAX_FAIR_POINTS} in all)`);
    for (let d = 0; d < 2; d++) {
      const p = degree[d]!, c = count[d]!, kn = knots[d]!;
      if (p > MAX_FAIR_DEGREE) throw new FairError(`fairing a spline of degree ${p} (at most ${MAX_FAIR_DEGREE})`);
      if (c <= p) throw new FairError(`${c} control points is too few across one direction of a spline of degree ${p}`);
      if (kn.length !== c + p + 1) throw new FairError(`${kn.length} knots across one direction, expected ${c + p + 1} for ${c} control points of degree ${p}`);
      if (kn.length > MAX_KNOTS) throw new FairError(`fairing: ${kn.length} knots (at most ${MAX_KNOTS})`);
      if (kn.some((k) => !Number.isFinite(k))) throw new FairError("fairing: a knot is not a finite number");
      if (kn.some((k, i) => i > 0 && k < kn[i - 1]!)) throw new FairError("fairing: knots must not decrease");
      if (!(kn[p]! < kn[c]!)) throw new FairError("the fairing's parameter range is empty");
    }
    this.terms = SURFACE_ENERGY.filter(([ru, rv]) => ru <= degree[0] && rv <= degree[1]);
    if (!this.terms.length) throw new FairError(`a net of degree ${degree[0]} × ${degree[1]} does not bend: there is nothing to fair`);
    this.gram = [new Gram(degree[0], knots[0], count[0]), new Gram(degree[1], knots[1], count[1])];
  }

  private index(i: number, j: number): number {
    return j * this.net.count[0] + i;
  }

  /** The energy Pᵀ·G·P of `ctrl` and, in `grad`, G·P. */
  energyGradient(ctrl: readonly Vec3[], grad: Vec3[]): number {
    const [cu, cv] = this.net.count;
    const [pu, pv] = this.net.degree;
    let energy = 0;
    for (let j = 0; j < cv; j++)
      for (let i = 0; i < cu; i++) {
        const acc: [number, number, number] = [0, 0, 0];
        for (const [ru, rv, w] of this.terms)
          for (let l = Math.max(0, j - pv); l <= Math.min(j + pv, cv - 1); l++)
            for (let k = Math.max(0, i - pu); k <= Math.min(i + pu, cu - 1); k++) {
              const a = w * this.gram[0].at(ru, i, k) * this.gram[1].at(rv, j, l);
              if (a === 0) continue;
              const p = ctrl[this.index(k, l)]!;
              acc[0] += a * p[0], acc[1] += a * p[1], acc[2] += a * p[2];
            }
        const at = this.index(i, j);
        energy += dot(ctrl[at]!, acc);
        grad[at] = acc;
      }
    return energy;
  }

  /** G over the interior, banded and factorised. */
  system(interior: Interior): Band {
    const [cu, cv] = this.net.count;
    const [pu, pv] = this.net.degree;
    const rows = cv > 1 ? Math.min(Math.max(0, interior.rows - 1), pv) : 0;
    const band = new Band(interior.points.length, pu + rows * interior.cols);
    interior.points.forEach((at, r) => {
      const i = at % cu, j = Math.floor(at / cu);
      for (const [ru, rv, w] of this.terms)
        for (let l = Math.max(0, j - pv); l <= Math.min(j + pv, cv - 1); l++)
          for (let k = Math.max(0, i - pu); k <= Math.min(i + pu, cu - 1); k++) {
            const s = interior.slot[this.index(k, l)];
            if (s == null) continue;
            band.add(r, s, w * this.gram[0].at(ru, i, k) * this.gram[1].at(rv, j, l));
          }
    });
    return band.factorise();
  }

  interior(keep: number): Interior {
    const [cu, cv] = this.net.count;
    const [i0, i1] = freeSpan(cu, keep);
    const [j0, j1] = freeSpan(cv, keep);
    const points: number[] = [];
    const slot: (number | null)[] = new Array(cu * cv).fill(null);
    for (let j = j0; j < j1; j++)
      for (let i = i0; i < i1; i++) {
        slot[this.index(i, j)] = points.length;
        points.push(this.index(i, j));
      }
    if (points.length < 2) throw new FairError(`fairing needs at least two interior control points; this ${cu} × ${cv} net has ${points.length}`);
    return { points, slot, cols: i1 - i0, rows: j1 - j0 };
  }

  /** Whether holding `keep` layers at each end holds every control point. */
  allHeld(keep: number): boolean {
    return this.net.count.some((c) => c > 1 && c <= 2 * keep);
  }

  unmoved(): FairReport {
    const grad: Vec3[] = new Array(this.net.points.length);
    const energy = this.energyGradient(this.net.points, grad);
    if (!Number.isFinite(energy)) throw new FairError("the fairness energy of this net is not a finite number");
    const e = Math.max(0, energy);
    return { energyBefore: e, energyAfter: e, steps: 0, movement: 0, energyTrace: [] };
  }

  fair(opts: FairOptions): { points: Vec3[]; report: FairReport } {
    const ctrl = this.net.points;
    if (ctrl.some((p) => p.some((x) => !Number.isFinite(x)))) throw new FairError("a control point is not a finite number");
    const interior = this.interior(opts.keepEdges ? 2 : 1);
    const system = this.system(interior);
    let current: Vec3[] = ctrl.map((p) => [p[0], p[1], p[2]]);
    const grad: Vec3[] = new Array(ctrl.length);
    const before = this.energyGradient(ctrl, grad);
    if (!Number.isFinite(before)) throw new FairError("the fairness energy of this net is not a finite number");
    const energyBefore = Math.max(0, before);
    const size = interiorSize(interior, ctrl);
    const n = interior.points.length;
    const step: [number, number, number][] = Array.from({ length: n }, () => [0, 0, 0]);
    const b = new Float64Array(n);
    const trace: number[] = [];
    for (let it = 0; it < opts.iterations; it++) {
      const eNow = this.energyGradient(current, grad);
      if (!Number.isFinite(eNow)) break;
      for (let c = 0; c < 3; c++) {
        interior.points.forEach((at, k) => (b[k] = -grad[at]![c]!));
        system.solve(b);
        b.forEach((v, k) => (step[k]![c] = v));
      }
      if (step.every((d) => d[0] === 0 && d[1] === 0 && d[2] === 0)) break;
      let s = Math.min(opts.strength, limit(interior, ctrl, current, step, opts.tolerance));
      if (!(s > 0)) break;
      const longest = step.reduce((m, d) => Math.max(m, Math.abs(d[0]), Math.abs(d[1]), Math.abs(d[2])), 0);
      if (s * longest <= MIN_STEP * size) break;
      let taken = false;
      for (let h = 0; h < MAX_HALVINGS; h++) {
        const candidate = current.slice();
        interior.points.forEach((at, k) => {
          const p = current[at]!, d = step[k]!;
          candidate[at] = [p[0] + s * d[0], p[1] + s * d[1], p[2] + s * d[2]];
        });
        const e = this.energyGradient(candidate, grad);
        if (e < eNow) {
          current = candidate;
          trace.push(Math.max(0, e));
          taken = true;
          break;
        }
        s *= 0.5;
        if (s <= MIN_STEP) break;
      }
      if (!taken) break;
    }
    const movement = interior.points.reduce((m, at) => Math.max(m, dist(ctrl[at]!, current[at]!)), 0);
    return { points: current, report: { energyBefore, energyAfter: trace.at(-1) ?? energyBefore, steps: trace.length, movement, energyTrace: trace } };
  }
}

/** The farthest interior control point from the first one: a step far below this is rounding. */
function interiorSize(interior: Interior, ctrl: readonly Vec3[]): number {
  const first = ctrl[interior.points[0]!];
  if (!first) return 0;
  return interior.points.reduce((m, at) => Math.max(m, dist(first, ctrl[at]!)), 0);
}

/** The largest fraction s ≤ 1 of the step `d` that keeps every interior point within `tolerance` of `input`:
 *  ‖Δ + s·d‖ ≤ tol, the positive root of a quadratic in s. */
function limit(interior: Interior, input: readonly Vec3[], current: readonly Vec3[], d: readonly Vec3[], tolerance: number): number {
  let s = 1;
  interior.points.forEach((at, k) => {
    const dv = d[k]!, cv = current[at]!, iv = input[at]!;
    const a = dot(dv, dv);
    if (a <= 0) return;
    const delta: Vec3 = [cv[0] - iv[0], cv[1] - iv[1], cv[2] - iv[2]];
    const b = 2 * dot(delta, dv);
    const c = dot(delta, delta) - tolerance * tolerance;
    const disc = b * b - 4 * a * c;
    const root = disc >= 0 ? (-b + Math.sqrt(disc)) / (2 * a) : 0;
    // A NaN root stops the run rather than leaking into a control point.
    s = Math.min(s, Number.isNaN(root) ? 0 : Math.max(root, 0));
  });
  return Math.min(1, Math.max(0, s * TOLERANCE_SLACK));
}

/** Fair a control net (upstream's fair_net, with held_face's shortcut): the interior moves, the held layers stay
 *  bit-identical. A net whose held layers are the whole of it comes back unmoved, `moved` false. Throws FairError. */
export function fairNet(net: ControlNet, opts: FairOptions): { points: Vec3[]; report: FairReport; moved: boolean } {
  const bad = fairOptionsError(opts);
  if (bad) throw new FairError(bad);
  const n = new Net(net);
  if (n.allHeld(opts.keepEdges ? 2 : 1)) return { points: net.points.map((p) => [p[0], p[1], p[2]]), report: n.unmoved(), moved: false };
  return { ...n.fair(opts), moved: true };
}

/** Several faces' reports as one (upstream's fair_faces): energies summed, the longest run, the largest movement, the trace
 *  summed step by step (a face that stopped early keeps its last energy). */
export function combinedReport(reports: readonly FairReport[]): FairReport {
  const longest = Math.max(0, ...reports.map((r) => r.energyTrace.length));
  return {
    energyBefore: reports.reduce((s, r) => s + r.energyBefore, 0),
    energyAfter: reports.reduce((s, r) => s + r.energyAfter, 0),
    steps: Math.max(0, ...reports.map((r) => r.steps)),
    movement: Math.max(0, ...reports.map((r) => r.movement)),
    energyTrace: Array.from({ length: longest }, (_, k) => reports.reduce((s, r) => s + (r.energyTrace[k] ?? r.energyAfter), 0)),
  };
}
