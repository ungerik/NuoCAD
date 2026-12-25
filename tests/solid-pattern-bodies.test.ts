// solid.pattern.rectangular and solid.pattern.circular of whole bodies (upstream solidcraft 0b976da3bc24,
// crates/engine/src/cmd/features.rs and crates/doc/src/eval.rs pattern_bodies; the offsets and volumes are those of
// crates/engine/src/cmd/patterns_tests.rs). What NuoCAD adds: a copy is known by its place in the pattern, so a reference
// to one keeps its meaning when the counts change (docs/plans/2026-11-18-extensions-mesh-assemblies.md, step K5).

import { describe, expect, it } from "vitest";
import type { Vec3 } from "../src/kernel/types.js";
import { PilotCadOps, type OpResult } from "../src/ops/cadops.js";
import { expectClose, kernel, meta, must, reopened, solver } from "./support.js";

type P = Record<string, unknown>;
const RECT = "solid.pattern.rectangular", RING = "solid.pattern.circular";
const run = (ops: PilotCadOps, id: string, p: P): OpResult => must(ops.execute(id, p, meta(ops, id)));
const tried = (ops: PilotCadOps, id: string, p: P) => ops.execute(id, p, meta(ops, id));
const amended = (ops: PilotCadOps, step: string, p: P): OpResult => must(ops.amend(step, p, meta(ops, "change it")));
const cube = (ops: PilotCadOps, p: P = {}) => run(ops, "solid.box", { length: 10, width: 10, height: 10, corner: [0, 0, 0], name: "Cube", ...p });
const bodies = (ops: PilotCadOps) => ops.getState().bodies;
const names = (ops: PilotCadOps) => bodies(ops).map((b) => b.name);
const at = (ops: PilotCadOps, name: string): Vec3 => bodies(ops).find((b) => b.name === name)!.measures.bbox.min as Vec3;
const volume = (ops: PilotCadOps) => bodies(ops).reduce((v, b) => v + b.measures.volume_mm3!, 0);
const stepOf = (ops: PilotCadOps, id: string) => ops.getState().steps.find((s) => s.stepId === id)!;
const lookOf = (ops: PilotCadOps) => names(ops).map((name) => JSON.stringify((must(ops.appearance.chain({ target: { body: name } })) as { steps: { look: unknown }[] }).steps.map((s) => s.look)));
const message = (r: ReturnType<typeof tried>): string => (r.ok ? "it landed" : JSON.stringify(r.error));

function fresh(p: P = {}): PilotCadOps {
  const ops = new PilotCadOps(kernel, solver);
  cube(ops, p);
  return ops;
}

