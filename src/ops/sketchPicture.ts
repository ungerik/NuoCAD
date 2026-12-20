// A picture of one sketch plane (docs/plans/2026-12-18-agent-views.md, V5; TODOS.md, "Later, for agents"): drawn square
// to the plane, orthographic, at a fixed number of mm per pixel, so a pixel converts to sketch coordinates by one
// formula. Layers: the canvases (reference images) that lie on the plane at full opacity, a millimetre grid, the
// sketch's curves and points, and the ids of points and curves on the pills the view's labels have (src/view/font.ts).
// 2D drawing only: no 3D renderer, the same in the tab and headless. NuoCAD's own: upstream has no such picture.

import type { Frame, Vec2 } from "../geom/types.js";
import { toLocal } from "../geom/frame.js";
import type { SketchView } from "./cadops.js";
import type { CanvasView } from "./canvas.js";
import { curvePolyline } from "../sketch/geom.js";
import { ORIGIN, curvePoints, type SketchModel } from "../sketch/model.js";
import { blend, writeLabel, type Box, type Rgba } from "../view/font.js";
import type { Picture } from "./comparePicture.js";

export const LAYERS = ["image", "grid", "sketch", "ids"] as const;
export type Layer = (typeof LAYERS)[number];
export const DEFAULT_LAYERS: readonly Layer[] = ["image", "grid", "sketch"];
/** The picture's long side by default, and at most (as the screenshot's). */
export const DEFAULT_SIZE = 960;
export const MAX_SIZE = 2048;
export const MIN_SIZE = 16;
/** The margin round the default region, as a fraction of its larger side. */
const MARGIN = 0.05;
/** A canvas lies on the sketch's plane when its plane is parallel to it and this close to it (mm). */
const ON_PLANE_MM = 1e-4;

const PAPER: readonly [number, number, number] = [250, 250, 248];
const MINOR: readonly [number, number, number] = [226, 229, 234];
const MAJOR: readonly [number, number, number] = [190, 196, 206];
const AXIS: readonly [number, number, number] = [140, 150, 168];
const CURVE: readonly [number, number, number] = [20, 90, 210];
const CONSTRUCTION: readonly [number, number, number] = [110, 150, 210];
const POINT: readonly [number, number, number] = [25, 28, 34];

export interface Region {
  readonly min: Vec2;
  readonly max: Vec2;
}

/** A canvas on the sketch's plane: its corners (bottom-left, bottom-right, top-right, top-left of the image) in sketch
 *  coordinates, and its picture upright, or why it is not drawn. */
export interface PlacedCanvas {
  readonly id: string;
  readonly name: string;
  readonly corners: readonly [Vec2, Vec2, Vec2, Vec2] | null;
  readonly why?: string;
}

export interface SketchLabel {
  readonly label: string;
  readonly kind: "point" | "curve";
  readonly pixel: readonly [number, number];
}

export interface SketchPicture {
  readonly width: number;
  readonly height: number;
  readonly mmPerPx: number;
  readonly region: Region;
  readonly grid: { readonly minor: number; readonly major: number } | null;
  readonly rgba: Uint8Array;
  readonly labelled: readonly SketchLabel[];
  readonly unlabelled: readonly string[];
}

/** A sketch's state as the view curvePolyline reads: its points, curves and offsets (profiles left out: not drawn). */
export function sketchView(sk: { readonly stepId: string; readonly frame: Frame; readonly model: SketchModel; readonly closed: boolean; readonly finished: boolean; readonly report: SketchView["report"] }): SketchView {
  const m = sk.model;
  return { stepId: sk.stepId, frame: sk.frame, points: m.points, curves: m.curves, constraints: m.constraints, ...(m.offsets ? { offsets: m.offsets } : {}), closed: sk.closed, finished: sk.finished, report: sk.report, profiles: [] };
}

