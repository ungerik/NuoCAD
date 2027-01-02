// Objects of a mesh export turned so that a chosen face lies on the print bed (file.save_mesh `lay_on`; what upstream's
// lay_on_print_faces does for a face its body.print_face keeps in the design, crates/engine/src/cmd/print_face.rs at
// ca999a7d371d45aae4e5380d6d927442a1d949fd, MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md). The bodies
// written as one object turn together, by the one face among them, so the object keeps its shape.
//
// Upstream sets every object's centre of mass over the origin and leaves it to the slicer to arrange them. Here an object
// keeps its centre of mass over the point of the bed it was over, so objects that stood apart are not piled up.

import { applyPoint, type Mat34 } from "../geom/placement.js";
import { add, cross, dot, scale, sub, unit } from "../geom/vec3.js";
import type { PrintTessellation, Vec3 } from "../kernel/types.js";

const corner = (m: PrintTessellation, i: number): Vec3 => { const k = 3 * m.indices[i]!; return [m.positions[k]!, m.positions[k + 1]!, m.positions[k + 2]!]; };

/** The centre of mass of a closed mesh. */
function centre(m: PrintTessellation): Vec3 {
  let volume = 0, sum: Vec3 = [0, 0, 0];
  const from = corner(m, 0);
  for (let i = 0; i + 2 < m.indices.length; i += 3) {
    const [a, b, c] = [0, 1, 2].map((j) => sub(corner(m, i + j), from)) as [Vec3, Vec3, Vec3], v = dot(a, cross(b, c));
    volume += v;
    sum = add(sum, add(add(a, b), c), v / 4);
  }
  return add(from, sum, 1 / volume);
}

/** The placement that lays the flat face `face` of `m` on the plane Z = 0. */
export function laidOn(m: PrintTessellation, face: number): Mat34 {
  const range = m.faces[face]!;
  let area: Vec3 = [0, 0, 0];
  for (let i = range.start; i < range.start + range.count; i += 3) area = add(area, cross(sub(corner(m, i + 1), corner(m, i)), sub(corner(m, i + 2), corner(m, i))));
  const n = unit(area), v = cross(n, [0, 0, -1]), s2 = dot(v, v), c = -n[2];
  // Rodrigues' turn of `n` to straight down; a face that looks straight up takes half a turn about X.
  const k = s2 > 1e-24 ? (1 - c) / s2 : 0;
  const turn = (e: Vec3): Vec3 => (s2 > 1e-24 ? add(add(e, cross(v, e)), cross(v, cross(v, e)), k) : c > 0 ? e : [e[0], -e[1], -e[2]]);
  const [x, y, z] = [turn([1, 0, 0]), turn([0, 1, 0]), turn([0, 0, 1])];
  const turned = (p: Vec3): Vec3 => add(add(scale(x, p[0]), y, p[1]), z, p[2]);
  const mass = centre(m), to = turned(mass), level = turned(corner(m, range.start))[2];
  return [x[0], y[0], z[0], mass[0] - to[0], x[1], y[1], z[1], mass[1] - to[1], x[2], y[2], z[2], -level];
}

/** The box round a mesh, of length 0 when it is empty. */
export function boxOf(m: PrintTessellation): { min: Vec3; max: Vec3 } {
  const min: [number, number, number] = [Infinity, Infinity, Infinity], max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  m.positions.forEach((x, i) => { min[i % 3] = Math.min(min[i % 3]!, x); max[i % 3] = Math.max(max[i % 3]!, x); });
  return { min, max };
}

/** Whether two boxes share room, more than where they touch. */
export const shareRoom = (a: { min: Vec3; max: Vec3 }, b: { min: Vec3; max: Vec3 }): boolean => [0, 1, 2].every((k) => Math.min(a.max[k]!, b.max[k]!) - Math.max(a.min[k]!, b.min[k]!) > 1e-3);

/** A print mesh where a placement puts it: the points moved (a placement is rigid, so the triangles keep their winding). */
export function placePrintMesh(mesh: PrintTessellation, world: Mat34): PrintTessellation {
  const positions = new Float32Array(mesh.positions.length);
  for (let i = 0; i + 2 < positions.length; i += 3) positions.set(applyPoint(world, [mesh.positions[i]!, mesh.positions[i + 1]!, mesh.positions[i + 2]!]), i);
  return { ...mesh, positions, faces: mesh.faces.map((f) => ({ ...f, center: applyPoint(world, f.center) })) };
}
