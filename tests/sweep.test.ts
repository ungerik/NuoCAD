// solid.sweep (upstream crates/engine/src/cmd/features.rs sweep and crates/doc/src/eval.rs FeatureKind::Sweep at
// b01cd9515700fedc2f2bc2051b472dc93859d65e), step W9 of docs/plans/2026-12-18-3d-sketches.md: a sketch's profiles swept
// along planar curves and 3D wires, called through PilotCadOps as an agent would. Oracle values are upstream's tests'
// (crates/engine/tests/unit/cmd/sweep_options_tests.rs, sketch_3d_frame_tests.rs).

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import type { Result } from "../src/ops/errors.js";
import { box, expectClose, kernel, meta, must, solver } from "./support.js";

const measured = (ops: PilotCadOps, body: string) => must(ops.inspect.measure({ body })).bodies[0]!.measures;
const rel = (a: number, b: number) => Math.abs(a - b) / Math.abs(b);

/** A refusal whose error says `what`, the design left as it was. */
function no<T>(r: Result<T>, what: string): void {
  expect(r.ok).toBe(false);
  if (!r.ok) {
    expect(JSON.stringify(r.error)).toContain(what);
    expect(r.error.sideEffects).toBe("none");
  }
}

/** The XZ plane with its y up world Z (upstream's XZ sketch has y down Z; the oracles are in world terms). */
const XZ_UP = { origin: [0, 0, 0], x_dir: [1, 0, 0], y_dir: [0, 0, 1] };

/** Upstream sweep_options_tests.rs setup: a circle C (radius 10, curve c) and a square Q (side 10) on XY, and a path P,
 *  a line 40 up the Z axis. Returns the square's curve ids and the path line's id. */
