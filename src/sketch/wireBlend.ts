// Adapted from solidcraft crates/sketch/src/wire_blend.rs and solidcore/crates/cad-geom/src/hermite.rs at
// ca999a7d371d45aae4e5380d6d927442a1d949fd (MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md).
//
// A 3D blend curve: one Bézier curve from an end of a 3D curve to an end of another that runs on from both. It meets each
// through its first to fourth derivative along the arc length (g1 to g4), so the result depends on the curves' shapes alone;
// at g1 it is the cubic whose inner control points lie a third of the distance between the ends along each end's tangent.
// It is kept as a 3D control point spline that knows what it was made on, and is made again whenever those curves move.

import type { Vec3 } from "../geom/types.js";
import { BLEND_ORDERS, type Continuity } from "./blend.js";
import type { SketchModel } from "./model.js";
import { cosSin } from "./pattern.js";
import { arcSweep, controlBeziers, dist3, fitBeziers, type WireExact } from "./wireGeom.js";
import { isPointWire, wireById, wireConstraintPoints, wireConstraintsOf, wirePolyline, wiresOf, type SketchWire } from "./wire.js";

/** An end of a 3D curve. */
export interface WireEndRef {
  readonly wire: string;
  readonly end: "start" | "end";
}

/** What a 3D blend was made on, and follows. */
export interface WireBlend {
  readonly a: WireEndRef;
  readonly b: WireEndRef;
  readonly continuity: Continuity;
}

/** How far (mm) a blend's end may lie from the end of the curve it follows (upstream ACCEPT). */
const ON_END = 1e-6;

const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

const binomial = (n: number, k: number): number => {
  let v = 1;
  for (let i = 1; i <= k; i++) v = (v * (n - k + i)) / i;
  return v;
};

/** Derivatives 0 to `order` of a (rational, with `weights`) Bézier piece at its first point, or at its last, in its own
 *  parameter. */
function bezierJet(points: readonly Vec3[], weights: readonly number[] | undefined, atEnd: boolean, order: number): Vec3[] {
  const n = points.length - 1, w = weights ?? points.map(() => 1);
  // The j-th derivative at an end is n!/(n − j)! times the j-th difference of the control points there.
  const jet = (at: (i: number) => number[]): number[][] => {
    const out: number[][] = [];
    for (let j = 0, scale = 1; j <= order; j++) {
      if (j) scale *= Math.max(n - j + 1, 0);
      const sum = at(0).map(() => 0);
      if (j <= n) for (let i = 0; i <= j; i++) at(atEnd ? n - j + i : i).forEach((x, k) => (sum[k]! += x * binomial(j, i) * ((j - i) % 2 ? -1 : 1)));
      out.push(sum.map((x) => x * scale));
    }
    return out;
  };
  const top = jet((i) => points[i]!.map((x) => x * w[i]!)), low = jet((i) => [w[i]!]);
  const out: Vec3[] = [];
  for (let j = 0; j <= order; j++) {
    let v = top[j] as unknown as Vec3;
    for (let i = 1; i <= j; i++) v = sub(v, mul(out[j - i]!, binomial(j, i) * low[i]![0]!));
    out.push(mul(v, 1 / low[0]![0]!));
  }
  return out;
}

/** Derivatives 0 to `order`, by the angle in radians, of a circle about `center` at the place `u` from it, its quarter turn
 *  `v`. */
function circleJet(center: Vec3, u: Vec3, v: Vec3, order: number): Vec3[] {
  const turn = [u, v, mul(u, -1), mul(v, -1)];
  return Array.from({ length: order + 1 }, (_, j) => (j === 0 ? add(center, u) : turn[j % 4]!));
}

/** The place and the derivatives 1 to `order` of a 3D curve at its end, from its exact form there, in the direction the
 *  curve is stored; null for a point and for a curve without an end there. */
