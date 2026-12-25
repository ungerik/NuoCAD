// Sketch patterns, ported from solidcraft's crates/engine/src/cmd/sketch_pattern_tests.rs and called through PilotCadOps
// as an agent would: positions, ids and relation counts are upstream's expectations. Upstream names seeds with `id`
// params NuoCAD's drawing commands do not take; the generated ids stand in (`c1`, `l1`…).

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import type { Vec2 } from "../src/kernel/types.js";
import { expectClose, kernel, meta, must, refused, reopened, solver } from "./support.js";
import { addArc, addConstraint, addLineAt, addPoint, canMergePoints, curveRolePoint, emptySketch, MAX_ENTITIES, pointIsProtected } from "../src/sketch/model.js";
import { followPatternSeeds, patternImage, placePattern, type SketchPattern } from "../src/sketch/pattern.js";
import { applyPattern } from "../src/ops/sketchpattern.js";
import { extendCurve } from "../src/sketch/modify.js";

function open(): PilotCadOps {
  const ops = new PilotCadOps(kernel, solver);
  must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
  return ops;
}

const view = (ops: PilotCadOps) => ops.sketches().at(-1)!;
/** A point's position: an id or `<curve>.start|end|center`. */
function pos(ops: PilotCadOps, ref: string): Vec2 {
  const v = view(ops);
  const direct = v.points.find((p) => p.id === ref);
  if (direct) return direct.pos;
  const [cid, role] = ref.split(".") as [string, "start" | "end" | "center"];
  const c = v.curves.find((x) => x.id === cid) as unknown as Record<string, string> | undefined;
  if (!c) throw new Error(`no point ${ref}`);
  const id = c.type === "arc" && c["reversed"] ? (role === "start" ? c["end"] : role === "end" ? c["start"] : c[role]) : c[role];
  return v.points.find((p) => p.id === id)!.pos;
}
const turned = (q: Vec2, deg: number, c: Vec2 = [0, 0]): Vec2 => {
  const a = (deg * Math.PI) / 180, d = [q[0] - c[0], q[1] - c[1]];
  return [c[0] + d[0]! * Math.cos(a) - d[1]! * Math.sin(a), c[1] + d[0]! * Math.sin(a) + d[1]! * Math.cos(a)];
};
/** Every copy where its relation puts it (upstream check_relations, for the pattern relations). */
function checkRelations(ops: PilotCadOps) {
  const v = view(ops);
  expect(v.report.status).toBe("ok");
  for (const c of v.constraints) {
    if (c.kind.kind !== "pattern_point") continue;
    const k = c.kind;
    const ctr = k.center === null ? [0, 0] as Vec2 : pos(ops, k.center);
    let want = turned(pos(ops, k.p), (k.angle * 180) / Math.PI, ctr);
    want = [want[0] + k.offset[0], want[1] + k.offset[1]];
    for (const d of k.directions) {
      if (!d) continue;
      const l = v.curves.find((x) => x.id === d[0]) as { start: string; end: string };
      const a = pos(ops, l.start), b = pos(ops, l.end), len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const u = [(b[0] - a[0]) / len, (b[1] - a[1]) / len] as const;
      want = [want[0] + u[0] * d[1][0] - u[1] * d[1][1], want[1] + u[1] * d[1][0] + u[0] * d[1][1]];
    }
    expectClose(pos(ops, k.q), want, 1e-6);
  }
}

describe("sketch.pattern.rectangular", () => {
  // Upstream left_and_right_alignments_are_independent_and_invalid_alignment_values_roll_back.
  it("places copies left and right of the original independently per direction, and refuses bad alignments", () => {
    const ops = open();
    must(ops.sketch.circleCenter({ center: [5, 5], radius: 2 }, meta(ops, "a hole")));
    const out = must(ops.sketch.patternRectangular({ entities: ["c1"], count: 3, spacing: 20, count2: 2, spacing2: 10, alignment: "left", alignment2: "right" }, meta(ops, "a grid of holes")));
    expect(out.pattern).toBe("pat1");
    const copies = out.created!.curves;
    expect(copies).toHaveLength(5);
    const far = copies[4]!;
    expectClose(pos(ops, `${far}.center`), [-35, 15]);
    must(ops.sketch.patternRectangular({ pattern: out.pattern!, alignment: "right", alignment2: "left" }, meta(ops, "the other way")));
    expectClose(pos(ops, `${far}.center`), [45, -5]);
    for (const bad of [{ reversed: "true" }, { reversed2: null }, { alignment: "unknown" }, { alignment2: null }]) {
      refused(ops.sketch.patternRectangular({ pattern: out.pattern!, ...(bad as object) }, meta(ops, "a bad setting")), "BadParams");
    }
    checkRelations(ops);
  });

  // Upstream rectangular_pattern_preserves_signed_two_axis_offsets_and_circle_radii.
  it("keeps signed offsets along both directions and the seed's radius through drags", () => {
    const ops = open();
    must(ops.sketch.circleCenter({ center: [10, 5], radius: 2 }, meta(ops, "a hole")));
    const out = must(ops.sketch.patternRectangular({ entities: ["c1"], dir: [0, 1], count: 3, spacing: -8, count2: 2, spacing2: 6 }, meta(ops, "a column of holes")));
    expect(out.evaluation.sketch?.dof).toBe(3);
    must(ops.sketch.drag({ entity: "c1.center", from: [10, 5], to: [12, 7] }, meta(ops, "move the seed")));
    must(ops.sketch.drag({ entity: "c1", from: [14, 7], to: [16, 7] }, meta(ops, "grow the seed")));
    checkRelations(ops);
    for (const id of out.created!.curves) expect((view(ops).curves.find((c) => c.id === id) as { r: number }).r).toBeCloseTo(4, 6);
    expectClose(pos(ops, "c2.center"), [6, 7]);
    expectClose(pos(ops, "c6.center"), [6, -9]);
  });

  // Upstream constrained_seed_prevents_independent_copy_motion (rectangular half).
  it("holds a copy where its fixed seed puts it", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[10, 0], [20, 0]] }, meta(ops, "a seed line")));
    must(ops.sketch.constraintFix({ entity: "l1" }, meta(ops, "hold it")));
    const out = must(ops.sketch.patternRectangular({ entities: ["l1"], count: 4, spacing: 10 }, meta(ops, "four in a row")));
    expect(out.evaluation.sketch?.dof).toBe(0);
    const before = pos(ops, "l2.start");
    // NuoCAD refuses a drag the constraints do not let move at all (upstream leaves the copy where it was).
    expect(refused(ops.sketch.drag({ entity: "l2.start", from: [before[0], before[1]], to: [7, 17] }, meta(ops, "try to pull a copy")), "BadParams").what).toContain("cannot move");
    expectClose(pos(ops, "l2.start"), before);
    checkRelations(ops);
  });

  // Upstream centered_two_direction_grid_keeps_original_fixed_and_follows_live_guides_after_reopen.
  it("centres a grid on the original along two live guide lines, which the copies follow", () => {
    const ops = open();
    must(ops.sketch.circleCenter({ center: [5, 5], radius: 2 }, meta(ops, "a hole")));
    must(ops.sketch.line({ points: [[0, -10], [10, -10]] }, meta(ops, "guide 1")));
    must(ops.sketch.line({ points: [[0, -30], [6, -22]] }, meta(ops, "guide 2")));
    must(ops.sketch.constraintFix({ entities: ["l1", "l2"] }, meta(ops, "hold the guides")));
    const out = must(ops.sketch.patternRectangular({ entities: ["c1"], direction: "l1", direction2: "l2", count: 3, spacing: 20, count2: 3, spacing2: 10, alignment: "center", alignment2: "center" }, meta(ops, "a centred grid")));
    const expected: Vec2[] = [[11, 13], [-1, -3], [25, 5], [31, 13], [19, -3], [-15, 5], [-9, 13], [-21, -3]];
    out.created!.curves.forEach((id, i) => expectClose(pos(ops, `${id}.center`), expected[i]!));
    expectClose(pos(ops, "c1.center"), [5, 5]);
    must(ops.sketch.drag({ entity: "c1.center", from: [5, 5], to: [7, 8] }, meta(ops, "move the seed")));
    must(ops.sketch.constraintFix({ entities: ["c1"] }, meta(ops, "hold the seed")));
    must(ops.sketch.constraintFix({ entities: ["l2"], fixed: false }, meta(ops, "let guide 2 go")));
    must(ops.sketch.constraintFix({ entities: ["l2.start"] }, meta(ops, "hold its start")));
    must(ops.sketch.drag({ entity: "l2.end", from: [6, -22], to: [8, -24] }, meta(ops, "turn guide 2")));
    checkRelations(ops);
    const far = out.created!.curves[7]!;
    expectClose(pos(ops, `${far}.center`), [-21, 2]);
    const edited = must(ops.sketch.patternRectangular({ pattern: out.pattern!, alignment: "left", alignment2: "right", count: 4 }, meta(ops, "realign it")));
    expect(edited.pattern).toBe(out.pattern);
    expectClose(pos(ops, `${far}.center`), [-17, 20]);
    checkRelations(ops);
  });

  // Upstream two_picked_pattern_lines_remain_live_through_drag_reopen_and_edit.
  it("keeps two picked direction lines live through a drag and an edit; deleting one ends the pattern", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[10, 5], [15, 5]] }, meta(ops, "the seed")));
    must(ops.sketch.line({ points: [[0, -20], [10, -20]] }, meta(ops, "direction 1")));
    must(ops.sketch.line({ points: [[0, -40], [6, -32]] }, meta(ops, "direction 2")));
    must(ops.sketch.constraintFix({ entities: ["l1", "l2.start", "l3.start"] }, meta(ops, "hold them")));
    const out = must(ops.sketch.patternRectangular({ entities: ["l1"], direction: "l2", direction2: "l3", count: 3, spacing: 20, count2: 2, spacing2: 10 }, meta(ops, "a 3 by 2 grid")));
    const [copy, , , , far] = out.created!.curves as [string, string, string, string, string];
    expectClose(pos(ops, `${copy}.start`), [16, 13]);
    expectClose(pos(ops, `${far}.start`), [56, 13]);
    must(ops.sketch.drag({ entity: "l3.end", from: [6, -32], to: [8, -34] }, meta(ops, "turn direction 2")));
    checkRelations(ops);
    expectClose(pos(ops, `${copy}.start`), [18, 11]);
    const edited = must(ops.sketch.patternRectangular({ pattern: out.pattern!, count: 4, spacing2: -10 }, meta(ops, "one more, the other side")));
    expect(edited.created!.curves).toEqual(view(ops).patterns![0]!.instances.slice(-2).flatMap((i) => i.curves)); // only the new column is new
    expect(view(ops).patterns![0]!.instances[0]!.curves[0]).toBe(copy);
    expectClose(pos(ops, `${copy}.start`), [2, -1]);
    must(ops.sketch.constraintFix({ entities: ["l3"] }, meta(ops, "hold direction 2")));
    must(ops.sketch.drag({ entity: "l2.end", from: [10, -20], to: [0, -10] }, meta(ops, "turn direction 1")));
    checkRelations(ops);
    expectClose(pos(ops, `${far}.start`), [2, 39]);
    must(ops.sketch.delete({ entities: ["l3"] }, meta(ops, "delete direction 2")));
    expect(view(ops).patterns).toBeUndefined();
    expect(view(ops).constraints.some((c) => c.kind.kind === "pattern_point")).toBe(false);
  });

  // Upstream default_second_direction_follows_the_first_line_and_legacy_vectors_keep_their_grid (first half).
  it("turns the default second direction with the first line", () => {
    const ops = open();
    must(ops.sketch.circleCenter({ center: [5, 5], radius: 2 }, meta(ops, "a hole")));
    must(ops.sketch.line({ points: [[0, -10], [10, -10]] }, meta(ops, "a guide")));
    must(ops.sketch.constraintFix({ entities: ["c1", "l1.start"] }, meta(ops, "hold them")));
    const out = must(ops.sketch.patternRectangular({ entities: ["c1"], direction: "l1", count: 2, spacing: 10, count2: 2, spacing2: 20 }, meta(ops, "a 2 by 2 grid")));
    must(ops.sketch.drag({ entity: "l1.end", from: [10, -10], to: [0, 0] }, meta(ops, "turn the guide upright")));
    expectClose(pos(ops, `${out.created!.curves[2]}.center`), [-15, 15]);
    checkRelations(ops);
  });
});

