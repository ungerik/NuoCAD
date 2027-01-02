// What the sketch solver's file answers to a request, and what a crash does (step KS1 of
// docs/plans/2026-12-27-occt-kernel-module.md):
//
//   node --import tsx scripts/kernel/sketch/requests.ts [--build solidcore|plain]
//
// That a failure says why and names nothing but the request's own constraints, that nothing is kept between two requests,
// that a sketch is found again from the state it was last solved in, that a crash is a failure like any other and the next
// solve runs on a fresh instance, and that a reproduction file fails the same way again. It exits with 1 when one of them
// does not hold.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { readReproduction, SketchKernel, writeReproduction, type SketchAnswerTo, type SketchResult } from "../../../src/kernel/client/sketch.js";
import type { Sketch, SketchConstraintKind, SketchCurve, SketchGroup, SketchPoint, SketchRequest, SketchReproduction, SolveSketch, WireConstraint, WireMove } from "../../../src/kernel/generated/sketch.js";
import { requestSketch, solvedState } from "../../../src/sketch/kernel-solver.js";
import { readFlags } from "../args.js";
import { buildNamed, moduleFile } from "./built.js";
import { sampleSketches } from "./sample-sketches.js";

const { given } = readFlags("usage: node --import tsx scripts/kernel/sketch/requests.ts [--build solidcore|plain]", { "--build": true }, false);
const module = new WebAssembly.Module(readFileSync(moduleFile(buildNamed(given.get("--build")?.at(-1)))));
const kernel = await SketchKernel.load(module);
let wrong = 0;
const check = (what: string, ok: boolean, seen?: unknown) => {
  console.log(`${ok ? "ok   " : "WRONG"} ${what}${ok || seen === undefined ? "" : `: ${JSON.stringify(seen).slice(0, 600)}`}`);
  if (!ok) wrong++;
};

type Solve = { op: "solveSketch" } & SolveSketch;
const solve = (sketch: Sketch, more: Partial<SolveSketch> = {}) => kernel.run<Solve>({ op: "solveSketch", sketch, ...more });
const point = (id: string, x: number, y: number, fixed = false): SketchPoint => ({ id, pos: [x, y], fixed });
const line = (id: string, start: string, end: string): SketchCurve => ({ id, type: "line", start, end });
const circle = (id: string, center: string, r: number): SketchCurve => ({ id, type: "circle", center, r });
const held = (kinds: Record<string, SketchConstraintKind>) => Object.entries(kinds).map(([id, kind]) => ({ id, kind }));
const near = (a: number | null | undefined, b: number) => a !== null && a !== undefined && Math.abs(a - b) < 1e-6;
/** The kind of a failure, or its refusal. */
const why = (r: SketchResult<unknown>) => (r.ok ? "ok" : r.failure.kind.type === "refused" ? r.failure.kind.refusal : r.failure.kind.type);
/** The constraints a failure names. */
const named = (r: SketchResult<unknown>) => (!r.ok && r.failure.kind.type === "notBuilt" ? r.failure.kind.alerts.flatMap((a) => a.constraints).sort() : []);
/** An answer without what it took, which is another time each time. */
const told = (r: SketchResult<unknown>) => JSON.stringify(r.ok ? r.value : [r.failure.operation, r.failure.kind, r.failure.detail, r.failure.input, r.failure.debug.attempts, r.failure.debug.panic]);

// The build.
const { pin } = JSON.parse(readFileSync(path.resolve(import.meta.dirname, "../../../docs/solidcraft-port-ledger.json"), "utf8")) as { pin: string };
const folder = path.resolve(import.meta.dirname, "../../../kernel/sketch/patches");
const patches = (existsSync(folder) ? readdirSync(folder) : []).filter((f) => f.endsWith(".patch")).sort().map((f) => f.slice(0, -".patch".length));
check("the file says which solver it was built from, and with which patches", kernel.build.solver === (patches.length ? `${pin} with ${patches.join(", ")}` : pin) && /^[0-9a-f]{16,}$/.test(kernel.build.id), kernel.build);

