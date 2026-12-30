// The desktop window's end of the agent link (docs/plans/2026-12-20-electron-edition.md, step EL6; the agent-views
// plan's V6): the main process runs the bridge's relay (src/electron/agentServer.ts) and sends its MCP requests down
// IPC instead of the bridge's /v1/tab/ stream; this window answers each with NuoCAD's own tools over its runtime, as a
// tab does (answerer.ts), and tells the relay when the design or the command list changed. No pairing: the window is the
// app's own. No DOM and no React.

import type { DesktopAgent } from "../../electron/api.js";
import type { McpSurface } from "../../mcp/dispatch.js";
import { createAnswerer, type AgentCall, type Deliver, type Delivered } from "./answerer.js";
import type { AgentLink, LinkState } from "./link.js";

export interface WindowLinkOptions {
  readonly agent: DesktopAgent;
  readonly surface: McpSurface;
  readonly onState: (s: LinkState) => void;
  readonly onCall?: (call: AgentCall | null) => void;
}

export function startWindowLink(o: WindowLinkOptions): AgentLink {
  const answerer = createAnswerer({ surface: o.surface, ...(o.onCall ? { onCall: o.onCall } : {}) });
  let stopped = false;
  /** The link the relay named in its hello: an answer goes only to the link its request came by. */
  let linkId: string | null = null;
  const set = (s: LinkState) => !stopped && o.onState(s);

  const deliverTo =
    (linkedAs: string): Deliver =>
    async (body) =>
      linkId === linkedAs ? o.agent.answer(body).catch((): Delivered => ({ kind: "failed" })) : { kind: "gone" };

  const stopPushes = o.surface.context.onPush((p) => {
    if (linkId) o.agent.event(p.kind === "commands.changed" ? "commands" : "revision");
  });

  set({ state: "connecting" });
  o.agent.link((m) => {
    if (stopped) return;
    if (m.event === "hello") {
      const d = m.data as { tabId?: unknown } | null;
      linkId = typeof d?.tabId === "string" ? d.tabId : null;
      set(linkId ? { state: "linked" } : { state: "failed", detail: "The app's agent link answered without an id." });
    } else if (m.event === "request" && linkId) {
      answerer.handle(m.data, deliverTo(linkId));
    } else if (m.event === "ended" || m.event === "unlinked" || m.event === "refused") {
      linkId = null;
      answerer.abandon();
      set({ state: "connecting" });
    }
  });

  return {
    stop() {
      if (stopped) return;
      stopped = true;
      linkId = null;
      answerer.abandon();
      stopPushes();
      o.agent.unlink();
      o.onState({ state: "off" });
    },
    tell(changed) {
      if (linkId) o.agent.event(changed);
    },
  };
}
