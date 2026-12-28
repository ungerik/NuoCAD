// The modifiers a .blend keeps apart from the mesh they change, worked out here as Blender would on opening the file:
// Mirror, Array, Solidify and Subdivision Surface. Mirror is ported from solidcraft crates/io/src/blend/mesh/mirror.rs at
// 0b976da3bc24 (MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md), widened from quads to any face. The
// other three are written from Blender's manual and the published rules of Catmull and Clark's surface with the sharp
// edges of DeRose, Kass and Truong; none of Blender's own code (GPL) was used.

import type { View } from "./file.js";
import { apply, inverse, mul, translation, type Mat } from "./matrix.js";
import { edgeEnds, edgeKey, faceCount, type Poly } from "./mesh.js";

/** A mesh that would grow past this many corners is subdivided less, and repeated fewer times. */
export const MAX_CORNERS = 6_000_000;

/** Faces gathered one by one, each corner with its vertex and its values taken from corners of another mesh. */
class Faces {
  readonly starts: number[] = [0];
  readonly corners: number[] = [];
  readonly slots: number[] = [];
  readonly uvs: number[] | null;
  readonly colors: number[] | null;
  constructor(private readonly from: Poly) {
    this.uvs = from.uvs && [];
    this.colors = from.colors && [];
  }
  /** A corner at `vertex` with what corner `a` of the source has, or a point `t` of the way from it to corner `b`. */
  corner(vertex: number, a: number, b = a, t = 0): void {
    this.corners.push(vertex);
    const { uvs, colors } = this.from;
    if (this.uvs) for (let k = 0; k < 2; k++) this.uvs.push(uvs![2 * a + k]! * (1 - t) + uvs![2 * b + k]! * t);
    if (this.colors) for (let k = 0; k < 3; k++) this.colors.push(Math.round(colors![3 * a + k]! * (1 - t) + colors![3 * b + k]! * t));
  }
  close(slot: number): void {
    this.starts.push(this.corners.length);
    this.slots.push(slot);
  }
  /** The face begun and not closed is dropped. */
  drop(): void {
    const n = this.starts[this.starts.length - 1]!;
    this.corners.length = n;
    if (this.uvs) this.uvs.length = 2 * n;
    if (this.colors) this.colors.length = 3 * n;
  }
  mesh(points: Float64Array, creases: Map<number, number>, corner: Map<number, number>): Poly {
    return { points, starts: Int32Array.from(this.starts), corners: Int32Array.from(this.corners), slots: Int32Array.from(this.slots), uvs: this.uvs && Float32Array.from(this.uvs), colors: this.colors && Uint8Array.from(this.colors), creases, corner };
  }
}

function placed(m: Poly, by: Mat): Poly {
  const points = new Float64Array(m.points.length);
  for (let i = 0; i < points.length; i += 3) points.set(apply(by, m.points[i]!, m.points[i + 1]!, m.points[i + 2]!), i);
  return { ...m, points };
}

// Mirror

export interface Mirror {
  readonly axes: readonly [boolean, boolean, boolean];
  /** Per axis: cut the mesh at the plane first, keeping the positive side, or the negative one. */
  readonly bisect: readonly [boolean, boolean, boolean];
  readonly flip: readonly [boolean, boolean, boolean];
  readonly merge: boolean;
  readonly tolerance: number;
  readonly bisectTolerance: number;
  readonly mirrorU: boolean;
  readonly mirrorV: boolean;
  /** From the object's space into that of the object it is mirrored at. */
  readonly frame: Mat;
}

export function mirrorOf(md: View, frame: Mat): Mirror {
  const flag = md.num("flag"), bits = (from: number) => [0, 1, 2].map((i) => (flag & (from << i)) !== 0) as [boolean, boolean, boolean];
  return { axes: bits(8), bisect: bits(256), flip: bits(2048), merge: !(flag & 128), tolerance: md.num("tolerance"), bisectTolerance: md.num("bisect_threshold", 0.001), mirrorU: (flag & 2) !== 0, mirrorV: (flag & 4) !== 0, frame };
}

