// The sketch edits made for agents: each names what it works on, tries with the solver what it may leave out, and answers for
// what it did and what it did not. sketchops.ts applies them to the sketch, as it does the edits of sketchEdits.ts.
//
// They stand for commands of solidcraft's app at ca999a7d371d45aae4e5380d6d927442a1d949fd (MIT OR Apache-2.0, taken under
// MIT; see NOTICE and ATTRIBUTION.md) that act on a selection or a mode: crates/engine/src/cmd/sketch_constraints.rs
// (toggle_diameter, auto_constrain_datum) and sketch_ends.rs (loose_ends_tie).

import { badParams } from "../errors.js";
import { defineCommand } from "../registry.js";
import { angle, array, count, flag, integer, length, number, object, oneOf, openObject, optional, point2, sketchRef, string, text, union } from "../schema.js";
import { edgeRef } from "./bodySteps.js";
import { fitTangent } from "../rows.js";
import { MAX_STRENGTH } from "../../sketch/splineHandles.js";
import { FIT_CURVES } from "../../sketch/sectionFit.js";
import { FIT_TOLERANCE } from "../../sketch/toleranceFit.js";
import { MAX_THROUGH } from "../../sketch/throughPlane.js";
import type { ReplaceMatch } from "../../sketch/replace.js";
import { GROUP_EDITS, MAX_GROUP_EDITS } from "../groupEdit.js";
import { INCLUDES } from "../../sketch/datumConstrain.js";
import { MAX_AUTO_TRIALS } from "../../sketch/autoConstrain.js";

export const sketch = optional(sketchRef("the sketch being edited, or with none open a finished one, by step id or name, which is opened and finished again around the edit (default: the sketch being edited)"));
const ids = (description: string) => array(text(), {}, description);
const created = openObject({ points: ids("new points"), curves: ids("new curves"), constraints: ids("new constraints"), dimensions: ids("those of them that are dimensions") }, "what the step added, by id");
/** What a sketch edit answers beside its own keys; `feature` is empty where nothing changed and no step was made. */
export const made = { revision: integer("the design's revision after the change"), feature: string("the step's id; empty when nothing had to change, and no step was made"), created };

const touched = union([object({ point: string("another curve's end") }), object({ curve: string("a curve, between its ends") })], "{point} or {curve}", "what it lies on");
const dofs = { dof_before: integer("the degrees of freedom the sketch had"), dof: integer("those it has now") };

export const sketchToggleDiameter = defineCommand({
  id: "sketch.toggle_diameter",
  effects: "mutating",
  runs: "sketch",
  summary: "Makes a dimension show a diameter or a radius, as named, and leaves the geometry and every parameter as they are.",
  params: object({
    constraint: text(undefined, "the dimension, by id: a circle's or an arc's radius or diameter, or the distance of a point or a line from a construction line or a sketch axis, which a turned part is drawn from"),
    diameter: flag("true: it shows the diameter; false: the radius, or the distance itself"),
    sketch,
  }),
  result: openObject({
    ...made,
    constraint: string("the dimension"),
    diameter: flag("what it shows now"),
    value: number("its value now, in mm"),
    changed: flag("false when it showed that already"),
    scaled_by: number("how many times what its own step says its value is: an amend of that step gives the value before this (1: as it says)"),
  }),
  supported: [
    "the step that made the dimension keeps its value and its expression, so the dimension goes on following a parameter, and whatever else reads that parameter does not change",
    "a repeated call changes nothing and makes no step",
    "a tolerance in mm is doubled or halved with the value",
    "a reference dimension as well as a driving one",
  ],
  rejected: ["a dimension that shows only one of the two: a line's length, an ellipse's radius, a distance from a drawn line", "a dimension with an ISO fit, which stands for other limits at another size"],
});

