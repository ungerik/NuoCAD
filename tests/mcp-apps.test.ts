// MCP Apps (docs/plans/2026-12-18-agent-views.md, step V11): `_meta` on tools and resources passed through every layer
// (the value layer, the SDK server, nuocad-mcp's auto front, the bridge's relay), the app-only scene tool listed
// to every client, the live 3D view's HTML served as an MCP App resource, the scene as design_scene
// answers it (meshes that decode, refs as the picks name them, a key that holds until the design changes), and what
// view.highlight lights in a runtime with no tab, resolved as the app's marks resolve it.

import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { APP_MIME, appOnly, modelTools, uiMeta } from "../src/mcp/apps.js";
import { float32Of, followPicks, holdPick, pickBody, pickCurve, pickedKey, picksOf, pickPart, repick, resolveInScene, togglePick, uint32Of, type HeldPick, type Picked, type SceneAnswer, type SceneBody, type ScenePayload, type SceneRef } from "../src/mcp/app/scene.js";
import { viewerResource } from "../src/mcp/app/resource.js";
import { contextOf, MAX_LISTED } from "../src/mcp/app/viewer/context.js";
import { toolContext, type ToolContext } from "../src/mcp/context.js";
import { answerMcp } from "../src/mcp/dispatch.js";
import { defineResource } from "../src/mcp/resources.js";
import { createServer } from "../src/mcp/server.js";
import { callTool, defineTool, listTools, wrapTools, type ToolResult } from "../src/mcp/tool.js";
import { nuocadTools } from "../src/mcp/tools.js";
import { SCENE_TOOL, SHOW_TOOL, VIEWER_URI, viewTools } from "../src/mcp/view.js";
import { createAutoServer, headlessUpstream } from "../src/mcp/auto.js";
import { recordCalls } from "../src/runtime/record.js";
import { CadRuntime } from "../src/runtime/runtime.js";
import type { Snapshot } from "../src/runtime/protocol.js";
import { lightRefs } from "../src/view/answers.js";
import { headlessViewEndpoint, snapshotOf } from "../src/view/headless.js";
import type { Built, BuiltBody } from "../src/view/names.js";
import { resolveRef } from "../src/view/refs.js";
import { sceneOfSnapshot } from "../src/view/scene.js";
import { sceneAnswer, sceneKey, scenePayload } from "../src/view/scenePayload.js";
import { agent, bridge, cleanUp, structured, tab, text } from "./bridge-support.js";
import { driven, kernel, solver } from "./support.js";

afterEach(cleanUp);

/** A plate, a pin beside it and a guide line (the design tests/headless-view.test.ts draws). */
let log: string;
beforeAll(() => {
  const r = recordCalls(kernel, solver, {
    description: "plate, pin and a guide line",
    calls: [
      { intent: "plate sketch", call: { op: "sketch.create", params: { plane: "XY" } } },
      { intent: "plate outline", call: { op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } } },
      { intent: "finish", call: { op: "sketch.finish", params: {} } },
      { intent: "plate", call: { op: "solid.extrude", params: { distance: 12, name: "Plate" } } },
      { intent: "pin sketch", call: { op: "sketch.create", params: { plane: "XY" } } },
      { intent: "pin outline", call: { op: "sketch.edit", command: "sketch.circle.center", params: { center: [60, 15], radius: 6 } } },
      { intent: "finish", call: { op: "sketch.finish", params: {} } },
      { intent: "pin", call: { op: "solid.extrude", params: { distance: 30, name: "Pin" } } },
      { intent: "guide sketch", call: { op: "sketch.create", params: { plane: "XY" } } },
      { intent: "guide line", call: { op: "sketch.edit", command: "sketch.line", params: { points: [[-20, -10], [80, -10]] } } },
      { intent: "finish", call: { op: "sketch.finish", params: {} } },
    ],
  });
  if (!r.ok) throw new Error(r.what);
  log = r.log;
});

/** A runtime holding the design, its context, and the view tools over a headless endpoint (as nuocad-mcp serves them). */
function served() {
  const runtime = new CadRuntime(kernel, solver);
  const opened = runtime.handle({ kind: "open", log });
  if (opened.kind !== "opened" || !opened.ok) throw new Error("the design did not open");
  const ctx = toolContext(runtime);
  const snapshot = () => snapshotOf(ctx);
  const endpoint = headlessViewEndpoint(snapshot);
  const tools = viewTools(endpoint);
  const call = (name: string, args: Record<string, unknown>) => callTool(tools, name, args, ctx);
  return { ctx, endpoint, tools, call, snapshot };
}

/** A design with one component, a housing 20 × 20 × 10, active as it was made, and what a test does to it. */
async function motor() {
  const ops = new CadRuntime(kernel, solver);
  ops.handle({ kind: "new" });
  const ctx = toolContext(ops);
  const { run, mutate } = driven(ctx);
  const snapshot = () => snapshotOf(ctx);
  const component = await run("component.create", { name: "Motor" });
  await run("sketch.create", { plane: "XY" });
  await run("sketch.rectangle.two_point", { p0: [0, 0], p1: [20, 20] });
  await run("sketch.finish", {});
  await run("solid.extrude", { distance: 10, name: "Housing" });
  const scene = async () => sceneAnswer(sceneOfSnapshot(await snapshot()), null, null, "headless").scene!;
  return { component, run, mutate, snapshot, scene };
}

const code = (r: ToolResult) => (r.structured as { error?: { code: string } }).error?.code;

describe("MCP Apps metadata", () => {
  it("reads who may call a tool", () => {
    expect(appOnly(uiMeta({ visibility: ["app"] }))).toBe(true);
    expect(appOnly(uiMeta({ visibility: ["model", "app"] }))).toBe(false);
    expect(appOnly(uiMeta({ resourceUri: VIEWER_URI }))).toBe(false);
    expect(appOnly(undefined)).toBe(false);
    const list = [{ name: "a" }, { name: "b", _meta: uiMeta({ visibility: ["app"] }) }, { name: "c", _meta: uiMeta({ resourceUri: VIEWER_URI }) }];
    expect(modelTools(list).map((t) => t.name)).toEqual(["a", "c"]);
  });

  it("lists a tool's _meta as given, through wrappers, the app-only tools' too", async () => {
    const tool = defineTool({ name: "t", description: "d", inputSchema: { type: "object" }, annotations: { readOnlyHint: true }, _meta: { ui: { resourceUri: "ui://x/y.html" }, other: 1 }, handler: async () => ({ structured: {}, text: "" }) });
    const only = defineTool({ name: "o", description: "d", inputSchema: { type: "object" }, annotations: { readOnlyHint: true }, _meta: uiMeta({ visibility: ["app"] }), handler: async () => ({ structured: {}, text: "" }) });
    const plain = defineTool({ name: "p", description: "d", inputSchema: { type: "object" }, annotations: {}, handler: async () => ({ structured: {}, text: "" }) });
    const tools = wrapTools([tool, only, plain], async (c, next) => next(c));
    const ctx = { commands: async () => [] } as unknown as ToolContext;
    const all = await listTools(tools, ctx);
    expect(all.map((t) => t.name)).toEqual(["t", "o", "p"]);
    expect(all[0]!._meta).toEqual({ ui: { resourceUri: "ui://x/y.html" }, other: 1 });
    expect("_meta" in all[2]!).toBe(false);
    // The listed _meta is a copy: changing it changes no other list.
    (all[0]!._meta!["ui"] as Record<string, unknown>)["resourceUri"] = "changed";
    expect((await listTools(tools, ctx))[0]!._meta).toEqual({ ui: { resourceUri: "ui://x/y.html" }, other: 1 });
  });

  it("lists and reads a resource's _meta, and a resource without one as before", async () => {
    const app = defineResource({ uri: "ui://x/app.html", name: "app", mimeType: APP_MIME, _meta: { ui: { csp: { connectDomains: [] }, prefersBorder: true } }, read: async () => "<html></html>" });
    const plain = defineResource({ uri: "nuocad://x", name: "x", mimeType: "application/json", read: async () => ({ json: { a: 1 } }) });
    const surface = { tools: [], resources: [app, plain], context: {} as ToolContext };
    const list = (await answerMcp(surface, "resources/list", {})) as { resources: Record<string, unknown>[] };
    expect(list.resources[0]).toEqual({ uri: "ui://x/app.html", name: "app", mimeType: APP_MIME, _meta: { ui: { csp: { connectDomains: [] }, prefersBorder: true } } });
    expect(list.resources[1]).toEqual({ uri: "nuocad://x", name: "x", mimeType: "application/json" });
    const read = (await answerMcp(surface, "resources/read", { uri: "ui://x/app.html" })) as { contents: Record<string, unknown>[] };
    expect(read.contents[0]).toEqual({ uri: "ui://x/app.html", mimeType: APP_MIME, text: "<html></html>", _meta: { ui: { csp: { connectDomains: [] }, prefersBorder: true } } });
    const json = (await answerMcp(surface, "resources/read", { uri: "nuocad://x" })) as { contents: Record<string, unknown>[] };
    expect(json.contents[0]).toEqual({ uri: "nuocad://x", mimeType: "application/json", text: JSON.stringify({ a: 1 }, null, 2) });
  });
});

