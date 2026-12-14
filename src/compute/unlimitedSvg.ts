// Unlimited-SVG's pipeline around the model call (docs/plans/2026-12-13-plan-scans.md, P6; docs/compute-bridge.md): the
// maths of what the model is shown and of where its drawing lands, pure, so it runs in the app, the bridge and tests
// alike. The pixels themselves are drawn by the app (src/ui/vectorize.ts) with a canvas.
//
//   1. The picture is padded as the model card's examples pad it (Pillow ImageOps.pad): long side to 2048, centred on a
//      2048 × 2048 grey (127, 127, 127) square, transparent pixels on white. padGeometry gives where it lies.
//   2. The model writes an SVG whose viewBox stands for that square (1024 × 1024 in its answers seen 2026-12-13).
//      extractSvg takes `<svg…</svg>` out of its text as the card's code does; dedupeIds renames repeated element ids.
//   3. readModelSvg undoes the pad and the scale: the drawing is wrapped in one group whose transform maps the model's
//      units to the picture's pixels, under a root whose viewBox is the picture (0 0 w h). The padding is cropped away:
//      what lies wholly on it, and a filled background over the whole square, start switched off in the Insert SVG
//      dialog's filter (paddingPicks), where a click brings them back.
//   4. placeOnCanvas maps the picture's pixels onto the canvas as it lies on its plane (centre, width, angle, flip, or
//      the corners its anchor gives it) and answers sketch.insert_svg's placement: `at` the canvas centre, `scale`,
//      `angle`, `align: "center"` and `size_from: "viewbox"`, which maps exactly when the canvas is a turned and scaled
//      copy of the picture (a flipped canvas mirrors the drawing in its group). A frame an anchor shears or stretches has
//      no such placement: its whole map is written into the group instead and the drawing inserted as it stands.

import type { Frame, Vec2, Vec3 } from "../kernel/types.js";
import { distanceAlong, toLocal } from "../ops/canvas.js";
import { boundsOf } from "../sketch/drawing.js";
import { SVG_DEFAULT_DPI } from "../sketch/svg.js";
import { classifySvg } from "../sketch/svgFilter.js";
import { extractSvg } from "./extract.js";

/** The square the model reads (model card: 2048 × 2048 global view, no tiling). */
export const MODEL_SIDE = 2048;
/** The grey the card pads with. */
export const PAD_GREY = [127, 127, 127] as const;
/** The viewBox side the model writes when its root gives none (its answers use 1024 for the 2048 square). */
export const MODEL_VIEW_SIDE = 1024;

/** Python's round(): halves to the even neighbour, as Pillow's ImageOps.contain rounds. */
export function roundHalfEven(x: number): number {
  const f = Math.floor(x), d = x - f;
  if (d > 0.5) return f + 1;
  if (d < 0.5) return f;
  return f % 2 === 0 ? f : f + 1;
}

/** Where a w × h picture lies in the padded square (ImageOps.pad with centering (0.5, 0.5)): its offset (dx, dy) and
 *  its size there (dw, dh), in the square's pixels. */
export interface PadGeometry {
  readonly side: number;
  readonly dx: number;
  readonly dy: number;
  readonly dw: number;
  readonly dh: number;
}

export function padGeometry(w: number, h: number, side = MODEL_SIDE): PadGeometry {
  if (!(w > 0 && h > 0)) throw new RangeError("a picture has a size");
  // ImageOps.contain: the long side to `side`, the other rounded; ImageOps.pad then centres it, rounding the offset.
  if (w === h) return { side, dx: 0, dy: 0, dw: side, dh: side };
  if (w > h) {
    const dh = Math.max(1, roundHalfEven((h / w) * side));
    return { side, dx: 0, dy: roundHalfEven((side - dh) * 0.5), dw: side, dh };
  }
  const dw = Math.max(1, roundHalfEven((w / h) * side));
  return { side, dx: roundHalfEven((side - dw) * 0.5), dy: 0, dw, dh: side };
}

/** An SVG transform `matrix(a b c d e f)`: x' = a x + c y + e, y' = b x + d y + f. */
export type Affine = readonly [number, number, number, number, number, number];

export const IDENTITY: Affine = [1, 0, 0, 1, 0, 0];

