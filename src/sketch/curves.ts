// Adapted from solidcraft crates/sketch/src/curves.rs and periodic.rs at 578451de9388ba33580966cf0a486fdaa17e9eee
// (MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md).
//
// Free-form sketch curves: splines through fit points (natural cubic, chord-length; or periodic, closing C2),
// clamped uniform B-splines over control points, and ellipses. Pure functions on positions, so the solver, the
// profile finder, the kernel and the overlay evaluate the same curve. Not ported: projected NURBS edges. A conic is a
// control spline with weights here, not a type of its own.

import type { Vec2 } from "../kernel/types.js";

/** Most points a spline may have. */
export const MAX_SPLINE_POINTS = 500;
/** Polyline samples per spline span / ellipse quarter. */
export const SPAN_SAMPLES = 24;
/** Highest degree of a control spline (and so of a Bézier piece). */
export const MAX_BEZIER_DEGREE = 9;
/** model.ts MODEL_RANGE_MM, repeated so this file depends on no model code. */
const RANGE = 1e6;

/** A cubic Bézier piece: start, two controls, end. */
export type Cubic = [Vec2, Vec2, Vec2, Vec2];
/** Cubic Hermite data of one span: start, end, start and end derivatives in span-parameter units. */
export type HermiteSpan = [Vec2, Vec2, Vec2, Vec2];

const add = (a: Vec2, b: Vec2): Vec2 => [a[0] + b[0], a[1] + b[1]];
const sub = (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]];
const mul = (a: Vec2, s: number): Vec2 => [a[0] * s, a[1] * s];
const dot = (a: Vec2, b: Vec2): number => a[0] * b[0] + a[1] * b[1];
const cross = (a: Vec2, b: Vec2): number => a[0] * b[1] - a[1] * b[0];
/** The length of (x, y) as `Math.sqrt` rounds it: `Math.hypot` may differ by an ulp between JavaScript engines, and a
 *  recorded step keeps what lengths give (an ellipse's minor radius, the solver's seeds) to the last bit. Every sketch
 *  module that must round so takes this one. */
export const len = (x: number, y: number): number => Math.sqrt(x * x + y * y);
const dist = (a: Vec2, b: Vec2): number => len(a[0] - b[0], a[1] - b[1]);
/** How far apart two places are, by `len`: model.ts dist for a place that a step records. */
export const apart = (a: Vec2, b: Vec2): number => len(a[0] - b[0], a[1] - b[1]);

export const lerp = (a: Vec2, b: Vec2, t: number): Vec2 => [a[0] * (1 - t) + b[0] * t, a[1] * (1 - t) + b[1] * t];
const same = (a: Vec2, b: Vec2): boolean => a[0] === b[0] && a[1] === b[1];
const inRange = (p: Vec2): boolean => p.every((x) => Number.isFinite(x) && Math.abs(x) < RANGE);

/** The unit vector along `v`, or null for a zero or non-finite one. */
function normalized(v: Vec2): Vec2 | null {
  const l = len(v[0], v[1]);
  return Number.isFinite(l) && l > 1e-300 ? [v[0] / l, v[1] / l] : null;
}

/** Natural cubic interpolation through `p` (chord-length parameters, natural ends): per span its Hermite data. */
export function fitSpans(p: readonly Vec2[]): HermiteSpan[] {
  const n = p.length;
  if (n < 2) return [];
  const h = p.slice(1).map((q, i) => Math.max(dist(p[i]!, q), 1e-9));
  if (n === 2) {
    const d = sub(p[1]!, p[0]!);
    return [[p[0]!, p[1]!, d, d]];
  }
  // Second derivatives M (M0 = Mn = 0) by the tridiagonal (Thomas) solve.
  const m = n - 2;
  const diag: number[] = [], up: number[] = [], low: number[] = [], rhs: Vec2[] = [];
  for (let i = 0; i < m; i++) {
    const h0 = h[i]!, h1 = h[i + 1]!;
    diag.push(2 * (h0 + h1));
    low.push(h0);
    up.push(h1);
    rhs.push(mul(sub(mul(sub(p[i + 2]!, p[i + 1]!), 1 / h1), mul(sub(p[i + 1]!, p[i]!), 1 / h0)), 6));
  }
  for (let i = 1; i < m; i++) {
    const w = low[i]! / diag[i - 1]!;
    diag[i] = diag[i]! - w * up[i - 1]!;
    rhs[i] = sub(rhs[i]!, mul(rhs[i - 1]!, w));
  }
  const sol: Vec2[] = new Array(m);
  for (let i = m - 1; i >= 0; i--) {
    const next = i + 1 < m ? mul(sol[i + 1]!, up[i]!) : ([0, 0] as Vec2);
    sol[i] = mul(sub(rhs[i]!, next), 1 / diag[i]!);
  }
  const mm = (i: number): Vec2 => (i === 0 || i === n - 1 ? [0, 0] : sol[i - 1]!);
  const out: HermiteSpan[] = [];
  for (let i = 0; i < n - 1; i++) {
    const hi = h[i]!;
    const slope = mul(sub(p[i + 1]!, p[i]!), 1 / hi);
    // First derivatives per unit chord parameter at both ends of the span.
    const d0 = sub(slope, mul(add(mul(mm(i), 2), mm(i + 1)), hi / 6));
    const d1 = add(slope, mul(add(mm(i), mul(mm(i + 1), 2)), hi / 6));
    out.push([p[i]!, p[i + 1]!, mul(d0, hi), mul(d1, hi)]);
  }
  return out;
}

