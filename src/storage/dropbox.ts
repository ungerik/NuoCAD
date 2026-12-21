// Dropbox direct HTTP API StorageBackend (docs/plans/2026-12-21-file-storage.md, Decision D4).
//
// Uses Dropbox's CORS-enabled REST APIs (`api.dropboxapi.com` & `content.dropboxapi.com`) with OAuth 2.0 PKCE so it
// works directly in a static browser SPA (`nuocad.com`) as well as Electron/Node with zero SDK dependencies.
// Stores designs as `.nuocad` ZIP archives (max compression, uncompressed `preview.png`), using `rev` optimistic
// concurrency and automatic upload sessions for files larger than 150 MiB.

import { readProject, readZipPreview, writeProject } from "../project/container.js";
import { entryDigests, MAX_PART_BYTES, PROJECT_EXTENSION, ProjectBoundsError, projectToEntries, type Project } from "../project/tree.js";
import { createPkcePair, safeFetch, throwHttpError, type FetchLike } from "./http.js";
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

export const DROPBOX_BACKEND_ID = "dropbox";
const SIMPLE_UPLOAD_MAX = 150 * 1024 * 1024;
const SESSION_CHUNK_BYTES = 8 * 1024 * 1024;

export interface DropboxBackendOptions {
  readonly getToken: () => string | null | undefined | Promise<string | null | undefined>;
  readonly apiBase?: string;
  readonly contentBase?: string;
  readonly fetch?: FetchLike;
}

/** Builds a Dropbox OAuth 2.0 PKCE authorization URL (works directly in a static SPA without a client secret). */
export async function createDropboxAuthUrl(options: {
  readonly clientId: string;
  readonly redirectUri: string;
  readonly state?: string;
}): Promise<{ readonly url: string; readonly codeVerifier: string }> {
  const { verifier, challenge } = await createPkcePair();
  const qs = new URLSearchParams({
    client_id: options.clientId,
    response_type: "code",
    redirect_uri: options.redirectUri,
    code_challenge: challenge,
    code_challenge_method: "S256",
    token_access_type: "offline",
    ...(options.state ? { state: options.state } : {}),
  });
  return { url: `https://www.dropbox.com/oauth2/authorize?${qs.toString()}`, codeVerifier: verifier };
}

