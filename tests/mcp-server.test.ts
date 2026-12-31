// nuocad/mcp/server (docs/plans/2026-11-22-mcp-library.md, "Testing"): a client of the official MCP SDK talks to a
// server a host built with createServer (in memory), to the Streamable HTTP handler on a loopback port, and to the
// nuocad-mcp command over stdio with the plate of tests/sessions/plate.nuocad.

import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ResourceUpdatedNotificationSchema, ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CadRuntime, loadCadRuntime } from "../src/lib/index.js";
import { answer, defaultInstructions, definePrompt, defineResource, defineTool, nuocadResources, nuocadTools, toolContext, type RuntimeEndpoint, type ToolContext } from "../src/lib/mcp.js";
import { createServer, streamableHttpHandler } from "../src/lib/mcp-server.js";
import { main, parseArgs, USAGE } from "../src/mcp/cli.js";
import { version } from "../src/version.js";
import type { Pushed } from "../src/runtime/protocol.js";

const ROOT = path.resolve(import.meta.dirname, "..");
/** The plate's body after its last entry (tests/sessions/plate.golden.json). */
const PLATE_VOLUME_MM3 = 19585.398163397447;

const BOX: [string, Record<string, unknown>][] = [
  ["sketch.create", { plane: "XY" }],
  ["sketch.rectangle.two_point", { p0: [0, 0], p1: [40, 30] }],
  ["sketch.finish", {}],
  ["solid.extrude", { distance: 20, name: "Box" }],
];

/** Builds the 40 × 30 × 20 box through the client's execute calls, each with the revision the last one answered. */
async function buildBox(client: Client): Promise<number> {
  let revision = 0;
  for (const [id, params] of BOX) {
    const r = await client.callTool({ name: "execute", arguments: { id, params, intent: id, expected_revision: revision } });
    if (r.isError) throw new Error(`${id}: ${JSON.stringify(r.content)}`);
    revision = (r.structuredContent as { revision: number }).revision;
  }
  return revision;
}

async function volume(client: Client): Promise<number> {
  const r = await client.callTool({ name: "read", arguments: { id: "inspect.measure" } });
  return (r.structuredContent as { value: { bodies: { measures: { volume_mm3: number } }[] } }).value.bodies[0]!.measures.volume_mm3;
}

/** A runtime endpoint whose pushes the test sends: the runtime pushes commands.changed only once commands register at
 *  run time (step E2), so the test stands in for it. */
function endpointOf(rt: CadRuntime): RuntimeEndpoint & { push(p: Pushed): void } {
  const listeners = new Set<(p: Pushed) => void>();
  const session = rt.connect((p) => listeners.forEach((l) => l(p)));
  return {
    request: async (req) => rt.handle(req, session),
    onPush: (l) => (listeners.add(l), () => void listeners.delete(l)),
    push: (p) => listeners.forEach((l) => l(p)),
  };
}

