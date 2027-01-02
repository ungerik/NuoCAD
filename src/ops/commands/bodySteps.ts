// The commands that work finished bodies over, and make one from others: what each takes and answers. Each lands a step of
// its own (src/ops/bodySteps.ts says what such a step names; replay.ts builds it). Ported from solidcraft at
// ca999a7d371d45aae4e5380d6d927442a1d949fd (MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md):
// crates/engine/src/cmd/features.rs (offset_face, transform_face, delete_face, split_face, scale, bounding_solid),
// features_more.rs (replace_face, boundary_fill), solid_sweep.rs and browser.rs (body.repair), and their parameters in crates/engine/src/schema.
//
// Upstream picks a face by a point on it or by its name; NuoCAD names it by step and role, as everywhere, so a pick keeps
// its face through a rename and an edit of the steps before it.

import { SIDE_WORDS } from "../align.js";
import { MAX_ID_CHARS } from "../../log/document.js";
import { BODY_STEPS, bodyStepError, MAX_CELLS, MAX_FILL_TOOLS, MAX_REPAIR_GAP, MAX_SWEEP_TURNS, PLANE_WORDS } from "../bodySteps.js";
import { badParams } from "../errors.js";
import { defineCommand } from "../registry.js";
import { angle, anyObject, array, bodyRef, coordinate, count, describe, flag, integer, length, literal, nullable, number, object, oneOf, openObject, optional, point3, real, string, text, tuple, union, type ObjectSchema, type Schema } from "../schema.js";

/** The most faces one call names (upstream MAX_STRING_LIST is 10 000; a fillet's edges are 1000 here). */
const MAX_FACES = 1000;
const MAX_BODIES = 1000;

const ref = (what: string) => union([
  object({ step: text(MAX_ID_CHARS, `the step that names the ${what}: the newest that changed its body, or an earlier one the ${what} is still as it was`), role: text(MAX_ID_CHARS * 8, `the ${what}'s role there (get_state and model.${what === "corner" ? "edges" : `${what}s`} list them)`) }),
  object({ step: text(MAX_ID_CHARS, "the step"), index: count(0, 1_000_000, `the ${what}'s number in that step's topology; the step records its role`) }),
], "{step, role} or {step, index}", `a ${what} of a body`);
/** A face of a body, by the step that names it. */
export const faceRef = ref("face");
/** An edge of a body, by the step that names it. */
export const edgeRef = ref("edge");
const face = faceRef;
const faces = (toDo: string) => array(face, { min: 1, max: MAX_FACES }, `the faces to ${toDo}`);
const plane = (what: string) => union([text(MAX_ID_CHARS, "XY, XZ, YZ, or a construction plane by its step id or name"), anyObject("{origin, normal}, {origin, x_dir, y_dir} or {face: {step, role}}")], PLANE_WORDS, `${what}, in the active component's coordinates: ${PLANE_WORDS}`);
const pick = {
  vertex: object({ vertex: ref("corner") }, "a corner"),
  edge: object({ edge: ref("edge") }, "the middle of a straight edge, or the centre of a round one"),
  face: object({ face }, "the middle of a face"),
  plane: object({ plane: plane("the origin of a plane") }, "a plane's origin"),
};
const frameX = optional(tuple([real("x"), real("y"), real("z")], "the frame's x direction, for match_axes; default its own, or as for a sketch on that face"));
const side = (what: string) => union([
  point3("a point, mm"),
  literal("origin"),
  pick.vertex,
  object({ edge: ref("edge"), x: frameX }, "the middle of a straight edge, which faces no way; or the centre of a round one, which faces along its axis out of its body"),
  object({ face, middle: optional(flag("the middle of the face as a point; default false: its whole plane")), x: frameX }, "a flat face, facing out of its body; with `coaxial` a cylinder's or a cone's, for its axis"),
  object({ plane: plane("the plane"), x: frameX }, "a plane, facing along its normal"),
  object({ sketch: text(MAX_ID_CHARS, "a sketch, its step id or its name"), point: optional(text(MAX_ID_CHARS, "a point of it")), curve: optional(text(MAX_ID_CHARS, "a circle, an arc or an ellipse of it, for its centre")), x: frameX }, "a place in a sketch, by `point` or by `curve`, facing along the sketch's normal"),
  object({ frame: object({ origin: optional(point3("its origin; default [0, 0, 0]")), z: tuple([real("x"), real("y"), real("z")], "the way it faces"), x: optional(tuple([real("x"), real("y"), real("z")], "its x direction")) }) }, "a frame by its numbers"),
], SIDE_WORDS, what);
const newName = optional(text(MAX_ID_CHARS, "the new body's name; default the next free Body<n>"));
const bodies = (toDo: string) => array(bodyRef(), { min: 1, max: MAX_BODIES }, `the bodies to ${toDo}, by name`);

