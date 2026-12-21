// Long calls through nuocad-bridge's relay (docs/plans/2026-12-18-agent-views.md, step V7; src/mcp/longCalls.ts): a
// call past its wait answers Running and goes on, `pending` gives its reply once it lands, the session's further design
// changes are refused Busy meanwhile, `cancel` takes back a change still waiting its turn in the tab (and MCP's
// notifications/cancelled does too), `running` lists what is outstanding. End to end in Node, as bridge-mcp.test.ts:
// the real bridge, the tab's link over a runtime in process, the SDK's client as the agent. The tab's tools are wrapped
// so a test decides when a call finishes (a gate), in place of a computation that takes a minute.

import { afterEach, describe, expect, it } from "vitest";
import { Tap } from "../src/bridge/tap.js";
import { toolContext } from "../src/mcp/context.js";
import { wrapTools } from "../src/mcp/tool.js";
import { nuocadTools } from "../src/mcp/tools.js";
import { agent, bridge, cad, cleanUp, structured, tab, text } from "./bridge-support.js";

afterEach(cleanUp);

/** A promise the test opens. */
function gate(): { wait: Promise<void>; open(): void } {
  let open = () => {};
  const wait = new Promise<void>((r) => (open = r));
  return { wait, open };
}

/** The tab's tools with `name` held until `g` opens. */
const held = (name: string, g: { wait: Promise<void> }) => wrapTools(nuocadTools(), async (call, next) => (call.tool.name === name ? (await g.wait, next(call)) : next(call)));

const sketch = (intent: string, expected_revision = 0) => ({ name: "execute", arguments: { id: "sketch.create", params: { plane: "XY" }, intent, expected_revision } });
const settle = (ms = 50) => new Promise((r) => setTimeout(r, ms));

