// nuocad/mcp/server (docs/plans/2026-11-22-mcp-library.md, "Testing"): a client of the official MCP SDK talks to a
// server a host built with createServer (in memory), to the Streamable HTTP handler on a loopback port, and to the
// nuocad-mcp command over stdio with the plate of tests/sessions/plate.nuocad.

import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ResourceUpdatedNotificationSchema, ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, describe, expect, it } from "vitest";
import { CadRuntime, loadCadRuntime } from "../src/lib/index.js";
import { answer, defaultInstructions, definePrompt, defineResource, defineTool, nuocadResources, nuocadTools, toolContext, type RuntimeEndpoint } from "../src/lib/mcp.js";
import { createServer, streamableHttpHandler } from "../src/lib/mcp-server.js";
import { parseArgs } from "../src/mcp/cli.js";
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
    expect(tools.map((t) => t.name)).toEqual(["read", "execute", "list_commands", "describe_command", "get_state", "amend", "retract", "resolve", "bodies"]);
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

  function post(url: string, headers: Record<string, string>): Promise<number> {
    return new Promise((resolve, reject) => {
      const req = http.request(url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers } }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.on("error", reject);
      req.end(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "x", version: "0" } } }));
    });
  }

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
});

describe("nuocad-mcp", () => {
  it("parses its arguments", () => {
    expect(parseArgs(["plate.nuocad", "--commands", "sketch.*,inspect.*", "--tools", "read,get_state"])).toEqual({ ok: true, args: { file: "plate.nuocad", commands: ["sketch.*", "inspect.*"], tools: ["read", "get_state"] } });
    expect(parseArgs([])).toEqual({ ok: true, args: { file: null, commands: null, tools: null } });
    expect(parseArgs(["--tools", "read,nope"])).toMatchObject({ ok: false, error: expect.stringContaining("no tool nope") });
    expect(parseArgs(["--commands"])).toMatchObject({ ok: false, error: "--commands needs a comma-separated list" });
    expect(parseArgs(["a", "b"])).toMatchObject({ ok: false });
    expect(parseArgs(["--help"])).toMatchObject({ ok: false, help: true });
  });

  // Value: protects=the default assembly works end to end as a client starts it: nuocad-mcp over stdio opens the plate,
  // serves only the tools picked, and a client of the SDK measures the plate's golden volume; fails_when=the command
  // writes anything but the protocol to stdout (the client fails to parse), the file is not opened, or --tools is
  // ignored; why_new=the command is new; seam=a child process over stdio; no_claim=the built bin under Node
  // (scripts/package-check.sh runs that).
  it("serves the plate over stdio", async () => {
    const client = new Client({ name: "stdio-test", version: "0" });
    await client.connect(new StdioClientTransport({ command: "bun", args: [path.join(ROOT, "src/lib/nuocad-mcp.ts"), path.join(ROOT, "tests/sessions/plate.nuocad"), "--tools", "read,get_state"], cwd: ROOT, stderr: "ignore" }));
    cleanups.push(() => client.close());
    expect(client.getServerVersion()?.name).toBe("nuocad");
    expect((await client.listTools()).tools.map((t) => t.name)).toEqual(["read", "get_state"]);
    expect(await volume(client)).toBeCloseTo(PLATE_VOLUME_MM3, 6);
  });
});