const done = {
  revision: integer("the design's revision after the change"),
  feature: string("the step's id: its faces and edges are named by it"),
  changed_bodies: array(string(), {}, "the bodies that changed"),
  faces: array(object({ index: integer(), role: string() }), {}, "the faces of the body as it is now, by role"),
  warnings: array(string(), {}, "what the steps warned of"),
};

/** One step command: its check across params is bodyStepError's, which the replay asks again. */
function step<P>(def: { id: string; summary: string; params: ObjectSchema<P>; result?: Record<string, Schema<unknown>>; supported: readonly string[]; rejected: readonly string[] }) {
  if (!BODY_STEPS.has(def.id)) throw new Error(`${def.id} is not in BODY_STEPS`);
  return defineCommand({
    ...def,
    effects: "mutating",
    runs: "step",
    result: openObject({ ...done, ...def.result }),
    check: (p) => {
      const wrong = bodyStepError(def.id, p as Record<string, unknown>);
      return wrong && badParams(def.id, ...wrong);
    },
  });
}

const ONE_BODY = "faces of more than one body in one call";
const KEEPS = "the body keeps its name and its faces their roles, so later steps and looks stay on them";

export const solidOffsetFace = step({
  id: "solid.offset_face",
  summary: "Moves faces of a body along their normals: out by a positive distance, in by a negative one; the faces beside them follow.",
  params: object({
    faces: faces("move"),
    distance: coordinate("how far, mm: positive out of the material, negative into it (a hole's wall moved out makes the hole smaller); 0 leaves them"),
    sides: optional(oneOf(["follow", "straight"], "follow (the default): the faces beside them run on to meet them, slanted ones slanting on; straight: each flat face's outline is pulled out of the body, or pushed into it, square to the face, as an extrude of the face")),
  }),
  supported: ["sides: straight, upstream's Press Pull of a flat face: new walls square to it, named `<step>:side(<the edge each rises from>)`, and no neighbour moves", "flat, cylindrical, conical, spherical and torus faces, several at once", KEEPS, "a distance of 0, which a parameter may pass through"],
  rejected: [ONE_BODY, "a face that runs smoothly into another, such as one beside a round: move both, or the round's neighbours first", "a distance at which the faces beside it no longer reach"],
});

export const solidTransformFace = step({
  id: "solid.transform_face",
  summary: "Moves and turns one face of a body: first about an axis, then along a vector; the faces beside it follow.",
  params: object({
    face: describe(face, "the face to move"),
    translate: optional(point3("how far along x, y and z, mm, after the turn")),
    axis: optional(tuple([real("x"), real("y"), real("z")], "the direction it turns about; default [0, 0, 1]")),
    origin: optional(point3("a point on the axis; default the middle of the face")),
    angle: optional(angle("how far it turns, degrees")),
  }),
  supported: ["a move, a turn, or a turn and then a move, in the active component's coordinates", KEEPS, "a motion of nothing"],
  rejected: ["several faces at once", "a face that runs smoothly into another", "a place the faces beside it do not reach"],
});

export const solidReplaceFace = step({
  id: "solid.replace_face",
  summary: "Moves flat faces of a body onto a plane, or onto the plane of another flat face, tilting them where it is tilted.",
  params: object({
    faces: faces("replace"),
    target: optional(plane("the plane they go onto")),
    target_face: optional(describe(face, "a flat face, of this body or another, whose plane they go onto")),
  }),
  supported: ["a plane by name, by its numbers, a construction plane, or a flat face: the face follows it when it moves", KEEPS],
  rejected: [ONE_BODY, "curved faces", "a plane the faces beside them do not reach"],
});

