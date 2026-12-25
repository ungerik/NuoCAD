// The part of a body's surface that lies further than a tolerance from another body's, for a view to colour
// (inspect.compare_designs). Adapted from solidcraft crates/engine/src/version_compare.rs (Classifier) at
// 5961549b18a79fff4998c2c76256fa1725186794 (MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md).
//
// Each triangle is measured at its corners, edge midpoints and centre. One that straddles the edge of a change is split
// into four, so a chamfer along one edge is shown tightly instead of painting the flat face it borders. No booleans.
//
// Where NuoCAD differs: upstream measures on the exact faces; here both bodies are the meshes given, so the caller makes
// them finer than the tolerance. Only the changed triangles are returned: upstream also returns the unchanged ones and
// closes the T-junctions between the two sets, which matters only where both are drawn as one surface.

import type { Vec3 } from "../kernel/types.js";
import { treeOf, type CompareMesh } from "./compare.js";

/** Times a triangle is split into four, at most. */
const MAX_DEPTH = 8;
/** The finest a change's outline is followed, as a share of the larger body's box diagonal. */
const FINEST = 0.002;
/** Above this many triangles, they are taken whole. */
const MAX_SUBDIVIDE_INPUT = 200_000;
/** Triangles splitting may add. */
const MAX_ADDED = 400_000;

export interface ChangedSurface {
  readonly positions: number[];
  readonly indices: number[];
  /** A cap was hit: the outline of the change is coarser than it could be. */
  readonly limited: boolean;
}

const mid = (a: Vec3, b: Vec3): Vec3 => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
const apart = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** The triangles of `own` further than `tolerance` from `other`; `diagonal` that of the larger body's box. */
export function changedSurface(own: CompareMesh, other: CompareMesh, tolerance: number, diagonal: number): ChangedSurface {
  const tree = treeOf(other), finest = Math.max(2 * tolerance, FINEST * diagonal);
  const count = own.indices.length / 3, subdivide = count <= MAX_SUBDIVIDE_INPUT;
  let budget = MAX_ADDED, limited = !subdivide;
  // Triangles side by side share corners and edge midpoints.
  const seen = new Map<string, boolean>();
  const far = (p: Vec3): boolean => {
    const key = `${p[0]},${p[1]},${p[2]}`;
    let f = seen.get(key);
    if (f === undefined) seen.set(key, (f = tree.nearest(p[0], p[1], p[2]) > tolerance));
    return f;
  };
  const positions: number[] = [], indices: number[] = [];
  const keep = (...corners: Vec3[]) => {
    for (const p of corners) (positions.push(...p), indices.push(indices.length));
  };
  const at = (i: number): Vec3 => [own.positions[3 * i]!, own.positions[3 * i + 1]!, own.positions[3 * i + 2]!];
  const todo: [Vec3, Vec3, Vec3, number][] = [];
  for (let t = count - 1; t >= 0; t--) todo.push([at(own.indices[3 * t]!), at(own.indices[3 * t + 1]!), at(own.indices[3 * t + 2]!), 0]);
  while (todo.length) {
    const [a, b, c, depth] = todo.pop()!;
    const ab = mid(a, b), bc = mid(b, c), ca = mid(c, a), centre: Vec3 = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3];
    const n = [a, b, c, ab, bc, ca, centre].reduce((k, p) => k + (far(p) ? 1 : 0), 0);
    if (n === 0) continue;
    const longest = Math.max(apart(a, b), apart(b, c), apart(c, a));
    if (n < 7 && subdivide && depth < MAX_DEPTH && longest > finest) {
      if (budget >= 3) {
        budget -= 3;
        todo.push([a, ab, ca, depth + 1], [ab, b, bc, depth + 1], [ca, bc, c, depth + 1], [ab, bc, ca, depth + 1]);
        continue;
      }
      limited = true;
    }
    // Not split any further. At the tolerance's own size the centre decides; a bigger one is changed, so that a small
    // change in it is never lost.
    if (n === 7 || far(centre) || longest > 2 * tolerance) keep(a, b, c);
  }
  return { positions, indices, limited };
}
