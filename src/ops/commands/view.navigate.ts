// view.navigate: upstream's id (crates/engine/src/cmd/view_navigation.rs at ca999a7d371d45aae4e5380d6d927442a1d949fd), with
// an interface of NuoCAD's own (docs/plans/2027-01-01-shared-agent-operations.md). Upstream's turns whoever looks by one
// action, and its view.front … view.isometric, view.level and view.perspective each turn the window; this one works out the
// camera that any row of such steps leads to, from a camera the call names, and moves no view.

import type { Box } from "../../geom/box.js";
import { grow } from "../../geom/box.js";
import type { Vec3 } from "../../geom/types.js";
import { add, scale } from "../../geom/vec3.js";
import { axes, DEFAULT_CAMERA, drawnWith, fit, halfHeight, turnedTo, zoomAt, type OrbitCamera } from "../../view/orbit.js";
import { isLevel, keeping, levelFrom, turnedBy, TURNS } from "../../view/steer.js";
import { standardIn, WORLD_FRAME } from "../../view/viewFrame.js";
import { anglesOf, anglesSchema, cameraOf, type Angles } from "../agent/camera.js";
import { withContext } from "../agent/host.js";
import { lookAt, targetOf, targetSchema, TARGET_WORDS } from "../agent/looked.js";
import { directionOf, viewRow } from "../agent/views.js";
import { measured, plain, worldOf } from "../entities.js";
import { badParams, fail, ok, type ErrorBase } from "../errors.js";
import { defineCommand } from "../registry.js";
import { array, flag, integer, literal, number, object, oneOf, optional, point3, text, union, type Infer } from "../schema.js";

const ID = "view.navigate", RAD = 180 / Math.PI;
/** The standard views in standardView's order. */
const STANDARD = ["front", "back", "left", "right", "top", "bottom", "isometric"] as const;
const place = (what: string) => union([point3("a point in the world, mm"), targetSchema], `a point [x, y, z] or ${TARGET_WORDS}`, what);
const pivot = optional(place("what keeps its place in the picture while the view turns; default the camera's target"));

const step = union(
  [
    object({ view: oneOf(STANDARD, "to this standard view of the design (view.frame says which way it faces), with the target, the distance and the projection kept"), pivot }),
    object({ look_from: union([point3("a direction in the world"), targetSchema], `a vector [x, y, z] or ${TARGET_WORDS}`, "to look from this direction at the target, turned the shortest way"), pivot }),
    object({ turn: oneOf(TURNS, "left, right, up, down: whoever looks goes that way round the target. clockwise, counterclockwise: the picture is turned. around: to the other side"), degrees: optional(number("above 0 to 180. Without it a quarter turn about the picture's own axis, so that four of them come back; with it left and right go about the design's top while the view is level, and up and down stay level")), pivot }),
    object({ level: literal(true, "the design's top up in the picture again, with the direction kept"), pivot }),
    object({ pan: object({ right: optional(number("mm the camera goes right in the picture")), up: optional(number("mm the camera goes up in the picture")) }) }),
    object({ zoom: number("0.05 to 20: 2 shows things twice as large"), anchor: optional(place("what keeps its place in the picture; default the target")) }),
    object({ target: place("the point to look at, the direction kept") }),
    object({ fit: union([literal("design"), array(targetOf("what to show all of"), { min: 1, max: 200 })], "\"design\" or a list of targets", "to show all of it from the present direction"), margin: optional(number("the share of the picture it fills, 0.1 to 1; default 0.85")) }),
    object({ distance: number("mm from the target, above 0") }),
    object({ fov: number("the perspective's vertical field of view in degrees, 0 (parallel) to 170; the distance is kept") }),
  ],
  "{view}, {look_from}, {turn, degrees?}, {level}, {pan}, {zoom, anchor?}, {target}, {fit}, {distance} or {fov}",
);
type Step = Infer<typeof step>;

