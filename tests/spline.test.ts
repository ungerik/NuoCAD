// Splines in the sketcher, ported from solidcraft's crates/engine/src/cmd/sketch_create.rs (spline, spline_fit,
// spline_cv3) and crates/sketch/src/model.rs (CurveKind::Spline), called through PilotCadOps as an agent would. Expected
// areas are worked out apart from the code under test (a natural or cyclic cubic solved with numpy, Gauss–Legendre
// areas; the cubic Bézier square in closed form), and upstream's tests give the shapes: ellipse_splines_conic and
// circles_arcs_and_splines_trim_along_a_path (sketch_modify_tests.rs), drawing_commands_return_the_ids_they_create
// (sketch_ids_tests.rs). What NuoCAD refuses on a spline (its curve in a constraint, Trim, Break and Extend of it) is
// pinned here too.

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import { DocumentLog } from "../src/log/document.js";
import { Replayer } from "../src/ops/replay.js";
import { splineAt } from "./curve-eval.js";
import { SPLINE_UNCUT } from "../src/sketch/modify.js";
import { addCircle, addLine, addPoint, addSpline, emptySketch, type SketchSpline } from "../src/sketch/model.js";
import { findProfiles } from "../src/sketch/profiles.js";
import { freeSelfCrossings } from "../src/sketch/profiles-freeform.js";
import { splinePieces } from "../src/sketch/spline.js";
import { expectClose, kernel, meta, must, refused, solver } from "./support.js";

function open(): PilotCadOps {
  const ops = new PilotCadOps(kernel, solver);
  must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
  return ops;
}

const view = (ops: PilotCadOps) => ops.sketches().at(-1)!;
const pos = (ops: PilotCadOps, id: string) => view(ops).points.find((p) => p.id === id)!.pos;
const spline = (ops: PilotCadOps, id: string) => view(ops).curves.find((c) => c.id === id) as SketchSpline;
/** The open sketch as a model, for the sketch modules' own helpers. */
const model = (ops: PilotCadOps) => ({ points: view(ops).points, curves: view(ops).curves, constraints: view(ops).constraints, counters: {} }) as never;
const areas = (ops: PilotCadOps) => view(ops).profiles.map((p) => p.area).sort((a, b) => b - a);
/** The spline's curve at `t` in [0, 1], from where its points are now. */
const at = (ops: PilotCadOps, id: string, t: number) => {
  const s = spline(ops, id);
  return splineAt(s.points.map((p) => pos(ops, p)), s.control, s.degree, s.periodic, t);
};

function extrudeAll(ops: PilotCadOps): number {
  must(ops.sketch.finish({}, meta(ops, "done")));
  must(ops.solid.extrude({ distance: 10 }, meta(ops, "10 mm")));
  return ops.getState().bodies[0]!.measures.volume_mm3!;
}