describe("the live 3D view's tools", () => {
  it("are read-only, show_design naming the view and design_scene for the app alone", () => {
    const tools = viewTools(null);
    const show = tools.find((t) => t.name === SHOW_TOOL)!;
    const scene = tools.find((t) => t.name === SCENE_TOOL)!;
    expect(show._meta).toEqual({ ui: { resourceUri: VIEWER_URI } });
    expect(scene._meta).toEqual({ ui: { resourceUri: VIEWER_URI, visibility: ["app"] } });
    for (const t of [show, scene]) expect(t.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false, openWorldHint: false });
  });

  it("show_design answers a short text a client without apps shows, and refuses wrong arguments", async () => {
    const { call } = served();
    const r = await call(SHOW_TOOL, { view: "top", refs: ["Plate"] });
    expect(r.isError).toBeUndefined();
    expect(r.structured).toMatchObject({ viewer: VIEWER_URI, bodies: ["Plate", "Pin"], view: "top", refs: ["Plate"] });
    expect(r.text).toContain("live 3D view");
    expect(r.text).toContain("take a screenshot");
    expect(r.text.length).toBeLessThan(800);
    expect(code(await call(SHOW_TOOL, { view: "sideways" }))).toBe("BadParams");
    expect(code(await call(SHOW_TOOL, { refs: [] }))).toBe("BadParams");
    expect(code(await call(SHOW_TOOL, { zoom: 2 }))).toBe("BadParams");
    // A ref the view cannot frame is named, so the agent does not take it for shown.
    expect(r.structured).not.toHaveProperty("missing");
    const some = await call(SHOW_TOOL, { refs: ["Plate", { step: "nope", role: "top" }] });
    expect(some.structured).toMatchObject({ missing: [{ step: "nope", role: "top" }] });
    expect(some.text).toContain('Not framed, since the view shows nothing by these refs: {"step":"nope","role":"top"}');
  });

  it("show_design says that the app is behind, rather than that a ref names nothing, until the app shows the change", async () => {
    const { ctx, endpoint, snapshot } = served();
    const { revision } = (await snapshot()).state;
    /** The reply while the tab shows a design without the pin, at the revision `shows`. */
    const show = (shows: number, more: Partial<SceneAnswer> = {}) => {
      const scene = async () => {
        const s = await snapshot(), bodies = s.bodies.filter((b) => b.name !== "Pin");
        return { ...sceneAnswer(sceneOfSnapshot({ ...s, bodies, state: { ...s.state, revision: shows } }), null, null, "tab"), ...more };
      };
      return callTool(viewTools({ ...endpoint, scene }), SHOW_TOOL, { refs: ["Pin"] }, ctx);
    };
    const r = await show(revision - 1);
    expect(r.structured).toMatchObject({ revision, shows_revision: revision - 1, refs: ["Pin"] });
    expect(r.structured).not.toHaveProperty("missing");
    expect(r.text).toContain(`The app shows revision ${revision - 1}, an earlier one, now`);
    // A replay of another file may show a higher revision than the design has.
    const replayed = await show(revision + 5, { replaying: true });
    expect(replayed.structured).toMatchObject({ revision, shows_revision: revision + 5 });
    expect(replayed.structured).not.toHaveProperty("missing");
    expect(replayed.text).toContain("The app plays a replay now");
    expect((await show(revision)).structured).toMatchObject({ missing: ["Pin"] });
    expect((await callTool(viewTools(endpoint), SHOW_TOOL, { refs: ["Pin"] }, ctx)).structured).not.toHaveProperty("shows_revision");
  });

  it("design_scene answers the scene with meshes that decode and refs as picks name them, then only the key while it holds", async () => {
    const { call, snapshot } = served();
    const first = await call(SCENE_TOOL, {});
    expect(first.isError).toBeUndefined();
    // The text a model would see if it called the tool anyway is a line, not the meshes.
    expect(first.text.length).toBeLessThan(200);
    const a = first.structured as SceneAnswer;
    expect(a.where).toBe("headless");
    expect(a.scene!.bodies.map((b) => b.name)).toEqual(["Plate", "Pin"]);
    const snap = await snapshot();
    for (const b of a.scene!.bodies) {
      const view = snap.bodies.find((x) => x.name === b.name)!;
      const mesh = snap.meshes[view.meshId]!;
      const m = a.scene!.meshes[b.meshId]!;
      expect(Array.from(float32Of(m.positions))).toEqual(Array.from(mesh.positions));
      expect(Array.from(uint32Of(m.indices))).toEqual(Array.from(mesh.indices));
      expect(float32Of(m.normals).length).toBe(mesh.normals.length);
      expect(float32Of(m.lines).length).toBe(mesh.lines.length);
      expect(m.faces).toEqual(mesh.faces.map((f) => [f.start, f.count]));
      expect(b.faces.map((f) => f.ref)).toEqual(view.faces.map((p) => (p.ref ? { step: p.ref.step, ...(p.ref.role !== undefined ? { role: p.ref.role } : {}), ...(p.ref.index !== undefined ? { index: p.ref.index } : {}) } : null)));
      expect(b.color).toMatch(/^#[0-9a-f]{6}$/i);
    }
    // The guide line is the one sketch the viewport shows (the two extruded sketches are consumed).
    expect(a.scene!.sketches).toHaveLength(1);
    expect(a.scene!.sketches[0]!.curves[0]!.points[0]).toEqual([-20, -10, 0]);
    expect(a.scene!.bounds).not.toBeNull();
    const again = (await call(SCENE_TOOL, { since: a.key })).structured as SceneAnswer;
    expect(again.key).toBe(a.key);
    expect(again.scene).toBeNull();
    expect(code(await call(SCENE_TOOL, { since: 3 }))).toBe("BadParams");
  });

  it("design_scene gives each body and face its own look, and a new look moves the key", async () => {
    const { call, ctx } = served();
    const a = (await call(SCENE_TOOL, {})).structured as SceneAnswer;
    const assign = async (params: Record<string, unknown>) => {
      await ctx.state(); // the revision the change is decided on
      const r = await ctx.execute("appearance.assign", params, ctx.meta("a look"));
      expect(r.ok ? null : r.error).toBeNull();
    };
    await assign({ bodies: ["Pin"], color: [255, 0, 0], opacity: 0.5 });
    await assign({ faces: [[20, 15, 12]], color: [0, 0, 255] }); // the plate's top
    const b = (await call(SCENE_TOOL, { since: a.key })).structured as SceneAnswer;
    const [plate, pin] = ["Plate", "Pin"].map((name) => b.scene!.bodies.find((x) => x.name === name)!);
    expect(pin).toMatchObject({ color: "#ff0000", opacity: 0.5 });
    expect(pin).not.toHaveProperty("faceLooks");
    expect(plate).toMatchObject({ color: a.scene!.bodies.find((x) => x.name === "Plate")!.color, opacity: 1 });
    expect(plate!.faceLooks).toEqual([[plate!.faces.findIndex((f) => f.ref?.role === "top"), "#0000ff", 1]]);
  });

  it("design_scene lists a component placed twice at both places, and a ref names it once", async () => {
    const { run, snapshot } = await motor();
    await run("component.activate", { component: "root" });
    await run("occurrence.copy", { component: "Motor", translate: [0, 50, 0] });
    const s = sceneOfSnapshot(await snapshot()), scene = sceneAnswer(s, null, null, "headless").scene!;
    expect(scene.bodies.map((b) => [b.maker === scene.bodies[0]!.maker, b.placement, b.place])).toEqual([[true, undefined, "Motor:1"], [true, 1, "Motor:2"]]);
    // Each place has a mesh where it stands.
    const lowest = scene.bodies.map((b) => Math.min(...Array.from(float32Of(scene.meshes[b.meshId]!.positions)).filter((_, i) => i % 3 === 1)));
    expect(lowest).toEqual([0, 50]);
    const top = scene.bodies[0]!.faces.find((f) => f.ref?.role === "top")!.ref;
    expect(resolveInScene(top, scene)).toHaveLength(1);
    expect(resolveInScene(top, scene)).toEqual(resolveRef(top, s));
  });

  it("design_scene asks for no snapshot while nothing it draws changed, and sends the meshes a change left alone as they were", async () => {
    const runtime = new CadRuntime(kernel, solver), ctx = toolContext(runtime), { run, mutate } = driven(ctx);
    runtime.handle({ kind: "open", log });
    let built = 0;
    const endpoint = headlessViewEndpoint(() => (built++, snapshotOf(ctx)), { drawn: () => runtime.drawnKey });
    let since: string | null = null;
    /** One poll as the view makes it: the scene it was sent, if any, and how many snapshots that took. */
    const poll = async () => {
      const before = built, a = await endpoint.scene!(since);
      since = a.key;
      return { scene: a.scene, asked: built - before };
    };
    const first = (await poll()).scene!;
    expect(await poll()).toEqual({ scene: null, asked: 0 });
    await run("sketch.create", { plane: "XY" });
    const next = await poll();
    expect(next.asked).toBe(1);
    const [plate] = first.bodies;
    expect(next.scene!.meshes[plate!.meshId]).toBe(first.meshes[plate!.meshId]);
    await run("sketch.rectangle.two_point", { p0: [100, 0], p1: [120, 20] });
    await run("sketch.finish", {});
    await run("solid.extrude", { distance: 5, name: "Third", operation: "new" });
    expect((await poll()).scene!.bodies.map((b) => b.name)).toEqual(["Plate", "Pin", "Third"]);
    await mutate({ op: "undo" });
    expect((await poll()).scene!.bodies.map((b) => b.name)).toEqual(["Plate", "Pin"]);
    // The active component is no revision, and decides which sketches and places are drawn.
    await run("component.create", { name: "Motor" });
    await poll();
    const { revision } = runtime.ops;
    await run("component.activate", { component: "root" });
    expect(runtime.ops.revision).toBe(revision);
    expect((await poll()).asked).toBe(1);
    runtime.handle({ kind: "new" });
    expect((await poll()).scene!.bodies).toEqual([]);
    expect(await poll()).toEqual({ scene: null, asked: 0 });
  });

  it("design_scene follows the view's active component while another client of the runtime works in the root", async () => {
    const runtime = new CadRuntime(kernel, solver);
    runtime.handle({ kind: "new" });
    const ctx = toolContext(runtime), other = toolContext(runtime), { run } = driven(ctx);
    await run("component.create", { name: "Motor" });
    await run("sketch.create", { plane: "XY" });
    await run("sketch.rectangle.two_point", { p0: [0, 0], p1: [20, 20] });
    await run("sketch.finish", {});
    await run("component.activate", { component: "root" });
    await run("occurrence.copy", { component: "Motor", translate: [0, 50, 0] });
    const [first, second] = (await snapshotOf(ctx)).state.occurrences!.map((o) => o.id);
    const endpoint = headlessViewEndpoint(() => snapshotOf(ctx), { drawn: () => runtime.drawnKey });
    /** The lowest y of the sketch, which is drawn at the active place of its component. */
    const lowest = async () => Math.min(...(await endpoint.scene!(null)).scene!.sketches.flatMap((k) => k.curves.flatMap((c) => c.points.map((p) => p[1]))));
    for (const [occurrence, y] of [[first, 0], [second, 50], [first, 0]] as const) {
      await run("component.activate", { component: "Motor", occurrence });
      await other.request({ kind: "state" }); // leaves the document at the other client's component, the root
      expect(await lowest()).toBe(y);
    }
  });

  it("holds of the design a pick was made in the body it is on alone", async () => {
    const { snapshot } = served();
    const scene = scenePayload(sceneOfSnapshot(await snapshot())), [plate, pin] = scene.bodies;
    const held = holdPick(pickPart(pin!, "face", 0), scene);
    expect(held.from.bodies).toEqual([pin]);
    expect(Object.keys(held.from.meshes)).toEqual([pin!.meshId]);
    expect(held.from.sketches).toEqual([]);
    expect(holdPick(pickCurve(scene.sketches[0]!, scene.sketches[0]!.curves[0]!.id), scene).from).toMatchObject({ bodies: [], meshes: {}, sketches: [scene.sketches[0]] });
    expect(plate!.meshId).not.toBe(pin!.meshId);
  });

  it("design_scene's key moves when the design changes", async () => {
    const { call, ctx } = served();
    const a = (await call(SCENE_TOOL, {})).structured as SceneAnswer;
    await ctx.state(); // the revision the change is decided on
    const r = await ctx.execute("sketch.create", { plane: "XY" }, ctx.meta("a sketch for the test"));
    expect(r.ok ? null : r.error).toBeNull();
    const b = (await call(SCENE_TOOL, { since: a.key })).structured as SceneAnswer;
    expect(b.key).not.toBe(a.key);
    expect(b.revision).toBeGreaterThan(a.revision);
    expect(b.scene).not.toBeNull();
  });

  it("looks up what is lit once for each state of the design, not on every poll", async () => {
    const { ctx } = served();
    const scene = async () => sceneOfSnapshot(await snapshotOf(ctx));
    const s = await scene(), body = s.snapshot!.bodies[0]!.name;
    let reads = 0;
    const marks = { get refs() { return (reads++, [body]); }, note: "here" };
    const first = sceneAnswer(s, marks, null, "headless"), once = reads;
    expect(first.marks).toMatchObject({ note: "here", found: [{ kind: "body", body }] });
    expect(sceneAnswer(await scene(), marks, first.key, "headless")).toEqual({ ...first, scene: null });
    expect(reads).toBe(once);
    await ctx.state(); // the revision the change is decided on
    const r = await ctx.execute("sketch.create", { plane: "XY" }, ctx.meta("a change for the test"));
    expect(r.ok ? null : r.error).toBeNull();
    expect(sceneAnswer(await scene(), marks, first.key, "headless").marks).toEqual(first.marks);
    expect(reads).toBeGreaterThan(once);
  });

  it("design_scene keeps the finished sketches while another is open, as the viewport does", async () => {
    const { call, ctx } = served();
    const guide = ((await call(SCENE_TOOL, {})).structured as SceneAnswer).scene!.sketches[0]!;
    await ctx.state(); // the revision the change is decided on
    const r = await ctx.execute("sketch.create", { plane: "XY" }, ctx.meta("a sketch beside the guide line"));
    expect(r.ok ? null : r.error).toBeNull();
    const { sketches } = ((await call(SCENE_TOOL, {})).structured as SceneAnswer).scene!;
    expect(sketches.map((k) => [k.step === guide.step, k.open])).toEqual([[true, false], [false, true]]);
  });

  it("finds a ref in the scene as view.fit finds it in the design", async () => {
    const { call, ctx, snapshot } = served();
    await ctx.state(); // the revision the change is decided on
    const made = await ctx.execute("construct.plane.offset", { base: "XY", offset: 40 }, ctx.meta("a plane above"));
    expect(made.ok ? null : made.error).toBeNull();
    const scene = ((await call(SCENE_TOOL, {})).structured as SceneAnswer).scene!;
    const snap = await snapshot(), s = sceneOfSnapshot(snap);
    const plane = snap.planes![0]!, plate = snap.bodies.find((b) => b.name === "Plate")!;
    const refs = ["Plate", "nope", { body: "Pin" }, plate.faces[0]!.ref, { edge: plate.edges[0]!.ref }, { edge: plate.faces[0]!.ref }, plate.vertices![0]!.ref, { sketch: scene.sketches[0]!.step }, plane.id, plane.name, { plane: plane.name }, { step: plane.id, role: "plane" }, null, 3];
    for (const ref of refs) expect(resolveInScene(ref, scene), JSON.stringify(ref)).toEqual(resolveRef(ref, s));
    expect(resolveInScene({ step: plane.id, role: "plane" }, scene)).toEqual([{ kind: "cplane", step: plane.id }]);
    // A plane that has a body's name: {plane} asks for the plane, the bare name for the body.
    const planes = [{ ...plane, name: "Plate" }], twin = sceneOfSnapshot({ ...snap, planes }), drawn = scenePayload(twin);
    expect(resolveInScene({ plane: "Plate" }, drawn)).toEqual([{ kind: "cplane", step: plane.id }]);
    for (const ref of [{ plane: "Plate" }, "Plate", { body: "Plate" }]) expect(resolveInScene(ref, drawn), JSON.stringify(ref)).toEqual(resolveRef(ref, twin));
  });

  it("leaves out the bodies whose meshes do not fit in one answer, the largest first, and names them", async () => {
    const { snapshot, ctx } = served();
    const snap = await snapshot(), s = sceneOfSnapshot(snap);
    const whole = scenePayload(s);
    expect(whole).not.toHaveProperty("omitted");
    const [plate, pin] = ["Plate", "Pin"].map((name) => snap.bodies.find((b) => b.name === name)!.meshId);
    // The pin is round: its mesh is many times the plate's.
    const chars = (id: string) => JSON.stringify(whole.meshes[id]).length;
    expect(chars(pin!)).toBeGreaterThan(5 * chars(plate!));
    const some = scenePayload(s, chars(pin!) / 2);
    expect(some.bodies.map((b) => b.name)).toEqual(["Plate"]);
    expect(Object.keys(some.meshes)).toEqual([plate]);
    expect(some.omitted).toEqual(["Pin"]);
    expect(some.bounds).toEqual(whole.bounds);
    const none = scenePayload(s, 0);
    expect(none).toMatchObject({ bodies: [], sketches: [], usedSketches: [] });
    expect(none.omitted).toEqual(["Plate", "Pin", ...[...whole.sketches, ...whole.usedSketches].map((k) => `sketch ${k.step}`)]);

    // A scan of a million triangles: the answer stays below what a client takes, and the agent is told what it lacks.
    const mesh = snap.meshes[pin!]!;
    const scan = { ...snap, meshes: { ...snap.meshes, [pin!]: { ...mesh, positions: new Float32Array(1.5e6), normals: new Float32Array(1.5e6), indices: new Uint32Array(3e6) } } };
    const tools = viewTools(headlessViewEndpoint(async () => scan));
    const a = (await callTool(tools, SCENE_TOOL, {}, ctx)).structured as SceneAnswer;
    expect(a.scene).toMatchObject({ omitted: ["Pin"] });
    expect(JSON.stringify(a).length).toBeLessThan(10_485_760);
    const shown = await callTool(tools, SHOW_TOOL, { refs: ["Pin"] }, ctx);
    expect(shown.structured).toMatchObject({ omitted: ["Pin"], missing: ["Pin"] });
    expect(shown.text).toContain("too large for the view: Pin");
  });

  it("leaves out the sketches that do not fit, those a feature used up first, and names them", async () => {
    const { snapshot } = served();
    const s = sceneOfSnapshot(await snapshot()), whole = scenePayload(s);
    const guide = whole.sketches[0]!, size = JSON.stringify([whole.planes, whole.built]).length + JSON.stringify(guide).length;
    // Room for the guide line alone: the used-up sketches, which show only when the agent lights them, wait for the rest.
    const some = scenePayload(s, size);
    expect(some.sketches).toEqual([guide]);
    expect(some.usedSketches).toEqual([]);
    // What a body too large leaves free still takes the small ones.
    const pin = s.snapshot!.bodies.find((b) => b.name === "Pin")!.meshId;
    const beside = scenePayload(s, JSON.stringify(whole).length - JSON.stringify(whole.meshes[pin]).length / 2);
    expect(beside.omitted).toEqual(["Pin"]);
    expect(beside.usedSketches).toEqual(whole.usedSketches);

    // Eight sketches of 400 circles each are 12 million characters of points, with no body at all.
    const [k] = s.snapshot!.sketches.filter((x) => x.curves.some((c) => c.type === "circle"));
    const circle = k!.curves.find((c) => c.type === "circle")!;
    const sketches = Array.from({ length: 8 }, (_, i) => ({ ...k!, stepId: `big${i}`, curves: Array.from({ length: 400 }, (_, j) => ({ ...circle, id: `c${j}` })) }));
    const a = sceneAnswer({ ...s, snapshot: { ...s.snapshot!, bodies: [], sketches, steps: [] } }, null, null, "tab");
    expect(JSON.stringify(a).length).toBeLessThan(10_485_760);
    expect(a.scene!.sketches.length).toBeGreaterThan(3);
    expect(a.scene!.sketches.length + a.scene!.omitted!.length).toBe(8);
    expect(a.scene!.omitted![0]).toMatch(/^sketch big\d$/);
  });

  it("measures the faces' refs and labels, which may outweigh the mesh", async () => {
    const { snapshot } = served();
    const s = sceneOfSnapshot(await snapshot()), whole = scenePayload(s), plate = whole.bodies[0]!, size = JSON.stringify(whole).length;
    // The plate as a mesh import with one face per triangle has it: a long name in the label of each of 27,000 faces.
    const name = "Bracket".repeat(26);
    const faces = Array.from({ length: 27_000 }, (_, i) => ({ ref: null, label: `${name} · face ${i + 1}` }));
    const many = { ...s, snapshot: { ...s.snapshot!, bodies: s.snapshot!.bodies.map((b) => (b.name === plate.name ? { ...b, name, faces } : b)) } } as unknown as typeof s;
    // Within the limit it is drawn, and the answer is no longer than its measure; past it the body is left out.
    const fits = scenePayload(many, 7_000_000);
    expect(fits.bodies[0]!.faces).toHaveLength(27_000);
    expect(JSON.stringify(fits).length).toBeLessThan(7_000_000 + size);
    const less = scenePayload(many, 5_000_000);
    expect(less.omitted).toEqual([name]);
    expect(JSON.stringify(less).length).toBeLessThan(5_000_000);
  });

  it("leaves the names of older steps' pieces out before a body, once they take much of the room, and follows nothing through those", async () => {
    const { snapshot } = served();
    const s = sceneOfSnapshot(await snapshot()), whole = scenePayload(s);
    const top = whole.bodies[0]!.faces.find((f) => f.ref?.role === "top")!.ref!;
    // The plate came of eighty steps that each cut 1,500 pieces, as a grid of slots does.
    const maker = top.step, was = Object.fromEntries(Array.from({ length: 1500 }, (_, i) => [`${maker}:side:l1#${i + 2}`, `${maker}:side:l1`] as const));
    const old: Built = Object.fromEntries(Array.from({ length: 80 }, (_, i) => [`cut${i}`, [{ maker, from: i ? [{ step: `cut${i - 1}`, maker }] : [], was }]] as const));
    const heavy = { ...s, snapshot: { ...s.snapshot!, built: { ...old, ...s.snapshot!.built, [maker]: [{ maker, from: [{ step: "cut79", maker }] }] } } };
    const scene = scenePayload(heavy, 4_000_000);
    expect(JSON.stringify(heavy.snapshot.built).length).toBeGreaterThan(4_000_000);
    expect(scene).not.toHaveProperty("omitted");
    expect(scene.bodies).toEqual(whole.bodies);
    expect(JSON.stringify(scene).length).toBeLessThan(4_000_000);
    // The newest keep theirs, so a ref of theirs is followed. One of an older step is not: a step on its way may have cut it.
    expect(scene.built["cut79"]).toEqual([{ maker, from: [{ step: "cut78", maker }], was }]);
    expect(scene.built["cut0"]).toEqual([{ maker, from: [], unsure: expect.any(String) as string }]);
    expect(resolveInScene({ step: "cut78", role: "top" }, scene)).toEqual(resolveInScene(top, scene));
    expect(resolveInScene({ step: "cut0", role: "top" }, scene)).toEqual([]);
    // A pick on the body as it stands is kept while those steps give the names they gave. When an edit has one of them give
    // others, the names of all after it may mean other pieces.
    const index = whole.bodies[0]!.faces.findIndex((f) => f.ref?.role === "top"), pick = { kind: "face", body: whole.bodies[0]!.name, index, label: whole.bodies[0]!.faces[index]!.label, ref: top } as const;
    const next = (first: BuiltBody["was"]): ScenePayload => {
      const after = scenePayload({ ...heavy, snapshot: { ...heavy.snapshot, built: { ...heavy.snapshot.built, cut0: [{ maker, from: [], ...(first ? { was: first } : {}) }] } } }, 4_000_000);
      // Of a new mesh: on the same one a pick stays where it is.
      return { ...after, meshes: Object.fromEntries(Object.entries(after.meshes).map(([id, m]) => [id, { ...m, positions: `${m.positions}AAAA` }])) };
    };
    expect(repick(pick, scene, next(was))).toEqual([pick]);
    expect(repick(pick, scene, next({ ...was, [`${maker}:side:l1#2`]: `${maker}:side:l2` }))).toEqual([]);
  });

  it("has another key when another body is hidden, whatever characters tell their names apart", async () => {
    const { snapshot } = served();
    const s = sceneOfSnapshot(await snapshot()), [plate, pin] = s.snapshot!.bodies;
    // Two characters outside the basic plane, whose first halves are the same.
    const names = ["Part \u{1F600}", "Part \u{1F601}"];
    const named = { ...s, snapshot: { ...s.snapshot!, bodies: [{ ...plate!, name: names[0]! }, { ...pin!, name: names[1]! }] } };
    const keys = names.map((n) => sceneKey({ ...named, hiddenBodies: new Set([n]) }, "tab"));
    expect(keys[0]).not.toBe(keys[1]);
  });

  it("the key holds for the same scene and changes with what the user hid", async () => {
    const { snapshot } = served();
    const snap = await snapshot();
    const key = sceneKey(sceneOfSnapshot(snap), "tab");
    expect(sceneKey(sceneOfSnapshot(snap), "tab")).toBe(key);
    expect(sceneKey(sceneOfSnapshot(snap, new Set(["Pin"])), "tab")).not.toBe(key);
    // A name holds any character, a comma too: these hide two bodies, and one.
    expect(sceneKey(sceneOfSnapshot(snap, new Set(["Pin", "Plate"])), "tab")).not.toBe(sceneKey(sceneOfSnapshot(snap, new Set(["Pin,Plate"])), "tab"));
    // The same revision in the headless runtime and in the tab may be two designs.
    expect(sceneKey(sceneOfSnapshot(snap), "headless")).not.toBe(key);
    const hidden = sceneAnswer(sceneOfSnapshot(snap, new Set(["Pin"])), null, null, "tab");
    expect(hidden.scene!.bodies.map((b) => [b.name, b.hidden])).toEqual([["Plate", false], ["Pin", true]]);
  });
});

