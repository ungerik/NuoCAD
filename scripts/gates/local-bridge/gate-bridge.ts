// GATE-LOCAL-BRIDGE (docs/design.md, "Next Steps"; docs/plans/2026-12-18-agent-views.md, step V0): a stand-in for the
// MCP relay of nuocad-bridge, to learn whether a hosted HTTPS page can hold the link to a loopback bridge in current
// Chrome, while Claude Code and Codex call a stub tool through it. It knows no CAD: it answers `initialize` itself and
// forwards `tools/list` and `tools/call` to the one linked tab, over either transport the plan weighs:
//
//   stream: GET /gate/tab/requests (a text/event-stream the tab reads with fetch, bearer token in Authorization) and
//           POST /gate/tab/answers.
//   ws:     GET /gate/tab/ws upgraded to a WebSocket; the token in the first message (a browser WebSocket sets no
//           Authorization header).
//
// The bridge's checks as src/bridge/server.ts has them: Host must be the loopback listener, a browser's Origin must be
// allowed, the tab pairs with a printed code for a token; the MCP client sends a second token (the client credential).
// One tab holds the link (a second one is refused unless it asks to take over); with no tab, tools/list lists one
// placeholder tool that says so (or answers an error, --no-tab error) and tools/call answers Unavailable; a request the tab does not answer in time answers "Unavailable" and is never resent.
//
//   node_modules/.bin/tsx scripts/gates/local-bridge/gate-bridge.ts [--port 8799] [--page-port 5199]
//       [--origin https://example.org]... [--timeout-ms 60000] [--no-tab placeholder|error]
//
// --page-port serves page/index.html on http://localhost:<page-port> for a local run (a second origin, so CORS applies);
// the gate proper loads the same file from a hosted HTTPS origin, given with --origin.

import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ErrorCode, ListToolsRequestSchema, McpError } from "@modelcontextprotocol/sdk/types.js";
import { acceptWebSocket, type WsConnection } from "./websocket.js";

export interface GateOptions {
  readonly allowedOrigins: readonly string[];
  /** How long a forwarded request waits for the tab. */
  readonly timeoutMs: number;
  readonly log?: (line: string) => void;
  /** The pairing code and client credential (tests); random otherwise. */
  readonly pairingCode?: string;
  readonly mcpToken?: string;
  /** The largest answer the tab may send. */
  readonly maxAnswerBytes?: number;
  /** With no tab, tools/list answers an error ("error"), or lists one tool that says no tab is linked
   *  ("placeholder", the default: a client that got an error from tools/list drops the server's tools for its session). */
  readonly noTab?: "error" | "placeholder";
}

/** What tools/list answers with no tab linked, in "placeholder" mode. */
export const NO_TAB_TOOL = {
  name: "nuocad_status",
  description: "No NuoCAD tab is linked to the bridge yet, so NuoCAD's tools are not listed. Ask the user to open NuoCAD and turn on Agent access; the tool list then changes. Call this to check the link.",
  inputSchema: { type: "object", properties: {} },
  annotations: { readOnlyHint: true },
} as const;

export interface GateBridge {
  listen(port: number): Promise<number>;
  close(): Promise<void>;
  readonly pairingCode: string;
  readonly mcpToken: string;
  /** "stream", "ws" or null: the transport of the tab holding the link. */
  readonly linked: "stream" | "ws" | null;
  readonly sessions: number;
}

interface Tab {
  readonly id: string;
  readonly transport: "stream" | "ws";
  send(msg: { id: string; method: string; params: unknown }): void;
  drop(reason: string): void;
}

interface Pending {
  resolve(v: unknown): void;
  reject(e: Error): void;
  readonly timer: ReturnType<typeof setTimeout>;
  readonly tabId: string;
}

const HEARTBEAT_MS = 15_000;
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const randomCode = () => [...randomBytes(8)].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join("");

export class Unavailable extends Error {}