// The timing set: each is asked twice, with everything else asked in between.
const set = sampleSketches().map((t) => ({ name: t.name, request: { op: "solveSketch", sketch: requestSketch(t.model), ...(t.options?.hold?.length ? { hold: [...t.options.hold] } : {}) } as Solve }));
const [first, second] = [1, 2].map(() => set.map((t) => kernel.run(t.request)));
check("a request is answered the same again, whatever was asked in between", set.every((_, i) => told(second![i]!) === told(first![i]!)));
const strange = set.flatMap((t, i) => {
  const r = first![i]!, own = new Set(t.request.sketch.constraints.map((c) => c.id));
  return [...named(r), ...(r.ok ? r.value.redundant : [])].filter((id) => !own.has(id)).map((id) => `${t.name}: ${id}`);
});
check("what is reported names constraints of the request only", strange.length === 0, strange);

// Constraints that upstream has in another form.
const two = (kinds: Record<string, SketchConstraintKind>, r = 5): Sketch => ({ points: [point("p", 0, 0, true), point("q", 20, 1)], curves: [circle("c1", "p", 5), circle("c2", "q", r)], constraints: held(kinds) });
const gap = (value: number): SketchConstraintKind => ({ kind: "radius_gap", a: "c1", b: "c2", value }), about: SketchConstraintKind = { kind: "concentric", a: "c1", b: "c2" };
const apart = (r: SketchResult<SketchAnswerTo<Solve>>, by: number) => r.ok && near(Math.abs(r.value.radii[0]! - r.value.radii[1]!), by);
check("a gap of radii holds between circles about one centre, also when both are equal", apart(solve(two({ k1: about, k2: gap(3) })), 3));
check("a gap of zero makes them equal", apart(solve(two({ k1: about, k2: gap(0) }, 2)), 0));
const free = solve(two({ k2: gap(3) }));
check("a gap of radii leaves the centres of two circles apart", apart(free, 3) && free.ok && near(free.value.points[1]![0], 20) && near(free.value.points[1]![1], 1) && free.value.dof === 3, free);
const crossed = solve(two({ k1: gap(3), k2: { kind: "radius", curve: "c1", value: 5 }, k3: { kind: "radius", curve: "c2", value: 6 } }));
check("a gap of radii that cannot hold is named itself, without what stands in for it", why(crossed) === "notBuilt" && named(crossed).length > 0 && named(crossed).every((id) => /^k[123]$/.test(id)), crossed);

