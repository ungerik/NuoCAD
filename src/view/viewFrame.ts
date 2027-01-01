// Which way the design faces (view.frame, upstream's "Set View Orientation"): the standard views and Home look at the
// FRONT and TOP kept here. Nothing of the design's geometry moves with it. Pure functions, shared by the app, the
// pictures without one and the runtime.

import type { Vec3, ViewFrame } from "../geom/types.js";
import { add, cross, dot, scale, unit } from "../geom/vec3.js";
import { axes, standardView, withFrame, type OrbitCamera } from "./orbit.js";

export type { ViewFrame };

/** The frame of a design that sets none: FRONT looks out along -Y and TOP along +Z. */
export const WORLD_FRAME: ViewFrame = { front: [0, -1, 0], top: [0, 0, 1] };

/** A direction of the standard views' own frame in the world. */
const placed = (f: ViewFrame, v: Vec3): Vec3 => add(add(scale(cross(f.top, f.front), v[0]), f.front, -v[1]), f.top, v[2]);

/** The camera turned to standard view `i` (0 Front … 6 Isometric) of `frame`, its target and distance kept. */
export function standardIn(c: OrbitCamera, i: number, frame: ViewFrame | null | undefined): OrbitCamera {
  const level = standardView(c, i);
  if (!frame) return level;
  const a = axes(level);
  return withFrame(level, placed(frame, a.right), placed(frame, a.back)) ?? level;
}

/** How far from square two directions may be and still be made a frame: the rounding of a face's normal, no more. */
export const SQUARE = 1e-6;

/** `front` and `top` as a frame, or why they make none. */
export function frameOf(front: Vec3, top: Vec3): ViewFrame | { readonly wrong: "front" | "top" | "square"; readonly angle_deg?: number; readonly nearest_top?: Vec3 } {
  const long = (v: Vec3) => v.every(Number.isFinite) && Math.hypot(...v) > 1e-9;
  if (!long(front)) return { wrong: "front" };
  if (!long(top)) return { wrong: "top" };
  const f = unit(front), t = unit(top), lean = dot(f, t), flat = add(t, f, -lean);
  if (Math.hypot(...flat) < 1e-9) return { wrong: "square", angle_deg: lean > 0 ? 0 : 180 };
  const square = unit(flat);
  if (Math.abs(lean) > SQUARE) return { wrong: "square", angle_deg: (Math.acos(Math.max(-1, Math.min(1, lean))) * 180) / Math.PI, nearest_top: square };
  const tidy = (v: Vec3): Vec3 => v.map((x) => (Math.abs(x) < 1e-15 ? 0 : x)) as unknown as Vec3;
  return { front: tidy(f), top: tidy(square) };
}
