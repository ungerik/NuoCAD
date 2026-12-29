// The change report and notices on every mutation result (docs/plans/2026-11-21-agent-interface.md, stage 1, part 1c,
// criteria 17 to 26), through PilotCadOps as an agent calls it. A line with both ends
// free grows by as much at each.

import { describe, expect, it, vi } from "vitest";
import { PilotCadOps, type OpResult } from "../src/ops/cadops.js";
import { diffStates } from "../src/ops/changed.js";
import { Replayer, type ReplayState } from "../src/ops/replay.js";
import type { Entry } from "../src/log/document.js";
import { box, bracket, expectClose, kernel, looseL, meta, must, solver } from "./support.js";

const sketchRow = (r: OpResult) => r.changed!.sketches![0]!;

describe("the change report of a sketch edit", () => {
  // Value: protects=a dimension that drags the outline through itself is reported: the two points it moved, from and to,
  // and the regions going from 1 to 3 with a profiles_changed notice (criterion 17, probe 1 of the plan); fails_when=the
  // report lists only what the params named, or the notice fires on an edit that added a curve; why_new=the change
  // report is new; seam=PilotCadOps.appendEntry; no_claim=that the agent fixes it (it decides).
  it("reports the points a dimension moved and the regions it split", () => {
    const ops = new PilotCadOps(kernel, solver);
    looseL(ops);
    const r = must(ops.sketch.dimension({ entities: ["l4"], value: 99 }, meta(ops, "the inner leg is 99")));
    expect(r.evaluation.status).toBe("ok");
    const row = sketchRow(r);
    expect(row.change).toBe("changed");
    expect(row.moved!.map((m) => m.point)).toEqual(["l3.end", "l4.end"]);
    expectClose([...row.moved![0]!.from, ...row.moved![0]!.to], [10, 10, 10, -24.5], 1e-6);
    expectClose([...row.moved![1]!.from, ...row.moved![1]!.to], [10, 40, 10, 74.5], 1e-6);
    expect(row.profiles).toMatchObject({ before: 1, after: 3 });
    expect(row.dof).toEqual({ before: 10, after: 9 });
    expect(r.notices).toEqual([expect.objectContaining({ code: "profiles_changed", what: "the regions of the sketch changed although no curve was added or removed: 1 before, 3 after" })]);
    expect([...r.notices![0]!.entities!].sort()).toEqual(["l1", "l2", "l3", "l4", "l5", "l6"]);
  });

  // Value: protects=a new region from a new curve is reported without the profiles_changed notice, and a constraint that
  // moves nothing reports only the freedom it took (criteria 18 and 19); fails_when=the notice fires whenever the count
  // changes, or points are listed as moved by solver noise; why_new=the change report is new; seam=PilotCadOps;
  // no_claim=none.
  it("reports a new region without a notice, and a constraint that moved nothing by its dof alone", () => {
    const a = new PilotCadOps(kernel, solver);
    bracket(a, { circle: false });
    const circle = must(a.sketch.circleCenter({ center: [45, 5], radius: 2.5 }, meta(a, "a bolt hole")));
    expect(sketchRow(circle).profiles).toMatchObject({ before: 1, after: 2 });
    expect(circle.notices).toBeUndefined();
    const b = new PilotCadOps(kernel, solver);
    looseL(b);
    const h = must(b.sketch.constraintHorizontalVertical({ line: "l1" }, meta(b, "l1 is horizontal")));
    expect(sketchRow(h)).toEqual({ id: h.changed!.sketches![0]!.id, change: "changed", dof: { before: 10, after: 9 } });
  });

  // Value: protects=a constraint the entry made that its params did not ask for (a circle centred on the origin is tied
  // to it: a drawing merges into a plain point it lands on, upstream #20489, and is tied to the origin) is reported as a row equal to sketch.inspect's (criterion 20, probe 4); fails_when=inferred
  // lists the edit's own primary constraint, or its rows differ from the read's; why_new=the change report is new;
  // seam=PilotCadOps; no_claim=the edits that record no decision (Trim, Break, Extend, the corners), which report none.
  it("lists the ties an edit made unasked, as sketch.inspect shows them", () => {
    const ops = new PilotCadOps(kernel, solver);
    bracket(ops);
    const r = must(ops.sketch.circleCenter({ center: [0, 0], radius: 1.5 }, meta(ops, "a relief at the corner")));
    const k10 = { id: "k10", name: "Coincident", type: "coincident", a: "origin", b: "c2.center", driven: false, redundant: false };
    expect(sketchRow(r).inferred).toEqual([k10]);
    expect(must(ops.sketch.inspect({})).constraints.find((k) => k.id === "k10")).toEqual(k10);
  });

  // Value: protects=a long move is cut at 20 rows, counted, and ordered by distance then id when every point moved alike
  // (criterion 25); fails_when=the list is unbounded (a reply the size of the sketch) or its order depends on the
  // model's; why_new=the change report is new; seam=PilotCadOps; no_claim=the 0.000001 mm rounding of the order.
  it("cuts a long move at 20 points, in id order when all moved alike", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a grid")));
    for (let i = 0; i < 12; i++) must(ops.sketch.rectangleTwoPoint({ p0: [10 + (i % 4) * 20, 10 + Math.floor(i / 4) * 20], p1: [20 + (i % 4) * 20, 20 + Math.floor(i / 4) * 20] }, meta(ops, `plate ${i}`)));
    const lines = must(ops.sketch.inspect({})).curves.map((c) => c.id);
    expect(lines).toHaveLength(48);
    const r = must(ops.sketch.move({ entities: lines, translate: [5, 0] }, meta(ops, "shift the grid")));
    const row = sketchRow(r);
    expect([row.moved!.length, row.moved_omitted]).toEqual([20, 28]);
    const ids = must(ops.sketch.inspect({})).points.map((q) => q.id).filter((id) => id !== "origin").sort();
    expect(row.moved!.map((m) => m.point)).toEqual(ids.slice(0, 20));
    for (const m of row.moved!) expectClose([m.to[0] - m.from[0], m.to[1] - m.from[1]], [5, 0], 1e-9);
  });

  // Value: protects=a large delete lists at most 20 ids per list, in the sketch's order, and counts the rest in
  // deleted_omitted, as moved and resized do; fails_when=deleted grows with the sketch (a reply the size of the design in
  // an agent's context) or the count is off; why_new=deleted had no cap (review note of PR #29); seam=PilotCadOps →
  // changed.ts; no_claim=which ids an agent needs (it can read the sketch).
  it("cuts a large delete at 20 ids per list and counts the rest", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a grid")));
    for (let i = 0; i < 12; i++) must(ops.sketch.rectangleTwoPoint({ p0: [10 + (i % 4) * 20, 10 + Math.floor(i / 4) * 20], p1: [20 + (i % 4) * 20, 20 + Math.floor(i / 4) * 20] }, meta(ops, `plate ${i}`)));
    const before = must(ops.sketch.inspect({}));
    const lines = before.curves.map((c) => c.id);
    const r = must(ops.sketch.delete({ entities: lines }, meta(ops, "clear the grid")));
    const after = must(ops.sketch.inspect({}));
    const gone = <T extends { id: string }>(xs: readonly T[], ys: readonly T[]) => xs.filter((x) => !ys.some((y) => y.id === x.id)).map((x) => x.id);
    const all = { points: gone(before.points, after.points), curves: gone(before.curves, after.curves), constraints: gone(before.constraints, after.constraints) };
    expect(all.curves).toHaveLength(48);
    const row = sketchRow(r);
    expect(row.deleted).toEqual({ points: all.points.slice(0, 20), curves: all.curves.slice(0, 20), constraints: all.constraints.slice(0, 20) });
    const total = all.points.length + all.curves.length + all.constraints.length;
    expect(row.deleted_omitted).toBe(total - row.deleted!.points.length - row.deleted!.curves.length - row.deleted!.constraints.length);
  });
});

