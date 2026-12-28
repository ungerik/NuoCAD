// The drawing of a Section Analysis (src/ops/section.ts). Adapted from solidcraft crates/engine/src/view.rs
// (section_segments, scene_with_section), crates/viewport/src/hatch.rs and raster.rs at
// 0b976da3bc2406ccde5b057f049805e1a13a8ab6 (MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md): each
// body's display mesh cut by the section's planes, the cut closed with flat faces (caps), their outlines, and the hatch
// that tells the parts apart.
//
// The cut is made on the meshes themselves (upstream clips per pixel): a cut mesh has the faces and edges of the whole one,
// by the same indices, those cut away empty. So everything that reads a mesh follows the cut without knowing of it: the
// viewport, the software renderer, picks, labels, highlights and the 3D view in a chat. No DOM and no three.js.

import type { DisplayTessellation, Vec3 } from "../kernel/types.js";
import { add, cross, dot, len3, scale, sub } from "../geom/vec3.js";
import { sectionCuts, sectionHatchLine, sectionKeeps, sectionOn, sectionPlaneFrame, type SectionCut, type SectionState } from "../ops/section.js";
import type { SketchView } from "../ops/cadops.js";
import type { BodyView } from "../runtime/protocol.js";
import type { ViewScene } from "./scene.js";

/** The flat face that closes one body where one plane cuts it. */
export interface SectionCap {
  /** The section plane's id: it decides the hatch angle. */
  readonly plane: number;
  /** The unit normal, away from the material kept. */
  readonly normal: Vec3;
  /** xyz per vertex. */
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  /** Triangles, counter-clockwise as seen from the side cut away. */
  readonly indices: Uint32Array;
  /** The cut's outline as segment pairs in the plane, before the other planes cut it: what tells touching parts apart. */
  readonly outline: readonly (readonly [Vec3, Vec3])[];
}

/** A body's mesh cut by a section. */
export interface CutBody {
  readonly mesh: DisplayTessellation;
  readonly caps: readonly SectionCap[];
  /** The outlines of the caps and the lines where two of them meet, as segment pairs (xyz, xyz). */
  readonly lines: Float32Array;
}

/** What a scene shows of its section (sectionedScene). */
export interface DrawnSection {
  readonly state: SectionState;
  readonly bodies: ReadonlyMap<BodyView, CutBody>;
  /** The hatch of each body cut (hatchParts). */
  readonly hatches: ReadonlyMap<BodyView, number>;
}

// ---- Cutting one mesh -----------------------------------------------------------------------------------------------

/** A list of numbers that grows without an array of boxed ones. */
class Floats {
  data: Float32Array;
  length = 0;
  constructor(size: number) {
    this.data = new Float32Array(Math.max(size, 48));
  }
  push3(x: number, y: number, z: number): void {
    if (this.length + 3 > this.data.length) {
      const next = new Float32Array(this.data.length * 2);
      next.set(this.data);
      this.data = next;
    }
    this.data[this.length++] = x;
    this.data[this.length++] = y;
    this.data[this.length++] = z;
  }
  done(): Float32Array {
    return this.data.slice(0, this.length);
  }
}

const NO_FACES: readonly SectionCap[] = [];

/** The largest x, y and z of `positions`, either way: what the rounding of its 32-bit numbers grows with. */
function reach(positions: Float32Array): Vec3 {
  const m: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < positions.length; i++) {
    const v = positions[i]!, a = v < 0 ? -v : v, k = i % 3;
    if (a > m[k]!) m[k] = a;
  }
  return m;
}
const reaches = new WeakMap<DisplayTessellation, Vec3>();
/** How much of the coordinates `p` a distance from `cut` is made of: its rounding grows with that, and not with how far off
 *  along the plane they lie, nor the point the plane is given by. */
const across = (cut: SectionCut, p: Vec3): number => Math.abs(cut.normal[0] * p[0]) + Math.abs(cut.normal[1] * p[1]) + Math.abs(cut.normal[2] * p[2]) + Math.abs(dot(cut.normal, cut.origin));

const NONE: readonly number[] = [];

/** `list` with `more` after it. */
function joined<T extends Float32Array | Uint8Array>(list: T, more: readonly number[], Kind: new (length: number) => T): T {
  const out = new Kind(list.length + more.length);
  out.set(list);
  out.set(more, list.length);
  return out;
}

/** `mesh` as `cuts` leave it, closed where they cut when it is `closed` (a solid; a surface body has nothing inside to
 *  close). The mesh itself when no plane reaches it. */
