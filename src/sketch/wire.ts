// Adapted from solidcraft crates/sketch/src/wire.rs and wire_solve.rs at b01cd9515700fedc2f2bc2051b472dc93859d65e
// (MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md).
//
// 3D sketch curves (upstream's wires) on an ordinary sketch: a drawn 3D point (`q<n>`, one fit point), a line (two), a
// fit point spline (three or more, centripetal Catmull–Rom), an exact arc through three points and a control point
// spline. Their coordinates are the sketch's component's (world while the component is not moved, as upstream's
// `space: component`): they stay where they are when the sketch's plane moves (plan 2026-12-18-3d-sketches Q2). Ends
// that meet are joined by Coincident 3D constraints (`k<n>`, the counter planar constraints use). The planar solver
// never reads wires; the 3D solver (wire_solve.rs) is step W4 of the plan, so until then a wire stays where it was drawn.

import type { Vec3 } from "../geom/types.js";
import { arcFrom3Points, arcPolyline, controlPolyline, dist3, exactPointCount, exactPolyline, exactValid, fitPolyline, inRange3, mapExact, MAX_FIT_POINTS, MAX_WIRE_POINTS, MIN_CONTROL_POINTS, type Motion, type WireArc, type WireExact } from "./wireGeom.js";
import type { SketchModel } from "./model.js";

/** The coordinates a wire's points are in (upstream WireSpace): every drawn wire is the component's. */
export type WireSpace = "component" | "world";

/** A 3D sketch curve (upstream Wire). `fit` holds the drawn points (one: a point; two: a line; more: a fit spline; an
 *  arc's start, through and end; a control spline's control points); `pts` is the polyline made from them. */
export interface SketchWire {
  readonly id: string;
  pts: Vec3[];
  readonly space: WireSpace;
  fit: Vec3[];
  /** An exact circular arc through its three fit points. */
  arc?: WireArc;
  /** A control point spline of this degree over its fit points. */
  readonly control?: { readonly degree: number };
  /** A planar curve moved off its plane (sketch.move `spatial`): its exact pieces, and no fit points, so no 3D
   *  constraint holds it and nothing joins its ends (upstream Wire.exact). A promoted line has two fit points instead. */
  exact?: WireExact[];
}

/** A fit point of a drawn wire (upstream WirePoint). */
export interface WirePoint {
  readonly wire: string;
  readonly index: number;
}

/** A 3D constraint (upstream WireConstraint). Only the joint is drawn in step W1; the others come with the 3D solver. */
export type WireConstraintKind = { readonly type: "coincident"; readonly a: WirePoint; readonly b: WirePoint };

export interface WireConstraint {
  readonly id: string;
  readonly kind: WireConstraintKind;
}

/** How close (mm) two ends lie to be joined (upstream MEET). */
export const MEET = 1e-9;
/** The degree every drawn control point spline has (upstream CONTROL_DEGREE). */
export const CONTROL_DEGREE = 3;
/** Most wires a sketch may hold (upstream MAX_LINK_ENTITIES) and most points over all of them (upstream's budget). */
export const MAX_WIRES = 20_000;
export const MAX_WIRE_STORE = 1_000_000;

/** The message every 3D drawing command refuses with while the sketch has 3D off (upstream in_sketch_3d). */
export const NEEDS_3D = "turn on 3D Sketch (sketch.options sketch_3d: true) to draw 3D curves";

export const wiresOf = (m: SketchModel): SketchWire[] => m.wires ?? [];
export const wireConstraintsOf = (m: SketchModel): WireConstraint[] => m.wireConstraints ?? [];

/** Structural shape shared by `SketchWire` and `WireView` for kind predicates. */
export type WireLike = { readonly fit: readonly unknown[]; readonly arc?: unknown; readonly control?: unknown; readonly exact?: readonly unknown[] };

