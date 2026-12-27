// Microsoft OneDrive (Graph API) StorageBackend (docs/plans/2026-12-21-file-storage.md, Decision D4).
//
// Uses Microsoft Graph's CORS-enabled REST API (`graph.microsoft.com/v1.0`) with OAuth 2.0 PKCE (`Files.ReadWrite.AppFolder`
// or `Files.ReadWrite`), storing projects as `.nuocad` ZIP files with ETag (`If-Match`) optimistic concurrency and
// resumable upload sessions for files > 4 MiB. Zero SDK dependencies.

import { readProject, readZipPreview, writeProject } from "../project/container.js";
import { entryDigests, MAX_PART_BYTES, PROJECT_EXTENSION, ProjectBoundsError, projectToEntries, type Project } from "../project/tree.js";
import { safeFetch, throwHttpError, type FetchLike } from "./http.js";
import {
  StorageError,
  type LoadedProject,
  type ProjectLocator,
  type ProjectSummary,
  type SavedState,
  type SaveOptions,
  type StorageBackend,
  type StorageCapabilities,
} from "./types.js";

export const ONEDRIVE_BACKEND_ID = "onedrive";
const SIMPLE_PUT_MAX = 4 * 1024 * 1024;
const CHUNK_SIZE = 327680 * 16; // 5 MiB (must be a multiple of 320 KiB per Graph API docs)

export interface OneDriveBackendOptions {
  readonly getToken: () => string | null | undefined | Promise<string | null | undefined>;
  /** `"approot"` (default, dedicated `/Apps/NuoCAD`) or `"root"` (user's entire OneDrive). */
  readonly rootKind?: "approot" | "root";
  readonly apiBase?: string;
  readonly fetch?: FetchLike;
}

/** Creates a `ProjectLocator` for a `.nuocad` zip file in OneDrive. */
export function onedriveLocator(pathOrName: string, itemId?: string): ProjectLocator {
  const clean = pathOrName.replace(/^\/+/, "");
  const withExt = clean.toLowerCase().endsWith(PROJECT_EXTENSION) ? clean : `${clean}${PROJECT_EXTENSION}`;
  const base = withExt.split("/").at(-1)!.slice(0, -PROJECT_EXTENSION.length);
  return {
    backend: ONEDRIVE_BACKEND_ID,
    encoding: "zip",
    displayName: base || "Untitled",
    displayPath: `OneDrive/${withExt}`,
    params: { path: withExt, ...(itemId ? { itemId } : {}) },
  };
}

export class OneDriveBackend implements StorageBackend {
  readonly id = ONEDRIVE_BACKEND_ID;
  readonly label = "OneDrive";
  readonly capabilities: StorageCapabilities = {
    encodings: ["zip"],
    defaultEncoding: "zip",
    canList: true,
    canFastPreview: false,
    canWriteSiblings: false,
    canReadSiblings: false,
    versioned: false,
  };

  private readonly getToken: () => string | null | undefined | Promise<string | null | undefined>;
  private readonly rootSegment: string;
  private readonly apiBase: string;
  private readonly fetchFn: FetchLike;

  constructor(options: OneDriveBackendOptions) {
    this.getToken = options.getToken;
    this.rootSegment = options.rootKind === "root" ? "/me/drive/root" : "/me/drive/special/approot";
    this.apiBase = (options.apiBase ?? "https://graph.microsoft.com/v1.0").replace(/\/+$/, "");
    this.fetchFn = options.fetch ?? globalThis.fetch.bind(globalThis);
  }

  private async token(): Promise<string> {
    const t = await this.getToken();
    if (!t) throw new StorageError("Unauthorized", "OneDrive access token is required");
    return t;
  }

  private itemUrl(locator: ProjectLocator): string {
    const itemId = locator.params["itemId"];
    if (typeof itemId === "string" && itemId) return `${this.apiBase}/me/drive/items/${encodeURIComponent(itemId)}`;
    const p = locator.params["path"];
    if (typeof p !== "string" || !p) throw new StorageError("BadFormat", "OneDrive locator requires path or itemId");
    const clean = p.replace(/^\/+|\/+$/g, "");
    if (!clean || clean.split("/").some((s) => s === ".." || s === ".")) {
      throw new StorageError("BadFormat", `invalid OneDrive path ${JSON.stringify(p)}`);
    }
    const encoded = clean.split("/").map(encodeURIComponent).join("/");
    return `${this.apiBase}${this.rootSegment}:/${encoded}:`;
  }