export const sketchLooseEndsTie = defineCommand({
  id: "sketch.loose_ends.tie",
  effects: "mutating",
  runs: "sketch",
  summary: "Ties the ends that only lie on another curve, each tried with the solver first, and says which it left and why.",
  params: object({
    points: optional(array(text(undefined, "a point, by id"), { min: 1, max: 10_000 }, "the ends to tie (default: every one sketch.loose_ends lists as untied)")),
    leave: optional(array(text(), { min: 1, max: 10_000 }, "points and curves whose contacts stay as they are, such as parts that only touch")),
    within: optional(length("ties ends that lie this far from another curve as well, in mm (default: only those that touch)")),
    max_move: optional(length("how far anything may move for one tie, in mm (default: ten times the gap it closes, at least 0.001)")),
    sketch,
  }),
  result: openObject({
    ...made,
    tied: array(object({ point: string("the end"), to: touched, gap: length("how far apart they were, in mm"), constraint: string("the constraint that holds it now"), removes: integer("the degrees of freedom it took"), moved: length("the farthest anything moved for it, in mm") }), {}, "the ties made"),
    left: array(
      object({
        point: string("the end"),
        to: touched,
        gap: length("how far apart they are, in mm"),
        why: oneOf(["asked", "conflict", "redundant", "moves"], "asked: `leave` names it; conflict: the constraints named leave no place for the tie; redundant: other constraints keep them together; moves: something would move more than `max_move`"),
        detail: optional(string("why, in words")),
        conflicting: optional(ids("the constraints in the way")),
        moved: optional(length("how far something would move, in mm")),
      }),
      {},
      "the contacts left as they are",
    ),
    open: ids("ends that touch nothing still, by point"),
    ...dofs,
  }),
  supported: ["an end tied to another end takes a Coincident, one on a curve is held on the curve", "each tie is judged on the sketch with the ties before it", "a tie whose curve is deleted later goes with it", "with nothing to tie, no step is made"],
  rejected: ["points that are no loose end", "a sketch whose constraints conflict already", "a contact of construction curves: name them with sketch.constraint.coincident"],
  check: (p) => {
    for (const key of ["within", "max_move"] as const) if (p[key] !== undefined && !(p[key] > 0)) return badParams("sketch.loose_ends.tie", `/${key}`, "a length above 0", p[key]);
    return null;
  },
});

export const sketchAutoConstrainFromDatum = defineCommand({
  id: "sketch.auto_constrain_from_datum",
  effects: "mutating",
  runs: "sketch",
  summary: "Constrains a sketch and places it from a named point, and answers for every constraint: what it took, what moved, and what could not go in.",
  params: object({
    datum: text(undefined, "the point everything is placed from, by id (`l1.start`, `p3`, `origin`)"),
    include: optional(array(oneOf(INCLUDES, "a kind of constraint"), { min: 1, max: INCLUDES.length }, "what may go in (default all), always in this order: coincident (points that lie together), direction (level and upright lines), tangent (smooth joints), sizes (the diameters of circles and radii of arcs), positions (each point's distances from the datum along x and y), lengths (of lines still free then)")),
    entities: optional(array(text(), { min: 1, max: 10_000 }, "the curves and points it is for, by id (default: all); others are left free")),
    tolerance: optional(length("how near points count as lying together, in mm (default 0.01)")),
    angle_tolerance: optional(angle("how far from level, upright or smooth counts as meant, in degrees (default 1)")),
    sketch,
  }),
  result: openObject({
    ...made,
    datum: string("the point, by id"),
    added: array(
      object({
        constraint: string("the constraint"),
        type: string("what it is, as sketch.inspect names it"),
        entities: ids("what it holds"),
        value: optional(number("a dimension's value, in mm")),
        off: length("how far the drawing was from it, in mm"),
        removes: integer("the degrees of freedom it took"),
        moved: length("the farthest anything moved for it, in mm"),
        mover: optional(string("what moved farthest")),
      }),
      {},
      "the constraints that went in, in the order they did",
    ),
    conflicts: array(object({ type: string("what it was to be"), entities: ids("what it was to hold"), off: length("how far the drawing is from it, in mm"), conflicting: ids("the constraints in the way"), reason: string("why, in words") }), {}, "what the drawing nearly has and the sketch cannot take"),
    redundant: integer("how many more the sketch keeps already, and so were left out"),
    ...dofs,
    stopped: oneOf(["determined", "exhausted", "limit"], `determined: nothing is free any more; exhausted: nothing more to add; limit: ${MAX_AUTO_TRIALS} were tried`),
    moved: length("the farthest anything is from where it was, in mm"),
    mover: optional(string("what that is")),
  }),
  supported: [
    "read edit.try with this call shows the whole answer first, with what it does to the features on the sketch, and changes nothing",
    "the sketch's origin, which is fixed, is a point like any other: placed from the datum, it places the datum",
    "a point level with or above the datum is held in line with it, and takes no dimension of 0",
    "a replay keeps the constraints it chose and does not choose again",
    "with nothing to add, no step is made",
  ],
  rejected: ["a sketch whose constraints conflict already", "ellipses' sizes, and the joints of splines and ellipses"],
  check: (p) => {
    for (const key of ["tolerance", "angle_tolerance"] as const) if (p[key] !== undefined && !(p[key] > 0 && p[key] < (key === "tolerance" ? 1e9 : 45))) return badParams("sketch.auto_constrain_from_datum", `/${key}`, key === "tolerance" ? "a length above 0" : "an angle above 0 and below 45 degrees", p[key]);
    return null;
  },
});

