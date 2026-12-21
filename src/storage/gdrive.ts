// Google Drive REST API v3 StorageBackend (docs/plans/2026-12-21-file-storage.md, Decision D4).
//
// Designed for Google's non-sensitive `https://www.googleapis.com/auth/drive.file` scope (+ Google Picker) so static
// browser SPAs (`nuocad.com`) and Electron avoid restricted-scope CASA security audits. Stores projects as `.nuocad`
// ZIP files (Drive automatically tracks per-file version history). Zero SDK dependencies.

import { readProject, readZipPreview, writeProject } from "../project/container.js";
import { entryDigests, MAX_PART_BYTES, PROJECT_EXTENSION, ProjectBoundsError, projectToEntries, type Project } from "../project/tree.js";
import { bytesToBase64, createPkcePair, safeFetch, throwHttpError, type FetchLike } from "./http.js";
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

export const GDRIVE_BACKEND_ID = "gdrive";
export const GDRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
const MULTIPART_MAX_BYTES = 5 * 1024 * 1024;

export interface GoogleDriveBackendOptions {
  readonly getToken: () => string | null | undefined | Promise<string | null | undefined>;
  readonly apiBase?: string;
  readonly uploadBase?: string;
  readonly fetch?: FetchLike;
}

/** Builds a Google OAuth 2.0 PKCE authorization URL scoped strictly to `drive.file`. */
export async function createGoogleDriveAuthUrl(options: {
  readonly clientId: string;
  readonly redirectUri: string;
  readonly state?: string;
}): Promise<{ readonly url: string; readonly codeVerifier: string }> {
  const { verifier, challenge } = await createPkcePair();
  const qs = new URLSearchParams({
    client_id: options.clientId,
    redirect_uri: options.redirectUri,
    response_type: "code",
    scope: GDRIVE_SCOPE,
    code_challenge: challenge,
    code_challenge_method: "S256",
    access_type: "offline",
    ...(options.state ? { state: options.state } : {}),
  });
  return { url: `https://accounts.google.com/o/oauth2/v2/auth?${qs.toString()}`, codeVerifier: verifier };
}

/** Creates a `ProjectLocator` for a `.nuocad` zip file in Google Drive. `fileId` is omitted for a brand-new file. */
export function gdriveLocator(params: { readonly name: string; readonly fileId?: string; readonly folderId?: string }): ProjectLocator {
  const withExt = params.name.toLowerCase().endsWith(PROJECT_EXTENSION) ? params.name : `${params.name}${PROJECT_EXTENSION}`;
  const displayName = withExt.slice(0, -PROJECT_EXTENSION.length) || "Untitled";
  return {
    backend: GDRIVE_BACKEND_ID,
    encoding: "zip",
    displayName,
    displayPath: `Google Drive/${withExt}`,
    params: {
      name: withExt,
      ...(params.fileId ? { fileId: params.fileId } : {}),
      ...(params.folderId ? { folderId: params.folderId } : {}),
    },
  };
}

export class GoogleDriveBackend implements StorageBackend {
  readonly id = GDRIVE_BACKEND_ID;
  readonly label = "Google Drive";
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
  private readonly apiBase: string;
  private readonly uploadBase: string;
  private readonly fetchFn: FetchLike;

  constructor(options: GoogleDriveBackendOptions) {
    this.getToken = options.getToken;
    this.apiBase = (options.apiBase ?? "https://www.googleapis.com/drive/v3").replace(/\/+$/, "");
    this.uploadBase = (options.uploadBase ?? "https://www.googleapis.com/upload/drive/v3").replace(/\/+$/, "");
    this.fetchFn = options.fetch ?? globalThis.fetch.bind(globalThis);
  }

  private async token(): Promise<string> {
    const t = await this.getToken();
    if (!t) throw new StorageError("Unauthorized", "Google Drive access token is required");
    return t;
  }

