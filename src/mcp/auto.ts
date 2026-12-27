// nuocad-mcp's auto mode (docs/plans/2026-12-18-agent-views.md, step V10), after upstream's `solidcraft-cli mcp`
// modes (`docs/mcp.md` "Choosing a mode"): with no design file, nuocad-mcp relays to nuocad-bridge when a NuoCAD tab is
// linked to it (stdio in, the bridge's /mcp out, the port from bridge-current.port and the client credential from the
// bridge's state folder); otherwise it serves a headless runtime of its own, and before a later call looks again and
// moves to the tab, but only while that headless session has done no design work (no change landed, no file opened):
// moving would leave that work behind. After design work it stays headless, and its next reply after a tab appears
// says so. In the tab it stays in the tab: a lost bridge session (a restart, an eviction) is opened again once the
// bridge has a tab linked, never replaced by a design of its own, and its bridge sessions ask the bridge never to
// answer them from the bridge's own headless design (X-NuoCAD-Headless: no). The move sends tools/list_changed; the tool names are the same either way (the headless list carries `ui`,
// `user` and the long-call tools too), so a client that does not follow the notice (Codex) needs none.
//
// The front is an MCP server over stdio whose every request goes to the upstream of the moment, an MCP client: of the
// headless server in memory, or of the bridge over Streamable HTTP. Notifications come back the same way.
//
// The front alone uses SDK v2, which answers both the `initialize` handshake of the protocol up to 2025-11-25 and the
// revision 2026-07-28, whose clients may subscribe to what the user does (events.ts, step V12). One process serves one
// client, so the state kept here is that client's in either. The upstreams stay on SDK v1: the bridge's /mcp keeps a
// camera and running calls per session, and the new revision has no sessions.

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport, StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  CallToolResultSchema,
  ErrorCode,
  McpError,
  ResourceUpdatedNotificationSchema,
  ToolListChangedNotificationSchema,
} from "@modelcontextprotocol/sdk/types.js";
import type { Transport as ClientTransport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { McpServer, type JSONRPCMessage, type Transport } from "@modelcontextprotocol/server";
import { serveStdio, type StdioServerHandle } from "@modelcontextprotocol/server/stdio";
import { mcpTokenFile, readMcpTokenFile } from "../bridge/mcpToken.js";
import { portFile, portHolder, readPortFile } from "../bridge/portFile.js";
import { BRIDGE_NAME, DESKTOP_NAME, HEADLESS_HEADER } from "../compute/bridgeProtocol.js";
import { appendNote, BATCH_WAIT_MS, changesDesign, mayHaveLanded, relayRefusal } from "./longCalls.js";
import { NoFeed, userEventFeed } from "./events.js";
import { createServer, type ServerOptions } from "./server.js";
import type { ToolAnnotations } from "./tool.js";
import { USER_EVENTS_URI } from "./user.js";
import { SCENE_TOOL } from "./view.js";
import { errorText } from "../util/error.js";

/** Where requests go now: the headless server in memory, or the bridge's relay to the tab. */
export interface Upstream {
  readonly kind: "headless" | "tab";
  readonly client: Client;
  /** Where, for the log. */
  readonly where: string;
  close(): Promise<void>;
}

/** The bridge as a local program finds it: its address and the MCP client credential. */
export interface BridgeAddress {
  readonly url: string;
  readonly token: string;
}

/** The bridge's address from its state folder (bridge-current.port and bridge-mcp-token beside `stateFile`), or null
 *  when it wrote none (it is not running, or keeps no state). */
export function bridgeAddress(stateFile: string | null): BridgeAddress | null {
  const port = readPortFile(portFile(stateFile));
  const token = readMcpTokenFile(mcpTokenFile(stateFile));
  return port !== null && token !== null ? { url: `http://127.0.0.1:${port}`, token } : null;
}

const ours = (name: unknown): boolean => name === BRIDGE_NAME || name === DESKTOP_NAME;

/** Whether the bridge at `a` has a NuoCAD tab linked (its /mcp/status), within two seconds; false when it does not
 *  answer. The desktop app answers the same with its window (DESKTOP_NAME): it writes the same port file. A crashed
 *  bridge leaves that file behind, so the port is asked who listens there, without the credential, before it gets it. */
export async function tabLinked(a: BridgeAddress): Promise<boolean> {
  if (!ours(await portHolder(a.url))) return false;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 1000);
  try {
    const res = await fetch(`${a.url}/mcp/status`, { headers: { Authorization: `Bearer ${a.token}` }, signal: ctl.signal });
    if (!res.ok) return false;
    const body = (await res.json()) as { name?: unknown; linked?: unknown };
    return ours(body.name) && body.linked === true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
    ctl.abort(); // an answer not read (a refusal) is let go
  }
}

