// Rational Bézier evaluation shared by the sketch's free-form curves (profiles-freeform.ts) and the kernel's sampling of
// the free-form profile segments it builds (the kernel module): one de Casteljau, so both read a curve the same to the bit.

/** A control point in homogeneous form: (x·w, y·w, w). */
export type Homogeneous = [number, number, number];

/** de Casteljau on homogeneous control points `c` at `t` (the empty curve: the origin, weight 1). */
export function homogeneousAt(c: readonly Homogeneous[], t: number): Homogeneous {
  let v = c.map((x) => [...x] as Homogeneous);
  while (v.length > 1) v = v.slice(1).map((b, i) => [v[i]![0] * (1 - t) + b[0] * t, v[i]![1] * (1 - t) + b[1] * t, v[i]![2] * (1 - t) + b[2] * t]);
  return v[0] ?? [0, 0, 1];
}

/** The homogeneous control points of a piece with points `pts` and weights `w` (all 1 when absent). */
export function homogeneous(pts: readonly (readonly number[])[], w?: readonly number[]): Homogeneous[] {
  return pts.map((q, i) => [q[0]! * (w?.[i] ?? 1), q[1]! * (w?.[i] ?? 1), w?.[i] ?? 1]);
}
