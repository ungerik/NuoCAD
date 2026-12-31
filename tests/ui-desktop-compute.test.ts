// @vitest-environment happy-dom
// Preferences › Compute in the desktop edition (src/ui/compute.ts with the preload's `window.nuocadDesktop` stood in;
// docs/plans/2026-12-20-electron-edition.md, step EL3): the page tells the main process the provider and its fields and
// never a token, a token an earlier setting left in the page's storage moves to the main process and out of the page,
// tasks and Test Connection go through the main process, and its errors and cancel arrive as the browser's do. And
// Agent access as the desktop shows it (step EL6): its own listener's port, the program holding a taken one, and the
// setup commands copied without the credential ever in the page.

import { readFileSync } from "node:fs";
import path from "node:path";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { configurePrefsStorage, PrefsStorage } from "../src/ui/prefs";
import type { DesktopApi, DesktopComputeConfig, JobAnswer, JobProgress, TokenState } from "../src/electron/api";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const HF = ["hf", "DESKTOPtokenABCDEFGHIJKLMNOPQ"].join("_");

interface Fake {
  readonly configs: DesktopComputeConfig[];
  readonly tokens: (string | null)[];
  readonly runs: { job: string; task: unknown; provider: string | undefined }[];
  readonly cancelled: string[];
  answer: (job: string, onProgress: (p: JobProgress) => void) => Promise<JobAnswer>;
}

