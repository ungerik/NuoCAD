// What a suppressed feature is to the rest of the design (timeline.suppress): it is still in it. Whatever goes through the
// design to change, copy, list or protect something counts it, so that it comes back as it was, or is named where it can
// not. Sizes are worked out by hand from the boxes.

import { describe, expect, it } from "vitest";
import { AssetStore } from "../src/ops/assets.js";
import { DesignOps, loadableCommands, loadedParamsError, type OpResult } from "../src/ops/cadops.js";
import { parseLog, serializeLog } from "../src/log/file.js";
import { assetsOf, newProject, readDesignFile, writeProject } from "../src/project/container.js";
import { fromBase64 } from "../src/util/base64.js";
import { kernel, meta, must, refused, solver } from "./support.js";

type P = Record<string, unknown>;
type Reply = OpResult & Record<string, any>;
const run = (ops: DesignOps, id: string, params: P): Reply => must(ops.execute(id, params, meta(ops, id))) as Reply;
const no = (ops: DesignOps, id: string, params: P): string => {
  const before = JSON.stringify(ops.entries()), e = refused(ops.execute(id, params, meta(ops, id)), "BadParams");
  expect(JSON.stringify(ops.entries())).toBe(before);
  return e.what + JSON.stringify(e.context);
};
const read = (ops: DesignOps, id: string, params: P = {}) => must(ops.read(id, params)) as any;
const design = () => new DesignOps(kernel, solver);
const box = (ops: DesignOps, name: string, corner: number[], size: (number | string)[]) => run(ops, "solid.box", { corner, length: size[0], width: size[1], height: size[2], name }).feature!;
const hole = (ops: DesignOps, at: number[], diameter: number, body: string) => run(ops, "solid.hole", { position: at, direction: [0, 0, -1], diameter, targets: [body] }).feature!;
const off = (ops: DesignOps, feature: string) => run(ops, "timeline.suppress", { feature, suppressed: true });
const on = (ops: DesignOps, feature: string) => run(ops, "timeline.suppress", { feature, suppressed: false });
const volume = (ops: DesignOps, name: string) => ops.getState().bodies.find((b) => b.name === name)?.measures.volume_mm3;
const volumes = (ops: DesignOps) => ops.getState().bodies.map((b) => Math.round(b.measures.volume_mm3! * 1e3) / 1e3);
const BORE = (diameter: number, depth: number) => (Math.PI * diameter ** 2 * depth) / 4;

const logOf = (ops: DesignOps) => serializeLog(ops.entries(), "2027-01-01T00:00:00.000Z");
const fileOf = (ops: DesignOps) => writeProject({ ...newProject(logOf(ops)), files: ops.assets.pick(ops.assetNames()) });
function opened(bytes: Uint8Array): DesignOps {
  const r = readDesignFile(bytes);
  if (!r.ok) throw new Error(r.what);
  const parsed = parseLog(r.project.log, loadableCommands(), loadedParamsError);
  if (!parsed.ok) throw new Error(parsed.error.what);
  const assets = new AssetStore();
  expect(assets.load(Object.entries(assetsOf(r.project)))).toEqual([]);
  return DesignOps.fromEntries(kernel, solver, parsed.log.entries.map((x) => x.entry), { assets });
}
/** A design with a bar of the parameter `length` (40 mm) by 10 by 5 linked in, its length `value`. */
function linked(ops: DesignOps, value: string): { link: string; component: string } {
  const bar = design();
  run(bar, "parameters.add", { name: "length", expression: "40 mm" });
  box(bar, "Bar", [0, 0, 0], ["length", 10, 5]);
  const path = must(ops.addAsset(fileOf(bar))).asset;
  const r = run(ops, "component.insert_design", { path, name: "Beam", parameters: { length: value }, link: { file: "/x/bar.nuocad" } });
  return { link: r.feature!, component: r.component as string };
}

