// Adapted from solidcraft crates/doc/src/text_params.rs at b01cd9515700fedc2f2bc2051b472dc93859d65e (MIT OR Apache-2.0,
// taken under MIT; see NOTICE and ATTRIBUTION.md).
//
// Words expressions: the words of a text parameter or a sketch text built from parameters, quoted texts and parameter
// names joined with `+` (`Label + '-L'`). A number parameter shows its value (`'Width: ' + Width` reads `Width: 85 mm`):
// a length in millimetres, an angle in degrees (`30°`), a mass in kilograms, a plain number without a unit, up to three
// decimals without trailing zeros. `number(Width)` is the number alone (`85`), `number(Width, 2)` gives it two decimals
// (`85.00`), and `number()` also takes a number expression (`'STRIP-' + number(k, 0)`, `number(max(a, 2 mm) / (1 mm), 0)`).
// A text parameter typed as a words expression that reads a parameter and quotes a text or shows a number (isBuilt) keeps
// the expression and reads what it comes to now. The error messages are upstream's, word for word.
//
// Where NuoCAD differs from upstream:
// - Only the words themselves are ported, not the Document's storage of text parameters (set_text_param,
//   remove_text_param, builds_text's namespace check). The recursion through built text parameters, with its
//   MAX_BUILT_READS and the circle naming, is the caller's: evaluateWords asks `lookupText` for a text parameter's words,
//   and a lookup that evaluates a built one calls evaluateWords again.
// - The lookups say "no parameter of that name" with undefined, where upstream asks the document's maps. A name the
//   number lookup answers with an error is a parameter without a value (upstream: "`n` has no value").
// - showNumber takes the design's length unit as an argument, `mm` unless given: a NuoCAD design is always in millimetres.
//   An angle is already in degrees (NuoCAD's values never hold radians).
// - Numbers are written as Rust's `{:.N}` writes them: a tie rounds to the even digit (JavaScript's toFixed rounds it up).

import { CONSTANTS, evaluate, isAlphabetic, isAlphanumeric, isWhitespace, kindOf, parameterPath, references, renameReferences, rustFixed, rustTrim, UNITS, utf8Length, valueInUnit, type Value } from "./expr.js";

/** The unit that marks a text parameter where parameters are listed, added or imported. */
export const TEXT_UNIT = "text";

/** Longest text a text parameter holds, and longest words expression (UTF-8 bytes). */
export const MAX_TEXT_LEN = 4096;

/** Most decimals `number(name, decimals)` takes. */
const MAX_DECIMALS = 8;

/** The function that shows a number parameter's value without its unit. */
const NUMBER = "number";

export type Words = { readonly ok: true; readonly text: string } | { readonly ok: false; readonly error: string };

/** How the words show a number parameter: as named (its value and unit, up to three decimals), or in `number(...)` (the
 *  number alone, with these decimals or up to three when null). */
export type Show = { readonly kind: "named" } | { readonly kind: "number"; readonly decimals: number | null };

export const SHOW_NAMED: Show = { kind: "named" };

/** Is `unit` the text unit, ignoring ASCII case and surrounding whitespace? */
export function isTextUnit(unit: string): boolean {
  return rustTrim(unit).replace(/[A-Z]/g, (c) => c.toLowerCase()) === TEXT_UNIT;
}

/** A text as typed for a text parameter: inside matching quotes, what they hold (a quote doubled inside stands for one);
 *  else the text itself, without surrounding spaces. */
export function unquote(s: string): string {
  const t = rustTrim(s);
  for (const q of ["'", '"']) {
    if (utf8Length(t) >= 2 && t.startsWith(q) && t.endsWith(q)) {
      const inner = t.slice(1, -1);
      const doubled = q + q;
      // Only a text whose inner quotes all come in pairs is one quoted text.
      if (inner.replaceAll(doubled, "").includes(q)) break;
      return inner.replaceAll(doubled, q);
    }
  }
  return t;
}

/** A text parameter's text as a parameters export writes it: a text as typed that an import would read as something
 *  else, as one quoted text with its quotes doubled, so the import gives back the same text. That is a text that reads
 *  like one built from parameters (`"A" + k`), which the import would build, and a text with a space at an end or in
 *  quotes itself (`"A"`), which the import would take off (unquote). Anything else as it is. The quote is the one the
 *  text holds fewer of, so the export is never longer than needed. */
export function exported(text: string, built: boolean): string {
  if (built || (!isBuilt(text) && unquote(text) === text)) return text;
  const count = (q: string): number => text.split(q).length - 1;
  const q = count('"') < count("'") ? '"' : "'";
  return q + text.replaceAll(q, q + q) + q;
}

