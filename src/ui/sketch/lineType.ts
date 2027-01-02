// The line type new curves are drawn in (ui-egui sketch_palette.rs mode, set_mode, toggle_construction, apply_mode): a
// drawing mode of the sketch being edited, Normal or Construction (Centerline and Infinite are line types too,
// which so far only sketch.line_type gives). X or the toolbar's Construction with curves selected switches them; with nothing selected
// it switches the mode, and the Sketch Palette's Line Type buttons do both. Curves a CREATE tool draws in Construction
// mode are construction geometry in the drawing's own step (the drawing commands' `construction`; tools.ts draw), so
// one Undo takes the whole drawing away, as upstream's. So are the curves Project, Intersect and Include 3D Geometry
// make (reference.ts lineTypeParams, upstream 07fa5e4f1 #9945).
// Upstream read at solidcraft 578451de (ATTRIBUTION.md).

import { create } from "zustand";
import { useStore } from "../store";
import { reloadOnHotUpdate } from "../hot";

/** 0 normal, 1 construction (upstream's indices; 2 centerline and 3 infinite are not drawn with here). */
export type LineType = 0 | 1;

/** The mode and the sketch it was set in: another sketch starts Normal (sketch_palette.rs mode). */
const useMode = create<{ mode: LineType; sketch: string | null }>()(() => ({ mode: 0, sketch: null }));

export function drawingLineType(): LineType {
  const { mode, sketch } = useMode.getState();
  return sketch !== null && sketch === useStore.getState().snapshot?.state.activeSketch ? mode : 0;
}

/** Calls `fn` whenever the mode, or the sketch it was set in, changes; returns the unsubscribe (the session track). */
export function onDrawingLineType(fn: () => void): () => void {
  return useMode.subscribe(fn);
}

/** The mode as a React hook (the palette's buttons and the tool preview's dashes follow it). */
export function useDrawingLineType(): LineType {
  const active = useStore((s) => s.snapshot?.state.activeSketch ?? null);
  const { mode, sketch } = useMode();
  return sketch !== null && sketch === active ? mode : 0;
}

/** The drawing mode and the sketch it was set in, as they stand: a replay keeps the person's own to put back. */
export type DrawingMode = { readonly mode: LineType; readonly sketch: string | null };

export function drawingMode(): DrawingMode {
  return useMode.getState();
}

/** Puts a drawing mode in place without a status line: a replay showing the recorded one, or putting the person's back. */
export function setDrawingMode(m: DrawingMode): void {
  useMode.setState({ mode: m.mode, sketch: m.sketch });
}

/** Switches the drawing line type, with upstream's status hint. */
export function setDrawingLineType(m: LineType): void {
  const s = useStore.getState();
  useMode.setState({ mode: m, sketch: s.snapshot?.state.activeSketch ?? null });
  s.say(m === 1 ? "Construction mode: new curves are construction geometry (X or the palette's Normal to leave)" : "Normal mode");
}

/** The selected curves of the open sketch; a selected line midpoint stands for its line. */
export function selectedCurves(): string[] {
  return [...new Set(useStore.getState().selection.flatMap((x) => (x.kind === "skcurve" || x.kind === "skmid" ? [x.id] : [])))];
}

// Leaving the sketch ends its drawing mode: the sketch opened again later starts Normal (sketch_palette.rs mode).
useStore.subscribe((s, prev) => {
  if (prev.snapshot?.state.activeSketch && !s.snapshot?.state.activeSketch && useMode.getState().sketch !== null) useMode.setState({ mode: 0, sketch: null });
});

/** X / the toolbar's Construction (toggle_construction): switch the selected curves, or with nothing selected switch the
 *  drawing mode. */
export async function toggleConstruction(): Promise<void> {
  const s = useStore.getState();
  const curves = selectedCurves();
  if (!curves.length && s.snapshot?.state.activeSketch == null) return s.say("Construction mode is for drawing in a sketch: edit a sketch first");
  if (!curves.length) return setDrawingLineType(drawingLineType() === 1 ? 0 : 1);
  await s.mutate({ op: "sketch.edit", command: "sketch.construction", params: { curves } }, `switch ${curves.join(", ")} between normal and construction`);
}

/** A Line Type button: with curves selected it gives them that type; with none it sets the drawing mode. */
export async function chooseLineType(m: LineType): Promise<void> {
  const curves = selectedCurves();
  if (!curves.length) return setDrawingLineType(m);
  await useStore.getState().mutate({ op: "sketch.edit", command: "sketch.construction", params: { curves, value: m === 1 } }, `make ${curves.join(", ")} ${m === 1 ? "construction" : "normal"}`);
}

// It subscribes at load: a hot update reloads the page rather than subscribing twice (hot.ts).
reloadOnHotUpdate(import.meta.hot);