/** The cubic Bézier pieces of a natural fit spline (exact: each span is a cubic Hermite). */
export function fitBeziers(p: readonly Vec2[]): Cubic[] {
  return fitSpans(p).map(([p0, p1, t0, t1]) => [p0, add(p0, mul(t0, 1 / 3)), sub(p1, mul(t1, 1 / 3)), p1]);
}

const PERIODIC_ERROR = "periodic fit spline needs 3 distinct cyclic samples, an exact closing point, and regular bounded chords";

/** Throws unless `points` is a closed fit-point list a periodic spline can take: 4…500 points, the last exactly the
 *  first, every point in range, no chord shorter than 1e-9 mm, and at least 3 distinct points. */
export function validatePeriodicPoints(points: readonly Vec2[]): void {
  const bad = () => new RangeError(PERIODIC_ERROR);
  if (points.length < 4 || points.length > MAX_SPLINE_POINTS || !same(points[0]!, points[points.length - 1]!) || !points.every(inRange)) throw bad();
  for (let i = 0; i + 1 < points.length; i++) {
    const h = dist(points[i]!, points[i + 1]!);
    if (!Number.isFinite(h) || h <= 1e-9) throw bad();
  }
  const distinct: Vec2[] = [];
  for (const p of points) {
    if (!distinct.some((q) => same(q, p))) distinct.push(p);
    if (distinct.length === 3) return;
  }
  throw bad();
}

/** The cubic Bézier pieces of a periodic (cyclic C2) fit spline through `points`, whose last point closes onto the
 *  first. Throws a RangeError for points it cannot close (validatePeriodicPoints) or a singular system. */
