# Plan: abstract file storage, Git/GitHub integration, cloud backends and project previews

**Status:** built 2026-12-27. File › Open… and Save As… cover local files and folders, Browser Workspace,
GitHub, Dropbox, Google Drive, OneDrive and S3. Local Git is a library API. The desktop edition is built.
Unsaved changes are kept in case of a crash since 2026-12-30 (2.7, autosave and recovery).
[What remains](../../TODOS.md#p2--file-storage) includes Git history in the app, cloud thumbnails, more hosts, agent tools, native thumbnails and a user guide. Part 4 (implementation slices) records the original scope.

Written from the codebase at `72d2051b`. Builds on:
- `docs/design.md` *"The Document Specification"* (`*(Storage clarification 2026-10-15)*`: the entry stream is independent of storage) and *"Local MCP in browser and Electron"*.
- `docs/plans/2026-11-18-construction-replay.md` *"The project file"* (`nuocad-project/1` logical container, `*(Decided 2026-11-18)*`: `.nuocad` zip as the single-file format — generalized here so storage backends choose between ZIP and an exploded directory of the same logical entries).
- `docs/plans/2026-11-18-extensions-mesh-assemblies.md` *"Also save as"* and *"Linked files (A3)"*.
- `docs/deploy.md` (static SPA deployment at `nuocad.com`, `site/privacy/index.html` contract, and future `server/` service release).

## Decisions (owner, 2026-12-21)

- **D1 — Thin `StorageBackend` interface & compression *(Decided 2026-12-21)*:** Build NuoCAD's own thin `StorageBackend` interface (no third-party TS storage abstraction library). `.nuocad` ZIP archives use **maximum compression (`level: 9`)** for compressible parts (`manifest.json`, `log.jsonl`, `*.jsonl`, STEP/STL/OBJ/PLY/glTF assets) and **no ZIP compression (`level: 0`)** for `preview.png` (and already-compressed media assets). When saving PNG screenshots (including `preview.png`) outside of a zip file (directories, Git, GitHub, OPFS), use **maximum PNG compression** (`encodeMaxPng` / `recompressPngMax`: strip alpha to 8-bit RGB when opaque, adaptive per-row PNG filtering across None/Sub/Up/Average/Paeth, and zlib level 9).
- **D2 — `load` / `save` verbs & ignore rules *(Decided 2026-12-21)*:** Use **`load`** and **`save`** (instead of `open` and `save`) on `StorageBackend`. The File menu still says **Open…** (Ctrl+O), **Open Demo Design…**, Save and Save As… (owner, 2026-12-21: one verb in the menu, and Open is what desktop apps say); `load` is the API's word, not the menu's. When loading from directories or shared filesystems, **always ignore system hidden files and dotfiles** (`.git`, `.DS_Store`, `.github`, `.gitignore`, `.nuocad-ignore`, `.directory`, `Icon\r`, `desktop.ini`, `Thumbs.db`), and support a gitignore-style **`.nuocad-ignore`** file with a built-in default ignore set (active even when no `.nuocad-ignore` file is present) that auto-ignores GitHub template files (`README.md`, `LICENSE`, `LICENSE.*`, `CONTRIBUTING.md`, etc.) and dotfiles. Ignored files are never read into `Project.files` and never modified or deleted on save.
- **D3 — GitHub workflow & repository templates *(Decided 2026-12-21)*:**
  - **Save to GitHub** supports creating a **new repository** with a personal access token, asking whether to save in the **repo root** or a **subdirectory path**, defaulting to unpacked directory (with `.nuocad` ZIP as an option).
  - The optional template adds a `README.md` with the project summary and a preview for an unpacked design
    that has one, plus `.gitignore`, `.gitattributes` and `.nuocad-ignore`.
  - **Open… › GitHub** lists accessible repositories and accepts a public `owner/repo`. A single root project
    opens directly. A chooser lists projects in subfolders with previews for unpacked designs.
- **D4 — Cloud & browser backends via direct APIs *(Decided 2026-12-21)*:** Implement **Dropbox**, **Google Drive**, **OneDrive**, and **S3-compatible** backends directly via their APIs using **`.nuocad` ZIP format**, and make **Browser OPFS** the **default storage backend for the web app**.
- **D5 — Live 3D viewport preview on Save *(Decided 2026-12-21)*:** Auto-generate `preview.png` from the **current viewport state** during Save (unless pinned to a saved screenshot; headless `nuocad-mcp` renders via `src/view/headless.ts`). The Save dialog shows a **live 3D viewport** initialized to the current camera/state with the usual viewport manipulation widgets, keyboard and mouse bindings, and **no construction chrome**, letting the user frame the shot before pressing Save. Up to 1,000 screenshots can be saved within the project limits (`screenshots.jsonl` + `assets/<sha256>.png`) with one designated as `preview.png`.
- **D6 — OS file/folder icons *(Decided 2026-12-21)*:** Adopt native OS thumbnail providers for `.nuocad` ZIPs (`QLThumbnailProvider` macOS, `IThumbnailProvider` Windows, `.thumbnailer` Linux — reading uncompressed `preview.png`) plus opt-in Git-safe folder icons (`.git/info/exclude` on macOS/Windows/KDE; GVfs metadata on GNOME).
- **D7 — Session tracks in Git *(Decided 2026-12-21)*:** Git and GitHub omit new tracks by default.
  Tick **Include session tracks** in Save As… to add this sitting's track on GitHub. Later saves of that design
  to the same place in this sitting continue to include it. Leaving the box clear keeps tracks saved there
  earlier for that design. The GitHub template lists `sessions/` in `.gitignore`.

## Where this came from (owner, 2026-12-21)

Two requests in one design:

1. **Abstract the file storage layer** so each storage backend decides how to persist the internal file structure currently stored inside a `.nuocad` zip:
   - **Local directory format** (especially for the local Electron app, and for debugging): save the project's internal files unpacked in a directory mirroring the zip structure, usable both for inspecting files directly and for saving into a user-managed Git working tree.
   - **Full Git and GitHub integration**: save directly as Git commits, supporting both **unpacked directory (default)** and **`.nuocad` zip (optional)**, with the project living either at the **repository root** (one repo = one NuoCAD project) or in a **subdirectory** of a repository (one repo = multiple NuoCAD projects as subdirectories).
   - **Research other cloud/backup backends** (Dropbox, Google Drive, OneDrive, WebDAV/Nextcloud, S3/R2, iCloud Drive, browser OPFS) and evaluate **existing TypeScript storage-abstraction libraries vs. direct APIs**.
2. **Screenshots and representative preview image**:
   - Store any number of screenshots together with the project data.
   - Designate **one special representative screenshot as the preview/thumbnail** so Open dialogs and project browsers can display a preview image without loading or replaying the full design.

## Starting point before the storage change

- **Logical project model** (`src/project/container.ts`): `Project` already separates the in-memory contents (`manifest`, `log`, `files: ReadonlyMap<string, Uint8Array>`), holding `manifest.json`, `log.jsonl`, content-addressed `assets/<sha256>.<ext>`, `sessions/<id>.jsonl`, `audio.jsonl`, `evidence.jsonl`, and any unknown files preserved verbatim.
- **Tight coupling to single-blob ZIP I/O**:
  - `src/project/container.ts` mixes container validation (bounds, path hygiene, manifest format/version, asset SHA-256 checks) with ZIP parsing/deflating (`readProject`, `writeProject`, `readDesignFile`).
  - `src/ui/file.ts` (`FileIO`), `src/ui/alsoExport.ts` (`FolderIO`), `src/mcp/files.ts` (`nodeFileHandlers`), and `scripts/project.ts` all assume a project is a single `Uint8Array` (`.nuocad` or bare `.jsonl`).
- **Rendering & PNG encoding already exist**:
  - `src/project/png.ts` encodes/decodes deterministic RGBA PNGs with zero extra dependencies.
  - `src/runtime/thumbnail.ts` renders a 640×400 home-view PNG for `demos/*.png` (currently theme-coloured only).
  - `src/view/headless.ts` / `src/view/render.ts` renders headless screenshots with body and face appearances (used by the MCP `screenshot` view tool).
- **Electron edition**: the desktop app shares the browser UI. The storage layer also serves Node hosts
  such as `nuocad-mcp` and `scripts/project.ts`.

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
| **NuoCAD's own `StorageBackend` interface + direct APIs / narrow helpers** | Exact `Project` tree + ZIP + fast preview + incremental diff saves + optimistic concurrency + sibling exports | Yes | Yes | Yes, each via clean native REST/PKCE | Yes (Git Data API + local `git`) | **Recommended.** |

**Why building our own thin abstraction + calling native APIs directly is better here:**

1. **The seam is genuinely small and NuoCAD-specific.** NuoCAD does not need a generic POSIX filesystem or generic KV store; it needs:
   - Load/save a validated `Project` (as a logical entry map or `.nuocad` zip).
   - Folder saves can skip unchanged assets. GitHub reuses matching blobs.
   - Hosts can check `canFastPreview` before requesting thumbnails.
   - Each service can use its own revision checks, such as a commit ID, Dropbox revision or ETag.
   - Library callers can supply sibling exports where supported.
2. **The services differ in sign-in, permissions and how they handle concurrent edits.** GitHub can commit
   a tree at once. Dropbox, Drive, OneDrive and S3 store one zip per design.
3. **Dependencies.** Direct HTTP requests keep provider SDKs out of the browser bundle. Local Git runs the
   system `git` executable in Node.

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

This table compares options considered during planning. For the services and permissions in the app, see
section 2.5a (signing in).

| Backend | Browser SPA (static, no server) | Electron / Node | Auth | Atomic multi-file? | Recommended project format | Notes & Gotchas |
|---|---|---|---|---|---|---|
| **OS Sync Folders** (Dropbox / iCloud Drive / OneDrive / Google Drive Desktop / Nextcloud / Syncthing) | Chromium (`showDirectoryPicker`) | **Yes (native FS)** | OS client handles it | Single-file atomic rename for ZIP; ordered writes for directory | **`.nuocad` ZIP** for plain sync folders (avoids half-synced reads); **directory** for Git-managed folders | **Zero-code universal backup.** Users immediately get every sync provider + offline support once local ZIP + directory storage works. |
| **Dropbox API** | Yes | Yes | OAuth with PKCE, app folder | One file per design | ZIP | Checks Dropbox revisions |
| **Google Drive API v3** | Yes | Yes | `drive.file` | Separate check and upload | ZIP | Tracks a file by ID even after a rename |
| **Microsoft OneDrive (Graph API)** | Yes | Yes | OAuth with PKCE, `Files.ReadWrite.AppFolder` | One file per design | ZIP | Checks the ETag |
| **WebDAV** (Nextcloud, ownCloud, Synology, Hetzner Storage Box, Koofr) | **Usually blocked by CORS** (custom verbs `PROPFIND`/`MKCOL` require server CORS config) | **Yes** | Basic / App Password / OAuth2 | No (single-file `PUT` + `MOVE` atomic for ZIP) | **`.nuocad` ZIP** (or directory in Electron) | High value for European / privacy-focused / self-hosted users; best served via Electron / `nuocad-bridge` (or CORS-configured Nextcloud). |
| **S3-compatible** | Yes with [bucket CORS](../deploy.md#s3-bucket-settings) | Desktop limited to [listed hosts](../desktop/reference.md#storage-hosts) | Access keys and SigV4 | Conditional writes with ETag checks where supported | ZIP | One object per design |
| **Apple iCloud Drive** | **No public Drive API** | **Local folder on macOS** (`~/Library/Mobile Documents/com~apple~CloudDocs/`) | OS / CloudKit | Local FS semantics | Local FS backend (`.nuocad` ZIP) | Apple exposes no REST API for arbitrary iCloud Drive folders. CloudKit JS only writes to an app-private structured DB (`CKAsset`), requires a paid Apple Developer account, and doesn't show as normal files in Finder. **Use local FS on macOS instead of CloudKit JS.** |
| **Browser OPFS** (Origin Private File System) | Yes where available | Yes | Local origin | Explicit saves | Directory or ZIP | Browser Workspace is the default in the web app. Autosave keeps its copies in IndexedDB instead (2.7). |

---

## Part 2: Architecture & Design

### 2.1 Layering: separate Logical Project, Format Codec, and Storage Backend

```
  File › Open… / Save / Save As…              nuocad-mcp / scripts/project.ts
    ├─ Local file (picker or download)           ├─ Local file
    ├─ Local folder (directory picker)           └─ Local folder (Node)
    └─ StorageRegistry
         ├─ Browser Workspace (OPFS)          Library hosts can also use
         ├─ GitHub                              ├─ LocalFsBackend
         └─ Dropbox / Drive / OneDrive / S3     └─ LocalGitBackend (system Git)

  .nuocad zip (container.ts) or unpacked entries
                        ↕
  Project validation (tree.ts) ↔ Project (manifest, log, files)
```

#### 1. Pure Project Tree (`src/project/tree.ts`, extracted from `src/project/container.ts`)

Every storage backend — ZIP, local directory, Git, GitHub, Dropbox, OPFS — passes through **one** validation and canonicalization layer:

- `projectToEntries(project, bounds?) -> Map<string, Uint8Array>`: produces canonical relative paths (`manifest.json`, `log.jsonl`, `preview.png`, `screenshots.jsonl`, `audio.jsonl`, `evidence.jsonl`, `sessions/<id>.jsonl`, `assets/<sha256>.<ext>`, plus preserved unknown files), checks `MAX_ENTRIES`, `MAX_PART_BYTES`, `MAX_TOTAL_BYTES`, and rejects invalid paths (`pathError`).
- `entriesToProject(entries) -> ProjectRead`: validates `manifest.json` (`nuocad-project/1`, refuses newer container versions with `E_PROJECT_NEWER`), `log.jsonl` (valid UTF-8), path hygiene (`E_PROJECT_PATH`), asset hash integrity (`E_PROJECT_ASSET`), and bounds (`E_PROJECT_BOUNDS`).
- `diffEntries(prev, next)` compares entry digests (SHA-256) for incremental folder writes. GitHub compares Git blob IDs before uploading. Dropbox, Drive, OneDrive and S3 receive a whole zip.
- `src/project/container.ts` keeps `readProject`, `writeProject`, `readDesignFile` exported for existing `nuocad` library consumers, delegating validation to `tree.ts`, plus adds `readZipPreview(bytes)` to extract *only* `preview.png` from a `.nuocad` zip by scanning its central directory without inflating any other part.

#### 2. The `StorageBackend` & `ProjectLocator` interfaces (`src/storage/types.ts`)

The following excerpts show the contract in use. See [types.ts](../../src/storage/types.ts) for the full types.

```ts
export type ProjectEncoding = "zip" | "directory" | "bare-log";

/** Opaque, JSON-serializable address of a project on a backend (safe to persist in Recent Files). */
export interface ProjectLocator {
  readonly backend: string;             // "local-fs" | "opfs" | "local-git" | "github" | "dropbox" | ...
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
  readonly canWriteSiblings: boolean;   // can write files alongside the design
  readonly canReadSiblings: boolean;    // can read relative linked files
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
  readonly encoding: ProjectEncoding;
  readonly modifiedAt?: string;
  readonly hasPreview?: boolean;
}

export interface SaveOptions {
  readonly previous?: Pick<SavedState, "revisionToken" | "entryDigests">;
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

  /** Returns preview.png bytes or null. Check canFastPreview before listing thumbnails. */
  readPreview?(locator: ProjectLocator, signal?: AbortSignal): Promise<Uint8Array | null>;

  /** Browse projects within a folder, repo, or cloud account (for the Open dialog). */
  list?(scope?: Readonly<Record<string, unknown>>, signal?: AbortSignal): Promise<readonly ProjectSummary[]>;

  /** Write/read sibling files (exports and linked files). */
  writeSibling?(locator: ProjectLocator, name: string, bytes: Uint8Array, signal?: AbortSignal): Promise<void>;
  readSibling?(locator: ProjectLocator, name: string, signal?: AbortSignal): Promise<Uint8Array | null>;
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
  listBranches(scope: Readonly<Record<string, unknown>>, signal?: AbortSignal): Promise<readonly string[]>;
  history(locator: ProjectLocator, limit?: number, signal?: AbortSignal): Promise<readonly CommitSummary[]>;
  loadAt(locator: ProjectLocator, ref: string, signal?: AbortSignal): Promise<LoadedProject>;
  createBranch?(scope: Readonly<Record<string, unknown>>, name: string, fromRef: string, signal?: AbortSignal): Promise<void>;
}
```

**Conflicts and cancellation**

- Pass the last load or save as `previous`. A revision mismatch raises `StorageError` with code `Conflict`.
  The Save dialog offers **Force Overwrite** for that destination and **Reload Latest** for the current design.
  A new design at a taken name requires confirmation. Google Drive creates another file with that name.
- Google Drive checks the file ID, trash status and content revision before uploading. A rename in Drive survives.
  The check and upload are separate, so an edit during upload survives only in Drive's version history.
- S3 keeps the bucket and endpoint in the locator. Restore the original endpoint and credentials if the settings
  change, or use Save As… for another destination. The [bucket's CORS settings](../deploy.md#s3-bucket-settings) affect revision checks.
- Cancel in the dialog stops a pending storage request. The network timeout allows a minute without a response,
  plus time to send the request body. Open follows pages of results and finds designs inside subfolders of
  Dropbox's and OneDrive's app folders.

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
  results.json                optional saved body measures or exact shapes (`file.save` with `results`)
  assets/
    <sha256>.png              content-addressed screenshots, canvas images
    <sha256>.step             content-addressed imported STEP files
    <sha256>.webm             content-addressed voice clips
  sessions/
    <id>.jsonl                session tracks (optional / omitted in Git by default)
```

**Shared folder rules** (`folderUse` and `planFolderSave` in `src/project/tree.ts`)

- The app needs a Chromium-based browser or the desktop app for local folders. Save (Ctrl+S) returns to the
  folder it opened or saved. It compares times and sizes of the log, manifest, screenshot index, audio index
  and export evidence and asks before replacing a changed design.
- Folders, local Git and GitHub distinguish a NuoCAD manifest with a log from another program's files.
  A conflicting name such as another program's `manifest.json` requires confirmation or blocks the save.
  Names that differ only in case count as the same when checking for collisions.
- NuoCAD manages the seven root files above (`results.json` stores `format`, `with_shapes`, `revision`, `history`,
  `failed` and `bodies` from `file.save` with `results` and is excluded from revision checks), assets named by hash
  and recorder tracks (`sessions/s<digits>.jsonl`).
  Only stale managed files of an existing project are removed. Other files stay, including personal files
  in `assets/` and `sessions/`. Unknown files carried by a design cannot displace a user's file at the destination.
  Hidden files and ignored extras are skipped. The default rules cover repository files such as `README.md`.
  `.nuocad-ignore` adds gitignore-style patterns. They cannot hide a design's hashed assets.
- Write changed assets first, then sidecars and preview, then the log and manifest, then remove stale entries.
  Node uses temporary files and renames. An asset that is missing or holds other bytes than the design's is
  written again, as one left damaged would make the project unreadable. Each save reads the assets in the folder for
  that, also those of an unchanged size (since 2026-12-30); browser folder saves re-check the folder token afterwards.
  An asset that is a symbolic link is replaced with a file of its own, unless it points into `.git/` (as git-annex links do).
- A local Git save asks Git first which files its ignore rules leave out (`git check-ignore`), including a `.gitignore`
  that the save itself brings along. If one of the save's own
  files is among them, such as `preview.png` under a rule `*.png`, the save is refused with the rule's name and nothing
  is written. Files that Git tracks already are saved whatever the rules say, and so are session tracks asked for.
  Template files never replace the design's own files.
- When a local Git save wrote its files but the commit failed (a pre-commit hook), the next save there is taken for
  another try only if it holds every step, note, screenshot, export record and session track of those files (ignored
  records included). Any other design, also a
  variant that begins with the same step, is refused with `Conflict`, as the files are in no commit yet. Trying again
  works only with the same `LocalGitBackend` instance; after a restart, open the files first or pass `force`.
- The app's **Export on save** writes only beside a local `.nuocad` file. Other destinations report skipped exports.

---

### 2.3 Git and GitHub integration details

#### Supported repository layouts

| Layout | Encoding | Example repo structure | When to use |
|---|---|---|---|
| **Single-project repo, unpacked** *(default)* | `directory` at repo root (`subpath: ""`) | `/manifest.json`, `/log.jsonl`, `/preview.png`, `/assets/...`, `/README.md` | One GitHub repo dedicated to one CAD project; PRs show clean diffs on `log.jsonl` and rendered `preview.png`. |
| **Multi-project repo, unpacked** *(default for subdirs)* | `directory` at `subpath: "parts/servo-mount"` | `/parts/servo-mount/manifest.json`, `/parts/servo-mount/log.jsonl`, `/parts/servo-mount/preview.png`, `/parts/wing-rib/...` | A whole assembly, product line, or personal CAD library in one repo, each project in its own directory. |
| **Single-project or multi-project repo, ZIP** *(optional)* | `zip` at `subpath: "bracket.nuocad"` or `"parts/bracket.nuocad"` | `/parts/bracket.nuocad` | Compact single-file download from GitHub releases/UI; simpler when someone wants one opaque artifact. |

#### Project discovery inside a repository

When opening a repo (local Git or GitHub):
- Walk the tree (GitHub: 1 call `GET /git/trees/{branch}?recursive=1`):
  - Any directory containing both `manifest.json` and `log.jsonl` is listed as an unpacked NuoCAD project (including repo root `""`).
  - Any `*.nuocad` file is listed as a ZIP NuoCAD project.
  - For each unpacked project, if `<prefix>/preview.png` exists in the tree, lazy-load its thumbnail for the Open dialog card!
  - Open skips thumbnails for GitHub ZIPs to avoid fetching the whole design.

#### Atomic multi-file commit flow (GitHub Git Data API)

1. Read branch head ref (`GET /git/ref/heads/{branch}`) and its commit's `tree.sha`.
2. Compute Git blob SHA-1 (`sha1("blob " + bytes.length + "\0" + bytes)`) for each entry of `projectToEntries(project)` under `subpath`:
   - Compare against existing blobs in the target tree: **skip `POST /git/blobs` for every identical file** (almost all `assets/*`).
   - Check GitHub's size limits before uploading: warn if any blob > 50 MB, refuse cleanly if > 100 MB (explaining GitHub's 100 MB limit and recommending local Git + LFS or local/cloud storage).
3. Upload only new/changed blobs (`POST /git/blobs`, base64).
4. Build `tree[]` against `base_tree`:
   - Added/modified project-managed entries with their blob SHAs.
   - Deleted project-managed entries (within `subpath` and within NuoCAD's managed set only!) with `sha: null`.
   - A library caller can supply sibling exports in `alsoExports`.
5. Create the tree and commit with the supplied message or `Save <name>`. Advance the branch with `force: false`,
   even after Force Overwrite. A concurrent push can still stop the update.
6. A rejected non-fast-forward update returns `Conflict`.

Creating a repository in the dialog requires a personal access token. With desktop sign-in, create it on
GitHub and grant access first. If creation succeeded but the first save failed, retry under **Existing repository**.

#### Local Git backend (Node library)

`LocalGitBackend` from `nuocad/mcp/server` uses system Git. It writes the unpacked project or zip, stages
the paths for that save and commits with the supplied message or `Save <name>`. It supports listing and creating
branches, reading history, opening a past commit, pushing and pulling. In the app, save to a local folder and
use Git separately. History for both Git and GitHub remains a library feature.

#### Session tracks (`sessions/<id>.jsonl`) in Git

- Session tracks record every camera orbit, click, and hesitation on every sitting. Committing them by default causes noisy diffs and leaks editing habits into public repos.
- **D7 (session tracks in Git)** sets `includeSessions` to false by default for Git and GitHub. Pass true
  to include tracks. Local saves include them by default. See the GitHub checkbox behavior at the top.

---

### 2.4 Screenshots and the representative preview image

#### Container layout (backward-compatible with `nuocad-project/1`)

```
preview.png                   THE special representative preview PNG (fast-path thumbnail for Open dialogs)
screenshots.jsonl             optional index of all saved screenshots (line 1: {"kind":"screenshots","schema":1})
assets/<sha256>.png           full-resolution PNG (or WebP/JPEG) bytes of each saved screenshot
```

- **Why `screenshots.jsonl` + `assets/<sha256>.<ext>`** (same sidecar pattern as `audio.jsonl` and `evidence.jsonl`):
  - Up to 1,000 screenshots, at most 16 MiB per image, within the project limits.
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
      readonly camera?: ScreenshotCamera; // target, yaw, pitch, distance and optional roll, perspective and fov
      readonly source: "viewport" | "headless" | "agent" | "imported";
    }
    ```
  - The header's `preview` is `{ "mode": "auto" }` or `{ "mode": "pinned", "screenshotId": "<id>" }`.
- **Why ALSO write the chosen preview directly to top-level `preview.png`:**
  1. **Reading a preview without replaying the design**
     - Directory backend: `fs.readFile(dir + "/preview.png")`.
     - ZIP backend: scan central directory → inflate only `preview.png` (milliseconds, no full archive unpack).
     - GitHub backend: `GET /repos/{owner}/{repo}/git/blobs/{previewSha}` (one small request, no asset downloads).
     - OPFS reads the folder's preview or the ZIP entry. Cloud ZIPs require downloading the file.
  2. **Human-visible in Finder, Explorer, and GitHub**: browsing an unpacked project folder or GitHub repo immediately shows `preview.png` without needing NuoCAD to parse `screenshots.jsonl`.
  3. **Two sizes.** The Save dialog captures a 640×400 preview and 1280×800 screenshots. PNG compression
     applies to these pictures. Re-encoding arbitrary PNG assets would invalidate their content hashes.
- **Automatic preview**. Save As… uses the live 3D view in the dialog. Save uses the current camera when the
  design revision changes or the preview is missing. Turning the view alone keeps the existing preview.
  A pinned screenshot stays until unpinned or replaced. With no bodies an automatic preview can be absent.
  Headless `nuocad-mcp` uses the software renderer on `file.save`.
- **Open** shows thumbnails for the Browser Workspace and unpacked GitHub designs. The other cloud services
  have no fast preview in the dialog yet.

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

The local file tools are built. Remote operations need a host-approved set of destinations. Screenshot edits
need commands for data kept outside the log. Both are tracked in [TODOS.md](../../TODOS.md#p2--file-storage).

| Capability | UI surface | MCP / Agent surface |
|---|---|---|
| Save / Open ZIP or directory | File › Save, Save As… and Open… | `file.save` and `doc.open` in `src/mcp/files.ts`. Use `format: "directory"` to create a folder or write into a nonempty one without a project. Another program's manifest blocks the save. A design another program changed since, or another design at the path, is replaced only with `overwrite: true` (see below). |
| List projects & previews | Open… | Proposed `storage.list` and `storage.preview` |
| Screenshots & preview | Save As… | Proposed `project.screenshot.*` |
| Git / GitHub | Open… and Save As… support GitHub. Local Git and history are library features. | Proposed Git commands |
| Interactive sign-in | Account controls in both dialogs | UI only. A person grants access. |

**An agent's save over a change** *(built 2026-12-30)*. `file.save` remembers what each file or folder held when the open
design was opened or saved there: a file's SHA-256, or those of a folder's records, as local Git compares them, and of
its session tracks, noticing files named by `.nuocad-ignore`. A time that changed alone, as a sync service does it, is no
change. It checks once more right before the first file is written or the target file is replaced. If the contents differ
now, or the path holds something this design was never opened from or saved to, the save answers `Conflict` and writes
nothing. A folder save that failed halfway (such as on a full disk) recognizes its own partial writes so it can be tried
again. `overwrite: true` replaces what is there, which is upstream's parameter and rule for the design's own file. Upstream
replaces another file without asking and keeps a backup; NuoCAD keeps none, so there it asks as its own dialogs do for a
taken name. A file read-only on disk is never replaced.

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
- **Remember** defaults to off in the browser. Turning it on stores credentials unencrypted in the configured
  preferences storage. Tabs pick up changes made in other tabs.
- **Remember** defaults to on in the desktop app. The main process encrypts `storage-secrets.json` with the
  system keychain. Without a usable keychain it warns and writes an unencrypted owner-only file. If decryption
  fails, it retries before saving new credentials and can set the old ones aside in `storage-secrets-unread.json`.
  A later successful read restores missing credentials except for services disconnected since. Turning off
  Remember clears all of these files. A file that cannot even be opened (another account's, or without read permission) is
  renamed to `storage-secrets-unopened-<id>.json` before anything is written in its place, and named in the list of what
  was set aside. Its sign-ins come back at the first start that can open it
  (built 2026-12-30). NuoCAD does not change the permission itself.
- **Disconnect** forgets the sign-in, and ends it at Dropbox, or says that it could not. Microsoft, Google and GitHub end it in the account's settings; Google's
  own way would also cut off NuoCAD on the user's other computers.
- **UI only**, for want of an agent that could sign in as a person (`TODOS.md`).

### 2.6 Privacy & `nuocad.com` deployment contract (`docs/deploy.md`)

- Saving locally (ZIP, directory, OPFS or a local Git commit) needs no remote service.
- The app contacts a storage provider when the user chooses one or returns to a design stored there.
  See [deployment](../deploy.md) for callbacks and the [desktop host list](../desktop/reference.md#storage-hosts).
- Before shipping any remote backend on `nuocad.com`, update `site/privacy/index.html` in the same PR.

### 2.7 Autosave and recovery *(built 2026-12-30)*

While a design has unsaved changes, the app keeps a copy of it, so that a crash, a closed tab or a power cut costs a few
seconds of work at most. Autosave never writes the design's own file: only Save does. Ported from solidcraft `0b976da3`: the timing
and the page's lock from the web app (`apps/solidcraft-web/src/keep.rs`), the window from
`crates/ui-egui/src/recovery_ui.rs`, and the three commands.

- **When** (`src/ui/autosave.ts`): once the design has been still for 0.8 s, 4 s after the first change at the latest, and at
  once when the page is hidden. A write or a deletion that fails is reported once and tried again 30 s later.
- **Where** (`src/ui/keptCopies.ts`): the IndexedDB database `nuocad-unsaved`, in the browser and in the desktop app. A copy
  is written in one transaction, so a crash in the middle leaves the copy before it. A file inside the design (an inserted
  STEP file) is written once, not at each change. The Browser Workspace (OPFS) stays for the designs the user saved.
- **When it goes:** when the design is saved, when another one takes its place, or when the setting is turned off.
- **What is offered:** the copies of pages that are gone. Each page holds a Web Lock, so the design of another open tab is
  never offered. Without IndexedDB or Web Locks the app keeps no copies.
- **Recovering:** the window "Recover unsaved design?" opens at the start, and File › Recover Unsaved Designs… opens it later.
  Recovering reads the copy again, so the last one written is opened. The old copy stays until the recovered design has a copy
  of its own, is saved or is replaced; where autosave is off or the browser's storage fails, it stays until the design is
  saved or replaced. A recovered design is still unsaved. Save writes it back to its place, but asks where when the browser no
  longer allows writing to the local file, or when that file was written after the copy. Folders and storage services check
  for newer work themselves when they save. A page opened with a design link shows the link's design, not the window.
- **Leaving:** the browser and the desktop app still ask about unsaved changes. In the desktop app, Discard Changes with the
  window forgets this page's copies, including those it had recovered from (if the app is killed within moments of its window
  closing, the copy is offered once more). Where the runtime stopped or has not answered for 10 seconds, the copy is kept, as
  nothing could be saved. A browser does not tell the page what the user answered, so there the copy stays and is offered again.
- **The setting:** Preferences › General › Keep unsaved changes in case of a crash (`keep_unsaved_in_browser`, upstream's
  name). It is on by default. Upstream's is off, as it has a second autosave, by the minute, which NuoCAD does not have.
- **Agents:** `doc.recovery_list`, `doc.recover` and `doc.recovery_discard` through the app's `file` tool. The app asks the user
  before it replaces unsaved changes or deletes a copy. Upstream's list is a read; here the host answers all three, as the
  CAD runtime does not hold the copies.
- **Left out:** the record of the current sitting (view, picks and dialogs) is not in the copy. `nuocad-mcp` on its own and
  apps that embed NuoCAD keep no copies ([TODOS.md](../../TODOS.md#p2--file-storage)).
- **Upstream since:** its recovery was read again on 2026-12-30 at `ca999a7d371d`. The web app's timing and lock are unchanged.
  Taken over: a copy that can't be deleted is tried again, so that a saved design is not offered (#42591). Not needed
  here: waiting for a quiet second before the offer (#41277), as Discard asks first and the window's focus is on Later;
  a batch that takes a discard back (#43682), as these commands run in no batch; and keeping commands from writing over the copy
  (#37486), as no command can write to the database.

---

## Part 3: Resolved owner decisions *(Decided 2026-12-21 — see D1–D7 above)*

All seven open questions below were resolved by Decisions **D1–D7** at the top of this document (and agent-parity items
not yet exposed through MCP — `project.screenshot.*`, `storage.list`/`storage.preview`, and `git.*` — are recorded in
`TODOS.md` with their rationale). The original options are kept below for historical context:

1. **Q1 — Unpacked directory naming convention for local saves.**
   - *Options:* (a) Plain directory containing `manifest.json` + `log.jsonl` (e.g., `servo-mount/manifest.json`), with `.nuocad/` suffix also recognized if the user names a folder `servo-mount.nuocad/`; (b) Always require `.nuocad/` bundle suffix (macOS package style).
   - *Recommendation:* **(a)** Plain directory (and recognize `*.nuocad/` too). A Git repo root is always a plain directory, and plain folders work cleanly on Windows, Linux, and macOS without Finder hiding their contents when debugging.

2. **Q2 — Foreign files in a shared directory (especially Git repo root).**
   - *Options:* (a) Directory and Git backends manage ONLY NuoCAD's project paths (`manifest.json`, `log.jsonl`, `preview.png`, `screenshots.jsonl`, `audio.jsonl`, `evidence.jsonl`, `assets/<sha256>.<ext>`, `sessions/s<digits>.jsonl`) and leave all other files (`.git/`, `README.md`, `LICENSE`, `*.stl`, sibling project dirs) untouched; (b) Slurp all non-`.git` files into `Project.files`.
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

The table and completion criteria below record the intended scope. For the built subset see the status above,
the API in section 2.1 (storage interfaces) and section 2.5 (agent access). Each slice lands with unit/integration tests, recorded session coverage where commands change, and passes `scripts/test.sh --all`.

| Slice | Scope | Effort | Depends on |
|---|---|---|---|
| **S1 — Project tree & screenshots/preview core** | Extract pure `src/project/tree.ts` (shared validation + `diffEntries`) from `src/project/container.ts`; add `src/project/screenshots.ts` (`screenshots.jsonl`, `preview.png`, auto vs pinned preview, bounds); add `readZipPreview()` fast path; render auto-preview with appearances (`src/view/headless.ts`); MCP commands `project.screenshot.*` + UI screenshot/preview actions; unit tests & session. | M | Owner approval of Q1–Q4 |
| **S2 — Storage abstraction & local directory backend** | Define `src/storage/types.ts` (`StorageBackend`, `ProjectLocator`, `StorageRegistry`); implement `ZipFileBackend` + `LocalDirectoryBackend` (Node/Electron FS with write-before-reference ordering, symlink confinement, diff-only asset writes, `readPreview`, `list`, sibling writes for `Also save as`); adapt `BrowserFileBackend` (add Chromium `showDirectoryPicker` directory open/save alongside `.nuocad` zip); wire `src/mcp/files.ts`, `scripts/project.ts`, and `src/ui/file.ts`; add Project Browser / Open dialog showing `preview.png` thumbnails. | M–L | S1 |
| **S3 — Local Git backend** | `LocalGitBackend` (Node / Electron / `nuocad-bridge`): detect repo root vs subdirectory, default `directory` (optional `zip`), stage only managed project paths, commit with message (auto-summary from new log intents), branch list/create, commit history + open past commit (or Watch Replay), push/pull via system `git` (optional `isomorphic-git` fallback); MCP handlers + UI Git bar/dialogs. | L | S2 |
| **S4 — GitHub backend (direct API)** | `GitHubBackend` via GitHub REST Git Data API (direct `fetch`, zero heavy SDK): atomic multi-file commits with blob-SHA deduplication, repo-root and subdirectory discovery, lazy `preview.png` loading in repo browser, optimistic concurrency (`force: false` + conflict UX), 50/100 MB blob guards, PAT auth in browser SPA + Device Flow in Electron/`nuocad-bridge` (+ GitHub App OAuth hook for future `server/`); update `site/privacy/index.html`. | L | S2 (and shares Git UI with S3) |
| **S5 — Dropbox backend** | `DropboxBackend` via direct HTTP API + OAuth 2.0 PKCE (`App folder` `/Apps/NuoCAD/`): works directly in static browser SPA and Electron; `upload_session/finish_batch` for directory saves + single upload for ZIP, `content_hash` deduplication, `rev` conflict detection, fast `preview.png` fetch in Open dialog; update `site/privacy/index.html`. | M | S2 |
| **S6 — Additional backends & OS thumbnails (as prioritized)** | Independent follow-up slices behind the same `StorageBackend` interface: **S6a** Browser OPFS workspace, and autosave (built 2026-12-30, 2.7); **S6b** WebDAV (Nextcloud/ownCloud/NAS for Electron & CORS servers); **S6c** Google Drive (`drive.file` + Google Picker, ZIP default); **S6d** OneDrive (Graph API + PKCE, ZIP default); **S6e** S3/R2 (`aws4fetch`, prefix directory or ZIP); **S6f** GitLab / Forgejo backends; **S6g** Electron OS thumbnail providers (`QLThumbnailProvider` macOS, `IThumbnailProvider` Windows, `.thumbnailer` Linux) and opt-in Git-safe folder icons. | S–M each | S2 (S6g waits on Electron edition) |

## Done when (core milestone: S1–S4)

- A design saves and opens cleanly as both a `.nuocad` zip and an unpacked local directory, with identical validation and round-trip fingerprints.
- Every saved design can carry multiple screenshots and a designated `preview.png` (auto-generated or user-pinned), displayed in Open/project-browser dialogs without loading full assets or replaying the log.
- A user (or agent via MCP) can save directly to a local Git repo or GitHub repository as atomic commits, either unpacked (default) or zipped, at the repo root or in a subdirectory of a multi-project repo.
- Adding a new cloud backend (starting with Dropbox in S5) implements only `StorageBackend` without touching `src/project/`, `src/ops/`, or the CAD runtime.
