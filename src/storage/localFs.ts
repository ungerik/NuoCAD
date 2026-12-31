// Local filesystem StorageBackend for Node / Electron / nuocad-mcp (docs/plans/2026-12-21-file-storage.md, Decisions
// D1 and D2). Supports:
//   - `.nuocad` ZIP files (max compression level 9, `preview.png` uncompressed level 0)
//   - Unpacked project directories (mirroring the zip structure, great for Electron debugging and Git-managed folders)
//   - Bare `.jsonl` logs (legacy / single-file log fallback)
//
// When loading a directory: always ignores dotfiles, system hidden files (`Icon\r`, `desktop.ini`, `Thumbs.db`),
// default repo template files (`README.md`, `LICENSE*`, ...), and any `.nuocad-ignore` patterns. Symlinks escaping the
// project root are refused. Writes use atomic temp-file + rename in write-before-reference order (`assets/*` first,
// sidecars/preview next, `log.jsonl` and `manifest.json` last), skipping unchanged content-addressed assets.

import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { readDesignFile, readZipPreview, writeProject } from "../project/container.js";
import { createIgnoreMatcher, MAX_IGNORE_BYTES, NUOCAD_IGNORE_FILE, type IgnoreMatcher } from "../project/ignore.js";
import {
  assetsToCompare,
  entriesToProject,
  entryDigests,
  foldersOf,
  foldName,
  folderToken,
  folderUse,
  LOG_FILE,
  MANIFEST_FILE,
  MAX_ENTRIES,
  MAX_PART_BYTES,
  MAX_TOTAL_BYTES,
  pathError,
  planFolderSave,
  PREVIEW_FILE,
  PROJECT_EXTENSION,
  ProjectBoundsError,
  projectToEntries,
  type FolderSave,
  type Project,
} from "../project/tree.js";
import { errorText } from "../util/error.js";
import { withLeftovers } from "./folder.js";
import {
  StorageError,
  type LoadedProject,
  type ProjectEncoding,
  type ProjectLocator,
  type ProjectSummary,
  type SavedState,
  type SaveOptions,
  type StorageBackend,
  type StorageCapabilities,
} from "./types.js";

export const LOCAL_FS_BACKEND_ID = "local-fs";

function assertSafeSiblingName(name: string): void {
  if (!name || name.includes("/") || name.includes("\\") || name.includes("\0") || name === "." || name === "..") {
    throw new StorageError("BadFormat", `invalid sibling filename ${JSON.stringify(name)}`);
  }
}

export interface LocalFsOptions {
  /** Optional confinement root (used by `nuocad-mcp`). When omitted (Electron desktop app), any path is allowed. */
  readonly root?: string;
  /** Default encoding when saving a new project without an explicit encoding (default `"zip"`). */
  readonly defaultEncoding?: "zip" | "directory";
}