function endJet(w: SketchWire, end: "start" | "end", order: number): Vec3[] | null {
  const atEnd = end === "end";
  if (w.exact?.length) {
    const e: WireExact = w.exact[atEnd ? w.exact.length - 1 : 0]!;
    if (e.type === "bezier") return bezierJet(e.points, e.weights, atEnd, order);
    const [c, s] = cosSin((e.interval[atEnd ? 1 : 0] * Math.PI) / 180).map((v) => v * e.radius) as [number, number];
    return circleJet(e.origin, add(mul(e.x, c), mul(e.y, s)), add(mul(e.x, -s), mul(e.y, c)), order);
  }
  if (w.arc) {
    if (!(arcSweep(w.arc) > 0)) return null;
    const u = sub(atEnd ? w.arc.end : w.arc.start, w.arc.center);
    return circleJet(w.arc.center, u, cross(w.arc.normal, u), order);
  }
  if (w.fit.length < 2) return null;
  const pieces = w.control ? controlBeziers(w.fit, w.control.degree) : w.fit.length === 2 ? [w.fit] : fitBeziers(w.fit);
  const piece = atEnd ? pieces?.at(-1) : pieces?.[0];
  return piece ? bezierJet(piece, undefined, atEnd, order) : null;
}

/** A curve's derivatives along its arc length (the unit tangent, the curvature vector, and so on), from its derivatives `d`
 *  (the first to the last wanted) in its own parameter; null where it has no tangent (upstream unit_speed_derivatives, by
 *  power series). */
function unitSpeed(d: readonly Vec3[]): Vec3[] | null {
  const k = d.length;
  let factorial = 1;
  const v = d.map((x, m) => mul(x, 1 / (factorial *= m || 1)));
  const q = v.map((_, m) => v.slice(0, m + 1).reduce((s, x, i) => s + dot(x, v[m - i]!), 0));
  const s0 = Math.sqrt(q[0]!);
  if (!(s0 > 0 && Number.isFinite(s0))) return null;
  const sigma = [s0];
  for (let m = 1; m < k; m++) {
    let rest = q[m]!;
    for (let i = 1; i < m; i++) rest -= sigma[i]! * sigma[m - i]!;
    sigma.push(rest / (2 * s0));
  }
  const divided = (f: readonly Vec3[]): Vec3[] => {
    const out: Vec3[] = [];
    f.forEach((x, m) => {
      let r = x;
      for (let i = 1; i <= m; i++) r = sub(r, mul(out[m - i]!, sigma[i]!));
      out.push(mul(r, 1 / s0));
    });
    return out;
  };
  let e = divided(v);
  const out = [e[0]!];
  for (let j = 1; j < k; j++) {
    e = divided(e.slice(1).map((x, m) => mul(x, m + 1)));
    out.push(e[0]!);
  }
  return out.every((x) => x.every(Number.isFinite)) ? out : null;
}

/** The offsets from a Bézier curve's end to the control points next to it that give it the derivatives `d` there. */
function offsetsFrom(d: readonly Vec3[], degree: number): Vec3[] {
  const delta: Vec3[] = [[0, 0, 0]];
  let scale = 1;
  d.forEach((v, j) => delta.push(mul(v, (scale /= degree - j))));
  return delta.map((_, i) => delta.slice(0, i + 1).reduce((s, v, j) => add(s, mul(v, binomial(i, j))), [0, 0, 0] as Vec3));
}

const nameOf = (e: WireEndRef) => `${e.wire}.${e.end}`;

/** The end of a 3D curve a step names, as `w1.start` or `w1.end`. */
export function wireEndAt(m: SketchModel, ref: string, what: string): WireEndRef {
  const named = /^(.+)\.(start|end)$/.exec(ref);
  const w = named ? wireById(m, named[1]!) : undefined;
  if (!named || !w || isPointWire(w)) throw new RangeError(`\`${what}\` must be an end of a 3D curve of the sketch, as \`w1.start\` or \`w1.end\``);
  return { wire: w.id, end: named[2] as "start" | "end" };
}

/** Where the curve `e` names ends there; null when it is gone. */
function placeOf(m: SketchModel, e: WireEndRef): Vec3 | null {
  const pts = wireById(m, e.wire)?.pts;
  return (pts && pts.length > 1 && (e.end === "start" ? pts[0] : pts.at(-1))) || null;
}

