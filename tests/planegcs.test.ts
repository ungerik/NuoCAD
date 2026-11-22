// The PlanegcsSolver adapter (src/sketch/planegcs.ts) on the constraint kinds the pilot's rectangle does not
// author: coincident, distance (a dimension) and fix, plus a conflicting pair reported as failed with the
// `.x/.y` halves of a fix folded back into one constraint id. Oracle values are analytic.

import { beforeAll, describe, expect, it, vi } from "vitest";
import { initPlanegcsSolver, MAX_GROUP_UNKNOWNS, MAX_SOLVE_UNKNOWNS } from "../src/sketch/planegcs.js";
import { addCircle, addConstraint, addEllipse, addLine, addLineAt, addPoint, emptySketch, pointById } from "../src/sketch/model.js";

let solver: Awaited<ReturnType<typeof initPlanegcsSolver>>;
beforeAll(async () => {
  solver = await initPlanegcsSolver();
});

describe("PlanegcsSolver constraint mapping", () => {
  // Value: protects=fix pins a point, distance sets a point pair's separation, coincident joins two points, and
  // the solve moves only what is free; fails_when=a primitive field name (p_id, p1_id, distance, x/y) or the
  // driving flag drifts from planegcs's API; why_new=the pilot authors horizontal/vertical only; seam=none;
  // no_claim=the LM solver port (a second SketchSolver) and dimension-driven sketches beyond one segment.
  it("solves fix, distance and coincident", () => {
    const m = emptySketch();
    const a = addPoint(m, [1, 1]), b = addPoint(m, [7, 3]), c = addPoint(m, [9, 9]);
    addLine(m, a.id, b.id);
    addConstraint(m, { kind: "fix", point: a.id, at: [0, 0] });
    addConstraint(m, { kind: "horizontal", curve: m.curves[0]!.id });
    addConstraint(m, { kind: "distance", a: a.id, b: b.id, value: 25 });
    addConstraint(m, { kind: "coincident", a: b.id, b: c.id });
    const report = solver.solve(m);
    expect(report).toMatchObject({ status: "ok", conflicting: [], solver: "planegcs" });
    expect(pointById(m, a.id).pos).toEqual([0, 0]);
    expect(Math.abs(pointById(m, b.id).pos[1])).toBeLessThan(1e-9);
    expect(Math.abs(Math.abs(pointById(m, b.id).pos[0]) - 25)).toBeLessThan(1e-9);
    const [bx, by] = pointById(m, b.id).pos, [cx, cy] = pointById(m, c.id).pos;
    expect(Math.hypot(bx - cx, by - cy)).toBeLessThan(1e-9);
  });

  // Value: protects=two fixes that disagree on one point are a failed solve naming the constraint ids once each,
  // and the positions stay where they were; fails_when=the .x/.y dedupe or the conflict check is dropped, or a
  // failed solve still writes positions; why_new=no test drives a failing solve; seam=none; no_claim=redundant
  // (consistent but over-constrained) reporting.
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

  // Value: protects=the size check counts a group joined through lines (equal length, parallel, a point on a line name
  // lines, not points), so a group past planegcs's heap is refused saying so rather than abort the module; fails_when=
  // checkSize ignores constraints that name only lines (each line counts as its own group of 4 unknowns); why_new=
  // /code-review (planegcs.ts checkSize); seam=none; no_claim=the exact heap bound (measured, MAX_GROUP_UNKNOWNS).
  it("counts lines joined by equal, parallel and point-on-line constraints as one group", () => {
    const lines = (n: number) => {
      const m = emptySketch();
      for (let i = 0; i < n; i++) addLineAt(m, { pos: [0, 3 * i] }, { pos: [10 + (i % 3), 3 * i + 1] });
      for (let i = 1; i < n; i++) {
        const [a, b] = [m.curves[i - 1]!.id, m.curves[i]!.id];
        addConstraint(m, i % 3 === 0 ? { kind: "equal", a, b } : i % 3 === 1 ? { kind: "parallel", a, b } : { kind: "point_on_curve", point: (m.curves[i] as { start: string }).start, curve: a });
      }
      return m;
    };
    // Four unknowns per line: one more line than the bound allows, in one group.
    expect(() => solver.solve(lines(MAX_GROUP_UNKNOWNS / 4 + 1))).toThrow(/in one connected group/);
    expect(solver.solve(lines(MAX_GROUP_UNKNOWNS / 4)).status).toBe("ok");
  });
});

