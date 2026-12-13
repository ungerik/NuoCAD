// FreeCAD's rounded arcball (solidcraft crates/viewport/src/arcball.rs at 0d753a90): the sphere sheet the pointer is
// projected onto, and the rotation between two points of that sheet. The camera keeps the state; this module is the
// maths. `FCSphereSheetProjector::project`: a unit sphere inside the fillet, a quarter-circle fillet at its edge, and
// the flat plane outside. Coordinates are the viewport's normalised device coordinates (x right, y up, both -1..1).

import { cross, dot, type V3 } from "./camera";

/** The sheet's border: the sphere ends at RI, the fillet at RA = 1 + border. */
export const BORDER = 0.5;
export const RA = 1 + BORDER;
/** The radius at which the sphere meets the fillet. */
export const RI = 2 / (RA + 1 / RA);

/** The point at normalised device coordinates (nx, ny) projected onto the rounded sheet about its centre (arcball.rs
 *  sheet_point): the distance in NDC units, the height added directly. */
export function sheetPoint(nx: number, ny: number, centre: readonly [number, number] = [0, 0]): V3 {
  const distance = Math.hypot(nx - centre[0], ny - centre[1]);
  const d2 = distance * distance * RA * RA;
  const d = Math.sqrt(d2);
  let height: number;
  if (d > RA) height = 0; // on the plane
  else if (d < RI) height = Math.sqrt(Math.max(0, 1 - d2)); // on the sphere
  else {
    // On the fillet: a = border · (1 + border / 2) = 0.625.
    const dr = RA - d;
    const a = BORDER * (1 + BORDER / 2);
    height = a - Math.sqrt(Math.max(0, (a + dr) * (a - dr)));
  }
  return [nx, ny, height];
}

/** The sensitivity grows when the sphere's centre sits off the view's middle (arcball.rs sphere_scale). */
export const sphereScale = (centre: readonly [number, number]): number => 1 + Math.hypot(centre[0], centre[1]);

/** The rotation taking the sheet point at `from` to the one at `to`, as an axis (screen right, up, back) and an angle
 *  (arcball.rs rotation); null when the points are the same or the turn is too small to have an axis. */
export function sheetRotation(from: readonly [number, number], to: readonly [number, number], centre: readonly [number, number] = [0, 0]): { axis: V3; angle: number } | null {
  const plane: V3 = [centre[0], centre[1], 0];
  const f = sheetPoint(from[0], from[1], centre), t = sheetPoint(to[0], to[1], centre);
  const a: V3 = [f[0] - plane[0], f[1] - plane[1], f[2]];
  const b: V3 = [t[0] - plane[0], t[1] - plane[1], t[2]];
  const c = cross(a, b);
  const len = Math.hypot(...c);
  if (!(len > 1e-300) || !Number.isFinite(len)) return null;
  const angle = Math.atan2(len, dot(a, b));
  return Math.abs(angle) >= 1e-9 ? { axis: [c[0] / len, c[1] / len, c[2] / len], angle } : null;
}
