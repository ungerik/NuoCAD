// The constraints between free-form curves (splines and ellipses) that upstream solidcraft's sketch solver holds: a point
// on a spline, Tangent of every pair of curves wherever they touch, Curvature (Smooth) between splines and arcs, and
// Concentric with an ellipse, called through DesignOps as an agent would. What a solve came to is measured here from the
// points alone, by sampling the curves (curve-eval.ts), not by the check the solver's answers pass (constraint-error.ts).

import { describe, expect, it } from "vitest";
import { DesignOps } from "../src/ops/cadops.js";
import type { Vec2 } from "../src/kernel/types.js";
import { constraintError } from "../src/sketch/constraint-error.js";
import { addCircle, addConstraint, addLineAt, addPoint, addSpline, emptySketch, type SketchCurve, type SketchModel } from "../src/sketch/model.js";
import { splineAt } from "./curve-eval.js";
import { expectClose, kernel, meta, must, refused, solver } from "./support.js";

function open(): DesignOps {
  const ops = new DesignOps(kernel, solver);
  must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
  return ops;
}

const view = (ops: DesignOps) => ops.sketches().at(-1)!;
const at = (ops: DesignOps, id: string): Vec2 => view(ops).points.find((p) => p.id === id)!.pos;
const curve = (ops: DesignOps, id: string): SketchCurve => view(ops).curves.find((c) => c.id === id)!;
const kinds = (ops: DesignOps) => view(ops).constraints.map((c) => c.kind.kind);
const gap = (a: Vec2, b: Vec2) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** The curve as a function of t in [0, 1]: a line well past both ends and an arc's whole circle, which Tangent takes. */
function course(ops: DesignOps, id: string): (t: number) => Vec2 {
  const c = curve(ops, id);
  if (c.type === "spline") {
    const pts = c.points.map((p) => at(ops, p));
    return (t) => splineAt(pts, c.control, c.degree, c.periodic, t) as Vec2;
  }
  if (c.type === "line") {
    const a = at(ops, c.start), b = at(ops, c.end);
    return (t) => [a[0] + (b[0] - a[0]) * (5 * t - 2), a[1] + (b[1] - a[1]) * (5 * t - 2)];
  }
  const o = at(ops, c.center);
  const u: Vec2 = c.type === "ellipse" ? [at(ops, c.major)[0] - o[0], at(ops, c.major)[1] - o[1]] : [c.type === "circle" ? c.r : gap(at(ops, c.start), o), 0];
  const long = Math.hypot(u[0], u[1]), across = c.type === "ellipse" ? c.r : long;
  return (t) => {
    const x = Math.cos(2 * Math.PI * t), y = (Math.sin(2 * Math.PI * t) * across) / long;
    return [o[0] + u[0] * x - u[1] * y, o[1] + u[1] * x + u[0] * y];
  };
}

/** The place in [lo, hi] where `f` is least, `f` having one least place there. */
function least(f: (t: number) => number, lo: number, hi: number): number {
  const g = (Math.sqrt(5) - 1) / 2;
  let s = hi - g * (hi - lo), t = lo + g * (hi - lo), fs = f(s), ft = f(t);
  for (let i = 0; i < 45; i++) {
    if (fs < ft) (hi = t), (t = s), (ft = fs), (s = hi - g * (hi - lo)), (fs = f(s));
    else (lo = s), (s = t), (fs = ft), (t = lo + g * (hi - lo)), (ft = f(t));
  }
  return (lo + hi) / 2;
}
const N = 200;
const SAMPLES = Array.from({ length: N + 1 }, (_, i) => i / N);

/** Where on `f` the place nearest `q` is. */
function nearest(f: (t: number) => Vec2, samples: readonly Vec2[], q: Vec2): number {
  let i = 0;
  for (let j = 1; j <= N; j++) if (gap(samples[j]!, q) < gap(samples[i]!, q)) i = j;
  return least((t) => gap(f(t), q), Math.max(0, (i - 1) / N), Math.min(1, (i + 1) / N));
}

/** The best touch of curves `a` and `b`: their gap (mm) and the sine between their directions there, of the places where
 *  they come nearest each other. A mere crossing has no gap but a large sine. */
function touch(ops: DesignOps, a: string, b: string): { gap: number; sine: number } {
  const f = course(ops, a), g = course(ops, b), on = SAMPLES.map(g);
  const away = (t: number) => gap(f(t), g(nearest(g, on, f(t))));
  const d = SAMPLES.map(away);
  const along = (h: (t: number) => Vec2, t: number): Vec2 => {
    const e = 1e-6, [p, q] = [h(Math.max(0, t - e)), h(Math.min(1, t + e))], l = gap(p, q);
    return [(q[0] - p[0]) / l, (q[1] - p[1]) / l];
  };
  let best = { gap: Infinity, sine: 1 };
  for (let i = 0; i <= N; i++) {
    if (d[i]! > (d[i - 1] ?? Infinity) || d[i]! > (d[i + 1] ?? Infinity) || d[i]! > 1) continue;
    const t = least(away, Math.max(0, (i - 1) / N), Math.min(1, (i + 1) / N)), p = f(t), s = nearest(g, on, p);
    const [u, v] = [along(f, t), along(g, s)], found = { gap: gap(p, g(s)), sine: Math.abs(u[0] * v[1] - u[1] * v[0]) };
    if (found.gap < 1e-5 ? found.sine < best.sine || best.gap >= 1e-5 : found.gap < best.gap) best = found;
  }
  return best;
}