/** Where the copies of a 10 mm cube at the origin lie, sorted, as upstream's rectangular_offsets gives them. */
function offsets(ops: PilotCadOps): [number, number][] {
  return bodies(ops).filter((b) => b.name !== "Cube").map((b): [number, number] => [b.measures.bbox.min[0], b.measures.bbox.min[1]]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
}
function expectOffsets(p: P, want: ([number, number] | number)[], tol = 1e-6): PilotCadOps {
  const ops = fresh();
  run(ops, RECT, { bodies: ["Cube"], dir1: [1, 0, 0], ...p });
  const got = offsets(ops);
  expect(got.length, JSON.stringify(p)).toBe(want.length);
  got.forEach((g, i) => expectClose(g, [want[i]!].flat().length === 2 ? (want[i] as [number, number]) : [want[i] as number, 0], tol));
  return ops;
}

function expectReopens(ops: PilotCadOps): void {
  const cold = reopened(ops);
  expect(cold.getState().steps.map((s) => [s.stepId, s.status])).toEqual(ops.getState().steps.map((s) => [s.stepId, s.status]));
  expect(cold.getState().bodies).toEqual(ops.getState().bodies);
}

describe("patterns of bodies", () => {
  it("copies a body round an axis and along a direction", () => {
    const ops = fresh({ corner: [20, 0, 0] });
    const ring = run(ops, RING, { bodies: ["Cube"], axis: "Z", count: 4 });
    expect(ring.created_bodies).toEqual(["Cube (2)", "Cube (3)", "Cube (4)"]);
    expect(bodies(ops)).toHaveLength(4);
    expect(volume(ops)).toBeCloseTo(4000, 3);
    expectClose(at(ops, "Cube (2)"), [-10, 20, 0]);
    expectClose(at(ops, "Cube (3)"), [-30, -10, 0]);
    expectClose(at(ops, "Cube (4)"), [0, -30, 0]);
    run(ops, RECT, { bodies: ["Cube"], dir1: [0, 0, 1], count1: 3, spacing1: 20 });
    expect(volume(ops)).toBeCloseTo(6000, 3);
    expect(message(tried(ops, RECT, { bodies: ["Nope"], dir1: [1, 0, 0], count1: 2, spacing1: 5 }))).toContain("no body");
    expectReopens(ops);
  });

  it("spreads a partial turn over its angle, either way and to both sides", () => {
    const spread = (p: P) => {
      const ops = fresh({ corner: [20, -5, 0] });
      run(ops, RING, { bodies: ["Cube"], axis: "Z", ...p });
      return bodies(ops).slice(1).map((b) => { const { min, max } = b.measures.bbox; return Math.round((Math.atan2(min[1] + max[1], min[0] + max[0]) * 180) / Math.PI); });
    };
    expect(spread({ count: 3, angle: 90 })).toEqual([45, 90]);
    expect(spread({ count: 3, angle: 90, reversed: true })).toEqual([-45, -90]);
    expect(spread({ count: 3, angle: 90, alignment: "center" }).sort((a, b) => a - b)).toEqual([-45, 45]);
    expect(spread({ count: 4, angle: -360 })).toEqual([-90, 180, 90].map((a) => (a === 180 ? expect.closeTo(180, 0) : a)));
  });

  it("sets a direction by count and spacing, count and extent, or spacing and extent, with a copy at the end", () => {
    const by = { distance1: "spacing_extent", spacing1: 15, extent1: 80 };
    expectOffsets({ distance1: "count_extent", count1: 5, extent1: 80 }, [20, 40, 60, 80]);
    expectOffsets(by, [15, 30, 45, 60, 75]);
    expectOffsets({ ...by, copy_at_end1: true }, [15, 30, 45, 60, 75, 80]);
    expectOffsets({ ...by, spacing1: 20, copy_at_end1: true }, [20, 40, 60, 80]);
    expectOffsets({ ...by, copy_at_end1: true, reversed: true }, [-80, -75, -60, -45, -30, -15]);
    expectOffsets({ ...by, copy_at_end1: true, alignment: "center" }, [-40, -30, -15, 15, 30, 40]);
    expectOffsets({ ...by, alignment: "center" }, [-30, -15, 15, 30]);
    expectOffsets({ distance1: "spacing_extent", spacing1: 0.1, extent1: 0.3, copy_at_end1: true }, [0.1, 0.2, 0.3], 1e-9);
    expectOffsets({ count1: 2, spacing1: 30, dir2: [0, 1, 0], distance2: "count_extent", count2: 3, extent2: 50 }, [[0, 25], [0, 50], [30, 0], [30, 25], [30, 50]]);
    expectOffsets({ distance1: "count_extent", count1: 3, extent1: "59.74 mm - 10 mm" }, [24.87, 49.74]);
  });

  it("fits a total length, the bodies' width included", () => {
    expectOffsets({ distance1: "count_total", count1: 3, extent1: "59.74 mm" }, [24.87, 49.74]);
    const ops = new PilotCadOps(kernel, solver);
    run(ops, "solid.sphere", { radius: 5, center: [0, 0, 0], name: "Ball" });
    run(ops, RECT, { bodies: ["Ball"], dir1: [3, 4, 0], distance1: "count_total", count1: 3, extent1: 59.74 });
    expectClose(at(ops, "Ball (2)").map((x) => x + 5), [14.922, 19.896, 0], 1e-4);
    expectClose(at(ops, "Ball (3)").map((x) => x + 5), [29.844, 39.792, 0], 1e-4);
    // A body that gets wider keeps the total: the last copy ends where it did.
    const wide = new PilotCadOps(kernel, solver);
    run(wide, "parameters.add", { name: "w", expression: "10 mm" });
    cube(wide, { length: "w" });
    run(wide, RECT, { bodies: ["Cube"], dir1: [1, 0, 0], distance1: "count_total", count1: 3, extent1: 59.74 });
    run(wide, "parameters.change", { changes: { w: "14 mm" } });
    expect(bodies(wide).at(-1)!.measures.bbox.max[0]).toBeCloseTo(59.74, 6);
    expect(message(tried(fresh(), RECT, { bodies: ["Cube"], dir1: [1, 0, 0], distance1: "count_total", count1: 3, extent1: 5 }))).toContain("fits the width");
  });

  it("steps through a list of spacings, starting again at its end", () => {
    const list = { distance1: "count_list", spacing_list1: [10, "20 mm", 30] };
    expectOffsets({ ...list, count1: 5 }, [10, 30, 60, 70]);
    expectOffsets({ ...list, count1: 7 }, [10, 30, 60, 70, 90, 120]);
    expectOffsets({ ...list, count1: 5, alignment: "center" }, [-30, -10, 10, 30]);
    expectOffsets({ ...list, count1: 4, alignment: "center" }, [-10, 10, 30]);
    expectOffsets({ ...list, count1: 4, alignment: "center", reversed: true }, [-30, -10, 10]);
    expectOffsets({ ...list, count1: 5, alignment: "left" }, [-70, -60, -30, -10]);
    const ops = new PilotCadOps(kernel, solver);
    run(ops, "parameters.add", { name: "gap", expression: "10 mm" });
    cube(ops, { length: 2, width: 2, height: 2 });
    run(ops, RECT, { bodies: ["Cube"], dir1: [1, 0, 0], distance1: "count_list", count1: 4, spacing_list1: ["gap", "2 * gap"] });
    const reach = () => Math.max(...bodies(ops).map((b) => b.measures.bbox.max[0]));
    expect(reach()).toBeCloseTo(42, 6);
    run(ops, "parameters.change", { changes: { gap: "20 mm" } });
    expect(reach()).toBeCloseTo(82, 6);
    expectReopens(ops);
  });

  it("refuses what upstream refuses and leaves the design as it was", () => {
    const ops = fresh();
    const before = ops.entries().length;
    const cases: [P, string][] = [
      [{ distance1: "pitch", count1: 3, spacing1: 10 }, "count_spacing, count_extent, spacing_extent, count_list or count_total"],
      [{ distance1: "spacing_extent", spacing1: 10, extent1: 80, copy_at_end1: "yes" }, "true or false"],
      [{ distance1: "count_extent", count1: 3 }, "/extent1"],
      [{ distance1: "count_extent", count1: 3, extent1: 0 }, "extent must be greater than zero"],
      [{ distance1: "count_extent", count1: 3, extent1: -20 }, "extent must be greater than zero"],
      [{ distance1: "count_extent", count1: 0, extent1: 20 }, "/count1"],
      [{ distance1: "spacing_extent", spacing1: 0, extent1: 80 }, "spacing must be greater than zero"],
      [{ distance1: "spacing_extent", spacing1: 90, extent1: 80 }, "is longer than its extent"],
      [{ distance1: "spacing_extent", spacing1: 50, extent1: 80, alignment: "center" }, "is longer than half its extent"],
      [{ distance1: "spacing_extent", spacing1: 0.001, extent1: 100000 }, "pattern count must be"],
      [{ distance1: "spacing_extent", spacing1: 1e-300, extent1: 1e8 }, "pattern count must be"],
      [{ distance1: "count_extent", count1: 3, extent1: "5 deg" }, "/extent1"],
      [{ count1: 2, spacing1: 10, dir2: [0, 1, 0], distance2: "spacing_extent", spacing2: 30, extent2: 20 }, "/spacing2"],
      [{ distance1: "count_list", count1: 3 }, "at least one spacing"],
      [{ distance1: "count_list", count1: 3, spacing_list1: [] }, "at least one spacing"],
      [{ distance1: "count_list", count1: 3, spacing_list1: 10 }, "a list of"],
      [{ distance1: "count_list", count1: 3, spacing_list1: [10, true] }, "a list of"],
      [{ distance1: "count_list", count1: 3, spacing_list1: [10, 0] }, "spacing 2 must be greater than zero"],
      [{ distance1: "count_list", count1: 3, spacing_list1: [-10] }, "spacing 1 must be greater than zero"],
      [{ count1: 3, spacing1: 0 }, "not zero"],
      [{ count1: 3, spacing1: "0 mm" }, "not zero"],
      [{ count1: 2, spacing1: 20, dir2: [0, 1, 0], count2: 2, spacing2: 0 }, "/spacing2"],
      [{ count1: 1001, spacing1: 20 }, "/count1"],
      [{ count1: 100, spacing1: 20, dir2: [0, 1, 0], count2: 100, spacing2: 20 }, "too many pattern instances"],
      [{ count1: 3, spacing1: 20, dir1: [0, 0, 0] }, "non-zero"],
      [{ count1: 3, spacing1: 20, skip: [1] }, "from 2 up"],
      [{ count1: 3, spacing1: 20, components: ["x"] }, "patterns of components are not ported"],
      [{ count1: 3, spacing1: 20, body_names: ["a", "b", "c"] }, "at most 2 names"],
      [{ count1: 3, spacing1: 20, body_names: ["a", "a"] }, "no other copy has"],
      [{ count1: 3, spacing1: 20, body_names: ["Cube"] }, "no other body uses"],
    ];
    for (const [p, says] of cases) expect(message(tried(ops, RECT, { bodies: ["Cube"], dir1: [1, 0, 0], ...p })), JSON.stringify(p)).toContain(says);
    expect(message(tried(ops, RING, { bodies: ["Cube"], count: 3 }))).toContain("/axis");
    expect(message(tried(ops, RING, { bodies: ["Cube"], axis: { edge: { step: "nothing", role: "x" } }, count: 3 }))).toContain("/axis/edge");
    expect(ops.entries()).toHaveLength(before);
    // One copy needs no spacing, and a negative one runs the other way.
    run(ops, RECT, { bodies: ["Cube"], dir1: [1, 0, 0], count1: 1, spacing1: 0 });
    run(ops, RECT, { bodies: ["Cube"], dir1: [1, 0, 0], count1: 2, spacing1: -20 });
    expect(offsets(ops)).toEqual([[expect.closeTo(-20, 6), expect.closeTo(0, 6)]]);
  });
});

describe("a pattern's copies", () => {
  const row = (ops: PilotCadOps, p: P = {}) => run(ops, RECT, { bodies: ["Cube"], dir1: [1, 0, 0], count1: 4, spacing1: 10 * 2, ...p });
  const placed = (ops: PilotCadOps) => bodies(ops).slice(1).map((b) => [b.name, Math.round(b.measures.bbox.min[0])]);

  it("keep their names when one of them is skipped", () => {
    const ops = fresh();
    const r = row(ops);
    const all = [["Cube (2)", 20], ["Cube (3)", 40], ["Cube (4)", 60]];
    expect(placed(ops)).toEqual(all);
    amended(ops, r.feature, { skip: [3] });
    expect(placed(ops)).toEqual([all[0], all[2]]);
    expectReopens(ops);
    amended(ops, r.feature, { skip: null });
    expect(placed(ops)).toEqual(all);
  });

  it("stay skipped by their place when the other count changes", () => {
    const ops = fresh();
    const r = row(ops, { count1: 2, dir2: [0, 1, 0], count2: 3, spacing2: 20, skip: [6, 3, 6] });
    expect(ops.foldedSteps().find((s) => s.stepId === r.feature)!.params["skip"]).toEqual([[[0, 0, 2]], [[0, 1, 2]]]);
    expect(offsets(ops).map((o) => o.map(Math.round))).toEqual([[0, 20], [20, 0], [20, 20]]);
    amended(ops, r.feature, { count2: 4 });
    expect(offsets(ops).map((o) => o.map(Math.round))).toEqual([[0, 20], [0, 60], [20, 0], [20, 20], [20, 60]]);
  });

  it("take the names they are given, which stay theirs in a larger grid", () => {
    const ops = fresh();
    const r = row(ops, { count1: 2, dir2: [0, 1, 0], count2: 2, spacing2: 20, body_names: ["", "Right", "Corner"] });
    expect(names(ops)).toEqual(["Cube", "Cube (2)", "Right", "Corner"]);
    amended(ops, r.feature, { count2: 3 });
    expect(at(ops, "Right").map(Math.round)).toEqual([20, 0, 0]);
    expect(at(ops, "Corner").map(Math.round)).toEqual([20, 20, 0]);
    expect(bodies(ops)).toHaveLength(6);
    expectReopens(ops);
  });

  it("keep their names when an amend leaves fewer copies or bodies", () => {
    const ops = fresh();
    cube(ops, { name: "Two", corner: [0, 100, 0] });
    const r = run(ops, RECT, { bodies: ["Cube", "Two"], dir1: [1, 0, 0], count1: 3, spacing1: 20, body_names: ["A", "B", "C", "D"] });
    amended(ops, r.feature, { count1: 2 });
    expect(names(ops)).toEqual(["Cube", "Two", "A", "C"]);
    expect(at(ops, "C").map(Math.round)).toEqual([20, 100, 0]);
    amended(ops, r.feature, { bodies: ["Two"] });
    expect(names(ops)).toEqual(["Cube", "Two", "C"]);
    expect(message(ops.amend(r.feature, { body_names: ["C", "E"] }, meta(ops, "too many")))).toContain("at most 1 names");
    expectReopens(ops);
  });

  it("keep their names when a parameter changes how many there are", () => {
    const ops = fresh();
    run(ops, "parameters.add", { name: "n", expression: "3", unit: "" });
    const r = row(ops, { count1: 2, dir2: [0, 1, 0], count2: "n", spacing2: 20, body_names: ["a12", "a13", "a21", "a22", "a23"] });
    const places = () => Object.fromEntries(bodies(ops).filter((b) => b.name.startsWith("a")).map((b) => [b.name, b.measures.bbox.min.slice(0, 2).map(Math.round)]));
    const all = { a12: [0, 20], a13: [0, 40], a21: [20, 0], a22: [20, 20], a23: [20, 40] };
    const { a13: _a, a23: _b, ...two } = all;
    void _a, void _b;
    for (const [n, want, count] of [["2", two, 4], ["4", all, 8], ["3", all, 6]] as const) {
      run(ops, "parameters.change", { changes: { n } });
      expect(stepOf(ops, r.feature).status).toBe("ok");
      expect(places()).toEqual(want);
      expect(bodies(ops)).toHaveLength(count);
      expectReopens(ops);
    }
    // An amend of something else, with fewer copies than names, leaves the names for when the copies are back.
    run(ops, "parameters.change", { changes: { n: "2" } });
    amended(ops, r.feature, { spacing1: 30 });
    run(ops, "parameters.change", { changes: { n: "4" } });
    amended(ops, r.feature, { count1: 3 });
    expect(places()).toEqual({ a12: [0, 20], a13: [0, 40], a21: [30, 0], a22: [30, 20], a23: [30, 40] });
    expectReopens(ops);
  });

  it("follow their body, and a reference to one keeps its copy when the count changes", () => {
    const ops = fresh();
    const r = row(ops);
    const roles = stepOf(ops, r.feature).topology!.faces.map((f) => f.role);
    expect(new Set(roles).size).toBe(18);
    const third = roles.find((x) => x === `${r.feature}~3:+z`)!;
    expect(third).toBeDefined();
    must(ops.sketch.create({ plane: { face: { step: r.feature, role: third } } }, meta(ops, "on the third")));
    must(ops.execute("sketch.project", { refs: [{ face: { step: r.feature, role: third } }] }, meta(ops, "its outline")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 5, operation: "join", targets: ["Cube (3)"] }, meta(ops, "raise it")));
    const tall = () => bodies(ops).filter((b) => b.measures.bbox.max[2] > 12).map((b) => Math.round(b.measures.bbox.min[0]));
    expect(tall()).toEqual([40]);
    amended(ops, r.feature, { count1: 6 });
    expect(tall()).toEqual([40]);
    amended(ops, r.feature, { count1: 3 });
    expect(tall()).toEqual([40]);
    // Without the copy the reference asks, and it answers itself when the copy is back.
    amended(ops, r.feature, { count1: 2 });
    expect(ops.getState().conflicts).not.toHaveLength(0);
    expect(tall()).toEqual([]);
    amended(ops, r.feature, { count1: 5 });
    expect(ops.getState().conflicts).toHaveLength(0);
    expect(tall()).toEqual([40]);
    amended(ops, ops.getState().steps[0]!.stepId, { width: 16, name: "Block" });
    expect(bodies(ops).every((b) => Math.abs(b.measures.bbox.max[1] - 16) < 1e-6)).toBe(true);
    expectReopens(ops);
  });

  it("are bodies later steps name, combine, move and take away", () => {
    const ops = fresh();
    const r = row(ops);
    run(ops, "solid.move", { bodies: ["Cube (4)"], translate: [0, 50, 0] });
    expectClose(at(ops, "Cube (4)"), [60, 50, 0]);
    run(ops, "solid.remove", { bodies: ["Cube (2)"] });
    expect(names(ops)).toEqual(["Cube", "Cube (3)", "Cube (4)"]);
    amended(ops, r.feature, { spacing1: 30 });
    expectClose(at(ops, "Cube (4)"), [90, 50, 0]);
    run(ops, RECT, { bodies: ["Cube (3)"], dir1: [0, 0, 1], count1: 2, spacing1: 20 });
    expect(names(ops)).toContain("Cube (3) (2)");
    const fillet = must(ops.solid.fillet({ edges: [{ step: r.feature, role: stepOf(ops, r.feature).topology!.edges.find((e) => e.role.startsWith(`${r.feature}~3:`))!.role }], radius: 2 }, meta(ops, "round one edge")));
    expect(fillet.changed_bodies).toEqual(["Cube (3)", "Cube (3) (2)"].slice(0, 1));
    expectReopens(ops);
  });

  it("of several bodies stay those bodies' when one is taken out of the list", () => {
    const ops = fresh();
    cube(ops, { name: "Pin", corner: [0, 30, 0], height: 40 });
    const r = row(ops, { bodies: ["Cube", "Pin"], count1: 3 });
    expect(names(ops)).toEqual(["Cube", "Pin", "Cube (2)", "Cube (3)", "Pin (2)", "Pin (3)"]);
    run(ops, "solid.move", { bodies: ["Pin (3)"], translate: [0, 0, 100] });
    amended(ops, r.feature, { bodies: ["Pin"] });
    expect(names(ops)).toEqual(["Cube", "Pin", "Pin (2)", "Pin (3)"]);
    expect(at(ops, "Pin (3)")[2]).toBeCloseTo(100, 6);
    amended(ops, r.feature, { bodies: ["Pin", "Cube"] });
    expect(at(ops, "Pin (3)")[2]).toBeCloseTo(100, 6);
    expect(at(ops, "Cube (3)")[2]).toBeCloseTo(0, 6);
    expectReopens(ops);
  });
});

