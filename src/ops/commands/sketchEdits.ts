// The commands that work on a sketch and are checked by these definitions: what each takes and answers. sketchops.ts
// applies them to the sketch, cadops.ts runs the two that change what links read. Ported from solidcraft at
// ca999a7d371d45aae4e5380d6d927442a1d949fd (MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md):
// crates/engine/src/cmd/sketch.rs (move_points, detach_point, unlink_curve_group, dimension_tolerance, chain),
// sketch_create.rs (blend_curve, spline reverse and fit_tolerance), sketch_merge_lines.rs, sketch_construction.rs,
// sketch_create.rs (conic), sketch_equation.rs, sketch_divide.rs, sketch_group.rs, sketch_modify.rs (transform),
// sketch_ends.rs (loose_ends) and sketch_links.rs (references, update, freeze, repair and remove).
//
// Every edit but sketch.repair_link and sketch.update_references works on the sketch being edited, or, with none open, on
// the finished one `sketch` names, which is opened and finished again around it as one undo.

import { badParams } from "../errors.js";
import { defineCommand } from "../registry.js";
import { angle, anyObject, array, count, describe, flag, formula, integer, length, literal, nullable, number, object, oneOf, openObject, optional, point2, point3, sketchRef, string, text, union, type Infer } from "../schema.js";
import { DIMENSION_ROLES, MAX_FEATURE_COUNT } from "../../sketch/annotation.js";
import { BLEND_ORDERS } from "../../sketch/blend.js";
import { CURVE_MODES, LENGTH_MODES, LINE_MODES, OFFSET_MODES, SECOND_CURVE_MODES } from "../../sketch/constructionLine.js";
import { MAX_GROUP_NAME } from "../../sketch/groups.js";
import type { ShapeEdit } from "./sketchShapes.js";
import { ids, made, place, revision, sketch } from "./sketchParts.js";
import { MAX_DIVIDED_CURVES, MAX_DIVIDING_POINTS, MAX_SEGMENTS, SCALE_RANGE } from "../../sketch/reshape.js";
import { COORDINATES, MAX_FORMULA } from "../equation.js";
import { MAX_HELIX_TURNS } from "../helix.js";
import { faceRef as face } from "./bodySteps.js";
import type { SketchAgentEdit } from "./sketchAgentEdits.js";
import { MAX_MERGED_LINES } from "../../sketch/rejoin.js";
import { FIT_TOLERANCE, MAX_FITTED_POINTS } from "../../sketch/toleranceFit.js";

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

const somewhere = (description: string) => union([point2("on the sketch plane, [x, y] in mm"), point3("in space, [x, y, z] in mm, in the design's coordinates")], "[x, y] on the sketch plane, or [x, y, z] in space", description);

