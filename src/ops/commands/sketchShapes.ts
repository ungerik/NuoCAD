// More commands that draw on a sketch or change what kind of line one is, beside sketchEdits.ts, whose notes hold here
// too. Ported from solidcraft at ca999a7d371d45aae4e5380d6d927442a1d949fd (MIT OR Apache-2.0, taken under MIT; see
// NOTICE and ATTRIBUTION.md): crates/engine/src/cmd/sketch_create.rs (centerline, infinite_line, two_tangent_circle,
// three_tangent_circle, arc_slot), sketch.rs (rect_edge_center) and sketch_modify.rs (break_offset). Upstream has a
// command for each variant; here a variant is a parameter.

import { badParams } from "../errors.js";
import { defineCommand } from "../registry.js";
import { angle, array, coordinate, count, describe, flag, integer, length, number, object, oneOf, openObject, optional, point2, string, text, tuple, wordsExpression } from "../schema.js";
import { DEFAULT_TEXT_HEIGHT, LINE_SPACING, TEXT_ALIGNS, TEXT_VERTICAL_ALIGNS } from "../../sketch/text.js";
import { ids, made, place, sketch } from "./sketchParts.js";

const construction = optional(flag("true: construction curves (default false)"));

export const LINE_TYPES = ["normal", "construction", "centerline", "infinite"] as const;
export type LineTypeName = (typeof LINE_TYPES)[number];

export const sketchLineType = defineCommand({
  id: "sketch.line_type",
  effects: "mutating",
  runs: "sketch",
  summary: "Makes sketch lines normal, construction, centerlines, or infinite: running on past both ends across the drawing.",
  params: object({
    curves: array(text(), { min: 1, max: 1000 }, "the lines, by id"),
    type: oneOf(LINE_TYPES, "normal: drawn, and part of profiles; construction; centerline: construction drawn as an axis; infinite: construction that runs on without end through the line's two points, which cuts and stops other curves anywhere along it"),
    sketch,
  }),
  result: openObject({ ...made, switched: ids("the lines that were of another type before") }),
  supported: ["a line has one type at a time, and sketch.inspect lists it as `line_type`", "constraints, dimensions and the line's two points stay as they are"],
  rejected: ["arcs, circles and splines: sketch.construction makes them construction geometry", "trimming, breaking, extending, merging, offsetting or dividing an infinite line, which has no ends"],
});

export const sketchCircleTangent = defineCommand({
  id: "sketch.circle.tangent",
  effects: "mutating",
  runs: "sketch",
  summary: "Draws a circle that touches two curves with a given radius, or touches three curves.",
  params: object({
    curves: array(text(), { min: 2, max: 3 }, "the lines, circles and arcs it touches, by id: two with `radius` or `diameter`, or three"),
    radius: optional(length("with two curves: its radius in mm, kept as a dimension")),
    diameter: optional(length("instead of `radius`")),
    near: optional(point2("where several circles fit: the one that passes nearest this place or is centred nearest it, [x, y]")),
    solution: optional(count(0, 15, "where several circles fit: which one of `solutions`, the first is 0")),
    construction,
    sketch,
  }),
  result: openObject({
    ...made,
    curve: string("the circle"),
    solution: integer("which of the circles that fit it is, from 0"),
    solutions: array(object({ center: point2(), radius: number("in mm"), on_curves: flag("whether it touches every curve where that is drawn; false: where a line or an arc would run on") }), {}, "every circle that fits, those that touch the curves as drawn first"),
  }),
  supported: ["it is held tangent to each curve, so it follows when they change", "`read edit.try` with this call lists the circles that fit without drawing one"],
  rejected: ["several circles that fit with neither `near` nor `solution`: the refusal lists them", "splines and ellipses", "curves no circle touches, such as three parallel lines"],
  check: (p) => {
    const bad = (key: "curves" | "radius" | "diameter" | "near", expected: string) => badParams("sketch.circle.tangent", `/${key}`, expected, p[key]);
    if (new Set(p.curves).size !== p.curves.length) return bad("curves", "different curves");
    if (p.radius !== undefined && p.diameter !== undefined) return bad("diameter", "either `radius` or `diameter`");
    const size = p.radius ?? p.diameter;
    if (p.curves.length === 3 && size !== undefined) return bad(p.radius !== undefined ? "radius" : "diameter", "absent with three curves, which decide the size");
    if (p.curves.length === 2 && !(size !== undefined && size > 0)) return bad(p.diameter !== undefined ? "diameter" : "radius", "a length above 0: two curves leave the size open");
    return p.near !== undefined && p.solution !== undefined ? bad("near", "either `near` or `solution`") : null;
  },
});

