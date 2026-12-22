// @vitest-environment happy-dom
// Help › MCP Tutorial, build-time Markdown-to-HTML compiler (scripts/gen-mcp-tutorial.ts), Web vs Electron
// customization (src/ui/mcpTutorial.ts, mcpTutorialTemplate.ts, dialogs/McpTutorialWindow.tsx), and
// Preferences › Compute & MCP UX + keyboard/modal stacking regressions.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { filterEdition, generateModule, parseCliArgs, renderMarkdown, resolveTutorialLink } from "../scripts/gen-mcp-tutorial.js";
import { useAgent } from "../src/ui/agent/agent.js";
import { closeMcpTutorial, configureMcpTutorial, detectMcpEdition, openMcpTutorial, renderMcpTutorialHtml, renderMcpTutorialView, useMcpTutorial } from "../src/ui/mcpTutorial.js";
import { statusCards } from "../src/ui/mcpTutorialTemplate.js";
import { DEFAULT_COMPUTE, setComputeEnv, setComputeSettings, useCompute } from "../src/ui/compute.js";
import { ComputePage } from "../src/ui/dialogs/ComputePage.js";
import { McpTutorialWindow } from "../src/ui/dialogs/McpTutorialWindow.js";
import { version } from "../src/version.js";
import { PreferencesWindow } from "../src/ui/dialogs/Preferences.js";
import { openPreferences, PAGES, searchHits, usePrefsWindow } from "../src/ui/dialogs/prefsPages.js";
import { installKeys } from "../src/ui/keys.js";
import { anyModalOpen } from "../src/ui/modals.js";
import { configurePrefsStorage } from "../src/ui/prefs.js";
import { AppBar } from "../src/ui/shell/AppBar.js";
import { connected } from "./ui-support.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ROOT = path.resolve(import.meta.dirname, "..");

let root: Root | null = null;
let host: HTMLElement | null = null;
let cleanupConfig: (() => void) | null = null;

beforeEach(() => {
  configurePrefsStorage({ storage: null });
  setComputeSettings(DEFAULT_COMPUTE);
  useCompute.setState({ check: { state: "idle" }, pairing: { state: "idle" } });
  useAgent.setState({ link: { state: "off" }, call: null, showing: null, debugProblem: null, found: null, server: null });
  closeMcpTutorial();
  usePrefsWindow.setState({ open: false, page: 0, filter: "", cursor: 0, reveal: null, snapshot: null, chosen: new Set(), compute: null });
});

afterEach(() => {
  cleanupConfig?.();
  cleanupConfig = null;
  act(() => root?.unmount());
  host?.remove();
  root = host = null;
  document.body.innerHTML = "";
  setComputeEnv(null);
  closeMcpTutorial();
  vi.restoreAllMocks();
});

function render(...els: Parameters<typeof createElement>[0][]): HTMLElement {
  host = document.createElement("div");
  document.body.append(host);
  const r = createRoot(host);
  root = r;
  act(() => r.render(createElement("div", null, ...els.map((e, i) => createElement(e as never, { key: i })))));
  return host;
}

