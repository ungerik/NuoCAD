// Help › MCP Tutorial (docs/mcp-tutorial.md, compiled into generated/mcp-tutorial.ts): detects whether NuoCAD is
// running in a web browser or in NuoCAD Desktop (src/ui/desktop.ts `desktop()`), builds a live-customized tutorial view, and opens it in a new tab/window — or falls back
// to the CSP-safe in-app modal (dialogs/McpTutorialWindow.tsx) when window.open is blocked.

import { create } from "zustand";
import { version } from "../../package.json";
import { DEFAULT_BRIDGE_PORT, DEFAULT_BRIDGE_URL } from "../compute/bridgeProtocol";
import type { AgentServerState } from "../electron/api.js";
import { MCP_TUTORIAL_DATA, type TutorialEdition, type TutorialTocEntry } from "./generated/mcp-tutorial.js";
import { useAgent } from "./agent/agent";
import { useCompute } from "./compute";
import { desktop } from "./desktop";
import { architectureDiagram, escapeHtml, statusCards, wrapStandaloneTutorialHtml } from "./mcpTutorialTemplate";
import { useStore } from "./store";
import type { ThemeName } from "./themeName.js";

export type { TutorialEdition as McpEdition };

export interface McpTutorialOptions {
  /** Override automatic Web vs Electron detection. */
  readonly edition?: TutorialEdition;
  /** Host application name shown in the tutorial (default "NuoCAD"). */
  readonly appName?: string;
  /** Override the MCP endpoint URL shown in commands (default `<bridgeUrl>/mcp` on web, `http://127.0.0.1:<port>/mcp` on Electron). */
  readonly mcpUrl?: string;
  /** Custom opener for embedding/Electron hosts that want to display the HTML in a BrowserWindow or external browser. */
  readonly open?: (html: string, edition: TutorialEdition) => void;
}

export interface McpTutorialContext {
  readonly edition?: TutorialEdition;
  readonly theme?: ThemeName;
  readonly appName?: string;
  readonly version?: string;
  readonly bridgeUrl?: string;
  readonly mcpUrl?: string;
  readonly agentPort?: number;
  readonly origin?: string;
  readonly agentAccess?: boolean;
  readonly paired?: boolean;
  readonly linked?: boolean;
  readonly server?: AgentServerState | null;
}

export interface RenderedMcpTutorialView {
  readonly edition: TutorialEdition;
  readonly editionLabel: string;
  readonly appName: string;
  readonly version: string;
  /** Plain text title (never pre-HTML-escaped). */
  readonly title: string;
  readonly toc: readonly TutorialTocEntry[];
  readonly statusHtml: string;
  readonly archHtml: string;
  readonly bodyHtml: string;
  readonly fullHtml: string;
}

export interface McpTutorialModalState {
  readonly open: boolean;
  readonly view: RenderedMcpTutorialView | null;
}

export const useMcpTutorial = create<McpTutorialModalState>()(() => ({
  open: false,
  view: null,
}));

let configuredOptions: McpTutorialOptions = {};
let lastBlobUrl: string | null = null;

/** Configures host overrides for the MCP tutorial (called by mountNuoCAD when MountOptions.mcpTutorial is set). */
export function configureMcpTutorial(options: McpTutorialOptions | undefined): () => void {
  const prev = configuredOptions;
  const next = options ?? {};
  configuredOptions = next;
  return () => {
    if (configuredOptions === next) configuredOptions = prev;
    // The in-app window shows this host's endpoint and name: it closes with the host rather than outlive it.
    closeMcpTutorial();
  };
}

/** Which tutorial fits: the Electron edition only in NuoCAD Desktop (its preload, `desktop()`), the one Electron app
 *  with the built-in MCP listener. Any other Electron host (VS Code's Simple Browser, an app embedding `nuocad/ui`)
 *  runs NuoCAD as the web app, so it gets the web edition unless it sets `MountOptions.mcpTutorial.edition`. */
export function detectMcpEdition(env?: { readonly desktopEdition?: string | null }): TutorialEdition {
  if (!env && configuredOptions.edition) return configuredOptions.edition;
  if (env) return env.desktopEdition === "desktop" ? "electron" : "web";
  return desktop() ? "electron" : "web";
}

function normalizeBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, "") || DEFAULT_BRIDGE_URL;
}

function healthUrlForMcp(mcpUrl: string, fallbackBase: string): string {
  try {
    const u = new URL(mcpUrl);
    return `${u.origin}/v1/health`;
  } catch {
    return `${fallbackBase}/v1/health`;
  }
}

