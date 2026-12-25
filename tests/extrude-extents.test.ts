// solid.extrude's extents past a distance: a taper, Through All, Two Sides and To Object (upstream
// crates/doc/src/eval.rs's Extrude arm, extent_sides, second_side and through_all_*; crates/engine/src/cmd/features.rs's
// extrude params, at 0d753a903ace19a2d8c0ddee6f98d845df70b223), called through PilotCadOps as an agent calls them. The
// volumes are analytic: prisms, and frustums V = h/3 (A0 + A1 + √(A0 A1)) for the tapered square (oracle 05's rule).

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import { box, kernel, meta, must, refused, solver } from "./support.js";

const REL = 1e-6;
const close = (got: number, want: number, rel = REL) => expect(Math.abs(got - want)).toBeLessThanOrEqual(rel * Math.max(1, Math.abs(want)));
const tan = (deg: number) => Math.tan((deg * Math.PI) / 180);
/** A square frustum: side `a0` at the start, `a0 + 2 h tan(taper)` at the far end, `h` long. */
const frustum = (a0: number, h: number, taper: number) => {
  const a1 = a0 + 2 * h * tan(taper);
  const [A0, A1] = [a0 * a0, a1 * a1];
  return (h / 3) * (A0 + A1 + Math.sqrt(A0 * A1));
};
const HOLE = Math.PI * 25; // a circle of radius 5

const body = (ops: PilotCadOps, name: string) => ops.getState().bodies.find((b) => b.name === name)!.measures;
const opParams = (ops: PilotCadOps, step: string) => (ops.entries().map((e) => e.entry).find((e) => e.kind === "op" && e.stepId === step) as { params: Record<string, unknown> }).params;

/** A 40 × 40 square centred on the origin of XY (oracle 05's profile), its sketch finished. */
function square(ops: PilotCadOps, plane: unknown = "XY") {
  must(ops.sketch.create({ plane }, meta(ops, "the square's sketch")));
  must(ops.sketch.rectangleTwoPoint({ p0: [-20, -20], p1: [20, 20] }, meta(ops, "the square")));
  must(ops.sketch.finish({}, meta(ops, "done")));
}

type Extents = Parameters<PilotCadOps["solid"]["extrude"]>[0];

/** A closed polygon on XY, its sketch finished. */
function outlined(ops: PilotCadOps, points: [number, number][]) {
  must(ops.sketch.create({ plane: "XY" }, meta(ops, "the outline's sketch")));
  must(ops.sketch.line({ points, closed: true }, meta(ops, "the outline")));
  must(ops.sketch.finish({}, meta(ops, "done")));
}

/** A circle of radius 5 at `center` on `plane`, its sketch finished. */
function circle(ops: PilotCadOps, center: [number, number], plane: unknown = "XY") {
  must(ops.sketch.create({ plane }, meta(ops, "the circle's sketch")));
  must(ops.sketch.circleCenter({ center, radius: 5 }, meta(ops, "a circle")));
  must(ops.sketch.finish({}, meta(ops, "done")));
}

