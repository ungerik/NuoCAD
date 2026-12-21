// Standalone HTML template, CSS, client-side script, status cards, and architecture diagram for Help › MCP Tutorial
// (src/ui/mcpTutorial.ts). Kept separate from runtime edition detection, store access, and modal/tab orchestration.

import type { AgentServerState } from "../electron/api";
import type { TutorialEdition, TutorialTocEntry } from "./generated/mcp-tutorial";
import type { ThemeName } from "./themeName";

export interface TutorialStatusInfo {
  readonly appName: string;
  readonly bridgeUrl: string;
  readonly mcpUrl: string;
  readonly origin: string;
  readonly agentAccess: boolean;
  readonly paired: boolean;
  readonly linked: boolean;
  readonly server: AgentServerState | null;
}

const DEFAULT_ALLOWED_ORIGINS: ReadonlySet<string> = new Set([
  "https://nuocad.com",
  "http://localhost:5173",
  "http://127.0.0.1:5173",
  "http://localhost:4173",
  "http://127.0.0.1:4173",
]);

export function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function architectureDiagram(edition: TutorialEdition, appName: string, mcpUrl: string): string {
  const app = escapeHtml(appName);
  const url = escapeHtml(mcpUrl);
  if (edition === "electron") {
    return `<section class="arch" aria-label="Electron MCP architecture">
      <div class="arch-label">How Electron MCP works</div>
      <div class="arch-flow">
        <div class="arch-node">
          <div class="arch-title">AI Agent</div>
          <div class="arch-sub">Claude Code · Codex · Antigravity</div>
        </div>
        <div class="arch-arrow" aria-hidden="true"><span>Streamable HTTP</span>→</div>
        <div class="arch-node accent">
          <div class="arch-title">${app} Main Process</div>
          <div class="arch-sub">Built-in listener · <code>${url}</code></div>
        </div>
        <div class="arch-arrow" aria-hidden="true"><span>Preload IPC</span>→</div>
        <div class="arch-node">
          <div class="arch-title">CAD Window</div>
          <div class="arch-sub">Live viewport &amp; parametric log</div>
        </div>
      </div>
    </section>`;
  }
  return `<section class="arch" aria-label="Web MCP architecture">
    <div class="arch-label">How Web MCP works</div>
    <div class="arch-flow">
      <div class="arch-node">
        <div class="arch-title">AI Agent</div>
        <div class="arch-sub">Claude Code · Codex · Antigravity</div>
      </div>
      <div class="arch-arrow" aria-hidden="true"><span>Streamable HTTP</span>→</div>
      <div class="arch-node accent">
        <div class="arch-title">nuocad-bridge</div>
        <div class="arch-sub">Local relay · <code>${url}</code></div>
      </div>
      <div class="arch-arrow" aria-hidden="true"><span>Paired stream</span>→</div>
      <div class="arch-node">
        <div class="arch-title">${app} Browser Tab</div>
        <div class="arch-sub">Live viewport &amp; parametric log</div>
      </div>
    </div>
  </section>`;
}

