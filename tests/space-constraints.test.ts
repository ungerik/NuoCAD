// What holds the 3D curves of a sketch (sketch.constraint.along_axis and sketch.constraint.on_plane, from solidcraft
// ca999a7d crates/engine/src/cmd/sketch_3d.rs and crates/sketch/src/wire_solve.rs), called through DesignOps as an agent
// would. The places are what the constraints say: a line along z has one x and one y, a point on a plane its height.

import { describe, expect, it } from "vitest";
import { DesignOps } from "../src/ops/cadops.js";
import { expectClose, kernel, meta, must, refused, reopened, solver } from "./support.js";

type Params = Record<string, unknown>;
type Inspected = { dof: number; wires: { id: string; start: number[]; end: number[] }[]; wire_constraints: Params[]; wires_solve?: { ok: boolean; dof: number; failing: string[] } };

function design() {
  const ops = new DesignOps(kernel, solver);
  const run = (id: string, p: Params) => must(ops.execute(id as never, p as never, meta(ops, id))) as unknown as Params & { feature: string; constraints: string[]; created: { wires: string[]; constraints: string[] } };
  const no = (id: string, p: Params) => JSON.stringify(refused(ops.execute(id as never, p as never, meta(ops, id)), "BadParams"));
  const read = (sketch?: string) => must(ops.read("sketch.inspect", (sketch ? { sketch } : {}) as never)) as unknown as Inspected;
  const at = (id: string, sketch?: string) => read(sketch).wires.find((w) => w.id === id)!;
  return { ops, run, no, read, at };
}

/** A 3D sketch with a run of two 3D lines, neither along an axis: w1 from the origin, w2 on from its end. */
function rail(plane: unknown = "XY") {
  const d = design();
  const sketch = (must(d.ops.sketch.create3d({ name: "Rail", ...(plane === "XY" ? {} : { plane }) } as never, meta(d.ops, "a 3D sketch"))) as unknown as { feature: string }).feature;
  d.run("sketch.line3d", { points: [[0, 0, 0], [30, 2, 1], [31, 1, 25]] });
  return { ...d, sketch };
}

