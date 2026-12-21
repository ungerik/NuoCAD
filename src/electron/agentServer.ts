// The desktop edition's MCP listener (docs/plans/2026-12-20-electron-edition.md, step EL6; the agent-views plan's V6;
// design.md "Local MCP in browser and Electron"): the main process serves what nuocad-bridge serves a local agent, on
// 127.0.0.1 only, and the app's window is the tab its relay forwards to, linked over IPC (main.ts) instead of the
// bridge's /v1/tab/ routes. No pairing and no compute jobs: the window is the app's own, and compute runs in the main
// process already (compute.ts). No headless design either: design.md has a closed window answer an explicit MCP error.
//
//   - Host must be 127.0.0.1:<port> or localhost:<port>; a request with an Origin is refused (a web page), but the
//     debug window's own.
//   - /mcp and /mcp/status take the client credential the bridge keeps (bridge-mcp-token in its state folder), so one
//     `claude mcp add` or `codex mcp add` reaches whichever of the two runs; only one can listen on a port.
//   - /v1/health answers who listens (DESKTOP_NAME), without a credential, as the bridge's does.
//   - /debug is the bridge's MCP debug window (src/bridge/debug.ts), opened by the app in a window of its own.
//   - The port taken is written to bridge-current.port, as the bridge writes it (V9), and goes when the listener stops.
//   - A port another program holds is named (the bridge, by its /v1/health) with the next free one of the bridge's
//     range, for Preferences to offer.
//
// Node only, no Electron: the tests run it as it is.

import http from "node:http";
import { timingSafeEqual } from "node:crypto";
import type { AddressInfo } from "node:net";
import { createDebug, type Debug } from "../bridge/debug.js";
import { mcpClientToken, mcpSetupText, mcpTokenFile } from "../bridge/mcpToken.js";
import { portFile, readPortFile, removePortFile, writePortFile } from "../bridge/portFile.js";
import { createRelay, type Relay, type TabLink } from "../bridge/relay.js";
import { Tap } from "../bridge/tap.js";
import { BRIDGE_NAME, BRIDGE_PORT_RANGE, DESKTOP_NAME } from "../compute/bridgeProtocol.js";
import { errorText } from "../util/error.js";
import type { AgentDelivered, AgentDown, AgentServerState } from "./api.js";

/** What the agent is told the linked peer is, and what to ask the user with none linked. */
export const WINDOW_PEER = "NuoCAD window";
export const NO_WINDOW = "no NuoCAD window is linked (it is closed, or reloading): ask the user to open NuoCAD with Agent access on (Preferences › Compute), then call again";

/** The largest answer the window may send: the bridge's request cap (config.ts maxRequestBytes). */
export const MAX_ANSWER_BYTES = 48 * 2 ** 20;

export interface AgentServerOptions {
  readonly version: string;
  /** The bridge's state file (its config's stateFile: bridgeStateFile()): the client credential and the port file live
   *  beside it, shared with the bridge and nuocad-mcp. Null keeps both in memory (tests, or a config that keeps none). */
  readonly stateFile: string | null;
  /** Where the tool list the window sent last is kept, for an agent that starts while no window is linked. */
  readonly toolsFile: string | null;
  readonly log: (line: string) => void;
  /** The listener's state, at each change. */
  readonly onState: (state: AgentServerState) => void;
  /** The client credential (tests); by default the bridge's, kept beside `stateFile`. */
  readonly mcpToken?: string;
  /** The largest answer the window may send (tests); default MAX_ANSWER_BYTES. */
  readonly maxAnswerBytes?: number;
}

export interface AgentServer {
  /** Listens on `port` (on), or stops (off); answers the state reached. */
  configure(c: { readonly on: boolean; readonly port: number }): Promise<AgentServerState>;
  state(): AgentServerState;
  /** Links the window: what the relay sends goes to `down`. The window linked before (a reload's page) is unlinked. */
  linkWindow(down: (m: AgentDown) => void): void;
  /** The window's link ends (it reloaded, crashed, closed, or turned Agent access off): its calls answer Unavailable. */
  unlinkWindow(why: string): void;
  /** The window's answer to a request: refused past MAX_ANSWER_BYTES (the page then sends why instead). */
  answer(body: unknown): AgentDelivered;
  /** The window's runtime changed. */
  event(changed: unknown): void;
  /** A link that opens the MCP debug window once, or null while nothing listens. */
  debugLink(): string | null;
  /** The commands that add this listener to Claude Code and Codex, with the credential, or null while nothing listens. */
  setupText(): string | null;
  readonly mcpToken: string;
  close(): Promise<void>;
}

