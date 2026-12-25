// Adapted from solidcraft crates/engine/src/cmd/canvas_sketch.rs at 0d753a903ace19a2d8c0ddee6f98d845df70b223
// (MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md).
//
// Canvas to Sketch's tracer (docs/plans/2026-12-13-plan-scans.md, P5), pure: the canvas image decoded (src/image, the same
// pixels in the worker, in Node and in tests), reduced to the working resolution (`resolution`, WORK_RES pixels by default,
// never enlarged), the drawing told from the background (Otsu threshold; inverted when the border is dark; when nothing
// shows on white, the transparent pixels are the background, whatever colour the drawing has) or the colour
// regions joined to picked points (`at` with one `tolerance`, or `regions`, each point with its own; a 4-way flood fill),
// its outlines found with interpolated marching squares, simplified (Douglas–Peucker), corners
// sharpened where two straight spans meet, and written as lines for straight spans and G1 cubic Béziers for curved ones,
// placed on the canvas's plane (or its anchor sketch's) so the outlines lie exactly on the image. cadops.ts records what
// this returns in the step, so a replay never decodes or traces again.
//
// Where NuoCAD differs: the image comes from the design's assets; `at` points are bounded by the modelling range as
// every NuoCAD point is (canvasops.ts point2).

import type { Vec2 } from "../kernel/types.js";
import { decodeImage, resizeTriangle, type Rgba8 } from "../image/decode.js";
import { turnUpright } from "../image/orientation.js";
import { imageInfo } from "./canvas.js";
import { insidePolygon, signedArea } from "../geom/polygon.js";

/** The longest side a picture is traced at by default, in pixels (`resolution` sets another). */
export const WORK_RES = 512;
/** The colour tolerance (percent) when `at` is given without one. */
export const DEFAULT_TRACE_TOLERANCE = 20;
export const MAX_LOOPS = 2000;
/** The largest image traced, in pixels (decoded as RGBA: 160 MB). */
export const MAX_TRACE_PIXELS = 40_000_000;

/** The picture at working size: its size, the ink (0 background … 1 drawing, row-major), each pixel's colour on white
 *  paper (0-255 per channel, three a pixel) and its opacity (0-255). */
export interface TraceImage {
  readonly w: number;
  readonly h: number;
  readonly ink: Float64Array;
  readonly rgb: Float64Array;
  readonly alpha: Float64Array;
}

/** Why a picture cannot be traced: upstream's refusals before decoding (its format, its declared size). */
export function traceRefusal(bytes: Uint8Array): string | null {
  const info = imageInfo(bytes);
  if (!info) return "only PNG and JPEG canvases can be traced";
  const [iw, ih] = info.pixels;
  if (iw * ih > MAX_TRACE_PIXELS) return `the canvas image is ${iw} x ${ih} pixels; tracing reads at most 40 megapixels, so scale the picture down first`;
  return null;
}

/** Upstream `load` (with shown_picture): the picture decoded (the decoder limited to MAX_TRACE_PIXELS as RGBA too,
 *  whatever the header said) and turned by the canvas's EXIF `orientation` as the canvas shows it (#19112), reduced to at
 *  most `resolution` pixels a side (Triangle filter; a smaller picture is never enlarged), its ink and colour on white
 *  paper, the ink inverted when the border is dark. Null when it cannot be read. */
export function loadTraceImage(bytes: Uint8Array, resolution: number = WORK_RES, orientation = 1): TraceImage | null {
  let img: Rgba8;
  try {
    img = decodeImage(bytes, MAX_TRACE_PIXELS * 4 + (1 << 20));
  } catch {
    return null;
  }
  return reduceForTrace(turnUpright(img, orientation), resolution);
}

