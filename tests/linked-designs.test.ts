// Designs linked into a design (step A3b of docs/plans/2026-11-18-extensions-mesh-assemblies.md): component.insert_design,
// component.set_link_parameters, component.link_mode, component.copies, component.replace_with_link, component.extract,
// component.break_link on a design, updates of linked designs, and file.package. The cases are those of upstream's tests
// (ca999a7d: crates/engine/src/cmd/component_link_tests.rs, link_parameters.rs, component_extract.rs and file.rs); the
// numbers are worked out by hand from the boxes.

import { describe, expect, it } from "vitest";
import { parseLog, serializeLog } from "../src/log/file.js";
import { DesignOps, loadableCommands, loadedParamsError, type OpResult } from "../src/ops/cadops.js";
import type { ErrorCode } from "../src/ops/errors.js";
import { AssetStore } from "../src/ops/assets.js";
import { newProject, writeProject } from "../src/project/container.js";
import { designContent } from "../src/project/content.js";
import { fromBase64 } from "../src/util/base64.js";
import { readDesignFile, assetsOf } from "../src/project/container.js";
import { kernel, meta, must, refused, solver } from "./support.js";

type P = Record<string, unknown>;
const run = (ops: DesignOps, id: string, params: P): OpResult => must(ops.execute(id, params, meta(ops, id)));
const no = (ops: DesignOps, id: string, params: P, code: ErrorCode = "BadParams") => {
  const before = JSON.stringify(ops.entries());
  const e = refused(ops.execute(id, params, meta(ops, id)), code);
  expect(JSON.stringify(ops.entries())).toBe(before);
  return e;
};
const read = (ops: DesignOps, id: string, params: P = {}) => must(ops.read(id, params)) as unknown as Record<string, never>;
const design = () => new DesignOps(kernel, solver);
const box = (ops: DesignOps, name: string, corner: number[], size: (number | string)[]) => run(ops, "solid.box", { corner, length: size[0], width: size[1], height: size[2], name });

const logOf = (ops: DesignOps) => serializeLog(ops.entries(), "2027-01-01T00:00:00.000Z");
/** The design as the file a save writes. */
const fileOf = (ops: DesignOps): Uint8Array => {
  return writeProject({ ...newProject(logOf(ops)), files: ops.assets.pick(ops.assetNames()) });
};
const given = (ops: DesignOps, other: DesignOps | Uint8Array): string => must(ops.addAsset(other instanceof Uint8Array ? other : fileOf(other))).asset;

function reopen(ops: DesignOps): DesignOps {
  const parsed = parseLog(logOf(ops), loadableCommands(), loadedParamsError);
  if (!parsed.ok) throw new Error(parsed.error.what);
  const assets = new AssetStore();
  expect(assets.load(ops.assets.pick(ops.assetNames()))).toEqual([]);
  return DesignOps.fromEntries(kernel, solver, parsed.log.entries.map((r) => r.entry), { assets });
}

/** The box round each body where the design shows it, rounded to 1e-6 mm, by name; a further placement's as `name@2`. */
function boxes(ops: DesignOps): Record<string, number[]> {
  const r = read(ops, "component.properties", { component: "root" }) as unknown as { bodies: { name: string; bbox: { min: number[]; max: number[] } }[] };
  const out: Record<string, number[]> = {};
  for (const b of r.bodies) {
    let key = b.name;
    for (let k = 2; key in out; k++) key = `${b.name}@${k}`;
    out[key] = [...b.bbox.min, ...b.bbox.max].map((x) => Math.round(x * 1e6) / 1e6 + 0);
  }
  return out;
}

const volumeOf = (ops: DesignOps, body: string): number => (read(ops, "inspect.measure", { body }) as unknown as { bodies: { mass_g: number }[] }).bodies[0]!.mass_g;

/** The face of `body` whose middle is at a point, as a reference. */
const faceAt = (ops: DesignOps, body: string, at: number[]): { step: string; role: string } =>
  (read(ops, "model.faces", { body }) as unknown as { faces: { face: { step: string; role: string }; centroid: number[] }[] }).faces.find((f) => f.centroid.every((x, i) => Math.abs(x - at[i]!) < 1e-6))!.face;

/** A design "Beam": a box of the parameter `length` (40 mm) by 10 by 5, red, of steel, with a part number. */
function beam(): DesignOps {
  const ops = design();
  run(ops, "component.rename", { component: "root", name: "Beam" });
  run(ops, "parameters.add", { name: "length", expression: "40 mm" });
  run(ops, "parameters.add", { name: "lean", expression: "5 deg" });
  box(ops, "Bar", [0, 0, 0], ["length", 10, 5]);
  run(ops, "appearance.assign", { bodies: ["Bar"], color: "#ff0000" });
  run(ops, "material.assign", { bodies: ["Bar"], material: "Steel" });
  run(ops, "document.metadata.set", { values: { part_number: "B-1" } });
  return ops;
}

/** A design "Cart" with two components: a wheel placed twice and a deck. */
function cart(): { ops: DesignOps; wheel: string; second: string } {
  const ops = design();
  run(ops, "component.rename", { component: "root", name: "Cart" });
  box(ops, "Deck", [0, 0, 10], [50, 20, 2]);
  const wheel = run(ops, "component.create", { name: "Wheel", activate: true }).component!;
  run(ops, "solid.cylinder", { base: [0, 0, 0], diameter: 10, height: 4, name: "Rim" });
  run(ops, "component.activate", { component: "root" });
  const second = run(ops, "occurrence.copy", { component: wheel, translate: [50, 0, 0] }).occurrence!;
  return { ops, wheel, second };
}

