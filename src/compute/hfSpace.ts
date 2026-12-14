// `svg.vectorize` through a Hugging Face Space's HTTP API (compute/types.ts): the public demo Space of Unlimited-SVG,
// `akhaliq/Unlimited-SVG-ZeroGPU` (linked from the model's README; its API read 2026-12-13 from /gradio_api/info and its
// app.py). It is a gradio.Server app on ZeroGPU:
//
//   POST /upload                          the picture as the raw body → {"url", "path"} (a path on the Space)
//   POST /gradio_api/call/v2/generate     {image_path, temperature, max_tokens, partial_svg} → {"event_id"}
//   GET  /gradio_api/call/v2/generate/<event_id>   server-sent events: `generating` and `complete` carry
//        ["<json>"], one JSON text per yield: {"add": text, "tokens": n} while it writes, {"done": true, "tokens",
//        "limit", "prompt_tokens"} at the end of a call, or {"error": text}; `error` (data null on a dropped stream,
//        else gradio's message: ZeroGPU's quota refusals come this way); `heartbeat` while it queues.
//
// One call runs inside one ZeroGPU window (about 120 s), so a long drawing ends a call without `</svg>`; the next call
// sends what was written so far as `partial_svg` and the model continues it (the Space's own page chains calls the same
// way, and follows the model when it starts the drawing again instead). The HF token goes as a bearer header on every
// request: Hugging Face then bills the GPU time to that account's quota instead of the anonymous per-IP one. Free,
// queued, and liable to change: the Space is someone's demo.

import { ComputeError, fetchFailure, httpError, redact } from "./errors.js";
import { bearer, Deadline, readCapped, sseEvents } from "./net.js";
import { MAX_ANSWER_CHARS } from "./openaiChat.js";
import { DEFAULT_IDLE_MS, DEFAULT_TIMEOUT_MS, UNLIMITED_SVG_MAX_TOKENS, type ComputeEnv, type RunOptions, type SvgVectorizeInput, type SvgVectorizeOutput } from "./types.js";
import { extractSvg } from "./extract.js";

/** The Space the model's README links (2026-12-13). */
export const DEFAULT_SPACE = "akhaliq/Unlimited-SVG-ZeroGPU";
/** Calls one drawing may take before it is given up (the Space's page has no cap; a runaway would drain the quota). */
export const MAX_TAKES = 16;
/** Times the model may start the drawing again in a continuation before it is given up (the Space's page stops at 10). */
export const MAX_RESTARTS = 5;
/** The Space refuses uploads over 32 MB. */
export const MAX_UPLOAD_BYTES = 32 * 2 ** 20;

/** A Space's address: `owner/name` becomes `https://owner-name.hf.space` (lower case, other characters as `-`), and so does its huggingface.co page; another URL is
 *  kept as given. Null for anything else. */
export function spaceUrl(space: string): string | null {
  const s = space.trim().replace(/\/+$/, "");
  const m = /^(?:https?:\/\/huggingface\.co\/spaces\/)?([A-Za-z0-9][\w.-]*)\/([A-Za-z0-9][\w.-]*)$/.exec(s);
  if (!m) return /^https?:\/\//i.test(s) ? s : null;
  return `https://${`${m[1]}-${m[2]}`.toLowerCase().replace(/[^a-z0-9-]/g, "-")}.hf.space`;
}

/** One payload of the stream: gradio wraps each yield as a one-element JSON array holding the JSON text. */
export function spacePayload(data: string): { add?: string; tokens?: number; done?: boolean; limit?: number; error?: string } | null {
  try {
    const outer = JSON.parse(data) as unknown;
    const inner = Array.isArray(outer) ? outer[0] : outer;
    const v = typeof inner === "string" ? (JSON.parse(inner) as unknown) : inner;
    return v && typeof v === "object" ? (v as { add?: string; tokens?: number; done?: boolean; error?: string }) : null;
  } catch {
    return null;
  }
}

