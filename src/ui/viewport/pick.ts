// Viewport picking, ported in order from ui-egui viewport.rs:1237-1463: edges within 6 px (only those not hidden behind
// the nearest face: src/view/cover.ts, slack 0.02 · scene radius; in Wireframe nothing hides them, viewport.rs:4124),
// then faces by ray depth, then origin and construction planes, nearest first (a face beats a plane at the same depth). While a dialog waits
// for a plane the planes are drawn through the model, and one the nearest face hides is picked through it (upstream #5431).
// Construction points are picked before edges and through the model, as they are drawn, construction axes after edges
// (viewport.rs at 0b976da3).

import * as THREE from "three";
import type { DisplayTessellation, Vec3 } from "../../kernel/types";
import type { BodyView, PickRef } from "../../runtime/protocol";
import { hiddenBehind } from "../../view/cover";
import type { Segment } from "../../view/datums";
import { rayMesh } from "../../view/pick";
import { rayPlane, type DrawnPlane } from "../../view/planes";
import { cutAway, type DrawnSection } from "../../view/section";
import type { PlaneName, Sel } from "../store";
import type { V3 } from "./camera";
import { edgesNear, rayFace } from "./pickMesh";
import { inFront, pixelReach, rayAt, toScreen, view } from "./view";
import { dot } from "../../geom/vec3";

const EDGE_PX = 6;
/** How near (px) a click must land to a body's corner to pick it. */
const VERTEX_PX = 8;
/** How near (px) to a construction axis, and to a construction point. */
const AXIS_PX = 5;
const POINT_PX = 8;

/** A face's outward normal when it is flat (every vertex normal of its triangles the same, within 1e-4), else null:
 *  where Insert Canvas draws the image on a face before the core places it there (sketchplane.ts faceFrame). */
export function flatFaceNormal(mesh: DisplayTessellation, face: number): V3 | null {
  const f = mesh.faces[face];
  if (!f || f.count < 3) return null;
  const at = (i: number): V3 => [mesh.normals[3 * i]!, mesh.normals[3 * i + 1]!, mesh.normals[3 * i + 2]!];
  const n = at(mesh.indices[f.start]!);
  for (let k = f.start; k < f.start + f.count; k++) {
    const m = at(mesh.indices[k]!);
    if (Math.abs(m[0] - n[0]) > 1e-4 || Math.abs(m[1] - n[1]) > 1e-4 || Math.abs(m[2] - n[2]) > 1e-4) return null;
  }
  const len = Math.hypot(...n);
  return len > 1e-9 ? [n[0] / len, n[1] / len, n[2] / len] : null;
}

/** Origin plane squares: the positive quadrant, side `size` (selection.rs:117-129). */
export function planeCorners(name: PlaneName, size: number): THREE.Vector3[] {
  const s = size;
  switch (name) {
    case "XY": return [new THREE.Vector3(0, 0, 0), new THREE.Vector3(s, 0, 0), new THREE.Vector3(s, s, 0), new THREE.Vector3(0, s, 0)];
    case "XZ": return [new THREE.Vector3(0, 0, 0), new THREE.Vector3(s, 0, 0), new THREE.Vector3(s, 0, s), new THREE.Vector3(0, 0, s)];
    case "YZ": return [new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, s, 0), new THREE.Vector3(0, s, s), new THREE.Vector3(0, 0, s)];
  }
}

export interface PickInput {
  readonly bodies: readonly BodyView[];
  readonly meshes: ReadonlyMap<string, DisplayTessellation>;
  readonly hidden: ReadonlySet<string>;
  /** The Section Analysis the bodies are cut by: `meshes` then holds them cut (section/shown.ts). */
  readonly section?: DrawnSection | undefined;
  /** The construction planes shown, sized for the camera. */
  readonly planes?: readonly DrawnPlane[];
  /** The construction axes shown, from end to end as drawn, and the points. */
  readonly axes?: readonly { readonly id: string; readonly ends: Segment }[];
  readonly points?: readonly { readonly id: string; readonly at: V3 }[];
  /** Side of the origin plane squares; 0 when the origin is hidden. */
  readonly planeSize: number;
  /** Only these kinds may be picked (a dialog's active input; ui-egui viewport.rs:1722-1727). */
  readonly accept: ReadonlySet<Sel["kind"]>;
  /** Planes drawn and picked through bodies (a dialog waits for a plane). */
  readonly planesXray: boolean;
  /** Axes drawn and picked through bodies (a dialog waits for one). */
  readonly axesXray?: boolean;
  /** Whether a face or an edge may be picked, where a dialog takes some only; one it may not is passed over. */
  readonly takes?: (body: BodyView, kind: "face" | "edge", index: number) => boolean;
  /** The Wireframe style draws no faces, so no face hides a corner or an edge (they are still picked themselves). */
  readonly wireframe?: boolean;
}

