// The server layer (`nuocad/mcp/server`, docs/plans/2026-11-22-mcp-library.md): binds a list of tools, resources and
// prompts to an MCP server of the official SDK, over stdio or Streamable HTTP. It drives the SDK's low-level Server,
// since the high-level McpServer takes only zod schemas and NuoCAD's tools carry JSON Schema (the plan's "To check when
// stage 4 is specified"). Node only: the transports are Node's.

import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  CallToolRequestSchema,
  ErrorCode,
  GetPromptRequestSchema,
  ListPromptsRequestSchema,
  ListResourcesRequestSchema,
  ListResourceTemplatesRequestSchema,
  ListToolsRequestSchema,
  McpError,
  ReadResourceRequestSchema,
  SubscribeRequestSchema,
  UnsubscribeRequestSchema,
  type ServerCapabilities,
} from "@modelcontextprotocol/sdk/types.js";
import type { ToolContext } from "./context.js";
import { contextFor, callToolResult, findResource, McpRequestError, readResource, resourceList, resourceTemplateList } from "./dispatch.js";
import { matchTemplate, type Prompt, type Resource } from "./resources.js";
import { callTool, listTools, type Tool } from "./tool.js";

export interface ServerOptions {
  /** The server's identity in the client's `initialize`. */
  readonly name: string;
  readonly version: string;
  /** The context the tools, resources and prompts run in (toolContext over the runtime). */
  readonly context: ToolContext;
  readonly tools: readonly Tool[];
  readonly resources?: readonly Resource[];
  readonly prompts?: readonly Prompt[];
  /** The server instructions (defaultInstructions(), extended or replaced). */
  readonly instructions?: string;
}

/** An MCP server over the tools, resources and prompts, for any transport of the SDK (`server.connect(transport)`). It
 *  tells a client the tool list changed when the runtime registers a command (the descriptions name the commands), and
 *  a subscribed resource changed when another client of the runtime changed the design. Closing it stops both. */
export function createServer(options: ServerOptions): Server {
  const { context: ctx, tools } = options;
  const resources = options.resources ?? [];
  const prompts = options.prompts ?? [];
  checkUnique("tool", tools.map((t) => t.name));
  checkUnique("resource", resources.map((r) => r.uri ?? r.uriTemplate!));
  checkUnique("prompt", prompts.map((p) => p.name));

  const capabilities: ServerCapabilities = {
    tools: { listChanged: true },
    ...(resources.length ? { resources: { subscribe: true, listChanged: false } } : {}),
    ...(prompts.length ? { prompts: { listChanged: false } } : {}),
  };
  const server = new Server({ name: options.name, version: options.version }, { capabilities, ...(options.instructions !== undefined ? { instructions: options.instructions } : {}) });

  // Every client is listed the tools only an app calls too: which tools its model sees is the client's (apps.ts modelTools).
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: await listTools(tools, ctx) }));
  server.setRequestHandler(CallToolRequestSchema, async (req, extra) => callToolResult(await callTool(tools, req.params.name, req.params.arguments ?? {}, contextFor(ctx, extra.sessionId))));

  /** URIs a client subscribed to: told when the push their resource changes with arrives. */
  const subscribed = new Set<string>();
  if (resources.length) {
    server.setRequestHandler(ListResourcesRequestSchema, async () => resourceList(resources));
    server.setRequestHandler(ListResourceTemplatesRequestSchema, async () => resourceTemplateList(resources));
    // An unknown resource is the client's error (InvalidParams), as MCP has it.
    const find = (uri: string) => asMcpError(() => findResource(resources, uri));
    server.setRequestHandler(ReadResourceRequestSchema, async (req) => asMcpError(() => readResource(resources, req.params.uri, ctx)));
    server.setRequestHandler(SubscribeRequestSchema, async (req) => {
      find(req.params.uri); // refuses an unknown one
      subscribed.add(req.params.uri);
      return {};
    });
    server.setRequestHandler(UnsubscribeRequestSchema, async (req) => {
      subscribed.delete(req.params.uri);
      return {};
    });
  }

  if (prompts.length) {
    server.setRequestHandler(ListPromptsRequestSchema, async () => ({
      prompts: prompts.map((p) => ({ name: p.name, ...(p.title ? { title: p.title } : {}), ...(p.description ? { description: p.description } : {}), arguments: (p.arguments ?? []).map((a) => ({ ...a })) })),
    }));
    server.setRequestHandler(GetPromptRequestSchema, async (req) => {
      const p = prompts.find((x) => x.name === req.params.name);
      if (!p) throw new McpError(ErrorCode.InvalidParams, `no prompt ${req.params.name}`);
      const args = req.params.arguments ?? {};
      const missing = (p.arguments ?? []).find((a) => a.required && !(a.name in args));
      if (missing) throw new McpError(ErrorCode.InvalidParams, `prompt ${p.name} needs the argument ${missing.name}`);
      const rendered = await p.render(args, ctx);
      const messages = typeof rendered === "string" ? [{ role: "user" as const, text: rendered }] : rendered;
      return {
        ...(p.description ? { description: p.description } : {}),
        messages: messages.map((m) => ({ role: m.role, content: { type: "text" as const, text: m.text } })),
      };
    });
  }

  // What the runtime pushes reaches the client while the server is connected: a notification sent before the client
  // initialised, or after it left, is dropped (the SDK throws then).
  const stop = ctx.onPush((p) => {
    if (p.kind === "commands.changed") void server.sendToolListChanged().catch(() => undefined);
    // Built anew after a crash, the design can lack what a step that crashes the kernel made, at the revision it had.
    const changed = p.kind === "commands.changed" ? "commands" : "revision";
    for (const uri of subscribed) {
      const r = resources.find((x) => x.uri === uri || (x.uriTemplate !== undefined && matchTemplate(x.uriTemplate, uri)));
      if (r?.changesWith?.includes(changed)) void server.sendResourceUpdated({ uri }).catch(() => undefined);
    }
  });
  const onclose = server.onclose;
  server.onclose = () => {
    stop();
    subscribed.clear();
    onclose?.();
  };
  return server;
}

