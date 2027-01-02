// Straight lines through the placed bodies: every face a ray passes, in order, on the exact faces of a solid and the
// triangles of a mesh (browser.show_hidden_at, inspect.accessibility).

import type { Box } from "../../geom/box.js";
import type { Vec3 } from "../../geom/types.js";
import { add, cross, dot, len3, sub, unit } from "../../geom/vec3.js";
import { isMeshBody, type MeshBody } from "../../kernel/meshbody.js";
import type { Scene } from "../entities.js";
import type { WorldBody } from "../worldBodies.js";

export interface Crossing {
  readonly at: Vec3;
  /** Along the ray from its start, mm. */
  readonly distance: number;
  /** The face, or of a mesh the triangle. */
  readonly face: number;
  /** Which way the skin looks there, out of the material. */
  readonly normal: Vec3;
}

/** Two crossings this near are one: a ray through an edge meets both of its faces. */
const SAME = 1e-6;
/** Crossings followed in one body at most. */
export const MAX_CROSSINGS = 256;

/** Whether the ray comes within `slack` of the box, and how far along at the earliest. */
export function meetsBox(from: Vec3, way: Vec3, box: Box, slack = 1e-3): number | null {
  let near = 0, far = Infinity;
  for (let k = 0; k < 3; k++) {
    const lo = box.min[k]! - slack, hi = box.max[k]! + slack;
    if (Math.abs(way[k]!) < 1e-15) {
      if (from[k]! < lo || from[k]! > hi) return null;
      continue;
    }
    const a = (lo - from[k]!) / way[k]!, b = (hi - from[k]!) / way[k]!;
    near = Math.max(near, Math.min(a, b));
    far = Math.min(far, Math.max(a, b));
  }
  return near <= far ? near : null;
}

/** Every triangle of a mesh the ray passes, nearest first. */
function throughMesh(body: MeshBody, from: Vec3, way: Vec3): Crossing[] {
  const { positions: p, indices: t } = body.mesh, corner = (i: number): Vec3 => [p[3 * i]!, p[3 * i + 1]!, p[3 * i + 2]!], out: Crossing[] = [];
  for (let k = 0; k < t.length; k += 3) {
    const a = corner(t[k]!), e = sub(corner(t[k + 1]!), a), f = sub(corner(t[k + 2]!), a), q = cross(way, f), d = dot(e, q);
    if (Math.abs(d) < 1e-15) continue;
    const s = sub(from, a), u = dot(s, q) / d, r = cross(s, e), v = dot(way, r) / d, along = dot(f, r) / d, n = cross(e, f);
    if (u < -1e-12 || v < -1e-12 || u + v > 1 + 1e-12 || along < 0 || !(len3(n) > 0)) continue;
    out.push({ at: add(from, way, along), distance: along, face: k / 3, normal: unit(n) });
  }
  return out.sort((x, y) => x.distance - y.distance);
}

/** Every face of a placed body the ray from `from` along the unit vector `way` passes, nearest first; `cut`: it passes
 *  more than are followed. */
export function crossingsOf(rp: Scene["replayer"], b: WorldBody, from: Vec3, way: Vec3): { readonly crossings: readonly Crossing[]; readonly cut: boolean } {
  const out: Crossing[] = [], put = (c: Crossing) => {
    const last = out.at(-1);
    // Out of one face and into the next of the same edge stays one crossing unless the skin turns round there.
    if (!last || c.distance - last.distance > SAME || Math.sign(dot(c.normal, way)) !== Math.sign(dot(last.normal, way))) out.push(c);
  };
  if (isMeshBody(b.body)) {
    const all = throughMesh(b.body, from, way);
    all.forEach(put);
    return { crossings: out.slice(0, MAX_CROSSINGS), cut: out.length > MAX_CROSSINGS };
  }
  let least = 0;
  for (let k = 0; k < MAX_CROSSINGS; k++) {
    const hit = rp.ask({ op: "rays", body: b.body, rays: [{ from, way }], least })[0];
    if (!hit) return { crossings: out, cut: false };
    const normal = rp.ask({ op: "faceNormal", body: b.body, face: hit.face, at: hit.at });
    if (normal) put({ at: hit.at, distance: hit.distance, face: hit.face, normal });
    least = hit.distance + SAME;
  }
  return { crossings: out, cut: true };
}

export interface FirstHit { readonly body: string; readonly face: number; readonly at: Vec3; readonly distance: number }

/** What each ray meets first, over all of `bodies`; null where it meets none of them. */
export function firstHits(rp: Scene["replayer"], bodies: readonly WorldBody[], rays: readonly { readonly from: Vec3; readonly way: Vec3 }[]): (FirstHit | null)[] {
  const out: (FirstHit | null)[] = rays.map(() => null);
  const put = (k: number, hit: FirstHit) => { if (!out[k] || hit.distance < out[k]!.distance) out[k] = hit; };
  for (const b of bodies) {
    const box = rp.measure(b.body).bbox, near = rays.flatMap((r, k) => (meetsBox(r.from, r.way, box) === null ? [] : [k]));
    if (!near.length) continue;
    if (isMeshBody(b.body)) {
      for (const k of near) { const c = throughMesh(b.body, rays[k]!.from, rays[k]!.way)[0]; if (c) put(k, { body: b.name, face: c.face, at: c.at, distance: c.distance }); }
      continue;
    }
    rp.ask({ op: "rays", body: b.body, rays: near.map((k) => rays[k]!), least: 0 }).forEach((h, i) => { if (h) put(near[i]!, { body: b.name, face: h.face, at: h.at, distance: h.distance }); });
  }
  return out;
}
