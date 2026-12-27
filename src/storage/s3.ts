// S3-compatible Object StorageBackend (AWS S3, Cloudflare R2, Backblaze B2, MinIO, Garage)
// (docs/plans/2026-12-21-file-storage.md, Decision D4).
//
// Zero external dependencies: signs requests with AWS Signature Version 4 (SigV4) via Web Crypto `crypto.subtle`,
// working identically in browser SPAs (with bucket CORS), Electron, Node, and Bun. Stores designs as `.nuocad` ZIP
// objects with ETag optimistic concurrency (`If-Match`).

import { readProject, readZipPreview, writeProject } from "../project/container.js";
import { entryDigests, MAX_PART_BYTES, PROJECT_EXTENSION, ProjectBoundsError, projectToEntries, type Project } from "../project/tree.js";
import { sha256Bytes } from "../util/sha256.js";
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

export const S3_BACKEND_ID = "s3";

export interface S3Credentials {
  /** Base endpoint URL (e.g. `https://<account>.r2.cloudflarestorage.com`, `https://s3.eu-central-1.amazonaws.com`, `http://localhost:9000`). */
  readonly endpoint: string;
  readonly bucket: string;
  readonly region: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly sessionToken?: string;
  /** Optional key prefix (e.g. `"projects/"`). */
  readonly prefix?: string;
}

export interface S3BackendOptions {
  readonly getConfig: () => S3Credentials | null | undefined | Promise<S3Credentials | null | undefined>;
  readonly fetch?: FetchLike;
  readonly now?: () => Date;
}

/** Creates a `ProjectLocator` for a `.nuocad` zip object in an S3-compatible bucket. */
export function s3Locator(key: string, bucket?: string, endpoint?: string): ProjectLocator {
  const clean = key.replace(/^\/+/, "");
  const withExt = clean.toLowerCase().endsWith(PROJECT_EXTENSION) ? clean : `${clean}${PROJECT_EXTENSION}`;
  const base = withExt.split("/").at(-1)!.slice(0, -PROJECT_EXTENSION.length);
  return {
    backend: S3_BACKEND_ID,
    encoding: "zip",
    displayName: base || "Untitled",
    displayPath: bucket ? `s3://${bucket}/${withExt}` : `s3://${withExt}`,
    params: { key: withExt, ...(bucket ? { bucket } : {}), ...(endpoint ? { endpoint: endpoint.replace(/\/+$/, "") } : {}) },
  };
}

export class S3Backend implements StorageBackend {
  readonly id = S3_BACKEND_ID;
  readonly label = "S3-Compatible Storage";
  readonly capabilities: StorageCapabilities = {
    encodings: ["zip"],
    defaultEncoding: "zip",
    canList: true,
    canFastPreview: false,
    canWriteSiblings: false,
    canReadSiblings: false,
    versioned: false,
  };

  private readonly getConfig: () => S3Credentials | null | undefined | Promise<S3Credentials | null | undefined>;
  private readonly fetchFn: FetchLike;
  private readonly now: () => Date;

  constructor(options: S3BackendOptions) {
    this.getConfig = options.getConfig;
    this.fetchFn = options.fetch ?? globalThis.fetch.bind(globalThis);
    this.now = options.now ?? (() => new Date());
  }

  /** The credentials, for the bucket a design is in: the settings may name another by now, and a save must not land there. */
  private async config(locator?: ProjectLocator): Promise<S3Credentials> {
    const cfg = await this.getConfig();
    if (!cfg || !cfg.endpoint || !cfg.bucket || !cfg.accessKeyId || !cfg.secretAccessKey) {
      throw new StorageError("Unauthorized", "S3 endpoint, bucket and credentials are required");
    }
    const { bucket, endpoint } = locator?.params ?? {};
    if (typeof endpoint === "string" && endpoint !== cfg.endpoint.replace(/\/+$/, "")) {
      throw new StorageError("Unauthorized", `${locator!.displayPath} is at ${endpoint}, but the S3 settings now name ${cfg.endpoint}: enter its endpoint and keys again, or use Save As… for another place`);
    }
    return typeof bucket === "string" ? { ...cfg, bucket } : cfg;
  }

