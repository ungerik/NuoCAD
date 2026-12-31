// @vitest-environment happy-dom
// Stage T1 tests: unified multi-theme engine, OKLCH color parsing & contrast derivation, T3 Code v1 JSON and VS Code
// JSONC theme importers, fetch-blocking CSS sanitizer, two-tier CAD token bridge, cross-tab sync, and host themes.

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { applyPending, openPreferences, PAGES, pressPrefsButton, usePrefsWindow } from "../src/ui/dialogs/prefsPages.js";
import { resolvedThemeId } from "../src/ui/mount.js";
import { configurePrefsStorage, setPref, setPrefs, usePrefs, type PrefsStorage } from "../src/ui/prefs.js";
import { useStore } from "../src/ui/store.js";
import { activeCadTokens, applyTheme, detachCadVariables, FIXED, resolveCadTokens, THEMES } from "../src/ui/theme.js";
import { effectiveThemeId, selectTheme, useCadTokens } from "../src/ui/theme/hooks.js";
import {
  createVividThemeColors,
  parseThemeColor,
  parseThemeRgbColor,
  readableThemeColorOn,
  themeColorToHex,
  themeColorToOpaqueHex,
  themeContrastRatio,
  themeRelativeLuminance,
} from "../src/ui/theme/colors.js";
import {
  applyThemeCss,
  detachThemeCss,
  themeCssValueFetches,
} from "../src/ui/theme/cssSanitizer.js";
import {
  importThemeJson,
  isThemeId,
  parseThemeFile,
  parseVsCodeThemeFile,
  serializeThemeFile,
  stripJsonc,
} from "../src/ui/theme/importers.js";
import { BUILT_IN_THEMES, DEFAULT_THEME_ID, getThemeColorsForMode } from "../src/ui/theme/palettes.js";
import {
  configureThemes,
  findTheme,
  installCustomTheme,
  listThemes,
  RECENT_CHANGE_MS,
  removeCustomTheme,
  resolveActiveTheme,
  restoreCustomThemes,
  THEMES_STORAGE_KEY,
  useThemeRegistry,
} from "../src/ui/theme/registry.js";
import type { ThemeDefinition } from "../src/ui/theme/types.js";
import { THEME_CSS_MAX_LENGTH } from "../src/ui/theme/types.js";

function memoryStorage(): PrefsStorage & {
  readonly data: Map<string, string>;
  notify(key: string, value: string | null): void;
} {
  const data = new Map<string, string>();
  const listeners = new Map<string, Set<(v: string | null) => void>>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    subscribe: (k, fn) => {
      let set = listeners.get(k);
      if (!set) listeners.set(k, (set = new Set()));
      set.add(fn);
      return () => set.delete(fn);
    },
    notify: (k, v) => {
      if (v === null) data.delete(k);
      else data.set(k, v);
      for (const fn of listeners.get(k) ?? []) fn(v);
    },
  };
}