const P: Vec2[] = [[0, 0], [10, 14], [24, 10], [34, -8], [48, 2]];
/** Draws a curve of the kind with its figure moved by (x, y), and gives its id. */
const DRAW: Record<string, (ops: DesignOps, x: number, y: number) => string> = {
  line: (ops, x, y) => must(ops.sketch.line({ points: [[x - 5, y + 3], [x + 50, y + 9]], infer: false, connect: false }, meta(ops, "a line"))).created!.curves[0]!,
  circle: (ops, x, y) => must(ops.sketch.circleCenter({ center: [x + 12, y + 2], radius: 6 }, meta(ops, "a circle"))).created!.curves[0]!,
  arc: (ops, x, y) => must(ops.sketch.arcCenterPoint({ center: [x + 12, y - 6], start: [x + 22, y - 6], sweep: 180 }, meta(ops, "an arc"))).created!.curves[0]!,
  ellipse: (ops, x, y) => must(ops.sketch.ellipse({ center: [x + 20, y], major: [x + 40, y + 5], minor_radius: 8, axes: false }, meta(ops, "an ellipse"))).created!.curves[0]!,
  "fit spline": (ops, x, y) => must(ops.sketch.splineFitPoint({ points: P.map((p) => [p[0] + x, p[1] + y] as [number, number]), connect: false }, meta(ops, "a fit spline"))).created!.curves[0]!,
  "closed spline": (ops, x, y) => must(ops.sketch.splineFitPoint({ points: P.map((p) => [p[0] + x, p[1] + y] as [number, number]), periodic: true, connect: false }, meta(ops, "a closed spline"))).created!.curves[0]!,
  "control spline": (ops, x, y) => must(ops.sketch.splineControlPoint({ points: P.map((p) => [p[0] + x, p[1] + y] as [number, number]), connect: false }, meta(ops, "a control spline"))).created!.curves[0]!,
};
const NAMES = Object.keys(DRAW), FREE = NAMES.slice(3);

describe("Tangent with a spline or an ellipse", () => {
  // Value: protects=every pair of a spline or an ellipse with any curve touches after Tangent, to the solver's tolerance,
  // in either pick order, and still does after a drag; fails_when=a pair is refused, the two curves cross or stay apart,
  // or the solve answers from the curves' polylines (upstream's own: up to 0.03 mm off, or a false touch at an end);
  // why_new=NuoCAD refused them; seam=none; no_claim=which of several touching places the solve takes.
  const pairs = FREE.flatMap((a) => NAMES.filter((b) => !FREE.includes(b) || FREE.indexOf(b) >= FREE.indexOf(a)).map((b) => [a, b] as const));
  it.each(pairs)("%s and %s", (a, b) => {
    const ops = open();
    const [ia, ib] = [DRAW[a]!(ops, 0, 0), DRAW[b]!(ops, 3, 16)];
    const before = touch(ops, ia, ib);
    expect(before.gap > 1e-5 || before.sine > 1e-3, "they touched before the constraint").toBe(true);
    must(ops.sketch.constraintTangent({ a: ib, b: ia }, meta(ops, "touching")));
    const t = touch(ops, ia, ib);
    expect(t.gap).toBeLessThan(1e-5);
    expect(t.sine).toBeLessThan(1e-3);
    expect(kinds(ops)).toEqual(["tangent"]);
    expect(view(ops).report.status).toBe("ok");
    // What is free is read at that solution, which upstream's own measure of the two curves need not accept.
    const solved = structuredClone(view(ops)) as unknown as SketchModel;
    expect(solver.freedoms!(solved, solver.determined!(solved)).points.size).toBeGreaterThan(0);
    const grab = curve(ops, ib), p = grab.type === "spline" ? grab.points[1]! : grab.type === "line" ? grab.end : grab.center, from = at(ops, p);
    must(ops.sketch.drag({ entity: p, to: [from[0] + 2, from[1] + 3] }, meta(ops, "moved on")));
    const after = touch(ops, ia, ib);
    expect(after.gap).toBeLessThan(1e-5);
    expect(after.sine).toBeLessThan(1e-3);
  });
});

