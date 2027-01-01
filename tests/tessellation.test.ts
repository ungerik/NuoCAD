// Tessellations made for a purpose (step M1 of docs/plans/2026-11-18-extensions-mesh-assemblies.md): the kernel's
// `print` tessellation (the kernel's tessellate) and the check of a mesh's edges (src/kernel/tessellation.ts).
// Mesh export (step M4) writes the print tessellation; mesh bodies (step M2) check their kind with edgeDefects.

import type { RequestOf } from "../src/kernel/kernel.js";
import { describe, expect, it } from "vitest";
import { edgeDefects } from "../src/kernel/tessellation.js";
import { KernelFailure, type Body, type Frame, type Tessellation, type Vec2, type Vec3 } from "../src/kernel/types.js";
import { DesignOps } from "../src/ops/cadops.js";
import { box, bracket, kernel, meta, must, solver } from "./support.js";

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

const at = (origin: Vec3): Frame => ({ origin, xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] });
const block = (origin: Vec3, size: Vec3) => kernel.take({ op: "primitive", solid: { kind: "box", size }, frame: at(origin) });
const joined = (a: ReturnType<typeof block>, b: typeof a): Body => {
  const [target, tool] = [a, b].map(({ body, topology }) => ({ body, faceRoles: topology.faces.map((f) => f.role) }));
  return kernel.take({ op: "boolean", operation: "join", target: target!, tools: [tool!] }).body!;
};

/** A unit cube as 12 triangles facing out, over its 8 corners. */
const CUBE = [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7];

