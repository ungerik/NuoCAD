// What the canvas commands do in the app (docs/plans/2026-12-13-plan-scans.md, P4 and P5): Insert Canvas's file pick, the
// canvas a command acts on, the dialogs each opens, and the steps that need none (Show/Hide, Lock/Unlock, Rename, Frame
// Sketch, Canvas to Sketch, Delete), with the items of a canvas's context menu (ui-egui browser.rs:3587-3600 at 54dafd856a4c, in its order
// and with its disabled reasons, plus NuoCAD's Vectorize with Unlimited-SVG). Every change is a canvas step through the store, so Undo takes it back.

import { create } from "zustand";
import type { CanvasView } from "../ops/canvas";
import { canvasImage, isSvg } from "../ops/canvas";
import { newCalibrateDialog, newEditCanvasDialog, newInsertCanvasDialog, newStraightenDialog, newTraceDialog, useInsertCanvasSource } from "./dialogs/canvas";
import { ANCHORED_TIP, AssetCache, LOCKED_TIP } from "./canvases";
import type { MenuItem } from "./shell/Menu";
import { useStore } from "./store";

/** The asset names the viewport could not fetch (E_ASSET_MISSING: the file opened without them): their canvases are
 *  drawn as a placeholder and their browser rows say so. */
export const useMissingAssets = create<{ names: ReadonlySet<string> }>(() => ({ names: new Set() }));

/** The canvases' image bytes, fetched once per asset from the runtime. */
export const canvasAssets = new AssetCache(async (name) => {
  const r = await useStore.getState().asset(name);
  if (r.ok) return r.value;
  useMissingAssets.setState((m) => ({ names: new Set([...m.names, name]) }));
  return null;
});

/** A missing asset may come back: another design opened, or an image added. */
export function forgetMissingAssets(): void {
  canvasAssets.forgetMissing();
  if (useMissingAssets.getState().names.size) useMissingAssets.setState({ names: new Set() });
}

useStore.subscribe((s, prev) => {
  if (s.doc !== prev.doc) forgetMissingAssets();
});

/** The design's canvases as the snapshot lists them. */
export function canvasList(): readonly CanvasView[] {
  return useStore.getState().snapshot?.state.canvases ?? [];
}

export function canvasById(id: string): CanvasView | null {
  return canvasList().find((c) => c.id === id) ?? null;
}

/** The canvases selected (browser rows or viewport picks), in selection order. */
export function selectedCanvases(): CanvasView[] {
  return useStore.getState().selection.flatMap((x) => (x.kind === "canvas" ? [canvasById(x.id)].filter((c): c is CanvasView => c !== null) : []));
}

/** The canvas a command from the ribbon or the S box acts on: the last one picked, else the first (sketch_tools.rs:451). */
export function targetCanvas(): CanvasView | null {
  return selectedCanvases().at(-1) ?? canvasList()[0] ?? null;
}

/** Insert Canvas (sketch_tools.rs start_image_placement): asks for a PNG, JPEG or SVG image and opens the dialog for it,
 *  on the open sketch's plane when a sketch is open. Cancelled: nothing changes. */
export async function openInsertCanvas(): Promise<void> {
  const { pickFile } = await import("./file");
  const picked = await pickFile({ description: "Image", mime: "image/*", extensions: [".png", ".jpg", ".jpeg", ".svg"] });
  if (!picked) return;
  const s = useStore.getState();
  const svg = isSvg(picked.bytes);
  if (!svg) {
    const image = canvasImage(picked.bytes);
    if ("error" in image) return s.say(`Insert Canvas: ${picked.name}: ${image.error}`, true);
  } else if (picked.bytes[0] === 0x1f) return s.say(`Insert Canvas: ${picked.name}: a compressed SVG (SVGZ) cannot be inserted: save it as a plain SVG`, true);
  useInsertCanvasSource.setState({ file: picked.name, bytes: picked.bytes, image: null });
  s.openDialog(newInsertCanvasDialog(picked.name, svg, s.snapshot?.state.activeSketch != null));
}

/** Edit Canvas for a canvas: refused while it is locked (browser.rs:3526-3549). */
export function editCanvas(id: string): void {
  const s = useStore.getState();
  const v = canvasById(id);
  if (!v) return;
  if (v.locked) return s.say(`Edit Canvas: ${LOCKED_TIP}`, true);
  s.openDialog(newEditCanvasDialog(v));
}

/** Calibrate or Straighten for a canvas: refused while it is locked or follows a sketch. */
export function pickCanvasPoints(command: "canvas.calibrate" | "canvas.straighten", id: string): void {
  const s = useStore.getState();
  const v = canvasById(id);
  if (!v) return;
  const why = v.locked ? LOCKED_TIP : v.anchor ? ANCHORED_TIP : null;
  const name = command === "canvas.calibrate" ? "Calibrate" : "Straighten";
  if (why) return s.say(`${name}: ${why}`, true);
  s.openDialog(command === "canvas.calibrate" ? newCalibrateDialog(v) : newStraightenDialog(v));
}

/** Frame Sketch (browser.rs:3591): a rectangle around the image, in the open sketch or a new one, that places it. */
export async function frameCanvas(id: string): Promise<void> {
  const v = canvasById(id);
  if (!v) return;
  await useStore.getState().mutate({ op: "execute", id: "canvas.frame_sketch", params: { canvas: id } }, `frame ${v.name} in a sketch`);
}

/** Why the tracer cannot run now (upstream to_sketch refuses while a sketch is being edited), or null. */
export function traceDisabled(): string | null {
  return useStore.getState().snapshot?.state.activeSketch != null ? "finish the sketch being edited first" : null;
}

