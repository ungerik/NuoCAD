// What an agent does with the parts of an assembly (docs/plans/2027-01-01-shared-agent-operations.md): sketches put into the
// part they are drawn on, one placement or all put back where a kept pose has them, a component or every one put into a file
// of its own, and a linked design finished in its own file. Upstream's tests of the same work: component_extract.rs
// (save_part, split_all), component_sketches_to_parts.rs and component.rs at ca999a7d371d45aae4e5380d6d927442a1d949fd.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadCadRuntime } from "../src/lib/index.js";
import { callTool, nuocadTools, toolContext } from "../src/lib/mcp.js";
import { linkHandlers, nodeDesignReader, nodeDesignTarget, nodeDesignWriter, nodeFileHandlers, nodeLinkedDesignReader, nodeLinkFiles, nodeStepReader } from "../src/lib/mcp-server.js";
import { partStem } from "../src/ops/partFiles.js";
import { agentClient, reopened, type AgentClient, type Said } from "./agent-client.js";
import { expectClose } from "./support.js";

const volume = async (a: AgentClient, body: string) => (await a.read("component.properties", { component: "root" }))["bodies"].find((b: Said) => b["name"] === body);
const frameOf = async (a: AgentClient, sketch: string) => (await a.read("sketch.inspect", { sketch }))["world_plane"]["origin"] as number[];

const amend = async (a: AgentClient, step_id: string, params: Said) => a.good("amend", { step_id, params, intent: "a change", expected_revision: await a.revision() });
/** A part 100 mm along X and turned a quarter about Z, and a sketch of the design on the part's top face. */
async function placedPart(a: AgentClient) {
  const part = (await a.run("component.create", { name: "Part", activate: true }))["component"] as string;
  const block = (await a.run("solid.box", { corner: [0, 0, 0], length: 40, width: 20, height: 10, name: "Block" }))["feature"] as string;
  await a.run("component.activate", { component: "root" });
  const occurrence = (await a.read("component.list"))["components"].find((c: Said) => c["id"] === part)["occurrences"][0]["id"] as string;
  await a.run("occurrence.ground", { occurrence, grounded: false });
  await a.run("occurrence.move", { occurrence, translate: [100, 0, 0] });
  await a.run("occurrence.move", { occurrence, axis: [0, 0, 1], angle: 90, origin: [100, 0, 0] });
  return { part, block, occurrence };
}
/** A 4 × 4 rectangle on the part's top face, drawn in `component`. */
async function onTop(a: AgentClient, block: string, name: string) {
  const sketch = (await a.run("sketch.create", { plane: { face: { step: block, role: "+z" } }, name }))["feature"] as string;
  await a.run("sketch.rectangle.two_point", { p0: [2, 2], p1: [6, 6] });
  await a.run("sketch.finish", {});
  return sketch;
}