describe("a Tangent between free-form curves, at its limits", () => {
  // Value: protects=a drag the constraints refuse stays refused: the second solve, which names the touching place, must not
  // solve the sketch as it was and call that the drag's answer; fails_when=the radius asked for is reported as met while the
  // circle keeps its own; why_new=review of the second solve; seam=SketchSolver.solve; no_claim=how near a drag gets.
  it("does not take a refused drag for done", () => {
    const m = emptySketch(), held = ([[0, 0], [10, 8], [20, 0]] as const).map((pos, i) => ({ ref: addPoint(m, pos, `q${i}`, true).id, pos }));
    addSpline(m, held, false, 3, false, "s1");
    const o = addPoint(m, [10, 20], "o", true);
    addCircle(m, { ref: o.id, pos: o.pos }, 11, "c1");
    addConstraint(m, { kind: "tangent", a: "c1", b: "s1" });
    expect(solver.solve(m).status).toBe("ok");
    const r = (m.curves.find((c) => c.id === "c1") as { r: number }).r;
    const pulled = structuredClone(m), report = solver.solve(pulled, { toward: { radii: [["c1", r + 4]] } });
    const got = (pulled.curves.find((c) => c.id === "c1") as { r: number }).r;
    expect(got).toBeCloseTo(r, 6);
    expect(report.status).toBe("failed");
  });

  // Value: protects=a solved line that runs parallel to the spline in two places 0.008 of it apart, beside an inflection, and
  // touches it in one, counts as tangent; fails_when=the check finds the other place only and refuses the solution;
  // why_new=random sketches were refused for it; seam=constraintError.
  it("finds the touch of two parallel places close together", () => {
    const m = emptySketch();
    const pts = ([[6.362400751855538, 16.640246290608808], [17.428549464874802, 26.22189813971079], [31.81163621075907, 11.582343733144196], [43.39765070382275, 16.66038472842691]] as const).map((pos) => ({ pos }));
    addSpline(m, pts, true, 3, false, "s1");
    addLineAt(m, { pos: [17.11559059041651, 20.562814320725206] }, { pos: [43.03490622952644, 12.968177746855364] }, "l1");
    expect(constraintError(m, addConstraint(m, { kind: "tangent", a: "l1", b: "s1" }))).toBeLessThan(1e-7);
  });

  // Value: protects=a line's end that a spline shares is still picked as the line's; fails_when=two owners make the point
  // refused, which it was not before splines had ends to pick; why_new=review; seam=endedBy.
  it("takes the line at an end it shares with a spline", () => {
    const ops = open(), [x, y] = [20, 0], q = must(ops.sketch.point({ point: [x, y] }, meta(ops, "a joint"))).created!.points[0]!;
    must(ops.sketch.splineFitPoint({ points: [[0, 0], [10, 8], q] }, meta(ops, "a spline to it")));
    const l = must(ops.sketch.line({ points: [q, [x + 15, y + 6]] }, meta(ops, "a line on from it"))).created!.curves[0]!;
    const c = must(ops.sketch.circleCenter({ center: [x, y + 12], radius: 8 }, meta(ops, "a circle"))).created!.curves[0]!;
    must(ops.sketch.constraintTangent({ a: q, b: c }, meta(ops, "ends on the circle")));
    expect(view(ops).constraints.at(-1)!.kind).toMatchObject({ kind: "tangent", a: l, b: c });
  });
});

/** How far point `p` is from curve `id`. */
function off(ops: DesignOps, p: string, id: string): number {
  const f = course(ops, id), q = at(ops, p);
  return gap(f(nearest(f, SAMPLES.map(f), q)), q);
}
const end = (ops: DesignOps, id: string, last: boolean): string => {
  const c = curve(ops, id);
  if (c.type === "spline") return last ? c.points.at(-1)! : c.points[0]!;
  if (c.type === "line" || c.type === "arc") return last ? c.end : c.start;
  throw new Error(`${id} has no end`);
};

describe("a point held on a spline's curve", () => {
  // Value: protects=Coincident of a point and a spline holds the point on the curve, either pick order, and it follows the
  // spline's points; fails_when=it is refused, or only the polyline is met; why_new=NuoCAD refused it; seam=none;
  // no_claim=where along the curve the point goes.
  it.each(["fit spline", "closed spline", "control spline"])("%s: the point goes on the curve and follows it", (kind) => {
    for (const order of [0, 1]) {
      const ops = open(), id = DRAW[kind]!(ops, 0, 0);
      const q = must(ops.sketch.point({ point: [17, 5] }, meta(ops, "a point"))).created!.points[0]!;
      must(ops.sketch.constraintCoincident(order ? { a: q, b: id } : { a: id, b: q }, meta(ops, "on the curve")));
      expect(kinds(ops)).toEqual(["point_on_curve"]);
      expect(off(ops, q, id)).toBeLessThan(1e-6);
      const s = curve(ops, id);
      must(ops.sketch.drag({ entity: s.type === "spline" ? s.points[2]! : "", to: [26, 18] }, meta(ops, "a point of the spline dragged")));
      expect(off(ops, q, id)).toBeLessThan(1e-6);
    }
  });

  it("refuses a spline's own points, a line drawn onto it snaps, and a crossing with it is held on both", () => {
    const ops = open(), id = DRAW["fit spline"]!(ops, 0, 0);
    expect(refused(ops.sketch.constraintCoincident({ a: `${id}.p1`, b: id }, meta(ops, "its own point")), "BadParams").what).toContain("is a point of");
    const l = must(ops.sketch.line({ points: [`on:${id}:17,13` as never, [17, 40]], infer: false }, meta(ops, "a line from the curve"))).created!.curves[0]!;
    expect(kinds(ops)).toContain("point_on_curve");
    expect(off(ops, end(ops, l, false), id)).toBeLessThan(1e-6);
    must(ops.sketch.line({ points: [[-5, 5], [50, 5]], infer: false, connect: false }, meta(ops, "a line across")));
    const x = must(ops.sketch.point({ point: `x:l2+${id}:28,5` as never }, meta(ops, "where they cross"))).created!.points[0]!;
    expect([off(ops, x, id), off(ops, x, "l2")].every((d) => d < 1e-6)).toBe(true);
  });
});

