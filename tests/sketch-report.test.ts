// sketch.inspect and sketch.solve: what the solver reports about a sketch, read as an agent reads it. Expectations are
// upstream's (crates/engine/src/cmd/sketch_ux_tests.rs fully_constrained_feedback_is_per_entity,
// sketch_redundant_tests.rs an_explicit_redundant_constraint_keeps_the_dof_and_full_constraint, ui-egui
// sketch_report.rs the_ribbon_button_opens_a_report_that_follows_the_sketch).

import { describe, expect, it } from "vitest";
import { DesignOps } from "../src/ops/cadops.js";
import { DETERMINED_MAX } from "../src/ops/replay.js";
import { inspectSketch, solvedReport } from "../src/sketch/inspect.js";
import { emptySketch } from "../src/sketch/model.js";
import { kernel, meta, must, refused, solver } from "./support.js";

const XY = { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] } as const;

function sketchOn(ops: DesignOps, name?: string) {
  return must(ops.sketch.create({ plane: "XY", ...(name ? { name } : {}) }, meta(ops, "a sketch")));
}

describe("sketch.inspect", () => {
  // Value: protects=the per-entity determination an agent reads to know what still moves; fails_when=a curve whose points
  // the dimensions pin reads as free, or the free circle reads as fixed, or dof drifts from upstream's 3; why_new=the
  // command is new; seam=DesignOps.sketch.inspect over the solver's determined(); no_claim=which order constraints list in.
  it("reports degrees of freedom and which curves the constraints determine (upstream fully_constrained_feedback_is_per_entity)", () => {
    const ops = new DesignOps(kernel, solver);
    sketchOn(ops);
    must(ops.sketch.rectangleTwoPoint({ p0: [10, 10], p1: [50, 35] }, meta(ops, "a rectangle away from the origin")));
    must(ops.sketch.circleCenter({ center: [80, 20], radius: 8 }, meta(ops, "a free circle")));
    must(ops.sketch.dimension({ entities: ["l1"], value: 40 }, meta(ops, "width")));
    must(ops.sketch.dimension({ entities: ["l2"], value: 25 }, meta(ops, "height")));
    must(ops.sketch.dimension({ entities: ["origin", "l1.start"], type: "horizontal", value: 10 }, meta(ops, "x from the origin")));
    must(ops.sketch.dimension({ entities: ["origin", "l1.start"], type: "vertical", value: 10 }, meta(ops, "y from the origin")));
    const si = must(ops.sketch.inspect({}));
    expect(si.status).toBe("solved");
    expect(si.dof).toBe(3);
    expect(si.fully_constrained).toBe(false);
    expect(si.determination).toBe("measured");
    for (const c of si.curves) expect(c.fully_constrained, c.id).toBe(c.type === "line");
    expect(si.points.find((p) => p.id === "origin")).toMatchObject({ at: [0, 0], world: [0, 0, 0], fixed: true, fully_constrained: true });
    expect(si.points.find((p) => p.id === "c1.center")?.fully_constrained).toBe(false);
    expect(si.constraints.filter((c) => c.name === "Length").map((c) => c["value"])).toEqual([40, 25]);
    expect(si.profiles.map((p) => p.curves.length).sort()).toEqual([1, 4]);
    const rect = si.profiles.find((p) => p.curves.length === 4)!;
    expect(rect.area_mm2).toBeCloseTo(1000, 6);
    expect(rect.centroid_sketch[0]).toBeCloseTo(30, 6);
    expect(rect.centroid_sketch[1]).toBeCloseTo(22.5, 6);
    expect(si.open).toBe(true);
    // A read: nothing appended.
    const before = ops.getState().revision;
    must(ops.sketch.inspect({}));
    expect(ops.getState().revision).toBe(before);
  });

  // Value: protects=redundancy reported, not refused, and a fully constrained sketch read as such; fails_when=the
  // redundant horizontal changes dof or vanishes from `redundant`; why_new=the command is new; seam=SolveReport.redundant
  // as sketch.inspect lists it; no_claim=which of two equivalent constraints the solver names.
  it("lists a redundant constraint and reads fully constrained once dimensioned (upstream an_explicit_redundant_constraint_keeps_the_dof_and_full_constraint)", () => {
    const ops = new DesignOps(kernel, solver);
    sketchOn(ops);
    must(ops.sketch.line({ points: [[0, 0], [10, 0]], infer: true }, meta(ops, "a line drawn level from the origin")));
    const r = must(ops.sketch.constraintHorizontalVertical({ line: "l1" }, meta(ops, "horizontal again")));
    const added = r.created!.constraints[0]!;
    let si = must(ops.sketch.inspect({}));
    expect(si.dof).toBe(1);
    expect(si.redundant.length).toBeGreaterThan(0);
    expect(si.redundant.some((id) => id === added || si.constraints.some((c) => c.id === id && c.name === "Horizontal"))).toBe(true);
    must(ops.sketch.dimension({ entities: ["l1"], value: 10 }, meta(ops, "its length")));
    si = must(ops.sketch.inspect({}));
    expect([si.dof, si.fully_constrained]).toEqual([0, true]);
    expect(si.points.every((p) => p.fully_constrained)).toBe(true);
    expect(si.curves.every((c) => c.fully_constrained)).toBe(true);
  });

  // Value: protects=a finished sketch is inspected by id or name, and a bad name is a typed refusal; fails_when=the read
  // only works on the open sketch, or a name lookup throws; why_new=the command is new; seam=readSketch;
  // no_claim=sketches past the path.
  it("inspects a finished sketch by id or name, and refuses what is not a sketch", () => {
    const ops = new DesignOps(kernel, solver);
    refused(ops.sketch.inspect({}), "Disabled");
    const sk = sketchOn(ops, "Outline");
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [20, 10] }, meta(ops, "outline")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    refused(ops.sketch.inspect({}), "Disabled");
    const byId = must(ops.sketch.inspect({ sketch: sk.feature }));
    const byName = must(ops.sketch.inspect({ sketch: "Outline" }));
    expect(byName).toEqual(byId);
    expect(byId).toMatchObject({ id: sk.feature, name: "Outline", open: false, dof: 2 });
    refused(ops.sketch.inspect({ sketch: "Nope" }), "BadParams");
    refused(ops.sketch.inspect({ sketch: 7 as unknown as string }), "BadParams");
    refused(ops.sketch.inspect({ sketch: sk.feature, extra: 1 } as never), "BadParams");
    refused(ops.execute("sketch.inspect", {}, meta(ops, "a read through execute")), "BadParams");
  });

  // Value: protects=an agent reads a clockwise arc's start and end as drawn (stored reversed, model.ts SketchArc), an
  // angle in degrees as every command takes it, and a dimension's placed text; fails_when=inspectSketch drops the
  // reversed swap (start_at reads the drawn end), reports the angle in radians, or loses text_at; why_new=the other
  // inspect tests have lines and circles only and no angle; seam=none (ops.sketch.inspect); no_claim=a three-point arc.
  it("reads a clockwise arc as drawn, an angle in degrees and a dimension's text place", () => {
    const ops = new DesignOps(kernel, solver);
    sketchOn(ops);
    must(ops.sketch.arcCenterPoint({ center: [0, 0], start: [10, 0], end: [0, 5], clockwise: true }, meta(ops, "clockwise, three quarters")));
    must(ops.sketch.line({ points: [[30, 0], [50, 0], [30, 20]], infer: false, connect: false }, meta(ops, "two lines from a corner")));
    must(ops.sketch.dimension({ entities: ["l1", "l2"], type: "angle", text_at: [45, 3] }, meta(ops, "their angle")));
    const si = must(ops.sketch.inspect({}));
    const arc = si.curves.find((c) => c.id === "a1")!;
    expect(arc).toMatchObject({ type: "arc", start: "a1.start", end: "a1.end", start_at: [10, 0] });
    if (arc.type !== "arc") throw new Error("not an arc");
    expect(arc.end_at[0]).toBeCloseTo(0, 9);
    expect(arc.end_at[1]).toBeCloseTo(10, 9);
    expect(arc.radius).toBeCloseTo(10, 9);
    const angle = si.constraints.find((c) => c.name === "Angle")!;
    // The text inside the 45° wedge picks that reading (radians would read 0.785).
    expect(angle["value"] as number).toBeCloseTo(45, 9);
    expect(angle["text_at"]).toEqual([45, 3]);
  });

  // Value: protects=a failed solve reads failed with the constraints named and no degrees of freedom; fails_when=a failed
  // solve reports dof -1 or a number, or hides the culprit; why_new=the command is new; seam=inspectSketch over a
  // SolveReport; no_claim=how a sketch on the path comes to fail (each edit refuses a conflict before it lands).
  it("reads a failed solve as failed, naming the conflicting constraints and no degrees of freedom", () => {
    const m = emptySketch();
    const report = { status: "failed", dof: -1, redundant: [], conflicting: ["k3"], solver: "solidcraft" } as const;
    const si = inspectSketch({ id: "s", name: "Sketch1", frame: XY, model: m, report, profiles: [], determined: null, open: true });
    expect(si).toMatchObject({ status: "failed", dof: null, fully_constrained: false, failing: ["k3"], determination: "skipped" });
    expect(solvedReport(report, 0, m)).toEqual({ status: "failed", dof: null, failing: ["k3"], redundant: [], inactive: [], solver: "solidcraft", profiles: 0 });
  });

  // Generated by the /ship coverage audit (the merge of #21 splines and ellipses: inspect lists them, and determined()
  // probes and perturbs an ellipse's radius as a circle's).
  // Value: protects=an agent reads an ellipse's centre, major end and radius across and a spline's points, and an
  // ellipse reads fully constrained only once its radius is held too; fails_when=determined() skips the ellipse's
  // radius (the ellipse reads determined with its points fixed alone), or a fixed ellipse reads fixed;
  // why_new=the other inspect tests have lines, circles and arcs only; seam=none; no_claim=a periodic or fit point spline.
  it("lists ellipses and splines, and reads an ellipse determined only with its radius held", () => {
    const ops = new DesignOps(kernel, solver);
    sketchOn(ops);
    must(ops.sketch.ellipse({ center: [30, 10], major: [40, 10], minor_radius: 4, axes: false }, meta(ops, "an ellipse")));
    must(ops.sketch.splineControlPoint({ points: [[50, 0], [55, 5], [60, 0]] }, meta(ops, "a control point spline")));
    let si = must(ops.sketch.inspect({}));
    const curve = (id: string) => si.curves.find((c) => c.id === id)!;
    expect(curve("e1")).toMatchObject({ type: "ellipse", center: "e1.center", major: "e1.major", center_at: [30, 10], major_at: [40, 10], radius: 4, fixed: false, fully_constrained: false });
    const spline = ops.sketches().at(-1)!.curves.find((c) => c.id === "s1")!;
    if (spline.type !== "spline") throw new Error("not a spline");
    expect(curve("s1")).toMatchObject({ type: "spline", points: spline.points, points_at: [[50, 0], [55, 5], [60, 0]], control: true, degree: spline.degree, periodic: false, fully_constrained: false });
    const free = si.dof!;
    must(ops.sketch.constraintFix({ entity: "e1" }, meta(ops, "hold the ellipse's centre and major end")));
    si = must(ops.sketch.inspect({}));
    expect(si.dof).toBe(free - 4);
    expect(si.determination).toBe("measured");
    expect(si.points.filter((p) => p.id.startsWith("e1.")).every((p) => p.fully_constrained)).toBe(true);
    // Its radius across still moves: fixed points do not fix an ellipse (as a circle).
    expect(curve("e1")).toMatchObject({ fixed: false, fully_constrained: false });
    // Added by the /ship coverage audit of PR #29 (stage 1's `free`).
    // Value: protects=sketch.inspect names an ellipse's radius across as free while only its points are held, and not
    // once a dimension holds it; fails_when=KernelSolver.freedoms or withReadFields handles circles only (the class of
    // slip the change report's `resized` had), or the ellipse's radius probe pins the wrong primitive at the nearby pose;
    // why_new=the `free` tests read circles and points only; seam=DesignOps.sketch.inspect; no_claim=a rotated ellipse.
    expect(curve("e1").free).toEqual(["radius"]);
    must(ops.sketch.dimension({ entities: ["e1"], type: "radius", value: 3 }, meta(ops, "its radius across")));
    si = must(ops.sketch.inspect({}));
    expect(si.dof).toBe(free - 5);
    expect(curve("e1")).toMatchObject({ radius: expect.closeTo(3, 9), fixed: false, fully_constrained: true, free: [] });
    expect(curve("s1").fully_constrained).toBe(false);
    expect(si.points.filter((p) => p.id.startsWith("s1.")).some((p) => p.fully_constrained)).toBe(false);
  });
});

