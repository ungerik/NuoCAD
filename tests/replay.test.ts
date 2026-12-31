// Replay semantics through PilotCadOps (src/ops/replay.ts): the fillet conflict matrix (reference kind × the
// action that settles the conflict), undo/redo over every entry kind, a replay that never throws, and the memo's
// keys and bound. The state matrix behind these cases is the /ship review's (2026-10-19). Oracle values are
// analytic: a 40 × 30 × 20 box has 6 faces, 7 with one vertical edge filleted, 26 with every edge filleted.

import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { PilotCadOps, recordedPicks, type OpResult } from "../src/ops/cadops.js";
import { DETERMINED_MAX, FREEDOM_PROBES, hash, Replayer } from "../src/ops/replay.js";
import { canonical } from "../src/util/json.js";
import { DocumentLog, type EntityRef, type Folded, type FoldedStep } from "../src/log/document.js";
import type { SketchDecision } from "../src/ops/sketchops.js";
import type { GeometryKernel, Tessellation, TessellationFor, TessellationPurpose } from "../src/kernel/types.js";
import { addCircle, addConstraint, addEllipse, addPoint, emptySketch, isDimension, rectangleTwoPoint, type SketchModel } from "../src/sketch/model.js";
import { SolverRestarting, type SketchSolver } from "../src/sketch/solver.js";
import { box, expectClose, kernel, meta, must, refused, solver, kernelReads } from "./support.js";

const expectArea = (a: number, e: number) => expect(Math.abs(a - e) / e).toBeLessThan(5e-3); // a circle traced as a 0.01 mm polyline
const status = (ops: PilotCadOps, stepId: string) => ops.getState().steps.find((s) => s.stepId === stepId)!.status;
const faces = (ops: PilotCadOps) => ops.getState().bodies.map((b) => b.measures.faces);
const CORNER = "side:l1|side:l2";

type Kind = "role" | "index" | "all";
/** The edges param of a fillet of `kind` on `extrude`, and the faces the filleted box has. */
function edgesOf(kind: Kind, extrude: OpResult): { edges: EntityRef[] | { all: string }; faces: number } {
  if (kind === "all") return { edges: { all: extrude.feature }, faces: 26 };
  if (kind === "role") return { edges: [{ step: extrude.feature, role: CORNER }], faces: 7 };
  return { edges: [{ step: extrude.feature, index: extrude.edges!.find((e) => e.role === CORNER)!.index }], faces: 7 };
}
function rebindOf(kind: Kind, extrude: OpResult): EntityRef {
  const e = edgesOf(kind, extrude).edges;
  return Array.isArray(e) ? e[0]! : { step: extrude.feature };
}
/** A box, a fillet of `kind` on it, the extrude retracted (the fillet is orphaned), and a second extrude of the same sketch. */
function orphaned(kind: Kind) {
  const ops = new PilotCadOps(kernel, solver);
  const { extrude } = box(ops, { plane: "XY", distance: 20, name: "Box" });
  const fillet = must(ops.solid.fillet({ edges: edgesOf(kind, extrude).edges, radius: 2 }, meta(ops, "round it")));
  must(ops.retract(extrude.feature, meta(ops, "drop the first extrude")));
  const second = must(ops.solid.extrude({ distance: 20, name: "Box" }, meta(ops, "extrude again")));
  const conflicts = ops.getState().conflicts;
  expect(conflicts.map((c) => c.ownerStep)).toEqual([fillet.feature]);
  return { ops, fillet, second, key: conflicts[0]!.conflictKey, filleted: edgesOf(kind, second).faces };
}

describe("fillet conflicts: every reference kind × every way to settle one", () => {
  // Value: protects=an orphaned fillet of each reference kind (role, index, {all}) is settled by a rebind, a
  // retract resolution, retracting or amending the fillet itself, and reopened by undoing its resolution;
  // fails_when=a kind ignores resolutions (the {all} branch did), a settled conflict stays listed, or an undo of
  // a resolution does not reopen it; why_new=the pilot covered role × rebind and role × retract only; seam=none;
  // no_claim=conflicts with more than one reference per fillet (tests/pilot.test.ts covers four role refs).
  const kinds: Kind[] = ["role", "index", "all"];
  it.each(kinds)("%s reference: rebind", (kind) => {
    const { ops, fillet, second, key, filleted } = orphaned(kind);
    must(ops.resolve(key, { rebind: rebindOf(kind, second) }, meta(ops, "onto the new extrude")));
    expect(ops.getState().conflicts).toEqual([]);
    expect(status(ops, fillet.feature)).toBe("ok");
    expect(faces(ops)).toEqual([filleted]);
  });
  it.each(kinds)("%s reference: retract resolution, then undo reopens it", (kind) => {
    const { ops, fillet, key } = orphaned(kind);
    must(ops.resolve(key, { retract: true }, meta(ops, "forget the fillet")));
    expect(ops.getState().conflicts).toEqual([]);
    expect(status(ops, fillet.feature)).toBe("retracted");
    expect(faces(ops)).toEqual([6]);
    must(ops.undo(meta(ops, "bring the question back")));
    expect(ops.getState().conflicts.map((c) => c.conflictKey)).toEqual([key]);
    expect(status(ops, fillet.feature)).toBe("conflict");
  });
  it.each(kinds)("%s reference: retract the fillet itself", (kind) => {
    const { ops, fillet } = orphaned(kind);
    must(ops.retract(fillet.feature, meta(ops, "drop the fillet")));
    expect(ops.getState().conflicts).toEqual([]);
    expect(status(ops, fillet.feature)).toBe("retracted");
  });
  it.each(kinds)("%s reference: amend the fillet onto the new extrude", (kind) => {
    const { ops, fillet, second, filleted } = orphaned(kind);
    must(ops.amend(fillet.feature, { edges: edgesOf(kind, second).edges }, meta(ops, "point at the new extrude")));
    expect(ops.getState().conflicts).toEqual([]);
    expect(status(ops, fillet.feature)).toBe("ok");
    expect(faces(ops)).toEqual([filleted]);
  });
});

describe("undo and redo over every entry kind", () => {
  // Value: protects=undo removes an amend, a retract or a resolution from the path and redo puts it back; an
  // append after an undo discards the redo; fails_when=head moves skip non-op entries or the redo stack survives
  // an append; why_new=the undo/redo tests moved over op entries only; seam=none; no_claim=redo after a reload
  // (the redo stack is session state).
  const width = (ops: PilotCadOps) => Math.round(ops.getState().bodies[0]!.measures.bbox.max[0]);

  it("amend", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { rect } = box(ops, { plane: "XY", distance: 20, name: "Box" });
    must(ops.amend(rect.feature, { p1: [50, 30] }, meta(ops, "wider")));
    must(ops.undo(meta(ops, "not wider")));
    expect(width(ops)).toBe(40);
    must(ops.redo(meta(ops, "wider after all")));
    expect(width(ops)).toBe(50);
    must(ops.undo(meta(ops, "not wider")));
    must(ops.amend(rect.feature, { p1: [60, 30] }, meta(ops, "even wider")));
    refused(ops.redo(meta(ops, "the old amend")), "Disabled");
    expect(width(ops)).toBe(60);
  });

  it("retract", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { rect, extrude } = box(ops, { plane: "XY", distance: 20, name: "Box" });
    must(ops.retract(extrude.feature, meta(ops, "drop the body")));
    must(ops.undo(meta(ops, "keep it")));
    expect(ops.getState().bodies.map((b) => b.name)).toEqual(["Box"]);
    must(ops.redo(meta(ops, "drop it after all")));
    expect(ops.getState().bodies).toEqual([]);
    must(ops.undo(meta(ops, "keep it")));
    must(ops.amend(rect.feature, { p1: [60, 30] }, meta(ops, "wider")));
    refused(ops.redo(meta(ops, "the old retract")), "Disabled");
    expect(width(ops)).toBe(60);
  });

  it("resolution", () => {
    const { ops, fillet, second, key } = orphaned("role");
    must(ops.resolve(key, { rebind: rebindOf("role", second) }, meta(ops, "onto the new extrude")));
    must(ops.undo(meta(ops, "not yet")));
    expect(ops.getState().conflicts.map((c) => c.conflictKey)).toEqual([key]);
    must(ops.redo(meta(ops, "yes")));
    expect(ops.getState().conflicts).toEqual([]);
    expect(faces(ops)).toEqual([7]);
    must(ops.undo(meta(ops, "not yet")));
    must(ops.resolve(key, { retract: true }, meta(ops, "forget it instead")));
    refused(ops.redo(meta(ops, "the old rebind")), "Disabled");
    expect(status(ops, fillet.feature)).toBe("retracted");
  });
});

describe("refusals that keep the log clean", () => {
  // Value: protects=an amend passes what the typed call checks (keys, enums, types, finiteness, references), so a
  // typo or a non-finite value never lands; a resolution must be one of the two documented shapes, name a real edge
  // and keep the fillet on one body; an edge of a fillet result is refused until fillet roles are ported; fails_when=
  // amend lands its params unchecked again (an Infinity distance hung OCCT), a choice is tested with `in`, or a
  // resolve guard is dropped; why_new=pass-2 review reproduced each as landing silently; seam=none; no_claim=none
  // beyond protects.
  it("refuses an amend the typed call would refuse", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { rect, extrude } = box(ops, { plane: "XY", distance: 20, name: "Box" });
    const f = must(ops.solid.fillet({ edges: [{ step: extrude.feature, role: CORNER }], radius: 2 }, meta(ops, "a corner")));
    const revision = ops.getState().revision;
    for (const params of [{ taper: 95 }, { taper2: 5 }, { extent: "symetric" }, { direction: "up" }, { distance: "5 deg" }, { distance: "nope" }, { distance: Number.POSITIVE_INFINITY }, { distance: 1e308 }, { extent: "symmetric", direction: "negative" }]) {
      refused(ops.amend(extrude.feature, params, meta(ops, "a malformed amend")), "BadParams");
    }
    refused(ops.amend(rect.feature, { p1: [0, 30] }, meta(ops, "a degenerate corner")), "BadParams");
    refused(ops.amend(rect.feature, { sketch: "elsewhere" }, meta(ops, "move the geometry")), "BadParams");
    refused(ops.amend(f.feature, { edges: [null] }, meta(ops, "a null edge")), "BadParams");
    refused(ops.amend(f.feature, { radius: "2 deg" }, meta(ops, "an angle as a radius")), "BadParams");
    refused(ops.amend(f.feature, { edges: [{ step: extrude.feature, role: "bogus" }] }, meta(ops, "a role that does not exist")), "UnresolvedReference");
    refused(ops.amend(extrude.feature, { sketch: "no-such-sketch" }, meta(ops, "a sketch that does not exist")), "UnresolvedReference");
    for (const params of [null, [], "distance"]) refused(ops.amend(extrude.feature, params as never, meta(ops, "not an object")), "BadParams");
    expect(ops.getState().revision).toBe(revision);
    const open = must(ops.sketch.create({ plane: "XZ" }, meta(ops, "a sketch still being edited")));
    expect(refused(ops.amend(extrude.feature, { sketch: open.feature }, meta(ops, "onto the open sketch")), "Disabled").what).toContain("not finished");
    expect(ops.getState().revision).toBe(revision + 1);
  });

  it("refuses what cannot settle a conflict", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { extrude } = box(ops, { plane: "XY", distance: 20, name: "Box" });
    const f = must(ops.solid.fillet({ edges: [{ step: extrude.feature, role: CORNER }, { step: extrude.feature, role: "side:l2|side:l3" }], radius: 2 }, meta(ops, "two corners")));
    must(ops.retract(extrude.feature, meta(ops, "drop the extrude")));
    const e2 = must(ops.solid.extrude({ distance: 20, name: "Box" }, meta(ops, "again")));
    const other = box(ops, { plane: { origin: [100, 0, 0], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }, distance: 20, name: "Other" }).extrude;
    const first = ops.getState().conflicts[0]!;
    const revision = ops.getState().revision;
    refused(ops.resolve(first.conflictKey, { retract: false } as never, meta(ops, "not really")), "BadParams");
    refused(ops.resolve(first.conflictKey, {} as never, meta(ops, "nothing")), "BadParams");
    refused(ops.resolve(first.conflictKey, { rebind: { step: e2.feature, role: first.ref.role! }, retract: true } as never, meta(ops, "both")), "BadParams");
    refused(ops.resolve(first.conflictKey, { rebind: { step: e2.feature, role: "bogus" } }, meta(ops, "no such edge")), "UnresolvedReference");
    expect(ops.getState().revision).toBe(revision);
    must(ops.resolve(first.conflictKey, { rebind: { step: e2.feature, role: first.ref.role! } }, meta(ops, "the first edge onto e2")));
    const second = ops.getState().conflicts[0]!; // replay surfaces one orphan per fillet at a time
    expect(refused(ops.resolve(second.conflictKey, { rebind: { step: other.feature, role: second.ref.role! } }, meta(ops, "onto another body")), "BadParams").what).toContain("other edges");
    must(ops.resolve(second.conflictKey, { rebind: { step: e2.feature, role: second.ref.role! } }, meta(ops, "the second edge onto e2")));
    expect(status(ops, f.feature)).toBe("ok");
    // A fillet's edges carry roles (its rounds are named after the edges they replaced), so a fillet may name them.
    const sharp = must(ops.solid.fillet({ edges: [{ step: f.feature, role: "bottom|side:l3" }], radius: 1 }, meta(ops, "an edge of the fillet result")));
    expect(status(ops, sharp.feature)).toBe("ok");
    // Value: protects=a whole-body fillet may name a fillet's result (the only way to fillet a filleted body as a
    // whole); fails_when=the {all} exemption is narrowed to extrudes; why_new=untested; seam=none; no_claim=none.
    expect(must(ops.solid.fillet({ edges: { all: f.feature }, radius: 0.5 }, meta(ops, "then soften everything"))).revision).toBe(ops.getState().revision);
    // A whole-body conflict takes a step alone: a role or index there would be dropped silently.
    const whole = orphaned("all");
    for (const rebind of [{ step: whole.second.feature, role: CORNER }, { step: whole.second.feature, index: 0 }]) {
      refused(whole.ops.resolve(whole.key, { rebind }, meta(whole.ops, "an edge for a whole-body conflict")), "BadParams");
    }
  });

  // Value: protects=crossing outlines extrude as the regions they cut each other into (upstream profiles.rs), a {curves}
  // pick two regions share fails the step by evaluation and says to pick by a point, a {point} pick builds the region
  // holding it and is recorded by its curves where they name it alone, a point in no region fails naming it, a point and
  // curves naming one region fail as a double pick, and an explicit name is held by a step that did not build;
  // fails_when=crossings are refused again, an ambiguous pick builds one of the regions by guess, a point pick is recorded
  // as curves that name two regions, or a missed point builds the region nearest it; why_new=the profiles.rs port;
  // seam=none.
  it("extrudes crossing outlines, fails an ambiguous pick by evaluation, and refuses a used body name by amend", () => {
    const ops = new PilotCadOps(kernel, solver);
    const outlines = must(ops.sketch.create({ plane: "XY" }, meta(ops, "two outlines"))).feature;
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(ops, "one")));
    must(ops.sketch.rectangleTwoPoint({ p0: [20, 10], p1: [60, 40] }, meta(ops, "two, across the first")));
    expect(ops.getState().steps.at(-1)!.sketch!.report).toMatchObject({ status: "ok", dof: 6 }); // every sketch edit solves: 2 for the rectangle on the origin, 4 for the free one
    must(ops.sketch.finish({}, meta(ops, "done")));
    const two = must(ops.solid.extrude({ distance: 5, name: "Plate" }, meta(ops, "extrude both")));
    expect(two.evaluation.status).toBe("ok");
    expectClose(ops.getState().bodies.find((b) => b.name === "Plate")!.measures.volume_mm3, (1200 + 1200 - 400) * 5, 1e-6); // three regions, fused
    // A point in the overlap names it, and is recorded by the four pieces round it, which name it alone.
    const overlap = must(ops.solid.extrude({ sketch: outlines, distance: 2, profiles: [{ point: [30, 20] }], name: "Overlap" }, meta(ops, "the overlap, by a point")));
    expectClose(ops.getState().bodies.find((b) => b.name === "Overlap")!.measures.volume_mm3, 400 * 2, 1e-6);
    const recorded = ops.foldedSteps().find((x) => x.stepId === overlap.feature)!.picks as { curves: string[] }[];
    expect(recorded.map((r) => [...r.curves].sort())).toEqual([["l2", "l3", "l5", "l8"]]);

    must(ops.sketch.create({ plane: { origin: [0, 0, 100], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }, meta(ops, "a halved disc")));
    const disc = must(ops.sketch.circleCenter({ center: [0, 0], radius: 10 }, meta(ops, "a disc"))).created!.curves[0]!;
    const cut = must(ops.sketch.line({ points: [[-15, 0], [15, 0]] }, meta(ops, "across it"))).created!.curves[0]!;
    must(ops.sketch.finish({}, meta(ops, "done")));
    const either = must(ops.solid.extrude({ distance: 5, profiles: [{ curves: [disc, cut] }], name: "Half" }, meta(ops, "one half, by curves")));
    expect(either.evaluation.status).toBe("failed");
    expect(either.evaluation.error!.what).toContain("2 profiles are bounded by");
    expect(either.evaluation.error!.what).toContain("by a point");
    expect(either.name).toBe("Half"); // a landed extrude reports its name even when it did not build
    const upper = must(ops.solid.extrude({ distance: 5, profiles: [{ point: [0, 5] }], name: "Upper" }, meta(ops, "the upper half, by a point")));
    expect(upper.evaluation.status).toBe("ok");
    const half = ops.getState().bodies.find((b) => b.name === "Upper")!.measures;
    expectClose(half.volume_mm3, 50 * Math.PI * 5, 1e-6);
    expectClose(half.bbox.min[1], 0, 1e-9);
    // Both halves share their curves, so the point pick cannot be recorded by them: it keeps deciding by its point.
    const step = ops.foldedSteps().find((x) => x.stepId === upper.feature)!;
    expect(step.picks).toBeUndefined();
    // A point outside every region fails the step by evaluation, naming the point; a point and the curves of the region
    // holding it name one region twice.
    const discSketch = String(step.params["sketch"]);
    const miss = must(ops.solid.extrude({ sketch: discSketch, distance: 5, profiles: [{ point: [0, 20] }], name: "Miss" }, meta(ops, "a point outside the disc")));
    expect(miss.evaluation.status).toBe("failed");
    expect(miss.evaluation.error!.what).toContain("no profile holds the point [0, 20]");
    const plate = must(ops.solid.extrude({ sketch: outlines, distance: 1, profiles: [{ point: [30, 20] }, { curves: ["l2", "l3", "l5", "l8"] }], name: "Twice" }, meta(ops, "the overlap by a point and by its curves")));
    expect(plate.evaluation.status).toBe("failed");
    expect(plate.evaluation.error!.what).toContain("profiles[1] picks profile");

    const named = new PilotCadOps(kernel, solver);
    const a = box(named, { plane: "XY", distance: 20, name: "Box" }).extrude;
    const b = box(named, { plane: { origin: [100, 0, 0], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }, distance: 20, name: "Other" }).extrude;
    refused(named.amend(b.feature, { name: "Box" }, meta(named, "rename onto a used name")), "BadParams");
    refused(named.amend(a.feature, { name: "Other" }, meta(named, "rename the earlier one onto a later name")), "BadParams");
    expect(status(named, a.feature)).toBe("ok");
    expect(status(named, b.feature)).toBe("ok");
  });
});