describe("sketches into the part they belong to", () => {
  it("a sketch on a part's face goes to the part and stays on the face, through later changes", async () => {
    const a = agentClient(), { part, block, occurrence } = await placedPart(a);
    const face = await onTop(a, block, "Pocket");
    const loose = (await a.run("sketch.create", { plane: "XY", name: "Layout" }))["feature"];
    await a.run("sketch.circle.center", { center: [0, 0], radius: 3 });
    await a.run("sketch.finish", {});
    await a.run("solid.extrude", { sketch: face, distance: 2, name: "Before" });
    const before = (await volume(a, "Before"))["bbox"];
    const r = await a.run("component.move_features", { to_parts: true });
    expect(r["sketches"]).toEqual([{ sketch: face, name: "Pocket", component: part, part: "Part" }]);
    expect(r["stayed"]).toEqual([{ sketch: loose, name: "Layout", code: "not_on_face", reason: expect.any(String) }]);
    // What was made from it before stays; what is made from it now, in the part, stands at the same place in the world.
    expect((await volume(a, "Before"))["bbox"]).toEqual(before);
    await a.run("component.activate", { component: part });
    await a.run("solid.extrude", { sketch: face, distance: 2, name: "After" });
    await a.run("component.activate", { component: "root" });
    const after = (await volume(a, "After"))["bbox"];
    for (const k of [0, 1, 2]) expectClose(after.min[k], before.min[k], 1e-9), expectClose(after.max[k], before.max[k], 1e-9);
    // The part grows and moves: the sketch goes with the face, and with the part.
    await amend(a, block, { height: 25 });
    await a.run("occurrence.move", { occurrence, translate: [0, 0, 7] });
    expectClose((await volume(a, "After"))["bbox"].min[2], 32, 1e-9);
    // Drawn in again later, it still lies there.
    await a.run("sketch.edit", { sketch: face });
    await a.run("sketch.circle.center", { center: [20, 10], radius: 1 });
    const project = async () => {
      await a.run("sketch.project", { refs: [{ face: { step: block, role: "+z" } }] });
      await a.run("sketch.finish", {});
    };
    await project();
    expectClose((await volume(a, "After"))["bbox"].min[2], 32, 1e-9);
    expect((await a.run("component.move_features", { to_parts: true }))["stayed"]).toContainEqual(expect.objectContaining({ sketch: face, code: "already_in_part" }));
    // What it projects there lies as in a sketch drawn on the face in the part from the start.
    await a.run("component.activate", { component: part });
    const fresh = (await a.run("sketch.create", { plane: { face: { step: block, role: "+z" } }, name: "Fresh" }))["feature"] as string;
    await project();
    await a.run("component.activate", { component: "root" });
    const cold = await reopened(a), linked = (id: string) => cold.sketches().find((s) => s.stepId === id)!.points.filter((q) => q.link !== undefined).map((q) => q.pos.map((x) => x.toFixed(6)).join()).sort();
    expect(linked(fresh)).toHaveLength(4);
    expect(linked(face)).toEqual(linked(fresh));
    // Saved and opened, the design is the same.
    expect(cold.sketches().find((s) => s.stepId === face)).toMatchObject({ component: part, frame: { origin: [0, 0, 25] } });
  });

  it("keeps the numbers of a sketch into a part that stands elsewhere, in each of its placements, when asked to", async () => {
    const a = agentClient(), { part, block } = await placedPart(a);
    const s = (await a.run("sketch.create", { plane: "XY", name: "Layout" }))["feature"] as string;
    await a.run("sketch.rectangle.two_point", { p0: [0, 0], p1: [10, 5] });
    await a.run("sketch.finish", {});
    const no = await a.refused("component.move_features", { features: ["Layout"], component: "Part" });
    expect(no.what).toMatch(/placed differently.*keep_coordinates/);
    await a.run("component.move_features", { features: ["Layout"], component: "Part", keep_coordinates: true });
    await a.run("component.activate", { component: part });
    await a.run("solid.extrude", { sketch: s, distance: 1, name: "Plate" });
    await a.run("component.activate", { component: "root" });
    // [0..10] × [0..5] in the part, which is turned a quarter and stands at x = 100.
    const box = (await volume(a, "Plate"))["bbox"];
    for (const [k, v] of [95, 0, 0].entries()) expectClose(box.min[k]!, v, 1e-9);
    for (const [k, v] of [100, 10, 1].entries()) expectClose(box.max[k]!, v, 1e-9);
    expect((await a.refused("component.move_features", { features: [block], component: "root", keep_coordinates: true })).what).toMatch(/sketches alone/);
    expect((await a.refused("component.move_features", { to_parts: true, component: "Part" })).context).toMatchObject({ pointer: "/component" });
  });

  it("keeps a sketch on a part's face where it is when it goes to another part, and copies of that part have it too", async () => {
    const a = agentClient(), { block } = await placedPart(a);
    const other = (await a.run("component.create", { name: "Other", activate: true }))["component"] as string;
    await a.run("solid.box", { corner: [0, -50, 0], length: 5, width: 5, height: 5, name: "Peg" });
    await a.run("component.activate", { component: "root" });
    const o = (await a.read("component.list"))["components"].find((c: Said) => c["id"] === other)["occurrences"][0]["id"] as string;
    await a.run("occurrence.move", { occurrence: o, translate: [0, 30, 4] });
    const face = await onTop(a, block, "Pocket");
    await a.run("solid.extrude", { sketch: face, distance: 2, name: "Before" });
    const at = (await volume(a, "Before"))["bbox"];
    await a.run("component.move_features", { features: [face], component: "Other" });
    await a.run("component.activate", { component: other });
    await a.run("solid.extrude", { sketch: face, distance: 2, name: "After" });
    await a.run("component.activate", { component: "root" });
    const now = (await volume(a, "After"))["bbox"];
    for (const k of [0, 1, 2]) expectClose(now.min[k], at.min[k], 1e-9), expectClose(now.max[k], at.max[k], 1e-9);
    // A copy of the part with a history of its own draws the sketch at the same place in the part.
    await a.run("component.paste_new", { occurrence: o, translate: [0, 0, 40] });
    const [twin] = (await a.read("component.properties", { component: "root" }))["bodies"].filter((b: Said) => /After/.test(b["name"]) && b["name"] !== "After");
    for (const k of [0, 1, 2]) expectClose(twin["bbox"].min[k], at.min[k] + (k === 2 ? 40 : 0), 1e-9);
    // And back into the design it lies on the face wherever that goes.
    await a.run("component.move_features", { features: [face], component: "root" });
    expect((await frameOf(a, face))[2]).toBeCloseTo(10, 9);
    await amend(a, block, { height: 12 });
    expect((await frameOf(a, face))[2]).toBeCloseTo(12, 9);
  });
});

