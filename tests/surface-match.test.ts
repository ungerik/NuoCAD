// surface.match (docs/plans/2026-12-07-surfaces.md, slice T5), ported from solidcraft at b01cd951
// (crates/kernel-solidcore/src/matchsurf.rs and matchsurf_tests.rs, crates/engine/src/cmd/surface.rs match). Upstream's
// sheet and cylinder: a sheet of radius 11 running 0.6 rad round from the line where a wall of radius 10 ends, 30 high,
// rebuilt to meet that wall. Its near side moves onto the wall's edge and leaves along the wall's tangent plane, its far
// side stays where it was. NuoCAD matches g1 only: this OCCT build's filling holds no curvature along a face's edge
// (kernel faceFillOrder), so upstream's g2 and g3 oracles are refused by name instead.

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import { replayLog } from "../src/ops/player.js";
import type { ReplayState } from "../src/ops/replay.js";
import type { Result } from "../src/ops/errors.js";
import type { Vec3 } from "../src/geom/types.js";
import { matchSide } from "../src/kernel/matchSide.js";
import { expectClose, kernel, meta, must, reopened, solver } from "./support.js";

const R_TARGET = 10, R_SHEET = 11, HEIGHT = 30, SPAN = 0.6;

const measures = (ops: PilotCadOps, name: string) => must(ops.inspect.measure({ body: name })).bodies[0]!.measures;
const topology = (ops: PilotCadOps, id: string) => ops.getState().steps.find((s) => s.stepId === id)!.topology!;
const sub = (a: readonly number[], b: readonly number[]): Vec3 => [a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!];
const scale = (v: readonly number[], k: number): Vec3 => [v[0]! * k, v[1]! * k, v[2]! * k];
const len = (v: readonly number[]) => Math.hypot(v[0]!, v[1]!, v[2]!);

/** What a refused call says, and that it changed nothing. */
function refusal(r: Result<unknown>, code = "BadParams"): string {
  if (r.ok) throw new Error("expected a refusal, got a committed result");
  expect(r.error.sideEffects).toBe("none");
  expect(r.error.code).toBe(code);
  return r.error.what;
}

/** An arc of radius `r` round the Z axis from angle `a0` over `sweep` radians, extruded 30 up into a sheet; its step. */
function sheet(ops: PilotCadOps, r: number, a0: number, sweep: number, name: string): string {
  must(ops.sketch.create({ plane: "XY", name: `${name} arc` }, meta(ops, `${name}'s arc`)));
  const arc = must(ops.sketch.arcCenterPoint({ center: [0, 0], start: [r * Math.cos(a0), r * Math.sin(a0)], sweep: (sweep * 180) / Math.PI }, meta(ops, "the arc")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  return must(ops.surface.extrude({ curves: [...arc.created!.curves!], distance: HEIGHT, name }, meta(ops, name))).feature;
}

/** The wall a sheet is matched to (radius 10, from 0.8 rad below the X axis up to it), and the sheet (radius 11, from
 *  the X axis 0.6 rad round): upstream's cylinder_and_picks and sheet_and_pick, the wall's seam line its straight edge
 *  on the X axis. */
function wallAndSheet(ops: PilotCadOps): { wall: string; skirt: string; seam: { step: string; role: string } } {
  const wall = sheet(ops, R_TARGET, -0.8, 0.8, "Wall");
  const skirt = sheet(ops, R_SHEET, 0, SPAN, "Skirt");
  const edge = topology(ops, wall).edges.find((e) => len(sub(e.midpoint, [R_TARGET, 0, HEIGHT / 2])) < 1e-6)!;
  return { wall, skirt, seam: { step: wall, role: edge.role } };
}

/** Where the plane z = 15 cuts `name`: its points, from the end on the X axis round to the far end. */
function midSection(ops: PilotCadOps, name: string): Vec3[] {
  const body = (ops as unknown as { state: ReplayState }).state.bodies.get(name)!.body;
  const curves = kernel.section(body, { origin: [0, 0, HEIGHT / 2], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] });
  expect(curves).toHaveLength(1);
  const c = curves[0]!;
  if (c.kind !== "other") throw new Error(`a free-form section, not a ${c.kind}`);
  const points = c.points.map((p) => [p[0], p[1], p[2]] as Vec3);
  return Math.abs(points[0]![1]) < Math.abs(points.at(-1)![1]) ? points : points.reverse();
}

/** The unit tangent at the first of three points evenly spaced in a curve's parameter (second order). */
function startTangent(p: readonly Vec3[]): Vec3 {
  const t = sub(sub(scale(p[1]!, 4), scale(p[0]!, 3)), p[2]!);
  const n = len(t);
  return [t[0] / n, t[1] / n, t[2] / n];
}

/** The curvature of the circle through three points. */
function curvature(a: Vec3, b: Vec3, c: Vec3): number {
  const ab = sub(b, a), ac = sub(c, a);
  const cross = [ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2], ab[0] * ac[1] - ab[1] * ac[0]];
  return (2 * len(cross)) / (len(ab) * len(ac) * len(sub(c, b)));
}