describe("the default regions of crossing curves", () => {
  // Value: protects=an extrude naming no profiles builds the regions the default rule makes material (even-odd nesting,
  // upstream #5172), and the sketch view marks those very regions `material` for the Extrude dialog, also where two of
  // them share their curves (both halves of a disc cut by a line, two levels down); fails_when=replay round-trips the
  // material through {curves} picks, finds them ambiguous and extrudes every profile (filling the ring's hole) while the
  // dialog shows three regions; why_new=/code-review findings 3 and 10 (2026-11-17); seam=none.
  it("builds the nested material the sketch view marks, halves of a cut disc included", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a plate")));
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [100, 100] }, meta(ops, "the plate")));
    must(ops.sketch.circleCenter({ center: [50, 50], radius: 30 }, meta(ops, "a ring's outside")));
    must(ops.sketch.circleCenter({ center: [50, 50], radius: 10 }, meta(ops, "a boss in it")));
    must(ops.sketch.line({ points: [[35, 50], [65, 50]] }, meta(ops, "across the boss")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const view = ops.sketches().at(-1)!;
    expect(view.profiles).toHaveLength(4);
    expect(view.profiles.map((p) => p.area).filter((_, i) => view.profiles[i]!.material)).toEqual(
      [10000 - 900 * Math.PI, 50 * Math.PI, 50 * Math.PI].map((a) => expect.closeTo(a, 9)),
    );
    must(ops.solid.extrude({ distance: 2, name: "Plate" }, meta(ops, "the default")));
    expectClose(ops.getState().bodies.find((b) => b.name === "Plate")!.measures.volume_mm3, (10000 - 900 * Math.PI + 100 * Math.PI) * 2, 1e-6);
  });
});

describe("second fillets, retract resolutions and stranded sketches", () => {
  // Value: protects=a second fillet on the same body builds on the body as it is (the first fillet stays); a fillet
  // dropped by a {retract} resolution orphans its {all} dependents like a retracted one; retracting an earlier
  // sketch's finish while a later sketch exists is refused; fails_when=a fillet starts from the extrude's original
  // body, a resolution-retracted step stays on the path, or the retract guard is dropped; why_new=coverage and
  // state-machine reviews (pass 2) reproduced each; seam=none; no_claim=fillet roles on fillet results (not ported).
  it("keeps the first fillet when a second one rounds more edges", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { extrude } = box(ops, { plane: "XY", distance: 20, name: "Box" });
    const vertical = ["side:l1|side:l2", "side:l2|side:l3", "side:l3|side:l4", "side:l1|side:l4"];
    must(ops.solid.fillet({ edges: vertical.map((role) => ({ step: extrude.feature, role })), radius: 5 }, meta(ops, "round the corners")));
    const once = ops.getState().bodies[0]!.measures.volume_mm3!;
    expect(Math.abs(once - (40 * 30 * 20 - (4 - Math.PI) * 25 * 20))).toBeLessThan(1e-6);
    must(ops.solid.fillet({ edges: [{ step: extrude.feature, role: "side:l1|top" }], radius: 2 }, meta(ops, "and one top edge")));
    const twice = ops.getState().bodies[0]!.measures;
    expect(twice.volume_mm3).toBeLessThan(once); // the second fillet removes more material from the filleted body
    expect(twice.faces).toBeGreaterThan(10);
    // Amending the first fillet rebuilds the second on the amended body: the result equals a fresh build at radius 4.
    const first = ops.getState().steps.find((s) => s.command === "solid.fillet")!;
    must(ops.amend(first.stepId, { radius: 4 }, meta(ops, "smaller corners")));
    const fresh = new PilotCadOps(kernel, solver);
    const e = box(fresh, { plane: "XY", distance: 20, name: "Box" }).extrude;
    must(fresh.solid.fillet({ edges: vertical.map((role) => ({ step: e.feature, role })), radius: 4 }, meta(fresh, "round the corners")));
    must(fresh.solid.fillet({ edges: [{ step: e.feature, role: "side:l1|top" }], radius: 2 }, meta(fresh, "and one top edge")));
    expect(ops.getState().bodies[0]!.measures.volume_mm3).toBeCloseTo(fresh.getState().bodies[0]!.measures.volume_mm3!, 9);
  });

  // Value: protects=a fillet reference to an edge an earlier fillet rounded away makes the fillet fail loudly, also
  // when an amend of the earlier fillet takes the edge; fails_when=the kernel's per-reference check is dropped (the
  // fillet rounded the edges that still matched and reported ok); why_new=pass-3 red team (guide §6: no geometric
  // fallback); seam=none; no_claim=a conflict with candidates (references resolve against the extrude's topology).
  it("fails a fillet whose edge an earlier fillet took", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { extrude } = box(ops, { plane: "XY", distance: 20, name: "Box" });
    const ref = (role: string) => ({ step: extrude.feature, role });
    const f1 = must(ops.solid.fillet({ edges: [ref(CORNER)], radius: 5 }, meta(ops, "corner A")));
    const f2 = must(ops.solid.fillet({ edges: [ref("side:l2|side:l3"), ref("side:l3|side:l4")], radius: 2 }, meta(ops, "corners B and C")));
    expect(f2.evaluation.status).toBe("ok");
    const amended = must(ops.amend(f1.feature, { edges: [ref(CORNER), ref("side:l2|side:l3")] }, meta(ops, "corner A and B")));
    expect(amended.warnings.some((w) => w.includes(f2.feature) && w.includes("no longer has"))).toBe(true);
    expect(status(ops, f2.feature)).toBe("failed");
    const again = must(ops.solid.fillet({ edges: [ref(CORNER), ref("side:l1|side:l4")], radius: 2 }, meta(ops, "A again, and D")));
    expect(again.evaluation.error!.what).toContain("reference 1 of 2");
  });

  it("orphans the {all} dependent of a fillet dropped by a resolution", () => {
    const { ops, fillet, key } = orphaned("role");
    const dependent = must(ops.solid.fillet({ edges: { all: ops.getState().steps.find((s) => s.command === "solid.extrude" && s.status === "ok")!.stepId }, radius: 1 }, meta(ops, "soften the new body")));
    expect(status(ops, dependent.feature)).toBe("ok");
    must(ops.resolve(key, { retract: true }, meta(ops, "forget the orphaned fillet")));
    expect(status(ops, fillet.feature)).toBe("retracted");
    expect(status(ops, dependent.feature)).toBe("ok"); // it names the extrude, not the dropped fillet
    const chained = new PilotCadOps(kernel, solver);
    const e = box(chained, { plane: "XY", distance: 20, name: "Box" }).extrude;
    const f1 = must(chained.solid.fillet({ edges: [{ step: e.feature, role: CORNER }], radius: 2 }, meta(chained, "one corner")));
    const f2 = must(chained.solid.fillet({ edges: { all: f1.feature }, radius: 0.5 }, meta(chained, "then everything")));
    must(chained.retract(e.feature, meta(chained, "drop the extrude")));
    const k = chained.getState().conflicts.find((c) => c.ownerStep === f1.feature)!.conflictKey;
    must(chained.resolve(k, { retract: true }, meta(chained, "forget the corner")));
    expect(status(chained, f2.feature)).toBe("conflict"); // f1 left the path by resolution: f2 is orphaned, not skipped
  });

  it("refuses to strand an earlier sketch", () => {
    const ops = new PilotCadOps(kernel, solver);
    box(ops, { plane: "XY", distance: 20, name: "First" });
    const finish = ops.getState().steps.find((s) => s.command === "sketch.finish")!;
    box(ops, { plane: { origin: [100, 0, 0], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }, distance: 20, name: "Second" });
    expect(refused(ops.retract(finish.stepId, meta(ops, "reopen the first sketch")), "Disabled").what).toContain("strand");
    refused(ops.retract("no-such-step", meta(ops, "nothing")), "BadParams");
  });

  // Value: protects=an extrude waits for its sketch's last finish, so finishing a reopened sketch again brings back
  // the extrude and its fillets; a fillet rebound onto a later extrude runs right after it, before later fillets on
  // the same body; fails_when=the extrude's producers omit the finish (it stayed skipped forever) or deferred steps run
  // only after the main pass (the rebound fillet ran after a later {all} fillet and failed); why_new=pass-3
  // state-machine review reproduced both; seam=none; no_claim=a finish retracted while a later sketch exists (refused).
  it("re-finishing a sketch and rebinding onto a later extrude keep log order", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { extrude } = box(ops, { plane: "XY", distance: 20, name: "Box" });
    const f = must(ops.solid.fillet({ edges: [{ step: extrude.feature, role: CORNER }], radius: 2 }, meta(ops, "a corner")));
    const finish = ops.getState().steps.find((s) => s.command === "sketch.finish")!;
    must(ops.retract(finish.stepId, meta(ops, "reopen the sketch")));
    expect(status(ops, extrude.feature)).toBe("skipped");
    must(ops.sketch.finish({}, meta(ops, "finish it again")));
    expect([status(ops, extrude.feature), status(ops, f.feature)]).toEqual(["ok", "ok"]);
    expect(faces(ops)).toEqual([7]);

    const late = new PilotCadOps(kernel, solver);
    const e1 = box(late, { plane: "XY", distance: 20, name: "Box" }).extrude;
    const fa = must(late.solid.fillet({ edges: [{ step: e1.feature, role: CORNER }], radius: 2 }, meta(late, "a corner")));
    must(late.retract(e1.feature, meta(late, "orphan it")));
    const e2 = must(late.solid.extrude({ distance: 20, name: "Box" }, meta(late, "extrude again")));
    const fc = must(late.solid.fillet({ edges: { all: e2.feature }, radius: 0.5 }, meta(late, "soften everything")));
    const key = late.getState().conflicts[0]!.conflictKey;
    expect(must(late.resolve(key, { rebind: { step: e2.feature, role: CORNER } }, meta(late, "the corner onto e2"))).evaluation.status).toBe("ok");
    expect([status(late, fa.feature), status(late, fc.feature)]).toEqual(["ok", "ok"]);
    expect(faces(late)).toEqual([26]);
  });
});