export const sketchSlotArc = defineCommand({
  id: "sketch.slot.arc",
  effects: "mutating",
  runs: "sketch",
  summary: "Draws a curved slot along an arc: about a centre from a start through an angle or to an end, or through three points.",
  params: object({
    center: optional(point2("the centre of the slot's arc, [x, y]; left out with `through`")),
    start: point2("where the slot's arc starts: the centre of its first round end, [x, y]"),
    end: optional(point2("where it ends; with `center` only its direction counts, and the slot runs counter-clockwise to it")),
    sweep: optional(angle("with `center`, instead of `end`: how far it runs, counter-clockwise, in degrees")),
    through: optional(point2("instead of `center`: a place between `start` and `end` the arc runs through")),
    width: length("how wide the slot is, in mm, kept as a dimension"),
    construction,
    sketch,
  }),
  result: openObject({ ...made, curves: ids("its outline: outer side, round end, inner side, round start"), centre_arc: string("the construction arc along its middle"), middle: string("the point at the middle of that arc"), width: string("the width's dimension: the diameter of a round end") }),
  supported: ["the radius, the angle and the places of the arc stay free to dimension", "sketch.slot.center_to_center, .overall and .center_point draw straight slots"],
  rejected: ["a width of the arc's diameter or more", "a sweep of nothing or of a whole turn", "three points on one line"],
  check: (p) => {
    const bad = (key: "center" | "end" | "sweep" | "through" | "width", expected: string) => badParams("sketch.slot.arc", `/${key}`, expected, p[key]);
    if (!(p.width > 0)) return bad("width", "a length above 0");
    if ((p.center === undefined) === (p.through === undefined)) return bad("center", "either `center` or `through`");
    if (p.through !== undefined) return p.sweep !== undefined ? bad("sweep", "absent with `through`") : p.end === undefined ? bad("end", "where the arc ends") : null;
    if ((p.end === undefined) === (p.sweep === undefined)) return bad("sweep", "either `end` or `sweep`");
    return p.sweep !== undefined && !(p.sweep > 0 && p.sweep < 360) ? bad("sweep", "degrees above 0 and below 360") : null;
  },
});

export const sketchRectangleEdgeCenter = defineCommand({
  id: "sketch.rectangle.edge_center",
  effects: "mutating",
  runs: "sketch",
  summary: "Draws a rectangle from the middle of one side to a corner of the opposite side.",
  params: object({
    anchor: describe(place, "the middle of the first side: [x, y] in mm, a point of the sketch by id, or `mid:<line>`"),
    corner: point2("a corner of the opposite side, [x, y]"),
    line: optional(text(undefined, "a line, by id: the first side runs along it (default: the line `anchor` is the middle of, or else the sketch's x axis)")),
    direction: optional(point2("instead of `line`: the way the first side runs, [x, y]")),
    construction,
    sketch,
  }),
  result: openObject({
    ...made,
    sides: object({ anchor: string("the side the anchor is the middle of"), side_a: string("from its end to the far side"), far: string("the far side"), side_b: string("from the far side back to its start") }),
    corners: object({ anchor_start: string("where the first side starts"), anchor_end: string("where it ends"), far_end: string("the far corner beside that end"), far_start: string("the far corner beside the start") }),
  }),
  supported: ["the anchor stays at the middle of its side", "a rectangle along the sketch's axes is held by horizontal and vertical, any other by square corners"],
  rejected: ["a corner on the first side's line, or straight across from the anchor"],
  check: (p) => (p.line !== undefined && p.direction !== undefined ? badParams("sketch.rectangle.edge_center", "/direction", "either `line` or `direction`", p.direction) : p.direction && Math.hypot(...p.direction) < 1e-9 ? badParams("sketch.rectangle.edge_center", "/direction", "a direction that is not 0, 0", p.direction) : null),
});

