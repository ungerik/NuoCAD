// view.frame, view.normal_to, view.save, view.list, view.delete and view.status_details. Their ids are upstream's
// (crates/engine/src/cmd/browser.rs and crates/engine/src/cmd/view_navigation.rs at ca999a7d371d45aae4e5380d6d927442a1d949fd),
// their interfaces NuoCAD's own (docs/plans/2027-01-01-agent-command-interfaces.md): upstream's act on the camera and the
// selection of whoever looks, these on directions, references and cameras a call names, and no one's view moves. The view
// tool takes what they give (view.apply {camera} or {saved}).

import { boxOf, grow, type Box } from "../../geom/box.js";
import type { Vec3 } from "../../geom/types.js";
import { add, cross, dist3, dot, len3, scale, sub, unit } from "../../geom/vec3.js";
import { piecePoint } from "../../kernel/spacePath.js";
import { VIEW_DELETE_COMMAND, VIEW_FRAME_COMMAND, VIEW_SAVE_COMMAND } from "../../log/document.js";
import { WORLD_FRAME } from "../../view/viewFrame.js";
import { anglesOf, anglesSchema, cameraAt, cameraOf } from "../agent/camera.js";
import { withContext } from "../agent/host.js";
import { lookAt, targetOf, targetSchema, TARGET_WORDS, upFor } from "../agent/looked.js";
import { retainedRows } from "../agent/retained.js";
import { directionOf, viewRow } from "../agent/views.js";
import { edgeRows, faceRows, measured, plain, worldOf } from "../entities.js";
import { badParams, fail, ok } from "../errors.js";
import { defineCommand } from "../registry.js";
import { anyObject, array, flag, integer, literal, number, object, oneOf, openObject, optional, point3, string, text, union, type Infer } from "../schema.js";

const mutation = { revision: integer("the design's revision after the change"), feature: string("the entry the change is known by"), warnings: array(string()) };
const direction = (what: string) => union([point3("a vector in the world"), targetSchema], `a vector [x, y, z] or ${TARGET_WORDS}`, what);
const frameShape = object({ front: point3("toward whoever looks in the Front view"), top: point3("toward whoever looks in the Top view, and up in the Front view") });
const targetRow = { kind: string("face, edge, body, sketch, plane, axis, point or occurrence"), label: string(), ref: targetSchema };

export const viewFrame = defineCommand({
  id: VIEW_FRAME_COMMAND,
  effects: "mutating",
  runs: "entry",
  summary: "Sets which way the design faces in the standard views: its FRONT and TOP, as vectors or as what looks that way. The geometry and its coordinates stay where they are.",
  params: object({
    front: optional(direction("from the design toward whoever looks at its front; default of a design: [0, -1, 0]")),
    top: optional(direction("from the design toward whoever looks down on it; must be square to `front`; default of a design: [0, 0, 1]")),
    reset: optional(literal(true, "back to FRONT along -Y and TOP along +Z, instead of `front` and `top`")),
  }),
  logged: object({ front: optional(point3()), top: optional(point3()), reset: optional(literal(true)) }),
  result: openObject({ ...mutation, frame: frameShape, set: flag("whether the design has a frame of its own now"), was: frameShape, changed: flag("false: it was so already, and there is nothing to undo") }),
  supported: ["any two directions square to each other (within 1e-6), not the world's axes alone", "a flat face's outward normal, a plane's or sketch's normal, an axis", "view.apply, view.home and screenshot with a standard view, and the app's standard views and Home, look by it"],
  rejected: ["two directions that are not square: the refusal gives the nearest top that is", "an edge, which runs both ways: give a vector", "upstream's `camera` with `set`, which reads a view that is open"],
  check: (p) => {
    if (p.reset) return p.front !== undefined || p.top !== undefined ? badParams(VIEW_FRAME_COMMAND, "/reset", "absent with `front` and `top`", p.reset) : null;
    return p.front === undefined ? badParams(VIEW_FRAME_COMMAND, "/front", "a direction (with `top`), or `reset: true`", undefined) : p.top === undefined ? badParams(VIEW_FRAME_COMMAND, "/top", "a direction square to `front`", undefined) : null;
  },
});

const SIDES = ["positive", "negative"] as const;
/** Width over height of a picture where a call says none: screenshot's default. */
const ASPECT = 1.6;

