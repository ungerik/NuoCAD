// Adapted from solidcraft crates/io/src/svg.rs and crates/io/src/sketch2d.rs at 54dafd856a4ca349dfce7ece7446447405a3a761
// (MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md).
//
// SVG (W3C SVG 1.1) geometry for sketches: `path` (all commands), `line`, `rect`, `circle`, `ellipse`, `polyline`,
// `polygon` and `text`, with `transform`s on elements and groups. User units are CSS pixels (1/96 in, or 1/dpi) unless
// the root's `width`/`height` carry units with a `viewBox`; y is flipped so the drawing reads upright in the sketch. A
// shape the file draws through a reference (a `use` element) is read where the reference stands (upstream #15538);
// shapes a file only defines (`defs`, `clipPath`, `mask`, `symbol`, `marker`, `pattern`) or hides (`display: none`)
// are left out (#11039).
//
// Pure: no DOM and no XML library. The tokenizer below reads what upstream's quick-xml reader reads (start, empty and
// end tags, text, comments, CDATA, processing instructions, a DOCTYPE with its internal subset) and refuses what it
// refuses (a tag, comment, CDATA or DOCTYPE left open at the end, an end tag that matches no open one, a `&` with no
// `;`), with its wording. Every piece of geometry names the element that drew it (`source`, and `via`, the reference
// it was drawn through), so a caller can classify the elements, leave some out by their spans and send the rest.
//
// Differences from upstream: a cubic the kernel's curve check would refuse is kept whole without a warning (NuoCAD's
// kernel has no such check, so upstream's split at its parameter halves and its CurveWarning are not ported; a cubic
// within the zone tolerance of its chord is that line, as upstream); a full ellipse under a transform that is not a
// uniform scale gets its exact axes (upstream samples 720 points for them); an arc's flags need nothing after them ("a1 1
// 0 011 1", as SVG's path grammar has it; upstream reads "011" as one number); text read through a reference counts
// towards the reference work cap (upstream counts elements only, and a fan of references to a group holding much text
// ran for minutes); the tokenizer looks for a text's next `&` once, not from each piece of text to the end of the file.

import type { Vec2 } from "../kernel/types.js";

/** The dots per inch an SVG's pixels are read at when nothing else is said: CSS's 96. */
export const SVG_DEFAULT_DPI = 96;
/** The largest drawing read, in characters (upstream MAX_DRAWING_BYTES, 64 MiB, counted in bytes there). */
export const MAX_DRAWING_CHARS = 64 * 2 ** 20;
/** The most elements (geometry) one drawing holds, and the most elements scanned for the sheet or a diagnosis
 *  (upstream sketch2d.rs MAX_ENTITIES). */
export const MAX_DRAWING_ITEMS = 1_000_000;
const MAX_DEPTH = 256;
/** The deepest chain of references (`use` inside `use`) read (#15538). */
const MAX_USE_DEPTH = 16;
/** Elements and pieces of text read while following references (#15538): a reference to a group that holds more
 *  references draws the same element many times over. */
const MAX_USE_WORK = 4 * MAX_DRAWING_ITEMS;
/** The model's zone tolerance (mm): a cubic whose inner control points lie this close to its chord is that line. */
export const ZONE_TOL_MM = 1e-5;
const TAU = 2 * Math.PI;

export const OUT_OF_RANGE = "SVG geometry is out of range: a transform or size scales a shape past the largest number NuoCAD can store";

/** A drawing's problem: its file says something NuoCAD cannot read, or holds more than it reads. */
export class DrawingError extends RangeError {}

/** One piece of an imported drawing, in millimetres with y up (upstream Geom2, the kinds an SVG makes). `source` is the
 *  element that drew it (an index into SvgDrawing.elements); `via` the outermost reference (`use`) it was drawn through. */
export type DrawingGeom = (
  | { readonly kind: "line"; readonly a: Vec2; readonly b: Vec2 }
  | { readonly kind: "circle"; readonly c: Vec2; readonly r: number }
  /** Counter-clockwise about `c` from `a` to `b`. */
  | { readonly kind: "arc"; readonly c: Vec2; readonly a: Vec2; readonly b: Vec2 }
  /** About `c`, `major` the end of its major axis, `minor` its radius across. */
  | { readonly kind: "ellipse"; readonly c: Vec2; readonly major: Vec2; readonly minor: number }
  | { readonly kind: "spline"; readonly pts: readonly Vec2[]; readonly control: boolean; readonly degree: number }
  /** A conic from `a` to `b` with its apex; an SVG quadratic Bézier is the one with rho 0.5. */
  | { readonly kind: "conic"; readonly a: Vec2; readonly apex: Vec2; readonly b: Vec2; readonly rho: number }
  | { readonly kind: "text"; readonly text: string; readonly at: Vec2; readonly height: number; readonly angle: number }
) & { readonly source: number; readonly via?: number };

/** One element of the file, in document order. `start` and `end` are its span in the text (`end` past its end tag, or
 *  the end of the text for one left open), so a caller can cut it out. */
export interface SvgElement {
  /** Its local name (`path`; `svg:path` is `path`). */
  readonly name: string;
  /** Its attributes by local name (`xlink:href` is `href`), the first of a repeated one, values unescaped. */
  readonly attrs: Readonly<Record<string, string>>;
  /** The element it stands in, -1 for a top-level one. */
  readonly parent: number;
  readonly start: number;
  readonly end: number;
}

export interface SvgDrawing {
  /** The geometry, in millimetres, y up. */
  readonly geometry: readonly DrawingGeom[];
  /** Every element of the file, as geometry's `source` and `via` index them. */
  readonly elements: readonly SvgElement[];
}

// ---------------------------------------------------------------------------------------------------------------------
// The tokenizer.

type Attr = readonly [string, string];
type Ev =
  | { readonly t: "start" | "empty"; readonly name: string; readonly local: string; readonly attrs: readonly Attr[]; readonly el: number }
  | { readonly t: "end" }
  | { readonly t: "text"; readonly text: string };

interface Tokens {
  readonly events: readonly Ev[];
  readonly elements: readonly SvgElement[];
  /** Why reading stopped before the end (upstream quick-xml's error, as "syntax error: …" or "ill-formed document: …"). */
  readonly error?: string;
}

const isSpace = (c: string) => c === " " || c === "\t" || c === "\n" || c === "\r";
const localName = (q: string) => q.slice(q.indexOf(":") + 1);