export function createGateBridge(options: GateOptions): GateBridge {
  const log = options.log ?? ((l: string) => process.stderr.write(`${l}\n`));
  const maxAnswer = options.maxAnswerBytes ?? 32 * 2 ** 20;
  const pairingCode = options.pairingCode ?? randomCode();
  const mcpToken = options.mcpToken ?? randomBytes(24).toString("base64url");
  const tabTokens = new Set<string>();
  let codeUsed = false;
  let port: number | null = null;
  let tab: Tab | null = null;
  const pending = new Map<string, Pending>();
  const sessions = new Map<string, { transport: StreamableHTTPServerTransport; server: Server }>();

  const unlink = (t: Tab, why: string) => {
    if (tab !== t) return;
    tab = null;
    log(`tab ${t.id} (${t.transport}) unlinked: ${why}`);
    for (const [id, p] of pending) {
      if (p.tabId !== t.id) continue;
      clearTimeout(p.timer);
      pending.delete(id);
      p.reject(new Unavailable(`the NuoCAD tab went away before it answered (${why}); whether a change landed is unknown: read the state before resending`));
    }
    notifyToolsChanged();
  };

  const link = (t: Tab, takeover: boolean): string | null => {
    if (tab && !takeover) return `another tab (${tab.transport}) holds the link: ask to take over`;
    if (tab) {
      const old = tab;
      unlink(old, "another tab took over");
      old.drop("another tab took over");
    }
    tab = t;
    log(`tab ${t.id} linked over ${t.transport}`);
    notifyToolsChanged();
    return null;
  };

  const notifyToolsChanged = () => {
    for (const s of sessions.values()) void s.server.sendToolListChanged().catch(() => undefined);
  };

  /** Sends one request to the linked tab and waits for its answer. */
  const relay = (method: string, params: unknown): Promise<unknown> => {
    const t = tab;
    if (!t) return Promise.reject(new Unavailable("no NuoCAD tab is linked to this bridge: open the app and turn on Agent access"));
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Unavailable(`the NuoCAD tab did not answer within ${options.timeoutMs} ms; whether a change landed is unknown: read the state before resending`));
      }, options.timeoutMs);
      pending.set(id, { resolve, reject, timer, tabId: t.id });
      t.send({ id, method, params });
    });
  };

  const answer = (tabId: string, msg: unknown): string | null => {
    const m = msg as { id?: unknown; result?: unknown; error?: { message?: unknown } } | null;
    if (!m || typeof m.id !== "string") return "an answer needs the id of its request";
    const p = pending.get(m.id);
    if (!p) return "no request with that id is waiting (it timed out, or was answered)";
    if (p.tabId !== tabId) return "that request was sent to another tab";
    pending.delete(m.id);
    clearTimeout(p.timer);
    if (m.error) p.reject(new Error(typeof m.error.message === "string" ? m.error.message : "the tab answered an error"));
    else p.resolve(m.result);
    return null;
  };

  const mcpServer = (): Server => {
    const server = new Server({ name: "nuocad-gate-bridge", version: "0.0.0" }, { capabilities: { tools: { listChanged: true } }, instructions: "A stand-in for NuoCAD's bridge (GATE-LOCAL-BRIDGE): its tools are answered by the NuoCAD tab linked to it." });
    server.setRequestHandler(ListToolsRequestSchema, async () => {
      if (!tab && (options.noTab ?? "placeholder") === "placeholder") return { tools: [NO_TAB_TOOL] };
      try {
        return (await relay("tools/list", {})) as { tools: [] };
      } catch (e) {
        // An explicit error, never an empty list that looks like a server without tools.
        throw new McpError(ErrorCode.InternalError, e instanceof Error ? e.message : String(e));
      }
    });
    server.setRequestHandler(CallToolRequestSchema, async (req) => {
      if (req.params.name === NO_TAB_TOOL.name && !tab) return { content: [{ type: "text" as const, text: "Unavailable: no NuoCAD tab is linked to this bridge: ask the user to open the app and turn on Agent access" }], isError: true };
      if (req.params.name === NO_TAB_TOOL.name) return { content: [{ type: "text" as const, text: `a NuoCAD tab is linked over ${tab!.transport}` }] };
      try {
        return (await relay("tools/call", req.params)) as { content: [] };
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        return { content: [{ type: "text" as const, text: `${e instanceof Unavailable ? "Unavailable" : "Failed"}: ${message}` }], isError: true };
      }
    });
    return server;
  };

  const allowedHost = (host: string | undefined) => port !== null && (host === `127.0.0.1:${port}` || host === `localhost:${port}`);
  const bearer = (req: http.IncomingMessage) => /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? "")?.[1] ?? null;
  const json = (res: http.ServerResponse, status: number, body: unknown) => {
    const text = JSON.stringify(body);
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "Content-Length": Buffer.byteLength(text) });
    res.end(text);
  };
  const readBody = (req: http.IncomingMessage, cap: number): Promise<unknown> =>
    new Promise((resolve, reject) => {
      const parts: Buffer[] = [];
      let n = 0;
      req.on("data", (c: Buffer) => {
        n += c.length;
        if (n > cap) {
          reject(new Error(`the body is over ${cap} bytes`));
          req.destroy();
        } else parts.push(c);
      });
      req.on("end", () => {
        try {
          resolve(JSON.parse(Buffer.concat(parts).toString("utf8") || "null"));
        } catch {
          reject(new Error("the body is not JSON"));
        }
      });
      req.on("error", reject);
    });

  /** Host and Origin, as the bridge checks them; answers the refusal, or null to go on. */
  const checkCaller = (req: http.IncomingMessage): string | null => {
    if (!allowedHost(req.headers.host)) return `the bridge answers only at 127.0.0.1:${port} or localhost:${port}, not Host ${JSON.stringify(req.headers.host ?? "")}`;
    const origin = req.headers.origin;
    if (origin !== undefined && !options.allowedOrigins.includes(origin)) return `the origin ${origin} is not allowed`;
    return null;
  };

  const server = http.createServer(async (req, res) => {
    const refused = checkCaller(req);
    if (refused) {
      log(`refused ${req.method} ${req.url}: ${refused}`);
      return json(res, 403, { error: refused });
    }
    const origin = req.headers.origin;
    if (origin !== undefined) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Expose-Headers", "Mcp-Session-Id");
    }
    if (req.method === "OPTIONS") {
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type, Accept, Mcp-Session-Id, Mcp-Protocol-Version");
      res.setHeader("Access-Control-Max-Age", "600");
      // The older Private Network Access preflight; Local Network Access asks the person instead.
      if (req.headers["access-control-request-private-network"] === "true") res.setHeader("Access-Control-Allow-Private-Network", "true");
      res.writeHead(204);
      return res.end();
    }
    const url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
    const route = `${req.method} ${url.pathname}`;
    try {
      if (route === "GET /gate/health") return json(res, 200, { ok: true, name: "nuocad-gate-bridge", paired: tabTokens.has(bearer(req) ?? ""), linked: tab?.transport ?? null });
      if (route === "POST /gate/pair") {
        const body = (await readBody(req, 4096)) as { code?: unknown } | null;
        const code = typeof body?.code === "string" ? body.code.toUpperCase().replace(/[^A-Z0-9]/g, "") : "";
        if (codeUsed || code !== pairingCode) return json(res, 401, { error: codeUsed ? "the pairing code was used: restart the gate bridge for a new one" : "that is not the pairing code the gate bridge printed" });
        codeUsed = true;
        const token = randomBytes(24).toString("base64url");
        tabTokens.add(token);
        log("paired a tab");
        return json(res, 200, { token });
      }
      if (url.pathname.startsWith("/gate/tab/")) {
        if (!tabTokens.has(bearer(req) ?? "")) return json(res, 401, { error: "pair first: this token is not one the gate bridge gave" });
        if (route === "GET /gate/tab/requests") {
          res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", Connection: "keep-alive", "X-Accel-Buffering": "no" });
          const id = randomUUID();
          const beat = setInterval(() => res.write(": keep-alive\n\n"), HEARTBEAT_MS);
          const t: Tab = {
            id,
            transport: "stream",
            send: (m) => res.write(`event: request\ndata: ${JSON.stringify(m)}\n\n`),
            drop: (why) => {
              res.write(`event: unlinked\ndata: ${JSON.stringify({ reason: why })}\n\n`);
              res.end();
            },
          };
          const why = link(t, url.searchParams.get("takeover") === "1");
          if (why) {
            clearInterval(beat);
            res.write(`event: refused\ndata: ${JSON.stringify({ reason: why })}\n\n`);
            return res.end();
          }
          res.write(`event: hello\ndata: ${JSON.stringify({ tabId: id })}\n\n`);
          res.on("close", () => {
            clearInterval(beat);
            unlink(t, "its stream closed");
          });
          return;
        }
        if (route === "POST /gate/tab/answers") {
          const body = (await readBody(req, maxAnswer)) as { tabId?: unknown } | null;
          const why = typeof body?.tabId === "string" ? answer(body.tabId, body) : "an answer needs the tabId the stream's hello gave";
          return why ? json(res, 409, { error: why }) : json(res, 200, { ok: true });
        }
        return json(res, 404, { error: `nothing at ${route}` });
      }
      if (url.pathname === "/mcp") {
        if (bearer(req) !== mcpToken) return json(res, 401, { error: "this MCP endpoint needs the client credential the gate bridge printed (Authorization: Bearer …)" });
        const header = req.headers["mcp-session-id"];
        const sid = Array.isArray(header) ? header[0] : header;
        if (sid !== undefined) {
          const s = sessions.get(sid);
          if (!s) return json(res, 404, { jsonrpc: "2.0", error: { code: -32000, message: `no session ${sid}: initialize a new one` }, id: null });
          return await s.transport.handleRequest(req, res);
        }
        const mcp = mcpServer();
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => randomUUID(),
          onsessioninitialized: (id) => {
            sessions.set(id, { transport, server: mcp });
            log(`MCP session ${id.slice(0, 8)} opened (${sessions.size} open; client ${JSON.stringify(req.headers["user-agent"] ?? "")})`);
          },
          onsessionclosed: (id) => {
            sessions.delete(id);
            log(`MCP session ${id.slice(0, 8)} closed`);
          },
        });
        await mcp.connect(transport);
        await transport.handleRequest(req, res);
        if (transport.sessionId === undefined || !sessions.has(transport.sessionId)) await mcp.close().catch(() => undefined);
        return;
      }
      return json(res, 404, { error: `nothing at ${route}` });
    } catch (e) {
      if (!res.headersSent) json(res, 400, { error: e instanceof Error ? e.message : String(e) });
      else res.end();
    }
  });

  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
    const refused = checkCaller(req) ?? (url.pathname === "/gate/tab/ws" ? null : `nothing to upgrade at ${url.pathname}`);
    if (refused) {
      log(`refused a WebSocket: ${refused}`);
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return;
    }
    const ws = acceptWebSocket(req, socket, head, maxAnswer);
    if (!ws) return;
    let t: Tab | null = null;
    // The token comes in the first message; a connection that sends none in 10 s is closed.
    const hello = setTimeout(() => ws.close(4401, "no hello"), 10_000);
    ws.onmessage = (data) => {
      let msg: { type?: unknown; token?: unknown; takeover?: unknown } & Record<string, unknown>;
      try {
        msg = JSON.parse(typeof data === "string" ? data : data.toString("utf8"));
      } catch {
        return ws.close(4400, "not JSON");
      }
      if (!t) {
        clearTimeout(hello);
        if (msg.type !== "hello" || typeof msg.token !== "string" || !tabTokens.has(msg.token)) return ws.close(4401, "pair first: the first message is {type: hello, token}");
        const id = randomUUID();
        const tabNow: Tab = { id, transport: "ws", send: (m) => ws.sendText(JSON.stringify({ type: "request", ...m })), drop: (why) => ws.close(4409, why) };
        const why = link(tabNow, msg.takeover === true);
        if (why) {
          ws.sendText(JSON.stringify({ type: "refused", reason: why }));
          return ws.close(4409, "taken");
        }
        t = tabNow;
        ws.sendText(JSON.stringify({ type: "hello", tabId: id }));
        return;
      }
      if (msg.type === "answer") {
        const why = answer(t.id, msg);
        if (why) ws.sendText(JSON.stringify({ type: "error", id: msg["id"], reason: why }));
      }
    };
    ws.onclose = (code) => {
      clearTimeout(hello);
      if (t) unlink(t, `its WebSocket closed (${code})`);
    };
  });

  return {
    pairingCode,
    mcpToken,
    get linked() {
      return tab?.transport ?? null;
    },
    get sessions() {
      return sessions.size;
    },
    listen(p) {
      return new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(p, "127.0.0.1", () => {
          server.off("error", reject);
          port = (server.address() as AddressInfo).port;
          resolve(port);
        });
      });
    },
    async close() {
      for (const s of sessions.values()) await s.server.close().catch(() => undefined);
      sessions.clear();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    },
  };
}