// Failures.
const bar = (more: Record<string, SketchConstraintKind> = {}): Sketch => ({ points: [point("p", 0, 0, true), point("q", 30, 1)], curves: [line("l", "p", "q")], constraints: held(more) });
const contradiction = bar({ k1: { kind: "length", curve: "l", value: 30 }, k2: { kind: "length", curve: "l", value: 40 } });
const both = solve(contradiction);
check("two lengths of one line contradict each other, by name", why(both) === "notBuilt" && named(both).join() === "k1,k2", both);
check("a failure carries what was tried, with its stages, and the build", !both.ok && both.failure.operation === "solveSketch" && both.failure.debug.attempts.length > 0 && both.failure.debug.stages.length > 0 && both.failure.debug.build === kernel.build.id && both.failure.debug.memoryBytes > 0, both);
const away = solve(bar({ k1: { kind: "fix", point: "q", at: [30, 4] } }), { hold: ["q"] });
check("a point held away from where its Fix puts it is a conflict with that Fix", why(away) === "notBuilt" && named(away).join() === "k1", away);
const fixes = solve(bar({ k1: { kind: "fix", point: "q", at: [30, 4] }, k2: { kind: "fix", point: "q", at: [30, 5] } }));
check("two Fix of one point at two places contradict each other", why(fixes) === "notBuilt" && named(fixes).length > 0 && named(fixes).every((id) => id === "k1" || id === "k2"), fixes);
const gone = solve(bar({ k1: { kind: "horizontal", curve: "none" } }));
check("a curve that is not there is refused by its name", why(gone) === "missing" && !gone.ok && gone.failure.detail.includes("none"), gone);
const mixed: Sketch = { points: [point("p", 0, 0, true), point("q", 30, 1), point("m", 50, 0)], curves: [line("l", "p", "q"), circle("c", "m", 5), circle("d", "q", 3)], constraints: [] };
const unfit: SketchConstraintKind[] = [
  { kind: "midpoint", point: "p", curve: "c" },
  ...(["parallel", "perpendicular", "collinear", "equal", "concentric"] as const).map((kind) => ({ kind, a: "l", b: "c" })),
  { kind: "parallel", a: "l", b: "l" },
  { kind: "equal", a: "c", b: "c" },
  { kind: "radius", curve: "l", value: 5 },
  { kind: "arc_length", curve: "c", value: 5 },
  { kind: "radius_gap", a: "l", b: "c", value: 2 },
  { kind: "line_circle_distance", a: "l", b: "l", value: 2 },
  { kind: "circle_distance", a: "c", b: "l", value: 2 },
];
// Two lines from the end of the first, an arc from there, an ellipse, and a line that a Coincident joins to the others.
const corners: Sketch = {
  points: [point("p", 0, 0, true), point("q", 30, 1), point("m", 50, 0), point("a", 20, 11), point("b", 50, 20), point("t", 30.5, 1), point("u", 60, 2)],
  curves: [line("l", "p", "q"), line("n", "q", "b"), { id: "arc", type: "arc", center: "m", start: "q", end: "a" }, circle("c", "m", 5), circle("d", "q", 3), { id: "e", type: "ellipse", center: "m", major: "b", r: 4 }, line("far", "t", "u")],
  constraints: [],
};
const alone: SketchConstraintKind[] = [
  { kind: "tangent", a: "l", b: "n" },
  { kind: "tangent", a: "c", b: "c" },
  { kind: "smooth", a: "l", b: "c" },
  { kind: "smooth", a: "l", b: "arc" },
  { kind: "smooth", a: "l", b: "far" },
  { kind: "pattern_radius", a: "l", b: "c" },
  { kind: "pattern_radius", a: "c", b: "e" },
  { kind: "equal", a: "c", b: "e" },
];
const refusals = [...unfit.map((kind) => [kind, mixed] as const), ...alone.map((kind) => [kind, corners] as const)].map(([kind, sketch]) => [kind, why(solve({ ...sketch, constraints: held({ k1: kind }) }))]);
check("a constraint of a curve it does not go with is refused", refusals.every(([, r]) => r === "input"), refusals);
const tied = solve({ ...corners, constraints: held({ k1: { kind: "coincident", a: "q", b: "t" }, k2: { kind: "smooth", a: "l", b: "far" } }) });
check("a smooth join is taken where a Coincident joins the two ends", tied.ok, tied);
const unread = kernel.run({ op: "solveSketch", sketch: { points: [] } } as unknown as SketchRequest);
check("a request that cannot be read is refused as one", why(unread) === "request", unread);
const unbounded: Sketch = { ...bar(), points: [point("p", 0, 0, true), point("q", NaN, 1)] };
const infinite = solve(unbounded);
check("a number that is none is refused by its place", why(infinite) === "input" && !infinite.ok && infinite.failure.detail.includes("q.pos"), infinite);