const ENTITIES: Readonly<Record<string, string>> = { lt: "<", gt: ">", amp: "&", apos: "'", quot: '"' };

/** An attribute value as quick-xml's normalized_value gives it: references unescaped and whitespace characters made
 *  spaces; null when a reference is unknown or malformed (upstream then keeps the raw value). */
function normalized(raw: string): string | null {
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i]!;
    if (c === "&") {
      const k = raw.indexOf(";", i + 1);
      if (k < 0) return null;
      const name = raw.slice(i + 1, k);
      let v: string | undefined = ENTITIES[name];
      if (v === undefined && name.startsWith("#")) {
        const code = name[1] === "x" ? (/^[0-9a-fA-F]+$/.test(name.slice(2)) ? parseInt(name.slice(2), 16) : NaN) : /^[0-9]+$/.test(name.slice(1)) ? parseInt(name.slice(1), 10) : NaN;
        v = Number.isInteger(code) && code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : undefined;
      }
      if (v === undefined) return null;
      out += v;
      i = k;
    } else if (c === "\r") {
      out += " ";
      if (raw[i + 1] === "\n") i++;
    } else out += c === "\t" || c === "\n" ? " " : c;
  }
  return out;
}

/** The attributes of a start tag's text after its name; a malformed one is skipped, as quick-xml's iterator flattened. */
function parseAttrs(s: string): Attr[] {
  const out: Attr[] = [];
  const seen = new Set<string>();
  let i = 0;
  const n = s.length;
  while (i < n) {
    while (i < n && isSpace(s[i]!)) i++;
    if (i >= n) break;
    const k0 = i;
    while (i < n && !isSpace(s[i]!) && s[i] !== "=") i++;
    const key = s.slice(k0, i);
    while (i < n && isSpace(s[i]!)) i++;
    if (s[i] !== "=") continue; // a key without a value: skipped
    i++;
    while (i < n && isSpace(s[i]!)) i++;
    const q = s[i];
    if (q !== '"' && q !== "'") {
      while (i < n && !isSpace(s[i]!)) i++; // an unquoted value: skipped
      continue;
    }
    const end = s.indexOf(q, i + 1);
    const raw = end < 0 ? s.slice(i + 1) : s.slice(i + 1, end);
    i = end < 0 ? n : end + 1;
    if (!key || seen.has(key)) continue; // quick-xml refuses a repeated attribute
    seen.add(key);
    out.push([localName(key), normalized(raw) ?? raw]);
  }
  return out;
}

/** The file as events and elements, read up to its end or its first error. */
function tokenize(text: string): Tokens {
  const events: Ev[] = [];
  const elements: { name: string; attrs: Record<string, string>; parent: number; start: number; end: number }[] = [];
  const open: { name: string; el: number }[] = [];
  const n = text.length;
  let i = 0;
  const stop = (error: string): Tokens => {
    for (const o of open) elements[o.el]!.end = n;
    return { events, elements, error };
  };
  // The next `&` at or after `from` (n when none), searched again only once passed: each piece of text searching to
  // the end of the file for one made reading a file of many text pieces and no `&` quadratic (found by the SVG fuzzer).
  let amp = -1;
  const ampFrom = (from: number) => {
    if (amp < from) {
      amp = text.indexOf("&", from);
      if (amp < 0) amp = n;
    }
    return amp;
  };
  while (i < n) {
    if (text[i] !== "<") {
      let j = text.indexOf("<", i);
      if (j < 0) j = n;
      // Text, split at its references (quick-xml's GeneralRef events), each piece trimmed and dropped when empty.
      let from = i;
      for (;;) {
        const at = ampFrom(from);
        const upTo = at >= j ? j : at;
        const piece = text.slice(from, upTo).trim();
        if (piece) events.push({ t: "text", text: piece });
        if (upTo === j) break;
        // Within this piece of text: a `;` past the next `<` or the next `&` leaves the reference open.
        const end = Math.min(j, ampFrom(at + 1));
        let semi = at + 1;
        while (semi < end && text[semi] !== ";") semi++;
        if (semi >= end) return stop("ill-formed document: entity or character reference not closed: `;` not found before end of input");
        from = semi + 1;
      }
      i = j;
      continue;
    }
    if (text.startsWith("<!--", i)) {
      const k = text.indexOf("-->", i + 4);
      if (k < 0) return stop("syntax error: comment not closed: `-->` not found before end of input");
      i = k + 3;
      continue;
    }
    if (text.startsWith("<![CDATA[", i)) {
      const k = text.indexOf("]]>", i + 9);
      if (k < 0) return stop("syntax error: CDATA not closed: `]]>` not found before end of input");
      i = k + 3;
      continue;
    }
    if (text.startsWith("<!", i)) {
      if (text.slice(i + 2, i + 9).toUpperCase() !== "DOCTYPE") return stop("syntax error: unknown or missed symbol in markup");
      let depth = 0, k = i + 9, quote = "";
      for (; k < n; k++) {
        const c = text[k]!;
        if (quote) {
          if (c === quote) quote = "";
        } else if (c === '"' || c === "'") quote = c;
        else if (c === "<") depth++;
        else if (c === ">") {
          if (depth === 0) break;
          depth--;
        }
      }
      if (k >= n) return stop("syntax error: DOCTYPE not closed: `>` not found before end of input");
      if (!text.slice(i + 9, k).trim()) return stop("ill-formed document: `<!DOCTYPE>` declaration does not contain a name of a document type");
      i = k + 1;
      continue;
    }
    if (text.startsWith("<?", i)) {
      const k = text.indexOf("?>", i + 2);
      if (k < 0) return stop("syntax error: processing instruction not closed: `?>` not found before end of input");
      i = k + 2;
      continue;
    }
    if (text[i + 1] === "/") {
      const k = text.indexOf(">", i + 2);
      if (k < 0) return stop("syntax error: tag not closed: `>` not found before end of input");
      const name = text.slice(i + 2, k).trimEnd();
      const top = open.pop();
      if (!top) return stop(`ill-formed document: close tag \`</${name}>\` does not match any open tag`);
      if (top.name !== name) {
        open.push(top);
        return stop(`ill-formed document: expected \`</${top.name}>\`, but \`</${name}>\` was found`);
      }
      elements[top.el]!.end = k + 1;
      events.push({ t: "end" });
      i = k + 1;
      continue;
    }
    // A start or empty tag: `>` inside a quoted value does not close it.
    let k = i + 1, quote = "";
    for (; k < n; k++) {
      const c = text[k]!;
      if (quote) {
        if (c === quote) quote = "";
      } else if (c === '"' || c === "'") quote = c;
      else if (c === ">") break;
    }
    if (k >= n) return stop(quote ? `syntax error: attribute value not closed: \`${quote}\` not found before end of input` : "syntax error: tag not closed: `>` not found before end of input");
    let body = text.slice(i + 1, k);
    const empty = body.endsWith("/");
    if (empty) body = body.slice(0, -1);
    let e = 0;
    while (e < body.length && !isSpace(body[e]!)) e++;
    const name = body.slice(0, e);
    const attrs = parseAttrs(body.slice(e));
    const own: Record<string, string> = {};
    for (const [key, v] of attrs) if (!Object.hasOwn(own, key)) own[key] = v;
    const el = elements.length;
    elements.push({ name: localName(name), attrs: own, parent: open.length ? open[open.length - 1]!.el : -1, start: i, end: k + 1 });
    events.push({ t: empty ? "empty" : "start", name, local: localName(name), attrs, el });
    if (!empty) open.push({ name, el });
    i = k + 1;
  }
  for (const o of open) elements[o.el]!.end = n;
  return { events, elements };
}

