// GATE-LOCAL-BRIDGE's stand-in bridge (scripts/gates/local-bridge/): the plumbing proven in Node before a browser is
// involved. A fake tab links over each transport the plan weighs (a fetch stream down and POST up, or a WebSocket) and
// answers stub tools; the SDK's own MCP client calls them through the bridge. Covered: the Host, Origin and credential
// checks, the one-tab lease and take-over, no tab, a timeout, a tab that goes mid-call, two clients at once, a large
// answer, and tools/list_changed when a tab links. What only a browser can show (a hosted HTTPS page, mixed content,
// Local Network Access) is the gate's manual run (scripts/gates/local-bridge/README.md).

import http from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { createGateBridge, type GateBridge } from "../scripts/gates/local-bridge/gate-bridge.js";

const CODE = "ABCDEFGH";
const TOKEN = "client-credential";
const ORIGIN = "https://gate.example";

const open: { close(): Promise<void> | void }[] = [];
afterEach(async () => {
  while (open.length) await open.pop()!.close();
});

async function start(timeoutMs = 5000, noTab: "error" | "placeholder" = "placeholder"): Promise<{ gate: GateBridge; url: string; port: number }> {
  const gate = createGateBridge({ allowedOrigins: [ORIGIN], timeoutMs, noTab, pairingCode: CODE, mcpToken: TOKEN, log: () => undefined });
  const port = await gate.listen(0);
  open.push(gate);
  return { gate, url: `http://127.0.0.1:${port}`, port };
}

async function pair(url: string): Promise<string> {
  const r = await fetch(`${url}/gate/pair`, { method: "POST", body: JSON.stringify({ code: "abcd-efgh" }) });
  expect(r.status).toBe(200);
  return ((await r.json()) as { token: string }).token;
}

type Answer = (method: string, params: Record<string, unknown>) => Promise<unknown> | unknown;

const stubTools: Answer = async (method, params) => {
  if (method === "tools/list") return { tools: [{ name: "gate_echo", inputSchema: { type: "object", properties: { text: { type: "string" } } } }, { name: "gate_big", inputSchema: { type: "object" } }] };
  const args = (params["arguments"] ?? {}) as { text?: string };
  if (params["name"] === "gate_echo") return { content: [{ type: "text", text: `echo: ${args.text}` }] };
  if (params["name"] === "gate_big") return { content: [{ type: "image", mimeType: "image/png", data: Buffer.alloc(2 * 2 ** 20, 7).toString("base64") }] };
  return { content: [{ type: "text", text: "no such tool" }], isError: true };
};

interface FakeTab {
  /** "linked", or the bridge's reason for refusing. */
  readonly linked: Promise<string>;
  close(): void;
  readonly dropped: Promise<void>;
}

/** A tab over the fetch stream: reads requests from the event stream, posts each answer. */
function streamTab(url: string, token: string, answer: Answer, takeover = false): FakeTab {
  const ctl = new AbortController();
  let linked!: (s: string) => void, dropped!: () => void;
  const tab: FakeTab = { linked: new Promise((r) => (linked = r)), dropped: new Promise((r) => (dropped = r)), close: () => ctl.abort() };
  void (async () => {
    try {
      const r = await fetch(`${url}/gate/tab/requests${takeover ? "?takeover=1" : ""}`, { headers: { Authorization: `Bearer ${token}` }, signal: ctl.signal });
      if (!r.ok) linked(`HTTP ${r.status}`);
      const reader = r.body!.pipeThrough(new TextDecoderStream()).getReader();
      let buf = "", tabId = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += value;
        let i;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const ev = /^event: (.*)$/m.exec(block)?.[1];
          const data = /^data: (.*)$/m.exec(block)?.[1];
          if (!ev || data === undefined) continue;
          const msg = JSON.parse(data);
          if (ev === "hello") (tabId = msg.tabId), linked("linked");
          else if (ev === "refused") linked(msg.reason);
          else if (ev === "request")
            void Promise.resolve(answer(msg.method, msg.params)).then((result) =>
              result === undefined ? undefined : fetch(`${url}/gate/tab/answers`, { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify({ tabId, id: msg.id, result }) }),
            );
        }
      }
    } catch {
      /* aborted */
    }
    dropped();
  })();
  open.push(tab);
  return tab;
}

/** A tab over a WebSocket (Node's own client): the token in the first message. */
function wsTab(url: string, token: string, answer: Answer, takeover = false): FakeTab {
  const ws = new WebSocket(`${url.replace(/^http/, "ws")}/gate/tab/ws`);
  let linked!: (s: string) => void, dropped!: () => void;
  const tab: FakeTab = { linked: new Promise((r) => (linked = r)), dropped: new Promise((r) => (dropped = r)), close: () => ws.close() };
  ws.onopen = () => ws.send(JSON.stringify({ type: "hello", token, takeover }));
  ws.onmessage = (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.type === "hello") linked("linked");
    else if (msg.type === "refused") linked(msg.reason);
    else if (msg.type === "request")
      void Promise.resolve(answer(msg.method, msg.params)).then((result) => result !== undefined && ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify({ type: "answer", id: msg.id, result })));
  };
  ws.onclose = () => dropped();
  open.push(tab);
  return tab;
}

async function client(url: string, token = TOKEN): Promise<Client> {
  const c = new Client({ name: "gate-test", version: "0" });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  open.push(c);
  return c;
}

const text = (r: unknown) => ((r as { content: { type: string; text?: string }[] }).content.find((c) => c.type === "text")?.text ?? "");

/** A raw request, so a test sets Host and Origin as a browser or a rebinding page would. */
function raw(port: number, path: string, headers: Record<string, string>): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path, headers }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on("error", reject);
    req.end();
  });
}