describe("component.insert_design", () => {
  it("brings the finished bodies in a component of its own, with looks, material and part properties, and opens again", () => {
    const ops = design();
    const r = run(ops, "component.insert_design", { path: given(ops, beam()), translate: [100, 0, 0] });
    expect(ops.getState().components!.find((c) => c.id === r.component)!.name).toBe("Beam");
    expect(boxes(ops)).toEqual({ Bar: [100, 0, 0, 140, 10, 5] });
    const check = (o: DesignOps) => {
      expect(o.getState().components!.find((c) => c.id === r.component)).toMatchObject({ metadata: { part_number: "B-1" } });
      const measured = (read(o, "inspect.measure", { body: "Bar" }) as unknown as { bodies: { material: string; mass_g: number }[] }).bodies[0]!;
      expect(measured.material).toBe("Steel");
      expect(measured.mass_g).toBeCloseTo(2 * 7.85, 9);
      expect(JSON.stringify(read(o, "appearance.list"))).toContain("ff0000");
    };
    const again = reopen(ops);
    expect(boxes(again)).toEqual(boxes(ops));
    for (const o of [ops, again]) check(o);
  });

  it("builds the design with the values given for its parameters, which follow this design's", () => {
    const ops = design();
    run(ops, "parameters.add", { name: "span", expression: "30 mm" });
    const path = given(ops, beam());
    const a = run(ops, "component.insert_design", { path, parameters: { length: "span * 2" } });
    run(ops, "component.insert_design", { path, parameters: { length: 15 }, translate: [0, 50, 0] });
    expect(boxes(ops)).toEqual({ Bar: [0, 0, 0, 60, 10, 5], "Bar (2)": [0, 50, 0, 15, 60, 5] });
    run(ops, "component.activate", { component: a.component });
    const held = run(ops, "construct.plane.offset", { base: { face: faceAt(ops, "Bar", [60, 5, 2.5]) }, offset: 3 }).feature;
    run(ops, "component.activate", { component: "root" });
    const change = run(ops, "parameters.change", { name: "span", expression: "35 mm" });
    expect(change.regenerated).toEqual([a.feature]);
    expect(boxes(ops)["Bar"]).toEqual([0, 0, 0, 70, 10, 5]);
    expect(ops.planes().find((p) => p.id === held)!.frame.origin[0]).toBeCloseTo(73, 9);
    expect(ops.getState().conflicts ?? []).toEqual([]);
    expect(boxes(reopen(ops))).toEqual(boxes(ops));
  });

  it("refuses values the design does not take", () => {
    const ops = design(), path = given(ops, beam());
    run(ops, "parameters.add", { name: "turn", expression: "5 deg" });
    expect(no(ops, "component.insert_design", { path, parameters: { width: 3 } }).context).toMatchObject({ pointer: "/parameters/width" });
    expect(no(ops, "component.insert_design", { path, parameters: { length: "turn" } }).what).toContain("a length, as the linked design's parameter is, not an angle");
    expect(no(ops, "component.insert_design", { path, parameters: { length: "nothing" } }).context).toMatchObject({ pointer: "/parameters/length" });
    expect(no(ops, "component.insert_design", { path, configuration: "Long" }).context).toMatchObject({ pointer: "/configuration" });
    expect(no(ops, "component.insert_design", { path, matrix: [2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0] }).context).toMatchObject({ pointer: "/matrix" });
    expect(no(ops, "component.insert_design", { path, axis: [0, 0, 1] }).context).toMatchObject({ pointer: "/angle" });
    expect(no(ops, "component.insert_design", { path, link: true }).context).toMatchObject({ pointer: "/link" });
    expect(no(ops, "component.insert_design", { path: given(ops, design()) }).what).toContain("no solid body");
    expect(no(ops, "component.insert_design", { path: `assets/${"0".repeat(64)}.nuocad` }).context).toMatchObject({ pointer: "/path" });
  });

  it("places the component by a turn about a point, in the parent named, and again with reuse", () => {
    const ops = design(), path = given(ops, beam());
    const frame = run(ops, "component.create", { name: "Frame", activate: false }).component!;
    const a = run(ops, "component.insert_design", { path, parent: "Frame", axis: [0, 0, 1], angle: 90, origin: [40, 0, 0], name: "Left" });
    expect(ops.getState().components!.find((c) => c.id === a.component)).toMatchObject({ name: "Left", parent: frame });
    // (x, y) about (40, 0) by 90 degrees: (40 - y, x - 40).
    expect(boxes(ops)).toEqual({ Bar: [30, -40, 0, 40, 0, 5] });
    const entries = ops.entries().length;
    const b = run(ops, "component.insert_design", { path, reuse: true, translate: [0, 0, 20] });
    expect(b.component).toBe(a.component);
    expect(ops.entries().length).toBe(entries + 1);
    expect(boxes(ops)).toEqual({ Bar: [0, 0, 20, 40, 10, 25], "Bar@2": [30, -40, 0, 40, 0, 5] });
    const c = run(ops, "component.insert_design", { path, reuse: true, parameters: { length: 8 } });
    expect(c.component).not.toBe(a.component);
  });

  it("keeps the design's components and placements with structure, and every place of a body without", () => {
    const { ops: other } = cart();
    const ops = design(), path = given(ops, other);
    const flat = run(ops, "component.insert_design", { path });
    const rims = { Rim: [-5, -5, 0, 5, 5, 4], "Rim (2)": [45, -5, 0, 55, 5, 4] };
    expect(boxes(ops)).toEqual({ Deck: [0, 0, 10, 50, 20, 12], ...rims });
    expect(flat.subcomponents).toEqual([]);
    must(ops.edit.undo(meta(ops, "undo")));
    const r = run(ops, "component.insert_design", { path, structure: true });
    expect(boxes(ops)).toEqual({ Deck: [0, 0, 10, 50, 20, 12], Rim: rims.Rim, "Rim@2": rims["Rim (2)"] });
    const wheel = ops.getState().components!.find((c) => c.name === "Wheel")!;
    expect(r.subcomponents).toEqual([wheel.id]);
    expect(wheel.parent).toBe(r.component);
    expect(boxes(reopen(ops))).toEqual(boxes(ops));
    // The file manages its parts.
    no(ops, "component.insert_design", { path, parent: wheel.id }, "Disabled");
    const flexible = run(ops, "component.insert_design", { path, flexible: true, name: "Other" });
    expect(flexible.subcomponents).toHaveLength(1);
    expect(flexible.warnings.join()).toContain("stay in its file");
  });

  it("builds what the design links itself, and refuses designs linked too deep", () => {
    const mid = design();
    run(mid, "component.rename", { component: "root", name: "Mid" });
    run(mid, "component.insert_design", { path: given(mid, beam()), translate: [0, 0, 7] });
    const ops = design();
    run(ops, "component.insert_design", { path: given(ops, mid), translate: [1, 0, 0] });
    expect(boxes(ops)).toEqual({ Bar: [1, 0, 7, 41, 10, 12] });
    expect(read(ops, "inspect.measure", { body: "Bar" })).toMatchObject({ bodies: [{ material: "Steel" }] });
  });

  it("says what does not build in the design and leaves surface bodies out", () => {
    const other = beam();
    run(other, "sketch.create", { plane: "XY", name: "S" });
    run(other, "sketch.line", { points: [[0, 0], [5, 0]] });
    run(other, "sketch.finish", {});
    run(other, "surface.extrude", { distance: 5, curves: ["l1"], name: "Sheet" });
    const ops = design();
    const r = run(ops, "component.insert_design", { path: given(ops, other) });
    expect(Object.keys(boxes(ops))).toEqual(["Bar"]);
    expect(r.warnings.join()).toContain("surface body Sheet is left out");
  });

  it("keeps this design's names apart from a copy's with the same step ids", () => {
    // A design saved under another name and linked back holds the very step ids this one has.
    const ops = beam(), path = given(ops, ops);
    const r = run(ops, "component.insert_design", { path, translate: [0, 10, 0] });
    expect(boxes(ops)).toEqual({ Bar: [0, 0, 0, 40, 10, 5], "Bar (2)": [0, 10, 0, 40, 20, 5] });
    run(ops, "solid.combine", { target: "Bar", tools: ["Bar (2)"] });
    expect(boxes(ops)).toEqual({ Bar: [0, 0, 0, 40, 20, 5] });
    const faces = (read(ops, "model.faces", { body: "Bar" }) as unknown as { faces: { face: { role: string } }[] }).faces.map((f) => f.face.role);
    expect(new Set(faces).size).toBe(faces.length);
    expect(r.component).toBeDefined();
  });
});

