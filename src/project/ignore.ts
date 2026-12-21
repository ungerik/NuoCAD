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
//    globs `*`, `**`, `?`, anchored `/`, directory-only trailing `/`, and `!` negation).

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

interface CompiledRule {
  readonly negate: boolean;
  readonly dirOnly: boolean;
  readonly basenameOnly: boolean;
  readonly re: RegExp;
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

const MAX_IGNORE_BYTES = 64 * 1024;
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
    if (rule.re.test(target)) ignored = !rule.negate;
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
  // Collapse redundant adjacent wildcards to avoid catastrophic ReDoS backtracking on untrusted `.nuocad-ignore` files.
  const collapsed = pat.replace(/(?:\*\*\/)+/g, "**/").replace(/\*{3,}/g, "**");
  let wildcards = 0;
  for (let i = 0; i < collapsed.length; i++) {
    if (collapsed[i] === "*" || collapsed[i] === "?") wildcards++;
  }
  if (wildcards > MAX_WILDCARDS_PER_RULE) return null;
  const regexSrc = globToRegex(collapsed);
  try {
    const re = new RegExp(`^${regexSrc}$`);
    return { negate, dirOnly, basenameOnly, re };
  } catch {
    // Malformed character classes (e.g. `[z-a]` or `[\]`) are skipped safely instead of crashing load/save.
    return null;
  }
}

function globToRegex(glob: string): string {
  let out = "";
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i]!;
    if (ch === "*") {
      if (glob[i + 1] === "*") {
        // `**/` matches zero or more directories; trailing `**` matches anything.
        if (glob[i + 2] === "/") {
          out += "(?:.*/)?";
          i += 2;
        } else {
          out += ".*";
          i += 1;
        }
      } else {
        out += "[^/]*";
      }
    } else if (ch === "?") {
      out += "[^/]";
    } else if (ch === "[") {
      const end = glob.indexOf("]", i + 1);
      if (end > i + 1) {
        let cls = glob.slice(i + 1, end);
        if (cls.startsWith("!")) cls = "^" + cls.slice(1);
        out += `[${cls}]`;
        i = end;
      } else {
        out += "\\[";
      }
    } else if (/[.+^${}()|\\]/.test(ch)) {
      out += "\\" + ch;
    } else {
      out += ch;
    }
  }
  return out;
}
