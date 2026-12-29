// Trim, Trim Along Path, Break and Extend, ported from solidcraft's crates/engine/src/cmd/sketch_modify.rs (remove_piece,
// trim_path, break_cmd, grow_line), called through PilotCadOps as an agent would. Each closed result is extruded to check that it makes the
// profile expected.

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import { DocumentLog } from "../src/log/document.js";
import { Replayer } from "../src/ops/replay.js";
import { EXTEND_REACH, extendCurve, extendEndAt, extendPair, extendPreview, sharedEndAt, trimAlong, trimPath, trimPathRun, trimPiece } from "../src/sketch/modify.js";
import { intersectionsWithin, onBounded, shapeOf } from "../src/sketch/shape.js";
import { addArc, addCircle, addLine, addPoint, curveRolePoint, emptySketch, MAX_ENTITIES, resolvePoint, type SketchModel } from "../src/sketch/model.js";
import type { Vec2 } from "../src/kernel/types.js";
import { expectClose, kernel, meta, must, refused, solver } from "./support.js";

function open(): PilotCadOps {
  const ops = new PilotCadOps(kernel, solver);
  must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
  return ops;
}

const view = (ops: PilotCadOps) => ops.sketches().at(-1)!;
const pos = (ops: PilotCadOps, id: string) => view(ops).points.find((p) => p.id === id)!.pos;
const curve = (ops: PilotCadOps, id: string) => view(ops).curves.find((c) => c.id === id);
/** The open sketch as a model, for the geometry helpers. */
const model = (ops: PilotCadOps) => ({ points: view(ops).points.map((p) => ({ ...p, pos: [...p.pos] as [number, number] })), curves: [...view(ops).curves], constraints: [...view(ops).constraints], counters: {} }) as never;

describe("curve geometry", () => {
  it("finds crossings of lines and circles, and a touch within the tolerance", () => {
    const m = emptySketch();
    const l = addLine(m, addPoint(m, [-10, 0]).id, addPoint(m, [10, 0]).id);
    const c = addCircle(m, { pos: [0, 0] }, 5);
    const t = addCircle(m, { pos: [0, 5 + 1e-8] }, 5 + 1e-8 - 1e-9);
    expect(intersectionsWithin(shapeOf(m, l), shapeOf(m, c)).map((q) => q.map((x) => Math.round(x * 1e9) / 1e9))).toEqual([[-5, 0], [5, 0]]);
    expect(intersectionsWithin(shapeOf(m, l), shapeOf(m, t))).toHaveLength(1); // tangent within rounding noise
    expect(onBounded(shapeOf(m, l), [11, 0])).toBeNull();
    expect(onBounded(shapeOf(m, l), [10, 0])).toBeCloseTo(1, 12);
  });
});

describe("sketch.trim", () => {
  it("removes the piece of a line between the crossings around the click, holding the new ends on the cutters", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [30, 0]] }, meta(ops, "a long line")));
    must(ops.sketch.line({ points: [[10, -5], [10, 5]] }, meta(ops, "a cutter")));
    must(ops.sketch.line({ points: [[20, -5], [20, 5]] }, meta(ops, "another cutter")));
    must(ops.sketch.trim({ curve: "l1", at: [15, 0] }, meta(ops, "cut out the middle")));
    const v = view(ops);
    const lines = v.curves.filter((c) => c.type === "line").map((c) => c.id);
    expect(lines).toEqual(["l1", "l2", "l3", "l5"]); // l1 keeps its id; the split made l4 (the middle, removed) and l5
    expectClose(pos(ops, (curve(ops, "l1") as { end: string }).end), [10, 0], 1e-6);
    expectClose(pos(ops, (curve(ops, "l5") as { start: string }).start), [20, 0], 1e-6);
    const kinds = v.constraints.map((c) => c.kind.kind);
    expect(kinds.filter((k) => k === "point_on_curve")).toHaveLength(2); // each new end held on its cutter
    expect(kinds).toContain("collinear"); // the two pieces stay one line
    expect(v.report.status).toBe("ok");
  });

  it("removes a curve nothing crosses, and the end piece of a line up to the first crossing", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [30, 0]] }, meta(ops, "a line")));
    must(ops.sketch.line({ points: [[10, -5], [10, 5]] }, meta(ops, "a cutter")));
    must(ops.sketch.circleCenter({ center: [50, 50], radius: 3 }, meta(ops, "a lone circle")));
    must(ops.sketch.trim({ curve: "c1", at: [53, 50] }, meta(ops, "away with it")));
    expect(curve(ops, "c1")).toBeUndefined();
    must(ops.sketch.trim({ curve: "l1", at: [25, 0] }, meta(ops, "the right end")));
    expectClose(pos(ops, (curve(ops, "l1") as { end: string }).end), [10, 0], 1e-6);
    expect(view(ops).curves.filter((c) => c.type === "line")).toHaveLength(2);
  });

  it("trims a rectangle's corner off a circle: a keyhole profile that extrudes", () => {
    const ops = open();
    must(ops.sketch.circleCenter({ center: [0, 0], radius: 10 }, meta(ops, "a disc")));
    must(ops.sketch.rectangleTwoPoint({ p0: [-4, 5], p1: [4, 20] }, meta(ops, "a tab")));
    // The rectangle's bottom side crosses inside the circle; trim the circle's arc inside the tab and the tab's bottom.
    must(ops.sketch.trim({ curve: "c1", at: [0, 10] }, meta(ops, "open the circle under the tab")));
    expect(curve(ops, "c1")!.type).toBe("arc");
    must(ops.sketch.trim({ curve: "l1", at: [0, 5] }, meta(ops, "the tab's bottom: nothing crosses it, so it goes")));
    expect(curve(ops, "l1")).toBeUndefined();
    must(ops.sketch.trim({ curve: "l2", at: [4, 6] }, meta(ops, "the right side inside the disc")));
    must(ops.sketch.trim({ curve: "l4", at: [-4, 6] }, meta(ops, "the left side inside the disc")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 1 }, meta(ops, "1 mm")));
    const yc = Math.sqrt(100 - 16);
    const segment = 100 * Math.acos(yc / 10) - 4 * yc; // the circle's cap above the chord at y = yc
    const area = Math.PI * 100 - segment + 8 * (20 - yc);
    expectClose(ops.getState().bodies[0]!.measures.volume_mm3, area, 1e-6);
  });

  it("previews the piece it removes, and replays after an earlier amend", () => {
    const ops = open();
    const first = must(ops.sketch.line({ points: [[0, 0], [30, 0]] }, meta(ops, "a line")));
    must(ops.sketch.line({ points: [[10, -5], [10, 5]] }, meta(ops, "a cutter")));
    const m = { points: view(ops).points.map((p) => ({ ...p, pos: [...p.pos] as [number, number] })), curves: [...view(ops).curves], constraints: [...view(ops).constraints], counters: {} } as never;
    const piece = trimPiece(m, "l1", [25, 0]);
    expectClose(piece[0]!, [10, 0], 1e-9);
    expectClose(piece.at(-1)!, [30, 0], 1e-9);
    must(ops.sketch.trim({ curve: "l1", at: [25, 0] }, meta(ops, "the right end")));
    must(ops.amend(first.feature!, { points: [[0, 0], [40, 0]] }, meta(ops, "longer")));
    expectClose(pos(ops, (curve(ops, "l1") as { end: string }).end), [10, 0], 1e-6); // trimmed again from the new line
  });

  // Generated by /ship coverage audit.
  // Value: protects=after Trim cuts out a line's middle, `l1.end` names l1's new end at the cutter, not the far piece's
  // end that inherited the literal point id; fails_when=trimCurve stops calling renameStrayOwnPoints, so a constraint on
  // `l1.end` ties the far piece's end (the break test covers only breakCurve's call); why_new=no trim test addressed a
  // point by its curve-role name after the split; seam=none; no_claim=names recorded in older logs.
  it("renames the trimmed line's own end point that the far piece keeps", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[1, 0], [30, 0]] }, meta(ops, "a long line")));
    must(ops.sketch.line({ points: [[10, -5], [10, 5]] }, meta(ops, "a cutter")));
    must(ops.sketch.line({ points: [[20, -5], [20, 5]] }, meta(ops, "another cutter")));
    must(ops.sketch.trim({ curve: "l1", at: [15, 0] }, meta(ops, "cut out the middle")));
    const v = view(ops);
    expect(v.points.some((p) => p.id === "l1.end")).toBe(false);
    expectClose(pos(ops, (curve(ops, "l5") as { end: string }).end), [30, 0], 1e-9); // the far piece keeps its end
    must(ops.sketch.point({ point: [10, 8] }, meta(ops, "a point")));
    const pt = view(ops).points.at(-1)!.id;
    must(ops.sketch.constraintCoincident({ a: "l1.end", b: pt }, meta(ops, "l1's end, at the cutter")));
    const k = view(ops).constraints.at(-1)!.kind as { a: string; b: string };
    expect(k.a).toBe((curve(ops, "l1") as { end: string }).end);
    expectClose(pos(ops, (curve(ops, "l5") as { end: string }).end), [30, 0], 1e-6); // the far end did not move
  });
});

