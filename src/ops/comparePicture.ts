// Adapted from solidcraft crates/engine/src/cmd/compare_picture.rs at b01cd9515700fedc2f2bc2051b472dc93859d65e (MIT OR Apache-2.0, taken under MIT;
// see NOTICE and ATTRIBUTION.md).
//
// The model's outline against the part in a reference picture (upstream #1486; docs/plans/2026-12-18-agent-views.md,
// V5): agents model to a picture, and an overlap score plus per-edge offsets in mm tell the agent which edge to move
// and by how much. The picture's part is found by growing the background in from the border; the model's outline
// (silhouette.ts) is scaled to the part by one uniform scale and slid to the best overlap. Outline only: holes are filled
// on both sides. Pure: bytes and meshes in, numbers and an overlay picture out.
//
// Where NuoCAD differs: masks are one byte per pixel; the picture is decoded by NuoCAD's own PNG and JPEG decoders
// (src/image), upright by its EXIF orientation as upstream's decode_upright turns it; among border colours that tie for
// the most, the first met wins (upstream's HashMap picks any).

import { decodeImage, ImageDecodeError } from "../image/decode.js";
import { imageHeader, turnUpright } from "../image/orientation.js";
import { encodePng } from "../project/png.js";
import { round3, roundHalfAway, spans, type Check, type Silhouette } from "./silhouette.js";

/** Upstream MAX_DECODED_PIXELS: decoded pixels are capped, so a small file cannot unfold into a huge raster. */
export const MAX_DECODED_PIXELS = 16 * 2 ** 20;
/** Upstream MAX_REFERENCE_BYTES: a reference picture's bytes at most. */
export const MAX_REFERENCE_BYTES = 32 * 2 ** 20;
/** The comparison grid each mask is fitted into at most: the picture's and the fitted model's alike. */
const MAX_GRID = 1024;
/** Background grows from the border only through steps of at most this per channel. */
const BG_STEP = 12;
/** The first pass's retry step: a white part on a (245, 245, 245) studio backdrop is a step of 10. */
const BG_STEP_STRICT = 4;
/** A pixel below this alpha is see-through. */
const ALPHA_BG = 128;
/** The global retry's backdrop: within this of the border's main colour. */
const BG_NEAR = 8;
/** Stations per side for the edge offsets. */
export const STATIONS = 9;

export type Fit = "width" | "height" | "both";

/** A picture as RGBA, rows from the top. */
export interface Picture {
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8Array;
}

/** A mask, tightly framed to the part: one byte per pixel, rows from the top. */
export interface Mask {
  readonly width: number;
  readonly height: number;
  readonly mask: Uint8Array;
}

const yes = <T>(value: T): Check<T> => ({ ok: true, value });
const no = (what: string): Check<never> => ({ ok: false, what });

/** Upstream `decode`: a PNG or JPEG decoded to RGBA and turned upright; anything else, or one too large, refused. */
export function decodeReference(bytes: Uint8Array): Check<Picture> {
  if (bytes.length > MAX_REFERENCE_BYTES) return no(`the picture is ${bytes.length} bytes: over the ${MAX_REFERENCE_BYTES / 2 ** 20} MiB limit`);
  const h = imageHeader(bytes);
  if (!h) return no("the reference must be a PNG or a JPEG");
  const [w, ht] = h.stored;
  if (w * ht > MAX_DECODED_PIXELS) return no(`the picture is ${w}x${ht}: over the ${MAX_DECODED_PIXELS / 2 ** 20} megapixel limit`);
  try {
    const img = turnUpright(decodeImage(bytes, MAX_DECODED_PIXELS * 4 + (1 << 20)), h.orientation);
    return yes({ width: img.width, height: img.height, rgba: img.rgba });
  } catch (e) {
    return no(`cannot decode the picture: ${e instanceof ImageDecodeError ? e.message : String(e)}`);
  }
}