describe("component.set_link_parameters and component.link_mode", () => {
  it("changes the values a link sets, one or all, as one undo step", () => {
    const ops = design(), path = given(ops, beam());
    const r = run(ops, "component.insert_design", { path, parameters: { length: 20 } });
    const was = ops.getState().head;
    expect(run(ops, "component.set_link_parameters", { component: "Beam", parameters: { length: "25 mm" } })).toMatchObject({ component: r.component, parameters: { length: "25 mm" }, updated: [r.component] });
    expect(boxes(ops)).toEqual({ Bar: [0, 0, 0, 25, 10, 5] });
    must(ops.edit.undo(meta(ops, "undo")));
    expect(ops.getState().head).toBe(was);
    expect(run(ops, "component.set_link_parameters", { component: "Beam", parameters: { lean: 7 }, merge: true }).parameters).toEqual({ length: 20, lean: 7 });
    expect(run(ops, "component.set_link_parameters", { component: "Beam", parameters: { length: null }, merge: true }).parameters).toEqual({ lean: 7 });
    expect(boxes(ops)).toEqual({ Bar: [0, 0, 0, 40, 10, 5] });
    expect(run(ops, "component.set_link_parameters", { component: "Beam", parameters: null }).parameters).toEqual({});
    const entries = ops.entries().length;
    expect(run(ops, "component.set_link_parameters", { component: "Beam", parameters: {} }).updated).toEqual([]);
    expect(ops.entries().length).toBe(entries);
    expect(no(ops, "component.set_link_parameters", { component: "Beam", parameters: { wide: 1 } }).context).toMatchObject({ pointer: "/parameters/wide" });
    no(ops, "component.set_link_parameters", { component: "root", parameters: {} });
  });

  it("keeps the linked design's components or puts every body in one", () => {
    const { ops: other } = cart();
    const ops = design(), path = given(ops, other);
    const r = run(ops, "component.insert_design", { path });
    const flat = boxes(ops);
    const on = run(ops, "component.link_mode", { component: "Cart", structure: true });
    expect(on).toMatchObject({ component: r.component, structure: true, flexible: [], joints: 0 });
    expect(on.subcomponents).toHaveLength(1);
    expect(Object.keys(boxes(ops))).toEqual(["Deck", "Rim", "Rim@2"]);
    expect(run(ops, "component.link_mode", { component: "Cart", flexible: true }).warnings.join()).toContain("stay in its file");
    run(ops, "component.link_mode", { component: "Cart", structure: false });
    expect(boxes(ops)).toEqual(flat);
    no(ops, "component.link_mode", { component: "Cart" });
    no(ops, "component.link_mode", { component: "Cart", structure: false, flexible: true });
  });
});

