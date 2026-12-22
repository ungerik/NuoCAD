// Browser OPFS (Origin Private File System) StorageBackend — the default storage backend for the NuoCAD web app
// (docs/plans/2026-12-21-file-storage.md, Decision D4).
//
// Projects live under `nuocad-projects/<slug>/` inside `navigator.storage.getDirectory()` as unpacked directories
// (default) or `.nuocad` zips, giving instant `preview.png` thumbnails, diff-only asset writes, and persistent browser
// storage with zero permission prompts across Chrome, Firefox, and Safari.

import { readProject, readZipPreview, writeProject } from "../project/container.js";
import { createIgnoreMatcher, NUOCAD_IGNORE_FILE } from "../project/ignore.js";
import {
  diffEntries,
  entriesToProject,
  entryDigests,
  isManagedProjectPath,
  LOG_FILE,
  MANIFEST_FILE,
  MAX_ENTRIES,
  MAX_PART_BYTES,
  MAX_TOTAL_BYTES,
  orderEntriesForWrite,
  PREVIEW_FILE,
  PROJECT_EXTENSION,
  ProjectBoundsError,
  projectToEntries,
  type Project,
} from "../project/tree.js";
import { errorText } from "../util/error.js";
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

export const OPFS_BACKEND_ID = "opfs";
const WORKSPACE_DIR = "nuocad-projects";

/** Minimal subset of the standard File System Access / OPFS directory handle (injectable in tests). */
export interface OpfsFileHandle {
  readonly kind: "file";
  readonly name: string;
  getFile(): Promise<{ readonly size: number; readonly lastModified: number; arrayBuffer(): Promise<ArrayBuffer>; text?(): Promise<string> }>;
  createWritable(): Promise<{ write(data: Uint8Array): Promise<void>; close(): Promise<void>; abort?(): Promise<void> }>;
}

export interface OpfsDirHandle {
  readonly kind: "directory";
  readonly name: string;
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<OpfsDirHandle>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<OpfsFileHandle>;
  removeEntry(name: string, options?: { recursive?: boolean }): Promise<void>;
  entries(): AsyncIterableIterator<[string, OpfsFileHandle | OpfsDirHandle]>;
}

