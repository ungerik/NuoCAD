// Ellipses in the sketcher, ported from solidcraft's crates/engine/src/cmd/sketch_create.rs (ellipse) and
// crates/sketch/src/model.rs (CurveKind::Ellipse, exact_segs), called through PilotCadOps as an agent would. Expected
// values are analytic (π·a·b, the ellipse's implicit equation, a tangent line's touch) or upstream tests' own:
// ellipse_splines_conic (sketch_modify_tests.rs), drawing_commands_return_the_ids_they_create (sketch_ids_tests.rs).

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import { DocumentLog } from "../src/log/document.js";
import { Replayer } from "../src/ops/replay.js";
import { SPLINE_UNCUT } from "../src/sketch/modify.js";
import { addEllipse, addLine, addPoint, emptySketch, type SketchEllipse } from "../src/sketch/model.js";
import { findProfiles, loopPolyline } from "../src/sketch/profiles.js";
import { expectClose, kernel, meta, must, refused, solver } from "./support.js";

function open(): PilotCadOps {
  const ops = new PilotCadOps(kernel, solver);
  must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
  return ops;
}

const view = (ops: PilotCadOps) => ops.sketches().at(-1)!;
const pos = (ops: PilotCadOps, id: string) => view(ops).points.find((p) => p.id === id)!.pos;
const ellipse = (ops: PilotCadOps, id = "e1") => view(ops).curves.find((c) => c.id === id) as SketchEllipse;
const dof = (r: { evaluation: { sketch?: unknown } }) => (r.evaluation.sketch as { dof: number }).dof;
/** How far `q` is off the ellipse's implicit equation (0 on the curve). */
function offEllipse(ops: PilotCadOps, q: readonly [number, number], id = "e1"): number {
  const e = ellipse(ops, id), c = pos(ops, e.center), mj = pos(ops, e.major);
  const a = Math.hypot(mj[0] - c[0], mj[1] - c[1]), ux = [(mj[0] - c[0]) / a, (mj[1] - c[1]) / a] as const;
  const x = (q[0] - c[0]) * ux[0] + (q[1] - c[1]) * ux[1], y = -(q[0] - c[0]) * ux[1] + (q[1] - c[1]) * ux[0];
  return (x / a) ** 2 + (y / e.r) ** 2 - 1;
}