describe("sketch.trim.path", () => {
  /** The sketch as compared between two ways of building it: points, curves and constraints. */
  const shape = (ops: PilotCadOps) => {
    const v = view(ops);
    return { points: v.points.map((p) => ({ id: p.id, pos: p.pos.map((x) => Math.round(x * 1e6) / 1e6) })), curves: v.curves, constraints: v.constraints.map((c) => ({ id: c.id, kind: c.kind })) };
  };

  /** Upstream square_with_step: a 40 x 40 square with a step cut across its top right corner, the right side
   *  dimensioned; its curves are l1…l4 (bottom, right, top, left) and the step l5, l6. */
  function squareWithStep(): PilotCadOps {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [40, 0], [40, 40], [0, 40]], closed: true, infer: true }, meta(ops, "a square")));
    must(ops.sketch.dimension({ entities: ["l2"] }, meta(ops, "the right side")));
    must(ops.sketch.line({ points: [[23, 40], [23, 23], [40, 23]], infer: true }, meta(ops, "a step")));
    must(ops.sketch.constraintCoincident({ a: "l5.start", b: "l3" }, meta(ops, "the step on the top")));
    must(ops.sketch.constraintCoincident({ a: "l6.end", b: "l2" }, meta(ops, "the step on the right")));
    return ops;
  }

  // Upstream a_path_trims_what_clicking_each_crossed_piece_would.
  it("trims what clicking each crossed piece would, in one undo step", () => {
    const clicked = squareWithStep();
    must(clicked.sketch.trim({ curve: "l2", at: [40, 30] }, meta(clicked, "the right side above the step")));
    must(clicked.sketch.trim({ curve: "l3", at: [30, 40] }, meta(clicked, "the top right of it")));

    const dragged = squareWithStep();
    const before = shape(dragged);
    const r = must(dragged.sketch.trimPath({ points: [[45, 30], [30, 30], [30, 45]] }, meta(dragged, "across the corner")));
    expect(r.trimmed).toEqual([{ trimmed: "l2" }, { trimmed: "l3" }]);
    expect(r.removed).toHaveLength(2);
    expectClose(r.removed![0]![0]!, [40, 23], 1e-6); // the right side's piece above the step
    expectClose(r.removed![0]!.at(-1)!, [40, 40], 1e-6);
    expect(r.skipped).toEqual([]);
    expect(shape(dragged)).toEqual(shape(clicked));
    // The removed pieces are the reply only: State keeps the trims and leaves the polylines out.
    expect(dragged.getState().steps.at(-1)!.sketch!.trimmedPath).toEqual({ trimmed: r.trimmed, skipped: [] });

    must(dragged.undo(meta(dragged, "undo")));
    expect(shape(dragged)).toEqual(before);
  });

  // Value: protects=the Trim drag's preview, continued with each new point of the path, ends as one run over the whole
  // path: the same trims, removed pieces and sketch; fails_when=a continued run re-searches or skips a segment (a piece
  // trimmed twice or missed) or loses the trims so far; why_new=the resumable run is new (/ship review: the preview reran
  // the whole path on every move); seam=none; no_claim=the UI's drawing of the pieces.
  it("ends a run continued point by point as one run over the whole path", () => {
    const ladder = () => {
      const m = emptySketch();
      for (const [a, b] of [[[0, 0], [20, 0]], [[0, 10], [20, 10]], [[10, -5], [10, 15]]] as [Vec2, Vec2][]) addLine(m, addPoint(m, a).id, addPoint(m, b).id);
      addCircle(m, { pos: [16, 5] }, 3);
      return m;
    };
    const path: Vec2[] = [[5, 8], [15, 7], [5, 5], [15, -3], [19, 4], [12, 6]];
    const whole = ladder(), once = trimPath(whole, path);
    const stepwise = ladder(), run = trimPathRun();
    for (let k = 1; k <= path.length; k++) trimAlong(stepwise, path.slice(0, k), run);
    expect(once.trimmed.length).toBeGreaterThan(2);
    expect(run.trimmed).toEqual(once.trimmed);
    expect(run.skipped).toEqual(once.skipped);
    expect(stepwise).toEqual(whole);
  });

  // Upstream a_piece_crossed_twice_is_trimmed_once.
  it("trims a piece crossed twice once", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [20, 0]] }, meta(ops, "lower")));
    must(ops.sketch.line({ points: [[0, 10], [20, 10]] }, meta(ops, "upper")));
    must(ops.sketch.line({ points: [[10, -5], [10, 15]] }, meta(ops, "across both")));
    const r = must(ops.sketch.trimPath({ points: [[5, 3], [15, 4], [5, 5], [15, 6]] }, meta(ops, "a zigzag over the middle piece")));
    expect(r.trimmed).toEqual([{ trimmed: "l3" }]);
    const ends = [r.removed![0]![0]!, r.removed![0]!.at(-1)!];
    expect(ends.some((q) => Math.hypot(q[0] - 10, q[1]) < 1e-6) && ends.some((q) => Math.hypot(q[0] - 10, q[1] - 10) < 1e-6)).toBe(true);
    // The two outer pieces stay, the original id on the lower one.
    expect(view(ops).curves).toHaveLength(4);
    const l3 = curve(ops, "l3") as { start: string; end: string };
    expectClose(pos(ops, l3.start), [10, -5], 1e-6);
    expectClose(pos(ops, l3.end), [10, 0], 1e-6);
  });

  /** A scene built twice, trimmed once along `path` and once by clicking each `clicks` in turn: the same sketch. */
  function sameAsClicks(build: (ops: PilotCadOps) => void, path: [number, number][], clicks: { curve: string; at: [number, number] }[]) {
    const clicked = open();
    build(clicked);
    for (const c of clicks) must(clicked.sketch.trim(c, meta(clicked, `trim ${c.curve}`)));
    const dragged = open();
    build(dragged);
    const r = must(dragged.sketch.trimPath({ points: path }, meta(dragged, "along a path")));
    expect(r.trimmed).toHaveLength(clicks.length);
    expect(r.removed!.every((piece) => piece.length >= 2)).toBe(true);
    expect(shape(dragged)).toEqual(shape(clicked));
  }

  // Upstream circles_arcs_and_splines_trim_along_a_path (NuoCAD has no splines).
  it("trims circles and arcs along a path", () => {
    sameAsClicks(
      (ops) => {
        must(ops.sketch.circleCenter({ center: [0, 0], radius: 10 }, meta(ops, "a circle")));
        must(ops.sketch.line({ points: [[-20, 0], [20, 0]] }, meta(ops, "across it")));
      },
      [[0, -15], [0, -5]],
      [{ curve: "c1", at: [0, -10] }],
    );
    sameAsClicks(
      (ops) => {
        must(ops.sketch.arcThreePoint({ start: [-10, 0], through: [0, 10], end: [10, 0] }, meta(ops, "an arc")));
        must(ops.sketch.line({ points: [[0, -5], [0, 15]] }, meta(ops, "through its middle")));
      },
      [[-10, 8], [-3, 8]],
      [{ curve: "a1", at: [-6, 8] }],
    );
  });

  // Upstream hostile_paths_fail_cleanly.
  it("refuses hostile paths and a path that crosses nothing, changing nothing", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [10, 0]] }, meta(ops, "a line")));
    const before = shape(ops), revision = ops.getState().revision;
    const long = Array.from({ length: 2001 }, (_, i) => [i, 1]);
    for (const p of [{}, { points: [] }, { points: [[0, 1]] }, { points: "x" }, { points: [[0, 1], ["a", 2]] }, { points: long }, { points: [[1e308, -1e308], [-1e308, 1e308]] }, { points: [[0, 1], [0, -1]], dry_run: true }]) {
      refused(ops.sketch.trimPath(p as never, meta(ops, "hostile")), "BadParams");
    }
    for (const points of [[[50, 50], [60, 60]], [[5, 1], [5, 1]]] as [number, number][][]) {
      expect(refused(ops.sketch.trimPath({ points }, meta(ops, "crosses nothing")), "BadParams").what).toContain("crosses no curve");
    }
    expect(shape(ops)).toEqual(before);
    expect(ops.getState().revision).toBe(revision);
    // Outside a sketch.
    const none = new PilotCadOps(kernel, solver);
    expect(none.sketch.trimPath({ points: [[0, -1], [0, 1]] }, meta(none, "no sketch")).ok).toBe(false);
  });

  // Porting guide §10: a step whose reply is new is checked after an earlier amend and replayed from its log.
  it("trims again after an earlier amend, and replays from the log", () => {
    const ops = open();
    const first = must(ops.sketch.line({ points: [[0, 0], [30, 0]] }, meta(ops, "a line")));
    must(ops.sketch.line({ points: [[10, -5], [10, 5]] }, meta(ops, "a cutter")));
    must(ops.sketch.trimPath({ points: [[25, 3], [25, -3]] }, meta(ops, "the right end")));
    expectClose(pos(ops, (curve(ops, "l1") as { end: string }).end), [10, 0], 1e-6);
    // A longer line: the path still crosses the piece right of the cutter, which is cut back to it again.
    must(ops.amend(first.feature, { points: [[0, 0], [40, 0]] }, meta(ops, "longer")));
    expectClose(pos(ops, (curve(ops, "l1") as { end: string }).end), [10, 0], 1e-6);
    const log = new DocumentLog();
    for (const e of ops.entries()) log.append(e.entry);
    const replayed = new Replayer(kernel, solver).replay(log.fold());
    const fresh = [...replayed.sketches.values()][0]!;
    expect(fresh.model.curves).toEqual(view(ops).curves);
    expect(fresh.model.constraints.map((c) => c.id)).toEqual(view(ops).constraints.map((c) => c.id));
    // Value (extension, /ship coverage audit of 2bf5065): protects=a replay with no memo (a fresh Replayer) still hands
    // the trim its removed pieces (ReplayState.removed) and keeps them out of its step; fails_when=only a memo hit fills
    // ReplayState.removed, so a cold replay's reply has none; why_new=every op reply hits the trial's memo, so the cold
    // path went unchecked; seam=none; no_claim=memo eviction inside PilotCadOps.
    const trimStep = ops.getState().steps.at(-1)!.stepId;
    const removed = replayed.removed.get(trimStep)!;
    expect(removed).toHaveLength(1);
    expectClose(removed[0]![0]!, [10, 0], 1e-6); // the piece right of the cutter, out to the amended end
    expectClose(removed[0]!.at(-1)!, [40, 0], 1e-6);
    expect(replayed.steps.at(-1)!.sketch!.trimmedPath).toEqual({ trimmed: [{ trimmed: "l1" }], skipped: [] });
  });

  // Value: protects=a trim along a path records the curves it trimmed, and a replay that would trim others (an earlier
  // amend moved another curve under the path) fails the step with why, leaving that curve whole; undoing the amend and
  // amending the path itself trim again; fails_when=the rerun silently trims whatever lies under the path, or the record
  // is lost or never checked; why_new=/ship review (owner decision 2A); seam=none; no_claim=a conflict entry with
  // resolution choices (a sketch edit that no longer applies is a failed step, as a trim naming a removed curve is).
  it("fails a replay that would trim other curves than it recorded, and trims again when the path matches", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [30, 0]], connect: false }, meta(ops, "a line")));
    must(ops.sketch.line({ points: [[10, -5], [10, 5]], connect: false }, meta(ops, "a cutter")));
    const far = must(ops.sketch.line({ points: [[50, -5], [50, 5]], connect: false }, meta(ops, "a line away from the path")));
    const r = must(ops.sketch.trimPath({ points: [[25, 3], [25, -3]] }, meta(ops, "the right end of l1")));
    expect(r.trimmed).toEqual([{ trimmed: "l1" }]);
    const trimStep = ops.entries().at(-1)!.entry as { decided?: Record<string, unknown> };
    expect(trimStep.decided).toEqual({ trimmed: ["l1"] });

    // Move l3 under the path: on replay the path would cut l3 instead of only l1.
    must(ops.amend(far.feature, { points: [[20, 2], [30, 2]] }, meta(ops, "l3 across the path")));
    const step = ops.getState().steps.at(-1)!;
    expect(step.status).toBe("failed");
    expect(step.error).toContain("the path now trims l3, l1 where it trimmed l1");
    expect(curve(ops, "l3")).toMatchObject({ type: "line" });
    expectClose(pos(ops, (curve(ops, "l3") as { start: string }).start), [20, 2], 1e-9); // l3 whole
    expectClose(pos(ops, (curve(ops, "l3") as { end: string }).end), [30, 2], 1e-9);
    expectClose(pos(ops, (curve(ops, "l1") as { end: string }).end), [30, 0], 1e-9); // the failed step trims nothing
    const fresh = new DocumentLog();
    for (const e of ops.entries()) fresh.append(e.entry);
    expect(new Replayer(kernel, solver).replay(fresh.fold()).steps.at(-1)!.status).toBe("failed");

    // Undo the amend: the path crosses what it recorded again.
    must(ops.undo(meta(ops, "undo")));
    expect(ops.getState().steps.at(-1)!.status).toBe("ok");
    expectClose(pos(ops, (curve(ops, "l1") as { end: string }).end), [10, 0], 1e-6);

    // Amending the trim's own points records what the new path trims.
    const trimId = ops.getState().steps.at(-1)!.stepId;
    must(ops.amend(trimId, { points: [[5, 3], [5, -3]] }, meta(ops, "the left end instead")));
    expect((ops.entries().at(-1)!.entry as { decided?: Record<string, unknown> }).decided).toEqual({ trimmed: ["l1"] });
    expectClose(pos(ops, (curve(ops, "l1") as { start: string }).start), [10, 0], 1e-6);
  });

  // Value: protects=a trim along a path that cuts a piece an earlier Trim made keeps working after an unrelated earlier
  // amend renumbers that piece (re-running edits mint above the path's floor), so the record never fails a trim that
  // still cuts the same piece; fails_when=the record holds or compares the piece's raw id; why_new=/ship review pass 2
  // (red team reproduced l5 replaying as l8 and the step failing); seam=none; no_claim=pieces cut by re-running edits are
  // not checked at all (only curves drawn by recorded steps are).
  it("keeps trimming a piece an earlier trim made after an unrelated earlier amend renumbers it", () => {
    const ops = open();
    const first = must(ops.sketch.line({ points: [[0, 0], [30, 0]], connect: false }, meta(ops, "l1")));
    must(ops.sketch.line({ points: [[10, -5], [10, 5]], connect: false }, meta(ops, "l2")));
    must(ops.sketch.line({ points: [[20, -5], [20, 5]], connect: false }, meta(ops, "l3")));
    must(ops.sketch.trim({ curve: "l1", at: [15, 0] }, meta(ops, "the middle of l1")));
    must(ops.sketch.trimPath({ points: [[25, 3], [25, -3]] }, meta(ops, "the right piece")));
    expect((ops.entries().at(-1)!.entry as { decided?: Record<string, unknown> }).decided).toEqual({ trimmed: [] });
    must(ops.sketch.line({ points: [[50, -5], [50, 5]], connect: false }, meta(ops, "a later line")));
    must(ops.amend(first.feature, { points: [[-5, 0], [30, 0]] }, meta(ops, "start further left")));
    const trim = ops.getState().steps.find((x) => x.command === "sketch.trim.path")!;
    expect(trim.status).toBe("ok");
    // The right piece is still cut back to l3: nothing of l1 lies right of x = 20.
    for (const c of view(ops).curves.filter((c) => c.type === "line")) {
      const xs = [(c as { start: string }).start, (c as { end: string }).end].map((q) => pos(ops, q)[0]);
      if (xs.some((x) => x > 20 + 1e-6)) expect(Math.min(...xs)).toBeGreaterThan(19);
    }
    expect(view(ops).curves.some((c) => c.type === "line" && [(c as { start: string }).start, (c as { end: string }).end].every((q) => pos(ops, q)[1] === 0 && pos(ops, q)[0] > 20.5))).toBe(false);
  });

  // Value: protects=trimPath passes over a crossing whose trim throws part way: that curve and the ids it minted are
  // left exactly as they were, the reason is named once in `skipped`, the rest of the path still trims, and a path
  // where every trim fails refuses with that reason; fails_when=the rollback is dropped (a stray point or half-split
  // curve stays) or the reason is lost; why_new=the other trim.path tests only see skipped=[]; seam=none;
  // no_claim=other reasons a trim refuses (the entity cap stands in for any of them; model level, not through PilotCadOps).
  it("passes over a crossing it cannot trim, leaving that curve as it was", () => {
    /** Upstream's ladder (l1, l2 crossed by l3) and a lone line l4, filled to one below the entity cap: cutting out
     *  l3's middle piece needs two new points, so its trim fails after the first. */
    const ladder = (): SketchModel => {
      const m = emptySketch();
      const line = (a: Vec2, b: Vec2) => addLine(m, addPoint(m, a).id, addPoint(m, b).id);
      line([0, 0], [20, 0]);
      line([0, 10], [20, 10]);
      line([10, -5], [10, 15]);
      line([30, -5], [30, 15]);
      for (let i = 0; m.points.length + m.curves.length + m.constraints.length < MAX_ENTITIES - 1; i++) m.points.push({ id: `f${i}`, pos: [100, i], fixed: false });
      return m;
    };
    const full = `a sketch holds at most ${MAX_ENTITIES} entities`;

    const m = ladder();
    const before = structuredClone({ points: m.points, curves: m.curves, constraints: m.constraints, counters: m.counters });
    const out = trimPath(m, [[5, 5], [35, 5]]);
    expect(out.trimmed.map((t) => ("deleted" in t ? { deleted: t.deleted } : { trimmed: t.trimmed }))).toEqual([{ deleted: "l4" }]);
    expect(out.skipped).toEqual([full]);
    const l4 = before.curves.find((c) => c.id === "l4") as { start: string; end: string };
    expect(m.curves).toEqual(before.curves.filter((c) => c.id !== "l4"));
    expect(m.points).toEqual(before.points.filter((p) => p.id !== l4.start && p.id !== l4.end));
    expect(m.constraints).toEqual(before.constraints);
    expect(m.counters).toEqual(before.counters);

    // Crossing only the piece it cannot trim: refused with why, the model as it was.
    const only = ladder();
    const kept = structuredClone({ points: only.points, curves: only.curves, constraints: only.constraints });
    expect(() => trimPath(only, [[5, 5], [15, 5]])).toThrow(full);
    expect({ points: only.points, curves: only.curves, constraints: only.constraints }).toEqual(kept);
  });

  // Value: protects=a path visits at most upstream's MAX_PATH_TRIMS (500) crossings, refused ones included, so a
  // hostile path zigzagging over a piece it cannot trim stops there; fails_when=the cap goes, is raised or lowered, or
  // only counts trims that land; why_new=no test reached 500 crossings; seam=none; no_claim=the time a capped path takes.
  it("visits at most 500 crossings along a path, refused ones included", () => {
    /** The ladder at one below the entity cap (as above): l3's middle piece cannot be trimmed, the lone l4 at x = 30 can. */
    const ladder = (): SketchModel => {
      const m = emptySketch();
      const line = (a: Vec2, b: Vec2) => addLine(m, addPoint(m, a).id, addPoint(m, b).id);
      line([0, 0], [20, 0]);
      line([0, 10], [20, 10]);
      line([10, -5], [10, 15]);
      line([30, -5], [30, 15]);
      for (let i = 0; m.points.length + m.curves.length + m.constraints.length < MAX_ENTITIES - 1; i++) m.points.push({ id: `f${i}`, pos: [100, i], fixed: false });
      return m;
    };
    /** `n` (odd) zigzags across l3's middle piece, then on to the right across l4. */
    const zigzag = (n: number): Vec2[] => [[5, 4], ...Array.from({ length: n }, (_, i): Vec2 => (i % 2 ? [5, 4] : [15, 6])), [35, 5]];
    // l4 is the 500th crossing: still trimmed.
    const reached = trimPath(ladder(), zigzag(499));
    expect(reached.trimmed.map((t) => ("deleted" in t ? t.deleted : t.trimmed))).toEqual(["l4"]);
    // l4 would be the 502nd: the path stops at 500 refused crossings and trims nothing.
    const capped = ladder();
    expect(() => trimPath(capped, zigzag(501))).toThrow(`a sketch holds at most ${MAX_ENTITIES} entities`);
    expect(capped.curves.map((c) => c.id)).toEqual(["l1", "l2", "l3", "l4"]);
  });
});