export function mirror(mesh: Poly, how: Mirror): Poly {
  const back = inverse(how.frame);
  if (!back) return mesh;
  let m = placed(mesh, how.frame);
  for (const axis of [0, 1, 2] as const) {
    if (!how.axes[axis]) continue;
    // Distances are the object's; the mirroring object's frame may be of another size.
    const size = Math.hypot(back[axis]!, back[4 + axis]!, back[8 + axis]!) || 1;
    if (how.bisect[axis]) m = clip(m, axis, how.flip[axis], how.bisectTolerance / size);
    m = reflect(m, axis, how.merge ? how.tolerance / 2 / size : 0, how.mirrorU, how.mirrorV);
  }
  return placed(m, back);
}

function reflect(m: Poly, axis: number, seam: number, mirrorU: boolean, mirrorV: boolean): Poly {
  const n = m.points.length / 3, ids = new Int32Array(n), points = Array.from(m.points);
  for (let i = 0; i < n; i++) {
    if (Math.abs(m.points[3 * i + axis]!) < seam) {
      points[3 * i + axis] = 0;
      ids[i] = i;
    } else {
      ids[i] = points.length / 3;
      for (let k = 0; k < 3; k++) points.push(k === axis ? -m.points[3 * i + k]! : m.points[3 * i + k]!);
    }
  }
  const out = new Faces(m);
  for (let f = 0; f < faceCount(m); f++) {
    for (let c = m.starts[f]!; c < m.starts[f + 1]!; c++) out.corner(m.corners[c]!, c);
    out.close(m.slots[f]!);
  }
  const first = out.corners.length;
  for (let f = 0; f < faceCount(m); f++) {
    let own = true;
    for (let c = m.starts[f + 1]! - 1; c >= m.starts[f]!; c--) {
      if (ids[m.corners[c]!] !== m.corners[c]) own = false;
      out.corner(ids[m.corners[c]!]!, c);
    }
    // A face in the plane is its own mirror image.
    if (own) out.drop();
    else out.close(m.slots[f]!);
  }
  if (out.uvs) for (let c = first; c < out.corners.length; c++) {
    if (mirrorU) out.uvs[2 * c] = 1 - out.uvs[2 * c]!;
    if (mirrorV) out.uvs[2 * c + 1] = 1 - out.uvs[2 * c + 1]!;
  }
  const creases = new Map(m.creases), corner = new Map(m.corner);
  for (const [key, s] of m.creases) {
    const [a, b] = edgeEnds(key), k = edgeKey(ids[a]!, ids[b]!);
    creases.set(k, Math.max(s, creases.get(k) ?? 0));
  }
  for (const [v, s] of m.corner) corner.set(ids[v]!, Math.max(s, corner.get(ids[v]!) ?? 0));
  return out.mesh(Float64Array.from(points), creases, corner);
}

/** The part of the mesh on one side of a plane through the origin, open where it was cut. */
function clip(mesh: Poly, axis: number, negative: boolean, snap: number): Poly {
  const m = { ...mesh, points: mesh.points.slice() };
  for (let i = axis; i < m.points.length; i += 3) if (Math.abs(m.points[i]!) <= snap) m.points[i] = 0;
  const points = Array.from(m.points), cuts = new Map<number, number>();
  const distance = (v: number) => (negative ? -m.points[3 * v + axis]! : m.points[3 * v + axis]!);
  const out = new Faces(m);
  for (let f = 0; f < faceCount(m); f++) {
    const from = m.starts[f]!, n = m.starts[f + 1]! - from, begun = out.corners.length;
    for (let i = 0; i < n; i++) {
      const c = from + i, d = from + ((i + 1) % n), a = m.corners[c]!, b = m.corners[d]!, da = distance(a), db = distance(b);
      if (da >= 0) out.corner(a, c);
      if ((da > 0 && db < 0) || (da < 0 && db > 0)) {
        const key = edgeKey(a, b), t = da / (da - db);
        let cut = cuts.get(key);
        if (cut === undefined) {
          cuts.set(key, (cut = points.length / 3));
          for (let k = 0; k < 3; k++) points.push(k === axis ? 0 : m.points[3 * a + k]! * (1 - t) + m.points[3 * b + k]! * t);
        }
        out.corner(cut, c, d, t);
      }
    }
    if (new Set(out.corners.slice(begun)).size >= 3) out.close(m.slots[f]!);
    else out.drop();
  }
  const creases = new Map<number, number>();
  for (const [key, s] of m.creases) {
    const [a, b] = edgeEnds(key), cut = cuts.get(key);
    if (cut !== undefined) creases.set(edgeKey(distance(a) >= 0 ? a : b, cut), s);
    else if (distance(a) >= 0 && distance(b) >= 0) creases.set(key, s);
  }
  return packed(out.mesh(Float64Array.from(points), creases, m.corner), (v) => v >= m.points.length / 3 || distance(v) >= 0);
}