/** Upstream `apply_crop`: `crop_px` [x, y, w, h] in pixels, or `crop_fraction` as fractions 0..1 of the picture. */
export function cropPicture(img: Picture, cropPx: readonly number[] | undefined, cropFraction: readonly number[] | undefined): Check<Picture> {
  if (cropPx && cropFraction) return no("give `crop_px` or `crop_fraction`, not both");
  if (!cropPx && !cropFraction) return yes(img);
  const nums = (cropPx ?? cropFraction)!;
  const name = cropPx ? "crop_px" : "crop_fraction";
  if (nums.length !== 4 || nums.some((v) => !Number.isFinite(v))) return no(`\`${name}\` must be [x, y, w, h]`);
  if (nums.some((v) => v < 0)) return no(`\`${name}\` values must be non-negative`);
  const { width: w, height: h } = img;
  let box: number[];
  if (cropPx) box = nums.map(roundHalfAway);
  else {
    if (nums.some((f) => f > 1)) return no("`crop_fraction` values must be 0..1");
    box = [roundHalfAway(nums[0]! * w), roundHalfAway(nums[1]! * h), roundHalfAway(nums[2]! * w), roundHalfAway(nums[3]! * h)];
  }
  const [x, y] = box as [number, number];
  if (x >= w || y >= h) return no("the crop starts outside the picture");
  const cw = Math.min(Math.max(box[2]!, 1), w - x), ch = Math.min(Math.max(box[3]!, 1), h - y);
  const out = new Uint8Array(cw * ch * 4);
  for (let r = 0; r < ch; r++) out.set(img.rgba.subarray(((y + r) * w + x) * 4, ((y + r) * w + x + cw) * 4), r * cw * 4);
  return yes({ width: cw, height: ch, rgba: out });
}

/** Upstream `neighbours`: the 4-neighbours of pixel i inside w × h. */
function forNeighbours(i: number, w: number, h: number, f: (j: number) => void): void {
  const x = i % w, y = (i - x) / w;
  if (x > 0) f(i - 1);
  if (x + 1 < w) f(i + 1);
  if (y > 0) f(i - w);
  if (y + 1 < h) f(i + w);
}

/** The border's pixels, each once per side it lies on, in upstream's order (top and bottom rows, then the columns). */
function forBorder(w: number, h: number, f: (i: number) => void): void {
  for (let x = 0; x < w; x++) for (const y of [0, h - 1]) f(y * w + x);
  for (let y = 0; y < h; y++) for (const x of [0, w - 1]) f(y * w + x);
}

/** Upstream `step`: the largest difference of one colour channel. */
function step(img: Picture, i: number, c: readonly number[]): number {
  const p = img.rgba;
  return Math.max(Math.abs(p[4 * i]! - c[0]!), Math.abs(p[4 * i + 1]! - c[1]!), Math.abs(p[4 * i + 2]! - c[2]!));
}

/** Upstream `border_main_colour`: the border colour it has most of. */
function borderMainColour(img: Picture): number[] {
  const counts = new Map<number, number>();
  const p = img.rgba;
  forBorder(img.width, img.height, (i) => {
    const k = (p[4 * i]! << 16) | (p[4 * i + 1]! << 8) | p[4 * i + 2]!;
    counts.set(k, (counts.get(k) ?? 0) + 1);
  });
  let best = 0, most = -1;
  for (const [k, n] of counts) if (n > most) (most = n), (best = k);
  return [(best >> 16) & 255, (best >> 8) & 255, best & 255];
}

/** Upstream `flood_background`: grown from every border pixel close to the border's main colour, crossing only steps of
 *  at most `limit` per channel. */
function floodBackground(img: Picture, limit: number): Uint8Array {
  const { width: w, height: h } = img;
  const main = borderMainColour(img);
  const bg = new Uint8Array(w * h);
  const queue = new Int32Array(w * h);
  let head = 0, tail = 0;
  forBorder(w, h, (i) => {
    if (step(img, i, main) <= limit && !bg[i]) (bg[i] = 1), (queue[tail++] = i);
  });
  const p = img.rgba;
  while (head < tail) {
    const i = queue[head++]!;
    const here = [p[4 * i]!, p[4 * i + 1]!, p[4 * i + 2]!];
    forNeighbours(i, w, h, (j) => {
      if (!bg[j] && step(img, j, here) <= limit) (bg[j] = 1), (queue[tail++] = j);
    });
  }
  return bg;
}