export const sketchMovePoints = defineCommand({
  id: "sketch.move_points",
  effects: "mutating",
  runs: "sketch",
  summary: "Moves points of a sketch to given places, or by given distances, as far as its constraints let them, and says where each ended.",
  params: object({
    moves: array(
      object(
        {
          point: optional(text(undefined, "the point, by id or as a curve names it; a point of a 3D curve as `w1.start`, `w1.end`, `w1.through` or `w1.<n>`, counted from 0")),
          near: optional(somewhere("a place: the point nearest it, a 3D curve's for [x, y, z]")),
          to: optional(somewhere("where it goes; [x, y, z] for a point of a 3D curve")),
          by: optional(somewhere("how far it goes, instead of `to`")),
        },
        "one point to move, named by `point` or found by `near`",
      ),
      { min: 1, max: 1000 },
      "the moves; every point is found before the first moves. Points on the plane move one after the other, those of 3D curves together",
    ),
    tolerance: optional(length("how far from `near` a point may be, in mm (default 0.1)")),
    sketch,
  }),
  result: openObject({
    ...made,
    moved: array(object({ point: nullable(text(undefined, "the point's id; null when it is gone")), to: somewhere("where it was to go"), at: nullable(somewhere("where it is now")), reached: flag("whether it got there, within 1e-6 mm") }), {}, "each move, in order"),
  }),
  supported: ["each point dragged like with sketch.drag: constraints hold, and the move goes as far as they allow", "points of 3D curves, with the ends joined to them; a 3D blend curve follows"],
  rejected: ["a place two points are equally near", "a point of an offset's copy, which follows its source", "the inner control points of a 3D blend curve, which its curves set", "[x, y, z] for a point on the sketch plane: sketch.move with `z` takes it off the plane"],
  check: (p) => {
    const i = p.moves.findIndex((m) => (m.point === undefined) === (m.near === undefined));
    if (i >= 0) return badParams("sketch.move_points", `/moves/${i}`, "either `point` or `near`", p.moves[i]);
    const j = p.moves.findIndex((m) => (m.to === undefined) === (m.by === undefined));
    if (j >= 0) return badParams("sketch.move_points", `/moves/${j}`, "either `to` or `by`", p.moves[j]);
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
    distance: optional(length("without `offset`: how far along the curve it moves, in mm, at most half the curve's length; a point that is no end of it, such as a centre, stays")),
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
    a: text(undefined, "where it starts: an end of a line, an arc or an open spline (`l1.end`), or of a 3D curve (`w1.end`)"),
    b: text(undefined, "where it ends, as `a`: both on the sketch plane, or both of 3D curves"),
    continuity: optional(oneOf(Object.keys(BLEND_ORDERS) as (keyof typeof BLEND_ORDERS)[], "how much it shares with each curve: g1 (default) the direction, g2 the curvature too, g3 how fast that changes, g4 one order more")),
    construction: optional(flag("true: a construction curve (default false; not for 3D curves)")),
    sketch,
  }),
  result: openObject({ ...made, curve: string("the spline between them") }),
  supported: ["on the plane with g1: a cubic held tangent to both curves, which follows them", "on the plane with g2 to g4: one Bézier curve of degree 5, 7 or 9 on the two ends, shaped as the curves are now; it does not follow a later change of their shape", "between 3D curves, those that follow the design (sketch.intersection_curve, sketch.project_to_surface, sketch.helix) among them: a 3D control point spline of degree 3, 5, 7 or 9 that is made again whenever they move, at every continuity"],
  rejected: ["ends that coincide", "one end on the plane and one of a 3D curve", "circles, ellipses and closed splines, which have no ends"],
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
    infinite: optional(flag("true: it runs on past both ends across the drawing, and cuts and stops other curves anywhere along it; not with `length` (default false)")),
    sketch,
  }),
  result: openObject({ ...made, line: string("the line"), solutions: integer("how many lines fit what was asked"), solution: integer("which of them it is, from 0") }),
  supported: ["the line is held by constraints to what it was placed by, so it follows a later change", "without `length` or `infinite` it ends at the size of the drawing", "crosshairs: mode horizontal and mode vertical at \"origin\" with `infinite`, then sketch.constraint.fix on both"],
  rejected: ["`infinite` with `length` or with a drawn line", "what no line fits: a point inside the circle, concentric circles, parallel lines to bisect"],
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
    if (p.infinite && (p.length !== undefined || p.construction === false)) return bad("infinite", "absent with `length` and with construction: false");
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
  supported: ["the link stays: its geometry cannot be edited and still says what it came from", "a source that is removed later is no conflict", "sketch.update_references with reproject reads it once more", "to let it follow again, retract this step, or amend its `links` when it froze others too; sketch.references names it in `frozen_by` (a projection made with `frozen: true` is amended to false)"],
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

const formulaText = (what: string) => formula(MAX_FORMULA, what);

export const sketchConic = defineCommand({
  id: "sketch.conic",
  effects: "mutating",
  runs: "sketch",
  expressions: true,
  summary: "Draws a conic curve, part of an ellipse, a parabola or a hyperbola, between two points and toward an apex.",
  params: object({
    start: place,
    end: place,
    apex: union([point2(), text()], "[x, y] in mm, or a point by id", "where its tangents at both ends meet: [x, y] in mm, or a point of the sketch by id"),
    rho: optional(number("how full it is, between 0 and 1 (default 0.5): below 0.5 part of an ellipse, 0.5 a parabola, above 0.5 a hyperbola")),
    construction: optional(flag("true: a construction curve (default false)")),
    sketch,
  }),
  result: openObject({ ...made, curve: string("the curve: a spline of degree 2 whose apex has a weight") }),
  supported: ["it follows its three points when they move, and stays a conic of the same rho", "sketch.inspect lists its `rho` and `weights`", "tangent and point constraints as a spline takes them"],
  rejected: ["two of the three points at one place", "Smooth (sketch.constraint.curvature) on it", "dragging rho: amend the step"],
  check: (p) => (p.rho !== undefined && !(p.rho > 1e-6 && p.rho < 1 - 1e-6) ? badParams("sketch.conic", "/rho", "a number between 0 and 1", p.rho) : null),
});