/** A design of `calls`, opened in a runtime of its own, without what says which design it is (Snapshot.design): only what
 *  it holds tells two of them apart, as for a client that built its own snapshot. */
function designOf(calls: Parameters<typeof recordCalls>[2]["calls"]): Snapshot {
  const r = recordCalls(kernel, solver, { description: "a design", calls });
  if (!r.ok) throw new Error(r.what);
  const opened = new CadRuntime(kernel, solver).handle({ kind: "open", log: r.log });
  if (opened.kind !== "opened" || !opened.ok) throw new Error("the design did not open");
  const { design: _, ...snapshot } = opened.snapshot;
  return snapshot;
}

/** A design of one line sketch to `x`: no body, so nothing but the sketch tells two of them apart. */
const lineDesign = (x: number): Snapshot =>
  designOf([
    { intent: "sketch", call: { op: "sketch.create", params: { plane: "XY" } } },
    { intent: "line", call: { op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [x, 0]] } } },
    { intent: "finish", call: { op: "sketch.finish", params: {} } },
  ]);

/** A design of one plate `height` thick, over the same outline. */
const plateDesign = (height: number): Snapshot =>
  designOf([
    { intent: "sketch", call: { op: "sketch.create", params: { plane: "XY" } } },
    { intent: "outline", call: { op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } } },
    { intent: "finish", call: { op: "sketch.finish", params: {} } },
    { intent: "plate", call: { op: "solid.extrude", params: { distance: height, name: "Plate" } } },
  ]);

