// Splines on the sketch solver:
//
//   node --import tsx scripts/kernel/sketch/freeform.ts [--check] [--solidcore]
//
// Every kind of spline NuoCAD has (fit and control, open and closed), each constraint that can name one, solved by the file
// NuoCAD uses, whose curve functions are kernel/sketch-curves, and by PlaneGCS; with --solidcore also by the build with
// upstream's geometry kernel, whose functions those stand in for. What a solve came to is measured here, from the points it
// gives: how far the point is from the curve, the angle and the bend at a joint.
// `--check` ends with 1 when the Rust solver, in either build, fails a case that has a solution, or misses it by more than
// the gate's tolerance. A line that touches a spline away from its ends is not among them: NuoCAD offers no such constraint,
// and its check of every answer (kernel-solver.ts) refuses one.

import type { Vec2 } from "../../../src/kernel/types.js";
import { addLine, addPoint, addSpline, curveById, emptySketch, pointById, type ConstraintKind, type SketchModel, type SketchSpline } from "../../../src/sketch/model.js";
import { splinePieces } from "../../../src/sketch/spline.js";
import { collapsed } from "../../../src/ops/sketchops.js";
import { initPlanegcsSolver } from "../../../src/sketch/planegcs.js";
import { TOLERANCE_MM } from "./bar.js";
import { misses } from "../../../src/sketch/constraint-error.js";
import type { SketchSolver } from "../../../src/sketch/solver.js";
import { loadSolver } from "./built.js";

interface Kind { readonly name: string; readonly control: boolean; readonly degree: number; readonly periodic: boolean }
const KINDS: Kind[] = [
  { name: "fit, open", control: false, degree: 3, periodic: false },
  { name: "fit, closed (periodic)", control: false, degree: 3, periodic: true },
  { name: "control, degree 3", control: true, degree: 3, periodic: false },
  { name: "control, degree 2", control: true, degree: 2, periodic: false },
];
const AT: Vec2[] = [[0, 0], [10, 14], [24, 10], [34, -8], [48, 2]];

/** A number that changes with t: its value, and its first and half its second derivative there. */
type Jet = readonly [number, number, number];
const add = (a: Jet, b: Jet): Jet => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const times = (a: Jet, b: Jet): Jet => [a[0] * b[0], a[0] * b[1] + a[1] * b[0], a[0] * b[2] + a[1] * b[1] + a[2] * b[0]];
/** From `a` at 0 to `b` at 1, at `f`. */
const mix = (a: Jet, b: Jet, f: Jet): Jet => add(times([1 - f[0], -f[1], -f[2]], a), times(f, b));
const still = (x: number): Jet => [x, 0, 0];

/** A curve: its point at parameter t, 0 to 1, and x and y there with their derivatives. */
interface Curve { readonly at: (t: number) => Vec2; readonly jet: (t: number) => [Jet, Jet] }

/** The curve by NuoCAD's pieces. */
function curveOf(m: SketchModel, s: SketchSpline): Curve {
  const jet = jetOf(m, s);
  return { jet, at: (t) => { const [x, y] = jet(t); return [x[0], y[0]]; } };
}

function jetOf(m: SketchModel, s: SketchSpline): (t: number) => [Jet, Jet] {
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

interface Case { readonly name: string; readonly open?: true; /** Has no solution with a control spline held: only a fit spline ends without a bend. */ readonly unsolvable?: true; readonly build: (m: SketchModel, s: SketchSpline) => void; readonly missed: (m: SketchModel, curve: Curve) => number }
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
    build: (m, s) => void constrain(m, { kind: "smooth", a: addLine(m, s.points[0]!, addPoint(m, [-14, -9]).id, false, "l").id, b: s.id }),
    missed: (m, { jet }) => {
      const [a, b] = ends(m, "l"), l = Math.hypot(b[0] - a[0], b[1] - a[1]), [x, y] = jet(0);
      const speed = Math.hypot(x[1], y[1]), bend = (2 * Math.abs(x[1] * y[2] - y[1] * x[2])) / speed ** 3;
      return Math.max(Math.abs((x[1] * (b[1] - a[1]) - y[1] * (b[0] - a[0])) / speed), (bend * l * l) / 2);
    },
  },
];

if (process.env["NUOCAD_SKETCH_WASM"]) throw new Error("NUOCAD_SKETCH_WASM names one file, and this may compare two builds");
const planegcs = await initPlanegcsSolver(), builds = process.argv.includes("--solidcore") ? (["plain", "solidcore"] as const) : (["plain"] as const);
const solvers: SketchSolver[] = [planegcs, ...(await Promise.all(builds.map(loadSolver)))];
let wrong = 0;
console.log("How far the constraint is missed, in mm, by the points each solver gives.\n");
const columns = ["Curve", "Constraint", "Curve held", "PlaneGCS", ...builds.map((b) => (b === "plain" ? "The Rust solver" : "With upstream's kernel"))];
console.log(`| ${columns.join(" | ")} |\n|${"---|".repeat(columns.length)}`);
for (const kind of KINDS) for (const c of CASES) for (const held of [true, false]) {
  if (c.open && kind.periodic) continue;
  const m = emptySketch();
  const s = addSpline(m, AT.map((p) => ({ pos: p })), kind.control, kind.degree, kind.periodic, "s1");
  if (held) hold(m, s.points);
  c.build(m, s);
  const shown = (solver: SketchSolver): string => {
    const own = structuredClone(m);
    try {
      const { status, dof } = solver.solve(own);
      if (status !== "ok") {
        if (solver !== planegcs && !(held && c.unsolvable && kind.control)) wrong++;
        return "fails";
      }
      // A line of no length has every direction.
      const off = collapsed(m, own) ? Infinity : c.missed(own, curveOf(own, own.curves[0] as SketchSpline));
      // The gate's own measure has to say the same.
      const also = misses(own)[0]?.error ?? 0;
      if (solver !== planegcs && !(off <= TOLERANCE_MM)) wrong++;
      return `${off.toExponential(1)}${off < 1e-6 !== also < 1e-6 ? ` (${also.toExponential(1)} by constraint-error.ts)` : ""}, ${dof} free`;
    } catch (e) {
      if (solver !== planegcs) wrong++;
      return `throws: ${String(e).slice(0, 80)}`;
    }
  };
  console.log(`| ${kind.name} | ${c.name} | ${held ? "yes" : "no"} | ${solvers.map(shown).join(" | ")} |`);
}
if (process.argv.includes("--check") && wrong) {
  console.log(`\nWRONG: ${wrong} constraints fail on the Rust solver, or are missed by more than the check allows`);
  process.exitCode = 1;
}