describe("sketch.spline.fit_point", () => {
  it("draws a spline through its points, its own points named after it (upstream drawing_commands_return_the_ids_they_create)", () => {
    const ops = open();
    const r = must(ops.sketch.splineFitPoint({ points: [[5, 5], [10, 10], [20, 5]] }, meta(ops, "a spline")));
    expect(r.created).toEqual({ points: ["s1.start", "s1.p1", "s1.end"], curves: ["s1"], constraints: [], dimensions: [] });
    expect(spline(ops, "s1")).toMatchObject({ type: "spline", points: ["s1.start", "s1.p1", "s1.end"], control: false, degree: 3, periodic: false });
    // Three free points: six degrees of freedom; the curve adds none.
    expect((r.evaluation.sketch as { dof: number }).dof).toBe(6);
    expectClose(at(ops, "s1", 0), [5, 5]);
    expectClose(at(ops, "s1", 0.5), [10, 10]);
    expectClose(at(ops, "s1", 1), [20, 5]);
  });

  it("closed by a line, it bounds one region of the exact area, and extrudes to its volume", () => {
    const ops = open();
    must(ops.sketch.splineFitPoint({ points: [[0, 0], [10, 10], [20, 0]] }, meta(ops, "an arch")));
    must(ops.sketch.line({ points: ["s1.end", "s1.start"] }, meta(ops, "its chord")));
    // Natural cubic through the three points: Béziers (0,0) (10/3,5) (20/3,10) (10,10) and its mirror image, worked out
    // by hand; the area under them is 125 exactly (rational arithmetic).
    expect(areas(ops)).toHaveLength(1);
    expectClose(areas(ops)[0]!, 125, 1e-9);
    expectClose(extrudeAll(ops), 1250, 1e-6);
    // One wall for the spline, one for the line, two caps.
    expect(ops.getState().bodies).toHaveLength(1);
  });

  it("upstream ellipse_splines_conic: a fit spline closed by a line is one profile; moving a fit point reshapes it", () => {
    const ops = open();
    must(ops.sketch.splineFitPoint({ points: [[100, 0], [110, 8], [120, 3], [130, 0]] }, meta(ops, "a spline")));
    must(ops.sketch.line({ points: ["s1.end", "s1.start"] }, meta(ops, "closed by a line")));
    expect(areas(ops)).toHaveLength(1);
    expectClose(areas(ops)[0]!, 122.06258338151832, 1e-9); // numpy natural cubic, 20-point Gauss–Legendre
    must(ops.sketch.drag({ entity: "s1.p1", to: [110, 12] }, meta(ops, "a fit point up")));
    expectClose(pos(ops, "s1.p1"), [110, 12], 1e-9);
    expect(areas(ops)).toHaveLength(1);
    expect(areas(ops)[0]!).toBeGreaterThan(122.07);
  });

  it("periodic closes smoothly through its first point: one region, with no line", () => {
    const ops = open();
    const r = must(ops.sketch.splineFitPoint({ points: [[0, 0], [10, 0], [10, 10], [0, 10]], periodic: true }, meta(ops, "a closed spline")));
    expect(spline(ops, "s1").points).toEqual(["s1.start", "s1.p1", "s1.p2", "s1.p3", "s1.start"]);
    expect(r.created!.points).toHaveLength(4);
    // The cyclic cubic through the square's corners (numpy, 20-point Gauss–Legendre): it bulges past the square.
    expectClose(areas(ops)[0]!, 152.49999999999997, 1e-9);
    expectClose(extrudeAll(ops), 1525, 1e-6);
  });

  // Value: protects=a closed spline drawn clockwise is a region of positive area that extrudes, and one inside a frame is
  // its hole; fails_when=a lone free-form loop's winding is misread (reversedSegment, the region/hole swap) or the kernel
  // mis-builds a reversed Bézier loop; why_new=only an anticlockwise closed spline, alone, was extruded; seam=none;
  // no_claim=a closed spline cut by another curve.
  it("drawn clockwise it is still one region of the same area; inside a rectangle it is the rectangle's hole", () => {
    const cw = open();
    must(cw.sketch.splineFitPoint({ points: [[0, 0], [0, 10], [10, 10], [10, 0]], periodic: true }, meta(cw, "clockwise")));
    // The cyclic cubic of the test above, run the other way round.
    expect(areas(cw)).toHaveLength(1);
    expectClose(areas(cw)[0]!, 152.5, 1e-9);
    expectClose(extrudeAll(cw), 1525, 1e-6);
    for (const points of [[[0, 0], [10, 0], [10, 10], [0, 10]], [[0, 0], [0, 10], [10, 10], [10, 0]]] as [number, number][][]) {
      const ops = open();
      must(ops.sketch.rectangleTwoPoint({ p0: [-10, -10], p1: [20, 20] }, meta(ops, "a frame")));
      must(ops.sketch.splineFitPoint({ points, periodic: true }, meta(ops, "a closed spline inside")));
      // 30 × 30 less the spline's region, and the region inside it; the default rule extrudes the frame with its hole.
      expectClose(areas(ops), [900 - 152.5, 152.5], 1e-9);
      expectClose(extrudeAll(ops), (900 - 152.5) * 10, 1e-6);
    }
  });

  // Value: protects=two splines that cross cut each other into regions of exact area, and a region bounded by spline
  // pieces alone extrudes; fails_when=free-form crossings (freeMeetsFree) are missed or land off the curves;
  // why_new=splines were crossed only by lines; seam=none; no_claim=a spline crossing a circle or an ellipse.
  it("two arches that cross cut each other: three regions of exact area, and the lens between them extrudes", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [30, 0]] }, meta(ops, "a base")));
    must(ops.sketch.splineFitPoint({ points: ["l1.start", [10, 10], [20, 0]] }, meta(ops, "an arch")));
    must(ops.sketch.splineFitPoint({ points: [[10, 0], [20, 10], "l1.end"] }, meta(ops, "the arch 10 mm on")));
    // The second arch is the first moved 10 mm along. They cross at (15, 6.875), t = ½ on the first's second Bézier
    // piece (10,10) (40/3,10) (50/3,5) (20,0); the lens under both is 2∫ y dx over x 15..20 = 575/16 (scipy quad), and
    // each arch bounds 125 with its chord.
    expectClose(areas(ops), [125 - 575 / 16, 125 - 575 / 16, 575 / 16], 1e-9);
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 10, profiles: [{ point: [15, 3] }] }, meta(ops, "the lens")));
    expectClose(ops.getState().bodies[0]!.measures.volume_mm3, 5750 / 16, 1e-6);
  });

  it("a periodic spline given its first point again closes on that point", () => {
    const ops = open();
    must(ops.sketch.splineFitPoint({ points: [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]], periodic: true }, meta(ops, "closed twice")));
    expect(spline(ops, "s1").points).toEqual(["s1.start", "s1.p1", "s1.p2", "s1.p3", "s1.start"]);
    expectClose(areas(ops)[0]!, 152.49999999999997, 1e-9);
  });

  it("a line across its hump cuts both: the hump is a region, and Trim takes the line's piece under it (upstream circles_arcs_and_splines_trim_along_a_path)", () => {
    const ops = open();
    must(ops.sketch.splineFitPoint({ points: [[-20, -20], [-10, 5], [10, 5], [20, -20]], connect: false }, meta(ops, "a hump")));
    must(ops.sketch.line({ points: [[-30, 0], [30, 0]] }, meta(ops, "across it")));
    // Where the natural cubic crosses y = 0 (bisection on the numpy spline) and the area above it (30-point Gauss).
    const x0 = 14.970721640509211;
    expect(areas(ops)).toHaveLength(1);
    expectClose(areas(ops)[0]!, 162.7084165398672, 1e-8);
    const t = must(ops.sketch.trim({ curve: "l1", at: [0, 0] }, meta(ops, "the line under the hump")));
    expect(t.created!.curves).toHaveLength(1);
    const ends = view(ops).curves.filter((c) => c.type === "line").flatMap((c) => (c.type === "line" ? [pos(ops, c.start), pos(ops, c.end)] : []));
    expect(ends.some((q) => Math.abs(q[0] + x0) < 1e-6 && Math.abs(q[1]) < 1e-9)).toBe(true);
    expect(ends.some((q) => Math.abs(q[0] - x0) < 1e-6 && Math.abs(q[1]) < 1e-9)).toBe(true);
    // The new ends stay where they were cut: a spline's curve takes no point-on-curve constraint.
    expect(view(ops).constraints.some((c) => c.kind.kind === "point_on_curve")).toBe(false);
  });

  it("its points take point constraints and dimensions, and an end joins a line's end", () => {
    const ops = open();
    must(ops.sketch.splineFitPoint({ points: [[0, 0], [10, 10], [20, 0]] }, meta(ops, "a spline")));
    must(ops.sketch.line({ points: [[20, 0], [20, -10]], connect: false }, meta(ops, "a line apart")));
    must(ops.sketch.constraintCoincident({ a: "s1.end", b: "l1.start" }, meta(ops, "joined")));
    must(ops.sketch.dimension({ entities: ["s1.start", "s1.p1"], type: "horizontal", value: 12 }, meta(ops, "12 across")));
    expectClose(pos(ops, "s1.p1")[0] - pos(ops, "s1.start")[0], 12, 1e-9);
    must(ops.sketch.constraintFix({ entity: "s1.p1" }, meta(ops, "held")));
  });

  it("its curve takes no constraint but Tangent at an end, and refuses with why: point on it, equal, a dimension, two fit splines tangent", () => {
    const ops = open();
    must(ops.sketch.splineFitPoint({ points: [[0, 0], [10, 10], [20, 0]] }, meta(ops, "a spline")));
    must(ops.sketch.line({ points: [[20, 0], [30, 0]] }, meta(ops, "a line from its end")));
    must(ops.sketch.point({ point: [10, 12] }, meta(ops, "a point")));
    expect(refused(ops.sketch.constraintCoincident({ a: "p1", b: "s1" }, meta(ops, "on the curve")), "BadParams").what).toContain("a point cannot be held on its curve");
    must(ops.sketch.splineFitPoint({ points: ["s1.start", [-10, 10], [-20, 0]] }, meta(ops, "a second fit spline from its start")));
    expect(refused(ops.sketch.constraintTangent({ a: "s1", b: "s2" }, meta(ops, "two fit splines tangent")), "BadParams").what).toContain("two of them take no tangency yet");
    refused(ops.sketch.constraintEqual({ a: "s1", b: "l1" }, meta(ops, "equal")), "BadParams");
    expect(refused(ops.sketch.dimension({ entities: ["s1"] }, meta(ops, "its size")), "BadParams").what).toContain("dimension its points instead");

    // Value: protects=the Tangents a fit point spline still refuses, each naming why (spline.ts splineRefusal): a periodic
    // one (no end), a circle, and a line it shares no end with; fails_when=one of those checks goes, and the Tangent lands
    // holding nothing (fitTangentPrims finds no end direction or no shared end) where upstream holds or refuses it;
    // why_new=the tests above refuse only two fit splines, and the control spline's rows (below) name a control spline;
    // seam=none; no_claim=upstream's own wording (NuoCAD's).
    must(ops.sketch.line({ points: [[40, 40], [50, 40]], infer: false }, meta(ops, "a line apart")));
    expect(refused(ops.sketch.constraintTangent({ a: "s1", b: "l2" }, meta(ops, "tangent apart")), "BadParams").what).toContain("a fit point spline is held tangent only where it and the other curve share an end");
    must(ops.sketch.circleCenter({ center: [0, 30], radius: 3 }, meta(ops, "a circle")));
    expect(refused(ops.sketch.constraintTangent({ a: "c1", b: "s1" }, meta(ops, "tangent to a circle")), "BadParams").what).toContain("a fit point spline is held tangent to a line, an arc or a control point spline, not to a circle");
    must(ops.sketch.splineFitPoint({ points: [[60, 0], [70, 10], [80, 0], [70, -10]], periodic: true }, meta(ops, "a closed spline")));
    const seam = spline(ops, "s3").points[0]!;
    must(ops.sketch.line({ points: [seam, [60, -20]], infer: false }, meta(ops, "a line from its seam")));
    expect(refused(ops.sketch.constraintTangent({ a: "s3", b: "l3" }, meta(ops, "tangent at the seam")), "BadParams").what).toContain("s3 is a periodic spline: it has no end to be tangent at");
  });

  it("Trim, Break and Extend refuse the spline itself; Break at its end shared with a line pulls them apart", () => {
    const ops = open();
    must(ops.sketch.splineFitPoint({ points: [[0, 0], [10, 10], [20, 0]], connect: false }, meta(ops, "a spline")));
    must(ops.sketch.line({ points: [[10, -5], [10, 20]] }, meta(ops, "across it")));
    must(ops.sketch.line({ points: ["s1.end", [30, 0]] }, meta(ops, "from its end")));
    expect(refused(ops.sketch.trim({ curve: "s1", at: [3, 5] }, meta(ops, "trim it")), "BadParams").what).toContain(SPLINE_UNCUT);
    expect(refused(ops.sketch.break({ curve: "s1", at: [3, 5] }, meta(ops, "break it")), "BadParams").what).toContain(SPLINE_UNCUT);
    expect(refused(ops.sketch.extend({ curve: "s1", at: [0, 0] }, meta(ops, "extend it")), "BadParams").what).toContain(SPLINE_UNCUT);
    must(ops.sketch.break({ curve: "s1", at: [20, 0] }, meta(ops, "apart at its end")));
    const s = spline(ops, "s1"), l = view(ops).curves.find((c) => c.id === "l2")!;
    expect(l.type === "line" && s.points.includes(l.start)).toBe(false);
  });

  it("mirror, move, construction and delete take the whole spline", () => {
    const ops = open();
    must(ops.sketch.splineFitPoint({ points: [[0, 0], [10, 10], [20, 0]], connect: false }, meta(ops, "a spline")));
    must(ops.sketch.move({ entities: ["s1"], translate: [0, 30] }, meta(ops, "up")));
    expectClose(at(ops, "s1", 0.5), [10, 40], 1e-9);
    must(ops.sketch.line({ points: [[0, 25], [20, 25]] }, meta(ops, "a mirror line")));
    // The copy runs through the mirror images of its points, held symmetric to them.
    const m = must(ops.sketch.mirror({ entities: ["s1"], line: "l1" }, meta(ops, "mirrored")));
    const copy = m.created!.curves.find((c) => c.startsWith("s"))!;
    expectClose(at(ops, copy, 0.5), [10, 10], 1e-9);
    expect(m.created!.constraints).toHaveLength(3);
    must(ops.sketch.construction({ curves: [copy] }, meta(ops, "a guide")));
    expect(spline(ops, copy).construction).toBe(true);
    must(ops.sketch.delete({ entities: ["s1"] }, meta(ops, "gone")));
    expect(view(ops).curves.some((c) => c.id === "s1")).toBe(false);
    expect(view(ops).points.some((p) => p.id.startsWith("s1."))).toBe(false);
  });

  it("refuses what upstream refuses, with a typed error: too few or too many points, repeated points, a bad periodic", () => {
    const ops = open();
    refused(ops.sketch.splineFitPoint({ points: [[0, 0]] }, meta(ops, "one point")), "BadParams");
    refused(ops.sketch.splineFitPoint({ points: Array.from({ length: 501 }, (_, i) => [i, i % 2] as [number, number]) }, meta(ops, "501 points")), "BadParams");
    expect(refused(ops.sketch.splineFitPoint({ points: [[0, 0], [0, 0], [5, 5]] }, meta(ops, "doubled")), "BadParams").what).toContain("consecutive points must differ");
    refused(ops.sketch.splineFitPoint({ points: [[0, 0], [5, 5]], periodic: true }, meta(ops, "two points round")), "BadParams");
    refused(ops.sketch.splineFitPoint({ points: [[0, 0], [5, 5]], periodic: "yes" as never }, meta(ops, "not a flag")), "BadParams");
    refused(ops.sketch.splineFitPoint({ points: [[0, 0], "2 * d1" as never] }, meta(ops, "an expression")), "BadParams");
    refused(ops.sketch.splineFitPoint({ points: [[0, 0], [5, 5]], degree: 5 } as never, meta(ops, "a degree")), "BadParams");
    expect(view(ops).curves).toHaveLength(0);
  });

  // Porting guide §10: the step records the ids it minted; an earlier amend and a cold replay keep them.
  it("keeps its ids after an earlier amend, and replays from the log", () => {
    const ops = open();
    const first = must(ops.sketch.line({ points: [[0, -10], [20, -10]] }, meta(ops, "a line first")));
    must(ops.sketch.splineFitPoint({ points: [[0, 0], [10, 10], [20, 0]] }, meta(ops, "a spline")));
    must(ops.sketch.line({ points: ["s1.end", "s1.start"] }, meta(ops, "closed")));
    must(ops.amend(first.feature!, { points: [[0, -20], [20, -20]] }, meta(ops, "lower")));
    expect(spline(ops, "s1").points).toEqual(["s1.start", "s1.p1", "s1.end"]);
    expectClose(areas(ops)[0]!, 125, 1e-9);
    const log = new DocumentLog();
    for (const e of ops.entries()) log.append(e.entry);
    const fresh = [...new Replayer(kernel, solver).replay(log.fold()).sketches.values()][0]!;
    expect(fresh.model.curves).toEqual(view(ops).curves);
    expect(fresh.model.points).toEqual(view(ops).points);
  });
});