describe("a pattern that joins", () => {
  it("makes one body of the copies that touch, and leaves the others apart", () => {
    const ops = fresh();
    const r = run(ops, RECT, { bodies: ["Cube"], dir1: [1, 0, 0], count1: 3, spacing1: 10, join: true });
    expect(names(ops)).toEqual(["Cube"]);
    expect(volume(ops)).toBeCloseTo(3000, 3);
    expect(r.changed_bodies).toEqual(["Cube"]);
    // Two joined to the original, a gap, then two joined to each other.
    amended(ops, r.feature, { distance1: "count_list", spacing_list1: [10, 30], count1: 4 });
    expect(bodies(ops).map((b) => [b.name, Math.round(b.measures.volume_mm3!)])).toEqual([["Cube", 2000], ["Cube (3)", 2000]]);
    expectReopens(ops);
  });

  it("keeps the threads of every body it joins", () => {
    const ops = new PilotCadOps(kernel, solver);
    for (const [name, x] of [["A", 0], ["B", 20]] as const) {
      run(ops, "solid.box", { length: 20, width: 20, height: 10, corner: [x, 0, 0], name });
      run(ops, "solid.hole", { position: [x + 10, 10, 10], direction: [0, 0, -1], thread: "M6x1", targets: [name] });
    }
    run(ops, "solid.pattern.rectangular", { bodies: ["A", "B"], dir1: [1, 0, 0], count1: 2, spacing1: 40, join: true });
    expect(ops.getState().bodies.map((b) => b.name)).toEqual(["A"]);
    expect(ops.getState().threads!.map((t) => [t.body, Math.round(t.axis_point[0])]).sort()).toEqual([["A", 10], ["A", 30], ["A", 50], ["A", 70]]);
  });

  it("refuses to join copies of a surface body, given as a body or as a feature", () => {
    const ops = fresh();
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "sketch")));
    must(ops.sketch.line({ points: [[0, 30], [20, 30]] }, meta(ops, "a line")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const wall = must(ops.surface.extrude({ curves: ["l1"], distance: 10, name: "Wall" }, meta(ops, "a sheet")));
    for (const what of [{ bodies: ["Wall"] }, { features: [wall.feature] }]) {
      expect(message(tried(ops, RECT, { ...what, dir1: [1, 0, 0], count1: 2, spacing1: 10, join: true }))).toContain("Wall is a surface body, and a join needs solids");
    }
  });

  it("joins the copies when an amend turns joining on", () => {
    const ops = fresh();
    const r = run(ops, RECT, { bodies: ["Cube"], dir1: [1, 0, 0], count1: 3, spacing1: 20 });
    expect(bodies(ops)).toHaveLength(3);
    const on = ops.amend(r.feature, { join: true }, meta(ops, "join them"));
    expect(message(on)).toBe("it landed");
    expect(names(ops)).toEqual(["Cube", "Cube (2)", "Cube (3)"]);
  });
});

