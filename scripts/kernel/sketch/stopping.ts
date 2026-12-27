// Stopping a solve and surviving a crash (step KS0 of docs/plans/2026-12-27-occt-kernel-module.md, measurements 7 and 8):
//
//   node --import tsx scripts/kernel/sketch/stopping.ts [--build solidcore|plain]
//
// On long solves, upstream's solve after an edit (which the app would call) and its plain one: a work budget that runs out, a
// token that cancels after a number of polls, and a stop that comes from outside while the solve runs. Then a panic, and
// the next solve on a fresh instance. It exits with 1 when a stop does not end a solve, or the next one does not run.

import { misses } from "./constraint-error.js";
import { buildOf, moduleFile, RustSolver, SketchModule, toUpstream, type Answer } from "./rust-solver.js";
import { addConstraint, addPoint, emptySketch, pointById, type SketchModel } from "../../../src/sketch/model.js";
import { timingSet } from "./timing-set.js";

/** `n` by `n` points with the distance to every neighbour given, and two in three diagonals: one group that is solved by
 *  iteration as a whole. Every point is moved off by up to 1 mm. It takes longer than anything of the timing set. */
function truss(n: number): SketchModel {
  const m = emptySketch(), id = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => addPoint(m, [i * 10 + 3 * Math.sin(i * j), j * 10 + 2 * Math.cos(i + 2 * j)]).id));
  const tie = (a: string, b: string | undefined) => {
    if (b === undefined) return;
    const [p, q] = [pointById(m, a).pos, pointById(m, b).pos];
    addConstraint(m, { kind: "distance", a, b, value: Math.hypot(p[0] - q[0], p[1] - q[1]) });
  };
  id.forEach((column, i) => column.forEach((p, j) => (tie(p, id[i + 1]?.[j]), tie(p, column[j + 1]), (i + j) % 3 && tie(p, id[i + 1]?.[j + 1]))));
  let k = 0;
  const w = () => 2 * ((++k * 0.618033988749895) % 1) - 1;
  for (const p of m.points) if (!p.fixed) p.pos = [p.pos[0] + w(), p.pos[1] + w()];
  return m;
}

const args = process.argv.slice(2), build = buildOf(args);
const module = SketchModule.load(moduleFile(build)), rust = new RustSolver(module);
const set = [...timingSet(), { name: "truss-30", what: "", model: truss(30) }];
let wrong = 0;
const check = (what: string, ok: boolean) => {
  console.log(`${ok ? "ok   " : "WRONG"} ${what}`);
  if (!ok) wrong++;
};

