// Adapted from solidcraft crates/io/src/dxf.rs, crates/io/src/dxf/source_import.rs, crates/io/src/dxf/text_value.rs,
// crates/io/src/dxf/binary.rs and crates/io/src/sketch2d.rs (bulge_arc) at 0d753a903ace19a2d8c0ddee6f98d845df70b223
// (MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md).
//
// A DXF drawing read for sketch.insert_dxf and sketch.drawing_bounds (upstream read_dxf, the SketchImport profile): the
// ENTITIES section's LINE, POINT, CIRCLE, ARC, LWPOLYLINE, POLYLINE/VERTEX, ELLIPSE, SPLINE, TEXT and MTEXT, scaled to
// millimetres by `$INSUNITS`; block references (INSERT, with scale, rotation and arrays) expanded, nested blocks too, to
// MAX_BLOCK_DEPTH; paper-space entities skipped; an entity whose Z axis is reversed (210/220/230 = 0, 0, -1) mirrored
// into world X and Y. A binary DXF is turned into its ASCII groups first (binaryDxfToText). Every piece's `source` is
// the index of the ENTITIES record it came from (a POLYLINE's VERTEX and SEQEND records belong to it, an INSERT's whole
// expansion to the INSERT), which the Insert dialog's filter keys on (src/sketch/dxfFilter.ts).
//
// Where NuoCAD differs: a SPLINE with its own knots or weights (upstream's Geom2::Nurbs, a sketch spline with knots,
// which NuoCAD's sketch has no kind for) is read as its Bézier pieces, one per knot span: each non-rational piece is a
// control spline of the spline's degree on degree + 1 points (the same curve, exactly), a rational quadratic piece a
// conic, and any other rational piece a fit spline through 33 points of it. A SPLINE with more control points than a
// sketch spline holds and evenly spaced knots is cut into control splines on the same curve (evenPieces, #32880). The limits count characters of the text
// where upstream counts bytes. The core takes no path: a binary DXF comes as its bytes in base64 (dxfTextOf).

import type { Vec2 } from "../kernel/types.js";
import { MAX_BEZIER_DEGREE, MAX_SPLINE_POINTS } from "./curves.js";
import { DrawingError, MAX_DRAWING_CHARS, MAX_DRAWING_ITEMS, type DrawingGeom } from "./svg.js";

/** Deepest block nesting expanded (upstream MAX_BLOCK_DEPTH). */
const MAX_BLOCK_DEPTH = 16;
/** Entities visited, array cells placed and payload copied while reading (upstream MAX_WORK): a bound that also sees a
 *  block that emits nothing, so N blocks that insert the same empty block N times cannot fan out. */
const MAX_WORK = 4 * MAX_DRAWING_ITEMS;
/** The binary DXF sentinel (upstream binary.rs SENTINEL). */
const SENTINEL = "AutoCAD Binary DXF\r\n\x1a\0";
/** "AutoCAD Binary DXF" in base64: how a binary DXF's bytes start when they come as `text`. */
export const BINARY_DXF_BASE64 = "QXV0b0NBRCBCaW5hcnkgRFhG";

const fail = (why: string): never => {
  throw new DrawingError(why);
};

// ---------------------------------------------------------------------------------------------------------------------
// Groups

/** One group: its code, its value (codes 1 and 3 as written, every other trimmed), and where its code line starts in the
 *  text (for the filter, which cuts records out). */
export interface DxfPair {
  readonly code: number;
  readonly value: string;
  readonly at: number;
}

const INT = /^[+-]?\d+$/;
/** A finite decimal as Rust's f64 parser reads one (no hexadecimal, no empty string, no infinity or NaN). */
const FLOAT = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

/** A number the way upstream's `section` keeps one: finite and below 1e12 in size; null otherwise. */
export function dxfNumber(v: string): number | null {
  if (!FLOAT.test(v)) return null;
  const x = Number(v);
  return Number.isFinite(x) && Math.abs(x) < 1e12 ? x : null;
}

/** Whether a text's lines end in a carriage return alone, as classic Mac OS wrote them: its first line end decides, so a
 *  file with line feeds keeps a stray carriage return as part of a value (upstream carriage_return_ends_lines, #36767). */
function carriageReturnEndsLines(text: string): boolean {
  const at = text.search(/[\r\n]/);
  return at >= 0 && text[at] === "\r" && text[at + 1] !== "\n";
}

/** The text's code/value pairs (upstream parse_pairs): lines as Rust's `lines` gives them (a final line break ends the
 *  last line, a carriage return before a line break is dropped), or as a classic Mac file ends them; a code that is no
 *  integer skipped with its value. */
export function dxfPairs(text: string): DxfPair[] {
  const out: DxfPair[] = [];
  let pos = 0;
  const n = text.length;
  const mac = carriageReturnEndsLines(text);
  // The next carriage return and line feed of a Mac file at or after `pos`, each found once: a file with none left is not
  // searched again.
  let cr = mac ? text.indexOf("\r") : -1, lf = mac ? text.indexOf("\n") : -1;
  const line = (): [string, number] | null => {
    if (pos >= n) return null;
    const start = pos;
    if (mac) {
      if (cr >= 0 && cr < pos) cr = text.indexOf("\r", pos);
      if (lf >= 0 && lf < pos) lf = text.indexOf("\n", pos);
      // A carriage return and line feed is one line end.
      if (cr >= 0 && (lf < 0 || cr < lf)) return (pos = text[cr + 1] === "\n" ? cr + 2 : cr + 1), [text.slice(start, cr), start];
    }
    let end = text.indexOf("\n", pos);
    if (end < 0) end = n, pos = n;
    else pos = end + 1;
    const raw = text.slice(start, end);
    return [raw.endsWith("\r") ? raw.slice(0, -1) : raw, start];
  };
  for (;;) {
    const c = line();
    if (!c) break;
    const v = line();
    if (!v) break;
    const code = c[0].trim();
    if (!INT.test(code)) continue;
    const k = Number(code);
    if (!(k >= -2147483648 && k <= 2147483647)) continue;
    out.push({ code: k, value: k === 1 || k === 3 ? v[0] : v[0].trim(), at: c[1] });
  }
  return out;
}

/** Millimetres per drawing unit for every `$INSUNITS` code the DXF reference lists (upstream insunits_mm); 0, unitless,
 *  is millimetres; null for a code it does not list. */
export function insunitsMm(code: number): number | null {
  const US_SURVEY_FOOT = 1_200_000 / 3937;
  const table: Record<number, number> = {
    0: 1, 4: 1, 1: 25.4, 2: 304.8, 3: 1_609_344, 5: 10, 6: 1000, 7: 1e6, 8: 25.4e-6, 9: 0.0254, 10: 914.4, 11: 1e-7,
    12: 1e-6, 13: 1e-3, 14: 100, 15: 1e4, 16: 1e5, 17: 1e12, 18: 149_597_870_700_000, 19: 9.4607304725808e18,
    20: 3.085677581491367e19, 21: US_SURVEY_FOOT, 22: US_SURVEY_FOOT / 12, 23: US_SURVEY_FOOT * 3, 24: US_SURVEY_FOOT * 5280,
  };
  return table[code] ?? null;
}