const pierced = union(
  [
    object({ sketch: text(undefined, "a sketch made before this one: its step id or name"), curve: text(undefined, "a curve of it, by id, planar or 3D"), path: optional(array(text(), { min: 1, max: 64 }, "where its component is placed more than once: the occurrence ids down to the placement meant (default: the first)")) }),
    object({ edge: edgeRef }),
  ],
  "{sketch, curve} or {edge: {step, role}}",
  "the curve that goes through this sketch's plane: {sketch, curve} of a sketch made earlier, or {edge: {step, role}}, a straight or round edge of a body",
);

export const sketchPierce = defineCommand({
  id: "sketch.constraint.pierce",
  effects: "mutating",
  runs: "sketch",
  summary: "Holds a point where a curve made earlier goes through the sketch's plane, on the crossing that is named, and follows the curve.",
  params: object({
    point: text(undefined, "the point, by id (`c1.center`, `l1.end`, `p3`)"),
    curve: pierced,
    crossing: optional(count(1, MAX_THROUGH, "which crossing, counted from 1 along the curve")),
    near: optional(point2("instead of `crossing`: the crossing nearest to this place in the sketch, in mm")),
    sketch,
  }),
  result: openObject({
    ...made,
    constraint: string("the constraint that holds the point"),
    link: string("the link that reads the curve (sketch.references lists it)"),
    point: string("the point"),
    crossing: integer("the crossing it is on, counted from 1 along the curve"),
    at: point2("where that is in the sketch, in mm"),
    crossings: array(object({ crossing: integer("its number along the curve"), at: point2("where, in mm"), way: oneOf(["up", "down", "touch"], "up: the curve goes to the side the plane's normal points to; down: to the other; touch: it only touches the plane") }), {}, "every crossing of the curve with the plane"),
  }),
  supported: [
    "with several crossings and neither `crossing` nor `near`, the call is refused and lists them",
    "the crossing stays the same one as the curve, its sketch or this sketch's plane moves, and when the curve runs the other way",
    "with more or fewer crossings than when it was chosen, it holds on only where the crossing has not moved; else the step fails and names those there are, and never takes another by itself",
    "crossings are worked out exactly for lines, arcs, circles, ellipses, splines and 3D curves",
    "sketch.freeze_link keeps the place, sketch.break_link lets the curve go; an amend of the step takes another curve or crossing and keeps the ids",
  ],
  rejected: ["a curve that lies in the sketch's plane", "a curve of this sketch or of a later one", "edges that are neither straight nor round: name the sketch curve they come from"],
  check: (p) => (p.crossing !== undefined && p.near !== undefined ? badParams("sketch.constraint.pierce", "/near", "`crossing` or `near`, not both", p.near) : null),
});

