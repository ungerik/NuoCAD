// Adapted from solidcraft crates/sketch/src/wire.rs and crates/geom/src/catmull_rom.rs at
// b01cd9515700fedc2f2bc2051b472dc93859d65e (MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md).
//
// The shapes of 3D sketch curves (upstream's wires): the polyline a drawn curve is sampled to from its fit points (a
// point, a line, or the centripetal Catmull–Rom spline through three or more), the exact circular arc through three
// points and its samples, and the clamped uniform B-spline over control points and its samples. Pure functions on
// positions, so the model, the viewport and (later) the kernel's paths read the same curve.

import type { Vec3 } from "../geom/types.js";
import { MODEL_RANGE_MM, radiusInRange } from "./model.js";

/** Most points one wire's polyline may have (upstream MAX_WIRE_POINTS). */
export const MAX_WIRE_POINTS = 100_000;
/** Most fit points of a drawn 3D curve (upstream MAX_FIT_POINTS). */
export const MAX_FIT_POINTS = 500;
/** Fewest control points of a 3D control point spline: two would make a line (upstream MIN_CONTROL_POINTS). */
export const MIN_CONTROL_POINTS = 3;
/** Polyline samples per knot span of a 3D control point spline (upstream CONTROL_SPAN_SAMPLES). */
const CONTROL_SPAN_SAMPLES = 24;
/** Chord-height tolerance (mm) when sampling a drawn 3D arc (upstream ARC_TOL). */
export const ARC_TOL = 1e-3;

/** An exact circular arc drawn in 3D (upstream WireArc): centre, unit normal of its plane, radius, and the arc from
 *  `start` to `end` counter-clockwise about `normal`. */