describe("sketch.ellipse", () => {
  it("upstream ellipse_splines_conic: centre, major end and a minor point; its region is π·a·b exactly", () => {
    const ops = open();
    const r = must(ops.sketch.ellipse({ center: [0, 0], major: [10, 0], minor: [0, 4] }, meta(ops, "an ellipse")));
    expect(r.created!.curves[0]).toBe("e1");
    expect(ellipse(ops)).toMatchObject({ type: "ellipse", center: "e1.center", major: "e1.major", r: 4 });
    // Its axes are construction lines through the centre: they bound nothing.
    expect(view(ops).curves.filter((c) => c.type === "line").every((c) => c.construction)).toBe(true);
    // Upstream compares its chorded area with 2e-3; the exact quarters give π·10·4.
    expect(view(ops).profiles).toHaveLength(1);
    expectClose(view(ops).profiles[0]!.area, Math.PI * 40, 1e-9);
    // The centre on the origin: the ellipse's 5 degrees of freedom less the centre's two.
    expect(dof(r)).toBe(3);
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 10 }, meta(ops, "10 mm")));
    expectClose(ops.getState().bodies[0]!.measures.volume_mm3, Math.PI * 400, 1e-6);
  });

  // Value: protects=a line cutting an ellipse off its axes leaves exact rational pieces, and the cap extrudes to its area;
  // fails_when=a rational quarter cut inside its span (freeSub's homogeneous de Casteljau) or its weights in the kernel's
  // B-spline go wrong; why_new=only whole ellipses were extruded; seam=none; no_claim=two ellipses crossing.
  it("a line across it off the centre cuts a cap of the exact area, and the cap extrudes", () => {
    const ops = open();
    must(ops.sketch.ellipse({ center: [0, 0], major: [10, 0], minor_radius: 4, axes: false }, meta(ops, "an ellipse")));
    must(ops.sketch.line({ points: [[-20, 2], [20, 2]] }, meta(ops, "a line across it")));
    // The cap above y = c is a/b times the circle of radius b's: (a/b)(b² acos(c/b) − c√(b² − c²)) = 40π/3 − 10√3.
    const cap = (40 * Math.PI) / 3 - 10 * Math.sqrt(3);
    expectClose(view(ops).profiles.map((p) => p.area).sort((a, b) => a - b), [cap, 40 * Math.PI - cap], 1e-9);
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 10, profiles: [{ point: [0, 3] }] }, meta(ops, "the cap")));
    expectClose(ops.getState().bodies[0]!.measures.volume_mm3, cap * 10, 1e-6);
  });

  it("a point constrained onto it lands on the exact curve (upstream ellipse_splines_conic)", () => {
    const ops = open();
    must(ops.sketch.ellipse({ center: [0, 0], major: [10, 0], minor: [0, 4] }, meta(ops, "an ellipse")));
    must(ops.sketch.point({ point: [3, 5] }, meta(ops, "a point")));
    must(ops.sketch.constraintCoincident({ a: "p4", b: "e1" }, meta(ops, "onto the ellipse")));
    expect(Math.abs(offEllipse(ops, pos(ops, "p4")))).toBeLessThan(1e-9);
  });

  it("minor_radius and axes: false draw the ellipse alone, with 5 degrees of freedom", () => {
    const ops = open();
    const r = must(ops.sketch.ellipse({ center: [20, 5], major: [30, 15], minor_radius: 3, axes: false }, meta(ops, "a tilted ellipse")));
    expect(view(ops).curves.map((c) => c.id)).toEqual(["e1"]);
    expect(dof(r)).toBe(5);
    expectClose(view(ops).profiles[0]!.area, Math.PI * Math.hypot(10, 10) * 3, 1e-9);
  });

  // Value: protects=a Tangent moves a free ellipse whole, or grows it across, keeping its major axis; fails_when=the mover's
  // first try keeps only its radius (the solver stretched a 10 mm half-axis to 343.6 mm); why_new=the tangent test above holds
  // the ellipse fixed; seam=none; no_claim=least motion in general (the solver is no least-motion solver; two cases pinned)
  it("Tangent to a level line slides a free ellipse whole, and grows one tied to the origin across, its major axis kept", () => {
    for (const [center, axes] of [[[5, 1], true], [[5, 1], false], [[0, 0], true]] as const) {
      const ops = open();
      must(ops.sketch.ellipse({ center: [...center], major: [center[0] + 10, center[1]], minor_radius: 4, axes }, meta(ops, "an ellipse")));
      const l = axes ? "l3" : "l1";
      must(ops.sketch.line({ points: [[-15, 7], [15, 7]] }, meta(ops, "a line above")));
      must(ops.sketch.constraintHorizontalVertical({ line: l }, meta(ops, "level")));
      must(ops.sketch.constraintTangent({ a: l, b: "e1" }, meta(ops, "tangent")));
      const c = pos(ops, "e1.center"), mj = pos(ops, "e1.major");
      // The line stays where it was picked first; the ellipse's axis keeps its 10 mm and its direction.
      expectClose(pos(ops, `${l}.start`), [-15, 7], 1e-9);
      expectClose([mj[0] - c[0], mj[1] - c[1]], [10, 0], 1e-6);
      if (center[0] === 0) {
        expectClose(c, [0, 0], 1e-9);
        expectClose(ellipse(ops).r, 7, 1e-6);
      } else {
        expectClose(ellipse(ops).r, 4, 1e-9);
        expectClose(c[1], 3, 1e-6);
      }
    }
  });

  it("a radius dimension holds its minor radius; a line is held tangent to it", () => {
    const ops = open();
    must(ops.sketch.ellipse({ center: [0, 0], major: [10, 0], minor_radius: 4, axes: false }, meta(ops, "an ellipse")));
    must(ops.sketch.constraintFix({ entities: ["e1.center", "e1.major"] }, meta(ops, "held")));
    must(ops.sketch.dimension({ entities: ["e1"], type: "radius", value: 6 }, meta(ops, "6 across")));
    expectClose(ellipse(ops).r, 6, 1e-9);
    expect(refused(ops.sketch.dimension({ entities: ["e1"], type: "diameter", value: 12 }, meta(ops, "a diameter")), "BadParams").what).toContain("minor radius");
    // A horizontal line above it, made tangent: it comes down onto y = 6.
    must(ops.sketch.line({ points: [[-20, 9], [20, 9]] }, meta(ops, "a line above")));
    must(ops.sketch.constraintHorizontalVertical({ line: "l1" }, meta(ops, "level")));
    must(ops.sketch.constraintTangent({ a: "l1", b: "e1" }, meta(ops, "tangent")));
    expectClose(pos(ops, "l1.start")[1], 6, 1e-6);
  });

  it("the radius across may be the larger one: the drawn major end is then the solver's minor vertex", () => {
    const ops = open();
    must(ops.sketch.ellipse({ center: [0, 0], major: [4, 0], minor_radius: 10, axes: false }, meta(ops, "taller than wide")));
    must(ops.sketch.constraintFix({ entities: ["e1.center", "e1.major"] }, meta(ops, "held")));
    must(ops.sketch.dimension({ entities: ["e1"], type: "radius", value: 12 }, meta(ops, "12 across")));
    expectClose(ellipse(ops).r, 12, 1e-6);
    expectClose(view(ops).profiles[0]!.area, Math.PI * 4 * 12, 1e-6);
  });

  it("refuses what is not ported, with why: Equal, Concentric, tangency to a circle, Trim, Break, Extend", () => {
    const ops = open();
    must(ops.sketch.ellipse({ center: [0, 0], major: [10, 0], minor_radius: 4 }, meta(ops, "an ellipse")));
    must(ops.sketch.circleCenter({ center: [30, 0], radius: 4 }, meta(ops, "a circle")));
    refused(ops.sketch.constraintEqual({ a: "e1", b: "c1" }, meta(ops, "equal")), "BadParams");
    refused(ops.sketch.constraintConcentric({ a: "e1", b: "c1" }, meta(ops, "concentric")), "BadParams");
    expect(refused(ops.sketch.constraintTangent({ a: "e1", b: "c1" }, meta(ops, "tangent")), "BadParams").what).toContain("tangent to a line only");
    must(ops.sketch.line({ points: [[0, -10], [0, 10]] }, meta(ops, "across it")));
    expect(refused(ops.sketch.break({ curve: "e1", points: [[10, 0], [0, 4]] }, meta(ops, "break it")), "BadParams").what).toContain(SPLINE_UNCUT);
    refused(ops.sketch.trim({ curve: "e1", at: [10, 0] }, meta(ops, "trim it")), "BadParams");
    // A line across it is cut where it crosses: the line's piece inside goes.
    must(ops.sketch.trim({ curve: "l3", at: [0, 0] }, meta(ops, "the line inside")));
    const ends = view(ops).curves.filter((c) => c.type === "line" && !c.construction).flatMap((c) => (c.type === "line" ? [pos(ops, c.start), pos(ops, c.end)] : []));
    expect(ends.some((q) => Math.abs(q[1] - 4) < 1e-9)).toBe(true);
  });

  it("refuses a minor point outside the major span, a zero axis, both minor forms and an expression", () => {
    const ops = open();
    expect(refused(ops.sketch.ellipse({ center: [0, 0], major: [10, 0], minor: [12, 3] }, meta(ops, "outside")), "BadParams").what).toContain("within the major axis span");
    refused(ops.sketch.ellipse({ center: [0, 0], major: [0, 0], minor_radius: 3 }, meta(ops, "no axis")), "BadParams");
    refused(ops.sketch.ellipse({ center: [0, 0], major: [10, 0], minor: [0, 3], minor_radius: 3 }, meta(ops, "both")), "BadParams");
    refused(ops.sketch.ellipse({ center: [0, 0], major: [10, 0], minor_radius: "d1 / 2" as never }, meta(ops, "an expression")), "BadParams");
    expect(view(ops).curves).toHaveLength(0);
  });

  it("mirror and drag take it whole; it replays after an earlier amend", () => {
    const ops = open();
    const first = must(ops.sketch.line({ points: [[-20, -10], [20, -10]] }, meta(ops, "a mirror line")));
    must(ops.sketch.ellipse({ center: [0, 5], major: [10, 5], minor_radius: 3, axes: false }, meta(ops, "an ellipse")));
    const m = must(ops.sketch.mirror({ entities: ["e1"], line: "l1" }, meta(ops, "mirrored")));
    const copy = m.created!.curves[0]!;
    expect(copy).toBe("e2");
    expectClose(pos(ops, ellipse(ops, copy).center), [0, -25], 1e-9);
    must(ops.sketch.drag({ entity: "e1", to: [5, 10] }, meta(ops, "dragged")));
    expectClose(ellipse(ops).r, 3, 1e-6);
    must(ops.amend(first.feature!, { points: [[-20, -12], [20, -12]] }, meta(ops, "lower")));
    const log = new DocumentLog();
    for (const e of ops.entries()) log.append(e.entry);
    const fresh = [...new Replayer(kernel, solver).replay(log.fold()).sketches.values()][0]!;
    expect(fresh.model.curves).toEqual(view(ops).curves);
  });

  // Value: protects=a radius dimension past the other half-axis makes the ellipse taller (or flatter) than drawn, and a drag
  // of the major end inside the radius across keeps that radius; fails_when=the solver layout chosen before the solve refuses
  // the dimension as a conflict or shrinks the radius; why_new=the tests above stay on one side of the axis; seam=none;
  // no_claim=both ellipses of a sketch crossing at once in opposite directions (one retry flips every ellipse)
  it("a radius dimension takes the radius across past the major half-axis either way, and a drag of the major end keeps it", () => {
    for (const [r0, a, to] of [[4, 10, 12], [10, 4, 2]] as const) {
      const ops = open();
      must(ops.sketch.ellipse({ center: [0, 0], major: [a, 0], minor_radius: r0, axes: false }, meta(ops, "an ellipse")));
      must(ops.sketch.constraintFix({ entities: ["e1.center", "e1.major"] }, meta(ops, "held")));
      must(ops.sketch.dimension({ entities: ["e1"], type: "radius", value: to }, meta(ops, "across the other way")));
      expectClose(ellipse(ops).r, to, 1e-6);
      expectClose(view(ops).profiles[0]!.area, Math.PI * a * to, 1e-6);
    }
    const ops = open();
    // Off the origin: a centre both fixed and tied to the origin is redundant, and the solver fails the harder steps of such
    // a sketch whatever its curves.
    must(ops.sketch.ellipse({ center: [20, 20], major: [30, 20], minor_radius: 6, axes: false }, meta(ops, "an ellipse")));
    must(ops.sketch.constraintFix({ entities: ["e1.center"] }, meta(ops, "its centre held")));
    must(ops.sketch.dimension({ entities: ["e1"], type: "radius", value: 6 }, meta(ops, "6 across")));
    must(ops.sketch.drag({ entity: "e1.major", to: [23, 20] }, meta(ops, "the major end in")));
    expectClose(ellipse(ops).r, 6, 1e-6);
    expectClose(pos(ops, "e1.major"), [23, 20], 1e-6);
  });

  // Value: protects=an edit that puts an ellipse's major end on its centre is refused, and the sketch keeps solving; fails_when=the
  // move commits, NaN reaches the solver and every later solve fails; why_new=only drawing a zero axis was refused; seam=none;
  // no_claim=a solve that would shrink the axis (collapsed() measures it)
  it("refuses a move that puts its major end on its centre", () => {
    const ops = open();
    must(ops.sketch.ellipse({ center: [50, 50], major: [60, 50], minor_radius: 4, axes: false }, meta(ops, "an ellipse")));
    expect(refused(ops.sketch.move({ entities: ["e1.major"], translate: [-10, 0] }, meta(ops, "onto the centre")), "BadParams").what).toContain("no major axis");
    must(ops.sketch.dimension({ entities: ["e1"], type: "radius", value: 3 }, meta(ops, "still solves")));
    expectClose(ellipse(ops).r, 3, 1e-6);
  });

  // Value: protects=the other layout is tried for one ellipse at a time, so an ellipse the step never touches keeps its shape;
  // fails_when=the retry flips every ellipse and reseeds an untouched one (its radius 4 became 20); why_new=the tests above
  // have one ellipse; seam=none; no_claim=two ellipses that both need the other layout in one solve
  it("a tangency that needs one ellipse to grow past its axis leaves another ellipse as it was", () => {
    const ops = open();
    must(ops.sketch.ellipse({ center: [0, 0], major: [10, 0], minor_radius: 4, axes: false }, meta(ops, "an ellipse")));
    must(ops.sketch.ellipse({ center: [50, 0], major: [60, 0], minor_radius: 4, axes: false }, meta(ops, "another apart")));
    must(ops.sketch.constraintFix({ entities: ["e1.center", "e1.major"] }, meta(ops, "the first held")));
    must(ops.sketch.line({ points: [[-20, 12], [20, 12]] }, meta(ops, "a line above")));
    must(ops.sketch.constraintFix({ entities: ["l1.start", "l1.end"] }, meta(ops, "held")));
    must(ops.sketch.constraintTangent({ a: "l1", b: "e1" }, meta(ops, "tangent")));
    expectClose(ellipse(ops).r, 12, 1e-6);
    expectClose(ellipse(ops, "e2").r, 4, 1e-9);
    expectClose(pos(ops, "e2.major"), [60, 0], 1e-9);
  });

  // Value: protects=two ellipses crossing off a sample point cut each other at each exact crossing once; fails_when=the rough
  // sampled crossing is kept beside the refined one (a false vertex 2.5e-3 mm away: 4 regions, the lens lost); why_new=the
  // crossings in the tests above fall on samples, where the two coincide; seam=none; no_claim=crossings that only touch
  it("two ellipses crossing off a sample point make five regions, those in each ellipse summing to its pi*a*b", () => {
    const m = emptySketch();
    addEllipse(m, { pos: [0, 0] }, { pos: [10, 0] }, 4);
    addEllipse(m, { pos: [3, 1.7] }, { pos: [6, 11] }, 3.3);
    const regions = findProfiles(m).profiles;
    expect(regions).toHaveLength(5);
    // Inside an ellipse (its implicit equation, to rounding): every boundary point of the region.
    const inside = (c: readonly [number, number], mj: readonly [number, number], r: number) => (q: readonly [number, number]) => {
      const a = Math.hypot(mj[0] - c[0], mj[1] - c[1]), u = [(mj[0] - c[0]) / a, (mj[1] - c[1]) / a] as const;
      const x = (q[0] - c[0]) * u[0] + (q[1] - c[1]) * u[1], y = -(q[0] - c[0]) * u[1] + (q[1] - c[1]) * u[0];
      return (x / a) ** 2 + (y / r) ** 2 <= 1 + 1e-6;
    };
    const within = (test: (q: readonly [number, number]) => boolean) => regions.filter((p) => loopPolyline(p.outer).every(test)).reduce((s, p) => s + p.area, 0);
    expectClose(within(inside([0, 0], [10, 0], 4)), Math.PI * 10 * 4, 1e-6);
    expectClose(within(inside([3, 1.7], [6, 11], 3.3)), Math.PI * Math.hypot(3, 9.3) * 3.3, 1e-6);
  });

  // Value: protects=a failed solve flips first the ellipse a constraint names, so a ninth ellipse's tangency holds; fails_when=the
  // retry tries only the first eight ellipses in sketch order; why_new=the two-ellipse test above names the first; seam=none;
  // no_claim=two ellipses that both need the other layout in one solve
  it("a tangency on a ninth ellipse that must grow past its axis holds, eight others left as they were", () => {
    const ops = open();
    for (let i = 0; i < 8; i++) must(ops.sketch.ellipse({ center: [30 * i + 100, 0], major: [30 * i + 110, 0], minor_radius: 4, axes: false }, meta(ops, `ellipse ${i + 1}`)));
    must(ops.sketch.ellipse({ center: [0, 0], major: [10, 0], minor_radius: 4, axes: false }, meta(ops, "the ninth")));
    must(ops.sketch.constraintFix({ entities: ["e9.center", "e9.major"] }, meta(ops, "held")));
    must(ops.sketch.line({ points: [[-20, 12], [20, 12]] }, meta(ops, "a line above")));
    must(ops.sketch.constraintFix({ entities: ["l1.start", "l1.end"] }, meta(ops, "held")));
    must(ops.sketch.constraintTangent({ a: "l1", b: "e9" }, meta(ops, "tangent")));
    expectClose(ellipse(ops, "e9").r, 12, 1e-6);
    for (let i = 1; i <= 8; i++) expectClose(ellipse(ops, `e${i}`).r, 4, 1e-9);
  });
});

