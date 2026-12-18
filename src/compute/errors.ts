// The compute host's errors (compute/types.ts): one class with a typed code, each with a message for the person at the
// screen that says what happened and what to do. Messages never carry a token: every text that came from a server passes
// through `redact` first.

import { errorText } from "../util/error.js";

export type ComputeErrorCode =
  /** No provider is set up (Preferences › Compute). */
  | "not_configured"
  /** The token was refused (401, 403), or the bridge is not paired. */
  | "auth"
  /** Out of quota or rate-limited (429, 402, ZeroGPU's daily minutes). */
  | "quota"
  /** The endpoint is scaled to zero or still starting (503 while it wakes). */
  | "cold"
  | "timeout"
  | "cancelled"
  /** The answer is not what the model should write: no `<svg>`, cut off, or not XML. */
  | "malformed"
  /** The request never got an answer: offline, a wrong address, or the browser blocked it (CORS, Local Network Access). */
  | "network"
  /** The provider does not run this kind of task. */
  | "unsupported"
  /** The input is over a size limit. */
  | "too_large"
  /** Any other refusal by the far side (404, 500, a Space's own error). */
  | "server";

export class ComputeError extends Error {
  override readonly name = "ComputeError";
  constructor(
    readonly code: ComputeErrorCode,
    message: string,
    readonly detail: { readonly status?: number; readonly retryable?: boolean } = {},
  ) {
    super(message);
  }
}

export const isComputeError = (e: unknown): e is ComputeError => e instanceof ComputeError;

/** A token as Hugging Face writes them, or a bearer header: never shown, whatever a server echoes. */
const SECRET_SHAPES = [/\bhf_[A-Za-z0-9]{8,}\b/g, /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, /\bnbt_[A-Za-z0-9_-]{8,}\b/g];

/** `text` with every secret in `secrets` and every token-shaped string replaced by `[redacted]`. */
export function redact(text: string, secrets: readonly string[] = []): string {
  let out = text;
  for (const s of secrets) if (s && s.length >= 4) out = out.split(s).join("[redacted]");
  for (const re of SECRET_SHAPES) out = out.replace(re, "[redacted]");
  return out;
}

/** A short excerpt of a server's reply for a message: its `error` / `message` / `detail` field when it is JSON, else its
 *  text, on one line, at most `max` characters, redacted. */
export function replyExcerpt(body: string, secrets: readonly string[] = [], max = 240): string {
  let text = body.trim();
  try {
    const v = JSON.parse(text) as unknown;
    const pick = (o: unknown): string | null => {
      if (typeof o === "string") return o;
      if (o && typeof o === "object") {
        const r = o as Record<string, unknown>;
        for (const k of ["error", "message", "detail", "msg"]) {
          const got = pick(r[k]);
          if (got) return got;
        }
      }
      return null;
    };
    text = pick(v) ?? text;
  } catch {
    // not JSON: the text itself
  }
  text = redact(text.replace(/\s+/g, " "), secrets);
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** The error an HTTP refusal is, by its status and what the body says, for a provider named `who`. */
export function httpError(who: string, status: number, body: string, secrets: readonly string[] = []): ComputeError {
  const said = replyExcerpt(body, secrets);
  const tail = said ? `: ${said}` : "";
  const coldWords = /scal(ed|ing) to zero|initiali[sz]ing|is (currently )?loading|starting|paused|not (yet )?ready|cold/i;
  if (status === 401 || status === 403)
    return new ComputeError("auth", `${who} refused the token (HTTP ${status})${tail}. Check the token in Preferences › Compute: a Hugging Face token needs read access, and an Endpoint's own permissions.`, { status });
  if (status === 402 || status === 429 || /quota|rate.?limit|too many requests/i.test(said))
    return new ComputeError("quota", `${who} is out of quota or rate-limited (HTTP ${status})${tail}. Wait and try again, use a token with more quota, or switch to another provider.`, { status, retryable: true });
  if ((status === 502 || status === 503 || status === 504) && (coldWords.test(said) || status === 503))
    return new ComputeError("cold", `${who} is not ready (HTTP ${status})${tail}. An endpoint scaled to zero takes a few minutes to wake: try again shortly.`, { status, retryable: true });
  if (status === 413) return new ComputeError("too_large", `${who} refused the picture as too large (HTTP 413)${tail}.`, { status });
  if (status === 404) return new ComputeError("server", `${who} has nothing at that address (HTTP 404)${tail}. Check the URL (and the model name) in Preferences › Compute.`, { status });
  return new ComputeError("server", `${who} answered HTTP ${status}${tail}.`, { status, retryable: status >= 500 });
}

/** The error a `fetch` that threw is: cancelled, timed out, or no answer at all, which in a browser is also what a CORS
 *  or Local Network Access block looks like. */
export function fetchFailure(who: string, e: unknown, why: "cancelled" | "timeout" | "idle" | null, secrets: readonly string[] = []): ComputeError {
  if (e instanceof ComputeError) return e;
  if (why === "cancelled") return new ComputeError("cancelled", "Cancelled.");
  if (why === "timeout") return new ComputeError("timeout", `${who} did not finish in time. A long drawing can take many minutes: try again, or a smaller part of the picture.`, { retryable: true });
  if (why === "idle") return new ComputeError("timeout", `${who} stopped answering mid-way (no data for minutes). Try again.`, { retryable: true });
  const said = redact(errorText(e), secrets);
  return new ComputeError(
    "network",
    `Could not reach ${who} (${said}). Check the address and that it is running. If the browser blocked the request (CORS, or Chrome's Local Network Access), run the local bridge (nuocad-bridge) and choose "Local bridge" in Preferences › Compute.`,
    { retryable: true },
  );
}
