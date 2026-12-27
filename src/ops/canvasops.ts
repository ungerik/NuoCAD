// Adapted from solidcraft crates/engine/src/cmd/sketch_canvas.rs and crates/engine/src/schema/canvas.rs at
// 0d753a903ace19a2d8c0ddee6f98d845df70b223 (MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md).
//
// The canvas commands' params and what each does to a canvas (docs/plans/2026-12-13-plan-scans.md, P3): canvas.insert,
// canvas.edit, canvas.frame_sketch, canvas.calibrate, canvas.straighten and canvas.delete. cadops.ts checks a call and
// appends it; replay.ts runs the same transitions here on every replay, so a canvas is whatever its steps leave it. A
// canvas step builds no geometry: it changes the canvases only. canvas.to_sketch (P5, canvasTrace.ts) is the exception:
// its params are checked here, but its step adds the curves it traced to a sketch and replays as a sketch edit.
//
// Where NuoCAD differs from upstream (each also in the port ledger's note): `path` names an image asset of the design
// (canvas.ts CANVAS_ASSET), never a file; `resolution` is refused, since the app draws an SVG into a PNG before it becomes
// an asset; `plane` is an origin plane, a body's flat face named by its step and role as sketch.create takes it
// (never a point on it; replay.ts finds the face again on every replay, so the canvas follows it) or an explicit plane
// (no construction plane yet), and `offset` a number; a canvas on a face without `at` or `center` is centred on a point
// inside the face, since a face reference has no picked point; a canvas is named by its canvas.insert step id or its name, and an anchor's sketch by its sketch.create step id
// or name (both recorded as step ids, so a rename never breaks them); an out-of-range angle or opacity (1e9 or more) is
// refused instead of ignored; points are [x, y] or {x, y}, recorded as [x, y].

import type { Frame, Vec2, Vec3 } from "../kernel/types.js";
import { MAX_ID_CHARS } from "../log/document.js";
import { MODEL_RANGE_MM } from "../sketch/model.js";
import { badParams, type ErrorBase } from "./errors.js";
import { NAMED_FRAMES, parseFacePlane, resolveFrame } from "./sketchplane.js";
import type { EntityRef } from "../log/document.js";
import { CANVAS_ASSET, canvasFrame, MAX_CANVAS_NUMBER, MAX_CANVAS_WIDTH, MIN_CANVAS_WIDTH, originPlaneName, straightenTurn, wrapAngle, type CanvasAnchor, type CanvasState, type ImageFormat } from "./canvas.js";
import { composeFrame, toLocal } from "../geom/frame.js";

export const CANVAS_KEYS = {
  "canvas.insert": ["angle", "at", "center", "flip", "frame", "name", "offset", "opacity", "path", "plane", "resolution", "width"],
  "canvas.edit": ["anchor", "angle", "canvas", "center", "flip", "locked", "name", "opacity", "visible", "width"],
  "canvas.frame_sketch": ["canvas", "name"],
  "canvas.calibrate": ["a", "b", "canvas", "distance"],
  "canvas.straighten": ["a", "angle", "b", "canvas"],
  "canvas.delete": ["canvas"],
  // Its step also records `sketch`, the sketch.create step id it adds to (cadops.ts traceCanvas, loadedParamsError).
  "canvas.to_sketch": ["at", "canvas", "keep_small_contours", "name", "regions", "resolution", "tolerance"],
} as const;
export type CanvasCommand = keyof typeof CANVAS_KEYS;

/** canvas.decal's keys (upstream CanvasDecalParams): canvas.insert's, with `face` for `plane`. It is no canvas step: a
 *  decal lands as a canvas.insert step on its face (cadops.ts insertDecal), as upstream's is a canvas on a face. */
export const DECAL_KEYS = ["angle", "at", "center", "face", "flip", "frame", "name", "offset", "opacity", "path", "resolution", "width"] as const;
/** The commands whose `path` names a canvas image: an asset of the design, which the MCP server makes of a file path
 *  given there (src/mcp/tools.ts repeats this set: src/lib/mcp.ts loads no op layer). */
export const IMAGE_PATH_COMMANDS: ReadonlySet<string> = new Set(["canvas.decal", ...Object.entries(CANVAS_KEYS).filter(([, keys]) => (keys as readonly string[]).includes("path")).map(([id]) => id)]);
/** Upstream's decal opacity (place: `if decal { 1.0 } else { 0.5 }`) and the start of its names. */
export const DEFAULT_DECAL_OPACITY = 1;
export const DECAL_NAME = "Decal";