/** Upstream `largest_piece`: the largest 4-connected piece of a mask, as pixel indices. */
function largestPiece(mask: Uint8Array, w: number, h: number): Int32Array {
  let best = new Int32Array(0);
  const seen = new Uint8Array(w * h);
  const queue = new Int32Array(w * h);
  for (let start = 0; start < w * h; start++) {
    if (!mask[start] || seen[start]) continue;
    let head = 0, tail = 0;
    seen[start] = 1;
    queue[tail++] = start;
    while (head < tail) {
      const i = queue[head++]!;
      forNeighbours(i, w, h, (j) => {
        if (mask[j] && !seen[j]) (seen[j] = 1), (queue[tail++] = j);
      });
    }
    if (tail > best.length) best = queue.slice(0, tail);
  }
  return best;
}

/** Upstream `fill_holes`: pixels the outside never reaches become part. */
export function fillHoles(m: Mask): void {
  const { width: w, height: h, mask } = m;
  if (w < 2 || h < 2) return;
  const outside = new Uint8Array(w * h);
  const queue = new Int32Array(w * h);
  let head = 0, tail = 0;
  forBorder(w, h, (i) => {
    if (!mask[i] && !outside[i]) (outside[i] = 1), (queue[tail++] = i);
  });
  while (head < tail) {
    const i = queue[head++]!;
    forNeighbours(i, w, h, (j) => {
      if (!mask[j] && !outside[j]) (outside[j] = 1), (queue[tail++] = j);
    });
  }
  for (let i = 0; i < w * h; i++) if (!mask[i] && !outside[i]) mask[i] = 1;
}

/** Upstream `fit_grid`: a size fitted into MAX_GRID on its long side, at least 2 × 2. */
function fitGrid(w: number, h: number): [number, number] {
  const k = Math.min(MAX_GRID / Math.max(w, h), 1);
  return [Math.max(roundHalfAway(w * k), 2), Math.max(roundHalfAway(h * k), 2)];
}

/** Upstream `resample`: a mask scaled to w1 × h1, nearest neighbour. */
export function resample(m: Mask, w1: number, h1: number): Mask {
  const { width: w0, height: h0, mask } = m;
  const out = new Uint8Array(w1 * h1);
  for (let y = 0; y < h1; y++) {
    const sy = Math.min(Math.floor((y * h0) / Math.max(h1, 1)), h0 - 1);
    for (let x = 0; x < w1; x++) out[y * w1 + x] = mask[sy * w0 + Math.min(Math.floor((x * w0) / Math.max(w1, 1)), w0 - 1)]!;
  }
  return { width: w1, height: h1, mask: out };
}

/** A pixel set as a mask framed tightly around it, fitted into the comparison grid, its holes filled. */
function framed(pixels: Int32Array, w: number): Mask {
  let x0 = Infinity, y0 = Infinity, x1 = 0, y1 = 0;
  for (const i of pixels) {
    const x = i % w, y = (i - x) / w;
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
  }
  const pw = x1 - x0 + 1, ph = y1 - y0 + 1;
  const mask = new Uint8Array(pw * ph);
  for (const i of pixels) {
    const x = i % w, y = (i - x) / w;
    mask[(y - y0) * pw + (x - x0)] = 1;
  }
  const [dw, dh] = fitGrid(pw, ph);
  const m = dw === pw && dh === ph ? { width: pw, height: ph, mask } : resample({ width: pw, height: ph, mask }, dw, dh);
  fillHoles(m);
  return m;
}

/** Upstream `find_part`: the part in a picture, framed. Alpha decides when most of
 *  the border is see-through; else the background grows in from the border through small colour steps (retried at a
 *  stricter step, then taken globally near the border's main colour), and the largest piece left is the part. */
