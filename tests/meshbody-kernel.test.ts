// Mesh bodies in the kernel (step M2 of docs/plans/2026-11-18-extensions-mesh-assemblies.md, "Mesh primitives"):
// display, placement, picking and export take both kinds; volume and print output take a closed MeshBody; fillet and
// booleans refuse a mesh (upstream's require_brep words). And mesh.convert's faceted solid (decision 44): coplanar
// triangles joined into flat faces, so a 10 mm cube of 12 triangles is a 6-face solid of 1000 mm³.

import { describe, expect, it } from "vitest";
import { isMeshBody, meshBody } from "../src/kernel/meshbody.js";
import { KernelFailure } from "../src/kernel/types.js";
import { planarFacets } from "../src/mesh/facets.js";
import { weldMesh, type TriMesh } from "../src/mesh/trimesh.js";
import { kernel } from "./support.js";

function cube(s = 10, o: readonly [number, number, number] = [0, 0, 0]): TriMesh {
  const c = (i: number): number[] => [o[0] + (i & 1 ? s : 0), o[1] + (i & 2 ? s : 0), o[2] + (i & 4 ? s : 0)];
  const quads = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
  const positions: number[] = [];
  for (const [a, b, cc, d] of quads) positions.push(...c(a!), ...c(b!), ...c(cc!), ...c(a!), ...c(cc!), ...c(d!));
  return weldMesh(positions, Array.from({ length: positions.length / 3 }, (_, i) => i), 0);
}

/** An L-shaped prism (a 20×20 square with a 10×10 corner cut away, 5 high), its flat faces split into many triangles
 *  by a fan from one corner. */
function lPrism(): TriMesh {
  const outline: [number, number][] = [[0, 0], [20, 0], [20, 10], [10, 10], [10, 20], [0, 20]];
  // Each side split in two, so the caps' loops have straight runs a conversion must drop.
  const ring: [number, number][] = [];
  outline.forEach((p, i) => {
    const q = outline[(i + 1) % outline.length]!;
    ring.push(p, [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2]);
  });
  const n = ring.length, pts: number[] = [], tris: number[] = [];
  for (const [x, y] of ring) pts.push(x, y, 0);
  for (const [x, y] of ring) pts.push(x, y, 5);
  // Caps as fans round an inner point of the L's corner square.
  pts.push(5, 5, 0, 5, 5, 5);
  const lo = 2 * n, hi = 2 * n + 1;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    tris.push(lo, j, i, hi, n + i, n + j);
    tris.push(i, j, n + j, i, n + j, n + i);
  }
  return weldMesh(pts, tris, 0);
}

describe("a mesh body in the kernel", () => {
  const body = meshBody(cube());

  it("is a closed MeshBody measured from its triangles", () => {
    expect(isMeshBody(body)).toBe(true);
    expect(body.kind).toBe("body");
    expect(kernel.openEdges(body)).toBe(0);
    const m = kernel.measure(body);
    expect(m.closed).toBe(true);
    expect(m.volume_mm3).toBeCloseTo(1000, 9);
    expect(m.area_mm2).toBeCloseTo(600, 9);
  });

  it("names no faces or edges, and draws six flat faces", () => {
    expect(kernel.topology(body)).toEqual({ faces: [], edges: [], vertices: [] });
    const d = kernel.tessellate(body, "display");
    expect(d.faces).toHaveLength(6);
    expect(d.edges).toEqual([]);
  });

  it("gives its triangles as its print mesh, and refuses one for a MeshSurface", () => {
    const p = kernel.tessellate(body, "print");
    expect(p.indices.length / 3).toBe(12);
    const open = meshBody({ positions: body.mesh.positions, indices: body.mesh.indices.slice(6) });
    expect(open.kind).toBe("surface");
    expect(kernel.openEdges(open)).toBeGreaterThan(0);
    expect(() => kernel.tessellate(open, "print")).toThrow(/mesh surface/);
    expect(kernel.measure(open).volume_mm3).toBeNull();
  });

  // Value: protects=the refusals of M2 (fillet and booleans take exact bodies and refuse a mesh with an error value);
  // fails_when=a mesh reaches OCCT as a missing shape and fails with a TypeError; why_new=no mesh body before M2.
  it("refuses fillets, booleans, faces and distances with upstream's words", () => {
    const solid = kernel.meshToSolid(meshBody(cube(5, [20, 0, 0])), 0.05);
    const failure = (f: () => unknown): KernelFailure => {
      try {
        f();
      } catch (e) {
        if (e instanceof KernelFailure) return e;
        throw e;
      }
      throw new Error("expected a KernelFailure");
    };
    expect(failure(() => kernel.fillet(body, "all", 1)).detail).toBe("fillet needs a solid body; mesh bodies can only be moved, measured and exported");
    expect(failure(() => kernel.boolean("join", { body: solid.body, faceRoles: [] }, [{ body, faceRoles: [] }])).detail).toMatch(/mesh bodies can only be moved/);
    expect(failure(() => kernel.faceSurfaces(body)).operation).toBe("faceSurfaces");
    expect(failure(() => kernel.distance(body, solid.body)).detail).toMatch(/mesh bodies/);
  });
});