describe("Tangent from a spline's end", () => {
  // Value: protects=a spline's end and a curve: the end lies on the curve and the spline runs along it there, in one step
  // (upstream tangent_at_end takes the one curve that ends there, a spline too); fails_when=the end is refused again, only
  // one of the two constraints lands, or the spline is tangent elsewhere; why_new=NuoCAD took lines and arcs only.
  it.each([["fit spline", "circle"], ["control spline", "circle"], ["fit spline", "ellipse"], ["control spline", "ellipse"], ["fit spline", "closed spline"], ["control spline", "fit spline"]] as const)("the end of a %s on a %s", (a, b) => {
    const ops = open(), ia = DRAW[a]!(ops, 0, 0), ib = DRAW[b]!(ops, 50, 6), q = end(ops, ia, true);
    must(ops.sketch.constraintTangent({ a: q, b: ib }, meta(ops, "ends along it")));
    expect(kinds(ops)).toEqual(["point_on_curve", "tangent"]);
    expect(off(ops, q, ib)).toBeLessThan(1e-6);
    const f = course(ops, ia), g = course(ops, ib), s = nearest(g, SAMPLES.map(g), at(ops, q)), e = 1e-6;
    const [u, v] = [[f(1 - e), f(1)], [g(Math.max(0, s - e)), g(Math.min(1, s + e))]].map(([p, r]) => [(r![0] - p![0]) / gap(p!, r!), (r![1] - p![1]) / gap(p!, r!)] as Vec2) as unknown as [Vec2, Vec2];
    expect(Math.abs(u[0] * v[1] - u[1] * v[0])).toBeLessThan(1e-4);
  });
});

describe("Tangent at an end that two places could hold", () => {
  const dir = (f: (t: number) => Vec2, t: number): Vec2 => {
    const e = 1e-7, p = f(Math.max(0, t - e)), q = f(Math.min(1, t + e)), l = gap(p, q);
    return [(q[0] - p[0]) / l, (q[1] - p[1]) / l];
  };
  const turn = (u: Vec2, v: Vec2) => Math.abs(u[0] * v[1] - u[1] * v[0]);
  const twice = () => {
    const ops = open();
    must(ops.sketch.splineControlPoint({ points: [[0, 0], [5, 12], [25, 14], [30, 0]] }, meta(ops, "the upper one")));
    const [s1] = view(ops).curves, c = s1 as Extract<SketchCurve, { type: "spline" }>;
    must(ops.sketch.splineControlPoint({ points: [c.points[0]!, [4, -9], [22, -12], c.points.at(-1)!] }, meta(ops, "the lower one")));
    return { ops, a: s1!.id, b: view(ops).curves[1]!.id, last: c.points.at(-1)! };
  };

  // Value: protects=the picked end is the one that is held; fails_when=two splines that share both ends are made tangent at the
  // other end and the command reports success; why_new=a review of this branch showed it; no_claim=Curvature, which takes curves.
  it("refuses the end that the solver would not take, and its hint works", () => {
    const { ops, a, b, last } = twice();
    expect(JSON.stringify(ops.sketch.constraintTangent({ a: `${a}.end`, b }, meta(ops, "at the far end")))).toContain(`and a Tangent holds them there, not at ${last}`);
    expect(kinds(ops)).not.toContain("tangent");
    must(ops.sketch.constraintTangent({ a: `${a}.start`, b }, meta(ops, "at the first end")));
    expect(turn(dir(course(ops, a), 0), dir(course(ops, b), 0))).toBeLessThan(1e-5);
    must(ops.sketch.line({ points: [last, [38, -6]], infer: false }, meta(ops, "a short line")));
    const l = view(ops).curves.at(-1)!.id;
    for (const s of [a, b]) must(ops.sketch.constraintTangent({ a: l, b: s }, meta(ops, "along the line")));
    expect(turn(dir(course(ops, a), 1), dir(course(ops, b), 1))).toBeLessThan(1e-5);
    expect(turn(dir(course(ops, a), 0), dir(course(ops, b), 0))).toBeLessThan(1e-5);
  });

  // Value: protects=a line that starts at an inner fit point or at an ellipse's major end runs along the curve there, picked by
  // its end or whole; fails_when=the end is refused as "a point of" the curve, or the two touch elsewhere; why_new=the same review.
  it.each([["a fit spline", true], ["a fit spline", false], ["an ellipse", true], ["an ellipse", false]] as const)("a line from a point of %s, its end picked: %s", (what, byEnd) => {
    const ops = open();
    if (what === "an ellipse") must(ops.sketch.ellipse({ center: [0, 0], major: [12, 3], minor_radius: 5, axes: false }, meta(ops, "an ellipse")));
    else must(ops.sketch.splineFitPoint({ points: [[0, 0], [10, 8], [22, 12], [40, 0]] }, meta(ops, "a spline")));
    const c = curve(ops, view(ops).curves[0]!.id), on = c.type === "ellipse" ? c.major : c.type === "spline" ? c.points[1]! : "";
    must(ops.sketch.line({ points: [on, [20, 25]], infer: false }, meta(ops, "a line from it")));
    const l = view(ops).curves.at(-1)!, free = view(ops).report.dof;
    must(ops.sketch.constraintTangent({ a: byEnd ? `${l.id}.start` : l.id, b: c.id }, meta(ops, "along it")));
    expect(kinds(ops)).toEqual(["coincident", "tangent"]);
    expect(view(ops).report.dof).toBe(free - 1);
    expect(view(ops).report.redundant).toEqual([]);
    const g = course(ops, c.id), s = nearest(g, SAMPLES.map(g), at(ops, on)), f = course(ops, l.id);
    expect(gap(g(s), at(ops, on))).toBeLessThan(1e-6);
    expect(turn(dir(g, s), dir(f, 0.5))).toBeLessThan(1e-5);
  });
});