// A group about the axis x: a line and a circle that keep their places in its frame.
const grouped = (more: Record<string, SketchConstraintKind>, group: Partial<SketchGroup> = {}, grows = false): Sketch => ({
  points: [point("o", 0, 0, true), point("x", 8, 6), point("a", 20, 0), point("b", 20, 10), point("m", 30, 5)],
  curves: [line("axis", "o", "x"), line("l", "a", "b"), circle("c", "m", 4)],
  constraints: held(more),
  groups: [{ axis: "axis", ...(grows ? {} : { length: 10 }), points: [["a", [2, 0]], ["b", [2, 1]], ["m", [3, 0.5]]], radii: [["c", 0.4]], ...group }],
});
const upright = solve(grouped({ k1: { kind: "vertical", curve: "axis" } }));
check("a group turns as one about its axis", upright.ok && upright.value.dof === 0 && [[0, 10], [0, 20], [-10, 20], [-5, 30]].every((p, i) => [1, -1].some((s) => p.every((v, j) => near(upright.value.points[i + 1]![j], v * s))) && near(upright.value.radii[2], 4)), upright);
const larger = solve(grouped({ k1: { kind: "horizontal", curve: "axis" }, k2: { kind: "length", curve: "l", value: 30 } }, {}, true));
check("a group without a length grows as one", larger.ok && larger.value.dof === 0 && near(Math.abs(larger.value.points[1]![0]), 30) && near(larger.value.radii[2], 12), larger);
const stiff = solve(grouped({ k2: { kind: "length", curve: "l", value: 30 } }));
check("a group with a length does not grow", why(stiff) === "notBuilt" && named(stiff).every((id) => id === "k2"), stiff);
const ungrouped = [{ points: [["none", [0, 0]]] }, { points: [["x", [1, 0]]] }, { radii: [["l", 1]] }, { axis: "c" }, { axis: "none" }].map((g) => why(solve(grouped({}, g as Partial<SketchGroup>))));
check("a group of what is not there or has no place in it is refused", ungrouped.every((r) => r === "missing" || r === "input"), ungrouped);

// A point at a share of a curve's length, and a curve with weights.
const shared = (at: number): Sketch => ({ points: [point("o", 0, 0, true), point("q", 30, 0, true), point("p", 4, 3)], curves: [line("l", "o", "q")], constraints: held({ k1: { kind: "point_along", point: "p", curve: "l", at } }) });
const third = solve(shared(1 / 3));
check("a point goes to its share of a line's length", third.ok && near(third.value.points[2]![0], 10) && near(third.value.points[2]![1], 0), third);
check("a share beyond the curve is refused", why(solve(shared(1.5))) === "input");
const quarter = (weights: number[]): Sketch => ({
  points: [point("s", 10, 0, true), point("t", 10, 10, true), point("e", 0, 10, true), point("p", 6, 7)],
  curves: [{ id: "k", type: "spline", points: ["s", "t", "e"], control: true, degree: 2, periodic: false, weights }],
  constraints: held({ k1: { kind: "point_along", point: "p", curve: "k", at: 0.5 } }),
});
const half = solve(quarter([1, Math.SQRT1_2, 1]));
check("a curve with weights is a quarter of a circle, and its middle is found by length", half.ok && half.value.points[3]!.every((v) => near(v, 10 * Math.SQRT1_2)), half);
check("weights that do not go with the points are refused", [[1, 1], [1, 0, 1]].every((w) => why(solve(quarter(w))) === "input"));

// A line grabbed at a spot beside it, whose start stays: the spot goes toward its place, and the line turns.
const pinned = bar({ k1: { kind: "length", curve: "l", value: Math.hypot(30, 1) } });
const turned = solve(pinned, { toward: { points: [["p", [0, 10]], ["q", [30, 11]]], radii: [], grabbed: { line: "l", spot: [0.9, 0.1] } } });
check("a line grabbed at a spot turns toward it", turned.ok && turned.value.points[1]![1] > 5 && near(Math.hypot(...turned.value.points[1]!), Math.hypot(30, 1)), turned);