/** Sanitizes a project name into a safe OPFS directory/file slug. */
export function opfsSlug(name: string): string {
  const clean = name
    .trim()
    .replace(/\.nuocad$/i, "")
    .replace(/[\\/\0:*?"<>|]+/g, "-")
    .replace(/^\.+/, "")
    .slice(0, 120);
  return clean || "Untitled";
}

/** Creates a `ProjectLocator` for a project stored in browser OPFS. */
export function opfsLocator(name: string, encoding: "directory" | "zip" = "directory"): ProjectLocator {
  const slug = opfsSlug(name);
  const key = encoding === "zip" ? `${slug}${PROJECT_EXTENSION}` : slug;
  return {
    backend: OPFS_BACKEND_ID,
    encoding,
    displayName: slug,
    displayPath: `Browser Workspace/${key}`,
    params: { key },
  };
}

/** Whether OPFS (`navigator.storage.getDirectory`) is available in the current runtime. */
export function opfsSupported(): boolean {
  const nav = (globalThis as unknown as { navigator?: { storage?: { getDirectory?: unknown } } }).navigator;
  return typeof nav?.storage?.getDirectory === "function";
}

export class OpfsBackend implements StorageBackend {
  readonly id = OPFS_BACKEND_ID;
  readonly label = "Browser Workspace (OPFS)";
  readonly capabilities: StorageCapabilities = {
    encodings: ["directory", "zip"],
    defaultEncoding: "directory",
    canList: true,
    canFastPreview: true,
    canWriteSiblings: false,
    canReadSiblings: false,
    versioned: false,
  };

  private readonly getRoot: () => Promise<OpfsDirHandle>;

  constructor(getRoot?: () => Promise<OpfsDirHandle>) {
    this.getRoot =
      getRoot ??
      (async () => {
        const nav = (globalThis as unknown as { navigator?: { storage?: { getDirectory?: () => Promise<OpfsDirHandle> } } }).navigator;
        if (!nav?.storage?.getDirectory) throw new StorageError("Unsupported", "OPFS is not available in this browser");
        return nav.storage.getDirectory();
      });
  }

  private async workspace(create: boolean): Promise<OpfsDirHandle | null> {
    const root = await this.getRoot();
    try {
      return await root.getDirectoryHandle(WORKSPACE_DIR, { create });
    } catch {
      return null;
    }
  }

  private keyOf(locator: ProjectLocator): string {
    const key = locator.params["key"];
    if (typeof key !== "string" || !key || key.includes("/") || key.includes("\\") || key === "." || key === "..") {
      throw new StorageError("BadFormat", `invalid OPFS project key ${JSON.stringify(key)}`);
    }
    return key;
  }

  async load(locator: ProjectLocator): Promise<LoadedProject> {
    const ws = await this.workspace(false);
    if (!ws) throw new StorageError("NotFound", `project ${locator.displayName} not found in Browser Workspace`);
    const key = this.keyOf(locator);

    if (locator.encoding === "zip") {
      let fh: OpfsFileHandle;
      try {
        fh = await ws.getFileHandle(key);
      } catch {
        throw new StorageError("NotFound", `${key} not found in Browser Workspace`);
      }
      const file = await fh.getFile();
      if (file.size > MAX_PART_BYTES) throw new StorageError("TooLarge", `${key} exceeds ${MAX_PART_BYTES} bytes`);
      const bytes = new Uint8Array(await file.arrayBuffer());
      const read = readProject(bytes);
      if (!read.ok) throw new StorageError("BadFormat", `${key}: ${read.error.code}: ${read.error.what}`);
      return {
        project: read.project,
        locator,
        revisionToken: `${file.lastModified}:${file.size}`,
        entryDigests: entryDigests(projectToEntries(read.project)),
      };
    }

    let dir: OpfsDirHandle;
    try {
      dir = await ws.getDirectoryHandle(key);
    } catch {
      throw new StorageError("NotFound", `${key} not found in Browser Workspace`);
    }

    let ignoreFileText: string | null = null;
    try {
      const ih = await dir.getFileHandle(NUOCAD_IGNORE_FILE);
      const f = await ih.getFile();
      ignoreFileText = new TextDecoder().decode(await f.arrayBuffer());
    } catch {
      ignoreFileText = null;
    }
    const matcher = createIgnoreMatcher({ ignoreFileText });

    const entries = new Map<string, Uint8Array>();
    let total = 0;
    let lastMod = 0;

    const walk = async (handle: OpfsDirHandle, prefix: string): Promise<void> => {
      for await (const [name, child] of handle.entries()) {
        const rel = prefix ? `${prefix}/${name}` : name;
        const isDir = child.kind === "directory";
        if (matcher.ignores(rel, isDir)) continue;
        if (isDir) {
          await walk(child, rel);
        } else {
          const f = await child.getFile();
          if (f.size > MAX_PART_BYTES) throw new StorageError("TooLarge", `${rel} exceeds ${MAX_PART_BYTES} bytes`);
          total += f.size;
          if (total > MAX_TOTAL_BYTES) throw new StorageError("TooLarge", `project exceeds ${MAX_TOTAL_BYTES} bytes in total`);
          if (entries.size >= MAX_ENTRIES) throw new StorageError("TooLarge", `project exceeds ${MAX_ENTRIES} entries`);
          if (rel === LOG_FILE) lastMod = f.lastModified;
          entries.set(rel, new Uint8Array(await f.arrayBuffer()));
        }
      }
    };

    await walk(dir, "");
    const read = entriesToProject(entries);
    if (!read.ok) throw new StorageError("BadFormat", `${key}: ${read.error.code}: ${read.error.what}`);
    return {
      project: read.project,
      locator,
      revisionToken: `${lastMod}:${entries.get(LOG_FILE)?.length ?? 0}`,
      entryDigests: entryDigests(entries),
    };
  }

  async save(locator: ProjectLocator, project: Project, options?: SaveOptions): Promise<SavedState> {
    const ws = await this.workspace(true);
    if (!ws) throw new StorageError("Unsupported", "Browser Workspace (OPFS) is unavailable");
    const key = this.keyOf(locator);

    if (locator.encoding === "zip") {
      if (!options?.force && options?.previous?.revisionToken) {
        try {
          const existing = await (await ws.getFileHandle(key)).getFile();
          const remote = `${existing.lastModified}:${existing.size}`;
          if (remote !== options.previous.revisionToken) {
            throw new StorageError("Conflict", `${key} changed in Browser Workspace since it was loaded`, { remoteRevision: remote });
          }
        } catch (e) {
          if (e instanceof StorageError) throw e;
        }
      }
      let bytes: Uint8Array;
      try {
        bytes = writeProject(project, undefined, { includeSessions: options?.includeSessions });
      } catch (e) {
        if (e instanceof ProjectBoundsError) throw new StorageError("TooLarge", e.message, { cause: e });
        throw new StorageError("IO", errorText(e), { cause: e });
      }
      const fh = await ws.getFileHandle(key, { create: true });
      await writeOpfsFile(fh, bytes);
      const f = await fh.getFile();
      return {
        locator,
        revisionToken: `${f.lastModified}:${f.size}`,
        entryDigests: entryDigests(projectToEntries(project, undefined, { includeSessions: options?.includeSessions })),
      };
    }

    let entries: Map<string, Uint8Array>;
    try {
      entries = projectToEntries(project, undefined, { includeSessions: options?.includeSessions, maxPngCompression: true });
    } catch (e) {
      if (e instanceof ProjectBoundsError) throw new StorageError("TooLarge", e.message, { cause: e });
      throw new StorageError("IO", errorText(e), { cause: e });
    }

    const dir = await ws.getDirectoryHandle(key, { create: true });
    if (!options?.force && options?.previous?.revisionToken) {
      try {
        const curLog = await (await dir.getFileHandle(LOG_FILE)).getFile();
        const remote = `${curLog.lastModified}:${curLog.size}`;
        if (remote !== options.previous.revisionToken) {
          throw new StorageError("Conflict", `${key} changed in Browser Workspace since it was loaded`, { remoteRevision: remote });
        }
      } catch (e) {
        if (e instanceof StorageError) throw e;
      }
    }

    const diff = diffEntries(options?.previous?.entryDigests, entries);
    const toWrite = orderEntriesForWrite([...diff.added, ...diff.modified]);

    for (const rel of toWrite) {
      const fh = await getNestedFile(dir, rel, true);
      await writeOpfsFile(fh, entries.get(rel)!);
    }

    // Remove stale project files whether `previous.entryDigests` was passed or not.
    const toRemove = new Set<string>(diff.removed);
    if (!options?.previous?.entryDigests) {
      const matcher = createIgnoreMatcher();
      await collectOpfsStale(dir, "", matcher, entries, toRemove);
    }
    for (const rel of toRemove) {
      if (!entries.has(rel)) await removeNestedFile(dir, rel);
    }

    const logFh = await dir.getFileHandle(LOG_FILE);
    const logF = await logFh.getFile();
    return {
      locator,
      revisionToken: `${logF.lastModified}:${logF.size}`,
      entryDigests: diff.digests,
    };
  }

  async readPreview(locator: ProjectLocator): Promise<Uint8Array | null> {
    const ws = await this.workspace(false);
    if (!ws) return null;
    const key = this.keyOf(locator);
    try {
      if (locator.encoding === "zip") {
        const fh = await ws.getFileHandle(key);
        const f = await fh.getFile();
        if (f.size > MAX_PART_BYTES) return null;
        return readZipPreview(new Uint8Array(await f.arrayBuffer()));
      }
      const dir = await ws.getDirectoryHandle(key);
      const fh = await dir.getFileHandle(PREVIEW_FILE);
      const f = await fh.getFile();
      if (f.size > MAX_PART_BYTES) return null;
      return new Uint8Array(await f.arrayBuffer());
    } catch {
      return null;
    }
  }

  async list(): Promise<readonly ProjectSummary[]> {
    const ws = await this.workspace(false);
    if (!ws) return [];
    const out: ProjectSummary[] = [];
    for await (const [name, child] of ws.entries()) {
      if (name.startsWith(".")) continue;
      if (child.kind === "directory") {
        try {
          await child.getFileHandle(MANIFEST_FILE);
          const logFh = await child.getFileHandle(LOG_FILE);
          const logF = await logFh.getFile();
          let hasPreview = false;
          try {
            await child.getFileHandle(PREVIEW_FILE);
            hasPreview = true;
          } catch {
            hasPreview = false;
          }
          out.push({
            locator: {
              backend: OPFS_BACKEND_ID,
              encoding: "directory",
              displayName: name.replace(/\.nuocad$/i, "") || name,
              displayPath: `Browser Workspace/${name}`,
              params: { key: name },
            },
            name,
            encoding: "directory",
            modifiedAt: new Date(logF.lastModified).toISOString(),
            hasPreview,
          });
        } catch {
          // Not a valid project directory
        }
      } else if (name.toLowerCase().endsWith(PROJECT_EXTENSION)) {
        const f = await child.getFile();
        const base = name.slice(0, -PROJECT_EXTENSION.length);
        out.push({
          locator: opfsLocator(base, "zip"),
          name: base,
          encoding: "zip",
          modifiedAt: new Date(f.lastModified).toISOString(),
          sizeBytes: f.size,
        });
      }
    }
    return out.sort((a, b) => (b.modifiedAt ?? "").localeCompare(a.modifiedAt ?? "") || a.name.localeCompare(b.name));
  }

  async delete(locator: ProjectLocator): Promise<void> {
    const ws = await this.workspace(false);
    if (!ws) return;
    const key = this.keyOf(locator);
    await ws.removeEntry(key, { recursive: locator.encoding === "directory" });
  }
}

async function collectOpfsStale(
  handle: OpfsDirHandle,
  prefix: string,
  matcher: ReturnType<typeof createIgnoreMatcher>,
  keep: ReadonlyMap<string, Uint8Array>,
  out: Set<string>,
): Promise<void> {
  for await (const [name, child] of handle.entries()) {
    const rel = prefix ? `${prefix}/${name}` : name;
    const isDir = child.kind === "directory";
    if (matcher.ignores(rel, isDir)) continue;
    if (isDir) {
      if (rel === "assets" || rel === "sessions" || rel.startsWith("assets/") || rel.startsWith("sessions/")) {
        await collectOpfsStale(child, rel, matcher, keep, out);
      }
    } else if (isManagedProjectPath(rel) && !keep.has(rel)) {
      out.add(rel);
    }
  }
}

async function getNestedFile(root: OpfsDirHandle, rel: string, create: boolean): Promise<OpfsFileHandle> {
  const parts = rel.split("/");
  let cur = root;
  for (let i = 0; i < parts.length - 1; i++) {
    cur = await cur.getDirectoryHandle(parts[i]!, { create });
  }
  return cur.getFileHandle(parts.at(-1)!, { create });
}

async function removeNestedFile(root: OpfsDirHandle, rel: string): Promise<void> {
  const parts = rel.split("/");
  let cur = root;
  try {
    for (let i = 0; i < parts.length - 1; i++) {
      cur = await cur.getDirectoryHandle(parts[i]!, { create: false });
    }
    await cur.removeEntry(parts.at(-1)!, { recursive: false });
  } catch {
    // Already absent
  }
}

async function writeOpfsFile(fh: OpfsFileHandle, bytes: Uint8Array): Promise<void> {
  const out = await fh.createWritable();
  try {
    await out.write(bytes);
    await out.close();
  } catch (e) {
    await out.abort?.().catch(() => undefined);
    throw e;
  }
}