export const sketchOffsetBreak = defineCommand({
  id: "sketch.offset.break",
  effects: "mutating",
  runs: "sketch",
  summary: "Lets an offset go: its curves stay where they are, no longer follow the curves they came from, and can be edited.",
  params: object({ curve: text(undefined, "a curve the offset made, by id: the whole offset it belongs to is let go"), sketch }),
  result: openObject({ ...made, curves: ids("the offset's curves, ordinary ones now") }),
  supported: ["the offset's distance goes with it", "curves keep their ids, so features on them stay", "sketch.trim of an offset's curve lets it go too, and there keeps it at its distance by dimensions"],
  rejected: ["a curve no offset made"],
});

export const sketchText = defineCommand({
  id: "sketch.text",
  effects: "mutating",
  runs: "sketch",
  expressions: true,
  summary: "Writes a text as outlines that close into profiles, to extrude, engrave or split by; its words and sizes may follow the design's parameters.",
  params: object({
    text: optional(text(4096, "what it says; \\n starts a new line")),
    text_expression: optional(wordsExpression(4096, "instead of `text`: words built from parameters and quoted texts joined by +, which follow them: \"'PART-' + revision\" with a text parameter (parameters.add with unit text), \"'W ' + width\" with a number's value and unit (`W 85 mm`), number(width) for the number alone, number(width, 2) with two decimals")),
    at: tuple([coordinate(), coordinate()], "where its baseline starts, [x, y] in mm, each a number or an expression (with `align` and `vertical_align`, what they say)"),
    height: optional(length(`how tall its capitals are, in mm (default ${DEFAULT_TEXT_HEIGHT})`)),
    angle: optional(angle("the way its baseline runs, in degrees from the sketch's x axis (default 0)")),
    align: optional(oneOf(TEXT_ALIGNS, "which part of each line stands at `at`: its start (left, the default), its middle or its end")),
    vertical_align: optional(oneOf(TEXT_VERTICAL_ALIGNS, "what of the block of lines stands at `at`: the first line's baseline (the default), the top of its capitals, the middle between that and the last baseline, or the bottom of the last line's tails")),
    letter_spacing: optional(number("more space between letters, in mm; less when negative (default 0)")),
    line_spacing: optional(number(`from line to line, as many times the font's own distance (default 1, from ${LINE_SPACING.min} to ${LINE_SPACING.max})`)),
    italic: optional(flag("true: its letters lean by 12 degrees")),
    sketch,
  }),
  result: openObject({ ...made, link: string("the text, by id: sketch.references lists it with its step, sketch.break_link and sketch.remove_link take it"), text: string("what it says, with the parameters as they are"), widths: array(number("in mm"), {}, "how wide each line is"), missing: array(string(), {}, "the characters the font has none for, drawn as `?`") }),
  supported: ["timeline.edit with the step changes it: {edits: [{feature, set: {text: \"B-2\"}}]}, several texts in one call, and what `set` leaves out stays; the letters that stay keep their ids", "it follows the parameters in any of its values", "a feature that takes the sketch's profiles takes them anew when the words change; the holes of letters such as A, B and 8 stay open", "Liberation Sans, the same letters and widths as solidcraft's built-in font"],
  rejected: ["`font`, `bold`, and a baseline along a curve (`path`): not ported; sketch.insert_svg takes outlines from elsewhere", "scripts whose letters join or run from the right, as Arabic, Hebrew and Devanagari", "moving or trimming its curves one by one, until sketch.break_link"],
  check: (p) => ((p.text === undefined) === (p.text_expression === undefined) ? badParams("sketch.text", "/text", "exactly one of `text` and `text_expression`", p.text) : null),
});