export const faceDelete = step({
  id: "face.delete",
  summary: "Takes faces off a body and closes the gap with the faces round them: removes a hole, a boss, a round or a chamfer.",
  params: object({
    faces: faces("delete"),
    heal: optional(flag("true (the default) closes the gap; false leaves it open, and what is left is a surface body")),
  }),
  supported: ["every face of a hole, a pocket, a boss, or a chain of rounds or bevels", "heal: false, which leaves a surface body of the same name", "the faces that stay keep their roles"],
  rejected: [ONE_BODY, "a gap the faces round it do not close: take every round of a chain, or heal: false"],
});

export const solidSplitFace = step({
  id: "solid.split_face",
  summary: "Cuts faces in pieces along a plane, a face's surface or a sketch's curves; the body's shape stays as it is.",
  params: object({
    faces: faces("split"),
    plane: optional(plane("split where this plane crosses them")),
    tool: optional(describe(face, "split where this face's surface crosses them, carried on past its edges")),
    sketch: optional(text(MAX_ID_CHARS, "split by the curves of this sketch, its step id or its name, along its normal: each curve on its own, an open one carried on past its ends")),
    loops: optional(flag("with sketch: join its curves end to end first, so a closed loop of lines cuts along itself alone; default false")),
    wires: optional(array(text(MAX_ID_CHARS, "a 3D curve's id"), { min: 1, max: MAX_FACES }, "with sketch: these 3D curves instead of its flat ones; default its flat curves, or every 3D curve where it has no flat one")),
    direction: optional(tuple([real("x"), real("y"), real("z")], "with sketch: the way the curves go onto the faces; default the sketch's normal, and for a 3D curve the shortest way")),
  }),
  supported: ["faces of several bodies at once", "the pieces keep the face's role (`top`, `top#2` and on, in the order of their places)", "a sketch of several curves"],
  rejected: ["a tool that crosses none of a face", "a cut that ends inside a face", "two tools in one call"],
});

const along = (which: string) => optional(length(`how far along ${which}, mm; default \`distance\``));

export const solidVertexChamfer = step({
  id: "solid.vertex_chamfer",
  summary: "Cuts corners of a body off by a plane, each through a point on the three straight edges that meet there, leaving a flat triangle.",
  params: object({
    vertices: array(ref("corner"), { min: 1, max: MAX_FACES }, "the corners to cut off, all of one body"),
    distance: length("how far along each edge from the corner the cut goes, mm; with distance2 or distance3, along the edge that runs most along X"),
    distance2: along("the one of the other two edges that runs most along Y"),
    distance3: along("the last edge"),
  }),
  supported: ["corners that point outward, where exactly three straight edges and flat faces meet", "a distance as long as its edge, and two cuts that meet on the edge between them", KEEPS, "the triangle is `<step>:blend(<the corner>)`"],
  rejected: ["corners of more than one body in one call", "an inner corner, one of other than three edges, and one with a curved edge or face", "a distance longer than its edge, and cuts that overlap"],
});

const sound = object({
  valid: flag("whether the kernel's checker finds nothing wrong"),
  closed: flag("whether it bounds a solid"),
  faces: integer("how many faces it has"),
  open_edges: integer("how many edges belong to one face alone"),
  tolerance_mm: number("the largest tolerance of its edges"),
  volume_mm3: nullable(number("its volume"), "null for an open body"),
});

export const bodyRepair = step({
  id: "body.repair",
  summary: "Repairs a body the kernel finds faulty, or an open one that should be a solid: rebuilds faulty faces, sews gaps and, when asked, closes holes.",
  params: object({
    body: bodyRef("the body to repair, by name"),
    gap: optional(length(`open edges this near to each other are sewn, mm; default 0.2, at most ${MAX_REPAIR_GAP}`)),
    patch_holes: optional(flag("close the holes that are left with a face each; default false: the reply says where they are")),
  }),
  result: {
    repair: object({
      before: sound,
      after: sound,
      faulty_faces: array(string(), {}, "the faces the checker found a fault in, by role"),
      patched: integer("how many holes it closed"),
      holes: array(array(point3(), {}, "the middles of a hole's edges"), {}, "the holes that are left"),
    }),
  },
  supported: ["an imported body with faults or gaps", "the body keeps its name, and the faces that stay their roles; a closed hole is a face `<step>:patch`"],
  rejected: ["a sound solid: there is nothing to repair", "a body that no repair here helps", "a mesh body"],
});