describe("what a review of the free-form constraints found", () => {
  type Points = readonly (string | readonly [number, number])[];
  const control = (ops: DesignOps, points: Points, connect = false) => must(ops.sketch.splineControlPoint({ points: points as never, connect }, meta(ops, "a control spline"))).created!.curves[0]!;
  const line = (ops: DesignOps, a: Vec2, b: Vec2) => must(ops.sketch.line({ points: [a, b] as never, infer: false, connect: false }, meta(ops, "a line"))).created!.curves[0]!;
  const fix = (ops: DesignOps, ...ids: string[]) => ids.forEach((entity) => must(ops.sketch.constraintFix({ entity }, meta(ops, "held"))));

  // Value: protects=where curves meet twice, the check looks where the solver holds them (a shared point before a Coincident);
  // fails_when=the two orders part and a Tangent or Curvature that the solver holds is refused; why_new=three reviewers found it.
  it.each(["whole", "end", "start", "curvature"] as const)("a joint by Coincident and one shared point, %s picked", (pick) => {
    const ops = open(), a = control(ops, [[0, 0], [5, 12], [25, 14], [30, 0]], true), last = (curve(ops, a) as Extract<SketchCurve, { type: "spline" }>).points.at(-1)!;
    const b = control(ops, ["origin", [4, -9], [22, -12], last], true);
    const r = pick === "curvature" ? ops.sketch.constraintCurvature({ a, b }, meta(ops, "G2")) : ops.sketch.constraintTangent({ a: pick === "whole" ? a : `${a}.${pick}`, b }, meta(ops, "G1"));
    // The origin stays a point of its own, so the two starts are joined; the far end is one point of both.
    expect(kinds(ops)).toContain("coincident");
    expect((curve(ops, b) as Extract<SketchCurve, { type: "spline" }>).points.at(-1)).toBe(last);
    if (pick === "start" || pick === "end") expect(r.ok).toBe(pick === "end");
    else must(r);
  });

  // Value: protects=Trim at a crossing leaves the touch and both shapes alone; fails_when=the new end held on the spline becomes the
  // place of the Tangent and the spline bends.
  it("trims a tangent line at its crossing with the same spline without moving either", () => {
    const ops = open(), s = control(ops, [[0, -20], [10, 30], [20, -40], [30, 40]]), l = line(ops, [1, 0], [29, 0]);
    must(ops.sketch.constraintTangent({ a: s, b: l }, meta(ops, "touching")));
    const before = (curve(ops, s) as Extract<SketchCurve, { type: "spline" }>).points.map((p) => at(ops, p)), f = course(ops, s);
    const [p, q] = [at(ops, `${(curve(ops, l) as Extract<SketchCurve, { type: "line" }>).start}`), at(ops, (curve(ops, l) as Extract<SketchCurve, { type: "line" }>).end)];
    must(ops.sketch.trim({ curve: l, at: [25, p[1] + ((q[1] - p[1]) * (25 - p[0])) / (q[0] - p[0])] }, meta(ops, "the piece past the crossing")));
    (curve(ops, s) as Extract<SketchCurve, { type: "spline" }>).points.forEach((id, i) => expect(gap(at(ops, id), before[i]!)).toBeLessThan(1e-6));
    const end = at(ops, (curve(ops, l) as Extract<SketchCurve, { type: "line" }>).end);
    expect(gap(f(nearest(f, SAMPLES.map(f), end)), end)).toBeLessThan(1e-5);
    expect(end[0]).toBeGreaterThan(18);
  });

  // Value: the same for a cut at the spline's own end, which a Coincident holds; fails_when=that joint becomes the Tangent's place.
  it("trims a tangent line at the end of the same spline without moving either", () => {
    const ops = open(), s = control(ops, [[0, 7.2], [10, -11.2], [20, 13.067], [30, 0]]), l = line(ops, [2, 0], [40, 0]);
    must(ops.sketch.constraintTangent({ a: s, b: l }, meta(ops, "touching")));
    const pts = (curve(ops, s) as Extract<SketchCurve, { type: "spline" }>).points, before = pts.map((p) => at(ops, p));
    const ends = () => { const c = curve(ops, l) as Extract<SketchCurve, { type: "line" }>; return [at(ops, c.start), at(ops, c.end)] as const; };
    const [p, q] = ends();
    must(ops.sketch.trim({ curve: l, at: [36, p[1] + ((q[1] - p[1]) * (36 - p[0])) / (q[0] - p[0])] }, meta(ops, "the piece past the end")));
    expect(ends()[1][0]).toBeLessThan(31);
    pts.forEach((id, i) => expect(gap(at(ops, id), before[i]!)).toBeLessThan(1e-6));
  });

  // Value: protects=Curvature is checked at the joint where the solver holds it; fails_when=an end held on the other curve is taken.
  it("holds Curvature at a joint while another end lies on the same spline", () => {
    const ops = open(), a = control(ops, [[0, 0], [5, 12], [25, 14], [30, 0]], true), b = control(ops, ["origin", [-5, -12], [10, -14], [15, 9]], true);
    must(ops.sketch.constraintCoincident({ a: `${b}.end`, b: a }, meta(ops, "its end on the other")));
    must(ops.sketch.constraintCurvature({ a, b }, meta(ops, "G2")));
  });

  // Value: protects=a Tangent at an end held on a spline goes with that end; fails_when=Trim leaves it on the piece that keeps the
  // id, which touches the spline anywhere.
  it("names the piece that ends on the spline after a Trim in the middle", () => {
    const ops = open(), s = control(ops, [[0, 0], [10, 14], [25, 14], [35, 0]]), l = line(ops, [-30, 30], [12, 12]);
    for (const x of [-20, -10]) line(ops, [x, 0], [x, 50]);
    const end = (curve(ops, l) as Extract<SketchCurve, { type: "line" }>).end;
    must(ops.sketch.constraintTangent({ a: end, b: s }, meta(ops, "ends along it")));
    const p = at(ops, (curve(ops, l) as Extract<SketchCurve, { type: "line" }>).start), q = at(ops, end), t = (-15 - p[0]) / (q[0] - p[0]);
    must(ops.sketch.trim({ curve: l, at: [-15, p[1] + t * (q[1] - p[1])] }, meta(ops, "the middle piece")));
    const held = view(ops).constraints.find((c) => c.kind.kind === "point_on_curve" && c.kind.curve === s)!.kind as { point: string };
    const owner = view(ops).curves.find((c) => c.type === "line" && c.end === held.point)!.id, k = view(ops).constraints.find((c) => c.kind.kind === "tangent")!.kind as { a: string; b: string };
    expect(owner).not.toBe(l);
    expect([k.a, k.b].sort()).toEqual([owner, s].sort());
  });

  // Value: the same where the line is joined to the spline at one end, which is where the Tangent is held, and only lies on it
  // at the other; fails_when=two candidate ends leave the Tangent with the piece that lost the joint.
  it.each(["trim", "break"] as const)("a %s leaves the Tangent at the joint, and nothing moves", (how) => {
    const ops = open(), s = control(ops, [[0, 0], [10, 20], [30, 24], [50, -10]]), on = (curve(ops, s) as Extract<SketchCurve, { type: "spline" }>).points[0]!;
    const l = must(ops.sketch.line({ points: [[43, 2], on] as never, infer: false }, meta(ops, "a chord"))).created!.curves[0]!;
    for (const x of [15, 25]) line(ops, [x, -40], [x, 60]);
    const ends = () => { const c = curve(ops, l) as Extract<SketchCurve, { type: "line" }>; return [at(ops, c.start), at(ops, c.end)] as const; };
    must(ops.sketch.constraintCoincident({ a: (curve(ops, l) as Extract<SketchCurve, { type: "line" }>).start, b: s }, meta(ops, "its start on the spline")));
    must(ops.sketch.constraintTangent({ a: l, b: s }, meta(ops, "tangent at the joint")));
    const [p, q] = ends(), mid: [number, number] = [20, p[1] + ((20 - p[0]) / (q[0] - p[0])) * (q[1] - p[1])], before = (curve(ops, s) as Extract<SketchCurve, { type: "spline" }>).points.map((i) => at(ops, i));
    must(how === "trim" ? ops.sketch.trim({ curve: l, at: mid }, meta(ops, "cut")) : ops.sketch.break({ curve: l, at: mid } as never, meta(ops, "cut")));
    (curve(ops, s) as Extract<SketchCurve, { type: "spline" }>).points.forEach((i, n) => expect(gap(at(ops, i), before[n]!)).toBeLessThan(1e-5));
    const k = view(ops).constraints.find((c) => c.kind.kind === "tangent")!.kind as { a: string; b: string }, piece = curve(ops, k.a === s ? k.b : k.a) as Extract<SketchCurve, { type: "line" }>;
    expect(Math.min(gap(at(ops, piece.start), before[0]!), gap(at(ops, piece.end), before[0]!))).toBeLessThan(1e-5);
  });

  // Value: the same where line and spline meet at both ends and the constraint names the spline first: its order says which end.
  it.each(["tangent", "curvature"] as const)("a trimmed chord keeps its %s at the end where it was held", (kind) => {
    const ops = open(), s = control(ops, [[0, 0], [5, 12], [25, 14], [30, 0]]), pts = (curve(ops, s) as Extract<SketchCurve, { type: "spline" }>).points;
    const l = must(ops.sketch.line({ points: [pts.at(-1)!, pts[0]!] as never, infer: false }, meta(ops, "a chord"))).created!.curves[0]!;
    for (const x of [12, 18]) line(ops, [x, -60], [x, 60]);
    must(kind === "tangent" ? ops.sketch.constraintTangent({ a: s, b: l }, meta(ops, "G1")) : ops.sketch.constraintCurvature({ a: s, b: l }, meta(ops, "G2")));
    const before = pts.map((i) => at(ops, i)), c = curve(ops, l) as Extract<SketchCurve, { type: "line" }>, p = at(ops, c.start), q = at(ops, c.end);
    must(ops.sketch.trim({ curve: l, at: [15, p[1] + ((15 - p[0]) / (q[0] - p[0])) * (q[1] - p[1])] }, meta(ops, "the middle")));
    (curve(ops, s) as Extract<SketchCurve, { type: "spline" }>).points.forEach((i, n) => expect(gap(at(ops, i), before[n]!)).toBeLessThan(1e-5));
  });

  // Value: protects=Curvature at ends one Coincident ties while the other ends are joined through a third point.
  it("holds Curvature at the ends tied directly", () => {
    const ops = open(), a = control(ops, [[1, 0], [6, 12], [26, 14], [31, 0]]), b = control(ops, [[1, 0], [5, -9], [23, -12], [31, 0]]);
    const p = must(ops.sketch.point({ point: [1, 0], connect: false } as never, meta(ops, "between"))).created!.points[0]!;
    for (const [x, y] of [[`${a}.start`, p], [`${b}.start`, p], [`${a}.end`, `${b}.end`]] as const) must(ops.sketch.constraintCoincident({ a: x, b: y }, meta(ops, "tied")));
    must(ops.sketch.constraintCurvature({ a, b }, meta(ops, "G2")));
  });

  // Value: protects=what the check takes for a touch; fails_when=a cusp, whose derivative is nothing, counts as parallel to
  // anything, or a short first leg makes a square crossing small.
  it.each([["across a cusp", [[1, 0], [11, 10], [1, 10], [11, 0]], [0, 7.5], [20, 7.5]], ["square to the far end of a spline with a tiny first leg", [[0, 20], [0.0000001, 20], [10, 10], [10, 0]], [0, 0], [20, 0]]] as const)("refuses a fixed line %s", (_, points, p, q) => {
    const ops = open(), s = control(ops, points), l = line(ops, [...p], [...q]);
    fix(ops, s, l);
    expect(ops.sketch.constraintTangent({ a: s, b: l }, meta(ops, "no touch")).ok).toBe(false);
  });

  // Value: protects=the end of a spline that runs back into its first point; fails_when=its start is held and success reported.
  it("refuses the end of a spline that starts there too, and takes its start", () => {
    const ops = open(), s = control(ops, ["origin", [10, 0], [0, 10], "origin"]), l = line(ops, [-5, 0], [20, 0]);
    expect(refused(ops.sketch.constraintTangent({ a: `${s}.end`, b: l }, meta(ops, "its end")), "BadParams").what).toContain("holds its start");
    must(ops.sketch.constraintTangent({ a: `${s}.start`, b: l }, meta(ops, "its start")));
  });

  // Value: protects=a point on a spline beside where it crosses itself; fails_when=only the nearest sample's branch is searched.
  it("holds a point on a spline that crosses itself", () => {
    const ops = open(), s = control(ops, [[0, 0], [20, 20], [-10, 20], [10, 0]]);
    const p = must(ops.sketch.point({ point: [5.0089397, 6.01386] }, meta(ops, "a point on it"))).created!.points[0]!;
    must(ops.sketch.constraintCoincident({ a: p, b: s }, meta(ops, "held")));
  });
});

