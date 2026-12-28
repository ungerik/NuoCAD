// What src/sketch/planegcs.ts is replaced with while the sketch solver gate runs the project's own tests
// (scripts/kernel/sketch/vitest.config.ts): the same exports, with another solver behind initPlanegcsSolver.
//
//   KS0_MODE=rust     upstream's Rust solver answers
//   KS0_MODE=beside   PlaneGCS answers, the Rust solver gets a copy of every input, and what differs is written to
//                     KS0_OUT/solves.<process>.jsonl (compare.ts); what is determined and free, for sketches of up to
//                     KS0_DETERMINE points (100)

import path from "node:path";
import { initPlanegcsSolver as init } from "../../../src/sketch/planegcs.js";
import type { SketchSolver } from "../../../src/sketch/solver.js";
import { Beside } from "./compare.js";
import { moduleFile, RustSolver, SketchModule } from "./rust-solver.js";
import { WHERE } from "./where.js";

export * from "../../../src/sketch/planegcs.js";

const where = () => ((globalThis as Record<symbol, unknown>)[WHERE] as string | undefined) ?? "outside a test";

export async function initPlanegcsSolver(options?: Parameters<typeof init>[0]): Promise<SketchSolver> {
  const rust = new RustSolver(SketchModule.load(moduleFile()));
  if (process.env["KS0_MODE"] === "rust") return rust;
  const out = process.env["KS0_OUT"];
  if (process.env["KS0_MODE"] !== "beside" || !out) throw new Error("KS0_MODE is rust, or beside with KS0_OUT");
  return new Beside(await init(options), rust, path.join(out, `solves.${process.pid}.jsonl`), where, Number(process.env["KS0_DETERMINE"] ?? 100));
}
