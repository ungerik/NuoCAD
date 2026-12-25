// Adapted from solidcraft crates/doc/src/expr.rs (and `cycles` and `Document::param_name_problem` of
// crates/doc/src/params.rs and document.rs) at b01cd9515700fedc2f2bc2051b472dc93859d65e (MIT OR Apache-2.0, taken under
// MIT; see NOTICE and ATTRIBUTION.md).
//
// Parameter expressions: `2 * width + 5 mm`, `angle / 2`, `sqrt(a^2 + b^2)`, `atan2(h; w)`. A value carries a simple
// dimension, the powers of length, angle and mass (a volume is a length³ and an area a length²). Lengths are
// millimetres, angles degrees and masses grams. A unit-less number added to a dimensioned value takes that value's unit:
// the parameter's own unit when it has one (`width + 5` adds 5 in for an inch parameter, `load + 1` 1 kg for a kilogram
// one), else its kind's default unit: millimetres, degrees, kilograms, mm³ and mm². A unit-less final result takes the
// expected unit (`2` for an inch parameter is 2 in). Trigonometric functions take an angle; a unit-less argument is read
// as degrees. evaluateParams works out a design's parameters in dependency order and names a loop with its path
// (`circular reference: a → b → a`). The error messages are upstream's, word for word: an agent reads them.
//
// Where NuoCAD differs from upstream:
// - Angles are degrees, inside the evaluator too, never radians (porting guide §5): a Value of kind angle holds degrees,
//   UNITS gives `deg` the size 1 and `rad` 180/π, and a value with an angle power holds degrees to that power. Only the
//   trigonometric functions work in radians, converting with upstream's own factor (π/180, as f64::to_radians), so an
//   angle typed in degrees gives upstream's result to the bit; a quarter turn is judged on degrees / 90. An angle typed in
//   radians (`1 rad`) may differ from upstream in the last bit or so.
// - No kept answers (upstream caches `references`, `eval_params` and constant parameters per thread): every call works
//   its answer out afresh. The answers are the same.
// - Left out: point coordinates beyond the refusal (`p1.x` is refused as upstream refuses it outside a sketch point's
//   expression, unless the caller passes `members`), `point_members`, `share_formula`, `rename_word` (a format step for
//   older designs NuoCAD never had), and the helpers for designs in other length units (`reads_bare_length`,
//   `with_unit_on_added_numbers`, `length_unit_or_mm`, `unit_for_design`): a NuoCAD design is always in millimetres, so
//   upstream's `doc_len` is 1.
// - evaluateParams takes the values of names the parameters don't define (driven dimensions) from a lookup asked when a
//   parameter reads one, rather than from maps given up front; a definition wins over a name the lookup also knows.
// - Text is measured in UTF-8 bytes where upstream's limits are (4096 for an expression, 64 for a name), and the Unicode
//   classes are Rust's (char::is_whitespace, is_alphabetic, is_alphanumeric), so the same text is accepted or refused.

/** What an expression must evaluate to. */
export type Kind = "length" | "angle" | "unitless" | "mass" | "volume" | "area";

/** Every kind there is. */
export const KINDS: readonly Kind[] = ["length", "angle", "unitless", "mass", "volume", "area"];

/** A value's powers of length, angle and mass, in that order (`[-3, 0, 1]` is a density). */
export type Dims = readonly [length: number, angle: number, mass: number];

/** A dimensioned value: millimetres, degrees and grams to the powers of `dims`. */
export interface Value {
  readonly value: number;
  readonly dims: Dims;
}

/** What a lookup of a parameter's name gives: its value, or why it has none. */
export type Lookup = (name: string) => Value | { readonly error: string };

/** The coordinate of a point a name with dots reads (`p1.x`): the point's name and `x` or `y`. */
export type Members = (point: string, member: string) => Value | { readonly error: string };

export type Result<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: string };

const MAX_LEN = 4096;
const MAX_DEPTH = 64;
const MAX_ARGS = 64;

/** Degrees per radian and radians per degree, as Rust's f64::to_degrees and to_radians compute them. */
const DEG_PER_RAD = 180 / Math.PI;
const RAD_PER_DEG = Math.PI / 180;
const EPSILON = Number.EPSILON;

/** Units a parameter or an expression may use: name, kind and size (mm, degrees, grams, mm³ or mm²). A unit's name can't
 *  be a parameter's. Left out on purpose, as upstream: `l`, `L` and `t` (common names of a length or a thickness), powers
 *  in ASCII such as `m3` (an M3 screw; `cm^3` works) and `oz` (a mass or a volume?). */
export const UNITS: readonly (readonly [name: string, kind: Kind, size: number])[] = [
  ["mm", "length", 1],
  ["cm", "length", 10],
  ["m", "length", 1000],
  ["um", "length", 0.001],
  ["µm", "length", 0.001],
  ["in", "length", 25.4],
  ["inch", "length", 25.4],
  ["ft", "length", 304.8],
  ["yd", "length", 914.4],
  ["km", "length", 1_000_000],
  ["mil", "length", 0.0254],
  ["nm", "length", 1e-6],
  ["deg", "angle", 1],
  ["rad", "angle", DEG_PER_RAD],
  ["g", "mass", 1],
  ["kg", "mass", 1000],
  ["lb", "mass", 453.592_37],
  ["ml", "volume", 1000],
  ["mm³", "volume", 1],
  ["cm³", "volume", 1000],
  ["m³", "volume", 1e9],
  ["in³", "volume", 16_387.064],
  ["ft³", "volume", 28_316_846.592],
  ["mm²", "area", 1],
  ["cm²", "area", 100],
  ["m²", "area", 1e6],
  ["in²", "area", 645.16],
  ["ft²", "area", 92_903.04],
];

/** Functions an expression may call (name, signature), for autocomplete and help. */
export const FUNCTIONS: readonly (readonly [name: string, signature: string])[] = [
  ["sin", "sin(angle)"],
  ["cos", "cos(angle)"],
  ["tan", "tan(angle)"],
  ["asin", "asin(x) → angle"],
  ["acos", "acos(x) → angle"],
  ["atan", "atan(x) → angle"],
  ["atan2", "atan2(y, x) → angle"],
  ["sqrt", "sqrt(x)"],
  ["abs", "abs(x)"],
  ["min", "min(a, b, …)"],
  ["max", "max(a, b, …)"],
  ["floor", "floor(x)"],
  ["ceil", "ceil(x)"],
  ["round", "round(x)"],
  ["if", "if(condition, then, else): `then` when the condition is not 0 (both branches are evaluated)"],
  ["lt", "lt(a, b): 1 when a < b, else 0 (same units)"],
  ["le", "le(a, b): 1 when a <= b, else 0"],
  ["gt", "gt(a, b): 1 when a > b, else 0"],
  ["ge", "ge(a, b): 1 when a >= b, else 0"],
  ["eq", "eq(a, b): 1 when a equals b (relative tolerance 1e-9), else 0"],
  ["ne", "ne(a, b): 1 when a differs from b, else 0"],
  ["exp", "exp(x)"],
  ["sinh", "sinh(x)"],
  ["cosh", "cosh(x)"],
  ["tanh", "tanh(x)"],
  ["asinh", "asinh(x)"],
  ["acosh", "acosh(x), x ≥ 1"],
  ["atanh", "atanh(x), −1 < x < 1"],
  ["ln", "ln(x)"],
  ["log", "log(x) (base 10)"],
  ["log10", "log10(x)"],
  ["sign", "sign(x)"],
  ["hypot", "hypot(a, b)"],
  ["pow", "pow(x, n)"],
  ["trunc", "trunc(x)"],
  ["mod", "mod(a, b)"],
];

/** Constants an expression may use. */
export const CONSTANTS: readonly string[] = ["pi", "PI"];

// ---- Rust's text rules ----------------------------------------------------------------------------------------------

/** Rust's char::is_whitespace (the White_Space property): JavaScript's \s also takes U+FEFF and leaves out U+0085. */
const WHITESPACE = /^[\t\n\v\f\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]$/u;
const ALPHABETIC = /^\p{Alphabetic}$/u;
const ALPHANUMERIC = /^[\p{Alphabetic}\p{N}]$/u;

export function isWhitespace(c: string | undefined): boolean {
  return c !== undefined && WHITESPACE.test(c);
}
export function isAlphabetic(c: string | undefined): boolean {
  return c !== undefined && ALPHABETIC.test(c);
}
export function isAlphanumeric(c: string | undefined): boolean {
  return c !== undefined && ALPHANUMERIC.test(c);
}
function isAsciiDigit(c: string | undefined): boolean {
  return c !== undefined && c >= "0" && c <= "9";
}

/** Rust's str::trim, str::trim_start and str::trim_end: White_Space at the ends. */
export function rustTrim(s: string): string {
  return rustTrimEnd(rustTrimStart(s));
}
function rustTrimStart(s: string): string {
  let i = 0;
  for (const c of s) {
    if (!isWhitespace(c)) break;
    i += c.length;
  }
  return s.slice(i);
}
function rustTrimEnd(s: string): string {
  const cs = [...s];
  while (cs.length > 0 && isWhitespace(cs[cs.length - 1])) cs.pop();
  return cs.join("");
}