  async list(scope?: Readonly<Record<string, unknown>>, signal?: AbortSignal): Promise<readonly ProjectSummary[]> {
    const tok = await this.token();
    const folderId = typeof scope?.["folderId"] === "string" ? scope["folderId"] : null;
    const clauses = ["trashed = false", `name contains '${PROJECT_EXTENSION}'`];
    if (folderId) clauses.push(`'${folderId.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}' in parents`);
    const qs = new URLSearchParams({
      q: clauses.join(" and "),
      fields: "files(id,name,modifiedTime,size,version)",
      orderBy: "modifiedTime desc",
      pageSize: "100",
    });
    const res = await safeFetch(this.fetchFn, `${this.apiBase}/files?${qs.toString()}`, {
      headers: { Authorization: `Bearer ${tok}` },
      signal,
    });
    if (!res.ok) await throwHttpError(res, "Google Drive list files");
    const data = (await res.json()) as {
      files: Array<{ id: string; name: string; modifiedTime?: string; size?: string }>;
    };
    return data.files
      .filter((f) => f.name.toLowerCase().endsWith(PROJECT_EXTENSION))
      .map((f) => ({
        locator: gdriveLocator({ name: f.name, fileId: f.id }),
        name: f.name.slice(0, -PROJECT_EXTENSION.length),
        encoding: "zip" as const,
        modifiedAt: f.modifiedTime,
        ...(f.size ? { sizeBytes: Number(f.size) } : {}),
      }));
  }

  async load(locator: ProjectLocator, signal?: AbortSignal): Promise<LoadedProject> {
    const fileId = locator.params["fileId"];
    if (typeof fileId !== "string" || !fileId) throw new StorageError("BadFormat", "Google Drive locator is missing fileId");
    const tok = await this.token();

    const metaRes = await safeFetch(this.fetchFn, `${this.apiBase}/files/${encodeURIComponent(fileId)}?fields=id,name,version,modifiedTime,size`, {
      headers: { Authorization: `Bearer ${tok}` },
      signal,
    });
    if (!metaRes.ok) await throwHttpError(metaRes, `Google Drive metadata ${fileId}`);
    const meta = (await metaRes.json()) as { id: string; name: string; version?: string; modifiedTime?: string; size?: string };
    if (meta.size && Number(meta.size) > MAX_PART_BYTES) throw new StorageError("TooLarge", `${meta.name} exceeds ${MAX_PART_BYTES} bytes`);

    const mediaRes = await safeFetch(this.fetchFn, `${this.apiBase}/files/${encodeURIComponent(fileId)}?alt=media`, {
      headers: { Authorization: `Bearer ${tok}` },
      signal,
    });
    if (!mediaRes.ok) await throwHttpError(mediaRes, `Google Drive download ${fileId}`);
    const bytes = new Uint8Array(await mediaRes.arrayBuffer());
    const read = readProject(bytes);
    if (!read.ok) throw new StorageError("BadFormat", `${meta.name}: ${read.error.code}: ${read.error.what}`);
    return {
      project: read.project,
      locator: gdriveLocator({ name: meta.name, fileId: meta.id }),
      revisionToken: meta.version ?? meta.modifiedTime,
      entryDigests: entryDigests(projectToEntries(read.project)),
    };
  }

