// @vitest-environment happy-dom
// Preferences › Compute in the desktop edition (src/ui/compute.ts with the preload's `window.nuocadDesktop` stood in;
// docs/plans/2026-12-20-electron-edition.md, step EL3): the page tells the main process the provider and its fields and
// never a token, a token an earlier setting left in the page's storage moves to the main process and out of the page,
// tasks and Test Connection go through the main process, and its errors and cancel arrive as the browser's do.

import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { configurePrefsStorage, PrefsStorage } from "../src/ui/prefs";
import type { DesktopApi, DesktopComputeConfig, JobAnswer, JobProgress, TokenState } from "../src/electron/api";

const HF = ["hf", "DESKTOPtokenABCDEFGHIJKLMNOPQ"].join("_");

interface Fake {
  readonly configs: DesktopComputeConfig[];
  readonly tokens: (string | null)[];
  readonly runs: { job: string; task: unknown }[];
  readonly cancelled: string[];
  answer: (job: string, onProgress: (p: JobProgress) => void) => Promise<JobAnswer>;
}

const fake: Fake = { configs: [], tokens: [], runs: [], cancelled: [], answer: async () => ({ ok: true, output: { svg: "<svg/>" } }) };
let kept: TokenState = { hasToken: false, encrypted: true };
const api: DesktopApi = {
  edition: "desktop",
  version: "0.0.0",
  platform: "darwin",
  ready: () => undefined,
  document: () => undefined,
  compute: {
    configure: (c) => void fake.configs.push(c),
    setToken: async (t) => (fake.tokens.push(t), (kept = { hasToken: !!t, encrypted: true })),
    tokenState: async () => kept,
    run: (job, task, onProgress) => (fake.runs.push({ job, task }), fake.answer(job, onProgress)),
    cancel: (job) => void fake.cancelled.push(job),
    check: async () => ({ ok: true, output: "This computer runs: aero (aero.*): ready." }),
  },
  onOpenFile: () => undefined,
  updates: { state: async () => ({ mode: "off", auto: false, phase: "idle" }), onState: () => undefined, setAuto: () => undefined, check: async () => ({ mode: "off", auto: false, phase: "idle" }), install: () => undefined },
};

const data = new Map<string, string>();
const store: PrefsStorage = { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };

type ComputeModule = typeof import("../src/ui/compute");
let m: ComputeModule;

beforeAll(async () => {
  (globalThis as { nuocadDesktop?: DesktopApi }).nuocadDesktop = api;
  vi.resetModules();
  m = await import("../src/ui/compute");
  const { configurePrefsStorage: configure } = (await import("../src/ui/prefs")) as { configurePrefsStorage: typeof configurePrefsStorage };
  // An HF token a browser-side setting left in the page's storage, before the desktop app took over: the app mounts
  // its storage after this module loaded, as mount.tsx does.
  data.set("nuocad.compute", JSON.stringify({ provider: "hfSpace", space: "a/b", hfToken: HF }));
  configure({ storage: store });
  await new Promise((r) => setTimeout(r, 0));
});
afterEach(() => {
  fake.answer = async () => ({ ok: true, output: { svg: "<svg/>" } });
});

describe("compute in the desktop edition", () => {
  it("moves a stored token to the main process and out of the page", () => {
    expect(fake.tokens).toEqual([HF]);
    expect(m.computeSettings().hfToken).toBe("");
    expect(data.get("nuocad.compute")).not.toContain(HF);
    expect(m.useCompute.getState().desktopToken).toEqual({ hasToken: true, encrypted: true });
  });

  it("tells the main process the provider and its fields, never a token", () => {
    m.setComputeSettings({ provider: "local" });
    expect(fake.configs.at(-1)).toEqual({ provider: "local", endpointUrl: "", endpointModel: "baidu/Unlimited-SVG", space: "a/b" });
    expect(JSON.stringify(fake.configs)).not.toContain(HF);
    // The bridge is the browser's way to local programs: the desktop runs them itself, so it tells "none".
    m.setComputeSettings({ provider: "bridge" });
    expect(fake.configs.at(-1)?.provider).toBe("none");
    expect(m.computeHost()).toBeNull();
  });

  it("runs a task through the main process, with its progress and its cancel", async () => {
    m.setComputeSettings({ provider: "local" });
    expect(m.computeUnready()).toBeNull();
    const host = m.computeHost()!;
    const seen: string[] = [];
    fake.answer = async (_job, onProgress) => (onProgress({ phase: "running", message: "Running on this computer…" }), { ok: true, output: { svg: "<svg/>" } });
    expect(await host.run({ kind: "svg.vectorize", input: { image: new Uint8Array(8) } }, { onProgress: (p) => seen.push(p.message) })).toEqual({ svg: "<svg/>" });
    expect(seen).toEqual(["Running on this computer…"]);

    const abort = new AbortController();
    fake.answer = (job) => new Promise((resolve) => setTimeout(() => resolve({ ok: false, code: "cancelled", message: `Cancelled ${job}.`, retryable: false }), 10));
    const run = host.run({ kind: "svg.vectorize", input: { image: new Uint8Array(8) } }, { signal: abort.signal });
    abort.abort();
    await expect(run).rejects.toMatchObject({ name: "ComputeError", code: "cancelled" });
    expect(fake.cancelled).toEqual([fake.runs.at(-1)!.job]);
  });

  it("answers Test Connection from the main process, and needs a provider's fields as the browser does", async () => {
    m.setComputeSettings({ provider: "local" });
    await m.testConnection();
    expect(m.useCompute.getState().check).toEqual({ state: "ok", text: "This computer runs: aero (aero.*): ready." });
    m.setComputeSettings({ provider: "hfEndpoint", endpointUrl: "" });
    expect(m.computeUnready()).toMatch(/Endpoint's URL/);
    m.setComputeSettings({ provider: "none" });
    expect(m.computeUnready()).toMatch(/No compute provider/);
  });

  it("forgets the token in the main process", async () => {
    await m.setDesktopToken("");
    expect(fake.tokens.at(-1)).toBeNull();
    expect(m.useCompute.getState().desktopToken?.hasToken).toBe(false);
  });
});