describe("replay rules at the Replayer seam", () => {
  // Value: protects=the replay rules the API now refuses up front still hold for a log that reaches them (a log
  // written by hand, a future loader): references settle in the order orphan → unbuilt producer → one body → missing
  // edge; a sketch op whose sketch did not build is skipped; a name clash fails the later step; waiting steps run in
  // passes so a chain of late producers builds; fails_when=a check is reordered or dropped, or the deferred pass runs
  // once; why_new=the typed guards refuse these inputs, so no API test reaches replay's own checks; seam=Replayer over
  // a hand-built Folded (its own contract); no_claim=log loading (not ported).
  const step = (stepId: string, command: string, params: Record<string, unknown>): FoldedStep => ({ stepId, command, params, intent: stepId });
  const plate = (id: string, origin: number[], name: string): FoldedStep[] => [
    step(`${id}s`, "sketch.create", { plane: { origin, x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }),
    step(`${id}r`, "sketch.rectangle.two_point", { sketch: `${id}s`, p0: [0, 0], p1: [40, 30] }),
    step(`${id}f`, "sketch.finish", { sketch: `${id}s` }),
    step(`${id}e`, "solid.extrude", { sketch: `${id}s`, distance: 20, name }),
  ];
  const run = (steps: FoldedStep[], retracted: string[] = [], resolutions: [string, unknown][] = []) =>
    new Replayer(kernel, solver).replay({ steps, retracted: new Set(retracted), resolutions: new Map(resolutions) as Folded["resolutions"] });
  const statusOf = (s: ReturnType<typeof run>, id: string) => s.steps.find((x) => x.stepId === id)!;

  it("settles references in order and skips what did not build", () => {
    const two = [...plate("a", [0, 0, 0], "A"), ...plate("b", [100, 0, 0], "B")];
    const across = (role: string) => step("f", "solid.fillet", { edges: [{ step: "ae", role: CORNER }, { step: "be", role }], radius: 2 });
    for (const role of [CORNER, "bogus"]) expect(statusOf(run([...two, across(role)]), "f")).toMatchObject({ status: "failed", error: expect.stringContaining("one body") });
    const brokenB = two.map((s) => (s.stepId === "be" ? { ...s, params: { ...s.params, distance: -1 } } : s));
    expect(statusOf(run([...brokenB, across(CORNER)]), "f").status).toBe("skipped");
    expect(statusOf(run([...two, across("bogus")], ["be"]), "f")).toMatchObject({ status: "conflict", conflict: { ref: { step: "be", role: "bogus" } } });
    const missing = statusOf(run([...plate("a", [0, 0, 0], "A"), step("f", "solid.fillet", { edges: [{ step: "ae", role: "bogus" }], radius: 2 })]), "f");
    expect(missing).toMatchObject({ status: "conflict", conflict: { candidates: expect.arrayContaining([CORNER]) } });

    const badSketch = plate("a", [0, 0, 0], "A").map((s) => (s.stepId === "as" ? { ...s, params: { plane: { x_dir: [1, 0, 0] } } } : s));
    const chain = run(badSketch);
    expect(chain.steps.map((s) => s.status)).toEqual(["failed", "skipped", "skipped", "skipped"]);

    const clash = run([...plate("a", [0, 0, 0], "Box"), ...plate("b", [100, 0, 0], "Box")]);
    expect(statusOf(clash, "be")).toMatchObject({ status: "failed", error: expect.stringContaining("already used") });

    // Lengths OCCT does not return on fail as steps: 1e-200 is below the minimum; 1e308 is finite (a symmetric
    // distance is the total) but past the kernel's modelling range.
    const extent = (params: Record<string, unknown>) => plate("a", [0, 0, 0], "A").map((s) => (s.stepId === "ae" ? { ...s, params: { ...s.params, ...params } } : s));
    expect(statusOf(run(extent({ distance: 1e308, extent: "symmetric" })), "ae")).toMatchObject({ status: "failed", error: expect.stringContaining("within") });
    expect(statusOf(run(extent({ distance: 1e-200 })), "ae").status).toBe("failed");
  });

  // Value: protects=replay passes each referenced edge to the kernel once, whatever a log holds; fails_when=the
  // midpoint dedupe is removed (OCCT scanned 40,000 copies of one edge for 11 s); why_new=Claude adversarial review;
  // seam=a GeometryKernel that records what fillet receives; no_claim=the API refusal (tests/cadops-edges.test.ts).
  it("passes each edge to the kernel once", () => {
    let received = 0;
    const recording: GeometryKernel = { ...kernelReads(kernel), extrude: (...a) => kernel.extrude(...a), measure: (b) => kernel.measure(b), topology: (b) => kernel.topology(b), tessellate: (b, p, t) => kernel.tessellate(b, p, t), fillet: (b, mids, r) => ((received = mids === "all" ? -1 : mids.length), kernel.fillet(b, mids, r)) };
    const corner = statusOf(run(plate("a", [0, 0, 0], "A")), "ae").topology!.edges.find((e) => e.role === CORNER)!.index;
    const twice = { edges: [{ step: "ae", role: CORNER }, { step: "ae", role: CORNER }, { step: "ae", index: corner }, { step: "ae", role: "side:l3|side:l4" }], radius: 2 };
    const s = new Replayer(recording, solver).replay({ steps: [...plate("a", [0, 0, 0], "A"), step("f", "solid.fillet", twice)], retracted: new Set(), resolutions: new Map() });
    expect(statusOf(s, "f").status).toBe("ok");
    expect(received).toBe(2); // the role twice and the index of the same edge are one edge
  });

  it("runs waiting steps as soon as a chain of late producers has built", () => {
    // c waits for p, p for e2, e2 for the sketch b appended after it: each runs once its producer has run.
    const steps = [
      step("c", "solid.fillet", { edges: { all: "p" }, radius: 0.5 }),
      step("p", "solid.fillet", { edges: [{ step: "e2", role: CORNER }], radius: 2 }),
      step("e2", "solid.extrude", { sketch: "bs", distance: 10, name: "B" }),
      ...plate("b", [100, 0, 0], "unused").slice(0, 3),
    ];
    const s = run(steps);
    expect(["e2", "p", "c"].map((id) => statusOf(s, id).status)).toEqual(["ok", "ok", "ok"]);
  });
});

describe("memo keys and bound", () => {
  // Value: protects=a resolution on one fillet keeps every other fillet's memo; both sides of an undo/redo stay
  // cached; the bound evicts only entries the last replay did not use, so a path longer than 200 memoised steps still
  // hits; fails_when=the document-wide resolution set returns to the key, the memo goes back to one entry per step,
  // or eviction ignores use; why_new=performance reviews (passes 1 and 2) measured each; seam=a counting
  // GeometryKernel and a stub kernel, both the seam's own contract; no_claim=memory freed inside OCCT (shapes are
  // released by replicad's finalizers, not asserted).
  const counting = () => {
    const calls = { extrude: 0, fillet: 0 };
    const k: GeometryKernel = { ...kernelReads(kernel), extrude: (...a) => (calls.extrude++, kernel.extrude(...a)), fillet: (...a) => (calls.fillet++, kernel.fillet(...a)), measure: (b) => kernel.measure(b), topology: (b) => kernel.topology(b), tessellate: (b, p, t) => kernel.tessellate(b, p, t) };
    return { k, calls };
  };

  it("a resolution elsewhere keeps a fillet's memo", () => {
    const { k, calls } = counting();
    const ops = new PilotCadOps(k, solver);
    const a = box(ops, { plane: "XY", distance: 20, name: "A" }).extrude;
    const fa = must(ops.solid.fillet({ edges: [{ step: a.feature, role: CORNER }], radius: 2 }, meta(ops, "round A")));
    const b = box(ops, { plane: { origin: [100, 0, 0], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }, distance: 20, name: "B" }).extrude;
    must(ops.solid.fillet({ edges: [{ step: b.feature, role: CORNER }], radius: 2 }, meta(ops, "round B")));
    must(ops.retract(b.feature, meta(ops, "drop B's extrude")));
    const b2 = must(ops.solid.extrude({ distance: 20, name: "B" }, meta(ops, "B again")));
    const key = ops.getState().conflicts[0]!.conflictKey;
    calls.fillet = 0;
    must(ops.resolve(key, { rebind: { step: b2.feature, role: CORNER } }, meta(ops, "B's fillet onto the new extrude")));
    expect(calls.fillet).toBe(1);
    expect(ops.getState().steps.find((s) => s.stepId === fa.feature)!.memoHit).toBe(true);
  });

  it("undo and redo of an amend hit the memo on both sides", () => {
    const { k, calls } = counting();
    const ops = new PilotCadOps(k, solver);
    const { rect, extrude } = box(ops, { plane: "XY", distance: 20, name: "Box" });
    must(ops.solid.fillet({ edges: { all: extrude.feature }, radius: 2 }, meta(ops, "round everything")));
    must(ops.amend(rect.feature, { p1: [50, 30] }, meta(ops, "wider")));
    calls.extrude = calls.fillet = 0;
    must(ops.undo(meta(ops, "not wider")));
    must(ops.redo(meta(ops, "wider after all")));
    expect(calls).toEqual({ extrude: 0, fillet: 0 });
  });

  // Value: protects=a sketch edit's memo hit chains the same hash as the miss that stored it: an amend's trial replay
  // solves the amended edit and the one after it, and the real replay then hits both instead of solving the later edit
  // again; fails_when=the hit chains hash([key, status]) and the miss hash([key, status, aborted]) (three solves);
  // why_new=pre-landing review; seam=a counting SketchSolver; no_claim=finish and extrude (keyed by the sketch's
  // content, not the chain).
  it("chains a sketch edit's memo hit as the miss that stored it", () => {
    let solves = 0;
    const counting = { solve: (m: Parameters<typeof solver.solve>[0], o?: Parameters<typeof solver.solve>[1]) => (solves++, solver.solve(m, o)) };
    const ops = new PilotCadOps(kernel, counting);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    const rect = must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(ops, "the outline")));
    const hole = must(ops.sketch.circleCenter({ center: [20, 15], radius: 5 }, meta(ops, "a hole")));
    solves = 0;
    must(ops.amend(rect.feature, { p1: [50, 30] }, meta(ops, "wider")));
    expect(solves).toBe(2); // the rectangle and the hole, once each, in the trial
    expect(ops.getState().steps.find((x) => x.stepId === hole.feature)!.memoHit).toBe(true);
  });

  // Value: protects=the redundancy check measures against the last solve that held: after geometry that did not solve
  // (dof -1), a dimension that removes freedom is not taken for a redundant one; fails_when=report.dof >= -1 refuses
  // every dimension as "already determined"; why_new=pre-landing review; seam=a SketchSolver that fails on request
  // (the seam's own failed report); no_claim=none.
  it("checks redundancy only against a solve that held", () => {
    let failing = true;
    const flaky = { solve: (m: Parameters<typeof solver.solve>[0], o?: Parameters<typeof solver.solve>[1]) => (failing ? { status: "failed" as const, dof: -1, redundant: [], conflicting: [], solver: "stub" } : solver.solve(m, o)) };
    const ops = new PilotCadOps(kernel, flaky);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(ops, "geometry that does not solve")));
    failing = false;
    const d = must(ops.sketch.dimension({ entities: ["l1"], value: 30 }, meta(ops, "a dimension once it solves")));
    expect(d.evaluation.status).toBe("ok");
  });

  // Value: protects=a solver throw around sketch.draw.dimensioned is never memoised: replayed from its record, the plate
  // keeps its drawn geometry unsolved and solves again once the solver works; an amend of its typed value must solve, as
  // the typed call checks each value against a solve, so the throw refuses it; fails_when=the throw is cached (the plate
  // stays unsolved after the solver recovers) or an amend lands on a throw; why_new=pre-landing review, recorded
  // decisions since (the record replays without the typed-value solves); seam=a SketchSolver that throws on a sketch
  // with a driving dimension; no_claim=a real crash of the solver.
  it("never memoises a solver throw inside a dimensioned draw", () => {
    let broken = false;
    const throwing = { solve: (m: Parameters<typeof solver.solve>[0], o?: Parameters<typeof solver.solve>[1]) => {
      if (broken && m.constraints.some((c) => isDimension(c.kind) && !c.driven)) throw new Error("solver aborted");
      return solver.solve(m, o);
    } };
    const ops = new PilotCadOps(kernel, throwing);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    const first = must(ops.sketch.point({ point: [80, 80] }, meta(ops, "a point")));
    const plate = must(ops.sketch.drawDimensioned({ command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [50, 20] }, dimensions: { width: 50 } }, meta(ops, "a 50 wide plate")));
    const solved = () => ops.getState().steps.find((s) => s.stepId === plate.feature)!.sketch!.report!;
    broken = true;
    must(ops.amend(first.feature, { point: [90, 90] }, meta(ops, "the plate replays and the solver throws")));
    expect(status(ops, plate.feature)).toBe("ok");
    expect(solved().solver).toBe("error");
    const no = refused(ops.amend(plate.feature, { dimensions: { width: 60 } }, meta(ops, "a typed width solves inside the draw")), "BadParams");
    expect(no.what).toContain("solver aborted");
    const afresh = refused(ops.amend(plate.feature, { dimensions: { width: 60, height: 20 } }, meta(ops, "a new role: decided afresh, its values solve inside the draw")), "BadParams");
    expect(afresh.what).toContain("solver aborted");
    broken = false;
    must(ops.sketch.point({ point: [5, 5] }, meta(ops, "any edit replays")));
    expect(solved().status).toBe("ok");
    must(ops.amend(plate.feature, { dimensions: { width: 60 } }, meta(ops, "and the amend lands")));
  });

  // Value: protects=a sketch's profiles are cached by the replay's chain hash, so a replay that rebuilds the same sketch
  // reuses them while an edited sketch is traced again; fails_when=every snapshot traces every sketch (circles cost
  // milliseconds to seconds each) or a changed sketch gets the old profiles; why_new=pre-landing review pass 3
  // (performance); seam=the Replayer; no_claim=eviction order.
  it("caches profiles by the sketch's chain hash", () => {
    const replayer = new Replayer(kernel, solver);
    const step = (stepId: string, command: string, params: Record<string, unknown>): FoldedStep => ({ stepId, command, params, intent: "x" });
    const folded = (steps: FoldedStep[]): Folded => ({ steps, retracted: new Set(), resolutions: new Map() });
    const path = [step("s", "sketch.create", { plane: "XY" }), step("c", "sketch.circle.center", { sketch: "s", center: [0, 0], radius: 5 }), step("f", "sketch.finish", { sketch: "s" })];
    const a = replayer.profiles(replayer.replay(folded(path)).sketches.get("s")!);
    expect(replayer.profiles(replayer.replay(folded(path)).sketches.get("s")!)).toBe(a);
    const wider = [path[0]!, step("c", "sketch.circle.center", { sketch: "s", center: [0, 0], radius: 6 }), path[2]!];
    const b = replayer.profiles(replayer.replay(folded(wider)).sketches.get("s")!);
    expect(b).not.toBe(a);
    expectArea(b.profiles[0]!.area, Math.PI * 36);
  });

  // Value: protects=what a sketch determines is skipped past DETERMINED_MAX points and radii, counting circles
  // that share a point; fails_when=only points are counted (thousands of circles on the origin are read on every
  // snapshot); why_new=pre-landing review pass 2 (security);
  // seam=the Replayer; no_claim=the cost of the reading.
  it("bounds the size of what a sketch determines, circles included", () => {
    const replayer = new Replayer(kernel, solver);
    const m = emptySketch();
    rectangleTwoPoint(m, [0, 0], [10, 10]);
    expect(replayer.determined(m)).not.toBeNull();
    for (let i = 0; i < DETERMINED_MAX; i++) addCircle(m, { pos: [0, 0], ref: "origin" }, 1 + i);
    expect(m.points.length).toBeLessThan(DETERMINED_MAX); // the circles add no points
    expect(replayer.determined(m)).toBeNull();
  });

  // An extension's read tries a constraint on a copy of a sketch, changing that copy in place (Replayer.solveSketch).
  it("reads what a sketch determines from what it holds now, also when the same copy changed since", () => {
    const replayer = new Replayer(kernel, solver);
    const m = emptySketch();
    const p = addPoint(m, [10, 5]);
    expect(replayer.determined(m)!.points.has(p.id)).toBe(false);
    expect(replayer.freedoms(m)!.points.has(p.id)).toBe(true);
    addConstraint(m, { kind: "fix", point: p.id, at: [10, 5] });
    expect(replayer.solveSketch(m)).toMatchObject({ status: "ok", dof: 0 });
    expect(replayer.determined(m)!.points.has(p.id)).toBe(true);
    expect(replayer.freedoms(m)!.points.has(p.id)).toBe(false);
  });

  // Value: protects=the ellipses count toward the size of what a sketch determines (a radius each, as circles do);
  // fails_when=only circles are counted; why_new=code review of stage 1; seam=the Replayer; no_claim=none.
  it("counts the radii of ellipses in the size of what a sketch determines", () => {
    const replayer = new Replayer(kernel, solver);
    const m = emptySketch();
    const major = addPoint(m, [10, 0]);
    for (let i = 0; i < DETERMINED_MAX; i++) addEllipse(m, { pos: [0, 0], ref: "origin" }, { pos: [10, 0], ref: major.id }, 1 + i * 0.005);
    expect(m.points.length + m.curves.filter((c) => c.type === "circle").length).toBeLessThan(DETERMINED_MAX); // the ellipses add no points
    expect(replayer.determined(m)).toBeNull();
  });

  // Value: protects=which coordinates are free is skipped when its probes (up to three per undetermined point, two per
  // undetermined circle: both poses) pass FREEDOM_PROBES, though what the sketch determines is read; fails_when=freedoms counts each point once (a sketch just under the bound costs three times its solves on every
  // sketch.inspect); why_new=code review of stage 1; seam=the Replayer; no_claim=the cost of one probe.
  it("bounds the probes of which coordinates are free, three per open point", () => {
    const replayer = new Replayer(kernel, solver);
    const m = emptySketch();
    for (let i = 0; i < FREEDOM_PROBES / 3 + 1; i++) addPoint(m, [i, i]);
    expect(replayer.determined(m)).not.toBeNull();
    expect(replayer.freedoms(m)).toBeNull();
    const few = emptySketch();
    for (let i = 0; i < FREEDOM_PROBES / 3; i++) addPoint(few, [i, i]);
    expect(replayer.freedoms(few)?.points.size).toBe(FREEDOM_PROBES / 3);
  });

  // Value: protects=a solver that is only restarting (after a crash) leaves no cached "none", so
  // the next read answers, while a sketch the solver fails on is cached and not probed again; fails_when=every throw is
  // cached (sketch.inspect shows freedom "omitted" until the cache evicts the sketch); why_new=code review of stage 1;
  // seam=the Replayer over a stub solver; no_claim=the restart itself.
  it("caches no answer while the solver restarts", () => {
    const calls = { determined: 0, freedoms: 0 };
    let restarting = true;
    const stub: SketchSolver = {
      solve: (m: SketchModel) => solver.solve(m),
      determined: (m) => (calls.determined++, restarting ? (() => { throw new SolverRestarting("restarting"); })() : solver.determined!(m)),
      freedoms: (m, d) => (calls.freedoms++, solver.freedoms!(m, d)),
    };
    const replayer = new Replayer(kernel, stub);
    const m = emptySketch();
    addPoint(m, [1, 2]);
    expect(replayer.freedoms(m)).toBeNull();
    restarting = false;
    expect(replayer.freedoms(m)?.points.size).toBe(1);
    expect(calls).toEqual({ determined: 2, freedoms: 1 });
    const broken: SketchSolver = { solve: stub.solve, determined: () => (calls.determined++, (() => { throw new Error("no"); })()) };
    const other = new Replayer(kernel, broken);
    expect(other.determined(m)).toBeNull();
    expect(other.determined(m)).toBeNull();
    expect(calls.determined).toBe(3); // a failure is cached
  });

  // Value: protects=a step that failed to build is memoised like one that built, so it does not run again on every
  // later replay; fails_when=buildBody stops caching failures (a deterministically trapping fillet re-ran ~400 times
  // and corrupted the OCCT heap); why_new=pass-3 security review; seam=a counting GeometryKernel; no_claim=none.
  it("caches a failed build", () => {
    const { k, calls } = counting();
    const ops = new PilotCadOps(k, solver);
    const { extrude } = box(ops, { plane: "XY", p1: [10, 10], distance: 10, name: "Box" });
    const f = must(ops.solid.fillet({ edges: { all: extrude.feature }, radius: 50 }, meta(ops, "a fillet that cannot fit")));
    expect(f.evaluation.status).toBe("failed");
    calls.fillet = 0;
    box(ops, { plane: { origin: [100, 0, 0], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }, name: "Other" });
    expect(calls.fillet).toBe(0);
    expect(status(ops, f.feature)).toBe("failed");
  });

  it("keeps what a long path uses and trims what it no longer uses", () => {
    let extrudes = 0;
    const empty: Tessellation = { purpose: "display", positions: new Float32Array(), normals: new Float32Array(), indices: new Uint32Array(), faces: [], lines: new Float32Array(), edges: [] };
    const stub: GeometryKernel = {
      ...kernelReads(kernel),
      extrude: () => (extrudes++, { body: { __brand: "Body" }, topology: { faces: [], edges: [] } }),
      fillet: (b) => ({ body: b, topology: { faces: [], edges: [] } }),
      measure: () => ({ closed: true, volume_mm3: 0, area_mm2: 0, center_of_mass: [0, 0, 0], bbox: { min: [0, 0, 0], max: [0, 0, 0] }, faces: 0, edges: 0 }),
      topology: () => ({ faces: [], edges: [] }),
      // Only display meshes are asked for here (the runtime draws them), so the stub gives one for any purpose.
      tessellate: <P extends TessellationPurpose>() => empty as TessellationFor<P>,
    };
    const replayer = new Replayer(stub, solver);
    const step = (stepId: string, command: string, params: Record<string, unknown>): FoldedStep => ({ stepId, command, params, intent: "x" });
    const sketch = [step("s", "sketch.create", { plane: "XY" }), step("r", "sketch.rectangle.two_point", { sketch: "s", p0: [0, 0], p1: [1, 1] }), step("f", "sketch.finish", { sketch: "s" })];
    const long: FoldedStep[] = [...sketch];
    for (let i = 0; i < 230; i++) long.push(step(`e${i}`, "solid.extrude", { sketch: "s", distance: 1, name: `B${i}` }));
    const folded = (steps: FoldedStep[]): Folded => ({ steps, retracted: new Set(), resolutions: new Map() });
    expect(replayer.replay(folded(long)).bodies.size).toBe(230);
    // The rectangle (under its key, and under the key of the decision it took, which its append would record), the
    // finish and 230 extrudes: all used by this replay.
    expect(replayer.memoSize()).toBe(233);
    extrudes = 0;
    replayer.replay(folded(long));
    expect(extrudes).toBe(0); // past the bound, a second replay of the same path still hits
    replayer.replay(folded(long));
    expect(extrudes).toBe(0); // and a third: a hit marks the entry used, so eviction keeps it
    replayer.replay(folded(long.slice(0, 13))); // ten extrudes: the other 220 entries go stale
    expect(replayer.memoSize()).toBe(200);
  });
});