/** Millimetres per drawing unit by `$INSUNITS`, a missing or unlisted code read as millimetres. */
export function dxfUnitsScale(p: readonly DxfPair[]): number {
  const i = p.findIndex((q) => q.code === 9 && q.value === "$INSUNITS");
  const v = i >= 0 ? p[i + 1]?.value : undefined;
  return v !== undefined && INT.test(v) ? (insunitsMm(Number(v)) ?? 1) : 1;
}

/** The note for a drawing whose header gives `$INSUNITS` as a code the DXF reference does not list, or as no number: its
 *  lengths are read as millimetres (upstream dxf_unit_note, #35517). A missing `$INSUNITS` and every listed code, 0
 *  (unitless) included, have none. */
export function dxfUnitNote(p: readonly DxfPair[]): string | null {
  const i = p.findIndex((q) => q.code === 9 && q.value === "$INSUNITS");
  // The value is group code 70; a header variable cut short has the next pair here instead, which is no unit.
  const v = i >= 0 ? p[i + 1] : undefined;
  if (v?.code !== 70 || (INT.test(v.value) && insunitsMm(Number(v.value)) !== null)) return null;
  const shown = [...v.value.replace(/[\u0000-\u001f\u007f-\u009f]/g, "")].slice(0, 20).join("");
  return `$INSUNITS ${shown} is not a unit the DXF reference lists, so lengths are read as 1 mm per unit`;
}

/** One record of a section: its type and its groups, numbers kept as numbers (upstream Ent). `first` and `next` are the
 *  pair indices of its type group and of the group after its last. */
export interface DxfRecord {
  readonly kind: string;
  readonly f: [number, number][];
  readonly s: [number, string][];
  readonly first: number;
  readonly next: number;
}

export const recordNumber = (e: DxfRecord, code: number): number | undefined => e.f.find((q) => q[0] === code)?.[1];
export const recordText = (e: DxfRecord, code: number): string | undefined => e.s.find((q) => q[0] === code)?.[1].trim();

const isNumericCode = (c: number) => (c >= 10 && c <= 59) || (c >= 60 && c <= 99) || (c >= 140 && c <= 147) || (c >= 210 && c <= 239);

/** The records of the section whose name group is at pair `start`, up to its ENDSEC (or EOF) (upstream section and
 *  RecordSlices). Codes 62 and 370 are 16-bit integers; the other numeric codes finite numbers below 1e12. */
export function dxfSection(p: readonly DxfPair[], start: number): DxfRecord[] {
  const out: DxfRecord[] = [];
  let i = start + 1;
  while (i < p.length && p[i]!.code !== 0) i++;
  while (i < p.length) {
    const kind = p[i]!.value;
    if (kind === "ENDSEC" || kind === "EOF") break;
    const rec: DxfRecord = { kind, f: [], s: [], first: i, next: i + 1 };
    if (out.length >= MAX_DRAWING_ITEMS) fail(`the drawing has more than ${MAX_DRAWING_ITEMS} entities: simplify it in its own program, or split it across files`);
    let j = i + 1;
    for (; j < p.length && p[j]!.code !== 0; j++) {
      const { code: c, value: v } = p[j]!;
      if (c === 62 || c === 370) {
        const x = INT.test(v) ? Number(v) : NaN;
        if (x >= -32768 && x <= 32767) rec.f.push([c, x]);
        else rec.s.push([c, v]);
        continue;
      }
      const x = isNumericCode(c) ? dxfNumber(v) : null;
      if (x !== null) rec.f.push([c, x]);
      else rec.s.push([c, v]);
    }
    out.push({ ...rec, next: j });
    i = j;
  }
  return out;
}

/** Where a section's name group is (the first `2 <name>` pair, as upstream finds it), -1 when it has none. */
export const dxfSectionStart = (p: readonly DxfPair[], name: string): number => p.findIndex((q) => q.code === 2 && q.value === name);

// ---------------------------------------------------------------------------------------------------------------------
// Binary DXF (upstream binary.rs)

type Form = "text" | "i16" | "i32" | "i64" | "double" | "flag" | "chunk";

function formOf(code: number): Form | null {
  const r = (a: number, b: number) => code >= a && code <= b;
  if (r(0, 9) || r(100, 102) || code === 105 || r(300, 309) || r(320, 369) || r(390, 399) || r(410, 419) || r(430, 439) || r(470, 481) || code === 999) return "text";
  if (code === 1004 || r(310, 319)) return "chunk";
  if (r(1000, 1009)) return "text";
  if (r(10, 59) || r(110, 149) || r(210, 239) || r(460, 469) || r(1010, 1059)) return "double";
  if (r(60, 79) || r(170, 179) || r(270, 289) || r(370, 389) || r(400, 409) || r(1060, 1070)) return "i16";
  if (r(90, 99) || r(420, 429) || r(440, 459) || code === 1071) return "i32";
  if (r(160, 169)) return "i64";
  if (r(290, 299)) return "flag";
  return null;
}

/** The decoder for a declared code page (`$DWGCODEPAGE`, `ANSI_1252`), null for one upstream does not map. */
function codePage(name: string): TextDecoder | null {
  const t = name.trim();
  const n = t.startsWith("ANSI_") || t.startsWith("ansi_") ? t.slice(5) : null;
  if (n === null) return null;
  const label = ["874", "1250", "1251", "1252", "1253", "1254", "1255", "1256", "1257", "1258"].includes(n) ? `windows-${n}` : ({ "932": "shift_jis", "936": "gbk", "949": "euc-kr", "950": "big5" } as Record<string, string>)[n];
  if (!label) return null;
  try {
    return new TextDecoder(label);
  } catch {
    return null;
  }
}

/** Whether a drawing of this `$ACADVER` stores its strings in UTF-8 (AutoCAD 2007, AC1021, and later). */
const utf8Version = (v: string) => {
  const m = /^AC(\d+)$/.exec(v.trim());
  return m !== null && Number(m[1]) >= 1021;
};

/** A double as upstream writes one (Rust's `{:?}`): an integer with `.0`, anything else in its shortest form. */
const doubleText = (v: number) => (Number.isInteger(v) && Math.abs(v) < 1e16 ? v.toFixed(1) : String(v));

/** Whether `bytes` are a binary DXF's. */
export const isBinaryDxf = (bytes: Uint8Array): boolean => bytes.length >= SENTINEL.length && [...SENTINEL].every((ch, i) => bytes[i] === ch.charCodeAt(0));

/** A binary DXF's groups as the ASCII DXF that holds them (upstream binary_to_text): two-byte codes (R13 on) or one-byte
 *  ones with 255 before a wider code (R12), each value in the form its code has, strings in the declared code page
 *  unless the drawing is from AC1021 on, line breaks inside a string turned into spaces. */