describe("a suppressed feature and the parameters it reads", () => {
  it("keeps reading a parameter that is renamed, and the parameter cannot be deleted", () => {
    const ops = design();
    run(ops, "parameters.add", { name: "span", expression: "40 mm" });
    const a = box(ops, "A", [0, 0, 0], ["span", 10, 5]);
    off(ops, a);
    expect(no(ops, "parameters.delete", { name: "span" })).toContain("span");
    expect(run(ops, "parameters.rename", { name: "span", new_name: "reach" })).toMatchObject({ references_updated: 1 });
    // Another parameter of the old name is not what it reads.
    run(ops, "parameters.add", { name: "span", expression: "5 mm" });
    on(ops, a);
    expect(volume(ops, "A")).toBeCloseTo(2000, 6);
  });

  it("does so in a suppressed sketch too", () => {
    const ops = design();
    run(ops, "parameters.add", { name: "span", expression: "40 mm" });
    const sketch = run(ops, "sketch.create", { plane: "XY" }).feature!;
    const line = run(ops, "sketch.line", { points: [[0, 0], [40, 0]] }).created!.curves[0]!;
    run(ops, "sketch.dimension", { entities: [line], value: "span" });
    run(ops, "sketch.finish", {});
    off(ops, sketch);
    expect(no(ops, "parameters.delete", { name: "span" })).toContain("span");
    run(ops, "parameters.rename", { name: "span", new_name: "reach" });
    expect(on(ops, sketch).failing).toEqual([]);
    run(ops, "parameters.change", { name: "reach", expression: "44 mm" });
    expect(ops.getState().steps.every((s) => s.status === "ok")).toBe(true);
  });

  it("gives a suppressed link the values of now", () => {
    const ops = design();
    run(ops, "parameters.add", { name: "span", expression: "30 mm" });
    const { link } = linked(ops, "span * 2");
    expect(volumes(ops)).toEqual([3000]);
    off(ops, link);
    const r = run(ops, "parameters.change", { name: "span", expression: "35 mm" });
    expect(r.regenerated).toEqual([link]);
    expect(volumes(ops)).toEqual([]);
    on(ops, link);
    expect(volumes(ops)).toEqual([3500]);
    must(ops.undo(meta(ops, "back")));
    must(ops.undo(meta(ops, "back")));
    on(ops, link);
    expect(volumes(ops)).toEqual([3000]);
  });
});

describe("a suppressed feature and its place in the design", () => {
  it("keeps its body's name", () => {
    const ops = design(), a = box(ops, "A", [0, 0, 0], [10, 10, 10]);
    off(ops, a);
    const other = run(ops, "solid.box", { corner: [50, 0, 0], length: 20, width: 10, height: 10 });
    expect(other.created_bodies).not.toContain("A");
    expect(ops.execute("solid.box", { corner: [90, 0, 0], length: 5, width: 5, height: 5, name: "A" }, meta(ops, "A again")).ok ? ops.getState().bodies.map((b) => b.name) : []).not.toContain("A");
    expect(on(ops, a).failing).toEqual([]);
    expect(volume(ops, "A")).toBeCloseTo(1000, 6);
  });

  it("is not moved before what it uses", () => {
    const ops = design(), a = box(ops, "A", [0, 0, 0], [10, 10, 10]), h = hole(ops, [5, 5, 10], 4, "A");
    off(ops, h);
    expect(no(ops, "timeline.reorder_many", { features: [h], before: a })).toContain("Hole1");
    run(ops, "timeline.reorder_many", { features: [h], before: a, allow_errors: true });
  });

  it("is named by Paste New, which leaves it out", () => {
    const ops = design();
    run(ops, "component.create", { name: "Part" });
    box(ops, "A", [0, 0, 0], [10, 10, 10]);
    const h = hole(ops, [5, 5, 10], 4, "A");
    off(ops, h);
    run(ops, "component.activate", { component: "root" });
    expect(run(ops, "component.paste_new", { component: "Part" }).notices).toContainEqual({ code: "left_out", what: expect.stringContaining("Hole1"), entities: [h] });
  });
});

describe("a suppressed feature in a component that leaves the design", () => {
  const part = () => {
    const ops = design(), c = run(ops, "component.create", { name: "Part" }).component as string;
    box(ops, "A", [0, 0, 0], [10, 10, 10]);
    const h = hole(ops, [5, 5, 10], 4, "A");
    off(ops, h);
    run(ops, "component.activate", { component: "root" });
    return { ops, c, h };
  };

  it("refuses the extraction, naming it, until it is back", () => {
    const { ops, h } = part();
    expect(no(ops, "component.extract", { component: "Part", path: "part.nuocad" })).toMatch(/Hole1 is suppressed/);
    on(ops, h);
    run(ops, "component.extract", { component: "Part", path: "part.nuocad" });
    expect(volumes(ops)).toEqual([Math.round((1000 - BORE(4, 10)) * 1e3) / 1e3]);
  });

  it("refuses it also where the suppressed feature outside uses the component", () => {
    const ops = design();
    run(ops, "component.create", { name: "Part" });
    box(ops, "A", [0, 0, 0], [10, 10, 10]);
    run(ops, "component.activate", { component: "root" });
    const h = hole(ops, [5, 5, 10], 4, "A");
    off(ops, h);
    expect(no(ops, "component.extract", { component: "Part", path: "part.nuocad" })).toMatch(/Hole1/);
  });
});

