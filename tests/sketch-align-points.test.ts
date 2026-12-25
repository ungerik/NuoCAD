// Horizontal/Vertical on three or more points in one step (upstream #34264) and `if_redundant: "refuse"` on the constraints
// (upstream #33530), against solidcraft's sketch_centre_align_tests.rs at 0b976da3bc24, called through PilotCadOps as an
// agent would.

import { describe, expect, it } from "vitest";
import type { Vec2 } from "../src/kernel/types.js";
import { PilotCadOps } from "../src/ops/cadops.js";
import { kernel, meta, must, refused, reopened, solver } from "./support.js";

function open(): PilotCadOps {
  const ops = new PilotCadOps(kernel, solver);
  must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
  return ops;
}

const view = (ops: PilotCadOps) => ops.sketches().at(-1)!;
const pos = (ops: PilotCadOps, id: string) => view(ops).points.find((p) => p.id === id)!.pos;
const point = (ops: PilotCadOps, at: Vec2) => must(ops.sketch.point({ point: [at[0], at[1]], connect: false }, meta(ops, "a point"))).created!.points[0]!;
const line = (ops: PilotCadOps, a: Vec2, b: Vec2) => must(ops.sketch.line({ points: [a, b], infer: false, connect: false }, meta(ops, "a line"))).created!.curves[0]!;
const middle = (ops: PilotCadOps, id: string): Vec2 => {
  const l = view(ops).curves.find((c) => c.id === id) as { start: string; end: string };
  const a = pos(ops, l.start), b = pos(ops, l.end);
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
};
/** What a step changes in the design: the sketch, without the revision. */
const state = (ops: PilotCadOps) => JSON.stringify([view(ops).points, view(ops).curves, view(ops).constraints]);

