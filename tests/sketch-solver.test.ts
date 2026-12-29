// The sketch solver through SketchSolver (src/sketch/kernel-solver.ts), on sketches whose answer is known: what a solve
// moves, how it reports a contradiction, and what it says the constraints determine and leave free. The oracle values are
// analytic.

import { describe, expect, it } from "vitest";
import { addArc, addCircle, addConstraint, addLine, addLineAt, addPoint, emptySketch, pointById, type SketchModel } from "../src/sketch/model.js";
import { solver } from "./support.js";

/** A rectangle with its lower left corner at (x, y), horizontal and vertical by its constraints, `slack` mm off them. */
function rectangle(m: SketchModel, x: number, y: number, w: number, h: number, slack = 0): string[] {
  const a = addLineAt(m, { pos: [x, y] }, { pos: [x + w, y + slack] });
  const b = addLineAt(m, { pos: [0, 0], ref: a.end }, { pos: [x + w, y + h] });
  const c = addLineAt(m, { pos: [0, 0], ref: b.end }, { pos: [x, y + h] });
  const d = addLineAt(m, { pos: [0, 0], ref: c.end }, { pos: [0, 0], ref: a.start });
  for (const l of [a, c]) addConstraint(m, { kind: "horizontal", curve: l.id });
  for (const l of [b, d]) addConstraint(m, { kind: "vertical", curve: l.id });
  return [a.id, b.id, c.id, d.id];
}

describe("a solve", () => {
  it("solves fix, distance and coincident", () => {
    const m = emptySketch();
    const a = addPoint(m, [1, 1]), b = addPoint(m, [7, 3]), c = addPoint(m, [9, 9]);
    addLine(m, a.id, b.id);
    addConstraint(m, { kind: "fix", point: a.id, at: [0, 0] });
    addConstraint(m, { kind: "horizontal", curve: m.curves[0]!.id });
    addConstraint(m, { kind: "distance", a: a.id, b: b.id, value: 25 });
    addConstraint(m, { kind: "coincident", a: b.id, b: c.id });
    const report = solver.solve(m);
    expect(report).toMatchObject({ status: "ok", conflicting: [], solver: "solidcraft" });
    expect(pointById(m, a.id).pos).toEqual([0, 0]);
    expect(Math.abs(pointById(m, b.id).pos[1])).toBeLessThan(1e-9);
    expect(Math.abs(Math.abs(pointById(m, b.id).pos[0]) - 25)).toBeLessThan(1e-9);
    const [bx, by] = pointById(m, b.id).pos, [cx, cy] = pointById(m, c.id).pos;
    expect(Math.hypot(bx - cx, by - cy)).toBeLessThan(1e-9);
  });

  it("reports conflicting fixes as failed and leaves the positions unchanged", () => {
    const m = emptySketch();
    const p = addPoint(m, [2, 2]);
    const f1 = addConstraint(m, { kind: "fix", point: p.id, at: [0, 0] });
    const f2 = addConstraint(m, { kind: "fix", point: p.id, at: [5, 5] });
    const report = solver.solve(m);
    expect(report.status).toBe("failed");
    expect(report.dof).toBe(-1);
    expect(report.conflicting.length).toBeGreaterThan(0);
    for (const id of report.conflicting) expect([f1.id, f2.id]).toContain(id);
    expect(new Set(report.conflicting).size).toBe(report.conflicting.length);
    expect(p.pos).toEqual([2, 2]);
  });
});