/** The file's elements, each with its attributes, its parent and its span, for a caller that sorts or filters them (the
 *  insert dialog), and the reason the reading stopped early, when it did. */
export function svgElements(text: string): { readonly elements: readonly SvgElement[]; readonly error?: string } {
  if (text.length > MAX_DRAWING_CHARS) return { elements: [], error: "the SVG file is too large" };
  const t = tokenize(text);
  return t.error === undefined ? { elements: t.elements } : { elements: t.elements, error: t.error };
}

// ---------------------------------------------------------------------------------------------------------------------
// Numbers, lengths and transforms.

const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;
const isNumStart = (c: string) => c === "-" || c === "+" || c === "." || (c >= "0" && c <= "9");
const isDigit = (c: string | undefined) => c !== undefined && c >= "0" && c <= "9";

/** Where the number starting at `st` ends: a sign, digits with at most one dot, an exponent. */
function numberEnd(s: string, st: number): number {
  const n = s.length;
  let i = st, dot = false, exp = false;
  if (i < n && (s[i] === "-" || s[i] === "+")) i++;
  while (i < n) {
    const c = s[i]!;
    if (isDigit(c)) i++;
    else if (c === "." && !dot && !exp) (dot = true), i++;
    else if ((c === "e" || c === "E") && !exp) {
      exp = true;
      i++;
      if (i < n && (s[i] === "-" || s[i] === "+")) i++;
    } else break;
  }
  return i;
}

/** The numbers of `s`, separated by commas or spaces, also in the "1-2" and "1.5.5" forms (upstream numbers()). With
 *  `arcFlags`, the fourth and fifth of every seven (an arc's flags) are a single `0` or `1` that needs nothing after it,
 *  as SVG's path grammar has them ("a1 1 0 011 1"; NuoCAD's, found by the SVG fuzzer: upstream reads "011" as one
 *  number, so a minified path loses its arcs). */
export function numbers(s: string, arcFlags = false): number[] {
  const out: number[] = [];
  const n = s.length;
  let i = 0;
  while (i < n && out.length < MAX_DRAWING_ITEMS) {
    while (i < n && !isNumStart(s[i]!)) i++;
    const slot = out.length % 7;
    if (arcFlags && (slot === 3 || slot === 4) && (s[i] === "0" || s[i] === "1")) {
      out.push(s[i] === "1" ? 1 : 0);
      i++;
      continue;
    }
    const st = i;
    i = numberEnd(s, st);
    const t = s.slice(st, i);
    const x = NUMBER.test(t) ? Number(t) : NaN;
    if (Number.isFinite(x)) out.push(x);
    else if (i === st) i++;
  }
  return out;
}

/** Affine map [a c e; b d f]. */
type Tf = readonly [number, number, number, number, number, number];
const ID: Tf = [1, 0, 0, 1, 0, 0];
const translate = (x: number, y: number): Tf => [1, 0, 0, 1, x, y];
const scaleTf = (sx: number, sy: number): Tf => [sx, 0, 0, sy, 0, 0];
function mul(s: Tf, o: Tf): Tf {
  const [a, b, c, d, e, f] = s, [a2, b2, c2, d2, e2, f2] = o;
  return [a * a2 + c * b2, b * a2 + d * b2, a * c2 + c * d2, b * c2 + d * d2, a * e2 + c * f2 + e, b * e2 + d * f2 + f];
}
const apply = (t: Tf, p: Vec2): Vec2 => [t[0] * p[0] + t[2] * p[1] + t[4], t[1] * p[0] + t[3] * p[1] + t[5]];
const vecOf = (t: Tf, v: Vec2): Vec2 => [t[0] * v[0] + t[2] * v[1], t[1] * v[0] + t[3] * v[1]];
const len = (v: Vec2) => Math.hypot(v[0], v[1]);
const finite = (p: Vec2) => Number.isFinite(p[0]) && Number.isFinite(p[1]);
const tfFinite = (t: Tf) => t.every(Number.isFinite);
const flips = (t: Tf) => t[0] * t[3] - t[1] * t[2] < 0;
/** Uniform scale (with any rotation or mirror) and its factor. */
function uniform(t: Tf): number | null {
  const u = vecOf(t, [1, 0]), v = vecOf(t, [0, 1]);
  const lu = len(u);
  return Math.abs(lu - len(v)) < 1e-9 * Math.max(lu, 1e-12) && Math.abs(u[0] * v[0] + u[1] * v[1]) < 1e-9 * Math.max(lu * lu, 1e-24) ? lu : null;
}
const rad = (deg: number) => (deg * Math.PI) / 180;

