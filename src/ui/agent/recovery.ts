// doc.recovery_list, doc.recover and doc.recovery_discard for an agent on the app's Agent access
// (src/ops/commands/recovery.ts): File › Recover Unsaved Designs… with the person at the page, who is asked before
// unsaved changes are replaced or kept ones deleted.

import type { CommandHandler, HandlerResult } from "../../mcp/tools.js";
import { confirmDiscard, discardCopies, lostCopies, placeName, recoverDesign } from "../autosave.js";

const refuse = (code: "BadParams" | "Conflict", what: string, recovery: string): HandlerResult => ({ structured: null, error: { code, what, recovery, sideEffects: "none", context: {} } });

const unknown = (id: unknown) => refuse("BadParams", `there is no design "${String(id)}" to recover`, "take an id from doc.recovery_list");

const list: CommandHandler = async () => ({
  structured: { designs: (await lostCopies()).map((c) => ({ id: c.id, name: c.name, path: placeName(c.place), saved_at: Math.floor(c.at / 1000), features: c.steps })) },
});

const recover: CommandHandler = async (params) => {
  const id = params["id"] as string;
  if (!(await lostCopies()).some((c) => c.id === id)) return unknown(id);
  const r = await recoverDesign(id, true);
  if (!r) return refuse("Conflict", "the user kept the design that is open", "ask the user before trying again");
  if ("error" in r) return refuse("Conflict", r.error, "the design that was open stays as it was; list the designs again");
  return { structured: { ...r, warnings: [...r.warnings] }, revision: r.revision };
};

const discard: CommandHandler = async (params) => {
  const { id, all } = params as { id?: string; all?: boolean };
  if ((id === undefined) === (all !== true)) return refuse("BadParams", "give either `id` or `all: true`", "take an id from doc.recovery_list");
  const lost = await lostCopies();
  const which = all ? lost : lost.filter((c) => c.id === id);
  if (!all && !which.length) return unknown(id);
  if (which.length && !confirmDiscard(which)) return refuse("Conflict", "the user kept the unsaved changes", "ask the user before trying again");
  await discardCopies(which.map((c) => c.id));
  return { structured: { discarded: which.length } };
};

/** The handlers for the file tool, beside the design links' (./designLinks.ts). */
export function appRecoveryHandlers(): Record<string, CommandHandler> {
  return { "doc.recovery_list": list, "doc.recover": recover, "doc.recovery_discard": discard };
}