describe("sketch.pattern.circular", () => {
  // Upstream circular_alignment_handles_odd_arcs_one_sided_rotation_and_full_turns.
  it("places copies by alignment over partial arcs and full turns", () => {
    const cases: [number, number, "left" | "center" | "right", boolean, number[]][] = [
      [5, 90, "center", false, [22.5, -22.5, 45, -45]],
      [3, 90, "right", false, [45, 90]],
      [3, 90, "right", true, [-45, -90]],
      [3, 90, "left", false, [-45, -90]],
      [3, -90, "center", true, [45, -45]],
      [6, 360, "center", false, [60, -60, 120, -120, 180]],
      [6, 360, "center", true, [-60, 60, -120, 120, -180]],
    ];
    for (const [count, angle, alignment, reversed, expected] of cases) {
      const ops = open();
      must(ops.sketch.circleCenter({ center: [20, 0], radius: 1 }, meta(ops, "a hole")));
      const out = must(ops.sketch.patternCircular({ entities: ["c1"], center: [0, 0], count, angle, alignment, reversed }, meta(ops, "holes around")));
      expect(out.created!.curves).toHaveLength(count - 1);
      out.created!.curves.forEach((id, i) => expectClose(pos(ops, `${id}.center`), turned([20, 0], expected[i]!)));
      checkRelations(ops);
    }
  });

  // Upstream circular_pattern_keeps_seed_copy_and_center_related_during_drags.
  it("keeps seed, copies and centre related while a copy or the seed is dragged", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[10, 0], [20, 0]] }, meta(ops, "a spoke")));
    const out = must(ops.sketch.patternCircular({ entities: ["l1"], center: "origin", count: 4 }, meta(ops, "four spokes")));
    expect(out.evaluation.sketch?.dof).toBe(4);
    expect(out.created!.constraints).toHaveLength(6);
    must(ops.sketch.drag({ entity: "l2.start", from: [0, 10], to: [5, 13] }, meta(ops, "pull a copy")));
    checkRelations(ops);
    expectClose(pos(ops, "l1.start"), [13, -5]);
    expectClose(pos(ops, "l3.start"), [-13, 5]);
    must(ops.sketch.drag({ entity: "l1.end", from: [20, 0], to: [24, 3] }, meta(ops, "pull the seed")));
    checkRelations(ops);
    expectClose(pos(ops, "l2.end"), [-3, 24]);
  });

  // Value: protects=spokes drawn from the pattern's centre turn with the seed and drive it from a dragged copy;
  // fails_when=the turn relation is spelled as an angle about the centre, singular where seed, copy and centre meet;
  // why_new=the drag test above starts its spoke 10 mm out, never on the centre; seam=none; no_claim=other solvers.
  it("turns spokes that start on the centre, from the seed and from a dragged copy", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [10, 0]] }, meta(ops, "a spoke from the origin")));
    expect(view(ops).constraints.some((c) => c.kind.kind === "coincident")).toBe(true); // its start is on the origin
    const out = must(ops.sketch.patternCircular({ entities: ["l1"], center: "origin", count: 4 }, meta(ops, "four spokes")));
    expect(out.evaluation.sketch?.dof).toBe(2);
    const [up, left, down] = out.created!.curves as [string, string, string];
    must(ops.sketch.drag({ entity: "l1.end", from: [10, 0], to: [12, 5] }, meta(ops, "turn the seed")));
    checkRelations(ops);
    expectClose(pos(ops, `${up}.end`), [-5, 12]);
    expectClose(pos(ops, `${left}.start`), [0, 0]);
    must(ops.sketch.drag({ entity: `${up}.end`, from: [-5, 12], to: [0, 10] }, meta(ops, "pull a copy upright")));
    checkRelations(ops);
    expectClose(pos(ops, "l1.end"), [10, 0]);
    expectClose(pos(ops, `${down}.end`), [0, -10]);
    for (const id of ["l1", up, left, down]) expectClose(pos(ops, `${id}.start`), [0, 0]);
  });
});

