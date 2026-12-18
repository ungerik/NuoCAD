// A surface extrude along a curve that a later Break or Trim cuts follows every piece (upstream 53fceb367d at
// b01cd9515700, its features_along_a_curve_follow_every_piece_of_a_break_or_trim test, the surface extrude row): a 30 mm
// line `a` (NuoCAD: l1) crossed by construction lines at x = 10 and 20, swept 10 mm. Break keeps the whole wall (300 mm²);
// Trim of the middle leaves two thirds of it in two pieces (200 mm²). Undo, redo and a fresh replay agree.

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import { replayLog } from "../src/ops/player.js";
import { followSplits } from "../src/sketch/modify.js";
import { expectClose, kernel, meta, must, solver } from "./support.js";

/** Upstream's Path sketch and the wall swept from its line. */
function wall(): { ops: PilotCadOps; sketch: string; sheet: string } {
  const ops = new PilotCadOps(kernel, solver);
  const sketch = must(ops.sketch.create({ plane: "XY", name: "Path" }, meta(ops, "the path's sketch"))).feature;
  must(ops.sketch.line({ points: [[0, 0], [30, 0]] }, meta(ops, "the line a")));
  for (const x of [10, 20]) must(ops.sketch.line({ points: [[x, -5], [x, 5]], construction: true }, meta(ops, `a construction line at x = ${x}`)));
  must(ops.sketch.finish({}, meta(ops, "done")));
  const sheet = must(ops.surface.extrude({ curves: ["l1"], distance: 10, name: "B" }, meta(ops, "a wall along the line"))).feature;
  return { ops, sketch, sheet };
}

const area = (ops: PilotCadOps) => must(ops.inspect.measure({ body: "B" })).bodies[0]!.measures.area_mm2;
const walls = (ops: PilotCadOps, sheet: string) => ops.getState().steps.find((s) => s.stepId === sheet)!.topology!.faces.map((f) => f.role);

