// The sketch commands made for agents through the MCP tools (docs/plans/2027-01-01-agent-command-interfaces.md): what a read
// offers is sent as it stands, a tried change is made at the revision it was tried at, and the features on a sketch follow.

import { expect, it } from "vitest";
import { callTool, nuocadTools, toolContext } from "../src/lib/mcp.js";
import { CadRuntime } from "../src/runtime/runtime.js";
import { kernel, solver } from "./support.js";

type Said = Record<string, any>;

function agent() {
  const runtime = new CadRuntime(kernel, solver);
  runtime.handle({ kind: "new" });
  const ctx = toolContext(runtime), tools = nuocadTools();
  const call = async (tool: string, args: Said) => (await callTool(tools, tool, args, ctx)) as { structured: Said; text: string; isError?: boolean };
  const good = async (tool: string, args: Said) => { const r = await call(tool, args); expect(r.isError, r.text).toBeFalsy(); return r.structured; };
  const revision = async () => (await good("get_state", {}))["revision"] as number;
  return {
    call, good, revision,
    run: async (id: string, params: Said = {}) => good("execute", { id, params, intent: id, expected_revision: await revision() }),
    read: async (id: string, params: Said = {}) => (await good("read", { id, params }))["value"] as Said,
  };
}

it("makes a roughly drawn profile a sized one, each step shown before it is made, and the shaft on it follows", async () => {
  const a = agent();
  const sketch = (await a.run("sketch.create", { plane: "XY", name: "Shaft" }))["feature"] as string;
  const axis = (await a.run("sketch.line", { points: [[0, 0], [60, 0]], construction: true, connect: false }))["created"].curves[0] as string;
  const sides = (await a.run("sketch.line", { points: [[0, 0], [0, 8], [60, 8.2], [60, 0.004]], connect: false }))["created"].curves as string[];
  await a.run("sketch.line", { points: [[60, 0.004], [0, 0]], connect: false });
  const revision = await a.revision();
  // What is loose is tied, but only after a look at it.
  const ties = { id: "sketch.loose_ends.tie", params: {} };
  const tried = await a.read("edit.try", ties);
  expect(tried).toMatchObject({ would: "land", revision });
  expect(await a.revision()).toBe(revision);
  expect((await a.good("execute", { ...ties, intent: "tie", expected_revision: revision }))["tied"].length).toBe(tried["result"].tied.length);
  expect((await a.call("execute", { ...ties, intent: "tie", expected_revision: revision })).structured["error"]).toMatchObject({ code: "Conflict" });
  // The top is nearly parallel to the axis: the read says so first, and its call is sent as it stands.
  const options = (await a.read("sketch.constrainer", { entities: [axis, sides[1]] }))["options"] as Said[];
  const best = options.find((o) => o["type"] === "parallel")!;
  expect(best["effect"]).toBe("adds");
  await a.good("execute", { ...best["call"], intent: "along the axis", expected_revision: await a.revision() });
  expect(await a.run("sketch.auto_constrain_from_datum", { datum: "origin" })).toMatchObject({ dof: 0 });
  const shown = (await a.read("sketch.inspect"))["constraints"] as Said[];
  expect(shown.some((c) => c["type"] === "parallel")).toBe(true);
  await a.run("sketch.finish");
  await a.run("solid.revolve", { sketch, axis: { sketch, curve: axis }, name: "Shaft" });
  const volume = async () => (await a.read("inspect.measure", { body: "Shaft" }))["bodies"][0].measures.volume_mm3 as number;
  const before = await volume(), at = await a.revision();
  // Shown or not, the body stays as it is, and a finished sketch is not opened where nothing is to change.
  const same = await a.run("sketch.loose_ends.tie", { sketch: "Shaft" });
  expect(same).toMatchObject({ feature: "", tied: [] });
  expect(await a.revision()).toBe(at);
  expect(await volume()).toBe(before);
});

