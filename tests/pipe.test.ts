// solid.pipe (upstream crates/engine/src/cmd/features.rs pipe and crates/doc/src/eval.rs at
// b01cd9515700fedc2f2bc2051b472dc93859d65e), step W9 of docs/plans/2026-12-18-3d-sketches.md: a round pipe along planar
// curves and 3D wires, called through PilotCadOps as an agent would. Oracle values are upstream's tests' (sketch_ux_tests.rs,
// tests.rs, sketch_3d_frame_tests.rs).

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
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
