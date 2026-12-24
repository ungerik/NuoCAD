// What the viewport draws of a mesh body ("Mesh primitives": a mesh primitive's display tessellation is its stored
// triangles, split along sharp edges). Triangles join one smooth region across a side that exactly they two share, run
// opposite ways, at a bend below the crease angle; each region is a face of the display tessellation with its own
// vertices and normals averaged over its triangles (weighted by their corner angles), and the lines are the sides
// between regions and the sides that keep the mesh open. A mesh has no edges a step can name, so `edges` is empty and
// nothing picks an edge of it.

import type { DisplayTessellation, Vec3 } from "../kernel/types.js";
import type { TriMesh } from "./trimesh.js";

/** Sides bent more than this (degrees) are drawn as edges and break the shading (upstream's crease default). */
export const CREASE_DEGREES = 30;

/** A mesh's faces: its smooth regions, in order of their first triangle. */
export interface MeshFaces {
  /** Per face: its triangles' numbers, in the mesh's order. */
  readonly triangles: readonly (readonly number[])[];
  /** Per triangle: its face. */
  readonly faceOf: Int32Array;
  /** Per triangle: its unit normal (0, 0, 0 when it is collapsed). */
  readonly normals: Float64Array;
  /** Per side (the lower corner's number times `corners`, plus the higher one's): the triangles that use it. */
  readonly sides: ReadonlyMap<number, readonly number[]>;
  readonly corners: number;
}

export function meshFaces({ positions: p, indices }: TriMesh, creaseDegrees = CREASE_DEGREES): MeshFaces {
  const count = indices.length / 3;
  const normals = new Float64Array(3 * count);
  for (let t = 0; t < count; t++) {
    const a = 3 * indices[3 * t]!, b = 3 * indices[3 * t + 1]!, c = 3 * indices[3 * t + 2]!;
    const ux = p[b]! - p[a]!, uy = p[b + 1]! - p[a + 1]!, uz = p[b + 2]! - p[a + 2]!;
    const vx = p[c]! - p[a]!, vy = p[c + 1]! - p[a + 1]!, vz = p[c + 2]! - p[a + 2]!;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (len > 0) normals.set([nx / len, ny / len, nz / len], 3 * t);
  }
  // Sides: the triangles using each, to join regions and find the lines.
  let n = 0;
  for (let i = 0; i < indices.length; i++) n = Math.max(n, indices[i]! + 1);
  const sides = new Map<number, number[]>();
  for (let t = 0; t < count; t++) {
    for (let k = 0; k < 3; k++) {
      const a = indices[3 * t + k]!, b = indices[3 * t + ((k + 1) % 3)]!;
      const key = Math.min(a, b) * n + Math.max(a, b);
      const s = sides.get(key);
      if (s) s.push(t);
      else sides.set(key, [t]);
    }
  }
  const cosCrease = Math.cos((creaseDegrees * Math.PI) / 180);
  const parent = new Int32Array(count).map((_, i) => i);
  const root = (t: number): number => {
    while (parent[t] !== t) t = parent[t] = parent[parent[t]!]!;
    return t;
  };
  const smooth = (t: number, u: number): boolean => {
    const d = normals[3 * t]! * normals[3 * u]! + normals[3 * t + 1]! * normals[3 * u + 1]! + normals[3 * t + 2]! * normals[3 * u + 2]!;
    // A collapsed triangle (no normal) joins its neighbours.
    const zero = (x: number) => normals[3 * x] === 0 && normals[3 * x + 1] === 0 && normals[3 * x + 2] === 0;
    return zero(t) || zero(u) || d >= cosCrease;
  };
  const opposite = (t: number, u: number, a: number, b: number): boolean => runs(indices, t, a, b) !== runs(indices, u, a, b);
  for (const [key, ts] of sides) {
    if (ts.length !== 2) continue;
    const a = Math.floor(key / n), b = key % n;
    if (opposite(ts[0]!, ts[1]!, a, b) && smooth(ts[0]!, ts[1]!)) parent[root(ts[0]!)] = root(ts[1]!);
  }
  // Regions in order of their first triangle; each triangle's region.
  const regionOf = new Int32Array(count);
  const regionIndex = new Map<number, number>();
  const regionTriangles: number[][] = [];
  for (let t = 0; t < count; t++) {
    const r = root(t);
    let k = regionIndex.get(r);
    if (k === undefined) {
      regionIndex.set(r, (k = regionTriangles.length));
      regionTriangles.push([]);
    }
    regionOf[t] = k;
    regionTriangles[k]!.push(t);
  }
  return { triangles: regionTriangles, faceOf: regionOf, normals, sides, corners: n };
}

