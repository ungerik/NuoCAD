// The commands as the runtime protocol lists, describes and checks them (docs/plans/2026-11-22-mcp-library.md, "Commands
// listed across processes"): a server in another process than the runtime (an Electron main process beside the
// window's worker) asks for them instead of importing the registry, so commands an extension registers in the worker
// reach it too.
//
// The registry (src/ops/commands/) holds the reads so far; stage 2 of docs/plans/2026-11-21-agent-interface.md moves
// the mutating commands there. Until then a command the pilot implements but the registry does not hold is listed as
// mutating with its keys only (`registered: false`).

import { commandKeys, COMMAND_IDS, nearestCommand } from "../ops/cadops.js";
import { REGISTRY } from "../ops/commands/index.js";
import { OWN_BY_ID } from "../ops/own-commands.js";
import { matchesCommand } from "../ops/ids.js";
import { badParams, unknownCommand, type ErrorBase, type Result } from "../ops/errors.js";
import type { AnyCommandDef } from "../ops/registry.js";
import { toJsonSchema, validate } from "../ops/schema.js";
import { registryTakesExpressions, withExpressionsJson } from "../ops/exprFields.js";
import type { CommandDescription, CommandSummary } from "./protocol.js";

/** How many commands were registered (extensions included): a client keeps the list it got per count. */
export { registryCount } from "../ops/commands/index.js";

/** Every command id: the registry's, then the implemented ones it does not hold yet. */
function allIds(): string[] {
  return [...REGISTRY.keys(), ...[...COMMAND_IDS].filter((id) => !REGISTRY.has(id))];
}

function summaryOf(id: string): CommandSummary | null {
  const def = REGISTRY.get(id);
  if (def) return { id, effects: def.effects, summary: def.summary, signature: signatureOf(def) };
  const keys = commandKeys(id);
  // NuoCAD's own commands (src/ops/own-commands.ts) carry their sentence and schema, as the registry's do.
  const own = OWN_BY_ID.get(id);
  return keys ? { id, effects: "mutating", summary: own?.summary ?? "", signature: `${id}(${keys.join(", ")})` } : null;
}

function signatureOf(def: AnyCommandDef): string {
  const keys = Object.entries(def.params.properties).map(([k, s]) => (s.optional ? `${k}?` : k));
  return `${def.id}(${keys.join(", ")})`;
}

/** The commands matching `filter` (every command when absent), the registry's first. */
export function listCommandSummaries(filter?: readonly string[]): CommandSummary[] {
  return allIds()
    .filter((id) => !filter || matchesCommand(id, filter))
    .map((id) => summaryOf(id)!);
}

/** One command's description, or UnknownCommand naming the nearest id. */
export function describeCommand(id: unknown): Result<CommandDescription> {
  if (typeof id !== "string" || !id) return { ok: false, error: badParams("describe", "/id", "a command id from list_commands", id) };
  const summary = summaryOf(id);
  if (!summary) return { ok: false, error: unknownCommand(id, nearestCommand(id, allIds())) };
  const def = REGISTRY.get(id);
  if (def) {
    // A builder command's and a read's numbers also take an expression over the design's parameters (exprFields.ts).
    const params = toJsonSchema(def.params);
    return {
      ok: true,
      value: { ...summary, params: registryTakesExpressions(def) ? withExpressionsJson(params) : params, result: toJsonSchema(def.result), supported: [...(def.supported ?? [])], rejected: [...(def.rejected ?? [])], registered: true },
    };
  }
  const own = OWN_BY_ID.get(id);
  if (own) return { ok: true, value: { ...summary, params: own.paramsSchema, result: null, supported: [], rejected: [], registered: false } };
  const keys = commandKeys(id)!;
  const params = { type: "object", properties: Object.fromEntries(keys.map((k) => [k, {}])), additionalProperties: false };
  return { ok: true, value: { ...summary, params, result: null, supported: [], rejected: [], registered: false } };
}

/** Checks params against a command's definition without running it: the params as they would run, or the refusal
 *  validation or the definition's own rule gives. A command not in the registry yet is checked for its keys only. */
export function checkCommand(id: unknown, params: unknown): Result<unknown> {
  if (typeof id !== "string" || !id) return { ok: false, error: badParams("check", "/id", "a command id from list_commands", id) };
  const p = params == null ? {} : params;
  const def = REGISTRY.get(id);
  if (def) {
    const bad: ErrorBase | null = validate(id, def.params, p) ?? def.check?.(p) ?? null;
    return bad ? { ok: false, error: bad } : { ok: true, value: p };
  }
  const keys = commandKeys(id);
  if (!keys) return { ok: false, error: unknownCommand(id, nearestCommand(id, allIds())) };
  if (typeof p !== "object" || Array.isArray(p)) return { ok: false, error: badParams(id, "/", "an object of named parameters", p) };
  const extra = Object.keys(p).find((k) => !keys.includes(k));
  return extra === undefined ? { ok: true, value: p } : { ok: false, error: badParams(id, `/${extra}`, `absent: ${id} takes ${keys.join(", ") || "no params"}`, (p as Record<string, unknown>)[extra]) };
}
