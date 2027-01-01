// The sketch edits that add new kinds of content (src/ops/commands/sketchEdits.ts): conics, curves from equations, points
// that divide a curve, groups, and the transform. The cases are those of upstream's tests (ca999a7d: crates/sketch/src/
// group.rs and curves.rs, crates/engine/src/cmd/sketch_create.rs, sketch_divide.rs, sketch_group.rs, sketch_modify.rs and
// crates/doc/src/sketch_equation.rs); the numbers are worked out by hand.

import { describe, expect, it, vi } from "vitest";
import { DesignOps, type OpResult } from "../src/ops/cadops.js";
import { sampleEquation } from "../src/ops/equation.js";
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
const sketching = (): DesignOps => {
  const ops = new DesignOps(kernel, solver);
  run(ops, "sketch.create", { plane: "XY", name: "S" });
  return ops;
};
type Row = P & { id: string };
type Sketch = { status: string; dof: number | null; points: (Row & { at: V; fixed: boolean })[]; curves: Row[]; constraints: (Row & { type: string; value?: number; scaled_by?: number })[]; groups?: Row[]; wires: Row[]; profiles: { area_mm2: number }[] };
const inspect = (ops: DesignOps, sketch?: string) => must(ops.read("sketch.inspect", sketch ? { sketch } : {})) as unknown as Sketch;
const sketchId = (ops: DesignOps) => ops.entries().flatMap(({ entry: e }) => (e.kind === "op" && e.command === "sketch.create" ? [e.stepId] : []))[0]!;
const at = (ops: DesignOps, id: string): V => inspect(ops).points.find((q) => q.id === id)!.at;
const curve = (ops: DesignOps, id: string): Row => inspect(ops).curves.find((c) => c.id === id)!;
const line = (ops: DesignOps, ...points: unknown[]): string[] => run(ops, "sketch.line", { points, connect: false }).created!.curves;
const near = (a: readonly number[], b: readonly number[], tolerance = 1e-6) => a.forEach((x, i) => expectClose(x, b[i]!, tolerance));
const constraint = (ops: DesignOps, id: string) => inspect(ops).constraints.find((c) => c.id === id)!;

describe("sketch.conic", () => {
  it("bounds the areas of a parabola and a quarter of a circle", () => {
    for (const [rho, area, tolerance] of [[0.5, 100 / 6, 1e-3], [Math.SQRT2 - 1, 100 * (Math.PI / 4 - 0.5), 1e-3]] as const) {
      const ops = sketching();
      const c = run(ops, "sketch.conic", { start: [10, 0], end: [0, 10], apex: [10, 10], ...(rho === 0.5 ? {} : { rho }) })["curve"] as string;
      // A parabola and its chord bound two thirds of the triangle (50), a conic of this rho a quarter circle.
      line(ops, `${c}.end`, `${c}.start`);
      expect(curve(ops, c)).toMatchObject({ type: "spline", degree: 2, control: true });
      expectClose(curve(ops, c)["rho"] as number, rho, 1e-12);
      const p = inspect(ops).profiles;
      expect(p).toHaveLength(1);
      expectClose(p[0]!.area_mm2, rho === 0.5 ? 100 / 3 : area, 0.05 + tolerance);
      run(ops, "sketch.finish");
      const body = run(ops, "solid.extrude", { sketch: sketchId(ops), distance: 2, name: "B" });
      expect(body["created_bodies"]).toEqual(["B"]);
      const m = (must(ops.read("inspect.measure", { body: "B" })) as unknown as { bodies: { measures: { volume_mm3: number } }[] }).bodies[0]!.measures;
      expectClose(m.volume_mm3, 2 * (rho === 0.5 ? 100 / 3 : area), 1e-6);
    }
  });

  it("follows an amended rho and refuses two points at one place", () => {
    const ops = sketching();
    const r = run(ops, "sketch.conic", { start: [0, 0], end: [20, 0], apex: [10, 10] });
    must(ops.amend(r.feature, { rho: 0.75 }, meta(ops, "fuller")));
    expectClose(curve(ops, r["curve"])["rho"] as number, 0.75, 1e-12);
    expect(no(ops, "sketch.conic", { start: [0, 0], end: [20, 0], apex: [20, 0] }).what).toMatch(/must differ/);
    expect(no(ops, "sketch.conic", { start: [0, 0], end: [20, 0], apex: [5, 5], rho: 1 }).what).toMatch(/between 0 and 1/);
    expect(reopened(ops).getState().steps.every((s) => s.status === "ok")).toBe(true);
  });
});

