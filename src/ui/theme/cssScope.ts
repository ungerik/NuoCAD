// Scopes CSS rules to a mount root class (`.nuocad-root`) so neither NuoCAD's compiled library stylesheet nor
// user-imported custom theme CSS can leak `:root` tokens, global utility classes (`.hidden`, `.container`, `.grid`),
// or arbitrary selectors onto an embedding host's DOM outside `.nuocad-root`.

export interface ScopeCssOptions {
  /** Keep selectors that explicitly anchor on `.nuocad-root` (e.g. `.nuocad-root`, `.dark .nuocad-root`,
   *  `[data-theme="dark"] .nuocad-root`). Set to `false` for untrusted user-imported theme CSS so selectors like
   *  `div:has(.nuocad-root)` or `:not(.nuocad-root)` are still constrained to `.nuocad-root` and its descendants. */
  readonly trustedRootSelectors?: boolean;
  /** Rewrite `html` and `body` selectors to `rootSelector` (used for untrusted theme CSS). */
  readonly mapDocumentElements?: boolean;
}

const TRANSPARENT_AT_RULES = new Set(["layer", "media", "supports", "container", "document", "starting-style"]);
const UNTRUSTED_ALLOWED_AT_RULES = new Set(["media", "supports", "container", "starting-style"]);
const UNTRUSTED_UNWRAP_AT_RULES = new Set(["layer"]);

const VERBATIM_AT_RULES = new Set([
  "keyframes",
  "-webkit-keyframes",
  "-moz-keyframes",
  "font-face",
  "property",
  "page",
  "counter-style",
  "font-palette-values",
  "position-try",
  "font-feature-values",
]);

const NAME_ESCAPES = /\\(?:([0-9a-fA-F]{1,6})(?:\r\n|[ \t\n\f\r])?|([^]))/g;

function decodeCssEscapes(text: string): string {
  return text.replace(NAME_ESCAPES, (_, hex?: string, ch?: string) =>
    hex ? String.fromCodePoint(Math.min(Number.parseInt(hex, 16), 0x10ffff)) : (ch ?? ""),
  );
}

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

function isIdentStartChar(ch: string | undefined): boolean {
  return ch !== undefined && /[a-zA-Z_\u0080-\uffff]/.test(ch);
}

function isIdentChar(ch: string | undefined): boolean {
  return ch !== undefined && /[-\w\u0080-\uffff]/.test(ch);
}

function isIdentStart(css: string, i: number): boolean {
  const ch = css[i];
  if (isIdentStartChar(ch)) return true;
  if (ch === "-") {
    const next = css[i + 1];
    return next === "-" || isIdentStartChar(next) || isValidEscape(css, i + 1);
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
    if (isIdentChar(css[i])) {
      i += 1;
      continue;
    }
    break;
  }
  return i;
}

/** Consumes a CSS `<number-token>` / `<dimension-token>` (digits plus optional unit ident) so `0url(...)` is not
 *  mistaken for an unquoted `<url-token>`. */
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

/** Consumes a CSS ident token, and if it is an unquoted `url(...)` (including CSS-escaped `url(` such as `u\72l(`),
 *  consumes the entire `<url-token>` / `<bad-url-token>` through its closing `)` per CSS Syntax Level 3 §4.3.6/§4.3.14
 *  so comment delimiters, braces, brackets, or quotes inside an unquoted URL cannot desync parsing. */
function skipIdentOrUnquotedUrl(css: string, start: number): number {
  const identEnd = skipIdent(css, start);
  if (css[identEnd] === "(" && decodeCssEscapes(css.slice(start, identEnd)).toLowerCase() === "url") {
    let j = identEnd + 1;
    while (j < css.length && isCssWhitespace(css[j])) j += 1;
    if (j < css.length && css[j] !== '"' && css[j] !== "'") {
      while (j < css.length) {
        if (isValidEscape(css, j)) {
          j = skipCssEscape(css, j);
          continue;
        }
        if (css[j] === ")") return j + 1;
        j += 1;
      }
      return css.length;
    }
  }
  return identEnd;
}

