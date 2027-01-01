// The commands that work on a sketch and are checked by these definitions: what each takes and answers. sketchops.ts
// applies them to the sketch, cadops.ts runs the two that change what links read. Ported from solidcraft at
// ca999a7d371d45aae4e5380d6d927442a1d949fd (MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md):
// crates/engine/src/cmd/sketch.rs (move_points, detach_point, unlink_curve_group, dimension_tolerance, chain),
// sketch_create.rs (blend_curve, spline reverse and fit_tolerance), sketch_merge_lines.rs, sketch_construction.rs,
// sketch_ends.rs (loose_ends) and sketch_links.rs (references, update, freeze, repair and remove).
//
// Every edit but sketch.repair_link and sketch.update_references works on the sketch being edited, or, with none open, on
// the finished one `sketch` names, which is opened and finished again around it as one undo.

import { badParams } from "../errors.js";
import { defineCommand } from "../registry.js";
import { angle, anyObject, array, count, flag, integer, length, literal, nullable, number, object, oneOf, openObject, optional, point2, sketchRef, string, text, union, type Infer } from "../schema.js";
import { DIMENSION_ROLES, MAX_FEATURE_COUNT } from "../../sketch/annotation.js";
import { BLEND_ORDERS } from "../../sketch/blend.js";
import { CURVE_MODES, LENGTH_MODES, LINE_MODES, OFFSET_MODES, SECOND_CURVE_MODES } from "../../sketch/constructionLine.js";
import { MAX_MERGED_LINES } from "../../sketch/rejoin.js";
import { FIT_TOLERANCE, MAX_FITTED_POINTS } from "../../sketch/toleranceFit.js";

const sketch = optional(sketchRef("the sketch being edited, or with none open a finished one, by step id or name, which is opened and finished again around the edit (default: the sketch being edited)"));
const revision = integer("the design's revision after the change");
const feature = string("the step's id");
const ids = (description: string) => array(text(), {}, description);
const created = openObject({ points: ids("new points"), curves: ids("new curves"), constraints: ids("new constraints"), dimensions: ids("those of them that are dimensions") }, "what the step added, by id");
/** What a sketch edit answers beside its own keys. */
const made = { revision, feature, created };

const place = union([point2(), text()], "[x, y] in mm, or a point by id (`l1.end`, `p3`)", "[x, y] in mm, or a point of the sketch by id (`l1.end`, `p3`), which the curve then shares");
const curveOrAxis = (what: string) => text(undefined, `${what}: a curve's id, or \`x\` or \`y\` for the sketch's own axes`);

const named = {
  link: optional(text(undefined, "one link, by id (`j1`)")),
  links: optional(array(text(), { min: 1, max: 1000 }, "links, by id")),
  entities: optional(array(text(), { min: 1, max: 1000 }, "curves or points of links: the links they belong to")),
};
const someLink = (id: string) => (p: { link?: string; links?: string[]; entities?: string[] }) =>
  p.link !== undefined || p.links || p.entities ? null : badParams(id, "/link", "something to work on: give `link`, `links` or `entities`", p);

export const sketchMergeLines = defineCommand({
  id: "sketch.merge_lines",
  effects: "mutating",
  runs: "sketch",
  summary: "Merges lines that join end to end on one straight line into the first of them.",
  params: object({ curves: array(text(undefined, "a line, by id"), { min: 2, max: MAX_MERGED_LINES }, "the lines, in any order; the first named keeps its id and its direction"), sketch }),
  result: openObject({ ...made, line: string("the line that is left"), removed: ids("the lines that went") }),
  supported: ["what held the pieces' direction holds the merged line, and what held their lengths goes", "a point between two pieces that another curve or constraint uses stays on the line", "a feature that named a line that went follows the merged one"],
  rejected: ["lines apart, overlapping, or off one straight line by more than 1e-6 mm", "construction and drawn lines together", "projected lines, offset copies and lines a pattern repeats"],
});