describe("sketch.break", () => {
  it("splits a line at the crossings around the click into collinear pieces", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [30, 0]] }, meta(ops, "a line")));
    must(ops.sketch.line({ points: [[10, -5], [10, 5]] }, meta(ops, "a cutter")));
    must(ops.sketch.break({ curve: "l1", at: [5, 0] }, meta(ops, "break at the cutter")));
    const lines = view(ops).curves.filter((c) => c.type === "line");
    expect(lines).toHaveLength(3);
    expect(view(ops).constraints.some((c) => c.kind.kind === "collinear")).toBe(true);
    must(ops.sketch.line({ points: [[50, 50], [60, 50]] }, meta(ops, "a lone line")));
    expect(refused(ops.sketch.break({ curve: "l4", at: [55, 50] }, meta(ops, "nothing crosses it")), "BadParams").what).toContain("nothing to break");
  });

  // Value: protects=a curve's own point name follows the curve after a split: `l1.end` is l1's end at the cut, not a
  // literal point handed to the last piece; fails_when=splitAt leaves the point named `l1.end` on another piece, so a
  // constraint on `l1.end` ties the wrong end; why_new=/code-review found the stray name; seam=resolvePoint;
  // no_claim=names recorded in older logs.
  it("renames the cut curve's own end point that moves to another piece", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[1, 0], [30, 0]] }, meta(ops, "a line")));
    must(ops.sketch.line({ points: [[10, -5], [10, 5]] }, meta(ops, "a cutter")));
    must(ops.sketch.break({ curve: "l1", at: [5, 0] }, meta(ops, "break at the cutter")));
    const v = view(ops);
    expect(v.points.some((p) => p.id === "l1.end")).toBe(false);
    const piece = v.curves.find((c) => c.id === "l3") as { end: string };
    expectClose(pos(ops, piece.end), [30, 0], 1e-9);
    must(ops.sketch.point({ point: [10, 8] }, meta(ops, "a point")));
    const pt = view(ops).points.at(-1)!.id;
    must(ops.sketch.constraintCoincident({ a: "l1.end", b: pt }, meta(ops, "l1's end, at the cut")));
    const k = view(ops).constraints.at(-1)!.kind as { a: string; b: string };
    expect(k.a).toBe((curve(ops, "l1") as { end: string }).end);
  });

  // Upstream break_at_a_shared_point_separates_the_curves_that_meet_there (#7410).
  it("separates two lines that share their corner point, giving the picked one its own end", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [20, 0], [20, 10]] }, meta(ops, "a chain")));
    const shared = (curve(ops, "l1") as { end: string }).end;
    expect((curve(ops, "l2") as { start: string }).start).toBe(shared);
    const points = view(ops).points.length;
    const r = must(ops.sketch.break({ curve: "l2", at: [20, 0] }, meta(ops, "pull the corner apart")));
    expect(r.created!.points).toEqual(["l2.start"]);
    expect((curve(ops, "l1") as { end: string }).end).toBe(shared); // the first line keeps the point
    expect((curve(ops, "l2") as { start: string }).start).toBe("l2.start");
    expect(view(ops).points).toHaveLength(points + 1);
    expectClose(pos(ops, "l2.start"), [20, 0], 1e-9);
    expectClose(pos(ops, (curve(ops, "l2") as { end: string }).end), [20, 10], 1e-9);
    // Moving the second line's new end leaves the first line where it was.
    must(ops.sketch.drag({ entity: "l2.start", to: [25, 0] }, meta(ops, "move it away")));
    expectClose(pos(ops, shared), [20, 0], 1e-9);
    // A point only one curve ends at has nothing to separate: Break there still refuses.
    expect(refused(ops.sketch.break({ curve: "l2", at: [20, 10] }, meta(ops, "a lone end")), "BadParams").what).toContain("nothing to break");
  });

  // Value: protects=Break at the shared start of a clockwise (reversed) arc names the freed end `a1.start`, the role it
  // plays, so `a1.start` and `a1.end` stay two different points; fails_when=the name follows the stored field (a reversed
  // arc keeps its role start in `end`) and both names resolve to one point; why_new=/ship adversarial review; seam=none;
  // no_claim=counter-clockwise arcs (the field and the role agree there, covered by the line cases).
  it("names the freed end of a clockwise arc by the role it plays", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [10, 0]] }, meta(ops, "a line")));
    must(ops.sketch.arcThreePoint({ start: "l1.end", through: [15, 5], end: [20, 0] }, meta(ops, "a clockwise arc on from it")));
    const arc = curve(ops, "a1") as { reversed: boolean };
    expect(arc.reversed).toBe(true);
    must(ops.sketch.break({ curve: "a1", at: [10, 0] }, meta(ops, "pull the arc off the line")));
    const m = model(ops);
    const start = resolvePoint(m, "a1.start"), end = resolvePoint(m, "a1.end");
    expect(start).not.toBe(end);
    expectClose(pos(ops, start!), [10, 0], 1e-9);
    expectClose(pos(ops, end!), [20, 0], 1e-9);
    expect(start).toBe(curveRolePoint(curve(ops, "a1")!, "start"));
    expect(start).not.toBe((curve(ops, "l1") as { end: string }).end); // the line keeps the shared point
  });

  // Value: protects=Break at a tangent corner leaves the two curves free of each other: the Tangent that held them at
  // their shared end goes with the corner, so a drag of one no longer turns or shrinks the other; fails_when=the Tangent
  // stays and the solver takes it as tangency to the whole circle (tangent_la), coupling the curves and letting the arc
  // collapse; why_new=/code-review; seam=the solver's sharedEnd; no_claim=a Tangent between curves that still meet at
  // their other ends (it stays, still an endpoint tangency there).
  it("lets go of a Tangent held at the corner it separates", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [20, 0]] }, meta(ops, "a line")));
    must(ops.sketch.arcTangent({ start: "l1.end", end: [20, 20] }, meta(ops, "a tangent arc on from it")));
    const tangent = () => view(ops).constraints.some((c) => c.kind.kind === "tangent");
    expect(tangent()).toBe(true);
    must(ops.sketch.break({ curve: "l1", at: [20, 0] }, meta(ops, "pull the line off the arc")));
    expect(tangent()).toBe(false);
    // The line turns about its start; the arc stays where it was drawn.
    const arcEnds = ["a1.start", "a1.end", "a1.center"].map((q) => pos(ops, resolvePoint(model(ops), q)!));
    must(ops.sketch.drag({ entity: "l1.end", to: [18, -6] }, meta(ops, "turn the line away")));
    ["a1.start", "a1.end", "a1.center"].forEach((q, i) => expectClose(pos(ops, resolvePoint(model(ops), q)!), arcEnds[i]!, 1e-6));

    // Value (extension, /ship coverage audit of 2bf5065): protects=the Tangent also goes when a Coincident, not a shared
    // point, held the corner; fails_when=meetAtEnds compares raw point ids and misses ends tied by a Coincident;
    // why_new=the case above shares the point; seam=none; no_claim=the drag behaviour (as above). A drawing merges into a
    // plain point it lands on (upstream #20489); a fixed one gets the Coincident.
    const tied = open();
    must(tied.sketch.line({ points: [[0, 0], [20, 0]] }, meta(tied, "a line")));
    must(tied.sketch.constraintFix({ entity: "l1.end" }, meta(tied, "its end held")));
    must(tied.sketch.arcThreePoint({ start: [20, 0], through: [30, 10], end: [20, 20] }, meta(tied, "an arc from its end, tied by a Coincident")));
    must(tied.sketch.constraintTangent({ a: "l1", b: "a1" }, meta(tied, "tangent there")));
    const kinds = () => view(tied).constraints.map((c) => c.kind.kind);
    expect(kinds()).toContain("tangent");
    expect((curve(tied, "l1") as { end: string }).end).not.toBe((curve(tied, "a1") as { start: string }).start);
    must(tied.sketch.break({ curve: "l1", at: [20, 0] }, meta(tied, "pull the line off the arc")));
    expect(kinds()).not.toContain("tangent");
  });

  // Value: protects=Break at a corner keeps a Tangent the corner did not hold: one the curve keeps with a curve it still
  // meets at its other end, and one to a circle it never met at an end; fails_when=the Tangent cleanup drops every
  // Tangent naming the curve, or one whose curves still meet; why_new=the case above only sees a Tangent go;
  // seam=none; no_claim=two curves that meet at both ends.
  it("keeps the Tangents a corner it separates did not hold", () => {
    const tangents = (ops: PilotCadOps) => view(ops).constraints.filter((c) => c.kind.kind === "tangent").map((c) => c.kind);
    // l1 up the y axis, l2 along x, and an arc on from l2's far end tangent to it; Break pulls l2 off l1 at the origin.
    const chain = open();
    must(chain.sketch.line({ points: [[0, 10], [0, 0], [20, 0]] }, meta(chain, "a chain")));
    must(chain.sketch.arcTangent({ start: "l2.end", end: [20, 20] }, meta(chain, "a tangent arc on from it")));
    expect(tangents(chain)).toEqual([{ kind: "tangent", a: "l2", b: "a1" }]);
    must(chain.sketch.break({ curve: "l2", at: [0, 0] }, meta(chain, "pull l2 off l1")));
    expect((curve(chain, "l2") as { start: string }).start).not.toBe((curve(chain, "l1") as { end: string }).end);
    expect(tangents(chain)).toEqual([{ kind: "tangent", a: "l2", b: "a1" }]);

    // A line resting on a circle, part of a chain: Break at the chain's corner leaves the line on the circle.
    const resting = open();
    must(resting.sketch.circleCenter({ center: [0, 0], radius: 5 }, meta(resting, "a circle")));
    must(resting.sketch.line({ points: [[-10, 5], [10, 5], [10, -10]] }, meta(resting, "a chain over it")));
    must(resting.sketch.constraintTangent({ a: "l1", b: "c1" }, meta(resting, "the top line on the circle")));
    must(resting.sketch.break({ curve: "l1", at: [10, 5] }, meta(resting, "pull l1 off l2")));
    expect((curve(resting, "l1") as { end: string }).end).not.toBe((curve(resting, "l2") as { start: string }).start);
    expect(tangents(resting)).toEqual([{ kind: "tangent", a: "l1", b: "c1" }]);
  });

  // The shared point carried the picked curve's own name (`l1.end`): it is renamed, so `l1.end` names l1's new end.
  it("hands the curve's own name to its new end when the shared point carried it", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [20, 0], [20, 10]] }, meta(ops, "a chain")));
    must(ops.sketch.break({ curve: "l1", at: [20, 0] }, meta(ops, "pull l1 off the corner")));
    const l1 = curve(ops, "l1") as { end: string }, l2 = curve(ops, "l2") as { start: string };
    expect(l1.end).toBe("l1.end");
    expect(l2.start).not.toBe("l1.end");
    expectClose(pos(ops, l2.start), [20, 0], 1e-9);
  });

  // Curves drawn one after another share the corner they meet at (upstream #20489): Break takes l1 off it and leaves the
  // other two on it.
  it("takes the curve off a corner three curves share, keeping the others joined", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [20, 0]] }, meta(ops, "a line")));
    must(ops.sketch.line({ points: [[20, 0], [20, 10]] }, meta(ops, "on from its end")));
    must(ops.sketch.line({ points: [[20, 0], [30, -10]] }, meta(ops, "a third from the same corner")));
    expect([curve(ops, "l2"), curve(ops, "l3")].map((c) => (c as { start: string }).start)).toEqual(["l1.end", "l1.end"]);
    const corner = () => view(ops).constraints.some((c) => c.kind.kind === "coincident" && c.kind.a !== "origin" && c.kind.b !== "origin");
    expect(corner()).toBe(false);
    must(ops.sketch.break({ curve: "l1", at: [20, 0] }, meta(ops, "pull l1 off the corner")));
    expect((curve(ops, "l1") as { end: string }).end).not.toBe((curve(ops, "l2") as { start: string }).start);
    expect(corner()).toBe(false);
    // l2 and l3 still meet: dragging l2's start takes l3's start along, and leaves l1's end.
    must(ops.sketch.drag({ entity: "l2.start", to: [22, 2] }, meta(ops, "move the corner")));
    const at = (ref: string) => pos(ops, resolvePoint(model(ops), ref)!);
    expectClose(at("l3.start"), at("l2.start"), 1e-6);
    expectClose(at("l2.start"), [22, 2], 1e-6);
    expectClose(at("l1.end"), [20, 0], 1e-6);
  });

  it("finds a shared end only within the cut tolerance of the end", () => {
    const ops = open();
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [10, 5] }, meta(ops, "a rectangle")));
    const m = model(ops);
    expect(sharedEndAt(m, "l1", [10, 0])).not.toBeNull();
    expect(sharedEndAt(m, "l1", [10 - 1e-3, 0])).toBeNull();
    must(ops.sketch.break({ curve: "l2", at: [10, 0] }, meta(ops, "open the corner")));
    expect(sharedEndAt(model(ops), "l2", [10, 0])).toBeNull();
  });

  // Value: protects=a Break that separates a corner re-runs after an earlier amend that keeps the corner (the new end
  // again `l2.start`, at the corner, the far end following the amend) and replays from its log to the same sketch;
  // fails_when=the re-run breaks at crossings or refuses, mints another id for the new end, or replay diverges;
  // why_new=porting guide §10 asks it of a step whose reply is new, and only trim.path had it; seam=none;
  // no_claim=an amend that moves the corner away (Break there then refuses as before).
  it("separates the corner again after an earlier amend, and replays from the log", () => {
    const ops = open();
    const chain = must(ops.sketch.line({ points: [[0, 0], [20, 0], [20, 10]] }, meta(ops, "a chain")));
    must(ops.sketch.break({ curve: "l2", at: [20, 0] }, meta(ops, "pull the corner apart")));
    must(ops.amend(chain.feature!, { points: [[-5, 0], [20, 0], [20, 15]] }, meta(ops, "longer sides")));
    const l1 = curve(ops, "l1") as { end: string }, l2 = curve(ops, "l2") as { start: string; end: string };
    expect(l2.start).toBe("l2.start");
    expect(l1.end).not.toBe(l2.start);
    expectClose(pos(ops, l2.start), [20, 0], 1e-9);
    expectClose(pos(ops, l2.end), [20, 15], 1e-9);
    const log = new DocumentLog();
    for (const e of ops.entries()) log.append(e.entry);
    const fresh = [...new Replayer(kernel, solver).replay(log.fold()).sketches.values()][0]!;
    expect(fresh.model.curves).toEqual(view(ops).curves);
    expect(fresh.model.points.map((p) => p.id)).toEqual(view(ops).points.map((p) => p.id));
  });

  it("splits at given points, and a circle at two into arcs", () => {
    const ops = open();
    must(ops.sketch.circleCenter({ center: [0, 0], radius: 10 }, meta(ops, "a circle")));
    must(ops.sketch.break({ curve: "c1", points: [[10, 0], [-10, 0]] }, meta(ops, "halves")));
    const arcs = view(ops).curves.filter((c) => c.type === "arc");
    expect(arcs).toHaveLength(2);
    expect(view(ops).report.status).toBe("ok");
    expect(refused(ops.sketch.break({ curve: "c1", at: [0, 0], points: [[1, 1]] }, meta(ops, "both")), "BadParams"));
  });
});