describe("scripts/gen-mcp-tutorial.ts", () => {
  // The generator keeps each edition's blocks to that edition, renders tabs, callouts, code and links (repo-relative
  // links must still resolve from the standalone page), and refuses unknown flags rather than overwrite the module.
  it("filters edition blocks, renders tabs with roving tabindex, rewrites relative links, and enforces CLI args", () => {
    const sample = [
      "# Sample <Title> & Co",
      "",
      "<!-- edition:web -->",
      "Web only with [bridge doc](compute-bridge.md).",
      "<!-- /edition -->",
      "<!-- edition:electron -->",
      "Electron only with [plugin](../plugins/nuocad/README.md).",
      "<!-- /edition -->",
      "",
      "## Setup",
      "",
      "> [!TIP]",
      "> Use `npx --no-install` safely.",
      "",
      "<!-- tabs -->",
      "<!-- tab:Claude Code -->",
      "```sh",
      "claude mcp add nuocad",
      "```",
      "<!-- /tab -->",
      "<!-- tab:Codex -->",
      "```sh",
      "codex mcp add nuocad",
      "```",
      "<!-- /tab -->",
      "<!-- /tabs -->",
    ].join("\n");

    const web = renderMarkdown(sample, "web");
    expect(web.title).toBe("Sample <Title> & Co");
    expect(web.toc).toEqual([{ id: "setup", text: "Setup" }]);
    expect(web.bodyHtml).toContain("https://github.com/ungerik/NuoCAD/blob/main/docs/compute-bridge.md");
    expect(web.bodyHtml).not.toContain("Electron only");
    expect(web.bodyHtml).toContain('class="callout callout-tip"');
    expect(web.bodyHtml).toContain('role="tablist"');
    expect(web.bodyHtml).toContain('tabindex="0"');
    expect(web.bodyHtml).toContain('tabindex="-1"');
    expect(web.bodyHtml).toContain("data-copy");

    const electron = renderMarkdown(sample, "electron");
    expect(electron.bodyHtml).toContain("https://github.com/ungerik/NuoCAD/blob/main/plugins/nuocad/README.md");
    expect(electron.bodyHtml).not.toContain("Web only");

    expect(resolveTutorialLink("https://example.com")).toBe("https://example.com");
    expect(() => filterEdition("<!-- edition:web -->\nmissing close", "web")).toThrow(/unclosed/);
    expect(() => filterEdition("<!-- /edition -->", "web")).toThrow(/unexpected/);

    expect(parseCliArgs([])).toEqual({ kind: "run" });
    expect(parseCliArgs(["--check"])).toEqual({ kind: "check" });
    expect(parseCliArgs(["--help"])).toEqual({ kind: "help" });
    expect(parseCliArgs(["-h"])).toEqual({ kind: "help" });
    expect(parseCliArgs(["--chekc"])).toEqual({ kind: "error", message: "unknown argument: --chekc" });

    // A broken tab marker fails the build instead of silently swallowing the rest of the tutorial into a tab panel.
    const tabs = (...lines: string[]) => () => renderMarkdown(["<!-- tabs -->", ...lines].join("\n"), "web");
    expect(tabs("<!-- tab:A -->", "a", "<!-- tab:B -->")).toThrow(/nested <!-- tab: -->/);
    expect(tabs("<!-- /tab -->")).toThrow(/unexpected <!-- \/tab -->/);
    expect(tabs("<!-- tab:A -->", "a", "<!-- /tabs -->")).toThrow(/unclosed <!-- tab:A --> before <!-- \/tabs -->/);
    expect(tabs("<!-- tab:A -->", "a", "<!-- /tab -->")).toThrow(/unclosed <!-- tabs -->/);

    // Two headings with the same text get distinct anchors, so the table of contents jumps to each.
    expect(renderMarkdown("## Setup\n\n## Setup", "web").toc.map((t) => t.id)).toEqual(["setup", "setup-1"]);

    // Relative links keep their fragment; in-page anchors stay in the page; a path above the repo root is left alone.
    expect(resolveTutorialLink("compute-bridge.md#pairing")).toBe("https://github.com/ungerik/NuoCAD/blob/main/docs/compute-bridge.md#pairing");
    expect(resolveTutorialLink("#step-1")).toBe("#step-1");
    expect(resolveTutorialLink("../../outside.md")).toBe("../../outside.md");
  });

  // The committed module is exactly what the generator makes from docs/mcp-tutorial.md: an edit to the Markdown
  // without `bun scripts/gen-mcp-tutorial.ts` fails here.
  it("matches the committed src/ui/generated/mcp-tutorial.ts file", () => {
    const md = fs.readFileSync(path.join(ROOT, "docs/mcp-tutorial.md"), "utf8");
    const generated = fs.readFileSync(path.join(ROOT, "src/ui/generated/mcp-tutorial.ts"), "utf8");
    expect(generated).toBe(generateModule(md));
  });
});