export const solidScale = step({
  id: "solid.scale",
  summary: "Grows or shrinks bodies about a point, alike in every direction or by a factor each along x, y and z.",
  params: object({
    bodies: bodies("scale"),
    factor: optional(real("the factor in every direction, above 1e-9 and below 1e6")),
    factors: optional(tuple([real("along x"), real("along y"), real("along z")], "a factor for each direction")),
    size: optional(tuple([nullable(length("along x")), nullable(length("along y")), nullable(length("along z"))], "the lengths the box round all the bodies comes to, mm; null keeps a direction as it is. Kept as the factors that reach them now, so a later change of the bodies scales with it")),
    origin: optional(point3("the point that stays where it is, in the active component's coordinates; default its origin")),
    about: optional(union([literal("centre"), pick.vertex, pick.edge, pick.face, pick.plane], "`centre`, {vertex}, {edge}, {face} or {plane}", "what stays where it is instead of a fixed origin, found again at each rebuild: the centre of the box round the bodies, or a place on the model")),
  }),
  supported: ["several bodies about one point", "the bodies keep their names and their faces' roles", "a scaled thread is no standard one any more: its record goes, with a warning"],
  rejected: ["factors of 0 or below", "mesh bodies"],
});

const six = ["a move along the from frame's x", "a move along its y", "a move along its z", "a turn about its x", "a turn about its y", "a turn about its z"];

export const solidAlign = step({
  id: "solid.align",
  summary: "Moves bodies so that a face, edge, corner or frame of theirs meets one of what stays, and keeps them there when that moves.",
  params: object({
    bodies: bodies("move"),
    from: side("the side that moves, on one of the bodies"),
    to: side("the side it goes to, on what stays"),
    flip: optional(flag("true: two sides that face a way point the same way instead of meeting; where one faces none, the bodies turn over. Default false")),
    angle: optional(angle("a further turn about the way the target faces, degrees")),
    coaxial: optional(flag("true: two round sides share their axis; the bodies turn the least way and keep their place along it. Default false")),
    axes: optional(tuple([flag("along x"), flag("along y"), flag("along z")], "of two bare points: the directions the bodies move in; default all three")),
    match_axes: optional(tuple(six.map((w) => flag(w)) as unknown as [Schema<boolean>, Schema<boolean>, Schema<boolean>, Schema<boolean>, Schema<boolean>, Schema<boolean>], "match whole frames, x directions too, by these moves and turns alone: [tx, ty, tz, rx, ry, rz] along and about the from frame's own directions")),
  }),
  supported: ["two flat faces that meet, or lie flush with `flip`; onto a flat face or a plane the bodies move along its normal alone", "two round edges, a bolt's and a hole's, face to face or `coaxial`", "the sides are found again at each rebuild: the bodies follow a face, a plane, a sketch or a parameter", "the bodies keep their names and their faces' roles"],
  rejected: ["a start on a body that stays, or a target on one that moves", "`flip` of two bare points, which face no way", "another component's geometry: occurrence.align moves placed parts"],
});

export const solidBoundingSolid = step({
  id: "solid.bounding_solid",
  summary: "Makes a box round bodies, along the axes of their component, larger by a margin: stock, a case, or a keep-out.",
  params: object({
    bodies: optional(describe(bodies("enclose"), "the bodies to enclose, by name; default every body of the active component that stands before the step")),
    margin: optional(coordinate("how much larger on every side, mm; default 0")),
    margins: optional(tuple([coordinate("-x"), coordinate("+x"), coordinate("-y"), coordinate("+y"), coordinate("-z"), coordinate("+z")], "a margin for each side: -x, +x, -y, +y, -z, +z; a negative one sets that side into the bodies")),
    name: newName,
  }),
  supported: ["solid and surface bodies", "the box follows the bodies when they change", "its faces are named as a box's"],
  rejected: ["margins that turn the box inside out", "bodies of another component", "an envelope round all that is placed in a component (upstream's `component`)"],
});

const operation = {
  operation: optional(oneOf(["new", "join", "cut", "intersect"], "new (the default) makes a body of its own; join adds to bodies, cut takes away from them, intersect keeps what they share")),
};