type Term =
  | { readonly t: "text"; readonly text: string }
  | { readonly t: "name"; readonly name: string }
  /** `number(name)` or `number(name, decimals)`, with the name's range. */
  | { readonly t: "number"; readonly name: string; readonly at: readonly [number, number]; readonly decimals: number | null }
  /** `number(expression, decimals)`: a number expression, with the expression's range. */
  | { readonly t: "numberExpr"; readonly expr: string; readonly at: readonly [number, number]; readonly decimals: number | null };

/** A words expression's error, thrown inside and returned as text at the edge. */
class WordsError extends Error {}

function fail(message: string): never {
  throw new WordsError(message);
}

function guard(f: () => string): Words {
  try {
    return { ok: true, text: f() };
  } catch (e) {
    if (e instanceof WordsError) return { ok: false, error: e.message };
    throw e;
  }
}

/** The characters of `s` with their offsets. */
type Chars = readonly (readonly [offset: number, c: string])[];

function charsOf(s: string): Chars {
  const out: [number, string][] = [];
  let at = 0;
  for (const c of s) {
    out.push([at, c]);
    at += c.length;
  }
  return out;
}

const JOIN = "a text expression joins quoted texts and text parameters with +";

/** The terms of a words expression with their ranges: quoted texts (single or double quotes, a quote doubled inside
 *  stands for one) and parameter names, joined by `+`. */
function terms(s: string): [Term, number, number][] {
  if (utf8Length(s) > MAX_TEXT_LEN) fail("text expression too long");
  const cs = charsOf(s);
  const at = (i: number): number => cs[i]?.[0] ?? s.length;
  const out: [Term, number, number][] = [];
  let i = 0;
  let wantTerm = true;
  while (i < cs.length) {
    const c = cs[i]?.[1] ?? "";
    if (isWhitespace(c)) {
      i += 1;
    } else if (!wantTerm) {
      if (c !== "+") fail(`unexpected \`${c}\`: ${JOIN}`);
      wantTerm = true;
      i += 1;
    } else if (c === "'" || c === '"') {
      const start = i;
      let text = "";
      i += 1;
      for (;;) {
        const d = cs[i]?.[1];
        if (d === undefined) fail(`a text in quotes (${c}) is not closed`);
        if (d === c && cs[i + 1]?.[1] === c) {
          text += c;
          i += 2;
        } else if (d === c) {
          i += 1;
          break;
        } else {
          text += d;
          i += 1;
        }
      }
      out.push([{ t: "text", text }, at(start), at(i)]);
      wantTerm = false;
    } else if (isAlphabetic(c) || c === "_") {
      const start = i;
      i = wordEnd(cs, i);
      const word = s.slice(at(start), at(i));
      if (!parameterPath(word)) fail(`invalid text parameter path \`${word}\``);
      const open = skipBlanks(cs, i);
      if (word === NUMBER && cs[open]?.[1] === "(") {
        const [term, end] = numberCall(s, cs, open + 1);
        i = end;
        out.push([term, at(start), at(i)]);
      } else {
        out.push([{ t: "name", name: word }, at(start), at(i)]);
      }
      wantTerm = false;
    } else {
      fail(`unexpected \`${c}\`: ${JOIN}`);
    }
  }
  if (wantTerm) fail(out.length === 0 ? "the text expression is empty" : "the text expression ends with +");
  return out;
}

function tryTerms(s: string): [Term, number, number][] | null {
  try {
    return terms(s);
  } catch (e) {
    if (e instanceof WordsError) return null;
    throw e;
  }
}

function wordEnd(cs: Chars, from: number): number {
  let i = from;
  for (let c = cs[i]?.[1]; c !== undefined && (isAlphanumeric(c) || c === "_" || c === "."); c = cs[i]?.[1]) i += 1;
  return i;
}

function skipBlanks(cs: Chars, from: number): number {
  let i = from;
  while (isWhitespace(cs[i]?.[1])) i += 1;
  return i;
}

function isAsciiDigit(c: string | undefined): boolean {
  return c !== undefined && c >= "0" && c <= "9";
}

/** `number(` has been read up to `from`: a number parameter or number expression and, if wanted, its decimals, then `)`;
 *  the term and where it ends. */
