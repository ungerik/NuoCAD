// sketch.dimension's `far` (upstream #26202, 237676043c, 9bfa358fe2, merge 31530cc318): a circle or arc measured to its
// far edge, the side that faces away from the other entity. Each case ports a test of
// crates/engine/tests/unit/cmd/sketch_circle_edge_tests.rs or sketch_constraints_tests.rs at b01cd951, with its oracle
// values, called through PilotCadOps as an agent would; upstream's parameters.change is an amend of the step's value.

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import { farHalfFromCircle, farHalfFromLine } from "../src/sketch/edgeDimension.js";
import { circlesMeasured, type DimensionKind } from "../src/sketch/model.js";
import { kernel, meta, must, refused, solver } from "./support.js";

function open(): PilotCadOps {
  const ops = new PilotCadOps(kernel, solver);
  must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
  return ops;
}

const view = (ops: PilotCadOps) => ops.sketches().at(-1)!;

function pos(ops: PilotCadOps, id: string): readonly [number, number] {
  const v = view(ops);
  const c = v.curves.find((x) => id.startsWith(`${x.id}.`));
  const pid = c ? (c as unknown as Record<string, string>)[id.slice(c.id.length + 1)]! : id;
  const p = v.points.find((x) => x.id === pid);
  if (!p) throw new Error(`no point ${id}`);
  return p.pos;
}

const near = (ops: PilotCadOps, id: string, want: [number, number], tol = 1e-7) => {
  const at = pos(ops, id);
  expect(Math.hypot(at[0] - want[0], at[1] - want[1]), `${id} at ${at}, want ${want}`).toBeLessThan(tol);
};

/** The dimension a call placed. */
const placed = (ops: PilotCadOps, r: { created?: { dimensions: readonly string[] } }): DimensionKind =>
  view(ops).constraints.find((k) => k.id === r.created!.dimensions.at(-1))!.kind as DimensionKind;

/** A circle of radius `r` at `centre`, its diameter dimensioned and its centre fixed when `fixed` (upstream add_circle). */
function circle(ops: PilotCadOps, centre: [number, number], r: number, fixed: boolean): string {
  const id = must(ops.sketch.circleCenter({ center: centre, radius: r }, meta(ops, "a circle"))).created!.curves[0]!;
  if (fixed) must(ops.sketch.constraintFix({ entity: `${id}.center` }, meta(ops, "hold its centre")));
  must(ops.sketch.dimension({ entities: [id], type: "diameter", value: 2 * r }, meta(ops, "size it")));
  return id;
}

/** Upstream two_circles: radius `ra` fixed at (10, 10) (`c1`), radius `rb` (`c2`) `x` to its right, kept level. */
function twoCircles(ra: number, x: number, rb: number): PilotCadOps {
  const ops = open();
  circle(ops, [10, 10], ra, true);
  circle(ops, [10 + x, 10], rb, false);
  must(ops.sketch.constraintHorizontalVertical({ points: ["c1.center", "c2.center"], mode: "horizontal" }, meta(ops, "level")));
  return ops;
}

/** Upstream line_and_circle: a fixed line along x from (0, 0) to (40, 0) (`l1`) and a circle of radius 5 (`c1`) at
 *  (20, `y`), kept above the middle of the line by a fixed point below it. */
function lineAndCircle(y: number): PilotCadOps {
  const ops = open();
  must(ops.sketch.line({ points: [[0, 0], [40, 0]], infer: false }, meta(ops, "a rail")));
  must(ops.sketch.constraintFix({ entities: ["l1.start", "l1.end"] }, meta(ops, "hold it")));
  circle(ops, [20, y], 5, false);
  const pt = must(ops.sketch.point({ point: [20, -10] }, meta(ops, "a point below"))).created!.points[0]!;
  must(ops.sketch.constraintFix({ entity: pt }, meta(ops, "hold the point")));
  must(ops.sketch.constraintHorizontalVertical({ points: [pt, "c1.center"], mode: "vertical" }, meta(ops, "the circle above it")));
  return ops;
}

