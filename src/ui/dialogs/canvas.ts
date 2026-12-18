// The canvas dialogs' states and the calls they make (docs/plans/2026-12-13-plan-scans.md, P4), after upstream's
// canvas card (ui-egui browser_canvas.rs at 0d753a90: Edit, Calibrate and Straighten) and its image placement
// (sketch_tools.rs start_image_placement and the canvas.insert click, at 0d753a90):
//
// - INSERT CANVAS places with one click, as upstream's tool does: after the file pick (PNG, JPEG, or an SVG drawn into a
//   PNG at the Resolution asked, rasterizeSvg) a click on a flat body face (named by its step and role, as Create Sketch
//   takes it), on an origin plane (not one seen edge-on, #4717) or, while a sketch is open, anywhere on the sketch's
//   plane sends canvas.insert {path, plane, at}, with `frame` when "Frame the image in the sketch" is ticked (upstream's
//   palette option, kept as the unpaged preference frame_images_in_sketch). Upstream's defaults place it: 100 mm wide,
//   half opaque, centred where the click was. NuoCAD's own addition: the image is drawn under the pointer where a click
//   would place it (upstream lights the plane or face only). A placed image that is not framed opens the Edit card.
// - DECAL is the same card for canvas.decal (upstream's Decal tool, the same click): a click places the image on a flat
//   body face only (no origin plane, no sketch plane), opaque, as canvas.decal {path, face: {face}, at, frame?}.
// - EDIT CANVAS is upstream's live card: Center, Width, Angle, Opacity (a slider and a field), Flip, with NuoCAD's Name,
//   Visible and Locked; each change shows at once, and the card's changes land as one canvas.edit when it closes (Close,
//   Esc, another dialog or tool): one undo step per opening, as upstream collapses its live edits into one (see
//   editCardCommit). Ticking Follow frames the canvas at once (canvas.frame_sketch, with the changes so far, in one
//   step); unticking it frees the canvas with the other changes. Undo while the card holds changes drops them.
// - CALIBRATE and STRAIGHTEN take two points on the image (typed, or clicked: canvases.ts canvasHit, snapped to a sketch
//   point) and the true distance or the edge's direction, with upstream's defaults and hints.
// - TRACE REGION (P5; upstream's card with `trace`, browser_canvas.rs at 0d753a90) takes clicks on the image: a click
//   picks the region there alone, Ctrl/Cmd+click or Shift+click adds a region or removes the one picked there (at most
//   64), a row's Remove removes it; one Tolerance slider sets every region's tolerance, as upstream's (a maintainer
//   decision there, e7a621b5); OK (Trace) runs canvas.to_sketch with `regions`, each with that tolerance. It previews
//   each region and the outlines the trace would make (canvasTracePreview.ts, the core's tracer on the image's bytes).
//
// Each previews its result with the core's own transition (canvases.ts previewStep), so a locked or anchored canvas's
// refusal shows before anything lands. Pure apart from the stores; tests/ui-canvases.test.ts tests it.

import { create } from "zustand";
import type { Frame, Vec2, Vec3 } from "../../kernel/types";
import { canvasFrame, MAX_CANVAS_WIDTH, MIN_CANVAS_WIDTH, toLocal, type CanvasView, type ImageFormat } from "../../ops/canvas";
import { DEFAULT_CANVAS_OPACITY, DEFAULT_CANVAS_WIDTH, DEFAULT_DECAL_OPACITY, MAX_TRACE_REGIONS } from "../../ops/canvasops";
import { DEFAULT_TRACE_TOLERANCE, type TracePlacement } from "../../ops/canvasTrace";
import { NAMED_FRAMES } from "../../ops/sketchplane";
import { faceFrame } from "../../ops/sketchplane";
import type { OpCall } from "../../runtime/protocol";
import { MODEL_RANGE_MM } from "../../sketch/model";
import { DEFAULT_SIDE, MAX_SIDE, rasterizeSvg } from "../canvasSvg";
import { placedCorners, previewStep, type CanvasGhost } from "../canvases";
import { isMac } from "../prefs";
import { formatBare, parseAngle, parseLength } from "../sketch/snap";

