// A line tangent to an ellipse: the solver measures the ellipse on a polyline of it, and NuoCAD's crate brings the solution
// onto the ellipse itself (kernel/sketch/src/solve.rs touch_ellipses).

import { describe, expect, it } from "vitest";
import { constraintError } from "../src/sketch/constraint-error.js";
import { addConstraint, addEllipse, addLine, addPoint, curveById, emptySketch, pointById, type SketchModel } from "../src/sketch/model.js";
import { solver } from "./support.js";

/** mm: from where on the crate brings the line onto the ellipse, and what it leaves then. */
const TOUCHES = 1.1e-7;

/** The same numbers from 0 to 1 at each run. */
function numbers(seed: number): () => number {
  let s = seed;
  return () => ((s = (s * 48271) % 2147483647) - 1) / 2147483646;
}

/** An ellipse of half-axes `a` and `b` turned by `turn` about its fixed centre, and a line near it that is to be tangent. */
function drawn(a: number, b: number, turn: number, side: number, off: number): { m: SketchModel; e: string; l: string } {
  const m = emptySketch(), u = [Math.cos(turn), Math.sin(turn)] as const;
  const e = addEllipse(m, { pos: [0, 0] }, { pos: [a * u[0], a * u[1]] }, b);
  addConstraint(m, { kind: "fix", point: e.center, at: [0, 0] });
  const n = [Math.cos(side), Math.sin(side)] as const, far = Math.hypot(a * (n[0] * u[0] + n[1] * u[1]), b * (n[1] * u[0] - n[0] * u[1])) * off;
  const end = (t: number) => addPoint(m, [n[0] * far - n[1] * t, n[1] * far + n[0] * t]).id;
  const l = addLine(m, end(-a), end(a * 0.7));
  return { m, e: e.id, l: l.id };
}

describe("a line tangent to an ellipse", () => {
  it.each([20, 120, 900])("touches it, whatever its shape, up to half-axes of %d mm", (most) => {
    const next = numbers(most);
    for (let i = 0; i < 40; i++) {
      const a = most * (0.2 + 0.8 * next()), b = most * (0.2 + 0.8 * next());
      const { m, e, l } = drawn(a, b, next() * 7, next() * 7, 0.8 + 0.5 * next());
      addConstraint(m, { kind: "tangent", a: l, b: e });
      const what = `ellipse ${i}, ${a} by ${b}`;
      expect(solver.solve(m), what).toMatchObject({ status: "ok" });
      expect(constraintError(m, m.constraints.at(-1)!), what).toBeLessThan(TOUCHES);
      // Its smaller radius set afterwards, as a user does.
      addConstraint(m, { kind: "radius", curve: e, value: b * (0.7 + 0.6 * next()) });
      expect(solver.solve(m), `${what}, resized`).toMatchObject({ status: "ok" });
      expect(constraintError(m, m.constraints.at(-2)!), `${what}, resized`).toBeLessThan(TOUCHES);
    }
  });

  it("stays where a held end and a drag put it", () => {
    const { m, e, l } = drawn(300, 100, 0, Math.PI / 2, 1.3);
    addConstraint(m, { kind: "tangent", a: l, b: e });
    const line = curveById(m, l) as { start: string; end: string }, at = pointById(m, line.start).pos;
    expect(solver.solve(m, { hold: [line.start] })).toMatchObject({ status: "ok" });
    expect(pointById(m, line.start).pos).toEqual(at);
    expect(solver.solve(m, { toward: { points: [[line.end, [250, 90]]] } })).toMatchObject({ status: "ok" });
    expect(constraintError(m, m.constraints.at(-1)!)).toBeLessThan(TOUCHES);
  });
});