export const sketchMovePoints = defineCommand({
  id: "sketch.move_points",
  effects: "mutating",
  runs: "sketch",
  summary: "Moves points of a sketch to given places as far as its constraints let them, and says where each ended.",
  params: object({
    moves: array(
      object({ point: optional(text(undefined, "the point, by id")), near: optional(point2("a place: the point nearest it, [x, y] in mm")), to: point2("where it goes, [x, y] in mm") }, "one point to move, named by `point` or found by `near`"),
      { min: 1, max: 1000 },
      "the moves, made one after the other; every point is found before the first moves",
    ),
    tolerance: optional(length("how far from `near` a point may be, in mm (default 0.1)")),
    sketch,
  }),
  result: openObject({
    ...made,
    moved: array(object({ point: nullable(text(undefined, "the point's id; null when it is gone")), to: point2("where it was to go"), at: nullable(point2("where it is now")), reached: flag("whether it got there, within 1e-6 mm") }), {}, "each move, in order"),
  }),
  supported: ["each point dragged like with sketch.drag: constraints hold, and the move goes as far as they allow"],
  rejected: ["a place two points are equally near", "a point of an offset's copy, which follows its source"],
  check: (p) => {
    const i = p.moves.findIndex((m) => (m.point === undefined) === (m.near === undefined));
    if (i >= 0) return badParams("sketch.move_points", `/moves/${i}`, "either `point` or `near`", p.moves[i]);
    return p.tolerance !== undefined && !(p.tolerance > 0) ? badParams("sketch.move_points", "/tolerance", "a length above 0", p.tolerance) : null;
  },
});

export const sketchDetachPoint = defineCommand({
  id: "sketch.detach_point",
  effects: "mutating",
  runs: "sketch",
  summary: "Takes a curve's point apart from the curves that share it, so that the curve moves on its own.",
  params: object({
    curve: text(undefined, "the curve that gets a point of its own"),
    point: text(undefined, "the shared point (`l1.end`, `p3`)"),
    offset: optional(point2("how far the curve's own point moves from there, [dx, dy] in mm (default: it stays)")),
    distance: optional(length("without `offset`: how far along the curve it moves, in mm, at most half the curve's length")),
    constraint: optional(text(undefined, "where several Coincidents hold the point: the one to take away")),
    sketch,
  }),
  result: openObject({ ...made, point: string("the curve's own point now"), detached_coincident: ids("the Coincidents that went") }),
  supported: ["a corner mirrored by a Symmetry comes apart on both sides", "a point only Coincidents tie to others loses those"],
  rejected: ["a point nothing else uses", "a projected curve, an offset's copy and a curve a pattern repeats"],
  check: (p) => (p.offset !== undefined && p.distance !== undefined ? badParams("sketch.detach_point", "/distance", "absent with `offset`", p.distance) : p.distance !== undefined && !(p.distance > 0) ? badParams("sketch.detach_point", "/distance", "a length above 0", p.distance) : null),
});

export const sketchUnlinkCurveGroup = defineCommand({
  id: "sketch.unlink_curve_group",
  effects: "mutating",
  runs: "sketch",
  summary: "Takes one curve out of a group of curves held equal or parallel and keeps the others held to one another.",
  params: object({ curve: text(undefined, "the curve, by id"), kind: oneOf(["equal", "parallel"], "which group it leaves"), sketch }),
  result: openObject({ ...made, removed: ids("the constraints that held the curve"), added: ids("the constraints that hold the others together in their place") }),
  supported: ["groups made with sketch.constraint.equal and sketch.constraint.parallel"],
  rejected: ["a curve in no such group"],
});

export const sketchSplineReverse = defineCommand({
  id: "sketch.spline.reverse",
  effects: "mutating",
  runs: "sketch",
  summary: "Turns a spline round, so that it runs the other way along the same path.",
  params: object({ curve: text(undefined, "the spline, by id"), sketch }),
  result: openObject({ ...made, curve: string("the spline") }),
  supported: ["fit point, control point and closed splines", "the points keep their ids and places and what is constrained to them; only their order in the spline turns round"],
  rejected: ["a projected spline, and one an offset follows or made"],
});

