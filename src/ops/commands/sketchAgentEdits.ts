// The sketch edits made for agents: each names what it works on, tries with the solver what it may leave out, and answers for
// what it did and what it did not. sketchops.ts applies them to the sketch, as it does the edits of sketchEdits.ts.
//
// They stand for commands of solidcraft's app at ca999a7d371d45aae4e5380d6d927442a1d949fd (MIT OR Apache-2.0, taken under
// MIT; see NOTICE and ATTRIBUTION.md) that act on a selection or a mode: crates/engine/src/cmd/sketch_constraints.rs
// (toggle_diameter, auto_constrain_datum) and sketch_ends.rs (loose_ends_tie).

import { badParams } from "../errors.js";
import { defineCommand } from "../registry.js";
import { angle, array, flag, integer, length, number, object, oneOf, openObject, optional, sketchRef, string, text, union } from "../schema.js";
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

/** The edits above: what cadops.ts types as checked by these definitions. */
export type SketchAgentEdit = "sketch.toggle_diameter" | "sketch.loose_ends.tie" | "sketch.auto_constrain_from_datum";
