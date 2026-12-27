# Plan: abstract file storage, Git/GitHub integration, cloud backends and project previews

**Status:** decided 2026-12-21 (owner decisions D1–D7 below); implementation in progress.

Written from the codebase at `72d2051b`. Builds on:
- `docs/design.md` *"The Document Specification"* (`*(Storage clarification 2026-10-15)*`: the entry stream is independent of storage) and *"Local MCP in browser and Electron"*.
- `docs/plans/2026-11-18-construction-replay.md` *"The project file"* (`nuocad-project/1` logical container, `*(Decided 2026-11-18)*`: `.nuocad` zip as the single-file format — generalized here so storage backends choose between ZIP and an exploded directory of the same logical entries).
- `docs/plans/2026-11-18-extensions-mesh-assemblies.md` *"Also save as"* and *"Linked files (A3)"*.
- `docs/deploy.md` (static SPA deployment at `nuocad.com`, `site/privacy/index.html` contract, and future `server/` service release).

## Decisions (owner, 2026-12-21)

- **D1 — Thin `StorageBackend` interface & compression *(Decided 2026-12-21)*:** Build NuoCAD's own thin `StorageBackend` interface (no third-party TS storage abstraction library). `.nuocad` ZIP archives use **maximum compression (`level: 9`)** for compressible parts (`manifest.json`, `log.jsonl`, `*.jsonl`, STEP/STL/OBJ/PLY/glTF assets) and **no ZIP compression (`level: 0`)** for `preview.png` (and already-compressed media assets). When saving PNG screenshots (including `preview.png`) outside of a zip file (directories, Git, GitHub, OPFS), use **maximum PNG compression** (`encodeMaxPng` / `recompressPngMax`: strip alpha to 8-bit RGB when opaque, adaptive per-row PNG filtering across None/Sub/Up/Average/Paeth, and zlib level 9).
- **D2 — `load` / `save` verbs & ignore rules *(Decided 2026-12-21)*:** Use **`load`** and **`save`** (instead of `open` and `save`) on `StorageBackend`. The File menu still says **Open…** (Ctrl+O), **Open Demo Design…**, Save and Save As… (owner, 2026-12-21: one verb in the menu, and Open is what desktop apps say); `load` is the API's word, not the menu's. When loading from directories or shared filesystems, **always ignore system hidden files and dotfiles** (`.git`, `.DS_Store`, `.github`, `.gitignore`, `.nuocad-ignore`, `.directory`, `Icon\r`, `desktop.ini`, `Thumbs.db`), and support a gitignore-style **`.nuocad-ignore`** file with a built-in default ignore set (active even when no `.nuocad-ignore` file is present) that auto-ignores GitHub template files (`README.md`, `LICENSE`, `LICENSE.*`, `CONTRIBUTING.md`, etc.) and dotfiles. Ignored files are never read into `Project.files` and never modified or deleted on save.
- **D3 — GitHub workflow & repository templates *(Decided 2026-12-21)*:**
  - **Save to GitHub** supports creating a **new repository** for a newly saved project, asking whether to save in the **repo root** or a **subdirectory path**, defaulting to unpacked directory (with `.nuocad` ZIP as an option).
  - Creating a new GitHub repo commits **template files** alongside the project: the default template includes a `README.md` (with preview image and project summary) plus sensible GitHub repo defaults (`.gitignore`, `.gitattributes`, `.nuocad-ignore`).
  - **Load from GitHub** lists the authenticated user's repositories **plus** an input field for any other user's public repository (`owner/repo`). Repositories with project data in the root load directly; repositories with projects in subdirectories show a selector (with `preview.png` thumbnails) to choose which directory to load.
- **D4 — Cloud & browser backends via direct APIs *(Decided 2026-12-21)*:** Implement **Dropbox**, **Google Drive**, **OneDrive**, and **S3-compatible** backends directly via their APIs using **`.nuocad` ZIP format**, and make **Browser OPFS** the **default storage backend for the web app**.
- **D5 — Live 3D viewport preview on Save *(Decided 2026-12-21)*:** Auto-generate `preview.png` from the **current viewport state** during Save (unless pinned to a saved screenshot; headless `nuocad-mcp` renders via `src/view/headless.ts`). The Save dialog shows a **live 3D viewport** initialized to the current camera/state with the usual viewport manipulation widgets, keyboard and mouse bindings, and **no construction chrome**, letting the user frame the shot before pressing Save. Unlimited screenshots can be saved (`screenshots.jsonl` + `assets/<sha256>.png`) with one designated as `preview.png`.
- **D6 — OS file/folder icons *(Decided 2026-12-21)*:** Adopt native OS thumbnail providers for `.nuocad` ZIPs (`QLThumbnailProvider` macOS, `IThumbnailProvider` Windows, `.thumbnailer` Linux — reading uncompressed `preview.png`) plus opt-in Git-safe folder icons (`.git/info/exclude` on macOS/Windows/KDE; GVfs metadata on GNOME).
- **D7 — Session tracks in Git *(Decided 2026-12-21)*:** Exclude `sessions/` by default in Git/GitHub commits (opt-in toggle per save/project), included in `.gitignore` of the default GitHub repo template.

## Where this came from (owner, 2026-12-21)

Two requests in one design:

1. **Abstract the file storage layer** so each storage backend decides how to persist the internal file structure currently stored inside a `.nuocad` zip:
   - **Local directory format** (especially for the local Electron app, and for debugging): save the project's internal files unpacked in a directory mirroring the zip structure, usable both for inspecting files directly and for saving into a user-managed Git working tree.
   - **Full Git and GitHub integration**: save directly as Git commits, supporting both **unpacked directory (default)** and **`.nuocad` zip (optional)**, with the project living either at the **repository root** (one repo = one NuoCAD project) or in a **subdirectory** of a repository (one repo = multiple NuoCAD projects as subdirectories).
   - **Research other cloud/backup backends** (Dropbox, Google Drive, OneDrive, WebDAV/Nextcloud, S3/R2, iCloud Drive, browser OPFS) and evaluate **existing TypeScript storage-abstraction libraries vs. direct APIs**.
2. **Screenshots and representative preview image**:
   - Store any number of screenshots together with the project data.
   - Designate **one special representative screenshot as the preview/thumbnail** so Open dialogs and project browsers can display a preview image without loading or replaying the full design.

## What exists today

- **Logical project model** (`src/project/container.ts`): `Project` already separates the in-memory contents (`manifest`, `log`, `files: ReadonlyMap<string, Uint8Array>`), holding `manifest.json`, `log.jsonl`, content-addressed `assets/<sha256>.<ext>`, `sessions/<id>.jsonl`, `audio.jsonl`, `evidence.jsonl`, and any unknown files preserved verbatim.
- **Tight coupling to single-blob ZIP I/O**:
  - `src/project/container.ts` mixes container validation (bounds, path hygiene, manifest format/version, asset SHA-256 checks) with ZIP parsing/deflating (`readProject`, `writeProject`, `readDesignFile`).
  - `src/ui/file.ts` (`FileIO`), `src/ui/alsoExport.ts` (`FolderIO`), `src/mcp/files.ts` (`nodeFileHandlers`), and `scripts/project.ts` all assume a project is a single `Uint8Array` (`.nuocad` or bare `.jsonl`).
