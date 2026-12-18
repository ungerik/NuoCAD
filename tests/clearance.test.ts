// inspect.clearance (upstream crates/engine/src/cmd/clearance.rs at 0d753a903ace19a2d8c0ddee6f98d845df70b223), called
// through PilotCadOps.read as an agent calls it. The oracle values are exact for boxes: a gap is the distance between
// parallel faces, an overlap the volume of the shared box.

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import type { ClearanceResult } from "../src/ops/commands/inspect.clearance.js";
import { box, expectClose, kernel, must, refused, solver } from "./support.js";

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
});