// A corner with a fillet, whose upright line is turned down: upstream mirrors the corner and runs its arc the other way,
// which the answer has no word for.
const corner: Sketch = {
  points: [point("o", 0, 0, true), point("s", 10, 0), point("c", 10, 2), point("e", 12, 2), point("t", 12, 12)],
  curves: [line("l1", "o", "s"), { id: "a", type: "arc", center: "c", start: "s", end: "e" }, line("l2", "e", "t")],
  constraints: held({ k1: { kind: "horizontal", curve: "l1" }, k2: { kind: "tangent", a: "l1", b: "a" }, k3: { kind: "tangent", a: "a", b: "l2" }, k4: { kind: "radius", curve: "a", value: 2 } }),
};
/** How far (mm) the lines of `corner` go along the arc where they meet it: less than nothing for one that folds back. */
const onward = (r: SketchResult<SketchAnswerTo<Solve>>) => {
  if (!r.ok) return 0;
  const [o, s, c, e, t] = r.value.points as [number, number][];
  const along = (at: [number, number], from: [number, number], to: [number, number]) => ((at[0] - c![0]) * (to[1] - from[1]) - (at[1] - c![1]) * (to[0] - from[0])) / 2;
  return Math.min(along(s!, o!, s!), along(e!, e!, t!));
};
const drags = [[-0.2, -14.8], [12, -12], [5, -9], [20, 12], [14, 30]].map((to) => solve(corner, { toward: { points: [["t", to as [number, number]]], radii: [] } }));
check("a fillet stays between its lines wherever one of them is dragged", drags.every((r) => r.ok && onward(r) >= 0), drags.map((r) => [onward(r), r]));
const mirrored = [-20, -60, -89].map((degrees) => solve({ ...corner, constraints: [...corner.constraints, { id: "k5", kind: { kind: "line_angle", curve: "l2", value: (degrees * Math.PI) / 180 } }] }));
check("a corner that comes out mirrored is a failure that names its tangents", mirrored.every((r) => !r.ok && JSON.stringify(r.failure.kind) === JSON.stringify({ type: "notBuilt", alerts: [{ code: "turnedOver", parts: [], constraints: ["k2", "k3"] }] })), mirrored);
// The same with the upright line's end on a circle, whose radius is dragged until that end is below the fillet.
const onRim: Sketch = {
  points: [...corner.points, point("m", 12, 20, true)],
  curves: [...corner.curves, circle("rim", "m", 8)],
  constraints: [...corner.constraints, ...held({ k5: { kind: "vertical", curve: "l2" }, k6: { kind: "point_on_curve", point: "t", curve: "rim" } })],
};
const grown = [24, 30, 40].map((r) => solve(onRim, { toward: { points: [["m", [12, 20]]], radii: [["rim", r]] } }));
check("a radius dragged until a corner is mirrored is refused by the corner's tangents", grown.every((r) => !r.ok && JSON.stringify(r.failure.kind) === JSON.stringify({ type: "notBuilt", alerts: [{ code: "turnedOver", parts: [], constraints: ["k2", "k3"] }] })), grown);

// The 3D curves of a sketch, which are solved apart from it.
const spatial = (constraints: WireConstraint[], moves?: WireMove[]) => kernel.run({ op: "solveWires", wires: [{ id: "w1", fit: [[0, 0, 0], [10, 0, 0]] }, { id: "w2", fit: [[10, 0, 0], [11, 2, 20]] }, { id: "w3", fit: [[0, 9, 0], [5, 12, 0], [10, 9, 0]], arc: true }], constraints, ...(moves ? { moves } : {}) });
const join: WireConstraint = { id: "k1", kind: { type: "coincident", a: { wire: "w1", index: 1 }, b: { wire: "w2", index: 0 } } };
const upZ: WireConstraint = { id: "k2", kind: { type: "along_axis", line: "w2", axis: "z" } };
const onTop: WireConstraint = { id: "k3", kind: { type: "on_plane", point: { wire: "w2", index: 1 }, origin: [3, 3, 30], normal: [0, 0, 2] } };
const stood = spatial([join, upZ, onTop]);
const [a1, a2] = stood.ok ? stood.value.fits : [];
check("a 3D line stands along an axis, ends on a plane and stays joined", stood.ok && !stood.value.failing.length && !!a1 && !!a2 && near(a2[0]![0], a2[1]![0]) && near(a2[0]![1], a2[1]![1]) && near(a2[1]![2], 30) && a1[1]!.every((v, i) => near(v, a2[0]![i]!)), stood);
const against = spatial([upZ, { id: "k4", kind: { type: "along_axis", line: "w2", axis: "x" } }]);
check("a 3D line along two axes at once is a conflict, by name", against.ok && against.value.failing.length > 0 && against.value.failing.every((id) => id === "k2" || id === "k4"), against);
const carried = spatial([join], [{ point: { wire: "w2", index: 0 }, to: [12, 3, 4] }]);
check("a 3D point that moves takes what is joined to it along", carried.ok && carried.value.fits[0]![1]!.every((v, i) => near(v, [12, 3, 4][i]!)), carried);
const stuck = spatial([{ id: "k5", kind: { type: "on_plane", point: { wire: "w1", index: 0 }, origin: [0, 0, 0], normal: [0, 0, 1] } }], [{ point: { wire: "w1", index: 0 }, to: [0, 0, 8] }]);
check("a 3D point does not move off its plane", why(stuck) === "input", stuck);
const wrongWires = [spatial([{ id: "k6", kind: { type: "along_axis", line: "w3", axis: "x" } }]), spatial([{ id: "k7", kind: { type: "coincident", a: { wire: "none", index: 0 }, b: { wire: "w1", index: 0 } } }]), spatial([{ id: "k8", kind: { type: "on_plane", point: { wire: "w1", index: 0 }, origin: [0, 0, 0], normal: [0, 0, 0] } }])].map(why);
check("a 3D constraint of what it does not go with is refused", wrongWires.join() === "input,missing,input", wrongWires);