describe("a design opened in place of another", () => {
  it("has a key of its own at the same revision, with no body to tell them apart", () => {
    const a = lineDesign(10), b = lineDesign(20);
    expect(a.state.revision).toBe(b.state.revision);
    expect(sceneKey(sceneOfSnapshot(a), "tab")).not.toBe(sceneKey(sceneOfSnapshot(b), "tab"));
  });

  it("has a key of its own when only the shape of a sketch differs: a radius, its plane, a 3D curve", () => {
    // Recorded designs number their steps alike, so these pairs share every step id, point and revision.
    const key = (...calls: readonly (readonly [string, Record<string, unknown>])[]) =>
      sceneKey(sceneOfSnapshot(designOf(calls.map(([id, params]) => ({ intent: id, call: id === "sketch.create" || id === "sketch.finish" ? { op: id, params } : { op: "sketch.edit", command: id, params } })) as Parameters<typeof designOf>[0])), "tab");
    const circle = (radius: number, plane = "XY") => key(["sketch.create", { plane }], ["sketch.circle.center", { center: [0, 0], radius }], ["sketch.finish", {}]);
    const curve = (z: number) => key(["sketch.create", { plane: "XY" }], ["sketch.options", { sketch_3d: true }], ["sketch.line3d", { points: [[0, 0, 0], [50, 0, z]] }], ["sketch.finish", {}]);
    expect(circle(10)).toBe(circle(10));
    expect(new Set([circle(10), circle(200), circle(10, "XZ")]).size).toBe(3);
    expect(curve(30)).not.toBe(curve(40));
  });

  it("has a key of its own when its bodies have the same names, sketches and mesh ids", () => {
    // Each runtime counts its meshes from 1, as a NuoCAD tab opened anew does.
    const a = plateDesign(12), b = plateDesign(20);
    expect([a.state.revision, a.bodies[0]!.name, a.bodies[0]!.meshId]).toEqual([b.state.revision, b.bodies[0]!.name, b.bodies[0]!.meshId]);
    expect(sceneKey(sceneOfSnapshot(a), "tab")).not.toBe(sceneKey(sceneOfSnapshot(b), "tab"));
  });
});

describe("which design a scene is of", () => {
  it("is the same through changes and undos, and another after New Design and Open, in another runtime and in a replay of a file", async () => {
    const runtime = new CadRuntime(kernel, solver), ctx = toolContext(runtime);
    const now = async () => scenePayload(sceneOfSnapshot(await snapshotOf(ctx))).design;
    const change = async (f: () => Promise<{ ok: boolean }>) => {
      await ctx.state(); // the revision the change is decided on
      expect((await f()).ok).toBe(true);
    };
    const first = await now();
    expect(first).toEqual(expect.any(String));
    await change(() => ctx.execute("sketch.create", { plane: "XY" }, ctx.meta("a sketch")));
    expect(await now()).toBe(first);
    await change(() => ctx.mutate({ op: "undo" }, ctx.meta("undo")));
    expect(await now()).toBe(first);
    await ctx.request({ kind: "new" });
    const second = await now();
    expect((await ctx.request({ kind: "open", log })).kind).toBe("opened");
    const third = await now();
    expect(new Set([first, second, third]).size).toBe(3);

    // Its own replay shows steps of the design; one of a file shows that file, each time another.
    const watched = (req: { log?: string }) => {
      const s = runtime.connect();
      expect(runtime.handle({ kind: "replay.begin", ...req }, s)).toMatchObject({ ok: true });
      const { design } = runtime.snapshot(s);
      runtime.handle({ kind: "replay.end" }, s);
      return design;
    };
    expect(watched({})).toBe(third);
    expect(new Set([third, watched({ log }), watched({ log })]).size).toBe(3);
    expect(await now()).toBe(third);
    expect(new CadRuntime(kernel, solver).snapshot().design).not.toBe(new CadRuntime(kernel, solver).snapshot().design);
  });

  it("has another key when the same bodies come from other steps", () => {
    const snap = plateDesign(12);
    const anew = { ...snap, bodies: snap.bodies.map((b) => ({ ...b, step: "s9", maker: "s9" })) };
    expect(sceneKey(sceneOfSnapshot(anew), "headless")).not.toBe(sceneKey(sceneOfSnapshot(snap), "headless"));
  });
});

