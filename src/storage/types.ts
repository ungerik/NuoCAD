// Abstract project file storage layer (docs/plans/2026-12-21-file-storage.md, Decisions D1 and D2).
//
// Each StorageBackend decides how to persist a NuoCAD `Project` (as a `.nuocad` zip at max compression with uncompressed
// `preview.png`, an unpacked directory mirroring the zip structure, or a bare `.jsonl` log). All backends share the
// `load` / `save` verb pair, typed conflict/auth/size errors, fast-path `readPreview`, and entry-digest diffing.

import type { Project } from "../project/tree.js";

export type ProjectEncoding = "zip" | "directory" | "bare-log";

/** JSON-serializable address of a project on a specific backend (safe to keep in Recent Projects or preferences). */
export interface ProjectLocator {
  readonly backend: string;
  readonly encoding: ProjectEncoding;
  /** Human-readable design title (e.g. "servo-mount"). */
  readonly displayName: string;
  /** Human-readable location string (e.g. "owner/repo/parts/servo-mount (main)" or "/path/to/servo-mount"). */
  readonly displayPath: string;
  /** Backend-specific parameters (path, owner/repo/branch/subpath, fileId, key, etc.). */
  readonly params: Readonly<Record<string, unknown>>;
}

export interface StorageCapabilities {
  readonly encodings: readonly ProjectEncoding[];
  readonly defaultEncoding: ProjectEncoding;
  readonly canList: boolean;
  readonly canFastPreview: boolean;
  readonly canWriteSiblings: boolean;
  readonly canReadSiblings: boolean;
  readonly versioned: boolean;
  readonly canCreateRepo?: boolean;
}

export type StorageErrorCode =
  | "NotFound"
  | "Conflict"
  | "Unauthorized"
  | "Forbidden"
  | "BadFormat"
  | "TooLarge"
  | "Network"
  | "Unsupported"
  | "Cancelled"
  | "IO";

export class StorageError extends Error {
  readonly code: StorageErrorCode;
  readonly remoteRevision?: string | undefined;

  constructor(code: StorageErrorCode, message: string, options?: { readonly cause?: unknown; readonly remoteRevision?: string | undefined }) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "StorageError";
    this.code = code;
    this.remoteRevision = options?.remoteRevision;
  }
}

export interface LoadedProject {
  readonly project: Project;
  readonly locator: ProjectLocator;
  /** Backend-specific optimistic concurrency token (mtime/etag/rev/commitSha). */
  readonly revisionToken?: string | undefined;
  /** SHA-256 digests of the loaded entries, enabling diff-only saves. */
  readonly entryDigests?: ReadonlyMap<string, string> | undefined;
  readonly readOnly?: boolean | undefined;
  readonly warnings?: readonly string[] | undefined;
}

export interface SavedState {
  readonly locator: ProjectLocator;
  readonly revisionToken?: string | undefined;
  readonly entryDigests?: ReadonlyMap<string, string> | undefined;
  readonly commitSha?: string | undefined;
  readonly totalBytes?: number | undefined;
  readonly warnings?: readonly string[] | undefined;
}

export interface ProjectSummary {
  readonly locator: ProjectLocator;
  readonly name: string;
  readonly encoding: ProjectEncoding;
  readonly modifiedAt?: string | undefined;
  readonly hasPreview?: boolean | undefined;
  readonly sizeBytes?: number | undefined;
}

export interface SaveOptions {
  /** Prior loaded/saved state: enables incremental diff writes and optimistic concurrency checks. */
  readonly previous?: Pick<SavedState, "revisionToken" | "entryDigests"> | undefined;
  /** Commit message for versioned backends (Git / GitHub). */
  readonly commitMessage?: string | undefined;
  /** Whether to include `sessions/<id>.jsonl` tracks (default true for local/zip, false for Git/GitHub per D7). */
  readonly includeSessions?: boolean | undefined;
  /** Sibling exports (`Also save as` STL/3MF/STEP) written alongside or committed atomically with the project. */
  readonly alsoExports?: readonly { readonly name: string; readonly bytes: Uint8Array }[] | undefined;
  /** Extra template files to write/commit when initializing a new repository (README.md, .gitignore, etc.). */
  readonly templateFiles?: ReadonlyMap<string, Uint8Array> | undefined;
  /** Explicitly overwrite even if `previous.revisionToken` no longer matches remote state. */
  readonly force?: boolean | undefined;
}

