// nuocad-bridge's MCP relay (docs/design.md "Local MCP in browser and Electron"; docs/plans/2026-12-18-agent-views.md,
// step V0): a local agent (Claude Code, Codex) speaks MCP over Streamable HTTP at /mcp, and the relay forwards its tool
// and resource requests to the one NuoCAD tab linked to it, which runs NuoCAD's tools against its own design. The relay
// knows routing, not CAD.
//
// The tab's link, as GATE-LOCAL-BRIDGE settled it (scripts/gates/local-bridge/README.md): the tab holds
// GET /v1/tab/requests open, an event stream down which each request comes, and posts each answer to
// POST /v1/tab/answers; POST /v1/tab/events tells the relay the design or the command list changed. The tab's token is
// the one pairing gave (the bridge's checks are server.ts's); the agent's is the client credential (mcpToken.ts).
//
// What the gate taught, kept here:
//   - tools/list always answers NuoCAD's real tools, linked or not: Codex does not follow tools/list_changed, and an
//     error from tools/list loses the server for a client's whole session. Without a tab the list is the one the last
//     tab sent (kept in the bridge's state directory), or the package's own before any tab linked; a call then answers
//     Unavailable. A mutation is never queued for a tab that comes back.
//   - One tab holds the link; another is refused unless it asks to take over.
//   - A request the tab does not answer in time, or a tab that goes mid-request, answers Unavailable with its side
//     effects unknown: the agent reads the state before calling again.
//   - Claude Code never ends its session, so the relay keeps at most `maxSessions` and closes the least recently used.

import { randomUUID } from "node:crypto";
import fs from "node:fs";
import type http from "node:http";
import path from "node:path";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  CallToolRequestSchema,
  ErrorCode,
  ListResourcesRequestSchema,
  ListResourceTemplatesRequestSchema,
  ListToolsRequestSchema,
  McpError,
  ReadResourceRequestSchema,
  SubscribeRequestSchema,
  UnsubscribeRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import type { ErrorBase } from "../ops/errors.js";
import type { ToolContext } from "../mcp/context.js";
import { callToolResult, resourceList, resourceTemplateList } from "../mcp/dispatch.js";
import { matchTemplate, nuocadResources, type Resource } from "../mcp/resources.js";
import { listTools, refusal } from "../mcp/tool.js";
import { defaultInstructions, nuocadTools } from "../mcp/tools.js";
import { errorText } from "../util/error.js";
import { isRecord } from "../util/json.js";

const HEARTBEAT_MS = 15_000;

export interface RelayOptions {
  readonly version: string;
  readonly log: (line: string) => void;
  /** How long a forwarded request waits for the tab. Default 60 s. */
  readonly timeoutMs?: number;
  /** The largest answer a tab may post. */
  readonly maxAnswerBytes: number;
  /** Where the tool list the last tab sent is kept, so an agent starting with no tab linked still lists the tools;
   *  null keeps it in memory only. */
  readonly toolsFile: string | null;
  /** MCP sessions kept at once; past it the least recently used is closed. Default 64. */
  readonly maxSessions?: number;
}

export interface RelayStatus {
  readonly linked: boolean;
  readonly sessions: number;
}