describe("where a pattern's axis and copies are read", () => {
  it("turns about an edge, a round face and a given line, and follows them", () => {
    const ops = fresh({ corner: [20, 0, 0] });
    const post = run(ops, "solid.cylinder", { base: [50, 0, 0], axis: "Z", radius: 3, height: 10, name: "Post" });
    const round = stepOf(ops, post.feature).topology!.faces.find((f) => Math.abs(f.normal[2]) < 0.5)!.role;
    const r = run(ops, RING, { bodies: ["Cube"], axis: { face: { step: post.feature, role: round } }, count: 2 });
    expectClose(at(ops, "Cube (2)"), [70, -10, 0]);
    amended(ops, post.feature, { base: [60, 0, 0] });
    expectClose(at(ops, "Cube (2)"), [90, -10, 0]);
    amended(ops, r.feature, { axis: { origin: [40, 0, 0], dir: [0, 0, 1] } });
    expectClose(at(ops, "Cube (2)"), [50, -10, 0]);
    const edge = stepOf(ops, ops.getState().steps[0]!.stepId).topology!.edges.find((e) => e.midpoint[2] === 5 && e.midpoint[0] > 29 && e.midpoint[1] < 1)!.role;
    amended(ops, r.feature, { axis: { edge: { step: ops.getState().steps[0]!.stepId, role: edge } } });
    expectClose(at(ops, "Cube (2)"), [30, -10, 0]);
    expectReopens(ops);
  });

  // Value: protects=an axis given as X or Y turns the copies about that axis of the design; fails_when=the two are swapped or
  // read as Z; why_new=the other rings name Z only; seam=none; no_claim=none beyond protects.
  it("turns about X and about Y by name", () => {
    const corners = ["X", "Y"].map((axis) => {
      const ops = fresh({ corner: [20, 0, 0] });
      run(ops, RING, { bodies: ["Cube"], axis, count: 2 });
      return at(ops, "Cube (2)");
    });
    expectClose(corners[0]!, [20, -10, -10]);
    expectClose(corners[1]!, [-30, 0, -10]);
  });

  // Value: protects=a ring turns about a line of a sketch, follows the line when the sketch changes, and names what is wrong
  // with an axis that is no line there; fails_when=the line is read in the wrong place, is not read again after a change, or
  // a circle or a later sketch is taken; why_new=the test above turns about an edge, a round face and a given axis only;
  // seam=none; no_claim=a click on the line in the view (ui-solid-pattern.test.ts).
  it("turns about a line of a sketch and follows it, and refuses what is no line or comes later", () => {
    const ops = fresh({ corner: [20, 0, 0] });
    const drawn = (id: string, p: P) => {
      const sketch = run(ops, "sketch.create", { plane: "XZ" }).feature!;
      const made = run(ops, id, p);
      run(ops, "sketch.finish", {});
      return { sketch, step: made.feature!, curve: made.created!.curves![0]! };
    };
    // On XZ a sketch's second coordinate is Z: the line stands upright at x = 40.
    const line = drawn("sketch.line", { points: [[40, 0], [40, 10]] }), circle = drawn("sketch.circle.center", { center: [0, 0], radius: 2 });
    const ring = run(ops, RING, { bodies: ["Cube"], axis: { sketch: line.sketch, curve: line.curve }, count: 2 }).feature!;
    expectClose(at(ops, "Cube (2)"), [50, -10, 0]);
    amended(ops, line.step, { points: [[45, 0], [45, 10]] });
    expectClose(at(ops, "Cube (2)"), [60, -10, 0]);
    expectReopens(ops);

    const later = drawn("sketch.line", { points: [[0, 0], [0, 10]] });
    const before = ops.getState().revision;
    for (const [axis, words] of [
      [{ sketch: circle.sketch, curve: circle.curve }, `a line of sketch ${circle.sketch}`],
      [{ sketch: line.sketch, curve: "nope" }, `a line of sketch ${line.sketch}`],
      [{ sketch: "nope", curve: line.curve }, "/axis/sketch"],
    ] as [P, string][]) expect(message(tried(ops, RING, { bodies: ["Cube"], axis, count: 2 })), words).toContain(words);
    expect(message(ops.amend(ring, { axis: { sketch: later.sketch, curve: later.curve } }, meta(ops, "a later line")))).toContain(`a sketch before step ${ring}`);
    expect(ops.getState().revision).toBe(before);
  });

  it("puts a copy in the component of its body and moves with the component it was made in", () => {
    const ops = new PilotCadOps(kernel, solver);
    const part = must(ops.execute("component.create", { name: "Arm", activate: true }, meta(ops, "a part")));
    cube(ops);
    const r = run(ops, RECT, { bodies: ["Cube"], dir1: [1, 0, 0], count1: 3, spacing1: 20 });
    expect(bodies(ops).map((b) => b.component)).toEqual([part.feature, part.feature, part.feature]);
    must(ops.execute("component.activate", { component: "root" }, meta(ops, "the design")));
    const outer = run(ops, RECT, { bodies: ["Cube (3)"], dir1: [0, 1, 0], count1: 2, spacing1: 20 });
    expect(bodies(ops).at(-1)).toMatchObject({ name: "Cube (3) (2)", component: part.feature });
    expect(stepOf(ops, outer.feature).status).toBe("ok");
    must(ops.execute("component.move_bodies", { bodies: ["Cube (2)"], component: "root" }, meta(ops, "out of the part")));
    expect(bodies(ops).find((b) => b.name === "Cube (2)")!.component).toBeUndefined();
    amended(ops, r.feature, { count1: 4 });
    expect(bodies(ops).find((b) => b.name === "Cube (2)")!.component).toBeUndefined();
    expectReopens(ops);
  });
});

