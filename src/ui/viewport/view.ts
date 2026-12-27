// The live three.js camera and canvas size, shared by the scene, picking and the HTML overlays (value boxes, labels).
// Kept outside React: every pointer move reads it.

import * as THREE from "three";
import { axes, back, dot, eye, fovOf, halfHeight, sub, type OrbitCamera, type V3 } from "./camera";
import { boundsRadius, type Bounds } from "../../view/scene";

const ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 1000);
const persp = new THREE.PerspectiveCamera(35, 1, 0.1, 1000);
// react-three-fiber must not resize their frustums: syncCamera does.
for (const c of [ortho, persp]) (c as THREE.Camera & { manual?: boolean }).manual = true;

export { boundsRadius, type Bounds } from "../../view/scene";

export const view = {
  /** The camera the view is drawn with: orthographic, or perspective while the camera says so (syncCamera). */
  camera: ortho as THREE.OrthographicCamera | THREE.PerspectiveCamera,
  width: 1,
  height: 1,
  /** What is drawn (bodies and sketches), for the near and far planes; null for an empty design. */
  bounds: null as Bounds | null,
  /** Points of the construction planes, which the near and far planes keep too: planes are no part of `bounds`, so they
   *  move neither Home nor picking's slack. */
  guides: [] as readonly V3[],
  /** Bounding radius of what is drawn about the target, at least twice the half-height (viewport.rs scene_radius). */
  sceneRadius: 50,
  /** Half the diagonal of what is drawn, whatever the camera: picking's depth slack is 2% of it (viewport.rs
   *  scene_pick_slack depends on the model's diagonal alone), so neither zooming out nor panning away lets a pick reach
   *  through a face. */
  pickRadius: 50,
  /** A pointer gesture is under way in the viewport (a drag that orbits, pans, zooms or moves something). */
  dragging: false,
  /** When the last wheel event reached the viewport (performance.now()), for a swipe or a zoom under way. */
  wheelAt: -Infinity,
};

/** Whether the user is moving the view now: a drag, or a wheel event within the last 300 ms. The agent does not move the
 *  user's view then (docs/plans/2026-12-18-agent-views.md, V3: "never during a gesture the user is making"). */
export function userGesture(now = performance.now()): boolean {
  return view.dragging || now - view.wheelAt < 300;
}

/** The radius about the camera's target that holds `b`, at least 10 (50 for an empty design): the model's part of
 *  viewport.rs scene_radius, without the half-height. */
export function modelRadius(c: OrbitCamera, b: Bounds | null): number {
  if (!b) return 50;
  const r = Math.hypot(...sub(b.max, b.min)) / 2 + Math.hypot(...sub(c.target, [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2]));
  return Math.max(r, 10);
}

/** The radius about the camera's target that keeps `b` in view (viewport.rs scene_radius). */
export function sceneRadius(c: OrbitCamera, b: Bounds | null): number {
  return Math.max(modelRadius(c, b), 2 * halfHeight(c));
}

/** Near and far planes (camera.rs clip and clip_bounds): orthographic keeps 4 radii either side of the target;
 *  perspective keeps 2 radii, with the near plane at most half the depth of the bounds' nearest corner, so a deep model
 *  is not clipped in front, and never at or behind the eye. */
export function clipPlanes(c: OrbitCamera, b: Bounds | null): { near: number; far: number } {
  const r = sceneRadius(c, b);
  if (fovOf(c) <= 0) return { near: c.distance - 4 * r - 1, far: c.distance + 4 * r + 1 };
  const near = Math.max(c.distance - 2 * r, c.distance * 1e-3, 1e-3);
  const far = c.distance + 2 * r;
  if (!b) return { near, far };
  const k = back(c);
  const nearest: V3 = [k[0] >= 0 ? b.max[0] : b.min[0], k[1] >= 0 ? b.max[1] : b.min[1], k[2] >= 0 ? b.max[2] : b.min[2]];
  const depth = c.distance + dot(sub(c.target, nearest), k);
  if (!Number.isFinite(depth)) return { near, far };
  return { near: Math.min(near, Math.max(depth * 0.5, Math.max(1e-6, Math.min(1e-3, c.distance * 1e-3)))), far };
}

/** The perspective eye's least distance from the target: 2% of the scene's radius (viewport.rs min_zoom_distance). */
export function minZoomDistance(b: Bounds | null = view.bounds): number {
  const r = b ? Math.hypot(...sub(b.max, b.min)) / 2 : 50;
  return Math.max(1e-3, Math.min(1e6, (Number.isFinite(r) ? r : 50) * 0.02));
}

/** Puts the orbit camera onto a three.js camera: basis right/up/back, Z up; orthographic half-height 0.4·d, or a
 *  perspective of the setting's field of view. */
export function syncCamera(c: OrbitCamera): void {
  view.sceneRadius = sceneRadius(c, view.bounds);
  view.pickRadius = boundsRadius(view.bounds);
  const cam = c.perspective ? persp : ortho;
  frame(cam, c, view.width / Math.max(1, view.height), view.bounds);
  view.camera = cam;
}

/** A three.js camera of its own for `c` drawn `width` × `height`, apart from the view's (the agent's canvas,
 *  docs/plans/2026-12-18-agent-views.md V2): the view's camera and sizes stay as they are. */
export function cameraFor(c: OrbitCamera, width: number, height: number, bounds: Bounds | null = view.bounds): THREE.OrthographicCamera | THREE.PerspectiveCamera {
  const cam = c.perspective ? new THREE.PerspectiveCamera() : new THREE.OrthographicCamera();
  frame(cam, c, width / Math.max(1, height), bounds);
  return cam;
}

