// Agent access (docs/plans/2026-12-18-agent-views.md, step V0): with Preferences › Compute & MCP › MCP & Agent access on and the
// tab paired with nuocad-bridge, a local agent (Claude Code, Codex) works in this tab over MCP. The tab runs NuoCAD's
// own tools on a runtime session of its own: a MessagePort `connect`ed to the app's worker (runtime/serve.ts), so what
// the agent changes reaches the user's view as any other client's change does (a pushed revision), and its undo
// history is the design's. The link to the bridge is link.ts; this file starts and stops it with the setting and keeps
// its state for the Preferences page and the status chip.
//
// In the desktop app (EL6 of docs/plans/2026-12-20-electron-edition.md) the same tools answer over IPC instead
// (windowLink.ts): the app's main process listens for agents itself, on the port the setting names, with no bridge and
// no pairing.

import { create } from "zustand";
import { bridgeDebugLink, findBridge } from "../../compute/bridgeClient.js";
import { errorText } from "../../util/error.js";
import { toolContext, type ToolContext } from "../../mcp/context.js";
import { nuocadResources } from "../../mcp/resources.js";
import { nuocadTools } from "../../mcp/tools.js";
import { userResources, userTools, withUserAnswer, type UserEndpoint } from "../../mcp/user.js";
import { viewResources, viewTools, withSelection, withUserView } from "../../mcp/view.js";
import { wrapTools } from "../../mcp/tool.js";
import { useStore } from "../store.js";
import { RuntimeClient, type Transport } from "../../runtime/client.js";
import { PROTOCOL, type Connect } from "../../runtime/protocol.js";
import { useCompute, type ComputeSettings } from "../compute.js";
import { startAgentLink, type AgentCall, type AgentLink, type LinkState } from "./link.js";
import { tabViewEndpoint } from "./view.js";
import { uiTools } from "../../mcp/ui.js";
import { tabUiEndpoint } from "./input.js";
import { appDesignLinkHandlers } from "./designLinks";
import { appRecoveryHandlers } from "./recovery";
import { useRecovery } from "../autosave";
import { startAsking, tabUserEndpoint } from "./ask.js";
import { agentActs, startUserFeed } from "./events.js";
import { APP_FILE_TOOL, appLinkHandlers, withAppLinkStates } from "./links.js";
import { startWindowLink } from "./windowLink.js";
import { desktop } from "../desktop.js";
import type { AgentServerState, DesktopAgent } from "../../electron/api.js";

interface AgentState {
  readonly link: LinkState;
  /** The call running now, for the status chip. */
  readonly call: AgentCall | null;
  /** Why the agent moved the user's view, for a few seconds after (V3), or null. */
  readonly showing: string | null;
  /** Why the MCP debug window did not open, until it next does. */
  readonly debugProblem: string | null;
  /** Where nuocad-bridge answers while the address set does not (it took another port of its range; V9), or null. */
  readonly found: string | null;
  /** The desktop app's MCP listener (EL6), or null in the browser. */
  readonly server: AgentServerState | null;
}

export const useAgent = create<AgentState>(() => ({ link: { state: "off" }, call: null, showing: null, debugProblem: null, found: null, server: null }));

/** The desktop app's Agent access, or null in the browser (or a desktop app without it). */
const desktopAgent = (): DesktopAgent | null => desktop()?.agent ?? null;

/** The address the last look for the bridge was made for: one look while the link stays unreachable. */
let lookedFor: string | null = null;

/** The link cannot reach the bridge at `url`: looks once for it on the other ports of its range, and offers what it
 *  finds (Preferences › Compute's "Use it"). */
function lookForBridge(url: string): void {
  if (lookedFor === url) return;
  lookedFor = url;
  void findBridge({ fetch: globalThis.fetch.bind(globalThis) }, url).then((found) => {
    if (useCompute.getState().settings.bridgeUrl === url) useAgent.setState({ found });
  });
}