describe("Web vs Electron edition detection and HTML rendering", () => {
  // Only NuoCAD Desktop's preload picks the Electron text: another Electron host (VS Code's Simple Browser sends
  // "Electron/" in its user agent) runs NuoCAD as the web app, with no built-in listener. Unmounting a host restores
  // the override it replaced, also when it passed no options.
  it("picks the Electron edition only for NuoCAD Desktop's preload and restores config on cleanup", () => {
    expect(detectMcpEdition({ desktopEdition: null })).toBe("web");
    expect(detectMcpEdition({ desktopEdition: "desktop" })).toBe("electron");
    expect(detectMcpEdition({ desktopEdition: "web" })).toBe("web");
    vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 Code/1.99.0 Chrome/134.0.0.0 Electron/35.0.0 Safari/537.36" });
    expect(detectMcpEdition()).toBe("web");
    vi.unstubAllGlobals();

    const stopOuter = configureMcpTutorial({ edition: "electron" });
    expect(detectMcpEdition()).toBe("electron");
    // Unmounting a nested mount with `undefined` must restore the outer config cleanly (no `{}` identity mismatch).
    const stopInner = configureMcpTutorial(undefined);
    expect(detectMcpEdition({ desktopEdition: null })).toBe("web");
    stopInner();
    expect(detectMcpEdition()).toBe("electron");
    // The in-app window shows the host's endpoint: it closes when the host unmounts.
    useMcpTutorial.setState({ open: true });
    stopOuter();
    expect(useMcpTutorial.getState().open).toBe(false);
    expect(detectMcpEdition({ desktopEdition: null })).toBe("web");
  });

  // The web edition shows the bridge address the user set, the allowedOrigins caveat on a non-default origin, and
  // the tab's live pairing state.
  it("customizes the HTML tutorial to Web with live bridge settings and custom origin hint", () => {
    const html = renderMcpTutorialHtml({
      edition: "web",
      theme: "dark",
      bridgeUrl: "http://127.0.0.1:8766/",
      origin: "https://cad.internal.example",
      agentAccess: true,
      paired: false,
      linked: false,
    });
    expect(html).toContain('data-theme="dark"');
    expect(html).toContain('data-edition="web"');
    expect(html).toContain("Web Edition");
    expect(html).toContain("http://127.0.0.1:8766/mcp");
    expect(html).toContain("nuocad-bridge --mcp-setup");
    expect(html).toContain("Local Network Access");
    expect(html).toContain("https://cad.internal.example");
    expect(html).toContain("replaces the default list");
    expect(html).toContain("Enabled · Not paired yet");
    expect(html).not.toContain("Preload IPC");
  });

  // The Electron edition uses the port the app listens on (or is set to) in both the MCP URL and the health check,
  // and never shows the browser's pairing steps.
  it("customizes the HTML tutorial to Electron using live listener port and without web bridge pairing steps", () => {
    setComputeSettings({ agentAccess: true, agentPort: 8768 });
    useAgent.setState({ server: { state: "listening", port: 8770, linked: true, sessions: 1 }, link: { state: "linked" } });
    const html = renderMcpTutorialHtml({
      edition: "electron",
      theme: "light",
      appName: "Wingwright Studio",
    });
    expect(html).toContain('data-theme="light"');
    expect(html).toContain('data-edition="electron"');
    expect(html).toContain("Electron Edition");
    expect(html).toContain("Wingwright Studio");
    expect(html).toContain("http://127.0.0.1:8770/mcp");
    expect(html).toContain("curl -s 'http://127.0.0.1:8770/v1/health'");
    expect(html).toContain("Listening &amp; Linked");
    expect(html).toContain("Preload IPC");
    expect(html).toContain("Copy Setup Commands");
    expect(html).toContain("nuocad-desktop");
    expect(html).toContain("Open MCP Debug Window");
    expect(html).not.toContain("Step 2: Pair and enable MCP in this tab");
    expect(html).not.toContain("nuocad-bridge --mcp-setup");
  });

  // Host-supplied values (app name, MCP URL) are escaped once: no raw HTML gets in, and the plain-text title is not
  // escaped twice.
  it("escapes dynamic runtime values in HTML without double-escaping plain text title", () => {
    const view = renderMcpTutorialView({
      edition: "electron",
      appName: 'A & B <script>alert("xss")</script>',
      mcpUrl: 'http://127.0.0.1:8765/mcp?x="><img src=x>',
    });
    expect(view.title).not.toContain("&amp;");
    expect(view.fullHtml).not.toContain('<script>alert("xss")</script>');
    expect(view.fullHtml).toContain("A &amp; B &lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;");
    expect(view.fullHtml).not.toContain("&amp;amp;");
    expect(view.fullHtml).not.toContain('"><img src=x>');
  });

  // The setup commands are copied into a terminal as they stand, and an embedding host may configure any endpoint URL:
  // each URL must stay one shell word, an apostrophe or a parenthesis in it included (a URL in plain single quotes
  // breaks at its first apostrophe).
  it("keeps a configured endpoint URL one shell word in the copied commands", () => {
    const mcpUrl = "https://example.test/'team(1)'/mcp";
    for (const edition of ["web", "electron"] as const) {
      const html = renderMcpTutorialView({ edition, mcpUrl }).fullHtml;
      const line = html.match(/codex mcp add nuocad --url (.*?) --bearer-token-env-var NUOCAD_MCP_TOKEN/)?.[1];
      expect(line).toBe(`'https://example.test/'\\''team(1)'\\''/mcp'`);
      // The shell reads it back as the one URL configured.
      expect(execFileSync("/bin/sh", ["-c", `printf %s ${line}`], { encoding: "utf8" })).toBe(mcpUrl);
    }
  });

  // The tutorial's status card is the first thing a user reads to learn why an agent cannot connect. Each listener and
  // link state gets its own pill; a port held by another program must never read as "Listening & Linked" just because
  // the window was linked before, and the holder's name (from outside the page) is escaped.
  it("shows the status card for every Electron listener state and every Web pairing state", () => {
    const base = { appName: "NuoCAD", bridgeUrl: "http://127.0.0.1:8765", mcpUrl: "http://127.0.0.1:8765/mcp", origin: "https://nuocad.com", agentAccess: true, paired: false, linked: false, server: null };
    const pill = (html: string) => /<span class="pill (\w+)">([^<]*)<\/span>/.exec(html)!.slice(1);

    expect(pill(statusCards("electron", { ...base, agentAccess: false, linked: true }))).toEqual(["dim", "Off (enable in Preferences › Compute &amp; MCP)"]);
    expect(pill(statusCards("electron", { ...base, linked: true, server: { state: "taken", port: 8765, holder: "<evil>", free: 8766 } }))).toEqual(["warn", "Port 8765 in use by &lt;evil&gt;"]);
    expect(pill(statusCards("electron", { ...base, server: { state: "taken", port: 8765, holder: null, free: null } }))).toEqual(["warn", "Port 8765 in use"]);
    expect(pill(statusCards("electron", { ...base, linked: true, server: { state: "failed", port: 8765, message: "EACCES" } }))).toEqual(["warn", "Listener error"]);
    expect(pill(statusCards("electron", { ...base, server: { state: "starting", port: 8765 } }))).toEqual(["warn", "Starting listener…"]);
    expect(pill(statusCards("electron", { ...base, server: { state: "listening", port: 8765, linked: false, sessions: 0 } }))).toEqual(["warn", "Listening · No window linked"]);
    expect(pill(statusCards("electron", { ...base, server: { state: "listening", port: 8765, linked: true, sessions: 1 } }))).toEqual(["ok", "Listening &amp; Linked"]);
    expect(pill(statusCards("electron", base))).toEqual(["warn", "Enabled"]);

    expect(pill(statusCards("web", { ...base, agentAccess: false, linked: true }))).toEqual(["ok", "Linked"]);
    expect(pill(statusCards("web", { ...base, paired: true }))).toEqual(["warn", "Enabled · Waiting for bridge"]);
    expect(pill(statusCards("web", base))).toEqual(["warn", "Enabled · Not paired yet"]);
    expect(pill(statusCards("web", { ...base, agentAccess: false }))).toEqual(["dim", "Off (enable in Preferences › Compute &amp; MCP)"]);

    // The allowedOrigins hint shows only for an origin the bridge does not allow by default (and never for an opaque
    // "null" origin such as a file:// page).
    for (const origin of ["https://nuocad.com", "http://localhost:5173", "null", ""]) expect(statusCards("web", { ...base, origin })).not.toContain("Custom Origin");
    expect(statusCards("web", { ...base, origin: "https://cad.example" })).toContain("<code>https://cad.example</code>");
  });
});

