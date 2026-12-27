// A tool as a value (docs/plans/2026-11-22-mcp-library.md, principle 1): a name, a description, a JSON Schema input and
// a handler answering `{structured, text}`. The shape is neutral: an MCP server (nuocad/mcp/server) binds a list of them,
// and an agent harness without MCP calls them through callTool. Nothing here registers anything when imported, and
// nothing here imports the MCP SDK.

import type { ErrorBase } from "../ops/errors.js";
import type { CommandSummary } from "../runtime/protocol.js";
import type { ToolContext } from "./context.js";
import { renderCompact, renderRefusal } from "./render.js";
import { errorText } from "../util/error.js";

/** MCP's tool annotations: hints an auto-approving client acts on, so a tool never tells it less than the truth. */
export interface ToolAnnotations {
  readonly title?: string;
  readonly readOnlyHint?: boolean;
  readonly destructiveHint?: boolean;
  readonly idempotentHint?: boolean;
  readonly openWorldHint?: boolean;
}

/** What a tool answers: the JSON, and one text block for a model to read. `isError` marks a refusal or a failure, which
 *  a client shows the model as the tool's answer, not as a crash. */
export interface ToolResult {
  readonly structured: unknown;
  readonly text: string;
  readonly isError?: boolean;
  /** Pictures for the model to look at (the screenshot tool's), sent as image content before the text block. */
  readonly images?: readonly ToolImage[];
  /** Text blocks after the main one: what the reply carries besides its result (the user's selection, V3). */
  readonly notes?: readonly string[];
}

export interface ToolImage {
  readonly mimeType: string;
  readonly data: Uint8Array;
}

/** A description fixed when the tool is built, or made from the commands the runtime lists when a client lists the
 *  tools (so `execute`'s names a command registered later). */
export type Description = string | ((commands: readonly CommandSummary[]) => string);

export interface ToolDef<A = Record<string, unknown>> {
  /** 1 to 64 characters of letters, digits, `_` and `-`. */
  readonly name: string;
  readonly title?: string;
  readonly description: Description;
  /** JSON Schema 2020-12 of the arguments: an object schema. */
  readonly inputSchema: Readonly<Record<string, unknown>>;
  readonly outputSchema?: Readonly<Record<string, unknown>>;
  readonly annotations: ToolAnnotations;
  /** MCP's `_meta` of the tool, listed as it is: what an extension reads (MCP Apps, apps.ts: `ui.resourceUri`, the UI a
   *  host shows below the call; `ui.visibility`, who may call it). A host that knows no extension ignores it. */
  readonly _meta?: Readonly<Record<string, unknown>>;
  /** Answers a call; a throw becomes an error result (callTool), never a crash of the server. */
  readonly handler: (args: A, ctx: ToolContext) => Promise<ToolResult>;
}

/** A tool of the list: a definition that defineTool checked. */
export type Tool = ToolDef<Record<string, unknown>> & { readonly checked: true };

const NAME = /^[A-Za-z0-9_-]{1,64}$/;

/** A tool of the host's, beside NuoCAD's: its name and input schema checked now, so a bad one fails when the list is
 *  built rather than when a client calls it. */
export function defineTool<A = Record<string, unknown>>(def: ToolDef<A>): Tool {
  if (!NAME.test(def.name)) throw new Error(`tool name ${JSON.stringify(def.name)}: 1 to 64 letters, digits, _ or -`);
  if (def.inputSchema["type"] !== "object") throw new Error(`tool ${def.name}: the input schema must be an object schema ({type: "object", ...})`);
  if (typeof def.handler !== "function") throw new Error(`tool ${def.name}: no handler`);
  return Object.freeze({ ...(def as unknown as ToolDef<Record<string, unknown>>), checked: true as const });
}

/** A call as wrappers see it: the tool, its arguments and the context it runs in. */
export interface ToolCall {
  readonly tool: Tool;
  readonly args: Record<string, unknown>;
  readonly ctx: ToolContext;
}

/** Runs around a tool's handler: may refuse (answer without calling next), change the arguments, or change the result. */
export type Wrapper = (call: ToolCall, next: (call: ToolCall) => Promise<ToolResult>) => Promise<ToolResult>;