  private objectUrl(cfg: S3Credentials, key: string): URL {
    const base = cfg.endpoint.replace(/\/+$/, "");
    const encodedKey = key.split("/").map(encodeRfc3986).join("/");
    return new URL(`${base}/${encodeRfc3986(cfg.bucket)}/${encodedKey}`);
  }

  async list(scope?: Readonly<Record<string, unknown>>, signal?: AbortSignal): Promise<readonly ProjectSummary[]> {
    const cfg = await this.config();
    const prefix = typeof scope?.["prefix"] === "string" ? scope["prefix"] : cfg.prefix ?? "";
    return (await this.objects(cfg, prefix, signal))
      .filter((it) => it.key.toLowerCase().endsWith(PROJECT_EXTENSION))
      .map((it) => ({
        locator: s3Locator(it.key, cfg.bucket, cfg.endpoint),
        name: it.key.split("/").at(-1)!.slice(0, -PROJECT_EXTENSION.length),
        encoding: "zip" as const,
        modifiedAt: it.lastModified,
        sizeBytes: it.size,
      }))
      .sort((a, b) => (b.modifiedAt ?? "").localeCompare(a.modifiedAt ?? "") || a.name.localeCompare(b.name));
  }

  /** Every object whose key begins with `prefix`. */
  private async objects(cfg: S3Credentials, prefix: string, signal?: AbortSignal): Promise<ReturnType<typeof parseListObjectsXml>> {
    const out: ReturnType<typeof parseListObjectsXml> = [];
    for (let next: string | null = ""; next !== null; ) {
      const url = new URL(`${cfg.endpoint.replace(/\/+$/, "")}/${encodeRfc3986(cfg.bucket)}`);
      url.searchParams.set("list-type", "2");
      if (prefix) url.searchParams.set("prefix", prefix);
      if (next) url.searchParams.set("continuation-token", next);
      const headers = await signS3Request("GET", url, new Uint8Array(), cfg, this.now());
      const res = await safeFetch(this.fetchFn, url.toString(), { method: "GET", headers, signal });
      if (!res.ok) await throwHttpError(res, `S3 ListObjectsV2 ${cfg.bucket}`);
      const xml = await res.text();
      out.push(...parseListObjectsXml(xml));
      const token = /<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/.exec(xml);
      next = token ? decodeXml(token[1]!.trim()) : null;
    }
    return out;
  }

  /** The object's revision: the answer's ETag, or the bucket list's where the server doesn't let a page read that header
   *  (its CORS rules must expose it). Undefined when neither tells. */
  private async revisionOf(res: Response, cfg: S3Credentials, key: string, signal?: AbortSignal): Promise<string | undefined> {
    const etag = res.headers.get("etag");
    if (etag) return etag;
    try {
      return (await this.objects(cfg, key, signal)).find((o) => o.key === key)?.etag;
    } catch (e) {
      if (e instanceof StorageError && e.code === "Cancelled") throw e;
      return undefined;
    }
  }