describe("component.break_link of a linked design", () => {
  const broken = (r: OpResult) => (r as unknown as { break_link: { history: boolean; notices: string[]; parameters: string[]; renamed_parameters: { from: string; to: string }[]; features: string[]; components: number; nested_links: string[] } }).break_link;

  it("copies the history in, with its parameters, and what was built on the component stays on its faces", () => {
    const ops = design();
    run(ops, "parameters.add", { name: "length", expression: "7 mm" });
    const a = run(ops, "component.insert_design", { path: given(ops, beam()), parameters: { length: "length * 10" }, translate: [0, 100, 0] });
    run(ops, "component.activate", { component: a.component });
    run(ops, "solid.hole", { position: [10, 5, 5], direction: [0, 0, -1], diameter: 4, depth: 5, targets: ["Bar"] });
    const plane = run(ops, "construct.plane.offset", { base: { face: faceAt(ops, "Bar", [70, 105, 2.5]) }, offset: 3 }).feature;
    const fillet = run(ops, "solid.fillet", { edges: [{ step: ops.getState().bodies.find((b) => b.name === "Bar")!.step, role: (read(ops, "model.edges", { body: "Bar" }) as unknown as { edges: { edge: { role: string }; mid: number[] }[] }).edges.find((e) => Math.abs(e.mid[0]! - 70) < 1e-6 && Math.abs(e.mid[1]! - 100) < 1e-6)!.edge.role }], radius: 1 }).feature;
    run(ops, "component.activate", { component: "root" });
    const was = boxes(ops), volume = volumeOf(ops, "Bar"), head = ops.getState().head;
    const r = run(ops, "component.break_link", { component: a.component });
    expect(broken(r)).toMatchObject({ history: true, renamed_parameters: [{ from: "length", to: "length_2" }], parameters: ["length_2", "lean"], components: 0, nested_links: [] });
    expect(boxes(ops)).toEqual(was);
    expect(volumeOf(ops, "Bar")).toBeCloseTo(volume, 6);
    expect(ops.getState().steps.filter((s) => s.status !== "ok" && s.status !== "retracted")).toEqual([]);
    expect(ops.foldedSteps().some((s) => s.command.includes("design") && !s.retracted)).toBe(false);
    // The part's own history follows its parameter, and so does what was built on it here.
    run(ops, "parameters.change", { name: "length", expression: "9 mm" });
    expect(boxes(ops)["Bar"]).toEqual([0, 100, 0, 90, 110, 5]);
    expect(ops.planes().find((p) => p.id === plane)!.frame.origin[0]).toBeCloseTo(93, 9);
    expect(ops.getState().steps.find((s) => s.stepId === fillet)!.status).toBe("ok");
    expect(ops.getState().components!.find((c) => c.id === a.component)).toMatchObject({ name: "Beam", metadata: { part_number: "B-1" } });
    expect((read(ops, "inspect.measure", { body: "Bar" }) as unknown as { bodies: { material: string }[] }).bodies[0]!.material).toBe("Steel");
    expect(boxes(reopen(ops))).toEqual(boxes(ops));
    must(ops.edit.undo(meta(ops, "undo")));
    must(ops.edit.undo(meta(ops, "undo")));
    expect(ops.getState().head).toBe(head);
  });

  it("brings the components of the design in, also where the link kept them", () => {
    for (const structure of [false, true]) {
      const ops = design();
      const a = run(ops, "component.insert_design", { path: given(ops, cart().ops), structure, translate: [0, 0, 100] });
      const was = boxes(ops), kept = ops.getState().components!.map((c) => c.id);
      const r = broken(run(ops, "component.break_link", { component: a.component }));
      expect(r).toMatchObject({ history: true, components: structure ? 0 : 1 });
      const spots = (b: Record<string, number[]>) => Object.values(b).map(String).sort();
      expect(spots(boxes(ops))).toEqual(spots(was));
      const now = ops.getState().components!;
      expect(now.map((c) => c.name).sort()).toEqual(["Cart", "Wheel"]);
      if (structure) expect(now.map((c) => c.id)).toEqual(kept);
      expect(boxes(reopen(ops))).toEqual(boxes(ops));
    }
  });

  it("breaks the links inside it too", () => {
    const inner = design();
    run(inner, "component.insert_design", { path: given(inner, beam()), translate: [0, 0, 20] });
    box(inner, "Base", [0, 0, 0], [5, 5, 5]);
    const ops = design();
    const a = run(ops, "component.insert_design", { path: given(ops, inner) });
    const was = Object.values(boxes(ops)).map(String).sort();
    const r = broken(run(ops, "component.break_link", { component: a.component }));
    expect(r).toMatchObject({ history: true, nested_links: ["Beam"], notices: [] });
    expect(Object.values(boxes(ops)).map(String).sort()).toEqual(was);
    expect(ops.foldedSteps().filter((s) => !s.retracted).map((s) => s.command).filter((c) => c === "solid.box")).toHaveLength(2);
  });

  it("keeps the bodies without history, and says why, where a step here can not go on with the copied ones", () => {
    const ops = design();
    const a = run(ops, "component.insert_design", { path: given(ops, cart().ops), link: { file: "/parts/cart.nuocad" } });
    run(ops, "component.activate", { component: a.component });
    run(ops, "solid.hole", { position: [0, 0, 4], direction: [0, 0, -1], diameter: 2, depth: 4, targets: ["Rim"] });
    const was = boxes(ops);
    const r = broken(run(ops, "component.break_link", { component: a.component }));
    expect(r.history).toBe(false);
    expect(r.notices[0]).toContain("keeps its bodies without their history");
    expect(boxes(ops)).toEqual(was);
    expect((read(ops, "component.links") as unknown as { links: unknown[] }).links).toEqual([]);
  });
});

