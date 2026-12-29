// What stage 1 of docs/plans/2026-11-21-agent-interface.md adds to sketch.inspect (PR #23's report, src/sketch/inspect.ts;
// tests/sketch-report.test.ts covers the report itself), read through PilotCadOps as an agent reads it: which coordinates
// are still free, each constraint's redundant flag, each profile's material and naming pick, finished, and the loose
// ends; and sketch.solve's values on the plan's bracket. The bracket: an L of 60 × 40 with legs 10 wide, drawn with infer
// (k1 to k7: six horizontals and verticals and the tie to the origin), l1 dimensioned to 60 (k8), l5 to 10 (k9), and a
// circle of radius 2.5 at (45, 5). It has 5 degrees of freedom: the heights of the two inner corners (l2.end and l3.end
// move together, as do l4.end and l5.end) and the circle's centre and radius.

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import { REGISTRY } from "../src/ops/commands/index.js";
import type { SketchInspected } from "../src/ops/commands/sketch.inspect.js";
import { validate } from "../src/ops/schema.js";
import { looseEnds } from "../src/sketch/ends.js";
import { inspectedConstraint } from "../src/sketch/inspect.js";
import type { SketchConstraint } from "../src/sketch/model.js";
import { bracket, expectClose, kernel, looseL, meta, must, solver } from "./support.js";

describe("sketch.solve on the bracket", () => {
  // Value: protects=the solver status of the plan's bracket (criterion 8): solved, 5 degrees of freedom, 2 profiles,
  // nothing failing or redundant; fails_when=dof or the profile count is not the last solve's; why_new=the plan's oracle
  // values; seam=PilotCadOps.read; no_claim=a failed solve (tests/sketch-report.test.ts).
  it("reports the bracket as solved with 5 degrees of freedom and 2 profiles", () => {
    const ops = new PilotCadOps(kernel, solver);
    bracket(ops);
    expect(must(ops.sketch.solve({}))).toEqual({ status: "solved", dof: 5, failing: [], redundant: [], solver: "solidcraft", profiles: 2 });
  });
});

