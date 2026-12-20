// Adapted from solidcraft crates/engine/src/cmd/silhouette.rs at b01cd9515700fedc2f2bc2051b472dc93859d65e (MIT OR Apache-2.0, taken under MIT; see
// NOTICE and ATTRIBUTION.md).
//
// A body's outline seen from a camera (docs/plans/2026-12-18-agent-views.md, V5): the display triangles of the bodies
// projected onto the view plane, tightly framed, and filled into a mask of pixels, so a picture can be compared with
// the model (inspect.compare_picture) and an agent can read the shape as numbers (inspect.silhouette). Pure: the
// meshes come in, the mask goes out.
//
// Where NuoCAD differs: the camera takes degrees and NuoCAD's orbit maths (src/view/orbit.ts, ported from camera.rs),
// and the mask is one byte per pixel rather than rows of booleans.

import { axes, type OrbitCamera } from "../view/orbit.js";
import type { Vec3 } from "../kernel/types.js";

/** Upstream MAX_PIXELS: the most pixels an outline's mask may have. */
export const MAX_OUTLINE_PIXELS = 4 * 1024 * 1024;

/** A body's triangles, as the display tessellation has them. */
export interface OutlineMesh {
  readonly positions: ArrayLike<number>;
  readonly indices: ArrayLike<number>;
}

/** A projected, tightly framed silhouette (upstream Silhouette): the pixel grid, its scale and placement, and the filled
 *  mask, one byte per pixel (1 inside), rows from the top. */
export interface Silhouette {
  readonly width: number;
  readonly height: number;
  readonly mmPerPx: number;
  /** The view-plane box the mask frames, in mm (u along `right`, v along `up`). */
  readonly lo: readonly [number, number];
  readonly hi: readonly [number, number];
  readonly right: Vec3;
  readonly up: Vec3;
  readonly perspective: boolean;
  readonly bodies: number;
  readonly triangles: number;
  readonly mask: Uint8Array;
}

const dot = (a: Vec3, b: readonly number[]) => a[0] * b[0]! + a[1] * b[1]! + a[2] * b[2]!;

/** Upstream `edge`: twice the signed area of a, b, p. */
const edge = (a: readonly number[], b: readonly number[], p: readonly number[]) => (b[0]! - a[0]!) * (p[1]! - a[1]!) - (b[1]! - a[1]!) * (p[0]! - a[0]!);

/** A pure check outcome: a value or why it failed. */
export type Check<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly what: string };

const yes = <T>(value: T): Check<T> => ({ ok: true, value });
const no = (what: string): Check<never> => ({ ok: false, what });

/** Upstream `dimension`: the pixels a span takes at `mmPerPx`, an exact axis view's few ulps rounded away. */
function dimension(span: number, mmPerPx: number): Check<number> {
  const ratio = span / mmPerPx;
  if (!Number.isFinite(ratio) || ratio > MAX_OUTLINE_PIXELS) return no("outline exceeds the pixel limit");
  const nearest = Math.round(ratio);
  return yes(Math.ceil(Math.abs(ratio - nearest) < 1e-9 ? nearest : ratio));
}

/** Upstream `outline`: the meshes seen from `c` (fov in radians, 0 parallel), filled into a mask `rows` pixels high (or
 *  narrower when the outline is over four times wider than tall). */
