// The tab's end of the agent link (docs/plans/2026-12-18-agent-views.md, step V0; the bridge's end is
// src/bridge/relay.ts): it holds GET /v1/tab/requests open on nuocad-bridge, has each MCP request that comes down it
// answered (answerer.ts: NuoCAD's own tools over this tab's runtime, design changes one at a time, V7's cancel), posts
// the answer back, and tells the bridge when the design or the command list changed. No DOM and no React: the app's
// agent.ts builds the surface from its worker, and the tests from a runtime in process. The desktop's window links
// over IPC instead (windowLink.ts).
//
// Chrome asks the person, once per site, before a public page may reach 127.0.0.1 (Local Network Access): the first
// request waits for that answer, so it has no timeout. A denied permission and a bridge that is not running look the
// same to a page (a fetch that fails without a status), so the state names both.

import { bridgeRoot } from "../../compute/bridgeClient.js";
import type { TabEvent } from "../../compute/bridgeProtocol.js";
import { bearer, sseEvents } from "../../compute/net.js";
import { pageOf } from "../../mcp/apps.js";
import type { McpSurface } from "../../mcp/dispatch.js";
import { isRecord } from "../../util/json.js";
import { errorText } from "../../util/error.js";
import { createAnswerer, type AgentCall, type Deliver } from "./answerer.js";

export type { AgentCall } from "./answerer.js";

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
  /** Tells the bridge something the runtime does not push changed in the tab (the user's selection, what the user did), so subscribed
   *  agents are told. */
  tell(changed: Extract<TabEvent, "selection" | "user">): void;
}

export function startAgentLink(o: AgentLinkOptions): AgentLink {
  const root = bridgeRoot(o.bridgeUrl);
  const [firstRetry, longestRetry] = o.retryMs ?? [2000, 15_000];
  let stopped = false;
  let current: AbortController | null = null;
  let tabId: string | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let retry = firstRetry;
  /** The app pages the linked bridge serves, by its hello. One up to v0.10.0 names none and has none: this tab, which a
   *  website may bring up to date before the user's bridge, then lists no tool that shows one (show_design). */
  let pages: readonly unknown[] = [];
  const surface: McpSurface = {
    ...o.surface,
    get tools() {
      return o.surface.tools.filter((t) => pageOf(t._meta) === null || pages.includes(pageOf(t._meta)));
    },
  };
  const answerer = createAnswerer({ surface, ...(o.onCall ? { onCall: o.onCall } : {}) });
  const set = (s: LinkState) => !stopped && o.onState(s);

  const post = (path: string, body: unknown) =>
    o.fetch(`${root}${path}`, { method: "POST", headers: { ...bearer(o.token), "Content-Type": "application/json" }, body: JSON.stringify(body) });

  // The design changed under the agent (the user edited it), or a command was registered: subscribed agents are told.
  const stopPushes = o.surface.context.onPush((p) => {
    if (!tabId) return;
    void post("/v1/tab/events", { tabId, changed: p.kind === "commands.changed" ? "commands" : "revision" }).catch(() => undefined);
  });

  /** Answers go to the link a request came by: one that ended since (the bridge restarted, another tab took over) takes
   *  none, since the bridge answered the agent already. A body over the bridge's cap is refused 413. */
  const deliverTo =
    (linkedAs: string): Deliver =>
    async (body) => {
      if (tabId !== linkedAs) return { kind: "gone" };
      // A POST the network refused (the bridge restarting, a dropped connection) found no bridge to take the answer:
      // gone, as an ended link is (the bridge answers the agent itself), never "failed", which would tell the agent the
      // answer holds data the link cannot carry.
      const res = await post("/v1/tab/answers", { tabId: linkedAs, ...body }).catch(() => null);
      if (!res) return { kind: "gone" };
      return res.ok ? { kind: "ok" } : res.status === 413 ? { kind: "too_large", max: null } : { kind: "gone" };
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
          pages = Array.isArray(data["pages"]) ? data["pages"] : [];
          retry = firstRetry;
          set({ state: "linked" });
        } else if (ev.event === "request" && tabId) {
          answerer.handle(data, deliverTo(tabId));
        } else if (ev.event === "refused" || ev.event === "unlinked") {
          refused = isRecord(data) && typeof data["reason"] === "string" ? data["reason"] : "another NuoCAD tab holds the agent link";
        }
      }
    } catch (e) {
      // The link ended: the calls still waiting their turn never run (their answers would have nowhere to go).
      answerer.abandon();
      if (stopped || ctl.signal.aborted) return;
      tabId = null;
      set({ state: "unreachable", detail: `The link to the bridge broke: ${errorText(e)}` });
      return schedule();
    }
    tabId = null;
    answerer.abandon();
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
      answerer.abandon();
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
