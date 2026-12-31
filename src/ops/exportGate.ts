// What every export of the design checks before it writes (sketch.export_dxf, file.save_mesh, file.export_step).

import { exportGateError } from "./dxfops.js";
import { fail, ok, type Result } from "./errors.js";
import type { ReadContext } from "./registry.js";
import { requirementsGate, unmetRequirements, type UnmetRequirement } from "./requirements.js";

/** The refusal of export `id` while steps do not build, or requirements are not met and `proceed` is not given; else the
 *  requirements the file goes out with unmet, as the export's answer names them (none when all are met). */
export function exportGate(id: string, doc: Pick<ReadContext, "state" | "folded">, proceed: boolean): Result<{ requirements_unmet?: UnmetRequirement[] }> {
  const intents = new Map(doc.folded.steps.map((s) => [s.stepId, s.intent]));
  const refused = exportGateError(doc.state.steps.map((s) => ({ stepId: s.stepId, command: s.command, status: s.status, intent: intents.get(s.stepId) ?? "" })), id) ?? requirementsGate(id, doc.state.requirements, proceed);
  if (refused) return fail(refused);
  const unmet = unmetRequirements(doc.state.requirements);
  return ok(unmet.length ? { requirements_unmet: unmet } : {});
}
