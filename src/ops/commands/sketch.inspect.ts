// sketch.inspect (upstream solidcraft 578451de, crates/engine/src/schema/inspect.rs SketchInspected): a sketch read whole,
// its points, curves, constraints and profiles with their positions. The report is PR #23's (src/sketch/inspect.ts,
// answered by DesignOps with #23's checks: ownChecks); this definition gives it its schemas, and stage 1 of
// docs/plans/2026-11-21-agent-interface.md adds fields on top (withReadFields): which coordinates are still free (within
// replay.ts FREEDOM_PROBES), the loose ends the sketch view marks, each profile's material and naming pick, each
// constraint's redundant flag, whether the sketch is finished, and why it has no profiles. Links (a curve's and a
// point's `link`, the sketch's `links`) are upstream's keys, read from the link model of #27 (src/sketch/link.ts).

import type { Vec2 } from "../../kernel/types.js";
import { looseEnds } from "../../sketch/ends.js";
import { wireConstraintsOf, wiresOf, type WireConstraint } from "../../sketch/wire.js";
import { followsCurves } from "../../sketch/wireBlend.js";
import { BLEND_ORDERS, type Continuity } from "../../sketch/blend.js";
import { arcSweep } from "../../sketch/wireGeom.js";
import type { SketchInspected as InspectReport } from "../../sketch/inspect.js";
import { applyPoint, placeFrame } from "../../geom/placement.js";
import { componentWorld } from "../occurrences.js";
import { defineCommand, type ReadContext } from "../registry.js";
import type { SketchState } from "../replay.js";
import { constraintRow, constraintRowSchema, fitTangent } from "../rows.js";
import { array, flag, integer, literal, nullable, number, object, oneOf, optional, point2, point3, sketchRef, string, text, union, type Infer } from "../schema.js";
import { profileViewParts } from "../views.js";

const free = (description: string) => optional(array(text(), {}, `stage 1: ${description} (absent when not measured)`));
const own = {
  id: text(),
  construction: flag(),
  fixed: flag("locked: every point of it fixed, or linked (an unlinked circle's or ellipse's never is: its radius is free)"),
  fully_constrained: flag("everything that defines it is determined by the constraints"),
  link: optional(text(undefined, "for linked reference geometry: the id of the link that owns it (absent otherwise)")),
  free: free("\"radius\" when a circle's or an ellipse's radius can still change; empty otherwise"),
};
const curveSchema = union(
  [
    object({ type: literal("line"), line_type: optional(oneOf(["centerline", "infinite"], "what a construction line is besides one; infinite: it runs on past both its points without end")), start: text(), end: text(), start_at: point2(), end_at: point2(), ...own }),
    object({ type: literal("circle"), center: text(), center_at: point2(), radius: number(), ...own }),
    object({ type: literal("arc"), center: text(), start: text(), end: text(), center_at: point2(), start_at: point2(), end_at: point2(), radius: number("the distance from its centre to its start"), ...own }),
    object({ type: literal("ellipse"), center: text(), major: text(undefined, "the end of the axis as drawn"), center_at: point2(), major_at: point2(), radius: number("the radius across the drawn axis (upstream's minor radius)"), ...own }),
    object({ type: literal("spline"), points: array(text()), points_at: array(point2()), control: flag("the points are a B-spline's control points, not fit points"), degree: integer(), periodic: flag(), weights: optional(array(number(), {}, "one weight for each point: its curve is rational Bézier pieces of this degree, end to end")), rho: optional(number("for a conic (sketch.conic): how full it is, between 0 and 1; 0.5 is a parabola")), tangents: optional(array(object(fitTangent), {}, "how a fit spline goes through each of its fit points, in order (a periodic one's last is its first and left out); sketch.spline.handles sets them")), ...own }),
  ],
  "a line, circle, arc, ellipse or spline",
);
const pointSchema = object({
  id: text(),
  at: point2("in sketch coordinates"),
  world: point3("in world coordinates, as world_plane"),
  fixed: flag("held where it is: a fixed point, or a driving fix constraint names it"),
  fully_constrained: flag("the constraints determine it"),
  link: nullable(text(), "for a linked point: the id of the link that owns it; null otherwise"),
  free: optional(array(oneOf(["x", "y"]), {}, "stage 1: the coordinates that can still change; a point on a slanted line has one freedom and both free (absent when not measured)")),
});
const profileSchema = object({
  index: integer("the profile's index, as solid.extrude's profiles take it"),
  area_mm2: number("its area, holes taken out"),
  centroid_sketch: point2("its area centroid, holes taken out"),
  curves: array(text(), {}, "the curves of its outer loop, each once, in loop order"),
  holes: array(array(text()), {}, "the curves of each hole's loop"),
  material: flag("stage 1: an extrude naming no profiles takes it (the drawn curves' profiles, a loop inside another its hole)"),
  pick: union([object({ curves: array(text()) }), object({ point: point2() })], "{curves} or {point}", "stage 1: the pick that names this profile alone"),
});
const end = object({ point: text(), curve: text() });
const stepEntity = object({ step: text(), role: optional(text()), index: optional(integer()) });
/** What a link refers to, as the step that made it names it (src/ops/projectedGeometry.ts refJson). */
const path = optional(array(text()));
const linkEntity = union([object({ face: stepEntity, path }), object({ body: object({ step: text() }), path }), object({ sketch: text(), curve: text(), path })], "a face, body or sketch curve");
const linkSource = union(
  [
    object({ helix: object({ face: stepEntity }) }),
    object({ intersection: array(linkEntity) }),
    object({ on_surface: object({ curve: object({ sketch: text(), curve: text(), path }), face: object({ face: stepEntity }) }) }),
    literal("origin"),
    object({ axis: oneOf(["X", "Y", "Z"]) }),
    object({ plane: oneOf(["XY", "XZ", "YZ"]) }),
    object({ edge: stepEntity }),
    object({ face: stepEntity }),
    object({ vertex: stepEntity }),
    object({ body: object({ step: text() }) }),
    object({ sketch: text(), curve: text() }),
    object({ sketch: text(), point: text() }),
  ],
  "a reference as sketch.project takes it, or what a 3D curve was made of: {helix}, {intersection} or {on_surface}",
);
const linkSchema = object({
  id: text(undefined, "the link's id, as a curve's and a point's link name it"),
  kind: oneOf(["project", "include", "intersect", "text"], "the command that made it: sketch.project or sketch.project_to_surface; sketch.include_3d, sketch.helix or sketch.intersection_curve; sketch.intersect; or sketch.text, whose `source` is what it says"),
  source: linkSource,
  ref: integer("the index of the reference in that step's refs"),
  frozen: optional(literal(true, "its geometry stays as it is and no longer follows its source (sketch.freeze_link, or a projection made `frozen`)")),
  reference: optional(literal(true, "the geometry is there to draw against (the outline of the sketch's face, or an edge or corner a constraint or dimension names): an engrave, a surface trim or a hole that names no curves or points leaves it out while anything else is drawn")),
});