describe("a pattern in a component", () => {
  /** A part holding a cube and its two copies, and what `more` does before it is copied. */
  function part(p: P = {}): { ops: PilotCadOps; part: string; pattern: string } {
    const ops = new PilotCadOps(kernel, solver);
    const part = run(ops, "component.create", { name: "Arm", activate: true }).feature;
    cube(ops);
    const pattern = run(ops, RECT, { bodies: ["Cube"], dir1: [1, 0, 0], count1: 3, spacing1: 20, ...p }).feature;
    return { ops, part, pattern };
  }
  const inPart = (ops: PilotCadOps, component: string | undefined) => bodies(ops).filter((b) => b.component === component);
  const boxOf = (b: { measures: { bbox: { min: readonly number[]; max: readonly number[] } } }) => [...b.measures.bbox.min, ...b.measures.bbox.max].map((x) => Math.round(x * 1e6) / 1e6 + 0);

  it("is copied with it by Paste New, the names it gave its copies made free ones", () => {
    const { ops, part: arm, pattern } = part({ body_names: ["Left"] });
    run(ops, "solid.move", { bodies: ["Cube (2)"], translate: [0, 0, 7] });
    run(ops, "solid.combine", { target: "Cube", tools: ["Left"], operation: "join" });
    run(ops, "component.activate", { component: "root" });
    const copy = run(ops, "component.paste_new", { component: arm }) as OpResult & { feature: string };
    expect(inPart(ops, copy.feature).map(boxOf)).toEqual(inPart(ops, arm).map(boxOf));
    expect(new Set(names(ops)).size).toBe(names(ops).length);
    // The copy's pattern is its own.
    const own = ops.foldedSteps().filter((s) => s.command === RECT).at(-1)!;
    expect(own.stepId).not.toBe(pattern);
    amended(ops, own.stepId, { count1: 4 });
    expect(inPart(ops, copy.feature)).toHaveLength(inPart(ops, arm).length + 1);
    expectReopens(ops);
  });

  it("made outside is taken into Paste New as the bodies it left there", () => {
    const { ops, part: arm } = part();
    run(ops, "component.activate", { component: "root" });
    run(ops, RECT, { bodies: ["Cube"], dir1: [0, 1, 0], count1: 2, spacing1: 30 });
    expect(inPart(ops, arm)).toHaveLength(4);
    const copy = run(ops, "component.paste_new", { component: arm });
    expect(inPart(ops, copy.feature).map(boxOf).sort()).toEqual(inPart(ops, arm).map(boxOf).sort());
  });

  it("goes with it when the part is mirrored, moved to another part or deleted", () => {
    const { ops, part: arm, pattern } = part();
    run(ops, "component.activate", { component: "root" });
    const twin = run(ops, "component.mirror", { components: ["Arm"], plane: "YZ", as: "opposite_hand" });
    expect(twin.evaluation.status).toBe("ok");
    expect(bodies(ops)).toHaveLength(6);
    amended(ops, pattern, { count1: 2 });
    expect(ops.getState().steps.filter((s) => s.status === "failed").map((s) => s.command)).toEqual(["component.mirror.body"]);
    amended(ops, pattern, { count1: 3 });
    expect(ops.getState().steps.every((s) => s.status === "ok")).toBe(true);
    const other = run(ops, "component.create", { name: "Other" }).feature;
    run(ops, "component.move_features", { features: ["Box1", "Pattern1"], component: other });
    expect(inPart(ops, other)).toHaveLength(3);
    amended(ops, pattern, { count1: 5 });
    expect(inPart(ops, other)).toHaveLength(5);
    expectReopens(ops);
    run(ops, "component.delete", { component: other });
    expect(inPart(ops, other)).toHaveLength(0);
    expectReopens(ops);
  });

  it("turns and steps in the part's own frame when the part moves after it was made", () => {
    const ops = new PilotCadOps(kernel, solver);
    // A part turned a quarter back about Z: the world's X is its own Y.
    const quarter = [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0];
    const arm = run(ops, "component.create", { name: "Arm", activate: true, transform: quarter }).feature;
    cube(ops);
    run(ops, RECT, { bodies: ["Cube"], dir1: [1, 0, 0], count1: 2, spacing1: 20 });
    run(ops, "solid.move", { bodies: ["Cube"], translate: [20, 0, 0], copy: true, name: "Moved" });
    expectClose(at(ops, "Moved"), at(ops, "Cube (2)"));
    expectClose(at(ops, "Cube (2)"), [0, 20, 0]);
    run(ops, "occurrence.move", { occurrence: arm, to: { position: [5, 5, 5] }, move_grounded: true });
    expectClose(at(ops, "Cube (2)"), [0, 20, 0]);
    expectReopens(ops);
  });
});