describe("sketch.pattern.circular, centre and edits", () => {
  // Upstream circular_centered_six_holes_span_ninety_degrees_and_flip_about_the_original.
  it("balances six holes over 90 degrees, flips them keeping their ids, and follows the seed and the centre", () => {
    const ops = open();
    must(ops.sketch.circleCenter({ center: [20, 0], radius: 1 }, meta(ops, "a hole")));
    const out = must(ops.sketch.patternCircular({ entities: ["c1"], center: [0, 0], count: 6, angle: 90, alignment: "center" }, meta(ops, "six holes")));
    const copies = out.created!.curves;
    const check = (angles: number[], seed: Vec2, center: Vec2) => {
      expectClose(pos(ops, "c1.center"), seed);
      copies.forEach((id, i) => expectClose(pos(ops, `${id}.center`), turned(seed, angles[i]!, center)));
      checkRelations(ops);
    };
    check([18, -18, 36, -36, 54], [20, 0], [0, 0]);
    const flipped = must(ops.sketch.patternCircular({ pattern: out.pattern!, reversed: true }, meta(ops, "flip them")));
    expect(view(ops).patterns![0]!.instances.flatMap((i) => i.curves)).toEqual(copies);
    expect(flipped.created!.curves).toEqual([]);
    check([-18, 18, -36, 36, -54], [20, 0], [0, 0]);
    // Omitted settings keep the pattern's.
    must(ops.sketch.patternCircular({ pattern: out.pattern!, angle: 90 }, meta(ops, "the same angle")));
    must(ops.sketch.constraintFix({ entities: [out.center!] }, meta(ops, "hold the centre")));
    must(ops.sketch.drag({ entity: "c1.center", from: [20, 0], to: [25, 2] }, meta(ops, "move the seed")));
    check([-18, 18, -36, 36, -54], [25, 2], [0, 0]);
    must(ops.sketch.constraintFix({ entities: ["c1"] }, meta(ops, "hold the seed")));
    must(ops.sketch.constraintFix({ entities: [out.center!], fixed: false }, meta(ops, "let the centre go")));
    must(ops.sketch.drag({ entity: out.center!, from: [0, 0], to: [2, 3] }, meta(ops, "move the centre")));
    check([-18, 18, -36, 36, -54], [25, 2], [2, 3]);
  });

  // Upstream circular_center_reference_follows_a_moved_circle_and_empty_space_center_is_constrainable.
  it("turns about another circle's centre as it moves; a centre in empty space is a point to constrain", () => {
    const ops = open();
    must(ops.sketch.circleCenter({ center: [3, 4], radius: 2 }, meta(ops, "a boss")));
    must(ops.sketch.line({ points: [[13, 4], [23, 4]] }, meta(ops, "a spoke")));
    must(ops.sketch.patternCircular({ entities: ["l1"], center: "c1.center", count: 3, angle: -180 }, meta(ops, "spokes about the boss")));
    must(ops.sketch.drag({ entity: "c1.center", from: [3, 4], to: [8, 9] }, meta(ops, "move the boss")));
    checkRelations(ops);
    expectClose(pos(ops, "c1.center"), [8, 9]);
    const out = must(ops.sketch.patternCircular({ entities: ["l1"], center: [8, 9], count: 2 }, meta(ops, "a second pattern about a new point")));
    expect(out.center).toMatch(/^p\d+$/);
    must(ops.sketch.constraintCoincident({ a: out.center!, b: "c1.center" }, meta(ops, "on the boss")));
    checkRelations(ops);
  });

  // Upstream pattern_edits_retain_surviving_ids_and_work_after_undo_and_reopen.
  it("keeps the surviving copies' ids when the count shrinks and grows, after undo and redo", () => {
    for (const circular of [false, true]) {
      const ops = open();
      must(ops.sketch.line({ points: [[10, 0], [20, 0]] }, meta(ops, "a seed")));
      const call = (p: Record<string, unknown>, intent: string) =>
        must(circular ? ops.sketch.patternCircular(p as never, meta(ops, intent)) : ops.sketch.patternRectangular(p as never, meta(ops, intent)));
      const original = call(circular ? { entities: ["l1"], center: "origin", count: 4 } : { entities: ["l1"], count: 4, spacing: 10 }, "four");
      const pattern = original.pattern!;
      call({ pattern, count: 2 }, "two");
      expect(view(ops).patterns![0]!.instances.flatMap((i) => i.curves)).toEqual(["l2"]);
      must(ops.undo(meta(ops, "back")));
      expect(view(ops).patterns![0]!.instances).toHaveLength(3);
      must(ops.redo(meta(ops, "again")));
      const grown = call({ pattern, count: 5, ...(circular ? { angle: -180 } : { spacing: 12 }) }, "five");
      const ids = view(ops).patterns![0]!.instances.flatMap((i) => i.curves);
      expect(ids[0]).toBe("l2");
      expect(ids).toHaveLength(4);
      expect(ids).not.toContain("l3"); // a removed copy's id is never given again
      expect(grown.created!.curves).toEqual(ids.slice(1));
      checkRelations(ops);
      expectClose(pos(ops, "l2.start"), circular ? [10 / Math.SQRT2, -10 / Math.SQRT2] : [22, 0]);
    }
  });

  // Upstream pattern_edits_can_add_and_remove_seed_entities_but_not_copy_their_own_copies.
  it("rebuilds every copy when the seeds change, and refuses a copy as a seed of its own pattern", () => {
    for (const circular of [false, true]) {
      const ops = open();
      must(ops.sketch.line({ points: [[10, 0], [20, 0]] }, meta(ops, "a")));
      must(ops.sketch.line({ points: [[10, 5], [20, 5]] }, meta(ops, "b")));
      const call = (p: Record<string, unknown>) => (circular ? ops.sketch.patternCircular(p as never, meta(ops, "pattern")) : ops.sketch.patternRectangular(p as never, meta(ops, "pattern")));
      const original = must(call(circular ? { entities: ["l1"], center: "origin", count: 4 } : { entities: ["l1"], count: 4, spacing: 10 }));
      const pattern = original.pattern!;
      const moved = (q: Vec2): Vec2 => (circular ? [-q[1], q[0]] : [q[0] + 10, q[1]]);
      const starts = (ids: readonly string[]) => ids.map((id) => pos(ops, `${id}.start`));
      must(call({ pattern, entities: ["l1", "l2"] }));
      let copies = view(ops).patterns![0]!.instances.flatMap((i) => i.curves);
      expect(copies).toHaveLength(6);
      expect(view(ops).curves).toHaveLength(8); // the old copies are gone, not kept beside the new ones
      for (const seed of [[10, 0], [10, 5]] as Vec2[]) expect(starts(copies).some((q) => Math.hypot(q[0] - moved(seed)[0], q[1] - moved(seed)[1]) < 1e-6)).toBe(true);
      checkRelations(ops);
      must(call({ pattern, entities: ["l2"] }));
      copies = view(ops).patterns![0]!.instances.flatMap((i) => i.curves);
      expect(copies).toHaveLength(3);
      expect(view(ops).curves).toHaveLength(5);
      expectClose(pos(ops, "l1.start"), [10, 0]);
      checkRelations(ops);
      expect(refused(call({ pattern, entities: ["l2", copies[0]!] }), "BadParams").what).toContain("its own copies");
    }
  });

  // Upstream a_changed_seed_list_keeps_a_line_drawn_from_a_copys_end_point.
  it("keeps a line drawn from a copy's end where it is when the seeds change", () => {
    for (const circular of [false, true]) {
      const ops = open();
      must(ops.sketch.line({ points: [[10, 0], [20, 0]] }, meta(ops, "a")));
      must(ops.sketch.line({ points: [[10, 5], [20, 5]] }, meta(ops, "b")));
      const call = (p: Record<string, unknown>) => must(circular ? ops.sketch.patternCircular(p as never, meta(ops, "pattern")) : ops.sketch.patternRectangular(p as never, meta(ops, "pattern")));
      const original = call(circular ? { entities: ["l1"], center: "origin", count: 4 } : { entities: ["l1"], count: 4, spacing: 10 });
      const copyEnd = `${original.created!.curves[0]}.end`;
      const tail = must(ops.sketch.line({ points: [copyEnd, [50, 50]] }, meta(ops, "a tail"))).created!.curves[0]!;
      const start = pos(ops, `${tail}.start`);
      call({ pattern: original.pattern!, entities: ["l1", "l2"] });
      expect(view(ops).curves.some((c) => c.id === tail)).toBe(true);
      expectClose(pos(ops, `${tail}.start`), start);
      expectClose(pos(ops, `${tail}.end`), [50, 50]);
      expect(view(ops).curves).toHaveLength(9); // two seeds, the tail and six new copies
      checkRelations(ops);
    }
  });

  // Upstream a_changed_seed_list_survives_retiring_an_earlier_pattern_seeded_by_a_copy.
  it("retires an earlier pattern whose seed was a copy the edit removed", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[10, 0], [20, 0]] }, meta(ops, "a")));
    must(ops.sketch.line({ points: [[10, 5], [20, 5]] }, meta(ops, "b")));
    must(ops.sketch.line({ points: [[10, -50], [20, -50]] }, meta(ops, "x")));
    const earlier = must(ops.sketch.patternRectangular({ entities: ["l3"], count: 2, spacing: 10, dir: [0, -1] }, meta(ops, "earlier")));
    const later = must(ops.sketch.patternRectangular({ entities: ["l1"], count: 3, spacing: 10 }, meta(ops, "later")));
    must(ops.sketch.patternRectangular({ pattern: earlier.pattern!, entities: [later.created!.curves[0]!] }, meta(ops, "seed the earlier with a copy")));
    const out = must(ops.sketch.patternRectangular({ pattern: later.pattern!, entities: ["l1", "l2"] }, meta(ops, "two seeds")));
    expect(out.created!.curves).toHaveLength(4);
    expect(view(ops).patterns!.map((p) => p.id)).toEqual([later.pattern]);
    checkRelations(ops);
  });

  // Upstream malformed_pattern_edits_roll_back_and_deleted_seed_does_not_panic.
  it("refuses malformed edits, changing nothing, and an edit of a pattern whose seed was deleted", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[10, 0], [20, 0]] }, meta(ops, "a seed")));
    const out = must(ops.sketch.patternRectangular({ entities: ["l1", "l1"], count: 3, spacing: 10 }, meta(ops, "three")));
    expect(out.created!.curves).toHaveLength(2);
    const revision = ops.getState().revision;
    for (const bad of [{ count: 2.5 }, { count: 501 }, { count2: 500 }, { dir: [0, 0] }, { spacing: 1e308 }, { count: "n" }, { spacing: "2 * w" }]) {
      refused(ops.sketch.patternRectangular({ pattern: out.pattern!, ...(bad as object) }, meta(ops, "a bad edit")), "BadParams");
    }
    // Extended. Value: protects=an edit through the other pattern command is refused, not rebuilt as the other type;
    // fails_when=applyPattern drops its type check and a rectangular pattern becomes circular under its id;
    // why_new=no test edited a pattern with the other command; seam=none; no_claim=a type change by deleting and redrawing.
    expect(refused(ops.sketch.patternCircular({ pattern: out.pattern!, center: "origin" }, meta(ops, "turn the row")), "BadParams").what).toContain("existing pattern's type");
    expect(ops.getState().revision).toBe(revision);
    must(ops.sketch.delete({ entities: ["l1"] }, meta(ops, "delete the seed")));
    expect(view(ops).patterns).toBeUndefined();
    refused(ops.sketch.patternRectangular({ pattern: out.pattern!, count: 4 }, meta(ops, "edit what is gone")), "BadParams");
  });

  // Value: protects=an agent's mistaken pattern call gets the refusal that names its mistake (an unknown pattern id, an
  // unknown centre point, entities that are not a list (the schema answers), too many copies (the schema names count2)) and the sketch is left as it was;
  // fails_when=applyPattern's checks are reordered or dropped so a later one (or a throw) answers instead;
  // why_new=the hostile-params sweep checks only the error code, not which check refused; seam=none; no_claim=the
  // wording of the other BadParams refusals.
  it("names the mistake in a refused pattern call, changing nothing", () => {
    const ops = open();
    must(ops.sketch.circleCenter({ center: [20, 0], radius: 1 }, meta(ops, "a hole")));
    const revision = ops.getState().revision;
    expect(refused(ops.sketch.patternCircular({ pattern: "pat99", count: 3 }, meta(ops, "edit a ghost")), "BadParams").what).toContain("unknown sketch pattern");
    expect(refused(ops.sketch.patternCircular({ entities: ["c1"], center: "p99", count: 3 }, meta(ops, "turn about a ghost")), "BadParams").what).toContain("unknown pattern center point");
    expect(refused(ops.sketch.patternCircular({ entities: "c1" as never, center: [0, 0], count: 3 }, meta(ops, "one seed, not a list")), "BadParams").what).toContain("/entities must be a non-empty list");
    expect(refused(ops.sketch.patternRectangular({ entities: ["c1"], count: 25, spacing: 5, count2: 25 }, meta(ops, "625 holes")), "BadParams").what).toContain("/count2 must be count × count2 at most 500");
    expect(ops.getState().revision).toBe(revision);
    expect(view(ops).patterns).toBeUndefined();
  });

  it("refuses an expression where a number is wanted, naming the key", () => {
    const ops = open();
    must(ops.sketch.circleCenter({ center: [20, 0], radius: 1 }, meta(ops, "a hole")));
    const e = refused(ops.sketch.patternCircular({ entities: ["c1"], center: [0, 0], count: "holes" as never }, meta(ops, "holes from a parameter")), "BadParams");
    expect(e.what).toContain("/count");
    expect(e.what).toContain("expressions are not ported");
    refused(ops.sketch.patternCircular({ entities: ["c1"], count: 4 }, meta(ops, "no centre")), "BadParams");
    refused(ops.sketch.patternCircular({ entities: ["c1"], center: [0, 0], count: 4, angle: 0 }, meta(ops, "no angle")), "BadParams");
    refused(ops.sketch.patternCircular({ entities: ["c1"], center: [0, 0], count: 4, angle: 400 }, meta(ops, "too far")), "BadParams");
    refused(ops.sketch.patternRectangular({ entities: ["c1"], count: 20, spacing: 5, count2: 26 }, meta(ops, "too many")), "BadParams");
    refused(ops.sketch.patternRectangular({ entities: ["c1"], count: 2, spacing: 5, direction: "c1" }, meta(ops, "a circle as a direction")), "BadParams");
  });
});

describe("sketch patterns and the other sketch commands", () => {
  // Upstream pattern_seed_move_and_scale_preserve_shape_and_shared_points (Move; Scale is not ported).
  it("shares a copied chain's corner and takes the copies along when the seeds move", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[10, 0], [20, 0], [20, 10]] }, meta(ops, "a corner")));
    const out = must(ops.sketch.patternCircular({ entities: ["l1", "l2"], center: "origin", count: 3 }, meta(ops, "three corners")));
    const v = view(ops);
    const [a, b] = out.created!.curves as [string, string];
    expect((v.curves.find((c) => c.id === a) as { end: string }).end).toBe((v.curves.find((c) => c.id === b) as { start: string }).start);
    expect(out.created!.constraints).toHaveLength(6);
    must(ops.sketch.move({ entities: ["l1", "l2"], translate: [5, 3] }, meta(ops, "move the seeds")));
    expectClose(pos(ops, "l1.start"), [15, 3]);
    expectClose(pos(ops, `${a}.start`), turned([15, 3], 120));
    checkRelations(ops);
  });

  // Upstream mirror_and_both_patterns_keep_selected_line_chains_driven_by_the_source.
  it("keeps mirrored and patterned chains driven by the source chain", () => {
    for (const mode of [0, 1, 2]) {
      const ops = open();
      must(ops.sketch.line({ points: [[10, 0], [15, 0], [15, 5]] }, meta(ops, "a chain")));
      must(ops.sketch.line({ points: [[0, -20], [0, 20]] }, meta(ops, "an axis")));
      must(ops.sketch.constraintFix({ entities: ["l3"] }, meta(ops, "hold the axis")));
      const out = must(
        mode === 0 ? ops.sketch.mirror({ entities: ["l1", "l2"], line: "l3" }, meta(ops, "mirror"))
        : mode === 1 ? ops.sketch.patternRectangular({ entities: ["l1", "l2"], dir: [1, 0], dir2: [0.6, 0.8], count: 2, spacing: 30, count2: 2, spacing2: 10 }, meta(ops, "a grid"))
        : ops.sketch.patternCircular({ entities: ["l1", "l2"], center: "origin", count: 4 }, meta(ops, "around")),
      );
      must(ops.sketch.drag({ entity: "l1.end", from: [15, 0], to: [18, 2] }, meta(ops, "move the corner")));
      const original = pos(ops, "l1.end");
      expectClose(original, [18, 2]);
      const expected: Vec2 = mode === 0 ? [-original[0], original[1]] : mode === 1 ? [original[0] + 6, original[1] + 8] : [-original[1], original[0]];
      const [a, b] = out.created!.curves as [string, string];
      // Upstream's mirror reverses each copied line (its end is the reflected start); NuoCAD's mirror keeps the order.
      const [end, start] = ["end", "start"];
      expectClose(pos(ops, `${a}.${end}`), expected);
      const v = view(ops);
      const role = (id: string, r: string) => (v.curves.find((c) => c.id === id) as unknown as Record<string, string>)[r];
      expect(role(a, end)).toBe(role(b, start));
      if (mode > 0) checkRelations(ops);
    }
  });

  it("lets a dimension on a copy drive the seed, and refuses an edit the sketch then cannot hold", () => {
    const ops = open();
    must(ops.sketch.circleCenter({ center: [10, 0], radius: 2 }, meta(ops, "a hole")));
    const out = must(ops.sketch.patternRectangular({ entities: ["c1"], count: 3, spacing: 10 }, meta(ops, "three holes")));
    const last = out.created!.curves[1]!;
    must(ops.sketch.dimension({ entities: [last], type: "diameter", value: 6 }, meta(ops, "size the last copy")));
    expect((view(ops).curves.find((c) => c.id === "c1") as { r: number }).r).toBeCloseTo(3, 9);
    must(ops.sketch.dimension({ entities: ["origin", `${last}.center`], type: "horizontal", value: 40 }, meta(ops, "place the last copy")));
    expectClose(pos(ops, "c1.center"), [20, 0]);
    checkRelations(ops);
    // Upstream edit(strict): with the seed held as well, a spacing the copy's dimension contradicts is refused.
    must(ops.sketch.constraintFix({ entity: "c1.center" }, meta(ops, "hold the seed")));
    const revision = ops.getState().revision;
    expect(refused(ops.sketch.patternRectangular({ pattern: out.pattern!, spacing: 15 }, meta(ops, "wider")), "BadParams").what).toContain("conflict");
    expect(ops.getState().revision).toBe(revision);
  });

  it("solves a pattern of 500 instances, the copies nothing else refers to placed from their seeds", () => {
    const ops = open();
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [2, 1] }, meta(ops, "a vent")));
    // Every copy in the solve would exhaust planegcs's fixed heap (planegcs-pattern.ts); this grid solves at all only
    // because the copies nothing else refers to are placed after it.
    const out = must(ops.sketch.patternRectangular({ entities: ["l1", "l2", "l3", "l4"], count: 25, spacing: 3, count2: 20, spacing2: 2 }, meta(ops, "a vent grid")));
    expect(out.created!.curves).toHaveLength(499 * 4);
    expect(view(ops).report.status).toBe("ok");
    must(ops.sketch.dimension({ entities: ["l1"], type: "length", value: 2.5 }, meta(ops, "a wider vent")));
    const far = view(ops).patterns![0]!.instances.at(-1)!.curves[0]!;
    expectClose(pos(ops, `${far}.end`), [24 * 3 + 2.5, 19 * 2]);
  });
});