describe("recorded decisions", () => {
  /** The decision the latest op or amend entry of a step records. */
  const decidedOf = (ops: PilotCadOps, stepId: string) =>
    ([...ops.entries()].reverse().map((x) => x.entry).find((x) => (x.kind === "op" || x.kind === "amend") && x.stepId === stepId) as { decided?: Record<string, unknown> }).decided;

  // Value: protects=a sketch edit's entry records what it made (ids, the constraints it added, the origin tie among
  // them) and its append replays that record without solving again; the folded steps a UI reads do not carry it; a
  // log without records (written by hand, or before them) decides on every replay as before, ids in step order, and
  // hands back what it decided; fails_when=the append solves the edit a second time, the record misses a constraint,
  // or an entry without one stops replaying; why_new=TODOS P1 "Freeze replay-derived decisions"; seam=a counting
  // SketchSolver and the Replayer; no_claim=what each command records (tests/sketch.test.ts).
  it("records what a sketch edit made, replays it without a second solve, and replays an entry without one as before", () => {
    let solves = 0;
    const counting = { solve: (m: Parameters<typeof solver.solve>[0], o?: Parameters<typeof solver.solve>[1]) => (solves++, solver.solve(m, o)) };
    const ops = new PilotCadOps(kernel, counting);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    solves = 0;
    const r = must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(ops, "the outline")));
    expect(solves).toBe(1); // the dry run; the append replays its record and finds what the dry run built
    const d = decidedOf(ops, r.feature)!["sketch"] as SketchDecision;
    expect(d.points.map((q) => q.id)).toEqual(["p1", "p2", "p3", "p4"]);
    expect(d.curves.map((c) => c.id)).toEqual(["l1", "l2", "l3", "l4"]);
    expect(d.constraints.map((c) => c.kind.kind)).toEqual(["horizontal", "vertical", "horizontal", "vertical", "coincident"]);
    expect(ops.foldedSteps().some((x) => "decided" in x)).toBe(false);

    const replayer = new Replayer(kernel, solver);
    const step = (stepId: string, command: string, params: Record<string, unknown>): FoldedStep => ({ stepId, command, params, intent: "x" });
    const path = [step("s", "sketch.create", { plane: "XY" }), step("a", "sketch.rectangle.two_point", { sketch: "s", p0: [0, 0], p1: [10, 10] }), step("b", "sketch.rectangle.two_point", { sketch: "s", p0: [20, 0], p1: [30, 10] })];
    const st = replayer.replay({ steps: path, retracted: new Set(["a"]), resolutions: new Map() });
    expect(st.sketches.get("s")!.model.curves.map((c) => c.id)).toEqual(["l1", "l2", "l3", "l4"]);
    expect((st.decided.get("b")!["sketch"] as SketchDecision).curves.map((c) => c.id)).toEqual(["l1", "l2", "l3", "l4"]);
  });

  // Value: protects=an amend decides its step again and keeps what it can: a dimension moved to another line keeps its
  // id; an extrude amended in its distance keeps the region its index pick named and one amended in its picks names the
  // new region; a fillet keeps its index pick's edge role until an amend names other edges; a rebind by index records
  // the role it meant; fails_when=an amend drops a record it should keep (the pick is decided again from the changed
  // sketch) or keeps one for params it no longer fits; why_new=TODOS P1 "Freeze replay-derived decisions"; seam=none;
  // no_claim=adopting the ids of a re-run drawing (tests/sketch.test.ts).
  it("keeps or decides again what an amend touches", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(ops, "the plate")));
    must(ops.sketch.circleCenter({ center: [100, 0], radius: 5 }, meta(ops, "a disc")));
    const d = must(ops.sketch.dimension({ entities: ["l1"], value: 40 }, meta(ops, "40 wide")));
    const k = d.created!.dimensions[0]!;
    must(ops.amend(d.feature, { entities: ["l2"], value: 30 }, meta(ops, "30 tall instead")));
    expect(ops.sketches().at(-1)!.constraints.find((c) => c.id === k)!.kind).toMatchObject({ kind: "length", curve: "l2", value: 30 });
    must(ops.sketch.finish({}, meta(ops, "done")));
    const e = must(ops.solid.extrude({ distance: 5, profiles: [1], name: "Disc" }, meta(ops, "the smaller region: the disc")));
    const disc = { profiles: [{ curves: ["c1"], holes: [], beside: [["l1", "l2", "l3", "l4"]] }] }; // and the plate beside it
    expect(decidedOf(ops, e.feature)).toEqual(disc);
    must(ops.amend(e.feature, { distance: 6 }, meta(ops, "thicker")));
    expect(decidedOf(ops, e.feature)).toEqual(disc);
    const plate = must(ops.amend(e.feature, { profiles: [0] }, meta(ops, "the plate instead")));
    expect((decidedOf(ops, e.feature)!["profiles"] as { curves: string[] }[])[0]!.curves.slice().sort()).toEqual(["l1", "l2", "l3", "l4"]);
    const corner = plate.edges!.find((x) => x.role === "side:l1|side:l2")!.index;
    const f = must(ops.solid.fillet({ edges: [{ step: e.feature, index: corner }], radius: 1 }, meta(ops, "a corner by index")));
    expect(decidedOf(ops, f.feature)).toEqual({ edges: [{ step: e.feature, role: "side:l1|side:l2" }], edge_places: [{ role: "side:l1|side:l2", at: expect.any(Array), of: 1 }] });
    must(ops.amend(f.feature, { radius: 2 }, meta(ops, "rounder")));
    expect(decidedOf(ops, f.feature)).toEqual({ edges: [{ step: e.feature, role: "side:l1|side:l2" }], edge_places: [{ role: "side:l1|side:l2", at: expect.any(Array), of: 1 }] });
    must(ops.amend(f.feature, { edges: [{ step: e.feature, role: "side:l2|side:l3" }] }, meta(ops, "the next corner, by role")));
    expect(decidedOf(ops, f.feature)).toEqual({ edge_places: [{ role: "side:l2|side:l3", at: expect.any(Array), of: 1 }] });

    // Moved onto another sketch, an extrude's index pick is decided there (curve ids restart per sketch).
    const o = new PilotCadOps(kernel, solver);
    const s1 = must(o.sketch.create({ plane: "XY" }, meta(o, "s1")));
    must(o.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(o, "a plate")));
    must(o.sketch.finish({}, meta(o, "done 1")));
    const s2 = must(o.sketch.create({ plane: "XY" }, meta(o, "s2")));
    must(o.sketch.rectangleTwoPoint({ p0: [100, 0], p1: [110, 10] }, meta(o, "a small square, l1..l4 too")));
    must(o.sketch.circleCenter({ center: [200, 0], radius: 30 }, meta(o, "a large disc")));
    must(o.sketch.finish({}, meta(o, "done 2")));
    const ex = must(o.solid.extrude({ sketch: s1.feature, distance: 1, profiles: [0], name: "X" }, meta(o, "the largest region of s1")));
    must(o.amend(ex.feature, { sketch: s2.feature }, meta(o, "the largest region of s2 instead")));
    expectClose(o.getState().bodies[0]!.measures.volume_mm3, Math.PI * 900, 1e-6); // the disc, not the old record's l1..l4

    const rb = new PilotCadOps(kernel, solver);
    const a = box(rb, { plane: "XY", distance: 20, name: "A" }).extrude;
    must(rb.solid.fillet({ edges: [{ step: a.feature, role: CORNER }], radius: 2 }, meta(rb, "round A")));
    must(rb.retract(a.feature, meta(rb, "drop A")));
    const a2 = must(rb.solid.extrude({ distance: 20, name: "A" }, meta(rb, "A again")));
    const index = a2.edges!.find((x) => x.role === CORNER)!.index;
    must(rb.resolve(rb.getState().conflicts[0]!.conflictKey, { rebind: { step: a2.feature, index } }, meta(rb, "the same corner, by index")));
    expect(rb.entries().map((x) => x.entry).find((x) => x.kind === "resolution")).toMatchObject({ choice: { rebind: { step: a2.feature, index } }, decided: { rebind: { step: a2.feature, role: CORNER } } });
  });

  // Value: protects=an amend previewed first (the inline dimension editor and the edit dialogs preview every amend) still
  // records what it decided when it lands: its trial hits the preview's memo entry and must hand the decision back, so
  // a later amend of an earlier step does not decide the amended step again (R2 is not tied to R1's corner moved under
  // it); fails_when=the memo-hit branch of the sketch-edit replay stops reporting the decision it stored (the amend then
  // lands without `decided` and R2 re-ties by position on every replay); why_new=only an amend without a preview was
  // tested, and dropping that branch passed the whole suite; seam=none; no_claim=the preview's own result.
  it("records the decision of an amend that was previewed first", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    const r1 = must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [10, 10] }, meta(ops, "R1")));
    const r2 = must(ops.sketch.rectangleTwoPoint({ p0: [20, 20], p1: [30, 30] }, meta(ops, "R2, apart from R1")));
    must(ops.preview((m) => ops.amend(r2.feature, { p0: [25, 25], p1: [35, 35] }, m)));
    must(ops.amend(r2.feature, { p0: [25, 25], p1: [35, 35] }, meta(ops, "R2 moved, as previewed")));
    const d = decidedOf(ops, r2.feature)?.["sketch"] as SketchDecision | undefined;
    expect(d?.curves.map((c) => c.id)).toEqual(["l5", "l6", "l7", "l8"]);
    // R1's corner moved onto R2's first corner: R2 keeps what it recorded and gains no tie.
    must(ops.amend(r1.feature, { p1: [25, 25] }, meta(ops, "R1 up to R2's corner")));
    const ties = ops.sketches().at(-1)!.constraints.filter((c) => c.kind.kind === "coincident").map((c) => c.kind);
    expect(ties).toEqual([{ kind: "coincident", a: "origin", b: "p1" }]);
  });

  // Value: protects=the fold applies a resolution's recorded role, not its index: a fillet rebound by index to an edge of
  // a body whose edges later reorder (a puck drawn in its sketch is retracted) keeps rounding the edge it meant, the 40 mm
  // bottom edge of l1, not the 30 mm edge that takes its index; fails_when=DocumentLog.fold reads `choice` instead of
  // `decided ?? choice` (the fillet silently moves to another edge); why_new=the resolve test checks only the entry,
  // and the sketch test's retract keeps every index; seam=none; no_claim=the edge order itself.
  it("keeps a rebind by index on its edge when the producer's edges reorder", () => {
    const rb = new PilotCadOps(kernel, solver);
    must(rb.sketch.create({ plane: "XY" }, meta(rb, "s1")));
    must(rb.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(rb, "outline 1")));
    must(rb.sketch.finish({}, meta(rb, "done 1")));
    const e1 = must(rb.solid.extrude({ distance: 10, name: "A" }, meta(rb, "A")));
    const fa = must(rb.solid.fillet({ edges: [{ step: e1.feature, role: CORNER }], radius: 2 }, meta(rb, "round A")));
    must(rb.sketch.create({ plane: "XY" }, meta(rb, "s2")));
    const puck = must(rb.sketch.circleCenter({ center: [200, 0], radius: 5 }, meta(rb, "a puck")));
    must(rb.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(rb, "outline 2")));
    must(rb.sketch.finish({}, meta(rb, "done 2")));
    must(rb.retract(e1.feature, meta(rb, "drop A")));
    const e2 = must(rb.solid.extrude({ distance: 10, name: "A" }, meta(rb, "A from s2, with the puck")));
    const index = e2.edges!.find((x) => x.role === "bottom|side:l1")!.index;
    must(rb.resolve(rb.getState().conflicts[0]!.conflictKey, { rebind: { step: e2.feature, index } }, meta(rb, "the l1 bottom edge, by index")));
    must(rb.retract(puck.feature, meta(rb, "no puck")));
    const edges = rb.getState().steps.find((s) => s.stepId === e2.feature)!.topology!.edges;
    expect(edges.find((x) => x.index === index)!.role).not.toBe("bottom|side:l1"); // the index now names another edge
    expect(status(rb, fa.feature)).toBe("ok");
    const v = rb.getState().bodies.find((b) => b.name === "A")!.measures.volume_mm3!;
    expect(Math.abs(v - (40 * 30 * 10 - (1 - Math.PI / 4) * 4 * 40))).toBeLessThanOrEqual(1e-6 * v);
  });

  // Value: protects=a dimension placed with if_redundant: "driven" that drove when it landed and that an amend of an
  // earlier step makes determined is replayed from its record as a driven reference (drivenDecision): the step stays ok
  // under its own id and stops driving; fails_when=the replay applies the record as driving (the reference
  // over-constrains or is refused as determined) or decides it again (a new id); why_new=no test replayed a recorded
  // dimension into the if_redundant branch; seam=none; no_claim=a determined dimension whose recorded value disagrees.
  it("turns a recorded if_redundant dimension driven when an earlier amend determines it", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [20, 10] }, meta(ops, "outline")));
    const a = must(ops.sketch.dimension({ entities: ["l2"], value: 10 }, meta(ops, "10 tall")));
    const b = must(ops.sketch.dimension({ entities: ["l3"], if_redundant: "driven" }, meta(ops, "the top, a reference once determined")));
    const k = b.created!.dimensions[0]!;
    const top = () => ops.sketches().at(-1)!.constraints.find((c) => c.id === k);
    expect(top()).toMatchObject({ kind: { kind: "length", curve: "l3" }, driven: false }); // nothing sized the width yet
    must(ops.amend(a.feature, { entities: ["l1"], value: 20 }, meta(ops, "20 wide instead")));
    expect(status(ops, b.feature)).toBe("ok");
    expect(top()).toMatchObject({ kind: { kind: "length", curve: "l3" }, driven: true });
    expect((top()!.kind as { value: number }).value).toBeCloseTo(20, 9);
  });

  // Value: protects=a recorded if_redundant dimension with no value of its own, driven once an earlier amend determines
  // it, follows a later value edit of the dimension that determines it, as the reference it asked to be; one with a typed
  // value fails instead, as a conflicting typed value is refused when it lands; fails_when=the record's measured value is
  // applied as driving and the reference fails "over-constrain", or a typed value silently goes driven; why_new=/ship
  // re-run review D1 item 1 (the testing specialist's open decision); seam=none; no_claim=a value amend of the reference.
  it("follows its determining dimension with a recorded if_redundant reference, and fails a typed one", () => {
    for (const typed of [false, true]) {
      const ops = new PilotCadOps(kernel, solver);
      must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
      must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [20, 10] }, meta(ops, "outline")));
      const a = must(ops.sketch.dimension({ entities: ["l2"], value: 10 }, meta(ops, "10 tall")));
      const b = must(ops.sketch.dimension({ entities: ["l3"], if_redundant: "driven", ...(typed ? { value: 20 } : {}) }, meta(ops, "the top")));
      must(ops.amend(a.feature, { entities: ["l1"], value: 20 }, meta(ops, "20 wide instead")));
      must(ops.amend(a.feature, { value: 30 }, meta(ops, "30 wide")));
      const top = ops.sketches().at(-1)!.constraints.find((c) => c.id === b.created!.dimensions[0]);
      expect(status(ops, b.feature)).toBe(typed ? "failed" : "ok");
      if (!typed) {
        expect(top).toMatchObject({ driven: true });
        expect((top!.kind as { value: number }).value).toBeCloseTo(30, 9);
      }
    }
  });

  // Value: protects=a value amend of a dimension placed driven (if_redundant when it landed determined) is refused, as the
  // typed call with that value is; fails_when=amendDecision writes the value into the recorded reference and the amend
  // lands "ok" changing nothing (the params then claim 50 on a 20 mm reference); why_new=/ship re-run review D1 item 3;
  // seam=none; no_claim=the UI (it does not offer to edit a driven dimension).
  it("refuses a value amend of a dimension that went driven", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [20, 10] }, meta(ops, "outline")));
    must(ops.sketch.dimension({ entities: ["l1"], value: 20 }, meta(ops, "20 wide")));
    const b = must(ops.sketch.dimension({ entities: ["l3"], if_redundant: "driven" }, meta(ops, "the top, already determined")));
    expect(ops.sketches().at(-1)!.constraints.find((c) => c.id === b.created!.dimensions[0])).toMatchObject({ driven: true });
    refused(ops.amend(b.feature, { value: 50 }, meta(ops, "50 on a reference")), "BadParams");
  });

  // Value: protects=QA ISSUE-001: a recorded fix pins the points its params name where they are when it replays, under the
  // ids it recorded, so an earlier dimension edit lands and the fix still holds; a point another fix held when it landed is
  // fixed too once that fix is retracted; fails_when=the fix replays the positions it pinned when it landed (the step fails
  // and its fixes drop, or an earlier amend is undone at the fixed corner) or only the points it fixed then; why_new=/ship
  // re-run QA and review D1 item 2; seam=none; no_claim=unfixing (it records nothing).
  it("replays a fix on the points it names, where they are now", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [10, 10] }, meta(ops, "outline")));
    const w = must(ops.sketch.dimension({ entities: ["l1"], value: 20, scale_sketch: true }, meta(ops, "20 wide")));
    const fx = must(ops.sketch.constraintFix({ entity: "l2" }, meta(ops, "fix the right side")));
    must(ops.amend(w.feature, { value: 30 }, meta(ops, "30 wide")));
    expect(status(ops, fx.feature)).toBe("ok");
    const v = ops.sketches().at(-1)!;
    expect(v.constraints.filter((c) => c.kind.kind === "fix").map((c) => c.id)).toEqual(fx.created!.constraints);
    expectClose(v.points.find((q) => q.id === "p2")!.pos, [30, 0], 1e-9);

    const o = new PilotCadOps(kernel, solver);
    must(o.sketch.create({ plane: "XY" }, meta(o, "a sketch")));
    must(o.sketch.rectangleTwoPoint({ p0: [5, 5], p1: [15, 15] }, meta(o, "outline, off the origin")));
    const first = must(o.sketch.constraintFix({ entity: "l1.start" }, meta(o, "pin a corner")));
    const both = must(o.sketch.constraintFix({ entity: "l1" }, meta(o, "pin the base")));
    expect(both.created!.constraints).toHaveLength(1); // its start was pinned already
    must(o.retract(first.feature, meta(o, "unpin the corner")));
    expect(status(o, both.feature)).toBe("ok");
    const fixes = o.sketches().at(-1)!.constraints.filter((c) => c.kind.kind === "fix");
    expect(fixes.map((c) => [c.id, (c.kind as { point: string }).point]).sort()).toEqual([[both.created!.constraints[0], "p2"], ["p1.fix", "p1"]].sort());
  });

  // Value: protects=a dimensioned shape replayed from its record fails when an earlier amend determines one of its typed
  // values otherwise, as drawDimensioned refuses it when it lands, and the sketch still solves and finishes; fails_when=the
  // step lands "ok" with the whole sketch unsolved and sketch.finish then fails; why_new=/ship re-run review D1 item 4;
  // seam=none; no_claim=a typed value that went driven when it landed (a reference never conflicts).
  it("fails a recorded dimensioned shape whose typed value an earlier amend now determines otherwise", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [20, 10] }, meta(ops, "A")));
    const d = must(ops.sketch.dimension({ entities: ["l1"], value: 20 }, meta(ops, "A 20 wide")));
    const b = must(ops.sketch.drawDimensioned({ command: "sketch.rectangle.two_point", params: { p0: [20, 0], p1: [30, 10] }, dimensions: { height: 10 } }, meta(ops, "B on A's right side, 10 tall")));
    must(ops.amend(d.feature, { entities: ["l2"], value: 15 }, meta(ops, "A 15 tall instead")));
    expect(status(ops, b.feature)).toBe("failed");
    expect(ops.sketches().at(-1)!.report.status).toBe("ok");
    expect(must(ops.sketch.finish({}, meta(ops, "done"))).evaluation.status).toBe("ok");
  });

  // Value: protects=a step decided afresh mints above a floor that is part of its memo key, and a step without a record
  // mints above the ids recorded before it only: the same amend after an undo and a new op takes no id that op holds, and a
  // log whose earlier step has no record replays the later step's record on the ids that step named; fails_when=the memo
  // returns the old amend's decision (the new op fails "sketch id l3.end is taken"), or the unrecorded rectangle mints
  // past the later dimension's ids (it fails "no sketch curve l1"); why_new=/ship re-run Red Team (reproduced) and the
  // replay-determinism finding, D1 item 7; seam=the Replayer for the hand-written log; no_claim=a hand-written amend.
  it("mints above the ids an undone amend's memo did not know, and replays a log recorded step by step", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    const s1 = must(ops.sketch.line({ points: [[0, 0], [10, 0]] }, meta(ops, "a line")));
    const pts: [number, number][] = [[0, 0], [10, 0], [10, 10]];
    must(ops.amend(s1.feature, { points: pts }, meta(ops, "two segments")));
    must(ops.undo(meta(ops, "undo")));
    const s2 = must(ops.sketch.line({ points: [[20, 0], [30, 5], [40, 20]] }, meta(ops, "another polyline")));
    must(ops.amend(s1.feature, { points: pts }, meta(ops, "two segments again")));
    expect(status(ops, s2.feature)).toBe("ok");

    const o = new PilotCadOps(kernel, solver);
    must(o.sketch.create({ plane: "XY" }, meta(o, "a sketch")));
    must(o.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [20, 10] }, meta(o, "outline")));
    must(o.sketch.dimension({ entities: ["l1"], value: 25 }, meta(o, "25 wide")));
    const ops2 = o.entries().map((x) => x.entry).filter((e) => e.kind === "op") as { stepId: string; command: string; params: Record<string, unknown>; intent: string; decided?: Record<string, unknown> }[];
    const steps: FoldedStep[] = ops2.map((e) => ({ stepId: e.stepId, command: e.command, params: e.params, intent: e.intent, ...(e.command === "sketch.dimension" ? { decided: e.decided! } : {}) }));
    const st = new Replayer(kernel, solver).replay({ steps, retracted: new Set(), resolutions: new Map() });
    expect(st.steps.map((x) => x.status)).toEqual(["ok", "ok", "ok"]);
    expect(st.sketches.get(steps[0]!.stepId)!.model.curves.map((c) => c.id)).toEqual(["l1", "l2", "l3", "l4"]);
  });

  // Value: protects=QA ISSUE-002's core part: an amend that sends an extrude's index picks back unchanged keeps the region
  // they recorded, and the folded steps hand the recorded region to an edit dialog; fails_when=the amend decides the pick
  // again from the current area order (B, 120000 mm³, instead of A, 14400 mm³) or `picks` is missing; why_new=/ship re-run
  // QA and Red Team, D1 item 8; seam=none; no_claim=the dialog itself (tests/ui.test.ts).
  it("keeps an extrude's recorded region when an amend sends its picks back unchanged", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(ops, "A 40x30")));
    const b = must(ops.sketch.rectangleTwoPoint({ p0: [100, 0], p1: [110, 10] }, meta(ops, "B 10x10")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const e = must(ops.solid.extrude({ distance: 10, profiles: [0], name: "X" }, meta(ops, "the largest region (A)")));
    must(ops.amend(b.feature, { p1: [200, 100] }, meta(ops, "B grows past A")));
    const picks = ops.foldedSteps().find((x) => x.stepId === e.feature)!.picks as { curves: string[] }[];
    expect(picks.map((x) => [...x.curves].sort())).toEqual([["l1", "l2", "l3", "l4"]]);
    must(ops.amend(e.feature, { distance: 12, profiles: [0] }, meta(ops, "thicker, the same pick")));
    expectClose(ops.getState().bodies[0]!.measures.volume_mm3, 40 * 30 * 12, 1e-6);
  });

  // Value: protects=a constraint a step made from what the user picked (an H/V alignment's midpoint, an on-curve snap) on an
  // entity that is gone fails the step, while a tie (incidental) still goes with what it held, and so does what a line
  // inferred (a perpendicular to the line it was drawn on from); fails_when=the step lands "ok" with a stray free point
  // where the midpoint was (the midpoint constraint dropped like a tie), or the inferred perpendicular is recorded as
  // picked and the line drawn on from a retracted line fails with it (sketch.line's draw() leaves `inferred` out of
  // `incidental`); why_new=/ship re-run Red Team, D1 item 9; the inferred case added by the /ship coverage audit (dropping
  // it from `incidental` passed the whole suite); seam=none; no_claim=a record written before `incidental` (every
  // constraint but the primary goes) and an inferred tangent (the same list as the perpendicular).
  it("fails a step whose picked entity is gone, while a tie goes with what it held", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    must(ops.sketch.point({ point: [5, 3] }, meta(ops, "a point")));
    const line = must(ops.sketch.line({ points: [[50, 0], [60, 10]] }, meta(ops, "a slant")));
    const hv = must(ops.sketch.constraintHorizontalVertical({ points: [{ midpoint: "l1" }, "p1"], mode: "horizontal" }, meta(ops, "the slant's midpoint level with the point")));
    const snap = must(ops.sketch.line({ points: ["on:l1:55,5", [70, 20]] }, meta(ops, "a line from the slant")));
    const tied = must(ops.sketch.line({ points: [[60, 10], [80, 10]] }, meta(ops, "a line from the slant's end")));
    must(ops.retract(line.feature, meta(ops, "no slant")));
    expect([status(ops, hv.feature), status(ops, snap.feature), status(ops, tied.feature)]).toEqual(["failed", "failed", "ok"]);
    expect(ops.sketches().at(-1)!.points.map((q) => q.id)).toEqual(["origin", "p1", "l3.start", "l3.end"]);

    // A line drawn on square from another line's end infers a perpendicular to it; the shared end is a point of its own
    // (p1), so the second line outlives the first, and the perpendicular goes with the line it was inferred from.
    const o = new PilotCadOps(kernel, solver);
    must(o.sketch.create({ plane: "XY" }, meta(o, "a sketch")));
    must(o.sketch.point({ point: [10, 0] }, meta(o, "a corner point")));
    const first = must(o.sketch.line({ points: [[0, -10], "p1"] }, meta(o, "a slant up to the corner")));
    const square = must(o.sketch.line({ points: ["p1", [0, 10]], infer: true }, meta(o, "on from the corner, square to the slant")));
    expect(o.sketches().at(-1)!.constraints.filter((c) => square.created!.constraints.includes(c.id)).map((c) => c.kind)).toEqual([{ kind: "perpendicular", a: "l1", b: "l2" }]);
    must(o.retract(first.feature, meta(o, "no slant")));
    expect(status(o, square.feature)).toBe("ok");
    const v = o.sketches().at(-1)!;
    expect(v.curves.map((c) => c.id)).toEqual(["l2"]);
    expect(v.constraints.some((c) => c.kind.kind === "perpendicular")).toBe(false);
  });

  // Value: protects=a log written by hand with an id counter out of range (2^53, Infinity, not a number, a key that is no
  // prefix) fails the step that recorded it instead of hanging the worker, the steps after it still mint ids, fresh()
  // refuses to count past the safe integers, and a resolution's recorded decision of the wrong shape is ignored for its
  // choice; fails_when=minting loops forever on the second id (the replay never returns) or a primitive `decided` reaches
  // the replay; why_new=/ship re-run security specialist, D1 item 10; seam=the Replayer and DocumentLog; no_claim=a log
  // loader (none exists yet).
  it("fails a recorded id counter out of range instead of looping", () => {
    const m = emptySketch();
    m.counters["p"] = 2 ** 53;
    expect(() => addPoint(m, [0, 0])).toThrow(RangeError);
    const step = (stepId: string, command: string, params: Record<string, unknown>, decided?: Record<string, unknown>): FoldedStep => ({ stepId, command, params, intent: "x", ...(decided ? { decided } : {}) });
    const replayer = new Replayer(kernel, solver);
    for (const counters of [{ p: 2 ** 53 }, { p: JSON.parse("1e999") as number }, { p: "x" }, JSON.parse('{"__proto__": 1}') as Record<string, unknown>]) {
      const bad = { sketch: { points: [{ id: "p1", pos: [1, 1], fixed: false }], curves: [], constraints: [], counters, strict: false } };
      const path = [step("s", "sketch.create", { plane: "XY" }), step("a", "sketch.point", { sketch: "s", point: [1, 1] }, bad), step("b", "sketch.point", { sketch: "s", point: [2, 2] }), step("c", "sketch.point", { sketch: "s", point: [3, 3] })];
      const st = replayer.replay({ steps: path, retracted: new Set(), resolutions: new Map() });
      expect(st.steps.map((x) => x.status)).toEqual(["ok", "failed", "ok", "ok"]);
    }
    const log = new DocumentLog();
    log.append({ kind: "resolution", conflictKey: "k", choice: { retract: true }, decided: 5 as never, intent: "x", operationId: "o", at: "" });
    expect(log.fold().resolutions.get("k")).toEqual({ retract: true });
  });
});