describe("what a copy takes over from its body", () => {
  it("has its look and its threads, and a look of its own later", () => {
    const ops = fresh();
    run(ops, "solid.hole", { position: [5, 5, 10], direction: [0, 0, -1], thread: "M4x0.7", depth: 6, targets: ["Cube"] });
    run(ops, "appearance.assign", { bodies: ["Cube"], appearance: "ABS - Red" });
    const r = run(ops, RECT, { bodies: ["Cube"], dir1: [1, 0, 0], count1: 3, spacing1: 20 });
    const looks = lookOf(ops);
    expect(new Set(looks).size).toBe(1);
    expect(looks[0]).toContain("ABS - Red");
    expect(volume(ops)).toBeCloseTo(3 * bodies(ops)[0]!.measures.volume_mm3!, 4);
    amended(ops, r.feature, { count1: 4 });
    expect(new Set(lookOf(ops)).size).toBe(1);
    expectReopens(ops);
  });

  it("keeps a requirement on a copy, which says when the copy is gone", () => {
    const ops = fresh();
    const r = run(ops, RECT, { bodies: ["Cube"], dir1: [1, 0, 0], count1: 3, spacing1: 20 });
    must(ops.requirement.clearance({ prose: "room for a tool", a: "Cube (2)", b: "Cube (3)", min_mm: 5 }, meta(ops, "room")));
    const verdict = () => (must(ops.requirement.list({})) as { requirements: { status: string; why?: string }[] }).requirements[0]!;
    expect(verdict().status).toBe("pass");
    amended(ops, r.feature, { count1: 2 });
    expect(verdict()).toMatchObject({ status: "conflict", why: `b: the body step ${r.feature} made is gone` });
    amended(ops, r.feature, { count1: 3, spacing1: 12 });
    expect(verdict().status).toBe("fail");
  });
});

