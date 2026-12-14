// Adapted from solidcraft crates/doc/src/canvas.rs, crates/kernel/src/backend/affine.rs (rect_of_aspect),
// crates/engine/src/cmd/sketch_canvas.rs and crates/engine/src/cmd/canvas_svg.rs (is_svg) at 0d753a903ace19a2d8c0ddee6f98d845df70b223
// (MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md).
//
// Canvases: reference images on planes, kept in the design to trace over (docs/plans/2026-12-13-plan-scans.md, P3). The
// model and its maths, pure: an image's header read before any decode (image_info) and its caps, a canvas's corners on
// its plane (corners), the frame its anchor's sketch points give it (frame_corners, rect_of_aspect), the turn Straighten
// makes (straighten_turn, wrap_angle), the outline Frame Sketch fills (fill_outline), the plane a canvas lies on, and the
// views the viewport draws. A photo's EXIF orientation (#19112, src/image/orientation.ts) is read when it is inserted and
// kept: the canvas is shaped by its pixels as they show (shown_pixels), upright. cadops.ts runs the commands; replay.ts keeps the canvases as the log's canvas steps leave them.
//
// Where NuoCAD differs from upstream: the image is a project asset (`assets/<sha256>.png|jpg`, src/ops/assets.ts) the
// command names as `path`, never a file the core reads; an SVG is drawn into a PNG by the app before it becomes an asset
// (src/ui/canvasSvg.ts), so the core takes PNG and JPEG only; an image's declared size is capped (MAX_CANVAS_PIXELS) as
// well as its bytes; a canvas's plane is an origin plane (with upstream's names and aliases), a body's flat face by
// reference (canvasops.ts) or an explicit one, moved by a numeric `offset` (no construction planes or expressions yet);
// there are no components.

import type { Frame, Vec2, Vec3 } from "../kernel/types.js";
import type { SketchModel } from "../sketch/model.js";
import type { EntityRef } from "../log/document.js";
import { imageHeader, shownSize } from "../image/orientation.js";

/** Upstream MAX_CANVAS_BYTES: the most bytes a canvas image may have. */
export const MAX_CANVAS_BYTES = 16 * 2 ** 20;
/** The most pixels an image's header may declare (width × height): 2^27, what upstream's image decoder allows by default
 *  (512 MiB of RGBA). Read from the header before anything is decoded, so a small file that declares a huge picture never
 *  reaches a decoder. */
export const MAX_CANVAS_PIXELS = 2 ** 27;
/** A canvas image's asset name: its bytes' SHA-256 and the format's extension. */
export const CANVAS_ASSET = /^assets\/[0-9a-f]{64}\.(png|jpg)$/;
/** Upstream's width bounds (`width` must be positive): above 1e-6 and below 1e7 mm. */
export const MIN_CANVAS_WIDTH = 1e-6;
export const MAX_CANVAS_WIDTH = 1e7;
/** Upstream's bound on an angle or opacity it reads (params::finite): below 1e9 in size. */
export const MAX_CANVAS_NUMBER = 1e9;

export type ImageFormat = "png" | "jpeg";

/** Upstream image_info (through image_orientation::header): a PNG's or a JPEG's format and size in pixels as the file
 *  stores them, and its EXIF orientation (1 to 8), read from its header; null for anything else, or a header that
 *  declares no size. */
export function imageInfo(b: Uint8Array): { readonly format: ImageFormat; readonly pixels: readonly [number, number]; readonly orientation: number } | null {
  const h = imageHeader(b);
  return h ? { format: h.format, pixels: h.stored, orientation: h.orientation } : null;
}

/** Upstream Canvas::shown_pixels: a canvas's (or an image's) width and height in pixels as it shows, its orientation
 *  applied: what it is shaped by. No orientation is 1, as stored (a canvas inserted before orientations were read). */
export function shownPixels(c: { readonly pixels: readonly [number, number]; readonly orientation?: number }): [number, number] {
  return shownSize(c.pixels, c.orientation);
}

