// Free-form curves in both builds of the module (step KS0 of docs/plans/2026-12-27-occt-kernel-module.md, measurement 5):
//
//   node --import tsx scripts/kernel/sketch/freeform.ts [--check]
//
// Every kind of spline upstream has (fit and control, open and closed, a control spline with its own knots and weights),
// each constraint that can name one, solved by the build with upstream's kernel, by the one without, and by PlaneGCS where
// NuoCAD has the curve. What a solve came to is measured here, from the points it gives: how far the point is from the
// curve, how far the line misses touching it, the angle and the bend at a joint. `--check` ends with 1 when the build with
// the kernel fails one that has a solution, or misses it by more than the gate's tolerance (a tangent away from the curve's
// ends: 0.001 mm; a bend: 0.00002 mm).

import type { Vec2 } from "../../../src/kernel/types.js";
import { addLine, addPoint, addSpline, curveById, emptySketch, pointById, type ConstraintKind, type SketchModel, type SketchSpline } from "../../../src/sketch/model.js";
import { splinePieces } from "../../../src/sketch/spline.js";
import { collapsed } from "../../../src/ops/sketchops.js";
import { initPlanegcsSolver } from "../../../src/sketch/planegcs.js";
import { TOLERANCE_MM } from "./bar.js";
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

/** A number that changes with t: its value, and its first and half its second derivative there. */
type Jet = readonly [number, number, number];
const add = (a: Jet, b: Jet): Jet => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const times = (a: Jet, b: Jet): Jet => [a[0] * b[0], a[0] * b[1] + a[1] * b[0], a[0] * b[2] + a[1] * b[1] + a[2] * b[0]];
const over = (a: Jet, b: Jet): Jet => {
  const q = a[0] / b[0], r = (a[1] - q * b[1]) / b[0];
  return [q, r, (a[2] - q * b[2] - r * b[1]) / b[0]];
};
/** From `a` at 0 to `b` at 1, at `f`. */
const mix = (a: Jet, b: Jet, f: Jet): Jet => add(times([1 - f[0], -f[1], -f[2]], a), times(f, b));
const still = (x: number): Jet => [x, 0, 0];

/** A curve: its point at parameter t, 0 to 1, and x and y there with their derivatives. */
interface Curve { readonly at: (t: number) => Vec2; readonly jet: (t: number) => [Jet, Jet] }

/** The curve by NuoCAD's pieces, or by de Boor's rule over homogeneous points. */
function curveOf(m: SketchModel, s: SketchSpline, nurbs?: Nurbs): Curve {
  const jet = jetOf(m, s, nurbs);
  return { jet, at: (t) => { const [x, y] = jet(t); return [x[0], y[0]]; } };
}

