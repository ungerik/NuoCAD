// Words expressions (solidcraft crates/doc/src/text_params.rs at b01cd9515700fedc2f2bc2051b472dc93859d65e): the cases
// are upstream's tests. Upstream's Document::eval_words is evaluateWords here, with lookups over a design's parameters
// worked out by evaluateParams; a built text parameter's recursion is the caller's, so the tests' lookup does it.

import { describe, expect, it } from "vitest";
import { evaluateParams, rustFixed, valueOfKind, type ParamDef, type Value } from "../src/ops/expr.js";
import {
  evaluateWords, evaluateWordsWith, exported, isBuilt, isTextUnit, MAX_TEXT_LEN, renameWordsReferences, showNumber,
  SHOW_NAMED, unquote, wordsReferences, type NumberLookup, type Show, type TextLookup, type Words,
} from "../src/ops/words.js";

const renameWordsReference = (s: string, from: string, to: string) => renameWordsReferences(s, (n) => (n === from ? to : null));
const text = (w: Words): string => {
  if (!w.ok) throw new Error(w.error);
  return w.text;
};

/** The number parameters' values, from their definitions. */
function numbers(defs: readonly ParamDef[]): Map<string, Value> {
  const { values, errors } = evaluateParams(defs);
  expect(errors.size).toBe(0);
  return values;
}

/** A design's lookups: number parameters from `vals`, text parameters from `texts` (a built one's words evaluated again,
 *  as the parameter table does it). */
function design(vals: Map<string, Value>, texts: Record<string, { text: string; built: boolean }> = {}): { lookupText: TextLookup; lookupNumber: NumberLookup } {
  const lookupNumber: NumberLookup = (n) => vals.get(n);
  const lookupText: TextLookup = (n) => {
    const p = texts[n];
    if (p === undefined) return undefined;
    if (!p.built) return p.text;
    const w = evaluateWords(p.text, lookupText, lookupNumber);
    return w.ok ? w.text : { error: w.error };
  };
  return { lookupText, lookupNumber };
}

const words = (s: string, vals: Map<string, Value>, texts: Record<string, { text: string; built: boolean }> = {}): Words => {
  const { lookupText, lookupNumber } = design(vals, texts);
  return evaluateWords(s, lookupText, lookupNumber);
};

