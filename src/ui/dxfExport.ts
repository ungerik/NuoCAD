// Export DXF… on a sketch (upstream crates/ui-egui/src/context_menu.rs "ui.exportDxf" at 578451de): the sketch as DXF,
// saved where the person picks, named after the sketch. The text is the core's (src/sketch/dxf.ts, the same function
// ops.sketch.exportDxf answers with), made here from the snapshot's solved sketch so no worker round trip is needed. The
// file it saves leaves an evidence record with the design (src/project/evidence.ts), as every export does.

import { exportGateError } from "../ops/dxfops";
import { sketchDxf } from "../sketch/dxf";
import { asModel } from "../sketch/geom";
import { useStore } from "./store";
import { confirmUnmet, recordExport, saveExport } from "./file";
import { isUnmet } from "../ops/requirements";
import { evidenceFile } from "../project/evidence";
import { errorText } from "../util/error";

/** Saves sketch `step` (its sketch.create step id) as `<name>.dxf`. */
export async function exportSketchDxf(step: string, name: string): Promise<void> {
  const s = useStore.getState();
  const view = s.snapshot?.sketches.find((k) => k.stepId === step);
  if (!view) return s.say("Export DXF: that sketch did not build", true);
  const gate = s.snapshot ? exportGateError(s.snapshot.state.steps) : null;
  if (gate) return s.say(`Export DXF: ${gate.what.replace(/^.*? is not available: /, "")}`, true);
  // Requirements not met: the person decides (the plan's Q3); nothing is awaited before the picker.
  const requirements = s.snapshot?.state.requirement_rows ?? [];
  const unmet = requirements.filter((r) => isUnmet(r.status));
  if (unmet.length && !confirmUnmet("Export DXF", unmet)) return s.say("Export DXF: not exported, requirements are not met (the Requirements list says which)", true);
  let text: string;
  try {
    text = sketchDxf(asModel(view)).dxf;
  } catch (e) {
    return s.say(`Export DXF: ${errorText(e)}`, true);
  }
  const file = `${name.replace(/[\\/:*?"<>|]+/g, "_") || "sketch"}.dxf`;
  const bytes = new TextEncoder().encode(text);
  // The revision the DXF was made from: the snapshot's, read before the picker waits on the person.
  const rev = s.snapshot?.state.revision ?? 0;
  let saved: Awaited<ReturnType<typeof saveExport>>;
  try {
    saved = await saveExport(file, bytes, { description: "DXF drawing", mime: "image/vnd.dxf", extensions: [".dxf"] });
  } catch (e) {
    return s.say(`Export DXF: ${errorText(e)}`, true);
  }
  if (saved === null) return; // cancelled
  const written = saved.name;
  // Every export leaves an evidence record with the design (src/project/evidence.ts).
  const rec = recordExport("sketch.export_dxf", { sketch: step, ...(unmet.length ? { proceed: true } : {}) }, rev, saved.design, [evidenceFile(written, bytes)], requirements);
  s.say("error" in rec ? `Exported ${name} to ${written}; ${rec.error}` : `Exported ${name} to ${written} (export record ${rec.id}, kept with the design when it is saved)`, "error" in rec);
}