describe("surface.match", () => {
  // Value: protects=upstream's a_g1_match_holds_the_tangent_and_leaves_the_curvature_free: the near side moves onto the
  // wall's edge, leaves along the wall's tangent plane, the far side stays on the original edge, the interior stays
  // near the original sheet, the body keeps its name and roles; undo, redo and a fresh replay follow; fails_when=the
  // wrong side is moved, the seam is a crease, the normal is turned against the wall's, or the face is written into the
  // source step's body; why_new=T5 of the surfaces plan; seam=ReplicadKernel.matchSurface through PilotCadOps;
  // no_claim=upstream's g2 and g3 curvature oracles (refused here) and its exact interior stray (OCCT's filling).
  it("meets a wall's edge along its tangent plane, the far side kept", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { skirt, seam } = wallAndSheet(ops);
    const before = measures(ops, "Skirt");
    const r = must(ops.surface.match({ body: "Skirt", target: "Wall", edges: [seam] }, meta(ops, "match the skirt to the wall")));
    expect(r.changed_bodies).toEqual(["Skirt"]);
    expect(r.faces!.map((f) => f.role)).toEqual(["side:a1"]);
    // The g1 the match takes is written into the step.
    expect((ops.entries().at(-1)!.entry as { params?: unknown }).params).toEqual({ body: "Skirt", target: "Wall", edges: [seam], order: "g1" });
    const after = measures(ops, "Skirt");
    expect([after.faces, after.edges, after.closed]).toEqual([1, 4, false]);
    expectClose([after.bbox.min[2], after.bbox.max[2]], [0, HEIGHT], 1e-6);

    const s = midSection(ops, "Skirt");
    // The near side is on the wall's edge, the far side where the sheet's far edge was.
    expect(len(sub(s[0]!, [R_TARGET, 0, HEIGHT / 2]))).toBeLessThan(1e-5);
    // OCCT's filling keeps the far edge to its own approximation (upstream: round-off), a few micrometres here.
    expect(len(sub(s.at(-1)!, [R_SHEET * Math.cos(SPAN), R_SHEET * Math.sin(SPAN), HEIGHT / 2]))).toBeLessThan(1e-2);
    // It leaves the edge along the wall's own tangent, round the axis (+Y on the X axis): no crease.
    const t = startTangent(s);
    expect((Math.acos(Math.min(1, t[1])) * 180) / Math.PI).toBeLessThan(0.05);
    // A tangent match leaves the curvature free: it is not the wall's 1/10 there.
    expect(Math.abs(curvature(s[0]!, s[1]!, s[2]!) - 1 / R_TARGET)).toBeGreaterThan(1e-2);
    // The interior keeps near the sheet it was: the seam moved 1 mm, and a straight fall from there to the far side
    // would leave 1/√3 ≈ 0.58 mm root mean square across the section. Upstream's bound is 0.6 over its whole face; OCCT's
    // filling, bent to the wall's tangent, strays a little further here (0.64).
    const rms = Math.sqrt(s.reduce((a, p) => a + (Math.hypot(p[0], p[1]) - R_SHEET) ** 2, 0) / s.length);
    expect(rms).toBeLessThan(0.7);

    // The sheet's own step is not touched: undo shows it as it was, redo the match again.
    must(ops.undo(meta(ops, "unmatch")));
    expectClose(measures(ops, "Skirt").area_mm2, before.area_mm2, 1e-9);
    expect(topology(ops, skirt).faces.map((f) => f.role)).toEqual(["side:a1"]);
    must(ops.redo(meta(ops, "match again")));
    expectClose(measures(ops, "Skirt").area_mm2, after.area_mm2, 1e-9);
    const fresh = replayLog(kernel, solver, ops.entries().map((e) => e.entry));
    expectClose(must(fresh.inspect.measure({ body: "Skirt" })).bodies[0]!.measures.area_mm2, after.area_mm2, 1e-9);
  });

  // Upstream a_stitch_kept_a_surface_is_matched_as_one (#35179), on a tent of two faces.
  it("says how many other faces of the body go", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { seam } = wallAndSheet(ops);
    must(ops.sketch.create({ plane: "XY", name: "Fence" }, meta(ops, "a fence")));
    const line = must(ops.sketch.line({ points: [[11, 0], [11, 8], [30, 8]] }, meta(ops, "two walls")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const fence = must(ops.surface.extrude({ curves: [...line.created!.curves!], distance: HEIGHT, name: "Fence" }, meta(ops, "two faces"))).feature;
    const face = topology(ops, fence).faces.find((f) => Math.abs(f.center[0] - 11) < 1e-6)!;
    const made = must(ops.surface.match({ body: "Fence", faces: [{ step: fence, role: face.role }], target: "Wall", edges: [seam], order: "g1", keep_other_faces: false }, meta(ops, "onto the wall")));
    expect(made.warnings).toContain("Match keeps only the face it rebuilds: `Fence` loses its other faces (1).");
    expect(measures(ops, "Fence").faces).toBe(1);
    expect(measures(reopened(ops), "Fence").faces).toBe(1);
  });

  // Value: protects=upstream's a_target_that_jumps_in_curvature_supplies_only_g1 turned to what NuoCAD holds: a seam
  // where the target's own faces meet at an angle holds only g0, so no match may be told to keep a tangent plane there;
  // fails_when=the supply check is skipped and the fill picks one face's normal at random; why_new=T5; seam=kernel
  // matchSurfaceShapes' supply check; no_claim=the curvature-jump case (g2 is refused before it is reached).
  it("refuses a target whose faces part company along the edge", () => {
    const ops = new PilotCadOps(kernel, solver);
    sheet(ops, R_SHEET, 0, SPAN, "Skirt");
    // A square block stood on its corner at x = 10 on the X axis, its sides running off at 45° and 135°: the sheet would
    // leave that corner edge between the two, and both faces meeting there square hold that direction.
    const d = 6 / Math.SQRT2;
    must(ops.sketch.create({ plane: "XY", name: "Block sketch" }, meta(ops, "a block")));
    must(ops.sketch.line({ points: [[10, 0], [10 + d, d], [10, 2 * d], [10 - d, d]], closed: true }, meta(ops, "its sides")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const block = must(ops.solid.extrude({ distance: HEIGHT, name: "Block" }, meta(ops, "the block"))).feature;
    const corner = topology(ops, block).edges.find((e) => len(sub(e.midpoint, [10, 0, HEIGHT / 2])) < 1e-6)!;
    expect(refusal(ops.surface.match({ body: "Skirt", target: "Block", edges: [{ step: block, role: corner.role }] }, meta(ops, "onto a corner")))).toMatch(/part company at the picked edges: they hold only g0/);
  });

  // Value: protects=what match does not take is refused by name before anything is built, and nothing lands;
  // fails_when=g2 or g3 reaches OCCT's raw "continuity is not G0 G1 or G2", a solid is rebuilt, a body is matched to
  // itself, an edge of another body or a second face slips through; why_new=T5 (owner decision 2026-12-20: a parameter
  // OCCT cannot build is refused by name); seam=surfaceToolParamsError, PilotCadOps.matchOp, matchBodiesError.
  it("refuses what it cannot match", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { skirt, seam } = wallAndSheet(ops);
    const head = ops.entries().length;
    const no = (p: Record<string, unknown>) => refusal(ops.surface.match({ body: "Skirt", target: "Wall", edges: [seam], ...p } as never, meta(ops, "no")));
    for (const order of ["g2", "g3"]) expect(no({ order })).toMatch(/order must be g1: not supported yet: g2 and g3/);
    expect(no({ order: "g0" })).toMatch(/order must be g1/);
    expect(no({ target: "Skirt" })).toMatch(/another body than `body`/);
    expect(no({ target: undefined })).toMatch(/target/);
    expect(no({ edges: [] })).toMatch(/edges must be a list of 1 to/);
    expect(no({ edges: [[10, 0, 15]] })).toMatch(/names by reference/);
    expect(no({ edges: [seam, seam] })).toMatch(/each edge once/);
    expect(no({ edges: [{ step: skirt, role: "end|side:a1" }] })).toMatch(/an edge of Wall/);
    expect(no({ faces: [{ step: seam.step, role: "side:a1" }] })).toMatch(/a face of Skirt/);
    expect(no({ name: "Matched" })).toMatch(/name/);
    expect(refusal(ops.surface.match({ body: "Skirt", target: "Wall", edges: [{ step: seam.step, role: "nope" }] }, meta(ops, "no edge")), "UnresolvedReference")).toMatch(/nope/);
    // A solid is not rebuilt: match makes a surface body's face meet another body.
    must(ops.sketch.create({ plane: "XY", name: "Disc" }, meta(ops, "a disc")));
    must(ops.sketch.circleCenter({ center: [40, 0], radius: 5 }, meta(ops, "its circle")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 5, name: "Puck" }, meta(ops, "a puck")));
    const mid = ops.entries().length;
    expect(refusal(ops.surface.match({ body: "Puck", target: "Wall", edges: [seam] }, meta(ops, "a solid")))).toMatch(/a surface body: match rebuilds a surface body, and this one is closed/);
    expect(ops.entries().length).toBe(mid);
    expect(head).toBeLessThan(mid);
  });
});

