// Four fixes to upstream's own Levenberg-Marquardt solver since the pin (solidcraft 578451de), pinned as behaviours of
// NuoCAD's planegcs solve: each upstream test's sketch, built with the commands an agent sends, and its expectation.

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import { kernel, meta, must, solver } from "./support.js";

function open(): PilotCadOps {
  const ops = new PilotCadOps(kernel, solver);
  must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
  return ops;
}
const view = (ops: PilotCadOps) => ops.sketches().at(-1)!;
const at = (ops: PilotCadOps, id: string) => view(ops).points.find((p) => p.id === id)!.pos;
const own = (ops: PilotCadOps, curve: string, role: "start" | "end" | "center") => (view(ops).curves.find((c) => c.id === curve) as unknown as Record<string, string>)[role]!;

describe("planegcs against upstream's solver fixes since the pin", () => {
  // Value: protects=a circle tangent to both lines of an angle stays inside it when a length dimension moves the
  // angle's far corner (upstream 0f5a5e22d, #18364/#18631, line_circle_tests.rs
  // adding_a_length_dimension_keeps_a_tangent_circle_inside_the_angle); fails_when=the circle jumps to the other side
  // of the diagonal; why_new=the upstream fix; seam=the dimension edit's solve.
  it("keeps a circle tangent to two lines inside the angle when a dimension is added (#18631)", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [0, 200], [35, 200], [71.24, 0]], closed: true, infer: false, connect: false }, meta(ops, "a tapered outline")));
    const bl = own(ops, "l1", "start"), tl = own(ops, "l1", "end"), tm = own(ops, "l2", "end"), br = own(ops, "l3", "end");
    must(ops.sketch.constraintFix({ entity: bl }, meta(ops, "hold the bottom left")));
    must(ops.sketch.constraintHorizontalVertical({ points: [bl, tl], mode: "vertical" }, meta(ops, "left plumb")));
    must(ops.sketch.constraintHorizontalVertical({ points: [tl, tm], mode: "horizontal" }, meta(ops, "top level")));
    must(ops.sketch.constraintHorizontalVertical({ points: [bl, br], mode: "horizontal" }, meta(ops, "bottom level")));
    must(ops.sketch.dimension({ entities: [bl, tl], type: "distance", value: 200 }, meta(ops, "height")));
    must(ops.sketch.circleCenter({ center: [59.27, 10], radius: 10, connect: false }, meta(ops, "a circle in the corner")));
    must(ops.sketch.dimension({ entities: ["c1"], type: "radius", value: 10 }, meta(ops, "its radius")));
    must(ops.sketch.constraintTangent({ a: "l4", b: "c1" }, meta(ops, "tangent to the bottom")));
    must(ops.sketch.constraintTangent({ a: "l3", b: "c1" }, meta(ops, "tangent to the diagonal")));
    expect(at(ops, own(ops, "c1", "center"))[0]).toBeLessThan(71.24);
    must(ops.sketch.dimension({ entities: [bl, br], type: "distance", value: 60 }, meta(ops, "the bottom edge 60")));
    expect(at(ops, br)[0]).toBeCloseTo(60, 6);
    expect(at(ops, own(ops, "c1", "center"))[0], "the circle jumped outside the angle").toBeLessThan(60);
  });

  // Value: protects=the mirror axis stays put when mirrored geometry is dimensioned (upstream 2f2cf36d3, #17852/#18189,
  // tests.rs mirror_axis_does_not_drift_when_dimensioning_mirrored_geometry); fails_when=the axis's ends move;
  // why_new=the upstream fix; seam=the dimension edit's solve.
  it("keeps the mirror axis from drifting when mirrored geometry is dimensioned (#18189)", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[50, 0], [50, 100]], infer: false, connect: false }, meta(ops, "the axis")));
    const p = must(ops.sketch.point({ point: [25, 25] }, meta(ops, "p"))).created!.points[0]!;
    const q = must(ops.sketch.point({ point: [75, 25] }, meta(ops, "q"))).created!.points[0]!;
    must(ops.sketch.constraintSymmetry({ a: p, b: q, line: "l1" }, meta(ops, "q mirrors p")));
    must(ops.sketch.constraintHorizontalVertical({ line: "l1", mode: "vertical" }, meta(ops, "the axis plumb")));
    must(ops.sketch.dimension({ entities: [p, "l1"], value: 25 }, meta(ops, "p 25 from the axis")));
    const before = [at(ops, own(ops, "l1", "start")), at(ops, own(ops, "l1", "end"))];
    const t = must(ops.sketch.point({ point: [50, 100], connect: false }, meta(ops, "a corner point T, not tied to the axis"))).created!.points[0]!;
    must(ops.sketch.dimension({ entities: [p, t], type: "distance", value: 10 }, meta(ops, "p 10 from T")));
    const after = [at(ops, own(ops, "l1", "start")), at(ops, own(ops, "l1", "end"))];
    for (const i of [0, 1]) expect(Math.hypot(after[i]![0] - before[i]![0], after[i]![1] - before[i]![1]), "the axis moved").toBeLessThan(1e-6);
  });

  // Value: protects=a distance between two points held plumb or level, driven to zero and back, keeps the free point on
  // the side it was drawn on (upstream 8265105ba #18034, continuation_tests.rs
  // an_aligned_point_distance_edited_through_zero_keeps_its_side); and a horizontal distance between two free points
  // driven to zero and back keeps its sides, both ends sharing the change (3f1b48944 #18077, parameters_tests.rs
  // a_dimension_between_two_free_points_driven_to_zero_and_back_keeps_its_sides); fails_when=the point or the line is
  // mirrored; why_new=the upstream fixes; seam=an amend replays from the drawing, and the solve's minimal move.
  it("keeps a distance's side through zero and back (#18034, #18077)", () => {
    for (const vertical of [true, false]) {
      const ops = open();
      const pt = must(ops.sketch.point({ point: vertical ? [10, -5] : [5, 10] }, meta(ops, "p"))).created!.points[0]!;
      const o = must(ops.sketch.point({ point: vertical ? [10, 0] : [10, 10] }, meta(ops, "o"))).created!.points[0]!;
      must(ops.sketch.constraintFix({ entity: o }, meta(ops, "hold o")));
      must(ops.sketch.constraintHorizontalVertical({ points: [o, pt], mode: vertical ? "vertical" : "horizontal" }, meta(ops, "aligned")));
      const d = must(ops.sketch.dimension({ entities: [o, pt], type: "distance", value: 5 }, meta(ops, "5 apart")));
      for (const [value, want] of [[0, at(ops, o)], [5, vertical ? [10, -5] : [5, 10]]] as const) {
        must(ops.amend(d.feature, { value }, meta(ops, `${value} apart`)));
        const got = at(ops, pt);
        expect(Math.hypot(got[0] - want[0], got[1] - want[1]), `${vertical} ${value}: ${got}`).toBeLessThan(1e-6);
      }
    }
    const ops = open();
    must(ops.sketch.line({ points: [[20, 5], [10, 0]], infer: false, connect: false }, meta(ops, "a line drawn leftwards")));
    const s = own(ops, "l1", "start"), e = own(ops, "l1", "end");
    const d = must(ops.sketch.dimension({ entities: [s, e], type: "horizontal", value: 10 }, meta(ops, "its width")));
    // Upstream's LM shares the change between both ends equally ((18, 12) at 6); planegcs's DogLeg splits it unevenly
    // (about 3.08 and 0.92), a difference in what each solver moves least, not in the sides this pins: the start stays
    // right of the end, at 0 they are level, and every amend replays from the drawing, so 10 is the drawing again.
    for (const value of [6, 0, 10, 0, 4]) {
      must(ops.amend(d.feature, { value }, meta(ops, `width ${value}`)));
      expect(at(ops, s)[0] - at(ops, e)[0], `width ${value}`).toBeCloseTo(value, 6);
      if (value === 10) expect([at(ops, s), at(ops, e)]).toEqual([[20, 5], [10, 0]]);
    }
    expect(ops.getState().steps.every((x) => x.status === "ok")).toBe(true);
  });

  // Value: protects=a point hung off a line that can still move is not reported determined when a distance dimension
  // holding the line is at its longest (square to the line), and the degrees of freedom match the slanted case
  // (upstream 91005b0bf #17842, tests.rs a_distance_at_its_longest_leaves_what_hangs_off_it_free); fails_when=the point
  // reads as fixed or the count differs; why_new=the upstream fix; seam=sketch.inspect's determination (planegcs, by
  // holding each point).
  it("does not report a point fixed when a distance dimension is at its longest (#17842)", () => {
    const build = (q: [number, number]) => {
      const ops = open();
      must(ops.sketch.line({ points: [[q[0], -5], [q[0], 5]], infer: false, connect: false }, meta(ops, "r")));
      const qp = must(ops.sketch.point({ point: q }, meta(ops, "q"))).created!.points[0]!;
      must(ops.sketch.line({ points: [[0, 0], [20, 0]], infer: false }, meta(ops, "h, from the origin")));
      const t = must(ops.sketch.point({ point: [q[0] + 4, 0] }, meta(ops, "t"))).created!.points[0]!;
      must(ops.sketch.constraintHorizontalVertical({ line: "l2", mode: "horizontal" }, meta(ops, "h level")));
      must(ops.sketch.constraintHorizontalVertical({ line: "l1", mode: "vertical" }, meta(ops, "r plumb")));
      must(ops.sketch.constraintCoincident({ a: qp, b: "l1" }, meta(ops, "q on r")));
      must(ops.sketch.dimension({ entities: ["origin", qp], type: "distance", value: 10 }, meta(ops, "q 10 from the origin")));
      must(ops.sketch.constraintCoincident({ a: t, b: "l2" }, meta(ops, "t on h")));
      must(ops.sketch.dimension({ entities: [t, "l1"], value: 4 }, meta(ops, "t 4 from r")));
      return { si: must(ops.sketch.inspect({})), t };
    };
    const level = build([10, 0]), slanted = build([8, 6]);
    expect([level.si.status, slanted.si.status]).toEqual(["solved", "solved"]);
    expect(level.si.dof).toBe(slanted.si.dof);
    expect(slanted.si.points.find((p) => p.id === slanted.t)!.fully_constrained).toBe(false);
    expect(level.si.points.find((p) => p.id === level.t)!.fully_constrained, "the point follows the line, which can move in").toBe(false);
  });
});