function skipString(css: string, start: number): number {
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
    if (isCssNewline(ch)) return i;
    if (ch === quote) return i + 1;
    i += 1;
  }
  return css.length;
}

function skipComment(css: string, start: number): number {
  const end = css.indexOf("*/", start + 2);
  return end === -1 ? css.length : end + 2;
}

function findMatchingBrace(css: string, openBrace: number): number {
  let depth = 0;
  let i = openBrace;
  while (i < css.length) {
    const ch = css[i];
    if (ch === '"' || ch === "'") {
      i = skipString(css, i);
      continue;
    }
    if (ch === "/" && css[i + 1] === "*") {
      i = skipComment(css, i);
      continue;
    }
    if (ch !== undefined && /[0-9]/.test(ch)) {
      i = skipNumberOrDimension(css, i);
      continue;
    }
    if (isIdentStart(css, i)) {
      i = skipIdentOrUnquotedUrl(css, i);
      continue;
    }
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return i;
    }
    i += 1;
  }
  return css.length - 1;
}

/** Splits a CSS selector list on top-level commas (outside `(...)`, `[...]`, strings, comments, and unquoted URLs). */
function splitSelectorList(selectorText: string): string[] {
  const parts: string[] = [];
  let paren = 0;
  let bracket = 0;
  let start = 0;
  let i = 0;
  while (i < selectorText.length) {
    const ch = selectorText[i];
    if (ch === '"' || ch === "'") {
      i = skipString(selectorText, i);
      continue;
    }
    if (ch === "/" && selectorText[i + 1] === "*") {
      i = skipComment(selectorText, i);
      continue;
    }
    if (ch !== undefined && /[0-9]/.test(ch)) {
      i = skipNumberOrDimension(selectorText, i);
      continue;
    }
    if (isIdentStart(selectorText, i)) {
      i = skipIdentOrUnquotedUrl(selectorText, i);
      continue;
    }
    if (ch === "(") paren += 1;
    else if (ch === ")" && paren > 0) paren -= 1;
    else if (ch === "[") bracket += 1;
    else if (ch === "]" && bracket > 0) bracket -= 1;
    else if (ch === "," && paren === 0 && bracket === 0) {
      parts.push(selectorText.slice(start, i));
      start = i + 1;
    }
    i += 1;
  }
  parts.push(selectorText.slice(start));
  return parts;
}