export const sketchSplineFitTolerance = defineCommand({
  id: "sketch.spline.fit_tolerance",
  effects: "mutating",
  runs: "sketch",
  summary: "Draws one smooth spline through as few of many points as keep them all within a tolerance.",
  params: object({
    points: array(point2(), { min: 2, max: MAX_FITTED_POINTS }, "the points along the curve, in order, [x, y] in mm: a traced, scanned or computed contour"),
    tolerance: optional(length(`how far any point may be from the spline, in mm (default ${FIT_TOLERANCE.default}, from ${FIT_TOLERANCE.min} to ${FIT_TOLERANCE.max})`)),
    periodic: optional(flag("true: a closed smooth contour; the first point need not be given again (default false)")),
    construction: optional(flag("true: a construction curve (default false)")),
    sketch,
  }),
  result: openObject({ ...made, curve: string("the spline"), points: integer("how many points it passes through"), deviation: number("the largest distance from a given point to the spline, in mm") }),
  supported: ["an ordinary fit point spline, whose points move and take constraints"],
  rejected: ["points too rough for 500 spline points to reach the tolerance: the refusal says how near it came"],
  check: (p) => (p.tolerance !== undefined && !(p.tolerance >= FIT_TOLERANCE.min && p.tolerance <= FIT_TOLERANCE.max) ? badParams("sketch.spline.fit_tolerance", "/tolerance", `a length from ${FIT_TOLERANCE.min} to ${FIT_TOLERANCE.max} mm`, p.tolerance) : null),
});

export const sketchBlendCurve = defineCommand({
  id: "sketch.blend_curve",
  effects: "mutating",
  runs: "sketch",
  summary: "Draws a smooth curve from the end of one curve to the end of another that runs on from both.",
  params: object({
    a: text(undefined, "where it starts: an end of a line, an arc or an open spline (`l1.end`)"),
    b: text(undefined, "where it ends, as `a`"),
    continuity: optional(oneOf(Object.keys(BLEND_ORDERS) as (keyof typeof BLEND_ORDERS)[], "how much it shares with each curve: g1 (default) the direction, g2 the curvature too, g3 how fast that changes, g4 one order more")),
    construction: optional(flag("true: a construction curve (default false)")),
    sketch,
  }),
  result: openObject({ ...made, curve: string("the spline between them") }),
  supported: ["g1: a cubic held tangent to both curves, which follows them", "g2 to g4: one Bézier curve of degree 5, 7 or 9 on the two ends, shaped as the curves are now; it does not follow a later change of their shape"],
  rejected: ["ends that coincide", "circles, ellipses and closed splines, which have no ends"],
});

export const sketchConstructionLine = defineCommand({
  id: "sketch.construction_line",
  effects: "mutating",
  runs: "sketch",
  summary: "Draws a construction line by what it must meet: an angle, a parallel, a tangent to circles, a bisector.",
  params: object({
    mode: optional(oneOf(LINE_MODES, "free (default) through `at` and `through`; horizontal and vertical; angle; parallel and perpendicular to `curve`; tangent_external from `at` to a circle; tangent_at a place on a circle, an arc or a spline's end; tangent_two to two circles; bisector of two lines")),
    at: optional(place),
    through: optional(place),
    curve: optional(curveOrAxis("what it is parallel, perpendicular or tangent to, or the first of two")),
    curve2: optional(curveOrAxis("the second circle or line of tangent_two and bisector")),
    angle: optional(angle("with mode angle: from the sketch's x axis, in degrees")),
    offset: optional(length("with horizontal, vertical or parallel: how far it stands from the axis or the line, on the side `at` is, in mm")),
    near: optional(point2("where several lines fit: the one nearest this place, [x, y]")),
    solution: optional(count(0, 7, "where several lines fit: which one, the first is 0")),
    alternate: optional(flag("where several lines fit: true takes the second")),
    length: optional(length("with horizontal, vertical, angle, parallel or perpendicular: how long it is, held by a dimension (default: across the drawing, 10 mm at least)")),
    construction: optional(flag("false: a drawn line, which needs `length` (default true)")),
    sketch,
  }),
  result: openObject({ ...made, line: string("the line"), solutions: integer("how many lines fit what was asked"), solution: integer("which of them it is, from 0") }),
  supported: ["the line is held by constraints to what it was placed by, so it follows a later change"],
  rejected: ["endless lines: a line without `length` ends at the size of the drawing", "what no line fits: a point inside the circle, concentric circles, parallel lines to bisect"],
  check: (p) => {
    const mode = p.mode ?? "free", bad = (key: string, expected: string) => badParams("sketch.construction_line", `/${key}`, expected, (p as Record<string, unknown>)[key]);
    if (mode === "free" && (p.at === undefined || p.through === undefined)) return bad(p.at === undefined ? "at" : "through", "two places the line runs through: `at` and `through`");
    if (mode !== "free" && p.through !== undefined) return bad("through", "absent: only mode free takes a second place");
    const places = mode !== "tangent_two" && mode !== "bisector" && !((mode === "horizontal" || mode === "vertical") && p.offset !== undefined);
    if (places && p.at === undefined) return bad("at", "the place the line starts at");
    if (CURVE_MODES.has(mode) !== (p.curve !== undefined)) return bad("curve", CURVE_MODES.has(mode) ? `the curve mode ${mode} needs` : `absent: mode ${mode} takes none`);
    if (SECOND_CURVE_MODES.has(mode) !== (p.curve2 !== undefined)) return bad("curve2", SECOND_CURVE_MODES.has(mode) ? `the second curve mode ${mode} needs` : `absent: mode ${mode} takes none`);
    if ((mode === "angle") !== (p.angle !== undefined)) return bad("angle", mode === "angle" ? "the angle, in degrees" : `absent: mode ${mode} takes none`);
    if (p.offset !== undefined && !(OFFSET_MODES.has(mode) && p.offset > 0)) return bad("offset", "a length above 0, with mode horizontal, vertical or parallel");
    if (p.length !== undefined && !(LENGTH_MODES.has(mode) && p.length > 0)) return bad("length", "a length above 0, with mode horizontal, vertical, angle, parallel or perpendicular");
    if (p.construction === false && p.length === undefined) return bad("construction", "true (the default) for a line without `length`");
    if ([p.near, p.solution, p.alternate === true ? true : undefined].filter((v) => v !== undefined).length > 1) return bad("near", "one of `near`, `solution` and `alternate`");
    return null;
  },
});