export function cutMesh(mesh: DisplayTessellation, cuts: readonly SectionCut[], closed: boolean): CutBody {
  const P = mesh.positions, N = mesh.normals, I = mesh.indices, L = mesh.lines, count = P.length / 3;
  let to = reaches.get(mesh);
  if (to === undefined) reaches.set(mesh, (to = reach(P)));
  const most = to, far = Math.max(...most);
  // A vertex this near a plane lies on it: a few roundings of a 32-bit coordinate. One on the plane counts as kept.
  const tols = cuts.map((c) => 5e-7 * (1 + across(c, most)));
  /** Per plane that hides something: how far each vertex is on its hidden side, 0 on it. */
  const reached: { readonly cut: SectionCut; readonly tol: number; readonly d: Float64Array }[] = [];
  for (const [k, cut] of cuts.entries()) {
    const [nx, ny, nz] = cut.normal, at = dot(cut.normal, cut.origin), tol = tols[k]!;
    const d = new Float64Array(count);
    let hides = false;
    for (let i = 0, j = 0; i < count; i++, j += 3) {
      const v = nx * P[j]! + ny * P[j + 1]! + nz * P[j + 2]! - at;
      d[i] = v <= tol && v >= -tol ? 0 : v;
      if (v > tol) hides = true;
    }
    if (hides || (closed && lies(d, I))) reached.push({ cut, tol, d });
  }
  if (!reached.length) return { mesh, caps: NO_FACES, lines: new Float32Array(0) };

  // ---- The faces -----
  const positions = new Floats(P.length + 384), normals = new Floats(N.length + 384);
  positions.data.set(P), normals.data.set(N);
  positions.length = P.length, normals.length = N.length;
  const indices: number[] = [];
  // An imported mesh's places on its images and colours (paint.ts), for the corners the cut makes too.
  const uvs = mesh.paint?.uvs, colors = mesh.paint?.colors;
  const moreUvs: number[] = [], moreColors: number[] = [];
  /** A corner of a triangle being cut: its place, its normal, what it has of the paint and its index in the output. */
  type Corner = { readonly p: Vec3; readonly n: Vec3; readonly uv: readonly number[]; readonly rgb: readonly number[]; at: number };
  const corner = (i: number): Corner => ({ p: [P[3 * i]!, P[3 * i + 1]!, P[3 * i + 2]!], n: [N[3 * i]!, N[3 * i + 1]!, N[3 * i + 2]!], uv: uvs ? [uvs[2 * i]!, uvs[2 * i + 1]!] : NONE, rgb: colors ? [colors[3 * i]!, colors[3 * i + 1]!, colors[3 * i + 2]!] : NONE, at: i });
  const between = (h: Corner, k: Corner, dh: number, dk: number): Corner => {
    const t = dh / (dh - dk), mixed = (a: readonly number[], b: readonly number[]) => (a.length ? a.map((v, i) => v + (b[i]! - v) * t) : NONE);
    return { p: along(h.p, k.p, t), n: along(h.n, k.n, t), uv: mixed(h.uv, k.uv), rgb: mixed(h.rgb, k.rgb), at: -1 };
  };
  const faces = mesh.faces.map((f) => {
    const start = indices.length;
    for (let t = f.start; t < f.start + f.count; t += 3) {
      const a = I[t]!, b = I[t + 1]!, c = I[t + 2]!;
      let gone = false, crossed = false;
      for (const { cut, d } of reached) {
        const da = d[a]!, db = d[b]!, dc = d[c]!;
        // A triangle in the plane that faces into the material hidden: the cut's own face takes its place (in a solid; a
        // surface body gets none).
        if ((da >= 0 && db >= 0 && dc >= 0) && (da > 0 || db > 0 || dc > 0 || (closed && facesIn(P, a, b, c, cut.normal)))) {
          gone = true;
          break;
        }
        if (da > 0 || db > 0 || dc > 0) crossed = true;
      }
      if (gone) continue;
      if (!crossed) {
        indices.push(a, b, c);
        continue;
      }
      let poly: Corner[] = [corner(a), corner(b), corner(c)];
      for (const { cut, tol, d } of reached) {
        const dist = (q: Corner): number => {
          if (q.at >= 0 && q.at < count) return d[q.at]!;
          const v = dot(cut.normal, sub(q.p, cut.origin));
          return Math.abs(v) <= tol ? 0 : v;
        };
        poly = clip(poly, dist, between);
        if (poly.length < 3) break;
      }
      if (poly.length < 3) continue;
      for (const q of poly)
        if (q.at < 0) {
          q.at = positions.length / 3;
          positions.push3(...q.p);
          normals.push3(...q.n);
          moreUvs.push(...q.uv);
          moreColors.push(...q.rgb);
        }
      for (let k = 2; k < poly.length; k++) indices.push(poly[0]!.at, poly[k - 1]!.at, poly[k]!.at);
    }
    return { ...f, start, count: indices.length - start };
  });

  // ---- The edges -----
  const lines = new Floats(L.length);
  const planes = reached.map(({ cut, tol }) => ({ cut, tol }));
  const edges = mesh.edges.map((e) => {
    const start = lines.length / 3;
    for (let k = e.start; k + 1 < e.start + e.count; k += 2) {
      const cut = clipSegment([L[3 * k]!, L[3 * k + 1]!, L[3 * k + 2]!], [L[3 * k + 3]!, L[3 * k + 4]!, L[3 * k + 5]!], planes);
      if (cut) lines.push3(...cut[0]), lines.push3(...cut[1]);
    }
    return { ...e, start, count: lines.length / 3 - start };
  });

  // ---- The caps -----
  const caps: SectionCap[] = [], drawn = new Floats(0);
  if (closed)
    for (const [k, { cut, d }] of reached.entries()) {
      const frame = sectionPlaneFrame(cut.normal);
      const outline = crossing(P, I, d, cut.normal);
      if (!outline.length) continue;
      const others = planes.filter((_, j) => j !== k);
      const flat = fill(outline, cut, frame, 1e-6 * (1 + far));
      const body = new Floats(flat.length * 3), tris: number[] = [];
      for (let t = 0; t < flat.length; t += 3) {
        let poly = [flat[t]!, flat[t + 1]!, flat[t + 2]!];
        for (const [j, o] of others.entries()) {
          const on = (p: Vec3): number => {
            const v = dot(o.cut.normal, sub(p, o.cut.origin));
            return Math.abs(v) <= o.tol ? 0 : v;
          };
          const was = poly;
          poly = clip(poly, on, (h, q, dh, dq) => along(h, q, dh / (dh - dq)));
          // Where the other plane cut this cap, the two caps meet: that line is drawn once, with the earlier plane's cap.
          if (planes.indexOf(o) > k && poly.length > 1 && was.some((p) => on(p) > 0)) {
            for (let i = 0; i < poly.length; i++) {
              const p = poly[i]!, q = poly[(i + 1) % poly.length]!;
              if (on(p) !== 0 || on(q) !== 0) continue;
              const kept = clipSegment(p, q, others.filter((_, m) => m !== j));
              if (kept) drawn.push3(...kept[0]), drawn.push3(...kept[1]);
            }
          }
          if (poly.length < 3) break;
        }
        if (poly.length < 3) continue;
        const first = body.length / 3;
        for (const p of poly) body.push3(...p);
        for (let i = 2; i < poly.length; i++) tris.push(first, first + i - 1, first + i);
      }
      for (const [p, q] of outline) {
        const kept = clipSegment(p, q, others);
        if (kept) drawn.push3(...kept[0]), drawn.push3(...kept[1]);
      }
      const at = body.done(), normals = new Float32Array(at.length);
      for (let i = 0; i < normals.length; i += 3) normals.set(cut.normal, i);
      caps.push({ plane: cut.id, normal: cut.normal, positions: at, normals, indices: Uint32Array.from(tris), outline });
    }
  return { mesh: { ...mesh, positions: positions.done(), normals: normals.done(), indices: Uint32Array.from(indices), faces, lines: lines.done(), edges, ...(mesh.paint ? { paint: { ...mesh.paint, ...(uvs ? { uvs: joined(uvs, moreUvs, Float32Array) } : {}), ...(colors ? { colors: joined(colors, moreColors, Uint8Array) } : {}) } } : {}) }, caps, lines: drawn.done() };
}

