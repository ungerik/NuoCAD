// Free-form curves in both builds of the module (step KS0 of docs/plans/2026-12-27-occt-kernel-module.md, measurement 5):
//
//   node --import tsx scripts/kernel/sketch/freeform.ts [--check]
//
// Every kind of spline upstream has (fit and control, open and closed, a control spline with its own knots and weights),
// each constraint that can name one, solved by the build with upstream's kernel, by the one without, and by PlaneGCS where
// NuoCAD has the curve. What a solve came to is measured here, from the points it gives: how far the point is from the
// curve, how far the line misses touching it, the angle and the bend at a joint. `--check` ends with 1 when the build with
// the kernel misses one it calls solved.

import type { Vec2 } from "../../../src/kernel/types.js";
import { addLine, addPoint, addSpline, curveById, emptySketch, pointById, type ConstraintKind, type SketchModel, type SketchSpline } from "../../../src/sketch/model.js";
import { splinePieces } from "../../../src/sketch/spline.js";
import { initPlanegcsSolver } from "../../../src/sketch/planegcs.js";
import { misses } from "./constraint-error.js";
import { moduleFile, RustSolver, SketchModule, toUpstream, write } from "./rust-solver.js";

type Nurbs = { knots: number[]; weights: number[] };
interface Kind { readonly name: string; readonly control: boolean; readonly degree: number; readonly periodic: boolean; readonly nurbs?: Nurbs }
const KINDS: Kind[] = [
  { name: "fit, open", control: false, degree: 3, periodic: false },
  { name: "fit, closed (periodic)", control: false, degree: 3, periodic: true },
  { name: "control, degree 3", control: true, degree: 3, periodic: false },
  { name: "control, degree 2", control: true, degree: 2, periodic: false },
  { name: "control, own knots and weights", control: true, degree: 3, periodic: false, nurbs: { knots: [0, 0, 0, 0, 0.3, 1, 1, 1, 1], weights: [1, 2.5, 0.6, 1.8, 1] } },
];
const AT: Vec2[] = [[0, 0], [10, 14], [24, 10], [34, -8], [48, 2]];

/** The curve's points at parameter t, 0 to 1, by NuoCAD's pieces, or by de Boor's rule over homogeneous points. */
function curveOf(m: SketchModel, s: SketchSpline, nurbs?: Nurbs): (t: number) => Vec2 {
  if (nurbs) {
    const { knots: u, weights: w } = nurbs, d = s.degree, c = s.points.map((p, i) => [pointById(m, p).pos[0] * w[i]!, pointById(m, p).pos[1] * w[i]!, w[i]!]);
    return (t) => {
      let k = d;
      while (k < c.length - 1 && t >= u[k + 1]!) k++;
      const q = Array.from({ length: d + 1 }, (_, j) => c[j + k - d]!);
      for (let r = 1; r <= d; r++) for (let j = d; j >= r; j--) {
        const a = (t - u[j + k - d]!) / (u[j + 1 + k - r]! - u[j + k - d]!);
        q[j] = q[j]!.map((x, i) => (1 - a) * q[j - 1]![i]! + a * x);
      }
      return [q[d]![0]! / q[d]![2]!, q[d]![1]! / q[d]![2]!];
    };
  }
  const pieces = splinePieces(m, s);
  return (t) => {
    const x = Math.min(t * pieces.length, pieces.length), i = Math.min(Math.floor(x), pieces.length - 1), f = x - i;
    let row = pieces[i]!.map((p) => [p[0], p[1]] as Vec2);
    while (row.length > 1) row = row.slice(1).map((p, j): Vec2 => [row[j]![0] * (1 - f) + p[0] * f, row[j]![1] * (1 - f) + p[1] * f]);
    return row[0]!;
  };
}

