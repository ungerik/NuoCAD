// A triangle mesh as a design holds it (step M2 of docs/plans/2026-11-18-extensions-mesh-assemblies.md, "Mesh
// primitives"): every vertex once, in millimetres, and triangles indexing them, vertex order fixed. Its kind is computed,
// never stored: a `MeshBody` when every edge is run by exactly two triangles in opposite directions (closed and
// consistently oriented), else a `MeshSurface` with its defects listed. Nothing here needs the kernel.
//
// Weld, orientation and measure follow upstream's mesh bodies (crates/kernel-solidcore/src/meshbody.rs weld_mesh and
// finish_mesh, solidcore/crates/solidcore-faceted winding.rs orient_like_source, kernel-solidcore/src/measure.rs, at
// b01cd9515700; solidcraft is MIT OR Apache-2.0, taken under MIT, and its solidcore/ is Apache-2.0 only, rewritten here in
// TypeScript; see NOTICE and ATTRIBUTION.md). Where NuoCAD differs: the weld takes a gap (decision 14;
// upstream joins only equal coordinates, which a gap of 0 does here), and the defects are reported with where they are.

import type { Measures, Vec3 } from "../kernel/types.js";
import { edgeDefects, weldPoints } from "../kernel/tessellation.js";
import { keepTriangles, turnCorners, type MeshPaint } from "./paint.js";

export interface TriMesh {
  /** x, y, z per vertex, in mm. */
  readonly positions: Float64Array;
  /** Three vertex indices per triangle; a triangle's corners in this order face its outside (right hand). */
  readonly indices: Uint32Array;
  /** The materials its file gave it (paint.ts), one per triangle; absent: none. */
  readonly paint?: MeshPaint;
}

/** `body`: closed and consistently oriented (a `MeshBody`); `surface`: anything else (a `MeshSurface`). */
export type MeshKind = "body" | "surface";

export interface MeshDefects {
  /** Edges run by one triangle, or by two that face opposite sides. */
  readonly open: number;
  /** Edges run twice the same way: three or more triangles at one edge, or two that face opposite sides. */
  readonly overShared: number;
}

/** Most triangles a mesh may hold (upstream's MAX_TRIANGLES, kernel-api op_values.rs). */
export const MAX_MESH_TRIANGLES = 20_000_000;
/** A coordinate at or past this (mm) is refused (upstream's guard on huge coordinates). */
export const MAX_MESH_COORDINATE = 1e9;

export function triangleCount(mesh: TriMesh): number {
  return mesh.indices.length / 3;
}

/** The mesh's defects by the closed-mesh rule the print tessellation uses (src/kernel/tessellation.ts edgeDefects). */
export function meshDefects(mesh: TriMesh): MeshDefects {
  return edgeDefects(mesh.indices);
}

export function meshKind(mesh: TriMesh, defects: MeshDefects = meshDefects(mesh)): MeshKind {
  return mesh.indices.length > 0 && defects.open === 0 && defects.overShared === 0 ? "body" : "surface";
}

/** Midpoints of the edges that keep the mesh open (`open`) or are run by more than two triangles (`overShared`), at
 *  most `limit` of each, in the order the triangles name them: where a `MeshSurface` is open. */
export function defectPlaces(mesh: TriMesh, limit = 10): { open: Vec3[]; overShared: Vec3[] } {
  const { indices, positions } = mesh;
  const sides = undirectedSides(indices);
  const open: Vec3[] = [], overShared: Vec3[] = [];
  const mid = (a: number, b: number): Vec3 => [
    (positions[3 * a]! + positions[3 * b]!) / 2,
    (positions[3 * a + 1]! + positions[3 * b + 1]!) / 2,
    (positions[3 * a + 2]! + positions[3 * b + 2]!) / 2,
  ];
  for (const side of sides.values()) {
    // As edgeDefects counts them: a side is over-shared when a direction is run twice or more, and open when one
    // direction is run with nothing back (two neighbours that face opposite sides are both).
    const back = side.uses - side.forward;
    if ((side.forward > 1 || back > 1) && overShared.length < limit) overShared.push(mid(side.a, side.b));
    if ((side.forward === 0 || back === 0) && open.length < limit) open.push(mid(side.a, side.b));
    if (open.length >= limit && overShared.length >= limit) break;
  }
  return { open, overShared };
}

/** One record per undirected side, keyed by its lower and higher vertex: how many triangles use it and how many run
 *  it from the lower vertex to the higher. */
function undirectedSides(indices: Uint32Array): Map<number, { a: number; b: number; uses: number; forward: number; t0: number; t1: number }> {
  let n = 0;
  for (let i = 0; i < indices.length; i++) n = Math.max(n, indices[i]! + 1);
  const sides = new Map<number, { a: number; b: number; uses: number; forward: number; t0: number; t1: number }>();
  for (let t = 0; 3 * t < indices.length; t++) {
    for (let k = 0; k < 3; k++) {
      const p = indices[3 * t + k]!, q = indices[3 * t + ((k + 1) % 3)]!;
      const a = Math.min(p, q), b = Math.max(p, q);
      const key = a * n + b;
      let s = sides.get(key);
      if (!s) sides.set(key, (s = { a, b, uses: 0, forward: 0, t0: t, t1: -1 }));
      else if (s.uses === 1) s.t1 = t;
      s.uses++;
      if (p === a) s.forward++;
    }
  }
  return sides;
}

