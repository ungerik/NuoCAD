// What an agent changes across design files, in the core: component.edit_in_place, which changes a linked design from the
// design that shows it, component.paste_from_design, and the joints and poses that travel with a component's history. The
// numbers are worked out by hand from the boxes.

import { describe, expect, it } from "vitest";
import { parseLog, serializeLog } from "../src/log/file.js";
import { AssetStore } from "../src/ops/assets.js";
import { DesignOps, loadableCommands, loadedParamsError } from "../src/ops/cadops.js";
import type { ErrorCode } from "../src/ops/errors.js";
import { assetsOf, newProject, readDesignFile, writeProject } from "../src/project/container.js";
import { designContent } from "../src/project/content.js";
import { expectClose, kernel, meta, must, refused, solver } from "./support.js";

type P = Record<string, unknown>;
const run = (ops: DesignOps, id: string, params: P): Record<string, any> => must(ops.execute(id, params, meta(ops, id))) as never;
const no = (ops: DesignOps, id: string, params: P, code: ErrorCode = "BadParams") => {
  const before = JSON.stringify(ops.entries()), assets = ops.assets.names().join();
  const e = refused(ops.execute(id, params, meta(ops, id)), code);
  expect(JSON.stringify(ops.entries())).toBe(before);
  expect(ops.assets.names().join()).toBe(assets);
  return e;
};
const read = (ops: DesignOps, id: string, params: P = {}) => must(ops.read(id, params)) as unknown as Record<string, any>;
const design = () => new DesignOps(kernel, solver);
const box = (ops: DesignOps, name: string, corner: number[], size: (number | string)[]) => run(ops, "solid.box", { corner, length: size[0], width: size[1], height: size[2], name });
const fileOf = (ops: DesignOps): Uint8Array => writeProject({ ...newProject(serializeLog(ops.entries(), "2027-01-01T00:00:00.000Z")), files: ops.assets.pick(ops.assetNames()) });
const given = (ops: DesignOps, bytes: Uint8Array): string => must(ops.addAsset(bytes)).asset;
function opened(bytes: Uint8Array): DesignOps {
  const file = readDesignFile(bytes);
  if (!file.ok) throw new Error(file.what);
  const parsed = parseLog(file.project.log, loadableCommands(), loadedParamsError);
  if (!parsed.ok) throw new Error(parsed.error.what);
  const assets = new AssetStore();
  expect(assets.load(Object.entries(assetsOf(file.project)) as never)).toEqual([]);
  return DesignOps.fromEntries(kernel, solver, parsed.log.entries.map((r) => r.entry), { assets });
}
const faceAt = (ops: DesignOps, body: string, at: number[]): { step: string; role: string } =>
  (read(ops, "model.faces", { body }).faces as { face: { step: string; role: string }; centroid: number[] }[]).find((f) => f.centroid.every((x, i) => Math.abs(x - at[i]!) < 1e-6))!.face;
/** The boxes round every body where it stands, by its name there. */
const boxes = (ops: DesignOps): Record<string, number[]> => Object.fromEntries((read(ops, "component.properties", { component: "root" }).bodies as { name: string; bbox: { min: number[]; max: number[] } }[]).map((b, k, all) => [all.slice(0, k).some((x) => x.name === b.name) ? `${b.name}@${k}` : b.name, [...b.bbox.min, ...b.bbox.max].map((x) => Math.round(x * 1e6) / 1e6 + 0)]));