/** A 3D curve as upstream's SketchWire lists it: how many polyline points, its ends, its arc, its control polygon. */
const wireSchema = object({
  id: text(undefined, "q<n> for a 3D point, w<n> for a 3D curve; a planar curve or point moved off its plane keeps its own id"),
  points: integer("how many points its polyline has"),
  start: nullable(point3(), "its first point, in the sketch's component's coordinates (world at the root)"),
  end: nullable(point3(), "its last point"),
  link: nullable(text(), "for a 3D curve that follows the design (sketch.helix, sketch.intersection_curve, sketch.project_to_surface): the id of the link that owns it; null otherwise"),
  arc: nullable(object({ center: point3(), radius: number(), start: point3(), end: point3(), sweep_deg: number("from start to end, counter-clockwise about the arc's normal") }), "an exact arc's circle; null for any other curve"),
  control: optional(object({ degree: integer(), points: array(point3()) }, "a control point spline's degree and control points")),
  exact: optional(integer("a planar curve moved off its plane (sketch.move spatial) keeps its exact shape in this many pieces, and no fit points, so no 3D constraint holds it")),
  blend: optional(object({ a: text(undefined, "the curve's end it starts at"), b: text(undefined, "the curve's end it ends at"), continuity: oneOf(Object.keys(BLEND_ORDERS) as Continuity[]), follows: flag("it is made again whenever those curves move; false while a 3D constraint holds an inner control point of it, or its ends left them") }, "what a 3D blend curve was made on (sketch.blend_curve)")),
});
const wirePoint = (what: string) => object({ wire: text(), index: integer("the fit point: 0 is the start") }, what);
const wireConstraintSchema = union(
  [
    object({ id: text(), type: literal("coincident"), a: wirePoint("one point"), b: wirePoint("the other") }),
    object({ id: text(), type: literal("along_axis"), line: text(undefined, "the 3D line"), axis: oneOf(["x", "y", "z"]) }),
    object({ id: text(), type: literal("on_plane"), point: wirePoint("the point held"), plane: union([oneOf(["xy", "yz", "xz"]), object({ construction_plane: text() }), object({ face: stepEntity })], "xy, yz or xz, {construction_plane} or {face}"), origin: point3("a point of the plane, in the sketch's component's coordinates"), normal: point3() }),
  ],
  "a joint of two points, a 3D line along an axis, or a 3D point on a plane",
);

