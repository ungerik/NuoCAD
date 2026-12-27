// nuocad-mcp's auto mode (docs/plans/2026-12-18-agent-views.md, step V10; src/mcp/auto.ts): a session starts on a
// design of its own when no NuoCAD tab is linked to nuocad-bridge, moves to the tab once one links while it changed
// nothing, and stays where it is (saying so once) after design work. The front is the SDK's own client over an
// in-memory pair; the tab is the real bridge with bridge-support's in-process tab.

import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ResourceUpdatedNotificationSchema, ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, describe, expect, it } from "vitest";
import { bridgeAddress, createAutoServer, goneStatus, headlessUpstream, tabLinked, tabUpstream, type BridgeAddress } from "../src/mcp/auto.js";
import { bridgeStateFile } from "../src/mcp/cli.js";
import { toolContext, type ToolContext } from "../src/mcp/context.js";
import { localLongCallTools } from "../src/mcp/longCalls.js";
import { nuocadResources } from "../src/mcp/resources.js";
import type { ToolAnnotations } from "../src/mcp/tool.js";
import { nuocadTools } from "../src/mcp/tools.js";
import { uiTools } from "../src/mcp/ui.js";
import { userTools } from "../src/mcp/user.js";
import { viewTools } from "../src/mcp/view.js";
import { loadCadRuntime } from "../src/runtime/load.js";
import { headlessViewEndpoint, snapshotOf } from "../src/view/headless.js";
import { agent, bridge, cad, cleanUp, closers, CREDENTIAL, structured, tab, text } from "./bridge-support.js";

afterEach(cleanUp);

const ROOT = path.resolve(import.meta.dirname, "..");

const annotations = new Map<string, ToolAnnotations>([...nuocadTools(), ...viewTools(null), ...uiTools(null), ...userTools(null), ...localLongCallTools()].map((t) => [t.name, t.annotations]));

/** Pictures of the design `context` holds, drawn in software. */
const viewsOf = (context: ToolContext) =>
  viewTools(
    headlessViewEndpoint(() => snapshotOf(context)),
  );

/** A tab with the surface the app links: the package tools, views and the ui tool. */
async function appTab(url: string, token: string) {
  const ctx = toolContext(await cad());
  return tab(url, token, ctx, { tools: [...nuocadTools(), ...viewsOf(ctx), ...uiTools(null), ...userTools(null)] });
}

/** The front of auto mode as nuocad-mcp builds it, with the client an agent would be, over the bridge at `url`. Its
 *  runtime is its own (cad() shares one between tabs). `resources`: its headless server serves NuoCAD's resources too,
 *  as nuocad-mcp's does. */
