// sketch.spline.handles: a fit spline's tangents said and read at its fit points. Adding handles leaves the curve alone; a
// direction that was set is held through solves, replays and amends of the spline; the solver sees the same curve as the
// sketch and the kernel do.

import { describe, expect, it } from "vitest";
import { DesignOps, type OpResult } from "../src/ops/cadops.js";
import { converted, documentOf } from "./solidcraft-support.js";
import { fitBeziers, handleBeziers, naturalHandles, periodicBeziers, splinePolyline } from "../src/sketch/curves.js";
import { isNatural } from "../src/sketch/splineHandles.js";
import type { Vec2 } from "../src/kernel/types.js";
import { expectClose, kernel, meta, must, refused, reopened, solver } from "./support.js";

type P = Record<string, any>;
type Said = Pick<OpResult, "created" | "feature"> & P;
const ID = "sketch.spline.handles";
const WAVE: Vec2[] = [[0, 0], [10, 8], [30, -4], [42, 3]];
const RING: Vec2[] = [[0, 0], [20, -6], [34, 9], [8, 21], [0, 0]];
const run = (ops: DesignOps, id: string, params: P = {}): Said => must(ops.execute(id, params, meta(ops, id))) as Said;
const no = (ops: DesignOps, id: string, params: P) => {
  const before = JSON.stringify(ops.entries()), e = refused(ops.execute(id, params, meta(ops, id)), "BadParams");
  expect(JSON.stringify(ops.entries())).toBe(before);
  return e.what;
};
const read = (ops: DesignOps, id: string, params: P = {}) => must(ops.read(id, params)) as P;
const shown = (ops: DesignOps) => read(ops, "sketch.inspect", { sketch: "S" });
const curve = (ops: DesignOps, id = "s1") => shown(ops)["curves"].find((c: P) => c["id"] === id) as P;
const at = (ops: DesignOps, id: string) => shown(ops)["points"].find((q: P) => q["id"] === id)?.at as [number, number];
const tangent = (ops: DesignOps, point: string, id = "s1") => curve(ops, id)["tangents"].find((t: P) => t["point"] === point) as P;
const replays = (ops: DesignOps) => expect(shown(reopened(ops))).toEqual(shown(ops));
/** The sketch's curve as its handles give it, sampled. */
const course = (ops: DesignOps, id = "s1") => { const c = curve(ops, id); return splinePolyline(c["points_at"], false, 3, c["periodic"], undefined, c["tangents"][0].handle ? c["tangents"].map((t: P) => at(ops, t["handle"])) : undefined); };

/** A sketch "S" with the spline s1 through `points`. */
function drawn(points: readonly Vec2[] = WAVE, periodic = false) {
  const ops = new DesignOps(kernel, solver);
  run(ops, "sketch.create", { plane: "XY", name: "S" });
  const made = run(ops, "sketch.spline.fit_point", { points, ...(periodic ? { periodic } : {}) });
  expect(made.created!.curves).toEqual(["s1"]);
  return { ops, step: made.feature!, points: curve(ops)["points"] as string[] };
}

describe("the curve through tangent handles", () => {
  it("is the natural one while the handles are", () => {
    for (const [points, periodic] of [[WAVE, false], [RING, true], [WAVE.slice(0, 2), false], [WAVE.slice(0, 3), false]] as const) {
      const was = periodic ? periodicBeziers(points) : fitBeziers(points), now = handleBeziers(points, naturalHandles(points, periodic), periodic);
      expect(now).toHaveLength(was.length);
      expectClose(now.flat(2), was.flat(2), 1e-12);
    }
  });
  it("goes through its points smoothly, in the direction each handle has", () => {
    const h = naturalHandles(WAVE, false).map((q, i): Vec2 => (i === 1 ? [13, 8] : q)), p = handleBeziers(WAVE, h, false);
    // Level at the second point, on both sides, by the chords' proportion.
    expectClose([p[0]![2]![1], p[1]![1]![1]], [8, 8], 1e-12);
    expect(p[1]![1]![0]).toBeGreaterThan(10);
    expect(p[0]![2]![0]).toBeLessThan(10);
  });
});