/** What a click with no dialog open selects. A body is what a section's cut face picks: anywhere else its face or edge
 *  comes first. In an open sketch a cut face is not picked, as it lies under the whole sketch where its Slice cuts. */
export const selects = (sketching: boolean): readonly Sel["kind"][] => ["edge", "face", ...(sketching ? [] : (["body"] as const)), "plane", "cplane", "caxis", "cpoint"];

export interface Pick {
  readonly sel: Sel;
  readonly point: THREE.Vector3;
  /** The further place of its component the body, face, edge or corner was picked in (BodyView.placement), which `sel` does not say;
   *  absent in the first. */
  readonly placement?: number;
}

/** The face that closes a section's cut, nearest along a ray. */
interface CapHit {
  readonly body: BodyView;
  readonly plane: number;
  readonly normal: Vec3;
  readonly distance: number;
}

function nearestCap(origin: Vec3, dir: Vec3, input: PickInput): CapHit | null {
  let best: CapHit | null = null;
  if (input.section)
    for (const b of input.bodies)
      for (const cap of input.hidden.has(b.name) ? [] : (input.section.bodies.get(b)?.caps ?? [])) {
        const hit = rayMesh({ origin, dir }, cap);
        if (hit && (!best || hit.t < best.distance)) best = { body: b, plane: cap.plane, normal: cap.normal, distance: hit.t };
      }
  return best;
}

/** The section plane whose cut face is under the pointer with nothing before it, by its id, or null. */
export function sectionPlaneAt(x: number, y: number, input: PickInput): number | null {
  const ray = rayAt(x, y), cap = nearestCap(ray.origin.toArray() as Vec3, ray.direction.toArray() as Vec3, input);
  if (!cap) return null;
  const face = pickAt(x, y, { ...input, section: undefined, planeSize: 0, accept: new Set(["face"]) });
  return face && face.point.distanceTo(ray.origin) < cap.distance ? null : cap.plane;
}

/** A corner or an edge in reach of the pointer: `px` from it, `point` where it is under it. */
interface Item {
  readonly body: BodyView;
  readonly index: number;
  readonly px: number;
  readonly point: THREE.Vector3;
}

function pickOf(kind: "vertex" | "edge", { body, index, point }: Item): Pick {
  return { sel: { kind, body: body.name, index }, point, ...(body.placement !== undefined ? { placement: body.placement } : {}) };
}

