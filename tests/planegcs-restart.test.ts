// The PlanegcsSolver's recovery from a WebAssembly abort (src/sketch/planegcs.ts guarded and restart): an out-of-memory
// abort replaces the module, also when it comes from the Levenberg–Marquardt fallback, and a replacement whose load
// fails is tried again by the next solve. The module loader is wrapped (vi.mock) so a test can make one load fail; the
// aborts are thrown by a spy on GcsWrapper.solve, so no test exhausts planegcs's real heap.

import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { GcsWrapper, init_planegcs_module, SolveStatus } from "@salusoft89/planegcs";
import { initPlanegcsSolver } from "../src/sketch/planegcs.js";
import { addConstraint, addLineAt, emptySketch, lineEnds, type SketchModel } from "../src/sketch/model.js";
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

/** A 10 mm line from the origin dimensioned to 15 mm, and a chain of `more` lines from its end: no pattern, no symmetry,
 *  so a solve that DogLeg gives up on goes to the two-algorithm fallback (planegcs.ts fallBack) while it has few enough
 *  points. One connected group, so the first solve is the sketch's (PlanegcsSolver.standing solves separate ones first). */
function stretchedLine(more = 0): SketchModel {
  const m = emptySketch();
  const first = addLineAt(m, { pos: [0, 0], ref: "origin" }, { pos: [10, 0] });
  addConstraint(m, { kind: "length", curve: "l1", value: 15 });
  let { end } = first;
  for (let i = 0; i < more; i++) ({ end } = addLineAt(m, { pos: [0, 0], ref: end }, { pos: [i, 50] }));
  return m;
}
const lengthOf = (m: SketchModel) => {
  const [a, b] = lineEnds(m, m.curves[0]!);
  return Math.hypot(b[0] - a[0], b[1] - a[1]);
};

describe("the two-algorithm fallback of a sketch without patterns", () => {
  // Value: protects=an abort inside fallBack's Levenberg-Marquardt or BFGS try replaces the module like any other abort;
  // fails_when=fallBack's catch treats the abort as that algorithm failing (the solve goes on, later solves run on the
  // aborted module); why_new=the restart test above covers only the pattern sketch's LM path; seam=GcsWrapper.solve spy;
  // no_claim=a real out-of-memory abort.
  it("restarts the module when the fallback aborts", async () => {
    const m = stretchedLine();
    vi.spyOn(GcsWrapper.prototype, "solve").mockImplementationOnce(() => SolveStatus.Failed).mockImplementationOnce(abort);
    expect(() => solver.solve(m)).toThrow(/ran out of memory and is restarting/);
    vi.restoreAllMocks();
    expect((await solvedAfterRestart(m)).status).toBe("ok");
    expect(lengthOf(m)).toBeCloseTo(15, 9);
  });

  // Value: protects=SketchSolver.solve never throws for a solvable-or-not sketch: an algorithm's own error in the
  // fallback counts as that algorithm failing, the next one is still tried, and with every try failing the solve reports
  // failed and leaves the model as it was; fails_when=fallBack rethrows the error, or stops at the first one;
  // why_new=no test makes a fallback algorithm throw; seam=GcsWrapper.solve spy; no_claim=which planegcs errors occur.
  it("treats an algorithm's error as that algorithm failing", () => {
    const diverged = () => {
      throw new Error("diverged");
    };
    const m = stretchedLine();
    vi.spyOn(GcsWrapper.prototype, "solve").mockImplementationOnce(() => SolveStatus.Failed).mockImplementationOnce(diverged);
    expect(solver.solve(m).status, "BFGS after LM's error, confirmed by DogLeg").toBe("ok");
    expect(lengthOf(m)).toBeCloseTo(15, 9);
    vi.restoreAllMocks();

    const n = stretchedLine();
    vi.spyOn(GcsWrapper.prototype, "solve").mockImplementationOnce(() => SolveStatus.Failed).mockImplementationOnce(diverged).mockImplementationOnce(diverged);
    const r = solver.solve(n);
    expect([r.status, r.conflicting]).toEqual(["failed", []]);
    expect(lengthOf(n)).toBeCloseTo(10, 12);
  });

  // Value: protects=the fallback stays off past LM_FALLBACK_POINTS points (LM's dense matrices exhaust planegcs's fixed
  // heap first), so a big sketch DogLeg gives up on is refused, not retried; fails_when=the cap is dropped or no longer
  // counts the solve's points; why_new=no test reaches the cap; seam=GcsWrapper.solve spy (DogLeg made to give up);
  // no_claim=the exact cap (10 and 200 points sit well either side of 150) or a real out-of-memory abort.
  it("does not try the fallback on a sketch with many points", () => {
    for (const [more, want] of [[10, "ok"], [200, "failed"]] as const) {
      const m = stretchedLine(more);
      vi.spyOn(GcsWrapper.prototype, "solve").mockImplementationOnce(() => SolveStatus.Failed);
      expect(solver.solve(m).status, `${more} more points`).toBe(want);
      vi.restoreAllMocks();
    }
  });
});

describe("PlanegcsSolver.determined restart", () => {
  // Value: protects=an abort while determined() probes the sketch (or re-measures it a step away) replaces the module and
  // says so, and the next determination works; fails_when=determined() runs outside guarded (the raw RuntimeError escapes
  // and the module is never replaced); why_new=the restart tests above go through solve only; seam=GcsWrapper.solve spy;
  // no_claim=a real out-of-memory abort, or which probe aborts.
  it("restarts the module when a determination aborts", async () => {
    const m = stretchedLine();
    expect(solver.solve(m).status).toBe("ok");
    vi.spyOn(GcsWrapper.prototype, "solve").mockImplementationOnce(abort);
    expect(() => solver.determined(m)).toThrow(/ran out of memory and is restarting/);
    vi.restoreAllMocks();
    let d: ReturnType<typeof solver.determined> | undefined;
    await vi.waitFor(() => {
      d = solver.determined(m);
    }, { timeout: 10_000, interval: 20 });
    expect(d!.points.has("origin")).toBe(true);
    expect(d!.points.has((m.curves[0] as { end: string }).end), "the line's end still turns about the origin").toBe(false);
  });
});