describe("constraints on a curve with weights", () => {
  /** A quarter of the circle of radius 10 about [0, 0], from [10, 0]. */
  const quarter = (ops: DesignOps) => {
    const c = run(ops, "sketch.conic", { start: [10, 0], end: [0, 10], apex: [10, 10], rho: Math.SQRT2 - 1 })["curve"] as string;
    for (const q of curve(ops, c)["points"] as string[]) run(ops, "sketch.constraint.fix", { entity: q });
    return c;
  };

  it("divides it by its length", () => {
    const ops = sketching(), r = run(ops, "sketch.point.divide", { curve: quarter(ops), segments: 3 });
    for (const [i, a] of [30, 60].entries()) near(at(ops, r["points"][i]), [10 * Math.cos((a * Math.PI) / 180), 10 * Math.sin((a * Math.PI) / 180)], 1e-3);
    expect(inspect(ops)).toMatchObject({ status: "solved", dof: 0 });
  });

  it("holds a point and a tangent line on it", () => {
    const ops = sketching(), c = quarter(ops);
    const [l] = line(ops, [9, 9], [-5, 14]) as [string];
    run(ops, "sketch.constraint.coincident", { a: `${l}.start`, b: c });
    expectClose(Math.hypot(...at(ops, `${l}.start`)), 10, 1e-6);
    run(ops, "sketch.delete", { entities: [l] });
    const [t] = line(ops, [12, 6], [4, 13]) as [string];
    run(ops, "sketch.constraint.tangent", { a: t, b: c });
    const [p, q] = [curve(ops, t)["start_at"] as V, curve(ops, t)["end_at"] as V];
    expectClose(Math.abs(p[0] * q[1] - p[1] * q[0]) / Math.hypot(q[0] - p[0], q[1] - p[1]), 10, 1e-6);
    expect(inspect(ops).status).toBe("solved");
  });
});

describe("sketch.point.divide", () => {
  it("divides a line, an arc and a circle into equal parts", () => {
    const ops = sketching();
    const [l] = line(ops, [0, 0], [30, 0]) as [string];
    const r = run(ops, "sketch.point.divide", { curve: l, segments: 3 });
    expect(r["points"]).toHaveLength(2);
    near(at(ops, r["points"][0]), [10, 0]);
    near(at(ops, r["points"][1]), [20, 0]);
    const arc = run(ops, "sketch.arc.center_point", { center: [0, 50], start: [10, 50], end: [0, 60], connect: false }).created!.curves[0]!;
    const a = run(ops, "sketch.point.divide", { curve: arc, segments: 2 });
    near(at(ops, a["points"][0]), [10 * Math.SQRT1_2, 50 + 10 * Math.SQRT1_2]);
    const c = run(ops, "sketch.circle.center", { center: [100, 0], radius: 5, connect: false }).created!.curves[0]!;
    const four = run(ops, "sketch.point.divide", { curves: [c, c], segments: 4 });
    expect(four["points"]).toHaveLength(4);
    near(at(ops, four["points"][0]), [105, 0]);
    near(at(ops, four["points"][1]), [100, 5]);
    expect(constraint(ops, r["constraints"][0])).toMatchObject({ type: "point_along", curve: l });
  });

  it("keeps the shares when the curve changes", () => {
    const ops = sketching();
    const [l] = line(ops, [0, 0], [30, 0]) as [string];
    run(ops, "sketch.constraint.fix", { entity: `${l}.start` });
    run(ops, "sketch.constraint.horizontal_vertical", { line: l, mode: "horizontal" });
    const d = run(ops, "sketch.dimension", { entities: [l], value: 30 });
    const r = run(ops, "sketch.point.divide", { curve: l, segments: 3 });
    expect(inspect(ops).dof).toBe(0);
    must(ops.amend(d.feature, { value: 60 }, meta(ops, "longer")));
    near(at(ops, r["points"][0]), [20, 0]);
    near(at(ops, r["points"][1]), [40, 0]);
    no(ops, "sketch.point.divide", { curve: l, segments: 1 });
    no(ops, "sketch.point.divide", { curve: l, curves: [l], segments: 2 });
  });
});