/** A text's length in UTF-8 bytes, which upstream's limits count. */
export function utf8Length(s: string): number {
  let n = 0;
  for (const c of s) {
    const cp = c.codePointAt(0) ?? 0;
    n += cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
  }
  return n;
}

/** Rust's f64::round: half away from zero (Math.round takes a half up). */
function rustRound(x: number): number {
  const r = Math.round(Math.abs(x));
  return x < 0 || Object.is(x, -0) ? -r : r;
}

/** Rust's f64::powf for the cases where JavaScript's Math.pow differs (C99: 1 to any power is 1, so is -1 to ±∞). */
function powf(x: number, y: number): number {
  if (x === 1) return 1;
  if (x === -1 && !Number.isFinite(y)) return 1;
  return Math.pow(x, y);
}

/** Rust's f64::rem_euclid. */
function remEuclid(x: number, y: number): number {
  const r = x % y;
  return r < 0 ? r + Math.abs(y) : r;
}

/** A number as Rust's `{}` writes it: the shortest form that reads back, never in an exponent. */
export function rustDisplay(x: number): string {
  if (Number.isNaN(x)) return "NaN";
  if (!Number.isFinite(x)) return x > 0 ? "inf" : "-inf";
  if (Object.is(x, -0)) return "-0";
  const s = String(x);
  const e = s.indexOf("e");
  if (e < 0) return s;
  const sign = s.startsWith("-") ? "-" : "";
  const mantissa = s.slice(sign.length, e).replace(".", "");
  const point = (s.slice(sign.length, e).indexOf(".") + 1 || e - sign.length + 1) - 1;
  const at = point + Number(s.slice(e + 1));
  if (at <= 0) return `${sign}0.${"0".repeat(-at)}${mantissa}`;
  if (at >= mantissa.length) return sign + mantissa + "0".repeat(at - mantissa.length);
  return `${sign}${mantissa.slice(0, at)}.${mantissa.slice(at)}`;
}

/** The significant digits of `x`'s exact binary value, when it has at most 100 of them (else null). */
function exactDigits(x: number): string | null {
  const t = Math.abs(x).toPrecision(100);
  const digits = t.split("e")[0]?.replace(".", "") ?? "";
  const end = digits.replace(/0+$/, "");
  // A double's exact expansion never runs to 100 digits and stops there, so trailing zeros mean it ended.
  return end.length < 100 ? end.replace(/^0+/, "") : null;
}

/** `x` with `decimals` digits after the point, as Rust's `{:.N}` writes it: a tie rounds to the even digit (toFixed
 *  rounds it up), and a negative zero keeps its sign. */
export function rustFixed(x: number, decimals: number): string {
  if (!Number.isFinite(x)) return rustDisplay(x);
  const sign = x < 0 || Object.is(x, -0) ? "-" : "";
  const a = Math.abs(x);
  let out = a.toFixed(decimals);
  // A tie at `decimals` places: the exact value has one more decimal, a 5. Such a value has at most decimals + 1
  // binary places, so a.toFixed(decimals + 1) is exact.
  if (Number.isInteger(a * 2 ** (decimals + 1)) && a.toFixed(decimals + 1).endsWith("5")) {
    const last = Number(out.at(-1));
    if (last % 2 === 1) {
      const down = a.toFixed(decimals + 1).slice(0, -1);
      out = decimals === 0 ? down.slice(0, -1) : down;
    }
  }
  return sign + out;
}

/** `x` with `decimals` digits after the first in an exponent, as Rust's `{:.Ne}` writes it, read back as a number: a tie
 *  rounds to the even digit. */
function rustExponential(x: number, decimals: number): number {
  const t = x.toExponential(decimals);
  const digits = exactDigits(x);
  if (digits !== null && digits.length === decimals + 2 && digits.endsWith("5")) {
    const mantissa = t.split("e")[0] ?? "";
    if (Number(mantissa.at(-1)) % 2 === 1) {
      // Round the tie down to the even digit: the exact digits without their last.
      const kept = digits.slice(0, -1);
      const exponent = Number(t.split("e")[1]);
      return Number(`${x < 0 ? "-" : ""}${kept[0]}.${kept.slice(1)}e${exponent}`);
    }
  }
  return Number(t);
}

// ---- Kinds and units ------------------------------------------------------------------------------------------------

const KIND_DIMS: Record<Kind, Dims> = {
  length: [1, 0, 0],
  angle: [0, 1, 0],
  unitless: [0, 0, 0],
  mass: [0, 0, 1],
  volume: [3, 0, 0],
  area: [2, 0, 0],
};

const POWERS = ["length", "angle", "mass"] as const;

function sameDims(a: Dims, b: Dims): boolean {
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
}

/** The kind of a value with these powers, if it is of one (a length times an angle is not). */
function kindOfDims(dims: Dims): Kind | null {
  return KINDS.find((k) => sameDims(KIND_DIMS[k], dims)) ?? null;
}

/** `x` (mm, degrees, grams, mm³ or mm²) as a value of kind `k`. */
export function valueOfKind(k: Kind, x: number): Value {
  return { value: x, dims: KIND_DIMS[k] };
}

function num(v: number): Value {
  return { value: v, dims: [0, 0, 0] };
}

function unitless(v: Value): boolean {
  return v.dims[0] === 0 && v.dims[1] === 0 && v.dims[2] === 0;
}

/** The value's kind: a plain length, angle, mass, volume, area or number, or null for a mixed dimension (a density, a
 *  length times an angle). */
export function kindOf(v: Value): Kind | null {
  return kindOfDims(v.dims);
}

/** The unit a new parameter of this kind gets (`mm`, `deg`, `kg`, `mm³`, `mm²` or none). A mass shows in kilograms,
 *  though it is worked out in grams. */
export function defaultUnit(kind: Kind): string {
  switch (kind) {
    case "length": return "mm";
    case "angle": return "deg";
    case "unitless": return "";
    case "mass": return "kg";
    case "volume": return "mm³";
    case "area": return "mm²";
  }
}

function kindWord(k: Kind): string {
  switch (k) {
    case "length": return "a length";
    case "angle": return "an angle";
    case "unitless": return "a unit-less number";
    case "mass": return "a mass";
    case "volume": return "a volume";
    case "area": return "an area";
  }
}

/** "a length", "an angle", "a value in length^-3·mass"…, as the errors name a value. */
export function describe(v: Value): string {
  const k = kindOf(v);
  if (k !== null) return kindWord(k);
  const parts = POWERS.map((name, i) => {
    const n = v.dims[i] ?? 0;
    return n === 0 ? "" : n === 1 ? name : `${name}^${n}`;
  }).filter((s) => s !== "");
  return `a value in ${parts.join("·")}`;
}

/** The spelling UNITS lists a unit under. The micro prefix is typed as the micro sign (U+00B5) or as the Greek letter mu
 *  (U+03BC): both are a micrometre. */
function canonicalUnit(name: string): string {
  return name === "\u03bcm" ? "\u00b5m" : name;
}

/** Kind and size (mm, degrees, grams, mm³ or mm² per unit) of a parameter's unit; empty, `none` and `unitless` are
 *  unit-less, and `°`, `degree` and `degrees` are degrees. Null for an unknown unit. */
export function unitInfo(unit: string): { kind: Kind; size: number } | null {
  const t = rustTrim(unit);
  if (t === "" || t === "none" || t === "unitless") return { kind: "unitless", size: 1 };
  if (t === "°" || t === "degree" || t === "degrees") return { kind: "angle", size: 1 };
  const c = canonicalUnit(t);
  const row = UNITS.find(([n]) => n === c);
  return row ? { kind: row[1], size: row[2] } : null;
}

/** The kind a parameter of this unit holds: a length for an unknown unit, as upstream's Kind::from_unit. */
export function kindFromUnit(unit: string): Kind {
  return unitInfo(unit)?.kind ?? "length";
}

/** Why `unit` can't be a parameter's unit (null: it is one), naming every unit UNITS has. */
export function unitProblem(unit: string): string | null {
  if (unitInfo(unit) !== null) return null;
  return `unknown unit \`${unit}\` (${UNITS.map(([n]) => n).join(", ")} or none)`;
}

/** How unit-less numbers are read: in each kind's default unit by default (mm, degrees, kilograms, mm³ and mm²), or in
 *  a parameter's own unit. Sizes per bare number. */
interface Defaults {
  readonly len: number;
  readonly ang: number;
  readonly mass: number;
  readonly vol: number;
  readonly area: number;
}

const DEFAULTS: Defaults = { len: 1, ang: 1, mass: 1000, vol: 1, area: 1 };

/** Defaults for a parameter with this unit (`in` reads bare numbers as inches, `kg` as kilograms). A NuoCAD design is in
 *  millimetres, so the other kinds' lengths, areas and volumes are mm, mm² and mm³. */
function defaultsForUnit(unit: string | undefined): Defaults {
  if (unit === undefined) return DEFAULTS;
  const info = unitInfo(unit);
  switch (info?.kind) {
    case "length": return { ...DEFAULTS, len: info.size };
    case "angle": return { ...DEFAULTS, ang: info.size };
    case "mass": return { ...DEFAULTS, mass: info.size };
    case "volume": return { ...DEFAULTS, vol: info.size };
    case "area": return { ...DEFAULTS, area: info.size };
    default: return DEFAULTS;
  }
}

