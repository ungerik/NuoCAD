// Shared React hooks and actions for theme consumers (viewport overlays, dialogs, AppBar, ThemeGallery).

import { setPref, setPrefs, usePrefs, type Prefs } from "../prefs.js";
import { useStore } from "../store.js";
import { activeCadTokens, type Tokens } from "../theme.js";
import type { ThemeName } from "../themeName.js";
import { themeSupportsAppearance } from "./palettes.js";
import { useThemeRegistry } from "./registry.js";
import type { ThemeDefinition } from "./types.js";

/** Effective theme ID for the current preferences and active appearance (honoring system light/dark overrides). */
export function effectiveThemeId(
  prefs: Pick<Prefs, "theme" | "theme_id" | "theme_id_light" | "theme_id_dark">,
  appearance: ThemeName,
): string {
  if (prefs.theme === "system") {
    const slot = appearance === "light" ? prefs.theme_id_light : prefs.theme_id_dark;
    if (slot) return slot;
  }
  return prefs.theme_id;
}

/** Reactive CAD tokens harmonized with the active UI theme and appearance. */
export function useCadTokens(): Tokens {
  const theme = useStore((s) => s.theme);
  const themeId = useStore((s) => s.themeId);
  useThemeRegistry();
  return activeCadTokens(theme, themeId);
}

/** Selects a theme in Preferences, automatically switching the light/dark appearance mode if the chosen theme only
 *  supports a single appearance (e.g. a dark-only VS Code theme), and updating the active system slot when one is set
 *  so picking a palette always takes effect immediately. */
export function selectTheme(theme: ThemeDefinition): void {
  const { theme: prefAppearance, theme_id_light, theme_id_dark } = usePrefs.getState().prefs;
  if (prefAppearance === "system") {
    const activeAppearance = useStore.getState().theme;
    const slotKey = activeAppearance === "light" ? "theme_id_light" : "theme_id_dark";
    const slotVal = activeAppearance === "light" ? theme_id_light : theme_id_dark;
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