async function front(url: string | null, opts: { resources?: boolean; onLook?: () => void } = {}) {
  const runtime = await loadCadRuntime();
  const context = toolContext(runtime);
  const views = viewsOf(context);
  const address: BridgeAddress | null = url ? { url, token: CREDENTIAL } : null;
  const { server, upstream } = await createAutoServer({
    name: "nuocad",
    version: "test",
    annotations,
    lookEveryMs: 0,
    headless: () => headlessUpstream({ name: "nuocad", version: "test", context, tools: [...nuocadTools(), ...views, ...uiTools(null), ...userTools(null), ...localLongCallTools()], ...(opts.resources ? { resources: nuocadResources() } : {}) }),
    tab: async () => (opts.onLook?.(), address && (await tabLinked(address)) ? tabUpstream(address) : null),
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

  // Value: protects=nuocad-mcp looks for the bridge's port and credential where the bridge's config puts its state
  // file, and falls back to the default when there is no config or one the bridge would refuse; fails_when=the config's
  // stateFile is ignored (auto mode never finds a bridge run with a custom stateFile), a null stateFile is turned into
  // the default, or a broken config throws; why_new=the stdio test only covers the default path with no config;
  // seam=none (the function takes the environment); no_claim=reading the port and credential themselves (bridgeAddress).
  it("finds the bridge's state file through its config, else the default", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "nuocad-auto-config-"));
    closers.push(() => fs.rmSync(home, { recursive: true, force: true }));
    const env = { XDG_CONFIG_HOME: home };
    const fallback = path.join(home, "nuocad", "bridge-tokens.json");
    expect(bridgeStateFile(env)).toBe(fallback);
    fs.mkdirSync(path.join(home, "nuocad"));
    const config = path.join(home, "nuocad", "bridge.json");
    const elsewhere = path.join(home, "elsewhere", "state.json");
    fs.writeFileSync(config, JSON.stringify({ stateFile: elsewhere }));
    expect(bridgeStateFile(env)).toBe(elsewhere);
    // Pairings kept in memory only: the bridge writes no port file, so there is nothing to find.
    fs.writeFileSync(config, JSON.stringify({ stateFile: null }));
    expect(bridgeStateFile(env)).toBeNull();
    // A config the bridge itself would refuse, or no JSON at all: the default.
    fs.writeFileSync(config, JSON.stringify({ stateFile: elsewhere, notAKey: 1 }));
    expect(bridgeStateFile(env)).toBe(fallback);
    fs.writeFileSync(config, "{ not json");
    expect(bridgeStateFile(env)).toBe(fallback);
  });

  it("asks the bridge whether a tab is linked, false when it does not answer", async () => {
    const { url, token } = await bridge();
    expect(await tabLinked({ url, token: CREDENTIAL })).toBe(false);
    await tab(url, token, toolContext(await cad())).reach("linked");
    expect(await tabLinked({ url, token: CREDENTIAL })).toBe(true);
    expect(await tabLinked({ url, token: "wrong-credential-0123456789abcdef" })).toBe(false);
    expect(await tabLinked({ url: "http://127.0.0.1:9", token: CREDENTIAL })).toBe(false);
  });

  // Value: protects=the bridge's client credential from another program that took the port of a bridge that crashed (its
  // port file stays behind); fails_when=/mcp/status, or any request with the credential, is sent before the port said
  // it is NuoCAD; why_new=Codex's review of the plugin's move to v0.10.0, whose server did that; seam=a stand-in program
  // on the port, answering as itself or not at all as JSON; no_claim=a program that calls itself nuocad-bridge.
  it("sends the credential to no other program that took the port", async () => {
    for (const answer of ["404 page not found", JSON.stringify({ ok: true, name: "another-program", linked: true })]) {
      const got: [string | undefined, string | undefined][] = [];
      const other = http.createServer((req, res) => (got.push([req.url, req.headers.authorization]), res.end(answer)));
      await new Promise<void>((r) => other.listen(0, "127.0.0.1", () => r()));
      closers.push(() => new Promise<void>((r) => (other.closeAllConnections(), other.close(() => r()))));
      expect(await tabLinked({ url: `http://127.0.0.1:${(other.address() as AddressInfo).port}`, token: CREDENTIAL })).toBe(false);
      expect(got).toEqual([["/v1/health", undefined]]);
    }
  });

  // Value: protects=a session that looks for a NuoCAD every two seconds holds no connection open to another program on
  // the port; fails_when=an answer that is refused before its end is neither read nor let go; why_new=Codex's review of
  // the check before the credential; seam=a stand-in program whose error page never ends; no_claim=how soon Node closes it.
  it("lets go of an answer that never ends", async () => {
    let closed = 0;
    const other = http.createServer((_req, res) => (res.on("close", () => closed++), res.writeHead(503), res.write("busy")));
    await new Promise<void>((r) => other.listen(0, "127.0.0.1", () => r()));
    closers.push(() => new Promise<void>((r) => (other.closeAllConnections(), other.close(() => r()))));
    expect(await tabLinked({ url: `http://127.0.0.1:${(other.address() as AddressInfo).port}`, token: CREDENTIAL })).toBe(false);
    await expect.poll(() => closed, { timeout: 5000 }).toBe(1);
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

  it("moves for the agent's calls alone: the live 3D view's polls neither move it nor take the note", async () => {
    const { url, token } = await bridge();
    const f = await front(url);
    const poll = () => f.client.callTool({ name: "design_scene", arguments: {} });
    expect(structured(await poll())["where"]).toBe("headless");
    await (await appTab(url, token)).reach("linked");
    expect(all(await poll())).not.toContain("Moved to");
    expect(f.upstream().kind).toBe("headless");
    expect(all(await f.client.callTool({ name: "get_state", arguments: {} }))).toContain("Moved to the NuoCAD tab");
    expect(all(await poll())).not.toContain("Moved to");
    expect(f.upstream().kind).toBe("tab");
  });

  it("stays on its own design after design work there, and says so once when a tab links", async () => {
    const { url, token } = await bridge();
    let looks = 0;
    const f = await front(url, { onLook: () => void looks++ });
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
    // Its looks for the tab leave no bridge session behind, and it stops looking once told it stays.
    const told = looks;
    for (let i = 0; i < 3; i++) await f.client.callTool({ name: "get_state", arguments: {} });
    expect(looks).toBe(told);
    const status = await (await fetch(`${url}/mcp/status`, { headers: { Authorization: `Bearer ${CREDENTIAL}` } })).json();
    expect(status).toMatchObject({ sessions: 0 });
  });

  // Value: protects=which HTTP answers of the bridge's address count as a lost bridge session (reconnect) and which
  // are answers to the request (passed on); fails_when=a foreign program or a restarted bridge on the old port (401,
  // 405, an HTML page) leaves nuocad-mcp stuck, or a body too large (413) tears a healthy session down; why_new=found by
  // the ship review's third pass; seam=the exported classifier; no_claim=the reconnect itself (tested above).
  it("counts a gone session, a credential refused or another program as lost; other answers, a 500 too, not", () => {
    for (const code of [undefined, -1, 401, 403, 404, 405]) expect(goneStatus(code)).toBe(true);
    // A 500 answers one request (the bridge failed on it); the session lives on.
    for (const code of [400, 409, 413, 415, 429, 500, 503]) expect(goneStatus(code)).toBe(false);
  });

  it("moves after reads, refused changes and cancel, which are no design work", async () => {
    const { url, token } = await bridge();
    const f = await front(url);
    const refused = await f.client.callTool(sketch("a stale revision", 7));
    expect(refused.isError).toBe(true);
    await f.client.callTool({ name: "read", arguments: { id: "doc.summary" } });
    // Calling no-op `cancel` while headless must not count as design work or pin the session.
    const cancelled = await f.client.callTool({ name: "cancel", arguments: {} });
    expect(cancelled.isError).toBeFalsy();
    const t = await appTab(url, token);
    await t.reach("linked");
    const moved = await f.client.callTool(sketch("in the tab"));
    expect(moved.isError).toBeFalsy();
    expect(all(moved)).not.toContain("stays on its own design");
    expect(f.upstream().kind).toBe("tab");
    expect(t.ctx.revision).toBe(1);
  });

  it("coalesces concurrent moves so a second probe never closes a live tab session mid-call", async () => {
    const { url, token, lines } = await bridge();
    const t = await appTab(url, token);
    await t.reach("linked");
    const runtime = await loadCadRuntime();
    const context = toolContext(runtime);
    let tabCalls = 0;
    const { server, upstream } = await createAutoServer({
      name: "nuocad",
      version: "test",
      annotations,
      lookEveryMs: 0,
      headless: () => headlessUpstream({ name: "nuocad", version: "test", context, tools: [...nuocadTools(), ...viewsOf(context), ...uiTools(null), ...userTools(null), ...localLongCallTools()] }),
      tab: async () => {
        // Start headless on the initial check, then take a brief moment to connect on the move.
        if (++tabCalls === 1) return null;
        await new Promise((r) => setTimeout(r, 40));
        return tabUpstream({ url, token: CREDENTIAL });
      },
    });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    const client = new Client({ name: "agent", version: "test" });
    await client.connect(b);
    closers.push(() => client.close());
    expect(upstream().kind).toBe("headless");
    const before = lines.filter((l) => l.includes("an MCP client connected")).length;
    const [r1, r2] = await Promise.all([
      client.callTool({ name: "get_state", arguments: {} }),
      client.callTool({ name: "get_state", arguments: {} }),
    ]);
    expect(r1.isError).toBeFalsy();
    expect(r2.isError).toBeFalsy();
    expect(upstream().kind).toBe("tab");
    expect(tabCalls).toBe(2);
    expect(lines.filter((l) => l.includes("an MCP client connected")).length - before).toBe(1);
  });

  // Value: protects=after the move the agent still hears what it subscribed to while headless (the front subscribes
  // again in the tab) and the relay's tools/list_changed reaches it through the new upstream; fails_when=the
  // re-subscribe loop is dropped (no resources/updated for the user's edits in the tab) or the new upstream is not wired
  // (its notifications go nowhere); why_new=the move test sees only the front's own list_changed, sent at the move;
  // seam=none; no_claim=unsubscribe, and notices of a session that stays headless.
  it("carries its subscriptions and the tab's notices across the move", async () => {
    const { url, token } = await bridge();
    const f = await front(url, { resources: true });
    const updated: string[] = [];
    f.client.setNotificationHandler(ResourceUpdatedNotificationSchema, async (n) => void updated.push(n.params.uri));
    await f.client.subscribeResource({ uri: "nuocad://design/state" });
    const rt = await cad();
    const ctx = toolContext(rt);
    const t = tab(url, token, ctx, { tools: [...nuocadTools(), ...viewsOf(ctx), ...uiTools(null), ...userTools(null)] });
    await t.reach("linked");
    await f.client.callTool({ name: "get_state", arguments: {} });
    expect(f.upstream().kind).toBe("tab");
    await expect.poll(() => f.listChanged.length).toBeGreaterThan(0);
    // The user changes the design in the tab, again until the notice arrives: the upstream's notification stream opens
    // a moment after the move, and a change before it is told to no one.
    const user = toolContext(rt);
    closers.push(() => user.dispose());
    let edits = 0;
    await expect
      .poll(async () => {
        if (!updated.includes("nuocad://design/state")) {
          const open = edits++ % 2 === 0;
          await user.execute(open ? "sketch.create" : "sketch.finish", open ? { plane: "XY" } : {}, user.meta("the user's edit"));
        }
        return updated;
      })
      .toContain("nuocad://design/state");
    // The tab goes: the relay tells its sessions the list changed, and the front passes that on.
    const before = f.listChanged.length;
    t.link.stop();
    await expect.poll(() => f.listChanged.length).toBeGreaterThan(before);
  });

  // Value: protects=auto mode in the tab recovers when the bridge drops its session (restart, eviction): the call that
  // finds it gone answers Unavailable, and the next one works in the tab again; fails_when=a lost tab upstream is kept
  // (every later call fails until the client restarts nuocad-mcp) or the front falls back to its own empty design;
  // why_new=no test lost the bridge session after the move; seam=none; no_claim=a bridge process restart (eviction
  // stands in: the same 404 for an unknown session).
  it("reconnects to the tab when the bridge drops its session, never to a design of its own", async () => {
    const { url, token } = await bridge({ maxMcpSessions: 1 });
    const t = await appTab(url, token);
    await t.reach("linked");
    const f = await front(url);
    expect(f.upstream().kind).toBe("tab");
    // Another agent's session pushes this one's out.
    const other = await agent(url);
    expect((await other.callTool({ name: "get_state", arguments: {} })).isError).toBeFalsy();
    const lost = await f.client.callTool({ name: "get_state", arguments: {} });
    expect(lost.isError).toBe(true);
    expect(structured(lost)["error"]).toMatchObject({
      code: "Unavailable",
      what: expect.stringContaining("connection to nuocad-bridge went"),
      recovery: expect.stringContaining("connected to the NuoCAD tab"),
      sideEffects: "unknown",
      context: { tool: "get_state" },
    });
    expect(all(lost)).toContain("connected to the NuoCAD tab");
    expect(f.upstream().kind).toBe("tab");
    expect((await f.client.callTool(sketch("after the reconnect"))).isError).toBeFalsy();
    expect(t.ctx.revision).toBe(1);
    expect((await f.client.listTools()).tools.length).toBeGreaterThan(0);
  });

  // Value: protects=calls that lose the bridge session together share one reconnect: one new bridge session, none of
  // them failed by a second swap closing the first new upstream; fails_when=each lost request opens its own session
  // (an extra one per parallel call, each pushing other agents' sessions toward eviction); why_new=found by the ship
  // review's second pass; seam=the bridge's log line per MCP session; no_claim=a bridge restart with calls in flight.
  it("opens one new bridge session for calls that lost the old one together", async () => {
    const { url, token, lines } = await bridge({ maxMcpSessions: 1 });
    const t = await appTab(url, token);
    await t.reach("linked");
    const f = await front(url);
    await (await agent(url)).callTool({ name: "get_state", arguments: {} });
    const opened = () => lines.filter((l) => l.includes("an MCP client connected")).length;
    const before = opened();
    const both = await Promise.all([f.client.callTool({ name: "get_state", arguments: {} }), f.client.callTool({ name: "get_state", arguments: {} })]);
    for (const r of both) if (r.isError) expect(all(r)).toContain("connected to the NuoCAD tab");
    expect(opened() - before).toBe(1);
    expect((await f.client.callTool(sketch("after the reconnect"))).isError).toBeFalsy();
    expect(t.ctx.revision).toBe(1);
  });

  // Value: protects=while the bridge has no tab linked, a front that lost its bridge session keeps answering the tool
  // list it had and tells the agent when to call again, never moving to a design of its own; fails_when=tools/list
  // throws (a client drops the server) or the reconnect falls back headless; why_new=the reconnect test only covered a
  // tab still linked; seam=none; no_claim=the bridge process stopping, which eviction stands in for.
  it("keeps its tool list and says when to call again while the bridge has no tab to reconnect to", async () => {
    const { url, token } = await bridge({ maxMcpSessions: 1 });
    const t = await appTab(url, token);
    await t.reach("linked");
    const f = await front(url);
    const listed = (await f.client.listTools()).tools.map((x) => x.name);
    await t.link.stop();
    await (await agent(url)).callTool({ name: "get_state", arguments: {} });
    expect((await f.client.listTools()).tools.map((x) => x.name)).toEqual(listed);
    const r = await f.client.callTool({ name: "get_state", arguments: {} });
    expect(r.isError).toBe(true);
    expect(all(r)).toContain("Call again once nuocad-bridge runs with the NuoCAD tab linked");
    expect(f.upstream().kind).toBe("tab");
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
    // View resources (nuocad://selection) are listed and readable headless too, matching the tab's surface.
    expect((await client.listResources()).resources.map((r) => r.uri)).toContain("nuocad://selection");
    expect(JSON.parse(((await client.readResource({ uri: "nuocad://selection" })).contents[0] as { text: string }).text)).toMatchObject({ count: 0, items: [] });
    expect(structured(await client.callTool({ name: "get_state", arguments: {} }))["revision"]).toBe(0);
    const t = await appTab(url, token);
    await t.reach("linked");
    // It looks again at most every 2 s.
    await new Promise((r) => setTimeout(r, 2100));
    const moved = await client.callTool(sketch("from nuocad-mcp"));
    expect(all(moved)).toContain("Moved to the NuoCAD tab");
    expect(t.ctx.revision).toBe(1);
    // The client goes (stdin ends): nuocad-mcp ends its bridge session and exits, and holds no place among the
    // bridge's sessions (killed instead, it would never send the DELETE).
    const sessions = async () => ((await (await fetch(`${url}/mcp/status`, { headers: { Authorization: `Bearer ${CREDENTIAL}` } })).json()) as { sessions: number }).sessions;
    expect(await sessions()).toBe(1);
    await client.close();
    await expect.poll(sessions, { timeout: 10_000 }).toBe(0);
  }, 30_000);
});