describe("ellipses the third review pass found faults in", () => {
  // Value: protects=a drag of an ellipse's major end (or centre) keeps its radius across, past it either way, with axes
  // or without; fails_when=nothing holds the solver's free minor radius in the drag and the layout reseeds it (r went 4 -> 0.8,
  // and 15 -> 22.9); why_new=the drag test above holds r with a radius dimension; seam=none; no_claim=a drag of a minor
  // axis end, which is meant to change r
  it("a drag of its major end keeps its radius across, with or without axes, inside it or past it", () => {
    // The centre on the origin, which holds it.
    for (const axes of [false, true]) {
      for (const [r, to] of [[4, [2, 0]], [4, [4, 0]], [15, [20, 0]], [4, [7, 5]]] as const) {
        const ops = open();
        must(ops.sketch.ellipse({ center: [0, 0], major: [10, 0], minor_radius: r, axes }, meta(ops, "an ellipse")));
        must(ops.sketch.drag({ entity: "e1.major", to: [...to] }, meta(ops, "the major end")));
        expectClose(pos(ops, "e1.major"), [...to], 1e-6);
        expectClose(ellipse(ops).r, r, 1e-6);
      }
    }
    const ops = open();
    must(ops.sketch.ellipse({ center: [20, 20], major: [30, 20], minor_radius: 4, axes: false }, meta(ops, "an ellipse")));
    must(ops.sketch.drag({ entity: "e1.center", to: [28, 20] }, meta(ops, "its centre")));
    expectClose(pos(ops, "e1.center"), [28, 20], 1e-6);
    expectClose(ellipse(ops).r, 4, 1e-6);
  });

  // Value: protects=a selection dragged together holds an ellipse's radius across as dragging it alone does; fails_when=the
  // group path holds circles' radii only (r went 4 -> 0.94 with the major end dragged in, a line along) or a tangency
  // reseeds it; why_new=only single-entity drags of an ellipse were tested; seam=none; no_claim=a selection that moves a
  // point only coincident with its major end
  it("dragged with other geometry, by its major end or whole with a line tangent to it, it keeps its radius across", () => {
    const by = open();
    must(by.sketch.ellipse({ center: [20, 20], major: [30, 20], minor_radius: 4, axes: false }, meta(by, "an ellipse")));
    must(by.sketch.line({ points: [[60, 0], [70, 0]] }, meta(by, "a line apart")));
    must(by.sketch.drag({ entity: "e1.major", to: [22, 20], with: ["l1"] }, meta(by, "its major end in, the line along")));
    expectClose(pos(by, "e1.major"), [22, 20], 1e-6);
    expectClose(ellipse(by).r, 4, 1e-6);
    const ops = open();
    must(ops.sketch.ellipse({ center: [20, 20], major: [30, 20], minor_radius: 4, axes: false }, meta(ops, "an ellipse")));
    must(ops.sketch.line({ points: [[0, 26], [40, 26]] }, meta(ops, "a line above")));
    must(ops.sketch.constraintTangent({ a: "l1", b: "e1" }, meta(ops, "tangent")));
    const r = ellipse(ops).r;
    must(ops.sketch.drag({ entity: "e1", to: [25, 25], with: ["l1"] }, meta(ops, "both")));
    expectClose(pos(ops, "e1.center"), [25, 25], 1e-6);
    expectClose(ellipse(ops).r, r, 1e-6);
  });

  // Value: protects=a mirrored ellipse's radius across follows its original's; fails_when=Mirror ties circles only and the
  // copy keeps its old radius (e2.r stayed 4 when e1.r went to 6); why_new=the mirror test above changes nothing after;
  // seam=none; no_claim=Equal between an ellipse and a circle (refused)
  it("a mirrored ellipse follows its original's radius across, past its major half-axis too; Equal holds two ellipses", () => {
    const mirrored = () => {
      const ops = open();
      must(ops.sketch.line({ points: [[-20, -10], [20, -10]] }, meta(ops, "a mirror line")));
      must(ops.sketch.constraintFix({ entities: ["l1.start", "l1.end"] }, meta(ops, "held")));
      must(ops.sketch.ellipse({ center: [0, 5], major: [10, 5], minor_radius: 4, axes: false }, meta(ops, "an ellipse")));
      must(ops.sketch.mirror({ entities: ["e1"], line: "l1" }, meta(ops, "mirrored")));
      return ops;
    };
    // 12 is past the major half-axis 10: the original solves in the other layout while its copy starts in its own.
    for (const r of [6, 12]) {
      const ops = mirrored();
      must(ops.sketch.dimension({ entities: ["e1"], type: "radius", value: r }, meta(ops, `${r} across`)));
      expectClose(ellipse(ops).r, r, 1e-6);
      expectClose(ellipse(ops, "e2").r, r, 1e-6);
    }
    const ops = mirrored();
    must(ops.sketch.ellipse({ center: [60, 0], major: [70, 0], minor_radius: 3, axes: false }, meta(ops, "a third")));
    must(ops.sketch.constraintEqual({ a: "e3", b: "e1" }, meta(ops, "equal")));
    expectClose(ellipse(ops, "e3").r, ellipse(ops).r, 1e-6);
    // Both half-axes are equal, not the one across alone.
    const along = (e: string) => Math.hypot(...[0, 1].map((i) => pos(ops, `${e}.major`)[i]! - pos(ops, `${e}.center`)[i]!));
    expectClose(along("e3"), along("e1"), 1e-6);
    // Two ellipses both wider across than along their axes: held at different lengths along they cannot be equal.
    must(ops.sketch.ellipse({ center: [0, 80], major: [4, 80], minor_radius: 6, axes: false }, meta(ops, "wide")));
    must(ops.sketch.ellipse({ center: [30, 80], major: [33, 80], minor_radius: 8, axes: false }, meta(ops, "wider")));
    must(ops.sketch.constraintFix({ entities: ["e4.center", "e4.major", "e5.center", "e5.major"] }, meta(ops, "axes held")));
    must(ops.sketch.dimension({ entities: ["e4"], type: "radius", value: 7 }, meta(ops, "7 across")));
    expect(refused(ops.sketch.constraintEqual({ a: "e5", b: "e4" }, meta(ops, "equal")), "BadParams").what).toContain("fixed");
    must(ops.sketch.constraintFix({ entity: "e5.major", fixed: false }, meta(ops, "its major end let go")));
    must(ops.sketch.constraintEqual({ a: "e5", b: "e4" }, meta(ops, "equal")));
    expectClose([ellipse(ops, "e4").r, ellipse(ops, "e5").r], [7, 7], 1e-6);
    expectClose([along("e4"), along("e5")], [4, 4], 1e-6);
    must(ops.sketch.circleCenter({ center: [0, 60], radius: 3 }, meta(ops, "a circle")));
    expect(refused(ops.sketch.constraintEqual({ a: "e1", b: "c1" }, meta(ops, "to a circle")), "BadParams").what).toContain("another ellipse only");
  });

  // Value: protects=a side touching an ellipse at its major end, where its parameter wraps round, is found as a touch as it is
  // at the other end of its axis; fails_when=the touch search starts at the second sample and the two corners either side of
  // the touch merge into one region (6.23 for two of 3.12); why_new=touch tests sit off the seam; seam=none; no_claim=a
  // touch more than the profile tolerance off
  it("a side touching it at its major end cuts it as a side touching the other end, or crossing it a hair, does", () => {
    const regions = (side: 1 | -1, eps: number) => {
      const m = emptySketch();
      addEllipse(m, { pos: [0, 0] }, { pos: [10, 0] }, 4);
      const x = (10 + eps) * side;
      const q = [[0, -3], [x, -3], [x, 3], [0, 3]].map((p) => addPoint(m, p as [number, number]).id);
      q.forEach((id, i) => addLine(m, id, q[(i + 1) % 4]!));
      return findProfiles(m).profiles.map((p) => p.area).sort((a, b) => a - b);
    };
    const crossing = regions(1, -1e-10);
    expect(crossing).toHaveLength(4);
    for (const side of [1, -1] as const) {
      for (const eps of [1e-10, 1e-12, -1e-10]) {
        // The seam end cuts as the other end does, to the last digits.
        expectClose(regions(side, eps), regions(1, eps), 1e-9);
        // Crossing a hair, the two crossings 4e-5 mm apart are one vertex (hairline pairs contracted, upstream #14520,
        // ported by #22), so crossing and touching agree to the scale of that join (1e-4 mm), not exactly.
        expectClose(regions(side, eps), crossing, 1e-4);
      }
    }
  });

  // Value: protects=an ellipse drawn as a circle keeps its radius through later solves; fails_when=its seed of half the axis
  // is all that holds the solver's minor radius, and the next edit halves it (10 -> 5; with axes it jumped to 8.18);
  // why_new=found while fixing the drags above, every test drew r apart from a; seam=none; no_claim=dragging it out of a
  // circle (the drag tests above)
  it("drawn as a circle, it stays one through the next edit, with axes or without", () => {
    for (const axes of [false, true]) {
      const ops = open();
      must(ops.sketch.ellipse({ center: [20, 20], major: [30, 20], minor_radius: 10, axes }, meta(ops, "a round ellipse")));
      must(ops.sketch.line({ points: [[0, 0], [5, 5]] }, meta(ops, "a line apart")));
      expectClose(ellipse(ops).r, 10, 1e-6);
      expectClose(pos(ops, "e1.major"), [30, 20], 1e-6);
    }
  });

  // Value: protects=an ellipse whose radius across lands an ulp past its half-axis (a minor point snapped onto the
  // circle) stays a circle; fails_when=layoutFor puts it in the layout where the radius across is the solver's major radius,
  // seeded a tenth past the axis with nothing pulling it back, and the next edit reads 11 for 10; why_new=code review of
  // #21; seam=none; no_claim=a radius across further past the axis (the tests above).
  it("drawn a hair past a circle, it stays one through the next edit", () => {
    for (const axes of [false, true]) {
      const ops = open();
      must(ops.sketch.ellipse({ center: [0, 0], major: [10, 0], minor_radius: 10.000000000000002, axes }, meta(ops, "a near-circle")));
      must(ops.sketch.line({ points: [[30, 0], [35, 5]] }, meta(ops, "a line apart")));
      expectClose(ellipse(ops).r, 10, 1e-6);
      expectClose(pos(ops, "e1.major"), [10, 0], 1e-6);
    }
  });

  // Value: protects=Break on an ellipse crossed once says why it is refused; fails_when=the circle check (a closed curve
  // needs two cuts) runs first and names a circle the user does not have; why_new=code review of #21; seam=none.
  it("Break where one line crosses it is refused as an ellipse, not as a circle", () => {
    const ops = open();
    must(ops.sketch.ellipse({ center: [0, 0], major: [10, 0], minor_radius: 4, axes: false }, meta(ops, "an ellipse")));
    must(ops.sketch.line({ points: [[5, -10], [5, 0]], connect: false }, meta(ops, "a line into it, crossing once")));
    expect(refused(ops.sketch.break({ curve: "e1", at: [-10, 0] }, meta(ops, "break it")), "BadParams").what).toContain(SPLINE_UNCUT);
  });
});