describe("sketch.inspect with the newer geometry", () => {
  // Value: protects=the per-entity measure of a sketch whose ellipse is patterned: the probe that holds the copy's radius
  // brings the copy into the solve, as a circle's does; fails_when=the copy stays out of the probe's system and the solver
  // throws "sketch object e2 not found", so the report says determination "skipped"; why_new=the 2026-11-21 review of the
  // merged sketch packages (TODOS P1, sketch.inspect (a)); seam=what the solver determines, pattern copies in it;
  // no_claim=none. Expected: the circle's own count, 1 (the radius across, which neither the Fix nor the pattern holds).
  it("measures a fixed ellipse's pattern as it does a circle's", () => {
    for (const shape of ["circle", "ellipse"] as const) {
      const ops = new DesignOps(kernel, solver);
      sketchOn(ops);
      if (shape === "circle") must(ops.sketch.circleCenter({ center: [0, 0], radius: 5 }, meta(ops, "a circle")));
      else must(ops.sketch.ellipse({ center: [0, 0], major: [10, 0], minor_radius: 4, axes: false }, meta(ops, "an ellipse")));
      const seed = shape === "circle" ? "c1" : "e1", copy = shape === "circle" ? "c2" : "e2";
      must(ops.sketch.constraintFix({ entities: [seed] }, meta(ops, "fixed whole")));
      must(ops.sketch.patternRectangular({ entities: [seed], count: 2, spacing: 30 }, meta(ops, "two in a row")));
      const si = must(ops.sketch.inspect({}));
      expect(si.dof, shape).toBe(1);
      expect(si.determination, shape).toBe("measured");
      // The copy's points follow the fixed seed's; its radius is as free as the seed's.
      const own = si.curves.find((c) => c.id === copy)!;
      const points = own.type === "circle" ? [own.center] : own.type === "ellipse" ? [own.center, own.major] : [];
      expect(points.every((id) => si.points.find((p) => p.id === id)!.fully_constrained), shape).toBe(true);
      expect(si.curves.map((c) => c.fully_constrained), shape).toEqual([false, false]);
    }
  });

  // Value: protects=an agent tells projected geometry from geometry fixed by hand, as upstream's report does: `link` on
  // each linked curve and point (absent on a curve without one, null on such a point), the sketch's `links` as saved, and
  // a linked circle read as fixed (upstream curve_locked: fixed or linked); fails_when=the report leaves the links out, or
  // a linked circle reads free; why_new=the review's (b) (upstream inspect.rs sketch_json has them since before the pin);
  // seam=inspect.ts; no_claim=upstream's link fields NuoCAD's links do not have (face_name, lost, …).
  it("names the link of projected curves and points, and lists the sketch's links", () => {
    const ops = new DesignOps(kernel, solver);
    sketchOn(ops, "Rod");
    must(ops.sketch.circleCenter({ center: [60, 0], radius: 5 }, meta(ops, "a rod")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const rod = must(ops.solid.extrude({ distance: 10, name: "Rod" }, meta(ops, "the rod")));
    sketchOn(ops);
    must(ops.sketch.line({ points: [[0, 0], [20, 0]] }, meta(ops, "a line of its own")));
    const made = must(ops.sketch.project({ refs: [{ edge: { step: rod.feature, role: rod.edges!.find((e) => e.role.endsWith("|top"))!.role } }] }, meta(ops, "the rod's top rim")));
    const si = must(ops.sketch.inspect({}));
    const link = si.links[0]!;
    expect(si.links).toHaveLength(1);
    expect(link).toMatchObject({ id: ops.sketches().at(-1)!.curves.find((c) => c.id === made.created!.curves[0])!.link, kind: "project", ref: 0 });
    const rim = si.curves.find((c) => c.id === made.created!.curves[0]);
    expect(rim).toMatchObject({ type: "circle", link: link.id, fixed: true, fully_constrained: true });
    expect("link" in si.curves.find((c) => c.id === "l1")!).toBe(false);
    for (const p of si.points) expect(p.link, p.id).toBe(made.created!.points.includes(p.id) ? link.id : null);
  });

  // Value: protects=`redundant` names constraints, as its doc says: an arc's own rules (the solver tags them with the arc's
  // id) are no constraint an agent can delete; fails_when=the offset copy of a three-point arc next to an arc_length
  // dimension is listed (`["a2"]`); why_new=the review's (c); seam=what the solver names; no_claim=which constraints
  // the solver names redundant where several are.
  it("lists only constraints as redundant", () => {
    const ops = new DesignOps(kernel, solver);
    sketchOn(ops);
    must(ops.sketch.arcThreePoint({ start: [20, 3], through: [14, 11], end: [5, 14] }, meta(ops, "an arc")));
    must(ops.sketch.dimension({ entities: ["a1"], type: "arc_length", value: 16 }, meta(ops, "its length")));
    must(ops.sketch.offset({ curves: ["a1"], distance: 2, chain: false }, meta(ops, "2 mm off it")));
    const si = must(ops.sketch.inspect({}));
    expect(si.status).toBe("solved");
    expect(si.redundant).toEqual([]);
    expect(must(ops.sketch.solve({})).redundant).toEqual([]);
  });

  // Value: protects=an offset's copy reads as upstream's does: not fixed (upstream offset_side adds its corners with
  // add_point(q, None), and curve_locked counts only free-form copies; NuoCAD holds the corners with the point's fixed flag
  // while it solves, which is not a user's Fix), and determined as far as its sources are; fails_when=the copy of a free
  // rectangle reads fixed and not fully constrained at once, or its corners read determined; why_new=the review's (d);
  // seam=inspect.ts fixedPoints, offset.ts outputPoints; no_claim=a Fix on a copy (refused: a copy follows its source).
  it("reads an offset's copy as following its sources, not as fixed", () => {
    const ops = new DesignOps(kernel, solver);
    sketchOn(ops);
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(ops, "a free rectangle")));
    const made = must(ops.sketch.offset({ curves: ["l1"], distance: 2 }, meta(ops, "2 mm in"))).created!;
    let si = must(ops.sketch.inspect({}));
    for (const id of made.curves) expect(si.curves.find((c) => c.id === id), id).toMatchObject({ fixed: false, fully_constrained: false });
    for (const id of made.points) expect(si.points.find((p) => p.id === id), id).toMatchObject({ fixed: false, fully_constrained: false });
    // Held by its sources: once they are, the copy reads determined.
    must(ops.sketch.dimension({ entities: ["l1"], value: 40 }, meta(ops, "width")));
    must(ops.sketch.dimension({ entities: ["l2"], value: 30 }, meta(ops, "height")));
    si = must(ops.sketch.inspect({}));
    expect(si.dof).toBe(0);
    for (const id of made.curves) expect(si.curves.find((c) => c.id === id), id).toMatchObject({ fixed: false, fully_constrained: true });
  });
});