- **Rendering & PNG encoding already exist**:
  - `src/project/png.ts` encodes/decodes deterministic RGBA PNGs with zero extra dependencies.
  - `src/runtime/thumbnail.ts` renders a 640×400 home-view PNG for `demos/*.png` (currently theme-coloured only).
  - `src/view/headless.ts` / `src/view/render.ts` renders headless screenshots with body and face appearances (used by the MCP `screenshot` view tool).
- **Electron edition**: not yet built (`docs/plans/README.md` V6); the app currently runs in the browser (`nuocad.com` as a static SPA with no server), with Node hosts in `nuocad-mcp`, `nuocad-bridge`, and `scripts/project.ts`. Designing the storage abstraction cleanly now lets the browser app, Node/MCP hosts, and the upcoming Electron app share one storage core.

---

## Part 1: Research findings

### 1.1 TypeScript storage-abstraction libraries vs. NuoCAD's own thin layer + direct APIs

| Option | What it targets | Browser SPA | Electron / Node | Consumer clouds (Dropbox/Drive/OneDrive) | Git / GitHub commits | Verdict for NuoCAD |
|---|---|---|---|---|---|---|
| **Unstorage** (UnJS) | Universal key-value store (memory, IDB, FS, S3, Redis, KV) | Yes | Yes | No built-in drivers | No | **Skip.** Key-value string/JSON model lacks OAuth user flows, folder browsing, atomic multi-file commits, and ZIP fast-path peeks. |
| **Flydrive** (AdonisJS) | Server-side Flysystem clone (Local FS, S3, GCS, R2) | **No** (Node-only) | Yes | No | No | **Skip.** Node-only; built for static IAM credentials against object buckets, not interactive user clouds or browser SPAs. |
| **ZenFS** (`@zenfs/core`) | POSIX `node:fs` emulation in browser (IDB, OPFS, memory, HTTP) | Yes | Yes | No built-in drivers | No | **Skip as top-level abstraction.** Emulating POSIX `fs` (inodes/fds) is the wrong seam for GitHub/Dropbox/Drive APIs. (Only relevant if feeding `isomorphic-git` a browser virtual FS.) |
| **remoteStorage.js** | Local-first browser sync protocol + optional Dropbox & Google Drive adapters | Yes | Partial (OAuth redirects need work) | Dropbox & Drive only (no OneDrive, WebDAV, S3) | No | **Skip.** Pulls in an opinionated IndexedDB sync engine and widget; Dropbox adapter has 150 MB limits; does not cover Git/GitHub, local Electron directories, or NuoCAD's explicit Save/revision conflict model. |
| **rclone** (sidecar binary) | 70+ cloud backends via local HTTP `rc` API or VFS mount | **No** | Electron only (~50+ MB binary) | Nearly all of them | No | **Optional future Electron power-user backend only.** Too heavy for core; unusable in browser; no Git commits. |
| **NuoCAD's own `ProjectStorage` interface (~200 LOC) + direct APIs / narrow helpers** | Exact `Project` tree + ZIP + fast preview + incremental diff saves + optimistic concurrency + sibling exports | Yes | Yes | Yes, each via clean native REST/PKCE | Yes (Git Data API + local `git`) | **Recommended.** |

**Why building our own thin abstraction + calling native APIs directly is better here:**

1. **The seam is genuinely small and NuoCAD-specific.** NuoCAD does not need a generic POSIX filesystem or generic KV store; it needs:
   - Load/save a validated `Project` (as a logical entry map or `.nuocad` zip).
   - Diff-aware saves: because `assets/<sha256>.<ext>` are immutable and content-addressed, backends skip re-writing/re-uploading unchanged assets automatically.
   - Fast-path `readPreview(locator)` to fetch *only* `preview.png` for Open-dialog thumbnails without downloading 50 MB of STEP/mesh assets.
   - Atomic multi-file writes/commits with optimistic concurrency (`etag` / `commitSha` / `rev`).
   - Sibling file writes (`Also save as` STL/3MF/STEP) and future relative linked files (A3).
2. **Consumer clouds differ fundamentally in auth, CORS, and atomicity.** No TS library cleanly unifies OAuth PKCE user auth, browser CORS rules, GitHub's Git Data API, Dropbox's `upload_session/finish_batch`, Google Drive's `drive.file` + Google Picker, and local atomic directory writes. Wrapping them in a third-party abstraction hides the exact semantics (concurrency, batch atomicity, scope limits) we must control.
3. **Zero dependency bloat & clean licensing.** `package.json` currently has only two runtime dependencies (`fflate`, `zustand`). Calling GitHub REST, Dropbox HTTP, Google Drive v3, and Microsoft Graph directly with `fetch` matches `src/compute/` (`hfSpace.ts`, `openaiChat.ts`), keeps the `nuocad` library tarball tiny, and avoids pulling Node-only SDKs (`googleapis`, `@aws-sdk/client-s3`) into the browser bundle. Small focused helpers (`aws4fetch` ~5 KB for S3 SigV4, `isomorphic-git` only if pure-JS Git fallback is chosen) can be added strictly per backend as optional/lazy dependencies.

### 1.2 Git and GitHub integration research

#### How to talk to Git & GitHub across environments