describe("sketch patterns in the log", () => {
  // Porting guide §10: a pattern step records the pattern with its decision, so it is tested amended and replayed fresh.
  it("keeps the copies' ids when an earlier step is amended, and replays fresh to the same sketch", () => {
    const ops = open();
    const seed = must(ops.sketch.line({ points: [[10, 0], [20, 0]] }, meta(ops, "a spoke")));
    const made = must(ops.sketch.patternCircular({ entities: ["l1"], center: "origin", count: 4 }, meta(ops, "four spokes")));
    const copy = made.created!.curves[0]!;
    const tail = must(ops.sketch.line({ points: [`${copy}.end`, [5, 30]] }, meta(ops, "a line from a copy's end"))).created!.curves[0]!;
    must(ops.sketch.patternCircular({ pattern: made.pattern!, count: 6 }, meta(ops, "six spokes")));
    const ids = () => view(ops).patterns![0]!.instances.flatMap((i) => i.curves);
    const before = ids();
    expect(before.slice(0, 3)).toEqual(made.created!.curves);
    must(ops.amend(seed.feature, { points: [[12, 0], [24, 0]] }, meta(ops, "a longer spoke")));
    expect(ids()).toEqual(before);
    expectClose(pos(ops, `${copy}.end`), turned([24, 0], 60));
    const tailLine = view(ops).curves.find((c) => c.id === tail) as { start: string };
    expect(tailLine.start).toBe((view(ops).curves.find((c) => c.id === copy) as { end: string }).end);
    checkRelations(ops);
    const fresh = PilotCadOps.fromEntries(kernel, solver, ops.entries().map((r) => r.entry));
    const same = (o: PilotCadOps) => {
      const v = o.sketches().at(-1)!;
      return { points: v.points.map((p) => [p.id, p.pos.map((x) => Number(x.toFixed(6)))]), curves: v.curves, constraints: v.constraints.map((c) => [c.id, c.kind.kind]), patterns: v.patterns, dof: v.report.dof };
    };
    expect(same(fresh)).toEqual(same(ops));
  });

  it("undoes a pattern and its edit, and ends the association when a copy is trimmed away", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [10, 0]] }, meta(ops, "a seed")));
    const made = must(ops.sketch.patternRectangular({ entities: ["l1"], count: 3, spacing: 20 }, meta(ops, "three")));
    must(ops.undo(meta(ops, "no pattern")));
    expect(view(ops).patterns).toBeUndefined();
    expect(view(ops).curves).toHaveLength(1);
    must(ops.redo(meta(ops, "the pattern again")));
    expect(view(ops).patterns![0]!.id).toBe(made.pattern);
    // A line across the last copy, then Trim the copy's right end away: a copy point goes, so the pattern ends.
    must(ops.sketch.line({ points: [[45, -5], [45, 5]] }, meta(ops, "a cutter")));
    const last = made.created!.curves[1]!;
    must(ops.sketch.trim({ curve: last, at: [48, 0] }, meta(ops, "trim the copy")));
    expect(view(ops).patterns).toBeUndefined();
    expect(view(ops).constraints.some((c) => c.kind.kind === "pattern_point")).toBe(false);
    expect(view(ops).curves.some((c) => c.id === made.created!.curves[0])).toBe(true); // the geometry stays
  });

  // Value: protects=deleting a pattern's glyph (its first relation alone) ends the pattern: its other relations go, the
  // copies stay put and stop following the seed; fails_when=prunePatterns stops checking an
  // instance's relations, leaving a pattern with a missing relation; why_new=only a deleted seed, line or trimmed copy
  // is tested; seam=none; no_claim=the glyph's hit-testing (ui.test.ts).
  it("ends the pattern when its glyph's relation alone is deleted, leaving the copies where they are", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[10, 0], [20, 0]] }, meta(ops, "a spoke")));
    const made = must(ops.sketch.patternCircular({ entities: ["l1"], center: "origin", count: 3 }, meta(ops, "three")));
    const glyph = view(ops).patterns![0]!.instances[0]!.constraints[0]!;
    must(ops.sketch.delete({ entities: [glyph] }, meta(ops, "delete the pattern glyph")));
    expect(view(ops).patterns).toBeUndefined();
    expect(view(ops).constraints.some((c) => c.kind.kind === "pattern_point" || c.kind.kind === "pattern_radius")).toBe(false);
    const copy = made.created!.curves[0]!;
    const at = pos(ops, `${copy}.end`);
    expectClose(at, turned([20, 0], 120));
    must(ops.sketch.drag({ entity: "l1.end", from: [20, 0], to: [25, 4] }, meta(ops, "move the old seed")));
    expectClose(pos(ops, `${copy}.end`), at);
  });

  // Value: protects=a hand-written pattern record or pattern relation fails its own step with a named reason, later steps
  // still replay, and nothing half-placed is left; fails_when=placePattern or validatePatternConstraint stop checking and
  // a dangling record lands or replay throws; why_new=no test replays a tampered pattern decision; seam=none;
  // no_claim=a log loader's own checks (project.test.ts).
  it("fails a pattern step whose recorded pattern or relation was written wrong, and replays the steps after it", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[10, 0], [20, 0]] }, meta(ops, "a spoke")));
    must(ops.sketch.patternCircular({ entities: ["l1"], center: "origin", count: 3 }, meta(ops, "three")));
    must(ops.sketch.line({ points: [[0, 30], [10, 30]] }, meta(ops, "a line after it")));
    const entries = ops.entries().map((r) => r.entry);
    const at = entries.findIndex((e) => "command" in e && e.command === "sketch.pattern.circular");
    type Recorded = { patterns: unknown; constraints: { kind: Record<string, unknown> }[] } & Record<string, unknown>;
    type Pattern = { id: string; entities: string[]; kind: { count: number }; instances: { curves: string[]; constraints: string[] }[] };
    const replayed = (tamper: (d: Recorded, p: Pattern) => void) => {
      const es = structuredClone(entries) as unknown as { decided: { sketch: Recorded } }[];
      const d = es[at]!.decided.sketch;
      tamper(d, (d.patterns as Pattern[])[0]!);
      const fresh = PilotCadOps.fromEntries(kernel, solver, es as never);
      const steps = fresh.getState().steps;
      expect(steps.map((s) => s.status)).toEqual(["ok", "ok", "failed", "ok"]);
      expect(fresh.sketches().at(-1)!.patterns).toBeUndefined();
      return String((steps[at] as { error?: unknown }).error);
    };
    expect(replayed((d) => (d.patterns = "pat1"))).toContain("must be a list");
    expect(replayed((_, p) => (p.id = "x1"))).toContain("malformed");
    expect(replayed((d, p) => (d.patterns = [p, structuredClone(p)]))).toContain("pat1 exists");
    expect(replayed((_, p) => p.instances.pop())).toContain("incomplete");
    expect(replayed((_, p) => (p.entities = ["l42"]))).toContain("names a seed that is not there");
    expect(replayed((_, p) => (p.instances[0]!.curves = ["l99"]))).toContain("an instance that is not there");
    expect(replayed((_, p) => (p.instances[0]!.constraints = ["k99"]))).toContain("an instance that is not there");
    expect(replayed((_, p) => (p.kind.count = 0))).toContain("pattern count");
    expect(replayed((d) => (d.constraints[0]!.kind["q"] = d.constraints[0]!.kind["p"]))).toContain("another point than its seed");
    expect(replayed((d) => (d.constraints[0]!.kind["angle"] = null))).toContain("angle must be finite");
    expect(replayed((d) => (d.constraints[0]!.kind["offset"] = [1]))).toContain("offset must be [x, y]");
    expect(replayed((d) => (d.constraints[0]!.kind["directions"] = [null, null, null]))).toContain("at most two directions");
    expect(replayed((d) => (d.constraints[0]!.kind = { kind: "pattern_radius", a: "l1", b: "l2" }))).toContain("needs two circles");
    // A hand-written record's shape is refused as such, never a TypeError's engine-dependent text (/ship run 3).
    expect(replayed((_, p) => (p.kind = { type: "rectangular", count: 3, count2: 1, spacing: 1, spacing2: 1 } as never))).toContain("settings are malformed");
    expect(replayed((_, p) => Object.assign(p.kind, { alignment: "sideways" }))).toContain("settings are malformed");
    expect(replayed((d) => (d.constraints[0]!.kind["directions"] = null))).toContain("must be [line, [along, across]]");
  });

  // Value: protects=amending the pattern step itself keeps the pattern's id and its copies' ids, so a later edit naming the
  // pattern still runs; fails_when=the amended step mints a fresh pattern id (adoptIds renames entities, not the
  // pattern); why_new=only an earlier step is amended above; seam=none; no_claim=amending an edit step (it records nothing).
  it("keeps the pattern id and the copies' ids when the pattern step itself is amended", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[10, 0], [20, 0]] }, meta(ops, "a spoke")));
    const made = must(ops.sketch.patternCircular({ entities: ["l1"], center: "origin", count: 4 }, meta(ops, "four spokes")));
    must(ops.sketch.patternCircular({ pattern: made.pattern!, count: 6 }, meta(ops, "six spokes")));
    const amended = must(ops.amend(made.feature, { angle: 180 }, meta(ops, "over half a turn")));
    expect(amended.pattern).toBe(made.pattern);
    expect(view(ops).patterns!.map((p) => p.id)).toEqual([made.pattern]);
    expect(view(ops).patterns![0]!.instances.flatMap((i) => i.curves).slice(0, 3)).toEqual(made.created!.curves);
    expect(ops.getState().steps.map((s) => s.status)).toEqual(["ok", "ok", "ok", "ok"]);
    expect(view(ops).patterns![0]!.kind).toMatchObject({ count: 6, angle: 180 });
  });
});

