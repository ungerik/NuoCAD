// Shared HTTP, base64, and OAuth 2.0 PKCE helpers for direct cloud/GitHub StorageBackend implementations (zero extra
// dependencies, works identically in browser SPAs, Electron, Node, and Bun).

import { StorageError, type StorageErrorCode } from "./types.js";

export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

/** Encodes raw bytes as standard Base64 without stack overflow on multi-megabyte buffers. */
export function bytesToBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, Math.min(i + CHUNK, bytes.length)));
  }
  return btoa(binary);
}

/** Decodes standard Base64 (ignoring whitespace/newlines, as GitHub's Git Blobs API embeds `\n` every 60 chars). */
export function base64ToBytes(b64: string): Uint8Array {
  const cleaned = b64.replace(/\s+/g, "");
  const binary = atob(cleaned);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

/** URL-safe base64 without `=` padding (used by OAuth 2.0 PKCE S256). */
export function bytesToBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

/** Generates a PKCE `(codeVerifier, codeChallenge)` pair using Web Crypto SHA-256. */
export async function createPkcePair(): Promise<{ readonly verifier: string; readonly challenge: string }> {
  const rand = new Uint8Array(32);
  crypto.getRandomValues(rand);
  const verifier = bytesToBase64Url(rand);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  return { verifier, challenge: bytesToBase64Url(digest) };
}

/** Maps an HTTP status code to a typed StorageErrorCode. */
export function httpStatusToCode(status: number): StorageErrorCode {
  if (status === 401) return "Unauthorized";
  if (status === 403) return "Forbidden";
  if (status === 404) return "NotFound";
  if (status === 409 || status === 412 || status === 422) return "Conflict";
  if (status === 413) return "TooLarge";
  return "Network";
}

/** Reads an error message from a failed Response and throws a typed StorageError. */
export async function throwHttpError(res: Response, context: string, codeOverride?: StorageErrorCode): Promise<never> {
  let detail = `${res.status} ${res.statusText}`;
  try {
    const text = await res.text();
    if (text) {
      try {
        const j = JSON.parse(text) as { message?: unknown; error?: unknown; error_summary?: unknown };
        const msg =
          typeof j.message === "string"
            ? j.message
            : typeof j.error_summary === "string"
              ? j.error_summary
              : typeof j.error === "string"
                ? j.error
                : typeof (j.error as { message?: unknown } | undefined)?.message === "string"
                  ? (j.error as { message: string }).message
                  : text.slice(0, 300);
        detail = `${res.status}: ${msg}`;
      } catch {
        detail = `${res.status}: ${text.slice(0, 300)}`;
      }
    }
  } catch {
    // Keep status text
  }
  throw new StorageError(codeOverride ?? httpStatusToCode(res.status), `${context}: ${detail}`);
}

export type SafeFetchInit = Omit<RequestInit, "signal"> & { readonly signal?: AbortSignal | null | undefined };

/** How long a service may take to begin its answer, besides the time a slow line needs for the request's body, and to go on
 *  with it. */
const ANSWER_MS = 60_000;
const SLOWEST_BYTES_PER_MS = 20;

/** Calls `fetchFn` past the browser's cache, which could answer whether someone else changed a design with what it was a
 *  minute ago, and wraps failures as `StorageError`: "Network" for one that got no answer, also not in time, as a hung
 *  request would hold up every later save. */
export async function safeFetch(fetchFn: FetchLike, url: string, init?: SafeFetchInit): Promise<Response> {
  const { signal, ...rest } = init ?? {};
  const body = rest.body;
  const bytes = typeof body === "string" ? body.length : body instanceof Uint8Array ? body.byteLength : 0;
  const stop = new AbortController();
  if (signal?.aborted) stop.abort();
  signal?.addEventListener("abort", () => stop.abort(), { once: true });
  let late = false;
  const timer = setTimeout(() => ((late = true), stop.abort()), ANSWER_MS + bytes / SLOWEST_BYTES_PER_MS);
  const host = URL.canParse(url) ? new URL(url).host : url;
  try {
    return withoutStall(await fetchFn(url, { ...rest, cache: "no-store", signal: stop.signal }), host, () => stop.abort());
  } catch (e) {
    if (late) throw new StorageError("Network", `${host} did not answer in time`, { cause: e });
    if (e instanceof Error && e.name === "AbortError") throw new StorageError("Cancelled", "request cancelled", { cause: e });
    throw new StorageError("Network", `network error calling ${url}: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
  } finally {
    clearTimeout(timer);
  }
}

/** Answers without a body, for which Chromium has an empty one all the same, and which can't be made with any. */
const NO_BODY: readonly number[] = [204, 205, 304];

/** `res`, whose body fails as "Network" when nothing more of it arrives for ANSWER_MS. */
function withoutStall(res: Response, host: string, stop: () => void): Response {
  if (!res.body || NO_BODY.includes(res.status)) return res;
  let failed: unknown;
  const reader = (res.body as ReadableStream<Uint8Array>).getReader();
  const body = new ReadableStream<Uint8Array>({
    async pull(c) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const stalled = new Promise<never>((_, no) => (timer = setTimeout(() => (no(new StorageError("Network", `${host} stopped answering`)), stop()), ANSWER_MS)));
      try {
        const { done, value } = await Promise.race([reader.read(), stalled]);
        if (done) c.close();
        else c.enqueue(value);
      } catch (e) {
        failed = e instanceof Error && e.name === "AbortError" ? new StorageError("Cancelled", "request cancelled", { cause: e }) : e;
        c.error(failed);
      } finally {
        clearTimeout(timer);
      }
    },
    cancel: (why) => reader.cancel(why),
  });
  const out = new Response(body as BodyInit, { status: res.status, statusText: res.statusText, headers: res.headers });
  // Chromium says only "Failed to fetch" for a stream that failed.
  for (const name of ["arrayBuffer", "json", "text"] as const) {
    const read = out[name].bind(out) as () => Promise<never>;
    Object.defineProperty(out, name, { value: () => read().catch((e: unknown) => Promise.reject(failed ?? e)) });
  }
  return out;
}
