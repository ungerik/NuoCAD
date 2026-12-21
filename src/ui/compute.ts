// Preferences › Compute (docs/compute-bridge.md): where heavy work runs (an HF Endpoint, an HF Space or the local
// bridge), the fields each needs, pairing with the bridge, and Test connection. NuoCAD's own settings, so they live under
// their own key (`nuocad.compute`) in the storage the preferences use (prefs.ts appStorage), as voice.ts keeps its own.
//
// Secrets: the HF token and the bridge's token are kept there and nowhere else. They are not preferences fields (so no
// preferences text carries them), not in the store (so no session track records them), never in a log entry or a
// project file, and every message shown passes through compute/errors.ts `redact` with them.

import { create } from "zustand";
import { DEFAULT_BRIDGE_PORT, DEFAULT_BRIDGE_URL, isValidPort } from "../compute/bridgeProtocol.js";
import { pairBridge } from "../compute/bridgeClient.js";
import { isComputeError, redact } from "../compute/errors.js";
import { DEFAULT_SPACE } from "../compute/hfSpace.js";
import { createComputeHost, missingSetting } from "../compute/host.js";
import type { ComputeEnv, ComputeHost, ProviderConfig } from "../compute/types.js";
import { appStorage, onStorageChanged } from "./prefs";
import { errorText } from "../util/error";
import { ComputeError, type ComputeErrorCode } from "../compute/errors.js";
import { desktop } from "./desktop";
import type { DesktopApi, TokenState } from "../electron/api.js";

/** `local` is the desktop edition's: the bridge config's programs, run by the app itself (src/electron/compute.ts). */
export type ProviderChoice = "none" | ProviderConfig["kind"] | "local";

export interface ComputeSettings {
  readonly provider: ProviderChoice;
  /** The Hugging Face token, for the Endpoint and the Space. */
  readonly hfToken: string;
  readonly endpointUrl: string;
  readonly endpointModel: string;
  readonly space: string;
  readonly bridgeUrl: string;
  /** The token pairing with the bridge gave. */
  readonly bridgeToken: string;
  /** Unlimited-SVG's sampling temperature: 0 (greedy) to 0.3 suits drawings (model card). */
  readonly temperature: number;
  /** Agent access (src/ui/agent/agent.ts): this tab links to the bridge, so a local agent works in it over MCP. Off by
   *  default. */
  readonly agentAccess: boolean;
  /** The agent may move the user's view to show its work (view.apply, view.fit, view.home with target "user"; V3). On
   *  by default; off, those calls answer Disabled. */
  readonly agentMovesView: boolean;
  /** The agent may use the mouse and keyboard in this tab (the `ui` tool; V8): clicks, drags, keys and typed text, as
   *  a person's. Off by default; development mode allows it regardless. */
  readonly agentInput: boolean;
  /** The desktop app's: the port its MCP listener takes on 127.0.0.1 (EL6), the bridge's by default, so one agent
   *  configuration reaches either. */
  readonly agentPort: number;
}

export const DEFAULT_COMPUTE: ComputeSettings = {
  provider: "none",
  hfToken: "",
  endpointUrl: "",
  endpointModel: "baidu/Unlimited-SVG",
  space: DEFAULT_SPACE,
  bridgeUrl: DEFAULT_BRIDGE_URL,
  bridgeToken: "",
  temperature: 0,
  agentAccess: false,
  agentMovesView: true,
  agentInput: false,
  agentPort: DEFAULT_BRIDGE_PORT,
};

export const COMPUTE_KEY = "nuocad.compute";