export function isCanvasCommand(id: string): id is CanvasCommand {
  return Object.hasOwn(CANVAS_KEYS, id);
}

/** Upstream's insert default width (mm) and opacity. */
export const DEFAULT_CANVAS_WIDTH = 100;
export const DEFAULT_CANVAS_OPACITY = 0.5;
/** Upstream's bound on a path's length and an anchor's point id. */
const MAX_PATH_CHARS = 4096;
const MAX_POINT_ID = 256;

const given = (v: unknown) => v !== undefined && v !== null;
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const brief = (v: unknown) => (typeof v === "string" && v.length > 200 ? `${v.length} characters` : v);

/** A point [x, y] or {x, y} of finite numbers (upstream params::vec2), as [x, y]; null for anything else. */
export function point2(v: unknown): Vec2 | null {
  const xy = Array.isArray(v) ? (v.length === 2 ? v : null) : v !== null && typeof v === "object" && Object.keys(v).length === 2 ? [(v as Record<string, unknown>)["x"], (v as Record<string, unknown>)["y"]] : null;
  return xy && finite(xy[0]) && finite(xy[1]) && Math.abs(xy[0]) <= MODEL_RANGE_MM && Math.abs(xy[1]) <= MODEL_RANGE_MM ? [xy[0], xy[1]] : null;
}

/** A point [x, y, z] of finite numbers within the model's range, or null. */
function point3(v: unknown): Vec3 | null {
  return Array.isArray(v) && v.length === 3 && v.every((x) => finite(x) && Math.abs(x) <= MODEL_RANGE_MM) ? [v[0], v[1], v[2]] : null;
}

/** A plane `{face: [x, y, z]}`: a face picked by a point on it (upstream sketch_face.rs's point form), which the call
 *  names a face by and the step records as `{face: {step, role}}` (cadops.ts insertCanvas); the point, or null. */
export function facePoint(plane: unknown): Vec3 | null {
  if (plane === null || typeof plane !== "object" || Array.isArray(plane) || Object.keys(plane).length !== 1) return null;
  return point3((plane as { face?: unknown }).face);
}

/** canvas.decal's `face` as canvas.insert's `plane` (upstream add_decal): a point [x, y, z] on the face is `{face: point}`,
 *  a face as sketch.create's plane takes it (`{face: {step, role}}`, or `{face: [x, y, z]}`) is used as it is; null for
 *  anything else. */
export function decalPlane(face: unknown): Record<string, unknown> | null {
  if (point3(face)) return { face };
  return parseFacePlane(face) || facePoint(face) ? (face as Record<string, unknown>) : null;
}

/** A canvas or sketch reference: its step id or its name. */
const refString = (v: unknown) => typeof v === "string" && v.length > 0 && v.length <= MAX_ID_CHARS;

/** Upstream anchor_param's checks of an anchor that is not null. */
function anchorError(id: string, v: unknown): ErrorBase | null {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return badParams(id, "/anchor", "null, or {sketch, bottom_left, bottom_right, top_left?}: the sketch and the points the image's corners follow", v);
  const a = v as Record<string, unknown>;
  for (const k of Object.keys(a)) if (!["sketch", "bottom_left", "bottom_right", "top_left"].includes(k)) return badParams(id, `/anchor/${brief(k)}`, "absent: an anchor takes sketch, bottom_left, bottom_right, top_left", a[k]);
  if (!refString(a["sketch"])) return badParams(id, "/anchor/sketch", "a sketch: its sketch.create step id or its name", a["sketch"]);
  for (const k of ["bottom_left", "bottom_right", "top_left"]) {
    if (k === "top_left" && !given(a[k])) continue;
    const p = a[k];
    if (!(typeof p === "string" && p.length > 0 && p.length <= MAX_POINT_ID)) return badParams(id, `/anchor/${k}`, "a point id in that sketch", p);
  }
  return null;
}

/** What is wrong with a canvas command's params beyond their keys (cadops.ts shapeError), or null. A key set to null is
 *  the key left out, except `anchor`, which null clears. */
