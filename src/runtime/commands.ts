// The commands as the runtime protocol lists, describes and checks them (docs/plans/2026-11-22-mcp-library.md, "Commands
// listed across processes"): a server in another process than the runtime (an Electron main process beside the
// window's worker) asks for them instead of importing the registry, so commands an extension registers in the worker
// reach it too.
//
// A command's description is where its schema is written:
//   the registry (src/ops/commands/)     the definition, which also checks the call (`registered: true`);
//   src/ops/own-commands.ts              NuoCAD's own commands implemented by hand;
//   docs/cad-catalogue.overlay.json      every other command implemented by hand, through command-docs.json, which
//                                        scripts/gen-catalogue.ts generates from it.
// The last two are described beside the code that checks the call, not by it: tests/command-docs.test.ts holds the
// two together until stage 2 of docs/plans/2026-11-21-agent-interface.md moves these commands to the registry.

import { commandKeys, COMMAND_IDS, nearestCommand } from "../ops/cadops.js";
import { REGISTRY } from "../ops/commands/index.js";
import { OWN_BY_ID } from "../ops/own-commands.js";
import { matchesCommand } from "../ops/ids.js";
import { badParams, unknownCommand, type ErrorBase, type Result } from "../ops/errors.js";
import { toJsonSchema, validate } from "../ops/schema.js";
import { registryTakesExpressions, withExpressionsJson } from "../ops/exprFields.js";
import type { CommandDescription, CommandSummary } from "./protocol.js";
import commandDocs from "./generated/command-docs.json";

/** How many commands were registered (extensions included): a client keeps the list it got per count. */
export { registryCount } from "../ops/commands/index.js";

/** Every command id: the registry's, then the implemented ones it does not hold yet. */
function allIds(): string[] {
  return [...REGISTRY.keys(), ...[...COMMAND_IDS].filter((id) => !REGISTRY.has(id))];
}

/** What is written of a command implemented by hand. */
type CommandDoc = Pick<CommandDescription, "summary" | "params" | "result" | "supported" | "rejected">;

const DOCS: ReadonlyMap<string, CommandDoc> = new Map(Object.entries(commandDocs as Record<string, CommandDoc>));

/** A hand-written command's description. Every implemented command has one (tests/command-docs.test.ts). */
function docOf(id: string): CommandDoc | undefined {
  const own = OWN_BY_ID.get(id);
  return own?.paramsSchema ? { summary: own.summary, params: own.paramsSchema, result: null, supported: [], rejected: [] } : DOCS.get(id);
}

function summaryOf(id: string): CommandSummary | null {
  const def = REGISTRY.get(id);
  if (def) return { id, effects: def.effects, summary: def.summary, signature: signature(id, Object.entries(def.params.properties).map(([k, s]) => [k, s.optional])) };
  if (!commandKeys(id)) return null;
  const doc = docOf(id);
  if (!doc) throw new Error(`${id} has no description: write its summary and paramsSchema in docs/cad-catalogue.overlay.json, then run scripts/gen-catalogue.ts`);
  const required = new Set((doc.params["required"] ?? []) as string[]);
  return { id, effects: "mutating", summary: doc.summary, signature: signature(id, Object.keys(doc.params["properties"] as object).map((k) => [k, !required.has(k)])) };
}

/** `id(key, key?)`, the optional keys marked. */
function signature(id: string, keys: readonly (readonly [key: string, optional: boolean])[]): string {
  return `${id}(${keys.map(([k, optional]) => (optional ? `${k}?` : k)).join(", ")})`;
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
  // A copy: the schemas are shared by every caller in the process.
  return { ok: true, value: { ...summary, ...structuredClone(docOf(id)!), registered: false } };
}

/** Checks params against a command's definition without running it: the params as they would run, or the refusal
 *  validation or the definition's own rule gives. A command implemented by hand is checked for its keys only: the rest of
 *  its check needs the design. */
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