/** Strips CSS comments from a selector while preserving strings, escapes, and unquoted URLs. */
function stripComments(text: string): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '"' || ch === "'") {
      const next = skipString(text, i);
      out += text.slice(i, next);
      i = next;
      continue;
    }
    if (ch === "/" && text[i + 1] === "*") {
      i = skipComment(text, i);
      continue;
    }
    if (ch !== undefined && /[0-9]/.test(ch)) {
      const next = skipNumberOrDimension(text, i);
      out += text.slice(i, next);
      i = next;
      continue;
    }
    if (isIdentStart(text, i)) {
      const next = skipIdentOrUnquotedUrl(text, i);
      out += text.slice(i, next);
      i = next;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/** Splits a single complex selector into `[firstCompound, rest]` at the first top-level combinator (` `, `>`, `+`, `~`)
 *  or pseudo-element (`::`, or legacy `:before`/`:after`/`:first-line`/`:first-letter`). */
function splitFirstCompound(selector: string): {
  readonly head: string;
  readonly rest: string;
  readonly combinator: "" | " " | ">" | "+" | "~" | "::";
} {
  let paren = 0;
  let bracket = 0;
  let i = 0;
  while (i < selector.length) {
    const ch = selector[i];
    if (ch === '"' || ch === "'") {
      i = skipString(selector, i);
      continue;
    }
    if (ch !== undefined && /[0-9]/.test(ch)) {
      i = skipNumberOrDimension(selector, i);
      continue;
    }
    if (isIdentStart(selector, i)) {
      i = skipIdentOrUnquotedUrl(selector, i);
      continue;
    }
    if (ch === "(") {
      paren += 1;
      i += 1;
      continue;
    }
    if (ch === ")" && paren > 0) {
      paren -= 1;
      i += 1;
      continue;
    }
    if (ch === "[") {
      bracket += 1;
      i += 1;
      continue;
    }
    if (ch === "]" && bracket > 0) {
      bracket -= 1;
      i += 1;
      continue;
    }
    if (paren === 0 && bracket === 0) {
      if (ch === ":" && selector[i + 1] === ":") {
        return { head: selector.slice(0, i), rest: selector.slice(i), combinator: "::" };
      }
      if (ch === ":" && /^:(?:before|after|first-line|first-letter)(?=$|[\s.:#\[>+~])/i.test(selector.slice(i))) {
        return { head: selector.slice(0, i), rest: selector.slice(i), combinator: "::" };
      }
      if (ch === ">" || ch === "+" || ch === "~") {
        return { head: selector.slice(0, i), rest: selector.slice(i), combinator: ch };
      }
      if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f") {
        let j = i;
        while (j < selector.length && /\s/.test(selector[j]!)) j += 1;
        const next = selector[j];
        if (next === ">" || next === "+" || next === "~") {
          return { head: selector.slice(0, i), rest: selector.slice(i), combinator: next };
        }
        return { head: selector.slice(0, i), rest: selector.slice(i), combinator: " " };
      }
    }
    i += 1;
  }
  return { head: selector, rest: "", combinator: "" };
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function scopeSingleSelector(rawSelector: string, rootSelector: string, options: ScopeCssOptions): string {
  const s = stripComments(rawSelector).trim();
  if (!s) return "";
  const rootEsc = escapeRegExp(rootSelector);

  // Rewrite `:root` and `:host` (with optional pseudo-classes/attributes/descendants) directly to `rootSelector`.
  const rootPseudoMatch = /^:(?:root|host)(?=$|[\s.:#\[>+~])([\s\S]*)$/i.exec(s);
  if (rootPseudoMatch) {
    const tail = rootPseudoMatch[1] ?? "";
    const { head: tailHead, rest: tailRest, combinator } = splitFirstCompound(tail);
    if (combinator === "+" || combinator === "~") {
      // A sibling of `:root` cannot escape the mount container; restrict to descendants.
      return `:where(${rootSelector}) ${rootSelector}${tail}`;
    }
    return `${rootSelector}${tailHead}${tailRest}`;
  }

  // For untrusted imported theme CSS, map `html` and `body` document roots onto `rootSelector`.
  if (options.mapDocumentElements) {
    const docRootMatch = /^(?:html|body)(?=$|[\s.:#\[>+~])([\s\S]*)$/i.exec(s);
    if (docRootMatch) {
      const tail = docRootMatch[1] ?? "";
      const { head: tailHead, rest: tailRest, combinator } = splitFirstCompound(tail);
      if (combinator === "+" || combinator === "~") {
        return `:where(${rootSelector}) ${rootSelector}${tail}`;
      }
      return `${rootSelector}${tailHead}${tailRest}`;
    }
  }

  // Keep trusted built-in rules that already anchor cleanly on `rootSelector` (optionally preceded by `.dark` or
  // `[data-theme="..."]` from `index.css`).
  if (options.trustedRootSelectors) {
    const trustedRe = new RegExp(
      `^(?:(?:\\.dark|\\[data-theme=["']?(?:dark|light)["']?\\])\\s+)?${rootEsc}(?=$|[\\s.:#\\[>+~])`,
    );
    if (trustedRe.test(s)) return s;
  }

  const { head, rest, combinator } = splitFirstCompound(s);

  // Reject relative selectors starting with a combinator (`+ .x`, `~ .x`, `> .x`): attaching `:where(.nuocad-root)`
  // before a leading sibling combinator would match elements outside the mount container.
  if (!head && (combinator === "+" || combinator === "~" || combinator === ">")) {
    return "";
  }

  const descendantForm = `:where(${rootSelector}) ${s}`;

  // Never emit a self-match form when `rest` starts with a sibling combinator (`+` or `~`), because matching
  // `rootSelector` itself followed by `+ .host-sibling` would escape the mount container.
  if (combinator === "+" || combinator === "~") {
    return descendantForm;
  }

  // Bare pseudo-element (`::before`, `::selection`): attach directly to `:where(.nuocad-root)`.
  if (!head) {
    return `:where(${rootSelector})${rest}, ${descendantForm}`;
  }

  // Bare universal selector (`*`): `:where(.nuocad-root)` + descendants.
  if (head === "*") {
    return `:where(${rootSelector})${rest}, ${descendantForm}`;
  }

  // Standard case: match both when the element IS `rootSelector` (e.g. `<div class="app nuocad-root">` or portal
  // popups carrying `.nuocad-root`) and when it is a descendant of `rootSelector`, with zero specificity added.
  return `${head}:where(${rootSelector})${rest}, ${descendantForm}`;
}

function scopeSelectorList(selectorText: string, rootSelector: string, options: ScopeCssOptions): string {
  const seen = new Set<string>();
  const scoped: string[] = [];
  for (const part of splitSelectorList(selectorText)) {
    const next = scopeSingleSelector(part, rootSelector, options);
    if (next && !seen.has(next)) {
      seen.add(next);
      scoped.push(next);
    }
  }
  return scoped.join(", ");
}

/** Strips nested rule blocks (`{ ... }`) from a style rule body so untrusted CSS cannot use CSS Nesting
 *  (`& ~ .host { ... }`, `body:has(&) { ... }`, nested `@media`/`@scope`) to escape `.nuocad-root` isolation. */
function stripNestedBlocks(body: string): string {
  let out = "";
  let stmtStart = 0;
  let paren = 0;
  let bracket = 0;
  let i = 0;
  const len = body.length;
  while (i < len) {
    const ch = body[i];
    if (ch === '"' || ch === "'") {
      i = skipString(body, i);
      continue;
    }
    if (ch === "/" && body[i + 1] === "*") {
      i = skipComment(body, i);
      continue;
    }
    if (ch !== undefined && /[0-9]/.test(ch)) {
      i = skipNumberOrDimension(body, i);
      continue;
    }
    if (isIdentStart(body, i)) {
      i = skipIdentOrUnquotedUrl(body, i);
      continue;
    }
    if (ch === "(") paren += 1;
    else if (ch === ")" && paren > 0) paren -= 1;
    else if (ch === "[") bracket += 1;
    else if (ch === "]" && bracket > 0) bracket -= 1;
    else if (paren === 0 && bracket === 0) {
      if (ch === ";") {
        out += body.slice(stmtStart, i + 1);
        stmtStart = i + 1;
      } else if (ch === "{") {
        const closeBrace = findMatchingBrace(body, i);
        stmtStart = closeBrace + 1;
        i = closeBrace + 1;
        continue;
      }
    }
    i += 1;
  }
  if (stmtStart < len) out += body.slice(stmtStart);
  return out;
}

/** Scopes every style rule in `css` to `rootSelector` (default `.nuocad-root`).
 *  - Trusted stylesheets (`trustedRootSelectors: true`, Vite builds) keep `@font-face`, `@keyframes`, `@property`,
 *    and `@layer` order statements intact and scope all style rules inside `@layer`/`@media`/`@supports`/`@container`.
 *  - Untrusted theme stylesheets (`trustedRootSelectors: false`, imported JSON themes) fail closed: document-global
 *    at-rules (`@property`, `@font-face`, `@keyframes`, `@page`, `@layer ...;`, etc.) and nested CSS rule blocks inside
 *    style bodies are stripped so imported CSS can only apply flat declarations to `.nuocad-root` and its descendants. */
export function scopeCssToRoot(
  css: string,
  rootSelector = ".nuocad-root",
  options: ScopeCssOptions = {},
): string {
  let out = "";
  let i = 0;
  const len = css.length;
  const trusted = Boolean(options.trustedRootSelectors);

  while (i < len) {
    // Copy whitespace and comments verbatim.
    if (/\s/.test(css[i]!)) {
      const start = i;
      while (i < len && /\s/.test(css[i]!)) i += 1;
      out += css.slice(start, i);
      continue;
    }
    if (css[i] === "/" && css[i + 1] === "*") {
      const end = skipComment(css, i);
      out += css.slice(i, end);
      i = end;
      continue;
    }

    // Read prelude up to `{` or `;` (respecting strings, comments, parens, brackets).
    const preludeStart = i;
    let paren = 0;
    let bracket = 0;
    while (i < len) {
      const ch = css[i];
      if (ch === '"' || ch === "'") {
        i = skipString(css, i);
        continue;
      }
      if (ch === "/" && css[i + 1] === "*") {
        i = skipComment(css, i);
        continue;
      }
      if (ch !== undefined && /[0-9]/.test(ch)) {
        i = skipNumberOrDimension(css, i);
        continue;
      }
      if (isIdentStart(css, i)) {
        i = skipIdentOrUnquotedUrl(css, i);
        continue;
      }
      if (ch === "(") paren += 1;
      else if (ch === ")" && paren > 0) paren -= 1;
      else if (ch === "[") bracket += 1;
      else if (ch === "]" && bracket > 0) bracket -= 1;
      else if (paren === 0 && bracket === 0 && (ch === "{" || ch === ";" || ch === "}")) break;
      i += 1;
    }

    const prelude = css.slice(preludeStart, i);
    if (i >= len) {
      if (trusted) out += prelude;
      break;
    }

    const delim = css[i];
    if (delim === ";" || delim === "}") {
      // Untrusted theme CSS never keeps top-level semicolon at-rules (@layer order, @namespace, @charset, @import).
      if (trusted) out += prelude + delim;
      i += 1;
      continue;
    }

    // Delimiter is `{`: find matching `}`.
    const closeBrace = findMatchingBrace(css, i);
    const body = css.slice(i + 1, closeBrace);
    const trimmedPrelude = stripComments(prelude).trim();

    if (trimmedPrelude.startsWith("@")) {
      const atName = /^@([a-zA-Z0-9_-]+)/.exec(trimmedPrelude)?.[1]?.toLowerCase() ?? "";
      if (trusted) {
        if (VERBATIM_AT_RULES.has(atName)) {
          out += prelude + "{" + body + "}";
        } else if (TRANSPARENT_AT_RULES.has(atName)) {
          out += prelude + "{" + scopeCssToRoot(body, rootSelector, options) + "}";
        } else {
          out += prelude + "{" + scopeCssToRoot(body, rootSelector, options) + "}";
        }
      } else if (UNTRUSTED_ALLOWED_AT_RULES.has(atName)) {
        out += prelude + "{" + scopeCssToRoot(body, rootSelector, options) + "}";
      } else if (UNTRUSTED_UNWRAP_AT_RULES.has(atName)) {
        // Unwrap untrusted `@layer` blocks and constrain their inner rules directly to `rootSelector`.
        out += scopeCssToRoot(body, rootSelector, options);
      }
      // All other at-rules (@scope, @property, @font-face, @keyframes, @page, etc.) are dropped for untrusted theme CSS.
    } else {
      const scopedSelector = scopeSelectorList(prelude, rootSelector, options);
      const safeBody = trusted ? body : stripNestedBlocks(body);
      if (scopedSelector && (trusted || stripComments(safeBody).trim().length > 0)) {
        out += scopedSelector + " {" + safeBody + "}";
      }
    }

    i = closeBrace + 1;
  }

  return out;
}
