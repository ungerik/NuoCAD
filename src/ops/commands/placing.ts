// The commands on placed components that land entries of more than one kind, or one on a placement: what each takes and
// answers; cadops.ts runs them. Ported from solidcraft at ca999a7d371d45aae4e5380d6d927442a1d949fd (MIT OR Apache-2.0,
// taken under MIT; see NOTICE and ATTRIBUTION.md): crates/engine/src/cmd/component_reparent_items.rs
// (browser.reparent), component.rs (copy_bodies), component_align.rs (occurrence.align) and bom.rs (occurrence.bom_type).
//
// Upstream's aligned sides are points near a corner, an edge or a face; here, as in solid.align, a side names the corner,
// edge, face, plane or sketch itself. A design has no moves waiting to be captured, so occurrence.align always places for
// good; a joint (joints.ts) is what keeps two parts together.

import { MAX_PLACEMENT_DEPTH } from "../../geom/placement.js";
import { MAX_ID_CHARS } from "../../log/document.js";
import { alignHowError, SIDE_WORDS } from "../align.js";
import { PLANE_WORDS, sideError } from "../bodySteps.js";
import { MAX_MOVE_ITEMS } from "../components.js";
import { BOM_TYPES } from "../metadata.js";
import { badParams } from "../errors.js";
import { defineCommand } from "../registry.js";
import { angle, anyObject, array, bodyRef, count, flag, integer, literal, nullable, number, object, oneOf, openObject, optional, point3, real, string, text, tuple, union, type Schema } from "../schema.js";

/** The most placements one occurrence.align moves (upstream MAX_ALIGNED). */
export const MAX_ALIGNED = 64;
export const SAME_AS_COMPONENT = "same_as_component";

const path = (what: string) => array(text(200), { min: 1, max: MAX_PLACEMENT_DEPTH }, `${what}: occurrence ids from the design down`);
const occurrence = (what: string) => text(200, `${what}, by id or name (\`Bracket:2\`)`);
const component = text(MAX_ID_CHARS, "the component, by id or name; `root` is the design itself");
const revision = integer("the design's revision after the change");

export const browserReparent = defineCommand({
  id: "browser.reparent",
  effects: "mutating",
  runs: "others",
  summary: "Moves placements, features and bodies into a component in one change, each where it is in the world.",
  params: object({
    occurrences: optional(array(union([text(200), path("the exact placement")], "an occurrence's id or name, or its path", "a placement to move: its id, its name (`Bracket:2`), or its path of occurrence ids where its parent stands in several places"), { max: MAX_MOVE_ITEMS }, "the placements to move; each takes along what it holds")),
    features: optional(array(text(MAX_ID_CHARS, "a feature, by step id or name"), { max: MAX_MOVE_ITEMS }, "the features to move; each takes along the bodies it made")),
    bodies: optional(array(bodyRef(), { max: MAX_MOVE_ITEMS }, "the bodies to move, by name; the features that made them stay where they are")),
    component: optional(component),
    component_path: optional(path("the placement of that component they go into, where it has several")),
  }),
  result: openObject({
    revision,
    component: string("the component they went to"),
    occurrences: array(string(), {}, "the placements that moved, by id"),
    features: array(string(), {}, "the features that moved, by step id"),
    bodies: array(string(), {}, "the bodies that moved on their own, by name"),
  }),
  supported: ["all or nothing, and one undo", "placements first, then features, then bodies: what an earlier one took along is left out of the later ones, and so is what is there already"],
  rejected: ["a call that names nothing, or only what is there already", "features of a component that stands elsewhere than the one they go to (component.move_features): move their bodies instead", "a feature without the ones that work on its bodies"],
  check: (p) => (p.occurrences?.length || p.features?.length || p.bodies?.length ? null : badParams("browser.reparent", "/", "something to move: give `occurrences`, `features` or `bodies`", p)),
});