let showingTimer: ReturnType<typeof setTimeout> | null = null;
/** The chip says `why` for 5 s: the agent is moving the user's view. */
export function sayShowing(why: string): void {
  if (showingTimer) clearTimeout(showingTimer);
  useAgent.setState({ showing: why });
  showingTimer = setTimeout(() => ((showingTimer = null), useAgent.setState({ showing: null })), 5000);
}

/** The worker the app runs on: the agent's session is a further client of it. */
let runtime: Transport | Worker | null = null;
let running: { readonly link: AgentLink; readonly client: RuntimeClient; readonly ctx: ToolContext; readonly url: string; readonly token: string; readonly stopWatching: () => void } | null = null;

/** A session of its own on the app's runtime, or null when the runtime is not a worker that takes further clients. */
function agentSession(): { client: RuntimeClient; ctx: ToolContext } | null {
  const worker = runtime as { postMessage?: (message: unknown, transfer: Transferable[]) => void } | null;
  if (typeof worker?.postMessage !== "function" || typeof MessageChannel !== "function") return null;
  const channel = new MessageChannel();
  try {
    worker.postMessage({ nuocad: PROTOCOL, kind: "connect", port: channel.port2 } satisfies Connect, [channel.port2]);
  } catch {
    return null;
  }
  const client = new RuntimeClient(channel.port1);
  const ctx = toolContext(client);
  // The context learns the design's revision now, so the debug window's first call reads "before" right.
  void ctx.state().catch(() => undefined);
  return { client, ctx };
}

function stop(): void {
  if (!running) return;
  const r = running;
  running = null;
  r.stopWatching();
  r.link.stop();
  r.ctx.dispose();
  void r.client.close();
  useAgent.setState({ call: null });
}

/** The tools an agent works with in this tab. */
function agentTools(endpoint: ReturnType<typeof tabViewEndpoint>, user: UserEndpoint, files: ReturnType<typeof appLinkHandlers>) {
  const ui = tabUiEndpoint();
  // Its clicks and keys are the agent's, not the user's, whatever they select or change (events.ts).
  const input = { input: (i: Parameters<typeof ui.input>[0]) => agentActs(() => ui.input(i)) };
  // The user tool answers what the user did and nothing the design holds, so it needs no note on either.
  return [...wrapTools([...nuocadTools({ files, override: { file: APP_FILE_TOOL } }), ...viewTools(endpoint), ...uiTools(input)], withSelection(endpoint), withUserView(endpoint), withAppLinkStates, withUserAnswer(user)), ...userTools(user)];
}

function start(s: ComputeSettings, takeover: boolean): void {
  const session = agentSession();
  if (!session) {
    useAgent.setState({ link: { state: "failed", detail: "This NuoCAD runs its CAD runtime where a second client cannot reach it, so an agent cannot work in it." } });
    return;
  }
  const endpoint = tabViewEndpoint({ onShow: sayShowing });
  const user = tabUserEndpoint();
  const files = { ...appLinkHandlers(), ...appDesignLinkHandlers(), ...(useRecovery.getState().on ? appRecoveryHandlers() : {}) };
  // The view tools look through this tab's viewport, a camera per MCP session (V2); every reply carries the user's
  // selection while something is selected, and every change's reply whether the user can see what it made (V3).
  // The ui tool sends a person's input, when the user allows it (V8). The user tool asks the user on a card over the
  // model, and tells what they did (V12).
  // Linked STEP files (step A3a): the app is their host, as the MCP server is (agent/links.ts): component.links with
  // what the page finds of each file, and component.update_links through the file tool. The same in the desktop app's
  // window, whose link carries them over IPC.
  const surface = { tools: agentTools(endpoint, user, files), resources: [...nuocadResources({ files }), ...viewResources(endpoint), ...userResources(user)], context: session.ctx };
  const onCall = (call: AgentCall | null) => useAgent.setState({ call });
  const d = desktopAgent();
  const link = d
    ? startWindowLink({ agent: d, surface, onCall, onState: (state) => useAgent.setState({ link: state }) })
    : startAgentLink({
        bridgeUrl: s.bridgeUrl,
        token: s.bridgeToken,
        surface,
        fetch: globalThis.fetch.bind(globalThis),
        takeover,
        onState: (state) => {
          useAgent.setState({ link: state, ...(state.state === "linked" ? { found: null } : {}) });
          if (state.state === "linked") lookedFor = null;
          else if (state.state === "unreachable") lookForBridge(s.bridgeUrl);
        },
        onCall,
      });
  // The selection changed: subscribed agents are told, at most every 100 ms.
  let told: ReturnType<typeof setTimeout> | null = null;
  const offSelection = useStore.subscribe((n, p) => {
    if (n.selection === p.selection || told) return;
    told = setTimeout(() => ((told = null), link.tell("selection")), 100);
  });
  // What the user did: subscribed agents are told that there is more, at most every 50 ms.
  let more: ReturnType<typeof setTimeout> | null = null;
  const endFeed = startUserFeed(() => (more ??= setTimeout(() => ((more = null), link.tell("user")), 50)));
  const stopAsking = startAsking();
  const stopWatching = () => {
    offSelection();
    // An open request closes first. The link ends with it, so whoever waits hears why from user.answer once it is back.
    stopAsking();
    endFeed();
    for (const t of [told, more]) if (t) clearTimeout(t);
  };
  running = { link, ...session, url: s.bridgeUrl, token: s.bridgeToken, stopWatching };
}