describe("sketch.spline.control_point", () => {
  it("upstream control_spline_is_clamped: a cubic over four control points ends on its ends and runs (5, 7.5) at its middle", () => {
    const ops = open();
    const r = must(ops.sketch.splineControlPoint({ points: [[0, 0], [0, 10], [10, 10], [10, 0]] }, meta(ops, "a control spline")));
    expect(spline(ops, "s1")).toMatchObject({ control: true, degree: 3, periodic: false });
    // The first point is the origin, tied to it: three free control points.
    expect((r.evaluation.sketch as { dof: number }).dof).toBe(6);
    expectClose(at(ops, "s1", 0), [0, 0]);
    expectClose(at(ops, "s1", 0.5), [5, 7.5], 1e-9);
    expectClose(at(ops, "s1", 1), [10, 0]);
    // The area between the Bézier and its chord, in closed form: ∫ 30t(1−t) d(30t² − 20t³) = 60.
    must(ops.sketch.line({ points: ["s1.end", "s1.start"] }, meta(ops, "its chord")));
    expectClose(areas(ops)[0]!, 60, 1e-9);
    expectClose(extrudeAll(ops), 600, 1e-6);
  });

  it("five control points are two clamped spans: the region under them, and its middle on the knot", () => {
    const ops = open();
    must(ops.sketch.splineControlPoint({ points: [[0, 0], [0, 10], [10, 15], [20, 10], [20, 0]], connect: false }, meta(ops, "two spans")));
    // De Boor with knots 0,0,0,0,½,1,1,1,1 (numpy, each span's cubic integrated exactly).
    expectClose(at(ops, "s1", 0.5), [10, 12.5], 1e-9);
    must(ops.sketch.line({ points: ["s1.end", "s1.start"] }, meta(ops, "its chord")));
    expectClose(areas(ops)[0]!, 207.5, 1e-9);
  });

  it("two control points are a straight piece; periodic is refused, as upstream's Periodic<false>", () => {
    const ops = open();
    must(ops.sketch.splineControlPoint({ points: [[0, 5], [10, 5]] }, meta(ops, "straight")));
    expectClose(at(ops, "s1", 0.3), [3, 5], 1e-12);
    expect(refused(ops.sketch.splineControlPoint({ points: [[0, 0], [5, 5], [10, 0], [5, -5]], periodic: true as never }, meta(ops, "closed")), "BadParams").what).toContain("only a cubic fit point spline closes smoothly");
  });

  it("joins a line end to end and takes the same refusals on its curve", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[-10, 0], [0, 0]] }, meta(ops, "a lead-in")));
    must(ops.sketch.splineControlPoint({ points: ["l1.end", [10, 0], [20, 10], [20, 20]] }, meta(ops, "on from it")));
    expect(spline(ops, "s1").points[0]).toBe("l1.end");
    refused(ops.sketch.constraintEqual({ a: "l1", b: "s1" }, meta(ops, "equal")), "BadParams");
    // Nothing crosses it: Trim removes it whole, as it does any curve (upstream remove_piece).
    must(ops.sketch.trim({ curve: "s1", at: [15, 3] }, meta(ops, "trim it")));
    expect(view(ops).curves.map((c) => c.id)).toEqual(["l1"]);
  });
});