/** Whether a wire is a drawn 3D point (`q<n>`): one fit point, not an arc, control spline or promoted exact curve. */
export function isPointWire(w: WireLike | undefined): boolean {
  return w !== undefined && w.fit.length === 1 && !w.arc && w.control === undefined && !w.exact?.length;
}

/** Whether a wire is a drawn 3D line: two fit points, not an arc, control spline or promoted exact curve. */
export function isLineWire(w: WireLike | undefined): boolean {
  return w !== undefined && w.fit.length === 2 && !w.arc && w.control === undefined && !w.exact?.length;
}

export function wireById(m: SketchModel, id: string): SketchWire | undefined {
  return m.wires?.find((w) => w.id === id);
}

/** Room for one more wire of `count` points (upstream wire_budget). */
function checkBudget(m: SketchModel, count: number): void {
  const ws = wiresOf(m);
  const total = ws.reduce((n, w) => n + w.pts.length + w.fit.length, 0);
  if (ws.length >= MAX_WIRES || total + count > MAX_WIRE_STORE) throw new RangeError("invalid value: 3D curves exceed the stored geometry budget");
}

/** The polyline of a drawn fit point curve through `fit`, checked as upstream drawn_polyline checks it. */
export function drawnPolyline(fit: readonly Vec3[]): Vec3[] {
  if (fit.length === 0 || fit.length > MAX_FIT_POINTS) throw new RangeError(`invalid value: a 3D curve needs 1 to ${MAX_FIT_POINTS} points`);
  if (!fit.every(inRange3)) throw new RangeError("invalid value: 3D point out of range");
  for (let i = 1; i < fit.length; i++) if (dist3(fit[i - 1]!, fit[i]!) < 1e-9) throw new RangeError("invalid value: the points of a 3D curve must differ");
  const pts = fitPolyline(fit);
  if (!pts.every(inRange3)) throw new RangeError("invalid value: 3D spline samples out of range");
  return pts;
}

/** The polyline of a drawn control point spline over `ctrl`, checked as upstream drawn_control checks it. */
export function drawnControl(ctrl: readonly Vec3[], degree: number): Vec3[] {
  if (ctrl.length < MIN_CONTROL_POINTS || ctrl.length > MAX_FIT_POINTS) throw new RangeError(`invalid value: a 3D control point spline needs ${MIN_CONTROL_POINTS} to ${MAX_FIT_POINTS} control points`);
  if (!Number.isInteger(degree) || degree < 1 || degree > 9) throw new RangeError("invalid value: a 3D control point spline has degree 1 to 9");
  if (!ctrl.every(inRange3)) throw new RangeError("invalid value: 3D point out of range");
  for (let i = 1; i < ctrl.length; i++) if (dist3(ctrl[i - 1]!, ctrl[i]!) < 1e-9) throw new RangeError("invalid value: neighbouring control points of a 3D curve must differ");
  const pts = controlPolyline(ctrl, degree);
  if (pts.length === 0 || !pts.every(inRange3)) throw new RangeError("invalid value: 3D spline samples out of range");
  return pts;
}

/** A new wire under a fresh id (`q` for a point, `w` otherwise). */
function pushWire(m: SketchModel, fresh: (prefix: string) => string, w: Omit<SketchWire, "id">): SketchWire {
  checkBudget(m, w.pts.length + w.fit.length);
  const wire: SketchWire = { id: fresh(isPointWire(w) ? "q" : "w"), ...w };
  (m.wires ??= []).push(wire);
  return wire;
}

/** A drawn point, line or fit point spline through `fit` (upstream add_drawn_wire_in, component space). */
export function addDrawnWire(m: SketchModel, fresh: (prefix: string) => string, fit: readonly Vec3[]): SketchWire {
  const pts = drawnPolyline(fit);
  return pushWire(m, fresh, { pts, space: "component", fit: fit.map((p) => [p[0], p[1], p[2]] as Vec3) });
}

