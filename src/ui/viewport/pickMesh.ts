// A mesh prepared for picking: its triangles in runs of one face with the box around each, and the sphere around each edge.
// The pointer's ray and its few pixels of reach miss nearly all of them, so a pick costs what is near the pointer rather
// than the whole model.

import type { DisplayTessellation } from "../../kernel/types";
import type { V3 } from "./camera";

/** The most triangles a run holds: a face of more (an imported mesh is one) is split into several. */
const RUN = 256;

interface PickMesh {
  /** Per run: its face, and where its indices start and end. */
  readonly runs: Uint32Array;
  /** Per run: its box, min then max. */
  readonly boxes: Float64Array;
  /** Per edge: the sphere around its segments, centre then radius. */
  readonly edges: Float64Array;
}

const prepared = new WeakMap<DisplayTessellation, PickMesh>();

/** The box of `n` points: the `at(k)`-th of `positions`. */
function boxOf(positions: Float32Array, n: number, at: (k: number) => number, out: Float64Array, o: number): void {
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
  for (let k = 0; k < n; k++) {
    const i = 3 * at(k), x = positions[i]!, y = positions[i + 1]!, z = positions[i + 2]!;
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
    if (z < z0) z0 = z;
    if (z > z1) z1 = z;
  }
  out[o] = x0, out[o + 1] = y0, out[o + 2] = z0, out[o + 3] = x1, out[o + 4] = y1, out[o + 5] = z1;
}

function prepare(mesh: DisplayTessellation): PickMesh {
  const runs: number[] = [];
  mesh.faces.forEach((f, face) => {
    for (let from = f.start; from < f.start + f.count; from += 3 * RUN) runs.push(face, from, Math.min(from + 3 * RUN, f.start + f.count));
  });
  const boxes = new Float64Array(2 * runs.length);
  for (let r = 0; r < runs.length; r += 3) boxOf(mesh.positions, runs[r + 2]! - runs[r + 1]!, (k) => mesh.indices[runs[r + 1]! + k]!, boxes, 2 * r);
  const edges = new Float64Array(4 * mesh.edges.length);
  const box = new Float64Array(6);
  mesh.edges.forEach((e, k) => {
    boxOf(mesh.lines, e.count, (i) => e.start + i, box, 0);
    for (let a = 0; a < 3; a++) edges[4 * k + a] = (box[a]! + box[a + 3]!) / 2;
    edges[4 * k + 3] = Math.hypot(box[3]! - box[0]!, box[4]! - box[1]!, box[5]! - box[2]!) / 2;
  });
  return { runs: Uint32Array.from(runs), boxes, edges };
}

function pickMesh(mesh: DisplayTessellation): PickMesh {
  let m = prepared.get(mesh);
  if (!m) prepared.set(mesh, (m = prepare(mesh)));
  return m;
}

/** The nearest triangle the ray from `o` along the unit vector `d` meets, from either side: its face and how far along the
 *  ray, nearer than `within`; the first of several as near. The test is three's Ray.intersectTriangle (Woop, Benthin, Wald:
 *  "Watertight Ray/Triangle Intersection", JCGT vol. 2 no. 1, 2013), so no ray falls between two triangles that share an
 *  edge; what depends on the ray alone is worked out once. `only`: that face alone. */
