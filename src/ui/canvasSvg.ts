// Adapted from solidcraft crates/engine/src/cmd/canvas_svg.rs at 54dafd856a4ca349dfce7ece7446447405a3a761
// (MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md).
//
// An SVG given as a canvas image, drawn into a PNG before it becomes a project asset (docs/plans/2026-12-13-plan-scans.md,
// P3). The design keeps the picture, not the drawing, so the canvas reopens and draws as any PNG canvas does.
//
// Where NuoCAD differs from upstream: upstream draws with resvg inside the engine; here the app draws in the browser (an
// SVG `<img>` on a 2D canvas), and the core (src/ops/canvas.ts) refuses SVG bytes. The browser is kept from reading
// anything but the file itself twice over: the text is cleaned first (no scripts, event handlers, `foreignObject`,
// DOCTYPE, `@import`, or references other than `#fragment` and inline `data:image/…`), and an SVG drawn as an image runs
// no script and loads nothing anyway. Text draws with the browser's fonts, which resvg (fonts off) leaves out. The sizes
// and refusals are upstream's: the longest side 1024 pixels unless asked, at most 4096, a compressed SVG (SVGZ) refused.
//
// The pure parts (cleanSvg, svgSize, rasterSize, prepareSvg) take text and give text; rasterizeSvg alone needs a DOM.

import { afterDeclaration, isSvg } from "../ops/canvas";
import { errorText } from "../util/error";

export { isSvg };

/** Upstream DEFAULT_SIDE: the longest side of the drawn picture when none is asked for, in pixels. */
export const DEFAULT_SIDE = 1024;
/** Upstream MAX_SIDE: the largest longest side that may be asked for, in pixels. */
export const MAX_SIDE = 4096;
/** The size of an SVG that gives neither `width`/`height` nor a `viewBox` (the CSS default for a replaced element's
 *  missing size is 300 × 150; resvg takes 100 × 100): upstream's. */
const FALLBACK_SIZE = 100;
/** CSS pixels per millimetre (96 dpi). */
const PX_PER_MM = 96 / 25.4;

/** An SVG's size in CSS pixels (user units). */
export interface SvgSize {
  readonly width: number;
  readonly height: number;
}

/** What drawing an SVG gives: the PNG's bytes and its size, or why it could not be drawn. */
export type Rasterized =
  | { readonly ok: true; readonly png: Uint8Array; readonly pixels: readonly [number, number] }
  | { readonly ok: false; readonly error: string };

/** `text` without its comments, as `<!--[\s\S]*?-->` takes them (one that does not close stays), in one pass: the
 *  pattern scans to the end for each `<!--` that does not close. */
function withoutComments(text: string): string {
  let out = "", from = 0;
  for (let i; (i = text.indexOf("<!--", from)) !== -1; ) {
    const end = text.indexOf("-->", i + 4);
    if (end === -1) break;
    out += text.slice(from, i);
    from = end + 3;
  }
  return out + text.slice(from);
}

/** The root `<svg …>` start tag's attributes, from the first element after any prolog; null when there is none. The
 *  text is cut after its last `>`, so a start tag that does not close fails at once instead of scanning to the end. */
function rootAttributes(text: string): Map<string, string> | null {
  const bare = withoutComments(text);
  const m = /<(?:[A-Za-z_][\w.-]*:)?svg(\s[^>]*)?\/?>/.exec(bare.slice(0, bare.lastIndexOf(">") + 1));
  if (!m) return null;
  const attrs = new Map<string, string>();
  for (const a of (m[1] ?? "").matchAll(/([A-Za-z_:][\w.:-]*)\s*=\s*("([^"]*)"|'([^']*)')/g)) attrs.set(a[1]!, a[3] ?? a[4] ?? "");
  return attrs;
}

/** A length in CSS pixels: a number with an absolute unit or none; null for a percentage, an unknown unit or nonsense. */
function lengthPx(s: string | undefined): number | null {
  if (s === undefined) return null;
  const m = /^\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)\s*([a-z]*)\s*$/.exec(s);
  if (!m) return null;
  const v = Number(m[1]);
  const k = ({ "": 1, px: 1, mm: PX_PER_MM, cm: 10 * PX_PER_MM, in: 96, pt: 96 / 72, pc: 16 } as Record<string, number>)[m[2]!];
  return k === undefined || !Number.isFinite(v * k) ? null : v * k;
}

/** The root's `viewBox` as [x, y, width, height], when it gives one of positive size. */
function viewBoxOf(attrs: Map<string, string>): [number, number, number, number] | null {
  const n = (attrs.get("viewBox") ?? "").trim().split(/[\s,]+/).filter((s) => s !== "").map(Number);
  return n.length === 4 && n.every(Number.isFinite) && n[2]! > 0 && n[3]! > 0 ? [n[0]!, n[1]!, n[2]!, n[3]!] : null;
}

/** An SVG's size in CSS pixels, as resvg reads it: `width` and `height` (absolute units at 96 dpi), a missing one taken
 *  from the `viewBox`'s shape, both missing the `viewBox`'s size, nothing at all 100 × 100. Null when the text has no
 *  `svg` root or the size is not a positive finite one ("the SVG has no size"). */