/** The error a Space's `error` event (or `{"error"}` payload) names. */
export function spaceError(who: string, said: string, secrets: readonly string[]): ComputeError {
  const text = redact(said, secrets).slice(0, 300);
  if (/quota|exceeded|GPU (time|minutes)|too many|rate.?limit/i.test(text)) return new ComputeError("quota", `${who} is out of GPU quota: ${text} A Hugging Face token in Preferences › Compute bills your own account's ZeroGPU minutes; or wait, or use an Endpoint or the local bridge.`, { retryable: true });
  if (/sign.?in|log.?in|unauthori[sz]ed|token/i.test(text)) return new ComputeError("auth", `${who} refused the request: ${text} Check the token in Preferences › Compute.`);
  return new ComputeError("server", `${who} failed: ${text}`, { retryable: true });
}

interface Take {
  raw: string;
  tokens: number;
  done: boolean;
}

export async function vectorizeSpace(env: ComputeEnv, space: string, token: string, input: SvgVectorizeInput, opts: RunOptions = {}): Promise<SvgVectorizeOutput> {
  const host = spaceUrl(space);
  const who = `the Space ${space.trim()}`;
  if (!host) throw new ComputeError("not_configured", `"${space}" is not a Space id (owner/name) or URL: set it in Preferences › Compute.`);
  if (input.image.length > MAX_UPLOAD_BYTES) throw new ComputeError("too_large", "The picture is over the Space's 32 MB upload limit.");
  const now = env.now ?? (() => Date.now());
  const started = now();
  const secrets = [token];
  const d = new Deadline(opts.signal, opts.timeoutMs ?? DEFAULT_TIMEOUT_MS, opts.idleMs ?? DEFAULT_IDLE_MS);
  const call = async (url: string, init: RequestInit): Promise<Response> => {
    let res: Response;
    try {
      res = await env.fetch(url, { ...init, headers: { ...(init.headers as Record<string, string>), ...bearer(token) }, signal: d.signal });
    } catch (e) {
      throw fetchFailure(who, e, d.reason, secrets);
    }
    if (!res.ok) throw httpError(who, res.status, await readCapped(res, 64 * 1024).catch(() => ""), secrets);
    return res;
  };
  try {
    opts.onProgress?.({ phase: "upload", message: `Uploading the picture to ${who}…` });
    const up = (await (await call(`${host}/upload`, { method: "POST", headers: { "Content-Type": "image/png" }, body: input.image as BodyInit })).json().catch(() => null)) as { path?: unknown } | null;
    if (!up || typeof up.path !== "string") throw new ComputeError("server", `${who} did not say where it stored the picture: its API may have changed.`);
    const imagePath = up.path;

    const all: Take = { raw: "", tokens: 0, done: false };
    let restarts = 0, dropped = 0, takes = 0;
    while (takes < MAX_TAKES) {
      takes++;
      const partial = all.raw;
      opts.onProgress?.({ phase: takes === 1 ? "queued" : "continuing", message: takes === 1 ? `Waiting for a GPU on ${who}…` : `Continuing the drawing (call ${takes})…`, tokens: all.tokens, chars: all.raw.length });
      const body = { image_path: imagePath, temperature: input.temperature ?? 0, max_tokens: input.maxTokens ?? UNLIMITED_SVG_MAX_TOKENS, partial_svg: partial };
      const queued = (await (await call(`${host}/gradio_api/call/v2/generate`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })).json().catch(() => null)) as { event_id?: unknown } | null;
      if (!queued || typeof queued.event_id !== "string") throw new ComputeError("server", `${who} did not start the call (no event id): its API may have changed.`);
      const events = await call(`${host}/gradio_api/call/v2/generate/${encodeURIComponent(queued.event_id)}`, { headers: { Accept: "text/event-stream" } });
      if (!events.body) throw new ComputeError("server", `${who} sent no stream.`);
      let takeChars = 0, ended = false, lost = false;
      try {
        for await (const ev of sseEvents(events.body, () => d.touch())) {
          if (ev.event === "heartbeat") continue;
          if (ev.event === "error") {
            const said = ev.data && ev.data !== "null" ? (spacePayload(ev.data)?.error ?? safeString(ev.data)) : null;
            if (said) throw spaceError(who, said, secrets);
            lost = true; // the stream dropped (the Space restarted, or its event store lost the call)
            break;
          }
          if (ev.event !== "generating" && ev.event !== "complete") continue;
          const p = spacePayload(ev.data);
          if (!p) continue;
          if (p.error) throw spaceError(who, p.error, secrets);
          if (p.add) {
            // A continuation that starts the drawing again: follow the fresh attempt (the Space's own page does).
            if (partial && takeChars < 400 && p.add.includes("<svg") && all.raw.includes("<svg")) {
              if (++restarts > MAX_RESTARTS) throw new ComputeError("malformed", `The model started the drawing again ${restarts} times instead of continuing it: stopped so the GPU quota is not drained. Try again, or use an Endpoint.`);
              all.raw = "";
            }
            all.raw += p.add;
            if (all.raw.length > MAX_ANSWER_CHARS) throw new ComputeError("too_large", "The model's answer grew past 16 MB: stopped.");
            takeChars += p.add.length;
            all.tokens++;
            opts.onProgress?.({ phase: "streaming", message: `${who} is drawing${takes > 1 ? ` (call ${takes})` : ""}…`, tokens: all.tokens, chars: all.raw.length });
          }
          if (p.done) {
            ended = true;
            break;
          }
        }
      } catch (e) {
        if (e instanceof ComputeError) throw e;
        throw fetchFailure(who, e, d.reason, secrets);
      }
      d.check();
      if (extractSvg(all.raw)) break;
      if ((lost || !ended) && takeChars === 0) {
        // Two dropped streams in a row with nothing new: give up rather than loop (each call is GPU quota). A dropped
        // stream that added to the drawing is progress: the next call continues it.
        if (++dropped >= 2) throw new ComputeError("server", `${who} dropped the stream ${dropped} times. Check the Space is running, and try again.`, { retryable: true });
      } else dropped = 0;
    }
    const svg = extractSvg(all.raw);
    if (!svg) {
      if (takes >= MAX_TAKES) throw new ComputeError("malformed", `The drawing was not finished after ${MAX_TAKES} calls: try a smaller part of the picture, or an Endpoint.`);
      throw new ComputeError("malformed", "The model's answer holds no complete <svg> drawing.");
    }
    return { svg, meta: { provider: "hfSpace", model: "baidu/Unlimited-SVG", tokens: all.tokens || null, takes, elapsedMs: now() - started } };
  } finally {
    d.dispose();
  }
}

