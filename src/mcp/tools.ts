// NuoCAD's default tools (stage 4 of docs/plans/2026-11-21-agent-interface.md, built as
// docs/plans/2026-11-22-mcp-library.md has it): a few generic tools, not a tool per command. `read` takes every
// read-only command and `execute` every mutating one, each as {id, params}; list_commands and describe_command carry the
// schemas on demand. A host picks some of them, limits the commands they accept, renames and re-describes them, and wraps
// them; it never replaces a handler (decision of 2026-11-22: a replaced handler would keep NuoCAD's annotations without
// NuoCAD's behaviour).

import type { ResolutionChoice } from "../log/document.js";
import { badParams, unknownCommand, type ErrorBase, type Result } from "../ops/errors.js";
import { matchesCommand, nearestId } from "../ops/ids.js";
import type { CommandSummary, OpCall } from "../runtime/protocol.js";
import type { ToolContext, ToolMeta } from "./context.js";
import { answer, defineTool, looserAnnotations, refusal, type Description, type Tool, type ToolAnnotations, type ToolResult } from "./tool.js";

/** The default tools by their default names. */
export const DEFAULT_TOOLS = ["read", "execute", "list_commands", "describe_command", "get_state", "amend", "retract", "resolve"] as const;
export type DefaultToolName = (typeof DEFAULT_TOOLS)[number];

/** A change to one default tool: its name, title, description (or a function of the default one) or annotations, which
 *  may only be stricter than the default's. */
export interface ToolOverride {
  readonly name?: string;
  readonly title?: string;
  readonly description?: string | ((defaultDescription: string) => string);
  readonly annotations?: ToolAnnotations;
}

export interface NuocadToolsOptions {
  /** The commands the tools accept, as patterns (an id, or a prefix ending in `*`). Outside them, read and execute
   *  refuse an id as unknown (with the nearest inside), and list_commands and describe_command do not show it. Default:
   *  every command. */
  readonly commands?: readonly string[];
  /** Default tools left out, by their default names. */
  readonly exclude?: readonly DefaultToolName[];
  /** Put before every default tool's name (`cad_` gives cad_read, cad_execute): for a server with tools of its own. */
  readonly prefix?: string;
  /** Changes to default tools, by their default names. An override that would tell a client less than the truth (mark a
   *  mutating tool read-only, say) throws when the list is built. */
  readonly override?: Partial<Record<DefaultToolName, ToolOverride>>;
}

const READ_ONLY: ToolAnnotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
/** A mutation changes the design (undoable, in the log) and nothing outside it. */
const MUTATING: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };

const META_PROPERTIES = {
  intent: { type: "string", description: "Why: one line, kept in the design's history" },
  expected_revision: { type: "integer", minimum: 0, description: "The revision the call was decided on (from the last result or get_state); a stale one is refused as a Conflict" },
  operationId: { type: "string", description: "Optional: an id for this call, so a retry after a lost answer returns the committed result instead of acting twice" },
} as const;

