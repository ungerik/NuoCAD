// sketch.move's world form (`spatial`), step W2 of docs/plans/2026-12-18-3d-sketches.md, as upstream's
// sketch_spatial_move.rs at solidcraft b01cd951: planar curves and points taken off the sketch plane become 3D curves,
// a motion that keeps the plane stays a planar move. Called through PilotCadOps as an agent would. Oracle values are
// upstream's tests' (sketch_modify_tests.rs, sketch_3d_frame_tests.rs, schema/sketch_modify_tests.rs).

import { describe, expect, it } from "vitest";
import { loadedParamsError, PilotCadOps, type OpResult, type WireView } from "../src/ops/cadops.js";
import type { Vec3 } from "../src/geom/types.js";
import { inPlane } from "../src/sketch/spatialMove.js";
import { spatialMotion } from "../src/sketch/wireGeom.js";
import { expectClose, kernel, meta, must, refused, solver } from "./support.js";

function flat(): PilotCadOps {
  const ops = new PilotCadOps(kernel, solver);
  must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
  return ops;
}

const run = (ops: PilotCadOps, id: string, params: Record<string, unknown>): OpResult => must(ops.execute(id, params, meta(ops, id)));
const view = (ops: PilotCadOps) => ops.sketches().at(-1)!;
const wire = (ops: PilotCadOps, id: string): WireView => view(ops).wires!.find((w) => w.id === id)!;
const newCurves = (r: OpResult) => r.created!.curves;
const move = (ops: PilotCadOps, params: Record<string, unknown>) => run(ops, "sketch.move", params);

describe("the world motion", () => {
  it("turns about X, then Y, then Z through the centre, then shifts (sketch_3d_frame_tests.rs:116-149)", () => {
    const f = spatialMotion([1, 1, 1], [90, 90, 90], [10, 20, 30]);
    // [1, 2, 3] from the centre: X90 → [1, -3, 2], Y90 → [2, -3, -1], Z90 → [3, 2, -1].
    expectClose(f.point([2, 3, 4]), [1 + 3 + 10, 1 + 2 + 20, 1 - 1 + 30], 1e-12);
  });

  it("keeps the plane for a turn about its normal, and leaves it for a half turn about a line in it", () => {
    const xy = { origin: [0, 0, 0] as Vec3, xDir: [1, 0, 0] as Vec3, yDir: [0, 1, 0] as Vec3, normal: [0, 0, 1] as Vec3 };
    const kept = inPlane(xy, spatialMotion([10, 10, 0], [0, 0, 90], [10, 20, 0]))!;
    expect(kept.turn).toBeCloseTo(90, 9);
    expectClose(kept.offset, [30, 20], 1e-9);
    expect(inPlane(xy, spatialMotion([0, 0, 0], [180, 0, 0], [0, 0, 0]))).toBeNull();
    expect(inPlane(xy, spatialMotion([0, 0, 0], [0, 0, 0], [0, 0, 1e-6]))).toBeNull();
  });
});