/** The least of `f` over 0 to 1: 4,000 samples, then golden-section search round the best. */
function least(f: (t: number) => number): number {
  const N = 4000, g = (Math.sqrt(5) - 1) / 2;
  let near = 0;
  for (let i = 1; i <= N; i++) if (f(i / N) < f(near / N)) near = i;
  let lo = Math.max(0, (near - 1) / N), hi = Math.min(1, (near + 1) / N);
  for (let i = 0; i < 90; i++) {
    const s = hi - g * (hi - lo), t = lo + g * (hi - lo);
    if (f(s) < f(t)) hi = t;
    else lo = s;
  }
  return Math.min(f(near / N), f((lo + hi) / 2));
}

/** How far the infinite line through `a` and `b` is from touching the curve: over the places where the curve runs along the
 *  line's direction, the least distance between them. */
function touching(at: (t: number) => Vec2, a: Vec2, b: Vec2): number {
  const l = Math.hypot(b[0] - a[0], b[1] - a[1]), off = (t: number) => { const p = at(t); return ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) / l; };
  const N = 4000;
  let best = Infinity;
  for (let i = 1; i < N; i++) {
    const [x, y, z] = [off((i - 1) / N), off(i / N), off((i + 1) / N)];
    if ((y - x) * (z - y) > 0) continue;
    const sign = y >= x ? -1 : 1;
    let lo = (i - 1) / N, hi = (i + 1) / N;
    for (let k = 0; k < 60; k++) {
      const s = lo + (hi - lo) / 3, t = hi - (hi - lo) / 3;
      if (sign * off(s) < sign * off(t)) hi = t;
      else lo = s;
    }
    best = Math.min(best, Math.abs(off((lo + hi) / 2)));
  }
  return best;
}

interface Case { readonly name: string; readonly open?: true; /** NuoCAD's own measure refuses it. */ readonly own?: true; /** Has no solution with a control spline held: only a fit spline ends without a bend. */ readonly unsolvable?: true; readonly build: (m: SketchModel, s: SketchSpline) => void; readonly missed: (m: SketchModel, at: (t: number) => Vec2) => number }
const hold = (m: SketchModel, ids: readonly string[]) => void (m.points = m.points.map((p) => (ids.includes(p.id) ? { ...p, fixed: true } : p)));
/** Without NuoCAD's own check, which refuses what PlaneGCS cannot solve (a point on a spline, splineRefusal). */
const constrain = (m: SketchModel, kind: ConstraintKind) => void (m.constraints = [...m.constraints, { id: `k${m.constraints.length + 1}`, kind, driven: false } as SketchModel["constraints"][number]]);
const pos = (m: SketchModel, id: string) => pointById(m, id).pos;
const ends = (m: SketchModel, id: string): [Vec2, Vec2] => { const l = curveById(m, id) as { start: string; end: string }; return [pos(m, l.start), pos(m, l.end)]; };
const CASES: Case[] = [
  {
    name: "Point on curve",
    build: (m, s) => void constrain(m, { kind: "point_on_curve", point: addPoint(m, [17, 5], "q").id, curve: s.id }),
    missed: (m, at) => least((t) => Math.hypot(at(t)[0] - pos(m, "q")[0], at(t)[1] - pos(m, "q")[1])),
  },
  {
    name: "Tangent to a line that does not meet its end",
    own: true,
    build: (m, s) => {
      const l = addLine(m, addPoint(m, [-5, 20]).id, addPoint(m, [40, 21]).id, false, "l");
      hold(m, [l.start]);
      constrain(m, { kind: "tangent", a: l.id, b: s.id });
    },
    missed: (m, at) => touching(at, ...ends(m, "l")),
  },
  {
    name: "Tangent to a line at its end",
    open: true,
    build: (m, s) => void constrain(m, { kind: "tangent", a: addLine(m, s.points[0]!, addPoint(m, [-14, -9]).id, false, "l").id, b: s.id }),
    missed: (m, at) => {
      const [a, b] = ends(m, "l"), h = 1e-3, [p, q, r, s] = [at(0), at(h), at(2 * h), at(3 * h)];
      const u = [0, 1].map((i) => -11 * p[i]! + 18 * q[i]! - 9 * r[i]! + 2 * s[i]!), v = [b[0] - a[0], b[1] - a[1]];
      return Math.abs((u[0]! * v[1]! - u[1]! * v[0]!) / Math.hypot(u[0]!, u[1]!));
    },
  },
  {
    name: "Smooth with a line at its end",
    open: true,
    unsolvable: true,
    build: (m, s) => void constrain(m, { kind: "smooth", a: addLine(m, s.points[0]!, addPoint(m, [-14, -9]).id, false, "l").id, b: s.id }),
    missed: (m, at) => {
      const [a, b] = ends(m, "l"), l = Math.hypot(b[0] - a[0], b[1] - a[1]), h = 1e-3;
      const [p, q, r, s] = [at(0), at(h), at(2 * h), at(3 * h)];
      const d1 = [0, 1].map((i) => (-11 * p[i]! + 18 * q[i]! - 9 * r[i]! + 2 * s[i]!) / (6 * h)), d2 = [0, 1].map((i) => (2 * p[i]! - 5 * q[i]! + 4 * r[i]! - s[i]!) / (h * h));
      const speed = Math.hypot(d1[0]!, d1[1]!), bend = Math.abs(d1[0]! * d2[1]! - d1[1]! * d2[0]!) / speed ** 3;
      return Math.max(Math.abs((d1[0]! * (b[1] - a[1]) - d1[1]! * (b[0] - a[0])) / speed), (bend * l * l) / 2);
    },
  },
];