  async load(locator: ProjectLocator, signal?: AbortSignal): Promise<LoadedProject> {
    const cfg = await this.config(locator);
    const key = keyOf(locator);
    const url = this.objectUrl(cfg, key);
    const get = async (): Promise<Response> => {
      const headers = await signS3Request("GET", url, new Uint8Array(), cfg, this.now());
      const res = await safeFetch(this.fetchFn, url.toString(), { method: "GET", headers, signal });
      if (!res.ok) await throwHttpError(res, `S3 GET ${key}`);
      return res;
    };
    let res = await get();
    const revisionToken = await this.revisionOf(res, cfg, key, signal);
    // A revision from the bucket's list may be newer than what was read ahead of it, so that is read again: a change made
    // since then is a conflict at the next save, never taken for this one's.
    if (revisionToken && !res.headers.get("etag")) {
      await res.body?.cancel();
      res = await get();
    }
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length > MAX_PART_BYTES) throw new StorageError("TooLarge", `${key} exceeds ${MAX_PART_BYTES} bytes`);
    const read = readProject(bytes);
    if (!read.ok) throw new StorageError("BadFormat", `${key}: ${read.error.code}: ${read.error.what}`);
    return {
      project: read.project,
      locator: s3Locator(key, cfg.bucket, cfg.endpoint),
      revisionToken,
      entryDigests: entryDigests(projectToEntries(read.project)),
    };
  }

  async save(locator: ProjectLocator, project: Project, options?: SaveOptions, signal?: AbortSignal): Promise<SavedState> {
    const cfg = await this.config(locator);
    const key = keyOf(locator);
    let bytes: Uint8Array;
    try {
      bytes = writeProject(project, undefined, { includeSessions: options?.includeSessions });
    } catch (e) {
      if (e instanceof ProjectBoundsError) throw new StorageError("TooLarge", e.message, { cause: e });
      throw e;
    }
    const url = this.objectUrl(cfg, key);
    const put = async (condition: Readonly<Record<string, string>>): Promise<Response> => {
      const headers = await signS3Request("PUT", url, bytes, cfg, this.now(), { "content-type": "application/zip", ...condition });
      return safeFetch(this.fetchFn, url.toString(), { method: "PUT", headers, body: bytes as BodyInit, signal });
    };
    // Without an earlier load or save of this design there, an object of that key is another design.
    const onlyNew = !options?.force && !options?.previous;
    let res = await put(onlyNew ? { "if-none-match": "*" } : !options?.force && options?.previous?.revisionToken ? { "if-match": options.previous.revisionToken } : {});
    if (onlyNew && res.status === 501) {
      // A server that doesn't have that condition: asked beforehand instead.
      const head = await safeFetch(this.fetchFn, url.toString(), { method: "HEAD", headers: await signS3Request("HEAD", url, new Uint8Array(), cfg, this.now()), signal });
      if (head.status !== 404) throw new StorageError("Conflict", head.ok ? `There is already a design at ${locator.displayPath}` : `The server doesn't tell whether there is already a design at ${locator.displayPath}`);
      res = await put({});
    } else if (res.status === 501 && !options?.force && options?.previous?.revisionToken) {
      // The same for a save back: what is there is compared beforehand.
      const head = await safeFetch(this.fetchFn, url.toString(), { method: "HEAD", headers: await signS3Request("HEAD", url, new Uint8Array(), cfg, this.now()), signal });
      if (!head.ok) await throwHttpError(head, `S3 HEAD ${key}`);
      const remote = await this.revisionOf(head, cfg, key, signal);
      if (remote !== options.previous.revisionToken) throw new StorageError("Conflict", `${locator.displayPath} changed since it was opened or saved here`, { remoteRevision: remote });
      res = await put({});
    }
    if (!res.ok) await throwHttpError(res, `S3 PUT ${key}`);
    const revisionToken = await this.revisionOf(res, cfg, key, signal);
    return {
      locator: s3Locator(key, cfg.bucket, cfg.endpoint),
      revisionToken,
      entryDigests: entryDigests(projectToEntries(project, undefined, { includeSessions: options?.includeSessions })),
      ...(revisionToken ? {} : { warnings: ["the next Save can't notice a change made elsewhere: the bucket's CORS rules don't expose the ETag header"] }),
    };
  }

  async readPreview(locator: ProjectLocator, signal?: AbortSignal): Promise<Uint8Array | null> {
    try {
      const cfg = await this.config(locator);
      const key = keyOf(locator);
      const url = this.objectUrl(cfg, key);
      const headers = await signS3Request("GET", url, new Uint8Array(), cfg, this.now());
      const res = await safeFetch(this.fetchFn, url.toString(), { method: "GET", headers, signal });
      if (!res.ok) return null;
      return readZipPreview(new Uint8Array(await res.arrayBuffer()));
    } catch {
      return null;
    }
  }
}

function keyOf(locator: ProjectLocator): string {
  const k = locator.params["key"];
  if (typeof k !== "string" || !k) throw new StorageError("BadFormat", "S3 locator is missing params.key");
  const clean = k.replace(/^\/+/, "");
  if (!clean || clean.split("/").some((s) => s === ".." || s === ".")) {
    throw new StorageError("BadFormat", `invalid S3 key ${JSON.stringify(k)}`);
  }
  return clean;
}