describe("what the user picked, after a change", () => {
  /** A design with the outline 40 × 30 extruded to 12 mm as Plate, and what `change` does to it: the scene before and
   *  after, a pick of its top, and where the top is after. */
  async function changed(change: (run: (id: string, params: Record<string, unknown>) => Promise<void>) => Promise<void>) {
    const { ctx, call } = served();
    const run = async (id: string, params: Record<string, unknown>) => {
      await ctx.state(); // the revision the change is decided on
      const r = await ctx.execute(id, params, ctx.meta(id));
      expect(r.ok ? null : r.error).toBeNull();
    };
    const scene = async () => ((await call(SCENE_TOOL, {})).structured as SceneAnswer).scene!;
    const plate = (s: ScenePayload) => s.bodies.find((b) => b.name === "Plate")!;
    /** Plate's one face with every corner 12 mm up. */
    const top = (s: ScenePayload) => {
      const m = s.meshes[plate(s).meshId]!, z = float32Of(m.positions), at = uint32Of(m.indices);
      return m.faces.findIndex(([start, count]) => at.subarray(start, start + count).every((i) => Math.abs(z[3 * i + 2]! - 12) < 1e-4));
    };
    const before = await scene();
    await change(run);
    const after = await scene();
    const f = plate(before).faces[top(before)]!;
    const pick = { kind: "face", body: "Plate", index: top(before), label: f.label, ref: f.ref } as const;
    return { before, after, pick, top: top(after), ref: plate(after).faces[top(after)]!.ref };
  }
  const boss = async (run: (id: string, params: Record<string, unknown>) => Promise<void>, operation: "join" | "cut") => {
    await run("sketch.create", { plane: "XY" });
    await run("sketch.rectangle.two_point", { p0: [10, 10], p1: [20, 20] });
    await run("sketch.finish", {});
    await run("solid.extrude", { distance: 25, operation });
  };

  it("is the same face after a join and after a cut, which number the faces and name their refs anew", async () => {
    for (const operation of ["join", "cut"] as const) {
      const c = await changed((run) => boss(run, operation));
      expect(c.ref).not.toEqual(c.pick.ref);
      expect(repick(c.pick, c.before, c.after)).toEqual([{ ...c.pick, index: c.top, label: `Plate · face ${c.top + 1}`, ref: c.ref }]);
    }
  });

  it("is the same face on the body that took its own in, and again after an undo", async () => {
    const { ctx, call } = served();
    const change = async (f: () => Promise<{ ok: boolean }>) => {
      await ctx.state(); // the revision the change is decided on
      expect((await f()).ok).toBe(true);
    };
    const run = (id: string, params: Record<string, unknown>) => change(() => ctx.execute(id, params, ctx.meta(id)));
    const scene = async () => ((await call(SCENE_TOOL, {})).structured as SceneAnswer).scene!;
    /** The z of a face's corners, when they share one. */
    const height = (s: ScenePayload, p: { body: string; index: number }) => {
      const m = s.meshes[s.bodies.find((b) => b.name === p.body)!.meshId]!, xyz = float32Of(m.positions), [start, count] = m.faces[p.index]!;
      const z = new Set(Array.from(uint32Of(m.indices).subarray(start, start + count), (i) => Math.round(xyz[3 * i + 2]! * 1e3) / 1e3));
      return z.size === 1 ? [...z][0] : null;
    };
    const before = await scene();
    const pin = before.bodies.find((b) => b.name === "Pin")!;
    const index = pin.faces.findIndex((_, i) => height(before, { body: "Pin", index: i }) === 30);
    const pick = { kind: "face", body: "Pin", index, label: pin.faces[index]!.label, ref: pin.faces[index]!.ref } as const;

    // A bridge from the plate to the pin makes one body of the three.
    await run("sketch.create", { plane: "XY" });
    await run("sketch.rectangle.two_point", { p0: [30, 12], p1: [58, 18] });
    await run("sketch.finish", {});
    await run("solid.extrude", { distance: 5, operation: "join" });
    const joined = await scene();
    expect(joined.bodies.map((b) => b.name)).toEqual(["Plate"]);
    const [there] = repick(pick, before, joined);
    expect(there).toMatchObject({ kind: "face", body: "Plate" });
    expect(height(joined, there as { body: string; index: number })).toBe(30);

    await change(() => ctx.mutate({ op: "undo" }, ctx.meta("undo")));
    expect(repick(there!, joined, await scene())).toEqual([pick]);
  });

  it("goes when another design is opened, though its steps have the same ids", async () => {
    const { ctx, call } = served();
    const scene = async () => ((await call(SCENE_TOOL, {})).structured as SceneAnswer).scene!;
    const before = await scene();
    const picks: Picked[] = [{ kind: "body", body: "Plate", label: "Plate" }, { kind: "face", body: "Plate", index: 0, label: "Plate · face 1", ref: before.bodies[0]!.faces[0]!.ref }];
    await call("view", { id: "view.highlight", params: { refs: ["Plate"] } });
    expect(((await call(SCENE_TOOL, {})).structured as SceneAnswer).marks?.found).toHaveLength(1);
    const held = picks.map((p) => holdPick(p, before));
    expect(picksOf(followPicks(held, await scene()))).toEqual(picks);
    expect((await ctx.request({ kind: "open", log })).kind).toBe("opened"); // a copy: every step id is the same
    const after = await scene();
    expect(after.bodies.map((b) => b.maker)).toEqual(before.bodies.map((b) => b.maker));
    expect(followPicks(held, after)).toEqual([]);
    // What the agent lit was a body of the other design too.
    expect(((await call(SCENE_TOOL, {})).structured as SceneAnswer).marks).toBeNull();
  });

  it("is every piece a slot leaves of the face, whichever side was clicked, and one face again once it is undone", async () => {
    const { ctx, call } = served();
    const change = async (f: () => Promise<{ ok: boolean }>) => {
      await ctx.state(); // the revision the change is decided on
      expect((await f()).ok).toBe(true);
    };
    const run = (id: string, params: Record<string, unknown>) => change(() => ctx.execute(id, params, ctx.meta(id)));
    const scene = async () => ((await call(SCENE_TOOL, {})).structured as SceneAnswer).scene!;
    const before = await scene();
    const plate = before.bodies.find((b) => b.name === "Plate")!, index = plate.faces.findIndex((f) => f.ref?.role === "top");
    const pick = { kind: "face", body: "Plate", index, label: plate.faces[index]!.label, ref: plate.faces[index]!.ref } as const;
    // A chamfer first, so the face the slot cuts has another ref than the one that was clicked.
    await run("solid.chamfer", { edges: [plate.edges.find((e) => e.ref?.role === "bottom|side:l1")!.ref], distance: 2 });
    const chamfered = await scene();
    let held = followPicks([holdPick(pick, before)], chamfered);
    const kept = picksOf(held);
    expect(kept).toMatchObject([{ kind: "face", body: "Plate" }]);
    expect(kept).not.toEqual([pick]);
    await run("sketch.create", { plane: "XY" });
    await run("sketch.rectangle.two_point", { p0: [15, -5], p1: [20, 35] });
    await run("sketch.finish", {});
    await run("solid.extrude", { distance: 30, operation: "cut" });
    const cut = await scene();
    held = followPicks(held, cut);
    const pieces = picksOf(held);
    expect(pieces.map((p) => (p.kind === "face" ? p.ref!.role!.replace(/^.*:/, "") : p.kind)).sort()).toEqual(["top", "top#2"]);

    // The user takes one piece out: the other is a pick of its own from then on.
    const one = togglePick(held, pieces[0]!, cut);
    expect(picksOf(one)).toEqual([pieces[1]]);
    expect(picksOf(togglePick(one, pieces[0]!, cut))).toEqual([pieces[1], pieces[0]]);

    const undo = () => change(() => ctx.mutate({ op: "undo" }, ctx.meta("undo")));
    await undo();
    const whole = await scene();
    expect(picksOf(followPicks(held, whole))).toEqual(kept);
    // One of the pieces alone, which the user had left picked, is that face now too, and both are it once.
    expect(picksOf(followPicks(one, whole))).toEqual(kept);
    expect(picksOf(followPicks(togglePick(one, pieces[0]!, cut), whole))).toEqual(kept);
    while ((await scene()).bodies.find((b) => b.name === "Plate")!.faces.length > 6) await undo();
    expect(picksOf(followPicks(held, await scene()))).toEqual([pick]);
  });

  it("is a sketch's curve as long as the step that drew it stands, not another that got its id", async () => {
    const { ctx, call } = served();
    const change = async (f: () => Promise<{ ok: boolean }>) => {
      await ctx.state(); // the revision the change is decided on
      expect((await f()).ok).toBe(true);
    };
    const run = (id: string, params: Record<string, unknown>) => change(() => ctx.execute(id, params, ctx.meta(id)));
    const scene = async () => ((await call(SCENE_TOOL, {})).structured as SceneAnswer).scene!;
    await run("sketch.create", { plane: "XY" });
    await run("sketch.line", { points: [[0, 0], [12, 0]] });
    const before = await scene(), sketch = before.sketches.find((k) => k.open)!, id = sketch.curves[0]!.id;
    const pick = pickCurve(sketch, id);
    // Another curve beside it leaves it picked, and so does its own new length.
    await run("sketch.line", { points: [[0, 20], [12, 20]] });
    await run("sketch.dimension", { entities: [id], value: 15 });
    const longer = await scene();
    expect(repick(pick, before, longer)).toEqual([pick]);
    for (let i = 0; i < 3; i++) await change(() => ctx.mutate({ op: "undo" }, ctx.meta("undo")));
    await run("sketch.line", { points: [[100, 100], [120, 120]] });
    const redrawn = await scene();
    expect(redrawn.sketches.find((k) => k.open)!.curves.map((c) => c.id)).toEqual([id]);
    expect(repick(pick, longer, redrawn)).toEqual([]);
  });

  it("is at the place it was clicked at, of a component that stands in several, which the agent is told as a command takes it", async () => {
    const d = await motor();
    const front = (b: SceneBody) => b.faces.findIndex((f) => f.ref?.role?.endsWith("side:l1"));
    // In one place there is nothing to tell apart.
    const once = await d.scene(), only = pickPart(once.bodies[0]!, "face", front(once.bodies[0]!));
    expect(only).not.toHaveProperty("path");
    await d.run("component.activate", { component: "root" });
    const copy = await d.run("occurrence.copy", { component: "Motor", translate: [0, 50, 0] });
    const twice = await d.scene(), [first, second] = twice.bodies as [SceneBody, SceneBody];
    expect(second.path).toEqual([copy]);
    expect(repick(only, once, twice)).toEqual([pickPart(first, "face", front(first))]);

    const pick = pickPart(second, "face", front(second)), held = [holdPick(pick, twice)];
    expect(pick).toMatchObject({ body: "Housing", path: [copy], label: expect.stringMatching(/ \(Motor:2\)$/) });
    expect(picksOf([...held, holdPick(pickPart(first, "face", front(first)), twice)])).toHaveLength(2);
    const { text, selection } = contextOf([pick]);
    expect(text).toContain(`path: ["${copy}"]`);
    expect(text).toContain("A path names the place the user clicked");
    expect(selection.items).toMatchObject([{ path: [copy] }]);
    // A sketch on the face with that path stands where the user clicked, 50 mm from the first place.
    const { ref, path } = selection.items[0]!;
    await d.run("sketch.create", { plane: { face: ref, path } });
    await d.run("sketch.finish", {});
    expect((await d.snapshot()).sketches.at(-1)!.frame.origin[1]).toBeCloseTo(50, 6);

    // It stays in its place when the component changes, and goes with the place.
    await d.run("component.activate", { component: "Motor" });
    await d.run("solid.chamfer", { edges: [{ step: pick.kind === "face" && pick.ref!.step, role: "bottom|side:l3" }], distance: 2 });
    const [kept, ...more] = picksOf(followPicks(held, await d.scene()));
    expect(more).toEqual([]);
    expect(kept).toMatchObject({ kind: "face", body: "Housing", path: [copy] });
    await d.mutate({ op: "undo" });
    await d.mutate({ op: "retract", stepId: copy });
    expect(followPicks(held, await d.scene())).toEqual([]);
  });

  it("names a face, an edge, a corner and a sketch's curve as a projection takes them, each at the place it was picked at", async () => {
    const d = await motor();
    await d.run("sketch.create", { plane: "XY" });
    await d.run("sketch.line", { points: [[2, 3], [18, 3]] });
    await d.run("sketch.finish", {});
    /** The picks on the housing at the place `index` and on the motor's sketch, with the y that all of each lies at. */
    const picks = async (index: number, y: number): Promise<[Picked, number][]> => {
      const s = await d.scene(), b = s.bodies[index]!, sketch = s.sketches.find((k) => k.component === d.component)!;
      const at = (list: SceneBody["faces"], role: string) => list.findIndex((e) => e.ref?.role === role);
      return [
        [pickPart(b, "face", at(b.faces, "side:l1")), y],
        [pickPart(b, "edge", at(b.edges, "side:l3|top")), y + 20],
        [pickPart(b, "vertex", at(b.vertices, "side:l2|side:l3|top")), y + 20],
        [pickCurve(sketch, sketch.curves[0]!.id), y + 3],
      ];
    };
    /** Projects each pick by what the agent is told of it. */
    const project = async (list: readonly [Picked, number][]) => {
      await d.run("component.activate", { component: "root" });
      for (const [pick, y] of list) {
        const { ref, path } = contextOf([pick]).selection.items[0]! as { ref: object; path?: string[] }, at = path ? { path } : {};
        await d.run("sketch.create", { plane: "XY" });
        await d.run("sketch.project", { refs: [pick.kind === "sketch_curve" ? { ...ref, ...at } : { [pick.kind]: ref, ...at }] });
        await d.run("sketch.finish", {});
        const drawn = (await d.snapshot()).sketches.at(-1)!.points.slice(1); // after the origin
        expect(drawn.length, pick.label).toBeGreaterThan(0);
        for (const p of drawn) expect(p.pos[1], pick.label).toBeCloseTo(y, 6);
      }
    };
    await project(await picks(0, 0));
    const copy = await d.run("occurrence.copy", { component: "Motor", translate: [0, 50, 0] });
    await project(await picks(0, 0));
    // The motor's sketch is drawn at the place the user works in.
    await d.run("component.activate", { component: "Motor", occurrence: copy });
    const second = await picks(1, 50);
    for (const [pick] of second) expect(pick).toMatchObject({ path: [copy], label: expect.stringMatching(/ \(Motor:2\)$/) });
    expect(contextOf(second.map(([pick]) => pick)).text).toContain(`curve: l1} path: ["${copy}"]`);
    await project(second);
  });

  // The plate's hole has the names of the pin that cut it, so a step that changes both gives each wall's name twice.
  it("has no ref where a command would take it for the other body's of the same name", async () => {
    const d = await motor();
    await d.run("component.activate", { component: "root" });
    const box = async (name: string, p0: [number, number], p1: [number, number], distance: number) => {
      await d.run("sketch.create", { plane: "XY" });
      await d.run("sketch.rectangle.two_point", { p0, p1 });
      await d.run("sketch.finish", {});
      await d.run("solid.extrude", { distance, name });
    };
    await box("Plate", [100, 0], [140, 30], 12);
    await box("Pin", [110, 10], [120, 20], 20);
    await d.run("solid.combine", { target: "Plate", tools: ["Pin"], operation: "cut", keep_tools: true });
    await d.run("solid.move", { bodies: ["Pin"], translate: [0, 50, 0] });
    await d.run("solid.move", { bodies: ["Plate", "Pin"], translate: [0, 0, 1] });
    const s = await d.scene();
    /** What the agent is told of the wall `side:l1` of the pin or of the hole it cut. */
    const wall = (name: string) => {
      const b = s.bodies.find((x) => x.name === name)!;
      return contextOf([pickPart(b, "face", b.faces.findIndex((f) => f.ref!.role === s.bodies.find((x) => x.name === "Pin")!.faces.find((x) => x.ref!.role!.endsWith("side:l1"))!.ref!.role))]);
    };
    expect(wall("Pin").selection.items[0]).toMatchObject({ body: "Pin", ref: null, note: "no command can name it yet" });
    expect(wall("Pin").text).toContain("(no command can name it yet)");
    // The hole's is the one that a command finds.
    const { ref } = wall("Plate").selection.items[0]!;
    expect(ref).not.toBeNull();
    await d.run("sketch.create", { plane: "XY" });
    await d.run("sketch.project", { refs: [{ face: ref }] });
    expect(new Set((await d.snapshot()).sketches.at(-1)!.points.slice(1).map((p) => Math.round(p.pos[1])))).toEqual(new Set([10]));
    // What only the pin has keeps its ref.
    const pin = s.bodies.find((b) => b.name === "Pin")!, top = pin.faces.findIndex((f) => f.ref!.role!.endsWith("top"));
    expect(contextOf([pickPart(pin, "face", top)]).selection.items[0]!["ref"]).toMatchObject({ role: pin.faces[top]!.ref!.role });
  });

  it("is a sketch's 3D curve where its component is drawn, as a pipe along it is", async () => {
    const d = await motor();
    await d.run("sketch.create", { plane: "XY" });
    await d.run("sketch.options", { sketch_3d: true });
    await d.run("sketch.line3d", { points: [[0, 0, 40], [20, 0, 45]] });
    await d.run("sketch.finish", {});
    const drawn = async () => (await d.scene()).sketches[0]!;
    expect((await drawn()).curves[0]!.points).toEqual([[0, 0, 40], [20, 0, 45]]);
    const copy = await d.run("occurrence.copy", { component: "Motor", translate: [0, 50, 0] });
    await d.run("component.activate", { component: "Motor", occurrence: copy });
    const { path, curves } = await drawn();
    expect(path).toEqual([copy]);
    expect(curves[0]!.points).toEqual([[0, 50, 40], [20, 50, 45]]);
    expect((await d.scene()).bounds).toMatchObject({ max: [20, 70, 45] });
    // A component that stands in one place, but not where it was built.
    await d.mutate({ op: "undo" });
    const [occurrence] = (await d.scene()).bodies[0]!.path!;
    await d.run("occurrence.ground", { occurrence, grounded: false });
    await d.run("occurrence.move", { occurrence, translate: [0, 30, 0] });
    const moved = await d.scene(), sketch = moved.sketches[0]!;
    expect(sketch.curves[0]!.points).toEqual([[0, 30, 40], [20, 30, 45]]);
    expect(moved.bounds!.min[1]).toBe(30);
    await d.run("component.activate", { component: "Motor" });
    await d.run("solid.pipe", { path_sketch: sketch.step, path: [sketch.curves[0]!.id], diameter: 2 });
    const piped = await d.scene(), y = float32Of(piped.meshes[piped.bodies.at(-1)!.meshId]!.positions).filter((_, i) => i % 3 === 1);
    expect((Math.min(...y) + Math.max(...y)) / 2).toBeCloseTo(30, 3);
  });

  it("is a sketch's curve only while its sketch is drawn at the place it was clicked at", async () => {
    const d = await motor();
    await d.run("sketch.create", { plane: "XY" });
    await d.run("sketch.line", { points: [[2, 3], [18, 3]] });
    await d.run("sketch.finish", {});
    const curve = (s: ScenePayload) => pickCurve(s.sketches[0]!, s.sketches[0]!.curves[0]!.id);
    const once = await d.scene(), only = curve(once);
    expect(only).not.toHaveProperty("path");
    await d.run("component.activate", { component: "root" });
    // The motor goes into another component, and its sketch and the pick with it.
    const rig = await d.run("component.create", { name: "Rig" });
    await d.run("component.activate", { component: "root" });
    await d.run("occurrence.reparent", { occurrence: once.sketches[0]!.path![0], parent: rig });
    const inRig = await d.scene();
    expect(inRig.sketches[0]!.path).toHaveLength(2);
    expect(repick(only, once, inRig)).toEqual([only]);
    for (const _ of ["the reparent", "Rig"]) await d.mutate({ op: "undo" });

    const copy = await d.run("occurrence.copy", { component: "Motor", translate: [0, 50, 0] });
    const first = await d.scene();
    expect(repick(only, once, first)).toEqual([curve(first)]);
    expect(curve(first)).toMatchObject({ path: first.bodies[0]!.path, label: expect.stringMatching(/ \(Motor:1\)$/) });
    await d.run("component.activate", { component: "Motor", occurrence: copy });
    const second = await d.scene();
    expect(second.sketches[0]!.curves[0]!.points.map((p) => p[1])).toEqual([53, 53]);
    expect(pickedKey(curve(second))).not.toBe(pickedKey(curve(first)));
    expect(repick(curve(first), first, second)).toEqual([]);
    // It is at the first place again when the user leaves the copy, and the pick made there is not.
    await d.run("component.activate", { component: "root" });
    expect(repick(curve(first), first, await d.scene())).toEqual([curve(first)]);
    expect(repick(curve(second), second, await d.scene())).toEqual([]);
  });

  it("is on the body where its component went, into another one", async () => {
    const d = await motor();
    await d.run("component.activate", { component: "root" });
    const rig = await d.run("component.create", { name: "Rig" });
    await d.run("component.activate", { component: "root" });
    const before = await d.scene(), housing = before.bodies[0]!, picks = [pickBody(housing), pickPart(housing, "face", 2)];
    await d.run("occurrence.reparent", { occurrence: housing.path![0], parent: rig });
    const after = await d.scene();
    expect(after.bodies[0]!.path).toHaveLength(2);
    expect(picks.flatMap((p) => repick(p, before, after))).toEqual(picks);
  });

  it("goes with the copy of an assembly it was made in, and with the assembly into another one, but never to another copy", async () => {
    // The motor stands in a rig, and the rig twice: the motor's occurrence is the same one in both.
    const d = await motor();
    await d.run("component.activate", { component: "root" });
    const rig = await d.run("component.create", { name: "Rig" });
    await d.run("component.activate", { component: "root" });
    const [motorIn] = (await d.scene()).bodies[0]!.path!;
    await d.run("occurrence.reparent", { occurrence: motorIn, parent: rig });
    const once = await d.scene(), early = [holdPick(pickBody(once.bodies[0]!), once)];
    const copy = await d.run("occurrence.copy", { component: "Rig", translate: [200, 0, 0] });
    const twice = await d.scene(), [first, second] = twice.bodies as [SceneBody, SceneBody];
    expect(second.path).toEqual([copy, motorIn]);
    const held = [first, second].map((b) => [holdPick(pickBody(b), twice), holdPick(pickPart(b, "face", 2), twice)]) as [HeldPick[], HeldPick[]];
    const paths = (picks: readonly HeldPick[], s: ScenePayload) => picksOf(followPicks(picks, s)).map((p) => p.path);

    // The copy goes into a third component: its picks follow it there, the others stay.
    const stand = await d.run("component.create", { name: "Stand" });
    await d.run("component.activate", { component: "root" });
    await d.run("occurrence.reparent", { occurrence: copy, parent: stand });
    const moved = await d.scene(), standing = moved.bodies.map((b) => b.path!).find((p) => p.includes(copy))!;
    expect(standing).toHaveLength(3);
    expect(paths(held[1], moved)).toEqual([standing, standing]);
    expect(paths(held[0], moved)).toEqual([first.path, first.path]);
    for (const _ of ["the reparent", "Stand"]) await d.mutate({ op: "undo" });

    // The copy is undone: what was picked on it goes, and what was picked on the first rig stays.
    await d.mutate({ op: "retract", stepId: copy });
    const left = await d.scene();
    expect(left.bodies.map((b) => b.path)).toEqual([first.path]);
    expect(followPicks(held[1], left)).toEqual([]);
    expect(picksOf(followPicks(held[0], left)).map((p) => p.kind)).toEqual(["body", "face"]);
    expect(picksOf(followPicks(early, left))).toEqual(early[0]!.now);
  });

  it("follows a body that was renamed", async () => {
    const { ctx, call, snapshot } = served();
    const scene = async () => ((await call(SCENE_TOOL, {})).structured as SceneAnswer).scene!;
    const before = await scene();
    const plate = before.bodies.find((b) => b.name === "Plate")!;
    const stepId = (await snapshot()).steps.find((s) => s.params["name"] === "Plate")!.stepId;
    await ctx.state(); // the revision the change is decided on
    const r = await ctx.mutate({ op: "amend", stepId, params: { name: "Base" } }, ctx.meta("rename"));
    expect(r.ok ? null : r.error).toBeNull();
    const after = await scene();
    expect(repick({ kind: "body", body: "Plate", label: "Plate" }, before, after)).toEqual([{ kind: "body", body: "Base", label: "Base" }]);
    expect(repick({ kind: "face", body: "Plate", index: 2, label: plate.faces[2]!.label, ref: plate.faces[2]!.ref }, before, after)).toEqual([{ kind: "face", body: "Base", index: 2, label: "Base · face 3", ref: plate.faces[2]!.ref }]);
  });

  it("follows a body that was renamed and changed before the view asked again, and not another that took its name", async () => {
    const { ctx, call, snapshot } = served();
    const change = async (f: () => Promise<{ ok: boolean }>) => {
      await ctx.state(); // the revision the change is decided on
      expect((await f()).ok).toBe(true);
    };
    const run = (id: string, params: Record<string, unknown>) => change(() => ctx.execute(id, params, ctx.meta(id)));
    const scene = async () => ((await call(SCENE_TOOL, {})).structured as SceneAnswer).scene!;
    const before = await scene();
    const stepId = (await snapshot()).steps.find((s) => s.params["name"] === "Plate")!.stepId;
    await change(() => ctx.mutate({ op: "amend", stepId, params: { name: "Base", distance: 15 } }, ctx.meta("rename and thicken")));
    await run("sketch.create", { plane: "XY" });
    await run("sketch.rectangle.two_point", { p0: [100, 0], p1: [110, 10] });
    await run("sketch.finish", {});
    await run("solid.extrude", { distance: 5, name: "Plate" });
    const after = await scene();
    expect(after.bodies.map((b) => b.name).sort()).toEqual(["Base", "Pin", "Plate"]);
    expect(repick({ kind: "body", body: "Plate", label: "Plate" }, before, after)).toEqual([{ kind: "body", body: "Base", label: "Base" }]);
  });

  it("does not take another design's mesh of the same id for its own", () => {
    const scene = (s: Snapshot) => sceneAnswer(sceneOfSnapshot(s), null, null, "tab").scene!;
    const a = scene(plateDesign(12)), b = scene(plateDesign(20));
    expect(a.bodies[0]!.meshId).toBe(b.bodies[0]!.meshId);
    // Without a ref, only the mesh could tell that face 2 there is the one picked.
    expect(repick({ kind: "face", body: "Plate", index: 2, label: "Plate · face 3", ref: null }, a, b)).toEqual([]);
  });

  it("stays as it was while its body does, and goes with its body", async () => {
    const c = await changed(async () => {});
    expect(repick(c.pick, c.before, c.before)).toEqual([c.pick]);
    expect(repick(c.pick, c.before, { ...c.after, bodies: c.after.bodies.filter((b) => b.name !== "Plate") })).toEqual([]);
    // Without a ref the number alone names it, which holds only while its body's mesh does.
    const other = { ...c.after, bodies: c.after.bodies.map((b) => ({ ...b, meshId: `${b.meshId}x` })) };
    expect(repick({ ...c.pick, ref: null }, c.before, other)).toEqual([]);
    expect(repick({ kind: "body", body: "Lid", label: "Lid" }, c.before, c.after)).toEqual([]);
  });
});