describe("sketch.constraint.curvature and Tangent through a control spline's end legs", () => {
  /** The control points of spline `id`, where they are now. */
  const pts = (ops: PilotCadOps, id = "s1") => spline(ops, id).points.map((q) => pos(ops, q));
  const cross = (u: readonly number[], v: readonly number[]) => u[0]! * v[1]! - u[1]! * v[0]!;

  it("upstream curvature_polygon_arc_length_linear_diameter: a level line into a control spline keeps its start straight and tangent", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[-10, 0], [0, 0]], infer: true }, meta(ops, "a level line")));
    must(ops.sketch.splineControlPoint({ points: ["l1.end", [5, 2], [10, 6], [15, 15]] }, meta(ops, "a spline on from it")));
    const r = must(ops.sketch.constraintCurvature({ a: "l1", b: "s1" }, meta(ops, "G2")));
    expect(r.created!.constraints).toHaveLength(1);
    const [p0, p1, p2] = pts(ops) as unknown as [readonly number[], readonly number[], readonly number[]];
    // Upstream's tolerances: the first leg along +x, the first three control points collinear.
    expect(Math.abs(p1[1]! - p0[1]!)).toBeLessThan(1e-5);
    expect(Math.abs(cross([p2[0]! - p1[0]!, p2[1]! - p1[1]!], [p1[0]! - p0[0]!, p1[1]! - p0[1]!]))).toBeLessThan(1e-3);
  });

  it("Tangent holds a control spline's end leg along a line, an arc's tangent and another control spline's leg", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[-10, 0], [0, 0]], infer: true }, meta(ops, "a level line")));
    must(ops.sketch.constraintFix({ entities: ["l1.start", "l1.end"] }, meta(ops, "held")));
    must(ops.sketch.splineControlPoint({ points: ["l1.end", [5, 3], [10, 6], [15, 2]] }, meta(ops, "a spline on from it")));
    must(ops.sketch.constraintTangent({ a: "l1", b: "s1" }, meta(ops, "tangent to the line")));
    expect(Math.abs(pts(ops)[1]![1]!)).toBeLessThan(1e-9);
    // An arc about (15, -8) through the spline's end, held there: the last leg turns square to its radius.
    must(ops.sketch.arcCenterPoint({ center: [15, -8], start: "s1.end", sweep: -60 }, meta(ops, "an arc from its end")));
    must(ops.sketch.constraintFix({ entities: ["a1.center", "s1.end"] }, meta(ops, "held")));
    must(ops.sketch.constraintTangent({ a: "a1", b: "s1" }, meta(ops, "tangent to the arc")));
    const [, , q2, q3] = pts(ops) as readonly (readonly number[])[];
    const radius = [q3![0]! - 15, q3![1]! + 8], leg = [q3![0]! - q2![0]!, q3![1]! - q2![1]!];
    expect(Math.abs(radius[0]! * leg[0]! + radius[1]! * leg[1]!) / Math.hypot(radius[0]!, radius[1]!) / Math.hypot(leg[0]!, leg[1]!)).toBeLessThan(1e-9);
    // A second control spline from the first's end: their end legs line up.
    must(ops.sketch.splineControlPoint({ points: ["s1.end", [22, -2], [30, 4]] }, meta(ops, "a second spline")));
    must(ops.sketch.constraintTangent({ a: "s1", b: "s2" }, meta(ops, "the two splines tangent")));
    const a = pts(ops), b = pts(ops, "s2");
    expect(Math.abs(cross([a[3]![0]! - a[2]![0]!, a[3]![1]! - a[2]![1]!], [b[1]![0]! - b[0]![0]!, b[1]![1]! - b[0]![1]!]))).toBeLessThan(1e-6);
  });

  // Value: protects=Tangent of a fit point spline holds at the end it shares with a line, an arc or a control point
  // spline, as upstream's solver holds it (a residual over the curve); the other curve follows the spline's natural cubic
  // end direction, also after a fit point is dragged; fails_when=splineRefusal still refuses a fit spline, or the solve
  // holds the direction the spline had before the drag; why_new=TODOS "Sketch: what the 2026-11-22 round left" (Tangent
  // Arc from a fit point spline); seam=planegcs-freeform fitTangentPrims, solveFollowingFitEnds; no_claim=two fit splines.
  it("Tangent holds a fit spline's end direction against a line, an arc and a control spline, through a drag", () => {
    const ops = open();
    must(ops.sketch.splineFitPoint({ points: [[0, 0], [10, 10], [20, 0], [30, 5]] }, meta(ops, "a fit spline")));
    must(ops.sketch.line({ points: ["s1.end", [40, 0]], infer: false }, meta(ops, "a line from its end")));
    must(ops.sketch.arcCenterPoint({ center: [-5, -8], start: "s1.start", sweep: -60 }, meta(ops, "an arc from its start")));
    must(ops.sketch.splineControlPoint({ points: ["l1.end", [50, 5], [60, 0]] }, meta(ops, "a control spline from the line")));
    must(ops.sketch.constraintTangent({ a: "s1", b: "l1" }, meta(ops, "tangent to the line")));
    must(ops.sketch.constraintTangent({ a: "a1", b: "s1" }, meta(ops, "tangent to the arc")));
    must(ops.sketch.splineFitPoint({ points: ["s2.end", [70, 10], [80, 0]] }, meta(ops, "a fit spline from the control one")));
    must(ops.sketch.constraintTangent({ a: "s2", b: "s3" }, meta(ops, "the control and the fit spline tangent")));
    const into = (id: string, end: "start" | "end") => {
      // The fit spline's direction into its curve at an end, from its first or last Bézier piece.
      const pieces = splinePieces(model(ops), spline(ops, id));
      const [a, b] = end === "start" ? [pieces[0]![0]!, pieces[0]![1]!] : [pieces.at(-1)![3]!, pieces.at(-1)![2]!];
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
      return [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
    };
    const sine = (u: readonly number[], v: readonly number[]) => Math.abs(u[0]! * v[1]! - u[1]! * v[0]!) / Math.hypot(u[0]!, u[1]!) / Math.hypot(v[0]!, v[1]!);
    const holds = (label: string) => {
      expect(view(ops).report, label).toMatchObject({ status: "ok", redundant: [] });
      const line = view(ops).curves.find((c) => c.id === "l1") as { start: string; end: string };
      const arc = view(ops).curves.find((c) => c.id === "a1") as { center: string };
      const [l0, l1] = [pos(ops, line.start), pos(ops, line.end)];
      expect(sine(into("s1", "end"), [l1[0] - l0[0], l1[1] - l0[1]]), `${label}: the line`).toBeLessThan(1e-9);
      const [c, e] = [pos(ops, arc.center), pos(ops, spline(ops, "s1").points[0]!)], d = into("s1", "start");
      expect(Math.abs(d[0]! * (e[0] - c[0]) + d[1]! * (e[1] - c[1])) / Math.hypot(e[0] - c[0], e[1] - c[1]), `${label}: the arc`).toBeLessThan(1e-9);
      const s2 = spline(ops, "s2").points.map((q) => pos(ops, q));
      expect(sine(into("s3", "start"), [s2.at(-1)![0] - s2.at(-2)![0], s2.at(-1)![1] - s2.at(-2)![1]]), `${label}: the control spline`).toBeLessThan(1e-9);
    };
    holds("placed");
    must(ops.sketch.drag({ entity: spline(ops, "s1").points[2]!, to: [22, -6] }, meta(ops, "bend the fit spline")));
    holds("after the drag");
  });

  /** The fit spline's unit direction into its curve at its start, from its first Bézier piece. */
  const startDir = (ops: PilotCadOps, id: string) => {
    const [a, b] = [splinePieces(model(ops), spline(ops, id))[0]![0]!, splinePieces(model(ops), spline(ops, id))[0]![1]!];
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    return [(b[0] - a[0]) / l, (b[1] - a[1]) / l] as const;
  };
  /** The sine of the angle between the fit spline's start direction and line `l`. */
  const offLine = (ops: PilotCadOps, s: string, l: string) => {
    const line = view(ops).curves.find((c) => c.id === l) as { start: string; end: string };
    const [p, q] = [pos(ops, line.start), pos(ops, line.end)], d = startDir(ops, s);
    return Math.abs(d[0] * (q[1] - p[1]) - d[1] * (q[0] - p[0])) / Math.hypot(q[0] - p[0], q[1] - p[1]);
  };

  // Value: protects=the report of a fit point spline Tangent's solve is the sketch's own: the degrees of freedom and the
  // redundant constraints of a pass with nothing held, also with a Fix on a fit point; fails_when=the report is the held
  // pass's (planegcs-freeform solveFollowingFitEnds: every spline point pinned, two freedoms fewer per point, the Fix
  // named redundant beside the pin); why_new=/code-review of the fit spline Tangent; seam=solveFollowingFitEnds.
  it("a fit spline Tangent's solve reports the sketch's own freedoms after a drag", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[-10, 0], [0, 0]], infer: false }, meta(ops, "a line")));
    must(ops.sketch.splineFitPoint({ points: ["l1.end", [10, 8], [20, 0], [30, 5]] }, meta(ops, "a fit spline from its end")));
    must(ops.sketch.constraintTangent({ a: "s1", b: "l1" }, meta(ops, "tangent")));
    const before = view(ops).report.dof;
    expect(before).toBeGreaterThan(0);
    must(ops.sketch.drag({ entity: spline(ops, "s1").points[2]!, to: [22, -6] }, meta(ops, "bend it")));
    expect(view(ops).report).toMatchObject({ status: "ok", redundant: [], dof: before });
    expect(offLine(ops, "s1", "l1")).toBeLessThan(1e-9);
    must(ops.sketch.constraintFix({ entity: spline(ops, "s1").points[3]! }, meta(ops, "its last point held")));
    const fixed = view(ops).report.dof;
    must(ops.sketch.drag({ entity: spline(ops, "s1").points[1]!, to: [12, 12] }, meta(ops, "bend it again")));
    expect(view(ops).report).toMatchObject({ status: "ok", redundant: [], dof: fixed });
    expect(offLine(ops, "s1", "l1")).toBeLessThan(1e-9);
    // The drag step's own solve reports so too (the view's report above is read again at rest).
    const m = structuredClone(model(ops)) as import("../src/sketch/model.js").SketchModel;
    const r = solver.solve(m, { toward: { points: [[spline(ops, "s1").points[2]!, [24, -9]]] } });
    expect(r).toMatchObject({ status: "ok", redundant: [], dof: fixed });
  });

  // Value: protects=a fit spline Tangent to a line that cannot turn (both ends fixed): a drag or dimension of a fit point
  // turns the spline's end to the line, as upstream's residual moves the spline's points; fails_when=the passes only turn
  // the other curve (solveFollowingFitEnds held the spline's points), so the edit is refused and rolled back;
  // why_new=/code-review of the fit spline Tangent; seam=solveFollowingFitEnds turn passes, fitTangentPrims' chord angle.
  it("a fit spline Tangent to a fixed line turns the spline when a fit point moves", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[-10, 3], [0, 3]], infer: false }, meta(ops, "a line")));
    must(ops.sketch.constraintFix({ entities: ["l1.start", "l1.end"] }, meta(ops, "both ends held")));
    must(ops.sketch.splineFitPoint({ points: ["l1.end", [10, 8], [20, 0], [30, 5]] }, meta(ops, "a fit spline from its end")));
    must(ops.sketch.constraintTangent({ a: "s1", b: "l1" }, meta(ops, "tangent")));
    const dof = view(ops).report.dof;
    must(ops.sketch.drag({ entity: spline(ops, "s1").points[2]!, to: [22, -6] }, meta(ops, "bend it")));
    expect(view(ops).report).toMatchObject({ status: "ok", redundant: [], dof });
    expect(offLine(ops, "s1", "l1")).toBeLessThan(1e-9);
    expectClose(pos(ops, "l1.start"), [-10, 3], 1e-12);
    must(ops.sketch.dimension({ entities: [spline(ops, "s1").points[3]!, "y"], value: 40 }, meta(ops, "its end 40 from y")));
    expect(view(ops).report.status).toBe("ok");
    expect(pos(ops, spline(ops, "s1").points[3]!)[0]).toBeCloseTo(40, 9);
    expect(offLine(ops, "s1", "l1")).toBeLessThan(1e-9);
  });

  // Value: protects=a fit spline Tangent's solve that fails leaves the sketch as it was: its points, and the driven
  // (reference) values the first pass rewrote; fails_when=only points and curves go back (solveFollowingFitEnds), so a
  // reference dimension reads the abandoned pass's geometry; why_new=/code-review of the fit spline Tangent;
  // seam=solveFollowingFitEnds restore.
  it("a fit spline Tangent's solve that fails puts the reference values back too", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[-10, 3], [0, 3]], infer: false }, meta(ops, "a line")));
    must(ops.sketch.constraintHorizontalVertical({ line: "l1" }, meta(ops, "horizontal")));
    must(ops.sketch.splineFitPoint({ points: ["l1.end", [10, 3], [20, 0], [30, 5]] }, meta(ops, "a fit spline from its end")));
    must(ops.sketch.constraintTangent({ a: "s1", b: "l1" }, meta(ops, "tangent")));
    const pts = spline(ops, "s1").points;
    // The first pass solves (the line's direction is the spline's as it starts), and nothing can turn after it: the
    // line stays horizontal, and the spline's first chord is held.
    must(ops.sketch.constraintFix({ entities: ["l1.end", pts[1]!] }, meta(ops, "the line's end and the next fit point held")));
    const ref = must(ops.sketch.dimension({ entities: [pts[3]!, "y"], driven: true }, meta(ops, "a reference"))).created!.dimensions[0]!;
    const m = structuredClone(model(ops)) as import("../src/sketch/model.js").SketchModel;
    const was = structuredClone({ points: m.points, constraints: m.constraints });
    const r = solver.solve(m, { toward: { points: [[pts[2]!, [22, -6]]] } });
    expect(r.status).toBe("failed");
    expect(m.points).toEqual(was.points);
    expect(m.constraints.find((c) => c.id === ref)).toEqual(was.constraints.find((c) => c.id === ref));
  });

  // Value: protects=a mirror axis resists moving (upstream #17852) also in the passes of a fit spline Tangent's solve
  // that hold the spline's points; fails_when=those holds count as the caller's (options.hold), which turns off the
  // axis's own hold (planegcs.ts mirrorAxisEnds); why_new=/code-review of the fit spline Tangent; seam=PlanegcsSolver
  // solve, solveOnce's pass.
  it("a mirror axis stays put while a fit spline Tangent follows a dimensioned fit point", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[-10, 0], [0, 0]], infer: false }, meta(ops, "a line")));
    must(ops.sketch.splineFitPoint({ points: ["l1.end", [10, 8], [20, 0], [30, 5]] }, meta(ops, "a fit spline from its end")));
    must(ops.sketch.constraintTangent({ a: "s1", b: "l1" }, meta(ops, "tangent")));
    must(ops.sketch.line({ points: [[-20, -30], [-20, 30]], infer: false }, meta(ops, "an axis")));
    must(ops.sketch.mirror({ entities: ["l1"], line: "l2" }, meta(ops, "the line mirrored")));
    const k = must(ops.sketch.dimension({ entities: [spline(ops, "s1").points[1]!, "x"], value: 8 }, meta(ops, "a fit point 8 up"))).created!.dimensions[0]!;
    // A solve as a new value asks it, with nothing held by the caller (a dimension step or a drag turns the axis's hold
    // off on its own).
    const m = structuredClone(model(ops)) as import("../src/sketch/model.js").SketchModel;
    m.constraints = m.constraints.map((c) => (c.id === k ? { ...c, kind: { ...c.kind, value: 14 } as typeof c.kind } : c));
    const axis = (["l2.start", "l2.end"] as const).map((id) => m.points.find((p) => p.id === id)!.pos);
    expect(solver.solve(m).status).toBe("ok");
    expect(m.points.find((p) => p.id === spline(ops, "s1").points[1])!.pos[1]).toBeCloseTo(14, 9);
    expectClose(m.points.find((p) => p.id === "l2.start")!.pos, axis[0]!, 1e-9);
    expectClose(m.points.find((p) => p.id === "l2.end")!.pos, axis[1]!, 1e-9);
  });

  it("curvature holds two lines collinear and two arcs on one circle where they meet", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [10, 0], [20, 3]] }, meta(ops, "two lines")));
    must(ops.sketch.constraintCurvature({ a: "l1", b: "l2" }, meta(ops, "straight on")));
    const [a, b, c] = [pos(ops, "l1.start"), pos(ops, "l1.end"), pos(ops, "l2.end")];
    expect(Math.abs(cross([b[0] - a[0], b[1] - a[1]], [c[0] - b[0], c[1] - b[1]]))).toBeLessThan(1e-9);
    must(ops.sketch.arcCenterPoint({ center: [50, 0], start: [60, 0], sweep: 60 }, meta(ops, "an arc")));
    must(ops.sketch.arcCenterPoint({ center: [52, 3], start: "a1.end", sweep: 50 }, meta(ops, "an arc on from it")));
    must(ops.sketch.constraintCurvature({ a: "a1", b: "a2" }, meta(ops, "one circle")));
    expectClose(pos(ops, "a2.center"), pos(ops, "a1.center"), 1e-9);
  });

  it("refuses with why: a line and an arc, a fit spline, a spline and an arc, an ellipse, curves apart, a circle", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [10, 0]] }, meta(ops, "a line")));
    must(ops.sketch.arcCenterPoint({ center: [10, 5], start: "l1.end", sweep: 90 }, meta(ops, "an arc from its end")));
    expect(refused(ops.sketch.constraintCurvature({ a: "l1", b: "a1" }, meta(ops, "G2")), "BadParams").what).toContain("a line does not bend");
    must(ops.sketch.splineFitPoint({ points: ["l1.start", [-5, 5], [-10, 0]] }, meta(ops, "a fit spline")));
    expect(refused(ops.sketch.constraintCurvature({ a: "l1", b: "s1" }, meta(ops, "G2")), "BadParams").what).toContain("fit point spline");
    must(ops.sketch.splineControlPoint({ points: ["a1.end", [20, 20], [30, 15]] }, meta(ops, "a control spline from the arc")));
    expect(refused(ops.sketch.constraintCurvature({ a: "a1", b: "s2" }, meta(ops, "G2")), "BadParams").what).toContain("with a line only");
    must(ops.sketch.circleCenter({ center: [50, 50], radius: 5 }, meta(ops, "a circle")));
    expect(refused(ops.sketch.constraintCurvature({ a: "c1", b: "l1" }, meta(ops, "G2")), "BadParams").what).toContain("sharing an end point");
    expect(refused(ops.sketch.constraintTangent({ a: "c1", b: "s2" }, meta(ops, "tangent")), "BadParams").what).toContain("not to a circle");
    must(ops.sketch.line({ points: [[100, 0], [110, 0]] }, meta(ops, "a line apart")));
    expect(refused(ops.sketch.constraintTangent({ a: "l2", b: "s2" }, meta(ops, "tangent apart")), "BadParams").what).toContain("share an end");
    expect(refused(ops.sketch.constraintCurvature({ a: "l2", b: "l1" }, meta(ops, "G2 apart")), "BadParams").what).toContain("sharing an end point");
    refused(ops.sketch.constraintCurvature({ a: "l1", b: "l1" }, meta(ops, "itself")), "BadParams");
  });
});

