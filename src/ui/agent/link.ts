// The tab's end of the agent link (docs/plans/2026-12-18-agent-views.md, step V0; the bridge's end is
// src/bridge/relay.ts): it holds GET /v1/tab/requests open on nuocad-bridge, answers each MCP request that comes down
// it with NuoCAD's own tools over this tab's runtime (mcp/dispatch.ts), posts the answer back, and tells the bridge
// when the design or the command list changed. No DOM and no React: the app's agent.ts builds the surface from its
// worker, and the tests from a runtime in process.
//
// Step V7 (long calls): the agent's design changes run one at a time, each waiting its turn behind the one before (the
// worker runs them in order anyway), so a cancel the relay forwards (mcp/longCalls.ts's CANCEL_METHOD) can take back
// one that has not started: "removed". One already running answers "running": nothing stops a computation yet.
//
// Chrome asks the person, once per site, before a public page may reach 127.0.0.1 (Local Network Access): the first
// request waits for that answer, so it has no timeout. A denied permission and a bridge that is not running look the
// same to a page (a fetch that fails without a status), so the state names both.

import { bridgeRoot } from "../../compute/bridgeClient.js";
import { bearer, sseEvents } from "../../compute/net.js";
import { answerMcp, McpRequestError, type McpSurface } from "../../mcp/dispatch.js";
import { CANCEL_METHOD, changesDesign, relayRefusal, type CancelOutcome } from "../../mcp/longCalls.js";
import { isRecord } from "../../util/json.js";
import { errorText } from "../../util/error.js";

export type LinkState =
  | { readonly state: "connecting" }
  | { readonly state: "linked" }
  /** Another tab holds the link; `takeOver` moves it here. */
  | { readonly state: "taken"; readonly detail: string }
  /** The bridge does not take this tab's token: pair again. */
  | { readonly state: "unpaired"; readonly detail: string }
  /** No answer at all: the bridge is not running, or the browser's local-network permission was denied. Retried. */
  | { readonly state: "unreachable"; readonly detail: string }
  /** The bridge answered, but not as a relay does (an older bridge, no MCP SDK beside it). Retried. */
  | { readonly state: "failed"; readonly detail: string }
  | { readonly state: "off" };

/** A call the agent made, while it runs: the tool and the intent the agent gave, for the status chip. */
export interface AgentCall {
  readonly tool: string;
  readonly intent: string | null;
}

export interface AgentLinkOptions {
  readonly bridgeUrl: string;
  readonly token: string;
  readonly surface: McpSurface;
  readonly fetch: typeof fetch;
  /** Take the link over from another tab that holds it. */
  readonly takeover?: boolean;
  readonly onState: (s: LinkState) => void;
  /** A call started (a value) or ended (null). */
  readonly onCall?: (call: AgentCall | null) => void;
  /** Waits before linking again after the bridge went away: the first, and the longest. Default 2 s and 15 s. */
  readonly retryMs?: readonly [number, number];
}

export interface AgentLink {
  stop(): void;
  /** Tells the bridge something the runtime does not push changed in the tab (the user's selection), so subscribed
   *  agents are told. */
  tell(changed: "selection"): void;
}

