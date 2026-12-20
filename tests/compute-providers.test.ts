// The compute host's providers (src/compute/; docs/compute-bridge.md) over a stand-in fetch, offline: the HF Endpoint's
// OpenAI-compatible request as the model card's infer_vllm.py makes it, its streamed answer, the HF Space's Gradio flow
// (upload, call, server-sent events, continuation calls) in the wire format the Space sent on 2026-12-13, every error
// class with its message, cancellation and the time limits.

import { describe, expect, it } from "vitest";
import { ComputeError, redact } from "../src/compute/errors.js";
import { createComputeHost } from "../src/compute/host.js";
import { chatCompletionsUrl, MAX_ANSWER_CHARS, vectorizeOpenAiChat, type OpenAiChatTarget } from "../src/compute/openaiChat.js";
import { checkSpace, spacePayload, spaceUrl, vectorizeSpace } from "../src/compute/hfSpace.js";
import { fromBase64, sseEvents, toBase64 } from "../src/compute/net.js";
import type { ComputeEnv, Progress } from "../src/compute/types.js";

const IMAGE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 250, 251, 0]);
/** A made-up Hugging Face token, put together at run time so secret scanners do not take the source for a credential. */
const TOKEN = ["hf", "abcdefghijklmnopqrstuvwxyz0123"].join("_");
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><path d="M160 160H864V864H160Z"/></svg>';

interface Call {
  readonly url: string;
  readonly init: RequestInit;
}

/** A body streamed in the given pieces, each on a later tick; it stays open after them when `open`. */
function stream(pieces: readonly string[], open = false, signal?: AbortSignal | null): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  let i = 0;
  return new ReadableStream({
    async pull(ctl) {
      await new Promise((r) => setTimeout(r, 1));
      if (i < pieces.length) return ctl.enqueue(enc.encode(pieces[i++]!));
      if (!open) return ctl.close();
      // Stays silent until the request is aborted, as a dead connection does. A request aborted before the stream fell
      // silent (a busy machine runs the caller's 10 ms timer first) fails at once: its abort event has already fired.
      await new Promise<void>((_, no) => {
        if (signal?.aborted) return no(new DOMException("aborted", "AbortError"));
        signal?.addEventListener("abort", () => no(new DOMException("aborted", "AbortError")), { once: true });
      });
    },
  });
}

const sse = (pieces: readonly string[], open = false, signal?: AbortSignal | null) => new Response(stream(pieces, open, signal), { status: 200, headers: { "Content-Type": "text/event-stream" } });
const jsonReply = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });

/** A fetch answering by `route`, keeping every call. */
function fake(route: (url: string, init: RequestInit, n: number) => Response | Promise<Response>): { env: ComputeEnv; calls: Call[] } {
  const calls: Call[] = [];
  const env: ComputeEnv = {
    fetch: (async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = String(input);
      calls.push({ url, init });
      if (init.signal?.aborted) throw new DOMException("aborted", "AbortError");
      return route(url, init, calls.length);
    }) as typeof fetch,
  };
  return { env, calls };
}

