// sketch.inspect and sketch.solve: what the solver reports about a sketch, read as an agent reads it. Expectations are
// upstream's (crates/engine/src/cmd/sketch_ux_tests.rs fully_constrained_feedback_is_per_entity,
// sketch_redundant_tests.rs an_explicit_redundant_constraint_keeps_the_dof_and_full_constraint, ui-egui
// sketch_report.rs the_ribbon_button_opens_a_report_that_follows_the_sketch).

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import { inspectSketch, solvedReport } from "../src/sketch/inspect.js";
import { emptySketch } from "../src/sketch/model.js";
import { kernel, meta, must, refused, solver } from "./support.js";

const XY = { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] } as const;

function sketchOn(ops: PilotCadOps, name?: string) {
  return must(ops.sketch.create({ plane: "XY", ...(name ? { name } : {}) }, meta(ops, "a sketch")));
}

describe("sketch.inspect", () => {
  // Value: protects=the per-entity determination an agent reads to know what still moves; fails_when=a curve whose points
  // the dimensions pin reads as free, or the free circle reads as fixed, or dof drifts from upstream's 3; why_new=the
  // command is new; seam=PilotCadOps.sketch.inspect over planegcs determined(); no_claim=which order constraints list in.
  it("reports degrees of freedom and which curves the constraints determine (upstream fully_constrained_feedback_is_per_entity)", () => {
    const ops = new PilotCadOps(kernel, solver);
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
  // as sketch.inspect lists it; no_claim=which of two equivalent constraints planegcs names.
  it("lists a redundant constraint and reads fully constrained once dimensioned (upstream an_explicit_redundant_constraint_keeps_the_dof_and_full_constraint)", () => {
    const ops = new PilotCadOps(kernel, solver);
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
    const ops = new PilotCadOps(kernel, solver);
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
    const ops = new PilotCadOps(kernel, solver);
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
    const report = { status: "failed", dof: -1, redundant: [], conflicting: ["k3"], solver: "planegcs" } as const;
    const si = inspectSketch({ id: "s", name: "Sketch1", frame: XY, model: m, report, profiles: [], determined: null, open: true });
    expect(si).toMatchObject({ status: "failed", dof: null, fully_constrained: false, failing: ["k3"], determination: "skipped" });
    expect(solvedReport(report, 0)).toEqual({ status: "failed", dof: null, failing: ["k3"], redundant: [], solver: "planegcs", profiles: 0 });
  });
});

describe("sketch.inspect on a large sketch", () => {
  // Value: protects=a sketch past the display's probe budget reports determination "skipped" and the solver keeps working
  // afterwards; fails_when=the inspect measures past the budget (one solve per point at two poses ran planegcs out of
  // WebAssembly memory near 480 points, and every later solve then failed: the /ship adversarial finding) or a skipped
  // sketch claims entities determined; why_new=only the unit path with determined: null ran; seam=none;
  // no_claim=the exact memory ceiling (161 points stay under it either way).
  it("skips the per-entity measure past the probe budget and the next edit still solves", () => {
    const ops = new PilotCadOps(kernel, solver);
    sketchOn(ops);
    for (let i = 0; i < 40; i++) must(ops.sketch.rectangleTwoPoint({ p0: [i * 30, 0], p1: [i * 30 + 20, 10], connect: false }, meta(ops, `rectangle ${i}`)));
    const si = must(ops.sketch.inspect({}));
    expect(si.points.length).toBeGreaterThan(150);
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
    const ops = new PilotCadOps(kernel, solver);
    sketchOn(ops);
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [20, 10] }, meta(ops, "outline")));
    const r = must(ops.sketch.solve({}));
    expect(r).toEqual({ status: "solved", dof: 2, failing: [], redundant: [], solver: "planegcs", profiles: 1 });
    refused(ops.execute("sketch.solve", {}, meta(ops, "a read through execute")), "BadParams");
  });
});