export const sketchSplineHandles = defineCommand({
  id: "sketch.spline.handles",
  effects: "mutating",
  runs: "sketch",
  summary: "Gives a fit spline a tangent handle at each fit point, without changing its curve, and sets the curve's direction and strength at the points named.",
  params: object({
    curve: text(undefined, "the fit spline, by id"),
    set: optional(array(object({
      point: text(undefined, "the fit point, by id (`s1.start`, `s1.p2`)"),
      direction: optional(angle("the way the curve goes there, in degrees counter-clockwise from the sketch's x (default: as it goes now)")),
      strength: optional(number("the length of its derivative per unit of chord: 1 is the pace of the chord, more holds the direction longer, less lets it go sooner (default: as now)")),
    }), { min: 1, max: 500 }, "the fit points to change; the curve keeps its tangent at the others")),
    remove: optional(flag("true: takes the handles away, and the curve is the natural one through its points again")),
    sketch,
  }),
  result: openObject({
    ...made,
    curve: string("the spline"),
    handles: array(object({ ...fitTangent, at: point2("where the handle is, in mm"), reached: optional(flag("of a point in `set`: false where constraints hold the handle elsewhere")) }), {}, "the curve at each fit point, with its handle; empty once removed"),
    natural: flag("whether the curve is still the one without handles"),
    moved: object({ mm: number("how far"), at: point2("where the curve is there now") }, "the largest move of the curve by this step, between places at the same share of each span, 24 to a span"),
  }),
  supported: [
    "adding handles leaves the curve as it is, to rounding; a call that only adds them where they are makes no step",
    "the handle at a fit point is a point, and a construction line joins the two: a constraint or an angle dimension on that line holds the direction, also by a parameter",
    "a handle goes along when its fit point moves; while nobody has set a direction, the curve stays the natural one through its points",
    "moving a handle (sketch.move_points, sketch.drag) changes the tangent as `set` does",
    "periodic splines, and a spline whose own step is amended to other points",
  ],
  rejected: ["a control point spline, a conic, a projected spline, and one from a formula, an offset or a pattern", "a handle that is fixed"],
  check: (p) => (p.remove === true && p.set ? badParams("sketch.spline.handles", "/remove", "`set` or `remove`, not both", p.remove) : p.set?.some((x) => x.direction === undefined && x.strength === undefined) ? badParams("sketch.spline.handles", "/set", "a `direction` or a `strength` for each point", p.set)
    : p.set?.some((x) => x.strength !== undefined && !(x.strength > 0 && x.strength <= MAX_STRENGTH)) ? badParams("sketch.spline.handles", "/set", `a \`strength\` above 0, at most ${MAX_STRENGTH}`, p.set) : null),
});

export const sketchGroupOpen = defineCommand({
  id: "sketch.group.open",
  effects: "mutating",
  runs: "sketch",
  expressions: true,
  summary: "Edits the curves of a group in place, in one step: everything outside the group is held where it is, and the group then keeps its new shape.",
  params: object({
    group: text(undefined, "the group, by id (`grp1`; sketch.inspect lists them)"),
    edits: array(object({
      command: oneOf(GROUP_EDITS, "a sketch edit that draws, changes or holds planar curves"),
      params: openObject({}, "what that command takes, without `sketch`; `$0.created.curves.0` stands for what an earlier edit of this list made, counted from 0"),
    }), { min: 1, max: MAX_GROUP_EDITS }, "the edits, in order, each solved before the next"),
    broken: optional(oneOf(["refuse", "drop"], "constraints the group holds that no longer hold, as the group was turned or scaled since. A Horizontal, a Vertical or an angle of one line becomes its direction to the group's axis by itself. refuse (default): the others stop the edit, by name; drop: they go")),
    sketch,
  }),
  result: openObject({
    ...made,
    group: string("the group, under the same id"),
    axis: string("its axis, where it was"),
    edits: array(object({ index: integer(), command: string(), created, constraint: optional(string("the constraint the edit was for")), dof: integer("the degrees of freedom left inside after it"), answer: optional(openObject({}, "what the command says beside, as `moved` of sketch.move_points")) }), {}, "what each edit made"),
    curves: ids("the group's curves now"),
    added: ids("those drawn by this step"),
    removed: ids("its curves that went"),
    held: ids("the constraints it holds now: kept, not solved while it is closed"),
    converted: array(object({ id: string(), was: string("what it held"), now: string("what it holds, to the axis") }), {}, "directions in the sketch now held to the group's axis"),
    dropped: array(object({ id: string(), kind: string() }), {}, "constraints the sketch had that are gone: broken ones, and those of what an edit cut or deleted"),
    free: integer("the degrees of freedom left inside with all else held; 0: its shape is fully determined"),
    moved: object({ mm: number("how far"), entity: optional(string("the point, or the circle whose radius changed")) }, "the largest change of the group's old curves"),
  }),
  supported: [
    "the group's place, its axis, and every curve, point and constraint outside stay as they are; constraints from outside to the group go on holding",
    "a dimension in `edits` may follow a parameter: its change rebuilds the group's shape",
    "curves and points drawn join the group",
    "a constraint to something outside, which then ties the group",
  ],
  rejected: [
    "an edit that would move, change or remove what is outside, or lose a constraint that ties the group to it (sketch.delete with that constraint's id takes it on purpose)",
    "an edit that does not solve: nothing of the call is kept",
    "offsets, projected geometry, 3D curves, and groups within groups",
    "sketch.construction without `value` and sketch.toggle_driven without `driven`",
  ],
});

