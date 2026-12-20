// The desktop edition's compute (docs/plans/2026-12-20-electron-edition.md, step EL3; docs/compute-bridge.md
// "Electron"): the same ComputeHost the browser runs, here in the main process, so the tokens stay here and the page
// never sees them, and local programs run without a bridge to pair with:
//
//   - HF Endpoint and HF Space: compute/host.ts over the main process's fetch, the HF token kept by this module.
//   - This computer ("local"): the adapters of nuocad-bridge's config file (~/.config/nuocad/bridge.json, or its one
//     default, the README's local vLLM), run here with the bridge's own code (bridge/adapters.ts): no port, no
//     pairing, no CORS. A program started here is stopped when its job is cancelled and when the app quits.
//
// No Electron import: main.ts hands in the secret box (safeStorage) and the IPC around it, the tests a stand-in.

import type { ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { openAiChatAdapter, stopTree, subprocessAdapter, type Adapter } from "../bridge/adapters.js";
import { defaultConfigPath, defaultSettings, parseSettings, takesKind, type AdapterConfig } from "../bridge/config.js";
import { wireInput, wireOutput } from "../compute/bridgeClient.js";
import { ComputeError, isComputeError, redact } from "../compute/errors.js";
import { createComputeHost, missingSetting } from "../compute/host.js";
import type { ComputeTask, Progress, ProviderConfig } from "../compute/types.js";
import { errorText } from "../util/error.js";
import type { DesktopComputeConfig, JobAnswer, TokenState } from "./api.js";
import { isRecord } from "../util/json.js";

/** safeStorage, as this module uses it. */
export interface SecretBox {
  available(): Promise<boolean>;
  encrypt(text: string): Promise<Buffer>;
  decrypt(data: Buffer): Promise<string>;
}

export interface DesktopComputeOptions {
  /** The app's user data folder: the token's file lives here. */
  readonly userData: string;
  readonly box: SecretBox;
  readonly fetch: typeof fetch;
  /** nuocad-bridge's config file; default its usual place. */
  readonly configFile?: string;
  readonly env?: NodeJS.ProcessEnv;
}

export interface DesktopCompute {
  configure(config: unknown): void;
  setToken(token: unknown): Promise<TokenState>;
  tokenState(): Promise<TokenState>;
  run(job: string, task: unknown, progress: (p: Progress) => void): Promise<JobAnswer>;
  cancel(job: string): void;
  check(): Promise<JobAnswer>;
  /** Cancels every job and stops the programs started here. */
  close(): void;
}

/** The largest task the page may send: the bridge's own request cap (48 MiB). */
export const MAX_TASK_BYTES = 48 * 1024 * 1024;
const PROVIDERS = ["none", "hfEndpoint", "hfSpace", "local"] as const;

/** The page's config, checked: a field of the wrong shape is refused, not guessed. */
export function parseConfig(v: unknown): DesktopComputeConfig | null {
  if (!isRecord(v)) return null;
  const str = (k: string) => (typeof v[k] === "string" && (v[k] as string).length <= 4096 ? (v[k] as string) : null);
  const provider = PROVIDERS.find((p) => p === v["provider"]);
  const endpointUrl = str("endpointUrl"), endpointModel = str("endpointModel"), space = str("space");
  if (!provider || endpointUrl === null || endpointModel === null || space === null) return null;
  return { provider, endpointUrl, endpointModel, space };
}

/** The page's task, checked: a known kind's shape, and its picture within the cap. */
export function parseTask(v: unknown): ComputeTask | null {
  if (!isRecord(v) || typeof v["kind"] !== "string" || !/^[a-z][\w.]{0,99}$/.test(v["kind"]) || !isRecord(v["input"])) return null;
  const input = v["input"];
  if (v["kind"] === "svg.vectorize") {
    const image = input["image"];
    if (!(image instanceof Uint8Array) || image.length < 8 || image.length > MAX_TASK_BYTES) return null;
    const t = input["temperature"], m = input["maxTokens"];
    if (t !== undefined && typeof t !== "number") return null;
    if (m !== undefined && typeof m !== "number") return null;
    return { kind: "svg.vectorize", input: { image, ...(t !== undefined ? { temperature: t } : {}), ...(m !== undefined ? { maxTokens: m } : {}) } };
  }
  if (!v["kind"].startsWith("aero.")) return null;
  let size = 0;
  try {
    size = JSON.stringify(input).length;
  } catch {
    return null;
  }
  return size <= MAX_TASK_BYTES ? { kind: v["kind"] as `aero.${string}`, input } : null;
}

const TOKEN_FILE = "compute-token.json";

export function createDesktopCompute(o: DesktopComputeOptions): DesktopCompute {
  let config: DesktopComputeConfig = { provider: "none", endpointUrl: "", endpointModel: "", space: "" };
  let token: string | null = null;
  /** The one load of the kept token: every caller waits for it, so none sees the token or `encrypted` before it ends. */
  let tokenLoad: Promise<void> | null = null;
  let encrypted = false;
  const jobs = new Map<string, AbortController>();
  const owned = new Set<ChildProcess>();
  const file = path.join(o.userData, TOKEN_FILE);

  const loadToken = async (): Promise<string> => {
    tokenLoad ??= (async () => {
      encrypted = await o.box.available().catch(() => false);
      try {
        const saved = JSON.parse(fs.readFileSync(file, "utf8")) as { data?: unknown; encrypted?: unknown };
        if (typeof saved.data !== "string") return;
        const kept = saved.encrypted === true ? await o.box.decrypt(Buffer.from(saved.data, "base64")) : saved.data;
        token = kept;
      } catch {
        token = null;
      }
    })();
    await tokenLoad;
    return token ?? "";
  };
  const state = (): TokenState => ({ hasToken: !!token, encrypted });
  const secrets = () => (token && token.length >= 4 ? [token] : []);
  const failed = (e: unknown): JobAnswer => {
    const err = isComputeError(e) ? e : new ComputeError("server", errorText(e));
    return { ok: false, code: err.code, message: redact(err.message, secrets()), retryable: err.detail.retryable === true };
  };

  /** The adapters of the bridge's config file, read at each job: a changed file takes effect without a restart. */
  const localAdapters = (): Adapter[] => {
    const where = o.configFile ?? defaultConfigPath(o.env);
    let adapters: Readonly<Record<string, AdapterConfig>>;
    let text: string | null = null;
    try {
      text = fs.readFileSync(where, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw new ComputeError("not_configured", `cannot read ${where}: ${errorText(e)}`);
    }
    if (text === null) adapters = defaultSettings(o.env).adapters;
    else {
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch (e) {
        throw new ComputeError("not_configured", `${where} is not JSON: ${errorText(e)}`);
      }
      const parsed = parseSettings(json, where, o.env);
      if (!parsed.ok) throw new ComputeError("not_configured", `${where} has mistakes: ${parsed.errors.join("; ")}`);
      adapters = parsed.settings.adapters;
    }
    return Object.entries(adapters).map(([name, c]) => (c.type === "openai-chat" ? openAiChatAdapter(name, c, { fetch: o.fetch }) : subprocessAdapter(name, c, owned)));
  };

  const cloudConfig = (c: DesktopComputeConfig, t: string): ProviderConfig | null =>
    c.provider === "hfEndpoint" ? { kind: "hfEndpoint", baseUrl: c.endpointUrl, model: c.endpointModel, token: t } : c.provider === "hfSpace" ? { kind: "hfSpace", space: c.space, token: t } : null;

  return {
    configure(v) {
      const c = parseConfig(v);
      if (c) config = c;
    },

    async setToken(v) {
      await loadToken();
      const t = typeof v === "string" ? v.trim().slice(0, 512) : "";
      token = t || null;
      try {
        if (!token) fs.rmSync(file, { force: true });
        else {
          const data = encrypted ? (await o.box.encrypt(token)).toString("base64") : token;
          fs.mkdirSync(o.userData, { recursive: true });
          fs.writeFileSync(file, JSON.stringify({ encrypted, data }), { mode: 0o600 });
        }
      } catch {
        // Kept for this run only: the next start asks again.
      }
      return state();
    },

    async tokenState() {
      await loadToken();
      return state();
    },

    async run(job, v, progress) {
      const task = parseTask(v);
      if (!task) return failed(new ComputeError("malformed", "the page sent a task of the wrong shape"));
      if (jobs.has(job)) return failed(new ComputeError("malformed", "a job of that id runs already"));
      const abort = new AbortController();
      jobs.set(job, abort);
      const started = Date.now();
      try {
        const t = await loadToken();
        if (config.provider === "none") throw new ComputeError("not_configured", "No compute provider is set up: choose one in Preferences › Compute.");
        if (config.provider === "local") {
          const adapter = localAdapters().find((a) => takesKind(a.kinds, task.kind));
          if (!adapter) throw new ComputeError("unsupported", `no adapter in the bridge config runs ${task.kind}: add one (docs/compute-bridge.md)`);
          progress({ phase: "running", message: `Running on this computer (${adapter.name})…` });
          const out = await adapter.run(task.kind, wireInput(task), { signal: abort.signal, progress });
          return { ok: true, output: wireOutput(task, out, "local", Date.now() - started) };
        }
        const c = cloudConfig(config, t)!;
        const output = await createComputeHost(c, { fetch: o.fetch }).run(task, { signal: abort.signal, onProgress: progress });
        return { ok: true, output };
      } catch (e) {
        return failed(abort.signal.aborted && !isComputeError(e) ? new ComputeError("cancelled", "Cancelled.") : e);
      } finally {
        jobs.delete(job);
      }
    },

    cancel(job) {
      jobs.get(job)?.abort();
    },

    async check() {
      try {
        const t = await loadToken();
        if (config.provider === "none") throw new ComputeError("not_configured", "Choose a provider first.");
        if (config.provider === "local") {
          const adapters = localAdapters();
          const lines = await Promise.all(adapters.map(async (a) => `${a.name} (${a.kinds.join(", ")}): ${(await a.health().then((h) => `${h.status}${h.detail ? `, ${h.detail}` : ""}`))}`));
          return { ok: true, output: lines.length ? `This computer runs: ${lines.join("; ")}.` : "The bridge config has no adapters: add one (docs/compute-bridge.md)." };
        }
        const c = cloudConfig(config, t)!;
        const missing = missingSetting(c);
        if (missing) throw new ComputeError("not_configured", `It needs ${missing}.`);
        return { ok: true, output: redact(await createComputeHost(c, { fetch: o.fetch }).check({ signal: AbortSignal.timeout(30_000) }), secrets()) };
      } catch (e) {
        return failed(e);
      }
    },

    close() {
      for (const a of jobs.values()) a.abort();
      for (const c of owned) stopTree(c, 2000);
    },
  };
}
