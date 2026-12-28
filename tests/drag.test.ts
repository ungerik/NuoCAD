// sketch.drag (src/sketch/drag.ts through PilotCadOps, as an agent calls it): a point moves to the cursor, a line slides,
// a circle or arc grabbed on its edge takes the cursor's radius, a selection moves as one, and the constraints decide what
// can follow. Expected values are analytic (the geometry a constraint leaves reachable), as upstream's drag tests assert
// them (crates/engine/src/cmd/sketch_modify_tests.rs, sketch_drag.rs).

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import { dragEntity } from "../src/sketch/drag.js";
import { addCircle, addConstraint, addLineAt, addPoint, arcAnglesAt, emptySketch } from "../src/sketch/model.js";
import type { Solve } from "../src/sketch/solver.js";
import { DocumentLog } from "../src/log/document.js";
import { Replayer } from "../src/ops/replay.js";
import { expectClose, kernel, meta, must, refused, reopened, solver } from "./support.js";

function sketch(): PilotCadOps {
  const ops = new PilotCadOps(kernel, solver);
  must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
  return ops;
}

function view(ops: PilotCadOps) {
  return ops.sketches().at(-1)!;
}

function pos(ops: PilotCadOps, id: string): readonly [number, number] {
  const p = view(ops).points.find((x) => x.id === id);
  if (!p) throw new Error(`no point ${id}`);
  return p.pos;
}

function radius(ops: PilotCadOps, id: string): number {
  const v = view(ops);
  const c = v.curves.find((x) => x.id === id)!;
  if (c.type === "circle") return c.r;
  if (c.type !== "arc") throw new Error(`${id} is not round`);
  const o = pos(ops, c.center), s = pos(ops, c.start);
  return Math.hypot(s[0] - o[0], s[1] - o[1]);
}

function length(ops: PilotCadOps, id: string): number {
  const c = view(ops).curves.find((x) => x.id === id)!;
  if (c.type !== "line") throw new Error(`${id} is not a line`);
  const a = pos(ops, c.start), b = pos(ops, c.end);
  return Math.hypot(b[0] - a[0], b[1] - a[1]);
}

