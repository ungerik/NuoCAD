// Parameter expressions (solidcraft crates/doc/src/expr.rs at b01cd9515700fedc2f2bc2051b472dc93859d65e): the cases are
// upstream's tests, with their oracle values and tolerances. Where upstream expects radians, the value here is the same
// angle in degrees (NuoCAD never holds radians: porting guide §5); those cases say so.

import { describe, expect, it } from "vitest";
import {
  cycles, definition, describe as describeValue, evaluate, evaluateAs, evaluateCount, evaluateParams, FUNCTIONS, isBareNumber,
  isLiteral, kindFromUnit, KINDS, kindOf, defaultUnit, paramEdges, paramNameProblem, references, renameReference, reservedKind,
  roundReported, toKind, unitInfo, unitProblem, UNITS, valueInUnit, valueOfKind, withoutFormulaMarker,
  thousandsSeparator, typedProblem,
  type Kind, type Lookup, type ParamDef, type Value,
} from "../src/ops/expr.js";

const length = (mm: number): Value => valueOfKind("length", mm);
const angle = (deg: number): Value => valueOfKind("angle", deg);
const mass = (g: number): Value => valueOfKind("mass", g);
const num = (x: number): Value => valueOfKind("unitless", x);

const unknown: Lookup = (n) => ({ error: `unknown ${n}` });
const none: Lookup = () => ({ error: "no parameters" });

/** Upstream's test lookup: width 40 mm, ang a quarter turn (90°), count 3. */
const look: Lookup = (n) => {
  switch (n) {
    case "width": return length(40);
    case "ang": return angle(90);
    case "count": return num(3);
    default: return { error: `unknown ${n}` };
  }
};

/** The expression as a value of kind `k`, or its error. */
function ev(s: string, k: Kind, lookup: Lookup = look): { ok: true; value: number } | { ok: false; error: string } {
  return evaluateAs(s, k, lookup);
}

/** The expression's value of kind `k`; fails the test with the error. */
function val(s: string, k: Kind, lookup: Lookup = look): number {
  const r = ev(s, k, lookup);
  if (!r.ok) throw new Error(`${s}: ${r.error}`);
  return r.value;
}

function err(s: string, k: Kind, lookup: Lookup = look): string {
  const r = ev(s, k, lookup);
  if (r.ok) throw new Error(`${s} evaluated to ${r.value}`);
  return r.error;
}

/** The expression's value with its dimension. */
function value(s: string, lookup: Lookup = look): Value {
  const r = evaluate(s, lookup);
  if (!r.ok) throw new Error(`${s}: ${r.error}`);
  return r.value;
}

const def = (name: string, expression: string, unit: string): ParamDef => ({ name, expression, unit });

describe("kinds and units", () => {
  it("lists every kind once, each with its own powers", () => {
    expect(new Set(KINDS).size).toBe(6);
    for (const k of KINDS) expect(kindOf(valueOfKind(k, 1.5))).toBe(k);
  });

  it("gives each kind a default unit of its own kind, read at its size", () => {
    expect([defaultUnit("mass"), defaultUnit("volume"), defaultUnit("area")]).toEqual(["kg", "mm³", "mm²"]);
    // A bare number of a kind is read in its default unit: what a value shows as and what a bare number means agree.
    const bare: Record<Kind, number> = { length: 1, angle: 1, unitless: 1, mass: 1000, volume: 1, area: 1 };
    for (const k of KINDS) expect(unitInfo(defaultUnit(k))).toEqual({ kind: k, size: bare[k] });
    expect(unitInfo("kg")).toEqual({ kind: "mass", size: 1000 });
    expect(kindFromUnit("m²")).toBe("area");
  });

  it("refuses an unknown unit naming every unit there is", () => {
    expect([unitProblem("kg"), unitProblem(""), unitProblem("degrees")]).toEqual([null, null, null]);
    const why = unitProblem("m3") ?? "";
    expect(why.startsWith("unknown unit `m3` (") && why.endsWith(" or none)")).toBe(true);
    const words = why.split(/[(, )]/);
    for (const [name] of UNITS) expect(words).toContain(name);
  });

  it("keeps angles in degrees: deg is 1, rad is 180/π, no radians in a value (NuoCAD)", () => {
    expect(unitInfo("deg")).toEqual({ kind: "angle", size: 1 });
    expect(unitInfo("°")).toEqual({ kind: "angle", size: 1 });
    expect(unitInfo("rad")?.size).toBeCloseTo(57.29577951308232, 12);
    expect(value("30 deg")).toEqual(angle(30));
    expect(val("1 rad", "angle")).toBeCloseTo(180 / Math.PI, 12);
    expect(valueInUnit(angle(180), "rad")).toBeCloseTo(Math.PI, 12);
    // A function's argument and result: sin(30 deg) and sin(30) (a bare number in degrees) are 0.5, asin(0.5) is 30°.
    expect(val("sin(30 deg)", "unitless")).toBeCloseTo(0.5, 12);
    expect(val("sin(30)", "unitless")).toBeCloseTo(0.5, 12);
    expect(val("asin(0.5)", "angle")).toBeCloseTo(30, 12);
    expect(val("acos(0)", "angle")).toBe(90);
  });
});