/** NuoCAD's default tools, picked and changed by `options`. Each runs in the context it is called with. */
export function nuocadTools(options: NuocadToolsOptions = {}): Tool[] {
  const pick = options.commands;
  const allowed = (id: string): boolean => !pick || matchesCommand(id, pick);
  const nameOf = (t: DefaultToolName): string => options.override?.[t]?.name ?? `${options.prefix ?? ""}${t}`;
  const shown = (commands: readonly CommandSummary[]): CommandSummary[] => commands.filter((c) => allowed(c.id));
  /** The tool that takes a command of this effect class, by its name in this list. */
  const toolFor = (effects: CommandSummary["effects"]): string => (effects === "read-only" ? nameOf("read") : effects === "mutating" ? nameOf("execute") : `none of these tools (a ${effects} command)`);

  /** The command `id` names inside the pick, or the refusal: unknown (with the nearest inside), or sent to the wrong
   *  tool (naming the right one). */
  const lookUp = async (ctx: ToolContext, id: unknown, effects: CommandSummary["effects"], tool: string): Promise<ErrorBase | null> => {
    if (typeof id !== "string" || !id) return badParams(tool, "/id", "a command id from list_commands", id);
    const list = shown(await ctx.commands());
    const found = list.find((c) => c.id === id);
    if (!found) return unknownCommand(id, nearestId(id, list.map((c) => c.id)));
    if (found.effects !== effects) return badParams(tool, "/id", `a ${effects} command; ${id} is ${found.effects}: call ${toolFor(found.effects)}`, id);
    return null;
  };

  const metaOf = (ctx: ToolContext, tool: string, args: Record<string, unknown>): ToolMeta | ErrorBase => {
    const intent = args["intent"];
    const rev = args["expected_revision"];
    const op = args["operationId"];
    if (typeof intent !== "string" || !intent.trim()) return badParams(tool, "/intent", "a line saying why", intent);
    if (typeof rev !== "number" || !Number.isInteger(rev) || rev < 0) return badParams(tool, "/expected_revision", "the revision of the last result or get_state", rev);
    if (op !== undefined && (typeof op !== "string" || !op)) return badParams(tool, "/operationId", "a non-empty string, or absent", op);
    const meta = ctx.meta(intent, rev);
    return typeof op === "string" ? { ...meta, operationId: op } : meta;
  };
  const isError = (v: ToolMeta | ErrorBase): v is ErrorBase => "code" in v;
  // A Result, not params-or-error: the agent's params may have any keys, `code` and `recovery` among them.
  const paramsOf = (tool: string, args: Record<string, unknown>): Result<Record<string, unknown>> => {
    const p = args["params"] ?? {};
    return typeof p === "object" && !Array.isArray(p) && p !== null ? { ok: true, value: p as Record<string, unknown> } : { ok: false, error: badParams(tool, "/params", "an object of the command's params", p) };
  };
  const mutation = async (ctx: ToolContext, call: OpCall, meta: ToolMeta): Promise<ToolResult> => {
    const r = await ctx.mutate(call, meta);
    return r.ok ? answer({ ...r.value, operationId: meta.operationId }) : refusal(r.error);
  };
  /** A step's command, when the pick holds it: amend and retract change a step of that command. */
  const stepOutside = async (ctx: ToolContext, tool: string, stepId: unknown): Promise<ErrorBase | null> => {
    if (typeof stepId !== "string" || !stepId) return badParams(tool, "/step_id", "a step id from get_state", stepId);
    if (!pick) return null;
    const state = await ctx.state();
    if (!state.ok) return state.error;
    const step = state.value.steps.find((s) => s.stepId === stepId);
    return step && !allowed(step.command) ? badParams(tool, "/step_id", `a step of a command this server accepts; ${stepId} is a ${step.command}`, stepId) : null;
  };
  /** A conflict's step, when the pick holds its command: a resolution rebinds that step's reference or retracts it. */
  const conflictOutside = async (ctx: ToolContext, tool: string, key: string): Promise<ErrorBase | null> => {
    if (!pick) return null;
    const state = await ctx.state();
    if (!state.ok) return state.error;
    const conflict = state.value.conflicts.find((c) => c.conflictKey === key);
    const step = conflict && state.value.steps.find((s) => s.stepId === conflict.ownerStep);
    return step && !allowed(step.command) ? badParams(tool, "/conflict_key", `a conflict of a step of a command this server accepts; ${key} is of ${step.stepId}, a ${step.command}`, key) : null;
  };

  const ids = (commands: readonly CommandSummary[], effects: CommandSummary["effects"]): string =>
    shown(commands)
      .filter((c) => c.effects === effects)
      .map((c) => c.id)
      .join(", ") || "(none)";

  const defaults: Record<DefaultToolName, { description: Description; inputSchema: Record<string, unknown>; annotations: ToolAnnotations; handler: (args: Record<string, unknown>, ctx: ToolContext) => Promise<ToolResult> }> = {
    read: {
      description: (c) => `Run a read-only command: it answers from the design and changes nothing. Its params' schema: describe_command. Commands: ${ids(c, "read-only")}.`,
      inputSchema: { type: "object", properties: { id: { type: "string", description: "A read-only command id" }, params: { type: "object", description: "The command's params" } }, required: ["id"], additionalProperties: false },
      annotations: READ_ONLY,
      async handler(args, ctx) {
        const bad = await lookUp(ctx, args["id"], "read-only", nameOf("read"));
        if (bad) return refusal(bad);
        const params = paramsOf(nameOf("read"), args);
        if (!params.ok) return refusal(params.error);
        const r = await ctx.read(args["id"] as string, params.value);
        return r.ok ? answer(r.value) : refusal(r.error);
      },
    },
    execute: {
      description: (c) => `Run a command that changes the design: it lands in the history, undoable. Its params' schema: describe_command. Commands: ${ids(c, "mutating")}.`,
      inputSchema: {
        type: "object",
        properties: { id: { type: "string", description: "A mutating command id" }, params: { type: "object", description: "The command's params" }, ...META_PROPERTIES },
        required: ["id", "intent", "expected_revision"],
        additionalProperties: false,
      },
      annotations: MUTATING,
      async handler(args, ctx) {
        const tool = nameOf("execute");
        const bad = await lookUp(ctx, args["id"], "mutating", tool);
        if (bad) return refusal(bad);
        const params = paramsOf(tool, args);
        if (!params.ok) return refusal(params.error);
        const meta = metaOf(ctx, tool, args);
        if (isError(meta)) return refusal(meta);
        return mutation(ctx, { op: "execute", id: args["id"] as string, params: params.value }, meta);
      },
    },
    list_commands: {
      description: "List the commands, each with its effect class and a one-line signature. Filter by patterns (an id, or a prefix ending in *: sketch.*); list a namespace rather than everything.",
      inputSchema: { type: "object", properties: { filter: { type: "array", items: { type: "string" }, description: "Patterns: an id, or a prefix ending in * (sketch.*)" } }, additionalProperties: false },
      annotations: READ_ONLY,
      async handler(args, ctx) {
        const filter = args["filter"];
        if (filter !== undefined && (!Array.isArray(filter) || !filter.every((f) => typeof f === "string"))) return refusal(badParams(nameOf("list_commands"), "/filter", "a list of patterns", filter));
        const list = shown(await ctx.commands()).filter((c) => !filter || matchesCommand(c.id, filter as string[]));
        return answer({ commands: list.map((c) => ({ id: c.id, effects: c.effects, signature: c.signature, summary: c.summary })) });
      },
    },
    describe_command: {
      description: "Describe one command: its summary, effect class, params and result as JSON Schema, and what the port supports and refuses of it.",
      inputSchema: { type: "object", properties: { id: { type: "string", description: "A command id from list_commands" } }, required: ["id"], additionalProperties: false },
      annotations: READ_ONLY,
      async handler(args, ctx) {
        const id = args["id"];
        if (typeof id !== "string" || !id) return refusal(badParams(nameOf("describe_command"), "/id", "a command id from list_commands", id));
        // Inside a pick, an unknown id is refused here: the runtime's refusal would suggest the nearest of all commands.
        if (pick) {
          const inside = shown(await ctx.commands()).map((c) => c.id);
          if (!inside.includes(id)) return refusal(unknownCommand(id, nearestId(id, inside)));
        }
        const r = await ctx.describe(id);
        return r.ok ? answer(r.value, describeText(r.value, toolFor(r.value.effects))) : refusal(r.error);
      },
    },
    get_state: {
      description: "The design's state: its revision, the steps with their status, the bodies with their measures, the conflicts, and the open sketch.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      annotations: READ_ONLY,
      async handler(_args, ctx) {
        const r = await ctx.state();
        return r.ok ? answer(r.value) : refusal(r.error);
      },
    },
    amend: {
      description: "Change the params of a step already in the design (an Edit Feature): the steps after it rebuild.",
      inputSchema: {
        type: "object",
        properties: { step_id: { type: "string", description: "The step's id (get_state)" }, params: { type: "object", description: "The params to change" }, ...META_PROPERTIES },
        required: ["step_id", "params", "intent", "expected_revision"],
        additionalProperties: false,
      },
      annotations: MUTATING,
      async handler(args, ctx) {
        const tool = nameOf("amend");
        const outside = await stepOutside(ctx, tool, args["step_id"]);
        if (outside) return refusal(outside);
        const params = paramsOf(tool, args);
        if (!params.ok) return refusal(params.error);
        const meta = metaOf(ctx, tool, args);
        if (isError(meta)) return refusal(meta);
        return mutation(ctx, { op: "amend", stepId: args["step_id"] as string, params: params.value }, meta);
      },
    },
    retract: {
      description: "Take a step out of the design (Delete): the steps after it rebuild without it; undo brings it back.",
      inputSchema: { type: "object", properties: { step_id: { type: "string", description: "The step's id (get_state)" }, ...META_PROPERTIES }, required: ["step_id", "intent", "expected_revision"], additionalProperties: false },
      annotations: MUTATING,
      async handler(args, ctx) {
        const tool = nameOf("retract");
        const outside = await stepOutside(ctx, tool, args["step_id"]);
        if (outside) return refusal(outside);
        const meta = metaOf(ctx, tool, args);
        if (isError(meta)) return refusal(meta);
        return mutation(ctx, { op: "retract", stepId: args["step_id"] as string }, meta);
      },
    },
    resolve: {
      description: "Answer a conflict (get_state's conflicts): rebind the reference to another entity, or retract the step that holds it.",
      inputSchema: {
        type: "object",
        properties: {
          conflict_key: { type: "string", description: "The conflict's key (get_state)" },
          choice: { type: "object", description: "{rebind: an entity reference} or {retract: true}" },
          ...META_PROPERTIES,
        },
        required: ["conflict_key", "choice", "intent", "expected_revision"],
        additionalProperties: false,
      },
      annotations: MUTATING,
      async handler(args, ctx) {
        const tool = nameOf("resolve");
        const key = args["conflict_key"];
        if (typeof key !== "string" || !key) return refusal(badParams(tool, "/conflict_key", "a conflict's key from get_state", key));
        const outside = await conflictOutside(ctx, tool, key);
        if (outside) return refusal(outside);
        const meta = metaOf(ctx, tool, args);
        if (isError(meta)) return refusal(meta);
        return mutation(ctx, { op: "resolve", conflictKey: key, choice: args["choice"] as ResolutionChoice }, meta);
      },
    },
  };

  const tools: Tool[] = [];
  for (const t of DEFAULT_TOOLS) {
    if (options.exclude?.includes(t)) continue;
    const base = defaults[t];
    const o = options.override?.[t];
    if (o?.annotations) {
      const looser = looserAnnotations(base.annotations, o.annotations);
      if (looser) throw new Error(`override of ${t}: ${looser}; an override may make annotations stricter, never looser`);
    }
    const description: Description = !o?.description
      ? base.description
      : typeof o.description === "string"
        ? o.description
        : typeof base.description === "string"
          ? o.description(base.description)
          : ((f, b) => (c: readonly CommandSummary[]) => f(b(c)))(o.description, base.description);
    tools.push(
      defineTool({
        name: nameOf(t),
        ...(o?.title !== undefined ? { title: o.title } : {}),
        description,
        inputSchema: base.inputSchema,
        annotations: { ...base.annotations, ...o?.annotations },
        handler: base.handler,
      }),
    );
  }
  const names = tools.map((t) => t.name);
  const twice = names.find((n, i) => names.indexOf(n) !== i);
  if (twice) throw new Error(`two tools are named ${twice}`);
  return tools;
}

