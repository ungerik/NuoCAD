// sketch.drag (src/sketch/drag.ts through PilotCadOps, as an agent calls it): a point moves to the cursor, a line slides,
// a circle or arc grabbed on its edge takes the cursor's radius, a selection moves as one, and the constraints decide what
// can follow. Expected values are analytic (the geometry a constraint leaves reachable), as upstream's drag tests assert
// them (crates/engine/src/cmd/sketch_modify_tests.rs, sketch_drag.rs).

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import { dragEntity } from "../src/sketch/drag.js";
import { addCircle, addConstraint, addLineAt, addPoint, arcAnglesAt, emptySketch } from "../src/sketch/model.js";
import type { Solve } from "../src/sketch/solver.js";
import { expectClose, kernel, meta, must, refused, solver } from "./support.js";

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
  // no_claim=upstream's material-point grab of a line (LineGrab).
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
  // moves fixed points; why_new=no test drags a sketch that does not solve; seam=none (real conflicting constraints,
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
