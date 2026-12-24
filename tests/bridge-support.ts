// The harness of the bridge's MCP tests (bridge-mcp.test.ts, bridge-debug.test.ts): the real bridge on an ephemeral
// loopback port, a "tab" that is the agent link over a CAD runtime in process, and the SDK's own MCP client as the
// agent. Each test file runs `cleanUp` after each test.

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { defaultSettings } from "../src/bridge/config.js";
import { createBridge, type Bridge } from "../src/bridge/server.js";
import { pairBridge } from "../src/compute/bridgeClient.js";
import { toolContext, type ToolContext } from "../src/mcp/context.js";
import type { McpSurface } from "../src/mcp/dispatch.js";
import { nuocadResources } from "../src/mcp/resources.js";
import { nuocadTools } from "../src/mcp/tools.js";
import { loadCadRuntime } from "../src/runtime/load.js";
import type { CadRuntime } from "../src/runtime/runtime.js";
import { startAgentLink, type AgentCall, type AgentLink, type LinkState } from "../src/ui/agent/link.js";

export const CREDENTIAL = "test-client-credential-0123456789abcdef";
const env = { fetch: globalThis.fetch.bind(globalThis) };

export const closers: (() => Promise<void> | void)[] = [];
export async function cleanUp(): Promise<void> {
  while (closers.length) await closers.pop()!();
}

let runtime: CadRuntime | null = null;
export async function cad(): Promise<CadRuntime> {
  runtime ??= await loadCadRuntime();
  runtime.handle({ kind: "new" });
  return runtime;
}

export async function bridge(over: { relayTimeoutMs?: number; relayBatchTimeoutMs?: number; relayListTimeoutMs?: number; relayMaxCallMs?: number; maxMcpSessions?: number; headlessRuntime?: boolean | (() => Promise<McpSurface>); maxRequestBytes?: number; stateFile?: string } = {}): Promise<{ bridge: Bridge; url: string; token: string; lines: string[] }> {
  const lines: string[] = [], codes: string[] = [];
  const { maxRequestBytes, stateFile = null, ...options } = over;
  const b = createBridge(
    { ...defaultSettings(), stateFile, ...(maxRequestBytes !== undefined ? { maxRequestBytes } : {}) },
    {
      version: "test",
      adapters: [],
      mcpToken: CREDENTIAL,
      ...options,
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

export interface Tab {
  readonly link: AgentLink;
  readonly states: LinkState[];
  readonly calls: (AgentCall | null)[];
  readonly ctx: ToolContext;
  /** Resolves when the link reaches `state`. */
  reach(state: LinkState["state"]): Promise<void>;
}

export function tab(url: string, token: string, ctx: ToolContext, opts: { takeover?: boolean; tools?: ReturnType<typeof nuocadTools>; resources?: ReturnType<typeof nuocadResources>; fetch?: typeof fetch } = {}): Tab {
  const states: LinkState[] = [];
  const calls: (AgentCall | null)[] = [];
  const waiters: { state: string; resolve: () => void }[] = [];
  const link = startAgentLink({
    bridgeUrl: url,
    token,
    fetch: opts.fetch ?? globalThis.fetch.bind(globalThis),
    surface: { tools: opts.tools ?? nuocadTools(), resources: opts.resources ?? nuocadResources(), context: ctx },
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

export async function agent(url: string, credential = CREDENTIAL, headers: Record<string, string> = {}): Promise<Client> {
  const c = new Client({ name: "agent-test", version: "0" });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${credential}`, ...headers } } }));
  closers.push(() => c.close());
  return c;
}

export const text = (r: unknown) => ((r as { content: { type: string; text?: string }[] }).content.find((c) => c.type === "text")?.text ?? "");
export const structured = (r: unknown) => (r as { structuredContent: Record<string, unknown> }).structuredContent;
export const description = async (c: Client, name: string) => (await c.listTools()).tools.find((t) => t.name === name)?.description ?? "";
