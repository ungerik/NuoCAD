// What the canvas commands do in the app (docs/plans/2026-12-13-plan-scans.md, P4 and P5): Insert Canvas's file pick and
// the click that places the image (sketch_tools.rs at 0d753a90), the canvas a command acts on, the dialogs each opens,
// the Edit card's one step when it closes, and the steps that need none (Show/Hide, Lock/Unlock, Rename, Frame Sketch,
// Canvas to Sketch, Delete through selection.delete as upstream's delete.rs sends it), with the items of a canvas's
// context menu (ui-egui browser.rs:3587-3600 at 54dafd856a4c, in its order and with its disabled reasons, plus NuoCAD's
// Vectorize with Unlimited-SVG). Every change is a step through the store, so Undo takes it back.

import { create } from "zustand";
import type { CanvasView } from "../ops/canvas";
import { canvasImage, isSvg } from "../ops/canvas";
import { DECAL_HINT, editCardCommit, editPending, insertCanvasCall, insertCanvasIntent, insertCanvasParams, insertCanvasTitle, newCalibrateDialog, newEditCanvasDialog, newInsertCanvasDialog, newStraightenDialog, newTraceDialog, PLACE_HINT, useInsertCanvasSource, type PlacementTarget } from "./dialogs/canvas";
import { prefs } from "./prefs";
import { ANCHORED_TIP, AssetCache, LOCKED_TIP } from "./canvases";
import type { MenuItem } from "./shell/Menu";
import { useStore } from "./store";
import { reloadOnHotUpdate } from "./hot";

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

/** Insert Canvas, or Decal (sketch_tools.rs start_image_placement): asks for a PNG, JPEG or SVG image, then waits for
 *  the click that places it (placeCanvas). Cancelled: nothing changes. */
export async function openInsertCanvas(decal = false): Promise<void> {
  const { pickFile } = await import("./file");
  const picked = await pickFile({ description: "Image", mime: "image/*", extensions: [".png", ".jpg", ".jpeg", ".svg"] });
  if (!picked) return;
  const s = useStore.getState();
  const title = insertCanvasTitle({ decal });
  const svg = isSvg(picked.bytes);
  if (!svg) {
    const image = canvasImage(picked.bytes);
    if ("error" in image) return s.say(`${title}: ${picked.name}: ${image.error}`, true);
  } else if (picked.bytes[0] === 0x1f) return s.say(`${title}: ${picked.name}: a compressed SVG (SVGZ) cannot be inserted: save it as a plain SVG`, true);
  useInsertCanvasSource.setState({ file: picked.name, bytes: picked.bytes, image: null });
  s.openDialog(newInsertCanvasDialog(picked.name, svg, prefs().frame_images_in_sketch, decal));
  s.say(decal ? DECAL_HINT : PLACE_HINT);
}

/** The click that places the picked image (sketch_tools.rs, the canvas.insert click): the image becomes an asset, then
 *  canvas.insert {path, plane, at, frame?} lands, the canvas is selected, and a canvas no frame places opens the Edit
 *  card, as upstream's does. A click where it cannot go says why and keeps waiting. */
export async function placeCanvas(target: PlacementTarget): Promise<void> {
  const s = useStore.getState();
  const d = s.dialog;
  if (d?.kind !== "insertCanvas" || s.busy) return;
  const title = insertCanvasTitle(d);
  if ("refused" in target) return s.say(`${title}: ${target.refused}`, true);
  const image = useInsertCanvasSource.getState().image;
  if (image?.state !== "ready") return s.say(image?.state === "error" ? `${title}: ${image.error}` : `${title}: the image is still being drawn`, image?.state === "error");
  const gen = s.dialogGen;
  const added = await s.addAsset(image.bytes);
  if (useStore.getState().dialogGen !== gen) {
    // The card closed or changed while the image was added: its add is let go, as a refused call's is.
    if (added.ok) await s.dropAsset(added.value.asset);
    return;
  }
  if (!added.ok) return s.setDialogError(added.error.what);
  forgetMissingAssets();
  const decal = d.decal === true;
  const params = insertCanvasParams(target, d.frame, s.snapshot?.state.activeSketch != null, decal);
  const r = await s.mutate(insertCanvasCall(params, added.value.asset, decal), insertCanvasIntent(d.file, target.label, decal), s.designs);
  if (!r.ok) await s.dropAsset(added.value.asset);
  if (useStore.getState().dialogGen !== gen) return;
  if (!r.ok) return s.setDialogError(r.error.what);
  s.openDialog(null);
  const id = r.result.canvas;
  if (!id) return;
  s.select({ kind: "canvas", id });
  // A framed image is placed and sized by its rectangle's constraints, not the card (upstream).
  if (!(r.result as { frame?: unknown }).frame) editCanvas(id);
}