export function canvasParamsError(id: CanvasCommand | "canvas.decal", p: Record<string, unknown>): ErrorBase | null {
  const width = (): ErrorBase | null => (given(p["width"]) && !(finite(p["width"]) && p["width"] > MIN_CANVAS_WIDTH && p["width"] < MAX_CANVAS_WIDTH) ? badParams(id, "/width", `a positive width in mm, above ${MIN_CANVAS_WIDTH} and below ${MAX_CANVAS_WIDTH}`, p["width"]) : null);
  const number = (k: string, what: string): ErrorBase | null => (given(p[k]) && !(finite(p[k]) && Math.abs(p[k]) < MAX_CANVAS_NUMBER) ? badParams(id, `/${k}`, `${what}, below ${MAX_CANVAS_NUMBER} in size`, p[k]) : null);
  const bool = (k: string): ErrorBase | null => (given(p[k]) && typeof p[k] !== "boolean" ? badParams(id, `/${k}`, "true or false", p[k]) : null);
  const canvas = (): ErrorBase | null => (refString(p["canvas"]) ? null : badParams(id, "/canvas", "a canvas: its canvas.insert step id or its name", p["canvas"]));
  const at2 = (k: string): ErrorBase | null => (given(p[k]) && !point2(p[k]) ? badParams(id, `/${k}`, `a point [x, y] in mm within ±${MODEL_RANGE_MM}`, p[k]) : null);
  const name = (blank: boolean): ErrorBase | null => {
    const n = p["name"];
    if (!given(n)) return null;
    return typeof n === "string" && n.length <= MAX_ID_CHARS && (blank || n.trim().length > 0) ? null : badParams(id, "/name", `a name of at most ${MAX_ID_CHARS} characters${blank ? "" : ", not blank"}`, brief(n));
  };
  switch (id) {
    case "canvas.decal": {
      const plane = decalPlane(p["face"]);
      if (!plane) return badParams(id, "/face", "a point [x, y, z] in mm on a flat face of a body (the image is centred there), or the face as sketch.create's plane takes it: {face: {step, role}} (or {step, index})", p["face"]);
      return canvasParamsError("canvas.insert", { ...p, face: null, plane });
    }
    case "canvas.insert": {
      const path = p["path"];
      if (!(typeof path === "string" && path.trim().length > 0 && path.length < MAX_PATH_CHARS && CANVAS_ASSET.test(path))) {
        return badParams(id, "/path", "an image asset of this design, assets/<sha256>.png or assets/<sha256>.jpg: put the image's bytes in first (the runtime's asset.add request, which names the asset; the MCP server does it for a file path)", brief(path));
      }
      if (given(p["resolution"])) return badParams(id, "/resolution", "absent: an SVG is drawn into a PNG by the app before it becomes an asset (src/ui/canvasSvg.ts); the core takes PNG and JPEG assets as they are", p["resolution"]);
      const plane = p["plane"];
      if (given(plane) && !originPlaneName(plane) && !parseFacePlane(plane) && !facePoint(plane)) {
        if (plane !== null && typeof plane === "object" && !Array.isArray(plane) && "face" in plane) return badParams(id, "/plane", "{face: {step, role}} (or {step, index}): a flat face of a body by the step that made it, as sketch.create takes it, or {face: [x, y, z]}: a point on a flat face (recorded as the face's step and role)", plane);
        if (typeof plane === "string") return badParams(id, "/plane", "XY, XZ or YZ (or Top, Front, Right; any case), {face: {step, role}}, {face: [x, y, z]} or {origin?, x_dir, y_dir}: a construction plane is not taken here yet", plane);
        const bad = plane === null || typeof plane !== "object" || Array.isArray(plane) || Object.keys(plane).some((k) => !["origin", "x_dir", "y_dir"].includes(k)) || (plane as Record<string, unknown>)["origin"] === null || !resolveFrame(plane);
        if (bad) return badParams(id, "/plane", "XY, XZ or YZ (or Top, Front, Right; any case), {face: {step, role}}, or {origin?, x_dir, y_dir}: two perpendicular directions [x, y, z] and an origin in mm", plane);
      }
      if (given(p["offset"]) && !(finite(p["offset"]) && Math.abs(p["offset"]) <= MODEL_RANGE_MM)) return badParams(id, "/offset", `a distance in mm along the plane's normal, within ±${MODEL_RANGE_MM}`, p["offset"]);
      if (given(p["at"]) && !point3(p["at"])) return badParams(id, "/at", `a point [x, y, z] in mm within ±${MODEL_RANGE_MM}`, p["at"]);
      const frame = p["frame"];
      if (given(frame) && frame !== true && frame !== false && frame !== "auto") return badParams(id, "/frame", "true, false or \"auto\"", frame);
      return at2("center") ?? width() ?? number("angle", "an angle in degrees") ?? number("opacity", "an opacity from 0 to 1 (clamped)") ?? bool("flip") ?? name(false);
    }
    case "canvas.edit":
      if (p["anchor"] !== undefined && p["anchor"] !== null) {
        const bad = anchorError(id, p["anchor"]);
        if (bad) return bad;
      }
      return canvas() ?? width() ?? at2("center") ?? number("angle", "an angle in degrees") ?? number("opacity", "an opacity from 0 to 1 (clamped)") ?? bool("flip") ?? bool("visible") ?? bool("locked") ?? name(true);
    case "canvas.frame_sketch":
      return canvas() ?? name(true);
    case "canvas.calibrate":
    case "canvas.straighten": {
      const bad = canvas();
      if (bad) return bad;
      for (const k of ["a", "b"]) if (!point2(p[k])) return badParams(id, `/${k}`, `a point [x, y] on the canvas's plane, in mm within ±${MODEL_RANGE_MM}`, p[k]);
      if (id === "canvas.calibrate") return finite(p["distance"]) && p["distance"] > 1e-9 && p["distance"] < MAX_CANVAS_NUMBER ? null : badParams(id, "/distance", `the points' true distance in mm, above 1e-9 and below ${MAX_CANVAS_NUMBER}`, p["distance"]);
      return number("angle", "a number of degrees");
    }
    case "canvas.delete":
      return canvas();
    case "canvas.to_sketch": {
      // Upstream region_params and pick: `canvas` absent or null is the last canvas.
      if (given(p["canvas"]) && !refString(p["canvas"])) return badParams(id, "/canvas", "a canvas: its canvas.insert step id or its name (absent: the last canvas)", p["canvas"]);
      if (given(p["tolerance"]) && !(finite(p["tolerance"]) && p["tolerance"] >= 0 && p["tolerance"] <= 100)) return badParams(id, "/tolerance", "a number from 0 to 100", p["tolerance"]);
      if (given(p["at"]) && !tracePoints(p["at"])) return badParams(id, "/at", `a point [x, y] on the canvas's plane in mm within ±${MODEL_RANGE_MM}, or a list of 1 to ${MAX_TRACE_REGIONS} such points`, Array.isArray(p["at"]) && p["at"].length > MAX_TRACE_REGIONS ? `${p["at"].length} points` : p["at"]);
      // Upstream region_params, keep_small_contours and resolution_params (0d753a90).
      if (given(p["regions"])) {
        if (given(p["at"]) || given(p["tolerance"])) return badParams(id, "/regions", "`regions` alone: it cannot be combined with `at` or `tolerance`", given(p["at"]) ? "at" : "tolerance");
        const r = p["regions"];
        if (!Array.isArray(r) || r.length === 0 || r.length > MAX_TRACE_REGIONS) return badParams(id, "/regions", `1 to ${MAX_TRACE_REGIONS} regions [{at: [x, y], tolerance: 0-100}, …]`, Array.isArray(r) ? `${r.length} regions` : r);
        for (const [i, q] of r.entries()) {
          const o = q !== null && typeof q === "object" && !Array.isArray(q) ? (q as Record<string, unknown>) : null;
          const extra = o ? Object.keys(o).find((k) => k !== "at" && k !== "tolerance") : undefined;
          if (!o || extra !== undefined) return badParams(id, `/regions/${i}${extra !== undefined ? `/${extra}` : ""}`, "a region {at: [x, y], tolerance: 0-100} and nothing else", extra ?? q);
          if (!point2(o["at"])) return badParams(id, `/regions/${i}/at`, `each region needs an \`at\` point [x, y] on the canvas's plane in mm within ±${MODEL_RANGE_MM}`, o["at"]);
          const t = o["tolerance"];
          if (!(finite(t) && t >= 0 && t <= 100)) return badParams(id, `/regions/${i}/tolerance`, "each region needs a `tolerance` number from 0 to 100", t);
        }
      }
      if (given(p["keep_small_contours"])) {
        if (typeof p["keep_small_contours"] !== "boolean") return badParams(id, "/keep_small_contours", "true or false", p["keep_small_contours"]);
        if (p["keep_small_contours"] && !given(p["regions"])) return badParams(id, "/keep_small_contours", "only with `regions`: `keep_small_contours` requires `regions`", true);
      }
      const res = p["resolution"];
      if (given(res) && !(Number.isInteger(res) && (res as number) >= 1 && (res as number) <= MAX_TRACE_RESOLUTION)) return badParams(id, "/resolution", `a whole number from 1 to ${MAX_TRACE_RESOLUTION} (the longest working side in pixels; default 512)`, res);
      return name(false);
    }
  }
}