/** Where `canvas` lies in the sketch's coordinates, or why it is left out: hidden, or on another plane. */
export function placeCanvas(c: CanvasView, frame: Frame): PlacedCanvas {
  if (!c.visible) return { id: c.id, name: c.name, corners: null, why: "hidden" };
  const n = c.frame.normal, m = frame.normal;
  const cross = [n[1] * m[2] - n[2] * m[1], n[2] * m[0] - n[0] * m[2], n[0] * m[1] - n[1] * m[0]];
  const off = c.corners.map((p) => (p[0] - frame.origin[0]) * m[0] + (p[1] - frame.origin[1]) * m[1] + (p[2] - frame.origin[2]) * m[2]);
  if (Math.hypot(cross[0]!, cross[1]!, cross[2]!) > 1e-9 || off.some((d) => Math.abs(d) > ON_PLANE_MM)) return { id: c.id, name: c.name, corners: null, why: "on another plane" };
  return { id: c.id, name: c.name, corners: c.corners.map((p) => toLocal(frame, p)) as [Vec2, Vec2, Vec2, Vec2] };
}

/** The region a picture shows by default: the sketch's curves and points (the origin left out) and the canvases drawn,
 *  with a margin; 100 mm round the origin when there is nothing. */
export function defaultRegion(sk: SketchView, canvases: readonly PlacedCanvas[]): Region {
  const lo: [number, number] = [Infinity, Infinity], hi: [number, number] = [-Infinity, -Infinity];
  const take = (p: Vec2) => {
    lo[0] = Math.min(lo[0], p[0]);
    lo[1] = Math.min(lo[1], p[1]);
    hi[0] = Math.max(hi[0], p[0]);
    hi[1] = Math.max(hi[1], p[1]);
  };
  for (const p of sk.points) if (p.id !== ORIGIN) take(p.pos);
  for (const c of sk.curves) for (const p of curvePolyline(sk, c)) take(p);
  for (const c of canvases) for (const p of c.corners ?? []) take(p);
  if (!Number.isFinite(lo[0])) return { min: [-50, -50], max: [50, 50] };
  const span = Math.max(hi[0] - lo[0], hi[1] - lo[1], 1);
  const m = span * MARGIN;
  return { min: [lo[0] - m, lo[1] - m], max: [hi[0] + m, hi[1] + m] };
}

/** The picture's size and scale: `mmPerPx` as asked, or the long side `size` across the region. The region drawn keeps
 *  its top-left corner and grows to whole pixels. Null when the picture would be larger than MAX_SIZE. */
export function frameRegion(region: Region, mmPerPx: number | null, size: number): { width: number; height: number; mmPerPx: number; region: Region } | null {
  const sx = region.max[0] - region.min[0], sy = region.max[1] - region.min[1];
  const mmpp = mmPerPx ?? Math.max(sx, sy) / size;
  const width = Math.max(1, Math.ceil(sx / mmpp - 1e-9)), height = Math.max(1, Math.ceil(sy / mmpp - 1e-9));
  if (width > MAX_SIZE || height > MAX_SIZE) return null;
  return { width, height, mmPerPx: mmpp, region: { min: [region.min[0], region.max[1] - height * mmpp], max: [region.min[0] + width * mmpp, region.max[1]] } };
}

/** The grid's major step: 1, 2 or 5 times a power of ten, at least 80 pixels apart; the minor step a fifth of it (a
 *  quarter for a 2). */
export function gridSteps(mmPerPx: number): { minor: number; major: number } {
  const want = mmPerPx * 80;
  const p = 10 ** Math.floor(Math.log10(want));
  const mant = [1, 2, 5, 10].find((m) => m * p >= want * (1 - 1e-9))!;
  const major = mant * p;
  return { major, minor: major / (mant === 2 ? 4 : 5) };
}