describe("what the model is told the user picked", () => {
  const face = (index: number): Picked => ({ kind: "face", body: "Plate", index, label: `Plate:F${index + 1}`, ref: { step: "s4", role: index ? `top#${index + 1}` : "top" } });

  it("lists the first picks with how many there are, when a cut leaves very many", () => {
    const { text, selection } = contextOf(Array.from({ length: MAX_LISTED + 25 }, (_, i) => face(i)));
    expect(text).toContain(`${MAX_LISTED + 25} item(s)`);
    expect(text.match(/^- /gm)).toHaveLength(MAX_LISTED);
    expect(text).toContain("(and 25 more the user picked, not listed)");
    expect(selection.count).toBe(MAX_LISTED + 25);
    expect(selection.items).toHaveLength(MAX_LISTED);
  });

  // A command refuses a name by a place in a list (a pipe's seam, `edge:0`), and some edges have none at all.
  it("says of a pick that no command can name it, rather than give a ref that is refused", () => {
    const edge = (index: number, ref: SceneRef): Picked => ({ kind: "edge", body: "Pipe", index, label: `Pipe · edge ${index + 1}`, ref });
    const { text, selection } = contextOf([edge(0, { step: "s4", role: "edge:0" }), edge(1, null), edge(2, { step: "s4", index: 2, role: "side:c1|top" })]);
    expect(text.split("\n").slice(2)).toEqual(["- Pipe · edge 1 (no command can name it yet)", "- Pipe · edge 2 (no command can name it yet)", "- Pipe · edge 3 {step: s4, role: side:c1|top}"]);
    expect(selection.items).toEqual([
      { kind: "edge", body: "Pipe", index: 0, label: "Pipe · edge 1", ref: null, note: "no command can name it yet" },
      { kind: "edge", body: "Pipe", index: 1, label: "Pipe · edge 2", ref: null, note: "no command can name it yet" },
      { kind: "edge", body: "Pipe", index: 2, label: "Pipe · edge 3", ref: { step: "s4", role: "side:c1|top" } },
    ]);
  });

  it("lists every pick when there are no more than that", () => {
    const { text, selection } = contextOf(Array.from({ length: MAX_LISTED }, (_, i) => face(i)));
    expect(text).not.toContain("not listed");
    expect(selection.items).toHaveLength(selection.count);
  });
});