/** The most points canvas.to_sketch's `at` and `regions` take (upstream MAX_REGIONS; canvasTrace.ts). */
export const MAX_TRACE_REGIONS = 64;
/** The largest working side canvas.to_sketch's `resolution` takes, in pixels (upstream: MAX_PIXELS, 40 megapixels). */
export const MAX_TRACE_RESOLUTION = 40_000_000;

/** canvas.to_sketch's `at`: one point [x, y] (or {x, y}), or a list of 1 to MAX_TRACE_REGIONS of them, as points; null
 *  for anything else. */
export function tracePoints(v: unknown): Vec2[] | null {
  const one = point2(v);
  if (one) return [one];
  if (!Array.isArray(v) || v.length === 0 || v.length > MAX_TRACE_REGIONS) return null;
  const out: Vec2[] = [];
  for (const q of v) {
    const xy = point2(q);
    if (!xy) return null;
    out.push(xy);
  }
  return out;
}

/** Upstream locked_reason. */
export function lockedReason(c: Pick<CanvasState, "name">): string {
  return `${c.name} is locked; unlock it first`;
}

/** Upstream refuse_anchored's reason. */
export function anchoredReason(c: Pick<CanvasState, "name">): string {
  return `${c.name} follows points of a sketch: change that sketch, or clear \`anchor\` first`;
}

