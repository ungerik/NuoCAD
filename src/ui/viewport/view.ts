// The live three.js camera and canvas size, shared by the scene, picking and the HTML overlays (value boxes, labels).
// Kept outside React: every pointer move reads it.

import * as THREE from "three";
import { axes, eye, halfHeight, type OrbitCamera, type V3 } from "./camera";

export const view = {
  camera: new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 1000),
  width: 1,
  height: 1,
  /** Bounding radius of what is drawn, for near/far planes (camera.rs:285-292). */
  sceneRadius: 50,
};

/** Puts the orbit camera onto the three.js camera: basis right/up/back, Z up, orthographic half-height 0.4·d. */
export function syncCamera(c: OrbitCamera): void {
  const cam = view.camera;
  const hh = halfHeight(c);
  const aspect = view.width / Math.max(1, view.height);
  cam.left = -hh * aspect;
  cam.right = hh * aspect;
  cam.top = hh;
  cam.bottom = -hh;
  const r = Math.max(view.sceneRadius, 2 * hh, 10);
  cam.near = c.distance - 4 * r - 1;
  cam.far = c.distance + 4 * r + 1;
  const e = eye(c);
  cam.position.set(e[0], e[1], e[2]);
  const { right, up, back } = axes(c);
  cam.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(new THREE.Vector3(...right), new THREE.Vector3(...up), new THREE.Vector3(...back)));
  cam.updateProjectionMatrix();
  cam.updateMatrixWorld(true);
}

/** World point → CSS pixels in the viewport. */
export function project(p: V3): { x: number; y: number } {
  const v = new THREE.Vector3(p[0], p[1], p[2]).project(view.camera);
  return { x: ((v.x + 1) / 2) * view.width, y: ((1 - v.y) / 2) * view.height };
}

/** The view ray through a viewport pixel. */
export function rayAt(x: number, y: number): THREE.Ray {
  const ndc = new THREE.Vector2((x / view.width) * 2 - 1, -(y / view.height) * 2 + 1);
  const rc = new THREE.Raycaster();
  rc.setFromCamera(ndc, view.camera);
  return rc.ray;
}

/** World size of one CSS pixel at the target depth (orthographic: everywhere). */
export function pixelSize(c: OrbitCamera): number {
  return (2 * halfHeight(c)) / Math.max(1, view.height);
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
