// The app's side of `nuocad-bridge` (compute/bridgeProtocol.ts): pairing, the health check, and a task run as a bridge
// job whose events stream back over fetch (not EventSource, which cannot send the bearer token). A cancel deletes the
// job, so the bridge stops the model call or kills the subprocess.

import { ComputeError, fetchFailure, httpError, redact } from "./errors.js";
import { bearer, Deadline, readCapped, sseEvents, toBase64 } from "./net.js";
import { BRIDGE_NAME, BRIDGE_PORT_RANGE, DEFAULT_BRIDGE_PORT, ERROR_CODES, type HealthReply, type WireError } from "./bridgeProtocol.js";
import { DEFAULT_IDLE_MS, DEFAULT_TIMEOUT_MS, type ComputeEnv, type ComputeTask, type Progress, type RunOptions, type SvgVectorizeOutput, type TaskOutput } from "./types.js";

const WHO = "the local bridge";

/** The bridge's root URL, without a trailing slash; null for something that is not an http(s) URL. */
export function bridgeRoot(url: string): string | null {
  const u = url.trim().replace(/\/+$/, "");
  return /^https?:\/\/[^/\s]+$/i.test(u) ? u : null;
}

function rootOrThrow(url: string): string {
  const r = bridgeRoot(url);
  if (!r) throw new ComputeError("not_configured", `"${url}" is not the bridge's address (like http://127.0.0.1:8765): set it in Preferences › Compute.`);
  return r;
}

/** What the bridge refused: its own `{error: {code, message}}`, else the HTTP status's meaning. */
async function refusal(res: Response, secrets: readonly string[]): Promise<ComputeError> {
  const text = await readCapped(res, 64 * 1024).catch(() => "");
  try {
    const e = (JSON.parse(text) as { error?: WireError }).error;
    if (e && ERROR_CODES.includes(e.code) && typeof e.message === "string") {
      const message = redact(e.message, secrets);
      if (e.code === "auth") return new ComputeError("auth", `${message} Pair NuoCAD with the bridge again in Preferences › Compute.`, { status: res.status });
      return new ComputeError(e.code, message, { status: res.status });
    }
  } catch {
    // not the bridge's error shape
  }
  return httpError(WHO, res.status, text, secrets);
}

async function send(env: ComputeEnv, url: string, init: RequestInit, d: Deadline, secrets: readonly string[]): Promise<Response> {
  let res: Response;
  try {
    res = await env.fetch(url, { ...init, signal: d.signal });
  } catch (e) {
    throw fetchFailure(WHO, e, d.reason, secrets);
  }
  if (!res.ok) throw await refusal(res, secrets);
  return res;
}

/** Sends the pairing code the bridge printed; answers the token to keep. */
export async function pairBridge(env: ComputeEnv, url: string, code: string, signal?: AbortSignal): Promise<string> {
  const root = rootOrThrow(url);
  const d = new Deadline(signal, 15_000, 0);
  try {
    const res = await send(env, `${root}/v1/pair`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: code.trim() }) }, d, [code]);
    const body = (await res.json().catch(() => null)) as { token?: unknown } | null;
    if (!body || typeof body.token !== "string" || body.token.length < 16) throw new ComputeError("server", "The bridge did not answer a token.");
    return body.token;
  } finally {
    d.dispose();
  }
}

/** The bridge's health (with the token: its adapters). */
export async function bridgeHealth(env: ComputeEnv, url: string, token: string, signal?: AbortSignal): Promise<HealthReply> {
  const root = rootOrThrow(url);
  const d = new Deadline(signal, 15_000, 0);
  try {
    const res = await send(env, `${root}/v1/health`, { headers: { Accept: "application/json", ...bearer(token) } }, d, [token]);
    const body = (await res.json().catch(() => null)) as HealthReply | null;
    if (!body || body.name !== BRIDGE_NAME) throw new ComputeError("server", `Something answers at ${root}, but it is not ${BRIDGE_NAME}.`);
    return body;
  } finally {
    d.dispose();
  }
}

/** Where nuocad-bridge answers when `url` does not (V9 of the agent-views plan): the bridge takes the next free port of
 *  a short range when its own is taken, and a page cannot read the file that names it, so the app asks each port of
 *  that range for `/v1/health` (no token) and answers the first that names nuocad-bridge, or null. Only on this
 *  computer's loopback, from the address's port (or the default) on. */
export async function findBridge(env: ComputeEnv, url: string, signal?: AbortSignal): Promise<string | null> {
  const root = bridgeRoot(url);
  const m = root ? /^http:\/\/(127\.0\.0\.1|localhost)(?::(\d+))?$/i.exec(root) : null;
  const host = m?.[1] ?? "127.0.0.1";
  const first = m?.[2] ? Number(m[2]) : DEFAULT_BRIDGE_PORT;
  const candidates = Array.from({ length: BRIDGE_PORT_RANGE }, (_, i) => first + i)
    .filter((p) => p <= 65535)
    .map((p) => `http://${host}:${p}`)
    .filter((c) => c !== root);
  const ask = async (candidate: string): Promise<boolean> => {
    const d = new Deadline(signal, 2000, 0);
    try {
      const res = await env.fetch(`${candidate}/v1/health`, { headers: { Accept: "application/json" }, signal: d.signal, cache: "no-store" });
      if (!res.ok) return false;
      const body = (await res.json().catch(() => null)) as { name?: unknown } | null;
      return body?.name === BRIDGE_NAME;
    } catch {
      return false;
    } finally {
      d.dispose();
    }
  };
  const answers = await Promise.all(candidates.map(ask));
  return candidates[answers.indexOf(true)] ?? null;
}

