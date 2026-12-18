// sketch.dimension's `far` (upstream #26202, 237676043c, 9bfa358fe2, merge 31530cc318): a circle or arc measured to its
// far edge, the side that faces away from the other entity. Each case ports a test of
// crates/engine/tests/unit/cmd/sketch_circle_edge_tests.rs or sketch_constraints_tests.rs at b01cd951, with its oracle
// values, called through PilotCadOps as an agent would; upstream's parameters.change is an amend of the step's value.

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import { farHalfFromCircle, farHalfFromLine } from "../src/sketch/edgeDimension.js";
import { circlesMeasured, type DimensionKind } from "../src/sketch/model.js";
import { sameJson } from "../src/ops/links.js";
import { constraintRowSchema } from "../src/ops/rows.js";
import { validate } from "../src/ops/schema.js";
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
    // An arc and its own end point give the arc's length, which has no far edge.
    ops = open();
    must(ops.sketch.arcCenterPoint({ center: [0, 0], start: [10, 0], end: [0, 10] }, meta(ops, "a quarter arc")));
    expect(refused(ops.sketch.dimension({ entities: ["a1.start", "a1"], far: ["a1"] }, meta(ops, "its length")), "BadParams").what).toContain("`far` takes a circle or arc measured from a point, a line or another circle or arc");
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

/** Upstream two_circles_off_level: radius 5 fixed at (10, 10) (`c1`), radius 3 at (30, 22) (`c2`), its centre held 12
 *  above the first one's. */
function twoCirclesOffLevel(): PilotCadOps {
  const ops = open();
  circle(ops, [10, 10], 5, true);
  circle(ops, [30, 22], 3, false);
  must(ops.sketch.dimension({ entities: ["c1.center", "c2.center"], type: "vertical", value: 12 }, meta(ops, "12 above")));
  return ops;
}

/** Upstream circle_and_free_point: radius 5 fixed at (20, 15) (`c1`) and a free point at `at`, its id returned. */
function circleAndFreePoint(at: [number, number]): { ops: PilotCadOps; pt: string } {
  const ops = open();
  circle(ops, [20, 15], 5, true);
  return { ops, pt: must(ops.sketch.point({ point: at }, meta(ops, "a point"))).created!.points[0]! };
}

/** The radius of circle `id` in the open sketch. */
function radiusOfView(ops: PilotCadOps, id: string): number {
  const c = view(ops).curves.find((x) => x.id === id) as { r?: number } | undefined;
  if (typeof c?.r !== "number") throw new Error(`no radius on ${id}`);
  return c.r;
}

/** What a driven dimension with `params` reads, and what it placed. */
function measured(ops: PilotCadOps, params: Record<string, unknown>): DimensionKind {
  return placed(ops, must(ops.sketch.dimension({ ...params, driven: true } as never, meta(ops, "a reference"))));
}