/** The unit direction into the curve at an end, and its curvature vector there: exact for a cubic's first piece. */
function bend(ops: DesignOps, id: string, last: boolean): { into: Vec2; bend: Vec2 } {
  const c = curve(ops, id);
  if (c.type === "arc") {
    const o = at(ops, c.center), p = at(ops, last ? c.end : c.start), r = gap(o, p), side = last ? 1 : -1;
    return { into: [(side * (p[1] - o[1])) / r, (-side * (p[0] - o[0])) / r], bend: [(o[0] - p[0]) / r ** 2, (o[1] - p[1]) / r ** 2] };
  }
  const f = course(ops, id), h = 1e-2;
  const [p0, p1, p2, p3] = (c.type === "line" ? [at(ops, last ? c.end : c.start), at(ops, last ? c.start : c.end)] : [0, 1, 2, 3].map((i) => f(last ? 1 - i * h : i * h))) as [Vec2, Vec2, Vec2, Vec2];
  if (c.type === "line") return { into: [(p1[0] - p0[0]) / gap(p0, p1), (p1[1] - p0[1]) / gap(p0, p1)], bend: [0, 0] };
  const d = [0, 1].map((i) => (-11 * p0[i]! + 18 * p1[i]! - 9 * p2[i]! + 2 * p3[i]!) / (6 * h)), dd = [0, 1].map((i) => (2 * p0[i]! - 5 * p1[i]! + 4 * p2[i]! - p3[i]!) / h ** 2);
  const l = Math.hypot(d[0]!, d[1]!), k = (d[0]! * dd[1]! - d[1]! * dd[0]!) / l ** 4;
  return { into: [d[0]! / l, d[1]! / l], bend: [-d[1]! * k, d[0]! * k] };
}

