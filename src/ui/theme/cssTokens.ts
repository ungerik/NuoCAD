// How CSS text is read, character by character, as CSS Syntax Level 3 has it: its escapes, names and numbers. The scoping
// of theme CSS (cssScope.ts) and the check of what it fetches (cssSanitizer.ts) both read with these, so what one takes
// for a name or a string the other does too.

const NAME_ESCAPES = /\\(?:([0-9a-fA-F]{1,6})(?:\r\n|[ \t\n\f\r])?|([^]))/g;

export function decodeCssEscapes(text: string): string {
  return text.replace(NAME_ESCAPES, (_, hex?: string, ch?: string) =>
    hex ? String.fromCodePoint(Math.min(Number.parseInt(hex, 16), 0x10ffff)) : (ch ?? ""),
  );
}

export function isCssNewline(ch: string | undefined): boolean {
  return ch === "\n" || ch === "\r" || ch === "\f";
}

export function isCssWhitespace(ch: string | undefined): boolean {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f";
}

export function isValidEscape(css: string, i: number): boolean {
  return css[i] === "\\" && i + 1 < css.length && !isCssNewline(css[i + 1]);
}

export function skipCssEscape(css: string, i: number): number {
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

export function isIdentStart(css: string, i: number): boolean {
  const ch = css[i];
  if (isIdentStartChar(ch)) return true;
  if (ch === "-") {
    const next = css[i + 1];
    return next === "-" || isIdentStartChar(next) || isValidEscape(css, i + 1);
  }
  return isValidEscape(css, i);
}

export function skipIdent(css: string, start: number): number {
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
export function skipNumberOrDimension(css: string, start: number): number {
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

/** Past the string that starts at `start`; `closed` false where a line break or the end of the text cuts it off. */
export function skipCssString(css: string, start: number): { readonly end: number; readonly closed: boolean } {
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