describe("notices name at most 20 entities", () => {
  // Value: protects=a notice's entities stop at 20 and entities_omitted counts the rest; fails_when=a sketch with many
  // open ends floods the notice; why_new=notice entities had no cap (review note of PR #29); seam=PilotCadOps →
  // notices.ts; no_claim=which ends are listed first (the sketch's order).
  it("cuts the open ends of a finish at 20", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "loose strokes")));
    for (let i = 0; i < 15; i++) must(ops.sketch.line({ points: [[i * 10, 0], [i * 10 + 5, 20]] }, meta(ops, `stroke ${i}`)));
    const r = must(ops.sketch.finish({}, meta(ops, "done")));
    const open = r.notices!.find((n) => n.code === "open_ends")!;
    expect(open.what).toBe("the sketch closes with 30 open ends");
    expect([open.entities!.length, open.entities_omitted]).toEqual([20, 10]);
  });

  // Value: protects=a notice with 20 or fewer entities carries no entities_omitted; fails_when=the key is always set;
  // why_new=the cap is new; seam=notices.ts; no_claim=none.
  it("leaves entities_omitted off when nothing is cut", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "one stroke")));
    must(ops.sketch.line({ points: [[0, 0], [5, 20]] }, meta(ops, "a stroke")));
    const r = must(ops.sketch.finish({}, meta(ops, "done")));
    const open = r.notices!.find((n) => n.code === "open_ends")!;
    expect(open.entities).toHaveLength(2);
    expect("entities_omitted" in open).toBe(false);
  });
});