describe("sketch.constraint.along_axis", () => {
  it("holds lines along an axis, with their joined ends still joined, and says the freedom left", () => {
    const { run, at, read } = rail();
    // Two lines joined at one end: nine coordinates.
    expect(read().wires_solve).toEqual({ ok: true, dof: 9, failing: [] });
    const first = run("sketch.constraint.along_axis", { line: "w1", axis: "x" });
    expect(first.constraints).toHaveLength(1);
    expect(first.created.constraints).toEqual(first.constraints);
    run("sketch.constraint.along_axis", { lines: ["w2"], axis: "z" });
    const a = at("w1"), b = at("w2");
    expectClose(a.end.slice(1), a.start.slice(1), 1e-9);
    expectClose(b.end.slice(0, 2), b.start.slice(0, 2), 1e-9);
    expectClose(a.end, b.start, 1e-9);
    expect(Math.abs(a.end[0]! - a.start[0]!)).toBeGreaterThan(25);
    expect(Math.abs(b.end[2]! - b.start[2]!)).toBeGreaterThan(20);
    // Each line along an axis loses two of them, and the planar sketch's own count stays its own.
    expect(read().wires_solve).toEqual({ ok: true, dof: 5, failing: [] });
    expect(read().dof).toBe(0);
    expect(read().wire_constraints.map((c) => c["type"])).toEqual(["coincident", "along_axis", "along_axis"]);
  });

  it("names the constraint a line has already", () => {
    const { run, read } = rail();
    const [k] = run("sketch.constraint.along_axis", { line: "w1", axis: "x" }).constraints;
    expect(run("sketch.constraint.along_axis", { line: "w1", axis: "x" }).constraints).toEqual([k]);
    expect(read().wire_constraints).toHaveLength(2);
  });

  it("refuses what cannot hold, by the constraints in its way, and what is no 3D line", () => {
    const { run, no, at } = rail();
    run("sketch.constraint.along_axis", { line: "w1", axis: "x" });
    const was = at("w1");
    expect(no("sketch.constraint.along_axis", { line: "w1", axis: "y" })).toMatch(/cannot all hold: .*along axis on w1/);
    expect(at("w1")).toEqual(was);
    run("sketch.arc3d", { start: [0, 50, 0], through: [5, 55, 0], end: [10, 50, 0] });
    run("sketch.line", { points: [[0, 60], [10, 61]], connect: false });
    expect(no("sketch.constraint.along_axis", { line: "w3", axis: "x" })).toContain("is not a 3D line");
    expect(no("sketch.constraint.along_axis", { line: "l1", axis: "x" })).toContain("no 3D line");
    expect(no("sketch.constraint.along_axis", { axis: "x" })).toContain("either `line` or `lines`");
  });

  it("lets sketch.move take a line as far as it holds", () => {
    const { run, no, at } = rail();
    run("sketch.constraint.along_axis", { line: "w1", axis: "x" });
    const was = at("w1");
    run("sketch.move", { entities: ["w1"], spatial: { translate: [0, 5, 7] } });
    expectClose(at("w1").start, [was.start[0]!, was.start[1]! + 5, was.start[2]! + 7], 1e-6);
    expectClose(at("w1").end.slice(1), at("w1").start.slice(1), 1e-9);
    expectClose(at("w2").start, at("w1").end, 1e-9);
    // A turn about its own middle would only tilt it, which it may not.
    const middle = at("w1").start.map((v, i) => (v + at("w1").end[i]!) / 2);
    expect(no("sketch.move", { entities: ["w1"], spatial: { center: middle, rotation: [0, 0, 30] } })).toMatch(/fixed in the requested direction/);
  });

  it("goes with its line, and frees it when it is deleted", () => {
    const { run, read } = rail();
    const [k] = run("sketch.constraint.along_axis", { line: "w1", axis: "x" }).constraints;
    run("sketch.delete", { entities: [k!] });
    expect(read().wire_constraints.map((c) => c["type"])).toEqual(["coincident"]);
    run("sketch.move", { entities: ["w1@1"], spatial: { translate: [0, 5, 0] } });
    run("sketch.constraint.along_axis", { line: "w2", axis: "z" });
    run("sketch.delete", { entities: ["w2"] });
    expect(read().wire_constraints).toEqual([]);
  });

  it("is kept by an undo and redo, and by the saved design", () => {
    const { ops, run, at } = rail();
    run("sketch.constraint.along_axis", { line: "w2", axis: "z" });
    run("sketch.finish", {});
    const now = at("w2", "Rail");
    must(ops.undo(meta(ops, "undo")));
    must(ops.redo(meta(ops, "redo")));
    expect(at("w2", "Rail")).toEqual(now);
    const again = must(reopened(ops).read("sketch.inspect", { sketch: "Rail" } as never)) as unknown as Inspected;
    expect(again.wires.find((w) => w.id === "w2")).toEqual(now);
  });
});