describe("sketch.dimension far (#26202)", () => {
  // Value: protects=both far edges measure the overall extent and drive it, one far edge measures from it to the other's
  // near edge; fails_when=far is ignored (the gap 12 is measured) or the overall drives the wrong centre distance;
  // why_new=far is new; seam=edgeDimension's circles and the planegcs sum (planegcs-edges.ts).
  it("dimensions two circles to their far edges (two_circles_dimension_to_their_far_edges)", () => {
    const ops = twoCircles(5, 20, 3);
    const r = must(ops.sketch.dimension({ entities: ["c1", "c2"], far: ["c1", "c2"] }, meta(ops, "the overall extent")));
    expect(placed(ops, r)).toMatchObject({ kind: "circle_distance", circles: "overall" });
    expect(placed(ops, r).value).toBeCloseTo(28, 9);
    // An overall 30 puts the centres 30 − 5 − 3 = 22 apart.
    must(ops.amend(r.feature, { entities: ["c1", "c2"], far: ["c1", "c2"], value: 30 }, meta(ops, "30 overall")));
    near(ops, "c2.center", [32, 10]);
    // Far edge of the first (x = 5) to the near edge of the second (x = 29): 24; the near edge of the first (x = 15) to
    // the far edge of the second (x = 35): 20.
    for (const [far, want] of [["c1", 24], ["c2", 20]] as const) {
      const d = must(ops.sketch.dimension({ entities: ["c1", "c2"], far: [far], driven: true }, meta(ops, `far ${far}`)));
      expect(Math.abs(placed(ops, d).value - want), far).toBeLessThan(1e-7);
    }
  });

  // Value: protects=the far edge of one circle drives the centre distance; fails_when=the near edges are held instead;
  // why_new=far is new; seam=the far_a sum.
  it("drives the distance from one far edge (a_far_edge_of_one_circle_drives_the_distance_from_the_other)", () => {
    const ops = twoCircles(5, 20, 3);
    const r = must(ops.sketch.dimension({ entities: ["c1", "c2"], far: ["c1"] }, meta(ops, "from the far edge")));
    expect(placed(ops, r)).toMatchObject({ kind: "circle_distance", circles: "far_a", value: 22 });
    must(ops.amend(r.feature, { entities: ["c1", "c2"], far: ["c1"], value: 26 }, meta(ops, "26")));
    near(ops, "c2.center", [34, 10]);
    // The second circle named first: its far edge is `a` in the step.
    const back = twoCircles(5, 20, 3);
    const rb = must(back.sketch.dimension({ entities: ["c2", "c1"], far: ["c1"], value: 26 }, meta(back, "picked the other way")));
    expect(placed(back, rb)).toMatchObject({ kind: "circle_distance", circles: "far_b" });
    near(back, "c2.center", [34, 10]);
  });

  // Value: protects=a line measures to the far edge, drives it on the circle's side, and a line through the circle
  // measures to the far edge too; fails_when=the near gap (10) is measured, or the circle flips below the line;
  // why_new=far is new; seam=the p2l_distance + radius sum.
  it("dimensions a line to a circle's far edge (a_line_and_the_far_side_of_a_circle_dimension_to_its_far_edge)", () => {
    const ops = lineAndCircle(15);
    const r = must(ops.sketch.dimension({ entities: ["l1", "c1"], far: ["c1"] }, meta(ops, "to the far edge")));
    expect(placed(ops, r)).toMatchObject({ kind: "line_circle_distance", far: true, value: 20 });
    must(ops.amend(r.feature, { entities: ["l1", "c1"], far: ["c1"], value: 30 }, meta(ops, "30 to the far edge")));
    near(ops, "c1.center", [20, 25]);
    const cut = lineAndCircle(2);
    const d = must(cut.sketch.dimension({ entities: ["c1", "l1"], far: ["c1"], driven: true }, meta(cut, "through the circle")));
    expect(Math.abs(placed(cut, d).value - 7)).toBeLessThan(1e-7);
  });

  // Value: protects=a slot's caps both to their outer edges give its overall length, one cap to its outer edge measures
  // to the other's inner edge; fails_when=the centre distance (40) is measured; why_new=far is new; seam=slotCaps with
  // far (upstream SlotOverallLength, held here as the overall circle distance).
  it("measures a slot's overall length from its caps' outer edges (slot_caps_to_their_outer_edges_dimension_the_overall_length)", () => {
    const ops = open();
    const sl = must(ops.sketch.slotCenterPoint({ center: [0, 0], end: [20, 0], width: 10 }, meta(ops, "a slot")));
    const curves = sl.created!.curves;
    const [right, left] = [curves[1]!, curves[3]!];
    const d = must(ops.sketch.dimension({ entities: [right, left], far: [right, left], driven: true }, meta(ops, "overall")));
    expect(Math.abs(placed(ops, d).value - 50)).toBeLessThan(1e-6);
    expect(placed(ops, d)).toMatchObject({ kind: "circle_distance", circles: "overall" });
    // The right cap's outer edge (x = 25) to the left cap's inner edge (x = −15): 40.
    const one = must(ops.sketch.dimension({ entities: [right, left], far: [right], driven: true }, meta(ops, "one outer edge")));
    expect(Math.abs(placed(ops, one).value - 40)).toBeLessThan(1e-6);
    // Driving the overall length: the centre distance and both radii add up to 60.
    const drive = must(ops.sketch.dimension({ entities: [right, left], far: [right, left], value: 60 }, meta(ops, "60 overall")));
    expect(placed(ops, drive)).toMatchObject({ kind: "circle_distance", circles: "overall", value: 60 });
    const v = view(ops), cap = (id: string) => v.curves.find((c) => c.id === id) as { center: string; start: string };
    const [a, b] = [cap(right), cap(left)].map((c) => ({ c: pos(ops, c.center), s: pos(ops, c.start) }));
    const len = (p: readonly [number, number], q: readonly [number, number]) => Math.hypot(p[0] - q[0], p[1] - q[1]);
    expect(len(a!.c, b!.c) + len(a!.c, a!.s) + len(b!.c, b!.s)).toBeCloseTo(60, 6);
  });

  // Value: protects=a far dimension undoes in one step and an amend that drops far measures the near edges again;
  // fails_when=undo leaves a helper behind, or the amend keeps the far edge; why_new=far is new; seam=the step's params.
  it("undoes, and an amend without far goes back to the near edges (far_edges_save_reopen_and_undo)", () => {
    const ops = twoCircles(5, 20, 3);
    const before = view(ops).constraints.length;
    const r = must(ops.sketch.dimension({ entities: ["c1", "c2"], far: ["c1", "c2"], value: 30 }, meta(ops, "30 overall")));
    near(ops, "c2.center", [32, 10]);
    // An amend merges its params onto the step's: `far: null` takes far away.
    must(ops.amend(r.feature, { entities: ["c1", "c2"], far: null, value: 14 }, meta(ops, "the near gap")));
    expect(placed(ops, r)).toMatchObject({ kind: "circle_distance", value: 14 });
    expect((placed(ops, r) as { circles?: string }).circles).toBeUndefined();
    near(ops, "c2.center", [32, 10]);
    must(ops.undo(meta(ops, "undo the amend")));
    must(ops.undo(meta(ops, "undo the dimension")));
    expect(view(ops).constraints.length).toBe(before);
    near(ops, "c2.center", [30, 10]);
  });

  // Value: protects=upstream's refusals, in its words, with nothing changed; fails_when=one lands or is worded
  // otherwise; why_new=far is new; seam=farCircles and the far_taken check.
  it("refuses far where it means nothing (far_is_refused_where_it_means_nothing)", () => {
    let ops = twoCircles(5, 20, 3);
    const rev = ops.getState().revision;
    expect(refused(ops.sketch.dimension({ entities: ["c1", "c2"], far: ["c3"] }, meta(ops, "a stray")), "BadParams").what).toContain("not one of the `entities`");
    expect(refused(ops.sketch.dimension({ entities: ["c1", "c2"], far: "c1" as unknown as string[] }, meta(ops, "a string")), "BadParams").what).toContain("/far must be the ids of circles or arcs among `entities`");
    expect(ops.getState().revision).toBe(rev);
    ops = open();
    circle(ops, [20, 15], 5, true);
    const pt = must(ops.sketch.point({ point: [32, 15] }, meta(ops, "a point"))).created!.points[0]!;
    expect(refused(ops.sketch.dimension({ entities: [pt, "c1"], far: ["c1"] }, meta(ops, "from a point")), "BadParams").what).toContain("`far` takes a circle or arc");
    // A line has no far edge, even beside a circle that does.
    ops = lineAndCircle(15);
    expect(refused(ops.sketch.dimension({ entities: ["l1", "c1"], far: ["l1", "c1"] }, meta(ops, "a line")), "BadParams").what).toContain("`far` names `l1`, which is not a circle or arc");
    // One circle inside the other (radii 1 and 10, centres 2 apart): no far edge.
    ops = twoCircles(1, 2, 10);
    for (const far of [["c1"], ["c2"], ["c1", "c2"]]) {
      expect(refused(ops.sketch.dimension({ entities: ["c1", "c2"], far }, meta(ops, "nested")), "BadParams").what).toContain("do not lie one inside the other");
    }
  });
});