describe("the change report of a solid edit, undo and amend", () => {
  // Value: protects=bodies are reported created, changed and removed with their volumes and face and edge counts, through
  // an extrude, a fillet, and undoing both (criterion 21); fails_when=a fillet's body is reported created (its name
  // existed), or undo reports nothing; why_new=the change report is new; seam=PilotCadOps; no_claim=bodies renamed.
  it("reports bodies created, changed and removed", () => {
    const ops = new PilotCadOps(kernel, solver);
    bracket(ops);
    must(ops.sketch.finish({}, meta(ops, "done")));
    const ex = must(ops.solid.extrude({ distance: 5, name: "Plate" }, meta(ops, "a 5 mm plate")));
    const plate = 5 * (900 - Math.PI * 2.5 ** 2);
    const created = ex.changed!.bodies!;
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ name: "Plate", change: "created", volume_mm3: {}, faces: {}, edges: {} });
    expect(created[0]!.volume_mm3.before).toBeUndefined();
    expectClose(created[0]!.volume_mm3.after!, plate, 1e-6);
    const fillet = must(ops.solid.fillet({ edges: [{ step: ex.feature, role: "side:l1|top" }], radius: 2 }, meta(ops, "round the front edge")));
    const changed = fillet.changed!.bodies![0]!;
    expect(changed.change).toBe("changed");
    expect(changed.volume_mm3.after!).toBeLessThan(changed.volume_mm3.before!);
    const undo = must(ops.undo(meta(ops, "take the round back")));
    expect(undo.changed!.bodies![0]!.change).toBe("changed");
    expectClose(undo.changed!.bodies![0]!.volume_mm3.after!, plate, 1e-6);
    const gone = must(ops.undo(meta(ops, "take the plate back")));
    expect(gone.changed!.bodies).toEqual([expect.objectContaining({ name: "Plate", change: "removed", volume_mm3: { before: expect.any(Number) } })]);
  });

  // Value: protects=an amend that breaks a later step reports it, its body's change and a steps_broke notice, while the
  // result's own evaluation stays ok (criterion 22); fails_when=only the amended step's status is reported (the fillet
  // failing downstream is invisible), or the notice refuses the amend; why_new=the change report is new;
  // seam=PilotCadOps.amend; no_claim=why the fillet fails (stage 3's diagnosis).
  it("reports a later step an amend broke", () => {
    const ops = new PilotCadOps(kernel, solver);
    bracket(ops);
    must(ops.sketch.finish({}, meta(ops, "done")));
    const ex = must(ops.solid.extrude({ distance: 5, name: "Plate" }, meta(ops, "a 5 mm plate")));
    const fillet = must(ops.solid.fillet({ edges: [{ step: ex.feature, role: "side:l1|top" }], radius: 2 }, meta(ops, "round the front edge")));
    const r = must(ops.amend(ex.feature, { distance: 1 }, meta(ops, "a 1 mm plate")));
    expect(r.evaluation.status).toBe("ok");
    expect(r.changed!.steps).toEqual([{ step: fillet.feature, command: "solid.fillet", before: "ok", after: "failed", error: expect.any(String) }]);
    expect(r.changed!.bodies).toEqual([expect.objectContaining({ name: "Plate", change: "changed" })]);
    expect(r.notices).toEqual([{ code: "steps_broke", what: "1 later step no longer builds", entities: [fillet.feature] }]);
  });

  // Value: protects=a preview carries no report (it is not an entry), and a retry answers the report it answered first
  // (criteria 23 and 24); fails_when=the trial or preview computes a report (a cost every keystroke pays), or a retry
  // recomputes it against the document as it is now (an empty report); why_new=the change report is new;
  // seam=PilotCadOps.preview, mutate; no_claim=none.
  it("leaves the report off a preview and repeats it on a retry", () => {
    const ops = new PilotCadOps(kernel, solver);
    looseL(ops);
    const p = must(ops.preview((m) => ops.sketch.dimension({ entities: ["l4"], value: 99 }, m)));
    expect(["changed" in p.result, "notices" in p.result]).toEqual([false, false]);
    const m = meta(ops, "the inner leg is 99");
    const first = must(ops.sketch.dimension({ entities: ["l4"], value: 99 }, m));
    const again = must(ops.sketch.dimension({ entities: ["l4"], value: 99 }, m));
    expect(again.changed).toEqual(first.changed);
    expect(again.notices).toEqual(first.notices);
  });
});