/** An arm of 40 × 20 × 4 mm with a parameter for its length, as a file. */
function arm(): { ops: DesignOps; bytes: Uint8Array; bar: string } {
  const ops = design();
  run(ops, "component.rename", { component: "root", name: "Arm" });
  run(ops, "parameters.add", { name: "length", expression: "40 mm" });
  const bar = box(ops, "Bar", [0, 0, 0], ["length", 20, 4]).feature;
  return { ops, bytes: fileOf(ops), bar };
}
/** A frame that shows the arm twice, at x = 100 and turned by 90° about z at y = 100, and has a pin over the second. */
function frame(bytes = arm().bytes): { ops: DesignOps; link: string; second: string; content: string } {
  const ops = design();
  const link = run(ops, "component.insert_design", { path: given(ops, bytes), name: "Arm", link: { file: "/parts/arm.nuocad" }, translate: [100, 0, 0] }).component!;
  const second = run(ops, "occurrence.copy", { component: link, parent: "root", translate: [0, 0, 0] }).occurrence!;
  run(ops, "occurrence.move", { occurrence: second, to_matrix: [0, -1, 0, 0, 1, 0, 0, 100, 0, 0, 1, 0] });
  run(ops, "solid.cylinder", { base: [-10, 130, 0], diameter: 6, height: 50, name: "Pin" });
  return { ops, link, second, content: designContent(bytes)! };
}
const HOST = (content: string | null) => (ops: DesignOps) => (read(ops, "component.links").links as { step: string }[]).map((l) => ({ step: l.step, file: "/parts/arm.nuocad", content }));

