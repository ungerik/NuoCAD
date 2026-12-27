// Ignore rules when loading a NuoCAD project from a directory or shared filesystem (docs/plans/2026-12-21-file-storage.md,
// Decision D2):
//
// 1. All dotfiles / dot-directories (any segment starting with `.`) and OS hidden/icon artifacts (`Icon\r`, `desktop.ini`,
//    `Thumbs.db`, `ehthumbs.db`) are always ignored so `.git/`, `.github/`, `.DS_Store`, `.gitignore`, `.nuocad-ignore`,
//    `.directory`, etc. never enter `Project.files` and are never deleted on save.
// 2. A default ignore set (active even when no `.nuocad-ignore` file is present) auto-ignores standard repository /
//    GitHub template files (`README.md`, `LICENSE`, `LICENSE.*`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `SECURITY.md`,
//    `CHANGELOG.md`) when loading directly from a repository root.
// 3. Shared directories and repos may additionally carry a `.nuocad-ignore` file with gitignore-style patterns (comments,
//    globs `*`, `**`, `?`, anchored `/`, directory-only trailing `/`, and `!` negation). No pattern hides the design's own
//    `assets/<sha256>.<ext>`, and any other file in `assets/` is the user's and ignored.

import { ASSET_PATTERN } from "./tree.js";

export const NUOCAD_IGNORE_FILE = ".nuocad-ignore";

/** OS metadata / icon artifacts that lack a leading dot but must never be treated as project data. */
const SYSTEM_HIDDEN_NAMES: ReadonlySet<string> = new Set([
  "icon\r",
  "desktop.ini",
  "thumbs.db",
  "ehthumbs.db",
  "ehthumbs_vista.db",
]);

/** Default `.nuocad-ignore` patterns active even when no `.nuocad-ignore` file exists: auto-ignores GitHub template
 *  and standard repository documentation files when loading from a repo root. */
export const DEFAULT_IGNORE_PATTERNS: readonly string[] = [
  "README.md",
  "readme.md",
  "README.txt",
  "README",
  "LICENSE",
  "LICENSE.*",
  "LICENCE",
  "LICENCE.*",
  "COPYING",
  "CONTRIBUTING.md",
  "CODE_OF_CONDUCT.md",
  "SECURITY.md",
  "CHANGELOG.md",
];

/** Whether any path segment is a dotfile/dotdir (`.git`, `.DS_Store`, `.nuocad-ignore`, ...) or an OS hidden artifact. */
export function isHiddenSystemPath(relPath: string): boolean {
  const normalized = normalizeRel(relPath);
  if (!normalized) return false;
  for (const seg of normalized.split("/")) {
    if (!seg) continue;
    if (seg.startsWith(".")) return true;
    if (SYSTEM_HIDDEN_NAMES.has(seg.toLowerCase())) return true;
  }
  return false;
}

type GlobToken =
  | { readonly kind: "lit"; readonly ch: string }
  | { readonly kind: "any" }
  | { readonly kind: "class"; readonly negate: boolean; readonly ranges: readonly (readonly [number, number])[] }
  | { readonly kind: "star" }
  | { readonly kind: "globstar" }
  | { readonly kind: "globstarSlash" };

interface CompiledRule {
  readonly negate: boolean;
  readonly dirOnly: boolean;
  readonly basenameOnly: boolean;
  readonly tokens: readonly GlobToken[];
}

export interface IgnoreMatcher {
  /** Whether `relPath` (POSIX `/` relative path inside the project root) should be ignored on load and untouched on save. */
  ignores(relPath: string, isDir?: boolean): boolean;
}

/** Parses a `.nuocad-ignore` file (gitignore syntax) into raw pattern lines, preserving leading `\#` and `\!` escapes
 *  and escaped trailing spaces (`\ `) until `compileRule` interprets them. */
