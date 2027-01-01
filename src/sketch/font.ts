// The font sketch text is set in, read from its TrueType file: which glyph draws a character, how far it moves the pen and
// its outline. Liberation Sans, the font solidcraft has built in (crates/sketch/src/fonts.rs at
// ca999a7d371d45aae4e5380d6d927442a1d949fd), so a text measures the same in both. The reader is written from the OpenType
// specification; it reads what this one font needs (outlines of lines and quadratic curves, no hinting, no variations).

import { inflateSync } from "fflate";
import { LIBERATION_SANS } from "./generated/liberationSans.js";

/** A place in font units, y up from the baseline. */
export type FontPoint = readonly [number, number];
/** A piece of an outline, from where the one before it ends: a line, or a curve that `control` pulls. */
export interface GlyphPiece {
  readonly to: FontPoint;
  readonly control?: FontPoint;
}
/** A closed loop of an outline: its last piece ends where its first one starts. */
export type GlyphLoop = readonly GlyphPiece[];

export interface Font {
  /** The height of its capitals, how far its tails reach below the baseline, and from one baseline to the next. */
  readonly capital: number;
  readonly descent: number;
  readonly pitch: number;
  /** The glyph of a character, or null when the font has none. */
  glyph(character: string): number | null;
  advance(glyph: number): number;
  outline(glyph: number): readonly GlyphLoop[];
}

/** How deep a glyph may be made of others. */
const MAX_DEPTH = 6;
type Placed = readonly [number, number, number, number, number, number];
const WHOLE: Placed = [1, 0, 0, 1, 0, 0];

export function readFont(bytes: Uint8Array): Font {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tables = new Map<string, number>();
  for (let i = 0; i < v.getUint16(4); i++) tables.set(String.fromCharCode(...bytes.subarray(12 + 16 * i, 16 + 16 * i)), v.getUint32(20 + 16 * i));
  const table = (tag: string): number => {
    const at = tables.get(tag);
    if (at === undefined) throw new Error(`the font has no ${tag} table`);
    return at;
  };
  const head = table("head"), hhea = table("hhea"), hmtx = table("hmtx"), loca = table("loca"), glyf = table("glyf"), os2 = table("OS/2");
  const glyphs = v.getUint16(table("maxp") + 4), long = v.getInt16(head + 50) === 1, wide = v.getUint16(hhea + 34);
  const look = characterMap(v, table("cmap"));
  const start = (g: number) => glyf + (long ? v.getUint32(loca + 4 * g) : 2 * v.getUint16(loca + 2 * g));
  const known = new Map<number, readonly GlyphLoop[]>();

  const read = (g: number, place: Placed, depth: number, out: GlyphLoop[]): void => {
    if (g >= glyphs || depth > MAX_DEPTH || start(g + 1) <= start(g)) return;
    let at = start(g);
    const contours = v.getInt16(at);
    at += 10;
    const put = (x: number, y: number): FontPoint => [place[0] * x + place[2] * y + place[4], place[1] * x + place[3] * y + place[5]];
    if (contours < 0) {
      for (let more = true; more; ) {
        const flags = v.getUint16(at), part = v.getUint16(at + 2), words = (flags & 1) !== 0;
        at += 4;
        // Offsets as distances; a part set by matching points (none in this font) stays at its own origin.
        const [dx, dy] = (flags & 2) === 0 ? [0, 0] : words ? [v.getInt16(at), v.getInt16(at + 2)] : [v.getInt8(at), v.getInt8(at + 1)];
        at += words ? 4 : 2;
        const f2 = (k: number) => v.getInt16(at + 2 * k) / 16384;
        const m: [number, number, number, number] = flags & 8 ? [f2(0), 0, 0, f2(0)] : flags & 64 ? [f2(0), 0, 0, f2(1)] : flags & 128 ? [f2(0), f2(1), f2(2), f2(3)] : [1, 0, 0, 1];
        at += flags & 8 ? 2 : flags & 64 ? 4 : flags & 128 ? 8 : 0;
        const o = put(dx, dy), mul = (a: number, b: number): [number, number] => [place[0] * a + place[2] * b, place[1] * a + place[3] * b];
        read(part, [...mul(m[0], m[1]), ...mul(m[2], m[3]), o[0], o[1]], depth + 1, out);
        more = (flags & 32) !== 0;
      }
      return;
    }
    const ends = Array.from({ length: contours }, (_, k) => v.getUint16(at + 2 * k)), count = (ends.at(-1) ?? -1) + 1;
    at += 2 * contours;
    at += 2 + v.getUint16(at);
    const flags: number[] = [];
    while (flags.length < count) {
      const f = v.getUint8(at++);
      flags.push(f);
      if (f & 8) for (let n = v.getUint8(at++); n > 0; n--) flags.push(f);
    }
    const axis = (short: number, same: number): number[] => {
      let p = 0;
      return flags.slice(0, count).map((f) => {
        if (f & short) p += f & same ? v.getUint8(at++) : -v.getUint8(at++);
        else if (!(f & same)) {
          p += v.getInt16(at);
          at += 2;
        }
        return p;
      });
    };
    const xs = axis(2, 16), ys = axis(4, 32);
    ends.forEach((end, k) => {
      const from = k ? ends[k - 1]! + 1 : 0;
      const loop = looped(Array.from({ length: end - from + 1 }, (_, i) => ({ at: [xs[from + i]!, ys[from + i]!], on: (flags[from + i]! & 1) !== 0 })));
      if (loop.length > 1) out.push(loop.map((s) => ({ to: put(...s.to), ...(s.control ? { control: put(...s.control) } : {}) })));
    });
  };

  const sCapital = v.getUint16(os2) >= 2 ? v.getInt16(os2 + 88) : 0;
  const outline = (g: number): readonly GlyphLoop[] => {
    let loops = known.get(g);
    if (!loops) {
      const out: GlyphLoop[] = [];
      read(g, WHOLE, 0, out);
      known.set(g, (loops = out));
    }
    return loops;
  };
  const h = look(0x48);
  return {
    capital: sCapital > 0 ? sCapital : Math.max(...(h === null ? [] : outline(h)).flatMap((l) => l.map((s) => s.to[1]))),
    descent: Math.max(0, -v.getInt16(hhea + 6)),
    pitch: v.getInt16(hhea + 4) - v.getInt16(hhea + 6) + v.getInt16(hhea + 8),
    glyph: (c) => look(c.codePointAt(0)!),
    advance: (g) => v.getUint16(hmtx + 4 * Math.min(g, wide - 1)),
    outline,
  };
}