/** A drawn exact arc from `start` through `through` to `end` (upstream add_drawn_arc_in). */
export function addDrawnArc(m: SketchModel, fresh: (prefix: string) => string, start: Vec3, through: Vec3, end: Vec3): SketchWire {
  if (![start, through, end].every(inRange3)) throw new RangeError("invalid value: 3D point out of range");
  const arc = arcFrom3Points(start, through, end);
  if (!arc) throw new RangeError("invalid value: the three points of a 3D arc must differ and not be collinear");
  return pushWire(m, fresh, { pts: arcPolyline(arc), space: "component", fit: [start, through, end].map((p) => [p[0], p[1], p[2]] as Vec3), arc });
}

/** A drawn control point spline over `ctrl` (upstream add_drawn_control_in), of degree 3. */
export function addDrawnControl(m: SketchModel, fresh: (prefix: string) => string, ctrl: readonly Vec3[]): SketchWire {
  const pts = drawnControl(ctrl, CONTROL_DEGREE);
  return pushWire(m, fresh, { pts, space: "component", fit: ctrl.map((p) => [p[0], p[1], p[2]] as Vec3), control: { degree: CONTROL_DEGREE } });
}

/** A drawn wire's ends: its first and last fit points (one for a point). */
function endsOf(w: SketchWire): number[] {
  return w.fit.length === 0 ? [] : w.fit.length === 1 ? [0] : [0, w.fit.length - 1];
}

const key = (p: WirePoint) => `${p.wire}@${p.index}`;

/**
 * Upstream join_drawn_ends: each end of the wires `ids` joins an end of another drawn wire in the same space that lies
 * within MEET of it by a Coincident (`a` the end found, `b` the new end), unless Coincidents already connect the two.
 * Interior fit points are no ends. Returns the new constraints' ids.
 */
export function joinDrawnEnds(m: SketchModel, fresh: (prefix: string) => string, ids: readonly string[]): string[] {
  const parent = new Map<string, string>();
  const find = (k: string): string => {
    let r = k;
    while (parent.has(r) && parent.get(r) !== r) r = parent.get(r)!;
    return r;
  };
  const union = (a: string, b: string) => {
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };
  for (const c of wireConstraintsOf(m)) if (c.kind.type === "coincident") union(key(c.kind.a), key(c.kind.b));
  const wanted = new Set(ids);
  const drawn = wiresOf(m).filter((w) => w.fit.length > 0);
  const made: string[] = [];
  for (const w of drawn) {
    if (!wanted.has(w.id)) continue;
    for (const i of endsOf(w)) {
      const mine: WirePoint = { wire: w.id, index: i };
      for (const o of drawn) {
        if (o.id === w.id || o.space !== w.space) continue;
        for (const j of endsOf(o)) {
          const other: WirePoint = { wire: o.id, index: j };
          if (dist3(o.fit[j]!, w.fit[i]!) >= MEET || find(key(other)) === find(key(mine))) continue;
          const id = fresh("k");
          (m.wireConstraints ??= []).push({ id, kind: { type: "coincident", a: other, b: mine } });
          union(key(other), key(mine));
          made.push(id);
        }
      }
    }
  }
  return made;
}

/** Whether a 3D constraint still names wires and fit points the sketch has (upstream prune_wire_constraints keeps those). */
function holds(m: SketchModel, c: WireConstraint): boolean {
  const ok = (p: WirePoint) => {
    const w = wireById(m, p.wire);
    return w !== undefined && Number.isInteger(p.index) && p.index >= 0 && p.index < w.fit.length;
  };
  return ok(c.kind.a) && ok(c.kind.b);
}

/** Removes the wires `ids` and every 3D constraint that names one; the wires joined to them stay (upstream remove_wires). */
export function removeWires(m: SketchModel, ids: ReadonlySet<string>, constraints: ReadonlySet<string> = new Set()): void {
  if (m.wires) m.wires = m.wires.filter((w) => !ids.has(w.id));
  if (m.wireConstraints) m.wireConstraints = m.wireConstraints.filter((c) => !constraints.has(c.id) && holds(m, c));
  if (m.wires?.length === 0) delete m.wires;
  if (m.wireConstraints?.length === 0) delete m.wireConstraints;
}