/** A design with a component "Arm": a box sized by a parameter, holed from a sketch, blue and of aluminium; something in
 *  the design is built on it. */
function workshop() {
  const ops = design();
  run(ops, "parameters.add", { name: "reach", expression: "30 mm" });
  run(ops, "parameters.add", { name: "span", expression: "reach + 5 mm" });
  run(ops, "parameters.add", { name: "unused", expression: "1 mm" });
  const arm = run(ops, "component.create", { name: "Arm", activate: true, transform: [1, 0, 0, 0, 0, 1, 0, 40, 0, 0, 1, 0] }).component!;
  box(ops, "Lever", [0, 0, 0], ["span", 10, 4]);
  run(ops, "solid.hole", { position: [5, 5, 4], direction: [0, 0, -1], diameter: 3, depth: 4, targets: ["Lever"] });
  run(ops, "appearance.assign", { bodies: ["Lever"], color: "#0000ff" });
  run(ops, "material.create", { name: "Foam", density_g_cm3: 0.1 });
  run(ops, "material.assign", { bodies: ["Lever"], material: "Foam" });
  run(ops, "component.metadata.set", { component: arm, part_number: "A-7" });
  run(ops, "component.activate", { component: "root" });
  const second = run(ops, "occurrence.copy", { component: arm, translate: [0, 50, 0] }).occurrence!;
  // Drawn on the end of the further placement.
  const sk = run(ops, "sketch.create", { plane: { face: faceAt(ops, "Lever", [35, 45, 2]), path: [second] }, name: "End" }).feature;
  run(ops, "sketch.circle.center", { center: [0, 0], radius: 1 });
  run(ops, "sketch.finish", {});
  run(ops, "solid.extrude", { sketch: sk, distance: 6, operation: "new", name: "Pin" });
  return { ops, arm, second };
}
/** The design of a file's bytes, opened on its own. */
function opened(bytes: Uint8Array): DesignOps {
  const r = readDesignFile(bytes);
  if (!r.ok) throw new Error(r.what);
  const log = parseLog(r.project.log, loadableCommands(), loadedParamsError);
  if (!log.ok) throw new Error(log.error.what);
  const assets = new AssetStore();
  assets.load(Object.entries(assetsOf(r.project)));
  return DesignOps.fromEntries(kernel, solver, log.log.entries.map((e) => e.entry), { assets });
}
const massOf = (ops: DesignOps, body: string) => (read(ops, "inspect.measure", { body }) as unknown as { bodies: { material: string; mass_g: number }[] }).bodies[0]!;

