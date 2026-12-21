// Mounts the NuoCAD app into an element of the page: the theme, the connection to the CAD runtime, the session track,
// and the React tree. The app's own entry (main.tsx) and an embedding app (the package's `nuocad/ui`) both call it.
// The app's state is one store per page, so one NuoCAD is mounted at a time.

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import type { Transport } from "../runtime/client.js";
import { App } from "./App.js";
import { attachAgentAccess } from "./agent/agent.js";
import { configureMcpTutorial, type McpTutorialOptions } from "./mcpTutorial.js";
import { pressPrefsButton } from "./dialogs/prefsPages.js";
import { chosenPrefs, configurePrefsStorage, prefs, setDefault, usePrefs, withDefaults, type PrefsOptions, type ThemePref } from "./prefs.js";
import { useStore } from "./store.js";
import { ALL_THEME_CSS_PROPERTIES, detachCadVariables } from "./theme.js";
import { detachThemeCss } from "./theme/cssSanitizer.js";
import { configureThemes, findTheme, paletteForAppearance, useThemeRegistry } from "./theme/registry.js";
import type { ThemeDefinition } from "./theme/types.js";
import type { ThemeName } from "./themeName.js";
import { recorder } from "./track.js";

export interface MountOptions {
  /** The CAD runtime's end of the protocol: a Worker running `serveRuntime` (`nuocad/worker`), or any transport with
   *  the same shape. */
  readonly runtime: Transport | Worker;
  /** Default appearance (`"dark"` | `"light"`) or theme id (built-in or from `themes`) while the user has not chosen
   *  one in Preferences (a choice there is kept and wins); default `"dark"`. */
  readonly theme?: ThemeName | string;
  /** Host-provided UI themes (step E7 of extensions plan; e.g. Wingwright Studio's brand theme). */
  readonly themes?: readonly ThemeDefinition[];
  /** Where the user's preferences are kept (src/ui/prefs.ts): by default the page's localStorage under the key
   *  `nuocad.prefs`; a host may give its own storage (the Web Storage shape) and key, or `storage: null` to keep them
   *  for the page's life only, and defaults of its own for settings the user has not chosen. */
  readonly preferences?: PrefsOptions;
  /** Optional overrides for Help › MCP Tutorial (edition detection, app name, endpoint URL, or a custom opener for
   *  Electron / embedding hosts). */
  readonly mcpTutorial?: McpTutorialOptions;
}

export interface MountedNuoCAD {
  /** Resolves once the connection attempt ended: the runtime answered its first snapshot, or it did not start, which
   *  the app shows with its reason (it does not reject). */
  readonly ready: Promise<void>;
  /** Removes the app from the element and puts the theme properties, data-theme and adopted theme CSS of the page root
   *  back as they were before the mount (NuoCAD's `dark` class sits on its own `.nuocad-root`, never on the page's). The runtime keeps running: the host owns it (and terminates a Worker
   *  itself), and may mount NuoCAD on it again. */
  unmount(): void;
}

let mounted = false;
let pageRuntime: MountOptions["runtime"] | null = null;

/** Renders NuoCAD into `element`, which it fills (give it a size). Throws when NuoCAD is mounted already, and when it is
 *  mounted again on another runtime than the first (reload the page to use another runtime). */