const sized = "in mm, or degrees for an angle";
const toleranceValue = union(
  [
    object({ plus: number(`how far above the value, ${sized}`), minus: number("how far below it, as a positive number") }, "deviations; the same twice for ±"),
    object({ upper: number(`the largest size allowed, ${sized}`), lower: number("the smallest") }, "limits"),
    object({ fit: text(4, "an ISO 286 class, as H7 for a hole or g6 for a shaft") }, "a fit"),
  ],
  "{plus, minus}, {upper, lower} or {fit}",
);

export const sketchDimensionTolerance = defineCommand({
  id: "sketch.dimension_tolerance",
  effects: "mutating",
  runs: "sketch",
  expressions: true,
  summary: "Gives a sketch dimension a tolerance or an ISO fit, marks it auxiliary or exact, or says how many features it counts.",
  params: object({
    dimension: text(undefined, "the dimension, by the id of its constraint (`k4`)"),
    tolerance: optional(nullable(toleranceValue, "the tolerance; null takes it away; left out: as it is")),
    role: optional(oneOf(DIMENSION_ROLES, "normal; auxiliary, for information and shown in parentheses; exact, a theoretically exact size shown in brackets")),
    count: optional(nullable(count(2, MAX_FEATURE_COUNT, "how many like features it stands for (`4× 6 mm`)"), "null: one")),
    sketch,
  }),
  result: openObject({ ...made, dimension: string("the dimension"), tolerance: optional(toleranceValue), role: optional(string("auxiliary or exact; absent for a normal one")), count: optional(integer("how many features it counts")) }),
  supported: ["says something and drives nothing: the sketch keeps its size", "sketch.inspect lists it with the dimension, and the app shows it"],
  rejected: ["a tolerance on an auxiliary or exact dimension", "a fit on an angle", "3D dimensions", "a dimension named by its parameter"],
  check: (p) => (p.tolerance === undefined && p.role === undefined && p.count === undefined ? badParams("sketch.dimension_tolerance", "/", "something to set: `tolerance`, `role` or `count`", p) : null),
});

