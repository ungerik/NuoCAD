// 3D sketch curves (upstream's wires, solidcraft b01cd951 crates/engine/src/cmd/sketch_3d.rs and crates/sketch/src/wire.rs),
// step W1 of docs/plans/2026-12-18-3d-sketches.md: a 3D sketch, its option, and 3D points, lines, arcs and splines,
// called through PilotCadOps as an agent would. Oracle values are upstream's tests' (sketch_3d_frame_tests.rs, wire.rs).

import { describe, expect, it, vi } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import * as wireGeom from "../src/sketch/wireGeom.js";
import { arcFrom3Points, arcPolyline, arcSweep, controlKnots, controlPolyline, exactPointCount, exactPolyline, fitPolyline, MAX_WIRE_POINTS, type WireExact } from "../src/sketch/wireGeom.js";
import { placeWire, type SketchWire } from "../src/sketch/wire.js";
import type { Vec3 } from "../src/geom/types.js";
import { expectClose, kernel, meta, must, refused, solver } from "./support.js";

function open3d(): PilotCadOps {
  const ops = new PilotCadOps(kernel, solver);
  must(ops.sketch.create3d({ name: "Rail" }, meta(ops, "a 3D sketch")));
  return ops;
}

const view = (ops: PilotCadOps) => ops.sketches().at(-1)!;
const wire = (ops: PilotCadOps, id: string) => view(ops).wires!.find((w) => w.id === id)!;

