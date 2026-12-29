// Tessellations made for a purpose (step M1 of docs/plans/2026-11-18-extensions-mesh-assemblies.md): the kernel's
// `print` tessellation (src/kernel/replicad.ts tessellate) and the mesh work it is built from (src/kernel/tessellation.ts).
// Mesh export (step M4) writes the print tessellation; mesh bodies (step M2) check their kind with edgeDefects.

import { drawRectangle, makeBox, type Sketch } from "replicad";
import { describe, expect, it } from "vitest";
import { edgeDefects, weldGap, weldWithin } from "../src/kernel/tessellation.js";
import { KernelFailure, type Body, type Tessellation } from "../src/kernel/types.js";
import { PilotCadOps } from "../src/ops/cadops.js";
import { box, bracket, kernel, meta, must, onReplicad, solver } from "./support.js";

/** The volume a closed mesh encloses (divergence theorem); positive when its triangles face out. */
function enclosed(t: Tessellation): number {
  const p = t.positions, ix = t.indices;
  let v = 0;
  for (let i = 0; i < ix.length; i += 3) {
    const a = 3 * ix[i]!, b = 3 * ix[i + 1]!, c = 3 * ix[i + 2]!;
    v += p[a]! * (p[b + 1]! * p[c + 2]! - p[b + 2]! * p[c + 1]!) - p[a + 1]! * (p[b]! * p[c + 2]! - p[b + 2]! * p[c]!) + p[a + 2]! * (p[b]! * p[c + 1]! - p[b + 1]! * p[c]!);
  }
  return v / 6;
}

/** A unit cube as 12 triangles facing out, over its 8 corners. */
const CUBE = [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7];

