// The line type new curves are drawn in (ui-egui sketch_palette.rs mode, set_mode, toggle_construction, apply_mode): a
// drawing mode of the sketch being edited, Normal or Construction (Centerline and Infinite are upstream line types
// NuoCAD does not have yet). X or the toolbar's Construction with curves selected switches them; with nothing selected
// it switches the mode, and the Sketch Palette's Line Type buttons do both. Curves a CREATE tool draws in Construction
// mode become construction geometry. Upstream folds that into the drawing's own undo step; NuoCAD's drawing commands
// take no line type, so it is a second step (sketch.construction with `value: true`) right after the drawing.

import { create } from "zustand";
import { useStore } from "../store";

/** 0 normal, 1 construction (upstream's indices; 2 centerline and 3 infinite are not ported). */
export type LineType = 0 | 1;

/** The mode and the sketch it was set in: another sketch starts Normal (sketch_palette.rs mode). */
const useMode = create<{ mode: LineType; sketch: string | null }>()(() => ({ mode: 0, sketch: null }));

export function drawingLineType(): LineType {
  const { mode, sketch } = useMode.getState();
  return sketch !== null && sketch === useStore.getState().snapshot?.state.activeSketch ? mode : 0;
}

/** The mode as a React hook (the palette's buttons and the tool preview's dashes follow it). */
export function useDrawingLineType(): LineType {
  const active = useStore((s) => s.snapshot?.state.activeSketch ?? null);
  const { mode, sketch } = useMode();
  return sketch !== null && sketch === active ? mode : 0;
}

/** Switches the drawing line type, with upstream's status hint. */
export function setDrawingLineType(m: LineType): void {
  const s = useStore.getState();
  useMode.setState({ mode: m, sketch: s.snapshot?.state.activeSketch ?? null });
  s.say(m === 1 ? "Construction mode: new curves are construction geometry (X or the palette's Normal to leave)" : "Normal mode");
}

/** The selected curves of the open sketch. */
export function selectedCurves(): string[] {
  return useStore.getState().selection.flatMap((x) => (x.kind === "skcurve" ? [x.id] : []));
}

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

/** After a CREATE tool drew `curves`: in Construction mode they become construction geometry (apply_mode). */
export async function applyLineType(curves: readonly string[]): Promise<void> {
  if (drawingLineType() !== 1 || !curves.length) return;
  await useStore.getState().mutate({ op: "sketch.edit", command: "sketch.construction", params: { curves: [...curves], value: true } }, `draw ${curves.join(", ")} as construction`);
}