export const sketchRemoveLink = defineCommand({
  id: "sketch.remove_link",
  effects: "mutating",
  runs: "sketch",
  summary: "Removes projected, intersected or included geometry from a sketch with its link to the model.",
  params: object({ ...named, sketch }),
  result: openObject({ ...made, removed: ids("the links that went"), kept_points: ids("their points that other curves are drawn on: they stay, free") }),
  supported: ["constraints on what goes go with it", "sketch.break_link keeps the geometry and lets go of the source instead"],
  rejected: ["a curve or point that no link made"],
  check: someLink("sketch.remove_link"),
});

export const sketchFreezeLink = defineCommand({
  id: "sketch.freeze_link",
  effects: "mutating",
  runs: "sketch",
  summary: "Holds projected, intersected or included geometry as it is now: it no longer follows its source.",
  params: object({ ...named, sketch }),
  result: openObject({ ...made, frozen: ids("the links held") }),
  supported: ["the link stays: its geometry cannot be edited and still says what it came from", "a source that is removed later is no conflict", "sketch.update_references with reproject reads it once more", "to let it follow again, retract this step"],
  rejected: ["the lines of the sketch's own axes, which follow nothing"],
  check: someLink("sketch.freeze_link"),
});

/** A reference as sketch.project takes it, for the definitions that name one. */
const reference = union([literal("origin"), text(1, "an axis of the component: X, Y or Z"), anyObject("{plane}, {axis}, {edge|face|vertex: {step, role}}, {body: {step}}, {sketch, curve|point}")], "a reference as sketch.project takes it", "what the link reads from now on, as sketch.project's `refs` name it: \"origin\", \"X\", {plane}, {edge|face|vertex: {step, role}}, {body: {step}} or {sketch, curve|point}");

export const sketchRepairLink = defineCommand({
  id: "sketch.repair_link",
  effects: "mutating",
  runs: "others",
  summary: "Gives a projected, intersected or included reference of a sketch another source and keeps its curves' ids.",
  params: object({ link: text(undefined, "the link, by id (`j1`; sketch.references lists them)"), ref: reference, sketch }),
  result: openObject({
    revision,
    link: string("the link"),
    rebuilt: flag("whether the new source has another shape, so that curves were added or taken away"),
    curves: ids("its curves now"),
    points: ids("its points now"),
    dropped_constraints: ids("the constraints that held what is no longer there"),
  }),
  supported: ["the step that made the link is amended, so a lost reference is found again, and what was drawn on it stays", "the sketch may be open or finished"],
  rejected: ["a frozen link, which reads nothing: retract the step that froze it first", "a source made after the link", "a line on the sketch's own axis"],
});

export const sketchUpdateReferences = defineCommand({
  id: "sketch.update_references",
  effects: "mutating",
  runs: "others",
  summary: "Says whether each linked reference of a sketch follows its source, and reads the frozen ones once more on request.",
  params: object({
    sketch: optional(sketchRef("the sketch, by step id or name (default: the one being edited, else every sketch with links)")),
    reproject: optional(flag("true: read the frozen references where their sources are now, once; they stay frozen (default false)")),
  }),
  result: openObject({
    revision,
    links: array(object({ sketch: string("the sketch"), link: string("the link"), source: string("what it reads"), status: oneOf(["unchanged", "changed", "frozen", "lost"], "changed: read anew and now elsewhere; frozen: not read; lost: its source is gone"), reason: optional(string("why it is lost")) }), {}, "every link of those sketches"),
    failed: array(object({ feature: string("the step"), error: string("why") }), {}, "the steps after the first of those sketches that do not build"),
    ok: flag("whether no link is lost and every later step builds"),
  }),
  supported: ["references that are not frozen follow their sources with every change of the design, so there is nothing to update for them"],
  rejected: ["capture (a design has no moves waiting to be captured)", "files (component.update_links reads linked files again)"],
});

/** The commands above that edit one sketch in a step of their own. */
export type RegistrySketchEdit = "sketch.merge_lines" | "sketch.move_points" | "sketch.detach_point" | "sketch.unlink_curve_group" | "sketch.spline.reverse" | "sketch.spline.fit_tolerance" | "sketch.blend_curve" | "sketch.construction_line" | "sketch.dimension_tolerance" | "sketch.remove_link" | "sketch.freeze_link";

export type RepairLinkParams = Infer<(typeof sketchRepairLink)["params"]>;
export type UpdateReferencesParams = Infer<(typeof sketchUpdateReferences)["params"]>;
