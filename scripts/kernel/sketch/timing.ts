// The times of step KS0 of docs/plans/2026-12-27-occt-kernel-module.md, by the rules fixed in docs/kernel-gate-ks0.md:
//
//   node --import tsx scripts/kernel/sketch/timing.ts [--build solidcore|plain] [--only <name>] [--no-sessions] [--no-set]
//
// The timing set, the ten recorded solves with it, and then every solve of the recordings together, both solvers in turn.
// Run it with nothing else running: a time taken on a busy computer says little.

import os from "node:os";
import type { SketchModel } from "../../../src/sketch/model.js";
import { initPlanegcsSolver } from "../../../src/sketch/planegcs.js";
import { LogPlayer } from "../../../src/ops/player.js";
import { initReplicadKernel } from "../../../src/kernel/replicad.js";
import type { SketchSolver, SolveOptions } from "../../../src/sketch/solver.js";
import { SESSIONS_FACTOR, SINGLE_SOLVE_FACTOR, SINGLE_SOLVE_FREE_MS, TIMING_LIMIT_MS, TIMING_RUNS, TIMING_WARM_UP } from "./bar.js";
import { load, recordings } from "./recordings.js";
import { buildOf, moduleFile, RustSolver, SketchModule } from "./rust-solver.js";
import { RECORDED, timingSet, unknownsOf, type Timed } from "./timing-set.js";

const args = process.argv.slice(2);
const arg = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const build = buildOf(args), only = arg("--only");
const median = (ms: number[]) => [...ms].sort((a, b) => a - b)[ms.length >> 1]!;

/** One solve of a copy of `model`, in ms; a solve that throws counts as long as it took. */
function once(solver: SketchSolver, model: SketchModel, options?: SolveOptions): { ms: number; said: string } {
  const m = structuredClone(model);
  const t = performance.now();
  let said: string;
  try {
    said = solver.solve(m, options).status;
  } catch (e) {
    said = `throws ${String(e).slice(0, 60)}`;
  }
  return { ms: performance.now() - t, said };
}

function time(solver: SketchSolver, t: Timed): { ms: number; said: string } {
  let said = "";
  for (let i = 0, all = 0; i < TIMING_WARM_UP && all < TIMING_LIMIT_MS; i++) all += once(solver, t.model, t.options).ms;
  const ms: number[] = [];
  for (let all = 0; ms.length < TIMING_RUNS && (ms.length < 3 || all < TIMING_LIMIT_MS); ) {
    const o = once(solver, t.model, t.options);
    ms.push(o.ms), (all += o.ms), (said = o.said);
  }
  return { ms: median(ms), said };
}

const load1 = () => os.loadavg()[0]!.toFixed(1);
const planegcs = await initPlanegcsSolver(), rust = new RustSolver(SketchModule.load(moduleFile(build)));
console.log(`${build} build, ${os.cpus()[0]!.model}, ${os.cpus().length} cores, node ${process.version}, load ${load1()}`);

// Every solve of the recordings, in the order of a replay, by recording.
const solves: { file: string; model: SketchModel; options?: SolveOptions }[] = [];
const recordedToo = !only || ["sessions/", "demos/"].some((d) => d.startsWith(only) || only.startsWith(d));
if (!args.includes("--no-sessions") || (!args.includes("--no-set") && recordedToo)) {
  const kernel = await initReplicadKernel();
  let file = "";
  const taking: SketchSolver = { solve: (m, o) => (solves.push({ file, model: structuredClone(m), ...(o ? { options: structuredClone(o) } : {}) }), planegcs.solve(m, o)), determined: (m) => planegcs.determined(m), freedoms: (m, d) => planegcs.freedoms(m, d) };
  for (file of recordings) {
    const { entries, assets } = load(file);
    const player = new LogPlayer(kernel, taking, assets);
    for (let i = 1; i <= entries.length; i++) player.at(entries, i);
  }
}

if (!args.includes("--no-set")) {
  const largest = new Map<string, { n: number; at: number; unknowns: number }>();
  const counted = new Map<string, number>();
  solves.forEach((s, at) => {
    const n = (counted.get(s.file) ?? 0) + 1, unknowns = unknownsOf(s.model);
    counted.set(s.file, n);
    if (unknowns > (largest.get(s.file)?.unknowns ?? 0)) largest.set(s.file, { n, at, unknowns });
  });
  const recorded = [...largest].sort((a, b) => b[1].unknowns - a[1].unknowns || a[0].localeCompare(b[0])).slice(0, RECORDED).map(([file, l]): Timed => {
    const { model, options } = solves[l.at]!;
    return { name: `${file.replace(/^tests\/|\.nuocad$/g, "")} ${l.n}`, what: "", model, ...(options ? { options } : {}) };
  });
  console.log("| Sketch | Unknowns | PlaneGCS, ms | Rust, ms | Rust / PlaneGCS | |\n|---|---|---|---|---|---|");
  for (const t of [...timingSet(), ...recorded]) {
    if (only && !t.name.startsWith(only)) continue;
    const rs = time(rust, t), pg = t.beyond ? null : time(planegcs, t);
    const over = pg && rs.ms > SINGLE_SOLVE_FREE_MS && rs.ms > SINGLE_SOLVE_FACTOR * pg.ms;
    console.log(`| \`${t.name}\` | ${unknownsOf(t.model)} | ${pg ? pg.ms.toFixed(2) : "-"} | ${rs.ms.toFixed(2)} | ${pg ? (rs.ms / pg.ms).toFixed(2) : "-"} | ${[...(over ? ["past the bar"] : []), ...(pg && pg.said !== rs.said ? [`PlaneGCS ${pg.said}, Rust ${rs.said}`] : [])].join("; ")} |`);
  }
}

if (!args.includes("--no-sessions")) {
  // Each pass starts with new solvers, for PlanegcsSolver keeps what it found for a group of a sketch.
  const totals = { planegcs: [] as number[], rust: [] as number[] };
  for (let pass = 0; pass < 6; pass++) {
    const pg = await initPlanegcsSolver(), rs = new RustSolver(SketchModule.load(moduleFile(build)));
    const sum = (s: SketchSolver) => solves.reduce((ms, x) => ms + once(s, x.model, x.options).ms, 0);
    const [a, b] = pass % 2 ? [sum(pg), sum(rs)] : [sum(rs), sum(pg)].reverse() as [number, number];
    if (pass) totals.planegcs.push(a), totals.rust.push(b);
  }
  const a = median(totals.planegcs), b = median(totals.rust);
  console.log(`\nrecorded sessions: ${solves.length} solves; PlaneGCS ${a.toFixed(0)} ms, Rust ${b.toFixed(0)} ms, ${(b / a).toFixed(2)} times (the bar: ${SESSIONS_FACTOR}); medians of ${totals.rust.length} passes, PlaneGCS ${totals.planegcs.map((x) => x.toFixed(0)).join(" ")}, Rust ${totals.rust.map((x) => x.toFixed(0)).join(" ")}`);
}
console.log(`load at the end ${load1()}`);
