// The surfaces that shape across or between bodies (docs/plans/2026-12-07-surfaces.md, slice T4): surface.ruled,
// surface.boundary, surface.blend, surface.fillet and surface.chamfer, ported from solidcraft at b01cd951
// (crates/kernel-solidcore/src/surface_ruled.rs and its tests, crates/engine/src/cmd/surface.rs,
// crates/engine/src/cmd/surface_boundary.rs). The values are upstream's oracles: a 10 × 4 strip off a box's edge is 40 mm²
// whichever way it leaves, a rim's strips a frame (14² − 10² across the top, mitred), a circle's a cylinder 2π·10·4, a
// ring π(14² − 10²) or a cone π·4·(2·10 + 4 sin 30°).

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import { replayLog } from "../src/ops/player.js";
import type { EntityRef } from "../src/log/document.js";
import type { Result } from "../src/ops/errors.js";
import { expectClose, kernel, meta, must, solver } from "./support.js";

type P2 = [number, number];
const π = Math.PI;

const measures = (ops: PilotCadOps, name: string) => must(ops.inspect.measure({ body: name })).bodies[0]!.measures;
const area = (ops: PilotCadOps, name: string) => measures(ops, name).area_mm2;
const topology = (ops: PilotCadOps, id: string) => ops.getState().steps.find((s) => s.stepId === id)!.topology!;

/** What a refused call says, and that it changed nothing. */
function refusal(r: Result<unknown>, code = "BadParams"): string {
  if (r.ok) throw new Error("expected a refusal, got a committed result");
  expect(r.error.sideEffects).toBe("none");
  expect(r.error.code).toBe(code);
  return r.error.what;
}