export function svgSize(text: string): SvgSize | null {
  const attrs = rootAttributes(text);
  if (!attrs) return null;
  const vb = viewBoxOf(attrs);
  let w = lengthPx(attrs.get("width")), h = lengthPx(attrs.get("height"));
  if (w === null && h === null) [w, h] = vb ? [vb[2], vb[3]] : [FALLBACK_SIZE, FALLBACK_SIZE];
  else if (w === null) w = vb ? (h! * vb[2]) / vb[3] : FALLBACK_SIZE;
  else if (h === null) h = vb ? (w * vb[3]) / vb[2] : FALLBACK_SIZE;
  return w > 0 && h! > 0 && Number.isFinite(w) && Number.isFinite(h!) ? { width: w, height: h! } : null;
}

/** The picture's size in pixels for an SVG of `size` drawn with its longest side `side` (clamped to 1…MAX_SIDE; not a
 *  finite number means DEFAULT_SIDE): its shape kept, each side rounded and at least 1 (upstream's). */
export function rasterSize(size: SvgSize, side: number = DEFAULT_SIDE): readonly [number, number] {
  const s = Number.isFinite(side) ? Math.min(MAX_SIDE, Math.max(1, Math.round(side))) : DEFAULT_SIDE;
  const scale = s / Math.max(size.width, size.height);
  const px = (x: number) => Math.min(MAX_SIDE, Math.max(1, Math.round(x * scale)));
  return [px(size.width), px(size.height)];
}