function describeText(d: { id: string; effects: string; summary: string; signature: string; params: unknown; result: unknown; supported: readonly string[]; rejected: readonly string[]; registered: boolean }, tool: string): string {
  const lines = [`${d.signature} — ${d.effects}, call through ${tool}`];
  if (d.summary) lines.push(d.summary);
  if (!d.registered) lines.push("Its params are listed by name only: their types are not described yet.");
  lines.push(`params: ${JSON.stringify(d.params)}`);
  if (d.result) lines.push(`result: ${JSON.stringify(d.result)}`);
  if (d.supported.length) lines.push(`supported: ${d.supported.join("; ")}`);
  if (d.rejected.length) lines.push(`not supported: ${d.rejected.join("; ")}`);
  return lines.join("\n");
}

/** The server instructions NuoCAD's tools come with: how the tools fit together. A host extends or replaces the text. */
export function defaultInstructions(options: Pick<NuocadToolsOptions, "prefix" | "override"> = {}): string {
  const n = (t: DefaultToolName): string => options.override?.[t]?.name ?? `${options.prefix ?? ""}${t}`;
  return [
    "NuoCAD: a parametric CAD design built from a history of steps (sketches, extrudes, fillets). Lengths are in mm, angles in degrees.",
    `Find commands with ${n("list_commands")} (filter by namespace: sketch.*, solid.*, inspect.*), and read one's params with ${n("describe_command")} before the first call to it.`,
    `${n("read")} runs read-only commands; ${n("execute")} runs commands that change the design. Every change carries an intent (why, one line) and the expected_revision it was decided on: take it from the last result or ${n("get_state")}. A stale revision is refused as a Conflict; read the state again and decide anew.`,
    `A refusal says what was wrong, the fix, and whether anything changed (side effects). ${n("amend")} changes a step already made, ${n("retract")} takes one out, ${n("resolve")} answers a conflict.`,
  ].join("\n");
}