export const sketchEquationCurve = defineCommand({
  id: "sketch.equation_curve",
  effects: "mutating",
  runs: "sketch",
  expressions: true,
  summary: "Draws a curve from formulas, x(t) and y(t) or y = f(x), which may read the design's parameters and then follow them.",
  params: object({
    x: optional(formulaText("x(t): a formula of `t` in the design's expression language, as \"r * cos(t)\"; left out with `explicit`")),
    y: formulaText("y(t), or with `explicit` a formula of `x`"),
    z: optional(formulaText("z(t): makes it a 3D curve, in the coordinates of the sketch's component; needs 3D on (sketch.options sketch_3d: true)")),
    explicit: optional(flag("true: y = f(x), with `x` running from `start` to `end` in mm (default false)")),
    coordinates: optional(oneOf(COORDINATES, "what the formulas give: cartesian (default) x, y, z; cylindrical the distance from the z axis, the angle about it from x, and z (without `z`: polar coordinates in the plane); spherical the distance from the origin, the angle from the z axis, and the angle about it from x")),
    start: formulaText("where the variable starts: a number or an expression; an angle counts in radians (\"360 deg\" is 2 * pi), a length in mm"),
    end: formulaText("where it ends, as `start`"),
    tolerance: optional(length(`how far the curve may be from the formulas, in mm (default ${FIT_TOLERANCE.default}, from ${FIT_TOLERANCE.min} to ${FIT_TOLERANCE.max})`)),
    construction: optional(flag("true: a construction curve; not with `z` (default false)")),
    variable_unit: optional(oneOf(["number", "range"], "what the variable is in the formulas: number (default) plain, range a length, as `start` and `end` then are")),
    sketch,
  }),
  result: openObject({ ...made, curve: string("the spline, or the 3D curve (`w1`)"), points: integer("how many points it passes through"), closed: flag("whether it ends where it starts, and so closes smoothly"), deviation: number("the largest distance measured between the curve and the formulas, in mm, at up to 4,000 places") }),
  supported: ["a plain number in sin(), cos() and tan() is in degrees, as in every expression: write `t rad` for radians", "a result without a unit is in mm, or degrees for an angle", "its points are fixed, and are placed again from the formulas when a parameter changes; where those no longer keep its tolerance, more are put between them, and a 3D curve's are placed anew; a 3D curve of which a step names another point than the first keeps its number of points, whatever it then misses"],
  rejected: ["formulas with no value, or none within the modelling range, at one of its points", "a curve that 500 points do not follow within the tolerance", "a bump narrower than about a thousandth of the curve may pass unseen: the distance is measured at places, not proved"],
  check: (p) => {
    const bad = (key: string, expected: string) => badParams("sketch.equation_curve", `/${key}`, expected, (p as Record<string, unknown>)[key]);
    if (p.explicit === true) {
      for (const key of ["x", "z"] as const) if (p[key] !== undefined) return bad(key, "absent with `explicit`, which is the plane curve y = f(x)");
      if (p.coordinates !== undefined && p.coordinates !== "cartesian") return bad("coordinates", "cartesian (the default) with `explicit`");
    } else if (p.x === undefined) return bad("x", "a formula of t, or `explicit: true` for y = f(x)");
    if (p.coordinates === "spherical" && p.z === undefined) return bad("z", "the third formula spherical coordinates need");
    if (p.construction === true && p.z !== undefined) return bad("construction", "absent or false for a 3D curve");
    return p.tolerance !== undefined && !(p.tolerance >= FIT_TOLERANCE.min && p.tolerance <= FIT_TOLERANCE.max) ? bad("tolerance", `a length from ${FIT_TOLERANCE.min} to ${FIT_TOLERANCE.max} mm`) : null;
  },
});