describe("amends of a step's own picks and values (D3)", () => {
  const status = (ops: PilotCadOps, stepId: string) => ops.getState().steps.find((s) => s.stepId === stepId)!.status;
  /** A sketch with a puck and a 40 x 30 outline, extruded 10 mm into X (both regions): retracting the puck reorders X's edges. */
  const puckAndPlate = () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    const puck = must(ops.sketch.circleCenter({ center: [200, 0], radius: 5 }, meta(ops, "a puck")));
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(ops, "R")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const x = must(ops.solid.extrude({ distance: 10, name: "X" }, meta(ops, "both regions")));
    return { ops, puck, x, bottom: x.edges!.find((e) => e.role === "bottom|side:l1")!.index };
  };
  const removed = (ops: PilotCadOps, plate: number) => plate - ops.getState().bodies[0]!.measures.volume_mm3!;
  const round = (r: number, length: number) => (1 - Math.PI / 4) * r * r * length;

  // Value: protects=QA ISSUE-001: a fillet settled by a rebind (by role or by index) takes an amend that sends its edges
  // back unchanged with a new radius, as Edit Fillet does, and keeps rounding the rebound edge; fails_when=amendError
  // checks the unchanged edges against the current state and refuses UnresolvedReference on the retracted producer;
  // why_new=/ship re-run QA and state machines (rebind × amend_self), D3 item 1; seam=none; no_claim=an amend naming
  // other edges (the resolution then no longer matches).
  it("amends a rebound fillet whose edges are sent back unchanged", () => {
    for (const by of ["role", "index"] as const) {
      const ops = new PilotCadOps(kernel, solver);
      const a = box(ops, { distance: 10, name: "A" }).extrude;
      const f = must(ops.solid.fillet({ edges: [{ step: a.feature, role: CORNER }], radius: 2 }, meta(ops, "round A")));
      must(ops.retract(a.feature, meta(ops, "drop A")));
      const a2 = must(ops.solid.extrude({ distance: 10, name: "A" }, meta(ops, "A again")));
      const rebind = by === "role" ? { step: a2.feature, role: CORNER } : { step: a2.feature, index: a2.edges!.find((e) => e.role === CORNER)!.index };
      must(ops.resolve(ops.getState().conflicts[0]!.conflictKey, { rebind }, meta(ops, "the same corner")));
      const edges = ops.foldedSteps().find((s) => s.stepId === f.feature)!.params["edges"];
      must(ops.amend(f.feature, { edges, radius: 3 }, meta(ops, "rounder, from the dialog")));
      expect(status(ops, f.feature)).toBe("ok");
      expectClose(removed(ops, 40 * 30 * 10), round(3, 10), 1e-4);
    }
  });

  // Value: protects=QA ISSUE-002: an amended step decides afresh above every id recorded on its sketch, also when it had no
  // record of its own (an unfix amended into a fix), so a later step's recorded ids stay its own; fails_when=the amended
  // unfix mints above the earlier steps' ids only and takes the later dimension's k5 (it fails "sketch id k5 is
  // taken"); why_new=/ship re-run QA and state machines (unfix × amend_self), D3 item 2; seam=none; no_claim=an amend
  // that records a decision (it replays from it).
  it("mints an amended unfix's new fixes above the ids later steps recorded", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    must(ops.sketch.rectangleTwoPoint({ p0: [5, 5], p1: [25, 15] }, meta(ops, "R off the origin")));
    const u = must(ops.sketch.constraintFix({ entity: "l2", fixed: false }, meta(ops, "unfix the right side (nothing fixed)")));
    const d = must(ops.sketch.dimension({ entities: ["l1"], value: 20 }, meta(ops, "20 wide")));
    must(ops.amend(u.feature, { fixed: true }, meta(ops, "fix it after all")));
    expect([status(ops, u.feature), status(ops, d.feature)]).toEqual(["ok", "ok"]);
    const ids = ops.sketches().at(-1)!.constraints.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  // Value: protects=QA ISSUE-003: a new typed value of a dimensioned shape is a value edit: the shape keeps its ids, its
  // ties to what it was drawn onto (moved by an earlier amend) and its other values, and only the edited dimension
  // changes; a typed value that went driven when the shape landed is a reference, so a new value for it is refused;
  // fails_when=the amend re-runs the draw at the click positions (the ties to A's corners drop and B jumps back), or a
  // driven role takes a value; why_new=/ship re-run Red Team (reproduced), D3 items 3 and 5; seam=none; no_claim=a
  // changed sweep or new roles (decided afresh).
  it("edits a dimensioned shape's typed value without dropping its ties", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [20, 10] }, meta(ops, "A")));
    const d = must(ops.sketch.dimension({ entities: ["l1"], value: 20 }, meta(ops, "A 20 wide")));
    const b = must(ops.sketch.drawDimensioned({ command: "sketch.rectangle.two_point", params: { p0: [20, 0], p1: [30, 10] }, dimensions: { width: 10 } }, meta(ops, "B on A's right side, 10 wide")));
    const ties = () => ops.sketches().at(-1)!.constraints.filter((c) => c.kind.kind === "coincident").map((c) => c.id);
    const before = ties();
    must(ops.amend(d.feature, { value: 25 }, meta(ops, "A 25 wide")));
    must(ops.amend(b.feature, { dimensions: { width: 12 } }, meta(ops, "B 12 wide")));
    expect(ties()).toEqual(before);
    const v = ops.sketches().at(-1)!;
    const x = (id: string) => v.points.find((q) => q.id === id)!.pos[0];
    const bl = v.curves.find((c) => c.id === b.created!.curves[0]) as { start: string; end: string };
    expectClose([x(bl.start), x(bl.end)], [25, 37], 1e-6);

    const o = new PilotCadOps(kernel, solver);
    must(o.sketch.create({ plane: "XY" }, meta(o, "a sketch")));
    must(o.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [20, 10] }, meta(o, "A")));
    must(o.sketch.dimension({ entities: ["l2"], value: 10 }, meta(o, "A 10 tall")));
    const h = must(o.sketch.drawDimensioned({ command: "sketch.rectangle.two_point", params: { p0: [20, 0], p1: [30, 10] }, dimensions: { width: 10, height: 10 } }, meta(o, "B on A's side: its height is A's")));
    const no = refused(o.amend(h.feature, { dimensions: { width: 10, height: 12 } }, meta(o, "B 12 tall")), "BadParams");
    expect(no.what).toContain("reference");
    must(o.amend(h.feature, { dimensions: { width: 14, height: 10 } }, meta(o, "B 14 wide")));
  });

  // Value: protects=QA ISSUE-004: an amend of a fillet's edges keeps the edge each pick it already had recorded and decides
  // only new picks, and an amend that sends its index picks back unchanged keeps the record, both after the producer's
  // edges reorder; fails_when=amendDecision re-reads every index in the current order (the kept 40 mm pick moves to a 30
  // mm edge: 60.09 instead of 68.67 mm³ removed), or tests `edges in params` instead of a change; why_new=/ship re-run QA,
  // testing and state machines (fillet_index × amend_self), D3 item 4; seam=none; no_claim=the dialog (tests/ui.test.ts).
  it("keeps the edges a fillet's kept index picks recorded when its edges are amended after a reorder", () => {
    const one = puckAndPlate();
    const f = must(one.ops.solid.fillet({ edges: [{ step: one.x.feature, index: one.bottom }], radius: 2 }, meta(one.ops, "the 40 mm bottom edge by index")));
    must(one.ops.retract(one.puck.feature, meta(one.ops, "no puck: the index now names another edge")));
    must(one.ops.amend(f.feature, { edges: [{ step: one.x.feature, index: one.bottom }], radius: 3 }, meta(one.ops, "rounder, the same pick")));
    expectClose(removed(one.ops, 40 * 30 * 10), round(3, 40), 1e-4);
    must(one.ops.amend(f.feature, { edges: [{ step: one.x.feature, index: one.bottom }, { step: one.x.feature, role: "side:l1|top" }], radius: 2 }, meta(one.ops, "and the top edge")));
    expectClose(removed(one.ops, 40 * 30 * 10), 2 * round(2, 40), 1e-4);
  });

  // Value: protects=QA ISSUE-005: a value amend of a dimension placed driven is refused, as for one that went driven, and
  // the same amend making it driving lands; fails_when=the amend lands "ok" as a no-op (the params claim 50 on a 20 mm
  // reference); why_new=/ship re-run QA and state machines (dimension_driven_typed × amend_self), D3 item 5; seam=none;
  // no_claim=the UI (it does not offer to edit a driven dimension).
  it("refuses a value amend of a typed driven dimension unless it makes it driving", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [20, 10] }, meta(ops, "R")));
    const k = must(ops.sketch.dimension({ entities: ["l1"], driven: true }, meta(ops, "a reference")));
    refused(ops.amend(k.feature, { value: 50 }, meta(ops, "50 on a reference")), "BadParams");
    must(ops.amend(k.feature, { value: 30, driven: false }, meta(ops, "30, driving")));
    const c = ops.sketches().at(-1)!.constraints.find((x) => x.id === k.created!.dimensions[0])!;
    expect(c.driven).toBe(false);
    expectClose((c.kind as { value: number }).value, 30, 1e-9);
    // Removing the reference flag (null) makes it driving too.
    const k2 = must(ops.sketch.dimension({ entities: ["l2"], driven: true }, meta(ops, "another reference")));
    must(ops.amend(k2.feature, { value: 12, driven: null }, meta(ops, "12, the reference flag removed")));
    const c2 = ops.sketches().at(-1)!.constraints.find((x) => x.id === k2.created!.dimensions[0])!;
    expect(c2.driven).toBe(false);
    expectClose((c2.kind as { value: number }).value, 12, 1e-9);
  });

  // Value: protects=a log written by hand cannot break replay through a resolution or a recorded constraint: a resolution
  // whose choice has another shape leaves its conflict open, a recorded constraint of an unknown kind or a fix without a
  // position fails the step that recorded it (not every later solve), and picks of another shape never reach an edit
  // dialog; fails_when=a primitive choice throws out of replay(), the unknown kind lands and the sketch never solves
  // again, or a null pick crashes Edit Feature; why_new=/ship re-run security specialist, D3 items 10–12; seam=the
  // Replayer, DocumentLog and recordedPicks; no_claim=a log loader (none exists yet).
  it("keeps hand-written resolutions, constraints and picks of another shape out of replay and the dialogs", () => {
    const step = (stepId: string, command: string, params: Record<string, unknown>, decided?: Record<string, unknown>): FoldedStep => ({ stepId, command, params, intent: "x", ...(decided ? { decided } : {}) });
    for (const choice of ["oops", 7, { rebind: null }, { rebind: { step: 5 } }]) {
      const log = new DocumentLog();
      log.append({ kind: "resolution", conflictKey: "F:E:r1", choice: choice as never, intent: "x", operationId: "o", at: "" });
      expect(log.fold().resolutions.size).toBe(0);
    }
    const replayer = new Replayer(kernel, solver);
    for (const kind of [{ kind: "bogus" }, { kind: "fix", point: "p1", at: null }]) {
      const bad = { sketch: { points: [{ id: "p1", pos: [1, 1], fixed: false }], curves: [], constraints: [{ id: "k1", kind, driven: false }], counters: { p: 1, k: 1 }, strict: false } };
      const st = replayer.replay({ steps: [step("s", "sketch.create", { plane: "XY" }), step("a", "sketch.point", { sketch: "s", point: [1, 1] }, bad), step("b", "sketch.point", { sketch: "s", point: [2, 2] }), step("f", "sketch.finish", { sketch: "s" })], retracted: new Set(), resolutions: new Map() });
      expect(st.steps.map((x) => x.status)).toEqual(["ok", "failed", "ok", "ok"]);
    }
    expect(recordedPicks(step("e", "solid.extrude", {}, { profiles: [null] }))).toBeUndefined();
    expect(recordedPicks(step("e", "solid.extrude", {}, { profiles: [{ curves: ["l1", "l2"] }] }))).toEqual([{ curves: ["l1", "l2"] }]);
    expect(recordedPicks(step("f", "solid.fillet", { edges: [{ step: "x", index: 1 }] }, { edges: [{ step: "x", role: "a" }, { step: "x", role: "b" }] }))).toBeUndefined();
  });

  // Value: protects=the id floor costs one walk per sketch and replay: steps without a record (construction switches,
  // deletes, unfixes) read the earlier steps' records from it instead of walking them again, and edits that mint nothing
  // take no floor; fails_when=floorOf walks every earlier step for each unrecorded step (O(steps²) per replay, memo hits
  // included: 73 ms at 2,000 steps); why_new=/ship re-run performance specialist, D3 item 14; seam=FoldedStep getters
  // counting reads at the Replayer; no_claim=wall-clock time.
  it("reads each recorded decision a bounded number of times per replay", () => {
    const N = 400;
    let reads = 0;
    const counted = (s: FoldedStep): FoldedStep => {
      const decided = s.decided;
      return Object.defineProperty({ ...s }, "decided", { get: () => (reads++, decided), enumerable: true });
    };
    const steps: FoldedStep[] = [{ stepId: "s", command: "sketch.create", params: { plane: "XY" }, intent: "x" }];
    for (let i = 0; i < N; i++) steps.push(counted({ stepId: `t${i}`, command: "sketch.construction", params: { sketch: "s", curves: ["l1"] }, intent: "x" }));
    const folded: Folded = { steps, retracted: new Set(), resolutions: new Map() };
    const replayer = new Replayer(kernel, solver);
    replayer.replay(folded);
    reads = 0;
    replayer.replay(folded);
    expect(reads).toBeLessThan(4 * N);
  });
});