export function findPart(img: Picture): Check<Mask> {
  const { width: w, height: h } = img;
  if (w < 2 || h < 2) return no("the picture is smaller than 2 x 2 pixels");
  const p = img.rgba;
  let border = 0, seeThrough = 0;
  forBorder(w, h, (i) => {
    border++;
    if (p[4 * i + 3]! < ALPHA_BG) seeThrough++;
  });
  let part: Uint8Array;
  let tooSmall: string;
  if (seeThrough * 2 > border) {
    part = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) part[i] = p[4 * i + 3]! > 0 ? 1 : 0;
    tooSmall = "the picture is transparent: no pixel holds any ink";
  } else {
    const notBackground = (bg: Uint8Array) => bg.map((v) => (v ? 0 : 1));
    tooSmall = "the picture holds no piece big enough to be a part";
    part = notBackground(floodBackground(img, BG_STEP));
    if (largestPiece(part, w, h).length < 16) {
      part = notBackground(floodBackground(img, BG_STEP_STRICT));
      if (largestPiece(part, w, h).length < 16) {
        // The local step fails on a light JPEG: the codec blurs the step at the outline under any limit.
        const main = borderMainColour(img);
        part = new Uint8Array(w * h);
        for (let i = 0; i < w * h; i++) part[i] = step(img, i, main) > BG_NEAR ? 1 : 0;
        tooSmall = "the background grew from the border over the whole picture, even with a stricter colour step: the part's colour is too close to the backdrop's";
      }
    }
  }
  const best = largestPiece(part, w, h);
  if (best.length < 16) return no(tooSmall);
  return yes(framed(best, w));
}

/** Upstream `part_from_box`: the crop is the part itself (`part_fills_crop`), no background search. */
export function partFromBox(img: Picture): Check<Mask> {
  if (img.width < 2 || img.height < 2) return no("the crop is smaller than 2 x 2 pixels");
  const [dw, dh] = fitGrid(img.width, img.height);
  return yes({ width: dw, height: dh, mask: new Uint8Array(dw * dh).fill(1) });
}

/** Upstream `fit_model`: the model outline's size in picture pixels, by one uniform scale from the dimension `fit`
 *  names, capped as the picture's grid is, and the mm per pixel that follows on each axis. */
export function fitModel(model: Silhouette, pw: number, ph: number, fit: Fit): { width: number; height: number; mmPerPx: [number, number] } {
  const s = fit === "height" ? ph / model.height : pw / model.width;
  const [mw, mh] = fitGrid(Math.max(roundHalfAway(model.width * s), 2), Math.max(roundHalfAway(model.height * s), 2));
  return { width: mw, height: mh, mmPerPx: [(model.width * model.mmPerPx) / mw, (model.height * model.mmPerPx) / mh] };
}

const spansOf = (m: Mask) => Array.from({ length: m.height }, (_, r) => spans(m.mask, m.width, r));

/** Upstream `intersection`: pixels the model shares with the picture at model offset (dx, dy), from run-length rows. */
function intersection(mdl: readonly [number, number][][], pic: readonly [number, number][][], dx: number, dy: number): number {
  let hits = 0;
  for (let r = 0; r < mdl.length; r++) {
    const row = mdl[r]!;
    if (!row.length) continue;
    const y = pic[dy + r];
    if (!y || !y.length) continue;
    for (const [a, b] of row) {
      let lo = Math.max(a + dx, 0);
      const hi = b + dx;
      if (hi <= lo) continue;
      for (const [pa, pb] of y) {
        const s = Math.max(lo, pa), e = Math.min(hi, pb);
        if (e > s) hits += e - s;
        lo = Math.max(lo, pb);
        if (lo >= hi || pb >= hi) break;
      }
    }
  }
  return hits;
}

/** Upstream `best_overlap`: the model mask slid over the picture's to the best intersection over union, a coarse pass
 *  over every placement where the frames share a pixel, then every offset around its winner. */
export function bestOverlap(model: Mask, picture: Mask): { overlap: number; dx: number; dy: number } {
  const pic = spansOf(picture), mdl = spansOf(model);
  const area = (rows: [number, number][][]) => rows.reduce((t, row) => t + row.reduce((s, [a, b]) => s + b - a, 0), 0);
  const modelArea = area(mdl), picArea = area(pic);
  const mw = model.width, mh = model.height;
  const loX = 1 - mw, hiX = picture.width, loY = 1 - mh, hiY = picture.height;
  const clampStep = (v: number) => Math.min(Math.max(v, 4), 32);
  const stepX = clampStep(Math.trunc((hiX - loX) / 64)), stepY = clampStep(Math.trunc((hiY - loY) / 64));
  let bx = 0, by = 0;
  for (let round = 0; round < 2; round++) {
    const [sx, sy, x0, x1, y0, y1] = round === 0 ? [stepX, stepY, loX, hiX, loY, hiY] : [1, 1, Math.max(bx - stepX, loX), Math.min(bx + stepX, hiX), Math.max(by - stepY, loY), Math.min(by + stepY, hiY)];
    let bestScore = -Infinity, bestX = bx, bestY = by;
    for (let dy = y0; dy <= y1; dy += sy)
      for (let dx = x0; dx <= x1; dx += sx) {
        const hits = intersection(mdl, pic, dx, dy);
        const union = modelArea + picArea - hits;
        const score = union <= 0 ? -Infinity : Math.trunc((hits * 1_000_000) / union);
        if (score > bestScore) (bestScore = score), (bestX = dx), (bestY = dy);
      }
    bx = bestX;
    by = bestY;
  }
  const hits = intersection(mdl, pic, bx, by);
  const union = modelArea + picArea - hits;
  return { overlap: union <= 0 ? 0 : hits / union, dx: bx, dy: by };
}