/** The tools with `wrappers` around every handler, outermost first. The tools keep their names, schemas and
 *  annotations: a host changes what a call does around NuoCAD's handler, never the handler itself. */
export function wrapTools(tools: readonly Tool[], ...wrappers: readonly Wrapper[]): Tool[] {
  return tools.map((tool) => {
    const inner = (call: ToolCall): Promise<ToolResult> => tool.handler(call.args, call.ctx);
    const run = wrappers.reduceRight<(call: ToolCall) => Promise<ToolResult>>((next, wrap) => (call) => wrap(call, next), inner);
    return Object.freeze({ ...tool, handler: (args: Record<string, unknown>, ctx: ToolContext) => run({ tool, args, ctx }) });
  });
}

/** A tool's answer to a call: what its handler answered, or the error a throw or a wrong argument becomes. This is the
 *  call an agent harness without MCP makes. */
export async function callTool(tools: readonly Tool[], name: string, args: unknown, ctx: ToolContext): Promise<ToolResult> {
  const tool = tools.find((t) => t.name === name);
  if (!tool) {
    return refusal({
      code: "UnknownCommand",
      what: `no tool ${JSON.stringify(name)}`,
      recovery: `call one of ${tools.map((t) => t.name).join(", ")}`,
      sideEffects: "none",
      context: { tool: name },
    });
  }
  if (args != null && (typeof args !== "object" || Array.isArray(args))) {
    return refusal({ code: "BadParams", what: `${name} takes an object of named arguments`, recovery: "send the arguments as an object", sideEffects: "none", context: { pointer: "/", got: args } });
  }
  try {
    return await tool.handler((args ?? {}) as Record<string, unknown>, ctx);
  } catch (e) {
    return refusal({ code: "Internal", what: `${name} failed: ${errorText(e)}`, recovery: "retry; if it fails again, report it", sideEffects: "unknown", context: {} });
  }
}

/** A tool as a client lists it. */
export interface ListedTool {
  name: string;
  title?: string;
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  annotations: ToolAnnotations;
  _meta?: Record<string, unknown>;
}

/** The tools as a client lists them: each description made from the commands the runtime lists now. */
export async function listTools(tools: readonly Tool[], ctx: ToolContext): Promise<ListedTool[]> {
  const needsCommands = tools.some((t) => typeof t.description === "function");
  const commands = needsCommands ? await ctx.commands() : [];
  return tools.map((t) => ({
    name: t.name,
    ...(t.title !== undefined ? { title: t.title } : {}),
    description: typeof t.description === "function" ? t.description(commands) : t.description,
    inputSchema: { ...t.inputSchema },
    ...(t.outputSchema ? { outputSchema: { ...t.outputSchema } } : {}),
    annotations: { ...t.annotations },
    ...(t._meta ? { _meta: structuredClone(t._meta) as Record<string, unknown> } : {}),
  }));
}

/** A result from a value: the value itself and its compact rendering. */
export function answer(structured: unknown, text = renderCompact(structured)): ToolResult {
  return { structured, text };
}

/** A refusal as a tool's error result: the error value, and its rendering. */
export function refusal(error: ErrorBase): ToolResult {
  return { structured: { error }, text: renderRefusal(error), isError: true };
}

/** A refusal for a wrong argument, `pointer` naming it. */
export const badArgument = (what: string, pointer: string, got: unknown): ToolResult => refusal({ code: "BadParams", what, recovery: "fix the argument and call again", sideEffects: "none", context: { pointer, got } });

/**
 * Whether `next` tells an auto-approving client less than `base` does (principle 4): marking a tool read-only that is
 * not, dropping destructiveHint or openWorldHint, or claiming idempotence it does not have. Narrowing may make the
 * annotations stricter, never looser. Returns what is looser, or null.
 */
export function looserAnnotations(base: ToolAnnotations, next: ToolAnnotations): string | null {
  if (next.readOnlyHint === true && base.readOnlyHint !== true) return "readOnlyHint: the tool changes the design";
  if (next.destructiveHint === false && base.destructiveHint !== false) return "destructiveHint: the tool may destroy data";
  if (next.openWorldHint === false && base.openWorldHint !== false) return "openWorldHint: the tool reaches outside the design";
  if (next.idempotentHint === true && base.idempotentHint !== true) return "idempotentHint: a repeated call does more than one";
  return null;
}