describe("Help › MCP Tutorial menu, viewer, and modal key guards", () => {
  // Help › MCP Tutorial opens the page in a new tab that cannot reach back through window.opener.
  it("appears in the Help menu and opens a Blob tab with opener cleared", async () => {
    await connected();
    const fakeWin = { opener: window as Window | null };
    const opened: unknown[][] = [];
    vi.spyOn(window, "open").mockImplementation((...args: unknown[]) => {
      opened.push(args);
      return fakeWin as unknown as Window;
    });
    const el = render(AppBar, McpTutorialWindow);
    act(() => el.querySelector<HTMLButtonElement>('button[title="Help"]')!.click());
    const items = [...el.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    const mcpItem = items.find((i) => i.textContent === "MCP Tutorial");
    expect(mcpItem).toBeDefined();
    act(() => mcpItem!.click());
    expect(opened.length).toBe(1);
    expect(String(opened[0]![0])).toMatch(/^blob:/);
    expect(opened[0]![1]).toBe("_blank");
    expect(fakeWin.opener).toBeNull();
    expect(useMcpTutorial.getState().open).toBe(false);
  });

  // With pop-ups blocked the tutorial opens in the in-app window (no iframe, for Electron's CSP): arrow keys move
  // between tabs, Ctrl+, does not open Preferences behind it, and Esc closes it.
  it("falls back to a CSP-safe modal, supports click + arrow-key tabs, blocks global shortcuts, and closes on Esc", async () => {
    await connected();
    vi.spyOn(window, "open").mockReturnValue(null);
    cleanupConfig = configureMcpTutorial({ edition: "electron" });
    const stopKeys = installKeys();
    try {
      const el = render(AppBar, McpTutorialWindow);
      const helpBtn = el.querySelector<HTMLButtonElement>('button[title="Help"]')!;
      helpBtn.focus();
      act(() => helpBtn.click());
      const mcpItem = [...el.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((i) => i.textContent === "MCP Tutorial")!;
      act(() => mcpItem.click());

      const dialog = el.querySelector('[role="dialog"][aria-label="MCP Tutorial (Electron)"]');
      expect(dialog).not.toBeNull();
      expect(dialog!.querySelector("iframe")).toBeNull();
      expect(anyModalOpen()).toBe(true);
      expect(dialog!.querySelector(".prefs-title span")!.textContent?.replace(/\s+/g, " ").trim()).toBe(`MCP Tutorial Electron Edition v${version}`);

      // Ctrl+, must not open Preferences behind the open tutorial modal.
      act(() => void document.body.dispatchEvent(new KeyboardEvent("keydown", { key: ",", ctrlKey: true, bubbles: true, cancelable: true })));
      expect(usePrefsWindow.getState().open).toBe(false);

      // Keyboard ArrowRight / ArrowLeft switches tabs inside the modal.
      const tabs = [...dialog!.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
      expect(tabs.map((t) => t.textContent)).toEqual(["Claude Code", "Codex", "Antigravity", "Any MCP Client"]);
      tabs[0]!.focus();
      act(() => void tabs[0]!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true })));
      expect(tabs[1]!.getAttribute("aria-selected")).toBe("true");
      const panels = [...dialog!.querySelectorAll<HTMLElement>('[role="tabpanel"]')];
      expect(panels[0]!.hidden).toBe(true);
      expect(panels[1]!.hidden).toBe(false);
      act(() => void tabs[1]!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true })));
      expect(tabs[0]!.getAttribute("aria-selected")).toBe("true");

      act(() => void document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
      expect(el.querySelector('[role="dialog"]')).toBeNull();
      expect(anyModalOpen()).toBe(false);
    } finally {
      stopKeys();
    }
  });

  // Esc in a tutorial opened from Preferences closes the tutorial alone: Preferences stays open and keeps the edits
  // the user has not applied yet.
  it("preserves unsaved Preferences changes when MCP Tutorial modal opens from Preferences and closes with Esc", () => {
    vi.spyOn(window, "open").mockReturnValue(null);
    openPreferences("Compute");
    const el = render(PreferencesWindow, McpTutorialWindow);

    // Toggle MCP access on (not yet applied via OK/Apply).
    const mcpCheck = el.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    act(() => mcpCheck.click());
    expect(useCompute.getState().settings.agentAccess).toBe(true);

    // Open MCP Tutorial from inside Preferences (falls back to modal because window.open returns null).
    const tutorialBtn = [...el.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Open MCP Tutorial…")!;
    act(() => tutorialBtn.click());
    expect(useMcpTutorial.getState().open).toBe(true);
    expect(usePrefsWindow.getState().open).toBe(true);

    // Typing a letter while reading the tutorial must NOT append to Preferences' search filter.
    act(() => void document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "z", bubbles: true, cancelable: true })));
    expect(usePrefsWindow.getState().filter).toBe("");

    // Pressing Esc closes ONLY the tutorial; Preferences stays open and keeps agentAccess = true.
    act(() => void document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
    expect(useMcpTutorial.getState().open).toBe(false);
    expect(usePrefsWindow.getState().open).toBe(true);
    expect(useCompute.getState().settings.agentAccess).toBe(true);
  });

  it("delegates to a host's custom open callback when configured", () => {
    const calls: { html: string; edition: string }[] = [];
    cleanupConfig = configureMcpTutorial({
      edition: "electron",
      open: (html, edition) => calls.push({ html, edition }),
    });
    expect(openMcpTutorial()).toBe("custom");
    expect(calls.length).toBe(1);
    expect(calls[0]!.edition).toBe("electron");
    expect(calls[0]!.html).toContain("Electron Edition");
  });
});