function encodeRfc3986(s: string): string {
  return encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

const enc = new TextEncoder();

async function hmacSha256(key: Uint8Array, data: string): Promise<Uint8Array> {
  const cryptoKey = await crypto.subtle.importKey("raw", key as BufferSource, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", cryptoKey, enc.encode(data)));
}

function toHex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** AWS Signature Version 4 (SigV4) request signer over Web Crypto SubtleCrypto. */
export async function signS3Request(
  method: string,
  url: URL,
  body: Uint8Array,
  cfg: S3Credentials,
  now: Date,
  extraHeaders: Readonly<Record<string, string>> = {},
): Promise<Record<string, string>> {
  const iso = now.toISOString().replace(/[:-]|\.\d{3}/g, ""); // YYYYMMDDTHHMMSSZ
  const dateStamp = iso.slice(0, 8);
  const payloadHash = sha256Bytes(body);
  const hdrs: Record<string, string> = {
    host: url.host,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": iso,
    ...(cfg.sessionToken ? { "x-amz-security-token": cfg.sessionToken } : {}),
  };
  for (const [k, v] of Object.entries(extraHeaders)) hdrs[k.toLowerCase()] = v;

  const sortedKeys = Object.keys(hdrs).sort();
  const canonicalHeaders = sortedKeys.map((k) => `${k}:${hdrs[k]!.trim()}\n`).join("");
  const signedHeaders = sortedKeys.join(";");

  const canonicalQuery = [...url.searchParams.entries()]
    .sort(([a, av], [b, bv]) => (a < b ? -1 : a > b ? 1 : av < bv ? -1 : av > bv ? 1 : 0))
    .map(([k, v]) => `${encodeRfc3986(k)}=${encodeRfc3986(v)}`)
    .join("&");

  const canonicalRequest = [method, url.pathname || "/", canonicalQuery, canonicalHeaders, signedHeaders, payloadHash].join("\n");
  const scope = `${dateStamp}/${cfg.region}/s3/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", iso, scope, sha256Bytes(enc.encode(canonicalRequest))].join("\n");

  const kDate = await hmacSha256(enc.encode(`AWS4${cfg.secretAccessKey}`), dateStamp);
  const kRegion = await hmacSha256(kDate, cfg.region);
  const kService = await hmacSha256(kRegion, "s3");
  const kSigning = await hmacSha256(kService, "aws4_request");
  const signature = toHex(await hmacSha256(kSigning, stringToSign));

  const out: Record<string, string> = { ...hdrs };
  delete out["host"]; // Browser fetch manages Host header automatically
  out["Authorization"] = `AWS4-HMAC-SHA256 Credential=${cfg.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return out;
}

/** Minimal parser for S3 `ListObjectsV2` XML `<Contents>` entries. */
export function parseListObjectsXml(xml: string): { readonly key: string; readonly lastModified?: string; readonly size?: number; readonly etag?: string }[] {
  const out: { key: string; lastModified?: string; size?: number; etag?: string }[] = [];
  const blockRe = /<Contents>([\s\S]*?)<\/Contents>/g;
  const tag = (body: string, name: string): string | undefined => {
    const m = new RegExp(`<${name}>([\\s\\S]*?)<\\/${name}>`).exec(body);
    return m ? decodeXml(m[1]!.trim()) : undefined;
  };
  for (let m = blockRe.exec(xml); m !== null; m = blockRe.exec(xml)) {
    const key = tag(m[1]!, "Key");
    if (!key) continue;
    const lastModified = tag(m[1]!, "LastModified");
    const sizeStr = tag(m[1]!, "Size");
    const etag = tag(m[1]!, "ETag");
    out.push({ key, ...(lastModified ? { lastModified } : {}), ...(sizeStr !== undefined ? { size: Number(sizeStr) } : {}), ...(etag ? { etag } : {}) });
  }
  return out;
}

const XML_ENTITIES: Readonly<Record<string, string>> = { lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" };

/** Numeric references too: servers written in Go, such as MinIO, send an ETag's quotes as `&#34;`. */
function decodeXml(s: string): string {
  return s.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|(lt|gt|quot|apos|amp));/gi, (all, hex?: string, dec?: string, name?: string) => {
    if (name) return XML_ENTITIES[name.toLowerCase()]!;
    const code = hex ? parseInt(hex, 16) : Number(dec);
    return code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });
}
