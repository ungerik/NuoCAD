// Text in a sketch: the outlines of letters as lines and curves, which close into profiles to extrude, engrave or split by;
// a letter's counters (the holes of A, B, 8) are loops inside its outline, which profile detection makes holes. Ported from
// solidcraft at ca999a7d371d45aae4e5380d6d927442a1d949fd (MIT OR Apache-2.0, taken under MIT; see NOTICE and
// ATTRIBUTION.md): crates/sketch/src/text.rs (clean_text, TextAlign, TextVerticalAlign, TextStyle, TextMetrics, layout).
//
// As there, a text is a link of the sketch (link.ts): its points are fixed, it changes as a whole with the step that made
// it, and sketch.break_link turns it into ordinary curves. Not ported: fonts other than the built-in one, bold, a baseline
// along a curve, and scripts whose letters join or run from the right, which are refused.

import type { Vec2 } from "../kernel/types.js";
import { builtInFont, type Font, type GlyphLoop } from "./font.js";
import { fresh, MAX_ENTITIES, MODEL_RANGE_MM, type SketchCurve, type SketchLink, type SketchModel, type SketchPoint } from "./model.js";
import { cosSin } from "./pattern.js";

/** Most characters in one text. */
export const MAX_TEXT_CHARS = 1000;
export const TEXT_ALIGNS = ["left", "center", "right"] as const;
export const TEXT_VERTICAL_ALIGNS = ["baseline", "top", "middle", "bottom"] as const;
/** The height of its capitals a text has when none is given, in mm. */
export const DEFAULT_TEXT_HEIGHT = 5;
/** Tallest text, in mm, and the bounds of the space between its letters (mm) and of its lines (times the font's own). */
export const MAX_TEXT_HEIGHT = 1e5;
export const MAX_LETTER_SPACING = 1e5;
export const LINE_SPACING = { min: 0.05, max: 100 } as const;
/** How far a slanted letter leans. */
const LEAN = 0.21255656167002213; // tan 12°

/** What a text says and how it is set, every expression worked out: what its link keeps. */
export interface SketchText {
  readonly text: string;
  readonly at: Vec2;
  /** The height of its capitals, in mm. */
  readonly height: number;
  /** In degrees. */
  readonly angle: number;
  readonly align: (typeof TEXT_ALIGNS)[number];
  readonly vertical_align: (typeof TEXT_VERTICAL_ALIGNS)[number];
  readonly letter_spacing: number;
  readonly line_spacing: number;
  readonly italic: boolean;
}

/** The words of a text as a sketch keeps them: every line break as people and programs write it is the one `\n`, and the
 *  characters that print nothing but that no font has a glyph for are left out. */
export function cleanText(text: string): string {
  return text.replace(/\r\n?|[\u0085\v\f\u2028\u2029]/g, "\n").replace(/[\ufeff\u2060\ufe00-\ufe0f]/g, "");
}

/** Letters that join, stack or run from the right, which take more than one glyph after another: Hebrew to Syriac and
 *  their neighbours, the scripts of South and Southeast Asia, and their forms further on. */
const SHAPED = /[\u0590-\u08ff\u0900-\u109f\u1780-\u17ff\u1a20-\u1aaf\u1b00-\u1cff\ua800-\uabff\ufb1d-\ufdff\ufe70-\ufefc\u{10800}-\u{11fff}\u{1e800}-\u{1efff}]/u;

/** The first character of `text` that cannot be set here, or null. */
export const shapedCharacter = (text: string): string | null => SHAPED.exec(text)?.[0] ?? null;

/** Where a text's outlines lie: each loop's pieces end to end, in sketch coordinates. */
export interface TextLayout {
  readonly loops: readonly (readonly { readonly to: Vec2; readonly control?: Vec2 }[])[];
  /** The width of each of its lines, in mm, from its first letter's origin to where the pen stands after the last. */
  readonly widths: readonly number[];
  /** The characters the font has no glyph for, each once: they are drawn as `?`. */
  readonly missing: readonly string[];
}

