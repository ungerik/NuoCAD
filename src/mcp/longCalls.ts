// Long calls (docs/plans/2026-12-18-agent-views.md, step V7), after upstream's control channel
// (`docs/control-protocol.md` "Limits" and "Cancelling a request", `docs/mcp.md`'s `pending`, `cancel` and `running`):
// a tool call the tab has not answered within its wait (60 s, 3600 s for `batch`) answers the refusal `Running` and
// keeps running; `pending` gives the session its reply once it lands, `cancel` takes back a call that has not started,
// `running` lists every call outstanding. The relay (src/bridge/relay.ts) answers these three tools itself; this module
// holds what the relay and the tab's link (src/ui/agent/link.ts) share: the tools' descriptions, which tools change the
// design, and the answers' shapes.

import type { ErrorBase } from "../ops/errors.js";
import { answer, defineTool, refusal, type Tool, type ToolAnnotations, type ToolResult } from "./tool.js";
import { isRecord } from "../util/json.js";
import { USER_TOOL } from "./user.js";
import { viewTools } from "./view.js";

/** What the relay's instructions add about long calls. */
export const LONG_CALL_INSTRUCTIONS =
  "A call that answers Running has not failed: it still runs in the app, and a change still lands when it finishes, so don't send it again. pending gives its reply; until then this session's changes are refused Busy (reads answer). cancel takes back a change that has not started; running lists every call outstanding.";

/** The method the relay sends down the tab's stream to cancel a request it forwarded: params `{id}`. */
export const CANCEL_METHOD = "nuocad/cancel";

/** What the tab answers a cancel: `removed` (the call waited its turn behind another change and never ran), `stopped`
 *  (it ran and applied nothing: no runtime stops a computation yet), `running` (it will finish), `unknown` (the tab
 *  holds no such request: its answer is on its way). */
export type CancelOutcome = "removed" | "stopped" | "running" | "unknown";