export const sketchPointDivide = defineCommand({
  id: "sketch.point.divide",
  effects: "mutating",
  runs: "sketch",
  summary: "Puts points on curves that divide each into parts of equal length, and holds them there.",
  params: object({
    curve: optional(text(undefined, "the curve, by id")),
    curves: optional(array(text(), { min: 1, max: MAX_DIVIDED_CURVES }, "instead of `curve`: several, each divided alike")),
    segments: count(2, MAX_SEGMENTS, "how many equal parts"),
    sketch,
  }),
  result: openObject({ ...made, points: ids("the points, along each curve in turn"), constraints: ids("what holds each at its share of the length") }),
  supported: ["lines, arcs, circles, ellipses and splines, measured along the curve", "an open curve gets a point fewer than parts, a closed one as many, the first where it starts", "the points stay at their shares when the curve changes"],
  rejected: [`more than ${MAX_DIVIDING_POINTS} points at once`, "a curve without length"],
  check: (p) => ((p.curve === undefined) === (p.curves === undefined) ? badParams("sketch.point.divide", "/curve", "either `curve` or `curves`", p) : null),
});

export const sketchGroupMake = defineCommand({
  id: "sketch.group.make",
  effects: "mutating",
  runs: "sketch",
  summary: "Makes curves one group that keeps its shape while it moves, turns and, where asked, grows as one.",
  params: object({
    curves: array(text(undefined, "a curve, by id"), { min: 1, max: 20_000 }, "its curves; one of a pattern brings the whole pattern"),
    scale: optional(oneOf(["fixed", "free"], "fixed (default): it keeps its size; free: its proportions, and one length dimension sizes it")),
    origin: optional(text(undefined, "the point its origin goes on, by id (default: the middle of the curves)")),
    name: optional(text(MAX_GROUP_NAME, "a name for it")),
    show_constraints: optional(flag("true: the app shows the constraints it holds (default false)")),
    sketch,
  }),
  result: openObject({ ...made, group: string("the group"), axis: string("its axis, a construction line from its origin along sketch +X"), origin: string("its origin: the axis's start"), held: ids("the constraints wholly inside it, kept but not solved until it is ungrouped"), dof: nullable(integer(), "the sketch's degrees of freedom now") }),
  supported: ["nothing moves", "place it by constraints on its origin and axis, or move one member: the rest comes along", "sketch.inspect lists the groups"],
  rejected: ["a curve of another group, a projected curve and an offset's copy", "an edit that changes one member alone, as a trim, and a new constraint wholly inside it: make them with sketch.group.open", "copies of it by a pattern (not ported)"],
});

export const sketchGroupUngroup = defineCommand({
  id: "sketch.group.ungroup",
  effects: "mutating",
  runs: "sketch",
  summary: "Turns a group back into plain curves and lets the constraints it held drive again where they hold.",
  params: object({ group: text(undefined, "the group, by id"), sketch }),
  result: openObject({ ...made, curves: ids("its curves"), restored: ids("the constraints that drive again"), dropped: ids("those removed because they no longer hold, as a turned group's Horizontal") }),
  supported: ["its axis stays as a plain construction line", "the dimensions of a group that grew grow with it, also those set by an expression: their steps keep the value before, and this step scales it"],
  rejected: ["a group that is not there"],
});