describe("long calls", () => {
  // Value: protects=a call whose answer never reaches the relay ends: Unavailable, side effects unknown, and the session
  // changes the design again; fails_when=the relay's send loses its upper bound (#69's review: the session stayed Busy
  // until the tab reloaded); why_new=the bound is new (EL6); seam=relayMaxCallMs; no_claim=the default's length.
  it("settles a call the tab never answers once its upper bound passes, and the session's changes go on", async () => {
    const never = gate();
    const { url, token } = await bridge({ relayTimeoutMs: 100, relayMaxCallMs: 300 });
    await tab(url, token, toolContext(await cad()), { tools: held("get_state", never) }).reach("linked");
    const c = await agent(url);
    const r = await c.callTool({ name: "get_state", arguments: {} });
    expect(structured(r)["error"]).toMatchObject({ code: "Running" });
    await settle(400);
    const done = await c.callTool({ name: "pending", arguments: {} });
    expect(structured(done)).toMatchObject({ tool: "get_state", done: true, isError: true });
    expect(JSON.stringify(done.content)).toMatch(/did not answer within 300 ms/);
    expect(structured(await c.callTool({ name: "running", arguments: {} }))).toEqual({ running: [] });
    const made = await c.callTool(sketch("after the lost answer"));
    expect(made.isError).toBeFalsy();
  });

  // Value: protects=a design change whose upper bound passed while it waited its turn in the tab never runs later, so an
  // agent that resends after the Unavailable answer does not get it applied twice; fails_when=the relay's bound stops
  // sending the tab a cancel; why_new=adversarial review; seam=relayMaxCallMs; no_claim=a change already running.
  it("tells the tab to drop a change whose upper bound passed while it waited its turn", async () => {
    const g = gate();
    let entered = 0;
    const counted = wrapTools(nuocadTools(), async (call, next) => (call.tool.name === "execute" ? (entered++, await g.wait, next(call)) : next(call)));
    const { url, token } = await bridge({ relayTimeoutMs: 100, relayMaxCallMs: 300 });
    await tab(url, token, toolContext(await cad()), { tools: counted }).reach("linked");
    const [a, b] = [await agent(url), await agent(url)];
    await a.callTool(sketch("first, held"));
    await b.callTool(sketch("second, waits its turn"));
    await settle(500);
    g.open();
    await settle(200);
    expect(entered).toBe(1);
  });

  // Value: protects=an answer over the bridge's body cap reaches the agent as an error naming why, at once;
  // fails_when=the tab ignores the 413 again (answerer.ts) and the call waits out its bound; why_new=the tab's link
  // dropped it unseen (#69's review); seam=maxRequestBytes; no_claim=which tools can answer that much.
  it("answers an error, not nothing, when the tab's answer is too large for the bridge", async () => {
    const big = wrapTools(nuocadTools(), async (call, next) => (call.tool.name === "get_state" ? { structured: { blob: "x".repeat(200_000) }, text: "big" } : next(call)));
    const { url, token } = await bridge({ maxRequestBytes: 64 * 1024 });
    await tab(url, token, toolContext(await cad()), { tools: big }).reach("linked");
    const c = await agent(url);
    await expect(c.callTool({ name: "get_state", arguments: {} })).rejects.toThrow(/larger than the agent link takes/);
    expect(structured(await c.callTool({ name: "running", arguments: {} }))).toEqual({ running: [] });
  });

  // Value: protects=an answer whose POST the network refuses (the bridge restarting, a dropped connection) is not
  // reported to the agent as data the link cannot carry: the tab sends nothing more, and the relay's bound answers;
  // fails_when=the refused POST counts as "failed" and a second POST claims the answer cannot be carried;
  // why_new=final review of the desktop edition (specialist); seam=the tab's fetch; no_claim=the bridge restarting.
  it("sends no second answer when the answer's POST fails on the network", async () => {
    const { url, token } = await bridge({ relayTimeoutMs: 100, relayMaxCallMs: 300 });
    const posted: string[] = [];
    let refuse = true;
    const flaky: typeof fetch = async (input, init) => {
      if (String(input).endsWith("/v1/tab/answers")) {
        posted.push(String(init?.body));
        if (refuse) {
          refuse = false;
          throw new TypeError("fetch failed");
        }
      }
      return globalThis.fetch(input, init);
    };
    await tab(url, token, toolContext(await cad()), { fetch: flaky }).reach("linked");
    const c = await agent(url);
    await c.callTool({ name: "get_state", arguments: {} });
    await settle(400);
    // The refused answer is the only one for its request (the relay's own requests, such as its cancel, are answered).
    const first = (JSON.parse(posted[0]!) as { id: string }).id;
    expect(posted.filter((p) => (JSON.parse(p) as { id: string }).id === first)).toHaveLength(1);
    expect(posted.join("\n")).not.toMatch(/cannot carry/);
    expect(JSON.stringify((await c.callTool({ name: "pending", arguments: {} })).content)).not.toMatch(/cannot carry/);
  });

  it("answers Running past the wait, and pending gives the reply once it lands", async () => {
    const g = gate();
    const { url, token } = await bridge({ relayTimeoutMs: 100 });
    await tab(url, token, toolContext(await cad()), { tools: held("get_state", g) }).reach("linked");
    const c = await agent(url);
    const r = await c.callTool({ name: "get_state", arguments: {} });
    expect(r.isError).toBe(true);
    const id = (structured(r)["error"] as { context: { pending: string } }).context.pending;
    expect(text(r)).toContain(`call pending (id ${id})`);

    const still = structured(await c.callTool({ name: "pending", arguments: {} }));
    expect(still).toMatchObject({ pending: id, tool: "get_state", done: false });
    expect(still["running_s"]).toBeGreaterThan(0);

    g.open();
    await settle();
    const done = await c.callTool({ name: "pending", arguments: { id } });
    expect(done.isError).toBeFalsy();
    expect(structured(done)).toMatchObject({ pending: id, tool: "get_state", done: true, isError: false, reply: { revision: 0 } });
    // The reply's own content follows the header line.
    expect((done.content as unknown[]).length).toBeGreaterThan(1);
    // Once: then nothing is pending.
    expect(structured(await c.callTool({ name: "pending", arguments: {} }))).toEqual({ pending: null });
  });

  it("refuses the session's further design changes Busy until its change lands; reads and other sessions go on", async () => {
    const g = gate();
    const { url, token } = await bridge({ relayTimeoutMs: 100 });
    const t = tab(url, token, toolContext(await cad()), { tools: held("execute", g) });
    await t.reach("linked");
    const a = await agent(url);
    const first = await a.callTool(sketch("the long one"));
    expect(structured(first)["error"]).toMatchObject({ code: "Running", sideEffects: "unknown" });
    expect(text(first)).toMatch(/will still apply when it finishes/);

    const again = await a.callTool(sketch("behind it"));
    expect(structured(again)["error"]).toMatchObject({ code: "Busy", sideEffects: "none" });
    expect(t.calls).not.toContainEqual({ tool: "execute", intent: "behind it" });
    // A read still answers.
    expect(structured(await a.callTool({ name: "get_state", arguments: {} }))["revision"]).toBe(0);

    // Another session is not busy: its change waits its turn in the tab behind the first, and answers Running too.
    const b = await agent(url);
    const other = await b.callTool(sketch("another session's"));
    expect(structured(other)["error"]).toMatchObject({ code: "Running" });

    const running = structured(await a.callTool({ name: "running", arguments: {} }))["running"] as Record<string, unknown>[];
    expect(running).toHaveLength(2);
    expect(running[0]).toMatchObject({ tool: "execute", command: "sketch.create", waited_out: true, self: true });
    expect(running[1]).toMatchObject({ tool: "execute", command: "sketch.create", waited_out: true });
    expect(running[1]).not.toHaveProperty("self");
    expect(running[0]!["session"]).not.toBe(running[1]!["session"]);
    // Never the parameters.
    expect(JSON.stringify(running)).not.toContain("XY");

    // The second session's change has not started: cancel removes it, and the tap records clean cancellation (sideEffects "none", not Internal/unknown).
    const cancelled = structured(await b.callTool({ name: "cancel", arguments: {} }));
    expect(cancelled).toMatchObject({ outcome: "removed", tool: "execute", note: expect.stringMatching(/never ran; nothing was applied/) });
    expect(structured(await b.callTool({ name: "pending", arguments: {} }))).toEqual({ pending: null });

    // The first is running in the tab: it cannot be cancelled, and still lands.
    const refused = await a.callTool({ name: "cancel", arguments: {} });
    expect(structured(refused)["error"]).toMatchObject({ code: "Running", context: { cancellable: false } });
    g.open();
    await settle();
    expect(structured(await a.callTool({ name: "pending", arguments: {} }))).toMatchObject({ done: true, isError: false, reply: { revision: 1 } });
    expect(t.ctx.revision).toBe(1);
    expect(structured(await a.callTool({ name: "running", arguments: {} }))["running"]).toEqual([]);
    // Landed: the session changes the design again.
    const after = await a.callTool({ name: "execute", arguments: { id: "sketch.finish", params: {}, intent: "after it", expected_revision: 1 } });
    expect(after.isError).toBeFalsy();
    expect(t.ctx.revision).toBe(2);
  });

  it("answers a cancel with nothing pending, or another session's id, without touching the tab", async () => {
    const { url, token } = await bridge();
    await tab(url, token, toolContext(await cad())).reach("linked");
    const c = await agent(url);
    expect(structured(await c.callTool({ name: "cancel", arguments: {} }))).toMatchObject({ cancelled: null, note: expect.stringMatching(/nothing to cancel/) });
    const bad = await c.callTool({ name: "cancel", arguments: { id: "not-mine" } });
    expect(structured(bad)["error"]).toMatchObject({ code: "BadParams", what: "nothing to cancel: request not-mine is not pending in this session" });
    // An oversized id is clipped to 200 characters in what and context.got.
    const huge = "z".repeat(400);
    const hugeRef = structured(await c.callTool({ name: "cancel", arguments: { id: huge } }))["error"] as { what: string; context: { got: string } };
    expect(hugeRef.what.length).toBeLessThan(350);
    expect(hugeRef.context.got.length).toBeLessThan(300);
    expect(structured(await c.callTool({ name: "pending", arguments: { id: 7 } }))["error"]).toMatchObject({ code: "BadParams", context: { pointer: "/id" } });
  });

  it("gives the session the reply of a call that finished before its cancel", async () => {
    const g = gate();
    const { url, token } = await bridge({ relayTimeoutMs: 100 });
    await tab(url, token, toolContext(await cad()), { tools: held("get_state", g) }).reach("linked");
    const c = await agent(url);
    await c.callTool({ name: "get_state", arguments: {} });
    g.open();
    await settle();
    expect(structured(await c.callTool({ name: "cancel", arguments: {} }))).toMatchObject({ cancelled: null, done: true, tool: "get_state" });
    expect(structured(await c.callTool({ name: "pending", arguments: {} }))).toEqual({ pending: null });
  });

  it("waits longer for a batch", async () => {
    const g = gate();
    const { url, token } = await bridge({ relayTimeoutMs: 100, relayBatchTimeoutMs: 10_000 });
    const t = tab(url, token, toolContext(await cad()), { tools: held("batch", g) });
    await t.reach("linked");
    const c = await agent(url);
    const r = c.callTool({ name: "batch", arguments: { steps: [{ id: "sketch.create", params: { plane: "XY" } }], intent: "a batch", expected_revision: 0 } });
    await settle(300);
    g.open();
    expect((await r).isError).toBeFalsy();
    expect(t.ctx.revision).toBe(1);
  });

  it("passes a client's notifications/cancelled to the tab, which removes a change still waiting its turn", async () => {
    const g = gate();
    const { url, token } = await bridge();
    const t = tab(url, token, toolContext(await cad()), { tools: held("execute", g) });
    await t.reach("linked");
    const a = await agent(url);
    const b = await agent(url);
    const first = a.callTool(sketch("first"));
    await settle();
    const ctl = new AbortController();
    const second = b.callTool(sketch("cancelled by the client"), undefined, { signal: ctl.signal });
    await settle();
    ctl.abort();
    await expect(second).rejects.toThrow();
    await settle();
    g.open();
    expect((await first).isError).toBeFalsy();
    await settle();
    expect(t.ctx.revision).toBe(1);
    expect(t.calls).not.toContainEqual({ tool: "execute", intent: "cancelled by the client" });
  });
  it("records a cancelled queued call in the tap with sideEffects none, not Internal/unknown", async () => {
    const g = gate();
    const { url, token, bridge: br } = await bridge({ relayTimeoutMs: 100 });
    await tab(url, token, toolContext(await cad()), { tools: held("execute", g) }).reach("linked");
    const a = await agent(url);
    const b = await agent(url);
    await a.callTool(sketch("holds the turn"));
    await b.callTool(sketch("queued behind"));
    const cancelled = structured(await b.callTool({ name: "cancel", arguments: {} }));
    expect(cancelled).toMatchObject({ outcome: "removed" });
    // Inspect the cancelled call's final tap record via /debug/transcript.
    const link = br.debugLink();
    const code = /code=([\w-]+)/.exec(new URL(link).hash)![1]!;
    const dt = ((await (await fetch(`${url}/debug/session`, { method: "POST", body: JSON.stringify({ code }) })).json()) as { token: string }).token;
    await expect
      .poll(async () => {
        const tr = (await (await fetch(`${url}/debug/transcript`, { headers: { Authorization: `Bearer ${dt}` } })).json()) as {
          calls: { target: string; params: { intent?: string }; status: string; result?: { structuredContent?: { error?: { code?: string; sideEffects?: string; context?: { cancelled?: boolean } } } } }[];
        };
        const row = tr.calls.find((c) => c.target === "execute" && c.params?.intent === "queued behind");
        return row?.status === "done" ? row.result?.structuredContent?.error : null;
      })
      .toMatchObject({ code: "Unavailable", sideEffects: "none", context: { cancelled: true } });
    g.open();
    await settle();
  });
});

describe("the tap's row of a call that answered Running", () => {
  it("stays running until the call's own reply ends it", () => {
    const tap = new Tap();
    const c = tap.begin("s1", "tools/call", "execute", { id: "sketch.create", params: {}, intent: "long" });
    tap.end(c, { result: { content: [], structuredContent: { error: { code: "Running" } }, isError: true }, open: true });
    expect(tap.summary(c)).toMatchObject({ status: "running", ms: null, refused: null });
    tap.end(c, { result: { content: [], structuredContent: { revision: 1 } }, revision: { before: 0, after: 1 } });
    expect(tap.summary(c)).toMatchObject({ status: "done", refused: null, revision: { before: 0, after: 1 } });
  });
});