function safeString(data: string): string {
  try {
    const v = JSON.parse(data) as unknown;
    return typeof v === "string" ? v : data;
  } catch {
    return data;
  }
}

/** Whether the Space answers (its /api/status, else gradio's /gradio_api/info): what it said, or the error. */
export async function checkSpace(env: ComputeEnv, space: string, token: string, signal?: AbortSignal): Promise<string> {
  const host = spaceUrl(space);
  const who = `the Space ${space.trim()}`;
  if (!host) throw new ComputeError("not_configured", `"${space}" is not a Space id (owner/name) or URL.`);
  const d = new Deadline(signal, 30_000, 0);
  try {
    let res: Response;
    try {
      res = await env.fetch(`${host}/gradio_api/info`, { headers: { Accept: "application/json", ...bearer(token) }, signal: d.signal });
    } catch (e) {
      throw fetchFailure(who, e, d.reason, [token]);
    }
    const text = await readCapped(res, 512 * 1024).catch(() => "");
    if (!res.ok) throw httpError(who, res.status, text, [token]);
    let named: string[] = [];
    try {
      named = Object.keys((JSON.parse(text) as { named_endpoints?: Record<string, unknown> }).named_endpoints ?? {});
    } catch {
      // not gradio's info
    }
    if (!named.includes("/generate")) throw new ComputeError("server", `${who} answers, but has no /generate endpoint${named.length ? ` (it has ${named.join(", ")})` : ""}: it is not the Unlimited-SVG demo, or its API changed.`);
    return `${who} answers and offers /generate.`;
  } finally {
    d.dispose();
  }
}