const along = (a: Vec3, b: Vec3, t: number): Vec3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/** Whether the mesh has a triangle in the plane that `d` measures from (the plane lies on a flat face of it). */
function lies(d: Float64Array, I: Uint32Array): boolean {
  for (let t = 0; t + 2 < I.length; t += 3) if (d[I[t]!] === 0 && d[I[t + 1]!] === 0 && d[I[t + 2]!] === 0) return true;
  return false;
}

/** Whether the triangle a, b, c, which lies in the plane of a cut, faces the side it keeps: its material is hidden. */
function facesIn(P: Float32Array, a: number, b: number, c: number, normal: Vec3): boolean {
  const at = (i: number): Vec3 => [P[3 * i]!, P[3 * i + 1]!, P[3 * i + 2]!];
  const p = at(a);
  return dot(cross(sub(at(b), p), sub(at(c), p)), normal) < 0;
}

/** The part of a convex polygon where `dist` is not above 0; `between` gives the point where a side crosses, from its
 *  hidden end to its kept one, so two triangles that share a side cut it at the same point. */
function clip<T>(poly: readonly T[], dist: (q: T) => number, between: (hidden: T, kept: T, dh: number, dk: number) => T): T[] {
  const out: T[] = [];
  let prev = poly[poly.length - 1] as T, dp = dist(prev);
  for (const cur of poly) {
    const dc = dist(cur);
    if (dp > 0 && dc < 0) out.push(between(prev, cur, dp, dc));
    else if (dp < 0 && dc > 0) out.push(between(cur, prev, dc, dp));
    if (dc <= 0) out.push(cur);
    prev = cur, dp = dc;
  }
  return out;
}

