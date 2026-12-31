// Adapted from pingdotgg/t3code packages/shared/src/themeCss.ts and apps/web/src/themeCss.ts
// at 76143fe6955ccdf69291a425d65910d0c06019c3 (MIT License; see NOTICE and ATTRIBUTION.md).
// Sanitizes optional custom theme CSS so imported theme files cannot fetch remote URLs or @import external sheets.

import { scopeCssToRoot } from "./cssScope.js";
import { decodeCssEscapes, isCssWhitespace, isIdentStart, isValidEscape, skipCssEscape, skipCssString, skipIdent, skipNumberOrDimension } from "./cssTokens.js";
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
const CLOSERS: Record<string, string> = { "(": ")", "[": "]", "{": "}" };

const isUrlFunction = (name: string): boolean => decodeCssEscapes(name).toLowerCase() === "url";

function withoutStrings(code: string): string {
  let out = "";
  let i = 0;
  const len = code.length;
  while (i < len) {
    const ch = code[i];
    if (ch === "/" && code[i + 1] === "*") {
      const end = code.indexOf("*/", i + 2);
      const next = end === -1 ? len : end + 2;
      const token = code.slice(i, next);
      out += token.includes("\\") ? token : " ";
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
  const code = withoutStrings(value);
  return code.includes("\\") || fetchesOutsideStrings(code);
}

function themeCssWithoutDeclarations(css: string, drop: (candidate: string) => boolean): string {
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

/** Applies sanitized optional theme CSS via an adopted stylesheet, scoped strictly to `.nuocad-root` so theme rules
 *  cannot restyle or hide an embedding host's DOM outside NuoCAD. Sanitizes a detached sheet before adopting it so
 *  unstripped rules never appear on the live document. Only host themes (mountNuoCAD's `themes`) carry CSS: a theme
 *  imported from a file keeps its colours only (importers.ts parseThemeFile), so the CSS here is the host's own. */
export function applyThemeCss(css: string | undefined): void {
  if (typeof document === "undefined" || typeof CSSStyleSheet === "undefined" || !("adoptedStyleSheets" in document)) {
    return;
  }
  const raw = css ?? "";
  const next = raw.length > THEME_CSS_MAX_LENGTH ? "" : raw;
  if (next === appliedCss) return;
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
  } catch {
    detachThemeCss();
    return;
  }
  const prev = themeSheet;
  const remaining = prev ? document.adoptedStyleSheets.filter((s) => s !== prev) : [...document.adoptedStyleSheets];
  document.adoptedStyleSheets = [...remaining, staged];
  themeSheet = staged;
  appliedCss = next;
}

/** Removes the adopted theme stylesheet cleanly on unmount (mount.tsx). */
export function detachThemeCss(): void {
  if (typeof document !== "undefined" && "adoptedStyleSheets" in document && themeSheet) {
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => s !== themeSheet);
  }
  themeSheet = null;
  appliedCss = "";
}
