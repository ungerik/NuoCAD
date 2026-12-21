// Adapted from pingdotgg/t3code packages/shared/src/themeCss.ts and apps/web/src/themeCss.ts
// at 76143fe6955ccdf69291a425d65910d0c06019c3 (MIT License; see NOTICE and ATTRIBUTION.md).
// Sanitizes optional custom theme CSS so imported theme files cannot fetch remote URLs or @import external sheets.

import { scopeCssToRoot } from "./cssScope.js";
import { THEME_CSS_MAX_LENGTH } from "./types.js";

const FETCHES_BY_STRING = /image-set\(|\bsrc\(/i;
const URL_NOT_LOCAL = /url\((?![ \t\n\f\r]*["']?(?:data:|#))/i;
const ESCAPE = String.raw`\\(?:(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{1,5}(?![0-9a-fA-F]))(?:\r\n|[\n\r\f])?|\r\n|[^0-9a-fA-F])`;
const STRING = String.raw`"(?:${ESCAPE}|[^"\\\n\r\f])*"|'(?:${ESCAPE}|[^'\\\n\r\f])*'`;

const WHITESPACE = String.raw`[ \t\n\f\r]`;
const NAME_ESCAPE = String.raw`\\(?:[0-9a-fA-F]{1,6}(?:\r\n|${WHITESPACE})?|[^\n\r\f0-9a-fA-F])`;
const NAME = String.raw`(?:${NAME_ESCAPE}|[-\w\u0080-\uffff])+`;
const BLOCK_TOKENS = new RegExp(String.raw`\/\*[\s\S]*?(?:\*\/|$)|${STRING}|(${NAME})(\()?|[()[\]{};]`, "g");
const UNQUOTED_URL = new RegExp(String.raw`(?!${WHITESPACE}*["'])(?:${NAME_ESCAPE}|[^)])*\)?`, "y");
const NAME_ESCAPES = new RegExp(String.raw`\\(?:([0-9a-fA-F]{1,6})(?:\r\n|${WHITESPACE})?|([^]))`, "g");
const CLOSERS: Record<string, string> = { "(": ")", "[": "]", "{": "}" };

const decodeCssEscapes = (text: string): string =>
  text.replace(NAME_ESCAPES, (_, hex?: string, char?: string) =>
    hex ? String.fromCodePoint(Math.min(Number.parseInt(hex, 16), 0x10ffff)) : (char ?? ""),
  );

const isUrlFunction = (name: string): boolean => decodeCssEscapes(name).toLowerCase() === "url";

function isCssNewline(ch: string | undefined): boolean {
  return ch === "\n" || ch === "\r" || ch === "\f";
}

function isCssWhitespace(ch: string | undefined): boolean {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f";
}

function isValidEscape(css: string, i: number): boolean {
  return css[i] === "\\" && i + 1 < css.length && !isCssNewline(css[i + 1]);
}

function skipCssEscape(css: string, i: number): number {
  let j = i + 1;
  let hexCount = 0;
  while (j < css.length && hexCount < 6 && /[0-9a-fA-F]/.test(css[j]!)) {
    j += 1;
    hexCount += 1;
  }
  if (hexCount > 0) {
    if (css[j] === "\r" && css[j + 1] === "\n") return j + 2;
    if (isCssWhitespace(css[j])) return j + 1;
    return j;
  }
  return Math.min(i + 2, css.length);
}

function isIdentStart(css: string, i: number): boolean {
  const ch = css[i];
  if (ch !== undefined && /[a-zA-Z_\u0080-\uffff]/.test(ch)) return true;
  if (ch === "-") {
    const next = css[i + 1];
    return next === "-" || (next !== undefined && /[a-zA-Z_\u0080-\uffff]/.test(next)) || isValidEscape(css, i + 1);
  }
  return isValidEscape(css, i);
}

function skipIdent(css: string, start: number): number {
  let i = start;
  while (i < css.length) {
    if (isValidEscape(css, i)) {
      i = skipCssEscape(css, i);
      continue;
    }
    if (css[i] !== undefined && /[-\w\u0080-\uffff]/.test(css[i]!)) {
      i += 1;
      continue;
    }
    break;
  }
  return i;
}

function skipNumberOrDimension(css: string, start: number): number {
  let i = start;
  while (i < css.length && /[0-9]/.test(css[i]!)) i += 1;
  if (css[i] === "." && /[0-9]/.test(css[i + 1] ?? "")) {
    i += 1;
    while (i < css.length && /[0-9]/.test(css[i]!)) i += 1;
  }
  if ((css[i] === "e" || css[i] === "E") && /[+-]?[0-9]/.test(css.slice(i + 1, i + 3))) {
    i += 1;
    if (css[i] === "+" || css[i] === "-") i += 1;
    while (i < css.length && /[0-9]/.test(css[i]!)) i += 1;
  }
  if (isIdentStart(css, i)) return skipIdent(css, i);
  return i;
}

function skipCssString(css: string, start: number): { readonly end: number; readonly closed: boolean } {
  const quote = css[start];
  let i = start + 1;
  while (i < css.length) {
    const ch = css[i];
    if (ch === "\\") {
      if (css[i + 1] === "\r" && css[i + 2] === "\n") {
        i += 3;
        continue;
      }
      i += 2;
      continue;
    }
    if (isCssNewline(ch)) return { end: i, closed: false };
    if (ch === quote) return { end: i + 1, closed: true };
    i += 1;
  }
  return { end: css.length, closed: false };
}

function withoutStrings(code: string, stylesheet: boolean): string {
  let out = "";
  let i = 0;
  const len = code.length;
  while (i < len) {
    const ch = code[i];
    if (ch === "/" && code[i + 1] === "*") {
      const end = code.indexOf("*/", i + 2);
      const next = end === -1 ? len : end + 2;
      if (!stylesheet) {
        const token = code.slice(i, next);
        out += token.includes("\\") ? token : " ";
      }
      i = next;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const { end } = skipCssString(code, i);
      i = end;
      continue;
    }
    if (ch !== undefined && /[0-9]/.test(ch)) {
      const next = skipNumberOrDimension(code, i);
      out += code.slice(i, next);
      i = next;
      continue;
    }
    if (isIdentStart(code, i)) {
      const identEnd = skipIdent(code, i);
      const name = code.slice(i, identEnd);
      if (code[identEnd] === "(" && isUrlFunction(name)) {
        let j = identEnd + 1;
        while (j < len && isCssWhitespace(code[j])) j += 1;
        if (code[j] === '"' || code[j] === "'") {
          const { end, closed } = skipCssString(code, j);
          const urlStr = code.slice(j, end);
          // Reject backslash-escaped url( functions, unclosed strings, and any non-data:/# URL.
          const safe = !name.includes("\\") && closed && /^["'](?:data:|#)/i.test(urlStr);
          out += safe ? "" : "url(";
          i = end;
          continue;
        }
        // Unquoted <url-token> / <bad-url-token>: consume through unescaped ')' per CSS Syntax Level 3 §4.3.6/§4.3.14
        // so quotes or '/*' inside u\72l(data:x" ) cannot open a string/comment and hide later url() or @import rules.
        let k = j;
        while (k < len) {
          if (isValidEscape(code, k)) {
            k = skipCssEscape(code, k);
            continue;
          }
          if (code[k] === ")") break;
          k += 1;
        }
        const address = code.slice(j, k);
        const trimmed = address.trim();
        const closed = k < len && code[k] === ")";
        const safe =
          !name.includes("\\") &&
          closed &&
          !address.includes("\\") &&
          !/["'(\s]/.test(trimmed) &&
          /^(?:data:|#)/i.test(trimmed);
        out += safe ? "" : "url(";
        i = closed ? k + 1 : len;
        continue;
      }
      out += name;
      i = identEnd;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function fetchesOutsideStrings(code: string): boolean {
  return FETCHES_BY_STRING.test(code) || URL_NOT_LOCAL.test(code);
}

export function themeCssValueFetches(value: string): boolean {
  const code = withoutStrings(value, false);
  return code.includes("\\") || fetchesOutsideStrings(code);
}

export function themeCssLoadsRemoteFiles(css: string): boolean {
  const code = decodeCssEscapes(withoutStrings(css, true));
  return /@import/i.test(code) || fetchesOutsideStrings(code);
}

export function themeCssWithoutDeclarations(css: string, drop: (candidate: string) => boolean): string {
  let kept = "";
  const open: string[] = [];
  let start = 0;
  const cut = (end: number) => {
    const text = css.slice(start, end);
    const candidate = text.includes("\\") || fetchesOutsideStrings(text);
    kept += (candidate && drop(text) ? "" : text) + css.slice(end, end + 1);
    start = end + 1;
  };
  BLOCK_TOKENS.lastIndex = 0;
  for (let match = BLOCK_TOKENS.exec(css); match; match = BLOCK_TOKENS.exec(css)) {
    const [token, name, paren] = match;
    if (name !== undefined) {
      if (!paren) continue;
      UNQUOTED_URL.lastIndex = BLOCK_TOKENS.lastIndex;
      const url = isUrlFunction(name) && UNQUOTED_URL.test(css);
      if (url) BLOCK_TOKENS.lastIndex = UNQUOTED_URL.lastIndex;
      else open.push(")");
    } else if (token in CLOSERS && (token !== "{" || open.length > 0)) {
      open.push(CLOSERS[token] ?? "");
    } else if (token === open.at(-1)) {
      open.pop();
    } else if (open.length === 0 && (token === ";" || token === "{" || token === "}")) {
      cut(match.index);
    }
  }
  cut(css.length);
  return kept;
}

// The declarations an imported (untrusted) theme's CSS may make: how things look, never where they are, whether they
// show, or what takes the pointer. Kept: colours (`color`, `accent-color`, `caret-color`, `scrollbar-color`, SVG `fill`,
// `stroke` and the like), backgrounds, borders (colour, style, width, radius), outlines, `box-shadow`, `text-shadow`,
// font family, weight, style and features, `letter-spacing`, `word-spacing`, `text-transform`, text decoration, and
// custom properties (`--*`, which the app's own rules read). Dropped, with every other property: layout and size
// (`display`, `width`, `margin`, `font-size`, `line-height`, ...), `visibility`, `opacity`, `position`, `inset`,
// `z-index`, `pointer-events`, `transform`, `clip`/`clip-path`, `mask`, `filter`, `content`, animations and
// transitions, `cursor`. So `body { display: none !important }` hides nothing, and nothing covers the host page or the
// controls that would undo the theme. Rules with no place in a scoped theme (`@page`) are dropped whole.
const COSMETIC_PROPERTIES: readonly RegExp[] = [
  /^--/,
  /^(?:color|accent-color|caret-color|scrollbar-color|fill|fill-opacity|stroke|stroke-opacity|stop-color|stop-opacity|flood-color|lighting-color)$/,
  /^background(?:-(?:color|image|position(?:-[xy])?|size|repeat(?:-[xy])?|origin|clip|attachment|blend-mode))?$/,
  /^border(?:-(?:top|right|bottom|left|block|inline)(?:-(?:start|end))?)?(?:-(?:color|style|width))?$/,
  /^border(?:-(?:top|bottom|start|end)-(?:left|right|start|end))?-radius$/,
  /^outline(?:-(?:color|style|width|offset))?$/,
  /^(?:box-shadow|text-shadow|letter-spacing|word-spacing|text-transform)$/,
  /^font-(?:family|weight|style|stretch|kerning|optical-sizing|feature-settings|variation-settings|synthesis(?:-[a-z-]+)?|variant(?:-[a-z-]+)?)$/,
  /^text-decoration(?:-(?:color|line|style|thickness|skip-ink))?$/,
  /^text-underline-(?:offset|position)$/,
];

function isCosmeticThemeProperty(property: string): boolean {
  const p = property.trim().toLowerCase();
  return COSMETIC_PROPERTIES.some((re) => re.test(p));
}

/** Removes every non-cosmetic declaration (COSMETIC_PROPERTIES) from the style rules under `parent`, in nested group
 *  rules and keyframes too, and drops `@page` rules. `@font-face` and `@property` keep their descriptors: they define a
 *  font or a custom property and place nothing. */
function keepCosmeticDeclarations(parent: RuleParent): void {
  for (let i = parent.cssRules.length - 1; i >= 0; i -= 1) {
    const rule = parent.cssRules[i];
    if (!rule) continue;
    if (typeof CSSPageRule !== "undefined" && rule instanceof CSSPageRule) {
      parent.deleteRule(i);
      continue;
    }
    if (typeof CSSFontFaceRule !== "undefined" && rule instanceof CSSFontFaceRule) continue;
    if ("style" in rule && rule.style instanceof CSSStyleDeclaration) {
      for (let j = rule.style.length - 1; j >= 0; j -= 1) {
        const property = rule.style.item(j);
        if (!isCosmeticThemeProperty(property)) rule.style.removeProperty(property);
      }
    }
    if (typeof CSSKeyframesRule !== "undefined" && rule instanceof CSSKeyframesRule) {
      for (const frame of rule.cssRules) {
        if (!("style" in frame) || !(frame.style instanceof CSSStyleDeclaration)) continue;
        for (let j = frame.style.length - 1; j >= 0; j -= 1) {
          const property = frame.style.item(j);
          if (!isCosmeticThemeProperty(property)) frame.style.removeProperty(property);
        }
      }
    } else if ("cssRules" in rule && "deleteRule" in rule) {
      keepCosmeticDeclarations(rule as CSSRule & RuleParent);
    }
  }
}

let themeSheet: CSSStyleSheet | null = null;
let appliedCss = "";

type RuleParent = Pick<CSSStyleSheet, "cssRules" | "deleteRule">;

const isRuleParent = (rule: CSSRule): rule is CSSRule & RuleParent =>
  "cssRules" in rule && "deleteRule" in rule && typeof CSSKeyframesRule !== "undefined" && !(rule instanceof CSSKeyframesRule);

function pendingLonghands(style: CSSStyleDeclaration): string[] {
  return Array.from({ length: style.length }, (_, i) => style.item(i)).filter(
    (prop) => !prop.startsWith("--") && style.getPropertyValue(prop) === "",
  );
}

function parsedStyles(text: string): CSSStyleDeclaration[] {
  const styles: CSSStyleDeclaration[] = [];
  const collect = (rules: ArrayLike<CSSRule>) => {
    for (let i = 0; i < rules.length; i += 1) {
      const rule = rules[i];
      if (!rule) continue;
      if ("style" in rule && typeof CSSStyleDeclaration !== "undefined" && rule.style instanceof CSSStyleDeclaration) {
        styles.push(rule.style);
      }
      if ("cssRules" in rule && rule.cssRules && typeof (rule.cssRules as ArrayLike<CSSRule>).length === "number") {
        collect(rule.cssRules as ArrayLike<CSSRule>);
      }
    }
  };
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(text);
  collect(sheet.cssRules);
  return styles;
}

function pendingShorthandFetches(style: CSSStyleDeclaration, hiddenFetches: boolean): boolean {
  const pending = pendingLonghands(style);
  if (pending.length === 0) return false;
  const text = style.cssText;
  if (themeCssValueFetches(text)) return true;
  if (!hiddenFetches) return false;
  const shown = new Set(parsedStyles(`x{${text}}`).flatMap(pendingLonghands));
  return pending.some((longhand) => !shown.has(longhand));
}

function withoutFetchingShorthands(css: string): string {
  return themeCssWithoutDeclarations(css, (candidate) =>
    [...parsedStyles(candidate), ...parsedStyles(`x{${candidate}}`)].some((style) =>
      pendingShorthandFetches(style, true),
    ),
  );
}

function stripDeclarations(rule: CSSRule): boolean {
  if (!("style" in rule) || !(rule.style instanceof CSSStyleDeclaration)) return false;
  for (let i = rule.style.length - 1; i >= 0; i -= 1) {
    const property = rule.style.item(i);
    if (themeCssValueFetches(rule.style.getPropertyValue(property))) {
      rule.style.removeProperty(property);
    }
  }
  if (pendingShorthandFetches(rule.style, false)) {
    for (const longhand of pendingLonghands(rule.style)) rule.style.removeProperty(longhand);
  }
  return true;
}

function stripFetches(parent: RuleParent): void {
  for (let i = parent.cssRules.length - 1; i >= 0; i -= 1) {
    const rule = parent.cssRules[i];
    if (!rule) continue;
    const hasStyle = stripDeclarations(rule);
    if (typeof CSSKeyframesRule !== "undefined" && rule instanceof CSSKeyframesRule) {
      for (const frame of rule.cssRules) stripDeclarations(frame);
    } else if (isRuleParent(rule)) {
      stripFetches(rule);
    } else if (typeof CSSPropertyRule !== "undefined" && rule instanceof CSSPropertyRule) {
      if (themeCssValueFetches(rule.initialValue ?? "")) parent.deleteRule(i);
    } else if (
      !hasStyle &&
      !(typeof CSSLayerStatementRule !== "undefined" && rule instanceof CSSLayerStatementRule) &&
      !(typeof CSSNamespaceRule !== "undefined" && rule instanceof CSSNamespaceRule)
    ) {
      parent.deleteRule(i);
    }
  }
}

/** Applies sanitized optional theme CSS via an adopted stylesheet, scoped strictly to `.nuocad-root` so imported
 *  theme rules cannot restyle or hide an embedding host's DOM outside NuoCAD. Sanitizes a detached sheet before
 *  adopting it so unstripped rules never appear on the live document. Every theme's CSS loses remote fetches and is
 *  scoped; only `trusted` CSS (a host theme's, given by the embedding page through mountNuoCAD, which owns the page
 *  anyway) keeps non-cosmetic declarations. Anything else, an imported theme's CSS first of all, keeps only the
 *  cosmetic declarations COSMETIC_PROPERTIES lists. */
export function applyThemeCss(css: string | undefined, options: { readonly trusted?: boolean } = {}): void {
  if (typeof document === "undefined" || typeof CSSStyleSheet === "undefined" || !("adoptedStyleSheets" in document)) {
    return;
  }
  const raw = css ?? "";
  const next = raw.length > THEME_CSS_MAX_LENGTH ? "" : raw;
  const trusted = options.trusted === true;
  const key = next ? `${trusted ? "trusted" : "untrusted"}:${next}` : "";
  if (key === appliedCss) return;
  if (!next) {
    detachThemeCss();
    return;
  }
  const staged = new CSSStyleSheet();
  try {
    staged.replaceSync(withoutFetchingShorthands(next));
    stripFetches(staged);
    // Re-serialize the browser-parsed rules and scope every selector strictly to `.nuocad-root`.
    const sanitizedText = Array.from(staged.cssRules, (r) => r.cssText).join("\n");
    const scopedText = scopeCssToRoot(sanitizedText, ".nuocad-root", {
      trustedRootSelectors: false,
      mapDocumentElements: true,
    });
    staged.replaceSync(scopedText);
    stripFetches(staged);
    if (!trusted) keepCosmeticDeclarations(staged);
  } catch {
    detachThemeCss();
    return;
  }
  const prev = themeSheet;
  const remaining = prev ? document.adoptedStyleSheets.filter((s) => s !== prev) : [...document.adoptedStyleSheets];
  document.adoptedStyleSheets = [...remaining, staged];
  themeSheet = staged;
  appliedCss = key;
}

/** Removes the adopted theme stylesheet cleanly on unmount (mount.tsx). */
export function detachThemeCss(): void {
  if (typeof document !== "undefined" && "adoptedStyleSheets" in document && themeSheet) {
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => s !== themeSheet);
  }
  themeSheet = null;
  appliedCss = "";
}
