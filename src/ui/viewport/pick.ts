// Viewport picking, ported in order from ui-egui viewport.rs:1237-1463: edges within 6 px (only those not hidden behind
// the nearest face, slack 0.02 · scene radius; in Wireframe nothing hides them, viewport.rs:4124), then faces by ray
// depth, then origin and construction planes, nearest first (a face beats a plane at the same depth). While a dialog waits
// for a plane the planes are drawn through the model, and one the nearest face hides is picked through it (upstream #5431).

import * as THREE from "three";
import type { DisplayTessellation } from "../../kernel/types";
import type { BodyView } from "../../runtime/protocol";
import { rayPlane, type DrawnPlane } from "../../view/planes";
import type { PlaneName, Sel } from "../store";
import type { V3 } from "./camera";
import { rayAt, toScreen, view } from "./view";
import { dot } from "../../geom/vec3";

const EDGE_PX = 6;
/** How near (px) a click must land to a body's corner to pick it. */
const VERTEX_PX = 8;

/** Raycast meshes by the mesh data they were built from: mesh ids restart with a new runtime, the data does not. They
 *  are never drawn, so they hold no GPU memory and go with their mesh. */
const pickMeshes = new WeakMap<DisplayTessellation, THREE.Mesh>();

export function meshFor(mesh: DisplayTessellation): THREE.Mesh {
  let m = pickMeshes.get(mesh);
  if (!m) {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(mesh.positions, 3));
    g.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
    g.computeBoundingSphere();
    g.computeBoundingBox();
    m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
    pickMeshes.set(mesh, m);
  }
  return m;
}

/** The face whose index range holds triangle `tri` (ranges are in index-buffer units, three per triangle). */
export function faceOfTriangle(mesh: DisplayTessellation, tri: number): number {
  const at = tri * 3;
  for (let k = 0; k < mesh.faces.length; k++) {
    const f = mesh.faces[k]!;
    if (at >= f.start && at < f.start + f.count) return k;
  }
  return -1;
}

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
  /** The construction planes shown, sized for the camera. */
  readonly planes?: readonly DrawnPlane[];
  /** Side of the origin plane squares; 0 when the origin is hidden. */
  readonly planeSize: number;
  /** Only these kinds may be picked (a dialog's active input; ui-egui viewport.rs:1722-1727). */
  readonly accept: ReadonlySet<Sel["kind"]>;
  /** Planes drawn and picked through bodies (a dialog waits for a plane). */
  readonly planesXray: boolean;
  /** The Wireframe style draws no faces, so no face hides a corner or an edge (they are still picked themselves). */
  readonly wireframe?: boolean;
}

