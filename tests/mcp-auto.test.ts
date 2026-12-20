// nuocad-mcp's auto mode (docs/plans/2026-12-18-agent-views.md, step V10; src/mcp/auto.ts): a session starts on a
// design of its own when no NuoCAD tab is linked to nuocad-bridge, moves to the tab once one links while it changed
// nothing, and stays where it is (saying so once) after design work. The front is the SDK's own client over an
// in-memory pair; the tab is the real bridge with bridge-support's in-process tab.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, describe, expect, it } from "vitest";
import { bridgeAddress, createAutoServer, headlessUpstream, tabLinked, tabUpstream, type BridgeAddress } from "../src/mcp/auto.js";
import { toolContext, type ToolContext } from "../src/mcp/context.js";
import { localLongCallTools } from "../src/mcp/longCalls.js";
import type { ToolAnnotations } from "../src/mcp/tool.js";
import { nuocadTools } from "../src/mcp/tools.js";
import { uiTools } from "../src/mcp/ui.js";
import { viewTools } from "../src/mcp/view.js";
import { loadCadRuntime } from "../src/runtime/load.js";
import { headlessViewEndpoint } from "../src/view/headless.js";
import { bridge, cad, cleanUp, closers, CREDENTIAL, structured, tab, text } from "./bridge-support.js";

afterEach(cleanUp);

const ROOT = path.resolve(import.meta.dirname, "..");

const annotations = new Map<string, ToolAnnotations>([...nuocadTools(), ...viewTools(null), ...uiTools(null), ...localLongCallTools()].map((t) => [t.name, t.annotations]));

/** Pictures of the design `context` holds, drawn in software. */
const viewsOf = (context: ToolContext) =>
  viewTools(
    headlessViewEndpoint(async () => {
      const r = await context.request({ kind: "snapshot" });
      if (r.kind !== "snapshot") throw new Error(r.kind);
      return r.snapshot;
    }),
  );

/** A tab with the surface the app links: the package tools, views and the ui tool. */
async function appTab(url: string, token: string) {
  const ctx = toolContext(await cad());
  return tab(url, token, ctx, { tools: [...nuocadTools(), ...viewsOf(ctx), ...uiTools(null)] });
}

/** The front of auto mode as nuocad-mcp builds it, with the client an agent would be, over the bridge at `url`. Its
 *  runtime is its own (cad() shares one between tabs). */
async function front(url: string | null) {
  const runtime = await loadCadRuntime();
  const context = toolContext(runtime);
  const views = viewsOf(context);
  const address: BridgeAddress | null = url ? { url, token: CREDENTIAL } : null;
  const { server, upstream } = await createAutoServer({
    name: "nuocad",
    version: "test",
    annotations,
    lookEveryMs: 0,
    headless: () => headlessUpstream({ name: "nuocad", version: "test", context, tools: [...nuocadTools(), ...views, ...uiTools(null), ...localLongCallTools()] }),
    tab: async () => (address && (await tabLinked(address)) ? tabUpstream(address) : null),
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: "agent", version: "test" });
  const listChanged: number[] = [];
  client.setNotificationHandler(ToolListChangedNotificationSchema, async () => void listChanged.push(1));
  await client.connect(b);
  closers.push(() => client.close());
  return { client, upstream, listChanged };
}

const sketch = (intent: string, expected_revision = 0) => ({ name: "execute", arguments: { id: "sketch.create", params: { plane: "XY" }, intent, expected_revision } });
const all = (r: unknown) => ((r as { content: { text?: string }[] }).content.map((c) => c.text ?? "").join("\n"));

describe("bridgeAddress and tabLinked", () => {
  it("reads the bridge's port and credential beside its state file, and nothing else", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nuocad-auto-"));
    closers.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    const state = path.join(dir, "bridge-state.json");
    expect(bridgeAddress(state)).toBeNull();
    expect(bridgeAddress(null)).toBeNull();
    fs.writeFileSync(path.join(dir, "bridge-current.port"), "19787\n");
    expect(bridgeAddress(state)).toBeNull(); // no credential yet
    fs.writeFileSync(path.join(dir, "bridge-mcp-token"), `${CREDENTIAL}\n`);
    expect(bridgeAddress(state)).toEqual({ url: "http://127.0.0.1:19787", token: CREDENTIAL });
    fs.writeFileSync(path.join(dir, "bridge-current.port"), "not a port");
    expect(bridgeAddress(state)).toBeNull();
  });

  it("asks the bridge whether a tab is linked, false when it does not answer", async () => {
    const { url, token } = await bridge();
    expect(await tabLinked({ url, token: CREDENTIAL })).toBe(false);
    await tab(url, token, toolContext(await cad())).reach("linked");
    expect(await tabLinked({ url, token: CREDENTIAL })).toBe(true);
    expect(await tabLinked({ url, token: "wrong-credential-0123456789abcdef" })).toBe(false);
    expect(await tabLinked({ url: "http://127.0.0.1:9", token: CREDENTIAL })).toBe(false);
  });
});