describe("sketch.drag", () => {
  // The solver is told which spot of a line was grabbed: where the constraints do not let both ends follow, that spot
  // goes to the cursor (upstream's drag of a line). PlaneGCS does not read it.
  it("tells the solver the spot a line was grabbed at", () => {
    const m = emptySketch();
    addLineAt(m, { pos: [0, 0] }, { pos: [10, 0] }, "l1");
    addPoint(m, [5, 5], "p");
    const spots: unknown[] = [];
    const seen: Solve = (sk, o) => (o?.toward && spots.push(o.toward.grabbed), solver.solve(sk, o));
    dragEntity(m, { entity: "l1", from: [2.5, 1], to: [4, 7] }, seen);
    expect(spots.length).toBeGreaterThan(0);
    expect(new Set(spots.map((s) => JSON.stringify(s)))).toEqual(new Set([JSON.stringify({ line: "l1", spot: [0.25, 0.1] })]));
    // A selection moves as one, and a point is no spot of a line.
    spots.length = 0;
    dragEntity(m, { entity: "l1", to: [4, 9], with: ["p"] }, seen);
    dragEntity(m, { entity: "p", to: [1, 2] }, seen);
    expect(spots.length).toBeGreaterThan(0);
    expect(spots.every((s) => s === undefined)).toBe(true);
  });

  // Value: protects=a free point follows the cursor exactly and reports it got all the way; fails_when=the temporary
  // targets are not passed to planegcs, or `reached`/`at` are measured from the wrong start; why_new=sketch.drag is new;
  // seam=SolveOptions.toward; no_claim=snapping on release (upstream drag_end's constraint).
  it("moves a free point to the cursor", () => {
    const ops = sketch();
    must(ops.sketch.point({ point: [5, 5] }, meta(ops, "a point")));
    const r = must(ops.sketch.drag({ entity: "p1", to: [12, -3] }, meta(ops, "move it")));
    expectClose(pos(ops, "p1"), [12, -3], 1e-9);
    expect(r.dragged?.reached).toBeCloseTo(1, 9);
    expectClose(r.dragged!.at, [12, -3], 1e-9);
    expect(r.evaluation.sketch?.status).toBe("ok");
  });

  // Value: protects=a line held at the origin with a 10 mm length turns toward the cursor and its end lands on the circle
  // it can reach, nearest the cursor, the length kept; fails_when=temporaries are added as ordinary constraints (the
  // solve would conflict) or continuation jumps branch; why_new=sketch.drag is new; seam=planegcs temporary subsystem;
  // no_claim=a line grabbed by a spot along it (LineGrab, tested below).
  it("swings a line pinned at the origin toward the cursor, keeping its length", () => {
    const ops = sketch();
    must(ops.sketch.line({ points: [[0, 0], [10, 0]] }, meta(ops, "an arm from the origin")));
    must(ops.sketch.dimension({ entities: ["l1"], value: 10 }, meta(ops, "10 long")));
    const r = must(ops.sketch.drag({ entity: "l1.end", to: [20, 20] }, meta(ops, "lift it")));
    const s = Math.SQRT1_2 * 10;
    expectClose(pos(ops, "l1.end"), [s, s], 1e-6);
    expectClose(length(ops, "l1"), 10, 1e-9);
    expect(r.dragged!.reached).toBeGreaterThan(0.2);
    expect(r.dragged!.reached).toBeLessThan(1);
  });

  // Value: protects=grabbing a line's middle slides both ends by the cursor's move; fails_when=the line path uses the
  // point's own position instead of the grab (`from`); why_new=sketch.drag is new; seam=none; no_claim=rotation under
  // constraints.
  it("slides a free line by the cursor's move", () => {
    const ops = sketch();
    must(ops.sketch.line({ points: [[10, 10], [20, 10]], infer: false }, meta(ops, "a line")));
    const r = must(ops.sketch.drag({ entity: "l1", from: [15, 10], to: [18, 14] }, meta(ops, "slide it")));
    expectClose(pos(ops, "l1.start"), [13, 14], 1e-9);
    expectClose(pos(ops, "l1.end"), [23, 14], 1e-9);
    expectClose(r.dragged!.at, [18, 14], 1e-9);
  });

  // Value: protects=a circle grabbed on its edge keeps its centre and takes the cursor's distance as its radius; an arc
  // grabbed on its edge moves its ends along their rays; fails_when=the round path targets the wrong primitive
  // (circle_radius vs arc_radius) or lets the centre drift; why_new=sketch.drag is new; seam=none; no_claim=ellipses and
  // conics (not ported).
  it("resizes a circle and an arc grabbed on the edge about a centre that stays", () => {
    const ops = sketch();
    must(ops.sketch.circleCenter({ center: [30, 0], radius: 5 }, meta(ops, "a circle")));
    must(ops.sketch.drag({ entity: "c1", from: [35, 0], to: [30, 8] }, meta(ops, "wider")));
    expectClose(radius(ops, "c1"), 8, 1e-9);
    expectClose(pos(ops, "c1.center"), [30, 0], 1e-9);

    must(ops.sketch.arcCenterPoint({ center: [-30, 0], start: [-20, 0], sweep: 90 }, meta(ops, "a quarter arc")));
    must(ops.sketch.drag({ entity: "a1", from: [-30 + 10 * Math.SQRT1_2, 10 * Math.SQRT1_2], to: [-30 + 15 * Math.SQRT1_2, 15 * Math.SQRT1_2] }, meta(ops, "bigger")));
    expectClose(radius(ops, "a1"), 15, 1e-6);
    expectClose(pos(ops, "a1.center"), [-30, 0], 1e-9);
    expectClose(pos(ops, "a1.start"), [-15, 0], 1e-6); // along its ray from the centre
    expectClose(pos(ops, "a1.end"), [-30, 15], 1e-6);
  });

  // Value: protects=a drag that moves nothing (geometry the constraints determine, the fixed origin, a circle whose
  // radius is dimensioned) is refused and lands no step, so neither the UI nor an agent logs a step Undo takes back with
  // nothing to show; fails_when=a temporary target overrides a constraint, or a drag that moved nothing lands;
  // why_new=pre-landing review (NuoCAD deviation: upstream records such a drag); seam=none; no_claim=none.
  it("refuses a drag of geometry its constraints hold, landing nothing", () => {
    const ops = sketch();
    must(ops.sketch.line({ points: [[0, 0], [10, 0]], infer: true }, meta(ops, "a horizontal line from the origin")));
    must(ops.sketch.dimension({ entities: ["l1"], value: 10 }, meta(ops, "10 long")));
    must(ops.sketch.circleCenter({ center: [30, 0], radius: 5 }, meta(ops, "a circle")));
    must(ops.sketch.dimension({ entities: ["c1"], value: 10 }, meta(ops, "10 across")));
    must(ops.sketch.constraintFix({ entity: "c1.center" }, meta(ops, "pin its centre")));
    const before = ops.getState().revision;
    expect(refused(ops.sketch.drag({ entity: "l1.end", to: [3, 7] }, meta(ops, "try")), "BadParams").what).toContain("l1.end cannot move");
    // Pressed beside the line, so the press is not on the grabbed spot of a line that cannot move.
    refused(ops.sketch.drag({ entity: "l1", from: [5, 0.3], to: [5, -0.7] }, meta(ops, "try beside it")), "BadParams");
    refused(ops.sketch.drag({ entity: "origin", to: [3, 7] }, meta(ops, "try the origin")), "BadParams");
    // From its centre (no `from`) and from its edge round to the other side: the circle cannot follow either.
    refused(ops.sketch.drag({ entity: "c1", to: [35, 0] }, meta(ops, "try the circle")), "BadParams");
    refused(ops.sketch.drag({ entity: "c1", from: [35, 0], to: [30, 15] }, meta(ops, "round it goes")), "BadParams");
    expect(ops.getState().revision).toBe(before);
    expectClose(pos(ops, "l1.end"), [10, 0], 1e-9);
    expect(view(ops).report.status).toBe("ok");
  });

  // Value: protects=upstream LineGrab: a line held at one end turns until the spot it was grabbed at is under the cursor,
  // where sliding both ends left that spot short (a 10 mm arm grabbed at its middle and dragged to (0, 5) stands up, its
  // end at (0, 10)); fails_when=the cursor correction is not run, stops after one round, or splits the move between the
  // ends by the wrong weights; why_new=LineGrab is new (it was a noted deviation); seam=SolveOptions.toward;
  // no_claim=upstream's null-space solver (NuoCAD reaches the same pose through planegcs targets).
  it("turns a line held at one end until the grabbed spot is under the cursor", () => {
    const ops = sketch();
    must(ops.sketch.line({ points: [[0, 0], [10, 0]] }, meta(ops, "an arm from the origin")));
    must(ops.sketch.dimension({ entities: ["l1"], value: 10 }, meta(ops, "10 long")));
    const r = must(ops.sketch.drag({ entity: "l1", from: [5, 0], to: [0, 5] }, meta(ops, "stand it up by its middle")));
    expectClose(pos(ops, "l1.start"), [0, 0], 1e-9);
    expectClose(pos(ops, "l1.end"), [0, 10], 1e-5);
    expectClose(r.dragged!.at, [0, 5], 1e-5);
    expect(r.dragged!.reached).toBeCloseTo(1, 5);

    // Free to stretch, the end goes as far as the grabbed middle needs: twice the cursor's way.
    const free = sketch();
    must(free.sketch.line({ points: [[0, 0], [10, 0]] }, meta(free, "a stretchy arm")));
    must(free.sketch.drag({ entity: "l1", from: [5, 0], to: [5, 5] }, meta(free, "lift its middle")));
    expectClose(pos(free, "l1.end"), [10, 10], 1e-5);
  });

  // Value: protects=a spot grabbed beside a held line keeps its offset across the line as the line turns, and a cursor
  // the spot cannot reach leaves it as near as the line allows, reporting partial progress; fails_when=the perpendicular
  // weight is dropped (the spot drifts onto the line) or the correction runs past what the constraints hold;
  // why_new=LineGrab is new; seam=SolveOptions.toward; no_claim=none.
  it("keeps a spot grabbed beside a held line beside it, and stops where the line cannot reach", () => {
    const ops = sketch();
    must(ops.sketch.line({ points: [[0, 0], [10, 0]] }, meta(ops, "an arm from the origin")));
    must(ops.sketch.dimension({ entities: ["l1"], value: 10 }, meta(ops, "10 long")));
    // Grabbed 1 mm above its middle and dragged a quarter turn: the spot lands at (-1, 5), the end at (0, 10).
    const r = must(ops.sketch.drag({ entity: "l1", from: [5, 1], to: [-1, 5] }, meta(ops, "turn it by a spot beside it")));
    expectClose(pos(ops, "l1.end"), [0, 10], 1e-5);
    expectClose(r.dragged!.at, [-1, 5], 1e-5);
    // The spot cannot leave its circle of radius √26 about the origin: dragged to (-1, 8) it stops where that circle is
    // nearest, (-1, 8)·√26/√65.
    const far = must(ops.sketch.drag({ entity: "l1", from: [-1, 5], to: [-1, 8] }, meta(ops, "pull past its reach")));
    const k = Math.sqrt(26 / 65);
    expectClose(far.dragged!.at, [-k, 8 * k], 1e-4);
    expect(far.dragged!.reached).toBeLessThan(0.05);
  });

  // Value: protects=`at` and `reached` measure the grabbed spot (upstream LineGrab, Dragged::at): a line pressed beside
  // it keeps that offset, and a circle reports the spot grabbed on its edge and its radius's progress; fails_when=the
  // grab is measured from the press point projected onto the line, or from the cursor's direction about the centre;
  // why_new=pre-landing review; seam=none; no_claim=partial progress under constraints (the arm test above).
  it("reports the grabbed spot of a line pressed beside it and of a circle's edge", () => {
    const ops = sketch();
    must(ops.sketch.line({ points: [[10, 10], [20, 10]], infer: false }, meta(ops, "a line")));
    const l = must(ops.sketch.drag({ entity: "l1", from: [15, 10.3], to: [16, 9.3] }, meta(ops, "slide it")));
    expectClose(pos(ops, "l1.start"), [11, 9], 1e-9);
    expectClose(l.dragged!.at, [16, 9.3], 1e-9);
    expect(l.dragged!.reached).toBeCloseTo(1, 9);

    must(ops.sketch.circleCenter({ center: [30, 0], radius: 5 }, meta(ops, "a circle")));
    const c = must(ops.sketch.drag({ entity: "c1", from: [35, 0], to: [30, 8] }, meta(ops, "wider")));
    expectClose(c.dragged!.at, [38, 0], 1e-9); // where it was grabbed, at the new radius
    expect(c.dragged!.reached).toBeCloseTo(1, 9);
  });

  // Value: protects=a solver abort partway through a drag ends the drag at the last step that held instead of failing
  // it; fails_when=dragEntity lets the solve's exception escape; why_new=pre-landing review; seam=Solve; no_claim=how
  // replay treats the abort (it does not cache the step, replay.ts).
  it("ends at the last step that held when a solve throws", () => {
    const m = emptySketch();
    addLineAt(m, { pos: [0, 0] }, { pos: [4, 0] }, "l1"); // steps of 1 mm (a quarter of its length)
    let calls = 0;
    const flaky: Solve = (sk, o) => {
      if (++calls > 3) throw new Error("solver abort");
      return solver.solve(sk, o);
    };
    const r = dragEntity(m, { entity: "l1.end", to: [4, 10] }, flaky);
    expectClose(m.points.find((p) => p.id === "l1.end")!.pos, [4, 3], 1e-6);
    expect(r.reached).toBeCloseTo(0.3, 6);
  });

  // Value: protects=continuation: a two-link arm whose elbow is up stays elbow-up when its tip is dragged a long way
  // toward the base, where a single solve from far away may flip it; fails_when=the move is solved in one step or the
  // steps do not start from the previous one; why_new=sketch.drag is new; seam=STEP_FRACTION; no_claim=paths that
  // cross unreachable stretches (upstream's halving and cursor correction).
  it("keeps a two-link arm on the branch it started on", () => {
    const ops = sketch();
    must(ops.sketch.line({ points: [[0, 0], [6, 8], [16, 8]], infer: false }, meta(ops, "an arm with its elbow up")));
    must(ops.sketch.dimension({ entities: ["l1"], value: 10 }, meta(ops, "upper arm")));
    must(ops.sketch.dimension({ entities: ["l2"], value: 10 }, meta(ops, "forearm")));
    must(ops.sketch.drag({ entity: "l2.end", to: [4, -1] }, meta(ops, "fold it")));
    const elbow = pos(ops, "l1.end"), tip = pos(ops, "l2.end");
    expectClose(tip, [4, -1], 1e-6); // reachable: |tip| < 20
    // The elbow stays on the side of the base-to-tip line it started on (left of it, as drawn).
    expect(tip[0] * elbow[1] - tip[1] * elbow[0]).toBeGreaterThan(0);
    expectClose(length(ops, "l1"), 10, 1e-9);
    expectClose(length(ops, "l2"), 10, 1e-9);
  });

  // Value: protects=`with` moves a whole selection by the cursor's move, circles keeping their radii; fails_when=the
  // group path drops a curve's points or lets a radius follow; why_new=sketch.drag is new; seam=none; no_claim=a
  // selection part of which is held back (upstream moves the free part with the pointer).
  it("moves a selection as one", () => {
    const ops = sketch();
    must(ops.sketch.rectangleTwoPoint({ p0: [10, 10], p1: [30, 20] }, meta(ops, "a box")));
    must(ops.sketch.circleCenter({ center: [20, 15], radius: 3 }, meta(ops, "a hole")));
    const lines = view(ops).curves.filter((c) => c.type === "line").map((c) => c.id);
    must(ops.sketch.drag({ entity: lines[0]!, from: [20, 10], to: [25, 5], with: [...lines.slice(1), "c1"] }, meta(ops, "move it all")));
    expectClose(pos(ops, "c1.center"), [25, 10], 1e-9);
    expectClose(radius(ops, "c1"), 3, 1e-9);
    const xs = view(ops).points.filter((p) => p.id !== "origin" && p.id !== "c1.center").map((p) => p.pos);
    expect(Math.min(...xs.map((p) => p[0]))).toBeCloseTo(15, 9);
    expect(Math.max(...xs.map((p) => p[1]))).toBeCloseTo(15, 9);
  });

  // Value: protects=a drag is an ordinary log step: undo takes it back, and replay after an earlier amend runs it again on
  // the sketch as it then stands (it records no decision); fails_when=the drag records positions (a stale decision), or
  // its memo key misses the sketch's state; why_new=sketch.drag is new; seam=replay memo; no_claim=amending the drag.
  it("is undone by undo and replays after an earlier amend", () => {
    const ops = sketch();
    must(ops.sketch.line({ points: [[0, 0], [10, 0]], infer: false }, meta(ops, "an arm from the origin")));
    const dim = must(ops.sketch.dimension({ entities: ["l1"], value: 10 }, meta(ops, "10 long")));
    must(ops.sketch.drag({ entity: "l1.end", to: [0, 30] }, meta(ops, "stand it up")));
    expectClose(pos(ops, "l1.end"), [0, 10], 1e-6);
    must(ops.amend(dim.feature, { value: 25 }, meta(ops, "25 long")));
    expectClose(pos(ops, "l1.end"), [0, 25], 1e-6); // the drag ran again on the longer arm
    must(ops.undo(meta(ops, "not the amend")));
    must(ops.undo(meta(ops, "not the drag")));
    expectClose(pos(ops, "l1.end"), [10, 0], 1e-6);
  });

  // Value: protects=an end dragged onto its own line's other end stops before the line is pressed under 1/1000 of the
  // length it had (the squash guard, ahead of upstream #9062's shrink guard at 1e-4 mm), so the line keeps a direction;
  // fails_when=the squash guard or the halving is dropped (the shrink guard alone lets the 10 mm line reach ~0.0098 mm);
  // why_new=sketch.drag is new; tightened in review (the 1e-4 floor passed with either guard alone); seam=none;
  // no_claim=the arc sweep guard (its own test below).
  it("stops an end before its line is squashed to a point", () => {
    const ops = sketch();
    must(ops.sketch.line({ points: [[10, 10], [20, 10]], infer: false }, meta(ops, "a line")));
    must(ops.sketch.drag({ entity: "l1.end", to: [10, 10] }, meta(ops, "onto its start")));
    expect(length(ops, "l1")).toBeGreaterThanOrEqual(10 * 1e-3);
    expect(length(ops, "l1")).toBeLessThan(0.1);
  });

  // Value: protects=a step that throws some point far away (a far solution) is undone and the drag ends before it
  // (upstream FLUNG); fails_when=flungSince is dropped from the step check, or compares positions with the wrong step;
  // why_new=pre-landing review: no real sketch made planegcs jump that far, so no test reached the guard; seam=Solve (the
  // solve dragEntity is handed, as replay hands it); no_claim=which real sketches fling (none found).
  it("undoes a step that throws geometry far away", () => {
    const m = emptySketch();
    addLineAt(m, { pos: [0, 0] }, { pos: [4, 0] }, "l1"); // steps of 1 mm (a quarter of its length)
    addPoint(m, [1, 1], "q");
    let calls = 0;
    const fling: Solve = (sk, o) => {
      const r = solver.solve(sk, o);
      if (++calls === 3) sk.points.find((p) => p.id === "q")!.pos = [1e9, 0]; // the third step lands far away
      return r;
    };
    const r = dragEntity(m, { entity: "l1.end", to: [4, 10] }, fling);
    expectClose(m.points.find((p) => p.id === "q")!.pos, [1, 1], 1e-9);
    expect(r.reached).toBeGreaterThan(0.2);
    expect(r.reached).toBeLessThan(0.3); // ended before the flung step (at 3 mm of 10)
  });

  // Value: protects=a drag an earlier amend made still replays as an ordinary step that changes nothing (refused only as
  // it lands), so the timeline shows no failed step and results carry no warning; fails_when=the no-move refusal moves
  // back into dragEntity (a throw fails the step on every replay); why_new=pre-landing review fix-check; seam=none;
  // no_claim=amending the drag itself.
  it("replays a drag an earlier amend made still as a step that changes nothing", () => {
    const ops = sketch();
    const line = must(ops.sketch.line({ points: [[0, 0], [10, 0]], infer: false }, meta(ops, "a line")));
    const drag = must(ops.sketch.drag({ entity: "l1.end", to: [20, 0] }, meta(ops, "longer")));
    const amended = must(ops.amend(line.feature, { points: [[0, 0], [20, 0]] }, meta(ops, "draw it that long")));
    expect(amended.warnings).toEqual([]);
    expect(ops.getState().steps.find((x) => x.stepId === drag.feature)?.status).toBe("ok");
    expectClose(pos(ops, "l1.end"), [20, 0], 1e-9);

    // An earlier amend that pins the dragged point: the drag replays still too.
    const ops2 = sketch();
    must(ops2.sketch.line({ points: [[0, 0], [10, 0]], infer: false }, meta(ops2, "a line")));
    const pin = must(ops2.sketch.constraintFix({ entity: "l1.end", fixed: false }, meta(ops2, "not pinned yet")));
    const drag2 = must(ops2.sketch.drag({ entity: "l1.end", to: [10, 5] }, meta(ops2, "lift it")));
    const pinned = must(ops2.amend(pin.feature, { fixed: true }, meta(ops2, "pin it after all")));
    expect(pinned.warnings).toEqual([]);
    expect(ops2.getState().steps.find((x) => x.stepId === drag2.feature)?.status).toBe("ok");
    expectClose(ops2.sketches().at(-1)!.points.find((p) => p.id === "l1.end")!.pos, [10, 0], 1e-9);
  });

  // Value: protects=a drag to where the grab starts asks for no move and is refused as such, not as geometry its
  // constraints hold (a press released on its own spot); fails_when=the zero-length check goes, so the refusal names the
  // constraints for a free line; why_new=pre-landing review (red team); seam=none; no_claim=the UI, which sends no such
  // drag (tests/ui.test.ts).
  it("refuses a drag to where the grab starts as nothing to drag", () => {
    const ops = sketch();
    must(ops.sketch.line({ points: [[10, 10], [20, 10]], infer: false }, meta(ops, "a free line")));
    const before = ops.getState().revision;
    expect(refused(ops.sketch.drag({ entity: "l1", from: [15, 10], to: [15, 10] }, meta(ops, "nowhere")), "BadParams").what).toContain("nothing to drag");
    expect(ops.getState().revision).toBe(before);
  });

  // Value: protects=an arc end dragged round past its own start stops just before it (upstream SWEEP_EPS: the sweep
  // guard), so the arc keeps its sweep direction instead of turning into the long way round; fails_when=wrappedSince is
  // dropped or compares the wrong sweeps (the end then runs through the start and the sweep jumps to nearly a full
  // turn); why_new=the shrink test covers lines only, no test reached the arc sweep guard; seam=none; no_claim=the
  // exact stop (halving resolution) and the radius the arc shrinks to on the way.
  it("stops an arc end before it runs through the arc's start", () => {
    const ops = sketch();
    must(ops.sketch.arcCenterPoint({ center: [0, 0], start: [10, 0], sweep: 90 }, meta(ops, "a quarter arc")));
    const r = must(ops.sketch.drag({ entity: "a1.end", to: [10, -2] }, meta(ops, "round past its start")));
    const [a0, a1] = arcAnglesAt(pos(ops, "a1.center"), pos(ops, "a1.start"), pos(ops, "a1.end"));
    expect(a1 - a0).toBeGreaterThan(0);
    expect(a1 - a0).toBeLessThan(0.05); // stopped at the start, not swept round to nearly 2π
    expect(pos(ops, "a1.end")[1]).toBeGreaterThan(pos(ops, "a1.start")[1]); // still above the start, as drawn
    expect(r.dragged!.reached).toBeGreaterThan(0);
    expect(r.dragged!.reached).toBeLessThan(1);
  });

  // Value: protects=a sketch whose constraints do not solve at all still takes a drag: the move is placed unsolved
  // (upstream leaves the step for the ordinary solve to judge), fixed points stay put, and the conflict is left as it
  // was; fails_when=the unsolved placement is dropped (every step fails, so the drag is refused as moving nothing), or it
  // moves fixed points or resizes a linked circle; why_new=no test drags a sketch that does not solve; seam=none (real conflicting constraints,
  // the real solver); no_claim=the edit's later solve report (replay keeps the step non-strict).
  it("places a drag unsolved when the sketch does not solve", () => {
    const m = emptySketch();
    addLineAt(m, { pos: [0, 0] }, { pos: [10, 0] }, "l1");
    addConstraint(m, { kind: "length", curve: "l1", value: 10 });
    addConstraint(m, { kind: "length", curve: "l1", value: 20 }); // conflicts with the 10
    addPoint(m, [5, 5], "p");
    addPoint(m, [-5, 5], "q", true);
    const at = (id: string) => m.points.find((x) => x.id === id)!.pos;
    expect(solver.solve(structuredClone(m)).status).not.toBe("ok");
    const r = dragEntity(m, { entity: "p", to: [12, -3], with: ["q"] }, (sk, o) => solver.solve(sk, o));
    expectClose(at("p"), [12, -3], 1e-12);
    expectClose(at("q"), [-5, 5], 1e-12); // fixed: placement does not move it
    expectClose(at("l1.end"), [10, 0], 1e-12);
    expect(r.reached).toBeCloseTo(1, 9);
    expectClose(r.at, [12, -3], 1e-12);
    // A circle grabbed on its edge takes the cursor's radius unsolved too, about a centre that stays.
    addCircle(m, { pos: [30, 0] }, 5, "c");
    dragEntity(m, { entity: "c", from: [35, 0], to: [30, 8] }, (sk, o) => solver.solve(sk, o));
    const c = m.curves.find((x) => x.id === "c")!;
    expect(c.type === "circle" ? c.r : NaN).toBeCloseTo(8, 12);
    expectClose(at("c.center"), [30, 0], 1e-12);
    // A linked circle (projected reference geometry) keeps its source's radius, as a fixed point keeps its place.
    const k = addCircle(m, { pos: [60, 0] }, 5, "k");
    m.curves[m.curves.indexOf(k)] = { ...k, link: "j1" };
    m.points = m.points.map((q) => (q.id === k.center ? { ...q, fixed: true, link: "j1" } : q));
    m.links = [{ id: "j1", kind: "project", source: "X", ref: 0 }];
    dragEntity(m, { entity: "k", from: [65, 0], to: [60, 8] }, (sk, o) => solver.solve(sk, o));
    const after = m.curves.find((x) => x.id === "k")!;
    expect(after.type === "circle" ? after.r : NaN).toBe(5);
  });

  // Value: protects=a selection grabbed by a point or by a circle's edge slides as one by the cursor's move (the circle
  // keeps its radius rather than resizing as a lone circle grabbed there would), and `at` follows the grab; fails_when=the
  // `with` plan is skipped for a point or circle grab, the round path wins over the slide, or a point grab reports the
  // point instead of the grabbed spot; why_new=the existing selection test grabs a line only; seam=none; no_claim=a
  // selection part of which is held back.
  it("moves a selection grabbed by a point or by a circle's edge", () => {
    const ops = sketch();
    must(ops.sketch.point({ point: [5, 5] }, meta(ops, "a point")));
    must(ops.sketch.circleCenter({ center: [20, 0], radius: 3 }, meta(ops, "a circle")));
    must(ops.sketch.line({ points: [[-10, -10], [-4, -10]], infer: false }, meta(ops, "a line")));
    const byPoint = must(ops.sketch.drag({ entity: "p1", to: [8, 9], with: ["c1", "l1"] }, meta(ops, "by the point")));
    expectClose(pos(ops, "c1.center"), [23, 4], 1e-9);
    expectClose(pos(ops, "l1.start"), [-7, -6], 1e-9);
    expectClose(pos(ops, "l1.end"), [-1, -6], 1e-9);
    expectClose(radius(ops, "c1"), 3, 1e-9);
    expect(byPoint.dragged!.reached).toBeCloseTo(1, 9);
    expectClose(byPoint.dragged!.at, [8, 9], 1e-9);

    const byCircle = must(ops.sketch.drag({ entity: "c1", from: [26, 4], to: [21, 2], with: ["p1"] }, meta(ops, "by the circle's edge")));
    expectClose(pos(ops, "c1.center"), [18, 2], 1e-9);
    expectClose(radius(ops, "c1"), 3, 1e-9);
    expectClose(pos(ops, "p1"), [3, 7], 1e-9);
    expectClose(pos(ops, "l1.start"), [-7, -6], 1e-9); // not in this selection
    expectClose(byCircle.dragged!.at, [21, 2], 1e-9);
    expect(byCircle.dragged!.reached).toBeCloseTo(1, 9);
  });

  // Value: protects=a drag never lands geometry outside the modelling range: refused when what it asks for (a radius, a
  // selection's slide) lies outside, and when the constraints would carry a point outside; fails_when=only `from`/`to` are
  // range-checked (a circle took a 2.8 km radius in review), or the result check goes; why_new=pre-landing review
  // (Codex); seam=none; no_claim=other commands' range checks.
  it("refuses a drag that would put geometry outside the modelling range", () => {
    const ops = sketch();
    must(ops.sketch.circleCenter({ center: [-999999, -999999], radius: 1 }, meta(ops, "a circle in a far corner")));
    must(ops.sketch.point({ point: [999990, 5] }, meta(ops, "a point near the edge")));
    must(ops.sketch.point({ point: [10, 5] }, meta(ops, "a point")));
    const before = ops.getState().revision;
    expect(refused(ops.sketch.drag({ entity: "c1", from: [-999998, -999999], to: [1000000, 1000000] }, meta(ops, "huge")), "BadParams").what).toContain("would put c1 outside the modelling range"); // refused before any solve
    refused(ops.sketch.drag({ entity: "p2", to: [30, 5], with: ["p1"] }, meta(ops, "slide both")), "BadParams"); // p1 to 1000010
    expect(ops.getState().revision).toBe(before);
    expect(radius(ops, "c1")).toBeCloseTo(1, 12);

    // In range as asked, but a 10 mm line carries its far end past the edge.
    must(ops.sketch.line({ points: [[999980, -50], [999990, -50]], infer: true }, meta(ops, "a short line at the edge")));
    must(ops.sketch.dimension({ entities: ["l1"], value: 10 }, meta(ops, "10 long")));
    expect(refused(ops.sketch.drag({ entity: "l1.start", to: [999995, -50] }, meta(ops, "push it out")), "BadParams").what).toContain("modelling range");
    expectClose(pos(ops, "l1.end"), [999990, -50], 1e-6);
  });

  // Value: protects=the range check judges only what the drag moved: geometry already outside the range (constraints can
  // put it there) does not block dragging other geometry; fails_when=the check covers the whole sketch (every drag in it
  // refused); why_new=pre-landing review fix-check; seam=Solve (dragEntity on a model, as replay hands it);
  // no_claim=how geometry got outside (a solve the range does not bound).
  it("lets geometry already outside the range stay out of a drag's way", () => {
    const m = emptySketch();
    addPoint(m, [1.5e6, 0], "far"); // outside, as a solve may have left it
    addPoint(m, [5, 5], "p");
    const r = dragEntity(m, { entity: "p", to: [12, -3] }, (sk, o) => solver.solve(sk, o));
    expectClose(m.points.find((x) => x.id === "p")!.pos, [12, -3], 1e-9);
    expect(r.still).toBeUndefined();
  });

  // Value: protects=a circle or arc edge dragged onto its centre is refused with the reason (upstream keeps the radius
  // there), not as a drag to where the grab started; fails_when=the zero-length refusal loses its centre case;
  // why_new=pre-landing review (Codex); seam=none; no_claim=upstream's own reply (it records a no-op drag).
  it("says why an edge dragged onto its centre does nothing", () => {
    const ops = sketch();
    must(ops.sketch.circleCenter({ center: [30, 0], radius: 5 }, meta(ops, "a circle")));
    expect(refused(ops.sketch.drag({ entity: "c1", from: [35, 0], to: [30, 0] }, meta(ops, "onto its centre")), "BadParams").what).toContain("centre of c1");
  });

  // Value: protects=a selection that names a circle twice (or the grabbed circle again) still drags: its radius is held
  // once; fails_when=the selection's radii are a list (planegcs refuses the duplicate pin id, every step throws, and the
  // free circle is refused as held by its constraints); why_new=pre-landing review (adversarial); seam=none; no_claim=the
  // UI, which sends no duplicates.
  it("drags a selection that names a circle twice", () => {
    const ops = sketch();
    must(ops.sketch.circleCenter({ center: [30, 0], radius: 5 }, meta(ops, "a circle")));
    must(ops.sketch.circleCenter({ center: [50, 0], radius: 3 }, meta(ops, "another")));
    must(ops.sketch.drag({ entity: "c1", from: [35, 0], to: [35, 4], with: ["c2", "c2"] }, meta(ops, "both, twice")));
    expectClose(pos(ops, "c1.center"), [30, 4], 1e-9);
    expectClose(pos(ops, "c2.center"), [50, 4], 1e-9);
    must(ops.sketch.drag({ entity: "c1", from: [35, 4], to: [35, 8], with: ["c1"] }, meta(ops, "itself again")));
    expectClose(pos(ops, "c1.center"), [30, 8], 1e-9);
    expect(radius(ops, "c1")).toBeCloseTo(5, 9);
  });

  // Value: protects=bad params are typed refusals that land nothing; fails_when=the params check misses `to`, `from` or
  // `with`, or an unknown entity lands as a failed step; why_new=sketch.drag is new; seam=none; no_claim=none.
  it("refuses bad params and unknown entities", () => {
    const ops = sketch();
    must(ops.sketch.point({ point: [5, 5] }, meta(ops, "a point")));
    const before = ops.getState().revision;
    refused(ops.execute("sketch.drag", { entity: "p1" }, meta(ops, "no target")), "BadParams");
    refused(ops.execute("sketch.drag", { entity: "p1", to: [1, 2], from: "here" }, meta(ops, "bad grab")), "BadParams");
    refused(ops.execute("sketch.drag", { entity: "p1", to: [1, 2], with: "p2" }, meta(ops, "bad with")), "BadParams");
    refused(ops.execute("sketch.drag", { to: [1, 2] }, meta(ops, "nothing")), "BadParams");
    expect(ops.execute("sketch.drag", { entity: "p9", to: [1, 2] }, meta(ops, "no such point")).ok).toBe(false);
    expect(ops.getState().revision).toBe(before);
  });
});

