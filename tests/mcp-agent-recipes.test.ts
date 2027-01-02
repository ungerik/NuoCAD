// Features inspected, edited, renamed, copied and carried to another design through the MCP tools
// (docs/plans/2027-01-01-shared-agent-operations.md): what a recipe lands is measured against the originals.

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { agentClient, reopened, type AgentClient, type Said } from "./agent-client.js";
import { copiedStep } from "../src/ops/historyCopy.js";
import { FOLLOWS } from "../src/ops/agent/recipe.js";
import { loadableCommands } from "../src/ops/cadops.js";
import { expectClose } from "./support.js";

/** A plate of a dimensioned sketch, `w` wide, with a filleted edge and a hole, in the design itself. */
async function plate(w = "40 mm") {
  const a = agentClient();
  await a.run("parameters.add", { name: "w", expression: w });
  await a.run("parameters.add", { name: "half", expression: "w / 2" });
  const sketch = (await a.run("sketch.create", { plane: "XY", name: "Outline" }))["feature"] as string;
  const rect = (await a.run("sketch.rectangle.two_point", { p0: [0, 0], p1: [30, 20] }))["created"];
  const dimension = await a.run("sketch.dimension", { entities: [rect.curves[0]], type: "length", value: "w" });
  await a.run("sketch.finish", {});
  const body = (await a.run("solid.extrude", { sketch, distance: "half / 4", name: "Plate" }))["feature"] as string;
  const edges = (await a.read("model.edges", { body: "Plate" }))["edges"] as Said[];
  const upright = edges.find((e) => Math.abs(e["mid"][2] - 2.5) < 1e-6)!["edge"];
  const fillet = (await a.run("solid.fillet", { edges: [upright], radius: 3 }))["feature"] as string;
  return { a, sketch, body, fillet, dimension: dimension["feature"] as string };
}
const volume = async (a: AgentClient, body: string) => (await a.measure(body))["volume_mm3"] as number;

it("inspects features with their expressions and edits several of them as one change", async () => {
  const { a, sketch, body, fillet, dimension } = await plate();
  const seen = await a.read("timeline.inspect", { features: [body, "Outline"] });
  expect(seen["total"]).toBe(2);
  const [outline, extrude] = seen["features"];
  expect(outline).toMatchObject({ feature: sketch, name: "Outline", status: "ok", used_by: [{ feature: body }], inputs: [{ step: dimension, expression: "w", is: 40 }] });
  expect(extrude).toMatchObject({ command: "solid.extrude", definition: { distance: "half / 4" }, inputs: [{ value: "distance", expression: "half / 4", is: 5 }], uses: [{ feature: sketch }], used_by: [{ feature: fillet }], bodies: ["Plate"] });

  const before = await volume(a, "Plate"), revision = await a.revision();
  const r = await a.run("timeline.edit", { edits: [{ feature: body, set: { distance: 10 } }, { feature: fillet, set: { radius: 2 } }, { feature: dimension, set: { value: 50 } }] });
  expect(r["edited"].map((e: Said) => e["changed"])).toEqual([["distance"], ["radius"], ["value"]]);
  expectClose(await volume(a, "Plate"), 50 * 20 * 10 - (4 - Math.PI) * 10, 1e-6);
  // One undo takes all of it back.
  await a.run("edit.undo", {});
  expectClose(await volume(a, "Plate"), before, 1e-9);

  // A whole definition: what it leaves out goes back to its default.
  const own = (await a.read("timeline.inspect", { features: [body] }))["features"][0].definition;
  await a.run("timeline.edit", { edits: [{ feature: body, definition: { ...own, distance: 8, name: "Plate" } }] });
  expect((await a.read("timeline.inspect", { features: [body] }))["features"][0]).toMatchObject({ feature: body, position: 1, definition: { distance: 8 }, used_by: [{ feature: fillet }] });

  // A change that breaks the fillet is refused as a whole, unless that is wanted; the second edit's fault leaves the first undone.
  const now = await a.log();
  const broke = await a.refused("timeline.edit", { edits: [{ feature: body, set: { distance: 9 } }, { feature: fillet, set: { radius: 300 } }] });
  expect(["/edits/1/set/radius", "/allow_errors", "/edits/1"]).toContain(broke["context"].pointer);
  expect((await a.refused("timeline.edit", { edits: [{ feature: body, set: { "distance.deep.er": 1 } }] }))["context"].pointer).toBe("/edits/0/set/distance.deep.er");
  expect((await a.refused("timeline.edit", { edits: [{ feature: "Nothing", set: { distance: 1 } }] }))["context"].pointer).toBe("/edits/0/feature");
  expect(await a.log()).toBe(now);
  // A stale revision is refused like any other change's.
  const stale = await a.bad("execute", { id: "timeline.edit", params: { edits: [{ feature: body, set: { distance: 9 } }] }, intent: "late", expected_revision: revision });
  expect(stale["code"]).toBe("Conflict");
});

it("copies features beside the originals, and carries them to another design as a recipe", async () => {
  const { a, body, fillet } = await plate();
  const one = await volume(a, "Plate"), box = (await a.measure("Plate"))["bbox"];
  const r = await a.run("timeline.paste", { features: ["Outline", body, fillet], translate: [0, 100, 7] });
  expect(r["features"]).toHaveLength(3);
  const copy = r["bodies"]["Plate"] as string;
  expect(copy).toBe("Plate (2)");
  const there = (await a.measure(copy));
  expectClose(there["volume_mm3"], one, 1e-9);
  expectClose(there["bbox"].min, [box.min[0], box.min[1] + 100, box.min[2] + 7], 1e-7);
  // The copies follow the same parameter, and only the copy's own extrude changes the copy.
  await a.run("parameters.change", { changes: { w: "60 mm" } });
  expectClose(await volume(a, copy), await volume(a, "Plate"), 1e-9);
  const was = await volume(a, "Plate");
  await a.run("timeline.edit", { edits: [{ feature: r["features"][1].feature, set: { distance: 1 } }] });
  expectClose(await volume(a, "Plate"), was, 1e-9);
  expect(await volume(a, copy)).toBeLessThan(was / 3);

  // The whole part as data, landed in an empty design under a file's round trip of JSON.
  const script = JSON.parse(JSON.stringify(await a.read("timeline.export_script", { features: [fillet], build_on: "include" })))["recipe"];
  expect(script).toMatchObject({ format: "nuocad-recipe/1", uses: [], parameters: [{ name: "w", expression: "60 mm" }, { name: "half", expression: "w / 2" }] });
  const b = agentClient();
  const landed = await b.run("timeline.paste", { recipe: script });
  expect(landed["parameters"]).toEqual({ added: ["w", "half"], renamed: {}, kept_ours: [] });
  expectClose(await volume(b, "Plate"), was, 1e-9);
  await b.run("parameters.change", { changes: { w: "30 mm" } });
  expectClose((await b.measure("Plate"))["bbox"].max[0], 30, 1e-9);

  // Again there: the parameter has another value now, which is the caller's to settle.
  const clash = await b.refused("timeline.paste", { recipe: script });
  expect(clash["context"]).toMatchObject({ pointer: "/parameters", parameter: "w" });
  const own = await b.run("timeline.paste", { recipe: script, parameters: "rename" });
  expect(own["parameters"].renamed).toEqual({ w: "w_2", half: "half_2" });
  expectClose(await volume(b, own["bodies"]["Plate"]), was, 1e-9);
  const ours = await b.run("timeline.paste", { recipe: script, parameters: "keep_ours" });
  expectClose(await volume(b, ours["bodies"]["Plate"]), await volume(b, "Plate"), 1e-9);
});

it("lands one recorded feature on another body, at a place in the timeline, or not at all", async () => {
  const { a, body, fillet } = await plate();
  const script = (await a.read("timeline.export_script", { features: [fillet] }))["recipe"];
  expect(script["uses"]).toMatchObject([{ step: body, body: "Plate" }]);
  // Without what it builds on it says what is missing.
  const b = agentClient();
  const missing = await b.refused("timeline.paste", { recipe: script });
  expect(missing["context"]).toMatchObject({ pointer: `/uses/${body}`, uses: [{ step: body }] });
  expect(await b.revision()).toBe(0);

  const sketch = (await b.run("sketch.create", { plane: "XY" }))["feature"];
  await b.run("sketch.rectangle.two_point", { p0: [0, 0], p1: [50, 50] });
  await b.run("sketch.finish", {});
  const block = (await b.run("solid.extrude", { sketch, distance: 30, name: "Block" }))["feature"];
  await b.run("solid.box", { corner: [100, 0, 0], length: 5, width: 5, height: 5, name: "Last" });
  const r = await b.run("timeline.paste", { recipe: script, uses: { [body]: block }, after: block });
  expectClose(await volume(b, "Block"), 50 * 50 * 30 - (4 - Math.PI) * 9 / 4 * 30, 1e-6);
  const order = (await b.read("timeline.inspect"))["features"].map((f: Said) => f["command"]);
  expect(order).toEqual(["sketch.create", "solid.extrude", "solid.fillet", "solid.box"]);
  expect(r["impact"]).toBeDefined();
  // A step that does not build leaves nothing.
  const log = await b.log(), big = { ...script, steps: script.steps.map((s: Said) => ({ ...s, params: { ...s["params"], radius: 400 } })) };
  expect((await b.refused("timeline.paste", { recipe: big, uses: { [body]: block } }))["what"]).toMatch(/does not build here/);
  expect(await b.log()).toBe(log);
  expect((await b.refused("timeline.paste", { recipe: script, features: [block] }))["context"].pointer).toBe("/features");
});