  async save(locator: ProjectLocator, project: Project, options?: SaveOptions, signal?: AbortSignal): Promise<SavedState> {
    const tok = await this.token();
    const fileId = typeof locator.params["fileId"] === "string" ? locator.params["fileId"] : null;
    const folderId = typeof locator.params["folderId"] === "string" ? locator.params["folderId"] : null;
    const rawName = typeof locator.params["name"] === "string" ? locator.params["name"] : `${locator.displayName}${PROJECT_EXTENSION}`;
    const name = rawName.toLowerCase().endsWith(PROJECT_EXTENSION) ? rawName : `${rawName}${PROJECT_EXTENSION}`;

    let bytes: Uint8Array;
    try {
      bytes = writeProject(project, undefined, { includeSessions: options?.includeSessions });
    } catch (e) {
      if (e instanceof ProjectBoundsError) throw new StorageError("TooLarge", e.message, { cause: e });
      throw e;
    }

    // Optimistic concurrency check when updating an existing file.
    if (fileId && !options?.force && options?.previous?.revisionToken) {
      const checkRes = await safeFetch(this.fetchFn, `${this.apiBase}/files/${encodeURIComponent(fileId)}?fields=version,modifiedTime`, {
        headers: { Authorization: `Bearer ${tok}` },
        signal,
      });
      if (!checkRes.ok) await throwHttpError(checkRes, `Google Drive metadata ${fileId}`);
      const cur = (await checkRes.json()) as { version?: string; modifiedTime?: string };
      const remote = cur.version ?? cur.modifiedTime;
      if (remote && remote !== options.previous.revisionToken) {
        throw new StorageError("Conflict", `${name} was modified in Google Drive since it was loaded`, { remoteRevision: remote });
      }
    }

    const metadata: Record<string, unknown> = { name, mimeType: "application/zip" };
    if (!fileId && folderId) metadata["parents"] = [folderId];

    let saved: { id: string; name: string; version?: string; modifiedTime?: string };
    if (bytes.length <= MULTIPART_MAX_BYTES) {
      const boundary = `nuocad_${Date.now().toString(36)}`;
      const body = [
        `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n`,
        `--${boundary}\r\nContent-Type: application/zip\r\nContent-Transfer-Encoding: base64\r\n\r\n${bytesToBase64(bytes)}\r\n--${boundary}--`,
      ].join("");
      const url = fileId
        ? `${this.uploadBase}/files/${encodeURIComponent(fileId)}?uploadType=multipart&fields=id,name,version,modifiedTime`
        : `${this.uploadBase}/files?uploadType=multipart&fields=id,name,version,modifiedTime`;
      const res = await safeFetch(this.fetchFn, url, {
        method: fileId ? "PATCH" : "POST",
        headers: { Authorization: `Bearer ${tok}`, "Content-Type": `multipart/related; boundary=${boundary}` },
        body,
        signal,
      });
      if (!res.ok) await throwHttpError(res, `Google Drive upload ${name}`);
      saved = (await res.json()) as { id: string; name: string; version?: string; modifiedTime?: string };
    } else {
      // Resumable upload for files > 5 MiB.
      const initUrl = fileId
        ? `${this.uploadBase}/files/${encodeURIComponent(fileId)}?uploadType=resumable&fields=id,name,version,modifiedTime`
        : `${this.uploadBase}/files?uploadType=resumable&fields=id,name,version,modifiedTime`;
      const initRes = await safeFetch(this.fetchFn, initUrl, {
        method: fileId ? "PATCH" : "POST",
        headers: {
          Authorization: `Bearer ${tok}`,
          "Content-Type": "application/json; charset=UTF-8",
          "X-Upload-Content-Type": "application/zip",
          "X-Upload-Content-Length": String(bytes.length),
        },
        body: JSON.stringify(metadata),
        signal,
      });
      if (!initRes.ok) await throwHttpError(initRes, `Google Drive resumable init ${name}`);
      const uploadUrl = initRes.headers.get("location");
      if (!uploadUrl) throw new StorageError("Network", "Google Drive resumable upload did not return a Location header");
      const putRes = await safeFetch(this.fetchFn, uploadUrl, {
        method: "PUT",
        headers: { "Content-Type": "application/zip" },
        body: bytes as BodyInit,
        signal,
      });
      if (!putRes.ok) await throwHttpError(putRes, `Google Drive resumable upload ${name}`);
      saved = (await putRes.json()) as { id: string; name: string; version?: string; modifiedTime?: string };
    }

    return {
      locator: gdriveLocator({ name: saved.name, fileId: saved.id, ...(folderId ? { folderId } : {}) }),
      revisionToken: saved.version ?? saved.modifiedTime,
      entryDigests: entryDigests(projectToEntries(project, undefined, { includeSessions: options?.includeSessions })),
    };
  }

  async readPreview(locator: ProjectLocator, signal?: AbortSignal): Promise<Uint8Array | null> {
    const fileId = locator.params["fileId"];
    if (typeof fileId !== "string" || !fileId) return null;
    try {
      const tok = await this.token();
      const res = await safeFetch(this.fetchFn, `${this.apiBase}/files/${encodeURIComponent(fileId)}?alt=media`, {
        headers: { Authorization: `Bearer ${tok}` },
        signal,
      });
      if (!res.ok) return null;
      return readZipPreview(new Uint8Array(await res.arrayBuffer()));
    } catch {
      return null;
    }
  }
}