/** The server over stdio: what an MCP client that starts a command (Claude Code, Claude Desktop) talks to. Logging goes
 *  to stderr; stdout carries the protocol. */
export async function serveStdio(options: ServerOptions): Promise<Server> {
  const server = createServer(options);
  await server.connect(new StdioServerTransport());
  return server;
}

export interface HttpOptions extends ServerOptions {
  /** Host names a request may name in its Host header (and its Origin, when it sends one), without the port: DNS
   *  rebinding protection for a server on loopback. Default `localhost`, `127.0.0.1` and `[::1]`; `false` checks
   *  nothing (a server behind a proxy that checks). */
  readonly allowedHosts?: readonly string[] | false;
  /** Sessions kept at once; the oldest is closed for a new one past it. Default 64. */
  readonly maxSessions?: number;
}

/** A Node request handler for Streamable HTTP, and the call that closes every session it opened. */
/** What the handler reads of Node's `http.IncomingMessage` and writes to its `ServerResponse`, named here so the
 *  package's declarations need no `@types/node`; Node's objects are passed as they are. */
export interface HttpRequest {
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
}
export interface HttpResponse {
  writeHead(statusCode: number, headers?: Record<string, string>): unknown;
  end(chunk?: string): unknown;
}

export type HttpHandler = ((req: HttpRequest, res: HttpResponse) => Promise<void>) & {
  close(): Promise<void>;
  /** The sessions open now. */
  readonly sessions: number;
};

const LOOPBACK = ["localhost", "127.0.0.1", "[::1]"];

/**
 * A request handler for Streamable HTTP that the host mounts on a listener of its own, so it picks the port and binds
 * it to loopback (`http.createServer(handler).listen(8765, "127.0.0.1")`). Each client session gets a server of its own
 * (an SDK server holds one transport) over the one context, so every session sees the same design.
 */
export function streamableHttpHandler(options: HttpOptions): HttpHandler {
  const allowed = options.allowedHosts === false ? null : (options.allowedHosts ?? LOOPBACK);
  const maxSessions = options.maxSessions ?? 64;
  const sessions = new Map<string, { transport: StreamableHTTPServerTransport; server: Server }>();
  const end = async (id: string): Promise<void> => {
    const s = sessions.get(id);
    if (!s) return;
    sessions.delete(id);
    await s.server.close().catch(() => undefined);
  };

  const handler = async (request: HttpRequest, res: HttpResponse): Promise<void> => {
    const req = request as IncomingMessage;
    if (allowed && !hostAllowed(req, allowed)) return refuse(res, 403, "the request's Host or Origin is not one this server answers (DNS rebinding protection)");
    const header = req.headers["mcp-session-id"];
    const id = Array.isArray(header) ? header[0] : header;
    if (id !== undefined) {
      const s = sessions.get(id);
      if (!s) return refuse(res, 404, `no session ${id}: initialize a new one`);
      return s.transport.handleRequest(req, res as ServerResponse);
    }
    // No session yet: the request must be an initialize, which the transport checks itself (refusing anything else
    // with 400). A transport that did not start a session is closed again.
    const server = createServer(options);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (sid) => {
        sessions.set(sid, { transport, server });
        while (sessions.size > maxSessions) void end(sessions.keys().next().value!);
      },
      onsessionclosed: (sid) => void end(sid),
    });
    await server.connect(transport);
    await transport.handleRequest(req, res as ServerResponse);
    if (transport.sessionId === undefined || !sessions.has(transport.sessionId)) await server.close().catch(() => undefined);
  };
  // defineProperty, not Object.assign: assign would copy the getter's value once instead of the getter.
  return Object.defineProperties(handler, {
    close: { value: async () => void (await Promise.all([...sessions.keys()].map(end))) },
    sessions: { get: () => sessions.size },
  }) as HttpHandler;
}

/** Whether the Host header's name (and the Origin's, when sent) is allowed. */
function hostAllowed(req: HttpRequest, allowed: readonly string[]): boolean {
  const one = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? (v.length === 1 ? v[0] : undefined) : v);
  const host = one(req.headers["host"]);
  if (!host) return false;
  const name = host.startsWith("[") ? host.slice(0, host.indexOf("]") + 1) : host.split(":")[0]!;
  if (!allowed.includes(name.toLowerCase())) return false;
  if (Array.isArray(req.headers["origin"]) && req.headers["origin"].length !== 1) return false; // several: none trusted
  const origin = one(req.headers["origin"]);
  if (origin === undefined || origin === "null") return origin === undefined;
  try {
    return allowed.includes(new URL(origin).hostname.toLowerCase());
  } catch {
    return false;
  }
}

function refuse(res: HttpResponse, status: number, message: string): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message }, id: null }));
}

/** The SDK's error for a refusal of dispatch.ts, so the client gets its JSON-RPC code. */
function asMcpError<T>(f: () => T): T {
  const convert = (e: unknown) => (e instanceof McpRequestError ? new McpError(e.code, e.message, e.data) : e);
  try {
    const v = f();
    return (v instanceof Promise ? v.catch((e: unknown) => Promise.reject(convert(e))) : v) as T;
  } catch (e) {
    throw convert(e);
  }
}

function checkUnique(kind: string, names: readonly string[]): void {
  const twice = names.find((n, i) => names.indexOf(n) !== i);
  if (twice !== undefined) throw new Error(`two ${kind}s are named ${twice}`);
}