/** The polyline of a wire, made from its exact pieces, its drawn arc, its control points or its fit points. */
export function wirePolyline(w: Pick<SketchWire, "fit" | "arc" | "control" | "exact">): Vec3[] {
  if (w.exact?.length) return exactPolyline(w.exact);
  if (w.arc) {
    const a = arcFrom3Points(w.fit[0]!, w.fit[1]!, w.fit[2]!);
    if (!a) throw new RangeError("invalid value: the three points of a 3D arc must differ and not be collinear");
    return arcPolyline(a);
  }
  return w.control ? drawnControl(w.fit, w.control.degree) : drawnPolyline(w.fit);
}

/** The wire moved by `f` (upstream Wire::map): its fit points, its drawn arc and its exact pieces; its polyline made again. */
export function mapWire(w: SketchWire, f: Motion): SketchWire {
  const fit = w.fit.map(f.point);
  const exact = w.exact?.map((e) => mapExact(e, f));
  const arc = w.arc ? (arcFrom3Points(fit[0]!, fit[1]!, fit[2]!) ?? undefined) : undefined;
  const moved: SketchWire = { id: w.id, pts: [], space: w.space, fit, ...(arc ? { arc } : {}), ...(w.control ? { control: { degree: w.control.degree } } : {}), ...(exact ? { exact } : {}) };
  moved.pts = wirePolyline(moved);
  return moved;
}

/** A wire a spatial move placed (sketch.move `spatial`): a promoted line or point by its fit points, any other promoted
 *  curve by its exact pieces, a copied 3D curve as its source was; its arc (when any) and polyline made again from `fit`. */
export function addMovedWire(m: SketchModel, w: SketchWire): SketchWire {
  const fit = w.fit.map((p) => [p[0], p[1], p[2]] as Vec3);
  let arc: WireArc | undefined;
  if (w.arc) {
    const a = arcFrom3Points(fit[0]!, fit[1]!, fit[2]!);
    if (!a) throw new RangeError("invalid value: the three points of a 3D arc must differ and not be collinear");
    arc = a;
  }
  const placed: SketchWire = { id: w.id, pts: [], space: "component", fit, ...(arc ? { arc } : {}), ...(w.control ? { control: { degree: w.control.degree } } : {}), ...(w.exact?.length ? { exact: structuredClone(w.exact) } : {}) };
  placed.pts = wirePolyline(placed);
  if (!placed.pts.every(inRange3) || !placed.fit.every(inRange3)) throw new RangeError("invalid value: 3D point out of range");
  checkBudget(m, placed.pts.length + placed.fit.length);
  (m.wires ??= []).push(placed);
  return placed;
}

/**
 * Upstream move_drawn_points: each fit point (`wire`, `index`) goes to `to`, read before any moves; a place named twice
 * moves once (to its first target); every drawn fit point at the same place (within MEET) moves with it, on wires not
 * named too, so joined ends stay joined. The polylines are made again.
 */
export function moveDrawnPoints(m: SketchModel, moves: readonly { wire: string; index: number; to: Vec3 }[]): void {
  const targets: { from: Vec3; to: Vec3 }[] = [];
  for (const mv of moves) {
    const w = wireById(m, mv.wire);
    const from = w?.fit[mv.index];
    if (!from) throw new RangeError(`\`${mv.wire}\` has no drawn point ${mv.index}`);
    if (!targets.some((t) => dist3(t.from, from) < MEET)) targets.push({ from, to: mv.to });
  }
  const touched = new Set<string>();
  for (const w of wiresOf(m)) {
    w.fit = w.fit.map((q) => {
      const t = targets.find((x) => dist3(x.from, q) < MEET);
      if (!t) return q;
      touched.add(w.id);
      return [t.to[0], t.to[1], t.to[2]];
    });
  }
  for (const w of wiresOf(m)) {
    if (!touched.has(w.id)) continue;
    if (w.arc) {
      const a = arcFrom3Points(w.fit[0]!, w.fit[1]!, w.fit[2]!);
      if (!a) throw new RangeError(`\`${w.id}\`'s three points would no longer make an arc`);
      w.arc = a;
    }
    w.pts = wirePolyline(w);
  }
}