export interface Relay {
  /** A request under /v1/tab/ from a paired tab (server.ts checked Host, Origin and the token). */
  tab(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void>;
  /** A request to /mcp from an agent that sent the client credential. */
  mcp(req: http.IncomingMessage, res: http.ServerResponse): Promise<void>;
  status(): RelayStatus;
  close(): Promise<void>;
}

/** What a tab tells the relay changed in its runtime. */
type TabEvent = "revision" | "commands";

interface Tab {
  readonly id: string;
  send(event: string, data: unknown): void;
  end(): void;
}

interface Waiting {
  readonly tabId: string;
  readonly method: string;
  resolve(v: unknown): void;
  reject(e: Error): void;
  readonly timer: ReturnType<typeof setTimeout>;
}

interface Session {
  readonly transport: StreamableHTTPServerTransport;
  readonly server: Server;
  lastUsed: number;
  readonly subscribed: Set<string>;
}

/** The tab did not answer: the request may or may not have run there. */
class TabUnavailable extends Error {
  constructor(
    message: string,
    readonly sideEffects: ErrorBase["sideEffects"],
  ) {
    super(message);
  }
}

/** An error the tab answered for a request (an unknown resource, say), with its JSON-RPC code when it gave one. */
class TabRefused extends Error {
  constructor(
    message: string,
    readonly code: number | null,
  ) {
    super(message);
  }
}

const NO_TAB = "no NuoCAD tab is linked to the bridge: ask the user to open NuoCAD and turn on Agent access (Preferences › Compute)";

/** The list an agent gets before any tab linked: NuoCAD's tools as the tab serves them, their command lists empty. */
async function packageTools(): Promise<unknown[]> {
  const noCommands = { commands: async () => [] } as unknown as ToolContext;
  return listTools(nuocadTools(), noCommands);
}

function readToolsFile(file: string | null): unknown[] | null {
  if (!file) return null;
  try {
    const v = JSON.parse(fs.readFileSync(file, "utf8")) as { tools?: unknown };
    return Array.isArray(v.tools) && v.tools.every((t) => isRecord(t) && typeof t["name"] === "string") ? v.tools : null;
  } catch {
    return null;
  }
}

function writeToolsFile(file: string | null, tools: unknown[], log: (l: string) => void): void {
  if (!file) return;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ savedAt: new Date().toISOString(), tools }));
    fs.renameSync(tmp, file);
  } catch (e) {
    log(`could not keep the tool list in ${file}: ${errorText(e)}`);
  }
}

