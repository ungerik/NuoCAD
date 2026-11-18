// sketch.offset, ported from solidcraft's crates/engine/src/cmd/sketch_modify.rs (offset, offset_group, offset_side,
// chain, chain_side) and crates/sketch/src/offset.rs (refresh_offsets), called through PilotCadOps as an agent would.
// Expected values are upstream's, from crates/engine/src/cmd/sketch_modify_tests.rs at 578451de (test names cited).

import { describe, expect, it } from "vitest";
import { PilotCadOps, type OpResult, type SketchView } from "../src/ops/cadops.js";
import type { Vec2 } from "../src/kernel/types.js";
import { expectClose, kernel, meta, must, solver } from "./support.js";

function open(): PilotCadOps {
  const ops = new PilotCadOps(kernel, solver);
  must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
  return ops;
}

const view = (ops: PilotCadOps): SketchView => ops.sketches().at(-1)!;
const at = (v: SketchView, id: string): Vec2 => v.points.find((p) => p.id === id)!.pos;
const curveOf = (v: SketchView, id: string) => v.curves.find((c) => c.id === id)!;

/** The box round a set of curves' end points (a circle's whole extent). */
function bounds(v: SketchView, ids: readonly string[]): [Vec2, Vec2] {
  const pts: Vec2[] = ids.flatMap((id): Vec2[] => {
    const c = curveOf(v, id);
    if (c.type === "circle") {
      const ctr = at(v, c.center);
      return [[ctr[0] - c.r, ctr[1] - c.r], [ctr[0] + c.r, ctr[1] + c.r]];
    }
    return [at(v, c.start), at(v, c.end)];
  });
  return [[Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1]))], [Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))]];
}

function expectBox(v: SketchView, ids: readonly string[], lo: Vec2, hi: Vec2, tol = 1e-6): void {
  const [a, b] = bounds(v, ids);
  expectClose([...a, ...b], [...lo, ...hi], tol);
}

/** Upstream assert_closed_offset: every corner of the copies shared by exactly two of them, all one loop. */
function expectClosedLoop(v: SketchView, ids: readonly string[]): void {
  const ends = ids.map((id) => {
    const c = curveOf(v, id);
    if (c.type === "circle") throw new Error(`${id} has no ends`);
    return [c.start, c.end] as const;
  });
  const use = new Map<string, number[]>();
  ends.forEach(([a, b], i) => {
    expect(a).not.toBe(b);
    for (const p of [a, b]) use.set(p, [...(use.get(p) ?? []), i]);
  });
  for (const [, edges] of use) expect(edges).toHaveLength(2);
  const seen = new Set<number>([0]), todo = [0];
  while (todo.length) for (const p of ends[todo.pop()!]!) for (const e of use.get(p)!) if (!seen.has(e)) seen.add(e), todo.push(e);
  expect(seen.size).toBe(ids.length);
}

const sides = (r: OpResult) => r.sides!;