// The snap a drag lets go on (upstream drag_snap.rs release() and sketch.drag_end's `constraint`): NuoCAD lands it in the
// drag's own step as sketch.drag `constraint`, so Undo takes back the drag and its constraint together, as upstream's
// drag_end truncates them into the drag's undo step. Expected values are analytic (where the constraint then holds the
// point).
describe("sketch.drag with the constraint of a snap", () => {
  /** Two free lines: l1 along y = 0 from x 20 to 30, l2 up and to the right of it. */
  function twoLines(): PilotCadOps {
    const ops = sketch();
    must(ops.sketch.line({ points: [[20, 0], [30, 0]] }, meta(ops, "l1")));
    must(ops.sketch.line({ points: [[40, 5], [50, 15]] }, meta(ops, "l2")));
    return ops;
  }

  function kinds(ops: PilotCadOps): string[] {
    return view(ops).constraints.map((c) => c.kind.kind);
  }

  // Value: protects=letting go on a point ties the dragged end to it (Coincident) in the drag's step, so the end follows
  // the point afterwards and one Undo takes back both; fails_when=`constraint` is ignored, lands as a step of its own, or
  // its id is not reported; why_new=drag snapping is new; seam=sketch.drag `constraint`; no_claim=the UI's snap search
  // (tests/ui.test.ts).
  it("ties an end let go on a point to it, in the drag's one step", () => {
    const ops = twoLines();
    const entries = ops.entries().length;
    const r = must(ops.sketch.drag({ entity: "l2.start", to: [30, 0], constraint: { command: "sketch.constraint.coincident", params: { a: "l2.start", b: "l1.end" } } }, meta(ops, "onto l1's end")));
    expect(ops.entries().length).toBe(entries + 1);
    const id = r.dragged?.snap?.constraint;
    expect(id).toBeDefined();
    expect(view(ops).constraints.find((c) => c.id === id)?.kind.kind).toBe("coincident");
    // The reply's `created` names the snap's constraint, as any step's names what it made.
    expect(r.created?.constraints).toEqual([id]);
    expectClose(pos(ops, "l2.start"), [30, 0], 1e-9);
    must(ops.sketch.drag({ entity: "l1.end", to: [30, 10] }, meta(ops, "lift l1's end")));
    expectClose(pos(ops, "l2.start"), [30, 10], 1e-6);
    must(ops.undo(meta(ops, "not the lift")));
    must(ops.undo(meta(ops, "not the snap")));
    expectClose(pos(ops, "l2.start"), [40, 5], 1e-9);
    expect(kinds(ops)).not.toContain("coincident");
  });

  // Value: protects=letting go on a line's middle holds the end there (MidPoint) and on a curve keeps it on the curve
  // (Coincident with a curve), the two other targets drag_snap.rs release() names; fails_when=the nested command's params
  // are passed wrongly or the constraint is solved away; why_new=drag snapping is new; seam=sketch.drag `constraint`;
  // no_claim=lining up (adds no constraint).
  it("holds an end let go on a line's middle or on a circle there", () => {
    const ops = twoLines();
    must(ops.sketch.circleCenter({ center: [0, -30], radius: 5 }, meta(ops, "a circle")));
    must(ops.sketch.drag({ entity: "l2.start", to: [25, 0], constraint: { command: "sketch.constraint.midpoint", params: { point: "l2.start", line: "l1" } } }, meta(ops, "onto l1's middle")));
    must(ops.sketch.drag({ entity: "l1.end", to: [40, 0] }, meta(ops, "longer l1")));
    const a = pos(ops, "l1.start"), b = pos(ops, "l1.end");
    expectClose(pos(ops, "l2.start"), [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], 1e-6);
    expectClose(b, [40, 0], 1e-6);
    must(ops.sketch.drag({ entity: "l2.end", to: [5, -30], constraint: { command: "sketch.constraint.coincident", params: { a: "l2.end", b: "c1" } } }, meta(ops, "onto the circle")));
    must(ops.sketch.drag({ entity: "c1", from: [0, -25], to: [0, -22] }, meta(ops, "a bigger circle")));
    expectClose(radius(ops, "c1"), 8, 1e-6);
    const e = pos(ops, "l2.end");
    expect(Math.hypot(e[0], e[1] + 30)).toBeCloseTo(8, 6);
  });

  // Value: protects=a snap constraint the sketch cannot take is dropped and the drag kept, with the reason in the reply
  // (upstream drag_end keeps the drag and answers {error}); fails_when=the conflicting constraint is kept (the sketch no
  // longer solves) or the whole drag is refused; why_new=drag snapping is new; seam=sketch.drag `constraint`;
  // no_claim=redundant constraints (kept, as the constraint commands keep them).
  it("drops a snap constraint the sketch cannot take and keeps the drag", () => {
    const ops = twoLines();
    must(ops.sketch.constraintFix({ entity: "l1.end" }, meta(ops, "pin l1's end")));
    must(ops.sketch.dimension({ entities: ["l2"], value: 10 }, meta(ops, "l2 10 long")));
    must(ops.sketch.constraintFix({ entity: "l2.end" }, meta(ops, "pin l2's end")));
    const r = must(ops.sketch.drag({ entity: "l2.start", to: [30, 0], constraint: { command: "sketch.constraint.coincident", params: { a: "l2.start", b: "l1.end" } } }, meta(ops, "toward l1's end")));
    expect(r.dragged?.snap?.error).toContain("over-constrain");
    expect(kinds(ops)).not.toContain("coincident");
    expect(length(ops, "l2")).toBeCloseTo(10, 6);
    expect(view(ops).report.status).toBe("ok");
    // A constraint naming what is not there is dropped the same way.
    const missing = must(ops.sketch.drag({ entity: "l1.start", to: [20, 3], constraint: { command: "sketch.constraint.coincident", params: { a: "l1.start", b: "p99" } } }, meta(ops, "onto nothing")));
    expect(missing.dragged?.snap?.error).toContain("p99");
    expectClose(pos(ops, "l1.start"), [20, 3], 1e-9);
  });

  // Generated by /ship coverage audit.
  // Value: protects=a snap constraint that holds only by shrinking a curve to nothing is dropped, the sketch put back as
  // the drag left it and the reason in the reply (snapOnRelease's `collapsed` check, upstream drag_end);
  // fails_when=snapOnRelease stops checking `collapsed`, so a zero-length line lands, or the undo leaves the solve's
  // collapse in place; why_new=the drop test above reaches only the conflict and the missing-entity paths;
  // seam=sketch.drag `constraint`; no_claim=which constraints collapse rather than conflict (the solver's).
  it("drops a snap constraint that holds only by shrinking a line to nothing", () => {
    const ops = twoLines();
    const r = must(ops.sketch.drag({ entity: "l2.start", to: [45, 5], constraint: { command: "sketch.constraint.coincident", params: { a: "l2.start", b: "l2.end" } } }, meta(ops, "onto its own end")));
    expect(r.dragged?.snap?.error).toContain("shrinking a curve to nothing");
    expect(r.created?.constraints ?? []).toEqual([]);
    expect(kinds(ops)).not.toContain("coincident");
    expectClose(pos(ops, "l2.start"), [45, 5], 1e-9);
    expect(length(ops, "l2")).toBeCloseTo(Math.hypot(5, 10), 6);
  });

  // Value: protects=the drag's step keeps its snap constraint's id through an amend of an earlier step and a fresh replay
  // of the log, so a later step naming that id (a delete) still finds it (guide §10: a port that changes what a step
  // records is tested amended and replayed); fails_when=the drag records no decision (the snap is minted again above the
  // amended step's floor: k1 becomes k3, the delete fails and the deleted tie comes back), or a recorded drag stops
  // moving on replay; why_new=/ship Step 11 (Codex reproduced the resurrected delete); seam=replay decisions and
  // DocumentLog; no_claim=a snap whose recorded constraint an amend makes conflict (dropped as on landing).
  it("keeps its constraint's id after an earlier amend and from the log", () => {
    const ops = twoLines();
    const l1 = ops.foldedSteps().find((s) => s.command === "sketch.line")!.stepId;
    const r = must(ops.sketch.drag({ entity: "l2.start", to: [30, 0], constraint: { command: "sketch.constraint.coincident", params: { a: "l2.start", b: "l1.end" } } }, meta(ops, "onto l1's end")));
    const snapId = r.dragged!.snap!.constraint!;
    expect(r.dragged!.snap!.constraints).toEqual([snapId]);
    const dim = must(ops.sketch.dimension({ entities: ["l2"], value: 12 }, meta(ops, "l2 12 long")));
    const dimId = dim.created!.dimensions[0]!;
    const ids = view(ops).constraints.map((c) => c.id);
    must(ops.amend(l1, { points: [[20, 0], [35, 0]] }, meta(ops, "a longer l1")));
    expect(view(ops).constraints.map((c) => c.id)).toEqual(ids);
    expect(view(ops).constraints.find((c) => c.id === snapId)?.kind.kind).toBe("coincident");
    expect(ids).toContain(dimId);
    // The drag runs again to [30, 0] and its constraint then meets l1's moved end, wherever the solve puts the two.
    expectClose(pos(ops, "l2.start"), pos(ops, "l1.end"), 1e-6);
    expect(length(ops, "l2")).toBeCloseTo(12, 6);
    const log = new DocumentLog();
    for (const e of ops.entries()) log.append(e.entry);
    const fresh = [...new Replayer(kernel, solver).replay(log.fold()).sketches.values()][0]!;
    expect(fresh.model.constraints.map((c) => c.id)).toEqual(ids);
    expectClose(fresh.model.points.find((p) => p.id === "l2.start")!.pos, pos(ops, "l2.start"), 1e-9);

    // Codex's sequence: the snap deleted, then an earlier step amended again. The delete still takes the snap's tie.
    must(ops.sketch.delete({ entities: [snapId] }, meta(ops, "not tied")));
    must(ops.amend(l1, { points: [[20, 0], [32, 0]] }, meta(ops, "l1 a little shorter")));
    expect(kinds(ops)).toEqual(["length"]);
    expect(ops.getState().steps.every((s) => s.status === "ok")).toBe(true);
  });

  // Value: protects=a snap that ties a point where it is already held (a point slid along the line it is on) adds no
  // constraint, so sliding it again and again leaves one tie, not one per drag; fails_when=snapOnRelease keeps a constraint
  // that removes no degree of freedom (planegcs then flags the older tie as redundant, not the new one); why_new=/ship
  // pre-landing review (red team, QA capture 004); seam=none; no_claim=the UI's snap search (tests/ui.test.ts).
  it("adds nothing when a point slides along the line it is already on", () => {
    const ops = twoLines();
    must(ops.sketch.point({ point: [24, 0] }, meta(ops, "a point")));
    const p = view(ops).points.at(-1)!.id;
    must(ops.sketch.constraintCoincident({ a: p, b: "l1" }, meta(ops, "on l1")));
    const ties = () => view(ops).constraints.filter((k) => k.kind.kind === "point_on_curve").length;
    for (const x of [25, 27]) {
      const r = must(ops.sketch.drag({ entity: p, to: [x, 0], constraint: { command: "sketch.constraint.coincident", params: { a: p, b: "l1" } } }, meta(ops, `slide to ${x}`)));
      expect(r.dragged?.snap).toEqual({});
      expectClose(pos(ops, p), [x, 0], 1e-9);
    }
    expect(ties()).toBe(1);
  });

  // Value: protects=the reply names every constraint the snap's command added (a Fix of two points adds two), so `{}`
  // means only that nothing was added; fails_when=the reply reads only the command's main constraint id, which a Fix of
  // several points does not have; why_new=/ship Step 11 (Codex); seam=none; no_claim=which commands the UI sends (only
  // Coincident and MidPoint).
  it("names every constraint a snap's command added", () => {
    const ops = twoLines();
    const r = must(ops.sketch.drag({ entity: "l1.end", to: [31, 1], constraint: { command: "sketch.constraint.fix", params: { entities: ["l1.start", "l1.end"] } } }, meta(ops, "pin both ends")));
    const snap = r.dragged!.snap!;
    expect(snap.constraints).toHaveLength(2);
    expect(snap.constraint).toBe(snap.constraints![0]);
    expect(kinds(ops)).toEqual(["fix", "fix"]);
    expect(r.created!.constraints).toEqual(snap.constraints);
  });

  // Value: protects=amending the drag step itself keeps the snap's recorded id in the reply as in the sketch, so an agent
  // can delete what `dragged.snap` names; fails_when=adoptIds renames the model and `created` but not `dragged.snap`
  // (the reply names the re-minted k3 while the sketch holds k1); why_new=/ship fix-check note; seam=none;
  // no_claim=amends of other steps (the id test above).
  it("names the recorded id in the reply when the drag step itself is amended", () => {
    const ops = twoLines();
    const step = must(ops.sketch.drag({ entity: "l2.start", to: [30, 0], constraint: { command: "sketch.constraint.coincident", params: { a: "l2.start", b: "l1.end" } } }, meta(ops, "onto l1's end")));
    must(ops.sketch.constraintHorizontalVertical({ line: "l1" }, meta(ops, "l1 level")));
    const r = must(ops.amend(step.feature, { entity: "l2.start", from: [40, 5], to: [30, 0], constraint: { command: "sketch.constraint.coincident", params: { a: "l2.start", b: "l1.end" } } }, meta(ops, "from where it was grabbed")));
    const snap = r.dragged!.snap!;
    expect(snap.constraint).toBe(step.dragged!.snap!.constraint);
    expect(view(ops).constraints.find((c) => c.id === snap.constraint)?.kind.kind).toBe("coincident");
    expect(snap.constraints).toEqual(r.created!.constraints);
  });

  // Value: protects=a snap costs one solve more than the same drag without one (the snap's solve stands for the step's
  // own, which replay would otherwise run again), so each snapped preview frame is not three solves dearer; fails_when=
  // replay solves a model the snap already solved, or snapOnRelease drops its report; why_new=/ship review note (the
  // preview cost); seam=a counting solver; no_claim=wall-clock time on large sketches.
  it("solves a snapped drag once more than the same drag without a snap", () => {
    const solves = (snap: boolean): number => {
      let n = 0;
      const counting = { ...solver, solve: (m: Parameters<typeof solver.solve>[0], o?: Parameters<typeof solver.solve>[1]) => (n++, solver.solve(m, o)) };
      const ops = new PilotCadOps(kernel, counting);
      must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
      must(ops.sketch.line({ points: [[20, 0], [30, 0]] }, meta(ops, "l1")));
      must(ops.sketch.line({ points: [[40, 5], [50, 15]] }, meta(ops, "l2")));
      n = 0;
      must(ops.sketch.drag({ entity: "l2.start", to: [30, 0], ...(snap ? { constraint: { command: "sketch.constraint.coincident", params: { a: "l2.start", b: "l1.end" } } } : {}) }, meta(ops, "drag")));
      return n;
    };
    expect(solves(true) - solves(false)).toBe(1);
  });

  // Value: protects=a `constraint` that is not a sketch.constraint.* call with that command's params is refused before
  // anything lands (the hostile-params rule for the new key); fails_when=any sketch edit could ride a drag, or the nested
  // params skip their command's checks; why_new=drag snapping is new; seam=cadops param checks; no_claim=none.
  it("refuses a constraint that is not a sketch constraint call", () => {
    const ops = twoLines();
    const before = ops.getState().revision;
    const drag = (constraint: unknown) => ops.execute("sketch.drag", { entity: "l2.start", to: [30, 0], constraint }, meta(ops, "try"));
    refused(drag({ command: "sketch.line", params: { points: [[0, 0], [1, 1]] } }), "BadParams");
    refused(drag({ command: "sketch.constraint.coincident", params: { a: "l2.start", b: "l1.end", z: 1 } }), "BadParams");
    refused(drag({ command: "sketch.constraint.coincident", params: { a: 7, b: "l1.end" } }), "BadParams");
    refused(drag({ command: "sketch.constraint.coincident", extra: true }), "BadParams");
    refused(drag("sketch.constraint.coincident"), "BadParams");
    // Generated by /ship coverage audit: an unknown sketch.constraint.* command and params that are no object.
    refused(drag({ command: "sketch.constraint.bogus", params: {} }), "BadParams");
    refused(drag({ command: "sketch.constraint.coincident", params: null }), "BadParams");
    refused(drag({ command: "sketch.constraint.coincident", params: ["l2.start", "l1.end"] }), "BadParams");
    // Params are required, and checked as the command checks them: a snap with missing keys never lands its drag.
    refused(drag({ command: "sketch.constraint.coincident" }), "BadParams");
    refused(drag({ command: "sketch.constraint.coincident", params: {} }), "BadParams");
    expect(ops.getState().revision).toBe(before);
    // null is no constraint, as upstream's drag_end takes it.
    must(drag(null));
    expect(kinds(ops)).not.toContain("coincident");
  });
});

