// How far a solved sketch misses its constraints (src/sketch/constraint-error.ts), by which NuoCAD refuses what the solver
// gives (kernel-solver.ts): checked against sketches whose error is known, and against what the solver answers.

import { describe, expect, it } from "vitest";
import { sampleSketches, unknownsOf } from "../scripts/kernel/sketch/sample-sketches.js";
import { constraintError, misses, offsetMisses, offSpline } from "../src/sketch/constraint-error.js";
import { addCircle, addConstraint, addLine, addPoint, curvePoints, emptySketch, type ConstraintKind, type SketchModel } from "../src/sketch/model.js";
import { applyOffset } from "../src/sketch/offset.js";
import { solver } from "./support.js";

/** Two lines from (0, 0) to (30, 1) and from (0, 10) to (40, 10), and circles of radius 5 and 2 about (0, 20) and (20, 20). */
function drawn(): SketchModel {
  const m = emptySketch();
  const [a, b, c, d, e, f] = ([[0, 0], [30, 1], [0, 10], [40, 10], [0, 20], [20, 20]] as const).map((at, i) => addPoint(m, at, `p${i + 1}`).id);
  addLine(m, a!, b!, false, "l1"), addLine(m, c!, d!, false, "l2");
  addCircle(m, { ref: e!, pos: [0, 20] }, 5, "c1"), addCircle(m, { ref: f!, pos: [20, 20] }, 2, "c2");
  return m;
}

describe("how far a sketch misses its constraints", () => {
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
    const { model } = sampleSketches().find((t) => t.name === "offset-16")!;
    expect(solver.solve(model).status).toBe("ok");
    expect(offsetMisses(model).length).toBeGreaterThan(0);
    expect(misses(model)[0]!.error).toBeLessThan(1e-6);
    const copies = new Set(model.offsets!.flatMap((o) => o.outputs).flatMap((id) => curvePoints(model.curves.find((c) => c.id === id)!)));
    for (const p of model.points) if (copies.has(p.id)) p.pos = [p.pos[0] + 5, p.pos[1] + 5];
    expect(misses(model)[0]!).toMatchObject({ kind: "offset", error: expect.closeTo(5 * Math.SQRT2, 6) });
  });

  it("finds a copy that lies at the right distance on the wrong side of its source", () => {
    const m = emptySketch(), c = addPoint(m, [0, 0], "c").id;
    addCircle(m, { ref: c, pos: [0, 0] }, 10, "k1");
    const [copy] = applyOffset(m, { curves: ["k1"], side: [0, 1], distance: 2 })[0]!.curves;
    expect(misses(m)[0]!.error).toBeLessThan(1e-12);
    const k = m.curves.find((x) => x.id === copy)! as { r: number };
    expect(k.r).toBeCloseTo(8, 12);
    k.r = 12;
    expect(misses(m)[0]!).toMatchObject({ kind: "offset", error: expect.closeTo(4, 9) });
  });

  it("finds a point on a long spline whose nearest sample is farther than another piece", () => {
    const near = [[0, 2], [1, 2]] as const, long = [[-1000, 0], [1010, 0]] as const;
    expect(offSpline([near, long], [0, 0])).toBeLessThan(1e-6);
  });

  it("counts a constraint it cannot measure as missed, and does not throw", () => {
    const m = drawn();
    m.constraints = [{ id: "k1", kind: { kind: "concentric", a: "l1", b: "c1" }, driven: false }];
    expect(misses(m)[0]!.error, "the farthest of all, and past every tolerance").toBeNaN();
  });

  it("finds nothing missed in what the solver makes of the sample sketches, and each edit before it is solved", () => {
    for (const t of sampleSketches()) {
      if (t.fails || t.options || unknownsOf(t.model) > 120) continue;
      expect(misses(t.model)[0]!.error, `${t.name}, edited`).toBeGreaterThan(1e-3);
      expect(solver.solve(t.model).status, t.name).toBe("ok");
      expect(misses(t.model)[0]!.error, `${t.name}, solved`).toBeLessThan(1e-6);
    }
  });
});
