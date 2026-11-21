// The PlanegcsSolver's recovery from a WebAssembly abort (src/sketch/planegcs.ts guarded and restart): an out-of-memory
// abort replaces the module, also when it comes from the Levenberg–Marquardt fallback, and a replacement whose load
// fails is tried again by the next solve. The module loader is wrapped (vi.mock) so a test can make one load fail; the
// aborts are thrown by a spy on GcsWrapper.solve, so no test exhausts planegcs's real heap.

import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { GcsWrapper, init_planegcs_module, SolveStatus } from "@salusoft89/planegcs";
import { initPlanegcsSolver } from "../src/sketch/planegcs.js";
import { addConstraint, addLineAt, emptySketch, type SketchModel } from "../src/sketch/model.js";
import { applyPattern } from "../src/ops/sketchpattern.js";

vi.mock("@salusoft89/planegcs", async (importOriginal) => {
  const real = await importOriginal<typeof import("@salusoft89/planegcs")>();
  return { ...real, init_planegcs_module: vi.fn(real.init_planegcs_module) };
});

let solver: Awaited<ReturnType<typeof initPlanegcsSolver>>;
beforeAll(async () => {
  solver = await initPlanegcsSolver();
});
afterEach(() => vi.restoreAllMocks());

const abort = () => {
  throw new WebAssembly.RuntimeError("Aborted(OOM)");
};

/** A line patterned twice, with a dimension on a copy: the copy and its relation are in the solve. */
function patternInSolve(): SketchModel {
  const m = emptySketch();
  addLineAt(m, { pos: [0, 0] }, { pos: [10, 0] });
  applyPattern("sketch.pattern.rectangular", { entities: ["l1"], count: 2, spacing: 20 }, m);
  const copy = m.patterns![0]!.instances[0]!.curves[0]!;
  addConstraint(m, { kind: "length", curve: copy, value: 10 });
  return m;
}

/** Solves `m` once the solver has a module again (it throws "restarting" until then). */
async function solvedAfterRestart(m: SketchModel) {
  let report: ReturnType<typeof solver.solve> | undefined;
  await vi.waitFor(() => {
    report = solver.solve(m);
  }, { timeout: 10_000, interval: 20 });
  return report!;
}

describe("PlanegcsSolver restart", () => {
  // Value: protects=an abort inside the Levenberg–Marquardt fallback replaces the module like any other abort;
  // fails_when=the fallback's catch swallows the abort (the solve reports failed and later solves run on the aborted
  // module); why_new=/code-review (planegcs.ts LM catch); seam=GcsWrapper.solve spy; no_claim=a real out-of-memory abort.
  it("restarts the module when the Levenberg–Marquardt fallback aborts", async () => {
    const m = patternInSolve();
    vi.spyOn(GcsWrapper.prototype, "solve").mockImplementationOnce(() => SolveStatus.Failed).mockImplementationOnce(abort);
    expect(() => solver.solve(m)).toThrow(/ran out of memory and is restarting/);
    vi.restoreAllMocks();
    expect((await solvedAfterRestart(m)).status).toBe("ok");
  });

  // Value: protects=a module reload that fails once is tried again, so the solver recovers; fails_when=the restart keeps
  // its rejected promise (every later solve says "restarting" for the rest of the session) or leaves the shared module
  // promise rejected; why_new=/code-review (planegcs.ts restart); seam=init_planegcs_module mock; no_claim=a reload that
  // never succeeds (each solve then tries again and says so).
  it("loads the module again after a failed restart", async () => {
    const m = patternInSolve();
    vi.mocked(init_planegcs_module).mockRejectedValueOnce(new Error("the wasm fetch failed"));
    vi.spyOn(GcsWrapper.prototype, "solve").mockImplementationOnce(abort);
    expect(() => solver.solve(m)).toThrow(/ran out of memory and is restarting/);
    vi.mocked(GcsWrapper.prototype.solve).mockRestore();
    expect((await solvedAfterRestart(m)).status).toBe("ok");
    // A new solver loads the shared module rather than inherit the failed load.
    expect((await initPlanegcsSolver()).solve(patternInSolve()).status).toBe("ok");
  });
});
