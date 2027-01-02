// The sketch edits and reads of src/ops/commands/sketchEdits.ts and sketchReads.ts: merging, moving, detaching, groups,
// splines, blends, construction lines, tolerances and links. The cases are those of upstream's tests (ca999a7d:
// crates/engine/src/cmd/sketch.rs, sketch_merge_lines.rs, sketch_create.rs, sketch_construction.rs, sketch_ends.rs and
// sketch_links.rs); the numbers are worked out by hand.

import { describe, expect, it } from "vitest";
import { DesignOps, type OpResult } from "../src/ops/cadops.js";
import { bezierDerivative } from "../src/sketch/arcWalk.js";
import { expectClose, kernel, meta, must, refused, reopened, solver } from "./support.js";

type P = Record<string, unknown>;
type V = [number, number];
/** A reply: the keys every change answers, and the command's own. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Said = Pick<OpResult, "created" | "feature"> & Record<string, any>;
const run = (ops: DesignOps, id: string, params: P = {}): Said => must(ops.execute(id, params, meta(ops, id))) as Said;
const no = (ops: DesignOps, id: string, params: P) => {
  const before = JSON.stringify(ops.entries());
  const e = refused(ops.execute(id, params, meta(ops, id)), "BadParams");
  expect(JSON.stringify(ops.entries())).toBe(before);
  return e;
};
const read = (ops: DesignOps, id: string, params: P = {}) => must(ops.read(id, params)) as unknown as Record<string, never>;
const design = () => new DesignOps(kernel, solver);
/** A design with a sketch on XY open. */
const sketching = (): DesignOps => {
  const ops = design();
  run(ops, "sketch.create", { plane: "XY", name: "S" });
  return ops;
};
const inspect = (ops: DesignOps, sketch?: string) => read(ops, "sketch.inspect", sketch ? { sketch } : {}) as unknown as { points: { id: string; at: V; link: string | null }[]; curves: (P & { id: string })[]; constraints: (P & { id: string; type: string })[]; links: P[] };
const at = (ops: DesignOps, id: string, sketch?: string): V => inspect(ops, sketch).points.find((q) => q.id === id)!.at;
const line = (ops: DesignOps, ...points: unknown[]): string[] => run(ops, "sketch.line", { points, connect: false }).created!.curves;
const near = (a: readonly number[], b: readonly number[], tolerance = 1e-6) => a.forEach((x, i) => expectClose(x, b[i]!, tolerance));
const areaOf = (ops: DesignOps, body: string) => (read(ops, "inspect.measure", { body }) as unknown as { bodies: { measures: { area_mm2: number } }[] }).bodies[0]!.measures.area_mm2;
const kinds = (ops: DesignOps, sketch?: string) => inspect(ops, sketch).constraints.map((c) => c.type).sort();