describe("profiles_changed and holes", () => {
  // Value: protects=a loop moved into another region's hole is reported, though the regions' outer loops are the same
  // curves before and after (two discs become a ring and its hole, which an extrude naming no profiles takes otherwise);
  // fails_when=the notice compares regions by their outer curves only (the /ship outside review's finding);
  // why_new=the other notice tests change outer loops; seam=PilotCadOps; no_claim=a hole moved between two regions.
  it("notices a circle moved into another one's hole", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "two discs")));
    must(ops.sketch.circleCenter({ center: [0, 0], radius: 20 }, meta(ops, "a big disc")));
    must(ops.sketch.circleCenter({ center: [50, 0], radius: 5 }, meta(ops, "a small disc beside it")));
    const r = must(ops.sketch.move({ entities: ["c2"], translate: [-50, 0] }, meta(ops, "the small disc into the big one")));
    expect(r.notices?.map((n) => n.code)).toEqual(["profiles_changed"]);
    expect(r.notices![0]!.what).toContain("2 before, 2 after");
    const [ring] = must(ops.sketch.inspect({})).profiles;
    expect(ring).toMatchObject({ curves: ["c1"], holes: [["c2"]], material: true });
  });
});

describe("notices on sketch.finish", () => {
  // Value: protects=closing a sketch with open ends or freedom left says so, and a fully dimensioned closed outline
  // closes quietly (criterion 26); fails_when=the notices fire on every finish, or open ends are counted from another
  // model than the finished one; why_new=notices are new; seam=PilotCadOps; no_claim=that finish refuses (it never does).
  it("names open ends and freedom left, and nothing for a finished outline", () => {
    const ops = new PilotCadOps(kernel, solver);
    looseL(ops);
    must(ops.sketch.line({ points: [[70, 0], [80, 0]] }, meta(ops, "a stray line")));
    const r = must(ops.sketch.finish({}, meta(ops, "done")));
    expect(r.notices!.map((n) => n.code)).toEqual(["open_ends", "not_fully_constrained"]);
    expect([...r.notices![0]!.entities!].sort()).toEqual(["l7.end", "l7.start"]);
    expect(r.notices![0]!.what).toBe("the sketch closes with 2 open ends");
    expect(r.notices![1]!.what).toMatch(/^the sketch closes with \d+ degrees of freedom: a later change can move it$/);
    const tidy = new PilotCadOps(kernel, solver);
    must(tidy.sketch.create({ plane: "XY" }, meta(tidy, "a plate")));
    must(tidy.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(tidy, "the outline")));
    must(tidy.sketch.dimension({ entities: ["l1"], value: 40 }, meta(tidy, "width")));
    must(tidy.sketch.dimension({ entities: ["l2"], value: 30 }, meta(tidy, "height")));
    expect(must(tidy.sketch.solve({})).dof).toBe(0);
    expect(must(tidy.sketch.finish({}, meta(tidy, "done"))).notices).toBeUndefined();
  });
});