describe("sketch.inspect on a large sketch", () => {
  // Value: protects=a sketch past DETERMINED_MAX points and radii (replay.ts) reports determination "skipped" and claims
  // nothing determined, one of several hundred points is measured, and both still solve the next edit; fails_when=the
  // limit goes, or falls back to the 150 of the solver before; why_new=only the unit path with determined: null ran;
  // seam=none; no_claim=what the reading costs.
  it("measures what is constrained up to 1,000 points, skips it past them, and the next edit still solves", () => {
    const ops = new DesignOps(kernel, solver);
    sketchOn(ops);
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [20, 10], connect: false }, meta(ops, "a rectangle")));
    must(ops.sketch.patternRectangular({ entities: ["l1", "l2", "l3", "l4"], count: 20, spacing: 30, count2: 10, spacing2: 20 }, meta(ops, "a grid of them")));
    const few = must(ops.sketch.inspect({}));
    expect(few.points.length).toBeGreaterThan(800);
    expect(few.determination).toBe("measured");
    must(ops.sketch.patternRectangular({ entities: ["l1", "l2", "l3", "l4"], count: 20, spacing: -30, count2: 4, spacing2: -20 }, meta(ops, "and another")));
    const si = must(ops.sketch.inspect({}));
    expect(si.points.length).toBeGreaterThan(DETERMINED_MAX);
    expect(si.determination).toBe("skipped");
    expect(si.points.every((p) => p.fully_constrained === p.fixed)).toBe(true);
    const r = must(ops.sketch.dimension({ entities: ["l1"], value: 25 }, meta(ops, "a width after the inspect")));
    expect(r.evaluation.sketch!.status).toBe("ok");
  });
});

describe("sketch.solve", () => {
  // Value: protects=the agent-only read of the last solve; fails_when=status, dof or the profile count drift from
  // sketch.inspect's; why_new=the command is new; seam=solvedReport; no_claim=re-solving (the sketch solves on every edit).
  it("reports the solver status, degrees of freedom and the profile count", () => {
    const ops = new DesignOps(kernel, solver);
    sketchOn(ops);
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [20, 10] }, meta(ops, "outline")));
    const r = must(ops.sketch.solve({}));
    expect(r).toEqual({ status: "solved", dof: 2, failing: [], redundant: [], inactive: [], solver: "solidcraft", profiles: 1 });
    refused(ops.execute("sketch.solve", {}, meta(ops, "a read through execute")), "BadParams");
  });
});
