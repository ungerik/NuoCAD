// The flat faces of a closed mesh (decision 41 of docs/plans/2026-11-18-extensions-mesh-assemblies.md): neighbouring
// triangles that lie in one plane, within a tolerance, joined into one face, each face with its boundary loops. The
// kernel builds a faceted solid of them (mesh.convert, file.stl_to_step), as upstream's standard conversion does for a
// mesh it cannot fit cylinders to ("the source mesh's planar facets, with adjacent coplanar triangles joined",
// crates/kernel-api/src/mesh_fit.rs, at b01cd9515700, MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md).
// Nothing here needs the kernel.
//
// A face grows from its first triangle across sides shared by exactly two triangles while every corner of the next
// triangle lies within the tolerance of the first triangle's plane, so a gently curved surface does not creep into one
// face. A loop keeps a vertex where three or more faces meet or where it turns, and drops one that lies on a straight run
// between the same two faces, which both faces drop alike, so their shared edges still match when they are sewn.

import type { Vec3 } from "../kernel/types.js";
import type { TriMesh } from "./trimesh.js";

export interface Facet {
  /** A point of the face's plane (its area-weighted centre) and the plane's outward normal. */
  readonly origin: Vec3;
  readonly normal: Vec3;
  /** The outer loop first, then the holes; each a closed list of corners (the first not repeated), the outer loop
   *  counter-clockwise seen from outside, a hole clockwise. */
  readonly loops: readonly (readonly Vec3[])[];
}

export function planarFacets(mesh: TriMesh, tolerance: number): Facet[] {
  const { positions: p, indices } = mesh;
  const count = indices.length / 3;
  const point = (v: number): Vec3 => [p[3 * v]!, p[3 * v + 1]!, p[3 * v + 2]!];
  // Each directed side a→b and the triangle that runs it; a closed, oriented mesh has each side's reverse run by its
  // neighbour.
  let n = 0;
  for (let i = 0; i < indices.length; i++) n = Math.max(n, indices[i]! + 1);
  const runBy = new Map<number, number>();
  for (let t = 0; t < count; t++) for (let k = 0; k < 3; k++) runBy.set(indices[3 * t + k]! * n + indices[3 * t + ((k + 1) % 3)]!, t);
  const normalOf = (t: number): Vec3 => {
    const a = point(indices[3 * t]!), b = point(indices[3 * t + 1]!), c = point(indices[3 * t + 2]!);
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], w = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const x = u[1]! * w[2]! - u[2]! * w[1]!, y = u[2]! * w[0]! - u[0]! * w[2]!, z = u[0]! * w[1]! - u[1]! * w[0]!;
    const len = Math.hypot(x, y, z);
    return len > 0 ? [x / len, y / len, z / len] : [0, 0, 0];
  };
  const regionOf = new Int32Array(count).fill(-1);
  const regions: number[][] = [];
  // A triangle of no area (collinear corners, which the weld keeps) has no normal to seed a plane with: it is seeded
  // last, and joins a neighbouring face whose plane holds its corners, so no face is left without a normal.
  const flat = (v: Vec3) => v[0] === 0 && v[1] === 0 && v[2] === 0;
  const seeds = Array.from({ length: count }, (_, t) => t);
  const degenerate = new Uint8Array(count);
  for (let t = 0; t < count; t++) degenerate[t] = flat(normalOf(t)) ? 1 : 0;
  seeds.sort((s, t) => degenerate[s]! - degenerate[t]! || s - t);
  for (const seed of seeds) {
    if (regionOf[seed]! >= 0) continue;
    const r = regions.length;
    const members = [seed];
    regionOf[seed] = r;
    const nrm = normalOf(seed), at = point(indices[3 * seed]!);
    const off = (v: number) => Math.abs(nrm[0] * (p[3 * v]! - at[0]) + nrm[1] * (p[3 * v + 1]! - at[1]) + nrm[2] * (p[3 * v + 2]! - at[2]));
    for (let i = 0; i < members.length; i++) {
      const t = members[i]!;
      for (let k = 0; k < 3; k++) {
        const a = indices[3 * t + k]!, b = indices[3 * t + ((k + 1) % 3)]!;
        const u = runBy.get(b * n + a);
        if (u === undefined || regionOf[u]! >= 0) continue;
        const nu = normalOf(u);
        if (!degenerate[u] && nu[0] * nrm[0] + nu[1] * nrm[1] + nu[2] * nrm[2] <= 0) continue;
        if (off(indices[3 * u]!) > tolerance || off(indices[3 * u + 1]!) > tolerance || off(indices[3 * u + 2]!) > tolerance) continue;
        regionOf[u] = r;
        members.push(u);
      }
    }
    regions.push(members);
  }
  // How many faces meet at each vertex: a vertex of two faces on a straight run may be dropped from both loops.
  const facesAt = new Map<number, Set<number>>();
  for (let t = 0; t < count; t++) for (let k = 0; k < 3; k++) {
    const v = indices[3 * t + k]!;
    let s = facesAt.get(v);
    if (!s) facesAt.set(v, (s = new Set()));
    s.add(regionOf[t]!);
  }
  return regions.map((members, r) => {
    // Area-weighted centre and normal.
    let ax = 0, ay = 0, az = 0, cx = 0, cy = 0, cz = 0, area = 0;
    for (const t of members) {
      const a = point(indices[3 * t]!), b = point(indices[3 * t + 1]!), c = point(indices[3 * t + 2]!);
      const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], w = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      const x = (u[1]! * w[2]! - u[2]! * w[1]!) / 2, y = (u[2]! * w[0]! - u[0]! * w[2]!) / 2, z = (u[0]! * w[1]! - u[1]! * w[0]!) / 2;
      ax += x; ay += y; az += z;
      const s = Math.hypot(x, y, z);
      area += s;
      cx += (s * (a[0] + b[0] + c[0])) / 3; cy += (s * (a[1] + b[1] + c[1])) / 3; cz += (s * (a[2] + b[2] + c[2])) / 3;
    }
    const len = Math.hypot(ax, ay, az) || 1;
    const normal: Vec3 = [ax / len, ay / len, az / len];
    const origin: Vec3 = area > 0 ? [cx / area, cy / area, cz / area] : point(indices[3 * members[0]!]!);
    // Boundary sides: those whose neighbour lies in another face, chained head to tail.
    const next = new Map<number, number[]>();
    let sides = 0;
    for (const t of members) for (let k = 0; k < 3; k++) {
      const a = indices[3 * t + k]!, b = indices[3 * t + ((k + 1) % 3)]!;
      const u = runBy.get(b * n + a);
      if (u !== undefined && regionOf[u] === r) continue;
      const list = next.get(a);
      if (list) list.push(b);
      else next.set(a, [b]);
      sides++;
    }
    const loops: Vec3[][] = [];
    while (sides > 0) {
      const start = next.keys().next().value!;
      const ring: number[] = [];
      let v = start;
      do {
        ring.push(v);
        const outs = next.get(v)!;
        const w = outs.pop()!;
        if (!outs.length) next.delete(v);
        sides--;
        v = w;
      } while (v !== start && next.has(v));
      loops.push(simplify(ring, point, facesAt));
    }
    // The outer loop has the largest area round the normal (counter-clockwise, positive).
    const signed = loops.map((l) => loopArea(l, normal));
    const outer = signed.indexOf(Math.max(...signed));
    return { origin, normal, loops: [loops[outer]!, ...loops.filter((_, k) => k !== outer)] };
  });
}