function scaleOf(d: Defaults, k: Kind): number {
  switch (k) {
    case "length": return d.len;
    case "angle": return d.ang;
    case "unitless": return 1;
    case "mass": return d.mass;
    case "volume": return d.vol;
    case "area": return d.area;
  }
}

/** An expression's error, thrown inside the evaluator and returned as text at its edge. */
class ExprError extends Error {}

function fail(message: string): never {
  throw new ExprError(message);
}

/** Convert to the expected kind, reading a unit-less result in the given defaults. */
function toKindIn(v: Value, k: Kind, d: Defaults): number {
  let out: number;
  if (kindOf(v) === k) {
    out = v.value;
  } else if (unitless(v)) {
    out = v.value * scaleOf(d, k);
  } else {
    const [len, ang, mass] = v.dims;
    const hint = k === "unitless" && sameDims(v.dims, KIND_DIMS.length)
      ? " (a count needs a unit-less value: divide by a length, e.g. `floor(L / (210 mm))`)"
      : k === "length" && len > 1 && ang === 0 && mass === 0
        ? " (a length needs a 1D value: divide by a length, e.g. `(L * L) / (1 mm)`, or set the parameter's Unit to none in Parameters)"
        : "";
    fail(`expected ${kindWord(k)}, got ${describe(v)}${hint}`);
  }
  if (!Number.isFinite(out)) fail("result is not a finite number");
  return out;
}

/** The value converted to `kind`: a bare unit-less number takes the kind's default unit, or the unit of the parameter
 *  given as `unit` (`2` as a length for an `in` parameter is 50.8 mm), as upstream's to_kind_in does. */
export function toKind(v: Value, kind: Kind, unit?: string): Result<number> {
  return guard(() => toKindIn(v, kind, defaultsForUnit(unit)));
}

/** A number in the given unit (50.8 mm in `in` is 2, 500 g in `kg` 0.5, 180° in `rad` π); a unit of another kind than the
 *  value's, or an unknown one, leaves it as it is. */
export function valueInUnit(v: Value, unit: string): number {
  const info = unitInfo(unit);
  return info !== null && kindOf(v) === info.kind && info.size !== 0 ? v.value / info.size : v.value;
}

/** The number a person would read for `x`: the shortest decimal that reads back after rounding off the last few bits
 *  (12 significant digits), so `0.1 + 0.2` reports 0.3. Only what is reported is rounded; stored values keep full
 *  precision. */
export function roundReported(x: number): number {
  if (!Number.isFinite(x)) return x;
  return rustExponential(x, 11);
}

function unitValue(name: string): Value | null {
  const c = canonicalUnit(name);
  const row = UNITS.find(([n]) => n === c);
  return row ? valueOfKind(row[1], row[2]) : null;
}

const INCH_MM = 25.4;
const FOOT_MM = 304.8;

/** Whether `id` names a length unit of this size in millimetres, whatever its spelling (`in` and `inch`). */
function isLengthUnit(id: string, mm: number): boolean {
  const u = unitValue(id);
  return u !== null && u.dims[0] === 1 && u.dims[1] === 0 && u.value === mm;
}

function isConstant(id: string): boolean {
  return CONSTANTS.includes(id);
}

/** What kind of word the expression language reserves `name` as: `unit`, `constant` or `function` (upstream's words;
 *  null: free for a parameter). */
export function reservedKind(name: string): "unit" | "constant" | "function" | null {
  if (unitValue(name) !== null) return "unit";
  if (isConstant(name)) return "constant";
  if (FUNCTIONS.some(([f]) => f === name)) return "function";
  return null;
}

/** Is `s` shaped like a parameter name: a letter or `_`, then letters, digits and `_`? The shape only. */
export function isNameShaped(s: string): boolean {
  const cs = [...s];
  const first = cs[0];
  return first !== undefined && (isAlphabetic(first) || first === "_") && cs.slice(1).every((c) => isAlphanumeric(c) || c === "_");
}

/** The spelling of a parameter path (`servo.width`): names joined by dots, never ending in a point's `.x` or `.y`. */
export function parameterPath(s: string): boolean {
  return !s.endsWith(".x") && !s.endsWith(".y") && s.split(".").every(isNameShaped);
}

/** Why `name` can't be a parameter's name (null: it can), as upstream's Document::param_name_problem says it. */
export function paramNameProblem(name: string): string | null {
  if (!isNameShaped(name)) {
    return `\`${name}\` is not a valid parameter name (letters, digits and _, starting with a letter)`;
  }
  if (utf8Length(name) > 64) return "parameter names are at most 64 characters";
  const kind = reservedKind(name);
  if (kind === "constant") return `\`${name}\` is a constant, so it cannot be a parameter name`;
  if (kind !== null) return `\`${name}\` is a ${kind} name, so it cannot be a parameter name`;
  return null;
}

/** A value typed as a definition, `name = expression` (or `#name = expression`): the name without the `#` and the text
 *  after the first `=`, both trimmed (the text may be empty). Null for anything else, including text whose left side is
 *  not shaped like a name (`2 = 3`) and `w == 3`, whose second `=` would read as a formula marker. */
export function definition(text: string): { name: string; expression: string } | null {
  const eq = text.indexOf("=");
  if (eq < 0) return null;
  let name = rustTrim(text.slice(0, eq));
  const expression = rustTrim(text.slice(eq + 1));
  if (name.startsWith("#")) name = name.slice(1);
  return parameterPath(name) && !expression.startsWith("=") ? { name, expression } : null;
}

/** The expression without the `=` that may mark it as a formula: `=w / 2` is `w / 2`. Read only at the start. */
export function withoutFormulaMarker(s: string): string {
  const t = rustTrimStart(s);
  return t.startsWith("=") ? t.slice(1) : s;
}

// ---- The lexer ------------------------------------------------------------------------------------------------------

type Tok = { readonly t: "num"; readonly v: number } | { readonly t: "id"; readonly id: string } | { readonly t: "op"; readonly c: string };

/** A token with its range in the source (UTF-16 offsets). */
type Span = readonly [tok: Tok, start: number, end: number];

function isOp(t: Tok | undefined, chars: string): t is { t: "op"; c: string } {
  return t !== undefined && t.t === "op" && chars.includes(t.c);
}

/** The ASCII character a full-width form stands for, as Japanese, Chinese and Korean input methods type them: the
 *  digits, `.` and `,`, the operators `+ - * / ^ %`, the parentheses, and the ideographic space. Any other character,
 *  letters included, stays as it is, so names and units keep their rules (`５ ｍｍ` is no unit). */
function asciiForm(c: string): string {
  const cp = c.codePointAt(0) ?? 0;
  if (cp === 0xff05 || (cp >= 0xff08 && cp <= 0xff19) || cp === 0xff3e) return String.fromCodePoint(cp - 0xfee0);
  if (cp === 0x3000) return " ";
  return c;
}

/** Each character as the grammar reads it, at its offset in `s`. */
type Chars = readonly (readonly [offset: number, c: string])[];

function charsOf(s: string): Chars {
  const out: [number, string][] = [];
  let at = 0;
  for (const c of s) {
    out.push([at, asciiForm(c)]);
    at += c.length;
  }
  return out;
}

function ch(cs: Chars, i: number): string | undefined {
  return i >= 0 ? cs[i]?.[1] : undefined;
}

/** Follows the refusal of a comparison operator (`<`, `>`, `!`, `==`). */
const COMPARE_HINT = ": compare with functions, gt(a, b), lt, ge, le, eq or ne (1 when true, else 0), and choose with if(condition, then, else)";