describe("sketch.drag from upstream's later drag fixes", () => {
  // Value: protects=upstream a2ae3ffb (#4925): an end of a line tangent to a free circle, dragged off the line, goes where
  // dragged and the line's other end stays still (the circle takes the change); the sketch still solves; fails_when=the
  // solve spreads the change over the far end (0.54 mm for this 5 mm pull before the fix); why_new=package 7 ("With the
  // sketcher's next units" TODO); seam=dragEntity's held far ends (SolveOptions.hold).
  it("keeps the far end of a tangent line still", () => {
    const ops = sketch();
    const c = must(ops.sketch.circleCenter({ center: [0, 0], radius: 10 }, meta(ops, "a circle"))).created!.curves[0]!;
    const l = must(ops.sketch.line({ points: [[-20, 10], [20, 10]], infer: false, connect: false }, meta(ops, "a line"))).created!.curves[0]!;
    must(ops.sketch.constraintTangent({ a: l, b: c }, meta(ops, "tangent")));
    const line = view(ops).curves.find((x) => x.id === l) as { start: string; end: string };
    must(ops.sketch.drag({ entity: `${l}.end`, to: [5, 12] }, meta(ops, "pull its end")));
    expectClose(pos(ops, line.start), [-20, 10], 1e-7);
    expectClose(pos(ops, line.end), [5, 12], 1e-6);
    expect(view(ops).report.status).toBe("ok");
  });

  // Value: protects=upstream keep_line_ends' fallback (sketch_drag.rs held: "only when that can't be solved lets them
  // move"): an end of a line tangent to a circle of fixed centre and size, dragged off the line, still gets where it is
  // dragged, the far end moving because nothing else can take the change; fails_when=the held-far-end attempt is kept
  // although the soft drag target was not met (NuoCAD's `toward` is soft where upstream applies the path exactly), so the
  // end stalls (origin/main reached [20, 20]; the branch reached 4 % and left it at [16.2, 1.7]); why_new=the test above
  // has a free circle, so the held attempt always meets the target; seam=none; no_claim=which way the far end moves.
  it("lets the far end of a tangent line move when the curve it touches cannot", () => {
    const ops = sketch();
    const c = must(ops.sketch.circleCenter({ center: [0, 0], radius: 10 }, meta(ops, "a circle"))).created!.curves[0]!;
    must(ops.sketch.constraintFix({ entities: [`${c}.center`] }, meta(ops, "pin its centre")));
    must(ops.sketch.dimension({ entities: [c], value: 10 }, meta(ops, "its size")));
    const l = must(ops.sketch.line({ points: [[-20, 10], [20, 10]], infer: false, connect: false }, meta(ops, "a line"))).created!.curves[0]!;
    must(ops.sketch.constraintTangent({ a: l, b: c }, meta(ops, "tangent")));
    const line = view(ops).curves.find((x) => x.id === l) as { start: string; end: string };
    const r = must(ops.sketch.drag({ entity: `${l}.end`, to: [20, 20] }, meta(ops, "pull its end up")));
    expect(r.dragged!.reached).toBeGreaterThan(0.99);
    expectClose(pos(ops, line.end), [20, 20], 1e-6);
    // Still tangent: the line's distance from the fixed centre is the circle's radius.
    const [a, b] = [pos(ops, line.start), pos(ops, line.end)];
    expect(Math.abs(a[0] * b[1] - a[1] * b[0]) / Math.hypot(b[0] - a[0], b[1] - a[1])).toBeCloseTo(radius(ops, c), 6);
    expect(view(ops).report.status).toBe("ok");
  });

  // Value: protects=upstream 60efbe39 (#4585): two parallelogram linkages each held parallel and equal on both pairs of
  // sides (redundant constraints), the upper hanging off the lower one's moving side and tied to a fixed pivot by a
  // 30 mm rod, one degree of freedom: its free corner and its bottom side, dragged, follow most of the way and every
  // constraint still holds; fails_when=planegcs's rank analysis under the drag's targets takes the redundant constraints
  // for independent rows and nothing moves ("its constraints hold it where it is"); why_new=package 7; seam=dragEntity's
  // solve without the constraints planegcs names redundant; no_claim=grabbing a side link (left, upper bottom), which
  // planegcs still refuses (TODOS.md).
  it("moves a linkage held by redundant parallelograms", () => {
    const ops = sketch();
    const at = (deg: number, r: number): [number, number] => [Math.cos((deg * Math.PI) / 180) * r, Math.sin((deg * Math.PI) / 180) * r];
    const add = (a: readonly [number, number], b: readonly [number, number]): [number, number] => [a[0] + b[0], a[1] + b[1]];
    const p1 = at(147.7, 80), mid = add(p1, [0, 20]), r = add(mid, at(20, 80));
    const [bot, left, top, right] = must(ops.sketch.line({ points: [[0, 0], p1, mid, [0, 20], [0, 0]], infer: false }, meta(ops, "the lower one"))).created!.curves as string[];
    const [ubot, uright, utop, uleft] = must(ops.sketch.line({ points: [`${left}.end`, r, add(r, [0, 20]), add(mid, [0, 20]), `${left}.end`], infer: false }, meta(ops, "the upper one"))).created!.curves as string[];
    const [rod] = must(ops.sketch.line({ points: [`${ubot}.end`, add(r, at(-70, 30))], infer: false }, meta(ops, "the rod"))).created!.curves as string[];
    must(ops.sketch.constraintFix({ entities: [`${bot}.start`, `${rod}.end`] }, meta(ops, "the pivots")));
    must(ops.sketch.constraintHorizontalVertical({ line: right! }, meta(ops, "upright")));
    for (const [l, v] of [[right, 20], [bot, 80], [ubot, 80], [uleft, 20], [rod, 30]] as const) must(ops.sketch.dimension({ entities: [l!], value: v }, meta(ops, "a length")));
    const pairs = [[top, bot], [left, right], [utop, ubot], [uright, uleft]] as const;
    for (const [a, b] of pairs) {
      must(ops.sketch.constraintParallel({ a: a!, b: b! }, meta(ops, "parallel")));
      must(ops.sketch.constraintEqual({ a: a!, b: b! }, meta(ops, "equal")));
    }
    must(ops.sketch.constraintParallel({ a: uleft!, b: left! }, meta(ops, "the upper one upright too")));
    expect([view(ops).report.status, view(ops).report.dof]).toEqual(["ok", 1]);
    const ends = (l: string) => {
      const c = view(ops).curves.find((x) => x.id === l) as { start: string; end: string };
      return [pos(ops, c.start), pos(ops, c.end)] as const;
    };
    const side = (l: string): [number, number] => {
      const [a, b] = ends(l);
      return [b[0] - a[0], b[1] - a[1]];
    };
    /** The largest error of the lengths, the pairs' equal and parallel sides and the pivots. */
    const error = () => {
      let e = Math.hypot(...ends(bot!)[0]); // the fixed pivot at the origin
      for (const [l, v] of [[bot, 80], [ubot, 80], [uleft, 20], [rod, 30]] as const) e = Math.max(e, Math.abs(Math.hypot(...side(l!)) - v));
      for (const [a, b] of pairs) {
        const [sa, sb] = [side(a!), side(b!)];
        e = Math.max(e, Math.abs(Math.hypot(...sa) - Math.hypot(...sb)), Math.abs(sa[0] * sb[1] - sa[1] * sb[0]) / Math.hypot(...sb));
      }
      return e;
    };
    const corner = ends(bot!)[1];
    const r1 = must(ops.sketch.drag({ entity: `${bot}.end`, to: [corner[0] + 2, corner[1] + 2] }, meta(ops, "the free corner")));
    expect(r1.dragged!.reached).toBeGreaterThan(0.8);
    expect(error()).toBeLessThan(1e-6);
    const [a, b] = ends(bot!);
    const grab: [number, number] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const r2 = must(ops.sketch.drag({ entity: bot!, from: grab, to: [grab[0] + 2, grab[1] + 2] }, meta(ops, "the bottom side")));
    expect(r2.dragged!.reached).toBeGreaterThan(0.8);
    expect(error()).toBeLessThan(1e-6);
    expect(view(ops).report.status).toBe("ok");
  });

  // Value: protects=dragEntity's solve without redundant constraints drops one of a duplicated pair, never both: planegcs
  // names a set whose removal leaves the rest independent, so the drag still keeps the lines equal and parallel;
  // fails_when=withoutRedundant drops every constraint of a dependent group; why_new=/code-review finding; seam=Solve;
  // no_claim=which of the pair planegcs names.
  it("keeps a duplicated constraint through a drag", () => {
    const m = emptySketch();
    const a = addLineAt(m, { pos: [0, 0] }, { pos: [10, 0] }, "l1");
    const b = addLineAt(m, { pos: [0, 5] }, { pos: [10, 5] }, "l2");
    for (const kind of ["parallel", "parallel", "equal", "equal"] as const) addConstraint(m, { kind, a: a.id, b: b.id });
    expect(solver.solve(structuredClone(m)).redundant).toHaveLength(2); // one of each pair
    const r = dragEntity(m, { entity: "l1.end", to: [14, 3] }, (sk, o) => solver.solve(sk, o));
    expect(r.reached).toBeGreaterThan(0.99);
    const side = (id: string): [number, number] => {
      const c = m.curves.find((x) => x.id === id) as { start: string; end: string };
      const [p, q] = [m.points.find((x) => x.id === c.start)!.pos, m.points.find((x) => x.id === c.end)!.pos];
      return [q[0] - p[0], q[1] - p[1]];
    };
    const [u, v] = [side("l1"), side("l2")];
    expect(Math.hypot(...u)).toBeCloseTo(Math.hypot(...v), 6);
    expect(u[0] * v[1] - u[1] * v[0]).toBeCloseTo(0, 6);
  });

  // Value: protects=the drag's cost: a caller that knows the sketch's last solve named nothing redundant (replay passes
  // it) spares every drag, and every drag preview, the solve of a copy that looks for redundant constraints, and the
  // geometry comes out the same; fails_when=dragEntity ignores the hint; why_new=/code-review finding (a structuredClone
  // and a solve per pointer move); seam=Solve; no_claim=a sketch whose last solve did not hold (no hint is passed then).
  it("skips the search for redundant constraints when the last solve named none", () => {
    const drag = (known?: readonly string[]) => {
      const m = emptySketch();
      addLineAt(m, { pos: [0, 0] }, { pos: [10, 0] }, "l1");
      addLineAt(m, { pos: [0, 5] }, { pos: [10, 5] }, "l2");
      addConstraint(m, { kind: "parallel", a: "l1", b: "l2" });
      let calls = 0;
      dragEntity(m, { entity: "l1.end", to: [10, 6] }, (sk, o) => (calls++, solver.solve(sk, o)), known);
      return { calls, at: m.points.find((p) => p.id === "l1.end")!.pos };
    };
    const searched = drag(), hinted = drag([]);
    expect(hinted.calls).toBe(searched.calls - 1);
    expectClose(hinted.at, searched.at, 1e-9);
  });
});

