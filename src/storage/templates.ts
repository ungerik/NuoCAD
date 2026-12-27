// Default repository template files committed when creating a new GitHub/Git repository for a NuoCAD project
// (docs/plans/2026-12-21-file-storage.md, Decision D3). All files generated here are auto-ignored by
// `src/project/ignore.ts` (`DEFAULT_IGNORE_PATTERNS` + dotfile rules) when loading directly from the repo root.

import { NUOCAD_IGNORE_FILE } from "../project/ignore.js";
import { PREVIEW_FILE } from "../project/tree.js";
import type { ProjectEncoding } from "./types.js";

export interface RepoTemplateOptions {
  /** Human-readable project / repository name. */
  readonly name: string;
  /** Optional short description for README.md. */
  readonly description?: string | undefined;
  /** Project directory inside the repo (`""` for repo root, or e.g. `"parts/bracket"`). */
  readonly subpath: string;
  /** How the project is stored inside the repo (`"directory"` default, or `"zip"`). */
  readonly encoding: ProjectEncoding;
  /** Whether a preview image (`preview.png`) is present alongside unpacked project files. */
  readonly hasPreview?: boolean | undefined;
  /** Optional custom template files to merge over (or add beside) the defaults. */
  readonly customFiles?: ReadonlyMap<string, Uint8Array> | undefined;
}

const enc = new TextEncoder();

/** Builds the default template files for a newly created NuoCAD Git/GitHub repository:
 *  - `README.md` with project title, description, optional preview image embed, and NuoCAD instructions
 *  - `.gitignore` ignoring session tracks (`sessions/`), OS folder-icon files (`Icon?`, `desktop.ini`, `.directory`,
 *    `.nuocad-icon.ico`), `.DS_Store`, `Thumbs.db`
 *  - `.gitattributes` marking binary assets and UTF-8 JSONL logs cleanly
 *  - `.nuocad-ignore` starter ignore file for shared-repository files */
export function defaultRepoTemplate(options: RepoTemplateOptions): Map<string, Uint8Array> {
  const cleanSub = options.subpath.replace(/^\/+|\/+$/g, "");
  const previewPath =
    options.encoding === "directory" && options.hasPreview !== false
      ? cleanSub
        ? `${cleanSub}/${PREVIEW_FILE}`
        : PREVIEW_FILE
      : null;

  const readmeLines: string[] = [`# ${options.name}`, ""];
  if (options.description?.trim()) {
    readmeLines.push(options.description.trim(), "");
  }
  if (previewPath) {
    readmeLines.push(`![${options.name} preview](${previewPath})`, "");
  }
  readmeLines.push(
    "Created with [NuoCAD](https://nuocad.com).",
    "",
    cleanSub
      ? `This repository stores NuoCAD projects in subdirectories (starting with \`${cleanSub}/\`).`
      : "Open this repository directly in NuoCAD to view, edit, or replay the parametric construction history.",
    "",
  );

  const gitignore = [
    "# NuoCAD local session tracks (view/pointer/dialog recordings)",
    "sessions/",
    "",
    "# OS metadata and local folder-icon artifacts",
    ".DS_Store",
    "Icon?",
    "desktop.ini",
    ".nuocad-icon.ico",
    ".directory",
    "Thumbs.db",
    "ehthumbs.db",
    "",
  ].join("\n");

  const gitattributes = [
    "# NuoCAD text logs and manifests",
    "*.jsonl text eol=lf",
    "manifest.json text eol=lf",
    "",
    "# NuoCAD binary archives and media assets",
    "*.nuocad binary",
    "*.png binary",
    "*.jpg binary",
    "*.jpeg binary",
    "*.webp binary",
    "*.webm binary",
    "*.ogg binary",
    "*.m4a binary",
    "*.mp3 binary",
    "*.wav binary",
    "*.3mf binary",
    "*.glb binary",
    "*.stl binary",
    "",
    "# A project's assets are named by their hash: other line endings would make them unreadable",
    "**/assets/** -text",
    "",
  ].join("\n");

  const nuocadIgnore = [
    "# Files ignored when NuoCAD loads a project from this repository.",
    "# Dotfiles, OS hidden files, README.md and LICENSE are always ignored by default.",
    "# Files the design itself keeps in assets/ are never ignored.",
    "# Add any extra documentation, build scripts, or exported artifacts below:",
    "docs/",
    "exports/",
    "*.stl",
    "*.3mf",
    "*.step",
    "*.dxf",
    "",
  ].join("\n");

  const files = new Map<string, Uint8Array>([
    ["README.md", enc.encode(readmeLines.join("\n"))],
    [".gitignore", enc.encode(gitignore)],
    [".gitattributes", enc.encode(gitattributes)],
    [NUOCAD_IGNORE_FILE, enc.encode(nuocadIgnore)],
  ]);

  if (options.customFiles) {
    for (const [k, v] of options.customFiles) files.set(k, v);
  }
  return files;
}