/** Exchanges a Dropbox OAuth 2.0 PKCE authorization code for an access (and optional refresh) token. */
export async function exchangeDropboxCode(
  options: { readonly clientId: string; readonly redirectUri: string; readonly code: string; readonly codeVerifier: string },
  fetchFn: FetchLike = globalThis.fetch.bind(globalThis),
): Promise<{ readonly accessToken: string; readonly refreshToken?: string | undefined; readonly expiresIn?: number | undefined }> {
  const body = new URLSearchParams({
    code: options.code,
    grant_type: "authorization_code",
    client_id: options.clientId,
    redirect_uri: options.redirectUri,
    code_verifier: options.codeVerifier,
  });
  const res = await safeFetch(fetchFn, "https://api.dropboxapi.com/oauth2/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });
  if (!res.ok) await throwHttpError(res, "Dropbox OAuth token exchange");
  const data = (await res.json()) as { access_token: string; refresh_token?: string; expires_in?: number };
  return { accessToken: data.access_token, refreshToken: data.refresh_token, expiresIn: data.expires_in };
}

/** Creates a `ProjectLocator` for a `.nuocad` zip file in Dropbox (e.g. `"/bracket.nuocad"` inside App Folder). */
export function dropboxLocator(dropboxPath: string, displayName?: string): ProjectLocator {
  const norm = dropboxPath.startsWith("/") ? dropboxPath : `/${dropboxPath}`;
  const withExt = norm.toLowerCase().endsWith(PROJECT_EXTENSION) ? norm : `${norm}${PROJECT_EXTENSION}`;
  const base = withExt.slice(withExt.lastIndexOf("/") + 1, -PROJECT_EXTENSION.length);
  return {
    backend: DROPBOX_BACKEND_ID,
    encoding: "zip",
    displayName: displayName ?? (base || "Untitled"),
    displayPath: `Dropbox:${withExt}`,
    params: { path: withExt },
  };
}

/** Encodes a JSON header value for Dropbox's `Dropbox-API-Arg` header (non-ASCII escaped as `\uXXXX`). */
function dropboxApiArg(obj: unknown): string {
  return JSON.stringify(obj).replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

/** Maps Dropbox HTTP 409 JSON `error_summary` responses to semantic `StorageError` codes. */
async function throwDropboxError(res: Response, context: string): Promise<never> {
  if (res.status !== 409) await throwHttpError(res, context);
  let summary = "";
  try {
    const text = await res.text();
    try {
      const parsed = JSON.parse(text) as { error_summary?: unknown };
      summary = typeof parsed.error_summary === "string" ? parsed.error_summary : text;
    } catch {
      summary = text;
    }
  } catch {
    summary = "";
  }
  const detail = summary ? `: ${summary.slice(0, 240)}` : "";
  if (summary.includes("not_found")) throw new StorageError("NotFound", `${context}: HTTP 409${detail}`);
  if (summary.includes("insufficient_space")) throw new StorageError("TooLarge", `${context}: HTTP 409${detail}`);
  if (summary.includes("conflict")) throw new StorageError("Conflict", `${context}: HTTP 409${detail}`);
  throw new StorageError("IO", `${context}: HTTP 409${detail}`);
}

export class DropboxBackend implements StorageBackend {
  readonly id = DROPBOX_BACKEND_ID;
  readonly label = "Dropbox";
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
  private readonly contentBase: string;
  private readonly fetchFn: FetchLike;

  constructor(options: DropboxBackendOptions) {
    this.getToken = options.getToken;
    this.apiBase = (options.apiBase ?? "https://api.dropboxapi.com").replace(/\/+$/, "");
    this.contentBase = (options.contentBase ?? "https://content.dropboxapi.com").replace(/\/+$/, "");
    this.fetchFn = options.fetch ?? globalThis.fetch.bind(globalThis);
  }

  private async token(): Promise<string> {
    const t = await this.getToken();
    if (!t) throw new StorageError("Unauthorized", "Dropbox access token is required");
    return t;
  }

  private pathOf(locator: ProjectLocator): string {
    const p = locator.params["path"];
    if (typeof p !== "string" || !p.startsWith("/")) throw new StorageError("BadFormat", `invalid Dropbox path ${JSON.stringify(p)}`);
    return p;
  }

  async list(scope?: Readonly<Record<string, unknown>>, signal?: AbortSignal): Promise<readonly ProjectSummary[]> {
    const folder = typeof scope?.["path"] === "string" ? scope["path"] : "";
    const tok = await this.token();
    const res = await safeFetch(this.fetchFn, `${this.apiBase}/2/files/list_folder`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tok}`, "Content-Type": "application/json" },
      body: JSON.stringify({ path: folder === "/" ? "" : folder, recursive: Boolean(scope?.["recursive"]) }),
      signal,
    });
    if (!res.ok) await throwDropboxError(res, "Dropbox list_folder");
    const data = (await res.json()) as {
      entries: Array<{ ".tag": string; name: string; path_display?: string; path_lower?: string; client_modified?: string; size?: number; rev?: string }>;
    };
    return data.entries
      .filter((e) => e[".tag"] === "file" && e.name.toLowerCase().endsWith(PROJECT_EXTENSION))
      .map((e) => {
        const full = e.path_display ?? e.path_lower ?? `/${e.name}`;
        return {
          locator: dropboxLocator(full),
          name: e.name.slice(0, -PROJECT_EXTENSION.length),
          encoding: "zip" as const,
          modifiedAt: e.client_modified,
          sizeBytes: e.size,
        };
      })
      .sort((a, b) => (b.modifiedAt ?? "").localeCompare(a.modifiedAt ?? "") || a.name.localeCompare(b.name));
  }

  async load(locator: ProjectLocator, signal?: AbortSignal): Promise<LoadedProject> {
    const pathStr = this.pathOf(locator);
    const tok = await this.token();
    const res = await safeFetch(this.fetchFn, `${this.contentBase}/2/files/download`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tok}`, "Dropbox-API-Arg": dropboxApiArg({ path: pathStr }) },
      signal,
    });
    if (!res.ok) await throwDropboxError(res, `Dropbox download ${pathStr}`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length > MAX_PART_BYTES) throw new StorageError("TooLarge", `${pathStr} exceeds ${MAX_PART_BYTES} bytes`);
    const read = readProject(bytes);
    if (!read.ok) throw new StorageError("BadFormat", `${pathStr}: ${read.error.code}: ${read.error.what}`);
    let rev: string | undefined;
    const rawMeta = res.headers.get("dropbox-api-result");
    if (rawMeta) {
      try {
        const parsed = JSON.parse(rawMeta) as { rev?: unknown };
        if (typeof parsed.rev === "string") rev = parsed.rev;
      } catch {
        // Ignore unparseable header
      }
    }
    return {
      project: read.project,
      locator,
      revisionToken: rev,
      entryDigests: entryDigests(projectToEntries(read.project)),
    };
  }

  async save(locator: ProjectLocator, project: Project, options?: SaveOptions, signal?: AbortSignal): Promise<SavedState> {
    const pathStr = this.pathOf(locator);
    const tok = await this.token();
    let bytes: Uint8Array;
    try {
      bytes = writeProject(project, undefined, { includeSessions: options?.includeSessions });
    } catch (e) {
      if (e instanceof ProjectBoundsError) throw new StorageError("TooLarge", e.message, { cause: e });
      throw e;
    }

    const mode =
      !options?.force && options?.previous?.revisionToken
        ? { ".tag": "update", update: options.previous.revisionToken }
        : "overwrite";

    let rev: string | undefined;
    if (bytes.length <= SIMPLE_UPLOAD_MAX) {
      const res = await safeFetch(this.fetchFn, `${this.contentBase}/2/files/upload`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${tok}`,
          "Content-Type": "application/octet-stream",
          "Dropbox-API-Arg": dropboxApiArg({ path: pathStr, mode, autorename: false, mute: false }),
        },
        body: bytes as BodyInit,
        signal,
      });
      if (!res.ok) await throwDropboxError(res, `Dropbox upload ${pathStr}`);
      const meta = (await res.json()) as { rev?: string };
      rev = meta.rev;
    } else {
      rev = await this.uploadLargeSession(tok, pathStr, bytes, mode, signal);
    }

    return {
      locator,
      revisionToken: rev,
      entryDigests: entryDigests(projectToEntries(project, undefined, { includeSessions: options?.includeSessions })),
    };
  }

  async readPreview(locator: ProjectLocator, signal?: AbortSignal): Promise<Uint8Array | null> {
    try {
      const pathStr = this.pathOf(locator);
      const tok = await this.token();
      const res = await safeFetch(this.fetchFn, `${this.contentBase}/2/files/download`, {
        method: "POST",
        headers: { Authorization: `Bearer ${tok}`, "Dropbox-API-Arg": dropboxApiArg({ path: pathStr }) },
        signal,
      });
      if (!res.ok) return null;
      return readZipPreview(new Uint8Array(await res.arrayBuffer()));
    } catch {
      return null;
    }
  }

  private async uploadLargeSession(
    tok: string,
    pathStr: string,
    bytes: Uint8Array,
    mode: unknown,
    signal?: AbortSignal,
  ): Promise<string | undefined> {
    const first = bytes.subarray(0, Math.min(SESSION_CHUNK_BYTES, bytes.length));
    const startRes = await safeFetch(this.fetchFn, `${this.contentBase}/2/files/upload_session/start`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${tok}`,
        "Content-Type": "application/octet-stream",
        "Dropbox-API-Arg": dropboxApiArg({ close: false }),
      },
      body: first as BodyInit,
      signal,
    });
    if (!startRes.ok) await throwDropboxError(startRes, "Dropbox upload_session/start");
    const { session_id: sessionId } = (await startRes.json()) as { session_id: string };

    let offset = first.length;
    while (offset < bytes.length) {
      const next = bytes.subarray(offset, Math.min(offset + SESSION_CHUNK_BYTES, bytes.length));
      const isLast = offset + next.length >= bytes.length;
      if (!isLast) {
        const appRes = await safeFetch(this.fetchFn, `${this.contentBase}/2/files/upload_session/append_v2`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${tok}`,
            "Content-Type": "application/octet-stream",
            "Dropbox-API-Arg": dropboxApiArg({ cursor: { session_id: sessionId, offset }, close: false }),
          },
          body: next as BodyInit,
          signal,
        });
        if (!appRes.ok) await throwDropboxError(appRes, "Dropbox upload_session/append_v2");
      } else {
        const finRes = await safeFetch(this.fetchFn, `${this.contentBase}/2/files/upload_session/finish`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${tok}`,
            "Content-Type": "application/octet-stream",
            "Dropbox-API-Arg": dropboxApiArg({
              cursor: { session_id: sessionId, offset },
              commit: { path: pathStr, mode, autorename: false, mute: false },
            }),
          },
          body: next as BodyInit,
          signal,
        });
        if (!finRes.ok) await throwDropboxError(finRes, "Dropbox upload_session/finish");
        const meta = (await finRes.json()) as { rev?: string };
        return meta.rev;
      }
      offset += next.length;
    }
    return undefined;
  }
}