export function displayMesh(mesh: TriMesh, creaseDegrees = CREASE_DEGREES): DisplayTessellation {
  const { positions: p, indices } = mesh;
  const { triangles: regionTriangles, faceOf: regionOf, normals, sides, corners: n } = meshFaces(mesh, creaseDegrees);
  // A vertex of its own per (region, mesh vertex), with the angle-weighted normal of the region's triangles there.
  const outPositions: number[] = [];
  const outNormals: number[] = [];
  const outIndices = new Uint32Array(indices.length);
  const faces: { start: number; count: number; center: Vec3 }[] = [];
  let written = 0;
  for (let k = 0; k < regionTriangles.length; k++) {
    const local = new Map<number, number>();
    const start = written;
    let areaSum = 0, cx = 0, cy = 0, cz = 0;
    for (const t of regionTriangles[k]!) {
      for (let c = 0; c < 3; c++) {
        const v = indices[3 * t + c]!;
        let w = local.get(v);
        if (w === undefined) {
          local.set(v, (w = outPositions.length / 3));
          outPositions.push(p[3 * v]!, p[3 * v + 1]!, p[3 * v + 2]!);
          outNormals.push(0, 0, 0);
        }
        const angle = cornerAngle(p, indices[3 * t + c]!, indices[3 * t + ((c + 1) % 3)]!, indices[3 * t + ((c + 2) % 3)]!);
        for (let a = 0; a < 3; a++) outNormals[3 * w + a] = outNormals[3 * w + a]! + angle * normals[3 * t + a]!;
        outIndices[written++] = w;
      }
      const a = 3 * indices[3 * t]!, b = 3 * indices[3 * t + 1]!, c = 3 * indices[3 * t + 2]!;
      const area = triangleArea(p, a, b, c);
      areaSum += area;
      cx += (area * (p[a]! + p[b]! + p[c]!)) / 3;
      cy += (area * (p[a + 1]! + p[b + 1]! + p[c + 1]!)) / 3;
      cz += (area * (p[a + 2]! + p[b + 2]! + p[c + 2]!)) / 3;
    }
    const first = 3 * indices[3 * regionTriangles[k]![0]!]!;
    faces.push({
      start,
      count: written - start,
      center: areaSum > 0 ? [cx / areaSum, cy / areaSum, cz / areaSum] : [p[first]!, p[first + 1]!, p[first + 2]!],
    });
  }
  for (let i = 0; i < outNormals.length; i += 3) {
    const len = Math.hypot(outNormals[i]!, outNormals[i + 1]!, outNormals[i + 2]!);
    if (len > 0) {
      outNormals[i]! /= len;
      outNormals[i + 1]! /= len;
      outNormals[i + 2]! /= len;
    }
  }
  // Lines: a side between two regions, or one used by other than two triangles.
  const lines: number[] = [];
  for (const [key, ts] of sides) {
    if (ts.length === 2 && regionOf[ts[0]!] === regionOf[ts[1]!]) continue;
    const a = Math.floor(key / n), b = key % n;
    lines.push(p[3 * a]!, p[3 * a + 1]!, p[3 * a + 2]!, p[3 * b]!, p[3 * b + 1]!, p[3 * b + 2]!);
  }
  return {
    purpose: "display",
    positions: Float32Array.from(outPositions),
    normals: Float32Array.from(outNormals),
    indices: outIndices,
    faces,
    lines: Float32Array.from(lines),
    edges: [],
  };
}

function runs(indices: Uint32Array, t: number, a: number, b: number): boolean {
  for (let k = 0; k < 3; k++) if (indices[3 * t + k] === a && indices[3 * t + ((k + 1) % 3)] === b) return true;
  return false;
}

/** The angle at corner `v` of a triangle whose other corners are `u` and `w`. */
function cornerAngle(p: Float64Array, v: number, u: number, w: number): number {
  const ax = p[3 * u]! - p[3 * v]!, ay = p[3 * u + 1]! - p[3 * v + 1]!, az = p[3 * u + 2]! - p[3 * v + 2]!;
  const bx = p[3 * w]! - p[3 * v]!, by = p[3 * w + 1]! - p[3 * v + 1]!, bz = p[3 * w + 2]! - p[3 * v + 2]!;
  const la = Math.hypot(ax, ay, az), lb = Math.hypot(bx, by, bz);
  if (!(la > 0 && lb > 0)) return 0;
  return Math.acos(Math.max(-1, Math.min(1, (ax * bx + ay * by + az * bz) / (la * lb))));
}

function triangleArea(p: Float64Array, a: number, b: number, c: number): number {
  const ux = p[b]! - p[a]!, uy = p[b + 1]! - p[a + 1]!, uz = p[b + 2]! - p[a + 2]!;
  const vx = p[c]! - p[a]!, vy = p[c + 1]! - p[a + 1]!, vz = p[c + 2]! - p[a + 2]!;
  return Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
}