/** The part of segment p–q that every plane keeps, or null. */
function clipSegment(p: Vec3, q: Vec3, planes: readonly { readonly cut: SectionCut; readonly tol: number }[]): readonly [Vec3, Vec3] | null {
  let a = p, b = q;
  for (const { cut, tol } of planes) {
    const da = dot(cut.normal, sub(a, cut.origin)), db = dot(cut.normal, sub(b, cut.origin));
    if (da > tol && db > tol) return null;
    // The kept end can lie a tolerance beyond the plane: the segment then ends in it, and never past it.
    if (da > tol) a = db >= 0 ? b : along(a, b, da / (da - db));
    else if (db > tol) b = da >= 0 ? a : along(b, a, db / (db - da));
  }
  return a === b || (a[0] === b[0] && a[1] === b[1] && a[2] === b[2]) ? null : [a, b];
}

/** Where the plane crosses the triangles, as segments with the material on their left seen from the side cut away: the
 *  outline of the material that goes on beyond the plane. Where a flat face lies on the plane with all its material on
 *  the hidden side (`facesIn`), nothing is kept there to close, so its area is taken out. */
function crossing(P: Float32Array, I: Uint32Array, d: Float64Array, normal: Vec3): [Vec3, Vec3][] {
  const out: [Vec3, Vec3][] = [];
  let flat = false;
  const at = (i: number): Vec3 => [P[3 * i]!, P[3 * i + 1]!, P[3 * i + 2]!];
  /** Where the side from the hidden corner h to the kept corner k crosses: at k itself when it lies on the plane. */
  const cross = (h: number, k: number): Vec3 => (d[k] === 0 ? at(k) : along(at(h), at(k), d[h]! / (d[h]! - d[k]!)));
  for (let t = 0; t + 2 < I.length; t += 3) {
    const v = [I[t]!, I[t + 1]!, I[t + 2]!] as const;
    const up = [d[v[0]]! > 0, d[v[1]]! > 0, d[v[2]]! > 0] as const;
    const n = Number(up[0]) + Number(up[1]) + Number(up[2]);
    if (n === 0 && d[v[0]] === 0 && d[v[1]] === 0 && d[v[2]] === 0 && facesIn(P, v[0], v[1], v[2], normal)) {
      flat = true;
      out.push([at(v[0]), at(v[1])], [at(v[1]), at(v[2])], [at(v[2]), at(v[0])]);
    }
    if (n === 0 || n === 3) continue;
    // Round the triangle from the corner that stands alone on its side.
    const k = up.findIndex((x) => x === (n === 1)), a = v[k]!, b = v[(k + 1) % 3]!, c = v[(k + 2) % 3]!;
    const [p, q] = n === 1 ? [cross(a, b), cross(a, c)] : [cross(c, a), cross(b, a)];
    if (p[0] !== q[0] || p[1] !== q[1] || p[2] !== q[2]) out.push([p, q]);
  }
  return flat ? cancelled(out) : out;
}

/** `segments` without those that run both ways. */
function cancelled(segments: readonly [Vec3, Vec3][]): [Vec3, Vec3][] {
  const left = new Map<string, [Vec3, Vec3][]>(), key = (a: Vec3, b: Vec3) => `${a} ${b}`;
  for (const [a, b] of segments) {
    if (left.get(key(b, a))?.pop()) continue;
    const list = left.get(key(a, b));
    if (list) list.push([a, b]);
    else left.set(key(a, b), [[a, b]]);
  }
  return [...left.values()].flat();
}

// ---- Filling an outline ----------------------------------------------------------------------------------------------

/** The triangles (three points each) that fill what `outline` encloses in the plane of `cut`: where its segments wind
 *  round, so shells that overlap fill once. A sweep up the plane: each piece reaches from one of the outline's sides to the
 *  next, and pieces that meet share every point on the line between them, so no gap shows. Ends within `weld` are one. */