export type Side = "top" | "bottom" | "left" | "right";

/** Upstream `column_edge`: the first (or last) row holding column x; null when none does. */
function columnEdge(m: Mask, x: number, first: boolean): number | null {
  if (x < 0 || x >= m.width) return null;
  let found: number | null = null;
  for (let y = 0; y < m.height; y++)
    if (m.mask[y * m.width + x]) {
      if (first) return y;
      found = y;
    }
  return found;
}

/** Upstream `row_edge`: the first (or last) column set in row y; null when the row is empty or missing. */
function rowEdge(m: Mask, y: number, first: boolean): number | null {
  if (y < 0 || y >= m.height) return null;
  const row = m.mask.subarray(y * m.width, (y + 1) * m.width);
  const i = first ? row.indexOf(1) : row.lastIndexOf(1);
  return i < 0 ? null : i;
}

/** Upstream `edge_offsets`: the model's edge against the picture's in mm at nine stations along one side; positive
 *  where the model reaches past the picture, null where a station misses one of the two. */
export function edgeOffsets(model: Mask, dx: number, dy: number, picture: Mask, side: Side, mmPerPx: number): (number | null)[] {
  const out: (number | null)[] = [];
  for (let i = 1; i <= STATIONS; i++) {
    let offset: number | null = null;
    if (side === "top" || side === "bottom") {
      const station = Math.floor((picture.width * i) / (STATIONS + 1));
      const pic = columnEdge(picture, station, side === "top");
      const e = columnEdge(model, station - dx, side === "top");
      const mdl = e === null ? null : e + dy;
      if (mdl !== null && pic !== null) offset = (side === "top" ? pic - mdl : mdl - pic) * mmPerPx;
    } else {
      const station = Math.floor((picture.height * i) / (STATIONS + 1));
      const pic = rowEdge(picture, station, side === "left");
      const e = rowEdge(model, station - dy, side === "left");
      const mdl = e === null ? null : e + dx;
      if (mdl !== null && pic !== null) offset = (side === "left" ? pic - mdl : mdl - pic) * mmPerPx;
    }
    out.push(offset === null ? null : round3(offset));
  }
  return out;
}

/** Upstream `overlay_png`: the picture's part in blue and the placed model in red, on a canvas that holds both with an
 *  8 px margin. */
export function overlayPng(picture: Mask, model: Mask, dx: number, dy: number): Uint8Array {
  const m = 8;
  const x0 = Math.min(0, dx) - m, y0 = Math.min(0, dy) - m;
  const x1 = Math.max(picture.width, dx + model.width) + m, y1 = Math.max(picture.height, dy + model.height) + m;
  const w = Math.max(x1 - x0, 1), h = Math.max(y1 - y0, 1);
  const img = new Uint8Array(w * h * 4);
  const put = (x: number, y: number, c: readonly number[]) => img.set(c, 4 * (y * w + x));
  for (let i = 0; i < w * h; i++) img.set([250, 250, 250, 255], 4 * i);
  for (let y = 0; y < picture.height; y++) for (let x = 0; x < picture.width; x++) if (picture.mask[y * picture.width + x]) put(x - x0, y - y0, [70, 110, 230, 255]);
  for (let r = 0; r < model.height; r++)
    for (let c = 0; c < model.width; c++) {
      if (!model.mask[r * model.width + c]) continue;
      const x = dx + c - x0, y = dy + r - y0;
      if (x >= 0 && x < w && y >= 0 && y < h) put(x, y, [235, 60, 60, 255]);
    }
  return encodePng(img, w, h);
}