describe("evaluation", () => {
  it("if picks a branch and comparisons give one or zero", () => {
    expect(val("if(1, 5, 7)", "unitless")).toBe(5);
    expect(val("if(0, 5, 7)", "unitless")).toBe(7);
    expect(val("if(gt(width, 30 mm), 1 mm, 2 mm)", "length")).toBe(1);
    expect(val("if(lt(width, 30 mm), 1 mm, 2 mm)", "length")).toBe(2);
    expect(val("lt(1 cm, 11 mm) + ge(10 mm, 1 cm) + eq(0.1 + 0.2, 0.3) + ne(1, 2)", "unitless")).toBe(4);
    expect(val("le(2, 2) + gt(2, 2)", "unitless")).toBe(1);
    for (const bad of ["if(1, 2)", "if(1 mm, 2, 3)", "lt(1 mm, 2 deg)", "lt(1)", "eq(1, 2, 3)"]) expect(ev(bad, "unitless").ok, bad).toBe(false);
  });

  it("reads a decimal comma outside parentheses", () => {
    expect(val("2,5", "unitless")).toBe(2.5);
    expect(val("2,5 mm", "length")).toBe(2.5);
    expect(val("12,75mm + 0,25", "length")).toBe(13);
    expect(val("width / 2,5", "length")).toBe(16);
    expect(Math.abs(val("1,5e3 mm", "length") - 1500)).toBeLessThan(1e-9);
    // Upstream: 22.5° in radians, within 1e-12.
    expect(Math.abs(val("22,5 deg", "angle") - 22.5)).toBeLessThan(1e-12);
    // Inside parentheses a comma still separates a function's arguments.
    expect(val("max(1,2)", "unitless")).toBe(2);
    expect(val("max(1 mm, 3, 2)", "length")).toBe(3);
    // Plain parentheses have no arguments to separate, also inside a call.
    expect(val("(2,5)", "unitless")).toBe(2.5);
    expect(val("-(width-0,5)/2", "length")).toBe(-19.75);
    expect(val("(,5)", "unitless")).toBe(0.5);
    expect(val("(2 1/8,5)", "unitless")).toBe(2 / 8.5);
    expect(val("max((1,5), 1)", "unitless")).toBe(1.5);
    expect(val("(max(1,2))", "unitless")).toBe(2);
    // Not between two digits, or a second comma: still an error.
    for (const bad of ["2,", "2 ,5", "2, 5", "1,5,3", "1.5,3", ",5,3", ",5.3", "width ,5", "(1) ,5"]) expect(ev(bad, "unitless").ok, bad).toBe(false);
  });

  it("reads a leading decimal comma as a number", () => {
    expect(val(",5", "unitless")).toBe(0.5);
    expect(val(",5 mm", "length")).toBe(0.5);
    expect(val("-,5", "unitless")).toBe(-0.5);
    expect(val("2*,5", "unitless")).toBe(1);
    expect(val("width - ,25", "length")).toBe(39.75);
    expect(val("max(1,5)", "unitless")).toBe(5);
    expect(ev("max(,5; 2)", "unitless").ok, "inside parentheses a comma is a separator").toBe(false);
  });

  it("reads full-width digits and operators as ASCII", () => {
    expect(val("５", "unitless")).toBe(5);
    expect(val("１２．５ mm", "length")).toBe(12.5);
    expect(val("１２，５ mm", "length")).toBe(12.5);
    expect(val("（１＋２）＊３", "unitless")).toBe(9);
    expect(val("width／２－１", "length")).toBe(19);
    expect(val("２＾３ ％ ５", "unitless")).toBe(3);
    expect(val("max（１，２）", "unitless")).toBe(2);
    expect(val("２　１／８ in", "length")).toBe(2.125 * 25.4);
    expect(Math.abs(val("１e３ mm", "length") - 1000)).toBeLessThan(1e-9);
    expect(isBareNumber("－１２．５")).toBe(true);
    expect(isLiteral("１２．５ mm")).toBe(true);
    // Names and units keep their rules: full-width letters are no unit, and a full-width digit in a name stays the
    // name's, kept as typed when the expression is renamed.
    expect(ev("５ ｍｍ", "length").ok).toBe(false);
    expect(references("w１＋１")).toEqual(["w１"]);
    expect(renameReference("width＋１．５", "width", "w")).toBe("w＋１．５");
  });

  it("reads inch and foot marks", () => {
    expect(val('1"', "length")).toBe(25.4);
    expect(val("1″", "length")).toBe(25.4);
    expect(val("2'", "length")).toBe(609.6);
    expect(val("2′", "length")).toBe(609.6);
    expect(val('1/2"', "length")).toBe(12.7);
    expect(val('width + 1"', "length")).toBe(65.4);
    expect(val("2' + 3\"", "length")).toBe(685.8);
    // A mark alone is its unit alone, as `in` is.
    expect(ev('"', "length")).toEqual(ev("in", "length"));
  });

  // Upstream a_thousands_separator_is_refused_not_read_as_another_number (#35009): evaluating reads them as before, and
  // thousandsSeparator says what is wrong with them where a value is typed.
  it("names a thousands separator, which evaluating reads as another number", () => {
    for (const typed of ["1 000", "2 500", "12 345", "1 000 mm", "1\u00a0000", "1\u3000000", "width + 1 000", "max(1 000, 5)", "\uff12 500", "2 \uff15\uff10\uff10", "\uff11\uff12 345"]) {
      const why = thousandsSeparator(typed);
      expect(why, typed).toContain("multiplies");
      expect(why, typed).toContain("write the digits without a space");
    }
    expect(thousandsSeparator("1 000")).toBe("`1 000` multiplies 1 by 000 (0); for 1000 write the digits without a space, and use `*` to multiply");
    expect(thousandsSeparator("2 500")).toContain("`2 500` multiplies 2 by 500 (1000)");
    expect(thousandsSeparator("2 500.5 mm")).toContain("for 2500.5");
    expect(thousandsSeparator("1,000.5 mm")).toBe("bad number `1,000.5`: a number has one decimal mark, and no thousands separator");
    for (const typed of ["1,234.5", "1e3.5", "2,5.5 mm"]) expect(thousandsSeparator(typed), typed).toContain("one decimal mark");
    for (const [saved, worth] of [["1 000", 0], ["2 500", 1000], ["3 125", 375], ["1,000.5", 0.5]] as const) expect(val(saved, "unitless"), saved).toBe(worth);
    // What was a product on purpose stays one.
    for (const [typed, worth] of [["2 3", 6], ["10 5", 50], ["1 1000", 1000], ["1000 000", 0], ["2 * 500", 1000], ["1 / 000.5", 2], ["2 007/8", 2.875], ["1,000", 1], ["1.000", 1]] as const) {
      expect(val(typed, "unitless"), typed).toBe(worth);
      expect(thousandsSeparator(typed), typed).toBeNull();
    }
    expect(thousandsSeparator("1 $ 000")).toBeNull();
    // The value's own text given again is not typed, also where a dimension recorded it turned over.
    expect([typedProblem("1 100 mm", " 1 100 mm"), typedProblem("1 100 mm", "-(1 100 mm)")]).toEqual([null, null]);
    expect(typedProblem("1 200 mm", "1 100 mm")).toContain("for 1200");
  });

  // Upstream inverse_trig_of_a_ratio_that_is_one_up_to_rounding_is_the_edge (#34237).
  it("takes the edge for the inverse functions of a ratio that is one up to rounding", () => {
    for (const [e, degrees] of [["asin(76.2 mm / 3 in)", 90], ["asin(3 in / 76.2 mm)", 90], ["asin(-76.2 mm / 3 in)", -90], ["acos(76.2 mm / 3 in)", 0], ["acos(3 in / 76.2 mm)", 0], ["acos(-76.2 mm / 3 in)", 180], ["acos(1.0000000000000002)", 0]] as const) expect(Math.abs(val(e, "angle") - degrees), e).toBeLessThan(1e-9);
    expect(val("acosh(3 in / 76.2 mm)", "unitless")).toBe(0);
    for (const e of ["asin(1.000000001)", "acos(-1.000000001)"]) expect(err(e, "angle")).toContain("needs a number between -1 and 1");
    expect(err("acosh(0.999999999)", "unitless")).toContain("at least 1");
    expect(val("acos(0.999999)", "angle")).toBeGreaterThan(0);
  });

  // Upstream a_comparison_operator_is_refused_with_the_functions_that_compare (#36391).
  it("refuses a comparison operator with the functions that compare", () => {
    for (const bad of ["if(width > 30 mm, 1, 2)", "width < 3 mm", "width >= 3 mm", "width <> 3 mm", "width == 40 mm", "==40", "!count", "width != 3 mm"]) {
      const words = err(bad, "unitless").split(/[^a-zA-Z0-9]/);
      for (const f of ["gt", "lt", "ge", "le", "eq", "ne", "if"]) {
        expect(words, bad).toContain(f);
        expect(FUNCTIONS.some(([n]) => n === f), f).toBe(true);
      }
    }
    // Any other stray character, and a single `=`, keep the short refusal.
    expect(err("1 $ 2", "unitless")).toMatch(/unexpected `\$`$/);
    expect(err("2 = 3", "unitless")).toMatch(/unexpected `=`$/);
  });

  it("reads mixed numbers as one value", () => {
    expect(val('2 1/8"', "length")).toBe(2.125 * 25.4);
    expect(val("2 1/8 in", "length")).toBe(2.125 * 25.4);
    expect(val('3 7/16"', "length")).toBe(3.4375 * 25.4);
    expect(val("10 1/2mm", "length")).toBe(10.5);
    expect(val("width + 1 1/2", "length")).toBe(41.5);
    expect(val("max(2 1/8, 3)", "unitless")).toBe(3);
    // Inside parentheses a comma after the fraction separates arguments; outside, a comma between digits is a decimal
    // comma, which continues the number.
    expect(val("max(2 1/8,1)", "unitless")).toBe(2.125);
    expect(val("2 1/8,5", "unitless")).toBe(2 / 8.5);
    // Long numerators and denominators are compared as digits, not as rounded floats.
    expect(Math.abs(val("2 9007199254740992/9007199254740993", "unitless") - 3)).toBeLessThan(1e-12);
    expect(val("2 007/8", "unitless")).toBe(2.875);
    expect(val("-2 1/4", "unitless")).toBe(-2.25);
    // Not a proper fraction of whole numbers after a whole number: as before.
    for (const [s, v] of [["2 3/2", 3], ["2.5 1/2", 1.25], ["2 1/8.5", 2 / 8.5], ["2 1 / 8", 0.25], ["1/8", 0.125]] as const) expect(val(s, "unitless"), s).toBe(v);
    expect(ev("2 1/0", "unitless").ok).toBe(false);
  });

  it("binds a number and its unit into one quantity", () => {
    expect(val("10 mm / 2 mm", "unitless")).toBe(5);
    expect(val("10mm/2mm", "unitless")).toBe(5);
    expect(val("width / 4 mm", "unitless")).toBe(10);
    expect(val("6 mm / 2 mm * 3", "unitless")).toBe(9);
    expect(Math.abs(val("90 deg / 1 rad", "unitless") - Math.PI / 2)).toBeLessThan(1e-12);
    // Upstream: 40 × 60° in radians, within 1e-12.
    expect(Math.abs(val("(ang - 30 deg) / 1 rad * width", "length") - 40 * (60 * Math.PI / 180))).toBeLessThan(1e-12);
    expect(val("1 in / 1 mm", "unitless")).toBe(25.4);
    expect(val("2 1/2 in / 1 in", "unitless")).toBe(2.5);
    expect(val('1" / 1 mm', "unitless")).toBe(25.4);
    expect(val("-10 mm / 2 mm", "unitless")).toBe(-5);
    // A fraction of numbers right before a unit stays one value: half an inch.
    expect(val("1/2 in", "length")).toBe(12.7);
    expect(val('width + 3/4"', "length")).toBe(40 + 0.75 * 25.4);
    expect(val("1 in / 1/2 in", "unitless")).toBe(2);
    expect(val("10 / 2 mm", "length")).toBe(5);
    // After a division, a spaced-out `/` divides again: (width / 10) / 2 mm.
    expect(val("width / 10 / 2 mm", "unitless")).toBe(2);
    expect(val("width / -10 / 2 mm", "unitless")).toBe(-2);
    expect(val("width / 10/2 mm", "unitless")).toBe(8);
    // The unit keeps its own power, and an exponent stays a plain number.
    expect(val("sqrt(9 mm^2)", "length")).toBe(3);
    expect(val("8 mm^3 / 2 mm^2", "length")).toBe(4);
    expect(val("2^3 mm", "length")).toBe(8);
    // A number next to a name that is not a unit is a product.
    expect(val("2 width", "length")).toBe(80);
    // A unit alone, and a unit after a parenthesis.
    expect(val("width / mm", "unitless")).toBe(40);
    expect(val("(10 / 2) mm", "length")).toBe(5);
  });

  it("cancels every unit with a zero exponent", () => {
    const lookup: Lookup = (n) => (n === "width" ? length(40) : n === "count" ? num(3) : { error: `unknown ${n}` });
    for (const e of ["(2 mm)^0", "(2 deg)^0", "(2 kg)^0", "(2 mm^2)^0", "(2 mm^3)^0", "(2 kg / (1 mm)^3)^0", "pow(2 mm, 0)", "pow(2 kg, -0)", "width^(count - 3)", "2 mm^0"]) {
      expect(value(e, lookup), e).toEqual(num(e === "2 mm^0" ? 2 : 1));
    }
    for (const e of ["width^0.5", "width^1e-13", "width^-1e-13", "width^16", "width^-16", "width^(1/0)"]) expect(evaluate(e, lookup).ok, e).toBe(false);
  });

  it("does arithmetic with units", () => {
    expect(val("10", "length")).toBe(10);
    expect(Math.abs(val("90 deg", "angle") - 90)).toBeLessThan(1e-12);
    expect(val("10 mm", "length")).toBe(10);
    expect(val("1 in", "length")).toBe(25.4);
    expect(val("2 cm + 5", "length")).toBe(25);
    expect(val("width / 2 + 1", "length")).toBe(21);
    expect(val("width * count", "length")).toBe(120);
    expect(val("-(2+3)*2^2", "unitless")).toBe(-20);
    // Upstream: π/4, π/4 and π radians.
    expect(Math.abs(val("45", "angle") - 45)).toBeLessThan(1e-12);
    expect(Math.abs(val("ang / 2", "angle") - 45)).toBeLessThan(1e-12);
    expect(Math.abs(val("ang + 90", "angle") - 180)).toBeLessThan(1e-12);
    expect(Math.abs(val("sqrt((3 mm) ^ 2 + (4 mm) ^ 2)", "length") - 5)).toBeLessThan(1e-12);
    expect(Math.abs(val("sin(30)", "unitless") - 0.5)).toBeLessThan(1e-12);
    expect(Math.abs(val("2*pi", "unitless") - 2 * Math.PI)).toBeLessThan(1e-12);
    expect(val("max(1 mm, 3, 2)", "length")).toBe(3);
    expect(val("min(1 in, 30 mm)", "length")).toBe(25.4);
    expect(val("1e-3 m", "length")).toBe(1);
    expect(val("1 ft - 1 in", "length")).toBe(304.8 - 25.4);
    expect(Math.abs(val("atan2(1 mm, 1 mm)", "angle") - 45)).toBeLessThan(1e-12);
    expect(Math.abs(val("atan2(1; 1)", "angle") - 45)).toBeLessThan(1e-12);
    expect(Math.abs(val("exp(ln(5))", "unitless") - 5)).toBeLessThan(1e-12);
    expect(Math.abs(val("log(1000)", "unitless") - 3)).toBeLessThan(1e-12);
    // Hyperbolic functions: their definitions in exp, identities and inverses.
    expect(Math.abs(val("cosh(1.5) - (exp(1.5) + exp(-1.5)) / 2", "unitless"))).toBeLessThan(1e-12);
    expect(Math.abs(val("sinh(1.5) - (exp(1.5) - exp(-1.5)) / 2", "unitless"))).toBeLessThan(1e-12);
    expect(Math.abs(val("tanh(0.7) - sinh(0.7) / cosh(0.7)", "unitless"))).toBeLessThan(1e-12);
    expect(Math.abs(val("cosh(2) ^ 2 - sinh(2) ^ 2", "unitless") - 1)).toBeLessThan(1e-12);
    expect(Math.abs(val("asinh(sinh(1.25))", "unitless") - 1.25)).toBeLessThan(1e-12);
    expect(Math.abs(val("acosh(cosh(1.25))", "unitless") - 1.25)).toBeLessThan(1e-12);
    expect(Math.abs(val("atanh(tanh(0.5))", "unitless") - 0.5)).toBeLessThan(1e-12);
    expect(val("cosh(0) + sinh(0) + tanh(0) + asinh(0) + acosh(1) + atanh(0)", "unitless")).toBe(1);
    expect(val("floor(2.7) + ceil(0.2) + round(1.5) + abs(-1)", "unitless")).toBe(6);
    // Upstream: 1 and π/2 radians.
    expect(Math.abs(val("1 rad", "angle") - 180 / Math.PI)).toBeLessThan(1e-12);
    expect(Math.abs(val("acos(0)", "angle") - 90)).toBeLessThan(1e-12);
    expect(val("2 × 3 ÷ 4 − 1", "unitless")).toBe(0.5);
    expect(val("hypot(3 mm, 4 mm)", "length")).toBe(5);
    expect(val("7 % 4", "unitless")).toBe(3);
    expect(val("width^2 / width", "length")).toBe(40);
  });

  it("refuses units and numbers outside their domain in the hyperbolic functions", () => {
    for (const [e, says] of [
      ["cosh(2 mm)", "`cosh` needs a unit-less number"],
      ["tanh(30 deg)", "`tanh` needs a unit-less number"],
      ["acosh(0.5)", "`acosh` needs a number of at least 1"],
      ["atanh(1)", "`atanh` needs a number between -1 and 1"],
      ["atanh(-1.5)", "`atanh` needs a number between -1 and 1"],
    ] as const) {
      expect(err(e, "unitless")).toContain(says);
    }
  });

  it("gives 0 as the sign of zero", () => {
    for (const [e, want] of [["sign(0)", 0], ["sign(-0)", 0], ["sign(0 mm)", 0], ["sign(5)", 1], ["sign(-2 mm)", -1], ["sign(width - 40)", 0]] as const) {
      expect(val(e, "unitless"), e).toBe(want);
    }
  });

  it("rounds the number a person typed, not float noise", () => {
    for (const [e, want] of [["floor(3 in / 1 in)", 3], ["ceil(3 in / 1 in)", 3], ["trunc(3 in / 1 in)", 3], ["floor(-3 in / 1 in)", -3]] as const) {
      expect(val(e, "unitless"), e).toBe(want);
    }
    // In an inch parameter, a value is rounded in inches.
    for (const e of ["floor(3 in)", "ceil(3 in)", "trunc(3 in)", "round(3 in)"]) {
      const r = evaluateAs(e, "length", none, { unit: "in" });
      expect(r.ok && Math.abs(r.value - 76.2) < 1e-9, e).toBe(true);
    }
    // Upstream: 30° in radians, within 1e-9.
    expect(Math.abs(val("floor(30 deg)", "angle", none) - 30)).toBeLessThan(1e-9);
    // A real fraction still rounds the way its name says, however small, and large values keep working.
    for (const [e, want] of [
      ["floor(2.9999)", 2],
      ["ceil(3.0001)", 4],
      ["floor(100.99999995)", 100],
      ["ceil(100.00000005)", 101],
      ["floor(1000000000.7)", 1_000_000_000],
      ["ceil(1000000000.7)", 1_000_000_001],
      ["trunc(1000000000.7)", 1_000_000_000],
      ["round(1000000000.7)", 1_000_000_001],
      ["ceil(1e-16)", 1],
      ["floor(-1e-16)", -1],
      ["trunc(1e-16)", 0],
      ["trunc(-1e-16)", 0],
      ["round(1e-16)", 0],
      ["round(-1e-16)", 0],
      ["floor(1000000000000000.5)", 1_000_000_000_000_000],
    ] as const) {
      expect(val(e, "unitless") === want, `${e} gave ${val(e, "unitless")}`).toBe(true);
    }
    // Half away from zero, as Rust's f64::round.
    expect(val("round(-1.5)", "unitless")).toBe(-2);
  });

  it("says to divide by a length where a count gets a length", () => {
    const e = err("width / 2", "unitless");
    expect(e).toContain("expected a unit-less number, got a length");
    expect(e).toContain("divide by a length");
    expect(val("floor(width / (6 mm))", "unitless")).toBe(6);
    expect(err("45 deg", "unitless")).not.toContain("divide");
  });

  it("says to divide by a length where a length gets a squared one", () => {
    const e = err("width * width", "length");
    expect(e).toContain("expected a length, got an area");
    expect(e).toContain("divide by a length, e.g. `(L * L) / (1 mm)`, or set the parameter's Unit to none in Parameters");
    const cube = err("width ^ 3", "length");
    expect(cube).toContain("expected a length, got a volume");
    expect(cube).toContain("divide by a length");
    expect(err("45 deg", "length")).not.toContain("divide");
  });

  it("refuses what doesn't evaluate", () => {
    expect(ev("width + ang", "length").ok).toBe(false);
    expect(err("10 mm + 5 deg", "length")).toContain("cannot add a length and an angle");
    expect(err("width * width", "length")).toContain("expected a length");
    for (const bad of ["nope", "(1", "1 / 0", "", "1 $ 2"]) expect(ev(bad, "length").ok, bad).toBe(false);
    for (const bad of ["sqrt(-1)", "ln(0)", "sin(1 mm)", "10 ^ 400", "width ^ 1.5", "max()", "frob(1)"]) expect(ev(bad, "unitless").ok, bad).toBe(false);
    expect(ev("asin(2)", "angle").ok).toBe(false);
    expect(ev("atan2(1 mm, 1 deg)", "angle").ok).toBe(false);
    expect(ev("(".repeat(500) + "1" + ")".repeat(500), "length").ok).toBe(false);
    expect(ev("-".repeat(500), "length").ok).toBe(false);
    expect(ev("+".repeat(500), "length").ok).toBe(false);
    expect(ev("width*".repeat(100), "length").ok).toBe(false);
    expect(ev("2^".repeat(200) + "2", "unitless").ok).toBe(false);
    // A power of 16 times -8 is -128: refused, not a crash.
    expect(ev("((1 mm)^15 * 1 mm) ^ -8", "unitless").ok).toBe(false);
    expect(ev("((1 mm)^15 * 1 mm) ^ 8", "unitless").ok).toBe(false);
    // The wording of a few, which an agent reads.
    expect(err("1 / 0", "length")).toBe("division by zero");
    expect(err("", "length")).toBe("empty expression");
    expect(err("1 $ 2", "length")).toBe("unexpected `$`");
    expect(err("(1", "length")).toBe("missing `)`");
    expect(err("frob(1)", "unitless")).toBe("unknown function `frob`");
    expect(err("(".repeat(500) + "1" + ")".repeat(500), "length")).toBe("expression nested too deeply");
  });

  it("carries a mass power through arithmetic and checks it", () => {
    const lookup: Lookup = (n) => (n === "mass" ? mass(50) : n === "w" ? length(10) : { error: `unknown ${n}` });
    const v = (s: string): Value => value(s, lookup);
    expect(v("mass * 2 + mass")).toEqual(mass(150));
    expect(v("max(mass, 2 * mass)")).toEqual(mass(100));
    expect(v("abs(-mass)")).toEqual(mass(50));
    expect(v("(mass + mass / 5) % mass")).toEqual(mass(10));
    expect(v("sqrt(mass * mass)")).toEqual(mass(50));
    expect(v("mass / mass")).toEqual(num(1));
    expect(v("mass / w^3")).toEqual({ value: 0.05, dims: [-3, 0, 1] });
    expect(describeValue(v("mass / w^3"))).toBe("a value in length^-3·mass");
    expect(describeValue(v("mass * w"))).toBe("a value in length·mass");
    for (const bad of [
      "mass + w", "w - mass", "mass % w", "mod(w, mass)", "atan2(mass, w)", "hypot(w, mass)", "min(mass, w)", "max(w, mass)",
      "sin(mass)", "cos(mass)", "tan(mass)", "asin(mass)", "acos(mass)", "atan(mass)", "exp(mass)", "ln(mass)", "log(mass)",
      "log10(mass)", "sqrt(mass)", "sqrt(mass * w * w)", "mass ^ 0.5", "2 ^ mass", "pow(w, mass)",
    ]) {
      expect(evaluate(bad, lookup).ok, bad).toBe(false);
    }
    for (const [k, word] of [["length", "a length"], ["angle", "an angle"], ["unitless", "a unit-less number"]] as const) {
      const r = toKind(v("mass"), k);
      expect(r.ok ? "" : r.error).toContain(`expected ${word}`);
    }
    expect(v("mass ^ 15 / mass ^ 15")).toEqual(num(1));
    expect(evaluate("mass ^ 15 * mass * mass", lookup).ok).toBe(false);
    expect(evaluate("1 / mass ^ 15 / mass / mass", lookup).ok).toBe(false);
  });

  it("treats mass, volume and area as kinds", () => {
    const lookup: Lookup = (n) => (n === "mass" ? mass(50) : n === "w" ? length(10) : { error: `unknown ${n}` });
    const at = (s: string, k: Kind, unit?: string): number => {
      const r = unit === undefined ? evaluateAs(s, k, lookup) : evaluateAs(s, k, lookup, { unit });
      if (!r.ok) throw new Error(`${s}: ${r.error}`);
      return r.value;
    };
    expect(at("mass", "mass")).toBe(50);
    expect(at("w^3", "volume")).toBe(1000);
    expect(at("w * w * 2", "area")).toBe(200);
    expect(at("w^3 / w", "area")).toBe(100);
    expect(at("sqrt(w^2 * 4)", "length")).toBe(20);
    expect(at("(2 mm)^3 + 5", "volume"), "a bare number beside a volume is mm³").toBe(13);
    expect(at("w^2 + 5", "area")).toBe(105);
    // A bare mass is in kilograms, the unit a mass shows in.
    expect(at("3", "mass")).toBe(3000);
    expect(at("mass + 1", "mass")).toBe(1050);
    expect(at("mass % 0.03125", "mass")).toBe(18.75);
    expect(at("round(mass * 30)", "mass"), "rounded in kilograms: 1.5 kg to 2 kg").toBe(2000);
    for (const [s, k, got, word] of [
      ["mass", "length", "a mass", "a length"],
      ["w^3", "length", "a volume", "a length"],
      ["w^2", "volume", "an area", "a volume"],
      ["w", "area", "a length", "an area"],
      ["w^3", "unitless", "a volume", "a unit-less number"],
      ["mass * w", "mass", "a value in length·mass", "a mass"],
    ] as const) {
      const r = evaluateAs(s, k, lookup);
      expect(r.ok ? "" : r.error, s).toContain(`expected ${word}, got ${got}`);
    }
    for (const k of KINDS) {
      expect(kindOf(valueOfKind(k, 1.5))).toBe(k);
      expect(toKind(valueOfKind(k, 1.5), k)).toEqual({ ok: true, value: 1.5 });
    }
    // In a gram parameter (and cm³, cm²), bare numbers are in its unit.
    expect(at("2", "mass", "g")).toBe(2);
    expect(at("mass + 1", "mass", "g")).toBe(51);
    expect(at("max(mass, 60)", "mass", "g")).toBe(60);
    expect(at("round(mass / 3)", "mass", "g"), "rounded in grams").toBe(17);
    expect(at("w^3 + 2", "volume", "cm³")).toBe(3000);
    expect(at("w^2 + 2", "area", "cm²")).toBe(300);
    expect(at("w + 1", "length", "g"), "a length keeps its own").toBe(11);
    // A value is shown in a unit of its own kind only.
    expect(valueInUnit(mass(500), "deg")).toBe(500);
    expect(valueInUnit(length(500), "cm")).toBe(50);
  });

  it("reads mass, volume and area units, with superscripts for the powers", () => {
    const near = (s: string, k: Kind, want: number): void => {
      const got = val(s, k, unknown);
      expect(Math.abs(got - want) <= 1e-12 * Math.max(Math.abs(want), 1), `${s}: ${got}, not ${want}`).toBe(true);
    };
    near("50 g", "mass", 50);
    near("0.5 kg", "mass", 500);
    near("1 lb", "mass", 453.592_37);
    near("1 kg + 500 g", "mass", 1500);
    near("max(1 kg, 900 g)", "mass", 1000);
    near("min(1 lb, 500 g)", "mass", 453.592_37);
    near("2 * 1,5 kg", "mass", 3000);
    near("500 ml", "volume", 500_000);
    near("1 ml - 1 cm³", "volume", 0);
    near("2 cm³", "volume", 2000);
    near("2 cm^3", "volume", 2000);
    near("1 m³", "volume", 1e9);
    near("3 mm³ + 2", "volume", 5);
    near("10 cm * 10 cm * 10 cm", "volume", 1e6);
    near("1.5 m²", "area", 1.5e6);
    near("3 cm²", "area", 300);
    near("2mm²", "area", 2);
    near("1 m² / 1 m", "length", 1000);
    near("sqrt(4 cm²)", "length", 20);
    near("1 m³ / 1 m²", "length", 1000);
    // A density times a volume is a mass: steel, 7.85 g/cm³, in a 10 mm cube.
    near("7.85 g/cm^3 * (10 mm)^3", "mass", 7.85);
    near("7.85 g/cm³ * 1 cm³", "mass", 7.85);
    expect(describeValue(value("7.85 g/cm³", unknown))).toBe("a value in length^-3·mass");
    expect(isLiteral("50 g") && isLiteral("-2 m²") && !isBareNumber("50 g")).toBe(true);
    expect(references("2 g + kg * lb + g2")).toEqual(["g2"]);
    expect(Math.abs(valueInUnit(mass(500), "kg") - 0.5)).toBeLessThan(1e-12);
    expect(Math.abs(valueInUnit(mass(453.592_37), "lb") - 1)).toBeLessThan(1e-12);
    expect(valueInUnit(valueOfKind("volume", 2e9), "m³")).toBe(2);
    expect(valueInUnit(valueOfKind("area", 300), "cm²")).toBe(3);
    expect(valueInUnit(mass(500), "mm³")).toBe(500);
  });

  it("refuses a mass, volume or area unit beside another kind", () => {
    for (const bad of [
      "1 g + 1 mm", "1 g - 1 mm", "1 g % 1 mm", "mod(1 g, 1 mm)", "atan2(1 g, 1 mm)", "hypot(1 g, 1 mm)", "min(1 g, 1 mm)",
      "max(1 mm, 1 kg)", "1 g + 1 deg", "1 ml + 1 mm²", "1 mm² + 1 mm", "1 m³ + 1 kg", "sin(1 g)", "cos(1 ml)", "tan(1 m²)",
      "asin(1 g)", "acos(1 g)", "atan(1 g)", "exp(1 g)", "ln(1 kg)", "log(1 lb)", "log10(1 g)", "sqrt(1 g)", "sqrt(1 ml)",
      "1 g ^ 0.5", "2 ^ (1 g)", "pow(2, 1 ml)", "(1 kg)^9 * (1 kg)^8",
    ]) {
      expect(evaluate(bad, unknown).ok, bad).toBe(false);
    }
    for (const [s, k, got, word] of [
      ["1 g", "length", "a mass", "a length"],
      ["1 g * 1 mm", "length", "a value in length·mass", "a length"],
      ["1 ml", "length", "a volume", "a length"],
      ["1 mm²", "volume", "an area", "a volume"],
      ["1 m²", "length", "an area", "a length"],
      ["1 kg", "angle", "a mass", "an angle"],
      ["1 kg", "unitless", "a mass", "a unit-less number"],
      ["1 mm", "mass", "a length", "a mass"],
    ] as const) {
      expect(err(s, k), s).toContain(`expected ${word}, got ${got}`);
    }
  });

  it("refuses a mass, a volume and an area as a count, saying which it got", () => {
    const vals = new Map([["weight", mass(50)], ["copies", num(3)]]);
    const lookup: Lookup = (n) => vals.get(n) ?? { error: `unknown parameter \`${n}\`` };
    expect(evaluateCount("copies * 2", lookup)).toEqual({ ok: true, value: 6 });
    for (const [s, says] of [
      ["weight", "`weight` is a mass (kg); set its Unit to none"],
      ["2 kg", "this expression is a mass (kg)"],
      ["(2 mm)^3", "this expression is a volume (mm³)"],
      ["2 mm * 2 mm", "this expression is an area (mm²)"],
    ] as const) {
      const r = evaluateCount(s, lookup);
      expect(r.ok ? "" : r.error, s).toContain(says);
    }
    const r = evaluateCount("7 / 2", lookup);
    expect(r.ok ? "" : r.error).toBe("a count must be a whole number; `7 / 2` is 3.5");
  });

  it("gives trig at a whole number of quarter turns exactly", () => {
    const v = (e: string): number => value(e, none).value;
    for (const [e, want] of [
      ["sin(0 deg)", 0], ["sin(90 deg)", 1], ["sin(180 deg)", 0], ["sin(180°)", 0], ["sin(270 deg)", -1], ["sin(360 deg)", 0],
      ["sin(-90 deg)", -1], ["sin(-180 deg)", 0], ["sin(180)", 0], ["sin(1 rad * pi)", 0], ["cos(0 deg)", 1], ["cos(90 deg)", 0],
      ["cos(180 deg)", -1], ["cos(270 deg)", 0], ["cos(360 deg)", 1], ["cos(-90 deg)", 0], ["cos(pi / 2 * 1 rad)", 0],
      ["cos(1 rad * pi)", -1], ["sin(720 deg)", 0], ["sin(450 deg)", 1], ["sin(36000 deg)", 0], ["tan(0 deg)", 0],
      ["tan(180 deg)", 0], ["tan(-360 deg)", 0], ["ceil(sin(180 deg))", 0], ["ceil(cos(90 deg))", 0], ["floor(sin(-180 deg))", 0],
    ] as const) {
      expect(v(e) === want, `${e} gave ${v(e)}`).toBe(true);
    }
    // Any other angle keeps the library result, including one a hair off a quarter turn and an angle too large for a
    // quarter turn to be told from its neighbours.
    const rad = (deg: number): number => deg * (Math.PI / 180);
    for (const [e, x] of [
      ["sin(30 deg)", Math.sin(rad(30))],
      ["cos(60 deg)", Math.cos(rad(60))],
      ["tan(45 deg)", Math.tan(rad(45))],
      ["sin(180.0000001 deg)", Math.sin(rad(180.0000001))],
      ["cos(89.9999 deg)", Math.cos(rad(89.9999))],
      ["sin(1e-20 deg)", Math.sin(rad(1e-20))],
      ["tan(90 deg)", Math.tan(rad(90))],
      ["tan(270 deg)", Math.tan(rad(270))],
      ["sin(1e15 deg)", Math.sin(rad(1e15))],
    ] as const) {
      expect(v(e), e).toBe(x);
    }
  });

  it("ignores float noise in the quotient of mod", () => {
    const rem = (e: string): number => value(e, none).value;
    for (const e of ["3 in % 1 in", "mod(3 in, 0.5 in)", "mod(-3 in, 1 in)", "mod(76.2 mm, 1 in)", "mod(0.3, 0.1)", "mod(1, 0.1)", "mod(7 mm, 0.7 mm)", "mod(0.9 rad, 0.3 rad)", "mod(3 in, -1 in)"]) {
      expect(rem(e), e).toBe(0);
    }
    // A real remainder is untouched, including a tiny one and one against a huge quotient.
    for (const [e, want] of [
      ["mod(7, 3)", 1],
      ["mod(-1, 3)", 2],
      ["mod(5, -3)", 2],
      ["mod(3.0000001, 1)", 3.0000001 % 1],
      ["mod(1e20, 3)", ((1e20 % 3) + 3) % 3],
      ["mod(2.5 in, 1 in)", 12.7],
      ["mod(1e-9, 3)", 1e-9],
    ] as const) {
      expect(Math.abs(rem(e) - want) < 1e-9 * Math.max(Math.abs(want), 1), `${e} gave ${rem(e)}`).toBe(true);
    }
  });

  it("reads feet and inches written together as one length", () => {
    const inch = 25.4;
    for (const [s, inches] of [
      ["5'3\"", 63], ["5' 3\"", 63], ["5 ft 3 in", 63], ["5 ft 3 inch", 63], ["5 ft 3 1/2 inch", 63.5], ["5 ft 1/2 inch", 60.5],
      ["5′3″", 63], ["5' 3 1/2\"", 63.5], ["5' 1/2\"", 60.5], ["-5'3\"", -63], ["2 * 5'3\"", 126], ["5'3\" + 1\"", 64], ["1 1/2' 6\"", 24],
    ] as const) {
      expect(Math.abs(val(s, "length") - inches * inch), s).toBeLessThan(1e-9);
    }
    expect(Math.abs(val("5'3\" / 1\"", "unitless") - 63)).toBeLessThan(1e-9);
    // A sign between them subtracts, a bare number or another unit after the feet multiplies, and inches with a power
    // are an area.
    expect(Math.abs(val("5' - 3\"", "length") - 57 * inch)).toBeLessThan(1e-9);
    expect(val("5' 3", "length")).toBe(5 * 304.8 * 3);
    expect(ev("5' 3 mm", "length").ok).toBe(false);
    expect(value("5' 3\"^2", none).dims[0]).toBe(3);
  });

  it("never crashes on hostile input", () => {
    const alphabet = [..."0123456789.eE+-*/^(),;% abcdmnpitrsgxwkl_°×÷−µ²³\u0000\u007fé\"'"];
    const words = ["width", "sin(", "atan2(", "mm", "deg", "pi", "1e308", "1e-400", "(", ")", "^", "max(", "in", "count", ",", "g", "kg", "lb", "ml", "cm³", "m²", "mm³"];
    const mask = (1n << 64n) - 1n;
    let seed = 0x9e37_79b9_7f4a_7c15n;
    const rnd = (): bigint => {
      seed ^= (seed << 13n) & mask;
      seed ^= seed >> 7n;
      seed ^= (seed << 17n) & mask;
      return seed;
    };
    const pick = <T>(xs: readonly T[]): T => xs[Number(rnd() % BigInt(xs.length))] as T;
    for (let round = 0; round < 20_000; round++) {
      const n = Number(rnd() % 40n);
      let s = "";
      for (let i = 0; i < n; i++) s += rnd() % 4n === 0n ? pick(words) : pick(alphabet);
      for (const k of KINDS) evaluateAs(s, k, look);
      references(s);
      renameReference(s, "width", "w2");
      isLiteral(s);
    }
  });
});