export function periodicBeziers(points: readonly Vec2[]): Cubic[] {
  validatePeriodicPoints(points);
  const bad = () => new RangeError(PERIODIC_ERROR);
  const n = points.length - 1;
  const h = points.slice(1).map((q, i) => dist(points[i]!, q));
  const diagonal: number[] = [], rhs: Vec2[] = [];
  for (let i = 0; i < n; i++) {
    const prev = (i + n - 1) % n;
    diagonal.push(2 * (h[prev]! + h[i]!));
    rhs.push(mul(sub(mul(sub(points[i + 1]!, points[i]!), 1 / h[i]!), mul(sub(points[i]!, points[prev]!), 1 / h[prev]!)), 6));
  }
  // The cyclic system minus its two corner entries (a rank-one correction, Sherman–Morrison); every pivot checked.
  const corner = h[n - 1]!;
  const gamma = -diagonal[0]!;
  diagonal[0] = diagonal[0]! - gamma;
  diagonal[n - 1] = diagonal[n - 1]! - (corner * corner) / gamma;
  const solve = (r: Vec2[]): Vec2[] => {
    const d = diagonal.slice();
    for (let i = 1; i < n; i++) {
      if (!Number.isFinite(d[i - 1]!) || Math.abs(d[i - 1]!) < 1e-12 * (h[i - 1]! + h[(i + n - 2) % n]!)) throw bad();
      const factor = h[i - 1]! / d[i - 1]!;
      d[i] = d[i]! - factor * h[i - 1]!;
      r[i] = sub(r[i]!, mul(r[i - 1]!, factor));
    }
    for (let i = n - 1; i >= 0; i--) {
      if (!Number.isFinite(d[i]!) || Math.abs(d[i]!) < 1e-12 * (h[i]! + h[(i + n - 1) % n]!)) throw bad();
      const next = i + 1 < n ? mul(r[i + 1]!, h[i]!) : ([0, 0] as Vec2);
      r[i] = mul(sub(r[i]!, next), 1 / d[i]!);
      if (!r[i]!.every(Number.isFinite)) throw bad();
    }
    return r;
  };
  const second = solve(rhs);
  const correctionRhs: Vec2[] = Array.from({ length: n }, () => [0, 0] as Vec2);
  correctionRhs[0] = [gamma, 0];
  correctionRhs[n - 1] = [corner, 0];
  const correction = solve(correctionRhs);
  const denominator = 1 + correction[0]![0] + (corner * correction[n - 1]![0]) / gamma;
  if (!Number.isFinite(denominator) || Math.abs(denominator) <= 1e-12) throw bad();
  const factor = mul(add(second[0]!, mul(second[n - 1]!, corner / gamma)), 1 / denominator);
  for (let i = 0; i < n; i++) second[i] = sub(second[i]!, mul(factor, correction[i]![0]));
  const out: Cubic[] = [];
  for (let i = 0; i < n; i++) {
    const next = (i + 1) % n;
    const chord = sub(points[i + 1]!, points[i]!);
    const k = (h[i]! * h[i]!) / 6;
    const t0 = sub(chord, mul(add(mul(second[i]!, 2), second[next]!), k));
    const t1 = add(chord, mul(add(second[i]!, mul(second[next]!, 2)), k));
    const cubic: Cubic = [points[i]!, add(points[i]!, mul(t0, 1 / 3)), sub(points[i + 1]!, mul(t1, 1 / 3)), points[i + 1]!];
    if (!cubic.every(inRange)) throw bad();
    out.push(cubic);
  }
  return out;
}

/** Fit pieces in the chosen mode: periodic (closing C2) or natural ends; or through tangent `handles`. */
export function fitBeziersMode(p: readonly Vec2[], periodic: boolean, handles?: readonly Vec2[]): Cubic[] {
  return handles ? handleBeziers(p, handles, periodic) : periodic ? periodicBeziers(p) : fitBeziers(p);
}

/** A handle nearer to its fit point than this gives the curve no direction there. */
export const SHORT_HANDLE = 1e-9;

/** What the handle at fit point `i` is measured against (upstream handle_unit): a third of the mean chord beside it, of the
 *  one chord at an open spline's end. The handle stands off its point by the curve's derivative per unit of chord times this. */
export function handleUnit(p: readonly Vec2[], periodic: boolean, i: number): number {
  const before = i > 0 ? dist(p[i - 1]!, p[i]!) : periodic ? dist(p[p.length - 2]!, p[p.length - 1]!) : null;
  const after = i + 1 < p.length ? dist(p[i]!, p[i + 1]!) : null;
  return Math.max((before !== null && after !== null ? (before + after) / 2 : (before ?? after ?? 0)) / 3, 1e-9);
}

/** Whether the handle at fit point `i` lies behind it, against the curve's direction: an open spline's last. */
const handleBehind = (p: readonly Vec2[], periodic: boolean, i: number): boolean => !periodic && i === p.length - 1;

/** Where the handle at fit point `i` stands for the derivative `d` (per unit of chord) there, and the other way round. */
export const handleAt = (p: readonly Vec2[], periodic: boolean, i: number, d: Vec2): Vec2 => add(p[i]!, mul(d, (handleBehind(p, periodic, i) ? -1 : 1) * handleUnit(p, periodic, i)));
export const handleDerivative = (p: readonly Vec2[], periodic: boolean, i: number, h: Vec2): Vec2 => mul(sub(h, p[i]!), (handleBehind(p, periodic, i) ? -1 : 1) / handleUnit(p, periodic, i));

/** The derivatives per unit of chord a spline without handles has at its fit points (a periodic one's last left out). */
export function fitDerivatives(p: readonly Vec2[], periodic: boolean): Vec2[] {
  const pieces = fitBeziersMode(p, periodic);
  const from = (c: Cubic): Vec2 => mul(sub(c[1], c[0]), 3 / Math.max(dist(c[0], c[3]), 1e-9));
  const last = pieces[pieces.length - 1];
  return [...pieces.map(from), ...(periodic || !last ? [] : [mul(sub(last[3], last[2]), 3 / Math.max(dist(last[0], last[3]), 1e-9))])];
}