describe("sketch.offset", () => {
  it("offsets lines drawn one by one as one closed shape (offset_of_lines_drawn_one_by_one_stays_a_closed_shape)", () => {
    const ops = open();
    for (const pts of [[[0, 0], [20, 0]], [[20, 0], [20, 10]], [[0, 10], [20, 10]], [[0, 0], [0, 10]]] as [number, number][][]) must(ops.sketch.line({ points: pts }, meta(ops, "a side")));
    const r = must(ops.sketch.offset({ curves: ["l1", "l2", "l3", "l4"], distance: 2 }, meta(ops, "2 mm in")));
    const made = r.created!.curves;
    expect(made).toHaveLength(4);
    const v = view(ops);
    // Every side 2 in: the bottom up, the top down, the sides in.
    expectBox(v, made, [2, 2], [18, 8]);
    expectClosedLoop(v, made);
    expect(v.report.status).toBe("ok");
  });

  it("puts the same distance on both sides of a chain (offset_symmetric_puts_the_same_distance_on_both_sides_of_a_chain)", () => {
    const ops = open();
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(ops, "a rectangle")));
    const r = must(ops.sketch.offset({ curves: ["l1"], distance: 5, symmetric: true }, meta(ops, "5 mm each way")));
    expect(sides(r)).toHaveLength(2);
    expect(r.created!.curves).toHaveLength(8);
    const v = view(ops);
    const [a, b] = [sides(r)[0]!.curves, sides(r)[1]!.curves];
    // The chain's walk direction decides which side is first, so match on the sizes.
    const inner = bounds(v, a)[0][0] > 0 ? a : b, outer = inner === a ? b : a;
    expectBox(v, inner, [5, 5], [35, 25]);
    expectBox(v, outer, [-5, -5], [45, 35]);
    expect(sides(r)[0]!.distance).toBeCloseTo(-sides(r)[1]!.distance, 9);
    expect(Math.abs(sides(r)[0]!.distance)).toBeCloseTo(5, 9);
    // Each side has four parallels and its offset dimension.
    expect(r.created!.constraints.length + r.created!.dimensions.length).toBe(10);
    expect(v.constraints.filter((c) => c.kind.kind === "parallel")).toHaveLength(8);
    expect(v.constraints.filter((c) => c.kind.kind === "offset_distance")).toHaveLength(2);
  });

  it("takes an independent distance the other way (offset_two_sides_takes_an_independent_distance_the_other_way)", () => {
    const ops = open();
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(ops, "a rectangle")));
    const r = must(ops.sketch.offset({ curves: ["l1"], distance: 5, distance2: 3, side: [20, 15] }, meta(ops, "5 in, 3 out")));
    expect(sides(r)).toHaveLength(2);
    expectBox(view(ops), sides(r)[0]!.curves, [5, 5], [35, 25]);
    expectBox(view(ops), sides(r)[1]!.curves, [-3, -3], [43, 33]);
  });

  it("offsets one curve to each side by the distance's sign (offset_two_sides_of_one_curve_follows_the_sign_of_the_distance)", () => {
    const ops = open();
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(ops, "a rectangle")));
    const r = must(ops.sketch.offset({ curves: ["l1"], distance: -5, distance2: 3, chain: false }, meta(ops, "the bottom alone")));
    const v = view(ops);
    const [one, two] = [bounds(v, sides(r)[0]!.curves), bounds(v, sides(r)[1]!.curves)];
    expectClose([one[0][1], one[1][1], two[0][1], two[1][1]], [-5, -5, 3, 3]);
    expectClose([one[1][0] - one[0][0], two[1][0] - two[0][0]], [40, 40]);
  });

  it("offsets both sides of a circle concentrically, and refuses a side with no size (offset_both_sides_of_a_circle_are_concentric)", () => {
    const ops = open();
    must(ops.sketch.circleCenter({ center: [0, 0], radius: 10 }, meta(ops, "a circle")));
    const r = must(ops.sketch.offset({ curves: ["c1"], distance: 3, symmetric: true }, meta(ops, "both ways")));
    const v = view(ops);
    const made = r.created!.curves.map((id) => curveOf(v, id));
    expect(made.map((c) => (c.type === "circle" ? c.r : NaN))).toEqual([7, 13]);
    for (const c of made) expectClose(at(v, (c as { center: string }).center), [0, 0], 1e-9);
    const no = ops.sketch.offset({ curves: ["c1"], distance: 10, symmetric: true }, meta(ops, "too far in"));
    expect(no.ok).toBe(false);
  });

  it("refuses the combinations that would be guesswork (offset_refuses_the_combinations_that_would_be_guesswork)", () => {
    const ops = open();
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(ops, "a rectangle")));
    const why = (p: Record<string, unknown>) => {
      const r = ops.sketch.offset({ curves: ["l1"], ...p } as never, meta(ops, "refused"));
      if (r.ok) throw new Error("not refused");
      return `${r.error.what} ${r.error.recovery}`;
    };
    expect(why({ distance: 5, symmetric: true, side: [20, 15] })).toContain("no side left to pick");
    expect(why({ distance: 5, symmetric: true, distance2: 3 })).toContain("`distance2` or `symmetric`");
    expect(why({ distance: 5, distance2: -3 })).toContain("positive");
    expect(why({ distance: 5, distance2: 0 })).toContain("positive");
    expect(why({ distance: 5, direction: "negative" })).toContain("direction");
    expect(why({ distance: 20, symmetric: true })).toContain("larger than the shape allows");
    expect(view(ops).curves).toHaveLength(4);
    const r = must(ops.sketch.offset({ curves: ["l1"], distance: 5, direction: "symmetric" }, meta(ops, "the extrude word")));
    expect(sides(r)).toHaveLength(2);
  });
});