describe("a suppressed feature in a component that is deleted", () => {
  it("goes with it, a link too, and nothing counts it any more", () => {
    const ops = design(), c = run(ops, "component.create", { name: "Part", activate: true }).component as string;
    run(ops, "parameters.add", { name: "span", expression: "40 mm" });
    off(ops, box(ops, "A", [0, 0, 0], ["span", 10, 5]));
    const { link } = linked(ops, "span * 2");
    off(ops, link);
    run(ops, "component.activate", { component: "root" });
    box(ops, "B", [0, 0, 0], [10, 10, 10]);
    run(ops, "component.delete", { component: c });
    expect(read(ops, "component.links").links).toEqual([]);
    expect(run(ops, "parameters.change", { name: "span", expression: "50 mm" }).regenerated ?? []).toEqual([]);
    run(ops, "parameters.delete", { name: "span" });
    const p = opened(fromBase64(read(ops, "file.package").nuocad)!);
    // Nothing of them is in the package: no step, and no file.
    expect(p.foldedSteps().filter((s) => !s.retracted).map((s) => s.command)).toEqual(["parameters.add", "solid.box", "parameters.change", "parameters.delete"]);
    expect(p.getState().steps.filter((s) => s.status !== "ok")).toEqual([]);
    expect(p.assetNames()).toEqual([]);
    expect(volumes(p)).toEqual([1000]);
  });

  it("takes what was added to a suppressed link's component along", () => {
    const ops = design(), c = run(ops, "component.create", { name: "Part", activate: true }).component as string;
    run(ops, "parameters.add", { name: "span", expression: "40 mm" });
    const { link, component } = linked(ops, "50 mm");
    run(ops, "component.activate", { component });
    off(ops, box(ops, "Own", [0, 0, 0], ["span", 10, 5]));
    run(ops, "component.activate", { component: "root" });
    off(ops, link);
    run(ops, "component.delete", { component: c });
    run(ops, "parameters.delete", { name: "span" });
  });

  it("stays where it was moved to another component before, and comes back there", () => {
    const ops = design(), c = run(ops, "component.create", { name: "Part", activate: true }).component as string;
    const a = box(ops, "A", [0, 0, 0], [10, 10, 10]);
    box(ops, "B", [20, 0, 0], [5, 5, 5]);
    run(ops, "component.activate", { component: "root" });
    run(ops, "component.move_features", { features: [a], component: "root" });
    off(ops, a);
    expect(ops.getState().steps.filter((s) => s.status === "failed")).toEqual([]);
    run(ops, "component.delete", { component: c });
    expect(volumes(ops)).toEqual([]);
    expect(on(ops, a).failing).toEqual([]);
    expect(volumes(ops)).toEqual([1000]);
  });

  /** The design, and a package of it: each comes back with `feature` to bodies of these volumes. */
  const comesBack = (ops: DesignOps, feature: string, now: number[], then: number[]) => {
    expect(volumes(ops)).toEqual(now);
    const packed = read(ops, "file.package"), p = opened(fromBase64(packed.nuocad)!);
    expect(packed.notices).toEqual([expect.stringContaining("the features of deleted components are in the package too")]);
    // A body's move waits for the body, as it does in the design.
    const waiting = (d: DesignOps) => d.getState().steps.filter((s) => s.status === "failed").map((s) => s.command);
    expect(waiting(p)).toEqual(waiting(ops));
    expect(volumes(p)).toEqual(now);
    for (const d of [ops, p]) {
      expect(on(d, feature).failing).toEqual([]);
      expect(volumes(d).sort((x, y) => x - y)).toEqual(then);
    }
    expect(boxes(p)).toEqual(boxes(ops));
  };
  const boxes = (ops: DesignOps) => ops.getState().bodies.map((b) => b.measures.bbox);
  const part = (ops: DesignOps) => run(ops, "component.create", { name: "Part", activate: true }).component as string;
  const leave = (ops: DesignOps) => run(ops, "component.activate", { component: "root" });

  it("comes back in a package too where it was moved to another component before", () => {
    const ops = design(), c = part(ops), a = box(ops, "A", [0, 0, 0], [10, 10, 10]);
    leave(ops);
    run(ops, "component.move_features", { features: [a], component: "root" });
    off(ops, a);
    run(ops, "component.delete", { component: c });
    comesBack(ops, a, [], [1000]);
  });

  it("keeps what a suppressed feature outside uses, with its parameters", () => {
    const ops = design(), c = part(ops);
    run(ops, "parameters.add", { name: "span", expression: "10 mm" });
    box(ops, "A", [0, 0, 0], ["span", 10, 10]);
    leave(ops);
    const h = hole(ops, [5, 5, 10], 4, "A");
    off(ops, h);
    run(ops, "component.delete", { component: c });
    expect(no(ops, "parameters.delete", { name: "span" })).toContain("span");
    on(ops, h);
    const built = volumes(ops);
    // As with the hole built when the component was deleted.
    const same = design(), d = part(same);
    box(same, "A", [0, 0, 0], [10, 10, 10]);
    leave(same);
    hole(same, [5, 5, 10], 4, "A");
    run(same, "component.delete", { component: d });
    expect(built).toEqual(volumes(same));
  });

  it("stays where one of its bodies was moved out and another one back", () => {
    const ops = design(), c = part(ops);
    box(ops, "A", [0, 0, 0], [10, 10, 10]);
    const pattern = run(ops, "solid.pattern.rectangular", { bodies: ["A"], dir1: [1, 0, 0], count1: 3, spacing1: 20 }).feature!;
    leave(ops);
    run(ops, "component.move_bodies", { bodies: ["A (2)", "A (3)"], component: "root" });
    run(ops, "component.move_bodies", { bodies: ["A (3)"], component: c });
    off(ops, pattern);
    run(ops, "component.delete", { component: c });
    comesBack(ops, pattern, [], [1000]);
  });

  it("is packaged as it is where nothing is suppressed and a component something was moved out of is gone", () => {
    const ops = design(), c = part(ops), a = box(ops, "A", [0, 0, 0], [10, 10, 10]), k = run(ops, "component.create", { name: "K", parent: c, activate: true }).component as string;
    box(ops, "B", [20, 0, 0], [5, 5, 5]);
    leave(ops);
    run(ops, "component.move_features", { features: [a], component: "root" });
    run(ops, "occurrence.copy", { component: k, parent: "root", translate: [0, 50, 0] });
    run(ops, "component.delete", { component: c });
    expect(volumes(ops).sort((x, y) => x - y)).toEqual([125, 1000]);
    const p = opened(fromBase64(read(ops, "file.package").nuocad)!);
    expect(volumes(p)).toEqual(volumes(ops));
    expect(p.getState().steps.filter((s) => s.status === "failed")).toEqual([]);
    // And linked into another design, whose history then comes in.
    const host = design(), r = run(host, "component.insert_design", { path: must(host.addAsset(fileOf(ops))).asset });
    const was = volumes(host).sort((x, y) => x - y);
    expect(run(host, "component.break_link", { component: r.component }).break_link).toMatchObject({ history: true, notices: [] });
    expect(volumes(host).sort((x, y) => x - y)).toEqual(was);
  });

  it("stays with a linked component that is placed outside too", () => {
    const ops = design(), c = part(ops), { link, component } = linked(ops, "50 mm");
    leave(ops);
    run(ops, "occurrence.copy", { component, parent: "root", translate: [0, 90, 0] });
    off(ops, link);
    run(ops, "component.delete", { component: c });
    expect(read(ops, "component.links").links).toMatchObject([{ step: link, suppressed: true }]);
    expect(on(ops, link).failing).toEqual([]);
    expect(volumes(ops)).toEqual([2500]);
    // It is linked as before, and can be suppressed and broken.
    expect(read(ops, "component.links").links).toMatchObject([{ step: link, component }]);
    off(ops, link);
    on(ops, link);
    expect(run(ops, "component.break_link", { component }).break_link).toMatchObject({ history: true, notices: [] });
    expect(volumes(ops)).toEqual([2500]);
  });

  /** A design, linked into another one whose link is then broken, with the features named `names` built again. */
  const broken = (ops: DesignOps, commands: string[]) => {
    const host = design(), r = run(host, "component.insert_design", { path: must(host.addAsset(fileOf(ops))).asset });
    expect(run(host, "component.break_link", { component: r.component }).break_link).toMatchObject({ history: true, notices: [] });
    for (const c of commands) expect(on(host, host.foldedSteps().find((s) => s.command === c && s.suppressed)!.stepId).failing).toEqual([]);
    return host;
  };

  it("has what was cut into it in the deleted component when it comes back, in a copy too", () => {
    const ops = design(), a = box(ops, "A", [0, 0, 0], [10, 10, 10]), c = part(ops);
    hole(ops, [5, 5, 10], 2, "A");
    leave(ops);
    box(ops, "Other", [50, 0, 0], [5, 5, 5]);
    off(ops, a);
    run(ops, "component.delete", { component: c });
    const cut = Math.round((1000 - BORE(2, 10)) * 1e3) / 1e3;
    const host = broken(ops, ["solid.box"]);
    expect(volumes(host).sort((x, y) => x - y)).toEqual([125, cut]);
    comesBack(ops, a, [125], [125, cut]);
  });

  it("can be suppressed after the component it was made in is gone, and comes back", () => {
    const ops = design();
    box(ops, "A", [0, 0, 0], [10, 10, 10]);
    const c = part(ops), h = hole(ops, [5, 5, 10], 2, "A");
    leave(ops);
    run(ops, "component.delete", { component: c });
    off(ops, h);
    comesBack(ops, h, [1000], [Math.round((1000 - BORE(2, 10)) * 1e3) / 1e3]);
  });

  it("comes back where its body was moved to, out of a component that stood elsewhere", () => {
    const ops = design(), c = part(ops), a = box(ops, "A", [0, 0, 0], [10, 10, 10]);
    leave(ops);
    run(ops, "occurrence.move", { occurrence: c, translate: [40, 0, 0], move_grounded: true });
    run(ops, "component.move_bodies", { bodies: ["A"], component: "root" });
    const at = boxes(ops);
    off(ops, a);
    run(ops, "component.delete", { component: c });
    comesBack(ops, a, [], [1000]);
    expect(boxes(ops)).toEqual(at);
  });

  it("keeps what was drawn in a suppressed sketch that one outside uses", () => {
    const ops = design(), c = part(ops);
    run(ops, "parameters.add", { name: "span", expression: "40 mm" });
    const sketch = run(ops, "sketch.create", { plane: "XY" }).feature!;
    run(ops, "sketch.rectangle.two_point", { p0: [0, 0], p1: [40, 30] });
    run(ops, "sketch.dimension", { entities: ["l1"], value: "span" });
    run(ops, "sketch.finish", {});
    leave(ops);
    const plate = run(ops, "solid.extrude", { sketch, distance: 10, name: "Plate" }).feature!;
    box(ops, "Other", [50, 0, 0], [5, 5, 5]);
    off(ops, plate);
    off(ops, sketch);
    run(ops, "component.delete", { component: c });
    expect(no(ops, "parameters.delete", { name: "span" })).toContain("span");
    const host = broken(ops, ["sketch.create", "solid.extrude"]);
    expect(volumes(host).sort((x, y) => x - y)).toEqual([125, 12000]);
    const p = opened(fromBase64(read(ops, "file.package").nuocad)!);
    for (const d of [ops, p]) {
      on(d, sketch);
      expect(on(d, plate).failing).toEqual([]);
      expect(volumes(d).sort((x, y) => x - y)).toEqual([125, 12000]);
    }
  });

  it("stays away where it was moved into a deleted component with a body that is gone too", () => {
    const ops = design(), a = box(ops, "A", [0, 0, 0], [10, 10, 10]);
    const c = run(ops, "component.create", { name: "C" }).component as string, d = run(ops, "component.create", { name: "D", parent: "root", activate: true }).component as string;
    box(ops, "B", [20, 0, 0], [5, 5, 5]);
    leave(ops);
    run(ops, "component.move_bodies", { bodies: ["A", "B"], component: c });
    box(ops, "Other", [50, 0, 0], [2, 2, 2]);
    off(ops, a);
    run(ops, "component.delete", { component: c });
    run(ops, "component.delete", { component: d });
    const p = opened(fromBase64(read(ops, "file.package").nuocad)!);
    for (const x of [ops, p]) {
      if (x.foldedSteps().some((s) => s.stepId === a && s.suppressed)) x.execute("timeline.suppress", { feature: a, suppressed: false }, meta(x, "back"));
      expect(volumes(x)).toEqual([8]);
    }
  });

  it("stands still where the move that took it along cannot move the other body", () => {
    const ops = design(), a = box(ops, "A", [0, 0, 0], [10, 10, 10]);
    const c = run(ops, "component.create", { name: "C", parent: "root" }).component as string, d = run(ops, "component.create", { name: "D", parent: "root", activate: true }).component as string;
    const b = box(ops, "B", [20, 0, 0], [5, 5, 5]);
    leave(ops);
    run(ops, "component.move_bodies", { bodies: ["A", "B"], component: c });
    box(ops, "Other", [50, 0, 0], [2, 2, 2]);
    off(ops, a);
    off(ops, b);
    run(ops, "component.delete", { component: c });
    run(ops, "component.delete", { component: d });
    const host = broken(ops, []);
    expect(volumes(host)).toEqual([8]);
    on(host, host.foldedSteps().find((s) => s.command === "solid.box" && s.suppressed && s.params["length"] === 10)!.stepId);
    comesBack(ops, a, [8], [8, 1000]);
    expect(volumes(host).sort((x, y) => x - y)).toEqual([8, 1000]);
  });

  it("is packaged so that it opens where a feature went from one component to a deleted one", () => {
    const ops = design();
    box(ops, "Keep", [50, 0, 0], [5, 5, 5]);
    const a = box(ops, "A", [0, 0, 0], [10, 10, 10]), c = run(ops, "component.create", { name: "C", parent: "root" }).component as string, d = run(ops, "component.create", { name: "D", parent: "root" }).component as string;
    leave(ops);
    run(ops, "component.move_features", { features: [a], component: c });
    run(ops, "component.move_features", { features: [a], component: d });
    run(ops, "component.delete", { component: d });
    const p = opened(fromBase64(read(ops, "file.package").nuocad)!);
    expect([volumes(p), p.getState().steps.filter((s) => s.status === "failed")]).toEqual([[125], []]);
    expect(volumes(broken(ops, []))).toEqual([125]);
  });

  it("leaves no trace in a package of a component that only was moved and renamed before it was deleted", () => {
    const ops = design(), c = part(ops);
    box(ops, "Secret", [0, 0, 0], [10, 10, 10]);
    leave(ops);
    box(ops, "Keep", [50, 0, 0], [5, 5, 5]);
    run(ops, "occurrence.move", { occurrence: c, translate: [40, 0, 0], move_grounded: true });
    run(ops, "component.rename", { component: c, name: "Other" });
    run(ops, "component.delete", { component: c });
    const packed = read(ops, "file.package"), p = opened(fromBase64(packed.nuocad)!);
    expect(packed.notices).toEqual([]);
    expect(p.foldedSteps().map((s) => s.command)).toEqual(["solid.box"]);
  });

  it("is used up in a copy too by what stood elsewhere before", () => {
    const ops = design();
    box(ops, "A", [0, 0, 0], [10, 10, 10]);
    const c = part(ops);
    box(ops, "B", [50, 0, 0], [10, 10, 10]);
    run(ops, "solid.move", { bodies: ["B"], translate: [-45, 0, 0] });
    run(ops, "solid.combine", { target: "B", tools: ["A"], operation: "intersect" });
    leave(ops);
    box(ops, "Other", [90, 0, 0], [5, 5, 5]);
    run(ops, "component.delete", { component: c });
    expect(volumes(opened(fromBase64(read(ops, "file.package").nuocad)!))).toEqual([125]);
    expect(volumes(broken(ops, []))).toEqual([125]);
  });

  it("keeps the link of a design placed outside when another component is deleted", () => {
    const ops = design(), c = part(ops), { link, component } = linked(ops, "50 mm");
    leave(ops);
    run(ops, "occurrence.copy", { component, parent: "root", translate: [0, 90, 0] });
    const x = run(ops, "component.create", { name: "X", parent: "root" }).component as string, y = run(ops, "component.create", { name: "Y", parent: "root" }).component as string;
    for (const d of [x, c, y]) {
      run(ops, "component.delete", { component: d });
      expect(read(ops, "component.links").links).toMatchObject([{ step: link, component }]);
    }
  });

  it("stays in the timeline when it changed a body outside the deleted component, with its parameter", () => {
    for (const first of [true, false]) {
      const changes: [string, P | null][] = [
        ["solid.move", { bodies: ["A"], translate: [0, 0, 20] }],
        ["solid.fillet", null],
        ["solid.hole", { position: [5, 5, 10], direction: [0, 0, -1], diameter: "drill", targets: ["A"] }],
      ];
      for (const [command, params] of changes) {
        const ops = design();
        run(ops, "parameters.add", { name: "drill", expression: "2 mm" });
        const a = box(ops, "A", [0, 0, 0], [10, 10, 10]), c = part(ops), s = run(ops, command, params ?? { edges: [{ step: a, role: "+x|+z" }], radius: 1 }).feature!;
        leave(ops);
        const was = [volumes(ops), boxes(ops)];
        if (first) off(ops, s);
        run(ops, "component.delete", { component: c });
        if (!first) off(ops, s);
        off(ops, a);
        if (command === "solid.hole") expect(no(ops, "parameters.delete", { name: "drill" })).toContain("drill");
        on(ops, a);
        expect(on(ops, s).failing).toEqual([]);
        expect([volumes(ops), boxes(ops)]).toEqual(was);
      }
    }
  });

  it("comes back in a component that was made in the deleted one and is placed outside", () => {
    for (const asleep of [true, false]) {
      const ops = design(), c = run(ops, "component.create", { name: "C" }).component as string, b = run(ops, "component.create", { name: "B", parent: "root", activate: true }).component as string;
      const a = box(ops, "A", [0, 0, 0], [10, 10, 10]);
      leave(ops);
      run(ops, "occurrence.reparent", { occurrence: b, parent: c });
      run(ops, "occurrence.copy", { component: b, parent: "root", translate: [0, 50, 0] });
      if (asleep) off(ops, a);
      run(ops, "component.delete", { component: c });
      if (asleep) comesBack(ops, a, [], [1000]);
      else expect(volumes(opened(fromBase64(read(ops, "file.package").nuocad)!))).toEqual([1000]);
    }
  });

  it("stays used up by what the deleted component made of it", () => {
    for (const asleep of [true, false]) {
      const ops = design(), a = box(ops, "A", [0, 0, 0], [10, 10, 10]), c = part(ops);
      box(ops, "B", [5, 0, 0], [10, 10, 10]);
      run(ops, "solid.combine", { target: "B", tools: ["A"], operation: "join" });
      leave(ops);
      box(ops, "Other", [50, 0, 0], [5, 5, 5]);
      if (asleep) off(ops, a);
      run(ops, "component.delete", { component: c });
      if (asleep) comesBack(ops, a, [125], [125]);
      else expect(volumes(opened(fromBase64(read(ops, "file.package").nuocad)!))).toEqual([125]);
    }
  });

  it("does not stand in the way of a delete that leaves its component", () => {
    const ops = design(), c = part(ops), k = run(ops, "component.create", { name: "K", parent: c, activate: true }).component as string;
    const a = box(ops, "A", [0, 0, 0], [10, 10, 10]);
    box(ops, "B", [20, 0, 0], [5, 5, 5]);
    leave(ops);
    run(ops, "occurrence.copy", { component: k, parent: "root", translate: [0, 50, 0] });
    off(ops, a);
    run(ops, "component.delete", { component: c });
    comesBack(ops, a, [125], [125, 1000]);
  });
});