export function rayFace(mesh: DisplayTessellation, o: V3, d: V3, within = Infinity, only = -1): { face: number; distance: number } | null {
  const { runs, boxes } = pickMesh(mesh);
  const { positions: p, indices } = mesh;
  // The axis the ray runs along most, and the other two; which of them comes first tells nothing here, where a triangle
  // is met from either side.
  const kz = Math.abs(d[0]) >= Math.abs(d[1]) && Math.abs(d[0]) >= Math.abs(d[2]) ? 0 : Math.abs(d[1]) >= Math.abs(d[2]) ? 1 : 2;
  const kx = (kz + 1) % 3, ky = (kz + 2) % 3;
  if (d[kz] === 0) return null;
  const sx = d[kx]! / d[kz]!, sy = d[ky]! / d[kz]!, sz = 1 / d[kz]!;
  const ox = o[kx]!, oy = o[ky]!, oz = o[kz]!;
  let best = within, face = -1;
  for (let r = 0; r < runs.length; r += 3) {
    if ((only >= 0 && runs[r] !== only) || !meetsBox(boxes, 2 * r, o, d, best)) continue;
    for (let i = runs[r + 1]!, end = runs[r + 2]!; i + 2 < end; i += 3) {
      const a = 3 * indices[i]!, b = 3 * indices[i + 1]!, c = 3 * indices[i + 2]!;
      const az = p[a + kz]! - oz, bz = p[b + kz]! - oz, cz = p[c + kz]! - oz;
      const ax = p[a + kx]! - ox - sx * az, ay = p[a + ky]! - oy - sy * az;
      const bx = p[b + kx]! - ox - sx * bz, by = p[b + ky]! - oy - sy * bz;
      const cx = p[c + kx]! - ox - sx * cz, cy = p[c + ky]! - oy - sy * cz;
      const u = cx * by - cy * bx, v = ax * cy - ay * cx, w = bx * ay - by * ax;
      if ((u < 0 || v < 0 || w < 0) && (u > 0 || v > 0 || w > 0)) continue;
      const det = u + v + w;
      if (det === 0) continue;
      const t = (sz * (u * az + v * bz + w * cz)) / det;
      if (t >= 0 && t < best) (best = t), (face = runs[r]!);
    }
  }
  return face < 0 ? null : { face, distance: best };
}

/** Every face the ray meets, nearest first, each where it is first met: what lies behind the nearest too. */
export function rayFaces(mesh: DisplayTessellation, o: V3, d: V3): { face: number; distance: number }[] {
  const { runs, boxes } = pickMesh(mesh);
  const near = new Set<number>();
  for (let r = 0; r < runs.length; r += 3) if (meetsBox(boxes, 2 * r, o, d, Infinity)) near.add(runs[r]!);
  return [...near].flatMap((face) => rayFace(mesh, o, d, Infinity, face) ?? []).sort((a, b) => a.distance - b.distance);
}

/** Whether the ray meets the box at `boxes[k…]` nearer than `within`, a little outside it included: roundoff must not
 *  drop a triangle that lies in the box's side. */
function meetsBox(boxes: Float64Array, k: number, o: V3, d: V3, within: number): boolean {
  let near = 0, far = within;
  const slack = 1e-6 * (1 + Math.abs(boxes[k]!) + Math.abs(boxes[k + 1]!) + Math.abs(boxes[k + 2]!) + Math.abs(boxes[k + 3]!) + Math.abs(boxes[k + 4]!) + Math.abs(boxes[k + 5]!));
  for (let a = 0; a < 3; a++) {
    const lo = boxes[k + a]! - slack - o[a]!, hi = boxes[k + a + 3]! + slack - o[a]!, s = d[a]!;
    if (Math.abs(s) < 1e-12) {
      if (lo > 0 || hi < 0) return false;
      continue;
    }
    const t0 = lo / s, t1 = hi / s;
    near = Math.max(near, Math.min(t0, t1));
    far = Math.min(far, Math.max(t0, t1));
    if (near > far) return false;
  }
  return true;
}

/** The edges that may come within `reach(depth)` (mm, at most, for what lies no farther than `depth` along the ray) of the
 *  line through `o` along the unit vector `d`: every one that does, and few that do not. */
export function edgesNear(mesh: DisplayTessellation, o: V3, d: V3, reach: (depth: number) => number): number[] {
  const { edges } = pickMesh(mesh);
  const out: number[] = [];
  for (let i = 0, k = 0; i < edges.length; i += 4, k++) {
    const x = edges[i]! - o[0], y = edges[i + 1]! - o[1], z = edges[i + 2]! - o[2], r = edges[i + 3]!;
    const depth = x * d[0] + y * d[1] + z * d[2];
    const px = x - depth * d[0], py = y - depth * d[1], pz = z - depth * d[2];
    if (Math.hypot(px, py, pz) <= r + reach(depth + r)) out.push(k);
  }
  return out;
}
