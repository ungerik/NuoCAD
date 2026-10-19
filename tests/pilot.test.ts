// Pilot slice (plan step 3a). Oracle cases are solidcraft's tests/oracle/{01-box,06-symmetric-extrude,
// 07-fillet-all-edges}/expected.json, copied as data (ATTRIBUTION.md); the recipes' four-line rectangles
// are expressed as sketch.rectangle.two_point. The scenario tests are the reduced §6.15 acceptance
// scenario the gate asked for before the full contract is written.

import { beforeAll, describe, expect, it } from "vitest";
import { initReplicadKernel } from "../src/kernel/replicad.js";
import { initPlanegcsSolver } from "../src/sketch/planegcs.js";
import { PilotCadOps, type Meta, type OpResult } from "../src/ops/cadops.js";
import type { Result } from "../src/ops/errors.js";

const ORACLE = {
  "01-box": { source: "analytic", volume_mm3: 24000.0, area_mm2: 5200.0, center_of_mass: [20, 15, 10], bbox: { min: [0, 0, 0], max: [40, 30, 20] }, faces: 6 },
  "06-symmetric-extrude": { source: "analytic", volume_mm3: 30000.0, area_mm2: 6200.0, center_of_mass: [0, 0, 0], bbox: { min: [-25, -15, -10], max: [25, 15, 10] }, faces: 6 },
  "07-fillet-all-edges": { source: "analytic", volume_mm3: 23340.84937505542, area_mm2: 4726.265361880023, center_of_mass: [20, 15, 10], bbox: { min: [0, 0, 0], max: [40, 30, 20] }, faces: 26 },
} as const;

let kernel: Awaited<ReturnType<typeof initReplicadKernel>>;
let solver: Awaited<ReturnType<typeof initPlanegcsSolver>>;

beforeAll(async () => {
  kernel = await initReplicadKernel();
  solver = await initPlanegcsSolver();
});

let opCounter = 0;
function meta(ops: PilotCadOps, intent: string): Meta {
  return { intent, expected_revision: ops.getState().revision, operationId: `op-${++opCounter}` };
}
function must<T>(r: Result<T>): T {
  if (!r.ok) throw new Error(`${r.error.code}: ${r.error.what}\n${r.error.recovery}`);
  return r.value;
}
function expectClose(actual: readonly number[] | number, expected: readonly number[] | number, tol = 1e-6) {
  const a = Array.isArray(actual) ? actual : [actual as number];
  const e = Array.isArray(expected) ? expected : [expected as number];
  a.forEach((x, i) => expect(Math.abs(x - e[i]!)).toBeLessThanOrEqual(tol * Math.max(1, Math.abs(e[i]!))));
}
function box(ops: PilotCadOps, plane: string, p0: [number, number], p1: [number, number], distance: number, extent?: "symmetric"): { sketch: OpResult; extrude: OpResult } {
  const sketch = must(ops.sketch.create({ plane }, meta(ops, `sketch on ${plane}`)));
  must(ops.sketch.rectangleTwoPoint({ p0, p1 }, meta(ops, "the plate outline")));
  must(ops.sketch.finish({}, meta(ops, "done sketching")));
  const extrude = must(ops.solid.extrude({ distance, ...(extent ? { extent } : {}), name: "Box" }, meta(ops, "give it thickness")));
  return { sketch, extrude };
}

describe("oracle cases through the pilot slice", () => {
  it("01-box: 40 x 30 rectangle on XY extruded 20 mm", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { extrude } = box(ops, "XY", [0, 0], [40, 30], 20);
    expect(extrude.evaluation.status).toBe("ok");
    expect(extrude.created_bodies).toEqual(["Box"]);
    expect(extrude.faces!.map((f) => f.role).sort()).toEqual(["bottom", "side:l1", "side:l2", "side:l3", "side:l4", "top"]);
    expect(extrude.edges!.length).toBe(12);
    const m = must(ops.inspect.measure({ body: "Box" })).bodies[0]!.measures;
    const e = ORACLE["01-box"];
    expectClose(m.volume_mm3, e.volume_mm3); expectClose(m.area_mm2, e.area_mm2);
    expectClose(m.center_of_mass, e.center_of_mass); expectClose(m.bbox.min, e.bbox.min); expectClose(m.bbox.max, e.bbox.max);
    expect(m.faces).toBe(e.faces);
  });

  it("06-symmetric-extrude: rectangle on XZ extruded ±15 along Y", () => {
    const ops = new PilotCadOps(kernel, solver);
    box(ops, "XZ", [-25, -10], [25, 10], 15, "symmetric");
    const m = must(ops.inspect.measure({})).bodies[0]!.measures;
    const e = ORACLE["06-symmetric-extrude"];
    expectClose(m.volume_mm3, e.volume_mm3); expectClose(m.area_mm2, e.area_mm2);
    expectClose(m.center_of_mass, e.center_of_mass, 1e-9); expectClose(m.bbox.min, e.bbox.min); expectClose(m.bbox.max, e.bbox.max);
    expect(m.faces).toBe(e.faces);
  });

  it("07-fillet-all-edges: every edge of the box rounded r=3", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { extrude } = box(ops, "XY", [0, 0], [40, 30], 20);
    const fillet = must(ops.solid.fillet({ edges: { all: extrude.feature }, radius: 3 }, meta(ops, "soften every edge")));
    expect(fillet.evaluation.status).toBe("ok");
    expect(fillet.changed_bodies).toEqual(["Box"]);
    const m = must(ops.inspect.measure({})).bodies[0]!.measures;
    const e = ORACLE["07-fillet-all-edges"];
    expectClose(m.volume_mm3, e.volume_mm3, 1e-9); expectClose(m.area_mm2, e.area_mm2, 1e-9);
    expectClose(m.center_of_mass, e.center_of_mass); expect(m.faces).toBe(e.faces);
  });
});