function fill(outline: readonly (readonly [Vec3, Vec3])[], cut: SectionCut, frame: { readonly right: Vec3; readonly up: Vec3 }, weld: number): Vec3[] {
  const { right, up } = frame;
  const xs: number[] = [], ys: number[] = [], places: Vec3[] = [];
  const grid = new Map<number, number[]>();
  const cell = (x: number, y: number) => Math.imul(x | 0, 73856093) ^ Math.imul(y | 0, 19349663);
  const node = (p: Vec3): number => {
    const v = sub(p, cut.origin), x = dot(v, right), y = dot(v, up);
    const gx = x / (4 * weld), gy = y / (4 * weld);
    for (const ix of new Set([Math.floor(gx - 0.25), Math.floor(gx + 0.25)]))
      for (const iy of new Set([Math.floor(gy - 0.25), Math.floor(gy + 0.25)]))
        for (const k of grid.get(cell(ix, iy)) ?? []) if (Math.abs(xs[k]! - x) <= weld && Math.abs(ys[k]! - y) <= weld) return k;
    const k = xs.length;
    xs.push(x), ys.push(y), places.push(p);
    const key = cell(Math.floor(gx), Math.floor(gy)), list = grid.get(key);
    if (list) list.push(k);
    else grid.set(key, [k]);
    return k;
  };
  /** A side of the outline from its lower end to its upper one; `turn`: +1 when the segment ran down (material to its
   *  right as the sweep goes from left to right), -1 when it ran up. */
  interface Side {
    readonly lo: number;
    readonly hi: number;
    readonly turn: number;
  }
  const sides: Side[] = [], ends: number[] = [];
  for (const [p, q] of outline) {
    const a = node(p), b = node(q);
    if (a === b) continue;
    ends.push(a, b);
    if (ys[a] === ys[b]) continue;
    sides.push(ys[a]! < ys[b]! ? { lo: a, hi: b, turn: -1 } : { lo: b, hi: a, turn: 1 });
  }
  sides.sort((a, b) => ys[a.lo]! - ys[b.lo]!);
  const levels = [...new Set(ends.map((k) => ys[k]!))].sort((a, b) => a - b);
  const xAt = (s: Side, y: number): number => (y === ys[s.lo] ? xs[s.lo]! : y === ys[s.hi] ? xs[s.hi]! : xs[s.lo]! + ((y - ys[s.lo]!) / (ys[s.hi]! - ys[s.lo]!)) * (xs[s.hi]! - xs[s.lo]!));
  const place = (x: number, y: number): Vec3 => add(cut.origin, add(scale(right, x), scale(up, y)));

  /** A piece being swept: between two sides, from the line it starts on, with the points on that line. */
  interface Piece {
    readonly l: Side;
    readonly r: Side;
    readonly y: number;
    readonly base: readonly number[];
  }
  const out: Vec3[] = [];
  let active: Side[] = [], open: Piece[] = [], next = 0;
  for (const [i, y] of levels.entries()) {
    active = active.filter((s) => ys[s.hi]! > y);
    while (next < sides.length && ys[sides[next]!.lo]! <= y) active.push(sides[next++]!);
    // The order the sides have until the next line, which none of them ends before. Nearly sorted already.
    const mid = i + 1 < levels.length ? (y + levels[i + 1]!) / 2 : y;
    const key = new Map(active.map((s) => [s, xAt(s, mid)]));
    for (let k = 1; k < active.length; k++) {
      const s = active[k]!, x = key.get(s)!;
      let j = k - 1;
      for (; j >= 0 && key.get(active[j]!)! > x; j--) active[j + 1] = active[j]!;
      active[j + 1] = s;
    }
    const spans: (readonly [Side, Side])[] = [];
    let turns = 0, from: Side | null = null;
    for (const s of active) {
      const was = turns;
      turns += s.turn;
      if (was === 0 && turns !== 0) from = s;
      else if (was !== 0 && turns === 0) spans.push([from!, s]);
    }
    // A piece goes on while it lies between the same two sides; the others end here, and new ones start.
    const going = new Map(open.map((p) => [p.l, p]));
    const kept: Piece[] = [], starting: (readonly [Side, Side])[] = [];
    for (const span of spans) {
      const p = going.get(span[0]);
      if (p && p.r === span[1]) kept.push(p), going.delete(span[0]);
      else starting.push(span);
    }
    const ending = [...going.values()];
    if (!ending.length && !starting.length) continue;
    const line = [...new Set([...ending.flatMap((p) => [xAt(p.l, y), xAt(p.r, y)]), ...starting.flatMap(([l, r]) => [xAt(l, y), xAt(r, y)])])].sort((a, b) => a - b);
    const within = (a: number, b: number): number[] => {
      let k = 0;
      for (let hi = line.length; k < hi; ) {
        const m = (k + hi) >> 1;
        if (line[m]! < a) k = m + 1;
        else hi = m;
      }
      const list: number[] = [];
      for (; k < line.length && line[k]! <= b; k++) list.push(line[k]!);
      return list.length ? list : [a];
    };
    for (const p of ending) {
      const top = within(xAt(p.l, y), xAt(p.r, y)), base = p.base;
      // The strip between the two lines, from left to right.
      for (let a = 0, b = 0; a + 1 < base.length || b + 1 < top.length; ) {
        const A = place(base[a]!, p.y), B = place(top[b]!, y);
        if (b + 1 >= top.length || (a + 1 < base.length && base[a + 1]! + base[a]! <= top[b + 1]! + top[b]!)) out.push(A, place(base[++a]!, p.y), B);
        else out.push(A, place(top[++b]!, y), B);
      }
    }
    open = kept;
    for (const [l, r] of starting) open.push({ l, r, y, base: within(xAt(l, y), xAt(r, y)) });
  }
  return out;
}