describe("sketch.merge_lines", () => {
  it("makes one line of three that run on, and holds what held them", () => {
    const ops = sketching();
    const [a, b, c] = line(ops, [0, 0], [10, 0], [25, 0], [30, 0]) as [string, string, string];
    run(ops, "sketch.dimension", { entities: [a], value: 10 });
    for (const l of [a, b, c]) run(ops, "sketch.constraint.horizontal_vertical", { line: l, mode: "horizontal" });
    // A line that hangs on the joint between the second and the third.
    const [d] = line(ops, inspect(ops).curves.find((x) => x.id === c)!["start"], [25, 8]) as [string];
    const r = run(ops, "sketch.merge_lines", { curves: [b, a, c] });
    expect(r).toMatchObject({ line: b, removed: [a, c] });
    const now = inspect(ops);
    expect(now.curves.map((x) => x.id).sort()).toEqual([b, d].sort());
    const l = now.curves.find((x) => x.id === b)!;
    near(at(ops, l["start"] as string), [0, 0]);
    near(at(ops, l["end"] as string), [30, 0]);
    // Its length went, its direction stays once, and the joint another line uses is held on it.
    expect(kinds(ops)).toEqual(["horizontal", "point_on_curve"]);
    expect(at(ops, now.curves.find((x) => x.id === d)!["start"] as string)).toEqual([25, 0]);
  });

  it("refuses lines that are not one straight line end to end", () => {
    const ops = sketching();
    const [a, b] = line(ops, [0, 0], [10, 0], [10, 10]) as [string, string], [c] = line(ops, [20, 0], [30, 0]) as [string];
    expect(no(ops, "sketch.merge_lines", { curves: [a, b] }).what).toMatch(/one straight line/);
    expect(no(ops, "sketch.merge_lines", { curves: [a, c] }).what).toMatch(/end to end/);
    no(ops, "sketch.merge_lines", { curves: [a] });
  });

  it("keeps a feature that named a line that went", () => {
    const ops = sketching();
    const [a, b] = line(ops, [0, 0], [10, 0], [30, 0]) as [string, string];
    run(ops, "sketch.finish");
    run(ops, "surface.extrude", { distance: 5, curves: [b], name: "Wall" });
    // With no sketch open, the finished one is opened, changed and finished again, as one undo.
    const entries = ops.entries().length, head = ops.getState().head;
    const r = run(ops, "sketch.merge_lines", { curves: [a, b], sketch: "S" });
    expect(r).toMatchObject({ line: a, removed: [b] });
    expect(ops.entries().length).toBe(entries + 3);
    refused(ops.read("sketch.inspect", {}), "Disabled");
    expectClose(areaOf(ops, "Wall"), 150, 1e-6);
    must(ops.undo(meta(ops, "undo")));
    expect(ops.getState().head).toBe(head);
    expectClose(areaOf(ops, "Wall"), 100, 1e-6);
  });
});

describe("sketch.move_points", () => {
  it("moves points found by name or place, and says where each ended", () => {
    const ops = sketching();
    const [a] = line(ops, [0, 0], [10, 0]) as [string];
    const [b] = line(ops, [0, 20], [10, 20]) as [string];
    run(ops, "sketch.constraint.horizontal_vertical", { line: b, mode: "horizontal" });
    run(ops, "sketch.constraint.fix", { entity: `${b}.start`, fixed: true });
    const r = run(ops, "sketch.move_points", { moves: [{ near: [10.05, 0], to: [12, 5] }, { point: `${b}.end`, to: [15, 25] }] });
    const moved = r["moved"] as { point: string; at: V; reached: boolean }[];
    expect(moved[0]).toMatchObject({ reached: true });
    near(moved[0]!.at, [12, 5]);
    // The second can only slide along its line.
    expect(moved[1]!.reached).toBe(false);
    near(moved[1]!.at, [15, 20], 1e-3);
    near(at(ops, `${a}.end`), [12, 5]);
    expect(reopened(ops).getState().steps.every((s) => s.status === "ok")).toBe(true);
  });

  it("refuses a place no point, or more than one, is near", () => {
    const ops = sketching();
    line(ops, [0, 5], [10, 5]);
    expect(no(ops, "sketch.move_points", { moves: [{ near: [50, 50], to: [0, 0] }] }).what).toMatch(/no sketch point within 0.1 mm/);
    expect(no(ops, "sketch.move_points", { moves: [{ near: [5, 5], to: [0, 0] }], tolerance: 6 }).what).toMatch(/two sketch points are as close/);
    no(ops, "sketch.move_points", { moves: [{ to: [0, 0] }] });
    no(ops, "sketch.move_points", { moves: [] });
  });
});