describe("parameters", () => {
  it("evaluates in dependency order and names a loop with its path", () => {
    const { values, errors } = evaluateParams([def("b", "a * 2", "mm"), def("a", "10 mm", "mm"), def("x", "y", "mm"), def("y", "z + 1", "mm"), def("z", "x", "mm")]);
    expect(values.get("b")?.value).toBe(20);
    expect(errors.has("x") && errors.has("y") && errors.has("z")).toBe(true);
    expect(errors.get("x")).toContain("circular reference: x → y → z → x");
    expect(references("2*width + sin(ang) + 3 mm + pi")).toEqual(["width", "ang"]);
    expect(evaluateParams([def("s", "s", "mm")]).errors.get("s")).toContain("s → s");
  });

  it("quotes the nearest parameters and the last of a long chain behind an error", () => {
    const chain = (n: number): ParamDef[] => Array.from({ length: n }, (_, i) => def(`p${i}`, i === 0 ? "nosuch" : `p${i - 1}`, "mm"));
    const cause = "`p0` has an error: unknown parameter `nosuch`";
    const quoted = (from: number, to: number): string => Array.from({ length: from - to + 1 }, (_, k) => `\`p${from - k}\` has an error: `).join("");
    const nine = evaluateParams(chain(9)).errors;
    expect(nine.get("p0")).toBe("unknown parameter `nosuch`");
    expect(nine.get("p3")).toBe(quoted(2, 1) + cause);
    expect(nine.get("p8"), "eight parameters are quoted whole").toBe(quoted(7, 1) + cause);
    const { values, errors } = evaluateParams(chain(4000));
    expect(values.size).toBe(0);
    expect(errors.get("p9")).toBe(`${quoted(8, 2)}… ${cause}`);
    expect(errors.get("p3999")).toBe(`${quoted(3998, 3992)}… ${cause}`);
    expect(Math.max(...[...errors.values()].map((e) => e.length))).toBeLessThan(250);
  });

  it("evaluates a long chain whichever end is listed first, and names a long loop briefly", () => {
    const n = 20_000;
    const chain = Array.from({ length: n }, (_, i) => def(`p${i}`, i + 1 < n ? `p${i + 1} + 1 mm` : "1 mm", "mm"));
    const forward = evaluateParams(chain);
    expect(forward.errors.size).toBe(0);
    expect(forward.values.get("p0")?.value).toBe(n);
    expect(evaluateParams([...chain].reverse())).toEqual(forward);
    const looped = chain.map((d, i) => (i === n - 1 ? def(d.name, "p0", "mm") : d));
    const loop = evaluateParams(looped);
    expect(loop.values.size).toBe(0);
    expect(loop.errors.size).toBe(n);
    expect(loop.errors.get("p7")).toBe(`circular reference: p0 → p1 → p2 → … → p0 (${n} parameters)`);
    // A loop of 513 still names every parameter of it.
    const short = Array.from({ length: 513 }, (_, i) => def(`q${i}`, `q${(i + 1) % 513}`, "mm"));
    const path = Array.from({ length: 514 }, (_, i) => `q${i % 513}`);
    expect(evaluateParams(short).errors.get("q9")).toBe(`circular reference: ${path.join(" → ")}`);
  });

  it("reads bare numbers in each parameter's unit", () => {
    const { values: v, errors: e } = evaluateParams([
      def("a", "2", "in"),
      def("b", "a + 1", "in"),
      def("c", "b", "mm"),
      def("t", "0.5", "rad"),
      def("u", "t + 1", "rad"),
      def("k", "3", ""),
      def("bad", "a + t", "mm"),
      def("mixed", "1 in + 2", "mm"),
    ]);
    const get = (n: string): Value => v.get(n) ?? num(Number.NaN);
    expect(Math.abs(get("a").value - 50.8)).toBeLessThan(1e-9);
    expect(Math.abs(get("b").value - 76.2)).toBeLessThan(1e-9);
    expect(Math.abs(get("c").value - 76.2)).toBeLessThan(1e-9);
    // Upstream: 1.5 rad within 1e-12; here the angle is in degrees, so it is read back in rad.
    expect(Math.abs(valueInUnit(get("u"), "rad") - 1.5)).toBeLessThan(1e-12);
    expect(get("k")).toEqual(num(3));
    expect(e.get("bad")).toContain("cannot add");
    expect(Math.abs(get("mixed").value - 27.4)).toBeLessThan(1e-9);
    expect(Math.abs(valueInUnit(get("b"), "in") - 3)).toBeLessThan(1e-12);
    expect(Math.abs(valueInUnit(angle(180), "deg") - 180)).toBeLessThan(1e-9);
  });

  it("reads bare numbers of mass, volume and area parameters in their units", () => {
    const { values: v, errors: e } = evaluateParams([
      def("mass", "2", "kg"),
      def("half", "mass / 2 + 1", "kg"),
      def("r", "round(2.4 kg)", "kg"),
      def("grams", "mass", "g"),
      def("v", "5", "cm³"),
      def("box", "(1 cm)^3 + 1", "cm³"),
      def("a", "2", "m²"),
      def("pounds", "1", "lb"),
      def("bad", "mass + 1 mm", "kg"),
      def("wrong", "1 kg", "mm"),
    ]);
    expect(v.get("mass")).toEqual(mass(2000));
    expect(v.get("half"), "1 kg + 1 kg").toEqual(mass(2000));
    expect(v.get("r"), "rounded in kilograms").toEqual(mass(2000));
    expect(v.get("grams")).toEqual(mass(2000));
    expect(v.get("v")).toEqual(valueOfKind("volume", 5000));
    expect(v.get("box")).toEqual(valueOfKind("volume", 2000));
    expect(v.get("a")).toEqual(valueOfKind("area", 2e6));
    expect(v.get("pounds")).toEqual(mass(453.592_37));
    expect(e.get("bad")).toContain("cannot add a mass and a length");
    expect(e.get("wrong")).toContain("expected a length, got a mass");
    expect(valueInUnit(v.get("half") ?? num(0), "kg")).toBe(2);
  });

  it("follows every change of an expression or a unit", () => {
    const mm = (v: Map<string, Value>, n: string): number | undefined => v.get(n)?.value;
    const defs = [def("a", "10 mm", "mm"), def("b", "a * 2", "mm"), def("c", "5", "mm")];
    const first = evaluateParams(defs).values;
    expect([mm(first, "a"), mm(first, "b"), mm(first, "c")]).toEqual([10, 20, 5]);
    const edited = evaluateParams([def("a", "12 mm", "mm"), ...defs.slice(1)]).values;
    expect([mm(edited, "a"), mm(edited, "b")]).toEqual([12, 24]);
    expect(evaluateParams(defs).values, "back as it was").toEqual(first);
    expect(evaluateParams([...defs.slice(0, 2), def("c", "5", "in")]).values.get("c")?.value).toBe(127);
    expect(evaluateParams([...defs.slice(0, 2), def("c", "bad +", "mm")]).errors.has("c")).toBe(true);
  });

  it("reads a qualified parameter as one reference, and a point's coordinate as none", () => {
    const e = "servo.width + 2 * servo.mounting.hole + .5 mm + servo.width";
    expect(references(e)).toEqual(["servo.width", "servo.mounting.hole"]);
    expect(renameReference(e, "width", "other")).toBe(e);
    const mixed = "servo.width + servo.x + line.start.y";
    expect(references(mixed)).toEqual(["servo.width"]);
    expect(renameReference(mixed, "servo.width", "pcb.width")).toBe("pcb.width + servo.x + line.start.y");
    const { values, errors } = evaluateParams([def("servo.width", "2.5 cm", "mm"), def("servo.mounting.hole", "1 mm", "mm"), def("answer", e, "mm")]);
    expect(errors.size).toBe(0);
    expect(values.get("answer")).toEqual(length(52.5));
    expect(evaluateParams([def("a.width", "b.width", "mm"), def("b.width", "a.width", "mm")]).errors.size).toBe(2);
    expect(definition("servo.width = 1")).toEqual({ name: "servo.width", expression: "1" });
    for (const bad of ["servo.", "servo..width", ".servo.width", "servo.missing"]) expect(evaluate(bad, () => ({ error: "unknown" })).ok, bad).toBe(false);
    // A point's coordinate is refused outside a sketch point's expression, and read where the caller gives them.
    const r = evaluate("p1.x + 1", unknown);
    expect(r.ok ? "" : r.error).toBe("a point's coordinate is only available in a sketch point's expression");
    expect(evaluate("l1.start.x + 1", unknown, { members: (p, m) => (p === "l1.start" && m === "x" ? length(4) : { error: "no" }) })).toEqual({ ok: true, value: length(5) });
  });

  it("supplies names it doesn't define from the external lookup (NuoCAD)", () => {
    const external: Lookup = (n) => (n === "d1" ? length(30) : n === "d2" ? { error: "driven dimension d2 is not solved" } : { error: `unknown parameter \`${n}\`` });
    const { values, errors } = evaluateParams([def("half", "d1 / 2", "mm"), def("other", "d2 + 1", "mm"), def("own", "1 mm", "mm")], external);
    expect(values.get("half")).toEqual(length(15));
    expect(values.get("d1")).toEqual(length(30));
    expect(errors.get("d2")).toBe("driven dimension d2 is not solved");
    expect(errors.get("other")).toBe("`d2` has an error: driven dimension d2 is not solved");
    expect(values.get("own")).toEqual(length(1));
    // A name the lookup doesn't know either is an unknown parameter, kept nowhere.
    const some = evaluateParams([def("x", "nosuch + 1", "mm")], (n) => (n === "d1" ? length(30) : undefined));
    expect(some.errors.get("x")).toBe("unknown parameter `nosuch`");
    expect(some.errors.has("nosuch")).toBe(false);
  });

  it("finds the parameters of loops and the edges between parameters", () => {
    const defs = [def("b", "a * 2", "mm"), def("a", "10 mm", "mm"), def("x", "y", "mm"), def("y", "z + 1", "mm"), def("z", "x", "mm"), def("s", "s", "mm"), def("t", "x", "mm")];
    expect(cycles(defs)).toEqual(new Set(["x", "y", "z", "s"]));
    expect(paramEdges(defs)).toEqual([["b", "a"], ["x", "y"], ["y", "z"], ["z", "x"], ["s", "s"], ["t", "x"]]);
    const long = Array.from({ length: 20_000 }, (_, i) => def(`p${i}`, `p${(i + 1) % 20_000}`, "mm"));
    expect(cycles(long).size).toBe(20_000);
    expect(cycles(long.slice(0, -1)).size).toBe(0);
  });
});

