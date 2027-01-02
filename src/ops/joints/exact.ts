// Sine, cosine, arc tangent and length from sums, products and square roots alone, which every JavaScript engine rounds the
// same way. Math.sin and the like may differ in the last digit between engines, and the solver's steps carry that into the
// places it answers, which the design keeps: the same call is to land the same design in Node, Bun and a browser.
// The sine and cosine are those the sketch patterns use (src/sketch/pattern.ts cosSin).

import type { Mat34 } from "../../geom/placement.js";
import type { Vec3 } from "../../geom/types.js";
import { cosSin } from "../../sketch/pattern.js";

export const hyp = (...v: readonly number[]): number => { let s = 0; for (const x of v) s += x * x; return Math.sqrt(s); };

/** The angle of (x, y), from -π to π. */
export function angleOf(y: number, x: number): number {
  const n = hyp(x, y);
  if (!(n > 0)) return 0;
  const sy = y / n, cx = x / n, near = (t: number) => t * (1.0584 - 0.273 * Math.abs(t));
  let a = Math.abs(sy) <= Math.abs(cx) ? near(sy / cx) + (cx < 0 ? (sy < 0 ? -Math.PI : Math.PI) : 0) : (sy < 0 ? -1 : 1) * (Math.PI / 2) - near(cx / sy);
  for (let i = 0; i < 2; i++) { const [c, s] = cosSin(a), d = sy * c - cx * s, z = d * d; a += d * (1 + z * (1 / 6 + z * (3 / 40))); }
  return Math.abs(a) > Math.PI ? (a < 0 ? -Math.PI : Math.PI) : a;
}

export const unitOf = (v: Vec3): Vec3 => { const n = hyp(...v); return [v[0] / n, v[1] / n, v[2] / n]; };

/** The turn by `a` about the unit direction `w`, a row after the other. */
export function turnBy(w: Vec3, a: number): readonly number[] {
  const [x, y, z] = w, [c, s] = cosSin(a), v = 1 - c;
  return [c + x * x * v, x * y * v - z * s, x * z * v + y * s, y * x * v + z * s, c + y * y * v, y * z * v - x * s, z * x * v - y * s, z * y * v + x * s, c + z * z * v];
}

/** `m` with its rotation made exact (geom/placement.ts orthonormalised). */
export function squared(m: Mat34): Mat34 {
  const x = unitOf([m[0]!, m[4]!, m[8]!]), y0: Vec3 = [m[1]!, m[5]!, m[9]!], d = y0[0] * x[0] + y0[1] * x[1] + y0[2] * x[2];
  const y = unitOf([y0[0] - d * x[0], y0[1] - d * x[1], y0[2] - d * x[2]]);
  return [x[0], y[0], x[1] * y[2] - x[2] * y[1], m[3]!, x[1], y[1], x[2] * y[0] - x[0] * y[2], m[7]!, x[2], y[2], x[0] * y[1] - x[1] * y[0], m[11]!];
}
