// The sketch solver gate measures how far a solved sketch misses its constraints with its own code (step KS0 of
// docs/plans/2026-12-27-occt-kernel-module.md). This checks that measure against sketches whose error is known, with
// PlaneGCS alone: the Rust solver's module is built by scripts/kernel/lane-sketch.sh only.

import { beforeAll, describe, expect, it } from "vitest";
import { run, solvesDiffer } from "../scripts/kernel/sketch/compare.js";
import { constraintError, misses, offsetMisses } from "../scripts/kernel/sketch/constraint-error.js";
import { toUpstream } from "../scripts/kernel/sketch/rust-solver.js";
import { timingSet, unknownsOf } from "../scripts/kernel/sketch/timing-set.js";
import { addCircle, addConstraint, addLine, addPoint, curvePoints, emptySketch, type ConstraintKind, type SketchModel } from "../src/sketch/model.js";
import { initPlanegcsSolver, type PlanegcsSolver } from "../src/sketch/planegcs.js";
import type { SketchSolver } from "../src/sketch/solver.js";

let solver: PlanegcsSolver;
beforeAll(async () => void (solver = await initPlanegcsSolver()));

/** Two lines from (0, 0) to (30, 1) and from (0, 10) to (40, 10), and circles of radius 5 and 2 about (0, 20) and (20, 20). */
function drawn(): SketchModel {
  const m = emptySketch();
  const [a, b, c, d, e, f] = ([[0, 0], [30, 1], [0, 10], [40, 10], [0, 20], [20, 20]] as const).map((at, i) => addPoint(m, at, `p${i + 1}`).id);
  addLine(m, a!, b!, false, "l1"), addLine(m, c!, d!, false, "l2");
  addCircle(m, { ref: e!, pos: [0, 20] }, 5, "c1"), addCircle(m, { ref: f!, pos: [20, 20] }, 2, "c2");
  return m;
}

describe("how far a sketch misses its constraints, as the sketch solver gate counts it", () => {
  it.each<[ConstraintKind, number]>([
    [{ kind: "horizontal", curve: "l1" }, 1],
    [{ kind: "vertical", curve: "l1" }, 30],
    [{ kind: "coincident", a: "p1", b: "p3" }, 10],
    [{ kind: "parallel", a: "l1", b: "l2" }, Math.atan2(1, 30) * Math.hypot(30, 1)],
    [{ kind: "equal", a: "c1", b: "c2" }, 3],
    [{ kind: "tangent", a: "l2", b: "c1" }, 5],
    [{ kind: "point_on_curve", point: "p3", curve: "c1" }, 5],
    [{ kind: "distance", a: "p5", b: "p6", value: 18 }, 2],
    [{ kind: "radius", curve: "c1", value: 4 }, 1],
    // 20 apart, less both radii.
    [{ kind: "circle_distance", a: "c1", b: "c2", value: 10 }, 3],
    [{ kind: "fix", point: "p2", at: [30, 4] }, 3],
  ])("%o is missed by %f mm", (kind, mm) => {
    const m = drawn();
    addConstraint(m, kind);
    expect(constraintError(m, m.constraints[0]!)).toBeCloseTo(mm, 9);
  });

  it("finds the copies of an offset that stay behind their sources, or lie at another distance", () => {
    const { model } = timingSet().find((t) => t.name === "offset-16")!;
    expect(solver.solve(model).status).toBe("ok");
    expect(offsetMisses(model).length).toBeGreaterThan(0);
    expect(misses(model)[0]!.error).toBeLessThan(1e-6);
    const copies = new Set(model.offsets!.flatMap((o) => o.outputs).flatMap((id) => curvePoints(model.curves.find((c) => c.id === id)!)));
    for (const p of model.points) if (copies.has(p.id)) p.pos = [p.pos[0] + 5, p.pos[1] + 5];
    expect(misses(model)[0]!).toMatchObject({ kind: "offset", error: expect.closeTo(5, 6) });
  });

  it("calls a position that is no number, and a line shrunk to nothing, a difference", () => {
    const m = drawn(), off = structuredClone(m), report = { status: "ok", dof: 0, redundant: [], conflicting: [], solver: "" } as const;
    off.points[2]!.pos = [NaN, 0];
    expect(solvesDiffer({ report, ms: 0 }, { report, ms: 0 }, m, off).differs).toEqual(["place"]);
    const shrinks: SketchSolver = { solve: (s) => ((s.points.find((p) => p.id === "p2")!.pos = [0, 0]), report) };
    const rs = run(shrinks, structuredClone(m));
    expect(solvesDiffer({ report, ms: 0 }, rs, m, m).differs).toEqual(["rust collapses"]);
  });

  it("finds nothing missed in what PlaneGCS solves of the timing set, and each edit before it is solved", () => {
    for (const t of timingSet()) {
      if (t.beyond || t.fails || t.options || unknownsOf(t.model) > 120) continue;
      expect(misses(t.model)[0]!.error, `${t.name}, edited`).toBeGreaterThan(1e-3);
      expect(solver.solve(t.model).status, t.name).toBe("ok");
      expect(misses(t.model)[0]!.error, `${t.name}, solved`).toBeLessThan(1e-6);
    }
  });

  it("writes every point, curve and constraint of the timing set in upstream's form", () => {
    for (const t of timingSet()) {
      const { sketch } = toUpstream(t.model);
      expect(sketch.curves, t.name).toHaveLength(t.model.curves.length);
      expect(sketch.points.length, t.name).toBeGreaterThanOrEqual(t.model.points.length);
      expect(sketch.constraints.length, t.name).toBeGreaterThan(0);
    }
  });
});