describe("sketch.extend: a line", () => {
  it("runs a line's nearer end on to the nearest curve and holds it there", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [10, 0]] }, meta(ops, "a short line")));
    must(ops.sketch.line({ points: [[20, -5], [20, 5]] }, meta(ops, "a wall")));
    must(ops.sketch.line({ points: [[30, -5], [30, 5]] }, meta(ops, "a far wall")));
    const r = must(ops.sketch.extend({ curve: "l1", at: [9, 0] }, meta(ops, "to the wall")));
    expectClose(pos(ops, "l1.end"), [20, 0], 1e-6);
    expect(r.moved).toBe("l1.end");
    expect(view(ops).constraints.some((c) => c.kind.kind === "point_on_curve" && c.kind.point === "l1.end" && c.kind.curve === "l2")).toBe(true);
  });

  // Upstream extend_with_nothing_in_the_way_adds_the_line_the_preview_shows.
  it("with nothing in the way adds the line the preview shows, EXTEND_REACH past the end", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [10, 0]], connect: false, infer: false }, meta(ops, "a lone line")));
    expect(extendPreview(model(ops), "l1", [10, 0])).toEqual([[10, 0], [10 + EXTEND_REACH, 0]]);
    must(ops.sketch.extend({ curve: "l1", at: [10, 0] }, meta(ops, "into empty space")));
    expect(view(ops).curves).toHaveLength(1); // a free end moves out there
    expectClose(pos(ops, "l1.end"), [60, 0], 1e-6);

    // An end joined to other geometry stays where it is: the same click adds a new line out to the preview's end.
    const corner = open();
    must(corner.sketch.line({ points: [[0, 0], [10, 0], [10, 10]], connect: false, infer: false }, meta(corner, "a corner")));
    const r = must(corner.sketch.extend({ curve: "l1", at: [10, 0] }, meta(corner, "past the corner")));
    expect(view(corner).curves).toHaveLength(3);
    const added = view(corner).curves.at(-1) as { start: string; end: string };
    expect(added.start).toBe("l1.end");
    expectClose(pos(corner, added.end), [60, 0], 1e-6);
    expect(r.moved).toBe(added.end);
    expectClose(pos(corner, "l1.end"), [10, 0], 1e-9); // the line being extended stays put
  });

  // Upstream line_extend_joins_a_stop_that_is_another_curves_end.
  it("joins a stop that is another curve's end instead of laying a second point over it", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [0, 45], [15, 45]], connect: false, infer: false }, meta(ops, "an L")));
    must(ops.sketch.line({ points: [[0, 47], [10, 47]], connect: false, infer: false }, meta(ops, "a top line")));
    const before = view(ops);
    expectClose(extendPreview(model(ops), "l1", [0, 45])!.at(-1)!, [0, 47], 1e-6);
    must(ops.sketch.extend({ curve: "l1", at: [0, 45] }, meta(ops, "up to the top line")));
    expect(view(ops).curves).toHaveLength(before.curves.length + 1); // the end carries l2, so the extension is a new line
    expect(view(ops).points).toHaveLength(before.points.length);
    expect((view(ops).curves.at(-1) as { end: string }).end).toBe("l3.start");

    // A free end moves onto the point that is there, and is held to it.
    const free = open();
    must(free.sketch.line({ points: [[0, 0], [0, 45]], connect: false, infer: false }, meta(free, "a line")));
    must(free.sketch.line({ points: [[0, 47], [10, 47]], connect: false, infer: false }, meta(free, "a top line")));
    const n = view(free).points.length;
    must(free.sketch.extend({ curve: "l1", at: [0, 45] }, meta(free, "up to the top line")));
    expect(view(free).points).toHaveLength(n);
    expectClose(pos(free, "l1.end"), [0, 47], 1e-9);
    expect(view(free).constraints.some((c) => c.kind.kind === "coincident" && [c.kind.a, c.kind.b].sort().join() === "l1.end,l2.start")).toBe(true);
  });

  // Upstream exact_extend_takes_one_of_two_stops_at_the_same_distance.
  it("takes one of two stops at the same distance", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [5, 0]], connect: false, infer: false }, meta(ops, "a line")));
    must(ops.sketch.line({ points: [[10, -5], [10, 5]], connect: false, infer: false }, meta(ops, "a wall")));
    must(ops.sketch.line({ points: [[8, -2], [12, 2]], connect: false, infer: false }, meta(ops, "a diagonal through the same point")));
    expectClose(extendPreview(model(ops), "l1", [5, 0])!.at(-1)!, [10, 0], 1e-9);
    must(ops.sketch.extend({ curve: "l1", at: [5, 0] }, meta(ops, "to both")));
    expectClose(pos(ops, "l1.end"), [10, 0], 1e-6);
  });

  // Upstream extend_does_not_treat_a_line_end_inside_a_circle_as_lying_on_it (#9731).
  it("treats an end on a circle as held, but not one inside it", () => {
    const inside = open();
    must(inside.sketch.line({ points: [[0, 5], [10, 5]], connect: false, infer: false }, meta(inside, "a line")));
    must(inside.sketch.line({ points: [[20, -10], [20, 20]], connect: false, infer: false }, meta(inside, "a wall")));
    must(inside.sketch.circleCenter({ center: [5, 5], radius: 60 }, meta(inside, "a circle around the drawing")));
    must(inside.sketch.extend({ curve: "l1", at: [9, 5] }, meta(inside, "to the wall")));
    expect(view(inside).curves).toHaveLength(3);
    expectClose(pos(inside, "l1.end"), [20, 5], 1e-6);

    const on = open();
    must(on.sketch.line({ points: [[0, 5], [10, 5]], connect: false, infer: false }, meta(on, "a line")));
    must(on.sketch.line({ points: [[20, -10], [20, 20]], connect: false, infer: false }, meta(on, "a wall")));
    must(on.sketch.circleCenter({ center: [5, 5], radius: 5 }, meta(on, "a circle through its end")));
    must(on.sketch.extend({ curve: "l1", at: [9, 5] }, meta(on, "to the wall")));
    expect(view(on).curves).toHaveLength(4); // the end on the circle stays put and gains a new line
    expectClose(pos(on, "l1.end"), [10, 5], 1e-6);
  });

  // Generated by /ship coverage audit.
  // Value: protects=grow_line's end_is_held for a line end lying at an arc's end (no shared point, no constraint): it
  // stays and gains a new line; fails_when=growLine drops the arc-end check, so the end slides off the arc's end;
  // why_new=only circles and shared ends were tested as holding; seam=none; no_claim=ends near but off an arc's end.
  it("adds a new line from an end lying at an arc's end", () => {
    const ops = open();
    must(ops.sketch.arcCenterPoint({ center: [0, 0], start: [10, 0], end: [0, 10], connect: false }, meta(ops, "a quarter arc")));
    must(ops.sketch.line({ points: [[0, 20], [0, 10]], connect: false, infer: false }, meta(ops, "a line ending on the arc's end")));
    must(ops.sketch.line({ points: [[-5, -5], [5, -5]], connect: false, infer: false }, meta(ops, "a wall below")));
    expect(view(ops).constraints.some((c) => c.kind.kind === "coincident")).toBe(false); // the ends are only at one place
    const n = view(ops).curves.length;
    const r = must(ops.sketch.extend({ curve: "l1", at: [0, 11] }, meta(ops, "down to the wall")));
    expectClose(pos(ops, "l1.end"), [0, 10], 1e-9); // the end at the arc's end stays put
    expect(view(ops).curves).toHaveLength(n + 1);
    const added = view(ops).curves.at(-1) as { start: string; end: string };
    expect(added.start).toBe("l1.end");
    expectClose(pos(ops, added.end), [0, -5], 1e-6);
    expect(r.moved).toBe(added.end);
    expect(view(ops).constraints.some((c) => c.kind.kind === "point_on_curve" && c.kind.point === added.end && c.kind.curve === "l2")).toBe(true);
  });

  // Upstream extend_from_a_held_end_is_pinned_to_the_curve_it_stops_on.
  it("pins a new line from a held end to the curve it stops on", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [10, 0], [10, 10]], connect: false, infer: false }, meta(ops, "a corner")));
    must(ops.sketch.line({ points: [[20, -10], [20, 10]], connect: false, infer: false }, meta(ops, "a wall")));
    must(ops.sketch.extend({ curve: "l1", at: [10, 0] }, meta(ops, "past the corner")));
    expect(view(ops).curves).toHaveLength(4);
    const added = view(ops).curves.at(-1) as { end: string };
    expectClose(pos(ops, added.end), [20, 0], 1e-6);
    expect(view(ops).constraints.some((c) => c.kind.kind === "point_on_curve" && c.kind.point === added.end && c.kind.curve === "l3")).toBe(true);
    expect(view(ops).report.status).toBe("ok");
  });

  // Upstream grow_line's end_is_held and its test solve: an end a constraint holds, or one the line's own length holds,
  // stays where it is, and the extension is a new line from it.
  it.each([
    ["the line's own length", (ops: PilotCadOps) => must(ops.sketch.dimension({ entities: ["l1"], value: 9 }, meta(ops, "9 long")))],
    ["a coincident", (ops: PilotCadOps) => {
      must(ops.sketch.point({ point: [10, 0], connect: false }, meta(ops, "a point at its end")));
      must(ops.sketch.constraintCoincident({ a: "l1.end", b: view(ops).points.at(-1)!.id }, meta(ops, "held")));
    }],
    ["a point on a curve", (ops: PilotCadOps) => {
      must(ops.sketch.line({ points: [[10, -10], [10, 10]], connect: false, infer: false }, meta(ops, "a guide through its end")));
      must(ops.sketch.constraintCoincident({ a: "l1.end", b: "l3" }, meta(ops, "the end on the guide")));
    }],
    ["a midpoint", (ops: PilotCadOps) => {
      must(ops.sketch.line({ points: [[8, -3], [12, 3]] }, meta(ops, "a crossing line")));
      must(ops.sketch.constraintMidpoint({ point: "l1.end", line: "l3" }, meta(ops, "the end at its middle")));
    }],
    ["a symmetry", (ops: PilotCadOps) => {
      must(ops.sketch.line({ points: [[0, 5], [0, 15]] }, meta(ops, "a mirror line")));
      must(ops.sketch.point({ point: [-10, 0] }, meta(ops, "a mirror image")));
      must(ops.sketch.constraintSymmetry({ a: view(ops).points.at(-1)!.id, b: "l1.end", line: "l3" }, meta(ops, "mirrored")));
    }],
    ["horizontal points", (ops: PilotCadOps) => {
      must(ops.sketch.point({ point: [40, 0] }, meta(ops, "a level point")));
      must(ops.sketch.constraintHorizontalVertical({ points: [view(ops).points.at(-1)!.id, "l1.end"] }, meta(ops, "level")));
    }],
    ["vertical points", (ops: PilotCadOps) => {
      must(ops.sketch.point({ point: [10, 30] }, meta(ops, "a point above")));
      must(ops.sketch.constraintHorizontalVertical({ points: [view(ops).points.at(-1)!.id, "l1.end"], mode: "vertical" }, meta(ops, "above it")));
    }],
  ])("adds a new line from an end %s holds", (_, hold) => {
    const ops = open();
    must(ops.sketch.line({ points: [[1, 0], [10, 0]] }, meta(ops, "a line")));
    must(ops.sketch.line({ points: [[20, -5], [20, 5]] }, meta(ops, "a wall")));
    hold(ops);
    const before = pos(ops, "l1.end"), n = view(ops).curves.length;
    must(ops.sketch.extend({ curve: "l1", at: [9, 0] }, meta(ops, "to the wall")));
    expectClose(pos(ops, "l1.end"), before, 1e-9);
    const added = view(ops).curves.at(-1) as { start: string; end: string };
    expect(view(ops).curves).toHaveLength(n + 1);
    expect(added.start).toBe("l1.end");
    expectClose(pos(ops, added.end), [20, 0], 1e-6);
    expect(view(ops).report.status).toBe("ok");
  });

  // Upstream line_end: a line joined at that end and running on the same way leaves the extension nowhere to go.
  it("refuses an end a line runs on from the same way, and a circle", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [10, 0], [20, 0]], connect: false, infer: false }, meta(ops, "two lines in a row")));
    expect(refused(ops.sketch.extend({ curve: "l1", at: [9, 0] }, meta(ops, "into the next line")), "BadParams").what).toContain("connected to other geometry");
    expect(extendPreview(model(ops), "l1", [9, 0])).toBeNull();
    must(ops.sketch.circleCenter({ center: [50, 50], radius: 3 }, meta(ops, "a circle")));
    expect(refused(ops.sketch.extend({ curve: "c1", at: [53, 50] }, meta(ops, "a circle")), "BadParams").what).toContain("only lines and arcs");
  });

  // Upstream extending_a_line_to_a_center_rectangle_centre_ends_it_on_the_centre.
  it("ends on a center rectangle's centre, not on one diagonal", () => {
    const ops = open();
    must(ops.sketch.rectangleCenter({ center: [3, 2], corner: [12, 6.5] }, meta(ops, "a center rectangle")));
    must(ops.sketch.line({ points: [[3, -1], [3, 0]], connect: false, infer: false }, meta(ops, "a stub below the centre")));
    const stub = view(ops).curves.at(-1)!.id;
    const dof = view(ops).report.dof;
    must(ops.sketch.extend({ curve: stub, at: [3, -0.1] }, meta(ops, "up to the centre")));
    expect(view(ops).report.dof).toBe(dof - 2); // held at the centre, not free to slide along a diagonal
    const centre = view(ops).constraints.find((c) => c.kind.kind === "midpoint")!.kind as { point: string };
    expect(view(ops).constraints.some((c) => c.kind.kind === "coincident" && [c.kind.a, c.kind.b].includes(centre.point) && [c.kind.a, c.kind.b].includes(`${stub}.end`))).toBe(true);
  });

  // Value: protects=upstream extend's first check: a sketch that does not solve as it stands is refused and left as it
  // was, so a free end held by a length never moves against it; fails_when=the solve check is skipped for such a sketch
  // and the end runs to the wall; why_new=/code-review found the skipped test solve; seam=a solver that fails every
  // solve; no_claim=how a real sketch comes to not solve.
  it("refuses a sketch that does not solve as it stands, changing nothing", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [10, 0]], connect: false, infer: false }, meta(ops, "a line")));
    must(ops.sketch.line({ points: [[20, -5], [20, 5]], connect: false, infer: false }, meta(ops, "a wall")));
    const m = model(ops) as { points: { id: string; pos: [number, number] }[]; curves: unknown[] };
    const failing = () => ({ status: "failed" }) as never;
    expect(() => extendCurve(m as never, "l1", [9, 0], failing)).toThrow("solve the existing sketch constraints before extending");
    expect(m.points.find((p) => p.id === "l1.end")!.pos).toEqual([10, 0]);
    expect(m.curves).toHaveLength(2);
  });

  // Value: protects=upstream's TOL (1e-7) for an end on a circle: an end 5e-7 mm inside a circle is free and grows in
  // place, as upstream grows it; fails_when=the on-circle test uses CUT_TOL (1e-6) and adds a new line instead;
  // why_new=/code-review found the looser tolerance; seam=none; no_claim=ends between the two tolerances on an arc's end.
  it("grows an end 5e-7 mm off a circle in place, as upstream's tolerance has it", () => {
    const ops = open();
    must(ops.sketch.circleCenter({ center: [20, 0], radius: 5, connect: false }, meta(ops, "a ring")));
    must(ops.sketch.line({ points: [[1, 0], [15 + 5e-7, 0]], connect: false, infer: false }, meta(ops, "a line just inside the ring")));
    must(ops.sketch.extend({ curve: "l1", at: [14, 0] }, meta(ops, "through the ring")));
    expect(view(ops).curves).toHaveLength(2);
    expectClose(pos(ops, "l1.end"), [25, 0], 1e-6);
  });

  // Value: protects=the preview cache's key: the end Extend grows depends only on which end the cursor is nearer;
  // fails_when=extendEndAt disagrees with the end the click grows, so a cached preview shows the other end's growth;
  // why_new=the preview is now cached per growing end; seam=none; no_claim=the overlay's drawing.
  it("names the end the preview and the click grow", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [10, 0]], connect: false, infer: false }, meta(ops, "a line")));
    expect(extendEndAt(model(ops), "l1", [9, 1])).toBe(true);
    expect(extendEndAt(model(ops), "l1", [1, 1])).toBe(false);
    expectClose(extendPreview(model(ops), "l1", [1, 1])!.at(-1)!, [-EXTEND_REACH, 0], 1e-9);
    expect(extendEndAt(model(ops), "nothing", [1, 1])).toBeNull();
  });

  // Value: protects=upstream line_end's "a line runs on from that end" refusal for lines drawn one by one, which NuoCAD
  // joins by a coincident rather than a shared point; fails_when=lineEnd checks shared point ids only, so Extend lays a
  // 50 mm line over the next one; why_new=Step 11 review (Codex) found the overlap; seam=none; no_claim=upstream (its
  // uses() check has the same gap: a recorded NuoCAD deviation).
  it("refuses an end where a collinear line drawn on from it is joined by a coincident", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [10, 0]], infer: false }, meta(ops, "a line")));
    must(ops.sketch.line({ points: [[10, 0], [20, 0]], infer: false }, meta(ops, "the next line, drawn from its end")));
    expect(view(ops).constraints.some((c) => c.kind.kind === "coincident")).toBe(true); // joined, not one shared point
    const n = view(ops).curves.length;
    expect(refused(ops.sketch.extend({ curve: "l1", at: [9, 0] }, meta(ops, "into the next line")), "BadParams").what).toContain("a line runs on from it");
    expect(view(ops).curves).toHaveLength(n);
  });

  // Value: protects=every extension stops inside MODEL_RANGE_MM, as every drawn point does; fails_when=the 50 mm reach
  // or a near-parallel pair's far meeting point is committed outside the kernel's range; why_new=Step 11 review (Codex)
  // committed a point near -1e7 mm; seam=none; no_claim=arcs whose circle leaves the range between their ends.
  it("refuses an extension that would end outside the model range", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[999_960, 0], [999_990, 0]], connect: false, infer: false }, meta(ops, "a line near the edge")));
    expect(refused(ops.sketch.extend({ curve: "l1", at: [999_990, 0] }, meta(ops, "past the edge")), "BadParams").what).toContain("outside the model range");
    expectClose(pos(ops, "l1.end"), [999_990, 0], 1e-9);
    must(ops.sketch.line({ points: [[0, 10], [10, 10]], connect: false, infer: false }, meta(ops, "a")));
    must(ops.sketch.line({ points: [[0, 20], [10, 20 + 1e-4]], connect: false, infer: false }, meta(ops, "b, nearly parallel")));
    const [a, b] = view(ops).curves.slice(-2).map((c) => c.id);
    expect(refused(ops.sketch.extend({ curves: [a!, b!] }, meta(ops, "meet a million millimetres away")), "BadParams").what).toContain("meet only outside the model range");
  });

  // Value: protects=a solver that throws fails the extend instead of reading as "the end may not move", which would add
  // a new line now and move the end on a later replay (different ids); fails_when=trySolve swallows the exception again;
  // why_new=Step 11 review (Claude and Codex) found the swallowed abort; seam=a solve that throws; no_claim=which the solver
  // inputs throw.
  it("lets a solver abort fail the extend rather than add a different shape", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [10, 0]], connect: false, infer: false }, meta(ops, "a line")));
    const m = model(ops) as { curves: unknown[] };
    let calls = 0;
    const flaky = () => {
      if (++calls > 1) throw new Error("the solver aborted");
      return { status: "ok" } as never;
    };
    expect(() => extendCurve(m as never, "l1", [10, 0], flaky)).toThrow("the solver aborted");
    expect(m.curves).toHaveLength(1);
  });

  it("replays after an earlier amend, from the sketch as it then stands", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [10, 0]], connect: false, infer: false }, meta(ops, "a line")));
    const wall = must(ops.sketch.line({ points: [[20, -5], [20, 5]], connect: false, infer: false }, meta(ops, "a wall")));
    must(ops.sketch.extend({ curve: "l1", at: [9, 0] }, meta(ops, "to the wall")));
    must(ops.amend(wall.feature!, { points: [[30, -5], [30, 5]], connect: false, infer: false }, meta(ops, "the wall further out")));
    expectClose(pos(ops, "l1.end"), [30, 0], 1e-6);
  });
});