describe("component.edit_in_place", () => {
  it("drills the linked design where something here stands, in every placement, as one undo", () => {
    const { ops, second, content, link } = frame();
    const before = ops.entries().length;
    const r = run(ops, "component.edit_in_place", {
      occurrence: second,
      expected_definition: content,
      destination: "here",
      steps: [
        { id: "sketch.create", params: { plane: "XY", name: "Hole" } },
        { id: "sketch.circle.center", params: { center: { $sketch_point: { body: "Pin", face: 0 } }, radius: 3 } },
        { id: "sketch.finish" },
        { id: "solid.extrude", params: { sketch: "$0", distance: 4, operation: "cut" } },
      ],
    });
    // The pin stands at (-10, 130): in the arm there, turned by 90° about (0, 100), that is (30, 10).
    expect(r.taken_from_here).toEqual([expect.objectContaining({ step: 1, pointer: "/steps/1/params/center", value: [30, 10] })]);
    expect(r).toMatchObject({ component: link, destination: { kind: "here" }, definition: { name: "Arm", content_before: content, revision_before: 3, revision: 7, edited_in: "root" } });
    expect(r.placements.map((p: P) => p["label"])).toEqual(["Arm:1", "Arm:2"]);
    expect(r.propagation).toMatchObject({ updated: [{ component: link }], left: [] });
    const volume = 40 * 20 * 4 - Math.PI * 9 * 4;
    expectClose(r.impact.bodies[0].after.volume_mm3, volume, 1e-6);
    expect(r.definition.content).toBe(designContent(ops.assets.designBytes(r.definition.copy)!));
    // Kept in this design alone: no link to a file is left, and it opens again as it is.
    expect(read(ops, "component.links").links).toEqual([]);
    const again = opened(fileOf(ops));
    expectClose(read(again, "inspect.measure", { body: "Bar" }).bodies[0].volume_mm3 ?? volume, volume, 1e-6);
    expect(boxes(again)).toEqual(boxes(ops));
    must(ops.undo(meta(ops, "back")));
    expect(ops.entries().filter((e) => e.entry.kind === "head")).toHaveLength(1);
    expect(ops.entries().length).toBeGreaterThan(before);
    expect(read(ops, "component.links").links[0]).toMatchObject({ file: "/parts/arm.nuocad", content });
  });

  it("amends and retracts steps of the linked design, and tells the revision to edit from next", () => {
    const { bytes, bar } = arm(), { ops, link, content } = frame(bytes);
    const first = run(ops, "component.edit_in_place", { component: "Arm", expected_definition: content, destination: "here", steps: [{ amend: bar, params: { height: 6 }, intent: "stiffer" }] });
    expect(boxes(ops)["Bar"]).toEqual([100, 0, 0, 140, 20, 6]);
    expect(first.propagation.updated).toEqual([expect.objectContaining({ component: link })]);
    // Decided on the design as it was: refused, with what it says now.
    expect(no(ops, "component.edit_in_place", { component: "Arm", expected_definition: content, destination: "here", steps: [{ amend: bar, params: { height: 7 } }] }, "Conflict").context).toMatchObject({ current: first.definition.content });
    run(ops, "component.edit_in_place", { component: "Arm", expected_definition: first.definition.content, destination: "here", steps: [{ id: "solid.box", params: { corner: [0, 0, 6], length: 5, width: 5, height: 5, name: "Lug" } }, { amend: "$0", params: { height: 9 } }] });
    expect(boxes(ops)["Lug"]).toEqual([100, 0, 6, 105, 5, 15]);
  });

  it("refuses an edit that breaks something, in the linked design or here, and lands it when asked", () => {
    const { bytes, bar } = arm(), { ops, content } = frame(bytes);
    const top = faceAt(ops, "Bar", [120, 10, 4]);
    const onTop = run(ops, "sketch.create", { plane: { face: top }, name: "On top" }).feature;
    run(ops, "sketch.circle.center", { center: [0, 0], radius: 2 });
    run(ops, "sketch.finish", {});
    run(ops, "solid.extrude", { sketch: onTop, distance: 5, operation: "new", name: "Cap" });
    const gone = { component: "Arm", expected_definition: content, destination: "here", steps: [{ id: "solid.box", params: { corner: [0, 0, 0], length: 1, width: 1, height: 1, name: "Stub" } }, { retract: bar }] };
    expect(no(ops, "component.edit_in_place", { ...gone, steps: [{ retract: bar }] }, "Disabled").what).toContain("no solid body");
    const e = no(ops, "component.edit_in_place", gone);
    expect(e.context).toMatchObject({ pointer: "/breaking" });
    expect(e.what).toContain('"keep"');
    expect((e.context as P)["impact"] ?? (e.context as P)["definition_impact"]).toBeDefined();
    const r = run(ops, "component.edit_in_place", { ...gone, breaking: "keep" });
    expect(r.impact.features.breaking.length + r.impact.conflicts.opened.length).toBeGreaterThan(0);
  });

  it("writes only a file its host found unchanged, and says what stays behind", () => {
    const { bytes, bar } = arm(), { ops, content } = frame(bytes);
    const steps = [{ amend: bar, params: { height: 5 } }], edit = { component: "Arm", expected_definition: content, steps };
    expect(no(ops, "component.edit_in_place", edit, "Disabled").recovery).toContain('destination: "here"');
    expect(no(ops, "component.edit_in_place", { ...edit, host: HOST("f".repeat(64))(ops) }, "Conflict").context).toMatchObject({ file: "/parts/arm.nuocad", file_content: "f".repeat(64) });
    expect(no(ops, "component.edit_in_place", { ...edit, host: HOST(content)(ops).map((h) => ({ ...h, problem: "the file is read-only on disk" })) }, "Disabled").what).toContain("read-only");
    // A second component linked to the same file, at the same copy, and one that reads an older copy of it.
    const path = read(ops, "component.links").links[0].path;
    run(ops, "component.insert_design", { path, name: "Spare", link: { file: "/parts/arm.nuocad" }, translate: [0, -100, 0] });
    const old = arm().ops;
    const older = run(ops, "component.insert_design", { path: given(ops, fileOf(old)), name: "Old", link: { file: "/parts/arm.nuocad" }, translate: [0, -200, 0] }).component;
    const r = run(ops, "component.edit_in_place", { ...edit, host: HOST(content)(ops) });
    expect(r.propagation.updated.map((u: P) => u["name"])).toEqual(["Arm", "Spare"]);
    expect(r.propagation.left).toEqual([expect.objectContaining({ component: older, name: "Old" })]);
    expect(r.destination).toEqual({ kind: "file", file: "/parts/arm.nuocad" });
    expect(r.warnings.join()).toContain("not out of the file");
    expect(boxes(ops)["Bar"]![5]).toBe(5);
  });

  it("changes one component alone with update: this, and links it to a new file when asked", () => {
    const { bytes, bar } = arm(), { ops, content } = frame(bytes), path = read(ops, "component.links").links[0].path;
    run(ops, "component.insert_design", { path, name: "Spare", link: { file: "/parts/arm.nuocad" }, translate: [0, -100, 0] });
    const r = run(ops, "component.edit_in_place", { component: "Spare", expected_definition: content, destination: "new_file", path: "spare.nuocad", host: [{ file: "/parts/spare.nuocad", relative: "spare.nuocad", content: null }], steps: [{ amend: bar, params: { height: 9 } }] });
    expect(r.propagation).toMatchObject({ updated: [{ name: "Spare" }], left: [{ name: "Arm" }] });
    expect((read(ops, "component.links").links as P[]).map((l) => [l["name"], l["file"]])).toEqual([["Arm", "/parts/arm.nuocad"], ["Spare", "/parts/spare.nuocad"]]);
  });

  it("is the same change when its reply was lost and the file already says what it wrote", () => {
    const { bytes, bar } = arm(), { ops, content } = frame(bytes), m = meta(ops, "stiffer");
    const edit = { component: "Arm", expected_definition: content, steps: [{ amend: bar, params: { height: 5 } }] };
    const first = must(ops.execute("component.edit_in_place", { ...edit, host: HOST(content)(ops) }, m)) as unknown as Record<string, any>;
    const again = must(ops.execute("component.edit_in_place", { ...edit, host: HOST(first["definition"].content)(ops) }, m)) as unknown as Record<string, any>;
    expect(again["revision"]).toBe(first["revision"]);
    expect(refused(ops.execute("component.edit_in_place", { ...edit, steps: [{ amend: bar, params: { height: 6 } }] }, m), "BadParams").context).toMatchObject({ pointer: "/operationId" });
  });

  it("edits a component inside the linked design in that one's coordinates", () => {
    const inner = design();
    const wheel = run(inner, "component.create", { name: "Wheel", activate: true, transform: [1, 0, 0, 10, 0, 1, 0, 0, 0, 0, 1, 0] }).component!;
    box(inner, "Rim", [0, 0, 0], [5, 5, 5]);
    run(inner, "component.activate", { component: "root" });
    const ops = design(), bytes = fileOf(inner);
    run(ops, "component.insert_design", { path: given(ops, bytes), name: "Cart", structure: true, translate: [0, 50, 0] });
    const shown = (read(ops, "component.list").components as { id: string; name: string }[]).find((c) => c.name === "Wheel")!.id;
    const r = run(ops, "component.edit_in_place", { component: shown, expected_definition: designContent(bytes)!, destination: "here", steps: [{ id: "solid.box", params: { corner: { $point: [12, 51, 5] }, length: 1, width: 1, height: 1, name: "Lug" } }] });
    expect(r.definition.edited_in).toBe(wheel);
    expect(r.taken_from_here[0].value).toEqual([2, 1, 5]);
    expect(boxes(ops)["Lug"]).toEqual([12, 51, 5, 13, 52, 6]);
  });

  it("is refused with a way on where it can't be made", () => {
    const { bytes, bar } = arm(), { ops, content } = frame(bytes), base = { component: "Arm", expected_definition: content, destination: "here" };
    box(ops, "Own", [0, 0, 50], [1, 1, 1]);
    const own = run(ops, "component.create", { name: "Mine" }).component!;
    expect(no(ops, "component.edit_in_place", { ...base, component: own, steps: [{ retract: bar }] }).context).toMatchObject({ pointer: "/component" });
    expect(no(ops, "component.edit_in_place", { ...base, steps: [{ retract: "nothing" }] }).context).toMatchObject({ pointer: "/steps/0/retract" });
    expect(no(ops, "component.edit_in_place", { ...base, steps: [{ id: "solid.box", params: { corner: { $point: [0, 0, 0] }, length: 1, width: 1, height: 1 } }] }).context).toMatchObject({ pointer: "/component" });
    expect(no(ops, "component.edit_in_place", { ...base, steps: [{ id: "sketch.create", params: { plane: "XY" } }] }).what).toContain("no sketch open");
    expect(no(ops, "component.edit_in_place", { ...base, steps: [{ id: "component.edit_in_place", params: {} }] }).context).toMatchObject({ pointer: "/steps/0/id" });
    expect(no(ops, "component.edit_in_place", { ...base, steps: [{ id: "solid.box", params: { length: 1 } }] }).context).toMatchObject({ index: 0 });
    expect(no(ops, "component.edit_in_place", { ...base, path: "x.nuocad", steps: [{ retract: bar }] }).context).toMatchObject({ pointer: "/path" });
    expect(no(ops, "component.edit_in_place", { expected_definition: content, destination: "here", steps: [{ retract: bar }] }).context).toMatchObject({ pointer: "/component" });
  });

  it("keeps the numbering of its own steps inside a batch, whose results name the rest", () => {
    const { ops, content } = frame();
    const r = must(ops.batch([
      { command: "solid.box", params: { corner: [0, 0, 60], length: 1, width: 1, height: 1, name: "Own" } },
      { command: "component.edit_in_place", params: { component: "Arm", expected_definition: content, destination: "here", steps: [{ id: "solid.box", params: { corner: [0, 0, 4], length: 5, width: 5, height: 5, name: "Lug" } }, { amend: "$0", params: { height: 9 } }] } },
      { command: "component.edit_in_place", params: { component: "Arm", expected_definition: "$1.definition.content", destination: "here", steps: [{ id: "solid.box", params: { corner: [0, 10, 4], length: 5, width: 5, height: 5, name: "Lug 2" } }] } },
    ], meta(ops, "two edits")));
    expect(r.evaluation.status).toBe("ok");
    expect(boxes(ops)).toMatchObject({ Lug: [100, 0, 4, 105, 5, 13], "Lug 2": [100, 10, 4, 105, 15, 9] });
  });

  it("is shown by edit.try before anything changes", () => {
    const { bytes, bar } = arm(), { ops, content } = frame(bytes), before = JSON.stringify(ops.entries());
    const t = read(ops, "edit.try", { id: "component.edit_in_place", params: { component: "Arm", expected_definition: content, destination: "here", steps: [{ amend: bar, params: { height: 8 } }] } });
    expect(t["would"]).toBe("land");
    expect(JSON.stringify(ops.entries())).toBe(before);
  });
});