describe("solid.extrude taper", () => {
  // Value: protects=upstream's taper (a real draft of the side walls, positive growing the profile toward the far end) at
  // oracle 05's analytic totals, and the roles of a tapered extrude are a straight one's; fails_when=the walls are scaled
  // instead of drafted (the area moves), the sign flips (the frustum shrinks), or a wall loses its role;
  // why_new=taper was refused before the extent package; seam=GeometryKernel.extrude's span and BRepOffsetAPI_DraftAngle;
  // no_claim=splines and ellipses (refused below).
  it("drafts the walls outward by a positive taper, at oracle 05's totals", () => {
    const ops = new PilotCadOps(kernel, solver);
    square(ops);
    const r = must(ops.solid.extrude({ distance: 30, taper: 10, name: "Frustum" }, meta(ops, "a tapered block")));
    expect(r.evaluation.status).toBe("ok");
    const m = body(ops, "Frustum");
    close(m.volume_mm3!, 61814.82595953696);
    close(m.area_mm2, 9676.91517028238);
    close(m.center_of_mass![2], 16.162703882981894);
    close(m.bbox.max[0], 25.28980942125395);
    close(m.bbox.max[2], 30);
    expect(r.faces!.map((f) => f.role).sort()).toEqual(["bottom", "side:l1", "side:l2", "side:l3", "side:l4", "top"].sort());
  });

  // Value: protects=a negative taper shrinks the profile, direction negative drafts the mirrored frustum, and symmetric and
  // Two Sides draft each side from the sketch's plane with its own taper (upstream two_ways: taper2 defaults to taper);
  // fails_when=a side is drafted from the wrong plane, taper2 is ignored or a side's sign flips; why_new=the oracle case
  // above is one positive side; seam=extent.ts extrudeSpan's taper sides; no_claim=none beyond protects.
  it("shrinks by a negative taper and drafts each side of a symmetric or two-sided extrude on its own", () => {
    const one = (params: Record<string, unknown>) => {
      const ops = new PilotCadOps(kernel, solver);
      square(ops);
      must(ops.solid.extrude({ name: "B", ...params }, meta(ops, "a tapered block")));
      return body(ops, "B");
    };
    close(one({ distance: 30, taper: -10 }).volume_mm3!, frustum(40, 30, -10));
    const down = one({ distance: 30, taper: 10, direction: "negative" });
    close(down.volume_mm3!, frustum(40, 30, 10));
    close(down.bbox.min[2], -30);
    close(down.bbox.max[2], 0);
    const sym = one({ distance: 30, extent: "symmetric", taper: 10 });
    close(sym.volume_mm3!, 2 * frustum(40, 15, 10));
    close(sym.bbox.min[2], -15);
    const two = one({ distance: 20, distance2: 10, taper: 5, taper2: -5 });
    close(two.volume_mm3!, frustum(40, 20, 5) + frustum(40, 10, -5));
    close(two.bbox.min[2], -10);
    close(two.bbox.max[2], 20);
    // taper2 left out: the second side leans as the first does.
    close(one({ distance: 20, distance2: 10, taper: 5 }).volume_mm3!, frustum(40, 20, 5) + frustum(40, 10, 5));
  });

  // Value: protects=a circle tapers at any angle, its cone's wall keeping the role of its circle; fails_when=the wall is
  // taken for a cap (a cone's normal is as long as its radius, so from a radius × sin(taper) of about 1 mm on it passed for
  // a cap's, and the extrude was refused as lacking its wall); why_new=found on BenchCAD's tapered knob, 2026-12-22; seam=extrudeTopology's
  // caps; no_claim=none beyond protects.
  it("drafts a circle's wall at any angle", () => {
    for (const [radius, taper] of [[8, -9.293], [8, 9.293], [8, -20], [8, 45], [100, 1], [100, -0.5]] as const) {
      const ops = new PilotCadOps(kernel, solver);
      must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
      must(ops.sketch.circleCenter({ center: [0, 0], radius }, meta(ops, "a circle")));
      must(ops.sketch.finish({}, meta(ops, "done")));
      const r = must(ops.solid.extrude({ distance: 10, taper, name: "Cone" }, meta(ops, "a tapered disc")));
      expect(r.faces!.map((f) => f.role).sort(), `radius ${radius}, ${taper} degrees`).toEqual(["bottom", "side:c1", "top"]);
      const top = radius + 10 * tan(taper);
      close(body(ops, "Cone").volume_mm3!, (Math.PI * 10 * (radius * radius + radius * top + top * top)) / 3);
    }
  });

  // Value: protects=both cones of a disc drafted to two sides are walls of its circle; fails_when=either is taken for a
  // cap; why_new=the two-sided rows above are squares; seam=extrudeTopology's caps; no_claim=none beyond protects.
  it("drafts a circle to two sides", () => {
    const ops = new PilotCadOps(kernel, solver);
    circle(ops, [0, 0]);
    const r = must(ops.solid.extrude({ distance: 20, distance2: 10, taper: 20, name: "Spindle" }, meta(ops, "a disc drafted both ways")));
    expect(r.faces!.map((f) => f.role).sort()).toEqual(["bottom", "side:c1", "side:c1#2", "top"]);
    const cone = (h: number) => {
      const end = 5 + h * tan(20);
      return (Math.PI * h * (25 + 5 * end + end * end)) / 3;
    };
    close(body(ops, "Spindle").volume_mm3!, cone(20) + cone(10));
  });

  // Value: protects=the wall of a tapered round hole keeps the role of its circle; fails_when=the wall is taken for a cap:
  // nothing refuses the extrude then, since the check for a missing wall leaves out profiles with a hole; why_new=the
  // disc above has no hole; seam=extrudeTopology's caps; no_claim=a hole of another shape than a circle.
  it("keeps the role of a round hole's wall", () => {
    for (const taper of [-20, 20]) {
      const ops = new PilotCadOps(kernel, solver);
      must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
      must(ops.sketch.rectangleTwoPoint({ p0: [-20, -20], p1: [20, 20] }, meta(ops, "the square")));
      must(ops.sketch.circleCenter({ center: [0, 0], radius: 8 }, meta(ops, "the hole")));
      must(ops.sketch.finish({}, meta(ops, "done")));
      const r = must(ops.solid.extrude({ distance: 10, taper, name: "Ring" }, meta(ops, "a tapered block with a hole")));
      expect(r.faces!.map((f) => f.role).sort(), `${taper} degrees`).toEqual(["bottom", "side:c1", "side:l1", "side:l2", "side:l3", "side:l4", "top"]);
    }
  });

  // Upstream draft_regressions.rs a_refused_taper_names_the_narrow_part_and_what_builds and
  // a_refused_taper_on_two_sides_names_the_side (#37645): a 0.2 mm strip beside a 2 mm one closes at 0.1 / tan 3° =
  // 1.9081 mm, and what the refusal says builds does.
  it("says where a taper closes the profile, and a distance and a taper that build", () => {
    const narrow = (ops: PilotCadOps) => outlined(ops, [[0, 0], [2, 0], [2, 20], [0.2, 20], [0.2, 40], [0, 40]]);
    const why = (extent: Extents) => {
      const ops = new PilotCadOps(kernel, solver);
      narrow(ops);
      return refused(ops.solid.extrude(extent, meta(ops, "a taper that closes")), "BadParams").what;
    };
    const one = why({ distance: 10, taper: -3 });
    expect(one).toContain("the taper closes the profile before the far end: the profile is 0.2 mm wide there, which closes 1.9081 mm from the start");
    expect(one).toContain("a distance of 1.9042 mm builds, and so does a taper within 0.5717° of straight");
    expect(one).not.toContain("(for");
    for (const extent of [{ distance: 1.9042, taper: -3 }, { distance: 10, taper: -0.5717 }]) {
      const ops = new PilotCadOps(kernel, solver);
      narrow(ops);
      must(ops.solid.extrude(extent, meta(ops, "what the refusal says builds")));
    }
    // On two sides the refusal names the side it was tried on, the first also where that one runs below the plane.
    expect(why({ distance: 10, distance2: 1, taper: -3 })).toMatch(/a distance of 1\.9042 mm builds.* \(for the first side only\)/);
    expect(why({ distance: 10, distance2: 1, direction: "negative", taper: -3 })).toMatch(/\(for the first side only\)/);
    expect(why({ distance: 1.9042, distance2: 10, taper: -3 })).toMatch(/\(for the second side only\)/);
    expect(why({ distance: 20, extent: "symmetric", taper: -3 })).toMatch(/\(for each side\)/);
  });

  // NuoCAD refuses a profile that closes whole, where upstream builds its apex; a triangle has no parallel sides, so no
  // width to name, and closes at its incircle's radius (6-8-10: 2 mm). Outward it is the holes and slots that close.
  it("names an arc, a gap and a closing without a width", () => {
    const why = (draw: (ops: PilotCadOps) => void, taper: number) => {
      const ops = new PilotCadOps(kernel, solver);
      draw(ops);
      return refused(ops.solid.extrude({ distance: 30, taper }, meta(ops, "a taper that closes")), "BadParams").what;
    };
    const depth = (offset: number, taper: number) => +(offset / tan(Math.abs(taper))).toFixed(4);
    expect(why((ops) => square(ops), -40)).toContain(`the profile is 40 mm wide there, which closes ${depth(20, 40)} mm from the start`);
    expect(why((ops) => circle(ops, [0, 0]), -20)).toContain(`the arc there has a radius of 5 mm, which closes ${depth(5, 20)} mm from the start`);
    const triangle = why((ops) => outlined(ops, [[0, 0], [8, 0], [0, 6]]), -20);
    expect(triangle).toContain(`before the far end: it closes ${depth(2, 20)} mm from the start; a distance of `);
    const slotted = (ops: PilotCadOps) => outlined(ops, [[0, 0], [20, 0], [20, 20], [12, 20], [12, 5], [8, 5], [8, 20], [0, 20]]);
    expect(why(slotted, 20)).toContain(`the gap in the profile is 4 mm wide there, which closes ${depth(2, 20)} mm from the start`);
    const ring = (ops: PilotCadOps) => {
      must(ops.sketch.create({ plane: "XY" }, meta(ops, "a ring's sketch")));
      must(ops.sketch.circleCenter({ center: [0, 0], radius: 30 }, meta(ops, "the outside")));
      must(ops.sketch.circleCenter({ center: [0, 0], radius: 5 }, meta(ops, "the hole")));
      must(ops.sketch.finish({}, meta(ops, "done")));
    };
    expect(why(ring, 20)).toContain("the arc there has a radius of 5 mm");
  });

  // OCCT runs a tapered circle's cone on through its tip and lets it widen again, a valid solid of the wrong shape: a new
  // extrude and an edit are refused, a design saved with one keeps its body and says so.
  it("refuses a tapered circle past its tip, and opens a saved one with a warning", () => {
    const ops = new PilotCadOps(kernel, solver);
    circle(ops, [0, 0]);
    const past = "the taper closes the profile before the far end: the arc there has a radius of 5 mm, which closes 13.7374 mm from the start";
    expect(refused(ops.solid.extrude({ distance: 30, taper: -20 }, meta(ops, "past the tip")), "BadParams").what).toContain(past);
    const cone = must(ops.solid.extrude({ distance: 13, taper: -20, name: "Cone" }, meta(ops, "short of the tip")));
    expect(refused(ops.amend(cone.feature!, { distance: 30 }, meta(ops, "past the tip")), "BadParams").what).toContain(past);
    const saved = PilotCadOps.fromEntries(kernel, solver, ops.entries().map(({ entry: e }) => (e.kind === "op" && e.stepId === cone.feature ? { ...e, params: { ...e.params, distance: 30 } } : e)));
    expect(saved.getState().steps.at(-1)).toMatchObject({ status: "ok", warning: expect.stringContaining(past) });
    expect(body(saved, "Cone").volume_mm3).toBeGreaterThan(900);
  });

  // Value: protects=upstream's refusals of a taper it cannot build: one that closes the profile before the far end, one on
  // two sides whose ends lie on one side of the plane, one with the second side Through All; NuoCAD's own of a spline or
  // ellipse wall; nothing lands; fails_when=a failed draft lands as a failed step, or OCCT's message leaks without why;
  // why_new=taper is new; seam=PilotCadOps.solid.extrude's trial; no_claim=upstream's corner rule for splines (not ported).
  it("refuses a taper it cannot build, and lands nothing", () => {
    const ops = new PilotCadOps(kernel, solver);
    square(ops);
    const revision = ops.getState().revision;
    expect(refused(ops.solid.extrude({ distance: 30, taper: -40 }, meta(ops, "too steep")), "BadParams").what).toMatch(/the taper closes the profile before the far end/);
    expect(refused(ops.solid.extrude({ distance: 20, distance2: -5, taper: 5 }, meta(ops, "one side")), "BadParams").what).toMatch(/a taper on two sides whose ends lie on one side of the start/);
    expect(refused(ops.solid.extrude({ distance: 20, through_all2: true, taper: 5 }, meta(ops, "through all")), "BadParams").what).toMatch(/a taper with the second side Through All/);
    expect(refused(ops.solid.extrude({ distance: 20, taper2: 5 }, meta(ops, "no second side")), "BadParams").what).toMatch(/`taper2` goes with `distance2`/);
    expect(refused(ops.solid.extrude({ distance: 20, taper: 90 }, meta(ops, "a wall")), "BadParams").what).toMatch(/between −90 and 90/);
    expect(ops.getState().revision).toBe(revision);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a spline")));
    must(ops.sketch.splineFitPoint({ points: [[0, 0], [10, 5], [20, 0], [10, -8]], periodic: true }, meta(ops, "a closed spline")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    expect(refused(ops.solid.extrude({ distance: 10, taper: 3 }, meta(ops, "a tapered spline")), "BadParams").what).toMatch(/a taper of a profile with a spline or an ellipse/);
  });
});

describe("solid.extrude Through All", () => {
  // Value: protects=upstream's Through All: a cut reaches past every body, read again on every rebuild from the bodies as
  // they stand, so a hole stays through when the body grows; `extent: "through_all"` and `through_all: true` are one;
  // fails_when=the reach is fixed when the step lands (the hole stops at the old height), or the two spellings differ;
  // why_new=through_all was rewritten to a big distance by the oracle translator; seam=replay's extrudeSpanOf;
  // no_claim=bodies outside the cut's targets.
  it("cuts through every body, again after the body grows", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { extrude } = box(ops, { distance: 20 });
    circle(ops, [20, 15]);
    const hole = must(ops.solid.extrude({ through_all: true, operation: "cut" }, meta(ops, "a hole through")));
    expect(hole.evaluation.status).toBe("ok");
    close(body(ops, "Box").volume_mm3!, 40 * 30 * 20 - HOLE * 20);
    must(ops.amend(extrude.feature, { distance: 50 }, meta(ops, "a taller box")));
    close(body(ops, "Box").volume_mm3!, 40 * 30 * 50 - HOLE * 50);
    // The other spelling, symmetric from a plane in the middle, cuts both ways.
    const other = new PilotCadOps(kernel, solver);
    box(other, { distance: 20 });
    circle(other, [20, 15], { origin: [0, 0, 10], x_dir: [1, 0, 0], y_dir: [0, 1, 0] });
    must(other.solid.extrude({ extent: "through_all", direction: "negative", operation: "cut" }, meta(other, "down from the middle")));
    close(body(other, "Box").volume_mm3!, 40 * 30 * 20 - HOLE * 10);
    const both = new PilotCadOps(kernel, solver);
    box(both, { distance: 20 });
    circle(both, [20, 15], { origin: [0, 0, 10], x_dir: [1, 0, 0], y_dir: [0, 1, 0] });
    must(both.solid.extrude({ through_all: true, extent: "symmetric", operation: "cut" }, meta(both, "both ways")));
    close(body(both, "Box").volume_mm3!, 40 * 30 * 20 - HOLE * 20);
  });

  // Value: protects=upstream's reach per operation: a join stops on the bodies' far corner exactly (no margin past the
  // model), a new body runs past it by upstream's margin (max reach × 1.02 + 1), and Through All with no body is
  // upstream's refusal; fails_when=the join leaves material past the model, or the margin drifts from upstream's;
  // why_new=Through All is new; seam=extent.ts extrudeSpan; no_claim=none beyond protects.
  it("stops a join on the model's far corner, runs a new body past it, and needs a body", () => {
    const ops = new PilotCadOps(kernel, solver);
    box(ops, { distance: 20 });
    circle(ops, [60, 15]);
    must(ops.solid.extrude({ through_all: true, operation: "join" }, meta(ops, "a post as tall as the box")));
    close(body(ops, "Box").volume_mm3!, 40 * 30 * 20 + HOLE * 20);
    circle(ops, [80, 15]);
    must(ops.solid.extrude({ through_all: true, name: "Post" }, meta(ops, "a post past the box")));
    close(body(ops, "Post").bbox.max[2], 20 * 1.02 + 1);
    const empty = new PilotCadOps(kernel, solver);
    circle(empty, [0, 0]);
    expect(refused(empty.solid.extrude({ through_all: true }, meta(empty, "nothing to reach")), "BadParams").what).toMatch(/through all needs a body to cut/);
  });
});

describe("solid.extrude Two Sides", () => {
  // Value: protects=upstream's second side: distance2 runs the other way from the first side, a negative one turns it to
  // the first side's way (the span then starts off the plane), and through_all2 reaches past the bodies on the second
  // side; fails_when=second_side's sign drifts, or through_all2 reads the wrong side; why_new=distance2 was refused;
  // seam=extent.ts secondSide; no_claim=a second side To Object (refused as not ported).
  it("runs the second side the other way, turned by a negative distance2, or through all", () => {
    const ops = new PilotCadOps(kernel, solver);
    square(ops);
    must(ops.solid.extrude({ distance: 20, distance2: 10, name: "A" }, meta(ops, "two sides")));
    close(body(ops, "A").bbox.min[2], -10);
    close(body(ops, "A").volume_mm3!, 1600 * 30);
    square(ops, { origin: [100, 0, 0], x_dir: [1, 0, 0], y_dir: [0, 1, 0] });
    must(ops.solid.extrude({ distance: 20, direction: "negative", distance2: 5, name: "B" }, meta(ops, "the other way")));
    close(body(ops, "B").bbox.min[2], -20);
    close(body(ops, "B").bbox.max[2], 5);
    square(ops, { origin: [200, 0, 0], x_dir: [1, 0, 0], y_dir: [0, 1, 0] });
    must(ops.solid.extrude({ distance: 20, distance2: -5, name: "C" }, meta(ops, "a turned second side")));
    close(body(ops, "C").bbox.min[2], 5);
    close(body(ops, "C").bbox.max[2], 20);
    // A cut 5 up from the middle of the box and through all below it.
    const cut = new PilotCadOps(kernel, solver);
    box(cut, { distance: 20 });
    circle(cut, [20, 15], { origin: [0, 0, 10], x_dir: [1, 0, 0], y_dir: [0, 1, 0] });
    must(cut.solid.extrude({ distance: 5, through_all2: true, operation: "cut" }, meta(cut, "a blind hole from below")));
    close(body(cut, "Box").volume_mm3!, 40 * 30 * 20 - HOLE * 15);
  });

  // Value: protects=the second side's refusals in upstream's words: symmetric has no second side, distance2 and
  // through_all2 are one choice, and the second side's To Object is not ported; fails_when=an ambiguous call lands;
  // why_new=Two Sides is new; seam=cadops extentParamsError; no_claim=none beyond protects.
  it("refuses a second side with symmetric, both second sides at once, and to2", () => {
    const ops = new PilotCadOps(kernel, solver);
    square(ops);
    expect(refused(ops.solid.extrude({ distance: 20, extent: "symmetric", distance2: 5 }, meta(ops, "x")), "BadParams").what).toMatch(/not symmetric/);
    expect(refused(ops.solid.extrude({ distance: 20, distance2: 5, through_all2: true }, meta(ops, "x")), "BadParams").what).toMatch(/not both/);
    expect(refused(ops.execute("solid.extrude", { distance: 20, to2: [0, 0, -5] }, meta(ops, "x")), "BadParams").what).toMatch(/second side To Object is not ported/);
    expect(refused(ops.execute("solid.extrude", { distance: 20, start_offset: 2 }, meta(ops, "x")), "BadParams").what).toMatch(/Start Offset is not ported/);
    expect(refused(ops.execute("solid.extrude", { extent: "to_next" }, meta(ops, "x")), "BadParams").what).toMatch(/To Next is not ported/);
  });
});

describe("solid.extrude To Object", () => {
  // Value: protects=upstream's To Object: the extrude runs to a face parallel to the sketch, a corner or a point, plus
  // to_offset past it; a point is recorded as the face or corner there by step and role (canvas.insert's rule), so the
  // extrude follows the face when the body changes; fails_when=the point is kept and the extrude stays at the old height,
  // a corner resolves to a face, or to_offset goes the wrong way; why_new=to was refused; seam=Replayer.toAtPoint and
  // replay's extrudeSpanOf; no_claim=slanted and curved faces (refused below).
  it("runs to a face, a corner or a point, records the face by its role, and follows it", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { extrude } = box(ops, { distance: 20 });
    circle(ops, [60, 15]);
    const post = must(ops.solid.extrude({ to: [20, 15, 20], name: "Post" }, meta(ops, "a post up to the box's top")));
    expect(opParams(ops, post.feature)["to"]).toEqual({ face: { step: extrude.feature, role: "top" } });
    close(body(ops, "Post").volume_mm3!, HOLE * 20);
    must(ops.amend(extrude.feature, { distance: 35 }, meta(ops, "a taller box")));
    close(body(ops, "Post").volume_mm3!, HOLE * 35);
    must(ops.amend(post.feature, { to_offset: 5 }, meta(ops, "a little past it")));
    close(body(ops, "Post").bbox.max[2], 40);
    circle(ops, [80, 15]);
    const corner = must(ops.solid.extrude({ to: [40, 30, 35], name: "Corner" }, meta(ops, "up to a corner")));
    expect(Object.keys(opParams(ops, corner.feature)["to"] as object)).toEqual(["vertex"]);
    close(body(ops, "Corner").bbox.max[2], 35);
    circle(ops, [100, 15]);
    const free = must(ops.solid.extrude({ to: [500, 500, 7], name: "Free" }, meta(ops, "up to a point")));
    expect(opParams(ops, free.feature)["to"]).toEqual({ point: [500, 500, 7] });
    close(body(ops, "Free").bbox.max[2], 7);
    // A fresh session replays the log to the same bodies.
    const fresh = PilotCadOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry));
    for (const name of ["Box", "Post", "Corner", "Free"]) close(body(fresh, name).volume_mm3!, body(ops, name).volume_mm3!);
  });

  // Value: protects=upstream's To refusals: a slanted or curved To face, a To object where the extrude starts, and To with
  // Through All, a distance, symmetric or a direction; fails_when=a slanted face is read as its centre's level, or the
  // call lands a failed step; why_new=to is new; seam=cadops extentParamsError and the trial; no_claim=upstream's cut of
  // the profile by a slanted face (not ported).
  it("refuses a slanted face, a To object where it starts, and To with another extent", () => {
    const ops = new PilotCadOps(kernel, solver);
    box(ops, { distance: 20 });
    circle(ops, [60, 15]);
    const revision = ops.getState().revision;
    expect(refused(ops.solid.extrude({ to: [40, 15, 10] }, meta(ops, "a side face")), "BadParams").what).toMatch(/not parallel to the sketch/);
    expect(refused(ops.solid.extrude({ to: [500, 0, 0] }, meta(ops, "on the plane")), "BadParams").what).toMatch(/the To object is where the extrude starts/);
    expect(refused(ops.solid.extrude({ to: [500, 0, 9], through_all: true }, meta(ops, "both")), "BadParams").what).toMatch(/give through_all or to, not both/);
    expect(refused(ops.solid.extrude({ to: [500, 0, 9], distance: 5 }, meta(ops, "both")), "BadParams").what).toMatch(/the model gives the distance/);
    refused(ops.solid.extrude({ to: [500, 0, 9], extent: "symmetric" }, meta(ops, "symmetric")), "BadParams");
    refused(ops.solid.extrude({ to: [500, 0, 9], direction: "negative" }, meta(ops, "negative")), "BadParams");
    refused(ops.solid.extrude({ distance: 5, to_offset: 2 }, meta(ops, "an offset of nothing")), "BadParams");
    expect(ops.getState().revision).toBe(revision);
  });

  // Value: protects=a To object below the sketch: the extrude runs down to it, to_offset carries it further in the
  // direction travelled (down), and a taper drafts from the sketch's plane toward that far end, as direction negative
  // does; fails_when=to_offset is added along the normal whatever the way (the end lands at -9, not -15), or the taper
  // of a downward To span leans from the wrong end (extrudeSpan's d < 0 branch); why_new=the To cases above all run up,
  // and none combines To with a taper; seam=extent.ts extrudeSpan through PilotCadOps.solid.extrude;
  // no_claim=a To face below the sketch (the point path resolves the same level).
  it("runs down to an object below the sketch, the offset and the taper taken the way it travels", () => {
    const ops = new PilotCadOps(kernel, solver);
    square(ops);
    must(ops.solid.extrude({ to: [500, 500, -12], to_offset: 3, name: "Down" }, meta(ops, "down past a point")));
    close(body(ops, "Down").bbox.min[2], -15);
    close(body(ops, "Down").bbox.max[2], 0);
    close(body(ops, "Down").volume_mm3!, 1600 * 15);
    square(ops, { origin: [200, 0, 0], x_dir: [1, 0, 0], y_dir: [0, 1, 0] });
    must(ops.solid.extrude({ to: [500, 500, -12], to_offset: 3, taper: 10, name: "Drafted" }, meta(ops, "down and drafted")));
    const m = body(ops, "Drafted");
    close(m.volume_mm3!, frustum(40, 15, 10));
    close(m.bbox.min[2], -15);
    close(m.bbox.max[2], 0);
    // The profile grows toward the far end, which is below.
    close(m.bbox.max[0], 220 + 15 * tan(10));
  });

  // Value: protects=a To face that goes away makes the extrude a conflict keyed to it, which a rebind to another face
  // (checked as the call checks its `to`) or a retract answers; fails_when=the extrude fails silently, or a rebind to a
  // slanted face lands; why_new=To Object is the extrude's first reference to a model face; seam=replay's locateFace and
  // cadops resolve; no_claim=corners beyond the same path.
  it("turns a lost To face into a conflict a rebind answers", () => {
    const ops = new PilotCadOps(kernel, solver);
    const a = box(ops, { distance: 20, name: "A" }).extrude;
    const b = box(ops, { p0: [0, 50], p1: [40, 80], distance: 12, name: "B" }).extrude;
    circle(ops, [60, 15]);
    const post = must(ops.solid.extrude({ to: { face: { step: a.feature, role: "top" } }, name: "Post" }, meta(ops, "up to A")));
    close(body(ops, "Post").bbox.max[2], 20);
    must(ops.retract(a.feature, meta(ops, "drop A")));
    const c = ops.getState().conflicts.find((x) => x.ownerStep === post.feature)!;
    expect(c).toBeDefined();
    refused(ops.resolve(c.conflictKey, { rebind: { step: b.feature, role: "side:l1" } }, meta(ops, "a side face")), "BadParams");
    must(ops.resolve(c.conflictKey, { rebind: { step: b.feature, role: "top" } }, meta(ops, "up to B instead")));
    close(body(ops, "Post").bbox.max[2], 12);
  });
});