/** The mesh without the points `keep` refuses, none of which a face has: what comes after measures them too. */
function packed(m: Poly, keep: (v: number) => boolean): Poly {
  const to = new Int32Array(m.points.length / 3).fill(-1), points: number[] = [];
  for (let v = 0; v < to.length; v++) if (keep(v)) to[v] = points.push(m.points[3 * v]!, m.points[3 * v + 1]!, m.points[3 * v + 2]!) / 3 - 1;
  const creases = new Map([...m.creases].map(([key, s]) => {
    const [a, b] = edgeEnds(key);
    return [edgeKey(to[a]!, to[b]!), s] as const;
  }));
  return { ...m, points: Float64Array.from(points), corners: m.corners.map((v) => to[v]!), creases, corner: new Map([...m.corner].filter(([v]) => to[v]! >= 0).map(([v, s]) => [to[v]!, s])) };
}

// Array

export interface Repeat {
  readonly count: number;
  readonly step: Mat;
  /** Corners of neighbouring copies nearer than this become one; absent: none do. */
  readonly merge?: number;
  /** Of the last copy and the first as well. */
  readonly mergeEnds?: boolean;
}

/** Null for one as long as a curve, which is not measured here. */
export function arrayOf(md: View, mesh: Poly, offsetObject: Mat | null): Repeat | null {
  const kinds = md.num("offset_type"), flags = md.num("flags");
  const move = [0, 0, 0];
  if (kinds & 1) md.nums("offset", 3).forEach((v, k) => (move[k]! += v));
  if (kinds & 2) {
    const [lo, hi] = box(mesh.points);
    md.nums("scale", 3).forEach((v, k) => (move[k]! += v * (hi[k]! - lo[k]!)));
  }
  const step = kinds & 4 && offsetObject ? mul(translation(move[0]!, move[1]!, move[2]!), offsetObject) : translation(move[0]!, move[1]!, move[2]!);
  const along = Math.hypot(step[3]!, step[7]!, step[11]!), fit = md.num("fit_type");
  if (fit === 2) return null;
  const count = fit !== 1 ? md.num("count") : along > 1e-9 ? Math.floor((md.num("length") + 1e-6) / along) + 1 : 1;
  return { count: Math.max(1, count), step, ...(flags & 1 ? { merge: md.num("merge_dist"), mergeEnds: (flags & 2) !== 0 } : {}) };
}

/** The most pairs of points compared to join copies: a few seconds. A mesh smaller than the distance it merges at compares
 *  each of its points with each. */
export const MAX_PAIRS = 300_000_000;
/** How many of them are left for the modifiers of a file together, tries that came to nothing included. */
export interface Pairs {
  pairs: number;
}
/** What each modifier may compare in any case, so that one mesh does not keep all after it from being joined. */
const OWN_PAIRS = 1_000_000;

/** The copies, and how many there are: fewer than asked where they would grow past MAX_CORNERS. `apart`: they are too many
 *  and too fine to be joined. */