let setupCalls = 0;
const fake: Fake = { configs: [], tokens: [], runs: [], cancelled: [], answer: async () => ({ ok: true, output: { svg: "<svg/>" } }) };
let kept: TokenState = { hasToken: false, encrypted: true };
/** What the main process says when it could not keep a token (the next start's test sets it). */
let keepProblem: string | undefined;
const api: DesktopApi = {
  edition: "desktop",
  version: "0.0.0",
  platform: "darwin",
  ready: () => undefined,
  document: () => undefined,
  quit: () => undefined,
  compute: {
    configure: (c) => void fake.configs.push(c),
    setToken: async (t) => (fake.tokens.push(t), (kept = { hasToken: !!t, encrypted: true, ...(t && keepProblem ? { problem: keepProblem } : {}) })),
    tokenState: async () => kept,
    run: (job, task, onProgress, provider) => (fake.runs.push({ job, task, provider }), fake.answer(job, onProgress)),
    cancel: (job) => void fake.cancelled.push(job),
    check: async () => ({ ok: true, output: "This computer runs: aero (aero.*): ready." }),
  },
  onOpenFile: () => undefined,
  onOpenLink: () => undefined,
  fetchDesign: async () => ({ error: "offline" }),
  updates: { state: async () => ({ mode: "off", auto: false, phase: "idle" }), onState: () => undefined, setAuto: () => undefined, check: async () => ({ mode: "off", auto: false, phase: "idle" }), install: () => undefined },
  agent: {
    configure: async () => ({ state: "off" }),
    onState: () => undefined,
    link: () => undefined,
    unlink: () => undefined,
    answer: async () => ({ kind: "gone" }),
    event: () => undefined,
    openDebugWindow: async () => null,
    setup: async () => (setupCalls++, 'claude mcp add --transport http nuocad http://127.0.0.1:8766/mcp --header "Authorization: Bearer <credential>"'),
  },
  secrets: { load: async () => ({ text: null }), save: async () => ({ kept: false, encrypted: true }) },
  cloud: { googleDrive: false, signIn: async () => ({ ok: false, code: "Cancelled", message: "" }), cancel: () => undefined, refresh: async () => ({ ok: false, code: "Cancelled", message: "" }) },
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
    // The page names the provider it set out with, so a change in Preferences meanwhile is refused, not followed.
    expect(fake.runs.at(-1)!.provider).toBe("local");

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

  // Value: protects=the desktop's Agent access names who holds a taken port and moves to the free one it offers, and
  // the setup commands are copied by the main process with the credential left out of the page; fails_when=
  // DesktopAgentAccess loses a row, or asks the page to hold the credential; why_new=EL6; seam=useAgent's server state,
  // the preload's agent.setup; no_claim=the clipboard's content (main.ts writes it).
  it("shows Agent access for the app's own listener: the port's holder, the free port, the setup commands", async () => {
    const { ComputePage } = await import("../src/ui/dialogs/ComputePage");
    const { useAgent } = await import("../src/ui/agent/agent");
    m.setComputeSettings({ agentAccess: true, agentPort: 8765 });
    useAgent.setState({ server: { state: "taken", port: 8765, holder: "nuocad-bridge", free: 8766 } });
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    act(() => root.render(createElement(ComputePage)));
    try {
      expect(host.textContent).toContain("Let a local agent work in this window");
      expect(host.textContent).toContain("Port 8765 is in use by nuocad-bridge");
      expect(host.textContent).not.toContain("Pairing");
      // The pill beside the checkbox follows the listener first: a taken port reads as such even while the window's
      // link still says linked, as the Agent chip does.
      const pill = () => host.querySelector<HTMLElement>(".mcp-pill")!;
      act(() => useAgent.setState({ link: { state: "linked" } }));
      expect([pill().textContent, pill().className]).toEqual(["Port in use", "mcp-pill bad"]);
      const use = [...host.querySelectorAll("button")].find((b) => b.textContent === "Use Port 8766")!;
      act(() => use.click());
      expect(m.useCompute.getState().settings.agentPort).toBe(8766);
      act(() => useAgent.setState({ server: { state: "starting", port: 8766 } }));
      expect([pill().textContent, pill().className]).toEqual(["Starting…", "mcp-pill warn"]);
      act(() => useAgent.setState({ server: { state: "failed", port: 8766, message: "EACCES" } }));
      expect([pill().textContent, pill().className]).toEqual(["Not listening", "mcp-pill bad"]);
      act(() => useAgent.setState({ server: { state: "listening", port: 8766, linked: true, sessions: 1 }, link: { state: "linked" } }));
      expect([pill().textContent, pill().className]).toEqual(["Linked", "mcp-pill ok"]);
      expect(host.textContent).toContain("Listening at http://127.0.0.1:8766/mcp · 1 agent session.");
      expect(host.textContent).toContain("works in this window");
      const copy = [...host.querySelectorAll("button")].find((b) => b.textContent === "Copy Setup Commands")!;
      await act(async () => copy.click());
      expect(setupCalls).toBe(1);
      expect(host.querySelector("pre")?.textContent).toContain("Bearer <credential>");
      // Switching to another port or leaving the listening state clears the stale setup preview.
      act(() => m.setComputeSettings({ agentPort: 8767 }));
      expect(host.querySelector("pre")).toBeNull();
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  // Enter in the Port field commits the port inside the Preferences window too, whose capture-phase key handler lets
  // Enter through to text fields; a port the listener cannot take puts the field back to the one in use.
  it("commits the agent port on Enter inside the Preferences window and reverts an invalid one", async () => {
    const { PreferencesWindow } = await import("../src/ui/dialogs/Preferences");
    const { openPreferences } = await import("../src/ui/dialogs/prefsPages");
    const { useAgent } = await import("../src/ui/agent/agent");
    m.setComputeSettings({ agentAccess: true, agentPort: 8765 });
    useAgent.setState({ server: { state: "listening", port: 8765, linked: false, sessions: 0 } });
    openPreferences("Compute");
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    act(() => root.render(createElement(PreferencesWindow)));
    try {
      const input = host.querySelector<HTMLInputElement>('input[aria-label="Port"]')!;
      const typeAndEnter = (value: string) => {
        input.focus();
        act(() => {
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
          input.dispatchEvent(new Event("input", { bubbles: true }));
        });
        act(() => void input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })));
      };
      typeAndEnter("8799");
      expect(m.useCompute.getState().settings.agentPort).toBe(8799);
      typeAndEnter("abc");
      expect(m.useCompute.getState().settings.agentPort).toBe(8799);
      expect(input.value).toBe("8799");
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  // Value: protects=the AppBar's Agent chip never glows green while the desktop listener's port is taken or failed;
  // fails_when=AgentChip reads only link state and ignores server state; why_new=EL6 review regression; seam=useAgent.
  it("shows Agent chip as bad when the desktop port is taken or failed, and linked only when listening", async () => {
    const { AppBar } = await import("../src/ui/shell/AppBar");
    const { useAgent } = await import("../src/ui/agent/agent");
    m.setComputeSettings({ agentAccess: true, agentPort: 8765 });
    useAgent.setState({ server: { state: "taken", port: 8765, holder: "nuocad-bridge", free: 8766 }, link: { state: "linked" } });
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    act(() => root.render(createElement(AppBar)));
    try {
      const chip = () => host.querySelector<HTMLButtonElement>("button.agentchip")!;
      expect(chip().className).toContain("bad");
      expect(chip().className).not.toContain("linked");
      expect(chip().textContent).toContain("Agent: port in use");
      expect(chip().title).toContain("nuocad-bridge");
      act(() => useAgent.setState({ server: { state: "failed", port: 8765, message: "EACCES" } }));
      expect(chip().className).toContain("bad");
      expect(chip().textContent).toContain("Agent: not listening");
      act(() => useAgent.setState({ server: { state: "listening", port: 8766, linked: true, sessions: 0 }, link: { state: "linked" } }));
      expect(chip().className).toContain("linked");
      expect(chip().className).not.toContain("bad");
      expect(chip().textContent).toBe("Agent");
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  // Value: protects=site/privacy/index.html tells desktop users how to stop the automatic update checks with the names
  // the app shows; fails_when=the Preferences page, the setting or the Help item is renamed and the policy points at a
  // control that is not there; why_new=no test reads the privacy page; seam=none; no_claim=the rest of the policy's text.
  it("the privacy policy names the update setting and the Help item the desktop app shows", async () => {
    const { PAGES } = await import("../src/ui/dialogs/prefsPages");
    const { updateMenuItems } = await import("../src/ui/updates");
    const page = PAGES.find((p) => p.sections.some((s) => s.rows.some((r) => "setting" in r && r.setting === "check_for_updates")))!;
    const row = page.sections.flatMap((s) => s.rows).find((r) => "setting" in r && r.setting === "check_for_updates")!;
    const help = updateMenuItems(api, { mode: "install", auto: true, phase: "idle" }).flatMap((i) => (typeof i !== "string" && "label" in i ? [i.label] : []));
    const html = readFileSync(path.resolve(__dirname, "../site/privacy/index.html"), "utf8");
    const policy = html.replace(/<[^>]+>/g, "").replace(/\s+/g, " ");
    expect(policy).toContain(`Preferences › ${page.label} › ${row.label}`);
    expect(help).toContain("Check for Updates");
    expect(policy).toContain("Help › Check for Updates");
  });

  // Value: protects=a token from the page's storage goes to the main process once, and leaves the page even when the
  // main process could not keep it on disk, so no later start keeps it for another address; the user's Forget stays a
  // Forget through Preferences' Cancel; fails_when=followDesktop sends it again at a settings change, leaves the page's
  // copy after a failed save, or setDesktopToken clears it without forgetting it; why_new=ship review rounds 2 and 3
  // (Codex, targeted); seam=a fresh start of the module; no_claim=the main process's own refusal
  // (tests/electron-compute.test.ts).
  it("moves a token once and out of the page even when it could not be kept, and Cancel never brings it back", async () => {
    keepProblem = "The token could not be kept on this computer (EACCES): it lasts until the app quits.";
    fake.tokens.length = 0;
    vi.resetModules();
    const fresh = (await import("../src/ui/compute")) as ComputeModule;
    const prefs = (await import("../src/ui/prefs")) as { configurePrefsStorage: typeof configurePrefsStorage };
    data.set("nuocad.compute", JSON.stringify({ provider: "hfSpace", space: "a/b", hfToken: HF }));
    const opened = { provider: "hfSpace", space: "a/b", hfToken: HF } as const;
    prefs.configurePrefsStorage({ storage: store });
    await new Promise((r) => setTimeout(r, 0));
    expect(fake.tokens).toEqual([HF]);
    expect(fresh.computeSettings().hfToken).toBe("");
    expect(data.get("nuocad.compute")).not.toContain(HF);
    fresh.setComputeSettings({ space: "c/d" });
    await new Promise((r) => setTimeout(r, 0));
    expect(fake.tokens).toEqual([HF]);
    // Preferences was opened with the token in its snapshot; Forget, then Cancel.
    const snapshot = { ...fresh.computeSettings(), ...opened };
    fresh.setComputeSettings({ hfToken: HF });
    await fresh.setDesktopToken("");
    fresh.restoreComputeSettings(snapshot);
    expect(fresh.computeSettings().hfToken).toBe("");
    expect(data.get("nuocad.compute")).not.toContain(HF);
    keepProblem = undefined;
  });
});