describe("sketch.detach_point", () => {
  it("gives a line its own corner, moved along it or by an offset", () => {
    const ops = sketching();
    const [a, b] = line(ops, [0, 0], [10, 0], [10, 10]) as [string, string];
    const corner = inspect(ops).curves.find((c) => c.id === a)!["end"] as string;
    const r = run(ops, "sketch.detach_point", { curve: b, point: corner, distance: 2 });
    near(at(ops, r["point"] as string), [10, 2]);
    near(at(ops, inspect(ops).curves.find((c) => c.id === a)!["end"] as string), [10, 0]);
    expect(no(ops, "sketch.detach_point", { curve: b, point: r["point"] }).what).toMatch(/not shared/);
    run(ops, "sketch.constraint.coincident", { a: `${a}.end`, b: `${b}.start` });
  });

  it("takes away the Coincidents of a point only they tie", () => {
    const ops = sketching();
    const [a] = line(ops, [0, 0], [10, 0]) as [string];
    const c = run(ops, "sketch.circle.center", { center: [20, 0], radius: 3 }).created!.curves[0]!;
    const q = run(ops, "sketch.point", { point: [5, 5], connect: false }).created!.points[0]!;
    const tie = run(ops, "sketch.constraint.coincident", { a: q, b: `${a}.end` }).created!.constraints;
    expect(tie).toHaveLength(1);
    const r = run(ops, "sketch.detach_point", { curve: a, point: `${a}.end`, offset: [0, 3] });
    expect(r["detached_coincident"]).toEqual(tie);
    near(at(ops, `${a}.end`), [(at(ops, q))[0], at(ops, q)[1] + 3]);
    no(ops, "sketch.detach_point", { curve: c, point: `${a}.end` });
  });
});

describe("sketch.unlink_curve_group", () => {
  it("frees the middle of a group and holds the two sides together", () => {
    const ops = sketching();
    const radii = [3, 4, 5].map((radius, i) => run(ops, "sketch.circle.center", { center: [i * 20, 7], radius }).created!.curves[0]!) as [string, string, string];
    const k1 = run(ops, "sketch.constraint.equal", { a: radii[0], b: radii[1] }).created!.constraints[0]!;
    const k2 = run(ops, "sketch.constraint.equal", { a: radii[1], b: radii[2] }).created!.constraints[0]!;
    const r = run(ops, "sketch.unlink_curve_group", { curve: radii[1], kind: "equal" });
    expect(r["removed"]).toEqual([k1, k2]);
    expect(r["added"]).toHaveLength(1);
    expect(inspect(ops).constraints).toMatchObject([{ type: "equal", a: radii[0], b: radii[2] }]);
    expect(no(ops, "sketch.unlink_curve_group", { curve: radii[1], kind: "equal" }).what).toMatch(/no equal constraint/);
    no(ops, "sketch.unlink_curve_group", { curve: radii[0], kind: "parallel" });
  });
});

describe("the splines", () => {
  it("turns a spline round and keeps its points", () => {
    const ops = sketching();
    const s = run(ops, "sketch.spline.fit_point", { points: [[0, 0], [10, 5], [20, 0]] }).created!.curves[0]!;
    const was = inspect(ops).curves[0]!["points"] as string[];
    expect(run(ops, "sketch.spline.reverse", { curve: s })["curve"]).toBe(s);
    expect(inspect(ops).curves[0]!["points"]).toEqual([...was].reverse());
    const [l] = line(ops, [0, 30], [5, 30]) as [string];
    expect(no(ops, "sketch.spline.reverse", { curve: l }).what).toMatch(/not a spline/);
  });

  it("fits a spline through few of many points, all within the tolerance", () => {
    const ops = sketching();
    const points = Array.from({ length: 200 }, (_, i): V => [i / 4, 5 * Math.sin(i / 20)]);
    const coarse = run(ops, "sketch.spline.fit_tolerance", { points, tolerance: 0.05 }), fine = run(ops, "sketch.spline.fit_tolerance", { points: points.map(([x, y]) => [x, y + 50]), tolerance: 0.0005 });
    expect(coarse["deviation"]).toBeLessThanOrEqual(0.05);
    expect(fine["deviation"]).toBeLessThanOrEqual(0.0005);
    expect(coarse["points"] as number).toBeLessThan(fine["points"] as number);
    expect(fine["points"] as number).toBeLessThan(60);
    const ring = Array.from({ length: 90 }, (_, i): V => [20 * Math.cos((i * Math.PI) / 45), 100 + 20 * Math.sin((i * Math.PI) / 45)]);
    const closed = run(ops, "sketch.spline.fit_tolerance", { points: ring, periodic: true });
    expect(closed["deviation"]).toBeLessThanOrEqual(0.01);
    expect(inspect(ops).curves.find((c) => c.id === (closed["curve"] as string))!["periodic"]).toBe(true);
    no(ops, "sketch.spline.fit_tolerance", { points, tolerance: 20 });
    no(ops, "sketch.spline.fit_tolerance", { points: [[1, 1], [1, 1]] });
  });

  it("takes ten thousand points in reasonable time", () => {
    const ops = sketching();
    const points = Array.from({ length: 10_000 }, (_, i): V => [i / 50, 10 * Math.sin(i / 400) + 3 * Math.cos(i / 130)]);
    const from = performance.now();
    const r = run(ops, "sketch.spline.fit_tolerance", { points, tolerance: 0.01 });
    expect(r["deviation"]).toBeLessThanOrEqual(0.01);
    expect(performance.now() - from).toBeLessThan(20_000);
  });
});