describe("names, literals and renames", () => {
  it("renames references and tells literals", () => {
    expect(renameReference("width*2 + widths + width(1) + sin(width)", "width", "w")).toBe("w*2 + widths + width(1) + sin(w)");
    expect(renameReference("10 mm", "mm", "x")).toBe("10 mm");
    expect(isLiteral("20") && isLiteral("-1.5 in") && isLiteral("3 deg")).toBe(true);
    expect(isLiteral("d1") || isLiteral("2 * 3") || isLiteral("2 width")).toBe(false);
    expect(isBareNumber(" -1.5 ") && isBareNumber("+2") && !isBareNumber("20 mm") && !isBareNumber("(2)")).toBe(true);
    // A leading `=` only marks a formula: `=5` is the bare number `5`, not `==5`.
    expect(isBareNumber("=5") && isBareNumber(" = -1.5") && !isBareNumber("=5 mm") && !isBareNumber("==5") && !isBareNumber("=d3")).toBe(true);
    expect([withoutFormulaMarker("=w / 2"), withoutFormulaMarker("  =w"), withoutFormulaMarker(" w")]).toEqual(["w / 2", "w", " w"]);
  });

  it("keeps a renamed name apart from the number before it", () => {
    expect(renameReference("2x", "x", "e3")).toBe("2 e3");
    expect(renameReference("2x + 1.5x", "x", "E3")).toBe("2 E3 + 1.5 E3");
    expect(renameReference("2x+1", "x", "e")).toBe("2 e+1");
    expect(renameReference("2 1/8x-1", "x", "e")).toBe("2 1/8 e-1");
    // Nothing would join: a space is there, no number is before it, or the name can't be an exponent.
    expect(renameReference("2 x + (2)x + x", "x", "e3")).toBe("2 e3 + (2)e3 + e3");
    expect(renameReference("2x + 2x*3", "x", "edge")).toBe("2edge + 2edge*3");
    expect(renameReference("2x + 1", "x", "e")).toBe("2e + 1");
    const worth = (s: string, name: string): { ok: true; value: number } | { ok: false; error: string } => {
      const r = evaluate(s, (n) => (n === name ? num(7) : { error: `unknown parameter \`${n}\`` }));
      return r.ok ? { ok: true, value: r.value.value } : r;
    };
    // Before a sign alone, `e` is no exponent, but a mixed number stops being one there: `2 1/8e+e` is 2 × 1/8 × e + e.
    expect(renameReference("2 1/8e+e", "e", "E")).toBe("2 1/8E+E");
    expect([worth("2 1/8e+e", "e"), worth("2 1/8E+E", "E")]).toEqual([{ ok: true, value: 8.75 }, { ok: true, value: 8.75 }]);
    expect(renameReference("2 1/8x+x", "x", "e")).toBe("2 1/8 e+e");
    expect([worth("2 1/8x+x", "x"), worth("2 1/8 e+e", "e")]).toEqual([{ ok: true, value: 21.875 }, { ok: true, value: 21.875 }]);
    expect(renameReference("2e+e", "e", "e3")).toBe("2 e3+e3");
    for (const [typed, to] of [["2x", "e3"], ["2x + 1", "E3"], ["2x+1", "e"], ["2x-1", "e"], ["2.x", "e3"], ["1,5x", "e2"], ["2 1/8x", "e3"], ["2 1/8x+1", "e"], ["2x^2", "e2"], ["２x", "e3"]] as const) {
      const renamed = renameReference(typed, "x", to);
      expect(worth(renamed, to), `${typed} renamed to ${renamed}`).toEqual(worth(typed, "x"));
      expect(worth(typed, "x").ok, typed).toBe(true);
    }
  });

  it("splits a definition on a name and an equals sign", () => {
    for (const [text, name, expression] of [
      ["w = 20", "w", "20"],
      ["w=20", "w", "20"],
      ["  w  =  20 mm ", "w", "20 mm"],
      ["w = (a + b) / 2", "w", "(a + b) / 2"],
      ["w = 2 * (3 + sin(45 deg))", "w", "2 * (3 + sin(45 deg))"],
      ["w = 1 in - 5.4 mm", "w", "1 in - 5.4 mm"],
      ["_w1 = 1", "_w1", "1"],
      ["szerokość = 20", "szerokość", "20"],
      ["#w = 20", "w", "20"],
      ["  #w=20 mm", "w", "20 mm"],
      ["mm = 5", "mm", "5"],
      ["w = a = 3", "w", "a = 3"],
      ["w =", "w", ""],
      ["w = ", "w", ""],
    ] as const) {
      expect(definition(text), text).toEqual({ name, expression });
    }
    for (const text of ["20", "20 mm", "width / 2", "= 20", "=", "", "2w = 3", "a b = 3", "a-b = 3", "w.x = 3", "(w) = 3", "-w = 3", "# = 3", "#= 3", "##w = 3", "# w = 3", "#2w = 3", "#w", "w == 3"]) {
      expect(definition(text), text).toBeNull();
    }
  });

  it("evaluates a definition as its expression", () => {
    const lookup: Lookup = (n) => (n === "a" ? length(4) : { error: `unknown parameter \`${n}\`` });
    expect(evaluateAs("w = 20", "length", lookup)).toEqual({ ok: true, value: 20 });
    expect(evaluateAs("#w = a * 2", "length", lookup)).toEqual({ ok: true, value: 8 });
    expect(evaluateAs("szerokość=1 in", "length", lookup)).toEqual({ ok: true, value: 25.4 });
    expect(references("w = a + b")).toEqual(["a", "b"]);
    expect(references("w = 3")).toEqual([]);
    expect(renameReference("w = a * 2", "a", "len")).toBe("w = len * 2");
    expect(renameReference("a = a * 2", "a", "len")).toBe("a = len * 2");
    expect(isLiteral("w = 20") || isBareNumber("w = 20")).toBe(false);
    expect(err("w = w", "length", lookup)).toContain("unknown parameter `w`");
    expect(err("w =", "length", lookup)).toContain("`w =` needs a value after the `=`");
    for (const bad of ["w = = 3", "2 = 3", "w == 3", "w = 3 = 4", "= 5 ="]) expect(ev(bad, "length", lookup).ok, bad).toBe(false);
  });

  it("reads a micrometre with either mu", () => {
    for (const [e, want] of [["5 \u03bcm", 0.005], ["5 \u00b5m", 0.005], ["5\u03bcm + 1 um", 0.006], ["1 mm / 1 \u03bcm", 1000]] as const) {
      const v = value(e, none);
      expect(Math.abs(v.value - want), e).toBeLessThan(1e-12);
    }
    expect(unitInfo("\u03bcm")).toEqual(unitInfo("um"));
    expect(reservedKind("\u03bcm")).toBe("unit");
  });

  it("refuses a reserved name by its kind", () => {
    expect([reservedKind("mm"), reservedKind("deg"), reservedKind("pi"), reservedKind("sin"), reservedKind("width")]).toEqual(["unit", "unit", "constant", "function", null]);
    expect(paramNameProblem("mm")).toBe("`mm` is a unit name, so it cannot be a parameter name");
    expect(paramNameProblem("sin")).toBe("`sin` is a function name, so it cannot be a parameter name");
    expect(paramNameProblem("pi")).toBe("`pi` is a constant, so it cannot be a parameter name");
    expect(paramNameProblem("width")).toBeNull();
    expect(paramNameProblem("2w")).toContain("not a valid parameter name");
    expect(paramNameProblem("w".repeat(65))).toBe("parameter names are at most 64 characters");
    for (const [u] of UNITS) expect(reservedKind(u), u).toBe("unit");
    for (const [f] of FUNCTIONS) expect(reservedKind(f), f).toBe("function");
    expect(paramNameProblem("g")).toBe("`g` is a unit name, so it cannot be a parameter name");
    expect(paramNameProblem("cm³")).toBe("`cm³` is a unit name, so it cannot be a parameter name");
    for (const free of ["l", "L", "t", "m2", "m3", "cm3", "oz", "cl", "mg", "cc", "tonne", "G", "KG", "g_param", "mm³_param"]) expect(paramNameProblem(free), free).toBeNull();
  });
});