describe("sketch pattern params", () => {
  // Upstream crates/engine/src/tests.rs hostile params, for these two commands: every key, every hostile value, alone and
  // beside valid params, is a typed refusal on a sketch with a seed, never a throw.
  it("refuses hostile values for every key with a typed error", () => {
    const ops = open();
    must(ops.sketch.circleCenter({ center: [20, 0], radius: 1 }, meta(ops, "a hole")));
    const made = must(ops.sketch.patternCircular({ entities: ["c1"], center: [0, 0], count: 3 }, meta(ops, "three")));
    const hostile: unknown[] = [null, 1e308, -1e308, "1/0", "((((((((((1", [], {}];
    const keys = {
      "sketch.pattern.rectangular": ["entities", "pattern", "count", "spacing", "count2", "spacing2", "dir", "dir2", "direction", "direction2", "alignment", "alignment2", "reversed", "reversed2"],
      "sketch.pattern.circular": ["entities", "pattern", "center", "count", "angle", "alignment", "reversed"],
    } as const;
    const valid = { "sketch.pattern.rectangular": { entities: ["c1"], count: 2, spacing: 5 }, "sketch.pattern.circular": { entities: ["c1"], center: [0, 0], count: 2 } };
    let n = 0;
    for (const [command, ks] of Object.entries(keys) as [keyof typeof keys, readonly string[]][]) {
      for (const k of ks) {
        for (const v of hostile) {
          for (const base of [{}, valid[command]]) {
            const params = { ...base, [k]: v };
            const r = ops.execute(command, params, meta(ops, "a hostile value"));
            // A few hostile values are fine where the key takes them: a null direction is "none".
            if (r.ok) {
              expect(["direction", "direction2", "dir2"]).toContain(k);
              expect(v).toBeNull();
              must(ops.undo(meta(ops, "take it back")));
            } else expect(["BadParams", "UnresolvedReference", "Disabled"]).toContain(r.error.code);
            n++;
          }
        }
      }
    }
    expect(n).toBe(2 * 7 * 21);
    expect(view(ops).patterns!.map((p) => p.id)).toEqual([made.pattern]);
  });
});

describe("sketch patterns, /ship review fixes", () => {
  // Value: protects=a copied arc in the solve is held exactly once (planegcs's own arc rule plus one angle for its end), so
  // ties to the ends of copied arcs in several instances solve; fails_when=a copy arc's end gets a full relation again
  // (false redundancy, then a conflict that refuses an ordinary tie); why_new=only circle and line seeds were tied to;
  // seam=none; no_claim=ellipses and splines (not in the model).
  it("lets constraints tie to the ends of copied arcs in several instances, both pattern types", () => {
    for (const circular of [false, true]) {
      const ops = open();
      must(ops.sketch.arcCenterPoint({ center: [30, 0], start: [35, 0], end: [30, 5] }, meta(ops, "a quarter arc")));
      const out = must(circular
        ? ops.sketch.patternCircular({ entities: ["a1"], center: "origin", count: 5, angle: 70 }, meta(ops, "arcs around"))
        : ops.sketch.patternRectangular({ entities: ["a1"], count: 4, spacing: 17.3 }, meta(ops, "arcs in a row")));
      const copies = out.created!.curves;
      for (const [i, copy] of copies.slice(0, 3).entries()) {
        const end = pos(ops, `${copy}.end`);
        const tail = must(ops.sketch.line({ points: [[end[0] + 3, end[1] + 40 + i], [end[0] + 9, end[1] + 50]] }, meta(ops, `a free line ${i}`))).created!.curves[0]!;
        must(ops.sketch.constraintCoincident({ a: `${tail}.start`, b: `${copy}.end` }, meta(ops, `tie it to copy ${i}`)));
      }
      expect(view(ops).report.redundant).toEqual([]);
      checkRelations(ops);
      must(ops.sketch.drag({ entity: "a1.center", from: [30, 0], to: [32, 3] }, meta(ops, "move the seed")));
      checkRelations(ops);
    }
  });

  // Value: protects=a pattern's direction line or centre cannot be one of its own copies; fails_when=the edit is accepted
  // and the copy is placed from the line it moves (wrong geometry reported ok); why_new=found by the /ship Red Team;
  // seam=none; no_claim=a copy of another pattern as a direction (that one is a seed-like reference and solves).
  it("refuses a pattern's own copy as its direction or centre", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [10, 0]] }, meta(ops, "a seed")));
    const rect = must(ops.sketch.patternRectangular({ entities: ["l1"], count: 2, spacing: 20, dir: [0, 1] }, meta(ops, "two")));
    expect(refused(ops.sketch.patternRectangular({ pattern: rect.pattern!, direction: rect.created!.curves[0]! }, meta(ops, "steer by a copy")), "BadParams").what).toContain("own copies");
    const circ = must(ops.sketch.patternCircular({ entities: ["l1"], center: [30, 30], count: 3 }, meta(ops, "around")));
    const copyPoint = view(ops).patterns!.find((p) => p.id === circ.pattern)!.instances[0]!.points[0]![1];
    expect(refused(ops.sketch.patternCircular({ pattern: circ.pattern!, center: copyPoint }, meta(ops, "turn about a copy")), "BadParams").what).toContain("own copies");
  });

  // Value: protects=Extend in a sketch with a large pattern solves within planegcs's fixed heap (its holds on copies do
  // not pull every instance into the solve); fails_when=holds count as references again (out of memory, Extend refused);
  // why_new=found by the /ship Red Team; seam=none; no_claim=other commands that hold every point (none known).
  it("extends a line in a sketch with a 500-instance pattern", () => {
    const ops = open();
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [2, 1] }, meta(ops, "a vent")));
    must(ops.sketch.patternRectangular({ entities: ["l1", "l2", "l3", "l4"], count: 25, spacing: 3, count2: 20, spacing2: 2 }, meta(ops, "a vent grid")));
    const line = must(ops.sketch.line({ points: [[100, 0], [150, 0]] }, meta(ops, "a line"))).created!.curves[0]!;
    must(ops.sketch.line({ points: [[200, -10], [200, 10]] }, meta(ops, "a cutter")));
    must(ops.sketch.extend({ curve: line, at: [149, 0] }, meta(ops, "extend to the cutter")));
    expect(view(ops).report.status).toBe("ok");
    expectClose(pos(ops, `${line}.end`), [200, 0]);
  });

  // Value: protects=the first dimension of a sketch with a pattern sizes its geometry without scaling the drawing (upstream
  // has_size counts patterns); fails_when=the sketch is scaled and the relations pull the copies back to the old spacing;
  // why_new=found by the /ship core review; seam=none; no_claim=scaling without patterns (sketch.test.ts).
  it("does not scale a sketch with a pattern on its first dimension", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[10, 0], [20, 0]] }, meta(ops, "a seed")));
    must(ops.sketch.patternRectangular({ entities: ["l1"], count: 3, spacing: 20 }, meta(ops, "three")));
    must(ops.sketch.dimension({ entities: ["l1"], value: 15 }, meta(ops, "the first dimension")));
    expect((ops.getState().steps.at(-1) as { sketch?: { scaled?: number } }).sketch?.scaled).toBeUndefined();
    const [a, b] = [pos(ops, "l1.start"), pos(ops, "l1.end")];
    expect(Math.hypot(b[0] - a[0], b[1] - a[1])).toBeCloseTo(15, 6);
    checkRelations(ops);
  });

  // Value: protects=a hand-written pattern record cannot claim a seed or another instance's copy as its own copy (an edit
  // would delete it); fails_when=placePattern stops checking claims; why_new=/ship security specialist; seam=none;
  // no_claim=the size bound (counted toward MAX_ENTITIES, not exercised at that size).
  it("refuses a recorded pattern whose instance claims a seed", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[10, 0], [20, 0]] }, meta(ops, "a spoke")));
    must(ops.sketch.patternCircular({ entities: ["l1"], center: "origin", count: 3 }, meta(ops, "three")));
    const entries = structuredClone(ops.entries().map((r) => r.entry)) as unknown as { command?: string; decided?: { sketch: { patterns: { instances: { curves: string[] }[] }[] } } }[];
    entries.find((e) => e.command === "sketch.pattern.circular")!.decided!.sketch.patterns[0]!.instances[0]!.curves = ["l1"];
    const fresh = PilotCadOps.fromEntries(kernel, solver, entries as never);
    const step = fresh.getState().steps.find((s) => s.command === "sketch.pattern.circular")!;
    expect(step.status).toBe("failed");
    expect(String((step as { error?: unknown }).error)).toContain("claims l1");
  });
});

describe("sketch patterns, /ship review fixes (pass 2)", () => {
  // Value: protects=a pattern step that landed at the entity bound replays (undo/redo, reopen): placing its record counts
  // patterns on their own, as live creation never counted them; fails_when=placePattern adds patterns to the geometry
  // total again (the step fails on replay and the pattern is lost); why_new=/ship pass 2 (native adversarial,
  // specialist); seam=none; no_claim=the replay path itself (placePattern is what it calls).
  it("places a recorded pattern in a sketch at the entity bound", () => {
    const m = emptySketch();
    addPoint(m, [1, 1]);
    applyPattern("sketch.pattern.rectangular", { entities: ["p1"], count: 3, spacing: 5 }, m);
    while (m.points.length + m.curves.length + m.constraints.length < MAX_ENTITIES) addPoint(m, [0, -1 - m.points.length]);
    const record = m.patterns![0]!;
    const replayed = structuredClone(m);
    delete replayed.patterns;
    expect(() => placePattern(replayed, record)).not.toThrow();
    expect(replayed.patterns).toHaveLength(1);
  });

  // Value: protects=a recorded pattern cannot claim another pattern's seed, steering line or relation, nor be steered by
  // its own copy, nor name more than the bound in all; fails_when=placePattern checks only copies and per-instance sizes
  // (a later edit deletes geometry another pattern owns); why_new=/ship pass 2 (outside voice, native adversarial);
  // seam=none; no_claim=a record a live command could make (those pass).
  it("refuses recorded patterns that claim what another pattern owns, or name too much", () => {
    const m = emptySketch();
    addLineAt(m, { pos: [0, 0] }, { pos: [10, 0] });
    addLineAt(m, { pos: [0, 5] }, { pos: [10, 5] });
    addLineAt(m, { pos: [0, -20] }, { pos: [10, -20] });
    applyPattern("sketch.pattern.rectangular", { entities: ["l1"], count: 2, spacing: 20, direction: "l3" }, m);
    applyPattern("sketch.pattern.rectangular", { entities: ["l2"], count: 2, spacing: 20 }, m);
    const [first, second] = m.patterns! as [SketchPattern, SketchPattern];
    const without = () => {
      const r = structuredClone(m);
      r.patterns = [first];
      return r;
    };
    const claims = (edit: (p: SketchPattern & { instances: { curves: string[]; constraints: string[] }[] }) => void) => {
      const p = structuredClone(second) as SketchPattern & { instances: { curves: string[]; constraints: string[] }[] };
      edit(p);
      return () => placePattern(without(), p);
    };
    expect(() => placePattern(without(), second)).not.toThrow();
    expect(claims((p) => (p.instances[0]!.curves = ["l1"]))).toThrow(/claims l1/); // another pattern's seed
    expect(claims((p) => (p.instances[0]!.curves = ["l3"]))).toThrow(/claims l3/); // another pattern's direction
    expect(claims((p) => (p.instances[0]!.constraints = [...first.instances[0]!.constraints]))).toThrow(/claims k/); // its relations
    expect(claims((p) => Object.assign(p, { kind: { ...p.kind, direction: p.instances[0]!.curves[0] } }))).toThrow(/steered by one of its own copies/);
    expect(claims((p) => (p.instances[0]!.constraints = Array.from({ length: MAX_ENTITIES }, () => p.instances[0]!.constraints[0]!)))).toThrow(/more than/);
    // Extended. Value: protects=a hand-written record with a bad id, an id the sketch already holds, or fewer instances
    // than its settings make is refused before anything is placed; fails_when=placePattern drops its shape, duplicate or
    // instance-count check (an edit later indexes a slot that is not there, or two patterns share an id);
    // why_new=only claims and the size bound were tampered with; seam=none; no_claim=which step of a log reports it.
    expect(claims((p) => Object.assign(p, { id: "pattern-1" }))).toThrow(/is malformed/);
    expect(claims((p) => Object.assign(p, { id: first.id }))).toThrow(new RegExp(`sketch pattern ${first.id} exists`));
    expect(claims((p) => (p.instances = []))).toThrow(/is incomplete/);
    expect(m.patterns).toEqual([first, second]);
  });

  // Value: protects=every copied arc in the solve gets its own end held by angle, also in a chain of arcs drawn out of
  // order, so a tie to such a copy solves without a false redundancy; fails_when=the relaxed ends are picked greedily in
  // model order again (the middle arc of the chain gets none); why_new=/ship pass 2 (Red Team, outside voice);
  // seam=none; no_claim=three arcs on the same two ends (no matching exists; one relation stays redundant).
  it("holds each copied arc of a chain drawn out of order by one end of its own", () => {
    for (const circular of [false, true]) {
      const m = emptySketch();
      const a = addPoint(m, [10, 0]), b = addPoint(m, [20, 0]), c = addPoint(m, [30, 0]), d = addPoint(m, [40, 0]);
      addArc(m, { pos: [15, 0] }, { pos: a.pos, ref: a.id }, { pos: b.pos, ref: b.id }, false); // first
      addArc(m, { pos: [35, 0] }, { pos: c.pos, ref: c.id }, { pos: d.pos, ref: d.id }, false); // last
      addArc(m, { pos: [25, 0] }, { pos: c.pos, ref: c.id }, { pos: b.pos, ref: b.id }, true); // the middle, drawn last
      if (circular) applyPattern("sketch.pattern.circular", { entities: ["a1", "a2", "a3"], center: [0, 0], count: 4, angle: 70 }, m);
      else applyPattern("sketch.pattern.rectangular", { entities: ["a1", "a2", "a3"], count: 2, spacing: 50, dir: [0, 1] }, m);
      expect(solver.solve(m).status).toBe("ok");
      const copy = m.patterns![0]!.instances[0]!.curves[2]!;
      const center = (m.curves.find((x) => x.id === copy) as { center: string }).center;
      const tail = addLineAt(m, { pos: [100, 100] }, { pos: [110, 110] });
      addConstraint(m, { kind: "coincident", a: tail.start, b: center });
      const r = solver.solve(m);
      expect([r.status, r.redundant, r.conflicting]).toEqual(["ok", [], []]);
    }
  });
});