function parseTransform(s: string): Tf {
  let t = ID;
  for (const part of s.split(")")) {
    const open = part.indexOf("(");
    if (open < 0) continue;
    const name = part.slice(0, open).trim().replace(/^,+/, "").trim();
    const n = numbers(part.slice(open + 1));
    const g = (i: number, d: number) => n[i] ?? d;
    let m: Tf;
    switch (name) {
      case "matrix": m = n.length >= 6 ? [n[0]!, n[1]!, n[2]!, n[3]!, n[4]!, n[5]!] : ID; break;
      case "translate": m = [1, 0, 0, 1, g(0, 0), g(1, 0)]; break;
      case "scale": m = [g(0, 1), 0, 0, g(1, g(0, 1)), 0, 0]; break;
      case "rotate": {
        const a = rad(g(0, 0)), sn = Math.sin(a), cs = Math.cos(a);
        const cx = g(1, 0), cy = g(2, 0);
        m = mul(mul(translate(cx, cy), [cs, sn, -sn, cs, 0, 0]), translate(-cx, -cy));
        break;
      }
      case "skewX": m = [1, 0, Math.tan(rad(g(0, 0))), 1, 0, 0]; break;
      case "skewY": m = [1, Math.tan(rad(g(0, 0))), 0, 1, 0, 0]; break;
      default: m = ID;
    }
    t = mul(t, m);
  }
  return t;
}

const attr = (a: readonly Attr[], k: string): string | undefined => a.find(([n]) => n === k)?.[1];
const numAttr = (a: readonly Attr[], k: string): number => {
  const v = attr(a, k);
  return (v === undefined ? undefined : numbers(v)[0]) ?? 0;
};

/** A length with a unit, in millimetres (null for an unknown unit or a percentage). */
function lengthMm(s: string, pxMm: number): number | null {
  const v = numbers(s)[0];
  if (v === undefined) return null;
  const u = s.trim().replace(/^[0-9.\-+eE]+/, "").trim();
  switch (u) {
    case "mm": return v;
    case "cm": return v * 10;
    case "in": return v * 25.4;
    case "pt": return (v * 25.4) / 72;
    case "pc": return (v * 25.4) / 6;
    case "px":
    case "": return v * pxMm;
    default: return null;
  }
}

/** The size of a viewport in user units: null where it is not known. */
interface Viewport {
  readonly width: number | null;
  readonly height: number | null;
}
const NO_VIEWPORT: Viewport = { width: null, height: null };
/** What a reference gives the element it points at: the size it states, and the viewport it stands in. */
interface Reference {
  readonly size: Viewport;
  readonly containing: Viewport;
}

const viewBox = (a: readonly Attr[]): number[] | null => {
  const v = attr(a, "viewBox");
  const n = v === undefined ? [] : numbers(v);
  return n.length === 4 ? n : null;
};

/** The root element's transformation (user units to millimetres, y flipped) and its sheet in user units (`viewBox`, else
 *  `width` and `height` as a box at the origin), when it has one. */
function rootTransform(a: readonly Attr[], pxMm: number): { tf: Tf; sheet: readonly [number, number, number, number] | null } {
  const vb = viewBox(a);
  const wv = attr(a, "width"), hv = attr(a, "height");
  const w = wv === undefined ? null : lengthMm(wv, pxMm), h = hv === undefined ? null : lengthMm(hv, pxMm);
  let sx = pxMm, sy = pxMm, ox = 0, oy = 0;
  let sheet: readonly [number, number, number, number] | null = null;
  if (vb && w !== null && h !== null && vb[2]! > 0 && vb[3]! > 0) {
    [sx, sy, ox, oy] = [w / vb[2]!, h / vb[3]!, vb[0]!, vb[1]!];
    sheet = [vb[0]!, vb[1]!, vb[2]!, vb[3]!];
  } else if (vb) {
    [ox, oy] = [vb[0]!, vb[1]!];
    sheet = vb[2]! > 0 && vb[3]! > 0 ? [vb[0]!, vb[1]!, vb[2]!, vb[3]!] : null;
  } else if (w !== null && h !== null && w > 0 && h > 0) sheet = [0, 0, w / pxMm, h / pxMm];
  return { tf: [sx, 0, 0, -sy, -ox * sx, oy * sy], sheet };
}

/** The length an element gives, in user units: an absolute length as it is, a percentage as that share of the viewport
 *  it stands in, null where it gives none. */
function lengthIn(a: readonly Attr[], k: string, viewport: number | null): number | null {
  const raw = attr(a, k);
  if (raw === undefined) return null;
  const v = raw.trim();
  if (v.endsWith("%")) {
    const p = numbers(v.slice(0, -1))[0];
    return p === undefined || viewport === null ? null : (p / 100) * viewport;
  }
  return numbers(v)[0] ?? null;
}

/** The viewport the root establishes, in user units: its `viewBox`, else its `width` and `height` in pixels. */
function rootViewport(a: readonly Attr[], pxMm: number): Viewport {
  const vb = viewBox(a);
  if (vb && vb[2]! > 0 && vb[3]! > 0) return { width: vb[2]!, height: vb[3]! };
  const px = (k: string) => {
    const v = attr(a, k);
    const mm = v === undefined ? null : lengthMm(v, pxMm);
    return mm === null ? null : mm / pxMm;
  };
  return { width: px("width"), height: px("height") };
}

/** The box a referenced element is drawn in: the size the reference gives, else the size it declares, else the whole
 *  viewport the reference stands in (SVG 1.1 gives an unsized instance 100% dimensions). */
function instanceBox(a: readonly Attr[], r: Reference): Viewport {
  return {
    width: r.size.width ?? lengthIn(a, "width", r.containing.width) ?? r.containing.width,
    height: r.size.height ?? lengthIn(a, "height", r.containing.height) ?? r.containing.height,
  };
}

/** The transformation that draws the `symbol` or `svg` a reference points at in the box it gives it (its viewBox scaled
 *  to fit and centred), or null when the box or the viewBox has no size: nothing is drawn. */
function referenceTf(a: readonly Attr[], r: Reference): { tf: Tf; box: Viewport } | null {
  const box = instanceBox(a, r);
  if ((box.width !== null && box.width <= 0) || (box.height !== null && box.height <= 0)) return null;
  const vb = viewBox(a);
  if (!vb) return { tf: ID, box };
  if (vb[2]! <= 0 || vb[3]! <= 0) return null;
  const w = box.width ?? vb[2]!, h = box.height ?? vb[3]!;
  const k = Math.min(w / vb[2]!, h / vb[3]!);
  const tx = (w - vb[2]! * k) / 2 - vb[0]! * k, ty = (h - vb[3]! * k) / 2 - vb[1]! * k;
  return { tf: mul(translate(tx, ty), scaleTf(k, k)), box };
}

