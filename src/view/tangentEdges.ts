// Which edges of a display mesh the surface runs over without a corner (shaded_with_sharp_edges,
// shaded_with_faint_tangents): told by the normals of the faces that meet there, which the kernel gives exactly at the
// corners of the triangles.

import type { DisplayTessellation, Vec3 } from "../kernel/types.js";

/** Cosine of the largest turn between two faces that still counts as none: 1 degree. */
const SMOOTH = Math.cos(Math.PI / 180);
const kept = new WeakMap<DisplayTessellation, readonly boolean[]>();

/** Per edge of `mesh.edges`: whether it is smooth. An edge that one face alone has there (the seam of a whole cylinder) is. */
export function tangentEdges(mesh: DisplayTessellation): readonly boolean[] {
  const known = kept.get(mesh);
  if (known) return known;
  const P = mesh.positions, N = mesh.normals, size = Math.max(1e-6, ...(mesh.edges.length ? [Math.abs(P[0] ?? 0), Math.abs(P[1] ?? 0), Math.abs(P[2] ?? 0)] : [0])), grid = 1e-4 + size * 1e-7;
  const key = (x: number, y: number, z: number) => `${Math.round(x / grid)} ${Math.round(y / grid)} ${Math.round(z / grid)}`;
  const at = new Map<string, { face: number; n: Vec3 }[]>();
  mesh.faces.forEach((f, face) => {
    const seen = new Set<number>();
    for (let i = f.start; i < f.start + f.count; i++) {
      const v = mesh.indices[i]!;
      if (seen.has(v)) continue;
      seen.add(v);
      const k = key(P[3 * v]!, P[3 * v + 1]!, P[3 * v + 2]!);
      (at.get(k) ?? at.set(k, []).get(k)!).push({ face, n: [N[3 * v]!, N[3 * v + 1]!, N[3 * v + 2]!] });
    }
  });
  /** What lies round a place, its neighbours in the grid included: rounding may put one corner in the next cell. */
  const round = (x: number, y: number, z: number) => [-0.5, 0.5].flatMap((a) => [-0.5, 0.5].flatMap((b) => [-0.5, 0.5].map((c) => key(x + a * grid * 0.5, y + b * grid * 0.5, z + c * grid * 0.5)))).filter((k, i, all) => all.indexOf(k) === i).flatMap((k) => at.get(k) ?? []);
  const out = mesh.edges.map((e) => {
    const points = Array.from({ length: e.count }, (_, i) => round(mesh.lines[3 * (e.start + i)]!, mesh.lines[3 * (e.start + i) + 1]!, mesh.lines[3 * (e.start + i) + 2]!)).filter((p) => p.length);
    // The two faces of an edge are those found all along it: other faces touch its ends alone.
    const count = new Map<number, number>();
    for (const p of points) for (const f of new Set(p.map((x) => x.face))) count.set(f, (count.get(f) ?? 0) + 1);
    const two = [...count].filter(([, n]) => n === points.length).map(([f]) => f);
    if (!points.length) return false;
    if (two.length < 2) return two.length === 1 && points.every((p) => p.filter((x) => x.face === two[0]).every((a, _, all) => all.every((b) => a.n[0] * b.n[0] + a.n[1] * b.n[1] + a.n[2] * b.n[2] >= SMOOTH)));
    return points.every((p) => {
      const a = p.filter((x) => x.face === two[0]), b = p.filter((x) => x.face === two[1]);
      return a.some((x) => b.some((y) => x.n[0] * y.n[0] + x.n[1] * y.n[1] + x.n[2] * y.n[2] >= SMOOTH));
    });
  });
  kept.set(mesh, out);
  return out;
}