describe("sketch.extend: an arc", () => {
  const quarter = (ops: PilotCadOps) => must(ops.sketch.arcCenterPoint({ center: [0, 0], start: [10, 0], end: [0, 10], connect: false }, meta(ops, "a quarter arc")));
  const deg = (ops: PilotCadOps, id: string) => {
    const sh = shapeOf(model(ops), curve(ops, id)!) as { start: number; sweep: number };
    return [(((sh.start * 180) / Math.PI) % 360 + 360) % 360, (sh.sweep * 180) / Math.PI];
  };
  /** A line crossing the radius-10 circle at `d` degrees, 2 mm either side of it. */
  const cutAt = (ops: PilotCadOps, d: number) => {
    const u = [Math.cos((d * Math.PI) / 180), Math.sin((d * Math.PI) / 180)] as const;
    must(ops.sketch.line({ points: [[8 * u[0], 8 * u[1]], [12 * u[0], 12 * u[1]]], connect: false, infer: false }, meta(ops, `a cutter at ${d}°`)));
  };

  // Upstream arc_extend_with_nothing_in_the_way_closes_into_a_full_circle.
  it("with nothing in the way closes into a whole circle, joining its own far end", () => {
    const ops = open();
    quarter(ops);
    const before = view(ops);
    expect(before.profiles).toHaveLength(0);
    const preview = extendPreview(model(ops), "a1", [10, 0])!;
    expectClose(preview[0]!, [10, 0], 1e-6);
    expectClose(preview.at(-1)!, [0, 10], 1e-6);
    must(ops.sketch.extend({ curve: "a1", at: [10, 0] }, meta(ops, "close it")));
    expect(view(ops).curves).toHaveLength(2);
    expect(view(ops).points).toHaveLength(before.points.length); // it joins the arc's own far end
    expect(view(ops).profiles).toHaveLength(1);
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 1 }, meta(ops, "1 mm")));
    expectClose(ops.getState().bodies[0]!.measures.volume_mm3, Math.PI * 100, 1e-6); // the two arcs bound one disc
  });

  // Upstream arc_extend_grows_a_free_end_in_place_to_the_first_geometry.
  it("grows a free end in place to the first geometry, either way round", () => {
    const ops = open();
    quarter(ops);
    cutAt(ops, 200);
    cutAt(ops, 260);
    const n = [view(ops).curves.length, view(ops).points.length];
    must(ops.sketch.extend({ curve: "a1", at: [0, 10] }, meta(ops, "counter-clockwise")));
    expect([view(ops).curves.length, view(ops).points.length]).toEqual(n);
    const [s0, w0] = deg(ops, "a1");
    expectClose([s0!, w0!], [0, 200], 1e-6);
    cutAt(ops, 300);
    must(ops.sketch.extend({ curve: "a1", at: [10, 0] }, meta(ops, "clockwise")));
    const [s1, w1] = deg(ops, "a1");
    expectClose([s1!, w1!], [300, 260], 1e-6);
    expect(view(ops).report.status).toBe("ok");
  });

  // Upstream arc_extend_joins_an_end_that_already_carries_geometry_with_a_new_arc.
  it("joins an end that carries geometry with a new arc", () => {
    const ops = open();
    quarter(ops);
    must(ops.sketch.line({ points: [[0, 10], [0, 20]], infer: false }, meta(ops, "a line on from its end")));
    must(ops.sketch.circleCenter({ center: [12, 0], radius: 10, connect: false }, meta(ops, "a crossing circle")));
    const n = view(ops).points.length;
    must(ops.sketch.extend({ curve: "a1", at: [0, 10] }, meta(ops, "on round")));
    expectClose(deg(ops, "a1"), [0, 90], 1e-9); // the arc keeps its geometry
    const grown = view(ops).curves.at(-1)!;
    expect(grown.type).toBe("arc");
    const g = grown as { start: string; end: string };
    expectClose(pos(ops, g.start), [0, 10], 1e-6);
    expectClose(pos(ops, g.end), [6, -8], 1e-6);
    expect(view(ops).points).toHaveLength(n + 1); // the crossing point is new
    // ...and held on the circle it stops on, so a later drag of the circle keeps the arc's end on it.
    expect(view(ops).constraints.some((c) => c.kind.kind === "point_on_curve" && c.kind.point === g.end && c.kind.curve === "c1")).toBe(true);
  });

  // Upstream arc_extend_closes_the_gap_onto_the_arcs_own_far_end.
  it("closes the gap onto its own far end when the only geometry touches there", () => {
    const ops = open();
    quarter(ops);
    must(ops.sketch.line({ points: [[-3, 10], [3, 10]], connect: false, infer: false }, meta(ops, "a line touching at the far end")));
    const n = view(ops).points.length;
    must(ops.sketch.extend({ curve: "a1", at: [10, 0] }, meta(ops, "clockwise round")));
    expectClose(deg(ops, "a1"), [0, 90], 1e-9);
    const closed = view(ops).curves.at(-1)!.id;
    expectClose(deg(ops, closed)[1]!, 270, 1e-6);
    expect(view(ops).points).toHaveLength(n);
  });

  // Upstream exact_extend_arc_closes_round_a_cutter_inside_its_own_sweep.
  it("passes over a cutter inside its own sweep", () => {
    const ops = open();
    quarter(ops);
    cutAt(ops, 45);
    must(ops.sketch.constraintFix({ entity: "l1" }, meta(ops, "fix the cutter")));
    must(ops.sketch.extend({ curve: "a1", at: [10, 0] }, meta(ops, "the other way round")));
    expectClose(deg(ops, "a1"), [0, 90], 1e-9);
    expectClose(deg(ops, view(ops).curves.at(-1)!.id)[1]!, 270, 1e-6);
  });

  // Upstream arc_extend_stops_on_another_circle_or_arc.
  it("stops on another circle, and joins another arc's end there", () => {
    const ops = open();
    quarter(ops);
    must(ops.sketch.circleCenter({ center: [12, 0], radius: 10, connect: false }, meta(ops, "a crossing circle")));
    const n = [view(ops).curves.length, view(ops).points.length];
    must(ops.sketch.extend({ curve: "a1", at: [0, 10] }, meta(ops, "to the circle")));
    expect([view(ops).curves.length, view(ops).points.length]).toEqual(n);
    expectClose(deg(ops, "a1")[1]!, 90 + 216.869897, 1e-5);
    expectClose(pos(ops, "a1.end"), [6, -8], 1e-6);

    const joined = open();
    quarter(joined);
    must(joined.sketch.arcCenterPoint({ center: [12, 0], start: [2, 0], end: [6, -8], connect: false }, meta(joined, "an arc ending on the crossing")));
    const m = [view(joined).curves.length, view(joined).points.length];
    must(joined.sketch.extend({ curve: "a1", at: [0, 10] }, meta(joined, "to the other arc's end")));
    expect([view(joined).curves.length, view(joined).points.length]).toEqual(m);
    expectClose(pos(joined, "a1.end"), [6, -8], 1e-6);
    expect(view(joined).constraints.some((c) => c.kind.kind === "coincident" && [c.kind.a, c.kind.b].includes("a1.end"))).toBe(true);
  });

  // Generated by /ship coverage audit.
  // Value: protects=upstream arc_aim's same-circle stop: an arc on the extended arc's circle stops it where that arc
  // begins, either way round, and the two close one disc; fails_when=arcAim drops the same-circle branch (no crossing
  // reports it) and the arc runs on over the other; why_new=only the refusal of that branch was tested; seam=none;
  // no_claim=a same-circle arc past the far end.
  it("stops where another arc on its circle begins, either way round", () => {
    const ops = open();
    quarter(ops);
    must(ops.sketch.arcCenterPoint({ center: [0, 0], start: [-10, 0], end: [0, -10], connect: false }, meta(ops, "the opposite quarter")));
    const n = [view(ops).curves.length, view(ops).points.length];
    const ccw = must(ops.sketch.extend({ curve: "a1", at: [0, 10] }, meta(ops, "counter-clockwise to the other arc")));
    expect([view(ops).curves.length, view(ops).points.length]).toEqual(n);
    expectClose(deg(ops, "a1"), [0, 180], 1e-6);
    expect(ccw.moved).toBe("a1.end");
    expect(view(ops).constraints.some((c) => c.kind.kind === "coincident" && [c.kind.a, c.kind.b].sort().join() === "a1.end,a2.start")).toBe(true);
    must(ops.sketch.extend({ curve: "a1", at: [10, 0] }, meta(ops, "clockwise to the other arc's end")));
    expectClose(deg(ops, "a1"), [270, 270], 1e-6);
    expectClose(deg(ops, "a2"), [180, 90], 1e-9); // the other arc stays as drawn
    expect(view(ops).profiles.map((p) => p.curves)).toEqual([["a1", "a2"]]);
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 1 }, meta(ops, "1 mm")));
    expectClose(ops.getState().bodies[0]!.measures.volume_mm3, Math.PI * 100, 1e-6); // the two arcs bound one disc
  });

  it("refuses an arc that already runs on into another arc on its circle", () => {
    const ops = open();
    quarter(ops);
    must(ops.sketch.arcCenterPoint({ center: [0, 0], start: [0, 10], end: [-10, 0], connect: false }, meta(ops, "the next quarter")));
    expect(refused(ops.sketch.extend({ curve: "a1", at: [0, 10] }, meta(ops, "into it")), "BadParams").what).toContain("already continues");
  });
});