const planegcs = await initPlanegcsSolver();
const solidcore = new RustSolver(SketchModule.load(moduleFile("solidcore"))), plain = new RustSolver(SketchModule.load(moduleFile("plain")));
/** What the build with the kernel is held to, in mm: a line touching a spline is found on a polyline of it. */
const CLOSE_MM = 1e-3;
let wrong = 0;
console.log("How far the constraint is missed, in mm, by the points each solver gives.\n");
console.log("| Curve | Constraint | Curve held | PlaneGCS | With the kernel | Without it |\n|---|---|---|---|---|---|");
for (const kind of KINDS) for (const c of CASES) for (const held of [true, false]) {
  if (c.open && kind.periodic) continue;
  const m = emptySketch();
  const s = addSpline(m, AT.map((p) => ({ pos: p })), kind.control, kind.degree, kind.periodic, "s1");
  if (held) hold(m, s.points);
  c.build(m, s);
  const shown = (solver: "planegcs" | RustSolver): string => {
    const own = structuredClone(m);
    try {
      let ok: boolean, dof: number;
      if (solver === "planegcs") {
        if (kind.nurbs) return "not in NuoCAD";
        const r = planegcs.solve(own);
        (ok = r.status === "ok"), (dof = r.dof);
      } else {
        const up = toUpstream(own);
        if (kind.nurbs) (up.sketch.curves[0] as Record<string, unknown>)["nurbs"] = kind.nurbs;
        const r = solver.ask(up);
        (ok = r.status === "solved"), (dof = r.dof);
        if (ok) write(own, up, r);
      }
      if (!ok) {
        if (solver === solidcore && !(held && c.unsolvable && kind.control)) wrong++;
        return "fails";
      }
      const off = c.missed(own, curveOf(own, own.curves[0] as SketchSpline, kind.nurbs));
      // Where NuoCAD has the curve, the gate's own measure has to say the same.
      const also = kind.nurbs || c.own ? off : (misses(own)[0]?.error ?? 0);
      if (solver === solidcore && !(off < CLOSE_MM)) wrong++;
      return `${off.toExponential(1)}${off < 1e-6 !== also < 1e-6 ? ` (${also.toExponential(1)} by constraint-error.ts)` : ""}, ${dof} free`;
    } catch (e) {
      if (solver === solidcore) wrong++;
      return `throws: ${String(e).slice(0, 80)}`;
    }
  };
  console.log(`| ${kind.name} | ${c.name} | ${held ? "yes" : "no"} | ${shown("planegcs")} | ${shown(solidcore)} | ${shown(plain)} |`);
}
if (process.argv.includes("--check") && wrong) {
  console.log(`\nWRONG: ${wrong} constraints fail in the build with the kernel, or are missed by more than ${CLOSE_MM} mm`);
  process.exitCode = 1;
}