export function binaryDxfToText(bytes: Uint8Array): string {
  if (!isBinaryDxf(bytes)) fail("this is not a binary DXF file");
  const body = bytes.subarray(SENTINEL.length);
  const short = () => fail("the binary DXF file ends in the middle of a group");
  let wide: boolean;
  if (body[0] === 0 && body[1] === 0) wide = true;
  else if (body[0] === 0 && body.length > 1 && body[1] !== 0) wide = false;
  else return fail("the binary DXF file does not start with a section");
  const view = new DataView(body.buffer, body.byteOffset, body.byteLength);
  let pos = 0;
  const take = (k: number) => {
    if (pos + k > body.length) short();
    const at = pos;
    pos += k;
    return at;
  };
  const utf8 = new TextDecoder("utf-8");
  const parts: string[] = [];
  let size = 0, groups = 0;
  let page: TextDecoder | null = null, pageNext = false, versionUtf8 = false, versionNext = false;
  while (pos < body.length) {
    if (++groups > MAX_DRAWING_CHARS / 2) fail("the binary DXF file has too many groups");
    let code: number;
    if (wide) code = view.getInt16(take(2), true);
    else {
      const b = body[take(1)]!;
      code = b === 255 ? view.getInt16(take(2), true) : b;
    }
    const form = formOf(code) ?? fail(`the binary DXF file has group code ${code}, whose value form is unknown`);
    let value: string;
    switch (form) {
      case "text": {
        const end = body.indexOf(0, pos);
        if (end < 0) short();
        const raw = body.subarray(pos, end);
        pos = end + 1;
        const decoded = page && !versionUtf8 ? page.decode(raw) : utf8.decode(raw);
        value = decoded.replace(/[\r\n]/g, " ");
        if (code === 9) {
          pageNext = value === "$DWGCODEPAGE";
          versionNext = value === "$ACADVER";
        } else if (code === 3 && pageNext) {
          pageNext = false;
          page = codePage(value);
        } else if (code === 1 && versionNext) {
          versionNext = false;
          versionUtf8 = utf8Version(value);
        }
        break;
      }
      case "i16": value = String(view.getInt16(take(2), true)); break;
      case "i32": value = String(view.getInt32(take(4), true)); break;
      case "i64": value = String(view.getBigInt64(take(8), true)); break;
      case "double": {
        const v = view.getFloat64(take(8), true);
        if (!Number.isFinite(v)) fail(`the binary DXF file has a value that is not a number in group ${code}`);
        value = doubleText(v);
        break;
      }
      case "flag": value = String(body[take(1)]); break;
      case "chunk": {
        const k = body[take(1)]!;
        const at = take(k);
        value = Array.from(body.subarray(at, at + k), (b) => b.toString(16).toUpperCase().padStart(2, "0")).join("");
        break;
      }
    }
    size += String(code).length + value.length + 2;
    if (size > MAX_DRAWING_CHARS) fail("the DXF file is too large");
    parts.push(`${code}\n${value}\n`);
    if (code === 0 && value === "EOF") break;
  }
  return parts.join("");
}

/** A DXF file's bytes as text (upstream dxf_text_from_bytes): a binary DXF as its ASCII groups, any other file as UTF-8
 *  (bytes that are not, replaced). */
export function dxfTextFromBytes(bytes: Uint8Array): string {
  return isBinaryDxf(bytes) ? binaryDxfToText(bytes) : new TextDecoder("utf-8").decode(bytes);
}

/** The DXF text sketch.insert_dxf reads from its `text`: the text itself, or a binary DXF given as its bytes in base64
 *  (it starts BINARY_DXF_BASE64) as its ASCII groups. */
export function dxfTextOf(text: string): string {
  if (!text.startsWith(BINARY_DXF_BASE64)) return text;
  let bin: string;
  try {
    bin = atob(text.replace(/\s+/g, ""));
  } catch {
    return fail("the binary DXF's base64 is damaged");
  }
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return binaryDxfToText(bytes);
}

// ---------------------------------------------------------------------------------------------------------------------
// Text values (upstream text_value.rs)

class TextValueError extends Error {}
const bad = (): never => {
  throw new TextValueError();
};
const isControl = (ch: string) => {
  const c = ch.codePointAt(0)!;
  return c < 0x20 || (c >= 0x7f && c <= 0x9f);
};

/** An MTEXT value as the text it formats (upstream decode with mtext true): `\P` a line break, formatting codes
 *  dropped, `\S` stacked text as a/b, `%%d`, `%%p`, `%%c` and `\U+XXXX` as their characters. Throws on what it does not
 *  take. */
function decodeMtext(value: string, maxChars: number): string {
  const chars = [...value];
  let out = "";
  let i = 0;
  const push = (ch: string) => {
    if (out.length + ch.length > maxChars) bad();
    out += ch;
  };
  const next = () => chars[i++];
  while (i < chars.length) {
    const ch = next()!;
    if (isControl(ch)) bad();
    if (ch === "\\") {
      const p = chars[i];
      if (p === "U") {
        i++;
        if (next() !== "+") bad();
        let code = 0;
        for (let k = 0; k < 4; k++) {
          const d = parseInt(next() ?? "", 16);
          if (Number.isNaN(d)) bad();
          code = code * 16 + d;
        }
        if (code >= 0xd800 && code <= 0xdfff) bad();
        const c = String.fromCodePoint(code);
        if (isControl(c)) bad();
        push(c);
      } else if (p === "\\" || p === "{" || p === "}") push(next() ?? bad());
      else if (p === "P" || p === "N") (i++, push("\n"));
      else if (p === "~") (i++, push("\u00a0"));
      else if (p !== undefined && "LlOoKk".includes(p)) i++;
      else if (p !== undefined && "fFHCcQWTAp".includes(p)) {
        i++;
        for (;;) {
          const c = next();
          if (c === undefined) bad();
          if (c === ";") break;
          if (isControl(c!)) bad();
        }
      } else if (p === "S") {
        i++;
        let divided = false;
        for (;;) {
          const c = next();
          if (c === undefined) bad();
          if (c === ";") break;
          let d = c!;
          if (!divided && (d === "^" || d === "/" || d === "#")) (divided = true), (d = "/");
          else if (d === "\\") d = next() ?? bad();
          if (isControl(d)) bad();
          push(d);
        }
      } else bad();
      continue;
    }
    if (ch === "%" && chars[i] === "%") {
      i++;
      const c = next();
      push(c === "d" ? "°" : c === "p" ? "±" : c === "c" ? "\u2205" : bad());
      continue;
    }
    if (ch === "{" || ch === "}") continue;
    push(ch);
  }
  return out;
}

/** A text's value as the sketch gets it (upstream legacy_text): MTEXT's formatting read as the text it formats, else
 *  (TEXT, or MTEXT the decoder does not take) the value with `\P` as line breaks. */