describe("sketch.extend: two curves", () => {
  const line = (ops: PilotCadOps, points: [number, number][]) => must(ops.sketch.line({ points, connect: false, infer: false }, meta(ops, "a line"))).created!.curves;
  const coincidents = (ops: PilotCadOps) => view(ops).constraints.filter((c) => c.kind.kind === "coincident").length;

  // Upstream extend_two_lines_meet_in_an_open_l_and_close_into_one_profile.
  it("grows two lines to where they meet and joins them: an open L closes into a profile", () => {
    const ops = open();
    const [a] = line(ops, [[0, 0], [8, 0]]), [b] = line(ops, [[12, 6], [12, 2]]);
    const n = [view(ops).curves.length, view(ops).points.length, coincidents(ops)];
    const r = must(ops.sketch.extend({ curves: [a!, b!] }, meta(ops, "meet")));
    expect([view(ops).curves.length, view(ops).points.length, coincidents(ops)]).toEqual([n[0], n[1], n[2]! + 1]);
    expectClose(pos(ops, `${a}.end`), [12, 0], 1e-6);
    expectClose(pos(ops, `${b}.end`), [12, 0], 1e-6);
    expectClose(pos(ops, r.moved!), [12, 0], 1e-6);
    must(ops.sketch.line({ points: [[12, 6], [0, 0]] }, meta(ops, "the closing line")));
    expect(view(ops).profiles.some((p) => Math.abs(p.area - 36) < 1e-6)).toBe(true);
  });

  // Upstream extend_a_line_and_an_arc_meet_at_the_point_both_reach.
  it("grows a line and an arc to the point both reach", () => {
    const ops = open();
    must(ops.sketch.arcCenterPoint({ center: [0, 0], start: [0, 5], end: [-5, 0], connect: false }, meta(ops, "an arc")));
    const [l] = line(ops, [[-3, -1], [-3, -2]]);
    must(ops.sketch.extend({ curves: ["a1", l!], at: [[-5, 0], [-3, -2]] }, meta(ops, "meet")));
    expectClose(pos(ops, "a1.end"), [-3, -4], 1e-6);
    expectClose(pos(ops, `${l}.end`), [-3, -4], 1e-6);
    expect(coincidents(ops)).toBe(1);
  });

  // Upstream extend_two_lines_grows_only_the_one_that_does_not_reach.
  it("grows only the curve that does not reach", () => {
    const ops = open();
    const [a] = line(ops, [[0, 0], [12, 0]]), [b] = line(ops, [[12, 6], [12, 2]]);
    const n = view(ops).points.length;
    must(ops.sketch.extend({ curves: [a!, b!] }, meta(ops, "meet")));
    expectClose(pos(ops, `${a}.end`), [12, 0], 1e-12);
    expectClose(pos(ops, `${b}.end`), [12, 0], 1e-6);
    expect(view(ops).points).toHaveLength(n);
  });

  // Upstream extend_two_lines_adds_a_line_when_an_end_is_held_by_other_geometry.
  it("adds a line from an end held by other geometry", () => {
    const ops = open();
    const [a] = line(ops, [[0, 0], [8, 0]]), [b] = line(ops, [[12, 6], [12, 2], [14, 2]]);
    const n = [view(ops).curves.length, view(ops).points.length];
    must(ops.sketch.extend({ curves: [a!, b!] }, meta(ops, "meet")));
    expect([view(ops).curves.length, view(ops).points.length]).toEqual([n[0]! + 1, n[1]]);
    expectClose(pos(ops, `${b}.end`), [12, 2], 1e-9);
    const added = view(ops).curves.at(-1) as { start: string; end: string };
    expect([added.start, added.end]).toEqual([`${b}.end`, `${a}.end`]);
  });

  // Generated by /ship coverage audit.
  // Value: protects=upstream extend_pair's dedupe of meeting points: a line tangent to an arc's circle meets it once,
  // and both grow there; fails_when=the double root is kept twice and refused as "two points that take the same growth";
  // why_new=no pair test had a tangent; seam=none; no_claim=near-tangent lines whose roots split past TOL * 10.
  it("grows a line tangent to an arc's circle and the arc to the one point they touch", () => {
    const ops = open();
    must(ops.sketch.arcCenterPoint({ center: [0, 0], start: [5, 0], end: [0, 5], connect: false }, meta(ops, "an arc")));
    const [l] = line(ops, [[-10, -5], [-8, -5]]);
    must(ops.sketch.extend({ curves: ["a1", l!] }, meta(ops, "meet at the tangent point")));
    expectClose(pos(ops, "a1.start"), [0, -5], 1e-6);
    expectClose(pos(ops, `${l}.end`), [0, -5], 1e-6);
    expectClose(pos(ops, "a1.end"), [0, 5], 1e-9);
    expect(coincidents(ops)).toBe(1);
  });

  // Upstream extend_two_curves_refuses_what_cannot_meet_and_changes_nothing, _refuses_a_spline_and_an_infinite_line (the
  // circle stands in for curves NuoCAD lacks) and extend_two_collinear_lines_are_refused_as_collinear. The rows from
  // "do not meet" on were added by the /ship coverage audit: supportMeets' empty and same-circle results, a pair already
  // meeting, and a reach error (a line running on from the chosen end) reported over the generic "shorten".
  it("refuses what cannot meet, and changes nothing", () => {
    const ops = open();
    const [a] = line(ops, [[0, 0], [8, 0]]), [b] = line(ops, [[12, 6], [12, 2]]), [p] = line(ops, [[0, 5], [8, 5]]), [c] = line(ops, [[12, 0], [16, 0]]);
    must(ops.sketch.circleCenter({ center: [50, 50], radius: 3, connect: false }, meta(ops, "a circle")));
    must(ops.sketch.arcCenterPoint({ center: [-50, -50], start: [-45, -50], end: [-50, -45], connect: false }, meta(ops, "an arc far off")));
    must(ops.sketch.arcCenterPoint({ center: [-50, -50], start: [-55, -50], end: [-50, -55], connect: false }, meta(ops, "an arc on its circle")));
    must(ops.sketch.arcCenterPoint({ center: [-50, -50], start: [-42, -50], end: [-50, -42], connect: false }, meta(ops, "a concentric arc")));
    const [d] = line(ops, [[20, -10], [25, -10]]), [e] = line(ops, [[25, -5], [25, -10]]);
    const [r1] = line(ops, [[0, 20], [10, 20], [20, 20]]);
    const before = JSON.stringify(view(ops));
    const cases: [Record<string, unknown>, string][] = [
      [{ curves: [a, p] }, "parallel"],
      [{ curves: [a, c] }, "collinear"],
      [{ curves: [a, a] }, "twice"],
      [{ curves: [a, "l99"] }, "no sketch curve"],
      [{ curves: [a, "c1"] }, "only lines and arcs"],
      [{ curve: a, at: [8, 0], curves: [a, b] }, "not both"],
      [{ curves: [a] }, "exactly two"],
      [{ curves: [a, b], at: [[0, 0], [12, 6]] }, "shorten"],
      [{ curves: [a, b], at: [8, 0] }, "one point per curve"],
      [{ curves: [a, "a1"] }, "do not meet"],
      [{ curves: ["a1", "a2"] }, "one circle"],
      [{ curves: ["a1", "a3"] }, "do not meet"],
      [{ curves: [d, e] }, "already meet"],
      [{ curves: [r1, b] }, "connected to other geometry"],
    ];
    for (const [params, expected] of cases) expect(refused(ops.sketch.extend(params as never, meta(ops, "refused")), "BadParams").what).toContain(expected);
    expect(JSON.stringify(view(ops))).toBe(before);
  });

  // Upstream extend_two_curves_is_one_undo_step and extend_two_curves_meeting_at_the_origin_returns_the_joined_end.
  it("is one undo step, and returns the joined end rather than the origin it meets at", () => {
    const ops = open();
    const [a] = line(ops, [[-8, 0], [-4, 0]]), [b] = line(ops, [[0, 4], [0, 2]]);
    const before = JSON.stringify(view(ops).points);
    const r = must(ops.sketch.extend({ curves: [a!, b!] }, meta(ops, "meet at the origin")));
    expect(r.moved).not.toBe("origin");
    expect([`${a}.end`, `${b}.end`]).toContain(r.moved);
    expectClose(pos(ops, r.moved!), [0, 0], 1e-6);
    must(ops.undo(meta(ops, "undo")));
    expect(JSON.stringify(view(ops).points)).toBe(before);
  });

  // Value: protects=a line tangent to an arc within rounding noise meets it once in the two-curve form (intersectionsWithin()'
  // tolerance); fails_when=supportMeets solves the quadratic with no tolerance, finds two roots ~3e-6 mm apart and refuses
  // with "same growth"; why_new=Step 11 review (Claude) found the refusal; seam=none; no_claim=circle-circle tangency.
  it("joins a line tangent to an arc within rounding noise", () => {
    const m = emptySketch();
    addArc(m, { pos: [0, 0] }, { pos: [5, 0] }, { pos: [0, 5] });
    const l = addLine(m, addPoint(m, [-10, -5 + 1e-12]).id, addPoint(m, [-8, -5 + 1e-12]).id);
    const moved = extendPair(m, ["a1", l.id], null);
    expectClose(m.points.find((q) => q.id === moved)!.pos, [0, -5], 1e-5);
    expect(m.constraints.filter((k) => k.kind.kind === "coincident")).toHaveLength(1);
  });

  // Upstream extend_two_arcs_meet_at_the_one_point_both_reach.
  it("grows two arcs to the one point both reach", () => {
    const ops = open();
    must(ops.sketch.arcCenterPoint({ center: [0, 0], start: [5, 0], end: [0, 5], connect: false }, meta(ops, "arc 1")));
    must(ops.sketch.arcCenterPoint({ center: [6, 0], start: [11, 0], end: [6, 5], connect: false }, meta(ops, "arc 2")));
    must(ops.sketch.extend({ curves: ["a1", "a2"] }, meta(ops, "meet")));
    expectClose(pos(ops, "a1.start"), [3, -4], 1e-6);
    expectClose(pos(ops, "a2.start"), [3, -4], 1e-6);
    expect(coincidents(ops)).toBe(1);
  });

  // Upstream extend_two_arcs_take_the_meeting_point_with_the_least_growth.
  it("takes the meeting point with the least growth", () => {
    const ops = open();
    must(ops.sketch.arcCenterPoint({ center: [0, 0], start: [4.330127, -2.5], end: [4.698463, 1.710101], connect: false }, meta(ops, "arc 1")));
    must(ops.sketch.arcCenterPoint({ center: [6, 0], start: [1.669873, 2.5], end: [1.669873, -2.5], connect: false }, meta(ops, "arc 2")));
    const end = pos(ops, "a1.end");
    must(ops.sketch.extend({ curves: ["a1", "a2"] }, meta(ops, "meet")));
    expectClose(pos(ops, "a1.start"), [3, -4], 1e-5);
    expectClose(pos(ops, "a2.end"), [3, -4], 1e-5);
    expectClose(pos(ops, "a1.end"), end, 1e-9);
  });

  // Upstream extend_two_arcs_with_two_equal_meeting_points_is_refused.
  it("refuses two meeting points that take the same growth", () => {
    const ops = open();
    must(ops.sketch.arcCenterPoint({ center: [0, 0], start: [4.330127, -2.5], end: [4.330127, 2.5], connect: false }, meta(ops, "arc 1")));
    must(ops.sketch.arcCenterPoint({ center: [6, 0], start: [1.669873, 2.5], end: [1.669873, -2.5], connect: false }, meta(ops, "arc 2")));
    expect(refused(ops.sketch.extend({ curves: ["a1", "a2"] }, meta(ops, "meet")), "BadParams").what).toContain("same growth");
  });

  // Upstream extend_a_held_arc_end_adds_a_new_arc_and_the_line_joins_it.
  it("adds a new arc from a held arc end, and the line joins it", () => {
    const ops = open();
    must(ops.sketch.arcCenterPoint({ center: [0, 0], start: [0, 5], end: [-5, 0], connect: false }, meta(ops, "an arc")));
    must(ops.sketch.line({ points: [[-5, 0], [-5, -3]], infer: false }, meta(ops, "a line down from its end")));
    const [l] = line(ops, [[-3, -1], [-3, -2]]);
    const n = [view(ops).curves.length, coincidents(ops)];
    must(ops.sketch.extend({ curves: ["a1", l!], at: [[-5, 0], [-3, -2]] }, meta(ops, "meet")));
    expect([view(ops).curves.length, coincidents(ops)]).toEqual([n[0]! + 1, n[1]! + 1]);
    expectClose(pos(ops, "a1.end"), [-5, 0], 1e-9);
    expectClose(pos(ops, `${l}.end`), [-3, -4], 1e-6);
    const added = view(ops).curves.at(-1)!;
    expect(added.type).toBe("arc");
    expectClose(pos(ops, (added as { end: string }).end), [-3, -4], 1e-6);
  });
});

