// GitHub REST + Git Data API VersionedStorageBackend (docs/plans/2026-12-21-file-storage.md, Decisions D2, D3, D7).
//
// Works directly from both browser SPAs (`api.github.com` supports full CORS) and Electron / Node with zero SDK
// dependencies:
//   - List authenticated user's repositories (`listUserRepos`) + inspect any other user's public repo (`inspectRepo`)
//   - Repos with project data in root load directly; repos with projects in subdirectories return a selectable list
//     with lazy `preview.png` thumbnails
//   - Create a new repository (`createRepoAndSave`) into repo root or a subdirectory, committing default template files
//     (`README.md`, `.gitignore`, `.gitattributes`, `.nuocad-ignore`) atomically alongside the project
//   - Atomic multi-file commits via Git Data API (`git/blobs` -> `git/trees` -> `git/commits` -> `PATCH git/refs`)
//   - Local Git blob SHA-1 deduplication skips uploading unchanged assets
//   - Respects dotfiles, OS hidden files, default template ignore list, and `.nuocad-ignore`

import { readProject, readZipPreview, writeProject } from "../project/container.js";
import { createIgnoreMatcher, MAX_IGNORE_BYTES, NUOCAD_IGNORE_FILE } from "../project/ignore.js";
import {
  entriesToProject,
  entryDigests,
  folderUse,
  isManagedProjectPath,
  LOG_FILE,
  MANIFEST_FILE,
  MAX_ENTRIES,
  MAX_PART_BYTES,
  MAX_TOTAL_BYTES,
  planFolderSave,
  PREVIEW_FILE,
  PROJECT_EXTENSION,
  ProjectBoundsError,
  projectToEntries,
  withoutNewSessions,
  type Project,
} from "../project/tree.js";
import { errorText } from "../util/error.js";
import { gitBlobSha1 } from "../util/sha1.js";
import { base64ToBytes, bytesToBase64, safeFetch, throwHttpError, type FetchLike } from "./http.js";
import { defaultRepoTemplate } from "./templates.js";
import {
  StorageError,
  type CommitSummary,
  type LoadedProject,
  type ProjectLocator,
  type ProjectSummary,
  type SavedState,
  type SaveOptions,
  type StorageCapabilities,
  type VersionedStorageBackend,
} from "./types.js";

export const GITHUB_BACKEND_ID = "github";
const DEFAULT_API_BASE = "https://api.github.com";

function assertSafeSegment(val: string, label: string): void {
  if (!val || val === "." || val === ".." || val.includes("/") || val.includes("\\") || /[\0\r\n]/.test(val)) {
    throw new StorageError("BadFormat", `invalid GitHub ${label} ${JSON.stringify(val)}`);
  }
}

function encodeRefPath(ref: string): string {
  if (!ref || /[\0\r\n\\]/.test(ref)) {
    throw new StorageError("BadFormat", `invalid GitHub ref ${JSON.stringify(ref)}`);
  }
  const segs = ref.split("/");
  if (segs.some((s) => !s || s === "." || s === "..")) {
    throw new StorageError("BadFormat", `invalid GitHub ref ${JSON.stringify(ref)}`);
  }
  return segs.map(encodeURIComponent).join("/");
}

/** GitHub blob limits: warn at 50 MiB, refuse above 100 MiB (GitHub pre-receive hard cap). */
export const GITHUB_WARN_BLOB_BYTES = 50 * 1024 * 1024;
export const GITHUB_MAX_BLOB_BYTES = 100 * 1024 * 1024;

export interface GitHubAuth {
  /** Personal Access Token (fine-grained PAT) or OAuth/GitHub App access token. Omit for unauthenticated public reads. */
  readonly token?: string | null;
}

export interface GitHubBackendOptions {
  readonly getToken?: () => string | null | undefined | Promise<string | null | undefined>;
  readonly apiBase?: string;
  readonly fetch?: FetchLike;
}

interface GitHubRepoJson {
  readonly name: string;
  readonly full_name: string;
  readonly description: string | null;
  readonly private: boolean;
  readonly default_branch: string;
  readonly updated_at: string;
  readonly owner: { readonly login: string };
}

export interface GitHubLocatorParams {
  readonly owner: string;
  readonly repo: string;
  readonly branch: string;
  /** `""` for repo root, `"parts/servo-mount"` for unpacked subdir, or `"parts/servo-mount.nuocad"` for zip. */
  readonly subpath: string;
  /** Optional blob SHA of `preview.png` cached from `inspectRepo` for instant preview fetch. */
  readonly previewSha?: string;
}

export interface GitHubRepoSummary {
  readonly owner: string;
  readonly repo: string;
  readonly fullName: string;
  readonly description: string;
  readonly private: boolean;
  readonly defaultBranch: string;
  readonly updatedAt: string;
}

export interface GitHubRepoInspection {
  readonly owner: string;
  readonly repo: string;
  readonly branch: string;
  /** `"root"` when the repo root itself is a NuoCAD project (Load opens it directly); `"multi"` when projects live in
   *  subdirectories or `.nuocad` files (Load shows a directory/project selector); `"empty"` when none found. */
  readonly kind: "root" | "multi" | "empty";
  readonly projects: readonly ProjectSummary[];
}