describe("sketch.blend_curve", () => {
  const ends = (continuity?: string) => {
    const ops = sketching();
    const [a] = line(ops, [0, 0], [2, 0]) as [string], [b] = line(ops, [20, 10], [20, 12]) as [string];
    const r = run(ops, "sketch.blend_curve", { a: `${a}.end`, b: `${b}.start`, ...(continuity ? { continuity } : {}) });
    return { ops, a, b, r, curve: inspect(ops).curves.find((c) => c.id === (r["curve"] as string))! };
  };

  it("is tangent to both curves with g1 and follows them", () => {
    const { ops, a, b, curve } = ends();
    expect(curve).toMatchObject({ control: true, degree: 3 });
    expect(kinds(ops)).toEqual(["tangent", "tangent"]);
    const places = (curve["points"] as string[]).map((p) => at(ops, p));
    near(places[0]!, [2, 0]);
    near(places[3]!, [20, 10]);
    expectClose(places[1]![1], 0, 1e-9);
    expectClose(places[2]![0], 20, 1e-9);
    const id = curve.id;
    run(ops, "sketch.move_points", { moves: [{ point: `${a}.end`, to: [2, 1] }] });
    const now = (inspect(ops).curves.find((c) => c.id === id)!["points"] as string[]).map((p) => at(ops, p));
    const p0 = at(ops, `${a}.start`);
    // Still on the line's direction at its end.
    expectClose((now[1]![0] - p0[0]) * (now[0]![1] - p0[1]) - (now[1]![1] - p0[1]) * (now[0]![0] - p0[0]), 0, 1e-6);
    void b;
  });

  it("shares the derivatives of both curves with g2 to g4 (upstream's oracle)", () => {
    for (const [continuity, order] of [["g2", 2], ["g3", 3], ["g4", 4]] as const) {
      const { ops, curve } = ends(continuity);
      expect(curve["degree"]).toBe(2 * order + 1);
      let c = (curve["points"] as string[]).map((p) => at(ops, p));
      for (let k = 1; k <= order; k++) {
        c = bezierDerivative(c) as V[];
        near(c[0]!, k === 1 ? [2, 0] : [0, 0], 1e-6);
        near(c.at(-1)!, k === 1 ? [0, 2] : [0, 0], 1e-6);
      }
    }
  });

  it("shares the curvature of an arc", () => {
    const ops = sketching();
    const arc = run(ops, "sketch.arc.center_point", { center: [0, 0], start: [10, 0], end: [0, 10] }).created!.curves[0]!;
    const [l] = line(ops, [-30, 10], [-40, 10]) as [string];
    const r = run(ops, "sketch.blend_curve", { a: `${arc}.end`, b: `${l}.start`, continuity: "g2" });
    const s = inspect(ops);
    const c = (s.curves.find((x) => x.id === (r["curve"] as string))!["points"] as string[]).map((p) => at(ops, p));
    const d1 = bezierDerivative(c)[0]!, d2 = bezierDerivative(bezierDerivative(c))[0]!;
    expectClose((d1[0] * d2[1] - d1[1] * d2[0]) / Math.hypot(...d1) ** 3, 1 / 10, 1e-6);
  });

  it("refuses ends that are none or lie together", () => {
    const ops = sketching();
    const [a, b] = line(ops, [0, 0], [10, 0], [10, 10]) as [string, string];
    const c = run(ops, "sketch.circle.center", { center: [40, 0], radius: 3 }).created!.curves[0]!;
    expect(no(ops, "sketch.blend_curve", { a: `${a}.end`, b: `${b}.start` }).what).toMatch(/coincide/);
    expect(no(ops, "sketch.blend_curve", { a: `${a}.start`, b: `${c}.center` }).what).toMatch(/must be an end/);
  });
});

