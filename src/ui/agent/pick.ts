// view.pick in the tab (docs/plans/2026-12-18-agent-views.md, step V3; upstream crates/engine/src/cmd/view_pick.rs and
// the app's pixels form at b01cd951): what a pixel of a picture, or a ray in the world, meets first. The viewport's
// own pick (viewport/pick.ts pickAt) follows the user's camera and a dialog's filters; this one takes any camera, and
// answers every kind at once: the body and its face, and the edge or corner the pixel lies on (within 4 and 8 px) or
// the ray passes within the pick slack of. It meets the display meshes, so a point is as exact as they are; upstream
// meets the exact geometry.

import * as THREE from "three";
import type { PickHit } from "../../mcp/view.js";
import { faceOfTriangle, meshFor, raySegmentClosest } from "../viewport/pick.js";
import { boundsRadius, view } from "../viewport/view.js";
import { useStore } from "../store.js";

type Store = ReturnType<typeof useStore.getState>;
type V3 = readonly [number, number, number];

const EDGE_PX = 4;
const VERTEX_PX = 8;

/** A picture's projection: world point → its pixel (null behind a perspective eye), and the ray through a pixel. */
export interface Screen {
  readonly toPixel: (p: V3) => { x: number; y: number } | null;
  readonly rayAt: (x: number, y: number) => THREE.Ray;
}

/** The projection of a picture `width` × `height` drawn with `cam`. */
export function screenOf(cam: THREE.Camera, width: number, height: number): Screen {
  return {
    toPixel(p) {
      if (cam instanceof THREE.PerspectiveCamera && new THREE.Vector3(...p).applyMatrix4(cam.matrixWorldInverse).z >= -1e-12) return null;
      const v = new THREE.Vector3(...p).project(cam);
      return { x: ((v.x + 1) / 2) * width, y: ((1 - v.y) / 2) * height };
    },
    rayAt(x, y) {
      const rc = new THREE.Raycaster();
      rc.setFromCamera(new THREE.Vector2((x / width) * 2 - 1, -(y / height) * 2 + 1), cam);
      return rc.ray.clone();
    },
  };
}

const segDist = (p: THREE.Vector2, a: THREE.Vector2, b: THREE.Vector2) => {
  const ab = b.clone().sub(a);
  const t = ab.lengthSq() > 0 ? Math.max(0, Math.min(1, p.clone().sub(a).dot(ab) / ab.lengthSq())) : 0;
  return p.distanceTo(a.clone().addScaledVector(ab, t));
};

/** Plain numbers, -0 as 0. */
const v3 = (v: THREE.Vector3): [number, number, number] => [v.x + 0, v.y + 0, v.z + 0];

/** What `ray` meets first among the shown bodies; `pixel` (with `screen`) is where it came from, for the edge and
 *  corner tolerances in pixels, else they are the pick slack in mm. */
export function pickRay(ray: THREE.Ray, s: Store = useStore.getState(), at: { screen: Screen; x: number; y: number } | null = null): PickHit | null {
  const snap = s.snapshot;
  if (!snap) return null;
  const dir = ray.direction.clone().normalize();
  const raycaster = new THREE.Raycaster(ray.origin, dir);
  const slack = 0.02 * boundsRadius(view.bounds);
  const bodies = snap.bodies.filter((b) => !s.hiddenBodies.has(b.name));
  let face: { body: string; index: number; point: THREE.Vector3; normal: THREE.Vector3; depth: number } | null = null;
  for (const b of bodies) {
    const mesh = s.meshes.get(b.meshId);
    if (!mesh || mesh.indices.length === 0) continue;
    const hit = raycaster.intersectObject(meshFor(mesh), false)[0];
    if (hit && hit.faceIndex != null && hit.face && (!face || hit.distance < face.depth)) {
      const n = hit.face.normal.clone();
      if (n.dot(dir) > 0) n.negate();
      face = { body: b.name, index: faceOfTriangle(mesh, hit.faceIndex), point: hit.point.clone(), normal: n, depth: hit.distance };
    }
  }
  const depthOf = (p: THREE.Vector3) => p.clone().sub(ray.origin).dot(dir);
  const covered = (p: THREE.Vector3) => face !== null && depthOf(p) > face.depth + slack;
  // How far a world point is from the pick: pixels from the pixel, or mm from the ray.
  const away = (p: V3): number => {
    if (at) {
      const q = at.screen.toPixel(p);
      return q ? Math.hypot(q.x - at.x, q.y - at.y) : Infinity;
    }
    return ray.distanceToPoint(new THREE.Vector3(...p));
  };
  const near = (px: number) => (at ? px : slack);
  let vertex: { body: string; index: number; d: number; point: THREE.Vector3 } | null = null;
  let edge: { body: string; index: number; d: number; point: THREE.Vector3 } | null = null;
  for (const b of bodies) {
    (b.vertices ?? []).forEach((v, k) => {
      const d = away(v.point);
      const p = new THREE.Vector3(...v.point);
      if (d <= near(VERTEX_PX) && (!vertex || d < vertex.d) && !covered(p)) vertex = { body: b.name, index: k, d, point: p };
    });
    const mesh = s.meshes.get(b.meshId);
    if (!mesh) continue;
    mesh.edges.forEach((e, k) => {
      for (let i = e.start; i + 1 < e.start + e.count; i += 2) {
        const a: V3 = [mesh.lines[3 * i]!, mesh.lines[3 * i + 1]!, mesh.lines[3 * i + 2]!];
        const c: V3 = [mesh.lines[3 * i + 3]!, mesh.lines[3 * i + 4]!, mesh.lines[3 * i + 5]!];
        const p = new THREE.Vector3(...raySegmentClosest(ray.origin, dir, a, c));
        let d: number;
        if (at) {
          const sa = at.screen.toPixel(a), sc = at.screen.toPixel(c);
          if (!sa || !sc) continue;
          d = segDist(new THREE.Vector2(at.x, at.y), new THREE.Vector2(sa.x, sa.y), new THREE.Vector2(sc.x, sc.y));
        } else d = ray.distanceToPoint(p);
        if (d <= near(EDGE_PX) && (!edge || d < edge.d) && !covered(p)) edge = { body: b.name, index: k, d, point: p };
      }
    });
  }
  const refOf = (body: string, kind: "faces" | "edges" | "vertices", index: number) => snap.bodies.find((b) => b.name === body)?.[kind]?.[index]?.ref ?? null;
  const v = vertex as { body: string; index: number; point: THREE.Vector3 } | null;
  const e = edge as { body: string; index: number; point: THREE.Vector3 } | null;
  const body = face?.body ?? v?.body ?? e?.body;
  if (body === undefined) return null;
  // An edge or corner of another body than the face's, in front of it, is what the pick meets.
  const onBody = (x: { body: string } | null) => x !== null && x.body === body;
  const point = onBody(v) ? v!.point : onBody(e) ? e!.point : face!.point;
  return {
    body,
    face: face?.body === body ? face.index : null,
    ...(face?.body === body ? { face_ref: refOf(body, "faces", face.index) } : {}),
    ...(onBody(e) ? { edge: e!.index, edge_ref: refOf(body, "edges", e!.index) } : {}),
    ...(onBody(v) ? { vertex: v!.index, vertex_ref: refOf(body, "vertices", v!.index) } : {}),
    point: v3(point),
    ...(face?.body === body ? { normal: v3(face.normal) } : {}),
    depth: depthOf(point),
  };
}