function setup(ops: PilotCadOps): { square: string[]; up: string } {
  must(ops.sketch.create({ plane: "XY", name: "C" }, meta(ops, "the circle's sketch")));
  must(ops.sketch.circleCenter({ center: [0, 0], radius: 10 }, meta(ops, "a circle")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  must(ops.sketch.create({ plane: "XY", name: "Q" }, meta(ops, "the square's sketch")));
  const q = must(ops.sketch.line({ points: [[-5, -5], [5, -5], [5, 5], [-5, 5]], closed: true }, meta(ops, "a square")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  must(ops.sketch.create({ plane: XZ_UP, name: "P" }, meta(ops, "the path's sketch")));
  const up = must(ops.sketch.line({ points: [[0, 0], [0, 40]] }, meta(ops, "up the Z axis")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  return { square: q.created!.curves!, up: up.created!.curves![0]! };
}

describe("solid.sweep along planar curves", () => {
  it("a circle and a square swept up a line (sweep_options_tests.rs): 4000π and 4000, faces named after the curves", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { square, up } = setup(ops);
    must(ops.solid.sweep({ sketch: "C", path_sketch: "P", path: [up], name: "Rod" }, meta(ops, "a rod")));
    expect(rel(measured(ops, "Rod").volume_mm3!, 4000 * Math.PI)).toBeLessThan(1e-6);
    const r = must(ops.solid.sweep({ sketch: "Q", path_sketch: "P", path: up, name: "Bar" }, meta(ops, "a bar")));
    const m = measured(ops, "Bar");
    expect(rel(m.volume_mm3!, 4000)).toBeLessThan(1e-9);
    expectClose(m.bbox.min, [-5, -5, 0], 1e-7);
    expectClose(m.bbox.max, [5, 5, 40], 1e-7);
    expect(r.faces!.map((f) => f.role).sort()).toEqual(["end", "start", ...square.map((c) => `side:${c}`)].sort());
    // Sketches are recorded by their step ids: a rename keeps the sweep.
    const ids = ops.getState().steps.filter((s) => s.command === "sketch.create").map((s) => s.stepId);
    expect(ops.entries().at(-1)!.entry).toMatchObject({ params: { sketch: ids[1], path_sketch: ids[2], path: [up] } });
  });

  it("parallel along a leaning line keeps the ends level, and a direction changes nothing on a straight path (sweep_options_tests.rs orientations)", () => {
    const ops = new PilotCadOps(kernel, solver);
    setup(ops);
    must(ops.sketch.create({ plane: XZ_UP, name: "Lean" }, meta(ops, "a leaning path")));
    const lean = must(ops.sketch.line({ points: [[0, 0], [20, 40]] }, meta(ops, "leaning out")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const id = lean.created!.curves![0]!;
    must(ops.solid.sweep({ sketch: "Q", path_sketch: "Lean", path: [id], orientation: "parallel", name: "Sheared" }, meta(ops, "a sheared prism")));
    const m = measured(ops, "Sheared");
    expect(rel(m.volume_mm3!, 4000)).toBeLessThan(2e-3);
    expect(Math.abs(m.bbox.min[2])).toBeLessThan(1e-6);
    expect(Math.abs(m.bbox.max[2] - 40)).toBeLessThan(1e-6);
    must(ops.solid.sweep({ sketch: "Q", path_sketch: "Lean", path: [id], orientation: [0, 1, 0], name: "Directed" }, meta(ops, "a directed sweep")));
    const d = measured(ops, "Directed");
    expect(rel(d.volume_mm3!, 4000)).toBeLessThan(2e-3);
    expect(d.bbox.max[1]).toBeLessThanOrEqual(5 + 1e-6);
    expect(d.bbox.min[1]).toBeGreaterThanOrEqual(-5 - 1e-6);
    // Upstream's spellings: any case, {x, y, z} and {direction}.
    must(ops.solid.sweep({ sketch: "Q", path_sketch: "Lean", path: [id], orientation: "Parallel" as "parallel", name: "Again" }, meta(ops, "again")));
    expect(ops.entries().at(-1)!.entry).toMatchObject({ params: { orientation: "parallel" } });
    must(ops.solid.sweep({ sketch: "Q", path_sketch: "Lean", path: [id], orientation: { direction: [0, 2, 0] }, name: "Again2" }, meta(ops, "again")));
    expect(ops.entries().at(-1)!.entry).toMatchObject({ params: { orientation: [0, 2, 0] } });
  });

  it("a path across two sketches (sweep_options_tests.rs sweep_path_across_sketches): 60·100π", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { up } = setup(ops);
    must(ops.sketch.create({ plane: { origin: [0, 0, 0], x_dir: [0, 1, 0], y_dir: [0, 0, 1] }, name: "S2" }, meta(ops, "a second path sketch, on YZ")));
    const seg = must(ops.sketch.line({ points: [[0, 40], [0, 60]] }, meta(ops, "on up to 60")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.sweep({ sketch: "C", path_sketch: "P", path: [{ sketch: "S2", curve: seg.created!.curves![0]! }, up], name: "Across" }, meta(ops, "across both")));
    expect(rel(measured(ops, "Across").volume_mm3!, 60 * 100 * Math.PI)).toBeLessThan(2e-3);
  });

  it("round a closed rounded rectangle from where the profile is (sweep_options_tests.rs #3345): 12·(88 + 48 + 16π)", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY", name: "Path" }, meta(ops, "the closed path")));
    const ids: string[] = [];
    const line = (a: [number, number], b: [number, number]) => ids.push(must(ops.sketch.line({ points: [a, b], infer: false }, meta(ops, "a side"))).created!.curves![0]!);
    const arc = (c: [number, number], s: [number, number], e: [number, number]) => ids.push(must(ops.sketch.arcCenterPoint({ center: c, start: s, end: e }, meta(ops, "a corner"))).created!.curves![0]!);
    line([-22, -20], [22, -20]);
    arc([22, -12], [22, -20], [30, -12]);
    line([30, -12], [30, 12]);
    arc([22, 12], [30, 12], [22, 20]);
    line([22, 20], [-22, 20]);
    arc([-22, 12], [-22, 20], [-30, 12]);
    line([-30, 12], [-30, -12]);
    arc([-22, -12], [-30, -12], [-22, -20]);
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.sketch.create({ plane: { origin: [0, -20, 0], x_dir: [0, 1, 0], y_dir: [0, 0, 1] }, name: "Prof" }, meta(ops, "square to the first side, at its middle")));
    must(ops.sketch.rectangleCenter({ center: [0, 0], corner: [2, 1.5] }, meta(ops, "a 4 × 3 profile")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.sweep({ sketch: "Prof", path_sketch: "Path", path: ids, name: "Tube" }, meta(ops, "round the loop")));
    const m = measured(ops, "Tube");
    expect(rel(m.volume_mm3!, 12 * (2 * 44 + 2 * 24 + 4 * (Math.PI / 2) * 8))).toBeLessThan(1e-3);
    expectClose(m.bbox.min.slice(0, 2), [-32, -22], 0.08);
    expectClose(m.bbox.max.slice(0, 2), [32, 22], 0.08);
  });

  it("cuts a groove into a plate, turned into a rib by an amend of its operation, and back by undo", () => {
    const ops = new PilotCadOps(kernel, solver);
    box(ops, { p1: [40, 20], distance: 10, name: "Plate" });
    must(ops.sketch.create({ plane: "YZ", name: "Section" }, meta(ops, "the groove's section")));
    must(ops.sketch.circleCenter({ center: [10, 10], radius: 2 }, meta(ops, "on the top edge's middle")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.sketch.create({ plane: { origin: [0, 0, 10], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }, name: "Path" }, meta(ops, "the groove's line")));
    const l = must(ops.sketch.line({ points: [[0, 10], [40, 10]] }, meta(ops, "along the top")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const before = measured(ops, "Plate").volume_mm3!;
    const r = must(ops.solid.sweep({ sketch: "Section", path_sketch: "Path", path: [l.created!.curves![0]!], operation: "cut" }, meta(ops, "a groove")));
    expect(rel(before - measured(ops, "Plate").volume_mm3!, 2 * Math.PI * 40)).toBeLessThan(1e-6);
    must(ops.amend(r.feature!, { operation: "join" }, meta(ops, "a rib instead")));
    expect(rel(measured(ops, "Plate").volume_mm3! - before, 2 * Math.PI * 40)).toBeLessThan(1e-6);
    must(ops.undo(meta(ops, "back to the groove")));
    expect(rel(before - measured(ops, "Plate").volume_mm3!, 2 * Math.PI * 40)).toBeLessThan(1e-6);
  });

  it("refuses what upstream refuses and what is not ported, leaving the design as it was", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { up } = setup(ops);
    const count = ops.entries().length;
    const sweep = (extra: Record<string, unknown>) => ops.execute("solid.sweep", { sketch: "Q", path_sketch: "P", path: [up], ...extra }, meta(ops, "a bad sweep"));
    for (const [extra, what] of [
      [{ orientation: "sideways" }, "perpendicular, parallel or a direction"],
      [{ orientation: [0, 0, 0] }, "must not be zero"],
      [{ orientation: [1e308, 0, 0] }, "perpendicular, parallel or a direction"],
      [{ orientation: {} }, "perpendicular, parallel or a direction"],
      [{ orientation: 7 }, "perpendicular, parallel or a direction"],
      [{ orientation: [0, 0, 1] }, "runs along the orientation direction"],
      [{ path: [] }, "the path needs 1…1000 curves"],
      [{ path: ["nope"] }, "unknown path curve `nope`"],
      [{ path: [{ sketch: "P" }] }, "a curve id or {sketch, curve}"],
      [{ path: [up, up] }, "each curve once"],
      [{ twist: 90 }, "twist along the path is not ported"],
      [{ scale: 0.5 }, "end scale is not ported"],
      [{ rails: [] }, "guide rails are not ported"],
      [{ face: [0, 0, 0] }, "face is not ported"],
      [{ path_body: "B" }, "body's edges is not ported"],
      [{ operation: "cut" }, "no body to cut"],
    ] as [Record<string, unknown>, string][]) {
      no(sweep(extra), what);
    }
    expect(ops.entries().length).toBe(count);
  });
});

describe("solid.sweep along 3D wires", () => {
  it("a circle at a 3D line's start (sketch_3d_frame_tests.rs:321): 40π about the line's middle", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create3d({ name: "Route" }, meta(ops, "a 3D sketch")));
    const w = must(ops.sketch.line3d({ points: [[17, 32, 45], [17, 32, 55]] }, meta(ops, "up")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.sketch.create({ plane: { origin: [0, 0, 45], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }, name: "Profile" }, meta(ops, "the profile's plane")));
    must(ops.sketch.circleCenter({ center: [17, 32], radius: 2 }, meta(ops, "a circle at the start")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.sweep({ sketch: "Profile", path_sketch: "Route", path: [w.created!.wires![0]!] }, meta(ops, "a rod")));
    const m = measured(ops, "Body1");
    expect(Math.abs(m.volume_mm3! - 40 * Math.PI)).toBeLessThan(0.05);
    expectClose(m.center_of_mass!, [17, 32, 50], 1e-6);
  });
});