describe("patterns and Split Body", () => {
  const cut = (x: number): P => ({ origin: [x, 0, 0], normal: [1, 0, 0] });
  const each = (ops: PilotCadOps) => Object.fromEntries(bodies(ops).map((b) => [b.name, Math.round(b.measures.volume_mm3!)]));
  const halves = (ops: PilotCadOps): string => run(ops, "solid.split_body", { body: "Cube", plane: cut(5) }).feature!;

  it("copies the pieces of a split body, which follow the cut", () => {
    const ops = fresh(), split = halves(ops);
    run(ops, RECT, { bodies: ["Cube", "Cube (1)"], dir1: [0, 1, 0], count1: 2, spacing1: 20 });
    expect(each(ops)).toEqual({ Cube: 500, "Cube (1)": 500, "Cube (2)": 500, "Cube (1) (2)": 500 });
    amended(ops, split, { plane: cut(7) });
    expect(each(ops)).toEqual({ Cube: 300, "Cube (1)": 700, "Cube (2)": 300, "Cube (1) (2)": 700 });
    // A second plane cuts both pieces again: the copies are of the two that were picked.
    amended(ops, split, { plane: null, trim_planes: [cut(5), { origin: [0, 4, 0], normal: [0, 1, 0] }] });
    expect(Object.values(each(ops)).sort()).toEqual([200, 200, 300, 300, 300, 300]);
    expectReopens(ops);
  });

  it("copies one piece by the step that holds it, but not the split", () => {
    const ops = fresh(), split = halves(ops);
    const piece = ops.getState().steps.find((s) => s.command === "solid.split_piece")!.stepId;
    expect(message(tried(ops, RECT, { features: [split], dir1: [0, 1, 0], count1: 2, spacing1: 20 }))).toContain("`Split1` cannot be patterned yet");
    run(ops, RECT, { features: [piece], dir1: [0, 1, 0], count1: 2, spacing1: 20 });
    expect(each(ops)).toEqual({ Cube: 500, "Cube (1)": 500, "Cube (1) (2)": 500 });
  });

  it("splits a copy, which stays that copy when the count and the pitch change", () => {
    const ops = fresh(), row = run(ops, RECT, { bodies: ["Cube"], dir1: [0, 1, 0], count1: 3, spacing1: 20 }).feature!;
    const split = run(ops, "solid.split_body", { body: "Cube (3)", plane: cut(4) }).feature!;
    const third = () => bodies(ops).filter((b) => b.name.startsWith("Cube (3)")).map((b) => [b.name, Math.round(b.measures.volume_mm3!), Math.round(b.measures.bbox.min[1])]);
    expect(third()).toEqual([["Cube (3)", 600, 40], ["Cube (3) (1)", 400, 40]]);
    amended(ops, row, { spacing1: 30 });
    expect(third()).toEqual([["Cube (3)", 600, 60], ["Cube (3) (1)", 400, 60]]);
    amended(ops, row, { count1: 2 });
    expect(names(ops)).toEqual(["Cube", "Cube (2)"]);
    expect(stepOf(ops, split).status).toBe("failed");
    amended(ops, row, { count1: 4 });
    expect(third()).toEqual([["Cube (3)", 600, 60], ["Cube (3) (1)", 400, 60]]);
    expect(names(ops)).toHaveLength(5);
    expectReopens(ops);
  });

  it("gives a copy of a piece the piece's look and thread", () => {
    const ops = fresh();
    run(ops, "solid.hole", { position: [2, 5, 10], direction: [0, 0, -1], thread: "M2", depth: 6, targets: ["Cube"] });
    run(ops, "appearance.assign", { bodies: ["Cube"], appearance: "ABS - Red" });
    halves(ops);
    run(ops, RECT, { bodies: ["Cube", "Cube (1)"], dir1: [0, 1, 0], count1: 2, spacing1: 20 });
    expect(new Set(lookOf(ops)).size).toBe(1);
    expect(lookOf(ops)[0]).toContain("ABS - Red");
    expect(ops.getState().threads!.map((t) => t.body)).toEqual(["Cube (1)", "Cube (1) (2)"]);
    expectReopens(ops);
  });
});