/** Canvas to Sketch (browser.rs:2976): the whole picture traced into a new sketch on the canvas, one step. */
export async function traceCanvas(id: string): Promise<void> {
  const s = useStore.getState();
  const v = canvasById(id);
  if (!v) return;
  const why = traceDisabled();
  if (why) return s.say(`Canvas to Sketch: ${why}`, true);
  await s.mutate({ op: "execute", id: "canvas.to_sketch", params: { canvas: id } }, `trace ${v.name} into a sketch`);
}

/** Trace Region (browser.rs:2977, ui.traceCanvasRegion): the card that takes clicks on the image, then traces there. */
export function traceRegion(id: string): void {
  const s = useStore.getState();
  const v = canvasById(id);
  if (!v) return;
  const why = traceDisabled();
  if (why) return s.say(`Trace Region: ${why}`, true);
  s.openDialog(newTraceDialog(v));
  s.say("Click the shape to trace on the image.");
}

/** Show/Hide (the browser's eye, upstream's V): canvas.edit `visible`, a step as upstream's is. */
export async function setCanvasVisible(id: string, visible: boolean): Promise<void> {
  const v = canvasById(id);
  if (!v) return;
  await useStore.getState().mutate({ op: "execute", id: "canvas.edit", params: { canvas: id, visible } }, `${visible ? "show" : "hide"} ${v.name}`);
}

/** Lock or Unlock the canvases, one canvas.edit each, as one step (context_menu_browser.rs:266-277). */
export async function setCanvasesLocked(ids: readonly string[], locked: boolean): Promise<void> {
  const views = ids.map(canvasById).filter((v): v is CanvasView => v !== null && v.locked !== locked);
  if (!views.length) return;
  const intent = `${locked ? "lock" : "unlock"} ${views.map((v) => v.name).join(", ")}`;
  const steps = views.map((v) => ({ command: "canvas.edit", params: { canvas: v.id, locked } }));
  await useStore.getState().mutate(steps.length === 1 ? { op: "execute", id: "canvas.edit", params: steps[0]!.params } : { op: "batch", steps }, intent);
}

/** Rename (context_menu.rs:3317): canvas.edit `name`; a blank or unchanged name changes nothing. */
export async function renameCanvas(id: string, name: string): Promise<void> {
  const v = canvasById(id);
  const n = name.trim();
  if (!v || !n || n === v.name) return;
  await useStore.getState().mutate({ op: "execute", id: "canvas.edit", params: { canvas: id, name: n } }, `rename ${v.name} to ${n}`);
}

/** Delete the canvases, the locked ones left out (browser.rs: the picked canvases minus locked ones), as one step. */
export async function deleteCanvases(ids: readonly string[]): Promise<void> {
  const s = useStore.getState();
  const views = ids.map(canvasById).filter((v): v is CanvasView => v !== null);
  const free = views.filter((v) => !v.locked);
  if (!free.length) return views.length ? s.say(`Delete: ${LOCKED_TIP}`, true) : undefined;
  s.select(null);
  const intent = `delete ${free.map((v) => v.name).join(", ")}`;
  const steps = free.map((v) => ({ command: "canvas.delete", params: { canvas: v.id } }));
  await s.mutate(steps.length === 1 ? { op: "execute", id: "canvas.delete", params: steps[0]!.params } : { op: "batch", steps }, intent);
}

/** The Rename request a browser row answers (it shows its name in a field): the canvas, or null. */
export const useCanvasRename = create<{ id: string | null }>(() => ({ id: null }));

/** A canvas's context menu (browser.rs:3587-3600), for `v` and the canvases picked with it. */
export function canvasMenuItems(v: CanvasView): MenuItem[] {
  const picked = selectedCanvases();
  const group = picked.some((c) => c.id === v.id) ? picked : [v];
  const moves = v.locked ? LOCKED_TIP : v.anchor ? ANCHORED_TIP : null;
  const deletable = group.filter((c) => !c.locked);
  const lock = !v.locked;
  return [
    { label: "Edit Canvas", icon: "canvas", disabled: v.locked ? LOCKED_TIP : null, run: () => editCanvas(v.id) },
    { label: "Calibrate", icon: "measure", disabled: moves, run: () => pickCanvasPoints("canvas.calibrate", v.id) },
    { label: "Straighten", icon: "canvas", disabled: moves, run: () => pickCanvasPoints("canvas.straighten", v.id) },
    { label: "Frame Sketch", icon: "canvas", disabled: moves, run: () => void frameCanvas(v.id) },
    // Never greyed, as upstream's: while a sketch is open they say why they do not run.
    { label: "Canvas to Sketch", icon: "canvas", run: () => void traceCanvas(v.id) },
    { label: "Trace Region...", icon: "canvas", run: () => traceRegion(v.id) },
    // NuoCAD's own (plan P6): the picture redrawn by Unlimited-SVG, through Preferences › Compute's provider, into Insert SVG.
    { label: "Vectorize with Unlimited-SVG...", icon: "canvas", run: () => void import("./vectorize").then((m) => m.vectorizeCanvas(v.id)) },
    "sep",
    { label: "Delete", icon: "delete", key: "Del", disabled: deletable.length ? null : LOCKED_TIP, run: () => void deleteCanvases(deletable.map((c) => c.id)) },
    { label: "Rename", icon: "rename", key: "F2", run: () => useCanvasRename.setState({ id: v.id }) },
    { label: lock ? "Lock" : "Unlock", icon: "ground", run: () => void setCanvasesLocked(group.map((c) => c.id), lock) },
    "sep",
    { label: v.visible ? "Hide" : "Show", icon: "eye", key: "V", run: () => void setCanvasVisible(v.id, !v.visible) },
  ];
}