describe("sketch.fillet", () => {
  const rectArea = (w: number, h: number, r: number) => w * h - (4 - Math.PI) * r * r;
  const volume = (ops: PilotCadOps) => {
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 1 }, meta(ops, "1 mm")));
    return ops.getState().bodies[0]!.measures.volume_mm3;
  };

  it("rounds a rectangle's corner by its point: tangent arc, lines cut back, one radius dimension", () => {
    const ops = open();
    must(ops.sketch.rectangleTwoPoint({ p0: [10, 10], p1: [50, 30] }, meta(ops, "a plate")));
    must(ops.sketch.fillet({ point: "p3", radius: 5 }, meta(ops, "round the top right")));
    const v = view(ops);
    const arc = v.curves.find((c) => c.type === "arc")!;
    expectClose(pos(ops, (arc as { center: string }).center), [45, 25], 1e-6);
    expect(v.constraints.filter((c) => c.kind.kind === "tangent")).toHaveLength(2);
    expect(v.constraints.filter((c) => c.kind.kind === "radius").map((c) => (c.kind as { value: number }).value)).toEqual([5]);
    expect(v.points.some((p) => p.id === "p3")).toBe(false); // nothing measured to the sharp corner, so it went
    expect(v.report.status).toBe("ok");
    expectClose(volume(ops), 40 * 20 - (1 - Math.PI / 4) * 25, 1e-6);
  });

  it("rounds several corners alike: the first arc dimensioned, the rest equal to it", () => {
    const ops = open();
    must(ops.sketch.rectangleTwoPoint({ p0: [10, 10], p1: [50, 30] }, meta(ops, "a plate")));
    must(ops.sketch.fillet({ points: ["p1", "p2", "p3", "p4"], radius: 4 }, meta(ops, "round them all")));
    const v = view(ops);
    expect(v.constraints.filter((c) => c.kind.kind === "radius")).toHaveLength(1);
    expect(v.constraints.filter((c) => c.kind.kind === "equal")).toHaveLength(3);
    expectClose(volume(ops), rectArea(40, 20, 4), 1e-6);
  });

  it("keeps a corner something measures to as a virtual corner on both lines, and welds lines drawn apart", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [20, 0]] }, meta(ops, "a")));
    must(ops.sketch.line({ points: [[20, 0], [20, 20]] }, meta(ops, "b, tied to a's end")));
    must(ops.sketch.dimension({ entities: ["l1"], value: 20 }, meta(ops, "a is 20 long")));
    must(ops.sketch.fillet({ a: "l1", b: "l2", radius: 3 }, meta(ops, "round the corner")));
    const v = view(ops);
    expect(v.points.some((p) => p.id.startsWith("corner"))).toBe(true); // l1.end, measured to, became a virtual corner
    expect(v.constraints.filter((c) => c.kind.kind === "point_on_curve")).toHaveLength(2);
    expect(v.constraints.some((c) => c.kind.kind === "distance" && (c.kind as { value: number }).value === 20)).toBe(true);
    expect(v.report.status).toBe("ok");
  });

  // Value: protects=upstream weld_corner (#7507): a dimension measuring to the second line's end holds the welded
  // corner, not an orphan point; fails_when=cornerOf drops only the coincidence and leaves the dimension on a point no
  // curve uses; why_new=/code-review found the orphaned constraints; seam=none; no_claim=welding arcs (not ported).
  it("moves what held the second line's end onto the welded corner", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[5, 0], [20, 0]] }, meta(ops, "a")));
    // Drawn apart (a drawing merges into the end it lands on, upstream #20489): the fillet welds the two ends.
    must(ops.sketch.line({ points: [[20, 0], [20, 20]], connect: false }, meta(ops, "b, from a's end, apart")));
    must(ops.sketch.dimension({ entities: ["origin", "l2.start"], value: 20 }, meta(ops, "the corner 20 from the origin")));
    must(ops.sketch.fillet({ a: "l1", b: "l2", radius: 3 }, meta(ops, "round the corner")));
    const v = view(ops);
    expect(v.points.some((p) => p.id === "l2.start")).toBe(false); // welded away
    const d = v.constraints.find((c) => c.kind.kind === "distance")!.kind as { a: string; b: string };
    const corner = d.a === "origin" ? d.b : d.a;
    // The dimension now measures to the virtual corner, which both lines hold.
    expect(v.constraints.filter((c) => c.kind.kind === "point_on_curve" && c.kind.point === corner).map((c) => (c.kind as { curve: string }).curve).sort()).toEqual(["l1", "l2"]);
    expectClose(pos(ops, corner), [20, 0], 1e-6);
    expect(v.report.status).toBe("ok");
  });

  it("refuses a radius too large for the corner and parallel lines", () => {
    const ops = open();
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [10, 10] }, meta(ops, "a square")));
    expect(refused(ops.sketch.fillet({ point: "p1", radius: 20 }, meta(ops, "too large")), "BadParams").what).toContain("too large");
    must(ops.sketch.line({ points: [[20, 0], [30, 0], [40, 0]] }, meta(ops, "a straight run")));
    expect(refused(ops.sketch.fillet({ point: "l5.end", radius: 1 }, meta(ops, "no corner")), "BadParams").what).toContain("parallel");
  });
});