describe("sketch.construction_line", () => {
  it("draws the common tangents of two circles, the one asked for", () => {
    const ops = sketching();
    const a = run(ops, "sketch.circle.center", { center: [0, 0], radius: 5 }).created!.curves[0]!, b = run(ops, "sketch.circle.center", { center: [20, 0], radius: 5 }).created!.curves[0]!;
    const r = run(ops, "sketch.construction_line", { mode: "tangent_two", curve: a, curve2: b, near: [10, 5] });
    expect(r["solutions"]).toBe(4);
    const l = inspect(ops).curves.find((c) => c.id === (r["line"] as string))!;
    expect(l["construction"]).toBe(true);
    near(at(ops, l["start"] as string), [0, 5]);
    // From side to side of what is drawn: 30 mm by 10 mm.
    near(at(ops, l["end"] as string), [Math.hypot(30, 10), 5]);
    expect(kinds(ops).filter((k) => k === "tangent")).toHaveLength(2);
    expect(no(ops, "sketch.construction_line", { mode: "tangent_two", curve: a, curve2: b, solution: 5 }).what).toMatch(/outside the available solutions/);
  });

  it("halves the angle of two lines and follows it", () => {
    const ops = sketching();
    const [a] = line(ops, [0, 0], [10, 0]) as [string], [b] = line(ops, [0, 5], [0, 15]) as [string];
    const r = run(ops, "sketch.construction_line", { mode: "bisector", curve: a, curve2: b });
    const l = inspect(ops).curves.find((c) => c.id === (r["line"] as string))!;
    const s = at(ops, l["start"] as string), e = at(ops, l["end"] as string);
    near(s, [0, 0]);
    expectClose(Math.abs((e[1] - s[1]) / (e[0] - s[0])), 1, 1e-6);
    expect(read(ops, "sketch.solve")["status"]).toBe("solved");
  });

  it("runs at an angle, parallel at a distance, along an axis, and tangent at a place", () => {
    const ops = sketching();
    const angled = run(ops, "sketch.construction_line", { mode: "angle", at: [1, 2], angle: 30, length: 20 });
    const l = inspect(ops).curves.find((c) => c.id === (angled["line"] as string))!;
    near(at(ops, l["end"] as string), [1 + 20 * Math.cos(Math.PI / 6), 12]);
    const beside = run(ops, "sketch.construction_line", { mode: "parallel", at: [0, 9], curve: "x", offset: 4, length: 10, construction: false });
    const p = inspect(ops).curves.find((c) => c.id === (beside["line"] as string))!;
    expect(p["construction"]).toBe(false);
    expectClose(at(ops, p["start"] as string)[1], 4, 1e-6);
    const c = run(ops, "sketch.circle.center", { center: [50, 0], radius: 5 }).created!.curves[0]!;
    const t = run(ops, "sketch.construction_line", { mode: "tangent_at", at: [50, 9], curve: c });
    const q = inspect(ops).curves.find((x) => x.id === (t["line"] as string))!;
    near(at(ops, q["start"] as string), [50, 5]);
    const out = run(ops, "sketch.construction_line", { mode: "tangent_external", at: [50, 20], curve: c });
    expect(out["solutions"]).toBe(2);
    expect(no(ops, "sketch.construction_line", { mode: "tangent_external", at: [50, 1], curve: c }).what).toMatch(/outside/);
  });

  it("refuses what a mode does not take", () => {
    const ops = sketching();
    const [a] = line(ops, [0, 0], [10, 0]) as [string];
    no(ops, "sketch.construction_line", { at: [0, 0] });
    no(ops, "sketch.construction_line", { mode: "angle", at: [0, 0] });
    no(ops, "sketch.construction_line", { mode: "horizontal", at: [0, 0], curve: a });
    no(ops, "sketch.construction_line", { mode: "horizontal", at: [0, 0], construction: false });
    no(ops, "sketch.construction_line", { at: [3, 3], through: [3, 3] });
  });
});

