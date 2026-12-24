// The bridge's own headless runtime (docs/plans/2026-12-18-agent-views.md, step V10, the owner's decision 7;
// src/bridge/headless.ts and the relay's sessions): an agent's call while no tab is linked works on that runtime's
// design instead of answering Unavailable; when a tab links, a session that changed nothing there moves to the tab, and
// one that did stays headless and its reply says so. End to end as bridge-mcp.test.ts.

import http from "node:http";
import type { AddressInfo } from "node:net";
import { ErrorCode } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, describe, expect, it } from "vitest";
import { defaultSettings } from "../src/bridge/config.js";
import { createRelay } from "../src/bridge/relay.js";
import { toolContext } from "../src/mcp/context.js";
import { HEADLESS_HEADER } from "../src/compute/bridgeProtocol.js";
import { agent, bridge, cad, cleanUp, closers, CREDENTIAL, structured, tab, text } from "./bridge-support.js";

afterEach(cleanUp);

/** Until the bridge at `url` has seen its tab go (a call sent sooner meets the tab's link closing, Unavailable all the same). */
const unlinked = (url: string) => expect.poll(async () => ((await (await fetch(`${url}/mcp/status`, { headers: { Authorization: `Bearer ${CREDENTIAL}` } })).json()) as { linked: boolean }).linked).toBe(false);

const sketch = (intent: string, expected_revision = 0) => ({ name: "execute", arguments: { id: "sketch.create", params: { plane: "XY" }, intent, expected_revision } });