/** The handles that leave a fit spline as it is (upstream fit_tangent_handles): one for each fit point, a periodic one's last
 *  left out. One without length gets a hair along the chord, so that it can be taken hold of. */
export function naturalHandles(p: readonly Vec2[], periodic: boolean): Vec2[] {
  return fitDerivatives(p, periodic).map((d, i) => {
    const h = handleAt(p, periodic, i, d);
    if (dist(h, p[i]!) > SHORT_HANDLE) return h;
    const behind = handleBehind(p, periodic, i), chord = normalized(behind ? sub(p[i - 1]!, p[i]!) : sub(p[i + 1]!, p[i]!));
    return chord ? add(p[i]!, mul(chord, 1e-6)) : h;
  });
}

/** The cubic Bézier pieces through `p` with the tangents its `handles` give (upstream fit_beziers_with_handles): the two
 *  pieces at a fit point leave it with one derivative per unit of chord, so the curve stays smooth there. */
export function handleBeziers(p: readonly Vec2[], handles: readonly Vec2[], periodic: boolean): Cubic[] {
  const n = periodic ? p.length - 1 : p.length;
  if (p.length < 2 || handles.length !== n || ![...p, ...handles].every(inRange)) throw new RangeError("a spline has one tangent handle for each of its fit points");
  if (periodic) validatePeriodicPoints(p);
  const d = handles.map((h, i) => handleDerivative(p, periodic, i, h));
  return p.slice(1).map((b, i): Cubic => {
    const a = p[i]!, third = Math.max(dist(a, b), 1e-9) / 3;
    const c: Cubic = [a, add(a, mul(d[i]!, third)), sub(b, mul(d[(i + 1) % n]!, third)), b];
    if (!c.every(inRange)) throw new RangeError("a tangent handle takes the spline out of range");
    return c;
  });
}

/** The clamped uniform knot vector of `n` control points at degree `k`. */
function clampedKnots(n: number, k: number): number[] {
  const spans = n - k;
  const knots = new Array<number>(k + 1).fill(0);
  for (let i = 1; i < spans; i++) knots.push(i / spans);
  for (let i = 0; i <= k; i++) knots.push(1);
  return knots;
}

/** The degree a control spline of `n` points is evaluated at: `degree` clamped to 1…min(n − 1, MAX_BEZIER_DEGREE). */
function effectiveDegree(n: number, degree: number): number {
  return Math.max(1, Math.min(Math.min(Math.max(degree, 1), MAX_BEZIER_DEGREE), n - 1));
}

/** Point of the clamped uniform B-spline of `degree` over control points `p` at `t` in [0, 1] (de Boor). */
export function bsplineAt(p: readonly Vec2[], degree: number, t: number): Vec2 {
  const n = p.length;
  if (n === 0) return [0, 0];
  if (n === 1) return p[0]!;
  const k = effectiveDegree(n, degree), spans = n - k;
  // clampedKnots(n, k)[i] without building it: a polyline evaluates thousands of points, each in O(degree²).
  const knot = (i: number): number => (i <= k ? 0 : i >= n ? 1 : (i - k) / spans);
  // The span holding t (the last knot ≤ t), from its estimate, settled against the knots as they round.
  const guess = k + Math.floor(t * spans);
  let s = Number.isFinite(guess) ? Math.min(Math.max(guess, k), n - 1) : k;
  while (s + 1 < n && knot(s + 1) <= t) s++;
  while (s > k && knot(s) > t) s--;
  const d: Vec2[] = [];
  for (let j = 0; j <= k; j++) d.push(p[j + s - k] ?? [0, 0]);
  for (let r = 1; r <= k; r++) {
    for (let j = k; j >= r; j--) {
      const i0 = j + s - k;
      const lo = knot(i0), hi = knot(i0 + k + 1 - r);
      const a = hi - lo > 1e-15 ? (t - lo) / (hi - lo) : 0;
      d[j] = lerp(d[j - 1]!, d[j]!, a);
    }
  }
  return d[k]!;
}

/** The Bézier pieces (each `degree + 1` points) of the clamped uniform B-spline over `ctrl` (Boehm knot insertion
 *  until every interior knot has multiplicity `degree`). The degree is clamped as `bsplineAt` clamps it. */