export interface InsertCanvasState {
  readonly kind: "insertCanvas";
  /** The picked file's name. Its bytes are in useInsertCanvasSource, not here: a session track records every state of
   *  the dialog, and an image can be megabytes. */
  readonly file: string;
  /** The file is an SVG, drawn into a PNG before it becomes an asset (Resolution applies). */
  readonly svg: boolean;
  /** An SVG's longest side in pixels (upstream `resolution`: 1024 by default, at most 4096), as typed. */
  readonly resolution: string;
  /** Frame the image in the sketch (upstream's palette option; canvas.insert `frame`: "auto" with a sketch open, true
   *  otherwise). */
  readonly frame: boolean;
  /** The Decal tool's card: the click places canvas.decal on a face (absent in a track recorded before decals). */
  readonly decal?: boolean;
}

/** The image the Insert Canvas card places: PNG or JPEG bytes (an SVG's drawn at the Resolution), their format and
 *  size, and the key the viewport draws them under; or why there is none yet. */
export type InsertImage =
  | { readonly state: "ready"; readonly bytes: Uint8Array; readonly format: ImageFormat; readonly pixels: readonly [number, number]; readonly key: string; readonly side: number | null }
  | { readonly state: "drawing" }
  | { readonly state: "error"; readonly error: string };

export const useInsertCanvasSource = create<{ file: string | null; bytes: Uint8Array | null; image: InsertImage | null }>(() => ({ file: null, bytes: null, image: null }));

/** What draws an SVG into a PNG (canvasSvg.ts rasterizeSvg; a test without a browser's image decoder stands in). */
export const svgRasterizer: { draw: typeof rasterizeSvg } = { draw: rasterizeSvg };

/** The card for a picked image; `frame` is the kept preference; `decal`: the Decal tool's. */
export function newInsertCanvasDialog(file: string, svg: boolean, frame: boolean, decal = false): InsertCanvasState {
  return { kind: "insertCanvas", file, svg, resolution: String(DEFAULT_SIDE), frame, ...(decal ? { decal: true } : {}) };
}

/** The card's name in its title and messages: Insert Canvas, or Decal. */
export function insertCanvasTitle(d: Pick<InsertCanvasState, "decal">): string {
  return d.decal ? "Decal" : "Insert Canvas";
}

/** Where a click would place the image: canvas.insert's `plane` and `at`, the frame the image would lie in (for the
 *  image drawn under the pointer) and how the intent names it; or why the click cannot place it there. */
export type PlacementTarget = { readonly plane: unknown; readonly frame: Frame; readonly at: Vec3; readonly label: string } | { readonly refused: string };

/** Where a click would place the picked image now (the viewport fills it as the pointer moves), or null. */
export const useCanvasPlacement = create<{ target: PlacementTarget | null }>(() => ({ target: null }));

/** Upstream's hint while the card waits for the click (file_picker.rs image_placement), and the Decal tool's. */
export const PLACE_HINT = "Click a plane or face to place the canvas";
export const DECAL_HINT = "Click a face to place the decal";

/** An origin plane under the pointer: refused when the view shows it edge-on (|n·ray| ≤ 0.2 |ray|, sketch_tools.rs). */
export function placeOnPlane(name: "XY" | "XZ" | "YZ", at: Vec3, ray: Vec3): PlacementTarget {
  const n = NAMED_FRAMES[name]!.normal;
  if (Math.abs(n[0] * ray[0] + n[1] * ray[1] + n[2] * ray[2]) <= 0.2 * Math.hypot(...ray)) return { refused: `the ${name} plane is seen edge-on here: turn the view to place the canvas on it` };
  return { plane: name, frame: canvasFrame(NAMED_FRAMES[name]!, name, 0), at, label: `the ${name} plane` };
}

