// The Preferences window (ui-egui prefs.rs show, the window's behaviour in prefsPages.ts): the page list with its group
// headings and the search field over it, the page or the search's matches, and the footer with Restore page defaults,
// OK, Cancel and Apply. Typing anywhere in the window outside a field goes to the search, Ctrl/Cmd+F focuses it, Esc
// clears a search and otherwise cancels. It sits above the sketch's value boxes (upstream 18b00a419, #9016). Drawn in
// NuoCAD's own dialog style; upstream's window design is under its brand licence (LICENSE-BRAND).

import { useEffect, useRef, useState } from "react";
import { Button, Input } from "../components/ui/index.js";
import { comboLabel, DEFAULT_PREFS, keyNames, sameCombo, setPref, usePrefs, type Prefs, type Rgb } from "../prefs";
import { selectAppearance, useCadTokens } from "../theme/hooks";
import { themeSupportsAppearance } from "../theme/palettes";
import { findTheme, listThemes, useThemeRegistry } from "../theme/registry";
import { useMcpTutorial } from "../mcpTutorial";
import { ComputePage } from "./ComputePage";
import { ThemeGallery } from "./ThemeGallery";
import { applyPending, pagePath, PAGES, pressPrefsButton, rowEnabled, rowMatches, searchHits, searchKey, setSearch, showPage, usePrefsWindow, wholeTyped, type Row } from "./prefsPages";

const hex = (c: Rgb): string => `#${c.map((v) => v.toString(16).padStart(2, "0")).join("")}`;
const rgb = (h: string): Rgb | null => {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(h);
  return m ? [parseInt(m[1]!, 16), parseInt(m[2]!, 16), parseInt(m[3]!, 16)] : null;
};

function Setting({ row, p, outlined, current, computeProviderShown }: { row: Row; p: Prefs; outlined: boolean; current: boolean; computeProviderShown: boolean }) {
  const enabled = rowEnabled(row, p);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (outlined || current) ref.current?.scrollIntoView?.({ block: "nearest" });
  }, [outlined, current]);
  const cls = `prow${enabled ? "" : " off"}${outlined ? " revealed" : ""}${current ? " current" : ""}`;
  const cadTokens = useCadTokens();
  useThemeRegistry();
  const help = row.kind === "compute" ? undefined : keyNames(row.help);
  switch (row.kind) {
    case "check":
      return (
        <div ref={ref} className={cls} title={help}>
          <label className="pcheck">
            <input type="checkbox" checked={p[row.setting]} disabled={!enabled} onChange={(e) => setPref(row.setting, e.target.checked)} />
            <span>{row.label}</span>
          </label>
        </div>
      );
    case "whole":
      return (
        <div ref={ref} className={cls} title={help}>
          <span className="plabel">{row.label}</span>
          <WholeInput label={row.label} min={row.min} max={row.max} value={p[row.setting]} set={(v) => setPref(row.setting, v)} />
          <span className="psample">{row.sample(p)}</span>
        </div>
      );
    case "choice":
      return (
        <div ref={ref} className={cls} title={help}>
          <span className="plabel">{row.label}</span>
          <div className="pseg" role="radiogroup" aria-label={row.label}>
            {row.options.map((o) => (
              <button key={o.value} role="radio" aria-checked={p[row.setting] === o.value} className={p[row.setting] === o.value ? "on" : ""} onClick={() => (row.setting === "theme" ? selectAppearance(o.value as Prefs["theme"]) : setPref(row.setting, o.value as never))}>
                {keyNames(o.label)}
                {o.sub && <small>{o.sub}</small>}
              </button>
            ))}
          </div>
        </div>
      );
    case "toggle":
      return (
        <div ref={ref} className={cls} title={help}>
          <span className="plabel">{row.label}</span>
          <div className="pseg" role="radiogroup" aria-label={row.label}>
            {([false, true] as const).map((v) => (
              <button key={String(v)} role="radio" aria-checked={p[row.setting] === v} className={p[row.setting] === v ? "on" : ""} onClick={() => setPref(row.setting, v)}>
                {v ? row.on : row.off}
              </button>
            ))}
          </div>
        </div>
      );
    case "combo":
      return (
        <div ref={ref} className={cls} title={help}>
          <span className="plabel">{row.label}</span>
          <select aria-label={row.label} value={row.options.findIndex((o) => sameCombo(o, p[row.setting]))} onChange={(e) => setPref(row.setting, row.options[Number(e.target.value)] ?? DEFAULT_PREFS[row.setting])}>
            {row.options.map((o, i) => (
              <option key={i} value={i}>
                {comboLabel(o)}
              </option>
            ))}
          </select>
        </div>
      );
    case "scale":
      return (
        <div ref={ref} className={cls} title={help}>
          <span className="plabel">{row.label}</span>
          <input type="range" aria-label={row.label} min={row.min} max={row.max} step={row.step} value={p[row.setting]} disabled={!enabled} onChange={(e) => setPref(row.setting, Number(e.target.value))} />
          <span className="psample">{row.format ? row.format(p[row.setting]) : `${Math.round(p[row.setting] * 100)}%`}</span>
        </div>
      );
    case "colour": {
      const c = p[row.setting];
      const themeColour = cadTokens.dimension;
      return (
        <div ref={ref} className={cls} title={help}>
          <span className="plabel">{row.label}</span>
          <div className="pseg" role="radiogroup" aria-label={row.label}>
            <button role="radio" aria-checked={c === null} className={c === null ? "on" : ""} onClick={() => setPref(row.setting, null)}>
              Theme
            </button>
            <button role="radio" aria-checked={c !== null} className={c !== null ? "on" : ""} onClick={() => setPref(row.setting, c ?? rgb(themeColour) ?? [0, 0, 0])}>
              Custom
            </button>
          </div>
          <input type="color" aria-label={`${row.label}: custom`} disabled={c === null} value={c ? hex(c) : themeColour} onChange={(e) => setPref(row.setting, rgb(e.target.value))} />
        </div>
      );
    }
    case "themes":
      return (
        <div ref={ref} className={`${cls} flex-col items-stretch gap-2`} title={help}>
          <span className="plabel">{row.label}</span>
          <ThemeGallery />
        </div>
      );
    case "theme_slot": {
      const matching = listThemes().filter((t) => themeSupportsAppearance(t, row.appearance));
      const val = p[row.setting] ?? "";
      const currentTheme = val && !matching.some((t) => t.id === val) ? findTheme(val) : null;
      return (
        <div ref={ref} className={`${cls}${p.theme !== "system" ? " off" : ""}`} title={help}>
          <span className="plabel">{row.label}</span>
          <select
            aria-label={row.label}
            disabled={p.theme !== "system"}
            value={val}
            onChange={(e) => setPref(row.setting, e.target.value ? e.target.value : null)}
          >
            <option value="">Follow color palette</option>
            {val && !matching.some((t) => t.id === val) && (
              <option value={val}>{currentTheme ? `${currentTheme.label} (${currentTheme.appearance} only)` : val}</option>
            )}
            {matching.map((t) => (
              <option key={t.id} value={t.id}>
                {t.label}
              </option>
            ))}
          </select>
        </div>
      );
    }
    case "compute":
      return (
        <div ref={ref} className={cls}>
          <ComputePage section={row.section ?? "all"} providerShown={computeProviderShown} />
        </div>
      );
    case "action":
      return (
        <div ref={ref} className={cls} title={help}>
          <span className="plabel">{row.label}</span>
          <Button variant="unstyled" size="unstyled" className="btn" onClick={row.run}>
            {row.button}
          </Button>
        </div>
      );
  }
}

