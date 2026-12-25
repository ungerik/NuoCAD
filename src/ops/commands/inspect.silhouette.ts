// inspect.silhouette (upstream crates/engine/src/cmd/silhouette.rs at b01cd9515700fedc2f2bc2051b472dc93859d65e, MIT OR Apache-2.0, taken under MIT;
// see NOTICE and ATTRIBUTION.md): the bodies' outline seen from a standard view or a camera, as a tightly framed mask of
// run-length rows with its scale and placement (docs/plans/2026-12-18-agent-views.md, V5). For agents comparing the
// model with a picture; inspect.compare_picture compares it with one.
//
// Where NuoCAD differs:
// - The camera takes degrees, as every NuoCAD camera does (the view tools' `camera`); upstream's takes radians. `roll`
//   is taken too.
// - `bodies` defaults to every body: which bodies the user hid is the open tab's, which the runtime does not know
//   (upstream's default is the visible bodies).
// - The outline is of the display meshes the runtime draws (a chord of 0.01 mm, or 1/20,000 of a larger
//   body's size: displayTolerance, src/ops/replay.ts), as upstream's is of its body meshes.

import type { ErrorBase, Result } from "../errors.js";
import { clip, fail, ok, preview, unresolvedReference } from "../errors.js";
import { defineCommand, type ReadContext } from "../registry.js";
import { array, integer, number, object, oneOf, optional, point2, point3, text, union, type Infer, type Schema } from "../schema.js";
import { clean, outline, round4, spans, type Silhouette } from "../silhouette.js";

const ID = "inspect.silhouette";

/** The standard views an outline takes (upstream StandardView::parse, any case) and their yaw and pitch (radians,
 *  upstream StandardView::angles: the top and bottom views look straight down and up, where the viewport's stop just
 *  short of the pole). */
const OUTLINE_VIEWS: Readonly<Record<string, readonly [number, number]>> = (() => {
  const iso = [-Math.PI / 4, 0.6154797086703874] as const;
  return { front: [0, 0], back: [Math.PI, 0], left: [Math.PI / 2, 0], right: [-Math.PI / 2, 0], top: [0, Math.PI / 2], bottom: [0, -Math.PI / 2], iso, home: iso, isometric: iso };
})();
const VIEW_LIST = "front, back, left, right, top, bottom, iso (or home, isometric), any case";

/** A standard view's name, as upstream parses it. */
function viewName(description: string): Schema<string> {
  const base = text(32, description);
  const expected = `a standard view: ${VIEW_LIST}`;
  return { ...base, check: (v, at) => (typeof v === "string" && Object.hasOwn(OUTLINE_VIEWS, v.toLowerCase()) ? null : { pointer: at, expected, got: v }), json: () => ({ ...base.json(), description: `${description}: ${VIEW_LIST}` }) };
}

const DEG = Math.PI / 180;

/** The camera params inspect.silhouette and inspect.compare_picture share: a standard view or a camera, the bodies, and
 *  the mask's height. */
export const outlineParams = {
  view: optional(viewName("the standard view the outline is seen from (default front); not with camera")),
  camera: optional(
    object(
      {
        target: point3("the point looked at, mm"),
        yaw: number("degrees; 0 looks along +Y (the front view)"),
        pitch: number("degrees; 90 looks down (the top view)"),
        roll: optional(number("degrees")),
        distance: number("mm from the target, above 0"),
        fov: optional(number("the perspective's vertical field of view in degrees; 0 or absent: parallel")),
      },
      "look from this camera instead of a standard view, as the view tools take it (view.state gives the cameras)",
    ),
  ),
  bodies: optional(union([text(), array(text(), { max: 10_000 })], "a body's name or a list of them", "the bodies to outline, by name (default every body)")),
  rows: optional(integer("the outline's height in pixels (default 240, clamped to 16..1024)")),
} as const;

const params = object(outlineParams);
type OutlineParams = Infer<typeof params>;

const result = object({
  width: integer("the mask's width in pixels"),
  height: integer("the mask's height in pixels"),
  mm_per_px: number("the size of one pixel in mm, on both axes"),
  box_mm: array(point2(), { min: 2, max: 2 }, "the view-plane box the mask frames: [[u, v] lower left, [u, v] upper right] in mm along right and up"),
  right: point3("the view plane's right direction in the world"),
  up: point3("the view plane's up direction in the world"),
  projection: oneOf(["parallel", "perspective"] as const),
  bodies: integer("how many bodies were outlined"),
  triangles: integer("how many triangles were projected"),
  mask: array(array(array(integer(), { min: 2, max: 2 })), {}, "one list per pixel row from the top: the runs of covered pixels as [first, past-last] columns"),
});