describe("PlanegcsSolver ellipse layouts", () => {
  // Value: protects=a failed solve tries the other layout only of ellipses its conflict reaches; fails_when=every failed
  // solve of a sketch with ellipses costs up to eight more solves (holdTries and drag steps multiply it); why_new=the
  // retry tests in ellipse.test.ts need it to fire; seam=none; no_claim=a conflict planegcs does not name (it retries all)
  it("a conflict on a line far from eight ellipses retries none of their layouts", () => {
    const m = emptySketch();
    for (let i = 0; i < 8; i++) addEllipse(m, { pos: [30 * i, 50] }, { pos: [30 * i + 10, 50] }, 4);
    const a = addPoint(m, [0, 0]), b = addPoint(m, [10, 0]);
    addLine(m, a.id, b.id);
    addConstraint(m, { kind: "fix", point: a.id, at: [0, 0] });
    addConstraint(m, { kind: "fix", point: b.id, at: [10, 0] });
    addConstraint(m, { kind: "length", curve: m.curves.at(-1)!.id, value: 5 });
    const attempts = vi.spyOn(solver as unknown as { attempt: () => unknown }, "attempt");
    expect(solver.solve(m).status).toBe("failed");
    expect(attempts).toHaveBeenCalledTimes(1);
    attempts.mockRestore();
  });

  // Value: protects=a solve past MAX_SOLVE_UNKNOWNS in all is refused saying so, though no group is too large; fails_when=
  // only the group bound is checked (a sketch of many separate lines runs planegcs out of memory); why_new=specialist
  // review (only the group bound was tested); seam=none; no_claim=the measured heap bound itself.
  it("refuses a solve with too many unknowns in all", () => {
    const m = emptySketch();
    for (let i = 0; i <= MAX_SOLVE_UNKNOWNS / 4; i++) addLineAt(m, { pos: [0, 3 * i] }, { pos: [10, 3 * i] });
    expect(() => solver.solve(m)).toThrow(/split it over several sketches/);
  });
});

describe("PlanegcsSolver.freedoms", () => {
  // Value: protects=a point held on a slanted line has one freedom and both coordinates free, while a point on a
  // horizontal line has only x free; fails_when=freedoms reports free coordinates from the point's own two freedoms
  // rather than from the probe (both lists would read x and y), or probes a determined point; why_new=freedoms is new
  // (sketch.inspect's `free`); seam=PlanegcsSolver; no_claim=dof counting itself (planegcs).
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

  // Value: protects=a fully fixed sketch has nothing free, and the points `determined` found are not probed again;
  // fails_when=a fixed point is probed (planegcs would report a freedom pinned twice) or a determined point is listed;
  // why_new=freedoms is new; seam=PlanegcsSolver; no_claim=none.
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

  // Value: protects=a point held on a circle at its top reads both coordinates free, as it does anywhere else on the
  // circle; fails_when=freedoms reads one pose only (at the top, pinning y removes no freedom to first order, so the
  // point reads x alone though its y changes as it slides); why_new=/code-review (determined reads two poses, freedoms
  // one); seam=PlanegcsSolver; no_claim=the step size (NEARBY_STEP, shared with determined).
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

  // Value: protects=a circle's radius is free until a dimension or a point on it holds it; fails_when=the radius probe
  // pins an arc's radius type on a circle, or a dimensioned radius is reported free; why_new=freedoms is new;
  // seam=PlanegcsSolver; no_claim=arcs, whose radius follows from their points.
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