const say = (a: Answer) => `${a.status}${a.exhausted ? ", budget spent" : ""}, ${a.iterations} iterations, ${a.spent} units of work`;
const median = (ms: number[]) => [...ms].sort((a, b) => a - b)[ms.length >> 1]!;
/** Upstream's solve after an edit, which is what the adapter calls for an edit, and its plain solve. */
const WAYS = { "after an edit": { old: {} }, plain: {} };
// The solve after an edit gives up on the lattice, whose one group is too large for it in WebAssembly.
for (const [name, ways] of [["truss-30", ["plain"]], ["offset-held-56", ["after an edit", "plain"]]] as [string, (keyof typeof WAYS)[]][]) for (const way of ways) {
  const t = set.find((x) => x.name === name)!, up = toUpstream(t.model), what = `${name}, ${way}`;
  const timed = (more: Record<string, unknown>) => {
    const from = performance.now(), answer = rust.ask(up, t.options, { ...WAYS[way], ...more });
    return { answer, ms: performance.now() - from };
  };
  for (let i = 0; i < 2; i++) timed({});
  const runs = Array.from({ length: 5 }, () => timed({})), whole = { answer: runs[0]!.answer, ms: median(runs.map((r) => r.ms)) };
  console.log(`\n${what}: ${whole.ms.toFixed(1)} ms, ${say(whole.answer)}`);
  // A solve that fails by itself would pass for a stopped one.
  check(`${what} solves when nothing stops it`, whole.answer.status === "solved");
  if (whole.answer.status !== "solved") continue;

  // Only the plain solve takes a budget from its caller.
  if (way === "plain") {
    for (const share of [0.1, 0.5]) {
      const work = Math.floor(whole.answer.spent * share), some = timed({ work });
      console.log(`  budget of ${work} units: ${some.ms.toFixed(1)} ms, ${say(some.answer)}`);
    }
    for (const numeric of [1, 1000, 1_000_000]) {
      const some = timed({ numeric });
      console.log(`  numeric budget of ${numeric}: ${some.ms.toFixed(1)} ms, ${say(some.answer)}`);
    }
  }

  // The number of polls of the whole solve: the least that lets it finish.
  let low = 0, high = 1;
  const stopsAt = (n: number) => timed({ after_polls: n }).answer.status !== "solved";
  while (stopsAt(high) && high < 2 ** 40) (low = high), (high *= 2);
  while (high - low > 1) {
    const mid = Math.floor((low + high) / 2);
    if (stopsAt(mid)) low = mid;
    else high = mid;
  }
  console.log(`  a token asked ${high} times in the whole solve`);
  for (const share of [0, 0.1, 0.5, 1 - 1e-9]) {
    const polls = Math.max(1, Math.floor(high * share)), some = Array.from({ length: 5 }, () => timed({ after_polls: polls }));
    console.log(`  cancelled at poll ${polls}: ${median(some.map((x) => x.ms)).toFixed(1)} ms, ${say(some[0]!.answer)}`);
    check(`${what} stopped at poll ${polls}`, some.every((x) => x.answer.status === "failed"));
  }

  // From outside: the module asks its caller, whose answer here is a clock's.
  for (const share of [0.05, 0.5]) {
    const lag: number[] = [], gaps: number[] = [];
    let stopped = 0;
    for (let i = 0; i < 9; i++) {
      const from = performance.now(), at = from + whole.ms * share;
      let last = from, gap = 0, said = false;
      module.stop = () => {
        const now = performance.now();
        (gap = Math.max(gap, now - last)), (last = now);
        return (said ||= now >= at);
      };
      const { answer } = timed({ ask: true });
      if (said && answer.status === "failed") stopped++;
      lag.push(performance.now() - at), gaps.push(gap);
    }
    module.stop = () => false;
    console.log(`  asked to stop at ${(whole.ms * share).toFixed(1)} ms: ${stopped} of 9 stopped, ran on ${median(lag).toFixed(2)} ms (median), ${Math.max(...lag).toFixed(2)} ms at most; longest time between two questions ${Math.max(...gaps).toFixed(2)} ms`);
    // The lattice iterates in the first tenth of its solve only; then it is read for what is determined and redundant.
    if (share === 0.05) check(`${what} is stopped from outside`, stopped > 0);
  }
  const after = timed({});
  check(`${what} solves again after the stops`, after.answer.status === whole.answer.status && JSON.stringify(after.answer.points) === JSON.stringify(whole.answer.points));
}

// A `stop` that throws leaves a running solve behind; the next request gets a new instance.
module.stop = () => {
  throw new Error("no answer");
};
const held = toUpstream(set.find((t) => t.name === "offset-held-56")!.model);
let threw = "";
try {
  rust.ask(held, {}, { ask: true });
} catch (e) {
  threw = String(e);
}
module.stop = () => false;
check("a question that throws ends its solve, and the next one runs", threw.includes("no answer") && rust.ask(held).status === "solved");

// A crash ends the instance; the next request gets a new one.
console.log();
const small = set.find((t) => t.name === "stairs-50")!;
const solved = () => {
  const m = structuredClone(small.model), r = rust.solve(m);
  return r.status === "ok" && (misses(m)[0]?.error ?? 0) < 1e-6 ? JSON.stringify(m) : null;
};
const before = solved();
let said = "";
try {
  module.request({ op: "panic" });
} catch (e) {
  said = String(e);
}
console.log(`the panic says: ${said}`);
const t = performance.now(), again = solved();
check("a panic throws an error that carries its message", said.includes("a panic on request"));
check(`a fresh instance gives the next solve the same answer (${(performance.now() - t).toFixed(1)} ms with the solve)`, before !== null && again === before && module.crashes === 1);
const u = performance.now();
for (let i = 0; i < 20; i++) SketchModule.load(moduleFile(build));
console.log(`compiling and starting the module takes ${((performance.now() - u) / 20).toFixed(1)} ms; memory at rest ${(module.bytes / 2 ** 20).toFixed(1)} MB`);
process.exitCode = wrong ? 1 : 0;