describe("reported numbers", () => {
  it("reads as a person would: 12 significant digits", () => {
    for (const [noisy, read] of [
      [(30 * Math.PI / 180) * (180 / Math.PI), 30],
      [0.1 + 0.2, 0.3],
      [3 * 25.4, 76.2],
      [1.2 * 25.4, 30.48],
      [29.999999999999996, 30],
      [0.30000000000000004, 0.3],
      [-0.1 - 0.2, -0.3],
    ] as const) {
      expect(roundReported(noisy), String(noisy)).toBe(read);
    }
    expect(roundReported(1.234567890123)).toBe(1.23456789012);
    expect(roundReported(1.0000000000001)).toBe(1);
    expect(roundReported(0)).toBe(0);
    expect(roundReported(Number.POSITIVE_INFINITY)).toBe(Number.POSITIVE_INFINITY);
    expect(roundReported(Number.NaN)).toBeNaN();
    // A tie rounds to the even digit, as Rust's `{:.11e}` does (rustc at the pin gives 1234567890120).
    expect(roundReported(1234567890125)).toBe(1234567890120);
  });

  it("holds an angle typed in degrees as that many degrees, no rounding needed (NuoCAD)", () => {
    expect(value("30 deg").value).toBe(30);
    expect(value("4.5 deg * 2").value).toBe(9);
    expect(value("50.8").value).toBe(50.8);
  });
});