describe("sketch.group", () => {
  /** A 20 × 10 rectangle with its constraints and two dimensions, free to move. */
  const rectangle = (ops: DesignOps) => {
    const r = run(ops, "sketch.rectangle.two_point", { p0: [10, 10], p1: [30, 20], connect: false }).created!.curves;
    const w = run(ops, "sketch.dimension", { entities: [r[0]], value: 20 }), h = run(ops, "sketch.dimension", { entities: [r[1]], value: 10 });
    return { lines: r, width: w.created!.dimensions[0]!, height: h.created!.dimensions[0]!, steps: [w.feature, h.feature] };
  };

  it("holds the constraints inside it and leaves three degrees of freedom", () => {
    const ops = sketching(), { lines, width } = rectangle(ops);
    const g = run(ops, "sketch.group.make", { curves: lines, name: "Plate" });
    expect(g["dof"]).toBe(3);
    expect(g["held"]).toContain(width);
    near(at(ops, g["origin"]), [20, 15]);
    expect(inspect(ops).groups).toEqual([{ id: g["group"], name: "Plate", curves: lines, axis: g["axis"], origin: g["origin"], scale: "fixed", held: g["held"] }]);
    // One member moved brings all, and the axis.
    run(ops, "sketch.move", { entities: [lines[0]], translate: [5, 0], angle: 90, center: [20, 15] });
    near(at(ops, g["origin"]), [25, 15]);
    near(curve(ops, lines[0]!)["start_at"] as V, [30, 5]);
    expect(inspect(ops).status).toBe("solved");
    run(ops, "sketch.drag", { entity: curve(ops, lines[0]!)["start"], to: [30, 105] });
    const now = inspect(ops);
    expect(now.status).toBe("solved");
    const lengths = now.curves.filter((c) => lines.includes(c.id)).map((c) => Math.hypot(...([0, 1] as const).map((i) => (c["start_at"] as V)[i] - (c["end_at"] as V)[i])));
    near(lengths.sort((a, b) => a - b), [10, 10, 20, 20]);
  });

  it("refuses what would change one member alone", () => {
    const ops = sketching(), { lines } = rectangle(ops);
    const g = run(ops, "sketch.group.make", { curves: lines });
    expect(no(ops, "sketch.trim", { curve: lines[0], at: [20, 10] }).what).toMatch(/group/);
    expect(no(ops, "sketch.fillet", { point: curve(ops, lines[0]!)["end"], radius: 1 }).what).toMatch(/group/);
    expect(no(ops, "sketch.group.make", { curves: [lines[1]] }).what).toMatch(/already part of group/);
    expect(no(ops, "sketch.group.make", { curves: [g["axis"]] }).what).toMatch(/axis of group/);
    expect(no(ops, "sketch.constraint.equal", { a: lines[0], b: lines[1] }).what).toMatch(/wholly inside group/);
    // A member deleted leaves the others a group; the last takes the axis along.
    run(ops, "sketch.delete", { entities: [lines[0]] });
    expect(inspect(ops).groups![0]!["curves"]).toEqual(lines.slice(1));
    run(ops, "sketch.delete", { entities: lines.slice(1) });
    expect(inspect(ops).groups).toBeUndefined();
    expect(inspect(ops).curves).toEqual([]);
  });

  it("grows by one dimension and lets its dimensions grow when it is ungrouped", () => {
    const ops = sketching(), { lines, width, height, steps } = rectangle(ops);
    const g = run(ops, "sketch.group.make", { curves: lines, scale: "free" });
    expect(g["dof"]).toBe(4);
    const length = curve(ops, g["axis"]);
    const l0 = Math.abs((length["end_at"] as V)[0] - (length["start_at"] as V)[0]);
    run(ops, "sketch.dimension", { entities: [g["axis"]], value: l0 * 1.5 });
    const r = run(ops, "sketch.group.ungroup", { group: g["group"] });
    expect(r["dropped"]).toEqual([]);
    expect(r["restored"]).toEqual(expect.arrayContaining([width, height]));
    expectClose(constraint(ops, width).value!, 30, 1e-9);
    expectClose(constraint(ops, height).value!, 15, 1e-9);
    expectClose(constraint(ops, width).scaled_by!, 1.5, 1e-12);
    // The step keeps the width before: 24 there is 36 now.
    must(ops.amend(steps[0]!, { value: 24 }, meta(ops, "wider")));
    expect(inspect(ops).status).toBe("solved");
    expect(reopened(ops).getState().steps.every((s) => s.status === "ok")).toBe(true);
    expect(no(ops, "sketch.group.ungroup", { group: g["group"] }).what).toMatch(/unknown sketch group/);
  });

  it("is left alone by automatic constraints", () => {
    const ops = sketching(), { lines } = rectangle(ops);
    const g = run(ops, "sketch.group.make", { curves: lines }), before = inspect(ops).constraints.map((c) => c.id);
    const added = run(ops, "sketch.auto_constrain").created!;
    // What ties the axis down is enough, and nothing ties one member to another.
    expect(inspect(ops)).toMatchObject({ status: "solved", dof: 0 });
    expect(inspect(ops).groups![0]!["held"]).toEqual(g["held"]);
    const all = [...added.constraints, ...added.dimensions];
    expect(all.length).toBeGreaterThan(0);
    expect(all.some((id) => before.includes(id))).toBe(false);
  });

  it("drops the constraints a turned group no longer meets", () => {
    const ops = sketching(), { lines, width } = rectangle(ops);
    const g = run(ops, "sketch.group.make", { curves: lines, origin: curve(ops, lines[0]!)["start"] });
    run(ops, "sketch.move", { entities: [lines[0]], angle: 30, center: [10, 10] });
    const r = run(ops, "sketch.group.ungroup", { group: g["group"] });
    expect(r["restored"]).toContain(width);
    expect(r["dropped"].length).toBeGreaterThan(0);
    expect(inspect(ops).constraints.filter((c) => c.type === "horizontal")).toEqual([]);
  });
});