/** What canvas.insert records it decided when it landed: the image's format, size as stored and EXIF orientation (left
 *  out when 1: a step recorded before orientations were read shows its image as stored, as upstream's older designs do),
 *  read from the asset then. */
export interface InsertDecision {
  readonly format: ImageFormat;
  readonly pixels: readonly [number, number];
  readonly orientation?: number;
}

function insertDecision(d: unknown): InsertDecision | null {
  if (d === null || typeof d !== "object") return null;
  const o = d as Record<string, unknown>;
  const px = o["pixels"];
  if ((o["format"] !== "png" && o["format"] !== "jpeg") || !Array.isArray(px) || px.length !== 2 || !px.every((x) => Number.isInteger(x) && (x as number) > 0)) return null;
  const or = o["orientation"];
  if (or !== undefined && !(Number.isInteger(or) && (or as number) >= 1 && (or as number) <= 8)) return null;
  return { format: o["format"], pixels: [px[0] as number, px[1] as number], ...(or !== undefined ? { orientation: or as number } : {}) };
}

function anchorOf(v: unknown): CanvasAnchor | null {
  if (v === null || typeof v !== "object" || anchorError("", v)) return null;
  const a = v as Record<string, string>;
  return { sketch: a["sketch"]!, bottom_left: a["bottom_left"]!, bottom_right: a["bottom_right"]!, ...(given(a["top_left"]) ? { top_left: a["top_left"] } : {}) };
}

/** Where a canvas on a face lies, as replay finds the face at the step's place in the log (replay.ts): the face's frame
 *  (sketchplane.ts faceFrame, as a sketch on that face gets) and a point inside the face, upstream's "picked point". */
export interface FaceBase {
  readonly frame: Frame;
  readonly at: Vec3;
  /** The face as replay found it (after a rebind that answered its conflict). */
  readonly ref?: EntityRef;
  /** The maker of the body the face is on. */
  readonly maker?: string;
}

/** Upstream place (canvas.insert): the canvas a canvas.insert step makes, or why it makes none. `names` are the
 *  canvases' names before it (for a name the step does not record: a hand-written log). A canvas on a face (`plane:
 *  {face}`) lies on `face`, which replay located; its centre is `center`, else `at`, else the point inside the face. */