/** The ink and colour of a decoded picture at working size (the rest of upstream `load`). */
export function reduceForTrace(decoded: Rgba8, resolution: number = WORK_RES): TraceImage | null {
  const { width: iw, height: ih } = decoded;
  if (iw === 0 || ih === 0) return null;
  const k = Math.min(resolution / Math.max(iw, ih), 1);
  const w = Math.max(Math.round(iw * k), 1), h = Math.max(Math.round(ih * k), 1);
  const img = k < 1 ? resizeTriangle(decoded, w, h) : decoded;
  const px = img.rgba;
  const n = w * h;
  const rgb = new Float64Array(n * 3), alpha = new Float64Array(n);
  const ink = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const r = px[i * 4]!, g = px[i * 4 + 1]!, b = px[i * 4 + 2]!, a = px[i * 4 + 3]! / 255;
    alpha[i] = px[i * 4 + 3]!;
    // Transparent counts as white paper.
    rgb[i * 3] = r * a + 255 * (1 - a);
    rgb[i * 3 + 1] = g * a + 255 * (1 - a);
    rgb[i * 3 + 2] = b * a + 255 * (1 - a);
    const lum = ((0.299 * r + 0.587 * g + 0.114 * b) / 255) * a + (1 - a);
    ink[i] = 1 - lum;
  }
  // A dark border means a light drawing on a dark background.
  let sum = 0, count = 0;
  for (let x = 0; x < w; x++) (sum += ink[x]! + ink[(h - 1) * w + x]!), (count += 2);
  for (let y = 0; y < h; y++) (sum += ink[y * w]! + ink[y * w + w - 1]!), (count += 2);
  if (count && sum / count > 0.5) for (let i = 0; i < n; i++) ink[i] = 1 - ink[i]!;
  return { w, h, ink, rgb, alpha };
}

/** Upstream `coverage`: how opaque each pixel is (0 … 1), when enough of the picture is transparent to be its background;
 *  else null. */
function coverage(img: TraceImage): Float64Array | null {
  const clear = img.alpha.reduce((n, a) => (a / 255 < 0.5 ? n + 1 : n), 0);
  return clear > 0 && clear >= OPTS.minArea * img.alpha.length ? img.alpha.map((a) => a / 255) : null;
}

/** Upstream `otsu`: the threshold that best splits drawing from background, taken halfway between both. */
export function otsu(ink: Float64Array): number {
  const hist = new Float64Array(256);
  for (const v of ink) {
    // `as usize` saturates: a negative value is 0.
    const i = Math.min(Math.max(Math.trunc(v * 255), 0), 255);
    hist[i]!++;
  }
  let total = 0, sumAll = 0;
  for (let i = 0; i < 256; i++) (total += hist[i]!), (sumAll += i * hist[i]!);
  let w0 = 0, s0 = 0, best = -1, bestT = 0.5;
  for (let t = 0; t < 256; t++) {
    const c = hist[t]!;
    w0 += c;
    if (w0 === 0) continue;
    const w1 = total - w0;
    if (w1 === 0) break;
    s0 += t * c;
    const m0 = s0 / w0, m1 = (sumAll - s0) / w1;
    const v = w0 * w1 * (m0 - m1) ** 2;
    if (v > best) {
      best = v;
      bestT = (m0 + m1) / 2 / 255;
    }
  }
  return Math.min(Math.max(bestT, 0.15), 0.85);
}

/** Upstream `flood`: 1 for the pixels joined (4-way) to `seed` whose colour is within `tolerance` percent of the seed's,
 *  0 elsewhere. Iterative, one visit per pixel. Colours are compared on white paper and on black, and the larger
 *  difference counts: a transparent pixel is like no visible colour. */
export function flood({ rgb, alpha, w, h }: TraceImage, seed: readonly [number, number], tolerance: number): Float64Array {
  const mask = new Float64Array(w * h);
  const s = seed[1] * w + seed[0];
  if (!(s >= 0 && s < w * h)) return mask;
  const br = rgb[s * 3]!, bg = rgb[s * 3 + 1]!, bb = rgb[s * 3 + 2]!;
  // The largest colour distance is white to black: sqrt(3) * 255.
  const limit = (tolerance / 100) * Math.sqrt(3) * 255;
  // `paper` is how much more white paper shows through the seed than through this pixel.
  const close = (i: number, paper: number) => Math.sqrt((rgb[i * 3]! - br + paper) ** 2 + (rgb[i * 3 + 1]! - bg + paper) ** 2 + (rgb[i * 3 + 2]! - bb + paper) ** 2) <= limit;
  const near = (i: number) => close(i, 0) && close(i, alpha[i]! - alpha[s]!);
  const stack: number[] = [s];
  mask[s] = 1;
  while (stack.length) {
    const i = stack.pop()!;
    const x = i % w, y = (i - x) / w;
    const visit = (j: number) => {
      if (mask[j] === 0 && near(j)) {
        mask[j] = 1;
        stack.push(j);
      }
    };
    if (x > 0) visit(i - 1);
    if (x + 1 < w) visit(i + 1);
    if (y > 0) visit(i - w);
    if (y + 1 < h) visit(i + w);
  }
  return mask;
}