export function repeat(m: Poly, how: Repeat, left: Pairs = { pairs: MAX_PAIRS }): { mesh: Poly; count: number; apart?: true } {
  const n = m.points.length / 3, corners = m.corners.length, faces = faceCount(m);
  const count = Math.min(how.count, Math.max(1, Math.floor(MAX_CORNERS / Math.max(1, corners, n))));
  const points = new Float64Array(3 * n * count);
  let by: Mat = translation(0, 0, 0);
  for (let k = 0; k < count; k++) {
    points.set(placed(m, by).points, 3 * n * k);
    by = mul(by, how.step);
  }
  const tiled = <T extends Int32Array | Float32Array | Uint8Array>(a: T, add = 0): T => {
    const out = new (a.constructor as new (n: number) => T)(a.length * count);
    for (let k = 0; k < count; k++) for (let i = 0; i < a.length; i++) out[k * a.length + i] = a[i]! + k * add;
    return out;
  };
  const starts = new Int32Array(faces * count + 1);
  for (let k = 0; k < count; k++) for (let f = 0; f < faces; f++) starts[k * faces + f + 1] = k * corners + m.starts[f + 1]!;
  const creases = new Map<number, number>(), corner = new Map<number, number>();
  for (let k = 0; k < count; k++) {
    for (const [key, s] of m.creases) {
      const [a, b] = edgeEnds(key);
      creases.set(edgeKey(a + k * n, b + k * n), s);
    }
    for (const [v, s] of m.corner) corner.set(v + k * n, s);
  }
  const all: Poly = { points, starts, corners: tiled(m.corners, n), slots: tiled(m.slots), uvs: m.uvs && tiled(m.uvs), colors: m.colors && tiled(m.colors), creases, corner };
  if (how.merge === undefined || count < 2) return { mesh: all, count };
  const to = Int32Array.from({ length: n * count }, (_, i) => i);
  const had = Math.max(0, left.pairs), own = { pairs: had + OWN_PAIRS };
  for (let k = 1; k < count; k++) joinCopies(points, n, k - 1, k, how.merge, to, own);
  if (how.mergeEnds && count > 2) joinCopies(points, n, count - 1, 0, how.merge, to, own, true);
  left.pairs = Math.min(had, own.pairs);
  if (own.pairs < 0) return { mesh: all, count, apart: true };
  return { mesh: welded(all, to), count };
}

/** Maps each vertex of copy `b` onto the nearest of copy `a` within `gap`. */
function joinCopies(p: Float64Array, n: number, a: number, b: number, gap: number, to: Int32Array, left: Pairs, ends = false): void {
  const cell = Math.max(gap, 1e-9), key = (x: number, y: number, z: number) => `${x} ${y} ${z}`;
  const at = (i: number) => [0, 1, 2].map((k) => Math.floor(p[3 * i + k]! / cell)) as [number, number, number];
  const grid = new Map<string, number[]>();
  for (let i = a * n; i < (a + 1) * n; i++) {
    const k = key(...at(i)), own = grid.get(k);
    if (own) own.push(i);
    else grid.set(k, [i]);
  }
  for (let i = b * n; i < (b + 1) * n; i++) {
    const [x, y, z] = at(i);
    let best = -1, near = gap;
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      const close = grid.get(key(x + dx, y + dy, z + dz)) ?? [];
      if ((left.pairs -= close.length) < 0) return;
      for (const j of close) {
        const d = Math.hypot(p[3 * i]! - p[3 * j]!, p[3 * i + 1]! - p[3 * j + 1]!, p[3 * i + 2]! - p[3 * j + 2]!);
        if (d <= near) (near = d), (best = j);
      }
    }
    if (best < 0) continue;
    if (ends) to[best] = to[i]!;
    else to[i] = to[best]!;
  }
}

/** The mesh with each vertex replaced by the one `to` names, without the faces that collapse. */
function welded(m: Poly, to: Int32Array): Poly {
  const of = (v: number) => {
    for (let k = 0; k < 64 && to[v] !== v; k++) v = to[v]!;
    return v;
  };
  const out = new Faces(m);
  for (let f = 0; f < faceCount(m); f++) {
    const a = m.starts[f]!, b = m.starts[f + 1]!, n = b - a;
    let kept = 0;
    for (let c = a; c < b; c++) {
      const v = of(m.corners[c]!);
      if (v === of(m.corners[a + ((c - a + n - 1) % n)]!)) continue;
      out.corner(v, c);
      kept++;
    }
    if (kept >= 3) out.close(m.slots[f]!);
    else out.drop();
  }
  const creases = new Map<number, number>(), corner = new Map<number, number>();
  for (const [key, s] of m.creases) {
    const [a, b] = edgeEnds(key).map(of) as [number, number];
    if (a !== b) creases.set(edgeKey(a, b), Math.max(s, creases.get(edgeKey(a, b)) ?? 0));
  }
  for (const [v, s] of m.corner) corner.set(of(v), s);
  return out.mesh(m.points, creases, corner);
}

function box(p: Float64Array): [number[], number[]] {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i++) {
    lo[i % 3] = Math.min(lo[i % 3]!, p[i]!);
    hi[i % 3] = Math.max(hi[i % 3]!, p[i]!);
  }
  return p.length ? [lo, hi] : [[0, 0, 0], [0, 0, 0]];
}