export const componentCopyBodies = defineCommand({
  id: "component.copy_bodies",
  effects: "mutating",
  runs: "others",
  summary: "Copies bodies into a component; each copy stands where its body does in the world and follows it.",
  params: object({
    bodies: array(text(MAX_ID_CHARS * 2, "a body by name; one in a further placement as the reads name it, `Cube (Part:2)`"), { min: 1, max: MAX_MOVE_ITEMS }, "the bodies to copy"),
    component: optional(component),
    component_path: optional(path("the placement of that component to place the copies by, where it has several")),
  }),
  result: openObject({
    revision,
    bodies: array(string(), {}, "the copies, by name, in the order of the bodies"),
    component: string("the component they are in"),
    features: array(string(), {}, "the step that made each copy"),
  }),
  supported: ["a copy is named after its body, with the next free number: `Cube (2)`", "one undo, all or nothing", "material and looks go along", "a component placed several times shows the copies in every placement"],
  rejected: ["the same body of the same placement twice", "a virtual component"],
});

const axisWords = ["a move along the from frame's x", "a move along its y", "a move along its z", "a turn about its x", "a turn about its y", "a turn about its z"];
const direction = (what: string) => tuple([real("x"), real("y"), real("z")], what);
const frameX = optional(direction("the frame's x direction in the world, for match_axes"));
const at = optional(path("the placement it is seen in; default its component's first"));
const onBody = optional(text(MAX_ID_CHARS * 2, "the body it is on, as the reads name it (`Cube (Part:2)`); default, of the placed bodies that have it, the first that moves for `from` and the first that stays for `to`"));
const named = (what: string) => union([
  object({ step: text(MAX_ID_CHARS, "the step that names it"), role: text(MAX_ID_CHARS * 8, `the ${what}'s role there`) }),
  object({ body: text(MAX_ID_CHARS * 2, "the body, as the reads name it"), index: count(0, 1_000_000, `the ${what}'s number on it`) }),
], "{step, role} or {body, index}", `a ${what}, as model.${what}s names it`);
const side = (what: string) => union([
  point3("a point in the world, mm"),
  literal("origin"),
  object({ vertex: object({ step: text(MAX_ID_CHARS, "the step that names it"), role: text(MAX_ID_CHARS * 8, "the corner's role there") }), on: onBody }, "a corner"),
  object({ edge: named("edge"), on: onBody, x: frameX }, "the middle of a straight edge, which faces no way; or the centre of a round one, which faces along its axis out of its body"),
  object({ face: named("face"), on: onBody, middle: optional(flag("the middle of the face as a point; default false: its whole plane")), x: frameX }, "a flat face, facing out of its body; with `coaxial` a cylinder's or a cone's, for its axis"),
  object({ plane: union([text(MAX_ID_CHARS, "XY, XZ, YZ, or a construction plane by its step id or name"), anyObject("{origin, normal} or {origin, x_dir, y_dir}, in the world")], PLANE_WORDS), path: at, x: frameX }, "a plane, facing along its normal; XY, XZ and YZ are the design's, or with `path` that placement's"),
  object({ sketch: text(MAX_ID_CHARS, "a sketch, its step id or its name"), point: optional(text(MAX_ID_CHARS, "a point of it")), curve: optional(text(MAX_ID_CHARS, "a circle, an arc or an ellipse of it, for its centre")), path: at, x: frameX }, "a place in a sketch, by `point` or by `curve`, facing along the sketch's normal"),
  object({ frame: object({ origin: optional(point3("its origin; default [0, 0, 0]")), z: direction("the way it faces"), x: optional(direction("its x direction")) }), path: optional(path("the placement whose own coordinates the numbers are in; default the world's")) }, "a frame by its numbers"),
], SIDE_WORDS, what);