describe("a pattern's step where a command takes the bodies of steps", () => {
  const each = (ops: PilotCadOps) => bodies(ops).map((b) => [b.name, Math.round(b.measures.volume_mm3!)]);

  it("stands for every copy, however many there are", () => {
    const ops = new PilotCadOps(kernel, solver);
    run(ops, "solid.box", { length: 200, width: 20, height: 5, corner: [-5, -5, -5], name: "Plate" });
    const c = cube(ops).feature!, row = run(ops, RECT, { bodies: ["Cube"], dir1: [1, 0, 0], count1: 3, spacing1: 20 }).feature!;
    const joined = run(ops, "solid.combine", { target: "Plate", tool_features: [row] });
    expect(joined).toMatchObject({ warnings: [], taken: [{ feature: row, bodies: ["Cube (2)", "Cube (3)"] }] });
    expect(each(ops)).toEqual([["Plate", 22000], ["Cube", 1000]]);
    amended(ops, row, { count1: 5 });
    expect(each(ops)).toEqual([["Plate", 24000], ["Cube", 1000]]);
    amended(ops, joined.feature!, { tool_features: [c, row] });
    expect(each(ops)).toEqual([["Plate", 25000]]);
    amended(ops, row, { count1: 3, skip: [2] });
    expect(each(ops)).toEqual([["Plate", 22000]]);
    expectReopens(ops);
  });

  it("moves and cuts the copies, and a pattern repeats such a cut", () => {
    const ops = fresh(), row = run(ops, RECT, { bodies: ["Cube"], dir1: [1, 0, 0], count1: 3, spacing1: 20 }).feature!;
    run(ops, "solid.move", { body_features: [row], translate: [0, 50, 0] });
    amended(ops, row, { count1: 4 });
    expect(bodies(ops).map((b) => b.measures.bbox.min[1]!)).toEqual([0, 50, 50, 50].map((y) => expect.closeTo(y, 6)));
    const sketch = run(ops, "sketch.create", { plane: "XY" }).feature!;
    run(ops, "sketch.rectangle.two_point", { p0: [-5, 53], p1: [100, 56] });
    run(ops, "sketch.finish", {});
    const slot = run(ops, "solid.extrude", { sketch, distance: 3, operation: "cut", target_features: [row] }).feature!;
    run(ops, RECT, { features: [slot], dir1: [0, 0, 1], count1: 2, spacing1: 6 });
    expect(each(ops)).toEqual([["Cube", 1000], ["Cube (2)", 820], ["Cube (3)", 820], ["Cube (4)", 820]]);
    amended(ops, row, { count1: 5 });
    expect(each(ops)).toEqual([["Cube", 1000], ["Cube (2)", 820], ["Cube (3)", 820], ["Cube (4)", 820], ["Cube (5)", 820]]);
    expectReopens(ops);
  });
});