export function pickAt(x: number, y: number, input: PickInput): Pick | null {
  const ray = rayAt(x, y);
  const from = ray.origin.toArray() as V3, along = ray.direction.toArray() as V3;
  // Nearest face.
  let face: { view: BodyView; body: string; index: number | null; distance: number; point: THREE.Vector3; placement: number | undefined; flat: PickRef["flat"] } | null = null;
  for (const b of input.bodies) {
    if (input.hidden.has(b.name)) continue;
    const mesh = input.meshes.get(b.meshId);
    if (!mesh || mesh.indices.length === 0) continue;
    const hit = rayFace(mesh, from, along, face?.distance);
    if (hit) face = { view: b, body: b.name, index: hit.face, distance: hit.distance, point: ray.at(hit.distance, new THREE.Vector3()), placement: b.placement, flat: b.faces[hit.face]?.flat };
  }
  // Where a section closes a body, the cut face hides what is behind it as a face does, and is no face of the body.
  const cap = nearestCap(from as Vec3, along as Vec3, input);
  if (cap && !(face && face.distance <= cap.distance)) {
    const point = ray.at(cap.distance, new THREE.Vector3());
    face = { view: cap.body, body: cap.body.name, index: null, distance: cap.distance, point, placement: cap.body.placement, flat: { origin: point.toArray() as Vec3, normal: cap.normal } };
  }
  const slack = 0.02 * view.pickRadius;
  const hides = face && !input.wireframe ? hiddenBehind({ origin: from, dir: along }, face.distance, face.flat, slack) : () => false;
  // Corners in screen space, hidden ones excluded (Project's model vertices: sketch_tools.rs ModelRef picks them first).
  if (input.accept.has("vertex")) {
    let best: Item | null = null;
    for (const b of input.bodies) {
      if (input.hidden.has(b.name)) continue;
      (b.vertices ?? []).forEach((v, k) => {
        const s = toScreen(v.point);
        if (!s || cutAway(input, v.point)) return;
        const px = Math.hypot(s.x - x, s.y - y);
        if (px > VERTEX_PX || (best && px >= best.px)) return;
        const world = new THREE.Vector3(...v.point);
        if (hides(v.point)) return;
        best = { body: b, index: k, px, point: world };
      });
    }
    if (best) {
      return pickOf("vertex", best);
    }
  }
  if (input.accept.has("cpoint")) {
    const best = nearest(input.points ?? [], POINT_PX, (p) => {
      const s = toScreen(p.at);
      return s && { px: Math.hypot(s.x - x, s.y - y), point: p.at };
    });
    if (best) return { sel: { kind: "cpoint", step: best.id }, point: new THREE.Vector3(...best.point) };
  }
  // Edges in screen space, hidden ones excluded.
  if (input.accept.has("edge")) {
    let best: Item | null = null;
    const reach = pixelReach(EDGE_PX);
    for (const b of input.bodies) {
      if (input.hidden.has(b.name)) continue;
      const mesh = input.meshes.get(b.meshId);
      if (!mesh) continue;
      for (const k of edgesNear(mesh, from, along, reach)) {
        const e = mesh.edges[k]!;
        if (input.takes && !input.takes(b, "edge", k)) continue;
        for (let i = e.start; i + 1 < e.start + e.count; i += 2) {
          const a = [mesh.lines[3 * i]!, mesh.lines[3 * i + 1]!, mesh.lines[3 * i + 2]!] as const;
          const c = [mesh.lines[3 * i + 3]!, mesh.lines[3 * i + 4]!, mesh.lines[3 * i + 5]!] as const;
          // A segment with an end behind a perspective eye is skipped, as upstream's (its projection would mirror).
          const sa = toScreen(a), sc = toScreen(c);
          if (!sa || !sc) continue;
          const dist = segDist(x, y, sa, sc);
          if (dist > EDGE_PX || (best && dist >= best.px)) continue;
          // The edge's point under the cursor: nearest the pick ray (viewport.rs ray_segment_closest), not one at the
          // screen fraction, which perspective puts at the wrong depth.
          const nearest = raySegmentClosest(ray.origin, ray.direction, a, c);
          if (hides(nearest)) continue;
          best = { body: b, index: k, px: dist, point: new THREE.Vector3(...nearest) };
        }
      }
    }
    if (best) {
      return pickOf("edge", best);
    }
  }
  if (input.accept.has("caxis")) {
    const best = nearest(input.axes ?? [], AXIS_PX, ({ ends }) => {
      // An axis runs through the whole model: close up, one of its ends is often behind a perspective eye.
      const seen = inFront(...ends);
      if (!seen) return null;
      const [a, b] = seen, sa = toScreen(a), sb = toScreen(b);
      const point = raySegmentClosest(ray.origin, ray.direction, a, b);
      return sa && sb && (input.axesXray || !hides(point)) ? { px: segDist(x, y, sa, sb), point } : null;
    });
    if (best) return { sel: { kind: "caxis", step: best.id }, point: new THREE.Vector3(...best.point) };
  }
  const originPlane = input.planeSize > 0 && input.accept.has("plane") ? pickPlane(ray, input.planeSize) : null;
  const built = input.accept.has("cplane") ? pickConstructionPlane(ray, input.planes ?? []) : null;
  const plane = built && (!originPlane || built.point.distanceTo(ray.origin) < originPlane.point.distanceTo(ray.origin)) ? built : originPlane;
  const depth = plane ? ray.origin.distanceTo(plane.point) : Infinity;
  const through = plane !== null && input.planesXray && face !== null && depth > face.distance + slack;
  if (face && !through && face.distance <= depth + slack) {
    // A cut face is picked as its body, never as a face; like a face the dialog does not take, it is then passed over.
    if (face.index === null && !input.accept.has("body") && !input.takes) return null;
    if (face.index !== null && input.accept.has("face") && (!input.takes || input.takes(face.view, "face", face.index))) return { sel: { kind: "face", body: face.body, index: face.index }, point: face.point, ...(face.placement !== undefined ? { placement: face.placement } : {}) };
    if (input.accept.has("body")) return { sel: { kind: "body", body: face.body }, point: face.point, ...(face.placement !== undefined ? { placement: face.placement } : {}) };
  }
  return plane;
}

