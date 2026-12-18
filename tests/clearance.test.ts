// inspect.clearance (upstream crates/engine/src/cmd/clearance.rs at 0d753a903ace19a2d8c0ddee6f98d845df70b223), called
// through PilotCadOps.read as an agent calls it. The oracle values are exact for boxes: a gap is the distance between
// parallel faces, an overlap the volume of the shared box.

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import type { ClearanceResult } from "../src/ops/commands/inspect.clearance.js";
import type { GapResult } from "../src/ops/commands/inspect.gap.js";
import { box, expectClose, kernel, meta, must, refused, solver } from "./support.js";

/** A: 40 × 30 × 20 from the origin. B: 18 wide, 2 mm past A in x (x 42..60). C: overlaps A by 5 × 30 × 20 (x 35..50,
 *  further along y so it stays clear of B). */
function design() {
  const ops = new PilotCadOps(kernel, solver);
  const a = box(ops, { name: "A" }).extrude;
  const b = box(ops, { p0: [42, 0], p1: [60, 30], name: "B" }).extrude;
  return { ops, a, b };
}

const clearance = (ops: PilotCadOps, params: Record<string, unknown> = {}) => must(ops.read("inspect.clearance", params)) as ClearanceResult;

describe("inspect.clearance", () => {
  // Value: protects=upstream's near list: a pair closer than `clearance` is listed with its exact distance and closest
  // points, and NuoCAD names the faces there by step and role; fails_when=the distance is measured on a mesh, a clearance
  // of 2 lists a pair 2 apart (upstream's test is strict), or the faces are not A's +x side and B's -x side;
  // why_new=no command measured between bodies; seam=GeometryKernel.distance, Replayer.facesNamedAt; no_claim=the order of
  // faces at an edge.
  it("lists a pair closer than the clearance with its distance, closest points and faces", () => {
    const { ops, a, b } = design();
    const none = clearance(ops, { clearance: 2 });
    expect(none.near).toEqual([]);
    expect(none.pairs_checked).toBe(1);
    const r = clearance(ops, { clearance: 2.5 });
    expect(r.overlaps).toEqual([]);
    expect(r.near).toHaveLength(1);
    const n = r.near[0]!;
    expect([n.a, n.b]).toEqual(["A", "B"]);
    expectClose(n.distance_mm, 2);
    expectClose(n.from[0], 40);
    expectClose(n.to[0], 42);
    expect(n.a_side.maker).toBe(a.feature);
    expect(n.b_side.maker).toBe(b.feature);
    // The closest points of two parallel faces lie on A's wall at x 40 and B's wall at x 42 (an edge or corner of them).
    const walls = (side: typeof n.a_side) => side.faces.map((f) => f.role);
    expect(walls(n.a_side)).toContain("side:l2");
    expect(walls(n.b_side)).toContain("side:l4");
    expect(r.pairs_reused).toBe(1);
  });

  // Value: protects=upstream's overlaps: volume, box and centre of the shared part, and a pair that only touches is contact
  // (not near at clearance 0, near at 0 with a clearance); fails_when=an overlap is reported as near, or contact as an
  // overlap; why_new=as above; seam=Replayer.overlapOf (GeometryKernel.boolean intersect); no_claim=area beyond positive.
  it("measures an overlap's volume, box and centre, and counts touching as contact", () => {
    const { ops } = design();
    box(ops, { p0: [35, 0], p1: [50, 30], name: "C" });
    const r = clearance(ops, { bodies: ["A", "C"] });
    expect(r.overlaps).toHaveLength(1);
    const o = r.overlaps[0]!;
    expectClose(o.volume_mm3, 5 * 30 * 20);
    expectClose([...o.bbox.min, ...o.bbox.max], [35, 0, 0, 40, 30, 20], 1e-4);
    expectClose(o.center, [37.5, 15, 10]);
    expect(o.area_mm2).toBeGreaterThan(0);

    const touch = new PilotCadOps(kernel, solver);
    box(touch, { name: "A" });
    box(touch, { p0: [40, 0], p1: [60, 30], name: "D" });
    expect(clearance(touch)).toMatchObject({ overlaps: [], near: [] });
    const c = clearance(touch, { clearance: 1 });
    expect(c.overlaps).toEqual([]);
    expect(c.near).toHaveLength(1);
    expect(c.near[0]!.distance_mm).toBe(0);
  });

  // Value: protects=upstream's pair selection: `against` pairs only across the two lists, `pairs` names exactly the
  // pairs, boxes rule far pairs out, `nearest` lists each body's nearest others; fails_when=pairs inside `against` are
  // checked, or a far pair is measured; why_new=as above; seam=clearance() selection; no_claim=timings.
  it("selects pairs by bodies, against and pairs, prunes by boxes, and lists the nearest", () => {
    const { ops } = design();
    box(ops, { p0: [200, 0], p1: [210, 10], name: "Far" });
    const all = clearance(ops, { clearance: 5, nearest: 2 });
    expect(all.bodies).toBe(3);
    expect(all.pairs_checked).toBe(1);
    expect(all.pairs_pruned).toBe(2);
    expect(all.near.map((n) => [n.a, n.b])).toEqual([["A", "B"]]);
    expect(all.nearest["A"]!.map((x) => x.body)).toEqual(["B", "Far"]);
    expectClose(all.nearest["A"]![0]!.distance_mm, 2);
    expectClose(all.nearest["A"]![1]!.distance_mm, 160);
    const against = clearance(ops, { bodies: ["A"], against: ["Far"], clearance: 500 });
    expect(against.near.map((n) => [n.a, n.b])).toEqual([["A", "Far"]]);
    const listed = clearance(ops, { pairs: [["Far", "B"], ["B", "Far"]], clearance: 500 });
    expect(listed.pairs_checked).toBe(1);
    expect(listed.near.map((n) => [n.a, n.b])).toEqual([["B", "Far"]]);
    expect(clearance(ops, { bodies: ["A"] }).note).toMatch(/nothing was checked/);
  });

  // Value: protects=upstream's refusals: `pairs` with `bodies`, a body paired with itself, a clearance out of range, and a
  // name that is no body (NuoCAD: UnresolvedReference listing the bodies); fails_when=any is accepted; why_new=as above;
  // seam=the schema and clearance(); no_claim=the wording beyond the pointer.
  it("refuses pairs with bodies, a body paired with itself, a range and an unknown body", () => {
    const { ops } = design();
    expect(refused(ops.read("inspect.clearance", { pairs: [["A", "B"]], bodies: ["A"] }), "BadParams").context).toMatchObject({ pointer: "/pairs" });
    expect(refused(ops.read("inspect.clearance", { pairs: [["A", "A"]] }), "BadParams").context).toMatchObject({ pointer: "/pairs/0" });
    expect(refused(ops.read("inspect.clearance", { clearance: -1 }), "BadParams").context).toMatchObject({ pointer: "/clearance" });
    const unknown = refused(ops.read("inspect.clearance", { bodies: ["A", "Nope"] }), "UnresolvedReference");
    expect(unknown.context).toMatchObject({ pointer: "/bodies/1", candidates: ["A", "B"] });
  });

  // Value: protects=the kernel seam's face narrowing: a distance between chosen faces ignores the rest of each body;
  // fails_when=the faces are ignored (the shortest gap comes back) or an index past the body is accepted; why_new=the seam
  // gained distance(a, b, aFaces, bFaces); seam=GeometryKernel.distance; no_claim=closest points at ties.
  it("measures between chosen faces only, and refuses a face the body does not have", () => {
    const { ops } = design();
    const bodies = new Map(ops.displayBodies().map((x) => [x.name, x.body]));
    const a = bodies.get("A")!, b = bodies.get("B")!;
    const top = kernel.topology(a).faces.find((f) => Math.abs(f.center[2] - 20) < 1e-9)!.index;
    const bottom = kernel.topology(b).faces.find((f) => Math.abs(f.center[2]) < 1e-9)!.index;
    expectClose(kernel.distance(a, b).distance, 2);
    // A's top (z 20, x 0..40) and B's bottom (z 0, x 42..60): 2 across and 20 down.
    expectClose(kernel.distance(a, b, [top], [bottom]).distance, Math.hypot(2, 20));
    expect(() => kernel.distance(a, b, [99])).toThrow(/has no face 99/);
    const moved = kernel.translate(b, [-1, 0, 0]);
    expectClose(kernel.distance(a, moved).distance, 1);
  });

  // Value: protects=NuoCAD's `evidence`: each overlap carries the shared volume's triangles, inside the overlap's box, for
  // the view to draw in red; without it no triangles are sent; fails_when=the mesh is another body's or missing;
  // why_new=R6 of docs/plans/2026-12-16-clearance-requirements.md (the overlay); seam=Replayer.overlapMesh;
  // no_claim=the triangle count (the kernel's mesher).
  it("sends the shared volume's triangles with evidence", () => {
    const { ops } = design();
    box(ops, { p0: [35, 0], p1: [41, 30], name: "C" });
    expect(clearance(ops).overlaps[0]!.evidence_mesh).toBeUndefined();
    const o = clearance(ops, { evidence: true }).overlaps[0]!;
    const m = o.evidence_mesh!;
    expect(m.indices.length).toBeGreaterThan(0);
    expect(m.indices.length % 3).toBe(0);
    expect(Math.max(...m.indices)).toBeLessThan(m.positions.length / 3);
    for (let k = 0; k < m.positions.length; k++) {
      const axis = k % 3;
      expect(m.positions[k]!).toBeGreaterThanOrEqual(o.bbox.min[axis]! - 1e-3);
      expect(m.positions[k]!).toBeLessThanOrEqual(o.bbox.max[axis]! + 1e-3);
    }
  });
});