describe("what stage 1 adds to sketch.inspect", () => {
  // Value: protects=each constraint row is #23's with a redundant flag, the same row the change report and refusals use
  // (criterion 9: k8 is the 60 mm length of l1); fails_when=the read replaces #23's rows with another shape, or drops the
  // flag; why_new=stage 1's row; seam=PilotCadOps.read; no_claim=a redundant constraint (tests/sketch-report.test.ts names
  // one in the report's top-level list).
  it("reads the bracket's constraints as rows with redundant", () => {
    const ops = new PilotCadOps(kernel, solver);
    bracket(ops);
    const s = must(ops.sketch.inspect({}));
    expect(s.curves.map((c) => c.id)).toEqual(["l1", "l2", "l3", "l4", "l5", "l6", "c1"]);
    expect(s.constraints.map((k) => k.id)).toEqual(["k1", "k2", "k3", "k4", "k5", "k6", "k7", "k8", "k9"]);
    // Every position is the sketch view's (criterion 9).
    const view = new Map(ops.sketches()[0]!.points.map((q) => [q.id, q.pos]));
    for (const q of s.points) expectClose(q.at, view.get(q.id)!, 1e-9);
    for (const c of s.curves) for (const [k, at] of Object.entries(c).filter(([key]) => key.endsWith("_at"))) expectClose(at as [number, number], view.get((c as unknown as Record<string, string>)[k.slice(0, -3)]!)!, 1e-9);
    expect(s.constraints.find((k) => k.id === "k8")).toEqual({ id: "k8", name: "Length", type: "length", curve: "l1", value: 60, driven: false, redundant: false });
    expect(s.constraints.find((k) => k.id === "k7")).toEqual({ id: "k7", name: "Coincident", type: "coincident", a: "origin", b: "l1.start", driven: false, redundant: false });
    expect([s.open, s.finished]).toEqual([true, false]);
  });

  // Value: protects=each profile says whether an extrude naming no profiles takes it and the pick that names it alone, and
  // its area and centroid have the hole taken out (criterion 10); fails_when=material is computed without the nesting rule
  // or the pick names another region; why_new=stage 1's profile fields; seam=PilotCadOps.read; no_claim=centroids of arcs
  // beyond the polyline's chord error.
  it("reads the bracket's two profiles with material and picks", () => {
    const ops = new PilotCadOps(kernel, solver);
    bracket(ops);
    const [plate, hole] = must(ops.sketch.inspect({})).profiles;
    const disc = Math.PI * 2.5 ** 2;
    expect(plate).toMatchObject({ index: 0, curves: ["l1", "l2", "l3", "l4", "l5", "l6"], holes: [["c1"]], material: true });
    expectClose(plate!.area_mm2, 900 - disc, 1e-6 * 900);
    expect(hole).toMatchObject({ index: 1, curves: ["c1"], holes: [], material: false, pick: { curves: ["c1"] } });
    expectClose(hole!.area_mm2, disc, 1e-6 * disc);
    expectClose(hole!.centroid_sketch, [45, 5], 0.001);
    const l = [(600 * 30 + 300 * 5 - disc * 45) / (900 - disc), (600 * 5 + 300 * 25 - disc * 5) / (900 - disc)];
    expectClose(plate!.centroid_sketch, l, 0.001);
  });

  // Value: protects=which coordinates are still free per point and per circle, from solver probes (criterion 11): the
  // inner corners can move in y only, the circle's centre in x and y, its radius too, and l1's ends nothing;
  // fails_when=free names a coordinate whose pinning removes no freedom, or a determined point is reported free;
  // why_new=free is stage 1's; seam=PilotCadOps over KernelSolver.freedoms; no_claim=points with one freedom along a
  // slanted line (tests/sketch-solver.test.ts).
  it("names the free coordinates of every point and circle", () => {
    const ops = new PilotCadOps(kernel, solver);
    bracket(ops);
    const s = must(ops.sketch.inspect({}));
    expect(s.determination).toBe("measured");
    const point = (id: string) => s.points.find((q) => q.id === id)!;
    for (const id of ["l2.end", "l3.end", "l4.end", "l5.end"]) expect([id, point(id).free, point(id).fully_constrained]).toEqual([id, ["y"], false]);
    expect(point("c1.center").free).toEqual(["x", "y"]);
    for (const id of ["l1.start", "l1.end", "origin"]) expect([id, point(id).free, point(id).fully_constrained]).toEqual([id, [], true]);
    expect(s.curves.find((c) => c.id === "c1")).toMatchObject({ free: ["radius"], fully_constrained: false });
    expect(s.curves.find((c) => c.id === "l1")).toMatchObject({ free: [], fully_constrained: true });
  });

  // Value: protects=a sketch past FREEDOM_PROBES (replay.ts) leaves `free` off rather than asking hundreds of questions
  // (criterion 12), while what is determined is still measured; fails_when=the budget is not applied (the worker would hang), or
  // `free` is left stale on an entity; why_new=free is stage 1's; seam=PilotCadOps.read; no_claim=the budget's value.
  it("leaves free off past the probe budget", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a grid of plates")));
    for (let i = 0; i < 40; i++) must(ops.sketch.rectangleTwoPoint({ p0: [(i % 8) * 20, Math.floor(i / 8) * 20], p1: [(i % 8) * 20 + 10, Math.floor(i / 8) * 20 + 10] }, meta(ops, `plate ${i}`)));
    const s = must(ops.sketch.inspect({}));
    expect(s.points.length).toBeGreaterThanOrEqual(160);
    expect(s.determination).toBe("measured");
    for (const e of [...s.points, ...s.curves]) expect("free" in e).toBe(false);
  });

  // Value: protects=a finished sketch reads finished, and its loose ends are those the sketch view marks (criteria 14 and
  // 15); fails_when=loose_ends is computed from another model than the view's, or finished follows open alone;
  // why_new=stage 1's fields; seam=PilotCadOps.read; no_claim=untied ends (tests/ends.test.ts).
  it("reads finished and the open ends as the sketch view marks them", () => {
    const ops = new PilotCadOps(kernel, solver);
    looseL(ops);
    must(ops.sketch.line({ points: [[70, 0], [80, 0]] }, meta(ops, "a stray line")));
    const s = must(ops.sketch.inspect({}));
    const view = ops.sketches()[0]!;
    expect(s.loose_ends.open).toEqual(looseEnds({ points: view.points.map((q) => ({ ...q, pos: [q.pos[0], q.pos[1]] })), curves: [...view.curves], constraints: [...view.constraints], counters: {} }).open);
    expect(s.loose_ends.open.map((e) => e.point).sort()).toEqual(["l7.end", "l7.start"]);
    const open = must(ops.sketch.inspect({}));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const done = must(ops.sketch.inspect({ sketch: "Bracket" }));
    expect([done.open, done.finished]).toEqual([false, true]);
    expect(done.curves).toEqual(open.curves); // criterion 14: the same geometry
  });

  // Added by the /ship coverage audit of PR #29.
  // Value: protects=an end that meets another curve by position only is read as untied, naming the end point it touches
  // or the curve whose middle it lies on, as the sketch view marks it, and the reply still fits the published schema;
  // fails_when=withReadFields maps every touch to {curve} (or {point}), or passes the touch through with keys the closed
  // result schema refuses; why_new=the other loose-end test has open ends only, and the schema-fit test no untied end;
  // seam=PilotCadOps.read; no_claim=which end is listed first (ends.ts's order).
  it("reads untied ends by the point or the curve they touch", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "loose strokes")));
    must(ops.sketch.line({ points: [[0, 0], [20, 0]] }, meta(ops, "a base")));
    must(ops.sketch.line({ points: [[10, 0], [10, 10]], connect: false }, meta(ops, "a post from the base's middle")));
    must(ops.sketch.line({ points: [[20, 0], [20, 10]], connect: false }, meta(ops, "a post from the base's end")));
    const s = must(ops.read("sketch.inspect", {})) as SketchInspected;
    expect(s.loose_ends.untied).toEqual([
      { point: "l2.start", curve: "l2", touches: { curve: "l1" } },
      { point: "l3.start", curve: "l3", touches: { point: "l1.end" } },
    ]);
    const view = ops.sketches()[0]!;
    expect(s.loose_ends.untied).toEqual(looseEnds({ points: view.points.map((q) => ({ ...q, pos: [q.pos[0], q.pos[1]] })), curves: [...view.curves], constraints: [...view.constraints], counters: {} }).untied);
    expect(validate("sketch.inspect", REGISTRY.get("sketch.inspect")!.result, s)).toBeNull();
  });

  // Value: protects=the reads are reads: no entry, no revision (criterion 16); fails_when=a read goes through mutate and
  // appends; why_new=the reads go through read(id, params); seam=PilotCadOps; no_claim=none.
  it("appends nothing", () => {
    const ops = new PilotCadOps(kernel, solver);
    bracket(ops);
    const before = ops.getState().revision;
    must(ops.sketch.solve({}));
    must(ops.sketch.inspect({}));
    must(ops.read("sketch.inspect", { sketch: "Bracket" }));
    expect([ops.getState().revision, ops.entries().length]).toEqual([before, before]);
  });
});

describe("a constraint row", () => {
  // Value: protects=a row shares no array with the sketch model, nested ones included (a pattern copy's directions), so
  // a caller that edits a reply, a change report's inferred row or a refusal's conflicting row cannot edit the document;
  // fails_when=inspectedConstraint copies one level deep (the [curve, vector] pairs stay the model's own); why_new=/ship
  // review (red team, reproduced on the sketch-pattern session); seam=inspectedConstraint; no_claim=the worker path, which clones anyway.
  it("copies nested arrays", () => {
    const pair: [string, [number, number]] = ["l1", [1, 0]];
    const c = { id: "k1", driven: false, kind: { kind: "pattern_point", p: "a", q: "b", center: null, angle: 0, offset: [5, 0], directions: [pair] } } as unknown as SketchConstraint;
    const row = inspectedConstraint(c) as unknown as { directions: [string, number[]][]; offset: number[] };
    row.directions[0]![1][0] = 12345;
    row.offset[0] = 999;
    expect(pair[1][0]).toBe(1);
    expect((c.kind as unknown as { offset: number[] }).offset[0]).toBe(5);
  });
});