/** Who answers at `port`: the name its /v1/health gives (nuocad-bridge, another NuoCAD), or null (another program, or
 *  none), within a second. Whatever holds the port is a stranger: no redirect is followed, and at most 4 KiB is read. */
export async function portHolder(port: number): Promise<string | null> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 1000);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/v1/health`, { signal: ctl.signal, redirect: "manual" });
    if (!res.ok || !res.body) return null;
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 4096) return void reader.cancel().catch(() => undefined), null;
      chunks.push(value);
    }
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { name?: unknown };
    return typeof body.name === "string" && /^[\w.-]{1,40}$/.test(body.name) ? body.name : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Whether nothing listens on 127.0.0.1:`port` now. */
function portFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = http.createServer();
    s.once("error", () => resolve(false));
    s.listen(port, "127.0.0.1", () => s.close(() => resolve(true)));
  });
}

const json = (res: http.ServerResponse, status: number, body: unknown) => {
  const text = JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "Content-Length": Buffer.byteLength(text) });
  res.end(text);
};
const refuse = (res: http.ServerResponse, status: number, message: string) => json(res, status, { error: { code: status === 401 || status === 403 ? "auth" : "server", message } });

export function createAgentServer(o: AgentServerOptions): AgentServer {
  const stateFile = o.stateFile;
  let mcpToken = o.mcpToken ?? "";
  if (!mcpToken) {
    try {
      mcpToken = mcpClientToken(mcpTokenFile(stateFile));
    } catch (e) {
      o.log(`cannot keep the MCP client credential in ${mcpTokenFile(stateFile)}: ${errorText(e)}; this one lasts until the app quits`);
      mcpToken = mcpClientToken(null);
    }
  }
  const tokenBytes = Buffer.from(mcpToken);
  const isMcpToken = (auth: string | null) => {
    const b = Buffer.from(auth ?? "");
    return b.length === tokenBytes.length && timingSafeEqual(b, tokenBytes);
  };

  const maxAnswerBytes = o.maxAnswerBytes ?? MAX_ANSWER_BYTES;
  const tap = new Tap({});
  const relay: Relay = createRelay({
    version: o.version,
    log: o.log,
    tap,
    maxAnswerBytes,
    toolsFile: o.toolsFile,
    peer: WINDOW_PEER,
    noLink: NO_WINDOW,
  });
  // The debug window's access lasts as long as the listener it opened on: each listener gets its own (stop renews it), so
  // a debug page left open after a port change holds a credential nothing answers to.
  const newDebug = (): Debug => createDebug({ version: o.version, tap, relay: () => relay, relayProblem: () => null, log: o.log });
  let debug = newDebug();

  let state: AgentServerState = { state: "off" };
  const set = (s: AgentServerState) => {
    state = s;
    o.onState(s);
  };
  relay.subscribe((e) => {
    if (e.kind === "status" && state.state === "listening") set({ state: "listening", port: state.port, ...e.status });
  });

  /** The window's link, while it holds one. */
  let windowLink: TabLink | null = null;
  const unlinkWindow = (why: string) => {
    const l = windowLink;
    windowLink = null;
    l?.close(why);
  };

  let server: http.Server | null = null;
  let port: number | null = null;
  /** The port the port file named before this listener wrote its own (a bridge running beside the app), to name again
   *  when it stops while that one still answers. */
  let portBefore: number | null = null;
  /** The configure in progress: one at a time, in the order asked. */
  let configureQueue: Promise<unknown> = Promise.resolve();

  const handle = async (req: http.IncomingMessage, res: http.ServerResponse) => {
    try {
      const host = req.headers.host;
      if (port === null || (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`)) return refuse(res, 403, `NuoCAD answers only at 127.0.0.1:${port} or localhost:${port}`);
      const origin = req.headers.origin;
      const url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
      const auth = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? "")?.[1] ?? null;
      if (url.pathname === "/debug" || url.pathname.startsWith("/debug/")) {
        if (origin !== undefined && origin !== `http://${host}`) return refuse(res, 403, "the debug window's routes answer only its own page");
        return await debug.handle(req, res, url, auth);
      }
      if (origin !== undefined) return refuse(res, 403, "NuoCAD's MCP endpoint is for local agents, not web pages");
      const route = `${req.method} ${url.pathname}`;
      if (route === "GET /v1/health") return json(res, 200, { ok: true, name: DESKTOP_NAME, version: o.version });
      if (route === "GET /mcp/status" || url.pathname === "/mcp") {
        if (!isMcpToken(auth)) return refuse(res, 401, "NuoCAD's MCP endpoint needs the client credential: Preferences › Compute › Agent access › Copy Setup Commands gives the commands that add it to Claude Code and Codex");
        if (route === "GET /mcp/status") return json(res, 200, { name: DESKTOP_NAME, ...relay.status() });
        return await relay.mcp(req, res);
      }
      return refuse(res, 404, `nothing at ${route}`);
    } catch (e) {
      if (!res.headersSent) refuse(res, 500, errorText(e));
      else res.end();
    }
  };

  const stop = async () => {
    const s = server, p = port, before = portBefore;
    server = null;
    port = null;
    portBefore = null;
    if (!s) return;
    debug.close();
    debug = newDebug();
    const file = portFile(stateFile);
    if (p !== null && removePortFile(file, p) && file && before !== null && before !== p && (await portHolder(before)) === BRIDGE_NAME) {
      try {
        writePortFile(file, before);
      } catch (e) {
        o.log(`could not name port ${before} in the port file again: ${errorText(e)}`);
      }
    }
    await new Promise<void>((resolve) => {
      s.close(() => resolve());
      s.closeAllConnections();
    });
  };

  const start = async (want: number): Promise<AgentServerState> => {
    set({ state: "starting", port: want });
    const s = http.createServer((req, res) => void handle(req, res));
    try {
      await new Promise<void>((resolve, reject) => {
        s.once("error", reject);
        // Loopback only: never 0.0.0.0, never another interface.
        s.listen(want, "127.0.0.1", () => (s.off("error", reject), resolve()));
      });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EADDRINUSE") return { state: "failed", port: want, message: errorText(e) };
      const holder = await portHolder(want);
      let free: number | null = null;
      for (let p = want + 1; p < Math.min(65536, want + BRIDGE_PORT_RANGE); p++) {
        if (await portFree(p)) {
          free = p;
          break;
        }
      }
      return { state: "taken", port: want, holder, free };
    }
    server = s;
    port = (s.address() as AddressInfo).port;
    // An error after the listen (the system refusing a connection, out of file handles) is told, never thrown: an
    // unheard 'error' would end the app's main process, and its window with the design.
    s.on("error", (e) => {
      o.log(`agent access: the listener failed: ${errorText(e)}`);
      if (server === s) set({ state: "failed", port: want, message: errorText(e) });
    });
    try {
      const file = portFile(stateFile);
      portBefore = readPortFile(file);
      if (file) writePortFile(file, port);
    } catch (e) {
      o.log(`could not write the port file: ${errorText(e)}`);
    }
    o.log(`agent access: MCP on http://127.0.0.1:${port}/mcp`);
    return { state: "listening", port, ...relay.status() };
  };

  const configure = async (c: { readonly on: boolean; readonly port: number }): Promise<AgentServerState> => {
    if (!c.on) {
      await stop();
      return { state: "off" };
    }
    // The same port already: nothing to do. Port 0 asks for any free one (tests).
    if (server && (c.port === port || c.port === 0)) return state;
    await stop();
    return start(c.port);
  };

  return {
    mcpToken,
    configure(c) {
      const next = configureQueue.then(() => configure(c)).then((s) => (set(s), s));
      configureQueue = next.catch(() => undefined);
      return next;
    },
    state: () => state,
    linkWindow(down) {
      unlinkWindow("the window linked again");
      windowLink = relay.link({ send: (event, data) => down({ event, data }), end: () => down({ event: "ended", data: null }) }, { takeover: true });
    },
    unlinkWindow,
    answer(body) {
      if (!windowLink) return { kind: "gone" };
      // The bridge's cap on a tab's answer holds here too.
      let size: number;
      try {
        size = Buffer.byteLength(JSON.stringify(body) ?? "");
      } catch {
        return { kind: "failed" };
      }
      if (size > maxAnswerBytes) return { kind: "too_large", max: maxAnswerBytes };
      return windowLink.answer(body) ? { kind: "ok" } : { kind: "gone" };
    },
    event: (changed) => void windowLink?.event(changed),
    debugLink: () => (port === null ? null : debug.link(`http://127.0.0.1:${port}`, true)),
    setupText: () => (port === null ? null : mcpSetupText(port, mcpToken, "the NuoCAD desktop app's window, with Agent access on")),
    async close() {
      unlinkWindow("the app quit");
      debug.close();
      await stop();
      await relay.close();
    },
  };
}
