// A line tangent to an ellipse: the solver measures the ellipse on a polyline of it, and NuoCAD's crate brings the solution
// onto the ellipse itself (kernel/sketch/src/solve.rs touch_ellipses).

import { describe, expect, it } from "vitest";
import { constraintError } from "../src/sketch/constraint-error.js";
import { addConstraint, addEllipse, addLine, addPoint, curveById, emptySketch, pointById, type SketchEllipse, type SketchModel } from "../src/sketch/model.js";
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

/** How far (mm) the end `end` of a line to `far`, on the ellipse, is from having the ellipse's own direction there: the angle
 *  between the two, over the ellipse's smaller half-axis. */
function offTouching(m: SketchModel, id: string, end: string, far: string): number {
  const e = curveById(m, id) as SketchEllipse, at = (p: string) => pointById(m, p).pos;
  const c = at(e.center), mj = at(e.major), a = Math.hypot(mj[0] - c[0], mj[1] - c[1]), u = [(mj[0] - c[0]) / a, (mj[1] - c[1]) / a] as const;
  const p = at(end), q = at(far), d = [p[0] - c[0], p[1] - c[1]] as const;
  const x = (d[0] * u[0] + d[1] * u[1]) / (a * a), y = (d[1] * u[0] - d[0] * u[1]) / (e.r * e.r);
  // The ellipse's normal there.
  const n = [x * u[0] - y * u[1], x * u[1] + y * u[0]] as const, w = [q[0] - p[0], q[1] - p[1]] as const;
  return (Math.abs(n[0] * w[0] + n[1] * w[1]) / (Math.hypot(...n) * Math.hypot(...w))) * Math.min(a, e.r);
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

  it.each(["itself", "through a Coincident"])("touches it at the line's end where that is held on the ellipse %s, with another tangent line beside it", (how) => {
    const next = numbers(7);
    for (let i = 0; i < 25; i++) {
      const size = [20, 300, 1000][i % 3]!, a = size * (0.3 + 0.7 * next()), b = size * (0.3 + 0.7 * next()), angle = next() * 6;
      const { m, e, l } = drawn(a, b, next() * 7, next() * 7, 0.8 + 0.5 * next());
      const near = [a * Math.cos(angle), b * Math.sin(angle)] as const;
      const end = addPoint(m, [near[0], near[1]]).id, far = addPoint(m, [near[0] - a * Math.sin(angle), near[1] + b * Math.cos(angle)]).id;
      const other = addLine(m, end, far).id;
      let held = end;
      if (how !== "itself") {
        held = addPoint(m, [near[0], near[1]]).id;
        addConstraint(m, { kind: "coincident", a: end, b: held });
      }
      addConstraint(m, { kind: "point_on_curve", point: held, curve: e });
      const there = addConstraint(m, { kind: "tangent", a: other, b: e });
      const beside = addConstraint(m, { kind: "tangent", a: l, b: e });
      const what = `ellipse ${i}, ${a} by ${b}`;
      expect(solver.solve(m), what).toMatchObject({ status: "ok" });
      expect(constraintError(m, beside), what).toBeLessThan(TOUCHES);
      expect(constraintError(m, there), what).toBeLessThan(TOUCHES);
      expect(offTouching(m, e, end, far), what).toBeLessThan(TOUCHES);
    }
  });

  it.each(["starts at", "is joined to"])("touches it at the end of its major axis where the line %s that", (how) => {
    const next = numbers(11);
    for (let i = 0; i < 25; i++) {
      const size = [20, 300, 1000][i % 3]!, a = size * (0.3 + 0.7 * next()), b = size * (0.3 + 0.7 * next()), turn = next() * 7;
      const { m, e, l } = drawn(a, b, turn, next() * 7, 0.8 + 0.5 * next());
      const major = (curveById(m, e) as SketchEllipse).major, at = pointById(m, major).pos;
      const end = how === "starts at" ? major : addPoint(m, at).id;
      if (end !== major) addConstraint(m, { kind: "coincident", a: end, b: major });
      const lean = turn + Math.PI / 2 + 0.6 * (next() - 0.5), far = addPoint(m, [at[0] + a * Math.cos(lean), at[1] + a * Math.sin(lean)]).id;
      const there = addConstraint(m, { kind: "tangent", a: addLine(m, end, far).id, b: e });
      const beside = addConstraint(m, { kind: "tangent", a: l, b: e });
      const what = `ellipse ${i}, ${a} by ${b}`;
      expect(solver.solve(m), what).toMatchObject({ status: "ok" });
      for (const c of [there, beside]) expect(constraintError(m, c), what).toBeLessThan(TOUCHES);
      expect(offTouching(m, e, end, far), what).toBeLessThan(TOUCHES);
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