describe("amends that resend, reorder or keep what a step had (third pass)", () => {
  const status = (ops: PilotCadOps, stepId: string) => ops.getState().steps.find((s) => s.stepId === stepId)!.status;
  const sketchOps = () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    return ops;
  };
  const spans = (ops: PilotCadOps) => {
    const pts = ops.sketches().at(-1)!.points.filter((p) => p.id !== "origin");
    return [0, 1].map((i) => Math.max(...pts.map((p) => p.pos[i]!)) - Math.min(...pts.map((p) => p.pos[i]!)));
  };
  /** A puck and a 40 x 30 outline extruded into X; retracting the puck reorders X's edges. */
  const puckAndPlate = () => {
    const ops = sketchOps();
    const puck = must(ops.sketch.circleCenter({ center: [200, 0], radius: 5 }, meta(ops, "a puck")));
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(ops, "R")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const x = must(ops.solid.extrude({ distance: 10, name: "X" }, meta(ops, "both regions")));
    return { ops, puck, x, index: (role: string) => x.edges!.find((e) => e.role === role)!.index };
  };
  const round = (r: number, length: number) => (1 - Math.PI / 4) * r * r * length;

  // Value: protects=QA ISSUE-001 (repeat 2): a dimensioned shape's typed values stay paired with the dimensions they
  // placed after an amend sends the roles in another key order (the record pairs them in typed order), for driving and
  // driven roles alike; fails_when=dimensionedRoles pairs by the amend's key order (a new width lands on the height: 10 x
  // 14 instead of 14 x 6, and the driving width is refused as the reference); why_new=/ship re-run 2 testing,
  // maintainability and state machines (reproduced); seam=none; no_claim=new roles (decided afresh).
  it("pairs a dimensioned shape's typed values with their dimensions after an amend reorders the roles", () => {
    const ops = sketchOps();
    const b = must(ops.sketch.drawDimensioned({ command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [10, 5] }, dimensions: { width: 10, height: 5 } }, meta(ops, "B 10 x 5")));
    must(ops.amend(b.feature, { dimensions: { height: 6, width: 10 } }, meta(ops, "6 tall, the roles in another order")));
    must(ops.amend(b.feature, { dimensions: { height: 6, width: 14 } }, meta(ops, "14 wide")));
    expectClose(spans(ops), [14, 6], 1e-6);

    const o = sketchOps();
    must(o.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [20, 10] }, meta(o, "A")));
    must(o.sketch.dimension({ entities: ["l2"], value: 10 }, meta(o, "A 10 tall")));
    const h = must(o.sketch.drawDimensioned({ command: "sketch.rectangle.two_point", params: { p0: [20, 0], p1: [30, 10] }, dimensions: { width: 10, height: 10 } }, meta(o, "B: its height is A's")));
    must(o.amend(h.feature, { dimensions: { height: 10, width: 14 } }, meta(o, "B 14 wide, the roles in another order")));
    must(o.amend(h.feature, { dimensions: { height: 10, width: 16 } }, meta(o, "B 16 wide")));
    refused(o.amend(h.feature, { dimensions: { height: 12, width: 16 } }, meta(o, "a value for the reference")), "BadParams");
  });

  // Value: protects=QA ISSUE-002 (repeat 2): keys an amend sends back unchanged change nothing, so a value amend that
  // resends a dimension's entities and scale_sketch keeps its recorded scale factor, and one that resends a dimensioned
  // shape's command and params keeps its ties; fails_when=the value edit requires params to hold only the value (the
  // sketch scales again: p3 at (30, 30); B drops its ties and jumps back); why_new=/ship re-run 2 state machines
  // (reproduced); seam=none; no_claim=a changed key (decided afresh).
  it("keeps what a step recorded when an amend resends its unchanged keys", () => {
    const ops = sketchOps();
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [10, 10] }, meta(ops, "R")));
    const w = must(ops.sketch.dimension({ entities: ["l1"], value: 20, scale_sketch: true }, meta(ops, "20 wide, scales")));
    const cur = ops.foldedSteps().find((s) => s.stepId === w.feature)!.params;
    must(ops.amend(w.feature, { ...cur, value: 30 }, meta(ops, "30 wide, every key resent")));
    expectClose(ops.sketches().at(-1)!.points.find((p) => p.id === "p3")!.pos, [30, 20], 1e-9);

    const o = sketchOps();
    must(o.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [20, 10] }, meta(o, "A")));
    const d = must(o.sketch.dimension({ entities: ["l1"], value: 20 }, meta(o, "A 20 wide")));
    const b = must(o.sketch.drawDimensioned({ command: "sketch.rectangle.two_point", params: { p0: [20, 0], p1: [30, 10] }, dimensions: { width: 10 } }, meta(o, "B on A's side")));
    const ties = () => o.sketches().at(-1)!.constraints.filter((c) => c.kind.kind === "coincident").map((c) => c.id);
    const before = ties();
    must(o.amend(d.feature, { value: 25 }, meta(o, "A 25 wide")));
    const bp = o.foldedSteps().find((s) => s.stepId === b.feature)!.params;
    must(o.amend(b.feature, { command: bp["command"], params: bp["params"], dimensions: { width: 12 } }, meta(o, "B 12 wide, full params")));
    expect(ties()).toEqual(before);
  });

  // Value: protects=a key an amend sends with the value it already has, or with its default while absent, changes
  // nothing: a reference's params sent back with its label moved land and it stays a reference, and a first dimension's
  // value amend that says driven: false (the default) keeps its scale factor; fails_when=referenceValueError refuses any
  // value on a reference, even its own ("/value must be absent"), or changed() reads driven: false as a change (the
  // sketch scales again: p3 at (30, 30)); why_new=/ship review state machines (both reproduced by QA); seam=none;
  // no_claim=the other defaults (scale_sketch, type, connect, construction, closed, infer, extent, direction: one table).
  it("reads a key resent unchanged, or sent with its default, as no change", () => {
    const ops = sketchOps();
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [20, 10] }, meta(ops, "R")));
    const k = must(ops.sketch.dimension({ entities: ["l1"], driven: true, value: 20 }, meta(ops, "a reference")));
    const cur = ops.foldedSteps().find((s) => s.stepId === k.feature)!.params;
    must(ops.amend(k.feature, { ...cur, text_at: [10, -8] }, meta(ops, "its label moved, every key resent")));
    expect(ops.sketches().at(-1)!.constraints.find((c) => c.id === k.created!.dimensions[0])!.driven).toBe(true);

    const o = sketchOps();
    must(o.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [10, 10] }, meta(o, "R")));
    const w = must(o.sketch.dimension({ entities: ["l1"], value: 20, scale_sketch: true }, meta(o, "20 wide, scales")));
    must(o.amend(w.feature, { value: 30, driven: false }, meta(o, "30 wide, driving said out loud")));
    expectClose(o.sketches().at(-1)!.points.find((p) => p.id === "p3")!.pos, [30, 20], 1e-9);
  });

  // Value: protects=QA ISSUE-003 (repeat 2): a fillet's kept picks are checked by what they mean (the edge an index pick
  // recorded, or the edge a rebind names), so the edge a kept index names now can be added, the kept edge again by role is
  // refused as a repeat, a kept index past the edge count still takes a new edge, and a rebound fillet takes an edge of its
  // rebound body (shown in Edit Fillet by the rebound edge); fails_when=amendError resolves kept picks in the current order
  // ("each edge once", UnresolvedReference) or on the retracted producer ("edges of one body"); why_new=/ship re-run 2 state
  // machines (reproduced); seam=none; no_claim=the dialog's drawing.
  it("checks a fillet's kept picks by the edges they mean", () => {
    const one = puckAndPlate();
    const bottom = one.index("bottom|side:l1");
    const f = must(one.ops.solid.fillet({ edges: [{ step: one.x.feature, index: bottom }], radius: 2 }, meta(one.ops, "the l1 bottom edge by index")));
    must(one.ops.retract(one.puck.feature, meta(one.ops, "no puck")));
    const now = one.ops.getState().steps.find((s) => s.stepId === one.x.feature)!.topology!.edges.find((e) => e.index === bottom)!.role;
    must(one.ops.amend(f.feature, { edges: [{ step: one.x.feature, index: bottom }, { step: one.x.feature, role: now }] }, meta(one.ops, "and the edge the index names now")));
    expect([status(one.ops, f.feature), one.ops.foldedSteps().find((s) => s.stepId === f.feature)!.picks]).toEqual(["ok", [{ step: one.x.feature, role: "bottom|side:l1" }, { step: one.x.feature, role: now }]]);
    refused(one.ops.amend(f.feature, { edges: [{ step: one.x.feature, index: bottom }, { step: one.x.feature, role: "bottom|side:l1" }] }, meta(one.ops, "the kept edge again by role")), "BadParams");

    // Kept picks sent in another order keep their recorded edges, in the new order.
    const three = puckAndPlate();
    const first = { step: three.x.feature, index: three.index("bottom|side:l1") }, second = { step: three.x.feature, index: three.index("side:l1|top") };
    const g2 = must(three.ops.solid.fillet({ edges: [first, second], radius: 2 }, meta(three.ops, "two edges by index")));
    must(three.ops.retract(three.puck.feature, meta(three.ops, "no puck")));
    must(three.ops.amend(g2.feature, { edges: [second, first] }, meta(three.ops, "the other order")));
    expect(three.ops.foldedSteps().find((s) => s.stepId === g2.feature)!.picks).toEqual([{ step: three.x.feature, role: "side:l1|top" }, { step: three.x.feature, role: "bottom|side:l1" }]);

    const two = puckAndPlate();
    const last = Math.max(...two.x.edges!.map((e) => e.index));
    const lastRole = two.x.edges!.find((e) => e.index === last)!.role;
    const g = must(two.ops.solid.fillet({ edges: [{ step: two.x.feature, index: last }], radius: 1 }, meta(two.ops, "the last edge by index")));
    must(two.ops.retract(two.puck.feature, meta(two.ops, "no puck: fewer edges")));
    if (two.ops.getState().steps.find((s) => s.stepId === two.x.feature)!.topology!.edges.some((e) => e.index === last)) throw new Error("the index should be past the edge count now");
    const other = two.ops.getState().steps.find((s) => s.stepId === two.x.feature)!.topology!.edges.find((e) => e.role !== lastRole && e.role.includes("top"))!.role;
    must(two.ops.amend(g.feature, { edges: [{ step: two.x.feature, index: last }, { step: two.x.feature, role: other }] }, meta(two.ops, "and another edge")));
    expect(status(two.ops, g.feature)).toBe("ok");

    const ops = new PilotCadOps(kernel, solver);
    const a = box(ops, { distance: 10, name: "A" }).extrude;
    const h = must(ops.solid.fillet({ edges: [{ step: a.feature, role: CORNER }], radius: 2 }, meta(ops, "round A")));
    must(ops.retract(a.feature, meta(ops, "drop A")));
    const a2 = must(ops.solid.extrude({ distance: 10, name: "A" }, meta(ops, "A again")));
    must(ops.resolve(ops.getState().conflicts[0]!.conflictKey, { rebind: { step: a2.feature, role: CORNER } }, meta(ops, "the same corner")));
    expect(ops.foldedSteps().find((s) => s.stepId === h.feature)!.picks).toEqual([{ step: a2.feature, role: CORNER }]);
    must(ops.amend(h.feature, { edges: [{ step: a.feature, role: CORNER }, { step: a2.feature, role: "side:l1|top" }] }, meta(ops, "and the top edge")));
    expect(status(ops, h.feature)).toBe("ok");
  });

  // Value: protects=QA ISSUE-004 (repeat 2): an amend may not remove the value a fix or a construction switch took (the
  // step would toggle again), and a fix that toggles (a log written by hand) records nothing, so the session and a fresh
  // replay of the log agree; fails_when=`fixed: null` re-runs the fix as a toggle that unfixes while its record replays as
  // a fix (the session shows 0 fixes, a fresh replay 1); why_new=/ship re-run 2 Red Team (reproduced); seam=a fresh
  // DocumentLog and Replayer over the session's entries; no_claim=a log loader.
  it("keeps the value a toggle took, and replays a log as the session showed it", () => {
    const ops = sketchOps();
    must(ops.sketch.line({ points: [[0, 0], [10, 0]] }, meta(ops, "a line")));
    must(ops.sketch.constraintFix({ entity: "l1.start" }, meta(ops, "pin its start")));
    const f2 = must(ops.sketch.constraintFix({ entity: "l1.end" }, meta(ops, "pin its end")));
    refused(ops.amend(f2.feature, { entity: "l1.start", fixed: null }, meta(ops, "a toggle again")), "BadParams");
    const c = must(ops.sketch.construction({ curves: ["l1"] }, meta(ops, "construction")));
    refused(ops.amend(c.feature, { value: null }, meta(ops, "a toggle again")), "BadParams");
    must(ops.amend(f2.feature, { entity: "l1.start" }, meta(ops, "the start instead (already pinned)")));
    const log = new DocumentLog();
    for (const e of ops.entries()) log.append(e.entry);
    const fresh = [...new Replayer(kernel, solver).replay(log.fold()).sketches.values()][0]!;
    const fixes = (cs: readonly { kind: { kind: string } }[]) => cs.filter((k) => k.kind.kind === "fix").length;
    expect(fixes(fresh.model.constraints)).toBe(fixes(ops.sketches()[0]!.constraints));

    const step = (stepId: string, command: string, params: Record<string, unknown>): FoldedStep => ({ stepId, command, params, intent: "x" });
    const st = new Replayer(kernel, solver).replay({ steps: [step("s", "sketch.create", { plane: "XY" }), step("l", "sketch.line", { sketch: "s", points: [[0, 0], [10, 0]] }), step("t", "sketch.constraint.fix", { sketch: "s", entity: "l1" })], retracted: new Set(), resolutions: new Map() });
    expect(st.decided.has("t")).toBe(false);
  });

  // Value: protects=a hand-written resolution with extra keys stays out of the fold, and an amend of a step whose
  // hand-written record has another shape (no constraints, a null or kind-less constraint, incidental not a list) is
  // decided afresh and lands: the re-run ignores the malformed record instead of adopting ids from it; fails_when={retract:
  // true, rebind: null} throws out of replay through producersOf, {retract: false, rebind} folds as a rebind and replays
  // as a retract, the amend paths dereference a malformed record, or the re-run reads it as its prior (the amend is
  // refused with a raw TypeError); why_new=/ship re-run 2 security and maintainability (reproduced), the outcome rows
  // and shapes from /ship's review; seam=PilotCadOps' private log, filled as a log loader would; no_claim=a log loader.
  it("keeps malformed hand-written resolutions and records from breaking replay and amends", () => {
    for (const choice of [{ retract: true, rebind: null }, { retract: false, rebind: { step: "e2", role: "r" } }, { rebind: { step: "e", role: "r", index: 1 } }]) {
      const log = new DocumentLog();
      log.append({ kind: "op", stepId: "f1", command: "solid.fillet", params: { edges: [{ step: "e1", role: "r" }], radius: 1 }, intent: "x", operationId: "o1", at: "" });
      log.append({ kind: "resolution", conflictKey: "f1:e1:r", choice: choice as never, intent: "x", operationId: "o2", at: "" });
      const folded = log.fold();
      expect(folded.resolutions.size).toBe(0);
      expect(() => new Replayer(kernel, solver).replay(folded)).not.toThrow();
    }
    const shapes = [
      { points: [] },
      { points: [], curves: [], constraints: [null] },
      { points: [], curves: [], constraints: [{ id: "k1" }], primary: "k1" },
      { points: [], curves: [], constraints: [{ id: "k1", kind: null }], primary: "k1" },
      { points: [], curves: [], constraints: [{ id: "k1", kind: { kind: "length", curve: "l1", value: 10 } }], primary: "k1", incidental: 5 },
    ];
    for (const sketch of shapes) {
      const ops = new PilotCadOps(kernel, solver);
      const o = ops as unknown as { log: DocumentLog; folded: Folded; state: unknown; replayer: Replayer };
      const at = { intent: "x", at: "" };
      o.log.append({ kind: "op", stepId: "s", command: "sketch.create", params: { plane: "XY" }, operationId: "h1", ...at });
      o.log.append({ kind: "op", stepId: "l", command: "sketch.line", params: { sketch: "s", points: [[0, 0], [10, 0]] }, operationId: "h2", ...at });
      o.log.append({ kind: "op", stepId: "k", command: "sketch.dimension", params: { sketch: "s", entities: ["l1"] }, decided: { sketch }, operationId: "h3", ...at });
      o.log.append({ kind: "op", stepId: "d", command: "sketch.draw.dimensioned", params: { sketch: "s", command: "sketch.line", params: { points: [[0, 5], [10, 5]] }, dimensions: { length: 10 } }, decided: { sketch }, operationId: "h4", ...at });
      o.folded = o.log.fold();
      o.state = o.replayer.replay(o.folded);
      expect(ops.foldedSteps().map((x) => x.stepId)).toEqual(["s", "l", "k", "d"]);
      const k = ops.amend("k", { value: 20 }, meta(ops, "20"));
      expect(k.ok, JSON.stringify(sketch)).toBe(true);
      const d = ops.amend("d", { dimensions: { length: 12 } }, meta(ops, "12"));
      expect(d.ok, JSON.stringify(sketch)).toBe(true);
    }
  });

  // Value: protects=a dimensioned shape's amend that is not a pure value edit lands as the typed call would: a vanishing
  // width is refused, an amend that moves the shape and changes a value moves it, a removed role drops its dimension, a
  // changed sweep re-places the arc's end; fails_when=one of the value edit's guards goes and such an amend lands "ok" on
  // the recorded geometry; why_new=/ship re-run 2 testing (each guard's mutant survived); seam=none; no_claim=angles.
  it("decides afresh a dimensioned shape's amend that is not a pure value edit", () => {
    const plate = () => {
      const ops = sketchOps();
      const b = must(ops.sketch.drawDimensioned({ command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [10, 5] }, dimensions: { width: 10, height: 5 } }, meta(ops, "B 10 x 5")));
      return { ops, b };
    };
    for (const w of [0, 1e-12]) {
      const { ops, b } = plate();
      expect(ops.amend(b.feature, { dimensions: { width: w, height: 5 } }, meta(ops, "flat")).ok).toBe(false);
    }
    const moved = plate();
    must(moved.ops.amend(moved.b.feature, { params: { p0: [100, 100], p1: [110, 105] }, dimensions: { width: 12, height: 5 } }, meta(moved.ops, "moved, 12 wide")));
    expect(Math.min(...moved.ops.sketches().at(-1)!.points.filter((p) => p.id !== "origin").map((p) => p.pos[0]))).toBeGreaterThan(90);
    const fewer = plate();
    must(fewer.ops.amend(fewer.b.feature, { dimensions: { width: 12 } }, meta(fewer.ops, "only the width")));
    expect(fewer.ops.sketches().at(-1)!.constraints.filter((c) => isDimension(c.kind))).toHaveLength(1);
    const ops = sketchOps();
    const a = must(ops.sketch.drawDimensioned({ command: "sketch.arc.center_point", params: { center: [0, 0], start: [10, 0], end: [0, 10] }, dimensions: { radius: 10, sweep: 90 } }, meta(ops, "a quarter")));
    must(ops.amend(a.feature, { dimensions: { radius: 10, sweep: 180 } }, meta(ops, "a half")));
    expectClose(ops.sketches().at(-1)!.points.find((p) => p.id === "a1.end")!.pos, [-10, 0], 1e-6);
  });

  // Value: protects=an orphaned fillet takes a radius amend with its edges sent back (as Edit Fillet sends them) and keeps
  // its conflict open until it is resolved, which then builds the new radius; fails_when=the resent edges are refused, or
  // the amend settles the conflict; why_new=/ship re-run 2 state machines (a636a3f..5712d61 changed this from a refusal);
  // seam=none; no_claim=other edges.
  it("takes a radius amend of an orphaned fillet whose edges are sent back and keeps its conflict open", () => {
    const { ops, fillet, second, key } = orphaned("role");
    const edges = ops.foldedSteps().find((s) => s.stepId === fillet.feature)!.params["edges"];
    must(ops.amend(fillet.feature, { edges, radius: 3 }, meta(ops, "rounder, from the dialog")));
    expect([status(ops, fillet.feature), ops.getState().conflicts.map((c) => c.conflictKey)]).toEqual(["conflict", [key]]);
    must(ops.resolve(key, { rebind: rebindOf("role", second) }, meta(ops, "onto the new extrude")));
    expect(status(ops, fillet.feature)).toBe("ok");
    expectClose(40 * 30 * 20 - ops.getState().bodies[0]!.measures.volume_mm3!, round(3, 20), 1e-4);
  });

  // Value: protects=the id floor's per-sketch walk for minting steps without a record of their own (points written by hand
  // without decisions): each reads the earlier records from one walk, not a walk of its own; fails_when=floorOf walks the
  // earlier steps for each unrecorded minting step (O(steps²) reads: about 81,000 for 400 points); why_new=/ship re-run 2
  // testing and maintainability (the first read-count test exercised only steps that mint nothing); seam=FoldedStep getters
  // counting reads at the Replayer; no_claim=wall-clock time.
  it("reads the records once per replay for minting steps without a record", () => {
    const N = 400;
    let reads = 0;
    const counted = (s: FoldedStep): FoldedStep => {
      const decided = s.decided;
      return Object.defineProperty({ ...s }, "decided", { get: () => (reads++, decided), enumerable: true });
    };
    const steps: FoldedStep[] = [{ stepId: "s", command: "sketch.create", params: { plane: "XY" }, intent: "x" }];
    for (let i = 0; i < N; i++) steps.push(counted({ stepId: `p${i}`, command: "sketch.point", params: { sketch: "s", point: [i, i] }, intent: "x" }));
    const folded: Folded = { steps, retracted: new Set(), resolutions: new Map() };
    const replayer = new Replayer(kernel, solver);
    replayer.replay(folded);
    reads = 0;
    replayer.replay(folded);
    expect(reads).toBeLessThan(6 * N);
  });
});