/** Past a `<!…>` declaration whose body starts at `k`, in a text of `length` characters whose `j`th is `code(j)` (bytes
 *  or a string): its internal subset (`[…]`) and quoted strings may hold `>`. The text's end when it does not close. One
 *  pass, so a declaration crafted to make a pattern backtrack costs no more than its length (cleanSvg uses it too). */
export function afterDeclaration(code: (j: number) => number, length: number, k: number): number {
  let depth = 0, quote: number | null = null;
  for (let j = k; j < length; j++) {
    const c = code(j);
    if (quote !== null) {
      if (c === quote) quote = null;
    } else if (c === 0x22 || c === 0x27) quote = c;
    else if (c === 0x5b) depth++;
    else if (c === 0x5d) depth = Math.max(0, depth - 1);
    else if (c === 0x3e && depth === 0) return j + 1;
  }
  return length;
}

/** Upstream is_svg: whether `bytes` look like an SVG file rather than a PNG or JPEG. After a byte-order mark, white space
 *  and the prolog (an XML declaration, processing instructions, comments and a DOCTYPE, however long), the root element is
 *  `svg` (a namespace prefix allowed). A gzipped file counts too, so it can be refused as a compressed SVG. */
export function isSvg(bytes: Uint8Array): boolean {
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) return true;
  let i = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  const at = (s: string, k: number) => [...s].every((c, j) => bytes[k + j] === c.charCodeAt(0));
  /** Past the first `end` from `k`; the end of the bytes when there is none. */
  const after = (k: number, end: string) => {
    for (let j = k; j + end.length <= bytes.length; j++) if (at(end, j)) return j + end.length;
    return bytes.length;
  };
  const space = (c: number | undefined) => c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0c || c === 0x0d;
  for (;;) {
    while (space(bytes[i])) i++;
    if (at("<?", i)) i = after(i + 2, "?>");
    else if (at("<!--", i)) i = after(i + 4, "-->");
    else if (at("<!", i)) i = afterDeclaration((j) => bytes[j]!, bytes.length, i + 2);
    else break;
  }
  if (bytes[i] !== 0x3c) return false;
  let j = i + 1;
  while (j < bytes.length && !space(bytes[j]) && bytes[j] !== 0x3e && bytes[j] !== 0x2f) j++;
  const name = String.fromCharCode(...bytes.subarray(i + 1, Math.min(j, i + 1 + 256)));
  return name === "svg" || name.endsWith(":svg");
}

/** Upstream too_large (#17922): the refusal of an image over MAX_CANVAS_BYTES, its size when known, and what to do. */
export function tooLarge(size?: number): string {
  const megabytes = (bytes: number) => `${(bytes / 2 ** 20).toFixed(1)} MB`;
  const seen = size === undefined ? "" : `${megabytes(size)}; `;
  return `the image is too large (${seen}the limit for a canvas or decal image is ${megabytes(MAX_CANVAS_BYTES)}). Use a smaller or more compressed image, for example by exporting the photo at a lower quality or resolution`;
}

/** What a canvas image is, read from its header, or why `bytes` cannot be one. */
export function canvasImage(bytes: Uint8Array): { readonly format: ImageFormat; readonly pixels: readonly [number, number]; readonly orientation: number; readonly ext: "png" | "jpg" } | { readonly error: string } {
  if (bytes.length > MAX_CANVAS_BYTES) return { error: tooLarge(bytes.length) };
  if (isSvg(bytes)) {
    if (bytes[0] === 0x1f) return { error: "a compressed SVG (SVGZ) cannot be inserted: save it as a plain SVG" };
    return { error: "an SVG is drawn into a PNG before it becomes a canvas image: the app's Insert Canvas does that; the core takes the PNG or JPEG bytes" };
  }
  const info = imageInfo(bytes);
  if (!info) return { error: "only PNG, JPEG and SVG images can be inserted" };
  const [w, h] = info.pixels;
  if (w * h > MAX_CANVAS_PIXELS) return { error: `the image declares ${w} × ${h} pixels, more than the ${MAX_CANVAS_PIXELS} a canvas image may have. Use a smaller image, for example by exporting it at a lower resolution` };
  return { ...info, ext: info.format === "png" ? "png" : "jpg" };
}

