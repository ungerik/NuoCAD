// Generates src/ui/generated/theme-tokens.json, the UI's light and dark theme tokens, from solidcraft's token values at
// the ledger pin: crates/theme/src/palettes.rs (`Tokens::light()`, a struct literal, and `Tokens::dark()`, light with
// assignments on top), whose fields crates/theme/src/lib.rs declares (`pub struct Tokens`, lib.rs:1041 at 54dafd85).
// src/ui/theme.ts reads the JSON. The tokens are MIT OR Apache-2.0 upstream (LICENSE-BRAND §1: "the theme's design
// tokens are under MIT OR Apache-2.0"); ATTRIBUTION.md records them.
//   bun scripts/gen-theme-tokens.ts --repo ~/Projects/solidcraft [--rev <sha>]
// Reads the pinned revision with `git show` (no checkout, no build). A value this reader cannot evaluate (a constant
// defined elsewhere, such as `crate::Borders::LEGACY`) is listed under `notTaken` with its source text, never guessed.
// The colour-vision variants (`red_green`, `blue_yellow`) and the other 23 themes (crates/look/themes) are not taken:
// NuoCAD has light and dark only (docs/plans/2026-12-07-shell-redesign.md, decision 3).

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/** A token's value: a CSS colour (`#rrggbb` or `rgba(…)`), a number, a list, a struct, or `null` (Rust `None`). */
export type TokenValue = string | number | null | TokenValue[] | { [field: string]: TokenValue };

export interface ThemeTokens {
  light: Record<string, TokenValue>;
  dark: Record<string, TokenValue>;
  /** Fields whose value this reader cannot evaluate, with the Rust expression (light, or dark when only dark has it). */
  notTaken: Record<string, string>;
}

class Unsupported extends Error {}

/** `//` comments removed (palettes.rs has no string literals that could hold `//`). */
const stripComments = (src: string): string => src.replace(/\/\/[^\n]*/g, "");

/** Splits `text` at top-level occurrences of `sep` (outside (), [] and {}). */
function splitTop(text: string, sep: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") depth--;
    else if (c === sep && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts.map((p) => p.trim()).filter(Boolean);
}

/** The text between the brace that opens at or after `from` and its matching close. */
function braced(src: string, from: number): string {
  const open = src.indexOf("{", from);
  if (open < 0) throw new Error("no opening brace");
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}" && --depth === 0) return src.slice(open + 1, i);
  }
  throw new Error("unbalanced braces");
}

const int = (s: string): number => {
  const t = s.trim().replace(/_/g, "");
  const n = /^0x[0-9a-f]+$/i.test(t) ? parseInt(t, 16) : /^\d+$/.test(t) ? parseInt(t, 10) : NaN;
  if (!(n >= 0 && n <= 255)) throw new Unsupported(`not a byte: ${s}`);
  return n;
};
const hex2 = (n: number): string => n.toString(16).padStart(2, "0");
/** A CSS colour from egui's unmultiplied RGBA (`#rrggbb` when opaque). */
export function cssColour(r: number, g: number, b: number, a = 255): string {
  if (a === 255) return `#${hex2(r)}${hex2(g)}${hex2(b)}`;
  return `rgba(${r},${g},${b},${Number((a / 255).toFixed(3))})`;
}

const NAMED: Record<string, string> = { WHITE: "#ffffff", BLACK: "#000000", TRANSPARENT: "rgba(0,0,0,0)" };

/** Evaluates one Rust expression of palettes.rs. `t` is the token set so far (dark's `t.text`); `strokes` the
 *  `icon_strokes` constants. */
function evaluate(expr: string, t: Record<string, TokenValue>, strokes: Map<string, number[][]>): TokenValue {
  const e = expr.trim();
  let m: RegExpExecArray | null;
  if ((m = /^Color32::(WHITE|BLACK|TRANSPARENT)$/.exec(e))) return NAMED[m[1]!]!;
  if ((m = /^Color32::from_rgb\(([^)]*)\)$/.exec(e))) {
    const [r, g, b] = splitTop(m[1]!, ",").map(int);
    return cssColour(r!, g!, b!);
  }
  if ((m = /^Color32::from_rgba_unmultiplied(?:_const)?\(([^)]*)\)$/.exec(e))) {
    const [r, g, b, a] = splitTop(m[1]!, ",").map(int);
    return cssColour(r!, g!, b!, a!);
  }
  if ((m = /^Color32::from_black_alpha\(([^)]*)\)$/.exec(e))) return cssColour(0, 0, 0, int(m[1]!));
  if ((m = /^Color32::from_white_alpha\(([^)]*)\)$/.exec(e))) return cssColour(255, 255, 255, int(m[1]!));
  if ((m = /^Color32::from_gray\(([^)]*)\)$/.exec(e))) {
    const g = int(m[1]!);
    return cssColour(g, g, g);
  }
  if ((m = /^icon_primary\(strokes::([A-Z_]+)\[(\d+)\]\)$/.exec(e))) {
    const rgb = strokes.get(m[1]!)?.[Number(m[2])];
    if (!rgb) throw new Unsupported(`unknown stroke ${m[1]}[${m[2]}]`);
    return cssColour(rgb[0]!, rgb[1]!, rgb[2]!);
  }
  if ((m = /^t\.([a-z_0-9]+)$/.exec(e))) {
    if (!(m[1]! in t)) throw new Unsupported(`unknown token ${m[1]}`);
    return t[m[1]!]!;
  }
  if (/^-?\d+(\.\d+)?(_?f32|_?u8)?$/.test(e)) return Number(e.replace(/_?(f32|u8)$/, ""));
  if (e === "None") return null;
  if ((m = /^Some\(([\s\S]*)\)$/.exec(e))) return evaluate(m[1]!, t, strokes);
  if (e.startsWith("[") && e.endsWith("]")) return splitTop(e.slice(1, -1), ",").map((x) => evaluate(x, t, strokes));
  if ((m = /^[A-Za-z_:]+\s*\{([\s\S]*)\}$/.exec(e))) return fields(m[1]!, t, strokes);
  throw new Unsupported(e);
}