/** Welds `positions` (x, y, z per point) within `gap` mm and indexes `triangles` (three point indices each) onto the
 *  welded vertices, dropping a triangle that collapses (two corners at one vertex). Vertices no triangle uses are
 *  left out, and the rest keep the order they are first used in. `paint`: the triangles' materials, kept with them. */
export function weldMesh(positions: ArrayLike<number>, triangles: ArrayLike<number>, gap: number, paint?: MeshPaint): TriMesh {
  const { points, vertexOf } = weldPoints(positions, gap);
  const kept: number[] = [];
  const from: number[] = [];
  for (let t = 0; 3 * t + 2 < triangles.length; t++) {
    const a = vertexOf[triangles[3 * t]!]!, b = vertexOf[triangles[3 * t + 1]!]!, c = vertexOf[triangles[3 * t + 2]!]!;
    if (a !== b && b !== c && c !== a) {
      kept.push(a, b, c);
      if (paint) from.push(t);
    }
  }
  // Renumber in order of first use, so a vertex every triangle dropped leaves no gap.
  const renumber = new Int32Array(points.length / 3).fill(-1);
  let used = 0;
  const indices = new Uint32Array(kept.length);
  for (let i = 0; i < kept.length; i++) {
    const v = kept[i]!;
    if (renumber[v]! < 0) renumber[v] = used++;
    indices[i] = renumber[v]!;
  }
  const out = new Float64Array(3 * used);
  for (let v = 0; v < renumber.length; v++) {
    const w = renumber[v]!;
    if (w >= 0) out.set(points.subarray(3 * v, 3 * v + 3), 3 * w);
  }
  return { positions: out, indices, ...(paint ? { paint: keepTriangles(paint, from) } : {}) };
}

/** The mesh with each connected sheet's triangles turned to agree with each other, keeping whichever way most of the
 *  sheet's triangles already faced (upstream orient_like_source), and a closed mesh whose signed volume is negative
 *  turned inside out so it faces outward. Two triangles are neighbours across a side only they share. Returns how many
 *  triangles were turned. */
export function orientMesh(mesh: TriMesh): { mesh: TriMesh; turned: number } {
  const { indices } = mesh;
  const count = indices.length / 3;
  if (!count) return { mesh, turned: 0 };
  const sides = undirectedSides(indices);
  // Neighbours per triangle across sides used by exactly two triangles.
  const adjacency: number[][] = Array.from({ length: count }, () => []);
  for (const s of sides.values()) {
    if (s.uses === 2 && s.t1 >= 0 && s.t0 !== s.t1) {
      adjacency[s.t0]!.push(s.t1);
      adjacency[s.t1]!.push(s.t0);
    }
  }
  // Whether triangle t runs the side a→b (a < b) forward.
  const runs = (t: number, a: number, b: number): boolean => {
    for (let k = 0; k < 3; k++) if (indices[3 * t + k] === a && indices[3 * t + ((k + 1) % 3)] === b) return true;
    return false;
  };
  const sharedSide = (t: number, u: number): [number, number] | null => {
    const tv = [indices[3 * t]!, indices[3 * t + 1]!, indices[3 * t + 2]!];
    const common = tv.filter((v) => v === indices[3 * u] || v === indices[3 * u + 1] || v === indices[3 * u + 2]);
    return common.length >= 2 ? [Math.min(common[0]!, common[1]!), Math.max(common[0]!, common[1]!)] : null;
  };
  const flip = new Uint8Array(count); // 1: turned relative to the sheet's first triangle
  const seen = new Uint8Array(count);
  const out = Uint32Array.from(indices);
  const round = mesh.paint && new Uint8Array(count);
  let turned = 0;
  for (let start = 0; start < count; start++) {
    if (seen[start]) continue;
    const sheet: number[] = [start];
    seen[start] = 1;
    for (let i = 0; i < sheet.length; i++) {
      const t = sheet[i]!;
      for (const u of adjacency[t]!) {
        if (seen[u]) continue;
        const side = sharedSide(t, u);
        if (!side) continue;
        // Agreeing neighbours run their shared side opposite ways.
        const agree = runs(t, side[0], side[1]) !== runs(u, side[0], side[1]);
        flip[u] = agree ? flip[t]! : 1 - flip[t]!;
        seen[u] = 1;
        sheet.push(u);
      }
    }
    // Keep the way most of the sheet faces.
    let flipped = 0;
    for (const t of sheet) flipped += flip[t]!;
    const turnFlipped = flipped <= sheet.length - flipped;
    for (const t of sheet) {
      if ((flip[t] === 1) === turnFlipped) {
        out[3 * t + 1] = indices[3 * t + 2]!;
        out[3 * t + 2] = indices[3 * t + 1]!;
        turned++;
        if (round) round[t] = 1;
      }
    }
  }
  let oriented: TriMesh = { positions: mesh.positions, indices: out };
  let insideOut = false;
  if (meshKind(oriented) === "body" && signedVolume(oriented).volume < 0) {
    oriented = { positions: mesh.positions, indices: turnedInsideOut(out) };
    turned = count - turned;
    insideOut = true;
  }
  if (mesh.paint) oriented = { ...oriented, paint: turned ? turnCorners(mesh.paint, (t) => (round![t] === 1) !== insideOut) : mesh.paint };
  return { mesh: oriented, turned };
}