/** The Edit card's changes land as one canvas.edit when it closes, however it closes (Close, Esc, another dialog or
 *  tool): one undo step per opening. Not when its canvas went (an undo took it back) or another design opened. */
useStore.subscribe((s, prev) => {
  const d = prev.dialog;
  if (d?.kind !== "editCanvas" || (s.dialog?.kind === "editCanvas" && s.dialog.canvas === d.canvas) || s.doc !== prev.doc) return;
  const v = s.snapshot?.state.canvases.find((c) => c.id === d.canvas);
  if (!v) return;
  const commit = editCardCommit(d, v);
  if (!commit) return;
  if ("error" in commit) return s.say(`Edit Canvas ${v.name}: ${commit.error}: not applied`, true);
  void s.mutate(commit.call, commit.intent);
});

/** Undo while the Edit card holds changes: they are dropped (the fields show the canvas as it is) instead of a step
 *  being undone. Whether it dropped any. */
export function dropEditCardChanges(): boolean {
  const s = useStore.getState();
  const d = s.dialog;
  if (d?.kind !== "editCanvas") return false;
  const v = canvasById(d.canvas);
  if (!v || !editPending(d, v)) return false;
  s.patchDialog(newEditCanvasDialog(v));
  s.setDialogError(null);
  s.say(`Edit Canvas ${v.name}: changes dropped`);
  return true;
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

/** Delete with canvases selected: selection.delete with them, as upstream's delete.rs sends it (the canvases that still
 *  exist, with the lists it sends empty). The core deletes them as one step and keeps a locked one, saying why in
 *  `skipped`; with nothing left to delete it refuses. The status line says what went and what stayed. */
export async function deleteCanvases(ids: readonly string[]): Promise<void> {
  const s = useStore.getState();
  const views = ids.map(canvasById).filter((v): v is CanvasView => v !== null);
  if (!views.length) return;
  const free = views.filter((v) => !v.locked);
  const params = { canvases: views.map((v) => v.id), items: [], occurrences: [], joints: [], all_bodies: false, preserve_projection_link: true };
  const r = await s.mutate({ op: "execute", id: "selection.delete", params }, `delete ${(free.length ? free : views).map((v) => v.name).join(", ")}`);
  if (!r.ok) return;
  const gone = new Set((r.result.deleted_canvases ?? []) as readonly string[]);
  const after = useStore.getState();
  if (after.selection.some((q) => q.kind === "canvas" && gone.has(q.id))) after.select(null);
  const skipped = (r.result.skipped ?? []) as readonly string[];
  after.say(`deleted ${views.filter((v) => gone.has(v.id)).map((v) => v.name).join(", ")}${skipped.length ? `; ${skipped.join("; ")}` : ""}`);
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
    { label: "Delete", icon: "delete", key: "Del", disabled: deletable.length ? null : LOCKED_TIP, run: () => void deleteCanvases(group.map((c) => c.id)) },
    { label: "Rename", icon: "rename", key: "F2", run: () => useCanvasRename.setState({ id: v.id }) },
    { label: lock ? "Lock" : "Unlock", icon: "ground", run: () => void setCanvasesLocked(group.map((c) => c.id), lock) },
    "sep",
    { label: v.visible ? "Hide" : "Show", icon: "eye", key: "V", run: () => void setCanvasVisible(v.id, !v.visible) },
  ];
}

// It subscribes at load: a hot update reloads the page rather than subscribing twice (hot.ts).
reloadOnHotUpdate(import.meta.hot);