export function mountNuoCAD(element: HTMLElement, options: MountOptions): MountedNuoCAD {
  if (mounted) throw new Error("NuoCAD is mounted already: unmount it first (the app keeps one state per page)");
  if (pageRuntime !== null && pageRuntime !== options.runtime) {
    throw new Error("NuoCAD mounts again only on the runtime it was first mounted on: the app's state holds that runtime's design (reload the page to use another runtime)");
  }
  const root = createRoot(element);
  mounted = true;
  pageRuntime = options.runtime;
  let unmounted = false;

  // Snapshot root state before mounting so unmount restores the embedding host cleanly (tests/mount.test.ts).
  const page = document.documentElement;
  const pageProperties = ALL_THEME_CSS_PROPERTIES.map(
    (name) => [name, page.style.getPropertyValue(name), page.style.getPropertyPriority(name)] as const,
  );
  const pageTheme = page.dataset["theme"];
  const pageThemeId = page.dataset["themeId"];

  // Register host themes and custom-theme storage before resolving theme defaults.
  const stopThemes = configureThemes({
    ...(options.preferences?.storage !== undefined ? { storage: options.preferences.storage } : {}),
    ...(options.themes ? { hostThemes: options.themes } : {}),
  });

  // Backwards-compatible `theme` mount option: `"dark"` / `"light"` sets appearance default; any other id selects that
  // theme_id (and adopts its appearance if registered).
  const themeDefaults: { theme?: ThemeName; theme_id?: string } = {};
  if (options.theme === "dark" || options.theme === "light") {
    themeDefaults.theme = options.theme;
  } else if (typeof options.theme === "string" && options.theme.trim()) {
    themeDefaults.theme_id = options.theme;
    const found = findTheme(options.theme);
    if (found) themeDefaults.theme = found.appearance;
  }

  const prefsOptions = { ...options.preferences, defaults: { ...themeDefaults, ...options.preferences?.defaults } };
  const stopPrefs = configurePrefsStorage(prefsOptions);
  // A saved Light or Dark under a default palette the user did not choose and that lacks it (a host's dark-only
  // default palette for a user who chose Light): the default palette becomes the one Light or Dark would switch to
  // (paletteForAppearance, as selectAppearance does), so the UI shows the appearance Preferences shows. It follows
  // the preferences: once the appearance fits the configured palette again (Restore page defaults, Dark chosen), the
  // default is that palette again. Only the default changes: nothing is written, and a palette the user chose stays.
  const configuredPalette = withDefaults(prefsOptions.defaults).theme_id;
  const followSavedAppearance = () => {
    const p = prefs();
    const fits = p.theme === "system" || chosenPrefs().has("theme_id");
    setDefault("theme_id", fits ? configuredPalette : paletteForAppearance({ ...p, theme_id: configuredPalette }, p.theme));
  };
  followSavedAppearance();
  const stopThemeDefault = usePrefs.subscribe(followSavedAppearance);
  const stopTheme = followThemePreference();
  const stopAgent = attachAgentAccess(options.runtime);
  const stopTutorial = configureMcpTutorial(options.mcpTutorial);

  const ready = useStore
    .getState()
    .connect(options.runtime as unknown as Transport)
    .then(() => {
      if (!unmounted) recorder.start();
    });
  root.render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
  return {
    ready,
    unmount() {
      if (unmounted) return;
      unmounted = true;
      // Every step runs even when one throws (a host callback, say), so the page gets its root back and can mount
      // again; the first failure is thrown once all of them ran.
      const failures: unknown[] = [];
      const step = (f: () => void) => {
        try {
          f();
        } catch (e) {
          failures.push(e);
        }
      };
      step(() => recorder.dispose());
      // An open Preferences window ends with the session, keeping its changes: its Cancel snapshot belongs to this
      // mount's storage and would otherwise be written into the storage of a later mount.
      step(() => pressPrefsButton("ok"));
      step(stopTutorial);
      step(stopAgent);
      step(stopTheme);
      step(stopThemeDefault);
      step(stopPrefs);
      step(stopThemes);
      step(detachThemeCss);
      step(detachCadVariables);
      step(() => root.unmount());
      step(() => {
        for (const [name, value, priority] of pageProperties) {
          if (value === "") page.style.removeProperty(name);
          else page.style.setProperty(name, value, priority);
        }
        if (page.getAttribute("style") === "") page.removeAttribute("style");
        if (pageTheme === undefined) delete page.dataset["theme"];
        else page.dataset["theme"] = pageTheme;
        if (pageThemeId === undefined) delete page.dataset["themeId"];
        else page.dataset["themeId"] = pageThemeId;
      });
      mounted = false;
      if (failures.length > 0) throw failures[0];
    },
  };
}

/** The theme a Theme preference shows: System follows the operating system's dark or light setting, dark when unknown. */
export function resolvedTheme(pref: ThemePref, systemDark: boolean | null): ThemeName {
  return pref === "system" ? (systemDark === false ? "light" : "dark") : pref;
}

/** Resolves the effective theme id for the current preferences and resolved appearance. */
export function resolvedThemeId(
  p: { readonly theme: ThemePref; readonly theme_id: string; readonly theme_id_light: string | null; readonly theme_id_dark: string | null },
  appearance: ThemeName,
): string {
  if (p.theme === "system") {
    return (appearance === "light" ? p.theme_id_light : p.theme_id_dark) ?? p.theme_id;
  }
  return p.theme_id;
}

/** Applies the Theme & Theme ID preferences now and whenever they, installed themes, or OS dark-mode changes. */
function followThemePreference(): () => void {
  const media = typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : null;
  const apply = (force = false) => {
    const p = usePrefs.getState().prefs;
    const appearance = resolvedTheme(p.theme, media ? media.matches : null);
    const id = resolvedThemeId(p, appearance);
    const st = useStore.getState();
    if (
      force ||
      st.theme !== appearance ||
      st.themeId !== id ||
      document.documentElement.dataset["theme"] !== appearance ||
      document.documentElement.dataset["themeId"] !== id
    ) {
      st.setTheme(appearance, id);
    }
  };
  // Forced: a remount finds the store's theme and maybe a host's own matching data-theme attributes, while the previous
  // unmount took the root's theme properties and host theme CSS away, so nothing would be applied otherwise.
  apply(true);
  const stopPrefs = usePrefs.subscribe((s, before) => {
    if (
      s.prefs.theme !== before.prefs.theme ||
      s.prefs.theme_id !== before.prefs.theme_id ||
      s.prefs.theme_id_light !== before.prefs.theme_id_light ||
      s.prefs.theme_id_dark !== before.prefs.theme_id_dark
    ) {
      apply();
    }
  });
  const stopRegistry = useThemeRegistry.subscribe(() => apply(true));
  const onMediaChange = () => apply();
  media?.addEventListener?.("change", onMediaChange);
  return () => {
    stopPrefs();
    stopRegistry();
    media?.removeEventListener?.("change", onMediaChange);
  };
}