export const occurrenceAlign = defineCommand({
  id: "occurrence.align",
  effects: "mutating",
  runs: "others",
  summary: "Moves placed components so that a face, edge, corner or frame of one meets one of what stays; the components themselves do not change.",
  params: object({
    occurrence: optional(occurrence("the placement to move")),
    path: optional(path("the placement to move")),
    occurrences: optional(array(occurrence("a placement to move"), { min: 1, max: MAX_ALIGNED }, "several placements, moved as one")),
    paths: optional(array(path("a placement to move"), { min: 1, max: MAX_ALIGNED }, "several placements by their paths, moved as one")),
    from: side("the side that moves, in the world"),
    to: side("the side it goes to, in the world, on what stays"),
    flip: optional(flag("true: two sides that face a way point the same way instead of meeting; where one faces none, the part turns over. Default false")),
    angle: optional(angle("a further turn about the way the target faces, degrees")),
    coaxial: optional(flag("true: two round sides share their axis; the part turns the least way and keeps its place along it. Default false")),
    axes: optional(tuple([flag("along x"), flag("along y"), flag("along z")], "of two bare points: the directions of the world it moves in; default all three")),
    match_axes: optional(tuple(axisWords.map((w) => flag(w)) as unknown as [Schema<boolean>, Schema<boolean>, Schema<boolean>, Schema<boolean>, Schema<boolean>, Schema<boolean>], "match whole frames, x directions too, by these moves and turns alone: [tx, ty, tz, rx, ry, rz] along and about the from frame's own directions")),
    move_grounded: optional(flag("true: move a grounded placement too; default false")),
    keep_joints: optional(flag("false: move it also where that opens joints that hold, which joint.solve closes again; default true, which refuses such a move")),
  }),
  result: openObject({
    revision,
    occurrences: array(string(), {}, "the placements moved, by id"),
    paths: array(array(string()), {}, "where each stands: occurrence ids from the design down"),
    world_transform: array(number(), { min: 12, max: 12 }, "the motion in the world, a row-major 3×4"),
    pending: literal(false),
    shared: optional(array(array(string()), {}, "the placements inside a component placed more than once: each moved in every placement of it")),
  }),
  supported: ["the sides and rules of solid.align, in world coordinates", "it moves once and keeps no tie: align again after a change", "a placement inside another that moves goes along with it", "a motion of nothing changes nothing"],
  rejected: ["a grounded placement without move_grounded", "a mirrored placement, which follows its source", "a target on what moves", "two placements of one shared child", "a motion that would open a joint that holds, without keep_joints: false", "capture: false and joint origins: NuoCAD has no moves that wait, and joints stand on what the sides name"],
  check: (p) => {
    const given = [p.paths !== undefined, p.occurrences !== undefined, p.occurrence !== undefined || p.path !== undefined].filter(Boolean).length;
    if (given !== 1) return badParams("occurrence.align", "/", "what to move, one way: `occurrence` (with `path` where its parent stands in several places), `path`, `occurrences` or `paths`", p);
    const wrong = alignHowError(p as Record<string, unknown>);
    if (wrong) return badParams("occurrence.align", ...wrong);
    for (const k of ["from", "to"] as const) {
      const s = p[k], zero = sideError(s);
      if (zero) return badParams("occurrence.align", `/${k}${zero}`, "a direction that is not zero", s);
      if (typeof s === "object" && "sketch" in s && (s.point === undefined) === (s.curve === undefined)) return badParams("occurrence.align", `/${k}`, "one of `point` and `curve` of the sketch", s);
    }
    return null;
  },
});

export const occurrenceBomType = defineCommand({
  id: "occurrence.bom_type",
  effects: "mutating",
  runs: "others",
  summary: "Says how one placement of a component counts in bills of materials, in place of its component's type.",
  params: object({
    occurrence: occurrence("the placement"),
    path: optional(path("the exact placement, which is checked")),
    bom_type: nullable(oneOf([...BOM_TYPES, SAME_AS_COMPONENT], "normal, phantom (its contents count in its place), reference (it counts nowhere, its mass neither), purchased, inseparable, or same_as_component"), "null: as its component again"),
  }),
  result: openObject({
    revision,
    occurrence: string("the placement's id"),
    bom_type: string("its own type, or same_as_component"),
    effective: string("the type it counts as"),
  }),
  supported: ["a placement inside a subassembly counts so wherever the subassembly is placed", "assembly.bom, component.properties and occurrence.properties read it", "the same type again changes nothing"],
  rejected: [],
});