/** Reads stored settings leniently: a field missing or of the wrong shape takes its default. */
export function parseComputeSettings(text: string | null): ComputeSettings {
  let v: unknown;
  try {
    v = text ? JSON.parse(text) : null;
  } catch {
    v = null;
  }
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const str = (k: keyof ComputeSettings, max = 4096) => (typeof o[k] === "string" && (o[k] as string).length <= max ? (o[k] as string) : (DEFAULT_COMPUTE[k] as string));
  const provider = ["none", "hfEndpoint", "hfSpace", "bridge", "local"].includes(o["provider"] as string) ? (o["provider"] as ProviderChoice) : DEFAULT_COMPUTE.provider;
  const t = o["temperature"];
  return {
    provider,
    hfToken: str("hfToken", 512),
    endpointUrl: str("endpointUrl"),
    endpointModel: str("endpointModel", 512),
    space: str("space", 512),
    bridgeUrl: str("bridgeUrl", 512),
    bridgeToken: str("bridgeToken", 512),
    temperature: typeof t === "number" && t >= 0 && t <= 2 ? t : DEFAULT_COMPUTE.temperature,
    agentAccess: o["agentAccess"] === true,
    agentMovesView: o["agentMovesView"] !== false,
    agentInput: o["agentInput"] === true,
    agentPort: isValidPort(o["agentPort"]) ? o["agentPort"] : DEFAULT_COMPUTE.agentPort,
  };
}

export type Check = { readonly state: "idle" } | { readonly state: "busy" } | { readonly state: "ok" | "error"; readonly text: string };

interface ComputeState {
  readonly settings: ComputeSettings;
  /** Test connection's last answer. */
  readonly check: Check;
  /** Pairing's last answer. */
  readonly pairing: Check;
  /** In the desktop edition: whether its main process keeps an HF token (the page never holds it); null elsewhere, or
   *  before the main process answered. */
  readonly desktopToken: TokenState | null;
}

function stored(): ComputeSettings {
  try {
    return parseComputeSettings(appStorage()?.getItem(COMPUTE_KEY) ?? null);
  } catch {
    return DEFAULT_COMPUTE;
  }
}

export const useCompute = create<ComputeState>(() => ({ settings: stored(), check: { state: "idle" }, pairing: { state: "idle" }, desktopToken: null }));

onStorageChanged(() => useCompute.setState({ settings: stored(), check: { state: "idle" }, pairing: { state: "idle" } }));

function persist(settings: ComputeSettings): void {
  try {
    appStorage()?.setItem(COMPUTE_KEY, JSON.stringify(settings));
  } catch {
    // Full or refused: the settings hold for this page.
  }
}

export function computeSettings(): ComputeSettings {
  return useCompute.getState().settings;
}

/** Changes settings (and stores them at once); a changed provider or field forgets the last Test connection. */
export function setComputeSettings(patch: Partial<ComputeSettings>): void {
  if (patch.hfToken) forgottenHfTokens.delete(patch.hfToken);
  const settings = parseComputeSettings(JSON.stringify({ ...computeSettings(), ...patch }));
  useCompute.setState({ settings, check: { state: "idle" } });
  persist(settings);
}

/** HF tokens removed with Forget Token in this page, until typed in again: Cancel never puts one back. */
const forgottenHfTokens = new Set<string>();

/** What the Preferences window's Cancel puts back: the settings as they were (pairing apart: a code is used up once, so
 *  the token it gave is kept; and an HF token removed with Forget Token stays removed, whatever was typed after it). */
export function restoreComputeSettings(saved: ComputeSettings): void {
  const now = computeSettings();
  const hfToken = forgottenHfTokens.has(saved.hfToken) ? "" : saved.hfToken;
  setComputeSettings({ ...saved, hfToken, bridgeToken: now.bridgeToken });
}

/** Restore page defaults: every field back to its default, the tokens kept (Forget removes them). */
export function resetComputeSettings(): void {
  const s = computeSettings();
  setComputeSettings({ ...DEFAULT_COMPUTE, hfToken: s.hfToken, bridgeToken: s.bridgeToken });
}

/** The secrets held now, for redacting any text shown. */
export function computeSecrets(s: ComputeSettings = computeSettings()): string[] {
  return [s.hfToken, s.bridgeToken].filter((t) => t.length >= 4);
}

/** The chosen provider's config, or null when none is chosen. */
export function providerConfig(s: ComputeSettings = computeSettings()): ProviderConfig | null {
  switch (s.provider) {
    case "none":
      return null;
    case "hfEndpoint":
      return { kind: "hfEndpoint", baseUrl: s.endpointUrl, model: s.endpointModel, token: s.hfToken };
    case "hfSpace":
      return { kind: "hfSpace", space: s.space, token: s.hfToken };
    case "bridge":
      return { kind: "bridge", url: s.bridgeUrl, token: s.bridgeToken };
    case "local":
      return null;
  }
}