export interface Pick {
  readonly sel: Sel;
  readonly point: THREE.Vector3;
  /** The further place of its component the face, edge or corner was picked in (BodyView.placement), which `sel` does not say;
   *  absent in the first. */
  readonly placement?: number;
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
  const raycaster = new THREE.Raycaster(ray.origin, ray.direction);
  // Nearest face.
  let face: { body: string; index: number; distance: number; point: THREE.Vector3; placement: number | undefined } | null = null;
  for (const b of input.bodies) {
    if (input.hidden.has(b.name)) continue;
    const mesh = input.meshes.get(b.meshId);
    if (!mesh || mesh.indices.length === 0) continue;
    const hit = raycaster.intersectObject(meshFor(mesh), false)[0];
    if (hit && hit.faceIndex != null && (!face || hit.distance < face.distance)) {
      face = { body: b.name, index: faceOfTriangle(mesh, hit.faceIndex), distance: hit.distance, point: hit.point, placement: b.placement };
    }
  }
  const slack = 0.02 * view.pickRadius;
  // Corners in screen space, hidden ones excluded (Project's model vertices: sketch_tools.rs ModelRef picks them first).
  if (input.accept.has("vertex")) {
    let best: Item | null = null;
    for (const b of input.bodies) {
      if (input.hidden.has(b.name)) continue;
      (b.vertices ?? []).forEach((v, k) => {
        const s = toScreen(v.point);
        if (!s) return;
        const px = Math.hypot(s.x - x, s.y - y);
        if (px > VERTEX_PX || (best && px >= best.px)) return;
        const world = new THREE.Vector3(...v.point);
        const depth = world.clone().sub(ray.origin).dot(ray.direction);
        if (face && !input.wireframe && depth > face.distance + slack) return;
        best = { body: b, index: k, px, point: world };
      });
    }
    if (best) {
      return pickOf("vertex", best);
    }
  }
  // Edges in screen space, hidden ones excluded.
  if (input.accept.has("edge")) {
    let best: Item | null = null;
    const p = new THREE.Vector2(x, y);
    for (const b of input.bodies) {
      if (input.hidden.has(b.name)) continue;
      const mesh = input.meshes.get(b.meshId);
      if (!mesh) continue;
      mesh.edges.forEach((e, k) => {
        for (let i = e.start; i + 1 < e.start + e.count; i += 2) {
          const a = [mesh.lines[3 * i]!, mesh.lines[3 * i + 1]!, mesh.lines[3 * i + 2]!] as const;
          const c = [mesh.lines[3 * i + 3]!, mesh.lines[3 * i + 4]!, mesh.lines[3 * i + 5]!] as const;
          // A segment with an end behind a perspective eye is skipped, as upstream's (its projection would mirror).
          const sa = toScreen(a), sc = toScreen(c);
          if (!sa || !sc) continue;
          const dist = segDist(p, new THREE.Vector2(sa.x, sa.y), new THREE.Vector2(sc.x, sc.y));
          if (dist > EDGE_PX || (best && dist >= best.px)) continue;
          // The edge's point under the cursor: nearest the pick ray (viewport.rs ray_segment_closest), not one at the
          // screen fraction, which perspective puts at the wrong depth.
          const world = new THREE.Vector3(...raySegmentClosest(ray.origin, ray.direction, a, c));
          const depth = world.clone().sub(ray.origin).dot(ray.direction);
          if (face && !input.wireframe && depth > face.distance + slack) continue;
          best = { body: b, index: k, px: dist, point: world };
        }
      });
    }
    if (best) {
      return pickOf("edge", best);
    }
  }
  const originPlane = input.planeSize > 0 && input.accept.has("plane") ? pickPlane(raycaster, input.planeSize) : null;
  const built = input.accept.has("cplane") ? pickConstructionPlane(ray, input.planes ?? []) : null;
  const plane = built && (!originPlane || built.point.distanceTo(ray.origin) < originPlane.point.distanceTo(ray.origin)) ? built : originPlane;
  const depth = plane ? raycaster.ray.origin.distanceTo(plane.point) : Infinity;
  const through = plane !== null && input.planesXray && face !== null && depth > face.distance + slack;
  if (face && !through && face.distance <= depth + slack) {
    if (input.accept.has("face")) return { sel: { kind: "face", body: face.body, index: face.index }, point: face.point, ...(face.placement !== undefined ? { placement: face.placement } : {}) };
    if (input.accept.has("body")) return { sel: { kind: "body", body: face.body }, point: face.point };
  }
  return plane;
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

function pickPlane(raycaster: THREE.Raycaster, size: number): Pick | null {
  let best: Pick | null = null;
  let bestD = Infinity;
  for (const name of ["XY", "XZ", "YZ"] as PlaneName[]) {
    const [a, b, c, d] = planeCorners(name, size);
    const hit = raycaster.ray.intersectTriangle(a!, b!, c!, false, new THREE.Vector3()) ?? raycaster.ray.intersectTriangle(a!, c!, d!, false, new THREE.Vector3());
    if (!hit) continue;
    const dist = hit.distanceTo(raycaster.ray.origin);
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

function segDist(p: THREE.Vector2, a: THREE.Vector2, b: THREE.Vector2): number {
  const ab = b.clone().sub(a);
  const len2 = ab.lengthSq();
  const t = len2 > 0 ? Math.max(0, Math.min(1, p.clone().sub(a).dot(ab) / len2)) : 0;
  return a.clone().addScaledVector(ab, t).distanceTo(p);
}
