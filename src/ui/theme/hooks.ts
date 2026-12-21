// Shared React hooks and actions for theme consumers (viewport overlays, dialogs, AppBar, ThemeGallery).

import { useMemo } from "react";
import { setPref, setPrefs, usePrefs, type Prefs, type ThemePref } from "../prefs.js";
import { useStore } from "../store.js";
import { activeCadTokens, type Tokens } from "../theme.js";
import type { ThemeName } from "../themeName.js";
import { DEFAULT_THEME_ID, themeSupportsAppearance } from "./palettes.js";
import { findTheme, useThemeRegistry } from "./registry.js";
import type { ThemeDefinition } from "./types.js";

/** Reads the OS light/dark preference using the exact same `matchMedia` query and fallback as
 *  `followThemePreference()` / `resolvedTheme("system", ...)` in `src/ui/mount.tsx`. */
export function systemAppearance(): ThemeName {
  const media = typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : null;
  return media && media.matches === false ? "light" : "dark";
}

/** Effective theme ID for the current preferences and appearance (honoring system light/dark overrides based on OS
 *  appearance rather than a single-mode theme's forced resolved appearance). */
export function effectiveThemeId(
  prefs: Pick<Prefs, "theme" | "theme_id" | "theme_id_light" | "theme_id_dark">,
  _appearance?: ThemeName,
): string {
  if (prefs.theme === "system") {
    const os = systemAppearance();
    const slot = os === "light" ? prefs.theme_id_light : prefs.theme_id_dark;
    if (slot) return slot;
  }
  return prefs.theme_id;
}

/** Reactive CAD tokens harmonized with the active UI theme and appearance, memoized so viewport meshes/grids
 *  keep stable references across unrelated React renders. */
export function useCadTokens(): Tokens {
  const theme = useStore((s) => s.theme);
  const themeId = useStore((s) => s.themeId);
  const hostThemes = useThemeRegistry((s) => s.hostThemes);
  const customThemes = useThemeRegistry((s) => s.customThemes);
  return useMemo(() => activeCadTokens(theme, themeId), [theme, themeId, hostThemes, customThemes]);
}

/** Selects a theme in Preferences, automatically switching the light/dark appearance mode if the chosen theme only
 *  supports a single appearance (e.g. a dark-only VS Code theme), and updating the active OS system slot when one is
 *  set so picking a palette always takes effect immediately and can always be switched away from. */
export function selectTheme(theme: ThemeDefinition): void {
  const { theme: prefAppearance, theme_id_light, theme_id_dark } = usePrefs.getState().prefs;
  if (prefAppearance === "system") {
    const os = systemAppearance();
    const slotKey = os === "light" ? "theme_id_light" : "theme_id_dark";
    const slotVal = os === "light" ? theme_id_light : theme_id_dark;
    if (slotVal !== null) {
      setPrefs({ [slotKey]: theme.id, theme_id: theme.id });
      return;
    }
    setPref("theme_id", theme.id);
    return;
  }
  if (!themeSupportsAppearance(theme, prefAppearance)) {
    setPrefs({ theme_id: theme.id, theme: theme.appearance });
    return;
  }
  setPref("theme_id", theme.id);
}

/** Chooses Dark, Light or System (the app bar's theme menu and Preferences › Appearance › Theme). Dark or Light under a
 *  palette that has no such variant (a dark-only imported theme) also changes the palette, or the choice would show
 *  checked while nothing changes: to the System palette of that appearance when one is set and has the variant, else
 *  to the default `nuocad` palette. The reverse of selectTheme, which changes the appearance for a single-mode palette. */
export function selectAppearance(mode: ThemePref): void {
  const p = usePrefs.getState().prefs;
  const current = findTheme(p.theme_id);
  if (mode === "system" || !current || themeSupportsAppearance(current, mode)) {
    setPref("theme", mode);
    return;
  }
  const slotId = mode === "light" ? p.theme_id_light : p.theme_id_dark;
  const slot = slotId ? findTheme(slotId) : null;
  setPrefs({ theme: mode, theme_id: slot && themeSupportsAppearance(slot, mode) ? slot.id : DEFAULT_THEME_ID });
}