/** A body face under the pointer, by its step and role (null: its step names it by no role) and its normal (null: it is
 *  curved), the frame the core gives a canvas on it (sketchplane.ts faceFrame). */
export function placeOnFace(ref: { readonly step: string; readonly role: string } | null, label: string, normal: Vec3 | null, at: Vec3): PlacementTarget {
  if (!ref) return { refused: "this face has no stable reference yet (its step does not name it by a role)" };
  if (!normal) return { refused: "this face is curved: a canvas goes on a flat face or a plane" };
  return { plane: { face: ref }, frame: canvasFrame(faceFrame(at, normal), null, 0), at, label };
}

/** Empty space while a sketch is open: the sketch's plane, as an explicit plane (upstream). */
export function placeOnSketch(f: Frame, at: Vec3): PlacementTarget {
  return { plane: { origin: [...f.origin], x_dir: [...f.xDir], y_dir: [...f.yDir] }, frame: canvasFrame(f, null, 0), at, label: "the sketch's plane" };
}

/** canvas.insert's params for a click, without `path` (the asset's name, known once asset.add answers); a decal's
 *  (canvas.decal) name the face as `face`, the plane it lies on. */
export function insertCanvasParams(target: Extract<PlacementTarget, { plane: unknown }>, frame: boolean, sketchOpen: boolean, decal = false): Record<string, unknown> {
  return { [decal ? "face" : "plane"]: target.plane, at: [...target.at], ...(frame ? { frame: sketchOpen ? "auto" : true } : {}) };
}

/** The call the click sends once the image is an asset. */
export function insertCanvasCall(params: Record<string, unknown>, asset: string, decal = false): OpCall {
  return { op: "execute", id: decal ? "canvas.decal" : "canvas.insert", params: { path: asset, ...params } };
}

/** The intent the insert is logged with. */
export function insertCanvasIntent(file: string, label: string, decal = false): string {
  return `${decal ? "Decal" : "Insert Canvas"} ${file} on ${label}`;
}

/** The image under the pointer where a click would place it: upstream's defaults, centred on the point. */
export function placementGhost(target: PlacementTarget | null, image: InsertImage | null, decal = false): CanvasGhost | null {
  if (!target || "refused" in target || image?.state !== "ready") return null;
  const corners = placedCorners({ frame: target.frame, center: toLocal(target.frame, target.at), width: DEFAULT_CANVAS_WIDTH, angle: 0, flip: false, pixels: image.pixels });
  return { image: image.key, corners, opacity: decal ? DEFAULT_DECAL_OPACITY : DEFAULT_CANVAS_OPACITY };
}

/** The Resolution field (longest side, px), or null when it is not a whole number from 1 to MAX_SIDE. */
export function resolutionOf(d: Pick<InsertCanvasState, "resolution">): number | null {
  const v = Number(d.resolution.trim());
  return d.resolution.trim() && Number.isInteger(v) && v >= 1 && v <= MAX_SIDE ? v : null;
}

/** An opacity as typed: 0 to 1, or a percentage ("50%"). */
export function parseOpacity(text: string): number | null {
  const m = /^\s*([-+]?(?:\d+[.,]?\d*|[.,]\d+))\s*(%)?\s*$/.exec(text);
  if (!m) return null;
  const v = Number(m[1]!.replace(",", ".")) / (m[2] ? 100 : 1);
  return Number.isFinite(v) && v >= 0 && v <= 1 ? v : null;
}