export const sketchTransform = defineCommand({
  id: "sketch.transform",
  effects: "mutating",
  runs: "sketch",
  expressions: true,
  summary: "Scales, turns and moves part of a sketch in one step, also by a different width and height.",
  params: object({
    entities: array(text(undefined, "a curve or a point, by id"), { min: 1, max: 20_000 }, "what to change; a member of a group brings the whole group"),
    factor: optional(number("the scale, above 0 (default 1)")),
    scale_x: optional(number("instead of `factor`: the scale along the sketch's x axis")),
    scale_y: optional(number("with `scale_x`: the scale along the sketch's y axis")),
    angle: optional(angle("the turn in degrees, counter-clockwise (default 0)")),
    center: optional(point2("what it is scaled and turned about, [x, y] in mm (default the sketch's origin)")),
    translate: optional(point2("the move after that, [dx, dy] in mm (default none)")),
    sketch,
  }),
  result: openObject({ ...made, curves: ids("the curves changed"), released: array(object({ id: string("the constraint"), kind: string("its kind") }), {}, "the constraints that went, as they no longer hold") }),
  supported: [
    "the driving lengths, radii and diameters wholly inside grow by `factor`; their steps keep the value before, and this step scales it",
    "with a different width and height an arc becomes a spline with weights and a circle an ellipse, both exact, and an open fit spline a control point spline",
    "constraints to what stays are kept where they still hold",
  ],
  rejected: ["fixed points, projected geometry and the sketch's origin, when they would move", "a different width and height for a group, a pattern, an offset or what has a driving dimension", "a selection that leaves the constraint solver no way to keep it: the sketch then says what conflicts"],
  check: (p) => {
    const bad = (key: string, expected: string) => badParams("sketch.transform", `/${key}`, expected, (p as Record<string, unknown>)[key]);
    if ((p.scale_x === undefined) !== (p.scale_y === undefined)) return bad(p.scale_x === undefined ? "scale_x" : "scale_y", "both `scale_x` and `scale_y`, or `factor` for an even scale");
    if (p.factor !== undefined && p.scale_x !== undefined) return bad("factor", "absent with `scale_x` and `scale_y`");
    for (const key of ["factor", "scale_x", "scale_y"] as const) if (p[key] !== undefined && !(p[key] > SCALE_RANGE[0] && p[key] < SCALE_RANGE[1])) return bad(key, "a scale above 0 and below 1,000,000");
    return [p.factor, p.scale_x, p.angle, p.translate].every((v) => v === undefined) ? badParams("sketch.transform", "/", "a change: `factor`, `scale_x` and `scale_y`, `angle` or `translate`", p) : null;
  },
});

export const sketchAlongAxis = defineCommand({
  id: "sketch.constraint.along_axis",
  effects: "mutating",
  runs: "sketch",
  summary: "Holds 3D lines of a 3D sketch parallel to its x, y or z axis.",
  params: object({
    line: optional(text(undefined, "the 3D line, by id (`w1`)")),
    lines: optional(array(text(), { min: 1, max: 1000 }, "instead of `line`: several, by id")),
    axis: oneOf(["x", "y", "z"], "the axis of the sketch's 3D space, which is its component's, not the sketch plane's"),
    sketch,
  }),
  result: openObject({ ...made, constraints: ids("one 3D constraint for each line; the one there was for a line already held so") }),
  supported: ["the 3D curves move as little as the sketch's 3D constraints let them, and joined ends stay joined", "sketch.move takes what is held as far as it may go", "sketch.inspect lists the 3D constraints and the freedom they leave, and sketch.delete takes one away"],
  rejected: ["planar lines (sketch.constraint.horizontal_vertical holds those)", "3D splines, arcs and points", "what the other 3D constraints leave no place for"],
  check: (p) => ((p.line === undefined) === (p.lines === undefined) ? badParams("sketch.constraint.along_axis", "/line", "either `line` or `lines`", p) : null),
});

export const sketchOnPlane = defineCommand({
  id: "sketch.constraint.on_plane",
  effects: "mutating",
  runs: "sketch",
  summary: "Holds 3D points of a 3D sketch on a plane through the origin, a construction plane or a flat face.",
  params: object({
    point: optional(text(undefined, "the 3D point: its id (`q1`), or a 3D curve's `w1.start`, `w1.end`, `w1.through` (an arc's) or `w1.<n>`")),
    points: optional(array(text(), { min: 1, max: 1000 }, "instead of `point`: several")),
    plane: union([text(), anyObject("{face: {step, role}}")], "xy, yz or xz, a construction plane by its step id or name, or {face: {step, role}}", "xy, yz or xz of the sketch's 3D space (its component's), a construction plane by its step id or name, or a flat face {face: {step, role}}, which the points then follow"),
    sketch,
  }),
  result: openObject({ ...made, constraints: ids("one 3D constraint for each point; the one there was for a point already held so") }),
  supported: ["the points follow the face or construction plane when it moves", "the 3D curves move as little as the sketch's 3D constraints let them, and joined ends stay joined", "sketch.inspect lists the 3D constraints and the freedom they leave, and sketch.delete takes one away"],
  rejected: ["points of the sketch's own plane", "curved faces", "a face or plane made after the sketch", "what the other 3D constraints leave no place for"],
  check: (p) => ((p.point === undefined) === (p.points === undefined) ? badParams("sketch.constraint.on_plane", "/point", "either `point` or `points`", p) : null),
});