describe("an offset follows its source", () => {
  it("moves with its source and takes a new distance when its step is amended (offset_driver_edits_reopens_and_undoes_without_moving_sources)", () => {
    const ops = open();
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(ops, "a rectangle")));
    const before = view(ops).points.map((p) => p.pos);
    const r = must(ops.sketch.offset({ curves: ["l1"], distance: 2, side: [20, -10] }, meta(ops, "2 mm out")));
    const made = r.created!.curves;
    const check = (d: number) => {
      const v = view(ops);
      expectBox(v, made, [-d, -d], [40 + d, 30 + d], 1e-7);
      v.points.slice(0, before.length).forEach((p, i) => expectClose(p.pos, before[i]!, 1e-7));
      expect(Math.abs(v.offsets![0]!.distance)).toBeCloseTo(d, 9);
      const dim = v.constraints.find((c) => c.kind.kind === "offset_distance")!;
      expect((dim.kind as { value: number }).value).toBeCloseTo(d, 9);
    };
    check(2);
    must(ops.amend(r.feature, { distance: 4 }, meta(ops, "4 mm out")));
    check(4);
    expect(view(ops).curves.slice(4).map((c) => c.id)).toEqual(made); // the amend keeps the copies' ids
    must(ops.undo(meta(ops, "back to 2")));
    check(2);
    must(ops.redo(meta(ops, "4 again")));
    check(4);
  });

  it("follows its source when a dimension moves the source", () => {
    const ops = open();
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(ops, "a rectangle")));
    must(ops.sketch.constraintFix({ entity: "p1" }, meta(ops, "hold a corner")));
    const r = must(ops.sketch.offset({ curves: ["l1"], distance: 2, side: [20, -10] }, meta(ops, "2 mm out")));
    must(ops.sketch.dimension({ entities: ["l1"], type: "length", value: 50 }, meta(ops, "wider")));
    const v = view(ops);
    expect(v.report.status).toBe("ok");
    expectBox(v, r.created!.curves, [-2, -2], [52, 32], 1e-7);
  });
});

describe("the Offset dialog's call (sketch_modify_ui.rs Mod::Offset build)", () => {
  it("sends the curves and distance, Flip only off Symmetric, Chain only when off, and Two Sides' second distance's size", async () => {
    const { offsetCall } = await import("../src/ui/dialogs/calls.js");
    const d = { kind: "offset", curves: ["l1"], mode: "one", distance: "2 mm", distance2: "-3", flip: true, chain: false } as const;
    expect(offsetCall(d)).toEqual({ op: "sketch.edit", command: "sketch.offset", params: { curves: ["l1"], distance: 2, flip: true, chain: false } });
    expect(offsetCall({ ...d, mode: "symmetric" })).toEqual({ op: "sketch.edit", command: "sketch.offset", params: { curves: ["l1"], distance: 2, chain: false, symmetric: true } });
    expect(offsetCall({ ...d, mode: "two", flip: false, chain: true })).toEqual({ op: "sketch.edit", command: "sketch.offset", params: { curves: ["l1"], distance: 2, distance2: 3 } });
    expect(offsetCall({ ...d, curves: [] })).toBe("Select the curves to offset first");
    expect(offsetCall({ ...d, distance: "0" })).toBe("Distance must not be zero");
    expect(offsetCall({ ...d, distance: "d1" })).toContain("expressions are not ported");
  });
});
