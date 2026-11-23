// Triangle-mesh work that needs no kernel: welding a mesh made face by face into one mesh, and finding the edges that
// keep a mesh from being closed. The print tessellation (src/kernel/replicad.ts) is built with them; the mesh bodies of
// step M2 of docs/plans/2026-11-18-extensions-mesh-assemblies.md check their kind by the same rule.

import type { Tessellation } from "./types.js";

/** One vertex per distinct position (compared exactly: a kernel meshes an edge once for both faces that meet there)
 *  and the triangles indexed onto them. A triangle that collapses (two corners at one point) is dropped, and the face
 *  ranges (start and count in `indices`) shrink to match. */
export function weldExact(
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
  faces: Tessellation["faces"],
): { positions: Float32Array; indices: Uint32Array; faces: Tessellation["faces"] } {
  const at = new Map<string, number>();
  const welded: number[] = [];
  const vertexOf = new Uint32Array(positions.length / 3);
  for (let v = 0; v < vertexOf.length; v++) {
    const x = positions[3 * v]!, y = positions[3 * v + 1]!, z = positions[3 * v + 2]!;
    const key = `${x},${y},${z}`;
    let w = at.get(key);
    if (w === undefined) {
      w = at.size;
      at.set(key, w);
      welded.push(x, y, z);
    }
    vertexOf[v] = w;
  }
  const out: number[] = [];
  // keptBefore[t]: the slots of `out` filled by the triangles before triangle t, to move the face ranges.
  const keptBefore = new Uint32Array(indices.length / 3 + 1);
  for (let t = 0; t * 3 < indices.length; t++) {
    const a = vertexOf[indices[3 * t]!]!, b = vertexOf[indices[3 * t + 1]!]!, c = vertexOf[indices[3 * t + 2]!]!;
    if (a !== b && b !== c && c !== a) out.push(a, b, c);
    keptBefore[t + 1] = out.length;
  }
  return {
    positions: Float32Array.from(welded),
    indices: Uint32Array.from(out),
    faces: faces.map((f) => {
      const start = keptBefore[f.start / 3]!;
      return { ...f, start, count: keptBefore[(f.start + f.count) / 3]! - start };
    }),
  };
}

/** The edges that keep a triangle mesh from being closed, counted per directed edge (corner a to corner b of a
 *  triangle, in the triangle's order):
 *  - `open`: no triangle runs the edge the other way: the rim of a hole, or a neighbour that faces the other way;
 *  - `overShared`: another triangle runs it the same way: three or more triangles at one edge, or a neighbour that
 *    faces the other way.
 *  The mesh is closed, with every triangle facing the same side, when both are 0. */
export function edgeDefects(indices: ArrayLike<number>): { open: number; overShared: number } {
  let vertices = 0;
  for (let i = 0; i < indices.length; i++) vertices = Math.max(vertices, indices[i]! + 1);
  const runs = new Map<number, number>();
  const key = (a: number, b: number) => a * vertices + b;
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const a = indices[i]!, b = indices[i + 1]!, c = indices[i + 2]!;
    for (const k of [key(a, b), key(b, c), key(c, a)]) runs.set(k, (runs.get(k) ?? 0) + 1);
  }
  let open = 0, overShared = 0;
  for (const [k, n] of runs) {
    if (n > 1) overShared++;
    const a = Math.floor(k / vertices), b = k % vertices;
    if (!runs.has(key(b, a))) open++;
  }
  return { open, overShared };
}