const result = object({
  id: text(undefined, "the sketch's sketch.create step id"),
  name: text(),
  plane: object({ origin: point3(), xDir: point3(), yDir: point3(), normal: point3() }, "its plane in the design"),
  status: oneOf(["solved", "failed"]),
  dof: nullable(integer(), "degrees of freedom left (0: fully constrained); null when the solve failed"),
  fully_constrained: flag(),
  failing: array(text(), {}, "constraints the solver names as conflicting"),
  reason: optional(string("why the last solve failed, where that is no conflict: its solution misses the constraints in `failing`, or the solver could not answer")),
  redundant: array(text(), {}, "constraints that hold but add nothing"),
  inactive: array(text(), {}, "constraints that hold nothing now: a Smooth (curvature) whose curves no longer share an end"),
  solver: text(),
  determination: oneOf(["measured", "skipped"], "whether each curve's and point's fully_constrained was measured (skipped in a sketch of more than 1000 points and radii)"),
  curves: array(curveSchema),
  points: array(pointSchema),
  constraints: array(constraintRowSchema),
  profiles: array(profileSchema),
  links: array(linkSchema, {}, "links to geometry outside the sketch (projections, intersections, includes), as saved"),
  world_plane: object({ origin: point3(), x_dir: point3(), y_dir: point3() }, "the sketch plane in world coordinates (upstream world_plane)"),
  wires: array(wireSchema, {}, "the 3D curves (3D sketches), in their stored order"),
  wire_constraints: array(wireConstraintSchema, {}, "the 3D constraints: the joints of 3D curves' ends, and what holds a 3D line along an axis or a 3D point on a plane"),
  wires_solve: optional(object({ ok: flag("the 3D constraints hold"), dof: integer("the degrees of freedom they leave the 3D curves; -1 without an answer"), failing: array(text(), {}, "the 3D constraints that cannot hold together"), reason: optional(string("why there is no answer")) }, "the solve of the 3D curves, which `dof` and `status` leave out (absent without 3D constraints)")),
  options: object({ sketch_3d: flag("3D Sketch: drawing may leave the plane"), grid: flag("the grid shows while the sketch is open"), slice: flag("the model in front of the sketch plane is cut away while the sketch is open") }, "the sketch's options (sketch.options)"),
  groups: optional(array(object({ id: text(), name: optional(string("its name")), curves: array(text()), axis: text(undefined, "its construction line"), origin: text(undefined, "its origin: the axis's start"), scale: oneOf(["fixed", "free"], "whether it keeps its size, or only its proportions"), held: array(text(), {}, "the constraints it holds: kept, not solved until it is ungrouped") }), {}, "the groups of curves that keep their shape (sketch.group.make; absent without any)")),
  open: flag("open for editing (not closed by sketch.finish)"),
  finished: flag("stage 1: closed and solved, so features may build from it"),
  profile_error: optional(string("stage 1: why the sketch has no profiles although it has curves")),
  loose_ends: object(
    {
      open: array(end, {}, "ends that touch no other profile curve"),
      untied: array(object({ point: text(), curve: text(), touches: union([object({ point: text() }), object({ curve: text() })], "{point} or {curve}") }), {}, "ends that touch another curve only by position"),
    },
    "stage 1: the ends the sketch view marks",
  ),
});
export type SketchInspected = Infer<typeof result>;

export const sketchInspect = defineCommand({
  id: "sketch.inspect",
  effects: "read-only",
  summary: "A sketch read whole: its points, curves, constraints and profiles with positions, its solver status, which coordinates are still free, and its loose ends.",
  params: object({ sketch: optional(sketchRef("the sketch's sketch.create stepId or its name; default the open sketch (refused when none is open)")) }),
  result,
  supported: ["sketch (a step id or a name; default the open sketch)"],
  rejected: [
    "planar_dof (`dof` is the planar sketch's alone, and `wires_solve` has the 3D curves') and profiles_3d (3D profiles are step W9 of docs/plans/2026-12-18-3d-sketches.md), ink strokes, and visible (visibility is not ported)",
    "a link's sketch_placements, face_name, edge_name, vertex_name, auto_face, lost and name_dropped (NuoCAD names a link's source by step and role, and a lost source is a conflict, not a stale link)",
    "a point's fixed_by, a constraint's param and expression (expressions are not ported)",
    "a spline's knots (not ported); a conic is a spline with weights and a rho",
    "param_warnings (the warn parameter-check mode is not ported: bad params are refused)",
  ],
  ownChecks: "inspectRead",
});