/** The Edit card's placement fields, read; a string says what is wrong. */
function placement(d: Pick<EditCanvasState, "x" | "y" | "width" | "angle" | "opacity">): { center: Vec2; width: number; angle: number; opacity: number } | string {
  const x = parseLength(d.x), y = parseLength(d.y);
  if (x === null || y === null || Math.abs(x) > MODEL_RANGE_MM || Math.abs(y) > MODEL_RANGE_MM) return "the centre must be a number of mm";
  const width = parseLength(d.width);
  if (width === null || !(width > MIN_CANVAS_WIDTH && width < MAX_CANVAS_WIDTH)) return `the width must be above 0 and below ${MAX_CANVAS_WIDTH} mm`;
  const angle = parseAngle(d.angle);
  if (angle === null || Math.abs(angle) > 1e6) return "the angle must be a number of degrees";
  const opacity = parseOpacity(d.opacity);
  if (opacity === null) return "the opacity must be from 0 to 1 (or 0% to 100%)";
  return { center: [x, y], width, angle, opacity };
}

// ---- EDIT CANVAS ----------------------------------------------------------------------------------------------------

export interface EditCanvasState {
  readonly kind: "editCanvas";
  /** The canvas (its canvas.insert step id). */
  readonly canvas: string;
  readonly name: string;
  readonly x: string;
  readonly y: string;
  readonly width: string;
  readonly angle: string;
  readonly opacity: string;
  readonly flip: boolean;
  readonly visible: boolean;
  readonly locked: boolean;
  /** Follow a frame in the sketch (upstream's checkbox): on while anchored. */
  readonly follow: boolean;
}

/** The dialog for a canvas as it is now. */
export function newEditCanvasDialog(v: CanvasView): EditCanvasState {
  return {
    kind: "editCanvas",
    canvas: v.id,
    name: v.name,
    x: formatBare(v.center[0]),
    y: formatBare(v.center[1]),
    width: formatBare(v.width),
    angle: formatBare(v.angle),
    opacity: formatBare(v.opacity),
    flip: v.flip,
    visible: v.visible,
    locked: v.locked,
    follow: v.anchor !== null,
  };
}

/** Whether the Edit dialog's placement fields can change the canvas: not while it stays locked, nor while it follows a
 *  frame (its sketch places it). */
export function placementOpen(d: Pick<EditCanvasState, "locked" | "follow">): boolean {
  return !d.locked && !d.follow;
}

/** What the Edit card's fields change: canvas.edit with the keys that changed (null when none did), and whether Frame
 *  Sketch is asked for (Follow ticked on a free canvas); a string says what is wrong. */
export function editCanvasCalls(d: EditCanvasState, v: CanvasView): { readonly edit: Record<string, unknown> | null; readonly frame: boolean } | string {
  const p: Record<string, unknown> = {};
  const name = d.name.trim();
  if (!name) return "the name must not be blank";
  if (name !== v.name) p["name"] = name;
  if (placementOpen(d)) {
    const at = placement(d);
    if (typeof at === "string") return at;
    // A field left as shown keeps the canvas's own value (the field shows it rounded).
    if (d.x !== formatBare(v.center[0]) || d.y !== formatBare(v.center[1])) p["center"] = [d.x === formatBare(v.center[0]) ? v.center[0] : at.center[0], d.y === formatBare(v.center[1]) ? v.center[1] : at.center[1]];
    if (d.width !== formatBare(v.width)) p["width"] = at.width;
    if (d.angle !== formatBare(v.angle)) p["angle"] = at.angle;
  }
  const opacity = parseOpacity(d.opacity);
  if (opacity === null) return "the opacity must be from 0 to 1 (or 0% to 100%)";
  if (d.opacity !== formatBare(v.opacity)) p["opacity"] = opacity;
  if (d.flip !== v.flip) p["flip"] = d.flip;
  if (d.visible !== v.visible) p["visible"] = d.visible;
  if (d.locked !== v.locked) p["locked"] = d.locked;
  if (!d.follow && v.anchor) p["anchor"] = null;
  const frame = d.follow && !v.anchor;
  if (frame && d.locked) return "a locked canvas cannot follow a frame: untick Locked";
  return { edit: Object.keys(p).length ? { canvas: v.id, ...p } : null, frame };
}