/** A contour as the file has it, points on the curve and points that pull it, as pieces: between two that pull, the curve
 *  passes halfway. What lies on its chord is a line, and a piece of no length is left out. */
function looped(points: readonly { readonly at: FontPoint; readonly on: boolean }[]): GlyphPiece[] {
  const half = (a: FontPoint, b: FontPoint): FontPoint => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const n = points.length, first = points.findIndex((p) => p.on);
  if (n < 2) return [];
  const begin = first >= 0 ? points[first]!.at : half(points[n - 1]!.at, points[0]!.at);
  const out: GlyphPiece[] = [];
  let here = begin, pull: FontPoint | null = null;
  const go = (to: FontPoint) => {
    const c = pull, from = here;
    pull = null;
    if (to[0] === from[0] && to[1] === from[1]) return;
    here = to;
    const bent = c && (to[0] - from[0]) * (c[1] - from[1]) - (to[1] - from[1]) * (c[0] - from[0]) !== 0;
    out.push(bent ? { to, control: c } : { to });
  };
  for (let k = first >= 0 ? 1 : 0; k < n; k++) {
    const p = points[(Math.max(first, 0) + k) % n]!;
    if (p.on) go(p.at);
    else {
      if (pull) go(half(pull, p.at));
      pull = p.at;
    }
  }
  go(begin);
  return out;
}

/** The characters a font has glyphs for, from its table of them: the one for all of Unicode where it has that, else the one
 *  for its first 65,536 characters. */
function characterMap(v: DataView, cmap: number): (code: number) => number | null {
  const found = new Map<string, number>();
  for (let i = 0; i < v.getUint16(cmap + 2); i++) found.set(`${v.getUint16(cmap + 4 + 8 * i)},${v.getUint16(cmap + 6 + 8 * i)}`, cmap + v.getUint32(cmap + 8 + 8 * i));
  const at = [found.get("3,10"), found.get("3,1"), found.get("0,3")].find((t) => t !== undefined && [4, 12].includes(v.getUint16(t)));
  if (at === undefined) throw new Error("the font has no Unicode character map");
  if (v.getUint16(at) === 12) {
    const groups = Array.from({ length: v.getUint32(at + 12) }, (_, k) => [0, 4, 8].map((o) => v.getUint32(at + 16 + 12 * k + o)) as [number, number, number]);
    return (c) => {
      const g = groups.find(([from, to]) => c >= from && c <= to);
      return g && g[2] + c - g[0] !== 0 ? g[2] + c - g[0] : null;
    };
  }
  const n = v.getUint16(at + 6) / 2, ends = at + 14, starts = ends + 2 * n + 2, deltas = starts + 2 * n, offsets = deltas + 2 * n;
  return (c) => {
    if (c > 0xffff) return null;
    for (let k = 0; k < n; k++) {
      if (c > v.getUint16(ends + 2 * k)) continue;
      const from = v.getUint16(starts + 2 * k), offset = v.getUint16(offsets + 2 * k);
      if (c < from) return null;
      const g = offset ? v.getUint16(offsets + 2 * k + offset + 2 * (c - from)) : c;
      const glyph = g === 0 ? 0 : (g + v.getUint16(deltas + 2 * k)) & 0xffff;
      return glyph || null;
    }
    return null;
  };
}

let font: Font | null = null;

/** Liberation Sans, unpacked the first time a text is drawn. */
export function builtInFont(): Font {
  if (!font) {
    const packed = atob(LIBERATION_SANS.deflated), bytes = new Uint8Array(packed.length);
    for (let i = 0; i < packed.length; i++) bytes[i] = packed.charCodeAt(i);
    font = readFont(inflateSync(bytes, { out: new Uint8Array(LIBERATION_SANS.bytes) }));
  }
  return font;
}