describe("words expressions", () => {
  it("join quoted texts and parameters", () => {
    const look = (n: string): Words => (n === "Label" ? { ok: true, text: "TAG-1" } : { ok: false, error: `unknown text parameter \`${n}\`` });
    expect(text(evaluateWordsWith("Label + '-L'", look))).toBe("TAG-1-L");
    expect(text(evaluateWordsWith("\"it's \" + Label", look))).toBe("it's TAG-1");
    expect(text(evaluateWordsWith("'it''s'", look))).toBe("it's");
    expect(text(evaluateWordsWith("'a+b' + 'c'", look))).toBe("a+bc");
    for (const bad of ["", "Label +", "+ 'a'", "Label 'a'", "'open", "Label - 'a'", "Other"]) expect(evaluateWordsWith(bad, look).ok, bad).toBe(false);
    expect(wordsReferences("Label + 'Label' + Other + Label")).toEqual(["Label", "Other"]);
    expect(renameWordsReference("Label+'Label-' + Label", "Label", "Tag")).toBe("Tag+'Label-' + Tag");
    expect(unquote(" 'A B' ")).toBe("A B");
    expect(unquote("\"it''s\"")).toBe("it''s");
    expect(unquote("'it''s'")).toBe("it's");
    expect(unquote("'a' + 'b'")).toBe("'a' + 'b'");
    expect(unquote("TAG-1")).toBe("TAG-1");
  });

  it("say what is wrong in upstream's words", () => {
    const look = (): Words => ({ ok: true, text: "" });
    const error = (s: string): string => {
      const w = evaluateWordsWith(s, look);
      return w.ok ? "" : w.error;
    };
    expect(error("")).toBe("the text expression is empty");
    expect(error("Label +")).toBe("the text expression ends with +");
    expect(error("Label 'a'")).toBe("unexpected `'`: a text expression joins quoted texts and text parameters with +");
    expect(error("'open")).toBe("a text in quotes (') is not closed");
    expect(error("a..b")).toBe("invalid text parameter path `a..b`");
    expect(error("number(Width, 9)")).toBe("number() shows at most 8 decimals");
    expect(error("number(Width, x)")).toBe("number() takes a number parameter or expression and, if wanted, its decimals: number(Width, 2)");
    expect(error("x".repeat(MAX_TEXT_LEN + 1))).toBe("text expression too long");
    const long = evaluateWordsWith("a + a", () => ({ ok: true, text: "x".repeat(3000) }));
    expect(long).toEqual({ ok: false, error: "the text is too long" });
  });

  it("show a mass parameter in kilograms", () => {
    const vals = numbers([{ name: "Weight", expression: "2", unit: "kg" }, { name: "SmallWeight", expression: "125", unit: "g" }]);
    expect(text(words("'Weight: ' + Weight", vals))).toBe("Weight: 2 kg");
    expect(text(words("SmallWeight", vals))).toBe("0.125 kg");
    expect(text(words("number(Weight, 2)", vals))).toBe("2.00");
    expect(text(words("number(SmallWeight)", vals))).toBe("0.125");
    vals.set("SquaredMass", { value: 4, dims: [0, 0, 2] });
    expect(words("SquaredMass", vals).ok).toBe(false);
    expect(words("number(SquaredMass)", vals).ok).toBe(false);
  });

  it("show a number parameter's value, without its unit in number()", () => {
    const look = (n: string, show: Show): Words => {
      switch (n) {
        case "Width": return showNumber(valueOfKind("length", 85), show);
        case "Gap": return showNumber(valueOfKind("length", 12.7), show, "in");
        // Upstream: 30° held in radians; here in degrees.
        case "Tilt": return showNumber(valueOfKind("angle", 30), show);
        case "Count": return showNumber(valueOfKind("unitless", 4), show);
        case "Area": return showNumber(valueOfKind("area", 1), show);
        default: return { ok: false, error: `unknown parameter \`${n}\`` };
      }
    };
    expect(text(evaluateWordsWith("'Width: ' + Width", look))).toBe("Width: 85 mm");
    expect(text(evaluateWordsWith("Gap", look))).toBe("0.5 in");
    expect(text(evaluateWordsWith("Tilt + ' / ' + Count", look))).toBe("30° / 4");
    expect(text(evaluateWordsWith("number(Width) + 'x' + number( Width , 2 )", look))).toBe("85x85.00");
    expect(text(evaluateWordsWith("number(Tilt, 1)", look))).toBe("30.0");
    for (const bad of ["number(Width", "number()", "number(Width, x)", "number(Width, 9)", "number(Width 2)", "Area", "number('a')"]) {
      expect(evaluateWordsWith(bad, look).ok, bad).toBe(false);
    }
    expect(wordsReferences("number(Width, 1) + Count")).toEqual(["Width", "Count"]);
    expect(wordsReferences("'M' + number(max(Width, 2 mm) / (1 mm), 0)")).toEqual(["Width"]);
    expect(renameWordsReference("number( max(Width, 2 mm) / (1 mm) , 0)", "Width", "W")).toBe("number( max(W, 2 mm) / (1 mm) , 0)");
    expect(renameWordsReference("number(Width, 1) + Width + 'Width'", "Width", "W")).toBe("number(W, 1) + W + 'Width'");
    expect(text(showNumber(valueOfKind("length", -0.0001), SHOW_NAMED))).toBe("0 mm");
    expect(showNumber(valueOfKind("unitless", Number.NaN), SHOW_NAMED).ok).toBe(false);
  });

  it("build a text parameter from a number parameter, which it follows", () => {
    for (const built of ["'STRIP-' + k", "\"STRIP-\" + k", "'STRIP-' + number(k, 0)", "number(k)", "Label + '-L'"]) expect(isBuilt(built), built).toBe(true);
    expect(isBuilt("'S' + number(if(gt(k, 9), k, 0), 0)")).toBe(true);
    for (const typed of ["STRIP-4", "k", "'STRIP-4'", "'a' + 'b'", "concat(\"STRIP-\", k)", "M6 + washer", "a = b", ""]) expect(isBuilt(typed), typed).toBe(false);
    const count = (k: string): Map<string, Value> => numbers([{ name: "k", expression: k, unit: "" }]);
    const texts = {
      code: { text: "\"STRIP-\" + number(k, 0)", built: true },
      label: { text: "code + '-L'", built: true },
      plain: { text: "STRIP-4", built: false },
      big: { text: "'S' + number(if(gt(k, 9), k, 0), 0)", built: true },
    };
    const four = count("4");
    expect(text(words("code", four, texts))).toBe("STRIP-4");
    expect(text(words("label", four, texts))).toBe("STRIP-4-L");
    expect(text(words("big", four, texts))).toBe("S0");
    expect(text(words("label + '/' + plain", four, texts))).toBe("STRIP-4-L/STRIP-4");
    const twelve = count("12");
    expect(text(words("code", twelve, texts))).toBe("STRIP-12");
    expect(text(words("label", twelve, texts))).toBe("STRIP-12-L");
    expect(text(words("big", twelve, texts))).toBe("S12");
    const nope = words("code", twelve, { ...texts, code: { text: "'x' + nope", built: true } });
    expect(nope.ok ? "" : nope.error).toContain("nope");
  });

  it("show a number expression in number(), and refuse hostile input", () => {
    const vals = numbers([{ name: "m_left", expression: "5", unit: "mm" }]);
    expect(text(words("'M' + number(max(m_left, 2 mm) / (1 mm), 0)", vals))).toBe("M5");
    expect(text(words("number(m_left * 2, 1)", vals))).toBe("10.0");
    for (const bad of ["number(m_left +, 0)", "number(m_left / 0)", "number(nope + 1)", "number((m_left)", "number(m_left,)", "number('a' + 1)"]) {
      expect(words(bad, vals).ok, bad).toBe(false);
    }
    const r = words("number(m_left / 0)", vals);
    expect(r.ok ? "" : r.error).toBe("number(m_left / 0): division by zero");
  });

  it("take unit marks and constants in number(), but no quoted text", () => {
    const vals = new Map<string, Value>();
    expect(text(words("number(1\" / (1 mm), 1)", vals))).toBe("25.4");
    expect(text(words("number(1' / (1 mm), 1)", vals))).toBe("304.8");
    expect(text(words("number(pi, 2)", vals))).toBe("3.14");
    for (const bad of ["number('a')", "number(\"a\")", "number('a)')", "number(\"a,1\")", "number(1 + 'a)')"]) expect(words(bad, vals).ok, bad).toBe(false);
    const look = (n: string): Words => (n === "Pitch" ? { ok: true, text: "1.5" } : { ok: false, error: `unknown \`${n}\`` });
    expect(text(evaluateWordsWith("number(Pitch)", look))).toBe("1.5");
    expect(wordsReferences("number(Pitch, 1)")).toEqual(["Pitch"]);
  });

  it("name what a name is that can't be shown (NuoCAD lookups, upstream's words)", () => {
    const vals = new Map<string, Value>([["w", valueOfKind("length", 10)]]);
    const texts = { Label: { text: "TAG", built: false } };
    const { lookupText } = design(vals, texts);
    const lookupNumber: NumberLookup = (n) => (n === "broken" ? { error: "circular reference: broken → broken" } : vals.get(n));
    const error = (s: string): string => {
      const w = evaluateWords(s, lookupText, lookupNumber);
      return w.ok ? "" : w.error;
    };
    expect(error("nosuch")).toBe("unknown parameter `nosuch`");
    expect(error("broken")).toBe("`broken` has no value");
    expect(error("number(Label)")).toBe("`Label` is a text parameter: number() takes a number parameter");
    expect(error("number(Label + 1)")).toBe("number(Label + 1): `Label` is a text parameter: number() takes a number");
    expect(error("number(nosuch * 2)")).toBe("number(nosuch * 2): unknown parameter `nosuch`");
    expect(text(evaluateWords("Label + ' ' + w", lookupText, lookupNumber))).toBe("TAG 10 mm");
    // A number lookup that answers every name it lacks with an error still lets a text parameter's words through.
    const strict: NumberLookup = (n) => vals.get(n) ?? { error: `unknown parameter \`${n}\`` };
    expect(text(evaluateWords("Label + ' ' + w", lookupText, strict))).toBe("TAG 10 mm");
    expect(evaluateWords("number(Label + 1)", lookupText, strict)).toEqual({ ok: false, error: "number(Label + 1): `Label` is a text parameter: number() takes a number" });
  });
});