function isBelowOrEqual(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

/** Creates a `ProjectLocator` for a local file or directory path. */
export function localLocator(filePath: string, encoding: ProjectEncoding, displayName?: string): ProjectLocator {
  const base = path.basename(filePath).replace(/\.(nuocad|jsonl|zip)$/i, "") || "Untitled";
  return {
    backend: LOCAL_FS_BACKEND_ID,
    encoding,
    displayName: displayName ?? base,
    displayPath: filePath,
    params: { path: filePath },
  };
}

/** Auto-detects whether an existing path on disk is a directory project, a `.nuocad` zip, or a bare `.jsonl` log. */
export function detectLocalEncoding(targetPath: string): ProjectEncoding | null {
  try {
    const st = fs.statSync(targetPath);
    if (st.isDirectory()) {
      const hasManifest = fs.existsSync(path.join(targetPath, MANIFEST_FILE));
      const hasLog = fs.existsSync(path.join(targetPath, LOG_FILE));
      return hasManifest && hasLog ? "directory" : null;
    }
    if (!st.isFile()) return null;
    const ext = path.extname(targetPath).toLowerCase();
    if (ext === ".jsonl") return "bare-log";
    return "zip";
  } catch {
    return null;
  }
}

export class LocalFsBackend implements StorageBackend {
  readonly id = LOCAL_FS_BACKEND_ID;
  readonly label = "Local Filesystem";
  readonly capabilities: StorageCapabilities;
  private readonly rootReal: string | null;

  constructor(options: LocalFsOptions = {}) {
    this.rootReal = options.root ? fs.realpathSync(options.root) : null;
    this.capabilities = {
      encodings: ["zip", "directory", "bare-log"],
      defaultEncoding: options.defaultEncoding ?? "zip",
      canList: true,
      canFastPreview: true,
      canWriteSiblings: true,
      canReadSiblings: true,
      versioned: false,
    };
  }

  private resolveTarget(locator: ProjectLocator, mustExist: boolean): string {
    const raw = locator.params["path"];
    if (typeof raw !== "string" || !raw) throw new StorageError("BadFormat", "local-fs locator is missing params.path");
    const resolved = this.rootReal ? path.resolve(this.rootReal, raw) : path.resolve(raw);
    if (!this.rootReal) {
      if (mustExist && !fs.existsSync(resolved)) throw new StorageError("NotFound", `${raw}: no such file or directory`);
      return resolved;
    }
    let real: string;
    try {
      real = mustExist ? fs.realpathSync(resolved) : resolveClosestExisting(resolved);
    } catch (e) {
      if (e instanceof StorageError) throw e;
      throw new StorageError("NotFound", `${raw}: no such file or directory`);
    }
    if (!isBelowOrEqual(this.rootReal, real)) {
      throw new StorageError("Forbidden", `${raw} is outside ${this.rootReal}`);
    }
    return real;
  }

  async load(locator: ProjectLocator): Promise<LoadedProject> {
    const target = this.resolveTarget(locator, true);
    const st = fs.statSync(target);
    const encoding: ProjectEncoding = st.isDirectory() ? "directory" : locator.encoding === "directory" ? "zip" : locator.encoding;

    if (encoding === "directory") {
      if (!st.isDirectory()) throw new StorageError("BadFormat", `${target} is not a directory`);
      return loadDirectory(target, { ...locator, encoding: "directory" });
    }

    if (!st.isFile()) throw new StorageError("BadFormat", `${target} is not a file`);
    if (st.size > MAX_PART_BYTES) throw new StorageError("TooLarge", `${target} is ${st.size} bytes, more than ${MAX_PART_BYTES}`);
    const bytes = new Uint8Array(fs.readFileSync(target));
    const read = readDesignFile(bytes);
    if (!read.ok) throw new StorageError("BadFormat", `${target}: ${read.code}: ${read.what}`);
    const resolvedEncoding: ProjectEncoding = read.zip ? "zip" : "bare-log";
    const digests = read.zip ? entryDigests(projectToEntries(read.project)) : undefined;
    return {
      project: read.project,
      locator: { ...locator, encoding: resolvedEncoding },
      revisionToken: `${st.mtimeMs}:${st.size}`,
      ...(digests ? { entryDigests: digests } : {}),
    };
  }

  async save(locator: ProjectLocator, project: Project, options?: SaveOptions): Promise<SavedState> {
    const target = this.resolveTarget(locator, false);
    const encoding = locator.encoding;

    if (encoding === "directory") {
      return saveDirectory(target, { ...locator, encoding: "directory" }, project, options, this.rootReal ?? undefined);
    }

    if (encoding === "bare-log") {
      if (!options?.force && options?.previous?.revisionToken && fs.existsSync(target)) {
        const cur = fs.statSync(target);
        const remote = `${cur.mtimeMs}:${cur.size}`;
        if (remote !== options.previous.revisionToken) {
          throw new StorageError("Conflict", `${target} changed on disk since it was loaded`, { remoteRevision: remote });
        }
      }
      const bytes = new TextEncoder().encode(project.log);
      if (bytes.length > MAX_PART_BYTES) throw new StorageError("TooLarge", `the log is ${bytes.length} bytes, more than ${MAX_PART_BYTES}`);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      writeFileAtomic(target, bytes);
      const st = fs.statSync(target);
      return { locator, revisionToken: `${st.mtimeMs}:${st.size}` };
    }

    if (!options?.force && options?.previous?.revisionToken && fs.existsSync(target)) {
      const cur = fs.statSync(target);
      const remote = `${cur.mtimeMs}:${cur.size}`;
      if (remote !== options.previous.revisionToken) {
        throw new StorageError("Conflict", `${target} changed on disk since it was loaded`, { remoteRevision: remote });
      }
    }

    let bytes: Uint8Array;
    try {
      bytes = writeProject(project, undefined, { includeSessions: options?.includeSessions });
    } catch (e) {
      if (e instanceof ProjectBoundsError) throw new StorageError("TooLarge", e.message, { cause: e });
      throw new StorageError("IO", errorText(e), { cause: e });
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    writeFileAtomic(target, bytes);
    if (options?.alsoExports?.length) {
      const dir = path.dirname(target);
      for (const exp of options.alsoExports) {
        assertSafeSiblingName(exp.name);
        const out = path.join(dir, exp.name);
        if (this.rootReal && !isBelowOrEqual(this.rootReal, out)) {
          throw new StorageError("Forbidden", `${exp.name} is outside ${this.rootReal}`);
        }
        assertNoSymlinkEscape(out, this.rootReal ?? fs.realpathSync(dir));
        writeFileAtomic(out, exp.bytes);
      }
    }
    const st = fs.statSync(target);
    return {
      locator,
      revisionToken: `${st.mtimeMs}:${st.size}`,
      entryDigests: entryDigests(projectToEntries(project, undefined, { includeSessions: options?.includeSessions })),
    };
  }

  async readPreview(locator: ProjectLocator): Promise<Uint8Array | null> {
    let target: string;
    try {
      target = this.resolveTarget(locator, true);
    } catch {
      return null;
    }
    try {
      const st = fs.statSync(target);
      if (st.isDirectory()) {
        const targetReal = fs.realpathSync(target);
        const previewPath = path.join(targetReal, PREVIEW_FILE);
        if (!fs.existsSync(previewPath)) return null;
        const previewReal = fs.realpathSync(previewPath);
        if (!isBelowOrEqual(targetReal, previewReal)) return null;
        if (this.rootReal && !isBelowOrEqual(this.rootReal, previewReal)) return null;
        const pst = fs.statSync(previewReal);
        if (!pst.isFile() || pst.size > MAX_PART_BYTES) return null;
        return new Uint8Array(fs.readFileSync(previewReal));
      }
      if (!st.isFile() || st.size > MAX_PART_BYTES) return null;
      return readZipPreview(new Uint8Array(fs.readFileSync(target)));
    } catch {
      return null;
    }
  }

  async list(scope?: Readonly<Record<string, unknown>>): Promise<readonly ProjectSummary[]> {
    const dirRaw = typeof scope?.["path"] === "string" ? scope["path"] : this.rootReal ?? process.cwd();
    const dir = this.resolveTarget(localLocator(dirRaw, "directory"), true);
    const st = fs.statSync(dir);
    if (!st.isDirectory()) throw new StorageError("BadFormat", `${dir} is not a directory`);

    const out: ProjectSummary[] = [];
    // If the directory itself is a project root, include it first.
    if (fs.existsSync(path.join(dir, MANIFEST_FILE)) && fs.existsSync(path.join(dir, LOG_FILE))) {
      const logSt = fs.statSync(path.join(dir, LOG_FILE));
      out.push({
        locator: localLocator(dir, "directory"),
        name: path.basename(dir).replace(/\.nuocad$/i, "") || "Untitled",
        encoding: "directory",
        modifiedAt: logSt.mtime.toISOString(),
        hasPreview: fs.existsSync(path.join(dir, PREVIEW_FILE)),
      });
    }

    for (const dirent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (dirent.name.startsWith(".")) continue;
      const full = path.join(dir, dirent.name);
      if (dirent.isDirectory()) {
        if (fs.existsSync(path.join(full, MANIFEST_FILE)) && fs.existsSync(path.join(full, LOG_FILE))) {
          const logSt = fs.statSync(path.join(full, LOG_FILE));
          out.push({
            locator: localLocator(full, "directory"),
            name: dirent.name.replace(/\.nuocad$/i, ""),
            encoding: "directory",
            modifiedAt: logSt.mtime.toISOString(),
            hasPreview: fs.existsSync(path.join(full, PREVIEW_FILE)),
          });
        }
      } else if (dirent.isFile() && dirent.name.toLowerCase().endsWith(PROJECT_EXTENSION)) {
        const fst = fs.statSync(full);
        out.push({
          locator: localLocator(full, "zip"),
          name: dirent.name.slice(0, -PROJECT_EXTENSION.length),
          encoding: "zip",
          modifiedAt: fst.mtime.toISOString(),
          sizeBytes: fst.size,
        });
      }
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  async writeSibling(locator: ProjectLocator, name: string, bytes: Uint8Array): Promise<void> {
    assertSafeSiblingName(name);
    const target = this.resolveTarget(locator, false);
    const dir = path.dirname(target);
    const out = path.join(dir, name);
    if (this.rootReal && !isBelowOrEqual(this.rootReal, out)) {
      throw new StorageError("Forbidden", `${name} is outside ${this.rootReal}`);
    }
    fs.mkdirSync(dir, { recursive: true });
    assertNoSymlinkEscape(out, this.rootReal ?? fs.realpathSync(dir));
    writeFileAtomic(out, bytes);
  }

  async readSibling(locator: ProjectLocator, name: string): Promise<Uint8Array | null> {
    assertSafeSiblingName(name);
    const target = this.resolveTarget(locator, false);
    const dir = path.dirname(target);
    const candidate = path.resolve(dir, name);
    if (this.rootReal && !isBelowOrEqual(this.rootReal, candidate)) {
      throw new StorageError("Forbidden", `${name} is outside ${this.rootReal}`);
    }
    let dirReal: string;
    let real: string;
    try {
      dirReal = fs.realpathSync(dir);
      real = fs.realpathSync(candidate);
    } catch {
      return null;
    }
    if (!isBelowOrEqual(dirReal, real) || (this.rootReal && !isBelowOrEqual(this.rootReal, real))) {
      throw new StorageError("Forbidden", `${name} escapes allowed directory`);
    }
    const st = fs.statSync(real);
    if (!st.isFile() || st.size > MAX_PART_BYTES) return null;
    return new Uint8Array(fs.readFileSync(real));
  }
}

/** Loads an unpacked project directory, ignoring dotfiles, OS hidden files, default template files and `.nuocad-ignore`. */
export function loadDirectory(dirPath: string, locator: ProjectLocator): LoadedProject {
  const rootReal = fs.realpathSync(dirPath);
  const ignorePath = path.join(rootReal, NUOCAD_IGNORE_FILE);
  let ignoreFileText: string | null = null;
  try {
    const ist = fs.statSync(ignorePath);
    if (ist.isFile() && ist.size <= MAX_IGNORE_BYTES) {
      ignoreFileText = fs.readFileSync(ignorePath, "utf8");
    }
  } catch {
    ignoreFileText = null;
  }
  const matcher = createIgnoreMatcher({ ignoreFileText });

  const entries = new Map<string, Uint8Array>();
  const visitedDirs = new Set<string>([rootReal]);
  let total = 0;

  const walk = (absDir: string, relPrefix: string): void => {
    const items = fs.readdirSync(absDir, { withFileTypes: true });
    for (const item of items) {
      const rel = relPrefix ? `${relPrefix}/${item.name}` : item.name;
      const abs = path.join(absDir, item.name);
      let lstat: fs.Stats;
      try {
        lstat = fs.lstatSync(abs);
      } catch {
        continue;
      }
      const isDir = lstat.isDirectory();
      if (matcher.ignores(rel, isDir)) continue;
      if (lstat.isSymbolicLink()) {
        // Refuse symlinks pointing outside the project directory or forming a cycle.
        let realTarget: string;
        try {
          realTarget = fs.realpathSync(abs);
        } catch {
          throw new StorageError("BadFormat", `${rel}: broken symbolic link`);
        }
        if (!isBelowOrEqual(rootReal, realTarget)) {
          throw new StorageError("Forbidden", `${rel}: symbolic link escapes project directory`);
        }
        const targetStat = fs.statSync(realTarget);
        if (targetStat.isDirectory()) {
          if (matcher.ignores(rel, true)) continue;
          if (visitedDirs.has(realTarget)) throw new StorageError("BadFormat", `${rel}: symbolic link directory cycle`);
          visitedDirs.add(realTarget);
          walk(realTarget, rel);
          continue;
        }
        if (!targetStat.isFile()) continue;
        if (targetStat.size > MAX_PART_BYTES) throw new StorageError("TooLarge", `${rel} exceeds ${MAX_PART_BYTES} bytes`);
        total += targetStat.size;
        if (total > MAX_TOTAL_BYTES) throw new StorageError("TooLarge", `project exceeds ${MAX_TOTAL_BYTES} bytes in total`);
        if (entries.size >= MAX_ENTRIES) throw new StorageError("TooLarge", `project exceeds ${MAX_ENTRIES} entries`);
        entries.set(rel, new Uint8Array(fs.readFileSync(realTarget)));
        continue;
      }
      if (isDir) {
        const realChild = fs.realpathSync(abs);
        if (visitedDirs.has(realChild)) continue;
        visitedDirs.add(realChild);
        walk(abs, rel);
      } else if (lstat.isFile()) {
        if (lstat.size > MAX_PART_BYTES) throw new StorageError("TooLarge", `${rel} exceeds ${MAX_PART_BYTES} bytes`);
        total += lstat.size;
        if (total > MAX_TOTAL_BYTES) throw new StorageError("TooLarge", `project exceeds ${MAX_TOTAL_BYTES} bytes in total`);
        if (entries.size >= MAX_ENTRIES) throw new StorageError("TooLarge", `project exceeds ${MAX_ENTRIES} entries`);
        entries.set(rel, new Uint8Array(fs.readFileSync(abs)));
      }
    }
  };

  walk(rootReal, "");
  const read = entriesToProject(entries);
  if (!read.ok) throw new StorageError("BadFormat", `${dirPath}: ${read.error.code}: ${read.error.what}`);
  return { project: read.project, locator, revisionToken: directoryToken(rootReal), entryDigests: entryDigests(entries) };
}

/** The revision token of the project in a directory now. */
function directoryToken(rootReal: string): string | undefined {
  return folderToken((name) => {
    try {
      const st = fs.statSync(path.join(rootReal, name));
      return `${st.mtimeMs}:${st.size}`;
    } catch {
      return null;
    }
  });
}

/** What a directory is ahead of a save into it (folderUse), "free" when there is none yet. */
export function directoryUse(dirPath: string): "project" | "foreign" | "free" {
  let names: string[];
  try {
    names = fs.readdirSync(dirPath);
  } catch {
    return "free";
  }
  let manifest: Uint8Array | null = null;
  try {
    const file = path.join(dirPath, MANIFEST_FILE);
    if (fs.statSync(file).size <= MAX_PART_BYTES) manifest = new Uint8Array(fs.readFileSync(file));
  } catch {
    manifest = null;
  }
  return folderUse(names, manifest);
}

/** The files in a directory, in the folders a save looks at (foldersOf), without following links to directories. */
function filesThere(rootReal: string, folders: ReadonlySet<string>): Map<string, number | null> {
  const out = new Map<string, number | null>();
  const look = (rel: string): void => {
    for (const item of fs.readdirSync(path.join(rootReal, ...rel.split("/").filter(Boolean)), { withFileTypes: true })) {
      const at = rel ? `${rel}/${item.name}` : item.name;
      if (item.isFile()) out.set(at, fs.statSync(path.join(rootReal, ...at.split("/")), { throwIfNoEntry: false })?.size ?? null);
      else if (!item.isDirectory()) out.set(at, null);
      else if (folders.has(foldName(at))) look(at);
    }
  };
  look("");
  return out;
}

/** Whether the asset `rel` in the project at `rootReal` holds `bytes`. One that can't be read doesn't, nor a link, whose file
 *  may change under its name, unless it leads into .git, as git-annex makes them. */
function holds(rootReal: string, rel: string, bytes: Uint8Array): boolean {
  try {
    const abs = path.join(rootReal, ...rel.split("/"));
    const target = path.relative(rootReal, fs.realpathSync(abs)).split(path.sep).join("/");
    if (fs.lstatSync(abs).isSymbolicLink() && !target.startsWith(".git/")) return false;
    const at = fs.statSync(abs);
    return at.isFile() && at.size === bytes.length && Buffer.compare(fs.readFileSync(abs), bytes) === 0;
  } catch {
    return false;
  }
}

/** The ignore rules of the project in a directory, with its own .nuocad-ignore. */
export function ignoreRulesOf(dirPath: string): IgnoreMatcher {
  let ignoreFileText: string | null = null;
  const ignorePath = path.join(dirPath, NUOCAD_IGNORE_FILE);
  try {
    const ist = fs.statSync(ignorePath);
    if (ist.isFile() && ist.size <= MAX_IGNORE_BYTES) ignoreFileText = fs.readFileSync(ignorePath, "utf8");
  } catch {
    ignoreFileText = null;
  }
  return createIgnoreMatcher({ ignoreFileText });
}

/** What saveDirectory writes and deletes for `entries` in the directory as it is now, which may not exist yet. */
export function planDirectorySave(rootReal: string, entries: ReadonlyMap<string, Uint8Array>, options?: SaveOptions): FolderSave {
  // Read .nuocad-ignore so we never delete files the user ignores in a shared directory / repo root.
  const matcher = ignoreRulesOf(rootReal);
  const there = fs.existsSync(rootReal) ? filesThere(rootReal, foldersOf(entries)) : new Map<string, number | null>();
  return planFolderSave({
    entries,
    there,
    damaged: new Set(assetsToCompare(entries, there).filter((rel) => !holds(rootReal, rel, entries.get(rel)!))),
    project: directoryUse(rootReal) === "project",
    ignores: (rel) => matcher.ignores(rel),
    previous: options?.previous?.entryDigests,
    force: options?.force,
    includeSessions: options?.includeSessions,
  });
}

/** Saves an unpacked project directory in write-before-reference order, each file atomically, leaving the user's own files
 *  as they are (planFolderSave). A directory that holds a file of a name NuoCAD would overwrite, but no project, is
 *  refused as a Conflict unless forced. `beforeWrite` runs once all is ready, right before the first file is written, and
 *  stops the save by throwing. */
export function saveDirectory(
  dirPath: string,
  locator: ProjectLocator,
  project: Project,
  options?: SaveOptions,
  confinementRoot?: string,
  beforeWrite?: () => void,
): SavedState & { readonly writtenPaths: readonly string[]; readonly removedPaths: readonly string[] } {
  let entries: Map<string, Uint8Array>;
  try {
    entries = projectToEntries(project, undefined, { includeSessions: options?.includeSessions, maxPngCompression: true });
  } catch (e) {
    if (e instanceof ProjectBoundsError) throw new StorageError("TooLarge", e.message, { cause: e });
    throw new StorageError("IO", errorText(e), { cause: e });
  }

  if (confinementRoot) {
    const resolvedDir = resolveClosestExisting(path.resolve(dirPath));
    if (!isBelowOrEqual(confinementRoot, resolvedDir)) {
      throw new StorageError("Forbidden", `${dirPath} is outside ${confinementRoot}`);
    }
  }
  fs.mkdirSync(dirPath, { recursive: true });
  const rootReal = fs.realpathSync(dirPath);
  if (confinementRoot && !isBelowOrEqual(confinementRoot, rootReal)) {
    throw new StorageError("Forbidden", `${dirPath} escapes ${confinementRoot}`);
  }

  if (!options?.force) {
    const now = directoryToken(rootReal);
    if (options?.previous?.revisionToken && now !== undefined && now !== options.previous.revisionToken) {
      throw new StorageError("Conflict", `${dirPath} changed on disk since it was loaded`, { remoteRevision: now });
    }
    if (directoryUse(rootReal) === "foreign") throw new StorageError("Conflict", `${dirPath} is no NuoCAD project, but holds files a project's would overwrite (such as ${MANIFEST_FILE})`);
  }

  const plan = planDirectorySave(rootReal, entries, options);
  beforeWrite?.();
  for (const rel of plan.write) {
    const abs = path.join(rootReal, ...rel.split("/"));
    // Guard against intermediate symlink directories escaping `rootReal`.
    assertConfinedWritePath(rootReal, rel);
    const bytes = entries.get(rel)!;
    // Content-addressed immutable assets: skip rewrite only if on-disk bytes match identically.
    if (rel.startsWith("assets/") && holds(rootReal, rel, bytes)) continue;
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    writeFileAtomic(abs, bytes);
  }

  // Write template files if requested (e.g. initializing a new repo).
  const templateKeys = new Set<string>();
  if (options?.templateFiles) {
    for (const [rel, bytes] of options.templateFiles) {
      assertConfinedWritePath(rootReal, rel);
      const abs = path.join(rootReal, ...rel.split("/"));
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      writeFileAtomic(abs, bytes);
      templateKeys.add(rel);
    }
  }

  const removedPaths: string[] = [];
  const left: string[] = [];
  for (const rel of plan.remove) {
    if (templateKeys.has(rel)) continue;
    assertConfinedWritePath(rootReal, rel);
    const abs = path.join(rootReal, ...rel.split("/"));
    try {
      const parentReal = fs.realpathSync(path.dirname(abs));
      if (!isBelowOrEqual(rootReal, parentReal)) {
        throw new StorageError("Forbidden", `${rel}: parent directory escapes project directory`);
      }
      const lst = fs.lstatSync(abs);
      if (lst.isFile()) {
        fs.rmSync(abs, { force: true });
        pruneEmptyParents(path.dirname(abs), rootReal);
        removedPaths.push(rel);
      }
    } catch (e) {
      if (e instanceof StorageError) throw e;
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") left.push(rel);
    }
  }

  if (options?.alsoExports?.length) {
    const parentDir = path.dirname(rootReal);
    const parentReal = fs.realpathSync(parentDir);
    for (const exp of options.alsoExports) {
      assertSafeSiblingName(exp.name);
      const out = path.join(parentReal, exp.name);
      if (confinementRoot && !isBelowOrEqual(confinementRoot, out)) {
        throw new StorageError("Forbidden", `${exp.name} is outside ${confinementRoot}`);
      }
      assertNoSymlinkEscape(out, confinementRoot ?? parentReal);
      writeFileAtomic(out, exp.bytes);
    }
  }

  let totalBytes = 0;
  for (const bytes of entries.values()) totalBytes += bytes.length;
  return { locator, revisionToken: directoryToken(rootReal), ...withLeftovers(plan.digests, left), totalBytes, writtenPaths: plan.write, removedPaths };
}

/** Refuses writing into `.git` metadata or through any existing symlink (including broken symlinks) escaping `rootReal`. */
function assertConfinedWritePath(rootReal: string, rel: string): void {
  const err = pathError(rel);
  if (err) throw new StorageError("BadFormat", `invalid path ${JSON.stringify(rel)}: ${err}`);
  if (rel.split("/").some((s) => s.toLowerCase() === ".git")) {
    throw new StorageError("Forbidden", `${rel}: cannot write into .git metadata`);
  }
  const finalResolved = path.resolve(rootReal, ...rel.split("/"));
  if (!isBelowOrEqual(rootReal, finalResolved)) {
    throw new StorageError("Forbidden", `${rel}: path escapes project directory`);
  }
  let cur = rootReal;
  for (const seg of rel.split("/")) {
    cur = path.join(cur, seg);
    let lst: fs.Stats;
    try {
      lst = fs.lstatSync(cur);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") break;
      throw e;
    }
    if (lst.isSymbolicLink()) {
      let realTarget: string;
      try {
        realTarget = fs.realpathSync(cur);
      } catch {
        throw new StorageError("Forbidden", `${rel}: cannot write through broken symbolic link`);
      }
      if (!isBelowOrEqual(rootReal, realTarget)) {
        throw new StorageError("Forbidden", `${rel}: symbolic link escapes project directory`);
      }
      if (path.relative(rootReal, realTarget).split(path.sep).some((s) => s.toLowerCase() === ".git")) {
        throw new StorageError("Forbidden", `${rel}: symbolic link targets .git metadata`);
      }
    }
  }
}

function assertNoSymlinkEscape(target: string, rootReal: string): void {
  try {
    const lst = fs.lstatSync(target);
    if (lst.isSymbolicLink()) {
      let realTarget: string;
      try {
        realTarget = fs.realpathSync(target);
      } catch {
        throw new StorageError("Forbidden", `${target}: cannot write through broken symbolic link`);
      }
      if (!isBelowOrEqual(rootReal, realTarget)) {
        throw new StorageError("Forbidden", `${target}: symbolic link escapes ${rootReal}`);
      }
    }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
}

/** Resolves the deepest existing ancestor of `p` via realpath so confinement checks work for not-yet-created paths
 *  and broken symlinks are caught rather than silently traversed. */
function resolveClosestExisting(p: string): string {
  const parts: string[] = [];
  let cur = p;
  while (true) {
    try {
      const lst = fs.lstatSync(cur);
      if (lst.isSymbolicLink()) {
        let realTarget: string;
        try {
          realTarget = fs.realpathSync(cur);
        } catch {
          throw new StorageError("Forbidden", `${p}: broken symbolic link`);
        }
        return path.join(realTarget, ...parts);
      }
      break;
    } catch (e) {
      if (e instanceof StorageError) throw e;
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      const parent = path.dirname(cur);
      if (parent === cur) break;
      parts.unshift(path.basename(cur));
      cur = parent;
    }
  }
  return path.join(fs.realpathSync(cur), ...parts);
}

function pruneEmptyParents(dir: string, stopAt: string): void {
  let cur = dir;
  while (cur !== stopAt && isBelowOrEqual(stopAt, cur)) {
    try {
      if (fs.readdirSync(cur).length > 0) break;
      fs.rmdirSync(cur);
      cur = path.dirname(cur);
    } catch {
      break;
    }
  }
}

/** Writes `bytes` beside `target` and moves them over it, so a reader never finds half a file. */
export function writeFileAtomic(target: string, bytes: Uint8Array): void {
  const tmp = path.join(path.dirname(target), `.${path.basename(target).slice(0, 48)}.${randomUUID()}.tmp`);
  try {
    fs.writeFileSync(tmp, bytes, { flag: "wx" });
    fs.renameSync(tmp, target);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}