describe(ID, () => {
  it("adds a handle and a line at each fit point, and the curve stays", () => {
    for (const [points, periodic] of [[WAVE, false], [RING, true]] as const) {
      const { ops } = drawn(points, periodic), before = course(ops), dof = shown(ops)["dof"];
      const told = curve(ops)["tangents"] as P[];
      const r = run(ops, ID, { curve: "s1" });
      expect(r["moved"].mm).toBeLessThan(1e-9);
      expect(r).toMatchObject({ curve: "s1", natural: true });
      expect(r["handles"]).toHaveLength(4);
      expect(r["handles"][0]).toMatchObject({ point: "s1.start", handle: "s1.h1", line: "s1t1" });
      expectClose(course(ops).flat(), before.flat(), 1e-9);
      // What the read said before the handles is what it says with them.
      (curve(ops)["tangents"] as P[]).forEach((t, i) => { expectClose([t["direction"], t["strength"]], [told[i]!["direction"], told[i]!["strength"]], 1e-9); });
      expect(shown(ops)["dof"]).toBe(dof + 8);
      // Once more: nothing to add, and no step.
      const entries = ops.entries().length;
      expect(run(ops, ID, { curve: "s1" }).feature).toBe("");
      expect(ops.entries().length).toBe(entries);
      replays(ops);
      must(ops.undo(meta(ops, "undo")));
      expect(curve(ops)["tangents"][0].handle).toBeUndefined();
    }
  });

  it("sets a direction and a strength at the points named, and leaves the tangents at the others", () => {
    const { ops, points } = drawn(), before = curve(ops)["tangents"] as P[];
    const r = run(ops, ID, { curve: "s1", set: [{ point: points[1], direction: 0 }, { point: points[3], direction: 90, strength: 1.5 }] });
    expect(r["natural"]).toBe(false);
    expect(r["moved"].mm).toBeGreaterThan(0.1);
    expect(r["handles"].map((h: P) => h["reached"])).toEqual([undefined, true, undefined, true]);
    const now = curve(ops)["tangents"] as P[];
    expectClose([now[1]!["direction"], now[1]!["strength"]], [0, before[1]!["strength"]], 1e-9);
    expectClose([now[3]!["direction"], now[3]!["strength"]], [90, 1.5], 1e-9);
    for (const i of [0, 2]) expectClose([now[i]!["direction"], now[i]!["strength"]], [before[i]!["direction"], before[i]!["strength"]], 1e-9);
    // A direction set apart from its neighbours bends the curve otherwise on either side.
    expect(Math.abs(now[1]!["curvature"][0] - now[1]!["curvature"][1])).toBeGreaterThan(1e-3);
    // A strength alone keeps the direction.
    run(ops, ID, { curve: "s1", set: [{ point: points[3], strength: 0.5 }] });
    expectClose([tangent(ops, points[3]!)["direction"], tangent(ops, points[3]!)["strength"]], [90, 0.5], 1e-9);
    replays(ops);
  });

  it("takes a handle along with its fit point, natural while nobody set one", () => {
    const { ops, points } = drawn();
    run(ops, ID, { curve: "s1" });
    run(ops, "sketch.move_points", { moves: [{ point: points[1], to: [12, 14] }] });
    expectClose(course(ops).flat(), splinePolyline([WAVE[0]!, [12, 14], WAVE[2]!, WAVE[3]!], false, 3, false).flat(), 1e-6);
    run(ops, ID, { curve: "s1", set: [{ point: points[1], direction: 10 }] });
    const offset = () => { const p = at(ops, points[1]!), h = at(ops, "s1.h2"); return [h[0] - p[0], h[1] - p[1]]; };
    const was = offset(), others = at(ops, "s1.h3");
    run(ops, "sketch.dimension", { entities: [points[1], "x"], type: "distance", value: 20 });
    expectClose(at(ops, points[1]!)[1], 20, 1e-6);
    expectClose(offset(), was, 1e-6);
    expectClose(at(ops, "s1.h3"), others, 1e-9);
    replays(ops);
  });

  it("takes a handle set far from the sketch's origin for set", () => {
    const far = WAVE.map(([x, y]): Vec2 => [x + 800_000, y]), h = naturalHandles(far, false);
    expect(isNatural(far, h, false)).toBe(true);
    for (const by of [0.5, 1e-3]) expect(isNatural(far, h.map((q, i): Vec2 => (i === 1 ? [q[0], q[1] + by] : q)), false)).toBe(false);
  });

  it("holds a direction by a constraint on the handle's line, and the solver sees the same curve", () => {
    const { ops, points } = drawn();
    run(ops, ID, { curve: "s1", set: [{ point: points[1], direction: 25 }] });
    run(ops, "sketch.constraint.horizontal_vertical", { line: "s1t2" });
    expectClose(Math.abs(Math.sin((tangent(ops, points[1]!)["direction"] * Math.PI) / 180)), 0, 1e-7);
    // Moved, the point takes the level tangent along.
    run(ops, "sketch.move_points", { moves: [{ point: points[1], to: [14, 11] }] });
    expectClose(at(ops, points[1]!), [14, 11], 1e-6);
    expectClose(at(ops, "s1.h2")[1], at(ops, points[1]!)[1], 1e-7);
    // A point held on the curve lies on the curve the sketch draws.
    const q = run(ops, "sketch.point", { point: [22, 9] }).created!.points[0]!;
    run(ops, "sketch.constraint.coincident", { a: q, b: "s1" });
    const on = at(ops, q), line = course(ops);
    const off = Math.min(...line.slice(1).map((b, i) => { const a = line[i]!, d = [b[0] - a[0], b[1] - a[1]], t = Math.min(1, Math.max(0, ((on[0] - a[0]) * d[0]! + (on[1] - a[1]) * d[1]!) / (d[0]! ** 2 + d[1]! ** 2))); return Math.hypot(a[0] + t * d[0]! - on[0], a[1] + t * d[1]! - on[1]); }));
    expect(off).toBeLessThan(5e-3);
    // A set against what is held says it was not reached.
    const r = run(ops, ID, { curve: "s1", set: [{ point: points[1], direction: 45 }] });
    expect(r["handles"][1].reached).toBe(false);
    expect(shown(ops)["status"]).toBe("solved");
    replays(ops);
  });

  it("holds a line tangent, and an arc with the same curvature, at an end whose handle says how it leaves", () => {
    const { ops, points } = drawn();
    const l = run(ops, "sketch.line", { points: [points[3], [60, 20]], connect: false }).created!.curves[0]!;
    run(ops, ID, { curve: "s1", set: [{ point: points[3], direction: 45 }] });
    run(ops, "sketch.constraint.tangent", { a: "s1", b: l });
    const c = curve(ops, l), way = (Math.atan2(c["end_at"][1] - c["start_at"][1], c["end_at"][0] - c["start_at"][0]) * 180) / Math.PI;
    expectClose(tangent(ops, points[3]!)["direction"], way, 1e-5);
    const arc = drawn(), a = run(arc.ops, "sketch.arc.three_point", { start: arc.points[0], end: [-20, -14], through: [-9, -9] }).created!.curves[0]!;
    expect(no(arc.ops, "sketch.constraint.curvature", { a, b: "s1" })).toMatch(/ends straight.*sketch.spline.handles/);
    run(arc.ops, ID, { curve: "s1" });
    run(arc.ops, "sketch.constraint.curvature", { a, b: "s1" });
    expectClose(Math.abs(tangent(arc.ops, arc.points[0]!)["curvature"][1]), 1 / curve(arc.ops, a)["radius"], 1e-5);
    replays(arc.ops);
  });

  it("follows an amend of the spline's own points, more or fewer of them too", () => {
    const { ops, step, points } = drawn();
    run(ops, ID, { curve: "s1", set: [{ point: points[1], direction: 0, strength: 1 }] });
    for (const to of [[[0, 0], [12, 20], [30, -4], [42, 3]], [[0, 0], [12, 20], [30, -4], [42, 3], [60, 0]], [[0, 0], [12, 20], [30, -4]]] as Vec2[][]) {
      must(ops.amend(step, { points: to }, meta(ops, "other points")));
      expect(curve(ops)["tangents"]).toHaveLength(to.length);
      expectClose([tangent(ops, points[1]!)["direction"], tangent(ops, points[1]!)["strength"]], [0, 1], 1e-9);
      const natural = naturalHandles(to, false);
      expectClose(at(ops, "s1.h1"), natural[0]!, 1e-9);
    }
    replays(ops);
  });

  it("keeps the curve when the spline is reversed, copied, mirrored, moved or stretched", () => {
    const { ops, points } = drawn();
    run(ops, ID, { curve: "s1", set: [{ point: points[1], direction: -20, strength: 1.4 }, { point: points[3], direction: 80 }] });
    const was = course(ops);
    run(ops, "sketch.spline.reverse", { curve: "s1" });
    expectClose(course(ops).flat(), [...was].reverse().flat(), 1e-9);
    expectClose(tangent(ops, points[1]!)["direction"], 160, 1e-9);
    run(ops, "sketch.spline.reverse", { curve: "s1" });
    expectClose(course(ops).flat(), was.flat(), 1e-9);
    const axis = run(ops, "sketch.line", { points: [[0, -30], [10, -30]], connect: false, construction: true }).created!.curves[0]!;
    const mirrored = run(ops, "sketch.mirror", { entities: ["s1"], line: axis }).created!.curves[0]!;
    expectClose(course(ops, mirrored).flat(), was.flatMap(([x, y]) => [x, -60 - y]), 1e-6);
    const moved = run(ops, "sketch.move", { entities: ["s1"], translate: [5, 60], copy: true }).created!.curves[0]!;
    expectClose(course(ops, moved).flat(), was.flatMap(([x, y]) => [x + 5, y + 60]), 1e-6);
    replays(ops);
    const ring = drawn(RING, true);
    run(ring.ops, ID, { curve: "s1", set: [{ point: ring.points[2], direction: 100 }] });
    const round = course(ring.ops), from = round.map((q) => q.join());
    run(ring.ops, "sketch.spline.reverse", { curve: "s1" });
    expect(from.length).toBe(course(ring.ops).length);
    expectClose(course(ring.ops).flat(), [...round].reverse().flat(), 1e-9);
  });

  it("keeps the curve in the copies of a pattern and under a stretch of its own in each direction", () => {
    const { ops, points } = drawn();
    run(ops, ID, { curve: "s1", set: [{ point: points[1], direction: -20, strength: 1.4 }] });
    const was = course(ops);
    const row = run(ops, "sketch.pattern.rectangular", { entities: ["s1"], count: 3, spacing: 60 }).created!.curves;
    expect(row).toHaveLength(2);
    row.forEach((id: string, i: number) => expectClose(course(ops, id).flat(), was.flatMap(([x, y]) => [x + 60 * (i + 1), y]), 1e-6));
    replays(ops);
    // Stretched, the curve is the stretched one, whatever it is made of then.
    const alone = drawn();
    run(alone.ops, ID, { curve: "s1", set: [{ point: alone.points[1], direction: -20, strength: 1.4 }] });
    run(alone.ops, "sketch.transform", { entities: ["s1"], scale_x: 2, scale_y: 0.5, center: [0, 0] });
    const spline = curve(alone.ops);
    expect(spline).toMatchObject({ control: true });
    const now = splinePolyline(spline["points_at"], true, 3, false, spline["points_at"].map(() => 1)), to = was.map(([x, y]) => [2 * x, y / 2] as Vec2);
    for (const q of to) {
      const off = Math.min(...now.slice(1).map((b, i) => { const a = now[i]!, d = [b[0] - a[0], b[1] - a[1]], t = Math.min(1, Math.max(0, ((q[0] - a[0]) * d[0]! + (q[1] - a[1]) * d[1]!) / (d[0]! ** 2 + d[1]! ** 2))); return Math.hypot(a[0] + t * d[0]! - q[0], a[1] + t * d[1]! - q[1]); }));
      expect(off).toBeLessThan(0.02);
    }
    replays(alone.ops);
  });

  it("is drawn with its handles by sketch.insert_geometry, which refuses too few of them", () => {
    const { ops, points } = drawn();
    run(ops, ID, { curve: "s1", set: [{ point: points[1], direction: -20, strength: 1.4 }] });
    const was = course(ops), places = [...points.map((p) => at(ops, p)), ...[1, 2, 3, 4].map((i) => at(ops, `s1.h${i}`))];
    const to = new DesignOps(kernel, solver);
    run(to, "sketch.create", { plane: "XY", name: "S" });
    const given = { points: places.map((p, i) => ({ id: `q${i}`, at: p })), curves: [{ id: "k", type: "spline", points: ["q0", "q1", "q2", "q3"], handles: ["q4", "q5", "q6", "q7"] }] };
    const made = run(to, "sketch.insert_geometry", given);
    expectClose(course(to, made.created!.curves[0]!).flat(), was.flat(), 1e-9);
    replays(to);
    no(to, "sketch.insert_geometry", { ...given, curves: [{ ...given.curves[0], handles: ["q4", "q5"] }] });
  });

  it("comes with an imported solidcraft sketch", async () => {
    const at4: Vec2[] = [[12, 10], [18, 14], [38, -9], [50, 8]];
    const points = [{ id: "origin", pos: [0, 0], fixed: true }, ...[...WAVE, ...at4].map((pos, i) => ({ id: `p${i}`, pos, fixed: false }))];
    const file = (handles: number[]) => documentOf([{ id: 1, type: "sketch", name: "S", plane: { type: "origin", name: "XY" }, sketch: { points, curves: [{ id: "s", type: "spline", pts: [1, 2, 3, 4], handles, construction: false }], constraints: [] } }]);
    const { ops, report } = await converted(file([5, 6, 7, 8]));
    const curves = read(ops, "sketch.inspect", { sketch: "S" })["curves"];
    expect(curves[0].tangents).toHaveLength(4);
    expect(JSON.stringify(report)).not.toMatch(/tangent handles/);
    expectClose(course(ops, curves[0].id).flat(), splinePolyline(WAVE, false, 3, false, undefined, at4).flat(), 1e-6);
    expect(JSON.stringify((await converted(file([5, 6]))).report)).toMatch(/tangent handles that don't fit/);
  });

  it("gives the features on the sketch the curve it shows", () => {
    const { ops, points } = drawn();
    run(ops, "sketch.line", { points: [points[3], [42, -20], [0, -20], points[0]], connect: false });
    run(ops, ID, { curve: "s1" });
    run(ops, "sketch.finish");
    run(ops, "solid.extrude", { distance: 1, name: "Plate" });
    const area = () => { const c = [...course(ops)].reverse(), p = [...c, [0, -20], [42, -20]] as Vec2[]; return Math.abs(p.reduce((s, a, i) => { const b = p[(i + 1) % p.length]!; return s + a[0] * b[1] - a[1] * b[0]; }, 0)) / 2; };
    const volume = () => read(ops, "inspect.measure", { body: "Plate" })["bodies"][0].measures.volume_mm3 as number;
    const natural = volume();
    expect(Math.abs(natural - area()) / natural).toBeLessThan(1e-3);
    run(ops, ID, { sketch: "S", curve: "s1", set: [{ point: points[1], direction: 70, strength: 2 }] });
    expect(Math.abs(volume() - natural)).toBeGreaterThan(1);
    expect(Math.abs(volume() - area()) / natural).toBeLessThan(1e-3);
  });

  it("lets go of its handles only when told to, and they go with the spline", () => {
    const { ops, points } = drawn(), before = course(ops);
    run(ops, ID, { curve: "s1", set: [{ point: points[1], direction: 0 }] });
    expect(no(ops, "sketch.delete", { entities: ["s1.h2"] })).toMatch(/tangent handle of `s1`.*remove/);
    // A line of theirs is only a line, and comes back when asked for.
    run(ops, "sketch.delete", { entities: ["s1t2"] });
    expect(tangent(ops, points[1]!)["line"]).toBeUndefined();
    expect(run(ops, ID, { curve: "s1" })["handles"][1].line).toBe("s1t2");
    const r = run(ops, ID, { curve: "s1", remove: true });
    expect(r).toMatchObject({ handles: [], natural: true });
    expect(r["moved"].mm).toBeGreaterThan(0.1);
    expectClose(course(ops).flat(), before.flat(), 1e-9);
    expect(shown(ops)["points"].map((p: P) => p["id"])).toEqual(["origin", ...points]);
    run(ops, ID, { curve: "s1" });
    run(ops, "sketch.delete", { entities: ["s1"] });
    expect(shown(ops)).toMatchObject({ curves: [], points: [{ id: "origin" }] });
    replays(ops);
  });

  it("refuses what has no tangents to set", () => {
    const { ops, points } = drawn();
    const control = run(ops, "sketch.spline.control_point", { points: [[0, 50], [10, 60], [20, 50], [30, 60]] }).created!.curves[0]!;
    const line = run(ops, "sketch.line", { points: [[0, 80], [10, 80]] }).created!.curves[0]!;
    expect(no(ops, ID, { curve: control })).toMatch(/control points/);
    expect(no(ops, ID, { curve: line })).toMatch(/not a spline/);
    expect(no(ops, ID, { curve: "s1", remove: true })).toMatch(/no tangent handles/);
    expect(no(ops, ID, { curve: "s1", set: [{ point: `${line}.start`, direction: 0 }] })).toMatch(/no fit point of `s1`/);
    expect(no(ops, ID, { curve: "s1", set: [{ point: points[0], direction: 0 }, { point: "s1.start", direction: 5 }] })).toMatch(/listed twice/);
    no(ops, ID, { curve: "s1", set: [{ point: points[0] }] });
    no(ops, ID, { curve: "s1", set: [{ point: points[0], strength: 0 }] });
    no(ops, ID, { curve: "s1", remove: true, set: [{ point: points[0], direction: 0 }] });
    const formula = run(ops, "sketch.equation_curve", { explicit: true, y: "sin(36 * x) + 90", start: 0, end: 10 }).created!.curves[0]!;
    expect(no(ops, ID, { curve: formula })).toMatch(/formula/);
    run(ops, ID, { curve: "s1" });
    run(ops, "sketch.constraint.fix", { entity: "s1.h1", fixed: true });
    expect(no(ops, ID, { curve: "s1", set: [{ point: points[0], direction: 0 }] })).toMatch(/is fixed/);
  });
});