describe("later steps when an earlier step is amended or retracted", () => {
  /** A sketch with the 20 x 10 outline R (l1..l4) and the later step `add` makes; then R amended to 30 x 15 or retracted. */
  const after = (change: "amend" | "retract", add: (ops: PilotCadOps) => OpResult) => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    const r = must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [20, 10] }, meta(ops, "R")));
    const step = add(ops);
    must(change === "amend" ? ops.amend(r.feature, { p1: [30, 15] }, meta(ops, "R 30 x 15")) : ops.retract(r.feature, meta(ops, "no R")));
    return { ops, step, v: ops.sketches().at(-1)!, status: status(ops, step.feature) };
  };
  type View = ReturnType<typeof after>["v"];
  const at = (v: View, id: string) => v.points.find((q) => q.id === id)!.pos;
  const lengthOf = (v: View, l: string) => {
    const c = v.curves.find((x) => x.id === l) as { start: string; end: string };
    return Math.hypot(at(v, c.end)[0] - at(v, c.start)[0], at(v, c.end)[1] - at(v, c.start)[1]);
  };
  const fixes = (v: View) => v.constraints.filter((c) => c.kind.kind === "fix").map((c) => (c.kind as { point: string }).point);
  const dimension = (o: PilotCadOps) => must(o.sketch.dimension({ entities: ["l1"], value: 25 }, meta(o, "25 wide")));
  const driven = (o: PilotCadOps) => must(o.sketch.dimension({ entities: ["l1"], driven: true }, meta(o, "a reference")));
  const fix = (o: PilotCadOps) => must(o.sketch.constraintFix({ entity: "l2" }, meta(o, "pin the right side")));
  const unfix = (o: PilotCadOps) => (fix(o), must(o.sketch.constraintFix({ entity: "l2", fixed: false }, meta(o, "unpin it"))));
  const construction = (o: PilotCadOps) => must(o.sketch.construction({ curves: ["l1"], value: true }, meta(o, "the base is construction")));
  const remove = (o: PilotCadOps) => must(o.sketch.delete({ entities: ["l2"] }, meta(o, "no right side")));
  const extrude = (o: PilotCadOps) => (must(o.sketch.finish({}, meta(o, "done"))), must(o.solid.extrude({ distance: 5, profiles: [{ curves: ["l1", "l2", "l3", "l4"] }], name: "X" }, meta(o, "R by its curves"))));
  const rounded = (v: number, r: number, h: number) => v - (1 - Math.PI / 4) * r * r * h;
  const rows: [string, () => void][] = [
    ["a dimension holds its kind and value on its entities, and fails once they are gone", () => {
      const a = after("amend", dimension);
      expect(a.status).toBe("ok");
      expect(a.v.constraints.find((c) => c.id === a.step.created!.dimensions[0])!.kind).toMatchObject({ kind: "length", curve: "l1", value: 25 });
      expect(lengthOf(a.v, "l1")).toBeCloseTo(25, 6);
      expect(after("retract", dimension).status).toBe("failed");
    }],
    ["a reference stays one under its id and follows the geometry, and fails once its entity is gone", () => {
      const a = after("amend", driven);
      expect(a.status).toBe("ok");
      const k = a.v.constraints.find((c) => c.id === a.step.created!.dimensions[0])!;
      expect(k).toMatchObject({ driven: true, kind: { kind: "length", curve: "l1" } });
      expect((k.kind as { value: number }).value).toBeCloseTo(30, 9);
      expect(after("retract", driven).status).toBe("failed");
    }],
    ["a fix pins its points where the earlier change put them, and fails once they are gone", () => {
      const a = after("amend", fix);
      expect(a.status).toBe("ok");
      expect(fixes(a.v).sort()).toEqual(["p2", "p3"]);
      expectClose([...at(a.v, "p2"), ...at(a.v, "p3")], [30, 0, 30, 15], 1e-9);
      expect(after("retract", fix).status).toBe("failed");
    }],
    ["an unfix removes the fixes on its points if any are there, and fails once they are gone", () => {
      const a = after("amend", unfix);
      expect([a.status, fixes(a.v)]).toEqual(["ok", []]);
      expect(after("retract", unfix).status).toBe("failed");
      const ops = new PilotCadOps(kernel, solver);
      must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
      must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [20, 10] }, meta(ops, "R")));
      const f = fix(ops);
      const u = must(ops.sketch.constraintFix({ entity: "l2", fixed: false }, meta(ops, "unpin it")));
      must(ops.retract(f.feature, meta(ops, "no pin to remove")));
      expect([status(ops, u.feature), fixes(ops.sketches().at(-1)!)]).toEqual(["ok", []]);
    }],
    ["a construction switch switches the curves it names, and fails once they are gone", () => {
      const a = after("amend", construction);
      expect([a.status, a.v.curves.find((c) => c.id === "l1")!.construction, a.v.profiles.length]).toEqual(["ok", true, 0]);
      expect(after("retract", construction).status).toBe("failed");
    }],
    ["a delete deletes the ids it names, and fails once they are gone", () => {
      const a = after("amend", remove);
      expect([a.status, a.v.curves.map((c) => c.id)]).toEqual(["ok", ["l1", "l3", "l4"]]);
      expect(after("retract", remove).status).toBe("failed");
    }],
    ["an extrude by curves builds the region they bound after the change, and fails when they bound none", () => {
      const a = after("amend", extrude);
      expect(a.status).toBe("ok");
      expectClose(a.ops.getState().bodies[0]!.measures.volume_mm3, 30 * 15 * 5, 1e-6);
      expect(after("retract", extrude).status).toBe("failed");
    }],
    ["a fillet by index rounds the edge it recorded after the producer is resized or its edges reorder", () => {
      for (const change of ["amend", "retract"] as const) {
        const ops = new PilotCadOps(kernel, solver);
        must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
        const puck = must(ops.sketch.circleCenter({ center: [200, 0], radius: 5 }, meta(ops, "a puck")));
        const r = must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(ops, "R")));
        must(ops.sketch.finish({}, meta(ops, "done")));
        const x = must(ops.solid.extrude({ distance: 10, name: "X" }, meta(ops, "both regions")));
        const f = must(ops.solid.fillet({ edges: [{ step: x.feature, index: x.edges!.find((e) => e.role === CORNER)!.index }], radius: 2 }, meta(ops, "a corner by index")));
        must(change === "amend" ? ops.amend(r.feature, { p1: [50, 30] }, meta(ops, "R wider")) : ops.retract(puck.feature, meta(ops, "no puck")));
        expect(status(ops, f.feature)).toBe("ok");
        const plate = change === "amend" ? 50 * 30 * 10 : 40 * 30 * 10;
        expectClose(ops.getState().bodies[0]!.measures.volume_mm3, rounded(plate, 2, 10) + (change === "amend" ? Math.PI * 25 * 10 : 0), 1e-4);
      }
    }],
    ["a fillet rebound by role keeps the role after its new producer is amended or loses an earlier region", () => {
      for (const change of ["amend", "retract"] as const) {
        const ops = new PilotCadOps(kernel, solver);
        must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
        const puck = must(ops.sketch.circleCenter({ center: [200, 0], radius: 5 }, meta(ops, "a puck")));
        must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(ops, "R")));
        must(ops.sketch.finish({}, meta(ops, "done")));
        const a = must(ops.solid.extrude({ distance: 10, name: "A" }, meta(ops, "A")));
        const f = must(ops.solid.fillet({ edges: [{ step: a.feature, role: CORNER }], radius: 2 }, meta(ops, "round A")));
        must(ops.retract(a.feature, meta(ops, "drop A")));
        const a2 = must(ops.solid.extrude({ distance: 10, name: "A" }, meta(ops, "A again")));
        must(ops.resolve(ops.getState().conflicts[0]!.conflictKey, { rebind: { step: a2.feature, role: CORNER } }, meta(ops, "the same corner")));
        must(change === "amend" ? ops.amend(a2.feature, { distance: 30 }, meta(ops, "taller")) : ops.retract(puck.feature, meta(ops, "no puck")));
        expect(status(ops, f.feature)).toBe("ok");
        const h = change === "amend" ? 30 : 10;
        expectClose(ops.getState().bodies[0]!.measures.volume_mm3, rounded(40 * 30 * h, 2, h) + (change === "amend" ? Math.PI * 25 * h : 0), 1e-4);
      }
    }],
  ];
  // Value: protects=the state matrix's core cells for steps after a changed one: each recorded decision kind (a dimension,
  // a reference, a fix, an unfix, a construction switch, a delete, an extrude by curves, a fillet by index, a fillet rebound
  // by role) lands as its row promises when an earlier step is amended or retracted: it holds what it recorded where that
  // still fits, follows the geometry where it records none, and fails when what it names is gone; fails_when=a later step
  // re-decides, keeps stale positions or lands "ok" on what is gone; why_new=/ship re-run review D1 item 11 (state
  // machines: untested cells); seam=none; no_claim=amends of the step itself (tests/sketch.test.ts "amend and retract of
  // each sketch edit kind").
  for (const [name, row] of rows) it(name, row);
});