// ---- The hatch by part ------------------------------------------------------------------------------------------------

/** The colours a cut is hatched in, each at 45 and 135 degrees: the section cap's own, then the others of its family
 *  (upstream SECTION_CAP and SECTION_HATCH). */
export const HATCH_COLOURS: readonly (readonly [number, number, number])[] = [
  [214, 128, 72],
  [84, 138, 168],
  [108, 180, 126],
];
/** The hatches a body may get. Hatch `n` has the colour n / 2, turned by 90 degrees when n is odd. */
export const HATCHES = 2 * HATCH_COLOURS.length;
/** How far the body's colour goes toward its hatch's on a cut face. */
const CAP_TINT = 0.35;
/** How dark a hatch line is. */
export const HATCH_SHADE = 0.6;
/** How much of the way between two lines a line takes. */
export const HATCH_LINE = 2 / 9;
/** Between two hatch lines, in pixels. */
export const HATCH_PX = 9 / Math.SQRT2;

/** The colour of a hatched cut face between its lines, of a body drawn in `base` (0 to 255). */
export function capColour(base: readonly [number, number, number], hatch: number): [number, number, number] {
  const tint = HATCH_COLOURS[Math.floor(hatch / 2) % HATCH_COLOURS.length]!;
  return [0, 1, 2].map((k) => base[k]! + (tint[k]! - base[k]!) * CAP_TINT) as [number, number, number];
}

const M64 = (1n << 64n) - 1n;
/** FNV-1a of a body's name. */
function seedOf(name: string): bigint {
  let h = 0xcbf29ce484222325n;
  for (const b of new TextEncoder().encode(name)) h = ((h ^ BigInt(b)) * 0x100000001b3n) & M64;
  return h;
}
/** The seed spread over all its bits (SplitMix64's finaliser), so names that differ in one letter pick unrelated hatches. */
function mix(z: bigint): bigint {
  z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & M64;
  z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & M64;
  return z ^ (z >> 31n);
}

type Flat = readonly [number, number, number, number];

/** The hatch of each part cut by one plane: the one its name picks, unless a part it touches or overlaps on the cut, taken
 *  before it, has that one; then the same colour at the other angle, then the next colours, else the one the fewest
 *  neighbours have. Parts are taken in the order of their seeds, so a part keeps its hatch as the plane moves. */
export function hatchParts(parts: readonly { readonly name: string; readonly outline: readonly (readonly [Vec3, Vec3])[] }[], normal: Vec3): number[] {
  const { right, up } = sectionPlaneFrame(normal);
  const near = touching(parts.map((p) => p.outline.map(([a, b]): Flat => [dot(a, right), dot(a, up), dot(b, right), dot(b, up)])));
  const seeds = parts.map((p) => seedOf(p.name));
  const out: (number | undefined)[] = parts.map(() => undefined);
  for (const i of parts.map((_, k) => k).sort((a, b) => (seeds[a]! < seeds[b]! ? -1 : seeds[a]! > seeds[b]! ? 1 : a - b))) {
    const taken = [...near[i]!].flatMap((j) => out[j] ?? []);
    const own = Number(mix(seeds[i]!) % BigInt(HATCHES)), turned = own % 2;
    const list = HATCH_COLOURS.flatMap((_, k) => {
      const colour = (Math.floor(own / 2) + k) % HATCH_COLOURS.length;
      return [2 * colour + turned, 2 * colour + 1 - turned];
    });
    const uses = (h: number) => taken.filter((t) => t === h).length;
    out[i] = list.find((h) => !taken.includes(h)) ?? list.reduce((a, b) => (uses(b) < uses(a) ? b : a));
  }
  return out.map((h) => h ?? 0);
}

/** Cut faces closer than this, as a share of the whole cut's size, touch: a pin in its bore, each meshed its own way. */
const TOUCH = 1e-3;