it("renames features and bodies, and what refers to them goes on", async () => {
  const { a, body, fillet } = await plate();
  const r = await a.run("timeline.rename", { names: [{ feature: body, name: "Base plate" }, { feature: "Outline", name: "Profile" }] });
  expect(r["renamed"]).toMatchObject([{ was: "Extrude1", name: "Base plate" }, { was: "Outline", name: "Profile" }]);
  expect((await a.read("timeline.inspect", { features: ["Base plate"] }))["features"][0]).toMatchObject({ feature: body, uses: [{ name: "Profile" }], used_by: [{ feature: fillet }] });
  expect((await a.refused("timeline.rename", { names: [{ feature: fillet, name: "base PLATE" }] }))["context"].pointer).toBe("/names/0/name");
  await a.run("edit.undo", {});
  expect((await a.read("timeline.inspect", { features: [body] }))["features"][0].name).toBe("Extrude1");

  const cut = await a.run("solid.box", { corner: [5, 5, 0], length: 5, width: 5, height: 50, operation: "cut", targets: ["Plate"] });
  const was = await volume(a, "Plate");
  const named = await a.run("body.rename", { body: "Plate", name: "Cover" });
  expect(named).toMatchObject({ body: "Cover", was: "Plate", maker: body });
  expectClose(await volume(a, "Cover"), was, 1e-9);
  await a.run("timeline.edit", { edits: [{ feature: cut["feature"], set: { length: 10 } }] });
  expect(await volume(a, "Cover")).toBeLessThan(was);
  const two = await a.run("solid.pattern.rectangular", { bodies: ["Cover"], dir1: [0, 0, 1], count1: 3, spacing1: 50 });
  const third = two["created_bodies"][1];
  await a.run("body.rename", { body: third, name: "Top cover" });
  const names = ((await a.read("document.inspect"))["bodies"] as Said[]).map((b) => b["name"]);
  expect(names).toEqual(expect.arrayContaining(["Cover", two["created_bodies"][0], "Top cover"]));
  expect(names).not.toContain(third);
  expect((await a.refused("body.rename", { body: "Cover", name: "Top cover" }))["context"].pointer).toBe("/name");
});