describe("tessellate for print", () => {
  // Value: protects=a print tessellation is one closed mesh: every point once, shared by the faces meeting there, all
  // triangles facing out, so mesh export (M4) writes a solid a slicer accepts; fails_when=the per-face display mesh
  // (24 vertices for a box, faces not joined) is handed out as the print one, or triangles face in; why_new=the
  // purpose parameter of M1; seam=the kernel itself; no_claim=the file formats (M4).
  it("gives a box as 8 shared corners and 12 triangles enclosing its volume", () => {
    const ops = new DesignOps(kernel, solver);
    box(ops, { distance: 20 });
    const [b] = ops.displayBodies();
    const print = kernel.take({ op: "tessellate", body: b!.body, purpose: "print", tolerance: 0.01 });
    const display = kernel.take({ op: "tessellate", body: b!.body, purpose: "display", tolerance: 0.01 });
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
    const rounded = new DesignOps(kernel, solver);
    box(rounded, { distance: 20 });
    must(rounded.solid.fillet({ edges: { all: rounded.getState().steps.at(-1)!.stepId }, radius: 2 }, meta(rounded, "round it")));
    const holed = new DesignOps(kernel, solver);
    bracket(holed);
    must(holed.sketch.finish({}, meta(holed, "done")));
    must(holed.solid.extrude({ distance: 8 }, meta(holed, "thickness")));
    for (const ops of [rounded, holed]) {
      const [b] = ops.displayBodies();
      const print = kernel.take({ op: "tessellate", body: b!.body, purpose: "print", tolerance: 0.01 });
      const display = kernel.take({ op: "tessellate", body: b!.body, purpose: "display", tolerance: 0.01 });
      const m = kernel.take({ op: "measure", body: b!.body });
      expect(edgeDefects(print.indices)).toEqual({ open: 0, overShared: 0 });
      expect(print.indices.length).toBeLessThanOrEqual(display.indices.length);
      expect(print.positions.length).toBeLessThan(display.positions.length);
      // Chords lie within 0.01 mm of the surface, so the volumes differ by at most about area × tolerance.
      expect(Math.abs(enclosed(print) - m.volume_mm3!)).toBeLessThan(m.area_mm2 * 0.01);
    }
  });

  // Value: protects=a shape that does not close is refused with a KernelFailure rather than written to a printer;
  // fails_when=the check is skipped and an open mesh is returned as print output; why_new=the purpose parameter of
  // M1; seam=the kernel itself; no_claim=mesh bodies.
  // Extended: Value: protects=two boxes fused along one edge (no open edge, but four triangles at that edge) are
  // refused too; fails_when=the refusal looks at open edges only; why_new=the open face has open edges, so it never
  // reaches the over-shared count alone; seam=the kernel itself; no_claim=mesh bodies.
  it("refuses an open shape, and one whose faces meet four at an edge", () => {
    const corners: Vec2[] = [[0, 0], [10, 0], [10, 10], [0, 10]];
    const segments = corners.map((from, i) => ({ kind: "line" as const, from, to: corners[(i + 1) % 4]!, curveId: `l${i}` }));
    const { body: open } = kernel.take({ op: "patchRegions", profiles: [{ outer: { segments }, holes: [], area: 100 }], frame: at([0, 0, 0]) });
    expect(kernel.take({ op: "tessellate", body: open, purpose: "display", tolerance: 0.01 }).indices.length).toBe(6);
    expect(() => kernel.take({ op: "tessellate", body: open, purpose: "print", tolerance: 0.01 })).toThrow(KernelFailure);
    // Refused by the body's kind before any mesh is made (a surface body, as surface.extrude builds; tests/surfaces.test.ts).
    expect(() => kernel.take({ op: "tessellate", body: open, purpose: "print", tolerance: 0.01 })).toThrow(/surface body \(4 open edges\)/);
    const pinched = joined(block([0, 0, 0], [10, 10, 10]), block([10, 10, 0], [10, 10, 10]));
    expect(() => kernel.take({ op: "tessellate", body: pinched, purpose: "print", tolerance: 0.01 })).toThrow(/not closed: 0 open edges, 2 edges run twice the same way/);
  });

  // Value: protects=a body welding collapses to a point (0.1 µm at 1 m, below the 0.48 µm gap there) is refused,
  // not handed out as an empty print mesh that M4 would write as a solid; fails_when=the print check counts open
  // edges only, and no triangles have none; why_new=/ship review of M1 (red-team finding, QA
  // probes 002/003); seam=the kernel itself; no_claim=where the weld gap should stop.
  it("refuses a print mesh that welding leaves empty", () => {
    const speck = block([1000, 0, 0], [0.0001, 0.0001, 0.0001]).body;
    expect(kernel.take({ op: "tessellate", body: speck, purpose: "display", tolerance: 0.01 }).indices.length).toBe(36);
    expect(() => kernel.take({ op: "tessellate", body: speck, purpose: "print", tolerance: 0.01 })).toThrow(/the print mesh is empty/);
  });

  // Value: protects=a 0.3 mm boss on a plate 10 m out keeps its triangles in the print mesh, and a plate 100 m out,
  // where the weld gap would pass the tolerance and weld the boss away unseen, is refused; fails_when=the gap widens
  // past a few float32 steps again, or the gap check is dropped; why_new=/ship adversarial finding (D1: A) on the
  // 64-step gap; seam=the kernel itself; no_claim=OCCT twin points more than 4 steps apart.
  it("keeps small features far from the origin, and refuses a body whose weld gap passes the tolerance", () => {
    const bossed = (x: number) => joined(block([x, 0, 0], [100, 100, 10]), block([x + 40, 40, 10], [20, 20, 0.3]));
    const near = kernel.take({ op: "tessellate", body: bossed(0), purpose: "print", tolerance: 0.01 });
    const far = kernel.take({ op: "tessellate", body: bossed(1e4), purpose: "print", tolerance: 0.01 });
    expect(far.positions.length).toBe(near.positions.length); // the boss's corners survive at 10 m
    expect(far.indices.length).toBe(near.indices.length);
    expect(near.positions.length / 3).toBe(16);
    expect(() => kernel.take({ op: "tessellate", body: bossed(1e5), purpose: "print", tolerance: 0.01 })).toThrow(/too far from the origin to print within 0.01 mm/);
  });

  // Value: protects=a plain-JS caller with a number as the purpose is told so, rather than handed a display mesh; fails_when=any purpose other than "print" falls
  // through to display; why_new=the purpose parameter of M1 (review finding); seam=the kernel itself; no_claim=none.
  it("refuses a purpose or tolerance it does not know", () => {
    const ops = new DesignOps(kernel, solver);
    box(ops, { distance: 20 });
    const [b] = ops.displayBodies();
    const untyped = (body: Body, purpose: unknown, tolerance: unknown = 0.01) => kernel.take({ op: "tessellate", body, purpose, tolerance } as RequestOf<"tessellate">);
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