it("holds a section on its path, by a crossing the refusal names, and says when that one is lost", async () => {
  const a = agent();
  await a.run("sketch.create", { plane: "XZ", name: "Course" });
  const drawn = await a.run("sketch.spline.fit_point", { points: [[-10, 0], [20, 0], [20, -40], [-10, -40]] }), curve = { sketch: "Course", curve: drawn["created"].curves[0] as string };
  await a.run("sketch.finish");
  const section = (await a.run("sketch.create", { plane: "YZ", name: "Section" }))["feature"] as string;
  const point = (await a.run("sketch.circle.center", { center: [9, 7], radius: 3 }))["created"].points[0] as string;
  const revision = await a.revision(), asked = { id: "sketch.constraint.pierce", params: { point, curve } };
  const no = (await a.call("execute", { ...asked, intent: "which?", expected_revision: revision })).structured["error"];
  expect(no).toMatchObject({ code: "BadParams" });
  expect(no.what).toMatch(/2 times: choose one/);
  const params = { point, curve, crossing: 2 };
  const tried = await a.read("edit.try", { id: asked.id, params });
  expect(tried).toMatchObject({ would: "land", revision, result: { crossing: 2 } });
  const made = await a.good("execute", { id: asked.id, params, intent: "the upper one", expected_revision: revision });
  expect(made["at"]).toEqual(tried["result"].at);
  await a.run("sketch.finish");
  // The curve is lifted off the wall: the step fails, says why, and says so again where the references are listed.
  const at = await a.revision();
  await a.good("amend", { step_id: drawn["feature"], params: { points: [[5, 0], [20, 0], [20, -40], [5, -40]] }, intent: "off the wall", expected_revision: at });
  const row = (await a.read("sketch.references", { sketch: section }))["references"][0];
  expect(row).toMatchObject({ status: "lost" });
  expect(row.reason).toMatch(/no longer crosses/);
  await a.good("amend", { step_id: drawn["feature"], params: { points: [[-10, 0], [20, 0], [20, -40], [-12, -40]] }, intent: "back on it", expected_revision: await a.revision() });
  expect((await a.read("sketch.references", { sketch: section }))["references"][0]).toMatchObject({ status: "current", crossing: { number: 2, of: 2 } });
});

it("turns a spline at one point, tried first, and the body on it follows while the rest of the curve keeps its tangents", async () => {
  const a = agent();
  const sketch = (await a.run("sketch.create", { plane: "XY", name: "Lift" }))["feature"] as string;
  const points = (await a.run("sketch.spline.fit_point", { points: [[0, 10], [20, 12], [40, 24], [60, 24]] }))["created"].points as string[];
  await a.run("sketch.line", { points: [points[3], [60, 0], [0, 0], points[0]], connect: false });
  const spline = async () => ((await a.read("sketch.inspect", { sketch }))["curves"] as Said[]).find((c) => c["id"] === "s1")!;
  const before = (await spline())["tangents"] as Said[];
  expect(before.map((t) => t["point"])).toEqual(points);
  const params = { curve: "s1", set: [{ point: points[3], direction: 0 }] }, revision = await a.revision();
  const tried = await a.read("edit.try", { id: "sketch.spline.handles", params });
  expect(tried).toMatchObject({ would: "land", revision });
  expect((await spline())["tangents"]).toEqual(before);
  const made = await a.good("execute", { id: "sketch.spline.handles", params, intent: "level at the end", expected_revision: revision });
  expect(made["moved"]).toEqual(tried["result"].moved);
  expect(made["moved"].mm).toBeGreaterThan(0.1);
  const after = (await spline())["tangents"] as Said[];
  expect(after[3]!["direction"]).toBeCloseTo(0, 9);
  after.slice(0, 3).forEach((t, i) => expect(t["direction"]).toBeCloseTo(before[i]!["direction"], 9));
  await a.run("sketch.finish");
  await a.run("solid.extrude", { sketch, distance: 5, name: "Cam" });
  const volume = async () => (await a.read("inspect.measure", { body: "Cam" }))["bodies"][0].measures.volume_mm3 as number;
  const level = await volume();
  await a.run("sketch.spline.handles", { sketch, curve: "s1", remove: true });
  expect(Math.abs((await volume()) - level)).toBeGreaterThan(1);
  await a.run("edit.undo");
  expect(await volume()).toBeCloseTo(level, 6);
});

