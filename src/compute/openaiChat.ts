// `svg.vectorize` over an OpenAI-compatible chat completions API (compute/types.ts): a dedicated Hugging Face Inference
// Endpoint running vLLM, or the README's local `vllm serve baidu/Unlimited-SVG` behind the bridge's openai-chat adapter.
// The request is the model card's (infer_vllm.py): one user message with the padded picture as a PNG data URL and the
// prompt, greedy decoding, streamed so progress shows and a long answer keeps the connection busy.

import { ComputeError, fetchFailure, httpError } from "./errors.js";
import { bearer, Deadline, readCapped, sseEvents, toBase64 } from "./net.js";
import { DEFAULT_IDLE_MS, DEFAULT_TIMEOUT_MS, UNLIMITED_SVG_MAX_TOKENS, UNLIMITED_SVG_PROMPT, type ComputeEnv, type ProviderKind, type RunOptions, type SvgVectorizeInput, type SvgVectorizeOutput } from "./types.js";
import { extractSvg } from "./extract.js";

/** The most text an answer may have (30000 tokens of SVG are a few hundred kB). */
export const MAX_ANSWER_CHARS = 16 * 2 ** 20;

export interface OpenAiChatTarget {
  /** The server's URL: its root, its `/v1`, or the full `/v1/chat/completions`. */
  readonly baseUrl: string;
  readonly model: string;
  readonly token: string;
  /** How messages name it ("the HF Endpoint", "the local vLLM server"). */
  readonly who: string;
  readonly provider: ProviderKind;
}

/** `/v1/chat/completions` under a server's URL, however much of it was given. */
export function chatCompletionsUrl(base: string): string {
  const b = base.trim().replace(/\/+$/, "");
  if (/\/chat\/completions$/.test(b)) return b;
  if (/\/v1$/.test(b)) return `${b}/chat/completions`;
  return `${b}/v1/chat/completions`;
}

/** `/v1/models` under the same server (a cheap check that it answers and takes the token). */
export function modelsUrl(base: string): string {
  return chatCompletionsUrl(base).replace(/\/chat\/completions$/, "/models");
}

/** The request body (infer_vllm.py's, `extra_body` merged in as the OpenAI client does). */
export function chatRequest(model: string, input: SvgVectorizeInput): Record<string, unknown> {
  return {
    model,
    messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: `data:image/png;base64,${toBase64(input.image)}` } }, { type: "text", text: UNLIMITED_SVG_PROMPT }] }],
    temperature: input.temperature ?? 0,
    top_p: 1,
    max_tokens: input.maxTokens ?? UNLIMITED_SVG_MAX_TOKENS,
    stream: true,
    top_k: 0,
    repetition_penalty: 1,
  };
}

/** The model's SVG from its whole answer, or the malformed-output error. */
export function svgOfAnswer(raw: string, finish: string | null): string {
  const svg = extractSvg(raw);
  if (svg) return svg;
  if (finish === "length" || raw.includes("<svg")) throw new ComputeError("malformed", "The model stopped before it closed the SVG (it reached its token limit). Try a smaller or simpler part of the picture.");
  throw new ComputeError("malformed", `The model answered without an SVG drawing${raw.trim() ? ` ("${raw.trim().slice(0, 80)}…")` : ""}.`);
}