export interface WireArc {
  readonly center: Vec3;
  readonly normal: Vec3;
  readonly radius: number;
  readonly start: Vec3;
  readonly end: Vec3;
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const addv = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len2 = (a: Vec3): number => dot(a, a);
/** Distance between points; Math.sqrt rather than Math.hypot, which may round differently between engines. */
export const dist3 = (a: Vec3, b: Vec3): number => Math.sqrt(len2(sub(a, b)));
const finite3 = (a: Vec3): boolean => Number.isFinite(a[0]) && Number.isFinite(a[1]) && Number.isFinite(a[2]);

/** A point within the modelling range (upstream in_range3). */
export function inRange3(p: unknown): p is Vec3 {
  return Array.isArray(p) && p.length === 3 && p.every((x) => typeof x === "number" && Number.isFinite(x) && Math.abs(x) <= MODEL_RANGE_MM);
}

/**
 * The circular arc through `start`, `through` and `end`, counter-clockwise about its plane's normal from `start` through
 * `through` to `end` (upstream arc_from_3_points). Null when two points coincide, the points are collinear or the circle
 * is out of range.
 */
export function arcFrom3Points(start: Vec3, through: Vec3, end: Vec3): WireArc | null {
  const b = sub(through, start), c = sub(end, start);
  if (len2(b) < 1e-18 || len2(c) < 1e-18) return null;
  const n = cross(b, c);
  // Collinear points make |n| vanish relative to the chord lengths; the test scales with them.
  if (len2(n) < 1e-18 * len2(b) * len2(c)) return null;
  const nl = Math.sqrt(len2(n));
  const normal: Vec3 = [n[0] / nl, n[1] / nl, n[2] / nl];
  const center = addv(start, mul(addv(mul(cross(n, b), len2(c)), mul(cross(c, n), len2(b))), 0.5 / len2(n)));
  const radius = dist3(center, start);
  if (!finite3(center) || !radiusInRange(radius)) return null;
  return { center, normal, radius, start, end };
}

/** The sweep of an exact 3D arc: the angle in (0, 2π] from `start` to `end` counter-clockwise about `normal`. */
export function arcSweep(arc: WireArc): number {
  const u = sub(arc.start, arc.center), v = sub(arc.end, arc.center);
  const a = Math.atan2(dot(cross(u, v), arc.normal), dot(u, v));
  return a <= 0 ? a + 2 * Math.PI : a;
}

/** The polyline of an exact 3D arc, sampled so every chord's sagitta stays within `tol` (upstream arc_polyline). */
export function arcPolyline(arc: WireArc, tol = ARC_TOL): Vec3[] {
  const sweep = arcSweep(arc);
  if (!(arc.radius > 0) || !Number.isFinite(arc.radius) || !Number.isFinite(sweep)) return [arc.start, arc.end];
  // Sagitta of a chord spanning Δ on a circle of radius r: r(1 − cos(Δ/2)) ≤ tol.
  const maxStep = Math.max(2 * Math.acos(1 - Math.min(Math.max(tol / arc.radius, 0), 1)), 1e-4);
  const n = Math.min(Math.max(Math.ceil(sweep / maxStep), 2), MAX_WIRE_POINTS);
  const u = sub(arc.start, arc.center);
  const e = cross(arc.normal, u); // in the arc's plane, perpendicular to u, the same length
  const out: Vec3[] = [];
  for (let k = 0; k <= n; k++) {
    const t = (sweep * k) / n;
    out.push(k === n ? arc.end : addv(addv(arc.center, mul(u, Math.cos(t))), mul(e, Math.sin(t))));
  }
  return out;
}

/** The degree of the control point spline of `degree` over `n` control points (upstream control_degree). */
function controlDegree(n: number, degree: number): number {
  return Math.max(Math.min(degree, Math.max(n - 1, 0)), 1);
}

/** The knots of the clamped uniform B-spline of degree `k` over `n` control points on [0, 1] (upstream control_knots). */
export function controlKnots(n: number, k: number): number[] {
  const spans = Math.max(n - k, 1);
  const knots: number[] = Array.from({ length: k + 1 }, () => 0);
  for (let i = 1; i < spans; i++) knots.push(i / spans);
  for (let i = 0; i <= k; i++) knots.push(1);
  return knots;
}

/** The point of the clamped uniform B-spline of degree `k` with `knots` over `ctrl` at `t` (de Boor). */
function deBoor(ctrl: readonly Vec3[], k: number, knots: readonly number[], t: number): Vec3 {
  const n = ctrl.length;
  let s = k;
  while (s + 1 < n && knots[s + 1]! <= t) s++;
  const d: Vec3[] = [];
  for (let j = 0; j <= k; j++) d.push(ctrl[j + s - k]!);
  for (let r = 1; r <= k; r++) {
    for (let j = k; j >= r; j--) {
      const i = j + s - k;
      const lo = knots[i]!, hi = knots[i + k + 1 - r]!;
      const a = hi - lo > 1e-15 ? (t - lo) / (hi - lo) : 0;
      d[j] = addv(mul(d[j - 1]!, 1 - a), mul(d[j]!, a));
    }
  }
  return d[k]!;
}

/** The polyline of the control point spline of `degree` over `ctrl` (upstream control_polyline): each knot span sampled
 *  evenly, `CONTROL_SPAN_SAMPLES` to a span, from the first control point to the last. Empty when it does not evaluate. */
export function controlPolyline(ctrl: readonly Vec3[], degree: number): Vec3[] {
  if (ctrl.length < 2 || degree < 1) return [];
  const k = controlDegree(ctrl.length, degree);
  const knots = controlKnots(ctrl.length, k);
  const breaks = [...new Set(knots)];
  const out: Vec3[] = [ctrl[0]!];
  for (let b = 0; b + 1 < breaks.length; b++) {
    const lo = breaks[b]!, hi = breaks[b + 1]!;
    for (let i = 1; i <= CONTROL_SPAN_SAMPLES; i++) out.push(deBoor(ctrl, k, knots, lo + ((hi - lo) * i) / CONTROL_SPAN_SAMPLES));
  }
  // The curve ends on its last control point: the same point, not one rounded beside it.
  out[out.length - 1] = ctrl[ctrl.length - 1]!;
  return out.every(finite3) ? out : [];
}

/** Polyline samples per span of a fit point spline drawn in 3D (upstream catmull_rom SPAN_SAMPLES). */
const FIT_SPAN_SAMPLES = 24;

/** Whether `fit` closes on itself: more than three points, the last on the first (upstream catmull_rom closed). */
function fitClosed(fit: readonly Vec3[]): boolean {
  return fit.length > 3 && dist3(fit[0]!, fit[fit.length - 1]!) < 1e-9;
}

/**
 * The polyline of a drawn 3D curve through `fit` (upstream fit_polyline, catmull_rom::samples): the point itself or the
 * line for one or two points; else the centripetal Catmull–Rom spline through them (alpha ½, Barry–Goldman), sampled
 * `FIT_SPAN_SAMPLES` to a span from the first point. The ends are mirrored (an open curve) or wrap round (a closed one).
 */
export function fitPolyline(fit: readonly Vec3[]): Vec3[] {
  const n = fit.length;
  if (n <= 2) return fit.slice();
  const closed = fitClosed(fit);
  const at = (i: number): Vec3 => {
    if (i >= 0 && i < n) return fit[i]!;
    if (i >= n) return closed ? fit[1]! : sub(mul(fit[n - 1]!, 2), fit[n - 2]!);
    return closed ? fit[n - 2]! : sub(mul(fit[0]!, 2), fit[1]!);
  };
  const tj = (a: Vec3, b: Vec3) => Math.max(Math.sqrt(dist3(a, b)), 1e-9);
  const lerp2 = (a: Vec3, wa: number, b: Vec3, wb: number): Vec3 => addv(mul(a, wa), mul(b, wb));
  const out: Vec3[] = [fit[0]!];
  for (let k = 0; k + 1 < n; k++) {
    const p0 = at(k - 1), p1 = at(k), p2 = at(k + 1), p3 = at(k + 2);
    const t0 = 0, t1 = t0 + tj(p0, p1), t2 = t1 + tj(p1, p2), t3 = t2 + tj(p2, p3);
    for (let s = 1; s <= FIT_SPAN_SAMPLES; s++) {
      const t = t1 + ((t2 - t1) * s) / FIT_SPAN_SAMPLES;
      const a1 = lerp2(p0, (t1 - t) / (t1 - t0), p1, (t - t0) / (t1 - t0));
      const a2 = lerp2(p1, (t2 - t) / (t2 - t1), p2, (t - t1) / (t2 - t1));
      const a3 = lerp2(p2, (t3 - t) / (t3 - t2), p3, (t - t2) / (t3 - t2));
      const b1 = lerp2(a1, (t2 - t) / (t2 - t0), a2, (t - t0) / (t2 - t0));
      const b2 = lerp2(a2, (t3 - t) / (t3 - t1), a3, (t - t1) / (t3 - t1));
      out.push(lerp2(b1, (t2 - t) / (t2 - t1), b2, (t - t1) / (t2 - t1)));
    }
  }
  return out;
}

/**
 * The spline through `fit` (three or more points) exactly, one cubic Bézier per span from fit point to fit point
 * (upstream catmull_rom::beziers): `P1`, `P1 + m1 h/3`, `P2 − m2 h/3`, `P2`, with `h = t2 − t1` and `m` the
 * Barry–Goldman derivatives at the span's ends. Empty for fewer than three points; null when it does not come out finite.
 */
export function fitBeziers(fit: readonly Vec3[]): Vec3[][] | null {
  const n = fit.length;
  if (n < 3) return [];
  const closed = fitClosed(fit);
  const at = (i: number): Vec3 => {
    if (i >= 0 && i < n) return fit[i]!;
    if (i >= n) return closed ? fit[1]! : sub(mul(fit[n - 1]!, 2), fit[n - 2]!);
    return closed ? fit[n - 2]! : sub(mul(fit[0]!, 2), fit[1]!);
  };
  const tj = (a: Vec3, b: Vec3) => Math.max(Math.sqrt(dist3(a, b)), 1e-9);
  const out: Vec3[][] = [];
  for (let k = 0; k + 1 < n; k++) {
    const p0 = at(k - 1), p1 = at(k), p2 = at(k + 1), p3 = at(k + 2);
    const t0 = 0, t1 = t0 + tj(p0, p1), t2 = t1 + tj(p1, p2), t3 = t2 + tj(p2, p3);
    const h = t2 - t1;
    const m1 = addv(sub(mul(sub(p1, p0), 1 / (t1 - t0)), mul(sub(p2, p0), 1 / (t2 - t0))), mul(sub(p2, p1), 1 / h));
    const m2 = addv(sub(mul(sub(p2, p1), 1 / h), mul(sub(p3, p1), 1 / (t3 - t1))), mul(sub(p3, p2), 1 / (t3 - t2)));
    out.push([p1, addv(p1, mul(m1, h / 3)), sub(p2, mul(m2, h / 3)), p2]);
  }
  return out.every((b) => b.every(finite3)) ? out : null;
}

/**
 * The control point spline of `degree` over `ctrl` exactly, as its Bézier pieces in order (upstream
 * Wire::control_curve's spans): every interior knot of the clamped uniform knot vector inserted until it is as many times
 * as the degree (Boehm's knot insertion), each piece then `degree` + 1 consecutive control points. Empty when it does not
 * evaluate.
 */
export function controlBeziers(ctrl: readonly Vec3[], degree: number): Vec3[][] {
  if (ctrl.length < 2 || degree < 1) return [];
  const k = controlDegree(ctrl.length, degree);
  const knots = controlKnots(ctrl.length, k);
  let pts: Vec3[] = ctrl.slice();
  for (const u of [...new Set(knots)].filter((u) => u > 0 && u < 1)) {
    for (let m = knots.filter((x) => x === u).length; m < k; m++) {
      // The span u lies in: the last knot at or before it.
      let s = k;
      while (s + 1 < knots.length && knots[s + 1]! <= u) s++;
      const next: Vec3[] = [];
      for (let i = 0; i <= pts.length; i++) {
        if (i <= s - k) next.push(pts[i]!);
        else if (i <= s - m) {
          const a = (u - knots[i]!) / (knots[i + k]! - knots[i]!);
          next.push(addv(mul(pts[i - 1]!, 1 - a), mul(pts[i]!, a)));
        } else next.push(pts[i - 1]!);
      }
      knots.splice(s + 1, 0, u);
      pts = next;
    }
  }
  const out: Vec3[][] = [];
  for (let j = 0; j + k < pts.length; j += k) out.push(pts.slice(j, j + k + 1));
  return out.every((b) => b.every(finite3)) ? out : [];
}

// ---- exact records of curves promoted off the plane (plan D4) and world motions (sketch_spatial_move.rs) -------------

/** A promoted curve's exact shape (plan 2026-12-18-3d-sketches D4: NuoCAD's own descriptors with upstream's semantics):
 *  a circle or arc as its frame, radius and angle interval, or a (rational, with `weights`) Bézier piece. Upstream keeps
 *  kernel records (WireCurve); these say the same thing in the terms NuoCAD builds in OCCT. */
export type WireExact =
  | { readonly type: "circle"; readonly origin: Vec3; readonly x: Vec3; readonly y: Vec3; readonly radius: number; readonly interval: readonly [number, number] }
  | { readonly type: "bezier"; readonly points: readonly Vec3[]; readonly weights?: readonly number[] };

/** Samples per Bézier piece of a promoted curve's polyline. */
const BEZIER_SAMPLES = 24;

/** How many steps a circle piece's polyline takes (its sagitta `tol`). */
function circleSteps(e: Extract<WireExact, { type: "circle" }>, tol = ARC_TOL): number {
  const maxStep = Math.max(2 * Math.acos(1 - Math.min(Math.max(tol / e.radius, 0), 1)), 1e-4);
  return Math.min(Math.max(Math.ceil(Math.abs(e.interval[1] - e.interval[0]) / maxStep), 2), MAX_WIRE_POINTS);
}

function circleSamples(e: Extract<WireExact, { type: "circle" }>, tol = ARC_TOL): Vec3[] {
  const [a0] = e.interval;
  const sweep = e.interval[1] - a0;
  const n = circleSteps(e, tol);
  const out: Vec3[] = [];
  for (let k = 0; k <= n; k++) {
    const t = a0 + (sweep * k) / n;
    out.push(addv(e.origin, addv(mul(e.x, e.radius * Math.cos(t)), mul(e.y, e.radius * Math.sin(t)))));
  }
  return out;
}

/** A point of a (rational) Bézier piece at `t`, by de Casteljau on homogeneous points. */
function bezierAt(points: readonly Vec3[], weights: readonly number[] | undefined, t: number): Vec3 {
  let h = points.map((p, i) => {
    const w = weights?.[i] ?? 1;
    return [p[0] * w, p[1] * w, p[2] * w, w] as [number, number, number, number];
  });
  while (h.length > 1) h = h.slice(1).map((b, i) => b.map((v, k) => h[i]![k]! * (1 - t) + v * t) as [number, number, number, number]);
  const [x, y, z, w] = h[0]!;
  return [x / w, y / w, z / w];
}

/** The polyline of a promoted curve's exact pieces, in order: an arc's sagitta ARC_TOL, BEZIER_SAMPLES a Bézier piece,
 *  each piece's last sample its exact end and a join sampled once. */
export function exactPolyline(exact: readonly WireExact[]): Vec3[] {
  const out: Vec3[] = [];
  for (const e of exact) {
    const piece = e.type === "circle" ? circleSamples(e) : Array.from({ length: BEZIER_SAMPLES + 1 }, (_, k) => (k === BEZIER_SAMPLES ? e.points[e.points.length - 1]! : bezierAt(e.points, e.weights, k / BEZIER_SAMPLES)));
    out.push(...(out.length ? piece.slice(1) : piece));
  }
  return out;
}

/** How many points exactPolyline makes of these pieces, counted without making them, so a recorded curve too fine to
 *  keep is refused before its samples are built. */
export function exactPointCount(exact: readonly WireExact[]): number {
  return exact.reduce((n, e, i) => n + (e.type === "circle" ? circleSteps(e) : BEZIER_SAMPLES) + (i === 0 ? 1 : 0), 0);
}

/** Whether an exact record is well formed: finite, in range, a positive radius and unit, perpendicular axes, a
 *  Bézier piece of 2 to 10 points with positive weights. */
export function exactValid(e: WireExact): boolean {
  if (e === null || typeof e !== "object") return false;
  if (e.type === "circle") {
    const ok = [e.origin, e.x, e.y].every((v) => Array.isArray(v) && v.length === 3 && inRange3(v));
    const [a0, a1] = Array.isArray(e.interval) ? e.interval : [NaN, NaN];
    return ok && radiusInRange(e.radius) && Math.abs(len2(e.x) - 1) < 1e-9 && Math.abs(len2(e.y) - 1) < 1e-9 && Math.abs(dot(e.x, e.y)) < 1e-9 && Number.isFinite(a0) && Number.isFinite(a1) && a1 > a0 && a1 - a0 <= 2 * Math.PI + 1e-9;
  }
  if (e.type === "bezier") {
    if (!Array.isArray(e.points) || e.points.length < 2 || e.points.length > 10 || !e.points.every((p) => Array.isArray(p) && p.length === 3 && inRange3(p))) return false;
    return e.weights === undefined || (Array.isArray(e.weights) && e.weights.length === e.points.length && e.weights.every((w) => typeof w === "number" && Number.isFinite(w) && w > 0));
  }
  return false;
}

/** A rigid motion of 3D space: `point` moves a point, `dir` turns a direction. */
export interface Motion {
  readonly point: (p: Vec3) => Vec3;
  readonly dir: (v: Vec3) => Vec3;
}

const rotate = (axis: 0 | 1 | 2, rad: number, v: Vec3): Vec3 => {
  const c = Math.cos(rad), s = Math.sin(rad);
  const [x, y, z] = v;
  return axis === 0 ? [x, y * c - z * s, y * s + z * c] : axis === 1 ? [x * c + z * s, y, -x * s + z * c] : [x * c - y * s, x * s + y * c, z];
};

/** Upstream spatial_motion: right-handed turns about world X, then Y, then Z (degrees) through `center`, then `translate`. */
export function spatialMotion(center: Vec3, rotationDeg: Vec3, translate: Vec3): Motion {
  const rad: Vec3 = [(rotationDeg[0] * Math.PI) / 180, (rotationDeg[1] * Math.PI) / 180, (rotationDeg[2] * Math.PI) / 180];
  const turn = (v: Vec3): Vec3 => rotate(2, rad[2], rotate(1, rad[1], rotate(0, rad[0], v)));
  return { point: (p) => addv(addv(turn(sub(p, center)), center), translate), dir: turn };
}

/** The exact record moved by `f`. */
export function mapExact(e: WireExact, f: Motion): WireExact {
  return e.type === "circle" ? { ...e, origin: f.point(e.origin), x: f.dir(e.x), y: f.dir(e.y), interval: [e.interval[0], e.interval[1]] } : { ...e, points: e.points.map(f.point), ...(e.weights ? { weights: [...e.weights] } : {}) };
}