export interface CreateGitHubRepoInput {
  readonly name: string;
  readonly description?: string;
  readonly private?: boolean;
  /** Optional GitHub organization login; omit to create under the authenticated user's account. */
  readonly org?: string;
  /** `""` for repo root or `"parts/my-part"` for a subdirectory (or `"my-part.nuocad"` for zip). */
  readonly subpath: string;
  /** `"directory"` (default) or `"zip"`. */
  readonly encoding?: "directory" | "zip";
  readonly commitMessage?: string;
  /** Whether to commit the default template (`README.md`, `.gitignore`, `.gitattributes`, `.nuocad-ignore`). Defaults to true. */
  readonly useDefaultTemplate?: boolean;
  readonly templateFiles?: ReadonlyMap<string, Uint8Array>;
  readonly includeSessions?: boolean;
}

/** Parses `"owner/repo"` or `"https://github.com/owner/repo(.git)?"` into `{ owner, repo }`, or null if invalid. */
export function parseGitHubRepoInput(raw: string): { readonly owner: string; readonly repo: string } | null {
  const s = raw.trim().replace(/\/+$/, "").replace(/\.git$/i, "");
  const urlMatch = /^https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)/i.exec(s);
  if (urlMatch) return { owner: urlMatch[1]!, repo: urlMatch[2]! };
  const shortMatch = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/.exec(s);
  if (shortMatch) return { owner: shortMatch[1]!, repo: shortMatch[2]! };
  return null;
}

/** Creates a `ProjectLocator` targeting a GitHub repository (root or subdirectory, unpacked or zip). */
export function githubLocator(params: GitHubLocatorParams, encoding: "directory" | "zip" = "directory", displayName?: string): ProjectLocator {
  const cleanSub = normalizeSubpath(params.subpath);
  const name =
    displayName ??
    (cleanSub ? cleanSub.split("/").at(-1)!.replace(/\.nuocad$/i, "") : params.repo) ??
    "Untitled";
  return {
    backend: GITHUB_BACKEND_ID,
    encoding,
    displayName: name || "Untitled",
    displayPath: `${params.owner}/${params.repo}${cleanSub ? `/${cleanSub}` : ""} (${params.branch})`,
    params: {
      owner: params.owner,
      repo: params.repo,
      branch: params.branch,
      subpath: cleanSub,
      ...(params.previewSha ? { previewSha: params.previewSha } : {}),
    },
  };
}

function normalizeSubpath(sub: string): string {
  return sub.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
}

function parseParams(locator: ProjectLocator): GitHubLocatorParams {
  const owner = locator.params["owner"];
  const repo = locator.params["repo"];
  const branch = locator.params["branch"];
  const subpath = locator.params["subpath"];
  const previewSha = locator.params["previewSha"];
  if (typeof owner !== "string" || !owner || typeof repo !== "string" || !repo) {
    throw new StorageError("BadFormat", "github locator requires owner and repo");
  }
  assertSafeSegment(owner, "owner");
  assertSafeSegment(repo, "repo");
  const clean = typeof subpath === "string" ? normalizeSubpath(subpath) : "";
  if (clean.split("/").some((s) => s === "..")) throw new StorageError("BadFormat", `invalid subpath ${JSON.stringify(subpath)}`);
  const resolvedBranch = typeof branch === "string" && branch ? branch : "main";
  encodeRefPath(resolvedBranch);
  return {
    owner,
    repo,
    branch: resolvedBranch,
    subpath: clean,
    ...(typeof previewSha === "string" && previewSha ? { previewSha } : {}),
  };
}

interface TreeItem {
  readonly path: string;
  readonly mode: string;
  readonly type: "blob" | "tree" | "commit";
  readonly sha: string;
  readonly size?: number;
}

export class GitHubBackend implements VersionedStorageBackend {
  readonly id = GITHUB_BACKEND_ID;
  readonly label = "GitHub";
  readonly capabilities: StorageCapabilities = {
    encodings: ["directory", "zip"],
    defaultEncoding: "directory",
    canList: true,
    canFastPreview: true,
    canWriteSiblings: false,
    canReadSiblings: false,
    versioned: true,
    canCreateRepo: true,
  };

  private readonly getToken: () => string | null | undefined | Promise<string | null | undefined>;
  private readonly apiBase: string;
  private readonly fetchFn: FetchLike;

  constructor(options: GitHubBackendOptions = {}) {
    this.getToken = options.getToken ?? (() => null);
    this.apiBase = (options.apiBase ?? DEFAULT_API_BASE).replace(/\/+$/, "");
    this.fetchFn = options.fetch ?? globalThis.fetch.bind(globalThis);
  }

  private async headers(requireAuth = false): Promise<Record<string, string>> {
    const token = await this.getToken();
    if (requireAuth && !token) throw new StorageError("Unauthorized", "GitHub authentication token is required for this action");
    return {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    };
  }

