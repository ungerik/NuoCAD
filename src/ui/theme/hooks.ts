// Shared React hooks and actions for theme consumers (viewport overlays, dialogs, AppBar, ThemeGallery).

import { setPref, setPrefs, usePrefs } from "../prefs.js";
import { useStore } from "../store.js";
import { activeCadTokens, type Tokens } from "../theme.js";
import { themeSupportsAppearance } from "./palettes.js";
import { useThemeRegistry } from "./registry.js";
import type { ThemeDefinition } from "./types.js";

/** Reactive CAD tokens harmonized with the active UI theme and appearance. */
export function useCadTokens(): Tokens {
  const theme = useStore((s) => s.theme);
  const themeId = useStore((s) => s.themeId);
  useThemeRegistry();
  return activeCadTokens(theme, themeId);
}

/** Selects a theme in Preferences, automatically switching the light/dark appearance mode if the chosen theme only
 *  supports a single appearance (e.g. a dark-only VS Code theme). */
export function selectTheme(theme: ThemeDefinition): void {
  const prefAppearance = usePrefs.getState().prefs.theme;
  if (prefAppearance !== "system" && !themeSupportsAppearance(theme, prefAppearance)) {
    setPrefs({ theme_id: theme.id, theme: theme.appearance });
    return;
  }
  setPref("theme_id", theme.id);
}
