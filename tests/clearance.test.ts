// inspect.clearance (upstream crates/engine/src/cmd/clearance.rs at 0d753a903ace19a2d8c0ddee6f98d845df70b223), called
// through PilotCadOps.read as an agent calls it. The oracle values are exact for boxes: a gap is the distance between
// parallel faces, an overlap the volume of the shared box.

import { describe, expect, it, vi } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import type { ClearanceResult } from "../src/ops/commands/inspect.clearance.js";
import type { GapResult } from "../src/ops/commands/inspect.gap.js";
import { directionalGap, GAP_STEPS, GAP_TRAVEL_MM, measureGap, type GapReads } from "../src/ops/clearance.js";
import type { ReplayState } from "../src/ops/replay.js";
import { KernelFailure, type Body, type BodyDistance, type Vec3 } from "../src/kernel/types.js";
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

  // The nearest are found by measuring the others in the order of how close their boxes come and stopping at the first
  // whose box is too far: what is listed is what measuring every pair lists, ties by the design's order included.
  it("lists the nearest that measuring every pair finds, and measures few", () => {
    const ops = new PilotCadOps(kernel, solver);
    const places = [[0, 0], [30, 0], [60, 0], [0, 25], [30, 32], [75, 30], [0, 70], [31, 61], [60, 60]] as const;
    places.forEach(([x, y], i) => box(ops, { p0: [x, y], p1: [x + 10, y + 10], distance: 10, name: `B${i}` }));
    // One body whose box is far closer to the others than it is itself: an L round an empty corner.
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "an L")));
    for (const [p0, p1] of [[[-20, -20], [-15, 90]], [[-15, -20], [100, -15]]] as [[number, number], [number, number]][]) must(ops.sketch.rectangleTwoPoint({ p0, p1 }, meta(ops, "a leg")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.execute("solid.extrude", { distance: 10, name: "L" }, meta(ops, "the L")));
    const measured = vi.spyOn(kernel, "distance");
    const names = clearance(ops, { nearest: 1 }).nearest;
    const pairs = (places.length * (places.length + 1)) / 2;
    expect(measured.mock.calls.length).toBeLessThan(pairs / 2);
    measured.mockRestore();
    const bodies = Object.keys(names);
    for (const nearest of [1, 3, bodies.length]) {
      const got = clearance(ops, { nearest }).nearest;
      for (const [i, a] of bodies.entries()) {
        const every = bodies
          .filter((b) => b !== a)
          .map((b) => ({ body: b, distance_mm: clearance(ops, { pairs: [[a, b]], clearance: 1000 }).near[0]!.distance_mm, at: bodies.indexOf(b) }))
          .sort((x, y) => x.distance_mm - y.distance_mm || x.at - y.at)
          .slice(0, nearest);
        expect(got[a]!.map((x) => x.body), `${a} (${i}), ${nearest} nearest`).toEqual(every.map((x) => x.body));
        expectClose(got[a]!.map((x) => x.distance_mm), every.map((x) => x.distance_mm), 1e-9);
      }
    }
  });

  it("keeps the design's order among the nearest that the tolerance counts as touching", () => {
    const ops = new PilotCadOps(kernel, solver);
    box(ops, { p0: [0, 0], p1: [10, 10], distance: 10, name: "A" });
    box(ops, { p0: [10.5, 0], p1: [20.5, 10], distance: 10, name: "B" });
    box(ops, { p0: [0, 10.1], p1: [10, 20.1], distance: 10, name: "C" });
    const nearest = (n: number) => clearance(ops, { nearest: n, tolerance: 1 }).nearest["A"];
    expect(nearest(2)).toEqual([{ body: "B", distance_mm: 0 }, { body: "C", distance_mm: 0 }]);
    expect(nearest(1)).toEqual([{ body: "B", distance_mm: 0 }]);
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
    // `shift` measures a moved: 1 mm toward B leaves 1 mm.
    expectClose(kernel.distance(a, b, undefined, undefined, [1, 0, 0]).distance, 1);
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

  // Each face compared costs a kernel boolean: on a plate of 144 pockets their floors made a requirement take 25 s.
  it("compares a flat face named with the faces level with it alone, not with every pocket's floor", () => {
    const ops = new PilotCadOps(kernel, solver);
    const run = (id: string, params: Record<string, unknown>) => must(ops.execute(id, params, meta(ops, id)));
    const step = run("solid.box", { length: 60, width: 10, height: 10, name: "Plate" }).feature;
    for (let i = 0; i < 6; i++) run("solid.box", { length: 4, width: 4, height: 1 + i, corner: [3 + 10 * i, 3, 9 - i], operation: "cut", targets: ["Plate"] });
    run("solid.box", { length: 60, width: 10, height: 1, corner: [0, 0, 12], name: "Lid" });
    const compared = vi.spyOn(kernel, "facesShare");
    try {
      expectClose(gap(ops, { a: "Plate", b: "Lid", a_faces: [{ step, role: "+z" }] }).gap_mm!, 2);
      expect(compared).toHaveBeenCalledTimes(1);
    } finally {
      compared.mockRestore();
    }
  });

  // Material put back as high as the face was made the boss at the far end count as the top that was cut away: a requirement
  // of 3 mm passed at 31 mm where the bodies are 2 mm apart.
  it("does not take a later step's face for one cut away before, and keeps the part that stayed", () => {
    const started = () => {
      const ops = new PilotCadOps(kernel, solver);
      const run = (id: string, params: Record<string, unknown>) => must(ops.execute(id, params, meta(ops, id)));
      const step = run("solid.box", { length: 40, width: 20, height: 10, name: "Plate" }).feature;
      run("solid.box", { length: 2, width: 2, height: 2, corner: [1, 1, 11], name: "Probe" });
      const top = () => gap(ops, { a: "Plate", b: "Probe", a_faces: [{ step, role: "+z" }] });
      const boss = () => run("solid.box", { length: 3, width: 3, height: 1, corner: [36, 16, 9], operation: "join", targets: ["Plate"] });
      return { run, top, boss };
    };
    const gone = started();
    gone.run("solid.box", { length: 40, width: 20, height: 1, corner: [0, 0, 9], operation: "cut", targets: ["Plate"] });
    expect(gone.top().lost?.error).toContain("no longer on Plate");
    gone.boss();
    expect(gone.top().lost?.error).toContain("no longer on Plate");
    // Half of the top stays, 18 mm beside the probe; the boss on the other half is nearer and no part of it.
    const half = started();
    half.run("solid.box", { length: 21, width: 20, height: 1, corner: [0, 0, 9], operation: "cut", targets: ["Plate"] });
    half.run("solid.box", { length: 3, width: 3, height: 1, corner: [10, 0, 9], operation: "join", targets: ["Plate"] });
    expectClose(half.top().gap_mm!, Math.hypot(18, 1));
    half.boss();
    half.run("solid.move", { bodies: ["Plate"], translate: [1, 0, 0] });
    expectClose(half.top().gap_mm!, Math.hypot(19, 1));
    // Put back beside the half that stayed, one face with it, and then cut apart from it again.
    const merged = started();
    merged.run("solid.box", { length: 21, width: 20, height: 1, corner: [0, 0, 9], operation: "cut", targets: ["Plate"] });
    merged.run("solid.box", { length: 11, width: 20, height: 1, corner: [10, 0, 9], operation: "join", targets: ["Plate"] });
    merged.run("solid.box", { length: 3, width: 20, height: 1, corner: [18, 0, 9], operation: "cut", targets: ["Plate"] });
    expectClose(merged.top().gap_mm!, Math.hypot(18, 1));
  });

  // The same on a wall that closes on itself, where the kernel's booleans miss that faces share a part: the halves of a pin
  // cut away and put back one after the other are both the joins', and what no step touched is still found.
  it("tells what stayed of a cylinder's side from what was put back", () => {
    const pin = () => {
      const ops = new PilotCadOps(kernel, solver);
      const run = (id: string, params: Record<string, unknown>) => must(ops.execute(id, params, meta(ops, id)));
      const step = run("solid.cylinder", { radius: 10, height: 6, name: "Pin" }).feature;
      run("solid.box", { length: 1, width: 1, height: 1, corner: [-0.5, -14, 0.5], name: "Probe" });
      const box = (operation: string, corner: readonly number[], length: number, width: number, height: number) => run("solid.box", { length, width, height, corner, operation, targets: ["Pin"] });
      return {
        side: () => gap(ops, { a: "Pin", b: "Probe", a_faces: [{ step, role: "side" }] }),
        cut: (z: number, height: number) => box("cut", [-11, -11, z], 22, 22, height),
        restore: (z: number, height: number) => run("solid.cylinder", { radius: 10, height, base: [0, 0, z], operation: "join", targets: ["Pin"] }),
        box,
      };
    };
    const gone = pin();
    gone.cut(3, 3), gone.restore(3, 3), gone.cut(0, 3), gone.restore(0, 3);
    expect(gone.side().lost?.error).toContain("no longer on Pin");
    // The lower band stays beside a block on the left half, under a middle band cut and put back.
    const kept = pin();
    kept.cut(2, 2), kept.box("join", [-11, -11, 0], 11, 22, 4), kept.restore(2, 4);
    expectClose(kept.side().gap_mm!, 3);
  });

  // The two walls a slot leaves of a disc's rim are apart by less than the kernel's usual margins, and a moved body is
  // compared with a moved copy: the comparison of the one wall with the other failed, and with it the whole measurement.
  it("measures from what a thin slot leaves of a rim, also once the body has moved", () => {
    const ops = new PilotCadOps(kernel, solver);
    const run = (id: string, params: Record<string, unknown>) => must(ops.execute(id, params, meta(ops, id)));
    const step = run("solid.cylinder", { radius: 10, height: 0.005, name: "Disc" }).feature;
    run("solid.box", { length: 1, width: 1, height: 1, corner: [11, -0.5, -0.5], name: "Probe" });
    run("solid.box", { length: 22, width: 22, height: 0.002, corner: [-11, -11, 0.0015], operation: "cut", targets: ["Disc"] });
    const rim = () => gap(ops, { a: "Disc", b: "Probe", a_faces: [{ step, role: "side" }] }).gap_mm!;
    expectClose(rim(), 1);
    run("solid.move", { bodies: ["Disc"], translate: [0, 0, 1] });
    expectClose(rim(), Math.hypot(1, 0.5));
  });

  // A groove in a puck's top leaves a ring and a disc level with it: one centre, one normal, two faces. A ring read as its
  // disc let a requirement of 2 mm pass where the gap is 1.
  /** The names of the flat faces of `body` that face up at the height `z`. */
  const facingUp = (ops: PilotCadOps, body: string, z: number) => ops.displayBodies().find((b) => b.name === body)!.topology!.faces.filter((f) => f.normal[2] > 0.9 && Math.abs(f.center[2] - z) < 1e-6).map((f) => f.role);

  /** The puck with its groove and the probe over the ring: `from` measures from the ring and from the disc. The disc ends
   *  at a radius of 5, 3 mm beside the probe and 1 mm below it. */
  const grooved = () => {
    const ops = new PilotCadOps(kernel, solver);
    const run = (id: string, params: Record<string, unknown>) => must(ops.execute(id, params, meta(ops, id)));
    run("solid.cylinder", { radius: 10, height: 5, name: "Puck" });
    const step = run("solid.torus", { major: 6, minor: 1, center: [0, 0, 5], operation: "cut", targets: ["Puck"] }).feature;
    run("solid.box", { length: 1, width: 1, height: 1, corner: [8, -0.5, 6], name: "Probe" });
    const over = gap(ops, { a: "Puck", b: "Probe" }).a_side!.faces[0]!;
    expect(over.step).toBe(step);
    const level = facingUp(ops, "Puck", 5);
    expect(level).toHaveLength(2);
    const disc = level.find((r) => r !== over.role)!;
    const from = (role: string) => gap(ops, { a: "Puck", b: "Probe", a_faces: [{ step, role }] }).gap_mm!;
    const both = (ring: number, inner: number) => {
      expectClose(from(over.role), ring);
      expectClose(from(disc), inner);
    };
    both(1, Math.sqrt(10));
    return { run, both };
  };

  it("measures from the ring named, not from the disc inside it, also after a later cut and a move", () => {
    const { run, both } = grooved();
    run("solid.box", { length: 4, width: 4, height: 1, center: [0, 0, 0], operation: "cut", targets: ["Puck"] });
    both(1, Math.sqrt(10));
    run("solid.move", { bodies: ["Puck"], translate: [1, 0, 0] });
    both(1, Math.sqrt(5));
  });

  // The cut face's centre moves away, so the other face is the only one left at the centre they shared.
  it.each([
    ["ring", { corner: [-9.5, -0.5, 4.5] }],
    ["disc", { corner: [-4.5, -0.5, 4.5] }],
  ])("tells the ring from the disc after a cut in the %s", (_, place) => {
    const { run, both } = grooved();
    run("solid.box", { length: 1, width: 1, height: 1, ...place, operation: "cut", targets: ["Puck"] });
    both(1, Math.sqrt(10));
  });

  // A step that changed several bodies numbers its faces over all of them, the puck's after the probe's.
  it("tells the ring from the disc after a move of both bodies", () => {
    const { run, both } = grooved();
    run("solid.move", { bodies: ["Probe", "Puck"], translate: [3, 0, 0] });
    both(1, Math.sqrt(10));
  });

  // The probe is over the ring's right half; the disc between the halves is not the ring.
  it("measures from both halves of a ring cut in two", () => {
    const { run, both } = grooved();
    run("solid.box", { length: 1, width: 30, height: 1, center: [0, 0, 5], operation: "cut", targets: ["Puck"] });
    both(1, Math.sqrt(10));
  });

  // The rim is too thin for the kernel to find a point on: its own answer is the centre, over the opening.
  it("keeps the thin rim of a cup after a later cut elsewhere", () => {
    const ops = new PilotCadOps(kernel, solver);
    const run = (id: string, params: Record<string, unknown>) => must(ops.execute(id, params, meta(ops, id)));
    run("solid.cylinder", { radius: 20, height: 10, name: "Cup" });
    const bore = run("solid.cylinder", { radius: 19.8, height: 10, base: [0, 0, 1], operation: "cut", targets: ["Cup"] }).feature;
    run("solid.box", { length: 1, width: 1, height: 1, corner: [19, -0.5, 13], name: "Probe" });
    const [rim, ...others] = facingUp(ops, "Cup", 10);
    expect(others).toEqual([]);
    const from = () => gap(ops, { a: "Cup", b: "Probe", a_faces: [{ step: bore, role: rim }] }).gap_mm!;
    expectClose(from(), 3);
    run("solid.box", { length: 2, width: 2, height: 1, center: [0, 0, 0], operation: "cut", targets: ["Cup"] });
    expectClose(from(), 3);
  });

  // A ring 0.1 mm wide around the disc: the kernel's usual samples all miss it, and its centre is on the disc.
  it("tells a ring 0.1 mm wide from the disc after a cut in it", () => {
    const ops = new PilotCadOps(kernel, solver);
    const run = (id: string, params: Record<string, unknown>) => must(ops.execute(id, params, meta(ops, id)));
    run("solid.cylinder", { radius: 10, height: 5, name: "Puck" });
    const step = run("solid.torus", { major: 9, minor: 0.9, center: [0, 0, 5], operation: "cut", targets: ["Puck"] }).feature;
    run("solid.box", { length: 1, width: 1, height: 1, corner: [9.5, -0.5, 6], name: "Probe" });
    const to = (role: string) => gap(ops, { a: "Puck", b: "Probe", a_faces: [{ step, role }] });
    const ring = facingUp(ops, "Puck", 5).filter((role) => to(role).gap_mm! < 1.1);
    expect(ring).toHaveLength(1);
    const from = () => to(ring[0]!);
    expectClose(from().gap_mm!, 1);
    run("solid.box", { length: 2, width: 2, height: 1, center: [0, 0, 0], operation: "cut", targets: ["Puck"] });
    expectClose(from().gap_mm!, 1);
    run("solid.box", { length: 1, width: 1, height: 1, corner: [-10.5, -0.5, 4.5], operation: "cut", targets: ["Puck"] });
    expectClose(from().gap_mm!, 1);
  });

  // A slot leaves two pieces of the top, each with a probe 1 mm over it: a slot off the middle, one whose side runs
  // through the middle, where the kernel finds two faces, and one right in the middle.
  it.each([[2, 2], [5, 1], [4, 2]])("measures from every piece of a face a slot from x = %d, %d mm wide, cut in two", (x, width) => {
    const ops = new PilotCadOps(kernel, solver);
    const run = (id: string, params: Record<string, unknown>) => must(ops.execute(id, params, meta(ops, id)));
    const cube = run("solid.box", { length: 10, width: 10, height: 10, corner: [0, 0, 0], name: "Cube" }).feature;
    for (const [name, at] of [["Left", 0.5], ["Right", 8.5]] as const) run("solid.box", { length: 1, width: 1, height: 1, corner: [at, 4.5, 11], name });
    const from = () => ["Left", "Right"].map((b) => gap(ops, { a: "Cube", b, a_faces: [{ step: cube, role: "+z" }] }).gap_mm!);
    expectClose(from(), [1, 1]);
    run("solid.box", { length: width, width: 20, height: 4, corner: [x, -5, 8], operation: "cut", targets: ["Cube"] });
    expectClose(from(), [1, 1]);
  });

  // A join makes the disc larger and a groove then takes from it what the join added: the ring outside the groove has the
  // disc's centre and its very area, but the disc inside the groove is left of it as well.
  it("does not take a ring of the same centre and area for the whole of the face named", () => {
    const ops = new PilotCadOps(kernel, solver);
    const run = (id: string, params: Record<string, unknown>) => must(ops.execute(id, params, meta(ops, id)));
    const puck = run("solid.cylinder", { radius: 12, height: 5, name: "Puck" }).feature;
    run("solid.box", { length: 1, width: 1, height: 1, corner: [-0.5, -0.5, 6], name: "Probe" });
    const from = () => gap(ops, { a: "Puck", b: "Probe", a_faces: [{ step: puck, role: "top" }] }).gap_mm!;
    expectClose(from(), 1);
    run("solid.cylinder", { radius: 13, height: 5, operation: "join", targets: ["Puck"] });
    run("solid.torus", { major: 4, minor: 1, center: [0, 0, 5], operation: "cut", targets: ["Puck"] });
    expectClose(from(), 1);
  });

  // The point a view picks a face by may lie 1/10,000 of the plate's size off it, which is as deep as the pocket.
  it("measures from the top of a large plate, not from the floor of a shallow pocket in it", () => {
    const ops = new PilotCadOps(kernel, solver);
    const run = (id: string, params: Record<string, unknown>) => must(ops.execute(id, params, meta(ops, id)));
    const plate = run("solid.box", { length: 1000, width: 1000, height: 5, corner: [0, 0, 0], name: "Plate" }).feature;
    run("solid.box", { length: 1, width: 1, height: 1, corner: [500, 500, 6], name: "Probe" });
    run("solid.box", { length: 80, width: 80, height: 1, corner: [460, 460, 4.9], operation: "cut", targets: ["Plate"] });
    expectClose(gap(ops, { a: "Plate", b: "Probe", a_faces: [{ step: plate, role: "+z" }] }).gap_mm!, Math.hypot(39, 1));
  });

  // Boxed in, the ball has no face left; the hollow cut out of the box has its size and place and faces the other way.
  it("does not take the wall of a hollow for the ball that was there", () => {
    const ops = new PilotCadOps(kernel, solver);
    const run = (id: string, params: Record<string, unknown>) => must(ops.execute(id, params, meta(ops, id)));
    const ball = run("solid.sphere", { radius: 10, center: [0, 0, 0], name: "Ball" }).feature;
    run("solid.box", { length: 1, width: 1, height: 1, corner: [21, 0, 0], name: "Probe" });
    run("solid.box", { length: 40, width: 40, height: 40, center: [0, 0, 0], operation: "join", targets: ["Ball"] });
    run("solid.sphere", { radius: 10, center: [0, 0, 0], operation: "cut", targets: ["Ball"] });
    expect(gap(ops, { a: "Ball", b: "Probe", a_faces: [{ step: ball, role: "side" }] }).lost?.error).toContain("no longer on Ball");
  });

  // Filling the slot merges the top's two pieces: the face from x = 6 on is the old left piece's end and all of the right
  // one, and the point the kernel gives inside it is on the right one.
  it("measures from the part of the face named that a join merged with the face beside it", () => {
    const ops = new PilotCadOps(kernel, solver);
    const run = (id: string, params: Record<string, unknown>) => must(ops.execute(id, params, meta(ops, id)));
    run("solid.box", { length: 30, width: 10, height: 10, corner: [0, 0, 0], name: "Plate" });
    run("solid.box", { length: 1, width: 1, height: 1, corner: [7.5, 4.5, 11], name: "Probe" });
    const step = run("solid.box", { length: 2, width: 20, height: 4, corner: [10, -5, 8], operation: "cut", targets: ["Plate"] }).feature;
    const role = ops.displayBodies().find((b) => b.name === "Plate")!.topology!.faces.find((f) => f.normal[2] > 0.99 && f.center[2] > 9.9 && f.center[0] < 10)!.role;
    const from = () => gap(ops, { a: "Plate", b: "Probe", a_faces: [{ step, role }] }).gap_mm!;
    expectClose(from(), 1);
    run("solid.box", { length: 2, width: 10, height: 2, corner: [10, 0, 8], operation: "join", targets: ["Plate"] });
    expectClose(from(), 1);
    run("solid.box", { length: 2, width: 20, height: 4, corner: [4, -5, 8], operation: "cut", targets: ["Plate"] });
    expectClose(from(), 1);
  });

  // A round over the rim goes all the way round; a cut through it can move the place the kernel starts it at.
  it.each(["solid.fillet", "solid.chamfer"] as const)("keeps what a cut left of a rim's %s, wherever the cut is", (command) => {
    for (const corner of [[6, -2, -5], [-12, -2, -5], [-12, -2, 8]]) {
      const ops = new PilotCadOps(kernel, solver);
      const run = (id: string, params: Record<string, unknown>) => must(ops.execute(id, params, meta(ops, id)));
      const pin = run("solid.cylinder", { radius: 10, height: 10, name: "Pin" }).feature;
      const step = run(command, { edges: [{ step: pin, role: "side|top" }], ...(command === "solid.fillet" ? { radius: 2 } : { distance: 2 }) }).feature;
      const others = ["side", "top", "bottom"];
      const role = ops.displayBodies()[0]!.topology!.faces.map((f) => f.role).find((x) => !others.includes(x))!;
      run("solid.box", { length: 1, width: 1, height: 1, corner: [-0.5, -0.5, 12], name: "Probe" });
      const from = () => gap(ops, { a: "Pin", b: "Probe", a_faces: [{ step, role }] });
      const before = from().gap_mm!;
      run("solid.box", { length: 6, width: 4, height: 20, corner, operation: "cut", targets: ["Pin"] });
      expect(from().lost).toBeNull();
      expectClose(from().gap_mm!, before, 1e-6);
    }
  });

  // Parallel faces: the floor of a narrow groove says nothing about the bottom, and a pocket's floor is not the top,
  // however shallow the pocket is.
  it("tells a face from the floor of a groove or a pocket", () => {
    const ops = new PilotCadOps(kernel, solver);
    const run = (id: string, params: Record<string, unknown>) => must(ops.execute(id, params, meta(ops, id)));
    const long = run("solid.box", { length: 1000, width: 300, height: 10, corner: [0, 0, 0], name: "Long" }).feature;
    run("solid.box", { length: 1, width: 1, height: 1, corner: [500, 150, -4], name: "Below" });
    run("solid.box", { length: 1000, width: 0.1, height: 5, corner: [0, 150, 5], operation: "cut", targets: ["Long"] });
    expectClose(gap(ops, { a: "Long", b: "Below", a_faces: [{ step: long, role: "-z" }] }).gap_mm!, 3);
    // The shoulder of a press-fit seat is a ring 0.01 mm wide, 40 mm below the shaft's top.
    const shaft = run("solid.cylinder", { radius: 25, height: 60, base: [1500, 0, 0], name: "Shaft" }).feature;
    run("solid.box", { length: 10, width: 10, height: 10, corner: [1495, -5, 61], name: "Over" });
    run("solid.cylinder", { radius: 25.01, height: 20, base: [1500, 0, 0], operation: "join", targets: ["Shaft"] });
    expectClose(gap(ops, { a: "Shaft", b: "Over", a_faces: [{ step: shaft, role: "top" }] }).gap_mm!, 1);
    const plate = run("solid.box", { length: 100, width: 100, height: 10, corner: [2000, 0, 0], name: "Plate" }).feature;
    run("solid.box", { length: 10, width: 10, height: 10, corner: [2045, 45, 11], name: "Above" });
    run("solid.box", { length: 80, width: 80, height: 5, corner: [2010, 10, 10 - 8e-7], operation: "cut", targets: ["Plate"] });
    // From the rim, 35 mm to the side and 1 mm down.
    expectClose(gap(ops, { a: "Plate", b: "Above", a_faces: [{ step: plate, role: "+z" }] }).gap_mm!, Math.hypot(35, 1), 1e-6);
  });

  // The hole's wall runs through where the covered top was, and is not it.
  it("does not take the wall of a hole for a face a join covered", () => {
    const ops = new PilotCadOps(kernel, solver);
    const run = (id: string, params: Record<string, unknown>) => must(ops.execute(id, params, meta(ops, id)));
    const cube = run("solid.box", { length: 10, width: 10, height: 10, corner: [0, 0, 0], name: "Cube" }).feature;
    run("solid.box", { length: 1, width: 1, height: 1, corner: [4.5, 4.5, 25], name: "Probe" });
    const lost = () => gap(ops, { a: "Cube", b: "Probe", a_faces: [{ step: cube, role: "+z" }] }).lost?.error;
    expect(lost()).toBeUndefined();
    run("solid.box", { length: 20, width: 20, height: 20, center: [5, 5, 10], operation: "join", targets: ["Cube"] });
    expect(lost()).toContain("no longer on Cube");
    run("solid.cylinder", { radius: 2, height: 40, base: [5, 5, -10], operation: "cut", targets: ["Cube"] });
    expect(lost()).toContain("no longer on Cube");
  });

  // The small ball touches the large one from inside at one point: nothing of the large ball's face is left.
  it("does not take a ball that touches the ball named for a piece of it", () => {
    const ops = new PilotCadOps(kernel, solver);
    const run = (id: string, params: Record<string, unknown>) => must(ops.execute(id, params, meta(ops, id)));
    const ball = run("solid.sphere", { radius: 10, name: "Ball" }).feature;
    run("solid.box", { length: 1, width: 1, height: 1, corner: [12, -0.5, -0.5], name: "Probe" });
    const from = () => gap(ops, { a: "Ball", b: "Probe", a_faces: [{ step: ball, role: "side" }] });
    expectClose(from().gap_mm!, 2);
    // A piece of the ball is still the ball's face.
    run("solid.box", { length: 6, width: 30, height: 30, corner: [-20, -15, -15], operation: "cut", targets: ["Ball"] });
    expectClose(from().gap_mm!, 2);
    run("solid.box", { length: 6, width: 30, height: 30, corner: [-14, -15, -15], operation: "cut", targets: ["Ball"] });
    expectClose(from().gap_mm!, 2);
    must(ops.undo(meta(ops, "whole again")));
    must(ops.undo(meta(ops, "whole again")));
    run("solid.sphere", { radius: 4, center: [-6, 0, 0], operation: "intersect", targets: ["Ball"] });
    expect(from().lost?.error).toContain("no longer on Ball");
  });

  // A join makes the plate's top larger to both sides: its centre stays, and it is still the face named.
  it("still measures from a face a join made larger", () => {
    const ops = new PilotCadOps(kernel, solver);
    const run = (id: string, params: Record<string, unknown>) => must(ops.execute(id, params, meta(ops, id)));
    const plate = run("solid.box", { length: 10, width: 10, height: 2, corner: [0, 0, 0], name: "Plate" }).feature;
    run("solid.box", { length: 1, width: 1, height: 1, corner: [4, 4, 5], name: "Probe" });
    run("solid.box", { length: 30, width: 10, height: 2, corner: [-10, 0, 0], operation: "join", targets: ["Plate"] });
    expectClose(gap(ops, { a: "Plate", b: "Probe", a_faces: [{ step: plate, role: "+z" }] }).gap_mm!, 3);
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

  // Value: protects=a body beside the other, out of its path, is unknown at once: the walk would otherwise step by the
  // sideways hair up to GAP_STEPS exact distances on every replay; one in the path is still walked; fails_when=the box
  // shadows are not compared before the walk, or compared so that a body ahead is missed; why_new=review of R1b;
  // seam=directionalGap; no_claim=bodies whose boxes' shadows meet but whose shapes do not (still walked).
  it("gives up at once on a body beside the path, and still walks to one ahead", () => {
    const counted = (gapAt: (t: number) => number) => {
      let calls = 0;
      const distance = (shift: Vec3) => {
        calls++;
        const d = Math.max(0, gapAt(shift[2]));
        return { distance: d, from: [0, 0, 10 + shift[2]] as Vec3, to: [0, 0, 10 + shift[2] + d] as Vec3, inner: false };
      };
      return { distance, calls: () => calls };
    };
    const a = { min: [0, 0, 0] as Vec3, max: [10, 10, 100] as Vec3 };
    const beside = counted(() => 0.05);
    expect(directionalGap(beside.distance, { a, b: { min: [10.05, 0, 0], max: [20, 10, 100] } }, [0, 0, 1])).toMatchObject({ unknown: expect.stringMatching(/nothing of b lies ahead/) });
    expect(beside.calls()).toBe(0);
    const ahead = counted((t) => 3 - t);
    const hit = directionalGap(ahead.distance, { a: { min: [0, 0, 0], max: [10, 10, 10] }, b: { min: [2, 2, 13], max: [8, 8, 20] } }, [0, 0, 1]);
    expect(hit).toMatchObject({ gap: 3 });
    expect(ahead.calls()).toBe(2);
  });

  // Value: protects=a grazing walk (b ahead, a sliding past it at a hair's distance) that has not touched within GAP_STEPS
  // exact distances is unknown, never the distance walked; fails_when=the loop's end returns {gap: t}, or the cap is lost
  // and the walk runs on; why_new=plan audit of R1b (the cap had no test); seam=none; no_claim=how small a hair the kernel
  // measures.
  it("is unknown, never a gap, when a grazing walk does not settle within GAP_STEPS steps", () => {
    let calls = 0;
    const graze = (shift: Vec3) => {
      calls++;
      return { distance: 1e-3, from: [0, 0, 10 + shift[2]] as Vec3, to: [0, 0, 10.001 + shift[2]] as Vec3, inner: false };
    };
    // b reaches 90 mm past a's top, so the walk (1 µm a step, 1.024 mm in all) never passes it.
    const r = directionalGap(graze, { a: { min: [0, 0, 0], max: [10, 10, 10] }, b: { min: [0, 0, 10.001], max: [10, 10, 100] } }, [0, 0, 1]);
    expect(r).toEqual({ unknown: expect.stringMatching(new RegExp(`did not settle within ${GAP_STEPS} steps`)) });
    expect(calls).toBe(GAP_STEPS);
  });

  // Value: protects=`along: {normal}` is the named face's outward normal as built: a sloped face gives a diagonal, and the
  // direction turns when an amend tilts the face (the reference keeps its role); fails_when=the normal is a world axis,
  // points inward (nothing ahead), or is read once and kept after the amend; why_new=plan audit of R1b (only axis-aligned
  // faces were tested); seam=none; no_claim=curved faces (unknown by design).
  it("takes a sloped face's outward normal as the direction, and turns it when the slope is amended", () => {
    const ops = new PilotCadOps(kernel, solver);
    // On XZ a sketch's y runs along world -z. The wedge: x ≥ 0, z ≥ 0, x + z ≤ 10; the block: x 10..20, z 10..20.
    must(ops.sketch.create({ plane: "XZ" }, meta(ops, "the wedge's section")));
    const tri = must(ops.sketch.line({ points: [[0, 0], [10, 0], [0, -10]], closed: true }, meta(ops, "a right triangle")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const wedge = must(ops.solid.extrude({ distance: 10, name: "Wedge" }, meta(ops, "the wedge")));
    must(ops.sketch.create({ plane: "XZ" }, meta(ops, "the block's section")));
    must(ops.sketch.rectangleTwoPoint({ p0: [10, -10], p1: [20, -20] }, meta(ops, "beyond the slope")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 10, name: "Block" }, meta(ops, "the block")));
    const slope = ops.getState().steps.find((s) => s.stepId === wedge.feature)!.topology!.faces.find((f) => Math.abs(f.center[0] - 5) < 1e-6 && Math.abs(f.center[2] - 5) < 1e-6)!.role;
    const along = { normal: { step: wedge.feature, role: slope } };
    // Along the slope's normal (1, 0, 1)/√2 the slope meets the block's near edge after 5√2; straight up it takes 10.
    const g = gap(ops, { a: "Wedge", b: "Block", along });
    expectClose(g.along!, [Math.SQRT1_2, 0, Math.SQRT1_2]);
    expectClose(g.gap_mm!, 5 * Math.SQRT2);
    expectClose(gap(ops, { a: "Wedge", b: "Block", along: "z" }).gap_mm!, 10, 1e-5);
    // The apex raised to z 20: the slope 2x + z = 20, its normal (2, 0, 1)/√5; it meets the block's edge (10, 10) after 2√5.
    must(ops.amend(tri.feature, { points: [[0, 0], [10, 0], [0, -20]] }, meta(ops, "a steeper slope")));
    const turned = gap(ops, { a: "Wedge", b: "Block", along });
    expectClose(turned.along!, [2 / Math.sqrt(5), 0, 1 / Math.sqrt(5)]);
    expectClose(turned.gap_mm!, 2 * Math.sqrt(5));
  });

  // Value: protects=a shared volume at the noise of a touching pair's boolean is contact (a gap of 0), not an overlap, for
  // a requirement and inspect.gap; a real one is an overlap; fails_when=any volume above 0 fails a clearance or no_overlap
  // requirement; why_new=review of R3 (requirements measured with a minimum volume of 0); seam=measureGap, sliverVolume;
  // no_claim=OCCT's own slivers (stubbed here, as their size is the kernel's).
  it("counts a sliver of shared volume as contact and more as an overlap", () => {
    const box10 = { min: [0, 0, 0] as Vec3, max: [10, 10, 10] as Vec3 };
    const reads = (volume: number): GapReads => ({
      distanceBetween: () => ({ distance: 0, from: [10, 5, 5], to: [10, 5, 5], inner: false }),
      overlapOf: () => ({ volume_mm3: volume, area_mm2: 0, bbox: box10, center: [10, 5, 5] }),
      measure: () => ({ closed: true, volume_mm3: 1000, area_mm2: 600, center_of_mass: [5, 5, 5], bbox: box10, faces: 6, edges: 12 }),
      facesNamedAt: () => [],
      gapAlong: () => ({ unknown: "not used" }),
      faceIndexOn: () => ({ error: "not used", candidates: [] }),
      faceNormal: () => null,
    });
    const body = {} as Body;
    const state = { bodies: new Map([["A", { body, step: "a", maker: "a" }], ["B", { body, step: "b", maker: "b" }]]) } as unknown as ReplayState;
    // The threshold: 1e-9 × (the box diagonal, 17.3 mm)³ ≈ 5.2e-6 mm³.
    expect(measureGap(state, reads(1e-10), { name: "A" }, { name: "B" })).toMatchObject({ overlap_mm3: null, nominal_mm: 0 });
    expect(measureGap(state, reads(0.5), { name: "A" }, { name: "B" })).toMatchObject({ overlap_mm3: 0.5, nominal_mm: null });
  });
});

/** The real kernel with its distance replaced: what a kernel that cannot measure, or measures nonsense, answers. */
function kernelWithDistance(distance: (...args: Parameters<typeof kernel.distance>) => BodyDistance): typeof kernel {
  return new Proxy(kernel, {
    get(target, key) {
      if (key === "distance") return distance;
      const v = Reflect.get(target, key) as unknown;
      return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
}

/** Reads for measureGap around one distance answer (and a directional gap), two 10 mm cubes apart. */
function stubReads(distance: () => BodyDistance, gapAlong: GapReads["gapAlong"] = () => ({ unknown: "not used" })): { reads: GapReads; state: ReplayState } {
  const box10 = { min: [0, 0, 0] as Vec3, max: [10, 10, 10] as Vec3 };
  const reads: GapReads = {
    distanceBetween: distance,
    overlapOf: () => null,
    measure: () => ({ closed: true, volume_mm3: 1000, area_mm2: 600, center_of_mass: [5, 5, 5], bbox: box10, faces: 6, edges: 12 }),
    facesNamedAt: () => [],
    gapAlong,
    faceIndexOn: () => ({ error: "not used", candidates: [] }),
    faceNormal: () => null,
  };
  const body = {} as Body;
  const state = { bodies: new Map([["A", { body, step: "a", maker: "a" }], ["B", { body, step: "b", maker: "b" }]]) } as unknown as ReplayState;
  return { reads, state };
}

describe("clearance, after review", () => {
  // Value: protects=a contact found a hair apart across faces met at a shallow angle is not a gap of the distance walked:
  // a still travels the hair over the cosine, which is added, or the gap is unknown past GAP_TRAVEL_MM; fails_when=the
  // walk stops at a separation below GAP_CONTACT_MM and reports the travel so far, short by up to d / cos (a max_mm would
  // pass a gap that is over it); why_new=outside review of the branch (C7); seam=directionalGap; no_claim=curved faces,
  // where d / cos is an estimate.
  it("adds the travel a shallow contact still needs, or is unknown when it is too much", () => {
    // b is the half-space n·x >= c ahead of a point a at the origin that moves along +x; n is nearly normal to x.
    const plane = (cos: number, c: number) => (shift: Vec3): BodyDistance => {
      const n: Vec3 = [cos, Math.sqrt(1 - cos * cos), 0];
      const d = c - (n[0] * shift[0] + n[1] * shift[1] + n[2] * shift[2]);
      return { distance: Math.max(d, 0), from: shift, to: [shift[0] + n[0] * d, shift[1] + n[1] * d, shift[2]], inner: false };
    };
    const boxes = { a: { min: [0, 0, 0] as Vec3, max: [1, 1, 1] as Vec3 }, b: { min: [0, 0, 0] as Vec3, max: [100, 100, 1] as Vec3 } };
    // 5e-7 apart at a cosine of 1e-4: a travels 5e-3 mm to touch, 50 times the tolerance.
    expect(directionalGap(plane(1e-4, 5e-7), boxes, [1, 0, 0])).toEqual({ unknown: expect.stringMatching(new RegExp(`not known to ${GAP_TRAVEL_MM} mm`)) });
    // At a cosine of 0.5 the rest (1e-6) is within it, and added: the gap is the travel to the plane, c / cos.
    const r = directionalGap(plane(0.5, 5e-7), boxes, [1, 0, 0]);
    expect("gap" in r && r.gap).toBeCloseTo(1e-6, 12);
  });

  // Value: protects=a distance the kernel gives as NaN is no measurement: the gap is unknown, never a pass;
  // fails_when=NaN slips through comparisons (every `<` is false) and reads as a gap that meets every limit;
  // why_new=outside review of the branch (C8); seam=measurePair, measureGap; no_claim=which kernel inputs give NaN.
  it("is unknown when the kernel gives a distance that is not a number", () => {
    const { reads, state } = stubReads(() => ({ distance: NaN, from: [10, 5, 5], to: [12, 5, 5], inner: false }));
    expect(measureGap(state, reads, { name: "A" }, { name: "B" })).toMatchObject({ nominal_mm: null, unknown: "the kernel gave no finite distance" });
    const ops = new PilotCadOps(kernelWithDistance(() => ({ distance: NaN, from: [0, 0, 0], to: [0, 0, 0], inner: false })), solver);
    box(ops, { name: "A" });
    box(ops, { p0: [35, 0], p1: [60, 30], name: "B" });
    const req = must(ops.requirement.clearance({ prose: "A clears B", a: "A", b: "B", min_mm: 1 }, meta(ops, "a clearance requirement"))).requirement!;
    expect(req.status).toBe("unknown");
    // B overlaps A, so the pair is a candidate: not checked, rather than cleared on a NaN.
    const crossed = must(ops.read("inspect.interference", {})) as { count: number; pairs_not_checked: number; unchecked: { reason: string }[] };
    expect(crossed).toMatchObject({ count: 0, pairs_not_checked: 1 });
    expect(crossed.unchecked[0]!.reason).toMatch(/no finite distance/);
  });

  // Value: protects=inspect.gap answers unknown, as a requirement does, when the kernel fails inside the directional walk;
  // fails_when=the KernelFailure escapes measureGap and the read answers Internal; why_new=native review of the branch
  // (N4); seam=measureGap around gapAlong; no_claim=the failure's wording.
  it("is unknown when the directional walk fails in the kernel", () => {
    const { reads, state } = stubReads(() => ({ distance: 2, from: [10, 5, 5], to: [12, 5, 5], inner: false }), () => {
      throw new KernelFailure("distance", "no solution", "two bodies");
    });
    expect(measureGap(state, reads, { name: "A" }, { name: "B" }, "x")).toMatchObject({ nominal_mm: null, shortest_mm: 2, unknown: expect.stringMatching(/could not be measured: no solution/) });
  });

  // Value: protects=a pair measured only for the nearest list that the kernel cannot measure is listed as not checked,
  // and the count says the check is incomplete; fails_when=the pair is dropped silently and unchecked_count reads 0;
  // why_new=outside review of the branch (C12); seam=inspect.clearance's nearest pass; no_claim=the reason's wording.
  it("lists a pair the nearest pass could not measure as not checked", () => {
    const ops = new PilotCadOps(kernelWithDistance(() => {
      throw new KernelFailure("distance", "no solution", "two bodies");
    }), solver);
    box(ops, { name: "A" });
    box(ops, { p0: [200, 0], p1: [210, 10], name: "Far" });
    const r = clearance(ops, { nearest: 1 });
    expect(r.pairs_checked).toBe(0);
    expect(r.unchecked).toEqual([{ a: "A", b: "Far", reason: "the distance could not be measured: no solution" }]);
    expect(r.unchecked_count).toBe(1);
  });

  // Value: protects=a body may be named __proto__ and still gets its nearest list; fails_when=the list is assigned on an
  // object literal, which takes it as the prototype and drops it from the answer; why_new=outside review of the branch
  // (C13); seam=inspect.clearance's nearest; no_claim=other names.
  it("keeps the nearest list of a body named __proto__", () => {
    const ops = new PilotCadOps(kernel, solver);
    box(ops, { name: "__proto__" });
    box(ops, { p0: [42, 0], p1: [60, 30], name: "B" });
    const r = clearance(ops, { nearest: 1 });
    expect(Object.keys(r.nearest).sort()).toEqual(["B", "__proto__"]);
    expectClose(r.nearest["__proto__"]![0]!.distance_mm, 2);
  });
});

describe("clearance, after the second review", () => {
  // Value: protects=a pair the kernel finds one inside the other but whose intersection comes out empty, or whose shared
  // part has no volume, is not checked: neither answer is evidence of clearance; fails_when=an empty intersection or a
  // missing volume reads as "shares nothing" and the gap as 0 (a pass); why_new=native review of the fixes; seam=
  // measurePair, Replayer.overlapOf; no_claim=which booleans give such answers (stubbed here).
  it("is unknown when containment and the intersection disagree, or the shared part has no volume", () => {
    const inner = (): BodyDistance => ({ distance: 0, from: [5, 5, 5], to: [5, 5, 5], inner: true });
    const empty = stubReads(inner);
    expect(measureGap(empty.state, empty.reads, { name: "A" }, { name: "B" })).toMatchObject({ nominal_mm: null, overlap_mm3: null, unknown: expect.stringMatching(/intersection came out empty/) });
    const box10 = { min: [0, 0, 0] as Vec3, max: [10, 10, 10] as Vec3 };
    const noVolume = stubReads(inner);
    noVolume.reads.overlapOf = () => ({ volume_mm3: NaN, area_mm2: 0, bbox: box10, center: [5, 5, 5] });
    expect(measureGap(noVolume.state, noVolume.reads, { name: "A" }, { name: "B" })).toMatchObject({ nominal_mm: null, unknown: "the kernel gave no finite volume for the overlap" });
  });
});