describe("nuocad-mcp's auto mode", () => {
  it("starts in the tab when one is linked", async () => {
    const { url, token } = await bridge();
    const t = await appTab(url, token);
    await t.reach("linked");
    const f = await front(url);
    expect(f.upstream().kind).toBe("tab");
    expect((await f.client.callTool(sketch("in the tab"))).isError).toBeFalsy();
    expect(t.ctx.revision).toBe(1);
  });

  it("starts on a design of its own, and moves to a tab that links while it changed nothing", async () => {
    const { url, token } = await bridge();
    const f = await front(url);
    expect(f.upstream().kind).toBe("headless");
    const headlessNames = (await f.client.listTools()).tools.map((t) => t.name).sort();
    expect(structured(await f.client.callTool({ name: "get_state", arguments: {} }))["revision"]).toBe(0);
    expect((await f.client.callTool({ name: "screenshot", arguments: { width: 64, height: 40 } })).isError).toBeFalsy();

    const t = await appTab(url, token);
    await t.reach("linked");
    const moved = await f.client.callTool(sketch("after the move"));
    expect(moved.isError).toBeFalsy();
    expect(f.upstream().kind).toBe("tab");
    expect(all(moved)).toContain("Moved to the NuoCAD tab linked to nuocad-bridge");
    expect(t.calls).toContainEqual({ tool: "execute", intent: "after the move" });
    expect(t.ctx.revision).toBe(1);
    await expect.poll(() => f.listChanged.length).toBeGreaterThan(0);
    // The same tool names either way: a client that ignores tools/list_changed calls what it knew.
    expect((await f.client.listTools()).tools.map((t) => t.name).sort()).toEqual(headlessNames);
    // Said once.
    expect(text(await f.client.callTool({ name: "get_state", arguments: {} }))).not.toContain("Moved to");
  });

  it("stays on its own design after design work there, and says so once when a tab links", async () => {
    const { url, token } = await bridge();
    const f = await front(url);
    expect((await f.client.callTool(sketch("headless work"))).isError).toBeFalsy();
    // A refused change and a read are no design work; this one landed.
    const t = await appTab(url, token);
    await t.reach("linked");
    const after = await f.client.callTool({ name: "get_state", arguments: {} });
    expect(f.upstream().kind).toBe("headless");
    expect(structured(after)["revision"]).toBe(1);
    expect(all(after)).toContain("this session stays on its own design");
    expect(all(await f.client.callTool({ name: "get_state", arguments: {} }))).not.toContain("stays on");
    expect(t.calls).toEqual([]);
    expect(t.ctx.revision).toBe(0);
  });

  it("moves after reads and refused changes, which are no design work", async () => {
    const { url, token } = await bridge();
    const f = await front(url);
    const refused = await f.client.callTool(sketch("a stale revision", 7));
    expect(refused.isError).toBe(true);
    await f.client.callTool({ name: "read", arguments: { id: "doc.summary" } });
    const t = await appTab(url, token);
    await t.reach("linked");
    expect((await f.client.callTool(sketch("in the tab"))).isError).toBeFalsy();
    expect(f.upstream().kind).toBe("tab");
    expect(t.ctx.revision).toBe(1);
  });

  it("never moves without a bridge to look at (--headless)", async () => {
    const f = await front(null);
    expect((await f.client.callTool({ name: "get_state", arguments: {} })).isError).toBeFalsy();
    expect(f.upstream().kind).toBe("headless");
  });
});

describe("nuocad-mcp with no design file, over stdio", () => {
  it("serves its own design, then the tab of the bridge its state folder names", async () => {
    const { url, token } = await bridge();
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "nuocad-auto-home-"));
    closers.push(() => fs.rmSync(home, { recursive: true, force: true }));
    const dir = path.join(home, "nuocad");
    fs.mkdirSync(dir);
    // What nuocad-bridge writes beside its default state file (bridge-tokens.json).
    fs.writeFileSync(path.join(dir, "bridge-current.port"), `${new URL(url).port}\n`);
    fs.writeFileSync(path.join(dir, "bridge-mcp-token"), `${CREDENTIAL}\n`);
    const client = new Client({ name: "stdio-test", version: "0" });
    const env = Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined));
    await client.connect(new StdioClientTransport({ command: "bun", args: [path.join(ROOT, "src/lib/nuocad-mcp.ts")], cwd: ROOT, env: { ...env, XDG_CONFIG_HOME: home }, stderr: "ignore" }));
    closers.push(() => client.close());
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["execute", "screenshot", "view", "ui", "pending", "cancel", "running"]));
    expect(structured(await client.callTool({ name: "get_state", arguments: {} }))["revision"]).toBe(0);
    const t = await appTab(url, token);
    await t.reach("linked");
    // It looks again at most every 2 s.
    await new Promise((r) => setTimeout(r, 2100));
    const moved = await client.callTool(sketch("from nuocad-mcp"));
    expect(all(moved)).toContain("Moved to the NuoCAD tab");
    expect(t.ctx.revision).toBe(1);
  }, 30_000);
});