describe("view.highlight without a tab", () => {
  it("lights entities for the live 3D view, resolved as the app's marks resolve them, until cleared", async () => {
    const { call, snapshot } = served();
    const snap = await snapshot();
    const plate = snap.bodies.find((b) => b.name === "Plate")!;
    const k = plate.faces.findIndex((f) => f.ref?.role);
    const face = plate.faces[k]!.ref!;
    const refs = [{ face: { step: face.step, role: face.role } }, "Pin", { step: "nope", role: "x" }];
    const lit = await call("view", { id: "view.highlight", params: { refs, note: "these two" } });
    expect(lit.isError).toBeUndefined();
    expect(lit.structured).toMatchObject({ lit: 2, missing: [{ step: "nope", role: "x" }] });
    expect(lit.text).toContain("live 3D view");
    const a = (await call(SCENE_TOOL, {})).structured as SceneAnswer;
    // Held with the body it is on, so it stays on the face when the design changes (view/refs.ts heldRefs).
    expect(lightRefs(refs, sceneOfSnapshot(snap)).kept).toEqual([{ face: { step: face.step, maker: plate.maker, role: face.role } }, { body: "Pin", maker: snap.bodies.find((b) => b.name === "Pin")!.maker }]);
    expect(a.marks).toEqual({ note: "these two", found: [{ kind: "face", body: "Plate", index: k }, { kind: "body", body: "Pin" }] });
    // The marks come with every answer, the unchanged ones too, so a highlight shows at the next poll.
    expect(((await call(SCENE_TOOL, { since: a.key })).structured as SceneAnswer).marks?.found).toHaveLength(2);
    expect(code(await call("view", { id: "view.highlight", params: { refs: ["Nothing"] } }))).toBe("UnresolvedReference");
    // A refused highlight keeps the marks that were lit.
    expect(((await call(SCENE_TOOL, {})).structured as SceneAnswer).marks?.found).toHaveLength(2);
    const cleared = await call("view", { id: "view.highlight", params: { clear: true } });
    expect(cleared.structured).toMatchObject({ lit: 0 });
    expect(((await call(SCENE_TOOL, {})).structured as SceneAnswer).marks).toBeNull();
  });

  it("gives the view the curves of a sketch a feature used up, which it draws only while they are lit", async () => {
    const { call, snapshot } = served();
    const used = (await snapshot()).sketches[0]!.stepId;
    const lit = await call("view", { id: "view.highlight", params: { refs: [{ sketch: used }] } });
    expect(lit.structured).toMatchObject({ lit: 1 });
    const { marks, scene } = (await call(SCENE_TOOL, {})).structured as SceneAnswer;
    expect(marks?.found).toEqual([{ kind: "sketch", step: used }]);
    expect(scene!.sketches.map((k) => k.step)).not.toContain(used);
    expect(scene!.usedSketches.find((k) => k.step === used)?.curves).toHaveLength(4);
  });
});

