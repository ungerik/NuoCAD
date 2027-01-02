// Adapted from solidcraft crates/sketch/src/wire.rs and wire_solve.rs at b01cd9515700fedc2f2bc2051b472dc93859d65e
// (MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md).
//
// 3D sketch curves (upstream's wires) on an ordinary sketch: a drawn 3D point (`q<n>`, one fit point), a line (two), a
// fit point spline (three or more, centripetal Catmull–Rom), an exact arc through three points and a control point
// spline. Their coordinates are the sketch's component's (world while the component is not moved, as upstream's
// `space: component`): they stay where they are when the sketch's plane moves (plan 2026-12-18-3d-sketches Q2). Ends
// that meet are joined by Coincident 3D constraints (`k<n>`, the counter planar constraints use). The planar solver
// never reads wires: what holds them (along an axis, on a plane) is solved apart, by upstream's own 3D solver
// (kernel/sketch/src/wires.rs through SketchSolver.solveWires).

import type { Vec3 } from "../geom/types.js";
import { arcFrom3Points, arcPolyline, controlPolyline, dist3, exactPointCount, exactPolyline, exactValid, fitPolyline, inRange3, mapExact, MAX_FIT_POINTS, MAX_PIECES, MAX_WIRE_POINTS, MIN_CONTROL_POINTS, type Motion, type WireArc, type WireExact } from "./wireGeom.js";
import type { SketchModel } from "./model.js";
import { BLEND_ORDERS } from "./blend.js";
import { followBlends, type WireBlend } from "./wireBlend.js";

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
  /** What a 3D blend curve was made on (wireBlend.ts): while it follows, its control points are those curves' to set. */
  blend?: WireBlend;
  /** A planar curve moved off its plane (sketch.move `spatial`): its exact pieces, and no fit points, so no 3D
   *  constraint holds it and nothing joins its ends (upstream Wire.exact). A promoted line has two fit points instead. */
  exact?: WireExact[];
  /** A curve read from the design (SketchModel.links): by its exact pieces, and where its link reads it. */
  readonly link?: string;
  /** A curve from formulas that has another number of fit points now than its step recorded (sketchops.ts followEquation): only
   *  its first point keeps its place, so nothing may name another, and nothing joins its end. */
  refit?: true;
}

/** A fit point of a drawn wire (upstream WirePoint). */
export interface WirePoint {
  readonly wire: string;
  readonly index: number;
}

/** The plane a 3D point is held on (upstream PlaneOf): what it is, as the step names it ("xy", "yz" or "xz" of the
 *  sketch's 3D space, or `{face}` or `{construction_plane}` as its link source reads), and where it lies now. */
export interface WirePlane {
  readonly source: unknown;
  readonly origin: Vec3;
  readonly normal: Vec3;
}

/** A 3D constraint (upstream WireConstraint): the joint of two points, a drawn line along an axis of the sketch's 3D space,
 *  and a point on a plane. Upstream's others (distances, angles, tangents, equal and symmetric curves) are not ported. */
export type WireConstraintKind =
  | { readonly type: "coincident"; readonly a: WirePoint; readonly b: WirePoint }
  | { readonly type: "along_axis"; readonly line: string; readonly axis: "x" | "y" | "z" }
  | { readonly type: "on_plane"; readonly point: WirePoint; readonly plane: WirePlane };

/** Drawn points on their way to new places. */
export type WireMoves = readonly { readonly wire: string; readonly index: number; readonly to: Vec3 }[];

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

/** The 3D blend curve over the control points `ctrl`, of the degree they all make one Bézier curve of. */
export function addBlendWire(m: SketchModel, fresh: (prefix: string) => string, ctrl: readonly Vec3[], blend: WireBlend): SketchWire {
  const degree = ctrl.length - 1;
  return pushWire(m, fresh, { pts: drawnControl(ctrl, degree), space: "component", fit: ctrl.map((p) => [p[0], p[1], p[2]] as Vec3), control: { degree }, blend });
}