/** An OpenAI streaming answer of `text`, cut into pieces at awkward places (mid-line, CRLF). */
function chatStream(text: string, finish: string | null = "stop"): string[] {
  const chunks = [...text.matchAll(/.{1,7}/gs)].map((m) => `data: ${JSON.stringify({ choices: [{ delta: { content: m[0] }, finish_reason: null }] })}\r\n\r\n`);
  chunks.push(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: finish }] })}\n\n`, ": keep-alive\n\n", "data: [DONE]\n\n");
  const all = chunks.join("");
  // Split the whole stream at fixed widths, so events and even CRLF pairs straddle chunks.
  return [...all.matchAll(/[\s\S]{1,13}/g)].map((m) => m[0]);
}

const endpoint = (over: Partial<OpenAiChatTarget> = {}): OpenAiChatTarget => ({ baseUrl: "https://abc.us-east-1.aws.endpoints.huggingface.cloud", model: "baidu/Unlimited-SVG", token: TOKEN, who: "the HF Endpoint", provider: "hfEndpoint", ...over });

async function failure(p: Promise<unknown>): Promise<ComputeError> {
  try {
    await p;
  } catch (e) {
    if (e instanceof ComputeError) return e;
    throw e;
  }
  throw new Error("it did not fail");
}

describe("plumbing", () => {
  // Value: protects=the PNG reaches the model byte for byte (base64 both ways, every remainder length); fails_when=the
  // padding or the last group is wrong; why_new=new; seam=toBase64, fromBase64.
  it("writes and reads base64", () => {
    for (let n = 0; n < 20; n++) {
      const b = new Uint8Array(n).map((_, i) => (i * 97 + n) & 255);
      expect(toBase64(b)).toBe(Buffer.from(b).toString("base64"));
      expect([...fromBase64(toBase64(b))!]).toEqual([...b]);
    }
    expect(fromBase64("not base64!")).toBeNull();
  });

  // Value: protects=server-sent events read as the spec says: fields, multi-line data, comments, CRLF split across
  // chunks; fails_when=an event straddling chunks is lost or doubled; why_new=new; seam=sseEvents.
  it("reads server-sent events across chunk boundaries", async () => {
    const got = [];
    for await (const e of sseEvents(stream(["event: a\r", "\ndata: 1\r\ndata: 2\r\n", "\r\n: comment\n\nid: 7\ndata", ": x\n\nevent: end\n\n"]))) got.push(e);
    expect(got).toEqual([{ event: "a", data: "1\n2" }, { event: "message", data: "x", id: "7" }, { event: "end", data: "", id: "7" }]);
    // The last event id carries on to later events, as the spec says.
  });

  // Value: protects=a server cannot grow one event without end by sending `data:` lines and never the blank line that
  // ends it (each line under the line cap); fails_when=the event's lines pile up unbounded; why_new=review finding;
  // seam=sseEvents.
  it("refuses an event whose data lines add up past the cap", async () => {
    const line = `data: ${"x".repeat(10)}\n`;
    const read = async (text: string) => {
      const got = [];
      for await (const e of sseEvents(stream([text]), undefined, 32)) got.push(e);
      return got;
    };
    // The same lines as separate events are fine: the cap is per event.
    expect(await read(`${line}\n`.repeat(5))).toHaveLength(5);
    const e = await failure(read(line.repeat(5)));
    expect([e.code, e.message]).toEqual(["malformed", expect.stringMatching(/stream event too long/)]);
  });

  // Value: protects=no token reaches a message, whatever a server echoes; fails_when=a body that repeats the header
  // is shown as it came; why_new=new; seam=redact.
  it("redacts tokens", () => {
    expect(redact(`bad token ${TOKEN} (Authorization: Bearer abcdefgh12345678) and mine`, ["mine1234"])).toBe("bad token [redacted] (Authorization: [redacted]) and mine");
    expect(redact("key mine1234 here", ["mine1234"])).toBe("key [redacted] here");
  });
});

describe("HF Endpoint (OpenAI-compatible chat completions)", () => {
  // Value: protects=the request is the model card's (infer_vllm.py): one user message, the PNG as a data URL, the
  // prompt, greedy decoding with top_k 0 and repetition_penalty 1, 30000 tokens, streamed; the token as bearer;
  // fails_when=a field drifts (the model then answers differently) or the URL is built wrong; why_new=new;
  // seam=vectorizeOpenAiChat.
  it("sends the model card's request with the bearer token, and reads the streamed SVG", async () => {
    const { env, calls } = fake(() => sse(chatStream(`Here: ${SVG} that is all`)));
    const seen: Progress[] = [];
    const out = await vectorizeOpenAiChat(env, endpoint(), { image: IMAGE }, { onProgress: (p) => seen.push(p) });
    expect(out.svg).toBe(SVG);
    expect(out.meta).toMatchObject({ provider: "hfEndpoint", model: "baidu/Unlimited-SVG", takes: 1 });
    expect(out.meta.tokens).toBeGreaterThan(10);
    const [c] = calls;
    expect(c!.url).toBe("https://abc.us-east-1.aws.endpoints.huggingface.cloud/v1/chat/completions");
    expect(c!.init.method).toBe("POST");
    expect((c!.init.headers as Record<string, string>)["Authorization"]).toBe(`Bearer ${TOKEN}`);
    const body = JSON.parse(String(c!.init.body));
    expect(body).toMatchObject({ model: "baidu/Unlimited-SVG", temperature: 0, top_p: 1, max_tokens: 30000, stream: true, top_k: 0, repetition_penalty: 1 });
    expect(body.messages).toHaveLength(1);
    expect(body.messages[0].role).toBe("user");
    expect(body.messages[0].content[1]).toEqual({ type: "text", text: "<image> SVG:" });
    const url: string = body.messages[0].content[0].image_url.url;
    expect(url.startsWith("data:image/png;base64,")).toBe(true);
    expect([...fromBase64(url.slice(22))!]).toEqual([...IMAGE]);
    expect(seen.at(-1)).toMatchObject({ phase: "streaming" });
    expect(seen.some((p) => p.phase === "upload")).toBe(true);
    expect([chatCompletionsUrl("http://h:1/v1/"), chatCompletionsUrl("http://h:1/v1/chat/completions"), chatCompletionsUrl("http://h:1")]).toEqual(["http://h:1/v1/chat/completions", "http://h:1/v1/chat/completions", "http://h:1/v1/chat/completions"]);
  });

  it("takes a server that does not stream, and sends no Authorization without a token", async () => {
    const { env, calls } = fake(() => jsonReply({ choices: [{ message: { content: SVG }, finish_reason: "stop" }], usage: { completion_tokens: 31 } }));
    const out = await vectorizeOpenAiChat(env, endpoint({ token: "", temperature: undefined } as never), { image: IMAGE, temperature: 0.2, maxTokens: 500 });
    expect(out).toMatchObject({ svg: SVG, meta: { tokens: 31 } });
    expect((calls[0]!.init.headers as Record<string, string>)["Authorization"]).toBeUndefined();
    expect(JSON.parse(String(calls[0]!.init.body))).toMatchObject({ temperature: 0.2, max_tokens: 500 });
  });

  // Value: protects=each refusal becomes the error class whose message says what to do; the token is never in it;
  // fails_when=a 401 reads as a server error, a cold endpoint as a failure to retry never, or a body's echo of the
  // token is shown; why_new=new; seam=httpError, fetchFailure.
  it("names each failure", async () => {
    const cases: [() => Response | never, string, RegExp][] = [
      [() => jsonReply({ error: `Invalid credentials in Authorization header: Bearer ${TOKEN}` }, 401), "auth", /refused the token \(HTTP 401\)/],
      [() => jsonReply({ error: "Rate limit reached" }, 429), "quota", /out of quota or rate-limited/],
      [() => jsonReply({ error: "Service Unavailable: endpoint is scaled to zero, initializing" }, 503), "cold", /scaled to zero takes a few minutes/],
      [() => new Response("Bad Gateway", { status: 502 }), "server", /HTTP 502/],
      [() => jsonReply({ error: "Not Found" }, 404), "server", /Check the URL/],
      [() => jsonReply({ error: "too big" }, 413), "too_large", /too large/],
      [() => { throw new TypeError("Failed to fetch"); }, "network", /local bridge \(nuocad-bridge\)/],
      [() => sse(chatStream("I cannot draw that.")), "malformed", /without an SVG drawing/],
      [() => sse(chatStream('<svg viewBox="0 0 1024 1024"><path d="M0', "length")), "malformed", /token limit/],
      [() => sse([`data: ${JSON.stringify({ error: { message: "CUDA out of memory" } })}\n\n`]), "server", /CUDA out of memory/],
      // A 200 that is no chat completion (a proxy's login page): malformed, not a network failure to retry.
      [() => new Response("<html><body>Sign in</body></html>", { status: 200, headers: { "Content-Type": "text/html" } }), "malformed", /not a chat completion/],
    ];
    for (const [reply, code, said] of cases) {
      const { env } = fake(reply);
      const e = await failure(vectorizeOpenAiChat(env, endpoint(), { image: IMAGE }));
      expect(e.code, said.source).toBe(code);
      expect(e.message).toMatch(said);
      expect(e.message).not.toContain(TOKEN);
    }
  });

  // Value: protects=Cancel stops the call at once (the request's signal aborts) and says cancelled; a stream gone
  // silent and a run past its limit end as timeouts; fails_when=the request keeps running after Cancel, or a dead
  // stream hangs the window for ever; why_new=new; seam=Deadline.
  it("cancels, and times out a silent or overlong stream", async () => {
    let signal: AbortSignal | null | undefined;
    const ctl = new AbortController();
    const { env } = fake((_, init) => {
      signal = init.signal;
      setTimeout(() => ctl.abort(), 20);
      return sse(chatStream("<svg>").slice(0, 3), true, init.signal);
    });
    const e = await failure(vectorizeOpenAiChat(env, endpoint(), { image: IMAGE }, { signal: ctl.signal }));
    expect(e.code).toBe("cancelled");
    expect(signal?.aborted).toBe(true);

    const silent = fake((_, init) => sse(chatStream("<svg>").slice(0, 2), true, init.signal));
    expect((await failure(vectorizeOpenAiChat(silent.env, endpoint(), { image: IMAGE }, { idleMs: 40 }))).message).toMatch(/stopped answering/);
    const slow = fake((_, init) => sse([], true, init.signal));
    const t = await failure(vectorizeOpenAiChat(slow.env, endpoint(), { image: IMAGE }, { timeoutMs: 40 }));
    expect([t.code, t.message]).toEqual(["timeout", expect.stringMatching(/did not finish in time/)]);
    const before = new AbortController();
    before.abort();
    expect((await failure(vectorizeOpenAiChat(fake(() => sse([])).env, endpoint(), { image: IMAGE }, { signal: before.signal }))).code).toBe("cancelled");
  });
});

/** The Space's stream as it sent it on 2026-12-13: each yield a one-element array holding JSON text. */
const gen = (o: unknown, event = "generating") => `event: ${event}\ndata: ${JSON.stringify([JSON.stringify(o)])}\n\n`;
const pieces = (text: string) => [...text.matchAll(/.{1,9}/gs)].map((m) => gen({ add: m[0], tokens: 1 }));

/** A Space whose takes answer `takes[i]` (stream texts, in order). */
function space(takes: readonly (readonly string[])[], upload: () => Response = () => jsonReply({ url: "/uploads/x.jpg", path: "/app/uploads/x.jpg" })) {
  let take = 0;
  return fake((url, init) => {
    if (url.endsWith("/upload")) return upload();
    if (url.endsWith("/gradio_api/call/v2/generate")) return jsonReply({ event_id: `ev${++take}` });
    const m = /\/gradio_api\/call\/v2\/generate\/ev(\d+)$/.exec(url);
    if (m) return sse(takes[Number(m[1]) - 1] ?? [], false, init.signal);
    if (url.endsWith("/gradio_api/info")) return jsonReply({ named_endpoints: { "/generate": {} }, unnamed_endpoints: {} });
    return jsonReply({ detail: "Not Found" }, 404);
  });
}

describe("HF Space (Gradio)", () => {
  it("finds the Space's address from its id", () => {
    expect(spaceUrl("akhaliq/Unlimited-SVG-ZeroGPU")).toBe("https://akhaliq-unlimited-svg-zerogpu.hf.space");
    expect(spaceUrl("https://huggingface.co/spaces/some_one/My.Space")).toBe("https://some-one-my-space.hf.space");
    expect(spaceUrl("https://x.hf.space/")).toBe("https://x.hf.space");
    expect(spaceUrl("not a space")).toBeNull();
    expect(spacePayload('["{\\"add\\": \\"<svg \\", \\"tokens\\": 1}"]')).toEqual({ add: "<svg ", tokens: 1 });
  });

  // Value: protects=the Space's flow as its API is (upload the PNG, start /generate, follow its events), the token
  // on every request so ZeroGPU bills the person's account; fails_when=a step's path or body drifts, or the bearer is
  // left off one request; why_new=new; seam=vectorizeSpace.
  it("uploads the picture, starts /generate, and reads the drawing from its events", async () => {
    const { env, calls } = space([["event: heartbeat\ndata: null\n\n", ...pieces(SVG), gen({ done: true, tokens: 31, limit: 30000, prompt_tokens: 1060 }), gen({ done: true, tokens: 31 }, "complete")]]);
    const seen: Progress[] = [];
    const out = await vectorizeSpace(env, "akhaliq/Unlimited-SVG-ZeroGPU", TOKEN, { image: IMAGE }, { onProgress: (p) => seen.push(p) });
    expect(out.svg).toBe(SVG);
    expect(out.meta).toMatchObject({ provider: "hfSpace", takes: 1 });
    expect(calls.map((c) => c.url.replace("https://akhaliq-unlimited-svg-zerogpu.hf.space", ""))).toEqual(["/upload", "/gradio_api/call/v2/generate", "/gradio_api/call/v2/generate/ev1"]);
    for (const c of calls) expect((c.init.headers as Record<string, string>)["Authorization"]).toBe(`Bearer ${TOKEN}`);
    expect([...(calls[0]!.init.body as Uint8Array)]).toEqual([...IMAGE]);
    expect(JSON.parse(String(calls[1]!.init.body))).toEqual({ image_path: "/app/uploads/x.jpg", temperature: 0, max_tokens: 30000, partial_svg: "" });
    expect(seen.map((p) => p.phase)).toEqual(expect.arrayContaining(["upload", "queued", "streaming"]));
  });

  // Value: protects=a drawing longer than one ZeroGPU window: the next call continues it from what was written (as
  // the Space's page chains calls), and a continuation that starts the drawing again is followed; fails_when=the
  // partial SVG is not sent back, or the restart is appended to the old text; why_new=new; seam=vectorizeSpace.
  it("continues a drawing across calls, and follows a restart", async () => {
    const half = SVG.slice(0, 40);
    const { env, calls } = space([[...pieces(half), gen({ done: true, tokens: 5, limit: 5 })], [...pieces(SVG.slice(40)), gen({ done: true })]]);
    const out = await vectorizeSpace(env, "o/s", "", { image: IMAGE });
    expect(out).toMatchObject({ svg: SVG, meta: { takes: 2 } });
    expect(JSON.parse(String(calls[3]!.init.body)).partial_svg).toBe(half);
    expect((calls[0]!.init.headers as Record<string, string>)["Authorization"]).toBeUndefined();

    const restarted = space([[...pieces(half), gen({ done: true })], [...pieces(SVG), gen({ done: true })]]);
    expect((await vectorizeSpace(restarted.env, "o/s", "", { image: IMAGE })).svg).toBe(SVG);
  });

  // Value: protects=the Space's failures: ZeroGPU's quota refusal (an `error` event with gradio's message), the
  // app's own {"error"}, a stream that keeps dropping, an upload refused, an answer with no drawing; fails_when=a
  // quota refusal reads as a server fault (no hint about the token), or a dropping stream loops for ever;
  // why_new=new; seam=spaceError.
  it("names its failures", async () => {
    const quota = space([[`event: error\ndata: ${JSON.stringify("You have exceeded your GPU quota (60s requested vs. 12s left). Try again in 3:10:00")}\n\n`]]);
    const q = await failure(vectorizeSpace(quota.env, "o/s", TOKEN, { image: IMAGE }));
    expect([q.code, q.message]).toEqual(["quota", expect.stringMatching(/exceeded your GPU quota.*bills your own account/)]);
    const own = space([[gen({ error: "No uploaded image found — drop an image first." })]]);
    expect((await failure(vectorizeSpace(own.env, "o/s", "", { image: IMAGE }))).message).toMatch(/failed: No uploaded image found/);
    const drops = space([["event: error\ndata: null\n\n"], ["event: error\ndata: null\n\n"], ["event: error\ndata: null\n\n"], []]);
    const d = await failure(vectorizeSpace(drops.env, "o/s", "", { image: IMAGE }));
    expect([d.code, d.message]).toEqual(["server", expect.stringMatching(/dropped the stream 2 times/)]);
    expect(drops.calls.filter((c) => /\/call\/v2\/generate$/.test(c.url)).length).toBe(2); // two GPU calls, not three
    const refused = space([], () => jsonReply({ detail: "The image exceeds 32 MB." }, 413));
    expect((await failure(vectorizeSpace(refused.env, "o/s", "", { image: IMAGE }))).code).toBe("too_large");
    const unauth = space([], () => jsonReply({ error: "Invalid username or password." }, 401));
    expect((await failure(vectorizeSpace(unauth.env, "o/s", TOKEN, { image: IMAGE }))).code).toBe("auth");
    expect((await failure(vectorizeSpace(space([]).env, "nonsense", "", { image: IMAGE }))).code).toBe("not_configured");
    expect(await checkSpace(space([]).env, "o/s", "")).toMatch(/offers \/generate/);
  });

  // Value: protects=the Space's drawing is capped as the Endpoint's answer is (16 MB over all its calls), so a model
  // that never closes the SVG cannot grow the text without end; fails_when=the adds pile up unbounded; why_new=review
  // finding; seam=vectorizeSpace.
  it("stops a drawing that grows past the answer cap", async () => {
    // One 1 MB `add` event, sent again and again: each event stays small, their sum passes the cap.
    const chunk = new TextEncoder().encode(gen({ add: "a".repeat(2 ** 20), tokens: 1 }));
    let sent = 0;
    const { env } = fake((url) => {
      if (url.endsWith("/upload")) return jsonReply({ path: "/p" });
      if (url.endsWith("/generate")) return jsonReply({ event_id: "e" });
      const body = new ReadableStream<Uint8Array>({ pull: (ctl) => (sent++ < 2 * MAX_ANSWER_CHARS / 2 ** 20 ? ctl.enqueue(chunk) : ctl.close()) });
      return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
    });
    const e = await failure(vectorizeSpace(env, "o/s", "", { image: IMAGE }));
    expect([e.code, e.message]).toEqual(["too_large", expect.stringMatching(/grew past 16 MB/)]);
    expect(sent).toBeLessThan(2 * MAX_ANSWER_CHARS / 2 ** 20); // stopped at the cap, not at the stream's end
  });

  it("cancels a queued call", async () => {
    const ctl = new AbortController();
    const { env } = fake((url, init) => {
      if (url.endsWith("/upload")) return jsonReply({ path: "/p" });
      if (url.endsWith("/generate")) return jsonReply({ event_id: "e" });
      setTimeout(() => ctl.abort(), 10);
      return sse(["event: heartbeat\ndata: null\n\n"], true, init.signal);
    });
    expect((await failure(vectorizeSpace(env, "o/s", "", { image: IMAGE }, { signal: ctl.signal }))).code).toBe("cancelled");
  });
});

describe("the host", () => {
  // Value: protects=a provider not set up says what is missing; the cloud providers refuse an aero task (the bridge
  // runs those); fails_when=an empty URL becomes a network error, or an aero task reaches a model; why_new=new;
  // seam=createComputeHost.
  it("refuses a provider not set up, and aero tasks off the bridge", async () => {
    const { env } = fake(() => jsonReply({}));
    expect((await failure(createComputeHost({ kind: "hfEndpoint", baseUrl: " ", model: "m", token: "" }, env).run({ kind: "svg.vectorize", input: { image: IMAGE } }))).code).toBe("not_configured");
    expect((await failure(createComputeHost({ kind: "bridge", url: "http://127.0.0.1:8765", token: "" }, env).run({ kind: "svg.vectorize", input: { image: IMAGE } }))).code).toBe("auth");
    const aero = await failure(createComputeHost({ kind: "hfSpace", space: "o/s", token: "" }, env).run({ kind: "aero.polar", input: { alpha: [0, 5] } }));
    expect([aero.code, aero.message]).toEqual(["unsupported", expect.stringContaining("local bridge")]);
    expect(createComputeHost({ kind: "hfSpace", space: "o/s", token: "" }, env).describe()).toBe("HF Space o/s");
  });
});