describe("the change report's other rows (coverage audit)", () => {
  // Value: protects=a sketch.create reports the sketch created, its undo reports it removed, and a finish (which changes
  // the sketch's hash and nothing the report lists) reports nothing; fails_when=the created or removed row is dropped
  // (an agent cannot tell its undo took a sketch away), or the "nothing listed" guard is loosened and every finish
  // answers a bare {id, change: "changed"} row; why_new=the existing tests cover only sketches changed in both states;
  // seam=PilotCadOps; no_claim=sketches renamed (a rename is a param of sketch.create, not a sketch of its own).
  it("reports a sketch created and removed, and nothing for a finish", () => {
    const ops = new PilotCadOps(kernel, solver);
    const created = must(ops.sketch.create({ plane: "XY", name: "S" }, meta(ops, "a sketch")));
    expect(created.changed).toEqual({ sketches: [{ id: created.feature, change: "created" }] });
    expect(must(ops.undo(meta(ops, "take it back"))).changed).toEqual({ sketches: [{ id: created.feature, change: "removed" }] });
    const l = new PilotCadOps(kernel, solver);
    looseL(l);
    const finish = must(l.sketch.finish({}, meta(l, "done")));
    expect(finish.changed).toBeUndefined();
  });

  // Value: protects=a circle whose radius an edit changed is reported resized, from and to, and a delete reports the
  // points, curves and constraints it took away, with the profile it removed; fails_when=resized compares another field
  // than the radius (or is never filled), or deleted misses the curve's centre point or the constraint that went with
  // it; why_new=no test drives resized or deleted; seam=PilotCadOps; no_claim=an arc's radius (its points carry it).
  it("reports a circle resized, then the ids a delete took away", () => {
    const ops = new PilotCadOps(kernel, solver);
    bracket(ops);
    const r = must(ops.sketch.dimension({ entities: ["c1"], type: "radius", value: 4 }, meta(ops, "the hole is 8 across")));
    expect(sketchRow(r).resized).toEqual([{ curve: "c1", from: 2.5, to: 4 }]);
    expect(sketchRow(r).moved).toBeUndefined();
    const d = must(ops.sketch.delete({ entities: ["c1"] }, meta(ops, "no hole")));
    expect(sketchRow(d).deleted).toEqual({ points: ["c1.center"], curves: ["c1"], constraints: ["k10"] });
    expect(sketchRow(d).profiles).toMatchObject({ before: 2, after: 1 });
  });

  // Value: protects=an ellipse whose minor radius a dimension changed is reported resized, from and to: no point carries
  // that radius, so `moved` cannot show it; fails_when=resized lists circles only (the row shows a profile's area at
  // most, and nothing for an ellipse that bounds no profile); why_new=/code-review of the change report; seam=
  // PilotCadOps; no_claim=the major radius (its end point moves and `moved` lists it).
  it("reports an ellipse's minor radius resized", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY", name: "S" }, meta(ops, "a sketch")));
    must(ops.sketch.ellipse({ center: [0, 0], major: [10, 0], minor_radius: 4, axes: false }, meta(ops, "an ellipse")));
    const r = must(ops.sketch.dimension({ entities: ["e1"], type: "radius", value: 6 }, meta(ops, "6 across")));
    expect(sketchRow(r).resized).toEqual([{ curve: "e1", from: 4, to: expect.closeTo(6, 9) }]);
  });

  // Value: protects=a retract that leaves an extrude without a profile reports the extrude failed and the fillet on it
  // skipped, the body removed, and one steps_broke notice naming both ("2 later steps"); fails_when=steps_broke counts
  // only steps that now fail (a skipped dependent is a step that no longer builds too), or the plural is worded for one;
  // why_new=the existing amend test breaks one step to failed only; seam=PilotCadOps.retract; no_claim=the wording of
  // each step's error (replay.ts).
  it("counts a skipped dependent among the steps an edit broke", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { rect, extrude } = box(ops, { name: "Plate" });
    const fillet = must(ops.solid.fillet({ edges: { all: extrude.feature }, radius: 1 }, meta(ops, "round every edge")));
    const r = must(ops.retract(rect.feature, meta(ops, "drop the outline")));
    expect(r.changed!.steps!.map((s) => [s.step, s.before, s.after])).toEqual([[extrude.feature, "ok", "failed"], [fillet.feature, "ok", "skipped"]]);
    expect(r.changed!.bodies).toEqual([expect.objectContaining({ name: "Plate", change: "removed" })]);
    expect(r.notices).toEqual([{ code: "steps_broke", what: "2 later steps no longer build", entities: [extrude.feature, fillet.feature] }]);
  });

  // Added by the /ship coverage audit of PR #29.
  // Value: protects=a retract that leaves a later projection without its source edge reports that step going from ok to
  // conflict, and the steps_broke notice names it; fails_when=steps_broke counts failed and skipped steps only (a
  // conflict is a step that no longer builds too), or a conflict is left out of changed.steps; why_new=the other
  // steps_broke tests break steps to failed and skipped only; seam=PilotCadOps.retract; no_claim=the conflict's wording.
  it("counts a step left in conflict among the steps an edit broke", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { extrude } = box(ops, { name: "Plate" });
    must(ops.sketch.create({ plane: { origin: [0, 0, 50], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }, meta(ops, "up high")));
    const projected = must(ops.sketch.project({ refs: [{ edge: { step: extrude.feature, role: "side:l3|top" } }] }, meta(ops, "the back edge")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const r = must(ops.retract(extrude.feature, meta(ops, "no plate")));
    expect(r.changed!.steps!.map((s) => [s.step, s.command, s.before, s.after])).toEqual([[projected.feature, "sketch.project", "ok", "conflict"]]);
    expect(r.notices).toEqual([{ code: "steps_broke", what: "1 later step no longer builds", entities: [projected.feature] }]);
  });
});