function numberCall(s: string, cs: Chars, from: number): [Term, number] {
  const at = (i: number): number => cs[i]?.[0] ?? s.length;
  const usage = (): never => fail("number() takes a number parameter or expression and, if wanted, its decimals: number(Width, 2)");
  // The argument runs to the first comma or closing bracket outside any brackets.
  let depth = 0;
  let end = from;
  for (let c = cs[end]?.[1]; c !== undefined; c = cs[end]?.[1]) {
    if (c === "(") depth += 1;
    else if (c === ")" && depth === 0) break;
    else if (c === ")") depth -= 1;
    else if (c === "," && depth === 0) break;
    else if (c === "'" || c === '"') {
      // An inch or foot mark is a unit only straight after a number (`1"`, `2.5'`), as in the numeric lexer; any other
      // quote starts a text, which number() does not take.
      const before = cs[end - 1]?.[1];
      if (!(end > from && (isAsciiDigit(before) || before === "."))) usage();
    }
    end += 1;
  }
  const first = skipBlanks(cs, from);
  let last = end;
  while (last > first && isWhitespace(cs[last - 1]?.[1])) last -= 1;
  if (first >= last) usage();
  const arg = s.slice(at(first), at(last));
  let i = end;
  let decimals: number | null = null;
  if (cs[i]?.[1] === ",") {
    const digitsFrom = skipBlanks(cs, i + 1);
    let to = digitsFrom;
    while (isAsciiDigit(cs[to]?.[1])) to += 1;
    const digits = s.slice(at(digitsFrom), at(to));
    // Upstream reads the decimals as a u8: none, or more than 255, is the usage error.
    if (digits === "" || Number(digits) > 255) usage();
    const n = Number(digits);
    if (n > MAX_DECIMALS) fail(`number() shows at most ${MAX_DECIMALS} decimals`);
    decimals = n;
    i = skipBlanks(cs, to);
  }
  if (cs[i]?.[1] !== ")") usage();
  const bare = !CONSTANTS.includes(arg) && parameterPath(arg);
  const range = [at(first), at(last)] as const;
  const term: Term = bare ? { t: "number", name: arg, at: range, decimals } : { t: "numberExpr", expr: arg, at: range, decimals };
  return [term, i + 1];
}

/** Whether `s` is a words expression at all: quoted texts, names and `number(…)` joined with `+`. */
export function isWordsExpression(s: string): boolean {
  return tryTerms(s) !== null;
}

/** Whether a text parameter's input is a words expression built from parameters rather than a text as typed: it reads a
 *  parameter, and it quotes a text or shows a number with `number()` (`'STRIP-' + k`, `'STRIP-' + number(k, 0)`,
 *  `Label + '-L'`, `number(k)`). A bare name (`Label`), one quoted text and anything that is not a words expression
 *  (`STRIP-4`) stay texts as typed. */
export function isBuilt(s: string): boolean {
  const ts = tryTerms(rustTrim(s));
  if (ts === null) return false;
  const reads = ts.some(([t]) => t.t !== "text");
  const marked = ts.some(([t]) => t.t === "text" || t.t === "number" || t.t === "numberExpr");
  return reads && marked;
}

/** Units per millimetre and the unit's name, for a length unit of UNITS; any other name is millimetres. */
function unitScale(units: string): [scale: number, name: string] {
  const c = units === "\u03bcm" ? "\u00b5m" : units;
  const row = UNITS.find(([name, kind]) => name === c && kind === "length");
  return row ? [1 / row[2], row[0]] : [1, "mm"];
}

/** A number parameter's value as the words show it: lengths in the design's length unit (`units`, mm unless given),
 *  angles in degrees, masses in kilograms, and plain numbers without a unit. */
export function showNumber(v: Value, show: Show, units = "mm"): Words {
  return guard(() => showNumberOrFail(v, show, units));
}

function showNumberOrFail(v: Value, show: Show, units: string): string {
  let value: number;
  let unit: string;
  switch (kindOf(v)) {
    case "unitless":
      [value, unit] = [v.value, ""];
      break;
    case "length": {
      const [scale, name] = unitScale(units);
      [value, unit] = [v.value * scale, name];
      break;
    }
    case "angle":
      [value, unit] = [v.value, "°"];
      break;
    case "mass":
      [value, unit] = [valueInUnit(v, "kg"), "kg"];
      break;
    default:
      fail("a text shows lengths, angles, masses and plain numbers only");
  }
  if (!Number.isFinite(value) || Math.abs(value) > 1e12) fail("the number is out of range for a text");
  let digits: string;
  if (show.kind === "number" && show.decimals !== null) {
    // A small negative rounds to zero: no minus sign, as the other readings show it.
    digits = rustFixed(value, show.decimals).replace(/^-(?=[0.]+$)/, "");
  } else {
    const t = rustFixed(value, 3).replace(/0+$/, "").replace(/\.+$/, "");
    digits = t === "-0" ? "0" : t;
  }
  if (show.kind === "number" || unit === "") return digits;
  return unit === "°" ? `${digits}°` : `${digits} ${unit}`;
}

/** The parameters a words expression names, each once (none when it does not parse). */
export function wordsReferences(s: string): string[] {
  const out: string[] = [];
  for (const [t] of tryTerms(s) ?? []) {
    const names = t.t === "name" || t.t === "number" ? [t.name] : t.t === "numberExpr" ? references(t.expr) : [];
    for (const n of names) if (!out.includes(n)) out.push(n);
  }
  return out;
}

