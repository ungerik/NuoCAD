// What the user does as MCP events (docs/plans/2026-12-18-agent-views.md, step V12; src/mcp/events.ts): a client of
// protocol revision 2026-07-28 with the Events extension, on nuocad-mcp's front (auto.ts) as a client of it speaks, over
// the real bridge with bridge-support's in-process tab, whose feed is the app's (src/ui/agent/events.ts).

import { InMemoryTransport } from "@modelcontextprotocol/server";
import { afterEach, describe, expect, it } from "vitest";
import { createAutoServer, headlessUpstream, tabLinked, tabUpstream } from "../src/mcp/auto.js";
import { toolContext } from "../src/mcp/context.js";
import { nuocadResources } from "../src/mcp/resources.js";
import { nuocadTools } from "../src/mcp/tools.js";
import { USER_EVENT_TYPES, USER_EVENTS_URI, userResources, userTools, type UserEndpoint, type UserEventKind } from "../src/mcp/user.js";
import { loadCadRuntime } from "../src/runtime/load.js";
import { UserFeed } from "../src/ui/agent/events.js";
import { agent, bridge, cad, cleanUp, closers, CREDENTIAL, structured, tab } from "./bridge-support.js";

afterEach(cleanUp);

type Message = { id?: number; method?: string; params?: Record<string, unknown>; result?: Record<string, unknown>; error?: { code: number; message: string } };

const never = () => Promise.reject(new Error("not asked here"));
const endpointOf = (feed: () => UserFeed): UserEndpoint => ({ ask: never, answer: never, withdraw: never, unread: () => null, events: (session, since, kinds, wait) => feed().read(session, since, kinds, wait) });

/** A tab linked to the bridge at `url` whose user does what `did` says. `reload` starts the page anew. */
async function userTab(url: string, token: string, o: { old?: boolean; first?: (feed: UserFeed) => void; reading?: (feed: UserFeed) => void } = {}) {
  const ctx = toolContext(await cad());
  let feed = new UserFeed(), broken = false;
  o.first?.(feed);
  const endpoint = endpointOf(() => {
    if (broken) throw new Error("the feed can't be read now");
    o.reading?.(feed);
    return feed;
  });
  const t = tab(url, token, ctx, { tools: [...nuocadTools(), ...userTools(endpoint)], resources: [...nuocadResources(), ...(o.old ? [] : userResources(endpoint))] });
  await t.reach("linked");
  return {
    did: (kind: UserEventKind, data: Record<string, unknown>) => (feed.push(kind, data), t.link.tell("user")),
    /** Something the user did that the app has not told of yet. */
    quietly: (kind: UserEventKind, data: Record<string, unknown>) => feed.push(kind, data),
    breaks: (yes: boolean) => void (broken = yes),
    reload: () => void (feed = new UserFeed()),
  };
}