describe("file.package and component.break_link with something suppressed", () => {
  const packed = (ops: DesignOps) => { const p = read(ops, "file.package"); return { ...p, design: opened(fromBase64(p.nuocad)!) }; };

  it("keep a suppressed sketch with what was drawn in it", () => {
    const ops = design();
    const sketch = run(ops, "sketch.create", { plane: "XY" }).feature!;
    run(ops, "sketch.rectangle.two_point", { p0: [0, 0], p1: [40, 30] });
    run(ops, "sketch.finish", {});
    box(ops, "A", [0, 0, 0], [10, 10, 10]);
    off(ops, sketch);
    const again = packed(ops).design;
    expect(volumes(again)).toEqual([1000]);
    on(again, sketch);
    expect(again.getState().open_sketch ?? null).toBeNull();
    run(again, "solid.extrude", { sketch, distance: 10, name: "Plate" });
    expect(volume(again, "Plate")).toBeCloseTo(12000, 6);

    const host = design();
    const r = run(host, "component.insert_design", { path: must(host.addAsset(fileOf(ops))).asset, name: "Base" });
    expect(run(host, "component.break_link", { component: r.component }).break_link).toMatchObject({ history: true });
    const copy = host.foldedSteps().find((s) => s.command === "sketch.create")!;
    expect(copy.suppressed).toBe(true);
    on(host, copy.stepId);
    run(host, "solid.extrude", { sketch: copy.stepId, distance: 10, name: "Plate" });
    expect(volume(host, "Plate")).toBeCloseTo(12000, 6);
  });

  it("bring a suppressed link's history in, suppressed", () => {
    const ops = design();
    const { link } = linked(ops, "50 mm");
    box(ops, "A", [0, 0, 20], [10, 10, 10]);
    off(ops, link);
    const p = packed(ops);
    expect(p).toMatchObject({ brought_in: [{ name: "Beam" }], not_included: [] });
    expect(volumes(p.design)).toEqual([1000]);
    const bar = p.design.foldedSteps().find((s: { command: string; suppressed?: true }) => s.command === "solid.box" && s.suppressed)!;
    on(p.design, bar.stepId);
    expect(volumes(p.design).sort()).toEqual([1000, 2500]);
    // The design itself stays as it was.
    expect(volumes(ops)).toEqual([1000]);
  });

  it("break a link suppressed inside the linked design too, and leave its bodies suppressed", () => {
    const inner = design(), { link } = linked(inner, "50 mm");
    box(inner, "Base", [0, 0, 20], [10, 10, 10]);
    off(inner, link);
    const ops = design();
    const a = run(ops, "component.insert_design", { path: must(ops.addAsset(fileOf(inner))).asset, link: { file: "/x/inner.nuocad" } });
    const r = run(ops, "component.break_link", { component: a.component });
    expect(r.break_link).toMatchObject({ history: true, nested_links: ["Beam"] });
    expect(read(ops, "component.links").links).toEqual([]);
    expect(volumes(ops)).toEqual([1000]);
    const bar = ops.foldedSteps().find((s: { command: string; params: P; suppressed?: true }) => s.command === "solid.box" && s.suppressed)!;
    on(ops, bar.stepId);
    expect(volumes(ops).sort()).toEqual([1000, 2500]);
  });

  it("package a suppressed link whose history cannot come in so that one unsuppress brings it back", () => {
    const ops = design(), { link, component } = linked(ops, "50 mm"), bar = ops.getState().bodies[0]!.name;
    const h = hole(ops, [5, 5, 5], 4, bar);
    off(ops, h);
    off(ops, link);
    const p = packed(ops);
    expect(p).toMatchObject({ brought_in: [], not_included: [{ component, name: "Beam", reason: expect.stringContaining("Hole1") }] });
    expect(volumes(p.design)).toEqual([]);
    const left = p.design.foldedSteps().filter((s: { command: string; suppressed?: true }) => s.command === "component.insert_design" && s.suppressed);
    expect(left).toHaveLength(1);
    on(p.design, left[0]!.stepId);
    expect(volumes(p.design)).toEqual([2500]);
  });

  it("keep a link whose suppressed user could not go on, and say so", () => {
    const ops = design();
    const { component } = linked(ops, "50 mm");
    const bar = ops.getState().bodies[0]!.name, h = hole(ops, [5, 5, 5], 4, bar);
    off(ops, h);
    const r = run(ops, "component.break_link", { component });
    expect(r.break_link).toMatchObject({ history: false, notices: [expect.stringContaining("Hole1")] });
    on(ops, h);
    expect(volumes(ops)).toEqual([Math.round((2500 - BORE(4, 5)) * 1e3) / 1e3]);
  });
});

