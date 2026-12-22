// Construction planes as every view draws and picks them (upstream view.rs construction_quads): the rectangle each one
// shows, in world coordinates, with no DOM and no three.js, so the app's viewport and a picture without a browser agree.

import { toWorld } from "../geom/frame.js";
import type { Vec3 } from "../kernel/types.js";
import type { PlaneView } from "../ops/cadops.js";

export type Quad = readonly [Vec3, Vec3, Vec3, Vec3];

/** The corners of the rectangle a construction plane is drawn as, in order around it. */
export function planeQuad(p: Pick<PlaneView, "frame" | "extent">): Quad {
  const [x0, y0, x1, y1] = p.extent;
  const at = (x: number, y: number): Vec3 => [...toWorld(p.frame, [x, y])] as Vec3;
  return [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)];
}

/** The construction planes the view shows: those the user has not hidden. */
export function shownPlanes(planes: readonly PlaneView[] | undefined, hidden: ReadonlySet<string> | undefined): readonly PlaneView[] {
  return (planes ?? []).filter((p) => !hidden?.has(p.id));
}

/** Where a ray meets the plane's rectangle, as a distance along it (in lengths of `dir`), or null when it misses. */
export function rayPlane(ray: { readonly origin: Vec3; readonly dir: Vec3 }, p: Pick<PlaneView, "frame" | "extent">): number | null {
  const f = p.frame;
  const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const along = dot(f.normal, ray.dir);
  if (Math.abs(along) < 1e-12) return null;
  const from: Vec3 = [f.origin[0] - ray.origin[0], f.origin[1] - ray.origin[1], f.origin[2] - ray.origin[2]];
  const t = dot(f.normal, from) / along;
  if (!(t >= 0)) return null;
  const on: Vec3 = [ray.dir[0] * t - from[0], ray.dir[1] * t - from[1], ray.dir[2] * t - from[2]];
  const x = dot(on, f.xDir), y = dot(on, f.yDir);
  const [x0, y0, x1, y1] = p.extent;
  return x >= x0 && x <= x1 && y >= y0 && y <= y1 ? t : null;
}