describe("a session before any tab links", () => {
  it("works headless, and moves to the tab when one links while it changed nothing", async () => {
    const { url, token } = await bridge();
    const c = await agent(url);
    const first = await c.callTool({ name: "get_state", arguments: {} });
    expect(first.isError).toBeFalsy();
    expect(structured(first)["revision"]).toBe(0);
    expect((first.content as { text?: string }[]).map((x) => x.text).join("\n")).toContain("No NuoCAD tab is linked: this session works on the bridge's own design");
    // A picture, drawn in software.
    const shot = await c.callTool({ name: "screenshot", arguments: { width: 64, height: 40 } });
    expect(shot.isError).toBeFalsy();

    const t = tab(url, token, toolContext(await cad()));
    await t.reach("linked");
    const moved = await c.callTool(sketch("in the tab"));
    expect(moved.isError).toBeFalsy();
    expect(t.calls).toContainEqual({ tool: "execute", intent: "in the tab" });
    expect(t.ctx.revision).toBe(1);
    // Its first answer from the tab says it moved; said once.
    expect((moved.content as { text?: string }[]).map((x) => x.text).join("\n")).toContain("This session moved to the NuoCAD tab");
    expect(text(await c.callTool({ name: "get_state", arguments: {} }))).not.toContain("moved to");
  });

  it("tells the agent, not the live 3D view's polls, where it works and that it moved", async () => {
    const { url, token } = await bridge();
    const c = await agent(url);
    const words = (r: unknown) => (r as { content: { text?: string }[] }).content.map((x) => x.text).join("\n");
    const poll = () => c.callTool({ name: "design_scene", arguments: {} });
    expect(words(await poll())).not.toContain("No NuoCAD tab is linked");
    expect(words(await c.callTool({ name: "get_state", arguments: {} }))).toContain("No NuoCAD tab is linked");

    await tab(url, token, toolContext(await cad())).reach("linked");
    expect(words(await poll())).not.toContain("This session moved");
    expect(words(await c.callTool({ name: "get_state", arguments: {} }))).toContain("This session moved to the NuoCAD tab");
  });

  it("says in the live 3D view that the bridge's own design is kept in no file, once it holds a change", async () => {
    const { url } = await bridge();
    const c = await agent(url);
    const scene = async () => structured(await c.callTool({ name: "design_scene", arguments: {} }));
    expect(await scene()).toMatchObject({ where: "headless", unsaved: false });
    expect((await c.callTool(sketch("headless work"))).isError).toBeFalsy();
    expect(await scene()).toMatchObject({ where: "headless", revision: 1, unsaved: true });
  });

  it("stays headless once it changed the design there, and says so when a tab links", async () => {
    const { url, token } = await bridge();
    const c = await agent(url);
    const first = await c.callTool(sketch("headless work"));
    expect(first.isError).toBeFalsy();
    // A first call that changed the design hears where it works, and that it stays there.
    const said = (first.content as { text?: string }[]).map((x) => x.text).join("\n");
    expect(said).toContain("No NuoCAD tab is linked: this session works on the bridge's own design");
    expect(said).toContain("so it stays there");
    const t = tab(url, token, toolContext(await cad()));
    await t.reach("linked");
    const after = await c.callTool({ name: "get_state", arguments: {} });
    expect(structured(after)["revision"]).toBe(1); // the headless design's
    expect((after.content as { text?: string }[]).map((x) => x.text).join("\n")).toContain("this session stays on the bridge's own design");
    expect(t.ctx.revision).toBe(0);
    expect(t.calls).toEqual([]);
    // Said once.
    expect(text(await c.callTool({ name: "get_state", arguments: {} }))).not.toContain("stays on");
    // A new session goes to the tab.
    const fresh = await agent(url);
    expect((await fresh.callTool(sketch("a new session"))).isError).toBeFalsy();
    expect(t.ctx.revision).toBe(1);
  });

  // Value: protects=a session that reached the tab never falls back to the bridge's own design when the tab goes (a
  // reload): it answers Unavailable as before V10; fails_when=the relay sends any session headless while no tab is
  // linked (the agent reads an empty design, and a change there pins it away from the user's); why_new=found by the ship
  // review and its QA probe; seam=none; no_claim=none beyond protects
  it("answers Unavailable, not the bridge's design, for a session that reached the tab once the tab goes", async () => {
    const { url, token } = await bridge();
    const c = await agent(url);
    const t = tab(url, token, toolContext(await cad()));
    await t.reach("linked");
    expect((await c.callTool(sketch("in the tab"))).isError).toBeFalsy();
    await t.link.stop();
    await unlinked(url);
    const after = await c.callTool({ name: "get_state", arguments: {} });
    expect(after.isError).toBe(true);
    expect(text(after)).toContain("Unavailable");
    expect(text(after)).not.toContain("bridge's own design");
  });

  // Value: protects=a session whose only contact with the tab was a read is the tab's all the same: when the tab goes it
  // answers Unavailable, not the bridge's empty design; fails_when=only a tools/call marks a session as having reached
  // the tab; why_new=found by the ship review's second pass (reads were forwarded but never counted); seam=none;
  // no_claim=none beyond protects
  it("answers Unavailable for a session that only read from the tab once the tab goes", async () => {
    const { url, token } = await bridge();
    const c = await agent(url);
    const t = tab(url, token, toolContext(await cad()));
    await t.reach("linked");
    await c.readResource({ uri: "nuocad://design/state" });
    await t.link.stop();
    await unlinked(url);
    const after = await c.callTool({ name: "get_state", arguments: {} });
    expect(after.isError).toBe(true);
    expect(text(after)).toContain("Unavailable");
  });

  // Value: protects=a read on the headless design that answers after its session reached the tab leaves the session
  // with the tab; fails_when=the end of a headless call sets the session headless again (a later tab drop then sends it
  // to the bridge's design, unannounced); why_new=found by the ship review's second pass (agents call in parallel);
  // seam=the bridge's headlessRuntime option, a runtime whose get_state waits; no_claim=a change, which holds every call
  // of its session on the headless runtime while it runs.
  it("keeps a session that reached the tab there when a read it started headless answers late", async () => {
    let entered!: () => void, release!: () => void;
    const inRead = new Promise<void>((r) => (entered = r));
    const held = new Promise<void>((r) => (release = r));
    const { url, token } = await bridge({
      headlessRuntime: async () => {
        const s = await (await import("../src/bridge/headless.js")).headlessSurface();
        const slow = (t: (typeof s.tools)[number]) => ({ ...t, handler: async (a: Record<string, unknown>, ctx: typeof s.context) => (entered(), await held, t.handler(a, ctx)) });
        return { ...s, tools: s.tools.map((t) => (t.name === "get_state" ? slow(t) : t)) };
      },
    });
    const c = await agent(url);
    const late = c.callTool({ name: "get_state", arguments: {} });
    await inRead;
    const t = tab(url, token, toolContext(await cad()));
    await t.reach("linked");
    expect((await c.callTool(sketch("in the tab"))).isError).toBeFalsy();
    release();
    const lateText = (await late).content as { text?: string }[];
    expect(lateText.map((x) => x.text).join("\n")).not.toContain("No NuoCAD tab is linked");
    expect(lateText.map((x) => x.text).join("\n")).toContain("the session moved to the NuoCAD tab while it ran");
    await t.link.stop();
    await unlinked(url);
    const after = await c.callTool({ name: "execute", arguments: { id: "sketch.create", params: { plane: "XY" }, intent: "after the tab went", expected_revision: 1 } });
    expect(after.isError).toBe(true);
    expect(text(after)).toContain("Unavailable");
  });

  // Value: protects=a change waiting for the bridge's runtime to load (its first use, seconds) holds its session's other
  // calls on the bridge's design, so the session never reaches the tab while the change may land there; fails_when=the
  // change is counted only once the runtime is up (a parallel call goes to a tab that linked meanwhile, and the change
  // lands unseen); why_new=found by the ship review's fourth pass; seam=the bridge's headlessRuntime option, a runtime
  // that starts when the test says; no_claim=none beyond protects.
  it("holds a session on its own design while a change waits for the runtime to start", async () => {
    let start!: () => void, asked!: () => void;
    const started = new Promise<void>((r) => (start = r));
    const waiting = new Promise<void>((r) => (asked = r));
    const { url, token } = await bridge({ headlessRuntime: async () => (asked(), await started, (await import("../src/bridge/headless.js")).headlessSurface()) });
    const c = await agent(url);
    const change = c.callTool(sketch("while the runtime starts"));
    await waiting; // the change is in, waiting for the runtime
    const t = tab(url, token, toolContext(await cad()));
    await t.reach("linked");
    const read = c.callTool({ name: "get_state", arguments: {} });
    // Let the read reach the relay while the change still waits (nothing shows a read waiting for the runtime; a
    // loopback request is in well within this, and a slow one only lets the test pass, never fail).
    await new Promise((r) => setTimeout(r, 200));
    start();
    expect((await change).isError).toBeFalsy();
    expect((await read).isError).toBeFalsy(); // from the bridge's design, before or after the change
    expect(t.calls).toEqual([]);
    expect(text(await c.callTool({ name: "get_state", arguments: {} }))).not.toContain("Unavailable");
    expect(t.calls).toEqual([]);
  });

  // Value: protects=a first read that ran headless while a tab linked says the tab is there now and that the next call
  // goes there (not "No NuoCAD tab is linked"); fails_when=the note is chosen by where the call went, not by whether a
  // tab is linked as the reply goes out; why_new=found by the ship review's fourth pass; seam=the bridge's
  // headlessRuntime option, a runtime whose get_state waits; no_claim=none beyond protects.
  it("tells a first read that ran while a tab linked that its next call goes to the tab", async () => {
    let entered!: () => void, release!: () => void;
    const inRead = new Promise<void>((r) => (entered = r));
    const held = new Promise<void>((r) => (release = r));
    const { url, token } = await bridge({
      headlessRuntime: async () => {
        const s = await (await import("../src/bridge/headless.js")).headlessSurface();
        const slow = (t: (typeof s.tools)[number]) => ({ ...t, handler: async (a: Record<string, unknown>, ctx: typeof s.context) => (entered(), await held, t.handler(a, ctx)) });
        return { ...s, tools: s.tools.map((t) => (t.name === "get_state" ? slow(t) : t)) };
      },
    });
    const c = await agent(url);
    const first = c.callTool({ name: "get_state", arguments: {} });
    await inRead;
    const t = tab(url, token, toolContext(await cad()));
    await t.reach("linked");
    release();
    const said = ((await first).content as { text?: string }[]).map((x) => x.text).join("\n");
    expect(said).not.toContain("No NuoCAD tab is linked");
    expect(said).toContain("this session's next call goes there");
    expect((await c.callTool(sketch("in the tab"))).isError).toBeFalsy();
    expect(t.ctx.revision).toBe(1);
  });

  // Value: protects=a change refused with side effects unknown (a handler that threw) counts as design work: the
  // session stays with the design it may have changed; fails_when=only a success pins (the session moves to the tab and
  // leaves a partial change behind, unannounced); why_new=found by the ship review's fourth pass; seam=the bridge's
  // headlessRuntime option, a runtime whose execute throws; no_claim=refusals that say sideEffects none, which do not pin
  // (tested above).
  it("stays on its own design after a change refused with side effects unknown", async () => {
    const { url, token } = await bridge({
      headlessRuntime: async () => {
        const s = await (await import("../src/bridge/headless.js")).headlessSurface();
        const throws = (t: (typeof s.tools)[number]) => ({ ...t, handler: async () => Promise.reject(new Error("half done")) });
        return { ...s, tools: s.tools.map((t) => (t.name === "execute" ? throws(t) : t)) };
      },
    });
    const c = await agent(url);
    const r = await c.callTool(sketch("half done"));
    expect(structured(r)["error"]).toMatchObject({ sideEffects: "unknown" });
    const t = tab(url, token, toolContext(await cad()));
    await t.reach("linked");
    expect(text(await c.callTool({ name: "get_state", arguments: {} }))).not.toContain("Unavailable");
    expect(t.calls).toEqual([]);
  });

  // Value: protects=a client that sends X-NuoCAD-Headless: no (nuocad-mcp, with a design of its own) never works on the
  // bridge's design; fails_when=the relay ignores the header and starts such a session "new"; why_new=nuocad-mcp's
  // sessions made after a reconnect were not bound to the tab; seam=none; no_claim=the header on a request after the
  // initialize, which the relay reads only once.
  it("keeps a session that asks for no headless runtime off it: Unavailable while no tab is linked", async () => {
    const { url } = await bridge();
    const c = await agent(url, CREDENTIAL, { [HEADLESS_HEADER]: "no" });
    const r = await c.callTool({ name: "get_state", arguments: {} });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("Unavailable");
    expect(text(r)).not.toContain("bridge's own design");
  });

  // Value: protects=a refused change (nothing landed) leaves a headless session free to move, and the no-tab note is said
  // once; fails_when=the relay pins on any design-changing tool name, ignoring isError, or repeats the note on every reply;
  // why_new=only nuocad-mcp's front tested a refused change (mcp-auto.test.ts); seam=none; no_claim=none beyond protects
  it("moves to the tab after a refused change, which is no design work, and says it works headless once", async () => {
    const { url, token } = await bridge();
    const c = await agent(url);
    const refused = await c.callTool(sketch("a stale revision", 7));
    expect(refused.isError).toBe(true);
    expect(text(await c.callTool({ name: "get_state", arguments: {} }))).not.toContain("No NuoCAD tab is linked");
    const t = tab(url, token, toolContext(await cad()));
    await t.reach("linked");
    expect((await c.callTool(sketch("in the tab"))).isError).toBeFalsy();
    expect(t.calls).toContainEqual({ tool: "execute", intent: "in the tab" });
    expect(t.ctx.revision).toBe(1);
  });

  // Value: protects=a web page (even the app's own allowed origin) cannot probe /mcp/status with the client
  // credential; fails_when=the route's Origin check is dropped or moved after the allowed-origins pass; why_new=the test
  // only checked a wrong credential, and an allowed origin passes the bridge's general Origin check; seam=none;
  // no_claim=the 501 answer when the MCP SDK is missing.
  it("answers whether a tab is linked at /mcp/status, behind the client credential", async () => {
    const { url, token } = await bridge();
    const { CREDENTIAL } = await import("./bridge-support.js");
    const status = async (auth: string) => fetch(`${url}/mcp/status`, { headers: { Authorization: `Bearer ${auth}` } });
    expect((await status("wrong")).status).toBe(401);
    // A page of an allowed origin, with the credential, is refused all the same: the route is for local agents.
    const fromPage = await fetch(`${url}/mcp/status`, { headers: { Authorization: `Bearer ${CREDENTIAL}`, Origin: defaultSettings().allowedOrigins[0]! } });
    expect(fromPage.status).toBe(403);
    expect(await fromPage.text()).toContain("for local agents");
    expect(await (await status(CREDENTIAL)).json()).toMatchObject({ name: "nuocad-bridge", linked: false });
    await tab(url, token, toolContext(await cad())).reach("linked");
    expect(await (await status(CREDENTIAL)).json()).toMatchObject({ linked: true });
  });

  // Value: protects=a headless session's resources/read answers from the bridge's own design (before and, once pinned,
  // after a tab links) and an unknown resource keeps its InvalidParams code; fails_when=the read handler stops routing
  // headless sessions (reads forwarded to a missing or wrong tab), or asMcpError loses the McpRequestError branch and
  // turns the refusal into InternalError; why_new=the headless tests only make tool calls; seam=none;
  // no_claim=resources/list, which still answers the package's list.
  it("reads resources from its own design, also once pinned there, and refuses an unknown one InvalidParams", async () => {
    const { url, token } = await bridge();
    const c = await agent(url);
    const revision = async () => {
      const content = (await c.readResource({ uri: "nuocad://design/state" })).contents[0] as { text: string };
      return (JSON.parse(content.text) as { revision: number }).revision;
    };
    expect(await revision()).toBe(0);
    // The view resources too: the selection of a design no tab shows is empty, not "no resource".
    expect(JSON.parse(((await c.readResource({ uri: "nuocad://selection" })).contents[0] as { text: string }).text)).toBeDefined();
    expect((await c.callTool(sketch("headless work"))).isError).toBeFalsy();
    expect(await revision()).toBe(1);
    await expect(c.readResource({ uri: "nuocad://no-such-resource" })).rejects.toMatchObject({ code: ErrorCode.InvalidParams });
    // Pinned by its change: a tab that links now (revision 0) is not where its reads go.
    const t = tab(url, token, toolContext(await cad()));
    await t.reach("linked");
    expect(await revision()).toBe(1);
    expect(t.calls).toEqual([]);
  });

  // Value: protects=a headless runtime that fails to start answers Unavailable naming why (nothing ran), and the next
  // call starts it again instead of keeping the failure; fails_when=the rejected start is cached (every later call
  // fails), or the failure escapes as an MCP InternalError instead of the Unavailable refusal; why_new=the bridge
  // harness always loads the real runtime, which starts; seam=none (createRelay's own `headless` option, on a plain
  // HTTP server); no_claim=the bridge's routing and credentials in front of the relay.
  it("answers Unavailable when its own runtime does not start, and tries again on the next call", async () => {
    let starts = 0;
    const relay = createRelay({
      version: "test",
      log: () => undefined,
      maxAnswerBytes: 1 << 20,
      toolsFile: null,
      headless: async () => {
        if (++starts === 1) throw new Error("no wasm here");
        return (await import("../src/bridge/headless.js")).headlessSurface();
      },
    });
    const server = http.createServer((req, res) => void relay.mcp(req, res));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    closers.push(async () => {
      await relay.close();
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    });
    const c = await agent(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    const failed = await c.callTool({ name: "get_state", arguments: {} });
    expect(failed.isError).toBe(true);
    expect(structured(failed)["error"]).toMatchObject({ code: "Unavailable", sideEffects: "none" });
    expect(text(failed)).toContain("the bridge's own CAD runtime did not start either (no wasm here)");
    const again = await c.callTool({ name: "get_state", arguments: {} });
    expect(again.isError).toBeFalsy();
    expect(structured(again)["revision"]).toBe(0);
    expect(starts).toBe(2);
  });

  it("disposes the headless runtime's ToolContext when the relay closes", async () => {
    let disposed = 0;
    const relay = createRelay({
      version: "test",
      log: () => undefined,
      maxAnswerBytes: 1 << 20,
      toolsFile: null,
      headless: async () => {
        const s = await (await import("../src/bridge/headless.js")).headlessSurface();
        const orig = s.context.dispose.bind(s.context);
        return { ...s, context: { ...s.context, dispose: () => ((disposed++), orig()) } };
      },
    });
    const server = http.createServer((req, res) => void relay.mcp(req, res));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    try {
      const c = await agent(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
      expect((await c.callTool({ name: "get_state", arguments: {} })).isError).toBeFalsy();
      expect(disposed).toBe(0);
      await relay.close();
      expect(disposed).toBe(1);
    } finally {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    }
  });
});
