// sketch.drag (src/sketch/drag.ts through PilotCadOps, as an agent calls it): a point moves to the cursor, a line slides,
// a circle or arc grabbed on its edge takes the cursor's radius, a selection moves as one, and the constraints decide what
// can follow. Expected values are analytic (the geometry a constraint leaves reachable), as upstream's drag tests assert
// them (crates/engine/src/cmd/sketch_modify_tests.rs, sketch_drag.rs).

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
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

  // Value: protects=geometry the constraints determine (and the fixed origin) stays put, the step lands with reached 0
  // and the sketch still solves; fails_when=a temporary target overrides a constraint, or a determined drag is reported
  // as a conflict; why_new=sketch.drag is new; seam=none; no_claim=whether the UI should send such a drag (it does not).
  it("leaves determined geometry and the origin where they are", () => {
    const ops = sketch();
    must(ops.sketch.line({ points: [[0, 0], [10, 0]], infer: true }, meta(ops, "a horizontal line from the origin")));
    must(ops.sketch.dimension({ entities: ["l1"], value: 10 }, meta(ops, "10 long")));
    expect(view(ops).report.dof).toBe(0);
    const r = must(ops.sketch.drag({ entity: "l1.end", to: [3, 7] }, meta(ops, "try")));
    expectClose(pos(ops, "l1.end"), [10, 0], 1e-9);
    expect(r.dragged!.reached).toBeCloseTo(0, 9);
    expect(r.evaluation.sketch?.status).toBe("ok");
    must(ops.sketch.drag({ entity: "origin", to: [3, 7] }, meta(ops, "try the origin")));
    expectClose(pos(ops, "origin"), [0, 0], 0);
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

  // Value: protects=an end dragged onto its own line's other end stops before the line has no length (upstream #9062's
  // shrink guard), so the line keeps a direction; fails_when=the shrink guard or the halving is dropped; why_new=sketch.drag
  // is new; seam=none; no_claim=the arc sweep guard (exercised through the same Geometry checks).
  it("stops an end before its line shrinks to a point", () => {
    const ops = sketch();
    must(ops.sketch.line({ points: [[10, 10], [20, 10]], infer: false }, meta(ops, "a line")));
    must(ops.sketch.drag({ entity: "l1.end", to: [10, 10] }, meta(ops, "onto its start")));
    expect(length(ops, "l1")).toBeGreaterThanOrEqual(1e-4);
    expect(length(ops, "l1")).toBeLessThan(0.1);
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