describe("an ellipse whose centre is dimensioned", () => {
  // Value: protects=a dimension from an ellipse's centre to fixed geometry (the sketch's y axis here) keeps the ellipse's
  // size as upstream's least-change solve does: with its axes it moves whole, without them only the centre moves, its
  // major end and minor radius staying (sketchops ellipseCentreHold); fails_when=the dimension is solved with nothing held
  // and the solver's focus-and-radius encoding reshapes it (TODOS "Sketch: what the 2026-11-22 round left": the 8 × 4
  // ellipse at [60, 32] ended 5.23 × 4.83 with its centre at x = 70, and x = 50 was refused); why_new=that entry;
  // seam=sketchops ellipseCentreHold, replay solveEdit's tries; no_claim=a centre moved past the major end within the
  // minor radius without axes (the axis turns there).
  it("moves an ellipse with its axes whole, and one without its axes by its centre alone, keeping the minor radius", () => {
    for (const value of [50, 70]) {
      const ops = open();
      must(ops.sketch.ellipse({ center: [60, 32], major: [68, 32], minor_radius: 4 }, meta(ops, "an ellipse with its axes")));
      must(ops.sketch.dimension({ entities: ["e1.center", "y"], value }, meta(ops, `its centre ${value} from y`)));
      expect(view(ops).report, String(value)).toMatchObject({ status: "ok", redundant: [] });
      const c = pos(ops, "e1.center"), mj = pos(ops, "e1.major");
      expect(c[0]).toBeCloseTo(value, 9);
      expect(Math.abs(c[1] - 32), `${value}: it slides along x`).toBeLessThan(1e-2);
      expectClose([mj[0] - c[0], mj[1] - c[1]], [8, 0], 1e-6);
      expect(ellipse(ops).r).toBeCloseTo(4, 6);
      // Undo and redo replay the recorded hold: the same place.
      must(ops.edit.undo(meta(ops, "back")));
      must(ops.edit.redo(meta(ops, "forward")));
      expectClose(pos(ops, "e1.major"), mj, 1e-6);
    }
    for (const [axis, value] of [["y", 50], ["x", 30]] as const) {
      const ops = open();
      must(ops.sketch.ellipse({ center: [60, 32], major: [68, 32], minor_radius: 4, axes: false }, meta(ops, "an ellipse without axes")));
      must(ops.sketch.dimension({ entities: ["e1.center", axis], value }, meta(ops, `its centre ${value} from ${axis}`)));
      expect(view(ops).report.status).toBe("ok");
      expect(pos(ops, "e1.center")[axis === "y" ? 0 : 1]).toBeCloseTo(value, 9);
      expectClose(pos(ops, "e1.major"), [68, 32], 1e-9);
      expect(ellipse(ops).r).toBeCloseTo(4, 9);
    }
  });

  // Value: protects=a dimension from an ellipse's centre to its own major end measures the ellipse's size: the centre and
  // the major end share the change and the minor radius stays, as upstream's least-change solve; fails_when=
  // ellipseCentreHold holds the major end too (the centre slid the whole way, keeping the size), or holds nothing
  // (the solver reshaped the minor radius to 4.28); why_new=/code-review of the ellipse-centre fix; seam=sketchops
  // ellipseCentreHold.
  it("resizes an ellipse when its centre is dimensioned to its own major end", () => {
    for (const axes of [false, true]) {
      const ops = open();
      must(ops.sketch.ellipse({ center: [60, 32], major: [68, 32], minor_radius: 4, axes }, meta(ops, "an ellipse")));
      must(ops.sketch.dimension({ entities: ["e1.center", "e1.major"], value: 10 }, meta(ops, "its major radius 10")));
      expect(view(ops).report.status, String(axes)).toBe("ok");
      const c = pos(ops, "e1.center"), mj = pos(ops, "e1.major");
      expect(Math.hypot(mj[0] - c[0], mj[1] - c[1])).toBeCloseTo(10, 9);
      // The least change splits the 2 mm between the centre and the major end (the solver moves the end about 0.4 mm),
      // where the hold slid the centre the whole way from a major end that stayed put.
      expect(Math.hypot(mj[0] - 68, mj[1] - 32), `${axes}: the major end moved`).toBeGreaterThan(0.1);
      expect(ellipse(ops).r).toBeCloseTo(4, 6);
    }
  });

  // Value: protects=a point Coincident with an ellipse's major end counts as that end for ellipseCentreHold: a dimension
  // from the centre to it resizes the ellipse as one to e1.major does; fails_when=the own-size test compares point ids
  // only, holds the major end, and the centre slides the whole way (found by the /ship Red Team, reproduced: the major
  // end moved 3.7e-11); why_new=the test above names e1.major itself; seam=sketchops ellipseCentreHold; no_claim=points
  // tied by constraints other than Coincident.
  it("resizes an ellipse when its centre is dimensioned to a point coincident with its major end", () => {
    const ops = open();
    must(ops.sketch.ellipse({ center: [60, 32], major: [68, 32], minor_radius: 4, axes: false }, meta(ops, "an ellipse")));
    must(ops.sketch.line({ points: [[68, 32], [80, 40]], connect: false, infer: false }, meta(ops, "a line from beside it")));
    must(ops.sketch.constraintCoincident({ a: "l1.start", b: "e1.major" }, meta(ops, "the line on its major end")));
    must(ops.sketch.dimension({ entities: ["e1.center", "l1.start"], value: 10 }, meta(ops, "the centre 10 from the line's start")));
    expect(view(ops).report.status).toBe("ok");
    const c = pos(ops, "e1.center"), mj = pos(ops, "e1.major");
    expect(Math.hypot(mj[0] - c[0], mj[1] - c[1])).toBeCloseTo(10, 9);
    expect(Math.hypot(mj[0] - 68, mj[1] - 32), "the major end moved").toBeGreaterThan(0.1);
    expect(ellipse(ops).r).toBeCloseTo(4, 6);
  });
});
