// Rigid placements as row-major 3×4 matrices (step A1, occurrences): the rotation in the first three columns, the
// translation in the fourth, the form upstream solidcraft's `occurrence.move` takes as `matrix` and `to_matrix`
// (entries 4, 8 and 12 are the translation). A placement maps a component's own coordinates into its parent's.

import type { Frame, Vec3 } from "./types.js";
import type { DisplayTessellation } from "../kernel/types.js";

/** A row-major 3×4 matrix: `[r00, r01, r02, tx, r10, r11, r12, ty, r20, r21, r22, tz]`. */
export type Mat34 = readonly number[];

export const IDENTITY_MAT: Mat34 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];

/** The largest translation a placement may hold, in mm (upstream `is_placement`: within 1e9 mm). */
export const MAX_PLACEMENT_MM = 1e9;
/** Maximum component / placement nesting depth (upstream `component.rs:655`). */
export const MAX_PLACEMENT_DEPTH = 64;
/** The default largest |RᵀR − I| a matrix may show and still count as a rotation (upstream `occurrence.move`'s
 *  `tolerance` default); at most `MAX_ROTATION_TOLERANCE`. */
export const ROTATION_TOLERANCE = 1e-9;
export const MAX_ROTATION_TOLERANCE = 1e-3;

/** `a · b`: `b` applied first. */
export function mulMat(a: Mat34, b: Mat34): Mat34 {
  const out: number[] = new Array(12);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 4; c++) {
      let v = a[r * 4 + 0]! * b[0 * 4 + c]! + a[r * 4 + 1]! * b[1 * 4 + c]! + a[r * 4 + 2]! * b[2 * 4 + c]!;
      if (c === 3) v += a[r * 4 + 3]!;
      out[r * 4 + c] = v;
    }
  }
  return out;
}

/** The inverse of a rigid (or reflected rigid) placement: Rᵀ and −Rᵀt. */
export function invertRigid(m: Mat34): Mat34 {
  const r = (i: number, j: number) => m[i * 4 + j]!;
  const t: Vec3 = [m[3]!, m[7]!, m[11]!];
  const out: number[] = new Array(12);
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) out[i * 4 + j] = r(j, i);
    out[i * 4 + 3] = -(r(0, i) * t[0] + r(1, i) * t[1] + r(2, i) * t[2]);
  }
  return out;
}

export function applyPoint(m: Mat34, p: Vec3): Vec3 {
  return [
    m[0]! * p[0] + m[1]! * p[1] + m[2]! * p[2] + m[3]!,
    m[4]! * p[0] + m[5]! * p[1] + m[6]! * p[2] + m[7]!,
    m[8]! * p[0] + m[9]! * p[1] + m[10]! * p[2] + m[11]!,
  ];
}

export function applyDir(m: Mat34, v: Vec3): Vec3 {
  return [m[0]! * v[0] + m[1]! * v[1] + m[2]! * v[2], m[4]! * v[0] + m[5]! * v[1] + m[6]! * v[2], m[8]! * v[0] + m[9]! * v[1] + m[10]! * v[2]];
}

/** A frame placed by `m`. */
export function placeFrame(m: Mat34, f: Frame): Frame {
  return { origin: applyPoint(m, f.origin), xDir: applyDir(m, f.xDir), yDir: applyDir(m, f.yDir), normal: applyDir(m, f.normal) };
}

export function translationMat(t: Vec3): Mat34 {
  return [1, 0, 0, t[0], 0, 1, 0, t[1], 0, 0, 1, t[2]];
}

/** A turn by `angleRad` radians about the line through `origin` along `axis` (right-handed), or null for a zero axis. */
export function rotationMat(axis: Vec3, angleRad: number, origin: Vec3 = [0, 0, 0]): Mat34 | null {
  const len = Math.hypot(axis[0], axis[1], axis[2]);
  if (!(len > 0) || !Number.isFinite(len)) return null;
  const [x, y, z] = [axis[0] / len, axis[1] / len, axis[2] / len];
  const c = Math.cos(angleRad), s = Math.sin(angleRad), k = 1 - c;
  const r = [
    c + x * x * k, x * y * k - z * s, x * z * k + y * s,
    y * x * k + z * s, c + y * y * k, y * z * k - x * s,
    z * x * k - y * s, z * y * k + x * s, c + z * z * k,
  ];
  const turn: Mat34 = [r[0]!, r[1]!, r[2]!, 0, r[3]!, r[4]!, r[5]!, 0, r[6]!, r[7]!, r[8]!, 0];
  return mulMat(translationMat(origin), mulMat(turn, translationMat([-origin[0], -origin[1], -origin[2]])));
}