it("edits a placed group in one step, tried first, with the rest of the sketch and its place untouched", async () => {
  const a = agent();
  const sketch = (await a.run("sketch.create", { plane: "XY", name: "Plate" }))["feature"] as string;
  await a.run("sketch.rectangle.two_point", { p0: [0, 0], p1: [80, 50] });
  const sides = (await a.run("sketch.rectangle.two_point", { p0: [25, 15], p1: [55, 35] }))["created"].curves as string[];
  const group = (await a.run("sketch.group.make", { curves: sides, name: "Window" }))["group"] as string;
  await a.run("sketch.transform", { entities: [sides[0]], angle: 20, center: [40, 25] });
  const inspect = async () => a.read("sketch.inspect", { sketch }), before = await inspect(), revision = await a.revision();
  const call = (edits: Said[]) => ({ id: "sketch.group.open", params: { group, edits } });
  const reaching = (await a.call("execute", { ...call([{ command: "sketch.delete", params: { entities: ["l1"] } }]), intent: "no", expected_revision: revision })).structured["error"];
  expect(reaching).toMatchObject({ code: "BadParams" });
  expect(reaching.what).toMatch(/edits\[0\].*`l1` is outside group Window/);
  const edits = [{ command: "sketch.fillet", params: { point: `${sides[0]}.end`, radius: 4 } }, { command: "sketch.dimension", params: { entities: ["$0.created.curves.0"], type: "radius", value: 5 } }];
  const wrong = (await a.call("execute", { ...call(edits), intent: "no", expected_revision: revision })).structured["error"];
  expect(wrong.what).toMatch(/edits\[1\]/);
  const tried = await a.read("edit.try", call(edits.slice(0, 1)));
  expect(tried).toMatchObject({ would: "land", revision });
  expect(await inspect()).toEqual(before);
  const made = await a.good("execute", { ...call(edits.slice(0, 1)), intent: "a round corner", expected_revision: revision });
  expect(made["added"]).toEqual(tried["result"].added);
  const after = await inspect(), of = (s: Said, id: string) => (s["curves"] as Said[]).find((c) => c["id"] === id);
  for (const id of ["l1", "l2", "l3", "l4", made["axis"]]) expect(of(after, id)).toEqual(of(before, id));
  expect((after["groups"] as Said[])[0]).toMatchObject({ id: group, curves: made["curves"], held: made["held"] });
  expect((await a.call("execute", { ...call(edits.slice(0, 1)), intent: "again", expected_revision: revision })).structured["error"]).toMatchObject({ code: "Conflict" });
  await a.run("edit.undo");
  expect(await inspect()).toMatchObject({ curves: before["curves"], groups: before["groups"] });
});

it("draws a part's outline within a tolerance, and tells when the part has moved away from it", async () => {
  const a = agent();
  await a.run("sketch.create", { plane: "XY", name: "Base" });
  const circle = (await a.run("sketch.circle.center", { center: [0, 0], radius: 10 }))["feature"] as string;
  await a.run("sketch.finish");
  const post = (await a.run("solid.extrude", { distance: 40, name: "Post" }))["feature"] as string;
  const sketch = (await a.run("sketch.create", { plane: { origin: [0, 0, 20], x_dir: [1, 0, 0], y_dir: [0, 0.8, 0.6] }, name: "Cut" }))["feature"] as string;
  const call = { id: "sketch.fit_curves_to_section", params: { sketch, body: { step: post }, curves: "arcs", tolerance: 0.05 } }, revision = await a.revision();
  const tried = await a.read("edit.try", call);
  expect(tried).toMatchObject({ would: "land", revision });
  expect((await a.read("sketch.inspect", { sketch }))["curves"]).toEqual([]);
  const made = await a.good("execute", { ...call, intent: "the cut", expected_revision: revision });
  expect(made["contours"]).toEqual(tried["result"].contours);
  expect(made["deviation_mm"]).toBeLessThanOrEqual(0.05);
  const fit = made["feature"] as string, off = async () => (await a.read("sketch.section_deviation", { sketch }))["fits"][0] as Said;
  expect(await off()).toMatchObject({ step: fit, status: "within" });
  const again = (await a.call("execute", { ...call, intent: "twice", expected_revision: revision })).structured["error"];
  expect(again).toMatchObject({ code: "Conflict" });
  // The post is made thinner: the curves stay, and the read says by how much they are off.
  await a.good("amend", { step_id: circle, params: { radius: 9 }, intent: "thinner", expected_revision: await a.revision() });
  const now = await off();
  expect(now["status"]).toBe("off");
  expect(now["deviation_mm"]).toBeGreaterThan(0.9);
  await a.good("amend", { step_id: fit, params: { tolerance: 0.02 }, intent: "fitted again", expected_revision: await a.revision() });
  expect(await off()).toMatchObject({ status: "within", tolerance: 0.02 });
});

