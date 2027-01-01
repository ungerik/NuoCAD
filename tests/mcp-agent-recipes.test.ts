// Features inspected, edited, renamed, copied and carried to another design through the MCP tools
// (docs/plans/2027-01-01-shared-agent-operations.md): what a recipe lands is measured against the originals.

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { agentClient, type AgentClient, type Said } from "./agent-client.js";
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
