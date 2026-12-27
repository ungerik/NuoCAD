// Browser OPFS (Origin Private File System) StorageBackend — the default storage backend for the NuoCAD web app
// (docs/plans/2026-12-21-file-storage.md, Decision D4).
//
// Projects live under `nuocad-projects/<slug>/` inside `navigator.storage.getDirectory()` as unpacked directories
// (default) or `.nuocad` zips, giving instant `preview.png` thumbnails, diff-only asset writes, and persistent browser
// storage with zero permission prompts across Chrome, Firefox, and Safari.

import { readProject, readZipPreview, writeProject } from "../project/container.js";
import { entryDigests, LOG_FILE, MANIFEST_FILE, MAX_PART_BYTES, PREVIEW_FILE, PROJECT_EXTENSION, ProjectBoundsError, projectToEntries, type Project } from "../project/tree.js";
import { errorText } from "../util/error.js";
import { readFolder, writeFile, writeFolder, type FolderFileHandle, type FolderHandle } from "./folder.js";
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

/** The handles of the browser's own file system, which are the same as those of a folder the user picks. */
export type OpfsFileHandle = FolderFileHandle;
export type OpfsDirHandle = FolderHandle;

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

    return { ...(await readFolder(dir, key)), locator };
  }

  async save(locator: ProjectLocator, project: Project, options?: SaveOptions, signal?: AbortSignal): Promise<SavedState> {
    const ws = await this.workspace(true);
    if (!ws) throw new StorageError("Unsupported", "Browser Workspace (OPFS) is unavailable");
    const key = this.keyOf(locator);

    if (locator.encoding === "zip") {
      if (!options?.force) {
        try {
          const existing = await (await ws.getFileHandle(key)).getFile();
          if (!options?.previous) throw new StorageError("Conflict", `There is already a design at ${locator.displayPath}`);
          const remote = `${existing.lastModified}:${existing.size}`;
          if (options.previous.revisionToken && remote !== options.previous.revisionToken) {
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
      if (signal?.aborted) throw new StorageError("Cancelled", "cancelled");
      const fh = await ws.getFileHandle(key, { create: true });
      await writeFile(fh, bytes);
      const f = await fh.getFile();
      return {
        locator,
        revisionToken: `${f.lastModified}:${f.size}`,
        entryDigests: entryDigests(projectToEntries(project, undefined, { includeSessions: options?.includeSessions })),
      };
    }

    const dir = await ws.getDirectoryHandle(key, { create: true });
    const { files: _files, ...saved } = await writeFolder(dir, locator.displayPath, project, options, signal);
    return { ...saved, locator };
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