// Solidify

export interface Thickness {
  readonly thickness: number;
  /** -1: the mesh is the outer side; 1: the inner one; 0: the middle. */
  readonly offset: number;
  readonly even: boolean;
  readonly rim: boolean;
  /** The second side; without it ("Only Rim") the mesh keeps its faces and gets a rim. */
  readonly shell: boolean;
  readonly flip: boolean;
  readonly slot: number;
  readonly rimSlot: number;
}

export function thicknessOf(md: View): Thickness {
  const flag = md.num("flag");
  return { thickness: md.num("offset"), offset: md.num("offset_fac", -1), even: (flag & 2) !== 0, rim: (flag & 1) !== 0, shell: (flag & 17) !== 17, flip: (flag & 8) !== 0, slot: md.num("mat_ofs", 0), rimSlot: md.num("mat_ofs_rim", 0) };
}

/** `slots`: how many materials the mesh has, which a shell's own material stays within. */
export function solidify(m: Poly, how: Thickness, slots: number): Poly {
  if (!how.thickness || !faceCount(m)) return m;
  const n = m.points.length / 3, normals = new Float64Array(3 * n), faceNormals = new Float64Array(3 * faceCount(m));
  const angles: [vertex: number, face: number, angle: number][] = [];
  const at = (v: number) => [m.points[3 * v]!, m.points[3 * v + 1]!, m.points[3 * v + 2]!] as const;
  for (let f = 0; f < faceCount(m); f++) {
    const a = m.starts[f]!, count = m.starts[f + 1]! - a;
    const normal = [0, 0, 0];
    for (let i = 0; i < count; i++) {
      const p = at(m.corners[a + i]!), q = at(m.corners[a + ((i + 1) % count)]!);
      normal[0]! += (p[1] - q[1]) * (p[2] + q[2]);
      normal[1]! += (p[2] - q[2]) * (p[0] + q[0]);
      normal[2]! += (p[0] - q[0]) * (p[1] + q[1]);
    }
    const length = Math.hypot(...normal) || 1;
    for (let k = 0; k < 3; k++) faceNormals[3 * f + k] = normal[k]! / length;
    for (let i = 0; i < count; i++) {
      const v = m.corners[a + i]!, p = at(v), q = at(m.corners[a + ((i + 1) % count)]!), r = at(m.corners[a + ((i + count - 1) % count)]!);
      const e = [q[0] - p[0], q[1] - p[1], q[2] - p[2]], g = [r[0] - p[0], r[1] - p[1], r[2] - p[2]];
      const cos = (e[0]! * g[0]! + e[1]! * g[1]! + e[2]! * g[2]!) / (Math.hypot(...e) * Math.hypot(...g) || 1);
      const angle = Math.acos(Math.max(-1, Math.min(1, cos)));
      angles.push([v, f, angle]);
      for (let k = 0; k < 3; k++) normals[3 * v + k]! += faceNormals[3 * f + k]! * angle;
    }
  }
  for (let v = 0; v < n; v++) {
    const length = Math.hypot(normals[3 * v]!, normals[3 * v + 1]!, normals[3 * v + 2]!) || 1;
    for (let k = 0; k < 3; k++) normals[3 * v + k]! /= length;
  }
  // Even thickness: a corner between slanted faces moves further, so each face moves by the whole thickness.
  const reach = new Float64Array(n).fill(1);
  if (how.even) {
    const sum = new Float64Array(n), weight = new Float64Array(n);
    for (const [v, f, angle] of angles) {
      const cos = normals[3 * v]! * faceNormals[3 * f]! + normals[3 * v + 1]! * faceNormals[3 * f + 1]! + normals[3 * v + 2]! * faceNormals[3 * f + 2]!;
      sum[v]! += angle * Math.max(cos, 0.05);
      weight[v]! += angle;
    }
    for (let v = 0; v < n; v++) if (weight[v]) reach[v] = weight[v]! / sum[v]!;
  }
  const a = (how.thickness * (1 + how.offset)) / 2, b = a - how.thickness;
  const out = Math.max(a, b), inn = Math.min(a, b);
  const points = new Float64Array(6 * n);
  for (let v = 0; v < n; v++) for (let k = 0; k < 3; k++) {
    const move = normals[3 * v + k]! * reach[v]!;
    points[3 * v + k] = m.points[3 * v + k]! + out * move;
    points[3 * (n + v) + k] = m.points[3 * v + k]! + inn * move;
  }
  const slotOf = (own: number, by: number) => Math.max(0, Math.min(Math.max(0, slots - 1), own + by));
  const turned = how.flip;
  const faces = new Faces(m);
  const uses = new Map<number, { count: number; c: number; d: number; f: number }>();
  for (let f = 0; f < faceCount(m); f++) {
    const s = m.starts[f]!, e = m.starts[f + 1]!;
    for (let c = s; c < e; c++) {
      const d = c + 1 < e ? c + 1 : s, key = edgeKey(m.corners[c]!, m.corners[d]!), use = uses.get(key);
      if (use) use.count++;
      else uses.set(key, { count: 1, c, d, f });
    }
    const shell = (inner: boolean) => {
      // The mesh's own faces are the outer side, or with Flip the inner one, whichever way the thickness goes. The other
      // side is new and may have another material.
      const isNew = inner !== turned;
      if (isNew && !how.shell) return;
      // The inner side faces the other way.
      for (let i = 0; i < e - s; i++) {
        const c = inner !== turned ? e - 1 - i : s + i;
        faces.corner(m.corners[c]! + (inner ? n : 0), c);
      }
      faces.close(isNew ? slotOf(m.slots[f]!, how.slot) : m.slots[f]!);
    };
    shell(false);
    shell(true);
  }
  if (how.rim) for (const { count, c, d, f } of uses.values()) {
    if (count !== 1) continue;
    const p = m.corners[c]!, q = m.corners[d]!;
    const quad: [number, number][] = [[p, c], [p + n, c], [q + n, d], [q, d]];
    if (turned) quad.reverse();
    for (const [v, from] of quad) faces.corner(v, from);
    faces.close(slotOf(m.slots[f]!, how.rimSlot));
  }
  const creases = new Map<number, number>(), corner = new Map<number, number>();
  for (const [key, s] of m.creases) {
    const [p, q] = edgeEnds(key);
    creases.set(key, s);
    creases.set(edgeKey(p + n, q + n), s);
  }
  for (const [v, s] of m.corner) corner.set(v, s), corner.set(v + n, s);
  return faces.mesh(points, creases, corner);
}