describe("sketch.transform", () => {
  it("scales a circle and its dimension evenly", () => {
    const ops = sketching();
    const c = run(ops, "sketch.circle.center", { center: [10, 0], radius: 5, connect: false }).created!.curves[0]!;
    const d = run(ops, "sketch.dimension", { entities: [c], value: 10 }).created!.dimensions[0]!;
    const r = run(ops, "sketch.transform", { entities: [c], factor: 2, angle: 90 });
    expect(r).toMatchObject({ curves: [c], released: [] });
    near(at(ops, `${c}.center`), [0, 20]);
    expect(curve(ops, c)["radius"]).toBe(10);
    expect(constraint(ops, d)).toMatchObject({ value: 20, scaled_by: 2 });
  });

  it("makes an arc a spline and a circle an ellipse when the width and height differ", () => {
    const ops = sketching();
    const [l] = line(ops, [10, 0], [-10, 0]) as [string];
    const arc = run(ops, "sketch.arc.center_point", { center: [0, 0], start: `${l}.start`, end: `${l}.end`, connect: false }).created!.curves[0]!;
    const c = run(ops, "sketch.circle.center", { center: [0, 4], radius: 2, connect: false }).created!.curves[0]!;
    run(ops, "sketch.transform", { entities: [l, arc, c], scale_x: 2, scale_y: 1 });
    expect(curve(ops, arc)).toMatchObject({ type: "spline", degree: 2, control: true });
    expect(curve(ops, c)).toMatchObject({ type: "ellipse", radius: 2 });
    near(curve(ops, c)["major_at"] as V, [4, 4]);
    run(ops, "sketch.finish");
    run(ops, "solid.extrude", { sketch: sketchId(ops), distance: 1, name: "B" });
    const m = (must(ops.read("inspect.measure", { body: "B" })) as unknown as { bodies: { measures: { volume_mm3: number } }[] }).bodies[0]!.measures;
    // Half an ellipse of 20 × 10 less an ellipse of 4 × 2.
    expectClose(m.volume_mm3, Math.PI * 100 - Math.PI * 8, 1e-6);
  });

  it("keeps an open fit spline's shape when it is stretched", () => {
    const ops = sketching();
    const s = run(ops, "sketch.spline.fit_point", { points: [[0, 0], [5, 8], [12, 3], [20, 6]], connect: false }).created!.curves[0]!;
    run(ops, "sketch.transform", { entities: [s], scale_x: 1, scale_y: 3 });
    const now = curve(ops, s), pts = now["points_at"] as V[];
    expect(now).toMatchObject({ control: true, degree: 3 });
    near(pts[3]!, [5, 24]);
    near(pts[6]!, [12, 9]);
  });

  it("lets go of what no longer holds, and refuses what cannot move", () => {
    const ops = sketching();
    const [a, b] = line(ops, [0, 0], [10, 0], [10, 10]) as [string, string];
    const [free] = line(ops, [30, 0], [30, 7]) as [string];
    const eq = run(ops, "sketch.constraint.parallel", { a: b, b: free }).created!.constraints[0]!;
    const r = run(ops, "sketch.transform", { entities: [free], angle: 30, center: [30, 0] });
    expect(r["released"]).toEqual([{ id: eq, kind: "Parallel" }]);
    run(ops, "sketch.constraint.fix", { entity: `${a}.start` });
    expect(no(ops, "sketch.transform", { entities: [a], translate: [1, 0] }).what).toMatch(/fixed and cannot move/);
    // About the fixed point it stays.
    run(ops, "sketch.transform", { entities: [a, b], factor: 2, center: [0, 0] });
    near(at(ops, `${a}.end`), [20, 0]);
    run(ops, "sketch.dimension", { entities: [a], value: 20 });
    expect(no(ops, "sketch.transform", { entities: [a], scale_x: 2, scale_y: 1 }).what).toMatch(/dimension/);
    no(ops, "sketch.transform", { entities: [a] });
    no(ops, "sketch.transform", { entities: [a], scale_x: 2 });
    no(ops, "sketch.transform", { entities: [a], factor: -1 });
  });

  it("scales by a parameter, and a whole group at once", () => {
    const ops = sketching();
    run(ops, "parameters.add", { name: "grow", expression: "2", unit: "" });
    const r = run(ops, "sketch.rectangle.two_point", { p0: [1, 1], p1: [3, 2], connect: false }).created!.curves;
    const g = run(ops, "sketch.group.make", { curves: r });
    run(ops, "sketch.transform", { entities: [r[0]], factor: "grow" });
    expect(inspect(ops).status).toBe("solved");
    near(at(ops, g["origin"]), [4, 3]);
    run(ops, "parameters.change", { name: "grow", expression: "3" });
    expect(inspect(ops).status).toBe("solved");
    near(at(ops, g["origin"]), [6, 4.5]);
    near(curve(ops, r[0]!)["start_at"] as V, [3, 3]);
  });
});