/** Whether an element is hidden with `display: none` (as an attribute or in `style`). */
function hidden(a: readonly Attr[]): boolean {
  const none = (v: string) => v.trim().replace(/!important$/, "").trim().toLowerCase() === "none";
  const d = attr(a, "display");
  if (d !== undefined && none(d)) return true;
  const style = attr(a, "style");
  return style !== undefined && style.split(";").some((decl) => {
    const c = decl.indexOf(":");
    return c >= 0 && decl.slice(0, c).trim().toLowerCase() === "display" && none(decl.slice(c + 1));
  });
}

/** Whether an element's contents are only drawn through a reference (#11039). */
const definedOnly = (name: string) => name === "defs" || name === "clipPath" || name === "mask" || name === "symbol" || name === "marker" || name === "pattern";

// ---------------------------------------------------------------------------------------------------------------------
// The geometry.

/** Where a geometry piece came from, as the reader passes it down. */
interface Origin {
  readonly source: number;
  readonly via?: number;
}

/** The largest distance of a cubic's inner control points from the segment between its ends (upstream solidcore
 *  cubic_chord_bound): the curve lies within it of its chord. */
export function cubicChordBound(p: readonly [Vec2, Vec2, Vec2, Vec2]): number {
  return Math.max(segmentDistance(p[1], p[0], p[3]), segmentDistance(p[2], p[0], p[3]));
}

/** The distance from `q` to the segment `a`–`b`. */
export function segmentDistance(q: Vec2, a: Vec2, b: Vec2): number {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / l2)) : 0;
  return Math.hypot(a[0] + t * dx - q[0], a[1] + t * dy - q[1]);
}

const geomFinite = (g: DrawingGeom): boolean => {
  switch (g.kind) {
    case "line": return finite(g.a) && finite(g.b);
    case "circle": return finite(g.c) && Number.isFinite(g.r);
    case "arc": return finite(g.c) && finite(g.a) && finite(g.b);
    case "ellipse": return finite(g.c) && finite(g.major) && Number.isFinite(g.minor);
    case "spline": return g.pts.every(finite);
    case "conic": return finite(g.a) && finite(g.apex) && finite(g.b) && Number.isFinite(g.rho);
    case "text": return finite(g.at) && Number.isFinite(g.height) && Number.isFinite(g.angle);
  }
};

class Out {
  readonly g: DrawingGeom[] = [];

  push(g: DrawingGeom): void {
    if (this.g.length >= MAX_DRAWING_ITEMS) throw new DrawingError(`the drawing has more than ${MAX_DRAWING_ITEMS} elements (lines, arcs, shapes and texts): simplify it in its own program, or split it across files`);
    if (!geomFinite(g)) throw new DrawingError(OUT_OF_RANGE);
    this.g.push(g);
  }

  line(t: Tf, a0: Vec2, b0: Vec2, o: Origin): void {
    const a = apply(t, a0), b = apply(t, b0);
    // Checked before the length: the distance between infinite ends is NaN, which would drop the line silently.
    if (!(finite(a) && finite(b))) throw new DrawingError(OUT_OF_RANGE);
    if (Math.hypot(a[0] - b[0], a[1] - b[1]) > 1e-12) this.push({ kind: "line", a, b, ...o });
  }

  /** Measured after the transform: a cubic within the zone tolerance of its chord is that line; any other is kept whole. */
  cubic(t: Tf, p0: readonly [Vec2, Vec2, Vec2, Vec2], o: Origin): void {
    const p = p0.map((q) => apply(t, q)) as [Vec2, Vec2, Vec2, Vec2];
    if (!p.every(finite)) throw new DrawingError(OUT_OF_RANGE);
    if (cubicChordBound(p) <= ZONE_TOL_MM) this.line(ID, p[0], p[3], o);
    else this.push({ kind: "spline", pts: p, control: true, degree: 3, ...o });
  }

  quad(t: Tf, a0: Vec2, c0: Vec2, b0: Vec2, o: Origin): void {
    const a = apply(t, a0), c = apply(t, c0), b = apply(t, b0);
    const cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    this.push(Math.abs(cross) < 1e-12 ? { kind: "line", a, b, ...o } : { kind: "conic", a, apex: c, b, rho: 0.5, ...o });
  }

  /** Ellipse `c + rx·cos s·u + ry·sin s·v` (u at angle `phi`) from `t0` sweeping `dt`. */
  elliptic(t: Tf, c: Vec2, rx: number, ry: number, phi: number, t0: number, dt: number, o: Origin): void {
    const u: Vec2 = [Math.cos(phi), Math.sin(phi)], v: Vec2 = [-u[1], u[0]];
    const at = (s: number): Vec2 => [c[0] + u[0] * rx * Math.cos(s) + v[0] * ry * Math.sin(s), c[1] + u[1] * rx * Math.cos(s) + v[1] * ry * Math.sin(s)];
    const full = Math.abs(dt) >= TAU - 1e-9;
    const k = uniform(t);
    if (k !== null && Math.abs(rx - ry) < 1e-9 * Math.max(rx, ry)) {
      const p0 = apply(t, at(t0)), p1 = apply(t, at(t0 + dt));
      const cc = apply(t, c);
      if (full) return this.push({ kind: "circle", c: cc, r: rx * k, ...o });
      const ccw = dt > 0 !== flips(t);
      return this.push(ccw ? { kind: "arc", c: cc, a: p0, b: p1, ...o } : { kind: "arc", c: cc, a: p1, b: p0, ...o });
    }
    if (full) {
      // An affine image of an ellipse is an ellipse: its semi-axes are the singular values of the map from the unit
      // circle, (L·u·rx, L·v·ry) with L the transform's linear part.
      const m0 = vecOf(t, [u[0] * rx, u[1] * rx]), m1 = vecOf(t, [v[0] * ry, v[1] * ry]);
      const p = m0[0] * m0[0] + m1[0] * m1[0], q = m0[0] * m0[1] + m1[0] * m1[1], r = m0[1] * m0[1] + m1[1] * m1[1];
      const mid = (p + r) / 2, half = Math.hypot((p - r) / 2, q);
      const major = Math.sqrt(mid + half), minor = Math.sqrt(Math.max(mid - half, 0));
      const th = 0.5 * Math.atan2(2 * q, p - r);
      let dir: Vec2 = [Math.cos(th), Math.sin(th)];
      // The end nearer where the drawn ellipse starts (its parameter 0), as a sampled far point would be the first one.
      if (dir[0] * m0[0] + dir[1] * m0[1] < 0) dir = [-dir[0], -dir[1]];
      const cc = apply(t, c);
      return this.push({ kind: "ellipse", c: cc, major: [cc[0] + dir[0] * major, cc[1] + dir[1] * major], minor, ...o });
    }
    // An elliptic arc: cubic Béziers of at most 90 degrees each.
    const n = Math.max(1, Math.ceil(Math.abs(dt) / (Math.PI / 2)));
    const h = dt / n;
    const kk = (4 / 3) * Math.tan(h / 4);
    const d = (s: number): Vec2 => [u[0] * -rx * Math.sin(s) + v[0] * ry * Math.cos(s), u[1] * -rx * Math.sin(s) + v[1] * ry * Math.cos(s)];
    for (let i = 0; i < n; i++) {
      const a0 = t0 + h * i, a1 = t0 + h * (i + 1);
      const q0 = at(a0), q3 = at(a1), d0 = d(a0), d1 = d(a1);
      this.cubic(t, [q0, [q0[0] + d0[0] * kk, q0[1] + d0[1] * kk], [q3[0] - d1[0] * kk, q3[1] - d1[1] * kk], q3], o);
    }
  }
}

