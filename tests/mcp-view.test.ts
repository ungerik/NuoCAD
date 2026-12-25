// The view tools (docs/plans/2026-12-18-agent-views.md, step V2): `screenshot` and `view` (src/mcp/view.ts) over a view
// endpoint, here a stand-in for the tab's: their arguments, their replies (the picture as an image block before the
// text), the MCP session each call names, and, through a real bridge with a linked tab, the session reaching the tab
// and the debug window's own look.

import { afterEach, describe, expect, it } from "vitest";
import { toolContext } from "../src/mcp/context.js";
import { answerMcp, callToolResult } from "../src/mcp/dispatch.js";
import { nuocadResources } from "../src/mcp/resources.js";
import { callTool } from "../src/mcp/tool.js";
import { nuocadTools } from "../src/mcp/tools.js";
import { defineTool, wrapTools } from "../src/mcp/tool.js";
import { MAX_LABELS, moveRequest, userViewNote, withUserView, type UserView, pickRequest, ViewRefused, renderRequest, renderResult, selectionBlock, viewResources, viewTools, withSelection, type RenderAnswer, type MoveRequest, type PickRequest, type RenderRequest, type SelectionAnswer, type ViewEndpoint } from "../src/mcp/view.js";
import { orbitCamera } from "../src/view/cameras.js";
import { axes, eye } from "../src/view/orbit.js";
import { ResourceUpdatedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { DEBUG_SESSION } from "../src/bridge/relay.js";
import { agent, bridge, cad, cleanUp, structured, tab, text } from "./bridge-support.js";

afterEach(cleanUp);

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** An endpoint that answers every render with PNG and keeps the requests it got. */
function fakeEndpoint(): ViewEndpoint & { requests: RenderRequest[]; states: (string | null)[]; moves: MoveRequest[]; picks: PickRequest[]; lit: (readonly unknown[] | null)[]; selected: SelectionAnswer } {
  const requests: RenderRequest[] = [], states: (string | null)[] = [], moves: MoveRequest[] = [], picks: PickRequest[] = [], lit: (readonly unknown[] | null)[] = [];
  return {
    requests,
    states,
    moves,
    picks,
    lit,
    async pick(r) {
      picks.push(r);
      if ("pixels" in r && r.frame === "model" && r.session === "fresh") throw new ViewRefused("Disabled", "there is no picture of yours to pick in yet", "take a screenshot first");
      const hit = { body: "Plate", face: 2, face_ref: { step: "s1", role: "top" }, edge: 5, edge_ref: { step: "s1", role: "top_edge", index: 1 }, point: [10, 0, 5] as const, normal: [0, 0, 1] as const, depth: 195 };
      const n = "pixels" in r ? r.pixels.length : r.rays.length;
      return { frame: "pixels" in r ? r.frame : "rays", hits: Array.from({ length: n }, (_, i) => (i === 0 ? hit : null)) };
    },
    async highlight(refs) {
      lit.push(refs);
      return refs ? { lit: refs.length - 1, missing: refs.slice(-1) } : { lit: 0, missing: [] };
    },
    async move(r) {
      moves.push(r);
      if (r.target === "user" && r.why === "busy") throw new ViewRefused("Busy", "the user is moving the view right now", "call again in a moment");
      return { target: r.target, camera: { target: [0, 0, 0], yaw: 0, pitch: 90, distance: 50 } };
    },
    selected: { count: 0, items: [], dialog: null },
    async render(r) {
      requests.push(r);
      const a: RenderAnswer = {
        png: PNG,
        width: r.width,
        height: r.height,
        source: r.source,
        camera: { target: [0, 0, 0], yaw: -45, pitch: 35.3, distance: 200 },
        renderer: "webgl",
        labelled: r.labels === "bodies" ? [{ label: "Plate", kind: "body", body: "Plate", pixel: [480, 300] }] : [],
        unlabelled: [],
        hidden: r.labels === "bodies" ? [{ body: "Pin", why: "covered" }] : [],
      };
      return a;
    },
    async state(session) {
      states.push(session);
      return { agent: { camera: { target: [0, 0, 0], yaw: 0, pitch: 0, distance: 100 } }, session };
    },
    async selection() {
      return this.selected;
    },
  };
}

const isRefusal = (r: unknown): r is { structured: { error: { code: string; what: string } } } => typeof r === "object" && r !== null && "structured" in r;

describe("screenshot's arguments", () => {
  it("defaults to the agent's own canvas, 960 × 600, grid and axes on, no labels", () => {
    expect(renderRequest({}, "s1")).toEqual({ session: "s1", source: "model", width: 960, height: 600, labels: "none", grid: true, axes: true });
  });

  it("takes a standard view or a camera, not both", () => {
    expect(renderRequest({ view: "top" }, null)).toMatchObject({ view: "top" });
    expect(renderRequest({ camera: { target: [1, 2, 3], yaw: 30, pitch: 20, distance: 150, fov: 35 } }, null)).toMatchObject({ camera: { target: [1, 2, 3], yaw: 30, pitch: 20, distance: 150, fov: 35 } });
    const both = renderRequest({ view: "top", camera: { target: [0, 0, 0], yaw: 0, pitch: 0, distance: 10 } }, null);
    expect(isRefusal(both) && both.structured.error.code).toBe("BadParams");
  });

  // Value: protects=upstream applying_a_camera_by_its_eye_looks_from_that_point and
  // applying_orbit_angles_ignores_eye_and_position_metadata (cmd/browser.rs at 0b976da3, #33683): a camera by the point it
  // looks from stands there, level unless `up` or `roll` turns it, each standard view comes out the same as by its
  // angles, and what does not go together is refused; fails_when=a yaw or roll has the wrong sign, or a camera with all
  // its angles is read by its eye; why_new=solidcraft port at 0b976da3; seam=none.
  it("takes a camera by the point it looks from", () => {
    const by = (c: Record<string, unknown>) => {
      const r = renderRequest({ camera: c }, null);
      if ("structured" in r) throw new Error(JSON.stringify(r.structured));
      return r.camera!;
    };
    const near = (a: readonly number[], b: readonly number[]) => a.forEach((x, i) => expect(x).toBeCloseTo(b[i]!, 9));
    const c = by({ eye: [200, -200, 150], target: [0, 0, 0] });
    expect(c.yaw).toBeCloseTo(-45, 10);
    expect(c.distance).toBeCloseTo(Math.sqrt(102_500), 9);
    expect(c.roll).toBeUndefined();
    near(eye(orbitCamera(c)), [200, -200, 150]);
    // Each standard view, looked at from its eye with its screen's up, is the same picture.
    for (const [yaw, pitch] of [[0, 0], [180, 0], [90, 0], [-90, 0], [0, 89.9], [0, -89.9], [-45, 35.264], [30, 20]]) for (const roll of [0, 50, -120]) {
      const named = orbitCamera({ target: [1, 2, 3], yaw: yaw!, pitch: pitch!, roll, distance: 80 });
      const again = orbitCamera(by({ eye: eye(named), target: [1, 2, 3], up: axes(named).up }));
      near(eye(again), eye(named));
      for (const k of ["right", "up", "back"] as const) near(axes(again)[k], axes(named)[k]);
    }
    // From the front, +X up (its part along the line of sight left out); straight down, the heading is 0.
    near(axes(orbitCamera(by({ eye: [0, -100, 0], target: [0, 0, 0], up: [1, 0.3, 0] }))).up, [1, 0, 0]);
    expect(by({ eye: [0, 0, 100], target: [0, 0, 0] })).toMatchObject({ yaw: 0, pitch: 90, distance: 100 });
    expect(by({ eye: [0, -100, 0], target: [0, 0, 0], roll: 30, fov: 40 })).toMatchObject({ roll: 30, fov: 40 });
    // All four angle keys: the eye is no more than a note.
    const angles = { target: [0, 0, 0], yaw: 10, pitch: 20, distance: 100 };
    expect(by({ ...angles, eye: "metadata", position: [0, 0, 20] })).toEqual(angles);
    const eyed = { eye: [0, -1, 0], target: [0, 0, 0] };
    for (const [camera, says] of [
      [{ ...eyed, eye: [0, 0, 0] }, "away from"],
      [{ ...eyed, yaw: 0 }, "yaw is not read with eye"],
      [{ ...eyed, distance: 5 }, "distance is not read with eye"],
      [{ ...eyed, up: [0, 0, 1], roll: 1 }, "up or camera.roll, not both"],
      [{ ...eyed, eye: [0, 0, 9], up: [0, 0, 1] }, "along the line"],
      [{ ...eyed, up: "z" }, "direction in the world"],
      [{ ...eyed, up: [0, 0, 0] }, "along the line"],
      [{ ...eyed, eye: [0, -1] }, "camera.eye is the point"],
      [{ eye: [0, -1, 0] }, "camera.target is the point"],
      [{ ...eyed, fov: -1 }, "camera.fov"],
      [{ ...angles, fov: "40" }, "camera.fov"],
      [{ ...angles, roll: "30" }, "camera.roll is a number"],
      [{ ...eyed, roll: "30" }, "camera.roll is a number"],
      [{ position: [0, -1, 0], target: [0, 0, 0] }, "as eye"],
      [{ ...angles, up: [0, 0, 1] }, "camera.up goes with eye"],
    ] as const) {
      const r = moveRequest("view.apply", { camera }, null);
      expect(isRefusal(r) && r.structured.error.what, JSON.stringify(camera)).toContain(says);
    }
  });

  it("refuses what it cannot draw, saying what is wrong", () => {
    for (const args of [{ source: "window" }, { view: "diagonal" }, { width: 8 }, { height: 4096 }, { width: 100.5 }, { labels: "vertices" }, { grid: "yes" }, { camera: { target: [0, 0], yaw: 0, pitch: 0, distance: 1 } }, { camera: { target: [0, 0, 0], yaw: 0, pitch: 0, distance: 0 } }, { camera: { target: [0, 0, 0], yaw: 0, pitch: 0, distance: 1, fov: 180 } }]) {
      const r = renderRequest(args, null);
      expect(isRefusal(r) && r.structured.error.code, JSON.stringify(args)).toBe("BadParams");
    }
  });

  it("takes nothing but its size for the user's viewport: it is what the user sees", () => {
    expect(renderRequest({ source: "viewport", width: 400, height: 300 }, null)).toMatchObject({ source: "viewport", width: 400, height: 300 });
    for (const extra of [{ view: "iso" }, { labels: "bodies" }, { grid: false }, { camera: { target: [0, 0, 0], yaw: 0, pitch: 0, distance: 10 } }]) {
      const r = renderRequest({ source: "viewport", ...extra }, null);
      expect(isRefusal(r) && r.structured.error.code, JSON.stringify(extra)).toBe("BadParams");
    }
  });
});

describe("the view tools", () => {
  const tools = (e: ViewEndpoint | null) => viewTools(e);
  const ctx = (session?: string) => ({ ...toolContext({ request: async () => ({}) } as never), ...(session ? { session } : {}) });

  it("answer Unavailable where no tab draws, and are listed all the same", async () => {
    const t = tools(null);
    expect(t.map((x) => x.name)).toEqual(["screenshot", "view", "show_design", "design_scene"]);
    for (const name of ["show_design", "design_scene"]) expect(((await callTool(t, name, {}, ctx())).structured as { error: { code: string } }).error.code).toBe("Unavailable");
    const r = callToolResult(await callTool(t, "screenshot", {}, ctx()));
    expect(r.isError).toBe(true);
    expect((r.structuredContent["error"] as { code: string }).code).toBe("Unavailable");
  });

  it("reply with the picture as an image block before the text, and the camera and labels as JSON", async () => {
    const e = fakeEndpoint();
    const r = callToolResult(await callTool(tools(e), "screenshot", { view: "iso", labels: "bodies" }, ctx("s1")));
    expect(r.isError).toBeUndefined();
    expect(r.content[0]).toEqual({ type: "image", mimeType: "image/png", data: Buffer.from(PNG).toString("base64") });
    expect(r.content[1]!.type).toBe("text");
    expect(text(r)).toContain("The agent's canvas: 960 × 600 px PNG");
    expect(text(r)).toContain("Plate");
    expect(text(r)).toContain("not seen: Pin (covered)");
    expect(r.structuredContent).toMatchObject({ source: "model", width: 960, height: 600, bytes: 8, labelled: [{ body: "Plate", pixel: [480, 300] }], hidden: [{ body: "Pin", why: "covered" }] });
    expect(e.requests[0]).toMatchObject({ session: "s1", view: "iso", labels: "bodies" });
  });

  it("view takes view.render as screenshot and view.state, each for the caller's session", async () => {
    const e = fakeEndpoint();
    await callTool(tools(e), "view", { id: "view.render", params: { view: "top", width: 320, height: 200 } }, ctx("s2"));
    expect(e.requests[0]).toMatchObject({ session: "s2", view: "top", width: 320, height: 200 });
    const s = callToolResult(await callTool(tools(e), "view", { id: "view.state" }, ctx()));
    expect(e.states).toEqual([null]);
    expect(s.structuredContent).toMatchObject({ session: null });
    const bad = callToolResult(await callTool(tools(e), "view", { id: "view.spin" }, ctx()));
    expect((bad.structuredContent["error"] as { code: string }).code).toBe("BadParams");
  });

  it("turn an endpoint's failure into a refusal that says what to do", async () => {
    const failing: ViewEndpoint = { render: async () => Promise.reject(new Error("the viewport is not mounted")), state: async () => ({}), selection: async () => ({ count: 0, items: [], dialog: null }), move: async () => Promise.reject(new Error("no")), pick: async () => Promise.reject(new Error("no")), highlight: async () => Promise.reject(new Error("no")) };
    const r = callToolResult(await callTool(tools(failing), "screenshot", {}, ctx()));
    expect(r.isError).toBe(true);
    expect((r.structuredContent["error"] as { code: string; what: string }).what).toContain("the viewport is not mounted");
  });

  it("answerMcp hands the MCP session to the tools", async () => {
    const e = fakeEndpoint();
    const surface = { tools: [...nuocadTools(), ...viewTools(e)], resources: nuocadResources(), context: toolContext({ request: async () => ({}) } as never) };
    await answerMcp(surface, "tools/call", { name: "screenshot", arguments: {} }, "abc");
    await answerMcp(surface, "tools/call", { name: "screenshot", arguments: {} });
    expect(e.requests.map((r) => r.session)).toEqual(["abc", null]);
  });
});

describe("pictures through the bridge", () => {
  // With its headless runtime (the default) the bridge draws the picture itself: bridge-headless.test.ts.
  it("lists the view tools before a tab links, and answers Unavailable without a headless runtime", async () => {
    const { url } = await bridge({ headlessRuntime: false });
    const a = await agent(url);
    const names = (await a.listTools()).tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["screenshot", "view"]));
    const r = await a.callTool({ name: "screenshot", arguments: {} });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("Unavailable");
  });

  it("gives the tab each agent's MCP session, so each has a camera of its own, and the image reaches the agent", async () => {
    const { url, token } = await bridge();
    const e = fakeEndpoint();
    await tab(url, token, toolContext(await cad()), { tools: [...nuocadTools(), ...viewTools(e)] }).reach("linked");
    const one = await agent(url), two = await agent(url);
    const r = await one.callTool({ name: "screenshot", arguments: { view: "front" } });
    await two.callTool({ name: "screenshot", arguments: {} });
    expect(r.content).toEqual(expect.arrayContaining([{ type: "image", mimeType: "image/png", data: Buffer.from(PNG).toString("base64") }]));
    expect(structured(r)).toMatchObject({ source: "model", bytes: 8 });
    const [s1, s2] = e.requests.map((x) => x.session);
    expect(typeof s1).toBe("string");
    expect(typeof s2).toBe("string");
    expect(s1).not.toBe(s2);
  });

  it("takes the debug window's look from a camera of its own, untapped", async () => {
    const { bridge: b, url, token } = await bridge();
    const e = fakeEndpoint();
    await tab(url, token, toolContext(await cad()), { tools: [...nuocadTools(), ...viewTools(e)] }).reach("linked");
    await agent(url);
    const link = new URL(b.debugLink());
    const code = /code=([\w-]+)/.exec(link.hash)![1]!;
    const dt = ((await (await fetch(`${url}/debug/session`, { method: "POST", body: JSON.stringify({ code }) })).json()) as { token: string }).token;
    const look = (body: unknown, auth = dt) => fetch(`${url}/debug/look`, { method: "POST", headers: { Authorization: `Bearer ${auth}` }, body: JSON.stringify(body) });
    const r = await look({ view: "top", labels: "bodies", path: "/etc/passwd" });
    expect(r.status).toBe(200);
    const v = (await r.json()) as { result: { content: { type: string }[] } };
    expect(v.result.content[0]!.type).toBe("image");
    expect(e.requests[0]).toMatchObject({ session: DEBUG_SESSION, view: "top", labels: "bodies" });
    expect((await look({}, token)).status).toBe(401);
    const calls = (await (await fetch(`${url}/debug/transcript`, { headers: { Authorization: `Bearer ${dt}` } })).json()) as { calls: unknown[] };
    expect(calls.calls).toEqual([]);
  });
});