// Subdivision Surface

export interface Subdivision {
  readonly levels: number;
  /** Catmull and Clark's smooth surface, or faces split where they are. */
  readonly smooth: boolean;
  readonly useCreases: boolean;
  /** An open mesh's corner with one face stays a corner. */
  readonly keepCorners: boolean;
}

export function subdivisionOf(md: View): Subdivision {
  return { levels: Math.max(0, Math.min(11, md.num("levels"))), smooth: md.num("subdivType") === 0, useCreases: !md.has("flags") || (md.num("flags") & 16) !== 0, keepCorners: md.num("boundary_smooth", 0) === 1 };
}

/** The mesh subdivided, and at how many levels: fewer than asked where it would grow past MAX_CORNERS. */
export function subdivide(mesh: Poly, how: Subdivision): { mesh: Poly; levels: number } {
  let m: Poly = how.useCreases ? mesh : { ...mesh, creases: new Map(), corner: new Map() }, done = 0;
  while (done < how.levels && 4 * m.corners.length <= MAX_CORNERS) (m = once(m, how)), done++;
  if (done && how.smooth) m = { ...m, points: onSurface(m, how) };
  return { mesh: m, levels: done };
}

interface Edges {
  readonly count: number;
  /** Per corner: the edge to the next corner of its face. */
  readonly of: Int32Array;
  readonly ends: Int32Array;
  readonly faces: Uint8Array;
  readonly sharp: Float64Array;
}

function edgesOf(m: Poly): Edges {
  const known = new Map<number, number>(), of = new Int32Array(m.corners.length), ends: number[] = [], faces: number[] = [], sharp: number[] = [];
  for (let f = 0; f < faceCount(m); f++)
    for (let c = m.starts[f]!, e = m.starts[f + 1]!; c < e; c++) {
      const a = m.corners[c]!, b = m.corners[c + 1 < e ? c + 1 : m.starts[f]!]!, key = edgeKey(a, b);
      let n = known.get(key);
      if (n === undefined) {
        known.set(key, (n = faces.length));
        ends.push(a, b);
        faces.push(0);
        sharp.push(m.creases.get(key) ?? 0);
      }
      faces[n] = Math.min(255, faces[n]! + 1);
      of[c] = n;
    }
  // An edge of one face is the mesh's border, one of three or more a fold: both stay as sharp as can be.
  for (let n = 0; n < faces.length; n++) if (faces[n] !== 2) sharp[n] = Infinity;
  return { count: faces.length, of, ends: Int32Array.from(ends), faces: Uint8Array.from(faces), sharp: Float64Array.from(sharp) };
}