/** `m ∘ n`: n first, then m. */
export function compose(m: Affine, n: Affine): Affine {
  return [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
}

export function apply(m: Affine, p: Vec2): Vec2 {
  return [m[0] * p[0] + m[2] * p[1] + m[4], m[1] * p[0] + m[3] * p[1] + m[5]];
}

/** The map from the model's units (its viewBox `vb`, standing for the padded square) to the picture's pixels. */
export function modelToImage(vb: readonly [number, number, number, number], pad: PadGeometry, w: number, h: number): Affine {
  const [vx, vy, vw, vh] = vb;
  const kx = (pad.side / vw) * (w / pad.dw), ky = (pad.side / vh) * (h / pad.dh);
  return [kx, 0, 0, ky, -vx * kx - pad.dx * (w / pad.dw), -vy * ky - pad.dy * (h / pad.dh)];
}

/** The inverse map: a picture pixel to the model's units (for tests and fakes that write a model's answer). */
export function imageToModel(vb: readonly [number, number, number, number], pad: PadGeometry, w: number, h: number): Affine {
  const [vx, vy, vw, vh] = vb;
  const kx = (pad.dw / w) * (vw / pad.side), ky = (pad.dh / h) * (vh / pad.side);
  return [kx, 0, 0, ky, vx + pad.dx * (vw / pad.side), vy + pad.dy * (vh / pad.side)];
}

export { extractSvg };

/** A start tag's attributes as written (name, raw value with its quote) from `from` (just past `<name`), and where the
 *  tag ends; null when it does not end. Quoted values may hold `>`. */
function startTag(text: string, from: number): { attrs: { name: string; raw: string; value: string }[]; end: number; empty: boolean } | null {
  const attrs: { name: string; raw: string; value: string }[] = [];
  const re = /\s*([^\s=/>]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s>]+))?|\s*(\/?>)/y;
  re.lastIndex = from;
  for (;;) {
    const m = re.exec(text);
    if (!m) return null;
    if (m[3]) return { attrs, end: re.lastIndex, empty: m[3] === "/>" };
    const quoted = m[2] ?? "";
    const value = quoted.startsWith('"') || quoted.startsWith("'") ? quoted.slice(1, -1) : quoted;
    attrs.push({ name: m[1]!, raw: m[0].trim(), value });
  }
}

/** Element ids written more than once (a known quirk of the model), the later ones renamed `<id>-2`, `<id>-3`, … to a
 *  name no element has. References (`#id`, `url(#id)`) keep naming the first, as a browser reads them. */