function textValue(raw: string, mtext: boolean): string {
  if (mtext) {
    try {
      return decodeMtext(raw, raw.length * 4);
    } catch (e) {
      if (!(e instanceof TextValueError)) throw e;
    }
  }
  return raw.split("\\P").join("\n");
}

/** A text record's value as the file stores it (upstream raw_text_value): TEXT's group 1; MTEXT's group 3 chunks and its
 *  group 1 tail, joined in order. Undefined without group 1. */
function rawTextValue(e: DxfRecord): string | undefined {
  const tail = e.s.findIndex((q) => q[0] === 1);
  if (tail < 0) return undefined;
  const mtext = e.kind === "MTEXT";
  return e.s.slice(0, tail + 1).filter((q) => q[0] === 1 || (mtext && q[0] === 3)).map((q) => q[1]).join("");
}

// ---------------------------------------------------------------------------------------------------------------------
// Records → shapes (upstream source_import.rs records)

type Shape =
  /** An entity a flat import does not read: its type, with how the reply names it. */
  | { readonly t: "omit"; readonly kind: string }
  /** The SEQEND that closes an INSERT's attributes: a mark, not an entity, so nothing is left out with it. */
  | { readonly t: "mark" }
  | { readonly t: "insert"; readonly block: string; readonly at: Vec2; readonly sx: number; readonly sy: number; readonly angleDeg: number; readonly columns: number; readonly rows: number; readonly colSpacing: number; readonly rowSpacing: number }
  | { readonly t: "line"; readonly a: Vec2; readonly b: Vec2 }
  | { readonly t: "point"; readonly p: Vec2 }
  | { readonly t: "circle"; readonly c: Vec2; readonly r: number }
  | { readonly t: "arc"; readonly c: Vec2; readonly r: number; readonly a0: number; readonly a1: number }
  | { readonly t: "poly"; readonly vertices: readonly { readonly at: Vec2; readonly bulge: number }[]; readonly closed: boolean }
  | { readonly t: "ellipse"; readonly c: Vec2; readonly major: Vec2; readonly majorRadius: number; readonly ratio: number; readonly t0: number; readonly t1: number }
  | { readonly t: "spline"; readonly degree: number; readonly knots: readonly number[]; readonly ctrl: readonly Vec2[]; readonly fit: readonly Vec2[]; readonly weights: readonly number[] }
  | { readonly t: "text"; readonly at: Vec2; readonly height: number; readonly angleDeg: number; readonly raw: string; readonly mtext: boolean };

/** A shape and the ENTITIES record it came from. */
interface Sourced {
  readonly shape: Shape;
  readonly source: number;
}

/** The low eight bits of a group's number, as Rust's `v as i64` then a mask reads them (two's complement). */
const bits = (v: number | undefined, mask: number) => v !== undefined && (((Math.trunc(v) % 256) + 256) % 256 & mask) !== 0;

/** Whether the entity's own X axis runs along -X (upstream reversed_x): its Z axis is 0, 0, -1. */
function reversedX(e: DxfRecord): boolean {
  const x = recordNumber(e, 210), y = recordNumber(e, 220), z = recordNumber(e, 230);
  const stray = (c: number) => e.s.some((q) => q[0] === c);
  // A present group that is no number reads as upstream's layered_number error: not reversed.
  if (stray(210) || stray(220) || stray(230)) return false;
  return (x === undefined || x === 0) && (y === undefined || y === 0) && z === -1;
}

/** A text's angle in degrees (upstream text_angle_deg): TEXT's group 50 in degrees, MTEXT's in radians, or MTEXT's
 *  direction vector 11/21, whichever comes later in the record. */
function textAngleDeg(e: DxfRecord): number {
  const r = recordNumber(e, 50);
  const rotation = r === undefined ? undefined : e.kind === "MTEXT" ? (r * 180) / Math.PI : r;
  const x = recordNumber(e, 11), y = recordNumber(e, 21);
  if (!(e.kind === "MTEXT" && x !== undefined && y !== undefined && (x !== 0 || y !== 0))) return rotation ?? 0;
  const vector = (Math.atan2(y, x) * 180) / Math.PI;
  const position = (code: number) => e.f.findIndex((q) => q[0] === code);
  return rotation !== undefined && position(50) > position(11) ? rotation : vector;
}

/** Whether an ARC from `a0` to `a1` degrees sweeps a whole number of turns (upstream whole_turns). */
function wholeTurns(a0: number, a1: number): boolean {
  const sweep = Math.abs(a1 - a0);
  return sweep >= 180 && Math.abs(sweep - 360 * Math.round(sweep / 360)) <= 1e-13 * sweep;
}

const remEuclid = (a: number, m: number) => ((a % m) + m) % m;