/** A link that opens the bridge's MCP debug window once (docs/plans/2026-12-18-agent-views.md, step V1). */
export async function bridgeDebugLink(env: ComputeEnv, url: string, token: string, signal?: AbortSignal): Promise<string> {
  const root = rootOrThrow(url);
  const d = new Deadline(signal, 15_000, 0);
  try {
    const res = await send(env, `${root}/v1/debug/link`, { method: "POST", headers: { Accept: "application/json", ...bearer(token) } }, d, [token]);
    const body = (await res.json().catch(() => null)) as { url?: unknown } | null;
    // Only a page of the bridge itself is opened, whatever it answered.
    if (typeof body?.url !== "string" || !/^http:\/\/(127\.0\.0\.1|localhost):\d+\/debug#code=[\w-]+$/.test(body.url)) throw new ComputeError("server", "The bridge did not answer a debug link (an older bridge?).");
    return body.url;
  } finally {
    d.dispose();
  }
}

/** A task's input as the wire carries it (bytes as base64). */
export function wireInput(task: ComputeTask): Record<string, unknown> {
  if (task.kind === "svg.vectorize") {
    const i = task.input as { image: Uint8Array; temperature?: number; maxTokens?: number };
    return { image_base64: toBase64(i.image), ...(i.temperature !== undefined ? { temperature: i.temperature } : {}), ...(i.maxTokens !== undefined ? { max_tokens: i.maxTokens } : {}) };
  }
  return { ...task.input };
}

/** A job's result as the wire carries it, as the task's output: `svg.vectorize`'s checked and given its meta; another
 *  kind's as it came. Also how the desktop edition reads a local program's result (src/electron/compute.ts). */
export function wireOutput<T extends ComputeTask>(task: T, result: unknown, provider: SvgVectorizeOutput["meta"]["provider"], elapsedMs: number): TaskOutput<T> {
  if (task.kind !== "svg.vectorize") return result as TaskOutput<T>;
  const r = result as { svg?: unknown; meta?: { model?: unknown; tokens?: unknown; takes?: unknown } } | null;
  if (!r || typeof r.svg !== "string") throw new ComputeError("malformed", "The result holds no SVG.");
  const out: SvgVectorizeOutput = {
    svg: r.svg,
    meta: { provider, model: typeof r.meta?.model === "string" ? r.meta.model : "Unlimited-SVG", tokens: typeof r.meta?.tokens === "number" ? r.meta.tokens : null, takes: typeof r.meta?.takes === "number" ? r.meta.takes : 1, elapsedMs },
  };
  return out as TaskOutput<T>;
}

/** Runs `task` as a bridge job and follows its events to the result. */
export async function runOnBridge<T extends ComputeTask>(env: ComputeEnv, url: string, token: string, task: T, opts: RunOptions = {}): Promise<TaskOutput<T>> {
  const root = rootOrThrow(url);
  if (!token) throw new ComputeError("auth", "NuoCAD is not paired with the bridge: pair it in Preferences › Compute (the bridge prints the code when it starts).");
  const secrets = [token];
  const now = env.now ?? (() => Date.now());
  const started = now();
  const d = new Deadline(opts.signal, opts.timeoutMs ?? DEFAULT_TIMEOUT_MS, opts.idleMs ?? DEFAULT_IDLE_MS);
  let id: string | null = null;
  const auth = bearer(token);
  try {
    opts.onProgress?.({ phase: "upload", message: "Sending the task to the local bridge…" });
    const made = await send(env, `${root}/v1/jobs`, { method: "POST", headers: { "Content-Type": "application/json", ...auth }, body: JSON.stringify({ kind: task.kind, input: wireInput(task) }) }, d, secrets);
    const job = (await made.json().catch(() => null)) as { id?: unknown } | null;
    if (!job || typeof job.id !== "string") throw new ComputeError("server", "The bridge did not answer a job id.");
    id = job.id;
    const events = await send(env, `${root}/v1/jobs/${encodeURIComponent(id)}/events`, { headers: { Accept: "text/event-stream", ...auth } }, d, secrets);
    if (!events.body) throw new ComputeError("server", "The bridge sent no event stream.");
    d.touch();
    let result: unknown, ended = false;
    try {
      for await (const ev of sseEvents(events.body, () => d.touch())) {
        let data: unknown;
        try {
          data = JSON.parse(ev.data);
        } catch {
          continue;
        }
        if (ev.event === "status") {
          const s = data as { status?: string; position?: number };
          if (s.status === "queued") opts.onProgress?.({ phase: "queued", message: s.position ? `Queued on the bridge (${s.position} ahead)…` : "Queued on the bridge…" });
          else if (s.status === "running") opts.onProgress?.({ phase: "running", message: "Running on the bridge…" });
        } else if (ev.event === "progress") opts.onProgress?.(data as Progress);
        else if (ev.event === "error") {
          const e = data as WireError;
          ended = true;
          id = null; // the job is over: nothing to cancel
          throw new ComputeError(ERROR_CODES.includes(e.code) ? e.code : "server", redact(String(e.message ?? "the job failed"), secrets));
        } else if (ev.event === "result") {
          result = data;
          ended = true;
          id = null;
          break;
        }
      }
    } catch (e) {
      if (e instanceof ComputeError) throw e;
      throw fetchFailure(WHO, e, d.reason, secrets);
    }
    d.check();
    if (!ended) throw new ComputeError("server", "The bridge's event stream ended before the job did.", { retryable: true });
    return wireOutput(task, result, "bridge", now() - started);
  } finally {
    d.dispose();
    // Cancelled, timed out or failed on this side while the job still runs: stop it on the bridge (not awaited by the
    // caller's error, and never thrown).
    if (id !== null) void env.fetch(`${root}/v1/jobs/${encodeURIComponent(id)}`, { method: "DELETE", headers: auth }).catch(() => undefined);
  }
}