/** Why the chosen provider cannot run yet (none chosen, a field empty, not paired), or null. */
export function computeUnready(s: ComputeSettings = computeSettings()): string | null {
  if (desktop()) return desktopUnready(s);
  if (s.provider === "local") return "This computer runs compute in the desktop app only: choose another provider.";
  const c = providerConfig(s);
  if (!c) return "No compute provider is set up.";
  const missing = missingSetting(c);
  return missing ? `The ${c.kind === "hfEndpoint" ? "HF Endpoint" : c.kind === "hfSpace" ? "HF Space" : "local bridge"} needs ${missing}.` : null;
}

/** The fetch the compute host uses: the page's, or a stand-in a test sets. */
let env: ComputeEnv = { fetch: (...a) => globalThis.fetch(...a) };

export function setComputeEnv(e: ComputeEnv | null): void {
  env = e ?? { fetch: (...a) => globalThis.fetch(...a) };
}

/** A host for the settings now (a test may hand its own to the vectorize flow instead). */
export function computeHost(s: ComputeSettings = computeSettings()): ComputeHost | null {
  const d = desktop();
  if (d) return desktopProviders.includes(s.provider) && s.provider !== "none" ? desktopHost(d, s) : null;
  const c = providerConfig(s);
  return c ? createComputeHost(c, env) : null;
}

/** A message for the screen: an error's own text, redacted. */
export function shownError(e: unknown, s: ComputeSettings = computeSettings()): string {
  const text = isComputeError(e) ? e.message : errorText(e);
  return redact(text, computeSecrets(s));
}

/** Test connection: asks the chosen provider a cheap question and shows its answer. */
export async function testConnection(): Promise<void> {
  const s = computeSettings();
  const host = computeHost(s);
  if (!host) return useCompute.setState({ check: { state: "error", text: "Choose a provider first." } });
  useCompute.setState({ check: { state: "busy" } });
  try {
    const text = await host.check();
    if (computeSettings() === s) useCompute.setState({ check: { state: "ok", text: redact(text, computeSecrets(s)) } });
  } catch (e) {
    if (computeSettings() === s) useCompute.setState({ check: { state: "error", text: shownError(e, s) } });
  }
}

/** Pair: sends the code the bridge printed; keeps the token it answers. */
export async function pairWithBridge(code: string): Promise<boolean> {
  const s = computeSettings();
  if (!code.trim()) {
    useCompute.setState({ pairing: { state: "error", text: "Type the code the bridge printed in its terminal." } });
    return false;
  }
  useCompute.setState({ pairing: { state: "busy" } });
  try {
    const token = await pairBridge(env, s.bridgeUrl, code);
    setComputeSettings({ bridgeToken: token });
    useCompute.setState({ pairing: { state: "ok", text: "Paired: NuoCAD keeps the bridge's token in this browser." } });
    return true;
  } catch (e) {
    useCompute.setState({ pairing: { state: "error", text: redact(shownError(e, s), [code]) } });
    return false;
  }
}

/** Forgets a token (the HF token, or the pairing with the bridge). */
export function forgetToken(which: "hfToken" | "bridgeToken"): void {
  const held = computeSettings()[which];
  setComputeSettings({ [which]: "" });
  if (which === "hfToken" && held) forgottenHfTokens.add(held);
  if (which === "bridgeToken") useCompute.setState({ pairing: { state: "idle" } });
}

// The desktop edition (docs/plans/2026-12-20-electron-edition.md, step EL3; docs/compute-bridge.md "Electron"): the
// compute host runs in the app's main process, which keeps the HF token; this page sends it the provider's fields and
// its tasks, and gets the results. The bridge provider gives way to "This computer": the bridge config's programs, run
// by the app itself.

/** The providers the desktop edition offers. */
export const desktopProviders: readonly ProviderChoice[] = ["none", "hfEndpoint", "hfSpace", "local"];