describe("placements put back", () => {
  /** Two loose boxes and a pair on a hinge-less rigid joint. */
  async function posed() {
    const a = agentClient();
    for (const [k, name] of ["A", "B", "C"].entries()) {
      await a.run("component.create", { name, parent: "root", activate: true });
      await a.run("solid.box", { corner: [k * 20, 0, 0], length: 10, width: 10, height: 10, name });
      await a.run("component.activate", { component: "root" });
    }
    const placements = Object.fromEntries(((await a.read("component.list"))["components"] as Said[]).filter((c) => c["id"] !== "root").map((c) => [c["name"], c["occurrences"][0]["id"]])) as Record<string, string>;
    const unground = (await a.read("component.list"))["components"].flatMap((c: Said) => c["occurrences"]).filter((x: Said) => x["grounded"]);
    for (const x of unground) await a.run("occurrence.ground", { occurrence: x["id"], grounded: false });
    return { a, placements };
  }
  const at = async (a: AgentClient, body: string) => (await volume(a, body))["bbox"].min as number[];

  it("goes back to the kept pose as a whole, or one placement alone", async () => {
    const { a, placements } = await posed();
    await a.run("component.capture_position", { name: "Start" });
    await a.run("occurrence.move", { occurrence: placements["A"], translate: [0, 0, 50] });
    await a.run("occurrence.move", { occurrence: placements["B"], translate: [0, 0, 60] });
    const one = await a.run("component.apply_position", { name: "Start", occurrences: ["A:1"] });
    expect(one["moved"]).toEqual([expect.objectContaining({ occurrence: placements["A"], moved_mm: 50 })]);
    expect([await at(a, "A"), await at(a, "B")]).toEqual([[0, 0, 0], [20, 0, 60]]);
    const rest = await a.run("component.apply_position", { name: "Start" });
    expect(rest["moved"]).toEqual([expect.objectContaining({ occurrence: placements["B"] })]);
    expect(await at(a, "B")).toEqual([20, 0, 0]);
    await a.run("edit.undo", {});
    expect(await at(a, "B")).toEqual([20, 0, 60]);
    expect((await a.refused("component.apply_position", { name: "Start", occurrences: ["Nobody:1"] })).context).toMatchObject({ pointer: "/occurrences/0" });
  });

  it("takes a mirror back with what it mirrors, and says so of one named alone", async () => {
    const { a, placements } = await posed();
    await a.run("component.mirror", { components: ["A:1"], plane: "YZ" });
    await a.run("component.capture_position", { name: "Start" });
    await a.run("occurrence.move", { occurrence: placements["A"], translate: [0, 0, 50] });
    const mirror = ((await a.read("component.list"))["components"] as Said[]).find((c) => c["name"] === "A")!["occurrences"].map((o: Said) => o["id"]).find((o: string) => o !== placements["A"]) as string;
    expect((await a.refused("component.apply_position", { name: "Start", occurrences: ["B:1", "B:1", mirror] }))["context"]).toMatchObject({ pointer: "/occurrences/2", mirrors: placements["A"] });
    const back = (await a.run("component.apply_position", { name: "Start", occurrences: [mirror, "A:1"] }))["moved"] as Said[];
    expect(back.map((m) => m["occurrence"]).sort()).toEqual([placements["A"], mirror].sort());
    expect((await at(a, "A"))[2]).toBe(0);
    // Where all stand as in the pose there is nothing to name.
    expect((await a.run("component.apply_position", { name: "Start", occurrences: [mirror] }))["moved"]).toEqual([]);
  });

  it("does not take one of two joined parts back alone", async () => {
    const { a, placements } = await posed();
    await a.run("joint.rigid_group", { occurrences: [placements["A"], placements["B"]] });
    await a.run("component.capture_position", { name: "Start" });
    await a.run("occurrence.drag", { occurrence: placements["A"], translate: [0, 0, 15] });
    expect([(await at(a, "A"))[2], (await at(a, "B"))[2]]).toEqual([15, 15]);
    expect((await a.refused("component.apply_position", { name: "Start", occurrences: ["A:1"] })).what).toMatch(/would open/);
    await a.run("component.apply_position", { name: "Start", occurrences: ["A:1", "B:1"] });
    expect([(await at(a, "A"))[2], (await at(a, "B"))[2]]).toEqual([0, 0]);
  });
});

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
});
const folder = (): string => {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "nuocad-components-")));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
/** nuocad-mcp's tools over the files of `dir`. */
async function server(dir: string) {
  const ctx = toolContext(await loadCadRuntime());
  let file: string | null = null;
  const own = () => file, projectDir = () => (file === null ? null : path.dirname(file));
  const stepFiles = nodeStepReader({ root: dir, projectDir }), linkFiles = nodeLinkFiles({ root: dir, projectDir, own }), linkedDesigns = nodeLinkedDesignReader({ root: dir, projectDir, own });
  const tools = nuocadTools({
    stepFiles, linkFiles, linkedDesigns, ownDesign: own,
    designFiles: nodeDesignReader({ root: dir }),
    designTarget: nodeDesignTarget({ root: dir, projectDir }),
    designWriter: nodeDesignWriter({ root: dir }),
    files: { ...nodeFileHandlers({ root: dir, onFile: (f) => void (file = f) }), ...linkHandlers(linkFiles, stepFiles, linkedDesigns) },
  });
  const call = async (tool: string, args: Said): Promise<Said> => (await callTool(tools, tool, args, ctx)).structured as Said;
  const change = async (id: string, params: Said) => call("execute", { id, params, intent: id, expected_revision: (await call("get_state", {}))["revision"] });
  const good = (r: Said): Said => (expect(r["error"]).toBeUndefined(), r);
  return {
    call, change,
    run: async (id: string, params: Said = {}) => good(await change(id, params)),
    file: async (id: string, params: Said = {}) => good(await call("file", { id, params })),
    read: async (id: string, params: Said = {}) => good(await call("read", { id, params }))["value"] as Said,
    bodies: async () => ((await call("get_state", {}))["bodies"] as Said[]).map((b) => [b["name"], b["measures"].volume_mm3]),
  };
}
type Served = Awaited<ReturnType<typeof server>>;
const part = async (s: Served, name: string, length: number, x: number, more?: () => Promise<unknown>) => {
  const c = (await s.run("component.create", { name, parent: "root", activate: true }))["component"] as string;
  await s.run("solid.box", { corner: [x, 0, 0], length, width: 10, height: 5, name: `${name} ${x}` });
  await more?.();
  await s.run("component.activate", { component: "root" });
  return c;
};
const files = (dir: string) => fs.readdirSync(dir).sort();