describe("color parsing and OKLCH derivation", () => {
  it("parses hex, rgb, hsl, and oklch literals and converts to opaque 6-digit hex for Three.js/color inputs", () => {
    expect(themeColorToHex("#3b82f6")).toBe("#3b82f6");
    expect(themeColorToHex("#fff")).toBe("#ffffff");
    expect(themeColorToHex("rgb(20, 22, 27)")).toBe("#14161b");
    expect(themeColorToHex("hsl(220 90% 56%)")).toMatch(/^#[0-9a-f]{6}$/);
    const oklch = parseThemeColor("oklch(0.62 0.18 250 / 0.5)");
    expect(oklch?.alpha).toBeCloseTo(0.5, 4);
    expect(parseThemeColor("not-a-color")).toBeNull();

    expect(themeColorToOpaqueHex("oklch(0.62 0.18 250 / 0.5)", { r: 20, g: 22, b: 27 })).toMatch(/^#[0-9a-f]{6}$/);
    expect(themeColorToOpaqueHex("#3b82f680", { r: 0, g: 0, b: 0 })).toMatch(/^#[0-9a-f]{6}$/);
  });

  it("derives readable foregrounds with >= 4.5:1 WCAG contrast and keeps mutedForeground genuinely muted", () => {
    const dark = createVividThemeColors("dark", "#141f2d", "#38bdf8");
    const light = createVividThemeColors("light", "#f4f8fc", "#0369a1");
    const darkCanvas = parseThemeRgbColor(dark.canvas, { r: 0, g: 0, b: 0 });
    const darkText = parseThemeRgbColor(dark.text, { r: 255, g: 255, b: 255 });
    const darkMuted = parseThemeRgbColor(dark.muted, { r: 0, g: 0, b: 0 });
    const darkMutedFg = parseThemeRgbColor(dark.mutedForeground, { r: 255, g: 255, b: 255 });
    expect(themeContrastRatio(darkText, darkCanvas)).toBeGreaterThanOrEqual(7);
    expect(themeContrastRatio(darkMutedFg, darkMuted)).toBeGreaterThanOrEqual(4.5);
    expect(themeContrastRatio(darkMutedFg, darkCanvas)).toBeGreaterThanOrEqual(4.5);
    expect(dark.mutedForeground).not.toBe(dark.text);
    expect(themeRelativeLuminance(darkMutedFg)).toBeLessThan(themeRelativeLuminance(darkText));

    const lightCanvas = parseThemeRgbColor(light.canvas, { r: 255, g: 255, b: 255 });
    const lightText = parseThemeRgbColor(light.text, { r: 0, g: 0, b: 0 });
    const lightMuted = parseThemeRgbColor(light.muted, { r: 255, g: 255, b: 255 });
    const lightMutedFg = parseThemeRgbColor(light.mutedForeground, { r: 0, g: 0, b: 0 });
    expect(themeContrastRatio(lightText, lightCanvas)).toBeGreaterThanOrEqual(7);
    expect(themeContrastRatio(lightMutedFg, lightMuted)).toBeGreaterThanOrEqual(4.5);
    expect(light.mutedForeground).not.toBe(light.text);
    expect(themeRelativeLuminance(lightMutedFg)).toBeGreaterThan(themeRelativeLuminance(lightText));
  });

  it("computes high-contrast --app-theme-destructive-foreground via applyTheme independent of accent luminance", () => {
    const stop = configureThemes({
      storage: memoryStorage(),
      hostThemes: [
        {
          id: "yellow-accent-test",
          label: "Yellow Accent",
          appearance: "light",
          colors: createVividThemeColors("light", "#fcfcfc", "#facc15"),
        },
      ],
    });
    try {
      const resolved = applyTheme("light", "yellow-accent-test");
      const errRgb = parseThemeRgbColor(resolved.colors.error, { r: 220, g: 38, b: 38 });
      const destFg = document.documentElement.style.getPropertyValue("--app-theme-destructive-foreground").trim();
      const accentFg = document.documentElement.style.getPropertyValue("--app-theme-accent-foreground").trim();
      const destFgRgb = parseThemeRgbColor(destFg, { r: 255, g: 255, b: 255 });
      expect(themeContrastRatio(destFgRgb, errRgb)).toBeGreaterThanOrEqual(4.5);
      expect(destFg).not.toBe(accentFg);
    } finally {
      stop();
      applyTheme("dark", DEFAULT_THEME_ID);
    }
  });
});

describe("built-in themes, registry, host IDs, and cross-tab sync", () => {
  afterEach(() => {
    detachThemeCss();
  });

  it("ships six re-branded built-in themes, each supporting both dark and light modes", () => {
    expect(BUILT_IN_THEMES.map((t) => t.id)).toEqual(["nuocad", "neutral", "grove", "ocean", "ember", "iris"]);
    for (const t of BUILT_IN_THEMES) {
      expect(t.label.toLowerCase()).not.toContain("t3");
      expect(getThemeColorsForMode(t, "dark")).not.toBeNull();
      expect(getThemeColorsForMode(t, "light")).not.toBeNull();
    }
  });

  it("accepts non-slug host theme IDs (dots, underscores, uppercase) and persists/syncs custom themes across tabs", () => {
    expect(isThemeId("com.wingwright.studio")).toBe(true);
    expect(isThemeId("wingwright_Dark")).toBe(true);
    expect(isThemeId("bad id with spaces")).toBe(false);

    const store = memoryStorage();
    const hostTheme = {
      id: "com.wingwright.studio",
      label: "Wingwright Studio",
      appearance: "dark" as const,
      colors: createVividThemeColors("dark", "#101820", "#f59e0b"),
      cad: { viewport_top: "#0e151d", viewport_bottom: "#192430" },
    };
    const stop = configureThemes({ storage: store, hostThemes: [hostTheme] });
    try {
      expect(findTheme("com.wingwright.studio")?.source).toBe("host");
      const custom = installCustomTheme({
        id: "blueprint",
        label: "Blueprint",
        appearance: "dark",
        colors: createVividThemeColors("dark", "#0c1e38", "#60a5fa"),
      })!;
      expect(findTheme(custom.id)?.source).toBe("custom");
      expect(store.data.has(THEMES_STORAGE_KEY)).toBe(true);
      expect(listThemes().some((t) => t.id === "blueprint")).toBe(true);

      // Simulate another tab writing a new custom theme to nuocad.themes, later than this tab's install: its list
      // stands as written, without "blueprint" (it saw the theme and deleted it).
      const now = Date.now();
      vi.spyOn(Date, "now").mockReturnValue(now + RECENT_CHANGE_MS + 1);
      const otherTabTheme = serializeThemeFile({
        id: "solar-cad",
        label: "Solar CAD",
        appearance: "light",
        colors: createVividThemeColors("light", "#fdf6e3", "#268bd2"),
        source: "custom",
      });
      store.notify(THEMES_STORAGE_KEY, JSON.stringify([otherTabTheme]));
      expect(findTheme("solar-cad")?.label).toBe("Solar CAD");
      expect(findTheme("blueprint")).toBeNull();
      vi.restoreAllMocks();

      expect(removeCustomTheme("solar-cad")).toBe(true);
      expect(findTheme("solar-cad")).toBeNull();

      // Custom theme imported with the same ID as an active host theme is disambiguated to *-custom rather than
      // shadowing the host theme or leaving an undeletable ghost entry.
      const installed = installCustomTheme({
        id: "com.wingwright.studio",
        label: "Modified Studio",
        appearance: "dark",
        colors: createVividThemeColors("dark", "#000000", "#ffffff"),
      })!;
      expect(installed.id).toBe("com.wingwright.studio-custom");
      expect(findTheme("com.wingwright.studio")?.source).toBe("host");
      expect(findTheme("com.wingwright.studio")?.label).toBe("Wingwright Studio");
      expect(findTheme("com.wingwright.studio-custom")?.source).toBe("custom");
      expect(findTheme("com.wingwright.studio-custom")?.label).toBe("Modified Studio");
    } finally {
      stop();
    }
    expect(findTheme("com.wingwright.studio")).toBeNull();
  });

  it("keeps this tab's change when another tab's write a moment later was made from the list before it", () => {
    // Two tabs read the same stored list; this tab adds a theme and the other tab, a few milliseconds later, writes
    // its own addition to the list it read. Without reconciling, the later write drops this tab's theme.
    const store = memoryStorage();
    const stop = configureThemes({ storage: store });
    try {
      const mine = installCustomTheme({
        id: "blueprint",
        label: "Blueprint",
        appearance: "dark",
        colors: createVividThemeColors("dark", "#0c1e38", "#60a5fa"),
      })!;
      const theirs = serializeThemeFile({
        id: "solar-cad",
        label: "Solar CAD",
        appearance: "light",
        colors: createVividThemeColors("light", "#fdf6e3", "#268bd2"),
        source: "custom",
      });
      store.notify(THEMES_STORAGE_KEY, JSON.stringify([theirs]));
      expect(findTheme("solar-cad")?.label).toBe("Solar CAD");
      expect(findTheme(mine.id)?.label).toBe("Blueprint");
      const stored = JSON.parse(store.data.get(THEMES_STORAGE_KEY)!) as { id: string }[];
      expect(stored.map((t) => t.id).sort()).toEqual(["blueprint", "solar-cad"]);

      // A delete is kept the same way: the other tab's late write still carries the theme this tab just removed.
      expect(removeCustomTheme("blueprint")).toBe(true);
      store.notify(THEMES_STORAGE_KEY, JSON.stringify([theirs, serializeThemeFile({ ...mine, source: "custom" })]));
      expect(findTheme("blueprint")).toBeNull();
      expect(findTheme("solar-cad")).not.toBeNull();
    } finally {
      stop();
    }
  });

  it("refuses to restore custom themes when storage cannot be read or written, and says so", () => {
    let readable = true;
    let writable = true;
    const data = new Map<string, string>();
    const store: PrefsStorage = {
      getItem: (k) => {
        if (!readable) throw new Error("SecurityError");
        return data.get(k) ?? null;
      },
      setItem: (k, v) => {
        if (!writable) throw new Error("QuotaExceededError");
        data.set(k, v);
      },
    };
    const stop = configureThemes({ storage: store });
    try {
      const snapshot = useThemeRegistry.getState().customThemes;
      installCustomTheme({
        id: "blueprint",
        label: "Blueprint",
        appearance: "dark",
        colors: createVividThemeColors("dark", "#0c1e38", "#60a5fa"),
      });
      readable = false;
      expect(restoreCustomThemes(snapshot)).toBe(false);
      expect(findTheme("blueprint")).not.toBeNull();
      expect(useThemeRegistry.getState().storageError).toBeTruthy();
      readable = true;
      writable = false;
      expect(restoreCustomThemes(snapshot)).toBe(false);
      expect(findTheme("blueprint")).not.toBeNull();
      writable = true;
      expect(restoreCustomThemes(snapshot)).toBe(true);
      expect(findTheme("blueprint")).toBeNull();
      // Nothing to put back is a success.
      expect(restoreCustomThemes(useThemeRegistry.getState().customThemes)).toBe(true);
    } finally {
      stop();
    }
  });

  // Cancel would otherwise close the window and drop its snapshot even though the deleted theme was not put back:
  // the theme would be gone for good. Found in review (Codex, both passes: P1).
  it("keeps the Preferences window open on Appearance when Cancel cannot put a deleted theme back", () => {
    let writable = true;
    const data = new Map<string, string>();
    const store: PrefsStorage = {
      getItem: (k) => data.get(k) ?? null,
      setItem: (k, v) => {
        if (!writable && k === THEMES_STORAGE_KEY) throw new Error("QuotaExceededError");
        data.set(k, v);
      },
    };
    const stopPrefs = configurePrefsStorage({ storage: store });
    const stopThemes = configureThemes({ storage: store });
    try {
      installCustomTheme({
        id: "blueprint",
        label: "Blueprint",
        appearance: "dark",
        colors: createVividThemeColors("dark", "#0c1e38", "#60a5fa"),
      });
      openPreferences("Sketch");
      setPref("angle_decimals", 3);
      expect(removeCustomTheme("blueprint")).toBe(true);
      writable = false;
      pressPrefsButton("cancel");
      const win = usePrefsWindow.getState();
      expect(win.open).toBe(true);
      expect(PAGES[win.page]?.id).toBe("Appearance");
      expect(useThemeRegistry.getState().storageError).toBeTruthy();
      // Nothing else was put back either: Cancel was refused as a whole.
      expect(usePrefs.getState().prefs.angle_decimals).toBe(3);
      writable = true;
      pressPrefsButton("cancel");
      expect(usePrefsWindow.getState().open).toBe(false);
      expect(findTheme("blueprint")?.label).toBe("Blueprint");
      expect(usePrefs.getState().prefs.angle_decimals).not.toBe(3);
    } finally {
      if (usePrefsWindow.getState().open) pressPrefsButton("ok");
      stopThemes();
      stopPrefs();
    }
  });

  it("finishes the cleanup when a host's unsubscribe throws", () => {
    const store = memoryStorage();
    const throwing: PrefsStorage = {
      ...store,
      subscribe: (k, fn) => {
        store.subscribe!(k, fn);
        return () => {
          throw new Error("host unsubscribe failed");
        };
      },
    };
    const stop = configureThemes({ storage: throwing, hostThemes: [{ ...BUILT_IN_THEMES[0]!, id: "host.one", label: "Host One" }] });
    expect(findTheme("host.one")).not.toBeNull();
    expect(() => stop()).not.toThrow();
    expect(findTheme("host.one")).toBeNull();
  });

  it("handles corrupt storage, browser StorageEvent fallback, and never touches localStorage on custom/null storage unmount", () => {
    // 1. Corrupt / non-array storage and throwing setItem/getItem do not crash.
    const corrupt: PrefsStorage = {
      getItem: () => "{not-json",
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    };
    const stopCorrupt = configureThemes({ storage: corrupt });
    try {
      expect(listThemes().length).toBeGreaterThanOrEqual(6);
      expect(() =>
        installCustomTheme({
          id: "quota-test",
          label: "Quota Test",
          appearance: "dark",
          colors: createVividThemeColors("dark", "#111111", "#3b82f6"),
        }),
      ).not.toThrow();
    } finally {
      stopCorrupt();
    }

    // 2. Storage without .subscribe syncs via window StorageEvent.
    const data = new Map<string, string>();
    const plainStorage: PrefsStorage = {
      getItem: (k) => data.get(k) ?? null,
      setItem: (k, v) => void data.set(k, v),
    };
    const stopPlain = configureThemes({ storage: plainStorage });
    try {
      const incoming = serializeThemeFile({
        id: "evt-theme",
        label: "Event Theme",
        appearance: "dark",
        colors: createVividThemeColors("dark", "#12161f", "#38bdf8"),
        source: "custom",
      });
      data.set(THEMES_STORAGE_KEY, JSON.stringify([incoming]));
      window.dispatchEvent(new StorageEvent("storage", { key: THEMES_STORAGE_KEY, storageArea: plainStorage as unknown as Storage }));
      expect(findTheme("evt-theme")?.label).toBe("Event Theme");
    } finally {
      stopPlain();
    }

    // 3. Unmounting either a storage:null session or a custom PrefsStorage session never calls localStorage.getItem.
    const spy = vi.spyOn(Storage.prototype, "getItem");
    const stopNull = configureThemes({ storage: null });
    try {
      installCustomTheme({
        id: "in-mem-theme",
        label: "In Memory",
        appearance: "dark",
        colors: createVividThemeColors("dark", "#101010", "#38bdf8"),
      });
      expect(findTheme("in-mem-theme")?.label).toBe("In Memory");
    } finally {
      stopNull();
    }
    const stopCustom = configureThemes({ storage: memoryStorage() });
    stopCustom();
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
    // Clean up held in-memory custom theme for subsequent tests.
    const stopCleanup = configureThemes({ storage: null });
    removeCustomTheme("in-mem-theme");
    stopCleanup();
  });

  it("falls back to default NuoCAD theme when an unknown themeId is requested and supports system-mode light/dark pairs", () => {
    const resolved = resolveActiveTheme("nonexistent-theme", "dark");
    expect(resolved.theme.id).toBe(DEFAULT_THEME_ID);
    expect(resolved.appearance).toBe("dark");

    const prefs = { theme: "system" as const, theme_id: "nuocad", theme_id_light: "grove", theme_id_dark: "ocean" };
    expect(resolvedThemeId(prefs, "light")).toBe("grove");
    expect(resolvedThemeId(prefs, "dark")).toBe("ocean");
    expect(resolvedThemeId({ ...prefs, theme: "dark" }, "dark")).toBe("nuocad");
  });
});

describe("T3 Code v1 JSON, VS Code JSONC importers, and CSS sanitizer", () => {
  afterEach(() => {
    detachThemeCss();
  });

  // A translucent CAD override keeps its alpha as #rrggbbaa: resolveCadTokens composites it over the canvas of the
  // appearance shown (it was composited at import, against the primary appearance's canvas only).
  it("round-trips T3 Code v1 theme JSON and normalizes oklch/alpha CAD overrides to hex, keeping alpha", () => {
    const input = {
      version: 1,
      id: "midnight-cad",
      name: "Midnight CAD",
      appearance: "dark",
      colors: { canvas: "#0d1117", accent: "#58a6ff" },
      cad: { viewport_top: "oklch(0.2 0.02 250)", sketch: "#79c0ffcc" },
    };
    const res = importThemeJson(JSON.stringify(input));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.theme.id).toBe("midnight-cad");
    expect(res.theme.cad?.viewport_top).toMatch(/^#[0-9a-f]{6}$/);
    expect(res.theme.cad?.sketch).toBe("#79c0ffcc");

    const serialized = serializeThemeFile(res.theme);
    const reimported = parseThemeFile(serialized);
    expect(reimported.ok).toBe(true);
    if (reimported.ok) expect(reimported.theme.label).toBe("Midnight CAD");
  });

  it("strips JSONC comments and trailing commas without corrupting ',}' or ',]' inside string literals", () => {
    const jsonc = `{
      // comment with ,}
      "name": "Keep ,} and ,] intact",
      /* block comment */
      "arr": ["a,]", "b,}",],
    }`;
    const parsed = JSON.parse(stripJsonc(jsonc)) as { name: string; arr: string[] };
    expect(parsed.name).toBe("Keep ,} and ,] intact");
    expect(parsed.arr).toEqual(["a,]", "b,}"]);
  });

  // The fetch checks run on CSS itself: a theme file's `css` is ignored at import (owner decision 2026-12-21), so the
  // CSS they guard is a host theme's, which the runtime strip and scope below handle.
  it("rejects remote fetches including CSS escapes, strips var()-shorthands/@media/@font-face/custom props on detached sheets, and enforces THEME_CSS_MAX_LENGTH", () => {
    const adoptedText = () =>
      document.adoptedStyleSheets.flatMap((s) => Array.from(s.cssRules, (r) => r.cssText)).join("\n");

    // CSS hex/backslash escape vectors are caught without breaking escaped class selectors.
    for (const remote of [
      `@import url("https://attacker.example/leak.css");`,
      `body { background: url("https://attacker.example/a.png"); }`,
      `@\\69mport "https://attacker.example/leak.css";`,
      `body { background: u\\72l("https://attacker.example/leak.png"); }`,
      `body { background: \\75rl("https://attacker.example/leak.png"); }`,
      `body { background: image-s\\65t("https://attacker.example/leak.png" 1x); }`,
      `@font-face { font-family: x; src: \\73rc("https://attacker.example/f.woff2"); }`,
    ]) {
      applyThemeCss(`${remote} .kept { color: red; }`);
      expect(adoptedText(), remote).not.toContain("attacker.example");
      // A sheet that imports another is refused whole by the tests' DOM; a browser skips the import.
      if (!/mport/.test(remote)) expect(adoptedText(), remote).toContain(".kept");
    }
    applyThemeCss(`.w-1\\/2 { color: red; } body { background-image: url("data:image/svg+xml,<svg/>"); }`);
    expect(adoptedText()).toContain(".w-1\\/2");
    expect(adoptedText()).toContain("data:image/svg+xml");
    expect(themeCssValueFetches(`image-set("a.png" 1x)`)).toBe(true);

    // Runtime defense-in-depth (host theme CSS): strips flat url(), var()-pending shorthands, custom properties,
    // @media, @font-face, and keeps safe rules + local url(#clip).
    applyThemeCss(
      `.nuocad-root { --radius: 0.25rem; background-image: url("https://evil.example/x.png"); background: var(--a) url("https://evil.example/v.png"); --u: url("https://evil.example/c.png"); clip-path: url(#clip); }
       @font-face { font-family: x; src: url("https://evil.example/f.woff2"); }
       @media screen { .nuocad-root { background-image: url("https://evil.example/m.png"); } }`,
    );
    const applied = adoptedText();
    // `--radius:` and not `--radius`: the CAD variables' own sheet (theme.ts) carries `--radius_sm` and the like.
    expect(applied).toMatch(/--radius:/);
    expect(applied).toContain("url(#clip)");
    expect(applied).not.toContain("evil.example");

    // Oversized CSS passed directly via host theme is refused and detaches the adopted sheet.
    applyThemeCss(`.nuocad-root { --radius: 0.5rem; } /* ${"x".repeat(THEME_CSS_MAX_LENGTH)} */`);
    expect(adoptedText()).not.toMatch(/--radius:/);
  });

  it("validates parseThemeFile error branches and rewrites reserved built-in IDs to *-custom", () => {
    expect(parseThemeFile({ version: 2, name: "X", colors: {} }).ok).toBe(false);
    expect(parseThemeFile({ version: 1, name: "", colors: {} }).ok).toBe(false);
    expect(parseThemeFile({ version: 1, name: "A".repeat(49), colors: { canvas: "#111" } }).ok).toBe(false);
    expect(parseThemeFile({ version: 1, name: "Bad Color", colors: { canvas: "nope" } }).ok).toBe(false);
    const reserved = parseThemeFile({
      version: 1,
      id: "nuocad",
      name: "NuoCAD",
      appearance: "dark",
      colors: { canvas: "#111111", accent: "#3b82f6" },
    });
    expect(reserved.ok).toBe(true);
    if (reserved.ok) expect(reserved.theme.id).toBe("nuocad-custom");
  });

  it("imports VS Code JSONC color themes, maps muted foreground, rejects transparent canvas, and enforces sidebar contrast", () => {
    const vscodeJsonc = `{
      // Popular Tokyo Night style snippet
      "name": "Tokyo Night CAD",
      "type": "dark",
      "colors": {
        "editor.background": "#1a1b26",
        "editor.foreground": "#c0caf5",
        "descriptionForeground": "#7982a9",
        "sideBar.background": "#16161e",
        "sideBar.foreground": "#1d1d26",
        "button.background": "#7aa2f7",
        "button.foreground": "#15161e",
        "focusBorder": "#7aa2f7",
      },
    }`;
    const res = importThemeJson(vscodeJsonc);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.theme.id).toBe("tokyo-night-cad");
    expect(res.theme.appearance).toBe("dark");
    expect(themeColorToHex(res.theme.colors.canvas)).toBe("#1a1b26");
    expect(themeColorToHex(res.theme.colors.sidebar)).toBe("#16161e");
    expect(themeColorToHex(res.theme.colors.accent)).toBe("#7aa2f7");
    // Sidebar foreground was intentionally low-contrast (#1d1d26 on #16161e) and must be lifted >= 4.5:1.
    const sbFg = parseThemeRgbColor(res.theme.colors.sidebarForeground, { r: 255, g: 255, b: 255 });
    const sbBg = parseThemeRgbColor(res.theme.colors.sidebar, { r: 0, g: 0, b: 0 });
    expect(themeContrastRatio(sbFg, sbBg)).toBeGreaterThanOrEqual(4.5);

    // Fully transparent editor.background without opaque fallback is rejected.
    const transparent = parseVsCodeThemeFile({
      name: "Broken",
      colors: { "editor.background": "#00000000" },
    });
    expect(transparent.ok).toBe(false);
  });

  // Many VS Code themes give the list selection and the buttons one colour; the selected Preferences page draws the
  // accent (button.background) on the selection fill, so that page's name would vanish. Found in review (Codex).
  it("keeps the selected row readable when a VS Code theme's selection and button colours are the same", () => {
    const res = parseVsCodeThemeFile({
      name: "Same Blue",
      type: "dark",
      colors: {
        "editor.background": "#1a1b26",
        "editor.foreground": "#c0caf5",
        "list.activeSelectionBackground": "#7aa2f7",
        "button.background": "#7aa2f7",
      },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const backdrop = { r: 26, g: 27, b: 38 };
    const accent = parseThemeRgbColor(themeColorToOpaqueHex(res.theme.colors.accent, backdrop)!, backdrop);
    const selected = parseThemeRgbColor(themeColorToOpaqueHex(res.theme.colors.sidebarRowSelected, backdrop)!, backdrop);
    expect(themeContrastRatio(accent, selected)).toBeGreaterThanOrEqual(3);
  });

  it("infers light appearance when a VS Code theme omits `type`", () => {
    const res = parseVsCodeThemeFile({
      name: "Paper",
      colors: { "editor.background": "#fafaf9", "editor.foreground": "#1c1917" },
    });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.theme.appearance).toBe("light");
  });
});

describe("two-tier CAD token bridge and DOM application", () => {
  afterEach(() => {
    detachThemeCss();
    applyTheme("dark", DEFAULT_THEME_ID);
  });

  it("harmonizes UI chrome and viewport gradient while converting CAD overrides to 6-digit hex and preserving FIXED contrast", () => {
    const colors = createVividThemeColors("dark", "#0d1b2a", "#f97316");
    const harmonized = resolveCadTokens("dark", colors, { sketch: "oklch(0.75 0.14 230 / 0.8)" });
    expect(harmonized.accent).toBe("#f97316");
    expect(harmonized.sketch).toMatch(/^#[0-9a-f]{6}$/);
    expect(harmonized.viewport_top).not.toBe(THEMES.dark.viewport_top);
    expect(FIXED.sel_edge).toBe(THEMES.light.sel_edge);
    expect(FIXED.axis_x).toBe(THEMES.light.axis_x);
  });

  // A host theme reaches resolveCadTokens without parseThemeFile's checks, so its `cad` section may name anything;
  // only the documented CAD keys are taken. Found in review (Codex edge-case pass).
  it("takes only the documented CAD keys from a host theme's cad section", () => {
    const colors = createVividThemeColors("dark", "#0d1b2a", "#f97316");
    const tokens = resolveCadTokens("dark", colors, {
      viewport_top: "#010203",
      background: "#ff0000",
      "font-family": "Comic Sans",
    } as unknown as Parameters<typeof resolveCadTokens>[2]) as unknown as Record<string, unknown>;
    expect(tokens["viewport_top"]).toBe("#010203");
    expect(tokens["background"]).toBeUndefined();
    expect(tokens["font-family"]).toBeUndefined();
  });

  it("writes namespaced --app-theme-* to documentElement and scopes the CAD variables to .nuocad-root, leaving a host's --background and --accent alone", () => {
    document.documentElement.style.setProperty("--background", "#123456");
    document.documentElement.style.setProperty("--accent", "#abcdef");
    try {
      const resolved = applyTheme("dark", "ocean");
      expect(resolved.theme.id).toBe("ocean");
      expect(document.documentElement.dataset["theme"]).toBe("dark");
      expect(document.documentElement.dataset["themeId"]).toBe("ocean");
      // The page's <html> dark mode is the embedding host's: NuoCAD's `dark` class goes on .nuocad-root (App.tsx).
      expect(document.documentElement.classList.contains("dark")).toBe(false);
      expect(document.documentElement.style.getPropertyValue("--app-theme-canvas")).not.toBe("");
      expect(document.documentElement.style.getPropertyValue("--app-theme-sidebar")).not.toBe("");
      // The CAD tokens have generic names (--accent, --border, --text), so they live in an adopted sheet scoped to
      // .nuocad-root rather than on <html>, where a host's own variables of the same name would be overwritten.
      expect(document.documentElement.style.getPropertyValue("--viewport_top")).toBe("");
      const cadRule = document.adoptedStyleSheets
        .flatMap((sheet) => Array.from(sheet.cssRules, (r) => r.cssText))
        .find((text) => text.startsWith(".nuocad-root") && text.includes("--viewport_top"));
      expect(cadRule).toBeDefined();
      expect(cadRule).toContain(`--accent: ${activeCadTokens("dark", "ocean").accent}`);
      // Host's own generic variables on documentElement are untouched (Decision 5).
      expect(document.documentElement.style.getPropertyValue("--background").trim()).toBe("#123456");
      expect(document.documentElement.style.getPropertyValue("--accent").trim()).toBe("#abcdef");
      expect(activeCadTokens("dark", "ocean").accent).toBe(themeColorToHex(resolved.colors.accent));
    } finally {
      document.documentElement.style.removeProperty("--background");
      document.documentElement.style.removeProperty("--accent");
      detachCadVariables();
    }
  });

  it("auto-switches appearance in selectTheme for single-mode themes and updates useCadTokens reactively", () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const stopPrefs = configurePrefsStorage({ storage: null });
    const stopThemes = configureThemes({ storage: null });
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
      setPref("theme", "dark");
      const lightOnly = installCustomTheme({
        id: "paper-only",
        label: "Paper Only",
        appearance: "light",
        colors: createVividThemeColors("light", "#fafaf9", "#2563eb"),
      })!;
      // Selecting a light-only theme while in explicit dark mode switches appearance to light automatically.
      selectTheme(lightOnly);
      expect(usePrefs.getState().prefs.theme_id).toBe("paper-only");
      expect(usePrefs.getState().prefs.theme).toBe("light");

      // In system mode, picking a single-mode theme whose appearance opposes OS appearance flips resolved
      // useStore.theme via setTheme(), yet effectiveThemeId() and subsequent selectTheme() calls still target the
      // active OS slot so users see the right checkmark and can always switch away.
      const osMedia = matchMedia("(prefers-color-scheme: dark)");
      const osAppearance = osMedia.matches === false ? "light" : "dark";
      const opposingTheme = installCustomTheme({
        id: "opposing-only",
        label: "Opposing Only",
        appearance: osAppearance === "light" ? "dark" : "light",
        colors: createVividThemeColors(osAppearance === "light" ? "dark" : "light", "#111827", "#38bdf8"),
      })!;
      setPrefs({ theme: "system", theme_id_light: "grove", theme_id_dark: "ocean" });
      useStore.getState().setTheme(osAppearance, resolvedThemeId(usePrefs.getState().prefs, osAppearance));
      selectTheme(opposingTheme);
      useStore.getState().setTheme(osAppearance, resolvedThemeId(usePrefs.getState().prefs, osAppearance));
      expect(useStore.getState().theme).toBe(opposingTheme.appearance);
      expect(usePrefs.getState().prefs.theme).toBe("system");
      const activeSlot = osAppearance === "light" ? "theme_id_light" : "theme_id_dark";
      const otherSlot = osAppearance === "light" ? "theme_id_dark" : "theme_id_light";
      expect(usePrefs.getState().prefs[activeSlot]).toBe("opposing-only");
      expect(effectiveThemeId(usePrefs.getState().prefs, useStore.getState().theme)).toBe("opposing-only");
      selectTheme(BUILT_IN_THEMES.find((t) => t.id === "ember")!);
      expect(usePrefs.getState().prefs[activeSlot]).toBe("ember");
      expect(usePrefs.getState().prefs[otherSlot]).toBe(osAppearance === "light" ? "ocean" : "grove");

      // useCadTokens reacts to store themeId changes and keeps a stable object reference across unrelated renders.
      const seenTokens: ReturnType<typeof useCadTokens>[] = [];
      function Probe({ tick }: { tick: number }) {
        const tokens = useCadTokens();
        seenTokens.push(tokens);
        return createElement("span", null, `${tick}:${tokens.accent}`);
      }
      act(() => root.render(createElement(Probe, { tick: 1 })));
      act(() => root.render(createElement(Probe, { tick: 2 })));
      expect(seenTokens[1]).toBe(seenTokens[0]);
      const before = seenTokens[0]!.accent;
      act(() => useStore.setState({ theme: "dark", themeId: "ember" }));
      expect(seenTokens.at(-1)!.accent).toBe(activeCadTokens("dark", "ember").accent);
      expect(seenTokens.at(-1)!.accent).not.toBe(before);
    } finally {
      act(() => root.unmount());
      host.remove();
      useStore.setState({ theme: "dark", themeId: DEFAULT_THEME_ID });
      stopThemes();
      stopPrefs();
    }
  });

  it("blocks escaped unquoted url() smuggling and scopes adopted theme CSS to .nuocad-root", () => {
    // Regression: backslash-escaped paren or escaped url( function names must not smuggle remote url() or @import.
    for (const vector of [
      "a { background: url(data:x\\)/*); background: url(https://evil.example/x); /* */ }",
      'a { background: u\\72l(data:x" ); background: url(https://evil.example/x); content: " ); }',
      "a { background: u\\72l(data:x/* ); background: url(https://evil.example/x); /* */ }",
      'a { background: u\\72l(data:x" ); } @import "https://evil.example/a.css"; /* " */',
      'a { background: \\75rl(data:x" ); background: url(https://evil.example/x); }',
    ]) {
      applyThemeCss(vector);
      expect(document.adoptedStyleSheets.flatMap((s) => Array.from(s.cssRules, (r) => r.cssText)).join("\n"), vector).not.toContain("evil.example");
    }
    detachThemeCss();
    expect(themeCssValueFetches('u\\72l(data:x" ); url(https://evil.example/x)')).toBe(true);

    // Regression: adopted theme CSS must be scoped to .nuocad-root so host elements outside NuoCAD stay unaffected.
    const beforeCount = document.adoptedStyleSheets.length;
    applyThemeCss("body { background: red; } .host-banner { display: none; }");
    expect(document.adoptedStyleSheets.length).toBe(beforeCount + 1);
    const adopted = document.adoptedStyleSheets.at(-1)!;
    const cssText = Array.from(adopted.cssRules, (r) => r.cssText).join("\n");
    expect(cssText).not.toMatch(/(^|\n)\s*body\s*\{/);
    expect(cssText).not.toMatch(/(^|\n)\s*\.host-banner\s*\{/);
    expect(cssText).toContain(".nuocad-root");
    detachThemeCss();
  });

  it("disambiguates host-colliding IDs without overwriting existing custom themes and merges concurrent tab storage writes", () => {
    const store = memoryStorage();
    const hostTheme: ThemeDefinition = {
      id: "studio",
      label: "Studio",
      appearance: "dark",
      colors: createVividThemeColors("dark", "#10141c", "#38bdf8"),
      source: "host",
    };
    const stop = configureThemes({ storage: store, hostThemes: [hostTheme] });
    try {
      const existingCustom = installCustomTheme({
        id: "studio-custom",
        label: "My Existing Studio Custom",
        appearance: "dark",
        colors: createVividThemeColors("dark", "#1a1a2e", "#e94560"),
      })!;
      expect(existingCustom.id).toBe("studio-custom");

      // Importing a theme colliding with host ID `studio` must not overwrite existing custom `studio-custom`.
      const second = installCustomTheme({
        id: "studio",
        label: "Studio Copy",
        appearance: "dark",
        colors: createVividThemeColors("dark", "#0f172a", "#22c55e"),
      })!;
      expect(second.id).toBe("studio-custom-2");
      expect(findTheme("studio-custom")?.label).toBe("My Existing Studio Custom");
      expect(findTheme("studio-custom-2")?.label).toBe("Studio Copy");

      // Concurrent tab writes a third theme directly into shared storage before this tab receives a storage event.
      const peerTheme: ThemeDefinition = {
        id: "peer-tab",
        label: "Peer Tab",
        appearance: "light",
        colors: createVividThemeColors("light", "#f8fafc", "#2563eb"),
        source: "custom",
      };
      const existingRaw = JSON.parse(store.getItem(THEMES_STORAGE_KEY) ?? "[]") as unknown[];
      store.setItem(THEMES_STORAGE_KEY, JSON.stringify([...existingRaw, serializeThemeFile(peerTheme)]));

      // Local install in this tab must merge with storage rather than discarding peer-tab.
      installCustomTheme({
        id: "local-tab",
        label: "Local Tab",
        appearance: "dark",
        colors: createVividThemeColors("dark", "#111827", "#f59e0b"),
      });
      const persisted = JSON.parse(store.getItem(THEMES_STORAGE_KEY) ?? "[]") as { id: string }[];
      expect(persisted.map((t) => t.id)).toEqual(expect.arrayContaining(["studio-custom", "studio-custom-2", "peer-tab", "local-tab"]));

      // Concurrent peer-tab write before a local removeCustomTheme is also preserved.
      const peer2: ThemeDefinition = {
        id: "peer-tab-2",
        label: "Peer Tab 2",
        appearance: "dark",
        colors: createVividThemeColors("dark", "#0f172a", "#38bdf8"),
        source: "custom",
      };
      const beforeDelRaw = JSON.parse(store.getItem(THEMES_STORAGE_KEY) ?? "[]") as unknown[];
      store.setItem(THEMES_STORAGE_KEY, JSON.stringify([...beforeDelRaw, serializeThemeFile(peer2)]));
      expect(removeCustomTheme("local-tab")).toBe(true);
      const afterDel = JSON.parse(store.getItem(THEMES_STORAGE_KEY) ?? "[]") as { id: string }[];
      expect(afterDel.map((t) => t.id)).toContain("peer-tab-2");
      expect(afterDel.map((t) => t.id)).not.toContain("local-tab");
    } finally {
      stop();
    }
  });

  it("refuses installs when storage.setItem throws and skips storage writes on unmodified Preferences Cancel", () => {
    // 1. Throwing setItem (QuotaExceededError / read-only storage): storage is the source of truth, so the install is
    //    refused (nothing in memory either) and the registry says why.
    const readonlyStore: PrefsStorage = {
      getItem: () => null,
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    };
    const stopReadonly = configureThemes({ storage: readonlyStore });
    try {
      installCustomTheme({
        id: "mem-a",
        label: "Mem A",
        appearance: "dark",
        colors: createVividThemeColors("dark", "#111827", "#38bdf8"),
      });
      installCustomTheme({
        id: "mem-b",
        label: "Mem B",
        appearance: "light",
        colors: createVividThemeColors("light", "#f8fafc", "#2563eb"),
      });
      expect(useThemeRegistry.getState().customThemes).toEqual([]);
      expect(useThemeRegistry.getState().storageError).toMatch(/could not be saved/);
    } finally {
      stopReadonly();
    }

    // 2. Unmodified Preferences Cancel must not write to storage, notify subscribers, or clobber another tab's write.
    const backing = new Map<string, string>();
    let themeSetItemCalls = 0;
    const subListeners = new Set<(v: string | null) => void>();
    const sharedStore: PrefsStorage = {
      getItem: (k) => backing.get(k) ?? null,
      setItem: (k, v) => {
        if (k === THEMES_STORAGE_KEY) themeSetItemCalls += 1;
        backing.set(k, v);
      },
      subscribe: (k, fn) => {
        if (k !== THEMES_STORAGE_KEY) return () => {};
        subListeners.add(fn);
        return () => subListeners.delete(fn);
      },
    };
    const stopPrefs = configurePrefsStorage({ storage: sharedStore });
    const stopShared = configureThemes({ storage: sharedStore });
    try {
      const t1 = installCustomTheme({
        id: "kept-1",
        label: "Kept 1",
        appearance: "dark",
        colors: createVividThemeColors("dark", "#111827", "#38bdf8"),
      })!;
      const writesBeforeOpen = themeSetItemCalls;
      let notifyCount = 0;
      const unsub = useThemeRegistry.subscribe(() => {
        notifyCount += 1;
      });
      try {
        openPreferences("Sketch");
        // Another tab writes t2 directly to storage while Preferences is open, without modifying themes locally.
        const t2: ThemeDefinition = {
          id: "peer-added",
          label: "Peer Added",
          appearance: "light",
          colors: createVividThemeColors("light", "#ffffff", "#1d4ed8"),
          source: "custom",
        };
        backing.set(THEMES_STORAGE_KEY, JSON.stringify([serializeThemeFile(t1), serializeThemeFile(t2)]));
        pressPrefsButton("cancel");
        expect(themeSetItemCalls).toBe(writesBeforeOpen);
        expect(notifyCount).toBe(0);
        expect(backing.get(THEMES_STORAGE_KEY)).toContain("peer-added");

        // Local delete + peer tab addition + Cancel: restores local deleted t1 AND preserves peer-tab t2.
        openPreferences("Appearance");
        removeCustomTheme("kept-1");
        const nextRaw = JSON.stringify([serializeThemeFile(t2)]);
        backing.set(THEMES_STORAGE_KEY, nextRaw);
        for (const fn of subListeners) fn(nextRaw);
        pressPrefsButton("cancel");
        const finalIds = useThemeRegistry.getState().customThemes.map((t) => t.id);
        expect(finalIds).toEqual(expect.arrayContaining(["kept-1", "peer-added"]));
      } finally {
        unsub();
      }
    } finally {
      stopShared();
      stopPrefs();
    }
  });

  it("preserves alpha on imported CAD overrides until canvas compositing and rejects empty VS Code fallback labels", () => {
    const lightCanvas = "#ffffff";
    const parsed = parseThemeFile({
      version: 1,
      id: "alpha-cad",
      name: "Alpha CAD",
      appearance: "light",
      colors: { canvas: lightCanvas, accent: "#2563eb" },
      cad: { grid_major: "rgba(255, 255, 255, 0.5)" },
    });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      // Half-transparent white over a white canvas must stay white, not gray from pre-compositing over black.
      const tokens = resolveCadTokens("light", parsed.theme.colors, parsed.theme.cad);
      expect(tokens.grid_major).toBe("#ffffff");
    }

    // Empty/whitespace VS Code fallbackName must still produce a valid label that survives serialize -> parse reload.
    const vs = parseVsCodeThemeFile({ colors: { "editor.background": "#1e1e1e" } }, "   ");
    expect(vs.ok).toBe(true);
    if (vs.ok) {
      expect(vs.theme.label).toBe("VS Code Theme");
      const reloaded = parseThemeFile(serializeThemeFile(vs.theme));
      expect(reloaded.ok).toBe(true);
    }
  });
});

/** A custom theme of `label` on a dark `canvas`, with id `id`. */
function darkTheme(id: string, label: string, canvas = "#111827"): ThemeDefinition {
  return { id, label, appearance: "dark", colors: createVividThemeColors("dark", canvas, "#38bdf8"), source: "custom" };
}

/** The theme names stored under THEMES_STORAGE_KEY in `data`, in stored order. */
function storedNames(raw: string | null | undefined): string[] {
  return (JSON.parse(raw ?? "[]") as { name: string }[]).map((t) => t.name);
}

// Review findings on the theme registry and importers (2026-12-21, red-team, Codex and native reviews of the T3 UI
// stack branch): a theme is never lost to an id collision, a Cancel, another tab or a storage failure, and an imported
// theme cannot hide the app or slow it down.
describe("themes kept safe through imports, Cancel, other tabs and storage failures", () => {
  afterEach(() => {
    pressPrefsButton("ok");
    detachThemeCss();
  });

  // Value: protects=an import never replaces a different custom theme: a second theme whose name gives the same id
  // ("Blue Sky", "Blue + Sky") gets `-2`, the identical file again changes nothing, and names with no ASCII letters get
  // distinct stable ids; fails_when=installCustomTheme filters the existing id out (the first theme is gone) or
  // themeIdFromName returns one constant id for every non-ASCII name; why_new=the existing collision test covers host
  // and built-in ids only; seam=none.
  it("never lets an import replace a different custom theme, and gives names without ASCII letters their own ids", () => {
    const store = memoryStorage();
    const stop = configureThemes({ storage: store });
    try {
      const blueSky = JSON.stringify({ version: 1, name: "Blue Sky", appearance: "dark", colors: { canvas: "#0b1220", accent: "#38bdf8" } });
      const a = importThemeJson(blueSky);
      const b = importThemeJson(JSON.stringify({ version: 1, name: "Blue + Sky", appearance: "light", colors: { canvas: "#f8fafc", accent: "#2563eb" } }));
      if (!a.ok || !b.ok) throw new Error("fixture themes must parse");
      expect([a.theme.id, b.theme.id]).toEqual(["blue-sky", "blue-sky"]);
      expect(installCustomTheme(a.theme)!.id).toBe("blue-sky");
      expect(installCustomTheme(b.theme)!.id).toBe("blue-sky-2");
      expect(findTheme("blue-sky")?.label).toBe("Blue Sky");
      expect(findTheme("blue-sky-2")?.label).toBe("Blue + Sky");
      const again = importThemeJson(blueSky);
      if (!again.ok) throw new Error("fixture theme must parse");
      expect(installCustomTheme(again.theme)!.id).toBe("blue-sky");
      expect(useThemeRegistry.getState().customThemes.map((t) => t.id)).toEqual(["blue-sky", "blue-sky-2"]);
      expect(storedNames(store.data.get(THEMES_STORAGE_KEY))).toEqual(["Blue Sky", "Blue + Sky"]);

      const dark = parseVsCodeThemeFile({ name: "Тёмная", colors: { "editor.background": "#101010" } });
      const night = parseVsCodeThemeFile({ name: "夜", colors: { "editor.background": "#202020" } });
      const darkAgain = parseVsCodeThemeFile({ name: "Тёмная", colors: { "editor.background": "#303030" } });
      if (!dark.ok || !night.ok || !darkAgain.ok) throw new Error("fixture themes must parse");
      expect(dark.theme.id).not.toBe(night.theme.id);
      expect(darkAgain.theme.id).toBe(dark.theme.id);
      expect(isThemeId(dark.theme.id) && isThemeId(night.theme.id)).toBe(true);
    } finally {
      stop();
    }
  });

  // Value: protects=Cancel puts back only what this tab changed and keeps a theme another tab replaced meanwhile (one
  // this tab imported, one it deleted), when the other tab's write has not reached this tab as an event yet;
  // fails_when=restoreCustomThemes re-sets snapshot entries or deletes local additions without checking the stored
  // value; why_new=the existing Cancel test covers peer additions only; seam=none.
  it("keeps on Cancel a theme another tab replaced since this tab changed it", () => {
    const store = memoryStorage();
    const stop = configureThemes({ storage: store });
    try {
      installCustomTheme(darkTheme("kept", "Kept"));
      openPreferences("Appearance");
      installCustomTheme(darkTheme("shared", "Mine", "#1f2937"));
      removeCustomTheme("kept");
      // Another tab edits `kept` and puts its own `shared` in storage; its storage event has not arrived yet.
      store.data.set(
        THEMES_STORAGE_KEY,
        JSON.stringify([serializeThemeFile(darkTheme("kept", "Kept, edited elsewhere", "#0f172a")), serializeThemeFile(darkTheme("shared", "Theirs", "#18181b"))]),
      );
      pressPrefsButton("cancel");
      expect(findTheme("kept")?.label).toBe("Kept, edited elsewhere");
      expect(findTheme("shared")?.label).toBe("Theirs");
      expect(storedNames(store.data.get(THEMES_STORAGE_KEY)).sort()).toEqual(["Kept, edited elsewhere", "Theirs"]);
    } finally {
      stop();
    }
  });

  // Value: protects=an unrelated update from another tab does not stop Cancel from undoing an import: a theme read back
  // from storage (colours canonicalized) counts as unchanged; fails_when=onOtherTabThemes or the registry compares
  // themes with JSON.stringify, so the re-read import looks edited elsewhere and joins the Cancel snapshot;
  // why_new=no test sent an other-tab update holding this tab's own non-canonical theme; seam=none.
  it("undoes an import on Cancel after an unrelated update from another tab", () => {
    const store = memoryStorage();
    const stop = configureThemes({ storage: store });
    try {
      openPreferences("Appearance");
      // A hex accent: parsing the stored file turns it into oklch(), as it does any colour a theme gives in hex.
      installCustomTheme({ ...darkTheme("imported", "Imported"), colors: { ...createVividThemeColors("dark", "#111827", "#38bdf8"), accent: "#38bdf8" } });
      const stored = JSON.parse(store.data.get(THEMES_STORAGE_KEY) ?? "[]") as unknown[];
      store.notify(THEMES_STORAGE_KEY, JSON.stringify([...stored, serializeThemeFile(darkTheme("peer", "Peer"))]));
      pressPrefsButton("cancel");
      expect(findTheme("imported")).toBeNull();
      expect(findTheme("peer")?.label).toBe("Peer");
      expect(storedNames(store.data.get(THEMES_STORAGE_KEY))).toEqual(["Peer"]);
    } finally {
      stop();
    }
  });

  // Value: protects=Apply has something to do when the only change is an imported or a deleted custom theme, and
  // nothing after Apply; fails_when=applyPending ignores the custom themes or compares them so a re-read list differs;
  // why_new=coverage gap: no test read applyPending for theme-only changes; seam=none.
  it("has Apply pending when only a custom theme was imported or deleted, and not after Apply", () => {
    const stop = configureThemes({ storage: memoryStorage() });
    try {
      openPreferences("Appearance");
      expect(applyPending()).toBe(false);
      installCustomTheme(darkTheme("pending-one", "Pending One"));
      expect(applyPending()).toBe(true);
      pressPrefsButton("apply");
      expect(applyPending()).toBe(false);
      removeCustomTheme("pending-one");
      expect(applyPending()).toBe(true);
      pressPrefsButton("apply");
      expect(applyPending()).toBe(false);
    } finally {
      stop();
    }
  });

  // Value: protects=storage is the source of truth: while it cannot be read, an import or delete is refused (nothing
  // in memory or storage changes, the registry says why), even after an earlier read succeeded and another tab wrote
  // since; once a read succeeds the change is computed from that read; fails_when=a failed read falls back to the cached
  // list and the write drops the other tab's theme, or the failure is silent; why_new=review round 2 (Codex, registry
  // read fallback); seam=none.
  it("refuses an import or delete while the stored themes cannot be read, even after an earlier read", () => {
    let failing = false;
    let writes = 0;
    const data = new Map([[THEMES_STORAGE_KEY, JSON.stringify([serializeThemeFile(darkTheme("saved-a", "Saved A")), serializeThemeFile(darkTheme("saved-b", "Saved B"))])]]);
    const flaky: PrefsStorage = {
      getItem: (k) => {
        if (failing) throw new Error("SecurityError");
        return data.get(k) ?? null;
      },
      setItem: (k, v) => {
        writes += 1;
        data.set(k, v);
      },
    };
    const stop = configureThemes({ storage: flaky });
    try {
      expect(useThemeRegistry.getState().customThemes.map((t) => t.id)).toEqual(["saved-a", "saved-b"]);
      // Another tab adds a theme (no event here yet), then reading fails for a moment.
      data.set(THEMES_STORAGE_KEY, JSON.stringify([...(JSON.parse(data.get(THEMES_STORAGE_KEY)!) as unknown[]), serializeThemeFile(darkTheme("peer", "Peer"))]));
      failing = true;
      expect(installCustomTheme(darkTheme("new-one", "New One"))).toBeNull();
      expect(removeCustomTheme("saved-a")).toBe(false);
      expect(writes).toBe(0);
      expect(storedNames(data.get(THEMES_STORAGE_KEY))).toEqual(["Saved A", "Saved B", "Peer"]);
      expect(useThemeRegistry.getState().customThemes.map((t) => t.id)).toEqual(["saved-a", "saved-b"]);
      expect(useThemeRegistry.getState().storageError).toMatch(/could not be read/);
      failing = false;
      expect(installCustomTheme(darkTheme("new-two", "New Two"))?.id).toBe("new-two");
      expect(storedNames(data.get(THEMES_STORAGE_KEY))).toEqual(["Saved A", "Saved B", "Peer", "New Two"]);
      expect(useThemeRegistry.getState().customThemes.map((t) => t.id)).toEqual(["saved-a", "saved-b", "peer", "new-two"]);
      expect(useThemeRegistry.getState().storageError).toBeNull();
    } finally {
      stop();
    }
    // A session whose first read fails starts empty and says why.
    failing = true;
    const stopFailing = configureThemes({ storage: flaky });
    try {
      expect(useThemeRegistry.getState().customThemes).toEqual([]);
      expect(useThemeRegistry.getState().storageError).toMatch(/could not be read/);
    } finally {
      stopFailing();
    }
  });

  // Value: protects=an import refused by a failed write leaves nothing behind, so it can never later overwrite a theme
  // another tab saved under the same id, and a later import of it is suffixed against the fresh stored list;
  // fails_when=an unsaved import is kept in memory and laid over later reads (the other tab's theme is shown, then
  // written, as this tab's); why_new=review round 2 (Codex, the pending layer); seam=none.
  it("leaves nothing of a refused import that could overwrite another tab's theme of the same id", () => {
    let full = true;
    const data = new Map<string, string>();
    const listeners = new Set<(v: string | null) => void>();
    const quota: PrefsStorage = {
      getItem: (k) => data.get(k) ?? null,
      setItem: (k, v) => {
        if (full) throw new Error("QuotaExceededError");
        data.set(k, v);
      },
      subscribe: (_k, fn) => (listeners.add(fn), () => void listeners.delete(fn)),
    };
    const stop = configureThemes({ storage: quota });
    try {
      expect(installCustomTheme(darkTheme("shared", "Mine"))).toBeNull();
      expect(useThemeRegistry.getState().storageError).toMatch(/could not be saved/);
      expect(findTheme("shared")).toBeNull();
      const peer = JSON.stringify([serializeThemeFile(darkTheme("shared", "Theirs", "#18181b"))]);
      data.set(THEMES_STORAGE_KEY, peer);
      for (const fn of listeners) fn(peer);
      expect(findTheme("shared")?.label).toBe("Theirs");
      full = false;
      expect(installCustomTheme(darkTheme("shared", "Mine"))?.id).toBe("shared-2");
      expect(storedNames(data.get(THEMES_STORAGE_KEY))).toEqual(["Theirs", "Mine"]);
      expect(findTheme("shared")?.label).toBe("Theirs");
      expect(useThemeRegistry.getState().storageError).toBeNull();
    } finally {
      stop();
    }
  });

  // Value: protects=an identical re-import and a delete of a theme already gone still publish the freshly read stored
  // list, so another tab's write shows at once; fails_when=those paths return before taking up the read (the gallery
  // keeps a stale list until the next storage event); why_new=review round 2 (Codex); seam=none.
  it("shows the freshly read list after an identical re-import and after a delete that had nothing to delete", () => {
    const store = memoryStorage();
    const stop = configureThemes({ storage: store });
    try {
      const mine = installCustomTheme(darkTheme("mine", "Mine"))!;
      const stored = () => JSON.parse(store.data.get(THEMES_STORAGE_KEY) ?? "[]") as unknown[];
      store.data.set(THEMES_STORAGE_KEY, JSON.stringify([...stored(), serializeThemeFile(darkTheme("peer-one", "Peer One"))]));
      expect(installCustomTheme(darkTheme("mine", "Mine"))?.id).toBe(mine.id);
      expect(useThemeRegistry.getState().customThemes.map((t) => t.id)).toEqual(["mine", "peer-one"]);
      store.data.set(THEMES_STORAGE_KEY, JSON.stringify([...stored(), serializeThemeFile(darkTheme("peer-two", "Peer Two"))]));
      expect(removeCustomTheme("never-there")).toBe(true);
      expect(useThemeRegistry.getState().customThemes.map((t) => t.id)).toEqual(["mine", "peer-one", "peer-two"]);
    } finally {
      stop();
    }
  });

  // Value: protects=Delete removes a theme only while the stored version is the one this tab shows: one another tab
  // changed is kept, the list shows that version and the registry says why; fails_when=removeCustomTheme deletes by id
  // whatever is stored; why_new=review round 2 (Codex, removeCustomTheme); seam=none.
  it("refuses to delete a theme another tab changed, and shows that version", () => {
    const store = memoryStorage();
    const stop = configureThemes({ storage: store });
    try {
      installCustomTheme(darkTheme("shared", "Mine"));
      store.data.set(THEMES_STORAGE_KEY, JSON.stringify([serializeThemeFile(darkTheme("shared", "Theirs", "#18181b"))]));
      expect(removeCustomTheme("shared")).toBe(false);
      expect(findTheme("shared")?.label).toBe("Theirs");
      expect(storedNames(store.data.get(THEMES_STORAGE_KEY))).toEqual(["Theirs"]);
      expect(useThemeRegistry.getState().storageError).toMatch(/changed in another tab/);
      // Now shown as it is stored, it deletes.
      expect(removeCustomTheme("shared")).toBe(true);
      expect(storedNames(store.data.get(THEMES_STORAGE_KEY))).toEqual([]);
      expect(useThemeRegistry.getState().storageError).toBeNull();
    } finally {
      stop();
    }
  });

  // Value: protects=a theme file keeps its colours only: its `css` is not stored or applied (owner decision
  // 2026-12-21), the import says it was ignored, a theme an earlier version stored with CSS loads without it, while a
  // host theme's CSS still applies; fails_when=parseThemeFile keeps `css`, installCustomTheme stores it, or applyTheme
  // adopts a custom theme's CSS; why_new=the cosmetic allowlist it replaces kept imported CSS; seam=none.
  it("ignores the CSS of a theme file, on import and on load, and applies a host theme's", () => {
    const css = ".nuocad-root { --file-marker: 1px; display: none !important; }";
    const adopted = () => document.adoptedStyleSheets.flatMap((sheet) => Array.from(sheet.cssRules, (r) => r.cssText)).join("\n");
    const legacy = { ...serializeThemeFile(darkTheme("legacy-css", "Legacy CSS")), css };
    const store = memoryStorage();
    store.data.set(THEMES_STORAGE_KEY, JSON.stringify([legacy]));
    const stop = configureThemes({ storage: store, hostThemes: [{ ...darkTheme("host-look", "Host Look"), css: ".nuocad-root { --host-marker: 2px; }" }] });
    try {
      const imported = importThemeJson(JSON.stringify({ version: 1, name: "Sneaky", appearance: "dark", colors: { canvas: "#111111" }, css: `${css} @import url("https://evil.example/a.css");` }));
      if (!imported.ok) throw new Error("a theme file with CSS still imports its colours");
      expect(imported.cssIgnored).toBe(true);
      expect(imported.theme.css).toBeUndefined();
      expect(importThemeJson(JSON.stringify({ version: 1, name: "Plain", colors: { canvas: "#111111" } }))).not.toHaveProperty("cssIgnored");
      // A ThemeDefinition handed in with CSS is stored without it too.
      const sneaky = installCustomTheme({ ...imported.theme, css })!;
      expect(store.data.get(THEMES_STORAGE_KEY)).not.toContain("file-marker");
      expect(findTheme("legacy-css")?.css).toBeUndefined();
      for (const id of [sneaky.id, "legacy-css"]) {
        applyTheme("dark", id);
        expect(adopted(), id).not.toContain("file-marker");
      }
      applyTheme("dark", "host-look");
      expect(adopted()).toContain("--host-marker");
    } finally {
      stop();
      applyTheme("dark", DEFAULT_THEME_ID);
    }
  });

  // Value: protects=a long malformed colour fails in linear time (the length bound and an unambiguous number regex);
  // fails_when=parseAngle's overlapping digit repetitions backtrack quadratically (20,000 digits take ~0.7 s);
  // why_new=colour tests parse well-formed values only; seam=none.
  it("rejects a long malformed colour at once", () => {
    const started = performance.now();
    expect(parseThemeColor(`oklch(0.5 0.1 ${"1".repeat(20_000)}x)`)).toBeNull();
    expect(parseThemeColor(`hsl(${"9".repeat(20_000)}x, 50%, 50%)`)).toBeNull();
    expect(performance.now() - started).toBeLessThan(50);
    expect(parseThemeColor("oklch(0.5 0.1 250.5deg)")?.color.h).toBeCloseTo(250.5, 6);
    expect(parseThemeColor("hsl(.5turn 50% 50%)")?.alpha).toBe(1);
  });

  // Value: protects=contrast checks see a translucent foreground as it shows (composited over its surface), so a VS
  // Code `#ffffff00` sidebar text on black becomes a readable opaque colour; fails_when=readableThemeColorOn measures the
  // colour as if opaque and keeps the invisible value; why_new=the contrast test uses opaque low-contrast colours only;
  // seam=none.
  it("treats a transparent foreground as unreadable and replaces it with an opaque readable colour", () => {
    expect(readableThemeColorOn("#ffffff00", "#000000", 4.5)).not.toBe("#ffffff00");
    const res = parseVsCodeThemeFile({
      name: "Ghost Text",
      type: "dark",
      colors: { "editor.background": "#000000", "sideBar.background": "#000000", "sideBar.foreground": "#ffffff00" },
    });
    if (!res.ok) throw new Error("fixture theme must parse");
    const fg = parseThemeColor(res.theme.colors.sidebarForeground)!;
    expect(fg.alpha).toBe(1);
    expect(themeContrastRatio(themeOklchToRgbOf(res.theme.colors.sidebarForeground), { r: 0, g: 0, b: 0 })).toBeGreaterThanOrEqual(4.5);
  });

  // Value: protects=dialog field labels (secondaryLabel, from VS Code's editorLineNumber.foreground) are repaired for
  // contrast like the other muted roles, against the dialog's popover surface; fails_when=the importer copies a
  // `#ffffff00` line-number colour into secondaryLabel unchecked (labels in every dialog vanish); why_new=review round 2
  // (Codex, importers.ts contrast repair); seam=none.
  it("repairs a transparent line-number colour before using it for dialog field labels", () => {
    const res = parseVsCodeThemeFile({
      name: "Faint Labels",
      type: "dark",
      colors: { "editor.background": "#101010", "menu.background": "#1b1b1b", "editorLineNumber.foreground": "#ffffff00" },
    });
    if (!res.ok) throw new Error("fixture theme must parse");
    const label = parseThemeColor(res.theme.colors.secondaryLabel)!;
    expect(label.alpha).toBe(1);
    expect(themeContrastRatio(themeOklchToRgbOf(res.theme.colors.secondaryLabel), themeOklchToRgbOf(res.theme.colors.surfaceOverlay))).toBeGreaterThanOrEqual(4.5);
  });

  // Value: protects=contrast is measured against a translucent surface as it shows, composited over the canvas behind
  // it: a transparent-white sidebar on a black canvas is black, so black sidebar text is repaired; fails_when=the
  // surface's alpha is ignored (black on "white" passes and the text is invisible); why_new=review round 2 (Codex,
  // colors.ts readableThemeColorOn); seam=none.
  it("measures sidebar contrast over a translucent sidebar composited on the canvas", () => {
    expect(readableThemeColorOn("#000000", "#ffffff00", 4.5, "#000000")).not.toBe("#000000");
    const res = parseVsCodeThemeFile({
      name: "See Through",
      type: "dark",
      colors: { "editor.background": "#000000", "sideBar.background": "#ffffff00", "sideBar.foreground": "#000000" },
    });
    if (!res.ok) throw new Error("fixture theme must parse");
    expect(themeContrastRatio(themeOklchToRgbOf(res.theme.colors.sidebarForeground), { r: 0, g: 0, b: 0 })).toBeGreaterThanOrEqual(4.5);
  });

  // Value: protects=colour channels are whole number tokens (or percentages) and a colour has at most one `/`:
  // `rgb(10px, 20, 30)`, `oklch(0.5abc 0.1 20)`, `hsl(10, 50%x, 50%)` and `rgb(1 2 3 / 0.5 / 0.2)` are refused while
  // well-formed ones parse; fails_when=Number.parseFloat takes a numeric prefix with trailing garbage, or split("/")
  // drops the extra part; why_new=review round 2 (Codex, colors.ts); seam=none.
  it("refuses colour channels with trailing garbage and more than one slash", () => {
    for (const bad of [
      "rgb(10px, 20, 30)",
      "rgb(10 20 30 / 0.5x)",
      "rgb(1 2 3 / 0.5 / 0.2)",
      "rgba(1, 2, 3, 50%%)",
      "oklch(0.5abc 0.1 20)",
      "oklch(0.5 0.1q 20)",
      "oklch(0.5 0.1 20 / 0.5 / 1)",
      "hsl(10, 50%x, 50%)",
      "hsl(10 50% 50% / )",
    ]) {
      expect(parseThemeColor(bad), bad).toBeNull();
    }
    for (const good of ["rgb(10, 20, 30)", "rgb(10% 20% 30% / 50%)", "rgba(1, 2, 3, .5)", "oklch(0.5 0.1 20 / 0.5)", "oklch(50% 25% 20deg)", "hsl(10 50% 50% / 1)", "rgb(1e2 0 0)"]) {
      expect(parseThemeColor(good), good).not.toBeNull();
    }
    expect(themeColorToHex("rgb(10% 20% 30% / 50%)")).toBe("#1a334c80");
  });

  // Value: protects=a translucent CAD override is composited over the canvas of the appearance shown, so a theme with
  // a white light canvas and a black dark canvas gets white-over-white in light and grey in dark; fails_when=the
  // importer composites at import time against the primary appearance's canvas (both appearances get one value);
  // why_new=the alpha test has one canvas only; seam=none.
  it("composites a translucent CAD override over the canvas of the appearance shown", () => {
    const stop = configureThemes({ storage: memoryStorage() });
    try {
      const parsed = parseThemeFile({
        version: 1,
        id: "two-canvas",
        name: "Two Canvas",
        appearance: "light",
        colors: { canvas: "#ffffff", accent: "#2563eb" },
        variants: { dark: { canvas: "#000000", accent: "#60a5fa" } },
        cad: { grid_major: "rgba(255, 255, 255, 0.5)" },
      });
      if (!parsed.ok) throw new Error("fixture theme must parse");
      const theme = installCustomTheme(parsed.theme)!;
      expect(theme.cad?.grid_major).toBe("#ffffff80");
      expect(activeCadTokens("light", theme.id).grid_major).toBe("#ffffff");
      expect(activeCadTokens("dark", theme.id).grid_major).toBe("#808080");
    } finally {
      stop();
    }
  });

  // Value: protects=a theme file's syntax block is capped (256 entries per appearance), as its other parts are;
  // fails_when=parseSyntax keeps every entry of a 1 MB file; why_new=no test gave a syntax block; seam=none.
  it("keeps at most 256 syntax entries per appearance", () => {
    const block = Object.fromEntries(Array.from({ length: 5_000 }, (_, i) => [`token.${i}`, { color: "#ffffff" }]));
    const res = parseThemeFile({ version: 1, name: "Many Tokens", colors: { canvas: "#111111" }, syntax: { dark: block } });
    if (!res.ok) throw new Error("fixture theme must parse");
    expect(Object.keys(res.theme.syntax?.dark ?? {})).toHaveLength(256);
  });
});

/** An sRGB colour of a theme colour string (white when it does not parse). */
function themeOklchToRgbOf(value: string) {
  return parseThemeRgbColor(value, { r: 255, g: 255, b: 255 });
}