/** The words expression with every reference to `oldName` renamed to `newName` (quoted texts kept). */
export function renameWordsReference(s: string, oldName: string, newName: string): string {
  return renameWordsReferences(s, (name) => (name === oldName ? newName : null));
}

/** The words expression with every reference renamed at once to what `lookup` gives for it (null: kept). */
export function renameWordsReferences(s: string, lookup: (name: string) => string | null): string {
  const ts = tryTerms(s);
  if (ts === null) return s;
  let out = "";
  let last = 0;
  for (const [t, a, b] of ts) {
    let range: readonly [number, number];
    let renamed: string | null;
    if (t.t === "name") [range, renamed] = [[a, b], lookup(t.name)];
    else if (t.t === "number") [range, renamed] = [t.at, lookup(t.name)];
    else if (t.t === "numberExpr") [range, renamed] = [t.at, renameReferences(t.expr, lookup)];
    else continue;
    if (renamed === null) continue;
    out += s.slice(last, range[0]) + renamed;
    last = range[1];
  }
  return out + s.slice(last);
}

/** The words an expression comes to: each name's words from `lookup` (as named, or inside `number()`), and what `numbers`
 *  makes of a number expression inside `number()`. Upstream's `eval_with_numbers`; `numbers` omitted is its `eval`. */
export function evaluateWordsWith(
  s: string,
  lookup: (name: string, show: Show) => Words,
  numbers: (expr: string, show: Show) => Words = () => ({ ok: false, error: "number() takes a number parameter here" }),
): Words {
  return guard(() => {
    let out = "";
    const take = (w: Words): string => (w.ok ? w.text : fail(w.error));
    for (const [t] of terms(s)) {
      if (t.t === "text") out += t.text;
      else if (t.t === "name") out += take(lookup(t.name, SHOW_NAMED));
      else if (t.t === "number") out += take(lookup(t.name, { kind: "number", decimals: t.decimals }));
      else out += take(numbers(t.expr, { kind: "number", decimals: t.decimals }));
      if (utf8Length(out) > MAX_TEXT_LEN) fail("the text is too long");
    }
    return out;
  });
}

/** What a lookup of a text parameter gives: its words (a built one's already worked out), an error, or undefined for a
 *  name that is no text parameter. */
export type TextLookup = (name: string) => string | { readonly error: string } | undefined;

/** What a lookup of a number parameter gives: its value, an error (a parameter without a value), or undefined for a name
 *  that is no number parameter. */
export type NumberLookup = (name: string) => Value | { readonly error: string } | undefined;

/** The words a words expression comes to in a design: text parameters from `lookupText`, number parameters from
 *  `lookupNumber`, lengths shown in `units` (mm unless given). */
export function evaluateWords(s: string, lookupText: TextLookup, lookupNumber: NumberLookup, units = "mm"): Words {
  // Inside number(): a number expression, which reads number parameters only.
  const numbers = (expr: string, show: Show): Words => {
    const r = evaluate(expr, (n) => {
      const v = lookupNumber(n);
      if (v !== undefined && !("error" in v)) return v;
      const t = lookupText(n);
      if (typeof t === "string" || (t !== undefined && v === undefined)) return { error: `\`${n}\` is a text parameter: number() takes a number` };
      return { error: `unknown parameter \`${n}\`` };
    });
    if (!r.ok) return { ok: false, error: `number(${expr}): ${r.error}` };
    return showNumber(r.value, show, units);
  };
  // A name, as named or inside number(). Text and number parameters have names of their own, so the number lookup is
  // asked first: it is cheap, and a text lookup may work out a built text. A name that is neither is unknown; one the
  // number lookup answers with an error and the text lookup does not know is a number parameter without a value.
  const lookup = (n: string, show: Show): Words => {
    const v = lookupNumber(n);
    if (v !== undefined && !("error" in v)) {
      const w = showNumber(v, show, units);
      return w.ok ? w : { ok: false, error: `\`${n}\`: ${w.error}` };
    }
    const t = lookupText(n);
    const textError = (): Words => ({ ok: false, error: `\`${n}\` is a text parameter: number() takes a number parameter` });
    if (typeof t === "string") return show.kind === "named" ? { ok: true, text: t } : textError();
    if (t !== undefined && v === undefined) return show.kind === "named" ? { ok: false, error: t.error } : textError();
    if (v !== undefined) return { ok: false, error: `\`${n}\` has no value` };
    return { ok: false, error: `unknown parameter \`${n}\`` };
  };
  return evaluateWordsWith(s, lookup, numbers);
}