/** A wire as a step recorded it (sketchops.ts SketchDecision), checked as upstream validate_wires checks a saved one;
 *  its polyline is made again from its fit points or exact pieces. */
export function placeWire(m: SketchModel, w: SketchWire, taken: (id: string) => boolean): void {
  const bad = () => new RangeError("invalid value: 3D curve arrays, ids or point bounds are invalid");
  if (w === null || typeof w !== "object" || typeof w.id !== "string" || !/^[a-z]+[1-9][0-9]*$/.test(w.id) || taken(w.id)) throw bad();
  const exact: unknown = w.exact;
  if (exact !== undefined) {
    if (!Array.isArray(exact) || exact.length === 0 || exact.length > MAX_FIT_POINTS || !exact.every((e) => exactValid(e as WireExact))) throw bad();
    if (w.space !== "component" || !Array.isArray(w.fit) || w.fit.length !== 0 || w.arc !== undefined || w.control !== undefined) throw bad();
    // Counted before it is sampled: 500 full circles of the largest radius would be some 31 million points.
    if (exactPointCount(exact as WireExact[]) > MAX_WIRE_POINTS) throw bad();
    const pts = exactPolyline(exact as WireExact[]);
    if (pts.length > MAX_WIRE_POINTS || !pts.every(inRange3)) throw bad();
    checkBudget(m, pts.length);
    (m.wires ??= []).push({ id: w.id, pts, space: "component", fit: [], exact: structuredClone(exact as WireExact[]) });
    return;
  }
  if (w.space !== "component" || !Array.isArray(w.fit) || w.fit.length === 0 || w.fit.length > MAX_FIT_POINTS || !w.fit.every(inRange3)) throw bad();
  let pts: Vec3[];
  let arc: WireArc | undefined;
  if (w.arc !== undefined) {
    if (w.control !== undefined || w.fit.length !== 3) throw bad();
    const a = arcFrom3Points(w.fit[0]!, w.fit[1]!, w.fit[2]!);
    if (!a) throw bad();
    arc = a;
    pts = arcPolyline(a);
  } else if (w.control !== undefined) {
    pts = drawnControl(w.fit, w.control.degree);
  } else pts = drawnPolyline(w.fit);
  if (pts.length > MAX_WIRE_POINTS) throw bad();
  checkBudget(m, pts.length + w.fit.length);
  const fit = w.fit.map((p) => [p[0], p[1], p[2]] as Vec3);
  (m.wires ??= []).push({ id: w.id, pts, space: "component", fit, ...(arc ? { arc } : {}), ...(w.control ? { control: { degree: w.control.degree } } : {}) });
}

/** A 3D constraint as a step recorded it; false (not placed) when what it joins is gone. */
export function placeWireConstraint(m: SketchModel, c: WireConstraint, taken: (id: string) => boolean): boolean {
  const pt = (p: unknown): p is WirePoint => p !== null && typeof p === "object" && typeof (p as WirePoint).wire === "string" && Number.isInteger((p as WirePoint).index);
  if (c === null || typeof c !== "object" || typeof c.id !== "string" || !/^k[1-9][0-9]*$/.test(c.id) || taken(c.id) || c.kind?.type !== "coincident" || !pt(c.kind.a) || !pt(c.kind.b)) {
    throw new RangeError("invalid value: a recorded 3D constraint must be a Coincident of two wire points");
  }
  if (!holds(m, c)) return false;
  (m.wireConstraints ??= []).push({ id: c.id, kind: { type: "coincident", a: { wire: c.kind.a.wire, index: c.kind.a.index }, b: { wire: c.kind.b.wire, index: c.kind.b.index } } });
  return true;
}