export function dedupeIds(svg: string): { svg: string; renamed: number } {
  const re = /(\sid\s*=\s*)(["'])([^"']*)\2/g;
  const all = new Set<string>();
  for (const m of svg.matchAll(re)) all.add(m[3]!);
  const seen = new Set<string>();
  let renamed = 0;
  const out = svg.replace(re, (whole, lead: string, q: string, id: string) => {
    if (!seen.has(id)) {
      seen.add(id);
      return whole;
    }
    let n = 2;
    while (all.has(`${id}-${n}`)) n++;
    const fresh = `${id}-${n}`;
    all.add(fresh);
    seen.add(fresh);
    renamed++;
    return `${lead}${q}${fresh}${q}`;
  });
  return { svg: out, renamed };
}

/** The root's attributes that place it, not draw it: not carried onto the wrapping group. */
const PLACING = new Set(["viewbox", "width", "height", "x", "y", "preserveaspectratio", "version", "baseprofile", "id", "xmlns"]);

/** The model's SVG read for placing: its namespaces, the root's drawing attributes (fill, stroke, style, …) to carry onto
 *  the group, what is inside the root, the map from its units to the picture's pixels, and the picture's size. */
export interface ModelSvg {
  readonly namespaces: readonly string[];
  readonly carried: readonly string[];
  readonly inner: string;
  readonly toImage: Affine;
  readonly width: number;
  readonly height: number;
  /** Ids renamed by dedupeIds. */
  readonly renamed: number;
}

/** The model's viewBox: its `viewBox`, else its `width` and `height`, else MODEL_VIEW_SIDE square. */
function viewOf(attrs: readonly { name: string; value: string }[]): [number, number, number, number] {
  const get = (n: string) => attrs.find((a) => a.name.toLowerCase() === n)?.value;
  const nums = (s: string | undefined) => (s ?? "").trim().split(/[\s,]+/).filter(Boolean).map(Number);
  const vb = nums(get("viewbox"));
  if (vb.length === 4 && vb.every(Number.isFinite) && vb[2]! > 0 && vb[3]! > 0) return [vb[0]!, vb[1]!, vb[2]!, vb[3]!];
  const w = parseFloat(get("width") ?? ""), h = parseFloat(get("height") ?? "");
  if (w > 0 && h > 0 && Number.isFinite(w) && Number.isFinite(h)) return [0, 0, w, h];
  return [0, 0, MODEL_VIEW_SIDE, MODEL_VIEW_SIDE];
}

/** The model's answer (its text) read for a w × h picture padded as padGeometry pads it, or why it cannot be. */
export function readModelSvg(raw: string, w: number, h: number, side = MODEL_SIDE): ModelSvg | { readonly error: string } {
  const found = extractSvg(raw);
  if (!found) return { error: raw.includes("<svg") ? "the model's SVG was cut off before </svg> (it may have reached its token limit)" : "the model's answer holds no <svg> drawing" };
  const { svg, renamed } = dedupeIds(found);
  const tag = startTag(svg, 4);
  if (!tag) return { error: "the model's <svg> tag does not end" };
  const close = svg.lastIndexOf("</svg>");
  const inner = tag.empty ? "" : svg.slice(tag.end, close);
  const namespaces = tag.attrs.filter((a) => a.name.toLowerCase().startsWith("xmlns:")).map((a) => a.raw);
  const carried = tag.attrs.filter((a) => !PLACING.has(a.name.toLowerCase()) && !a.name.toLowerCase().startsWith("xmlns")).map((a) => a.raw);
  const toImage = modelToImage(viewOf(tag.attrs), padGeometry(w, h, side), w, h);
  return { namespaces, carried, inner, toImage, width: w, height: h, renamed };
}

/** A number as an SVG attribute writes it: enough digits that the placement lands within a nanometre. */
const num = (v: number): string => {
  const r = Number(v.toPrecision(15));
  return Object.is(r, -0) ? "0" : String(r);
};

/** The SVG the dialog gets: the picture as its viewBox (pixels), the model's drawing in one group whose transform is the
 *  model-to-picture map, then `outer` (a mirror, or a whole placement). Parses as the model's did. */
export function writeSvg(m: ModelSvg, outer: Affine = IDENTITY): string {
  const t = compose(outer, m.toImage);
  const ns = m.namespaces.length ? ` ${m.namespaces.join(" ")}` : "";
  const carried = m.carried.length ? ` ${m.carried.join(" ")}` : "";
  return `<svg xmlns="http://www.w3.org/2000/svg"${ns} viewBox="0 0 ${num(m.width)} ${num(m.height)}">\n<g transform="matrix(${t.map(num).join(" ")})"${carried}>${m.inner}</g>\n</svg>\n`;
}

/** sketch.insert_svg's placement for the vectorized drawing. */
export interface SvgPlacement {
  readonly at: Vec2;
  readonly scale: number;
  /** Degrees, counter-clockwise. */
  readonly angle: number;
  readonly align: "center" | "origin";
  readonly size_from?: "viewbox";
  readonly dpi?: number;
}

export interface PlacedSvg {
  /** The text to insert (writeSvg with the mirror or the whole map). */
  readonly text: string;
  readonly placement: SvgPlacement;
  /** "similar": the canvas is a turned, scaled (perhaps mirrored) picture, placed by `at`, `scale` and `angle`.
   *  "affine": the anchor's frame shears or stretches it, and the text carries the whole map. */
  readonly mode: "similar" | "affine";
}

/** The CSS pixel in mm: what one unit of the written SVG measures at 96 dpi. */
export const PX_MM = 25.4 / SVG_DEFAULT_DPI;
/** The insert dialog's scale bounds (insertSvg.ts MAX_SCALE, scaleOf). */
const SCALE_RANGE = [1e-9, 1e5] as const;

/** The canvas's corners (bottom-left, bottom-right, top-right, top-left of the picture, world) in `target`'s
 *  coordinates, or why the canvas does not lie on that plane. */
export function cornersOn(target: Frame, corners: readonly [Vec3, Vec3, Vec3, Vec3]): [Vec2, Vec2, Vec2, Vec2] | { readonly error: string } {
  const size = Math.max(1, ...corners.flatMap((c) => c.map(Math.abs)));
  if (corners.some((c) => Math.abs(distanceAlong(target, c)) > 1e-6 * size)) return { error: "the canvas does not lie on the plane of the sketch being edited: finish the sketch first, so the drawing goes into a new sketch on the canvas's plane" };
  return corners.map((c) => toLocal(target, c)) as [Vec2, Vec2, Vec2, Vec2];
}

/** The model's drawing placed on the picture as the canvas shows it: `local` the canvas's corners in the coordinates of
 *  the sketch it goes into (cornersOn). */
export function placeOnCanvas(m: ModelSvg, local: readonly [Vec2, Vec2, Vec2, Vec2]): PlacedSvg {
  const [bl, br, , tl] = local;
  const W = m.width, H = m.height;
  // Pixel (px, py) of the picture lies at bl + e1·px/W + e2·(1 − py/H) (canvasTrace.ts placementMaps, kind "frame").
  const e1: Vec2 = [br[0] - bl[0], br[1] - bl[1]], e2: Vec2 = [tl[0] - bl[0], tl[1] - bl[1]];
  const u: Vec2 = [e1[0] / W, e1[1] / W], v: Vec2 = [e2[0] / H, e2[1] / H];
  const centre: Vec2 = [bl[0] + (e1[0] + e2[0]) / 2, bl[1] + (e1[1] + e2[1]) / 2];
  // The insert reads the written SVG with y down and turns it about its sheet's middle: a picture placed without a
  // mirror has v = u turned a quarter left; a mirrored one has v = −u turned a quarter left, and its drawing is mirrored
  // in the text (x → W − x) so the insert's turn and scale place it.
  const c = Math.hypot(u[0], u[1]);
  const close = (a: Vec2, b: Vec2) => Math.hypot(a[0] - b[0], a[1] - b[1]) <= 1e-9 * Math.max(c, 1e-300);
  const quarter = (p: Vec2): Vec2 => [-p[1], p[0]];
  const plain = close(v, quarter(u)), mirrored = !plain && close(v, quarter([-u[0], -u[1]]));
  const scale = c / PX_MM;
  if ((plain || mirrored) && c > 0 && scale > SCALE_RANGE[0] && scale <= SCALE_RANGE[1]) {
    const dir: Vec2 = mirrored ? [-u[0], -u[1]] : u;
    const angle = (Math.atan2(dir[1], dir[0]) * 180) / Math.PI;
    const mirror: Affine = mirrored ? [-1, 0, 0, 1, W, 0] : IDENTITY;
    return { text: writeSvg(m, mirror), placement: { at: centre, scale, angle: Number(angle.toPrecision(15)), align: "center", size_from: "viewbox" }, mode: "similar" };
  }
  // The whole map in the text, read at 25.4 dpi (a unit is a millimetre) with y down: the point at (x, y) lands at
  // (x, −y), so the group writes P(px, py) with its y negated.
  const O: Vec2 = [tl[0], tl[1]];
  const whole: Affine = [u[0], -u[1], -v[0], v[1], O[0], -O[1]];
  return { text: writeSvg(m, whole), placement: { at: [0, 0], scale: 1, angle: 0, align: "origin", dpi: 25.4 }, mode: "affine" };
}

/** Where a picture pixel lands in the sketch's coordinates for a canvas with these local corners (canvasTrace.ts's map,
 *  for tests and the ghost). */
export function pixelOnCanvas(local: readonly [Vec2, Vec2, Vec2, Vec2], w: number, h: number, p: Vec2): Vec2 {
  const [bl, br, , tl] = local;
  const s = p[0] / w, t = 1 - p[1] / h;
  return [bl[0] + (br[0] - bl[0]) * s + (tl[0] - bl[0]) * t, bl[1] + (br[1] - bl[1]) * s + (tl[1] - bl[1]) * t];
}

/** The elements of `text` (writeSvg's, unmirrored and unplaced, so its units are the picture's pixels at 96 dpi) that
 *  start switched off in the Insert SVG dialog: those wholly on the padding, and a filled background that covers the
 *  picture (the model fills its square before it draws). The answer is the filter's `picks` (element index → false);
 *  the same elements have the same indices in every writeSvg of one ModelSvg, whatever its outer transform. */
export function paddingPicks(text: string, w: number, h: number): Record<number, boolean> {
  const c = classifySvg(text);
  if (c.error) return {};
  const picks: Record<number, boolean> = {};
  // The picture in the reader's millimetres: x from 0 to w·PX_MM, y from −h·PX_MM to 0 (y up), with half a pixel's slack.
  const slack = 0.5 * PX_MM;
  const [x0, x1, y0, y1] = [0, w * PX_MM, -h * PX_MM, 0];
  for (const u of c.units) {
    const b = boundsOf(u.pieces.map((i) => c.geometry[i]!));
    if (!b) continue;
    const [lo, hi] = b;
    const outside = hi[0] < x0 + slack || lo[0] > x1 - slack || hi[1] < y0 + slack || lo[1] > y1 - slack;
    const background = u.classes.includes("fill") && hi[0] - lo[0] >= 0.98 * (x1 - x0) && hi[1] - lo[1] >= 0.98 * (y1 - y0);
    if (outside || background) picks[u.el] = false;
  }
  return picks;
}