describe("component.extract", () => {
  it("writes the component's history as a design of its own and links the component to it", () => {
    const { ops, arm } = workshop();
    run(ops, "document.units", { units: "in" });
    const was = boxes(ops), mass = massOf(ops, "Lever"), head = ops.getState().head;
    const r = run(ops, "component.extract", { component: arm, path: "/parts/arm.nuocad", link: { file: "/parts/arm.nuocad" } }) as unknown as { file: string; path: string; component: string; bodies: string[]; copies: unknown[]; feature: string };
    expect(r).toMatchObject({ path: "/parts/arm.nuocad", component: arm, bodies: ["Lever"], copies: [] });
    expect(boxes(ops)).toEqual(was);
    expect(massOf(ops, "Lever")).toEqual(mass);
    expect(ops.getState().steps.filter((s) => s.status !== "ok" && s.status !== "retracted")).toEqual([]);
    expect(was["Pin"]!.filter((_, i) => i % 3 === 0)).toEqual([35, 41]);
    expect(ops.getState().components!.find((c) => c.id === arm)).toMatchObject({ name: "Arm", metadata: { part_number: "A-7" } });
    expect(boxes(reopen(ops))).toEqual(was);
    // The file: its own steps, the parameters they read, its looks and properties.
    const part = opened(ops.assets.get(r.file)!);
    expect(boxes(part)).toEqual({ Lever: [0, 0, 0, 35, 10, 4] });
    expect(read(part, "document.inspect")).toMatchObject({ units: "in" });
    expect((read(part, "parameters.list") as unknown as { parameters: { name: string }[] }).parameters.map((x) => x.name)).toEqual(["reach", "span"]);
    expect(massOf(part, "Lever")).toEqual(mass);
    expect(JSON.stringify(read(part, "appearance.list"))).toContain("0000ff");
    expect(part.getState()).toMatchObject({ metadata: { part_number: "A-7" } });
    // The link is one like any other: other values for its parameters, and broken again.
    run(ops, "component.set_link_parameters", { component: arm, parameters: { reach: 50 } });
    expect(boxes(ops)["Lever"]).toEqual([0, 40, 0, 55, 50, 4]);
    expect(boxes(ops)["Pin"]!.filter((_, i) => i % 3 === 0)).toEqual([55, 61]);
    const back = run(ops, "component.break_link", { component: arm }) as unknown as { break_link: { history: boolean; renamed_parameters: unknown[] } };
    expect(back.break_link).toMatchObject({ history: true, renamed_parameters: [{ from: "reach", to: "reach_2" }, { from: "span", to: "span_2" }] });
    expect(boxes(ops)["Lever"]).toEqual([0, 40, 0, 55, 50, 4]);
    for (let k = 0; k < 3; k++) must(ops.edit.undo(meta(ops, "undo")));
    expect(ops.getState().head).toBe(head);
  });

  it("takes the components inside it along, each keeping its placements", () => {
    const ops = design();
    const rig = run(ops, "component.create", { name: "Rig", activate: true }).component!;
    box(ops, "Frame", [0, 0, 0], [30, 30, 2]);
    const bolt = run(ops, "component.create", { name: "Bolt", parent: rig, activate: true }).component!;
    run(ops, "solid.cylinder", { base: [5, 5, 2], diameter: 4, height: 6, name: "Shank" });
    run(ops, "component.activate", { component: "root" });
    run(ops, "occurrence.copy", { component: bolt, parent: rig, translate: [20, 0, 0] });
    const was = boxes(ops);
    const r = run(ops, "component.extract", { component: rig, path: "rig.nuocad" }) as unknown as { file: string };
    expect(boxes(ops)).toEqual(was);
    expect(ops.getState().components!.map((c) => c.name).sort()).toEqual(["Bolt", "Rig"]);
    expect(boxes(opened(ops.assets.get(r.file)!))).toEqual(was);
    expect(boxes(reopen(ops))).toEqual(was);
  });

  it("refuses a component that uses or is changed by something outside, naming both", () => {
    const { ops, arm } = workshop();
    run(ops, "component.activate", { component: arm });
    run(ops, "construct.plane.offset", { base: "XY", offset: 9 });
    run(ops, "component.activate", { component: "root" });
    expect(no(ops, "component.extract", { component: "root", path: "x" }).what).toContain("the design itself");
    const other = design();
    const sk = run(other, "sketch.create", { plane: "XY", name: "Outline" }).feature;
    run(other, "sketch.rectangle.two_point", { p0: [0, 0], p1: [10, 10] });
    run(other, "sketch.finish", {});
    const c = run(other, "component.create", { name: "Plate", activate: true }).component!;
    run(other, "solid.extrude", { sketch: sk, distance: 3, name: "Slab" });
    run(other, "component.activate", { component: "root" });
    expect(no(other, "component.extract", { component: c, path: "x" }).what).toMatch(/uses Outline, which stays outside Plate/);
  });
});

describe("component.copies and component.replace_with_link", () => {
  /** An Arm linked to its file, and two parts like it drawn here in another way, one with a boss of another size. */
  function shop() {
    const ops = design();
    const arm = run(ops, "component.insert_design", { path: given(ops, beam()), name: "Linked" }).component!;
    const twin = run(ops, "component.create", { name: "Twin", activate: true, transform: [1, 0, 0, 0, 0, 1, 0, 50, 0, 0, 1, 0] }).component!;
    box(ops, "Stick", [0, 0, 0], [40, 10, 5]);
    run(ops, "appearance.assign", { bodies: ["Stick"], color: "#00ff00" });
    const plane = run(ops, "construct.plane.offset", { base: { face: faceAt(ops, "Stick", [40, 55, 2.5]) }, offset: 2 }).feature;
    run(ops, "component.activate", { component: "root" });
    const again = run(ops, "occurrence.copy", { component: twin, translate: [0, 50, 0] }).occurrence!;
    const other = run(ops, "component.create", { name: "Other", activate: true }).component!;
    box(ops, "Long", [0, 0, 100], [41, 10, 5]);
    run(ops, "component.activate", { component: "root" });
    return { ops, arm, twin, again, other, plane };
  }

  it("finds the components that build the same bodies, and puts the linked one in their place", () => {
    const { ops, arm, twin, other } = shop();
    expect((read(ops, "component.copies", { component: arm }) as unknown as { copies: unknown[] }).copies).toEqual([{ component: twin, name: "Twin" }]);
    expect(no(ops, "component.replace_with_link", { component: other, with: arm }).what).toContain("is not the same as Linked");
    expect(no(ops, "component.replace_with_link", { component: arm, with: arm }).what).toContain("is linked to a file already");
    // The plane is a step of the replaced component, which goes with its history.
    const spots = Object.values(boxes(ops)).map(String).sort();
    const r = run(ops, "component.replace_with_link", { component: "Twin", with: "Linked" });
    expect(r).toMatchObject({ component: arm, name: "Linked", replaced: ["Twin"] });
    // The drawn part had no material given; the linked one is of steel.
    expect((r as unknown as { notices: unknown[] }).notices).toEqual(expect.arrayContaining([expect.objectContaining({ code: "material_changed", entities: ["Bar"], what: expect.stringContaining("Steel") })]));
    expect(Object.values(boxes(ops)).map(String).sort()).toEqual(spots);
    expect(ops.getState().components!.map((c) => c.name).sort()).toEqual(["Linked", "Other"]);
    expect(ops.getState().occurrences!.filter((o) => o.component === arm)).toHaveLength(3);
    expect(JSON.stringify(read(ops, "appearance.list"))).not.toContain("00ff00");
    expect(boxes(reopen(ops))).toEqual(boxes(ops));
  });

  it("keeps what another component built on the replaced bodies, also where the link came later", () => {
    const ops = design();
    const twin = run(ops, "component.create", { name: "Twin", activate: true }).component!;
    box(ops, "Stick", [0, 0, 0], [40, 10, 5]);
    run(ops, "component.activate", { component: "root" });
    const sk = run(ops, "sketch.create", { plane: { face: faceAt(ops, "Stick", [20, 5, 5]), path: [twin] }, name: "On it" }).feature;
    run(ops, "sketch.circle.center", { center: [5, 5], radius: 2 });
    run(ops, "sketch.finish", {});
    run(ops, "solid.extrude", { sketch: sk, distance: 3, operation: "new", name: "Peg" });
    const was = boxes(ops);
    const r = run(ops, "component.replace_with_link", { component: twin, path: given(ops, beam()) });
    const now = boxes(ops);
    expect(now["Peg"]).toEqual(was["Peg"]);
    expect(now["Bar"]).toEqual(was["Stick"]);
    expect(ops.getState().steps.filter((s) => s.status !== "ok" && s.status !== "retracted")).toEqual([]);
    expect(ops.getState().occurrences!.map((o) => o.component)).toEqual([r.component]);
    expect(boxes(reopen(ops))).toEqual(now);
  });
});