/** A 10 mm cube (Chip) under an L-shaped lid (Lid): a plate 3 mm above the cube's top (z 13..15) and a wall 1 mm past
 *  its side (x 11..13, z 0..13), both 10 deep in y. */
function chipUnderLid() {
  const ops = new PilotCadOps(kernel, solver);
  const chip = box(ops, { p1: [10, 10], distance: 10, name: "Chip" }).extrude;
  must(ops.sketch.create({ plane: "XZ" }, meta(ops, "the lid's section")));
  // On XZ a sketch's y runs along world -z.
  const section: [number, number][] = [[-5, 13], [11, 13], [11, 0], [13, 0], [13, 13], [30, 13], [30, 15], [-5, 15]];
  must(ops.sketch.line({ points: section.map(([x, z]) => [x, -z]), closed: true }, meta(ops, "the lid's L")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  const lid = must(ops.solid.extrude({ distance: 10, name: "Lid" }, meta(ops, "the lid")));
  return { ops, chip, lid };
}

const gap = (ops: PilotCadOps, params: Record<string, unknown>) => must(ops.read("inspect.gap", params)) as GapResult;

describe("inspect.gap", () => {
  // Value: protects=the directional gap (the plugin's "axial gap above the chip, not the sidewall"): along z the chip
  // travels 3 before it meets the lid's plate while the shortest gap is 1 (the wall), and a tilted direction meets the
  // wall; fails_when=the directional gap returns the shortest distance, overshoots the plate, or a tilted walk misses the
  // wall; why_new=no command measured a gap along a direction; seam=clearance.ts directionalGap, Replayer.gapAlong;
  // no_claim=the closest points' faces at a corner.
  it("measures the gap along an axis, a vector and a face's normal beside the shortest gap", () => {
    const { ops, chip } = chipUnderLid();
    const shortest = gap(ops, { a: "Chip", b: "Lid" });
    expect(shortest.measured).toBe("shortest_3d");
    expectClose(shortest.gap_mm!, 1);
    const up = gap(ops, { a: "Chip", b: "Lid", along: "z" });
    expect(up).toMatchObject({ measured: "along", along: [0, 0, 1], unknown: null, overlap_mm3: null });
    expectClose(up.gap_mm!, 3);
    expectClose(up.shortest_mm!, 1);
    expectClose(up.from![2], 10);
    expectClose(up.to![2], 13);
    expect(up.a_side!.faces.map((f) => f.role)).toContain("top");
    expectClose(gap(ops, { a: "Chip", b: "Lid", along: [1, 0, 1] }).gap_mm!, Math.SQRT2);
    expectClose(gap(ops, { a: "Chip", b: "Lid", along: { normal: { step: chip.feature, role: "top" } } }).gap_mm!, 3);
    expectClose(gap(ops, { a: "Chip", b: "Lid", along: { normal: { step: chip.feature, role: "side:l2" } } }).gap_mm!, 1);
    // Only the chip's top takes part: still 3 along z, and the shortest from the top's edge to the wall is 1.
    expectClose(gap(ops, { a: "Chip", b: "Lid", a_faces: [{ step: chip.feature, role: "top" }], along: "z" }).gap_mm!, 3);
  });

  // Value: protects=a direction with nothing ahead is unknown, never a pass, and bodies that overlap have no gap;
  // fails_when=a walk away from the lid reports a number, or an overlap reports a gap; why_new=as above;
  // seam=directionalGap's reach, measureGap's overlap check; no_claim=the wording beyond its gist.
  it("is unknown with nothing ahead, none when the bodies overlap, and names a lost face", () => {
    const { ops, chip } = chipUnderLid();
    const down = gap(ops, { a: "Chip", b: "Lid", along: "-z" });
    expect(down.gap_mm).toBeNull();
    expect(down.unknown).toMatch(/nothing of b lies ahead/);
    expect(gap(ops, { a: "Chip", b: "Lid", along: "-x" }).unknown).toMatch(/nothing of b lies ahead/);
    expect(gap(ops, { a: "Chip", b: "Lid", along: [0, 0, 0] }).unknown).toMatch(/zero vector/);
    const lost = gap(ops, { a: "Chip", b: "Lid", a_faces: [{ step: chip.feature, role: "side:l9" }] });
    expect(lost.lost).toMatchObject({ side: "a", error: expect.stringMatching(/does not exist/) });
    expect(lost.lost!.candidates).toContain("top");
    box(ops, { p0: [5, 5], p1: [8, 8], distance: 12, name: "Pin" });
    const pinned = gap(ops, { a: "Chip", b: "Pin", along: "z" });
    expect(pinned.gap_mm).toBeNull();
    expectClose(pinned.overlap_mm3!, 3 * 3 * 10);
    refused(ops.read("inspect.gap", { a: "Chip", b: "Chip" }), "BadParams");
  });
});
