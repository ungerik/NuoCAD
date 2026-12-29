// Help › Save Sketch Solver Report…: the file of the sketch solver's last crash (sketch.solver_report), saved where the
// person picks. It holds the sketch, so NuoCAD sends it nowhere: whoever saved it passes it on.

import type { SolverReport } from "../ops/commands/sketch.solver_report";
import { errorText } from "../util/error";
import { saveExport } from "./file";
import { useStore } from "./store";

export async function saveSolverReport(): Promise<void> {
  const { read, say } = useStore.getState();
  const r = await read("sketch.solver_report", {});
  if (!r.ok) return say(`Sketch solver report: ${r.error.what}`, true);
  const { file } = r.value as SolverReport;
  if (file === null) return say("The sketch solver has not crashed since NuoCAD started, so there is nothing to report");
  try {
    const saved = await saveExport("sketch-solver-report.json", new TextEncoder().encode(file), { description: "Sketch solver report", mime: "application/json", extensions: [".json"] });
    if (saved) say(`Saved ${saved.name}. It holds the sketch the solver crashed on; NuoCAD sent it nowhere`);
  } catch (e) {
    say(`Sketch solver report: ${errorText(e)}`, true);
  }
}