describe("a suppressed link", () => {
  it("is listed, and an update changes it while it stays suppressed", () => {
    const ops = design();
    const { link, component } = linked(ops, "50 mm");
    off(ops, link);
    expect(read(ops, "component.links").links).toEqual([expect.objectContaining({ step: link, component, name: "Beam", file: "/x/bar.nuocad", suppressed: true })]);
    const taller = design();
    run(taller, "parameters.add", { name: "length", expression: "40 mm" });
    box(taller, "Bar", [0, 0, 0], ["length", 10, 8]);
    const path = must(ops.addAsset(fileOf(taller))).asset;
    const before = ops.revision;
    // Nothing that is built changed, so the answer names no body.
    expect(run(ops, "component.apply_link_update", { updates: [{ step: link, path }] })).toMatchObject({ created_bodies: [], changed_bodies: [], removed_bodies: [] });
    expect(volumes(ops)).toEqual([]);
    expect(read(ops, "component.links").links[0]).toMatchObject({ path, suppressed: true });
    must(ops.undo(meta(ops, "back")));
    expect(ops.revision).toBeGreaterThan(before);
    on(ops, link);
    expect(volumes(ops)).toEqual([2500]);
    must(ops.undo(meta(ops, "back")));
    must(ops.redo(meta(ops, "again")));
  });
});