describe("Preferences › Compute & MCP UX improvements", () => {
  // Searching "MCP" finds the Compute & MCP page's MCP row, which keeps the pairing controls even with the Local
  // bridge provider chosen, and links to the tutorial.
  it("labels the page Compute & MCP, surfaces MCP directly in search with pairing visible, and links the tutorial", () => {
    const computePage = PAGES.find((p) => p.id === "Compute")!;
    expect(computePage.label).toBe("Compute & MCP");
    expect(computePage.subtitle).toMatch(/MCP/);
    expect(searchHits("MCP").map((h) => h.label)).toEqual(["MCP & Agent access"]);

    const customOpen = vi.fn();
    cleanupConfig = configureMcpTutorial({ open: customOpen });
    setComputeSettings({ provider: "bridge", agentAccess: true });
    openPreferences("Compute");
    const el = render(PreferencesWindow);
    expect(el.textContent).toContain("MCP & Agent access");
    expect(el.textContent).toContain("Let a local agent work in this tab (MCP)");

    // Searching "MCP" while provider === "bridge" must still display the Pairing input.
    const search = el.querySelector<HTMLInputElement>(".prefs-search")!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "MCP");
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(el.querySelector('input[aria-label="Pairing code"]')).not.toBeNull();

    const tutorialBtn = [...el.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Open MCP Tutorial…")!;
    act(() => tutorialBtn.click());
    expect(customOpen).toHaveBeenCalledTimes(1);
  });

  // Enter in the Pairing code field pairs, also inside the Preferences window, whose capture-phase key handler must
  // let Enter through to text fields.
  it("submits the pairing code on Enter inside PreferencesWindow", async () => {
    const sent: string[] = [];
    const mockToken = "bridgeTOKEN_0123456789_ABCD_EFGH";
    setComputeEnv({
      fetch: (async (u: RequestInfo | URL, init: RequestInit = {}) => {
        sent.push(String(u));
        const body = JSON.parse(String(init.body)) as { code: string };
        return new Response(JSON.stringify({ token: body.code === "ABCD-EFGH" ? mockToken : "" }), { status: 200, headers: { "Content-Type": "application/json" } });
      }) as typeof fetch,
    });
    setComputeSettings({ agentAccess: true });
    openPreferences("Compute");
    const el = render(PreferencesWindow);
    const input = el.querySelector<HTMLInputElement>('input[aria-label="Pairing code"]')!;
    input.focus();
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "ABCD-EFGH");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    for (let i = 0; i < 100 && !useCompute.getState().settings.bridgeToken; i++) await act(() => new Promise((r) => setTimeout(r, 5)));
    expect(sent.some((u) => u.endsWith("/v1/pair"))).toBe(true);
    expect(useCompute.getState().settings.bridgeToken).toBe(mockToken);
  });

  // With a checkbox focused, typed letters go to the Preferences search box.
  it("lets typing search Preferences even when a checkbox has focus", () => {
    openPreferences("Compute");
    const el = render(PreferencesWindow);
    const checkbox = el.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    checkbox.focus();
    act(() => {
      checkbox.dispatchEvent(new KeyboardEvent("keydown", { key: "m", bubbles: true, cancelable: true }));
    });
    expect(usePrefsWindow.getState().filter).toBe("m");
  });

  // The Compute & MCP page draws its two rows separately, and the MCP row adds the bridge's address and pairing while
  // searching. A search both rows match ("pairing", "Local bridge") with the Local bridge provider chosen must still
  // show one Bridge address and one Pairing code field, not a copy under each row with its own half-typed code.
  it("shows the bridge's address and pairing once when a search matches both Compute & MCP rows", () => {
    setComputeSettings({ provider: "bridge", agentAccess: true });
    openPreferences("Compute");
    const el = render(PreferencesWindow);
    expect(el.querySelectorAll('input[aria-label="Pairing code"]').length).toBe(1);
    const search = el.querySelector<HTMLInputElement>(".prefs-search")!;
    for (const query of ["MCP", "Unlimited", "pairing", "Local bridge"]) {
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, query);
        search.dispatchEvent(new Event("input", { bubbles: true }));
      });
      expect([query, el.querySelectorAll('input[aria-label="Pairing code"]').length]).toEqual([query, 1]);
      expect([query, el.querySelectorAll('input[aria-label="Bridge address"]').length]).toEqual([query, 1]);
    }
  });
});

