// Export DXF… on a sketch (upstream crates/ui-egui/src/context_menu.rs "ui.exportDxf" at 578451de): the sketch as DXF,
// saved where the person picks, named after the sketch. The text is the core's (src/sketch/dxf.ts, the same function
// ops.sketch.exportDxf answers with), made here from the snapshot's solved sketch so no worker round trip is needed.

import { exportGateError } from "../ops/dxfops";
import { sketchDxf } from "../sketch/dxf";
import { asModel } from "./sketch/geom";
import { useStore } from "./store";

type SaveWindow = {
  showSaveFilePicker?: (o: unknown) => Promise<{ name: string; createWritable(): Promise<{ write(d: string): Promise<void>; close(): Promise<void> }> }>;
};

/** Saves sketch `step` (its sketch.create step id) as `<name>.dxf`. */
export async function exportSketchDxf(step: string, name: string): Promise<void> {
  const s = useStore.getState();
  const view = s.snapshot?.sketches.find((k) => k.stepId === step);
  if (!view) return s.say("Export DXF: that sketch did not build", true);
  const gate = s.snapshot ? exportGateError(s.snapshot.state.steps) : null;
  if (gate) return s.say(`Export DXF: ${gate.what.replace(/^.*? is not available: /, "")}`, true);
  let text: string;
  try {
    text = sketchDxf(asModel(view)).dxf;
  } catch (e) {
    return s.say(`Export DXF: ${e instanceof Error ? e.message : String(e)}`, true);
  }
  const file = `${name.replace(/[\\/:*?"<>|]+/g, "_") || "sketch"}.dxf`;
  const w = globalThis as unknown as SaveWindow;
  if (w.showSaveFilePicker) {
    try {
      const h = await w.showSaveFilePicker({ suggestedName: file, types: [{ description: "DXF drawing", accept: { "image/vnd.dxf": [".dxf"] } }] });
      const out = await h.createWritable();
      await out.write(text);
      await out.close();
      return s.say(`Exported ${name} to ${h.name}`);
    } catch (e) {
      if (e instanceof Error && e.name === "AbortError") return;
      return s.say(`Export DXF: ${e instanceof Error ? e.message : String(e)}`, true);
    }
  }
  const url = URL.createObjectURL(new Blob([text], { type: "image/vnd.dxf" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = file;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  s.say(`Exported ${name} to ${file}`);
}