function turnedInsideOut(indices: Uint32Array): Uint32Array {
  const out = Uint32Array.from(indices);
  for (let i = 0; i + 2 < out.length; i += 3) {
    out[i + 1] = indices[i + 2]!;
    out[i + 2] = indices[i + 1]!;
  }
  return out;
}

/** The volume the triangles enclose and its centroid, summed over tetrahedra from the first vertex (a point on the
 *  surface, which keeps the sum's terms small: upstream measures a closed mesh from a point on it). */
function signedVolume(mesh: TriMesh): { volume: number; centroid: Vec3 } {
  const { positions: p, indices } = mesh;
  const ox = p[0] ?? 0, oy = p[1] ?? 0, oz = p[2] ?? 0;
  let six = 0, cx = 0, cy = 0, cz = 0;
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const a = 3 * indices[i]!, b = 3 * indices[i + 1]!, c = 3 * indices[i + 2]!;
    const ax = p[a]! - ox, ay = p[a + 1]! - oy, az = p[a + 2]! - oz;
    const bx = p[b]! - ox, by = p[b + 1]! - oy, bz = p[b + 2]! - oz;
    const qx = p[c]! - ox, qy = p[c + 1]! - oy, qz = p[c + 2]! - oz;
    const d = ax * (by * qz - bz * qy) - ay * (bx * qz - bz * qx) + az * (bx * qy - by * qx);
    six += d;
    cx += d * (ax + bx + qx);
    cy += d * (ay + by + qy);
    cz += d * (az + bz + qz);
  }
  const volume = six / 6;
  const centroid: Vec3 = six !== 0 ? [ox + cx / (4 * six), oy + cy / (4 * six), oz + cz / (4 * six)] : [ox, oy, oz];
  return { volume, centroid };
}

/** The box around the mesh's vertices; a mesh without vertices has a box at the origin. */
export function meshBox(mesh: TriMesh): { min: Vec3; max: Vec3 } {
  const p = mesh.positions;
  if (!p.length) return { min: [0, 0, 0], max: [0, 0, 0] };
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const v = p[i + k]!;
      if (v < min[k]!) min[k] = v;
      if (v > max[k]!) max[k] = v;
    }
  }
  return { min, max };
}

/** A mesh body's measures, as the kernel's `measure` gives a B-rep body's: a `MeshSurface` encloses nothing, so it has
 *  no volume and no centre of mass. `faces` counts triangles and `edges` distinct triangle sides (upstream counts a
 *  mesh's topology so). */
export function measureMesh(mesh: TriMesh): Measures {
  const { positions: p, indices } = mesh;
  let area = 0;
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const a = 3 * indices[i]!, b = 3 * indices[i + 1]!, c = 3 * indices[i + 2]!;
    const ux = p[b]! - p[a]!, uy = p[b + 1]! - p[a + 1]!, uz = p[b + 2]! - p[a + 2]!;
    const vx = p[c]! - p[a]!, vy = p[c + 1]! - p[a + 1]!, vz = p[c + 2]! - p[a + 2]!;
    area += Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
  }
  const closed = meshKind(mesh) === "body";
  const v = closed ? signedVolume(mesh) : null;
  return {
    closed,
    volume_mm3: v ? v.volume : null,
    area_mm2: area,
    center_of_mass: v ? v.centroid : null,
    bbox: meshBox(mesh),
    faces: indices.length / 3,
    edges: undirectedSides(indices).size,
  };
}

/** The mesh with every vertex mapped by `f`; a map that mirrors (negative determinant) turns each triangle's corners
 *  round so the mesh still faces outward. */
export function mapMesh(mesh: TriMesh, f: (x: number, y: number, z: number) => Vec3, mirrors = false): TriMesh {
  const out = new Float64Array(mesh.positions.length);
  for (let i = 0; i < out.length; i += 3) {
    const q = f(mesh.positions[i]!, mesh.positions[i + 1]!, mesh.positions[i + 2]!);
    out[i] = q[0];
    out[i + 1] = q[1];
    out[i + 2] = q[2];
  }
  const paint = mesh.paint && (mirrors ? turnCorners(mesh.paint, () => true) : mesh.paint);
  return { positions: out, indices: mirrors ? turnedInsideOut(mesh.indices) : mesh.indices, ...(paint ? { paint } : {}) };
}
