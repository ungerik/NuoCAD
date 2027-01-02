// Rational 3D Bézier evaluation and subdivision by de Casteljau on homogeneous points. Shared between 3D sketch wire
// sampling (src/sketch/wireGeom.ts), kernel path evaluation (src/kernel/spacePath.ts), and closed-path splitting
// (src/ops/spacePath.ts).

import type { Vec3 } from "./types.js";

type Vec4 = [number, number, number, number];

function toHomogeneous(points: readonly Vec3[], weights: readonly number[] | undefined): Vec4[] {
  return points.map((p, i) => {
    const w = weights?.[i] ?? 1;
    return [p[0] * w, p[1] * w, p[2] * w, w];
  });
}

function step(h: readonly Vec4[], t: number): Vec4[] {
  return h.slice(1).map((b, i) => [
    h[i]![0] * (1 - t) + b[0] * t,
    h[i]![1] * (1 - t) + b[1] * t,
    h[i]![2] * (1 - t) + b[2] * t,
    h[i]![3] * (1 - t) + b[3] * t,
  ]);
}

/** A point on a (rational, with `weights`) 3D Bézier curve at `t` in [0, 1]. */
export function bezierPoint(points: readonly Vec3[], weights: readonly number[] | undefined, t: number): Vec3 {
  let h = toHomogeneous(points, weights);
  while (h.length > 1) h = step(h, t);
  const [x, y, z, w] = h[0]!;
  return [x / w, y / w, z / w];
}

/** Splits a (rational, with `weights`) 3D Bézier curve at `t` in [0, 1] into its left and right control polygons. */
export function splitRationalBezier(points: readonly Vec3[], weights: readonly number[] | undefined, t: number): {
  readonly left: { readonly points: Vec3[]; readonly weights?: number[] };
  readonly right: { readonly points: Vec3[]; readonly weights?: number[] };
} {
  let h = toHomogeneous(points, weights);
  const left: Vec4[] = [h[0]!];
  const right: Vec4[] = [h[h.length - 1]!];
  while (h.length > 1) {
    h = step(h, t);
    left.push(h[0]!);
    right.unshift(h[h.length - 1]!);
  }
  const back = (hs: readonly Vec4[]) => ({
    points: hs.map(([x, y, z, w]): Vec3 => [x / w, y / w, z / w]),
    ...(weights ? { weights: hs.map((q) => q[3]) } : {}),
  });
  return { left: back(left), right: back(right) };
}

/** How a (rational, with `weights`) 3D Bézier curve moves at `t` in [0, 1]: its first derivative there. */
export function bezierVelocity(points: readonly Vec3[], weights: readonly number[] | undefined, t: number): Vec3 {
  let h = toHomogeneous(points, weights);
  const degree = h.length - 1;
  if (degree < 1) return [0, 0, 0];
  while (h.length > 2) h = step(h, t);
  const [a, b] = h as [Vec4, Vec4], w = a[3] * (1 - t) + b[3] * t;
  // d(P/w) of the homogeneous curve, whose own derivative is degree × (b − a).
  const k = (degree * a[3] * b[3]) / (w * w);
  return [0, 1, 2].map((i) => k * (b[i]! / b[3] - a[i]! / a[3])) as unknown as Vec3;
}

/** The first and second derivative of a (rational, with `weights`) 3D Bézier curve at `t` in [0, 1]. */
export function bezierJet(points: readonly Vec3[], weights: readonly number[] | undefined, t: number): { readonly first: Vec3; readonly second: Vec3 } {
  const nets: Vec4[][] = [toHomogeneous(points, weights)];
  for (let k = 0; k < 2; k++) {
    const h = nets[k]!, n = h.length - 1;
    nets.push(n < 1 ? [[0, 0, 0, 0]] : h.slice(1).map((b, i) => [0, 1, 2, 3].map((c) => n * (b[c]! - h[i]![c]!)) as Vec4));
  }
  const [a, d, s] = nets.map((net) => { let h = net; while (h.length > 1) h = step(h, t); return h[0]!; }) as [Vec4, Vec4, Vec4];
  const first = [0, 1, 2].map((c) => (d[c]! - (d[3] * a[c]!) / a[3]) / a[3]) as unknown as Vec3;
  return { first, second: [0, 1, 2].map((c) => (s[c]! - 2 * d[3] * first[c]! - (s[3] * a[c]!) / a[3]) / a[3]) as unknown as Vec3 };
}
