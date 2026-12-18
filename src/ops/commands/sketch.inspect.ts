// sketch.inspect (upstream solidcraft 578451de, crates/engine/src/schema/inspect.rs SketchInspected): a sketch read whole,
// its points, curves, constraints and profiles with their positions. The report is PR #23's (src/sketch/inspect.ts,
// answered by PilotCadOps with #23's checks: ownChecks); this definition gives it its schemas, and stage 1 of
// docs/plans/2026-11-21-agent-interface.md adds fields on top (withReadFields): which coordinates are still free (solver
// probes within DETERMINED_PROBES), the loose ends the sketch view marks, each profile's material and naming pick, each
// constraint's redundant flag, whether the sketch is finished, and why it has no profiles. Links (a curve's and a
// point's `link`, the sketch's `links`) are upstream's keys, read from the link model of #27 (src/sketch/link.ts).

import type { Vec2 } from "../../kernel/types.js";
import { looseEnds } from "../../sketch/ends.js";
import type { SketchInspected as InspectReport } from "../../sketch/inspect.js";
import { defineCommand, type ReadContext } from "../registry.js";
import type { SketchState } from "../replay.js";
import { constraintRow, constraintRowSchema } from "../rows.js";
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
    object({ type: literal("line"), start: text(), end: text(), start_at: point2(), end_at: point2(), ...own }),
    object({ type: literal("circle"), center: text(), center_at: point2(), radius: number(), ...own }),
    object({ type: literal("arc"), center: text(), start: text(), end: text(), center_at: point2(), start_at: point2(), end_at: point2(), radius: number("the distance from its centre to its start"), ...own }),
    object({ type: literal("ellipse"), center: text(), major: text(undefined, "the end of the axis as drawn"), center_at: point2(), major_at: point2(), radius: number("the radius across the drawn axis (upstream's minor radius)"), ...own }),
    object({ type: literal("spline"), points: array(text()), points_at: array(point2()), control: flag("the points are a B-spline's control points, not fit points"), degree: integer(), periodic: flag(), ...own }),
  ],
  "a line, circle, arc, ellipse or spline",
);
const pointSchema = object({
  id: text(),
  at: point2("in sketch coordinates"),
  world: point3("in model coordinates"),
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
/** What a link refers to, as the step that made it names it (src/ops/links.ts refJson). */
const linkSource = union(
  [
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
  "a reference as sketch.project takes it",
);
const linkSchema = object({
  id: text(undefined, "the link's id, as a curve's and a point's link name it"),
  kind: oneOf(["project", "include", "intersect"], "the command that made it: sketch.project, sketch.include_3d or sketch.intersect"),
  source: linkSource,
  ref: integer("the index of the reference in that step's refs"),
});

const result = object({
  id: text(undefined, "the sketch's sketch.create step id"),
  name: text(),
  plane: object({ origin: point3(), xDir: point3(), yDir: point3(), normal: point3() }, "its plane in the design"),
  status: oneOf(["solved", "failed"]),
  dof: nullable(integer(), "degrees of freedom left (0: fully constrained); null when the solve failed"),
  fully_constrained: flag(),
  failing: array(text(), {}, "constraints the solver names as conflicting"),
  redundant: array(text(), {}, "constraints that hold but add nothing"),
  solver: text(),
  determination: oneOf(["measured", "skipped"], "whether each curve's and point's fully_constrained was measured (skipped past the probe budget)"),
  curves: array(curveSchema),
  points: array(pointSchema),
  constraints: array(constraintRowSchema),
  profiles: array(profileSchema),
  links: array(linkSchema, {}, "links to geometry outside the sketch (projections, intersections, includes), as saved"),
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
    "world_plane, planar_dof, wires_solve, wire_constraints, profiles_3d, wires and visible (3D sketches and visibility are not ported)",
    "a link's sketch_placements, face_name, edge_name, vertex_name, auto_face, lost and name_dropped (NuoCAD names a link's source by step and role, and a lost source is a conflict, not a stale link)",
    "a point's fixed_by, a constraint's param and expression (expressions are not ported)",
    "conic curves, a spline's tangent_handles, knots and weights (not ported)",
    "param_warnings (the warn parameter-check mode is not ported: bad params are refused)",
  ],
  ownChecks: "inspectRead",
});

/** #23's report of sketch `sk` with stage 1's fields added. */
export function withReadFields(report: InspectReport, doc: Pick<ReadContext, "replayer">, sk: Readonly<SketchState>): SketchInspected {
  const m = sk.model;
  const determined = doc.replayer.determined(m);
  const freedoms = determined ? doc.replayer.freedoms(m) : null;
  const redundant = new Set(sk.report.redundant);
  const found = doc.replayer.profiles(sk);
  const { picks, material } = profileViewParts(found, m);
  const ends = looseEnds(m);
  const base = report as unknown as SketchInspected;
  return {
    ...base,
    curves: base.curves.map((c) => (freedoms ? { ...c, free: (c.type === "circle" || c.type === "ellipse") && freedoms.radii.has(c.id) ? ["radius"] : [] } : c)),
    points: base.points.map((q) => (freedoms ? { ...q, free: q.fully_constrained ? [] : [...(freedoms.points.get(q.id) ?? [])] } : q)),
    constraints: m.constraints.map((c) => constraintRow(c, redundant)),
    profiles: base.profiles.map((p, i) => ({ ...p, material: !material || material.has(found.profiles[i]!), pick: structuredClone(picks[i]!) as { curves: string[] } | { point: Vec2 } })),
    finished: sk.finished,
    ...(found.error ? { profile_error: found.error } : {}),
    loose_ends: {
      open: ends.open.map((e) => ({ point: e.point, curve: e.curve })),
      untied: ends.untied.map((e) => ({ point: e.point, curve: e.curve, touches: "point" in e.touches ? { point: e.touches.point } : { curve: e.touches.curve } })),
    },
  };
}