describe("wire geometry", () => {
  it("an arc through three points: radius 10 about the origin, a quarter turn (wire.rs:1045-1066)", () => {
    const s = Math.SQRT1_2 * 10;
    const a = arcFrom3Points([10, 0, 0], [s, s, 0], [0, 10, 0])!;
    expect(a.radius).toBeCloseTo(10, 9);
    expectClose(a.center, [0, 0, 0], 1e-9);
    expect(arcSweep(a)).toBeCloseTo(Math.PI / 2, 9);
    const pts = arcPolyline(a);
    expect(pts).toHaveLength(57);
    expect(pts.at(-1)).toEqual([0, 10, 0]);
    for (const q of pts) expect(Math.hypot(...q)).toBeCloseTo(10, 6);
  });

  it("refuses collinear and coincident arc points (wire.rs:1068-1073)", () => {
    expect(arcFrom3Points([0, 0, 0], [1, 0, 0], [2, 0, 0])).toBeNull();
    expect(arcFrom3Points([0, 0, 0], [0, 0, 0], [0, 1, 0])).toBeNull();
    expect(arcFrom3Points([0, 0, 0], [1e-12, 0, 0], [0, 1, 0])).toBeNull();
  });

  it("a control point spline: knots, samples and its midpoints (wire.rs:1118-1171)", () => {
    const five: Vec3[] = [[0, 0, 0], [10, 20, 5], [30, 25, -10], [50, 0, 15], [60, -20, 40]];
    expect(controlKnots(5, 3)).toEqual([0, 0, 0, 0, 0.5, 1, 1, 1, 1]);
    const mix = (w: number[], ps: Vec3[]): Vec3 => [0, 1, 2].map((k) => ps.reduce((s, p, i) => s + w[i]! * p[k]!, 0)) as unknown as Vec3;
    const four = controlPolyline(five.slice(0, 4), 3);
    expect(four).toHaveLength(25);
    expectClose(four[12]!, mix([1 / 8, 3 / 8, 3 / 8, 1 / 8], five.slice(0, 4)), 1e-12);
    const three = controlPolyline(five.slice(0, 3), 3);
    expect(three).toHaveLength(25);
    expectClose(three[12]!, mix([1 / 4, 1 / 2, 1 / 4], five.slice(0, 3)), 1e-12);
    const all = controlPolyline(five, 3);
    expect(all).toHaveLength(49);
    expectClose(all[24]!, mix([1 / 4, 1 / 2, 1 / 4], five.slice(1, 4)), 1e-12);
    expect(all.at(-1)).toEqual(five[4]);
  });

  it("a fit point spline: centripetal Catmull–Rom, 24 samples a span", () => {
    const pts = fitPolyline([[0, 0, 0], [10, 0, 0], [10, 10, 0]]);
    expect(pts).toHaveLength(49);
    expectClose(pts[12]!, [5.625, -0.625, 0], 1e-9);
    expectClose(pts[24]!, [10, 0, 0], 1e-9);
    expectClose(pts[36]!, [10.625, 4.375, 0], 1e-9);
    expectClose(pts[48]!, [10, 10, 0], 1e-9);
    const bent = fitPolyline([[0, 0, 0], [5, 2, 1], [10, 0, 3]]);
    expectClose(bent[12]!, [2.50727043843, 1.24411352242, 0.44115275092], 1e-9);
    expectClose(bent[36]!, [7.50762530016, 1.25602842227, 1.93828048448], 1e-9);
  });

  // Protects exactPointCount, which placeWire trusts to refuse a recorded curve before sampling it: it must count what
  // exactPolyline makes. Fails when the two drift apart (a join counted twice, a circle's steps computed differently).
  it("counts the points of a promoted curve's exact pieces as exactPolyline makes them", () => {
    const arc = (radius: number, a1: number): WireExact => ({ type: "circle", origin: [1, 2, 3], x: [1, 0, 0], y: [0, 0, 1], radius, interval: [0, a1] });
    const bezier: WireExact = { type: "bezier", points: [[0, 0, 0], [5, 5, 0], [10, 0, 2]], weights: [1, 0.5, 1] };
    for (const exact of [[arc(4, 2 * Math.PI)], [bezier], [arc(10, 1), bezier, arc(0.01, 0.2)], [bezier, bezier, arc(500, 3)]]) {
      expect(exactPointCount(exact)).toBe(exactPolyline(exact).length);
    }
  });

  // Protects placeWire's refusal of a recorded curve too fine to keep before its samples are built: 500 full circles of
  // radius 1e6 would be some 31 million points. Two are enough to pass MAX_WIRE_POINTS; the spy fails if exactPolyline
  // is reached (the refusal coming only after the sampling, as for 500 circles it would after seconds and gigabytes).
  it("refuses a recorded wire of more than MAX_WIRE_POINTS samples before sampling it", () => {
    const sampled = vi.spyOn(wireGeom, "exactPolyline");
    try {
      const ring: WireExact = { type: "circle", origin: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], radius: 1e6, interval: [0, 2 * Math.PI] };
      expect(exactPointCount([ring, ring])).toBeGreaterThan(MAX_WIRE_POINTS);
      const w = { id: "w1", space: "component", fit: [], pts: [], exact: [ring, ring] } as unknown as SketchWire;
      expect(() => placeWire({ points: [], curves: [], constraints: [], counters: {} }, w, () => false)).toThrow(/3D curve arrays/);
      expect(sampled).not.toHaveBeenCalled();
    } finally {
      sampled.mockRestore();
    }
  });
});