/** The sketch points a canvas's corners follow (upstream CanvasAnchor): its sketch.create step id and point ids. */
export interface CanvasAnchor {
  readonly sketch: string;
  readonly bottom_left: string;
  readonly bottom_right: string;
  readonly top_left?: string;
}

/** A canvas as the log's steps leave it (upstream Canvas). `angle` in radians; `center` on its plane, in mm. */
export interface CanvasState {
  /** The canvas.insert step id. */
  readonly id: string;
  name: string;
  readonly asset: string;
  readonly format: ImageFormat;
  /** The image's size in pixels as the file stores it. */
  readonly pixels: readonly [number, number];
  /** The EXIF orientation the canvas shows its image by, 1 to 8 (#19112): the file's, read when it was inserted. */
  readonly orientation: number;
  readonly frame: Frame;
  center: Vec2;
  width: number;
  angle: number;
  opacity: number;
  flip: boolean;
  visible: boolean;
  locked: boolean;
  anchor: CanvasAnchor | null;
  /** The body face the canvas lies on, when it lies on the face itself (plane {face}, no offset): upstream's decal, a
   *  picture that is part of the body's look (Canvas::on_face). The viewport draws only the part of the face there is. */
  readonly face?: EntityRef;
}

/** Upstream Canvas::height: the width times the image's aspect as it shows. */
export function canvasHeight(c: Pick<CanvasState, "width" | "pixels"> & { readonly orientation?: number }): number {
  const [w, h] = shownPixels(c);
  return w === 0 ? c.width : (c.width * h) / w;
}

/** Upstream Canvas::corners: bottom-left, bottom-right, top-right, top-left of the image on its plane (mirrored, the
 *  image's own bottom-left is on the right). */
export function canvasCorners(c: Pick<CanvasState, "width" | "pixels" | "angle" | "center" | "flip"> & { readonly orientation?: number }): [Vec2, Vec2, Vec2, Vec2] {
  const hw = c.width / 2, hh = canvasHeight(c) / 2;
  const s = Math.sin(c.angle), co = Math.cos(c.angle);
  const rot = (x: number, y: number): Vec2 => [c.center[0] + x * co - y * s, c.center[1] + x * s + y * co];
  const f = c.flip ? -1 : 1;
  return [rot(-hw * f, -hh), rot(hw * f, -hh), rot(hw * f, hh), rot(-hw * f, hh)];
}

/** Upstream rect_of_aspect (solidcore math.rs): the rectangle on bottom-left `bl` and bottom-right `br`, its height the
 *  top-left corner's (`tl`) or the bottom edge's length times `aspect`; null when it has no area. */
export function rectOfAspect(bl: Vec2, br: Vec2, tl: Vec2 | null, aspect: number): [Vec2, Vec2, Vec2, Vec2] | null {
  const along: Vec2 = [br[0] - bl[0], br[1] - bl[1]];
  const up: Vec2 = tl ? [tl[0] - bl[0], tl[1] - bl[1]] : [-along[1] * aspect, along[0] * aspect];
  const w = Math.hypot(...along), h = Math.hypot(...up);
  if (!(w > 1e-9 && h > 1e-9 && Number.isFinite(w) && Number.isFinite(h))) return null;
  if (Math.abs(along[0] * up[1] - along[1] * up[0]) <= 1e-6 * w * h) return null;
  return [bl, br, [br[0] + up[0], br[1] + up[1]], [bl[0] + up[0], bl[1] + up[1]]];
}

/** Upstream Canvas::frame_corners: the image's corners (bl, br, tr, tl) when its frame's bottom-left, bottom-right and
 *  (when given) top-left corners are these points; null when they make a frame with no area. */