describe("file.package", () => {
  const shop = () => {
    const ops = design();
    run(ops, "component.insert_design", { path: given(ops, beam()), parameters: { length: 60 }, translate: [0, 20, 0], link: { file: "/home/me/secret/beam.nuocad" } });
    run(ops, "component.insert_design", { path: given(ops, cart().ops), structure: true, translate: [0, 0, 50], link: { file: "/home/me/secret/cart.nuocad" } });
    box(ops, "Base", [0, 0, 0], [10, 10, 1]);
    return ops;
  };

  it("holds every linked design with its history, no links and no paths, and leaves the design as it is", () => {
    const ops = shop(), before = JSON.stringify(ops.entries());
    const r = read(ops, "file.package") as unknown as { nuocad: string; bytes: number; brought_in: { name: string }[]; not_included: unknown[] };
    expect(JSON.stringify(ops.entries())).toBe(before);
    expect(r.brought_in.map((b) => b.name)).toEqual(["Beam", "Cart"]);
    expect(r.not_included).toEqual([]);
    const bytes = fromBase64(r.nuocad);
    expect(bytes.length).toBe(r.bytes);
    const got = opened(bytes), project = readDesignFile(bytes);
    expect(boxes(got)).toEqual(boxes(ops));
    expect(got.getState().components!.map((c) => c.metadata?.part_number)).toContain("B-1");
    expect(project.ok && project.project.log).not.toContain("secret");
    expect(project.ok && [...project.project.files.keys()]).toEqual([]);
    run(got, "parameters.change", { name: "length", expression: "70 mm" });
    expect(boxes(got)["Bar"]).toEqual([0, 20, 0, 70, 30, 5]);
  });

  it("holds the finished bodies alone with keep_history: false, meshes where asked", () => {
    const ops = shop();
    const r = read(ops, "file.package", { keep_history: false, as_mesh: ["Base"] }) as unknown as { nuocad: string; breps: number; meshes: number; left_out: string[] };
    expect(r).toMatchObject({ breps: 3, meshes: 1 });
    const got = opened(fromBase64(r.nuocad));
    expect(boxes(got)).toEqual(boxes(ops));
    expect(got.foldedSteps().map((s) => s.command)).not.toContain("solid.box");
    expect(massOf(got, "Bar")).toMatchObject({ material: "Steel" });
    expect(massOf(got, "Bar").mass_g).toBeCloseTo(massOf(ops, "Bar").mass_g, 6);
    expect(JSON.stringify(read(got, "appearance.list"))).toContain("ff0000");
    expect(refused(ops.read("file.package", { as_mesh: ["Base"] }), "BadParams").context).toMatchObject({ pointer: "/as_mesh" });
  });
});