interface Opts {
  readonly threshold: number;
  readonly blur: number;
  readonly tolerance: number;
  readonly minArea: number;
  readonly cornerAngle: number;
  readonly straightMin: number;
}

const OPTS: Omit<Opts, "threshold"> = { blur: 1, tolerance: 1, minArea: 0.0004, cornerAngle: 50, straightMin: 0.04 };

type Line2 = readonly [Vec2, Vec2] | null;

/** An outline at working resolution (pixels, y down): its simplified points, how far the original strays from each
 *  span's straight line (Infinity: not measured), its signed area, nesting depth (odd: a hole) and box. */
export interface TraceLoop {
  readonly points: Vec2[];
  readonly dev: number[];
  readonly area: number;
  depth: number;
  readonly bbox: readonly [number, number, number, number];
}

/** Upstream `blur`: a box blur of radius `r` along rows, then along columns, edges clamped. */
function blur(g: Float64Array, w: number, h: number, r: number): Float64Array {
  if (r === 0) return g.slice();
  const pass = (src: Float64Array, n: number, stride: number, count: number, step: number) => {
    const out = new Float64Array(src.length);
    const k = 2 * r + 1;
    for (let line = 0; line < count; line++) {
      const at = (i: number) => src[line * step + Math.min(Math.max(i, 0), n - 1) * stride]!;
      let sum = 0;
      for (let i = -r; i <= r; i++) sum += at(i);
      for (let i = 0; i < n; i++) {
        out[line * step + i * stride] = sum / k;
        sum += at(i + r + 1) - at(i - r);
      }
    }
    return out;
  };
  return pass(pass(g, w, 1, h, w), h, w, w, 1);
}

/** Upstream `trace`: the outlines of `ink` above `threshold`, simplified, sharpened, the small ones dropped (unless
 *  `keepSmall`: upstream's `min_area` 0, which `keep_small_contours` sets), at most MAX_LOOPS, each with its nesting
 *  depth. */
export function traceLoops(ink: Float64Array, w: number, h: number, threshold: number, keepSmall = false): TraceLoop[] {
  const o: Opts = { ...OPTS, threshold, ...(keepSmall ? { minArea: 0 } : {}) };
  const g = blur(ink, w, h, o.blur);
  // A one-pixel empty frame closes every outline.
  const pw = w + 2, ph = h + 2;
  const v = new Float64Array(pw * ph);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) v[(y + 1) * pw + x + 1] = g[y * w + x]!;
  const raw = contours(v, pw, ph, o.threshold);
  const minArea = Math.max(o.minArea * w * h, 1);
  const loops: TraceLoop[] = [];
  for (const r of raw) {
    const pts = r.map((q): Vec2 => [q[0] - 0.5, q[1] - 0.5]);
    if (Math.abs(signedArea(pts)) < minArea) continue;
    const s = simplifyClosed(pts, Math.max(o.tolerance, 0.05), o.blur + 2);
    const simp = sharpen(s.points, s.dev, s.lines, flat(o), o.blur + 3);
    const a = signedArea(simp);
    if (simp.length < 3 || Math.abs(a) < 1) continue;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const q of simp) (x0 = Math.min(x0, q[0])), (y0 = Math.min(y0, q[1])), (x1 = Math.max(x1, q[0])), (y1 = Math.max(y1, q[1]));
    loops.push({ points: simp, dev: s.dev, area: a, depth: 0, bbox: [x0, y0, x1, y1] });
    if (loops.length >= MAX_LOOPS) break;
  }
  // Nesting depth: how many larger outlines contain it (even: filled, odd: a hole).
  const depths = loops.map((li, i) => {
    const q = li.points[0] ?? [0, 0];
    let d = 0;
    for (let j = 0; j < loops.length; j++) {
      const lj = loops[j]!;
      if (j !== i && Math.abs(lj.area) > Math.abs(li.area) && q[0] >= lj.bbox[0] && q[0] <= lj.bbox[2] && q[1] >= lj.bbox[1] && q[1] <= lj.bbox[3] && insidePolygon(q, lj.points)) d++;
    }
    return d;
  });
  loops.forEach((l, i) => (l.depth = depths[i]!));
  return loops;
}