/** Per vertex: how many edges and faces meet there, its two sharp neighbours, and the sum of its edges' far ends. */
function around(m: Poly, e: Edges, keepCorners: boolean) {
  const n = m.points.length / 3, edges = new Int32Array(n), faces = new Int32Array(n), sharp = new Int32Array(n), least = new Float64Array(n).fill(Infinity);
  const next = new Int32Array(2 * n).fill(-1);
  for (let k = 0; k < e.count; k++)
    for (let s = 0; s < 2; s++) {
      const v = e.ends[2 * k + s]!, w = e.ends[2 * k + 1 - s]!;
      edges[v]!++;
      if (e.sharp[k]! > 0) {
        if (sharp[v]! < 2) next[2 * v + sharp[v]!] = w;
        sharp[v]!++;
        least[v] = Math.min(least[v]!, e.sharp[k]!);
      }
    }
  for (const v of m.corners) faces[v]!++;
  const ring = new Float64Array(3 * n), p = m.points;
  for (let i = 0; i < e.count; i++) for (let s = 0; s < 2; s++) for (let k = 0; k < 3; k++) ring[3 * e.ends[2 * i + s]! + k]! += p[3 * e.ends[2 * i + 1 - s]! + k]!;
  /** How much a vertex is a fixed corner (0 to 1), and else how much it follows its two sharp edges. */
  const hold = (v: number): { corner: number; crease: number } => {
    const own = m.corner.get(v) ?? 0;
    const corner = own > 0 ? Math.min(1, own) : 0;
    if (sharp[v]! > 2) return { corner: Math.max(corner, Math.min(1, least[v]!)), crease: 0 };
    if (keepCorners && faces[v] === 1 && sharp[v] === 2) return { corner: 1, crease: 0 };
    return { corner, crease: sharp[v] === 2 ? Math.min(1, least[v]!) : 0 };
  };
  return { edges, faces, next, ring, hold };
}

