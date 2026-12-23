// The MCP debug window's bridge end (docs/plans/2026-12-18-agent-views.md, step V1): the tap (src/bridge/tap.ts), the
// /debug routes and their access (src/bridge/debug.ts), and what they show of a real relay with a linked tab: each call
// as the agent got it with the revision around it, what an agent sees now, and the JSON transcript.

import { afterEach, describe, expect, it } from "vitest";
import { createDebug, DEBUG_CSP, transcript } from "../src/bridge/debug.js";
import { RELAY_INSTRUCTIONS } from "../src/bridge/relay.js";
import { LONG_CALL_INSTRUCTIONS } from "../src/mcp/longCalls.js";
import { debugPageScript } from "../src/bridge/debugPage.js";
import { Tap, type TapSummary } from "../src/bridge/tap.js";
import { sseEvents } from "../src/compute/net.js";
import { toolContext, type ToolContext } from "../src/mcp/context.js";
import { nuocadTools } from "../src/mcp/tools.js";
import { SCENE_TOOL, viewTools } from "../src/mcp/view.js";
import { headlessViewEndpoint } from "../src/view/headless.js";
import { agent, bridge, cad, cleanUp, closers, tab } from "./bridge-support.js";

afterEach(cleanUp);

const PNG = Buffer.from("89504e470d0a1a0a", "hex").toString("base64");

/** Trades a debug link's code for a debug token. */
async function debugToken(link: string): Promise<string> {
  const u = new URL(link);
  const code = /code=([\w-]+)/.exec(u.hash)![1]!;
  const r = await fetch(`${u.origin}/debug/session`, { method: "POST", body: JSON.stringify({ code }) });
  expect(r.status).toBe(200);
  return ((await r.json()) as { token: string }).token;
}

/** The debug event stream, read as it comes: `next(event)` answers the next event of that name. */
async function debugEvents(url: string, token: string) {
  const ctl = new AbortController();
  closers.push(() => ctl.abort());
  const r = await fetch(`${url}/debug/events`, { headers: { Authorization: `Bearer ${token}` }, signal: ctl.signal });
  expect(r.status).toBe(200);
  const seen: { event: string; data: unknown }[] = [];
  const waiters: (() => void)[] = [];
  void (async () => {
    try {
      for await (const e of sseEvents(r.body!)) {
        seen.push({ event: e.event, data: JSON.parse(e.data) });
        for (const w of waiters.splice(0)) w();
      }
    } catch {
      // aborted at the end of the test
    }
  })();
  let read = 0;
  return {
    async next<T>(event: string, test: (d: T) => boolean = () => true): Promise<T> {
      for (;;) {
        while (read < seen.length) {
          const e = seen[read++]!;
          if (e.event === event && test(e.data as T)) return e.data as T;
        }
        await new Promise<void>((resolve) => waiters.push(resolve));
      }
    },
  };
}

const get = (url: string, token: string) => fetch(url, { headers: { Authorization: `Bearer ${token}` } });

/** The CAD tools with the view tools over the design of `ctx`, as a tab serves them. */
const withViewTools = (ctx: ToolContext) => [
  ...nuocadTools(),
  ...viewTools(
    headlessViewEndpoint(async () => {
      const r = await ctx.request({ kind: "snapshot" });
      if (r.kind !== "snapshot") throw new Error(r.kind);
      return r.snapshot;
    }),
  ),
];