export const sketchFitCurvesToSection = defineCommand({
  id: "sketch.fit_curves_to_section",
  effects: "mutating",
  runs: "sketch",
  summary: "Draws the outline of a body where the sketch's plane cuts it, as few curves as keep within a tolerance, free to edit and not linked, and says how far off each contour is.",
  params: object({
    body: object({ step: text(undefined, "a step that built or changed the body"), path: optional(array(text(), { min: 1, max: 64 }, "where its component is placed more than once: the occurrence ids down to the placement meant (default: the first)")) }, "the body: a solid, a surface or a mesh, as it is before this sketch"),
    tolerance: optional(length(`the most the curves may be off, ${FIT_TOLERANCE.min} to ${FIT_TOLERANCE.max} mm (default ${FIT_TOLERANCE.default})`)),
    curves: optional(oneOf(FIT_CURVES, "what a part that is no line, arc or circle becomes. auto (default): an ellipse or a spline for a solid, an ellipse or lines and arcs for a mesh; arcs: lines, arcs and circles only; splines: an ellipse or a spline, for a mesh one for each run between corners")),
    near: optional(array(point2("a place in the sketch, in mm"), { min: 1, max: 100 }, "only the contours nearest to these places (default: all)")),
    construction: optional(flag("true: construction curves (default false)")),
    sketch,
  }),
  result: openObject({
    ...made,
    body: object({ name: string("the body, as it is called there"), kind: oneOf(["solid", "mesh"], "solid: cut exactly, a surface too; mesh: cut facet by facet") }),
    contours: array(object({
      curves: ids("its curves, end to end"),
      closed: flag("whether it closes, as a profile needs"),
      length_mm: number("how long the section is there"),
      exact: flag("true: the curves are the section's own lines, arcs and circles"),
      deviation_mm: number("the farthest the section and the curves are apart, measured both ways at places along them to 1/64 of the tolerance; for a mesh, the farthest a cut edge of it is from the curves"),
      at: point2("where that is"),
      facets_mm: optional(number("of a mesh: the farthest the curves and its flat facets are apart, both ways. A round is between the facets and the curve, so this may be more than the tolerance")),
    }), {}, "the outlines, the longest first"),
    deviation_mm: number("the largest deviation of all"),
    left_out: object({ small: integer("contours shorter than twice the tolerance"), drawn_already: integer("contours the sketch has curves for already") }),
  }),
  supported: [
    "the curves meet in shared points and take constraints and dimensions like drawn ones (sketch.auto_constrain adds those that hold)",
    "they stay as they are when the body changes; sketch.section_deviation says how far off they are then, and an amend of this step fits them again",
    "as few curves as the tolerance allows, and of those the nearest: a smaller tolerance gives more curves",
    "bodies of other components, where their placement puts them",
  ],
  rejected: [
    "a plane that misses the body, and a tolerance that loses every contour",
    "more than 2000 curves, or one contour of more than 900 arcs",
    "a guess at the smooth shape behind a mesh: the curves keep to the places where its edges are cut, and a round of fewer than 15 facets stays straight lines",
  ],
  check: (p) => (p.tolerance !== undefined && !(p.tolerance >= FIT_TOLERANCE.min && p.tolerance <= FIT_TOLERANCE.max) ? badParams("sketch.fit_curves_to_section", "/tolerance", `a length from ${FIT_TOLERANCE.min} to ${FIT_TOLERANCE.max} mm`, p.tolerance) : null),
});