export async function vectorizeOpenAiChat(env: ComputeEnv, t: OpenAiChatTarget, input: SvgVectorizeInput, opts: RunOptions = {}): Promise<SvgVectorizeOutput> {
  const now = env.now ?? (() => Date.now());
  const started = now();
  const d = new Deadline(opts.signal, opts.timeoutMs ?? DEFAULT_TIMEOUT_MS, opts.idleMs ?? DEFAULT_IDLE_MS);
  const secrets = [t.token];
  try {
    opts.onProgress?.({ phase: "upload", message: `Sending the picture to ${t.who}…` });
    let res: Response;
    try {
      res = await env.fetch(chatCompletionsUrl(t.baseUrl), {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "text/event-stream, application/json", ...bearer(t.token) },
        body: JSON.stringify(chatRequest(t.model, input)),
        signal: d.signal,
      });
    } catch (e) {
      throw fetchFailure(t.who, e, d.reason, secrets);
    }
    if (!res.ok) throw httpError(t.who, res.status, await readCapped(res, 64 * 1024).catch(() => ""), secrets);
    opts.onProgress?.({ phase: "running", message: `${t.who} is reading the picture…` });
    d.touch();
    let raw = "", tokens = 0, finish: string | null = null;
    const type = res.headers.get("content-type") ?? "";
    try {
      if (!type.includes("text/event-stream") || !res.body) {
        // A server that does not stream answers the whole completion at once.
        const body = JSON.parse(await readCapped(res, MAX_ANSWER_CHARS)) as { choices?: { message?: { content?: string }; finish_reason?: string }[]; usage?: { completion_tokens?: number } };
        raw = body.choices?.[0]?.message?.content ?? "";
        finish = body.choices?.[0]?.finish_reason ?? null;
        tokens = body.usage?.completion_tokens ?? 0;
      } else {
        for await (const ev of sseEvents(res.body, () => d.touch())) {
          if (ev.data === "[DONE]") break;
          let chunk: { choices?: { delta?: { content?: string | null }; finish_reason?: string | null }[]; error?: unknown; usage?: { completion_tokens?: number } | null };
          try {
            chunk = JSON.parse(ev.data);
          } catch {
            continue; // a keep-alive or a line this client does not know
          }
          if (chunk.error) throw httpError(t.who, 500, JSON.stringify(chunk), secrets);
          const add = chunk.choices?.[0]?.delta?.content ?? "";
          finish = chunk.choices?.[0]?.finish_reason ?? finish;
          if (chunk.usage?.completion_tokens) tokens = chunk.usage.completion_tokens;
          if (add) {
            raw += add;
            tokens++;
            if (raw.length > MAX_ANSWER_CHARS) throw new ComputeError("too_large", "The model's answer grew past 16 MB: stopped.");
            opts.onProgress?.({ phase: "streaming", message: `${t.who} is drawing…`, tokens, chars: raw.length });
          }
        }
      }
    } catch (e) {
      if (e instanceof ComputeError) throw e;
      if (d.reason) throw fetchFailure(t.who, e, d.reason, secrets);
      if (e instanceof SyntaxError) throw new ComputeError("malformed", `${t.who} answered something that is not a chat completion.`);
      throw fetchFailure(t.who, e, null, secrets);
    }
    d.check();
    return { svg: svgOfAnswer(raw, finish), meta: { provider: t.provider, model: t.model, tokens: tokens || null, takes: 1, elapsedMs: now() - started } };
  } finally {
    d.dispose();
  }
}

/** Whether the server answers `/v1/models` with the token: the models it serves, or the error. */
export async function checkOpenAiChat(env: ComputeEnv, t: OpenAiChatTarget, signal?: AbortSignal): Promise<string> {
  const d = new Deadline(signal, 20_000, 0);
  try {
    let res: Response;
    try {
      res = await env.fetch(modelsUrl(t.baseUrl), { headers: { Accept: "application/json", ...bearer(t.token) }, signal: d.signal });
    } catch (e) {
      throw fetchFailure(t.who, e, d.reason, [t.token]);
    }
    const text = await readCapped(res, 256 * 1024).catch(() => "");
    if (!res.ok) throw httpError(t.who, res.status, text, [t.token]);
    let ids: string[] = [];
    try {
      ids = ((JSON.parse(text) as { data?: { id?: string }[] }).data ?? []).map((m) => m.id ?? "").filter(Boolean);
    } catch {
      // a server without the list still answered
    }
    if (ids.length && !ids.includes(t.model)) return `${t.who} answers, but serves ${ids.join(", ")}, not ${t.model}: set the model name to one of them.`;
    return `${t.who} answers${ids.length ? ` and serves ${t.model}` : ""}.`;
  } finally {
    d.dispose();
  }
}