/** The intent Edit Canvas is logged with: what changed. */
export function editCanvasIntent(name: string, edit: Record<string, unknown> | null, frame: boolean): string {
  const keys = Object.keys(edit ?? {}).filter((k) => k !== "canvas");
  const what = keys.map((k) => (k === "anchor" ? "stop following its frame" : k === "locked" ? (edit![k] ? "lock" : "unlock") : k === "visible" ? (edit![k] ? "show" : "hide") : `set ${k}`));
  if (frame) what.push("frame it in a sketch");
  return `Edit Canvas ${name}: ${what.join(", ") || "no change"}`;
}

/** What the Edit card shows: the calls its fields make so far, the canvas drawn as they would leave it (null: as it
 *  is), and what is wrong with them (a field, or the core's refusal by its own transition). */
export function editPreview(d: EditCanvasState, v: CanvasView): { readonly calls: ReturnType<typeof editCanvasCalls>; readonly ghost: CanvasGhost | null; readonly problem: string | null } {
  const calls = editCanvasCalls(d, v);
  if (typeof calls === "string") return { calls, ghost: null, problem: calls };
  if (!calls.edit) return { calls, ghost: null, problem: null };
  const r = previewStep(v, "canvas.edit", calls.edit);
  if ("error" in r) return { calls, ghost: null, problem: r.error };
  return { calls, ghost: { id: v.id, corners: r.corners, opacity: r.state.visible ? r.state.opacity : 0 }, problem: null };
}

/** Whether the Edit card holds changes not landed yet (Undo drops them instead of undoing a step). */
export function editPending(d: EditCanvasState, v: CanvasView): boolean {
  const calls = editCanvasCalls(d, v);
  return typeof calls === "string" || calls.edit !== null;
}

/**
 * What the Edit card lands when it closes: its changes as one canvas.edit (one undo step per opening, as upstream folds
 * its live edits into one undo entry), null when there are none, or why they cannot land (a field that is no value, or
 * the core's refusal: the card was open on it). Upstream sends each change at once and collapses the undo stack to one
 * entry; NuoCAD's log is append-only with no client-joinable undo unit, so the card previews with the core's own
 * transition and sends once.
 */
export function editCardCommit(d: EditCanvasState, v: CanvasView): { readonly call: OpCall; readonly intent: string } | { readonly error: string } | null {
  const { calls, problem } = editPreview(d, v);
  if (problem) return { error: problem };
  if (typeof calls === "string" || !calls.edit) return null;
  return { call: { op: "execute", id: "canvas.edit", params: calls.edit }, intent: editCanvasIntent(v.name, calls.edit, false) };
}

/** Ticking Follow on a free canvas (upstream runs canvas.frame_sketch at once): the card's changes so far and the frame,
 *  as one step; or why it cannot. */
export function followCall(d: EditCanvasState, v: CanvasView): { readonly call: OpCall; readonly intent: string } | string {
  if (d.locked) return "a locked canvas cannot follow a frame: untick Locked";
  const calls = editCanvasCalls({ ...d, follow: false }, v);
  if (typeof calls === "string") return calls;
  const frame = { command: "canvas.frame_sketch", params: { canvas: v.id } };
  const call: OpCall = calls.edit ? { op: "batch", steps: [{ command: "canvas.edit", params: calls.edit }, frame] } : { op: "execute", id: frame.command, params: frame.params };
  return { call, intent: editCanvasIntent(v.name, calls.edit, true) };
}

/** A drag of the card's canvas in the viewport: its Center fields moved there. */
export function editCardMoved(center: Vec2): Pick<EditCanvasState, "x" | "y"> {
  return { x: formatBare(center[0]), y: formatBare(center[1]) };
}