const TWO: SelectionAnswer = {
  count: 2,
  items: [
    { kind: "edge", label: "Plate · edge 3", body: "Plate", index: 3, ref: { step: "s4", role: "top|side:l1" } },
    { kind: "face", label: "Plate · face 0", body: "Plate", index: 0, ref: { step: "s4", role: "top" } },
  ],
  dialog: null,
};

describe("the user's selection", () => {
  const ctx = () => toolContext({ request: async () => ({}) } as never);

  it("is a block that names each item with its reference, faces before edges, and nothing when nothing is selected", () => {
    expect(selectionBlock({ count: 0, items: [], dialog: null })).toBeNull();
    const b = selectionBlock(TWO)!;
    expect(b).toMatch(/^\[Selected in NuoCAD right now: 2 item\(s\)\./);
    expect(b.indexOf("Faces:")).toBeLessThan(b.indexOf("Edges:"));
    expect(b).toContain("- Plate · face 0 {step: s4, role: top}");
    expect(b).toContain("- Plate · edge 3 {step: s4, role: top|side:l1}");
    const many = selectionBlock({ ...TWO, count: 70, dialog: "fillet" })!;
    expect(many).toContain("while the fillet dialog is open");
    expect(many).toContain("(and 68 more, not listed)");
  });

  it("rides on every reply that is no refusal, as a text block after the result", async () => {
    const e = fakeEndpoint();
    const tools = wrapTools([...nuocadTools(), ...viewTools(e)], withSelection(e));
    expect(callToolResult(await callTool(tools, "view", { id: "view.state" }, ctx())).content).toHaveLength(1);
    e.selected = TWO;
    const r = callToolResult(await callTool(tools, "view", { id: "view.state" }, ctx()));
    expect(r.content).toHaveLength(2);
    expect(r.content[1]).toMatchObject({ type: "text", text: expect.stringContaining("Selected in NuoCAD right now") });
    const refused = callToolResult(await callTool(tools, "view", { id: "view.spin" }, ctx()));
    expect(refused.content).toHaveLength(1);
  });

  it("is read with selection.get, through view or read, as JSON with the block as text", async () => {
    const e = fakeEndpoint();
    e.selected = TWO;
    const tools = wrapTools([...nuocadTools(), ...viewTools(e)], withSelection(e));
    for (const [tool, args] of [["view", { id: "selection.get" }], ["read", { id: "selection.get" }]] as const) {
      const r = callToolResult(await callTool(tools, tool, args, ctx()));
      expect(r.structuredContent).toEqual(TWO);
      expect(r.content).toHaveLength(1);
      expect(text(r)).toContain("Plate · face 0");
    }
  });

  it("is a resource, which says so when no tab is linked", async () => {
    const e = fakeEndpoint();
    e.selected = TWO;
    const [res] = viewResources(e);
    expect(res!.uri).toBe("nuocad://selection");
    expect(await res!.read("nuocad://selection", {}, ctx())).toEqual({ json: TWO });
    await expect(viewResources(null)[0]!.read("nuocad://selection", {}, ctx())).rejects.toThrow(/no tab is linked/);
  });

  it("tells a subscribed agent when the user's selection changes, through the bridge", async () => {
    const { url, token } = await bridge();
    const e = fakeEndpoint();
    const t = tab(url, token, toolContext(await cad()), { tools: wrapTools([...nuocadTools(), ...viewTools(e)], withSelection(e)), resources: [...nuocadResources(), ...viewResources(e)] });
    await t.reach("linked");
    const c = await agent(url);
    expect((await c.listResources()).resources.map((r) => r.uri)).toContain("nuocad://selection");
    const updated = new Promise<string>((r) => c.setNotificationHandler(ResourceUpdatedNotificationSchema, async (n) => r(n.params.uri)));
    await c.subscribeResource({ uri: "nuocad://selection" });
    e.selected = TWO;
    t.link.tell("selection");
    expect(await updated).toBe("nuocad://selection");
    const read = await c.readResource({ uri: "nuocad://selection" });
    expect(JSON.parse((read.contents[0] as { text: string }).text)).toEqual(TWO);
    const r = await c.callTool({ name: "get_state", arguments: {} });
    expect((r.content as { text: string }[]).at(-1)!.text).toContain("Plate · edge 3");
  });
});

describe("moving a camera", () => {
  const ctx = (session?: string) => ({ ...toolContext({ request: async () => ({}) } as never), ...(session ? { session } : {}) });

  it("moves the agent's own camera unless the user's is named, and takes a view, a camera, refs or nothing", () => {
    expect(moveRequest("view.apply", { view: "top" }, "s1")).toEqual({ session: "s1", target: "agent", to: { view: "top" }, why: null });
    expect(moveRequest("view.apply", { camera: { target: [0, 0, 0], yaw: 10, pitch: 20, distance: 90 }, target: "user", why: "showing the boss" }, null)).toMatchObject({ target: "user", to: { camera: { yaw: 10 } }, why: "showing the boss" });
    expect(moveRequest("view.fit", {}, null)).toMatchObject({ to: { fit: null } });
    expect(moveRequest("view.fit", { refs: ["Plate", { step: "s4", role: "top" }] }, null)).toMatchObject({ to: { fit: ["Plate", { step: "s4", role: "top" }] } });
    expect(moveRequest("view.home", { target: "user" }, null)).toMatchObject({ target: "user", to: { view: "home" } });
  });

  it("refuses what it cannot do, naming the argument", () => {
    for (const [id, p] of [
      ["view.apply", {}],
      ["view.apply", { view: "top", camera: { target: [0, 0, 0], yaw: 0, pitch: 0, distance: 1 } }],
      ["view.apply", { view: "sideways" }],
      ["view.apply", { view: "top", target: "everyone" }],
      ["view.fit", { refs: [] }],
      ["view.fit", { refs: "Plate" }],
      ["view.home", { view: "top" }],
      ["view.home", { why: "x".repeat(201) }],
    ] as const) {
      const r = moveRequest(id, p as Record<string, unknown>, null);
      expect("structured" in r && (r.structured as { error: { code: string } }).error.code, `${id} ${JSON.stringify(p)}`).toBe("BadParams");
    }
  });

  it("answers where the camera went, and the endpoint's refusal with its own code", async () => {
    const e = fakeEndpoint();
    const tools = viewTools(e);
    const r = callToolResult(await callTool(tools, "view", { id: "view.fit", params: { target: "user", why: "showing the plate", refs: ["Plate"] } }, ctx("s1")));
    expect(text(r)).toContain("The user's view moves");
    expect(e.moves[0]).toMatchObject({ session: "s1", target: "user", why: "showing the plate" });
    const busy = callToolResult(await callTool(tools, "view", { id: "view.home", params: { target: "user", why: "busy" } }, ctx()));
    expect(busy.isError).toBe(true);
    expect(busy.structuredContent["error"]).toMatchObject({ code: "Busy", what: "view.home: the user is moving the view right now" });
  });
});

describe("pointing", () => {
  const ctx = (session?: string) => ({ ...toolContext({ request: async () => ({}) } as never), ...(session ? { session } : {}) });

  it("picks pixels of the agent's last picture by default, of the user's view, or world rays", () => {
    expect(pickRequest({ pixels: [[480, 300]] }, "s1")).toEqual({ session: "s1", pixels: [[480, 300]], frame: "model" });
    expect(pickRequest({ pixels: [[1, 2], [3, 4]], frame: "viewport" }, null)).toMatchObject({ frame: "viewport" });
    expect(pickRequest({ rays: [{ origin: [0, 0, 100], dir: [0, 0, -1] }] }, null)).toEqual({ session: null, rays: [{ origin: [0, 0, 100], dir: [0, 0, -1] }] });
  });

  it("refuses a pick it cannot make, naming the argument", () => {
    for (const p of [
      {},
      { pixels: [[1, 2]], rays: [{ origin: [0, 0, 0], dir: [0, 0, 1] }] },
      { pixels: [] },
      { pixels: [[1]] },
      { pixels: [[1, 2]], frame: "screen" },
      { rays: [{ origin: [0, 0, 0], dir: [0, 0, 0] }] },
      { rays: [{ origin: [0, 0, 0], dir: [0, 0, 1] }], frame: "model" },
      { pixels: [[1, 2]], at: 3 },
    ]) {
      const r = pickRequest(p as Record<string, unknown>, null);
      expect("structured" in r && (r.structured as { error: { code: string } }).error.code, JSON.stringify(p)).toBe("BadParams");
    }
  });

  it("answers each pixel with what it meets and its refs, or nothing, and passes the endpoint's refusal on", async () => {
    const e = fakeEndpoint();
    const r = callToolResult(await callTool(viewTools(e), "view", { id: "view.pick", params: { pixels: [[480, 300], [0, 0]] } }, ctx("s1")));
    expect(e.picks[0]).toMatchObject({ session: "s1", frame: "model" });
    expect(text(r)).toContain("0: Plate face {step: s1, role: top}, edge {step: s1, role: top_edge, index: 1}");
    expect(text(r)).toContain("1: nothing");
    expect((r.structuredContent["hits"] as unknown[])[1]).toBeNull();
    const fresh = callToolResult(await callTool(viewTools(e), "view", { id: "view.pick", params: { pixels: [[1, 1]] } }, ctx("fresh")));
    expect(fresh.isError).toBe(true);
    expect(fresh.structuredContent["error"]).toMatchObject({ code: "Disabled", recovery: "take a screenshot first" });
  });

  it("says that the refs were looked up in a replay's step", async () => {
    // Without it the agent takes a face of the design for one that is gone.
    const e: ViewEndpoint = { ...fakeEndpoint(), highlight: async (refs) => ({ lit: 1, missing: refs!.slice(1), replaying: true }) };
    const r = callToolResult(await callTool(viewTools(e), "view", { id: "view.highlight", params: { refs: ["Plate", { step: "s9", role: "top" }] } }, ctx()));
    expect(text(r)).toBe('Lit 1 for the user; not found: {"step":"s9","role":"top"}. The app plays a replay, and the refs were looked up in the step it shows: light them again when it has ended.');
    expect(r.structuredContent).toMatchObject({ lit: 1, replaying: true });
  });

  it("lights refs with a note, says which it did not find, and clears", async () => {
    const e = fakeEndpoint();
    const tools = viewTools(e);
    const r = callToolResult(await callTool(tools, "view", { id: "view.highlight", params: { refs: ["Plate", { step: "s9", role: "top" }], note: "this face" } }, ctx()));
    expect(text(r)).toBe('Lit 1 for the user; not found: {"step":"s9","role":"top"}.');
    const c = callToolResult(await callTool(tools, "view", { id: "view.highlight", params: { clear: true } }, ctx()));
    expect(text(c)).toBe("Cleared.");
    expect(e.lit).toEqual([["Plate", { step: "s9", role: "top" }], null]);
    for (const p of [{}, { refs: [] }, { refs: ["Plate"], note: 3 }, { clear: true, refs: ["Plate"] }, { refs: ["Plate"], colour: "red" }]) {
      const bad = callToolResult(await callTool(tools, "view", { id: "view.highlight", params: p }, ctx()));
      expect((bad.structuredContent["error"] as { code: string }).code, JSON.stringify(p)).toBe("BadParams");
    }
  });
});

describe("labels on a picture", () => {
  it("takes bodies, faces, edges or sketch on the agent's canvas", () => {
    for (const labels of ["bodies", "faces", "edges", "sketch", "none"]) expect(renderRequest({ labels }, null)).toMatchObject({ labels });
    expect("structured" in renderRequest({ labels: "faces", source: "viewport" }, null)).toBe(true);
  });

  it("answers a table that turns each tag into its ref, and says what got no label", () => {
    const r = renderResult({
      png: PNG,
      width: 960,
      height: 600,
      source: "model",
      camera: { target: [0, 0, 0], yaw: -45, pitch: 35.3, distance: 200 },
      renderer: "webgl",
      labelled: [
        { label: "F1", kind: "face", body: "Plate", index: 3, ref: { step: "s4", role: "top" }, pixel: [480, 300] },
        { label: "l1", kind: "sketch_curve", ref: { sketch: "s9", id: "l1" }, pixel: [100, 50] },
      ],
      unlabelled: [{ kind: "face", body: "Plate", index: 5, ref: null }],
      more: 7,
      hidden: [],
    });
    expect(r.structured).toMatchObject({ labelled: [{ label: "F1", ref: { step: "s4", role: "top" } }, { label: "l1" }], more: 7 });
    expect(r.text).toContain("Plate face {step: s4, role: top}"); // the ref, not the display index
    expect(r.text).toContain("sketch s9 curve l1");
    expect(r.text).toContain("unlabelled (no room): Plate face 5"); // no ref: the index
    expect(r.text).toContain(`7 more seen, past the ${MAX_LABELS} labels`);
  });
});

describe("whether the user sees what a change made", () => {
  const ctx = () => toolContext({ request: async () => ({}) } as never);
  /** A tool that answers `structured`, with the annotations of a change (or of a read). */
  const tool = (structured: unknown, readOnly = false, isError = false) =>
    defineTool({ name: readOnly ? "look" : "change", description: "", inputSchema: { type: "object" }, annotations: { readOnlyHint: readOnly, destructiveHint: false, openWorldHint: false }, handler: async () => ({ structured, text: "done", ...(isError ? { isError } : {}) }) });
  const endpoint = (u: UserView | null) => {
    const asked: number[] = [];
    return { asked, e: { ...({} as ViewEndpoint), watch: () => ({ userView: async (rev: number) => (asked.push(rev), u) }) } };
  };

  it("adds userView to a change's reply, and a note when something it made is out of sight", async () => {
    const { asked, e } = endpoint({ visible: 1, outside: 1, hidden: 0 });
    const r = await callTool(wrapTools([tool({ revision: 7 })], withUserView(e)), "change", {}, ctx());
    expect(asked).toEqual([7]);
    expect(r.structured).toEqual({ revision: 7, userView: { visible: 1, outside: 1, hidden: 0 } });
    expect(r.notes).toEqual([userViewNote({ visible: 1, outside: 1, hidden: 0 })]);
    expect(r.notes![0]).toContain("of the 2 bodies this change made or changed, 1 outside it, 1 in sight");
  });

  it("says nothing more when all is in sight, nothing changed, or the tab did not catch up", async () => {
    for (const u of [{ visible: 2, outside: 0, hidden: 0 }, { visible: 0, outside: 0, hidden: 0 }, null]) {
      const r = await callTool(wrapTools([tool({ revision: 3 })], withUserView(endpoint(u).e)), "change", {}, ctx());
      expect(r.notes).toBeUndefined();
      expect("userView" in (r.structured as object)).toBe(u !== null && u.visible > 0);
    }
  });

  it("leaves reads, refusals and replies without a revision alone", async () => {
    for (const [t, name] of [[tool({ revision: 3 }, true), "look"], [tool({ revision: 3 }, false, true), "change"], [tool({ value: 1 }), "change"]] as const) {
      const { asked, e } = endpoint({ visible: 0, outside: 1, hidden: 0 });
      const r = await callTool(wrapTools([t], withUserView(e)), name, {}, ctx());
      expect(r.notes).toBeUndefined();
      expect(asked).toEqual([]);
    }
  });
});
