// Generates src/ui/generated/mcp-tutorial.ts from docs/mcp-tutorial.md: pre-rendered HTML fragments and table of
// contents for the Web and Electron editions of NuoCAD's Help › MCP Tutorial page.
//
//   bun scripts/gen-mcp-tutorial.ts           write src/ui/generated/mcp-tutorial.ts
//   bun scripts/gen-mcp-tutorial.ts --check   fail when the generated file differs from docs/mcp-tutorial.md
//
// Keeping the tutorial prose in docs/mcp-tutorial.md makes it readable on GitHub and reviewable as Markdown, while
// compiling it into src/ui/generated/ lets the standalone web build, nuocad.com releases, and embedded/Electron hosts
// consuming `nuocad/ui` bundle it with zero runtime Markdown parser dependencies and no external file 404s.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export type TutorialEdition = "web" | "electron";

export interface TocEntry {
  readonly id: string;
  readonly text: string;
}

export interface RenderedTutorial {
  readonly title: string;
  readonly toc: readonly TocEntry[];
  readonly bodyHtml: string;
}

export interface TutorialBundle {
  readonly web: RenderedTutorial;
  readonly electron: RenderedTutorial;
}

const REPO_BLOB_BASE = "https://github.com/ungerik/NuoCAD/blob/main";

export function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function slugify(text: string, seen: Map<string, number>): string {
  const base =
    text
      .toLowerCase()
      .replace(/`([^`]+)`/g, "$1")
      .replace(/[^a-z0-9\s-]/g, "")
      .trim()
      .replace(/\s+/g, "-") || "section";
  const count = seen.get(base) ?? 0;
  seen.set(base, count + 1);
  return count === 0 ? base : `${base}-${count}`;
}

/** Resolves a link target from docs/mcp-tutorial.md so relative repo links work inside a standalone Blob HTML page. */
export function resolveTutorialLink(href: string): string {
  if (/^(https?:|mailto:|#)/i.test(href)) return href;
  const [rawTarget, fragment] = href.split("#");
  const normalized = path.posix.normalize(path.posix.join("docs", rawTarget ?? ""));
  if (normalized.startsWith("..")) return href;
  return `${REPO_BLOB_BASE}/${normalized}${fragment ? `#${fragment}` : ""}`;
}

/** Keeps blocks tagged for `edition` and drops blocks tagged for other editions. Throws on unbalanced markers. */
export function filterEdition(markdown: string, edition: TutorialEdition): string {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  const stack: TutorialEdition[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const open = /^\s*<!--\s*edition:(web|electron)\s*-->\s*$/.exec(line);
    if (open) {
      stack.push(open[1] as TutorialEdition);
      continue;
    }
    if (/^\s*<!--\s*\/edition\s*-->\s*$/.test(line)) {
      if (stack.length === 0) throw new Error(`docs/mcp-tutorial.md:${i + 1}: unexpected <!-- /edition -->`);
      stack.pop();
      continue;
    }
    if (stack.every((e) => e === edition)) out.push(line);
  }
  if (stack.length > 0) throw new Error(`docs/mcp-tutorial.md: unclosed <!-- edition:${stack.at(-1)} -->`);
  return out.join("\n");
}

/** Renders inline Markdown (code spans, links, bold, italic) into escaped HTML. */
export function renderInline(text: string): string {
  // Extract inline code spans first so formatting characters inside code are left untouched.
  const codes: string[] = [];
  let work = text.replace(/`([^`]+)`/g, (_m, inner: string) => {
    const idx = codes.length;
    codes.push(`<code>${escapeHtml(inner)}</code>`);
    return `\u0000CODE${idx}\u0000`;
  });

  // Extract links before escaping so href attributes are validated and escaped properly.
  const links: string[] = [];
  work = work.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label: string, href: string) => {
    const idx = links.length;
    const resolved = resolveTutorialLink(href);
    const external = /^https?:/i.test(resolved);
    const attrs = external ? ` target="_blank" rel="noopener noreferrer"` : "";
    links.push(`<a href="${escapeHtml(resolved)}"${attrs}>${renderInlineNoLinks(label, codes)}</a>`);
    return `\u0000LINK${idx}\u0000`;
  });

  work = renderInlineNoLinks(work, codes);
  work = work.replace(/\u0000LINK(\d+)\u0000/g, (_m, i: string) => links[Number(i)] ?? "");
  return work;
}