describe("components in files of their own", () => {
  it("writes one beside the design, under the component's name, and never over what is there", async () => {
    const dir = folder(), s = await server(dir);
    const plate = await part(s, "Base: plate", 30, 0);
    expect((await s.change("component.extract", { component: plate }))["error"]).toMatchObject({ code: "BadParams", what: expect.stringContaining("no file yet") });
    fs.mkdirSync(path.join(dir, "rig"));
    await s.file("file.save", { path: "rig/whole.nuocad" });
    fs.writeFileSync(path.join(dir, "rig", "Base_ plate.nuocad"), "mine");
    const no = (await s.change("component.extract", { component: "Base: plate" }))["error"];
    expect(no.what).toContain("already");
    expect(no.context).toMatchObject({ pointer: "/params/path" });
    expect(fs.readFileSync(path.join(dir, "rig", "Base_ plate.nuocad"), "utf8")).toBe("mine");
    const was = await s.bodies(), r = await s.run("component.extract", { component: plate, overwrite: true });
    expect(r).toMatchObject({ component: plate, path: "Base_ plate.nuocad" });
    expect(await s.bodies()).toEqual(was);
    expect((await s.read("component.links"))["links"]).toEqual([expect.objectContaining({ relative: "Base_ plate.nuocad", found: true, changed: false })]);
    const alone = await server(dir);
    await alone.file("doc.open", { path: "rig/Base_ plate.nuocad" });
    expect(await alone.bodies()).toEqual(was);
  });

  it("splits a design into part files as one step, and says which component stays and why", async () => {
    const dir = folder(), s = await server(dir);
    await part(s, "Plate", 30, 0);
    await part(s, "Plate", 20, 50);
    await part(s, "whole", 10, 100);
    // Its cut is drawn on a sketch of the design, so it can't leave.
    const outline = (await s.run("sketch.create", { plane: "XY" }))["feature"];
    await s.run("sketch.rectangle.two_point", { p0: [200, 0], p1: [210, 10] });
    await s.run("sketch.finish");
    const tied = await part(s, "Tied", 10, 200, () => s.run("solid.extrude", { sketch: outline, distance: 9, name: "Column" }));
    await s.file("file.save", { path: "whole.nuocad" });
    const was = await s.bodies(), r = await s.run("component.extract", { components: "all" });
    expect(r["parts"].map((p: Said) => [p["name"], p["path"]])).toEqual([["Plate", "Plate.nuocad"], ["Plate", "Plate (2).nuocad"], ["whole", "whole (2).nuocad"]]);
    expect(r["kept"]).toEqual([{ component: tied, name: "Tied", why: expect.stringContaining("stays outside Tied") }]);
    expect(files(dir)).toEqual(["Plate (2).nuocad", "Plate.nuocad", "whole (2).nuocad", "whole.nuocad"]);
    const sorted = (rows: readonly unknown[]) => rows.map((x) => JSON.stringify(x)).sort();
    expect(sorted(await s.bodies())).toEqual(sorted(was));
    expect((await s.read("component.links"))["links"]).toHaveLength(3);
    await s.run("edit.undo");
    expect((await s.read("component.links"))["links"]).toEqual([]);
    expect(await s.bodies()).toEqual(was);
    // Undone, the files stay: a second split names them and writes nothing.
    const again = (await s.change("component.extract", { components: "all" }))["error"];
    expect(again.context.got).toContain("Plate.nuocad");
    fs.mkdirSync(path.join(dir, "parts"));
    await s.run("component.extract", { components: "all", folder: "parts" });
    expect(files(path.join(dir, "parts"))).toEqual(["Plate (2).nuocad", "Plate.nuocad", "whole.nuocad"]);
  });

  it("makes one split of a call sent twice, and writes a part file again that is gone", async () => {
    const dir = folder(), s = await server(dir);
    const a = await part(s, "A", 30, 0);
    await part(s, "B", 20, 50);
    await s.file("file.save", { path: "whole.nuocad" });
    const call = { id: "component.extract", params: { components: "all" }, intent: "split", expected_revision: (await s.call("get_state", {}))["revision"], operationId: "split-1" };
    const [one, two] = await Promise.all([s.call("execute", call), s.call("execute", call)]);
    expect([one!["error"], two!["error"]]).toEqual([undefined, undefined]);
    expect(two!["revision"]).toBe(one!["revision"]);
    expect(two!["parts"]).toEqual(one!["parts"]);
    const at = (await s.call("get_state", {}))["revision"], lost = fs.readFileSync(path.join(dir, "A.nuocad"));
    fs.rmSync(path.join(dir, "A.nuocad"));
    fs.writeFileSync(path.join(dir, "B.nuocad"), "edited since");
    expect(await s.call("execute", call)).toMatchObject({ revision: one!["revision"] });
    expect([fs.readFileSync(path.join(dir, "A.nuocad")).equals(lost), fs.readFileSync(path.join(dir, "B.nuocad"), "utf8")]).toEqual([true, "edited since"]);
    expect((await s.call("get_state", {}))["revision"]).toBe(at);
    // The same id for something else, or after a link is gone, is no extract sent again.
    expect((await s.call("execute", { ...call, params: { component: a } }))["error"].what).toContain("fresh operationId");
    await s.run("component.break_link", { component: a });
    expect((await s.call("execute", call))["error"].what).toContain("fresh operationId");
    expect(files(dir)).toEqual(["A.nuocad", "B.nuocad", "whole.nuocad"]);
  });

  it.each([[true, "Other"], [false, "Other"], [true, "Base"], [false, "Base"], [false, "root"]] as const)("takes a moved sketch along to where it was (suppressed: %s, moved to %s)", async (asleep, home) => {
    const dir = folder(), s = await server(dir);
    const base = (await s.run("component.create", { name: "Base", parent: "root", activate: true }))["component"];
    const block = (await s.run("solid.box", { corner: [0, 0, 0], length: 30, width: 10, height: 5, name: "Block" }))["feature"];
    await s.run("component.activate", { component: "root" });
    await part(s, "Other", 10, 50);
    const at = (await s.read("component.list"))["components"].find((c: Said) => c["id"] === base)["occurrences"][0]["id"];
    await s.run("occurrence.ground", { occurrence: at, grounded: false });
    await s.run("occurrence.move", { occurrence: at, translate: [0, 0, 20] });
    const sketch = (await s.run("sketch.create", { plane: { face: { step: block, role: "+z" } }, name: "Pocket" }))["feature"];
    await s.run("sketch.rectangle.two_point", { p0: [2, 2], p1: [6, 6] });
    await s.run("sketch.finish");
    if (home === "root") await s.run("component.move_features", { features: [sketch], component: "Other" });
    await s.run("component.move_features", home === "Base" ? { to_parts: true } : { features: [sketch], component: home });
    await s.run("occurrence.move", { occurrence: at, translate: [0, 0, 3] });
    const was = (await s.read("sketch.inspect", { sketch }))["plane"];
    expect((await s.read("timeline.inspect", { features: [sketch] }))["features"][0]["component_name"]).toBe(home === "root" ? "Untitled" : home);
    if (asleep) await s.run("timeline.suppress", { features: [sketch] });
    await s.file("file.save", { path: "whole.nuocad" });
    // Its history comes into another design, with the sketch still suppressed where it was, and it lies there as it did.
    const into = await server(dir);
    const link = (await into.run("component.insert_design", { path: "whole.nuocad" }))["component"];
    await into.run("component.break_link", { component: link });
    const pocket = ((await into.read("timeline.inspect"))["features"] as Said[]).find((f) => f["command"] === "sketch.create")!;
    expect(pocket["status"]).toBe(asleep ? "suppressed" : "ok");
    if (asleep) await into.run("timeline.suppress", { features: [pocket["feature"]], suppressed: false });
    expect((await into.read("sketch.inspect", { sketch: pocket["feature"] }))["plane"].origin).toEqual(was.origin);
  });

  it.each(["to_parts", "another component"])("brings the history in of a sketch that was used before it moved: %s", async (way) => {
    const dir = folder(), s = await server(dir), base = (await s.run("component.create", { name: "Base", parent: "root", activate: true }))["component"];
    const block = (await s.run("solid.box", { corner: [0, 0, 0], length: 30, width: 10, height: 5, name: "Block" }))["feature"];
    await s.run("component.activate", { component: "root" });
    await part(s, "Other", 10, 50);
    const at = (await s.read("component.list"))["components"].find((c: Said) => c["id"] === base)["occurrences"][0]["id"];
    await s.run("occurrence.ground", { occurrence: at, grounded: false });
    await s.run("occurrence.move", { occurrence: at, translate: [100, 0, 20] });
    const sketch = (await s.run("sketch.create", { plane: { face: { step: block, role: "+z" } }, name: "Pocket" }))["feature"];
    await s.run("sketch.rectangle.two_point", { p0: [2, 2], p1: [6, 6] });
    await s.run("sketch.finish");
    const before = (await s.run("solid.extrude", { sketch, distance: 2, name: "Before" }))["feature"]; // used before it moves
    await s.run("timeline.rename", { names: [{ feature: before, name: "Lead in" }] });
    await s.run("component.move_features", way === "to_parts" ? { to_parts: true } : { features: [sketch], component: "Other" });
    await s.file("file.save", { path: "whole.nuocad" });
    const was = (await s.read("sketch.inspect", { sketch }))["world_plane"], into = await server(dir);
    const link = (await into.run("component.insert_design", { path: "whole.nuocad" }))["component"];
    expect((await into.run("component.break_link", { component: link }))["break_link"]).toMatchObject({ history: true });
    const all = (await into.read("timeline.inspect"))["features"] as Said[], pocket = all.find((f) => f["command"] === "sketch.create")!;
    expect(all.find((f) => f["command"] === "solid.extrude")!["name"]).toBe("Lead in");
    expect((await into.read("sketch.inspect", { sketch: pocket["feature"] }))["world_plane"]).toEqual(was);
  });

  it("keeps the names features were given in a part file and back, each once", async () => {
    const dir = folder(), s = await server(dir), a = await part(s, "A", 30, 0, async () => {
      await s.run("sketch.create", { plane: "XY", name: "Body (2)" });
      await s.run("sketch.finish");
    });
    const names = async () => ((await s.read("timeline.inspect"))["features"] as Said[]).map((f) => f["name"]);
    await s.run("timeline.rename", { names: [{ feature: ((await s.read("timeline.inspect"))["features"] as Said[])[0]!["feature"], name: "Body" }] });
    await s.file("file.save", { path: "whole.nuocad" });
    const was = await names();
    expect(was).toEqual(["Body", "Body (2)"]);
    await s.run("component.extract", { component: a });
    await s.run("component.break_link", { component: a });
    expect(await names()).toEqual(was);
    // Where the design has the name by now, and a sketch that comes in has the next one.
    await s.run("edit.undo");
    await s.run("sketch.create", { plane: "XY", name: "Body" });
    await s.run("sketch.finish");
    await s.run("component.break_link", { component: a });
    expect(new Set(await names()).size).toBe((await names()).length);
  });

  it("writes all of them or none, and a list of components goes whole or not at all", async () => {
    const dir = folder(), s = await server(dir);
    const a = await part(s, "A", 30, 0), b = await part(s, "B", 20, 50), empty = (await s.run("component.create", { name: "Empty", parent: "root" }))["component"];
    await s.file("file.save", { path: "whole.nuocad" });
    const was = await s.bodies();
    fs.mkdirSync(path.join(dir, "shut"));
    fs.writeFileSync(path.join(dir, "A.nuocad"), "old");
    fs.chmodSync(path.join(dir, "shut"), 0o555);
    try {
      const no = (await s.change("component.extract", { components: [a, { component: b, path: "shut/B.nuocad" }], overwrite: true }))["error"];
      expect(no).toMatchObject({ code: "Internal", sideEffects: "none" });
    } finally {
      fs.chmodSync(path.join(dir, "shut"), 0o755);
    }
    expect(fs.readFileSync(path.join(dir, "A.nuocad"), "utf8")).toBe("old");
    expect([await s.bodies(), (await s.read("component.links"))["links"]]).toEqual([was, []]);
    fs.rmSync(path.join(dir, "A.nuocad"));
    expect((await s.change("component.extract", { components: [a, empty] }))["error"].context).toMatchObject({ pointer: "/components/1" });
    expect(files(dir)).toEqual(["shut", "whole.nuocad"]);
    const r = await s.run("component.extract", { components: ["A", "Empty"], skip_refused: true });
    expect([r["parts"].length, r["kept"][0]["component"]]).toEqual([1, empty]);
    expect(files(dir)).toEqual(["A.nuocad", "shut", "whole.nuocad"]);
  });

  it("never takes the file a link finds beside the design, in a folder that was moved", async () => {
    const dir = folder(), s = await server(dir);
    fs.mkdirSync(path.join(dir, "rig"));
    const a = await part(s, "A", 30, 0);
    await s.file("file.save", { path: "rig/whole.nuocad" });
    await s.run("component.extract", { component: a });
    await s.file("file.save", { path: "rig/whole.nuocad" });
    fs.renameSync(path.join(dir, "rig"), path.join(dir, "moved"));
    const t = await server(dir), linked = fs.readFileSync(path.join(dir, "moved", "A.nuocad"));
    await t.file("doc.open", { path: "moved/whole.nuocad" });
    const second = await part(t, "A", 20, 50);
    expect(await t.run("component.extract", { component: second, overwrite: true })).toMatchObject({ path: "A (2).nuocad" });
    expect(fs.readFileSync(path.join(dir, "moved", "A.nuocad")).equals(linked)).toBe(true);
    expect(files(path.join(dir, "moved"))).toEqual(["A (2).nuocad", "A.nuocad", "whole.nuocad"]);
  });

  it("takes back only a file that is still the one it wrote", () => {
    const dir = folder(), target = nodeDesignTarget({ root: dir, projectDir: () => dir }), bytes = (t: string) => new TextEncoder().encode(t), at = path.join(dir, "A.nuocad");
    const place = (overwrite: boolean) => {
      const p = target("A.nuocad", { overwrite });
      if (!("file" in p)) throw new Error(p.error.what);
      return p;
    };
    place(false).write(bytes("ours"))();
    expect(fs.existsSync(at)).toBe(false);
    for (const before of [null, "before"]) {
      if (before !== null) fs.writeFileSync(at, before);
      const back = place(before !== null).write(bytes("ours"));
      fs.writeFileSync(at, "another program's");
      expect(back).toThrow(/changed by another program/);
      expect(fs.readFileSync(at, "utf8")).toBe("another program's");
      fs.rmSync(at);
    }
    // One that is gone meanwhile comes back as it was.
    fs.writeFileSync(at, "before");
    const back = place(true).write(bytes("ours"));
    fs.rmSync(at);
    back();
    expect(fs.readFileSync(at, "utf8")).toBe("before");
    expect(files(dir)).toEqual(["A.nuocad"]);
    // One that can't be read any more is not its own, and stays.
    for (const overwrite of [true, false]) {
      if (!overwrite) fs.rmSync(at);
      const undo = place(overwrite).write(bytes("ours"));
      fs.rmSync(at);
      fs.writeFileSync(at, "shut", { mode: 0o000 });
      expect(undo).toThrow();
      fs.chmodSync(at, 0o644);
      expect([fs.readFileSync(at, "utf8"), files(dir)]).toEqual(["shut", ["A.nuocad"]]);
    }
  });

  it("knows a linked file that is missing by either name of its folder", () => {
    const dir = folder(), real = path.join(dir, "real"), link = path.join(dir, "link");
    fs.mkdirSync(real);
    fs.symlinkSync(real, link);
    const target = nodeDesignTarget({ root: dir, projectDir: () => link });
    for (const at of [link, real]) expect(target("Plate.nuocad", { beside: true, avoid: [path.join(at, "Plate.nuocad")] })).toMatchObject({ taken: true });
  });

  it("knows a call sent again with its values in another order, and tells a late one what changed", async () => {
    const dir = folder(), s = await server(dir);
    await part(s, "A", 30, 0);
    await s.file("file.save", { path: "whole.nuocad" });
    fs.mkdirSync(path.join(dir, "parts"));
    const late = (await s.call("get_state", {}))["revision"];
    const send = (params: Said, revision: number, operationId: string) => s.call("execute", { id: "component.extract", params, intent: "split", expected_revision: revision, operationId });
    const one = await send({ components: ["A"], folder: "parts", skip_refused: true }, late, "split-2");
    expect(one["error"]).toBeUndefined();
    expect(await send({ skip_refused: true, folder: "parts", components: ["A"] }, late, "split-2")).toMatchObject({ revision: one["revision"] });
    // A new call made for the design as it was: that it changed comes first, not that the file is there by now.
    expect((await send({ components: ["A"], folder: "parts" }, late, "split-3"))["error"].code).toBe("Conflict");
    // One with a wrong path changes nothing, whatever revision it names.
    const now = (await s.call("get_state", {}))["revision"] as number;
    for (const at of [now - 1, now, now + 1]) expect((await s.call("execute", { id: "component.extract", params: { component: "A", path: "bad.txt" }, intent: "x", expected_revision: at, operationId: `bad-${at}` }))["error"]).toMatchObject({ sideEffects: "none" });
    expect((await s.call("get_state", {}))["revision"]).toBe(now);
  });

  it("finishes a linked design opened on its own: saved there, read again here", async () => {
    const dir = folder(), s = await server(dir), other = await server(dir);
    const a = await part(s, "A", 30, 0);
    await s.file("file.save", { path: "whole.nuocad" });
    await s.run("component.extract", { component: a });
    await other.file("doc.open", { path: "A.nuocad" });
    await other.run("solid.box", { corner: [0, 20, 0], length: 1, width: 1, height: 1, name: "Pin" });
    // Not saved yet: this design reads the file, and finds nothing new in it.
    expect((await s.file("component.update_links"))["updated"]).toEqual([]);
    await other.file("file.save", {});
    expect((await s.file("component.update_links"))["updated"]).toEqual([{ component: a, name: "A" }]);
    expect((await s.bodies()).map(([n]) => n)).toContain("Pin");
    // Or from here in one call, which edits, updates and saves.
    const [link] = (await s.read("component.links"))["links"];
    await s.run("component.edit_in_place", { component: a, expected_definition: link.content, steps: [{ id: "solid.box", params: { corner: [0, 40, 0], length: 2, width: 1, height: 1, name: "Key" } }] });
    await other.file("doc.open", { path: "A.nuocad" });
    expect((await other.bodies()).map(([n]) => n)).toContain("Key");
  });
});

it("names part files as every file system takes them", () => {
  expect(["Arm", " a/b:c ", "AUX", "nul.x", "...", "", "x\u202Ey", "é".repeat(150)].map(partStem)).toEqual(["Arm", "a_b_c", "_AUX", "_nul.x", "Untitled", "Untitled", "xy", "é".repeat(100)]);
});
