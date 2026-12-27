// view.pick (docs/plans/2026-12-18-agent-views.md, steps V3 and V4; upstream crates/engine/src/cmd/view_pick.rs and the
// app's pixels form at b01cd951): what a pixel of a picture, or a ray in the world, meets first, in the tab and headless
// alike. It answers every kind at once: the body and its face, and the edge or corner the pixel lies on (within 4 and
// 8 px) or the ray passes within the pick slack of (2% of half the bounds' diagonal). It meets the display meshes, so a
// point is as exact as they are; upstream meets the exact geometry.

import type { PickHit } from "../mcp/view.js";
import type { DisplayTessellation, Vec3 } from "../kernel/types.js";
import type { BodyView } from "../runtime/protocol.js";
import { hiddenBehind } from "./cover.js";
import type { Sel } from "./sel.js";
import type { Ray, Screen } from "./project.js";
import { cutAway } from "./section.js";
import { boundsRadius, type Bounds, type ViewScene } from "./scene.js";

const EDGE_PX = 4;
const VERTEX_PX = 8;

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const along = (r: Ray, t: number): Vec3 => [r.origin[0] + r.dir[0] * t, r.origin[1] + r.dir[1] * t, r.origin[2] + r.dir[2] * t];
/** Plain numbers, -0 as 0. */
const clean = (v: Vec3): Vec3 => [v[0] + 0, v[1] + 0, v[2] + 0];

/** The face a triangle of the mesh belongs to, or -1. */
export function faceOfTriangle(mesh: DisplayTessellation, tri: number): number {
  const at = tri * 3;
  for (let k = 0; k < mesh.faces.length; k++) {
    const f = mesh.faces[k]!;
    if (at >= f.start && at < f.start + f.count) return k;
  }
  return -1;
}

/** Where `r` first meets the mesh, either side of a triangle: its distance along the ray, the triangle and its normal.
 *  `within`: only the triangles of that stretch of its indices (a face). */
export function rayMesh(r: Ray, mesh: Pick<DisplayTessellation, "positions" | "indices">, within: { readonly start: number; readonly count: number } = { start: 0, count: mesh.indices.length }): { t: number; tri: number; normal: Vec3 } | null {
  const P = mesh.positions, I = mesh.indices;
  const at = (i: number): Vec3 => [P[3 * i]!, P[3 * i + 1]!, P[3 * i + 2]!];
  let best: { t: number; tri: number; normal: Vec3 } | null = null;
  for (let k = within.start; k + 2 < within.start + within.count; k += 3) {
    const a = at(I[k]!), b = at(I[k + 1]!), c = at(I[k + 2]!);
    const e1 = sub(b, a), e2 = sub(c, a);
    const p = cross(r.dir, e2);
    const det = dot(e1, p);
    if (Math.abs(det) < 1e-14) continue;
    const s = sub(r.origin, a);
    const u = dot(s, p) / det;
    if (u < 0 || u > 1) continue;
    const q = cross(s, e1);
    const v = dot(r.dir, q) / det;
    if (v < 0 || u + v > 1) continue;
    const t = dot(e2, q) / det;
    if (t < 0 || (best && t >= best.t)) continue;
    const n = cross(e1, e2), len = Math.hypot(n[0], n[1], n[2]) || 1;
    best = { t, tri: k / 3, normal: [n[0] / len, n[1] / len, n[2] / len] };
  }
  return best;
}

/** The point of the segment a–b nearest the line of `r`. */
function segmentClosest(r: Ray, a: Vec3, b: Vec3): Vec3 {
  const u = sub(b, a), w = sub(a, r.origin), d = r.dir;
  const dd = dot(d, d), du = dot(d, u), uu = dot(u, u);
  const den = dd * uu - du * du;
  if (!(Number.isFinite(den) && den > 1e-12 * dd * uu)) return a;
  const s = (du * dot(d, w) - dd * dot(u, w)) / den;
  if (!Number.isFinite(s)) return a;
  const t = Math.max(0, Math.min(1, s));
  return [a[0] + u[0] * t, a[1] + u[1] * t, a[2] + u[2] * t];
}

/** How far `p` is from the line of `r`. */
function rayDistance(r: Ray, p: Vec3): number {
  const w = sub(p, r.origin);
  const t = Math.max(0, dot(w, r.dir));
  return Math.hypot(w[0] - r.dir[0] * t, w[1] - r.dir[1] * t, w[2] - r.dir[2] * t);
}

const segDist2 = (p: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }) => {
  const abx = b.x - a.x, aby = b.y - a.y, l2 = abx * abx + aby * aby;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * abx + (p.y - a.y) * aby) / l2)) : 0;
  return Math.hypot(a.x + abx * t - p.x, a.y + aby * t - p.y);
};

/** What `ray` meets first among the shown bodies, of a scene already cut by its section (section.ts sectionedScene). `at` (a picture's screen and the pixel the ray came through) gives
 *  the edge and corner tolerances in pixels; without it they are the pick slack in mm. `bounds`: what is drawn, for the
 *  slack. */
