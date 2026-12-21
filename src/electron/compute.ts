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
import { DEFAULT_SPACE, spaceUrl } from "../compute/hfSpace.js";
import type { ComputeTask, Progress, ProviderConfig } from "../compute/types.js";
import { errorText } from "../util/error.js";
import type { DesktopComputeConfig, JobAnswer, TokenState } from "./api.js";
import { isRecord } from "../util/json.js";

/** safeStorage, as this module uses it. */
/** Whether a safeStorage backend on Linux is a keychain: "basic_text", Chromium's fallback where no secret service
 *  runs, encrypts with a key built into Chromium, so a token it holds is only obfuscated and is kept as a plain file
 *  (only the user may read) instead, and said so. */
export function linuxKeychain(backend: string): boolean {
  return backend !== "basic_text";
}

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
  /** `provider`, when given: the one the page meant (DesktopCompute.run in api.ts); another set now refuses the job. */
  run(job: string, task: unknown, progress: (p: Progress) => void, provider?: unknown): Promise<JobAnswer>;
  cancel(job: string): void;
  /** Cancels every job: the page that asked for them went (it reloaded, crashed or closed). */
  cancelAll(): void;
  check(): Promise<JobAnswer>;
  /** Cancels every job and stops the programs started here; ends once they exited, or were killed. */
  close(): Promise<void>;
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

/** Hugging Face's own hosts: the HF token may always go there. */
/** Hugging Face's own hosts, which the token may always reach. A Space (`*.hf.space`) or an Inference Endpoint
 *  (`*.huggingface.cloud`) runs whoever made it's code, so the token reaches one only if it was kept for it, or it is
 *  the default Space the app names. */
const HF_HOST = /(^|\.)huggingface\.co$/i;
const DEFAULT_ORIGIN = (() => {
  const u = spaceUrl(DEFAULT_SPACE);
  return u ? new URL(u).origin : null;
})();
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Where a provider's requests go, for the token's checks: the web address its settings give, null when unset (or a
 *  Space id that is not one, which the provider itself then names), or "bad" for one that does not parse. */
function destinationOf(c: DesktopComputeConfig): URL | null | "bad" {
  const raw = c.provider === "hfEndpoint" ? c.endpointUrl.trim() : c.provider === "hfSpace" ? spaceUrl(c.space) : null;
  if (!raw) return null;
  try {
    const u = new URL(raw);
    return u.hostname ? u : "bad";
  } catch {
    return "bad";
  }
}

/** The origin a token kept now is kept for: null where it needs none (unset, or Hugging Face's own hosts). */
function keptOrigin(c: DesktopComputeConfig): string | null {
  const to = destinationOf(c);
  return to && to !== "bad" && !HF_HOST.test(to.hostname) ? to.origin : null;
}

/** The HF token the main process may send to `c`'s destination, or why not. The page sets the destination, so a page
 *  (or an agent typing into Preferences) must not be able to send the kept token anywhere it likes: it goes to Hugging
 *  Face's own hosts, and to another only if that is where it was kept for; over https, or http on this computer only. */
export function tokenFor(c: DesktopComputeConfig, token: string, keptFor: string | null): string {
  const to = destinationOf(c);
  if (!to) return token;
  if (to === "bad") throw new ComputeError("not_configured", "The address in Preferences › Compute is not a web address: use an https address.");
  if (to.protocol !== "https:" && to.protocol !== "http:") throw new ComputeError("not_configured", `${to.protocol} is not a web address the app reaches: use an https address in Preferences › Compute.`);
  if (!token) return token;
  if (to.protocol === "http:" && !LOOPBACK.has(to.hostname)) throw new ComputeError("not_configured", `The Hugging Face token goes over https only, and ${to.origin} is http: use its https address.`);
  if (HF_HOST.test(to.hostname) || to.origin === keptFor || to.origin === DEFAULT_ORIGIN) return token;
  throw new ComputeError("not_configured", `The Hugging Face token was kept for ${keptFor ?? "Hugging Face"}, not ${to.origin}: to send it there, Forget Token and keep it again with this address set.`);
}