describe("sketch.dimension to a circle's edge along x or y (082ddf5740, e0e562c8c2, 3680647ea1, 3cf72dd8a1)", () => {
  // Value: protects=the text of a dimension between circles chooses aligned, horizontal or vertical as for two points,
  // and a horizontal one drives along x only; fails_when=the text is ignored, the axis rule is the older one (text at
  // (40, 40) stays aligned), or the drive moves c2 off its height; why_new=the axis is new; seam=circlesAxis, linearAxis
  // and the planegcs separation along x (planegcs-edges.ts).
  it("chooses aligned, horizontal or vertical by the text (the_text_of_a_dimension_between_circles_chooses_aligned_horizontal_or_vertical)", () => {
    const aligned = Math.hypot(20, 12) - 8;
    for (const [at, axis, want] of [[[14, 26], undefined, aligned], [[40, 40], "horizontal", 12], [[50, 20], "vertical", 4], [[0, -2], "horizontal", 12]] as const) {
      const k = measured(twoCirclesOffLevel(), { entities: ["c1", "c2"], text_at: at });
      expect(k.value, `${at}`).toBeCloseTo(want, 5);
      expect((k as { axis?: string }).axis, `${at}`).toBe(axis);
    }
    // Driving along x, a gap of 10 moves the second circle along x only.
    const ops = twoCirclesOffLevel();
    const r = must(ops.sketch.dimension({ entities: ["c1", "c2"], text_at: [40, 40] }, meta(ops, "along x")));
    must(ops.amend(r.feature, { value: 10 }, meta(ops, "10")));
    near(ops, "c2.center", [28, 22], 1e-6);
  });

  // Value: protects=type and orientation pick the axis wherever the text is, aligned forcing the distance between the
  // centres; far edges along x; fails_when=orientation aligned follows the text (c7ffca3d2a) or far ignores the axis;
  // why_new=as above; seam=dimensionType and edgeDimension.
  it("takes horizontal or vertical by type (a_dimension_between_circles_takes_horizontal_or_vertical_by_type)", () => {
    const ops = twoCirclesOffLevel();
    for (const [p, axis, want] of [
      [{ type: "horizontal" }, "horizontal", 12],
      [{ type: "distance_y", text_at: [40, 40] }, "vertical", 4],
      [{ orientation: "horizontal", text_at: [50, 20] }, "horizontal", 12],
      [{ orientation: "aligned", text_at: [40, 40] }, undefined, Math.hypot(20, 12) - 8],
    ] as const) {
      const k = measured(ops, { ...p, entities: ["c1", "c2"] });
      expect(k.value, JSON.stringify(p)).toBeCloseTo(want, 5);
      expect((k as { axis?: string }).axis, JSON.stringify(p)).toBe(axis);
    }
    const k = measured(ops, { entities: ["c1", "c2"], far: ["c1", "c2"], text_at: [40, 40] });
    expect(k).toMatchObject({ kind: "circle_distance", circles: "overall", axis: "horizontal" });
    expect(k.value).toBeCloseTo(28, 7);
  });

  // Value: protects=a horizontal dimension between circles drives along x and undoes in one step; fails_when=the
  // separation is aligned, or undo leaves the centre moved; why_new=as above; seam=edgeSumPrims along an axis.
  it("drives along x and undoes (a_horizontal_dimension_between_circles_saves_reopens_and_undoes)", () => {
    const ops = twoCirclesOffLevel();
    const before = view(ops).constraints.length;
    must(ops.sketch.dimension({ entities: ["c1", "c2"], type: "horizontal", value: 10 }, meta(ops, "10 along x")));
    near(ops, "c2.center", [28, 22], 1e-6);
    must(ops.undo(meta(ops, "undo")));
    expect(view(ops).constraints.length).toBe(before);
    near(ops, "c2.center", [30, 22]);
  });

  // Value: protects=a slot's caps along x measure their centres, both far edges along y the overall reach; fails_when=
  // the caps rule is aligned only; why_new=as above; seam=edgeDimension's caps.
  it("measures a slot's caps along x or y (a_slots_caps_dimension_along_x_or_y)", () => {
    const ops = open();
    const curves = must(ops.sketch.slotCenterPoint({ center: [0, 0], end: [16, 12], width: 10 }, meta(ops, "a slot"))).created!.curves;
    const [right, left] = [curves[1]!, curves[3]!];
    const x = measured(ops, { entities: [right, left], type: "horizontal" });
    expect(x.kind).toBe("distance_x");
    expect(x.value).toBeCloseTo(32, 7);
    const y = measured(ops, { entities: [right, left], far: [right, left], type: "vertical" });
    expect(y).toMatchObject({ kind: "circle_distance", circles: "overall", axis: "vertical" });
    expect(y.value).toBeCloseTo(34, 7);
  });

  // Value: protects=a far edge inside the other circle's reach along the axis is refused by type and stays aligned by
  // the text; fails_when=it measures a negative or meaningless gap; why_new=e0e562c8c2; seam=edgeDimension.
  it("keeps a far edge inside the other's reach along an axis aligned (a_far_edge_inside_the_other_circles_reach_along_an_axis_stays_aligned)", () => {
    const ops = open();
    circle(ops, [10, 10], 10, true);
    circle(ops, [12, 40], 1, false);
    expect(refused(ops.sketch.dimension({ entities: ["c1", "c2"], far: ["c2"], type: "horizontal", driven: true }, meta(ops, "along x")), "BadParams").what).toContain("along the dimension");
    const k = measured(ops, { entities: ["c1", "c2"], far: ["c2"], text_at: [13, 60] });
    expect(k.value).toBeCloseTo(Math.hypot(2, 30) - 10 + 1, 5);
    expect((k as { axis?: string }).axis).toBeUndefined();
  });

  // Value: protects=near edges that would cross along the axis keep the aligned gap by the text, and an explicit
  // horizontal measures the overlap; fails_when=the text turns the gap into an overlap; why_new=e0e562c8c2.
  it("keeps near edges that overlap along an axis aligned unless asked (near_edges_that_overlap_along_an_axis_stay_aligned_unless_asked)", () => {
    const ops = open();
    circle(ops, [0, 0], 5, true);
    circle(ops, [4, 20], 3, false);
    const k = measured(ops, { entities: ["c1", "c2"], text_at: [6, 32] });
    expect(k.value).toBeCloseTo(Math.hypot(4, 20) - 8, 5);
    expect(k).not.toHaveProperty("axis");
    expect(k).not.toHaveProperty("circles");
    const h = measured(ops, { entities: ["c1", "c2"], type: "horizontal" });
    expect(h).toMatchObject({ circles: "crossing", axis: "horizontal" });
    expect(h.value).toBeCloseTo(4, 5);
  });

  // Value: protects=a point measures to either edge, aligned or along x or y by type or text, in either pick order;
  // fails_when=far from a point is refused, or an axis is ignored; why_new=3680647ea1; seam=edgeDimension's point arm.
  it("measures a point to either edge, aligned or along an axis (a_point_dimensions_to_either_edge_of_a_circle_aligned_or_along_an_axis)", () => {
    const { ops, pt } = circleAndFreePoint([32, 24]);
    for (const [p, far, axis, want] of [
      [{}, false, undefined, 10],
      [{ far: ["c1"] }, true, undefined, 20],
      [{ type: "horizontal" }, false, "horizontal", 7],
      [{ type: "horizontal", far: ["c1"] }, true, "horizontal", 17],
      [{ orientation: "vertical" }, false, "vertical", 4],
      [{ type: "distance_y", far: ["c1"] }, true, "vertical", 14],
      [{ text_at: [20, 30] }, false, undefined, 10],
      [{ text_at: [36, 40] }, false, "horizontal", 7],
      [{ text_at: [50, 24], far: ["c1"] }, true, "vertical", 14],
      [{ text_at: [36, 40], orientation: "aligned" }, false, undefined, 10],
    ] as const) {
      for (const entities of [[pt, "c1"], ["c1", pt]]) {
        const k = measured(ops, { ...p, entities }) as { value: number; far?: boolean; axis?: string };
        expect(k.value, `${JSON.stringify(p)} ${entities}`).toBeCloseTo(want, 5);
        expect([k.far ?? false, k.axis], `${JSON.stringify(p)} ${entities}`).toEqual([far, axis]);
      }
    }
  });

  // Value: protects=a horizontal distance to a far edge drives the point along x only, follows an amend and undoes;
  // fails_when=the sum is wrong (the point lands elsewhere) or moves off its height; why_new=3680647ea1;
  // seam=edgeSumPrims for a point (planegcs-edges.ts).
  it("drives a horizontal distance to a far edge (a_horizontal_distance_to_a_circles_far_edge_drives_saves_reopens_and_undoes)", () => {
    const { ops, pt } = circleAndFreePoint([32, 24]);
    const before = view(ops).constraints.length;
    const r = must(ops.sketch.dimension({ entities: [pt, "c1"], far: ["c1"], type: "horizontal", value: 30 }, meta(ops, "30 from the far edge")));
    near(ops, pt, [45, 24], 1e-6);
    must(ops.amend(r.feature, { value: 20 }, meta(ops, "20")));
    near(ops, pt, [35, 24], 1e-6);
    must(ops.undo(meta(ops, "undo the amend")));
    must(ops.undo(meta(ops, "undo the dimension")));
    expect(view(ops).constraints.length).toBe(before);
    near(ops, pt, [32, 24]);
  });

  // Value: protects=a point over the circle along x reads its extreme points, a point inside reads the far edge across
  // the centre, an arc its whole circle; why_new=3680647ea1; seam=edgeDimension's point arm.
  it("measures a point over or inside a circle to the edge named (a_point_over_or_inside_a_circle_dimensions_to_the_edge_named)", () => {
    const { ops, pt } = circleAndFreePoint([23, 40]);
    for (const place of [{ type: "horizontal" }, { text_at: [22, 60] }]) {
      for (const [far, want] of [[[], 2], [["c1"], 8]] as const) {
        expect(measured(ops, { ...place, entities: [pt, "c1"], far }).value, `${JSON.stringify(place)} ${far}`).toBeCloseTo(want, 5);
      }
    }
    const inside = circleAndFreePoint([22, 15]);
    expect(measured(inside.ops, { entities: [inside.pt, "c1"], far: ["c1"] }).value).toBeCloseTo(7, 5);
    const arc = open();
    must(arc.sketch.arcCenterPoint({ center: [0, 0], start: [10, 0], end: [0, 10] }, meta(arc, "a quarter arc")));
    const q = must(arc.sketch.point({ point: [20, 30] }, meta(arc, "a point"))).created!.points[0]!;
    expect(measured(arc, { entities: [q, "a1"], far: ["a1"], type: "horizontal" }).value).toBeCloseTo(30, 5);
  });

  // Value: protects=a reference whose point crossed the edge holds the point where it is once it drives; fails_when=
  // toggle_driven keeps the stale outside side and pushes the point back out to 7 from the centre (or fails to solve);
  // why_new=3cf72dd8a1; seam=settlePointSide in toggle_driven.
  it("drives a reference whose point crossed the edge where it is (a_reference_distance_whose_point_crossed_the_edge_drives_it_where_it_is)", () => {
    const { ops, pt } = circleAndFreePoint([32, 15]);
    must(ops.sketch.constraintHorizontalVertical({ points: ["c1.center", pt], mode: "horizontal" }, meta(ops, "level")));
    const r = must(ops.sketch.dimension({ entities: [pt, "c1"], driven: true }, meta(ops, "a reference")));
    const id = r.created!.dimensions.at(-1)!;
    must(ops.sketch.move({ entities: [pt], translate: [-9, 0] }, meta(ops, "move it inside")));
    near(ops, pt, [23, 15], 1e-6);
    must(ops.sketch.toggleDriven({ constraint: id, driven: false }, meta(ops, "drive it")));
    near(ops, pt, [23, 15], 1e-6);
    const k = view(ops).constraints.find((c) => c.id === id)!.kind as { value: number; inside?: boolean };
    expect(k.inside).toBe(true);
    expect(k.value).toBeCloseTo(2, 6);
  });

  // Value: protects=two circles whose centres line up across the axis open the right way along it: a nested gap along x
  // shrinks as the centres move apart, so 1 puts the second centre at x = 1, past the first, started level or 0.5 along
  // (upstream bdc855078f, circle_edge_tests.rs); fails_when=the separation's sign is taken the other way and the centre
  // lands at x = −1, or the solve fails at the level start; why_new=bdc855078f; seam=planegcs-edges.ts separation.
  it("opens nested circles along x the right way (crossing_or_nested_circles_along_an_axis_open_the_right_way)", () => {
    for (const start of [0, 0.5]) {
      const ops = open();
      circle(ops, [0, 0], 5, true);
      circle(ops, [start, 12], 3, false);
      must(ops.sketch.dimension({ entities: ["c1.center", "c2.center"], type: "vertical", value: 12 }, meta(ops, "12 above")));
      const r = must(ops.sketch.dimension({ entities: ["c1", "c2"], type: "horizontal" }, meta(ops, "nested along x")));
      expect(placed(ops, r), `${start}`).toMatchObject({ circles: "nested", axis: "horizontal" });
      expect(placed(ops, r).value, `${start}`).toBeCloseTo(2 - start, 9);
      must(ops.amend(r.feature, { value: 1 }, meta(ops, "1")));
      near(ops, "c2.center", [1, 12], 1e-7);
    }
  });

  // Value: protects=with both centres fixed and lined up across the axis, a dimension along x changes the free radius
  // (upstream a_dimension_along_x_between_fixed_centres_changes_the_free_radius, bdc855078f); fails_when=the solve
  // cannot move anything and refuses; why_new=bdc855078f; seam=planegcs-edges.ts.
  it("changes the free radius between fixed centres (a_dimension_along_x_between_fixed_centres_changes_the_free_radius)", () => {
    const ops = open();
    circle(ops, [0, 0], 5, true);
    must(ops.sketch.circleCenter({ center: [0, 12], radius: 3 }, meta(ops, "a free circle")));
    must(ops.sketch.constraintFix({ entity: "c2.center" }, meta(ops, "hold its centre")));
    const r = must(ops.sketch.dimension({ entities: ["c1", "c2"], type: "horizontal", value: 2 }, meta(ops, "nested 2 along x")));
    expect(placed(ops, r)).toMatchObject({ circles: "nested", axis: "horizontal" });
    must(ops.amend(r.feature, { value: 1 }, meta(ops, "1")));
    near(ops, "c2.center", [0, 12], 1e-9);
    expect(radiusOfView(ops, "c2")).toBeCloseTo(4, 7);
  });

  // Value: protects=a horizontal dimension to a circle turns with a rotation: vertical at a quarter turn, horizontal at a
  // half, gone otherwise, and nothing moves from where the turn puts it; fails_when=the axis stays and the solve pulls
  // the turned geometry back; why_new=3680647ea1; seam=transform.ts turnAxisConstraints.
  it("turns with a rotation (move_rotation_turns_horizontal_dimensions_to_circles)", () => {
    for (const [angle, turned] of [[90, "vertical"], [180, "horizontal"], [30, null]] as const) {
      const ops = open();
      must(ops.sketch.circleCenter({ center: [0, 0], radius: 5 }, meta(ops, "a circle")));
      must(ops.sketch.circleCenter({ center: [20, 12], radius: 3 }, meta(ops, "another")));
      const pt = must(ops.sketch.point({ point: [30, 8] }, meta(ops, "a point"))).created!.points[0]!;
      must(ops.sketch.dimension({ entities: ["c1", "c2"], type: "horizontal" }, meta(ops, "between the circles")));
      must(ops.sketch.dimension({ entities: [pt, "c1"], far: ["c1"], type: "horizontal" }, meta(ops, "from the point")));
      must(ops.sketch.move({ entities: ["c1", "c2", pt], angle, center: [0, 0] }, meta(ops, `turn ${angle}`)));
      const [s, c] = [Math.sin((angle * Math.PI) / 180), Math.cos((angle * Math.PI) / 180)];
      for (const [id, x, y] of [["c1.center", 0, 0], ["c2.center", 20, 12], [pt, 30, 8]] as const) near(ops, id, [x * c - y * s, x * s + y * c], 1e-6);
      const axes = view(ops).constraints.flatMap((k) => (k.kind.kind === "circle_distance" || (k.kind.kind === "point_circle_distance" && k.kind.far) ? [k.kind.axis] : []));
      expect(axes, `${angle}`).toEqual(turned ? [turned, turned] : []);
    }
  });
});

