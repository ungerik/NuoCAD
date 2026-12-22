// In-app viewer for Help › MCP Tutorial (src/ui/mcpTutorial.ts): shown automatically when window.open is blocked
// (browser pop-up blocker, or Electron's setWindowOpenHandler returning deny). Renders the compiled HTML directly in
// React without an <iframe> or inline <script>, so it works under Electron's strict `script-src 'self'; frame-src
// 'none'` CSP while keeping interactive client tabs, code copy buttons, TOC navigation, and Download HTML.

import { Download } from "lucide-react";
import { useEffect, useRef } from "react";
import { Button } from "../components/ui/button.js";
import { closeMcpTutorial, downloadMcpTutorial, useMcpTutorial } from "../mcpTutorial";

async function copyCode(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback.
    }
  }
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.append(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  ta.remove();
  return ok;
}

function activateTab(group: Element, index: number): void {
  const buttons = [...group.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  const panels = [...group.querySelectorAll<HTMLElement>('[role="tabpanel"]')];
  buttons.forEach((b, i) => {
    const on = i === index;
    b.classList.toggle("active", on);
    b.setAttribute("aria-selected", String(on));
    b.tabIndex = on ? 0 : -1;
  });
  panels.forEach((p, i) => {
    const on = i === index;
    p.classList.toggle("active", on);
    p.hidden = !on;
  });
}

export function McpTutorialWindow() {
  const { open, view } = useMcpTutorial();
  const backdrop = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const own = backdrop.current;
    if (!open || !own?.parentElement) return;
    const before = document.activeElement;
    const others = [...own.parentElement.children].filter((c) => c !== own && !c.hasAttribute("inert"));
    for (const c of others) c.setAttribute("inert", "");
    close.current?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closeMcpTutorial();
        return;
      }
      if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
        const tabBtn = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('[role="tab"]');
        const group = tabBtn?.closest("[data-tabs]");
        if (tabBtn && group) {
          const buttons = [...group.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
          const current = buttons.indexOf(tabBtn);
          if (current >= 0) {
            e.preventDefault();
            e.stopPropagation();
            const next = (current + (e.key === "ArrowRight" ? 1 : buttons.length - 1)) % buttons.length;
            activateTab(group, next);
            buttons[next]?.focus();
            return;
          }
        }
      }
      e.stopPropagation();
    };
    addEventListener("keydown", key, true);
    return () => {
      removeEventListener("keydown", key, true);
      for (const c of others) c.removeAttribute("inert");
      if (before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true });
    };
  }, [open]);

  if (!open || !view) return null;
  const dialogLabel = `MCP Tutorial (${view.edition === "electron" ? "Electron" : "Web"})`;

  const onBodyClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    const tabBtn = target?.closest<HTMLButtonElement>('[role="tab"]');
    if (tabBtn) {
      const group = tabBtn.closest("[data-tabs]");
      const idx = Number(tabBtn.dataset["tabIndex"] ?? 0);
      if (group && Number.isFinite(idx)) activateTab(group, idx);
      return;
    }
    const copyBtn = target?.closest<HTMLButtonElement>("[data-copy]");
    if (copyBtn) {
      const code = copyBtn.closest(".code-block")?.querySelector("pre code")?.textContent ?? "";
      if (!code) return;
      void copyCode(code).then((ok) => {
        copyBtn.textContent = ok ? "Copied!" : "Copy failed";
        if (ok) copyBtn.classList.add("copied");
        setTimeout(() => {
          copyBtn.textContent = "Copy";
          copyBtn.classList.remove("copied");
        }, 1600);
      });
    }
  };

  const jumpTo = (id: string) => {
    const el = contentRef.current?.querySelector<HTMLElement>(`#${CSS.escape(id)}`);
    el?.scrollIntoView?.({ behavior: "smooth", block: "start" });
  };

  return (
    <div ref={backdrop} className="prefs-backdrop tutorial-backdrop" onPointerDown={(e) => e.target === e.currentTarget && closeMcpTutorial()}>
      <div className="prefs tutorial" role="dialog" aria-modal="true" aria-label={dialogLabel}>
        <div className="prefs-title">
          <span>
            MCP Tutorial <span className="tutorial-badge">{view.editionLabel}</span>{" "}
            <span className="tutorial-badge">v{view.version}</span>
          </span>
          <Button variant="secondary" size="sm" title="Save this tutorial as a standalone HTML page" onClick={() => downloadMcpTutorial(view.fullHtml, view.edition)}>
            <Download className="size-3.5" />
            Download HTML
          </Button>
          <Button ref={close} variant="unstyled" size="unstyled" className="prefs-close" title="Close (Esc)" aria-label="Close" onClick={closeMcpTutorial}>
            ×
          </Button>
        </div>
        <div className="tutorial-view">
          <nav className="tutorial-toc" aria-label="On this page">
            <div className="tutorial-toc-title">On this page</div>
            <ul>
              {view.toc.map((entry) => (
                <li key={entry.id}>
                  <button type="button" className="tutorial-toc-link" onClick={() => jumpTo(entry.id)}>
                    {entry.text}
                  </button>
                </li>
              ))}
            </ul>
          </nav>
          <div ref={contentRef} className="tutorial-scroll" onClick={onBodyClick}>
            <h1 className="tutorial-h1">{view.title}</h1>
            <div dangerouslySetInnerHTML={{ __html: view.statusHtml }} />
            <div dangerouslySetInnerHTML={{ __html: view.archHtml }} />
            <article className="tutorial-prose" dangerouslySetInnerHTML={{ __html: view.bodyHtml }} />
          </div>
        </div>
      </div>
    </div>
  );
}