describe("sketch.constraint.on_plane", () => {
  it("holds points on the planes through the origin", () => {
    const { run, at, read } = rail();
    run("sketch.constraint.on_plane", { points: ["w1.end", "w1.start"], plane: "xy" });
    run("sketch.constraint.on_plane", { point: "w2.end", plane: "YZ" });
    expect(at("w1").end[2]).toBeCloseTo(0, 9);
    expect(at("w1").start[2]).toBeCloseTo(0, 9);
    expect(at("w2").end[0]).toBeCloseTo(0, 9);
    expect(read().wire_constraints.at(-1)).toMatchObject({ type: "on_plane", point: { wire: "w2", index: 1 }, plane: "yz", normal: [1, 0, 0] });
  });

  it("follows a flat face when the body under it changes", () => {
    const d = design();
    const box = d.run("solid.box", { corner: [0, 0, 0], length: 40, width: 30, height: 10, name: "Base" }).feature;
    must(d.ops.sketch.create3d({ name: "Wire" }, meta(d.ops, "a 3D sketch")));
    d.run("sketch.line3d", { points: [[5, 5, 30], [20, 15, 12]] });
    const held = d.run("sketch.constraint.on_plane", { point: "w1.end", plane: { face: { step: box, role: "+z" } } }).feature;
    expect(d.at("w1").end[2]).toBeCloseTo(10, 9);
    d.run("sketch.finish", {});
    must(d.ops.amend(box, { height: 18 }, meta(d.ops, "taller")));
    expect(d.at("w1", "Wire").end[2]).toBeCloseTo(18, 9);
    expect(d.read("Wire").wire_constraints[0]).toMatchObject({ plane: { face: { step: box, role: "+z" } }, origin: [expect.any(Number), expect.any(Number), 18] });
    // The step's plane is changed by an amend, to another face.
    must(d.ops.amend(held, { plane: { face: { step: box, role: "+x" } } }, meta(d.ops, "the side")));
    expect(d.at("w1", "Wire").end[0]).toBeCloseTo(40, 9);
    // Without the body there is no face, which is a conflict to answer.
    must(d.ops.retract(box, meta(d.ops, "no body")));
    expect(d.ops.getState().steps.find((s) => s.stepId === held)?.status).toBe("conflict");
  });

  it("follows a construction plane, named by its step whatever it is called", () => {
    const d = design();
    const plane = d.run("construct.plane.offset", { base: "XY", offset: 12, name: "Deck" }).feature;
    must(d.ops.sketch.create3d({ name: "Wire" }, meta(d.ops, "a 3D sketch")));
    d.run("sketch.point3d", { point: [3, 4, 5] });
    const held = d.run("sketch.constraint.on_plane", { point: "q1", plane: "Deck" }).feature;
    expectClose(d.at("q1").start, [3, 4, 12], 1e-9);
    expect(d.ops.getState().steps.find((s) => s.stepId === held)).toBeDefined();
    d.run("sketch.finish", {});
    must(d.ops.amend(plane, { offset: 20 }, meta(d.ops, "higher")));
    expectClose(d.at("q1", "Wire").start, [3, 4, 20], 1e-9);
  });

  it("refuses a curved face, a plane made later, an unknown point and a conflict", () => {
    const d = design();
    const rod = d.run("solid.cylinder", { diameter: 10, height: 20, name: "Rod" }).feature;
    must(d.ops.sketch.create3d({ name: "Wire" }, meta(d.ops, "a 3D sketch")));
    d.run("sketch.line3d", { points: [[0, 0, 0], [10, 0, 0]] });
    expect(d.no("sketch.constraint.on_plane", { point: "w1.end", plane: { face: { step: rod, role: "side" } } })).toContain("is curved");
    expect(d.no("sketch.constraint.on_plane", { point: "w9.end", plane: "xy" })).toContain("no 3D point");
    expect(d.no("sketch.constraint.on_plane", { point: "w1.through", plane: "xy" })).toContain("no drawn point");
    expect(d.no("sketch.constraint.on_plane", { point: "w1", plane: "xy" })).toContain("is a curve, not a 3D point");
    expect(d.no("sketch.constraint.on_plane", { point: "w1.end", plane: "Nowhere" })).toContain("construction plane");
    d.run("sketch.constraint.on_plane", { point: "w1.end", plane: "xy" });
    expect(d.no("sketch.constraint.on_plane", { point: "w1.end", plane: { face: { step: rod, role: "top" } } })).toMatch(/cannot all hold/);
    d.run("sketch.finish", {});
    d.run("construct.plane.offset", { base: "XY", offset: 3, name: "Late" });
    expect(d.no("sketch.constraint.on_plane", { sketch: "Wire", point: "w1.start", plane: "Late" })).toMatch(/after this sketch/);
  });

  it("holds points in the space of a placed component, on its own planes and on another component's face", () => {
    const d = design();
    const box = d.run("solid.box", { corner: [0, 0, 0], length: 40, width: 30, height: 10 }).feature;
    d.run("component.create", { name: "Arm" });
    d.run("occurrence.move", { occurrence: "Arm:1", translate: [0, 0, 100], move_grounded: true });
    must(d.ops.sketch.create3d({ name: "Wire" }, meta(d.ops, "a 3D sketch")));
    d.run("sketch.line3d", { points: [[3, 4, 5], [13, 5, 7]] });
    d.run("sketch.constraint.on_plane", { point: "w1.end", plane: "xz" });
    expect(d.at("w1").end[1]).toBeCloseTo(0, 9);
    // The box's top, 10 mm up in the design, is 90 mm below the component's own origin.
    d.run("sketch.constraint.on_plane", { point: "w1.start", plane: { face: { step: box, role: "+z" } } });
    expect(d.at("w1").start[2]).toBeCloseTo(-90, 9);
    d.run("sketch.finish", {});
    d.run("occurrence.move", { occurrence: "Arm:1", translate: [0, 0, 20], move_grounded: true });
    expect(d.at("w1", "Wire").start[2]).toBeCloseTo(-110, 9);
  });
});