describe("text parameters as typed", () => {
  it("know the text unit in any ASCII case", () => {
    expect(isTextUnit("text") && isTextUnit(" Text ") && isTextUnit("TEXT")).toBe(true);
    expect(isTextUnit("texts") || isTextUnit("mm") || isTextUnit("")).toBe(false);
  });

  it("export a text that an import would read as something else in quotes (NuoCAD cases of upstream's rule)", () => {
    expect(exported("TAG-1", false)).toBe("TAG-1");
    expect(exported("'STRIP-' + k", true)).toBe("'STRIP-' + k");
    // As typed, it reads like a built text: quoted with the quote it holds fewer of.
    expect(exported("'STRIP-' + k", false)).toBe("\"'STRIP-' + k\"");
    expect(exported(" padded ", false)).toBe("' padded '");
    expect(exported("'A'", false)).toBe("\"'A'\"");
    expect(exported("it's \"x\"", false)).toBe("it's \"x\"");
    for (const t of ["'STRIP-' + k", " padded ", "'A'", "\"a\" + 'b' + k"]) expect(unquote(exported(t, false)), t).toBe(t);
  });
});

describe("number formatting", () => {
  // Upstream a_number_that_rounds_to_zero_shows_no_minus_sign (#34212).
  it("shows no minus sign on a number that rounds to zero", () => {
    const shown = (value: number, decimals: number | null) => text(showNumber(valueOfKind("length", value), { kind: "number", decimals }));
    expect([shown(-0.0004, null), shown(-0.0004, 0), shown(-0.0004, 2)]).toEqual(["0", "0", "0.00"]);
    expect(text(showNumber(valueOfKind("angle", -0.001), { kind: "number", decimals: 1 }))).toBe("0.0");
    expect([shown(-0.006, 2), shown(-0.4, 1)]).toEqual(["-0.01", "-0.4"]);
  });

  it("writes decimals as Rust's {:.N} does: a tie rounds to the even digit (rustc oracle values)", () => {
    for (const [x, d, want] of [
      [0.125, 2, "0.12"], [0.0625, 3, "0.062"], [2.5, 0, "2"], [0.5, 0, "0"], [1.5, 0, "2"], [0.375, 2, "0.38"],
      [1.0005, 3, "1.000"], [2.675, 2, "2.67"], [9.5, 0, "10"], [-0.5, 0, "-0"], [-0, 2, "-0.00"], [85, 2, "85.00"],
    ] as const) {
      expect(rustFixed(x, d), `${x} to ${d}`).toBe(want);
    }
    expect(text(showNumber(valueOfKind("unitless", 0.125), { kind: "number", decimals: 2 }))).toBe("0.12");
    expect(text(showNumber(valueOfKind("unitless", -0.0004), SHOW_NAMED))).toBe("0");
    expect(text(showNumber(valueOfKind("length", 1e12), SHOW_NAMED))).toBe("1000000000000 mm");
    expect(showNumber(valueOfKind("length", 1.5e12), SHOW_NAMED)).toEqual({ ok: false, error: "the number is out of range for a text" });
  });
});