describe("sketch.dimension_tolerance", () => {
  it("annotates a dimension and changes nothing else", () => {
    const ops = sketching();
    const [a, b] = line(ops, [0, 0], [10, 0], [18, 6]) as [string, string];
    const d = run(ops, "sketch.dimension", { entities: [a], value: 10 }).created!.dimensions[0]!;
    const angle = run(ops, "sketch.dimension", { entities: [a, b], type: "angle" }).created!.dimensions[0]!;
    const was = inspect(ops).points;
    expect(run(ops, "sketch.dimension_tolerance", { dimension: d, tolerance: { plus: 0.1, minus: 0.05 }, count: 4 })).toMatchObject({ dimension: d, tolerance: { plus: 0.1, minus: 0.05 }, count: 4 });
    expect(inspect(ops).points).toEqual(was);
    const row = (id: string) => inspect(ops).constraints.find((c) => c.id === id)!;
    expect(row(d)).toMatchObject({ value: 10, tolerance: { plus: 0.1, minus: 0.05 }, count: 4 });
    const t = run(ops, "sketch.dimension_tolerance", { dimension: angle, tolerance: { plus: 1, minus: 1 } })["tolerance"] as { plus: number };
    expectClose(t.plus, 1, 1e-12);
    // A fit in the place of the deviations, and the count taken back.
    run(ops, "sketch.dimension_tolerance", { dimension: d, tolerance: { fit: "H7" }, count: null });
    expect(row(d)["tolerance"]).toEqual({ fit: "H7" });
    expect(row(d)["count"]).toBeUndefined();
    run(ops, "sketch.dimension_tolerance", { dimension: d, tolerance: null, role: "exact" });
    expect(row(d)).toMatchObject({ role: "exact" });
    expect(no(ops, "sketch.dimension_tolerance", { dimension: d, tolerance: { plus: 1, minus: 1 } }).what).toMatch(/takes no tolerance/);
    expect(no(ops, "sketch.dimension_tolerance", { dimension: angle, tolerance: { fit: "H7" } }).what).toMatch(/ISO fit/);
    no(ops, "sketch.dimension_tolerance", { dimension: d });
    no(ops, "sketch.dimension_tolerance", { dimension: a, role: "exact" });
    expect(inspect(reopened(ops)).constraints).toEqual(inspect(ops).constraints);
  });

  it("takes expressions", () => {
    const ops = design();
    run(ops, "parameters.add", { name: "slack", expression: "0.2" });
    run(ops, "sketch.create", { plane: "XY", name: "S" });
    const [a] = line(ops, [0, 0], [10, 0]) as [string];
    const d = run(ops, "sketch.dimension", { entities: [a], value: 10 }).created!.dimensions[0]!;
    run(ops, "sketch.dimension_tolerance", { dimension: d, tolerance: { plus: "slack", minus: "slack / 2" } });
    expect(inspect(ops).constraints[0]!["tolerance"]).toEqual({ plus: 0.2, minus: 0.1 });
    run(ops, "sketch.finish");
    run(ops, "parameters.change", { name: "slack", expression: "0.4" });
    expect(inspect(ops, "S").constraints[0]!["tolerance"]).toEqual({ plus: 0.4, minus: 0.2 });
  });
});

