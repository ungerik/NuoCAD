// Free-form curve maths (src/sketch/curves.ts) against upstream's own unit tests in solidcraft
// crates/sketch/src/curves.rs and periodic.rs at 578451de9388ba33580966cf0a486fdaa17e9eee, same tolerances.

import { describe, expect, it } from "vitest";
import type { Vec2 } from "../src/kernel/types.js";
import {
  MAX_SPLINE_POINTS, bsplineBeziers, ellipseMinorFromPoint, ellipsePoint, ellipsePolyline, endCurvature, fitBeziers, fitBeziersMode,
  nearestOnPolyline, periodicBeziers, splineBeziers, splineEndTangent, splinePoint, splinePolyline,
} from "../src/sketch/curves.js";

const dist = (a: Vec2, b: Vec2) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const len = (a: Vec2) => Math.hypot(a[0], a[1]);
const sub = (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]];
const mul = (a: Vec2, s: number): Vec2 => [a[0] * s, a[1] * s];
const unit = (a: Vec2): Vec2 => mul(a, 1 / len(a));
/** de Casteljau, as upstream's test evaluates a Bézier piece. */
const bez = (c: Vec2[], t: number): Vec2 => {
  let v = c;
  while (v.length > 1) v = v.slice(1).map((b, i) => [v[i]![0] * (1 - t) + b[0] * t, v[i]![1] * (1 - t) + b[1] * t] as Vec2);
  return v[0]!;
};

describe("fit splines (curves.rs)", () => {
  it("pass through their points, and a straight row of points stays straight", () => {
    const p: Vec2[] = [[0, 0], [10, 5], [20, 0], [30, 8]];
    const poly = splinePolyline(p, false, 3, false);
    for (const q of p) expect(poly.some((x) => dist(x, q) < 1e-9)).toBe(true);

    const line: Vec2[] = [[0, 0], [1, 1], [3, 3]];
    expect(splinePolyline(line, false, 3, false).every((q) => Math.abs(q[0] - q[1]) < 1e-9)).toBe(true);
    const t = splineEndTangent(line, false, false, false)!;
    expect(Math.abs(t[0] - t[1])).toBeLessThan(1e-9);
  });

  it("have natural (straight) ends: end curvature ≈ 0", () => {
    const p: Vec2[] = [[0, 0], [10, 5], [20, 0]];
    expect(len(endCurvature((t) => splinePoint(p, false, 3, false, t), false))).toBeLessThan(1e-3);
  });

  it("Bézier pieces match the spline, fit and control (degree 2 and 3)", () => {
    const p: Vec2[] = [[0, 0], [10, 5], [20, -3], [30, 8], [35, 0]];
    for (const degree of [2, 3]) {
      const pieces = bsplineBeziers(p, degree);
      expect(pieces.length).toBe(p.length - degree);
      pieces.forEach((c, i) => {
        expect(c.length).toBe(degree + 1);
        for (const t of [0, 0.3, 0.7, 1]) {
          const want = splinePoint(p, true, degree, false, (i + t) / pieces.length);
          expect(dist(bez(c, t), want)).toBeLessThan(1e-9);
        }
      });
    }
    fitBeziers(p).forEach((c, i) => expect(dist(bez(c, 0.4), splinePoint(p, false, 3, false, (i + 0.4) / 4))).toBeLessThan(1e-9));
    expect(splineBeziers(p, false, 3, false)).toEqual(fitBeziers(p));
  });

  it("an end curvature of a quarter circle (sampled exactly) is 1/r towards the centre", () => {
    // Upstream checks this on a conic; conics are not ported, so the same quarter circle is evaluated directly.
    const f = (t: number): Vec2 => [10 * Math.cos((t * Math.PI) / 2), 10 * Math.sin((t * Math.PI) / 2)];
    expect(dist(endCurvature(f, false), [-0.1, 0])).toBeLessThan(1e-5);
    expect(dist(endCurvature(f, true), [0, -0.1])).toBeLessThan(1e-5);
  });
});

describe("control splines (curves.rs)", () => {
  it("are clamped: the polyline starts and ends on the end points, mid point of the cubic Bézier at (5, 7.5)", () => {
    const p: Vec2[] = [[0, 0], [0, 10], [10, 10], [10, 0]];
    const poly = splinePolyline(p, true, 3, false);
    expect(dist(poly[0]!, p[0]!)).toBeLessThan(1e-12);
    expect(dist(poly[poly.length - 1]!, p[3]!)).toBeLessThan(1e-12);
    expect(dist(poly[Math.floor(poly.length / 2)]!, [5, 7.5])).toBeLessThan(1e-9);
  });

  it("run along their end legs", () => {
    const p: Vec2[] = [[0, 0], [0, 10], [10, 10], [10, 0]];
    expect(splineEndTangent(p, true, false, false)).toEqual([0, 1]);
    expect(splineEndTangent(p, true, false, true)).toEqual([0, -1]);
  });
});