  async list(scope?: Readonly<Record<string, unknown>>, signal?: AbortSignal): Promise<readonly ProjectSummary[]> {
    const tok = await this.token();
    const folder = typeof scope?.["path"] === "string" ? scope["path"].replace(/^\/+|\/+$/g, "") : "";
    if (folder && folder.split("/").some((s) => s === ".." || s === ".")) {
      throw new StorageError("BadFormat", `invalid OneDrive folder ${JSON.stringify(folder)}`);
    }
    const out: ProjectSummary[] = [];
    // The app's own folder is looked through with the folders in it, as a design may be saved in one; the whole drive,
    // which another scope reaches, one folder at a time.
    const deep = !folder && this.rootSegment.endsWith("/approot");
    const todo = [folder];
    for (let at = todo.shift(); at !== undefined; at = todo.shift()) {
      let url: string | undefined = at
        ? `${this.apiBase}${this.rootSegment}:/${at.split("/").map(encodeURIComponent).join("/")}:/children`
        : `${this.apiBase}${this.rootSegment}/children`;
      while (url) {
        const res = await safeFetch(this.fetchFn, url, { headers: { Authorization: `Bearer ${tok}` }, signal });
        if (!res.ok) await throwHttpError(res, "OneDrive list children");
        const data = (await res.json()) as {
          value: Array<{ id: string; name: string; file?: unknown; folder?: unknown; size?: number; lastModifiedDateTime?: string }>;
          "@odata.nextLink"?: string;
        };
        for (const item of data.value) {
          const rel = at ? `${at}/${item.name}` : item.name;
          if (item.folder && deep) todo.push(rel);
          if (!item.file || !item.name.toLowerCase().endsWith(PROJECT_EXTENSION)) continue;
          out.push({
            locator: onedriveLocator(rel, item.id),
            name: (deep ? rel : item.name).slice(0, -PROJECT_EXTENSION.length),
            encoding: "zip",
            modifiedAt: item.lastModifiedDateTime,
            sizeBytes: item.size,
          });
        }
        url = data["@odata.nextLink"];
      }
    }
    return out
      .sort((a, b) => (b.modifiedAt ?? "").localeCompare(a.modifiedAt ?? "") || a.name.localeCompare(b.name));
  }

  async load(locator: ProjectLocator, signal?: AbortSignal): Promise<LoadedProject> {
    const tok = await this.token();
    const metaRes = await safeFetch(this.fetchFn, this.itemUrl(locator), {
      headers: { Authorization: `Bearer ${tok}` },
      signal,
    });
    if (!metaRes.ok) await throwHttpError(metaRes, `OneDrive metadata ${locator.displayPath}`);
    const meta = (await metaRes.json()) as {
      id: string;
      name: string;
      eTag?: string;
      size?: number;
      "@microsoft.graph.downloadUrl"?: string;
    };
    if (meta.size && meta.size > MAX_PART_BYTES) throw new StorageError("TooLarge", `${meta.name} exceeds ${MAX_PART_BYTES} bytes`);

    const downloadUrl = meta["@microsoft.graph.downloadUrl"] ?? `${this.apiBase}/me/drive/items/${encodeURIComponent(meta.id)}/content`;
    const downloadHeaders: Record<string, string> = meta["@microsoft.graph.downloadUrl"] ? {} : { Authorization: `Bearer ${tok}` };
    const dlRes = await safeFetch(this.fetchFn, downloadUrl, { headers: downloadHeaders, signal });
    if (!dlRes.ok) await throwHttpError(dlRes, `OneDrive download ${meta.name}`);
    const bytes = new Uint8Array(await dlRes.arrayBuffer());
    const read = readProject(bytes);
    if (!read.ok) throw new StorageError("BadFormat", `${meta.name}: ${read.error.code}: ${read.error.what}`);
    return {
      project: read.project,
      locator: onedriveLocator(typeof locator.params["path"] === "string" ? locator.params["path"] : meta.name, meta.id),
      revisionToken: meta.eTag,
      entryDigests: entryDigests(projectToEntries(read.project)),
    };
  }