/** A sketch on `plane` with a rectangle or a circle, finished; its step. */
function outline(ops: PilotCadOps, name: string, shape: { rect: [[number, number], [number, number]] } | { circle: [number, number, number] }): string {
  const step = must(ops.sketch.create({ plane: "XY", name }, meta(ops, name))).feature;
  if ("rect" in shape) must(ops.sketch.rectangleTwoPoint({ p0: shape.rect[0], p1: shape.rect[1] }, meta(ops, "a rectangle")));
  else must(ops.sketch.circleCenter({ center: [shape.circle[0], shape.circle[1]], radius: shape.circle[2] }, meta(ops, "a circle")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  return step;
}

/** The 20 × 20 plate `A` in XY, trimmed by `cut` (the part at [2, 15, 0] kept). */
function plate(ops: PilotCadOps, cut?: Parameters<typeof outline>[2]): void {
  must(ops.surface.patch({ sketch: outline(ops, "Plate sketch", { rect: [[0, 0], [20, 20]] }), name: "A" }, meta(ops, "a plate")));
  if (cut) must(ops.surface.trim({ body: "A", curves: { sketch: outline(ops, "Cut sketch", cut) }, keep: [[2, 15, 0]] }, meta(ops, "cut")));
}

/** A sheet `Tg` standing on the line `points` of `plane`, `distance` out of it, and the edge of it at `at`. */
function standing(ops: PilotCadOps, plane: "XY" | "XZ", points: [number, number][], distance: number, at: Vec3): { step: string; role: string } {
  must(ops.sketch.create({ plane, name: "Target sketch" }, meta(ops, "the target's sketch")));
  const line = must(ops.sketch.line({ points }, meta(ops, "its line")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  return edgeAt(ops, must(ops.surface.extrude({ curves: [...line.created!.curves!], distance, name: "Tg" }, meta(ops, "the target"))).feature, at);
}

/** A flat target `Tg`, the rectangle from `p0` to `p1`, and the edge of it at `at`. */
function flatTarget(ops: PilotCadOps, p0: [number, number], p1: [number, number], at: Vec3): { step: string; role: string } {
  return edgeAt(ops, must(ops.surface.patch({ sketch: outline(ops, "Target sketch", { rect: [p0, p1] }), name: "Tg" }, meta(ops, "the target"))).feature, at);
}

function edgeAt(ops: PilotCadOps, step: string, at: Vec3): { step: string; role: string } {
  return { step, role: topology(ops, step).edges.find((e) => len(sub(e.midpoint, at)) < 1e-6)!.role };
}

/** The design as it was saved before a match kept the face's cuts and told its side by the way it runs. */
const savedBefore = (ops: PilotCadOps) => reopened(ops, { edit: (text) => text.replace(/,"keeps_cuts":true,"keeps_faces":true/g, "") });

// Upstream's matchsurf.rs keep_holes and keep_side_trims (#34649, issues #34058 and #34302).
describe("surface.match on a face that was cut", () => {
  it("keeps holes and a notch where they were on a face rebuilt in its own plane", () => {
    // Upstream a_match_keeps_the_faces_holes_where_they_were and surface_match_keeps_a_notch_in_a_side_it_rebuilds: the
    // plate's edge x = 20 matched to the edge x = 25 of a coplanar one is the plane over x 0 to 25, less what was cut.
    for (const [cut, area, edges] of [
      [{ circle: [10, 10, 3] }, 500 - 9 * Math.PI, 5],
      [{ rect: [[8, -1], [12, 4]] }, 484, 8],
    ] as const) {
      const ops = new PilotCadOps(kernel, solver);
      plate(ops, cut as Parameters<typeof outline>[2]);
      const before = must(ops.inspect.measure({ body: "A" })).bodies[0]!.measures.area_mm2;
      expectClose(before, area - 100, 1e-9);
      const edge = flatTarget(ops, [25, 0], [35, 20], [25, 10, 0]);
      const made = must(ops.surface.match({ body: "A", target: "Tg", edges: [edge] }, meta(ops, "matched")));
      expectClose(measures(ops, "A").area_mm2, area, 1e-6);
      expect(measures(ops, "A").edges).toBe(edges);
      // What was cut keeps its names: a later step on the hole's edge still finds it.
      expect(topology(ops, made.feature).edges.filter((e) => e.role.startsWith("trim:")).length).toBe("circle" in cut ? 1 : 3);
      expectClose(measures(reopened(ops), "A").area_mm2, area, 1e-6);
      // A match saved before lost the cut, and still does until what it matches is edited: here onto the far edge x = 35.
      const old = savedBefore(ops);
      expectClose(measures(old, "A").area_mm2, 500, 1e-9);
      must(old.amend(made.feature, { order: "g1", edges: [edge] }, meta(old, "the same edges again")));
      expectClose(measures(old, "A").area_mm2, 500, 1e-9);
      must(old.amend(made.feature, { edges: [edgeAt(old, edge.step, [35, 10, 0])] }, meta(old, "the far edge")));
      expectClose(measures(old, "A").area_mm2, area + 200, 1e-6);
    }
  });

  it("drops a hole and a notch square onto a surface that leaves the plane", () => {
    // Upstream surface_match_keeps_a_hole_where_it_was: the target leaves x = 25 at 45°, so the rebuilt face sags and a
    // hole is cut at each of its points' feet there.
    const area: Record<string, number> = {};
    for (const [name, cut] of [["plain", undefined], ["hole", { circle: [10, 10, 3] }], ["notch", { rect: [[8, -1], [12, 4]] }]] as const) {
      const ops = new PilotCadOps(kernel, solver);
      plate(ops, cut as Parameters<typeof outline>[2]);
      const edge = standing(ops, "XZ", [[25, 0], [35, -10]], 20, [25, 10, 0]);
      const step = must(ops.surface.match({ body: "A", target: "Tg", edges: [edge] }, meta(ops, "matched"))).feature;
      const m = measures(ops, "A");
      area[name] = m.area_mm2;
      expect(m.edges).toBe(name === "plain" ? 4 : name === "hole" ? 5 : 8);
      if (name !== "hole") continue;
      const rim = topology(ops, step).edges.find((e) => e.role.startsWith("trim:"))!;
      expect(Math.abs(Math.hypot(rim.midpoint[0] - 10, rim.midpoint[1] - 10) - 3)).toBeLessThan(0.1);
      expect(rim.midpoint[2]).toBeLessThan(-0.5);
    }
    // The feet of a circle on a surface that sags under it lie a little closer together than the circle does.
    expect(Math.abs(area["plain"]! - area["hole"]! - 9 * Math.PI)).toBeLessThan(0.02 * 9 * Math.PI);
    expect(Math.abs(area["plain"]! - area["notch"]! - 16)).toBeLessThan(0.05 * 16);
  });

  it("refuses a hole or a notch that has no place on the rebuilt face", () => {
    // The side pulled in over the hole's middle, and a notched side that moves because the target is shorter.
    for (const [cut, p0, p1, at, why] of [
      [{ rect: [[13, 13], [17, 17]] }, [15, 0], [35, 20], [15, 10, 0], /a hole of the face does not fit on the matched surface: dropped onto it, it crosses the surface's boundary or another hole. Remove it with Untrim/],
      [{ rect: [[8, -1], [12, 4]] }, [25, 5], [35, 15], [25, 10, 0], /a trim along a side of the face does not fit on the matched surface: the rebuilt side no longer runs through its ends/],
    ] as const) {
      const ops = new PilotCadOps(kernel, solver);
      plate(ops, cut as unknown as Parameters<typeof outline>[2]);
      const edge = flatTarget(ops, [...p0], [...p1], at);
      expect(refusal(ops.surface.match({ body: "A", target: "Tg", edges: [edge] }, meta(ops, "no place")))).toMatch(why);
    }
  });
});

// Upstream target_edge_crossing_plate_moves_aligned_side_and_refuses_ambiguous_midpoint (#35139, issue #34799).
describe("the side a match moves", () => {
  /** A sheet standing on the line x = `x` from y = −5 to 25, matched by its top edge, 3 above the plate. */
  const crossing = (x: number) => {
    const ops = new PilotCadOps(kernel, solver);
    plate(ops);
    const edge = standing(ops, "XY", [[x, -5], [x, 25]], 3, [x, 10, 3]);
    return { ops, made: ops.surface.match({ body: "A", target: "Tg", edges: [edge] }, meta(ops, "matched")) };
  };

  it("is the one that runs along the target, not one the target crosses", () => {
    const { ops, made } = crossing(12);
    must(made);
    const { min, max } = measures(ops, "A").bbox;
    // The side x = 0 stays, x = 20 moves to x = 12, and nothing twists past the target's ends.
    expect(topology(ops, must(made).feature).edges.some((e) => len(sub(e.midpoint, [0, 10, 0])) < 1e-6)).toBe(true);
    expect(Math.abs(max[0] - 12)).toBeLessThan(0.05);
    expect(min[0]).toBeGreaterThan(-0.05);
    expect(min[1]).toBeGreaterThan(-5.05);
    expect(max[1]).toBeLessThan(25.05);
    // A match saved before moved the side y = 0, which the target only crosses, and keeps that shape.
    const old = topology(savedBefore(ops), must(made).feature).edges;
    expect(old.some((e) => len(sub(e.midpoint, [10, 20, 0])) < 1e-6)).toBe(true);
    expect(old.some((e) => len(sub(e.midpoint, [0, 10, 0])) < 1e-6)).toBe(false);
  });

  it("is refused where two sides are as close", () => {
    const { made } = crossing(10);
    expect(refusal(made)).toMatch(/the picked target edges sit equally close to more than one side of the face: pick edges nearer the side to move/);
  });

  // Upstream match_side_prefers_aligned_side_and_refuses_ambiguous_or_perpendicular (eval_surface.rs), its cases by name.
  it("is told for each of upstream's targets", () => {
    const u0 = 0, u1 = 1, v0 = 2;
    /** The sides u0, u1, v0, v1 of the rectangle from the origin to (w, h). */
    const rectangle = (w: number, h: number) => ([[[0, 0], [0, h]], [[w, 0], [w, h]], [[0, 0], [w, 0]], [[0, h], [w, h]]] as const).map(([a, b]) => ({
      points: Array.from({ length: 17 }, (_, k): Vec3 => [a[0] + ((b[0] - a[0]) * k) / 16, a[1] + ((b[1] - a[1]) * k) / 16, 0]),
      tangents: Array.from({ length: 17 }, (): Vec3 => [b[0] - a[0], b[1] - a[1], 0]),
    }));
    const square = rectangle(20, 20);
    const line = (x: number): Vec3[] => [[x, -5, 3], [x, 25, 3]];
    for (const [x, side] of [[14, u1], [12, u1], [8, u0], [6, u0]] as const) expect(matchSide(square, line(x))).toBe(side);
    expect(matchSide(square, line(10))).toBe("tie");
    expect(matchSide(square, [[-5, -5, 3], [25, 25, 3]])).toBe("tie");
    expect(matchSide(square, [[12, 10, 0], [12, 10, 10]])).toBe("not-aligned");
    expect(matchSide(square, [[1, 2, 3], [1, 2, 3]])).toBe("no-length");
    // A slender face: its length along the target does not widen the tie.
    expect(matchSide(rectangle(20, 3000), [[20, 0, 0], [20, 3000, 0]])).toBe(u1);
    // A strip beside a target three times as long, told by the distance to it, not by its overhang.
    expect(matchSide(rectangle(100, 2), [[-100, -1, 3], [200, -1, 3]])).toBe(v0);
    // Curved targets over the side y = 0: a half circle standing on it, lying in the plate, off it, and a wave.
    const half = (at: (x: number, h: number) => Vec3) => Array.from({ length: 33 }, (_, k) => at(10 - 10 * Math.cos((Math.PI * k) / 32), 10 * Math.sin((Math.PI * k) / 32)));
    for (const target of [half((x, h) => [x, 0, h]), half((x, h) => [x, h, 0]), half((x, h) => [x, h, 5]), half((x, h) => [x, 0, h + 5])]) expect(matchSide(square, target)).toBe(v0);
    expect(matchSide(square, Array.from({ length: 33 }, (_, k): Vec3 => [(20 * k) / 32, 6 * Math.sin((2 * Math.PI * k) / 32), 0]))).toBe(v0);
    // A closed target has no first point: a quarter of a wall's rim runs along part of the ring over it.
    const arc = (r: number, z: number, sweep: number, n: number) => Array.from({ length: n }, (_, k): Vec3 => [r * Math.cos((sweep * k) / (n - 1)), r * Math.sin((sweep * k) / (n - 1)), z]);
    const turned = (points: readonly Vec3[]) => points.map((p): Vec3 => [-p[1], p[0], 0]);
    const up = (a: number) => ({ points: Array.from({ length: 17 }, (_, k): Vec3 => [10 * Math.cos(a), 10 * Math.sin(a), (20 * k) / 16]), tangents: Array.from({ length: 17 }, (): Vec3 => [0, 0, 1]) });
    const bottom = arc(10, 0, Math.PI / 2, 17), top = arc(10, 20, Math.PI / 2, 17);
    expect(matchSide([up(0), up(Math.PI / 2), { points: bottom, tangents: turned(bottom) }, { points: top, tangents: turned(top) }], arc(12, 25, 2 * Math.PI, 65))).toBe(3);
  });
});

/** A sheet `w` wide and 10 high on `plane`, its first corner at `at`. */
function square(ops: PilotCadOps, name: string, plane: string, w = 10, at: [number, number] = [0, 0]): string {
  const sketch = must(ops.sketch.create({ plane, name: `${name} sketch` }, meta(ops, `${name}'s sketch`))).feature;
  must(ops.sketch.rectangleTwoPoint({ p0: at, p1: [at[0] + w, at[1] + 10] }, meta(ops, "a rectangle")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  return must(ops.surface.patch({ sketch, name }, meta(ops, name))).feature;
}

type Ref = { step: string; role: string };
interface TwoFaces { readonly ops: PilotCadOps; readonly sheet: string; readonly floor: Ref; readonly upright: Ref; readonly edge: Ref; readonly target: string }

/** Upstream floor_and_upright: the sheet `A` of the 10 × 10 floor in XY and an upright 10 × 10 face at x = `at`, stitched
 *  (200 mm²), and the coplanar sheet `Tg` over x 15 to 30, whose edge x = 15 a match picks. */
function floorAndUpright(at = 0, ops = new PilotCadOps(kernel, solver)): TwoFaces {
  square(ops, "A", "XY");
  const plane = at === 0 ? "YZ" : must(ops.execute("construct.plane.offset", { base: "YZ", offset: at }, meta(ops, "the upright's plane"))).feature;
  square(ops, "B", plane);
  const sheet = must(ops.surface.stitch({ bodies: ["A", "B"], allow_open: true }, meta(ops, "one sheet"))).feature;
  const target = square(ops, "Tg", "XY", 15, [15, 0]);
  const face = (z: number): Ref => ({ step: sheet, role: topology(ops, sheet).faces.find((f) => Math.abs(f.center[2] - z) < 1e-6)!.role });
  return { ops, sheet, floor: face(0), upright: face(5), edge: edgeAt(ops, target, [15, 5, 0]), target };
}

const matchFloor = ({ ops, floor, edge }: TwoFaces, more: { keep_other_faces?: boolean } = {}) => must(ops.surface.match({ body: "A", faces: [floor], target: "Tg", edges: [edge], order: "g1", ...more }, meta(ops, "the floor onto Tg")));
const size = (ops: PilotCadOps, name = "A") => [Number(measures(ops, name).area_mm2.toFixed(6)), measures(ops, name).edges];
const warned = (ops: PilotCadOps, step: string) => ops.getState().steps.find((s) => s.stepId === step)!.warning;
/** The design as saved before a match kept the sheet's other faces. */
const beforeKeeping = (ops: PilotCadOps) => reopened(ops, { edit: (text) => text.replace(/,"keeps_faces":true/g, "") });

// Upstream's crates/engine/src/cmd/surface_match.rs at ca999a7d (#36298). The kernel's cases are in tests/match-sheet.test.ts.
describe("surface.match on a sheet of several faces", () => {
  it("keeps the other faces under their names, for what is made on them later", () => {
    const two = floorAndUpright(), { ops, sheet, upright } = two;
    const before = topology(ops, sheet).faces.map((f) => f.role).sort();
    const made = matchFloor(two);
    expect(made.warnings ?? []).toEqual([]);
    expect(size(ops)).toEqual([250, 7]);
    expect(topology(ops, made.feature).faces.map((f) => f.role).sort()).toEqual(before);
    // The upright's edges keep their names too, the one it shares with the rebuilt floor among them.
    const upper = topology(ops, sheet).edges.filter((e) => Math.abs(e.midpoint[0]) < 1e-6);
    expect(upper).toHaveLength(4);
    for (const e of upper) expect(topology(ops, made.feature).edges.find((x) => len(sub(x.midpoint, e.midpoint)) < 1e-6)?.role).toBe(e.role);

    must(ops.surface.offset({ faces: [upright], distance: 2, name: "Off" }, meta(ops, "the upright, 2 mm on")));
    expect(size(ops, "Off")[0]).toBe(100);
    const cold = reopened(ops);
    expect(size(cold)).toEqual([250, 7]);
    expect(size(cold, "Off")[0]).toBe(100);
    expect(topology(cold, made.feature)).toEqual(topology(ops, made.feature));
  });

  it("carries a fillet, a look and an earlier step's edit on a kept face", () => {
    const two = floorAndUpright(), { ops, sheet, upright } = two;
    const looked = must(ops.appearance.assign({ faces: [[0, 5, 5]], color: "#ff0000" }, meta(ops, "the upright red"))).feature;
    const made = matchFloor(two);
    const red = (o: PilotCadOps) => {
      const { faces } = (must(o.appearance.list({ body: "A" })) as { body: { faces: { face: number; appearance: { color: string } }[] } }).body;
      const at = o.displayBodies().find((b) => b.name === "A")!.topology!.faces.find((f) => f.role === upright.role)!.index;
      expect(faces.map((f) => [f.face, f.appearance.color])).toEqual([[at, "#ff0000"]]);
    };
    red(ops);
    // Thickened to a solid (NuoCAD rounds the edges of a solid), the upright's far corner edge rounded: (1 − π/4) r² · 1.
    const thick = must(ops.surface.thicken({ bodies: ["A"], thickness: 1, name: "Thick" }, meta(ops, "1 mm thick"))).feature;
    const volume = (o: PilotCadOps) => measures(o, "Thick").volume_mm3!;
    const plain = volume(ops);
    expect(Math.abs(plain - 250)).toBeLessThan(10.001);
    const tip = topology(ops, thick).edges.filter((e) => Math.abs(e.midpoint[1]) < 1e-6 && Math.abs(e.midpoint[2] - 10) < 1e-6);
    expect(tip).toHaveLength(1);
    const round = must(ops.solid.fillet({ edges: [{ step: thick, role: tip[0]!.role }], radius: 2 }, meta(ops, "a corner of the upright rounded")));
    const cut = (1 - Math.PI / 4) * 4;
    expectClose(volume(ops), plain - cut, 1e-6);
    // The target's near edge moved to x = 18: the match, the fillet and the look follow.
    const drawn = ops.entries().map((e) => e.entry as { stepId?: string; command?: string }).filter((e) => e.command === "sketch.rectangle.two_point").at(-1)!;
    must(ops.amend(drawn.stepId!, { p0: [18, 0], p1: [30, 10] }, meta(ops, "the target further off")));
    expectClose(volume(ops), plain + 30 - cut, 1e-6);
    red(ops);
    for (const id of [looked, made.feature, thick, round.feature]) expect(ops.getState().steps.find((s) => s.stepId === id)!.status).toBe("ok");
    const cold = reopened(ops);
    expectClose(volume(cold), plain + 30 - cut, 1e-6);
  });

  it("says that a face on the matched edge came apart", () => {
    const two = floorAndUpright(10), { ops } = two;
    const said = matchFloor(two).warnings!.join();
    expect(said).toMatch(/^Match on `A`: the rebuilt face is no longer joined to a face next to it all along the edge they shared: that face stays in the body, open there\.$/);
    // Upstream counts 10 edges: its sewing splits the floor's two long sides at the upright's corners.
    expect(size(ops)).toEqual([250, 8]);
  });

  it("gives the rebuilt face alone when it is told to", () => {
    for (const [keep, area] of [[undefined, 250], [true, 250], [false, 150]] as const) {
      const two = floorAndUpright(), { ops } = two;
      const { feature } = matchFloor(two, keep === undefined ? {} : { keep_other_faces: keep });
      const is = (o: PilotCadOps) => {
        expect(size(o)[0]).toBe(area);
        expect(/loses its other faces \(1\)/.test(warned(o, feature) ?? "")).toBe(area < 200);
      };
      is(ops);
      is(reopened(ops));
      // An edit of something else keeps what the match has; one that takes the parameter back gives the default.
      must(ops.amend(feature, { edges: [two.edge], order: "g1" }, meta(ops, "the same again")));
      is(ops);
      must(ops.amend(feature, { keep_other_faces: null }, meta(ops, "as it comes")));
      expect(size(ops)).toEqual([250, 7]);
    }
    const { ops, floor, edge } = floorAndUpright(), head = ops.entries().length;
    expect(refusal(ops.surface.match({ body: "A", faces: [floor], target: "Tg", edges: [edge], keep_other_faces: "yes" } as never, meta(ops, "no")))).toMatch(/keep_other_faces must be true or false/);
    expect(ops.entries().length).toBe(head);
  });

  // Upstream a_match_on_two_faces_saved_by_0_69_0_keeps_its_one_face_until_asked.
  it("leaves a match saved before with its one face until it is asked", () => {
    const two = floorAndUpright();
    const { feature } = matchFloor(two);
    const old = beforeKeeping(two.ops);
    const alone = () => {
      // Not 150: made from the whole sheet, the kept side leaves along the upright's tangent, and the floor bulges.
      expect(size(old)).toEqual([160.845744, 4]);
      expect(warned(old, feature)).toBe("Match keeps only the face it rebuilds: `A` loses its other faces (1).");
    };
    alone();
    // Edited to the target's far edge and back, and an earlier step edited: still the one face.
    must(old.amend(feature, { edges: [edgeAt(old, two.target, [30, 5, 0])] }, meta(old, "the far edge")));
    expect(measures(old, "A").faces).toBe(1);
    expectClose(measures(old, "A").bbox.max[0], 30, 1e-3);
    must(old.amend(feature, { edges: [two.edge] }, meta(old, "the near edge")));
    alone();
    must(old.amend(feature, { keep_other_faces: true }, meta(old, "with the others")));
    expect(size(old)).toEqual([250, 7]);
    expect(warned(old, feature)).toBeUndefined();
    expect(size(reopened(old))).toEqual([250, 7]);
    must(old.undo(meta(old, "without them")));
    alone();
  });

  // Upstream surface_match_keeps_the_sheets_other_faces_in_a_moved_component; a copy is made as its match was.
  it("keeps them in a component that was moved, and in its copy as the original has them", () => {
    const ops = new PilotCadOps(kernel, solver);
    const part = must(ops.component.create({ name: "Part" }, meta(ops, "a part"))).component!;
    const two = floorAndUpright(0, ops);
    must(ops.component.activate({ component: "root" }, meta(ops, "the root")));
    must(ops.occurrence.move({ occurrence: "Part:1", translate: [100, 0, 0], move_grounded: true }, meta(ops, "moved")));
    must(ops.component.activate({ component: part }, meta(ops, "the part")));
    expect(matchFloor(two).warnings ?? []).toEqual([]);
    must(ops.component.activate({ component: "root" }, meta(ops, "the root")));
    const sizes = (o: PilotCadOps) => o.getState().bodies.filter((b) => b.measures.faces === 2 || Math.abs(b.measures.area_mm2 - 150) > 1e-3).map((b) => [Number(b.measures.area_mm2.toFixed(3)), b.measures.faces]);
    expect(sizes(ops)).toEqual([[250, 2]]);
    const old = beforeKeeping(ops);
    must(ops.component.pasteNew({ component: part, translate: [0, 100, 0] }, meta(ops, "a copy")));
    expect(sizes(ops)).toEqual([[250, 2], [250, 2]]);
    expect(sizes(reopened(ops))).toEqual([[250, 2], [250, 2]]);
    must(old.component.pasteNew({ component: part, translate: [0, 100, 0] }, meta(old, "a copy")));
    expect(sizes(old)).toEqual([[160.846, 1], [160.846, 1]]);
  });

  it("leaves a surface body where it closes the sheet, its faces facing outwards", () => {
    for (const down of [false, true]) {
      const ops = new PilotCadOps(kernel, solver);
      const rim = outline(ops, "Rim", { rect: [[0, 0], [10, 10]] });
      must(ops.surface.extrude({ sketch: rim, distance: 10, name: "A" } as never, meta(ops, "four walls")));
      square(ops, "Floor", "XY");
      const above = must(ops.execute("construct.plane.offset", { base: "XY", offset: 10 }, meta(ops, "the top"))).feature;
      square(ops, "Lid", above, 8);
      const box = must(ops.surface.stitch({ bodies: ["A", "Floor", "Lid"], allow_open: true, stays_surface: true }, meta(ops, "a box, its lid too short"))).feature;
      const target = square(ops, "Tg", above, 10, [10, 0]);
      if (down) must(ops.surface.reverseNormal({ body: "Tg" }, meta(ops, "facing down")));
      expect(size(ops)).toEqual([580, 15]);
      const lid: Ref = { step: box, role: topology(ops, box).faces.find((f) => Math.abs(f.center[2] - 10) < 1e-6)!.role };
      const made = must(ops.surface.match({ body: "A", faces: [lid], target: "Tg", edges: [edgeAt(ops, target, [10, 5, 10])] }, meta(ops, "the lid to the rim")));
      expect(/faces the other way than the target/.test((made.warnings ?? []).join())).toBe(down);
      expect(size(ops)).toEqual([600, 14]);
      expect(measures(ops, "A").closed).toBe(false);
      must(ops.surface.offset({ faces: [lid], distance: 2, name: "Off" }, meta(ops, "the lid, 2 mm on")));
      expectClose(measures(ops, "Off").bbox.min[2], 12, 1e-6);
      // Still a surface body: a stitch makes the solid.
      must(ops.surface.stitch({ bodies: ["A"] }, meta(ops, "a solid")));
      expectClose(measures(ops, "A").volume_mm3!, 1000, 1e-6);
    }
  });
});