/** Upstream `contours`: interpolated marching squares, closed outlines at `t` in grid coordinates. */
function contours(v: Float64Array, w: number, h: number, t: number): Vec2[][] {
  const at = (x: number, y: number) => v[y * w + x] ?? 0;
  const frac = (a: number, b: number) => (Math.abs(b - a) < 1e-12 ? 0.5 : (t - a) / (b - a));
  const adj = new Map<number, number[]>();
  const pos = new Map<number, Vec2>();
  // Edges: 0 top, 1 right, 2 bottom, 3 left.
  const SEGS: Record<number, readonly (readonly [number, number])[]> = {
    1: [[3, 2]], 14: [[3, 2]], 2: [[2, 1]], 13: [[2, 1]], 3: [[3, 1]], 12: [[3, 1]], 4: [[0, 1]], 11: [[0, 1]], 6: [[0, 2]], 9: [[0, 2]], 7: [[0, 3]], 8: [[0, 3]],
  };
  for (let y = 0; y < h - 1; y++) {
    for (let x = 0; x < w - 1; x++) {
      const a = at(x, y), b = at(x + 1, y), c = at(x + 1, y + 1), d = at(x, y + 1);
      const idx = ((a > t ? 1 : 0) << 3) | ((b > t ? 1 : 0) << 2) | ((c > t ? 1 : 0) << 1) | (d > t ? 1 : 0);
      if (idx === 0 || idx === 15) continue;
      const centre = (a + b + c + d) / 4 > t;
      const segs: readonly (readonly [number, number])[] =
        idx === 5 ? (centre ? [[0, 3], [2, 1]] : [[0, 1], [3, 2]])
        : idx === 10 ? (centre ? [[0, 1], [3, 2]] : [[0, 3], [2, 1]])
        : SEGS[idx]!;
      for (const [e1, e2] of segs) {
        const keys = [e1, e2].map((e) => {
          let k: number, p: Vec2;
          switch (e) {
            case 0: (k = (y * w + x) * 2), (p = [x + frac(a, b), y]); break;
            case 2: (k = ((y + 1) * w + x) * 2), (p = [x + frac(d, c), y + 1]); break;
            case 3: (k = (y * w + x) * 2 + 1), (p = [x, y + frac(a, d)]); break;
            default: (k = (y * w + x + 1) * 2 + 1), (p = [x + 1, y + frac(b, c)]);
          }
          if (!pos.has(k)) pos.set(k, p);
          return k;
        }) as [number, number];
        const l0 = adj.get(keys[0]);
        if (l0) l0.push(keys[1]);
        else adj.set(keys[0], [keys[1]]);
        const l1 = adj.get(keys[1]);
        if (l1) l1.push(keys[0]);
        else adj.set(keys[1], [keys[0]]);
      }
    }
  }
  const keys = [...adj.keys()].sort((p, q) => p - q);
  const seen = new Set<number>();
  const out: Vec2[][] = [];
  for (const start of keys) {
    if (seen.has(start)) continue;
    seen.add(start);
    const lp = [start];
    let prev = -1, cur = start;
    for (let i = 0; i < adj.size + 1; i++) {
      const n = adj.get(cur);
      if (!n || !n.length) break;
      const next = n.length >= 2 ? (n[0] !== prev ? n[0]! : n[1]!) : n[0]!;
      if (next === start || seen.has(next)) break;
      seen.add(next);
      lp.push(next);
      prev = cur;
      cur = next;
    }
    if (lp.length >= 3) out.push(lp.map((k) => pos.get(k)!));
  }
  return out;
}