/** nuocad-mcp's front, and a client of revision 2026-07-28 on it. */
async function modern(url: string | null, eventsEveryMs = 60_000) {
  const context = toolContext(await loadCadRuntime());
  const address = url ? { url, token: CREDENTIAL } : null;
  const { server, upstream } = await createAutoServer({
    name: "nuocad",
    version: "test",
    annotations: new Map(),
    lookEveryMs: 0,
    eventsEveryMs,
    headless: () => headlessUpstream({ name: "nuocad", version: "test", context, tools: [...nuocadTools(), ...userTools(null)], resources: [...nuocadResources(), ...userResources(null)], instructions: "the headless design" }),
    tab: async () => (address && (await tabLinked(address)) ? tabUpstream(address) : null),
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  closers.push(() => server.close());
  const got: Message[] = [];
  b.onmessage = (m) => void got.push(m as Message);
  await b.start();
  const _meta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientInfo": { name: "agent", version: "1" }, "io.modelcontextprotocol/clientCapabilities": {} };
  let id = 0;
  const send = async (method: string, params: object = {}) => {
    const i = ++id;
    await b.send({ jsonrpc: "2.0", id: i, method, params: { ...params, _meta } } as never);
    return i;
  };
  const ask = async (method: string, params: object = {}): Promise<Message> => {
    const i = await send(method, params);
    await expect.poll(() => got.some((m) => m.id === i), { timeout: 5000 }).toBe(true);
    return got.find((m) => m.id === i)!;
  };
  const events = () => got.filter((m) => m.method === "notifications/events/event").map((m) => m.params as { name: string; eventId: string; timestamp: string; cursor: string; data: Record<string, unknown> });
  /** Opens a stream of `name` and waits until it is active; answers its request's id. */
  const stream = async (name: string, args: object = {}, cursor: string | null = null) => {
    const active = () => got.filter((m) => m.method === "notifications/events/active").length;
    const before = active();
    const i = await send("events/stream", { name, arguments: args, cursor });
    await expect.poll(active, { timeout: 5000 }).toBe(before + 1);
    return i;
  };
  const cancel = (requestId: number) => b.send({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId, _meta } } as never);
  return { ask, send, stream, cancel, events, got, upstream };
}

const face = { count: 1, kinds: ["face"], items: [{ kind: "face", label: "Body1 · face 3", ref: { step: "s1", role: "top" } }], dialog: null, revision: 4 };

describe("the event types", () => {
  it("carry the feed's entries, each narrowed by its arguments", () => {
    const type = (name: string) => USER_EVENT_TYPES.find((t) => t.name === name)!;
    const change = { id: "x", at: "", kind: "change" as const, data: { command: "amend", revision: 3, values: [{ step: "s1", param: "height", value: 7, was: 5 }] } };
    expect(USER_EVENT_TYPES.filter((t) => t.payload(change)).map((t) => t.name)).toEqual(["parameter.changed", "design.changed"]);
    expect(USER_EVENT_TYPES.filter((t) => t.payload({ ...change, data: { command: "solid.box", revision: 3 } })).map((t) => t.name)).toEqual(["design.changed"]);
    expect(type("parameter.changed").matches(change.data, { steps: ["s1"] })).toBe(true);
    expect(type("parameter.changed").matches(change.data, { parameters: ["len"] })).toBe(false);
    expect(type("selection.changed").matches(face, { kinds: ["edge"] })).toBe(false);
    expect(type("selection.changed").matches(face, { kinds: ["edge", "face"] })).toBe(true);
    expect(type("request.answered").matches({ ask: "ask-1" }, { ask: "ask-2" })).toBe(false);
    // What an event leaves out may be what was asked for.
    expect(type("parameter.changed").matches({ ...change.data, values_left_out: [{ parameter: "len" }] }, { parameters: ["len"] })).toBe(true);
    expect(type("parameter.changed").matches({ ...change.data, values_left_out: [{ parameter: "other" }] }, { parameters: ["len"] })).toBe(false);
    expect(type("selection.changed").matches({ ...face, count: 65, kinds: ["face", "edge"] }, { kinds: ["edge"] })).toBe(true);
  });
});

describe("the feed", () => {
  it("holds the latest 200 and says when a reader fell behind them", async () => {
    const feed = new UserFeed();
    for (let i = 1; i <= 230; i++) feed.push("change", { i });
    const first = await feed.read(null, "", null, 0);
    expect(first).toMatchObject({ truncated: true, more: true });
    expect(first.events[0]!.data["i"]).toBe(31);
    expect(first.events).toHaveLength(50);
    const next = await feed.read(null, first.cursor, null, 0);
    expect(next.truncated).toBe(false);
    expect(next.events[0]!.data["i"]).toBe(81);
  });

  it("reads past what the kinds leave out, and wakes a waiting reader only for one it wants", async () => {
    const feed = new UserFeed();
    feed.push("selection", {});
    const at = (await feed.read(null, "", ["answer"], 0)).cursor;
    expect((await feed.read(null, at, null, 0)).events).toEqual([]);
    const waiting = feed.read(null, at, ["answer"], 5000);
    feed.push("selection", {});
    feed.push("answer", { ask: "ask-1" });
    expect((await waiting).events.map((e) => e.kind)).toEqual(["answer"]);
    const ended = feed.read(null, null, ["design"], 5000);
    feed.end();
    expect((await ended).events).toEqual([]);
  });
});

describe("MCP Events over nuocad-mcp", () => {
  it("offers the extension and its types to a client of revision 2026-07-28, which works in the tab as any other", async () => {
    const { url, token } = await bridge();
    await userTab(url, token);
    const c = await modern(url);
    const hello = await c.ask("server/discover");
    expect(JSON.stringify(hello.result)).toContain("io.modelcontextprotocol/events");
    const listed = (await c.ask("events/list")).result!["events"] as { name: string; delivery: string[] }[];
    expect(listed.map((e) => e.name).sort()).toEqual(USER_EVENT_TYPES.map((t) => t.name).sort());
    for (const e of listed) expect(e.delivery).toEqual(expect.arrayContaining(["poll", "push"]));
    expect(((await c.ask("tools/list")).result!["tools"] as { name: string }[]).map((t) => t.name)).toContain("user");
    expect((await c.ask("tools/call", { name: "get_state", arguments: {} })).result!["isError"]).not.toBe(true);
    expect((await c.ask("tools/call", { name: "nope", arguments: {} })).result!["isError"]).toBe(true);
    expect((await c.ask("resources/read", { uri: "nuocad://nope" })).error?.code).toBe(-32602);
  });

  it("pushes what the user does from the subscription on, each event once, to the types and arguments that want it", async () => {
    const { url, token } = await bridge();
    const t = await userTab(url, token);
    t.did("selection", { ...face, count: 9 });
    const c = await modern(url);
    await c.stream("selection.changed", { kinds: ["face"] });
    await c.stream("parameter.changed");
    t.did("selection", { ...face, kinds: ["edge"], items: [{ kind: "edge" }] });
    t.did("selection", face);
    t.did("change", { command: "solid.box", revision: 5 });
    t.did("change", { command: "parameters.change", revision: 6, values: [{ parameter: "len", value: 25, was: 20 }] });
    await expect.poll(() => c.events().length, { timeout: 5000 }).toBe(2);
    await new Promise((r) => setTimeout(r, 100));
    expect(c.events().map((e) => [e.name, e.data])).toEqual([
      ["selection.changed", face],
      ["parameter.changed", { command: "parameters.change", revision: 6, values: [{ parameter: "len", value: 25, was: 20 }] }],
    ]);
    expect(Date.parse(c.events()[0]!.timestamp)).toBeGreaterThan(Date.now() - 60_000);
  });

  it("answers a poll from its cursor", async () => {
    const { url, token } = await bridge();
    const t = await userTab(url, token);
    const c = await modern(url);
    const poll = async (cursor: unknown) => (await c.ask("events/poll", { name: "request.answered", arguments: {}, cursor })).result as { cursor: string; events: { data: unknown }[] };
    const { cursor } = await poll(null);
    t.did("answer", { ask: "ask-1", state: "answered", revision: 2 });
    await expect.poll(async () => (await poll(cursor)).events.map((e) => e.data), { timeout: 5000 }).toEqual([{ ask: "ask-1", state: "answered", revision: 2 }]);
  });

  it("goes on after the page was reloaded, whose feed starts anew", async () => {
    const { url, token } = await bridge();
    const t = await userTab(url, token);
    const c = await modern(url);
    await c.stream("design.opened");
    t.reload();
    t.did("design", { revision: 0 });
    await expect.poll(() => c.events().map((e) => e.name), { timeout: 5000 }).toEqual(["design.opened"]);
    // What the old page still had to tell is lost, which the client hears.
    expect(c.got.filter((m) => m.method === "notifications/events/active").map((m) => m.params!["truncated"])).toEqual([false, true]);
  });

  it("goes on from the cursor of the last event a client got, after its stream ended", async () => {
    const { url, token } = await bridge();
    const t = await userTab(url, token);
    const c = await modern(url);
    const first = await c.stream("selection.changed");
    t.did("selection", { ...face, count: 1 });
    await expect.poll(() => c.events().length, { timeout: 5000 }).toBe(1);
    await c.cancel(first);
    t.did("selection", { ...face, count: 2 });
    await c.stream("selection.changed", {}, c.events()[0]!.cursor);
    t.did("selection", { ...face, count: 3 });
    await expect.poll(() => c.events().map((e) => e.data["count"]), { timeout: 5000 }).toEqual([1, 2, 3]);
  });

  it("pages a poll by its maxEvents without losing any", async () => {
    const { url, token } = await bridge();
    const t = await userTab(url, token);
    const c = await modern(url);
    const poll = async (cursor: unknown) => (await c.ask("events/poll", { name: "selection.changed", arguments: {}, cursor, maxEvents: 2 })).result as { cursor: string; hasMore: boolean; events: { data: { count: number } }[] };
    let { cursor } = await poll(null);
    for (let count = 1; count <= 5; count++) t.did("selection", { ...face, count });
    const got: number[][] = [];
    await expect.poll(async () => {
      const p = await poll(cursor);
      cursor = p.cursor;
      if (p.events.length) got.push(p.events.map((e) => e.data.count));
      return got;
    }, { timeout: 5000 }).toEqual([[1, 2], [3, 4], [5]]);
  });

  it("starts a new subscription from now, whatever another has not been told yet", async () => {
    const { url, token } = await bridge();
    const t = await userTab(url, token);
    const c = await modern(url);
    await c.stream("design.changed");
    t.quietly("selection", { ...face, count: 7 });
    await c.stream("selection.changed");
    t.did("selection", face);
    await expect.poll(() => c.events().map((e) => e.data["count"]), { timeout: 5000 }).toEqual([1]);
  });

  it("refuses a subscription while the app can't be read, and lets the next one hear", async () => {
    const { url, token } = await bridge();
    const t = await userTab(url, token);
    const c = await modern(url);
    t.breaks(true);
    const refused = await Promise.all(["selection.changed", "design.changed"].map((name) => c.ask("events/poll", { name, arguments: {}, cursor: null })));
    for (const r of refused) expect(r.error?.message).toContain("can't be read now");
    t.breaks(false);
    await c.stream("selection.changed");
    t.did("selection", face);
    await expect.poll(() => c.events().length, { timeout: 5000 }).toBe(1);
  });

  it("tells a stream once that the app can't be read, and goes on where it was once it can be", async () => {
    const { url, token } = await bridge();
    const t = await userTab(url, token);
    const c = await modern(url, 100);
    await c.stream("selection.changed");
    t.breaks(true);
    t.quietly("selection", face);
    const errors = () => c.got.filter((m) => m.method === "notifications/events/error").length;
    await expect.poll(errors, { timeout: 5000 }).toBe(1);
    await new Promise((r) => setTimeout(r, 400));
    expect(errors()).toBe(1);
    t.breaks(false);
    await expect.poll(() => c.events().length, { timeout: 5000 }).toBe(1);
  });

  it("takes a subscription before a tab is linked, and moves to the tab by itself once one is", async () => {
    const { url, token } = await bridge();
    const c = await modern(url, 50);
    await c.stream("selection.changed");
    expect(c.upstream().kind).toBe("headless");
    const t = await userTab(url, token);
    // Done before the session found the tab, but after the subscription.
    t.did("selection", { ...face, count: 7 });
    await expect.poll(() => c.upstream().kind, { timeout: 5000 }).toBe("tab");
    t.did("selection", face);
    await expect.poll(() => c.events().map((e) => e.data["count"]), { timeout: 5000 }).toEqual([7, 1]);
  });

  it("says so when events were dropped while it read the feed of the tab it moved to", async () => {
    const { url, token } = await bridge();
    const c = await modern(url, 50);
    await c.stream("selection.changed");
    let reads = 0;
    await userTab(url, token, {
      first: (feed) => {
        for (let i = 0; i < 51; i++) feed.push("selection", face, new Date(0));
      },
      reading: (feed) => {
        if (++reads === 2) for (let count = 1; count <= 201; count++) feed.push("selection", { ...face, count });
      },
    });
    await expect.poll(() => c.events().length, { timeout: 8000 }).toBe(200);
    expect(c.events()[0]!.data["count"]).toBe(2);
    expect(c.got.filter((m) => m.method === "notifications/events/active").map((m) => m.params!["truncated"])).toEqual([false, true]);
  });

  it("refuses a subscription once the session changed a design of its own, which it stays on", async () => {
    const c = await modern(null);
    expect((await c.ask("tools/call", { name: "execute", arguments: { id: "sketch.create", params: { plane: "XY" }, intent: "a sketch", expected_revision: 0 } })).result!["isError"]).not.toBe(true);
    expect((await c.ask("events/poll", { name: "selection.changed", arguments: {}, cursor: null })).error?.message).toContain("a design of its own");
  });

  it("refuses a subscription in a tab too old to tell what the user does", async () => {
    const { url, token } = await bridge();
    await userTab(url, token, { old: true });
    const c = await modern(url);
    expect((await c.ask("events/poll", { name: "selection.changed", arguments: {}, cursor: null })).error).toMatchObject({ code: -32026, message: expect.stringContaining("Update it") });
  });

  it("passes on updates of the resources a client listens to", async () => {
    const { url, token } = await bridge();
    const t = await userTab(url, token);
    const c = await modern(url);
    await c.send("subscriptions/listen", { notifications: { resourceSubscriptions: [USER_EVENTS_URI] } });
    await expect.poll(async () => {
      t.did("selection", face);
      return c.got.some((m) => m.method === "notifications/resources/updated" && m.params!["uri"] === USER_EVENTS_URI);
    }, { timeout: 5000 }).toBe(true);
  });
});

describe("the user's events over the bridge's own /mcp", () => {
  it("are a tool and a resource there: subscribe, hear of more, read from the cursor", async () => {
    const { url, token } = await bridge();
    const t = await userTab(url, token);
    const c = await agent(url);
    const { ResourceUpdatedNotificationSchema } = await import("@modelcontextprotocol/sdk/types.js");
    const updated: string[] = [];
    c.setNotificationHandler(ResourceUpdatedNotificationSchema, async (n) => void updated.push(n.params.uri));
    await c.subscribeResource({ uri: USER_EVENTS_URI });
    t.did("selection", face);
    await expect.poll(() => updated, { timeout: 5000 }).toEqual([USER_EVENTS_URI]);
    const page = JSON.parse(((await c.readResource({ uri: USER_EVENTS_URI })).contents[0] as { text: string }).text) as { cursor: string; events: unknown[] };
    expect(page.events).toHaveLength(1);
    const waiting = c.callTool({ name: "user", arguments: { id: "user.events", params: { since: page.cursor, wait_s: 5 } } });
    // Waiting for the user holds up no change of the agent's.
    const made = await c.callTool({ name: "execute", arguments: { id: "sketch.create", params: { plane: "XY" }, intent: "a sketch", expected_revision: 0 } });
    expect(made.isError).not.toBe(true);
    t.did("answer", { ask: "ask-1", state: "declined" });
    expect(structured(await waiting)["events"]).toMatchObject([{ kind: "answer" }]);
  });
});