describe("the solver tries harder before it refuses (FreeCAD's fallback)", () => {
  // Value: protects=a valid edit DogLeg alone gives up on lands through Levenberg-Marquardt or BFGS, the answer checked by
  // DogLeg, and a real conflict is still refused; fails_when=the fallback is dropped or capped away (the 355 mm side is
  // refused as over-constraining the sketch, as it was with the fallback switched off), or its least-squares answer is
  // taken unchecked (the 100 mm side that contradicts Equal lands); why_new=no test needed the fallback before (a fuzz of
  // 2,356 edits on redundantly constrained polygons found three that only it lands; this is one); seam=none (sketch.dimension
  // through PilotCadOps); no_claim=which of the two algorithms answers, or the exact pose.
  it("lands a large dimension change on a constrained triangle that DogLeg alone refuses", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[37, 10], [-26, 25], [-7, -29]], closed: true, infer: false }, meta(ops, "a triangle")));
    must(ops.sketch.dimension({ entities: ["l1", "l3"], type: "angle", value: 61 }, meta(ops, "61 degrees between two sides")));
    must(ops.sketch.constraintEqual({ a: "l2", b: "l3" }, meta(ops, "two sides equal")));
    must(ops.sketch.dimension({ entities: ["l3"], value: 355 }, meta(ops, "one equal side from about 60 to 355 mm")));
    const side = (id: string) => {
      const c = view(ops).curves.find((x) => x.id === id) as unknown as { start: string; end: string };
      const [s, e] = [at(ops, c.start), at(ops, c.end)];
      return { len: Math.sqrt((e[0] - s[0]) ** 2 + (e[1] - s[1]) ** 2), dir: Math.atan2(e[1] - s[1], e[0] - s[0]) };
    };
    expect(side("l3").len).toBeCloseTo(355, 6);
    expect(side("l2").len).toBeCloseTo(355, 6);
    const angle = ((Math.abs(side("l1").dir - side("l3").dir) * 180) / Math.PI) % 180;
    expect(Math.min(angle, 180 - angle)).toBeCloseTo(61, 6);
    // A side that contradicts Equal is still refused, and changes nothing.
    const rev = ops.getState().revision;
    expect(ops.sketch.dimension({ entities: ["l2"], value: 100 }, meta(ops, "the other equal side at 100 mm")).ok).toBe(false);
    expect(ops.getState().revision).toBe(rev);
  });
});