describe("component.apply_link_update of a linked design", () => {
  type Said = { link_update: { report: Record<string, unknown>[]; failed: { error: string }[]; warnings?: string[] } };
  const update = (ops: DesignOps, step: string, file: DesignOps | Uint8Array, link?: object): Said => run(ops, "component.apply_link_update", { updates: [{ step, path: given(ops, file), ...(link ? { link } : {}) }] }) as unknown as Said;

  it("brings a changed design in: what was built on its bodies stays on their faces, in one undo step", () => {
    const part = beam(), ops = design();
    const a = run(ops, "component.insert_design", { path: given(ops, part), translate: [0, 0, 10], parameters: { lean: 8 }, link: { file: "/parts/beam.nuocad" } });
    run(ops, "component.activate", { component: a.component });
    const held = run(ops, "construct.plane.offset", { base: { face: faceAt(ops, "Bar", [40, 5, 12.5]) }, offset: 3 }).feature;
    run(ops, "solid.hole", { position: [5, 5, 5], direction: [0, 0, -1], diameter: 3, depth: 5, targets: ["Bar"] });
    run(ops, "component.activate", { component: "root" });
    const [link] = (read(ops, "component.links") as unknown as { links: Record<string, unknown>[] }).links;
    expect(link).toMatchObject({ component: a.component, name: "Beam", step: a.feature, file: "/parts/beam.nuocad", importer: { format: "nuocad" }, parameters: { lean: 8 }, structure: false });
    const head = ops.getState().head;

    run(part, "parameters.change", { name: "length", expression: "55 mm" });
    box(part, "Foot", [0, 0, -2], [10, 10, 2]);
    run(part, "document.metadata.set", { values: { part_number: "B-2" } });
    expect(designContent(fileOf(part))).not.toBe(link!["content"]);
    const r = update(ops, a.feature, part).link_update;
    expect(r.failed).toEqual([]);
    expect(r.report).toMatchObject([{ component: a.component, file: "/parts/beam.nuocad", bodies: { kept: ["Bar"], new: ["Foot"], gone: [] }, faces: { kept: 6, moved: 0, new: 0, gone: 0 }, properties: [{ property: "part_number", from: "B-1", to: "B-2", hidden: false }], conflicts: [] }]);
    expect(boxes(ops)).toEqual({ Bar: [0, 0, 10, 55, 10, 15], Foot: [0, 0, 8, 10, 10, 10] });
    expect(ops.planes().find((p) => p.id === held)!.frame.origin[0]).toBeCloseTo(58, 9);
    expect(ops.getState().steps.filter((s) => s.status !== "ok" && s.status !== "retracted")).toEqual([]);
    expect(boxes(reopen(ops))).toEqual(boxes(ops));
    must(ops.edit.undo(meta(ops, "undo")));
    expect(ops.getState().head).toBe(head);
    expect(Object.keys(boxes(ops))).toEqual(["Bar"]);
  });

  it("says what went with the change, and leaves a link whose file cannot be used as it is", () => {
    const { ops: part, wheel } = cart(), ops = design();
    const a = run(ops, "component.insert_design", { path: given(ops, part), structure: true });
    run(ops, "component.activate", { component: a.component });
    const held = run(ops, "construct.plane.offset", { base: { face: faceAt(ops, "Deck", [50, 10, 11]) }, offset: 1 }).feature;
    run(ops, "component.activate", { component: "root" });
    const was = boxes(ops);
    const empty = update.bind(null, ops, a.feature, design());
    expect(empty).toThrow("no solid body");
    expect(boxes(ops)).toEqual(was);

    run(part, "solid.box", { corner: [30, -5, 5], length: 30, width: 40, height: 10, operation: "cut", targets: ["Deck"] });
    run(part, "component.delete", { component: wheel });
    const r = update(ops, a.feature, part).link_update;
    expect(r.report).toMatchObject([{ parts: { kept: [], new: [], gone: ["Wheel"] }, bodies: { kept: ["Deck"], new: [], gone: ["Rim"] } }]);
    expect((r.report[0]!["placements"] as { gone: string[] }).gone).toHaveLength(1);
    expect(Object.keys(boxes(ops))).toEqual(["Deck"]);
    // The cut took the end face away: what stands on it must be picked again.
    expect(ops.getState().steps.find((s) => s.stepId === held)!.status).not.toBe("ok");
    expect([...(r.report[0]!["conflicts"] as string[]), ...(r.warnings ?? [])].join()).toMatch(new RegExp(`${held}|no longer builds`));
  });

  it("asks for a face again that the linked design numbers by a STEP file which another one replaced", () => {
    const stepOf = (size: number[]) => {
      const s = design();
      box(s, "Block", [0, 0, 0], size);
      return new TextEncoder().encode((read(s, "file.export_step") as unknown as { data: string }).data);
    };
    const part = design();
    const inner = run(part, "file.insert_step", { path: must(part.addAsset(stepOf([20, 10, 5]))).asset, link: { file: "/parts/block.step" } });
    const name = part.getState().bodies[0]!.name;
    const ops = design(), a = run(ops, "component.insert_design", { path: given(ops, part) });
    run(ops, "component.activate", { component: a.component });
    const held = run(ops, "construct.plane.offset", { base: { face: faceAt(ops, name, [20, 5, 2.5]) }, offset: 1 }).feature;
    run(ops, "component.activate", { component: "root" });
    const sources = logOf(ops);
    expect(sources).toMatch(/"imports":\{"[^/"]+\/[^/"]+":"[0-9a-f]{64}#1"\}/u);
    // Another file with the same parameters: what the face is called says nothing of which one it is.
    run(part, "component.apply_link_update", { updates: [{ step: inner.feature, path: must(part.addAsset(stepOf([30, 12, 6]))).asset }] });
    const r = update(ops, a.feature, part).link_update;
    expect(r.report[0]!["conflicts"]).toEqual([held]);
    const back = reopen(ops);
    expect(back.getState().steps.find((s) => s.stepId === held)!.status).toBe("conflict");
  });
});