describe("the reads", () => {
  it("lists the chain a curve is in", () => {
    const ops = sketching();
    const [a, b] = line(ops, [0, 0], [10, 0], [10, 10]) as [string, string], [c] = line(ops, [30, 0], [40, 0]) as [string];
    expect(read(ops, "sketch.chain", { curve: b })["curves"]).toEqual([b, a]);
    expect(read(ops, "sketch.chain", { curve: c })["curves"]).toEqual([c]);
    refused(ops.read("sketch.chain", { curve: "l99" }), "BadParams");
  });

  it("finds the ends that meet nothing and those that only touch", () => {
    const ops = sketching();
    const [a] = line(ops, [0, 0], [10, 0]) as [string];
    const b = run(ops, "sketch.line", { points: [[10, 0], [10, 10]], connect: false }).created!.curves[0]!;
    const r = read(ops, "sketch.loose_ends") as unknown as { open: { curve: string; at: V }[]; untied: { curve: string; at: V; touches: P }[] };
    expect(r.open.map((e) => e.at).sort()).toEqual([[0, 0], [10, 10]]);
    expect(r.untied.length).toBeGreaterThan(0);
    expect([a, b]).toContain(r.untied[0]!.curve);
    for (const e of r.untied) near(e.at, [10, 0]);
  });
});