function lexSpans(s: string): Span[] {
  if (utf8Length(s) > MAX_LEN) fail("expression too long");
  const cs = charsOf(s);
  const at = (i: number): number => cs[i]?.[0] ?? s.length;
  let i = 0;
  const out: Span[] = [];
  // Parentheses open at this point, innermost last, true for a function call's: a comma directly in a call separates its
  // arguments, and anywhere else can only be a decimal comma.
  const parens: boolean[] = [];
  const inCall = (): boolean => parens.at(-1) === true;
  // A single leading `=` marks the text as a formula (`=d3`) and is not part of it.
  const k = cs.findIndex(([, c]) => !isWhitespace(c));
  if (k >= 0 && ch(cs, k) === "=") i = k + 1;
  // A value typed as a definition, `name = expression`, is worth its expression: the name is what it defines.
  if (i === 0 && definition(s) !== null) {
    const eq = s.indexOf("=");
    const after = cs.findIndex(([b]) => b > eq);
    i = after < 0 ? cs.length : after;
  }
  const digit = (k: number): boolean => isAsciiDigit(ch(cs, k));
  while (i < cs.length) {
    const c = ch(cs, i) ?? "";
    if (isWhitespace(c)) {
      i += 1;
    } else if (isAsciiDigit(c) || c === "." || leadingDecimalComma(cs, i, inCall(), out.at(-1)?.[0])) {
      const st = i;
      // A leading decimal comma (`,5` for 0,5) starts the number as `.5` would.
      const leadingComma = c === ",";
      if (leadingComma) i += 1;
      while (digit(i) || ch(cs, i) === ".") i += 1;
      // A decimal comma (`2,5 mm`): a comma between digits, in a number with no point, not directly in a function call
      // (there a comma separates arguments: `max(1,2)`).
      const hasPoint = cs.slice(st, i).some(([, c]) => c === ".");
      if (!inCall() && !leadingComma && !hasPoint && digit(i - 1) && ch(cs, i) === "," && digit(i + 1)) {
        i += 1;
        while (digit(i)) i += 1;
      }
      // Exponent: 1e-3 (but not `2em`).
      const e = ch(cs, i);
      if (e === "e" || e === "E") {
        const sign = ch(cs, i + 1) === "-" || ch(cs, i + 1) === "+";
        const digitAt = sign ? i + 2 : i + 1;
        if (digit(digitAt)) {
          i = digitAt;
          while (digit(i)) i += 1;
        }
      }
      const t = cs.slice(st, i).map(([, c]) => c).join("");
      const v = parseF64(t.replaceAll(",", "."));
      if (v === null) fail(`bad number \`${t}\``);
      // A mixed number, as imperial sizes are written (`2 1/8"` is 2.125 in): a whole number, then a proper fraction of
      // whole numbers, is one value, not `2 × 1/8`.
      if (/^[0-9]*$/.test(t)) {
        const mixed = mixedFraction(cs, i, inCall());
        if (mixed !== null) {
          out.push([{ t: "num", v: v + mixed.fraction }, at(st), at(mixed.end)]);
          i = mixed.end;
          continue;
        }
      }
      out.push([{ t: "num", v }, at(st), at(i)]);
    } else if (isAlphabetic(c) || c === "_" || c === "µ") {
      const st = i;
      const word = (): void => {
        while (isAlphanumeric(ch(cs, i)) || ch(cs, i) === "_") i += 1;
      };
      word();
      // Only .x and .y select sketch coordinates: those stay member tokens. A qualified parameter (`servo.width`) is one
      // identifier and one source span for lookup, dependency scans and reference rewrites.
      const firstEnd = i;
      let leaf = st;
      while (ch(cs, i) === "." && (isAlphabetic(ch(cs, i + 1)) || ch(cs, i + 1) === "_")) {
        i += 1;
        leaf = i;
        word();
      }
      const id = (a: number, b: number): Span => [{ t: "id", id: s.slice(at(a), at(b)) }, at(a), at(b)];
      const leafText = s.slice(at(leaf), at(i));
      if (leaf !== st && (leafText === "x" || leafText === "y")) {
        out.push(id(st, firstEnd));
        let dot = firstEnd;
        while (dot < i) {
          out.push([{ t: "op", c: "." }, at(dot), at(dot + 1)]);
          const start = dot + 1;
          dot = start;
          while (dot < i && ch(cs, dot) !== ".") dot += 1;
          out.push(id(start, dot));
        }
      } else {
        out.push(id(st, i));
      }
    } else if (c === "°") {
      out.push([{ t: "id", id: "deg" }, at(i), at(i + 1)]);
      i += 1;
    } else if (c === '"' || c === "″") {
      // Inch and foot marks (`1"`, `2'`), straight or as primes.
      out.push([{ t: "id", id: "in" }, at(i), at(i + 1)]);
      i += 1;
    } else if (c === "'" || c === "′") {
      out.push([{ t: "id", id: "ft" }, at(i), at(i + 1)]);
      i += 1;
    } else if (c === "×" || c === "·") {
      out.push([{ t: "op", c: "*" }, at(i), at(i + 1)]);
      i += 1;
    } else if (c === "÷") {
      out.push([{ t: "op", c: "/" }, at(i), at(i + 1)]);
      i += 1;
    } else if (c === "−") {
      out.push([{ t: "op", c: "-" }, at(i), at(i + 1)]);
      i += 1;
    } else if (c === ";") {
      // Some CAD tools separate function arguments with `;` in some locales.
      out.push([{ t: "op", c: "," }, at(i), at(i + 1)]);
      i += 1;
    } else if ("+-*/^(),%".includes(c)) {
      if (c === "(") parens.push(out.at(-1)?.[0].t === "id");
      if (c === ")") parens.pop();
      out.push([{ t: "op", c }, at(i), at(i + 1)]);
      i += 1;
    } else {
      // Comparisons are functions here, not operators: name them, or `if(n > 0, …)` reads as if expressions could not
      // choose at all.
      const compares = c === "<" || c === ">" || c === "!" || (c === "=" && (ch(cs, i + 1) === "=" || ch(cs, i - 1) === "="));
      fail(`unexpected \`${c}\`${compares ? COMPARE_HINT : ""}`);
    }
  }
  return out;
}

/** Rust's `str::parse::<f64>` for what the lexer collects (digits, a point, an exponent); null where it refuses. */
function parseF64(t: string): number | null {
  return /^([0-9]+\.?[0-9]*|\.[0-9]+)([eE][+-]?[0-9]+)?$/.test(t) ? Number(t) : null;
}

/** Whether the comma at `i` starts a number, as a leading decimal comma (`,5` for 0,5): not directly in a function call,
 *  followed by a digit, and where an operand is expected: at the start or right after `( + - * / ^`. */
function leadingDecimalComma(cs: Chars, i: number, inCall: boolean, prev: Tok | undefined): boolean {
  return !inCall && ch(cs, i) === "," && isAsciiDigit(ch(cs, i + 1)) && (prev === undefined || isOp(prev, "(+-*/^"));
}

/** The proper fraction of a mixed number whose whole part ends at `i`: spaces, digits, `/`, digits, with nothing after
 *  them that would continue the number (`2 1/8.5`, `2 1/8e3`, a decimal comma: `2 1/8,5`). Its value and where it ends. */
function mixedFraction(cs: Chars, from: number, inCall: boolean): { fraction: number; end: number } | null {
  const digits = (k: number): number => {
    let n = 0;
    while (isAsciiDigit(ch(cs, k + n))) n += 1;
    return n;
  };
  let i = from;
  while (ch(cs, i) === " " || ch(cs, i) === "\t") i += 1;
  const numerator = digits(i);
  if (i === from || numerator === 0 || ch(cs, i + numerator) !== "/") return null;
  const denominator = digits(i + numerator + 1);
  const end = i + numerator + 1 + denominator;
  const next = (k: number): string | undefined => ch(cs, end + k);
  const n1 = next(1);
  const continues = next(0) === "."
    || (!inCall && next(0) === "," && isAsciiDigit(n1))
    || ((next(0) === "e" || next(0) === "E") && (isAsciiDigit(n1) || n1 === "-" || n1 === "+"));
  if (denominator === 0 || continues) return null;
  // Compared as digits, not as floats: long ones round to the same float.
  const digitsOf = (start: number, len: number): string => cs.slice(start, start + len).map(([, c]) => c).join("").replace(/^0+/, "");
  const n = digitsOf(i, numerator);
  const d = digitsOf(i + numerator + 1, denominator);
  const proper = d !== "" && (n.length < d.length || (n.length === d.length && n < d));
  if (!proper) return null;
  const value = (t: string): number => (t === "" ? 0 : Number(t));
  return { fraction: value(n) / value(d), end };
}

function lex(s: string): Tok[] {
  return lexSpans(s).map(([t]) => t);
}

function tryLex(s: string): Tok[] | null {
  try {
    return lex(s);
  } catch (e) {
    if (e instanceof ExprError) return null;
    throw e;
  }
}

/** Why `s`, as someone typed it, looks like a number with a thousands separator, naming what it would be read as: a space
 *  inside the digits is a product, as `2 3` is 6 (`1 000` is 0, `2 500` is 1000), and a second decimal mark starts a
 *  number to multiply by (`1,000.5` is 0.5). Null for anything else. Evaluating reads all of these as before, so that a
 *  saved design builds as it did: a call refuses them where the value is given (typedProblem). */
export function thousandsSeparator(s: string): string | null {
  let toks: Span[];
  try {
    toks = lexSpans(s);
  } catch (e) {
    if (e instanceof ExprError) return null;
    throw e;
  }
  const read = (a: number, b: number): string => [...s.slice(a, b)].map(asciiForm).join("");
  for (let i = 0; i + 1 < toks.length; i++) {
    const [before, ps, pe] = toks[i]!;
    const [after, st, en] = toks[i + 1]!;
    if (before.t !== "num" || after.t !== "num") continue;
    const second = read(st, en);
    if (pe === st && second.startsWith(".")) {
      const run = /^[0-9.,]*/.exec(read(ps, s.length))![0];
      return `bad number \`${run}\`: a number has one decimal mark, and no thousands separator`;
    }
    if (pe === st || ![...s.slice(pe, st)].every(isWhitespace)) continue;
    // The second number may be a mixed one (`500 1/2`): its whole part is the group.
    const group = second.split(/\s/)[0]!;
    if (!/^[0-9]{1,3}$/.test(read(ps, pe)) || !/^[0-9]{3}(?![0-9])/.test(group)) continue;
    const prev = s.slice(ps, pe);
    const by = Number(group.replaceAll(",", "."));
    if (!Number.isFinite(by)) continue;
    return `\`${prev} ${group}\` multiplies ${prev} by ${group} (${before.v * by}); for ${prev}${group} write the digits without a space, and use \`*\` to multiply`;
  }
  return null;
}