describe("sketch.move spatial", () => {
  // Value: protects=upstream sketch_modify_tests.rs:2866-2908 (a dimensioned rectangle lifted off its plane: each line a
  // two-point 3D curve under its own id, the dimensions released, the sketch 3D); fails_when=a line keeps its planar
  // form, gets a new id, lands elsewhere, or the reply misses promoted/released; why_new=step W2; seam=sketch.move.
  it("lifts a dimensioned rectangle: same ids, two fit points each, constraints released", () => {
    const ops = flat();
    const rect = newCurves(run(ops, "sketch.rectangle.two_point", { p0: [0, 0], p1: [20, 10] }));
    run(ops, "sketch.dimension", { entities: [rect[0]], value: 20 });
    run(ops, "sketch.dimension", { entities: [rect[1]], value: 10 });
    const extra = newCurves(run(ops, "sketch.line", { points: [[40, 30], [50, 30]] }))[0]!;
    const before = view(ops);
    const corners = new Map(rect.map((id) => {
      const c = before.curves.find((x) => x.id === id)! as { start: string; end: string };
      const at = (q: string) => before.points.find((p) => p.id === q)!.pos;
      return [id, [at(c.start), at(c.end)]] as const;
    }));
    const r = move(ops, { entities: rect, spatial: { rotation: [90, 0, 0], translate: [3, 4, 5], center: [0, 0, 0] } });
    expect(r.promoted).toEqual(rect);
    expect(r.removed_constraints).toBeGreaterThan(0);
    expect(r.released!.length).toBe(r.removed_constraints);
    expect(r.released!.map((x) => x.kind)).toContain("LinearDimension");
    expect([...r.released!.map((x) => x.id)].sort()).toEqual(r.released!.map((x) => x.id));
    const after = view(ops);
    expect(after.options?.three_d).toBe(true);
    for (const id of rect) {
      expect(after.curves.some((c) => c.id === id)).toBe(false);
      const w = wire(ops, id);
      expect(w.fit).toHaveLength(2);
      expect(w.exact).toBeUndefined();
      expect(w.pts).toEqual(w.fit);
      corners.get(id)!.forEach((p, i) => expectClose(w.fit[i]!, [p[0] + 3, 4, p[1] + 5], 1e-7));
    }
    expect(after.curves.some((c) => c.id === extra)).toBe(true);
    // The rectangle's corners meet: its four lines are joined there.
    expect(after.wireConstraints).toHaveLength(4);
    // One undo brings the planar rectangle back.
    must(ops.undo(meta(ops, "undo")));
    expect(view(ops).wires).toBeUndefined();
    expect(view(ops).curves.filter((c) => rect.includes(c.id))).toHaveLength(4);
  });

  // Value: protects=upstream sketch_modify_tests.rs:2910-2931 (a motion that keeps the plane is the planar move: the
  // dimension and the profile stay); fails_when=it promotes, or drops constraints; why_new=step W2; seam=sketch.move.
  it("stays planar when the motion keeps the plane", () => {
    const ops = flat();
    const rect = newCurves(run(ops, "sketch.rectangle.two_point", { p0: [10, 10], p1: [30, 20] }));
    run(ops, "sketch.dimension", { entities: [rect[0]], value: 20 });
    const cons = view(ops).constraints.length;
    const r = move(ops, { entities: rect, spatial: { rotation: [0, 0, 90], translate: [10, 20, 0], center: [10, 10, 0] } });
    expect(r.promoted).toEqual([]);
    expect(r.removed_constraints).toBe(0);
    const v = view(ops);
    expect(v.wires).toBeUndefined();
    expect(v.constraints).toHaveLength(cons);
    expect(v.profiles[0]!.area).toBeCloseTo(200, 6);
    const l = v.curves.find((c) => c.id === rect[0])! as { start: string };
    expectClose(v.points.find((p) => p.id === l.start)!.pos, [20, 30], 1e-6);
  });

  // Protects the planar form's ±MODEL_RANGE_MM bound on a world motion that stays in the sketch plane (the planar
  // shortcut). Each of `spatial`'s values is in range, but a half turn about a far centre and a shift take the sketch
  // origin 3e6 mm along X, which the planar form's own translate refuses; without the bound the line goes there.
  it("refuses an in-plane world move beyond the model range, and leaves the line where it was", () => {
    const ops = flat();
    const l = newCurves(run(ops, "sketch.line", { points: [[10, 0], [20, 0]] }))[0]!;
    const rev = ops.getState().revision;
    const before = view(ops).points;
    expect(refused(ops.execute("sketch.move", { entities: [l], spatial: { rotation: [0, 0, 180], center: [1e6, 0, 0], translate: [1e6, 0, 0] } }, meta(ops, "too far")), "BadParams").what).toMatch(/in its plane: a move within ±1000000 mm/);
    expect(ops.getState().revision).toBe(rev);
    expect(view(ops).points).toEqual(before);
    move(ops, { entities: [l], spatial: { translate: [5, 0, 0] } });
    const c = view(ops).curves.find((x) => x.id === l)! as { start: string };
    expectClose(view(ops).points.find((p) => p.id === c.start)!.pos, [15, 0], 1e-9);
  });

  // Value: protects=upstream sketch_modify_tests.rs:2933-2968 (a promoted line moved again keeps its id; its drawn points
  // move with the planar form's z and the world form); fails_when=a second move re-promotes or renames it, or a drawn
  // point lands elsewhere; why_new=step W2; seam=sketch.move.
  it("moves a promoted line again by its id and by its drawn points", () => {
    const ops = flat();
    const l = newCurves(run(ops, "sketch.line", { points: [[10, 0], [20, 0]] }))[0]!;
    move(ops, { entities: [l], spatial: { translate: [0, 0, 5] } });
    const r = move(ops, { entities: [l], spatial: { rotation: [0, 90, 0], center: [10, 0, 5] } });
    expect(r.promoted).toEqual([]);
    expect(view(ops).wires).toHaveLength(1);
    expectClose(wire(ops, l).fit[0]!, [10, 0, 5], 1e-7);
    expectClose(wire(ops, l).fit[1]!, [10, 0, -5], 1e-7);
    move(ops, { entities: [`${l}@1`], spatial: { translate: [13, 2, 13] } });
    expectClose(wire(ops, l).fit[0]!, [10, 0, 5], 1e-7);
    expectClose(wire(ops, l).fit[1]!, [23, 2, 8], 1e-7);
  });

  // Value: protects=upstream sketch_modify_tests.rs:2970-2997 and the plan's "done when" (a circle off its plane keeps
  // its exact shape, radius to 1e-9, no fit points; refusals leave the design as it was); fails_when=the circle is
  // sampled into fit points, its radius drifts, or a refused call changes the design; why_new=step W2; seam=sketch.move.
  it("keeps a circle exact, and refuses without changing anything", () => {
    const ops = flat();
    const c = newCurves(run(ops, "sketch.circle.center", { center: [10, 10], radius: 4 }))[0]!;
    move(ops, { entities: [c], spatial: { rotation: [90, 0, 0] } });
    const w = wire(ops, c);
    expect(w.fit).toEqual([]);
    expect(w.exact).toHaveLength(1);
    const e = w.exact![0]!;
    if (e.type !== "circle") throw new Error("a circle record");
    expect(Math.abs(e.radius - 4)).toBeLessThan(1e-9);
    expectClose(e.origin, [10, 0, 10], 1e-9);
    for (const q of w.pts) expect(Math.abs(Math.hypot(q[0] - 10, q[1], q[2] - 10) - 4)).toBeLessThan(1e-9);
    // No 3D constraint holds it: nothing joins a curve without fit points.
    expect(view(ops).wireConstraints).toBeUndefined();

    const constr = newCurves(run(ops, "sketch.line", { points: [[0, 30], [10, 30]], construction: true }))[0]!;
    const rev = ops.getState().revision;
    for (const params of [
      { entities: [constr], spatial: { translate: [0, 0, 1] } },
      { entities: [constr], translate: [1, 0], spatial: {} },
      { entities: [constr], angle: 0, spatial: {} },
      { entities: [constr], center: [0, 0], spatial: {} },
      { entities: [constr], z: 0, spatial: {} },
      { entities: [constr], spatial: false },
      { entities: [constr], spatial: null },
      { entities: [constr], spatial: { rotation: [0, "bad", 0] } },
      { entities: [constr], spatial: { translate: [0, 0] } },
      { entities: [constr], spatial: { center: null } },
      { entities: [constr], spatial: { translate: [0, 0, 1e100] } },
      { entities: [constr], spatial: { translate: { x: 0, y: 0, z: 1 } } },
      { entities: [constr], spatial: { translat: [0, 0, 1] } },
      { entities: ["origin"], spatial: { translate: [0, 0, 1] } },
      { entities: ["nothing"], spatial: { translate: [0, 0, 1] } },
    ]) {
      const e = refused(ops.execute("sketch.move", params, meta(ops, "refused")), "BadParams");
      expect(e.what.length).toBeGreaterThan(0);
    }
    expect(ops.getState().revision).toBe(rev);
  });

  // Value: protects=upstream sketch_modify_tests.rs:2999-3046 (a copy keeps the originals, mints fresh ids, releases
  // nothing; a duplicate pick copies once; the circle copy keeps radius 4 at (53, 4, 15)); fails_when=the originals
  // change, a pick is copied twice, or the copy lands elsewhere; why_new=step W2; seam=sketch.move copy.
  it("copies off the plane and keeps the originals", () => {
    const ops = flat();
    const rect = newCurves(run(ops, "sketch.rectangle.two_point", { p0: [10, 10], p1: [30, 20] }));
    run(ops, "sketch.dimension", { entities: [rect[0]], value: 20 });
    const c = newCurves(run(ops, "sketch.circle.center", { center: [50, 10], radius: 4 }))[0]!;
    const planar = structuredClone({ curves: view(ops).curves, points: view(ops).points, constraints: view(ops).constraints });
    const r = move(ops, { entities: [...rect, c, rect[0]], copy: true, spatial: { rotation: [90, 0, 0], translate: [3, 4, 5] } });
    expect(r.promoted).toHaveLength(5);
    expect(r.removed_constraints).toBe(0);
    expect(r.released).toEqual([]);
    expect(new Set(r.promoted).size).toBe(5);
    for (const id of r.promoted!) expect([...rect, c]).not.toContain(id);
    const v = view(ops);
    expect({ curves: v.curves, points: v.points, constraints: v.constraints }).toEqual(planar);
    expect(v.wires).toHaveLength(5);
    const circle = v.wires!.find((w) => w.exact?.length)!;
    const e = circle.exact![0]!;
    if (e.type !== "circle") throw new Error("a circle record");
    expect(e.radius).toBeCloseTo(4, 9);
    expectClose(e.origin, [53, 4, 15], 1e-7);
    // A cold replay of the log places the copies as they were made.
    const cold = PilotCadOps.fromEntries(kernel, solver, ops.entries().map((x) => x.entry));
    expect(cold.sketches().at(-1)!.wires).toEqual(v.wires);
    expect(cold.sketches().at(-1)!.options?.three_d).toBe(true);
  });

  // Value: protects=upstream sketch_modify_tests.rs:3048-3071 (fixed geometry may be copied but not moved; a copy of a
  // 3D curve is not "promoted"); fails_when=the fixed line moves, or the 3D copy is listed as promoted; why_new=step W2;
  // seam=sketch.move.
  it("copies fixed geometry, and copies a 3D curve without promoting it", () => {
    const ops = flat();
    const l = newCurves(run(ops, "sketch.line", { points: [[10, 0], [20, 0]] }))[0]!;
    run(ops, "sketch.constraint.fix", { entities: [`${l}.end`] });
    refused(ops.execute("sketch.move", { entities: [l], spatial: { translate: [0, 0, 5] } }, meta(ops, "a fixed line")), "BadParams");
    const first = move(ops, { entities: [l], copy: true, spatial: { translate: [0, 0, 5] } }).promoted![0]!;
    const r = move(ops, { entities: [first, first], copy: true, spatial: { rotation: [0, 90, 0], center: [10, 0, 5] } });
    expect(r.promoted).toEqual([]);
    const second = r.created!.wires![0]!;
    expect(second).not.toBe(first);
    expect(view(ops).wires).toHaveLength(2);
    expectClose(wire(ops, second).fit[0]!, [10, 0, 5], 1e-7);
    expectClose(wire(ops, second).fit[1]!, [10, 0, -5], 1e-7);
    expect(view(ops).curves.some((c) => c.id === l)).toBe(true);
  });

  // Value: protects=upstream sketch_modify_tests.rs:3073-3112 (an arc keeps its interval through a copy; an in-plane
  // motion moves planar picks the planar way and 3D picks rigidly in one step); fails_when=the arc's interval changes,
  // or a mixed pick promotes the planar line; why_new=step W2; seam=sketch.move.
  it("keeps an arc's interval, and moves planar and 3D picks together in the plane", () => {
    const ops = flat();
    const a = newCurves(run(ops, "sketch.arc.three_point", { start: [4, 0], through: [0, 4], end: [-4, 0] }))[0]!;
    move(ops, { entities: [a], spatial: { translate: [0, 0, 5] } });
    const src = wire(ops, a).exact![0]!;
    const copy = move(ops, { entities: [a], copy: true, spatial: { center: [0, 0, 5], rotation: [90, 0, 0] } }).created!.wires![0]!;
    const e = wire(ops, copy).exact![0]!;
    if (e.type !== "circle" || src.type !== "circle") throw new Error("circle records");
    expectClose([...e.interval], [...src.interval], 1e-12);
    expectClose([e.interval[0], e.interval[1]], [0, 180], 1e-9);
    expect(e.radius).toBeCloseTo(4, 9);
    expectClose(e.origin, [0, 0, 5], 1e-9);
    expect(Math.abs(e.y[2])).toBeGreaterThan(0.9999999);

    const ops2 = flat();
    const planar = newCurves(run(ops2, "sketch.line", { points: [[10, 10], [20, 10]] }))[0]!;
    const circle = newCurves(run(ops2, "sketch.circle.center", { center: [40, 10], radius: 5 }))[0]!;
    move(ops2, { entities: [circle], spatial: { translate: [0, 0, 5] } });
    const r = move(ops2, { entities: [planar, circle], spatial: { translate: [5, 0, 0] } });
    expect(r.promoted).toEqual([]);
    const v = view(ops2);
    const line = v.curves.find((c) => c.id === planar)! as { start: string };
    expectClose(v.points.find((p) => p.id === line.start)!.pos, [15, 10], 1e-6);
    const ce = v.wires!.find((w) => w.id === circle)!.exact![0]!;
    if (ce.type !== "circle") throw new Error("a circle record");
    expectClose(ce.origin, [45, 10, 5], 1e-9);
  });

  // Value: protects=upstream's spatial form on a lone point and on splines and ellipses (exact pieces); fails_when=a
  // point loses its id, a spline or an ellipse is sampled into fit points or lands elsewhere; why_new=step W2;
  // seam=sketch.move.
  it("promotes a lone point under its id, and splines and ellipses as exact pieces", () => {
    const ops = flat();
    const pt = run(ops, "sketch.point", { point: [3, 4] }).created!.points[0]!;
    const s = newCurves(run(ops, "sketch.spline.fit_point", { points: [[0, 10], [5, 14], [10, 10], [15, 12]] }))[0]!;
    const el = newCurves(run(ops, "sketch.ellipse", { center: [30, 0], major: [36, 0], minor_radius: 3 }))[0]!;
    const r = move(ops, { entities: [pt, s, el], spatial: { translate: [0, 0, 7] } });
    expect([...r.promoted!].sort()).toEqual([pt, s, el].sort());
    expectClose(wire(ops, pt).fit[0]!, [3, 4, 7], 1e-9);
    expect(wire(ops, s).exact!.every((e) => e.type === "bezier")).toBe(true);
    expect(wire(ops, s).fit).toEqual([]);
    expectClose(wire(ops, s).pts[0]!, [0, 10, 7], 1e-9);
    expectClose(wire(ops, s).pts.at(-1)!, [15, 12, 7], 1e-9);
    expect(wire(ops, el).exact).toHaveLength(4);
    for (const q of wire(ops, el).pts) {
      expect(q[2]).toBeCloseTo(7, 9);
      expect(((q[0] - 30) / 6) ** 2 + (q[1] / 3) ** 2).toBeCloseTo(1, 6);
    }
  });
});