describe("3D sketch commands", () => {
  it("sketch.create3d: a sketch on XY with 3D on, one undo for both", () => {
    const ops = open3d();
    expect(view(ops).options).toEqual({ three_d: true });
    const steps = ops.getState().steps.map((s) => s.command);
    expect(steps).toEqual(["sketch.create", "sketch.options"]);
    must(ops.undo(meta(ops, "back")));
    expect(ops.sketches()).toHaveLength(0);
  });

  it("refuses the 3D drawing commands in a sketch with 3D off (upstream in_sketch_3d)", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a flat sketch")));
    const r = refused(ops.sketch.line3d({ points: [[0, 0, 0], [1, 2, 3]] }, meta(ops, "a 3D line")), "Disabled");
    expect(r.what).toContain("turn on 3D Sketch (sketch.options sketch_3d: true) to draw 3D curves");
    must(ops.sketch.options({ sketch_3d: true }, meta(ops, "3D on")));
    must(ops.sketch.line3d({ points: [[0, 0, 0], [1, 2, 3]] }, meta(ops, "a 3D line")));
  });

  it("sketch.line3d: one wire a segment, joined by one Coincident (T:740-742)", () => {
    const ops = open3d();
    const r = must(ops.sketch.line3d({ points: [[0, 0, 0], [100, 2, 3], [101, 3, 60]] }, meta(ops, "a bent rail")));
    expect(r.created!.wires).toEqual(["w1", "w2"]);
    expect(r.created!.constraints).toEqual(["k1"]);
    expect(view(ops).wireConstraints).toEqual([{ id: "k1", kind: { type: "coincident", a: { wire: "w2", index: 0 }, b: { wire: "w1", index: 1 } } }]);
    expect(wire(ops, "w2").fit).toEqual([[100, 2, 3], [101, 3, 60]]);
  });

  it("segment by segment, the second joins the first (T:845-853)", () => {
    const ops = open3d();
    must(ops.sketch.line3d({ points: [[0, 0, 0], [10, 0, 0]] }, meta(ops, "one")));
    const r = must(ops.sketch.line3d({ points: [[10, 0, 0], [10, 0, 10]] }, meta(ops, "two")));
    expect(r.created!.constraints).toEqual(["k1"]);
    expect(view(ops).wireConstraints![0]!.kind).toEqual({ type: "coincident", a: { wire: "w1", index: 1 }, b: { wire: "w2", index: 0 } });
  });

  it("sketch.point3d, sketch.arc3d, sketch.spline3d and its control point form", () => {
    const ops = open3d();
    const q = must(ops.sketch.point3d({ point: [5, 6, 7] }, meta(ops, "a point")));
    expect(q.created!.wires).toEqual(["q1"]);
    const s = Math.SQRT1_2 * 10;
    must(ops.sketch.arc3d({ start: [10, 0, 0], through: [s, s, 0], end: [0, 10, 0] }, meta(ops, "a quarter arc")));
    expect(wire(ops, "w1").arc).toBe(true);
    expect(wire(ops, "w1").pts.at(-1)).toEqual([0, 10, 0]);
    must(ops.sketch.spline3d({ points: [[40, 0, 0], [50, 5, 15], [60, 10, 30]] }, meta(ops, "a fit spline")));
    expect(wire(ops, "w2").fit[1]).toEqual([50, 5, 15]);
    expect(wire(ops, "w2").pts).toHaveLength(49);
    const ctrl: [number, number, number][] = [[0, 0, 0], [0, 0, 20], [20, 0, 40], [40, 20, 40], [60, 30, 60]];
    must(ops.sketch.spline3dControlPoint({ points: ctrl }, meta(ops, "a control spline")));
    expect(wire(ops, "w3").control).toBe(3);
    expect(wire(ops, "w3").fit).toEqual(ctrl);
  });

  it("refuses bad points and leaves the design unchanged (T:472-492, T:2806-2821)", () => {
    const ops = open3d();
    const rev = ops.getState().revision;
    refused(ops.sketch.arc3d({ start: [0, 0, 0], through: [1, 0, 0], end: [2, 0, 0] }, meta(ops, "collinear")), "BadParams");
    refused(ops.sketch.spline3dControlPoint({ points: [[0, 0, 0], [0, 20, 0]] }, meta(ops, "two")), "BadParams");
    refused(ops.sketch.line3d({ points: [[0, 0, 0], [0, 0, 0]] }, meta(ops, "a point twice")), "BadParams");
    refused(ops.sketch.point3d({ point: [0, Number.NaN, 0] }, meta(ops, "NaN")), "BadParams");
    expect(ops.getState().revision).toBe(rev);
  });

  it("sketch.delete: a wire goes with its joints, its neighbour stays (T:778-780)", () => {
    const ops = open3d();
    must(ops.sketch.line3d({ points: [[0, 0, 0], [10, 0, 0], [10, 10, 0]] }, meta(ops, "an L")));
    must(ops.sketch.delete({ entities: ["w1"] }, meta(ops, "the first leg")));
    expect(view(ops).wires!.map((w) => w.id)).toEqual(["w2"]);
    expect(view(ops).wireConstraints).toBeUndefined();
    must(ops.sketch.line3d({ points: [[0, 0, 0], [5, 0, 0]] }, meta(ops, "a new leg")));
    expect(view(ops).wires!.map((w) => w.id)).toEqual(["w2", "w3"]);
  });

  it("a cold replay and an amend of an earlier step keep the wires and their ids", () => {
    const ops = open3d();
    const p = must(ops.sketch.point3d({ point: [1, 2, 3] }, meta(ops, "a point")));
    must(ops.sketch.line3d({ points: [[0, 0, 0], [10, 0, 0], [10, 10, 5]] }, meta(ops, "a rail")));
    must(ops.amend(p.feature, { point: [4, 5, 6] }, meta(ops, "the point elsewhere")));
    expect(view(ops).wires!.map((w) => [w.id, w.fit[0]])).toEqual([["q1", [4, 5, 6]], ["w1", [0, 0, 0]], ["w2", [10, 0, 0]]]);
    const cold = PilotCadOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry));
    expect(cold.sketches().at(-1)!.wires).toEqual(view(ops).wires);
    expect(cold.sketches().at(-1)!.wireConstraints).toEqual(view(ops).wireConstraints);
  });
});