const cleanups: (() => Promise<unknown> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

describe("toolContext", () => {
  // An endpoint is the host's own object: one method named as one of CadRuntime's does not make it a runtime in process.
  it.each(["aside", "connect", "disconnect"])("takes a host's endpoint for one though it has a method %s", async (name) => {
    const own = vi.fn(), ctx = toolContext({ ...endpointOf(await loadCadRuntime()), [name]: own });
    expect(await ctx.state()).toMatchObject({ ok: true, value: { revision: 0 } });
    ctx.dispose();
    expect(own).not.toHaveBeenCalled();
  });
});

describe("createServer: a host builds its server", () => {
  // Value: protects=the stage-4 acceptance line for hosts, as far as it is built: a host names its server, adds a tool,
  // a resource template and a prompt of its own beside NuoCAD's, and a client of the official SDK sees all of them, builds
  // and measures a box, gets a refusal as a tool error with the JSON beside the text, reads the design's state, and is
  // told when another client changes the design (a subscribed resource) and when a command is registered (the tool
  // list); fails_when=the low-level handlers drift from the SDK's schemas (a client rejects the answer), structured
  // content is not an object, a push reaches no client, or the server keeps listening after it closed;
  // why_new=the server layer is new; seam=InMemoryTransport; no_claim=extension commands and external handlers (E2, E3).
  it("serves NuoCAD's tools beside the host's own, with resources and prompts", async () => {
    const rt = await loadCadRuntime();
    const endpoint = endpointOf(rt);
    const ctx = toolContext(endpoint);
    const server = createServer({
      name: "test-host",
      version: "1.2.3",
      context: ctx,
      instructions: `${defaultInstructions()}\nThe host's own notes.`,
      tools: [
        ...nuocadTools(),
        defineTool({ name: "bodies", description: "The names of the bodies.", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true }, handler: async (_a, c) => {
          const s = await c.state();
          return answer(s.ok ? s.value.bodies.map((b) => b.name) : []);
        } }),
      ],
      resources: [...nuocadResources(), defineResource({ uriTemplate: "test://airfoils/{name}", name: "airfoils", mimeType: "text/plain", read: async (_u, vars) => `airfoil ${vars["name"]}` })],
      prompts: [definePrompt({ name: "design_box", description: "A box", arguments: [{ name: "size", required: true }], render: (args) => `Build a box of ${args["size"]} mm.` })],
    });
    const [clientEnd, serverEnd] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test-client", version: "0" });
    await server.connect(serverEnd);
    await client.connect(clientEnd);
    cleanups.push(() => client.close());

    expect(client.getServerVersion()).toMatchObject({ name: "test-host", version: "1.2.3" });
    expect(client.getInstructions()).toMatch(/^NuoCAD:.*The host's own notes\.$/s);
    expect(client.getServerCapabilities()).toMatchObject({ tools: { listChanged: true }, resources: { subscribe: true }, prompts: {} });
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(["read", "execute", "batch", "list_commands", "describe_command", "get_state", "get_history", "get_operation", "amend", "retract", "resolve", "bodies"]);
    expect(tools.find((t) => t.name === "read")!.annotations).toMatchObject({ readOnlyHint: true });
    expect(tools.find((t) => t.name === "execute")!.inputSchema).toMatchObject({ type: "object", required: ["id", "intent", "expected_revision"] });

    await buildBox(client);
    expect(await volume(client)).toBeCloseTo(24000, 6);
    expect((await client.callTool({ name: "bodies", arguments: {} })).structuredContent).toEqual({ value: ["Box"] });
    const refused = await client.callTool({ name: "execute", arguments: { id: "solid.extrud", params: {}, intent: "x", expected_revision: 4 } });
    expect(refused.isError).toBe(true);
    expect(refused.structuredContent).toMatchObject({ error: { code: "UnknownCommand", fix: "did you mean solid.extrude?" } });
    expect((refused.content as { text: string }[])[0]!.text).toContain("refused (UnknownCommand)");

    const { resources } = await client.listResources();
    expect(resources.map((r) => r.uri)).toEqual(["nuocad://design/state", "nuocad://design/log", "nuocad://commands"]);
    expect((await client.listResourceTemplates()).resourceTemplates.map((r) => r.uriTemplate)).toEqual(["test://airfoils/{name}"]);
    const state = await client.readResource({ uri: "nuocad://design/state" });
    expect(JSON.parse((state.contents[0] as { text: string }).text)).toMatchObject({ revision: 4, bodies: [{ name: "Box" }] });
    expect((await client.readResource({ uri: "nuocad://design/log" })).contents[0]).toMatchObject({ mimeType: "application/jsonl", text: expect.stringContaining("solid.extrude") });
    expect((await client.readResource({ uri: "test://airfoils/naca2412" })).contents[0]).toMatchObject({ text: "airfoil naca2412" });
    // A segment is one segment decoded too: an escaped slash or a malformed escape matches no template.
    await expect(client.readResource({ uri: "test://airfoils/..%2F..%2Fsecret" })).rejects.toThrow(/no resource/);
    await expect(client.readResource({ uri: "test://airfoils/%E0%A4%A" })).rejects.toThrow(/no resource/);
    await expect(client.readResource({ uri: "test://nothing" })).rejects.toThrow(/no resource/);
    expect((await client.getPrompt({ name: "design_box", arguments: { size: "40" } })).messages).toEqual([{ role: "user", content: { type: "text", text: "Build a box of 40 mm." } }]);
    await expect(client.getPrompt({ name: "design_box", arguments: {} })).rejects.toThrow(/needs the argument size/);

    // Another client of the runtime (the person at the UI) undoes the extrude: a subscribed client is told.
    const updated: string[] = [];
    client.setNotificationHandler(ResourceUpdatedNotificationSchema, (n) => void updated.push(n.params.uri));
    let listChanged = 0;
    client.setNotificationHandler(ToolListChangedNotificationSchema, () => void listChanged++);
    await client.subscribeResource({ uri: "nuocad://design/state" });
    await client.subscribeResource({ uri: "nuocad://commands" });
    const ui = rt.connect();
    rt.handle({ kind: "mutate", mutation: { call: { op: "undo" }, intent: "the user undoes", expectedRevision: 4 } }, ui);
    await expect.poll(() => updated).toEqual(["nuocad://design/state"]);
    endpoint.push({ kind: "commands.changed", registry: 99 });
    await expect.poll(() => listChanged).toBe(1);
    await expect.poll(() => updated).toEqual(["nuocad://design/state", "nuocad://commands"]);

    // Closed, the server stops listening to the runtime.
    await server.close();
    endpoint.push({ kind: "commands.changed", registry: 100 });
    await new Promise((r) => setTimeout(r, 20));
    expect(listChanged).toBe(1);
  });

  it("refuses two tools, resources or prompts of one name", async () => {
    const ctx = toolContext(await loadCadRuntime());
    const twice = defineTool({ name: "read", description: "mine", inputSchema: { type: "object" }, annotations: {}, handler: async () => answer(null) });
    expect(() => createServer({ name: "x", version: "0", context: ctx, tools: [...nuocadTools(), twice] })).toThrow("two tools are named read");
    expect(() => createServer({ name: "x", version: "0", context: ctx, tools: [], resources: [...nuocadResources(), ...nuocadResources()] })).toThrow(/two resources/);
    expect(() => defineResource({ uri: "no-scheme", name: "x", read: async () => "" })).toThrow(/is no URI/);
  });
});

describe("streamableHttpHandler", () => {
  async function listen(handler: http.RequestListener): Promise<string> {
    const server = http.createServer(handler);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    cleanups.push(() => new Promise((r) => (server.close(r), server.closeAllConnections())));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
  }

  const INITIALIZE = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "x", version: "0" } } };

  function post(url: string, headers: Record<string, string>, body: unknown = INITIALIZE): Promise<number> {
    return new Promise((resolve, reject) => {
      const req = http.request(url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers } }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.on("error", reject);
      req.end(JSON.stringify(body));
    });
  }

  /** The context with a count of the push listeners still registered: a server the handler forgot to close keeps one. */
  function counted(ctx: ToolContext): { ctx: ToolContext; live(): number } {
    let live = 0;
    const wrapped = Object.create(ctx, {
      onPush: {
        value: (listen: Parameters<ToolContext["onPush"]>[0]) => {
          live++;
          const stop = ctx.onPush(listen);
          return () => {
            live--;
            stop();
          };
        },
      },
    }) as ToolContext;
    return { ctx: wrapped, live: () => live };
  }

  it("tells a tool which client called, so what is kept per client is not shared", async () => {
    const who = defineTool({ name: "who", title: "Who", description: "The session that called", inputSchema: { type: "object" }, annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }, handler: async (_args, c) => answer({ session: c.session ?? null }) });
    const handler = streamableHttpHandler({ name: "nuocad-http", version: "0", context: toolContext(await loadCadRuntime()), tools: [who] });
    cleanups.push(() => handler.close());
    const url = await listen(handler);
    const sessions = await Promise.all(["a", "b"].map(async (name) => {
      const client = new Client({ name, version: "0" });
      await client.connect(new StreamableHTTPClientTransport(new URL(url)));
      cleanups.push(() => client.close());
      return ((await client.callTool({ name: "who" })).structuredContent as { session: unknown }).session;
    }));
    expect(sessions).toEqual([expect.any(String), expect.any(String)]);
    expect(sessions[0]).not.toBe(sessions[1]);
  });

  // Value: protects=the transport a host mounts (Studio's Electron main process): two clients get a session each over
  // the one design, a session ends when its client closes, and a request naming another host or origin is refused
  // before any session starts (DNS rebinding: a web page cannot drive the user's CAD through their browser);
  // fails_when=sessions share one SDK server (the second initialize fails), a closed session stays, or the Host or Origin
  // check lets a foreign name through; why_new=the HTTP handler is new; seam=a loopback listener.
  it("gives each client a session over one design, and refuses foreign hosts", async () => {
    const ctx = toolContext(await loadCadRuntime());
    const handler = streamableHttpHandler({ name: "nuocad-http", version: "0", context: ctx, tools: nuocadTools() });
    cleanups.push(() => handler.close());
    const url = await listen(handler);

    const a = new Client({ name: "a", version: "0" });
    const aEnd = new StreamableHTTPClientTransport(new URL(url));
    await a.connect(aEnd);
    const b = new Client({ name: "b", version: "0" });
    await b.connect(new StreamableHTTPClientTransport(new URL(url)));
    expect(handler.sessions).toBe(2);
    await buildBox(a);
    expect(await volume(b)).toBeCloseTo(24000, 6);
    await aEnd.terminateSession(); // the client's DELETE ends its session; close() alone leaves it to maxSessions
    await a.close();
    expect(handler.sessions).toBe(1);
    await b.close();

    const port = new URL(url).port;
    expect(await post(url, { host: `evil.example:${port}` })).toBe(403);
    expect(await post(url, { origin: "http://evil.example" })).toBe(403);
    expect(await post(url, { origin: `http://localhost:${port}` })).toBe(200);
    expect(await post(url.replace("127.0.0.1", "localhost"), {})).toBe(200);
  });

  // Value: protects=the DNS rebinding check on the header shapes a browser or proxy really sends: a bracketed IPv6
  // loopback Host with its port and an upper-case Host are this server, while an Origin of "null" (a sandboxed iframe,
  // a file: page), an Origin that is no URL, two Origins, or no Host at all are refused; a host's own allowedHosts
  // replaces the loopback names, and `false` checks nothing; fails_when=the Host is split at its first colon (`[::1]:8765`
  // reads as `[`, refusing the IPv6 loopback), names are compared case-sensitively, "null" or an unparsable Origin is let
  // through, or allowedHosts is ignored; why_new=only a foreign Host and Origin were covered; seam=a loopback listener,
  // and the handler called with a request object for headers Node's client cannot send; no_claim=what a proxy forwards.
  it("reads Host and Origin as browsers send them, and takes the host's own allowed names", async () => {
    const ctx = toolContext(await loadCadRuntime());
    const handler = streamableHttpHandler({ name: "nuocad-http", version: "0", context: ctx, tools: nuocadTools() });
    cleanups.push(() => handler.close());
    const url = await listen(handler);
    const port = new URL(url).port;
    expect(await post(url, { host: `[::1]:${port}` })).toBe(200);
    expect(await post(url, { host: `LOCALHOST:${port}` })).toBe(200);
    expect(await post(url, { origin: "null" })).toBe(403);
    expect(await post(url, { origin: "not a url" })).toBe(403);
    const refused = async (headers: Record<string, string | string[] | undefined>): Promise<number> => {
      let status = 0;
      await handler({ headers }, { writeHead: (s) => (status = s), end: () => undefined });
      return status;
    };
    expect(await refused({ host: `localhost:${port}`, origin: [`http://localhost:${port}`, "http://evil.example"] })).toBe(403);
    expect(await refused({})).toBe(403);

    const own = streamableHttpHandler({ name: "studio", version: "0", context: ctx, tools: nuocadTools(), allowedHosts: ["studio.local"] });
    cleanups.push(() => own.close());
    const ownUrl = await listen(own);
    expect(await post(ownUrl, {})).toBe(403); // 127.0.0.1 is not among the host's names
    expect(await post(ownUrl, { host: `studio.local:${new URL(ownUrl).port}` })).toBe(200);
    const open = streamableHttpHandler({ name: "behind-a-proxy", version: "0", context: ctx, tools: nuocadTools(), allowedHosts: false });
    cleanups.push(() => open.close());
    const openUrl = await listen(open);
    expect(await post(openUrl, { host: "evil.example", origin: "http://evil.example" })).toBe(200);
  });

  // Value: protects=the handler's session bookkeeping: a request naming a session it does not hold is told to initialize
  // anew (404), a request without a session that is no initialize is refused and leaves no server listening to the
  // runtime, and past maxSessions the oldest session is closed (its client's next call fails) and its server stops
  // listening; fails_when=a stray request leaks a server per probe (each one still subscribed to the runtime's pushes),
  // eviction drops the session from the map without closing its server, or an unknown session id starts a new one;
  // why_new=only sessions opened and closed by their clients were covered; seam=a loopback listener, the context's
  // onPush counted; no_claim=resumability of SSE streams (the handler keeps no event store).
  it("refuses unknown sessions and stray requests, and closes the oldest session past maxSessions", async () => {
    const { ctx, live } = counted(toolContext(await loadCadRuntime()));
    const handler = streamableHttpHandler({ name: "nuocad-http", version: "0", context: ctx, tools: nuocadTools(), maxSessions: 1 });
    cleanups.push(() => handler.close());
    const url = await listen(handler);
    expect(await post(url, { "mcp-session-id": "no-such-session" })).toBe(404);
    expect(await post(url, {}, { jsonrpc: "2.0", id: 1, method: "tools/list" })).toBe(400);
    expect(handler.sessions).toBe(0);
    expect(live()).toBe(0);

    const a = new Client({ name: "a", version: "0" });
    await a.connect(new StreamableHTTPClientTransport(new URL(url)));
    cleanups.push(() => a.close());
    expect((await a.listTools()).tools.length).toBe(11);
    const b = new Client({ name: "b", version: "0" });
    await b.connect(new StreamableHTTPClientTransport(new URL(url)));
    cleanups.push(() => b.close());
    expect(handler.sessions).toBe(1);
    await expect.poll(() => live()).toBe(1);
    await expect(a.listTools()).rejects.toThrow();
    expect((await b.listTools()).tools.length).toBe(11);
  });
});

