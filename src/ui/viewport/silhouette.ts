// Camera-dependent outlines of a tessellation for the Wireframe style, ported from solidcraft's
// crates/render/src/silhouette.rs at 578451de: a curved face draws no edge where it turns away from the eye, so
// Wireframe adds the triangle edges whose two triangles face opposite sides of the camera. Display only: these lines
// never take part in picking or modelling.

import type { BodyMesh } from "../../kernel/types";
import type { V3 } from "./camera";

/** A memory ceiling on the candidates kept per mesh (silhouette.rs MAX_EDGES). */
const MAX_EDGES = 250_000;
/** Unit normals and max-component-scaled view directions keep the dot products bounded; this classifies roundoff at
 *  tangency the same way on both triangles (silhouette.rs FACING_ROUNDOFF). */
const FACING_ROUNDOFF = 64 * Number.EPSILON;

/** Orthographic views face one direction; perspective views face the eye from each edge (silhouette.rs SilhouetteView). */
export type SilhouetteView = { readonly towardEye: V3 } | { readonly eye: V3 };

/** The shared edges of two triangles that are not coplanar: per edge its two ends and the two triangles' unit normals,
 *  12 numbers. Boundary edges (one triangle) already have drawn edges, and edges of more than two triangles are
 *  ambiguous; both are left out, as upstream. */
export function silhouetteCandidates(mesh: Pick<BodyMesh, "positions" | "indices">): Float64Array {
  const p = mesh.positions, idx = mesh.indices;
  // Rendering vertices split by normals still share a geometric end: key by the coordinates, -0 joined with +0.
  const key = (i: number) => `${p[3 * i]! + 0},${p[3 * i + 1]! + 0},${p[3 * i + 2]! + 0}`;
  const seen = new Map<string, { a: number; b: number; n0: V3; n1: V3; count: number }>();
  for (let t = 0; t + 2 < idx.length; t += 3) {
    const tri = [idx[t]!, idx[t + 1]!, idx[t + 2]!] as const;
    const n = triangleNormal(p, tri);
    if (!n) continue;
    for (const [a, b] of [[tri[0], tri[1]], [tri[1], tri[2]], [tri[2], tri[0]]] as const) {
      const ka = key(a), kb = key(b);
      const k = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
      const e = seen.get(k);
      if (e) {
        e.count++;
        e.n1 = n;
      } else if (seen.size < MAX_EDGES) seen.set(k, { a, b, n0: n, n1: n, count: 1 });
    }
  }
  const out: number[] = [];
  for (const e of seen.values()) {
    if (e.count !== 2) continue;
    const c = cross(e.n0, e.n1);
    if (Math.hypot(c[0], c[1], c[2]) <= 1e-12) continue; // coplanar diagonals are never outlines
    out.push(p[3 * e.a]!, p[3 * e.a + 1]!, p[3 * e.a + 2]!, p[3 * e.b]!, p[3 * e.b + 1]!, p[3 * e.b + 2]!, ...e.n0, ...e.n1);
  }
  return Float64Array.from(out);
}

/** The candidates that outline the body from `view`: segment pairs (x,y,z, x,y,z, …). */
export function silhouetteSegments(candidates: Float64Array, view: SilhouetteView): number[] {
  const out: number[] = [];
  for (let i = 0; i + 11 < candidates.length; i += 12) {
    const c = candidates;
    const raw: V3 = "eye" in view ? [view.eye[0] - c[i]!, view.eye[1] - c[i + 1]!, view.eye[2] - c[i + 2]!] : view.towardEye;
    const d = scaled(raw);
    if (!d) continue;
    const a = c[i + 6]! * d[0] + c[i + 7]! * d[1] + c[i + 8]! * d[2];
    const b = c[i + 9]! * d[0] + c[i + 10]! * d[1] + c[i + 11]! * d[2];
    if (a >= -FACING_ROUNDOFF !== b >= -FACING_ROUNDOFF) out.push(c[i]!, c[i + 1]!, c[i + 2]!, c[i + 3]!, c[i + 4]!, c[i + 5]!);
  }
  return out;
}

const candidateCache = new WeakMap<BodyMesh, Float64Array>();

/** A mesh's candidates, prepared once per mesh: the camera moving needs no adjacency work. */
export function candidatesOf(mesh: BodyMesh): Float64Array {
  let c = candidateCache.get(mesh);
  if (!c) candidateCache.set(mesh, (c = silhouetteCandidates(mesh)));
  return c;
}

function cross(a: V3, b: V3): V3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

/** `v` divided by its largest component, so dot products stay bounded; null when not finite or zero. */
function scaled(v: V3): V3 | null {
  if (!v.every(Number.isFinite)) return null;
  const s = Math.max(Math.abs(v[0]), Math.abs(v[1]), Math.abs(v[2]));
  return s > 0 ? [v[0] / s, v[1] / s, v[2] / s] : null;
}

function triangleNormal(p: ArrayLike<number>, [i, j, k]: readonly [number, number, number]): V3 | null {
  const at = (n: number): V3 => [p[3 * n]!, p[3 * n + 1]!, p[3 * n + 2]!];
  const a = at(i), b = at(j), c = at(k);
  if (![...a, ...b, ...c].every(Number.isFinite)) return null;
  const u = scaled([b[0] - a[0], b[1] - a[1], b[2] - a[2]]);
  const v = scaled([c[0] - a[0], c[1] - a[1], c[2] - a[2]]);
  if (!u || !v) return null;
  const n = scaled(cross(u, v));
  if (!n) return null;
  const l = Math.hypot(n[0], n[1], n[2]);
  return [n[0] / l, n[1] / l, n[2] / l];
}