  async save(locator: ProjectLocator, project: Project, options?: SaveOptions, signal?: AbortSignal): Promise<SavedState> {
    const tok = await this.token();
    let bytes: Uint8Array;
    try {
      bytes = writeProject(project, undefined, { includeSessions: options?.includeSessions });
    } catch (e) {
      if (e instanceof ProjectBoundsError) throw new StorageError("TooLarge", e.message, { cause: e });
      throw e;
    }

    const base = this.itemUrl(locator);
    // Without a revision to replace, or the file's id, a file of that name is another design: Graph answers 409 then.
    const onlyNew = !options?.force && !options?.previous?.revisionToken && !locator.params["itemId"];
    let saved: { id: string; name: string; eTag?: string };

    if (bytes.length <= SIMPLE_PUT_MAX) {
      const headers: Record<string, string> = {
        Authorization: `Bearer ${tok}`,
        "Content-Type": "application/zip",
      };
      if (!options?.force && options?.previous?.revisionToken) headers["If-Match"] = options.previous.revisionToken;
      const res = await safeFetch(this.fetchFn, `${base}/content${onlyNew ? "?@microsoft.graph.conflictBehavior=fail" : ""}`, {
        method: "PUT",
        headers,
        body: bytes as BodyInit,
        signal,
      });
      if (!res.ok) await throwHttpError(res, `OneDrive upload ${locator.displayPath}`);
      saved = (await res.json()) as { id: string; name: string; eTag?: string };
    } else {
      if (!options?.force && options?.previous?.revisionToken) {
        const checkRes = await safeFetch(this.fetchFn, base, { headers: { Authorization: `Bearer ${tok}` }, signal });
        if (checkRes.ok) {
          const cur = (await checkRes.json()) as { eTag?: string };
          if (cur.eTag && cur.eTag !== options.previous.revisionToken) {
            throw new StorageError("Conflict", `${locator.displayPath} changed in OneDrive since it was loaded`, { remoteRevision: cur.eTag });
          }
        } else if (checkRes.status !== 404) {
          await throwHttpError(checkRes, `OneDrive metadata ${locator.displayPath}`);
        }
      }
      const sessRes = await safeFetch(this.fetchFn, `${base}/createUploadSession`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${tok}`,
          "Content-Type": "application/json",
          // Changed since it was compared above: Graph answers 412, a conflict.
          ...(!options?.force && options?.previous?.revisionToken ? { "If-Match": options.previous.revisionToken } : {}),
        },
        body: JSON.stringify({ item: { "@microsoft.graph.conflictBehavior": onlyNew ? "fail" : "replace" } }),
        signal,
      });
      if (!sessRes.ok) await throwHttpError(sessRes, `OneDrive createUploadSession ${locator.displayPath}`);
      const { uploadUrl } = (await sessRes.json()) as { uploadUrl: string };
      let finalItem: { id: string; name: string; eTag?: string } | null = null;
      for (let start = 0; start < bytes.length; start += CHUNK_SIZE) {
        const end = Math.min(start + CHUNK_SIZE, bytes.length);
        const chunk = bytes.subarray(start, end);
        const chunkRes = await safeFetch(this.fetchFn, uploadUrl, {
          method: "PUT",
          headers: {
            "Content-Length": String(chunk.length),
            "Content-Range": `bytes ${start}-${end - 1}/${bytes.length}`,
          },
          body: chunk as BodyInit,
          signal,
        });
        if (!chunkRes.ok) await throwHttpError(chunkRes, `OneDrive upload chunk ${start}-${end - 1}`);
        if (end === bytes.length) finalItem = (await chunkRes.json()) as { id: string; name: string; eTag?: string };
      }
      if (!finalItem) throw new StorageError("Network", "OneDrive upload session returned no item metadata");
      saved = finalItem;
    }

    return {
      locator: onedriveLocator(typeof locator.params["path"] === "string" ? locator.params["path"] : saved.name, saved.id),
      revisionToken: saved.eTag,
      entryDigests: entryDigests(projectToEntries(project, undefined, { includeSessions: options?.includeSessions })),
    };
  }

  async readPreview(locator: ProjectLocator, signal?: AbortSignal): Promise<Uint8Array | null> {
    try {
      const tok = await this.token();
      const metaRes = await safeFetch(this.fetchFn, this.itemUrl(locator), { headers: { Authorization: `Bearer ${tok}` }, signal });
      if (!metaRes.ok) return null;
      const meta = (await metaRes.json()) as { id: string; "@microsoft.graph.downloadUrl"?: string };
      const dlUrl = meta["@microsoft.graph.downloadUrl"] ?? `${this.apiBase}/me/drive/items/${encodeURIComponent(meta.id)}/content`;
      const dlRes = await safeFetch(this.fetchFn, dlUrl, {
        headers: meta["@microsoft.graph.downloadUrl"] ? {} : { Authorization: `Bearer ${tok}` },
        signal,
      });
      if (!dlRes.ok) return null;
      return readZipPreview(new Uint8Array(await dlRes.arrayBuffer()));
    } catch {
      return null;
    }
  }
}
