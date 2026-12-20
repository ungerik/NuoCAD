// Vector arithmetic on 3D tuples. Each function keeps the operation order of the copies it replaced, so results stay
// bit for bit the same (recorded sessions compare exact numbers).

import type { Vec3 } from "./types.js";

/** a + s·b */
export const add = (a: Vec3, b: Vec3, s = 1): Vec3 => [a[0] + s * b[0], a[1] + s * b[1], a[2] + s * b[2]];
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const len2 = (a: Vec3): number => dot(a, a);
/** Length and distance via Math.sqrt rather than Math.hypot, which may round differently between engines. */
export const len3 = (a: Vec3): number => Math.sqrt(len2(a));
export const dist3 = (a: Vec3, b: Vec3): number => Math.sqrt(len2(sub(a, b)));

/** `a` divided by its length via Math.sqrt; [0, 0, 0] for a zero vector. */
export const unit3 = (a: Vec3): Vec3 => {
  const l = len3(a);
  return l > 0 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 0];
};

/** `a` divided by its length; NaN components for a zero vector. */
export const unit = (a: Vec3): Vec3 => {
  const l = Math.hypot(...a);
  return [a[0] / l, a[1] / l, a[2] / l];
};

/** `a` divided by its length; a zero vector comes back as it is. */
export const normalize = (a: Vec3): Vec3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
