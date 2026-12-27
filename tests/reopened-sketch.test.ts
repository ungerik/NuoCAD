// A finished sketch opened again (Edit Sketch) stands later in the log than the steps built on it, which wait for it. The
// steps that read those bodies kept no place of their own: a fillet named by an edge of the first extrude was built before
// the joins and cuts between them, and the next step took the body as it stood before those: material gone, every step ok
// (found 2026-12-14 and 2026-12-27). Every step that reads or changes bodies now keeps its place among the steps that change
// them. tests/sessions-reopen.test.ts opens every sketch of every recording again; here are edits, and what replay does
// where no order suits every step.

import { describe, expect, it } from "vitest";
import { PilotCadOps, type OpResult } from "../src/ops/cadops.js";
import type { FoldedStep } from "../src/log/document.js";
import { Replayer } from "../src/ops/replay.js";
import { expectClose, kernel, meta, must, solver } from "./support.js";

const run = (ops: PilotCadOps, id: string, params: object): OpResult => must(ops.execute(id, params as Record<string, unknown>, meta(ops, id)));
const fresh = () => new PilotCadOps(kernel, solver);
const body = (ops: PilotCadOps, name: string) => ops.getState().bodies.find((b) => b.name === name)!.measures;
const allOk = (ops: PilotCadOps) => expect(ops.getState().steps.filter((s) => s.status !== "ok")).toEqual([]);
const names = (ops: PilotCadOps) => ops.getState().bodies.map((b) => b.name);
const corner = (step: string, a: number, b: number) => ({ step, role: `side:l${a}|side:l${b}` });

/** A sketch on `plane` with one rectangle. */
function rectangle(ops: PilotCadOps, plane: unknown, p0: readonly number[], p1: readonly number[]): string {
  const sketch = run(ops, "sketch.create", { plane }).feature;
  run(ops, "sketch.rectangle.two_point", { p0, p1 });
  run(ops, "sketch.finish", {});
  return sketch;
}

/** Edit Sketch, with `draw` between it and Finish Sketch. */
function reopen(ops: PilotCadOps, sketch: string, draw: () => void = () => undefined): void {
  run(ops, "sketch.edit", { sketch });
  draw();
  run(ops, "sketch.finish", {});
}

/** The to-do's recipe (2026-12-14): a 100 × 40 × 14 base, two bolt pads joined and their holes cut from a sketch on its top,
 *  optionally a housing combined into it, and optionally its four corners rounded. */
function pillowBlock({ combine, fillet }: { combine: boolean; fillet: boolean }) {
  const ops = fresh();
  const outline = rectangle(ops, "XY", [-50, -20], [50, 20]);
  const base = run(ops, "solid.extrude", { sketch: outline, distance: 14, name: "Base" }).feature;
  const bolts = run(ops, "sketch.create", { plane: { face: { step: base, role: "top" } } }).feature;
  for (const x of [-40, 40]) for (const radius of [9, 5]) run(ops, "sketch.circle.center", { center: [x, 0], radius });
  run(ops, "sketch.finish", {});
  run(ops, "solid.extrude", { sketch: bolts, distance: 3, operation: "join", profiles: [{ point: [-47, 0] }, { point: [47, 0] }] });
  run(ops, "solid.extrude", { sketch: bolts, distance: 20, direction: "negative", operation: "cut", profiles: [{ point: [-40, 0] }, { point: [40, 0] }] });
  if (combine) {
    run(ops, "solid.box", { length: 30, width: 20, height: 40, corner: [-15, -10, 0], name: "Housing" });
    run(ops, "solid.combine", { target: "Base", tools: ["Housing"], operation: "join" });
  }
  if (fillet) run(ops, "solid.fillet", { edges: [corner(base, 1, 2), corner(base, 2, 3), corner(base, 3, 4), corner(base, 1, 4)], radius: 5 });
  return { ops, outline, bolts };
}