export function parseIgnoreFile(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    // Trim unescaped trailing spaces while keeping `\ ` escaped spaces intact.
    let line = raw;
    while (line.endsWith(" ") && !line.endsWith("\\ ")) line = line.slice(0, -1);
    if (!line || line.startsWith("#")) continue;
    out.push(line);
  }
  return out;
}

export const MAX_IGNORE_BYTES = 64 * 1024;
const MAX_IGNORE_RULES = 2_000;
const MAX_WILDCARDS_PER_RULE = 20;

/** Builds an ignore matcher from optional `.nuocad-ignore` file text and/or extra patterns. Dotfiles and system hidden
 *  files are always ignored; `includeDefaults` (default true) includes `DEFAULT_IGNORE_PATTERNS` before user patterns so
 *  a `.nuocad-ignore` negation (`!README.md`) can override a default template pattern if desired. */
export function createIgnoreMatcher(options?: { readonly ignoreFileText?: string | null; readonly patterns?: readonly string[]; readonly includeDefaults?: boolean }): IgnoreMatcher {
  const rawPatterns: string[] = [];
  if (options?.includeDefaults !== false) rawPatterns.push(...DEFAULT_IGNORE_PATTERNS);
  if (options?.ignoreFileText) {
    const bounded = options.ignoreFileText.length > MAX_IGNORE_BYTES ? options.ignoreFileText.slice(0, MAX_IGNORE_BYTES) : options.ignoreFileText;
    rawPatterns.push(...parseIgnoreFile(bounded).slice(0, MAX_IGNORE_RULES));
  }
  if (options?.patterns) rawPatterns.push(...options.patterns.slice(0, MAX_IGNORE_RULES));
  const rules = rawPatterns.map(compileRule).filter((r): r is CompiledRule => r !== null);

  return {
    ignores(relPath: string, isDir = false): boolean {
      const norm = normalizeRel(relPath);
      if (!norm) return false;
      if (isHiddenSystemPath(norm)) return true;
      // The design's own files in assets/ are part of it whatever a pattern says (`*.step`), and any others there are the
      // user's, which are no part of it.
      if (norm === "assets" && isDir) return false;
      if (norm.startsWith("assets/")) return !ASSET_PATTERN.test(norm);
      // Check parent directory prefixes too: if a parent dir is ignored, everything inside it is ignored.
      const parts = norm.split("/");
      for (let i = 1; i < parts.length; i++) {
        const parent = parts.slice(0, i).join("/");
        if (matchesRules(rules, parent, true)) return true;
      }
      return matchesRules(rules, norm, isDir);
    },
  };
}

function matchesRules(rules: readonly CompiledRule[], normPath: string, isDir: boolean): boolean {
  const base = normPath.slice(normPath.lastIndexOf("/") + 1);
  let ignored = false;
  for (const rule of rules) {
    if (rule.dirOnly && !isDir) continue;
    const target = rule.basenameOnly ? base : normPath;
    if (matchGlobTokens(rule.tokens, target)) ignored = !rule.negate;
  }
  return ignored;
}

function normalizeRel(p: string): string {
  return p.replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/+$/, "");
}

function compileRule(raw: string): CompiledRule | null {
  let pat = raw;
  while (pat.endsWith(" ") && !pat.endsWith("\\ ")) pat = pat.slice(0, -1);
  if (!pat || pat.startsWith("#")) return null;
  let negate = false;
  if (pat.startsWith("!")) {
    negate = true;
    pat = pat.slice(1);
  } else if (pat.startsWith("\\#") || pat.startsWith("\\!")) {
    pat = pat.slice(1);
  }
  pat = pat.replace(/\\ /g, " ");
  if (!pat) return null;
  let dirOnly = false;
  if (pat.endsWith("/")) {
    dirOnly = true;
    pat = pat.slice(0, -1);
  }
  if (!pat) return null;
  let anchored = false;
  if (pat.startsWith("/")) {
    anchored = true;
    pat = pat.slice(1);
  }
  const hasSlash = pat.includes("/");
  const basenameOnly = !anchored && !hasSlash;
  const collapsed = pat.replace(/(?:\*\*\/)+/g, "**/").replace(/\*{3,}/g, "**");
  let wildcards = 0;
  for (let i = 0; i < collapsed.length; i++) {
    if (collapsed[i] === "*" || collapsed[i] === "?") wildcards++;
  }
  if (wildcards > MAX_WILDCARDS_PER_RULE) return null;
  const tokens = tokenizeGlob(collapsed);
  return { negate, dirOnly, basenameOnly, tokens };
}