describe("sketch.equation_curve", () => {
  it("closes a circle and follows its parameter", () => {
    const ops = sketching();
    run(ops, "parameters.add", { name: "r", expression: "10 mm" });
    const c = run(ops, "sketch.equation_curve", { x: "r * cos(t)", y: "r * sin(t)", start: 0, end: 360 });
    expect(c).toMatchObject({ closed: true });
    expect(c["deviation"]).toBeLessThanOrEqual(0.01);
    const points = (id: string) => curve(ops, id)["points_at"] as V[];
    for (const p of points(c["curve"])) expectClose(Math.hypot(...p), 10, 1e-9);
    expect(inspect(ops).points.filter((p) => p.id !== "origin").every((p) => p.fixed)).toBe(true);
    const n = points(c["curve"]).length;
    run(ops, "parameters.change", { name: "r", expression: "20 mm" });
    expect(points(c["curve"])).toHaveLength(n);
    for (const p of points(c["curve"])) expectClose(Math.hypot(...p), 20, 1e-9);
    // A rename reaches the formulas, and a name the variable hides is refused.
    run(ops, "parameters.rename", { name: "r", new_name: "radius" });
    expect(ops.entries().filter((e) => e.entry.kind === "amend").at(-1)).toMatchObject({ entry: { params: { x: "radius * cos(t)", y: "radius * sin(t)" } } });
    refused(ops.execute("parameters.rename", { name: "radius", new_name: "t" }, meta(ops, "hide it")), "BadParams");
    expect(reopened(ops).getState().steps.every((s) => s.status === "ok")).toBe(true);
    must(ops.amend(c.feature, { end: 180 }, meta(ops, "half")));
    expect(curve(ops, c["curve"])).toMatchObject({ periodic: false });
    near(points(c["curve"]).at(-1)!, [-20, 0]);
  });

  it("keeps its tolerance and its ends when a parameter changes", () => {
    const ops = sketching();
    run(ops, "parameters.add", { name: "height", expression: "0 mm" });
    const wave = { explicit: true, y: "height * sin(x * 180)", start: 0, end: 8 };
    const made = run(ops, "sketch.equation_curve", wave);
    const was = curve(ops, made["curve"])["points"] as string[];
    run(ops, "parameters.change", { name: "height", expression: "5 mm" });
    const now = curve(ops, made["curve"]), at = now["points_at"] as V[];
    // The recorded points are still there, at their places along x, with others between them.
    expect((now["points"] as string[]).filter((id) => was.includes(id))).toEqual(was);
    expect(at.length).toBeGreaterThan(was.length);
    for (const [x, y] of at) expectClose(y, 5 * Math.sin(x * Math.PI), 1e-9);
    expect(Math.max(...at.map((q) => q[1]))).toBeGreaterThan(4.9);
    expect(inspect(ops).points.filter((q) => q.id !== "origin").every((q) => q.fixed)).toBe(true);
    expect(curve(reopened(ops), made["curve"])["points_at"]).toEqual(at);
    // No number of points would do: the step says so rather than draw another curve.
    run(ops, "parameters.add", { name: "waves", expression: "1 mm" });
    const many = run(ops, "sketch.equation_curve", { ...wave, y: "sin(x * 180 * waves / 1 mm)" });
    run(ops, "parameters.change", { name: "waves", expression: "300 mm" });
    expect(ops.getState().steps.find((s) => s.stepId === many.feature)).toMatchObject({ status: "failed", error: expect.stringMatching(/strays .* amend the step/) });
  });

  it("opens where its formulas no longer end where they start", () => {
    const ops = sketching();
    run(ops, "parameters.add", { name: "sweep", expression: "360" });
    const c = run(ops, "sketch.equation_curve", { x: "10 * cos(t)", y: "10 * sin(t)", start: 0, end: "sweep" });
    const first = (curve(ops, c["curve"])["points"] as string[])[0];
    run(ops, "parameters.change", { name: "sweep", expression: "180" });
    const half = curve(ops, c["curve"]), at = half["points_at"] as V[];
    expect(half).toMatchObject({ periodic: false });
    near(at.at(-1)!, [-10, 0]);
    expect((half["points"] as string[])[0]).toBe(first);
    run(ops, "parameters.change", { name: "sweep", expression: "360" });
    expect(curve(ops, c["curve"])).toMatchObject({ periodic: true });
  });

  it("fits a 3D curve anew unless one of its points is named", () => {
    const made = (held: boolean) => {
      const ops = sketching();
      run(ops, "sketch.options", { sketch_3d: true });
      run(ops, "parameters.add", { name: "r", expression: "1 mm" });
      const w = run(ops, "sketch.equation_curve", { x: "r * cos(t)", y: "r * sin(t)", z: "(720 - t) / 90", start: 0, end: 720 })["curve"] as string;
      const count = () => (inspect(ops).wires.find((x) => x.id === w)!["points"] as number);
      const was = count();
      if (held) run(ops, "sketch.constraint.on_plane", { point: `${w}.end`, plane: "xy" });
      run(ops, "parameters.change", { name: "r", expression: "40 mm" });
      expect(ops.getState().steps.filter((s) => s.status !== "ok")).toEqual([]);
      return count() - was;
    };
    expect(made(false)).toBeGreaterThan(0);
    expect(made(true)).toBe(0);
  });

  it("names no inner point of a 3D curve placed anew until its step is amended", () => {
    const ops = sketching();
    run(ops, "sketch.options", { sketch_3d: true });
    run(ops, "parameters.add", { name: "r", expression: "1 mm" });
    const c = run(ops, "sketch.equation_curve", { x: "r * cos(t)", y: "r * sin(t)", z: "(t - 360) * (t - 720) / 9000", start: 0, end: 720 }), w = c["curve"] as string;
    const count = () => inspect(ops).wires.find((x) => x.id === w)!["points"] as number;
    run(ops, "parameters.change", { name: "r", expression: "40 mm" });
    const now = count();
    for (const point of [`${w}.5`, `${w}.end`]) expect(no(ops, "sketch.constraint.on_plane", { point, plane: "xy" }).what).toMatch(/amend its sketch.equation_curve step/);
    expect(no(ops, "sketch.move", { entities: [`${w}@5`], spatial: { translate: [0, 0, 1] } }).what).toMatch(/amend its sketch.equation_curve step/);
    must(ops.amend(c.feature, { x: "r * cos(t)" }, meta(ops, "as it is now")));
    expect(count()).toBe(now);
    run(ops, "sketch.constraint.on_plane", { point: `${w}.end`, plane: "xy" });
    // From here on it is held: the curve keeps its points.
    run(ops, "parameters.change", { name: "r", expression: "400 mm" });
    expect(count()).toBe(now);
    expect(ops.getState().steps.filter((s) => s.status !== "ok")).toEqual([]);
  });

  it("keeps the number of points of a 3D curve one of which was moved", () => {
    const ops = sketching();
    run(ops, "sketch.options", { sketch_3d: true });
    run(ops, "parameters.add", { name: "r", expression: "1 mm" });
    const w = run(ops, "sketch.equation_curve", { x: "r * cos(t)", y: "r * sin(t)", z: "t / 90", start: 0, end: 720 })["curve"] as string;
    const moved = run(ops, "sketch.move", { entities: [`${w}@5`], spatial: { translate: [0, 0, 1] } });
    const count = () => inspect(ops).wires.find((x) => x.id === w)!["points"] as number, was = count();
    run(ops, "parameters.change", { name: "r", expression: "40 mm" });
    expect(count()).toBe(was);
    // Its end is named as such with any number of points.
    run(ops, "sketch.move", { entities: [`${w}.end`], z: 1 });
    expect(ops.getState().steps.filter((s) => s.status !== "ok")).toEqual([]);
    // An amend of the move, which names the point already, goes on with it.
    must(ops.amend(moved.feature, { spatial: { translate: [0, 0, 2] } }, meta(ops, "further")));
    expect(count()).toBe(was);
    expect(ops.getState().steps.filter((s) => s.status !== "ok")).toEqual([]);
  });

  it("keeps the points named between a plane curve's own, with any number of them", () => {
    const ops = sketching();
    run(ops, "parameters.add", { name: "height", expression: "0 mm" });
    const c = run(ops, "sketch.equation_curve", { explicit: true, y: "height * sin(x * 180)", start: 0, end: 8 })["curve"] as string;
    run(ops, "parameters.change", { name: "height", expression: "5 mm" });
    const points = () => curve(ops, c)["points"] as string[];
    const mid = points().find((id) => /_1_2$/.test(id))!, was = at(ops, mid);
    const k = run(ops, "sketch.point", { point: [was[0] + 0.3, 20] }).created!;
    const v = run(ops, "sketch.constraint.horizontal_vertical", { points: [mid, k.points[0]!], mode: "vertical" });
    for (const height of ["0 mm", "1 mm", "9 mm", "0.2 mm", "5 mm"]) {
      run(ops, "parameters.change", { name: "height", expression: height });
      expect(ops.getState().steps.filter((s) => s.status !== "ok")).toEqual([]);
      near([at(ops, mid)[0], at(ops, k.points[0]!)[0]], [was[0], was[0]]);
    }
    // A step that records no decision names one too: a group by its origin. A body of such a name says nothing of it.
    const [g1, g2] = line(ops, [20, 0], [25, 0], [25, 5]);
    const other = points().find((id) => /_1_2$/.test(id) && id !== mid)!;
    const g = run(ops, "sketch.group.make", { curves: [g1, g2], origin: other, name: `${c}.m0_1_499` });
    run(ops, "parameters.change", { name: "height", expression: "0 mm" });
    expect(ops.getState().steps.filter((s) => s.status !== "ok")).toEqual([]);
    expect(points()).toContain(other);
    must(ops.retract(g.feature, meta(ops, "no group")));
    // Named by nothing any more, it goes where the curve needs it no longer.
    must(ops.retract(v.feature, meta(ops, "let go")));
    run(ops, "parameters.change", { name: "height", expression: "0 mm" });
    expect(points()).not.toContain(mid);
    expect(reopened(ops).getState().steps.filter((s) => s.status === "failed")).toEqual([]);
    run(ops, "sketch.finish");
    run(ops, "solid.box", { corner: [0, 0, 50], length: 1, width: 1, height: 1, name: `${c}.m0_1_499` });
    expect(ops.getState().steps.filter((s) => s.status === "failed")).toEqual([]);
  });

  it("keeps a point between a plane curve's own that another sketch projects", () => {
    const ops = sketching(), s = sketchId(ops);
    run(ops, "parameters.add", { name: "height", expression: "5 mm" });
    const c = run(ops, "sketch.equation_curve", { explicit: true, y: "height * sin(x * 180)", start: 0, end: 8 });
    run(ops, "parameters.change", { name: "height", expression: "0 mm" });
    must(ops.amend(c.feature, { y: "height * sin(x * 180)" }, meta(ops, "flat")));
    run(ops, "parameters.change", { name: "height", expression: "5 mm" });
    const mid = (curve(ops, c["curve"])["points"] as string[]).find((id) => /_1_2$/.test(id))!;
    run(ops, "sketch.finish");
    run(ops, "sketch.create", { plane: "XY", name: "T" });
    run(ops, "sketch.project", { refs: [{ sketch: s, point: mid }] });
    run(ops, "parameters.change", { name: "height", expression: "0 mm" });
    expect(ops.getState().conflicts).toEqual([]);
    expect(ops.getState().steps.filter((x) => x.status !== "ok")).toEqual([]);
  });

  it("does not take a point of one sketch's curve for one of another's with the same id", () => {
    const ops = sketching(), one = sketchId(ops);
    run(ops, "parameters.add", { name: "height", expression: "0 mm" });
    const c = run(ops, "sketch.equation_curve", { explicit: true, y: "height * sin(x * 180)", start: 0, end: 8 })["curve"] as string;
    run(ops, "parameters.change", { name: "height", expression: "5 mm" });
    const mid = (curve(ops, c)["points"] as string[]).find((id) => /_1_2$/.test(id))!;
    run(ops, "sketch.finish");
    const two = run(ops, "sketch.create", { plane: "XY", name: "Two" }).feature;
    // Of more points than it may have twice.
    const d = run(ops, "sketch.equation_curve", { explicit: true, y: "sin(128 * 180 * x)", start: 0, end: 1, tolerance: 0.1 })["curve"] as string;
    expect(d).toBe(c);
    const end = (curve(ops, d)["points"] as string[]).at(-1)!;
    // Projected where that curve is, too.
    run(ops, "sketch.project", { refs: [{ sketch: one, point: mid }] });
    expect(ops.getState().steps.filter((x) => x.status !== "ok")).toEqual([]);
    run(ops, "sketch.finish");
    run(ops, "sketch.create", { plane: "XY", name: "Three" });
    run(ops, "sketch.project", { refs: [{ sketch: one, point: mid }, { sketch: two, point: end }] });
    expect(ops.getState().steps.filter((x) => x.status !== "ok")).toEqual([]);
    run(ops, "parameters.change", { name: "height", expression: "0 mm" });
    expect([ops.getState().conflicts, ops.getState().steps.filter((x) => x.status !== "ok")]).toEqual([[], []]);
  });

  it("draws y = f(x), angles and lengths as upstream reads them", () => {
    const ops = sketching();
    run(ops, "parameters.add", { name: "x", expression: "1000 mm" });
    const ends = (id: string) => [(curve(ops, id)["points_at"] as V[])[0]!, (curve(ops, id)["points_at"] as V[]).at(-1)!];
    // An angle at the range's end counts in radians; x is the variable, not the parameter of its name.
    const a = run(ops, "sketch.equation_curve", { explicit: true, y: "x / 2", start: 0, end: "90 deg" });
    near(ends(a["curve"])[1]!, [Math.PI / 2, Math.PI / 4], 1e-9);
    const s = run(ops, "sketch.equation_curve", { explicit: true, y: "sin(90)", start: "0 mm", end: "10 mm" });
    near(ends(s["curve"])[1]!, [10, 1], 1e-9);
    // With the variable a length, t * t / (4 * f) is one.
    run(ops, "parameters.add", { name: "f", expression: "5 mm" });
    const p = run(ops, "sketch.equation_curve", { x: "t", y: "t ^ 2 / (4 * f)", start: "-10 mm", end: "10 mm", variable_unit: "range", construction: true });
    near(ends(p["curve"])[1]!, [10, 5], 1e-9);
    expect(curve(ops, p["curve"])["construction"]).toBe(true);
    const polar = run(ops, "sketch.equation_curve", { coordinates: "cylindrical", x: 10, y: "t", start: 0, end: 90 });
    near(ends(polar["curve"])[1]!, [0, 10], 1e-9);
  });

  it("does not draw a wave in step with its points flat", () => {
    const ops = sketching();
    const r = run(ops, "sketch.equation_curve", { explicit: true, y: "sin(64 * 180 * x)", start: 0, end: 1, tolerance: 0.1 });
    const ys = (curve(ops, r["curve"])["points_at"] as V[]).map((p) => p[1]);
    expect(Math.max(...ys)).toBeGreaterThan(0.5);
    expect(no(ops, "sketch.equation_curve", { explicit: true, y: "sin(2048 * 180 * x)", start: 0, end: 1 }).what).toMatch(/stray/);
  });

  it("gives the same points where an engine rounds the last digit of a cosine another way", () => {
    const formula = (text: string) => ({ formula: text, values: {} });
    const coil = { x: formula("(20 mm + t / 180) * cos(t)"), y: formula("(20 mm + t / 180) * sin(t)"), z: formula("t / 90"), start: 0, end: 720, coordinates: "cartesian", tolerance: 0.01, unit: "number" } as const;
    const round = { ...coil, x: formula("20"), y: formula("t"), coordinates: "cylindrical" } as const, ball = { ...round, coordinates: "spherical" } as const;
    const points = () => [coil, round, ball].map((eq) => sampleEquation(eq, 50).points), here = points();
    const { sin, cos } = Math;
    vi.spyOn(Math, "sin").mockImplementation((x) => sin(x) * (1 + Number.EPSILON));
    vi.spyOn(Math, "cos").mockImplementation((x) => cos(x) * (1 - Number.EPSILON));
    try {
      expect(Math.cos(1)).not.toBe(cos(1));
      expect(points()).toEqual(here);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("draws a 3D curve a pipe follows", () => {
    const ops = sketching();
    const helix = { x: "10 * cos(t)", y: "10 * sin(t)", z: "t / 90", start: 0, end: 720 };
    expect(no(ops, "sketch.equation_curve", helix).what).toMatch(/3D Sketch/);
    run(ops, "sketch.options", { sketch_3d: true });
    const r = run(ops, "sketch.equation_curve", helix);
    expect(r).toMatchObject({ closed: false });
    const w = inspect(ops).wires.find((x) => x.id === r["curve"])!;
    near(w["start"] as number[], [10, 0, 0]);
    near(w["end"] as number[], [10, 0, 8]);
    const ball = run(ops, "sketch.equation_curve", { coordinates: "spherical", x: 5, y: "t", z: 0, start: 0, end: 180 });
    near(inspect(ops).wires.find((x) => x.id === ball["curve"])!["end"] as number[], [0, 0, -5]);
  });

  it("refuses what gives no curve", () => {
    const ops = sketching();
    const base = { x: "t", y: "t", start: 0, end: 1 };
    expect(no(ops, "sketch.equation_curve", { ...base, x: "q * t" }).what).toMatch(/unknown parameter/);
    expect(no(ops, "sketch.equation_curve", { ...base, x: 1, y: 2 }).what).toMatch(/same point/);
    expect(no(ops, "sketch.equation_curve", { ...base, y: "sqrt(t - 0.5)" }).what).toMatch(/at t = 0/);
    expect(no(ops, "sketch.equation_curve", { ...base, end: 0 }).what).toMatch(/must differ/);
    no(ops, "sketch.equation_curve", { ...base, explicit: true });
    no(ops, "sketch.equation_curve", { y: "t", start: 0, end: 1 });
    no(ops, "sketch.equation_curve", { ...base, coordinates: "spherical" });
    no(ops, "sketch.equation_curve", { ...base, tolerance: 20 });
  });
});
