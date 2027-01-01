// Steps of a camera, for a caller without a pointer (view.navigate): each takes a camera and gives the next. Behaviour of
// upstream's navigator, arrow keys and mouse (crates/engine/src/cmd/view_navigation.rs `navigate` and `continuous` at
// ca999a7d371d45aae4e5380d6d927442a1d949fd, re-implemented from reading, see ATTRIBUTION.md): a quarter turn with no
// degrees goes about the picture's own axis, a step of so many degrees about the design's top while the view is level.

import type { Vec3 } from "../geom/types.js";
import { add, cross, dot, scale, sub, unit } from "../geom/vec3.js";
import { axes, rollOf, rotateInView, withFrame, type OrbitCamera } from "./orbit.js";
import { WORLD_FRAME, type ViewFrame } from "./viewFrame.js";

export const TURNS = ["left", "right", "up", "down", "clockwise", "counterclockwise", "around"] as const;
export type Turn = (typeof TURNS)[number];

/** `c` turned about the world direction `axis` (unit long) by `angle` radians, the target held. */
function about(c: OrbitCamera, axis: Vec3, angle: number): OrbitCamera {
  const { right, up, back } = axes(c);
  return rotateInView(c, [dot(axis, right) * angle, dot(axis, up) * angle, dot(axis, back) * angle]);
}

/** `c` looking from `dir` (target toward eye) with the design's top up in the picture. Along the top the picture keeps the
 *  quarter turn nearest the one it has. */
export function levelFrom(c: OrbitCamera, dir: Vec3, frame: ViewFrame = WORLD_FRAME): OrbitCamera {
  const back = unit(dir), side = cross(frame.top, back);
  if (Math.hypot(...side) > 1e-6) return withFrame(c, unit(side), back) ?? c;
  const now = axes(c).right, across = cross(frame.top, frame.front);
  const square = [across, frame.front, scale(across, -1), scale(frame.front, -1)].reduce((a, b) => (dot(b, now) > dot(a, now) + 1e-9 ? b : a));
  return withFrame(c, square, back) ?? c;
}

/** Whether the design's top is up in the picture. */
export function isLevel(c: OrbitCamera, frame: ViewFrame = WORLD_FRAME): boolean {
  const { right, up } = axes(c);
  return Math.abs(dot(right, frame.top)) < 1e-6 && dot(up, frame.top) > -1e-9;
}

/** `c` turned `way`: by a quarter about the picture's axis without `degrees`. */
export function turnedBy(c: OrbitCamera, way: Turn, degrees: number | undefined, frame: ViewFrame = WORLD_FRAME): OrbitCamera {
  const a = degrees === undefined ? Math.PI / 2 : (degrees * Math.PI) / 180;
  if (way === "clockwise" || way === "counterclockwise") return { ...c, roll: wrapped(rollOf(c) + (way === "clockwise" ? a : -a)) };
  if (way === "around") return rotateInView(c, [0, Math.PI, 0]);
  const held = degrees !== undefined && isLevel(c, frame);
  if (way === "left" || way === "right") {
    const by = way === "left" ? -a : a;
    return held ? about(c, frame.top, by) : rotateInView(c, [0, by, 0]);
  }
  const over = rotateInView(c, [way === "up" ? -a : a, 0, 0]);
  return held ? levelFrom(c, axes(over).back, frame) : over;
}

const wrapped = (r: number): number => ((r % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);

/** `to`, a camera `from` was turned into, moved so that `pivot` stays where it was in the picture. */
export function keeping(from: OrbitCamera, to: OrbitCamera, pivot: Vec3): OrbitCamera {
  const d = sub(pivot, from.target), a = axes(from), b = axes(to);
  const held = add(add(scale(b.right, dot(d, a.right)), b.up, dot(d, a.up)), b.back, dot(d, a.back));
  return { ...to, target: sub(pivot, held) };
}