export const viewNormalTo = defineCommand({
  id: "view.normal_to",
  effects: "read-only",
  summary: "The camera that looks straight at a face, plane, sketch, circle or section of the design, or along an edge or axis, from the side asked for; for view.apply, screenshot and view.save. No view moves.",
  params: object({
    target: targetOf("what to look at"),
    side: optional(oneOf(SIDES, "positive: from where the normal or direction points to (outside a face, in front of a plane); negative: from behind. Default positive where the two differ; an edge runs both ways, so it must be given there")),
    up: optional(direction("what is up in the picture; default the design's TOP, or its back where the view looks along TOP")),
    at: optional(point3("the point in the middle of the picture, and on a curved face the place that is looked at square; default the target's middle")),
    camera: optional(cameraOf("a camera whose distance and perspective are kept; default one that shows all of `fit`")),
    distance: optional(number("mm from `at`, above 0; default as `camera` has it, else what shows all of `fit`")),
    fit: optional(oneOf(["target", "design"], "what the picture shows all of; default the target, or the design where the target has no size")),
    aspect: optional(number(`the picture's width over its height, for \`fit\`; default ${ASPECT}`)),
    fov: optional(number("the perspective's vertical field of view in degrees, 0 (parallel) to 170; default as `camera` has it, else 0")),
  }),
  result: object({
    revision: integer("the design's revision it was worked out on: a later change may have moved the target"),
    camera: anglesSchema,
    eye: point3("where it looks from"),
    looks: point3("the direction it looks in, unit long"),
    up: point3("what is up in the picture, unit long, square to `looks`"),
    up_from: string("what `up` was taken from"),
    at: point3("the point in the middle"),
    off_target_mm: optional(number("with `at`: how far it lies from the target's plane, line or surface")),
    side: oneOf(SIDES),
    sided: flag("whether the two sides differ: false for an edge or an axis, whose direction could as well be the other"),
    target: object({ ...targetRow, shape: optional(string("what its surface or curve is")) }),
    other_side: anglesSchema,
  }),
  supported: ["flat faces, construction and origin planes, sketches, circles, ellipses and flat curves", "straight edges and axes, looked along", "a curved face at a point of it", "a target in a placement of a component"],
  rejected: ["a curved face without `at`: its normal is another everywhere", "a body, a point, a placement or a curve that bends out of a plane: they look no one way"],
  check: (p) => {
    const over = (k: "distance" | "aspect", v: number | undefined) => (v !== undefined && !(v > 0) ? badParams("view.normal_to", `/${k}`, "a number above 0", v) : null);
    return over("distance", p.distance) ?? over("aspect", p.aspect) ?? (p.fov !== undefined && !(p.fov >= 0 && p.fov < 170) ? badParams("view.normal_to", "/fov", "degrees, 0 (parallel) to 170", p.fov) : null);
  },
  read: (p, doc) => measured("view.normal_to", () => {
    const ID = "view.normal_to", world = worldOf(doc), rp = doc.replayer, t = lookAt(doc, world, ID, p.target, "/target");
    if ("error" in t) return fail(t.error);
    const given = p.camera && anglesOf(ID, "/camera", p.camera);
    if (given && "error" in given) return fail(given.error);
    let way = t.way, at = p.at ?? t.at, off: number | undefined, sided = t.sided;
    const body = t.body === undefined ? null : world.bodies.get(t.body)!.body;
    if (!way && t.kind === "face") {
      const f = faceRows(doc, world, t.body!)[t.index!]!.form;
      if (!p.at) return fail(withContext(badParams(ID, "/at", `a point: ${t.label} is curved, and looks another way at each of its points`, undefined), { on_it: [{ at: f.at, normal: f.normal }] }));
      const near = rp.ask({ op: "faceNearest", body: body!, face: t.index!, at: p.at });
      if (!near) return fail(badParams(ID, "/at", `a point near ${t.label}`, p.at));
      (way = near.normal), (at = near.at), (off = dist3(near.at, p.at)), (sided = true);
    } else if (!way && t.kind === "edge") {
      const row = edgeRows(doc, world, t.body!).find((e) => e.index === t.index)!;
      way = flatNormal((rp.ask({ op: "edgePieces", body: body!, at: row.shape.mid }) ?? []).flatMap((x) => Array.from({ length: 17 }, (_, k) => piecePoint(x, k / 16))));
    }
    if (!way) return fail(badParams(ID, "/target", `something that looks or runs one way: ${t.label} does not. Name a flat face, a plane, a sketch, a straight or flat edge or an axis, or a curved face with \`at\``, p.target));
    const turned = (k: number): Vec3 => plain(scale(way!, k));
    if (!sided && t.kind === "edge" && p.side === undefined) return fail(withContext(badParams(ID, "/side", `"positive" or "negative": ${t.label} runs both ways`, undefined), { positive: { from: turned(1) }, negative: { from: turned(-1) } }));
    const side = p.side ?? "positive", back = turned(side === "positive" ? 1 : -1);
    if (p.at && off === undefined) {
      const d = sub(p.at, t.at);
      off = t.shape === "line" || t.kind === "axis" ? len3(sub(d, scale(way, dot(d, way)))) : Math.abs(dot(d, way));
    }
    const frame = doc.folded.viewFrame ?? WORLD_FRAME, asked = p.up === undefined ? null : directionOf(doc, world, ID, p.up, "/up");
    if (asked && "error" in asked) return fail(asked.error);
    if (asked && len3(cross(unit(asked.way), back)) < 1e-6) return fail(badParams(ID, "/up", "a direction that is not along the line of sight", p.up));
    const up = upFor(back, asked ? [{ way: asked.way, from: asked.from ? asked.from.label : "`up`" }] : [{ way: frame.top, from: "the design's TOP" }, { way: scale(frame.front, -1), from: "the design's back, as it looks along TOP" }]);
    const fov = p.fov ?? given?.camera.fov, distance = p.distance ?? (p.fit ? undefined : given?.camera.distance);
    const whole = (): Box | null => [...world.bodies.values()].map((b) => rp.measurePlaced(b.own, b.world).bbox).reduce<Box | null>((a, b) => grow(a, b), null);
    const sized = dist3(t.box.min, t.box.max) > 1e-6, box = (p.fit ?? (sized ? "target" : "design")) === "target" ? t.box : (whole() ?? t.box);
    const size = distance !== undefined ? { distance } : { box, aspect: p.aspect ?? ASPECT };
    const camera = cameraAt(at, back, up.up, size, fov), turn = scale(back, -1);
    return ok({
      revision: doc.revision,
      camera,
      eye: plain(add(at, back, camera.distance)),
      looks: plain(turn),
      up: up.up,
      up_from: up.from,
      at: plain(at),
      ...(off !== undefined ? { off_target_mm: off } : {}),
      side,
      sided,
      target: { kind: t.kind, label: t.label, ref: t.ref, ...(t.shape !== undefined ? { shape: t.shape } : {}) },
      other_side: cameraAt(at, turn, up.up, size, fov),
    });
  }),
});