const roundFace = describe(face, "the cylindrical or conical face it winds on, which it then follows");
const helixEnd = (which: string) => union([object({ angle: angle("degrees about the face's axis, from the world axis X, Y or Z least along it") }), object({ point: point3("a point level with it and at its angle, in the sketch's component's coordinates") })], "{angle} or {point: [x, y, z]}", which);

export const sketchHelix = defineCommand({
  id: "sketch.helix",
  effects: "mutating",
  runs: "sketch",
  expressions: true,
  summary: "Winds a helix on a cylindrical or conical face, as a 3D curve that follows the face: a path for a pipe, a sweep or a thread.",
  params: object({
    face: roundFace,
    input: optional(oneOf(["turns", "pitch", "turns_and_pitch"], "what is given (default turns): turns, over the face's height or to the end point; pitch, to the end point or as many turns as stay on the face; or both, whose product is the height")),
    turns: optional(number("how many turns, above 0 and at most 1000 (with turns and turns_and_pitch); it makes the nearest number that ends at the end angle")),
    pitch: optional(length("mm risen in each turn (with pitch and turns_and_pitch)")),
    start: optional(helixEnd("where it starts (default {angle: 0}); at an angle it starts on the face's end: the lower one along the axis, or the one farther from an end point")),
    end: optional(helixEnd("where it ends (default {angle: 0}); turns_and_pitch takes an angle only")),
    direction: optional(oneOf(["clockwise", "counterclockwise"], "which way it turns as seen from its start along the axis (default clockwise: a right-hand helix)")),
    sketch,
  }),
  result: openObject({
    ...made, link: string("the link that keeps it on the face"), curve: string("the 3D curve"), turns: number("the turns made"), pitch: number("mm risen in each turn"), height: number("mm along the axis"),
    radius_start: number("mm"), radius_end: number("mm"), start: point3("where it starts"), end: point3("where it ends"),
  }),
  supported: ["it winds on the face's whole cylinder or cone, also where the face is only a part of one", "it follows the face: its height, radius and place", "the sketch need not have 3D on", "curve pieces within 3e-8 of the radius of the true helix", "sketch.break_link makes it free, sketch.freeze_link keeps it as it is"],
  rejected: ["faces that are no cylinder or cone", "a helix that reaches a cone's tip", "a pitch that runs past the face before it reaches the end angle", "more than 1000 turns in one curve"],
  check: (p) => {
    const bad = (at: string, want: string, got: unknown) => badParams("sketch.helix", at, want, got), input = p.input ?? "turns";
    if (input !== "pitch" && !(p.turns !== undefined && p.turns > 0 && p.turns <= MAX_HELIX_TURNS)) return bad("/turns", `a number above 0 and at most ${MAX_HELIX_TURNS}`, p.turns);
    if (input === "pitch" && p.turns !== undefined) return bad("/turns", "nothing: with input pitch the turns follow", p.turns);
    if (input !== "turns" && !(typeof p.pitch === "number" && p.pitch > 0)) return bad("/pitch", "mm above 0", p.pitch);
    if (input === "turns" && p.pitch !== undefined) return bad("/pitch", "nothing: with input turns the pitch follows (turns_and_pitch takes both)", p.pitch);
    if (input === "turns_and_pitch" && p.end && "point" in p.end) return bad("/end", "{angle}: turns and pitch fix where the helix ends; give only the turns or only the pitch with a point", p.end);
    for (const k of ["start", "end"] as const) {
      const e = p[k];
      if (e && "angle" in e && !(Math.abs(e.angle as number) < 1e9)) return bad(`/${k}/angle`, "degrees, below 1e9 either way", e.angle);
    }
    return null;
  },
});

const spaceCurve = object({ sketch: text(undefined, "a sketch made before this one: its step id or name"), curve: text(undefined, "a curve of it, by id"), path: optional(array(text(), { min: 1, max: 64 }, "where its component is placed more than once: the occurrence ids down to the placement meant (default: the first)")) }, "a curve of another sketch");
const crossed = (which: string) => anyObject(`${which}: {body: {step}} a whole body, {face: {step, role}} one face, or {sketch, curve} a curve of another sketch, standing for the wall it makes straight along that sketch's normal`);

