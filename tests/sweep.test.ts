// solid.sweep (upstream crates/engine/src/cmd/features.rs sweep and crates/doc/src/eval.rs FeatureKind::Sweep at
// b01cd9515700fedc2f2bc2051b472dc93859d65e), step W9 of docs/plans/2026-12-18-3d-sketches.md: a sketch's profiles swept
// along planar curves and 3D wires, called through PilotCadOps as an agent would. Oracle values are upstream's tests'
// (crates/engine/tests/unit/cmd/sweep_options_tests.rs, sketch_3d_frame_tests.rs).

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import type { Result } from "../src/ops/errors.js";
import { box, expectClose, kernel, meta, must, refused, solver } from "./support.js";

const measured = (ops: PilotCadOps, body: string) => must(ops.inspect.measure({ body })).bodies[0]!.measures;
const rel = (a: number, b: number) => Math.abs(a - b) / Math.abs(b);

/** A refusal whose error says `what`, the design left as it was. */
function no<T>(r: Result<T>, what: string): void {
  expect(r.ok).toBe(false);
  if (!r.ok) {
    expect(JSON.stringify(r.error)).toContain(what);
    expect(r.error.sideEffects).toBe("none");
  }
}

/** The XZ plane with its y up world Z (upstream's XZ sketch has y down Z; the oracles are in world terms). */
const XZ_UP = { origin: [0, 0, 0], x_dir: [1, 0, 0], y_dir: [0, 0, 1] };

/** Upstream sweep_options_tests.rs setup: a circle C (radius 10, curve c) and a square Q (side 10) on XY, and a path P,
 *  a line 40 up the Z axis. Returns the square's curve ids and the path line's id. */