/** A machine: a hinge of two leaves with a joint and a pose inside, used twice, and a loose plate. */
function machine() {
  const ops = design();
  run(ops, "parameters.add", { name: "width", expression: "20 mm" });
  const hinge = run(ops, "component.create", { name: "Hinge", activate: true, transform: [1, 0, 0, 200, 0, 1, 0, 0, 0, 0, 1, 0] }).component!;
  const a = run(ops, "component.create", { name: "Fixed", activate: true }).component!;
  box(ops, "Leaf A", [0, 0, 0], ["width", 10, 2]);
  run(ops, "component.activate", { component: hinge });
  const b = run(ops, "component.create", { name: "Moving", activate: true }).component!;
  box(ops, "Leaf B", [0, 0, 2], ["width", 10, 2]);
  run(ops, "component.activate", { component: "root" });
  const copy = run(ops, "occurrence.copy", { component: hinge, parent: "root", translate: [0, 50, 0] }).occurrence!;
  run(ops, "joint.create", { kind: "slider", name: "Slide", a: { occurrence: [hinge, a], frame: { origin: [200, 0, 2], z: [1, 0, 0] } }, b: { occurrence: [hinge, b], frame: { origin: [200, 0, 2], z: [1, 0, 0] } } });
  box(ops, "Plate", [0, 0, -5], [30, 30, 5]);
  run(ops, "appearance.assign", { bodies: ["Plate"], color: "#00ff00" });
  return { ops, hinge, moving: b, copy, bytes: fileOf(ops) };
}