describe("sketch patterns, /ship review fixes (pass 3)", () => {
  // Value: protects=amending a pattern-creating step into an edit of another pattern leaves that pattern's id alone;
  // fails_when=adoptIds renames whatever pattern the re-run reports to the step's old id (pat1 becomes pat2, later edits
  // of pat1 fail); why_new=/ship pass 3 (outside voice); seam=none; no_claim=amending an edit back into a creation.
  it("keeps another pattern's id when a creating step is amended into an edit of it", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[10, 0], [20, 0]] }, meta(ops, "a")));
    must(ops.sketch.line({ points: [[10, 5], [20, 5]] }, meta(ops, "b")));
    const first = must(ops.sketch.patternRectangular({ entities: ["l1"], count: 3, spacing: 20 }, meta(ops, "first")));
    const second = must(ops.sketch.patternRectangular({ entities: ["l2"], count: 2, spacing: 20 }, meta(ops, "second")));
    must(ops.sketch.patternRectangular({ pattern: first.pattern!, count: 4 }, meta(ops, "first, wider")));
    must(ops.amend(second.feature, { pattern: first.pattern!, entities: undefined as never }, meta(ops, "the second step edits the first")));
    expect(view(ops).patterns!.map((p) => p.id)).toEqual([first.pattern]);
    expect(ops.getState().steps.every((s) => s.status === "ok")).toBe(true);
  });

  // Value: protects=a step that changes only a pattern's settings reaches the finished sketch (the memo keys hold the
  // pattern records); fails_when=sketch hashes leave the patterns out and Finish restores the old settings from its memo;
  // why_new=/ship pass 3 (outside voice); seam=none; no_claim=other display caches (keyed the same way).
  it("finishes a sketch with the pattern settings an amend changed", () => {
    const ops = open();
    must(ops.sketch.circleCenter({ center: [10, 0], radius: 2 }, meta(ops, "a hole")));
    const made = must(ops.sketch.patternRectangular({ entities: ["c1"], count: 1, spacing: 10, count2: 2, spacing2: 5 }, meta(ops, "two")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.amend(made.feature, { spacing: 20 }, meta(ops, "a spacing nothing uses yet")));
    expect(ops.sketches().at(-1)!.patterns![0]!.kind).toMatchObject({ spacing: 20 });
  });

  // Upstream circular_count_of_one_keeps_the_original_alone_and_an_expression_needs_two (#35283). NuoCAD's pattern counts
  // take no expressions, so only the number's range applies.
  it("keeps the original alone with a circular count of one, and edits it to more and back", () => {
    const ops = open();
    must(ops.sketch.circleCenter({ center: [20, 0], radius: 1 }, meta(ops, "a hole")));
    const circular = (p: Record<string, unknown>) => ops.sketch.patternCircular(p as never, meta(ops, "a pattern"));
    const one = must(circular({ entities: ["c1"], center: [0, 0], count: 1 }));
    expect(one.created!.curves).toEqual([]);
    expect(ops.sketches().at(-1)!.curves).toHaveLength(1);
    const more = must(circular({ pattern: one.pattern, count: 3 }));
    expect(more.created!.curves).toHaveLength(2);
    const back = must(circular({ pattern: one.pattern, count: 1 }));
    expect(back.created!.curves).toEqual([]);
    expect(ops.sketches().at(-1)!.curves).toHaveLength(1);
    expect(ops.sketches().at(-1)!.patterns).toHaveLength(1);
    // The step itself amended to more copies and back, and the design opened again.
    must(ops.amend(back.feature, { count: 4 }, meta(ops, "four")));
    expect(ops.sketches().at(-1)!.curves).toHaveLength(4);
    must(ops.amend(back.feature, { count: 1 }, meta(ops, "one again")));
    expect(ops.sketches().at(-1)!.curves).toHaveLength(1);
    expect(reopened(ops).sketches().at(-1)!.curves).toEqual(ops.sketches().at(-1)!.curves);
    for (const count of [0, 501]) expect(refused(circular({ entities: ["c1"], center: [0, 0], count }), "BadParams").what).toContain("1 to 500");
  });
});

describe("sketch patterns, coverage audit", () => {
  // Value: protects=a copy at zero spacing is held on its seed in the solve (planegcs-pattern.ts falls back to coincidence);
  // fails_when=a relation that moves nothing gives no primitive, so a dimension on the copy leaves the seed behind;
  // why_new=every pattern tested moved its copies; seam=none; no_claim=the dialog, which refuses zero spacing itself.
  it("holds a copy at zero spacing on its seed when a dimension on the copy sizes it", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[10, 0], [20, 0]] }, meta(ops, "a seed")));
    const out = must(ops.sketch.patternRectangular({ entities: ["l1"], count: 2, spacing: 0 }, meta(ops, "a copy in place")));
    const copy = out.created!.curves[0]!;
    expectClose(pos(ops, `${copy}.end`), [20, 0]);
    must(ops.sketch.dimension({ entities: [copy], value: 15 }, meta(ops, "size the copy")));
    expect(view(ops).report.status).toBe("ok");
    const length = (id: string) => Math.hypot(pos(ops, `${id}.end`)[0] - pos(ops, `${id}.start`)[0], pos(ops, `${id}.end`)[1] - pos(ops, `${id}.start`)[1]);
    expect(length(copy)).toBeCloseTo(15, 6);
    expect(length("l1")).toBeCloseTo(15, 6);
    expectClose(pos(ops, `${copy}.start`), pos(ops, "l1.start"), 1e-6);
    checkRelations(ops);
  });

  // Value: protects=a pattern whose copies would land past the model range is refused and the sketch left as it was;
  // fails_when=updatePattern stops checking placed copies and a step lands ok with points OCCT cannot hold;
  // why_new=only the params' own range was tested; seam=none; no_claim=a drag that later pushes copies out of range.
  it("refuses a pattern whose copies would leave the model range, changing nothing", () => {
    const ops = open();
    must(ops.sketch.circleCenter({ center: [900_000, 0], radius: 2 }, meta(ops, "a hole near the edge")));
    const revision = ops.getState().revision;
    // The offset (200 m) is in range; the copy it places (1.1 km out) is not.
    expect(refused(ops.sketch.patternRectangular({ entities: ["c1"], count: 2, spacing: 200_000 }, meta(ops, "past the edge")), "BadParams").what).toContain("pattern point is out of range");
    expect(ops.getState().revision).toBe(revision);
    expect(view(ops).patterns).toBeUndefined();
    expect(view(ops).curves).toHaveLength(1);
  });
});