export const solidBoundaryFill = step({
  id: "solid.boundary_fill",
  summary: "Makes solids of the cells that bodies and planes close in, each picked by a point inside it: the inside of a tube, the overlap of two boxes.",
  params: object({
    tools: array(bodyRef(), { min: 1, max: MAX_FILL_TOOLS }, "the solids whose faces bound the cells, by name; they stay unless remove_tools"),
    planes: optional(array(plane("a plane"), { min: 1, max: MAX_FILL_TOOLS }, `planes that bound the cells too, without end: ${PLANE_WORDS}`)),
    cells: array(point3("a point inside the cell, away from every tool's faces and every plane"), { min: 1, max: MAX_CELLS }, "one point inside each cell to fill, mm, in the active component's coordinates. A cell is what lies inside the tools that hold its point and outside the others; with planes, on the point's side of each, and the one connected piece that holds it"),
    ...operation,
    remove_tools: optional(flag("true takes the tools away; default false")),
    targets: optional(describe(bodies("join, cut or intersect"), "what a join, cut or intersect applies to, by name; default every body of the active component, but removed tools")),
    name: optional(text(MAX_ID_CHARS, "the first cell's body's name; default the next free Body<n>")),
    body_names: optional(array(text(MAX_ID_CHARS, "a cell's body's name"), { min: 1, max: MAX_CELLS }, "with operation new: a name for each cell's body, in the order of `cells`; default the next free Body<n>")),
  }),
  supported: ["the overlap of bodies, what one has alone, and with planes the space they close in, which may hold no material", "one body for each cell, built again when a tool or a plane moves", "a face of a cell is `<step>:cell<n>:<the tool's face>`; one along a plane `cell<n>:plane<k>`"],
  rejected: ["a point on a tool's face or a plane, or in a cell another point names", "a point in a space that is open", "surface and mesh bodies as tools"],
});

export const solidSolidSweep = step({
  id: "solid.solid_sweep",
  summary: "Makes what a solid passes through as it is carried along a path, slid, turned or screwed: a groove a cutter mills, a clearance a part needs.",
  params: object({
    tool: bodyRef("the solid that is carried, by name; it stays as it is"),
    motion: optional(oneOf(["path", "slide", "turn", "screw"], "how it is carried; default path")),
    path_sketch: optional(text(MAX_ID_CHARS, "motion path: the sketch the path is in, its step id or its name")),
    path: optional(array(text(MAX_ID_CHARS, "a curve's id"), { min: 1, max: MAX_FACES }, "motion path: the curves of the path in order, end to end. The tool's points follow it from where the tool is, without turning")),
    direction: optional(tuple([real("x"), real("y"), real("z")], "motion slide: the way")),
    distance: optional(coordinate("motion slide: how far, mm; negative goes the other way")),
    origin: optional(point3("motion turn or screw: a point on the axis; default [0, 0, 0]")),
    axis: optional(tuple([real("x"), real("y"), real("z")], "motion turn or screw: the axis's direction; default [0, 0, 1]")),
    angle: optional(angle(`motion turn or screw: how far it turns, degrees, right-handed about the axis; negative turns the other way. At most 360 for a turn and ${MAX_SWEEP_TURNS} turns for a screw`)),
    pitch: optional(coordinate("motion screw: how far it rises along the axis in one turn, mm; negative for a left-handed screw")),
    ...operation,
    targets: optional(describe(bodies("join, cut or intersect"), "what a join, cut or intersect applies to, by name, never the tool; default every body of the active component but the tool")),
    name: newName,
  }),
  supported: ["a slide and a turn of any solid whose faces the kernel can sweep: flat, round and conical ones, balls, and the rounds of a round rim", "along a path a ball goes anywhere, also round corners and across its own way; a solid of revolution standing square to the path's plane goes along lines and arcs; any other solid along lines", "a screw of a ball, or of a solid whose flat faces meet the motion", "the volume is exact, or the step is refused"],
  rejected: ["a face that leads on one side and trails on the other, where its surface gives no place between", "a whole ring carried across its axis", "a screw that runs into its own last turn", "a path along a body's edges: project them into a sketch"],
});

export const BODY_STEP_COMMANDS = [solidOffsetFace, solidTransformFace, solidReplaceFace, faceDelete, solidSplitFace, bodyRepair, solidScale, solidAlign, solidBoundingSolid, solidBoundaryFill, solidSolidSweep, solidVertexChamfer] as const;