describe("Curvature (Smooth) with splines", () => {
  // Value: protects=every pair of open curves a solve can hold meets with one direction and one curvature, and keeps them
  // after a drag; fails_when=a pair is refused, or only the direction is met; why_new=NuoCAD held a line and a control
  // spline only; seam=none; no_claim=a control spline of a degree above 3 (refused).
  it.each([["line", "fit spline"], ["fit spline", "fit spline"], ["fit spline", "control spline"], ["arc", "control spline"], ["control spline", "control spline"]] as const)("%s and %s", (a, b) => {
    const ops = open(), ia = DRAW[a]!(ops, 0, 0), from = at(ops, end(ops, ia, true));
    const ib = DRAW[b]!(ops, from[0] + 2, from[1] + 1);
    must(ops.sketch.constraintCoincident({ a: end(ops, ia, true), b: end(ops, ib, false) }, meta(ops, "joined")));
    must(ops.sketch.constraintCurvature({ a: ia, b: ib }, meta(ops, "one curvature")));
    const check = () => {
      const [x, y] = [bend(ops, ia, true), bend(ops, ib, false)];
      expect(x.into[0] * y.into[1] - x.into[1] * y.into[0]).toBeCloseTo(0, 6);
      expectClose(x.bend, y.bend, 1e-6);
    };
    check();
    const s = curve(ops, ib), p = s.type === "spline" ? s.points[2]! : "", q = at(ops, p);
    must(ops.sketch.drag({ entity: p, to: [q[0] + 3, q[1] + 4] }, meta(ops, "the second curve pulled")));
    check();
    expect(view(ops).report.status).toBe("ok");
  });

  it("refuses what no solve can hold, with why", () => {
    const ops = open();
    const a = DRAW["arc"]!(ops, 0, 0), s = must(ops.sketch.splineFitPoint({ points: [end(ops, a, true), [-10, -20], [-20, -10]] }, meta(ops, "a fit spline from the arc"))).created!.curves[0]!;
    expect(refused(ops.sketch.constraintCurvature({ a, b: s }, meta(ops, "G2")), "BadParams").what).toContain("ends straight");
    const e = DRAW["ellipse"]!(ops, 50, 50);
    expect(refused(ops.sketch.constraintCurvature({ a: e, b: s }, meta(ops, "G2")), "BadParams").what).toContain("sharing an end point");
  });

  // Value: protects=a Smooth whose curves came apart says that it holds nothing, to an agent (sketch.solve, sketch.inspect),
  // and holds again once they meet; a Tangent in the same place goes on holding; fails_when=`inactive` stays empty while
  // the sketch lists a constraint that holds nothing; why_new=nothing said so; seam=inactiveConstraints.
  it("is inactive while its curves share no end, and holds again when they meet", () => {
    const ops = open(), a = DRAW["control spline"]!(ops, 0, 0), b = DRAW["control spline"]!(ops, 50, 3);
    must(ops.sketch.constraintFix({ entity: end(ops, a, true) }, meta(ops, "the joint stays")));
    const joint = () => must(ops.sketch.constraintCoincident({ a: end(ops, a, true), b: end(ops, b, false) }, meta(ops, "joined")));
    joint();
    const k = must(ops.sketch.constraintCurvature({ a, b }, meta(ops, "one curvature"))).created!.constraints[0]!;
    expect(must(ops.sketch.solve({})).inactive).toEqual([]);
    // A fixed end is not merged with the other: the Coincident stays a constraint, and can be deleted.
    must(ops.sketch.delete({ entities: [view(ops).constraints.find((c) => c.kind.kind === "coincident")!.id] }, meta(ops, "apart")));
    expect(must(ops.sketch.solve({}))).toMatchObject({ status: "solved", inactive: [k] });
    expect(must(ops.sketch.inspect({})).inactive).toEqual([k]);
    joint();
    expect(must(ops.sketch.solve({})).inactive).toEqual([]);
    expectClose(bend(ops, a, true).bend, bend(ops, b, false).bend, 1e-6);
  });
});

