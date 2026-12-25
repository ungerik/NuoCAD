// solid.pipe (upstream crates/engine/src/cmd/features.rs pipe and crates/doc/src/eval.rs at
// b01cd9515700fedc2f2bc2051b472dc93859d65e), step W9 of docs/plans/2026-12-18-3d-sketches.md: a round pipe along planar
// curves and 3D wires, called through PilotCadOps as an agent would. Oracle values are upstream's tests' (sketch_ux_tests.rs,
// tests.rs, sketch_3d_frame_tests.rs).

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import { pieceLength } from "../src/kernel/spacePath.js";
import { pathCurves } from "../src/ops/spacePath.js";
import { placeWire, type SketchWire } from "../src/sketch/wire.js";
import type { SketchModel } from "../src/sketch/model.js";
import { controlBeziers, fitBeziers } from "../src/sketch/wireGeom.js";
import type { Vec3 } from "../src/geom/types.js";
import { box, expectClose, kernel, meta, must, refused, solver } from "./support.js";

const measured = (ops: PilotCadOps, body: string) => must(ops.inspect.measure({ body })).bodies[0]!.measures;
const rel = (a: number, b: number) => Math.abs(a - b) / Math.abs(b);

function sketch3d(ops: PilotCadOps, draw: () => void): string {
  const s = must(ops.sketch.create3d({ name: "Route" }, meta(ops, "a 3D sketch")));
  draw();
  must(ops.sketch.finish({}, meta(ops, "done")));
  return s.feature!;
}