export function statusCards(edition: TutorialEdition, info: TutorialStatusInfo): string {
  if (edition === "electron") {
    let accessLabel: string;
    if (!info.agentAccess) {
      accessLabel = '<span class="pill dim">Off (enable in Preferences › Compute &amp; MCP)</span>';
    } else if (info.server?.state === "taken") {
      const who = info.server.holder ? ` by ${escapeHtml(info.server.holder)}` : "";
      accessLabel = `<span class="pill warn">Port ${info.server.port} in use${who}</span>`;
    } else if (info.server?.state === "failed") {
      accessLabel = `<span class="pill warn">Listener error</span>`;
    } else if (info.server?.state === "starting") {
      accessLabel = '<span class="pill warn">Starting listener…</span>';
    } else if (info.linked || (info.server?.state === "listening" && info.server.linked)) {
      accessLabel = '<span class="pill ok">Listening &amp; Linked</span>';
    } else if (info.server?.state === "listening") {
      accessLabel = '<span class="pill warn">Listening · No window linked</span>';
    } else {
      accessLabel = '<span class="pill warn">Enabled</span>';
    }
    return `<section class="status-grid" aria-label="Current Electron setup">
      <div class="stat"><span class="stat-k">Edition</span><span class="stat-v">Electron Desktop</span></div>
      <div class="stat"><span class="stat-k">MCP Endpoint</span><span class="stat-v"><code>${escapeHtml(info.mcpUrl)}</code></span></div>
      <div class="stat"><span class="stat-k">Window Status</span><span class="stat-v">${accessLabel}</span></div>
    </section>`;
  }
  const accessLabel = info.linked
    ? '<span class="pill ok">Linked</span>'
    : info.agentAccess && info.paired
      ? '<span class="pill warn">Enabled · Waiting for bridge</span>'
      : info.agentAccess
        ? '<span class="pill warn">Enabled · Not paired yet</span>'
        : '<span class="pill dim">Off (enable in Preferences › Compute &amp; MCP)</span>';
  const customOrigin =
    info.origin && info.origin !== "null" && !DEFAULT_ALLOWED_ORIGINS.has(info.origin)
      ? `<div class="stat stat-wide"><span class="stat-k">Custom Origin</span><span class="stat-v">Set <code>allowedOrigins</code> in <code>~/.config/nuocad/bridge.json</code> to include <code>${escapeHtml(info.origin)}</code> (replaces the default list, so keep any other origins you need)</span></div>`
      : "";
  return `<section class="status-grid" aria-label="Current Web setup">
    <div class="stat"><span class="stat-k">Edition</span><span class="stat-v">Web Browser</span></div>
    <div class="stat"><span class="stat-k">Bridge MCP URL</span><span class="stat-v"><code>${escapeHtml(info.mcpUrl)}</code></span></div>
    <div class="stat"><span class="stat-k">Tab Status</span><span class="stat-v">${accessLabel}</span></div>
    ${customOrigin}
  </section>`;
}