// NuoCAD's fixes to upstream's solver (kernel/sketch/patches).
const cubic = (id: string, ...points: string[]): SketchCurve => ({ id, type: "spline", points, control: true, degree: 3, periodic: false });
const joined = solve({
  points: [point("e", -14, -9), point("a", 0, 0), point("b", 10, 6), point("c", 22, 5), point("d", 30, -4)],
  curves: [line("l", "e", "a"), cubic("s", "a", "b", "c", "d")],
  constraints: held({ k1: { kind: "smooth", a: "l", b: "s" } }),
});
/** How far (mm) point `i` of an answer is beside the line from its first to its second point. */
const beside = (r: SketchResult<SketchAnswerTo<Solve>>, i: number) => {
  if (!r.ok) return Infinity;
  const [e, a] = r.value.points as [number, number][], p = r.value.points[i]!;
  return Math.abs((a![0] - e![0]) * (p[1] - a![1]) - (a![1] - e![1]) * (p[0] - a![0])) / Math.hypot(a![0] - e![0], a![1] - e![1]);
};
check("a cubic spline that continues a line smoothly has no bend there: its third point is on the line too (#43035)", beside(joined, 2) < 1e-7 && beside(joined, 3) < 1e-7, [beside(joined, 2), beside(joined, 3), joined]);
// The second spline is the first turned by half a turn about the joint, where neither has a direction.
const cusp = ([[-2, 1], [-1, 0], [0, 0], [0, 0], [0, 0], [1, 0], [2, -1]] as const).map(([x, y], i) => point(`p${i}`, x, y, true));
const opposite = solve({ points: cusp, curves: [cubic("s", "p0", "p1", "p2", "p3"), cubic("t", "p3", "p4", "p5", "p6")], constraints: held({ k1: { kind: "smooth", a: "s", b: "t" } }) });
check("two splines that bend opposite ways are not smooth where neither has a direction (#43035)", why(opposite) === "notBuilt" && named(opposite).join() === "k1", opposite);
/** The least of five times (ms) of a solve of the timing set: what else the computer does only adds to one. */
const quickest = (name: string) => {
  const { request } = set.find((t) => t.name === name)!;
  return Math.min(...Array.from({ length: 5 }, () => { const from = performance.now(); kernel.run(request); return performance.now() - from; }));
};
const [few, many] = [quickest("offset-held-16"), quickest("offset-held-56")];
check(`a length on an offset's copy takes ${few.toFixed(1)} ms with 34 unknowns and ${many.toFixed(1)} ms with 114, less than 10 times as long (#43036)`, many < 10 * few);