export function startAgentLink(o: AgentLinkOptions): AgentLink {
  const root = bridgeRoot(o.bridgeUrl);
  const [firstRetry, longestRetry] = o.retryMs ?? [2000, 15_000];
  let stopped = false;
  let current: AbortController | null = null;
  let tabId: string | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let retry = firstRetry;
  let calls = 0;
  // The requests this tab holds, for a cancel: waiting their turn, or running.
  const held = new Map<string, { state: "queued" | "running" }>();
  // The end of the line of design changes: each waits for the one before.
  let turn: Promise<void> = Promise.resolve();
  const set = (s: LinkState) => !stopped && o.onState(s);

  const post = (path: string, body: unknown) =>
    o.fetch(`${root}${path}`, { method: "POST", headers: { ...bearer(o.token), "Content-Type": "application/json" }, body: JSON.stringify(body) });

  // The design changed under the agent (the user edited it), or a command was registered: subscribed agents are told.
  const stopPushes = o.surface.context.onPush((p) => {
    if (!tabId) return;
    void post("/v1/tab/events", { tabId, changed: p.kind === "revision" ? "revision" : "commands" }).catch(() => undefined);
  });

  const answer = async (id: string, method: string, params: unknown, linkedAs: string, session: string | undefined) => {
    const args = isRecord(params) && isRecord(params["arguments"]) ? params["arguments"] : {};
    const call = method === "tools/call" && isRecord(params) ? { tool: String(params["name"]), intent: typeof args["intent"] === "string" ? args["intent"] : null } : null;
    const tool = call ? o.surface.tools.find((t) => t.name === call.tool) : undefined;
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
    if (call) calls++, o.onCall?.(call);
    let body: Record<string, unknown>;
    // The revision around a tool call, for the bridge's debug window (it is not passed on to the agent).
    const before = o.surface.context.revision;
    try {
      const result = await answerMcp(o.surface, method, params, session);
      body = call ? { result, revision: { before, after: o.surface.context.revision } } : { result };
    } catch (e) {
      body = { error: e instanceof McpRequestError ? { code: e.code, message: e.message } : { message: errorText(e) } };
    } finally {
      if (call && --calls === 0) o.onCall?.(null);
      held.delete(id);
      release();
    }
    // An answer for a link that ended (the bridge restarted, another tab took over) goes nowhere: the bridge answered
    // the agent already.
    if (tabId !== linkedAs) return;
    await post("/v1/tab/answers", { tabId: linkedAs, id, ...body }).catch(() => undefined);
  };

  /** The relay asks to cancel request `target`: one still waiting its turn is removed (its own answer says so), one
   *  running finishes. */
  const cancel = (id: string, target: unknown, linkedAs: string) => {
    const entry = typeof target === "string" ? held.get(target) : undefined;
    let outcome: CancelOutcome = entry ? "running" : "unknown";
    if (entry?.state === "queued") {
      held.delete(target as string);
      outcome = "removed";
      void post("/v1/tab/answers", {
        tabId: linkedAs,
        id: target,
        result: relayRefusal({
          code: "Unavailable",
          what: "cancelled: it waited its turn and never ran; nothing was applied",
          recovery: "resend if you still want it; nothing was applied",
          sideEffects: "none",
          context: { cancelled: true },
        }),
      }).catch(() => undefined);
    }
    void post("/v1/tab/answers", { tabId: linkedAs, id, result: { outcome } }).catch(() => undefined);
  };

  const schedule = () => {
    if (stopped) return;
    retryTimer = setTimeout(() => void connect(false), retry);
    retry = Math.min(longestRetry, retry * 2);
  };

  const connect = async (takeover: boolean) => {
    if (stopped) return;
    if (!root) return set({ state: "failed", detail: `${o.bridgeUrl} is not a bridge address on this computer (http://127.0.0.1:<port>)` });
    const ctl = new AbortController();
    current = ctl;
    set({ state: "connecting" });
    let res: Response;
    try {
      res = await o.fetch(`${root}/v1/tab/requests${takeover ? "?takeover=1" : ""}`, { headers: { ...bearer(o.token), Accept: "text/event-stream" }, signal: ctl.signal, cache: "no-store" });
    } catch (e) {
      if (stopped || ctl.signal.aborted) return;
      set({ state: "unreachable", detail: `NuoCAD cannot reach the bridge at ${root}: it is not running, or this browser's permission to reach devices on your local network was denied (the site's settings). ${errorText(e)}` });
      return schedule();
    }
    if (res.status === 401) {
      tabId = null;
      return set({ state: "unpaired", detail: "The bridge does not know this tab's token: pair again in Preferences › Compute." });
    }
    if (!res.ok || !res.body) {
      const text = await res.text().catch(() => "");
      let message = text.slice(0, 300);
      try {
        const m = (JSON.parse(text) as { error?: { message?: unknown } }).error?.message;
        if (typeof m === "string") message = m;
      } catch {
        // not JSON: the text as it is
      }
      set({ state: "failed", detail: `The bridge answered ${res.status}${message ? `: ${message}` : ""}` });
      return schedule();
    }
    let refused: string | null = null;
    try {
      for await (const ev of sseEvents(res.body)) {
        const data: unknown = JSON.parse(ev.data || "null");
        if (ev.event === "hello" && isRecord(data) && typeof data["tabId"] === "string") {
          tabId = data["tabId"];
          retry = firstRetry;
          set({ state: "linked" });
        } else if (ev.event === "request" && isRecord(data) && typeof data["id"] === "string" && typeof data["method"] === "string" && tabId) {
          if (data["method"] === CANCEL_METHOD) cancel(data["id"], isRecord(data["params"]) ? data["params"]["id"] : null, tabId);
          else void answer(data["id"], data["method"], data["params"], tabId, typeof data["session"] === "string" ? data["session"] : undefined);
        } else if (ev.event === "refused" || ev.event === "unlinked") {
          refused = isRecord(data) && typeof data["reason"] === "string" ? data["reason"] : "another NuoCAD tab holds the agent link";
        }
      }
    } catch (e) {
      if (stopped || ctl.signal.aborted) return;
      tabId = null;
      set({ state: "unreachable", detail: `The link to the bridge broke: ${errorText(e)}` });
      return schedule();
    }
    tabId = null;
    if (stopped || ctl.signal.aborted) return;
    // Another tab holds the link, or took it over: this tab waits until the user takes it back.
    if (refused) return set({ state: "taken", detail: refused });
    set({ state: "unreachable", detail: "The bridge closed the link (it stopped or restarted)." });
    schedule();
  };

  void connect(o.takeover ?? false);
  return {
    stop() {
      if (stopped) return;
      stopped = true;
      tabId = null;
      if (retryTimer) clearTimeout(retryTimer);
      current?.abort();
      stopPushes();
      o.onState({ state: "off" });
    },
    tell(changed) {
      if (tabId) void post("/v1/tab/events", { tabId, changed }).catch(() => undefined);
    },
  };
}