export function pickRay(ray: Ray, s: ViewScene, bounds: Bounds | null, at: { screen: Screen; x: number; y: number } | null = null): PickHit | null {
  const snap = s.snapshot;
  if (!snap) return null;
  const n = Math.hypot(ray.dir[0], ray.dir[1], ray.dir[2]);
  const r: Ray = { origin: ray.origin, dir: [ray.dir[0] / n, ray.dir[1] / n, ray.dir[2] / n] };
  const slack = 0.02 * boundsRadius(bounds);
  const bodies = snap.bodies.filter((b) => !s.hiddenBodies.has(b.name));
  let face: { body: string; index: number; point: Vec3; normal: Vec3; depth: number; cap?: number } | null = null;
  let hides: (p: Vec3) => boolean = () => false;
  for (const b of bodies) {
    // Where a section closes the body, the cut face hides what is behind it as a face does.
    for (const cap of s.section?.bodies.get(b)?.caps ?? []) {
      const hit = rayMesh(r, cap);
      if (!hit || (face && hit.t >= face.depth)) continue;
      const normal = dot(cap.normal, r.dir) > 0 ? ([-cap.normal[0], -cap.normal[1], -cap.normal[2]] as Vec3) : cap.normal, point = along(r, hit.t);
      face = { body: b.name, index: -1, point, normal, depth: hit.t, cap: cap.plane };
      hides = hiddenBehind(r, hit.t, { origin: point, normal: cap.normal }, slack);
    }
    const mesh = s.meshes.get(b.meshId);
    if (!mesh || mesh.indices.length === 0) continue;
    const hit = rayMesh(r, mesh);
    if (hit && (!face || hit.t < face.depth)) {
      const nn = dot(hit.normal, r.dir) > 0 ? ([-hit.normal[0], -hit.normal[1], -hit.normal[2]] as Vec3) : hit.normal;
      const index = faceOfTriangle(mesh, hit.tri);
      face = { body: b.name, index, point: along(r, hit.t), normal: nn, depth: hit.t };
      hides = hiddenBehind(r, hit.t, b.faces[index]?.flat, slack);
    }
  }
  const depthOf = (p: Vec3) => dot(sub(p, r.origin), r.dir);
  const near = (px: number) => (at ? px : slack);
  let vertex: { body: string; index: number; d: number; point: Vec3 } | null = null;
  let edge: { body: string; index: number; d: number; point: Vec3 } | null = null;
  for (const b of bodies) {
    (b.vertices ?? []).forEach((v, k) => {
      if (cutAway(s, v.point)) return;
      let d: number;
      if (at) {
        const q = at.screen.toPixel(v.point);
        d = q ? Math.hypot(q.x - at.x, q.y - at.y) : Infinity;
      } else d = rayDistance(r, v.point);
      if (d <= near(VERTEX_PX) && (!vertex || d < vertex.d) && !hides(v.point)) vertex = { body: b.name, index: k, d, point: v.point };
    });
    const mesh = s.meshes.get(b.meshId);
    if (!mesh) continue;
    mesh.edges.forEach((e, k) => {
      for (let i = e.start; i + 1 < e.start + e.count; i += 2) {
        const a: Vec3 = [mesh.lines[3 * i]!, mesh.lines[3 * i + 1]!, mesh.lines[3 * i + 2]!];
        const c: Vec3 = [mesh.lines[3 * i + 3]!, mesh.lines[3 * i + 4]!, mesh.lines[3 * i + 5]!];
        const p = segmentClosest(r, a, c);
        let d: number;
        if (at) {
          const sa = at.screen.toPixel(a), sc = at.screen.toPixel(c);
          if (!sa || !sc) continue;
          d = segDist2({ x: at.x, y: at.y }, sa, sc);
        } else d = rayDistance(r, p);
        if (d <= near(EDGE_PX) && (!edge || d < edge.d) && !hides(p)) edge = { body: b.name, index: k, d, point: p };
      }
    });
  }
  const refOf = (body: string, kind: "faces" | "edges" | "vertices", index: number) => snap.bodies.find((b) => b.name === body)?.[kind]?.[index]?.ref ?? null;
  const v = vertex as { body: string; index: number; point: Vec3 } | null;
  const e = edge as { body: string; index: number; point: Vec3 } | null;
  const body = face?.body ?? v?.body ?? e?.body;
  if (body === undefined) return null;
  // An edge or corner of another body than the face's, in front of it, is what the pick meets.
  const onBody = (x: { body: string } | null) => x !== null && x.body === body;
  const point = onBody(v) ? v!.point : onBody(e) ? e!.point : face!.point;
  return {
    body,
    face: face?.body === body && face.cap === undefined ? face.index : null,
    ...(face?.body !== body ? {} : face.cap === undefined ? { face_ref: refOf(body, "faces", face.index) } : { section_cap: true as const, section_plane: face.cap }),
    ...(onBody(e) ? { edge: e!.index, edge_ref: refOf(body, "edges", e!.index) } : {}),
    ...(onBody(v) ? { vertex: v!.index, vertex_ref: refOf(body, "vertices", v!.index) } : {}),
    point: clean(point),
    ...(face?.body === body ? { normal: clean(face.normal) } : {}),
    depth: depthOf(point),
  };
}

