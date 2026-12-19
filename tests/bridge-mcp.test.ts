// nuocad-bridge's MCP relay (src/bridge/relay.ts) and the tab's end of the agent link (src/ui/agent/link.ts), end to end
// in Node: the real bridge on an ephemeral loopback port, a "tab" that is the link over a CAD runtime in process, and
// the SDK's own MCP client as the agent. What GATE-LOCAL-BRIDGE taught is held here: the tools are listed with no tab
// (the package's list, then the one the last tab sent), a call without a tab or past the timeout answers Unavailable,
// one tab holds the link, the agent is told when a tab links or the user changes the design, sessions are capped.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ResourceUpdatedNotificationSchema, ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { defaultSettings } from "../src/bridge/config.js";
import { mcpClientToken, mcpSetupText, mcpTokenFile } from "../src/bridge/mcpToken.js";
import { createBridge, type Bridge } from "../src/bridge/server.js";
import { pairBridge } from "../src/compute/bridgeClient.js";
import { toolContext, type ToolContext } from "../src/mcp/context.js";
import { nuocadResources } from "../src/mcp/resources.js";
import { wrapTools } from "../src/mcp/tool.js";
import { nuocadTools } from "../src/mcp/tools.js";
import { loadCadRuntime } from "../src/runtime/load.js";
import type { CadRuntime } from "../src/runtime/runtime.js";
import { startAgentLink, type AgentCall, type AgentLink, type LinkState } from "../src/ui/agent/link.js";

const CREDENTIAL = "test-client-credential-0123456789abcdef";
const env = { fetch: globalThis.fetch.bind(globalThis) };

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  while (closers.length) await closers.pop()!();
});

let runtime: CadRuntime | null = null;
async function cad(): Promise<CadRuntime> {
  runtime ??= await loadCadRuntime();
  runtime.handle({ kind: "new" });
  return runtime;
}

async function bridge(over: { relayTimeoutMs?: number; maxMcpSessions?: number } = {}): Promise<{ bridge: Bridge; url: string; token: string; lines: string[] }> {
  const lines: string[] = [], codes: string[] = [];
  const b = createBridge(
    { ...defaultSettings(), stateFile: null },
    {
      version: "test",
      adapters: [],
      mcpToken: CREDENTIAL,
      ...over,
      log: (l) => {
        lines.push(l);
        const m = /Pairing code: (\w{4}-\w{4})/.exec(l);
        if (m) codes.push(m[1]!);
      },
    },
  );
  const port = await b.listen(0);
  closers.push(() => b.close());
  const url = `http://127.0.0.1:${port}`;
  b.pairing.code();
  return { bridge: b, url, token: await pairBridge(env, url, codes.at(-1)!), lines };
}

interface Tab {
  readonly link: AgentLink;
  readonly states: LinkState[];
  readonly calls: (AgentCall | null)[];
  readonly ctx: ToolContext;
  /** Resolves when the link reaches `state`. */
  reach(state: LinkState["state"]): Promise<void>;
}

function tab(url: string, token: string, ctx: ToolContext, opts: { takeover?: boolean; tools?: ReturnType<typeof nuocadTools> } = {}): Tab {
  const states: LinkState[] = [];
  const calls: (AgentCall | null)[] = [];
  const waiters: { state: string; resolve: () => void }[] = [];
  const link = startAgentLink({
    bridgeUrl: url,
    token,
    fetch: globalThis.fetch.bind(globalThis),
    surface: { tools: opts.tools ?? nuocadTools(), resources: nuocadResources(), context: ctx },
    ...(opts.takeover ? { takeover: true } : {}),
    retryMs: [50, 100],
    onState: (s) => {
      states.push(s);
      for (const w of waiters.filter((x) => x.state === s.state)) w.resolve();
    },
    onCall: (c) => calls.push(c),
  });
  closers.push(() => link.stop());
  return {
    link,
    states,
    calls,
    ctx,
    reach: (state) => (states.some((s) => s.state === state) ? Promise.resolve() : new Promise((resolve) => waiters.push({ state, resolve }))),
  };
}

