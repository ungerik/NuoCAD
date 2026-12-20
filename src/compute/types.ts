// The compute host (docs/plans/2026-12-13-plan-scans.md, P6; docs/compute-bridge.md): one interface through which the app
// runs work too heavy for the browser (a vision model, later Wingwright's aerodynamics), whatever runs it: a Hugging Face
// Inference Endpoint, a Hugging Face Space, or the local bridge (`nuocad-bridge`). The module is plain TypeScript over an
// injected `fetch`: no DOM, no Bun or Node globals, so it moves unchanged into an Electron main process.

/** What a task's kind names: `svg.vectorize` now; `aero.*` is the slot Wingwright's AeroSandbox runner will fill (a
 *  Python stack the bridge runs as a subprocess), typed here so the bridge and the app agree on its shape. */
export type TaskKind = "svg.vectorize" | AeroKind;
export type AeroKind = `aero.${string}`;

/** `svg.vectorize`: a picture redrawn as SVG by Unlimited-SVG. `image` is the PNG the model reads, already padded to its
 *  square (unlimitedSvg.ts prepares it); the output is the model's SVG as it came, extracted from its text. */
export interface SvgVectorizeInput {
  readonly image: Uint8Array;
  /** Sampling temperature: 0 (greedy, the default) to 0.3 for drawings; higher for photographs. */
  readonly temperature?: number;
  /** The most tokens the model may write (default 30000, the model card's cap). */
  readonly maxTokens?: number;
}

export interface SvgVectorizeOutput {
  /** The model's `<svg>…</svg>`, as it wrote it. */
  readonly svg: string;
  readonly meta: {
    readonly provider: ProviderKind;
    readonly model: string;
    /** Tokens (or streamed pieces) the model wrote, when the provider counts them. */
    readonly tokens: number | null;
    /** How many calls the answer took: a Space ends a call at its GPU window and the next one continues the SVG. */
    readonly takes: number;
    readonly elapsedMs: number;
  };
}

/** An `aero.*` task: JSON in, JSON out, run by a bridge subprocess adapter. Not run by the cloud providers. */
export interface AeroTask {
  readonly kind: AeroKind;
  readonly input: Readonly<Record<string, unknown>>;
}

export type ComputeTask = { readonly kind: "svg.vectorize"; readonly input: SvgVectorizeInput } | AeroTask;

/** What a task answers, by its kind. */
export type TaskOutput<T extends ComputeTask> = T extends { kind: "svg.vectorize" } ? SvgVectorizeOutput : Readonly<Record<string, unknown>>;

/** Where a task is in its run, for a progress line. */
export interface Progress {
  readonly phase: "upload" | "queued" | "running" | "streaming" | "continuing";
  readonly message: string;
  /** Tokens (or pieces) received so far, while streaming. */
  readonly tokens?: number;
  /** Characters of output received so far. */
  readonly chars?: number;
  /** 0 to 1 when the runner knows (a subprocess may say). */
  readonly fraction?: number;
}

export interface RunOptions {
  readonly signal?: AbortSignal;
  readonly onProgress?: (p: Progress) => void;
  /** The whole run's limit (ms); default DEFAULT_TIMEOUT_MS. */
  readonly timeoutMs?: number;
  /** How long the stream may stay silent once it started (ms); default DEFAULT_IDLE_MS. */
  readonly idleMs?: number;
}

export interface ComputeHost {
  /** Runs `task`; rejects with a ComputeError (compute/errors.ts). */
  run<T extends ComputeTask>(task: T, options?: RunOptions): Promise<TaskOutput<T>>;
  /** What the host runs on, for a status line ("HF Space akhaliq/Unlimited-SVG-ZeroGPU"). */
  describe(): string;
  /** A cheap request that shows the provider answers and accepts the credentials; resolves with what it found. */
  check(options?: { readonly signal?: AbortSignal }): Promise<string>;
}

export type ProviderKind = "hfEndpoint" | "hfSpace" | "bridge" | "local";

/** A dedicated Hugging Face Inference Endpoint (vLLM, OpenAI-compatible), or any OpenAI-compatible server. */
export interface HfEndpointConfig {
  readonly kind: "hfEndpoint";
  /** The endpoint's URL (`https://….endpoints.huggingface.cloud`); `/v1/chat/completions` is added when missing. */
  readonly baseUrl: string;
  /** The served model name (`baidu/Unlimited-SVG` on an HF Endpoint; `Unlimited-SVG` with the README's `vllm serve`). */
  readonly model: string;
  /** The HF token, sent as a bearer token; empty for a server without one. */
  readonly token: string;
}

/** A Hugging Face Space (Gradio) by its id (`owner/name`) or its `https://….hf.space` URL. */
export interface HfSpaceConfig {
  readonly kind: "hfSpace";
  readonly space: string;
  /** The HF token: the Space bills ZeroGPU time to its account, not to the anonymous IP quota. */
  readonly token: string;
}

/** The local bridge at `url` (`http://127.0.0.1:8765`), with the token pairing gave. */
export interface BridgeConfig {
  readonly kind: "bridge";
  readonly url: string;
  readonly token: string;
}

export type ProviderConfig = HfEndpointConfig | HfSpaceConfig | BridgeConfig;

/** The desktop edition's own provider (src/electron/compute.ts): the bridge config file's adapters run in the app's main
 *  process, so there is no bridge to pair with. Not a ProviderConfig: only the main process runs it. */
export const LOCAL_PROVIDER = "local" as const;

/** What the host is given from its surroundings: `fetch` (the browser's, Node's, Electron's), and a clock and timers so
 *  tests can drive them. */
export interface ComputeEnv {
  readonly fetch: typeof fetch;
  readonly now?: () => number;
}

/** A model call can take minutes: a Space queues, then writes up to 30000 tokens at tens a second. */
export const DEFAULT_TIMEOUT_MS = 30 * 60_000;
/** Silence on a stream that has started (no token, no keep-alive) for this long means it is dead. */
export const DEFAULT_IDLE_MS = 3 * 60_000;

/** The prompt Unlimited-SVG is trained on (model card). */
export const UNLIMITED_SVG_PROMPT = "<image> SVG:";
/** The model card's output cap. */
export const UNLIMITED_SVG_MAX_TOKENS = 30_000;