export const sketchGroupEdit = defineCommand({
  id: "sketch.group.edit",
  effects: "mutating",
  runs: "sketch",
  summary: "Changes a group of curves: its name, whether it may grow, or which curves it has.",
  params: object({
    group: text(undefined, "the group, by id"),
    name: optional(string("its name; an empty text takes it away")),
    scale: optional(oneOf(["fixed", "free"], "fixed: it keeps its size; free: only its proportions, and one length dimension sizes it")),
    add: optional(array(text(), { min: 1, max: 20_000 }, "curves that join it, by id")),
    remove: optional(array(text(), { min: 1, max: 20_000 }, "members that leave it, by id, and stay as plain curves")),
    show_constraints: optional(flag("whether the app draws the constraints it holds")),
    sketch,
  }),
  result: openObject({
    ...made,
    group: string("the group; the same id as before"),
    curves: ids("its curves now"),
    held: ids("the constraints it holds now"),
    restored: ids("constraints it let go that drive again"),
    dropped: ids("constraints it let go and removed, as they no longer hold"),
    added: ids("curves that joined it"),
  }),
  supported: ["its axis and the constraints on the axis stay, so what places the group goes on placing it", "nothing moves: the shape is taken as the curves stand"],
  rejected: ["a change of its curves' shapes: sketch.group.open edits them in place", "taking out the last curve (sketch.group.ungroup), or part of a pattern"],
  check: (p) => {
    const asks = [p.name, p.scale, p.add, p.remove, p.show_constraints].some((v) => v !== undefined);
    return asks ? null : badParams("sketch.group.edit", "/", "something to change: `name`, `scale`, `add`, `remove` or `show_constraints`", p);
  },
});

const placeOnSpline = object({
  at: point2("[x, y] in mm: the new point is where the curve passes nearest"),
  end: optional(oneOf(["start", "end"], "instead: `at` becomes the spline's new first or last point, and the curve runs on to it")),
});

export const sketchSplineEdit = defineCommand({
  id: "sketch.spline.edit",
  effects: "mutating",
  runs: "sketch",
  summary: "Adds and takes points of a spline that is drawn already, or draws the lines between its control points.",
  params: object({
    curve: text(undefined, "the spline, by id"),
    remove: optional(array(text(), { min: 1, max: 500 }, "points of it to take out, by id (`p3`, `s1.end`); done before `insert`")),
    insert: optional(array(placeOnSpline, { min: 1, max: 500 }, "points to put in, one after the other")),
    control_polygon: optional(flag("true: a construction line between each two control points that follow one another, to constrain and dimension (a spline of control points)")),
    sketch,
  }),
  result: openObject({
    ...made,
    curve: string("the spline; the same id as before"),
    inserted: ids("the new points, in the order of `insert`"),
    removed: array(object({ point: text(), deleted: flag("false: it stays, as other geometry is drawn on it") }), {}, "the points taken out"),
    control_polygon: optional(ids("the lines between its control points, in order")),
  }),
  supported: ["constraints on its other points stay", "in a spline with tangent handles (sketch.spline.handles) a new point gets one along the curve, and the points beside it keep their direction and strength", "sketch.move_points moves its points, and features on the curve keep their references"],
  rejected: ["a new control point: draw the spline again with one more", "an end that is joined or held by a constraint, when it is taken out or run on from", "fewer than 2 points, or 3 in a closed spline", "projected splines, offsets and splines in a pattern"],
  check: (p) => (p.remove || p.insert || p.control_polygon === true ? null : badParams("sketch.spline.edit", "/", "something to do: `insert`, `remove` or `control_polygon: true`", p)),
});

/** The commands above, which edit one sketch in a step of their own. */
export type ShapeEdit = "sketch.line_type" | "sketch.text" | "sketch.circle.tangent" | "sketch.slot.arc" | "sketch.rectangle.edge_center" | "sketch.offset.break" | "sketch.group.edit" | "sketch.spline.edit";