describe("a sketch opened again", () => {
  it.each([
    { combine: true, fillet: true },
    { combine: false, fillet: true },
    { combine: true, fillet: false },
  ])("takes two more circles and keeps every later feature (combine $combine, fillet $fillet)", (with_) => {
    const { ops, outline, bolts } = pillowBlock(with_);
    const before = body(ops, "Base");
    reopen(ops, bolts);
    reopen(ops, outline);
    expectClose(body(ops, "Base").volume_mm3!, before.volume_mm3!);
    expect(body(ops, "Base").faces).toBe(before.faces);
    reopen(ops, outline, () => { for (const center of [[-32, -14], [32, 14]]) run(ops, "sketch.circle.center", { center, radius: 3 }); });
    expectClose(body(ops, "Base").volume_mm3!, before.volume_mm3! - 2 * Math.PI * 9 * 14);
    expect(body(ops, "Base").faces).toBe(before.faces + 2);
    allOk(ops);
  });

  it("leaves a sketch that cuts a body with its plane the body as it stands there", () => {
    const ops = fresh();
    const outline = rectangle(ops, "XY", [0, 0], [40, 40]);
    const base = run(ops, "solid.extrude", { sketch: outline, distance: 10, name: "Block" }).feature;
    const wall = rectangle(ops, { face: { step: base, role: "top" } }, [0, 30], [40, 40]);
    run(ops, "solid.extrude", { sketch: wall, distance: 20, operation: "join", targets: ["Block"] });
    const section = run(ops, "sketch.create", { plane: { origin: [20, 0, 0], x_dir: [0, 1, 0], y_dir: [0, 0, 1] } }).feature;
    run(ops, "sketch.intersect", { refs: [{ body: { step: base } }] });
    run(ops, "sketch.finish", {});
    const top = () => Math.max(...ops.sketches().find((s) => s.stepId === section)!.points.map((p) => p.pos[1]));
    expect(top()).toBe(30);
    reopen(ops, outline);
    expect(top()).toBe(30);
    allOk(ops);
  });

  it("keeps the bodies in the order the design makes them", () => {
    const ops = fresh();
    const first = rectangle(ops, "XY", [0, 0], [10, 10]);
    run(ops, "solid.extrude", { sketch: first, distance: 10, name: "First" });
    run(ops, "solid.box", { length: 5, width: 5, height: 5, corner: [30, 0, 0], name: "Second" });
    reopen(ops, first);
    expect(names(ops)).toEqual(["First", "Second"]);
  });

  it("joins a component's body before its component is placed a second time", () => {
    const ops = fresh();
    const part = run(ops, "component.create", { name: "Pegs" }).feature;
    run(ops, "component.activate", { component: part });
    run(ops, "solid.box", { length: 5, width: 5, height: 20, corner: [0, 0, 0], name: "Peg" });
    run(ops, "component.activate", { component: "root" });
    expect(ops.getState().bodies[0]!.component).toBe(part);
    run(ops, "solid.box", { length: 30, width: 30, height: 2, corner: [10, 0, 0], name: "Plate" });
    const foot = rectangle(ops, "XY", [0, 0], [15, 5]);
    // A join across components is refused where a part it takes is placed more than once.
    run(ops, "solid.extrude", { sketch: foot, distance: 5, operation: "join", targets: ["Plate", "Peg"] });
    const before = body(ops, "Plate");
    run(ops, "occurrence.copy", { component: part, transform: [1, 0, 0, 50, 0, 1, 0, 0, 0, 0, 1, 0] });
    reopen(ops, foot);
    expectClose(body(ops, "Plate").volume_mm3!, before.volume_mm3!);
    allOk(ops);
  });

  it("mirrors a component's part as it is once every step of the component has run, also one after a cut from outside", () => {
    const ops = fresh();
    const part = run(ops, "component.create", { name: "Part" }).feature;
    run(ops, "component.activate", { component: part });
    const outline = rectangle(ops, "XY", [10, 0], [30, 20]);
    run(ops, "solid.extrude", { sketch: outline, distance: 20, name: "Block" });
    run(ops, "component.activate", { component: "root" });
    must(ops.component.mirror({ components: ["Part:1"], plane: "YZ", as: "opposite_hand" }, meta(ops, "the other hand")));
    run(ops, "component.activate", { component: "root" });
    run(ops, "solid.box", { length: 5, width: 5, height: 30, corner: [15, 5, -5], operation: "cut", targets: ["Block"] });
    run(ops, "component.activate", { component: part });
    // The mirror waits for this step, the last of the component. The cut before it does not wait for the mirror.
    run(ops, "solid.box", { length: 5, width: 5, height: 5, corner: [100, 0, 0], name: "Pin" });
    const cut = () => ["Block", "Block (mirror)"].map((n) => Math.round(body(ops, n).volume_mm3!));
    expect(cut()).toEqual([7500, 7500]);
    reopen(ops, outline);
    expect(cut()).toEqual([7500, 7500]);
    allOk(ops);
  });

  it("leaves a thickened wall on its surface, which a later move took along", () => {
    const ops = fresh();
    const sheet = (name: string, y: number) => {
      const sketch = run(ops, "sketch.create", { plane: "XY" }).feature;
      run(ops, "sketch.line", { points: [[0, y], [10, y]] });
      run(ops, "sketch.finish", {});
      run(ops, "surface.extrude", { sketch, distance: 10, curves: ["l1"], name });
      return sketch;
    };
    sheet("A", 0), sheet("B", 50);
    const one = run(ops, "solid.move", { bodies: ["A"], translate: [100, 0, 0] }).feature;
    const other = sheet("C", 90);
    const two = run(ops, "solid.move", { bodies: ["B"], translate: [0, 0, 200] }).feature;
    run(ops, "surface.thicken", { bodies: ["A"], thickness: 2, name: "Wall" });
    must(ops.amend(one, { bodies: ["B"] }, meta(ops, "the first move takes B")));
    must(ops.amend(two, { bodies: ["A"] }, meta(ops, "the second takes A")));
    expect(body(ops, "Wall").bbox.min[2]).toBeCloseTo(200, 6);
    reopen(ops, other);
    expect(body(ops, "Wall").bbox.min[2]).toBeCloseTo(200, 6);
    allOk(ops);
  });

  it("leaves a converted mesh where a later move took it", () => {
    const ops = fresh();
    const at = [[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0], [0, 0, 10], [10, 0, 10], [10, 10, 10], [0, 10, 10]];
    const sides = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
    const stl = `solid c\n${sides.map((t) => `facet normal 0 0 0\nouter loop\n${t.map((i) => `vertex ${at[i]!.join(" ")}`).join("\n")}\nendloop\nendfacet`).join("\n")}\nendsolid c\n`;
    const asset = must(ops.addAsset(new TextEncoder().encode(stl))).asset;
    const scan = run(ops, "file.insert_mesh", { path: asset, name: "Scan", units: "mm", gap: 0 }).component!;
    const mesh = names(ops)[0]!;
    run(ops, "component.activate", { component: "root" });
    run(ops, "solid.box", { length: 5, width: 5, height: 5, corner: [0, 50, 0], name: "Other" });
    const one = run(ops, "solid.move", { bodies: [mesh], translate: [100, 0, 0] }).feature;
    const foot = rectangle(ops, "XY", [0, 90], [10, 100]);
    run(ops, "solid.extrude", { sketch: foot, distance: 5, name: "Foot" });
    const two = run(ops, "solid.move", { bodies: ["Other"], translate: [0, 0, 200] }).feature;
    run(ops, "component.activate", { component: scan });
    run(ops, "mesh.convert", { body: mesh });
    run(ops, "component.activate", { component: "root" });
    must(ops.amend(one, { bodies: ["Other"] }, meta(ops, "the first move takes the other")));
    must(ops.amend(two, { bodies: [mesh] }, meta(ops, "the second takes the mesh")));
    const placed = () => [body(ops, mesh).faces, Math.round(body(ops, mesh).bbox.min[2])];
    expect(placed()).toEqual([6, 200]);
    reopen(ops, foot);
    expect(placed()).toEqual([6, 200]);
    allOk(ops);
  });
});