const TUTORIAL_CSS = `
:root {
  color-scheme: light dark;
  --bg: #f6f8fb;
  --surface: #ffffff;
  --surface-2: #edf1f7;
  --border: #d7dee8;
  --text: #1b2430;
  --dim: #576375;
  --accent: #236ead;
  --accent-soft: #e3f0fb;
  --ok: #1b7f44;
  --ok-soft: #e5f6ec;
  --warn: #9a5700;
  --warn-soft: #fdf2e1;
  --code-bg: #181d25;
  --code-text: #e7ecf4;
  --code-border: #2c3442;
  --shadow: 0 2px 10px rgba(15, 23, 42, 0.06);
}
html[data-theme="dark"] {
  color-scheme: dark;
  --bg: #171a21;
  --surface: #20252f;
  --surface-2: #282e3b;
  --border: #363e4f;
  --text: #e6ebf3;
  --dim: #9aa5b8;
  --accent: #63a7ff;
  --accent-soft: rgba(99, 167, 255, 0.14);
  --ok: #5ac373;
  --ok-soft: rgba(90, 195, 115, 0.14);
  --warn: #f5aa3c;
  --warn-soft: rgba(245, 170, 60, 0.14);
  --code-bg: #12151b;
  --code-text: #e6ebf3;
  --code-border: #2e3545;
  --shadow: 0 4px 18px rgba(0, 0, 0, 0.28);
}
* { box-sizing: border-box; }
html { scroll-behavior: smooth; }
body {
  margin: 0;
  background: var(--bg);
  color: var(--text);
  font: 15px/1.65 "IBM Plex Sans", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  -webkit-font-smoothing: antialiased;
}
code, pre, kbd {
  font-family: "IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
a { color: var(--accent); text-decoration: none; }
a:hover { text-decoration: underline; }
.topbar {
  position: sticky;
  top: 0;
  z-index: 20;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 24px;
  background: var(--surface);
  border-bottom: 1px solid var(--border);
}
.brand {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  font-weight: 600;
  font-size: 15px;
  color: var(--text);
}
.brand-mark {
  width: 24px;
  height: 24px;
  border-radius: 5px;
  background: #236ead;
  color: #fff;
  display: grid;
  place-items: center;
  font-weight: 700;
  font-size: 14px;
  letter-spacing: -0.02em;
}
.badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 10px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
  background: var(--accent-soft);
  color: var(--accent);
}
.badge.version { background: var(--surface-2); color: var(--dim); font-weight: 500; }
.spacer { flex: 1; }
.top-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 11px;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--text);
  font: 12.5px/1.2 inherit;
  font-weight: 500;
  cursor: pointer;
}
.top-btn:hover { border-color: var(--accent); color: var(--accent); }
.layout {
  max-width: 1120px;
  margin: 0 auto;
  padding: 28px 24px 64px;
  display: grid;
  grid-template-columns: 220px minmax(0, 1fr);
  gap: 36px;
  align-items: start;
}
.toc { position: sticky; top: 72px; font-size: 13px; }
.toc-title {
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--dim);
  margin: 0 0 10px;
}
.toc ul { list-style: none; margin: 0; padding: 0; border-left: 1px solid var(--border); }
.toc a {
  display: block;
  padding: 5px 0 5px 12px;
  margin-left: -1px;
  border-left: 2px solid transparent;
  color: var(--dim);
  line-height: 1.35;
}
.toc a:hover, .toc a.active { color: var(--accent); border-left-color: var(--accent); text-decoration: none; }
.content { min-width: 0; }
.hero { margin-bottom: 24px; }
.hero h1 { margin: 0 0 12px; font-size: 30px; line-height: 1.2; letter-spacing: -0.02em; }
.status-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 10px; margin: 18px 0; }
.stat {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 10px 14px;
  box-shadow: var(--shadow);
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.stat-wide { grid-column: 1 / -1; }
.stat-k { font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.06em; color: var(--dim); }
.stat-v { font-size: 13px; color: var(--text); word-break: break-word; }
.pill { display: inline-block; padding: 1px 8px; border-radius: 999px; font-size: 12px; font-weight: 600; }
.pill.ok { background: var(--ok-soft); color: var(--ok); }
.pill.warn { background: var(--warn-soft); color: var(--warn); }
.pill.dim { background: var(--surface-2); color: var(--dim); }
.arch {
  margin: 20px 0 26px;
  padding: 14px 16px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 10px;
  box-shadow: var(--shadow);
}
.arch-label { font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.07em; color: var(--dim); margin-bottom: 12px; }
.arch-flow { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.arch-node { flex: 1 1 160px; padding: 10px 12px; border-radius: 8px; border: 1px solid var(--border); background: var(--surface-2); }
.arch-node.accent { border-color: var(--accent); background: var(--accent-soft); }
.arch-title { font-weight: 600; font-size: 13.5px; }
.arch-sub { font-size: 12px; color: var(--dim); margin-top: 2px; word-break: break-word; }
.arch-arrow { display: flex; flex-direction: column; align-items: center; font-size: 16px; color: var(--dim); line-height: 1.1; padding: 0 2px; }
.arch-arrow span { font-size: 10.5px; white-space: nowrap; }
.prose h2 { margin: 34px 0 12px; padding-top: 14px; border-top: 1px solid var(--border); font-size: 21px; line-height: 1.3; scroll-margin-top: 72px; }
.prose h3 { margin: 22px 0 8px; font-size: 16.5px; scroll-margin-top: 72px; }
.prose p { margin: 0 0 12px; }
.prose ul, .prose ol { margin: 0 0 14px; padding-left: 22px; }
.prose li { margin: 4px 0; }
.prose :not(pre) > code { font-size: 0.87em; padding: 1px 5px; border-radius: 4px; background: var(--surface-2); border: 1px solid var(--border); }
.code-block { margin: 12px 0 16px; border-radius: 8px; overflow: hidden; border: 1px solid var(--code-border); background: var(--code-bg); color: var(--code-text); box-shadow: var(--shadow); }
.code-head { display: flex; align-items: center; justify-content: space-between; padding: 6px 12px; border-bottom: 1px solid var(--code-border); font-size: 11.5px; color: #9aa5b8; }
.code-lang { text-transform: uppercase; letter-spacing: 0.06em; font-weight: 600; }
.copy-btn { padding: 2px 9px; border-radius: 4px; border: 1px solid #3c4658; background: #232a36; color: #d6deeb; font: 11.5px/1.4 inherit; cursor: pointer; }
.copy-btn:hover { border-color: #63a7ff; color: #fff; }
.copy-btn.copied { border-color: #5ac373; color: #5ac373; }
.code-block pre { margin: 0; padding: 12px 14px; overflow-x: auto; font-size: 13px; line-height: 1.55; }
.callout { margin: 16px 0; padding: 12px 15px; border-radius: 8px; border: 1px solid var(--border); border-left: 4px solid var(--accent); background: var(--surface); }
.callout-tip { border-left-color: var(--ok); }
.callout-warning { border-left-color: var(--warn); }
.callout-title { font-size: 11.5px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.06em; color: var(--accent); margin-bottom: 4px; }
.callout-tip .callout-title { color: var(--ok); }
.callout-warning .callout-title { color: var(--warn); }
.callout-body p:last-child { margin-bottom: 0; }
.prompt-quote { margin: 14px 0 16px; padding: 14px 16px; border-radius: 8px; border: 1px solid var(--accent); background: var(--accent-soft); font-size: 15px; }
.prompt-quote p:last-child { margin-bottom: 0; }
.tabs { margin: 16px 0 20px; background: var(--surface); border: 1px solid var(--border); border-radius: 10px; overflow: hidden; box-shadow: var(--shadow); }
.tab-list { display: flex; gap: 2px; padding: 6px 8px 0; border-bottom: 1px solid var(--border); background: var(--surface-2); overflow-x: auto; }
.tab-btn { padding: 7px 14px; border: none; border-bottom: 2px solid transparent; background: none; color: var(--dim); font: 13px/1.3 inherit; font-weight: 600; cursor: pointer; white-space: nowrap; }
.tab-btn:hover { color: var(--text); }
.tab-btn.active { color: var(--accent); border-bottom-color: var(--accent); background: var(--surface); border-radius: 6px 6px 0 0; }
.tab-panel { padding: 16px 18px 8px; }
.tab-panel[hidden] { display: none; }
.table-wrap { overflow-x: auto; margin: 14px 0 18px; }
table { width: 100%; border-collapse: collapse; background: var(--surface); border: 1px solid var(--border); border-radius: 8px; overflow: hidden; font-size: 13.5px; }
th, td { text-align: left; padding: 9px 12px; border-bottom: 1px solid var(--border); vertical-align: top; }
th { background: var(--surface-2); font-size: 12px; text-transform: uppercase; letter-spacing: 0.05em; color: var(--dim); }
tr:last-child td { border-bottom: none; }
footer { margin-top: 40px; padding-top: 16px; border-top: 1px solid var(--border); color: var(--dim); font-size: 12.5px; display: flex; justify-content: space-between; flex-wrap: wrap; gap: 8px; }
@media (max-width: 860px) {
  .layout { grid-template-columns: 1fr; gap: 16px; padding-top: 18px; }
  .toc { position: static; }
  .arch-arrow { transform: rotate(90deg); margin: 2px auto; }
  .arch-flow { flex-direction: column; align-items: stretch; }
}
@media print {
  .topbar, .toc, .copy-btn { display: none !important; }
  .layout { display: block; max-width: none; padding: 0; }
}
`;