describe("sketch.dimension far names a body's round edge as entities does (03376f9a2a, c48b7e39b7)", () => {
  /** The projected curves of the open sketch: one per model edge projected. */
  const linked = (ops: PilotCadOps) => view(ops).curves.filter((c) => (c as { link?: string }).link !== undefined);

  /** Upstream's setup: a circle of radius 5 about (20, 15) extruded 10, and a sketch on XY with a free point at the
   *  origin's place (0, 0); the rim, the extrusion's top edge, named by its step and role as NuoCAD names model edges. */
  function rimAndPoint() {
    const ops = open();
    must(ops.sketch.circleCenter({ center: [20, 15], radius: 5 }, meta(ops, "a circle")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const extrude = must(ops.solid.extrude({ distance: 10 }, meta(ops, "a disc")));
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    const pt = must(ops.sketch.point({ point: [0, 0], connect: false }, meta(ops, "a point"))).created!.points[0]!;
    return { ops, pt, rim: { edge: { step: extrude.feature, role: "side:c1|top" } }, bottom: { edge: { step: extrude.feature, role: "side:c1|bottom" } } };
  }

  // Value: protects=a model edge in `far` names the entity it is in `entities` (by its place there), in either order and
  // aligned or along x, projected once; fails_when=far with an object is refused as malformed, maps to the wrong entity,
  // or projects the edge twice; why_new=03376f9a2a; seam=links.ts farAsEntities in projectOperands and namedOperands.
  it("measures to the rim's far edge (far_names_a_bodys_round_edge_as_entities_does)", () => {
    const { ops, pt, rim, bottom } = rimAndPoint();
    const before = view(ops).constraints.length;
    // 25 from the point to the centre: 20 to the near edge, 30 to the far one, 25 to its rightmost point.
    for (const [far, type, want] of [[[], "auto", 20], [[rim], "auto", 30], [[rim], "horizontal", 25]] as const) {
      for (const entities of [[pt, rim], [rim, pt]]) {
        const r = must(ops.sketch.dimension({ entities, far: [...far], type } as never, meta(ops, "to the rim")));
        expect(placed(ops, r).value, `${JSON.stringify(far)} ${type}`).toBeCloseTo(want, 6);
        expect(linked(ops), `${JSON.stringify(far)} ${type}`).toHaveLength(1);
        must(ops.undo(meta(ops, "undo")));
        expect(view(ops).constraints.length).toBe(before);
        expect(linked(ops)).toHaveLength(0);
      }
    }
    expect(refused(ops.sketch.dimension({ entities: [pt, rim], far: [bottom] }, meta(ops, "another edge")), "BadParams").what).toContain("`far` names an object, which is not one of the `entities`");
    expect(refused(ops.sketch.dimension({ entities: [pt, "x"], far: [rim] }, meta(ops, "no edge in entities")), "BadParams").what).toContain("`far` names an object, which is not one of the `entities`");
    expect(view(ops).constraints.length).toBe(before);
  });

  // Value: protects=the step records `far` as it records the entity, and an amend of the body moves the rim and the far
  // edge with it on replay; fails_when=the recorded far keeps a form the entity no longer has, or replay drops it;
  // why_new=as above; seam=cadops namedOperands, replay.
  it("records far as the entity and follows an amend of the body", () => {
    const { ops, pt, rim } = rimAndPoint();
    const r = must(ops.sketch.dimension({ entities: [pt, rim], far: [rim], value: 40 }, meta(ops, "40 from the far edge")));
    const step = ops.entries().map(({ entry }) => entry as { params?: Record<string, unknown> }).find((e) => sameJson(e.params?.["far"], [rim]));
    expect(step?.params?.["entities"]).toEqual([pt, rim]);
    // The point lies 40 − 5 = 35 from the centre.
    const v = view(ops), c = v.points.find((q) => q.id === pt)!.pos;
    expect(Math.hypot(c[0] - 20, c[1] - 15)).toBeCloseTo(35, 6);
    must(ops.amend(r.feature, { value: 30 }, meta(ops, "30")));
    const after = view(ops).points.find((q) => q.id === pt)!.pos;
    expect(Math.hypot(after[0] - 20, after[1] - 15)).toBeCloseTo(25, 6);
  });

  // Value: protects=a reference asked for with if_redundant keeps a far model edge (c48b7e39b7); fails_when=the driven
  // retry drops `far` and measures the near edge (20); why_new=c48b7e39b7; seam=replay's if_redundant retry, which
  // projects the operands again.
  it("keeps the far edge when if_redundant makes it a reference", () => {
    const { ops, pt, rim } = rimAndPoint();
    must(ops.sketch.constraintCoincident({ a: pt, b: "origin" }, meta(ops, "at the origin")));
    const r = must(ops.sketch.dimension({ entities: [pt, rim], far: [rim], if_redundant: "driven" }, meta(ops, "the far edge")));
    const id = r.created!.dimensions.at(-1)!;
    const c = view(ops).constraints.find((k) => k.id === id)!;
    expect(c.driven).toBe(true);
    expect(c.kind).toMatchObject({ kind: "point_circle_distance", far: true });
    expect(c.kind.kind === "point_circle_distance" && c.kind.value).toBeCloseTo(30, 6);
  });
});

describe("sketch.inspect rows of edge dimensions", () => {
  // Value: protects=the published row schema describes what a far or along-axis dimension's row carries (`circles`
  // overall, far_a or far_b, `far`, `axis`), so an agent reading the catalogue learns them and a row matches it;
  // fails_when=the schema still lists only crossing and nested, or has no `far` or `axis`; seam=rows.ts
  // constraintRowSchema.
  it("match the published row schema", () => {
    const ops = twoCircles(5, 30, 3);
    must(ops.sketch.dimension({ entities: ["c1", "c2"], far: ["c1", "c2"], driven: true }, meta(ops, "overall")));
    must(ops.sketch.dimension({ entities: ["c1", "c2"], far: ["c2"], driven: true }, meta(ops, "far b")));
    must(ops.sketch.point({ point: [10, 30], connect: false }, meta(ops, "a point")));
    must(ops.sketch.dimension({ entities: ["p1", "c2"], type: "horizontal", far: ["c2"], driven: true }, meta(ops, "along x")));
    const rows = must(ops.sketch.inspect({})).constraints as unknown as Record<string, unknown>[];
    const edge = rows.filter((r) => r["far"] !== undefined || r["axis"] !== undefined || r["circles"] !== undefined);
    expect(edge.map((r) => [r["type"], r["circles"], r["far"], r["axis"]])).toEqual([
      ["circle_distance", "overall", undefined, undefined],
      ["circle_distance", "far_b", undefined, undefined],
      ["point_circle_distance", undefined, true, "horizontal"],
    ]);
    for (const r of rows) expect(validate("sketch.inspect", constraintRowSchema, r), JSON.stringify(r)).toBeNull();
  });
});