const REPLACE_MATCHES = ["place", "id", "none"] as const satisfies readonly ReplaceMatch[];
/** What becomes of a replacement that leaves a later feature without what it names, or with something else. */
export const REPLACE_BREAKING = ["refuse", "keep"] as const;

export const sketchReplace = defineCommand({
  id: "sketch.replace",
  effects: "mutating",
  runs: "sketch",
  expressions: true,
  summary: "Gives a sketch a copy of another sketch's contents. The new curves take over the ids of those they stand for, and every later feature that names one is compared before and after.",
  params: object({
    from: sketchRef("the sketch to copy, by step id or name, as it is now; it stays as it is and is not followed"),
    map: optional(array(object({ id: text(undefined, "a curve, point or constraint of the sketch to replace"), from: text(undefined, "the one of `from` that takes its id") }), { min: 1, max: 2000 }, "which stands for which. A curve's ends and centre go with it")),
    match: optional(oneOf(REPLACE_MATCHES, "how the rest finds what it stands for. place (default): a curve or point drawn at the same place, and a curve between two points that stand for an old one's ends; id: one of the same id; none: only what `map` says")),
    values: optional(array(object({ dimension: text(undefined, "a driving dimension of `from`, by its id there"), length: optional(length("for a length")), angle: optional(angle("for an angle")) }), { min: 1, max: 2000 }, "values for the copied dimensions, other than those they have in `from`")),
    breaking: optional(oneOf(REPLACE_BREAKING, "a later feature that would fail, lose what it names or get something else for it. refuse (default): it stops the call, which says what to map; keep: the change lands, and the answer lists them")),
    sketch,
  }),
  result: openObject({
    ...made,
    from: object({ sketch: string("the sketch copied, by step id"), name: string() }),
    ids: openObject({}, "each curve and point of `from` and the id it has here"),
    kept: array(object({ id: string("an id this sketch had"), from: string("what of `from` it is now"), moved_mm: number("how far it went, a curve by the mean of its points"), was: optional(string("the kind of curve it was")), is: optional(string("and is, where that differs")) }), {}, "the curves and points whose ids go on"),
    removed: ids("the curves, points and dimensions whose ids are gone"),
    dimensions: array(object({ dimension: string("its id here"), from: string("and there"), value: number(), unit: oneOf(["mm", "deg"]), driven: flag() }), {}, "the dimensions copied, after the solve"),
    unlinked: array(object({ curves: ids("its curves here"), points: ids("its points here"), construction: flag("true: an outline to draw against, which bounds no profile") }), {}, "geometry that followed the design in `from` and does not here"),
    references: openObject({}, "what later features name: {checked, same, changed: [{step, feature, reference, change: moved, rebound or lost, was, is, moved_mm, instead, regions}], unchecked: [{step, feature, names, why}]}, the last for features that were suppressed or failing already"),
    impact: openObject({}, "what the change does to the design, as edit.try says it; of a sketch still being edited, once it is finished"),
  }),
  supported: [
    "constraints, dimensions, patterns, offsets, groups and construction geometry come along, and a dimension that follows an expression goes on following it",
    "a line drawn the other way round is turned, so that its start stays its start",
    "a finished sketch without opening it, by name",
    "an amend copies `from` again as it is then, and gives what was there before the same ids; `values` and `map` stay unless the amend names them",
  ],
  rejected: [
    "a sketch with 3D curves, and an empty one",
    "a sketch of another file: component.paste_from_design brings it in first",
    "a source that does not solve with the values given",
  ],
  check: (p) => {
    for (const [i, v] of (p.values ?? []).entries()) if ((v.length === undefined) === (v.angle === undefined)) return badParams("sketch.replace", `/values/${i}`, "{dimension, length} or {dimension, angle}", v);
    return null;
  },
});

/** The edits above: what cadops.ts types as checked by these definitions. */
export type SketchAgentEdit = "sketch.replace" | "sketch.fit_curves_to_section" | "sketch.group.open" | "sketch.spline.handles" | "sketch.constraint.pierce" | "sketch.toggle_diameter" | "sketch.loose_ends.tie" | "sketch.auto_constrain_from_datum";