/** SVG endpoint arc to centre form (SVG 1.1 implementation notes F.6.5). */
function arcTo(out: Out, t: Tf, p0: Vec2, rx0: number, ry0: number, phiDeg: number, large: boolean, sweep: boolean, p1: Vec2, o: Origin): void {
  if (Math.hypot(p0[0] - p1[0], p0[1] - p1[1]) < 1e-12) return;
  let rx = Math.abs(rx0), ry = Math.abs(ry0);
  if (rx < 1e-12 || ry < 1e-12) return out.line(t, p0, p1, o);
  const phi = rad(phiDeg), s = Math.sin(phi), c = Math.cos(phi);
  const dx = (p0[0] - p1[0]) * 0.5, dy = (p0[1] - p1[1]) * 0.5;
  const x1: Vec2 = [c * dx + s * dy, -s * dx + c * dy];
  const lam = (x1[0] / rx) ** 2 + (x1[1] / ry) ** 2;
  if (lam > 1) (rx *= Math.sqrt(lam)), (ry *= Math.sqrt(lam));
  const num = Math.max(rx * rx * ry * ry - rx * rx * x1[1] * x1[1] - ry * ry * x1[0] * x1[0], 0);
  const den = rx * rx * x1[1] * x1[1] + ry * ry * x1[0] * x1[0];
  let co = den > 0 ? Math.sqrt(num / den) : 0;
  if (large === sweep) co = -co;
  const cx1: Vec2 = [(co * rx * x1[1]) / ry, (-co * ry * x1[0]) / rx];
  const cc: Vec2 = [c * cx1[0] - s * cx1[1] + (p0[0] + p1[0]) * 0.5, s * cx1[0] + c * cx1[1] + (p0[1] + p1[1]) * 0.5];
  const ang = (a: Vec2, b: Vec2) => Math.atan2(a[0] * b[1] - a[1] * b[0], a[0] * b[0] + a[1] * b[1]);
  const uu: Vec2 = [(x1[0] - cx1[0]) / rx, (x1[1] - cx1[1]) / ry];
  const vv: Vec2 = [(-x1[0] - cx1[0]) / rx, (-x1[1] - cx1[1]) / ry];
  const t0 = ang([1, 0], uu);
  let dt = ang(uu, vv);
  if (!sweep && dt > 0) dt -= TAU;
  else if (sweep && dt < 0) dt += TAU;
  out.elliptic(t, cc, rx, ry, phi, t0, dt, o);
}

const ARITY: Readonly<Record<string, number>> = { M: 2, L: 2, T: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, A: 7 };