/** The centre the card's fields give (a drag starts from it), or null while they are no numbers. */
export function editCardCenter(d: Pick<EditCanvasState, "x" | "y">): Vec2 | null {
  const x = parseLength(d.x), y = parseLength(d.y);
  return x === null || y === null ? null : [x, y];
}

// ---- CALIBRATE and STRAIGHTEN ---------------------------------------------------------------------------------------

export interface CanvasPointsState {
  /** The canvas (its canvas.insert step id). */
  readonly canvas: string;
  /** Point A and Point B on the canvas's plane (mm), as typed or picked. */
  readonly a: readonly [string, string];
  readonly b: readonly [string, string];
  /** Which point the next click fills: they alternate (browser_canvas.rs). */
  readonly next: "a" | "b";
  /** How many clicks were taken, for the hints. */
  readonly picked: number;
}

export interface CalibrateCanvasState extends CanvasPointsState {
  readonly kind: "calibrateCanvas";
  /** The true distance between A and B, as typed. */
  readonly distance: string;
}

export interface StraightenCanvasState extends CanvasPointsState {
  readonly kind: "straightenCanvas";
  /** Upstream's Edge direction: Horizontal (0°), Vertical (90°) or a typed Angle. */
  readonly direction: "horizontal" | "vertical" | "angle";
  readonly angle: string;
}

/** Upstream's default points: the middles of the image's left and right edges, on its plane (browser.rs:3640-3648). */
export function defaultPoints(v: Pick<CanvasView, "corners" | "plane">): { a: readonly [string, string]; b: readonly [string, string] } {
  const [bl, br, tr, tl] = v.corners.map((c) => toLocal(v.plane, c)) as [Vec2, Vec2, Vec2, Vec2];
  // The image's own left edge: a mirrored image's bottom-left corner is on the right (canvas.ts canvasCorners).
  const left: Vec2 = [(bl[0] + tl[0]) / 2, (bl[1] + tl[1]) / 2], right: Vec2 = [(br[0] + tr[0]) / 2, (br[1] + tr[1]) / 2];
  const text = (p: Vec2) => [formatBare(p[0]), formatBare(p[1])] as const;
  return { a: text(left), b: text(right) };
}

export function newCalibrateDialog(v: CanvasView): CalibrateCanvasState {
  return { kind: "calibrateCanvas", canvas: v.id, ...defaultPoints(v), next: "a", picked: 0, distance: formatBare(v.width) };
}

export function newStraightenDialog(v: CanvasView): StraightenCanvasState {
  return { kind: "straightenCanvas", canvas: v.id, ...defaultPoints(v), next: "a", picked: 0, direction: "horizontal", angle: "0" };
}

/** A point field pair, read; null when either is not a number of mm. */
export function pointOf(p: readonly [string, string]): Vec2 | null {
  const x = parseLength(p[0]), y = parseLength(p[1]);
  return x === null || y === null || Math.abs(x) > MODEL_RANGE_MM || Math.abs(y) > MODEL_RANGE_MM ? null : [x, y];
}

/** A click (a point on the canvas's plane) into the point the dialog takes next; the next click takes the other one. */
export function takePoint<D extends CanvasPointsState>(d: D, at: Vec2): Partial<CanvasPointsState> {
  const text = [formatBare(at[0]), formatBare(at[1])] as const;
  return { [d.next]: text, next: d.next === "a" ? "b" : "a", picked: d.picked + 1 };
}

/** Upstream's hint for the point picks (browser_canvas.rs:1201-1207, 1421). */
export function pointsHint(d: CalibrateCanvasState | StraightenCanvasState): string {
  if (d.kind === "calibrateCanvas") {
    if (d.picked >= 2 && d.next === "a") return "Type the true distance between A and B, then press Calibrate (a click picks Point A again).";
    return `Click the image for Point ${d.next.toUpperCase()}, or type its coordinates.`;
  }
  if (d.picked >= 2 && d.next === "a") return "Choose Horizontal, Vertical or Angle for the edge, then press Straighten.";
  return d.next === "a" ? "Click the image at one end of an edge that should be straight, or type its coordinates." : "Click the other end of the edge, or type its coordinates.";
}