/** The reflection across the plane through `origin` with normal `normal`, or null for a zero normal. */
export function reflectionMat(origin: Vec3, normal: Vec3): Mat34 | null {
  const len = Math.hypot(normal[0], normal[1], normal[2]);
  if (!(len > 0) || !Number.isFinite(len)) return null;
  const n: Vec3 = [normal[0] / len, normal[1] / len, normal[2] / len];
  const d = n[0] * origin[0] + n[1] * origin[1] + n[2] * origin[2];
  const out: number[] = new Array(12);
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) out[i * 4 + j] = (i === j ? 1 : 0) - 2 * n[i]! * n[j]!;
    out[i * 4 + 3] = 2 * d * n[i]!;
  }
  return out;
}

export function determinant(m: Mat34): number {
  return m[0]! * (m[5]! * m[10]! - m[6]! * m[9]!) - m[1]! * (m[4]! * m[10]! - m[6]! * m[8]!) + m[2]! * (m[4]! * m[9]! - m[5]! * m[8]!);
}

/** The largest entry of |RᵀR − I|. */
export function orthogonalityError(m: Mat34): number {
  let worst = 0;
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      const dot = m[i]! * m[j]! + m[4 + i]! * m[4 + j]! + m[8 + i]! * m[8 + j]!;
      worst = Math.max(worst, Math.abs(dot - (i === j ? 1 : 0)));
    }
  }
  return worst;
}

/** Whether `m` is a placement: twelve finite numbers, a rotation (no scale, shear or mirror) within `tolerance`, and a
 *  translation within `MAX_PLACEMENT_MM` (upstream `is_placement`). */
export function isPlacement(m: unknown, tolerance = ROTATION_TOLERANCE): m is Mat34 {
  if (!Array.isArray(m) || m.length !== 12 || m.some((x) => typeof x !== "number" || !Number.isFinite(x))) return false;
  if ([m[3], m[7], m[11]].some((t) => Math.abs(t as number) > MAX_PLACEMENT_MM)) return false;
  return orthogonalityError(m) <= tolerance && determinant(m) > 0;
}

/** The nearest rotation to `m`'s rotation part (Gram–Schmidt on the columns, x first), its translation kept: a matrix
 *  that is a rotation only up to rounding becomes one (upstream orthonormalises such a `matrix`). */
export function orthonormalised(m: Mat34): Mat34 {
  const col = (j: number): Vec3 => [m[j]!, m[4 + j]!, m[8 + j]!];
  const norm = (v: Vec3): Vec3 => {
    const l = Math.hypot(v[0], v[1], v[2]);
    return [v[0] / l, v[1] / l, v[2] / l];
  };
  const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const x = norm(col(0));
  const yRaw = col(1);
  const y = norm([yRaw[0] - dot(yRaw, x) * x[0], yRaw[1] - dot(yRaw, x) * x[1], yRaw[2] - dot(yRaw, x) * x[2]]);
  const z: Vec3 = [x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0]];
  return [x[0], y[0], z[0], m[3]!, x[1], y[1], z[1], m[7]!, x[2], y[2], z[2], m[11]!];
}

export function isIdentityMat(m: Mat34, eps = 0): boolean {
  return m.every((v, i) => Math.abs(v - IDENTITY_MAT[i]!) <= eps);
}

/** A placement read from a param: 12 numbers flat or as three rows of four, or 16 numbers (a 4×4 with `[0, 0, 0, 1]` as
 *  its last row), or null. Says nothing of whether it is rigid (isPlacement). */
export function readMat(v: unknown): Mat34 | null {
  if (!Array.isArray(v)) return null;
  const flat: unknown[] = v.length === 3 || v.length === 4 ? (v.every((r) => Array.isArray(r) && r.length === 4) ? (v as unknown[][]).flat() : v) : v;
  if (!flat.every((x) => typeof x === "number" && Number.isFinite(x))) return null;
  const nums = flat as number[];
  if (nums.length === 12) return [...nums];
  if (nums.length === 16) {
    if (Math.abs(nums[12]!) > 1e-12 || Math.abs(nums[13]!) > 1e-12 || Math.abs(nums[14]!) > 1e-12 || Math.abs(nums[15]! - 1) > 1e-12) return null;
    return nums.slice(0, 12);
  }
  return null;
}

/** What to say of a 4×4 written column by column (its translation in the fourth row) where a row-major one is read, or
 *  null when `v` is not one. It is still refused: a rotation alone reads the same both ways, so the layout can't be told
 *  from the numbers (upstream component_matrix::rigid_numbers, #33360). */
