// The Sketch Grid (sketch_palette.rs shared_body and apply_grid_choice, lib.rs view.grid in a sketch, at upstream
// be9ecd4d0c, #28838): the open sketch's grid shown or hidden, and that choice kept as the preference
// `sketch_grid_hidden`, so a new sketch starts with the choice made last, in other designs and after a restart too. A
// sketch already there keeps its own. Upstream keeps the choice in the sketch's saved options (sketch.options); NuoCAD has
// no such command yet and keeps it for the session, as it keeps Projected Geometries (store.ts hiddenProjected).

import { prefs, setPref } from "../prefs";
import { useStore } from "../store";

/** Whether `sketch`'s grid shows while it is open. */
export function sketchGridShown(sketch: string): boolean {
  return !useStore.getState().hiddenGrid.has(sketch);
}

/** The Sketch Palette's Sketch Grid box, or the Display menu's Grid in a sketch: the open sketch's grid shown or hidden,
 *  the choice kept for the next new sketch. Nothing open: nothing changes. */
export function chooseSketchGrid(shown: boolean): void {
  const sketch = useStore.getState().snapshot?.state.activeSketch;
  if (!sketch) return;
  useStore.getState().setSketchGrid(sketch, shown);
  setPref("sketch_grid_hidden", !shown);
}

/** A sketch Create Sketch just made starts with the Sketch Grid choice made last. */
export function applyGridChoice(sketch: string): void {
  if (prefs().sketch_grid_hidden) useStore.getState().setSketchGrid(sketch, false);
}
