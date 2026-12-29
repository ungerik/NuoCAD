// sketch.solver_report (NuoCAD's own): the file of the sketch solver's last crash. Nothing leaves the computer by itself
// (plugins/nuocad/PRIVACY.md): a person saves the file in the app (src/ui/solverReport.ts) or an agent through this read,
// and passes it on or not. It holds the sketch the solver was given and what it was doing, which is enough to crash the same
// build again (src/kernel/client/sketch.ts readReproduction).

import { fail, ok } from "../errors.js";
import { EXPORT_PATH, pathRefused } from "../exportPath.js";
import { defineCommand } from "../registry.js";
import { type Infer, integer, nullable, object, optional, string, text } from "../schema.js";

const result = object({
  crashes: integer("how often the solver crashed since NuoCAD started; it starts again by itself"),
  what: nullable(string("what happened at the last one, in a sentence; null when there was none")),
  file: nullable(string("the report file's text (JSON); null when there was none")),
});
export type SolverReport = Infer<typeof result>;

export const sketchSolverReport = defineCommand({
  id: "sketch.solver_report",
  own: true,
  effects: "read-only",
  summary: "The report file of the sketch solver's last crash: the sketch it was given and what it was doing, to report the fault with. NuoCAD sends it nowhere, and it holds the sketch: ask the user before passing it on.",
  params: object({ path: optional(nullable(text(1000, EXPORT_PATH))) }),
  result,
  supported: ["path through the `file` tool of a host that writes files (nuocad-mcp): a .json file inside its directory"],
  read: ({ path }, { solverCrash }) => path != null ? fail(pathRefused("sketch.solver_report", path)) : ok({ crashes: solverCrash?.count ?? 0, what: solverCrash?.what ?? null, file: solverCrash?.file ?? null }),
});