const given = (c: Angles): OrbitCamera => ({ target: c.target, yaw: c.yaw / RAD, pitch: c.pitch / RAD, roll: (c.roll ?? 0) / RAD, distance: c.distance, perspective: Boolean(c.fov), ...(c.fov ? { fov: c.fov / RAD } : {}) });
const clean = (v: number): number => Math.round(v * 1e6) / 1e6 + 0;
function told(c: OrbitCamera): Angles {
  const half = (d: number) => (d > 180 ? d - 360 : d), turn = clean(half(((((c.roll ?? 0) * RAD) % 360) + 360) % 360));
  return { target: c.target.map(clean) as unknown as Vec3, yaw: clean(half((((c.yaw * RAD) % 360) + 360) % 360)), pitch: clean(c.pitch * RAD), ...(turn ? { roll: turn } : {}), distance: clean(c.distance), ...(c.perspective && c.fov ? { fov: clean(c.fov * RAD) } : {}) };
}

export const viewNavigate = defineCommand({
  id: ID,
  effects: "read-only",
  summary: "Works out a camera in steps from another: a standard view, a turn by degrees, level, pan, zoom, orbit about a point, fit, perspective. For view.apply, screenshot and view.save; no view moves.",
  params: object({
    camera: optional(cameraOf("where to start; default the isometric view of the whole design")),
    saved: optional(text(200, "start from this saved view, where it is now; instead of `camera`")),
    steps: array(step, { min: 1, max: 100 }, "taken in order, each from where the one before it led"),
    aspect: optional(number("the picture's width over its height, for `fit`; default 1.6")),
  }),
  result: object({
    revision: integer("the design's revision it was worked out on"),
    camera: anglesSchema,
    eye: point3("where it looks from"),
    looks: point3("the direction it looks in, unit long"),
    up: point3("what is up in the picture"),
    right: point3("what is to the right in the picture"),
    level: flag("whether the design's top is up in the picture"),
    height_mm: number("how much the picture shows from bottom to top at the target's depth"),
    path: array(anglesSchema, {}, "the camera after each step"),
  }),
  supported: [
    "the standard views of the design's own frame (view.frame): {view: \"front\"}, \"back\", \"left\", \"right\", \"top\", \"bottom\", \"isometric\"",
    "an orbit: {turn: \"left\", degrees: 30, pivot: [x, y, z]}; the same camera and steps give the same answer",
    "{fov: 35} for perspective, {fov: 0} for a parallel view, each at the distance there is",
  ],
  rejected: ["a stale saved view: what it was made to show has changed (view.list says how)", "pixels: `pan` is in mm, as no window is there to measure them in"],
  check: (p) => {
    if (p.camera !== undefined && p.saved !== undefined) return badParams(ID, "/saved", "absent with `camera`", p.saved);
    if (p.aspect !== undefined && !(p.aspect > 0)) return badParams(ID, "/aspect", "a number above 0", p.aspect);
    for (const [i, s] of p.steps.entries()) {
      const no = (k: string, expected: string, got: unknown) => badParams(ID, `/steps/${i}/${k}`, expected, got);
      if ("turn" in s && s.degrees !== undefined) {
        if (s.turn === "around") return no("degrees", "absent: `around` is half a turn", s.degrees);
        if (!(s.degrees > 0 && s.degrees <= 180)) return no("degrees", "above 0 and at most 180", s.degrees);
      }
      if ("zoom" in s && !(s.zoom >= 0.05 && s.zoom <= 20)) return no("zoom", "0.05 to 20", s.zoom);
      if ("pan" in s && s.pan.right === undefined && s.pan.up === undefined) return no("pan", "`right`, `up` or both", s.pan);
      if ("distance" in s && !(s.distance > 0)) return no("distance", "a length above 0", s.distance);
      if ("fov" in s && !(s.fov >= 0 && s.fov < 170)) return no("fov", "degrees, 0 (parallel) to 170", s.fov);
      if ("fit" in s && s.margin !== undefined && !(s.margin >= 0.1 && s.margin <= 1)) return no("margin", "0.1 to 1", s.margin);
    }
    return null;
  },
  read: (p, doc) => measured(ID, () => {
    const world = worldOf(doc), frame = doc.folded.viewFrame ?? WORLD_FRAME, aspect = p.aspect ?? 1.6;
    const whole = (): Box | null => [...world.bodies.values()].map((b) => doc.replayer.measurePlaced(b.own, b.world).bbox).reduce<Box | null>((a, b) => grow(a, b), null);
    let c: OrbitCamera;
    if (p.saved !== undefined) {
      const v = doc.folded.views?.get(p.saved);
      if (!v) return fail(withContext(badParams(ID, "/saved", "a saved view of the design (view.list)", p.saved), { views: [...(doc.folded.views?.keys() ?? [])] }));
      const row = viewRow(doc, world, v);
      if (row.status === "stale") return fail(withContext(badParams(ID, "/saved", "a view whose targets are as they were (view.list): this one is stale; give its `camera` to start there all the same", p.saved), { camera: row.camera, targets: row.targets }));
      c = given((row as { camera_now?: Angles }).camera_now ?? row.camera);
    } else if (p.camera) {
      const at = anglesOf(ID, "/camera", p.camera);
      if ("error" in at) return fail(at.error);
      c = given(at.camera);
    } else {
      const home = standardIn(DEFAULT_CAMERA, 6, doc.folded.viewFrame), box = whole();
      c = box ? fit(home, box.min, box.max, aspect) : home;
    }
    const point = (at: string, v: Vec3 | Infer<typeof targetSchema>): { readonly at: Vec3 } | { readonly error: ErrorBase } => (Array.isArray(v) ? { at: v as unknown as Vec3 } : lookAt(doc, world, ID, v as Infer<typeof targetSchema>, at));
    const next = (s: Step, at: string): OrbitCamera | { readonly error: ErrorBase } => {
      if ("pan" in s) {
        const { right, up } = axes(c);
        return { ...c, target: add(add(c.target, right, s.pan.right ?? 0), up, s.pan.up ?? 0) };
      }
      if ("target" in s) {
        const to = point(`${at}/target`, s.target);
        return "error" in to ? to : { ...c, target: to.at };
      }
      if ("distance" in s) return { ...c, distance: s.distance };
      if ("fov" in s) return drawnWith(c, s.fov / RAD);
      if ("zoom" in s) {
        const on = s.anchor === undefined ? { at: c.target } : point(`${at}/anchor`, s.anchor);
        return "error" in on ? on : zoomAt(c, 1 / s.zoom, on.at);
      }
      if ("fit" in s) {
        let box: Box | null = null;
        if (s.fit === "design") box = whole();
        else for (const [k, t] of s.fit.entries()) {
          const found = lookAt(doc, world, ID, t, `${at}/fit/${k}`);
          if ("error" in found) return found;
          box = grow(box, found.box);
        }
        return box ? fit(c, box.min, box.max, aspect, s.margin) : { error: badParams(ID, `${at}/fit`, "something to show: the design has no body yet", s.fit) };
      }
      const on = s.pivot === undefined ? null : point(`${at}/pivot`, s.pivot);
      if (on && "error" in on) return on;
      let to: OrbitCamera;
      if ("view" in s) to = standardIn(c, STANDARD.indexOf(s.view), doc.folded.viewFrame);
      else if ("turn" in s) to = turnedBy(c, s.turn, s.degrees, frame);
      else if ("level" in s) to = levelFrom(c, axes(c).back, frame);
      else {
        const way = directionOf(doc, world, ID, s.look_from, `${at}/look_from`);
        if ("error" in way) return way;
        const along = way.way.filter((v) => Math.abs(v) > 1e-9).length === 1;
        to = doc.folded.viewFrame && isLevel(c, frame) ? levelFrom(c, way.way, frame) : turnedTo(c, way.way, along);
      }
      return on ? keeping(c, to, on.at) : to;
    };
    const path: Angles[] = [];
    for (const [i, s] of p.steps.entries()) {
      const to = next(s, `/steps/${i}`);
      if ("error" in to) return fail(withContext(to.error, { step: i }));
      if (!to.target.every((v) => Math.abs(v) <= 1e7)) return fail(badParams(ID, `/steps/${i}`, "a step that keeps the target within 10 km", s));
      path.push(told((c = to)));
    }
    const a = axes(c);
    return ok({ revision: doc.revision, camera: told(c), eye: plain(add(c.target, a.back, c.distance)), looks: plain(scale(a.back, -1)), up: plain(a.up), right: plain(a.right), level: isLevel(c, frame), height_mm: clean(2 * halfHeight(c)), path });
  }),
});
