// The PlanegcsSolver adapter (src/sketch/planegcs.ts) on the constraint kinds the pilot's rectangle does not
// author: coincident, distance (a dimension) and fix, plus a conflicting pair reported as failed with the
// `.x/.y` halves of a fix folded back into one constraint id. Oracle values are analytic.

import { beforeAll, describe, expect, it, vi } from "vitest";
import { initPlanegcsSolver } from "../src/sketch/planegcs.js";
import { addConstraint, addEllipse, addLine, addPoint, emptySketch, pointById } from "../src/sketch/model.js";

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
});
