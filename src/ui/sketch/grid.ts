// The Sketch Grid (sketch_palette.rs shared_body and apply_grid_choice, lib.rs view.grid in a sketch, at upstream
// be9ecd4d0c, #28838): the open sketch's grid shown or hidden, saved onto the sketch via `sketch.options { grid }` (plan
// 2026-12-18-3d-sketches D9) and kept as the preference `sketch_grid_hidden` so a new sketch starts with the choice made
// last, in other designs and after a restart too. A sketch already there keeps its own.

import { prefs, setPref } from "../prefs";
import { useStore, type AppState } from "../store";

/** Whether `sketch`'s grid shows while it is open, in store state `s` (a selector). */
export function gridShownIn(s: Pick<AppState, "hiddenGrid" | "snapshot">, sketch: string): boolean {
  return !s.hiddenGrid.has(sketch) && !s.snapshot?.sketches.find((k) => k.stepId === sketch)?.options?.hide_grid;
}

/** Whether `sketch`'s grid shows while it is open. */
export function sketchGridShown(sketch: string): boolean {
  return gridShownIn(useStore.getState(), sketch);
}

/** The Sketch Palette's Sketch Grid box, or the Display menu's Grid in a sketch: the open sketch's grid shown or hidden,
 *  saved via `sketch.options` and kept as the preference for the next new sketch. Nothing open: nothing changes. */
export function chooseSketchGrid(shown: boolean): void {
  const sketch = useStore.getState().snapshot?.state.activeSketch;
  if (!sketch) return;
  const s = useStore.getState();
  const wasShown = gridShownIn(s, sketch);
  const hiddenOption = !!s.snapshot?.sketches.find((k) => k.stepId === sketch)?.options?.hide_grid;
  s.setSketchGrid(sketch, shown);
  setPref("sketch_grid_hidden", !shown);
  if (wasShown !== shown || shown === hiddenOption) {
    void s.mutate({ op: "sketch.edit", command: "sketch.options", params: { grid: shown, sketch } }, shown ? "show the sketch grid" : "hide the sketch grid");
  }
}

/** A sketch Create Sketch just made starts with the Sketch Grid choice made last. */
export function applyGridChoice(sketch: string): void {
  if (!prefs().sketch_grid_hidden) return;
  const s = useStore.getState();
  s.setSketchGrid(sketch, false);
  void s.mutate({ op: "sketch.edit", command: "sketch.options", params: { grid: false, sketch } }, "hide the sketch grid");
}