/** The relay's own tools, as tools/list gives them. */
export const LONG_CALL_TOOLS = [
  {
    name: "pending",
    title: "A call still running",
    description:
      "The reply of this session's call that answered Running: {pending, tool, done: false, running_s} while it runs, then {pending, tool, done: true} with its reply (once), then {pending: null}. Until it lands, this session's changes to the design are refused Busy; reads still answer.",
    inputSchema: { type: "object", properties: { id: { type: "string", description: "The id the Running refusal named; default this session's oldest" } }, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "cancel",
    title: "Cancel a call still running",
    description:
      "Cancel this session's call that answered Running. outcome removed: it waited its turn and never ran; stopped: it ran and applied nothing. A call already running in the app cannot be cancelled (refused Running, cancellable: false): it will finish and pending gives its reply. One that finished gives its reply as pending does.",
    inputSchema: { type: "object", properties: { id: { type: "string", description: "The id the Running refusal named; default this session's oldest" } }, additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "running",
    title: "Calls outstanding",
    description: "Every tool call the NuoCAD tab has not answered yet, from any session, oldest first: the tool, the command it runs, how long it has run, and whether it outlasted its wait. Never its parameters.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
] as const satisfies readonly { name: string; title: string; description: string; inputSchema: Record<string, unknown>; annotations: ToolAnnotations }[];

export type LongCallTool = (typeof LONG_CALL_TOOLS)[number]["name"];
export const isLongCallTool = (name: string): name is LongCallTool => LONG_CALL_TOOLS.some((t) => t.name === name);

let viewNames: ReadonlySet<string> | null = null;

/** Whether a tool changes the design (or a file): one not read-only that is no view tool, no long-call tool
 *  (`cancel` changes no design; camera moves change no design) and not `user`, whose changes are the user's own. These wait
 *  their turn in the tab, and are refused Busy while their session has a call pending: a `user` call that waits for the
 *  user must hold up no agent's change. */
export function changesDesign(t: { readonly name: string; readonly annotations?: ToolAnnotations }): boolean {
  viewNames ??= new Set(viewTools(null).map((v) => v.name));
  return t.annotations?.readOnlyHint !== true && !viewNames.has(t.name) && !isLongCallTool(t.name) && t.name !== USER_TOOL;
}

/** Whether a design-changing call's answer may have changed the design: it succeeded, or its refusal does not say
 *  that nothing happened (sideEffects "none"): a handler that threw, say, may have landed part of it. */
export function mayHaveLanded(answer: unknown): boolean {
  if (!isRecord(answer) || answer["isError"] !== true) return true;
  const sc = answer["structuredContent"];
  const err = isRecord(sc) ? sc["error"] : undefined;
  return !(isRecord(err) && err["sideEffects"] === "none");
}

/** The wait before a call answers Running: 60 s, an hour for a batch, as upstream waits for `engine.batch`. */
export const CALL_WAIT_MS = 60_000;
export const BATCH_WAIT_MS = 3_600_000;

/** Formats a wait duration for human-readable refusals ("60 s", "100 ms"). */
export const formatWait = (ms: number): string => (ms >= 1000 ? `${Math.round(ms / 1000)} s` : `${ms} ms`);

/** Appends a plain-text note block to a tool call reply's content list, leaving anything else untouched. */
export function appendNote<T>(result: T, note: string): T {
  if (!isRecord(result) || !Array.isArray(result["content"])) return result;
  return { ...result, content: [...result["content"], { type: "text", text: note }] };
}

/** What a call still does when it finishes, by its tool, as upstream's timeout says it. */
function stillDoes(tool: string, changes: boolean): string {
  if (!changes) return "it only reads: nothing changes";
  if (tool === "file") return "it may still write or open the file when it finishes";
  return "it will still apply when it finishes";
}

/** The refusal a call answers past its wait: it has not failed, it still runs. */
export function runningRefusal(id: string, tool: string, waitedMs: number, changes: boolean, peer = "NuoCAD tab"): ToolResult {
  const e: ErrorBase = {
    code: "Running",
    what: `${tool} is still running in the ${peer} after ${formatWait(waitedMs)}: ${stillDoes(tool, changes)}`,
    recovery: `call pending (id ${id}) for its reply; don't send it again${changes ? ", and this session's further changes are refused Busy until it lands; cancel takes it back if it has not started" : ""}`,
    sideEffects: changes ? "unknown" : "none",
    context: { pending: id, tool },
  };
  return refusal(e);
}

/** The refusal of a design change while the session's earlier call is still pending. */
export function busyRefusal(tool: string, pendingId: string, pendingTool: string): ToolResult {
  return refusal({
    code: "Busy",
    what: `${tool} was not run: this session's ${pendingTool} (id ${pendingId}) is still running, and a change now would land unseen behind it`,
    recovery: `call pending until it reports done, or cancel it; reads still answer`,
    sideEffects: "none",
    context: { tool, pending: pendingId },
  });
}

/** A call a session sent that answered Running, until `pending` hands its reply over. */
export interface PendingCall {
  readonly id: string;
  readonly tool: string;
  readonly startedAt: number;
  /** The reply as the agent would have got it, once it landed. */
  reply: { readonly result: unknown } | null;
}

/** `pending`'s answer for a call: still running, or done with its reply (its content, pictures too, follows). */
export function pendingAnswer(p: PendingCall | null, now: number): { structured: Record<string, unknown>; text: string; reply: unknown } {
  if (!p) return { structured: { pending: null }, text: "Nothing is pending in this session.", reply: null };
  if (!p.reply) {
    const running_s = Math.round((now - p.startedAt) / 100) / 10;
    return { structured: { pending: p.id, tool: p.tool, done: false, running_s }, text: `${p.tool} (id ${p.id}) is still running, for ${running_s} s.`, reply: null };
  }
  const r = p.reply.result as { isError?: unknown; structuredContent?: unknown } | null;
  return {
    structured: { pending: p.id, tool: p.tool, done: true, isError: r?.isError === true, reply: r?.structuredContent ?? null },
    text: `${p.tool} (id ${p.id}) finished${r?.isError === true ? " with a refusal" : ""}; its reply follows.`,
    reply: p.reply.result,
  };
}

/** A tool result the relay answers itself, as MCP's CallToolResult. */
export function relayResult(structured: Record<string, unknown>, text: string, after: unknown = null): Record<string, unknown> {
  const tail = after && typeof after === "object" && Array.isArray((after as { content?: unknown }).content) ? ((after as { content: unknown[] }).content) : [];
  return { content: [{ type: "text", text }, ...tail], structuredContent: structured };
}

/** A refusal the relay answers itself, as MCP's CallToolResult. */
export function relayRefusal(e: ErrorBase): Record<string, unknown> {
  const r = refusal(e);
  return { content: [{ type: "text", text: r.text }], structuredContent: r.structured as Record<string, unknown>, isError: true };
}

/** A value the relay answers itself: its compact rendering as the text. */
export function relayAnswer(structured: Record<string, unknown>): Record<string, unknown> {
  const r = answer(structured);
  return relayResult(structured, r.text);
}

/** `pending`, `cancel` and `running` where every call answers before its wait ends (nuocad-mcp's own runtime, V10):
 *  listed so the tool list is the same headless and relayed, and answering that nothing is outstanding. */
export function localLongCallTools(): Tool[] {
  const answers: Record<LongCallTool, () => ToolResult> = {
    pending: () => answer({ pending: null }, "Nothing is pending: every call here answers when it finishes."),
    cancel: () => answer({ cancelled: null, note: "nothing to cancel: every call here answers when it finishes" }),
    running: () => answer({ running: [] }),
  };
  return LONG_CALL_TOOLS.map((t) => defineTool({ ...t, inputSchema: { ...t.inputSchema }, annotations: { ...t.annotations }, handler: async () => answers[t.name]() }));
}