describe("the tap", () => {
  it("keeps the last calls, each with its command, intent, revision and refusal", () => {
    const tap = new Tap({ maxCalls: 2 });
    const a = tap.begin("s1", "tools/call", "execute", { id: "sketch.create", params: {}, intent: "a sketch" });
    tap.end(a, { result: { content: [{ type: "text", text: "ok" }], structuredContent: { revision: 1 } }, revision: { before: 0, after: 1 } });
    const b = tap.begin("s1", "tools/call", "batch", { steps: [{ id: "sketch.line", params: {} }], intent: "two lines" });
    tap.end(b, { result: { content: [{ type: "text", text: "refused" }], structuredContent: { error: { code: "Conflict" } }, isError: true } });
    expect(tap.summary(a)).toMatchObject({ command: "sketch.create", intent: "a sketch", status: "done", refused: null, revision: { before: 0, after: 1 } });
    expect(tap.summary(b)).toMatchObject({ command: "sketch.line", intent: "two lines", refused: "Conflict" });
    const c = tap.begin("s1", "resources/read", "nuocad://design/log", { uri: "nuocad://design/log" });
    tap.end(c, { error: { code: -32602, message: "no resource" } });
    expect(tap.list().map((x) => x.seq)).toEqual([2, 3]);
    expect(tap.summary(c)).toMatchObject({ status: "failed", refused: "error", command: null });
  });

  it("keeps pictures beside their reply, and lets the oldest go past the cap", () => {
    const tap = new Tap({ maxPictureBytes: 10 });
    const picture = (n: number) => ({ content: [{ type: "text", text: `picture ${n}` }, { type: "image", mimeType: "image/png", data: PNG }] });
    const a = tap.begin(null, "tools/call", "screenshot", {});
    tap.end(a, { result: picture(1) });
    expect(a.result).toEqual({ content: [{ type: "text", text: "picture 1" }, { type: "image", mimeType: "image/png", picture: 0 }] });
    expect(a.pictures[0]).toMatchObject({ mimeType: "image/png", bytes: 8, data: PNG });
    const b = tap.begin(null, "tools/call", "screenshot", {});
    tap.end(b, { result: picture(2) });
    expect(a.pictures[0]!.data).toBeNull();
    expect(b.pictures[0]!.data).toBe(PNG);
    expect(tap.stats().pictureBytes).toBe(8);
    const t = transcript(tap, "test", null, 0) as { calls: { result: { content: unknown[] } }[] };
    expect(t.calls[0]!.result.content[1]).toMatchObject({ type: "image", dropped: expect.any(String) });
    expect(t.calls[1]!.result.content[1]).toEqual({ type: "image", mimeType: "image/png", data: PNG });
  });

  // Value: protects=the tap's picture count stays true when a call leaves the list while it runs (its pictures dropped,
  // not counted), a closed session is forgotten once its calls are gone, a call ends once, and a broken listener stops no
  // other; fails_when=end() counts an evicted call's pictures (pictureBytes never falls, later pictures drop early),
  // begin() keeps dead sessions, or a listener's throw escapes; why_new=the tap tests cover eviction of finished calls
  // only; seam=none; no_claim=the debug window's rendering of these (bridge-debug-page.test.ts).
  it("keeps no pictures of a call that left the list while it ran, and forgets a closed session once its calls are gone", () => {
    const tap = new Tap({ maxCalls: 1 });
    const seen: string[] = [];
    tap.subscribe(() => {
      throw new Error("a reader that broke");
    });
    tap.subscribe((e) => seen.push(e.kind));
    tap.sessionOpened("s1", { name: "agent", version: "1" });
    const a = tap.begin("s1", "tools/call", "screenshot", {});
    tap.sessionClosed("s1");
    // Its call is still listed, so the closed session is too.
    expect(tap.sessionList().map((s) => s.id)).toEqual(["s1"]);
    tap.begin("s2", "tools/call", "get_state", {});
    expect(tap.sessionList()).toEqual([]);
    tap.end(a, { result: { content: [{ type: "image", mimeType: "image/png", data: PNG }] } });
    expect(a.pictures[0]).toMatchObject({ bytes: 8, data: null });
    expect(tap.stats()).toEqual({ calls: 1, pictureBytes: 0 });
    // A call ends once: a late error does not turn a done call into a failed one.
    tap.end(a, { error: { code: -32001, message: "late" } });
    expect(a.status).toBe("done");
    expect(seen).toEqual(["session", "call", "session", "call", "call"]);
  });
});