export function bsplineBeziers(ctrl: readonly Vec2[], degree: number): Vec2[][] {
  const n = ctrl.length;
  if (n < 2) return [];
  const k = effectiveDegree(n, degree);
  const spans = n - k;
  const knots = clampedKnots(n, k);
  let pts: Vec2[] = ctrl.slice();
  for (let s = 1; s < spans; s++) {
    const u = s / spans;
    for (let rep = 1; rep < k; rep++) {
      // The span holding u (the last knot ≤ u).
      let span = -1;
      for (let i = knots.length - 1; i >= 0; i--) if (knots[i]! <= u + 1e-15) { span = i; break; }
      if (span < 0) break;
      const q: Vec2[] = [];
      for (let i = 0; i <= pts.length; i++) {
        if (i + k <= span) {
          if (i < pts.length) q.push(pts[i]!);
        } else if (i > span) {
          if (i - 1 < pts.length) q.push(pts[i - 1]!);
        } else {
          const lo = knots[i] ?? 0, hi = knots[i + k] ?? 1;
          const a = hi - lo > 1e-15 ? (u - lo) / (hi - lo) : 0;
          if (i >= 1 && i < pts.length) q.push(lerp(pts[i - 1]!, pts[i]!, a));
        }
      }
      knots.splice(span + 1, 0, u);
      pts = q;
    }
  }
  const out: Vec2[][] = [];
  for (let i = 0; i + k < pts.length; i += k) out.push(pts.slice(i, i + k + 1));
  return out;
}

function bezierAt(c: readonly Vec2[], t: number): Vec2 {
  let v = c.slice();
  while (v.length > 1) v = v.slice(1).map((b, i) => lerp(v[i]!, b, t));
  return v[0] ?? [0, 0];
}

/** The point at `t` of a rational Bézier piece with points `c` and weights `w`. */
export function rationalAt(c: readonly Vec2[], w: readonly number[], t: number): Vec2 {
  let v = c.map((q, i): [number, number, number] => [q[0] * w[i]!, q[1] * w[i]!, w[i]!]);
  while (v.length > 1) v = v.slice(1).map((b, i): [number, number, number] => [v[i]![0] * (1 - t) + b[0] * t, v[i]![1] * (1 - t) + b[1] * t, v[i]![2] * (1 - t) + b[2] * t]);
  const [x, y, z] = v[0]!;
  return [x / z, y / z];
}

/** `all` (the points or the weights of rational Bézier pieces of `degree`, end to end) piece by piece: neighbours share one. */
export function endToEnd<T>(all: readonly T[], degree: number): T[][] {
  return Array.from({ length: Math.floor((all.length - 1) / degree) }, (_, k) => all.slice(k * degree, (k + 1) * degree + 1));
}

/** Polyline of a spline: SPAN_SAMPLES per span, ending on the curve's end. `weights`: its points are those of rational
 *  Bézier pieces, end to end. `handles`: a fit spline's tangent handles. */
export function splinePolyline(p: readonly Vec2[], control: boolean, degree: number, periodic: boolean, weights?: readonly number[], handles?: readonly Vec2[]): Vec2[] {
  if (p.length < 2) return p.slice();
  if (weights) {
    const w = endToEnd(weights, degree);
    return [...endToEnd(p, degree).flatMap((c, k) => Array.from({ length: SPAN_SAMPLES }, (_, i) => rationalAt(c, w[k]!, i / SPAN_SAMPLES))), p[p.length - 1]!];
  }
  if (control) {
    const n = p.length, k = effectiveDegree(n, degree);
    const total = SPAN_SAMPLES * (n - k);
    return Array.from({ length: total + 1 }, (_, i) => bsplineAt(p, degree, i / total));
  }
  let pieces: Cubic[];
  try {
    pieces = fitBeziersMode(p, periodic, handles);
  } catch {
    return [];
  }
  const out: Vec2[] = [];
  for (const c of pieces) for (let i = 0; i < SPAN_SAMPLES; i++) out.push(bezierAt(c, i / SPAN_SAMPLES));
  out.push(periodic ? p[0]! : p[p.length - 1]!);
  return out;
}

/** The exact Bézier pieces of a spline: cubics for a fit spline, `degree + 1` points each for a control spline. One with
 *  weights (`weighted`) has its pieces' points end to end, and `endToEnd` of them is the weights of each piece. */