/** The control points of the blend: `2·order + 2` of them (upstream blend_control_points_to). */
export function wireBlendControls(m: SketchModel, blend: WireBlend): Vec3[] {
  const order = BLEND_ORDERS[blend.continuity], degree = 2 * order + 1;
  const pa = placeOf(m, blend.a), pb = placeOf(m, blend.b);
  if (!pa || !pb) throw new RangeError(`\`${pa ? nameOf(blend.b) : nameOf(blend.a)}\` is no end of a 3D curve`);
  const reach = dist3(pa, pb);
  if (!(reach >= 1e-9)) throw new RangeError("the two ends are at the same place: there is nothing to blend");
  // At each end the derivatives of a curve that leaves the end, where the stored direction may run into it instead.
  const leaving = (e: WireEndRef): Vec3[] => {
    const jet = endJet(wireById(m, e.wire)!, e.end, order), unit = jet && unitSpeed(jet.slice(1));
    if (!unit) throw new RangeError(`\`${nameOf(e)}\` has no direction to run on in`);
    return unit.map((v, i) => mul(v, reach ** (i + 1) * (e.end === "start" && i % 2 === 0 ? -1 : 1)));
  };
  return [...offsetsFrom(leaving(blend.a), degree).map((v) => add(pa, v)), ...offsetsFrom(leaving(blend.b), degree).map((v) => add(pb, v)).reverse()];
}

/** Whether a 3D curve is a blend whose shape is its curves' to set now: both are there, its ends are on theirs, and no 3D
 *  constraint holds one of its inner control points (upstream blend_follows). */
export function followsCurves(m: SketchModel, w: SketchWire): boolean {
  const last = w.fit.length - 1;
  if (!w.blend || wireConstraintsOf(m).some((c) => wireConstraintPoints(c.kind).some((p) => p.wire === w.id && p.index > 0 && p.index < last))) return false;
  return ([[w.blend.a, w.fit[0]!], [w.blend.b, w.fit[last]!]] as const).every(([e, at]) => {
    const there = placeOf(m, e);
    // A curve kept by its exact pieces (read from the design, or moved off the plane) has no joint that would take the
    // blend's end along: it goes where that curve ends.
    return there !== null && (wireById(m, e.wire)!.fit.length === 0 || dist3(there, at) <= ON_END);
  });
}

/** Makes every blend again from its curves as they are now, in the order the sketch keeps them (upstream follow_blends). One
 *  whose curves no longer allow a blend keeps the shape it had. `carry` takes the ends joined to a blend's end along. Those of `placed`, which
 *  a recorded step has just drawn again, go to their curves' ends wherever these are now. */
export function followBlends(m: SketchModel, carry: (from: Vec3, to: Vec3) => void, placed: ReadonlySet<string> = new Set()): void {
  for (const { id } of wiresOf(m).filter((w) => w.blend)) {
    const w = wireById(m, id)!;
    if (!placed.has(id) && !followsCurves(m, w)) continue;
    let fit: Vec3[], pts: Vec3[];
    try {
      fit = wireBlendControls(m, w.blend!);
      pts = wirePolyline({ fit, control: w.control! });
    } catch (e) {
      if (!(e instanceof RangeError)) throw e;
      continue;
    }
    if (!placed.has(id)) for (const k of [0, w.fit.length - 1]) if (dist3(w.fit[k]!, fit[k === 0 ? 0 : fit.length - 1]!) > 0) carry(w.fit[k]!, fit[k === 0 ? 0 : fit.length - 1]!);
    m.wires = wiresOf(m).map((x) => (x.id === id ? { ...x, fit, pts } : x));
  }
}

/** Refuses a move of an inner control point of a blend that follows its curves. */
export function refuseBlendInside(m: SketchModel, wire: string, index: number): void {
  const w = wireById(m, wire);
  if (w && index > 0 && index < w.fit.length - 1 && followsCurves(m, w)) throw new RangeError(`\`${wire}\` is a blend that follows its curves: its inner control points move with them`);
}