async function agent(url: string, credential = CREDENTIAL): Promise<Client> {
  const c = new Client({ name: "agent-test", version: "0" });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${credential}` } } }));
  closers.push(() => c.close());
  return c;
}

const text = (r: unknown) => ((r as { content: { type: string; text?: string }[] }).content.find((c) => c.type === "text")?.text ?? "");
const structured = (r: unknown) => (r as { structuredContent: Record<string, unknown> }).structuredContent;
const description = async (c: Client, name: string) => (await c.listTools()).tools.find((t) => t.name === name)?.description ?? "";

describe("the MCP relay", () => {
  it("lists NuoCAD's tools before any tab linked, and answers a call Unavailable", async () => {
    const { url } = await bridge();
    const c = await agent(url);
    const names = (await c.listTools()).tools.map((t) => t.name);
    expect(names).toEqual(nuocadTools().map((t) => t.name));
    const r = await c.callTool({ name: "get_state", arguments: {} });
    expect(r.isError).toBe(true);
    expect(structured(r)["error"]).toMatchObject({ code: "Unavailable", sideEffects: "none" });
    expect(text(r)).toMatch(/no NuoCAD tab is linked/);
  });

  it("forwards an agent's calls to the linked tab, which runs them on its own design", async () => {
    const { url, token, bridge: b } = await bridge();
    const t = tab(url, token, toolContext(await cad()));
    await t.reach("linked");
    const c = await agent(url);
    expect(await description(c, "execute")).toContain("sketch.create");
    const made = await c.callTool({ name: "execute", arguments: { id: "sketch.create", params: { plane: "XY" }, intent: "a sketch on XY", expected_revision: 0 } });
    expect(made.isError).toBeFalsy();
    const state = structured(await c.callTool({ name: "get_state", arguments: {} }));
    expect(state["revision"]).toBe(1);
    expect(t.calls).toContainEqual({ tool: "execute", intent: "a sketch on XY" });
    expect(t.calls.at(-1)).toBeNull();
    const log = await c.readResource({ uri: "nuocad://design/log" });
    expect((log.contents[0] as { text: string }).text).toContain("sketch.create");
    expect(b.relayProblem).toBeNull();
  });

  it("keeps the list the last tab sent, and refuses calls once the tab is gone", async () => {
    const { url, token } = await bridge();
    const t = tab(url, token, toolContext(await cad()));
    await t.reach("linked");
    const c = await agent(url);
    await c.listTools(); // the tab's list, kept
    t.link.stop();
    await new Promise((r) => setTimeout(r, 50));
    expect(await description(c, "execute")).toContain("sketch.create");
    const r = await c.callTool({ name: "get_state", arguments: {} });
    expect(structured(r)["error"]).toMatchObject({ code: "Unavailable" });
  });

  it("answers the kept list, never an error, when the tab fails to list its tools", async () => {
    const { url, token } = await bridge();
    const ctx = toolContext(await cad());
    const failing: ToolContext = { ...ctx, commands: () => Promise.reject(new Error("the runtime is busy")), onPush: (l) => ctx.onPush(l) };
    await tab(url, token, failing).reach("linked");
    const names = (await (await agent(url)).listTools()).tools.map((t) => t.name);
    expect(names).toEqual(nuocadTools().map((t) => t.name));
  });

  it("tells a connected agent the tool list changed when a tab links", async () => {
    const { url, token } = await bridge();
    const c = await agent(url);
    const told = new Promise<void>((r) => c.setNotificationHandler(ToolListChangedNotificationSchema, async () => r()));
    await new Promise((r) => setTimeout(r, 100)); // the client's notification stream opens
    await tab(url, token, toolContext(await cad())).reach("linked");
    await told;
  });

  it("tells a subscribed agent when the user changes the design", async () => {
    const { url, token } = await bridge();
    const rt = await cad();
    await tab(url, token, toolContext(rt)).reach("linked");
    const c = await agent(url);
    const updated = new Promise<string>((r) => c.setNotificationHandler(ResourceUpdatedNotificationSchema, async (n) => r(n.params.uri)));
    await c.subscribeResource({ uri: "nuocad://design/state" });
    // The user, in the same tab: another session of the runtime.
    const user = toolContext(rt);
    closers.push(() => user.dispose());
    await user.execute("sketch.create", { plane: "XY" }, user.meta("the user's sketch"));
    expect(await updated).toBe("nuocad://design/state");
  });

  it("answers Unavailable, side effects unknown, when the tab does not answer in time", async () => {
    const { url, token } = await bridge({ relayTimeoutMs: 200 });
    const hang = wrapTools(nuocadTools(), (call, next) => (call.tool.name === "get_state" ? new Promise(() => undefined) : next(call)));
    await tab(url, token, toolContext(await cad()), { tools: hang }).reach("linked");
    const r = await (await agent(url)).callTool({ name: "get_state", arguments: {} });
    expect(structured(r)["error"]).toMatchObject({ code: "Unavailable", sideEffects: "unknown" });
    expect(text(r)).toMatch(/did not answer within 200 ms/);
  });

  it("lets one tab hold the link: a second is refused until it takes over", async () => {
    const { url, token } = await bridge();
    const rt = await cad();
    const first = tab(url, token, toolContext(rt));
    await first.reach("linked");
    const second = tab(url, token, toolContext(rt));
    await second.reach("taken");
    expect(second.states.at(-1)).toMatchObject({ state: "taken", detail: expect.stringMatching(/another NuoCAD tab holds/) });
    const third = tab(url, token, toolContext(rt), { takeover: true });
    await third.reach("linked");
    await first.reach("taken");
  });

  it("tells the tab to pair again when the bridge does not know its token", async () => {
    const { url } = await bridge();
    const t = tab(url, "not-a-token", toolContext(await cad()));
    await t.reach("unpaired");
  });

  it("names both causes when the bridge cannot be reached, and keeps trying", async () => {
    const t = tab("http://127.0.0.1:9", "x", toolContext(await cad()));
    await t.reach("unreachable");
    expect(t.states.find((s) => s.state === "unreachable")).toMatchObject({ detail: expect.stringMatching(/not running, or this browser's permission/) });
    await new Promise((r) => setTimeout(r, 300));
    expect(t.states.filter((s) => s.state === "connecting").length).toBeGreaterThan(1);
  });

  it("keeps at most maxSessions agent sessions, closing the least recently used", async () => {
    const { url, bridge: b } = await bridge({ maxMcpSessions: 2 });
    const first = await agent(url);
    await agent(url);
    await agent(url);
    expect(b.relayProblem).toBeNull();
    await expect(first.listTools()).rejects.toThrow(/404|no session/);
  });

  it("refuses an agent without the client credential", async () => {
    const { url } = await bridge();
    await expect(agent(url, "wrong")).rejects.toThrow(/401|credential/);
  });
});

describe("the MCP client credential", () => {
  it("is made once, kept for the owner only, and given to Claude Code and Codex by --mcp-setup", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nuocad-mcp-token-"));
    closers.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = mcpTokenFile(path.join(dir, "bridge-tokens.json"))!;
    const token = mcpClientToken(file);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(mcpClientToken(file)).toBe(token);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    const text = mcpSetupText(8765, token);
    expect(text).toContain(`claude mcp add --transport http nuocad http://127.0.0.1:8765/mcp --header "Authorization: Bearer ${token}"`);
    expect(text).toContain("codex mcp add nuocad --url http://127.0.0.1:8765/mcp --bearer-token-env-var NUOCAD_MCP_TOKEN");
    expect(mcpClientToken(null)).not.toBe(mcpClientToken(null));
  });
});