/** Core storage backend contract implemented by local FS, OPFS, Git, GitHub, Dropbox, Google Drive, OneDrive, and S3. */
export interface StorageBackend {
  readonly id: string;
  readonly label: string;
  readonly capabilities: StorageCapabilities;

  load(locator: ProjectLocator, signal?: AbortSignal): Promise<LoadedProject>;
  save(locator: ProjectLocator, project: Project, options?: SaveOptions, signal?: AbortSignal): Promise<SavedState>;

  /** Fast path for Load dialogs: fetches only `preview.png` without loading/replaying the full project. */
  readPreview?(locator: ProjectLocator, signal?: AbortSignal): Promise<Uint8Array | null>;

  /** Lists projects in a folder, workspace, repo, or cloud account. */
  list?(scope?: Readonly<Record<string, unknown>>, signal?: AbortSignal): Promise<readonly ProjectSummary[]>;

  /** Removes a project from storage (where supported, e.g. OPFS). */
  delete?(locator: ProjectLocator, signal?: AbortSignal): Promise<void>;

  /** Writes/reads sibling files (`Also save as` exports, future linked files). */
  writeSibling?(locator: ProjectLocator, name: string, bytes: Uint8Array, signal?: AbortSignal): Promise<void>;
  readSibling?(locator: ProjectLocator, name: string, signal?: AbortSignal): Promise<Uint8Array | null>;
}

export interface CommitSummary {
  readonly sha: string;
  readonly message: string;
  readonly author: string;
  readonly at: string;
}

export interface VersionedStorageBackend extends StorageBackend {
  listBranches(scope: Readonly<Record<string, unknown>>, signal?: AbortSignal): Promise<readonly string[]>;
  history(locator: ProjectLocator, limit?: number, signal?: AbortSignal): Promise<readonly CommitSummary[]>;
  loadAt(locator: ProjectLocator, ref: string, signal?: AbortSignal): Promise<LoadedProject>;
  createBranch?(scope: Readonly<Record<string, unknown>>, name: string, fromRef: string, signal?: AbortSignal): Promise<void>;
}

/** Registry mapping backend ids to StorageBackend instances, with one default backend per host environment. */
export class StorageRegistry {
  private readonly backends = new Map<string, StorageBackend>();
  private defaultId: string | null = null;

  register(backend: StorageBackend, options?: { readonly isDefault?: boolean }): void {
    this.backends.set(backend.id, backend);
    if (options?.isDefault || this.defaultId === null) this.defaultId = backend.id;
  }

  unregister(id: string): void {
    this.backends.delete(id);
    if (this.defaultId === id) this.defaultId = this.backends.keys().next().value ?? null;
  }

  get(id: string): StorageBackend | undefined {
    return this.backends.get(id);
  }

  require(id: string): StorageBackend {
    const b = this.backends.get(id);
    if (!b) throw new StorageError("Unsupported", `no storage backend registered for "${id}"`);
    return b;
  }

  defaultBackend(): StorageBackend | undefined {
    return this.defaultId ? this.backends.get(this.defaultId) : undefined;
  }

  setDefault(id: string): void {
    if (!this.backends.has(id)) throw new StorageError("Unsupported", `cannot set default storage to unknown backend "${id}"`);
    this.defaultId = id;
  }

  all(): readonly StorageBackend[] {
    return [...this.backends.values()];
  }

  load(locator: ProjectLocator, signal?: AbortSignal): Promise<LoadedProject> {
    return this.require(locator.backend).load(locator, signal);
  }

  save(locator: ProjectLocator, project: Project, options?: SaveOptions, signal?: AbortSignal): Promise<SavedState> {
    return this.require(locator.backend).save(locator, project, options, signal);
  }

  readPreview(locator: ProjectLocator, signal?: AbortSignal): Promise<Uint8Array | null> {
    const b = this.require(locator.backend);
    return b.readPreview ? b.readPreview(locator, signal) : Promise.resolve(null);
  }
}