/** A whole number setting's field: a number typed in range changes it at once; a field cleared or holding something
 *  else changes nothing while it is being typed, and shows the setting again when it loses focus. */
function WholeInput({ label, min, max, value, set }: { label: string; min: number; max: number; value: number; set: (v: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <Input unstyled
      numeric
      type="number"
      aria-label={label}
      min={min}
      max={max}
      step={1}
      value={draft ?? value}
      onChange={(e) => {
        const text = e.target.value;
        setDraft(text);
        const v = wholeTyped(text, min, max);
        if (v !== null) set(v);
      }}
      onBlur={() => setDraft(null)}
    />
  );
}

export function PreferencesWindow() {
  const w = usePrefsWindow();
  const p = usePrefs((s) => s.prefs);
  useThemeRegistry();
  const search = useRef<HTMLInputElement>(null);
  const backdrop = useRef<HTMLDivElement>(null);
  const pending = applyPending(w);
  // Modal: the rest of the app is inert while the window is open, so Tab and Shift+Tab stay in it and nothing behind it
  // can be focused or pressed; the focus goes back where it was when the window closes.
  useEffect(() => {
    const own = backdrop.current;
    if (!w.open || !own?.parentElement) return;
    const before = document.activeElement;
    const others = [...own.parentElement.children].filter((c) => c !== own && !c.hasAttribute("inert"));
    for (const c of others) c.setAttribute("inert", "");
    return () => {
      for (const c of others) c.removeAttribute("inert");
      if (before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true });
    };
  }, [w.open]);
  useEffect(() => {
    if (!w.open) return;
    // The keyboard goes into the window (the gear that opened it keeps no focus behind it).
    search.current?.focus();
    // The window's own keys, before the app's other keys (capture): those do not run behind it. The file keys and the
    // voice note key listen ahead of this one and step aside themselves while the window is open.
    const key = (e: KeyboardEvent) => {
      // Yield completely while MCP Tutorial is stacked above Preferences so Esc/keys act on the tutorial alone.
      if (useMcpTutorial.getState().open) return;
      const t = e.target as HTMLElement | null;
      const isCheckbox = t?.tagName === "INPUT" && (t as HTMLInputElement).type === "checkbox";
      const inField = t !== search.current && ((t?.tagName === "INPUT" && !isCheckbox) || t?.tagName === "SELECT" || t?.tagName === "TEXTAREA");
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") return e.preventDefault(), e.stopPropagation(), search.current?.focus();
      if (["ArrowDown", "ArrowUp", "Enter", "Escape"].includes(e.key) && !inField && searchKey(e.key)) return e.preventDefault(), e.stopPropagation();
      if (e.key === "Escape") return e.preventDefault(), e.stopPropagation(), pressPrefsButton("cancel");
      // Inside a text/select field (e.g. Pairing code, Port), let keys like Enter reach React's onKeyDown instead of
      // stopping propagation on window in capture phase (keys.ts already ignores INPUT/SELECT/TEXTAREA).
      if (inField) return;
      // Typing anywhere goes to the search (prefs_window.rs drive_search); Space on a button or checkbox activates it.
      const pressing = e.key === " " && (t?.tagName === "BUTTON" || isCheckbox);
      if (!pressing && t !== search.current && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        setSearch(usePrefsWindow.getState().filter + e.key);
        search.current?.focus();
      }
      e.stopPropagation();
    };
    addEventListener("keydown", key, true);
    return () => removeEventListener("keydown", key, true);
  }, [w.open]);
  if (!w.open) return null;
  const querying = w.filter.trim() !== "";
  const hits = querying ? searchHits(w.filter) : [];
  const current = hits[Math.min(w.cursor, hits.length - 1)];
  const page = PAGES[w.page]!;
  const body = querying
    ? PAGES.map((pg, i) => ({ pg, i, sections: pg.sections.map((s) => ({ ...s, rows: s.rows.filter((r) => rowMatches(r, w.filter)) })).filter((s) => s.rows.length) })).filter((x) => x.sections.length)
    : [{ pg: page, i: w.page, sections: page.sections }];
  // The bridge's address and pairing belong to whichever Compute & MCP row is on screen: the provider row draws them
  // for the Local bridge provider, so the MCP row draws them too only when a search left the provider row out.
  const computeProviderShown = body.some((b) => b.sections.some((s) => s.rows.some((r) => r.kind === "compute" && r.section === "provider")));
  return (
    <div ref={backdrop} className="prefs-backdrop">
      <div className="prefs" role="dialog" aria-modal="true" aria-label="Preferences">
        <div className="prefs-title">
          <span>Preferences</span>
          <input ref={search} className="prefs-search" type="search" placeholder="Search preferences" aria-label="Search preferences" value={w.filter} onChange={(e) => setSearch(e.target.value)} />
          <Button variant="unstyled" size="unstyled" className="prefs-close" title="Close (Esc): put the settings back as they were" aria-label="Close" onClick={() => pressPrefsButton("cancel")}>
            ×
          </Button>
        </div>
        <div className="prefs-main">
          <nav className="prefs-pages" aria-label="Preferences pages">
            {PAGES.map((pg, i) => (
              <div key={pg.id}>
                {pg.group && <div className="prefs-group">{pg.group}</div>}
                <button className={`prefs-page${!querying && i === w.page ? " on" : ""}`} aria-current={!querying && i === w.page ? "page" : undefined} onClick={() => showPage(i)}>
                  {pg.label}
                </button>
              </div>
            ))}
          </nav>
          <div className="prefs-body">
            {body.map(({ pg, i, sections }) => (
              <div key={pg.id} className="prefs-pagebody">
                {querying ? <div className="prefs-path">{pagePath(i)}</div> : (
                  <div className="prefs-head">
                    <h2>{pg.label}</h2>
                    <div className="prefs-sub">{pg.subtitle}</div>
                  </div>
                )}
                {sections.map((s) => (
                  <section key={s.title} className="prefs-section">
                    <h3>{s.title}</h3>
                    {s.rows.map((r) => (
                      <Setting key={r.label} row={r} p={p} outlined={!querying && w.reveal?.page === i && w.reveal.label === r.label} current={querying && current?.page === i && current.label === r.label} computeProviderShown={computeProviderShown} />
                    ))}
                  </section>
                ))}
              </div>
            ))}
            {querying && hits.length === 0 && <div className="prefs-none">No matching preferences</div>}
          </div>
        </div>
        <div className="prefs-footer">
          <Button variant="unstyled" size="unstyled" className="btn" title="Every setting on this page back to its default" disabled={querying} onClick={() => pressPrefsButton("defaults")}>
            Restore page defaults
          </Button>
          <span className="spacer" />
          <Button variant="unstyled" size="unstyled" className="btn ok" onClick={() => pressPrefsButton("ok")}>
            OK
          </Button>
          <Button variant="unstyled" size="unstyled" className="btn" onClick={() => pressPrefsButton("cancel")}>
            Cancel
          </Button>
          <Button variant="unstyled" size="unstyled" className="btn" disabled={!pending} onClick={() => pressPrefsButton("apply")}>
            Apply
          </Button>
        </div>
      </div>
    </div>
  );
}