/** canvas.calibrate's params for the dialog, or what is wrong. */
export function calibrateParams(d: CalibrateCanvasState): Record<string, unknown> | string {
  const a = pointOf(d.a), b = pointOf(d.b);
  if (!a || !b) return "Point A and Point B must be numbers of mm";
  if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-9) return "Point A and Point B must differ";
  const distance = parseLength(d.distance);
  if (distance === null || !(distance > 1e-9) || distance >= 1e9) return "the distance must be a positive number of mm";
  return { canvas: d.canvas, a, b, distance };
}

/** canvas.straighten's params for the dialog, or what is wrong: `angle` 0 for Horizontal, 90 for Vertical. */
export function straightenParams(d: StraightenCanvasState): Record<string, unknown> | string {
  const a = pointOf(d.a), b = pointOf(d.b);
  if (!a || !b) return "Point A and Point B must be numbers of mm";
  if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-9) return "Point A and Point B must differ";
  const angle = d.direction === "horizontal" ? 0 : d.direction === "vertical" ? 90 : parseAngle(d.angle);
  if (angle === null || Math.abs(angle) > 360) return "the angle must be a number of degrees from -360 to 360";
  return { canvas: d.canvas, a, b, angle };
}

/** What the points dialog would land, drawn as the canvas's ghost; or the core's refusal. */
export function pointsPreview(d: CalibrateCanvasState | StraightenCanvasState, v: CanvasView): { readonly ghost: CanvasGhost } | { readonly error: string } {
  const params = d.kind === "calibrateCanvas" ? calibrateParams(d) : straightenParams(d);
  if (typeof params === "string") return { error: params };
  const r = previewStep(v, d.kind === "calibrateCanvas" ? "canvas.calibrate" : "canvas.straighten", params);
  return "error" in r ? r : { ghost: { id: v.id, corners: r.corners, opacity: v.opacity } };
}

/** The distance between the dialog's points now (mm), for Calibrate's "Now" row; null while they are not numbers. */
export function pointsDistance(d: CanvasPointsState): number | null {
  const a = pointOf(d.a), b = pointOf(d.b);
  return a && b ? Math.hypot(b[0] - a[0], b[1] - a[1]) : null;
}

/** The canvas a dialog works on, from the snapshot. */
export function canvasOf(canvases: readonly CanvasView[] | undefined, id: string): CanvasView | null {
  return canvases?.find((c) => c.id === id) ?? null;
}

/** A point of the canvas's plane in the world (for the pick markers). */
export function planeWorld(v: Pick<CanvasView, "plane">, p: Vec2): Vec3 {
  const f = v.plane;
  return [f.origin[0] + p[0] * f.xDir[0] + p[1] * f.yDir[0], f.origin[1] + p[0] * f.xDir[1] + p[1] * f.yDir[1], f.origin[2] + p[0] * f.xDir[2] + p[1] * f.yDir[2]];
}

// ---- TRACE REGION ---------------------------------------------------------------------------------------------------

export interface TraceCanvasState {
  readonly kind: "traceCanvas";
  /** The canvas (its canvas.insert step id). */
  readonly canvas: string;
  /** The regions picked, each by its point on the plane the image is traced into (its anchor sketch's while a frame
   *  places it), in mm, in the order picked. */
  readonly points: readonly (readonly [number, number])[];
  /** The tolerance every region takes, as typed (percent): upstream's one shared slider. */
  readonly tolerance: string;
  /** The region row highlighted (upstream `trace_state.active`): its overlay drawn stronger and on top. Null with none. */
  readonly active: number | null;
}

export function newTraceDialog(v: Pick<CanvasView, "id">): TraceCanvasState {
  return { kind: "traceCanvas", canvas: v.id, points: [], tolerance: String(DEFAULT_TRACE_TOLERANCE), active: null };
}