// Upstream #37854 (held_radius): the geometry and the expected positions are its sketch_ux_tests.rs cases.
describe("sketch.drag of a circle or arc whose radius is held", () => {
  const dimensioned = () => {
    const ops = sketch();
    must(ops.sketch.circleCenter({ center: [60, 0], radius: 3 }, meta(ops, "a circle")));
    must(ops.sketch.dimension({ entities: ["c1"], value: 6 }, meta(ops, "6 across")));
    return ops;
  };

  it("moves a dimensioned circle grabbed on its edge by the cursor's move", () => {
    const ops = dimensioned();
    const r = must(ops.sketch.drag({ entity: "c1", from: [63, 0], to: [70, 20] }, meta(ops, "by its edge")));
    expectClose(pos(ops, "c1.center"), [67, 20], 1e-9);
    expectClose(radius(ops, "c1"), 3, 1e-9);
    expect(r.dragged?.reached).toBeCloseTo(1, 9);
    expectClose(r.dragged!.at, [70, 20], 1e-9);
  });

  it("rolls a tangent circle to where a drag of its centre by the same move takes it", () => {
    const rolled = (params: { entity: string; from: [number, number]; to: [number, number] }) => {
      const ops = sketch();
      must(ops.sketch.circleCenter({ center: [0, 0], radius: 20 }, meta(ops, "the big circle")));
      must(ops.sketch.constraintFix({ entity: "c1.center" }, meta(ops, "its centre pinned")));
      must(ops.sketch.dimension({ entities: ["c1"], value: 40 }, meta(ops, "40 across")));
      must(ops.sketch.circleCenter({ center: [23, 0], radius: 3 }, meta(ops, "the small one")));
      must(ops.sketch.constraintTangent({ a: "c1", b: "c2" }, meta(ops, "touching")));
      must(ops.sketch.dimension({ entities: ["c2"], value: 6 }, meta(ops, "6 across")));
      must(ops.sketch.drag(params, meta(ops, "roll it")));
      expectClose(radius(ops, "c2"), 3, 1e-6);
      return pos(ops, "c2.center");
    };
    const byEdge = rolled({ entity: "c2", from: [26, 0], to: [26, 8] });
    expectClose(byEdge, rolled({ entity: "c2.center", from: [23, 0], to: [23, 8] }), 1e-9);
    expectClose(Math.hypot(...byEdge), 23, 1e-6);
    expect(byEdge[1]).toBeGreaterThan(5);
  });

  it("counts an Equal to a dimensioned circle as holding the radius, and an Equal alone as not", () => {
    const equal = (dimension: boolean) => {
      const ops = sketch();
      must(ops.sketch.circleCenter({ center: [10, 40], radius: 4 }, meta(ops, "one")));
      must(ops.sketch.circleCenter({ center: [50, 40], radius: 4 }, meta(ops, "two")));
      must(ops.sketch.constraintEqual({ a: "c1", b: "c2" }, meta(ops, "alike")));
      if (dimension) must(ops.sketch.dimension({ entities: ["c1"], value: 8 }, meta(ops, "8 across")));
      must(ops.sketch.drag({ entity: "c2", from: [54, 40], to: [57, 45] }, meta(ops, "by the edge")));
      expectClose(pos(ops, "c1.center"), [10, 40], 1e-9);
      return { center: pos(ops, "c2.center"), radii: [radius(ops, "c1"), radius(ops, "c2")] };
    };
    const held = equal(true), free = equal(false);
    expectClose(held.center, [53, 45], 1e-9);
    expectClose(held.radii, [4, 4], 1e-9);
    expectClose(free.center, [50, 40], 1e-9);
    expectClose(free.radii, [Math.sqrt(74), Math.sqrt(74)], 1e-6);
  });

  it("moves a dimensioned arc whole, its ends with it", () => {
    const ops = sketch();
    must(ops.sketch.arcCenterPoint({ center: [50, 30], start: [60, 30], sweep: 90 }, meta(ops, "a quarter arc")));
    must(ops.sketch.dimension({ entities: ["a1"], value: 10 }, meta(ops, "radius 10")));
    must(ops.sketch.drag({ entity: "a1", from: [57.07, 37.07], to: [62.07, 40.07] }, meta(ops, "by its edge")));
    expectClose(pos(ops, "a1.center"), [55, 33], 1e-9);
    expectClose(pos(ops, "a1.start"), [65, 33], 1e-9);
    expectClose(pos(ops, "a1.end"), [55, 43], 1e-9);
  });

  it("replays from the log as it landed, and a drag saved before this as it landed then", () => {
    const ops = dimensioned();
    must(ops.sketch.drag({ entity: "c1", from: [63, 0], to: [70, 20] }, meta(ops, "by its edge")));
    expectClose(pos(reopened(ops), "c1.center"), [67, 20], 1e-9);
    // Without the mark the drag asks for a radius the dimension does not give, so the circle stays.
    const older = reopened(ops, { edit: (text) => text.replace(/"whole":true,?/, "") });
    expectClose(pos(older, "c1.center"), [60, 0], 1e-9);
    expectClose(radius(older, "c1"), 3, 1e-9);
  });

  it("moves an older drag whole once it is amended", () => {
    const ops = sketch();
    must(ops.sketch.circleCenter({ center: [60, 0], radius: 3 }, meta(ops, "a circle")));
    must(ops.sketch.dimension({ entities: ["c1"], value: 6 }, meta(ops, "6 across")));
    const drag = must(ops.sketch.drag({ entity: "c1", from: [63, 0], to: [70, 20] }, meta(ops, "by its edge")));
    const older = reopened(ops, { edit: (text) => text.replace(/"whole":true,?/, "") });
    must(older.amend(drag.feature!, { to: [73, 0] }, meta(older, "further")));
    expectClose(pos(older, "c1.center"), [70, 0], 1e-9);
    expectClose(pos(reopened(older), "c1.center"), [70, 0], 1e-9);
  });

  it("is copied by Paste New as it landed, an older drag as well", () => {
    const ops = new PilotCadOps(kernel, solver);
    const part = must(ops.execute("component.create", { name: "Part", activate: true }, meta(ops, "a part"))).feature;
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    must(ops.sketch.circleCenter({ center: [60, 0], radius: 3 }, meta(ops, "a circle")));
    must(ops.sketch.dimension({ entities: ["c1"], value: 6 }, meta(ops, "6 across")));
    must(ops.sketch.drag({ entity: "c1", from: [63, 0], to: [70, 20] }, meta(ops, "by its edge")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 1 }, meta(ops, "a disc")));
    const older = reopened(ops, { edit: (text) => text.replace(/"whole":true,?/, "") });
    for (const [design, x] of [[ops, 67], [older, 60]] as const) {
      must(design.execute("component.paste_new", { component: part }, meta(design, "a copy")));
      expect(must(design.inspect.measure({})).bodies.map((b) => Math.round(b.measures.center_of_mass![0] * 1e6) / 1e6)).toEqual([x, x]);
    }
  });

  it("keeps the ids of its snap's constraints when it is amended", () => {
    const ops = sketch();
    must(ops.sketch.line({ points: [[-50, 0], [50, 0]] }, meta(ops, "a line")));
    must(ops.sketch.circleCenter({ center: [0, 20], radius: 5 }, meta(ops, "a circle over it")));
    const drag = must(ops.sketch.drag({ entity: "c1", from: [0, 15], to: [0, 0.01], constraint: { command: "sketch.constraint.tangent", params: { a: "c1", b: "l1" } } }, meta(ops, "onto the line")));
    must(ops.sketch.dimension({ entities: ["c1"], value: 40 }, meta(ops, "40 across")));
    const again = must(ops.amend(drag.feature!, { to: [0.5, 0.02] }, meta(ops, "a little further")));
    expect(drag.dragged!.snap!.constraints).toHaveLength(1);
    expect(again.dragged!.snap!.constraints).toEqual(drag.dragged!.snap!.constraints);
  });
});