/** A drawn wire's ends: its first and last fit points (one for a point). */
function endsOf(w: SketchWire): number[] {
  return w.fit.length === 0 ? [] : w.fit.length === 1 || w.refit ? [0] : [0, w.fit.length - 1];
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

/** The drawn points a 3D constraint names (none for one that names a whole curve). */
export function wireConstraintPoints(k: WireConstraintKind): WirePoint[] {
  return k.type === "coincident" ? [k.a, k.b] : k.type === "on_plane" ? [k.point] : [];
}

/** The 3D curves a 3D constraint names. */
export function wireConstraintWires(k: WireConstraintKind): string[] {
  return k.type === "along_axis" ? [k.line] : wireConstraintPoints(k).map((p) => p.wire);
}

/** A 3D constraint with its curves' ids passed through `id`. */
export function mapWireConstraint(k: WireConstraintKind, id: (x: string) => string): WireConstraintKind {
  const pt = (p: WirePoint): WirePoint => ({ wire: id(p.wire), index: p.index });
  switch (k.type) {
    case "coincident": return { type: "coincident", a: pt(k.a), b: pt(k.b) };
    case "along_axis": return { ...k, line: id(k.line) };
    case "on_plane": return { ...k, point: pt(k.point) };
  }
}

/** Whether a 3D constraint still names wires and fit points the sketch has (upstream prune_wire_constraints keeps those). */
function holds(m: SketchModel, c: WireConstraint): boolean {
  if (c.kind.type === "along_axis") return isLineWire(wireById(m, c.kind.line));
  return wireConstraintPoints(c.kind).every((p) => {
    const w = wireById(m, p.wire);
    return w !== undefined && Number.isInteger(p.index) && p.index >= 0 && p.index < w.fit.length;
  });
}

/** Whether a 3D constraint other than a joint holds something: the 3D curves are then solved (SketchSolver.solveWires).
 *  Joints alone need no solver, as joined points lie on each other and move together (moveDrawnPoints). */
export function needsWireSolve(m: SketchModel): boolean {
  return wireConstraintsOf(m).some((c) => c.kind.type !== "coincident");
}

/**
 * Upstream wire_point: a drawn 3D point by its ref: a 3D point's own id, or `<curve>.start`, `.end`, `.through` or
 * `.<n>` (`w1@0` too, as sketch.move names it). Throws for a ref that names none.
 */
export function wirePointAt(m: SketchModel, ref: string): WirePoint {
  const own = wireById(m, ref);
  if (own) {
    if (!isPointWire(own)) throw new RangeError(`\`${ref}\` is a curve, not a 3D point: name one of its points, as \`${ref}.start\``);
    return { wire: ref, index: 0 };
  }
  const at = Math.max(ref.lastIndexOf("."), ref.lastIndexOf("@"));
  const w = at > 0 ? wireById(m, ref.slice(0, at)) : undefined;
  if (!w) throw new RangeError(`no 3D point \`${ref}\`: give a 3D point's id, or \`<3D curve>.start\`, \`.end\`, \`.through\` or \`.<n>\``);
  const role = ref.slice(at + 1);
  const index = role === "start" ? 0 : role === "end" ? w.fit.length - 1 : role === "through" && w.arc ? 1 : /^[0-9]+$/.test(role) ? Number(role) : NaN;
  if (!w.fit.length) throw new RangeError(`\`${w.id}\` is not a drawn 3D curve, so no constraint holds its points`);
  if (!(index >= 0 && index < w.fit.length)) throw new RangeError(`\`${w.id}\` has no drawn point \`${role}\``);
  keepsPlace(w, index);
  return { wire: w.id, index };
}

/** Refuses a point of a 3D curve from formulas whose points were placed anew since its step was recorded (SketchWire.refit). */
export function keepsPlace(w: SketchWire, index: number): void {
  if (w.refit && index > 0) throw new RangeError(`the parameters of \`${w.id}\` changed since its formulas were recorded, and its points were placed anew: amend its sketch.equation_curve step first, with the same values, and name the point then`);
}

/** The planes through the origin of a sketch's 3D space, by upstream's names. */
export const SPACE_PLANES: Readonly<Record<"xy" | "yz" | "xz", Vec3>> = { xy: [0, 0, 1], yz: [1, 0, 0], xz: [0, 1, 0] };

/** Holds something of the sketch's 3D curves, under a fresh id; the id of the constraint that holds it already, when
 *  there is one (upstream add_wire_constraint). */
export function addWireConstraint(m: SketchModel, fresh: (prefix: string) => string, kind: WireConstraintKind): string {
  const said = (k: WireConstraintKind) => JSON.stringify(k.type === "on_plane" ? [k.type, k.point.wire, k.point.index, k.plane.source] : k.type === "along_axis" ? [k.type, k.line, k.axis] : [k.type, ...[key(k.a), key(k.b)].sort()]);
  const there = wireConstraintsOf(m).find((c) => said(c.kind) === said(kind));
  if (there) return there.id;
  const id = fresh("k");
  (m.wireConstraints ??= []).push({ id, kind });
  return id;
}

/** The fit points a solve gave the drawn curves, put into the model; arcs and polylines are made again. */
export function placeFits(m: SketchModel, fits: ReadonlyMap<string, readonly Vec3[]>): void {
  m.wires = wiresOf(m).map((w) => {
    const fit = fits.get(w.id);
    if (!fit || fit.every((q, i) => q.every((x, k) => x === w.fit[i]![k]))) return w;
    return refitted(w, fit);
  });
  blendsFollow(m);
}

/** A drawn curve through other points of the same number. */
function refitted(w: SketchWire, fit: readonly Vec3[]): SketchWire {
  const arc = w.arc ? arcFrom3Points(fit[0]!, fit[1]!, fit[2]!) : undefined;
  if (arc === null) throw new RangeError(`\`${w.id}\`'s three points would no longer make an arc`);
  const at: SketchWire = { ...w, fit: fit.map((q) => [q[0], q[1], q[2]]), ...(arc ? { arc } : {}) };
  at.pts = wirePolyline(at);
  return at;
}

/** Removes the wires `ids` and every 3D constraint that names one; the wires joined to them stay (upstream remove_wires). */
export function removeWires(m: SketchModel, ids: ReadonlySet<string>, constraints: ReadonlySet<string> = new Set()): void {
  // A blend whose curve goes keeps its shape.
  if (m.wires) m.wires = m.wires.filter((w) => !ids.has(w.id)).map(({ blend, ...w }) => (blend && !ids.has(blend.a.wire) && !ids.has(blend.b.wire) ? { ...w, blend } : w));
  if (m.wireConstraints) m.wireConstraints = m.wireConstraints.filter((c) => !constraints.has(c.id) && holds(m, c));
  if (m.wires?.length === 0) delete m.wires;
  if (m.wireConstraints?.length === 0) delete m.wireConstraints;
}

/** The curves of link `link` as its source now gives them, each by its exact pieces: in the order the link has them, each
 *  under the id it had; a curve more takes the id `named` gives it, and what the source no longer gives goes. */
export function placeLinkedWires(m: SketchModel, link: string, curves: readonly (readonly WireExact[])[], named: (index: number) => string): string[] {
  const own = wiresOf(m).filter((w) => w.link === link);
  const wires = curves.map((c, i): SketchWire => {
    if (!c.every(exactValid)) throw new RangeError("the linked 3D curve is of a kind a sketch cannot keep exactly, or leaves the modelling range");
    if (!c.length || c.length > MAX_PIECES || exactPointCount(c as WireExact[]) > MAX_WIRE_POINTS) throw new RangeError(`a linked 3D curve has 1 to ${MAX_PIECES} pieces and at most ${MAX_WIRE_POINTS} points`);
    const pts = exactPolyline(c as WireExact[]);
    if (!pts.every(inRange3)) throw new RangeError("the linked 3D curve leaves the modelling range");
    return { id: own[i]?.id ?? named(i), pts, space: "component", fit: [], exact: structuredClone(c) as WireExact[], link };
  });
  const now = new Map(wires.map((w) => [w.id, w])), had = new Set(own.map((w) => w.id));
  m.wires = [...wiresOf(m).flatMap((w) => (w.link !== link ? [w] : now.has(w.id) ? [now.get(w.id)!] : [])), ...wires.filter((w) => !had.has(w.id))];
  if (!m.wires.length) delete m.wires;
  checkBudget(m, 0);
  blendsFollow(m);
  return wires.map((w) => w.id);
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
  movePlaces(m, moves);
  blendsFollow(m);
}

/** The 3D blend curves made again from the curves they follow. */
export function blendsFollow(m: SketchModel, placed?: ReadonlySet<string>): void {
  followBlends(m, (from, to) => {
    const at = wiresOf(m).flatMap((w) => w.fit.map((q, index) => ({ wire: w.id, index, q }))).find((x) => dist3(x.q, from) < MEET);
    if (at) movePlaces(m, [{ wire: at.wire, index: at.index, to }]);
  }, placed);
}

function movePlaces(m: SketchModel, moves: readonly { wire: string; index: number; to: Vec3 }[]): void {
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
  m.wires = wiresOf(m).map((w) => (touched.has(w.id) ? refitted(w, w.fit) : w));
}

/** A wire as a step recorded it (sketchops.ts SketchDecision), checked as upstream validate_wires checks a saved one;
 *  its polyline is made again from its fit points or exact pieces. */
export function placeWire(m: SketchModel, w: SketchWire, taken: (id: string) => boolean): void {
  const bad = () => new RangeError("invalid value: 3D curve arrays, ids or point bounds are invalid");
  if (w === null || typeof w !== "object" || typeof w.id !== "string" || !/^[a-z]+[1-9][0-9]*$/.test(w.id) || taken(w.id)) throw bad();
  const exact: unknown = w.exact;
  if (exact !== undefined) {
    if (!Array.isArray(exact) || exact.length === 0 || exact.length > MAX_PIECES || !exact.every((e) => exactValid(e as WireExact))) throw bad();
    if (w.space !== "component" || !Array.isArray(w.fit) || w.fit.length !== 0 || w.arc !== undefined || w.control !== undefined) throw bad();
    // Counted before it is sampled: 500 full circles of the largest radius would be some 31 million points.
    if (exactPointCount(exact as WireExact[]) > MAX_WIRE_POINTS) throw bad();
    const pts = exactPolyline(exact as WireExact[]);
    if (pts.length > MAX_WIRE_POINTS || !pts.every(inRange3)) throw bad();
    if (w.link !== undefined && typeof w.link !== "string") throw bad();
    checkBudget(m, pts.length);
    (m.wires ??= []).push({ id: w.id, pts, space: "component", fit: [], exact: structuredClone(exact as WireExact[]), ...(w.link !== undefined ? { link: w.link } : {}) });
    return;
  }
  if (w.link !== undefined) throw bad();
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
  (m.wires ??= []).push({ id: w.id, pts, space: "component", fit, ...(arc ? { arc } : {}), ...(w.control ? { control: { degree: w.control.degree } } : {}), ...(w.blend !== undefined ? { blend: blendOf(w, bad) } : {}) });
}

/** A recorded blend's curves, checked. */
function blendOf(w: SketchWire, bad: () => RangeError): WireBlend {
  const b: unknown = w.blend, ends = b as WireBlend;
  const end = (e: unknown): boolean => e !== null && typeof e === "object" && typeof (e as { wire?: unknown }).wire === "string" && ["start", "end"].includes((e as { end?: string }).end ?? "");
  if (b === null || typeof b !== "object" || !end(ends.a) || !end(ends.b) || !Object.hasOwn(BLEND_ORDERS, String(ends.continuity))) throw bad();
  if (!w.control || w.control.degree !== 2 * BLEND_ORDERS[ends.continuity] + 1 || w.fit.length !== w.control.degree + 1) throw bad();
  return { a: { wire: ends.a.wire, end: ends.a.end }, b: { wire: ends.b.wire, end: ends.b.end }, continuity: ends.continuity };
}

/** A 3D constraint as a step recorded it; false (not placed) when what it holds is gone. */
export function placeWireConstraint(m: SketchModel, c: WireConstraint, taken: (id: string) => boolean): boolean {
  if (c === null || typeof c !== "object" || typeof c.id !== "string" || !/^k[1-9][0-9]*$/.test(c.id) || taken(c.id) || !isWireKind(c.kind)) {
    throw new RangeError("invalid value: a recorded 3D constraint must join two 3D points, or hold a 3D line along an axis or a 3D point on a plane");
  }
  if (!holds(m, c)) return false;
  (m.wireConstraints ??= []).push({ id: c.id, kind: structuredClone(mapWireConstraint(c.kind, (x) => x)) });
  return true;
}

/** A recorded kind of 3D constraint, when it has that form (a log written by hand may carry anything). */
function isWireKind(k: unknown): k is WireConstraintKind {
  if (k === null || typeof k !== "object") return false;
  const pt = (p: unknown) => p !== null && typeof p === "object" && typeof (p as WirePoint).wire === "string" && Number.isInteger((p as WirePoint).index);
  const at = (v: unknown) => Array.isArray(v) && v.length === 3 && inRange3(v as unknown as Vec3);
  const { type, a, b, line, axis, point, plane } = k as Record<string, unknown>;
  if (type === "coincident") return pt(a) && pt(b);
  if (type === "along_axis") return typeof line === "string" && (axis === "x" || axis === "y" || axis === "z");
  const p = plane as Partial<WirePlane> | null | undefined;
  return type === "on_plane" && pt(point) && p !== null && typeof p === "object" && at(p.origin) && at(p.normal);
}