/** Draws the picture. `pictures` gives a canvas's image, upright, or null when it cannot be read. */
export function drawSketchPicture(
  sk: SketchView,
  framed: { width: number; height: number; mmPerPx: number; region: Region },
  layers: ReadonlySet<Layer>,
  canvases: readonly PlacedCanvas[],
  pictures: (id: string) => Picture | null,
): SketchPicture {
  const { width, height, mmPerPx: mmpp, region } = framed;
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) data.set([PAPER[0], PAPER[1], PAPER[2], 255], i * 4);
  const img: Rgba = { data, width, height };
  /** A sketch point's pixel (continuous: pixel (i, j)'s centre is i + 0.5, j + 0.5). */
  const px = (p: Vec2): [number, number] => [(p[0] - region.min[0]) / mmpp, (region.max[1] - p[1]) / mmpp];

  if (layers.has("image")) for (const c of canvases) if (c.corners) drawCanvas(img, c.corners, pictures(c.id), region, mmpp);

  let grid: { minor: number; major: number } | null = null;
  if (layers.has("grid")) {
    grid = gridSteps(mmpp);
    // Half see-through, so an image under the grid stays readable.
    for (const [step, colour] of [[grid.minor, MINOR], [grid.major, MAJOR]] as const) {
      for (let k = Math.ceil(region.min[0] / step); k * step <= region.max[0]; k++) vertical(img, px([k * step, 0])[0], k === 0 ? AXIS : colour, 0.6);
      for (let k = Math.ceil(region.min[1] / step); k * step <= region.max[1]; k++) horizontal(img, px([0, k * step])[1], k === 0 ? AXIS : colour, 0.6);
    }
  }

  const polylines = new Map<string, Vec2[]>();
  if (layers.has("sketch") || layers.has("ids")) for (const c of sk.curves) polylines.set(c.id, curvePolyline(sk, c, Math.PI / 180));
  const shown = new Set(sk.curves.flatMap(curvePoints));
  if (layers.has("sketch")) {
    for (const c of sk.curves) {
      const line = polylines.get(c.id)!.map(px);
      for (let i = 1; i < line.length; i++) segment(img, line[i - 1]!, line[i]!, c.construction ? CONSTRUCTION : CURVE, c.construction);
    }
    for (const p of sk.points) if (p.id !== ORIGIN) dot(img, px(p.pos), shown.has(p.id) ? 2 : 3, POINT);
  }

  const labelled: SketchLabel[] = [], unlabelled: string[] = [];
  const taken: Box[] = [];
  if (layers.has("ids")) {
    for (const c of sk.curves) {
      const at = midpoint(polylines.get(c.id)!.map(px));
      if (at && inside(at, width, height) && writeLabel(img, c.id, at, taken)) labelled.push({ label: c.id, kind: "curve", pixel: [Math.round(at[0]), Math.round(at[1])] });
      else unlabelled.push(c.id);
    }
    for (const p of sk.points) {
      if (p.id === ORIGIN) continue;
      const at = px(p.pos);
      // Beside the point, up and to the right, so the pill does not cover it.
      const pill: [number, number] = [at[0] + 6 + (p.id.length * 12) / 2, at[1] - 12];
      if (inside(at, width, height) && writeLabel(img, p.id, pill, taken)) labelled.push({ label: p.id, kind: "point", pixel: [Math.round(at[0]), Math.round(at[1])] });
      else unlabelled.push(p.id);
    }
  }
  if (grid) {
    // The major lines' values along the top and the left edge, where the ids left room.
    for (let k = Math.ceil(region.min[0] / grid.major); k * grid.major <= region.max[0]; k++) {
      const x = px([k * grid.major, 0])[0];
      if (x > 20 && x < width - 20) writeLabel(img, mm(k * grid.major), [x, 11], taken);
    }
    for (let k = Math.ceil(region.min[1] / grid.major); k * grid.major <= region.max[1]; k++) {
      const y = px([0, k * grid.major])[1];
      if (y > 30 && y < height - 12) writeLabel(img, mm(k * grid.major), [24, y], taken);
    }
  }
  return { width, height, mmPerPx: mmpp, region, grid, rgba: data, labelled, unlabelled };
}

/** A grid value as short text: no trailing zeros, at most 6 significant digits. */
function mm(v: number): string {
  return String(Number(v.toPrecision(6)));
}

function inside(p: readonly [number, number], w: number, h: number): boolean {
  return p[0] >= 0 && p[1] >= 0 && p[0] < w && p[1] < h;
}

/** The point half-way along a polyline (by length). */
function midpoint(line: readonly (readonly [number, number])[]): [number, number] | null {
  if (line.length === 0) return null;
  const lens = line.slice(1).map((p, i) => Math.hypot(p[0] - line[i]![0], p[1] - line[i]![1]));
  let half = lens.reduce((a, b) => a + b, 0) / 2;
  for (let i = 0; i < lens.length; i++) {
    if (half <= lens[i]! && lens[i]! > 0) {
      const t = half / lens[i]!, a = line[i]!, b = line[i + 1]!;
      return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    }
    half -= lens[i]!;
  }
  return [line[0]![0], line[0]![1]];
}