describe.each([
  ["stream", streamTab],
  ["ws", wsTab],
] as const)("over the %s transport", (name, makeTab) => {
  it("forwards tools/list and tools/call to the tab", async () => {
    const { gate, url } = await start();
    const tab = makeTab(url, await pair(url), stubTools);
    expect(await tab.linked).toBe("linked");
    expect(gate.linked).toBe(name);
    const c = await client(url);
    expect((await c.listTools()).tools.map((t) => t.name)).toEqual(["gate_echo", "gate_big"]);
    expect(text(await c.callTool({ name: "gate_echo", arguments: { text: "hi" } }))).toBe("echo: hi");
  });

  it("carries a 2 MB answer", async () => {
    const { url } = await start();
    await makeTab(url, await pair(url), stubTools).linked;
    const r = (await (await client(url)).callTool({ name: "gate_big", arguments: {} })) as { content: { data: string }[] };
    expect(Buffer.from(r.content[0]!.data, "base64").length).toBe(2 * 2 ** 20);
  });

  it("answers Unavailable when the tab goes mid-call, and never resends", async () => {
    const { gate, url } = await start();
    let calls = 0;
    const tab: FakeTab = makeTab(url, await pair(url), (m, p): unknown => (m === "tools/call" ? (calls++, tab.close(), undefined) : stubTools(m, p)));
    await tab.linked;
    const r = await (await client(url)).callTool({ name: "gate_echo", arguments: { text: "x" } });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/^Unavailable: the NuoCAD tab went away .*whether a change landed is unknown/);
    expect(calls).toBe(1);
    expect(gate.linked).toBeNull();
  });

  it("holds one tab: a second is refused, unless it takes over", async () => {
    const { url } = await start();
    const token = await pair(url);
    const first = makeTab(url, token, stubTools);
    await first.linked;
    expect(await makeTab(url, token, stubTools).linked).toMatch(/another tab .* holds the link/);
    const third = makeTab(url, token, stubTools, true);
    expect(await third.linked).toBe("linked");
    await first.dropped;
  });
});

describe("the gate bridge", () => {
  it("lists a placeholder tool with no tab, and Unavailable for a call", async () => {
    const { url } = await start();
    const c = await client(url);
    expect((await c.listTools()).tools.map((t) => t.name)).toEqual(["nuocad_status"]);
    expect(text(await c.callTool({ name: "nuocad_status", arguments: {} }))).toMatch(/^Unavailable: no NuoCAD tab is linked/);
    expect(text(await c.callTool({ name: "gate_echo", arguments: {} }))).toMatch(/^Unavailable: no NuoCAD tab is linked/);
  });

  it("answers an explicit error with no tab in error mode, never an empty tool list", async () => {
    const { url } = await start(5000, "error");
    const c = await client(url);
    await expect(c.listTools()).rejects.toThrow(/no NuoCAD tab is linked/);
    const r = await c.callTool({ name: "gate_echo", arguments: {} });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/^Unavailable: no NuoCAD tab is linked/);
  });

  it("answers Unavailable when the tab does not answer in time", async () => {
    const { url } = await start(200);
    await streamTab(url, await pair(url), (m, p) => (m === "tools/call" ? undefined : stubTools(m, p))).linked;
    const r = await (await client(url)).callTool({ name: "gate_echo", arguments: {} });
    expect(text(r)).toMatch(/^Unavailable: the NuoCAD tab did not answer within 200 ms/);
  });

  it("serves two MCP clients at once through one tab", async () => {
    const { gate, url } = await start();
    await wsTab(url, await pair(url), stubTools).linked;
    const [a, b] = await Promise.all([client(url), client(url)]);
    const [ra, rb] = await Promise.all([a.callTool({ name: "gate_echo", arguments: { text: "a" } }), b.callTool({ name: "gate_echo", arguments: { text: "b" } })]);
    expect([text(ra), text(rb)]).toEqual(["echo: a", "echo: b"]);
    expect(gate.sessions).toBe(2);
  });

  it("tells a connected client the tool list changed when a tab links", async () => {
    const { url } = await start();
    const c = await client(url);
    const told = new Promise<void>((r) => c.setNotificationHandler(ToolListChangedNotificationSchema, async () => r()));
    // The notification travels on the client's standalone GET stream; give it a moment to open.
    await new Promise((r) => setTimeout(r, 100));
    await streamTab(url, await pair(url), stubTools).linked;
    await told;
    expect((await c.listTools()).tools.map((t) => t.name)).toEqual(["gate_echo", "gate_big"]);
  });

  it("refuses an MCP client without the credential", async () => {
    const { url } = await start();
    await expect(client(url, "wrong")).rejects.toThrow(/401|credential/);
  });

  it("refuses a foreign Origin and a foreign Host, for fetch and for the WebSocket upgrade", async () => {
    const { port } = await start();
    const host = `127.0.0.1:${port}`;
    expect(await raw(port, "/gate/health", { Host: host, Origin: ORIGIN })).toBe(200);
    expect(await raw(port, "/gate/health", { Host: host, Origin: "https://evil.example" })).toBe(403);
    expect(await raw(port, "/gate/health", { Host: `evil.example:${port}` })).toBe(403);
    const upgrade = { Host: host, Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==" };
    expect(await raw(port, "/gate/tab/ws", { ...upgrade, Origin: "https://evil.example" })).toBe(403);
  });

  it("refuses a tab without a paired token, and a pairing code used twice", async () => {
    const { url } = await start();
    expect(await streamTab(url, "nope", stubTools).linked).toBe("HTTP 401");
    await pair(url);
    expect((await fetch(`${url}/gate/pair`, { method: "POST", body: JSON.stringify({ code: CODE }) })).status).toBe(401);
  });
});