/** The item nearest the pointer, within `reach` px of it. */
function nearest<T extends { readonly id: string }>(items: readonly T[], reach: number, near: (item: T) => { readonly px: number; readonly point: V3 } | null): { readonly id: string; readonly px: number; readonly point: V3 } | null {
  let best: { id: string; px: number; point: V3 } | null = null;
  for (const item of items) {
    const at = near(item);
    if (at && at.px <= reach && (!best || at.px < best.px)) best = { id: item.id, ...at };
  }
  return best;
}

/** The nearest construction plane the ray meets in its drawn rectangle. */
function pickConstructionPlane(ray: THREE.Ray, planes: readonly DrawnPlane[]): Pick | null {
  const line = { origin: ray.origin.toArray() as [number, number, number], dir: ray.direction.toArray() as [number, number, number] };
  let best: { step: string; t: number } | null = null;
  for (const p of planes) {
    const t = rayPlane(line, p);
    if (t !== null && (!best || t < best.t)) best = { step: p.id, t };
  }
  return best && { sel: { kind: "cplane", step: best.step }, point: ray.at(best.t, new THREE.Vector3()) };
}

function pickPlane(ray: THREE.Ray, size: number): Pick | null {
  let best: Pick | null = null;
  let bestD = Infinity;
  for (const name of ["XY", "XZ", "YZ"] as PlaneName[]) {
    const [a, b, c, d] = planeCorners(name, size);
    const hit = ray.intersectTriangle(a!, b!, c!, false, new THREE.Vector3()) ?? ray.intersectTriangle(a!, c!, d!, false, new THREE.Vector3());
    if (!hit) continue;
    const dist = hit.distanceTo(ray.origin);
    if (dist < bestD) (bestD = dist), (best = { sel: { kind: "plane", name }, point: hit });
  }
  return best;
}

/** The point of segment a–b nearest the line through `o` along `d` (viewport.rs ray_segment_closest): the line runs
 *  both ways, as upstream's, so an orthographic edge behind the ray's origin is still met. Parallel or degenerate: `a`. */
export function raySegmentClosest(o: THREE.Vector3, d: THREE.Vector3, a: V3, b: V3): V3 {
  const u: V3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const w: V3 = [a[0] - o.x, a[1] - o.y, a[2] - o.z];
  const dv: V3 = [d.x, d.y, d.z];
  const dd = dot(dv, dv), du = dot(dv, u), uu = dot(u, u);
  const den = dd * uu - du * du;
  if (!(Number.isFinite(den) && den > 1e-12 * dd * uu)) return a;
  const s = (du * dot(dv, w) - dd * dot(u, w)) / den;
  if (!Number.isFinite(s)) return a;
  const t = Math.max(0, Math.min(1, s));
  return [a[0] + u[0] * t, a[1] + u[1] * t, a[2] + u[2] * t];
}

/** Distance (px) from (x, y) to the segment a–b on screen. */
function segDist(x: number, y: number, a: { readonly x: number; readonly y: number }, b: { readonly x: number; readonly y: number }): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 > 0 ? Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / len2)) : 0;
  return Math.hypot(a.x + dx * t - x, a.y + dy * t - y);
}