/** `b` grown to hold `points`. */
export function holding(b: Bounds | null, points: readonly V3[]): Bounds | null {
  if (!points.length) return b;
  const at = (k: 0 | 1 | 2) => [...(b ? [b.min[k], b.max[k]] : []), ...points.map((p) => p[k])];
  const x = at(0), y = at(1), z = at(2);
  return { min: [Math.min(...x), Math.min(...y), Math.min(...z)], max: [Math.max(...x), Math.max(...y), Math.max(...z)] };
}

/** Puts `c` onto `cam`: frustum, clip planes, position and orientation. */
function frame(cam: THREE.OrthographicCamera | THREE.PerspectiveCamera, c: OrbitCamera, aspect: number, bounds: Bounds | null): void {
  const hh = halfHeight(c);
  const { near, far } = clipPlanes(c, holding(bounds, view.guides));
  if (cam instanceof THREE.PerspectiveCamera) {
    cam.fov = (fovOf(c) * 180) / Math.PI;
    cam.aspect = aspect;
  } else {
    cam.left = -hh * aspect;
    cam.right = hh * aspect;
    cam.top = hh;
    cam.bottom = -hh;
  }
  cam.near = near;
  cam.far = far;
  const e = eye(c);
  cam.position.set(e[0], e[1], e[2]);
  const { right, up, back } = axes(c);
  cam.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(new THREE.Vector3(...right), new THREE.Vector3(...up), new THREE.Vector3(...back)));
  cam.updateProjectionMatrix();
  cam.updateMatrixWorld(true);
}

/** Reused by every projection: a pointer move projects thousands of points. */
const scratch = new THREE.Vector3();

/** World point → CSS pixels in the viewport. */
export function project(p: V3): { x: number; y: number } {
  const v = scratch.set(p[0], p[1], p[2]).project(view.camera);
  return { x: ((v.x + 1) / 2) * view.width, y: ((1 - v.y) / 2) * view.height };
}

/** World point → CSS pixels in the viewport, or null at or behind a perspective eye, where a projection would mirror it
 *  onto the screen (camera.rs to_screen: w ≤ 0). */
export function toScreen(p: V3): { x: number; y: number } | null {
  const cam = view.camera;
  if (cam instanceof THREE.PerspectiveCamera && scratch.set(p[0], p[1], p[2]).applyMatrix4(cam.matrixWorldInverse).z >= -1e-12) return null;
  return project(p);
}

/** The part of the segment `a`–`b` in front of a perspective eye, from its near plane on (orthographic: all of it), or null
 *  when none is. */
export function inFront(a: V3, b: V3): readonly [V3, V3] | null {
  const cam = view.camera;
  if (!(cam instanceof THREE.PerspectiveCamera)) return [a, b];
  const depth = (p: V3) => -scratch.set(p[0], p[1], p[2]).applyMatrix4(cam.matrixWorldInverse).z - cam.near;
  const da = depth(a), db = depth(b);
  if (da <= 0 && db <= 0) return null;
  const at = (t: number): V3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  // A little past the near plane, so that rounding leaves the cut end in front.
  const cut = at(Math.min(1, Math.max(0, da / (da - db) + (da < 0 ? 1e-9 : -1e-9))));
  return da < 0 ? [cut, b] : db < 0 ? [a, cut] : [a, b];
}

/** The view ray through a viewport pixel. */
export function rayAt(x: number, y: number): THREE.Ray {
  const ndc = new THREE.Vector2((x / view.width) * 2 - 1, -(y / view.height) * 2 + 1);
  const rc = new THREE.Raycaster();
  rc.setFromCamera(ndc, view.camera);
  return rc.ray;
}

/** The view ray through a viewport pixel as plain 3-tuples. */
export function viewRay(x: number, y: number): { origin: V3; direction: V3 } {
  const r = rayAt(x, y);
  return { origin: [r.origin.x, r.origin.y, r.origin.z], direction: [r.direction.x, r.direction.y, r.direction.z] };
}

/** World size of one CSS pixel at the target's depth (orthographic: everywhere). */
export function pixelSize(c: OrbitCamera): number {
  return (2 * halfHeight(c)) / Math.max(1, view.height);
}

/** How far (mm) from a pixel's ray something may lie and still be drawn within `px` pixels of it, when it lies no farther
 *  than `depth` along the ray: the same at every depth in an orthographic view, wider the farther in perspective. */
export function pixelReach(px: number): (depth: number) => number {
  const cam = view.camera, height = Math.max(1, view.height);
  // A little more than exact: what decides is the distance measured on screen.
  if (cam instanceof THREE.PerspectiveCamera) {
    const each = (1.01 * px * 2 * Math.tan((cam.fov * Math.PI) / 360)) / height;
    return (depth) => each * Math.max(0, depth);
  }
  const all = (1.01 * px * (cam.top - cam.bottom)) / height;
  return () => all;
}

/** Where a pixel's ray meets a plane (origin, normal), or null when parallel. */
export function onPlane(x: number, y: number, origin: V3, normal: V3): V3 | null {
  const ray = rayAt(x, y);
  const n = new THREE.Vector3(...normal);
  const denom = n.dot(ray.direction);
  if (Math.abs(denom) < 1e-9) return null;
  const t = new THREE.Vector3(...origin).sub(ray.origin).dot(n) / denom;
  const p = ray.origin.clone().addScaledVector(ray.direction, t);
  return [p.x, p.y, p.z];
}