const CLIENT_INFO = { name: "nuocad-mcp", version: "auto" };

/** An upstream of the headless server `options` describes, over an in-memory pair. */
export async function headlessUpstream(options: ServerOptions): Promise<Upstream> {
  const server = createServer(options);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client(CLIENT_INFO);
  await client.connect(b);
  return { kind: "headless", client, where: "a design of its own", close: async () => (await client.close(), await server.close()) };
}

/** An upstream of the bridge at `a`, relaying to its linked tab. */
export async function tabUpstream(a: BridgeAddress): Promise<Upstream> {
  const client = new Client(CLIENT_INFO);
  // X-NuoCAD-Headless: no — this session's work is in the tab, so the bridge never answers it from its own design.
  const headers = { Authorization: `Bearer ${a.token}`, [HEADLESS_HEADER]: "no" };
  const transport = new StreamableHTTPClientTransport(new URL(`${a.url}/mcp`), { requestInit: { headers } });
  await client.connect(transport);
  // Closing ends the bridge session too (DELETE), so one let go does not hold a place among the bridge's sessions.
  const close = async () => {
    await transport.terminateSession().catch(() => undefined);
    await client.close();
  };
  return { kind: "tab", client, where: `the NuoCAD tab linked to nuocad-bridge at ${a.url}`, close };
}

export interface AutoOptions {
  readonly name: string;
  readonly version: string;
  /** The headless upstream, made when first needed. */
  readonly headless: () => Promise<Upstream>;
  /** The tab's upstream when a tab is linked now, else null; absent: never moves (--headless). */
  readonly tab?: () => Promise<Upstream | null>;
  /** Tool annotations by name, to know which calls are design work. */
  readonly annotations: ReadonlyMap<string, ToolAnnotations>;
  /** How often a headless session looks for a tab, at most. Default 2 s. */
  readonly lookEveryMs?: number;
  /** How often what the user did is read without a notice while an agent is subscribed to it. Default 5 s. */
  readonly eventsEveryMs?: number;
  readonly log?: (line: string) => void;
}

/** An HTTP status from the bridge's address that means this bridge session is gone: no such session (404), or a
 *  credential it no longer takes or another program on the port (401, 403, 405, or no MCP answer at all: the bridge
 *  restarted, maybe on another port). Every other status answers this request alone (a body too large, a 500 for one
 *  request) and is passed on: the session lives on. */
export const goneStatus = (code: number | undefined): boolean => code === undefined || code === -1 || code === 401 || code === 403 || code === 404 || code === 405;

/** The longest a relayed call may take: the relay answers Running past its own wait (an hour for a batch) first. */
const LONGEST_MS = BATCH_WAIT_MS + 60_000;

/** The front, for one client on one transport. */
export interface AutoServer {
  /** Serves the client on `transport` (one of either SDK's), in the protocol revision it opens with. */
  connect(transport: Transport | ClientTransport): Promise<void>;
  close(): Promise<void>;
}

/** `inner`, with each `subscriptions/listen` that comes in told to `onListen`: SDK v2 answers it itself, and the resources
 *  it names must be subscribed upstream before anything of them can come. */
function hearingListens(inner: Transport, onListen: (uris: readonly string[]) => void): Transport {
  const outer: Transport = {
    async start() {
      inner.onmessage = (message: JSONRPCMessage, ...more: []) => {
        if ("method" in message && message.method === "subscriptions/listen") {
          const wanted = (message.params as { notifications?: { resourceSubscriptions?: unknown } } | undefined)?.notifications?.resourceSubscriptions;
          if (Array.isArray(wanted)) onListen(wanted.filter((u): u is string => typeof u === "string"));
        }
        outer.onmessage?.(message, ...more);
      };
      inner.onclose = () => outer.onclose?.();
      inner.onerror = (e) => outer.onerror?.(e);
      await inner.start();
    },
    send: (message, options) => inner.send(message, options),
    close: () => inner.close(),
  };
  return outer;
}

