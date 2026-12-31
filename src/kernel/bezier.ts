// Rational Bézier evaluation for all that reads a free-form profile segment: the sketch (profiles-freeform.ts), emboss and
// engrave (src/ops/), and the polygons that a sweep's section is checked with (sectionCurves.ts). One de Casteljau, so they
// read a curve the same to the bit.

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