export function splineBeziers(p: readonly Vec2[], control: boolean, degree: number, periodic: boolean, weighted = false, handles?: readonly Vec2[]): Vec2[][] {
  return weighted ? endToEnd(p, degree) : control ? bsplineBeziers(p, degree) : fitBeziersMode(p, periodic, handles);
}

/** Points that bound a Bézier piece: its ends and where it turns along x or y, found between samples of its derivative.
 *  The box round them is the curve's own, not its control points'. */
export function bezierExtremes(c: readonly Vec2[]): Vec2[] {
  const n = c.length - 1;
  const out: Vec2[] = n >= 0 ? [c[0]!, c[n]!] : [];
  if (n < 2) return out;
  const slopes = c.slice(1).map((q, i): Vec2 => sub(q, c[i]!));
  const steps = 8 * n;
  for (const axis of [0, 1] as const) {
    // A derivative whose coefficients keep one sign has no zero: the piece runs one way along this axis.
    if (slopes.every((v) => v[axis] >= 0) || slopes.every((v) => v[axis] <= 0)) continue;
    const slope = (t: number) => bezierAt(slopes, t)[axis];
    let t0 = 0, s0 = slope(0);
    for (let i = 1; i <= steps; i++) {
      const t1 = i / steps, s1 = slope(t1);
      if (s0 === 0) out.push(bezierAt(c, t0));
      else if (s0 * s1 < 0) {
        let lo = t0, hi = t1;
        for (let k = 0; k < 50; k++) {
          const mid = (lo + hi) / 2;
          if (slope(mid) * s0 > 0) lo = mid;
          else hi = mid;
        }
        out.push(bezierAt(c, (lo + hi) / 2));
      }
      (t0 = t1), (s0 = s1);
    }
  }
  return out;
}

/** Point on the ellipse with centre `c`, major-axis end `m` and minor radius `r` at angle `t` (radians, from `m`
 *  counter-clockwise). */
export function ellipsePoint(c: Vec2, m: Vec2, r: number, t: number): Vec2 {
  const u = sub(m, c);
  const a = Math.max(len(u[0], u[1]), 1e-12);
  const v = mul([-u[1], u[0]], r / a);
  return add(add(c, mul(u, Math.cos(t))), mul(v, Math.sin(t)));
}

/** Closed polyline of an ellipse: 4·SPAN_SAMPLES chords, the last point equal to the first. */
export function ellipsePolyline(c: Vec2, m: Vec2, r: number): Vec2[] {
  const n = SPAN_SAMPLES * 4;
  return Array.from({ length: n + 1 }, (_, i) => ellipsePoint(c, m, r, (2 * Math.PI * i) / n));
}

/** The minor radius that makes the ellipse with centre `c` and major-axis end `m` pass through `q` (sketch.ellipse's
 *  `minor` point). Throws a RangeError when the major end is the centre or `q` lies outside the major axis span. */
export function ellipseMinorFromPoint(c: Vec2, m: Vec2, q: Vec2): number {
  const u = normalized(sub(m, c));
  if (!u) throw new RangeError("the major axis end must differ from the centre");
  const a = dist(c, m);
  const d = sub(q, c);
  const x = dot(d, u), y = Math.abs(cross(d, u));
  const k = 1 - (x / a) ** 2;
  if (!(k > 1e-12)) throw new RangeError("the minor point must lie within the major axis span");
  return y / Math.sqrt(k);
}

/** The point of polyline `poly` nearest to `q`: the point, its distance, the index of its segment and the share
 *  `t` along that segment. A single point is segment 0 at t 0; an empty polyline gives distance Infinity. */
export function nearestOnPolyline(poly: readonly Vec2[], q: Vec2): { point: Vec2; distance: number; index: number; t: number } {
  if (poly.length === 0) return { point: q, distance: Infinity, index: 0, t: 0 };
  if (poly.length === 1) return { point: poly[0]!, distance: dist(poly[0]!, q), index: 0, t: 0 };
  let best = { point: poly[0]!, distance: Infinity, index: 0, t: 0 };
  for (let i = 0; i + 1 < poly.length; i++) {
    const a = poly[i]!, d = sub(poly[i + 1]!, a);
    const l2 = dot(d, d);
    const t = l2 > 0 ? Math.min(Math.max(dot(sub(q, a), d) / l2, 0), 1) : 0;
    const point = add(a, mul(d, t));
    const distance = dist(point, q);
    if (distance < best.distance) best = { point, distance, index: i, t };
  }
  return best;
}