/** Whether `given` is the value `saved` again: its text, or the text of a dimension recorded turned over (`-(…)`,
 *  cadops.ts withTexts). */
const restates = (saved: string, given: string): boolean => saved.trim() === given.trim() || saved.trim() === `-(${given.trim()})`;

/** Why the text of a value being given is refused before it is evaluated: a number with a thousands separator, which the
 *  evaluator reads as a product. `saved`: the text the value had, which is accepted when it is given again. */
export function typedProblem(text: string, saved?: unknown): string | null {
  return typeof saved === "string" && restates(saved, text) ? null : thousandsSeparator(text);
}

/** Is the identifier token at `i` a function's name, called (followed by `(`)? */
function isCall(toks: readonly Tok[], i: number): boolean {
  return isOp(toks[i + 1], "(");
}

/** Is the identifier token at `i` part of a name with dots (a point's coordinate, `p1.x`)? Never a parameter's. */
function isMemberPart(toks: readonly Tok[], i: number): boolean {
  return isOp(toks[i + 1], ".") || (i > 0 && isOp(toks[i - 1], "."));
}

/** Is the identifier token at `i` a reference to a parameter (not a call, unit or constant)? */
function isReference(toks: readonly Tok[], i: number, id: string): boolean {
  return !isCall(toks, i) && unitValue(id) === null && !isConstant(id) && !isMemberPart(toks, i);
}

/** The parameter names an expression reads, each once in the order they appear (not units, constants or functions);
 *  none when it does not lex. */
export function references(expr: string): string[] {
  const toks = tryLex(expr);
  if (toks === null) return [];
  const out: string[] = [];
  toks.forEach((t, i) => {
    if (t.t === "id" && isReference(toks, i, t.id) && !out.includes(t.id)) out.push(t.id);
  });
  return out;
}

/** The expression with every reference to `oldName` renamed to `newName`, the text otherwise kept. */
export function renameReference(expr: string, oldName: string, newName: string): string {
  return renameReferences(expr, (name) => (name === oldName ? newName : null));
}

/** The expression with every reference renamed at once to what `lookup` gives for it (null: kept). */
export function renameReferences(expr: string, lookup: (name: string) => string | null): string {
  let spans: Span[];
  try {
    spans = lexSpans(expr);
  } catch (e) {
    if (e instanceof ExprError) return expr;
    throw e;
  }
  const toks = spans.map(([t]) => t);
  let out = "";
  let last = 0;
  spans.forEach(([t, a, b], i) => {
    if (t.t !== "id") return;
    const renamed = lookup(t.id);
    if (renamed === null || !isReference(toks, i, t.id)) return;
    out += expr.slice(last, a);
    // Written straight after a number, a name that starts like an exponent would join it: `2x` with `x` renamed to `e3`
    // would read as 2000. A space keeps the product.
    const before = spans[i - 1];
    const afterNumber = before !== undefined && before[0].t === "num" && before[2] === a;
    if (afterNumber && joinsNumber(renamed, expr.slice(a, b), expr.slice(b))) out += " ";
    out += renamed;
    last = b;
  });
  return out + expr.slice(last);
}

/** Whether the name `newName`, written where `oldName` was straight after a number and before `rest`, would change how
 *  that number reads, so that a space has to keep them apart. `e` or `E` and then a digit, or a sign and a digit, is the
 *  number's exponent (`2e3`, `2e+1`). `e` or `E` and then a sign alone is no exponent, but a mixed number (`2 1/8`) stops
 *  being one there; where `oldName` stood so already, a space would make it one. */
function joinsNumber(newName: string, oldName: string, rest: string): boolean {
  const starts = (name: string): [exponent: boolean, stopsMixed: boolean] => {
    const cs = [...(name + rest)].map(asciiForm);
    const e = cs[0] === "e" || cs[0] === "E";
    const [second, third] = [cs[1], cs[2]];
    const sign = second === "+" || second === "-";
    return [e && (isAsciiDigit(second) || (sign && isAsciiDigit(third))), e && (isAsciiDigit(second) || sign)];
  };
  const [exponent, stopsMixed] = starts(newName);
  return exponent || (stopsMixed && !starts(oldName)[1]);
}

/** Is the expression just a number, with or without a unit, like `20`, `20 mm` or `-1.5 in`? A definition is not. */
export function isLiteral(s: string): boolean {
  if (definition(s) !== null) return false;
  const all = tryLex(s);
  if (all === null) return false;
  const toks = isOp(all[0], "-+") ? all.slice(1) : all;
  const [a, b] = toks;
  if (toks.length === 1) return a?.t === "num";
  return toks.length === 2 && a?.t === "num" && b?.t === "id" && unitValue(b.id) !== null;
}

/** Is the expression a bare number without a unit, like `20`, `-1.5`, `2,5` or `2 1/8`? A leading `=` only marks a
 *  formula, so `=20` is the same bare number. */
export function isBareNumber(s: string): boolean {
  if (!isLiteral(s)) return false;
  const toks = tryLex(s) ?? [];
  return (toks.length === 1 && toks[0]?.t === "num") || (toks.length === 2 && isOp(toks[0], "-+") && toks[1]?.t === "num");
}

// ---- The parser -----------------------------------------------------------------------------------------------------

class Parser {
  pos = 0;
  depth = 0;

  constructor(
    readonly toks: readonly Tok[],
    /** Each token's range in the source: whether a fraction is written closed up. */
    readonly spans: readonly (readonly [number, number])[],
    readonly lookup: (name: string) => Value,
    /** The coordinates of points a name with dots reads (`p1.x`), when the expression may read them. */
    readonly members: ((point: string, member: string) => Value) | null,
    readonly defaults: Defaults,
  ) {}

  peek(): Tok | undefined {
    return this.toks[this.pos];
  }

  next(): Tok | undefined {
    const t = this.toks[this.pos];
    this.pos += 1;
    return t;
  }

  enter(): void {
    this.depth += 1;
    if (this.depth > MAX_DEPTH) fail("expression nested too deeply");
  }

  expr(): Value {
    this.enter();
    let a = this.term();
    for (let t = this.peek(); isOp(t, "+-"); t = this.peek()) {
      this.pos += 1;
      const b = this.term();
      a = add(a, b, t.c === "-", this.defaults);
    }
    this.depth -= 1;
    return a;
  }

  term(): Value {
    let a = this.unary();
    for (;;) {
      const t = this.peek();
      if (isOp(t, "*")) {
        this.pos += 1;
        a = mul(a, this.unary(), false);
      } else if (isOp(t, "/")) {
        this.pos += 1;
        a = mul(a, this.unary(), true);
      } else if (isOp(t, "%")) {
        this.pos += 1;
        a = modulo(a, this.unary(), this.defaults);
      } else if (t !== undefined && (t.t === "id" || t.t === "num" || isOp(t, "("))) {
        // Juxtaposition: `10 mm`, `2 width`.
        a = mul(a, this.unary(), false);
      } else {
        return a;
      }
    }
  }

  unary(): Value {
    return this.signed(true);
  }

  /** A signed operand. `glue`: a number takes the unit written after it (not in an exponent). */
  signed(glue: boolean): Value {
    const t = this.peek();
    if (isOp(t, "-+")) {
      this.pos += 1;
      this.enter();
      const v = this.signed(glue);
      this.depth -= 1;
      return t.c === "-" ? { value: -v.value, dims: v.dims } : v;
    }
    return this.power(glue);
  }

  power(glue: boolean): Value {
    const number = this.peek()?.t === "num";
    const at = this.pos;
    let base = this.atom();
    // A number and the unit after it are one quantity, bound tighter than `*` and `/`: `10 mm / 2 mm` is 5, not
    // (10 mm / 2) mm = 5 mm². The unit keeps its own power (`3 mm^2`). A name that is not a unit (`2 width`) stays an
    // ordinary product.
    if (glue && number) {
      // A fraction of two numbers before a unit is one value, as sizes are written: `1/2"` and `1/2 in` are half an inch.
      // After a division only written closed up: `1 in / 1/2 in` is 2, but `width / 10 / 2 mm` is (width / 10) / 2 mm.
      const d = this.toks[this.pos + 1];
      if (isOp(this.peek(), "/") && d?.t === "num" && this.unitAt(this.pos + 2)
        && (!this.afterDivision(at) || this.closedUp(at, this.pos + 1))) {
        this.pos += 2;
        base = mul(base, num(d.v), true);
      }
      if (this.unitAt(this.pos)) {
        const u = this.peek();
        const feet = u?.t === "id" && isLengthUnit(u.id, FOOT_MM);
        const whole = mul(base, this.power(false), false);
        return feet ? this.withInches(whole) : whole;
      }
    }
    if (isOp(this.peek(), "^")) {
      this.pos += 1;
      this.enter();
      // The exponent is a plain number: `2^3 mm` stays 8 mm.
      const e = this.signed(false);
      this.depth -= 1;
      return pow(base, e);
    }
    return base;
  }