export function frameCorners(c: Pick<CanvasState, "pixels" | "flip"> & { readonly orientation?: number }, bl: Vec2, br: Vec2, tl: Vec2 | null): [Vec2, Vec2, Vec2, Vec2] | null {
  const [pw, ph] = shownPixels(c);
  const r = rectOfAspect(bl, br, tl, pw === 0 ? 1 : ph / pw);
  if (!r) return null;
  const [a, b, t, l] = r;
  return c.flip ? [b, a, l, t] : [a, b, t, l];
}

/** Upstream straighten_turn: the turn (radians) that brings a line in direction `now` to direction `target`, the shorter
 *  way: a line has no arrow, so the turn is in (-90°, 90°]. */
export function straightenTurn(now: number, target: number): number {
  const d = remEuclid(target - now, Math.PI);
  return d > Math.PI / 2 ? d - Math.PI : d;
}

/** Upstream wrap_angle: an angle in radians brought into (-180°, 180°]. */
export function wrapAngle(a: number): number {
  const w = remEuclid(a, 2 * Math.PI);
  return w > Math.PI ? w - 2 * Math.PI : w;
}

function remEuclid(a: number, b: number): number {
  const r = a % b;
  return r < 0 ? r + Math.abs(b) : r;
}

/** A point of a plane in the world. */
export function toWorld(f: Frame, p: Vec2): Vec3 {
  return [f.origin[0] + p[0] * f.xDir[0] + p[1] * f.yDir[0], f.origin[1] + p[0] * f.xDir[1] + p[1] * f.yDir[1], f.origin[2] + p[0] * f.xDir[2] + p[1] * f.yDir[2]];
}

/** A world point in a plane's coordinates (projected onto it). */
export function toLocal(f: Frame, q: Vec3): Vec2 {
  const d: Vec3 = [q[0] - f.origin[0], q[1] - f.origin[1], q[2] - f.origin[2]];
  return [d[0] * f.xDir[0] + d[1] * f.xDir[1] + d[2] * f.xDir[2], d[0] * f.yDir[0] + d[1] * f.yDir[1] + d[2] * f.yDir[2]];
}

/** How far a world point is from a plane, along its normal. */
export function distanceAlong(f: Frame, q: Vec3): number {
  return (q[0] - f.origin[0]) * f.normal[0] + (q[1] - f.origin[1]) * f.normal[1] + (q[2] - f.origin[2]) * f.normal[2];
}

/** The origin planes by upstream's names and aliases, any case (Plane::named): Top is XY, Front XZ, Right YZ. */
export function originPlaneName(plane: unknown): "XY" | "XZ" | "YZ" | null {
  if (typeof plane !== "string") return null;
  switch (plane.toLowerCase()) {
    case "xy":
    case "top":
      return "XY";
    case "xz":
    case "front":
      return "XZ";
    case "yz":
    case "right":
      return "YZ";
    default:
      return null;
  }
}

/** The frame a canvas lies on: `base` (an origin plane, or an explicit one) moved `offset` along its normal. A canvas on
 *  XZ is saved upright (upstream: its frame flipped about x, so its top is +z and it faces Front view), the offset still
 *  moving along XZ's own normal (+y). */
export function canvasFrame(base: Frame, origin: "XY" | "XZ" | "YZ" | null, offset: number): Frame {
  const moved: Frame = offset ? { ...base, origin: [base.origin[0] + base.normal[0] * offset, base.origin[1] + base.normal[1] * offset, base.origin[2] + base.normal[2] * offset] } : base;
  if (origin !== "XZ") return moved;
  const neg = (v: Vec3): Vec3 => [-v[0], -v[1], -v[2]];
  return { ...moved, yDir: neg(moved.yDir), normal: neg(moved.normal) };
}

/** Upstream's default canvas name: "Canvas" (a decal's: "Decal") and the first number no canvas's name has. */
export function freeCanvasName(names: ReadonlySet<string>, base = "Canvas"): string {
  for (let n = 1; ; n++) if (!names.has(`${base}${n}`)) return `${base}${n}`;
}