export function layText(t: SketchText, font: Font = builtInFont()): TextLayout {
  const k = t.height / font.capital, lines = t.text.split("\n"), pitch = font.pitch * k * t.line_spacing, below = (lines.length - 1) * pitch;
  const lift = { baseline: 0, top: -t.height, middle: (below - t.height) / 2, bottom: below + font.descent * k }[t.vertical_align];
  const [cos, sin] = cosSin((t.angle * Math.PI) / 180), lean = t.italic ? LEAN : 0;
  const loops: TextLayout["loops"][number][] = [], widths: number[] = [], missing = new Set<string>();
  lines.forEach((line, row) => {
    const set: { readonly glyph: number; readonly x: number }[] = [];
    let pen = 0;
    for (const c of line) {
      const own = font.glyph(c), glyph = own ?? font.glyph("?");
      if (own === null) missing.add(c);
      if (glyph === null) continue;
      set.push({ glyph, x: pen });
      pen += font.advance(glyph) * k + t.letter_spacing;
    }
    const width = set.length ? pen - t.letter_spacing : 0, start = { left: 0, center: -width / 2, right: -width }[t.align], base = lift - row * pitch;
    widths.push(width);
    for (const { glyph, x } of set) {
      const put = ([gx, gy]: readonly [number, number]): Vec2 => {
        const u = start + x + (gx + gy * lean) * k, v = base + gy * k;
        return [t.at[0] + u * cos - v * sin, t.at[1] + u * sin + v * cos];
      };
      for (const loop of font.outline(glyph) as readonly GlyphLoop[]) loops.push(loop.map((s) => ({ to: put(s.to), ...(s.control ? { control: put(s.control) } : {}) })));
    }
  });
  return { loops, widths, missing: [...missing] };
}

export interface TextMade {
  readonly link: string;
  readonly curves: readonly string[];
  readonly widths: readonly number[];
  readonly missing: readonly string[];
}

/** Draws a text as a link of the sketch: its curves under fresh ids, its points fixed. */
export function addText(m: SketchModel, t: SketchText): TextMade {
  let link = fresh(m, "j");
  while ((m.links ?? []).some((l) => l.id === link)) link = fresh(m, "j");
  const laid = layText(t);
  m.links = [...(m.links ?? []), { id: link, kind: "text", source: t, ref: 0 }];
  const curves = draw(m, link, laid, { point: () => fresh(m, "p"), line: () => fresh(m, "l"), spline: () => fresh(m, "s") });
  return { link, curves, widths: laid.widths, missing: laid.missing };
}

/**
 * A recorded text set again from its step's values as they are now: each line and curve keeps the id the record has for it,
 * counted from the first letter on, those of letters that are gone go, and those of letters that are new are named after
 * the link, so that the next replay names them alike.
 */
export function placeText(m: SketchModel, link: string, t: SketchText): void {
  const own = { p: m.points.filter((q) => q.link === link).map((q) => q.id), l: m.curves.filter((c) => c.link === link && c.type === "line").map((c) => c.id), s: m.curves.filter((c) => c.link === link && c.type === "spline").map((c) => c.id) };
  m.points = m.points.filter((q) => q.link !== link);
  m.curves = m.curves.filter((c) => c.link !== link);
  m.links = (m.links ?? []).map((l): SketchLink => (l.id === link ? { ...l, source: t } : l));
  const next = { p: 0, l: 0, s: 0 }, name = (kind: "p" | "l" | "s") => () => own[kind][next[kind]++] ?? `${link}.${kind}${next[kind]}`;
  draw(m, link, layText(t), { point: name("p"), line: name("l"), spline: name("s") });
}

function draw(m: SketchModel, link: string, laid: TextLayout, id: { readonly point: () => string; readonly line: () => string; readonly spline: () => string }): string[] {
  const size = laid.loops.reduce((n, loop) => n + loop.reduce((k, s) => k + (s.control ? 3 : 2), 0), 0);
  if (!size) throw new RangeError("the text draws nothing: give it a letter, a digit or a sign");
  if (m.points.length + m.curves.length + m.constraints.length + size > MAX_ENTITIES) throw new RangeError(`the text is too long for this sketch, which holds at most ${MAX_ENTITIES} entities: split it over sketches`);
  const points: SketchPoint[] = [], curves: SketchCurve[] = [];
  const point = (pos: Vec2): string => {
    if (!pos.every((x) => Number.isFinite(x) && Math.abs(x) <= MODEL_RANGE_MM)) throw new RangeError(`the text reaches past ${MODEL_RANGE_MM} mm from the sketch's origin`);
    const q: SketchPoint = { id: id.point(), pos, fixed: true, link };
    points.push(q);
    return q.id;
  };
  for (const loop of laid.loops) {
    const first = point(loop.at(-1)!.to);
    let from = first;
    loop.forEach((s, i) => {
      const control = s.control ? point(s.control) : undefined, to = i === loop.length - 1 ? first : point(s.to);
      curves.push(control === undefined
        ? { id: id.line(), type: "line", start: from, end: to, construction: false, link }
        : { id: id.spline(), type: "spline", points: [from, control, to], control: true, degree: 2, periodic: false, construction: false, link });
      from = to;
    });
  }
  m.points.push(...points);
  m.curves.push(...curves);
  return curves.map((c) => c.id);
}
