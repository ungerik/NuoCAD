// Construction planes as every view draws and picks them (ui-egui viewport.rs construction_planes_where, auto_plane_extent
// and plane_cover at b01cd951): the rectangle each one shows, sized by the camera and grown over the face it was measured
// from and the bodies it passes through, in world coordinates, with no DOM and no three.js, so the app's viewport and a
// picture without a browser agree.

import { toWorld } from "../geom/frame.js";
import { dot, sub } from "../geom/vec3.js";
import type { DisplayTessellation, Vec3 } from "../kernel/types.js";
import type { PlaneView } from "../ops/cadops.js";
import { extentOf, type PlaneExtent } from "../ops/constructplane.js";
import type { Bounds, ViewScene } from "./scene.js";

export type Quad = readonly [Vec3, Vec3, Vec3, Vec3];

/** A construction plane with the rectangle it shows at one camera, `[x0, y0, x1, y1]` on its frame. */
export interface DrawnPlane {
  readonly id: string;
  readonly frame: PlaneView["frame"];
  readonly extent: PlaneExtent;
}

/** The corners of the rectangle a construction plane is drawn as, in order around it. */
export function planeQuad(p: Pick<DrawnPlane, "frame" | "extent">): Quad {
  const [x0, y0, x1, y1] = p.extent;
  const at = (x: number, y: number): Vec3 => [...toWorld(p.frame, [x, y])] as Vec3;
  return [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)];
}

/** The construction planes the view shows: those the user has not hidden. */
export function shownPlanes(planes: readonly PlaneView[] | undefined, hidden: ReadonlySet<string> | undefined): readonly PlaneView[] {
  return (planes ?? []).filter((p) => !hidden?.has(p.id));
}

const boxes = new WeakMap<DisplayTessellation, Bounds | null>();

/** The box of a mesh, kept with it. */
export function meshBox(mesh: DisplayTessellation): Bounds | null {
  let b = boxes.get(mesh);
  if (b === undefined) {
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < mesh.positions.length; i++) {
      const x = mesh.positions[i]!, k = i % 3;
      if (x < min[k]!) min[k] = x;
      if (x > max[k]!) max[k] = x;
    }
    b = min[0]! <= max[0]! ? { min: min as unknown as Vec3, max: max as unknown as Vec3 } : null;
    boxes.set(mesh, b);
  }
  return b;
}

const union = (a: PlaneExtent, b: PlaneExtent): PlaneExtent => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];

/** `e` with a tenth of its size to spare round it. */
function spared(e: PlaneExtent): PlaneExtent {
  const by = Math.max(e[2] - e[0], e[3] - e[1]) * 0.1;
  return [e[0] - by, e[1] - by, e[2] + by, e[3] + by];
}

/** What covers the box `b` seen along the plane's normal, where the plane passes through it; null where it misses. */
function cover(frame: PlaneView["frame"], b: Bounds): PlaneExtent | null {
  const corners = [0, 1, 2, 3, 4, 5, 6, 7].map((i): Vec3 => [i & 1 ? b.max[0] : b.min[0], i & 2 ? b.max[1] : b.min[1], i & 4 ? b.max[2] : b.min[2]]);
  const heights = corners.map((c) => dot(sub(c, frame.origin), frame.normal));
  return Math.min(...heights) <= 0 && Math.max(...heights) >= 0 ? spared(extentOf(frame, corners)!) : null;
}

/** `planes` as a view draws them at the camera whose origin squares have side `size` (orbit.ts originSize), among the
 *  bodies of the design, hidden ones too. A plane is a square round its origin; one whose definition reaches a flat face
 *  covers that face instead, never smaller than a quarter of the square; both grow over every body they pass through. */
export function drawnPlanes(planes: readonly PlaneView[], size: number, bodies: readonly { readonly meshId: string }[], meshOf: (id: string) => DisplayTessellation | undefined): DrawnPlane[] {
  if (!planes.length) return [];
  const h = 1.2 * size;
  const around = bodies.flatMap((b) => {
    const mesh = meshOf(b.meshId);
    return (mesh && meshBox(mesh)) ?? [];
  });
  return planes.map(({ id, frame, face }) => {
    let extent: PlaneExtent = [-h, -h, h, h];
    if (face) {
      const x = (face[0] + face[2]) / 2, y = (face[1] + face[3]) / 2, m = 0.25 * h;
      extent = union([x - m, y - m, x + m, y + m], spared(face));
    }
    for (const b of around) {
      const c = cover(frame, b);
      if (c) extent = union(extent, c);
    }
    return { id, frame, extent };
  });
}

/** `planes` of a scene as drawnPlanes sizes them, round the bodies one picture leaves out too. */
export function planesInScene(planes: readonly PlaneView[], size: number, s: Pick<ViewScene, "snapshot" | "meshes" | "picture">): DrawnPlane[] {
  return drawnPlanes(planes, size, [...(s.snapshot?.bodies ?? []), ...(s.picture?.without ?? [])], (id) => s.meshes.get(id));
}

/** Where a ray meets the plane's rectangle, as a distance along it (in lengths of `dir`), or null when it misses. */
export function rayPlane(ray: { readonly origin: Vec3; readonly dir: Vec3 }, p: Pick<DrawnPlane, "frame" | "extent">): number | null {
  const f = p.frame;
  const along = dot(f.normal, ray.dir);
  if (Math.abs(along) < 1e-12) return null;
  const t = dot(f.normal, sub(f.origin, ray.origin)) / along;
  if (!(t >= 0)) return null;
  const from = sub(ray.origin, f.origin);
  const on: Vec3 = [from[0] + ray.dir[0] * t, from[1] + ray.dir[1] * t, from[2] + ray.dir[2] * t];
  const x = dot(on, f.xDir), y = dot(on, f.yDir);
  const [x0, y0, x1, y1] = p.extent;
  return x >= x0 && x <= x1 && y >= y0 && y <= y1 ? t : null;
}