describe("component.paste_from_design", () => {
  it("brings a component with its steps, parameters, placements and joints, and nothing of the other design changes", () => {
    const m = machine(), ops = design();
    run(ops, "parameters.add", { name: "width", expression: "5 mm" });
    const r = run(ops, "component.paste_from_design", { path: given(ops, m.bytes), source: "/parts/machine.nuocad", objects: [{ component: "Hinge" }] });
    const p = r.pasted[0];
    expect(r.source).toMatchObject({ file: "/parts/machine.nuocad", revision: m.ops.entries().length, content: designContent(m.bytes) });
    expect(p).toMatchObject({ object: 0, name: "Hinge", history: "steps" });
    expect(p.placements.map((x: P) => x["from_path"])).toEqual([[m.hinge], [m.copy]]);
    expect(r.renamed_parameters).toEqual([expect.objectContaining({ from: "width", to: expect.stringMatching(/^width./) })]);
    expect(boxes(ops)["Leaf A"]).toEqual([200, 0, 0, 220, 10, 2]);
    expect(p.joints).toEqual([expect.objectContaining({ name: "Slide" })]);
    expect((read(ops, "joint.list").joints as P[]).map((j) => [j["name"], j["state"]])).toEqual([["Slide", "holds"]]);
    // Its own from now on: its parameter drives it here.
    run(ops, "parameters.change", { name: r.renamed_parameters[0].to, expression: "25 mm" });
    expect(boxes(ops)["Leaf A"]).toEqual([200, 0, 0, 225, 10, 2]);
    const again = opened(fileOf(ops));
    expect(boxes(again)).toEqual(boxes(ops));
    expect((read(again, "joint.list").joints as P[])[0]).toMatchObject({ name: "Slide", state: "holds" });
    must(ops.undo(meta(ops, "back")));
    must(ops.undo(meta(ops, "back")));
    expect(ops.getState().bodies).toEqual([]);
  });

  it("brings one placement alone, and a body as its exact shape with its look and where it came from", () => {
    const m = machine(), ops = design(), path = given(ops, m.bytes);
    const r = run(ops, "component.paste_from_design", { path, objects: [{ occurrence: [m.copy] }, { body: "Plate" }], matrix: [1, 0, 0, 1000, 0, 1, 0, 0, 0, 0, 1, 0] });
    expect(r.pasted.map((p: P) => [p["object"], p["history"]])).toEqual([[0, "steps"], [1, "result"]]);
    expect(r.pasted[0].placements).toHaveLength(1);
    expect(boxes(ops)).toMatchObject({ "Leaf A": [1200, 50, 0, 1220, 60, 2], Plate: [1000, 0, -5, 1030, 30, 0] });
    expect(ops.entries().map((e) => JSON.stringify(e.entry)).filter((e) => e.includes('"provenance"') && e.includes(`"file":"${designContent(m.bytes)}"`))).toHaveLength(1);
    expect((read(ops, "inspect.measure", { body: "Plate" }).bodies as P[])).toHaveLength(1);
  });

  it("brings a component as finished shapes, at an origin, into a component that is placed", () => {
    const m = machine(), ops = design();
    const into = run(ops, "component.create", { name: "Shelf", transform: [1, 0, 0, 7, 0, 1, 0, 0, 0, 0, 1, 0] }).component!;
    const r = run(ops, "component.paste_from_design", { path: given(ops, m.bytes), objects: [{ component: "Hinge" }], history: "result", into: "Shelf", placement: "origin" });
    expect(r.into).toBe(into);
    expect(r.pasted[0].bodies_made.map((b: P) => b["from"])).toHaveLength(2);
    expect(boxes(ops)["Leaf A"]).toEqual([7, 0, 0, 27, 10, 2]);
    expect(read(ops, "joint.list").joints).toEqual([]);
  });

  it("takes the design as it was at an earlier revision", () => {
    const a = arm(), at = a.ops.entries().length;
    const part = run(a.ops, "component.create", { name: "Foot", activate: true }).component!;
    const foot = box(a.ops, "Sole", [0, 0, 0], [3, 3, 3]).feature, then = a.ops.entries().length;
    must(a.ops.amend(foot, { height: 30 }, meta(a.ops, "higher")));
    const ops = design(), path = given(ops, fileOf(a.ops));
    const r = run(ops, "component.paste_from_design", { path, revision: then, objects: [{ component: part }] });
    expect(r.source.revision).toBe(then);
    expect(boxes(ops)["Sole"]![5]).toBe(3);
    expect(no(ops, "component.paste_from_design", { path, revision: at, objects: [{ component: part }] }).context).toMatchObject({ pointer: "/objects/0/component" });
    expect(no(ops, "component.paste_from_design", { path, revision: 999, objects: [{ component: part }] }).context).toMatchObject({ pointer: "/revision" });
  });

  it("is refused where what it is asked for can't come, naming why", () => {
    const m = machine(), ops = design(), path = given(ops, m.bytes);
    expect(no(ops, "component.paste_from_design", { path, objects: [{ body: "Nothing" }] }).context).toMatchObject({ pointer: "/objects/0/body" });
    expect(no(ops, "component.paste_from_design", { path, objects: [{ component: "root" }] }).what).toContain("component.insert_design");
    expect(no(ops, "component.paste_from_design", { path, objects: [{ body: "Plate" }], history: "steps" }).context).toMatchObject({ pointer: "/objects/0" });
    expect(no(ops, "component.paste_from_design", { path, objects: [{ body: "Plate" }], matrix: [2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0] }).context).toMatchObject({ pointer: "/matrix" });
    const f = frame();
    expect(no(f.ops, "component.paste_from_design", { path: given(f.ops, m.bytes), objects: [{ body: "Plate" }], into: "Arm" }).what).toContain("component.edit_in_place");
    // A component whose step uses a face outside it comes as its result alone.
    const o = design();
    const base = box(o, "Base", [0, 0, 0], [10, 10, 10]);
    expect(base.feature).toBeTruthy();
    run(o, "component.create", { name: "Cap", activate: true });
    const onBase = run(o, "sketch.create", { plane: { face: faceAt(o, "Base", [5, 5, 10]) }, name: "On base" }).feature;
    run(o, "sketch.circle.center", { center: [5, 5], radius: 2 });
    run(o, "sketch.finish", {});
    run(o, "solid.extrude", { sketch: onBase, distance: 5, operation: "new", name: "Stud" });
    const other = given(ops, fileOf(o));
    expect(no(ops, "component.paste_from_design", { path: other, objects: [{ component: "Cap" }] }).what).toContain("outside");
    run(ops, "component.paste_from_design", { path: other, objects: [{ component: "Cap" }], history: "result" });
    expect(boxes(ops)["Stud"]).toEqual([3, 3, 10, 7, 7, 15]);
  });
});

describe("joints that travel with a component's history", () => {
  it("go into the file of an extracted component and come back when its link is broken", () => {
    const m = machine();
    run(m.ops, "occurrence.drag", { occurrence: [m.hinge, m.moving], translate: [4, 0, 0] });
    const r = run(m.ops, "component.extract", { component: m.hinge, path: "/parts/hinge.nuocad", link: { file: "/parts/hinge.nuocad" } });
    const inside = opened(m.ops.assets.designBytes(r.file)!);
    expect((read(inside, "joint.list").joints as P[]).map((j) => [j["name"], j["state"]])).toEqual([["Slide", "holds"]]);
    expect(read(m.ops, "joint.list").joints).toEqual([]);
    run(m.ops, "component.break_link", { component: r.component });
    expect((read(m.ops, "joint.list").joints as P[]).map((j) => [j["name"], j["state"]])).toEqual([["Slide", "holds"]]);
    expect(boxes(opened(fileOf(m.ops)))).toEqual(boxes(m.ops));
  });
});