/** The `name: expr` fields of a struct literal's body. */
function fields(body: string, t: Record<string, TokenValue>, strokes: Map<string, number[][]>): Record<string, TokenValue> {
  const out: Record<string, TokenValue> = {};
  for (const f of splitTop(body, ",")) {
    const i = f.indexOf(":");
    if (i < 0 || f[i + 1] === ":") throw new Unsupported(f);
    out[f.slice(0, i).trim()] = evaluate(f.slice(i + 1), t, strokes);
  }
  return out;
}

/** The light and dark tokens of a palettes.rs source. */
export function themeTokens(palettesRs: string): ThemeTokens {
  const src = stripComments(palettesRs);
  const strokes = new Map<string, number[][]>();
  for (const m of src.matchAll(/pub const ([A-Z_]+):\s*\[\[u8;\s*3\];\s*2\]\s*=\s*(\[[\s\S]*?\]\s*\]);/g)) {
    strokes.set(m[1]!, JSON.parse(m[2]!.replace(/\s/g, "")) as number[][]);
  }
  const notTaken: Record<string, string> = {};
  const lightFn = src.indexOf("pub const fn light() -> Tokens");
  const darkFn = src.indexOf("pub const fn dark() -> Tokens");
  if (lightFn < 0 || darkFn < 0) throw new Error("palettes.rs: no Tokens::light() or Tokens::dark()");
  const lightBody = braced(src, src.indexOf("Tokens {", lightFn + 30));
  const light: Record<string, TokenValue> = {};
  for (const f of splitTop(lightBody, ",")) {
    const i = f.indexOf(":");
    if (i < 0 || f[i + 1] === ":") throw new Error(`palettes.rs: Tokens::light() field is not \`name: expr\`: ${f.trim()}`);
    const name = f.slice(0, i).trim();
    try {
      light[name] = evaluate(f.slice(i + 1), light, strokes);
    } catch (e) {
      if (!(e instanceof Unsupported)) throw e;
      notTaken[name] = f.slice(i + 1).trim().replace(/\s+/g, " ");
    }
  }
  const dark: Record<string, TokenValue> = { ...light };
  for (const s of splitTop(braced(src, darkFn), ";")) {
    const m = /^t\.([a-z_0-9]+)\s*=\s*([\s\S]+)$/.exec(s);
    if (!m) {
      if (/^let mut t = Tokens::light\(\)$/.test(s) || s === "t") continue;
      throw new Error(`palettes.rs: dark() statement this reader does not know: ${s}`);
    }
    if (m[1]! in notTaken) continue;
    if (!(m[1]! in light)) throw new Error(`palettes.rs: dark() sets ${m[1]}, which light() does not have`);
    try {
      dark[m[1]!] = evaluate(m[2]!, dark, strokes);
    } catch (e) {
      if (!(e instanceof Unsupported)) throw e;
      notTaken[m[1]!] = m[2]!.trim().replace(/\s+/g, " ");
      delete light[m[1]!];
      delete dark[m[1]!];
    }
  }
  return { light, dark, notTaken };
}

if ((import.meta as { main?: boolean }).main) {
  const args = process.argv.slice(2);
  const opt = (name: string): string | undefined => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const repo = opt("--repo");
  if (!repo) {
    console.error("usage: bun scripts/gen-theme-tokens.ts --repo <solidcraft checkout> [--rev <sha>]");
    process.exit(2);
  }
  const root = path.resolve(import.meta.dirname, "..");
  const ledger = JSON.parse(fs.readFileSync(path.join(root, "docs/solidcraft-port-ledger.json"), "utf8")) as { pin: string };
  const git = (...a: string[]): string => execFileSync("git", ["-C", repo, ...a], { encoding: "utf8", maxBuffer: 64 << 20 });
  const sha = git("rev-parse", `${opt("--rev") ?? ledger.pin}^{commit}`).trim();
  const source = "crates/theme/src/palettes.rs";
  const tokens = themeTokens(git("show", `${sha}:${source}`));
  const out = path.join(root, "src/ui/generated/theme-tokens.json");
  fs.writeFileSync(
    out,
    JSON.stringify({ $comment: `GENERATED by scripts/gen-theme-tokens.ts from solidcraft ${source} (Tokens::light, Tokens::dark). Do not edit.`, sha, source, ...tokens }, null, 2) + "\n",
  );
  console.error(`${Object.keys(tokens.light).length} tokens at ${sha.slice(0, 12)}; not taken: ${Object.keys(tokens.notTaken).join(", ") || "none"}`);
}