  private async requestJson<T>(pathStr: string, init: RequestInit = {}, requireAuth = false, signal?: AbortSignal): Promise<T> {
    const hdrs = await this.headers(requireAuth);
    const res = await safeFetch(this.fetchFn, `${this.apiBase}${pathStr}`, {
      ...init,
      headers: { ...hdrs, ...(init.headers as Record<string, string> | undefined) },
      signal,
    });
    if (!res.ok) await throwHttpError(res, `GitHub ${init.method ?? "GET"} ${pathStr}`);
    return (await res.json()) as T;
  }

  private repoApi(owner: string, repo: string): string {
    assertSafeSegment(owner, "owner");
    assertSafeSegment(repo, "repo");
    return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  }

  /** Lists repositories accessible to the authenticated GitHub user (Decision D3). */
  async listUserRepos(signal?: AbortSignal): Promise<readonly GitHubRepoSummary[]> {
    const raw = (await this.getToken())?.startsWith("ghu_")
      ? await this.installedRepos(signal)
      : await this.ownRepos(signal);
    return raw.map((r) => ({
      owner: r.owner.login,
      repo: r.name,
      fullName: r.full_name,
      description: r.description ?? "",
      private: r.private,
      defaultBranch: r.default_branch,
      updatedAt: r.updated_at,
    }));
  }

  /** The repositories a personal access token reaches. */
  private async ownRepos(signal?: AbortSignal): Promise<readonly GitHubRepoJson[]> {
    const out: GitHubRepoJson[] = [];
    for (let page = 1; ; page++) {
      const some = await this.requestJson<GitHubRepoJson[]>(`/user/repos?sort=updated&per_page=100&page=${page}&affiliation=owner,collaborator,organization_member`, {}, true, signal);
      out.push(...some);
      if (some.length < 100) return out;
    }
  }

  /** The repositories a GitHub App's user token (`ghu_`, a sign-in of signIn.ts) can write: those the App is installed
   *  on, in each account. `/user/repos` would name others too, whose saves GitHub refuses. An account that suspended the
   *  App, or won't let it list (an organization that wants its own sign-on first), doesn't hide the others'. */
  private async installedRepos(signal?: AbortSignal): Promise<readonly GitHubRepoJson[]> {
    const { installations } = await this.requestJson<{ installations: ReadonlyArray<{ id: number; suspended_at?: string | null }> }>("/user/installations?per_page=100", {}, true, signal);
    const repos: GitHubRepoJson[] = [];
    let denied: StorageError | null = null;
    for (const { id, suspended_at } of installations) {
      if (suspended_at) continue;
      for (let page = 1; ; page++) {
        let r: { total_count: number; repositories: readonly GitHubRepoJson[] };
        try {
          r = await this.requestJson<{ total_count: number; repositories: readonly GitHubRepoJson[] }>(`/user/installations/${id}/repositories?per_page=100&page=${page}`, {}, true, signal);
        } catch (e) {
          if (!(e instanceof StorageError) || (e.code !== "Forbidden" && e.code !== "NotFound")) throw e;
          denied = e;
          break;
        }
        repos.push(...r.repositories);
        if (r.repositories.length === 0 || page * 100 >= r.total_count) break;
      }
    }
    if (denied && repos.length === 0) throw denied;
    return repos.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  }

  /** Inspects any GitHub repository (authenticated user's or another user's public repo) and detects whether it holds a
   *  single project at root (`kind: "root"`) or projects in subdirectories / `.nuocad` files (`kind: "multi"`). */
  async inspectRepo(
    input: { readonly owner: string; readonly repo: string; readonly branch?: string | undefined },
    signal?: AbortSignal,
  ): Promise<GitHubRepoInspection> {
    const repoMeta = await this.requestJson<{ default_branch: string }>(
      this.repoApi(input.owner, input.repo),
      {},
      false,
      signal,
    );
    const branch = input.branch || repoMeta.default_branch || "main";
    let tree: { tree: TreeItem[]; truncated?: boolean };
    try {
      tree = await this.requestJson<{ tree: TreeItem[]; truncated?: boolean }>(
        `${this.repoApi(input.owner, input.repo)}/git/trees/${encodeRefPath(branch)}?recursive=1`,
        {},
        false,
        signal,
      );
    } catch (e) {
      if (e instanceof StorageError && (e.code === "NotFound" || e.code === "Conflict")) {
        return { owner: input.owner, repo: input.repo, branch, kind: "empty", projects: [] };
      }
      throw e;
    }
    if (tree.truncated) {
      throw new StorageError(
        "TooLarge",
        `${input.owner}/${input.repo} tree was truncated by GitHub (>100k entries); use a smaller repository or local Git`,
      );
    }

    const blobs = tree.tree.filter((t) => t.type === "blob");
    const blobSet = new Map(blobs.map((b) => [b.path, b]));

    // Check if the repo root itself is a NuoCAD project.
    if (blobSet.has(MANIFEST_FILE) && blobSet.has(LOG_FILE)) {
      const preview = blobSet.get(PREVIEW_FILE);
      const loc = githubLocator(
        { owner: input.owner, repo: input.repo, branch, subpath: "", ...(preview ? { previewSha: preview.sha } : {}) },
        "directory",
        input.repo,
      );
      return {
        owner: input.owner,
        repo: input.repo,
        branch,
        kind: "root",
        projects: [{ locator: loc, name: input.repo, encoding: "directory", hasPreview: Boolean(preview) }],
      };
    }

    const projects: ProjectSummary[] = [];
    const seenDirs = new Set<string>();

    for (const item of blobs) {
      const slash = item.path.lastIndexOf("/");
      const dir = slash >= 0 ? item.path.slice(0, slash) : "";
      const base = slash >= 0 ? item.path.slice(slash + 1) : item.path;
      if (base === MANIFEST_FILE && dir && !dir.split("/").some((s) => s.startsWith("."))) {
        if (!seenDirs.has(dir) && blobSet.has(`${dir}/${LOG_FILE}`)) {
          seenDirs.add(dir);
          const preview = blobSet.get(`${dir}/${PREVIEW_FILE}`);
          const loc = githubLocator(
            { owner: input.owner, repo: input.repo, branch, subpath: dir, ...(preview ? { previewSha: preview.sha } : {}) },
            "directory",
          );
          projects.push({ locator: loc, name: dir, encoding: "directory", hasPreview: Boolean(preview) });
        }
      } else if (base.toLowerCase().endsWith(PROJECT_EXTENSION) && !item.path.split("/").some((s) => s.startsWith("."))) {
        const loc = githubLocator({ owner: input.owner, repo: input.repo, branch, subpath: item.path }, "zip");
        projects.push({
          locator: loc,
          name: item.path,
          encoding: "zip",
          ...(item.size !== undefined ? { sizeBytes: item.size } : {}),
        });
      }
    }

    projects.sort((a, b) => a.name.localeCompare(b.name));
    if (projects.length === 1 && projects[0]!.encoding === "zip" && !projects[0]!.name.includes("/")) {
      return { owner: input.owner, repo: input.repo, branch, kind: "root", projects };
    }
    return { owner: input.owner, repo: input.repo, branch, kind: projects.length ? "multi" : "empty", projects };
  }