describe("a change report that throws", () => {
  // Value: protects=an entry that landed answers ok with a warning when its change report throws, so its operationId
  // stays a retry of a committed edit; fails_when=the throw escapes appendEntry (the edit is in the log, the caller sees
  // an internal error, and a retry with the same operationId is refused as spent); why_new=/code-review (changeReport
  // ran unguarded after the commit); seam=PilotCadOps.changeReport, stubbed to throw; no_claim=what would throw there.
  it("answers the committed entry with a warning, and a retry returns it", () => {
    const ops = new PilotCadOps(kernel, solver);
    const report = vi.spyOn(PilotCadOps.prototype as unknown as { changeReport: () => never }, "changeReport").mockImplementationOnce(() => {
      throw new Error("boom");
    });
    const m = meta(ops, "a sketch");
    const r = must(ops.sketch.create({ plane: "XY", name: "S" }, m));
    report.mockRestore();
    expect(r.changed).toBeUndefined();
    expect(r.warnings).toContain("no change report for this entry: boom");
    expect(ops.getOperation(m.operationId)).toMatchObject({ status: "committed", revision: r.revision });
    expect(must(ops.sketch.create({ plane: "XY", name: "S" }, m))).toEqual(r);
  });
});

describe("the change report's size", () => {
  // Value: protects=a retract that breaks more than 20 later steps lists 20 of them and of the bodies they removed, counts
  // the rest in steps_omitted and bodies_omitted, measures only the bodies listed, and steps_broke still counts every
  // broken step; fails_when=the report's top-level lists grow with the design (an early edit in a long chain measures
  // and returns every body after it), or steps_broke counts only the listed steps; why_new=/ship review (Codex, the
  // native adversarial reader and the red team: the top-level lists had no cap); seam=PilotCadOps; no_claim=sketches_omitted
  // (one entry rarely changes 21 sketches; it is cut by the same code).
  it("cuts bodies and steps at 20, counting the rest, while steps_broke names all", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { sketch } = box(ops, { name: "B0" });
    for (let i = 1; i < 22; i++) must(ops.solid.extrude({ sketch: sketch.feature, distance: 5 + i, name: `B${i}` }, meta(ops, `body ${i}`)));
    // The change report's measures: those called from diffStates (the replay and the result measure bodies too).
    const original = Replayer.prototype.measure;
    let measured = 0;
    const measures = vi.spyOn(Replayer.prototype, "measure").mockImplementation(function (this: Replayer, body) {
      if (new Error().stack?.includes("diffStates")) measured++;
      return original.call(this, body);
    });
    const r = must(ops.retract(sketch.feature, meta(ops, "no sketch")));
    measures.mockRestore();
    // 24 steps changed: the sketch's rectangle and finish (retracted with it) and the 22 extrudes (failed).
    expect([r.changed!.steps!.length, r.changed!.steps_omitted]).toEqual([20, 4]);
    expect([r.changed!.bodies!.length, r.changed!.bodies_omitted]).toEqual([20, 2]);
    expect(measured).toBeLessThanOrEqual(20); // a removed body is measured on its before side only
    const broke = r.notices!.find((n) => n.code === "steps_broke")!;
    expect([broke.what, broke.entities!.length, broke.entities_omitted]).toEqual(["22 later steps no longer build", 20, 2]);
  });
});

describe("the change report's dof", () => {
  // Value: protects=a sketch that stops solving reports dof null in the change report, as sketch.inspect and sketch.solve
  // report it, never the solver's -1; fails_when=the row copies SolveReport.dof (an agent reads a negative degree of
  // freedom count no read publishes); why_new=/ship review (testing specialist); seam=diffStates over two replay states
  // whose reports differ in status; no_claim=which edits land with a failing solve.
  it("reads null where the sketch does not solve", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { sketch } = box(ops);
    const state = (ops as unknown as { state: ReplayState }).state;
    const sk = state.sketches.get(sketch.feature)!;
    const failing = { ...sk, hash: `${sk.hash}-failed`, report: { ...sk.report, status: "failed" as const, dof: -1 } };
    const after = { ...state, sketches: new Map([[sketch.feature, failing]]) } as ReplayState;
    const entry = { kind: "op", stepId: "x", command: "sketch.dimension", params: {}, intent: "", operationId: "o", at: "" } as unknown as Entry;
    const row = diffStates(state, after, entry, (ops as unknown as { replayer: Replayer }).replayer).sketches![0]!;
    expect(row.dof).toEqual({ before: sk.report.dof, after: null });
  });
});