function once(m: Poly, how: Subdivision): Poly {
  const n = m.points.length / 3, F = faceCount(m), e = edgesOf(m), p = m.points;
  const points = new Float64Array(3 * (n + e.count + F));
  const facePoint = 3 * (n + e.count);
  for (let f = 0; f < F; f++) {
    const a = m.starts[f]!, b = m.starts[f + 1]!;
    for (let c = a; c < b; c++) for (let k = 0; k < 3; k++) points[facePoint + 3 * f + k]! += p[3 * m.corners[c]! + k]! / (b - a);
  }
  const besides = new Float64Array(3 * e.count);
  for (let f = 0; f < F; f++) for (let c = m.starts[f]!; c < m.starts[f + 1]!; c++) for (let k = 0; k < 3; k++) besides[3 * e.of[c]! + k]! += points[facePoint + 3 * f + k]!;
  for (let i = 0; i < e.count; i++) {
    const a = e.ends[2 * i]!, b = e.ends[2 * i + 1]!, s = how.smooth ? Math.min(1, e.sharp[i]!) : 1;
    for (let k = 0; k < 3; k++) {
      const middle = (p[3 * a + k]! + p[3 * b + k]!) / 2;
      points[3 * (n + i) + k] = s >= 1 ? middle : s * middle + (1 - s) * ((2 * middle + besides[3 * i + k]!) / 4);
    }
  }
  if (!how.smooth) points.set(p, 0);
  else {
    // Q/n + 2R/n + (n-3)P/n, with the edges' far ends summed for R.
    const at = around(m, e, how.keepCorners);
    const middle = new Float64Array(3 * n);
    for (let f = 0; f < F; f++) for (let c = m.starts[f]!; c < m.starts[f + 1]!; c++) for (let k = 0; k < 3; k++) middle[3 * m.corners[c]! + k]! += points[facePoint + 3 * f + k]!;
    for (let v = 0; v < n; v++) {
      const E = at.edges[v]!, faces = at.faces[v]!;
      if (!faces) {
        for (let k = 0; k < 3; k++) points[3 * v + k] = p[3 * v + k]!;
        continue;
      }
      const { corner, crease } = at.hold(v), a = at.next[2 * v]!, b = at.next[2 * v + 1]!;
      for (let k = 0; k < 3; k++) {
        const own = p[3 * v + k]!;
        const soft = ((E - 2) * own + at.ring[3 * v + k]! / E + middle[3 * v + k]! / faces) / E;
        const bent = crease ? (6 * own + p[3 * a + k]! + p[3 * b + k]!) / 8 : 0;
        points[3 * v + k] = corner * own + (1 - corner) * (crease * bent + (1 - crease) * soft);
      }
    }
  }
  const N = m.corners.length;
  const corners = new Int32Array(4 * N), starts = Int32Array.from({ length: N + 1 }, (_, i) => 4 * i), slots = new Int32Array(N);
  const uvs = m.uvs && new Float32Array(8 * N), colors = m.colors && new Uint8Array(12 * N);
  const spread = (from: Float32Array | Uint8Array, to: Float32Array | Uint8Array, width: number, c: number, next: number, last: number, a: number, b: number) => {
    for (let k = 0; k < width; k++) {
      const own = from[width * c + k]!;
      let sum = 0;
      for (let d = a; d < b; d++) sum += from[width * d + k]!;
      to[4 * width * c + k] = own;
      to[4 * width * c + width + k] = (own + from[width * next + k]!) / 2;
      to[4 * width * c + 2 * width + k] = sum / (b - a);
      to[4 * width * c + 3 * width + k] = (own + from[width * last + k]!) / 2;
    }
  };
  for (let f = 0; f < F; f++) {
    const a = m.starts[f]!, b = m.starts[f + 1]!;
    for (let c = a; c < b; c++) {
      const next = c + 1 < b ? c + 1 : a, last = c > a ? c - 1 : b - 1;
      corners.set([m.corners[c]!, n + e.of[c]!, n + e.count + f, n + e.of[last]!], 4 * c);
      slots[c] = m.slots[f]!;
      if (uvs) spread(m.uvs!, uvs, 2, c, next, last, a, b);
      if (colors) spread(m.colors!, colors, 3, c, next, last, a, b);
    }
  }
  const creases = new Map<number, number>(), corner = new Map<number, number>();
  for (let i = 0; i < e.count; i++) {
    const s = e.sharp[i]! - 1;
    if (s > 0 && Number.isFinite(s)) for (const v of [e.ends[2 * i]!, e.ends[2 * i + 1]!]) creases.set(edgeKey(v, n + i), s);
  }
  for (const [v, s] of m.corner) if (s > 1) corner.set(v, s - 1);
  return { points, starts, corners, slots, uvs, colors, creases, corner };
}

/** Each vertex of a subdivided mesh (quads alone) where the endlessly subdivided surface has it, which Blender shows. */
function onSurface(m: Poly, how: Subdivision): Float64Array {
  const n = m.points.length / 3, p = m.points, e = edgesOf(m), at = around(m, e, how.keepCorners);
  const across = new Float64Array(3 * n), out = new Float64Array(p);
  for (let c = 0; c < m.corners.length; c++) {
    const opposite = m.corners[(c & ~3) + ((c + 2) & 3)]!;
    for (let k = 0; k < 3; k++) across[3 * m.corners[c]! + k]! += p[3 * opposite + k]!;
  }
  for (let v = 0; v < n; v++) {
    const N = at.edges[v]!;
    if (!at.faces[v]) continue;
    const { corner, crease } = at.hold(v), a = at.next[2 * v]!, b = at.next[2 * v + 1]!;
    for (let k = 0; k < 3; k++) {
      const own = p[3 * v + k]!;
      const soft = (N * N * own + 4 * at.ring[3 * v + k]! + across[3 * v + k]!) / (N * (N + 5));
      const bent = crease ? (4 * own + p[3 * a + k]! + p[3 * b + k]!) / 6 : 0;
      out[3 * v + k] = corner * own + (1 - corner) * (crease * bent + (1 - crease) * soft);
    }
  }
  return out;
}