/** Which parts touch or overlap on the cut: per part, the others. */
function touching(cuts: readonly (readonly Flat[])[]): Set<number>[] {
  const near = cuts.map(() => new Set<number>());
  const boxes = cuts.map((c) => c.reduce((b, [x, y, u, v]) => [Math.min(b[0]!, x, u), Math.min(b[1]!, y, v), Math.max(b[2]!, x, u), Math.max(b[3]!, y, v)], [Infinity, Infinity, -Infinity, -Infinity]));
  const all = boxes.filter((_, i) => cuts[i]!.length).reduce((a, b) => [Math.min(a[0]!, b[0]!), Math.min(a[1]!, b[1]!), Math.max(a[2]!, b[2]!), Math.max(a[3]!, b[3]!)], [Infinity, Infinity, -Infinity, -Infinity]);
  const extent = Math.hypot(all[2]! - all[0]!, all[3]! - all[1]!);
  if (!(extent > 0 && Number.isFinite(extent))) return near;
  const eps = extent * TOUCH, cell = extent / 256;
  const meet = (a: readonly number[], b: readonly number[]) => a[0]! - eps <= b[2]! && b[0]! - eps <= a[2]! && a[1]! - eps <= b[3]! && b[1]! - eps <= a[3]!;
  for (let i = 0; i < cuts.length; i++)
    for (let j = i + 1; j < cuts.length; j++) {
      if (!cuts[i]!.length || !cuts[j]!.length || !meet(boxes[i]!, boxes[j]!)) continue;
      if (outlinesMeet(cuts[i]!, cuts[j]!, eps, cell) || inside(cuts[i]!, cuts[j]![0]!) || inside(cuts[j]!, cuts[i]![0]!)) near[i]!.add(j), near[j]!.add(i);
    }
  return near;
}

/** Whether a segment of `a` is within `eps` of one of `b`: `b`'s segments by the cells their boxes reach. */
function outlinesMeet(a: readonly Flat[], b: readonly Flat[], eps: number, cell: number): boolean {
  const grid = new Map<string, Flat[]>();
  const cells = (s: Flat, grow: number, f: (key: string) => boolean): boolean => {
    for (let x = Math.floor((Math.min(s[0], s[2]) - grow) / cell); x <= Math.floor((Math.max(s[0], s[2]) + grow) / cell); x++)
      for (let y = Math.floor((Math.min(s[1], s[3]) - grow) / cell); y <= Math.floor((Math.max(s[1], s[3]) + grow) / cell); y++) if (f(`${x},${y}`)) return true;
    return false;
  };
  for (const s of b) cells(s, 0, (key) => (void (grid.get(key)?.push(s) ?? grid.set(key, [s])), false));
  return a.some((s) => cells(s, eps, (key) => grid.get(key)?.some((o) => segmentDistance(s, o) <= eps) ?? false));
}

/** Whether the middle of segment `s` lies in the material `cut` bounds: a ray crosses its outline an odd number of times. */
function inside(cut: readonly Flat[], s: Flat): boolean {
  const x = (s[0] + s[2]) / 2, y = (s[1] + s[3]) / 2;
  let odd = false;
  for (const [ax, ay, bx, by] of cut) if (ay > y !== by > y && ax + ((y - ay) / (by - ay)) * (bx - ax) > x) odd = !odd;
  return odd;
}

function segmentDistance(s: Flat, o: Flat): number {
  const side = (ax: number, ay: number, bx: number, by: number, x: number, y: number) => (bx - ax) * (y - ay) - (by - ay) * (x - ax);
  if (side(o[0], o[1], o[2], o[3], s[0], s[1]) * side(o[0], o[1], o[2], o[3], s[2], s[3]) < 0 && side(s[0], s[1], s[2], s[3], o[0], o[1]) * side(s[0], s[1], s[2], s[3], o[2], o[3]) < 0) return 0;
  const to = (x: number, y: number, [ax, ay, bx, by]: Flat): number => {
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy, t = l2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2)) : 0;
    return Math.hypot(x - ax - dx * t, y - ay - dy * t);
  };
  return Math.min(to(s[0], s[1], o), to(s[2], s[3], o), to(o[0], o[1], s), to(o[2], o[3], s));
}

/** The hatch of a cap seen by a parallel camera (or near its middle by a perspective one): the phase of the line pattern
 *  at a pixel is x · across[0] + y · across[1], a line where its fraction is below HATCH_LINE. `right` and `up` are the
 *  screen's directions in the world; pixels count down the screen. */