describe("sketch.move z in a 3D sketch", () => {
  function open3d(): PilotCadOps {
    const ops = flat();
    run(ops, "sketch.options", { sketch_3d: true });
    return ops;
  }
  const only = (ops: PilotCadOps) => view(ops).wires ?? [];

  // Value: protects=upstream sketch_3d_frame_tests.rs:1625-1702 (a line, lone points and a picked spline point leave the
  // plane by z: the line as a fresh 3D line, a point as a 3D point, a spline bent at its picked point); fails_when=the
  // lifted curve lands elsewhere, keeps its planar form, or a point on an unpicked curve tears it off; why_new=step W2;
  // seam=sketch.move.
  it("lifts lines, lone points and a picked spline point", () => {
    const ops = open3d();
    const l = newCurves(run(ops, "sketch.line", { points: [[3, 3], [13, 3]] }))[0]!;
    move(ops, { entities: [l], translate: [1, 2], z: 4 });
    expect(view(ops).curves.some((c) => c.id === l)).toBe(false);
    expectClose(only(ops)[0]!.fit[0]!, [4, 5, 4], 1e-9);
    expectClose(only(ops)[0]!.fit[1]!, [14, 5, 4], 1e-9);

    const ops2 = open3d();
    const a = run(ops2, "sketch.point", { point: [2, 2] }).created!.points[0]!;
    const b = run(ops2, "sketch.point", { point: [5, 6] }).created!.points[0]!;
    move(ops2, { entities: [a, b], z: 3 });
    expect(only(ops2).map((w) => w.fit[0])).toEqual([[2, 2, 3], [5, 6, 3]]);
    expect(view(ops2).points.some((q) => q.id === a || q.id === b)).toBe(false);
    const c = run(ops2, "sketch.point", { point: [8, 1] }).created!.points[0]!;
    move(ops2, { entities: [c], z: -2, copy: true });
    expect(view(ops2).points.some((q) => q.id === c)).toBe(true);
    expect(only(ops2).some((w) => w.fit.length === 1 && w.fit[0]![2] === -2 && w.fit[0]![0] === 8)).toBe(true);
    const s = view(ops2).curves.length;
    const spline = newCurves(run(ops2, "sketch.spline.fit_point", { points: [[0, 10], [5, 14], [10, 10]] }))[0]!;
    const middle = (view(ops2).curves.find((x) => x.id === spline)! as unknown as { points: string[] }).points[1]!;
    move(ops2, { entities: [middle], z: 4 });
    expect(view(ops2).curves).toHaveLength(s);
    const bent = only(ops2).find((w) => w.fit.length === 3)!;
    expectClose(bent.fit[0]!, [0, 10, 0], 1e-9);
    expectClose(bent.fit[1]!, [5, 14, 4], 1e-9);
  });

  // Value: protects=upstream sketch_3d_frame_tests.rs:1704-1773 (an arc lifts as a drawn 3-point arc; a circle, an arc's
  // centre and a flat sketch are refused without changing anything); fails_when=the arc loses its exact shape, or a
  // refusal changes the design; why_new=step W2; seam=sketch.move.
  it("lifts an arc as a drawn 3D arc, and refuses circles, arc centres and flat sketches", () => {
    const ops = open3d();
    const arc = newCurves(run(ops, "sketch.arc.center_point", { center: [0, 0], start: [10, 0], end: [-10, 0] }))[0]!;
    const circle = newCurves(run(ops, "sketch.circle.center", { center: [40, 0], radius: 3 }))[0]!;
    const rev = ops.getState().revision;
    expect(refused(ops.execute("sketch.move", { entities: [circle], z: 2 }, meta(ops, "a circle")), "BadParams").what).toContain("is a circle");
    expect(refused(ops.execute("sketch.move", { entities: [`${arc}.center`], z: 3 }, meta(ops, "a centre")), "BadParams").what).toContain("centre of arc");
    expect(refused(ops.execute("sketch.move", { entities: [arc], z: 1e7 }, meta(ops, "too far")), "BadParams").what).toMatch(/\bz\b/);
    expect(ops.getState().revision).toBe(rev);
    move(ops, { entities: [arc], z: 5 });
    const w = only(ops).find((x) => x.arc)!;
    expectClose(w.fit[0]!, [10, 0, 5], 1e-9);
    expectClose(w.fit[1]!, [0, 10, 5], 1e-9);
    expectClose(w.fit[2]!, [-10, 0, 5], 1e-9);
    for (const q of w.pts) expect(Math.hypot(q[0], q[1])).toBeCloseTo(10, 6);

    const ops2 = flat();
    const l = newCurves(run(ops2, "sketch.line", { points: [[0, 0], [10, 0]] }))[0]!;
    const rev2 = ops2.getState().revision;
    expect(refused(ops2.execute("sketch.move", { entities: [l], translate: [1, 0], z: 2 }, meta(ops2, "flat")), "BadParams").what).toContain("3D Sketch");
    expect(ops2.getState().revision).toBe(rev2);
  });

  // Value: protects=upstream sketch_3d_frame_tests.rs:1775-1814, 2201-2227 (a copy by z keeps the original and mints a
  // fresh 3D curve; drawn 3D picks move by z, a joined end once); fails_when=the original moves, or a shared end moves
  // twice and tears the joint; why_new=step W2; seam=sketch.move.
  it("copies and moves 3D curves by z", () => {
    const ops = open3d();
    const planar = newCurves(run(ops, "sketch.line", { points: [[0, 0], [10, 0]] }))[0]!;
    const drawn = run(ops, "sketch.line3d", { points: [[0, 5, 1], [10, 5, 1]] }).created!.wires![0]!;
    const r = move(ops, { entities: [planar, drawn], copy: true, z: 3 });
    expect(r.created!.wires).toHaveLength(2);
    const fits = r.created!.wires!.map((id) => wire(ops, id).fit);
    expect(fits).toContainEqual([[0, 0, 3], [10, 0, 3]]);
    expect(fits).toContainEqual([[0, 5, 4], [10, 5, 4]]);
    expect(view(ops).curves.some((c) => c.id === planar)).toBe(true);
    expect(wire(ops, drawn).fit).toEqual([[0, 5, 1], [10, 5, 1]]);

    const ops2 = open3d();
    const [w1, w2] = run(ops2, "sketch.line3d", { points: [[0, 0, 0], [10, 0, 0], [10, 10, 0]] }).created!.wires!;
    move(ops2, { entities: [w1!, w2!], z: 2 });
    expect(wire(ops2, w1!).fit).toEqual([[0, 0, 2], [10, 0, 2]]);
    expect(wire(ops2, w2!).fit).toEqual([[10, 0, 2], [10, 10, 2]]);
    move(ops2, { entities: [`${w1}@0`], translate: [3, 0], z: 2 });
    expect(wire(ops2, w1!).fit[0]).toEqual([3, 0, 4]);
  });

  // Regressions from the code review of PR #82:
  // 1) Copying a drawn 3D arc by z updates `w.arc` to the moved position (matching inspect, pipe and cold replay).
  // 2) Planar sketch.move without `z` still moves 3D wires; `z: 0` with no translate/angle is refused.
  // 3) `origin` on a line is refused by `z` lift; existing 3D wires move by `z` even if `sketch_3d` was toggled off.
  // 4) In-plane spatial copy of a 3D wire when `sketch_3d` was off agrees between live and cold replay.
  // 5) Saved-file `loadedParamsError` rejects malformed `z` and `spatial` params on open.
  it("updates a copied 3D arc, moves 3D wires without z, guards origin and validates loaded params", () => {
    // 1) Copied 3D arc keeps moved `w.arc`, matches inspect and cold replay, and pipes at the new z.
    const ops = open3d();
    const a1 = run(ops, "sketch.arc3d", { start: [10, 0, 0], through: [0, 10, 0], end: [-10, 0, 0] }).created!.wires![0]!;
    const copied = must(ops.sketch.move({ entities: [a1], copy: true, z: 8 }, meta(ops, "copy 3D arc up"))).created!.wires![0]!;
    const inspected = must(ops.read("sketch.inspect", {})) as { wires: { id: string; arc: { center: Vec3; start: Vec3; end: Vec3; sweep_deg: number } | null }[] };
    const arcInfo = inspected.wires.find((x) => x.id === copied)!.arc!;
    expectClose(arcInfo.center, [0, 0, 8], 1e-9);
    expectClose(arcInfo.start, [10, 0, 8], 1e-9);
    expectClose(arcInfo.end, [-10, 0, 8], 1e-9);
    expect(arcInfo.sweep_deg).toBeCloseTo(180, 9);
    const cold = PilotCadOps.fromEntries(kernel, solver, ops.entries().map((x) => x.entry));
    expect(cold.sketches().at(-1)!.wires).toEqual(view(ops).wires);

    // 2) Planar move of a 3D wire with `z` omitted; no-op `z: 0` refused.
    move(ops, { entities: [copied], translate: [5, 0] });
    const inspected2 = must(ops.read("sketch.inspect", {})) as { wires: { id: string; arc: { center: Vec3 } | null }[] };
    expectClose(inspected2.wires.find((x) => x.id === copied)!.arc!.center, [5, 0, 8], 1e-9);
    refused(ops.execute("sketch.move", { entities: [copied], z: 0 }, meta(ops, "no-op z: 0")), "BadParams");

    // 3a) `origin` on a line is refused by lift instead of lifting the line off the origin.
    const ops2 = open3d();
    const lOrigin = newCurves(run(ops2, "sketch.line", { points: [[0, 0], [10, 0]] }))[0]!;
    refused(ops2.execute("sketch.move", { entities: ["origin"], z: 5 }, meta(ops2, "lift origin")), "BadParams");
    expect(view(ops2).curves.some((c) => c.id === lOrigin)).toBe(true);
    expect(view(ops2).wires).toBeUndefined();

    // 3b) Existing 3D wire still moves by `z` after `sketch_3d` is turned off.
    const w3 = run(ops2, "sketch.line3d", { points: [[0, 5, 1], [10, 5, 1]] }).created!.wires![0]!;
    run(ops2, "sketch.options", { sketch_3d: false });
    move(ops2, { entities: [w3], z: 4 });
    expectClose(wire(ops2, w3).fit[0]!, [0, 5, 5], 1e-9);

    // 4) In-plane spatial copy of a 3D wire when `sketch_3d` was off matches cold replay (`three_d: true`).
    move(ops2, { entities: [w3], copy: true, spatial: { translate: [2, 0, 0] } });
    expect(view(ops2).options?.three_d).toBe(true);
    const cold2 = PilotCadOps.fromEntries(kernel, solver, ops2.entries().map((x) => x.entry));
    expect(cold2.sketches().at(-1)!.options?.three_d).toBe(true);

    // 5) Loaded log validation rejects bad `z` and `spatial` on open (loadedParamsError), and accepts valid ones.
    expect(loadedParamsError("sketch.move", { entities: [a1], z: 8 })).toBeNull();
    expect(loadedParamsError("sketch.move", { entities: [a1], spatial: { translate: [0, 0, 5] } })).toBeNull();
    for (const badParams of [
      { entities: [a1], z: "bad" },
      { entities: [a1], spatial: "bad" },
      { entities: [a1], spatial: { unknown: [0, 0, 1] } },
      { entities: [a1], spatial: { translate: { x: 0, y: 0, z: 1 } } },
      { entities: [a1], translate: [1, 0], spatial: { translate: [0, 0, 1] } },
    ]) {
      expect(loadedParamsError("sketch.move", badParams)).toBeTruthy();
    }
  });
});