function tokenizeGlob(glob: string): GlobToken[] {
  const tokens: GlobToken[] = [];
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i]!;
    if (ch === "*") {
      if (glob[i + 1] === "*") {
        if (glob[i + 2] === "/") {
          tokens.push({ kind: "globstarSlash" });
          i += 2;
        } else {
          tokens.push({ kind: "globstar" });
          i += 1;
        }
      } else {
        tokens.push({ kind: "star" });
      }
    } else if (ch === "?") {
      tokens.push({ kind: "any" });
    } else if (ch === "[") {
      const end = glob.indexOf("]", i + 1);
      if (end > i + 1) {
        const body = glob.slice(i + 1, end);
        const negate = body.startsWith("!") || body.startsWith("^");
        const content = negate ? body.slice(1) : body;
        const ranges: [number, number][] = [];
        for (let k = 0; k < content.length; k++) {
          if (k + 2 < content.length && content[k + 1] === "-") {
            const lo = content.charCodeAt(k);
            const hi = content.charCodeAt(k + 2);
            if (lo <= hi) ranges.push([lo, hi]);
            k += 2;
          } else {
            const code = content.charCodeAt(k);
            ranges.push([code, code]);
          }
        }
        tokens.push({ kind: "class", negate, ranges });
        i = end;
      } else {
        tokens.push({ kind: "lit", ch: "[" });
      }
    } else {
      tokens.push({ kind: "lit", ch });
    }
  }
  return tokens;
}

/** Iterative O(n * m) DP glob matcher: completely immune to catastrophic backtracking (ReDoS). */
function matchGlobTokens(tokens: readonly GlobToken[], str: string): boolean {
  const n = str.length;
  let dp = new Uint8Array(n + 1);
  dp[0] = 1;
  for (const tok of tokens) {
    const next = new Uint8Array(n + 1);
    if (tok.kind === "lit") {
      for (let j = 0; j < n; j++) {
        if (dp[j] && str[j] === tok.ch) next[j + 1] = 1;
      }
    } else if (tok.kind === "any") {
      for (let j = 0; j < n; j++) {
        if (dp[j] && str[j] !== "/") next[j + 1] = 1;
      }
    } else if (tok.kind === "class") {
      for (let j = 0; j < n; j++) {
        if (!dp[j] || str[j] === "/") continue;
        const code = str.charCodeAt(j);
        let inRange = false;
        for (const [lo, hi] of tok.ranges) {
          if (code >= lo && code <= hi) {
            inRange = true;
            break;
          }
        }
        if (inRange !== tok.negate) next[j + 1] = 1;
      }
    } else if (tok.kind === "star") {
      let active = false;
      for (let j = 0; j <= n; j++) {
        if (dp[j]) active = true;
        if (active) next[j] = 1;
        if (j < n && str[j] === "/") active = false;
      }
    } else if (tok.kind === "globstar") {
      let active = false;
      for (let j = 0; j <= n; j++) {
        if (dp[j]) active = true;
        if (active) next[j] = 1;
      }
    } else {
      // globstarSlash (`**/`): matches empty string or any prefix ending at `/`.
      let active = false;
      for (let j = 0; j <= n; j++) {
        if (dp[j]) {
          next[j] = 1;
          active = true;
        }
        if (active && j < n && str[j] === "/") next[j + 1] = 1;
      }
    }
    dp = next;
  }
  return dp[n] === 1;
}