function wireConstraintRow({ id, kind }: WireConstraint): SketchInspected["wire_constraints"][number] {
  switch (kind.type) {
    case "coincident": return { id, type: "coincident", a: { ...kind.a }, b: { ...kind.b } };
    case "along_axis": return { id, type: "along_axis", line: kind.line, axis: kind.axis };
    case "on_plane": return { id, type: "on_plane", point: { ...kind.point }, plane: structuredClone(kind.plane.source) as "xy", origin: [...kind.plane.origin], normal: [...kind.plane.normal] };
  }
}

/** #23's report of sketch `sk` with stage 1's fields added. */
export function withReadFields(report: InspectReport, doc: Pick<ReadContext, "replayer" | "state">, sk: Readonly<SketchState>): SketchInspected {
  const m = sk.model;
  const determined = doc.replayer.determined(m);
  const freedoms = determined ? doc.replayer.freedoms(m) : null;
  const redundant = new Set(sk.report.redundant);
  const found = doc.replayer.profiles(sk);
  const { picks, material } = profileViewParts(found, m);
  const ends = looseEnds(m);
  const base = report as unknown as SketchInspected;
  const wires = doc.replayer.wiresSolve(m);
  // Its frame is in the coordinates of its component.
  const placed = componentWorld(doc.state.occurrences, sk.component), plane = placeFrame(placed, sk.frame);
  return {
    ...base,
    curves: base.curves.map((c) => (freedoms ? { ...c, free: (c.type === "circle" || c.type === "ellipse") && freedoms.radii.has(c.id) ? ["radius"] : [] } : c)),
    points: base.points.map((q) => ({ ...q, world: [...applyPoint(placed, q.world)], ...(freedoms ? { free: q.fully_constrained ? [] : [...(freedoms.points.get(q.id) ?? [])] } : {}) })),
    constraints: m.constraints.map((c) => constraintRow(c, redundant)),
    profiles: base.profiles.map((p, i) => ({ ...p, material: !material || material.has(found.profiles[i]!), pick: structuredClone(picks[i]!) as { curves: string[] } | { point: Vec2 } })),
    finished: sk.finished,
    world_plane: { origin: [...plane.origin], x_dir: [...plane.xDir], y_dir: [...plane.yDir] },
    wires: wiresOf(m).map((w) => ({
      id: w.id,
      points: w.pts.length,
      start: w.pts[0] ? [...w.pts[0]] : null,
      end: w.pts.at(-1) ? [...w.pts.at(-1)!] : null,
      link: w.link ?? null,
      arc: w.arc ? { center: [...w.arc.center], radius: w.arc.radius, start: [...w.arc.start], end: [...w.arc.end], sweep_deg: arcSweep(w.arc) } : null,
      ...(w.control ? { control: { degree: w.control.degree, points: w.fit.map((q) => [...q] as [number, number, number]) } } : {}),
      ...(w.exact?.length ? { exact: w.exact.length } : {}),
      ...(w.blend ? { blend: { a: `${w.blend.a.wire}.${w.blend.a.end}`, b: `${w.blend.b.wire}.${w.blend.b.end}`, continuity: w.blend.continuity, follows: followsCurves(m, w) } } : {}),
    })),
    wire_constraints: wireConstraintsOf(m).map(wireConstraintRow),
    ...(wires ? { wires_solve: { ok: wires.ok, dof: wires.dof, failing: [...wires.failing], ...(wires.reason !== undefined ? { reason: wires.reason } : {}) } } : {}),
    options: { sketch_3d: m.view?.three_d === true, grid: m.view?.hide_grid !== true, slice: m.view?.slice === true },
    ...(found.error ? { profile_error: found.error } : {}),
    loose_ends: {
      open: ends.open.map((e) => ({ point: e.point, curve: e.curve })),
      untied: ends.untied.map((e) => ({ point: e.point, curve: e.curve, touches: "point" in e.touches ? { point: e.touches.point } : { curve: e.touches.curve } })),
    },
  };
}