/** Whether a reference may stay: a fragment in this document, or an inline raster image. */
const safeRef = (v: string) => /^\s*(#|data:image\/(png|jpeg|gif|webp);)/i.test(v);

/** `text` with each `<!DOCTYPE …>` taken out, read as isSvg reads a declaration (quoted strings and the internal subset
 *  may hold `>`); one that does not close runs to the end. A pattern for it backtracks exponentially on brackets in quotes
 *  (`<!DOCTYPE "[]""[]"…'['>`); this is one pass. */
function withoutDoctype(text: string): string {
  const re = /<!DOCTYPE/gi;
  let out = "", from = 0;
  for (let m; (m = re.exec(text)); ) {
    out += text.slice(from, m.index);
    from = re.lastIndex = afterDeclaration((j) => text.charCodeAt(j), text.length, m.index + 2);
  }
  return out + text.slice(from);
}

/** `text` with each `script` and `foreignObject` element taken out with what it holds: from its start tag to the first
 *  `/>` or end tag of its name after it, as `<(name)\b[\s\S]*?(?:\/>|<\/\1\s*>)` takes them, a start with neither
 *  left for withoutTags. That pattern scans to the end for each start that does not close, so a file full of unclosed
 *  `<script` costs its length squared; here the end tags are found once and each search goes on from the last. */
function withoutElements(text: string): string {
  const ends = new Map<string, { readonly at: [number, number][]; next: number }>();
  for (const m of text.matchAll(/<\/((?:[\w.-]+:)?(?:script|foreignObject))\s*>/gi)) {
    const name = m[1]!.toLowerCase();
    if (!ends.has(name)) ends.set(name, { at: [], next: 0 });
    ends.get(name)!.at.push([m.index, m.index + m[0].length]);
  }
  const re = /<((?:[\w.-]+:)?(?:script|foreignObject))\b/gi;
  let out = "", from = 0, slash = -2;
  for (let m; (m = re.exec(text)); ) {
    const k = re.lastIndex;
    if (slash !== -1 && slash < k) slash = text.indexOf("/>", k);
    const close = ends.get(m[1]!.toLowerCase());
    while (close && close.next < close.at.length && close.at[close.next]![0] < k) close.next++;
    const tag = close?.at[close.next];
    const end = slash !== -1 && (!tag || slash < tag[0]) ? slash + 2 : tag ? tag[1] : -1;
    if (end === -1) continue;
    out += text.slice(from, m.index);
    from = re.lastIndex = end;
  }
  return out + text.slice(from);
}

/** `text` with each `script` or `foreignObject` start or end tag left over taken out, to its first `>`: one pass. */
function withoutTags(text: string): string {
  const re = /<\/?(?:[\w.-]+:)?(?:script|foreignObject)\b/gi;
  let out = "", from = 0;
  for (let m; (m = re.exec(text)); ) {
    const gt = text.indexOf(">", re.lastIndex);
    if (gt === -1) break;
    out += text.slice(from, m.index);
    from = re.lastIndex = gt + 1;
  }
  return out + text.slice(from);
}

/** `text` with each `url(…)` but a fragment or an inline raster image made `none`, a `url(` taken as
 *  `url\(\s*(['"]?)([^)'"]*)\1\s*\)` takes it. That pattern scans to the end for each `url(` that does not close
 *  (`url(url(url(…`); here the search for the end of the reference goes on from the last. */
function withoutFarUrls(text: string): string {
  const re = /url\(\s*(['"]?)/gi;
  const stops = (c: string | undefined) => c === ")" || c === "'" || c === '"';
  let out = "", from = 0, stop = -2;
  for (let m; (m = re.exec(text)); ) {
    const k = re.lastIndex, q = m[1]!;
    if (stop !== -1 && stop < k) for (stop = k; stop < text.length && !stops(text[stop]); stop++);
    if (stop === text.length) stop = -1;
    if (stop === -1) break;
    let end = stop;
    if (q !== "" && text[end++] !== q) continue;
    while (q !== "" && /\s/.test(text[end] ?? "")) end++;
    if (text[end] !== ")") continue;
    out += text.slice(from, m.index) + (safeRef(text.slice(k, stop)) ? text.slice(m.index, end + 1) : "none");
    from = re.lastIndex = end + 1;
  }
  return out + text.slice(from);
}

/** The SVG with everything that could run or reach past the file taken out: `script`, `foreignObject` (HTML inside an
 *  SVG), the DOCTYPE (and so entities), `on…` event attributes, `href`/`xlink:href` other than a fragment or an inline
 *  raster image, `@import`, and `url(…)` other than a fragment or an inline raster image. What is left draws as before.
 *  Linear in the text's length: each pattern left fails at a start without scanning on past the next match's. */
export function cleanSvg(text: string): string {
  return withoutFarUrls(
    withoutTags(withoutElements(withoutDoctype(text)))
      .replace(/\s(?:[\w.-]+:)?on[a-z]+\s*=\s*("[^"]*"|'[^']*')/gi, "")
      .replace(/(\s(?:xlink:)?href\s*=\s*)("([^"]*)"|'([^']*)')/gi, (all, pre: string, _q, d?: string, s?: string) =>
        safeRef(d ?? s ?? "") ? all : `${pre}"#"`)
      .replace(/@import[^;]*;?/gi, ""),
  );
}

/** The cleaned SVG ready to draw at its picture's size: the root's `width` and `height` set to the pixels (a missing
 *  `viewBox` added so the drawing scales with them), or why it cannot be drawn (upstream's refusals). */
export function prepareSvg(
  bytes: Uint8Array,
  side: number = DEFAULT_SIDE,
): { readonly ok: true; readonly svg: string; readonly pixels: readonly [number, number] } | { readonly ok: false; readonly error: string } {
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
    return { ok: false, error: "a compressed SVG (SVGZ) cannot be inserted: save it as a plain SVG" };
  }
  if (!isSvg(bytes)) return { ok: false, error: "the SVG cannot be read: its root element is not `svg`" };
  const text = cleanSvg(new TextDecoder().decode(bytes));
  const size = svgSize(text);
  if (!size) return { ok: false, error: "the SVG has no size" };
  const pixels = rasterSize(size, side);
  const attrs = rootAttributes(text)!;
  const vb = viewBoxOf(attrs) ? "" : ` viewBox="0 0 ${size.width} ${size.height}"`;
  const svg = text.replace(/<((?:[A-Za-z_][\w.-]*:)?svg)(\s[^>]*?)?(\/?)>/, (_all, tag: string, rest = "", close: string) => {
    const kept = rest.replace(/\s(?:width|height|preserveAspectRatio)\s*=\s*("[^"]*"|'[^']*')/g, "");
    return `<${tag}${kept}${vb} width="${pixels[0]}" height="${pixels[1]}" preserveAspectRatio="none"${close}>`;
  });
  return { ok: true, svg, pixels };
}

/** The SVG drawn into a PNG whose longest side is `side` pixels (DEFAULT_SIDE unless given; 1…MAX_SIDE), its shape kept,
 *  transparent where the drawing leaves the page bare. Browser only: it draws through an `<img>` onto a 2D canvas. Errors
 *  are values. */
export async function rasterizeSvg(bytes: Uint8Array, options: { readonly side?: number } = {}): Promise<Rasterized> {
  const prepared = prepareSvg(bytes, options.side);
  if (!prepared.ok) return prepared;
  const [w, h] = prepared.pixels;
  const url = URL.createObjectURL(new Blob([prepared.svg], { type: "image/svg+xml" }));
  try {
    const img = new Image(w, h);
    img.decoding = "async";
    const loaded = await new Promise<boolean>((resolve) => {
      img.onload = () => resolve(true);
      img.onerror = () => resolve(false);
      img.src = url;
    });
    if (!loaded) return { ok: false, error: "the SVG cannot be read: the browser could not draw it" };
    const canvas = document.createElement("canvas");
    [canvas.width, canvas.height] = [w, h];
    const g = canvas.getContext("2d");
    if (!g) return { ok: false, error: "the SVG's picture cannot be made" };
    g.drawImage(img, 0, 0, w, h);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!blob) return { ok: false, error: "the SVG's picture cannot be written" };
    return { ok: true, png: new Uint8Array(await blob.arrayBuffer()), pixels: [w, h] };
  } catch (e) {
    return { ok: false, error: `the SVG's picture cannot be made: ${errorText(e)}` };
  } finally {
    URL.revokeObjectURL(url);
  }
}