describe("the debug window's access", () => {
  it("serves the page under a policy that runs only its own script", async () => {
    const { url } = await bridge();
    const page = await fetch(`${url}/debug`);
    expect(page.status).toBe(200);
    expect(page.headers.get("content-security-policy")).toBe(DEBUG_CSP);
    expect(DEBUG_CSP).toContain("script-src 'self'");
    expect(await page.text()).toContain('<script type="module" src="/debug/page.js">');
    const script = await fetch(`${url}/debug/page.js`);
    expect(script.headers.get("content-type")).toMatch(/^text\/javascript/);
    // The served script is the page function's own source, called: it parses on its own.
    expect(() => new Function(debugPageScript())).not.toThrow();
  });

  it("trades a printed link's code once, then prints a fresh link", async () => {
    const { url, bridge: b, lines } = await bridge();
    const link = b.debugLink();
    expect(link).toMatch(new RegExp(`^${url}/debug#code=[\\w-]{20,}$`));
    const token = await debugToken(link);
    expect(lines.some((l) => /MCP debug window \(opens once\): http:\/\/127\.0\.0\.1:\d+\/debug#code=/.test(l))).toBe(true);
    const again = await fetch(`${url}/debug/session`, { method: "POST", body: JSON.stringify({ code: /code=(.+)$/.exec(link)![1] }) });
    expect(again.status).toBe(401);
    expect(((await again.json()) as { error: { message: string } }).error.message).toMatch(/used already or expired/);
    expect((await get(`${url}/debug/agent-view`, token)).status).toBe(200);
  });

  it("gives a paired app a link, and nobody else", async () => {
    const { url, token } = await bridge();
    expect((await fetch(`${url}/v1/debug/link`, { method: "POST" })).status).toBe(401);
    const r = await fetch(`${url}/v1/debug/link`, { method: "POST", headers: { Authorization: `Bearer ${token}` } });
    const link = ((await r.json()) as { url: string }).url;
    expect(link).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/debug#code=/);
    await debugToken(link);
  });

  it("refuses the routes without a debug token (the app's own token too) and from another origin", async () => {
    const { url, token, bridge: b } = await bridge();
    expect((await fetch(`${url}/debug/events`)).status).toBe(401);
    expect((await get(`${url}/debug/agent-view`, token)).status).toBe(401);
    const code = /code=(.+)$/.exec(b.debugLink())![1]!;
    const foreign = await fetch(`${url}/debug/session`, { method: "POST", headers: { Origin: "http://localhost:5173" }, body: JSON.stringify({ code }) });
    expect(foreign.status).toBe(403);
    const own = await fetch(`${url}/debug/session`, { method: "POST", headers: { Origin: url }, body: JSON.stringify({ code }) });
    expect(own.status).toBe(200);
  });

  it("lets an app's code go after a minute", async () => {
    let now = 1_000_000;
    const d = createDebug({ version: "test", tap: new Tap(), relay: () => null, relayProblem: () => null, log: () => undefined, now: () => now });
    const code = /code=(.+)$/.exec(d.link("http://127.0.0.1:1", true))![1]!;
    now += 61_000;
    const res = { status: 0, writeHead(s: number) { this.status = s; }, end() {} };
    const req = Object.assign(new (await import("node:stream")).PassThrough(), { method: "POST" });
    const done = d.handle(req as never, res as never, new URL("http://127.0.0.1:1/debug/session"), null);
    req.end(JSON.stringify({ code }));
    await done;
    expect(res.status).toBe(401);
  });
});

describe("the debug window over a linked tab", () => {
  it("shows each call as the agent got it, with the revision around it, as it happens", async () => {
    const { url, token, bridge: b } = await bridge();
    const dt = await debugToken(b.debugLink());
    const events = await debugEvents(url, dt);
    const hello = await events.next<{ relay: { available: boolean; linked: boolean }; calls: unknown[] }>("hello");
    expect(hello).toMatchObject({ relay: { available: true, linked: false }, calls: [] });
    const ctx = toolContext(await cad());
    await tab(url, token, ctx, { tools: withViewTools(ctx) }).reach("linked");
    await events.next<{ linked: boolean }>("status", (s) => s.linked);
    const c = await agent(url);
    await events.next<{ client: { name: string } | null }>("session", (s) => s.client?.name === "agent-test");
    await c.callTool({ name: "execute", arguments: { id: "sketch.create", params: { plane: "XY" }, intent: "a sketch on XY", expected_revision: 0 } });
    const running = await events.next<TapSummary>("call", (s) => s.status === "running");
    expect(running).toMatchObject({ target: "execute", command: "sketch.create", intent: "a sketch on XY" });
    const done = await events.next<TapSummary>("call", (s) => s.status === "done");
    expect(done).toMatchObject({ seq: running.seq, refused: null, revision: { before: 0, after: 1 } });
    expect(done.replyBytes).toBeGreaterThan(0);

    const full = (await (await get(`${url}/debug/calls/${done.seq}`, dt)).json()) as { params: unknown; result: { content: { text: string }[]; structuredContent: unknown } };
    expect(full.params).toMatchObject({ id: "sketch.create", intent: "a sketch on XY" });
    expect(full.result.content[0]!.text).toBeTruthy();

    // The live 3D view asks about once a second: the window lists none of it, nor does the transcript below.
    expect((await c.callTool({ name: SCENE_TOOL, arguments: {} })).isError).toBeFalsy();
    await c.callTool({ name: "execute", arguments: { id: "no.such", params: {}, intent: "a typo", expected_revision: 1 } });
    const refused = await events.next<TapSummary>("call", (s) => s.status === "done" && s.command === "no.such");
    expect(refused.refused).toBeTruthy();
    expect(refused.seq).toBe(done.seq + 1);

    const t = await get(`${url}/debug/transcript`, dt);
    expect(t.headers.get("content-disposition")).toMatch(/^attachment; filename="nuocad-mcp-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\dZ\.json"$/);
    const body = (await t.json()) as { format: string; instructions: string; sessions: { client: { name: string } }[]; calls: { target: string; params: unknown }[] };
    expect(body.format).toBe("nuocad-mcp-transcript");
    expect(body.instructions).toBe(RELAY_INSTRUCTIONS);
    expect(body.instructions).toContain(LONG_CALL_INSTRUCTIONS);
    expect(body.sessions.map((s) => s.client.name)).toEqual(["agent-test"]);
    expect(body.calls.map((x) => x.target)).toEqual(["execute", "execute"]);

    // The same calls as a calls file for tests/sessions/ (callsExport.ts): the sketch, and the typo refused.
    const f = await get(`${url}/debug/calls-file`, dt);
    expect(f.headers.get("content-disposition")).toMatch(/^attachment; filename="nuocad-mcp-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\dZ\.calls\.json"$/);
    const calls = (await f.json()) as { description: string; calls: unknown[] };
    expect(calls.calls).toEqual([
      { intent: "a sketch on XY", call: { op: "execute", id: "sketch.create", params: { plane: "XY" } } },
      { intent: "a typo", call: { op: "execute", id: "no.such", params: {} }, refused: expect.any(String) },
    ]);
  });

  // Value: protects=the debug window gets a call's picture as image bytes of its type, only with the debug token, and
  // a 404 for one not kept; fails_when=the route serves the tap's base64 text, drops the type or nosniff, answers
  // without the token, or serves a missing picture as empty bytes; why_new=the page test fakes this route;
  // seam=none; no_claim=the browser showing it (bridge-debug-page.test.ts, happy-dom).
  it("serves a call's picture as its bytes, to the debug window only", async () => {
    const { url, token, bridge: b } = await bridge();
    const dt = await debugToken(b.debugLink());
    const events = await debugEvents(url, dt);
    const ctx = toolContext(await cad());
    await tab(url, token, ctx, { tools: withViewTools(ctx) }).reach("linked");
    const c = await agent(url);
    await c.callTool({ name: "screenshot", arguments: { width: 64, height: 48 } });
    const shot = await events.next<TapSummary>("call", (x) => x.target === "screenshot" && x.status === "done");
    const r = await get(`${url}/debug/calls/${shot.seq}/pictures/0`, dt);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("image/png");
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    expect([...new Uint8Array(await r.arrayBuffer()).slice(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
    expect((await fetch(`${url}/debug/calls/${shot.seq}/pictures/0`)).status).toBe(401);
    expect((await get(`${url}/debug/calls/${shot.seq}/pictures/1`, dt)).status).toBe(404);
  });

  it("shows what an agent sees now, and says when the design changes", async () => {
    const { url, token, bridge: b } = await bridge();
    const dt = await debugToken(b.debugLink());
    const rt = await cad();
    const ctx = toolContext(rt);
    const t = tab(url, token, ctx, { tools: withViewTools(ctx) });
    await t.reach("linked");
    const view = (await (await get(`${url}/debug/agent-view`, dt)).json()) as {
      linked: boolean;
      instructions: string;
      tools: { from: string; list: { name: string }[] };
      reads: Record<string, { result?: { structuredContent: Record<string, unknown> }; unavailable?: string }>;
    };
    expect(view.linked).toBe(true);
    expect(view.instructions.length).toBeGreaterThan(100);
    expect(view.tools.from).toBe("tab");
    expect(view.tools.list.map((x) => x.name)).toContain("execute");
    // What a model sees: not the tool the live 3D view alone calls.
    expect(view.tools.list.map((x) => x.name)).toContain("show_design");
    expect(view.tools.list.map((x) => x.name)).not.toContain("design_scene");
    expect(view.reads["get_state"]!.result!.structuredContent["revision"]).toBe(0);
    expect(view.reads["list_commands"]!.result).toBeTruthy();
    expect(view.reads["get_history"]!.result).toBeTruthy();

    // The user changes the design (another client of the runtime): the debug window is told to look again.
    const events = await debugEvents(url, dt);
    await events.next("hello");
    const user = toolContext(rt);
    closers.push(() => user.dispose());
    await user.execute("sketch.create", { plane: "XY" }, user.meta("the user's sketch"));
    expect(await events.next<{ what: string }>("changed")).toEqual({ what: "revision" });

    t.link.stop();
    await events.next<{ linked: boolean }>("status", (s) => !s.linked);
    const without = (await (await get(`${url}/debug/agent-view`, dt)).json()) as typeof view;
    expect(without.linked).toBe(false);
    expect(without.tools.from).toBe("kept");
    expect(without.reads["get_state"]!.unavailable).toMatch(/no NuoCAD tab is linked/);
  });
});