describe("sketch patterns, /ship run 2 review fixes", () => {
  // Value: protects=a constraint on a pattern's copies brings only those copies into the solve, a sketch past the
  // solver's size is refused saying so, and no solve leaves the solver broken for the next sketch; fails_when=whole
  // instances join the solve again (out of memory on a mirror of a 12-copy pattern) or an abort poisons later solves;
  // why_new=/ship run 2 (native adversarial, outside voice); seam=none; no_claim=sizes between the measured bounds.
  it("mirrors a 12-copy circular pattern without running the solver out of memory, and solves after it", () => {
    const ops = open();
    must(ops.sketch.rectangleTwoPoint({ p0: [30, -2], p1: [40, 2] }, meta(ops, "a tab")));
    const out = must(ops.sketch.patternCircular({ entities: ["l1", "l2", "l3", "l4"], center: "origin", count: 12 }, meta(ops, "twelve tabs")));
    must(ops.sketch.line({ points: [[-100, 60], [100, 60]] }, meta(ops, "a mirror line")));
    const mirrored = ops.sketch.mirror({ entities: [...out.created!.curves], line: "l49" }, meta(ops, "mirror the copies"));
    if (!mirrored.ok) expect(mirrored.error.what).not.toMatch(/Aborted/);
    else {
      expect(view(ops).report.status).toBe("ok");
      // A drag brings every mirrored copy into the solve with its seeds.
      const r = ops.sketch.drag({ entity: "l1.start", from: [30, -2], to: [31, -3] }, meta(ops, "move a seed corner"));
      if (!r.ok) expect(r.error.what).not.toMatch(/Aborted/);
      else expect(view(ops).report.status).toBe("ok");
    }
    const next = open();
    must(next.sketch.circleCenter({ center: [10, 0], radius: 1 }, meta(next, "a hole")));
    must(next.sketch.patternCircular({ entities: ["c1"], center: "origin", count: 6 }, meta(next, "six")));
    must(next.sketch.drag({ entity: "c1.center", from: [10, 0], to: [12, 1] }, meta(next, "move it")));
    expect(view(next).report.status).toBe("ok");
  });

  // Value: protects=a solve never places a copy outside the modelling range; fails_when=followPatternSeeds puts copies
  // where the seeds' new place sends them with no range check (a copy at 1.1 km reported ok); why_new=/ship run 2
  // (outside voice); seam=none; no_claim=geometry the solver itself moves (the caller judges it).
  it("keeps every copy in the modelling range when its seed moves", () => {
    const ops = open();
    must(ops.sketch.point({ point: [0, 0], connect: false }, meta(ops, "a seed")));
    must(ops.sketch.patternRectangular({ entities: ["p1"], count: 2, spacing: 900_000 }, meta(ops, "a far copy")));
    ops.sketch.drag({ entity: "p1", to: [200_000, 0] }, meta(ops, "move the seed"));
    for (const p of view(ops).points) expect(Math.abs(p.pos[0]) <= 1e6 && Math.abs(p.pos[1]) <= 1e6).toBe(true);
  });

  // Value: protects=a copied reversed arc keeps `reversed`, so `<copy>.start` names the image of the seed's start;
  // fails_when=copyThrough makes every copied arc counter-clockwise (the roles swap); why_new=/ship run 2 (outside
  // voice); seam=none; no_claim=a mirrored arc (a reflection swaps the ends on purpose).
  it("keeps a reversed arc's start and end names on its copies", () => {
    const m = emptySketch();
    addArc(m, { pos: [20, 0] }, { pos: [25, 0] }, { pos: [20, 5] }, true);
    applyPattern("sketch.pattern.rectangular", { entities: ["a1"], count: 2, spacing: 30 }, m);
    const copy = m.curves.find((c) => c.id !== "a1" && c.type === "arc")!;
    expect((copy as { reversed: boolean }).reversed).toBe(true);
    // By role (a literal point id `a1.start` would win over the role in resolvePoint).
    const seed = m.curves.find((c) => c.id === "a1")!;
    const at = (c: typeof seed, role: string) => m.points.find((q) => q.id === curveRolePoint(c, role))!.pos;
    for (const role of ["start", "end"]) expectClose(at(copy, role), [at(seed, role)[0] + 30, at(seed, role)[1]]);
  });

  // Value: protects=a constraint on a copy of a closed loop of concentric arcs (a broken circle) solves; fails_when=each
  // copied arc relaxes one end of its own, so a two-arc loop holds both ends by angle and the rules collapse (a false
  // conflict); why_new=/ship run 2 (specialist, outside voice); seam=none; no_claim=other solvers.
  it("ties to a copy of a broken circle", () => {
    for (const circular of [false, true]) {
      const ops = open();
      must(ops.sketch.circleCenter({ center: [20, 0], radius: 5 }, meta(ops, "a circle")));
      must(ops.sketch.line({ points: [[10, 0], [30, 0]], construction: true }, meta(ops, "a cutter")));
      must(ops.sketch.break({ curve: "c1", at: [25, 0] }, meta(ops, "break the circle")));
      const arcs = view(ops).curves.filter((c) => c.type === "arc").map((c) => c.id);
      const out = must(circular
        ? ops.sketch.patternCircular({ entities: arcs, center: "origin", count: 3 }, meta(ops, "around"))
        : ops.sketch.patternRectangular({ entities: arcs, count: 2, spacing: 30, dir: [0, 1] }, meta(ops, "a row")));
      // A reference dimension on the copied arc brings both copied arcs into the solve without moving them (moving a broken
      // circle far fails on main too, with no pattern: planegcs's duplicate arc rules).
      must(ops.sketch.dimension({ entities: [out.created!.curves[0]!], type: "radius", driven: true }, meta(ops, "the copy's radius, as a reference")));
      must(ops.sketch.drag({ entity: "l1.end", from: [30, 0], to: [32, 0] }, meta(ops, "solve the sketch again")));
      expect([view(ops).report.status, view(ops).report.conflicting]).toEqual(["ok", []]);
    }
  });

  // Value: protects=a recorded pattern's instances sit in distinct slots of its settings, and its centre or directions
  // exist as a point or lines; fails_when=placePattern accepts a repeated or missing slot (an edit leaves relations owned by
  // no pattern) or a direction that is not there; why_new=/ship run 2 (native adversarial, outside voice); seam=none;
  // no_claim=whether recorded relations agree with recorded settings.
  it("refuses recorded instances outside their slots and steering that is not there", () => {
    const m = emptySketch();
    addLineAt(m, { pos: [0, 0] }, { pos: [10, 0] });
    addLineAt(m, { pos: [0, -20] }, { pos: [10, -20] });
    applyPattern("sketch.pattern.rectangular", { entities: ["l1"], count: 3, spacing: 20, direction: "l2" }, m);
    const record = m.patterns![0]!;
    const replay = (edit: (p: SketchPattern & { instances: { index: number[] }[]; kind: { direction: string | null } }) => void) => () => {
      const r = structuredClone(m);
      delete r.patterns;
      const p = structuredClone(record) as never;
      edit(p);
      placePattern(r, p);
    };
    expect(replay(() => {})).not.toThrow();
    expect(replay((p) => (p.instances[1]!.index = p.instances[0]!.index))).toThrow(/slot/);
    expect(replay((p) => (p.instances[0]!.index = [7, 0]))).toThrow(/slot/);
    expect(replay((p) => (p.kind.direction = "origin"))).toThrow(/steered by what is not/);
  });

  // Value: protects=a recorded pattern cannot close a loop with a pattern already there (each steered by the other's
  // copy), which no placement order could follow; fails_when=placePattern checks only its own copies; why_new=/code-review
  // (pattern.ts followPatternSeeds); seam=none; no_claim=the command's own refusal (tested through PilotCadOps above).
  it("refuses a recorded pattern that closes a steering loop", () => {
    const m = emptySketch();
    addLineAt(m, { pos: [0, 0] }, { pos: [10, 0] });
    addLineAt(m, { pos: [0, -20] }, { pos: [10, -20] });
    applyPattern("sketch.pattern.rectangular", { entities: ["l1"], count: 2, spacing: 30 }, m);
    applyPattern("sketch.pattern.rectangular", { entities: ["l2"], count: 2, spacing: 30 }, m);
    // Lines drawn from each pattern's copy: steering by one reads that copy's point (a copy itself would be claimed).
    const copyStart = (i: number) => m.patterns![i]!.instances[0]!.points[0]![1];
    const fromPat1 = addLineAt(m, { ref: copyStart(0), pos: [30, 0] }, { pos: [40, 30] }).id;
    const fromPat2 = addLineAt(m, { ref: copyStart(1), pos: [30, -20] }, { pos: [40, -50] }).id;
    applyPattern("sketch.pattern.rectangular", { pattern: "pat1", direction: fromPat2 }, m);
    const second = structuredClone(m.patterns![1]!) as SketchPattern & { kind: { direction: string | null } };
    second.kind.direction = fromPat1;
    m.patterns = [m.patterns![0]!];
    expect(() => placePattern(m, second)).toThrow(/through another pattern/);
    expect(m.patterns).toHaveLength(1);
  });

  it("says a new pattern needs its count", () => {
    const ops = open();
    must(ops.sketch.circleCenter({ center: [10, 0], radius: 1 }, meta(ops, "a hole")));
    expect(refused(ops.sketch.patternRectangular({ entities: ["c1"], spacing: 5 } as never, meta(ops, "no count")), "BadParams").what).toContain("count");
  });
});
describe("sketch patterns, /code-review fixes", () => {
  // Value: protects=a pattern steered by a later pattern's copy places its copies after that copy moves, and patterns
  // steering each other in a loop are refused; fails_when=followPatternSeeds places patterns in sketch order alone (a
  // chain of three steered back to front lags behind the seed: the solve and the step's own placement are two passes, one
  // short) or the edit closing the loop is accepted; why_new=/code-review (pattern.ts followPatternSeeds); seam=none;
  // no_claim=a seed list naming another pattern's copy (the same order, by the copy's points).
  it("places patterns steered by later patterns' copies after those copies, and refuses a loop", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 40], [5, 40]] }, meta(ops, "pat1's seed")));
    must(ops.sketch.line({ points: [[0, 0], [10, 0]] }, meta(ops, "pat2's seed")));
    must(ops.sketch.line({ points: [[0, -40], [10, -40]] }, meta(ops, "pat3's seed")));
    const pat1 = must(ops.sketch.patternRectangular({ entities: ["l1"], count: 3, spacing: 10 }, meta(ops, "pat1")));
    const pat2 = must(ops.sketch.patternRectangular({ entities: ["l2"], count: 2, spacing: 50 }, meta(ops, "pat2")));
    const pat3 = must(ops.sketch.patternRectangular({ entities: ["l3"], count: 2, spacing: 50 }, meta(ops, "pat3")));
    must(ops.sketch.patternRectangular({ pattern: pat1.pattern!, direction: pat2.created!.curves[0]! }, meta(ops, "steer pat1 by pat2's copy")));
    must(ops.sketch.patternRectangular({ pattern: pat2.pattern!, direction: pat3.created!.curves[0]! }, meta(ops, "steer pat2 by pat3's copy")));
    checkRelations(ops);
    // Turning pat3's seed turns its copy line, then pat2's copies and copy line, then pat1's copies.
    must(ops.sketch.drag({ entity: "l3.end", from: [10, -40], to: [10, -30] }, meta(ops, "turn pat3's seed")));
    checkRelations(ops);
    const loop = ops.sketch.patternRectangular({ pattern: pat3.pattern!, direction: pat1.created!.curves[0]! }, meta(ops, "steer pat3 by pat1's copy"));
    expect(refused(loop, "BadParams").what).toContain("own copies");
    // One placement after pat3's seed turns puts every copy where its relation says.
    const m = emptySketch();
    for (const y of [40, 0, -40]) addLineAt(m, { pos: [0, y] }, { pos: [10, y] });
    for (const seed of ["l1", "l2", "l3"]) applyPattern("sketch.pattern.rectangular", { entities: [seed], count: 2, spacing: 50 }, m);
    const copyOf = (i: number) => m.patterns![i]!.instances[0]!.curves[0]!;
    applyPattern("sketch.pattern.rectangular", { pattern: "pat1", direction: copyOf(1) }, m);
    applyPattern("sketch.pattern.rectangular", { pattern: "pat2", direction: copyOf(2) }, m);
    m.points.find((q) => q.id === (m.curves.find((c) => c.id === "l3") as { end: string }).end)!.pos = [10, -30];
    followPatternSeeds(m);
    for (const c of m.constraints) if (c.kind.kind === "pattern_point") expectClose(m.points.find((q) => q.id === (c.kind as { q: string }).q)!.pos, patternImage(m, c.kind));
  });

  // Value: protects=sketch.move of a pattern copy without its seed is refused, not recorded as a move that moves nothing;
  // a copy moved with its seed goes along; fails_when=the move is accepted and followPatternSeeds puts the copy back
  // silently; why_new=/code-review (sketchops.ts sketch.move); seam=none; no_claim=a drag of a copy (moves the seed).
  it("refuses a move of a pattern copy alone, and moves it with its seed", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [10, 0]] }, meta(ops, "a seed")));
    const copy = must(ops.sketch.patternRectangular({ entities: ["l1"], count: 2, spacing: 20 }, meta(ops, "two"))).created!.curves[0]!;
    expect(refused(ops.sketch.move({ entities: [copy], translate: [10, 0] }, meta(ops, "move the copy")), "BadParams").what).toContain("follows its seed");
    expectClose(pos(ops, `${copy}.start`), [20, 0]);
    must(ops.sketch.move({ entities: ["l1", copy], translate: [0, 5] }, meta(ops, "move both")));
    expectClose(pos(ops, `${copy}.start`), [20, 5]);
    checkRelations(ops);
  });

  // Value: protects=Extend counts a pattern copy's end as held: the extension is a new line from it, and the copy and its
  // pattern stay; fails_when=the copy end moves and the next solve pulls it back off the new geometry; why_new=/code-review
  // (modify.ts holds); seam=none; no_claim=extending the seed (its copies follow it through the solve).
  it("extends a pattern copy by a new line from its end", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [10, 0]] }, meta(ops, "a seed")));
    const copy = must(ops.sketch.patternRectangular({ entities: ["l1"], count: 2, spacing: 5, dir: [0, 1] }, meta(ops, "two"))).created!.curves[0]!;
    const out = must(ops.sketch.extend({ curve: copy, at: [9, 5] }, meta(ops, "extend the copy")));
    expect(out.created!.curves).toHaveLength(1);
    expectClose(pos(ops, `${copy}.end`), [10, 5]);
    expect(view(ops).patterns).toHaveLength(1);
    checkRelations(ops);
    // Without a solver to test the move, the copy's end is held all the same.
    const m = emptySketch();
    addLineAt(m, { pos: [0, 0] }, { pos: [10, 0] });
    applyPattern("sketch.pattern.rectangular", { entities: ["l1"], count: 2, spacing: 5, dir: [0, 1] }, m);
    const c = m.patterns![0]!.instances[0]!.curves[0]!;
    extendCurve(m, c, [9, 5]);
    expect(m.curves).toHaveLength(3);
    expectClose(m.points.find((q) => q.id === (m.curves.find((x) => x.id === c) as { end: string }).end)!.pos, [10, 5]);
  });
});