const TUTORIAL_SCRIPT = `
(() => {
  const root = document.documentElement;
  const themeBtn = document.getElementById("theme-toggle");
  const syncThemeBtn = () => {
    if (!themeBtn) return;
    const dark = root.dataset.theme === "dark";
    themeBtn.textContent = dark ? "Light theme" : "Dark theme";
    themeBtn.setAttribute("aria-pressed", String(dark));
  };
  syncThemeBtn();
  themeBtn?.addEventListener("click", () => {
    root.dataset.theme = root.dataset.theme === "dark" ? "light" : "dark";
    syncThemeBtn();
  });

  const downloadBtn = document.getElementById("download-html");
  downloadBtn?.addEventListener("click", () => {
    const html = "<!doctype html>\\n" + document.documentElement.outerHTML;
    const blob = new Blob([html], { type: "text/html;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = document.body.dataset.filename || "nuocad-mcp-tutorial.html";
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  });

  const copyText = async (text) => {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      try { await navigator.clipboard.writeText(text); return true; } catch {}
    }
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.append(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch {}
    ta.remove();
    return ok;
  };

  for (const btn of document.querySelectorAll("[data-copy]")) {
    btn.addEventListener("click", async () => {
      const code = btn.closest(".code-block")?.querySelector("pre code")?.textContent || "";
      if (!code) return;
      const ok = await copyText(code);
      btn.textContent = ok ? "Copied!" : "Copy failed";
      if (ok) btn.classList.add("copied");
      setTimeout(() => {
        btn.textContent = "Copy";
        btn.classList.remove("copied");
      }, 1600);
    });
  }

  for (const group of document.querySelectorAll("[data-tabs]")) {
    const buttons = [...group.querySelectorAll('[role="tab"]')];
    const panels = [...group.querySelectorAll('[role="tabpanel"]')];
    const activate = (idx) => {
      buttons.forEach((b, i) => {
        const on = i === idx;
        b.classList.toggle("active", on);
        b.setAttribute("aria-selected", String(on));
        b.tabIndex = on ? 0 : -1;
      });
      panels.forEach((p, i) => {
        const on = i === idx;
        p.classList.toggle("active", on);
        p.hidden = !on;
      });
    };
    buttons.forEach((b, i) => {
      b.addEventListener("click", () => activate(i));
      b.addEventListener("keydown", (e) => {
        if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
        e.preventDefault();
        const next = (i + (e.key === "ArrowRight" ? 1 : buttons.length - 1)) % buttons.length;
        activate(next);
        buttons[next]?.focus();
      });
    });
  }

  const tocLinks = [...document.querySelectorAll(".toc a[href^='#']")];
  if (tocLinks.length && "IntersectionObserver" in window) {
    const map = new Map(tocLinks.map((a) => [a.getAttribute("href").slice(1), a]));
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        tocLinks.forEach((a) => a.classList.remove("active"));
        map.get(entry.target.id)?.classList.add("active");
      }
    }, { rootMargin: "-15% 0px -70% 0px" });
    for (const id of map.keys()) {
      const target = document.getElementById(id);
      if (target) observer.observe(target);
    }
  }
})();
`;