/** The normal of the plane all the points lie in, to 1e-5 of their spread; null when they lie in none, or on a line. */
function flatNormal(points: readonly Vec3[]): Vec3 | null {
  const box = boxOf(points);
  if (!box) return null;
  const size = dist3(box.min, box.max), from = points[0]!;
  const far = points.reduce((a, b) => (dist3(b, from) > dist3(a, from) ? b : a));
  const normals = points.map((q) => cross(sub(far, from), sub(q, from))), widest = normals.reduce((a, b) => (len3(b) > len3(a) ? b : a), [0, 0, 0] as Vec3);
  if (!(len3(widest) > 1e-6 * size * size)) return null;
  const n = unit(widest);
  return points.every((q) => Math.abs(dot(sub(q, from), n)) <= 1e-5 * size) ? plain(n) : null;
}

export const viewSave = defineCommand({
  id: VIEW_SAVE_COMMAND,
  effects: "mutating",
  runs: "entry",
  summary: "Saves a camera with the design under a name, with what it is made to show, so that view.list can say later whether it still shows that.",
  params: object({
    name: text(200, "the view's name"),
    camera: cameraOf("the camera to keep"),
    targets: optional(array(targetSchema, { min: 1, max: 64 }, "what it shows: each is kept with its shape and place as they are now. Without any, nothing says later whether the view still fits")),
    replace: optional(flag("true: save over the view of that name; default false, which refuses it")),
  }),
  logged: object({
    name: text(200),
    camera: anglesSchema,
    targets: optional(array(object({ ref: targetSchema, label: string(), of: optional(object({ maker: string(), path: array(string()) })), print: anyObject("its shape and place at the save") }), { max: 64 })),
  }),
  result: openObject({ ...mutation, view: string("its name"), camera: anglesSchema, targets: array(object(targetRow), {}, "what it is tied to, named so that renames keep it"), replaced: flag() }),
  supported: ["cameras by angles or by eye and target", "faces, edges, bodies, sketches, construction geometry and placements as targets", "expected_revision: a camera worked out on an older design is refused as a conflict"],
  rejected: ["the names of the standard views", "a face or edge no name leads to, as its index does not survive an edit"],
});

export const viewDelete = defineCommand({
  id: VIEW_DELETE_COMMAND,
  effects: "mutating",
  runs: "entry",
  summary: "Deletes a saved view.",
  params: object({ name: text(200, "the view's name") }),
  logged: object({ name: text(200) }),
  result: openObject({ ...mutation, deleted: string(), left: array(string(), {}, "the saved views there are still") }),
});