describe("a step's own amend, resolutions and previews: the remaining core cells", () => {
  const status = (ops: PilotCadOps, stepId: string) => ops.getState().steps.find((s) => s.stepId === stepId)!.status;
  const sketchOps = () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    return ops;
  };
  const view = (ops: PilotCadOps) => ops.sketches().at(-1)!;
  const fixes = (ops: PilotCadOps) => view(ops).constraints.filter((c) => c.kind.kind === "fix").map((c) => [c.id, (c.kind as { point: string }).point] as const);
  const decidedOf = (ops: PilotCadOps, stepId: string) =>
    ([...ops.entries()].reverse().map((x) => x.entry).find((x) => (x.kind === "op" || x.kind === "amend") && x.stepId === stepId) as { decided?: Record<string, unknown> }).decided;
  /** A box A with a fillet on its corner, A retracted and built again, and the fillet's conflict settled by `choice`. */
  const settled = (choice: (a2: OpResult) => Parameters<PilotCadOps["resolve"]>[1]) => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    const puck = must(ops.sketch.circleCenter({ center: [200, 0], radius: 5 }, meta(ops, "a puck")));
    const r = must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(ops, "R")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const a = must(ops.solid.extrude({ distance: 10, name: "A" }, meta(ops, "A")));
    const f = must(ops.solid.fillet({ edges: [{ step: a.feature, role: CORNER }], radius: 2 }, meta(ops, "round A")));
    must(ops.retract(a.feature, meta(ops, "drop A")));
    const a2 = must(ops.solid.extrude({ distance: 10, name: "A" }, meta(ops, "A again")));
    must(ops.resolve(ops.getState().conflicts[0]!.conflictKey, choice(a2), meta(ops, "settle it")));
    return { ops, puck, r, f, a2 };
  };
  const rows: [string, () => void][] = [
    ["a constraint amended onto another line keeps its id", () => {
      const ops = sketchOps();
      for (const y of [0, 5, 10]) must(ops.sketch.line({ points: [[0, y], [10, y + 1 + y / 5]] }, meta(ops, `a line at ${y}`)));
      const c = must(ops.sketch.constraintParallel({ a: "l1", b: "l2" }, meta(ops, "l2 parallel to l1")));
      const k = c.created!.constraints[0]!;
      must(ops.amend(c.feature, { b: "l3" }, meta(ops, "l3 instead")));
      expect(view(ops).constraints.find((x) => x.id === k)!.kind).toMatchObject({ kind: "parallel", a: "l1", b: "l3" });
    }],
    ["a fix amended onto another side keeps the id of a point it held, and an unfix acts on what it now names", () => {
      const ops = sketchOps();
      must(ops.sketch.rectangleTwoPoint({ p0: [5, 5], p1: [25, 15] }, meta(ops, "R off the origin")));
      const f = must(ops.sketch.constraintFix({ entity: "l1" }, meta(ops, "pin the base")));
      const held = fixes(ops).find(([, q]) => q === "p2")![0];
      must(ops.amend(f.feature, { entity: "l2" }, meta(ops, "pin the right side instead")));
      expect(fixes(ops).map(([, q]) => q).sort()).toEqual(["p2", "p3"]);
      expect(fixes(ops).find(([, q]) => q === "p2")![0]).toBe(held);
      const u = must(ops.sketch.constraintFix({ entity: "l2", fixed: false }, meta(ops, "unpin it")));
      must(ops.amend(u.feature, { entity: "l4" }, meta(ops, "unpin the left side instead")));
      expect(fixes(ops).map(([, q]) => q).sort()).toEqual(["p2", "p3"]);
    }],
    ["a fix taken back by an amend and given again keeps its ids", () => {
      const ops = sketchOps();
      must(ops.sketch.rectangleTwoPoint({ p0: [5, 5], p1: [25, 15] }, meta(ops, "R off the origin")));
      const f = must(ops.sketch.constraintFix({ entity: "l2", fixed: true }, meta(ops, "pin the right side")));
      const ids = fixes(ops).map(([id]) => id).sort();
      must(ops.amend(f.feature, { fixed: false }, meta(ops, "not after all")));
      expect(fixes(ops)).toEqual([]);
      must(ops.amend(f.feature, { fixed: true }, meta(ops, "pinned again")));
      expect(fixes(ops).map(([id]) => id).sort()).toEqual(ids);
    }],
    ["a snapped drawing amended keeps its snap's id, and a later dimension on it still holds", () => {
      const ops = sketchOps();
      must(ops.sketch.line({ points: [[0, 0], [20, 0]] }, meta(ops, "a base")));
      const s = must(ops.sketch.line({ points: ["mid:l1", [10, 10]] }, meta(ops, "up from its midpoint")));
      const mid = view(ops).constraints.find((c) => c.kind.kind === "midpoint")!.id;
      const d = must(ops.sketch.dimension({ entities: ["l2"], value: 12 }, meta(ops, "12 long")));
      must(ops.amend(s.feature, { points: ["mid:l1", [10, 15]] }, meta(ops, "steeper")));
      expect(view(ops).constraints.find((c) => c.kind.kind === "midpoint")!.id).toBe(mid);
      expect(status(ops, d.feature)).toBe("ok");
    }],
    // The /ship coverage audit's row: adoptIds renames the re-run's incidental list with its constraints; without that the
    // amended record keeps no tie incidental (passed the whole suite) and R2 fails when R1 goes.
    ["a tied drawing amended keeps its tie incidental: it loses only the tie when what it was tied to goes", () => {
      const ops = sketchOps();
      const pt = must(ops.sketch.point({ point: [10, 10] }, meta(ops, "a point")));
      must(ops.sketch.constraintFix({ entity: "p1" }, meta(ops, "held")));
      const r2 = must(ops.sketch.rectangleTwoPoint({ p0: [10, 10], p1: [20, 20] }, meta(ops, "R on the held point")));
      const tie = view(ops).constraints.find((c) => c.kind.kind === "coincident" && r2.created!.constraints.includes(c.id))!;
      expect(tie.kind).toEqual({ kind: "coincident", a: "p1", b: "p2" });
      must(ops.amend(r2.feature, { p1: [25, 25] }, meta(ops, "R larger, still on the point")));
      expect(view(ops).constraints.find((c) => c.kind.kind === "coincident" && c.id === tie.id)?.kind).toEqual(tie.kind); // the re-run's tie took its id back
      must(ops.retract(pt.feature, meta(ops, "no p1")));
      expect(status(ops, r2.feature)).toBe("ok");
      expect(view(ops).curves.map((c) => c.id)).toEqual(["l1", "l2", "l3", "l4"]);
      expect(view(ops).constraints.some((c) => c.kind.kind === "coincident")).toBe(false);
    }],
    // Value: protects=a drawing merged into a point an earlier step made (upstream #20489) replays the merge from its
    // record: an amend re-runs it under the ids it gave (the merged point's included), and when the point it joined goes
    // the drawing keeps a point of its own there, in its place among the step's points; fails_when=decisionOf drops
    // `merged` (R2 fails: its line names R1's corner), unmerged() misses a curve (a line on a point that is gone), or
    // adoptIds lets the merged point take a fresh id (its id moves on the amend); seam=none.
    ["a drawing merged into an earlier corner keeps its own point when that corner goes", () => {
      const ops = sketchOps();
      const r1 = must(ops.sketch.rectangleTwoPoint({ p0: [2, 2], p1: [10, 10] }, meta(ops, "R1, clear of the origin")));
      const r2 = must(ops.sketch.rectangleTwoPoint({ p0: [10, 10], p1: [20, 20] }, meta(ops, "R2 on R1's corner")));
      // R2's first corner, p5, merged into R1's p3: R2's lines run from p3, and no Coincident ties them.
      expect(view(ops).points.map((q) => q.id)).toEqual(["origin", "p1", "p2", "p3", "p4", "p6", "p7", "p8"]);
      expect(view(ops).curves.filter((c) => r2.created!.curves.includes(c.id)).map((c) => c.type === "line" && [c.start, c.end])).toEqual([["p3", "p6"], ["p6", "p7"], ["p7", "p8"], ["p8", "p3"]]);
      expect(view(ops).constraints.some((c) => c.kind.kind === "coincident")).toBe(false);
      expect(decidedOf(ops, r2.feature)).toMatchObject({ sketch: { merged: [{ point: "p5", index: 0, into: "p3", pos: [10, 10], curves: ["l5", "l8"], constraints: [] }] } });
      must(ops.amend(r2.feature, { p1: [25, 25] }, meta(ops, "R2 larger, still on the corner")));
      expect(decidedOf(ops, r2.feature)).toMatchObject({ sketch: { merged: [{ point: "p5", into: "p3" }] } });
      must(ops.retract(r1.feature, meta(ops, "no R1")));
      expect(status(ops, r2.feature)).toBe("ok");
      expect(view(ops).points.map((q) => q.id)).toEqual(["origin", "p5", "p6", "p7", "p8"]);
      expect(view(ops).curves.map((c) => c.id)).toEqual(["l5", "l6", "l7", "l8"]);
      expect(view(ops).constraints.some((c) => c.kind.kind === "coincident")).toBe(false);
    }],
    // Value: protects=a Coincident on two curve ends merges them once the solve holds (upstream c_coincident, #20489), the
    // step records the merge, and a replay after an earlier amend merges again; fails_when=replay.ts drops `made`'s
    // coincidentMerge (the replay keeps a Coincident the live run did not) or applyDecision stops asking for the merge;
    // seam=none; no_claim=a redundant Coincident (kept, as upstream).
    ["a Coincident on two curve ends merges them, and merges again on replay", () => {
      const ops = sketchOps();
      const a = must(ops.sketch.line({ points: [[2, 2], [10, 2]] }, meta(ops, "a")));
      must(ops.sketch.line({ points: [[12, 4], [12, 14]] }, meta(ops, "b, apart")));
      const k = must(ops.sketch.constraintCoincident({ a: "l2.start", b: "l1.end" }, meta(ops, "join them")));
      expect(k.merged).toBe("l1.end");
      expect(view(ops).points.some((q) => q.id === "l2.start")).toBe(false);
      expect(view(ops).curves.find((c) => c.id === "l2")).toMatchObject({ start: "l1.end" });
      expect(view(ops).constraints.some((c) => c.kind.kind === "coincident")).toBe(false);
      expect(decidedOf(ops, k.feature)).toMatchObject({ sketch: { coincidentMerge: { survive: "l1.end", remove: "l2.start" } } });
      must(ops.amend(a.feature, { points: [[2, 2], [8, 2]] }, meta(ops, "a shorter")));
      expect(status(ops, k.feature)).toBe("ok");
      expect(view(ops).points.some((q) => q.id === "l2.start")).toBe(false);
      expect(view(ops).curves.find((c) => c.id === "l2")).toMatchObject({ start: "l1.end" });
      expect(view(ops).constraints.some((c) => c.kind.kind === "coincident")).toBe(false);
    }],
    // It records what lies beside them. The kernel gate's frozen set, which is not to be written again, knows it by this title.
    ["an extrude by curves records nothing and builds the region its amended curves bound", () => {
      const ops = sketchOps();
      must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(ops, "A")));
      must(ops.sketch.rectangleTwoPoint({ p0: [100, 0], p1: [110, 10] }, meta(ops, "B")));
      must(ops.sketch.finish({}, meta(ops, "done")));
      const e = must(ops.solid.extrude({ distance: 5, profiles: [{ curves: ["l1", "l2", "l3", "l4"] }], name: "X" }, meta(ops, "A by its curves")));
      const a = ["l1", "l2", "l3", "l4"], b = ["l5", "l6", "l7", "l8"];
      expect(decidedOf(ops, e.feature)).toEqual({ profiles: [{ curves: a, holes: [], beside: [b] }] });
      must(ops.amend(e.feature, { distance: 6 }, meta(ops, "thicker")));
      expectClose(ops.getState().bodies[0]!.measures.volume_mm3, 40 * 30 * 6, 1e-6);
      must(ops.amend(e.feature, { profiles: [{ curves: ["l5", "l6", "l7", "l8"] }] }, meta(ops, "B instead")));
      expect(decidedOf(ops, e.feature)).toEqual({ profiles: [{ curves: b, holes: [], beside: [a] }] });
      expectClose(ops.getState().bodies[0]!.measures.volume_mm3, 10 * 10 * 6, 1e-6);
    }],
    ["an if_redundant dimension takes a value edit while it drives, is refused one as a reference, and fails without its entity", () => {
      const ops = sketchOps();
      const r = must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [20, 10] }, meta(ops, "R")));
      const a = must(ops.sketch.dimension({ entities: ["l2"], value: 10 }, meta(ops, "10 tall")));
      const b = must(ops.sketch.dimension({ entities: ["l3"], if_redundant: "driven" }, meta(ops, "the top")));
      must(ops.amend(b.feature, { value: 25 }, meta(ops, "25 wide while it drives")));
      expect(view(ops).constraints.find((c) => c.id === b.created!.dimensions[0])).toMatchObject({ driven: false, kind: { kind: "length", value: 25 } });
      must(ops.amend(a.feature, { entities: ["l1"], value: 25 }, meta(ops, "the base sized instead")));
      refused(ops.amend(b.feature, { value: 30 }, meta(ops, "a value for the reference")), "BadParams");
      must(ops.retract(r.feature, meta(ops, "no outline")));
      expect(status(ops, b.feature)).toBe("failed");
    }],
    ["a dimension that went driven stays a reference when what determined it goes, and fails without its entity", () => {
      const ops = sketchOps();
      const r = must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [20, 10] }, meta(ops, "R")));
      const a = must(ops.sketch.dimension({ entities: ["l1"], value: 20 }, meta(ops, "20 wide")));
      const b = must(ops.sketch.dimension({ entities: ["l3"], if_redundant: "driven" }, meta(ops, "the top, determined")));
      must(ops.retract(a.feature, meta(ops, "no width")));
      expect(status(ops, b.feature)).toBe("ok");
      expect(view(ops).constraints.find((c) => c.id === b.created!.dimensions[0])).toMatchObject({ driven: true });
      must(ops.retract(r.feature, meta(ops, "no outline")));
      expect(status(ops, b.feature)).toBe("failed");
    }],
    ["a dimensioned shape drawn onto a retracted shape keeps its value as recorded and loses only its ties", () => {
      const ops = sketchOps();
      const a = must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [20, 10] }, meta(ops, "A")));
      must(ops.sketch.dimension({ entities: ["l2"], value: 10 }, meta(ops, "A 10 tall")));
      const b = must(ops.sketch.drawDimensioned({ command: "sketch.rectangle.two_point", params: { p0: [20, 0], p1: [30, 10] }, dimensions: { height: 10 } }, meta(ops, "B on A's side: its height is A's")));
      const height = view(ops).constraints.find((c) => b.created!.dimensions.includes(c.id))!;
      expect(height.driven).toBe(true);
      must(ops.retract(a.feature, meta(ops, "no A")));
      expect(status(ops, b.feature)).toBe("ok");
      expect(view(ops).constraints.find((c) => c.id === height.id)).toMatchObject({ driven: true });
      expect(view(ops).constraints.some((c) => c.kind.kind === "coincident" && b.created!.constraints.includes(c.id))).toBe(false);
    }],
    ["a fillet of every edge rounds the rebuilt body after its sketch is amended", () => {
      const ops = new PilotCadOps(kernel, solver);
      const { rect, extrude } = box(ops, { distance: 10 });
      const f = must(ops.solid.fillet({ edges: { all: extrude.feature }, radius: 1 }, meta(ops, "round everything")));
      must(ops.amend(rect.feature, { p1: [50, 30] }, meta(ops, "wider")));
      expect(status(ops, f.feature)).toBe("ok");
      const m = ops.getState().bodies[0]!.measures;
      expectClose(m.bbox.max[0] - m.bbox.min[0], 50, 1e-6);
      expect(m.volume_mm3).toBeLessThan(50 * 30 * 10);
    }],
    ["a fillet rebound by index keeps its edge after its new producer is amended", () => {
      const { ops, f, a2 } = settled((a) => ({ rebind: { step: a.feature, index: a.edges!.find((e) => e.role === CORNER)!.index } }));
      must(ops.amend(a2.feature, { distance: 30 }, meta(ops, "taller")));
      expect(status(ops, f.feature)).toBe("ok");
      expectClose(40 * 30 * 30 + Math.PI * 25 * 30 - ops.getState().bodies[0]!.measures.volume_mm3!, (1 - Math.PI / 4) * 4 * 30, 1e-4);
    }],
    ["a fillet dropped by its resolution refuses an amend and stays dropped across earlier changes", () => {
      const { ops, puck, r, f } = settled(() => ({ retract: true }));
      expect(status(ops, f.feature)).toBe("retracted");
      refused(ops.amend(f.feature, { radius: 3 }, meta(ops, "rounder")), "BadParams");
      must(ops.amend(r.feature, { p1: [50, 30] }, meta(ops, "wider")));
      must(ops.retract(puck.feature, meta(ops, "no puck")));
      expect(status(ops, f.feature)).toBe("retracted");
      expect(ops.getState().conflicts).toEqual([]);
    }],
    ["a previewed retract and a previewed resolution land on a copy only", () => {
      const ops = new PilotCadOps(kernel, solver);
      const a = box(ops, { distance: 10, name: "A" }).extrude;
      must(ops.solid.fillet({ edges: [{ step: a.feature, role: CORNER }], radius: 2 }, meta(ops, "round A")));
      const entries = ops.entries().length, revision = ops.getState().revision;
      must(ops.preview((m) => ops.retract(a.feature, m)));
      expect([ops.entries().length, ops.getState().revision, ops.getState().conflicts.length]).toEqual([entries, revision, 0]);
      must(ops.retract(a.feature, meta(ops, "drop A")));
      const key = ops.getState().conflicts[0]!.conflictKey;
      must(ops.preview((m) => ops.resolve(key, { retract: true }, m)));
      expect(ops.getState().conflicts.map((c) => c.conflictKey)).toEqual([key]);
    }],
  ];
  // Value: protects=the state matrix's remaining core cells: a step's own amend (a constraint, a fix and an unfix, a fix
  // taken back and given again, a snapped drawing, a tied drawing, an extrude by curves, an if_redundant dimension), the
  // retract of an earlier step under an if_redundant reference, a dimension that went driven and a dimensioned shape, a
  // fillet of every edge after its sketch changes, a rebind by index after its producer changes, a resolution that
  // retracted its fillet, and previewed retracts and resolutions; each lands as its row promises; fails_when=an amend
  // renumbers what it kept or records its ties as picked, a reference drives or is lost, a dropped fillet comes back, or
  // a preview leaves an entry; why_new=/ship re-run review D3 item 15 (state machines: untested cells), the tied drawing
  // row from the /ship coverage audit; seam=none; no_claim=UI cells (proposed in the PR body).
  for (const [name, row] of rows) it(name, row);
});

describe("memo keys", () => {
  // Value: protects=memo keys are SHA-256 of the canonical inputs, so two different inputs never share a memo entry;
  // fails_when=hash() goes back to a 32-bit hash (two reviewers found colliding values in under a second and an amend
  // got the previous body back with status ok); why_new=Step 11 adversarial reviews; seam=none; no_claim=none.
  it("are SHA-256, and separate inputs a 32-bit hash collides", () => {
    // Lengths around the 56-byte padding boundary and across a second block.
    const sized = [54, 55, 56, 57, 63, 64, 65, 119, 120, 121, 1000].map((n) => "x".repeat(n - 2)); // JSON adds two quotes
    for (const v of [{}, { d: 1 }, ["äöü 🙂", 1.5, null], ...sized]) expect(hash(v)).toBe(createHash("sha256").update(canonical(v, true), "utf8").digest("hex"));
    // The old key: FNV-1a over the canonical string, plus its length. Same-length inputs collide by the birthday bound.
    const fnv = (text: string) => {
      let h = 0x811c9dc5;
      for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
      return h;
    };
    const seen = new Map<number, number>();
    let pair: [number, number] | undefined;
    for (let d = 100_000; d < 1_000_000 && !pair; d++) {
      const h = fnv(canonical({ d }, true));
      const prior = seen.get(h);
      if (prior === undefined) seen.set(h, d);
      else pair = [prior, d];
    }
    expect(pair).toBeDefined();
    expect(hash({ d: pair![0] })).not.toBe(hash({ d: pair![1] }));
  });
});

describe("a solver abort", () => {
  // Value: protects=a sketch.finish whose solver throws lands as a committed failure that closes the sketch (like a
  // failed solve), the call returns a value, and the document keeps accepting mutations; fails_when=the throw escapes
  // replay or leaves the sketch open; why_new=pass-2 review: the catch landed the step but kept the sketch open; seam=a
  // throwing SketchSolver (the seam allows a throw for a malformed model); no_claim=a real crash of the solver.
  it("closes the sketch and the document stays usable", () => {
    let broken = true;
    const flaky = { solve: (m: Parameters<typeof solver.solve>[0]) => { if (broken) throw new Error("solver aborted"); return solver.solve(m); } };
    const ops = new PilotCadOps(kernel, flaky);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(ops, "the outline")));
    const finish = must(ops.sketch.finish({}, meta(ops, "the solver aborts")));
    expect(finish.evaluation.status).toBe("failed");
    expect(finish.evaluation.error).toMatchObject({ code: "EvaluationFailed", sideEffects: "committed" });
    expect(finish.evaluation.error!.what).toContain("solver aborted");
    expect(ops.getState().activeSketch).toBeNull();
    expect(refused(ops.solid.extrude({ distance: 20, name: "Box" }, meta(ops, "nothing solved")), "Disabled").what).toContain("did not solve");
    must(ops.retract(finish.feature, meta(ops, "drop the failed finish")));
    broken = false;
    must(ops.sketch.finish({}, meta(ops, "the solver works again")));
    expect(must(ops.solid.extrude({ distance: 20, name: "Box" }, meta(ops, "thickness"))).evaluation.status).toBe("ok");
    expect(faces(ops)).toEqual([6]);
  });

  // Value: protects=a solver abort is never memoised: once the solver works, the next replay solves the same finish
  // again and it turns ok; fails_when=the thrown solve is cached (the sketch stays failed after the solver recovers);
  // why_new=pass-3 testing audit: the abort test re-finishes under a new step id, so it never read the cache;
  // seam=a throwing SketchSolver; no_claim=a real crash of the solver.
  it("solves again once the solver recovers", () => {
    let broken = true;
    const flaky = { solve: (m: Parameters<typeof solver.solve>[0]) => { if (broken) throw new Error("solver aborted"); return solver.solve(m); } };
    const ops = new PilotCadOps(kernel, flaky);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(ops, "the outline")));
    const finish = must(ops.sketch.finish({}, meta(ops, "the solver aborts")));
    expect(finish.evaluation.status).toBe("failed");
    broken = false;
    must(ops.sketch.create({ plane: "XZ" }, meta(ops, "any mutation replays")));
    expect(status(ops, finish.feature)).toBe("ok");
  });
});