// A sketch whose points stand hundreds of mm from where they were solved: found from the state it was solved in.
const stairs = sampleSketches().find((t) => t.name === "stairs-50")!, sketch = requestSketch(stairs.model), solved = solve(sketch);
if (solved.ok) {
  const state = solvedState({ ...stairs.model, points: stairs.model.points.map((p, i) => ({ ...p, pos: solved.value.points[i]! })) });
  const scattered = { ...sketch, points: sketch.points.map((p, i) => (p.fixed ? p : { ...p, pos: [p.pos[0] + 500 * Math.sin(i), p.pos[1] - 700 * Math.cos(3 * i)] as [number, number] })) };
  const again = solve(scattered, { solved: state });
  check("a sketch is solved from its last solved state, wherever its points stand", again.ok && again.value.points.every(([x, y], i) => near(x, solved.value.points[i]![0]) && near(y, solved.value.points[i]![1])), again.ok ? undefined : again);
  check("the state of another sketch does no harm", solve(sketch, { solved: { points: { nobody: [1, 2] }, radii: { nobody: 3 }, values: { nobody: 4 } } }).ok);
} else check("the timing set's stairs solve", false, solved);

// What is determined and free, and how the two go together.
const fixedLine = bar({ k1: { kind: "horizontal", curve: "l" } }), known = kernel.run({ op: "sketchDetermined", sketch: fixedLine }), moves = kernel.run({ op: "sketchFreedoms", sketch: fixedLine });
check("a level line's end moves along x alone", known.ok && !known.value.points.includes("q") && moves.ok && JSON.stringify(moves.value) === JSON.stringify({ points: [{ point: "q", x: true, y: false }], radii: [] }), [known, moves]);

const nothing = kernel.run({ op: "sketchFreedoms", sketch: contradiction });
check("a sketch that does not solve has no answer for what is free in it", why(nothing) === "notBuilt", nothing);

// 4,001 lines in a chain, each with its length given: one group of more unknowns than upstream takes.
const long: Sketch = {
  points: Array.from({ length: 4002 }, (_, i) => point(`p${i}`, i, 0)),
  curves: Array.from({ length: 4001 }, (_, i) => line(`l${i}`, `p${i}`, `p${i + 1}`)),
  constraints: Array.from({ length: 4001 }, (_, i) => ({ id: `k${i}`, kind: { kind: "length", curve: `l${i}`, value: 1 } as const })),
};
const large = [solve(long), kernel.run({ op: "sketchDetermined", sketch: long }), kernel.run({ op: "sketchFreedoms", sketch: long })];
check("a sketch of more unknowns than the solver takes is refused as that, whatever is asked of it", large.every((r) => why(r) === "unsupported"), large);

/** The failure of `request`, saved as a file and asked again on a fresh kernel. */
async function reproduced(request: SketchRequest, r: SketchResult<unknown>): Promise<boolean> {
  if (r.ok) return false;
  const file: SketchReproduction = readReproduction(writeReproduction(kernel.reproduction(request, r.failure)));
  return told((await SketchKernel.load(module)).run(file.request)) === told({ ok: false, failure: file.failure }) && file.build.id === kernel.build.id;
}
check("a reproduction file fails the same way in a fresh instance", await reproduced({ op: "solveSketch", sketch: contradiction }, both));
check("... also for a number that is none", await reproduced({ op: "solveSketch", sketch: unbounded }, infinite));

// Crashes.
const plainly = told(solve(pinned));
for (const n of [1, 2]) {
  const crash = kernel.run({ op: "crashSketch" });
  check(`crash ${n} is a failure that says what it was, and that it was not tried again`, !crash.ok && crash.failure.kind.type === "crashed" && !crash.failure.kind.retried && crash.failure.debug.panic?.message === "a panic on request" && crash.failure.debug.attempts.at(-1)?.outcome === "running" && kernel.crashes === n, crash);
  check("the next solve has the same answer as before the crash", told(solve(pinned)) === plainly);
  if (n === 1) check("a crash is reproduced from its file", await reproduced({ op: "crashSketch" }, crash));
}

const from = performance.now();
for (let i = 0; i < 10; i++) await SketchKernel.load(module);
console.log(`starting the compiled file takes ${((performance.now() - from) / 10).toFixed(1)} ms; its memory is ${((kernel.memoryBytes ?? 0) / 2 ** 20).toFixed(1)} MB after these requests`);
process.exitCode = wrong ? 1 : 0;