describe("tessellate for print", () => {
  // Value: protects=a print tessellation is one closed mesh: every point once, shared by the faces meeting there, all
  // triangles facing out, so mesh export (M4) writes a solid a slicer accepts; fails_when=the per-face display mesh
  // (24 vertices for a box, faces not joined) is handed out as the print one, or triangles face in; why_new=the
  // purpose parameter of M1; seam=the kernel itself; no_claim=the file formats (M4).
  it("gives a box as 8 shared corners and 12 triangles enclosing its volume", () => {
    const ops = new PilotCadOps(kernel, solver);
    box(ops, { distance: 20 });
    const [b] = ops.displayBodies();
    const print = kernel.tessellate(b!.body, "print");
    const display = kernel.tessellate(b!.body, "display");
    expect(print.purpose).toBe("print");
    expect(display.positions.length / 3).toBe(24); // each face its own four corners, so edges shade sharp
    expect(print.positions.length / 3).toBe(8);
    expect(print.indices.length / 3).toBe(12);
    expect(edgeDefects(print.indices)).toEqual({ open: 0, overShared: 0 });
    expect(enclosed(print)).toBeCloseTo(40 * 30 * 20, 6);
    expect(Object.keys(print).sort()).toEqual(["faces", "indices", "positions", "purpose"]); // nothing for display
    expect(print.faces.map((f) => f.center)).toEqual(display.faces.map((f) => f.center));
    expect(print.faces.reduce((n, f) => n + f.count, 0)).toBe(print.indices.length);
  });

  // Value: protects=curved faces (a fillet's, a hole's wall) still close up, and the corner triangles a fillet's
  // sphere patch collapses into a point are dropped rather than left as slivers; fails_when=welding misses the points
  // two faces share on a curved edge, or collapsed triangles stay and count an edge three times; why_new=the purpose
  // parameter of M1; seam=the kernel itself; no_claim=how fine the tolerance should be for a printer.
  it("closes filleted and holed bodies within the tolerance of their volume", () => {
    const rounded = new PilotCadOps(kernel, solver);
    box(rounded, { distance: 20 });
    must(rounded.solid.fillet({ edges: { all: rounded.getState().steps.at(-1)!.stepId }, radius: 2 }, meta(rounded, "round it")));
    const holed = new PilotCadOps(kernel, solver);
    bracket(holed);
    must(holed.sketch.finish({}, meta(holed, "done")));
    must(holed.solid.extrude({ distance: 8 }, meta(holed, "thickness")));
    for (const ops of [rounded, holed]) {
      const [b] = ops.displayBodies();
      const print = kernel.tessellate(b!.body, "print", 0.01);
      const display = kernel.tessellate(b!.body, "display", 0.01);
      const m = kernel.measure(b!.body);
      expect(edgeDefects(print.indices)).toEqual({ open: 0, overShared: 0 });
      expect(print.indices.length).toBeLessThanOrEqual(display.indices.length);
      expect(print.positions.length).toBeLessThan(display.positions.length);
      // Chords lie within 0.01 mm of the surface, so the volumes differ by at most about area × tolerance.
      expect(Math.abs(enclosed(print) - m.volume_mm3!)).toBeLessThan(m.area_mm2 * 0.01);
    }
  });

  // Value: protects=a shape that does not close is refused with a KernelFailure rather than written to a printer;
  // fails_when=the check is skipped and an open mesh is returned as print output; why_new=the purpose parameter of
  // M1; seam=an open replicad face handed to the kernel as a body (no command builds one yet); no_claim=mesh bodies.
  // Extended: Value: protects=two boxes fused along one edge (no open edge, but four triangles at that edge) are
  // refused too; fails_when=the refusal looks at open edges only; why_new=the open face has open edges, so it never
  // reaches the over-shared count alone; seam=a replicad fuse handed to the kernel as a body; no_claim=mesh bodies.
  it("refuses an open shape, and one whose faces meet four at an edge", onReplicad(() => {
    const face = (drawRectangle(10, 10).sketchOnPlane("XY") as Sketch).face();
    const open = { __brand: "Body", shape: face } as unknown as Body;
    expect(kernel.tessellate(open, "display").indices.length).toBe(6);
    expect(() => kernel.tessellate(open, "print")).toThrow(KernelFailure);
    // Refused by the body's kind before any mesh is made (a surface body, as surface.extrude builds; tests/surfaces.test.ts).
    expect(() => kernel.tessellate(open, "print")).toThrow(/surface body \(4 open edges\)/);
    const pinched = { __brand: "Body", shape: makeBox([0, 0, 0], [10, 10, 10]).fuse(makeBox([10, 10, 0], [20, 20, 10])) } as unknown as Body;
    expect(() => kernel.tessellate(pinched, "print")).toThrow(/not closed: 0 open edges, 2 edges run twice the same way/);
  }));

  // Value: protects=a body welding collapses to a point (0.1 µm at 1 m, below the 0.48 µm gap there) is refused,
  // not handed out as an empty print mesh that M4 would write as a solid; fails_when=the print check counts open
  // edges only, and no triangles have none; why_new=/ship review of M1 (red-team finding, QA
  // probes 002/003); seam=a replicad box handed to the kernel as a body; no_claim=where the weld gap should stop.
  it("refuses a print mesh that welding leaves empty", onReplicad(() => {
    const speck = { __brand: "Body", shape: makeBox([1000, 0, 0], [1000.0001, 0.0001, 0.0001]) } as unknown as Body;
    expect(kernel.tessellate(speck, "display").indices.length).toBe(36);
    expect(() => kernel.tessellate(speck, "print")).toThrow(/the print mesh is empty/);
  }));

  // Value: protects=a 0.3 mm boss on a plate 10 m out keeps its triangles in the print mesh, and a plate 100 m out,
  // where the weld gap would pass the tolerance and weld the boss away unseen, is refused; fails_when=the gap widens
  // past a few float32 steps again, or the gap check is dropped; why_new=/ship adversarial finding (D1: A) on the
  // 64-step gap; seam=replicad shapes handed to the kernel as bodies; no_claim=OCCT twin points more than 4 steps apart.
  it("keeps small features far from the origin, and refuses a body whose weld gap passes the tolerance", onReplicad(() => {
    const bossed = (x: number) => ({ __brand: "Body", shape: makeBox([x, 0, 0], [x + 100, 100, 10]).fuse(makeBox([x + 40, 40, 10], [x + 60, 60, 10.3])) }) as unknown as Body;
    const near = kernel.tessellate(bossed(0), "print");
    const far = kernel.tessellate(bossed(1e4), "print");
    expect(far.positions.length).toBe(near.positions.length); // the boss's corners survive at 10 m
    expect(far.indices.length).toBe(near.indices.length);
    expect(near.positions.length / 3).toBe(16);
    expect(() => kernel.tessellate(bossed(1e5), "print")).toThrow(/too far from the origin to print within 0.01 mm/);
  }));

  // Value: protects=a plain-JS caller of the old tessellate(body, tolerance) is told so, rather than handed a display
  // mesh at the default tolerance with a number as its purpose; fails_when=any purpose other than "print" falls
  // through to display; why_new=the purpose parameter of M1 (review finding); seam=the kernel itself; no_claim=none.
  it("refuses a purpose or tolerance it does not know", () => {
    const ops = new PilotCadOps(kernel, solver);
    box(ops, { distance: 20 });
    const [b] = ops.displayBodies();
    const untyped = kernel.tessellate.bind(kernel) as (body: Body, purpose: unknown, tolerance?: unknown) => unknown;
    expect(() => untyped(b!.body, 0.05)).toThrow(/purpose must be "display" or "print", not 0.05/);
    expect(() => untyped(b!.body, "print", 0)).toThrow(/tolerance must be a positive number/);
    expect(() => untyped(b!.body, "display", Number.NaN)).toThrow(KernelFailure);
  });
});