describe("surface.extrude follows a Break or Trim of a listed curve", () => {
  // Value: protects=Break and Trim of a curve a surface extrude lists put every piece in its list (upstream
  // follow_split_curve), so the wall keeps its whole run; undo, redo and a replay from the log agree;
  // fails_when=the extrude keeps only the piece that keeps the id (the wall halves after a Break, as before this port),
  // or a replay forgets which cut came after the extrude; why_new=53fceb367d; seam=none (PilotCadOps as an agent calls
  // it); no_claim=sweeps, pipes and thin extrudes (not ported in NuoCAD).
  const cuts = [
    ["break", "sketch.break", { curve: "l1", at: [15, 0] }, 1, ["side:l1", "side:l4", "side:l5"]],
    ["trim", "sketch.trim", { curve: "l1", at: [15, 0] }, 2 / 3, ["side:l1", "side:l5"]],
    ["trim along a path", "sketch.trim.path", { points: [[15, -2], [15, 2]] }, 2 / 3, ["side:l1", "side:l5"]],
  ] as const;
  for (const [how, cut, params, share, sides] of cuts) {
    it(`${how}: the wall follows every piece`, () => {
      const { ops, sketch, sheet } = wall();
      const whole = area(ops);
      expectClose(whole, 300, 1e-9);
      must(ops.sketch.edit({ sketch }, meta(ops, "back into the path")));
      must(ops.execute(cut, structuredClone(params) as Record<string, unknown>, meta(ops, `${how} the line in the middle`)));
      must(ops.sketch.finish({}, meta(ops, "done again")));
      // Break cuts at both construction lines (three pieces); Trim takes the middle piece (l4) away. l2 and l3 are the
      // construction lines.
      expect(walls(ops, sheet)).toEqual(sides);
      expectClose(area(ops), whole * share, 1e-6);
      // One undo takes the finish back, the next the cut; redo brings both.
      must(ops.undo(meta(ops, "the finish back")));
      must(ops.undo(meta(ops, "the cut back")));
      must(ops.undo(meta(ops, "the edit back")));
      expectClose(area(ops), whole, 1e-9);
      expect(walls(ops, sheet)).toEqual(["side:l1"]);
      for (let i = 0; i < 3; i++) must(ops.redo(meta(ops, "again")));
      expectClose(area(ops), whole * share, 1e-6);
      const fresh = replayLog(kernel, solver, ops.entries().map((e) => e.entry));
      expectClose(area(fresh), whole * share, 1e-6);
    });
  }

  // Value: protects=a trim path whose later crossing takes away a piece an earlier crossing made (upstream trim_path's
  // follow_split_curve with no pieces): the wall follows the piece left; fails_when=the list names the piece that is
  // gone and the extrude fails ("not in the sketch any more"); seam=none.
  it("a trim path that takes away a piece it made: the wall follows what is left", () => {
    const { ops, sketch } = wall();
    must(ops.sketch.edit({ sketch }, meta(ops, "back into the path")));
    // Across the middle piece, then across the piece past x = 20 that the first crossing left.
    must(ops.execute("sketch.trim.path", { points: [[15, -2], [15, 2], [25, 2], [25, -2]] }, meta(ops, "trim two pieces")));
    must(ops.sketch.finish({}, meta(ops, "done again")));
    expectClose(area(ops), 100, 1e-6);
    const fresh = replayLog(kernel, solver, ops.entries().map((e) => e.entry));
    expectClose(area(fresh), 100, 1e-6);
  });

  // Value: protects=a cut before the extrude landed is not followed: the extrude picked from the pieces it made;
  // fails_when=every cut in the sketch's history is spliced in, so a wall picked along one piece grows over the others;
  // why_new=NuoCAD replays the sketch whole, so the cuts carry the step that made them; seam=none.
  it("does not follow a cut made before the extrude", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY", name: "Path" }, meta(ops, "the path's sketch")));
    must(ops.sketch.line({ points: [[0, 0], [30, 0]] }, meta(ops, "the line")));
    must(ops.sketch.line({ points: [[10, -5], [10, 5]], construction: true }, meta(ops, "a construction line")));
    must(ops.sketch.break({ curve: "l1", at: [5, 0] }, meta(ops, "break it at the construction line")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.surface.extrude({ curves: ["l1"], distance: 10, name: "B" }, meta(ops, "a wall along the first piece")));
    expectClose(area(ops), 100, 1e-9);
  });

  // Value: protects=an amend that names curves after a cut keeps the list it was given (upstream follow_split_curve
  // rewrites the stored list at the cut, so a later edit's list stands): the wall runs along the piece picked, a cut
  // after the amend is still followed, an amend of another key keeps that, and a fresh replay agrees; fails_when=the
  // replay follows every cut made after the extrude was created, so Edit Surface sweeps the pieces the user left out
  // (300 mm² for a 100 mm² pick); why_new=Codex outside review of the b01cd951 port; seam=CadOps.splitsSeen and replay
  // splitsAfter.
  it("an amend after a cut keeps the curves it names", () => {
    const { ops, sketch, sheet } = wall();
    must(ops.sketch.edit({ sketch }, meta(ops, "back into the path")));
    must(ops.sketch.break({ curve: "l1", at: [15, 0] }, meta(ops, "break the line at both construction lines")));
    must(ops.sketch.finish({}, meta(ops, "done again")));
    expectClose(area(ops), 300, 1e-6);
    must(ops.amend(sheet, { curves: ["l1"] }, meta(ops, "only the first piece")));
    expect(walls(ops, sheet)).toEqual(["side:l1"]);
    expectClose(area(ops), 100, 1e-6);
    // An amend of the distance alone keeps what the curve amend named.
    must(ops.amend(sheet, { distance: 20 }, meta(ops, "a taller wall")));
    expectClose(area(ops), 200, 1e-6);
    // A cut after the amend is followed: l1 broken again at a new construction line keeps the wall whole.
    must(ops.sketch.edit({ sketch }, meta(ops, "into the path a third time")));
    must(ops.sketch.line({ points: [[5, -5], [5, 5]], construction: true }, meta(ops, "a construction line at x = 5")));
    must(ops.sketch.break({ curve: "l1", at: [2, 0] }, meta(ops, "break the first piece")));
    must(ops.sketch.finish({}, meta(ops, "done a third time")));
    expect(walls(ops, sheet)).toHaveLength(2);
    expectClose(area(ops), 200, 1e-6);
    const fresh = replayLog(kernel, solver, ops.entries().map((e) => e.entry));
    expectClose(area(fresh), 200, 1e-6);
    for (let i = 0; i < 6; i++) must(ops.undo(meta(ops, "back")));
    expectClose(area(ops), 300, 1e-6);
  });

  // Value: protects=an amend records the cuts it saw as the curve cut and the pieces made, not the step alone: when that
  // step is amended to cut another listed curve too, the new cut is followed; fails_when=the amend's record names the
  // cutting step and replay skips everything it cuts, so the second wall loses a piece (300 mm² for 400); why_new=
  // fix-check review of the amend fix; seam=CadOps.splitsSeen, replay splitsAfter splitKey.
  it("follows a cut that runs again and cuts more after an amend", () => {
    const ops = new PilotCadOps(kernel, solver);
    const sketch = must(ops.sketch.create({ plane: "XY", name: "Path" }, meta(ops, "the path's sketch"))).feature;
    must(ops.sketch.line({ points: [[0, 0], [30, 0]] }, meta(ops, "the line a")));
    must(ops.sketch.line({ points: [[0, 5], [30, 5]] }, meta(ops, "the line b")));
    for (const x of [10, 20]) must(ops.sketch.line({ points: [[x, -5], [x, 10]], construction: true }, meta(ops, `a construction line at x = ${x}`)));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const sheet = must(ops.surface.extrude({ curves: ["l1", "l2"], distance: 10, name: "B" }, meta(ops, "two walls"))).feature;
    must(ops.sketch.edit({ sketch }, meta(ops, "back into the path")));
    const trim = must(ops.execute("sketch.trim.path", { points: [[15, -2], [15, 2]] }, meta(ops, "trim the middle of a"))).feature;
    must(ops.sketch.finish({}, meta(ops, "done again")));
    expectClose(area(ops), 500, 1e-6);
    const shown = ops.foldedSteps().find((s) => s.stepId === sheet)!.params["curves"] as string[];
    must(ops.amend(sheet, { curves: shown.slice(0, -1) }, meta(ops, "leave b out")));
    expectClose(area(ops), 200, 1e-6);
    must(ops.amend(sheet, { curves: shown }, meta(ops, "b back in")));
    expectClose(area(ops), 500, 1e-6);
    must(ops.amend(trim, { points: [[15, -2], [15, 7]] }, meta(ops, "trim the middle of both")));
    expectClose(area(ops), 400, 1e-6);
  });

  // Value: protects=an amend's record of the cuts it saw survives the pieces being renumbered: retracting an earlier
  // Break of another curve gives the later Break's pieces other ids, and the wall still runs along the one piece the
  // amend named; fails_when=the record compares piece ids, the renumbered cut reads as new and is followed, so the wall
  // grows back over the pieces left out (300 mm² for 100); why_new=Codex re-check of the amend fix; seam=replay splitKey.
  it("keeps what an amend named when retracting another cut renumbers the pieces", () => {
    const ops = new PilotCadOps(kernel, solver);
    const sketch = must(ops.sketch.create({ plane: "XY", name: "Path" }, meta(ops, "the path's sketch"))).feature;
    must(ops.sketch.line({ points: [[0, 0], [30, 0]] }, meta(ops, "the line a")));
    must(ops.sketch.line({ points: [[0, 5], [30, 5]] }, meta(ops, "the line b")));
    for (const x of [10, 20]) must(ops.sketch.line({ points: [[x, -5], [x, 10]], construction: true }, meta(ops, `a construction line at x = ${x}`)));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const sheet = must(ops.surface.extrude({ curves: ["l1"], distance: 10, name: "B" }, meta(ops, "a wall along a"))).feature;
    must(ops.sketch.edit({ sketch }, meta(ops, "back into the path")));
    const breakB = must(ops.sketch.break({ curve: "l2", at: [15, 5] }, meta(ops, "break b"))).feature;
    must(ops.sketch.break({ curve: "l1", at: [15, 0] }, meta(ops, "break a")));
    must(ops.sketch.finish({}, meta(ops, "done again")));
    expectClose(area(ops), 300, 1e-6);
    must(ops.amend(sheet, { curves: ["l1"] }, meta(ops, "only the first piece of a")));
    expectClose(area(ops), 100, 1e-6);
    const before = walls(ops, sheet);
    must(ops.retract(breakB, meta(ops, "take the Break of b back")));
    expect(walls(ops, sheet)).toEqual(before);
    expectClose(area(ops), 100, 1e-6);
    const fresh = replayLog(kernel, solver, ops.entries().map((e) => e.entry));
    expectClose(area(fresh), 100, 1e-6);
  });

  // Value: protects=the splice itself: in place, in the order the cuts ran, a piece listed already not twice (an amend
  // that named it); fails_when=pieces are appended at the end or a later cut of a piece is lost; why_new=followSplits is
  // new; seam=none.
  it("splices pieces in place, in the order the cuts ran", () => {
    const splits = [
      { curve: "l1", pieces: ["l1", "l5"], step: "b" },
      { curve: "l5", pieces: ["l5", "l7"], step: "c" },
      { curve: "l1", pieces: ["l1", "l9"], step: "d" },
      { curve: "l2", pieces: ["l2", "l3"], step: "a" },
    ];
    expect(followSplits(["l0", "l1", "l2"], splits, (s) => s.step !== "a")).toEqual(["l0", "l1", "l9", "l5", "l7", "l2"]);
    expect(followSplits(["l1", "l5"], splits.slice(0, 1), () => true)).toEqual(["l1", "l5"]);
    expect(followSplits(["l1"], undefined, () => true)).toEqual(["l1"]);
  });
});