export function columnMajorProblem(v: unknown, tolerance = ROTATION_TOLERANCE): string | null {
  if (readMat(v) !== null || !Array.isArray(v)) return null;
  const flat = (v.length === 4 && v.every((r) => Array.isArray(r) && r.length === 4) ? (v as unknown[][]).flat() : v) as unknown[];
  if (flat.length !== 16) return null;
  if (!rigidPlacement(Array.from({ length: 16 }, (_, i) => flat[(i % 4) * 4 + Math.floor(i / 4)]), tolerance)) return null;
  return "is column-major (its translation is in the fourth row): a matrix here is row-major, its translation in the last entry of each of the first three rows; transpose it";
}

/** A rigid placement read from a param (flat 12, flat 16, nested 3×4 or 4×4), or null. */
export function rigidPlacement(v: unknown, tolerance = ROTATION_TOLERANCE): Mat34 | null {
  const m = readMat(v);
  return m && isPlacement(m, tolerance) ? m : null;
}

/** The axis (unit), angle (`angleRad`, radians, 0…π) and translation of a placement: what a reply and a dialog show. */
export function axisAngleOf(m: Mat34): { readonly axis: Vec3; readonly angleRad: number; readonly position: Vec3 } {
  const trace = m[0]! + m[5]! + m[10]!;
  const angleRad = Math.acos(Math.max(-1, Math.min(1, (trace - 1) / 2)));
  const position: Vec3 = [m[3]!, m[7]!, m[11]!];
  if (angleRad < 1e-12) return { axis: [0, 0, 1], angleRad: 0, position };
  let axis: Vec3 = [m[9]! - m[6]!, m[2]! - m[8]!, m[4]! - m[1]!];
  let len = Math.hypot(axis[0], axis[1], axis[2]);
  if (len < 1e-9) {
    // A half turn: the axis is the column of R + I with the largest norm.
    const cols: Vec3[] = [0, 1, 2].map((j) => [m[j]! + (j === 0 ? 1 : 0), m[4 + j]! + (j === 1 ? 1 : 0), m[8 + j]! + (j === 2 ? 1 : 0)] as Vec3);
    axis = cols.reduce((a, b) => (Math.hypot(...b) > Math.hypot(...a) ? b : a));
    len = Math.hypot(axis[0], axis[1], axis[2]);
  }
  return { axis: [axis[0] / len, axis[1] / len, axis[2] / len], angleRad, position };
}

/** A placement with rounding noise taken out, so the log stores what was meant: entries within 1e-12 of an integer
 *  become it. */
export function tidyMat(m: Mat34): Mat34 {
  return m.map((v) => {
    const r = Math.round(v);
    const out = Math.abs(v - r) < 1e-12 ? r : v;
    return out === 0 ? 0 : out; // no -0 in the log
  });
}

/** A display mesh where a placement puts it (step A1): positions, edge lines, face centres and edge midpoints moved,
 *  normals turned. A placement is rigid (det +1), so every triangle keeps its winding. */
export function placeTessellation(mesh: DisplayTessellation, placement: Mat34): DisplayTessellation {
  const m = placement as readonly [number, number, number, number, number, number, number, number, number, number, number, number];
  const points = (src: Float32Array): Float32Array => {
    const out = new Float32Array(src.length);
    for (let i = 0; i + 2 < src.length; i += 3) {
      const x = src[i]!, y = src[i + 1]!, z = src[i + 2]!;
      out[i] = m[0] * x + m[1] * y + m[2] * z + m[3];
      out[i + 1] = m[4] * x + m[5] * y + m[6] * z + m[7];
      out[i + 2] = m[8] * x + m[9] * y + m[10] * z + m[11];
    }
    return out;
  };
  const normals = new Float32Array(mesh.normals.length);
  for (let i = 0; i + 2 < mesh.normals.length; i += 3) {
    const x = mesh.normals[i]!, y = mesh.normals[i + 1]!, z = mesh.normals[i + 2]!;
    normals[i] = m[0] * x + m[1] * y + m[2] * z;
    normals[i + 1] = m[4] * x + m[5] * y + m[6] * z;
    normals[i + 2] = m[8] * x + m[9] * y + m[10] * z;
  }
  return {
    purpose: "display",
    positions: points(mesh.positions),
    normals,
    indices: mesh.indices,
    faces: mesh.faces.map((f) => ({ ...f, center: applyPoint(m, f.center) })),
    ...(mesh.paint ? { paint: mesh.paint } : {}),
    lines: points(mesh.lines),
    edges: mesh.edges.map((e) => ({ ...e, midpoint: applyPoint(m, e.midpoint) })),
  };
}