  /** Feet written with inches after them (`5' 3"`, `5 ft 3 1/2 in`) are one length, as sizes are said: 5 ft and 3 in,
   *  not their product. Anything else after the feet is left to the caller. */
  withInches(feet: Value): Value {
    const start = this.pos;
    if (feet.dims[0] !== 1 || feet.dims[1] !== 0 || this.toks[start]?.t !== "num") return feet;
    const fraction = isOp(this.toks[start + 1], "/") && this.toks[start + 2]?.t === "num";
    const unit = this.toks[start + (fraction ? 3 : 1)];
    if (!(unit?.t === "id" && isLengthUnit(unit.id, INCH_MM))) return feet;
    const inches = this.power(true);
    if (inches.dims[0] !== 1 || inches.dims[1] !== 0) {
      // `3 in^2` and the like: not inches to add.
      this.pos = start;
      return feet;
    }
    return { value: feet.value + inches.value, dims: feet.dims };
  }

  /** Whether the operand starting at token `i` is divided by: a `/` before it, past any signs. */
  afterDivision(i: number): boolean {
    let k = i;
    while (k > 0 && isOp(this.toks[k - 1], "+-")) k -= 1;
    return k > 0 && isOp(this.toks[k - 1], "/");
  }

  /** Whether tokens `a` to `b` are written without spaces between them. */
  closedUp(a: number, b: number): boolean {
    for (let i = a; i < b; i++) {
      const x = this.spans[i];
      const y = this.spans[i + 1];
      if (x === undefined || y === undefined || x[1] !== y[0]) return false;
    }
    return true;
  }

  /** Whether the token at `i` is a unit name, not called as a function. */
  unitAt(i: number): boolean {
    const t = this.toks[i];
    return t?.t === "id" && unitValue(t.id) !== null && !isOp(this.toks[i + 1], "(");
  }

  atom(): Value {
    const t = this.next();
    if (t === undefined) fail("unexpected end of expression");
    if (t.t === "num") return num(t.v);
    if (t.t === "op") {
      if (t.c !== "(") fail(`unexpected \`${t.c}\``);
      const v = this.expr();
      if (!isOp(this.next(), ")")) fail("missing `)`");
      return v;
    }
    const id = t.id;
    if (isOp(this.peek(), "(")) {
      this.pos += 1;
      const args: Value[] = [];
      if (!isOp(this.peek(), ")")) {
        for (;;) {
          if (args.length >= MAX_ARGS) fail(`too many arguments to \`${id}\``);
          args.push(this.expr());
          const sep = this.next();
          if (isOp(sep, ",")) continue;
          if (isOp(sep, ")")) break;
          fail(`missing \`)\` after the arguments of \`${id}\``);
        }
      } else {
        this.pos += 1;
      }
      return call(id, args, this.defaults);
    }
    // A name with dots: the coordinate of a point (`p1.x`), whatever the name is.
    if (isOp(this.peek(), ".")) return this.coordinate(id);
    if (id === "pi" || id === "PI") return num(Math.PI);
    const u = unitValue(id);
    if (u !== null) return u;
    return this.lookup(id);
  }

  /** The coordinate of a point: a name with dots (`p1.x`, `l1.start.x`). The name before the last dot is the point; the
   *  one after it the coordinate (`x` or `y`). */
  coordinate(first: string): Value {
    if (this.members === null) fail("a point's coordinate is only available in a sketch point's expression");
    const segments = [first];
    while (isOp(this.peek(), ".")) {
      this.pos += 1;
      const n = this.next();
      if (n?.t !== "id") fail("a name with dots names a point's coordinate");
      segments.push(n.id);
    }
    const member = segments.pop() ?? "";
    return this.members(segments.join("."), member);
  }
}

/** A unit-less number next to a value with these powers, in that value's default unit. */
function scaleBare(x: Value, dims: Dims, d: Defaults): number {
  const k = kindOfDims(dims);
  return k !== null && unitless(x) ? x.value * scaleOf(d, k) : x.value;
}

function add(a: Value, b: Value, sub: boolean, d: Defaults): Value {
  let dims: Dims;
  if (unitless(a)) dims = b.dims;
  else if (unitless(b) || sameDims(a.dims, b.dims)) dims = a.dims;
  else fail(`cannot ${sub ? "subtract" : "add"} ${describe(a)} and ${describe(b)}`);
  const x = scaleBare(a, dims, d);
  const y = scaleBare(b, dims, d);
  return { value: sub ? x - y : x + y, dims };
}

/** Unit powers combined power by power with `f`, each within ±16. */
function combine(a: Dims, b: Dims, f: (x: number, y: number) => number): Dims {
  const out = a.map((x, i) => f(x, b[i] ?? 0));
  if (out.some((p) => p < -16 || p > 16)) fail("unit powers too large");
  return [out[0] ?? 0, out[1] ?? 0, out[2] ?? 0];
}

function mul(a: Value, b: Value, div: boolean): Value {
  if (div && b.value === 0) fail("division by zero");
  const dims = combine(a.dims, b.dims, (x, y) => (div ? x - y : x + y));
  return { value: div ? a.value / b.value : a.value * b.value, dims };
}

function modulo(a: Value, b: Value, d: Defaults): Value {
  const dims = unitless(a) ? b.dims : a.dims;
  if (!(unitless(a) || unitless(b) || sameDims(a.dims, b.dims))) fail(`cannot take ${describe(a)} modulo ${describe(b)}`);
  const x = scaleBare(a, dims, d);
  const y = scaleBare(b, dims, d);
  if (y === 0) fail("modulo by zero");
  // Unit conversion leaves the quotient an ulp or two off a whole number (`3 in % 1 in` divides 76.2 mm by 25.4 mm), and
  // the exact remainder is then almost a whole divisor instead of 0. A quotient that close to a whole number is that
  // number, so the remainder is 0. Past 1e12 the quotient has no fraction left to judge, so the exact remainder stands.
  const q = x / y;
  const nearest = rustRound(q);
  if (nearest !== 0 && Math.abs(nearest) < 1e12 && Math.abs(q - nearest) <= 4 * EPSILON * Math.abs(nearest)) return { value: 0, dims };
  return { value: remEuclid(x, y), dims };
}

function pow(base: Value, e: Value): Value {
  if (!unitless(e)) fail(`an exponent must be a unit-less number, not ${describe(e)}`);
  const n = e.value;
  const k = Math.abs(n - rustRound(n)) < 1e-12 && Math.abs(n) < 16 ? rustRound(n) : 0;
  if (!unitless(base) && k === 0 && n !== 0) fail("a value with units needs a small whole-number exponent");
  return { value: powf(base.value, n), dims: combine(base.dims, [k, k, k], (x, y) => x * y + 0) };
}

/** `x`, or 1 or -1 when it is one of them up to rounding (4 ulps, as quarterTurns counts): a ratio of equal lengths
 *  written in two units (`76.2 mm / 3 in`) comes out an ulp or two off 1, and `asin` or `acos` of it was refused as
 *  outside -1 to 1, or gave an angle of 1e-6 degrees for 0. */
function snapToOne(x: number): number {
  return Math.abs(Math.abs(x) - 1) <= 4 * Number.EPSILON ? Math.sign(x) : x;
}

/** The whole number of quarter turns an angle in degrees is, if it is one up to rounding. Within 4 ulps of the count and
 *  below 1e12 quarter turns, where an ulp is still far smaller than a quarter turn; zero is not matched, as a tiny
 *  angle's sine is the angle. Upstream judges radians / (π/2), where `90 deg` is a rounded π/2. */
function quarterTurns(degrees: number): number | null {
  const q = degrees / 90;
  const n = rustRound(q);
  return n !== 0 && Math.abs(n) < 1e12 && Math.abs(q - n) <= 4 * EPSILON * Math.abs(n) ? n : null;
}

