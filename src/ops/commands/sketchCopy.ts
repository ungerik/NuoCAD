// sketch.copy and sketch.paste (ops/agent/sketchCopy.ts): curves of a sketch handed out as data and drawn again, moved or
// not, in this or another sketch or design. Ported from solidcraft at ca999a7d371d45aae4e5380d6d927442a1d949fd (MIT OR
// Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md): crates/engine/src/cmd/sketch_clipboard.rs.

import { badParams } from "../errors.js";
import { defineCommand } from "../registry.js";
import { anyObject, array, flag, number, object, oneOf, openObject, optional, point2, record, sketchRef, string, text, union } from "../schema.js";
import { DIMENSION_ROLES } from "../../sketch/annotation.js";
import { MAX_GROUP_NAME } from "../../sketch/groups.js";
import { insertGeometryError } from "../../sketch/insertGeometry.js";
import { MAX_ENTITIES } from "../../sketch/model.js";
import { copied } from "../agent/sketchCopy.js";
import { ids, made } from "./sketchParts.js";

const many = { max: MAX_ENTITIES };
const entity = text(undefined, "a curve or a point, by id (`l1`, `p3`, `l1.end`)");
const entities = array(entity, { min: 1, max: MAX_ENTITIES }, "the curves and lone points; a curve brings its points");

const fragment = object({
  sketch: optional(text(undefined, "the sketch it came from, by step id")),
  points: array(anyObject("{id, at: [x, y]}"), many),
  curves: array(anyObject("as sketch.insert_geometry takes them"), many, "the curves, on the points by id"),
  constraints: array(anyObject("as sketch.insert_geometry takes them"), many, "what holds them among themselves"),
  dimensions: array(object({
    entities: array(text(), { min: 1, max: 2 }),
    type: text(undefined, "as sketch.dimension takes it"),
    value: union([number(), text(4096)], "a number or an expression", "what sets it: the expression as it was written, or a number in mm or degrees"),
    is: number("what it comes to, in mm or degrees"),
    driven: optional(flag("it only measures")),
    reading: optional(oneOf(["direct", "supplement"])),
    far: optional(array(text(), { min: 1, max: 2 })),
    text_at: optional(point2()),
    annotation: optional(object({ tolerance: optional(anyObject("as sketch.dimension_tolerance takes it")), role: optional(oneOf(DIMENSION_ROLES)), count: optional(number()) })),
  }), many),
  groups: optional(array(object({ curves: array(text(), { min: 1, max: MAX_ENTITIES }), name: optional(text(MAX_GROUP_NAME)), scale: optional(oneOf(["fixed", "free"])) }), many, "the groups copied whole")),
  equal_outside: optional(array(object({ curve: text(), outside: text() }), many, "curves equal to one that was not copied: they are again in the sketch they came from")),
}, "curves with what holds them, as data: change it as you like, and hand it to sketch.paste here or in another design");

const left = array(object({ id: string("the constraint"), type: string(), why: string() }), {}, "constraints on the copied curves that do not come along");

export const sketchCopy = defineCommand({
  id: "sketch.copy",
  effects: "read-only",
  summary: "Curves and points of a sketch as data, with the constraints, dimensions and expressions among them, for sketch.paste.",
  params: object({ entities, sketch: optional(sketchRef()) }),
  result: object({ fragment, center: point2("the middle of the box around them, which sketch.paste puts `at`"), size: point2("the box's width and height, in mm"), left_behind: left }),
  supported: ["the design and its state stay as they are: there is no clipboard", "projected curves, offsets and pattern copies come as plain curves", "sketch.paste takes `entities` by itself where the fragment need not be seen or changed"],
  rejected: ["3D curves: sketch.move with `copy` copies those", "the origin and the axes, which every sketch has"],
  read: (p, doc) => copied("sketch.copy", doc.state, doc.stored(), p.sketch!, p.entities) as never,
});

export const sketchPaste = defineCommand({
  id: "sketch.paste",
  effects: "mutating",
  runs: "others",
  summary: "Draws curves of a sketch again in this or another one, or a fragment from sketch.copy, with their constraints, dimensions and expressions; cuts the originals if asked.",
  params: object({
    entities: optional(entities),
    from: optional(text(undefined, "the sketch `entities` are in, by step id or name (default: the one they go to)")),
    cut: optional(flag("true: the originals go (default false)")),
    fragment: optional(fragment),
    at: optional(point2("where the middle of the copied curves goes, [x, y] in mm")),
    translate: optional(point2("or how far they move, [x, y] in mm (default: the same place, in another sketch)")),
    values: optional(oneOf(["expressions", "numbers"], "expressions (default): dimensions follow the parameters the originals follow; numbers: each keeps what it comes to now, as for a design without those parameters")),
    sketch: optional(sketchRef("the sketch they go to, by step id or name, open or finished (default: the one being edited)")),
  }),
  result: openObject({
    ...made,
    sketch: string("the sketch they went to"),
    ids: record(string(), 2 * MAX_ENTITIES, "each copied point and curve: the id of its copy"),
    translate: point2("how far the copies stand from the originals"),
    dimensions: array(object({ id: string(), value: union([number(), string()], "a number or an expression"), driven: flag() }), {}, "the copied dimensions"),
    groups: ids("the copied groups"),
    left_behind: left,
    cut: flag(),
  }),
  supported: ["one undo, for a cut too; nothing stays where a part of it is refused", "constraints and dimensions wholly among the curves; a curve equal to one that was not copied is so again in the same sketch", "a group copied whole, as a group of its own", "each dimension a step of its own, which timeline.edit changes"],
  rejected: ["fixes and constraints to the origin or other curves: `left_behind` lists them", "an expression over a parameter this design does not have: `values: \"numbers\"`, or parameters.add it first"],
  check: (p) => {
    const bad = (at: string, expected: string, got: unknown) => badParams("sketch.paste", at, expected, got);
    if ((p.entities === undefined) === (p.fragment === undefined)) return bad("/entities", "exactly one of `entities` and `fragment`", p.entities);
    if (p.fragment && p.from !== undefined) return bad("/from", "only with `entities`", p.from);
    if (p.fragment && p.cut) return bad("/cut", "only with `entities`", p.cut);
    if (p.at && p.translate) return bad("/translate", "absent with `at`", p.translate);
    if (!p.fragment) return null;
    const wrong = insertGeometryError({ points: p.fragment.points, curves: p.fragment.curves, constraints: p.fragment.constraints });
    if (wrong) return bad(`/fragment${wrong[0]}`, wrong[1], wrong[2]);
    for (const list of ["points", "curves"] as const) {
      const i = p.fragment[list].findIndex((x) => typeof x["id"] !== "string");
      if (i >= 0) return bad(`/fragment/${list}/${i}/id`, "its id, which the rest of the fragment names it by", undefined);
    }
    return null;
  },
});