describe("solid.pipe along planar curves", () => {
  it("a hollow pipe along a line on a placed plane (sketch_ux_tests.rs:1621): 800π, its centre and its box", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: { origin: [12, 23, 34], x_dir: [0, 1, 0], y_dir: [0, 0, 1] }, name: "Path" }, meta(ops, "the path's plane")));
    const l = must(ops.sketch.line({ points: [[10, 20], [40, 60]] }, meta(ops, "the path")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const r = must(ops.solid.pipe({ path_sketch: "Path", path: [l.created!.curves![0]!], diameter: 10, wall: 2 }, meta(ops, "a tube")));
    const m = measured(ops, "Body1");
    expect(Math.abs(m.volume_mm3! - 800 * Math.PI)).toBeLessThan(1e-5);
    expectClose(m.center_of_mass!, [12, 48, 74], 1e-7);
    expectClose(m.bbox.min, [7, 29, 51], 1e-7);
    expectClose(m.bbox.max, [17, 67, 97], 1e-7);
    expect(r.faces!.map((f) => f.role).sort()).toEqual(["end", "inner", "side", "start"]);
    // The path's sketch is recorded by its step id: a rename keeps the pipe.
    expect(JSON.stringify(ops.entries().at(-1))).toContain(`"path_sketch":"${ops.getState().steps.find((s) => s.command === "sketch.create")!.stepId}"`);
  });

  it("a pipe round a line, a tangent arc and a line (tests.rs:5114): π·3·(60 + 5π)", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY", name: "Path" }, meta(ops, "the path")));
    const l1 = must(ops.sketch.line({ points: [[0, 0], [30, 0]] }, meta(ops, "in")));
    const a = must(ops.sketch.arcCenterPoint({ center: [30, 10], start: [30, 0], end: [40, 10] }, meta(ops, "the bend")));
    const l2 = must(ops.sketch.line({ points: [[40, 10], [40, 40]] }, meta(ops, "out")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const ids = [l1, a, l2].map((x) => x.created!.curves![0]!);
    must(ops.solid.pipe({ path_sketch: "Path", path: ids, diameter: 4, wall: 1 }, meta(ops, "a bent tube")));
    expect(rel(measured(ops, "Body1").volume_mm3!, Math.PI * 3 * (60 + 5 * Math.PI))).toBeLessThan(2e-3);
    // Listed out of order, the curves chain as drawn all the same.
    must(ops.solid.pipe({ path_sketch: "Path", path: [ids[2]!, ids[0]!, ids[1]!], diameter: 2 }, meta(ops, "a thin rod")));
    expect(rel(measured(ops, "Body2").volume_mm3!, Math.PI * (60 + 5 * Math.PI))).toBeLessThan(2e-3);
  });

  it("cuts a half-round groove where the path runs on a plate's face (tests.rs:935): π·2·40 removed", () => {
    const ops = new PilotCadOps(kernel, solver);
    box(ops, { p1: [40, 20], distance: 10, name: "Plate" });
    must(ops.sketch.create({ plane: "XY", name: "Groove" }, meta(ops, "the groove's line")));
    const l = must(ops.sketch.line({ points: [[-5, 10], [45, 10]] }, meta(ops, "across")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.pipe({ path_sketch: "Groove", path: [l.created!.curves![0]!], diameter: 4, operation: "cut" }, meta(ops, "a groove")));
    expect(rel(8000 - measured(ops, "Plate").volume_mm3!, Math.PI * 2 * 40)).toBeLessThan(1e-3);
  });

  it("refuses a wall as thick as the radius, a word for a wall, an unknown curve and curves that do not meet", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY", name: "Path" }, meta(ops, "the path")));
    const a = must(ops.sketch.line({ points: [[0, 0], [30, 0]] }, meta(ops, "one")));
    const b = must(ops.sketch.line({ points: [[40, 0], [60, 0]] }, meta(ops, "apart")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const la = a.created!.curves![0]!, lb = b.created!.curves![0]!;
    expect(refused(ops.solid.pipe({ path_sketch: "Path", path: [la], diameter: 4, wall: 2 }, meta(ops, "no bore")), "BadParams").what).toMatch(/the wall must be thinner than the radius/);
    refused(ops.execute("solid.pipe", { path_sketch: "Path", path: [la], diameter: 4, wall: "hollow" }, meta(ops, "a word")), "BadParams");
    refused(ops.execute("solid.pipe", { path_sketch: "Path", path: [la], diameter: 0 }, meta(ops, "no size")), "BadParams");
    expect(refused(ops.solid.pipe({ path_sketch: "Path", path: ["nope"], diameter: 4 }, meta(ops, "a typo")), "BadParams").what).toMatch(/unknown path curve `nope`/);
    refused(ops.execute("solid.pipe", { path_sketch: "Path", path: [{ sketch: "Path", curve: la }], diameter: 4 }, meta(ops, "another sketch's form")), "BadParams");
    refused(ops.execute("solid.pipe", { path_sketch: "Path", path: [la], diameter: 4, path_body: "Plate" }, meta(ops, "edges")), "BadParams");
    const gap = ops.solid.pipe({ path_sketch: "Path", path: [la, lb], diameter: 4 }, meta(ops, "a gap"));
    expect(gap.ok).toBe(false);
    if (!gap.ok) expect(JSON.stringify(gap.error)).toMatch(/not connected end to end/);
    expect(ops.getState().steps.filter((s) => s.command === "solid.pipe")).toHaveLength(0);
  });

  // Value: protects=an amend of the path after a Break of it takes the pieces it names; fails_when=the amend records no
  // splits_seen, so replay follows the Break again and the pipe keeps every piece (volume unchanged).
  it("an amend of its path after a Break of the path takes only the piece it names", () => {
    const ops = new PilotCadOps(kernel, solver);
    const path = must(ops.sketch.create({ plane: "XZ", name: "Path" }, meta(ops, "the path"))).feature!;
    const l = must(ops.sketch.line({ points: [[0, 0], [0, -40]] }, meta(ops, "up"))).created!.curves![0]!;
    must(ops.sketch.finish({}, meta(ops, "done")));
    const r = must(ops.solid.pipe({ path_sketch: "Path", path: [l], diameter: 4 }, meta(ops, "a rod")));
    must(ops.sketch.edit({ sketch: path }, meta(ops, "back into the path")));
    must(ops.sketch.line({ points: [[-5, -10], [5, -10]], construction: true }, meta(ops, "a construction line across it")));
    must(ops.sketch.break({ curve: l, at: [0, -20] }, meta(ops, "break the line")));
    must(ops.sketch.finish({}, meta(ops, "done again")));
    expect(rel(measured(ops, "Body1").volume_mm3!, Math.PI * 4 * 40)).toBeLessThan(1e-9);
    must(ops.amend(r.feature!, { path: [l] }, meta(ops, "only the first piece")));
    expect(ops.foldedSteps().find((s) => s.stepId === r.feature)!.params["path"]).toEqual([l]);
    expect(rel(measured(ops, "Body1").volume_mm3!, Math.PI * 4 * 10)).toBeLessThan(1e-9);
  });

  it("follows an amend of its diameter, and undo takes the pipe back", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XZ", name: "Path" }, meta(ops, "the path")));
    const l = must(ops.sketch.line({ points: [[0, 0], [0, -40]] }, meta(ops, "up")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const r = must(ops.solid.pipe({ path_sketch: "Path", path: [l.created!.curves![0]!], diameter: 4 }, meta(ops, "a rod")));
    expect(rel(measured(ops, "Body1").volume_mm3!, Math.PI * 4 * 40)).toBeLessThan(1e-9);
    must(ops.amend(r.feature!, { diameter: 6 }, meta(ops, "thicker")));
    expect(rel(measured(ops, "Body1").volume_mm3!, Math.PI * 9 * 40)).toBeLessThan(1e-9);
    must(ops.undo(meta(ops, "back")));
    must(ops.undo(meta(ops, "back again")));
    expect(ops.getState().steps.some((s) => s.command === "solid.pipe" && s.status === "ok")).toBe(false);
  });
});

describe("solid.pipe along 3D wires", () => {
  it("a line of a 3D sketch (sketch_3d_frame_tests.rs:251): 40π about (17, 32, 50)", () => {
    const ops = new PilotCadOps(kernel, solver);
    sketch3d(ops, () => must(ops.sketch.line3d({ points: [[17, 32, 45], [17, 32, 55]] }, meta(ops, "a rail"))));
    must(ops.solid.pipe({ path_sketch: "Route", path: ["w1"], diameter: 4 }, meta(ops, "a rod")));
    const m = measured(ops, "Body1");
    expect(Math.abs(m.volume_mm3! - 40 * Math.PI)).toBeLessThan(0.05);
    expectClose(m.center_of_mass!, [17, 32, 50], 1e-7);
  });

  it("a 3D arc (sketch_3d_frame_tests.rs:495) and a half arc whose start cap is square to it (:512)", () => {
    const ops = new PilotCadOps(kernel, solver);
    const s = 10 * Math.SQRT2;
    sketch3d(ops, () => {
      must(ops.sketch.arc3d({ start: [20, 0, 0], through: [s, s, 0], end: [0, 20, 0] }, meta(ops, "a quarter")));
      must(ops.sketch.arc3d({ start: [4, 0, 50], through: [0, 4, 50], end: [-4, 0, 50] }, meta(ops, "a half")));
    });
    must(ops.solid.pipe({ path_sketch: "Route", path: ["w1"], diameter: 4 }, meta(ops, "a bend")));
    expect(Math.abs(measured(ops, "Body1").volume_mm3! - 4 * Math.PI * 10 * Math.PI)).toBeLessThan(0.5);
    must(ops.solid.pipe({ path_sketch: "Route", path: ["w2"], diameter: 2 }, meta(ops, "a half bend")));
    const m = measured(ops, "Body2");
    expect(Math.abs(m.volume_mm3! - 4 * Math.PI ** 2)).toBeLessThan(1e-3);
    expect(Math.abs(m.bbox.min[1])).toBeLessThan(1e-5);
  });

  it("control point splines (sketch_3d_frame_tests.rs:512, :2828): the start cap square to the curve, a parabola's length", () => {
    const ops = new PilotCadOps(kernel, solver);
    sketch3d(ops, () => {
      must(ops.sketch.spline3dControlPoint({ points: [[0, 0, 0], [0, 0, 4], [4, 0, 8], [10, 0, 8]] }, meta(ops, "a hook")));
      must(ops.sketch.spline3dControlPoint({ points: [[-20, 0, 20], [0, 0, -20], [20, 0, 20]] }, meta(ops, "a parabola")));
    });
    must(ops.solid.pipe({ path_sketch: "Route", path: ["w1"], diameter: 2 }, meta(ops, "a hook rod")));
    expect(Math.abs(measured(ops, "Body1").bbox.min[2])).toBeLessThan(1e-5);
    must(ops.solid.pipe({ path_sketch: "Route", path: ["w2"], diameter: 4 }, meta(ops, "a trough")));
    expect(Math.abs(measured(ops, "Body2").volume_mm3! - 4 * Math.PI * 10 * (2 * Math.sqrt(5) + Math.asinh(2)))).toBeLessThan(0.5);
  });

  it("a bent line and a fit spline joined at a corner (sketch_ux_tests.rs:1647)", () => {
    const ops = new PilotCadOps(kernel, solver);
    sketch3d(ops, () => {
      must(ops.sketch.line3d({ points: [[0, 0, 0], [0, 0, 30], [20, 0, 30]] }, meta(ops, "an L")));
      must(ops.sketch.spline3d({ points: [[20, 0, 30], [35, 10, 35], [50, 0, 50]] }, meta(ops, "on")));
    });
    must(ops.solid.pipe({ path_sketch: "Route", path: ["w1", "w2", "w3"], diameter: 4 }, meta(ops, "a route")));
    const m = measured(ops, "Body1");
    expect(Math.abs(m.bbox.min[0] + 2)).toBeLessThan(0.5);
    expect(Math.abs(m.bbox.min[2])).toBeLessThan(0.5);
    for (const v of [m.bbox.max[0], m.bbox.max[2]]) expect(v > 49.9 && v < 52.1).toBe(true);
    expect(m.volume_mm3!).toBeGreaterThan(4 * Math.PI * 50 * 0.95);
  });

  it("chains a planar curve and a 3D wire of the same sketch end to end", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY", name: "Route" }, meta(ops, "a sketch")));
    must(ops.execute("sketch.options", { sketch_3d: true }, meta(ops, "3D on")));
    const l = must(ops.sketch.line({ points: [[0, 0], [20, 0]] }, meta(ops, "along the floor")));
    must(ops.sketch.line3d({ points: [[20, 0, 0], [20, 0, 30]] }, meta(ops, "up")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.pipe({ path_sketch: "Route", path: [l.created!.curves![0]!, "w1"], diameter: 2 }, meta(ops, "a bent rod")));
    expect(rel(measured(ops, "Body1").volume_mm3!, Math.PI * 50)).toBeLessThan(1e-6);
  });

  // Protects the refusal of a drawn 3D point (sketch.point3d's `q<n>`) named in a pipe's or a sweep's path, by the op
  // (cadops) and by replay (pathCurves, for a step recorded before the check). Without it the point has no pieces,
  // chainPath leaves it out, and the pipe lands along the line alone as if the point were not listed.
  it("refuses a 3D point in a pipe's or a sweep's path, naming it", () => {
    const ops = new PilotCadOps(kernel, solver);
    sketch3d(ops, () => {
      must(ops.sketch.line3d({ points: [[0, 0, 0], [0, 0, 30]] }, meta(ops, "a rail")));
      expect(must(ops.sketch.point3d({ point: [0, 0, 30] }, meta(ops, "a point at its end"))).created!.wires).toEqual(["q1"]);
    });
    must(ops.sketch.create({ plane: "XY", name: "Section" }, meta(ops, "the section")));
    must(ops.sketch.circleCenter({ center: [0, 0], radius: 1 }, meta(ops, "a circle")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const count = ops.entries().length;
    expect(refused(ops.solid.pipe({ path_sketch: "Route", path: ["w1", "q1"], diameter: 2 }, meta(ops, "a rod")), "BadParams").what).toMatch(/\/path\/1 must be a curve: `q1` is a 3D point/);
    expect(refused(ops.solid.sweep({ sketch: "Section", path_sketch: "Route", path: ["w1", "q1"] }, meta(ops, "a sweep")), "BadParams").what).toMatch(/\/path\/1 must be a curve: `q1` is a 3D point/);
    expect(ops.entries().length).toBe(count);
    const m: SketchModel = { points: [], curves: [], constraints: [], counters: {} };
    placeWire(m, { id: "q1", space: "component", fit: [[0, 0, 30]], pts: [] } as unknown as SketchWire, () => false);
    expect(pathCurves(m, { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] }, null, ["q1"])).toMatch(/`q1` is a 3D point/);
  });

  // Value: protects=a circle stood off its plane by sketch.move spatial is piped along its exact circle (a torus 20π² about
  // its new centre); fails_when=wirePieces skips a promoted curve's exact pieces and pipes its sampled polyline (or
  // nothing); why_new=W2 promotion and W9 paths were tested apart, no pipe or sweep followed a promoted curve; seam=none;
  // no_claim=promoted splines and ellipses (exact Bézier pieces).
  it("follows a circle stood up off its plane by a world move as its exact circle", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY", name: "Route" }, meta(ops, "a flat sketch")));
    const c = must(ops.sketch.circleCenter({ center: [10, 10], radius: 10 }, meta(ops, "a ring"))).created!.curves![0]!;
    must(ops.execute("sketch.move", { entities: [c], spatial: { rotation: [90, 0, 0] } }, meta(ops, "stood up on XZ")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.pipe({ path_sketch: "Route", path: [c], diameter: 2 }, meta(ops, "a ring of wire")));
    const m = measured(ops, "Body1");
    // A torus of R 10, r 1: 2π²·R·r², centred where the turn about X took the circle's centre (10, 10, 0) to.
    expect(rel(m.volume_mm3!, 20 * Math.PI ** 2)).toBeLessThan(1e-6);
    expectClose(m.center_of_mass!, [10, 0, 10], 1e-6);
    expectClose(m.bbox.min, [-1, -1, -1], 1e-6);
    expectClose(m.bbox.max, [21, 1, 21], 1e-6);
  });
});

describe("solid.pipe amends refused", () => {
  // Value: protects=an amend of a pipe's path to a curve its sketch lacks is refused with nothing changed, as the op is;
  // fails_when=amendError's solid.pipe branch goes and the amend lands a pipe step that fails on replay (the body gone);
  // why_new=pipe amend tests send only good paths; seam=none; no_claim=the wording of the refusal beyond the curve id.
  it("refuses an amend of the path to an unknown curve or another sketch, leaving the pipe as it was", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY", name: "Path" }, meta(ops, "the path")));
    const l = must(ops.sketch.line({ points: [[0, 0], [30, 0]] }, meta(ops, "along X"))).created!.curves![0]!;
    must(ops.sketch.finish({}, meta(ops, "done")));
    const r = must(ops.solid.pipe({ path_sketch: "Path", path: [l], diameter: 2 }, meta(ops, "a rod")));
    const rev = ops.getState().revision;
    expect(refused(ops.amend(r.feature!, { path: ["nope"] }, meta(ops, "a typo")), "BadParams").what).toMatch(/unknown path curve `nope`/);
    refused(ops.amend(r.feature!, { path_sketch: "no-such-step" }, meta(ops, "a sketch that is not there")), "UnresolvedReference");
    expect(ops.getState().revision).toBe(rev);
    expect(rel(measured(ops, "Body1").volume_mm3!, Math.PI * 30)).toBeLessThan(1e-6);
  });

  // Protects the amend's check of Target Bodies, as Edit Extrude's: a body no one holds and a body made after the pipe
  // are refused with nothing changed. Without it the amend lands and the pipe step fails on replay, its body gone.
  it("refuses an amend of its targets to a body no one holds or one made after it", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY", name: "Path" }, meta(ops, "the path")));
    const l = must(ops.sketch.line({ points: [[0, 0], [30, 0]] }, meta(ops, "along X"))).created!.curves![0]!;
    must(ops.sketch.finish({}, meta(ops, "done")));
    const r = must(ops.solid.pipe({ path_sketch: "Path", path: [l], diameter: 2, name: "Rod" }, meta(ops, "a rod")));
    box(ops, { p0: [100, 0], p1: [110, 10], name: "Later" });
    const rev = ops.getState().revision;
    expect(refused(ops.amend(r.feature!, { operation: "join", targets: ["Nope"] }, meta(ops, "a typo")), "BadParams").what).toMatch(/\/targets\/0 must be a body of the design/);
    expect(refused(ops.amend(r.feature!, { operation: "join", targets: ["Later"] }, meta(ops, "a later body")), "BadParams").what).toMatch(/a body made before step/);
    expect(ops.getState().revision).toBe(rev);
    expect(rel(measured(ops, "Rod").volume_mm3!, Math.PI * 30)).toBeLessThan(1e-6);
  });

  // Protects the amend's check of the pipe's body name: a name another body holds, and no name for a new body, are
  // refused. Without it the amend lands and the pipe step fails on replay over the clash, its body gone.
  it("refuses an amend of its name to another body's name, or to no name for a new body", () => {
    const ops = new PilotCadOps(kernel, solver);
    box(ops, { p0: [100, 0], p1: [110, 10], name: "Plate" });
    must(ops.sketch.create({ plane: "XY", name: "Path" }, meta(ops, "the path")));
    const l = must(ops.sketch.line({ points: [[0, 0], [30, 0]] }, meta(ops, "along X"))).created!.curves![0]!;
    must(ops.sketch.finish({}, meta(ops, "done")));
    const r = must(ops.solid.pipe({ path_sketch: "Path", path: [l], diameter: 2, name: "Rod" }, meta(ops, "a rod")));
    const rev = ops.getState().revision;
    expect(refused(ops.amend(r.feature!, { name: "Plate" }, meta(ops, "the plate's name")), "BadParams").what).toMatch(/a name no other body uses/);
    refused(ops.amend(r.feature!, { name: null }, meta(ops, "no name")), "BadParams");
    expect(ops.getState().revision).toBe(rev);
    expect(ops.getState().bodies.map((b) => b.name).sort()).toEqual(["Plate", "Rod"]);
  });
});

describe("the exact pieces of 3D splines", () => {
  it("a cubic control spline of five points is two Bézier pieces (sketch_3d_frame_tests.rs:2855)", () => {
    const c: Vec3[] = [[0, 0, 0], [0, 0, 20], [20, 0, 40], [40, 20, 40], [60, 40, 40]];
    const mid = (a: Vec3, b: Vec3): Vec3 => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
    const j: Vec3 = [0, 1, 2].map((k) => (c[1]![k]! + 2 * c[2]![k]! + c[3]![k]!) / 4) as unknown as Vec3;
    const spans = controlBeziers(c, 3);
    expect(spans).toHaveLength(2);
    spans.flat().forEach((p, i) => expectClose(p, [c[0]!, c[1]!, mid(c[1]!, c[2]!), j, j, mid(c[2]!, c[3]!), c[3]!, c[4]!][i]!, 1e-12));
    expect(controlBeziers(c.slice(0, 3), 3)).toEqual([c.slice(0, 3)]);
  });

  it("a fit spline's pieces pass through its points (catmull_rom::beziers)", () => {
    const fit: Vec3[] = [[0, 0, 0], [10, 0, 0], [10, 10, 0]];
    const spans = fitBeziers(fit)!;
    expect(spans).toHaveLength(2);
    expect(spans[0]![0]).toEqual(fit[0]);
    expect(spans[0]![3]).toEqual(fit[1]);
    expect(spans[1]![3]).toEqual(fit[2]);
  });
});

// OCCT builds a tube that passes through itself and calls it valid. Cutting the bore out of one crashed the kernel for
// every later step (60 mm wide with a 1.5 mm wall on a bend of 15 mm), or left most of the bore's material in (32 mm).
describe("solid.pipe refuses what crosses itself", () => {
  type Bend = (ops: PilotCadOps) => string[];
  /** Up 40, a half circle of radius 15 and down 40: 80 + 15π long. */
  const arch: Bend = (ops) => {
    must(ops.sketch.line3d({ points: [[0, 0, 0], [0, 0, 40]] }, meta(ops, "up")));
    must(ops.sketch.arc3d({ start: [0, 0, 40], through: [15, 0, 55], end: [30, 0, 40] }, meta(ops, "over")));
    must(ops.sketch.line3d({ points: [[30, 0, 40], [30, 0, 0]] }, meta(ops, "down")));
    return ["w1", "w2", "w3"];
  };
  const length = 80 + 15 * Math.PI;
  const lines = (...points: [number, number, number][]): Bend => (ops) => {
    must(ops.sketch.line3d({ points }, meta(ops, "the legs")));
    return points.slice(1).map((_, i) => `w${i + 1}`);
  };
  /** A route in a 3D sketch, and a pipe along it. */
  const piped = (route: Bend, params: Record<string, unknown>, before?: (ops: PilotCadOps) => unknown) => {
    const ops = new PilotCadOps(kernel, solver);
    before?.(ops);
    let path: string[] = [];
    sketch3d(ops, () => (path = route(ops)));
    return { ops, r: ops.solid.pipe({ path_sketch: "Route", path, ...params } as never, meta(ops, "the pipe")) };
  };
  /** The same route after a leg from the side, whose sharp corner has the pipe built stretch by stretch. */
  const cornered = (route: Bend): Bend => (ops) => {
    const path = route(ops);
    must(ops.sketch.line3d({ points: [[0, -40, 0], [0, 0, 0]] }, meta(ops, "from the side")));
    return [`w${path.length + 1}`, ...path];
  };
  const why = (route: Bend, params: Record<string, unknown>, before?: (ops: PilotCadOps) => unknown) => {
    const { ops, r } = piped(route, params, before);
    expect(ops.getState().steps.some((s) => s.command === "solid.pipe")).toBe(false);
    return refused(r, "BadParams").what;
  };
  const section = (diameter: number, wall = diameter / 2) => Math.PI * ((diameter / 2) ** 2 - (diameter / 2 - wall) ** 2);
  const bend = (reach: number) => `the profile reaches too far into a bend in the path: at (0, 0, 40) the path's radius is 15 mm and the profile reaches ${reach} mm towards the inside of the bend: keep it within the radius there, or widen the bend`;

  it("on an arc tighter than its radius, with and without a wall, and builds up to the arc's radius", () => {
    for (const [diameter, wall] of [[60, 1.5], [32, 1.5], [60, undefined], [30.001, 1.5]] as const) expect(why(arch, { diameter, wall })).toContain(bend(+(diameter / 2).toPrecision(6)));
    for (const [diameter, wall] of [[20, 1.5], [30, 1.5], [30, undefined]] as const) {
      const { ops, r } = piped(arch, { diameter, wall });
      must(r);
      expect(rel(measured(ops, "Body1").volume_mm3!, section(diameter, wall) * length)).toBeLessThan(1e-6);
    }
    expect(why(cornered(arch), { diameter: 32, wall: 1.5 })).toContain(bend(16));
  });

  it("says the same for a join, a cut and an intersect, and leaves the body as it was", () => {
    const plate = (ops: PilotCadOps) => box(ops, { p1: [60, 60], distance: 20, name: "Plate" });
    for (const operation of ["join", "cut", "intersect"]) {
      for (const wall of [1.5, undefined]) {
        const { ops, r } = piped(arch, { diameter: 60, wall, operation }, plate);
        expect(refused(r, "BadParams").what).toContain(bend(30));
        expectClose(measured(ops, "Plate").volume_mm3!, 60 * 60 * 20, 1e-6);
      }
    }
  });

  it("on a spline in the plane and in space", () => {
    // y = (x − 10)²/10 − 10, radius 5 at its lowest point.
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY", name: "Path" }, meta(ops, "the path")));
    const c = must(ops.sketch.splineControlPoint({ points: [[0, 0], [10, -20], [20, 0]] } as never, meta(ops, "a parabola"))).created!.curves!;
    must(ops.sketch.finish({}, meta(ops, "done")));
    for (const wall of [{ wall: 1 }, {}]) expect(refused(ops.solid.pipe({ path_sketch: "Path", path: c, diameter: 12, ...wall }, meta(ops, "too wide")), "BadParams").what).toContain("at (10, -10, 0) the path's radius is 5 mm and the profile reaches 6 mm");
    must(ops.solid.pipe({ path_sketch: "Path", path: c, diameter: 9.9 }, meta(ops, "just inside")));
    const twisted: Bend = (o) => (must(o.sketch.spline3dControlPoint({ points: [[0, 0, 0], [0, 0, 20], [20, 0, 20], [20, 20, 20]] }, meta(o, "a bend in space"))), ["w1"]);
    expect(why(twisted, { diameter: 40, wall: 2 })).toContain("the profile reaches too far into a bend in the path");
    must(piped(twisted, { diameter: 6, wall: 1 }).r);
  });

  it("where a smooth path comes back into the pipe, however thin its wall", () => {
    const k = 30 * Math.SQRT1_2;
    const loop = (back: number): Bend => (ops) => {
      must(ops.sketch.line3d({ points: [[0, 0, 0], [0, 0, 60]] }, meta(ops, "up")));
      must(ops.sketch.arc3d({ start: [0, 0, 60], through: [30 + k, 0, 60 + k], end: [30, 0, 30] }, meta(ops, "round")));
      must(ops.sketch.line3d({ points: [[30, 0, 30], [back, 0, 30]] }, meta(ops, "back")));
      return ["w1", "w2", "w3"];
    };
    for (const wall of [undefined, 1.5, 0.02]) expect(why(loop(-60), { diameter: 10, wall })).toContain("the sweep runs into itself: its walls cross where the path comes back past them");
    must(piped(loop(6), { diameter: 10, wall: 1.5 }).r);
    // Beside a corner too: stretches that a corner parts may cross, one stretch may not cross itself.
    expect(why(cornered(loop(-60)), { diameter: 10 })).toContain("the sweep runs into itself: its walls cross where the path comes back past them");
  });

  it("when it is edited so, and keeps the pipe as it was", () => {
    const { ops, r } = piped(arch, { diameter: 20, wall: 1.5 });
    const step = must(r).feature!, entries = ops.entries().length;
    expect(refused(ops.amend(step, { diameter: 60 }, meta(ops, "wider")), "BadParams").what).toContain(bend(30));
    expect(ops.entries().length).toBe(entries);
    expect(rel(measured(ops, "Body1").volume_mm3!, section(20, 1.5) * length)).toBeLessThan(1e-6);
  });

  // A bend that is tightened under a pipe folds it without an edit of the pipe, which then keeps its body with a warning,
  // also after an edit that asked for the same pipe was refused: the design is the one it opens as.
  it("not where a later change of the path folds it: the body stays with a warning, in the open design and the saved one", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY", name: "Route" }, meta(ops, "the route")));
    const [a, b] = must(ops.sketch.line({ points: [[0, 0], [100, 0], [100, 100]] }, meta(ops, "two legs"))).created!.curves! as [string, string];
    const bent = must(ops.sketch.fillet({ a, b, radius: 15 }, meta(ops, "a 15 mm bend")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const step = must(ops.solid.pipe({ path_sketch: "Route", path: [a, bent.created!.curves![0]!, b], diameter: 20 }, meta(ops, "a rod"))).feature!;
    refused(ops.amend(step, { diameter: 40 }, meta(ops, "wider than the bend")), "BadParams");
    must(ops.amend(bent.feature!, { radius: 30 }, meta(ops, "a wider bend")));
    must(ops.amend(step, { diameter: 40 }, meta(ops, "now it fits")));
    must(ops.amend(bent.feature!, { radius: 15 }, meta(ops, "the bend as it was")));
    const of = (o: PilotCadOps) => o.getState().steps.find((s) => s.stepId === step)!;
    expect(of(ops)).toMatchObject({ status: "ok", warning: expect.stringContaining("the profile reaches too far into a bend in the path") });
    const opened = PilotCadOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry));
    expect(of(opened)).toMatchObject({ status: "ok", warning: of(ops).warning });
  });

  it("but opens a design saved with one: its body stays with a warning, or the step fails and the kernel lives on", () => {
    const { ops, r } = piped(arch, { diameter: 20, wall: 1.5 });
    const step = must(r).feature!;
    must(ops.solid.pipe({ path_sketch: "Route", path: ["w1"], diameter: 4, name: "Rod" }, meta(ops, "a step after it")));
    const saved = (diameter: number, wall: number | undefined) => {
      const old = ops.entries().map((e) => e.entry).map((e) => (e.kind === "op" && e.stepId === step ? { ...e, params: { ...e.params, diameter, wall } } : e));
      const opened = PilotCadOps.fromEntries(kernel, solver, JSON.parse(JSON.stringify(old)));
      expectClose(measured(opened, "Rod").volume_mm3!, 160 * Math.PI, 1e-6);
      return { opened, pipe: opened.getState().steps.find((s) => s.stepId === step)! };
    };
    // Solid, and hollow with a bore that OCCT mostly leaves in.
    for (const [diameter, wall, volume] of [[60, undefined, 900 * Math.PI * length], [32, 1.5, 102_094]] as const) {
      const { opened, pipe } = saved(diameter, wall);
      expect(pipe.status).toBe("ok");
      expect(pipe.warning).toContain(bend(diameter / 2));
      expect(rel(measured(opened, "Body1").volume_mm3!, volume)).toBeLessThan(1e-3);
      // It may be edited, to a size that fits or not.
      must(opened.amend(step, { diameter: 31 }, meta(opened, "another size")));
      must(opened.amend(step, { diameter: 20 }, meta(opened, "a size that fits")));
      expect(opened.getState().steps.find((s) => s.stepId === step)!.warning).toBeUndefined();
    }
    const { pipe } = saved(60, 1.5);
    expect(pipe.status).toBe("failed");
    expect(pipe.error).toContain(bend(30));
  });
});

