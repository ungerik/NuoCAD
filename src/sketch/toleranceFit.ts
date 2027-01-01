// One fit point spline through as few of a list of points as keep them all within a tolerance (upstream
// crates/sketch/src/curves.rs fit_within_tolerance, #20048): a traced, scanned or computed contour as one sketch curve.

import type { Vec2, Vec3 } from "../kernel/types.js";
import { fitBeziersMode, MAX_SPLINE_POINTS, type Cubic } from "./curves.js";

/** Most points a fit takes. */
export const MAX_FITTED_POINTS = 10_000;
/** The tolerances a fit takes (mm), and the one it has by default. */
export const FIT_TOLERANCE = { min: 1e-4, max: 10, default: 0.01 } as const;

export interface ToleranceFit {
  /** The points the spline passes through, in order; a closed contour's list holds each once. */
  readonly chosen: readonly Vec2[];
  /** The largest distance (mm) from any given point to the spline. */
  readonly deviation: number;
}

const apart = (a: Vec2, b: Vec2) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** The distance from `q` to the cubic Bézier curve `b`: to its ends and to every place where the distance turns. */
export function bezierDistance(b: Cubic, q: Vec2): number {
  const [p0, p1, p2, p3] = b;
  const at = (t: number): Vec2 => {
    const s = 1 - t, w0 = s * s * s, w1 = 3 * t * s * s, w2 = 3 * t * t * s, w3 = t * t * t;
    return [p0[0] * w0 + p1[0] * w1 + p2[0] * w2 + p3[0] * w3, p0[1] * w0 + p1[1] * w1 + p2[1] * w2 + p3[1] * w3];
  };
  const slope = (t: number): number => {
    const s = 1 - t, v0 = 3 * s * s, v1 = 6 * t * s, v2 = 3 * t * t, p = at(t);
    const dx = (p1[0] - p0[0]) * v0 + (p2[0] - p1[0]) * v1 + (p3[0] - p2[0]) * v2, dy = (p1[1] - p0[1]) * v0 + (p2[1] - p1[1]) * v1 + (p3[1] - p2[1]) * v2;
    return (p[0] - q[0]) * dx + (p[1] - q[1]) * dy;
  };
  return nearest(slope, (t) => apart(at(t), q), Math.min(apart(p0, q), apart(p3, q)));
}

/** bezierDistance of a curve in space (upstream bezier_distance3). */
export function bezierDistance3(b: readonly [Vec3, Vec3, Vec3, Vec3], q: Vec3): number {
  const mix = (w: readonly number[], ps: readonly Vec3[]): Vec3 => [0, 1, 2].map((i) => ps.reduce((sum, p, k) => sum + p[i]! * w[k]!, 0)) as unknown as Vec3;
  const at = (t: number): Vec3 => {
    const s = 1 - t;
    return mix([s * s * s, 3 * t * s * s, 3 * t * t * s, t * t * t], b);
  };
  const legs = [0, 1, 2].map((i): Vec3 => [b[i + 1]![0] - b[i]![0], b[i + 1]![1] - b[i]![1], b[i + 1]![2] - b[i]![2]]);
  const off = (p: Vec3) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
  const slope = (t: number): number => {
    const s = 1 - t, p = at(t), d = mix([3 * s * s, 6 * t * s, 3 * t * t], legs);
    return (p[0] - q[0]) * d[0] + (p[1] - q[1]) * d[1] + (p[2] - q[2]) * d[2];
  };
  return nearest(slope, (t) => off(at(t)), Math.min(off(b[0]), off(b[3])));
}

/** The least of `best` and the distances where the distance turns: where its slope changes sign. */
function nearest(slope: (t: number) => number, distance: (t: number) => number, best: number): number {
  let prevT = 0, prevS = slope(0);
  const SAMPLES = 64;
  for (let i = 1; i <= SAMPLES; i++) {
    const t = i / SAMPLES, s = slope(t);
    if (prevS * s <= 0) {
      let lo = prevT, hi = t;
      for (let k = 0; k < 50; k++) {
        const mid = (lo + hi) / 2;
        if (slope(lo) * slope(mid) <= 0) hi = mid;
        else lo = mid;
      }
      best = Math.min(best, distance((lo + hi) / 2));
    }
    prevT = t;
    prevS = s;
  }
  return best;
}

/**
 * Upstream fit_within_tolerance: starts from the two ends (a closed contour from three points spread over it) and adds,
 * each round, the point furthest from the spline in each span between chosen points, until every point is within
 * `tolerance` or the spline is full; then the refusal names the deviation reached.
 */
export function fitWithinTolerance(points: readonly Vec2[], tolerance: number, periodic: boolean): ToleranceFit {
  const size = points.reduce((s, p) => Math.max(s, Math.abs(p[0]), Math.abs(p[1])), 0);
  // Points this near count as one, and the fit aims as much inside the tolerance, so the ones left out keep it too.
  const eps = Math.min(1e-9 * Math.max(size, 1), tolerance * 1e-3), budget = tolerance - eps;
  const given: Vec2[] = [];
  for (const p of points) if (!given.length || apart(given.at(-1)!, p) > eps) given.push(p);
  if (periodic && given.length >= 2 && apart(given[0]!, given.at(-1)!) <= eps) given.pop();
  if (given.length < (periodic ? 3 : 2)) throw new RangeError(periodic ? "a closed contour needs at least 3 distinct points" : "a curve needs at least 2 distinct points");
  const n = given.length, cap = Math.min(MAX_SPLINE_POINTS - (periodic ? 1 : 0), n);
  const chosen: number[] = [0, n - 1];
  if (periodic) {
    const far = (ok: (i: number) => boolean): number | undefined => {
      let best: number | undefined;
      for (let i = 1; i < n - 1; i++) if (ok(i) && (best === undefined || apart(given[0]!, given[i]!) >= apart(given[0]!, given[best]!))) best = i;
      return best;
    };
    chosen.splice(1, 0, far((i) => apart(given[i]!, given[0]!) > eps && apart(given[i]!, given[n - 1]!) > eps) ?? far(() => true) ?? 1);
  }
  for (;;) {
    const through = chosen.map((i) => given[i]!);
    if (periodic) through.push(through[0]!);
    const pieces = fitBeziersMode(through, periodic), last = pieces.length - 1;
    const insert: [number, number][] = [];
    let seen = 0;
    for (let j = 0; j < chosen.length - 1; j++) {
      // A point of a span may lie nearest the piece before or after it.
      const window = new Set([periodic && j === 0 ? last : Math.max(j - 1, 0), j, Math.min(j + 1, last)]);
      let worst = budget, at = -1;
      for (let i = chosen[j]! + 1; i < chosen[j + 1]!; i++) {
        let d = Infinity;
        for (const w of window) d = Math.min(d, bezierDistance(pieces[w]!, given[i]!));
        seen = Math.max(seen, d);
        if (d > worst) (worst = d), (at = i);
      }
      if (at >= 0) insert.push([j + 1, at]);
    }
    if (!insert.length) {
      const deviation = points.reduce((s, q) => Math.max(s, pieces.reduce((d, b) => (d <= s ? d : Math.min(d, bezierDistance(b, q))), Infinity)), 0);
      return { chosen: chosen.map((i) => given[i]!), deviation };
    }
    if (chosen.length + insert.length > cap) {
      throw new RangeError(`even ${MAX_SPLINE_POINTS} spline points do not reach the tolerance: the largest deviation is still ${seen.toFixed(4)} mm; the points may be too rough for a smooth spline, or the tolerance too tight`);
    }
    for (const [pos, i] of insert.reverse()) chosen.splice(pos, 0, i);
  }
}