export function wrapStandaloneTutorialHtml(parts: {
  readonly edition: TutorialEdition;
  readonly editionLabel: string;
  readonly theme: ThemeName;
  readonly appName: string;
  readonly version: string;
  /** Plain text title (escaped once at HTML sinks). */
  readonly title: string;
  readonly toc: readonly TutorialTocEntry[];
  readonly statusHtml: string;
  readonly archHtml: string;
  readonly bodyHtml: string;
}): string {
  const safeTitle = escapeHtml(parts.title);
  const safeApp = escapeHtml(parts.appName);
  const safeVer = escapeHtml(parts.version);
  const tocItems = parts.toc
    .map((entry, idx) => `<li><a href="#${escapeHtml(entry.id)}"${idx === 0 ? ' class="active"' : ""}>${escapeHtml(entry.text)}</a></li>`)
    .join("");
  const filename = `nuocad-mcp-tutorial-${parts.edition}.html`;

  return `<!doctype html>
<html lang="en" data-theme="${parts.theme}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>${safeTitle} · ${safeApp} (${parts.editionLabel})</title>
<style>${TUTORIAL_CSS}</style>
</head>
<body data-edition="${parts.edition}" data-filename="${escapeHtml(filename)}">
<header class="topbar">
  <div class="brand">
    <span class="brand-mark" aria-hidden="true">N</span>
    <span>${safeApp} · MCP Tutorial</span>
  </div>
  <span class="badge">${parts.editionLabel}</span>
  <span class="badge version">v${safeVer}</span>
  <span class="spacer"></span>
  <button type="button" class="top-btn" id="theme-toggle">Light theme</button>
  <button type="button" class="top-btn" id="download-html">Download HTML</button>
</header>
<div class="layout">
  <nav class="toc" aria-label="On this page">
    <div class="toc-title">On this page</div>
    <ul>${tocItems}</ul>
  </nav>
  <main class="content">
    <div class="hero">
      <h1>${safeTitle}</h1>
      ${parts.statusHtml}
      ${parts.archHtml}
    </div>
    <article class="prose">
      ${parts.bodyHtml}
    </article>
    <footer>
      <span>${safeApp} v${safeVer} · ${parts.editionLabel}</span>
      <span>Generated from <code>docs/mcp-tutorial.md</code></span>
    </footer>
  </main>
</div>
<script>${TUTORIAL_SCRIPT}</script>
</body>
</html>`;
}