const dist = (a: Vec2, b: Vec2) => Math.sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2);

function segDist(q: Vec2, a: Vec2, b: Vec2): number {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  if (l2 === 0) return dist(q, a);
  const u = Math.min(Math.max(((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / l2, 0), 1);
  return dist(q, [a[0] + dx * u, a[1] + dy * u]);
}

/** Douglas–Peucker on an open chain: the indices kept. */
function dpOpen(p: readonly Vec2[], eps: number): number[] {
  const n = p.length;
  if (n < 3) return [...Array(n).keys()];
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const stack: [number, number][] = [[0, n - 1]];
  while (stack.length) {
    const [i, j] = stack.pop()!;
    let best = -1, bi = 0;
    for (let k = i + 1; k < j; k++) {
      const d = segDist(p[k]!, p[i]!, p[j]!);
      if (d > best) (best = d), (bi = k);
    }
    if (best > eps && bi > 0) {
      keep[bi] = 1;
      stack.push([i, bi], [bi, j]);
    }
  }
  const out: number[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(i);
  return out;
}

/** Upstream `simplify_closed`: the outline simplified, with each span's straightness (the original samples away from its
 *  ends against the line through the first and last of them) and that line. */
function simplifyClosed(p: readonly Vec2[], eps: number, margin: number): { points: Vec2[]; dev: number[]; lines: Line2[] } {
  const n = p.length;
  if (n < 5) return { points: [...p], dev: p.map(() => Infinity), lines: p.map(() => null) };
  const p0 = p[0]!;
  // The farthest from the first point, the last of equals (as Rust's max_by).
  let far = 0;
  for (let i = 0; i < n; i++) if (dist(p[i]!, p0) >= dist(p[far]!, p0)) far = i;
  const a = dpOpen(p.slice(0, far + 1), eps);
  const tail = [...p.slice(far), p0];
  const b = dpOpen(tail, eps).map((i) => far + i);
  // A run of indices whose points are within 1e-6 keeps its first (Rust's dedup_by).
  const idx = dedupRuns([...a.slice(0, Math.max(a.length - 1, 0)), ...b.slice(0, Math.max(b.length - 1, 0))], (x, y) => dist(p[x % n]!, p[y % n]!) < 1e-6);
  if (idx.length > 1 && dist(p[idx[0]! % n]!, p[idx[idx.length - 1]! % n]!) < 1e-6) idx.pop();
  const m = idx.length;
  const dev: number[] = [];
  const lines: Line2[] = [];
  for (let k = 0; k < m; k++) {
    const i = idx[k]! % n, j = idx[(k + 1) % m]! % n;
    const A = p[i]!, B = p[j]!;
    const span: number[] = [];
    if (j > i) for (let q = i + 1; q < j; q++) span.push(q);
    else {
      for (let q = i + 1; q < n; q++) span.push(q);
      for (let q = 0; q < j; q++) span.push(q);
    }
    const inner = span.map((q) => p[q]!).filter((q) => Math.min(dist(q, A), dist(q, B)) > margin);
    const s = inner[0], e = inner[inner.length - 1];
    if (s && e && inner.length >= 2 && dist(s, e) > 1) {
      const dx = e[0] - s[0], dy = e[1] - s[1];
      const len = Math.sqrt(dx * dx + dy * dy);
      let worst = 0;
      for (const r of inner) worst = Math.max(worst, Math.abs((r[0] - s[0]) * dy - (r[1] - s[1]) * dx) / len);
      dev.push(worst);
      lines.push([s, e]);
    } else {
      dev.push(Infinity);
      lines.push(null);
    }
  }
  return { points: idx.map((i) => p[i % n]!), dev, lines };
}

/** Rust's `dedup_by(|x, y| same(x, y))`: of each run of consecutive items the closure calls the same (each compared with
 *  the last one kept), the first stays. */
function dedupRuns(xs: readonly number[], same: (later: number, kept: number) => boolean): number[] {
  const out: number[] = [];
  for (const x of xs) if (!out.length || !same(x, out[out.length - 1]!)) out.push(x);
  return out;
}

function intersect([p1, p2]: readonly [Vec2, Vec2], [p3, p4]: readonly [Vec2, Vec2]): Vec2 | null {
  const d = (p1[0] - p2[0]) * (p3[1] - p4[1]) - (p1[1] - p2[1]) * (p3[0] - p4[0]);
  if (Math.abs(d) < 1e-9) return null;
  const a = p1[0] * p2[1] - p1[1] * p2[0];
  const b = p3[0] * p4[1] - p3[1] * p4[0];
  return [(a * (p3[0] - p4[0]) - (p1[0] - p2[0]) * b) / d, (a * (p3[1] - p4[1]) - (p1[1] - p2[1]) * b) / d];
}

/** Upstream `sharpen`: a corner between two straight spans moves to where their lines meet (blur rounds it). */
function sharpen(p: readonly Vec2[], dev: readonly number[], lines: readonly Line2[], flatness: number, reach: number): Vec2[] {
  const n = p.length;
  const out = [...p];
  for (let i = 0; i < n; i++) {
    const a = (i + n - 1) % n;
    const da = dev[a], di = dev[i], la = lines[a], li = lines[i];
    if (da === undefined || di === undefined || !la || !li || !(da <= flatness && di <= flatness)) continue;
    const q = intersect(la, li);
    if (q && dist(q, p[i]!) <= reach) out[i] = q;
  }
  return out;
}

function flat(o: Pick<Opts, "tolerance">): number {
  return Math.max(o.tolerance * 0.35, 0.3);
}

/** A span of an outline: a line to `end`, or a cubic Bézier with handles `c1`, `c2` to `end`. */
export type TraceSeg = { readonly kind: "line"; readonly end: Vec2 } | { readonly kind: "cubic"; readonly c1: Vec2; readonly c2: Vec2; readonly end: Vec2 };

/** Upstream `segments`: the outline as lines (long straight spans) and cubic Béziers through the other vertices, G1 where
 *  they meet a line or each other, kinked at sharp corners. `straight` the shortest straight span, in pixels. */
export function traceSegments(l: TraceLoop, straight: number): TraceSeg[] {
  const p = l.points;
  const n = p.length;
  const len = p.map((q, i) => dist(p[(i + 1) % n]!, q));
  const fl = flat(OPTS);
  const line = p.map((_, i) => len[i]! >= straight && (l.dev[i] === undefined || l.dev[i]! <= fl));
  const sharp = p.map((q, i) => {
    const pr = p[(i + n - 1) % n]!, nx = p[(i + 1) % n]!;
    const u: Vec2 = [q[0] - pr[0], q[1] - pr[1]], v: Vec2 = [nx[0] - q[0], nx[1] - q[1]];
    return (Math.abs(Math.atan2(u[0] * v[1] - u[1] * v[0], u[0] * v[0] + u[1] * v[1])) * 180) / Math.PI > OPTS.cornerAngle;
  });
  const unit = (v: Vec2): Vec2 => {
    const k = Math.sqrt(v[0] * v[0] + v[1] * v[1]);
    return k > 0 ? [v[0] / k, v[1] / k] : [0, 0];
  };
  const sub = (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]];
  // The direction at vertex i for the curve on span `seg` (i or i - 1).
  const tangent = (i: number, seg: number): Vec2 => {
    if (sharp[i]) return sub(p[(seg + 1) % n]!, p[seg]!);
    const other = seg === i ? (i + n - 1) % n : i;
    if (line[other]) return sub(p[(other + 1) % n]!, p[other]!);
    return sub(p[(i + 1) % n]!, p[(i + n - 1) % n]!);
  };
  return p.map((q, i): TraceSeg => {
    const j = (i + 1) % n;
    if (line[i]) return { kind: "line", end: p[j]! };
    // Handles a third of the span long: no overshoot or loops between unequal spans.
    const k = len[i]! / 3;
    const t0 = unit(tangent(i, i)), t1 = unit(tangent(j, i));
    return { kind: "cubic", c1: [q[0] + t0[0] * k, q[1] + t0[1] * k], c2: [p[j]![0] - t1[0] * k, p[j]![1] - t1[1] * k], end: p[j]! };
  });
}

/** Where the picture lies on its plane: a canvas's own placement (`center`, `width` mm, `angle` radians, `flip`), or the
 *  corners its anchor's frame gives it (bottom-left, bottom-right, top-right, top-left, in the anchor sketch). */
export type TracePlacement =
  | { readonly kind: "own"; readonly center: Vec2; readonly width: number; readonly angle: number; readonly flip: boolean }
  | { readonly kind: "frame"; readonly corners: readonly [Vec2, Vec2, Vec2, Vec2] };

/** A traced curve on the plane: a line [x0, y0, x1, y1] or a cubic control spline [x0, y0, …, x3, y3]. */
export type TracedCurve = readonly number[];

/** What a trace made: its curves on the plane, how many outlines and holes, and the join tolerance (mm) its ends meet
 *  within (upstream's `tol`, a hundredth of a pixel). */
export interface Traced {
  readonly curves: TracedCurve[];
  readonly outlines: number;
  readonly holes: number;
  readonly join: number;
}

/** The pixel ↔ plane maps of a placement for a w × h working picture (upstream `tf` and `inv`), and mm per pixel. */
export function placementMaps(pl: TracePlacement, w: number, h: number): { tf: (q: Vec2) => Vec2; inv: (q: Vec2) => Vec2 | null; sc: number } {
  if (pl.kind === "frame") {
    const [bl, br, , tl] = pl.corners;
    const e1: Vec2 = [br[0] - bl[0], br[1] - bl[1]], e2: Vec2 = [tl[0] - bl[0], tl[1] - bl[1]];
    const sc = Math.hypot(e1[0], e1[1]) / w;
    return {
      sc,
      // Pixel (0, h) is the image's bottom-left corner, (w, h) its bottom-right, (0, 0) its top-left.
      tf: (q) => {
        const u = q[0] / w, v = 1 - q[1] / h;
        return [bl[0] + e1[0] * u + e2[0] * v, bl[1] + e1[1] * u + e2[1] * v];
      },
      inv: (q) => {
        const d: Vec2 = [q[0] - bl[0], q[1] - bl[1]];
        const det = e1[0] * e2[1] - e1[1] * e2[0];
        if (Math.abs(det) < 1e-12) return null;
        const u = (d[0] * e2[1] - d[1] * e2[0]) / det, v = (e1[0] * d[1] - e1[1] * d[0]) / det;
        const x = u * w, y = (1 - v) * h;
        return Number.isFinite(x) && Number.isFinite(y) ? [x, y] : null;
      },
    };
  }
  const sc = pl.width / w;
  const hw = (w * sc) / 2, hh = (h * sc) / 2;
  const sin = Math.sin(pl.angle), cos = Math.cos(pl.angle);
  const [cx, cy] = pl.center;
  return {
    sc,
    tf: (q) => {
      let u = q[0] * sc - hw;
      const v = hh - q[1] * sc;
      if (pl.flip) u = -u;
      return [cx + u * cos - v * sin, cy + u * sin + v * cos];
    },
    inv: (q) => {
      if (sc <= 0) return null;
      const dx = q[0] - cx, dy = q[1] - cy;
      let u = dx * cos + dy * sin;
      const v = -dx * sin + dy * cos;
      if (pl.flip) u = -u;
      const x = (u + hw) / sc, y = (hh - v) / sc;
      return Number.isFinite(x) && Number.isFinite(y) ? [x, y] : null;
    },
  };
}

/** A picked region: a point on the canvas plane (mm) and the colour tolerance (0-100) its flood takes. */
export interface TraceRegion {
  readonly at: Vec2;
  readonly tolerance: number;
}

/** The regions of `at` points that share one `tolerance` (upstream region_params' legacy form). */
export const sharedTolerance = (points: readonly Vec2[], tolerance: number): TraceRegion[] => points.map((at) => ({ at, tolerance }));

/** The working picture's pixel under a point of the plane (upstream TracePlacement::pixel), or null off the image. */
function pixelOf(inv: (q: Vec2) => Vec2 | null, w: number, h: number, at: Vec2): [number, number] | null {
  const px = inv(at);
  const x = px ? Math.floor(px[0]) : NaN, y = px ? Math.floor(px[1]) : NaN;
  return x >= 0 && y >= 0 && x < w && y < h ? [x, y] : null;
}

/** The pixel a region floods from: the one under `at` on a w × h working picture placed by `pl`, or null off it. */
export function regionPixel(pl: TracePlacement, w: number, h: number, at: Vec2): [number, number] | null {
  return pixelOf(placementMaps(pl, w, h).inv, w, h, at);
}

/** The ink a trace reads: the picture's own (Otsu's threshold), or the picked regions (pixels joined to each point within
 *  its tolerance of the point's colour, all of them together) at 0.5. An error names why a point picks no region
 *  (upstream TracePlacement::pixel: off the image, or no point of it). */
export function traceInk(img: TraceImage, pl: TracePlacement, regions: readonly TraceRegion[] | null): { ink: Float64Array; threshold: number } | { error: string } {
  if (!regions) return { ink: img.ink, threshold: otsu(img.ink) };
  const { w, h } = img;
  const { inv } = placementMaps(pl, w, h);
  const mask = new Float64Array(w * h);
  for (const { at, tolerance } of regions) {
    const seed = pixelOf(inv, w, h, at);
    if (!seed) return { error: "`at` is outside the canvas image" };
    const f = flood(img, seed, tolerance);
    for (let i = 0; i < mask.length; i++) if (f[i]! > mask[i]!) mask[i] = f[i]!;
  }
  let count = 0;
  for (const m of mask) if (m > 0.5) count++;
  if (count === w * h) return { error: "that region is the whole picture; lower the tolerance or pick a spot inside the shape" };
  return { ink: mask, threshold: 0.5 };
}

/** Upstream to_sketch's tracing, up to the curves it adds: the outlines found (`regions` picks colour regions; with
 *  `keepSmall` their small outlines stay) and written on the plane as lines and cubic control splines. An error is
 *  upstream's refusal. */
export function tracePicture(img: TraceImage, pl: TracePlacement, regions: readonly TraceRegion[] | null, keepSmall = false): Traced | { readonly error: string } {
  const picked = traceInk(img, pl, regions);
  if ("error" in picked) return picked;
  let loops = traceLoops(picked.ink, img.w, img.h, picked.threshold, keepSmall);
  // A drawing too light to show on white paper still stands out from transparent pixels (upstream #37722).
  const cover = regions || loops.length ? null : coverage(img);
  if (cover) loops = traceLoops(cover, img.w, img.h, otsu(cover), keepSmall);
  if (!loops.length) {
    return { error: regions ? "no outline found for that region (it is too small; raise the tolerance or pick a larger shape)" : "no outline found in the image (it needs a drawing that stands out from its background)" };
  }
  const { tf, sc } = placementMaps(pl, img.w, img.h);
  const straight = OPTS.straightMin * Math.max(img.w, img.h);
  const curves: TracedCurve[] = [];
  for (const l of loops) {
    let cur = l.points[0] ?? [0, 0];
    for (const seg of traceSegments(l, straight)) {
      const a = tf(cur);
      if (seg.kind === "line") {
        const b = tf(seg.end);
        curves.push([a[0], a[1], b[0], b[1]]);
      } else {
        const c1 = tf(seg.c1), c2 = tf(seg.c2), b = tf(seg.end);
        curves.push([a[0], a[1], c1[0], c1[1], c2[0], c2[1], b[0], b[1]]);
      }
      cur = seg.end;
    }
  }
  const holes = loops.filter((l) => l.depth % 2 === 1).length;
  return { curves, outlines: loops.length - holes, holes, join: Math.max(sc * 0.01, 1e-6) };
}