describe("sketch.inspect", () => {
  it("lists each wire with its ends, an arc's circle and a control spline's points, and the world plane (T:407-441, T:2714-2748)", () => {
    const ops = open3d();
    const s = Math.SQRT1_2 * 10;
    must(ops.sketch.arc3d({ start: [10, 0, 0], through: [s, s, 0], end: [0, 10, 0] }, meta(ops, "a quarter arc")));
    const ctrl: [number, number, number][] = [[0, 0, 0], [0, 0, 20], [20, 0, 40], [40, 20, 40], [60, 30, 60]];
    must(ops.sketch.spline3dControlPoint({ points: ctrl }, meta(ops, "a control spline")));
    const r = must(ops.read("sketch.inspect", {})) as { wires: { id: string; points: number; arc: { radius: number; sweep_deg: number } | null; control?: { degree: number; points: number[][] } }[]; wire_constraints: unknown[]; world_plane: unknown; options: unknown };
    expect(r.world_plane).toEqual({ origin: [0, 0, 0], x_dir: [1, 0, 0], y_dir: [0, 1, 0] });
    expect(r.options).toEqual({ sketch_3d: true, grid: true });
    expect(r.wires[0]!.arc!.radius).toBeCloseTo(10, 9);
    expect(r.wires[0]!.arc!.sweep_deg).toBeCloseTo(90, 6);
    expect(r.wires[1]).toMatchObject({ id: "w2", points: 49, arc: null, control: { degree: 3, points: ctrl } });
    // The arc ends at (0, 10, 0); the control spline starts at the origin: nothing meets.
    expect(r.wire_constraints).toEqual([]);
    must(ops.sketch.line3d({ points: [[0, 10, 0], [0, 0, 0]] }, meta(ops, "a line closing the two")));
    const joined = must(ops.read("sketch.inspect", {})) as { wire_constraints: unknown[] };
    expect(joined.wire_constraints).toEqual([
      { id: "k1", type: "coincident", a: { wire: "w1", index: 2 }, b: { wire: "w3", index: 0 } },
      { id: "k2", type: "coincident", a: { wire: "w2", index: 0 }, b: { wire: "w3", index: 1 } },
    ]);
  });
});