describe("what the constraints leave free", () => {
  it("names both coordinates of a point on a slanted line, and x alone on a horizontal one", () => {
    const m = emptySketch();
    const a = addPoint(m, [0, 0]), b = addPoint(m, [10, 10]), c = addPoint(m, [4, 4]);
    const slant = addLine(m, a.id, b.id);
    addConstraint(m, { kind: "coincident", a: "origin", b: a.id });
    addConstraint(m, { kind: "fix", point: b.id, at: [10, 10] });
    addConstraint(m, { kind: "point_on_curve", point: c.id, curve: slant.id });
    const d = addPoint(m, [0, 20]), e = addPoint(m, [10, 20]);
    const flat = addLine(m, d.id, e.id);
    addConstraint(m, { kind: "fix", point: d.id, at: [0, 20] });
    addConstraint(m, { kind: "horizontal", curve: flat.id });
    expect(solver.solve(m).dof).toBe(2); // c slides along the slant, e along the flat line
    const f = solver.freedoms(m);
    expect(f.points.get(c.id)).toEqual(["x", "y"]);
    expect(f.points.get(e.id)).toEqual(["x"]);
    for (const id of ["origin", a.id, b.id, d.id]) expect(f.points.has(id)).toBe(false);
    expect(f.radii.size).toBe(0);
  });

  it("finds nothing free in a fixed sketch, and skips what determined found", () => {
    const m = emptySketch();
    const a = addPoint(m, [1, 2]);
    addConstraint(m, { kind: "fix", point: a.id, at: [1, 2] });
    solver.solve(m);
    expect(solver.freedoms(m)).toEqual({ points: new Map(), radii: new Set() });
    const free = emptySketch();
    const q = addPoint(free, [3, 4]);
    solver.solve(free);
    expect(solver.freedoms(free).points.get(q.id)).toEqual(["x", "y"]);
    expect(solver.freedoms(free, { points: new Set([q.id]), curves: new Set() }).points.has(q.id)).toBe(false);
  });

  it("names both coordinates of a point on a circle at its top, as at any other place on it", () => {
    for (const at of [[0, 5], [3, 4]] as const) {
      const m = emptySketch();
      const c = addCircle(m, { pos: [0, 0] }, 5);
      addConstraint(m, { kind: "fix", point: c.center, at: [0, 0] });
      addConstraint(m, { kind: "radius", curve: c.id, value: 5 });
      const p = addPoint(m, [...at]);
      addConstraint(m, { kind: "point_on_curve", point: p.id, curve: c.id });
      expect(solver.solve(m).dof).toBe(1);
      expect(pointById(m, p.id).pos[1]).toBeCloseTo(at[1], 9);
      expect(solver.freedoms(m).points.get(p.id), `at ${at}`).toEqual(["x", "y"]);
    }
  });

  it("reports a circle's radius free until it is dimensioned", () => {
    const m = emptySketch();
    const c = addCircle(m, { pos: [5, 5] }, 2);
    addConstraint(m, { kind: "fix", point: c.center, at: [5, 5] });
    solver.solve(m);
    expect([...solver.freedoms(m).radii]).toEqual([c.id]);
    addConstraint(m, { kind: "radius", curve: c.id, value: 2 });
    solver.solve(m);
    expect(solver.freedoms(m).radii.size).toBe(0);
  });
});

describe("what the constraints determine", () => {
  it("is what each group determines on its own, and what fixed points hold", () => {
    const m = emptySketch();
    const [bottom, right] = rectangle(m, 0, 0, 20, 10);
    addConstraint(m, { kind: "coincident", a: "origin", b: m.points[1]!.id });
    addConstraint(m, { kind: "length", curve: bottom!, value: 20 });
    addConstraint(m, { kind: "length", curve: right!, value: 10 });
    const free = rectangle(m, 40, 0, 20, 10);
    solver.solve(m);
    const d = solver.determined(m);
    expect([...d.curves]).toEqual(["l1", "l2", "l3", "l4"]);
    expect(d.points.has("origin")).toBe(true);
    for (const id of free) expect(d.curves.has(id)).toBe(false);
  });

  it("reads a part that is held as held, whatever else in the sketch is free", () => {
    const m = emptySketch();
    const along = addLineAt(m, { pos: [2, 0] }, { pos: [37, 0] }), up = addLineAt(m, { pos: [0, 28] }, { pos: [0, 2] });
    const corner = addPoint(m, [0, 0]);
    addConstraint(m, { kind: "horizontal", curve: along.id });
    addConstraint(m, { kind: "vertical", curve: up.id });
    addConstraint(m, { kind: "coincident", a: "origin", b: corner.id });
    for (const curve of [along.id, up.id]) addConstraint(m, { kind: "point_on_curve", point: corner.id, curve });
    const arc = addArc(m, { pos: [2, 2] }, { pos: [0, 2], ref: up.end }, { pos: [2, 0], ref: along.start });
    for (const b of [along.id, up.id]) addConstraint(m, { kind: "tangent", a: arc.id, b });
    addConstraint(m, { kind: "radius", curve: arc.id, value: 2 });
    const held = { points: ["origin", along.start, up.end, corner.id, arc.center], curves: [arc.id] };
    const read = () => {
      expect(solver.solve(m).status).toBe("ok");
      const d = solver.determined(m);
      return { points: [...d.points], curves: [...d.curves] };
    };
    expect(read()).toEqual(held);
    addCircle(m, { pos: [60, 20] }, 3);
    addLineAt(m, { pos: [50, 40] }, { pos: [60, 40] });
    addLineAt(m, { pos: [50, 10] }, { pos: [105, 10] });
    expect(read()).toEqual(held);
  });
});