describe("splines the pre-landing review found faults in", () => {
  // Value: protects=a spline at MAX_SPLINE_POINTS crossed hundreds of times finds its profiles in well under a second; fails_when=each
  // nearest-point call resamples the whole curve again (15 s and 31 s measured before the fix); why_new=no test bounded the cost;
  // seam=none; no_claim=timing under heavy machine load (bound 5 s against 0.13 s and 0.3 s measured)
  it("a 500-point spline crossed by a line ~500 times, and by a second such spline, finds its profiles quickly", () => {
    const m = emptySketch();
    addSpline(m, Array.from({ length: 500 }, (_, i) => ({ pos: [i, i % 2 ? 1 : -1] as const })), false, 3, false);
    addLine(m, addPoint(m, [-1, 0.3]).id, addPoint(m, [501, 0.3]).id);
    let t = performance.now();
    expect(findProfiles(m).profiles).toHaveLength(498);
    expect(performance.now() - t).toBeLessThan(5000);
    addSpline(m, Array.from({ length: 500 }, (_, i) => ({ pos: [i + 0.5, i % 2 ? -1.2 : 1.2] as const })), false, 3, false);
    t = performance.now();
    expect(findProfiles(m).error).toBeUndefined();
    expect(performance.now() - t).toBeLessThan(5000);
    // Its pieces count against the work cap: a cap a pair of plain curves fits refuses the 500-piece spline, typed.
    expect(findProfiles(m, { work: 200 }).error).toContain("too large to find its profiles");
  });

  // Value: protects=a spline that crosses itself is cut there, so each loop is a region and the solid is valid; fails_when=a
  // figure-eight is one face of near-zero area (8e-14 before) or a bow tie one face of the lobes' difference; why_new=no test
  // drew a self-crossing curve; seam=none; no_claim=a self-crossing loop that another curve also crosses (traced as a closed curve)
  it("a figure-eight is two regions and a bow tie closed by a line two more, each extruding to its area", () => {
    const ops = open();
    must(ops.sketch.splineFitPoint({ points: [[0, 0], [10, 10], [20, -10], [30, 0], [20, 10], [10, -10]], periodic: true }, meta(ops, "a figure-eight")));
    const eight = areas(ops);
    expect(eight).toHaveLength(2);
    expectClose(eight[0]!, eight[1]!, 1e-6); // the two lobes are mirror images
    expect(eight[0]!).toBeGreaterThan(100);
    must(ops.sketch.splineFitPoint({ points: [[100, 0], [120, 20], [120, 0], [100, 20]] }, meta(ops, "a bow tie")));
    must(ops.sketch.line({ points: ["s2.end", "s2.start"] }, meta(ops, "closed by a line")));
    const all = areas(ops);
    expect(all).toHaveLength(4);
    const total = all.reduce((a, b) => a + b, 0);
    expectClose(extrudeAll(ops), 10 * total, 1e-6 * total);
  });

  // Value: protects=a Curvature whose curves stop sharing an end is dropped (Break) or holds nothing (a Break of the other
  // curve), and the sketch keeps solving; fails_when=the solver throws 'needs two curves sharing an end point' on every later
  // edit; why_new=no test broke a curve under a Curvature; seam=none; no_claim=Tangent of lines and arcs (unchanged)
  it("Curvature lets go when Break separates its curves, and follows the line's shared end to the piece Break gives it", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[-10, 0], [0, 0]], infer: true }, meta(ops, "a level line")));
    must(ops.sketch.splineControlPoint({ points: ["l1.end", [5, 2], [10, 6], [15, 15]] }, meta(ops, "a spline on from it")));
    must(ops.sketch.constraintCurvature({ a: "l1", b: "s1" }, meta(ops, "G2")));
    must(ops.sketch.break({ curve: "s1", at: [0, 0] }, meta(ops, "the spline apart from the line")));
    expect(view(ops).constraints.some((c) => c.kind.kind === "smooth")).toBe(false);
    must(ops.sketch.dimension({ entities: ["l1"], value: 12 }, meta(ops, "the line 12 long")));
    // Again, and this time cut the line under the spline: its shared end goes to the new piece.
    must(ops.sketch.constraintCoincident({ a: "s1.start", b: "l1.end" }, meta(ops, "joined again")));
    must(ops.sketch.constraintCurvature({ a: "l1", b: "s1" }, meta(ops, "G2 again")));
    must(ops.sketch.break({ curve: "l1", points: [[-6, 0]] }, meta(ops, "the line in two")));
    const smooth = view(ops).constraints.find((c) => c.kind.kind === "smooth")!;
    // The piece that ends where the spline starts (Break renames the line's own end point, so it is found by the point).
    const joint = spline(ops, "s1").points[0]!;
    const piece = view(ops).curves.find((c) => c.type === "line" && (c.start === joint || c.end === joint || view(ops).constraints.some((k) => k.kind.kind === "coincident" && [k.kind.a, k.kind.b].includes(joint) && [k.kind.a, k.kind.b].includes(c.end))))!;
    expect(smooth.kind).toMatchObject({ a: piece.id, b: "s1" });
    const r = must(ops.sketch.dimension({ entities: ["s1.p1", "s1.p2"], type: "horizontal", value: 6 }, meta(ops, "still solves")));
    expect((r.evaluation.sketch as { status: string }).status).toBe("ok");
    // Still curvature continuous: the spline's next two control points stay on the line.
    expect(Math.abs(pos(ops, "s1.p1")[1])).toBeLessThan(1e-9);
    expect(Math.abs(pos(ops, "s1.p2")[1])).toBeLessThan(1e-9);
  });

  // Value: protects=after an amend gives a spline more points, its points are named after it and a later spline's names are
  // its own; fails_when=the new points keep the re-run's id (s2.p2) and a later s2.p2 dimensions the first spline; why_new=the
  // amend test above keeps the point count; seam=none; no_claim=lines and arcs (their adoption is unchanged)
  it("an amend that gives a spline more points names them after it, and a later spline's points stay its own", () => {
    const ops = open();
    const first = must(ops.sketch.splineFitPoint({ points: [[0, 0], [10, 10], [20, 0]] }, meta(ops, "three points")));
    must(ops.amend(first.feature!, { points: [[0, 0], [5, 8], [10, 10], [15, 8], [20, 0]] }, meta(ops, "five points")));
    expect(spline(ops, "s1").points).toEqual(["s1.start", "s1.p1", "s1.p2", "s1.p3", "s1.end"]);
    must(ops.sketch.splineFitPoint({ points: [[0, 30], [10, 40], [20, 30]] }, meta(ops, "a second spline")));
    expect(spline(ops, "s2").points).toEqual(["s2.start", "s2.p1", "s2.end"]);
  });
});