describe("mesh.convert's faceted solid", () => {
  it("joins a cube's twelve triangles into six flat faces", () => {
    const facets = planarFacets(cube(), 0.05);
    expect(facets).toHaveLength(6);
    for (const f of facets) expect(f.loops.map((l) => l.length)).toEqual([4]);
    const { body, topology } = kernel.meshToSolid(meshBody(cube()), 0.05);
    expect(isMeshBody(body)).toBe(false);
    expect(topology.faces).toHaveLength(6);
    const m = kernel.measure(body);
    expect(m.closed).toBe(true);
    expect(m.volume_mm3).toBeCloseTo(1000, 6);
    expect(m.faces).toBe(6);
    expect(m.edges).toBe(12);
  });

  it("drops a straight run's extra corners and keeps an L's eight faces", () => {
    const mesh = lPrism();
    const facets = planarFacets(mesh, 0.05);
    expect(facets).toHaveLength(8);
    // The caps keep the L's six corners: the midpoints between two faces on a straight run are dropped.
    expect(facets.filter((f) => Math.abs(f.normal[2]) > 0.99).map((f) => f.loops[0]!.length)).toEqual([6, 6]);
    const m = kernel.measure(kernel.meshToSolid(meshBody(mesh), 0.05).body);
    expect(m.volume_mm3).toBeCloseTo(300 * 5, 6);
    expect(m.faces).toBe(8);
  });

  it("refuses a mesh surface", () => {
    const c = cube();
    expect(() => kernel.meshToSolid(meshBody({ positions: c.positions, indices: c.indices.slice(6) }), 0.05)).toThrow(/not closed/);
  });

  // Value: protects=an inner skin facing into a void is cut from the solid, not filled in, so the converted body keeps
  // the mesh's volume.
  it("keeps a hollow mesh's void", () => {
    const outer = cube(10), inner = cube(4, [3, 3, 3]);
    // The inner skin faces into the void: its triangles turned round.
    const turned = Uint32Array.from(inner.indices, (_, i) => inner.indices[i - (i % 3) + [0, 2, 1][i % 3]!]! + outer.positions.length / 3);
    const hollow = { positions: Float64Array.from([...outer.positions, ...inner.positions]), indices: Uint32Array.from([...outer.indices, ...turned]) };
    expect(kernel.measure(meshBody(hollow)).volume_mm3).toBeCloseTo(1000 - 64, 6);
    expect(kernel.measure(kernel.meshToSolid(meshBody(hollow), 0.05).body).volume_mm3).toBeCloseTo(1000 - 64, 6);
  });

  // Value: protects=a triangle of no area (collinear corners, which STL files carry and the weld keeps) joins a
  // neighbouring flat face instead of making a face without a normal, which OCCT refuses.
  it("takes a sliver triangle of no area into a neighbouring face", () => {
    const c = cube();
    const p = Array.from(c.positions);
    // A point halfway along the side of the first triangle from its first corner to its second.
    const [a, b, t] = [c.indices[0]!, c.indices[1]!, c.indices[2]!];
    const m = p.length / 3;
    p.push((p[3 * a]! + p[3 * b]!) / 2, (p[3 * a + 1]! + p[3 * b + 1]!) / 2, (p[3 * a + 2]! + p[3 * b + 2]!) / 2);
    // (a, b, t) becomes (a, m, t) and (m, b, t), with the sliver (a, b, m) between them and the neighbour across a→b:
    // the mesh stays closed.
    const indices = [a, m, t, m, b, t, a, b, m, ...c.indices.slice(3)];
    const mesh = { positions: Float64Array.from(p), indices: Uint32Array.from(indices) };
    expect(meshBody(mesh).kind).toBe("body");
    const solid = kernel.meshToSolid(meshBody(mesh), 0.05);
    expect(kernel.measure(solid.body).volume_mm3).toBeCloseTo(1000, 6);
  });
});