/** A solid of a polygon on XY extruded `h` up; its step id. */
function prism(ops: PilotCadOps, corners: P2[], h = 10, name = "Box"): string {
  must(ops.sketch.create({ plane: "XY", name: `${name} sketch` }, meta(ops, "the outline")));
  must(ops.sketch.line({ points: corners, closed: true }, meta(ops, "the sides")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  return must(ops.solid.extrude({ distance: h, name }, meta(ops, name))).feature;
}

/** A disc of radius `r` on XY extruded `h` up; its step id. */
function cylinder(ops: PilotCadOps, r = 10, h = 20): string {
  must(ops.sketch.create({ plane: "XY", name: "Disc" }, meta(ops, "the disc")));
  must(ops.sketch.circleCenter({ center: [0, 0], radius: r }, meta(ops, "the circle")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  return must(ops.solid.extrude({ distance: h, name: "Can" }, meta(ops, "the can"))).feature;
}

/** The edge of step `step` whose middle lies at `p`. */
function edgeAt(ops: PilotCadOps, step: string, p: [number, number, number]): EntityRef {
  const e = topology(ops, step).edges.find((x) => Math.hypot(x.midpoint[0] - p[0], x.midpoint[1] - p[1], x.midpoint[2] - p[2]) < 1e-6);
  if (!e) throw new Error(`no edge of ${step} at ${p}: ${topology(ops, step).edges.map((x) => `${x.role}@${x.midpoint}`).join(", ")}`);
  return { step, role: e.role };
}

const SQUARE: P2[] = [[0, 0], [10, 0], [10, 10], [0, 10]];

describe("surface.ruled", () => {
  // Value: protects=each mode leaves a straight edge the way upstream's does (a_straight_edge_in_every_mode): up the
  // face's normal, across it, at an angle, a draft from a pull direction, along a vector, flipped; fails_when=the side
  // away from the face, the angle's turn or the flip is wrong (the box moves); why_new=T4 of the surfaces plan;
  // seam=ReplicadKernel.ruled through PilotCadOps; no_claim=round corners and far-curve handles (refused).
  it("leaves a straight edge in every mode", () => {
    const ops = new PilotCadOps(kernel, solver);
    const box = prism(ops, SQUARE);
    const edge = [edgeAt(ops, box, [5, 0, 10])];
    const top = { step: box, role: "top" }, front = { step: box, role: "side:l1" };
    const [s30, c30, s10, c10, h] = [Math.sin(π / 6), Math.cos(π / 6), Math.sin(π / 18), Math.cos(π / 18), Math.SQRT1_2];
    const cases: [Record<string, unknown>, [number, number, number], [number, number, number]][] = [
      [{ face: top }, [0, 0, 10], [10, 0, 14]],
      [{ face: top, mode: "tangent" }, [0, -4, 10], [10, 0, 10]],
      [{ face: top, mode: "angle", angle: 30 }, [0, -4 * s30, 10], [10, 0, 10 + 4 * c30]],
      [{ face: front, mode: "angle", angle: 10, direction: [0, 0, 1] }, [0, -4 * s10, 10], [10, 0, 10 + 4 * c10]],
      [{ face: top, mode: "direction", direction: [0, -3, 3] }, [0, -4 * h, 10], [10, 0, 10 + 4 * h]],
      [{ face: front }, [0, -4, 10], [10, 0, 10]],
      [{ face: top, flip: true }, [0, 0, 6], [10, 0, 10]],
    ];
    for (const [k, [extra, lo, hi]] of cases.entries()) {
      const made = must(ops.surface.ruled({ edges: edge, distance: 4, name: `Strip${k}`, ...extra } as never, meta(ops, `strip ${k}`)));
      expect(made.faces!.map((f) => f.role)).toEqual(["ruled(side:l1|top)"]);
      const m = measures(ops, `Strip${k}`);
      expect(m.closed).toBe(false);
      expectClose(m.area_mm2, 40, 1e-9);
      expectClose([...m.bbox.min, ...m.bbox.max], [...lo, ...hi], 1e-9);
    }
  });

  // Value: protects=a closed chain's strips share their side edges where the rulings agree and are mitred where they do
  // not, an inside corner cut back (upstream a_closed_chain_round_a_box_top, an_inside_corner_is_cut_back); fails_when=
  // the strips overlap or leave a gap at a corner, or the default face is not the top; why_new=T4; seam=edgeChain,
  // lineMeet in the kernel.
  it("mitres a closed chain round a box top, and cuts an inside corner back", () => {
    const ops = new PilotCadOps(kernel, solver);
    const box = prism(ops, SQUARE);
    const rim = ([[5, 0, 10], [10, 5, 10], [5, 10, 10], [0, 5, 10]] as const).map((p) => edgeAt(ops, box, [...p]));
    // The top borders all four edges, each side face one: the default face is the top.
    must(ops.surface.ruled({ edges: rim, distance: 2, name: "Up" }, meta(ops, "up")));
    expectClose(area(ops, "Up"), 80, 1e-9);
    must(ops.surface.ruled({ edges: rim, distance: 2, mode: "tangent", name: "Frame" }, meta(ops, "a frame")));
    expectClose(area(ops, "Frame"), 14 * 14 - 100, 1e-9);
    must(ops.surface.ruled({ edges: rim, distance: 2, mode: "angle", angle: 45, name: "Flare" }, meta(ops, "a flare")));
    expectClose(area(ops, "Flare"), 80 + 8 * Math.SQRT2, 1e-9);
    for (const n of ["Up", "Frame", "Flare"]) expect(measures(ops, n).edges).toBe(12);
    const ell = prism(ops, [[0, 0], [20, 0], [20, 10], [10, 10], [10, 20], [0, 20]], 10, "Ell");
    const around = ([[10, 0, 10], [20, 5, 10], [15, 10, 10], [10, 15, 10], [5, 20, 10], [0, 10, 10]] as const).map((p) => edgeAt(ops, ell, [...p]));
    must(ops.surface.ruled({ edges: around, distance: 2, mode: "tangent", face: { step: ell, role: "top" }, name: "Ledge" }, meta(ops, "a ledge")));
    expectClose(area(ops, "Ledge"), 176, 1e-9);
  });

  // Value: protects=a circle's strip is exact in every mode (upstream a_circle_in_every_mode): a cylinder up the top's
  // normal or along +Z, a ring across it, a cone at 30°; from the side face the normal makes the ring and the tangent the
  // cylinder; fails_when=the far circle is fitted rather than exact, or the side face's outward direction is read the
  // wrong way; why_new=T4; seam=the kernel's arc strips.
  it("rules a circle in every mode", () => {
    const ops = new PilotCadOps(kernel, solver);
    const can = cylinder(ops);
    const rim = edgeAt(ops, can, [-10, 0, 20]);
    const top = { step: can, role: "top" }, side = { step: can, role: "side:c1" };
    const cylinderArea = 2 * π * 10 * 4, ring = π * (14 * 14 - 100);
    const cases: [Record<string, unknown>, number][] = [
      [{ face: top }, cylinderArea],
      [{ face: top, mode: "tangent" }, ring],
      [{ face: top, mode: "angle", angle: 30 }, π * 4 * 22],
      [{ face: top, mode: "direction", direction: [0, 0, 2] }, cylinderArea],
      [{ face: side }, ring],
      [{ face: side, mode: "tangent" }, cylinderArea],
    ];
    for (const [k, [extra, want]] of cases.entries()) {
      must(ops.surface.ruled({ edges: [rim], distance: 4, name: `Band${k}`, ...extra } as never, meta(ops, `band ${k}`)));
      expectClose(area(ops, `Band${k}`), want, 1e-6);
    }
  });

  // Value: protects=a ruled strip follows an amend of its distance and of the box under it, survives an undo and replays
  // the same from the log; fails_when=the memo keys miss the distance or the box's step; why_new=T4;
  // seam=Replayer.surfaceTool's surface.ruled, PilotCadOps.amend.
  it("follows an amend, an undo and a fresh replay", () => {
    const ops = new PilotCadOps(kernel, solver);
    const box = prism(ops, SQUARE);
    const strip = must(ops.surface.ruled({ edges: [edgeAt(ops, box, [5, 0, 10])], distance: 4, mode: "tangent", name: "Lip" }, meta(ops, "a lip")));
    must(ops.amend(strip.feature, { distance: 6 }, meta(ops, "wider")));
    expectClose(area(ops, "Lip"), 60, 1e-9);
    must(ops.amend(box, { name: "Block" }, meta(ops, "rename")));
    expectClose(area(ops, "Lip"), 60, 1e-9);
    must(ops.undo(meta(ops, "the old name")));
    must(ops.undo(meta(ops, "the old width")));
    expectClose(area(ops, "Lip"), 40, 1e-9);
    const fresh = replayLog(kernel, solver, ops.entries().map((e) => e.entry));
    expect(fresh.getState().steps.map((s) => s.status)).toEqual(ops.getState().steps.map((s) => s.status));
    expectClose(must(fresh.inspect.measure({ body: "Lip" })).bodies[0]!.measures.area_mm2, 40, 1e-9);
  });

  // Value: protects=what is not ported is refused by name, and a malformed call changes nothing; fails_when=round corners
  // or far handles are silently ignored, or upstream's body-and-points form is taken; why_new=T4 (owner decision
  // 2026-12-20: full upstream params, the unbuildable refused by name); seam=surfaceShapeParamsError, NOT_PORTED_KEYS.
  it("refuses what it does not build, by name", () => {
    const ops = new PilotCadOps(kernel, solver);
    const box = prism(ops, SQUARE);
    const edge = [edgeAt(ops, box, [5, 0, 10])];
    const head = ops.entries().length;
    const no = (p: Record<string, unknown>) => refusal(ops.surface.ruled({ edges: edge, distance: 4, ...p } as never, meta(ops, "no")));
    expect(no({ corners: "round" })).toMatch(/not supported yet: round corners/);
    expect(no({ far: [[[1, 2, 3]]] })).toMatch(/not supported yet: a free strip's far-curve handles/);
    expect(no({ body: "Box" })).toMatch(/`edges` names the edges by reference/);
    expect(no({ mode: "angle" })).toMatch(/degrees from the reference/);
    expect(no({ direction: [0, 0, 1] })).toMatch(/`direction` belongs to modes angle/);
    expect(no({ mode: "direction", direction: [0, 0, 0] })).toMatch(/non-zero/);
    expect(no({ distance: 0 })).toMatch(/above 0/);
    expect(refusal(ops.surface.ruled({ edges: edge, distance: 4, face: { step: box, role: "nope" } }, meta(ops, "no")), "UnresolvedReference")).toMatch(/nope/);
    const other = prism(ops, [[20, 0], [30, 0], [30, 10], [20, 10]], 10, "Other");
    expect(no({ edges: [...edge, edgeAt(ops, other, [25, 0, 10])] })).toMatch(/edges of one body/);
    expect(no({ face: { step: other, role: "top" } })).toMatch(/a face of the edges' body/);
    // Two edges that do not meet end to end make no chain: the trial build refuses them.
    expect(no({ edges: [...edge, edgeAt(ops, box, [5, 10, 10])] })).toMatch(/one chain/);
    // Only the other box's four steps landed.
    expect(ops.entries().length).toBe(head + 4);
  });
});

describe("surface.blend", () => {
  /** Two boxes 40 long, 10 deep: A at y 0…10, 10 high; B at y 20…30, `hb` high. */
  function boxes(hb = 10): { ops: PilotCadOps; a: string; b: string } {
    const ops = new PilotCadOps(kernel, solver);
    const a = prism(ops, [[0, 0], [40, 0], [40, 10], [0, 10]], 10, "A");
    const b = prism(ops, [[0, 20], [40, 20], [40, 30], [0, 30]], hb, "B");
    return { ops, a, b };
  }

  // Value: protects=a blend between two boxes' facing top rims is the flat 40 × 10 sheet between the tops (upstream
  // surface_blend_bridges_two_box_rims), and stitched it takes both boxes into one body; fails_when=the coplanar g1 loop
  // is filled as a free surface, the ends pair crosswise, or the stitch keeps the boxes; why_new=T4; seam=ReplicadKernel
  // .blend, Replayer.surfaceTool's surface.blend.
  it("bridges two box rims, and stitches the bridge in", () => {
    const { ops, a, b } = boxes();
    const from = [edgeAt(ops, a, [20, 10, 10])], to = [edgeAt(ops, b, [20, 20, 10])];
    const bridge = must(ops.surface.blend({ from, to, continuity: ["g1", "g1"], name: "Bridge" }, meta(ops, "a bridge")));
    expect(bridge.faces!.map((f) => f.role)).toEqual(["blend"]);
    const m = measures(ops, "Bridge");
    expectClose(m.area_mm2, 400, 1e-6);
    expectClose([m.bbox.min[2], m.bbox.max[2]], [10, 10], 1e-6);
    // Upstream sews the bridge onto the boxes into a non-manifold body; OCCT's sewing joins an edge to two faces at most.
    expect(refusal(ops.surface.blend({ from, to, stitch: true }, meta(ops, "sewn in")))).toMatch(/not supported yet: stitching a blend onto a solid/);
  });

  // Value: protects=a blend stitched between two surface bodies takes both into one body of its own, the joining sewn
  // along both chains; fails_when=the stitch keeps either sheet or sews nothing; why_new=T4 (upstream stitch: true);
  // seam=Replayer.surfaceTool's surface.blend through kernel.stitch.
  it("stitches a blend between two sheets into one body", () => {
    const ops = new PilotCadOps(kernel, solver);
    const [a, b] = ([[0, "A"], [20, "B"]] as const).map(([y, n]) => {
      must(ops.sketch.create({ plane: "XY", name: `${n} line` }, meta(ops, "a line")));
      const line = must(ops.sketch.line({ points: [[0, y], [40, y]] }, meta(ops, "the line"))) as { created: { curves: string[] } };
      must(ops.sketch.finish({}, meta(ops, "done")));
      return must(ops.surface.extrude({ curves: line.created.curves, distance: 10, name: n }, meta(ops, `sheet ${n}`))).feature;
    }) as [string, string];
    const arch = must(ops.surface.blend({ from: [edgeAt(ops, a, [20, 0, 10])], to: [edgeAt(ops, b, [20, 20, 10])], stitch: true, name: "Arch" }, meta(ops, "an arch")));
    expect([...arch.removed_bodies].sort()).toEqual(["A", "B"]);
    const m = measures(ops, "Arch");
    expect(m.faces).toBe(3);
    // Each sheet's 400 mm² and an arch rising above them, leaving each sheet straight up (g1).
    expect(m.area_mm2).toBeGreaterThan(800 + 40 * 20);
    // The cubic between the rims, leaving each straight up as far as the gap, peaks at z = 10 + 20/4 (OCCT's filling
    // passes through its points within its own fit, about half a millimetre over); eight open edges and the two sewn.
    expect(Math.abs(m.bbox.max[2] - 15)).toBeLessThan(1);
    expect(m.edges).toBe(10);
    expect(ops.displayBodies().map((x) => x.name)).toEqual(["Arch"]);
  });

  // Value: protects=between rims at different heights a g0 blend is the plane through both, and a g1 one leaves each top
  // along it (an S between z 10 and 20, fuller than the plane); a seam picks the start of each chain; fails_when=the g1
  // support faces are ignored, the S overshoots the rims, or g2 lands off its edge; why_new=T4; seam=the kernel's
  // filling.
  it("spans rims at different heights, flat at g0 and an S at g1", () => {
    const { ops, a, b } = boxes(20);
    const from = [edgeAt(ops, a, [20, 10, 10])], to = [edgeAt(ops, b, [20, 20, 20])];
    must(ops.surface.blend({ from, to, continuity: ["g0", "g0"], name: "Ramp" }, meta(ops, "a ramp")));
    expectClose(area(ops, "Ramp"), 40 * Math.hypot(10, 10), 1e-6);
    must(ops.surface.blend({ from, to, name: "S" }, meta(ops, "an S")));
    // The S is OCCT's filling, which holds a face's tangent plane along its edge but not its curvature: g2 is refused.
    // (Between coplanar flat rims the blend is the plane, which holds g2 exactly, so that case is not refused.)
    expect(refusal(ops.surface.blend({ from, to, continuity: ["g2", "g1"] }, meta(ops, "g2")))).toMatch(/not supported yet: g2 against a face/);
    const s = measures(ops, "S");
    expect(s.area_mm2).toBeGreaterThan(40 * Math.hypot(10, 10) + 1);
    // Within OCCT's filling tolerance of the rims (1e-3 mm).
    expectClose([s.bbox.min[1], s.bbox.max[1], s.bbox.min[2], s.bbox.max[2]], [10, 20, 10, 20], 1e-3);
    // Seams at matching ends start both chains there, as the default pairing does; at opposite ends the joining lines
    // cross and the blend would fold onto itself.
    must(ops.surface.blend({ from, to, continuity: ["g0", "g0"], seam: [[40, 10, 10], [40, 20, 20]], name: "Same" }, meta(ops, "seams")));
    expectClose(area(ops, "Same"), 40 * Math.hypot(10, 10), 1e-6);
    expect(refusal(ops.surface.blend({ from, to, continuity: ["g0", "g0"], seam: [[0, 10, 10], [40, 20, 20]] }, meta(ops, "twisted")))).toMatch(/folds onto itself/);
  });

  // Value: protects=what the blend does not build is refused by name, and nothing lands; fails_when=bulge or align is
  // ignored, a body is blended with itself, or upstream's {body, edges} form is taken; why_new=T4 (owner decision
  // 2026-12-20); seam=surfaceShapeParamsError, PilotCadOps.surface.blend.
  it("refuses what it does not build, by name", () => {
    const { ops, a, b } = boxes();
    const from = [edgeAt(ops, a, [20, 10, 10])], to = [edgeAt(ops, b, [20, 20, 10])];
    const head = ops.entries().length;
    const no = (p: Record<string, unknown>) => refusal(ops.surface.blend({ from, to, ...p } as never, meta(ops, "no")));
    expect(no({ continuity: ["g3", "g1"] })).toMatch(/not supported yet: g3/);
    expect(no({ bulge: [0.5, 0] })).toMatch(/not supported yet: how full each end leaves/);
    expect(no({ align: [[0, 0, 1], [0, 0, 1]] })).toMatch(/not supported yet: a point each end leaves towards/);
    expect(no({ from: { body: "A", edges: [[20, 10, 10]] } })).toMatch(/names by reference/);
    expect(no({ to: [edgeAt(ops, a, [20, 0, 10])] })).toMatch(/a blend spans two bodies/);
    expect(no({ body_name: "X" })).toMatch(/`name` names the surface body/);
    const rim = ([[20, 0, 10], [40, 5, 10], [20, 10, 10], [0, 5, 10]] as const).map((p) => edgeAt(ops, a, [...p]));
    expect(no({ from: rim })).toMatch(/not supported yet: a closed `from` chain/);
    expect(ops.entries().length).toBe(head);
  });
});

/** A line of the open sketch from `a` to `b`, drawn on its own; its curve id. */
const line = (ops: PilotCadOps, a: P2, b: P2): string => must(ops.sketch.line({ points: [a, b], infer: false, connect: false }, meta(ops, "a side"))).created!.curves[0]!;

/** A sketch on `plane` with the lines given, finished; its step id and the lines' curve ids. */
function lines(ops: PilotCadOps, plane: unknown, segs: [P2, P2][], name?: string): { sketch: string; curves: string[] } {
  const sketch = must(ops.sketch.create({ plane, ...(name ? { name } : {}) } as never, meta(ops, "a sketch"))).feature;
  const curves = segs.map(([a, b]) => line(ops, a, b));
  must(ops.sketch.finish({}, meta(ops, "done")));
  return { sketch, curves };
}

/** Simpson's rule over [0, a] × [0, a] with n (even) intervals each way (upstream's simpson2). */
function simpson2(f: (x: number, y: number) => number, a: number, n: number): number {
  const h = a / n, w = (k: number) => (k === 0 || k === n ? 1 : k % 2 === 1 ? 4 : 2);
  let sum = 0;
  for (let i = 0; i <= n; i++) for (let j = 0; j <= n; j++) sum += w(i) * w(j) * f(i * h, j * h);
  return (sum * h * h) / 9;
}

describe("surface.boundary", () => {
  const WALLS: [P2, P2][] = [[[0, 0], [20, 0]], [[0, 10], [20, 10]]];

  // Value: protects=upstream's a_boundary_patch_between_two_sketch_curves_is_the_sheet_they_span: two parallel lines span
  // the 20 × 10 sheet between them, flat in the sketch's plane, whatever continuity the sides ask; fails_when=the bridge
  // joins the wrong ends (a bow tie) or leaves the plane; why_new=T4 of the surfaces plan; seam=ReplicadKernel.boundaryLoop
  // through PilotCadOps; no_claim=a crown's exact bow (it is OCCT's filling, not upstream's).
  it("spans two sketch lines with the flat sheet between them", () => {
    for (const continuity of ["g0", "g1", "g2", ["g1", "g2"]]) {
      const ops = new PilotCadOps(kernel, solver);
      const { curves } = lines(ops, "XY", WALLS);
      const made = must(ops.surface.boundary({ curves, continuity, name: "Sheet" } as never, meta(ops, "the sheet")));
      expect(made.faces!.map((f) => f.role)).toEqual(["boundary"]);
      const m = measures(ops, "Sheet");
      expectClose(m.area_mm2, 200, 1e-4);
      expect(m.closed).toBe(false);
      expectClose(m.bbox.min[2], 0, 1e-9);
      expectClose(m.bbox.max[2], 0, 1e-9);
    }
  });

  // Value: protects=upstream's three_and_four_curve_loops_are_flat_patches, curves drawn either way round (issue #20380)
  // and a square with a half circle for its top; fails_when=a reversed curve breaks the loop, or the arc is chorded;
  // why_new=T4; seam=ReplicadKernel.boundaryLoop; no_claim=non-planar loops (the patch is the loop's flat face).
  it("fills three and four curve loops flat, curves drawn either way", () => {
    const cases: [[P2, P2][], number][] = [
      [[[[0, 0], [20, 0]], [[20, 0], [10, 15]], [[10, 15], [0, 0]]], 150],
      [[[[0, 0], [20, 0]], [[20, 0], [10, 15]], [[0, 0], [10, 15]]], 150],
      [[[[20, 0], [0, 0]], [[20, 0], [10, 15]], [[10, 15], [0, 0]]], 150],
      [[[[0, 0], [20, 0]], [[10, 15], [20, 0]], [[10, 15], [0, 0]]], 150],
      [[[[0, 0], [10, 0]], [[10, 0], [10, 10]], [[10, 10], [0, 10]], [[0, 10], [0, 0]]], 100],
      [[[[0, 0], [10, 0]], [[10, 10], [10, 0]], [[10, 10], [0, 10]], [[0, 0], [0, 10]]], 100],
    ];
    for (const [segs, want] of cases) {
      for (const continuity of ["g0", "g1", "g3"]) {
        const ops = new PilotCadOps(kernel, solver);
        const { curves } = lines(ops, "XY", segs);
        must(ops.surface.boundary({ curves, continuity, name: "Patch" } as never, meta(ops, "the patch")));
        expectClose(area(ops, "Patch"), want, 1e-6 * want);
      }
    }
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    const bottom = line(ops, [0, 0], [10, 0]), right = line(ops, [10, 0], [10, 10]);
    const arc = must(ops.sketch.arcThreePoint({ start: [10, 10], end: [0, 10], through: [5, 15] }, meta(ops, "the top"))).created!.curves[0]!;
    const left = line(ops, [0, 10], [0, 0]);
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.surface.boundary({ curves: [bottom, right, arc, left], name: "Arch" }, meta(ops, "the arch")));
    expectClose(area(ops, "Arch"), 100 + 12.5 * π, 2e-3 * (100 + 12.5 * π));
  });

  // Value: protects=a crown bows the two-curve bridge out of its plane, up for a positive crown and down for a negative
  // one, and an amend of it rebuilds; fails_when=the crown is dropped or turned the wrong way; why_new=T4;
  // seam=ReplicadKernel.boundaryLoop with crownPoints; no_claim=upstream's exact height (OCCT fills through the points).
  it("bows a two-curve bridge with a crown, and follows an amend", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { curves } = lines(ops, "XY", WALLS);
    // A crowned side leaves along the sketch's plane, a face: g2 against it is refused, as a patch's and a blend's are.
    expect(refusal(ops.surface.boundary({ curves, crown: 0.5, continuity: "g2" } as never, meta(ops, "g2")))).toMatch(/not supported yet: g2 against a face/);
    const step = must(ops.surface.boundary({ curves, crown: 0.5, name: "Dome" }, meta(ops, "the dome"))).feature;
    const up = measures(ops, "Dome");
    expect(up.bbox.max[2]).toBeGreaterThan(0.5);
    expect(up.area_mm2).toBeGreaterThan(200);
    must(ops.amend(step, { crown: -0.5 }, meta(ops, "down")));
    const down = measures(ops, "Dome");
    expect(down.bbox.min[2]).toBeLessThan(-0.5);
    expectClose(down.area_mm2, up.area_mm2, 1e-3 * up.area_mm2);
    must(ops.amend(step, { crown: 0 }, meta(ops, "flat")));
    expectClose(area(ops, "Dome"), 200, 1e-4);
    must(ops.undo(meta(ops, "bowed again")));
    const fresh = replayLog(kernel, solver, ops.entries().map((e) => e.entry));
    expect(fresh.getState().steps.map((s) => s.status)).toEqual(ops.getState().steps.map((s) => s.status));
    expectClose(must(fresh.inspect.measure({ body: "Dome" })).bodies[0]!.measures.area_mm2, down.area_mm2, 1e-6 * down.area_mm2);
  });

  // Value: protects=upstream's a_network_of_3d_lines_is_a_hyperbolic_paraboloid with the four lines drawn on four planar
  // sketches (NuoCAD has no 3D sketch): the Coons patch of z = x·y/10 over the 10 × 10 square has the paraboloid's area;
  // fails_when=the network ignores the v-curves or crosses them the wrong way; why_new=T4; seam=ReplicadKernel.boundaryNetwork;
  // no_claim=upstream's mesh-vertex check (the measure's area and box stand for it).
  it("spans a network of lines on four sketches as the hyperbolic paraboloid", () => {
    const ops = new PilotCadOps(kernel, solver);
    const ground = lines(ops, "XY", [[[0, 0], [10, 0]], [[0, 0], [0, 10]]], "Ground");
    const back = lines(ops, { origin: [0, 10, 0], x_dir: [1, 0, 0], y_dir: [0, 0, 1] }, [[[0, 0], [10, 10]]], "Back");
    const side = lines(ops, { origin: [10, 0, 0], x_dir: [0, 1, 0], y_dir: [0, 0, 1] }, [[[0, 0], [10, 10]]], "Side");
    const [a, d] = ground.curves as [string, string];
    const made = must(ops.surface.boundary({ u: [{ sketch: ground.sketch, curves: [a] }, { sketch: back.sketch, curves: back.curves }], v: [{ sketch: ground.sketch, curves: [d] }, side.curves[0]!], name: "Saddle" }, meta(ops, "the saddle")));
    expect(made.faces!.map((f) => f.role)).toEqual(["boundary"]);
    const want = simpson2((x, y) => Math.sqrt(1 + (x / 10) ** 2 + (y / 10) ** 2), 10, 200);
    const m = measures(ops, "Saddle");
    expectClose(m.area_mm2, want, 1e-3 * want);
    expectClose(m.bbox.max[2], 10, 1e-3);
    expectClose(m.bbox.min[2], 0, 1e-3);
  });

  // Upstream curves_that_run_past_the_crossings_bound_the_surface_between_them (#40008): each line drawn on past the last
  // crossing at one end or both, the surface is still the paraboloid over the square.
  it("bounds a network between its crossings, however far the curves run past them", () => {
    const want = simpson2((x, y) => Math.sqrt(1 + (x / 10) ** 2 + (y / 10) ** 2), 10, 200);
    for (const [before, after] of [[0, 0.05], [0, 0.6], [0.6, 0.6], [2, 0], [6, 6], [18, 3]] as const) {
      const ops = new PilotCadOps(kernel, solver);
      const [from, to] = [-before, 10 + after];
      const ground = lines(ops, "XY", [[[from, 0], [to, 0]], [[0, from], [0, to]]], "Ground");
      const back = lines(ops, { origin: [0, 10, 0], x_dir: [1, 0, 0], y_dir: [0, 0, 1] }, [[[from, from], [to, to]]], "Back");
      const side = lines(ops, { origin: [10, 0, 0], x_dir: [0, 1, 0], y_dir: [0, 0, 1] }, [[[from, from], [to, to]]], "Side");
      const [a, d] = ground.curves as [string, string];
      const made = must(ops.surface.boundary({ u: [{ sketch: ground.sketch, curves: [a] }, { sketch: back.sketch, curves: back.curves }], v: [{ sketch: ground.sketch, curves: [d] }, side.curves[0]!], name: "Saddle" }, meta(ops, "the saddle")));
      const m = measures(ops, "Saddle");
      expect(m.edges).toBe(4);
      expect(made.edges!.map((e) => e.role)).toEqual(["boundary|u1", "boundary|u2", "boundary|v1", "boundary|v2"]);
      expect(made.warnings).toEqual([]);
      expectClose(m.area_mm2, want, 1e-3 * want);
      expectClose([...m.bbox.min, ...m.bbox.max], [0, 0, 0, 10, 10, 10], 1e-3);
    }
  });

  // The far u-curve is three lines, the middle one drawn backwards, and runs past the square from inside its first line to
  // inside its last; an inner u-curve runs past it too.
  it("cuts a side of several curves at the crossings, and the curves inside too", () => {
    const ops = new PilotCadOps(kernel, solver);
    const s = lines(ops, "XY", [[[-5, 0], [15, 0]], [[-4, 5], [12, 5]], [[-5, 10], [3, 10]], [[6, 10], [3, 10]], [[6, 10], [15, 10]], [[0, -5], [0, 15]], [[10, 15], [10, -5]]]);
    const [near, inner, l1, l2, l3, v1, v2] = s.curves as [string, string, string, string, string, string, string];
    must(ops.surface.boundary({ u: [near, inner, { sketch: s.sketch, curves: [l1, l2, l3] }], v: [v1, v2], name: "Square" }, meta(ops, "the square")));
    const m = measures(ops, "Square");
    expectClose(m.area_mm2, 100, 1e-6);
    expect(m.edges).toBe(6);
    expectClose([...m.bbox.min, ...m.bbox.max], [0, 0, 0, 10, 10, 0], 1e-6);
  });

  // Value: protects=a flat network whose far u-curve and near v-curve are each two sketch lines drawn the natural way
  // (against the loop) fills the whole 10 × 10 square; fails_when=the loop's edges go to MakeWire in each curve's own
  // order, MakeWire skips the one that does not meet the wire yet, and the patch comes out an edge short (the final
  // review of the surfaces slices); why_new=review fix; seam=planarFill (chainedEdges, the validity check).
  it("fills a flat network whose sides are several curves drawn against the loop", () => {
    const ops = new PilotCadOps(kernel, solver);
    const s = lines(ops, "XY", [[[0, 0], [10, 0]], [[0, 10], [5, 10]], [[5, 10], [10, 10]], [[0, 0], [0, 4]], [[0, 4], [0, 10]], [[10, 0], [10, 10]]]);
    const [a, b1, b2, c1, c2, d] = s.curves as [string, string, string, string, string, string];
    const made = must(ops.surface.boundary({ u: [{ sketch: s.sketch, curves: [a] }, { sketch: s.sketch, curves: [b1, b2] }], v: [{ sketch: s.sketch, curves: [c1, c2] }, { sketch: s.sketch, curves: [d] }], name: "Square" }, meta(ops, "the square")));
    expect(made.faces!.map((f) => f.role)).toEqual(["boundary"]);
    const m = measures(ops, "Square");
    expectClose(m.area_mm2, 100, 1e-6);
    expect(m.edges).toBe(6);
  });

  // Value: protects=upstream's a_network_takes_curves_from_several_sketches: u-curves alone loft, one named by sketch and
  // one a bare id of the last sketch, the strip between a ground line and one 10 across and 5 up is 10·√125;
  // fails_when=a bare id reads the wrong sketch; why_new=T4; seam=ReplicadKernel.boundaryNetwork (ThruSections).
  it("lofts u-curves from several sketches", () => {
    const ops = new PilotCadOps(kernel, solver);
    const low = lines(ops, "XY", [[[0, 0], [10, 0]]], "Low");
    const high = lines(ops, { origin: [0, 0, 5], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }, [[[0, 10], [10, 10]]], "High").curves[0]!;
    must(ops.surface.boundary({ u: [{ sketch: low.sketch, curves: low.curves }, high], name: "Strip" }, meta(ops, "the strip")));
    expectClose(area(ops, "Strip"), 10 * Math.sqrt(125), 1e-6 * 10 * Math.sqrt(125));
  });

  // Value: protects=upstream's a_boundary_patch_refuses_values_it_cannot_hold, loops_that_do_not_connect_are_refused and
  // hostile_networks_are_refused, as far as NuoCAD takes them: each bad call is refused by what it asks, and leaves no
  // step; fails_when=a refusal lands a failed step, or a body's edge curve slips through unported; why_new=T4;
  // seam=PilotCadOps.surface.boundary and replay; no_claim=a strength (refused with the body edges it belongs to).
  it("refuses what it does not build, by name", () => {
    const ops = new PilotCadOps(kernel, solver);
    const walls = lines(ops, "XY", [...WALLS, [[30, 30], [40, 40]]]);
    const [a, b, far] = walls.curves as [string, string, string];
    const tri = lines(ops, "XY", [[[0, 0], [20, 0]], [[20, 0], [10, 15]], [[10, 15], [0, 0]]]).curves;
    const gap = lines(ops, "XY", [[[0, 0], [10, 0]], [[20, 0], [30, 0]], [[30, 0], [0, 0]]]).curves;
    const before = ops.entries().length;
    expect(refusal(ops.surface.boundary({ curves: tri, crown: 1 }, meta(ops, "a crowned triangle")))).toContain("not supported yet: a crown");
    const cases: [Record<string, unknown>, string][] = [
      [{ curves: [a] }, "2 to 4"],
      [{ curves: [a, b, far, far, far] }, "2 to 4"],
      [{ curves: [a, a] }, "each curve once"],
      [{ curves: [a, b], continuity: "g9" }, "continuity"],
      [{ curves: [a, b], continuity: ["g1", "g2", "g3"] }, "continuity"],
      [{ curves: [a, b], crown: 5 }, "crown"],
      [{ curves: [a, b], crown: "full" }, "crown"],
      [{ curves: [a, b], crown: 1, continuity: "g3" }, "not supported yet: g3"],
      [{ curves: [a, b], samples: 3 }, "samples"],
      [{ curves: [a, b], samples: 2.5 }, "samples"],
      [{ curves: [a, b], operation: "join" }, "network"],
      [{ curves: [a, b], v: [a, b] }, "network"],
      [{ u: [a, b], curves: [a, b] }, "loop patch"],
      [{ u: [a, b], crown: 1 }, "loop patch"],
      [{ u: [a, b], operation: "cut" }, "new or join"],
      [{ u: [a, b], operation: "join" }, "not supported yet: join"],
      [{ u: [{ body: "Sheet", edges: [[5, 10, 0]], continuity: "g1" }, b] }, "not supported yet"],
      [{ u: [{ curves: [a], continuity: "g1" }, b] }, "not supported yet"],
    ];
    for (const [params, want] of cases) expect(refusal(ops.surface.boundary(params as never, meta(ops, "a bad patch"))), JSON.stringify(params)).toContain(want);
    expect(refusal(ops.surface.boundary({ curves: [a, "nope"] }, meta(ops, "an unknown curve")), "BadParams")).toContain("curve");
    // What only the kernel sees is tried and refused: curves out of loop order, and a network whose curves miss.
    expect(refusal(ops.surface.boundary({ curves: [...gap], name: "Gap" }, meta(ops, "a gap")))).toContain("ends 10 mm from where l2 starts: list the curves in loop order");
    expect(refusal(ops.surface.boundary({ sketch: walls.sketch, u: [a, b], v: [far, a], name: "Miss" }, meta(ops, "a miss")))).toMatch(/u1 and v1 miss each other by 31\.62\d* mm/);
    expect(ops.entries().length).toBe(before);
  });
});

/** A rectangle on `plane` patched into a planar sheet `name`; its step id. */
function sheet(ops: PilotCadOps, plane: unknown, name: string, p0: P2, p1: P2): string {
  must(ops.sketch.create({ plane, name: `${name} sketch` } as never, meta(ops, `${name}'s sketch`)));
  must(ops.sketch.rectangleTwoPoint({ p0, p1 }, meta(ops, "a rectangle")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  return must(ops.surface.patch({ profiles: [0], name }, meta(ops, name))).feature;
}

/** A wall standing on XY: the lines through `points` in turn, extruded 10 up, one face per line; its step id. */
function polylineWall(ops: PilotCadOps, name: string, points: P2[], height = 10): string {
  must(ops.sketch.create({ plane: "XY", name: `${name} sketch` }, meta(ops, `${name}'s sketch`)));
  const curves = points.slice(1).map((q, k) => line(ops, points[k]!, q));
  must(ops.sketch.finish({}, meta(ops, "done")));
  return must(ops.surface.extrude({ curves, distance: height, name } as never, meta(ops, name))).feature;
}

const bodyNames = (ops: PilotCadOps) => ops.getState().bodies.map((b) => b.name).sort();

/** A box x −10…10, y 0…10, z −10…0 (`Box`), and a sheet `S` standing on its top in x = 0 (y 0…10, z z0…10), as upstream's
 *  box_and_standing_sheet. */
function boxAndStandingSheet(ops: PilotCadOps, z0: number): void {
  must(ops.sketch.create({ plane: { origin: [0, 0, -10], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }, name: "Box sketch" }, meta(ops, "the box")));
  must(ops.sketch.rectangleTwoPoint({ p0: [-10, 0], p1: [10, 10] }, meta(ops, "its outline")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  must(ops.solid.extrude({ distance: 10, name: "Box" }, meta(ops, "the box")));
  sheet(ops, "YZ", "S", [0, z0], [10, 10]);
}

/** The box of boxAndStandingSheet as it was. */
function boxUnchanged(ops: PilotCadOps): void {
  const m = measures(ops, "Box");
  expect(m.closed).toBe(true);
  expectClose(m.volume_mm3, 2000, 1e-9);
  expectClose(m.area_mm2, 1000, 1e-9);
}

/** The faces of the body `name` as its last step left them. */
const facesOf = (ops: PilotCadOps, name: string) => ops.getState().steps.filter((s) => s.bodyName === name && s.topology).at(-1)!.topology!.faces;

/** The L of upstream's l_on_a_floor: a wall of two faces (0, 0) → (20, 0) → (20, 20), 10 high, on a floor x 0…30,
 *  y −5…20 that ends where the legs end, so each cuts the other through. */
function lOnAFloor(): PilotCadOps {
  const ops = new PilotCadOps(kernel, solver);
  polylineWall(ops, "L", [[0, 0], [20, 0], [20, 20]]);
  sheet(ops, "XY", "Floor", [0, -5], [30, 20]);
  return ops;
}

const L_AT = { body: "L", point: [10, 0, 5] as [number, number, number] };
const FLOOR_IN = { body: "Floor", point: [10, 10, 0] as [number, number, number] };
const INSIDE = 2 * (18 * π + 4);

describe("surface.fillet", () => {
  // Value: protects=upstream's surface_fillet_rounds_the_seam_of_two_crossing_sheets: two flats of 20 × 8 and an exact
  // quarter cylinder (radius 2, 20 long), sewn into A, B gone, the round named after the faces it replaces; undo, redo
  // and a fresh replay give the same body; fails_when=the cut keeps the wrong side or the round is not sewn in;
  // why_new=T4 of the surfaces plan; seam=ReplicadKernel.surfaceCorner through PilotCadOps; no_claim=expressions.
  it("rounds the seam of two crossing sheets into one body", () => {
    const ops = new PilotCadOps(kernel, solver);
    const a = sheet(ops, "XY", "A", [-10, -10], [10, 10]);
    const b = sheet(ops, "XZ", "B", [-10, -10], [10, 10]);
    const made = must(ops.surface.fillet({ a: { body: "A", point: [0, 5, 0] }, b: { body: "B", point: [0, 0, 5] }, radius: 2 }, meta(ops, "round")));
    expect(made.faces!.map((f) => f.role).sort()).toEqual([`${a}:patch`, `${b}:patch`, `blend(${a}:patch|${b}:patch)`].sort());
    expect(bodyNames(ops)).toEqual(["A"]);
    const want = 2 * 20 * 8 + (π / 2) * 2 * 20;
    expectClose(area(ops, "A"), want, 1e-6 * want);
    must(ops.undo(meta(ops, "both back")));
    expect(bodyNames(ops)).toEqual(["A", "B"]);
    must(ops.redo(meta(ops, "rounded again")));
    expectClose(area(ops, "A"), want, 1e-6 * want);
    const fresh = replayLog(kernel, solver, ops.entries().map((e) => e.entry));
    expectClose(must(fresh.inspect.measure({ body: "A" })).bodies[0]!.measures.area_mm2, want, 1e-6 * want);
  });

  // Value: protects=an amend of the radius rebuilds the round, an amend of a side's point keeps the other side of the
  // seam (the step's own sewing does not hide its body from the amend), a radius the seam cannot take is refused as a
  // fresh call would be, and a rename of a body before the fillet is followed by its maker (references survive
  // renames); fails_when=the step reads the body by its old name, an amend of a side looks the bodies up at the head of
  // the log (B is sewn into A there), or an amend lands a step that fails; why_new=T4, the 2026-12-20 pre-landing
  // review; seam=PilotCadOps.amend and replay's surface tool.
  // Value: protects=an amend moves a surface fillet between trim none (a body of its own, named) and both (the rounds
  // sewn into the surfaces, no name) and back, the name following the trim as an extrude's follows its operation;
  // fails_when=either amend is refused (each refusal sent the caller to the other), or the way back records no name and
  // replay names the body afresh each run; why_new=pre-landing review of T4 (red team); seam=CadOps.cornerAmendName.
  it("follows an amend of trim none to both and back", () => {
    const ops = new PilotCadOps(kernel, solver);
    sheet(ops, "XY", "A", [-10, -10], [10, 10]);
    sheet(ops, "XZ", "B", [-10, -10], [10, 10]);
    const sides = { a: { body: "A", point: [0, 5, 0] }, b: { body: "B", point: [0, 0, 5] }, radius: 2 };
    const step = must(ops.surface.fillet({ ...sides, trim: "none", name: "R" } as never, meta(ops, "the round alone"))).feature;
    expect(bodyNames(ops).sort()).toEqual(["A", "B", "R"]);
    must(ops.amend(step, { trim: "both" }, meta(ops, "sewn in")));
    expect(bodyNames(ops)).toEqual(["A"]);
    must(ops.amend(step, { trim: "none" }, meta(ops, "alone again")));
    expect(typeof (ops.entries().at(-1)!.entry as { params: Record<string, unknown> }).params["name"]).toBe("string");
    const named = ops.getState().steps.find((s) => s.stepId === step)!;
    expect(bodyNames(ops)).toHaveLength(3);
    const fresh = replayLog(kernel, solver, ops.entries().map((e) => e.entry));
    expect(bodyNames(fresh).sort()).toEqual(bodyNames(ops).sort());
    expect(named.status).toBe("ok");
  });

  it("follows an amend of the radius and a rename of its body", () => {
    const ops = new PilotCadOps(kernel, solver);
    const a = sheet(ops, "XY", "A", [-10, -10], [10, 10]);
    sheet(ops, "XZ", "B", [-10, -10], [10, 10]);
    const step = must(ops.surface.fillet({ a: { body: "A", point: [0, 5, 0] }, b: { body: "B", point: [0, 0, 5] }, radius: 2 }, meta(ops, "round"))).feature;
    must(ops.amend(step, { radius: 3 }, meta(ops, "rounder")));
    const want = 2 * 20 * 7 + (π / 2) * 3 * 20;
    expectClose(area(ops, "A"), want, 1e-6 * want);
    // The other half of A, then back: the same areas (the sheets cross in their middles).
    must(ops.amend(step, { a: { body: "A", point: [0, -5, 0] } }, meta(ops, "the other half")));
    expectClose(area(ops, "A"), want, 1e-6 * want);
    expect(must(ops.inspect.measure({ body: "A" })).bodies[0]!.measures.bbox.max[1]).toBeLessThan(1e-6);
    must(ops.amend(step, { a: { body: "A", point: [0, 5, 0] } }, meta(ops, "back")));
    const head = ops.entries().length;
    expect(refusal(ops.amend(step, { radius: 50 }, meta(ops, "too round")))).toMatch(/50/);
    expect(ops.entries().length).toBe(head);
    must(ops.amend(a, { name: "Plate" }, meta(ops, "rename")));
    expect(bodyNames(ops)).toEqual(["Plate"]);
    expectClose(area(ops, "Plate"), want, 1e-6 * want);
    const fresh = replayLog(kernel, solver, ops.entries().map((e) => e.entry));
    expect(fresh.getState().steps.map((s) => s.status)).toEqual(ops.getState().steps.map((s) => s.status));
    expectClose(must(fresh.inspect.measure({ body: "Plate" })).bodies[0]!.measures.area_mm2, want, 1e-6 * want);
  });

  // Value: protects=upstream's surface_fillet_rounds_an_l_on_a_floor: the L's two legs are one seam of two edges, rounded
  // inside or outside as the floor's point picks, the rounds meeting in a mitre that carries the L's corner edge on;
  // first cuts back only the L, none leaves both whole and makes the rounds alone; fails_when=a leg's round runs past the
  // mitre, or a trim mode changes the wrong body; why_new=T4; seam=ReplicadKernel.surfaceCorner.
  it("rounds an L on a floor inside and outside, in every trim", () => {
    for (const [point, rounds, floor] of [[[10, 10, 0], INSIDE, 324], [[25, -3, 0], 44 * π - 8, 266]] as const) {
      const ops = lOnAFloor();
      must(ops.surface.fillet({ a: L_AT, b: { body: "Floor", point: [...point] }, radius: 2 }, meta(ops, "round")));
      expect(bodyNames(ops)).toEqual(["L"]);
      expect(facesOf(ops, "L")).toHaveLength(5);
      expectClose(area(ops, "L"), 320 + floor + rounds, 1e-5 * (320 + floor + rounds));
    }
    const first = lOnAFloor();
    must(first.surface.fillet({ a: L_AT, b: FLOOR_IN, radius: 2, trim: "first" }, meta(first, "round the L")));
    expect(facesOf(first, "L")).toHaveLength(4);
    expectClose(area(first, "L"), 320 + INSIDE, 1e-5 * (320 + INSIDE));
    expectClose(area(first, "Floor"), 750, 1e-9);
    const none = lOnAFloor();
    must(none.surface.fillet({ a: L_AT, b: FLOOR_IN, radius: 2, trim: "none", name: "Rounds" }, meta(none, "the rounds alone")));
    expect(bodyNames(none)).toEqual(["Floor", "L", "Rounds"]);
    expectClose(area(none, "L"), 400, 1e-9);
    expectClose(area(none, "Floor"), 750, 1e-9);
    expect(facesOf(none, "Rounds")).toHaveLength(2);
    expectClose(area(none, "Rounds"), INSIDE, 1e-5 * INSIDE);
  });

  // Value: protects=upstream's surface_fillet_rounds_a_closed_seam_across_a_surfaces_faces and
  // surface_fillet_rounds_across_a_sheet_of_two_coplanar_faces: a square tube's closed seam with four mitred rounds, and a
  // seam running across two flush faces of one sheet (its own edge between them not rounded); fails_when=a closed seam or
  // a seam across faces is cut short; why_new=T4; seam=ReplicadKernel.surfaceCorner; no_claim=upstream joins flush faces
  // into one, so the face counts differ from upstream's there.
  it("rounds a closed seam, and a seam across a sheet's flush faces", () => {
    const square: P2[] = [[0, 0], [20, 0], [20, 20], [0, 20], [0, 0]];
    for (const [point, rounds, floor] of [[[10, 10, 0], 4 * (16 * π + 8), 256], [[-5, -5, 0], 96 * π - 32, 1600 - 576]] as const) {
      const ops = new PilotCadOps(kernel, solver);
      polylineWall(ops, "T", square);
      sheet(ops, "XY", "Floor", [-10, -10], [30, 30]);
      must(ops.surface.fillet({ a: { body: "T", point: [10, 0, 5] }, b: { body: "Floor", point: [...point] }, radius: 2 }, meta(ops, "round")));
      expect(facesOf(ops, "T")).toHaveLength(9);
      expectClose(area(ops, "T"), 640 + floor + rounds, 1e-2);
    }
    for (const [command, size, blend] of [["fillet", "radius", (π / 2) * 2 * 20], ["chamfer", "distance", 2 * Math.SQRT2 * 20]] as const) {
      const ops = new PilotCadOps(kernel, solver);
      sheet(ops, "XY", "A", [-10, -10], [0, 10]);
      sheet(ops, "XY", "A2", [0, -10], [10, 10]);
      must(ops.surface.stitch({ bodies: ["A", "A2"], allow_open: true }, meta(ops, "one sheet")));
      sheet(ops, "XZ", "B", [-10, -10], [10, 10]);
      const params = { a: { body: "A", point: [5, 5, 0] }, b: { body: "B", point: [5, 0, 5] }, [size]: 2 };
      must(command === "fillet" ? ops.surface.fillet(params as never, meta(ops, "round")) : ops.surface.chamfer(params as never, meta(ops, "bevel")));
      expect(bodyNames(ops)).toEqual(["A"]);
      expectClose(area(ops, "A"), 320 + blend, 1e-3 * (320 + blend));
    }
  });

  // Value: protects=upstream's surface_fillet_rounds_a_sheet_standing_on_a_solid_face and
  // surface_fillet_rounds_a_surface_of_several_faces_on_a_solid_face: the ball rolls on the solid's face at the point,
  // the sheet is cut back and sewn to the round under its own name whichever side the solid is and whatever the trim,
  // none makes the round alone, and the solid never changes; fails_when=the solid is cut or the sheet keeps its foot;
  // why_new=T4; seam=ReplicadKernel.surfaceCorner with a solid side.
  it("rounds a sheet standing on a solid's face, the solid unchanged", () => {
    const round = (π / 2) * 2 * 10;
    const sheetAt = { body: "S", point: [0, 5, 6] as [number, number, number] }, topAt = { body: "Box", point: [5, 5, 0] as [number, number, number] };
    for (const [z0, trim, solidFirst] of [[-5, "both", false], [0, "both", false], [-5, "first", false], [-5, "both", true], [-5, "first", true]] as const) {
      const ops = new PilotCadOps(kernel, solver);
      boxAndStandingSheet(ops, z0);
      const [a, b] = solidFirst ? [topAt, sheetAt] : [sheetAt, topAt];
      const made = must(ops.surface.fillet({ a, b, radius: 2, trim }, meta(ops, "round")));
      const label = `z0 ${z0} ${trim} solid first ${solidFirst}`;
      boxUnchanged(ops);
      expect(bodyNames(ops), label).toEqual(["Box", "S"]);
      expect(made.faces!.filter((f) => f.role.startsWith("blend(")), label).toHaveLength(1);
      const m = measures(ops, "S");
      expectClose(m.area_mm2, 80 + round, 1e-3);
      expectClose(m.bbox.min[0], 0, 1e-6);
      expectClose(m.bbox.max[0], 2, 1e-6);
      expectClose(m.bbox.min[2], 0, 1e-6);
      expectClose(m.bbox.max[2], 10, 1e-6);
    }
    const none = new PilotCadOps(kernel, solver);
    boxAndStandingSheet(none, -5);
    must(none.surface.fillet({ a: sheetAt, b: topAt, radius: 2, trim: "none", name: "Round" }, meta(none, "the round alone")));
    boxUnchanged(none);
    expectClose(area(none, "S"), 150, 1e-9);
    expectClose(area(none, "Round"), round, 1e-3);
    // The L of the floor case standing on a box's top instead: the L cut back and sewn to its rounds, the box as it was.
    const l = new PilotCadOps(kernel, solver);
    must(l.sketch.create({ plane: { origin: [0, 0, -10], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }, name: "Box sketch" }, meta(l, "the box")));
    must(l.sketch.rectangleTwoPoint({ p0: [0, -5], p1: [30, 20] }, meta(l, "its outline")));
    must(l.sketch.finish({}, meta(l, "done")));
    must(l.solid.extrude({ distance: 10, name: "Box" }, meta(l, "the box")));
    must(l.sketch.create({ plane: { origin: [0, 0, -5], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }, name: "L sketch" }, meta(l, "the L")));
    const legs = [line(l, [0, 0], [20, 0]), line(l, [20, 0], [20, 20])];
    must(l.sketch.finish({}, meta(l, "done")));
    must(l.surface.extrude({ curves: legs, distance: 15, name: "L" } as never, meta(l, "the L")));
    must(l.surface.fillet({ a: L_AT, b: { body: "Box", point: [10, 10, 0] }, radius: 2 }, meta(l, "round")));
    expect(facesOf(l, "L")).toHaveLength(4);
    expectClose(area(l, "L"), 320 + INSIDE, 1e-5 * (320 + INSIDE));
    expectClose(measures(l, "Box").volume_mm3, 7500, 1e-9);
  });

  // Value: protects=upstream's surface_fillet_rounds_every_seam_of_an_arch_on_a_solid_face: an arch standing on a box's
  // top meets it along two lines, each its own round (r = 1, each turning through π/2 + asin ¼); none makes both rounds,
  // pieces of one body (NuoCAD's one body per step); fails_when=only one seam is rounded; why_new=T4;
  // seam=ReplicadKernel.surfaceCorner; no_claim=upstream's one body per round with none.
  it("rounds every seam of an arch on a solid's face", () => {
    const b = Math.asin(0.25);
    const arch = (trim: "both" | "first" | "none") => {
      const ops = new PilotCadOps(kernel, solver);
      must(ops.sketch.create({ plane: { origin: [0, 0, -10], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }, name: "Box sketch" }, meta(ops, "the box")));
      must(ops.sketch.rectangleTwoPoint({ p0: [-5, -5], p1: [5, 5] }, meta(ops, "its outline")));
      must(ops.sketch.finish({}, meta(ops, "done")));
      must(ops.solid.extrude({ distance: 10, name: "Box" }, meta(ops, "the box")));
      must(ops.sketch.create({ plane: "XZ", name: "Arch sketch" }, meta(ops, "the arch")));
      const arc = must(ops.sketch.arcThreePoint({ start: [4, 3], end: [-4, 3], through: [0, -5] }, meta(ops, "the arc"))).created!.curves[0]!;
      must(ops.sketch.finish({}, meta(ops, "done")));
      must(ops.surface.extrude({ curves: [arc], distance: 10, extent: "symmetric", name: "Arch" } as never, meta(ops, "the arch")));
      must(ops.surface.fillet({ a: { body: "Arch", point: [0, 0, 5] }, b: { body: "Box", point: [0, 0, 0] }, radius: 1, trim, ...(trim === "none" ? { name: "Rounds" } : {}) }, meta(ops, "round")));
      expectClose(measures(ops, "Box").volume_mm3, 1000, 1e-9);
      return ops;
    };
    for (const trim of ["both", "first"] as const) {
      const ops = arch(trim);
      expect(facesOf(ops, "Arch")).toHaveLength(3);
      expectClose(area(ops, "Arch"), 10 * (6 * π - 8 * b), 1e-3 * 10 * (6 * π - 8 * b));
    }
    const none = arch("none");
    expect(facesOf(none, "Rounds")).toHaveLength(2);
    expectClose(area(none, "Rounds"), 20 * (π / 2 + b), 1e-3 * 20 * (π / 2 + b));
  });

  // Value: protects=upstream's surface_fillet_refuses_what_it_cannot_round, surface_fillet_to_a_solid_face_refuses_what_it_cannot_round
  // and surface_fillet_refuses_an_l_ending_inside_a_larger_floor: each is refused and nothing lands; fails_when=a bad call
  // lands a failed step or changes a body; why_new=T4; seam=PilotCadOps.surface.fillet and ReplicadKernel.surfaceCorner.
  it("refuses what it cannot round, by name", () => {
    const ops = new PilotCadOps(kernel, solver);
    boxAndStandingSheet(ops, -5);
    sheet(ops, "XY", "A", [-40, -10], [-15, 10]);
    sheet(ops, "XZ", "B", [-40, -10], [-15, 10]);
    sheet(ops, { origin: [0, 0, 5], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }, "Far", [-40, -30], [-15, -20]);
    sheet(ops, "YZ", "Narrow", [2, -5], [8, 10]);
    sheet(ops, "YZ", "Short", [0, 3], [10, 10]);
    polylineWall(ops, "L", [[40, 0], [60, 0], [60, 20]]);
    sheet(ops, "XY", "Floor", [35, -5], [70, 30]);
    must(ops.sketch.create({ plane: { origin: [20, 0, 0], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }, name: "Other sketch" }, meta(ops, "another box")));
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [4, 4] }, meta(ops, "its outline")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 4, name: "Other" }, meta(ops, "another box")));
    const before = ops.entries().length;
    const at = (body: string, point: [number, number, number]) => ({ body, point });
    const aSide = at("A", [-25, -5, 0]), bSide = at("B", [-25, 0, 5]), top = at("Box", [5, 5, 0]);
    const cases: [Record<string, unknown>, string, string?][] = [
      [{ a: aSide, b: bSide }, "/radius"],
      [{ a: aSide, b: bSide, radius: 0 }, "above 0"],
      [{ a: aSide, b: bSide, radius: -1 }, "above 0"],
      [{ a: aSide, b: aSide, radius: 1 }, "another body"],
      [{ a: aSide, b: at("Nope", [0, 0, 5]), radius: 1 }, "a body on the path"],
      [{ a: { body: "A" }, b: bSide, radius: 1 }, "point"],
      [{ a: aSide, radius: 1 }, "{body, point}"],
      [{ a: aSide, b: bSide, radius: 1, extend: true }, "not supported yet: extending"],
      [{ a: aSide, b: bSide, radius: 1, trim: "half" }, "both, first or none"],
      [{ a: aSide, b: bSide, radius: 1, name: "R" }, "only trim none"],
      [{ a: top, b: at("Other", [22, 2, 4]), radius: 1 }, "both solids"],
      [{ a: aSide, b: at("Far", [-25, -25, 5]), radius: 1 }, "do not meet", "KernelFailure"],
      [{ a: aSide, b: bSide, radius: 500 }, "does not fit the seam through", "KernelFailure"],
      [{ a: at("A", [-25, -1, 0]), b: bSide, radius: 2 }, "cuts away A's point", "KernelFailure"],
      [{ a: at("Narrow", [0, 5, 6]), b: top, radius: 2 }, "ends inside Box without cutting it through", "KernelFailure"],
      [{ a: at("Short", [0, 5, 6]), b: top, radius: 2 }, "do not meet", "KernelFailure"],
      [{ a: at("L", [50, 0, 5]), b: at("Floor", [50, 10, 0]), radius: 2 }, "ends inside Floor without cutting it through", "KernelFailure"],
    ];
    for (const [params, want, code] of cases) {
      const r = ops.surface.fillet(params as never, meta(ops, "a bad round"));
      expect(r.ok, JSON.stringify(params)).toBe(false);
      if (!r.ok) {
        expect(r.error.what, JSON.stringify(params)).toContain(want);
        // A refusal the kernel names (`code` KernelFailure) comes back through the trial build as BadParams too.
        expect(r.error.code, `${JSON.stringify(params)} (${code ?? "checked before the kernel"})`).toBe("BadParams");
      }
    }
    expect(ops.entries().length).toBe(before);
    boxUnchanged(ops);
    expectClose(area(ops, "S"), 150, 1e-9);
  });
});

describe("surface.chamfer", () => {
  // Value: protects=upstream's surface_chamfer_bevels_the_seam_of_two_crossing_sheets and surface_chamfer_bevels_an_l_on_a_floor:
  // an equal bevel 2√2 wide, two distances (flats 8 and 7 deep, a bevel √13 wide), by an angle, none (both whole, the bevel
  // alone), and the L's bevels mitred at its corner with the reference (the face whose normal points most up) the same
  // along the seam; fails_when=a distance goes on the wrong side; why_new=T4; seam=ReplicadKernel.surfaceCorner (MakeChamfer).
  it("bevels crossing sheets and an L on a floor", () => {
    const crossing = (extra: Record<string, unknown>) => {
      const ops = new PilotCadOps(kernel, solver);
      sheet(ops, "XY", "A", [-10, -10], [10, 10]);
      sheet(ops, "XZ", "B", [-10, -10], [10, 10]);
      must(ops.surface.chamfer({ a: { body: "A", point: [0, 5, 0] }, b: { body: "B", point: [0, 0, 5] }, distance: 2, ...extra } as never, meta(ops, "bevel")));
      return ops;
    };
    expectClose(area(crossing({}), "A"), 320 + 40 * Math.SQRT2, 1e-6 * 400);
    expectClose(area(crossing({ distance2: 3 }), "A"), 160 + 140 + 20 * Math.sqrt(13), 1e-6 * 400);
    expect(facesOf(crossing({ angle: 30 }), "A")).toHaveLength(3);
    const none = crossing({ trim: "none", name: "Bevel" });
    expectClose(area(none, "A"), 400, 1e-6);
    expectClose(area(none, "B"), 400, 1e-6);
    expectClose(area(none, "Bevel"), 40 * Math.SQRT2, 1e-6 * 40);
    const equal = lOnAFloor();
    must(equal.surface.chamfer({ a: L_AT, b: FLOOR_IN, distance: 2 }, meta(equal, "bevel")));
    expect(facesOf(equal, "L")).toHaveLength(5);
    expectClose(area(equal, "L"), 644 + 76 * Math.SQRT2, 1e-5 * 750);
    const two = lOnAFloor();
    const made = must(two.surface.chamfer({ a: L_AT, b: FLOOR_IN, distance: 2, distance2: 1 }, meta(two, "bevel")));
    expect(made.faces!.filter((f) => f.role.startsWith("chamfer("))).toHaveLength(2);
    expectClose(area(two, "L"), 320 + 361 + 39 * Math.sqrt(5), 1e-5 * 750);
  });

  // Value: protects=upstream's surface_chamfer_refuses_a_reference_that_changes_along_a_seam: a fold whose faces lean one
  // up and one down standing across a level sheet: the face pointing most up is the fold's at one edge of the seam and
  // the sheet's at the other, so two distances or an angle are refused naming the seam, and an equal bevel builds;
  // fails_when=the distances silently swap sides partway; why_new=T4; seam=ReplicadKernel.surfaceCorner.
  it("refuses a reference that changes along a seam", () => {
    const fold = () => {
      const ops = new PilotCadOps(kernel, solver);
      must(ops.sketch.create({ plane: "YZ", name: "A sketch" }, meta(ops, "the fold")));
      const curves = [line(ops, [0, 0], [10, 10]), line(ops, [10, 10], [0, 20])];
      must(ops.sketch.finish({}, meta(ops, "done")));
      must(ops.surface.extrude({ curves, distance: 20, extent: "symmetric", name: "A" } as never, meta(ops, "the fold")));
      sheet(ops, "YZ", "B", [-10, 0], [15, 20]);
      return ops;
    };
    const sides = { a: { body: "A", point: [5, 5, 5] }, b: { body: "B", point: [0, -5, 10] }, distance: 1 };
    for (const extra of [{ distance2: 2 }, { angle: 30 }]) {
      for (const flip of [false, true]) {
        const ops = fold();
        const before = ops.entries().length;
        const r = ops.surface.chamfer({ ...sides, ...extra, flip } as never, meta(ops, "bevel"));
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.error.what).toMatch(/changes along the seam through \[0, 5, (5|15)\] mm: give `distance` alone/);
        expect(ops.entries().length).toBe(before);
      }
    }
    const ops = fold();
    must(ops.surface.chamfer(sides as never, meta(ops, "equal")));
    expect(facesOf(ops, "A")).toHaveLength(5);
  });
});