describe("nuocad-mcp", () => {
  it("parses its arguments", () => {
    expect(parseArgs(["plate.nuocad", "--commands", "sketch.*,inspect.*", "--tools", "read,get_state"])).toEqual({ ok: true, args: { file: "plate.nuocad", commands: ["sketch.*", "inspect.*"], tools: ["read", "get_state"], headless: false, noFetch: false } });
    expect(parseArgs([])).toEqual({ ok: true, args: { file: null, commands: null, tools: null, headless: false, noFetch: false } });
    expect(parseArgs(["--headless"])).toEqual({ ok: true, args: { file: null, commands: null, tools: null, headless: true, noFetch: false } });
    expect(parseArgs(["--tools", "read,nope"])).toMatchObject({ ok: false, error: expect.stringContaining("no tool nope") });
    // The view tools (agent views V4) are served by name too.
    expect(parseArgs(["--tools", "read,screenshot,view"])).toEqual({ ok: true, args: { file: null, commands: null, tools: ["read", "screenshot", "view"], headless: false, noFetch: false } });
    expect(parseArgs(["--commands"])).toMatchObject({ ok: false, error: "--commands needs a comma-separated list" });
    expect(parseArgs(["a", "b"])).toMatchObject({ ok: false });
    expect(parseArgs(["--help"])).toMatchObject({ ok: false, help: true });
  });

  // Value: protects=the default assembly works end to end as a client starts it: nuocad-mcp over stdio opens the plate,
  // serves only the tools picked, and a client of the SDK measures the plate's golden volume; fails_when=the command
  // writes anything but the protocol to stdout (the client fails to parse), the file is not opened, or --tools is
  // ignored; why_new=the command is new; seam=a child process over stdio; no_claim=the built bin under Node
  // (scripts/package-check.sh runs that).
  // Value: protects=the exit codes and messages a client that starts the command shows its user when it cannot serve
  // (2 bad usage, 0 help, 1 a file it cannot read or open), all before anything is served on stdout; fails_when=a
  // refused file falls through to serving an empty design (the agent edits nothing the user opened), usage errors exit
  // 1 or 0, or the reason is not written to stderr; why_new=only parseArgs and the served plate were covered;
  // seam=main() in process, stderr spied, and a temp file of bytes that are no UTF-8; no_claim=the runtime failing to
  // load (the WebAssembly loads in every test process).
  it("exits with a code and a reason when it cannot serve", async () => {
    const stderr: string[] = [];
    const write = vi.spyOn(process.stderr, "write").mockImplementation((chunk) => (stderr.push(String(chunk)), true));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nuocad-mcp-"));
    try {
      expect(await main(["--nope"])).toBe(2);
      expect(stderr.join("")).toBe(`unknown flag --nope\n${USAGE}\n`);
      stderr.length = 0;
      expect(await main(["--help"])).toBe(0);
      expect(stderr.join("")).toBe(`nuocad-mcp ${version}\n${USAGE}\n`);
      stderr.length = 0;
      expect(await main([path.join(dir, "missing.nuocad")])).toBe(1);
      expect(stderr.join("")).toMatch(/^cannot read .*missing\.nuocad: /);
      stderr.length = 0;
      const binary = path.join(dir, "binary.nuocad");
      fs.writeFileSync(binary, new Uint8Array([0xff, 0xfe, 0x00, 0x81]));
      expect(await main([binary])).toBe(1);
      expect(stderr.join("")).toMatch(/^E_PROJECT_FORMAT: .*not UTF-8/);
      stderr.length = 0;
      const notALog = path.join(ROOT, "package.json"); // UTF-8 text the log loader refuses
      expect(await main([notALog])).toBe(1);
      expect(stderr.join("").startsWith(`${notALog}: `), stderr.join("")).toBe(true);
    } finally {
      write.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("serves the plate over stdio", async () => {
    const client = new Client({ name: "stdio-test", version: "0" });
    await client.connect(new StdioClientTransport({ command: "bun", args: [path.join(ROOT, "src/lib/nuocad-mcp.ts"), path.join(ROOT, "tests/sessions/plate.nuocad"), "--tools", "read,get_state"], cwd: ROOT, stderr: "ignore" }));
    cleanups.push(() => client.close());
    expect(client.getServerVersion()?.name).toBe("nuocad");
    expect((await client.listTools()).tools.map((t) => t.name)).toEqual(["read", "get_state"]);
    expect(await volume(client)).toBeCloseTo(PLATE_VOLUME_MM3, 6);
  });
});