function renderInlineNoLinks(text: string, codes: readonly string[]): string {
  let out = escapeHtml(text);
  out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, "$1<em>$2</em>");
  out = out.replace(/\u0000CODE(\d+)\u0000/g, (_m, i: string) => codes[Number(i)] ?? "");
  return out;
}

function stripInlineSyntax(text: string): string {
  return text.replace(/`([^`]+)`/g, "$1").replace(/\*\*([^*]+)\*\*/g, "$1").replace(/\*([^*]+)\*/g, "$1");
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split("|").map((cell) => cell.trim());
}

const isTableSeparator = (line: string): boolean => /^\s*\|?(\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/.test(line);

const isBlockStart = (line: string): boolean =>
  /^\s*$/.test(line) ||
  /^#{1,4}\s+/.test(line) ||
  /^```/.test(line) ||
  /^>\s?/.test(line) ||
  /^\s*[-*]\s+/.test(line) ||
  /^\s*\d+\.\s+/.test(line) ||
  /^\s*<!--\s*(tabs|\/tabs|tab:|\/tab)/.test(line);

interface RenderState {
  title: string;
  toc: TocEntry[];
  slugs: Map<string, number>;
  tabGroupId: number;
}

function renderBlocks(markdown: string, state: RenderState): string {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const html: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    if (/^\s*$/.test(line)) {
      i++;
      continue;
    }

    // Interactive tab group: <!-- tabs --> ... <!-- tab:Title --> ... <!-- /tab --> ... <!-- /tabs -->
    if (/^\s*<!--\s*tabs\s*-->\s*$/.test(line)) {
      i++;
      const tabs: { label: string; content: string }[] = [];
      let currentLabel: string | null = null;
      let currentLines: string[] = [];
      let closed = false;
      while (i < lines.length) {
        const cur = lines[i]!;
        const tabOpen = /^\s*<!--\s*tab:(.+?)\s*-->\s*$/.exec(cur);
        if (tabOpen) {
          if (currentLabel !== null) throw new Error(`docs/mcp-tutorial.md:${i + 1}: nested <!-- tab: --> without <!-- /tab -->`);
          currentLabel = tabOpen[1]!.trim();
          currentLines = [];
          i++;
          continue;
        }
        if (/^\s*<!--\s*\/tab\s*-->\s*$/.test(cur)) {
          if (currentLabel === null) throw new Error(`docs/mcp-tutorial.md:${i + 1}: unexpected <!-- /tab -->`);
          tabs.push({ label: currentLabel, content: renderBlocks(currentLines.join("\n"), state) });
          currentLabel = null;
          currentLines = [];
          i++;
          continue;
        }
        if (/^\s*<!--\s*\/tabs\s*-->\s*$/.test(cur)) {
          if (currentLabel !== null) throw new Error(`docs/mcp-tutorial.md:${i + 1}: unclosed <!-- tab:${currentLabel} --> before <!-- /tabs -->`);
          closed = true;
          i++;
          break;
        }
        if (currentLabel !== null) currentLines.push(cur);
        i++;
      }
      if (!closed) throw new Error("docs/mcp-tutorial.md: unclosed <!-- tabs -->");
      const group = `tabs-${++state.tabGroupId}`;
      const buttons = tabs
        .map(
          (t, idx) =>
            `<button type="button" class="tab-btn${idx === 0 ? " active" : ""}" role="tab" id="${group}-tab-${idx}" aria-selected="${idx === 0 ? "true" : "false"}" aria-controls="${group}-panel-${idx}" tabindex="${idx === 0 ? "0" : "-1"}" data-tab-index="${idx}">${escapeHtml(t.label)}</button>`,
        )
        .join("");
      const panels = tabs
        .map(
          (t, idx) =>
            `<div class="tab-panel${idx === 0 ? " active" : ""}" role="tabpanel" id="${group}-panel-${idx}" aria-labelledby="${group}-tab-${idx}"${idx === 0 ? "" : " hidden"}>${t.content}</div>`,
        )
        .join("");
      html.push(`<div class="tabs" data-tabs><div class="tab-list" role="tablist" aria-label="AI client setup">${buttons}</div>${panels}</div>`);
      continue;
    }

    // Fenced code block
    const fence = /^```([a-zA-Z0-9_-]*)\s*$/.exec(line);
    if (fence) {
      const lang = fence[1] ?? "";
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i]!)) {
        codeLines.push(lines[i]!);
        i++;
      }
      if (i < lines.length) i++;
      const code = escapeHtml(codeLines.join("\n"));
      const badge = lang ? `<span class="code-lang">${escapeHtml(lang)}</span>` : "<span></span>";
      html.push(
        `<div class="code-block"><div class="code-head">${badge}<button type="button" class="copy-btn" data-copy>Copy</button></div><pre><code>${code}</code></pre></div>`,
      );
      continue;
    }

    // Headings (# .. ####)
    const heading = /^(#{1,4})\s+(.+?)\s*$/.exec(line);
    if (heading) {
      const level = heading[1]!.length;
      const raw = heading[2]!;
      if (level === 1 && !state.title) {
        state.title = stripInlineSyntax(raw);
        i++;
        continue;
      }
      const id = slugify(raw, state.slugs);
      if (level === 2) state.toc.push({ id, text: stripInlineSyntax(raw) });
      html.push(`<h${level} id="${id}">${renderInline(raw)}</h${level}>`);
      i++;
      continue;
    }

    // Blockquote or GitHub-style callout (> [!NOTE], > [!TIP], > [!IMPORTANT], > [!WARNING])
    if (/^>\s?/.test(line)) {
      const qLines: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i]!)) {
        qLines.push(lines[i]!.replace(/^>\s?/, ""));
        i++;
      }
      const alert = /^\[!(NOTE|TIP|IMPORTANT|WARNING)\]\s*$/i.exec(qLines[0]?.trim() ?? "");
      if (alert) {
        const kind = alert[1]!.toLowerCase();
        const label = alert[1]!.charAt(0).toUpperCase() + alert[1]!.slice(1).toLowerCase();
        const body = renderBlocks(qLines.slice(1).join("\n"), state);
        html.push(`<aside class="callout callout-${kind}" role="note"><div class="callout-title">${label}</div><div class="callout-body">${body}</div></aside>`);
      } else {
        const body = renderBlocks(qLines.join("\n"), state);
        html.push(`<blockquote class="prompt-quote">${body}</blockquote>`);
      }
      continue;
    }

    // Pipe table
    if (line.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1]!)) {
      const headers = splitTableRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i]!.includes("|") && !/^\s*$/.test(lines[i]!)) {
        rows.push(splitTableRow(lines[i]!));
        i++;
      }
      const thead = `<thead><tr>${headers.map((h) => `<th>${renderInline(h)}</th>`).join("")}</tr></thead>`;
      const tbody = `<tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${renderInline(c)}</td>`).join("")}</tr>`).join("")}</tbody>`;
      html.push(`<div class="table-wrap"><table>${thead}${tbody}</table></div>`);
      continue;
    }

    // Unordered or ordered list
    const ulMatch = /^\s*[-*]\s+(.*)$/.exec(line);
    const olMatch = /^\s*\d+\.\s+(.*)$/.exec(line);
    if (ulMatch || olMatch) {
      const ordered = Boolean(olMatch);
      const itemRe = ordered ? /^\s*\d+\.\s+(.*)$/ : /^\s*[-*]\s+(.*)$/;
      const items: string[] = [];
      while (i < lines.length) {
        const m = itemRe.exec(lines[i]!);
        if (!m) break;
        const parts = [m[1]!.trim()];
        i++;
        while (i < lines.length && !/^\s*$/.test(lines[i]!) && !isBlockStart(lines[i]!)) {
          parts.push(lines[i]!.trim());
          i++;
        }
        items.push(`<li>${renderInline(parts.join(" "))}</li>`);
      }
      const tag = ordered ? "ol" : "ul";
      html.push(`<${tag}>${items.join("")}</${tag}>`);
      continue;
    }

    // Paragraph
    const para: string[] = [line.trim()];
    i++;
    while (i < lines.length && !isBlockStart(lines[i]!)) {
      para.push(lines[i]!.trim());
      i++;
    }
    html.push(`<p>${renderInline(para.join(" "))}</p>`);
  }

  return html.join("\n");
}

/** Renders `docs/mcp-tutorial.md` for one edition into a title, H2 table of contents, and HTML body fragment. */
export function renderMarkdown(markdown: string, edition: TutorialEdition): RenderedTutorial {
  const filtered = filterEdition(markdown, edition);
  const state: RenderState = { title: "", toc: [], slugs: new Map(), tabGroupId: 0 };
  const bodyHtml = renderBlocks(filtered, state);
  return {
    title: state.title || "NuoCAD MCP Tutorial",
    toc: state.toc,
    bodyHtml,
  };
}

export function buildTutorialData(markdown: string): TutorialBundle {
  return {
    web: renderMarkdown(markdown, "web"),
    electron: renderMarkdown(markdown, "electron"),
  };
}

export function generateModule(markdown: string): string {
  const data = buildTutorialData(markdown);
  return [
    "// AUTO-GENERATED from docs/mcp-tutorial.md by scripts/gen-mcp-tutorial.ts — do not edit by hand.",
    "// Regenerate: bun scripts/gen-mcp-tutorial.ts",
    "",
    'export type TutorialEdition = "web" | "electron";',
    "",
    "export interface TutorialTocEntry {",
    "  readonly id: string;",
    "  readonly text: string;",
    "}",
    "",
    "export interface CompiledTutorial {",
    "  readonly title: string;",
    "  readonly toc: readonly TutorialTocEntry[];",
    "  readonly bodyHtml: string;",
    "}",
    "",
    `export const MCP_TUTORIAL_DATA: Readonly<Record<TutorialEdition, CompiledTutorial>> = ${JSON.stringify(data, null, 2)};`,
    "",
  ].join("\n");
}

export const USAGE = "usage: bun scripts/gen-mcp-tutorial.ts [--check]";

export function parseCliArgs(argv: readonly string[]): { readonly kind: "run" | "check" | "help" } | { readonly kind: "error"; readonly message: string } {
  let check = false;
  for (const arg of argv) {
    if (arg === "-h" || arg === "--help") return { kind: "help" };
    if (arg === "--check") check = true;
    else return { kind: "error", message: `unknown argument: ${arg}` };
  }
  return { kind: check ? "check" : "run" };
}

const isEntry = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isEntry) {
  const parsed = parseCliArgs(process.argv.slice(2));
  if (parsed.kind === "help") {
    process.stdout.write(`${USAGE}\n`);
    process.exit(0);
  }
  if (parsed.kind === "error") {
    process.stderr.write(`${parsed.message}\n${USAGE}\n`);
    process.exit(2);
  }
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const srcPath = path.join(root, "docs/mcp-tutorial.md");
  const outPath = path.join(root, "src/ui/generated/mcp-tutorial.ts");
  const markdown = fs.readFileSync(srcPath, "utf8");
  const generated = generateModule(markdown);
  if (parsed.kind === "check") {
    const existing = fs.existsSync(outPath) ? fs.readFileSync(outPath, "utf8") : "";
    if (existing !== generated) {
      process.stderr.write("src/ui/generated/mcp-tutorial.ts is out of date with docs/mcp-tutorial.md\n");
      process.exit(1);
    }
  } else {
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, generated, "utf8");
    process.stderr.write(`wrote ${path.relative(root, outPath)}\n`);
  }
}