const viewListResult = object({
  revision: integer("the design's revision it is said of"),
  views: array(
    object({
      name: string(),
      saved_at_revision: integer("the design's revision when it was saved"),
      intent: string("why, as the call that saved it said"),
      camera: anglesSchema,
      status: oneOf(["current", "moved", "stale", "untied"], "current: its targets are as they were; moved: they moved as one, and `camera_now` went with them; stale: one changed or is gone, or they moved apart; untied: it names no target"),
      camera_now: optional(anglesSchema),
      targets: array(object({ ...targetRow, status: oneOf(["same", "moved", "changed", "missing"]), what: optional(string("what is different")) })),
    }),
    {},
    "in the order of their last save",
  ),
});
export type ViewListResult = Infer<typeof viewListResult>;

export const viewList = defineCommand({
  id: "view.list",
  effects: "read-only",
  summary: "The saved views, each with its camera and whether what it was made to show is still there, has moved or has changed since.",
  params: object({ name: optional(text(200, "this view alone")) }),
  result: viewListResult,
  supported: ["a view that follows what it shows through a move of its component or body"],
  rejected: ["whether something new stands in front of a target: browser.show_hidden_at says so"],
  read: (p, doc) => measured("view.list", () => {
    const all = [...(doc.folded.views?.values() ?? [])];
    if (p.name !== undefined && !all.some((v) => v.name === p.name)) return fail(withContext(badParams("view.list", "/name", `a saved view (${all.map((v) => JSON.stringify(v.name)).join(", ") || "there is none"})`, p.name), { candidates: all.map((v) => v.name) }));
    const asked = all.filter((v) => p.name === undefined || v.name === p.name), world = asked.some((v) => v.targets.length) ? worldOf(doc) : { state: doc.state, bodies: new Map() };
    return ok({ revision: doc.revision, views: asked.map((v) => viewRow(doc, world, v)) as never });
  }),
});

const counted = object({ edges: integer(), smooth: integer(), curvature_jump: integer(), sharp: integer(), gap: integer(), skipped: integer("edges that do not lie between two faces") });
export const viewStatusDetails = defineCommand({
  id: "view.status_details",
  effects: "read-only",
  summary: "The continuity checks run in this session (inspect.continuity), kept with what each covered and whether its bodies are still as they were: which evaluation a claim of smoothness rests on, without running it again.",
  params: object({
    evaluation: optional(text(40, "one evaluation, by its id; default a summary of all")),
    body: optional(text(1000, "only evaluations of this body")),
    only: optional(array(oneOf(["smooth", "curvature_jump", "sharp", "gap"]), { min: 1, max: 4 }, "with `evaluation`: list the edges of these verdicts alone; default all but smooth")),
  }),
  result: object({
    revision: integer("the design's revision now"),
    kept: integer("evaluations kept: the last 32 of this session, none after the design is opened again"),
    evaluations: array(
      object({
        evaluation: string("its id"),
        revision: integer("the design's revision it was run at"),
        status: oneOf(["applies", "partly", "outdated"], "whether its bodies are as they were: all, some or none"),
        params: anyObject("what was asked"),
        samples: integer("places measured along each edge"),
        tolerances: anyObject("those used"),
        sampling: string("what it can miss"),
        bodies: array(object({ body: string("its name then"), status: oneOf(["same", "moved", "changed", "gone"], "same: the very shape that was measured; moved: that shape elsewhere, so the verdicts hold, not the places; changed: built anew since, whether or not it came out equal"), now: optional(string("its name now, where that is another")), coverage: oneOf(["every edge", "the edges named"]), summary: counted })),
        edges: optional(array(anyObject("as inspect.continuity gives it, with its body"), {}, "with `evaluation`")),
      }),
      {},
      "newest first",
    ),
  }),
  supported: ["results that outlast the call that measured them, until the design is closed"],
  rejected: ["a new measurement: inspect.continuity makes one", "upstream's effects and detail of the viewport, which view.state has"],
  check: (p) => (p.only && p.evaluation === undefined ? badParams("view.status_details", "/only", "absent without `evaluation`", p.only) : null),
  read: (p, doc) => {
    const rows = retainedRows(doc, p);
    if (p.evaluation !== undefined && !rows.length) return fail(withContext(badParams("view.status_details", "/evaluation", "an evaluation kept in this session", p.evaluation), { candidates: doc.retained.map((r) => r.id) }));
    return ok({ revision: doc.revision, kept: doc.retained.length, evaluations: rows });
  },
});