export function createRelay(options: RelayOptions): Relay {
  const { log } = options;
  const timeoutMs = options.timeoutMs ?? 60_000;
  const maxSessions = options.maxSessions ?? 64;
  // The resources' URIs and what changes them are the package's own, the same in every tab: subscriptions are kept here.
  const resources: readonly Resource[] = nuocadResources();
  const instructions = defaultInstructions();
  let lastTools: unknown[] | null = readToolsFile(options.toolsFile);
  let tab: Tab | null = null;
  const waiting = new Map<string, Waiting>();
  const sessions = new Map<string, Session>();

  const eachSession = (f: (s: Session) => Promise<void>) => {
    for (const s of sessions.values()) void f(s).catch(() => undefined);
  };
  const toolsChanged = () => eachSession((s) => s.server.sendToolListChanged());

  const unlink = (t: Tab, why: string) => {
    if (tab !== t) return;
    tab = null;
    log(`agent access: the NuoCAD tab unlinked (${why})`);
    for (const [id, w] of waiting) {
      if (w.tabId !== t.id) continue;
      clearTimeout(w.timer);
      waiting.delete(id);
      w.reject(new TabUnavailable(`the NuoCAD tab went away before it answered (${why})`, "unknown"));
    }
    toolsChanged();
  };

  /** Sends a request down the linked tab's stream; answers what the tab answered. */
  const forward = (method: string, params: unknown): Promise<unknown> => {
    const t = tab;
    if (!t) return Promise.reject(new TabUnavailable(NO_TAB, "none"));
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        waiting.delete(id);
        reject(new TabUnavailable(`the NuoCAD tab did not answer within ${timeoutMs >= 1000 ? `${Math.round(timeoutMs / 1000)} s` : `${timeoutMs} ms`}`, "unknown"));
      }, timeoutMs);
      waiting.set(id, { tabId: t.id, method, resolve, reject, timer });
      t.send("request", { id, method, params });
    });
  };

  /** A refusal for an agent: the tab's own JSON-RPC error, or an internal one naming why it failed. */
  const asMcpError = (e: unknown): McpError => {
    if (e instanceof McpError) return e;
    if (e instanceof TabRefused) return new McpError(e.code ?? ErrorCode.InternalError, e.message);
    return new McpError(ErrorCode.InternalError, e instanceof TabUnavailable ? `Unavailable: ${e.message}` : errorText(e));
  };

  const mcpServer = (): Server => {
    const server = new Server(
      { name: "nuocad", version: options.version },
      { capabilities: { tools: { listChanged: true }, resources: { subscribe: true, listChanged: false } }, instructions },
    );
    server.setRequestHandler(ListToolsRequestSchema, async () => {
      if (tab) {
        try {
          const r = (await forward("tools/list", {})) as { tools?: unknown };
          if (Array.isArray(r?.tools)) {
            lastTools = r.tools;
            writeToolsFile(options.toolsFile, r.tools, log);
          }
          return r as { tools: [] };
        } catch (e) {
          // Never an error from tools/list (a client drops the server for its session): the list the tab last sent
          // still names the tools.
          if (!(e instanceof TabUnavailable)) log(`agent access: the tab could not list its tools (${errorText(e)}); answering the list it sent last`);
        }
      }
      return { tools: (lastTools ?? (await packageTools())) as [] };
    });
    server.setRequestHandler(CallToolRequestSchema, async (req) => {
      try {
        return (await forward("tools/call", req.params)) as { content: [] };
      } catch (e) {
        if (e instanceof TabUnavailable) {
          return callToolResult(
            refusal({
              code: "Unavailable",
              what: e.message,
              recovery: e.sideEffects === "none" ? "ask the user to open NuoCAD and turn on Agent access, then call again" : "read the state (get_state, or get_operation with the operationId) before calling again: the change may have landed",
              sideEffects: e.sideEffects,
              context: { tool: req.params.name },
            }),
          ) as unknown as { content: [] };
        }
        throw asMcpError(e);
      }
    });
    const listOr = (method: string, fallback: () => unknown) => async () => {
      if (!tab) return fallback();
      try {
        return await forward(method, {});
      } catch (e) {
        if (e instanceof TabUnavailable) return fallback();
        throw asMcpError(e);
      }
    };
    server.setRequestHandler(ListResourcesRequestSchema, listOr("resources/list", () => resourceList(resources)) as () => Promise<{ resources: [] }>);
    server.setRequestHandler(ListResourceTemplatesRequestSchema, listOr("resources/templates/list", () => resourceTemplateList(resources)) as () => Promise<{ resourceTemplates: [] }>);
    server.setRequestHandler(ReadResourceRequestSchema, async (req) => {
      try {
        return (await forward("resources/read", req.params)) as { contents: [] };
      } catch (e) {
        throw asMcpError(e);
      }
    });
    const known = (uri: string) => resources.some((r) => r.uri === uri || (r.uriTemplate !== undefined && matchTemplate(r.uriTemplate, uri) !== null));
    server.setRequestHandler(SubscribeRequestSchema, async (req, extra) => {
      if (!known(req.params.uri)) throw new McpError(ErrorCode.InvalidParams, `no resource ${req.params.uri}`);
      if (extra.sessionId) sessions.get(extra.sessionId)?.subscribed.add(req.params.uri);
      return {};
    });
    server.setRequestHandler(UnsubscribeRequestSchema, async (req, extra) => {
      if (extra.sessionId) sessions.get(extra.sessionId)?.subscribed.delete(req.params.uri);
      return {};
    });
    return server;
  };

  /** The tab's runtime changed: a new command list, or a design another client (the user) changed. */
  const changed = (what: TabEvent) => {
    if (what === "commands") toolsChanged();
    eachSession(async (s) => {
      for (const uri of s.subscribed) {
        const r = resources.find((x) => x.uri === uri || (x.uriTemplate !== undefined && matchTemplate(x.uriTemplate, uri)));
        if (r?.changesWith?.includes(what)) await s.server.sendResourceUpdated({ uri });
      }
    });
  };

  const json = (res: http.ServerResponse, status: number, body: unknown) => {
    const text = JSON.stringify(body);
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "Content-Length": Buffer.byteLength(text) });
    res.end(text);
  };
  const readBody = (req: http.IncomingMessage, cap: number): Promise<unknown> =>
    new Promise((resolve, reject) => {
      const parts: Buffer[] = [];
      let n = 0, done = false;
      req.on("data", (c: Buffer) => {
        if (done) return;
        n += c.length;
        if (n > cap) {
          done = true;
          req.resume();
          reject(new Error(`the body is over ${cap} bytes`));
        } else parts.push(c);
      });
      req.on("end", () => {
        if (done) return;
        done = true;
        try {
          resolve(JSON.parse(Buffer.concat(parts).toString("utf8") || "null"));
        } catch {
          reject(new Error("the body is not JSON"));
        }
      });
      req.on("error", (e) => !done && ((done = true), reject(e)));
    });

  return {
    async tab(req, res, url) {
      const route = `${req.method} ${url.pathname}`;
      if (route === "GET /v1/tab/requests") {
        const takeover = url.searchParams.get("takeover") === "1";
        res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", Connection: "keep-alive", "X-Accel-Buffering": "no" });
        const write = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        if (tab && !takeover) {
          write("refused", { reason: "another NuoCAD tab holds the agent link: take over to move it here" });
          return void res.end();
        }
        const t: Tab = { id: randomUUID(), send: write, end: () => res.end() };
        if (tab) {
          const old = tab;
          old.send("unlinked", { reason: "another NuoCAD tab took over the agent link" });
          unlink(old, "another tab took over");
          old.end();
        }
        tab = t;
        log("agent access: a NuoCAD tab linked");
        write("hello", { tabId: t.id });
        const beat = setInterval(() => res.write(": keep-alive\n\n"), HEARTBEAT_MS);
        res.on("close", () => {
          clearInterval(beat);
          unlink(t, "its link closed");
        });
        toolsChanged();
        return;
      }
      if (route === "POST /v1/tab/answers") {
        let body: unknown;
        try {
          body = await readBody(req, options.maxAnswerBytes);
        } catch (e) {
          return json(res, 413, { error: { code: "too_large", message: errorText(e) } });
        }
        const b = isRecord(body) ? body : {};
        const w = typeof b["id"] === "string" ? waiting.get(b["id"]) : undefined;
        if (!w || w.tabId !== b["tabId"]) return json(res, 409, { error: { code: "malformed", message: "no request with that id waits for this tab (it timed out, or another tab took over)" } });
        waiting.delete(b["id"] as string);
        clearTimeout(w.timer);
        const err = isRecord(b["error"]) ? b["error"] : null;
        if (err) w.reject(new TabRefused(typeof err["message"] === "string" ? err["message"] : "the tab answered an error", typeof err["code"] === "number" ? err["code"] : null));
        else w.resolve(b["result"]);
        return json(res, 200, { ok: true });
      }
      if (route === "POST /v1/tab/events") {
        let body: unknown;
        try {
          body = await readBody(req, 4096);
        } catch (e) {
          return json(res, 400, { error: { code: "malformed", message: errorText(e) } });
        }
        const b = isRecord(body) ? body : {};
        if (!tab || b["tabId"] !== tab.id) return json(res, 409, { error: { code: "malformed", message: "this tab does not hold the agent link" } });
        if (b["changed"] !== "revision" && b["changed"] !== "commands") return json(res, 400, { error: { code: "malformed", message: 'send {"tabId", "changed": "revision" | "commands"}' } });
        changed(b["changed"]);
        return json(res, 200, { ok: true });
      }
      return json(res, 404, { error: { code: "server", message: `nothing at ${route}` } });
    },

    async mcp(req, res) {
      const header = req.headers["mcp-session-id"];
      const sid = Array.isArray(header) ? header[0] : header;
      if (sid !== undefined) {
        const s = sessions.get(sid);
        if (!s) return json(res, 404, { jsonrpc: "2.0", error: { code: -32000, message: `no session ${sid}: initialize a new one` }, id: null });
        s.lastUsed = Date.now();
        return s.transport.handleRequest(req, res);
      }
      // No session yet: an initialize, which the transport checks itself; a transport that opened none is closed again.
      const server = mcpServer();
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (id) => {
          sessions.set(id, { transport, server, lastUsed: Date.now(), subscribed: new Set() });
          log(`agent access: an MCP client connected (${req.headers["user-agent"] ?? "no user agent"})`);
          while (sessions.size > maxSessions) {
            const oldest = [...sessions.entries()].sort((a, b) => a[1].lastUsed - b[1].lastUsed)[0]!;
            sessions.delete(oldest[0]);
            void oldest[1].server.close().catch(() => undefined);
          }
        },
        onsessionclosed: (id) => {
          const s = sessions.get(id);
          sessions.delete(id);
          void s?.server.close().catch(() => undefined);
        },
      });
      await server.connect(transport);
      await transport.handleRequest(req, res);
      if (transport.sessionId === undefined || !sessions.has(transport.sessionId)) await server.close().catch(() => undefined);
    },

    status: () => ({ linked: tab !== null, sessions: sessions.size }),

    async close() {
      if (tab) {
        const t = tab;
        unlink(t, "the bridge stopped");
        t.end();
      }
      const all = [...sessions.values()];
      sessions.clear();
      // Closing a session can wait on a client that never ends it (Claude Code): the bridge does not wait for those.
      await Promise.race([Promise.all(all.map((s) => s.server.close().catch(() => undefined))), new Promise((r) => setTimeout(r, 1000).unref?.())]);
    },
  };
}
