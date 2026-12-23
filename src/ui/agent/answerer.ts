// What a tab or the desktop's window does with the MCP requests the relay sends down its link (the agent-views plan's
// V0 and V7; src/bridge/relay.ts is the other end): each is answered with NuoCAD's own tools over the page's runtime
// (mcp/dispatch.ts), and the answer goes back the way the link sends it, the bridge's HTTP routes (link.ts) or the
// desktop's IPC (windowLink.ts, step EL6 of the electron-edition plan). No DOM and no React.
//
// The agent's design changes run one at a time, each waiting its turn behind the one before (the worker runs them in
// order anyway), so a cancel the relay forwards (mcp/longCalls.ts's CANCEL_METHOD) can take back one that has not
// started: "removed". One already running answers "running": nothing stops a computation yet.
//
// An answer the link refuses for its size goes back as a short error for the same request, so the agent's call ends
// with a reason instead of waiting out the relay's upper bound.

import { appOnly } from "../../mcp/apps.js";
import { answerMcp, McpRequestError, type McpSurface } from "../../mcp/dispatch.js";
import { CANCEL_METHOD, changesDesign, relayRefusal, type CancelOutcome } from "../../mcp/longCalls.js";
import { isRecord } from "../../util/json.js";
import { errorText } from "../../util/error.js";

/** A call the agent made, while it runs: the tool and the intent the agent gave, for the status chip. */
export interface AgentCall {
  readonly tool: string;
  readonly intent: string | null;
}

/** An answer for request `id`, as the relay takes it. */
export type AnswerBody = { readonly id: string } & ({ readonly result: unknown; readonly revision?: { readonly before: number; readonly after: number } } | { readonly error: { readonly code?: number; readonly message: string } });

/** What became of an answer: taken, refused for its size (`max` bytes, when the link says), not carried (it holds what
 *  the link cannot send, or the link failed), or nowhere to go (the link ended, the request timed out). */
export type Delivered = { readonly kind: "ok" } | { readonly kind: "too_large"; readonly max: number | null } | { readonly kind: "failed" } | { readonly kind: "gone" };

/** Sends an answer down the link the request came by. */
export type Deliver = (body: AnswerBody) => Promise<Delivered>;

export interface Answerer {
  /** A request the relay sent: `{id, method, params, session?}`; anything else is ignored. */
  handle(request: unknown, deliver: Deliver): void;
  /** The link ended (Agent access off, the relay gone): the calls still waiting their turn never run. */
  abandon(): void;
}

export function createAnswerer(o: { readonly surface: McpSurface; readonly onCall?: (call: AgentCall | null) => void }): Answerer {
  let calls = 0;
  // The requests this page holds, for a cancel: waiting their turn, or running.
  const held = new Map<string, { state: "queued" | "running" }>();
  // The end of the line of design changes: each waits for the one before.
  let turn: Promise<void> = Promise.resolve();

  /** Delivers, and in place of an answer the link refused (for its size, or what it holds), a short error saying so, so
   *  the agent's call ends with a reason instead of waiting out the relay's upper bound. */
  const send = async (body: AnswerBody, deliver: Deliver) => {
    const d = await deliver(body).catch((): Delivered => ({ kind: "failed" }));
    if (d.kind === "ok" || d.kind === "gone") return;
    const limit = d.kind === "too_large" && d.max !== null ? ` (${Math.round(d.max / 2 ** 20)} MiB)` : "";
    const message =
      "error" in body
        ? `${body.error.message.slice(0, 400)}… (the error was cut short: the agent link did not take it whole)`
        : d.kind === "too_large"
          ? `the answer is larger than the agent link takes${limit}: ask for less (a smaller export, one file at a time), or save it to a file instead`
          : "the answer holds data the agent link cannot carry: ask for it another way, or save it to a file instead";
    await deliver({ id: body.id, error: { ...("error" in body && body.error.code !== undefined ? { code: body.error.code } : {}), message } }).catch(() => undefined);
  };

  const answer = async (id: string, method: string, params: unknown, session: string | undefined, deliver: Deliver) => {
    const args = isRecord(params) && isRecord(params["arguments"]) ? params["arguments"] : {};
    const call = method === "tools/call" && isRecord(params) ? { tool: String(params["name"]), intent: typeof args["intent"] === "string" ? args["intent"] : null } : null;
    const tool = call ? o.surface.tools.find((t) => t.name === call.tool) : undefined;
    // The live 3D view's polls are not the agent at work: the status chip does not show them.
    const shown = call && !appOnly(tool?._meta) ? call : null;
    let release = () => {};
    if (call) {
      const entry: { state: "queued" | "running" } = { state: "running" };
      held.set(id, entry);
      if (tool && changesDesign(tool)) {
        const before = turn;
        turn = new Promise<void>((r) => (release = r));
        entry.state = "queued";
        await before;
        // Cancelled while it waited: its answer went already.
        if (held.get(id) !== entry) return release();
        entry.state = "running";
      }
    }
    if (shown) calls++, o.onCall?.(shown);
    let body: AnswerBody;
    // The revision around a tool call, for the debug window (it is not passed on to the agent).
    const before = o.surface.context.revision;
    try {
      const result = await answerMcp(o.surface, method, params, session);
      body = call ? { id, result, revision: { before, after: o.surface.context.revision } } : { id, result };
    } catch (e) {
      body = { id, error: e instanceof McpRequestError ? { code: e.code, message: e.message } : { message: errorText(e) } };
    } finally {
      if (shown && --calls === 0) o.onCall?.(null);
      held.delete(id);
      release();
    }
    await send(body, deliver);
  };

  /** The relay asks to cancel request `target`: one still waiting its turn is removed (its own answer says so), one
   *  running finishes. */
  const cancel = (id: string, target: unknown, deliver: Deliver) => {
    const entry = typeof target === "string" ? held.get(target) : undefined;
    let outcome: CancelOutcome = entry ? "running" : "unknown";
    if (entry?.state === "queued") {
      held.delete(target as string);
      outcome = "removed";
      void send(
        {
          id: target as string,
          result: relayRefusal({
            code: "Unavailable",
            what: "cancelled: it waited its turn and never ran; nothing was applied",
            recovery: "resend if you still want it; nothing was applied",
            sideEffects: "none",
            context: { cancelled: true },
          }),
        },
        deliver,
      );
    }
    void send({ id, result: { outcome } }, deliver);
  };

  return {
    abandon() {
      for (const [id, entry] of held) if (entry.state === "queued") held.delete(id);
    },
    handle(request, deliver) {
      if (!isRecord(request) || typeof request["id"] !== "string" || typeof request["method"] !== "string") return;
      const params = request["params"];
      if (request["method"] === CANCEL_METHOD) return cancel(request["id"], isRecord(params) ? params["id"] : null, deliver);
      void answer(request["id"], request["method"], params, typeof request["session"] === "string" ? request["session"] : undefined, deliver);
    },
  };
}