describe("the far half of a circle (#26202, cad_geom sketch.rs)", () => {
  // Value: protects=which side of a circle a Dimension click counts as far; fails_when=a click on the side itself, or a
  // hair past it, picks the far edge, or a line through the centre or a degenerate line has a far half;
  // why_new=the click rule is new; seam=farHalfFromLine; no_claim=the tool's click handling (the UI test does that).
  it("from a line along y = -10 is the upper half of the circle at the origin (the_far_half_of_a_circle_from_a_line)", () => {
    const a: [number, number] = [-20, -10], b: [number, number] = [20, -10], o: [number, number] = [0, 0];
    expect(farHalfFromLine(o, 5, a, b, [0, 5])).toBe(true);
    expect(farHalfFromLine(o, 5, a, b, [0, -5])).toBe(false);
    expect(farHalfFromLine(o, 5, a, b, [5, 0])).toBe(false);
    expect(farHalfFromLine(o, 5, a, b, [5, 0.1])).toBe(false);
    expect(farHalfFromLine(o, 5, [-1, 0], [1, 0], [0, 5])).toBe(false);
    expect(farHalfFromLine(o, 5, a, a, [0, 5])).toBe(false);
  });

  // Value: protects=the side is told by the circle's size, not by where the sketch lies; fails_when=round-off at x = 1e6
  // hides a far half 0.0005 off the line; why_new=the round-off allowance is new; seam=onFarHalf.
  it("does not depend on where the sketch is (the_far_half_does_not_depend_on_where_the_sketch_is)", () => {
    for (const x of [0, 1e6]) expect(farHalfFromLine([x, 0.0005], 1, [x - 10, 0], [x + 10, 0], [x, 1.0005]), `${x}`).toBe(true);
  });

  // Value: protects=each circle's far half faces away from the other; fails_when=concentric or nested circles get a far
  // half; why_new=as above; seam=farHalfFromCircle.
  it("from another circle faces away from it (the_far_half_of_a_circle_from_another)", () => {
    const o: [number, number] = [0, 0], p: [number, number] = [20, 0];
    expect(farHalfFromCircle(o, 5, p, 3, [-5, 0])).toBe(true);
    expect(farHalfFromCircle(o, 5, p, 3, [5, 0])).toBe(false);
    expect(farHalfFromCircle(p, 3, o, 5, [23, 0])).toBe(true);
    expect(farHalfFromCircle(o, 5, p, 3, [0, -5])).toBe(false);
    expect(farHalfFromCircle(o, 5, o, 8, [-5, 0])).toBe(false);
    expect(farHalfFromCircle(o, 1, [2, 0], 10, [-1, 0])).toBe(false);
  });

  // Value: protects=a driven far-edge dimension reads a distance once the circles nest; fails_when=it reads -7 (upstream
  // 4bc4242de2); why_new=far_a/far_b are new; seam=circlesMeasured, which measureDimension calls.
  it("reads a distance after the circles nest (a_far_edge_dimension_reads_a_distance_after_the_circles_nest)", () => {
    // Radii 1 and 10: 3 with centres 12 apart, 7 with centres 2 apart, in both orders.
    expect(circlesMeasured("far_a", 12, 1, 10)).toBeCloseTo(3, 9);
    expect(circlesMeasured("far_a", 2, 1, 10)).toBeCloseTo(7, 9);
    expect(circlesMeasured("far_b", 12, 10, 1)).toBeCloseTo(3, 9);
    expect(circlesMeasured("far_b", 2, 10, 1)).toBeCloseTo(7, 9);
  });
});