describe("the in-app tutorial's stylesheet", () => {
  // The base layer (src/ui/styles/index.css) clears list markers and heading weight under .nuocad-root, and the
  // tutorial window renders inside it: without its own rules the numbered setup steps lose their numbers and the
  // section headings their weight. fails_when=dialogs.css drops the tutorial's list-style or heading font-weight rules, or its
  // code blocks go back to fixed colours that ignore the theme.
  const css = fs.readFileSync(path.resolve(import.meta.dirname, "../src/ui/styles/dialogs.css"), "utf8");
  // Every rule whose selector list ends with `selector`, joined (`.a,\n  .b { … }` and a later `.b { … }` both count).
  const rule = (selector: string) =>
    [...css.matchAll(new RegExp(`^\\s*${selector.replace(/\./g, "\\.")} \\{([^}]*)\\}`, "gm"))].map((m) => m[1]).join("\n");

  it("puts the list markers back", () => {
    expect(fs.readFileSync(path.resolve(import.meta.dirname, "../src/ui/styles/index.css"), "utf8")).toMatch(/\.nuocad-root ol,[^{]*\{[^}]*list-style: none/);
    expect(rule(".tutorial-prose ol")).toContain("list-style: decimal");
    expect(rule(".tutorial-prose ul")).toContain("list-style: disc");
  });

  it("keeps the headings bold", () => {
    for (const selector of [".tutorial-h1", ".tutorial-prose h2", ".tutorial-prose h3"]) {
      expect(rule(selector), selector).toMatch(/font-weight: (?:600|700)/);
    }
  });

  it("draws code blocks in the theme's code colours", () => {
    const block = rule(".tutorial-prose .code-block");
    expect(block).toContain("var(--color-code)");
    expect(block).toContain("var(--color-code-foreground)");
  });
});
