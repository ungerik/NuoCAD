import type { Vec3 } from "./types.js";

/** A box along the axes. */
export interface Box {
  readonly min: Vec3;
  readonly max: Vec3;
}

/** The smallest box that holds both; the one there is when the other is null. */
export const grow = (a: Box | null, b: Box | null): Box | null =>
  a && b ? { min: a.min.map((v, k) => Math.min(v, b.min[k]!)) as unknown as Vec3, max: a.max.map((v, k) => Math.max(v, b.max[k]!)) as unknown as Vec3 } : (a ?? b);

/** The smallest box that holds the points; null for none. */
export const boxOf = (points: readonly Vec3[]): Box | null => points.reduce<Box | null>((a, p) => grow(a, { min: p, max: p }), null);
