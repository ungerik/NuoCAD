// Test readouts of a spline's curve at a global parameter, from its exact Bézier pieces (src/sketch/curves.ts
// splineBeziers): the app samples splines as polylines and needs no point-at-parameter of its own.

import type { Vec2 } from "../src/kernel/types.js";
import { splineBeziers } from "../src/sketch/curves.js";

/** de Casteljau, as upstream's tests evaluate a Bézier piece. */
export function bez(c: readonly Vec2[], t: number): Vec2 {
  let v = c.slice();
  while (v.length > 1) v = v.slice(1).map((b, i) => [v[i]![0] * (1 - t) + b[0] * t, v[i]![1] * (1 - t) + b[1] * t] as Vec2);
  return v[0]!;
}

/** Point of the spline over `p` at `t` in [0, 1]: one equal share of `t` per piece (a fit spline's span, a control
 *  spline's uniform knot span), or for a periodic fit spline shares by chord length, as upstream reads it. */
export function splineAt(p: readonly Vec2[], control: boolean, degree: number, periodic: boolean, t: number): Vec2 {
  t = Math.min(Math.max(t, 0), 1);
  const pieces = splineBeziers(p, control, degree, periodic);
  if (!pieces.length) return p[0] ?? [0, 0];
  if (periodic && !control) {
    const lengths = p.slice(1).map((q, i) => Math.hypot(q[0] - p[i]![0], q[1] - p[i]![1]));
    let left = t * lengths.reduce((a, b) => a + b, 0), i = 0;
    while (i + 1 < pieces.length && left > lengths[i]!) left -= lengths[i++]!;
    return bez(pieces[i]!, Math.min(Math.max(left / lengths[i]!, 0), 1));
  }
  const x = t * pieces.length, i = Math.min(Math.floor(x), pieces.length - 1);
  return bez(pieces[i]!, x - i);
}

/** Curvature vector (towards the centre of curvature, length 1/radius) of a parametric curve `f` on [0, 1] at its start
 *  or end (`atEnd`), by one-sided second-order differences (upstream curves.rs end_curvature). */
export function endCurvature(f: (t: number) => Vec2, atEnd: boolean): Vec2 {
  const h = 1e-3;
  const [t0, sgn] = atEnd ? [1, -1] : [0, 1];
  const f0 = f(t0), f1 = f(t0 + sgn * h), f2 = f(t0 + sgn * 2 * h), f3 = f(t0 + sgn * 3 * h);
  const d1: Vec2 = [((-3 * f0[0] + 4 * f1[0] - f2[0]) * sgn) / (2 * h), ((-3 * f0[1] + 4 * f1[1] - f2[1]) * sgn) / (2 * h)];
  const d2: Vec2 = [(2 * f0[0] - 5 * f1[0] + 4 * f2[0] - f3[0]) / (h * h), (2 * f0[1] - 5 * f1[1] + 4 * f2[1] - f3[1]) / (h * h)];
  const l2 = d1[0] * d1[0] + d1[1] * d1[1];
  if (l2 < 1e-24) return [0, 0];
  const l = Math.sqrt(l2), t: Vec2 = [d1[0] / l, d1[1] / l], along = t[0] * d2[0] + t[1] * d2[1];
  return [(d2[0] - t[0] * along) / l2, (d2[1] - t[1] * along) / l2];
}
