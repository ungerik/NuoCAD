// Ported from solidcraft crates/io/src/blend/mesh.rs (`local`, `world`) at 0b976da3bc24 (solidcraft is MIT OR Apache-2.0,
// taken under MIT; see NOTICE and ATTRIBUTION.md): where an object stands, from its own place, its deltas and its parents.

import type { View } from "./file.js";

/** Row by row, 4×4, for a point as a column. */
export type Mat = readonly number[];

export const IDENTITY: Mat = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

export function mul(a: Mat, b: Mat): Mat {
  const out = new Array<number>(16).fill(0);
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) for (let k = 0; k < 4; k++) out[4 * r + c]! += a[4 * r + k]! * b[4 * k + c]!;
  return out;
}

export const translation = (x: number, y: number, z: number): Mat => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1];
export const scaling = (by: number): Mat => [by, 0, 0, 0, 0, by, 0, 0, 0, 0, by, 0, 0, 0, 0, 1];

export function apply(m: Mat, x: number, y: number, z: number): [number, number, number] {
  return [m[0]! * x + m[1]! * y + m[2]! * z + m[3]!, m[4]! * x + m[5]! * y + m[6]! * z + m[7]!, m[8]! * x + m[9]! * y + m[10]! * z + m[11]!];
}

function determinant(m: Mat): number {
  const [a, b, c, , d, e, f, , g, h, i] = m as number[];
  return a! * (e! * i! - f! * h!) - b! * (d! * i! - f! * g!) + c! * (d! * h! - e! * g!);
}

/** The inverse of a move, turn and scale; null for one that flattens. */
export function inverse(m: Mat): Mat | null {
  const det = determinant(m);
  if (!Number.isFinite(det) || Math.abs(det) < 1e-30) return null;
  const [a, b, c, x, d, e, f, y, g, h, i, z] = m as number[];
  const r = [e! * i! - f! * h!, c! * h! - b! * i!, b! * f! - c! * e!, f! * g! - d! * i!, a! * i! - c! * g!, c! * d! - a! * f!, d! * h! - e! * g!, b! * g! - a! * h!, a! * e! - b! * d!].map((v) => v / det);
  const at = (k: number) => -(r[3 * k]! * x! + r[3 * k + 1]! * y! + r[3 * k + 2]! * z!);
  return [r[0]!, r[1]!, r[2]!, at(0), r[3]!, r[4]!, r[5]!, at(1), r[6]!, r[7]!, r[8]!, at(2), 0, 0, 0, 1];
}

/** A matrix as Blender stores one: column by column. */
export function stored(v: View, name: string): Mat {
  const n = v.nums(name, 16);
  return Array.from({ length: 16 }, (_, i) => n[4 * (i % 4) + Math.floor(i / 4)]!);
}

function about(axis: number, angle: number): Mat {
  const m = [...IDENTITY], s = Math.sin(angle), c = Math.cos(angle), a = (axis + 1) % 3, b = (axis + 2) % 3;
  m[4 * a + a] = c;
  m[4 * a + b] = -s;
  m[4 * b + a] = s;
  m[4 * b + b] = c;
  return m;
}

function quaternion(q: readonly number[]): Mat {
  const norm = Math.hypot(...q);
  if (!(norm > 1e-12)) return IDENTITY;
  const [w, x, y, z] = q.map((v) => v / norm) as [number, number, number, number];
  return [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w), 0, 2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w), 0, 2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y), 0, 0, 0, 0, 1];
}

function axisAngle(axis: readonly number[], angle: number): Mat {
  const length = Math.hypot(...axis), half = angle / 2;
  return length > 1e-12 ? quaternion([Math.cos(half), ...axis.map((v) => (v / length) * Math.sin(half))]) : IDENTITY;
}

const ORDERS = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]] as const;

/** Angles about x, y and z as a turn, in the order `mode` (1 to 6) names. */
function euler(angles: readonly number[], mode = 1): Mat {
  return (ORDERS[mode - 1] ?? ORDERS[0]).reduce<Mat>((m, axis) => mul(about(axis, angles[axis]!), m), IDENTITY);
}

/** An object's own place beside its parent. */
export function local(ob: View): Mat {
  const loc = ob.nums("loc", 3), size = ob.nums("size", 3);
  const dloc = ob.has("dloc") ? ob.nums("dloc", 3) : [0, 0, 0];
  // Before 2.60 the scale's delta was added (`dsize`); 0 then meant none.
  const dscale = ob.has("dscale") ? ob.nums("dscale", 3) : [1, 1, 1];
  const mode = ob.num("rotmode", 1);
  let turn: Mat;
  if (mode === -1) {
    turn = mul(ob.has("drotAxis") ? axisAngle(ob.nums("drotAxis", 3), ob.num("drotAngle", 0)) : IDENTITY, axisAngle(ob.nums("rotAxis", 3), ob.num("rotAngle")));
  } else if (mode === 0) turn = mul(ob.has("dquat") ? quaternion(ob.nums("dquat", 4)) : IDENTITY, quaternion(ob.nums("quat", 4)));
  else turn = mul(euler(ob.nums("drot", 3), mode), euler(ob.nums("rot", 3), mode));
  const m = [...turn];
  for (let c = 0; c < 3; c++) {
    for (let r = 0; r < 3; r++) m[4 * r + c]! *= size[c]! * dscale[c]!;
    m[4 * c + 3] = loc[c]! + dloc[c]!;
  }
  return m;
}