export function hatchAcross(cap: Pick<SectionCap, "plane" | "normal">, hatch: number, right: Vec3, up: Vec3): readonly [number, number] {
  const line = sectionHatchLine(cap.normal, cap.plane, hatch % 2 === 1);
  const dx = dot(line, right), dy = -dot(line, up), l = Math.hypot(dx, dy);
  // Seen along its lines the pattern has no direction: any will do.
  return l > 1e-9 ? [-dy / l / HATCH_PX, dx / l / HATCH_PX] : [1 / HATCH_PX, 0];
}

// ---- A scene with its section -----------------------------------------------------------------------------------------

/** The last cuts of each mesh, by the planes and whether it was closed: a picture, its labels and a pick ask for the same. */
const known = new WeakMap<DisplayTessellation, { readonly key: string; readonly cut: CutBody }>();

/** `bodies` cut by the section `state`, each mesh cut once however often it is asked for. */
export function cutBodies(bodies: readonly BodyView[], meshOf: (id: string) => DisplayTessellation | undefined, hidden: ReadonlySet<string>, state: SectionState): DrawnSection {
  const cuts = sectionCuts(state), planes = JSON.stringify(cuts), out = new Map<BodyView, CutBody>();
  for (const b of bodies) {
    const mesh = meshOf(b.meshId);
    if (!mesh) continue;
    const key = `${b.open ?? false} ${planes}`;
    let had = known.get(mesh);
    if (had?.key !== key) known.set(mesh, (had = { key, cut: cutMesh(mesh, cuts, !b.open) }));
    out.set(b, had.cut);
  }
  let hatches: Map<BodyView, number> | undefined;
  return { state, bodies: out, get hatches() { return (hatches ??= hatchesOf(out, hidden)); } };
}

/** The section a design is seen cut by: the plane of the sketch being edited while its Slice is on, in place of the
 *  section on show (upstream's sketch slice: everything on the side its normal points to is hidden, the cut hatched); else
 *  the section on show. The same object as long as the snapshot is. */
export function designSection(snap: ViewScene["snapshot"]): SectionState | null {
  if (!snap) return null;
  const id = snap.state.activeSketch, sketch = id ? snap.sketches.find((k) => k.stepId === id) : undefined;
  if (!sketch?.options?.slice) return snap.state.section ?? null;
  let state = sliced.get(sketch);
  if (!state) sliced.set(sketch, (state = { planes: [{ id: 0, origin: [...sketch.frame.origin], normal: [...sketch.frame.normal], hidden: false }], hatch: true, folder: null }));
  return state;
}
const sliced = new WeakMap<SketchView, SectionState>();

/** The section `s` is cut by: its own (`cut`) when it says one or none, else the design's. */
export const sceneSection = (s: Pick<ViewScene, "snapshot" | "cut">): SectionState | null => (s.cut !== undefined ? s.cut : designSection(s.snapshot));

/** `s` with its bodies cut by the section `state` (default: the scene's, sceneSection), as every view draws
 *  and picks it. `s` itself when nothing is cut. */
export function sectionedScene(s: ViewScene, state: SectionState | null = sceneSection(s)): ViewScene {
  if (!sectionOn(state) || !s.snapshot || s.section?.state === state) return s;
  const section = cutBodies(s.snapshot.bodies, (id) => s.meshes.get(id), s.hiddenBodies, state), meshes = new Map(s.meshes);
  for (const [b, cut] of section.bodies) meshes.set(b.meshId, cut.mesh);
  return { ...s, meshes, section };
}

/** The hatch of each body shown and cut, told apart on the section's first plane (upstream). */
function hatchesOf(bodies: ReadonlyMap<BodyView, CutBody>, hidden: ReadonlySet<string>): Map<BodyView, number> {
  const shown = [...bodies].filter(([b, c]) => c.caps.length && !hidden.has(b.name));
  const first = Math.min(...shown.flatMap(([, c]) => c.caps.map((x) => x.plane)));
  const cap = (c: CutBody) => c.caps.find((x) => x.plane === first);
  const normal = shown.map(([, c]) => cap(c)?.normal).find((n) => n);
  if (!normal) return new Map();
  const hatches = hatchParts(shown.map(([b, c]) => ({ name: b.placement ? `${b.name} (${b.placement + 1})` : b.name, outline: cap(c)?.outline ?? [] })), normal);
  return new Map(shown.map(([b], i) => [b, hatches[i]!]));
}

/** Whether the scene's section cuts `p` away (a corner of a body, say): nothing there shows or is picked. */
export function cutAway(s: { readonly section?: DrawnSection | undefined }, p: Vec3): boolean {
  return s.section !== undefined && sectionCuts(s.section.state).some((c) => !sectionKeeps([c], p, 1e-6 * (1 + across(c, p))));
}