function jetOf(m: SketchModel, s: SketchSpline, nurbs?: Nurbs): (t: number) => [Jet, Jet] {
  if (nurbs) {
    const { knots: u, weights: w } = nurbs, d = s.degree, c = s.points.map((p, i) => [pointById(m, p).pos[0] * w[i]!, pointById(m, p).pos[1] * w[i]!, w[i]!]);
    return (t) => {
      let k = d;
      while (k < c.length - 1 && t >= u[k + 1]!) k++;
      const q = Array.from({ length: d + 1 }, (_, j) => c[j + k - d]!.map(still));
      for (let r = 1; r <= d; r++) for (let j = d; j >= r; j--) {
        const wide = u[j + 1 + k - r]! - u[j + k - d]!, a: Jet = [(t - u[j + k - d]!) / wide, 1 / wide, 0];
        q[j] = q[j]!.map((x, i) => mix(q[j - 1]![i]!, x, a));
      }
      return [over(q[d]![0]!, q[d]![2]!), over(q[d]![1]!, q[d]![2]!)];
    };
  }
  const pieces = splinePieces(m, s);
  return (t) => {
    const x = Math.min(t * pieces.length, pieces.length), i = Math.min(Math.floor(x), pieces.length - 1), f: Jet = [x - i, pieces.length, 0];
    let row = pieces[i]!.map((p): [Jet, Jet] => [still(p[0]), still(p[1])]);
    while (row.length > 1) row = row.slice(1).map((p, j): [Jet, Jet] => [mix(row[j]![0], p[0], f), mix(row[j]![1], p[1], f)]);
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

interface Case { readonly name: string; readonly open?: true; /** NuoCAD's own measure refuses it. */ readonly own?: true; /** What it may be missed by in the build with the kernel, in mm, where that is more than the gate's tolerance. */ readonly close?: number; /** Has no solution with a control spline held: only a fit spline ends without a bend. */ readonly unsolvable?: true; readonly build: (m: SketchModel, s: SketchSpline) => void; readonly missed: (m: SketchModel, curve: Curve) => number }
const hold = (m: SketchModel, ids: readonly string[]) => void (m.points = m.points.map((p) => (ids.includes(p.id) ? { ...p, fixed: true } : p)));
/** Without NuoCAD's own check, which refuses what PlaneGCS cannot solve (a point on a spline, splineRefusal). */
const constrain = (m: SketchModel, kind: ConstraintKind) => void (m.constraints = [...m.constraints, { id: `k${m.constraints.length + 1}`, kind, driven: false } as SketchModel["constraints"][number]]);
const pos = (m: SketchModel, id: string) => pointById(m, id).pos;
const ends = (m: SketchModel, id: string): [Vec2, Vec2] => { const l = curveById(m, id) as { start: string; end: string }; return [pos(m, l.start), pos(m, l.end)]; };
const CASES: Case[] = [
  {
    name: "Point on curve",
    build: (m, s) => void constrain(m, { kind: "point_on_curve", point: addPoint(m, [17, 5], "q").id, curve: s.id }),
    missed: (m, { at }) => least((t) => Math.hypot(at(t)[0] - pos(m, "q")[0], at(t)[1] - pos(m, "q")[1])),
  },
  {
    name: "Tangent to a line that does not meet its end",
    own: true,
    // Upstream finds the place where the line touches on a polyline of the curve.
    close: 1e-3,
    build: (m, s) => {
      const l = addLine(m, addPoint(m, [-5, 20]).id, addPoint(m, [40, 21]).id, false, "l");
      hold(m, [l.start]);
      constrain(m, { kind: "tangent", a: l.id, b: s.id });
    },
    missed: (m, { at }) => touching(at, ...ends(m, "l")),
  },
  {
    name: "Tangent to a line at its end",
    open: true,
    build: (m, s) => void constrain(m, { kind: "tangent", a: addLine(m, s.points[0]!, addPoint(m, [-14, -9]).id, false, "l").id, b: s.id }),
    missed: (m, { jet }) => {
      const [a, b] = ends(m, "l"), [x, y] = jet(0);
      return Math.abs((x[1] * (b[1] - a[1]) - y[1] * (b[0] - a[0])) / Math.hypot(x[1], y[1]));
    },
  },
  {
    name: "Smooth with a line at its end",
    open: true,
    unsolvable: true,
    // Upstream measures the bend by a finite step (docs/kernel-gate-ks0.md, question 2).
    close: 2e-5,
    build: (m, s) => void constrain(m, { kind: "smooth", a: addLine(m, s.points[0]!, addPoint(m, [-14, -9]).id, false, "l").id, b: s.id }),
    missed: (m, { jet }) => {
      const [a, b] = ends(m, "l"), l = Math.hypot(b[0] - a[0], b[1] - a[1]), [x, y] = jet(0);
      const speed = Math.hypot(x[1], y[1]), bend = (2 * Math.abs(x[1] * y[2] - y[1] * x[2])) / speed ** 3;
      return Math.max(Math.abs((x[1] * (b[1] - a[1]) - y[1] * (b[0] - a[0])) / speed), (bend * l * l) / 2);
    },
  },
];

if (process.env["KS0_WASM"]) throw new Error("KS0_WASM names one module, and this compares the two builds");
const planegcs = await initPlanegcsSolver();
const solidcore = new RustSolver(SketchModule.load(moduleFile("solidcore"))), plain = new RustSolver(SketchModule.load(moduleFile("plain")));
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
      // A line of no length has every direction.
      const off = collapsed(m, own) ? Infinity : c.missed(own, curveOf(own, own.curves[0] as SketchSpline, kind.nurbs));
      // Where NuoCAD has the curve, the gate's own measure has to say the same.
      const also = kind.nurbs || c.own ? off : (misses(own)[0]?.error ?? 0);
      if (solver === solidcore && !(off <= (c.close ?? TOLERANCE_MM))) wrong++;
      return `${off.toExponential(1)}${off < 1e-6 !== also < 1e-6 ? ` (${also.toExponential(1)} by constraint-error.ts)` : ""}, ${dof} free`;
    } catch (e) {
      if (solver === solidcore) wrong++;
      return `throws: ${String(e).slice(0, 80)}`;
    }
  };
  console.log(`| ${kind.name} | ${c.name} | ${held ? "yes" : "no"} | ${shown("planegcs")} | ${shown(solidcore)} | ${shown(plain)} |`);
}
if (process.argv.includes("--check") && wrong) {
  console.log(`\nWRONG: ${wrong} constraints fail in the build with the kernel, or are missed by more than the check allows`);
  process.exitCode = 1;
}