describe("sketch patterns of splines and ellipses", () => {
  // Value: protects=a patterned ellipse's copy keeps a radius across and follows its seed's (upstream PatternRadius covers
  // ellipses), and a spline patterns by its points; fails_when=a solve that leaves the copy out writes its radius from a
  // primitive it never had (r undefined) or no relation holds it; why_new=the merge of splines and ellipses (#21) with
  // patterns; seam=none; no_claim=a circular pattern of an ellipse's radius under a drag (same relation).
  it("keeps a copied ellipse's radius with its seed's, and copies a spline by its points", () => {
    for (const dimensioned of ["seed", "copy"] as const) {
      const ops = open();
      const e = must(ops.sketch.ellipse({ center: [10, 0], major: [14, 0], minor: [10, 2] }, meta(ops, "an ellipse"))).created!.curves[0]!;
      const copy = must(ops.sketch.patternRectangular({ entities: [e], count: 2, spacing: 20 }, meta(ops, "two"))).created!.curves[0]!;
      const radius = (id: string) => (view(ops).curves.find((c) => c.id === id) as { r: number }).r;
      expect(radius(copy)).toBeCloseTo(2, 9);
      must(ops.sketch.dimension({ entities: [dimensioned === "seed" ? e : copy], type: "radius", value: 1.5 }, meta(ops, `the ${dimensioned}'s radius`)));
      expect([radius(e), radius(copy)].map((r) => Math.round(r * 1e6) / 1e6)).toEqual([1.5, 1.5]);
      checkRelations(ops);
    }
    const ops = open();
    const s = must(ops.sketch.splineFitPoint({ points: [[0, 30], [5, 35], [10, 30]] }, meta(ops, "a spline"))).created!.curves[0]!;
    must(ops.sketch.patternCircular({ entities: [s], center: [0, 0], count: 3 }, meta(ops, "three")));
    checkRelations(ops);
  });
});

describe("sketch patterns, /ship run 3 review fixes", () => {
  // Value: protects=a pattern steered by an offset's copy line follows that line when the offset's source turns, in the same
  // solve; fails_when=the offset solve's attached check reads only a constraint's top-level strings and misses the
  // directions (the copies stay put and the solve says ok); why_new=red team on the merge of offsets (#20) and patterns;
  // seam=none; no_claim=an offset of a pattern copy (the offset follows the copy as any source).
  it("moves a pattern steered by an offset copy when the offset's source turns", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [40, 0]] }, meta(ops, "a source line")));
    must(ops.sketch.constraintFix({ entity: "l1.start" } as never, meta(ops, "hold its start")));
    const copy = must(ops.sketch.offset({ curves: ["l1"], distance: 5, side: [20, 10] }, meta(ops, "its offset"))).created!.curves[0]!;
    const c = must(ops.sketch.circleCenter({ center: [0, 20], radius: 2 }, meta(ops, "a hole"))).created!.curves[0]!;
    must(ops.sketch.patternRectangular({ entities: [c], count: 3, spacing: 10, direction: copy }, meta(ops, "along the offset")));
    must(ops.sketch.move({ entities: ["l1.end"], angle: 30, center: "l1.start" }, meta(ops, "turn the source")));
    checkRelations(ops);
  });

  // Value: protects=a move that would carry a pattern copy past the modelling range is refused and the sketch still solves;
  // fails_when=sketch.move places copies with no range check (the step lands and every later solve fails); why_new=red team;
  // seam=none; no_claim=a drag (it refuses geometry it carries out of range itself, tested above).
  it("refuses a move that would carry a pattern copy out of range", () => {
    const ops = open();
    must(ops.sketch.circleCenter({ center: [0, 0], radius: 1 }, meta(ops, "a hole")));
    must(ops.sketch.patternRectangular({ entities: ["c1"], count: 2, spacing: 999_000 }, meta(ops, "a far copy")));
    expect(refused(ops.sketch.move({ entities: ["c1"], translate: [5000, 0] }, meta(ops, "too far")), "BadParams").what).toContain("out of range");
    must(ops.sketch.line({ points: [[0, 50], [10, 50]] }, meta(ops, "an unrelated line")));
    must(ops.sketch.dimension({ entities: ["l1"], value: 12 }, meta(ops, "its length")));
    expect(view(ops).report.status).toBe("ok");
  });

  // Value: protects=a change that reaches a pattern's copies through an offset (moving the source of the offset copy the
  // pattern copies) cannot carry them out of range either; fails_when=only sketch.move's own placement is range-checked (the
  // offset copy follows its source in the solve, the move lands and every later solve fails); why_new=red team pass 2;
  // seam=none; no_claim=a drag (it stretches the line and stays in range).
  it("refuses a move of an offset source that would carry a pattern of its copy out of range", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [40, 0]] }, meta(ops, "a source")));
    const copy = must(ops.sketch.offset({ curves: ["l1"], distance: 5, side: [20, 10] }, meta(ops, "its offset"))).created!.curves[0]!;
    must(ops.sketch.patternRectangular({ entities: [copy], count: 2, spacing: 999_000 }, meta(ops, "a far copy of the copy")));
    expect(refused(ops.sketch.move({ entities: ["l1"], translate: [5000, 0] }, meta(ops, "too far")), "BadParams").what).toContain("out of range");
    expect(view(ops).report.status).toBe("ok");
    must(ops.sketch.line({ points: [[0, 50], [10, 50]] }, meta(ops, "an unrelated line")));
    expect(view(ops).report.status).toBe("ok");
  });

  // Value: protects=a rectangular pattern of one instance is refused, as the dialog and a circular pattern refuse it;
  // fails_when=the command accepts 1 x 1 (a pattern with no copy, relation or glyph to edit it by); why_new=red team;
  // seam=none; no_claim=a recorded 1 x 1 pattern (it still replays).
  it("refuses a rectangular pattern of one instance", () => {
    const ops = open();
    must(ops.sketch.circleCenter({ center: [0, 0], radius: 1 }, meta(ops, "a hole")));
    expect(refused(ops.sketch.patternRectangular({ entities: ["c1"], count: 1, spacing: 5 }, meta(ops, "one")), "BadParams").what).toContain("at least 2 instances");
  });
});

describe("sketch patterns, /ship run 3 fix-check round", () => {
  // Value: protects=moving a seed together with its copies is accepted, the copies going where the seed takes them, also
  // when the move does not commute with the pattern's turn; fails_when=the copy check compares the copies with the move's
  // own target (a translate of a circular pattern is refused, "move the seed"); why_new=Codex structured review [P1];
  // seam=none; no_claim=a copy moved alone (refused, tested above).
  it("moves a circular pattern's seed and copies together", () => {
    const ops = open();
    must(ops.sketch.circleCenter({ center: [20, 0], radius: 2 }, meta(ops, "a hole")));
    const copies = must(ops.sketch.patternCircular({ entities: ["c1"], center: [0, 0], count: 4 }, meta(ops, "four"))).created!.curves;
    must(ops.sketch.move({ entities: ["c1", ...copies], translate: [3, 1] }, meta(ops, "shift them all")));
    expectClose(pos(ops, "c1.center"), [23, 1]);
    checkRelations(ops);
  });

  // Value: protects=the range check counts every copy the pattern relations hold, not the copies a record lists; fails_when=
  // a hand-written record that leaves a copy point out of its instance lets the solve place it out of range and report ok;
  // why_new=Codex adversarial review; seam=none; no_claim=other record inconsistencies (relations not matching the slots).
  it("finds a copy out of range that a hand-written record leaves out of its instance", () => {
    const m = emptySketch();
    addPoint(m, [0, 0]);
    applyPattern("sketch.pattern.rectangular", { entities: [m.points.at(-1)!.id], count: 2, spacing: 999_000 }, m);
    m.patterns = [{ ...m.patterns![0]!, instances: m.patterns![0]!.instances.map((i) => ({ ...i, points: [] })) }];
    m.points.find((q) => q.id === m.patterns![0]!.entities[0])!.pos = [5000, 0];
    const report = solver.solve(m);
    expect([report.status, report.reason]).toEqual(["failed", expect.stringContaining("out of range")]);
  });

  // Value: protects=a strict edit (a dimension) that would carry a copy out of range is refused naming the range, not as
  // a conflict with nothing named; fails_when=the strict branch reports conflictsWith(...) for a range failure; why_new=
  // native adversarial review; seam=none; no_claim=an if_redundant dimension's reference fallback (it runs before this).
  it("refuses a dimension that would carry a copy out of range, naming the range", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [10, 0]] }, meta(ops, "a seed line")));
    must(ops.sketch.constraintFix({ entity: "l1.start" } as never, meta(ops, "hold its start")));
    must(ops.sketch.patternRectangular({ entities: ["l1"], count: 2, spacing: 999_000 }, meta(ops, "a far copy")));
    expect(refused(ops.sketch.dimension({ entities: ["l1"], value: 5000 }, meta(ops, "a long seed")), "BadParams").what).toContain("out of range");
    expect(view(ops).report.status).toBe("ok");
  });

  // Value: protects=a circular pattern's centre point stays protected from point merging even at count 1 (when no
  // pattern_point constraints exist yet), so a later count edit still finds its centre; fails_when=pointIsProtected checks
  // only entities/instances/pattern_point and merges the centre point away; why_new=pre-landing review of #20489 point
  // merging; seam=model pointIsProtected; no_claim=count >= 2 (already protected by pattern_point constraints).
  it("protects a count-1 circular pattern's centre from point merging", () => {
    const m = emptySketch();
    const other = addPoint(m, [10, 0]);
    const center = addPoint(m, [10, 0]);
    const seed = addPoint(m, [25, 0]);
    m.patterns = [{ id: "pat1", entities: [seed.id], kind: { type: "circular", center: center.id, count: 1, angle: 360, alignment: "right", reversed: false }, instances: [] }];
    expect(m.constraints.some((c) => c.kind.kind === "pattern_point")).toBe(false);
    expect(pointIsProtected(m, center.id)).toBe(true);
    expect(canMergePoints(m, other.id, center.id)).toBe(false);
  });
});