/** The port the desktop's listener was last asked for, on or off (null: not asked yet). */
let configured: { on: boolean; port: number } | null = null;
let configureSeq = 0;

/** Keeps the window's link aligned with the desktop listener: only linked while the listener is actually listening. */
function applyDesktopServer(server: AgentServerState): void {
  useAgent.setState({ server });
  const s = useCompute.getState().settings;
  const wantOn = s.agentAccess && runtime !== null;
  if (wantOn && server.state === "listening") {
    if (!running) start(s, false);
  } else {
    stop();
    useAgent.setState({ link: wantOn && server.state === "starting" ? { state: "connecting" } : { state: "off" } });
  }
}

/** The desktop app: its listener follows Agent access and the port, and the window links only while it is listening. */
function followDesktop(d: DesktopAgent, s: ComputeSettings): void {
  const want = { on: s.agentAccess && runtime !== null, port: s.agentPort };
  if (!configured || configured.on !== want.on || configured.port !== want.port) {
    configured = want;
    const seq = ++configureSeq;
    if (!want.on) {
      stop();
      useAgent.setState({ link: { state: "off" } });
    } else if (!running) {
      useAgent.setState({ link: { state: "connecting" } });
    }
    void d.configure(want).then((server) => {
      if (seq === configureSeq) applyDesktopServer(server);
    });
    return;
  }
  if (!want.on) {
    stop();
    useAgent.setState({ link: { state: "off" } });
  } else if (!running && useAgent.getState().server?.state === "listening") {
    start(s, false);
  }
}

/** Links when Agent access is on and the tab is paired, unlinks when either goes; a changed bridge address or token
 *  links anew. */
function follow(s: ComputeSettings): void {
  const d = desktopAgent();
  if (d) return followDesktop(d, s);
  const wanted = s.agentAccess && s.bridgeToken !== "" && runtime !== null;
  // A link this tab held and restarts at once is taken back: the bridge may not have seen the old stream close yet, and
  // would refuse the new one as another tab's.
  let held = false;
  if (running && (!wanted || running.url !== s.bridgeUrl || running.token !== s.bridgeToken)) {
    held = running.url === s.bridgeUrl && useAgent.getState().link.state === "linked";
    stop();
  }
  if (wanted && !running) start(s, held);
  if (!wanted) useAgent.setState({ link: s.agentAccess && !s.bridgeToken ? { state: "unpaired", detail: "Pair NuoCAD with the bridge first (below)." } : { state: "off" } });
}

let unsubscribe: (() => void) | null = null;