describe("Concentric with an ellipse (NuoCAD's own)", () => {
  // Value: protects=an ellipse shares its centre with a circle, an arc, another ellipse or a point, the first pick staying;
  // fails_when=it is refused, or lands and the centres stay apart (upstream's solver reads an ellipse's centre as (0, 0));
  // why_new=NuoCAD refused it; seam=concentricPoint and the adapter's Concentric.
  it.each(["circle", "arc", "ellipse"])("and %s", (kind) => {
    for (const first of [0, 1]) {
      const ops = open(), e = DRAW["ellipse"]!(ops, 0, 0), o = DRAW[kind]!(ops, 9, 20);
      const centre = (id: string) => at(ops, (curve(ops, id) as { center: string }).center);
      const stays = first ? o : e, was = centre(stays);
      must(ops.sketch.constraintConcentric(first ? { a: o, b: e } : { a: e, b: o }, meta(ops, "one centre")));
      expectClose(centre(e), centre(o), 1e-9);
      expectClose(centre(stays), was, 1e-9);
    }
  });

  it("and a point", () => {
    const ops = open(), e = DRAW["ellipse"]!(ops, 0, 0);
    must(ops.sketch.constraintConcentric({ a: "origin", b: e }, meta(ops, "about the origin")));
    expectClose(at(ops, `${e}.center`), [0, 0], 1e-9);
  });
});