describe("ellipses (curves.rs, sketch_create.rs)", () => {
  it("polyline lies on the implicit equation", () => {
    const e = ellipsePolyline([0, 0], [5, 0], 2);
    expect(e.every((q) => Math.abs((q[0] / 5) ** 2 + (q[1] / 2) ** 2 - 1) < 1e-9)).toBe(true);
    expect(dist(e[0]!, e[e.length - 1]!)).toBeLessThan(1e-9);
  });

  it("the minor radius through a point puts that point on the ellipse", () => {
    const c: Vec2 = [1, 2], m: Vec2 = [1 + 6 * Math.cos(0.5), 2 + 6 * Math.sin(0.5)];
    const q: Vec2 = ellipsePoint(c, m, 2.5, 1.1);
    expect(ellipseMinorFromPoint(c, m, q)).toBeCloseTo(2.5, 9);
    // A point on the minor axis is the minor radius itself.
    expect(ellipseMinorFromPoint([0, 0], [5, 0], [0, 3])).toBeCloseTo(3, 12);
  });

  it("refuses a point outside the major axis span, and a major end on the centre", () => {
    expect(() => ellipseMinorFromPoint([0, 0], [5, 0], [5, 1])).toThrow(new RangeError("the minor point must lie within the major axis span"));
    expect(() => ellipseMinorFromPoint([0, 0], [5, 0], [7, 1])).toThrow(RangeError);
    expect(() => ellipseMinorFromPoint([1, 1], [1, 1], [0, 3])).toThrow(RangeError);
  });
});

describe("periodic fit splines (periodic.rs)", () => {
  it("are C2 across unequal chords, and differ from the natural spline", () => {
    const p: Vec2[] = [[0, 0], [4, 0], [3, 2], [-1, 1], [0, 0]];
    const curves = periodicBeziers(p);
    for (let i = 0; i < curves.length; i++) {
      const j = (i + 1) % curves.length;
      const a = curves[i]!, b = curves[j]!;
      const ha = dist(p[i]!, p[i + 1]!), hb = dist(p[j]!, p[j + 1]!);
      expect(a[3]).toEqual(b[0]);
      expect(len(sub(mul(sub(a[3], a[2]), 3 / ha), mul(sub(b[1], b[0]), 3 / hb)))).toBeLessThan(1e-12);
      const second = (c: Vec2[], h: number, s: 1 | -1): Vec2 =>
        s === 1 ? mul([c[3]![0] - 2 * c[2]![0] + c[1]![0], c[3]![1] - 2 * c[2]![1] + c[1]![1]], 6 / (h * h))
          : mul([c[2]![0] - 2 * c[1]![0] + c[0]![0], c[2]![1] - 2 * c[1]![1] + c[0]![1]], 6 / (h * h));
      expect(len(sub(second(a, ha, 1), second(b, hb, -1)))).toBeLessThan(1e-12);
    }
    const legacy = fitBeziers(p);
    const last = legacy[legacy.length - 1]!;
    expect(dist(unit(sub(legacy[0]![1], legacy[0]![0])), unit(sub(last[3], last[2])))).toBeGreaterThan(0.01);
    const global = (t: number) => splinePoint(p, false, 3, true, t);
    const h = 1e-5;
    const d0 = mul(sub(global(h), global(0)), 1 / h), d1 = mul(sub(global(1), global(1 - h)), 1 / h);
    expect(len(sub(d0, d1))).toBeLessThan(0.002);
    expect(fitBeziersMode(p, true)).toEqual(curves);
    expect(dist(splinePolyline(p, false, 3, true).at(-1)!, p[0]!)).toBe(0);
  });

  it("rejects two samples and hostile geometry", () => {
    const a: Vec2 = [0, 0], b: Vec2 = [1, 0];
    const msg = "periodic fit spline needs 3 distinct cyclic samples, an exact closing point, and regular bounded chords";
    expect(() => periodicBeziers([a, b, a, b, a])).toThrow(new RangeError(msg));
    expect(() => periodicBeziers([a, b, [0, 1], b])).toThrow(RangeError);
    expect(() => periodicBeziers([a, b, [Infinity, 1], a])).toThrow(RangeError);
    expect(() => periodicBeziers(Array.from({ length: MAX_SPLINE_POINTS + 1 }, () => a))).toThrow(RangeError);
    // Evaluation of an invalid periodic spline does not throw: the first point, and no polyline.
    expect(splinePoint([a, b, a, b, a], false, 3, true, 0.5)).toEqual(a);
    expect(splinePolyline([a, b, a, b, a], false, 3, true)).toEqual([]);
  });
});

describe("nearestOnPolyline", () => {
  it("finds the nearest segment, the share along it and the distance", () => {
    const n = nearestOnPolyline([[0, 0], [10, 0], [10, 10]], [12, 4]);
    expect(n.index).toBe(1);
    expect(n.t).toBeCloseTo(0.4, 12);
    expect(n.point).toEqual([10, 4]);
    expect(n.distance).toBeCloseTo(2, 12);
    expect(nearestOnPolyline([], [0, 0]).distance).toBe(Infinity);
  });
});