const PAGE = path.join(path.dirname(fileURLToPath(import.meta.url)), "page", "index.html");

/** Serves the gate page on http://localhost:<port> (a local run; the gate proper hosts it on HTTPS). */
function servePage(port: number): Promise<number> {
  const page = http.createServer((req, res) => {
    if (req.url !== "/" && !req.url?.startsWith("/?") && req.url !== "/index.html") return res.writeHead(404).end();
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
    res.end(fs.readFileSync(PAGE));
  });
  return new Promise((resolve) => page.listen(port, "127.0.0.1", () => resolve((page.address() as AddressInfo).port)));
}

async function main(argv: readonly string[]): Promise<void> {
  let port = 8799, pagePort: number | null = null, timeoutMs = 60_000;
  let noTab: "error" | "placeholder" = "placeholder";
  const origins: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], v = argv[i + 1];
    if (a === "--port" && v) (port = Number(v)), i++;
    else if (a === "--page-port" && v) (pagePort = Number(v)), i++;
    else if (a === "--origin" && v) origins.push(v), i++;
    else if (a === "--timeout-ms" && v) (timeoutMs = Number(v)), i++;
    else if (a === "--no-tab" && (v === "error" || v === "placeholder")) (noTab = v), i++;
    else throw new Error(`unknown argument ${a}\nusage: gate-bridge.ts [--port 8799] [--page-port 5199] [--origin https://…]... [--timeout-ms 60000] [--no-tab placeholder|error]`);
  }
  if (pagePort !== null) origins.push(`http://localhost:${pagePort}`);
  const gate = createGateBridge({ allowedOrigins: origins, timeoutMs, noTab, log: (l) => process.stderr.write(`[gate] ${l}\n`) });
  const p = await gate.listen(port);
  const out = process.stderr;
  out.write(`gate bridge on http://127.0.0.1:${p}\n`);
  out.write(`  allowed origins: ${origins.join(", ") || "(none)"}\n`);
  out.write(`  tab pairing code: ${gate.pairingCode.slice(0, 4)}-${gate.pairingCode.slice(4)}\n`);
  out.write(`  MCP endpoint: http://127.0.0.1:${p}/mcp   client credential: ${gate.mcpToken}\n`);
  if (pagePort !== null) out.write(`  gate page: http://localhost:${await servePage(pagePort)}/?bridge=http://127.0.0.1:${p}\n`);
  // Claude Code never ends its session, and closing one can wait on it: exit after 2 s whatever is still open.
  const stop = () => {
    setTimeout(() => process.exit(0), 2000).unref();
    void gate.close().then(() => process.exit(0));
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main(process.argv.slice(2)).catch((e) => {
    process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
    process.exit(2);
  });
}