/** The loop's corners, without a vertex that lies on a straight run between the same two faces. */
function simplify(ring: number[], point: (v: number) => Vec3, facesAt: Map<number, Set<number>>): Vec3[] {
  const keep = ring.filter((v, i) => {
    if ((facesAt.get(v)?.size ?? 0) > 2) return true;
    const a = point(ring[(i + ring.length - 1) % ring.length]!), b = point(v), c = point(ring[(i + 1) % ring.length]!);
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], w = [c[0] - b[0], c[1] - b[1], c[2] - b[2]];
    const cross = Math.hypot(u[1]! * w[2]! - u[2]! * w[1]!, u[2]! * w[0]! - u[0]! * w[2]!, u[0]! * w[1]! - u[1]! * w[0]!);
    const dot = u[0]! * w[0]! + u[1]! * w[1]! + u[2]! * w[2]!;
    // Straight and onward: the turn's sine below 1e-9 of the sides' lengths.
    return !(dot > 0 && cross <= 1e-9 * Math.hypot(...u) * Math.hypot(...w));
  });
  return (keep.length >= 3 ? keep : ring).map(point);
}

function loopArea(loop: readonly Vec3[], normal: Vec3): number {
  let x = 0, y = 0, z = 0;
  for (let i = 0; i < loop.length; i++) {
    const a = loop[i]!, b = loop[(i + 1) % loop.length]!;
    x += (a[1] - b[1]) * (a[2] + b[2]);
    y += (a[2] - b[2]) * (a[0] + b[0]);
    z += (a[0] - b[0]) * (a[1] + b[1]);
  }
  return (x * normal[0] + y * normal[1] + z * normal[2]) / 2;
}