/** Called when the app mounts on its runtime (mount.tsx); answers the call that stops agent access again. */
export function attachAgentAccess(onRuntime: Transport | Worker): () => void {
  runtime = onRuntime;
  unsubscribe?.();
  desktopAgent()?.onState((server) => applyDesktopServer(server));
  unsubscribe = useCompute.subscribe((state, before) => {
    if (state.settings !== before.settings) follow(state.settings);
  });
  follow(useCompute.getState().settings);
  return () => {
    unsubscribe?.();
    unsubscribe = null;
    stop();
    runtime = null;
    const d = desktopAgent();
    if (d && configured?.on) void d.configure({ on: false, port: configured.port });
    configured = null;
    configureSeq++;
    useAgent.setState({ link: { state: "off" } });
  };
}

/** Moves the agent link to this tab from the one that holds it. */
export function takeOverAgentLink(): void {
  const s = useCompute.getState().settings;
  if (!s.agentAccess || !s.bridgeToken || runtime === null) return;
  stop();
  start(s, true);
}

/** Opens the bridge's MCP debug window in a new tab (docs/plans/2026-12-18-agent-views.md, step V1). The tab opens
 *  within the click, before the bridge answers: one opened after an await is a popup the browser blocks. */
export async function openDebugWindow(): Promise<void> {
  const d = desktopAgent();
  // The desktop app opens it in a window of its own, from its listener.
  if (d) return void useAgent.setState({ debugProblem: await d.openDebugWindow().then((why) => (why ? `The MCP debug window did not open: ${why}` : null)) });
  const s = useCompute.getState().settings;
  const w = window.open("", "_blank");
  if (!w) return useAgent.setState({ debugProblem: "The browser blocked the new tab: allow pop-ups for this site, or open the link nuocad-bridge printed when it started." });
  w.opener = null;
  try {
    const url = await bridgeDebugLink({ fetch: globalThis.fetch.bind(globalThis) }, s.bridgeUrl, s.bridgeToken);
    w.location.href = url;
    useAgent.setState({ debugProblem: null });
  } catch (e) {
    w.close();
    useAgent.setState({ debugProblem: `The MCP debug window did not open: ${errorText(e)}` });
  }
}

/** What the desktop's MCP listener says to the user. */
export function desktopServerText(v: AgentServerState): { readonly text: string; readonly good: boolean } {
  switch (v.state) {
    case "off":
      return { text: "Not listening.", good: false };
    case "starting":
      return { text: `Starting on port ${v.port}…`, good: false };
    case "listening":
      return { text: `Listening at http://127.0.0.1:${v.port}/mcp · ${v.sessions} agent session${v.sessions === 1 ? "" : "s"}.`, good: true };
    case "taken":
      return {
        text: `Port ${v.port} is in use by ${v.holder === "nuocad-bridge" ? "nuocad-bridge (agents set up for it reach the bridge, not this window): stop it, or" : v.holder ? `${v.holder}: stop it, or` : "another program:"} use another port.`,
        good: false,
      };
    case "failed":
      return { text: `NuoCAD could not listen on port ${v.port}: ${v.message}`, good: false };
  }
}

/** What the agent link's state says to the user. */
export function agentLinkText(l: LinkState): { readonly text: string; readonly good: boolean } {
  switch (l.state) {
    case "off":
      return { text: "Off.", good: false };
    case "connecting":
      return desktopAgent() ? { text: "Linking this window…", good: false } : { text: "Linking to the bridge… (Chrome may be asking whether NuoCAD may reach devices on your local network)", good: false };
    case "linked":
      return desktopAgent() ? { text: "Linked: an agent connected to NuoCAD works in this window.", good: true } : { text: "Linked: an agent connected to the bridge works in this tab.", good: true };
    case "taken":
      return { text: `Another NuoCAD tab holds the agent link. ${l.detail}`, good: false };
    case "unpaired":
    case "unreachable":
    case "failed":
      return { text: l.detail, good: false };
  }
}