describe("splines the second review pass found faults in", () => {
  // Value: protects=a spline at MAX_SPLINE_POINTS crossing itself thousands of times is refused, typed, at once; fails_when=the
  // self-crossing search runs before any work cap (55-100 s measured, then refused anyway); why_new=the timing test above
  // has no self-crossing; seam=none; no_claim=timing under heavy load (bound 5 s against 69 ms measured)
  it("a 500-point scribble that crosses itself thousands of times is refused at once as too large", () => {
    let x = 1;
    const rnd = () => ((x = (x * 1103515245 + 12345) % 2147483648) / 2147483648) * 10;
    const m = emptySketch();
    addSpline(m, Array.from({ length: 500 }, () => ({ pos: [rnd(), rnd()] as const })), false, 3, false);
    const t = performance.now();
    const r = findProfiles(m);
    expect(performance.now() - t).toBeLessThan(5000);
    expect(r.profiles).toEqual([]);
    expect(r.error).toContain("crosses itself more than 1000 times");
  });

  // Value: protects=a loop of a self-crossing spline keeps its crossing as a vertex, so a curve crossing there makes the
  // planar regions; fails_when=the loop is a closed carrier with no cut at its crossing (a face through it twice, 5 regions);
  // why_new=the figure-eight test above has nothing else crossing it; seam=none; no_claim=a triple point (pairs deduplicated by
  // parameter, not tested)
  it("a circle at a figure-eight's crossing makes six regions: the lobes keep their area and the circle's sectors its", () => {
    const m = emptySketch();
    addSpline(m, [[0, 0], [10, 10], [20, -10], [30, 0], [20, 10], [10, -10]].map((p) => ({ pos: p as [number, number] })), false, 3, true);
    const lobes = findProfiles(m).profiles.reduce((a, p) => a + p.area, 0);
    addCircle(m, { pos: [15, 0] }, 2);
    const regions = findProfiles(m).profiles.map((p) => p.area).sort((a, b) => b - a);
    expect(regions).toHaveLength(6);
    // Two lobes less their sectors inside the circle, those two sectors, and the two sectors above and below the crossing.
    expectClose(regions[0]! + regions[1]! + regions[2]! + regions[3]!, lobes, 1e-6);
    expectClose(regions[2]! + regions[3]! + regions[4]! + regions[5]!, Math.PI * 4, 1e-6);
  });
});