type TracePick = Pick<TraceCanvasState, "points" | "active">;

/** A plain click on the image (upstream browser_canvas.rs click without `add`): the region there alone. */
export function replaceTraceRegion(at: Vec2): TracePick {
  return { points: [[at[0], at[1]]], active: 0 };
}

/** The highlighted row once row `i` of `n` rows goes (upstream remove_region and compute_selection's toggle). */
function activeAfterRemoval(active: number | null, i: number, n: number): number | null {
  if (n <= 1) return null;
  const a = active ?? 0;
  return a > i ? a - 1 : Math.min(a, n - 2);
}

/** Ctrl/Cmd or Shift+click on the image (upstream compute_selection, Shift as NuoCAD's selection takes it: it toggles):
 *  `matched` is the region picked there already (canvasTracePreview.ts matchTraceRegion), which goes; else the region
 *  there is added and highlighted. Null when that would pass what canvas.to_sketch takes. */
export function toggleTraceRegion(d: Pick<TraceCanvasState, "points" | "active">, at: Vec2, matched: number | null): TracePick | null {
  if (matched !== null && matched >= 0 && matched < d.points.length) {
    return { points: d.points.filter((_, j) => j !== matched), active: activeAfterRemoval(d.active, matched, d.points.length) };
  }
  if (d.points.length >= MAX_TRACE_REGIONS) return null;
  return { points: [...d.points, [at[0], at[1]]], active: d.points.length };
}

/** A row's Remove (upstream remove_region): that region goes, the highlight stays on the row it was on. */
export function removeTraceRegion(d: Pick<TraceCanvasState, "points" | "active">, i: number): TracePick | null {
  if (!(i >= 0 && i < d.points.length)) return null;
  return { points: d.points.filter((_, j) => j !== i), active: activeAfterRemoval(d.active, i, d.points.length) };
}

/** The modifier key's name as the platform's keyboard says it (upstream chord_label_for_platform). */
const modifierKey = (mac: boolean) => (mac ? "Cmd" : "Ctrl");

/** Upstream's hint (browser.trace_empty_hint, browser.trace_regions_hint), with Shift as NuoCAD's selection takes it. */
export function traceHint(d: Pick<TraceCanvasState, "points">, mac = isMac()): string {
  const m = modifierKey(mac);
  if (!d.points.length) return `Click a shape to select the first region. ${m}+click adds or removes regions.`;
  return `${m}+click adds or removes a region, as Shift+click does; a plain click starts over.`;
}

/** The tolerance typed, or null when it is not a number from 0 to 100. */
export function traceTolerance(d: Pick<TraceCanvasState, "tolerance">): number | null {
  const t = Number(d.tolerance.trim().replace(/%$/, ""));
  return d.tolerance.trim() !== "" && Number.isFinite(t) && t >= 0 && t <= 100 ? t : null;
}

/** canvas.to_sketch's params for the dialog (upstream trace_params: `regions`, each with the shared tolerance), or what
 *  is wrong. */
export function traceParams(d: TraceCanvasState): Record<string, unknown> | string {
  if (!d.points.length) return "click the shape to trace on the image first";
  const tolerance = traceTolerance(d);
  if (tolerance === null) return "the tolerance must be a number from 0 to 100";
  return { canvas: d.canvas, regions: d.points.map((p) => ({ at: [p[0], p[1]], tolerance })) };
}

/** Where the core traces a canvas (cadops.ts traceCanvas): through its corners as drawn, on the plane it is drawn in. */
export function tracePlacement(v: Pick<CanvasView, "frame" | "corners">): TracePlacement {
  const [bl, br, tr, tl] = v.corners.map((c) => toLocal(v.frame, c)) as [Vec2, Vec2, Vec2, Vec2];
  return { kind: "frame", corners: [bl, br, tr, tl] };
}