function call(f: string, args: readonly Value[], d: Defaults): Value {
  const one = (): Value => {
    const [a] = args;
    if (args.length !== 1 || a === undefined) fail(`\`${f}\` takes one argument`);
    return a;
  };
  const two = (): [Value, Value] => {
    const [a, b] = args;
    if (args.length !== 2 || a === undefined || b === undefined) fail(`\`${f}\` takes two arguments`);
    return [a, b];
  };
  // An angle in degrees: a unit-less argument is read in the parameter's angle unit (degrees unless it is a `rad` one).
  const degrees = (a: Value): number => {
    const k = kindOf(a);
    if (k === "angle") return a.value;
    if (k === "unitless") return a.value * d.ang;
    fail(`\`${f}\` needs an angle, not ${describe(a)}`);
  };
  const plain = (a: Value): number => {
    if (!unitless(a)) fail(`\`${f}\` needs a unit-less number, not ${describe(a)}`);
    return a.value;
  };
  // Bring a bare number to the other operand's unit (as in `a + b`).
  const same = (a: Value, b: Value): [Value, Value] => [add(a, { value: 0, dims: b.dims }, false, d), add(b, { value: 0, dims: a.dims }, false, d)];
  const angle = (radians: number): Value => valueOfKind("angle", radians * DEG_PER_RAD);
  switch (f) {
    case "sin": {
      const a = degrees(one());
      const n = quarterTurns(a);
      return num(n !== null ? [0, 1, 0, -1][remEuclid(n, 4)] ?? 0 : Math.sin(a * RAD_PER_DEG));
    }
    case "cos": {
      const a = degrees(one());
      const n = quarterTurns(a);
      return num(n !== null ? [1, 0, -1, 0][remEuclid(n, 4)] ?? 0 : Math.cos(a * RAD_PER_DEG));
    }
    case "tan": {
      const a = degrees(one());
      // Only a half turn is exact: the tangent of an odd quarter turn is not a number.
      const n = quarterTurns(a);
      return num(n !== null && n % 2 === 0 ? 0 : Math.tan(a * RAD_PER_DEG));
    }
    case "asin":
    case "acos": {
      const x = snapToOne(plain(one()));
      if (!(x >= -1 && x <= 1)) fail(`\`${f}\` needs a number between -1 and 1`);
      return angle(f === "asin" ? Math.asin(x) : Math.acos(x));
    }
    case "atan":
      return angle(Math.atan(plain(one())));
    case "atan2": {
      const [y, x] = same(...two());
      if (!sameDims(y.dims, x.dims)) fail("`atan2` needs two values with the same units");
      return angle(Math.atan2(y.value, x.value));
    }
    case "sqrt": {
      const a = one();
      if (a.dims.some((p) => p % 2 !== 0)) fail("sqrt of an odd power of a unit");
      if (a.value < 0) fail("sqrt of a negative number");
      return { value: Math.sqrt(a.value), dims: combine(a.dims, [0, 0, 0], (p) => Math.trunc(p / 2) + 0) };
    }
    case "abs": {
      const a = one();
      return { value: Math.abs(a.value), dims: a.dims };
    }
    case "sign": {
      const x = one().value;
      // The sign of zero is 0 (Rust's signum gives 1 for +0).
      return num(x === 0 ? 0 : Math.sign(x));
    }
    case "floor":
    case "ceil":
    case "round":
    case "trunc": {
      const a = one();
      // Round in the value's own default unit (round(2.4 in) = 2 in for an inch parameter).
      const scale = scaleBare(num(1), a.dims, d);
      let x = scale !== 0 ? a.value / scale : a.value;
      // Unit conversions leave a rounding error of an ulp or two (`3 in / 1 in` is 2.9999999999999996): a value that
      // close to a whole number is that number, so `floor` does not drop to 2. The tolerance is relative to the whole
      // number, so a tiny value never snaps to 0, and it stays under 1/8 so no real fraction is absorbed.
      const nearest = rustRound(x);
      if (Math.abs(x - nearest) <= Math.min(4 * EPSILON * Math.abs(nearest), 0.125)) x = nearest;
      const r = f === "floor" ? Math.floor(x) : f === "ceil" ? Math.ceil(x) : f === "trunc" ? Math.trunc(x) : rustRound(x);
      return { value: r * (scale !== 0 ? scale : 1), dims: a.dims };
    }
    case "exp": return num(Math.exp(plain(one())));
    case "sinh": return num(Math.sinh(plain(one())));
    case "cosh": return num(Math.cosh(plain(one())));
    case "tanh": return num(Math.tanh(plain(one())));
    case "asinh": return num(Math.asinh(plain(one())));
    case "acosh": {
      const x = snapToOne(plain(one()));
      if (!(x >= 1)) fail("`acosh` needs a number of at least 1");
      return num(Math.acosh(x));
    }
    case "atanh": {
      const x = plain(one());
      if (!(x > -1 && x < 1)) fail("`atanh` needs a number between -1 and 1, both excluded");
      return num(Math.atanh(x));
    }
    case "ln":
    case "log":
    case "log10": {
      const x = plain(one());
      if (x <= 0) fail(`\`${f}\` needs a positive number`);
      return num(f === "ln" ? Math.log(x) : Math.log10(x));
    }
    case "hypot": {
      const [a, b] = same(...two());
      if (!sameDims(a.dims, b.dims)) fail("`hypot` needs two values with the same units");
      return { value: Math.hypot(a.value, b.value), dims: a.dims };
    }
    case "pow":
      return pow(...two());
    case "mod":
      return modulo(...two(), d);
    case "if": {
      const [c, then, otherwise] = args;
      if (args.length !== 3 || c === undefined || then === undefined || otherwise === undefined) {
        fail("`if` needs three values: if(condition, then, else)");
      }
      const condition = plain(c);
      const [x, y] = same(then, otherwise);
      if (!sameDims(x.dims, y.dims)) fail("`if` needs `then` and `else` with the same units");
      return condition !== 0 ? x : y;
    }
    case "lt":
    case "le":
    case "gt":
    case "ge":
    case "eq":
    case "ne": {
      const [a, b] = same(...two());
      if (!sameDims(a.dims, b.dims)) fail(`\`${f}\` needs two values with the same units`);
      const equal = Math.abs(a.value - b.value) <= 1e-9 * Math.max(Math.abs(a.value), Math.abs(b.value), 1);
      const yes = f === "lt" ? a.value < b.value && !equal
        : f === "le" ? a.value < b.value || equal
          : f === "gt" ? a.value > b.value && !equal
            : f === "ge" ? a.value > b.value || equal
              : f === "eq" ? equal
                : !equal;
      return num(yes ? 1 : 0);
    }
    case "min":
    case "max": {
      const [first, ...rest] = args;
      if (first === undefined) fail(`\`${f}\` needs arguments`);
      let acc = first;
      for (const a of rest) {
        const [x, y] = same(a, acc);
        if (!sameDims(x.dims, y.dims)) fail(`\`${f}\` needs values with the same units`);
        acc = (f === "min" && x.value < y.value) || (f === "max" && x.value > y.value) ? x : y;
      }
      return acc;
    }
    default:
      fail(`unknown function \`${f}\``);
  }
}

// ---- Evaluation -----------------------------------------------------------------------------------------------------

/** Runs `f`, turning an expression's error into a result. */
function guard<T>(f: () => T): Result<T> {
  try {
    return { ok: true, value: f() };
  } catch (e) {
    if (e instanceof ExprError) return { ok: false, error: e.message };
    throw e;
  }
}

function resolve(answer: Value | { readonly error: string }): Value {
  if ("error" in answer) fail(answer.error);
  return answer;
}

export interface EvaluateOptions {
  /** The unit of the parameter the expression is for: bare numbers beside a value of its kind are read in it (`in`
   *  reads them as inches). Omitted: each kind's default unit (mm, deg, kg, mm³, mm²). */
  readonly unit?: string;
  /** Reads a point's coordinate (`p1.x`); omitted, such a name is refused, as in a parameter's expression. */
  readonly members?: Members;
}

function evalIn(s: string, lookup: Lookup, d: Defaults, members: Members | undefined): Value {
  const spans = lexSpans(s);
  if (spans.length === 0) {
    const def = definition(s);
    if (def !== null) fail(`\`${def.name} =\` needs a value after the \`=\``);
    fail("empty expression");
  }
  const p = new Parser(
    spans.map(([t]) => t),
    spans.map(([, a, b]) => [a, b] as const),
    (n) => resolve(lookup(n)),
    members === undefined ? null : (point, member) => resolve(members(point, member)),
    d,
  );
  const v = p.expr();
  if (p.pos < p.toks.length) fail(`unexpected input in \`${s}\``);
  if (!Number.isFinite(v.value)) fail(`\`${s}\` is not a finite number`);
  return v;
}

/** Evaluate an expression; `lookup` resolves parameter names. A number is evaluated as the text it writes as. */
export function evaluate(expr: string | number, lookup: Lookup, options: EvaluateOptions = {}): Result<Value> {
  return guard(() => evalIn(String(expr), lookup, defaultsForUnit(options.unit), options.members));
}

/** Evaluate an expression as a value of `kind` (mm, degrees, grams, mm³, mm² or a plain number): a unit-less result takes
 *  the unit of `options.unit`, else the kind's default unit. */
export function evaluateAs(expr: string | number, kind: Kind, lookup: Lookup, options: EvaluateOptions = {}): Result<number> {
  const d = defaultsForUnit(options.unit);
  return guard(() => toKindIn(evalIn(String(expr), lookup, d, options.members), kind, d));
}

/** Evaluate a count: a unit-less whole number. A value with a unit says how to fix it, and a fraction is refused rather
 *  than rounded to a different number of copies. */
export function evaluateCount(expr: string, lookup: Lookup): Result<number> {
  return guard(() => {
    const e = rustTrim(expr);
    const value = evalIn(e, lookup, DEFAULTS, undefined);
    const kind = kindOf(value);
    if (kind !== null && kind !== "unitless") {
      const named = !("error" in lookup(e));
      const subject = named ? `\`${e}\`` : "this expression";
      const remedy = named ? "set its Unit to none to use it as a count" : "use a unit-less expression as a count";
      fail(`${subject} is ${describe(value)} (${defaultUnit(kind)}); ${remedy}`);
    }
    const n = toKindIn(value, "unitless", DEFAULTS);
    // Allow float noise such as `10 / 3 * 3`, never a real fraction.
    if (!Number.isFinite(n) || Math.abs(n - rustRound(n)) > 1e-9) fail(`a count must be a whole number; \`${e}\` is ${rustDisplay(n)}`);
    return rustRound(n);
  });
}