export const sketchIntersectionCurve = defineCommand({
  id: "sketch.intersection_curve",
  effects: "mutating",
  runs: "sketch",
  summary: "Draws the 3D curves in which two bodies, faces or sketch curves cross, and keeps them there as those change.",
  params: object({ a: crossed("the first"), b: crossed("the second"), sketch }),
  result: openObject({ ...made, link: string("the link that keeps them on both"), curves: ids("the 3D curves, one for each crossing") }),
  supported: ["two sketch curves: the 3D curve that looks like each of them along its sketch's normal", "pieces that meet end to end are one curve", "the sketch need not have 3D on", "sketch.break_link makes them free, sketch.freeze_link keeps them as they are"],
  rejected: ["what does not meet in a curve", "two curves of parallel sketches", "3D curves of a sketch", "mesh bodies", "what is made after the sketch"],
});

export const sketchProjectToSurface = defineCommand({
  id: "sketch.project_to_surface",
  effects: "mutating",
  runs: "sketch",
  summary: "Lays curves of other sketches onto faces, flat or curved, as 3D curves that follow the curves and the faces.",
  params: object({
    curves: array(spaceCurve, { min: 1, max: 500 }, "the curves, of sketches made before this one; planar curves and 3D curves"),
    face: optional(describe(face, "the face they go onto")),
    faces: optional(array(face, { min: 1, max: 100 }, "instead of `face`, or with it: several; each curve goes onto each of them")),
    direction: optional(oneOf(["sketch", "curve", "face_normal"], "which way they go: along the normal of the sketch being edited (default), of the sketch each curve is drawn in, or each point to its foot on the face, square to it")),
    flip: optional(flag("true: where the faces lie on both sides of a curve, onto the side against the normal instead of along it (default false)")),
    past_edge: optional(flag("true: a curve that runs past the face's edge goes on along its surface to the curve's end (default false: it stops at the edge)")),
    sketch,
  }),
  result: openObject({
    ...made,
    links: array(object({ link: text(), curve: anyObject("the source curve"), face: anyObject("the face"), curves: ids("its 3D curves") }), {}, "one link for each curve and the face it lands on, with its 3D curves"),
    skipped: optional(array(object({ curve: anyObject("the source curve"), reason: text() }), {}, "the curves that miss every face, with the reason")),
    warning: optional(string("how many curves were left out")),
    cut_at_edge: optional(ids("with past_edge: the links whose curve still stops short of its end, as the surface can't be continued there or something hides the rest")),
  }),
  supported: ["of a face met twice, the side the projection meets first", "a curve that misses is left out and named; refused only when none lands", "up to 1000 curves times faces", "the sketch need not have 3D on", "sketch.break_link makes them free, sketch.freeze_link keeps them as they are"],
  rejected: ["direction curve for a 3D curve, which is drawn in no plane", "with face_normal, a curve that runs off the face's edge or over a hole in it", "mesh bodies", "what is made after the sketch"],
  check: (p) => {
    const faces = (p.face ? 1 : 0) + (p.faces?.length ?? 0);
    if (!faces) return badParams("sketch.project_to_surface", "/face", "a face, or `faces`", p);
    if (p.curves.length * faces > 1000) return badParams("sketch.project_to_surface", "/curves", "at most 1000 curves times faces", `${p.curves.length} curves onto ${faces} faces`);
    if (p.direction === "face_normal" && (p.past_edge || p.flip)) return badParams("sketch.project_to_surface", p.flip ? "/flip" : "/past_edge", "nothing with direction face_normal: each point has one foot on the face", true);
    return null;
  },
});

/** The commands above that edit one sketch in a step of their own. */
export type RegistrySketchEdit = SketchAgentEdit | ShapeEdit | "sketch.merge_lines" | "sketch.move_points" | "sketch.detach_point" | "sketch.unlink_curve_group" | "sketch.spline.reverse" | "sketch.spline.fit_tolerance" | "sketch.blend_curve" | "sketch.construction_line" | "sketch.dimension_tolerance" | "sketch.remove_link" | "sketch.freeze_link" | "sketch.conic" | "sketch.equation_curve" | "sketch.point.divide" | "sketch.group.make" | "sketch.group.ungroup" | "sketch.transform" | "sketch.constraint.along_axis" | "sketch.constraint.on_plane" | "sketch.helix" | "sketch.intersection_curve" | "sketch.project_to_surface";

export type RepairLinkParams = Infer<(typeof sketchRepairLink)["params"]>;
export type UpdateReferencesParams = Infer<(typeof sketchUpdateReferences)["params"]>;