/** Writes `text` to `file` whole or not at all, readable by this account only. */
export function writeWhole(file: string, text: string): void {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, text, { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch (e) {
    // No copy of the token is left behind beside the file (a plaintext one where the system has no keychain).
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

export function createDesktopCompute(o: DesktopComputeOptions): DesktopCompute {
  let config: DesktopComputeConfig = { provider: "none", endpointUrl: "", endpointModel: "", space: "" };
  let token: string | null = null;
  /** The origin the token was kept for (the destination set when it was kept), for tokenFor. */
  let keptFor: string | null = null;
  /** The one load of the kept token: every caller waits for it, so none sees the token or `encrypted` before it ends. */
  let tokenLoad: Promise<void> | null = null;
  /** Whether the system's keychain can encrypt a token here, asked once and only when a token is to be read or kept:
   *  asking reads (or makes) the app's key in the keychain, and macOS asks for the password whenever the app's
   *  signature is new (every local build is signed ad hoc), so a start with no token never asks. */
  let available: Promise<boolean> | null = null;
  const keychain = () => (available ??= o.box.available().catch(() => false));
  /** How the token on disk is stored: encrypted, or in a file only this account reads; null: none is on disk. */
  let stored: "encrypted" | "file" | null = null;
  /** What went wrong keeping or forgetting the token on disk, for the page to say. */
  let problem: string | null = null;
  /** Keeping and forgetting run one at a time, in the order asked: a slow encrypt never lands after a Forget. */
  let tokenOps: Promise<unknown> = Promise.resolve();
  const jobs = new Map<string, AbortController>();
  const owned = new Set<ChildProcess>();
  /** Each adapter's jobs running now, and the ones waiting their turn (its config's concurrency). */
  const running = new Map<string, number>();
  const waiting = new Map<string, (() => void)[]>();
  const file = path.join(o.userData, TOKEN_FILE);

  const save = async (t: string, origin: string | null) => {
    const encrypted = await keychain();
    const data = encrypted ? (await o.box.encrypt(t)).toString("base64") : t;
    fs.mkdirSync(o.userData, { recursive: true });
    writeWhole(file, JSON.stringify({ encrypted, data, ...(origin ? { for: origin } : {}) }));
    stored = encrypted ? "encrypted" : "file";
  };

  const loadToken = async (): Promise<string> => {
    tokenLoad ??= (async () => {
      try {
        const saved = JSON.parse(fs.readFileSync(file, "utf8")) as { data?: unknown; encrypted?: unknown; for?: unknown };
        if (typeof saved.data !== "string") return;
        const kept = saved.encrypted === true ? await o.box.decrypt(Buffer.from(saved.data, "base64")) : saved.data;
        token = kept;
        keptFor = typeof saved.for === "string" ? saved.for : null;
        stored = saved.encrypted === true ? "encrypted" : "file";
      } catch {
        token = null;
        return;
      }
      // Kept in a plain file while the keychain could not encrypt it: now that it can, it moves there.
      if (stored === "file" && token && (await keychain())) await save(token, keptFor).catch(() => undefined);
    })();
    await tokenLoad;
    return token ?? "";
  };
  /** The token as it is once loaded, with the origin it was kept for, read together: a Keep that ran meanwhile changed
   *  both, so neither the old token goes to the new origin nor the new one to the old. */
  const keptToken = async (): Promise<{ readonly t: string; readonly keptFor: string | null }> => {
    await loadToken();
    return { t: token ?? "", keptFor };
  };
  // Without a token, `encrypted` says nothing (the page shows it only beside a kept token): the keychain is not asked.
  const state = (): TokenState => ({ hasToken: !!token, encrypted: !!token && stored === "encrypted", ...(problem ? { problem } : {}) });

  /** Waits for a place among `adapter`'s running jobs; the returned function gives it back. */
  const turn = async (adapter: Adapter, signal: AbortSignal, progress: (p: Progress) => void): Promise<() => void> => {
    const name = adapter.name;
    while ((running.get(name) ?? 0) >= adapter.concurrency) {
      progress({ phase: "queued", message: `Waiting for ${name}: it runs ${adapter.concurrency} job${adapter.concurrency === 1 ? "" : "s"} at a time…` });
      await new Promise<void>((resolve, reject) => {
        const go = () => (signal.removeEventListener("abort", stop), resolve());
        const stop = () => {
          const line = waiting.get(name) ?? [];
          const i = line.indexOf(go);
          if (i >= 0) line.splice(i, 1);
          reject(new ComputeError("cancelled", "Cancelled."));
        };
        if (signal.aborted) return stop();
        signal.addEventListener("abort", stop, { once: true });
        waiting.set(name, [...(waiting.get(name) ?? []), go]);
      });
    }
    running.set(name, (running.get(name) ?? 0) + 1);
    return () => {
      running.set(name, (running.get(name) ?? 1) - 1);
      waiting.get(name)?.shift()?.();
    };
  };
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

    setToken(v) {
      // Kept for the destination set when Keep was asked, not when its turn comes: a settings change meanwhile does not
      // move it elsewhere.
      const origin = keptOrigin(config);
      const op = tokenOps.then(async () => {
        await loadToken();
        const t = typeof v === "string" ? v.trim().slice(0, 512) : "";
        token = t || null;
        keptFor = token ? origin : null;
        problem = null;
        try {
          if (token) await save(token, origin);
          else {
            fs.rmSync(file, { force: true });
            stored = null;
          }
        } catch (e) {
          if (token) {
            // The token kept before must not come back at the next start in its place (it may be kept elsewhere).
            let gone = true;
            try {
              fs.rmSync(file, { force: true });
            } catch {
              gone = false;
            }
            stored = null;
            problem = `The token could not be kept on this computer (${errorText(e)}): it lasts until the app quits${gone ? "" : ", and the one kept before comes back at the next start"}.`;
          } else problem = `The token could not be removed from this computer (${errorText(e)}): it comes back at the next start.`;
        }
        return state();
      });
      tokenOps = op.catch(() => undefined);
      return op;
    },

    async tokenState() {
      await loadToken();
      return state();
    },

    async run(job, v, progress, provider) {
      // The provider as the page set it when it asked: a change while this job waits does not move it elsewhere (a
      // picture meant for this computer never goes to a cloud service). Nor does one while the page prepared the task:
      // the page names the provider it set out with, and a job for another is refused.
      const cfg = config;
      if (provider !== undefined && provider !== cfg.provider)
        return failed(new ComputeError("not_configured", "The compute provider changed in Preferences › Compute since this started: start it again."));
      const task = parseTask(v);
      if (!task) return failed(new ComputeError("malformed", "the page sent a task of the wrong shape"));
      if (jobs.has(job)) return failed(new ComputeError("malformed", "a job of that id runs already"));
      const abort = new AbortController();
      jobs.set(job, abort);
      const started = Date.now();
      try {
        if (cfg.provider === "none") throw new ComputeError("not_configured", "No compute provider is set up: choose one in Preferences › Compute.");
        if (cfg.provider === "local") {
          const adapter = localAdapters().find((a) => takesKind(a.kinds, task.kind));
          if (!adapter) throw new ComputeError("unsupported", `no adapter in the bridge config runs ${task.kind}: add one (docs/compute-bridge.md)`);
          const done = await turn(adapter, abort.signal, progress);
          try {
            progress({ phase: "running", message: `Running on this computer (${adapter.name})…` });
            const out = await adapter.run(task.kind, wireInput(task), { signal: abort.signal, progress });
            return { ok: true, output: wireOutput(task, out, "local", Date.now() - started) };
          } finally {
            done();
          }
        }
        const k = await keptToken();
        const c = cloudConfig(cfg, tokenFor(cfg, k.t, k.keptFor))!;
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

    cancelAll() {
      for (const a of jobs.values()) a.abort();
    },

    async check() {
      const cfg = config;
      try {
        if (cfg.provider === "none") throw new ComputeError("not_configured", "Choose a provider first.");
        if (cfg.provider === "local") {
          const adapters = localAdapters();
          const lines = await Promise.all(adapters.map(async (a) => `${a.name} (${a.kinds.join(", ")}): ${(await a.health().then((h) => `${h.status}${h.detail ? `, ${h.detail}` : ""}`))}`));
          return { ok: true, output: lines.length ? `This computer runs: ${lines.join("; ")}.` : "The bridge config has no adapters: add one (docs/compute-bridge.md)." };
        }
        const k = await keptToken();
        const c = cloudConfig(cfg, tokenFor(cfg, k.t, k.keptFor))!;
        const missing = missingSetting(c);
        if (missing) throw new ComputeError("not_configured", `It needs ${missing}.`);
        return { ok: true, output: redact(await createComputeHost(c, { fetch: o.fetch }).check({ signal: AbortSignal.timeout(30_000) }), secrets()) };
      } catch (e) {
        return failed(e);
      }
    },

    async close() {
      for (const a of jobs.values()) a.abort();
      // Waits for each program to exit: SIGTERM, then SIGKILL after 2 s, so none outlives the app.
      await Promise.all([...owned].map((c) => stopTree(c, 2000)));
    },
  };
}