/** One parameter to evaluate: name, expression and unit (`mm`, `in`, `deg`, empty…). */
export interface ParamDef {
  readonly name: string;
  readonly expression: string;
  readonly unit: string;
}

/** One parameter's value: its expression in its unit (an unknown unit is a length, as upstream), with the values of the
 *  parameters it reads from `lookup`. */
export function evaluateDef(def: ParamDef, lookup: Lookup): Result<Value> {
  return guard(() => evalDef(def, lookup));
}

function evalDef(def: ParamDef, lookup: Lookup): Value {
  const kind = unitInfo(def.unit)?.kind ?? "length";
  const d = defaultsForUnit(def.unit);
  return valueOfKind(kind, toKindIn(evalIn(def.expression, lookup, d, undefined), kind, d));
}

/** Most parameters that one parameter's error quotes (`` `a` has an error: `b` has an error: … ``). */
const MAX_QUOTED = 8;

/** The error `e` of a parameter, as the error of a parameter that reads it quotes it. `e` may quote the error of what its
 *  own parameter reads, and so on down a chain. Quoted whole each time, the errors of a long chain would grow with the
 *  square of its length, so an error quotes at most MAX_QUOTED parameters: the nearest ones, `…` for the ones left out,
 *  and the last one with its error, which is the one to fix. */
function quotedError(e: string): string {
  const QUOTE = "` has an error: ";
  const LEFT_OUT = "… ";
  // Where each parameter that `e` quotes starts in it, nearest first, and where they end.
  const starts: number[] = [];
  let at = 0;
  while (starts.length <= MAX_QUOTED && e.startsWith("`", at)) {
    const name = e.slice(at + 1);
    const end = name.indexOf(QUOTE);
    if (end < 0 || name.slice(0, end).includes("`")) break;
    starts.push(at);
    at += 1 + end + QUOTE.length;
  }
  const rest = e.slice(at);
  // The nearest ones that stay: one place is the quoting parameter's, one the last one's.
  const keep = MAX_QUOTED - 2;
  const nearest = e.slice(0, starts[keep] ?? at);
  if (rest.startsWith(LEFT_OUT) && starts.length > keep) return nearest + rest;
  if (!rest.startsWith(LEFT_OUT) && starts.length >= MAX_QUOTED) return nearest + LEFT_OUT + e.slice(starts.at(-1) ?? 0);
  return e;
}

/** The error of a loop of parameters: each of `names` reads the next, and the last reads the first. */
function circular(names: readonly string[]): string {
  // Every parameter of a loop keeps this message, so a longer loop names only its start: named whole, the messages of a
  // loop of n parameters would hold n² names.
  const MAX_NAMED = 513;
  const first = names[0] ?? "";
  const path = names.length > MAX_NAMED
    ? `${names.slice(0, 3).join(" → ")} → … → ${first} (${names.length} parameters)`
    : [...names, first].join(" → ");
  return `circular reference: ${path}${names.length === 1 ? " (a parameter can't use itself)" : ""}`;
}

/** Every parameter evaluated in dependency order: values by name and errors by name. A loop is named with its path
 *  (`circular reference: a → b → a`) in the error of each parameter in it; a parameter that reads one with an error says
 *  so (`` `b` has an error: … ``). `external` supplies names the definitions don't define (driven dimensions): what it
 *  answers for a name that is read is kept with the results, a value among the values and an error among the errors
 *  (a reader's error quotes it: `` `d2` has an error: … ``); undefined means it doesn't know the name either, which is
 *  then an unknown parameter. Of two definitions with one name, the last counts. */
export function evaluateParams(
  defs: readonly ParamDef[],
  external?: (name: string) => Value | { readonly error: string } | undefined,
): { values: Map<string, Value>; errors: Map<string, string> } {
  const done = new Map<string, Value>();
  const errors = new Map<string, string>();
  const index = new Map<string, ParamDef>();
  for (const p of defs) index.set(p.name, p);
  /** A parameter being worked out: the parameters its expression reads that are still to be read, the one being read,
   *  and the values of the ones read. */
  interface Open {
    readonly def: ParamDef;
    readonly reads: string[];
    reading: string;
    readonly vals: Map<string, Value>;
  }
  const start = (def: ParamDef): Open => ({ def, reads: references(def.expression).reverse(), reading: "", vals: new Map() });
  // The parameters being worked out, each read by the one before it, and each one's place in that list by its name. A
  // list rather than calls of a function, so a chain of parameters can be as long as the design holds.
  const open: Open[] = [];
  const place = new Map<string, number>();
  for (const p of defs) {
    if (done.has(p.name) || errors.has(p.name)) continue;
    const first = index.get(p.name);
    if (first === undefined) continue;
    place.set(first.name, 0);
    open.push(start(first));
    // What the parameter that the last of `open` reads came to, once it is known.
    let read: Result<Value> | null = null;
    for (let top = open.at(-1); top !== undefined; top = open.at(-1)) {
      if (read !== null) {
        const r: Result<Value> = read;
        read = null;
        if (r.ok) {
          top.vals.set(top.reading, r.value);
          top.reading = "";
        } else {
          // What it reads has an error, so it has that error too.
          errors.set(top.def.name, r.error);
          place.delete(top.def.name);
          open.pop();
          read = r;
          continue;
        }
      }
      const name = top.reads.pop();
      if (name === undefined) {
        const vals = top.vals;
        const r = guard(() => evalDef(top.def, (n) => vals.get(n) ?? { error: `unknown parameter \`${n}\`` }));
        if (r.ok) done.set(top.def.name, r.value);
        else errors.set(top.def.name, r.error);
        place.delete(top.def.name);
        open.pop();
        read = r;
        continue;
      }
      top.reading = name;
      const known = done.get(name);
      const error = errors.get(name);
      const def = index.get(name);
      if (known !== undefined) {
        read = { ok: true, value: known };
      } else if (error !== undefined) {
        read = { ok: false, error: `\`${name}\` has an error: ${quotedError(error)}` };
      } else if (def !== undefined) {
        const at = place.get(name);
        if (at !== undefined) {
          read = { ok: false, error: circular(open.slice(at).map((o) => o.def.name)) };
        } else {
          place.set(def.name, open.length);
          open.push(start(def));
        }
      } else {
        const answer = external?.(name);
        if (answer === undefined) {
          read = { ok: false, error: `unknown parameter \`${name}\`` };
        } else if ("error" in answer) {
          errors.set(name, answer.error);
          read = { ok: false, error: `\`${name}\` has an error: ${quotedError(answer.error)}` };
        } else {
          done.set(name, answer);
          read = { ok: true, value: answer };
        }
      }
    }
  }
  return { values: done, errors };
}

/** Dependency edges between parameters: each parameter with each parameter it reads. */
export function paramEdges(defs: readonly ParamDef[]): [user: string, used: string][] {
  const out: [string, string][] = [];
  for (const p of defs) for (const r of references(p.expression)) out.push([p.name, r]);
  return out;
}

/** The parameters whose definitions depend on each other in a loop. The loops are the groups of parameters that reach
 *  each other, found in one pass over the references (Tarjan's algorithm, without recursion). Of two definitions with one
 *  name, the last counts. */
export function cycles(defs: readonly ParamDef[]): Set<string> {
  const ids = new Map<string, number>();
  defs.forEach((p, i) => ids.set(p.name, i));
  const reads: number[][] = defs.map((p, i) =>
    ids.get(p.name) === i ? references(p.expression).flatMap((r) => { const to = ids.get(r); return to === undefined ? [] : [to]; }) : []);
  const UNSEEN = -1;
  const order: number[] = defs.map(() => UNSEEN);
  const low: number[] = defs.map(() => 0);
  const isOpen: boolean[] = defs.map(() => false);
  const group: number[] = [];
  const walk: [node: number, at: number][] = [];
  let next = 0;
  const bad = new Set<string>();
  for (const root of ids.values()) {
    if (order[root] !== UNSEEN) continue;
    walk.push([root, 0]);
    for (let top = walk.at(-1); top !== undefined; top = walk.at(-1)) {
      const [node, at] = top;
      if (at === 0) {
        order[node] = next;
        low[node] = next;
        next += 1;
        group.push(node);
        isOpen[node] = true;
      }
      const to = reads[node]?.[at];
      if (to !== undefined) {
        top[1] += 1;
        if (order[to] === UNSEEN) walk.push([to, 0]);
        else if (isOpen[to]) low[node] = Math.min(low[node] ?? 0, order[to] ?? 0);
        continue;
      }
      walk.pop();
      const parent = walk.at(-1);
      if (parent !== undefined) low[parent[0]] = Math.min(low[parent[0]] ?? 0, low[node] ?? 0);
      if (low[node] !== order[node]) continue;
      // `node` closes a group: a loop when it has several members or reads itself.
      const from = Math.max(group.lastIndexOf(node), 0);
      const looped = group.length - from > 1 || (reads[node] ?? []).includes(node);
      for (const member of group.splice(from)) {
        isOpen[member] = false;
        const name = defs[member]?.name;
        if (looped && name !== undefined) bad.add(name);
      }
    }
  }
  return bad;
}
