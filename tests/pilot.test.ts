// Pilot slice (plan step 3a). Oracle cases are solidcraft's tests/oracle/{01-box,06-symmetric-extrude,
// 07-fillet-all-edges}/expected.json, copied as data (ATTRIBUTION.md); the recipes' four-line rectangles
// are expressed as sketch.rectangle.two_point. The scenario tests are the reduced §6.15 acceptance
// scenario the gate asked for before the full contract is written.

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import { box, expectClose, kernel, meta, must, solver } from "./support.js";

const ORACLE = {
  "01-box": { source: "analytic", volume_mm3: 24000.0, area_mm2: 5200.0, center_of_mass: [20, 15, 10], bbox: { min: [0, 0, 0], max: [40, 30, 20] }, faces: 6 },
  "06-symmetric-extrude": { source: "analytic", volume_mm3: 30000.0, area_mm2: 6200.0, center_of_mass: [0, 0, 0], bbox: { min: [-25, -15, -10], max: [25, 15, 10] }, faces: 6 },
  "07-fillet-all-edges": { source: "analytic", volume_mm3: 23340.84937505542, area_mm2: 4726.265361880023, center_of_mass: [20, 15, 10], bbox: { min: [0, 0, 0], max: [40, 30, 20] }, faces: 26 },
} as const;

describe("oracle cases through the pilot slice", () => {
  it("01-box: 40 x 30 rectangle on XY extruded 20 mm", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { extrude } = box(ops, { plane: "XY", p0: [0, 0], p1: [40, 30], distance: 20 });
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
    // The recipe says 15 mm on each side; a symmetric distance is the total, as upstream's recipe translator sends it.
    box(ops, { plane: "XZ", p0: [-25, -10], p1: [25, 10], distance: 30, extent: "symmetric" });
    const m = must(ops.inspect.measure({})).bodies[0]!.measures;
    const e = ORACLE["06-symmetric-extrude"];
    expectClose(m.volume_mm3, e.volume_mm3); expectClose(m.area_mm2, e.area_mm2);
    expectClose(m.center_of_mass, e.center_of_mass, 1e-9); expectClose(m.bbox.min, e.bbox.min); expectClose(m.bbox.max, e.bbox.max);
    expect(m.faces).toBe(e.faces);
  });

  it("07-fillet-all-edges: every edge of the box rounded r=3", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { extrude } = box(ops, { plane: "XY", p0: [0, 0], p1: [40, 30], distance: 20 });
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
    const { extrude } = box(ops, { plane: "XY", p0: [0, 0], p1: [40, 30], distance: 20 });
    // (a) downstream edge reference: the four vertical edges, named by the two side faces they join
    const vertical = ["side:l1|side:l2", "side:l2|side:l3", "side:l3|side:l4", "side:l1|side:l4"];
    expect(extrude.edges!.map((e) => e.role)).toEqual(expect.arrayContaining(vertical));
    const fillet = must(ops.solid.fillet({ edges: vertical.map((role) => ({ step: extrude.feature, role })), radius: 5 }, meta(ops, "round the vertical corners")));
    expect(fillet.evaluation.status).toBe("ok");
    const before = must(ops.inspect.measure({})).bodies[0]!.measures;
    expect(before.faces).toBe(10); // 6 planes + 4 quarter cylinders
    expectClose(before.volume_mm3, 40 * 30 * 20 - (4 - Math.PI) * 25 * 20, 1e-9);

    // (b) a parameter edit that replays: widen the rectangle; the fillet's role bindings survive
    const before0 = ops.getState().steps;
    const rectStep = before0.find((s) => s.command === "sketch.rectangle.two_point")!;
    const amended = must(ops.amend(rectStep.stepId, { p1: [50, 30] }, meta(ops, "make the plate 50 wide")));
    expect(amended.warnings).toEqual([]);
    const state1 = ops.getState();
    expect(state1.steps.map((s) => s.status)).toEqual(["ok", "ok", "ok", "ok", "ok"]);
    // The amend's dry run (a sketch edit is refused rather than landed failed) built the wider body; the commit reuses it.
    expect(state1.steps.find((s) => s.command === "solid.extrude")!.memoHit).toBe(true);
    const after = must(ops.inspect.measure({})).bodies[0]!.measures;
    expect(after.faces).toBe(10);
    expectClose(after.volume_mm3, 50 * 30 * 20 - (4 - Math.PI) * 25 * 20, 1e-9);
    // an amend keeps every step id: the replay rebuilt the same steps, it did not mint new ones
    expect(state1.steps.map((s) => s.stepId)).toEqual(before0.map((s) => s.stepId));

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
    const { extrude } = box(ops, { plane: "XY", p0: [0, 0], p1: [10, 10], distance: 10 });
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
    expect(ops.getState().activeSketch).toBe(first.feature); // the retry changed nothing, the committed sketch stays open
    expect(ops.getOperation("same-op")).toMatchObject({ status: "committed", revision: 1 });
    expect(ops.getOperation("never-sent")).toEqual({ status: "unknown" });

    // Value: protects=a stale write is refused with the changelog of the entries since expected_revision, records
    // nothing, and the same operationId commits after a re-read; fails_when=since() is called with the wrong revision,
    // the changelog drops kind/intent, or a refusal is recorded as committed; why_new=the stale case above runs on an
    // empty log, so its changelog is empty and never asserted; seam=none; no_claim=none beyond protects.
    // Added by the /ship test coverage audit.
    const doc = new PilotCadOps(kernel, solver);
    must(doc.sketch.create({ plane: "XY" }, { intent: "start a sketch", expected_revision: 0, operationId: "create" }));
    must(doc.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, { intent: "the plate outline", expected_revision: 1, operationId: "rect" }));
    const late = doc.sketch.finish({}, { intent: "finish from a stale read", expected_revision: 0, operationId: "late" });
    expect(late.ok).toBe(false);
    if (!late.ok) {
      expect(late.error.code).toBe("Conflict");
      expect(late.error.sideEffects).toBe("none");
      expect(late.error.context["changelog"]).toEqual([
        { revision: 1, kind: "op", stepId: expect.any(String), command: "sketch.create", intent: "start a sketch" },
        { revision: 2, kind: "op", stepId: expect.any(String), command: "sketch.rectangle.two_point", intent: "the plate outline" },
      ]);
    }
    expect(doc.getOperation("late")).toEqual({ status: "unknown" });
    const reread = must(doc.sketch.finish({}, { intent: "finish from a stale read", expected_revision: doc.getState().revision, operationId: "late" }));
    expect(reread.revision).toBe(3);
    expect(reread.evaluation.status).toBe("ok");
  });

  it("undo is a head entry: revision advances, head moves back, redo restores", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { extrude } = box(ops, { plane: "XY", p0: [0, 0], p1: [40, 30], distance: 20 });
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
    if (!ur.ok) { expect(ur.error.code).toBe("UnresolvedReference"); expect(ur.error.context["candidates"]).toContain("side:l1|top"); }
    expect(ops.getState().revision).toBe(4); // refusals append nothing
  });
});
