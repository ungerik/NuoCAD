// NuoCAD holds every answer of the sketch solver against the sketch's own constraints (src/sketch/kernel-solver.ts,
// constraint-error.ts). The kernel here is a stand-in that answers with the positions a test gives it, so that wrong
// answers can be shown: the solver itself gives none that is known.

import { describe, expect, it } from "vitest";
import type { SketchKernel } from "../src/kernel/client/sketch.js";
import type { Vec2 } from "../src/kernel/types.js";
import { constraintError, missedBy } from "../src/sketch/constraint-error.js";
import { KernelSolver } from "../src/sketch/kernel-solver.js";
import { addArc, addCircle, addConstraint, addEllipse, addLine, addPoint, emptySketch, pointById, type SketchModel } from "../src/sketch/model.js";
import type { SolveReport } from "../src/sketch/solver.js";

const NONE: ReadonlySet<string> = new Set();

/** A kernel that puts the points it is given where `places` says and leaves the others and the radii. */
function answering(at: Record<string, Vec2>): { solver: KernelSolver } {
  const run = (request: { sketch: { points: { id: string; pos: Vec2 }[]; curves: { r?: number }[] } }) => {
    const { points, curves } = request.sketch;
    return { ok: true, value: { points: points.map((p) => at[p.id] ?? p.pos), radii: curves.map((c) => c.r ?? null), dof: 0, redundant: [] } };
  };
  return { solver: new KernelSolver({ run, reproduction: () => { throw new Error("no crash here"); } } as unknown as SketchKernel) };
}

/** A line from (0, 0) to (30, 1), to be level, with a reference dimension of its length. */
function slanted(): SketchModel {
  const m = emptySketch();
  addPoint(m, [0, 0], "p1"), addPoint(m, [30, 1], "p2"), addLine(m, "p1", "p2", false, "l1");
  addConstraint(m, { kind: "horizontal", curve: "l1" });
  addConstraint(m, { kind: "distance", a: "p1", b: "p2", value: 30 }, true);
  return m;
}

describe("an answer of the sketch solver that misses a constraint", () => {
  it("is taken when it meets them, within a millionth of a millimetre", () => {
    const m = slanted();
    expect(answering({ p2: [30, 9e-7] }).solver.solve(m)).toMatchObject({ status: "ok" });
    expect(pointById(m, "p2").pos).toEqual([30, 9e-7]);
  });

  it("is refused with the constraint's name and how far it is off, and the sketch stays as it was", () => {
    const m = slanted(), before = structuredClone(m);
    const report: SolveReport = answering({ p1: [5, 5], p2: [30, 5.25] }).solver.solve(m);
    expect(report).toMatchObject({ status: "failed", dof: -1, conflicting: [m.constraints[0]!.id] });
    expect(report.reason).toBe(`the sketch solver's solution misses ${m.constraints[0]!.id} (horizontal) by 0.25 mm, so it is not used; make the change in smaller steps or another way`);
    expect(m).toEqual(before);
  });

  it("is refused when a place is no number, also of a point nothing holds", () => {
    const m = slanted(), before = structuredClone(m);
    addPoint(m, [7, 7], "free"), addPoint(before, [7, 7], "free");
    expect(answering({ p2: [30, 0], free: [NaN, 7] }).solver.solve(m)).toMatchObject({ status: "failed", conflicting: [], reason: expect.stringContaining("misses free (point)") });
    expect(m).toEqual(before);
  });

  it("is refused when an arc's ends are not on one circle", () => {
    const m = emptySketch();
    const arc = addArc(m, { pos: [0, 0] }, { pos: [5, 0] }, { pos: [0, 5] }, false, "a1");
    expect(answering({ [arc.end]: [0, 6] }).solver.solve(m)).toMatchObject({ status: "failed", conflicting: [], reason: expect.stringContaining("misses a1 (arc) by 1 mm") });
  });

  it("may be off by more in a sketch of many metres, as its coordinates are", () => {
    const m = slanted();
    addPoint(m, [600_000, 0], "far");
    expect(answering({ p2: [30, 5e-4] }).solver.solve(m)).toMatchObject({ status: "ok" });
    expect(answering({ p2: [30, 7e-4] }).solver.solve(slantedFar())).toMatchObject({ status: "failed" });
  });
});

function slantedFar(): SketchModel {
  const m = slanted();
  addPoint(m, [600_000, 0], "far");
  return m;
}

describe("how far a constraint is missed", () => {
  it("counts both half-axes of two equal ellipses", () => {
    const m = emptySketch();
    addEllipse(m, { pos: [0, 0] }, { pos: [10, 0] }, 4, "e1"), addEllipse(m, { pos: [40, 0] }, { pos: [40, 13] }, 5, "e2");
    addConstraint(m, { kind: "equal", a: "e1", b: "e2" });
    expect(constraintError(m, m.constraints[0]!)).toBeCloseTo(3, 12);
  });

  it("gives a smooth join ten times the room of the others", () => {
    // Two circles' arcs run on into one another at (0, 0) with the same direction; their curvatures differ by `off`.
    const joined = (off: number) => {
      const m = emptySketch(), r = 10 + off;
      addArc(m, { pos: [0, 10] }, { pos: [0, 0] }, { pos: [10, 10] }, false, "a1");
      const start = m.curves[0]! as { start: string };
      addArc(m, { pos: [0, r] }, { pos: [-r, r] }, { ref: start.start, pos: [0, 0] }, false, "a2");
      addConstraint(m, { kind: "smooth", a: "a1", b: "a2" });
      return m;
    };
    // Curvatures 1/10 and 1/(10 + off) part by about off/2 over a length of 10.
    const near = joined(1.2e-5), far = joined(2.4e-5);
    expect(constraintError(near, near.constraints[0]!)).toBeCloseTo(6e-6, 8);
    expect(missedBy(near, NONE)).toEqual([]);
    expect(missedBy(far, NONE)).toMatchObject([{ kind: "smooth" }]);
  });

  it("asks for no reference dimension, and for nothing it is told to leave out", () => {
    const m = slanted();
    expect(missedBy(m, NONE)).toMatchObject([{ kind: "horizontal", error: 1 }]);
    expect(missedBy(m, new Set([m.constraints[0]!.id]))).toEqual([]);
  });
});