function path(out: Out, t: Tf, d: string, o: Origin): void {
  // Commands and their numbers: any ASCII letter but e/E starts one.
  const cmds: [string, number[]][] = [];
  let cur: string | null = null, from = 0;
  for (let i = 0; i <= d.length; i++) {
    const ch = d[i];
    const isCmd = ch !== undefined && ((ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z")) && ch !== "e" && ch !== "E";
    if (isCmd || ch === undefined) {
      if (cur !== null) cmds.push([cur, numbers(d.slice(from, i), cur === "A" || cur === "a")]);
      if (isCmd) (cur = ch), (from = i + 1);
    }
  }
  let p: Vec2 = [0, 0], start: Vec2 = [0, 0];
  let lastC: Vec2 | null = null, lastQ: Vec2 | null = null;
  for (const [c, n] of cmds) {
    const rel = c >= "a" && c <= "z";
    const up = c.toUpperCase();
    if (up === "Z") {
      out.line(t, p, start, o);
      p = start;
      lastC = lastQ = null;
      continue;
    }
    const arity = ARITY[up] ?? 0;
    if (arity === 0) continue;
    for (let k = 0; k + arity <= n.length; k += arity) {
      const a = n.slice(k, k + arity);
      const base: Vec2 = rel ? p : [0, 0];
      const vv = (i: number): Vec2 => [a[i]! + base[0], a[i + 1]! + base[1]];
      switch (up) {
        case "M": {
          const q = vv(0);
          if (k === 0) (p = q), (start = q);
          else out.line(t, p, q, o), (p = q);
          lastC = lastQ = null;
          break;
        }
        case "L": {
          const q = vv(0);
          out.line(t, p, q, o);
          p = q;
          lastC = lastQ = null;
          break;
        }
        case "H": {
          const q: Vec2 = [a[0]! + (rel ? p[0] : 0), p[1]];
          out.line(t, p, q, o);
          p = q;
          lastC = lastQ = null;
          break;
        }
        case "V": {
          const q: Vec2 = [p[0], a[0]! + (rel ? p[1] : 0)];
          out.line(t, p, q, o);
          p = q;
          lastC = lastQ = null;
          break;
        }
        case "C": {
          const c1 = vv(0), c2 = vv(2), q = vv(4);
          out.cubic(t, [p, c1, c2, q], o);
          lastC = c2;
          lastQ = null;
          p = q;
          break;
        }
        case "S": {
          const c1: Vec2 = lastC ? [p[0] * 2 - lastC[0], p[1] * 2 - lastC[1]] : p;
          const c2 = vv(0), q = vv(2);
          out.cubic(t, [p, c1, c2, q], o);
          lastC = c2;
          lastQ = null;
          p = q;
          break;
        }
        case "Q": {
          const c1 = vv(0), q = vv(2);
          out.quad(t, p, c1, q, o);
          lastQ = c1;
          lastC = null;
          p = q;
          break;
        }
        case "T": {
          const c1: Vec2 = lastQ ? [p[0] * 2 - lastQ[0], p[1] * 2 - lastQ[1]] : p;
          const q = vv(0);
          out.quad(t, p, c1, q, o);
          lastQ = c1;
          lastC = null;
          p = q;
          break;
        }
        case "A": {
          const q: Vec2 = [a[5]! + base[0], a[6]! + base[1]];
          arcTo(out, t, p, a[0]!, a[1]!, a[2]!, a[3] !== 0, a[4] !== 0, q, o);
          lastC = lastQ = null;
          p = q;
          break;
        }
      }
    }
  }
}

function pointsList(s: string): Vec2[] {
  const n = numbers(s);
  const out: Vec2[] = [];
  for (let i = 0; i + 1 < n.length; i += 2) out.push([n[i]!, n[i + 1]!]);
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// The reader.

class SvgReader {
  private ids: Map<string, readonly [number, number]> | null = null;
  readonly out = new Out();
  private readonly chain: string[] = [];
  private work = 0;

  constructor(private readonly doc: Tokens, private readonly pxMm: number) {}

  /** Reads the events `from` up to `to` (exclusive), drawn with `base` in place. `target`: the range holds the element
   *  a reference points at, with what the reference gives it; `via`, the outermost reference followed. */
  readSpan(from: number, to: number, base: Tf, depth: number, target: Reference | null, via: number | undefined): void {
    const stack: Tf[] = [];
    let root: Tf | null = null;
    let containing: Viewport = target?.containing ?? NO_VIEWPORT;
    let pending: { tf: Tf; at: Vec2; size: number; o: Origin } | null = null;
    let skipFrom: number | null = null;
    let first = true;
    for (let i = from; i < to; i++) {
      const ev = this.doc.events[i]!;
      if (ev.t === "end") {
        stack.pop();
        if (skipFrom !== null && stack.length <= skipFrom) skipFrom = null;
        continue;
      }
      if (ev.t === "text") {
        // Text read through a reference is work too: a referenced group of a few elements and many pieces of text,
        // drawn through a fan of references, took minutes while the elements stayed under the cap (found by the SVG
        // fuzzer; upstream counts elements only).
        if (depth > 0 && ++this.work > MAX_USE_WORK) throw new DrawingError("the drawing is too complex");
        if (pending) {
          const { tf, at, size, o } = pending;
          pending = null;
          const k = uniform(tf) ?? 1;
          const dir = vecOf(tf, [1, 0]);
          this.out.push({ kind: "text", text: ev.text, at: apply(tf, at), height: size * 0.7 * k, angle: Math.atan2(dir[1], dir[0]), ...o });
        }
        continue;
      }
      const a = ev.attrs, name = ev.local, empty = ev.t === "empty";
      const parent: Tf = stack.length ? stack[stack.length - 1]! : (root ?? base);
      // A `symbol` or `svg` a reference points at is drawn in the box the reference gives it (#15538).
      const referenced = first && target !== null && (name === "symbol" || name === "svg");
      first = false;
      if (depth > 0 && ++this.work > MAX_USE_WORK) throw new DrawingError("the drawing is too complex");
      let pointed: { tf: Tf; box: Viewport } | null = null;
      let nothing = false;
      if (referenced) {
        pointed = referenceTf(a, target!);
        nothing = pointed === null;
      }
      if (skipFrom !== null || nothing || ((definedOnly(name) || hidden(a)) && !referenced)) {
        // Keep the stack in step with the end tags; draw nothing until this element closes.
        if (!empty) {
          skipFrom ??= stack.length;
          stack.push(parent);
          if (stack.length > MAX_DEPTH) throw new DrawingError("SVG nested too deeply");
        }
        continue;
      }
      const transform = attr(a, "transform");
      let tf: Tf = transform === undefined ? parent : mul(parent, parseTransform(transform));
      if (name === "svg" && depth === 0 && root === null) {
        root = tf = rootTransform(a, this.pxMm).tf;
        containing = rootViewport(a, this.pxMm);
      }
      if (pointed) {
        tf = mul(tf, pointed.tf);
        containing = pointed.box;
      }
      if (!tfFinite(tf)) throw new DrawingError(OUT_OF_RANGE);
      const o: Origin = via === undefined ? { source: ev.el } : { source: ev.el, via };
      switch (name) {
        case "path": path(this.out, tf, attr(a, "d") ?? "", o); break;
        case "line": this.out.line(tf, [numAttr(a, "x1"), numAttr(a, "y1")], [numAttr(a, "x2"), numAttr(a, "y2")], o); break;
        case "rect": {
          const x = numAttr(a, "x"), y = numAttr(a, "y"), w = numAttr(a, "width"), h = numAttr(a, "height");
          if (w > 0 && h > 0) {
            const c: Vec2[] = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
            for (let k = 0; k < 4; k++) this.out.line(tf, c[k]!, c[(k + 1) % 4]!, o);
          }
          break;
        }
        case "circle": {
          const r = numAttr(a, "r");
          if (r > 0) this.out.elliptic(tf, [numAttr(a, "cx"), numAttr(a, "cy")], r, r, 0, 0, TAU, o);
          break;
        }
        case "ellipse": {
          const rx = numAttr(a, "rx"), ry = numAttr(a, "ry");
          if (rx > 0 && ry > 0) this.out.elliptic(tf, [numAttr(a, "cx"), numAttr(a, "cy")], rx, ry, 0, 0, TAU, o);
          break;
        }
        case "polyline":
        case "polygon": {
          const pts = pointsList(attr(a, "points") ?? "");
          for (let k = 1; k < pts.length; k++) this.out.line(tf, pts[k - 1]!, pts[k]!, o);
          if (name === "polygon" && pts.length) this.out.line(tf, pts[pts.length - 1]!, pts[0]!, o);
          break;
        }
        case "text": {
          const fs = attr(a, "font-size");
          pending = { tf, at: [numAttr(a, "x"), numAttr(a, "y")], size: (fs === undefined ? undefined : numbers(fs)[0]) ?? 16, o };
          break;
        }
        case "use": {
          // A reference draws the element it points at where the reference stands (#15538).
          const href = (attr(a, "href") ?? "").trim();
          if (href.startsWith("#")) {
            this.ids ??= this.indexIds();
            const size: Viewport = { width: lengthIn(a, "width", containing.width), height: lengthIn(a, "height", containing.height) };
            const placed = mul(tf, translate(numAttr(a, "x"), numAttr(a, "y")));
            this.readReference(href.slice(1), placed, depth, { size, containing }, via ?? ev.el);
          }
          break;
        }
      }
      if (!empty) {
        stack.push(tf);
        if (stack.length > MAX_DEPTH) throw new DrawingError("SVG nested too deeply");
      }
    }
  }

  /** Reads the element a reference points at, drawn where the reference stands (#15538). */
  private readReference(id: string, at: Tf, depth: number, reference: Reference, via: number): void {
    // A reference that leads back to itself is not read again.
    if (this.chain.includes(id)) return;
    // A chain deeper than the reader follows is refused: a drawing that says it is incomplete beats one that does not.
    if (depth >= MAX_USE_DEPTH) throw new DrawingError("the drawing is too complex");
    const span = this.ids!.get(id);
    if (!span) return;
    this.chain.push(id);
    try {
      this.readSpan(span[0], span[1] + 1, at, depth + 1, reference, via);
    } finally {
      this.chain.pop();
    }
  }

  /** The elements the file names with `id`, and the events each spans: the first to close keeps an id named twice, as
   *  upstream's index (or_insert in close order). Bounded: a file nested deeper than the reader reads, or naming more
   *  elements than a drawing holds, is refused. */
  private indexIds(): Map<string, readonly [number, number]> {
    const ids = new Map<string, readonly [number, number]>();
    const open: [string | null, number][] = [];
    const idOf = (e: Extract<Ev, { attrs: unknown }>) => {
      const v = attr(e.attrs, "id")?.trim();
      return v ? v : null;
    };
    this.doc.events.forEach((e, i) => {
      if (e.t === "start") {
        if (open.length >= MAX_DEPTH) throw new DrawingError("the SVG file nests too deeply to index its references");
        open.push([idOf(e), i]);
      } else if (e.t === "empty") {
        const id = idOf(e);
        if (id !== null && !ids.has(id)) ids.set(id, [i, i]);
      } else if (e.t === "end") {
        const [id, from] = open.pop()!;
        if (id !== null && !ids.has(id)) ids.set(id, [from, i]);
      }
      if (ids.size >= MAX_DRAWING_ITEMS) throw new DrawingError("the SVG file names too many elements to index its references");
    });
    // An element left open at the end is not indexed, as upstream's index stops at the end of the file.
    return ids;
  }
}

let last: { text: string; dpi: number; drawing: SvgDrawing } | null = null;

/** The geometry of an SVG document (millimetres, y up) with its pixels (user units, and lengths without a unit) read at
 *  `dpi` dots per inch (#20240; lengths with their own unit keep it), and its elements. A reference (`use`) is followed.
 *  Throws DrawingError for a file it cannot read. The last reading is kept: an insert reads its file more than once. */
export function readSvgDrawing(text: string, dpi = SVG_DEFAULT_DPI): SvgDrawing {
  if (last && last.dpi === dpi && last.text === text) return last.drawing;
  if (text.length > MAX_DRAWING_CHARS) throw new DrawingError("the SVG file is too large");
  const doc = tokenize(text);
  const reader = new SvgReader(doc, 25.4 / dpi);
  reader.readSpan(0, doc.events.length, ID, 0, null, undefined);
  if (doc.error !== undefined) throw new DrawingError(`SVG: ${doc.error}`);
  const drawing: SvgDrawing = { geometry: reader.out.g, elements: doc.elements };
  last = { text, dpi, drawing };
  return drawing;
}

/** The sheet of an SVG drawing in millimetres, in the coordinates its geometry comes out in: the root's `viewBox` (else
 *  its `width` and `height`) through the same transformation; null when the file gives none. */
export function svgSheetAt(text: string, dpi = SVG_DEFAULT_DPI): readonly [Vec2, Vec2] | null {
  if (text.length > MAX_DRAWING_CHARS) return null;
  const doc = tokenize(text);
  let elements = 0;
  for (const e of doc.events) {
    if (e.t !== "start" && e.t !== "empty") continue;
    if (++elements > MAX_DRAWING_ITEMS) return null;
    if (e.local !== "svg") continue;
    const { tf, sheet } = rootTransform(e.attrs, 25.4 / dpi);
    if (!sheet) return null;
    const [x, y, w, h] = sheet;
    const a = apply(tf, [x, y]), b = apply(tf, [x + w, y + h]);
    const lo: Vec2 = [Math.min(a[0], b[0]), Math.min(a[1], b[1])], hi: Vec2 = [Math.max(a[0], b[0]), Math.max(a[1], b[1])];
    return finite(lo) && finite(hi) && hi[0] > lo[0] && hi[1] > lo[1] ? [lo, hi] : null;
  }
  return null;
}

/** Why an SVG has nothing to import, in words for the person inserting it (#9641): an embedded picture, shapes drawn only
 *  from another file, or a file that is not an SVG drawing at all, rather than a bare "no geometry". */
export function svgNothingToImport(text: string): string {
  const doc = tokenize(text);
  let svg = false, images = 0, externalUses = 0, elements = 0;
  for (const e of doc.events) {
    if (e.t !== "start" && e.t !== "empty") continue;
    if (++elements > MAX_DRAWING_ITEMS) break;
    if (e.local === "svg") svg = true;
    else if (e.local === "image") images++;
    else if (e.local === "use") {
      const href = attr(e.attrs, "href");
      if (href !== undefined && !href.trimStart().startsWith("#")) externalUses++;
    }
  }
  if (!svg) {
    return doc.error !== undefined && elements <= MAX_DRAWING_ITEMS
      ? `the file is not a readable SVG drawing (${doc.error})`
      : "the file is not an SVG drawing: it has no <svg> element (it may be a picture or a web page saved with an .svg name)";
  }
  if (images > 0) {
    return `the SVG holds only ${images === 1 ? "an" : "several"} embedded picture${images === 1 ? "" : "s"} (<image>), not outlines, so there is nothing to draw in the sketch; trace the picture into paths in a vector editor, or save it as PNG/JPEG and use Insert > Canvas, then Canvas to Sketch`;
  }
  if (externalUses > 0) return "the SVG's shapes are drawn with <use> from another file, which NuoCAD does not follow; save the drawing as a single self-contained SVG first";
  return "the SVG has no shapes NuoCAD reads (path, line, rect, circle, ellipse, polyline, polygon or text)";
}