describe("the links of a sketch", () => {
  /** A box, and a sketch on XY that holds the outline of its top face, a line drawn from a corner of it. */
  const projected = () => {
    const ops = design();
    const box = run(ops, "solid.box", { corner: [0, 0, 0], length: "20", width: 10, height: 5, name: "Box" }).feature;
    run(ops, "sketch.create", { plane: "XY", name: "S" });
    const project = run(ops, "sketch.project", { refs: [{ face: { step: box, role: "+z" } }] });
    const curves = project.created!.curves;
    const link = inspect(ops).links[0]!["id"] as string;
    return { ops, box, step: project.feature, curves, link };
  };
  const spread = (ops: DesignOps, link: string, sketch?: string): number => {
    const s = inspect(ops, sketch), mine = s.points.filter((q) => q.link === link).map((q) => q.at[0]);
    return Math.max(...mine) - Math.min(...mine);
  };
  const widen = (ops: DesignOps, box: string, length: number) => must(ops.amend(box, { length }, meta(ops, "widen")));

  it("says what each reads, and freezes one until it is read again", () => {
    const { ops, box, link, step } = projected();
    const rows = () => read(ops, "sketch.references")["references"] as unknown as P[];
    expect(rows()).toMatchObject([{ link, status: "current", kind: "project", step, construction: false, sketch_name: "S" }]);
    expect(rows()[0]!["curves"]).toHaveLength(4);
    expect(run(ops, "sketch.freeze_link", { link })["frozen"]).toEqual([link]);
    expect(inspect(ops).links[0]!["frozen"]).toBe(true);
    run(ops, "sketch.finish");
    widen(ops, box, 30);
    expectClose(spread(ops, link, "S"), 20, 1e-9);
    expect(rows()[0]!["status"]).toBe("frozen");
    const before = ops.entries().length;
    expect(run(ops, "sketch.update_references")).toMatchObject({ links: [{ link, status: "frozen" }], ok: true });
    expect(ops.entries().length).toBe(before);
    expect(run(ops, "sketch.update_references", { reproject: true })).toMatchObject({ links: [{ link, status: "changed" }], ok: true, failed: [] });
    expectClose(spread(ops, link, "S"), 30, 1e-9);
    expect(run(ops, "sketch.update_references", { reproject: true })).toMatchObject({ links: [{ link, status: "unchanged" }] });
    // It stays frozen, and a source that goes is no conflict.
    widen(ops, box, 40);
    expectClose(spread(ops, link, "S"), 30, 1e-9);
    must(ops.retract(box, meta(ops, "retract")));
    expectClose(spread(ops, link, "S"), 30, 1e-9);
    expect(rows()[0]).toMatchObject({ status: "frozen", reason: expect.stringMatching(/its source is gone/) });
    expect(run(ops, "sketch.update_references", { reproject: true })).toMatchObject({ links: [{ link, status: "lost" }], ok: false });
    expectClose(spread(reopened(ops), link, "S"), 30, 1e-9);
  });

  it("reads a projection made frozen once more", () => {
    const ops = design();
    const box = run(ops, "solid.box", { corner: [0, 0, 0], length: 20, width: 10, height: 5, name: "Box" }).feature;
    run(ops, "sketch.create", { plane: "XY", name: "S" });
    run(ops, "sketch.project", { refs: [{ face: { step: box, role: "+z" } }], frozen: true });
    const link = inspect(ops).links[0]!["id"] as string;
    expect(inspect(ops).links[0]!["frozen"]).toBe(true);
    run(ops, "sketch.finish");
    widen(ops, box, 30);
    expectClose(spread(ops, link, "S"), 20, 1e-9);
    expect(run(ops, "sketch.update_references", { sketch: "S", reproject: true })).toMatchObject({ links: [{ link, status: "changed" }] });
    expectClose(spread(ops, link, "S"), 30, 1e-9);
    expect(inspect(ops, "S").links[0]!["frozen"]).toBe(true);
  });

  it("removes a link and leaves what was drawn on it", () => {
    const { ops, box, curves, link } = projected();
    const corner = inspect(ops).curves.find((c) => c.id === curves[0])!["start"] as string;
    const pos = at(ops, corner);
    const [l] = line(ops, corner, [50, 50]) as [string];
    const r = run(ops, "sketch.remove_link", { entities: [curves[1]] });
    expect(r["removed"]).toEqual([link]);
    expect(r["kept_points"]).toEqual([corner]);
    const s = inspect(ops);
    expect(s.links).toEqual([]);
    expect(s.curves.map((c) => c.id)).toEqual([l]);
    near(at(ops, corner), pos);
    run(ops, "sketch.finish");
    // The source no longer matters to it.
    must(ops.retract(box, meta(ops, "retract")));
    expect(ops.getState().steps.find((x) => x.command === "sketch.remove_link")!.status).toBe("ok");
    no(ops, "sketch.remove_link", { link: "j9", sketch: "S" });
    no(ops, "sketch.remove_link", { sketch: "S" });
  });

  it("gives a lost link another source and keeps what stands on its curves", () => {
    const { ops, box, curves, link } = projected();
    const other = run(ops, "sketch.finish") && run(ops, "solid.box", { corner: [0, 0, 20], length: 26, width: 10, height: 5, name: "Other" }).feature;
    void other;
    const second = design();
    const a = run(second, "solid.box", { corner: [0, 0, 0], length: 20, width: 10, height: 5, name: "A" }).feature;
    const b = run(second, "solid.box", { corner: [0, 40, 0], length: 26, width: 10, height: 5, name: "B" }).feature;
    run(second, "sketch.create", { plane: "XY", name: "S" });
    const made = run(second, "sketch.project", { refs: [{ face: { step: a, role: "+z" } }] }).created!.curves;
    const j = inspect(second).links[0]!["id"] as string;
    run(second, "sketch.dimension", { entities: [made[0]], driven: true });
    run(second, "sketch.finish");
    must(second.retract(a, meta(second, "retract")));
    expect(read(second, "sketch.references", { sketch: "S" })["references"]).toMatchObject([{ link: j, status: "lost" }]);
    const r = run(second, "sketch.repair_link", { link: j, ref: { face: { step: b, role: "+z" } }, sketch: "S" });
    expect(r).toMatchObject({ link: j, rebuilt: false, dropped_constraints: [] });
    expect([...(r["curves"] as string[])].sort()).toEqual([...made].sort());
    expectClose(spread(second, j, "S"), 26, 1e-9);
    expect(second.getState().steps.filter((s) => s.stepId !== a).every((s) => s.status === "ok")).toBe(true);
    no(second, "sketch.repair_link", { link: "j7", ref: "origin", sketch: "S" });
    no(second, "sketch.repair_link", { link: j, ref: "nowhere", sketch: "S" });
    void box, void curves, void link;
  });
});