export function outline(meshes: readonly OutlineMesh[], c: OrbitCamera & { readonly fov: number }, rows: number): Check<Silhouette> {
  if (meshes.length === 0) return no("nothing visible to outline");
  const { right, up, back } = axes(c);
  const perspective = c.fov > 0;
  const originU = dot(right, c.target), originV = dot(up, c.target);
  let lo0 = Infinity, lo1 = Infinity, hi0 = -Infinity, hi1 = -Infinity;
  let triangles = 0;
  const projected: Float64Array[] = [];
  for (const m of meshes) {
    triangles += Math.floor(m.indices.length / 3);
    const n = Math.floor(m.positions.length / 3);
    const uv = new Float64Array(n * 2);
    for (let i = 0; i < n; i++) {
      const d = [m.positions[3 * i]! - c.target[0], m.positions[3 * i + 1]! - c.target[1], m.positions[3 * i + 2]! - c.target[2]];
      let k = 1;
      if (perspective) {
        const depth = c.distance - dot(back, d);
        if (!Number.isFinite(depth) || depth <= 0) return no("part of the model is at or behind the camera: move the camera back, or name the bodies in front of it in `bodies`");
        k = c.distance / depth;
      }
      const u = originU + dot(right, d) * k, v = originV + dot(up, d) * k;
      if (!Number.isFinite(u) || !Number.isFinite(v)) return no("projected model coordinates are not finite");
      uv[2 * i] = u;
      uv[2 * i + 1] = v;
      lo0 = Math.min(lo0, u);
      hi0 = Math.max(hi0, u);
      lo1 = Math.min(lo1, v);
      hi1 = Math.max(hi1, v);
    }
    projected.push(uv);
  }
  const uSpan = hi0 - lo0, vSpan = hi1 - lo1;
  if (!Number.isFinite(uSpan) || !Number.isFinite(vSpan) || (uSpan <= 0 && vSpan <= 0)) return no("nothing visible to outline");
  const mmPerPx = Math.max(vSpan / rows, uSpan / (4 * rows));
  if (!Number.isFinite(mmPerPx) || mmPerPx <= 0) return no("outline scale is invalid");
  const wCheck = dimension(uSpan, mmPerPx), hCheck = dimension(vSpan, mmPerPx);
  if (!wCheck.ok) return wCheck;
  if (!hCheck.ok) return hCheck;
  const width = wCheck.value, height = hCheck.value;
  if (width * height > MAX_OUTLINE_PIXELS) return no("outline exceeds the pixel limit");
  if (width === 0 || height === 0) return no("nothing visible to outline");

  const mask = new Uint8Array(width * height);
  meshes.forEach((m, b) => {
    const uv = projected[b]!;
    const n = uv.length / 2;
    const at = (i: number): [number, number] => [(uv[2 * i]! - lo0) / mmPerPx, (hi1 - uv[2 * i + 1]!) / mmPerPx];
    for (let t = 0; t + 2 < m.indices.length; t += 3) {
      const ia = m.indices[t]!, ib = m.indices[t + 1]!, ic = m.indices[t + 2]!;
      // Meshes can come from imported data; never trust triangle indices.
      if (ia >= n || ib >= n || ic >= n) continue;
      const a = at(ia), bb = at(ib), cc = at(ic);
      const area = edge(a, bb, cc);
      if (area === 0 || !Number.isFinite(area)) continue;
      const clampX = (v: number) => Math.min(Math.max(v, 0), width), clampY = (v: number) => Math.min(Math.max(v, 0), height);
      const x0 = clampX(Math.floor(Math.min(a[0], bb[0], cc[0]))), x1 = clampX(Math.ceil(Math.max(a[0], bb[0], cc[0])));
      const y0 = clampY(Math.floor(Math.min(a[1], bb[1], cc[1]))), y1 = clampY(Math.ceil(Math.max(a[1], bb[1], cc[1])));
      for (let y = y0; y < y1; y++)
        for (let x = x0; x < x1; x++) {
          const p = [x + 0.5, y + 0.5];
          const e0 = edge(a, bb, p), e1 = edge(bb, cc, p), e2 = edge(cc, a, p);
          if ((e0 >= -1e-9 && e1 >= -1e-9 && e2 >= -1e-9) || (e0 <= 1e-9 && e1 <= 1e-9 && e2 <= 1e-9)) mask[y * width + x] = 1;
        }
    }
  });
  return yes({ width, height, mmPerPx, lo: [lo0, lo1], hi: [hi0, hi1], right, up, perspective, bodies: meshes.length, triangles, mask });
}

/** Upstream `spans`: a mask row's runs of set pixels as [first, past-last]. */
export function spans(mask: Uint8Array, width: number, row: number): [number, number][] {
  const out: [number, number][] = [];
  let start = -1;
  const base = row * width;
  for (let x = 0; x < width; x++) {
    const on = mask[base + x] === 1;
    if (on && start < 0) start = x;
    else if (!on && start >= 0) (out.push([start, x]), (start = -1));
  }
  if (start >= 0) out.push([start, width]);
  return out;
}

/** Rust's f64::round: halves away from zero (JavaScript's Math.round takes them up). */
export const roundHalfAway = (v: number): number => Math.sign(v) * Math.round(Math.abs(v));

/** Upstream round4: to four decimals. */
export const round4 = (v: number): number => (Math.abs(v) < 1e12 ? roundHalfAway(v * 10_000) / 10_000 : v);
/** Upstream round3: to three decimals. */
export const round3 = (v: number): number => (Math.abs(v) < 1e12 ? roundHalfAway(v * 1_000) / 1_000 : v);
/** Upstream clean: a value within 1e-12 of 0 is 0. */
export const clean = (v: number): number => (Math.abs(v) < 1e-12 ? 0 : v);