/** An MCP client of `server` over memory. It names no extension in its capabilities, as Claude Code (2.1.354) does not:
 *  that client shows MCP Apps all the same (in T3 Code), and its app may call only the tools it was listed. */
async function clientOf(server: { connect(t: InMemoryTransport): Promise<void> }): Promise<Client> {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(b);
  return client;
}

describe("the SDK server and nuocad-mcp's auto front", () => {
  it("list the scene tool to a client that does not say it shows apps, keep _meta, answer the call, and serve the view's HTML", async () => {
    const { ctx, tools } = served();
    const options = { name: "nuocad", version: "test", context: ctx, tools: [...nuocadTools(), ...tools], resources: [viewerResource()] };
    const c = await clientOf(createServer(options));
    const listed = (await c.listTools()).tools;
    expect(listed.find((t) => t.name === SHOW_TOOL)?._meta).toEqual({ ui: { resourceUri: VIEWER_URI } });
    expect(listed.find((t) => t.name === SCENE_TOOL)?._meta).toEqual({ ui: { resourceUri: VIEWER_URI, visibility: ["app"] } });
    // A host relays the view's calls.
    const r = await c.callTool({ name: SCENE_TOOL, arguments: {} });
    expect((r.structuredContent as unknown as SceneAnswer).scene?.bodies).toHaveLength(2);
    // The rest of the replies are as before: text, structuredContent, a PNG for screenshot.
    const shot = await c.callTool({ name: "screenshot", arguments: { width: 64, height: 48 } });
    expect((shot.content as { type: string; mimeType?: string }[])[0]).toMatchObject({ type: "image", mimeType: "image/png" });
    const res = (await c.listResources()).resources.find((x) => x.uri === VIEWER_URI);
    expect(res).toMatchObject({ mimeType: APP_MIME, _meta: { ui: { csp: { connectDomains: [], resourceDomains: [] } } } });
    const html = (await c.readResource({ uri: VIEWER_URI })).contents[0] as { text: string; mimeType: string; _meta: Record<string, unknown> };
    expect(html.mimeType).toBe(APP_MIME);
    expect(html._meta).toMatchObject({ ui: { availableDisplayModes: ["inline", "fullscreen", "pip"] } });
    expect(html.text.startsWith("<!doctype html>")).toBe(true);
    expect(html.text).toContain("NuoCAD · live 3D view");
    // Self-contained: three.js is inside, nothing is fetched from elsewhere.
    expect(html.text.length).toBeGreaterThan(200_000);
    expect(html.text).not.toMatch(/<script[^>]+src=/);
    expect(html.text).not.toMatch(/https?:\/\/(cdn|unpkg|esm\.sh)/);
    // three.js's licence goes with the copy the page holds.
    expect(html.text).toMatch(/<!--[^]*three\.js[^]*Permission is hereby granted[^]*-->/);
    await c.close();
  });

  it("is built on the first read when the server runs from the sources under bun, with no Vite build", () => {
    const from = JSON.stringify(path.join(import.meta.dirname, "../src/mcp/app/resource.ts"));
    const html = execFileSync("bun", ["-e", `const { viewerResource } = await import(${from}); process.stdout.write(await viewerResource().read({}, {}));`], { encoding: "utf8", maxBuffer: 64 << 20 });
    expect(html).toContain("NuoCAD · live 3D view");
    expect(html.length).toBeGreaterThan(200_000);
    expect(html).not.toMatch(/<script[^>]+src=/);
  }, 60_000);

  it("the auto front lists its upstream's tools with their _meta, the scene tool too", async () => {
    const { ctx, tools } = served();
    const annotations = new Map(tools.map((t) => [t.name, t.annotations]));
    const c = await clientOf(
      (await createAutoServer({ name: "nuocad", version: "test", annotations, headless: () => headlessUpstream({ name: "nuocad", version: "test", context: ctx, tools: [...nuocadTools(), ...tools], resources: [viewerResource()] }) })).server,
    );
    const listed = (await c.listTools()).tools;
    expect(listed.find((t) => t.name === SCENE_TOOL)?._meta).toEqual({ ui: { resourceUri: VIEWER_URI, visibility: ["app"] } });
    expect(listed.find((t) => t.name === SHOW_TOOL)?._meta).toEqual({ ui: { resourceUri: VIEWER_URI } });
    const html = (await c.readResource({ uri: VIEWER_URI })).contents[0] as { mimeType: string; _meta: Record<string, unknown> };
    expect(html.mimeType).toBe(APP_MIME);
    expect(html._meta).toMatchObject({ ui: { prefersBorder: false } });
    await c.close();
  });
});

describe("the bridge's relay", () => {
  it("serves the view's HTML itself and lists the view's tools, with no tab linked", async () => {
    const { url } = await bridge({ headlessRuntime: false });
    const c = await agent(url);
    const names = (await c.listTools()).tools.map((t) => t.name);
    expect(names).toContain(SHOW_TOOL);
    expect(names).toContain(SCENE_TOOL);
    expect((await c.listResources()).resources.map((r) => r.uri)).toContain(VIEWER_URI);
    await c.subscribeResource({ uri: VIEWER_URI }); // a client may subscribe to whatever it was listed
    const html = (await c.readResource({ uri: VIEWER_URI })).contents[0] as { text: string; mimeType: string };
    expect(html.mimeType).toBe(APP_MIME);
    expect(html.text).toContain("NuoCAD · live 3D view");
    const r = await c.callTool({ name: SHOW_TOOL, arguments: {} });
    expect(r.isError).toBe(true);
    expect((structured(r)["error"] as { code: string }).code).toBe("Unavailable");
    expect(text(r)).toContain("no NuoCAD tab");
    // What the view says it is not live for.
    const scene = await c.callTool({ name: SCENE_TOOL, arguments: {} });
    expect(scene.isError).toBe(true);
    expect((structured(scene)["error"] as { code: string }).code).toBe("Unavailable");
    expect(text(scene)).toContain("no NuoCAD tab");
  });

  it("lists no live 3D view for a tab linked through an older bridge, which cannot serve its page", async () => {
    const { url, token } = await bridge({ headlessRuntime: false });
    const { ctx, tools } = served();
    // A bridge up to v0.3.0 names no pages in its hello.
    const older: typeof fetch = async (input, init) => {
      const res = await fetch(input, init);
      if (!String(input).includes("/v1/tab/requests") || !res.body) return res;
      const text = res.body.pipeThrough(new TextDecoderStream()).pipeThrough(new TransformStream<string, string>({ transform: (s, out) => out.enqueue(s.replace(/,"pages":\[[^\]]*\]/, "")) }));
      return new Response(text.pipeThrough(new TextEncoderStream()), { status: res.status, headers: res.headers });
    };
    const t = tab(url, token, ctx, { tools: [...nuocadTools(), ...tools], fetch: older });
    await t.reach("linked");
    const c = await agent(url);
    const names = (await c.listTools()).tools.map((x) => x.name);
    expect(names).toEqual(expect.arrayContaining(["execute", "screenshot", "view"]));
    expect(names).not.toContain(SHOW_TOOL);
    expect(names).not.toContain(SCENE_TOOL);
  });

  it("relays the view's scene calls to a linked tab", async () => {
    const { url, token } = await bridge({ headlessRuntime: false });
    const { ctx, tools } = served();
    const t = tab(url, token, ctx, { tools: [...nuocadTools(), ...tools] });
    await t.reach("linked");
    const c = await agent(url);
    const listed = (await c.listTools()).tools;
    expect(listed.find((t) => t.name === SCENE_TOOL)?._meta).toEqual({ ui: { resourceUri: VIEWER_URI, visibility: ["app"] } });
    const shown = await c.callTool({ name: SHOW_TOOL, arguments: {} });
    expect(structured(shown)).toMatchObject({ viewer: VIEWER_URI, bodies: ["Plate", "Pin"] });
    const a = structured(await c.callTool({ name: SCENE_TOOL, arguments: {} })) as unknown as SceneAnswer;
    expect(a.scene?.bodies.map((b) => b.name)).toEqual(["Plate", "Pin"]);
    const b = structured(await c.callTool({ name: SCENE_TOOL, arguments: { since: a.key } })) as unknown as SceneAnswer;
    expect(b.scene).toBeNull();
    // The view's polls are not the agent at work: the tab's status chip shows the agent's own call alone.
    expect(t.calls).toEqual([{ tool: SHOW_TOOL, intent: null }, null]);
    // The tab lists no such resource: the relay answers it.
    expect(((await c.readResource({ uri: VIEWER_URI })).contents[0] as { mimeType: string }).mimeType).toBe(APP_MIME);
  });
});