it("gives the commands as TypeScript that a compiler checks a script against", async () => {
  const a = agentClient();
  const r = await a.good("describe_command", { commands: ["solid.box", "inspect.measure", "timeline.*", "sketch.line"], as: "typescript" });
  expect(r["commands"]).toEqual(expect.arrayContaining(["solid.box", "inspect.measure", "timeline.edit", "timeline.paste", "sketch.line"]));
  const script = (call: string) => `import type { NuocadClient } from "./nuocad.js";\nexport async function part(cad: NuocadClient) { ${call} }\n`;
  const dir = mkdtempSync(join(tmpdir(), "nuocad-types-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const problems = (call: string): string => {
    writeFileSync(join(dir, "nuocad.ts"), r["declarations"] as string);
    writeFileSync(join(dir, "part.ts"), script(call));
    const ran = spawnSync(join(import.meta.dirname, "../node_modules/.bin/tsc"), ["--strict", "--noEmit", "--target", "es2022", "--module", "esnext", "--moduleResolution", "bundler", "--types", "", "part.ts"], { cwd: dir, encoding: "utf8" });
    return ran.status === 0 ? "" : ran.stdout;
  };
  expect(problems(`await cad.execute({ id: "solid.box", params: { length: 10, width: "w / 2", height: 5 }, intent: "a box", expected_revision: 0 }); const m = await cad.read({ id: "inspect.measure", params: {} }); return m.revision + 1;`)).toBe("");
  expect(problems(`await cad.execute({ id: "timeline.edit", params: { edits: [{ feature: "Box1", set: { length: 12 } }] }, intent: "longer", expected_revision: 1 }); await cad.batch({ steps: [{ id: "solid.box", params: { length: 1, width: 1, height: 1, targets: "$0" } }], intent: "x", expected_revision: 1 });`)).toBe("");
  expect(problems(`await cad.execute({ id: "solid.box", params: { length: 10, width: 5, hight: 5 }, intent: "a box", expected_revision: 0 });`)).toMatch(/hight/);
  expect(problems(`await cad.execute({ id: "inspect.measure", params: {}, intent: "a read", expected_revision: 0 });`)).toMatch(/TS2322/);
  expect((await a.bad("describe_command", { commands: ["solid.bxo"], as: "typescript" }))["code"]).toBe("UnknownCommand");
  expect((await a.good("describe_command", { id: "solid.box", as: "typescript" }))["declarations"]).toMatch(/"solid\.box": \{/);
}, 60_000);

it("builds in the middle of the history, and looks at any state of it, without a marker that stays", async () => {
  const { a, sketch, body, fillet } = await plate();
  const at = async (place: Said) => (await a.read("timeline.roll_to", { ...place, read: { id: "document.inspect", params: {} } }));
  const log = await a.log(), start = await at({ position: 0 }), middle = await at({ after: body }), end = await at({ position: 3 });
  expect(start).toMatchObject({ position: 0, last: null, next: { feature: sketch }, bodies: [] });
  expect(middle).toMatchObject({ position: 2, next: { feature: fillet }, bodies: [{ body: "Plate", measures: { volume_mm3: expect.closeTo(40 * 20 * 5, 6), faces: 6 } }] });
  expect(end).toMatchObject({ next: null, last: { feature: fillet }, bodies: [{ measures: { faces: 7 } }] });
  expect(await a.log()).toBe(log);
  // What upstream builds behind its marker: made and put there in one change.
  await a.good("batch", { steps: [{ id: "solid.box", params: { corner: [20, 10, 0], length: 2, width: 2, height: 30, operation: "join", targets: ["Plate"] } }, { id: "timeline.reorder_many", params: { features: ["$0"], before: fillet } }], intent: "a pin before the rounding", expected_revision: await a.revision() });
  expect((await a.read("timeline.inspect"))["features"].map((f: Said) => f["command"])).toEqual(["sketch.create", "solid.extrude", "solid.box", "solid.fillet"]);
  expect((await at({ after: body }))["bodies"][0].measures.volume_mm3).toBeCloseTo(4000, 6);
});

it("puts a feature before the step that took its edge away: that step set aside in the same change", async () => {
  const { a } = await plate();
  const edge = ((await a.read("model.edges", { body: "Plate" }))["edges"] as Said[]).find((e) => e["mid"][0] > 39 && e["mid"][1] > 19 && Math.abs(e["mid"][2] - 2.5) < 1e-6)!["edge"];
  const cut = (await a.run("solid.box", { corner: [30, 10, 0], length: 10, width: 10, height: 3, operation: "cut", targets: ["Plate"] }))["feature"];
  const was = await volume(a, "Plate");
  await a.good("batch", {
    steps: [
      { id: "timeline.suppress", params: { features: [cut], suppressed: true } },
      { id: "solid.chamfer", params: { edges: [edge], distance: 2 } },
      { id: "timeline.reorder_many", params: { features: ["$1"], before: cut } },
      { id: "timeline.suppress", params: { features: [cut], suppressed: false } },
    ], intent: "a chamfer before the cut", expected_revision: await a.revision(),
  });
  expect((await a.read("timeline.inspect"))["features"].map((f: Said) => [f["command"], f["status"]])).toEqual([["sketch.create", "ok"], ["solid.extrude", "ok"], ["solid.fillet", "ok"], ["solid.chamfer", "ok"], ["solid.box", "ok"]]);
  // What the cut leaves of the chamfered corner, 2 mm of its height.
  expectClose(await volume(a, "Plate"), was - 2 * 2 / 2 * 2, 1e-6);
});

it("refuses a step that no saved design may hold, and the design opens again", async () => {
  const { a, fillet } = await plate();
  const script = (await a.read("timeline.export_script", { features: [fillet], build_on: "include" }))["recipe"], b = agentClient(), log = await b.log();
  const with_ = (change: Said) => ({ ...script, steps: script.steps.map((s: Said, i: number) => (i ? s : { ...s, ...change })) });
  const extra = (command: string, params: Said) => ({ ...script, steps: [...script.steps, { step: "other", command, params }] });
  const last = script.steps.length;
  expect((await b.refused("timeline.paste", { recipe: extra("timeline.suppress", { steps: [script.steps[0].step], suppressed: true }) }))["context"].pointer).toBe(`/recipe/steps/${last}/command`);
  await b.refused("timeline.paste", { recipe: extra("timeline.delete", { features: [script.steps[0].step] }) });
  await b.refused("timeline.paste", { recipe: extra("solid.nothing", {}) });
  await b.refused("timeline.paste", { recipe: with_({ intent: "x".repeat(100_000) }) });
  expect(await b.log()).toBe(log);
  await b.run("timeline.paste", { recipe: script });
  expect((await reopened(b)).getState().bodies).toMatchObject([{ name: "Plate" }]);
});

it("takes the sketch along whose dimension a value reads", async () => {
  const a = agentClient();
  const sketch = (await a.run("sketch.create", { plane: "XY", name: "Master" }))["feature"] as string;
  const line = (await a.run("sketch.line", { points: [[0, 0], [12, 0]] }))["created"].curves[0];
  const size = (await a.run("sketch.dimension", { entities: [line], driven: true }))["created"].dimensions[0];
  await a.run("sketch.finish", {});
  await a.run("parameters.name_driven", { sketch, constraint: size, name: "reach" });
  const box = (await a.run("solid.box", { length: "reach", width: 5, height: 5, name: "Bar" }))["feature"];
  expect((await a.unread("timeline.export_script", { features: [box] }))["context"]).toMatchObject({ feature: sketch });
  const script = (await a.read("timeline.export_script", { features: [box], build_on: "include" }))["recipe"];
  expect(script.steps.map((s: Said) => s["command"])).toContain("sketch.create");
  const b = agentClient();
  await b.run("timeline.paste", { recipe: script });
  expectClose(await volume(b, "Bar"), 12 * 25, 1e-9);
});

it("names what comes in by names that neither design has", async () => {
  const a = agentClient(), b = agentClient();
  await a.run("parameters.add", { name: "w", expression: "10 mm" });
  await a.run("parameters.add", { name: "w_2", expression: "20 mm" });
  const box = (await a.run("solid.box", { length: "w", width: "w_2", height: 1, name: "Bar" }))["feature"];
  const script = (await a.read("timeline.export_script", { features: [box] }))["recipe"];
  await b.run("parameters.add", { name: "w", expression: "3 mm" });
  const r = await b.run("timeline.paste", { recipe: script, parameters: "rename" });
  expect(r["parameters"]).toMatchObject({ renamed: { w: "w_3" } });
  expectClose(await volume(b, "Bar"), 200, 1e-9);
});

it("asks which component is meant where two have the name", async () => {
  const { a, fillet } = await plate();
  const script = (await a.read("timeline.export_script", { features: [fillet], build_on: "include" }))["recipe"], b = agentClient();
  const first = (await b.run("component.create", { name: "Arm", parent: "root" }))["component"];
  const under = (await b.run("component.create", { name: "Case", parent: "root" }))["component"];
  const second = (await b.run("component.create", { name: "Arm", parent: under }))["component"];
  const no = await b.refused("timeline.paste", { recipe: script, component: "Arm" });
  expect(no["context"].pointer).toBe("/component");
  expect(JSON.stringify(no)).toContain(second);
  await b.run("timeline.paste", { recipe: script, component: second });
  expect((await b.read("component.properties", { component: second }))["bodies"]).toHaveLength(1);
  expect((await b.read("component.properties", { component: first }))["bodies"]).toHaveLength(0);
});

/** A 20 mm cube with a 6 × 6 pin on its top face. */
async function pinned() {
  const a = agentClient();
  const box = (await a.run("solid.box", { corner: [0, 0, 0], length: 20, width: 20, height: 20, name: "Cube" }))["feature"] as string;
  const sketch = (await a.run("sketch.create", { plane: { face: { step: box, role: "+z" } }, name: "Top" }))["feature"] as string;
  await a.run("sketch.rectangle.two_point", { p0: [2, 2], p1: [8, 8] });
  await a.run("sketch.finish", {});
  const pin = (await a.run("solid.extrude", { sketch, distance: 5, name: "Pin" }))["feature"] as string;
  return { a, features: [box, sketch, pin] };
}
it.each([["along the face's normal", [0, 0, 50], true], ["along the face", [40, 0, 0], false]] as const)("copies a sketch on a copied face: %s", async (_way, translate, follows) => {
  const { a, features } = await pinned(), was = (await a.measure("Pin"))["bbox"];
  const r = await a.run("timeline.paste", { features, translate });
  const box = async () => (await a.measure(r["bodies"]["Pin"]))["bbox"], now = await box();
  for (const k of [0, 1, 2]) expectClose(now.min[k], was.min[k] + translate[k]!, 1e-9);
  expect(JSON.stringify(r["warnings"] ?? []).includes("does not follow the face or plane")).toBe(!follows);
  // The copied cube grows: a copy that follows the face goes up with it, and one that cannot stays, as the reply said.
  const cube = r["features"].find((f: Said) => f["from"] === features[0]).feature;
  await a.run("timeline.edit", { edits: [{ feature: cube, set: { height: 30 } }] });
  expectClose((await box()).min[2], now.min[2] + (follows ? 10 : 0), 1e-9);
  expectClose((await a.measure("Pin"))["bbox"].min[2], was.min[2], 1e-9);
});

/** A part 100 mm along X and turned a quarter about Z, with a block, and the design itself with a cube. */
async function apart() {
  const a = agentClient();
  const cube = (await a.run("solid.box", { corner: [0, 0, 0], length: 5, width: 5, height: 5, name: "Cube" }))["feature"] as string;
  const part = (await a.run("component.create", { name: "Part", activate: true }))["component"] as string;
  const block = (await a.run("solid.box", { corner: [0, 0, 0], length: 40, width: 20, height: 10, name: "Block" }))["feature"] as string;
  await a.run("component.activate", { component: "root" });
  const occurrence = (await a.read("component.list"))["components"].find((c: Said) => c["id"] === part)["occurrences"][0]["id"] as string;
  await a.run("occurrence.ground", { occurrence, grounded: false });
  await a.run("occurrence.move", { occurrence, translate: [100, 0, 0] });
  await a.run("occurrence.move", { occurrence, axis: [0, 0, 1], angle: 90, origin: [100, 0, 0] });
  return { a, part, block, cube, occurrence };
}
it.each(["the part it is drawn on", "a third component"])("copies a sketch that moved to another component from where it is now: %s", async (where) => {
  const { a, part, block, occurrence } = await apart();
  const other = (await a.run("component.create", { name: "Other" }))["component"] as string;
  const o = (await a.read("component.list"))["components"].find((c: Said) => c["id"] === other)["occurrences"][0]["id"] as string;
  await a.run("component.activate", { component: "root" });
  await a.run("occurrence.move", { occurrence: o, translate: [0, 30, 4] });
  const sketch = (await a.run("sketch.create", { plane: { face: { step: block, role: "+z" } }, name: "Pocket" }))["feature"] as string;
  await a.run("sketch.rectangle.two_point", { p0: [2, 2], p1: [6, 9] });
  await a.run("sketch.finish", {});
  const plane = async (s: string) => (await a.read("sketch.inspect", { sketch: s }))["world_plane"] as Said, was = await plane(sketch);
  const home = where === "a third component" ? other : part;
  await a.run("component.move_features", home === part ? { to_parts: true } : { features: [sketch], component: home });
  const same = async (s: string, by: number[]) => {
    const now = await plane(s);
    for (const k of [0, 1, 2]) expectClose(now.origin[k], was.origin[k] + by[k]!, 1e-9), expectClose(now.x_dir[k], was.x_dir[k], 1e-9), expectClose(now.y_dir[k], was.y_dir[k], 1e-9);
  };
  await same(sketch, [0, 0, 0]);
  // Its points lie on that plane as well.
  const seen = await a.read("sketch.inspect", { sketch }), frame = seen["world_plane"] as Said;
  for (const q of seen["points"] as Said[]) for (const k of [0, 1, 2]) expectClose(q["world"][k], frame.origin[k] + q["at"][0] * frame.x_dir[k] + q["at"][1] * frame.y_dir[k], 1e-9);
  // In a third component it stays where it was put when the part moves on, and so does its copy.
  if (home === other) await a.run("occurrence.move", { occurrence, translate: [0, 0, 15] }), await same(sketch, [0, 0, 0]);
  for (const component of ["root", home]) for (const translate of [[0, 0, 0], [0, 50, 0]]) {
    const r = await a.run("timeline.paste", { features: [sketch], translate, component });
    await same(r["features"][0].feature, translate);
  }
  // As a recipe it goes to the same place.
  const script = (await a.read("timeline.export_script", { features: [sketch] }))["recipe"];
  await same((await a.run("timeline.paste", { recipe: script, component: home }))["features"][0].feature, [0, 0, 0]);
});
it("copies features of several components, each from where its own component stands", async () => {
  const { a, cube, block } = await apart(), corner = { Cube: [0, 50, 0], Block: [100, 50, 0] };
  // The turned part's block cannot stand square in the design by its corner.
  expect((await a.refused("timeline.paste", { features: [cube, block], translate: [0, 50, 0] }))["context"]).toMatchObject({ pointer: "/translate", step: block });
  const occurrence = (await a.read("component.list"))["components"].find((c: Said) => c["name"] === "Part")["occurrences"][0]["id"] as string;
  await a.run("occurrence.move", { occurrence, axis: [0, 0, 1], angle: -90, origin: [100, 0, 0] });
  const r = await a.run("timeline.paste", { features: [cube, block], translate: [0, 50, 0] });
  for (const name of ["Cube", "Block"] as const) {
    const now = (await a.measure(r["bodies"][name]))["bbox"];
    for (const k of [0, 1, 2]) expectClose(now.min[k], corner[name][k]!, 1e-9);
  }
});

it("takes the places and directions among a feature's values along", async () => {
  const a = agentClient();
  const outline = async (plane: unknown, name: string) => {
    const s = (await a.run("sketch.create", { plane, name }))["feature"] as string;
    await a.run("sketch.rectangle.two_point", { p0: [0, 0], p1: [6, 4] });
    await a.run("sketch.finish", {});
    return s;
  };
  // Up to a point: 7 mm, also 20 mm higher.
  const low = await outline("XY", "Low"), post = (await a.run("solid.extrude", { sketch: low, to: { point: [50, 50, 7] }, name: "Post" }))["feature"];
  const up = await a.run("timeline.paste", { features: [low, post], translate: [0, 0, 20] }), box = (await a.measure(up["bodies"]["Post"]))["bbox"];
  expectClose([box.min[2], box.max[2]], [20, 27], 1e-9);
  // A row along X of a part that is turned a quarter runs along the design's Y, and so does its copy in the design.
  const part = (await a.run("component.create", { name: "Turned", activate: true }))["component"] as string;
  const foot = await outline("XY", "Foot"), peg = (await a.run("solid.extrude", { sketch: foot, distance: 3, name: "Peg" }))["feature"];
  const row = (await a.run("solid.pattern.rectangular", { bodies: ["Peg"], dir1: [1, 0, 0], count1: 3, spacing1: 10 }))["feature"];
  const cut = (await a.run("solid.vertex_chamfer", { vertices: [{ step: peg, role: "side:l1|side:l2|top" }], distance: 1, distance2: 2, distance3: 2.5 }))["feature"];
  await a.run("component.activate", { component: "root" });
  const o = (await a.read("component.list"))["components"].find((c: Said) => c["id"] === part)["occurrences"][0]["id"] as string;
  await a.run("occurrence.ground", { occurrence: o, grounded: false });
  await a.run("occurrence.move", { occurrence: o, axis: [0, 0, 1], angle: 90, origin: [0, 0, 0] });
  const r = await a.run("timeline.paste", { features: [foot, peg, row], component: "root" }), rows = (await a.read("component.properties", { component: "root" }))["bodies"] as Said[];
  const along = (names: string[]) => rows.filter((b) => names.includes(b["name"])).map((b) => b["bbox"].min[1] as number).sort((x, y) => x - y);
  expectClose(along(["Peg", "Peg (2)", "Peg (3)"]), [0, 10, 20], 1e-9);
  expectClose(along(Object.values(r["bodies"])), [0, 10, 20], 1e-9);
  // Distances go to edges by the way these run: turned, they would change places.
  expect((await a.refused("timeline.paste", { features: [foot, peg, cut], component: "root" }))["context"]).toMatchObject({ pointer: "/translate", step: cut });
});

/** A rectangle from 0, 0 to 6, 4 in a sketch of its own on `plane`. */
async function outlined(a: AgentClient, plane: unknown, name: string): Promise<string> {
  const s = (await a.run("sketch.create", { plane, name }))["feature"] as string;
  await a.run("sketch.rectangle.two_point", { p0: [0, 0], p1: [6, 4] });
  await a.run("sketch.finish", {});
  return s;
}
const noShift = async (a: AgentClient, features: string[], step: string, more: Said = { translate: [40, 30, 0] }) =>
  expect((await a.refused("timeline.paste", { features, ...more }))["context"]).toMatchObject({ pointer: "/translate", step });

it("does not shift what takes its shape from something that stays", async () => {
  const a = agentClient(), low = await outlined(a, "XY", "Low"), post = (await a.run("solid.extrude", { sketch: low, to: { point: [50, 50, 7] }, name: "Post" }))["feature"] as string;
  const plain = (await a.run("solid.extrude", { sketch: low, distance: 3, name: "Slab" }))["feature"] as string;
  const round = (await a.run("solid.fillet", { edges: [{ step: post, role: "side:l1|side:l2" }], radius: 1 }))["feature"] as string;
  const row = (await a.run("solid.pattern.rectangular", { bodies: ["Slab"], dir1: [1, 0, 0], count1: 2, spacing1: 10 }))["feature"] as string;
  for (const one of [post, plain, round, row]) await noShift(a, [one], one);
  // The sketch goes along: so does the boss on a body that stays.
  const plate = await a.run("solid.box", { corner: [0, 0, -5], length: 80, width: 60, height: 5, name: "Plate" });
  const boss = (await a.run("solid.extrude", { sketch: low, distance: 2, operation: "join", targets: ["Plate"] }))["feature"] as string, was = await volume(a, "Plate");
  await a.run("timeline.paste", { features: [low, boss], translate: [40, 30, 0] });
  expectClose(await volume(a, "Plate"), was + 48, 1e-6);
  expect(plate["feature"]).toBeDefined();
});

it("copies what stands on a body that stays, with the edges and faces it made there", async () => {
  const a = agentClient(), plate = (await a.run("solid.box", { corner: [0, 0, 0], length: 200, width: 60, height: 10, name: "Plate" }))["feature"] as string;
  const on = async (x: number, name: string) => {
    const s = (await a.run("sketch.create", { plane: { origin: [x, 0, 10], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }, name }))["feature"] as string;
    await a.run("sketch.circle.center", { center: [10, 10], radius: 4 });
    await a.run("sketch.finish", {});
    return s;
  };
  const edgeAt = async (at: number[]) => ((await a.read("model.edges", { body: "Plate" }))["edges"] as Said[]).filter((e) => Math.abs(e["mid"][2] - at[2]!) < 1e-6 && Math.hypot(e["mid"][0] - at[0]!, e["mid"][1] - at[1]!) < 4.1)[0]!["edge"];
  /** What the features add to the plate once more, 40 mm further. */
  const again = async (features: string[], more: Said = {}) => {
    const was = await volume(a, "Plate");
    await a.run("timeline.paste", { features, translate: [0, 30, 0], ...more });
    return (await volume(a, "Plate")) - was;
  };
  const since = async (make: () => Promise<string[]>) => { const was = await volume(a, "Plate"), features = await make(); return { features, by: (await volume(a, "Plate")) - was }; };
  const bosses = await since(async () => {
    const s = await on(0, "Boss"), boss = (await a.run("solid.extrude", { sketch: s, distance: 5, operation: "join", target_features: [plate] }))["feature"];
    const top = (await a.run("solid.fillet", { edges: [await edgeAt([10, 10, 15])], radius: 1 }))["feature"], foot = (await a.run("solid.fillet", { edges: [await edgeAt([10, 10, 10])], radius: 1 }))["feature"];
    return [s, boss, top, foot];
  });
  expectClose(await again(bosses.features), bosses.by, 1e-6);
  const pocket = await since(async () => {
    const s = await on(40, "Pocket"), cut = (await a.run("solid.extrude", { sketch: s, distance: 5, direction: "negative", operation: "cut", targets: ["Plate"] }))["feature"];
    return [s, cut, (await a.run("solid.chamfer", { edges: [await edgeAt([50, 10, 10])], distance: 1 }))["feature"]];
  });
  expect(pocket.by).toBeLessThan(-200);
  expectClose(await again(pocket.features), pocket.by, 1e-6);
  const raised = await since(async () => {
    const s = await on(80, "Raised");
    return [s, (await a.run("solid.emboss", { sketch: s, depth: 2, face: { step: plate, role: "+z" } }))["feature"]];
  });
  expectClose(await again(raised.features), raised.by, 1e-6);
  const drilled = await since(async () => {
    const s = (await a.run("sketch.create", { plane: { origin: [120, 0, 10], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }, name: "Holes" }))["feature"] as string;
    const point = (await a.run("sketch.point", { point: [10, 10] }))["created"].points[0];
    await a.run("sketch.finish", {});
    return [s, (await a.run("solid.hole", { sketch: s, points: [point], diameter: 4, depth: 6, targets: ["Plate"] }))["feature"]];
  });
  expect(drilled.by).toBeLessThan(-50);
  expectClose(await again(drilled.features), drilled.by, 1e-6);
  await noShift(a, [drilled.features[1]!], drilled.features[1]!);
  // A rounding of the plate's own edge stays with the plate.
  const own = (await a.run("solid.fillet", { edges: [{ step: plate, role: "+x|+y" }], radius: 1 }))["feature"] as string;
  await noShift(a, [own], own);
});

it("drills a copied hole as deep as the original, down to a point that goes along", async () => {
  const a = agentClient(), plate = (await a.run("solid.box", { corner: [0, 0, 0], length: 30, width: 30, height: 10, name: "Plate" }))["feature"] as string;
  const s = (await a.run("sketch.create", { plane: { origin: [0, 0, 10], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }, name: "Spot" }))["feature"] as string;
  const point = (await a.run("sketch.point", { point: [10, 10] }))["created"].points[0];
  await a.run("sketch.finish", {});
  const one = (await a.run("solid.hole", { sketch: s, points: [point], diameter: 4, to: [10, 10, 6] }))["feature"] as string;
  const two = (await a.run("solid.hole", { position: [20, 20, 10], diameter: 4, to: { point: [20, 20, 7] } }))["feature"] as string;
  const r = await a.run("timeline.paste", { features: [plate, s, one, two], translate: [50, 0, 3] });
  expectClose(await volume(a, r["bodies"]["Plate"]), await volume(a, "Plate"), 1e-6);
  expectClose(await volume(a, "Plate"), 9000 - Math.PI * 4 * 7, 1e-3);
});

it("knows what a step names since it was changed in the recipe", async () => {
  const a = agentClient(), low = await outlined(a, "XY", "Low"), other = await outlined(a, "XY", "Other"), slab = (await a.run("solid.extrude", { sketch: low, distance: 5, name: "Slab" }))["feature"] as string;
  const script = (await a.read("timeline.export_script", { features: [low, slab] }))["recipe"];
  script.steps.find((x: Said) => x["step"] === slab).params.sketch = other;
  expect((await a.refused("timeline.paste", { recipe: script, translate: [0, 0, 20] }))["context"]).toMatchObject({ pointer: "/translate", step: slab });
});

it.each(["x", "y", true] as const)("keeps a sketch turned over (flip: %s) in another design and with another plane", async (flip) => {
  const a = agentClient(), plane = { origin: [0, 0, 0], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }, s = (await a.run("sketch.create", { plane, flip, name: "Over" }))["feature"] as string;
  await a.run("sketch.rectangle.two_point", { p0: [2, 3], p1: [10, 7] });
  await a.run("sketch.finish", {});
  const slab = (await a.run("solid.extrude", { sketch: s, distance: 5, name: "Slab" }))["feature"] as string, was = (await a.measure("Slab"))["bbox"];
  const script = (await a.read("timeline.export_script", { features: [s, slab] }))["recipe"], b = agentClient();
  const same = async (on: AgentClient, r: Said, by: number[]) => {
    const now = (await on.measure(r["bodies"]["Slab"]))["bbox"];
    for (const k of [0, 1, 2]) expectClose([now.min[k], now.max[k]], [was.min[k] + by[k]!, was.max[k] + by[k]!], 1e-9);
  };
  await same(b, await b.run("timeline.paste", { recipe: script, translate: [0, 0, 20] }), [0, 0, 20]);
  const sketch = script.steps.find((x: Said) => x["step"] === s);
  sketch.params.plane.origin = [50, 0, 0];
  await same(a, await a.run("timeline.paste", { recipe: script, translate: [0, 0, 20] }), [50, 0, 20]);
  // Turned back in the recipe alone.
  sketch.params.plane.origin = [0, 0, 0], delete sketch.params.flip;
  expectClose((await a.measure((await a.run("timeline.paste", { recipe: script, translate: [0, 0, 20] }))["bodies"]["Slab"]))["bbox"].min, [2, 3, 20], 1e-9);
});

it("tells curves in space from flat ones in a recipe of another design", async () => {
  const plane = { origin: [0, 0, 0], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }, a = agentClient(), b = agentClient();
  const flat = (await a.run("sketch.create", { plane, name: "Flat" }))["feature"] as string;
  const ends = [(await a.run("sketch.line", { points: [[0, 0], [2, 0]] }))["created"].curves[0], (await a.run("sketch.line", { points: [[20, 10], [20, 12]] }))["created"].curves[0]];
  await a.run("sketch.blend_curve", { a: `${ends[0]}.end`, b: `${ends[1]}.start` });
  await a.run("sketch.finish", {});
  await b.run("timeline.paste", { recipe: (await a.read("timeline.export_script", { features: [flat] }))["recipe"], translate: [0, 0, 20] });
  const coil = (await a.run("sketch.create", { plane, name: "Coil" }))["feature"] as string;
  await a.run("sketch.options", { sketch_3d: true });
  await a.run("sketch.equation_curve", { x: "10 * cos(t)", y: "10 * sin(t)", z: "t / 90", start: 0, end: 720 });
  await a.run("sketch.finish", {});
  const log = await b.log();
  expect((await b.refused("timeline.paste", { recipe: (await a.read("timeline.export_script", { features: [coil] }))["recipe"], translate: [0, 0, 20] }))["context"]).toMatchObject({ pointer: "/translate", step: coil });
  expect(await b.log()).toBe(log);
  // Also of a suppressed one, and of one this design has another state of by now.
  await a.run("timeline.suppress", { features: [coil] });
  const asleep = (await a.read("timeline.export_script", { features: [coil] }))["recipe"];
  expect(asleep.steps.some((x: Said) => x["suppressed"])).toBe(true);
  expect((await b.refused("timeline.paste", { recipe: asleep, translate: [0, 0, 20] }))["context"]).toMatchObject({ pointer: "/translate", step: coil });
  await b.run("timeline.paste", { recipe: asleep });
  expect((await b.read("timeline.inspect"))["features"].at(-1)).toMatchObject({ name: "Coil", status: "suppressed" });
});

it("takes a step called like a value, a curve called like a body, and a plane by its directions alone", async () => {
  const a = agentClient(), plane = { origin: [0, 0, 0], x_dir: [1, 0, 0], y_dir: [0, 100, 1e-8] };
  const by = (step: string) => ({ format: "nuocad-recipe/1", features: [{ feature: step, name: "Hand" }], uses: [], parameters: [], driven: [], files: [], steps: [{ step, command: "sketch.create", params: { plane, flip: true, name: "Hand" } }, { step: "end", command: "sketch.finish", params: { sketch: step } }] });
  const x = async (more: Said) => (await a.read("sketch.inspect", { sketch: (await a.run("timeline.paste", { recipe: by("x_dir"), ...more }))["features"][0].feature }))["world_plane"].x_dir as number[];
  expectClose(await x({ translate: [20, 0, 0] }), await x({}), 1e-9);
  const s = (await a.run("sketch.create", { plane: "XY", name: "Pair" }))["feature"] as string;
  const two = [(await a.run("sketch.circle.center", { center: [0, 0], radius: 2 }))["created"].curves[0], (await a.run("sketch.circle.center", { center: [9, 0], radius: 3 }))["created"].curves[0]];
  await a.run("sketch.constraint.equal", { a: two[0], b: two[1] });
  await a.run("sketch.finish", {});
  const named = (await a.run("solid.box", { corner: [50, 50, 0], length: 1, width: 1, height: 1, name: two[0] }))["feature"];
  const r = await a.run("timeline.paste", { features: [s, named], translate: [20, 0, 0] }), steps = (await a.read("timeline.inspect", { features: [r["features"][0].feature] }))["features"][0].steps as Said[];
  expect(r["bodies"]).toEqual({ [two[0]]: `${two[0]} (2)` });
  const recipe = (await a.read("timeline.export_script", { features: [r["features"][0].feature] }))["recipe"];
  expect(steps.length).toBeGreaterThan(3);
  expect(recipe.steps.find((q: Said) => q["command"] === "sketch.constraint.equal").params).toMatchObject({ a: two[0], b: two[1] });
});

it("counts no feature to a name that another one was given, and sketches by their place as ever", async () => {
  const a = agentClient(), box = async (x: number) => (await a.run("solid.box", { corner: [x, 0, 0], length: 1, width: 1, height: 1 }))["feature"] as string;
  await a.run("timeline.rename", { names: [{ feature: await box(0), name: "Box2" }] });
  const ids: string[] = [];
  for (const name of ["sketch2", undefined, undefined]) {
    ids.push((await a.run("sketch.create", { plane: "XY", ...(name ? { name } : {}) }))["feature"]);
    await a.run("sketch.finish", {});
  }
  await box(5);
  const names = ((await a.read("timeline.inspect"))["features"] as Said[]).map((f) => f["name"]), own = async (sketch: string) => (await a.read("sketch.inspect", { sketch }))["name"];
  expect(names).toEqual(["Box2", ...(await Promise.all(ids.map(own))), "Box3"]);
});

it.each(["a boss over it", "a wider hole in its place", "a hole past a body cut short"])("shifts a hole beside something suppressed: %s", async (what) => {
  const a = agentClient(), box = (await a.run("solid.box", { corner: [0, 0, 0], length: 20, width: 20, height: 10, name: "A" }))["feature"] as string;
  const beside: string[] = [];
  if (what === "a boss over it") {
    const s = await outlined(a, { origin: [2, 2, 10], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }, "Boss");
    beside.push(s, (await a.run("solid.extrude", { sketch: s, distance: 5, operation: "join", targets: ["A"] }))["feature"]);
  } else beside.push((await a.run("solid.hole", { position: what.startsWith("a wider") ? [5, 5, 10] : [18, 18, 10], diameter: 5, depth: 4 }))["feature"]);
  await a.run("timeline.suppress", { features: [beside.at(-1)] });
  if (what.startsWith("a hole past")) await a.run("timeline.edit", { edits: [{ feature: box, set: { length: 12 } }] });
  const hole = (await a.run("solid.hole", { position: [5, 5, 10], diameter: 3, depth: 4 }))["feature"] as string;
  const r = await a.run("timeline.paste", { features: [box, ...beside, hole], translate: [50, 0, 0] });
  expectClose(await volume(a, r["bodies"]["A"]), await volume(a, "A"), 1e-9);
  expect((await a.read("timeline.inspect", { features: r["features"].map((f: Said) => f["feature"]) }))["features"].map((f: Said) => f["status"])).toEqual(["ok", ...(beside.length > 1 ? ["ok"] : []), "suppressed", "ok"]);
});

it("brings a suppressed hole back in the copy's own body, whatever bodies are called by then", async () => {
  const a = agentClient(), box = async (x: number, name: string) => (await a.run("solid.box", { corner: [x, 0, 0], length: 10, width: 10, height: 10, name }))["feature"] as string;
  const one = await box(0, "A");
  await box(50, "Other");
  const hole = (await a.run("solid.hole", { position: [5, 5, 10], diameter: 3, depth: 4, targets: ["A"] }))["feature"] as string;
  await a.run("timeline.suppress", { features: [hole] });
  const r = await a.run("timeline.paste", { features: [one, hole], translate: [50, 0, 0] });
  await a.run("body.rename", { body: r["bodies"]["A"], name: "B" });
  await a.run("body.rename", { body: "Other", name: r["bodies"]["A"] });
  await a.run("timeline.suppress", { features: [r["features"][1].feature], suppressed: false });
  expectClose([await volume(a, "B"), await volume(a, r["bodies"]["A"])], [1000 - Math.PI * 9 / 4 * 4, 1000], 1e-6);
});

it("rounds the same edge of another imported solid, and holds on to the file that one has", async () => {
  const a = agentClient(), edges: Said[] = [];
  for (const [k, length] of [20, 30].entries()) {
    const b = agentClient();
    await b.run("solid.box", { corner: [0, 0, 0], length, width: 10, height: 5, name: "Part" });
    const file = await b.read("file.export_step"), bytes = new TextEncoder().encode(file["data"] as string);
    const added = await a.ctx.request({ kind: "asset.add", bytes });
    if (added.kind !== "asset.added" || !added.ok) throw new Error("no asset");
    await a.run("file.insert_step", { path: added.asset.asset, name: `Part${k}`, flatten: true, translate: [0, 50 * k, 0] });
    const body = ((await a.read("document.inspect"))["bodies"] as Said[]).at(-1)!["name"] as string;
    edges.push({ ...(((await a.read("model.edges", { body }))["edges"] as Said[])[0]!["edge"] as Said), body });
  }
  const fillet = (await a.run("solid.fillet", { edges: [{ step: edges[0]!["step"], role: edges[0]!["role"] }], radius: 1 }))["feature"] as string;
  const script = (await a.read("timeline.export_script", { features: [fillet] }))["recipe"];
  const r = await a.run("timeline.paste", { recipe: script, uses: { [edges[0]!["step"]]: edges[1]!["step"] } });
  const sources = async (feature: string) => (await a.read("timeline.export_script", { features: [feature] }))["recipe"].steps[0].decided.sources[0].imports as Said;
  const was = await sources(fillet), now = await sources(r["features"][0].feature);
  expect([Object.keys(was), Object.keys(now)]).toEqual([[edges[0]!["step"]], [edges[1]!["step"]]]);
  expect(Object.values(now)[0]).not.toBe(Object.values(was)[0]);
  // The names of its faces only count them in that file, so the reply says to look.
  expect(r["warnings"]).toEqual([expect.stringMatching(/another imported file/)]);
  // On a step that changed the other body since, its import is the one that counts; a reference that stays keeps its own.
  await a.run("edit.undo", {});
  const turned = (await a.run("solid.move", { bodies: [edges[1]!["body"]], translate: [0, 0, 7] }))["feature"] as string;
  const again = await a.run("timeline.paste", { recipe: script, uses: { [edges[0]!["step"]]: turned } });
  expect(Object.keys(await sources(again["features"][0].feature))).toEqual([edges[1]!["step"]]);
});

it("keeps to the body a step had settled on, whatever bodies are called since, and refuses other targets in a recipe", async () => {
  const a = agentClient(), at = { corner: [0, 0, 0], length: 10, width: 10, height: 10 };
  await a.run("solid.box", { ...at, name: "A" });
  const s = await outlined(a, { origin: [1, 1, 10], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }, "Cut");
  const cut = (await a.run("solid.extrude", { sketch: s, distance: 2, direction: "negative", operation: "cut", targets: ["A"] }))["feature"] as string;
  const hole = (await a.run("solid.hole", { position: [2, 2, 10], diameter: 1, depth: 4, targets: ["A"] }).catch(() => a.run("solid.hole", { position: [9, 9, 10], diameter: 1, depth: 4, targets: ["A"] })))["feature"] as string;
  const notch = (await a.run("solid.box", { corner: [8, 0, 0], length: 2, width: 1, height: 1, operation: "cut", targets: ["A"] }))["feature"] as string;
  await a.run("body.rename", { body: "A", name: "C" });
  await a.run("solid.box", { ...at, name: "A" });
  await a.run("timeline.paste", { features: [s, cut], translate: [2, 4, 0] });
  await a.run("timeline.paste", { features: [notch], translate: [0, 5, 0] });
  await a.run("timeline.paste", { features: [hole], translate: [-0.5, 0, 0] });
  expectClose(await volume(a, "A"), 1000, 1e-9);
  expect(await volume(a, "C")).toBeLessThan(1000 - 48 - 2 - 2);
  const script = (await a.read("timeline.export_script", { features: [s, cut] }))["recipe"], log = await a.log();
  for (const targets of [["C"], ["Nothing"]]) {
    script.steps.find((x: Said) => x["step"] === cut).params.targets = targets;
    expect((await a.refused("timeline.paste", { recipe: script }))["context"].pointer).toMatch(/^\/recipe\/steps\/\d+\/params\/targets$/);
  }
  expect(await a.log()).toBe(log);
});

it("knows a body by the step that made it when copies are shifted, whatever bodies are called since", async () => {
  const a = agentClient(), box = async (at: AgentClient, name: string, corner: number[]) => (await at.run("solid.box", { corner, length: 20, width: 20, height: 20, name }))["feature"] as string;
  const one = await box(a, "A", [0, 0, 0]), row = (await a.run("solid.pattern.rectangular", { bodies: ["A"], dir1: [1, 0, 0], count1: 2, spacing1: 30 }))["feature"] as string;
  await a.run("body.rename", { body: "A", name: "C" });
  // The body stays, so the row of it cannot go: it would be told as shifted and stand where it stood.
  await noShift(a, [row], row);
  // Called like a body that was renamed, another one holds nothing back: not here, and not in another design.
  await box(a, "A", [0, 200, 0]);
  const b = agentClient(), recipe = (await a.read("timeline.export_script", { features: [one, row] }))["recipe"];
  await box(b, "A", [0, 200, 0]);
  for (const [at, what] of [[a, { features: [one, row] }], [b, { recipe }]] as const) {
    const before = ((await at.read("document.inspect"))["bodies"] as Said[]).map((x) => x["name"]);
    await at.run("timeline.paste", { ...what, translate: [0, 50, 0] });
    const fresh = ((await at.read("document.inspect"))["bodies"] as Said[]).map((x) => x["name"]).filter((x) => !before.includes(x));
    expect((await Promise.all(fresh.map(async (x) => (await at.measure(x))["bbox"].min.map(Math.round)))).sort((x, y) => x[0] - y[0])).toEqual([[0, 50, 0], [30, 50, 0]]);
  }
});

it("refuses another body written into a recipe also where a step takes one alone", async () => {
  const a = agentClient();
  for (const [name, x] of [["One", 0], ["Two", 50]] as const) {
    const sketch = (await a.run("sketch.create", { plane: "XY" }))["feature"], made = await a.run("sketch.line", { points: [[x, 0], [x + 10, 0]] });
    await a.run("sketch.finish", {});
    await a.run("surface.extrude", { sketch, curves: made["created"].curves, distance: 5, name });
  }
  const turned = (await a.run("surface.reverse_normal", { body: "One" }))["feature"] as string, recipe = (await a.read("timeline.export_script", { features: [turned] }))["recipe"], log = await a.log();
  recipe.steps[0].params.body = "Two";
  expect((await a.refused("timeline.paste", { recipe }))["context"].pointer).toBe("/recipe/steps/0/params/body");
  expect(await a.log()).toBe(log);
});

it.each([["a hole", 7987.434], ["a cut", 7952], ["a boss", 8048], ["a rounding on a cut body", 7745.708]] as const)("brings the body along that a feature changes without naming it: %s", async (what, left) => {
  const a = agentClient(), block = (await a.run("solid.box", { corner: [0, 0, 0], length: 20, width: 20, height: 20, name: "Block" }))["feature"] as string;
  let last: string;
  if (what === "a hole") last = (await a.run("solid.hole", { position: [5, 5, 20], diameter: 2, depth: 4 }))["feature"];
  else if (what === "a rounding on a cut body") {
    await a.run("solid.box", { corner: [5, 5, 10], length: 5, width: 5, height: 10, operation: "cut" });
    last = (await a.run("solid.fillet", { edges: [((await a.read("model.edges", { body: "Block" }))["edges"] as Said[]).find((e) => e["mid"][0] === 0 && e["mid"][2] === 20)!["edge"]], radius: 1 }))["feature"];
  } else {
    const sketch = await outlined(a, { origin: [1, 1, 20], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }, "On top");
    last = (await a.run("solid.extrude", { sketch, distance: 2, ...(what === "a cut" ? { direction: "negative", operation: "cut" } : { operation: "join" }) }))["feature"];
  }
  expectClose(await volume(a, "Block"), left, 1e-3);
  const recipe = (await a.read("timeline.export_script", { features: [last], build_on: "include" }))["recipe"], b = agentClient();
  expect([recipe.steps[0].step, recipe.uses]).toEqual([block, []]);
  await b.run("timeline.paste", { recipe });
  expect((await b.read("document.inspect"))["bodies"]).toHaveLength(1);
  expectClose(await volume(b, "Block"), left, 1e-3);
});

it.each(["join", "cut"] as const)("puts a rounding of a body that was changed on another such body (%s), by all the steps its edge goes by", async (operation) => {
  const made = async () => {
    const a = agentClient(), block = (await a.run("solid.box", { corner: [0, 0, 0], length: 20, width: 20, height: 20, name: "Block" }))["feature"] as string;
    const other = (await a.run("solid.box", { corner: [5, 5, operation === "cut" ? 10 : 20], length: 10, width: 10, height: 10, operation, targets: ["Block"] }))["feature"] as string;
    return { a, block, other };
  };
  const one = await made(), two = await made(), edge = ((await one.a.read("model.edges", { body: "Block" }))["edges"] as Said[]).find((e) => e["mid"][0] === 5 && e["mid"][2] === 20)!["edge"];
  const fillet = (await one.a.run("solid.fillet", { edges: [edge], radius: 1 }))["feature"] as string, recipe = (await one.a.read("timeline.export_script", { features: [fillet] }))["recipe"];
  expect(recipe.uses.map((u: Said) => u["step"])).toEqual([one.block, one.other]);
  await two.a.run("timeline.paste", { recipe, uses: { [one.block]: two.block, [one.other]: two.other } });
  expectClose(await volume(two.a, "Block"), await volume(one.a, "Block"), 1e-9);
});

it("carries a feature built on another copied one to another imported file", async () => {
  const a = agentClient(), bodies: { name: string; step: string }[] = [];
  for (const [k, length] of [20, 30].entries()) {
    const b = agentClient();
    await b.run("solid.box", { corner: [0, 0, 0], length, width: 10, height: 5, name: "Part" });
    const added = await a.ctx.request({ kind: "asset.add", bytes: new TextEncoder().encode((await b.read("file.export_step"))["data"] as string) });
    if (added.kind !== "asset.added" || !added.ok) throw new Error("no asset");
    await a.run("file.insert_step", { path: added.asset.asset, name: `Part${k}`, flatten: true });
    const name = ((await a.read("document.inspect"))["bodies"] as Said[]).at(-1)!["name"] as string;
    bodies.push({ name, step: ((await a.read("model.edges", { body: name }))["edges"] as Said[])[0]!["edge"].step });
  }
  const notch = (await a.run("solid.box", { corner: [5, 5, 4], length: 2, width: 2, height: 9, operation: "cut", targets: [bodies[0]!.name] }))["feature"] as string;
  const edge = ((await a.read("model.edges", { body: bodies[0]!.name }))["edges"] as Said[]).find((e) => e["mid"][2] === 2.5)!["edge"] as Said;
  const fillet = (await a.run("solid.fillet", { edges: [edge], radius: 1 }))["feature"] as string;
  const script = (await a.read("timeline.export_script", { features: [notch, fillet] }))["recipe"];
  const r = await a.run("timeline.paste", { recipe: script, uses: { [bodies[0]!.step]: bodies[1]!.step } });
  const copy = (await a.read("timeline.export_script", { features: [r["features"][1].feature] }))["recipe"].steps[0];
  expect(Object.keys(copy.decided.sources[0].imports)).toEqual([bodies[1]!.step]);
  expect(r["warnings"]).toEqual([expect.stringMatching(/another imported file/)]);
});

it("shifts a hole and a flat sketch that are suppressed", async () => {
  const a = agentClient(), box = (await a.run("solid.box", { corner: [0, 0, 0], length: 10, width: 10, height: 10, name: "Cube" }))["feature"];
  const hole = (await a.run("solid.hole", { position: [5, 5, 10], diameter: 3, depth: 4 }))["feature"], flat = await outlined(a, { origin: [0, 0, 20], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }, "Flat");
  const one = await volume(a, "Cube");
  await a.run("timeline.suppress", { features: [hole, flat] });
  const r = await a.run("timeline.paste", { features: [box, hole, flat], translate: [50, 0, 0] });
  await a.run("timeline.suppress", { features: r["features"].slice(1).map((f: Said) => f["feature"]), suppressed: false });
  expectClose(await volume(a, r["bodies"]["Cube"]), one, 1e-9);
  expectClose((await a.read("sketch.inspect", { sketch: r["features"][2].feature }))["world_plane"].origin, [50, 0, 20], 1e-9);
});

it.each(["origin", "X", { axis: "Y" }, { plane: "XZ" }])("does not shift a sketch tied to the design's own %j", async (ref) => {
  const a = agentClient(), s = (await a.run("sketch.create", { plane: { origin: [10, 5, 0], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }, name: "Tied" }))["feature"] as string;
  const link = (await a.run("sketch.project", { refs: [ref] }))["feature"] as string;
  await a.run("sketch.circle.center", { center: [0, 0], radius: 3 });
  await a.run("sketch.finish", {});
  await noShift(a, [s], link);
  await a.run("timeline.paste", { features: [s] });
});

it("does not turn bevels of two sizes, whose sides go by what faces up", async () => {
  const a = agentClient(), part = (await a.run("component.create", { name: "Turned", activate: true }))["component"] as string;
  const foot = await outlined(a, "XY", "Foot"), block = (await a.run("solid.extrude", { sketch: foot, distance: 5, name: "Block" }))["feature"] as string;
  const even = (await a.run("solid.chamfer", { edges: [{ step: block, role: "side:l1|top" }], distance: 1 }))["feature"] as string;
  const uneven = (await a.run("solid.chamfer", { edges: [{ step: block, role: "side:l3|top" }], distance: 1, distance2: 2 }))["feature"] as string;
  await a.run("component.activate", { component: "root" });
  const o = (await a.read("component.list"))["components"].find((c: Said) => c["id"] === part)["occurrences"][0]["id"] as string;
  await a.run("occurrence.ground", { occurrence: o, grounded: false });
  await a.run("occurrence.move", { occurrence: o, axis: [0, 1, 0], angle: -90, origin: [0, 0, 0] });
  await noShift(a, [foot, block, uneven], uneven, { component: "root" });
  const r = await a.run("timeline.paste", { features: [foot, block, even], component: "root" });
  expectClose(await volume(a, r["bodies"]["Block"]), 120 - 3, 1e-9);
  // In its own component nothing turns.
  await a.run("timeline.paste", { features: [foot, block, uneven], component: part, translate: [0, 20, 0] });
});

it("finds a picked edge again where its copy is, beside another of the same name", async () => {
  // A round rod with a slot across it: the slot's wall meets the rod's side in two edges of one name.
  const a = agentClient(), y = Math.sqrt(96), base = (await a.run("sketch.create", { plane: "XY", name: "Base" }))["feature"] as string;
  await a.run("sketch.circle.center", { center: [0, 0], radius: 10 });
  await a.run("sketch.finish", {});
  const rod = (await a.run("solid.extrude", { sketch: base, distance: 20, name: "Rod" }))["feature"] as string;
  const wide = (await a.run("sketch.create", { plane: { origin: [0, 0, 15], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }, name: "Slot" }))["feature"] as string;
  await a.run("sketch.rectangle.two_point", { p0: [2, -40], p1: [4, 40] });
  await a.run("sketch.finish", {});
  const slot = (await a.run("solid.extrude", { sketch: wide, distance: 5, operation: "cut", targets: ["Rod"] }))["feature"] as string;
  const mids = async (body: string) => ((await a.read("model.edges", { body }))["edges"] as Said[]).map((e) => ({ edge: e["edge"] as Said, mid: e["mid"] as number[] }));
  const has = (rows: { edge: Said; mid: number[] }[], at: number[]) => rows.find((e) => Math.hypot(...e.mid.map((v, k) => v - at[k]!)) < 1e-3);
  const picked = has(await mids("Rod"), [2, y, 17.5])!, cut = (await a.run("solid.chamfer", { edges: [picked.edge], distance: 0.5 }))["feature"] as string;
  // Shifted so that the copy's other edge lies where the picked one was.
  const r = await a.run("timeline.paste", { features: [base, rod, wide, slot, cut], translate: [0, 2 * y, 0] }), now = await mids(r["bodies"]["Rod"]);
  expectClose(await volume(a, r["bodies"]["Rod"]), await volume(a, "Rod"), 1e-6);
  expect([has(now, [2, 3 * y, 17.5]) === undefined, has(now, [2, y, 17.5]) === undefined]).toEqual([true, false]);
});

it("places a sketch on a copied face by where it stands, when the face's part stands elsewhere", async () => {
  const a = agentClient(), cube = (await a.run("solid.box", { corner: [0, 0, 0], length: 5, width: 5, height: 5, name: "Cube" }))["feature"] as string;
  const part = (await a.run("component.create", { name: "Lift", activate: true }))["component"] as string;
  const s = await outlined(a, { face: { step: cube, role: "+z" } }, "Up");
  await a.run("component.activate", { component: "root" });
  const o = (await a.read("component.list"))["components"].find((c: Said) => c["id"] === part)["occurrences"][0]["id"] as string;
  await a.run("occurrence.ground", { occurrence: o, grounded: false });
  await a.run("occurrence.move", { occurrence: o, translate: [0, 0, 100] });
  const z = async (sketch: string) => (await a.read("sketch.inspect", { sketch }))["world_plane"].origin[2] as number, was = await z(s);
  const r = await a.run("timeline.paste", { features: [cube, s], component: part, translate: [0, 0, 10] });
  expectClose(await z(r["features"].find((f: Said) => f["from"] === s).feature), was + 10, 1e-9);
});

it("takes a plane that was changed in the recipe", async () => {
  const a = agentClient(), s = await outlined(a, { origin: [0, 0, 0], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }, "Base"), slab = (await a.run("solid.extrude", { sketch: s, distance: 3, name: "Slab" }))["feature"] as string;
  const script = (await a.read("timeline.export_script", { features: [s, slab] }))["recipe"];
  script.steps.find((x: Said) => x["step"] === s).params.plane.origin = [100, 0, 0];
  const r = await a.run("timeline.paste", { recipe: script, translate: [0, 0, 20] }), box = (await a.measure(r["bodies"]["Slab"]))["bbox"];
  expectClose([box.min[0], box.min[2]], [100, 20], 1e-9);
  // Also where the design never had the sketch.
  const b = agentClient(), there = await b.run("timeline.paste", { recipe: script, translate: [0, 0, 20] });
  expectClose((await b.measure(there["bodies"]["Slab"]))["bbox"].min, [100, 0, 20], 1e-9);
  // One that goes by a name is the recipe's own only without a shift.
  script.steps.find((x: Said) => x["step"] === s).params.plane = "XZ";
  expect((await a.refused("timeline.paste", { recipe: script, translate: [0, 0, 20] }))["context"]).toMatchObject({ pointer: "/translate", step: s });
});

it("reads a parameter of the same words anew where the dimension in it comes in under another name", async () => {
  const sized = async (length: number) => {
    const a = agentClient(), sketch = (await a.run("sketch.create", { plane: "XY", name: "Master" }))["feature"] as string;
    const line = (await a.run("sketch.line", { points: [[0, 0], [length, 0]] }))["created"].curves[0];
    const constraint = (await a.run("sketch.dimension", { entities: [line], driven: true }))["created"].dimensions[0];
    await a.run("sketch.finish", {});
    await a.run("parameters.name_driven", { sketch, constraint, name: "reach" });
    await a.run("parameters.add", { name: "span", expression: "reach * 2" });
    return a;
  };
  const a = await sized(12), box = (await a.run("solid.box", { length: "span", width: 5, height: 5, name: "Bar" }))["feature"];
  const script = (await a.read("timeline.export_script", { features: [box], build_on: "include" }))["recipe"], b = await sized(3);
  expect((await b.refused("timeline.paste", { recipe: script }))["context"]).toMatchObject({ pointer: "/parameters", parameter: "span" });
  const r = await b.run("timeline.paste", { recipe: script, parameters: "rename" });
  expect(r["parameters"].renamed).toEqual({ span: "span_2", reach: "reach_2" });
  expectClose(await volume(b, "Bar"), 24 * 25, 1e-9);
  // Within the design the copies read the same parameter.
  const copy = await a.run("timeline.paste", { features: [box], translate: [0, 50, 0] });
  expect(copy["parameters"]).toMatchObject({ added: [], renamed: {} });
  const master = (await a.read("timeline.inspect", { features: ["Master"] }))["features"][0].feature;
  expect((await a.run("timeline.paste", { features: [master, box] }))["parameters"]).toMatchObject({ added: [], renamed: { reach: "reach_2" } });
});

it("does not shift a sketch with curves in space, and says what a shifted one no longer follows", async () => {
  const a = agentClient();
  await a.run("construct.plane.offset", { base: "XY", offset: 5, name: "High" });
  const flat = (await a.run("sketch.create", { plane: "High", name: "Flat" }))["feature"];
  await a.run("sketch.circle.center", { center: [0, 0], radius: 3 });
  await a.run("sketch.finish", {});
  expect((await a.run("timeline.paste", { features: [flat], translate: [20, 0, 0] }))["warnings"]).toEqual([expect.stringMatching(/copy of Flat .* does not follow the face or plane/)]);
  const wire = (await a.run("sketch.create", { plane: "XY", name: "Wire" }))["feature"];
  await a.run("sketch.options", { sketch_3d: true });
  await a.run("sketch.line3d", { points: [[0, 0, 0], [10, 0, 5]] });
  await a.run("sketch.finish", {});
  expect((await a.refused("timeline.paste", { features: [wire], translate: [20, 0, 0] }))["context"]).toMatchObject({ pointer: "/translate", step: wire });
  await a.run("timeline.paste", { features: [wire] });
});

it("shifts a cut corner with the body it is on", async () => {
  const a = agentClient(), box = (await a.run("solid.box", { corner: [0, 0, 0], length: 20, width: 20, height: 20, name: "Cube" }))["feature"];
  const cut = (await a.run("solid.vertex_chamfer", { vertices: [{ step: box, role: "+x|+y|+z" }], distance: 3 }))["feature"];
  const r = await a.run("timeline.paste", { features: [box, cut], translate: [50, 0, 0] });
  expectClose(await volume(a, r["bodies"]["Cube"]), 8000 - 27 / 6, 1e-9);
  expectClose((await a.measure(r["bodies"]["Cube"]))["bbox"].min[0], 50, 1e-9);
});

it("says of every command that makes a shape whether a copy of it can be shifted", () => {
  // These are refused with `translate`, but for the primitives and the hole, whose place is shifted. A new command whose
  // values name no place of the world goes into `FOLLOWS` instead.
  const stands = [...loadableCommands()].filter((c) => /^(solid|surface)\./.test(c) && !FOLLOWS.test(c)).sort();
  expect(stands).toMatchInlineSnapshot(`
    [
      "solid.align",
      "solid.boundary_fill",
      "solid.bounding_solid",
      "solid.box",
      "solid.coil",
      "solid.cone",
      "solid.convert_blend",
      "solid.cylinder",
      "solid.hole",
      "solid.mirror",
      "solid.move",
      "solid.pattern.circular",
      "solid.replace_face",
      "solid.revolve",
      "solid.scale",
      "solid.solid_sweep",
      "solid.sphere",
      "solid.split_body",
      "solid.split_face",
      "solid.split_piece",
      "solid.torus",
      "solid.transform_face",
      "solid.wedge",
      "surface.boundary",
      "surface.fair",
      "surface.match",
      "surface.revolve",
      "surface.ruled",
      "surface.trim",
      "surface.untrim",
    ]
  `);
});

it("gives two sketches each other's names", async () => {
  const a = agentClient(), ids: string[] = [];
  for (const name of ["One".padEnd(200, "!"), "Two"]) {
    ids.push((await a.run("sketch.create", { plane: "XY", name }))["feature"]);
    await a.run("sketch.finish", {});
  }
  await a.run("timeline.rename", { names: [{ feature: ids[0], name: "Two" }, { feature: ids[1], name: "One".padEnd(200, "!") }] });
  const named = (await a.read("timeline.inspect"))["features"].map((f: Said) => [f["feature"], f["name"]]);
  expect(named).toEqual([[ids[0], "Two"], [ids[1], "One".padEnd(200, "!")]]);
  expect((await a.read("sketch.inspect", { sketch: "One".padEnd(200, "!") }))["id"]).toBe(ids[1]);
});

it("translates the steps something is kept by, whatever they are called, and no name of a value", () => {
  const map = { ids: new Map([["short", "S2"], ["x_dir", "S3"], ["part/1", "S4"]]), root: "root", names: new Map(), placements: new Set<string>(), path: (p: readonly string[]) => [...p], expressions: null };
  const step = { stepId: "move", command: "component.move_features", params: { features: ["short"], component: "root" }, intent: "", decided: { sketch_frames: { short: "own", x_dir: "live" }, frame: { x_dir: [1, 0, 0] }, sources: [{ step: "short", imports: { short: "file", "short/inner": "file", "part/1": "file" } }] } };
  expect(copiedStep(step as never, "root", map as never)).toMatchObject({ params: { features: ["S2"] }, decided: { sketch_frames: { S2: "own", S3: "live" }, frame: { x_dir: [1, 0, 0] }, sources: [{ step: "S2", imports: { S2: "file", "S2/inner": "file", S4: "file" } }] } });
  const geometry = { stepId: "g", command: "sketch.insert_geometry", params: { curves: [], constraints: [{ type: "equal", a: "c1", b: "c2" }], body: "c1" }, intent: "" };
  expect(copiedStep(geometry as never, "root", { ...map, names: new Map([["c1", "c1 (2)"]]) } as never).params).toEqual({ curves: [], constraints: [{ type: "equal", a: "c1", b: "c2" }], body: "c1 (2)" });
});