/**
 * Upstream fill_outline: the smallest closed outline of four lines in `model` that holds the centre of an image whose
 * frame has corners `bl`, `br`, `tl` (sketch coordinates), as the ids of the outline's points to tie the image's
 * bottom-left, bottom-right and top-left corners to: the outline's corner nearest the image's bottom-left, its neighbour
 * along the image's bottom edge, and its other neighbour. Line ends at one place count as one corner, so projected edges
 * with points of their own close an outline too. Null when no convex outline of four lines holds the centre.
 */
export function fillOutline(model: SketchModel, [bl, br, tl]: readonly [Vec2, Vec2, Vec2]): [string, string, string] | null {
  const MOST_LINES = 2000;
  const dist = (a: Vec2, b: Vec2) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const cross = (o: Vec2, a: Vec2, b: Vec2) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const centre: Vec2 = [(br[0] + tl[0]) / 2, (br[1] + tl[1]) / 2];
  const tolerance = 1e-6 * Math.max(dist(bl, br), dist(bl, tl), 1);
  const points = new Map(model.points.map((p) => [p.id, p]));
  const corners: { at: Vec2; point: string }[] = [];
  const edges: [number, number][] = [];
  for (const curve of model.curves.slice(0, MOST_LINES)) {
    if (curve.type !== "line") continue;
    const pa = points.get(curve.start), pb = points.get(curve.end);
    if (!pa || !pb) continue;
    const [a, b] = [pa, pb].map((p) => {
      const k = corners.findIndex((c) => dist(c.at, p.pos) <= tolerance);
      if (k >= 0) return k;
      corners.push({ at: p.pos, point: p.id });
      return corners.length - 1;
    }) as [number, number];
    const e: [number, number] = [Math.min(a, b), Math.max(a, b)];
    if (a !== b && !edges.some((x) => x[0] === e[0] && x[1] === e[1])) edges.push(e);
  }
  const next: number[][] = corners.map(() => []);
  for (const [a, b] of edges) {
    next[a]!.push(b);
    next[b]!.push(a);
  }
  const place = (k: number) => corners[k]!.at;
  const oneWay = (v: readonly number[]) => v.every((t) => t > 0) || v.every((t) => t < 0);
  let best: { quad: [number, number, number, number]; area: number } | null = null;
  for (let c0 = 0; c0 < next.length; c0++) {
    const around = next[c0]!;
    for (let j = 0; j < around.length; j++) {
      const c1 = around[j]!;
      for (const c3 of around.slice(j + 1)) {
        for (const c2 of next[c1]!) {
          if (c2 === c0 || c2 === c3 || c2 === c1 || !next[c3]!.includes(c2)) continue;
          const q = [place(c0), place(c1), place(c2), place(c3)];
          const turns = [0, 1, 2, 3].map((k) => cross(q[k]!, q[(k + 1) % 4]!, q[(k + 2) % 4]!));
          const holds = [0, 1, 2, 3].map((k) => cross(q[k]!, q[(k + 1) % 4]!, centre));
          if (!(oneWay(turns) && oneWay(holds))) continue;
          const area = Math.abs(cross(q[0]!, q[1]!, q[2]!) + cross(q[0]!, q[2]!, q[3]!)) / 2;
          if (!best || area < best.area) best = { quad: [c0, c1, c2, c3], area };
        }
      }
    }
  }
  if (!best) return null;
  const quad = best.quad;
  const q = quad.map(place);
  let k = 0;
  for (let n = 1; n < 4; n++) if (dist(q[n]!, bl) < dist(q[k]!, bl)) k = n;
  const before = (k + 3) % 4, after = (k + 1) % 4;
  const along = (n: number) => (q[n]![0] - q[k]![0]) * (br[0] - bl[0]) + (q[n]![1] - q[k]![1]) * (br[1] - bl[1]);
  const [right, up] = along(after) >= along(before) ? [after, before] : [before, after];
  const id = (n: number) => corners[quad[n]!]!.point;
  return [id(k), id(right), id(up)];
}