describe("a step that a later one has to be built before", () => {
  it("leaves the steps after two that wait for each other built from their last edit", () => {
    const step = (stepId: string, command: string, params: Record<string, unknown>): FoldedStep => ({ stepId, command, params, intent: stepId });
    const plate = (id: string, x: number, name: string) => [
      step(`${id}s`, "sketch.create", { plane: { origin: [x, 0, 0], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }),
      step(`${id}r`, "sketch.rectangle.two_point", { sketch: `${id}s`, p0: [0, 0], p1: [40, 30] }),
      step(`${id}f`, "sketch.finish", { sketch: `${id}s` }),
      step(`${id}e`, "solid.extrude", { sketch: `${id}s`, distance: 20, name }),
    ];
    const steps = [
      ...plate("a", 0, "A"),
      // The fillet waits for the join it names, and the join for every solid step before it.
      step("fillet", "solid.fillet", { edges: [{ step: "join", role: "-x|-y" }], radius: 2 }),
      step("join", "solid.box", { length: 5, width: 5, height: 30, corner: [0, 0, 0], operation: "join" }),
      ...plate("d", 100, "D"),
      step("edit", "sketch.edit", { sketch: "ds" }),
      step("project", "sketch.project", { sketch: "ds", refs: [{ edge: { step: "ae", role: "side:l1|side:l2" } }] }),
      step("second", "sketch.rectangle.two_point", { sketch: "ds", p0: [60, 0], p1: [70, 10] }),
      step("finish", "sketch.finish", { sketch: "ds" }),
    ];
    const state = new Replayer(kernel, solver).replay({ steps, retracted: new Set(), resolutions: new Map() });
    expect(state.steps.filter((s) => s.status !== "ok").map((s) => s.stepId)).toEqual(["fillet"]);
    expectClose(kernel.measure(state.bodies.get("D")!.body).volume_mm3!, 40 * 30 * 20 + 10 * 10 * 20);
  });

  it("fails where it would undo the later step's change, and says so", () => {
    const ops = fresh();
    const box = run(ops, "solid.box", { length: 40, width: 30, height: 20, corner: [0, 0, 0], name: "Box" }).feature;
    const shell = run(ops, "solid.shell", { faces: [{ step: box, role: "+z" }], thickness: 2 }).feature;
    const fillet = run(ops, "solid.fillet", { edges: [{ step: box, role: "-x|-y" }], radius: 1 }).feature;
    // The app refuses a face of a later step; a file edited by hand may name one.
    const entries = ops.entries().map(({ entry: e }) => (e.kind === "op" && e.stepId === shell ? { ...e, params: { ...e.params, faces: [{ step: fillet, role: "+z" }] } } : e));
    const read = PilotCadOps.fromEntries(kernel, solver, entries);
    const step = (id: string) => read.getState().steps.find((s) => s.stepId === id)!;
    expect(step(shell)).toMatchObject({ status: "failed", error: `step ${fillet} comes after this step but had to be built before it, and this step would undo its change to Box: use a face or an edge that a step before this one made` });
    expect(step(fillet).status).toBe("ok");
    expect(body(read, "Box").faces).toBe(7);
  });
});