it("gives a sketch another one's contents once it is said which line stands for the one a part is built on", async () => {
  const a = agent();
  await a.run("sketch.create", { plane: "XY", name: "Plan" });
  await a.run("sketch.rectangle.two_point", { p0: [0, 0], p1: [20, 10] });
  await a.run("sketch.finish");
  const plate = (await a.run("solid.extrude", { distance: 5, name: "Plate" }))["feature"] as string;
  await a.run("sketch.create", { plane: { face: { step: plate, role: "side:l2" } }, name: "Pin" });
  await a.run("sketch.circle.center", { center: [5, 2.5], radius: 1 });
  await a.run("sketch.finish");
  await a.run("sketch.create", { plane: "XY", name: "Longer" });
  await a.run("sketch.line", { points: [[30, 10], [0, 10], [0, 0], [30, 0]], closed: true });
  await a.run("sketch.finish");
  const revision = await a.revision(), call = (more: Said = {}) => ({ id: "sketch.replace", params: { sketch: "Plan", from: "Longer", ...more }, intent: "the longer outline", expected_revision: revision });
  const error = (await a.call("execute", call())).structured["error"] as Said;
  expect(error).toMatchObject({ code: "BadParams" });
  const lost = error["context"]["unmatched"][0] as Said, side = (lost["candidates"] as Said[]).find((c) => c["at"][0] === 30)!;
  expect(lost).toMatchObject({ id: "l2", type: "line", at: [20, 5] });
  expect(await a.revision()).toBe(revision);
  const map = [{ id: lost["id"], from: side["from"] }], { intent: _i, expected_revision: _r, ...tried } = call({ map });
  void _i, void _r;
  expect(await a.read("edit.try", tried)).toMatchObject({ would: "land", revision });
  const made = await a.good("execute", call({ map }));
  expect(made["references"]["changed"]).toContainEqual(expect.objectContaining({ feature: "Pin", change: "moved", moved_mm: 10 }));
  expect(made["impact"]["bodies"]).toMatchObject([{ body: "Plate", after: { volume_mm3: expect.closeTo(1500, 6) } }]);
  expect((await a.call("execute", call({ map }))).structured["error"]).toMatchObject({ code: "Conflict" });
});

it("describes the commands, and refuses what it cannot do without changing the design", async () => {
  const a = agent();
  await a.run("sketch.create", { plane: "XY" });
  const l = (await a.run("sketch.line", { points: [[0, 0], [10, 0]] }))["created"].curves[0] as string;
  for (const id of ["sketch.toggle_diameter", "sketch.loose_ends.tie", "sketch.auto_constrain_from_datum", "sketch.constrainer", "sketch.constraint.pierce", "sketch.spline.handles", "sketch.group.open", "sketch.fit_curves_to_section", "sketch.section_deviation", "sketch.replace"]) expect((await a.good("describe_command", { id }))["id"] ?? id).toBe(id);
  const at = await a.revision();
  for (const [id, params] of [["sketch.toggle_diameter", { constraint: "nope", diameter: true }], ["sketch.loose_ends.tie", { points: [`${l}.start`, "nope"] }], ["sketch.auto_constrain_from_datum", { datum: l }]] as const) {
    expect((await a.call("execute", { id, params, intent: "no", expected_revision: at })).structured["error"], id).toMatchObject({ code: "BadParams" });
  }
  expect((await a.call("read", { id: "sketch.constrainer", params: { entities: ["nope"] } })).structured["error"]).toMatchObject({ code: "BadParams" });
  expect(await a.revision()).toBe(at);
});