function setup(ops: PilotCadOps): { square: string[]; up: string } {
  must(ops.sketch.create({ plane: "XY", name: "C" }, meta(ops, "the circle's sketch")));
  must(ops.sketch.circleCenter({ center: [0, 0], radius: 10 }, meta(ops, "a circle")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  must(ops.sketch.create({ plane: "XY", name: "Q" }, meta(ops, "the square's sketch")));
  const q = must(ops.sketch.line({ points: [[-5, -5], [5, -5], [5, 5], [-5, 5]], closed: true }, meta(ops, "a square")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  must(ops.sketch.create({ plane: XZ_UP, name: "P" }, meta(ops, "the path's sketch")));
  const up = must(ops.sketch.line({ points: [[0, 0], [0, 40]] }, meta(ops, "up the Z axis")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  return { square: q.created!.curves!, up: up.created!.curves![0]! };
}

describe("solid.sweep along planar curves", () => {
  it("a circle and a square swept up a line (sweep_options_tests.rs): 4000π and 4000, faces named after the curves", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { square, up } = setup(ops);
    must(ops.solid.sweep({ sketch: "C", path_sketch: "P", path: [up], name: "Rod" }, meta(ops, "a rod")));
    expect(rel(measured(ops, "Rod").volume_mm3!, 4000 * Math.PI)).toBeLessThan(1e-6);
    const r = must(ops.solid.sweep({ sketch: "Q", path_sketch: "P", path: up, name: "Bar" }, meta(ops, "a bar")));
    const m = measured(ops, "Bar");
    expect(rel(m.volume_mm3!, 4000)).toBeLessThan(1e-9);
    expectClose(m.bbox.min, [-5, -5, 0], 1e-7);
    expectClose(m.bbox.max, [5, 5, 40], 1e-7);
    expect(r.faces!.map((f) => f.role).sort()).toEqual(["end", "start", ...square.map((c) => `side:${c}`)].sort());
    // Sketches are recorded by their step ids: a rename keeps the sweep.
    const ids = ops.getState().steps.filter((s) => s.command === "sketch.create").map((s) => s.stepId);
    expect(ops.entries().at(-1)!.entry).toMatchObject({ params: { sketch: ids[1], path_sketch: ids[2], path: [up] } });
  });

  it("parallel along a leaning line keeps the ends level, and a direction changes nothing on a straight path (sweep_options_tests.rs orientations)", () => {
    const ops = new PilotCadOps(kernel, solver);
    setup(ops);
    must(ops.sketch.create({ plane: XZ_UP, name: "Lean" }, meta(ops, "a leaning path")));
    const lean = must(ops.sketch.line({ points: [[0, 0], [20, 40]] }, meta(ops, "leaning out")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const id = lean.created!.curves![0]!;
    must(ops.solid.sweep({ sketch: "Q", path_sketch: "Lean", path: [id], orientation: "parallel", name: "Sheared" }, meta(ops, "a sheared prism")));
    const m = measured(ops, "Sheared");
    expect(rel(m.volume_mm3!, 4000)).toBeLessThan(2e-3);
    expect(Math.abs(m.bbox.min[2])).toBeLessThan(1e-6);
    expect(Math.abs(m.bbox.max[2] - 40)).toBeLessThan(1e-6);
    must(ops.solid.sweep({ sketch: "Q", path_sketch: "Lean", path: [id], orientation: [0, 1, 0], name: "Directed" }, meta(ops, "a directed sweep")));
    const d = measured(ops, "Directed");
    expect(rel(d.volume_mm3!, 4000)).toBeLessThan(2e-3);
    expect(d.bbox.max[1]).toBeLessThanOrEqual(5 + 1e-6);
    expect(d.bbox.min[1]).toBeGreaterThanOrEqual(-5 - 1e-6);
    // Upstream's spellings: any case, {x, y, z} and {direction}.
    must(ops.solid.sweep({ sketch: "Q", path_sketch: "Lean", path: [id], orientation: "Parallel" as "parallel", name: "Again" }, meta(ops, "again")));
    expect(ops.entries().at(-1)!.entry).toMatchObject({ params: { orientation: "parallel" } });
    must(ops.solid.sweep({ sketch: "Q", path_sketch: "Lean", path: [id], orientation: { direction: [0, 2, 0] }, name: "Again2" }, meta(ops, "again")));
    expect(ops.entries().at(-1)!.entry).toMatchObject({ params: { orientation: [0, 2, 0] } });
  });

  it("a path across two sketches (sweep_options_tests.rs sweep_path_across_sketches): 60·100π", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { up } = setup(ops);
    must(ops.sketch.create({ plane: { origin: [0, 0, 0], x_dir: [0, 1, 0], y_dir: [0, 0, 1] }, name: "S2" }, meta(ops, "a second path sketch, on YZ")));
    const seg = must(ops.sketch.line({ points: [[0, 40], [0, 60]] }, meta(ops, "on up to 60")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.sweep({ sketch: "C", path_sketch: "P", path: [{ sketch: "S2", curve: seg.created!.curves![0]! }, up], name: "Across" }, meta(ops, "across both")));
    expect(rel(measured(ops, "Across").volume_mm3!, 60 * 100 * Math.PI)).toBeLessThan(2e-3);
  });

  it("round a closed rounded rectangle from where the profile is (sweep_options_tests.rs #3345): 12·(88 + 48 + 16π)", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY", name: "Path" }, meta(ops, "the closed path")));
    const ids: string[] = [];
    const line = (a: [number, number], b: [number, number]) => ids.push(must(ops.sketch.line({ points: [a, b], infer: false }, meta(ops, "a side"))).created!.curves![0]!);
    const arc = (c: [number, number], s: [number, number], e: [number, number]) => ids.push(must(ops.sketch.arcCenterPoint({ center: c, start: s, end: e }, meta(ops, "a corner"))).created!.curves![0]!);
    line([-22, -20], [22, -20]);
    arc([22, -12], [22, -20], [30, -12]);
    line([30, -12], [30, 12]);
    arc([22, 12], [30, 12], [22, 20]);
    line([22, 20], [-22, 20]);
    arc([-22, 12], [-22, 20], [-30, 12]);
    line([-30, 12], [-30, -12]);
    arc([-22, -12], [-30, -12], [-22, -20]);
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.sketch.create({ plane: { origin: [0, -20, 0], x_dir: [0, 1, 0], y_dir: [0, 0, 1] }, name: "Prof" }, meta(ops, "square to the first side, at its middle")));
    must(ops.sketch.rectangleCenter({ center: [0, 0], corner: [2, 1.5] }, meta(ops, "a 4 × 3 profile")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.sweep({ sketch: "Prof", path_sketch: "Path", path: ids, name: "Tube" }, meta(ops, "round the loop")));
    const m = measured(ops, "Tube");
    expect(rel(m.volume_mm3!, 12 * (2 * 44 + 2 * 24 + 4 * (Math.PI / 2) * 8))).toBeLessThan(1e-3);
    expectClose(m.bbox.min.slice(0, 2), [-32, -22], 0.08);
    expectClose(m.bbox.max.slice(0, 2), [32, 22], 0.08);
  });

  it("cuts a groove into a plate, turned into a rib by an amend of its operation, and back by undo", () => {
    const ops = new PilotCadOps(kernel, solver);
    box(ops, { p1: [40, 20], distance: 10, name: "Plate" });
    must(ops.sketch.create({ plane: "YZ", name: "Section" }, meta(ops, "the groove's section")));
    must(ops.sketch.circleCenter({ center: [10, 10], radius: 2 }, meta(ops, "on the top edge's middle")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.sketch.create({ plane: { origin: [0, 0, 10], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }, name: "Path" }, meta(ops, "the groove's line")));
    const l = must(ops.sketch.line({ points: [[0, 10], [40, 10]] }, meta(ops, "along the top")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const before = measured(ops, "Plate").volume_mm3!;
    const r = must(ops.solid.sweep({ sketch: "Section", path_sketch: "Path", path: [l.created!.curves![0]!], operation: "cut" }, meta(ops, "a groove")));
    expect(rel(before - measured(ops, "Plate").volume_mm3!, 2 * Math.PI * 40)).toBeLessThan(1e-6);
    must(ops.amend(r.feature!, { operation: "join" }, meta(ops, "a rib instead")));
    expect(rel(measured(ops, "Plate").volume_mm3! - before, 2 * Math.PI * 40)).toBeLessThan(1e-6);
    must(ops.undo(meta(ops, "back to the groove")));
    expect(rel(before - measured(ops, "Plate").volume_mm3!, 2 * Math.PI * 40)).toBeLessThan(1e-6);
  });

  it("refuses what upstream refuses and what is not ported, leaving the design as it was", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { up } = setup(ops);
    const count = ops.entries().length;
    const sweep = (extra: Record<string, unknown>) => ops.execute("solid.sweep", { sketch: "Q", path_sketch: "P", path: [up], ...extra }, meta(ops, "a bad sweep"));
    for (const [extra, what] of [
      [{ orientation: "sideways" }, "perpendicular, parallel or a direction"],
      [{ orientation: [0, 0, 0] }, "must not be zero"],
      [{ orientation: [1e308, 0, 0] }, "perpendicular, parallel or a direction"],
      [{ orientation: {} }, "perpendicular, parallel or a direction"],
      [{ orientation: 7 }, "perpendicular, parallel or a direction"],
      [{ orientation: [0, 0, 1] }, "runs along the orientation direction"],
      [{ path: [] }, "the path needs 1…1000 curves"],
      [{ path: ["nope"] }, "unknown path curve `nope`"],
      [{ path: [{ sketch: "P" }] }, "a curve id or {sketch, curve}"],
      [{ path: [up, up] }, "each curve once"],
      // The same curve named bare and by its sketch's name (the review's case: both read as one curve).
      [{ path: [up, { sketch: "P", curve: up }] }, "each curve once"],
      [{ twist: 2000 }, "within four turns"],
      [{ scale: 0.5 }, "end scale is not ported"],
      [{ rails: [] }, "guide rails are not ported"],
      [{ face: [0, 0, 0] }, "face is not ported"],
      [{ path_body: "B" }, "body's edges is not ported"],
      [{ operation: "cut" }, "no body to cut"],
    ] as [Record<string, unknown>, string][]) {
      no(sweep(extra), what);
    }
    expect(ops.entries().length).toBe(count);
  });
});

describe("solid.sweep under later edits (pre-landing review findings)", () => {
  // Value: protects=an amend of the path after a Break of it takes the pieces it names; fails_when=the amend records no
  // splits_seen, so replay follows the Break again and the path keeps every piece (volume unchanged).
  it("an amend of its path after a Break of the path takes only the piece it names", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { up } = setup(ops);
    const path = ops.foldedSteps().find((s) => s.command === "sketch.create" && s.params["name"] === "P")!.stepId;
    const r = must(ops.solid.sweep({ sketch: "C", path_sketch: "P", path: [up] }, meta(ops, "a rod")));
    must(ops.sketch.edit({ sketch: path }, meta(ops, "back into the path")));
    must(ops.sketch.line({ points: [[-5, 10], [5, 10]], construction: true }, meta(ops, "a construction line across it")));
    must(ops.sketch.break({ curve: up, at: [0, 20] }, meta(ops, "break the line")));
    must(ops.sketch.finish({}, meta(ops, "done again")));
    expect(rel(measured(ops, "Body1").volume_mm3!, 4000 * Math.PI)).toBeLessThan(1e-6);
    must(ops.amend(r.feature!, { path: [up] }, meta(ops, "only the first piece")));
    const shown = ops.foldedSteps().find((s) => s.stepId === r.feature)!.params["path"];
    expect(shown).toEqual([up]);
    expect(rel(measured(ops, "Body1").volume_mm3!, 1000 * Math.PI)).toBeLessThan(1e-6);
  });

  // Value: protects=a {sketch, curve} path entry follows a later Break of that sketch's curve, both pieces in its place;
  // fails_when=sweep replay skips followSplits for object entries and keeps only the piece that kept the id (45, not 60);
  // why_new=the Break tests name bare ids of path_sketch only; seam=none; no_claim=an amend naming one piece afterwards.
  it("follows a Break of another sketch's path curve with both pieces", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { up } = setup(ops);
    const s2 = must(ops.sketch.create({ plane: { origin: [0, 0, 0], x_dir: [0, 1, 0], y_dir: [0, 0, 1] }, name: "S2" }, meta(ops, "a second path sketch, on YZ"))).feature!;
    const seg = must(ops.sketch.line({ points: [[0, 40], [0, 60]] }, meta(ops, "on up to 60"))).created!.curves![0]!;
    must(ops.sketch.finish({}, meta(ops, "done")));
    const r = must(ops.solid.sweep({ sketch: "C", path_sketch: "P", path: [{ sketch: "S2", curve: seg }, up], name: "Across" }, meta(ops, "across both")));
    must(ops.sketch.edit({ sketch: s2 }, meta(ops, "back into S2")));
    must(ops.sketch.line({ points: [[-5, 45], [5, 45]], construction: true }, meta(ops, "a construction line across it")));
    must(ops.sketch.break({ curve: seg, at: [0, 50] }, meta(ops, "break the segment")));
    must(ops.sketch.finish({}, meta(ops, "done again")));
    // Both pieces are followed: the body still runs from 0 to 60, with a wall for each piece.
    const m = measured(ops, "Across");
    expect(rel(m.volume_mm3!, 60 * 100 * Math.PI)).toBeLessThan(2e-3);
    expect(m.bbox.max[2]).toBeCloseTo(60, 6);
    // The path reads with the pieces in the entry's own form, as upstream rewrites the list at a cut; an amend naming the
    // first piece alone takes only it (the review's finding: the amend was dropped as unchanged).
    const shown = () => ops.foldedSteps().find((s) => s.stepId === r.feature)!.params["path"] as unknown[];
    expect(shown()).toHaveLength(3);
    expect(shown()[0]).toEqual({ sketch: s2, curve: seg });
    must(ops.amend(r.feature!, { path: [{ sketch: "S2", curve: seg }, up] }, meta(ops, "only the first piece")));
    expect(rel(measured(ops, "Across").volume_mm3!, 45 * 100 * Math.PI)).toBeLessThan(2e-3);
    expect(measured(ops, "Across").bbox.max[2]).toBeCloseTo(45, 6);
  });

  // Value: protects=a sweep takes every profile of its sketch by default (one body of both), and a {point} pick only the
  // one picked; fails_when=the swept profiles are not joined (only the first kept) or the pick is ignored; why_new=every
  // other sweep test's sketch has a single profile; seam=none; no_claim=a profile with holes, or profiles that overlap.
  it("sweeps every profile of its sketch into one body, and a picked one alone", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { up } = setup(ops);
    must(ops.sketch.create({ plane: "XY", name: "Two" }, meta(ops, "two separate circles")));
    must(ops.sketch.circleCenter({ center: [0, 0], radius: 10 }, meta(ops, "a big one on the path")));
    must(ops.sketch.circleCenter({ center: [30, 0], radius: 5 }, meta(ops, "a small one off it")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.sweep({ sketch: "Two", path_sketch: "P", path: [up], name: "Both" }, meta(ops, "both up the line")));
    const both = measured(ops, "Both");
    expect(rel(both.volume_mm3!, 40 * (100 + 25) * Math.PI)).toBeLessThan(1e-6);
    expectClose(both.bbox.max, [35, 10, 40], 1e-6);
    must(ops.solid.sweep({ sketch: "Two", profiles: [{ point: [30, 0] }], path_sketch: "P", path: [up], name: "Small" }, meta(ops, "the small one alone")));
    const small = measured(ops, "Small");
    expect(rel(small.volume_mm3!, 40 * 25 * Math.PI)).toBeLessThan(1e-6);
    expectClose(small.center_of_mass!, [30, 0, 20], 1e-6);
  });

  // Value: protects=an amend of a sweep to a path it cannot take is refused with nothing changed, as the op is;
  // fails_when=amendError's solid.sweep branch goes and the amend lands a step that fails on replay (the body gone);
  // why_new=sweep amend tests send only good params; seam=none; no_claim=amends of the profile sketch.
  it("refuses an amend to an unknown curve, a curve listed twice or an unknown entry sketch, leaving the sweep as it was", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { up } = setup(ops);
    const r = must(ops.solid.sweep({ sketch: "C", path_sketch: "P", path: [up], name: "Rod" }, meta(ops, "a rod")));
    const p = ops.foldedSteps().find((s) => s.stepId === r.feature)!.params["path_sketch"] as string;
    const rev = ops.getState().revision;
    expect(refused(ops.amend(r.feature!, { path: ["nope"] }, meta(ops, "a typo")), "BadParams").what).toMatch(/unknown path curve `nope`/);
    expect(refused(ops.amend(r.feature!, { path: [up, { sketch: p, curve: up }] }, meta(ops, "twice")), "BadParams").what).toMatch(/each curve once/);
    refused(ops.amend(r.feature!, { path: [{ sketch: "no-such-step", curve: up }] }, meta(ops, "a sketch that is not there")), "UnresolvedReference");
    expect(ops.getState().revision).toBe(rev);
    expect(rel(measured(ops, "Rod").volume_mm3!, 4000 * Math.PI)).toBeLessThan(1e-6);
  });

  // Protects the amend's reading of a bare string `path` as a path of one, as solid.sweep reads it. Without it an unknown
  // curve sent as a string skips the path check, the amend lands, and the sweep step fails on replay, its body gone.
  it("reads an amend's bare string path as a path of one: an unknown curve refused, a known one recorded as a list", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { up } = setup(ops);
    const r = must(ops.solid.sweep({ sketch: "C", path_sketch: "P", path: [up], name: "Rod" }, meta(ops, "a rod")));
    const rev = ops.getState().revision;
    no(ops.amend(r.feature!, { path: "nope" }, meta(ops, "a typo")), "unknown path curve `nope`");
    expect(ops.getState().revision).toBe(rev);
    must(ops.amend(r.feature!, { path: up }, meta(ops, "the same line, bare")));
    expect(ops.foldedSteps().find((s) => s.stepId === r.feature)!.params["path"]).toEqual([up]);
    expect(rel(measured(ops, "Rod").volume_mm3!, 4000 * Math.PI)).toBeLessThan(1e-6);
  });

  // Value: protects=a sweep whose section is far off a closed path is refused rather than landing a body of no volume;
  // fails_when=the kernel's check is the absolute 1e-18 mm³ and a shell of real area round nothing passes it.
  it("refuses a section far off a ring path, which would close round no volume", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY", name: "Ring" }, meta(ops, "the ring")));
    const c = must(ops.sketch.circleCenter({ center: [0, 0], radius: 20 }, meta(ops, "a circle")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.sketch.create({ plane: { origin: [0, 100, 0], x_dir: [1, 0, 0], y_dir: [0, 0, 1] }, name: "Off" }, meta(ops, "far off the ring")));
    must(ops.sketch.circleCenter({ center: [0, 0], radius: 2 }, meta(ops, "a small circle")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const count = ops.entries().length;
    no(ops.solid.sweep({ sketch: "Off", path_sketch: "Ring", path: [c.created!.curves![0]!] }, meta(ops, "a sweep of nothing")), "sweep no volume");
    expect(ops.entries().length).toBe(count);
  });

  // Value: protects=a new sweep amended into a cut drops its body name, and back into a new body takes a fresh one, as
  // an extrude's amend does; fails_when=the recorded name stays and the amend is refused (a cut makes no body to name).
  it("amended from a new body into a cut and back, as an extrude's amend names it", () => {
    const ops = new PilotCadOps(kernel, solver);
    box(ops, { p1: [40, 20], distance: 10, name: "Plate" });
    must(ops.sketch.create({ plane: "YZ", name: "Section" }, meta(ops, "the groove's section")));
    must(ops.sketch.circleCenter({ center: [10, 10], radius: 2 }, meta(ops, "on the top edge's middle")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.sketch.create({ plane: { origin: [0, 0, 10], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }, name: "Path" }, meta(ops, "the groove's line")));
    const l = must(ops.sketch.line({ points: [[0, 10], [40, 10]] }, meta(ops, "along the top")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const before = measured(ops, "Plate").volume_mm3!;
    const r = must(ops.solid.sweep({ sketch: "Section", path_sketch: "Path", path: [l.created!.curves![0]!] }, meta(ops, "a rod")));
    expect(ops.getState().bodies.map((b) => b.name).sort()).toEqual(["Body1", "Plate"]);
    must(ops.amend(r.feature!, { operation: "cut" }, meta(ops, "a groove instead")));
    expect(ops.getState().bodies.map((b) => b.name)).toEqual(["Plate"]);
    expect(rel(before - measured(ops, "Plate").volume_mm3!, 2 * Math.PI * 40)).toBeLessThan(1e-6);
    must(ops.amend(r.feature!, { operation: "new" }, meta(ops, "a rod again")));
    expect(ops.getState().bodies).toHaveLength(2);
  });

  // Value: protects=moving a sweep cut away from the body it cut is refused, as for an extrude cut; fails_when=the move
  // check's list of implicit-target modifiers lacks solid.sweep and the cut lands in another component.
  it("refuses moving an implicit-target sweep cut into another component than the body it cut", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.component.create({ name: "Holder" }, meta(ops, "holder")));
    box(ops, { p1: [40, 20], distance: 10, name: "Plate" });
    const section = must(ops.sketch.create({ plane: "YZ", name: "Section" }, meta(ops, "the groove's section"))).feature!;
    must(ops.sketch.circleCenter({ center: [10, 10], radius: 2 }, meta(ops, "on the top edge's middle")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const path = must(ops.sketch.create({ plane: { origin: [0, 0, 10], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }, name: "Path" }, meta(ops, "the groove's line"))).feature!;
    const l = must(ops.sketch.line({ points: [[0, 10], [40, 10]] }, meta(ops, "along the top")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const cut = must(ops.solid.sweep({ sketch: "Section", path_sketch: "Path", path: [l.created!.curves![0]!], operation: "cut" }, meta(ops, "a groove"))).feature!;
    const other = must(ops.component.create({ name: "Other", parent: "root" }, meta(ops, "other"))).component!;
    no(ops.component.moveFeatures({ features: [section, path, cut], component: other }, meta(ops, "split the groove")), "it works on without naming it");
  });
});

describe("solid.sweep along 3D wires", () => {
  it("a circle at a 3D line's start (sketch_3d_frame_tests.rs:321): 40π about the line's middle", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create3d({ name: "Route" }, meta(ops, "a 3D sketch")));
    const w = must(ops.sketch.line3d({ points: [[17, 32, 45], [17, 32, 55]] }, meta(ops, "up")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.sketch.create({ plane: { origin: [0, 0, 45], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }, name: "Profile" }, meta(ops, "the profile's plane")));
    must(ops.sketch.circleCenter({ center: [17, 32], radius: 2 }, meta(ops, "a circle at the start")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.sweep({ sketch: "Profile", path_sketch: "Route", path: [w.created!.wires![0]!] }, meta(ops, "a rod")));
    const m = measured(ops, "Body1");
    expect(Math.abs(m.volume_mm3! - 40 * Math.PI)).toBeLessThan(0.05);
    expectClose(m.center_of_mass!, [17, 32, 50], 1e-6);
  });
});

// What the kernel makes of a corner is tests/sweep-path.test.ts's; here, what a step does with it.
describe("solid.sweep round sharp corners", () => {
  // A 20 mm square up 40, over 10 and down 40: three legs that share all but 10 mm of their width.
  const NARROW: [number, number][] = [[0, 0], [0, 40], [10, 40], [10, 0]];
  /** A disc of radius 12 or a square of side 20, about the origin of XY, swept along lines on XZ. */
  const swept = (section: "disc" | "square", points: [number, number][], extra: Record<string, unknown> = {}, before?: (ops: PilotCadOps) => unknown) => {
    const ops = new PilotCadOps(kernel, solver);
    before?.(ops);
    must(ops.sketch.create({ plane: "XY", name: "Section" }, meta(ops, "the section")));
    must(section === "disc" ? ops.sketch.circleCenter({ center: [0, 0], radius: 12 }, meta(ops, "a disc")) : ops.sketch.rectangleTwoPoint({ p0: [-10, -10], p1: [10, 10] }, meta(ops, "a square")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.sketch.create({ plane: XZ_UP, name: "Route" }, meta(ops, "the route")));
    const path = must(ops.sketch.line({ points }, meta(ops, "the legs"))).created!.curves!;
    must(ops.sketch.finish({}, meta(ops, "done")));
    return { ops, path, r: ops.solid.sweep({ sketch: "Section", path_sketch: "Route", path, ...extra } as never, meta(ops, "the sweep")) };
  };

  it("has upstream's volume as a new body, and joins and cuts with that shape", () => {
    const { ops, r } = swept("square", NARROW);
    must(r);
    expect(rel(measured(ops, "Body1").volume_mm3!, 30000)).toBeLessThan(1e-9);
    // A block over the lower 20 mm of all of it: 30 x 20 x 20 of the sweep's 30 x 20 x 50 lie in it.
    const block = (o: PilotCadOps) => box(o, { p0: [-15, -15], p1: [25, 15], distance: 20, name: "Block" });
    const inside = 30 * 20 * 20, plain = 40 * 30 * 20;
    const joined = swept("square", NARROW, { operation: "join" }, block), cut = swept("square", NARROW, { operation: "cut" }, block);
    must(joined.r), must(cut.r);
    expect(rel(measured(joined.ops, "Block").volume_mm3!, plain + 30000 - inside)).toBeLessThan(1e-9);
    expect(rel(measured(cut.ops, "Block").volume_mm3!, plain - inside)).toBeLessThan(1e-9);
  });

  it("keeps the shape a design was saved with until the sweep is edited", () => {
    // Upstream makes 33385.54 mm³ of it, the kernel's own mitres 18095.57.
    const { ops, path, r } = swept("disc", [[0, 0], [0, 10], [22, 4], [3, 40]], { name: "Bar" });
    const step = must(r).feature!, of = (o: PilotCadOps) => o.getState().steps.find((s) => s.stepId === step)!;
    expect(ops.entries().at(-1)!.entry).toMatchObject({ decided: { mitred: true } });
    expect(of(ops).warning).toBeUndefined();
    expect(rel(measured(ops, "Bar").volume_mm3!, 33385.54)).toBeLessThan(1e-6);
    const saved = PilotCadOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry).map((e) => {
      if (e.kind !== "op" || e.stepId !== step) return e;
      const { mitred: _, ...decided } = e.decided as Record<string, unknown>;
      return { ...e, decided };
    }) as never);
    expect(of(saved)).toMatchObject({ status: "ok" });
    expect(of(saved).warning).toContain("at the sharp corners of its path it has not the shape a new sweep gets");
    must(saved.amend(step, { name: "Rail" }, meta(saved, "its name")));
    expect(of(saved).warning).toContain("edit the sweep to build it again");
    must(saved.amend(step, { path: path.slice(0, 2) }, meta(saved, "two legs")));
    must(saved.amend(step, { path }, meta(saved, "all three")));
    expect(of(saved).warning).toBeUndefined();
    expect(rel(measured(saved, "Rail").volume_mm3!, 33385.54)).toBeLessThan(1e-6);
  });

  it("records nothing along one curve, and refuses a section the corners leave nothing of", () => {
    const { ops, r } = swept("disc", [[0, 0], [0, 40]]);
    must(r);
    expect(JSON.stringify(ops.entries().at(-1)!.entry)).not.toContain("mitred");
    // Beside the path, 11 to 31 mm towards the inside of two turns 20 mm apart, or towards the outside.
    no(swept("square", [[21, 0], [21, 40], [1, 40], [1, 0]]).r, "leave nothing of the sweep");
    must(swept("square", [[21, 0], [21, 40], [41, 40], [41, 0]]).r);
  });
});