function desktopUnready(s: ComputeSettings): string | null {
  switch (s.provider) {
    case "none":
    case "bridge":
      return "No compute provider is set up.";
    case "hfEndpoint":
      return !s.endpointUrl.trim() ? "The HF Endpoint needs the Endpoint's URL." : !s.endpointModel.trim() ? "The HF Endpoint needs the model name." : null;
    case "hfSpace":
      return !s.space.trim() ? "The HF Space needs the Space." : null;
    case "local":
      return null;
  }
}

const DESKTOP_LABELS: Readonly<Record<string, string>> = { hfEndpoint: "HF Endpoint", hfSpace: "HF Space", local: "this computer" };

function toComputeError(a: { code: ComputeErrorCode; message: string; retryable: boolean }): ComputeError {
  return new ComputeError(a.code, a.message, { retryable: a.retryable });
}

function desktopHost(d: DesktopApi, s: ComputeSettings): ComputeHost {
  return {
    describe: () => (s.provider === "hfEndpoint" ? `HF Endpoint ${s.endpointUrl}` : s.provider === "hfSpace" ? `HF Space ${s.space}` : (DESKTOP_LABELS[s.provider] ?? s.provider)),
    async run(task, options = {}) {
      const job = crypto.randomUUID();
      const cancel = () => d.compute.cancel(job);
      if (options.signal?.aborted) throw new ComputeError("cancelled", "Cancelled.");
      options.signal?.addEventListener("abort", cancel, { once: true });
      try {
        // The provider these settings name (the ones this host was made with, maybe a while ago): the main process refuses
        // the job if its own has changed since.
        const a = await d.compute.run(job, task, (p) => options.onProgress?.(p), desktopProvider(s));
        if (!a.ok) throw toComputeError(a);
        return a.output as never;
      } finally {
        options.signal?.removeEventListener("abort", cancel);
      }
    },
    async check() {
      const a = await d.compute.check();
      if (!a.ok) throw toComputeError(a);
      return String(a.output);
    },
  };
}

/** The provider as the main process names it (it has no bridge: the page reaches that one itself). */
const desktopProvider = (s: ComputeSettings) => (s.provider === "bridge" ? "none" : s.provider);

/** The main process's view of the settings: the provider and its fields, never a token. */
function tellDesktop(d: DesktopApi, s: ComputeSettings): void {
  d.compute.configure({ provider: desktopProvider(s), endpointUrl: s.endpointUrl, endpointModel: s.endpointModel, space: s.space });
}

/** Keeps the HF token in the desktop app's main process (or, with "", forgets it). A token an earlier browser-side
 *  setting left in the page's storage goes too: the user's Keep or Forget replaces it, so it never comes back later. */
export async function setDesktopToken(token: string): Promise<void> {
  const d = desktop();
  if (!d) return;
  useCompute.setState({ desktopToken: await d.compute.setToken(token.trim() || null), check: { state: "idle" } });
  // As Forget Token: Preferences' Cancel never puts it back (restoreComputeSettings).
  if (computeSettings().hfToken) forgetToken("hfToken");
}

/** The desktop edition follows the settings: the main process is told each change, and a token an earlier
 *  browser-side setting left in the page's storage goes to the main process and out of the page. */
function followDesktop(d: DesktopApi, s: ComputeSettings): void {
  tellDesktop(d, s);
  if (s.hfToken && !movedToken) {
    // Once, for the destination set at the start, and out of the page's storage as soon as the main process has it,
    // even if it could not keep it on disk (it then says the token lasts until the app quits): a copy left in the page
    // would be kept at a later start for whatever address is set by then.
    movedToken = true;
    const t = s.hfToken;
    void d.compute.setToken(t).then((k) => {
      useCompute.setState({ desktopToken: k });
      if (k.hasToken && computeSettings().hfToken === t) forgetToken("hfToken");
    });
  }
}
/** The token from the page's storage was sent to the main process (this start). */
let movedToken = false;

{
  const d = desktop();
  if (d) {
    // Subscribed first: a token moved out of the page's storage at the start changes the settings, and the subscription
    // then tells the main process the provider and its fields.
    useCompute.subscribe((n, p) => n.settings !== p.settings && followDesktop(d, n.settings));
    followDesktop(d, computeSettings());
    void d.compute.tokenState().then((t) => useCompute.getState().desktopToken === null && useCompute.setState({ desktopToken: t }));
  }
}