export function placeCanvas(id: string, p: Readonly<Record<string, unknown>>, decided: unknown, names: ReadonlySet<string>, face?: FaceBase, compFrame?: Frame): CanvasState | { readonly error: string } {
  const bad = canvasParamsError("canvas.insert", { ...p, frame: null, resolution: null });
  if (bad) return { error: bad.what };
  // The call names the face it found at the point; a step that records the point (a hand-written log) names none.
  if (facePoint(p["plane"])) return { error: "canvas.insert records a face picked by a point as {face: {step, role}} when it lands, and this step has the point" };
  const image = insertDecision(decided);
  if (!image) return { error: "canvas.insert records the image's format and size in pixels when it lands, and this step has none" };
  const onFace = parseFacePlane(p["plane"]) !== null;
  if (onFace && !face) return { error: "a canvas on a face is placed where replay finds the face" };
  const origin = onFace ? null : originPlaneName(p["plane"] ?? "XY");
  const localBase = onFace ? face!.frame : origin ? NAMED_FRAMES[origin]! : resolveFrame(p["plane"])!;
  const base = !onFace && compFrame ? composeFrame(compFrame, localBase) : localBase;
  const frame = canvasFrame(base, origin, typeof p["offset"] === "number" ? p["offset"] : 0);
  const at = point3(p["at"]) ?? (onFace ? face!.at : null);
  const center = point2(p["center"]) ?? (at ? toLocal(frame, at) : [0, 0]);
  let name = typeof p["name"] === "string" ? p["name"] : "";
  if (!name) for (let n = 1; !name; n++) if (!names.has(`Canvas${n}`)) name = `Canvas${n}`;
  return {
    id,
    name,
    asset: p["path"] as string,
    format: image.format,
    pixels: image.pixels,
    orientation: image.orientation ?? 1,
    frame,
    center,
    width: typeof p["width"] === "number" ? p["width"] : DEFAULT_CANVAS_WIDTH,
    angle: ((typeof p["angle"] === "number" ? p["angle"] : 0) * Math.PI) / 180,
    opacity: Math.min(1, Math.max(0, typeof p["opacity"] === "number" ? p["opacity"] : DEFAULT_CANVAS_OPACITY)),
    flip: p["flip"] === true,
    visible: true,
    locked: false,
    anchor: null,
    ...(onFace && face!.maker !== undefined ? { on: face!.maker } : {}),
    // On the face itself, not on a plane offset from it, the picture is part of the body's look (upstream on_face).
    ...(onFace && !(typeof p["offset"] === "number" && p["offset"] !== 0) ? { face: { ...(face!.ref ?? parseFacePlane(p["plane"])!) } } : {}),
  };
}

/** Upstream edit_canvas on `c` (changed in place), its anchor already checked against its sketch when the step landed;
 *  the refusal's reason, or null. */
export function editCanvas(c: CanvasState, p: Readonly<Record<string, unknown>>): string | null {
  const anchor = p["anchor"] === undefined ? undefined : p["anchor"] === null ? null : anchorOf(p["anchor"]);
  if (p["anchor"] !== undefined && p["anchor"] !== null && !anchor) return "`anchor` must be null or {sketch, bottom_left, bottom_right, top_left?}";
  // Unlocking in the same call lets the other changes through.
  const moves = ["center", "width", "angle", "flip"].some((k) => given(p[k]));
  if ((moves || anchor !== undefined) && p["locked"] !== false && c.locked) return lockedReason(c);
  // Clearing the anchor in the same call lets its own placement through.
  const places = ["center", "width", "angle"].some((k) => given(p[k]));
  if (places && anchor !== null) {
    if (anchor !== undefined) return "give either `anchor` or `center`, `width` and `angle`: the anchor's sketch places the image";
    if (c.anchor) return anchoredReason(c);
  }
  if (typeof p["locked"] === "boolean") c.locked = p["locked"];
  if (anchor !== undefined) c.anchor = anchor;
  const center = point2(p["center"]);
  if (center) c.center = center;
  if (typeof p["width"] === "number") c.width = p["width"];
  if (typeof p["angle"] === "number") c.angle = (p["angle"] * Math.PI) / 180;
  if (typeof p["opacity"] === "number") c.opacity = Math.min(1, Math.max(0, p["opacity"]));
  if (typeof p["flip"] === "boolean") c.flip = p["flip"];
  if (typeof p["visible"] === "boolean") c.visible = p["visible"];
  if (typeof p["name"] === "string" && p["name"].trim()) c.name = p["name"];
  return null;
}

