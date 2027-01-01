// Walking along a sketch curve by its real length: the length of a line, an arc or a spline's exact Bézier pieces, and the
// point a given length from either end (upstream measures them in the kernel, curves::arc_length and point_at_arc_length).

import type { Vec2 } from "../kernel/types.js";
import { arcAngles, centerOf, lineEnds, radiusOf, type SketchCurve, type SketchModel } from "./model.js";
import { splinePieces } from "./spline.js";

/** One piece of a curve with an exact form, run from `t` 0 to 1. */
export interface CurvePiece {
  readonly at: (t: number) => Vec2;
  /** How fast the piece runs at `t` (mm per unit of `t`). */
  readonly speed: (t: number) => number;
}

/** A Bézier curve's point at `t`. */
export function bezierPoint(c: readonly Vec2[], t: number): Vec2 {
  let v = [...c];
  while (v.length > 1) v = v.slice(1).map((b, i): Vec2 => [v[i]![0] + (b[0] - v[i]![0]) * t, v[i]![1] + (b[1] - v[i]![1]) * t]);
  return v[0]!;
}

/** The control points of a Bézier curve's derivative. */
export function bezierDerivative(c: readonly Vec2[]): Vec2[] {
  const n = c.length - 1;
  return c.slice(1).map((b, i): Vec2 => [n * (b[0] - c[i]![0]), n * (b[1] - c[i]![1])]);
}

/** The exact pieces of a curve, in its stored direction. */
export function exactPieces(m: SketchModel, c: SketchCurve): CurvePiece[] {
  if (c.type === "line") {
    const [a, b] = lineEnds(m, c), l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    return [{ at: (t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], speed: () => l }];
  }
  if (c.type === "spline") {
    return splinePieces(m, c).map((p) => {
      const d = bezierDerivative(p);
      return { at: (t) => bezierPoint(p, t), speed: (t) => Math.hypot(...bezierPoint(d, t)) };
    });
  }
  if (c.type === "ellipse") return [];
  const o = centerOf(m, c), r = radiusOf(m, c);
  const [from, to] = c.type === "arc" ? arcAngles(m, c) : [0, 2 * Math.PI];
  return [{ at: (t) => [o[0] + r * Math.cos(from + (to - from) * t), o[1] + r * Math.sin(from + (to - from) * t)], speed: () => r * (to - from) }];
}

/** Gauss–Legendre abscissas and weights on [-1, 1], eight points. */
const GAUSS: readonly (readonly [number, number])[] = [
  [0.1834346424956498, 0.362683783378362], [0.525532409916329, 0.3137066458778873], [0.7966664774136267, 0.2223810344533745], [0.9602898564975363, 0.1012285362903763],
].flatMap(([x, w]) => [[-x!, w!], [x!, w!]] as const);
const STEPS = 16;

function lengthTo(p: CurvePiece, t: number): number {
  let sum = 0;
  const h = t / STEPS;
  for (let i = 0; i < STEPS; i++) for (const [x, w] of GAUSS) sum += (w * h * p.speed(h * (i + (x + 1) / 2))) / 2;
  return sum;
}

/** The length (mm) of the pieces together. */
export function curveLength(pieces: readonly CurvePiece[]): number {
  return pieces.reduce((s, p) => s + lengthTo(p, 1), 0);
}

/** The point `distance` mm along the pieces from their start, or from their end. */
export function pointAlongFrom(pieces: readonly CurvePiece[], fromEnd: boolean, distance: number): Vec2 {
  let left = fromEnd ? curveLength(pieces) - distance : distance;
  for (const [i, p] of pieces.entries()) {
    const l = lengthTo(p, 1);
    if (left > l && i < pieces.length - 1) {
      left -= l;
      continue;
    }
    let lo = 0, hi = 1;
    for (let k = 0; k < 60; k++) {
      const mid = (lo + hi) / 2;
      if (lengthTo(p, mid) < left) lo = mid;
      else hi = mid;
    }
    return p.at((lo + hi) / 2);
  }
  return [0, 0];
}