function vertical(img: Rgba, x: number, rgb: readonly [number, number, number], a: number): void {
  const c = Math.floor(x);
  if (c < 0 || c >= img.width) return;
  for (let y = 0; y < img.height; y++) blend(img, c, y, rgb, a);
}

function horizontal(img: Rgba, y: number, rgb: readonly [number, number, number], a: number): void {
  const r = Math.floor(y);
  if (r < 0 || r >= img.height) return;
  for (let x = 0; x < img.width; x++) blend(img, x, r, rgb, a);
}

/** A line about 2 pixels wide, its edges smoothed; dashed 8 on, 6 off for construction geometry. */
function segment(img: Rgba, a: readonly [number, number], b: readonly [number, number], rgb: readonly [number, number, number], dashed: boolean): void {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const x0 = Math.max(0, Math.floor(Math.min(a[0], b[0]) - 2)), x1 = Math.min(img.width - 1, Math.ceil(Math.max(a[0], b[0]) + 2));
  const y0 = Math.max(0, Math.floor(Math.min(a[1], b[1]) - 2)), y1 = Math.min(img.height - 1, Math.ceil(Math.max(a[1], b[1]) + 2));
  for (let y = y0; y <= y1; y++)
    for (let x = x0; x <= x1; x++) {
      const cx = x + 0.5, cy = y + 0.5;
      const t = len === 0 ? 0 : Math.max(0, Math.min(1, ((cx - a[0]) * (b[0] - a[0]) + (cy - a[1]) * (b[1] - a[1])) / (len * len)));
      if (dashed && (t * len) % 14 > 8) continue;
      const d = Math.hypot(cx - (a[0] + (b[0] - a[0]) * t), cy - (a[1] + (b[1] - a[1]) * t));
      const cover = Math.max(0, Math.min(1, 1.5 - d));
      if (cover > 0) blend(img, x, y, rgb, cover);
    }
}

function dot(img: Rgba, at: readonly [number, number], r: number, rgb: readonly [number, number, number]): void {
  for (let y = Math.floor(at[1] - r - 1); y <= at[1] + r + 1; y++)
    for (let x = Math.floor(at[0] - r - 1); x <= at[0] + r + 1; x++) {
      const cover = Math.max(0, Math.min(1, r + 0.5 - Math.hypot(x + 0.5 - at[0], y + 0.5 - at[1])));
      if (cover > 0) blend(img, x, y, rgb, cover);
    }
}

/** A canvas's image over the picture at full opacity: each pixel's centre mapped into the image through its corners,
 *  the nearest image pixel taken. A canvas whose image cannot be read draws as a grey frame. */
function drawCanvas(img: Rgba, corners: readonly [Vec2, Vec2, Vec2, Vec2], picture: Picture | null, region: Region, mmpp: number): void {
  const [bl, br, , tl] = corners;
  const u: Vec2 = [br[0] - bl[0], br[1] - bl[1]], v: Vec2 = [tl[0] - bl[0], tl[1] - bl[1]];
  const det = u[0] * v[1] - u[1] * v[0];
  if (Math.abs(det) < 1e-12) return;
  for (let y = 0; y < img.height; y++) {
    const sy = region.max[1] - (y + 0.5) * mmpp;
    for (let x = 0; x < img.width; x++) {
      const sx = region.min[0] + (x + 0.5) * mmpp;
      const dx = sx - bl[0], dy = sy - bl[1];
      const s = (dx * v[1] - dy * v[0]) / det, t = (u[0] * dy - u[1] * dx) / det;
      if (s < 0 || s >= 1 || t < 0 || t >= 1) continue;
      const o = 4 * (y * img.width + x);
      if (!picture) {
        img.data.set([200, 200, 200, 255], o);
        continue;
      }
      const ix = Math.min(picture.width - 1, Math.floor(s * picture.width)), iy = Math.min(picture.height - 1, Math.floor((1 - t) * picture.height));
      const q = 4 * (iy * picture.width + ix);
      const a = picture.rgba[q + 3]! / 255;
      for (let k = 0; k < 3; k++) img.data[o + k] = Math.round(picture.rgba[q + k]! * a + img.data[o + k]! * (1 - a));
    }
  }
}