/** Upstream calibrate on `c`: scaled about `a` so that `a` and `b` are `distance` apart. */
export function calibrateCanvas(c: CanvasState, p: Readonly<Record<string, unknown>>): string | null {
  const a = point2(p["a"]), b = point2(p["b"]);
  if (!a || !b) return "`a` and `b` must be points [x,y]";
  const d = p["distance"];
  if (!(finite(d) && d > 1e-9)) return "`distance` must be positive";
  const now = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (now < 1e-9) return "the points must differ";
  if (c.locked) return lockedReason(c);
  if (c.anchor) return anchoredReason(c);
  const k = d / now;
  c.width *= k;
  c.center = [a[0] + (c.center[0] - a[0]) * k, a[1] + (c.center[1] - a[1]) * k];
  return null;
}

/** Upstream straighten on `c`: turned about `a`, the shorter way, so the line `a` to `b` takes the direction `angle`
 *  (degrees, default 0). The turn in radians, or the refusal's reason. */
export function straightenCanvas(c: CanvasState, p: Readonly<Record<string, unknown>>): { readonly turned: number } | { readonly error: string } {
  if (c.locked) return { error: lockedReason(c) };
  if (c.anchor) return { error: anchoredReason(c) };
  const a = point2(p["a"]), b = point2(p["b"]);
  if (!a || !b) return { error: "`a` and `b` must be points [x,y]" };
  const target = p["angle"] ?? 0;
  if (!(finite(target) && Math.abs(target) < MAX_CANVAS_NUMBER)) return { error: "`angle` must be a number of degrees" };
  if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-9) return { error: "the points must differ" };
  const turn = straightenTurn(Math.atan2(b[1] - a[1], b[0] - a[0]), (target * Math.PI) / 180);
  const sn = Math.sin(turn), cs = Math.cos(turn);
  const r: Vec2 = [c.center[0] - a[0], c.center[1] - a[1]];
  c.center = [a[0] + r[0] * cs - r[1] * sn, a[1] + r[0] * sn + r[1] * cs];
  c.angle = wrapAngle(c.angle + turn);
  return { turned: turn };
}

/** Frame Sketch as its step records it: the anchor it tied the canvas to when it landed (cadops.ts drew the rectangle
 *  as steps of their own, or found an outline). */
export function frameCanvas(c: CanvasState, decided: unknown): string | null {
  if (c.locked) return lockedReason(c);
  if (c.anchor) return `${c.name} already follows a sketch; clear its \`anchor\` with canvas.edit first`;
  const anchor = decided !== null && typeof decided === "object" ? anchorOf((decided as Record<string, unknown>)["anchor"]) : null;
  if (!anchor) return "canvas.frame_sketch records the anchor it made when it lands, and this step has none";
  c.anchor = anchor;
  return null;
}

/** A canvas step run on the canvases (replay): the canvases changed in place, or why the step fails. `turned` is
 *  Straighten's turn (radians). */
export function runCanvasStep(command: CanvasCommand, stepId: string, p: Readonly<Record<string, unknown>>, decided: unknown, canvases: Map<string, CanvasState>, face?: FaceBase, component?: string, compFrame?: Frame): { readonly error: string } | { readonly turned?: number } {
  if (command === "canvas.insert") {
    const placed = placeCanvas(stepId, p, decided, new Set([...canvases.values()].map((c) => c.name)), face, compFrame);
    if ("error" in placed) return placed;
    if (component) placed.component = component;
    canvases.set(stepId, placed);
    return {};
  }
  const key = p["canvas"];
  const c = typeof key === "string" ? canvases.get(key) : undefined;
  if (!c) return { error: typeof key === "string" ? `no canvas \`${key}\`` : "`canvas` must be an id or a name" };
  switch (command) {
    case "canvas.edit": {
      const why = editCanvas(c, p);
      return why ? { error: why } : {};
    }
    case "canvas.calibrate": {
      const why = calibrateCanvas(c, p);
      return why ? { error: why } : {};
    }
    case "canvas.straighten":
      return straightenCanvas(c, p);
    case "canvas.frame_sketch": {
      const why = frameCanvas(c, decided);
      return why ? { error: why } : {};
    }
    case "canvas.delete":
      if (c.locked) return { error: lockedReason(c) };
      canvases.delete(c.id);
      return {};
    case "canvas.to_sketch":
      // Replayed as a sketch edit (replay.ts): it changes no canvas.
      return {};
  }
}

/** A copy of a canvas a check may change. */
export function cloneCanvas(c: Readonly<CanvasState>): CanvasState {
  return { ...c, center: [c.center[0], c.center[1]], anchor: c.anchor ? { ...c.anchor } : null };
}