describe("splines the third review pass found faults in", () => {
  // Value: protects=an edit that leaves a periodic spline unable to close (or two consecutive points on one another) is
  // refused, and the sketch keeps its profiles; fails_when=the coincident lands and every later findProfiles throws (0
  // profiles, Extrude fails); why_new=only drawing such a spline was refused; seam=none; no_claim=a drag that passes
  // through such a state on its way
  it("refuses an edit that puts two of its points on one another, and keeps its region", () => {
    const ops = open();
    must(ops.sketch.splineFitPoint({ points: [[0, 0], [10, 0], [10, 10], [0, 10]], periodic: true }, meta(ops, "a closed spline")));
    expect(refused(ops.sketch.constraintCoincident({ a: "s1.p1", b: "s1.p2" }, meta(ops, "two points together")), "BadParams").what).toContain("spline s1");
    expect(refused(ops.sketch.move({ entities: ["s1.p1"], translate: [0, 10] }, meta(ops, "onto the next")), "BadParams").what).toContain("spline s1");
    expectClose(areas(ops)[0]!, 152.49999999999997, 1e-9);
    const open2 = open();
    must(open2.sketch.splineFitPoint({ points: [[0, 0], [10, 10], [20, 0]] }, meta(open2, "an open spline")));
    expect(refused(open2.sketch.constraintCoincident({ a: "s1.start", b: "s1.p1" }, meta(open2, "together")), "BadParams").what).toContain("two consecutive points of spline s1");
  });

  // Value: protects=a periodic spline's closing argument makes nothing when it lands on the first point; fails_when="mid:" or
  // "on:" makes its point and constraint before the closing check drops it, leaving a stray held point; why_new=the closing
  // test above closes on a point id; seam=none; no_claim=a closing argument a hair past CONNECT_TOL
  it("closed with the same \"mid:\" point it starts on, it leaves no stray point or constraint", () => {
    const ops = open();
    // Off the origin, which would hold the midpoint too.
    must(ops.sketch.line({ points: [[-10, 50], [10, 50]] }, meta(ops, "a line")));
    const before = { points: view(ops).points.length, constraints: view(ops).constraints.length };
    const r = must(ops.sketch.splineFitPoint({ points: ["mid:l1", [10, 60], [0, 70], [-10, 60], "mid:l1"], periodic: true }, meta(ops, "closed on the midpoint")));
    // One point at the midpoint and three fit points; one midpoint constraint.
    expect(view(ops).points.length - before.points).toBe(4);
    expect(view(ops).constraints.length - before.constraints).toBe(1);
    expect(r.created!.points).toHaveLength(4);
    const s = spline(ops, "s1");
    expect(s.points[0]).toBe(s.points.at(-1));
  });

  // Value: protects=a periodic spline counts its closing point among its 500, and says so; fails_when=500 distinct points pass
  // the params check and fail inside with the cyclic-samples message; why_new=only open splines were tried at the limit;
  // seam=none; no_claim=a document holding a 501-point periodic spline from an older build
  it("takes 499 distinct points closed, and refuses 500 with why", () => {
    const ring = (n: number) => Array.from({ length: n }, (_, i) => [50 * Math.cos((2 * Math.PI * i) / n), 50 * Math.sin((2 * Math.PI * i) / n)] as [number, number]);
    const ops = open();
    must(ops.sketch.splineFitPoint({ points: ring(499), periodic: true }, meta(ops, "499 round")));
    expect(spline(ops, "s1").points).toHaveLength(500);
    expect(refused(ops.sketch.splineFitPoint({ points: ring(500).map(([x, y]) => [x + 200, y] as [number, number]), periodic: true }, meta(ops, "500 round")), "BadParams").what).toContain("takes up to 499 points");
  });

  // Value: protects=a closed curve's self-crossings come back with both parameters in [0, n), however near its seam;
  // fails_when=Newton's step past the seam is kept, and the profile finder's stops overlap; why_new=the figure-eights above
  // cross far from the seam; seam=none; no_claim=a crossing exactly on a sample (found once, at 0)
  it("a figure-eight crossing itself at its first point gives its crossing parameters within one turn", () => {
    for (const dx of [-1e-4, -1e-8, 1e-8, 1e-4]) {
      for (const dy of [0, 1e-3, -1e-3]) {
        const m = emptySketch();
        const s = addSpline(m, [[15 + dx, dy], [20, -10], [30, 0], [20, 10], [10, -10], [0, 0], [10, 10]].map((p) => ({ pos: p as [number, number] })), false, 3, true);
        const pieces = splinePieces(m, s);
        const x = freeSelfCrossings({ pieces, closed: true }, { left: 1e9 }, 100)!;
        expect(x).toHaveLength(1);
        for (const c of x) for (const u of [c.u, c.v]) expect(u >= 0 && u < pieces.length).toBe(true);
        expect(findProfiles(m).profiles).toHaveLength(2);
      }
    }
  });
});
