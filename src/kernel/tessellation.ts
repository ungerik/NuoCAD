// Triangle-mesh work that needs no kernel: welding a mesh made face by face into one mesh, and finding the edges that
// keep a mesh from being closed. The print tessellation (src/kernel/replicad.ts) is built with them; the mesh bodies of
// step M2 of docs/plans/2026-11-18-extensions-mesh-assemblies.md check their kind by the same rule.

import type { Tessellation } from "./types.js";

/** The gap within which two points of a tessellation made at `tolerance` are one point: a thousandth of the
 *  tolerance, widened to 4 float32 steps at the largest coordinate so rounding (a face's node moved by its own
 *  location) never keeps apart what a kernel meshed once for both faces of an edge. The gap grows with the distance
 *  from the origin; the print tessellation refuses a body whose gap passes its tolerance rather than weld away
 *  features smaller than the gap. */
export function weldGap(positions: ArrayLike<number>, tolerance: number): number {
  let largest = 0;
  for (let i = 0; i < positions.length; i++) largest = Math.max(largest, Math.abs(positions[i]!));
  return Math.max(tolerance * 1e-3, largest * 2 ** -21);
}

/** One vertex per cluster of points closer than `gap` on every axis, and the triangles indexed onto them. A triangle
 *  that collapses (two corners at one point) is dropped, and the face ranges (start and count in `indices`) shrink to
 *  match. */
export function weldWithin(
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
  faces: Tessellation["faces"],
  gap: number,
): { positions: Float32Array; indices: Uint32Array; faces: Tessellation["faces"] } {
  const { points, vertexOf } = weldPoints(positions, gap);
  const out = new Uint32Array(indices.length);
  let kept = 0;
  // keptBefore[t]: the slots of `out` filled by the triangles before triangle t, to move the face ranges.
  const keptBefore = new Uint32Array(Math.floor(indices.length / 3) + 1);
  for (let t = 0; t * 3 < indices.length; t++) {
    const a = vertexOf[indices[3 * t]!]!, b = vertexOf[indices[3 * t + 1]!]!, c = vertexOf[indices[3 * t + 2]!]!;
    if (a !== b && b !== c && c !== a) {
      out[kept++] = a;
      out[kept++] = b;
      out[kept++] = c;
    }
    keptBefore[t + 1] = kept;
  }
  return {
    positions: Float32Array.from(points),
    indices: out.slice(0, kept),
    faces: faces.map((f) => {
      const start = keptBefore[f.start / 3]!;
      return { ...f, start, count: keptBefore[(f.start + f.count) / 3]! - start };
    }),
  };
}

/** One point per cluster of points closer than `gap` on every axis (the first point of a cluster stands for it), and
 *  for each input point the index of its cluster. `gap` 0 joins only points with equal coordinates (0 and -0 equal).
 *  Points are found through a grid of cells `CELLS_PER_GAP` gaps wide, looking into a neighbouring cell only where a
 *  point lies within `gap` of its cell's side. */
export function weldPoints(positions: ArrayLike<number>, gap: number): { points: Float64Array; vertexOf: Uint32Array } {
  const count = Math.floor(positions.length / 3);
  const vertexOf = new Uint32Array(count);
  const welded = new Float64Array(3 * count);
  let size = 0;
  if (!(gap > 0)) {
    // Equal coordinates only: keyed by their text, which names -0 as 0 and each other double once.
    const seen = new Map<string, number>();
    for (let v = 0; v < count; v++) {
      const x = positions[3 * v]!, y = positions[3 * v + 1]!, z = positions[3 * v + 2]!;
      const key = `${x},${y},${z}`;
      let w = seen.get(key);
      if (w === undefined) {
        w = size++;
        welded[3 * w] = x;
        welded[3 * w + 1] = y;
        welded[3 * w + 2] = z;
        seen.set(key, w);
      }
      vertexOf[v] = w;
    }
    return { points: welded.slice(0, 3 * size), vertexOf };
  }
  const cell = gap * CELLS_PER_GAP;
  // Welded points per cell, as linked lists: head[hash] is the latest point in that bucket, next[w] the one before.
  // Cells whose hashes collide share a list; the distance test sorts them out.
  const head = new Map<number, number>();
  const next = new Int32Array(count);
  const find = (x: number, y: number, z: number, cx: number, cy: number, cz: number): number => {
    for (let w = head.get(cellHash(cx, cy, cz)) ?? -1; w >= 0; w = next[w]!) {
      if (Math.abs(welded[3 * w]! - x) <= gap && Math.abs(welded[3 * w + 1]! - y) <= gap && Math.abs(welded[3 * w + 2]! - z) <= gap) return w;
    }
    return -1;
  };
  for (let v = 0; v < count; v++) {
    const x = positions[3 * v]!, y = positions[3 * v + 1]!, z = positions[3 * v + 2]!;
    const cx = Math.floor(x / cell), cy = Math.floor(y / cell), cz = Math.floor(z / cell);
    let w = find(x, y, z, cx, cy, cz);
    if (w < 0) {
      // The neighbour cells a point within `gap` could be in: -1, 0 or +1 per axis, only on the side `gap` reaches.
      const sx = side(x, cx, cell, gap), sy = side(y, cy, cell, gap), sz = side(z, cz, cell, gap);
      for (let i = 0; i < 8 && w < 0; i++) {
        if (i === 0 || (i & 1 && !sx) || (i & 2 && !sy) || (i & 4 && !sz)) continue;
        w = find(x, y, z, cx + (i & 1 ? sx : 0), cy + (i & 2 ? sy : 0), cz + (i & 4 ? sz : 0));
      }
    }
    if (w < 0) {
      w = size++;
      welded[3 * w] = x;
      welded[3 * w + 1] = y;
      welded[3 * w + 2] = z;
      const h = cellHash(cx, cy, cz);
      next[w] = head.get(h) ?? -1;
      head.set(h, w);
    }
    vertexOf[v] = w;
  }
  return { points: welded.slice(0, 3 * size), vertexOf };
}

/** Grid cells are this many gaps wide, so a point needs a look into a neighbour cell on an axis only a quarter of
 *  the time (within `gap` of either side), about twice per point in all. */
const CELLS_PER_GAP = 8;

/** -1 or +1 when `t` lies within `gap` of the low or high side of its cell `c`, else 0. */
function side(t: number, c: number, cell: number, gap: number): number {
  const into = t - c * cell;
  return into <= gap ? -1 : into >= cell - gap ? 1 : 0;
}

/** A 32-bit hash of a grid cell; equal cells give equal hashes. */
function cellHash(cx: number, cy: number, cz: number): number {
  return Math.imul(cx | 0, 73856093) ^ Math.imul(cy | 0, 19349663) ^ Math.imul(cz | 0, 83492791);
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
  // Directed edge a→b as the key a·vertices + b, with how many triangles run it.
  const runs = new Map<number, number>();
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const a = indices[i]!, b = indices[i + 1]!, c = indices[i + 2]!;
    const ab = a * vertices + b, bc = b * vertices + c, ca = c * vertices + a;
    runs.set(ab, (runs.get(ab) ?? 0) + 1);
    runs.set(bc, (runs.get(bc) ?? 0) + 1);
    runs.set(ca, (runs.get(ca) ?? 0) + 1);
  }
  let open = 0, overShared = 0;
  for (const [k, n] of runs) {
    if (n > 1) overShared++;
    const a = Math.floor(k / vertices), b = k % vertices;
    if (!runs.has(b * vertices + a)) open++;
  }
  return { open, overShared };
}