/** The front server: every request to the upstream of the moment. */
export async function createAutoServer(o: AutoOptions): Promise<{ server: AutoServer; upstream: () => Upstream }> {
  const log = o.log ?? (() => undefined);
  const lookEveryMs = o.lookEveryMs ?? 2000;
  let up: Upstream = (o.tab ? await o.tab().catch(() => null) : null) ?? (await o.headless());
  log(`nuocad-mcp: serving ${up.where}${up.kind === "headless" && o.tab ? "; moves to a NuoCAD tab when one links, while nothing changed here" : ""}`);
  let designWork = false;
  let lastLook = Date.now();
  let note: string | null = null;
  let toldStays = false;
  // Requests running on the headless upstream: a move waits for them (a change may land, a read would lose its answer).
  let running = 0;
  let drained: (() => void)[] = [];
  let moving: Promise<void> | null = null;
  const waitIdle = async () => {
    while (running > 0) await new Promise<void>((r) => drained.push(r));
  };
  /** Resources subscribed upstream: the client's, and the user's events while an event type is subscribed. */
  const subscribed = new Set<string>();
  let followed = false;

  // The SDK makes a server for the revision the client opens with, and one more for a probe it then drops.
  const servers = new Set<McpServer>();
  const listChanged = () => servers.forEach((s) => void s.server.sendToolListChanged().catch(() => undefined));
  const wire = (u: Upstream) => {
    u.client.setNotificationHandler(ToolListChangedNotificationSchema, async () => listChanged());
    u.client.setNotificationHandler(ResourceUpdatedNotificationSchema, async (n) => {
      if (n.params.uri === USER_EVENTS_URI) events.noticed();
      if (subscribed.has(n.params.uri)) servers.forEach((s) => void s.server.sendResourceUpdated({ uri: n.params.uri }).catch(() => undefined));
    });
  };
  wire(up);

  /** Swaps the upstream for `next`: its notifications wired, the same resources subscribed, the old one closed. */
  const swap = async (next: Upstream) => {
    const old = up;
    up = next;
    wire(next);
    for (const uri of new Set([...subscribed, ...(followed ? [USER_EVENTS_URI] : [])])) await next.client.subscribeResource({ uri }).catch(() => undefined);
    await old.close().catch(() => undefined);
    listChanged();
    events.noticed();
  };

  /** Before a request: a headless session that did no design work moves to a tab that linked since. Concurrent callers
   *  share one check, and a move waits for every request still running on the headless upstream before swapping. */
  const maybeMove = async () => {
    if (moving) return moving;
    // Told it stays: it never moves now, so it stops looking (each look opens a bridge session).
    if (!o.tab || up.kind === "tab" || toldStays || Date.now() - lastLook < lookEveryMs) return;
    lastLook = Date.now();
    const run = (async () => {
      const next = await o.tab!().catch(() => null);
      if (!next) return;
      // Wait for every request still running on the headless upstream so a change lands (and marks designWork) and no
      // read loses its answer when the headless upstream closes.
      await waitIdle();
      if (up.kind === "tab" || designWork) {
        await next.close().catch(() => undefined);
        if (up.kind === "headless" && designWork && !toldStays) {
          toldStays = true;
          note = "A NuoCAD tab is linked to nuocad-bridge now, but this session stays on its own design: it changed that design, which the tab does not have. Save it (file.save) or start a new session to work in the tab.";
        }
        return;
      }
      await swap(next);
      note = `Moved to ${next.where}: this session now works on the design open there, which the user sees.`;
      log(`nuocad-mcp: moved to ${next.where}`);
    })().finally(() => {
      if (moving === run) moving = null;
    });
    moving = run;
    return run;
  };

  /** Whether `e` from the tab's upstream means the bridge session is gone (the bridge stopped or restarted, or dropped
   *  the session), not an answer. */
  const lost = (at: Upstream, e: unknown): boolean =>
    at.kind === "tab" &&
    ((e instanceof McpError && e.code === ErrorCode.ConnectionClosed) || (e instanceof StreamableHTTPError && goneStatus(e.code)) || e instanceof TypeError);
  /** After the tab's upstream was lost: a new session with the bridge when it has a tab linked again, else none yet
   *  (the next request tries again). Never the headless design: this session's work is in the tab. Requests that
   *  lost the same upstream share one attempt, so one new bridge session replaces it. */
  let reconnecting: { at: Upstream; done: Promise<boolean> } | null = null;
  const reconnect = (at: Upstream): Promise<boolean> => {
    if (up !== at) return Promise.resolve(true);
    if (reconnecting?.at === at) return reconnecting.done;
    const done = (async () => {
      const next = await o.tab?.().catch(() => null);
      if (!next) return false;
      await swap(next);
      log(`nuocad-mcp: reconnected to ${next.where}`);
      return true;
    })().finally(() => {
      if (reconnecting?.done === done) reconnecting = null;
    });
    reconnecting = { at, done };
    return done;
  };
  /** `f` on the upstream `at`, counted while it runs there when that is the headless one (a move waits for it). */
  const on = async <T>(at: Upstream, f: (u: Upstream) => Promise<T>): Promise<T> => {
    if (at.kind !== "headless") return f(at);
    running++;
    try {
      return await f(at);
    } finally {
      if (--running === 0) for (const r of drained.splice(0)) r();
    }
  };
  /** A read on the upstream, tried once more on a new bridge session when the old one was lost. */
  const read = async <T>(f: (u: Upstream) => Promise<T>): Promise<T> => {
    const at = up;
    try {
      return await on(at, f);
    } catch (e) {
      if (!lost(at, e) || !(await reconnect(at))) throw e;
      return f(up);
    }
  };
  const withNote = <T>(r: T): T => {
    if (!note) return r;
    const text = note;
    note = null;
    return appendNote(r, text);
  };

  const events = userEventFeed({
    read: async (uri) => {
      // A design of its own has no user at it: the feed starts once the session moved to a tab.
      if (up.kind === "headless") await maybeMove();
      if (up.kind === "headless") {
        if (!o.tab) throw new NoFeed("nuocad-mcp serves a design of its own here (a design file, or --headless), which no user has open");
        if (designWork) throw new NoFeed("this session changed a design of its own, which the user does not see, and stays on it. Save it (file.save) or start a new session to work in the open NuoCAD");
        return null;
      }
      const r = await read((u) => u.client.readResource({ uri })).catch((e: unknown) => {
        if (e instanceof McpError && e.code === ErrorCode.InvalidParams) throw new NoFeed("the open NuoCAD is too old to tell what the user does. Update it, or ask the user in the chat");
        throw e;
      });
      const text = r.contents[0] && "text" in r.contents[0] ? r.contents[0].text : null;
      return typeof text === "string" ? JSON.parse(text) : null;
    },
    subscribe: async (uri, on) => {
      followed = on;
      // Without the notices the feed is still read every few seconds.
      if (on) await read((u) => u.client.subscribeResource({ uri })).catch((e: unknown) => log(`nuocad-mcp: subscribe: ${errorText(e)}`));
      else if (!subscribed.has(uri)) await up.client.unsubscribeResource({ uri }).catch(() => undefined);
    },
    ...(o.eventsEveryMs !== undefined ? { everyMs: o.eventsEveryMs } : {}),
  });

  const subscribe = async (uri: string) => {
    await read((u) => u.client.subscribeResource({ uri }));
    subscribed.add(uri);
  };

  // The last tool list: a list never fails (an error loses the server for a client's session), so while the bridge is
  // gone it answers the list it had.
  let lastTools: Awaited<ReturnType<Client["listTools"]>> | null = null;
  const listTools = async (params: Params) => {
    await maybeMove();
    try {
      return (lastTools = await read((u) => u.client.listTools(params)));
    } catch (e) {
      if (lastTools) return lastTools;
      throw e;
    }
  };
  const callTool = async (params: Params & { name: string }, signal: AbortSignal) => {
    // The live 3D view's poll is not the agent's call: it neither moves the session nor takes the note that says it moved.
    if (params.name === SCENE_TOOL) return read((u) => u.client.request({ method: "tools/call", params: params }, CallToolResultSchema, { signal: signal }));
    await maybeMove();
    const at = up;
    const annotations = o.annotations.get(params.name);
    const change = at.kind === "headless" && changesDesign({ name: params.name, ...(annotations ? { annotations } : {}) });
    let r;
    try {
      // Design work is marked while the call still counts as running, so a move never sees it finished and not yet
      // marked. A change that may have landed counts: it succeeded, its refusal does not say nothing happened, or it
      // threw (cancelled, or the connection went), and the session keeps the design it may have changed.
      r = await on(at, async (u) => {
        try {
          const answer = await u.client.request({ method: "tools/call", params: params }, CallToolResultSchema, { signal: signal, timeout: LONGEST_MS });
          if (change && mayHaveLanded(answer)) designWork = true;
          return answer;
        } catch (e) {
          if (change) designWork = true;
          throw e;
        }
      });
    } catch (e) {
      if (!lost(at, e)) throw e;
      const back = await reconnect(at);
      return relayRefusal({
        code: "Unavailable",
        what: `the connection to nuocad-bridge went (${errorText(e)}); whether this call landed is unknown`,
        recovery: back
          ? `This session is connected to ${up.where} again: read the state, then call again.`
          : "Call again once nuocad-bridge runs with the NuoCAD tab linked.",
        sideEffects: "unknown",
        context: { tool: params.name },
      }) as Awaited<ReturnType<Client["callTool"]>>;
    }
    return withNote(r);
  };

  const serve = (): McpServer => {
    const instructions = up.client.getInstructions();
    const mcp = new McpServer({ name: o.name, version: o.version }, { capabilities: { tools: { listChanged: true }, resources: { subscribe: true } }, ...(instructions ? { instructions } : {}), extensions: [events.extension] });
    // The upstream's answers go on as they are: its SDK checked them against the same protocol.
    const on = mcp.server.setRequestHandler.bind(mcp.server) as unknown as (method: string, handler: (req: { params?: Params }, ctx: { mcpReq: { signal: AbortSignal } }) => Promise<unknown>) => void;
    on("tools/list", (req) => listTools(req.params ?? {}));
    on("tools/call", (req, ctx) => callTool(req.params as Params & { name: string }, ctx.mcpReq.signal));
    on("resources/list", (req) => read((u) => u.client.listResources(req.params)));
    on("resources/templates/list", (req) => read((u) => u.client.listResourceTemplates(req.params)));
    on("resources/read", async (req) => {
      await maybeMove();
      return read((u) => u.client.readResource(req.params as { uri: string }));
    });
    on("resources/subscribe", async (req) => {
      await subscribe((req.params as { uri: string }).uri);
      return {};
    });
    on("resources/unsubscribe", async (req) => {
      const uri = (req.params as { uri: string }).uri;
      subscribed.delete(uri);
      if (!(followed && uri === USER_EVENTS_URI)) await up.client.unsubscribeResource({ uri }).catch((e: unknown) => log(`nuocad-mcp: unsubscribe: ${errorText(e)}`));
      return {};
    });
    servers.add(mcp);
    mcp.server.onclose = () => void servers.delete(mcp);
    return mcp;
  };

  let handle: StdioServerHandle | null = null;
  let closed: Promise<void> | null = null;
  const end = () =>
    (closed ??= (async () => {
      await up.close().catch(() => undefined);
    })());
  return {
    server: {
      async connect(transport) {
        const heard = hearingListens(transport as Transport, (uris) => uris.forEach((uri) => {
          // Kept even when it fails now: the client is not told, and the next upstream is subscribed to it.
          subscribed.add(uri);
          void subscribe(uri).catch((e: unknown) => log(`nuocad-mcp: subscribe ${uri}: ${errorText(e)}`));
        }));
        handle = serveStdio(serve, { transport: heard, onerror: (e) => log(`nuocad-mcp: ${errorText(e)}`) });
        const left = heard.onclose;
        heard.onclose = () => (left?.(), void end());
      },
      async close() {
        await handle?.close();
        await end();
      },
    },
    upstream: () => up,
  };
}

/** A request's params as they came: each goes on to the upstream, whose SDK checks them. */
type Params = Record<string, unknown>;