/** The most things of one kind pickThrough lists. */
const MAX_PER_KIND = 20;

/** The bodies a scene draws. */
export const shownBodies = (s: ViewScene): readonly BodyView[] => (s.snapshot?.bodies ?? []).filter((b) => !s.hiddenBodies.has(b.name));

/** Everything `ray` passes, for the thing pickRay cannot reach because something lies over it (Select Other,
 *  src/ui/viewport/selectOther.ts, whose order this is): the bodies nearest first, hidden ones too, each with its corners
 *  and edges in reach of the ray, nearest it first, its faces along it, the far side included, and itself. Of a scene cut by
 *  its section (section.ts sectionedScene), only what the section leaves. `shown`: the bodies drawn, whose cut faces hide
 *  what lies behind them; a picture can leave out some that the design shows. */
export function pickThrough(ray: Ray, s: ViewScene, bounds: Bounds | null, at: { screen: Screen; x: number; y: number } | null = null, shown: readonly BodyView[] = shownBodies(s)): Sel[] {
  const n = Math.hypot(ray.dir[0], ray.dir[1], ray.dir[2]);
  const r: Ray = { origin: ray.origin, dir: [ray.dir[0] / n, ray.dir[1] / n, ray.dir[2] / n] };
  const slack = 0.02 * boundsRadius(bounds);
  const depthOf = (p: Vec3) => dot(sub(p, r.origin), r.dir);
  // Where a section's cut face closes a shown body, no face behind it is listed (src/ui/viewport/selectOther.ts).
  const capAlong = (b: BodyView): number => Math.min(Infinity, ...(s.section?.bodies.get(b)?.caps ?? []).flatMap((c) => rayMesh(r, c)?.t ?? []));
  const cover = Math.min(Infinity, ...shown.map(capAlong));
  const bodies: { depth: number; items: Sel[] }[] = [];
  for (const b of s.snapshot?.bodies ?? []) {
    const mesh = s.meshes.get(b.meshId);
    if (!mesh) continue;
    const own = capAlong(b), cut = own < Infinity && own <= cover;
    const faces = mesh.faces.flatMap((f, index) => (f.count >= 3 ? [{ index, t: rayMesh(r, mesh, f)?.t ?? Infinity }] : [])).filter((f) => f.t < Infinity && f.t <= cover).sort((a, c) => a.t - c.t);
    const corners = (b.vertices ?? []).flatMap((v, index) => {
      if (cutAway(s, v.point)) return [];
      const q = at?.screen.toPixel(v.point), d = !at ? rayDistance(r, v.point) : q ? Math.hypot(q.x - at.x, q.y - at.y) : Infinity;
      return d <= (at ? VERTEX_PX : slack) ? [{ index, d, t: depthOf(v.point) }] : [];
    });
    const edges = mesh.edges.flatMap((e, index) => {
      let best: { index: number; d: number; t: number } | null = null;
      for (let i = e.start; i + 1 < e.start + e.count; i += 2) {
        const a: Vec3 = [mesh.lines[3 * i]!, mesh.lines[3 * i + 1]!, mesh.lines[3 * i + 2]!], c: Vec3 = [mesh.lines[3 * i + 3]!, mesh.lines[3 * i + 4]!, mesh.lines[3 * i + 5]!];
        const p = segmentClosest(r, a, c), sa = at?.screen.toPixel(a), sc = at?.screen.toPixel(c);
        const d = !at ? rayDistance(r, p) : sa && sc ? segDist2({ x: at.x, y: at.y }, sa, sc) : Infinity;
        if (d <= (at ? EDGE_PX : slack) && (!best || d < best.d)) best = { index, d, t: depthOf(p) };
      }
      return best ? [best] : [];
    });
    if (!faces.length && !cut && !corners.length && !edges.length) continue;
    const named = (kind: "vertex" | "edge" | "face", list: readonly { readonly index: number }[]): Sel[] => list.slice(0, MAX_PER_KIND).map(({ index }) => ({ kind, body: b.name, index }));
    const near = (a: { d: number }, c: { d: number }) => a.d - c.d;
    bodies.push({
      depth: Math.min(...faces.slice(0, 1).map((f) => f.t), cut ? own : Infinity, ...corners.map((v) => v.t), ...edges.map((e) => e.t)),
      items: [...named("vertex", corners.sort(near)), ...named("edge", edges.sort(near)), ...named("face", faces), ...(faces.length || cut ? [{ kind: "body" as const, body: b.name }] : [])],
    });
  }
  // A component's body stands once at each of its places, and is one thing: listed where the ray meets it first.
  const seen = new Set<string>();
  return bodies.sort((a, b) => a.depth - b.depth).flatMap((b) => b.items.filter((x) => {
    const key = `${x.kind} ${"index" in x ? x.index : ""} ${"body" in x ? x.body : ""}`;
    return !seen.has(key) && seen.add(key);
  }));
}