  /** Lists projects in a GitHub repository (`scope: { owner, repo, branch? }`). */
  async list(scope?: Readonly<Record<string, unknown>>, signal?: AbortSignal): Promise<readonly ProjectSummary[]> {
    const owner = scope?.["owner"];
    const repo = scope?.["repo"];
    const branch = typeof scope?.["branch"] === "string" ? scope["branch"] : undefined;
    if (typeof owner !== "string" || typeof repo !== "string") {
      throw new StorageError("BadFormat", "github list requires scope.owner and scope.repo");
    }
    const inspected = await this.inspectRepo({ owner, repo, branch }, signal);
    return inspected.projects;
  }

  /** Creates a new GitHub repository, commits default template files (`README.md`, `.gitignore`, `.gitattributes`,
   *  `.nuocad-ignore`) and `project` (in root or `subpath`), and returns the saved state & locator (Decision D3). */
  async createRepoAndSave(input: CreateGitHubRepoInput, project: Project, signal?: AbortSignal): Promise<SavedState> {
    // Validate subpath, encoding, project bounds, and GitHub's 100 MiB blob cap BEFORE creating the repo so invalid
    // inputs never leave behind an orphaned empty GitHub repository.
    const encoding = input.encoding ?? "directory";
    const cleanSub = normalizeSubpath(input.subpath);
    if (cleanSub.split("/").some((s) => s === "..")) {
      throw new StorageError("BadFormat", `invalid subpath ${JSON.stringify(input.subpath)}`);
    }
    if (encoding === "zip" && !cleanSub) {
      throw new StorageError("BadFormat", "zip project on GitHub requires a filename in subpath (e.g. part.nuocad)");
    }
    try {
      if (encoding === "zip") {
        const bytes = writeProject(project, undefined, { includeSessions: input.includeSessions ?? false });
        if (bytes.length > GITHUB_MAX_BLOB_BYTES) {
          throw new StorageError("TooLarge", `${cleanSub} exceeds GitHub's 100 MiB file limit`);
        }
      } else {
        const entries = projectToEntries(project, undefined, { includeSessions: input.includeSessions ?? false, maxPngCompression: true });
        for (const [rel, bytes] of entries) {
          if (bytes.length > GITHUB_MAX_BLOB_BYTES) {
            throw new StorageError("TooLarge", `${rel} exceeds GitHub's 100 MiB file limit`);
          }
        }
      }
    } catch (e) {
      if (e instanceof StorageError) throw e;
      if (e instanceof ProjectBoundsError) throw new StorageError("TooLarge", e.message, { cause: e });
      throw e;
    }

    const endpoint = input.org ? `/orgs/${encodeURIComponent(input.org)}/repos` : "/user/repos";
    const created = await this.requestJson<{
      name: string;
      owner: { login: string };
      default_branch: string;
    }>(
      endpoint,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: input.name,
          description: input.description ?? "",
          private: input.private ?? false,
          auto_init: true, // initializes default branch so Git Data API has a base commit/ref immediately
        }),
      },
      true,
      signal,
    );

    const locator = githubLocator(
      {
        owner: created.owner.login,
        repo: created.name,
        branch: created.default_branch || "main",
        subpath: cleanSub,
      },
      encoding,
      input.name,
    );

    const templateFiles =
      input.useDefaultTemplate === false
        ? input.templateFiles
        : defaultRepoTemplate({
            name: input.name,
            description: input.description,
            subpath: cleanSub,
            encoding,
            hasPreview: project.files.has(PREVIEW_FILE),
            customFiles: input.templateFiles,
          });

    // GitHub's `auto_init: true` initializes the default branch asynchronously; retry briefly if ref isn't ready yet.
    const saveOpts: SaveOptions = {
      ...(templateFiles && templateFiles.size > 0 ? { templateFiles } : {}),
      includeSessions: input.includeSessions ?? false,
      commitMessage: input.commitMessage ?? `Initial commit: ${input.name}`,
    };
    let lastErr: unknown;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        return await this.save(locator, project, saveOpts, signal);
      } catch (e) {
        lastErr = e;
        if (e instanceof StorageError && (e.code === "NotFound" || e.code === "Conflict") && attempt < 3) {
          await new Promise((r) => setTimeout(r, 300 * (attempt + 1)));
          continue;
        }
        break;
      }
    }
    // Not a conflict to the caller: the repository is there now, and creating it again would only fail.
    const code = lastErr instanceof StorageError && lastErr.code !== "Conflict" ? lastErr.code : "IO";
    throw new StorageError(code, `${created.owner.login}/${created.name} was created, but the design could not be saved in it (${errorText(lastErr)}). Choose it under Existing repository to try again`, { cause: lastErr });
  }

  async load(locator: ProjectLocator, signal?: AbortSignal): Promise<LoadedProject> {
    const p = parseParams(locator);
    const refData = await this.requestJson<{ object: { sha: string } }>(
      `/repos/${encodeURIComponent(p.owner)}/${encodeURIComponent(p.repo)}/git/ref/heads/${encodeRefPath(p.branch)}`,
      {},
      false,
      signal,
    );
    const loaded = await this.loadAt(locator, refData.object.sha, signal);
    return { ...loaded, readOnly: false };
  }

  async loadAt(locator: ProjectLocator, ref: string, signal?: AbortSignal): Promise<LoadedProject> {
    const p = parseParams(locator);
    assertSafeSegment(ref, "commit ref");
    const commit = await this.requestJson<{ sha: string; tree: { sha: string } }>(
      `/repos/${encodeURIComponent(p.owner)}/${encodeURIComponent(p.repo)}/git/commits/${encodeURIComponent(ref)}`,
      {},
      false,
      signal,
    );
    const tree = await this.requestJson<{ tree: TreeItem[]; truncated?: boolean }>(
      `/repos/${encodeURIComponent(p.owner)}/${encodeURIComponent(p.repo)}/git/trees/${encodeURIComponent(commit.tree.sha)}?recursive=1`,
      {},
      false,
      signal,
    );
    if (tree.truncated) {
      throw new StorageError(
        "TooLarge",
        `${p.owner}/${p.repo} tree was truncated by GitHub (>100k entries); clone locally instead`,
      );
    }
    const blobs = tree.tree.filter((t) => t.type === "blob");

    if (locator.encoding === "zip") {
      const target = blobs.find((b) => b.path === p.subpath);
      if (!target) throw new StorageError("NotFound", `${p.owner}/${p.repo}/${p.subpath} not found at ${ref}`);
      const bytes = await this.fetchBlob(p.owner, p.repo, target.sha, signal);
      const read = readProject(bytes);
      if (!read.ok) throw new StorageError("BadFormat", `${p.subpath}: ${read.error.code}: ${read.error.what}`);
      return {
        project: read.project,
        locator,
        revisionToken: commit.sha,
        entryDigests: entryDigests(projectToEntries(read.project)),
        readOnly: true,
      };
    }

    const prefix = p.subpath ? `${p.subpath}/` : "";
    const scoped: { readonly rel: string; readonly item: TreeItem }[] = [];
    let ignoreBlob: TreeItem | undefined;
    let rootIgnoreBlob: TreeItem | undefined;

    for (const b of blobs) {
      if (b.path === NUOCAD_IGNORE_FILE) rootIgnoreBlob = b;
      if (prefix) {
        if (!b.path.startsWith(prefix)) continue;
        const rel = b.path.slice(prefix.length);
        if (rel === NUOCAD_IGNORE_FILE) {
          ignoreBlob = b;
          continue;
        }
        scoped.push({ rel, item: b });
      } else {
        if (b.path === NUOCAD_IGNORE_FILE) {
          ignoreBlob = b;
          continue;
        }
        scoped.push({ rel: b.path, item: b });
      }
    }

    let ignoreFileText: string | null = null;
    const chosenIgnore = ignoreBlob ?? rootIgnoreBlob;
    if (chosenIgnore && (chosenIgnore.size ?? 0) <= MAX_IGNORE_BYTES) {
      const rawIgnore = await this.fetchBlob(p.owner, p.repo, chosenIgnore.sha, signal);
      if (rawIgnore.length <= MAX_IGNORE_BYTES) ignoreFileText = new TextDecoder().decode(rawIgnore);
    }
    const matcher = createIgnoreMatcher({ ignoreFileText });

    const toFetch = scoped.filter(({ rel }) => !matcher.ignores(rel, false));
    if (toFetch.length > MAX_ENTRIES) throw new StorageError("TooLarge", `project has ${toFetch.length} entries, more than ${MAX_ENTRIES}`);
    let estTotal = 0;
    for (const { rel, item } of toFetch) {
      if ((item.size ?? 0) > MAX_PART_BYTES) throw new StorageError("TooLarge", `${rel} exceeds ${MAX_PART_BYTES} bytes`);
      estTotal += item.size ?? 0;
      if (estTotal > MAX_TOTAL_BYTES) throw new StorageError("TooLarge", `project exceeds ${MAX_TOTAL_BYTES} bytes in total`);
    }

    const entries = new Map<string, Uint8Array>();
    // Fetch blobs with bounded concurrency (8 at a time).
    await mapLimit(toFetch, 8, async ({ rel, item }) => {
      const bytes = await this.fetchBlob(p.owner, p.repo, item.sha, signal);
      entries.set(rel, bytes);
    });

    const read = entriesToProject(entries);
    if (!read.ok) throw new StorageError("BadFormat", `${p.owner}/${p.repo}${prefix ? `/${p.subpath}` : ""}: ${read.error.code}: ${read.error.what}`);
    return {
      project: read.project,
      locator,
      revisionToken: commit.sha,
      entryDigests: entryDigests(entries),
      readOnly: true,
    };
  }

  /** Fast path: fetches ONLY `preview.png` blob (no log or asset downloads). */
  async readPreview(locator: ProjectLocator, signal?: AbortSignal): Promise<Uint8Array | null> {
    const p = parseParams(locator);
    try {
      if (p.previewSha) {
        return await this.fetchBlob(p.owner, p.repo, p.previewSha, signal);
      }
      if (locator.encoding === "zip") {
        // For a ZIP stored on GitHub, read the zip blob only when explicitly requested.
        const tree = await this.requestJson<{ tree: TreeItem[] }>(
          `/repos/${encodeURIComponent(p.owner)}/${encodeURIComponent(p.repo)}/git/trees/${encodeRefPath(p.branch)}?recursive=1`,
          {},
          false,
          signal,
        );
        const zipBlob = tree.tree.find((t) => t.type === "blob" && t.path === p.subpath);
        if (!zipBlob || (zipBlob.size ?? 0) > MAX_PART_BYTES) return null;
        return readZipPreview(await this.fetchBlob(p.owner, p.repo, zipBlob.sha, signal));
      }
      const previewPath = p.subpath ? `${p.subpath}/${PREVIEW_FILE}` : PREVIEW_FILE;
      const meta = await this.requestJson<{ sha?: string; content?: string; encoding?: string }>(
        `/repos/${encodeURIComponent(p.owner)}/${encodeURIComponent(p.repo)}/contents/${previewPath.split("/").map(encodeURIComponent).join("/")}?ref=${encodeURIComponent(p.branch)}`,
        {},
        false,
        signal,
      );
      if (meta.content && meta.encoding === "base64") return base64ToBytes(meta.content);
      if (meta.sha) return await this.fetchBlob(p.owner, p.repo, meta.sha, signal);
      return null;
    } catch {
      return null;
    }
  }

  async save(locator: ProjectLocator, project: Project, options?: SaveOptions, signal?: AbortSignal): Promise<SavedState> {
    const p = parseParams(locator);
    const includeSessions = options?.includeSessions ?? false; // Decision D7
    const warnings: string[] = [];

    // 1. Resolve current branch head commit & its tree.
    const refData = await this.requestJson<{ object: { sha: string } }>(
      `/repos/${encodeURIComponent(p.owner)}/${encodeURIComponent(p.repo)}/git/ref/heads/${encodeRefPath(p.branch)}`,
      {},
      true,
      signal,
    );
    const headCommitSha = refData.object.sha;
    if (!options?.force && options?.previous?.revisionToken && options.previous.revisionToken !== headCommitSha) {
      throw new StorageError(
        "Conflict",
        `branch ${p.branch} moved from ${options.previous.revisionToken.slice(0, 7)} to ${headCommitSha.slice(0, 7)}`,
        { remoteRevision: headCommitSha },
      );
    }

    const headCommit = await this.requestJson<{ tree: { sha: string } }>(
      `/repos/${encodeURIComponent(p.owner)}/${encodeURIComponent(p.repo)}/git/commits/${encodeURIComponent(headCommitSha)}`,
      {},
      true,
      signal,
    );
    const baseTreeSha = headCommit.tree.sha;
    const baseTree = await this.requestJson<{ tree: TreeItem[]; truncated?: boolean }>(
      `/repos/${encodeURIComponent(p.owner)}/${encodeURIComponent(p.repo)}/git/trees/${encodeURIComponent(baseTreeSha)}?recursive=1`,
      {},
      true,
      signal,
    );
    if (baseTree.truncated) {
      throw new StorageError(
        "TooLarge",
        `${p.owner}/${p.repo} tree was truncated by GitHub (>100k entries); refusing partial save`,
      );
    }
    const existingBlobs = new Map(baseTree.tree.filter((t) => t.type === "blob").map((b) => [b.path, b.sha]));

    // Without an earlier load or save of this design there, what is there is another's.
    const at = `${p.owner}/${p.repo}${p.subpath ? `/${p.subpath}` : ""} (${p.branch})`;
    if (!options?.force && !options?.previous) {
      const taken = locator.encoding === "zip" ? existingBlobs.has(p.subpath) : [MANIFEST_FILE, LOG_FILE].every((f) => existingBlobs.has(`${p.subpath ? `${p.subpath}/` : ""}${f}`));
      if (taken) throw new StorageError("Conflict", `There is already a design at ${at}`);
    }

    // 2. Build the map of repo-relative files to commit.
    const desired = new Map<string, Uint8Array>();
    const prefix = p.subpath ? `${p.subpath}/` : "";
    let digests: ReadonlyMap<string, string>;
    let removed: readonly string[] = [];

    if (locator.encoding === "zip") {
      if (!p.subpath) throw new StorageError("BadFormat", "zip project on GitHub requires a filename in subpath (e.g. part.nuocad)");
      const whole = includeSessions ? project : withoutNewSessions(project, options?.previous?.entryDigests);
      let bytes: Uint8Array;
      try {
        bytes = writeProject(whole);
      } catch (e) {
        if (e instanceof ProjectBoundsError) throw new StorageError("TooLarge", e.message, { cause: e });
        throw e;
      }
      desired.set(p.subpath, bytes);
      digests = entryDigests(projectToEntries(whole));
    } else {
      let entries: Map<string, Uint8Array>;
      try {
        entries = projectToEntries(project, undefined, { includeSessions, maxPngCompression: true });
      } catch (e) {
        if (e instanceof ProjectBoundsError) throw new StorageError("TooLarge", e.message, { cause: e });
        throw e;
      }
      const there = new Map([...existingBlobs.keys()].filter((f) => f.startsWith(prefix)).map((f) => [f.slice(prefix.length), null]));
      const readBlob = async (path: string): Promise<Uint8Array | null> => {
        const sha = existingBlobs.get(path);
        return sha ? this.fetchBlob(p.owner, p.repo, sha, signal) : null;
      };
      const use = folderUse(there.keys(), await readBlob(`${prefix}${MANIFEST_FILE}`));
      if (use === "foreign" && !options?.force) throw new StorageError("Conflict", `${at} is no NuoCAD project, but holds files a project's would overwrite (such as ${MANIFEST_FILE})`);
      const ignore = (await readBlob(`${prefix}${NUOCAD_IGNORE_FILE}`)) ?? (await readBlob(NUOCAD_IGNORE_FILE));
      const matcher = createIgnoreMatcher({ ignoreFileText: ignore && ignore.length <= MAX_IGNORE_BYTES ? new TextDecoder().decode(ignore) : null });
      const plan = planFolderSave({ entries, there, project: use === "project", ignores: (rel) => matcher.ignores(rel), previous: options?.previous?.entryDigests, force: options?.force, includeSessions });
      // All of the project's own: GitHub is compared with blob by blob below.
      for (const rel of new Set([...plan.write, ...[...entries.keys()].filter(isManagedProjectPath)])) desired.set(`${prefix}${rel}`, entries.get(rel)!);
      removed = plan.remove.map((rel) => `${prefix}${rel}`);
      digests = plan.digests;
    }

    if (options?.templateFiles) {
      for (const [rel, bytes] of options.templateFiles) desired.set(rel, bytes);
    }
    if (options?.alsoExports?.length) {
      const exportPrefix =
        locator.encoding === "zip"
          ? p.subpath.includes("/")
            ? `${p.subpath.slice(0, p.subpath.lastIndexOf("/"))}/`
            : ""
          : prefix;
      for (const exp of options.alsoExports) desired.set(`${exportPrefix}${exp.name}`, exp.bytes);
    }

    // 3. Enforce GitHub blob size limits & compute Git blob SHA-1 to skip uploading identical files.
    const uploads: { readonly repoPath: string; readonly bytes: Uint8Array }[] = [];
    const treeEntries: Array<{ path: string; mode: "100644"; type: "blob"; sha: string | null }> = [];

    for (const [repoPath, bytes] of desired) {
      if (bytes.length > GITHUB_MAX_BLOB_BYTES) {
        throw new StorageError(
          "TooLarge",
          `${repoPath} is ${bytes.length} bytes, exceeding GitHub's 100 MiB file limit (use local Git with LFS or local/cloud storage)`,
        );
      }
      if (bytes.length > GITHUB_WARN_BLOB_BYTES) {
        warnings.push(`${repoPath} is ${Math.round(bytes.length / (1024 * 1024))} MiB (GitHub warns above 50 MiB)`);
      }
      const localSha = gitBlobSha1(bytes);
      if (existingBlobs.get(repoPath) === localSha) continue; // Identical blob already on GitHub!
      uploads.push({ repoPath, bytes });
    }

    for (const path of removed) if (!desired.has(path)) treeEntries.push({ path, mode: "100644", type: "blob", sha: null });

    if (uploads.length === 0 && treeEntries.length === 0) {
      return { locator, revisionToken: headCommitSha, commitSha: headCommitSha, entryDigests: digests, ...(warnings.length ? { warnings } : {}) };
    }

    // 4. Create blobs for changed/added files (bounded concurrency).
    await mapLimit(uploads, 6, async ({ repoPath, bytes }) => {
      const created = await this.requestJson<{ sha: string }>(
        `/repos/${encodeURIComponent(p.owner)}/${encodeURIComponent(p.repo)}/git/blobs`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ content: bytesToBase64(bytes), encoding: "base64" }),
        },
        true,
        signal,
      );
      treeEntries.push({ path: repoPath, mode: "100644", type: "blob", sha: created.sha });
    });

    // 5. Create new tree, commit, and atomically advance the branch ref. Never forced, also not to overwrite: the commit
    // follows the head read above, so a push made since would be lost.
    const newTree = await this.requestJson<{ sha: string }>(
      `/repos/${encodeURIComponent(p.owner)}/${encodeURIComponent(p.repo)}/git/trees`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ base_tree: baseTreeSha, tree: treeEntries }),
      },
      true,
      signal,
    );

    const newCommit = await this.requestJson<{ sha: string }>(
      `/repos/${encodeURIComponent(p.owner)}/${encodeURIComponent(p.repo)}/git/commits`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: options?.commitMessage?.trim() || `Save ${locator.displayName}`,
          tree: newTree.sha,
          parents: [headCommitSha],
        }),
      },
      true,
      signal,
    );

    await this.requestJson<{ object: { sha: string } }>(
      `/repos/${encodeURIComponent(p.owner)}/${encodeURIComponent(p.repo)}/git/refs/heads/${encodeRefPath(p.branch)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sha: newCommit.sha, force: false }),
      },
      true,
      signal,
    );

    const previewBlob = desired.get(`${prefix}${PREVIEW_FILE}`);
    const nextLocator: ProjectLocator = previewBlob
      ? { ...locator, params: { ...locator.params, previewSha: gitBlobSha1(previewBlob) } }
      : locator;

    return {
      locator: nextLocator,
      revisionToken: newCommit.sha,
      commitSha: newCommit.sha,
      entryDigests: digests,
      ...(warnings.length ? { warnings } : {}),
    };
  }

  async listBranches(scope: Readonly<Record<string, unknown>>, signal?: AbortSignal): Promise<readonly string[]> {
    const owner = scope["owner"];
    const repo = scope["repo"];
    if (typeof owner !== "string" || typeof repo !== "string") throw new StorageError("BadFormat", "listBranches requires owner and repo");
    assertSafeSegment(owner, "owner");
    assertSafeSegment(repo, "repo");
    const raw = await this.requestJson<Array<{ name: string }>>(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/branches?per_page=100`,
      {},
      false,
      signal,
    );
    return raw.map((b) => b.name);
  }

  async createBranch(scope: Readonly<Record<string, unknown>>, name: string, fromRef: string, signal?: AbortSignal): Promise<void> {
    const owner = scope["owner"];
    const repo = scope["repo"];
    if (typeof owner !== "string" || typeof repo !== "string") throw new StorageError("BadFormat", "createBranch requires owner and repo");
    assertSafeSegment(owner, "owner");
    assertSafeSegment(repo, "repo");
    encodeRefPath(name);
    const base = await this.requestJson<{ object: { sha: string } }>(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/ref/heads/${encodeRefPath(fromRef)}`,
      {},
      true,
      signal,
    );
    await this.requestJson(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/refs`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ref: `refs/heads/${name}`, sha: base.object.sha }),
      },
      true,
      signal,
    );
  }

  async history(locator: ProjectLocator, limit = 50, signal?: AbortSignal): Promise<readonly CommitSummary[]> {
    const p = parseParams(locator);
    const qs = new URLSearchParams({ sha: p.branch, per_page: String(Math.max(1, Math.min(limit, 100))) });
    if (p.subpath) qs.set("path", p.subpath);
    const raw = await this.requestJson<
      Array<{ sha: string; commit: { message: string; author: { name?: string; date?: string } } }>
    >(`/repos/${encodeURIComponent(p.owner)}/${encodeURIComponent(p.repo)}/commits?${qs.toString()}`, {}, false, signal);
    return raw.map((c) => ({
      sha: c.sha,
      message: c.commit.message,
      author: c.commit.author.name ?? "",
      at: c.commit.author.date ?? "",
    }));
  }

  private async fetchBlob(owner: string, repo: string, sha: string, signal?: AbortSignal): Promise<Uint8Array> {
    const blob = await this.requestJson<{ content: string; encoding: string }>(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/blobs/${encodeURIComponent(sha)}`,
      {},
      false,
      signal,
    );
    if (blob.encoding !== "base64") throw new StorageError("BadFormat", `unexpected GitHub blob encoding ${JSON.stringify(blob.encoding)}`);
    return base64ToBytes(blob.content);
  }
}

async function mapLimit<T>(items: readonly T[], concurrency: number, fn: (item: T) => Promise<void>): Promise<void> {
  let i = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      await fn(items[idx]!);
    }
  });
  await Promise.all(workers);
}