describe("sketch.constraint.horizontal_vertical on several points", () => {
  // Upstream multiple_points_align_on_both_axes_in_one_step_per_axis.
  it("lines three or four points up on both axes, one step for each", () => {
    for (const n of [3, 4]) for (const first of ["horizontal", "vertical"] as const) {
      const ops = open();
      const ids = Array.from({ length: n }, (_, i) => point(ops, [10 + i * 17, 12 + i * 9]));
      const before = state(ops), entries = ops.entries().length;
      let afterFirst = "";
      for (const [step, mode] of [first, first === "horizontal" ? ("vertical" as const) : ("horizontal" as const)].entries()) {
        const r = must(ops.sketch.constraintHorizontalVertical({ points: ids, mode, if_redundant: "refuse" }, meta(ops, mode)));
        expect(r.constraints).toHaveLength(n - 1);
        expect(r.created!.constraints).toEqual(r.constraints);
        expect(view(ops).report.dof).toBe(2 * n - (step + 1) * (n - 1));
        const at = pos(ops, ids[0]!), axis = mode === "horizontal" ? 1 : 0;
        for (const id of ids.slice(1)) {
          expect(pos(ops, id)[axis]).toBeCloseTo(at[axis], 6);
          if (step === 1) expect(Math.hypot(pos(ops, id)[0] - at[0], pos(ops, id)[1] - at[1])).toBeLessThan(1e-6);
        }
        expect(ops.entries()).toHaveLength(entries + step + 1);
        if (step === 0) afterFirst = state(ops);
      }
      const both = state(ops);
      expect(state(reopened(ops))).toBe(both);
      must(ops.undo(meta(ops, "undo")));
      expect(state(ops)).toBe(afterFirst);
      must(ops.undo(meta(ops, "undo")));
      expect(state(ops)).toBe(before);
      must(ops.redo(meta(ops, "redo")));
      must(ops.redo(meta(ops, "redo")));
      expect(state(ops)).toBe(both);
    }
  });

  // Upstream multiple_point_auto_alignment_uses_the_first_pairs_axis_for_every_point; the first point stays where it was.
  it("takes the axis of the first two points for every point", () => {
    const ops = open();
    const [a, b, c] = [point(ops, [10, 10]), point(ops, [40, 13]), point(ops, [11, 80])];
    must(ops.sketch.constraintHorizontalVertical({ points: [a, b, c] }, meta(ops, "level")));
    expect(view(ops).report.dof).toBe(4);
    for (const [id, x] of [[a, 10], [b, 40], [c, 11]] as const) {
      expect(pos(ops, id)[1]).toBeCloseTo(10, 6);
      expect(pos(ops, id)[0]).toBeCloseTo(x, 6);
    }
  });

  // Upstream failure_of_a_later_alignment_restores_every_midpoint_and_earlier_pair: a fixed line's middle, a free line's
  // and a fixed point, which either is level with the first already or cannot be.
  it("changes nothing when a later point cannot be lined up, or is lined up already and that is to be refused", () => {
    for (const redundant of [false, true]) {
      const ops = open();
      const fixed = line(ops, [10, 10], [30, 10]), free = line(ops, [50, 30], [70, 30]);
      const last = point(ops, [90, redundant ? 10 : 50]);
      must(ops.sketch.constraintFix({ entities: [fixed, last] }, meta(ops, "held")));
      const before = state(ops), entries = ops.entries().length;
      const points = [{ midpoint: fixed }, { midpoint: free }, last];
      expect(refused(ops.sketch.constraintHorizontalVertical({ points, mode: "horizontal", if_redundant: "refuse" }, meta(ops, "level")), "BadParams").what).toContain("over-constrain");
      expect(state(ops)).toBe(before);
      expect(ops.entries()).toHaveLength(entries);
      // Without the option the one that holds already is kept, as any redundant constraint is.
      if (redundant) expect(must(ops.sketch.constraintHorizontalVertical({ points, mode: "horizontal" }, meta(ops, "level"))).constraints).toHaveLength(2);
    }
  });

  // Upstream multiple_midpoints_reuse_helpers_and_survive_reopening_and_parent_edits.
  it("reuses the middles of lines for the second axis and keeps them lined up after a later edit", () => {
    const ops = open();
    const lines = [line(ops, [10, 10], [30, 10]), line(ops, [40, 30], [60, 30]), line(ops, [70, 50], [90, 50])];
    const points = lines.map((midpoint) => ({ midpoint }));
    const helpers = (o: PilotCadOps) => view(o).constraints.flatMap((c) => (c.kind.kind === "midpoint" ? [c.kind.point] : []));
    must(ops.sketch.constraintHorizontalVertical({ points, mode: "horizontal" }, meta(ops, "level")));
    const first = helpers(ops);
    expect(first).toHaveLength(3);
    must(ops.sketch.constraintHorizontalVertical({ points, mode: "vertical" }, meta(ops, "plumb")));
    expect(helpers(ops)).toEqual(first);
    const again = reopened(ops);
    must(again.sketch.drag({ entity: `${lines[1]}.start`, to: [50, 60] }, meta(again, "a corner moved")));
    const at = lines.map((l) => middle(again, l));
    for (const m of at) expect(Math.hypot(m[0] - at[0]![0], m[1] - at[0]![1])).toBeLessThan(1e-6);
  });

  // Upstream invalid_later_point_and_midpoint_aliases_leave_no_partial_alignment, and the length of the list.
  it("refuses a point listed twice, one that is not there, and lists of one or more than 200", () => {
    const ops = open();
    const [a, b] = [point(ops, [0, 5]), point(ops, [20, 9])];
    const l = line(ops, [40, 0], [60, 0]);
    must(ops.sketch.constraintMidpoint({ point: a, line: l }, meta(ops, "a in the middle")));
    const before = state(ops);
    const why = (points: unknown[]) => refused(ops.sketch.constraintHorizontalVertical({ points } as never, meta(ops, "bad")), "BadParams").what;
    expect(why([a, b, a])).toContain("alignment needs distinct points");
    expect(why([a, b, { midpoint: l }]), "the point that holds the line's middle").toContain("alignment needs distinct points");
    expect(why([{ midpoint: l }, b, { midpoint: "p1" }])).toContain("p1");
    expect(why([a, b, "nope"])).toContain("nope");
    expect(why([a])).toContain("2 to 200 distinct point");
    expect(why(Array.from({ length: 201 }, (_, i) => `p${i}`))).toContain("2 to 200 distinct point");
    expect(state(ops)).toBe(before);
  });
});