// Upstream sweeps each stretch between two corners on its own, on past the corner, cuts it back to the plane that halves the
// corner and joins the stretches (smlib_sweeps.rs cornered). The volumes are those of upstream's own solid.pipe at
// 0b976da3bc2406ccde5b057f049805e1a13a8ab6 for the same routes, read to 0.01 mm³.
describe("solid.pipe round sharp corners", () => {
  type P3 = [number, number, number];
  const zigzag: P3[] = [[0, 0, 0], [0, 0, 10], [22, 0, 4], [3, 0, 40]], crossing: P3[] = [[0, 0, 0], [0, 0, 40], [30, 0, 40], [30, 0, 20], [-20, 0, 20]];
  const piped = (points: P3[], params: Record<string, unknown>, before?: (ops: PilotCadOps) => unknown) => {
    const ops = new PilotCadOps(kernel, solver);
    before?.(ops);
    sketch3d(ops, () => must(ops.sketch.line3d({ points }, meta(ops, "the legs"))));
    return { ops, r: ops.solid.pipe({ path_sketch: "Route", path: points.slice(1).map((_, i) => `w${i + 1}`), ...params } as never, meta(ops, "the pipe")) };
  };
  /** The step of a design as a version before these corners saved it: without `mitred`. */
  const asSaved = (ops: PilotCadOps) => PilotCadOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry).map((e) => {
    if (e.kind !== "op" || e.command !== "solid.pipe") return e;
    const { mitred: _, ...decided } = e.decided as Record<string, unknown>;
    return { ...e, decided };
  }) as never);

  // The kernel's own mitres let a wall with less than nothing left run backwards: such pipes landed as solids it calls valid
  // with a volume that is off, a negative one now and then.
  it.each<[string, P3[], Record<string, unknown>, number]>([
    ["a leg shorter than its two corners take", zigzag, { diameter: 24 }, 33385.54],
    ["the same with a wall", zigzag, { diameter: 24, wall: 2 }, 10265.68],
    ["legs shorter than the pipe is wide", [[0, 0, 0], [0, 0, 40], [40, 0, 40]], { diameter: 90, wall: 1.5 }, 33696.58],
    ["two turns the same way", [[0, 0, 0], [0, 0, 40], [20, 0, 40], [20, 0, 0]], { diameter: 24, wall: 2 }, 13512.39],
    // The kernel joins tubes that pass through each other or fails, as their seams lie: the same pipe on other planes.
    ["the same along y", [[0, 0, 0], [0, 40, 0], [20, 40, 0], [20, 0, 0]], { diameter: 24, wall: 2 }, 13512.39],
    ["the same along x", [[0, 0, 0], [40, 0, 0], [40, 20, 0], [0, 20, 0]], { diameter: 24, wall: 2 }, 13512.39],
    ["the same downwards", [[100, 0, 0], [100, 0, -40], [120, 0, -40], [120, 0, 0]], { diameter: 24, wall: 2 }, 13512.39],
    ["a ring narrower than two tubes", [[0, 0, 0], [20, 0, 0], [20, 60, 0], [0, 60, 0], [0, 0, 0]], { diameter: 24, wall: 2 }, 21724.68],
    ["two turns square to each other", [[0, 0, 0], [0, 0, 40], [20, 0, 40], [20, 40, 40]], { diameter: 29, wall: 1.5 }, 12958.77],
    ["a route that crosses itself", crossing, { diameter: 6 }, 3814.41],
    // Tubes that pass through each other keep their walls inside.
    ["the same with a wall", crossing, { diameter: 6, wall: 1 }, 2154.32],
  ])("%s has upstream's volume", (_, points, params, volume) => {
    const { ops, r } = piped(points, params);
    must(r);
    expect(Math.abs(measured(ops, "Body1").volume_mm3! - volume)).toBeLessThan(0.006 + 1e-6 * volume);
  });

  it("wide pipes round corners that fit keep the kernel's own mitres: section times length", () => {
    const tube = (d: number) => Math.PI * ((d / 2) ** 2 - (d / 2 - 1.5) ** 2);
    for (const [points, diameter, long] of [[[[0, 0, 0], [0, 0, 40], [20, 0, 40], [20, 0, 0]], 19.9, 100], [[[0, 0, 0], [0, 0, 40], [20, 0, 40], [20, 0, 80]], 38, 100], [[[0, 0, 0], [0, 0, 40], [40, 0, 40]], 79, 80]] as [P3[], number, number][]) {
      const { ops, r } = piped(points, { diameter, wall: 1.5 });
      expect(must(r).faces!.map((f) => f.role.replace(/#\d+$/, "")).filter((x) => x === "mitre")).toEqual([]);
      expect(rel(measured(ops, "Body1").volume_mm3!, tube(diameter) * long)).toBeLessThan(1e-6);
    }
  });

  it("joins and cuts with the shape a new body has", () => {
    const plate = (ops: PilotCadOps) => box(ops, { p1: [60, 60], distance: 20, name: "Plate" });
    const parts = new PilotCadOps(kernel, solver);
    plate(parts);
    sketch3d(parts, () => must(parts.sketch.line3d({ points: zigzag }, meta(parts, "the legs"))));
    must(parts.solid.pipe({ path_sketch: "Route", path: ["w1", "w2", "w3"], diameter: 24, name: "Tube" }, meta(parts, "the pipe")));
    const both = (operation: "join" | "cut") => {
      const { ops, r } = piped(zigzag, { diameter: 24, operation }, plate);
      must(r);
      return measured(ops, "Plate").volume_mm3!;
    };
    const plain = 60 * 60 * 20, joined = both("join"), cut = both("cut");
    // What the pipe adds and what it takes make up the pipe.
    expect(rel(joined - cut, measured(parts, "Tube").volume_mm3!)).toBeLessThan(1e-6);
    expect(cut).toBeLessThan(plain);
  });

  it("mitres the corners inside one curve: a drawing's spline of straight pieces, a spline that ends where it starts", () => {
    const along = (draw: (ops: PilotCadOps) => { created?: { curves?: readonly string[] } }, diameter: number, wall: number) => {
      const ops = new PilotCadOps(kernel, solver);
      must(ops.sketch.create({ plane: "XY", name: "Path" }, meta(ops, "the path")));
      const path = draw(ops).created!.curves!;
      expect(path).toHaveLength(1);
      must(ops.sketch.finish({}, meta(ops, "done")));
      must(ops.solid.pipe({ path_sketch: "Path", path: [...path], diameter, wall }, meta(ops, "the pipe")));
      const step = ops.getState().steps.at(-1)!;
      expect(step.warning).toBeUndefined();
      // An edit of its size keeps the corners.
      must(ops.amend(step.stepId, { wall: wall / 2 }, meta(ops, "a thinner wall")));
      must(ops.amend(step.stepId, { wall }, meta(ops, "and back")));
      expect(ops.getState().steps.find((s) => s.stepId === step.stepId)!.warning).toBeUndefined();
      return measured(ops, "Body1").volume_mm3!;
    };
    // A DXF SPLINE of degree 1 through (0, 0), (0, 40), (20, 40) and (20, 0), its knots left out.
    const text = ["0", "SECTION", "2", "ENTITIES", "0", "SPLINE", "71", "1", ...[[0, 0], [0, 40], [20, 40], [20, 0]].flatMap(([x, y]) => ["10", `${x}`, "20", `${y}`]), "0", "ENDSEC", "0", "EOF", ""].join("\n");
    expect(rel(along((ops) => must(ops.execute("sketch.insert_dxf", { text }, meta(ops, "a drawing"))), 6, 1), 5 * Math.PI * 100)).toBeLessThan(1e-6);
    const points = [[0, 0], [30, 30], [0, 70], [-30, 30], [0, 0]] as [number, number][];
    const length = controlBeziers(points.map(([x, y]): Vec3 => [x, y, 0]), 3).reduce((sum, p) => sum + pieceLength({ kind: "bezier", points: p, curveId: "s" }), 0);
    expect(rel(along((ops) => must(ops.sketch.splineControlPoint({ points }, meta(ops, "a drop"))), 3, 0.5), 1.25 * Math.PI * length)).toBeLessThan(2e-3);
  });

  it("refuses a path that turns back on itself, and lands nothing", () => {
    const { ops, r } = piped([[0, 0, 0], [0, 0, 40], [0.01, 0, 0]], { diameter: 6 });
    expect(refused(r, "BadParams").what).toContain("the path turns back on itself at a corner, at (0, 0, 40)");
    expect(ops.getState().steps.some((s) => s.command === "solid.pipe")).toBe(false);
  });

  it("a design saved before keeps its body with a warning, until the pipe is edited", () => {
    const { ops, r } = piped(zigzag, { diameter: 24 });
    const step = must(r).feature!, of = (o: PilotCadOps) => o.getState().steps.find((s) => s.stepId === step)!;
    expect(of(ops).warning).toBeUndefined();
    const saved = asSaved(ops), words = "this body is kept as it was saved: at the sharp corners of its path it has not the shape a new pipe gets, and its volume is off; edit the pipe to build it again";
    expect(of(saved)).toMatchObject({ status: "ok", warning: words });
    const mitres = (o: PilotCadOps) => of(o).topology!.faces.filter((f) => f.role === "mitre").length;
    expect([mitres(ops), mitres(saved)]).toEqual([1, 0]);
    // A new name is no reason to change the shape.
    must(saved.amend(step, { name: "Old" }, meta(saved, "its name")));
    expect(of(saved).warning).toBe(words);
    must(saved.amend(step, { diameter: 23.9 }, meta(saved, "a new size")));
    must(saved.amend(step, { diameter: 24 }, meta(saved, "and back")));
    expect(of(saved).warning).toBeUndefined();
    expect(rel(measured(saved, "Old").volume_mm3!, 33385.54)).toBeLessThan(2e-6);
    // One whose corners were right has nothing to say.
    const right = piped([[0, 0, 0], [0, 0, 40], [40, 0, 40]], { diameter: 20 });
    must(right.r);
    expect(asSaved(right.ops).getState().steps.at(-1)!.warning).toBeUndefined();
  });

  it("a cut saved before keeps what it took off, with the warning", () => {
    // The route's first leg goes up through the plate, along its edge; the route crosses itself 10 mm above it.
    const { ops, r } = piped(crossing, { diameter: 6, operation: "cut" }, (o) => box(o, { p1: [60, 60], distance: 10, name: "Plate" }));
    const step = must(r).feature!, saved = asSaved(ops);
    expect(saved.getState().steps.find((s) => s.stepId === step)).toMatchObject({ status: "ok", warning: expect.stringContaining("this body is kept as it was saved") });
    // A quarter of a rod of radius 3 along the edge at the plate's corner, 10 mm long.
    expect(rel(measured(saved, "Plate").volume_mm3!, 36000 - 22.5 * Math.PI)).toBeLessThan(1e-6);
  });
});