describe("sketch chamfers", () => {
  const plate = () => {
    const ops = open();
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 20] }, meta(ops, "a plate")));
    return ops;
  };
  const area = (ops: PilotCadOps) => {
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 1 }, meta(ops, "1 mm")));
    return ops.getState().bodies[0]!.measures.volume_mm3;
  };

  it("cuts a corner equally, by two distances, and by a distance and an angle", () => {
    let ops = plate();
    must(ops.sketch.chamferEqualDistance({ point: "p3", distance: 4 }, meta(ops, "4 mm")));
    expectClose(area(ops), 800 - 8, 1e-6);
    ops = plate();
    must(ops.sketch.chamferTwoDistance({ a: "l2", b: "l3", distance: 6, distance2: 2 }, meta(ops, "6 by 2")));
    expectClose(pos(ops, (view(ops).curves.at(-1) as { start: string }).start), [40, 14], 1e-6); // 6 back along the right side
    expectClose(area(ops), 800 - 6, 1e-6);
    ops = plate();
    must(ops.sketch.chamferDistanceAngle({ a: "l2", b: "l3", distance: 5, angle: 45 }, meta(ops, "5 at 45°")));
    expectClose(area(ops), 800 - 12.5, 1e-6);
  });

  it("refuses a corner listed twice and an angle that misses the other line", () => {
    const ops = plate();
    expect(refused(ops.sketch.chamferEqualDistance({ points: ["p3", { a: "l2", b: "l3" }], distance: 2 }, meta(ops, "twice")), "BadParams").what).toContain("twice");
    expect(refused(ops.sketch.chamferDistanceAngle({ point: "p3", distance: 2, angle: 95 }, meta(ops, "too steep")), "BadParams").what).toContain("does not meet");
  });
});

describe("sketch.rectangle.rounded", () => {
  it("draws a rectangle with four equal rounded corners and a centre point", () => {
    const ops = open();
    must(ops.sketch.rectangleRounded({ p0: [0, 0], p1: [40, 20], radius: 5 }, meta(ops, "a rounded plate")));
    const v = view(ops);
    expect(v.curves.filter((c) => c.type === "arc" && !c.construction)).toHaveLength(4);
    expect(v.curves.filter((c) => c.type === "line" && c.construction)).toHaveLength(1); // the diagonal
    expect(v.constraints.filter((c) => c.kind.kind === "radius")).toHaveLength(1);
    const centre = v.constraints.find((c) => c.kind.kind === "midpoint")!.kind as { point: string };
    expectClose(pos(ops, centre.point), [20, 10], 1e-6);
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 1 }, meta(ops, "1 mm")));
    expectClose(ops.getState().bodies[0]!.measures.volume_mm3, 800 - (4 - Math.PI) * 25, 1e-6);
    expect(refused(new PilotCadOps(kernel, solver).sketch.rectangleRounded({ p0: [0, 0], p1: [10, 10], radius: 5 }, { intent: "x", expected_revision: 0, operationId: "rr" }), "Disabled"));
  });

  it("refuses a radius of half the shorter side or more", () => {
    const ops = open();
    expect(refused(ops.sketch.rectangleRounded({ p0: [0, 0], p1: [40, 10], radius: 5 }, meta(ops, "too round")), "BadParams").what).toContain("less than half");
  });
});

describe("sketch.mirror", () => {
  it("copies entities across a line, each copied point held symmetric, a point on the line shared", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, -20], [0, 20]], construction: true }, meta(ops, "a mirror line")));
    must(ops.sketch.line({ points: [[0, 10], [15, 10], [15, -10], [0, -10]] }, meta(ops, "half an outline, ending on the line")));
    must(ops.sketch.circleCenter({ center: [8, 0], radius: 3 }, meta(ops, "a hole")));
    const r = must(ops.sketch.mirror({ entities: ["l2", "l3", "l4", "c1"], line: "l1" }, meta(ops, "the other half")));
    expect(r.created!.curves).toHaveLength(4);
    const v = view(ops);
    expect(v.constraints.filter((c) => c.kind.kind === "symmetric")).toHaveLength(3); // two corners and the circle's centre
    expect(v.constraints.some((c) => c.kind.kind === "equal" && c.kind.a === "c1")).toBe(true);
    expect(v.report.status).toBe("ok");
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 1 }, meta(ops, "1 mm")));
    expectClose(ops.getState().bodies[0]!.measures.volume_mm3, 30 * 20 - 2 * Math.PI * 9, 1e-6);
  });

  it("follows the original when it changes, and takes the sketch axes", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, -20], [0, 20]] }, meta(ops, "a mirror line")));
    must(ops.sketch.constraintFix({ entity: "l1" }, meta(ops, "hold it")));
    must(ops.sketch.point({ point: [5, 5] }, meta(ops, "a point")));
    must(ops.sketch.mirror({ entities: ["p1"], line: "l1" }, meta(ops, "its mirror image")));
    must(ops.sketch.drag({ entity: "p1", to: [7, 2] }, meta(ops, "move the original")));
    expectClose(pos(ops, "p2"), [-7, 2], 1e-6);
    // The sketch's y axis mirrors too (upstream afe7dcd4e): the same image as the line on it.
    const r = must(ops.sketch.mirror({ entities: ["p1"], line: "y" }, meta(ops, "the y axis")));
    expectClose(pos(ops, r.created!.points.find((q) => view(ops).points.find((x) => x.id === q)?.link === undefined)!), [-7, 2], 1e-6);
  });
});

describe("sketch.move", () => {
  it("moves and turns entities, letting go of the origin and turning axis constraints at quarter turns", () => {
    const ops = open();
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [20, 10] }, meta(ops, "a plate on the origin")));
    must(ops.sketch.move({ entities: ["l1", "l2", "l3", "l4"], angle: 90, center: [0, 0], translate: [5, 0] }, meta(ops, "turn it upright")));
    const v = view(ops);
    expectClose(pos(ops, "p3"), [-5, 20], 1e-6); // (20, 10) turned to (-10, 20), moved by (5, 0)
    expect(v.constraints.some((c) => c.kind.kind === "coincident")).toBe(false); // the origin let go
    expect(v.constraints.find((c) => c.kind.kind !== "fix" && "curve" in c.kind && c.kind.curve === "l1")!.kind.kind).toBe("vertical");
    expect(v.report.status).toBe("ok");
    must(ops.sketch.move({ entities: ["l1", "l2", "l3", "l4"], angle: 30 }, meta(ops, "turn it a little")));
    expect(view(ops).constraints.filter((c) => c.kind.kind === "horizontal" || c.kind.kind === "vertical")).toHaveLength(0);
  });

  // Value: protects=sketch.move's rotate_constraints: false keeps the axis constraints a turn would drop or swap;
  // fails_when=the flag is ignored or inverted (moveInPlace always turns them); why_new=the other move test runs only the
  // default; seam=none; no_claim=how the solver settles the kept constraints after the turn.
  it("keeps axis constraints as they are with rotate_constraints: false", () => {
    const ops = open();
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [20, 10] }, meta(ops, "a plate on the origin")));
    const axis = () => view(ops).constraints.filter((c) => c.kind.kind === "horizontal" || c.kind.kind === "vertical").map((c) => c.kind);
    const before = axis();
    expect(before.length).toBeGreaterThan(0);
    must(ops.sketch.move({ entities: ["l1", "l2", "l3", "l4"], angle: 30, rotate_constraints: false }, meta(ops, "turn, keep the ties")));
    expect(axis()).toEqual(before);
  });

  it("copies with copy: true and leaves the original; refuses fixed points and a move of nothing", () => {
    const ops = open();
    must(ops.sketch.circleCenter({ center: [10, 10], radius: 2 }, meta(ops, "a hole")));
    const r = must(ops.sketch.move({ entities: ["c1"], translate: [10, 0], copy: true }, meta(ops, "another hole")));
    expect(r.created!.curves).toEqual(["c2"]);
    expectClose(pos(ops, "c1.center"), [10, 10], 1e-9);
    expectClose(pos(ops, (view(ops).curves[1] as { center: string }).center), [20, 10], 1e-9);
    must(ops.sketch.constraintFix({ entity: "c1" }, meta(ops, "hold the first")));
    expect(refused(ops.sketch.move({ entities: ["c1"], translate: [1, 0] }, meta(ops, "move it")), "BadParams").what).toContain("fixed");
    refused(ops.sketch.move({ entities: ["c2"] }, meta(ops, "nowhere")), "BadParams");
  });
});

describe("sketch modify refusals", () => {
  // Generated by /ship coverage audit.
  // Value: protects=break, fillet and chamfer refuse bad picks with BadParams and no side effects;
  // fails_when=a guard in modify.ts is dropped or its message changes meaning; why_new=these refusal branches had no
  // test; seam=none; no_claim=UI presentation of the refusals
  it("refuses a break where the curve is already broken", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [30, 0]] }, meta(ops, "a line")));
    must(ops.sketch.break({ curve: "l1", points: [[10, 0]] }, meta(ops, "break once")));
    // A cut inside the line but within BREAK_GAP of its end (the earlier break) is no new break.
    expect(refused(ops.sketch.break({ curve: "l1", points: [[10 - 5e-7, 0]] }, meta(ops, "at the break again")), "BadParams").what).toContain("already broken");
  });

  it("refuses a fillet of one line with itself", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [10, 0]] }, meta(ops, "a")));
    must(ops.sketch.line({ points: [[20, 5], [20, 15]] }, meta(ops, "b")));
    expect(refused(ops.sketch.fillet({ a: "l1", b: "l1", radius: 1 }, meta(ops, "same")), "BadParams").what).toContain("two different curves");
  });

  // Generated by /ship coverage audit.
  // Value: protects=a fillet joining two lines drawn apart refuses when one constraint names both ends it would weld
  // (the corner would be named twice), and leaves the sketch as it was; fails_when=cornerOf welds anyway and the
  // constraint ends up naming the corner twice (a degenerate constraint); why_new=the "measures between the corner's two
  // ends" refusal had no test; seam=none; no_claim=which constraint kinds can name both ends.
  it("refuses a fillet where one constraint names both ends it would weld", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[5, 0], [20, 0]] }, meta(ops, "a")));
    // A's end held, b's start is tied to it by a Coincident rather than merged into it (upstream #20489).
    must(ops.sketch.constraintFix({ entity: "l1.end" }, meta(ops, "a's end held")));
    must(ops.sketch.line({ points: [[20, 0], [20, 20]] }, meta(ops, "b, tied to a's end")));
    must(ops.sketch.constraintHorizontalVertical({ points: ["l1.end", "l2.start"] }, meta(ops, "the two ends level")));
    const before = view(ops);
    expect(refused(ops.sketch.fillet({ a: "l1", b: "l2", radius: 3 }, meta(ops, "round the corner")), "BadParams").what).toContain("measures between the corner's two ends");
    expect(view(ops).points.map((p) => p.id)).toEqual(before.points.map((p) => p.id));
    expect(view(ops).curves.filter((c) => c.type === "arc")).toHaveLength(0);
  });

  // Generated by /ship coverage audit.
  // Value: protects=welding a corner whose second line starts at the origin keeps the origin as the corner and welds the
  // first line's own end away; fails_when=cornerOf's keep/gone swap for ORIGIN is lost and the origin point is removed
  // (or renamed) from the sketch; why_new=the weld tests start at free points, never at the origin; seam=none;
  // no_claim=welding at the origin when it is the first line's end (already shared, no weld).
  it("welds onto the origin, never away from it", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[10, 0], [0, 0]] }, meta(ops, "a, ending at the origin")));
    expect(view(ops).constraints.some((c) => c.kind.kind === "coincident")).toBe(true); // l1.end tied to the origin
    must(ops.sketch.line({ points: ["origin", [0, 10]] }, meta(ops, "b, from the origin itself")));
    must(ops.sketch.fillet({ a: "l1", b: "l2", radius: 2 }, meta(ops, "round the corner")));
    const v = view(ops);
    expect(v.points.some((p) => p.id === "origin")).toBe(true);
    expectClose(pos(ops, "origin"), [0, 0], 1e-12);
    expect(v.points.some((p) => p.id === "l1.end")).toBe(false); // welded away
    expect(v.constraints.some((c) => c.kind.kind === "coincident" && c.kind.a === c.kind.b)).toBe(false);
    expect(v.curves.filter((c) => c.type === "arc")).toHaveLength(1);
    expect(v.report.status).toBe("ok");
  });

  it("validates chamfer and fillet params before evaluating", () => {
    const ops = open();
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 20] }, meta(ops, "a plate")));
    expect(refused(ops.sketch.chamferTwoDistance({ point: "p3", distance: 2 } as never, meta(ops, "no distance2")), "BadParams").what).toContain("/distance2");
    expect(refused(ops.sketch.chamferDistanceAngle({ point: "p3", distance: 2, angle: 180 }, meta(ops, "flat")), "BadParams").what).toContain("/angle");
    expect(refused(ops.sketch.fillet({ point: "p3", a: "l2", b: "l3", radius: 1 } as never, meta(ops, "both corner forms")), "BadParams").what).toContain("/point");
    expect(refused(ops.sketch.fillet({ points: [], radius: 1 } as never, meta(ops, "empty corners")), "BadParams").what).toContain("/points");
    expect(view(ops).curves).toHaveLength(4);
  });
});