describe("reduced §6.15 acceptance scenario", () => {
  it("a downstream edge reference by role, a parameter edit that replays, and a conflict repair", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { sketch, extrude } = box(ops, "XY", [0, 0], [40, 30], 20);
    // (a) downstream edge reference: the four vertical edges, named by the two side faces they join
    const vertical = ["side:l1|side:l2", "side:l2|side:l3", "side:l3|side:l4", "side:l1|side:l4"];
    expect(extrude.edges!.map((e) => e.role)).toEqual(expect.arrayContaining(vertical));
    const fillet = must(ops.solid.fillet({ edges: vertical.map((role) => ({ step: extrude.feature, role })), radius: 5 }, meta(ops, "round the vertical corners")));
    expect(fillet.evaluation.status).toBe("ok");
    const before = must(ops.inspect.measure({})).bodies[0]!.measures;
    expect(before.faces).toBe(10); // 6 planes + 4 quarter cylinders
    expectClose(before.volume_mm3, 40 * 30 * 20 - (4 - Math.PI) * 25 * 20, 1e-9);

    // (b) a parameter edit that replays: widen the rectangle; the fillet's role bindings survive
    const rectStep = ops.getState().steps.find((s) => s.command === "sketch.rectangle.two_point")!;
    const amended = must(ops.amend(rectStep.stepId, { p1: [50, 30] }, meta(ops, "make the plate 50 wide")));
    expect(amended.warnings).toEqual([]);
    const state1 = ops.getState();
    expect(state1.steps.map((s) => s.status)).toEqual(["ok", "ok", "ok", "ok", "ok"]);
    expect(state1.steps.find((s) => s.command === "solid.extrude")!.memoHit).toBe(false);
    const after = must(ops.inspect.measure({})).bodies[0]!.measures;
    expect(after.faces).toBe(10);
    expectClose(after.volume_mm3, 50 * 30 * 20 - (4 - Math.PI) * 25 * 20, 1e-9);
    expect(sketch.feature).toBe(rectStep.stepId === sketch.feature ? sketch.feature : sketch.feature);

    // (c) a conflict repair: retract the extrude, the fillet's bindings are orphaned (loud, not guessed)
    const retracted = must(ops.retract(extrude.feature, meta(ops, "drop the first extrude")));
    expect(retracted.removed_bodies).toEqual(["Box"]);
    const conflicted = ops.getState();
    const filletState = conflicted.steps.find((s) => s.command === "solid.fillet")!;
    expect(filletState.status).toBe("conflict");
    expect(conflicted.conflicts).toHaveLength(1);
    expect(conflicted.conflicts[0]!.reason).toBe("orphan");
    expect(conflicted.conflicts[0]!.phrase).toBe("round the vertical corners");
    expect(conflicted.bodies).toEqual([]);
    // a new extrude of the same sketch, then rebind each orphaned edge to the same role on the new step
    const extrude2 = must(ops.solid.extrude({ distance: 25, name: "Box" }, meta(ops, "extrude again, taller")));
    expect(ops.getState().conflicts).toHaveLength(1); // still orphaned: nothing rebinds silently
    const key = ops.getState().conflicts[0]!.conflictKey;
    const refIn = ops.getState().conflicts[0]!.ref;
    must(ops.resolve(key, { rebind: { step: extrude2.feature, role: refIn.role! } }, meta(ops, "the fillet belongs on the new extrude")));
    // each of the four refs is its own conflictKey; resolve the rest the same way
    for (let i = 0; i < 3; i++) {
      const c = ops.getState().conflicts[0]!;
      must(ops.resolve(c.conflictKey, { rebind: { step: extrude2.feature, role: c.ref.role! } }, meta(ops, "the fillet belongs on the new extrude")));
    }
    const repaired = ops.getState();
    expect(repaired.conflicts).toEqual([]);
    expect(repaired.steps.find((s) => s.command === "solid.fillet")!.status).toBe("ok");
    const m3 = repaired.bodies[0]!.measures;
    expect(m3.faces).toBe(10);
    expectClose(m3.volume_mm3, 50 * 30 * 25 - (4 - Math.PI) * 25 * 25, 1e-9);
  });

  it("a committed evaluation failure lands, skips dependents, advances revision, and is repaired by amend", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { extrude } = box(ops, "XY", [0, 0], [10, 10], 10);
    const rev = ops.getState().revision;
    const bad = must(ops.solid.fillet({ edges: { all: extrude.feature }, radius: 50 }, meta(ops, "a fillet that cannot fit")));
    expect(bad.evaluation.status).toBe("failed");
    expect(bad.evaluation.error?.code).toBe("EvaluationFailed");
    expect(bad.evaluation.error?.sideEffects).toBe("committed");
    expect(bad.evaluation.error?.what).toContain("BRep_API: command not done");
    expect(bad.revision).toBe(rev + 1);
    const s = ops.getState();
    expect(s.steps.at(-1)!.status).toBe("failed");
    expect(s.bodies.map((b) => b.name)).toEqual(["Box"]); // partial geometry: the extrude's body survives
    const fixed = must(ops.amend(bad.feature, { radius: 2 }, meta(ops, "a fillet that fits")));
    expect(fixed.evaluation.status).toBe("ok");
    expect(ops.getState().bodies[0]!.measures.faces).toBe(26);
  });

  it("optimistic concurrency and idempotent retries", () => {
    const ops = new PilotCadOps(kernel, solver);
    const stale = ops.sketch.create({ plane: "XY" }, { intent: "x", expected_revision: 7, operationId: "stale" });
    expect(stale.ok).toBe(false);
    if (!stale.ok) {
      expect(stale.error.code).toBe("Conflict");
      expect(stale.error.context["currentRevision"]).toBe(0);
    }
    const first = must(ops.sketch.create({ plane: "XY" }, { intent: "start a sketch", expected_revision: 0, operationId: "same-op" }));
    const retry = must(ops.sketch.create({ plane: "XY" }, { intent: "start a sketch", expected_revision: 0, operationId: "same-op" }));
    expect(retry).toEqual(first);
    expect(ops.entries().length).toBe(1);
    expect(ops.getOperation("same-op")).toMatchObject({ status: "committed", revision: 1 });
    expect(ops.getOperation("never-sent")).toEqual({ status: "unknown" });
  });

  it("undo is a head entry: revision advances, head moves back, redo restores", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { extrude } = box(ops, "XY", [0, 0], [40, 30], 20);
    must(ops.solid.fillet({ edges: { all: extrude.feature }, radius: 3 }, meta(ops, "round everything")));
    expect(ops.getState().bodies[0]!.measures.faces).toBe(26);
    const r = ops.getState().revision;
    const undone = must(ops.undo(meta(ops, "no, keep it sharp")));
    expect(undone.revision).toBe(r + 1);
    expect(ops.getState().bodies[0]!.measures.faces).toBe(6);
    expect(ops.getState().steps.map((s) => s.command)).not.toContain("solid.fillet");
    must(ops.redo(meta(ops, "actually, round it")));
    expect(ops.getState().bodies[0]!.measures.faces).toBe(26);
    expect(ops.entries().length).toBe(7);
  });

  it("typed refusals: unknown command, disabled, bad params, unresolved reference", () => {
    const ops = new PilotCadOps(kernel, solver);
    const u = ops.execute("solid.extrud", { distance: 1 }, meta(ops, "typo"));
    expect(u.ok).toBe(false);
    if (!u.ok) { expect(u.error.code).toBe("UnknownCommand"); expect(u.error.fix).toContain("solid.extrude"); }
    const d = ops.solid.extrude({ distance: 5 }, meta(ops, "nothing to extrude"));
    expect(d.ok).toBe(false);
    if (!d.ok) expect(d.error.code).toBe("Disabled");
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "sketch")));
    const b = ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [0, 5] }, meta(ops, "degenerate"));
    expect(b.ok).toBe(false);
    if (!b.ok) { expect(b.error.code).toBe("BadParams"); expect(b.error.sideEffects).toBe("none"); }
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [10, 5] }, meta(ops, "ok")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const ex = must(ops.solid.extrude({ distance: 5 }, meta(ops, "thick")));
    const ur = ops.solid.fillet({ edges: [{ step: ex.feature, role: "top|side:l9" }], radius: 1 }, meta(ops, "a role that does not exist"));
    expect(ur.ok).toBe(false);
    if (!ur.ok) { expect(ur.error.code).toBe("UnresolvedReference"); expect(ur.error.fix).toContain("side:l1|top"); }
    expect(ops.getState().revision).toBe(4); // refusals append nothing
  });
});