describe('if_redundant: "refuse" on constraints', () => {
  // Upstream keep_redundant: a constraint the sketch determines is kept by default and turned away on request, whatever the
  // constraint; one that takes a freedom away lands either way.
  it("turns away a constraint the sketch already determines", () => {
    const ops = open();
    const r = must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 20] }, meta(ops, "a rectangle"))).created!.curves as string[];
    const [bottom, right, top, left] = r as [string, string, string, string];
    const refuse = { if_redundant: "refuse" as const };
    const calls = [
      () => ops.sketch.constraintParallel({ a: bottom, b: top, ...refuse }, meta(ops, "parallel")),
      () => ops.sketch.constraintPerpendicular({ a: bottom, b: right, ...refuse }, meta(ops, "square")),
      () => ops.sketch.constraintEqual({ a: left, b: right, ...refuse }, meta(ops, "equal")),
      () => ops.sketch.constraintEqual({ curves: [left, bottom, right], ...refuse }, meta(ops, "all equal")),
      () => ops.sketch.constraintHorizontalVertical({ line: top, ...refuse }, meta(ops, "level")),
      () => ops.sketch.constraintHorizontalVertical({ points: [`${left}.start`, `${left}.end`], mode: "vertical", ...refuse }, meta(ops, "plumb")),
    ];
    const before = state(ops), entries = ops.entries().length;
    for (const [i, call] of calls.entries()) expect(refused(call(), "BadParams").what, `call ${i}`).toContain("already determined by other constraints");
    expect(state(ops)).toBe(before);
    expect(ops.entries()).toHaveLength(entries);
    must(ops.sketch.constraintEqual({ a: left, b: bottom, ...refuse }, meta(ops, "a square")));
    must(ops.sketch.constraintParallel({ a: bottom, b: top }, meta(ops, "parallel, kept")));
    expect(view(ops).report.status).toBe("ok");
    expect(refused(ops.sketch.constraintParallel({ a: bottom, b: top, if_redundant: "driven" } as never, meta(ops, "odd")), "BadParams").what).toContain("refuse");
  });

  // Saved designs stay as they are: a constraint that asked to be refused and landed is kept when a later amend of an
  // earlier step makes the sketch determine it.
  it("keeps a constraint that an amend determines later", () => {
    const ops = open();
    const [a, b, c] = [line(ops, [0, 0], [30, 4]), line(ops, [0, 20], [30, 27]), line(ops, [0, 40], [30, 49])];
    const first = must(ops.sketch.constraintParallel({ a, b: c }, meta(ops, "a and c")));
    must(ops.sketch.constraintParallel({ a, b, if_redundant: "refuse" }, meta(ops, "a and b")));
    must(ops.amend(first.feature, { b }, meta(ops, "a and b, said first")));
    expect(view(ops).constraints.filter((k) => k.kind.kind === "parallel")).toHaveLength(2);
    expect(view(ops).report.status).toBe("ok");
    const again = reopened(ops);
    expect(again.getState().steps.every((s) => s.status === "ok")).toBe(true);
    expect(state(again)).toBe(state(ops));
  });

  it("takes refuse on a dimension, which is what it does by default", () => {
    const ops = open();
    const [, , top] = must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 20] }, meta(ops, "a rectangle"))).created!.curves as string[];
    must(ops.sketch.dimension({ entities: ["l1"], value: 40 }, meta(ops, "the bottom")));
    expect(refused(ops.sketch.dimension({ entities: [top!], if_redundant: "refuse" }, meta(ops, "the top")), "BadParams").what).toContain("already determined");
  });
});