/** One shell word for any text, in single quotes: an apostrophe inside closes the quote, adds an escaped one and reopens. */
function shellWord(text: string): string {
  return `'${text.replace(/'/g, `'\\''`)}'`;
}

function interpolatePlain(text: string, vars: Readonly<Record<string, string>>): string {
  return text.replace(/\{\{(\w+)\}\}/g, (match, key: string) => (key in vars ? vars[key]! : match));
}

function interpolateHtml(html: string, vars: Readonly<Record<string, string>>): string {
  return html.replace(/\{\{(\w+)\}\}/g, (match, key: string) => (key in vars ? escapeHtml(vars[key]!) : match));
}

/** Builds both the structured parts (for the CSP-safe in-app modal) and the complete self-contained HTML document. */
export function renderMcpTutorialView(ctx: McpTutorialContext = {}): RenderedMcpTutorialView {
  const edition = ctx.edition ?? detectMcpEdition();
  const compiled = MCP_TUTORIAL_DATA[edition];
  const appName = ctx.appName ?? configuredOptions.appName ?? "NuoCAD";
  const ver = ctx.version ?? version;
  const theme: ThemeName = ctx.theme ?? useStore.getState().theme;
  const compute = useCompute.getState().settings;
  const agentState = useAgent.getState();
  const server = ctx.server !== undefined ? ctx.server : agentState.server;
  const bridgeUrl = normalizeBaseUrl(ctx.bridgeUrl ?? compute.bridgeUrl ?? DEFAULT_BRIDGE_URL);
  const electronPort =
    ctx.agentPort ?? (server?.state === "listening" ? server.port : compute.agentPort || DEFAULT_BRIDGE_PORT);
  const electronBase = `http://127.0.0.1:${electronPort}`;
  const mcpUrl =
    ctx.mcpUrl ?? configuredOptions.mcpUrl ?? (edition === "electron" ? `${electronBase}/mcp` : `${bridgeUrl}/mcp`);
  const healthUrl = healthUrlForMcp(mcpUrl, edition === "electron" ? electronBase : bridgeUrl);
  const origin = ctx.origin ?? (typeof location !== "undefined" && location.origin ? location.origin : "https://nuocad.com");
  const agentAccess = ctx.agentAccess ?? compute.agentAccess;
  const paired = ctx.paired ?? compute.bridgeToken !== "";
  const linked = ctx.linked ?? agentState.link.state === "linked";
  const editionLabel = edition === "electron" ? "Electron Edition" : "Web Edition";

  const vars: Record<string, string> = {
    appName,
    version: ver,
    bridgeUrl,
    mcpUrl,
    // The copied shell commands take the endpoints as quoted words: an embedding host may configure any URL.
    mcpUrlShell: shellWord(mcpUrl),
    healthUrl,
    healthUrlShell: shellWord(healthUrl),
    origin,
    editionLabel,
  };

  const title = interpolatePlain(compiled.title, vars);
  const bodyHtml = interpolateHtml(compiled.bodyHtml, vars);
  const statusHtml = statusCards(edition, { appName, bridgeUrl, mcpUrl, origin, agentAccess, paired, linked, server });
  const archHtml = architectureDiagram(edition, appName, mcpUrl);
  const fullHtml = wrapStandaloneTutorialHtml({
    edition,
    editionLabel,
    theme,
    appName,
    version: ver,
    title,
    toc: compiled.toc,
    statusHtml,
    archHtml,
    bodyHtml,
  });

  return { edition, editionLabel, appName, version: ver, title, toc: compiled.toc, statusHtml, archHtml, bodyHtml, fullHtml };
}

/** Builds the complete, self-contained HTML tutorial customized to the detected (or given) Web or Electron edition. */
export function renderMcpTutorialHtml(ctx: McpTutorialContext = {}): string {
  return renderMcpTutorialView(ctx).fullHtml;
}

/** Opens the customized MCP HTML tutorial in a new tab/window, falling back to an in-app modal viewer if blocked
 *  (e.g. browser pop-up blocker or Electron's setWindowOpenHandler). */
export function openMcpTutorial(ctx: McpTutorialContext = {}): "custom" | "tab" | "modal" {
  const view = renderMcpTutorialView(ctx);

  if (configuredOptions.open) {
    configuredOptions.open(view.fullHtml, view.edition);
    return "custom";
  }

  if (typeof window !== "undefined" && typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
    const url = URL.createObjectURL(new Blob([view.fullHtml], { type: "text/html;charset=utf-8" }));
    const opened = window.open(url, "_blank");
    if (opened) {
      try {
        opened.opener = null;
      } catch {
        // Cross-origin/sandboxed window handles may disallow setting opener.
      }
      if (lastBlobUrl) URL.revokeObjectURL(lastBlobUrl);
      lastBlobUrl = url;
      return "tab";
    }
    URL.revokeObjectURL(url);
  }

  useMcpTutorial.setState({ open: true, view });
  return "modal";
}

export function closeMcpTutorial(): void {
  useMcpTutorial.setState({ open: false });
}

/** Downloads the rendered HTML tutorial as a standalone `.html` file. */
export function downloadMcpTutorial(html: string, edition: TutorialEdition): void {
  const url = URL.createObjectURL(new Blob([html], { type: "text/html;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `nuocad-mcp-tutorial-${edition}.html`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