describe("edgeDefects", () => {
  // Value: protects=the closed-mesh rule M2's kind check and M3's import defects are built on: a hole, a triangle
  // facing the other way and an edge shared by three triangles each count; fails_when=edges are counted undirected,
  // so a flipped triangle passes as closed; why_new=the print check of M1; seam=none; no_claim=welding.
  it("counts open and over-shared edges", () => {
    expect(edgeDefects(CUBE)).toEqual({ open: 0, overShared: 0 });
    expect(edgeDefects(CUBE.slice(3))).toEqual({ open: 3, overShared: 0 }); // one triangle missing: a hole
    const flipped = [...CUBE];
    [flipped[1], flipped[2]] = [flipped[2]!, flipped[1]!];
    expect(edgeDefects(flipped)).toEqual({ open: 3, overShared: 3 });
    expect(edgeDefects([...CUBE, 0, 2, 8]).overShared).toBe(1); // a fin on edge 0→2: three triangles there
  });
});

describe("weldWithin", () => {
  // Value: protects=points at one position become one vertex, a triangle collapsed by that is dropped, and each
  // face's range moves with the triangles before it; fails_when=face ranges keep their old offsets after a drop, so
  // M4's per-face output and picking name the wrong triangles; why_new=the print tessellation of M1; seam=none;
  // no_claim=welding within a gap as wide as M3's import needs.
  it("joins equal points, drops collapsed triangles and moves face ranges", () => {
    // Face 0: one triangle; face 1: a sliver collapsed by welding, then a triangle sharing face 0's edge.
    const positions = [0, 0, 0, 1, 0, 0, 0, 1, 0, /* face 1 */ 1, 0, 0, 1, 0, 0, 0, 1, 0, /* */ 1, 0, 0, 1, 1, 0, 0, 1, 0];
    const indices = [0, 1, 2, 3, 4, 5, 6, 7, 8];
    const faces = [{ start: 0, count: 3, center: [0, 0, 0] as const }, { start: 3, count: 6, center: [1, 1, 0] as const }];
    const w = weldWithin(positions, indices, faces, 1e-6);
    expect(Array.from(w.positions)).toEqual([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]);
    expect(Array.from(w.indices)).toEqual([0, 1, 2, 1, 3, 2]);
    expect(w.faces.map((f) => [f.start, f.count])).toEqual([[0, 3], [3, 3]]);
  });

  // Value: protects=two faces whose shared edge nodes came out a rounding step apart (a face moved by its own
  // location, an edge left loose by a boolean) still close up, also where the two points fall on either side of a
  // grid cell's border; fails_when=only bit-equal points are joined, or only points in the same cell, so a sound
  // solid is refused as "not closed"; why_new=review finding on the exact weld; seam=none; no_claim=the gap a
  // kernel's tolerance needs beyond rounding.
  it("joins points closer than the gap, across a cell border, and keeps points farther apart", () => {
    const gap = weldGap([1000, 0, 0], 0.01);
    expect(gap).toBeCloseTo(1000 * 2 ** -21, 12); // rounding at 1000 mm outweighs a thousandth of 0.01
    const cell = 8 * gap;
    const near = cell * 5; // a cell border: one point just below it, its twin just above
    const positions = [near - gap / 4, 0, 0, near + gap / 4, 1e-9, 0, near + 2 * gap, 0, 0];
    const w = weldWithin(positions, [0, 1, 2], [{ start: 0, count: 3, center: [0, 0, 0] }], gap);
    expect(w.positions.length / 3).toBe(2);
    expect(w.indices.length).toBe(0); // the triangle collapsed onto two points
    const exact = weldWithin([1, 2, 3, Math.fround(1) + 2 ** -23, 2, 3], [], [], weldGap([1, 2, 3], 0.01));
    expect(exact.positions.length / 3).toBe(1);
  });

  // Value: protects=weldGap is the larger of a thousandth of the tolerance and the rounding at the largest coordinate,
  // whichever side of the origin that coordinate lies; fails_when=the tolerance floor is dropped (max turned min), or
  // the abs is dropped so a part at negative coordinates welds only bit-equal points; why_new=the test above reaches
  // only the rounding branch at a positive coordinate; seam=none; no_claim=the gap a printer needs.
  it("widens the gap to a thousandth of the tolerance, and to rounding at negative coordinates", () => {
    expect(weldGap([1, 0, 0], 0.01)).toBeCloseTo(0.01 * 1e-3, 12); // 2^-21 at 1 mm is smaller
    expect(weldGap([0, -1000, 0], 0.01)).toBeCloseTo(1000 * 2 ** -21, 12);
  });

  // Value: protects=twins that straddle a grid cell's corner (apart on all three axes, so in a diagonal neighbour
  // cell) at negative coordinates still become one vertex; fails_when=the neighbour loop looks only along single axes
  // or misses the far corner cell, or negative cells are floored wrong, so a sound solid near an edge is refused as
  // "not closed"; why_new=the test above crosses a border on one axis only, at positive x; seam=none;
  // no_claim=hash collisions between cells (distance test only).
  it("joins twins across a cell corner at negative coordinates", () => {
    const gap = 1e-3;
    const corner = -5 * 8 * gap; // a corner of the grid: cells are 8 gaps wide
    const below = corner - gap / 4, above = corner + gap / 4;
    // Point 0 just below the corner on every axis, point 1 just above it; points 2 and 3 far away.
    const positions = [below, below, below, above, above, above, 1, 0, 0, 0, 1, 0];
    const faces = [{ start: 0, count: 3, center: [0, 0, 0] as const }, { start: 3, count: 3, center: [0, 0, 0] as const }];
    const w = weldWithin(positions, [0, 2, 3, 1, 2, 3], faces, gap);
    expect(w.positions.length / 3).toBe(3);
    expect(Array.from(w.indices)).toEqual([0, 1, 2, 0, 1, 2]);
    expect(w.faces.map((f) => [f.start, f.count])).toEqual([[0, 3], [3, 3]]);
  });
});
