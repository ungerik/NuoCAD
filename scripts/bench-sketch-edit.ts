#!/usr/bin/env bun
// The time of a sketch edit headless (docs/plans/2026-11-21-agent-interface.md, stage 1, criterion 34): 36 rectangles of
// 20 mm on a 6 by 6 grid, one dimension on the first, then 20 amends of that dimension to 20 different values (so no
// amend is answered from the replay's memo). Prints the median time of an amend in ms. Run it on a branch and, copied
// into a throwaway checkout, on its base commit, on one machine, to compare the two.
// Usage: bun scripts/bench-sketch-edit.ts

import { initKernel } from "../src/kernel/load-module.js";
import { replicadIfChosen } from "../src/runtime/chosen.js";
import { PilotCadOps, type Meta } from "../src/ops/cadops.js";
import { initSketchSolver } from "../src/sketch/load-solver.js";

const ops = new PilotCadOps((await replicadIfChosen()) ?? (await initKernel()), await initSketchSolver());
let n = 0;
const meta = (intent: string): Meta => ({ intent, expected_revision: ops.getState().revision, operationId: `bench-${++n}` });
const must = <T>(r: { ok: true; value: T } | { ok: false; error: { what: string } }): T => {
  if (!r.ok) throw new Error(r.error.what);
  return r.value;
};

must(ops.sketch.create({ plane: "XY" }, meta("a grid of plates")));
for (let i = 0; i < 36; i++) {
  const x = 10 + (i % 6) * 30, y = 10 + Math.floor(i / 6) * 30;
  must(ops.sketch.rectangleTwoPoint({ p0: [x, y], p1: [x + 20, y + 20] }, meta(`plate ${i}`)));
}
const dim = must(ops.sketch.dimension({ entities: ["l1"], value: 20 }, meta("the first plate's width")));
const times: number[] = [];
for (let i = 1; i <= 20; i++) {
  // meta reads the revision through getState, which copies every step: built before the clock starts.
  const m = meta(`width ${20 + i * 0.25}`);
  const t0 = performance.now();
  must(ops.amend(dim.feature, { value: 20 + i * 0.25 }, m));
  times.push(performance.now() - t0);
}
times.sort((a, b) => a - b);
const median = (times[9]! + times[10]!) / 2;
process.stdout.write(`median amend: ${median.toFixed(1)} ms (20 amends, 36 rectangles; min ${times[0]!.toFixed(1)}, max ${times[19]!.toFixed(1)})\n`);