| Mechanism | Works in Browser SPA (`nuocad.com`) | Works in Electron / Node / `nuocad-bridge` | Strengths | Limitations |
|---|---|---|---|---|
| **GitHub REST Git Data API** (`api.github.com`) | **Yes (full CORS)** | **Yes** | Atomic multi-file commits (`git/blobs` → `git/trees` → `git/commits` → `git/refs` with `force: false`); fast tree listing (`?recursive=1`) with blob SHAs so unchanged assets are skipped; fast single-blob fetch for `preview.png`; no local clone needed; works for repo root or any subdirectory. | GitHub blob limit: 50 MB warning, **100 MB hard limit** (vs. NuoCAD's 256 MiB `MAX_PART_BYTES`); no offline commits without a local cache. |
| **System `git` CLI** (subprocess) | **No** (unless via `nuocad-bridge`) | **Yes** | Full Git: SSH keys, OS credential helpers (`osxkeychain`, GCM, `gh`), GPG signing, Git LFS (2–5 GB files), branches/merges/rebases, fast local commits & diffs, works with any Git host (GitHub, GitLab, Forgejo, self-hosted). | Requires `git` installed on the machine. |
| **`isomorphic-git`** (pure JS, MIT) | **Local only** (remote push/pull blocked by GitHub CORS without a proxy) | **Yes** (no `git` binary needed) | Pure TypeScript/JS; works in Electron/Node even if `git` is not installed; works offline in browser OPFS. | No native SSH, no credential helpers, no Git LFS; browser push/pull requires hosting a CORS proxy that sees auth headers (bad fit for static `nuocad.com`). |

**Key GitHub OAuth / CORS finding (important for `nuocad.com`):**
- `https://api.github.com/*` fully supports browser CORS.
- However, `https://github.com/login/oauth/access_token` **blocks CORS for standard OAuth Apps** (even with PKCE or Device Flow), because GitHub's traditional web flow expects a server-side token exchange.
- Therefore, GitHub authentication splits cleanly by host:
  1. **Electron & `nuocad-bridge` (Node, no CORS)**: **GitHub OAuth Device Flow** (or loopback OAuth PKCE) works natively with zero backend server, and local Git repos inherit the user's existing SSH / credential helper / `gh` auth.
  2. **Browser static SPA (`nuocad.com` today, no server)**:
     - **Fine-grained Personal Access Token (PAT)** (scoped to chosen repos + Contents Read/Write) works immediately via `api.github.com` with full CORS — zero backend needed!
     - Paired **`nuocad-bridge`** can also broker Device Flow / local Git for browser users.
  3. **Future `server/` (`docs/deploy.md` service release)**: A minimal OAuth callback endpoint for a **NuoCAD GitHub App** gives 1-click "Connect GitHub" in `nuocad.com` with per-repo installation permissions and short-lived refreshable tokens.

**Other Git forges:**
- **GitLab**: Native single-request atomic multi-file commit API (`POST /projects/:id/repository/commits` with `actions[]`); OAuth PKCE works directly on `gitlab.com`.
- **Gitea / Forgejo**: Supports the same low-level Git Data API (or per-file Contents API); self-hosted servers need `[cors] ENABLED = true` in `app.ini` for direct browser access, and work out of the box from Electron/Node.

### 1.3 Other cloud storage & file backup options

| Backend | Browser SPA (static, no server) | Electron / Node | Auth | Atomic multi-file? | Recommended project format | Notes & Gotchas |
|---|---|---|---|---|---|---|
| **OS Sync Folders** (Dropbox / iCloud Drive / OneDrive / Google Drive Desktop / Nextcloud / Syncthing) | Chromium (`showDirectoryPicker`) | **Yes (native FS)** | OS client handles it | Single-file atomic rename for ZIP; ordered writes for directory | **`.nuocad` ZIP** for plain sync folders (avoids half-synced reads); **directory** for Git-managed folders | **Zero-code universal backup.** Users immediately get every sync provider + offline support once local ZIP + directory storage works. |
| **Dropbox API** | **Yes (full CORS + PKCE)** | **Yes** | OAuth 2.0 PKCE (`App folder` `/Apps/NuoCAD/` or full) | **Yes** (`upload_session/start` + `append_v2` + `finish_batch` up to 1,000 files); optimistic concurrency via `rev` | Both (ZIP or directory; `content_hash` skips unchanged assets) | **Strongest direct browser cloud backend.** `App folder` avoids heavy compliance review; upload sessions support up to 350 GB; direct `fetch` or `dropbox` SDK. |
| **Google Drive API v3** | **Yes (full CORS + GIS/PKCE)** | **Yes** | OAuth 2.0 PKCE (`drive.file` scope + Google Picker) | **No** (ID-based, no multi-file transaction) | **`.nuocad` ZIP** (single resumable upload; Drive auto-versions revisions) | **Critical:** stay on non-sensitive **`drive.file`** scope + Google Picker. Full `drive` scope triggers restricted verification and annual paid CASA security audits. |
| **Microsoft OneDrive (Graph API)** | **Yes (full CORS + PKCE)** | **Yes** | OAuth 2.0 PKCE (`Files.ReadWrite.AppFolder` or `Files.ReadWrite`) | **No** (ETag `If-Match` per file) | **`.nuocad` ZIP** (OneDrive auto-versions single files) | Graph returns temporary `@microsoft.graph.downloadUrl`; SPA app registration in Entra ID handles PKCE without a client secret. |
| **WebDAV** (Nextcloud, ownCloud, Synology, Hetzner Storage Box, Koofr) | **Usually blocked by CORS** (custom verbs `PROPFIND`/`MKCOL` require server CORS config) | **Yes** | Basic / App Password / OAuth2 | No (single-file `PUT` + `MOVE` atomic for ZIP) | **`.nuocad` ZIP** (or directory in Electron) | High value for European / privacy-focused / self-hosted users; best served via Electron / `nuocad-bridge` (or CORS-configured Nextcloud). |
| **S3-compatible** (AWS S3, Cloudflare R2, Backblaze B2, MinIO, Garage) | Yes (if user configures bucket CORS) | **Yes** | Access key / SigV4 (`aws4fetch`, ~5 KB) or presigned URLs | No multi-key transaction (write `assets/*` first, then `manifest.json`/`log.jsonl`) | **Directory** (key prefix; immutable `assets/*` never re-uploaded) or ZIP | Great for teams, automated backups, and future NuoCAD server storage. |
| **Apple iCloud Drive** | **No public Drive API** | **Local folder on macOS** (`~/Library/Mobile Documents/com~apple~CloudDocs/`) | OS / CloudKit | Local FS semantics | Local FS backend (`.nuocad` ZIP) | Apple exposes no REST API for arbitrary iCloud Drive folders. CloudKit JS only writes to an app-private structured DB (`CKAsset`), requires a paid Apple Developer account, and doesn't show as normal files in Finder. **Use local FS on macOS instead of CloudKit JS.** |
| **Browser OPFS** (Origin Private File System) | **Yes (all modern browsers)** | Yes | None (local origin) | Ordered writes / sync access handles in worker | **Directory** | Ideal for **autosave / crash recovery / in-browser workspace** on `nuocad.com` so closing a tab never loses work. |

---

## Part 2: Architecture & Design

### 2.1 Layering: separate Logical Project, Format Codec, and Storage Backend

```
  UI (File menu, Open/Save dialogs, Also save as)     MCP / CLI (nuocad-mcp, nuocad-bridge, scripts/project.ts)
                        │                                                       │
                        └───────────────────────────┬───────────────────────────┘
                                                    ▼
                                     ProjectSession / StorageRegistry
                                                    │
                    ┌───────────────────────────────┼───────────────────────────────┐
                    ▼                               ▼                               ▼
          ProjectTree (pure)                Format Codecs                   StorageBackend(s)
   - Project <-> Map<path, Uint8Array>      - ZipCodec (.nuocad)            - BrowserFileBackend (FSA / download)
   - manifest.json / log.jsonl checks       - BareLogCodec (.jsonl)         - LocalFsBackend (Node / Electron: zip + dir)
   - pathError, asset SHA-256 checks        - DirectoryCodec (entry map)    - LocalGitBackend (system git / isomorphic-git)
   - MAX_ENTRIES / MAX_PART / MAX_TOTAL     - FastPreviewReader (preview    - GitHubBackend (Git Data API)
   - preview.png + screenshots.jsonl          only, without full unpack)    - OpfsBackend (browser workspace/autosave)
   - unknown files preserved verbatim                                       - CloudBackends (Dropbox, Drive, OneDrive, WebDAV, S3)
```

#### 1. Pure Project Tree (`src/project/tree.ts`, extracted from `src/project/container.ts`)

Every storage backend — ZIP, local directory, Git, GitHub, Dropbox, OPFS — passes through **one** validation and canonicalization layer:

- `projectToEntries(project, bounds?) -> Map<string, Uint8Array>`: produces canonical relative paths (`manifest.json`, `log.jsonl`, `preview.png`, `screenshots.jsonl`, `audio.jsonl`, `evidence.jsonl`, `sessions/<id>.jsonl`, `assets/<sha256>.<ext>`, plus preserved unknown files), checks `MAX_ENTRIES`, `MAX_PART_BYTES`, `MAX_TOTAL_BYTES`, and rejects invalid paths (`pathError`).
- `entriesToProject(entries) -> ProjectRead`: validates `manifest.json` (`nuocad-project/1`, refuses newer container versions with `E_PROJECT_NEWER`), `log.jsonl` (valid UTF-8), path hygiene (`E_PROJECT_PATH`), asset hash integrity (`E_PROJECT_ASSET`), and bounds (`E_PROJECT_BOUNDS`).
- `diffEntries(prev, next) -> { added, modified, removed, unchanged }`: compares entry byte hashes (SHA-256 or Git blob SHA-1) so directory, Git, GitHub, and cloud backends only write/upload changed files! Because `assets/<sha256>.<ext>` are immutable, a typical save after editing a sketch only touches `log.jsonl` (and `preview.png` if auto-preview updated).
- `src/project/container.ts` keeps `readProject`, `writeProject`, `readDesignFile` exported with identical signatures (full backward compatibility for `nuocad` library consumers), delegating validation to `tree.ts`, plus adds `readZipPreview(bytes)` to extract *only* `preview.png` from a `.nuocad` zip by scanning its central directory without inflating any other part.

#### 2. The `StorageBackend` & `ProjectLocator` interfaces (`src/storage/types.ts`)

```ts
export type ProjectEncoding = "zip" | "directory" | "bare-log";

/** Opaque, JSON-serializable address of a project on a backend (safe to persist in Recent Files). */
export interface ProjectLocator {
  readonly backend: string;             // "local-fs" | "browser-fs" | "local-git" | "github" | "dropbox" | "opfs" | ...
  readonly encoding: ProjectEncoding;   // decided by the backend (or user override where backend supports both)
  readonly displayName: string;         // human-readable design title
  readonly displayPath: string;         // e.g. "owner/repo/brackets/servo-mount (main)" or "/Users/.../bracket.nuocad"
  readonly params: Readonly<Record<string, unknown>>; // backend-specific address (path, repo/branch/subpath, fileId, ...)
}

export interface StorageCapabilities {
  readonly encodings: readonly ProjectEncoding[];
  readonly defaultEncoding: ProjectEncoding;
  readonly canList: boolean;            // supports browsing projects in a custom Open dialog
  readonly canFastPreview: boolean;     // supports reading preview.png without full project load
  readonly canWriteSiblings: boolean;   // supports Also save as beside the project
  readonly canReadSiblings: boolean;    // supports relative linked files (A3)
  readonly versioned: boolean;          // supports commit messages, history, branches
}

export interface SavedState {
  readonly locator: ProjectLocator;
  readonly revisionToken?: string;      // mtime/hash, git commit SHA, Dropbox rev, HTTP ETag
  readonly entryDigests?: ReadonlyMap<string, string>; // for incremental diff saves
  readonly warnings?: readonly string[];
}

export interface LoadedProject {
  readonly project: Project;
  readonly locator: ProjectLocator;
  readonly revisionToken?: string;
  readonly entryDigests?: ReadonlyMap<string, string>;
  readonly readOnly?: boolean;
}

export interface ProjectSummary {
  readonly locator: ProjectLocator;
  readonly name: string;
  readonly modifiedAt?: string;
  readonly hasPreview?: boolean;
}

export interface SaveOptions {
  readonly previous?: SavedState;       // enables diff-only writes + optimistic concurrency check
  readonly commitMessage?: string;      // used by Git / GitHub backends
  readonly includeSessions?: boolean;   // backend default: true for local/zip, false for Git/GitHub
  readonly alsoExports?: readonly { readonly name: string; readonly bytes: Uint8Array }[];
  readonly force?: boolean;             // explicit override after concurrency conflict
}

export interface StorageBackend {
  readonly id: string;
  readonly label: string;
  readonly capabilities: StorageCapabilities;

  load(locator: ProjectLocator, signal?: AbortSignal): Promise<LoadedProject>;
  save(locator: ProjectLocator, project: Project, options?: SaveOptions, signal?: AbortSignal): Promise<SavedState>;

  /** Fast path for Load dialogs: returns preview.png bytes (or null if none) without loading assets/log. */
  readPreview?(locator: ProjectLocator, signal?: AbortSignal): Promise<Uint8Array | null>;

  /** Browse projects within a folder, repo, or cloud account (for the NuoCAD Load/Save browser). */
  list?(scope?: Readonly<Record<string, unknown>>, signal?: AbortSignal): Promise<readonly ProjectSummary[]>;

  /** Write/read sibling files (Also save as exports; future linked STEP/design files). */
  writeSibling?(locator: ProjectLocator, name: string, bytes: Uint8Array): Promise<void>;
  readSibling?(locator: ProjectLocator, name: string): Promise<Uint8Array | null>;
}
```

And an optional **`VersionedStorageBackend`** extension for Git & GitHub:

```ts
export interface CommitSummary {
  readonly sha: string;
  readonly message: string;
  readonly author: string;
  readonly at: string;
}

export interface VersionedStorageBackend extends StorageBackend {
  listBranches(scope: Readonly<Record<string, unknown>>): Promise<readonly string[]>;
  history(locator: ProjectLocator, limit?: number): Promise<readonly CommitSummary[]>;
  loadAt(locator: ProjectLocator, ref: string, signal?: AbortSignal): Promise<LoadedProject>;
  createBranch?(scope: Readonly<Record<string, unknown>>, name: string, fromRef: string): Promise<void>;
}
```

**Conflict handling (every remote/versioned backend):**
- When `options.previous?.revisionToken` differs from the current remote/disk state (e.g., another collaborator pushed a commit, or Dropbox synced a newer revision), `save()` refuses with a typed `StorageError` (`code: "Conflict"`, carrying remote ref/rev) rather than silently overwriting. The UI offers: *Save to a new branch / Save As*, *Reload latest*, or *Force overwrite*.

---

### 2.2 Local directory format (Electron, Node, Chromium FSA)

A project saved as a **directory** holds the exact same relative paths as a `.nuocad` zip:

```
my-bracket/                   (or my-bracket.nuocad/ — plain dir or .nuocad-suffixed dir)
  manifest.json               {"format": "nuocad-project/1"}
  log.jsonl                   one JSON record per line (readable, diffable)
  preview.png                 representative preview image (fast thumbnail)
  screenshots.jsonl           optional index of all saved screenshots
  audio.jsonl                 optional voice notes index
  evidence.jsonl              optional export evidence index
  assets/
    <sha256>.png              content-addressed screenshots, canvas images
    <sha256>.step             content-addressed imported STEP files
    <sha256>.webm             content-addressed voice clips
  sessions/
    <id>.jsonl                session tracks (optional / omitted in Git by default)
```

**Crash safety & sync-folder safety when writing a directory:**
1. **Confinement & symlink safety**: reuse `readConfined` / `isBelow` discipline from `src/mcp/files.ts`; refuse symlinks pointing outside the project directory on read and write.
2. **Write order**:
   - First, write new `assets/<sha256>.<ext>` files (skip any already existing with matching size — content-addressed!). Write each via `.tmp` + atomic `rename`.
   - Next, write `preview.png`, `screenshots.jsonl`, `audio.jsonl`, `evidence.jsonl`, `sessions/*` (only changed entries, via `.tmp` + `rename`).
   - Last, atomically replace `log.jsonl` and `manifest.json`.
   - Finally, remove deleted entries that are no longer in `project` — **crucially, NEVER delete files outside the known NuoCAD project surface or unknown user files in a repo root** (see §2.3 below!).
3. **Preserving non-project files in a shared directory (especially a Git repo root!)**:
   - Think carefully: if a project lives directly at a **Git repo root**, that directory ALSO contains `.git/`, `.gitignore`, `README.md`, `LICENSE`, `.github/`, and maybe `Also save as` outputs (`part.stl`, `part.step`)!
   - Therefore, a directory/Git backend MUST distinguish:
     - **Project-managed paths**: `manifest.json`, `log.jsonl`, `preview.png`, `screenshots.jsonl`, `audio.jsonl`, `evidence.jsonl`, `assets/**`, `sessions/**` (plus any path recorded in `manifest.json`'s optional `"managed"` list if needed later).
     - **Foreign repo/folder files** (`.git/**`, `.github/**`, `.gitignore`, `README.md`, `LICENSE`, `*.stl`, `*.3mf`, `*.step`, other sibling project directories): **NEVER read into `Project.files`, NEVER validated as project parts, and NEVER deleted on Save!**
   - Wait — contrast this with `.nuocad` ZIPs, where unknown entries inside the archive ARE preserved verbatim (`Project.files`). For directory/Git backends, scoping read/write to the project's managed entries + ignoring `.git/` and foreign repo files prevents accidentally slurping a 100 MB `.git/objects` folder or sibling projects into `Project.files`! (This is a critical architectural rule — called out in Open Decisions.)

---

### 2.3 Git and GitHub integration details

#### Supported repository layouts

| Layout | Encoding | Example repo structure | When to use |
|---|---|---|---|
| **Single-project repo, unpacked** *(default)* | `directory` at repo root (`subpath: ""`) | `/manifest.json`, `/log.jsonl`, `/preview.png`, `/assets/...`, `/README.md` | One GitHub repo dedicated to one CAD project; PRs show clean diffs on `log.jsonl` and rendered `preview.png`. |
| **Multi-project repo, unpacked** *(default for subdirs)* | `directory` at `subpath: "parts/servo-mount"` | `/parts/servo-mount/manifest.json`, `/parts/servo-mount/log.jsonl`, `/parts/servo-mount/preview.png`, `/parts/wing-rib/...` | A whole assembly, product line, or personal CAD library in one repo, each project in its own directory. |
| **Single-project or multi-project repo, ZIP** *(optional)* | `zip` at `subpath: "bracket.nuocad"` or `"parts/bracket.nuocad"` | `/parts/bracket.nuocad` (and optionally `/parts/bracket.preview.png` or read from ZIP) | Compact single-file download from GitHub releases/UI; simpler when someone wants one opaque artifact. |

#### Project discovery inside a repository

When opening a repo (local Git or GitHub):
- Walk the tree (GitHub: 1 call `GET /git/trees/{branch}?recursive=1`):
  - Any directory containing both `manifest.json` and `log.jsonl` is listed as an unpacked NuoCAD project (including repo root `""`).
  - Any `*.nuocad` file is listed as a ZIP NuoCAD project.
  - For each unpacked project, if `<prefix>/preview.png` exists in the tree, lazy-load its thumbnail for the Open dialog card!
  - For a ZIP project in GitHub, optionally fetch the thumbnail on demand (or store a sibling `<name>.preview.png` only if requested — see Open Decisions).

#### Atomic multi-file commit flow (GitHub Git Data API)

1. Read branch head ref (`GET /git/ref/heads/{branch}`) and its commit's `tree.sha`.
2. Compute Git blob SHA-1 (`sha1("blob " + bytes.length + "\0" + bytes)`) for each entry of `projectToEntries(project)` under `subpath`:
   - Compare against existing blobs in the target tree: **skip `POST /git/blobs` for every identical file** (almost all `assets/*`).
   - Check GitHub's size limits before uploading: warn if any blob > 50 MB, refuse cleanly if > 100 MB (explaining GitHub's 100 MB limit and recommending local Git + LFS or local/cloud storage).
3. Upload only new/changed blobs (`POST /git/blobs`, base64).
4. Build `tree[]` against `base_tree`:
   - Added/modified project-managed entries with their blob SHAs.
   - Deleted project-managed entries (within `subpath` and within NuoCAD's managed set only!) with `sha: null`.
   - Optionally include `Also save as` exports (`*.stl`, `*.3mf`, `*.step`) in the **exact same atomic commit**!
5. Create tree (`POST /git/trees`), create commit (`POST /git/commits` with user's commit message or sensible default like `"Save <name> (rev <n>)"` + summary of recent step intents!), update branch ref (`PATCH /git/refs/heads/{branch}`, `force: false`).
6. On HTTP 422 (non-fast-forward conflict), return typed `Conflict` error; never lose local state.

#### Local Git backend (Electron / Node / `nuocad-bridge`)

- Operates on a local Git working tree:
  1. Writes project files (directory or `.nuocad` zip) into `<repoRoot>/<subpath>`.
  2. Stages ONLY the project's managed paths (`git add -- <paths>`) — never stages unrelated dirty files the user has in the repo!
  3. Commits with the user's message (or auto-generated summary from new log entry intents since last commit).
  4. Optional **Push** / **Pull** / **Branch switch** / **History viewer** (open any past commit read-only, or Watch Construction Replay of it!).
- Supports **two workflows** smoothly:
  - *Manual Git*: save as unpacked local directory inside a Git repo; user runs `git` themselves (already works in slice S2!).
  - *Integrated Git*: NuoCAD creates commits, shows branch/dirty/ahead-behind status, browses commit history, and pushes/pulls to remotes including GitHub (slice S3!).

#### Session tracks (`sessions/<id>.jsonl`) in Git

- Session tracks record every camera orbit, click, and hesitation on every sitting. Committing them by default causes noisy diffs and leaks editing habits into public repos.
- **Recommendation**: `includeSessions` defaults to **`false`** for Git/GitHub backends (and local directory saves inside a Git repo can offer a `.gitignore` entry for `sessions/`), while staying **`true`** for local `.nuocad` ZIPs (preserving existing behavior). Users can toggle "Include session tracks" per project/save.

---

### 2.4 Screenshots and the representative preview image

#### Container layout (backward-compatible with `nuocad-project/1`)

```
preview.png                   THE special representative preview PNG (fast-path thumbnail for Open dialogs)
screenshots.jsonl             optional index of all saved screenshots (line 1: {"kind":"screenshots","schema":1})
assets/<sha256>.png           full-resolution PNG (or WebP/JPEG) bytes of each saved screenshot
```

- **Why `screenshots.jsonl` + `assets/<sha256>.<ext>`** (same sidecar pattern as `audio.jsonl` and `evidence.jsonl`):
  - Unlimited screenshots (bounded only by container limits, e.g. `MAX_SCREENSHOTS = 1_000`, per-image cap e.g. 16 MiB).
  - Adding, renaming, deleting, or changing the preview screenshot does **not** append to `log.jsonl` and does **not** advance the construction revision.
  - Each `screenshots.jsonl` line records:
    ```ts
    export interface ProjectScreenshot {
      readonly id: string;
      readonly rev: number;             // log revision when captured
      readonly at: string;              // ISO timestamp
      readonly asset: string;           // "assets/<sha256>.png" (or .webp / .jpg)
      readonly mime: string;            // "image/png"
      readonly width: number;
      readonly height: number;
      readonly title?: string;          // e.g. "Isometric view", "Mounting flange detail"
      readonly caption?: string;
      readonly camera?: { readonly pos: [number, number, number]; readonly target: [number, number, number]; readonly up: [number, number, number]; readonly fov?: number; readonly ortho?: boolean };
      readonly source: "viewport" | "headless" | "agent" | "imported";
    }
    ```
  - Header line also carries optional preview metadata (or in `manifest.json` under `"preview"`):
    - `preview`: `{ "mode": "auto" }` (default: regenerated on Save from the current design) OR `{ "mode": "pinned", "screenshotId": "<id>" }` (user/agent explicitly designated a saved screenshot as the preview, so Save keeps it as `preview.png` until unpinned or replaced).
- **Why ALSO write the chosen preview directly to top-level `preview.png`:**
  1. **Single-read thumbnail fast path across every backend**:
     - Directory backend: `fs.readFile(dir + "/preview.png")`.
     - ZIP backend: scan central directory → inflate only `preview.png` (milliseconds, no full archive unpack).
     - GitHub backend: `GET /repos/{owner}/{repo}/git/blobs/{previewSha}` (one small request, no asset downloads).
     - Dropbox/S3/OPFS: fetch `<prefix>/preview.png` directly.
  2. **Human-visible in Finder, Explorer, and GitHub**: browsing an unpacked project folder or GitHub repo immediately shows `preview.png` without needing NuoCAD to parse `screenshots.jsonl`.
  3. **Fixed thumbnail sizing for `preview.png`**: e.g. max 640×400 PNG (matching `THUMB_WIDTH` × `THUMB_HEIGHT` in `src/runtime/thumbnail.ts`, typically 15–60 KB), while the full-resolution screenshot in `assets/<sha256>.png` keeps its original resolution!
- **How auto-preview is captured on Save**:
  - In the **browser / Electron UI**: if `preview.mode === "auto"` and the design has geometry (bodies or sketches), render a clean thumbnail from the home view (using `src/view/headless.ts` with body/face appearances — fixing `TODOS.md`'s note that `thumbnail.ts` lacks appearances — or capture the WebGL canvas from home view / current camera; see Open Decision Q4).
  - In **headless `nuocad-mcp` / CLI**: render automatically via `src/view/headless.ts` on `file.save` when `preview.mode === "auto"`, so agent-built designs also get crisp thumbnails!
  - If the design is empty (no bodies/sketches), omit `preview.png` (and remove stale `preview.png` if all bodies were deleted under `mode: "auto"`).
- **Preview in Open dialogs**:
  - In NuoCAD's **Project Browser / Open dialog** (for local folders, Git/GitHub repos, Dropbox, OPFS, Recent Files): display cards/rows with `preview.png` thumbnail, project name, format badge (ZIP / Directory / Git), branch/commit info, and last-modified timestamp.

#### OS file-manager icons & thumbnails (Electron / desktop)

Using `preview.png` as the actual file or folder icon in macOS Finder, Windows Explorer, and Linux file managers (as well as native OS Open/Save dialogs) splits into **two mechanisms** with distinct trade-offs for `.nuocad` ZIPs vs. unpacked directories:

| Platform | `.nuocad` ZIP file | Unpacked plain directory | Git cleanliness / gotchas |
|---|---|---|---|
| **macOS** | **Best:** `QLThumbnailProvider` App Extension (`.appex` in `NuoCAD.app/Contents/PlugIns/`, UTI conforming to `public.zip-archive`) extracts `preview.png` from the ZIP on demand. **Quick fallback:** `NSWorkspace.setIcon` writes the icon into the file's APFS resource fork / xattr (no extra files). | **Option 1 (plain folder):** `NSWorkspace.setIcon` writes a hidden **`Icon\r`** (literal `0x0D` CR) file inside the folder. **Option 2 (bundle/package dir):** a directory UTI conforming to `com.apple.package` works with `QLThumbnailProvider` (`QLThumbnailReply(imageFileURL: preview.png)`) with zero extra files, but Finder hides its contents behind *Show Package Contents* (less convenient for debugging). | **Critical:** `Icon\r` pollutes `git status` and **breaks Git checkouts on Windows** if committed. Resource forks on `.nuocad` files are ignored by Git (and stripped on upload). Legacy `.qlgenerator` plugins are blocked on macOS Sequoia+; `QLThumbnailProvider` requires a sandboxed signed `.appex`. |
| **Windows** | **Only native path:** `IThumbnailProvider` + `IInitializeWithStream` COM DLL (registered via MSIX COM extension or installer) reads `preview.png` from the `.nuocad` ZIP stream and returns an `HBITMAP`. Works in Explorer and native Open/Save dialogs. (Windows has no per-file custom icon for individual data files.) | Write hidden `desktop.ini` (`[.ShellClassInfo]\nIconResource=.nuocad-icon.ico,0`) + `.ico` converted from `preview.png`, mark folder `+R` and `desktop.ini` `+H +S`. (`IThumbnailProvider` does not run on arbitrary folders.) | `desktop.ini` and `.nuocad-icon.ico` are real files inside the folder (must stay out of Git); Explorer caches icons aggressively (`SHChangeNotify` needed on update); Windows security restricts `desktop.ini` on untrusted/network shares. |
| **Linux** | **Freedesktop `.thumbnailer`** + MIME XML (`application/x-nuocad` → `*.nuocad`) invoking a small helper that extracts `preview.png` from the ZIP. Works in GNOME (Nautilus), Thunar, PCManFM, and KDE (Dolphin). | **GNOME (Nautilus):** `gio set <dir> metadata::custom-icon file://<abs>/preview.png` (stored in GVfs metadata — **zero files written inside the folder**). **KDE (Dolphin):** writes `.directory` (`[Desktop Entry]\nIcon=./preview.png\nType=Directory`), pointing directly at `preview.png`. | GNOME's GVfs attribute is completely invisible to Git. KDE's `.directory` is a file inside the folder (must stay out of Git). |

**Recommended strategy for OS icons & thumbnails:**
1. **`.nuocad` ZIP files (highest ROI, zero repo pollution):** ship native OS thumbnail providers with the Electron app — `QLThumbnailProvider` (macOS), `IThumbnailProvider` (Windows), and a freedesktop `.thumbnailer` (Linux) — each doing one tiny job: read `preview.png` from the ZIP central directory. Because `preview.png` is stored uncompressed (`level: 0`, PNG is already compressed) at a fixed path, every thumbnailer is fast, tiny, and never runs Node/OCCT.
2. **Unpacked directories (opt-in local folder icons, Git-safe by default):**
   - Never let OS icon metadata (`Icon\r`, `desktop.ini`, `.nuocad-icon.ico`, `.directory`) into `Project.files` or Git commits (excluded by the managed-paths allowlist in §2.2).
   - If the user enables *"Use preview as folder icon"* in Electron Preferences:
     - On GNOME: set GVfs `metadata::custom-icon` directly (always safe, zero files).
     - On macOS / Windows / KDE: if the folder is inside a Git repo, write entries to **`.git/info/exclude`** (local-only ignore that never dirties `.gitignore` or `git status`), and refuse/skip writing `Icon\r` if `.git/info/exclude` cannot be updated.
   - Keep `preview.png` uncompressed in `.nuocad` ZIPs (`partLevel("preview.png") === 0`, matching `assets/*.png`) so OS thumbnailers can read it without even needing a deflate implementation if desired.

---

### 2.5 Agent parity (`AGENTS.md`)

Every storage and screenshot feature is designed to work through MCP as well as the UI:

| Capability | UI surface | MCP / Agent surface |
|---|---|---|
| Save / Open ZIP or directory | File › Save / Open / Open Folder… / Save as Folder… | `file.save` (`path`, `format?: "zip" | "directory"`, `commit_message?`) and `doc.open` (`path` — auto-detects `.nuocad`, directory with `manifest.json`, or `.jsonl`) in `src/ops/commands/file.ts` & `src/mcp/files.ts` |
| List projects & previews | Project Browser / Open dialog | `storage.list` / `storage.preview` (or extended `file` tool) |
| Screenshots & preview | Screenshot toolbar/panel ("Save Screenshot", "Set as Preview", gallery) | `project.screenshot.add` (from view renderer or image), `project.screenshot.list`, `project.screenshot.remove`, `project.screenshot.set_preview` (all in `src/ops/commands/` + `nuocad/mcp`) |
| Git / GitHub commit, branch, history | Git status bar, Commit dialog, GitHub repo browser | `git.status`, `git.commit`, `git.history`, `git.open_at`, `git.branches` via host handlers in `nuocad-mcp` / `nuocad-bridge` / Electron MCP |
| Interactive OAuth sign-in (GitHub / Dropbox / Drive) | Preferences › Storage / Connect account button | **UI-only (human auth)** — noted explicitly here and in `TODOS.md` when built; agents use the already-connected account or host-configured token, never handle raw credentials. |

### 2.5a Signing in *(built 2026-12-27)*

NuoCAD has an app of its own at Dropbox, Microsoft, Google and GitHub (owner, 2026-12-27). Their client IDs are public and
in `src/storage/signIn.ts`; no secret is in the code. Only Google's desktop client needs one (below).

| Service | How | Browser edition | Desktop edition | Reaches |
|---|---|---|---|---|
| Dropbox | OAuth 2.0 with PKCE | a window, back to `/oauth-callback.html` | the user's browser, back to `http://localhost:47615/oauth/callback` | the app's own folder |
| OneDrive | the same, personal and work or school accounts (`common`), scope `Files.ReadWrite.AppFolder` | the same | the same | the app's own folder |
| GitHub | GitHub App, device flow: a code typed into GitHub's page | not possible: github.com's token endpoint sends no CORS headers; a personal access token instead | yes | the files of the repositories the user chose for the app |
| Google Drive | OAuth 2.0, scope `drive.file` | a window, back to `/oauth-callback.html` with an access token for an hour | the user's browser with PKCE, back to the same address as Dropbox | the files NuoCAD made |

- **Addresses.** Each service sends people back only to registered addresses: `https://nuocad.com`, the dev server on
  ports 5173 and 5174, and the desktop app's. Anywhere else (an embedding app, another port) the dialogs show the field
  for an access token.
- **Google wants a client secret for every trade of a code for tokens**, PKCE or not (tried 2026-12-27: "client_secret is
  missing" for the web and the desktop client). A web page can't keep one, so the browser edition takes the access token in
  the address it comes back to, which Google ends after an hour with nothing to renew it. Google does not count a desktop
  client's secret as secret, but the repository is public, so it is not committed: a build takes it from
  `NUOCAD_GOOGLE_DESKTOP_SECRET` (`vite.electron.config.ts`; a repository secret for releases, `.env.local` on a
  developer's computer), and one without it shows the field for an access token. `tests/secrets.test.ts` fails on any
  provider's secret in the repository.
- **The answer in the browser** crosses a `BroadcastChannel`, not `window.opener`: the services' pages cut that link.
- **How long it lasts.** Access tokens are renewed five minutes before they end. Microsoft lets a browser app renew for
  24 hours, and Google not at all (above), after which the user connects again; Dropbox has no such end. A desktop
  sign-in is renewed at the first use after a start, so it lasts over restarts: at Microsoft for 90 days without use and
  at GitHub for six months, both counted anew with each renewal. At Google it ends after 7 days while the app there is in
  "Testing".
- **GitHub can't create a repository** for a signed-in user: that takes the permission "Administration", which would
  also let NuoCAD delete repositories. The dialog points to GitHub's own page; a personal access token still can.
- **Remembered** by default in the desktop edition, in the keychain; forgotten by default in the browser, which could only
  keep it unencrypted in its storage (owner, 2026-12-27). A keychain that can't be read at a start (macOS asks again after
  a new build, and a person may say no) loses nothing: the kept credentials stay as they are, the user is told, and a new
  sign-in has them read once more, to keep both. In the browser, a tab takes up what another one stored before it writes.
- **Disconnect** forgets the sign-in, and ends it at Dropbox, or says that it could not. Microsoft, Google and GitHub end it in the account's settings; Google's
  own way would also cut off NuoCAD on the user's other computers.
- **UI only**, for want of an agent that could sign in as a person (`TODOS.md`).

### 2.6 Privacy & `nuocad.com` deployment contract (`docs/deploy.md`)

- Local storage (ZIP, directory, OPFS, local Git via Electron/`nuocad-bridge`) sends nothing off the user's machine.
- Connecting a remote backend (GitHub, Dropbox, Google Drive, OneDrive, WebDAV, S3) only talks to that provider when the user explicitly signs in / configures it — matching `docs/deploy.md`'s rule for Vectorize and `nuocad-bridge`.
- Before shipping any remote backend on `nuocad.com`, update `site/privacy/index.html` in the same PR.

---

## Part 3: Resolved owner decisions *(Decided 2026-12-21 — see D1–D7 above)*

All seven open questions below were resolved by Decisions **D1–D7** at the top of this document (and agent-parity items
not yet exposed through MCP — `project.screenshot.*`, `storage.list`/`storage.preview`, and `git.*` — are recorded in
`TODOS.md` with their rationale). The original options are kept below for historical context:

1. **Q1 — Unpacked directory naming convention for local saves.**
   - *Options:* (a) Plain directory containing `manifest.json` + `log.jsonl` (e.g., `servo-mount/manifest.json`), with `.nuocad/` suffix also recognized if the user names a folder `servo-mount.nuocad/`; (b) Always require `.nuocad/` bundle suffix (macOS package style).
   - *Recommendation:* **(a)** Plain directory (and recognize `*.nuocad/` too). A Git repo root is always a plain directory, and plain folders work cleanly on Windows, Linux, and macOS without Finder hiding their contents when debugging.

2. **Q2 — Foreign files in a shared directory (especially Git repo root).**
   - *Options:* (a) Directory and Git backends manage ONLY NuoCAD's project paths (`manifest.json`, `log.jsonl`, `preview.png`, `screenshots.jsonl`, `audio.jsonl`, `evidence.jsonl`, `assets/**`, `sessions/**`) and leave all other files (`.git/`, `README.md`, `LICENSE`, `*.stl`, sibling project dirs) untouched; (b) Slurp all non-`.git` files into `Project.files`.
   - *Recommendation:* **(a)**. Slurping a repo root would pull unrelated docs, CI configs, and sibling projects into `Project.files` and blow past `MAX_TOTAL_BYTES`. (ZIP archives keep preserving unknown entries verbatim as today.)

3. **Q3 — Session tracks (`sessions/<id>.jsonl`) in Git/GitHub commits.**
   - *Options:* (a) Excluded by default in Git/GitHub commits (opt-in toggle per project/repo); (b) Included by default like `.nuocad` zips.
   - *Recommendation:* **(a)**. Keeps Git history clean, diffable, and free of unintended camera/hesitation logs.

4. **Q4 — Auto-generated `preview.png` viewpoint when no screenshot is pinned.**
   - *Options:* (a) Home isometric view rendered headlessly with body/face appearances (consistent, clean, works identically in UI and headless `nuocad-mcp`); (b) Capture the user's current viewport camera at Save time; (c) Home view by default, with a setting or 1-click "Use Current View as Preview".
   - *Recommendation:* **(c)** — Home view rendered with appearances by default (deterministic, works in headless MCP too), plus 1-click "Capture & Set as Preview" from the current viewport camera whenever the user wants a custom angle.

5. **Q5 — First remote backend priority after local directory + previews.**
   - *Options:* (a) **GitHub** first (Git Data API + PAT in browser, Device Flow + local `git` in Electron/Node), then **Dropbox** (first non-Git cloud backend, works in static browser SPA with PKCE + App Folder), then WebDAV / Drive / OneDrive / S3; (b) **Local Git + GitHub** and **Dropbox** in parallel; (c) **OPFS** browser workspace before remote clouds.
   - *Recommendation:* **(a)** — Local directory + screenshots/preview → Local Git → GitHub → Dropbox → OPFS / WebDAV / Google Drive (`drive.file`) / OneDrive / S3.

6. **Q6 — GitHub auth on static `nuocad.com` before `server/` exists.**
   - *Options:* (a) Fine-grained PAT in browser SPA (plus Device Flow via `nuocad-bridge` and Electron) until `server/` ships a NuoCAD GitHub App OAuth endpoint; (b) Wait for `server/` before enabling GitHub in the browser app (Electron-only until then).
   - *Recommendation:* **(a)** — Zero infrastructure required today, works immediately for technical users on `nuocad.com`, and upgrades seamlessly to 1-click GitHub App OAuth when `server/` lands.

7. **Q7 — OS file/folder icons from `preview.png` in the Electron app.**
   - *Options:* (a) Native OS thumbnail providers for `.nuocad` ZIPs (`QLThumbnailProvider` on macOS, `IThumbnailProvider` on Windows, `.thumbnailer` on Linux) **plus** an opt-in *"Use preview as folder icon"* preference for unpacked directories (auto-excluding `Icon\r` / `desktop.ini` / `.directory` via `.git/info/exclude` inside Git repos); (b) OS thumbnail providers for `.nuocad` ZIPs only (skip folder-icon sidecar files on macOS/Windows/KDE); (c) macOS bundle/package directory extension (e.g. `.nuocadproj/`) so macOS `QLThumbnailProvider` thumbnails folders with zero `Icon\r`.
   - *Recommendation:* **(a)** — OS thumbnailers make `.nuocad` files look first-class in Finder/Explorer/Linux dialogs with zero sidecar pollution, while opt-in folder icons (guarded by `.git/info/exclude`) give unpacked directories visual previews too without risking broken Git repos on Windows. Store `preview.png` uncompressed (`level: 0`) in `.nuocad` ZIPs from S1 onward so every future OS thumbnailer can extract it trivially.

---

## Part 4: Implementation slices, in order

Each slice lands with unit/integration tests, recorded session coverage where commands change, and passes `scripts/test.sh --all`.

| Slice | Scope | Effort | Depends on |
|---|---|---|---|
| **S1 — Project tree & screenshots/preview core** | Extract pure `src/project/tree.ts` (shared validation + `diffEntries`) from `src/project/container.ts`; add `src/project/screenshots.ts` (`screenshots.jsonl`, `preview.png`, auto vs pinned preview, bounds); add `readZipPreview()` fast path; render auto-preview with appearances (`src/view/headless.ts`); MCP commands `project.screenshot.*` + UI screenshot/preview actions; unit tests & session. | M | Owner approval of Q1–Q4 |
| **S2 — Storage abstraction & local directory backend** | Define `src/storage/types.ts` (`StorageBackend`, `ProjectLocator`, `StorageRegistry`); implement `ZipFileBackend` + `LocalDirectoryBackend` (Node/Electron FS with write-before-reference ordering, symlink confinement, diff-only asset writes, `readPreview`, `list`, sibling writes for `Also save as`); adapt `BrowserFileBackend` (add Chromium `showDirectoryPicker` directory open/save alongside `.nuocad` zip); wire `src/mcp/files.ts`, `scripts/project.ts`, and `src/ui/file.ts`; add Project Browser / Open dialog showing `preview.png` thumbnails. | M–L | S1 |
| **S3 — Local Git backend** | `LocalGitBackend` (Node / Electron / `nuocad-bridge`): detect repo root vs subdirectory, default `directory` (optional `zip`), stage only managed project paths, commit with message (auto-summary from new log intents), branch list/create, commit history + open past commit (or Watch Replay), push/pull via system `git` (optional `isomorphic-git` fallback); MCP handlers + UI Git bar/dialogs. | L | S2 |
| **S4 — GitHub backend (direct API)** | `GitHubBackend` via GitHub REST Git Data API (direct `fetch`, zero heavy SDK): atomic multi-file commits with blob-SHA deduplication, repo-root and subdirectory discovery, lazy `preview.png` loading in repo browser, optimistic concurrency (`force: false` + conflict UX), 50/100 MB blob guards, PAT auth in browser SPA + Device Flow in Electron/`nuocad-bridge` (+ GitHub App OAuth hook for future `server/`); update `site/privacy/index.html`. | L | S2 (and shares Git UI with S3) |
| **S5 — Dropbox backend** | `DropboxBackend` via direct HTTP API + OAuth 2.0 PKCE (`App folder` `/Apps/NuoCAD/`): works directly in static browser SPA and Electron; `upload_session/finish_batch` for directory saves + single upload for ZIP, `content_hash` deduplication, `rev` conflict detection, fast `preview.png` fetch in Open dialog; update `site/privacy/index.html`. | M | S2 |
| **S6 — Additional backends & OS thumbnails (as prioritized)** | Independent follow-up slices behind the same `StorageBackend` interface: **S6a** Browser OPFS workspace/autosave; **S6b** WebDAV (Nextcloud/ownCloud/NAS for Electron & CORS servers); **S6c** Google Drive (`drive.file` + Google Picker, ZIP default); **S6d** OneDrive (Graph API + PKCE, ZIP default); **S6e** S3/R2 (`aws4fetch`, prefix directory or ZIP); **S6f** GitLab / Forgejo backends; **S6g** Electron OS thumbnail providers (`QLThumbnailProvider` macOS, `IThumbnailProvider` Windows, `.thumbnailer` Linux) and opt-in Git-safe folder icons. | S–M each | S2 (S6g waits on Electron edition) |

## Done when (core milestone: S1–S4)

- A design saves and opens cleanly as both a `.nuocad` zip and an unpacked local directory, with identical validation and round-trip fingerprints.
- Every saved design can carry multiple screenshots and a designated `preview.png` (auto-generated or user-pinned), displayed in Open/project-browser dialogs without loading full assets or replaying the log.
- A user (or agent via MCP) can save directly to a local Git repo or GitHub repository as atomic commits, either unpacked (default) or zipped, at the repo root or in a subdirectory of a multi-project repo.
- Adding a new cloud backend (starting with Dropbox in S5) implements only `StorageBackend` without touching `src/project/`, `src/ops/`, or the CAD runtime.
