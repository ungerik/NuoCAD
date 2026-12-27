// Construction axes and points as every view draws and picks them (ui-egui viewport.rs axis_span, construction_axis_segments
// and the construction star at 0b976da3): an axis is a dashed line across the model, a point a small star of three lines,
// both sized by the camera. World coordinates, no DOM and no three.js, so the app's viewport, its chat view and a picture
// without a browser agree (as planes.ts for the planes).

import { add, dot, scale, sub } from "../geom/vec3.js";
import type { Vec3 } from "../kernel/types.js";
import type { AxisView, PointView } from "../ops/cadops.js";
import type { Bounds } from "./scene.js";

export type Segment = readonly [Vec3, Vec3];

/** The origin axes' length, in sides of the origin squares (viewport.rs AXIS_LEN): what an axis shows at least, either way. */
const AXIS_LEN = 1.8;

/** Where an axis is drawn from and to: across the model's box where it passes it and a little past it, at least the origin
 *  axes' length around its point. `size`: the side of the origin squares (orbit.ts originSize). */
export function axisSpan(axis: Pick<AxisView, "origin" | "dir">, size: number, box: Bounds | null): Segment {
  const h = size * AXIS_LEN;
  let lo = -h, hi = h;
  if (box) {
    for (let i = 0; i < 8; i++) {
      const c: Vec3 = [i & 1 ? box.max[0] : box.min[0], i & 2 ? box.max[1] : box.min[1], i & 4 ? box.max[2] : box.min[2]];
      const t = dot(sub(c, axis.origin), axis.dir);
      lo = Math.min(lo, t - h * 0.3);
      hi = Math.max(hi, t + h * 0.3);
    }
  }
  return [add(axis.origin, scale(axis.dir, lo)), add(axis.origin, scale(axis.dir, hi))];
}

/** The dashes of an axis. A close view of a large model lengthens them, so there are never more than some hundreds. */
export function axisDashes([a, b]: Segment, size: number): Segment[] {
  const along = sub(b, a), len = Math.hypot(...along);
  if (!(len > 0)) return [];
  const dash = Math.max(size * 0.08, len / 400), at = (s: number): Vec3 => add(a, scale(along, s / len));
  const out: Segment[] = [];
  for (let s = 0; s < len; s += dash * 1.6) out.push([at(s), at(Math.min(s + dash, len))]);
  return out;
}

/** The star a construction point is drawn as. */
export function pointStar(at: Vec3, size: number): Segment[] {
  const r = size * 0.04;
  return ([[r, 0, 0], [0, r, 0], [0, 0, r]] as const).map((d) => [sub(at, d), add(at, d)]);
}

/** The construction axes or points the view shows: those the user has not hidden. */
export function shownDatums<T extends AxisView | PointView>(all: readonly T[] | undefined, hidden: ReadonlySet<string> | undefined): readonly T[] {
  return (all ?? []).filter((x) => !hidden?.has(x.id));
}