function shapesOf(records: readonly DxfRecord[], k: number, work: Work): Sourced[] {
  const out: Sourced[] = [];
  // Whether the records before this one are an INSERT and its attributes.
  let inInsert = false;
  for (let i = 0; i < records.length; i++) {
    const e = records[i]!;
    const source = i;
    if (inInsert && e.kind === "SEQEND") {
      inInsert = false;
      out.push({ shape: { t: "mark" }, source });
      continue;
    }
    inInsert = e.kind === "INSERT" || (inInsert && e.kind === "ATTRIB");
    const pt = (x: number, y: number): Vec2 => [x * k, y * k];
    const get = (c: number) => recordNumber(e, c);
    const paper = (get(67) ?? 0) !== 0;
    let shape: Shape = { t: "omit", kind: e.kind };
    if (!paper) {
      switch (e.kind) {
        case "INSERT": {
          const side = reversedX(e) ? -1 : 1;
          const clampCount = (v: number | undefined) => Math.floor(Math.min(10_000, Math.max(1, v ?? 1)));
          shape = {
            t: "insert",
            block: recordText(e, 2) ?? "",
            at: pt(side * (get(10) ?? 0), get(20) ?? 0),
            sx: side * (get(41) ?? 1),
            sy: get(42) ?? 1,
            angleDeg: side * (get(50) ?? 0),
            columns: clampCount(get(70)),
            rows: clampCount(get(71)),
            colSpacing: side * (get(44) ?? 0) * k,
            rowSpacing: (get(45) ?? 0) * k,
          };
          break;
        }
        case "LINE": {
          const [x, y, a, b] = [get(10), get(20), get(11), get(21)];
          if (x !== undefined && y !== undefined && a !== undefined && b !== undefined) shape = { t: "line", a: pt(x, y), b: pt(a, b) };
          break;
        }
        case "POINT": {
          const [x, y] = [get(10), get(20)];
          if (x !== undefined && y !== undefined) shape = { t: "point", p: pt(x, y) };
          break;
        }
        case "CIRCLE": {
          const [x, y, r] = [get(10), get(20), get(40)];
          if (x !== undefined && y !== undefined && r !== undefined) shape = { t: "circle", c: pt(reversedX(e) ? -x : x, y), r: r * k };
          break;
        }
        case "ARC": {
          const [x, y, r, a0, a1] = [get(10), get(20), get(40), get(50), get(51)];
          if (x === undefined || y === undefined || r === undefined || a0 === undefined || a1 === undefined) break;
          if (wholeTurns(a0, a1)) shape = { t: "circle", c: pt(reversedX(e) ? -x : x, y), r: r * k };
          else if (reversedX(e)) shape = { t: "arc", c: pt(-x, y), r: r * k, a0: remEuclid(180 - a1, 360), a1: remEuclid(180 - a0, 360) };
          else shape = { t: "arc", c: pt(x, y), r: r * k, a0, a1 };
          break;
        }
        case "LWPOLYLINE": {
          const side = reversedX(e) ? -1 : 1;
          const ys = e.f.filter((q) => q[0] === 20).map((q) => q[1]);
          work.visit(ys.length);
          const vertices: { at: Vec2; bulge: number }[] = [];
          let index = 0;
          for (const [c, v] of e.f) {
            if (c === 10) {
              const y = ys[index++];
              if (y !== undefined) vertices.push({ at: pt(side * v, y), bulge: 0 });
            } else if (c === 42 && vertices.length) vertices[vertices.length - 1]!.bulge = side * v;
          }
          shape = { t: "poly", vertices, closed: bits(get(70), 1) };
          break;
        }
        case "POLYLINE": {
          const mesh = bits(get(70), 16 | 64);
          const side = reversedX(e) && !bits(get(70), 8) ? -1 : 1;
          const vertices: { at: Vec2; bulge: number }[] = [];
          while (records[i + 1]?.kind === "VERTEX") {
            const v = records[++i]!;
            if (mesh || bits(recordNumber(v, 70), 16)) continue;
            const x = recordNumber(v, 10), y = recordNumber(v, 20);
            if (x !== undefined && y !== undefined) {
              work.visit(1);
              vertices.push({ at: pt(side * x, y), bulge: side * (recordNumber(v, 42) ?? 0) });
            }
          }
          if (records[i + 1]?.kind === "SEQEND") i++;
          if (!mesh) shape = { t: "poly", vertices, closed: bits(get(70), 1) };
          break;
        }
        case "ELLIPSE": {
          const [x, y, mx, my, ratio] = [get(10), get(20), get(11), get(21), get(40)];
          if (x === undefined || y === undefined || mx === undefined || my === undefined || ratio === undefined) break;
          let t0 = get(41) ?? 0, t1 = get(42) ?? 2 * Math.PI;
          if (reversedX(e)) [t0, t1] = [-t1, -t0];
          shape = { t: "ellipse", c: pt(x, y), major: [mx * k, my * k], majorRadius: Math.hypot(mx, my) * k, ratio, t0, t1 };
          break;
        }
        case "SPLINE": {
          const numbers = (c: number) => {
            const v = e.f.filter((q) => q[0] === c).map((q) => q[1]);
            work.visit(v.length);
            return v;
          };
          const points = (cx: number, cy: number): Vec2[] => {
            const xs = e.f.filter((q) => q[0] === cx), ys = e.f.filter((q) => q[0] === cy);
            if (xs.length !== ys.length) return [];
            work.visit(xs.length);
            return xs.map((q, j) => [q[1] * k, ys[j]![1] * k] as const);
          };
          shape = { t: "spline", degree: get(71) ?? 3, knots: numbers(40), ctrl: points(10, 20), fit: points(11, 21), weights: numbers(41) };
          break;
        }
        case "TEXT":
        case "MTEXT": {
          const [x, y, h] = [get(10), get(20), get(40)];
          const raw = rawTextValue(e);
          if (x === undefined || y === undefined || h === undefined || raw === undefined) break;
          work.visit(raw.length);
          shape = { t: "text", at: pt(x, y), height: h * k, angleDeg: textAngleDeg(e), raw: raw.trim(), mtext: e.kind === "MTEXT" };
          break;
        }
      }
    }
    // Group 60 of 1 hides an entity, as AutoCAD keeps the unused states of a dynamic block: it is no part of the drawing
    // and not left out of it either (upstream #37690). A polyline has read its vertices by now.
    if (!paper && get(60) === 1) continue;
    out.push({ shape, source });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// Shapes → geometry (upstream source_import.rs project, dxf.rs Affine)

class Work {
  n = 0;
  /** SPLINEs read whole that a thinned reading (`thin`) brings in as one spline of MAX_SPLINE_POINTS points. */
  long = 0;
  constructor(readonly thin = false) {}
  visit(count: number): void {
    this.n += count;
    if (this.n > MAX_WORK) fail("the drawing is too complex");
  }
}

/** A drawing piece without its source, which the projection adds. */
type Piece = DrawingGeom extends infer G ? (G extends DrawingGeom ? Omit<G, "source" | "via"> : never) : never;

function push(out: DrawingGeom[], g: Piece, source: number): void {
  if (out.length >= MAX_DRAWING_ITEMS) fail("the drawing is too complex");
  out.push({ ...g, source } as DrawingGeom);
}

const fromAngle = (a: number): Vec2 => [Math.cos(a), Math.sin(a)];
const add = (a: Vec2, b: Vec2): Vec2 => [a[0] + b[0], a[1] + b[1]];
const sub = (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]];
const mul = (a: Vec2, s: number): Vec2 => [a[0] * s, a[1] * s];
const len = (a: Vec2) => Math.hypot(a[0], a[1]);
const perp = (a: Vec2): Vec2 => [-a[1], a[0]];

/** p ↦ m·p + t (upstream Affine): a block placed at `ins`, its base point moved there, scaled then rotated. */
class Affine {
  constructor(readonly m: readonly [number, number, number, number], readonly t: Vec2) {}
  static insert(ins: Vec2, base: Vec2, sx: number, sy: number, rot: number): Affine {
    const s = Math.sin(rot), c = Math.cos(rot);
    const m = [c * sx, -s * sy, s * sx, c * sy] as const;
    return new Affine(m, sub(ins, [m[0] * base[0] + m[1] * base[1], m[2] * base[0] + m[3] * base[1]]));
  }
  p(q: Vec2): Vec2 {
    return add(this.v(q), this.t);
  }
  v(q: Vec2): Vec2 {
    return [this.m[0] * q[0] + this.m[1] * q[1], this.m[2] * q[0] + this.m[3] * q[1]];
  }
  det(): number {
    return this.m[0] * this.m[3] - this.m[1] * this.m[2];
  }
  /** The scale when it is the same in every direction. */
  uniform(): number | null {
    const a = this.v([1, 0]), b = this.v([0, 1]);
    const la = len(a), lb = len(b);
    return Math.abs(la - lb) <= 1e-9 * Math.max(la, lb) && Math.abs(a[0] * b[0] + a[1] * b[1]) <= 1e-9 * la * lb ? la : null;
  }
  copyWork(g: DrawingGeom): number {
    if (g.kind === "spline") return g.pts.length;
    if (g.kind === "text") return g.text.length;
    if ((g.kind === "arc" || g.kind === "ellipse") && this.uniform() === null) return 33;
    return 0;
  }
  sampled(f: (t: number) => Vec2, closed: boolean, work: Work): Piece {
    const n = 32;
    work.visit(n + 1);
    const pts = Array.from({ length: n + 1 }, (_, j) => this.p(f(j / n)));
    if (closed) (pts.pop(), pts.push(pts[0]!));
    return { kind: "spline", pts, control: false, degree: 3 };
  }
  apply(g: DrawingGeom, out: DrawingGeom[], work: Work, source: number): void {
    const flip = this.det() < 0;
    let made: Piece;
    switch (g.kind) {
      case "point": made = { kind: "point", p: this.p(g.p) }; break;
      case "line": made = { kind: "line", a: this.p(g.a), b: this.p(g.b) }; break;
      case "circle": {
        const s = this.uniform();
        if (s !== null) made = { kind: "circle", c: this.p(g.c), r: g.r * s };
        else {
          const u = this.v([g.r, 0]), w = this.v([0, g.r]);
          const [maj, min] = len(u) >= len(w) ? [u, w] : [w, u];
          made = { kind: "ellipse", c: this.p(g.c), major: add(this.p(g.c), maj), minor: len(min) };
        }
        break;
      }
      case "arc": {
        if (this.uniform() !== null) made = flip ? { kind: "arc", c: this.p(g.c), a: this.p(g.b), b: this.p(g.a) } : { kind: "arc", c: this.p(g.c), a: this.p(g.a), b: this.p(g.b) };
        else {
          const r = len(sub(g.a, g.c)), a0 = Math.atan2(g.a[1] - g.c[1], g.a[0] - g.c[0]);
          let sweep = Math.atan2(g.b[1] - g.c[1], g.b[0] - g.c[0]) - a0;
          while (sweep <= 0) sweep += 2 * Math.PI;
          made = this.sampled((t) => add(g.c, mul(fromAngle(a0 + sweep * t), r)), false, work);
        }
        break;
      }
      case "ellipse": {
        const u = sub(g.major, g.c);
        const w = mul(perp(u), g.minor / Math.max(len(u), 1e-300));
        const s = this.uniform();
        if (s !== null) made = { kind: "ellipse", c: this.p(g.c), major: this.p(g.major), minor: g.minor * s };
        else made = this.sampled((t) => add(add(g.c, mul(u, Math.cos(t * 2 * Math.PI))), mul(w, Math.sin(t * 2 * Math.PI))), true, work);
        break;
      }
      case "spline": {
        work.visit(g.pts.length);
        made = { kind: "spline", pts: g.pts.map((q) => this.p(q)), control: g.control, degree: g.degree };
        break;
      }
      case "conic": made = { kind: "conic", a: this.p(g.a), apex: this.p(g.apex), b: this.p(g.b), rho: g.rho }; break;
      case "text": {
        work.visit(g.text.length);
        const dir = this.v(fromAngle(g.angle)), up = this.v(perp(fromAngle(g.angle)));
        made = { kind: "text", text: g.text, at: this.p(g.at), height: g.height * len(up), angle: Math.atan2(dir[1], dir[0]) };
        break;
      }
    }
    push(out, made, source);
  }
}

/** The arc a polyline's bulge makes from `p0` to `p1` (upstream sketch2d bulge_arc): θ = 4·atan(bulge), its centre on
 *  the chord's perpendicular bisector, to the left for a counter-clockwise (positive) bulge; a line without a bulge;
 *  null for no chord. */
export function bulgeArc(p0: Vec2, p1: Vec2, b: number): Piece | null {
  if (Math.abs(b) < 1e-12 || !Number.isFinite(b)) return { kind: "line", a: p0, b: p1 };
  const chord = sub(p1, p0), l = len(chord);
  if (l < 1e-12) return null;
  const theta = 4 * Math.atan(b);
  const r = l / Math.abs(2 * Math.sin(theta / 2));
  const mid = mul(add(p0, p1), 0.5);
  const h = r * Math.abs(Math.cos(theta / 2));
  const left = mul(perp(chord), 1 / l);
  const sign = Math.abs(theta) > Math.PI ? -1 : 1;
  const c = b > 0 ? add(mid, mul(left, h * sign)) : sub(mid, mul(left, h * sign));
  return b > 0 ? { kind: "arc", c, a: p0, b: p1 } : { kind: "arc", c, a: p1, b: p0 };
}

/** A SPLINE's control points, knots and weights as the exact curve they describe, one piece per knot span (upstream
 *  knotted_pieces, read as Bézier pieces: see the header). Null when the curve is the evenly spaced, unweighted spline a
 *  control spline draws over its points anyway, or when the knots or weights are no valid spline: the caller reads it as
 *  before. */
export function knottedPieces(degree: number, ctrl: readonly Vec2[], knots: readonly number[], weights: readonly number[], work: Work | null): Piece[] | null {
  const n = ctrl.length;
  if (!(Number.isFinite(degree) && degree >= 1 && degree <= MAX_BEZIER_DEGREE && Number.isInteger(degree))) return null;
  const p = degree;
  if (n <= p || knots.length !== n + p + 1 || !(weights.length === 0 || weights.length === n)) return null;
  if (knots.some((x) => !Number.isFinite(x)) || knots.some((x, i) => i > 0 && x < knots[i - 1]!) || weights.some((w) => !(Number.isFinite(w) && w > 0))) return null;
  const maxW = weights.reduce((a, w) => Math.max(a, w), 0), minW = weights.reduce((a, w) => Math.min(a, w), Infinity);
  const rational = weights.length > 0 && maxW - minW > 1e-12 * maxW;
  const lo = knots[p]!, hi = knots[n]!;
  if (!(hi > lo) || !Number.isFinite(hi - lo)) return null;
  const spans = n - p;
  const uniform =
    knots.slice(0, p + 1).every((x) => x === lo) &&
    knots.slice(n).every((x) => x === hi) &&
    Array.from({ length: spans + 1 }, (_, i) => i).every((i) => Math.abs(knots[p + i]! - (lo + ((hi - lo) * i) / spans)) <= 1e-9 * (hi - lo));
  if (uniform && !rational) return null;
  try {
    work?.visit(knots.length + n);
  } catch (e) {
    if (e instanceof DrawingError) return null;
    throw e;
  }
  // Homogeneous control points: x·w, y·w, w.
  const h = ctrl.map((q, i) => {
    const w = rational ? weights[i]! : 1;
    return [q[0] * w, q[1] * w, w] as [number, number, number];
  });
  // The blossom of span i at ts (one parameter per level of de Boor's algorithm): with ts p - j copies of the span's
  // start and j of its end, the span's j-th Bézier control point.
  const blossom = (i: number, ts: readonly number[]): [number, number, number] => {
    const d = h.slice(i - p, i + 1).map((q) => [...q] as [number, number, number]);
    for (let r = 1; r <= p; r++) {
      const t = ts[r - 1]!;
      for (let kk = i; kk >= i - p + r; kk--) {
        const lo2 = knots[kk]!, hi2 = knots[kk + p - r + 1]!;
        const alpha = (t - lo2) / (hi2 - lo2);
        const a = d[kk - 1 - (i - p)]!, b = d[kk - (i - p)]!;
        d[kk - (i - p)] = [(1 - alpha) * a[0] + alpha * b[0], (1 - alpha) * a[1] + alpha * b[1], (1 - alpha) * a[2] + alpha * b[2]];
      }
    }
    return d[p]!;
  };
  const pieces: Piece[] = [];
  for (let i = p; i < n; i++) {
    const u0 = knots[i]!, u1 = knots[i + 1]!;
    if (!(u1 > u0)) continue;
    const bez = Array.from({ length: p + 1 }, (_, j) => blossom(i, [...Array<number>(p - j).fill(u0), ...Array<number>(j).fill(u1)]));
    const pts = bez.map((q) => [q[0] / q[2], q[1] / q[2]] as const);
    if (!pts.every((q) => Number.isFinite(q[0]) && Number.isFinite(q[1]))) return null;
    if (!rational) pieces.push({ kind: "spline", pts, control: true, degree: p });
    else if (p === 2) {
      const w = bez[1]![2] / Math.sqrt(bez[0]![2] * bez[2]![2]);
      pieces.push({ kind: "conic", a: pts[0]!, apex: pts[1]!, b: pts[2]!, rho: w / (1 + w) });
    } else {
      // A rational piece of another degree: a fit spline through points of it (de Casteljau on the homogeneous points).
      const at = (t: number): Vec2 => {
        let q = bez.map((x) => [...x]);
        while (q.length > 1) q = q.slice(1).map((b, j) => b.map((v, c) => (1 - t) * q[j]![c]! + t * v));
        return [q[0]![0]! / q[0]![2]!, q[0]![1]! / q[0]![2]!];
      };
      pieces.push({ kind: "spline", pts: Array.from({ length: 33 }, (_, j) => at(j / 32)), control: false, degree: 3 });
    }
  }
  return pieces.length ? pieces : null;
}

/** Whether a SPLINE's knots, when it has them, and its weights are a curve's. */
function validSpline(degree: number, n: number, knots: readonly number[], weights: readonly number[]): { knots: boolean; weights: boolean } {
  return {
    knots: knots.length === n + degree + 1 && knots.every((x, i) => Number.isFinite(x) && (i === 0 || x >= knots[i - 1]!)) && knots[n]! > knots[degree]!,
    weights: (weights.length === 0 || weights.length === n) && weights.every((w) => Number.isFinite(w) && w > 0),
  };
}

/** A SPLINE with more control points than a sketch spline holds and evenly spaced, unweighted knots (or none that are
 *  valid: the sketch draws it so) as control splines of at most MAX_SPLINE_POINTS points, cut at its knots: each is
 *  clamped and evenly spaced too, so they follow the curve exactly (upstream knotted_pieces' even case, #32880). Null when
 *  it is not such a spline: valid knots with broken weights, or a degree no sketch spline has. */
export function evenPieces(degree: number, ctrl: readonly Vec2[], knots: readonly number[], weights: readonly number[], work: Work | null): Piece[] | null {
  const n = ctrl.length, p = degree;
  if (!(Number.isInteger(p) && p >= 1 && p <= MAX_BEZIER_DEGREE) || n <= MAX_SPLINE_POINTS) return null;
  const valid = validSpline(p, n, knots, weights);
  if (valid.knots && !valid.weights) return null;
  work?.visit(2 * n + p + 1);
  const spans = n - p;
  const knot = (i: number) => (i <= p ? 0 : i >= n ? spans : i - p);
  // The blossom of the span that starts at knot `at` (a whole number), one parameter per level of de Boor's algorithm.
  const blossom = (at: number, ts: readonly number[]): Vec2 => {
    const i = at + p;
    const d = ctrl.slice(at, i + 1).map((q) => [q[0], q[1]] as [number, number]);
    for (let r = 1; r <= p; r++) {
      for (let j = p; j >= r; j--) {
        const lo = knot(at + j), hi = knot(at + j + p - r + 1), a = (ts[r - 1]! - lo) / (hi - lo);
        d[j] = [(1 - a) * d[j - 1]![0] + a * d[j]![0], (1 - a) * d[j - 1]![1] + a * d[j]![1]];
      }
    }
    return d[p]!;
  };
  // A piece over `m` spans has m + p control points.
  const out: Piece[] = [], most = MAX_SPLINE_POINTS - p;
  for (let from = 0; from < spans; from += most) {
    const to = Math.min(spans, from + most);
    const inside = (i: number) => Math.min(to, Math.max(from, from + i - p));
    const pts = Array.from({ length: to - from + p }, (_, i) => blossom(Math.min(to - 1, inside(i)), Array.from({ length: p }, (_, j) => inside(i + 1 + j))));
    out.push({ kind: "spline", pts, control: true, degree: p });
  }
  return out;
}

interface Block {
  readonly base: Vec2;
  readonly shapes: readonly Sourced[];
}

function project(shapes: readonly Sourced[], blocks: ReadonlyMap<string, Block>, depth: number, out: DrawingGeom[], work: Work, top: number | null): void {
  for (const { shape: s, source: own } of shapes) {
    const source = top ?? own;
    work.visit(1);
    switch (s.t) {
      case "omit":
      case "mark": break;
      case "insert": {
        const block = blocks.get(s.block);
        if (!block || depth >= MAX_BLOCK_DEPTH) break;
        const inner: DrawingGeom[] = [];
        project(block.shapes, blocks, depth + 1, inner, work, source);
        if (!inner.length) break;
        const cells = s.columns * s.rows, output = cells * inner.length;
        if (cells > MAX_DRAWING_ITEMS || output > MAX_DRAWING_ITEMS || out.length + output > MAX_DRAWING_ITEMS) fail("the drawing is too complex");
        work.visit(cells);
        const rot = (s.angleDeg * Math.PI) / 180;
        const transform = Affine.insert(s.at, block.base, s.sx, s.sy, rot);
        const perCell = inner.reduce((a, g) => a + transform.copyWork(g), 0);
        if (work.n + perCell * cells > MAX_WORK) fail("the drawing is too complex: INSERT copied payload exceeds work budget");
        for (let r = 0; r < s.rows; r++) {
          for (let c = 0; c < s.columns; c++) {
            const off = add(mul(fromAngle(rot), s.colSpacing * c), mul(perp(fromAngle(rot)), s.rowSpacing * r));
            const t = Affine.insert(add(s.at, off), block.base, s.sx, s.sy, rot);
            for (const g of inner) t.apply(g, out, work, source);
          }
        }
        break;
      }
      case "line": push(out, { kind: "line", a: s.a, b: s.b }, source); break;
      case "point": push(out, { kind: "point", p: s.p }, source); break;
      case "circle": push(out, { kind: "circle", c: s.c, r: s.r }, source); break;
      case "arc":
        push(out, { kind: "arc", c: s.c, a: add(s.c, mul(fromAngle((s.a0 * Math.PI) / 180), s.r)), b: add(s.c, mul(fromAngle((s.a1 * Math.PI) / 180), s.r)) }, source);
        break;
      case "poly": {
        const v = s.vertices;
        const count = s.closed ? v.length : Math.max(0, v.length - 1);
        work.visit(count);
        for (let i = 0; i < count; i++) {
          const a = v[i]!, b = v[(i + 1) % v.length]!;
          if (len(sub(a.at, b.at)) < 1e-12) continue;
          const g = bulgeArc(a.at, b.at, a.bulge);
          if (g) push(out, g, source);
        }
        break;
      }
      case "ellipse": {
        const major = add(s.c, s.major);
        const TAU = 2 * Math.PI;
        const sweep = remEuclid(s.t1 - s.t0, TAU);
        if (sweep < 1e-9 || TAU - sweep < 1e-9) push(out, { kind: "ellipse", c: s.c, major, minor: s.majorRadius * s.ratio }, source);
        else {
          const u = mul(sub(major, s.c), 1 / Math.max(s.majorRadius, 1e-12));
          const w = mul(perp(u), s.majorRadius * s.ratio);
          const at = (t: number) => add(add(s.c, mul(u, s.majorRadius * Math.cos(t))), mul(w, Math.sin(t)));
          const pieces = Math.min(4, Math.max(1, Math.ceil(sweep / (Math.PI / 2) - 1e-9)));
          const step = sweep / pieces, wt = Math.cos(step / 2);
          for (let j = 0; j < pieces; j++) {
            const from = s.t0 + step * j, to = s.t0 + step * (j + 1), mid = (from + to) / 2;
            const apex = add(s.c, mul(add(mul(u, s.majorRadius * Math.cos(mid)), mul(w, Math.sin(mid))), 1 / wt));
            push(out, { kind: "conic", a: at(from), apex, b: at(to), rho: wt / (1 + wt) }, source);
          }
        }
        break;
      }
      case "spline": {
        const over = s.ctrl.length > MAX_SPLINE_POINTS;
        const knotted = knottedPieces(s.degree, s.ctrl, s.knots, s.weights, work);
        if (knotted && over) work.long++;
        // Thinned, a knotted SPLINE past the cap is a control spline over its points (drawing.ts keeps every n-th).
        const thinned = knotted !== null && over && work.thin;
        const pieces = thinned ? null : (knotted ?? (over && s.fit.length < 2 && !work.thin ? evenPieces(s.degree, s.ctrl, s.knots, s.weights, work) : null));
        if (pieces && !knotted) work.long++;
        if (pieces) for (const g of pieces) push(out, g, source);
        else if (s.fit.length >= 2 && !thinned) (work.visit(s.fit.length), push(out, { kind: "spline", pts: s.fit, control: false, degree: 3 }, source));
        else if (s.ctrl.length >= 2) {
          work.visit(s.ctrl.length);
          push(out, { kind: "spline", pts: s.ctrl, control: true, degree: Math.trunc(Math.min(MAX_BEZIER_DEGREE, Math.max(1, s.degree))) }, source);
        }
        break;
      }
      case "text":
        work.visit(s.raw.length);
        push(out, { kind: "text", text: textValue(s.raw, s.mtext), at: s.at, height: s.height, angle: (s.angleDeg * Math.PI) / 180 }, source);
        break;
    }
  }
}

/** The DXF's text checked as upstream's ParsedDxf::read checks it: not too large, not a binary DXF's bytes read as text,
 *  not a DWG. */
function admit(text: string): void {
  if (text.length > MAX_DRAWING_CHARS) fail("the DXF file is too large");
  if (text.startsWith("AutoCAD Binary DXF")) fail(`a binary DXF is read from its bytes: send them in base64 as \`text\` (it then starts ${BINARY_DXF_BASE64})`);
  if (text.startsWith("AC1")) fail("this is a DWG file, not a DXF: save the drawing as ASCII DXF and insert that");
}

/** A DXF as read: its geometry in mm, y up, each piece with the index of the ENTITIES record it came from as its
 *  `source`; the entities left out, by type name, with how many of each (those at the top of the drawing, in paper space
 *  or lacking a field too, not those in a block: upstream read_dxf_counting, #34142); the note on its unit (dxfUnitNote);
 *  and how many SPLINEs a thinned reading would thin. */
export interface DxfDrawing {
  readonly geometry: DrawingGeom[];
  readonly leftOut: readonly (readonly [string, number])[];
  readonly unitNote: string | null;
  readonly longSplines: number;
}

/** The drawing a DXF holds (upstream read_dxf). `thin` leaves a SPLINE with more than MAX_SPLINE_POINTS control points one
 *  spline over its points, which the insert thins to that many, instead of cutting it into splines that follow it
 *  (upstream read_dxf_thinned, #32880). Throws DrawingError for a file it cannot read. */
export function readDxfDrawing(text: string, thin = false): DxfDrawing {
  admit(text);
  const p = dxfPairs(text);
  const k = dxfUnitsScale(p);
  const start = dxfSectionStart(p, "ENTITIES");
  if (start < 0) fail("no ENTITIES section");
  const work = new Work(thin);
  const blocks = new Map<string, Block>();
  const bs = dxfSectionStart(p, "BLOCKS");
  if (bs >= 0) {
    let current: { name: string; base: Vec2; list: DxfRecord[] } | null = null;
    for (const e of dxfSection(p, bs)) {
      if (e.kind === "BLOCK") current = { name: recordText(e, 2) ?? "", base: [(recordNumber(e, 10) ?? 0) * k, (recordNumber(e, 20) ?? 0) * k], list: [] };
      else if (e.kind === "ENDBLK") {
        if (current) blocks.set(current.name, { base: current.base, shapes: shapesOf(current.list, k, work) });
        current = null;
      } else current?.list.push(e);
    }
  }
  const shapes = shapesOf(dxfSection(p, start), k, work);
  const out: DrawingGeom[] = [];
  project(shapes, blocks, 0, out, work, null);
  const left = new Map<string, number>();
  for (const { shape } of shapes) if (shape.t === "omit") left.set(shape.kind, (left.get(shape.kind) ?? 0) + 1);
  return { geometry: out, leftOut: [...left].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)), unitNote: dxfUnitNote(p), longSplines: work.long };
}

/** Why a DXF has nothing to insert (upstream read_drawing's message). */
export const DXF_NOTHING_TO_IMPORT = "the DXF has no entities NuoCAD reads";