/** A refusal of `id` with upstream's own words, user inputs clipped to the error limit. */
export function refused(id: string, pointer: string, what: string, expected: string, got?: unknown): ErrorBase {
  return {
    code: "BadParams",
    what: `${id}: ${what}`,
    recovery: "fix the arguments and retry; nothing was changed",
    sideEffects: "none",
    context: { id, pointer: clip(pointer), expected, ...(got !== undefined ? { got: preview(got) } : {}) },
  };
}

/** The outline the params ask for (upstream camera, rows, body_names and outline), or the refusal. */
export function outlineOf(id: string, p: OutlineParams, doc: ReadContext): Result<Silhouette> {
  if (p.view !== undefined && p.camera !== undefined) return fail(refused(id, "/camera", "give `view` or `camera`, not both", "absent when `view` is given", p.camera));
  let camera;
  if (p.camera) {
    const c = p.camera;
    const fov = (c.fov ?? 0) * DEG;
    // Upstream #34653: the angle is what to change, not the distance.
    if (c.distance > 0 && !(fov >= 0 && fov < Math.PI)) return fail(refused(id, "/camera/fov", "camera `fov` must be a number from 0 up to, but not including, 180 degrees (0 is orthographic)", "a number from 0 up to, but not including, 180", c.fov));
    if (!(c.distance > 0)) return fail(refused(id, "/camera", "the camera must be finite with a positive distance", "a finite camera with distance > 0", c));
    camera = { target: c.target, yaw: c.yaw * DEG, pitch: c.pitch * DEG, ...(c.roll ? { roll: c.roll * DEG } : {}), distance: c.distance, fov, perspective: fov > 0 };
  } else {
    const [yaw, pitch] = OUTLINE_VIEWS[(p.view ?? "front").toLowerCase()]!;
    camera = { target: [0, 0, 0] as const, yaw, pitch, distance: 200, fov: 0, perspective: false };
  }
  const rows = Math.min(Math.max(p.rows ?? 240, 16), 1024);
  const all = [...doc.state.bodies.keys()];
  const named = p.bodies === undefined ? null : typeof p.bodies === "string" ? [p.bodies] : p.bodies;
  const unknown = named?.find((n) => !doc.state.bodies.has(n));
  if (unknown !== undefined) return fail(unresolvedReference(unknown, unknown, all, "bodies"));
  const names = named ?? all;
  if (!names.length) return fail(refused(id, "/bodies", "nothing visible to outline", "at least one body in the design"));
  const meshes = names.map((n) => doc.replayer.outlineMesh(doc.state.bodies.get(n)!.body));
  const out = outline(meshes, camera, rows);
  return out.ok ? ok(out.value) : fail(refused(id, "/", out.what, "a valid view of the model"));
}

export type SilhouetteParams = Infer<typeof params>;
export type SilhouetteResult = Infer<typeof result>;

export const inspectSilhouette = defineCommand({
  id: ID,
  effects: "read-only",
  summary: "The bodies' outline seen from a standard view or a camera: a tightly framed mask of covered pixels as run-length rows, with its scale (mm per pixel), the view-plane box it frames and the plane's directions.",
  params,
  result,
  supported: [`view (${VIEW_LIST})`, "camera {target, yaw, pitch, roll?, distance, fov?} in degrees", "bodies (a name or names)", "rows (16 to 1024, clamped)"],
  rejected: ["camera in radians (NuoCAD's cameras take degrees)", "param_warnings (the warn parameter-check mode is not ported: bad params are refused)"],
  read: (p, doc) => {
    const r = outlineOf(ID, p, doc);
    if (!r.ok) return r;
    const s = r.value;
    return ok({
      width: s.width,
      height: s.height,
      mm_per_px: round4(s.mmPerPx),
      box_mm: [[round4(s.lo[0]), round4(s.lo[1])], [round4(s.hi[0]), round4(s.hi[1])]],
      right: [clean(s.right[0]), clean(s.right[1]), clean(s.right[2])],
      up: [clean(s.up[0]), clean(s.up[1]), clean(s.up[2])],
      projection: s.perspective ? "perspective" : "parallel",
      bodies: s.bodies,
      triangles: s.triangles,
      mask: Array.from({ length: s.height }, (_, row) => spans(s.mask, s.width, row)),
    } as SilhouetteResult);
  },
});