/** Upstream canvas_anchor_frame: the image's corners (bl, br, tr, tl) in its anchor sketch's coordinates, from the
 *  sketch's points as solved now, or why they do not make a frame. */
export function anchorFrame(c: Pick<CanvasState, "name" | "pixels" | "flip"> & { readonly orientation?: number }, anchor: CanvasAnchor, model: SketchModel, sketchName: string): [Vec2, Vec2, Vec2, Vec2] | { readonly error: string } {
  const point = (id: string) => model.points.find((p) => p.id === id)?.pos;
  for (const id of [anchor.bottom_left, anchor.bottom_right, ...(anchor.top_left !== undefined ? [anchor.top_left] : [])]) {
    if (!point(id)) return { error: `sketch \`${sketchName}\` has no point \`${id}\`` };
  }
  const r = frameCorners(c, point(anchor.bottom_left)!, point(anchor.bottom_right)!, anchor.top_left !== undefined ? point(anchor.top_left)! : null);
  return r ?? { error: `the corners ${c.name} follows in sketch \`${sketchName}\` make a frame with no area: its points coincide or lie on one line` };
}

/** A canvas as the snapshot and get_state show it, for the viewport to draw. `frame` is the plane the image lies on (its
 *  anchor sketch's while its anchor holds), `corners` its world corners (bottom-left, bottom-right, top-right, top-left of
 *  the image), `center`, `width`, `angle` (degrees) and `height` (from the image's aspect) its own placement on `plane`. */
export interface CanvasView {
  readonly id: string;
  readonly name: string;
  readonly asset: string;
  readonly format: ImageFormat;
  /** The image's size in pixels as the file stores it. */
  readonly pixels: readonly [number, number];
  /** Its EXIF orientation when it is not 1 (as stored): the image shows turned or mirrored by it. */
  readonly orientation?: number;
  readonly plane: Frame;
  readonly center: Vec2;
  readonly width: number;
  readonly height: number;
  readonly angle: number;
  readonly opacity: number;
  readonly flip: boolean;
  readonly visible: boolean;
  readonly locked: boolean;
  readonly anchor: CanvasAnchor | null;
  /** The body face it lies on, when it lies on the face itself (CanvasState.face). */
  readonly face?: EntityRef;
  /** Whether the anchor places the image now: false when its sketch or points are gone, or make no frame (the image is
   *  then where its own placement puts it, as upstream's canvas_corners falls back). */
  readonly anchored: boolean;
  readonly frame: Frame;
  readonly corners: readonly [Vec3, Vec3, Vec3, Vec3];
}

/** The canvases' views, their anchors read against the sketches as they are solved now. */
export function canvasViews(canvases: Iterable<Readonly<CanvasState>>, sketchOf: (id: string) => { readonly frame: Frame; readonly model: SketchModel; readonly name: string } | undefined): CanvasView[] {
  const out: CanvasView[] = [];
  for (const c of canvases) {
    const sk = c.anchor ? sketchOf(c.anchor.sketch) : undefined;
    const held = c.anchor && sk ? anchorFrame(c, c.anchor, sk.model, sk.name) : null;
    const anchored = Array.isArray(held);
    const frame = anchored ? sk!.frame : c.frame;
    const local = anchored ? held : canvasCorners(c);
    out.push({
      id: c.id,
      name: c.name,
      asset: c.asset,
      format: c.format,
      pixels: [c.pixels[0], c.pixels[1]],
      ...(c.orientation !== 1 ? { orientation: c.orientation } : {}),
      plane: c.frame,
      center: [c.center[0], c.center[1]],
      width: c.width,
      height: canvasHeight(c),
      angle: (c.angle * 180) / Math.PI,
      opacity: c.opacity,
      flip: c.flip,
      visible: c.visible,
      locked: c.locked,
      anchor: c.anchor ? { ...c.anchor } : null,
      ...(c.face ? { face: { ...c.face } } : {}),
      anchored,
      frame,
      corners: local.map((p) => toWorld(frame, p)) as [Vec3, Vec3, Vec3, Vec3],
    });
  }
  return out;
}
