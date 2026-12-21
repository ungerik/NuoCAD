// Unified theme registry: combines built-in themes, host-provided themes (mountNuoCAD / E7), and user-imported custom
// themes persisted in PrefsStorage under `nuocad.themes` (respecting host storage & storage: null).

import { create } from "zustand";
import type { PrefsStorage } from "../prefs.js";
import { parseThemeFile, serializeThemeFile } from "./importers.js";
import {
  BUILT_IN_THEMES,
  DEFAULT_THEME_ID,
  getThemeColorsForMode,
  NUOCAD_THEME,
  RESERVED_THEME_IDS,
} from "./palettes.js";
import type { ThemeAppearance, ThemeColors, ThemeDefinition } from "./types.js";

export const THEMES_STORAGE_KEY = "nuocad.themes";

interface ThemeRegistryState {
  readonly hostThemes: readonly ThemeDefinition[];
  readonly customThemes: readonly ThemeDefinition[];
}

export const useThemeRegistry = create<ThemeRegistryState>()(() => ({
  hostThemes: [],
  customThemes: [],
}));

let activeStorage: PrefsStorage | null = null;
let storageConfigured = false;
// In-memory custom themes held across consecutive `storage: null` mounts (matching prefs.ts's `held` semantics).
let heldCustomThemes: ThemeDefinition[] = [];

function defaultStorage(): PrefsStorage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function storage(): PrefsStorage | null {
  return storageConfigured ? activeStorage : defaultStorage();
}

function loadCustomThemesFromStorage(s: PrefsStorage | null): ThemeDefinition[] {
  if (!s) return [];
  let raw: string | null = null;
  try {
    raw = s.getItem(THEMES_STORAGE_KEY);
  } catch {
    return [];
  }
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: ThemeDefinition[] = [];
    const seen = new Set<string>();
    for (const item of parsed) {
      const res = parseThemeFile(item);
      if (res.ok && !seen.has(res.theme.id)) {
        seen.add(res.theme.id);
        out.push(res.theme);
      }
    }
    return out;
  } catch {
    return [];
  }
}

function saveCustomThemesToStorage(themes: readonly ThemeDefinition[]): void {
  const s = storage();
  if (!s) {
    heldCustomThemes = [...themes];
    return;
  }
  try {
    s.setItem(THEMES_STORAGE_KEY, JSON.stringify(themes.map(serializeThemeFile)));
  } catch {
    // Ignore quota or privacy-mode storage errors.
  }
}

function watchThemeStorage(s: PrefsStorage | null, onUpdate: () => void): () => void {
  if (!s) return () => {};
  if (s.subscribe) {
    try {
      return s.subscribe(THEMES_STORAGE_KEY, () => onUpdate());
    } catch {
      return () => {};
    }
  }
  const w = globalThis as { addEventListener?: typeof addEventListener; removeEventListener?: typeof removeEventListener };
  if (!w.addEventListener || !w.removeEventListener) return () => {};
  const on = (e: Event) => {
    const se = e as StorageEvent;
    if (se.key === THEMES_STORAGE_KEY && se.storageArea === s) onUpdate();
  };
  w.addEventListener("storage", on);
  return () => w.removeEventListener!("storage", on);
}

/** Configures custom theme persistence and optional host themes (called from mountNuoCAD). */
export function configureThemes(options: {
  readonly storage?: PrefsStorage | null;
  readonly hostThemes?: readonly ThemeDefinition[];
}): () => void {
  const prevStorage = activeStorage;
  const prevConfigured = storageConfigured;
  const prevHostThemes = useThemeRegistry.getState().hostThemes;
  const explicitStorage = options.storage !== undefined;
  if (explicitStorage) {
    activeStorage = options.storage ?? null;
    storageConfigured = true;
  }
  const currentStorage = storage();
  const hostThemes = (options.hostThemes ?? []).map((t) => ({ ...t, source: "host" as const }));
  const customThemes = currentStorage ? loadCustomThemesFromStorage(currentStorage) : [...heldCustomThemes];
  useThemeRegistry.setState({ hostThemes, customThemes });
  const unwatch = watchThemeStorage(currentStorage, () => {
    const s = storage();
    useThemeRegistry.setState({ customThemes: s ? loadCustomThemesFromStorage(s) : [...heldCustomThemes] });
  });
  return () => {
    unwatch();
    activeStorage = prevStorage;
    storageConfigured = prevConfigured;
    // Never touch browser localStorage when unmounting a host session that supplied its own storage (null or custom).
    const nextCustom =
      explicitStorage && !prevConfigured
        ? []
        : prevConfigured && prevStorage === null
          ? [...heldCustomThemes]
          : loadCustomThemesFromStorage(storage());
    useThemeRegistry.setState({ hostThemes: prevHostThemes, customThemes: nextCustom });
  };
}

/** All available themes in display order: built-ins, host themes, then user-imported custom themes.
 *  Built-in and active host theme IDs take precedence so an imported JSON cannot shadow a host theme. */
export function listThemes(): readonly ThemeDefinition[] {
  const { hostThemes, customThemes } = useThemeRegistry.getState();
  const byId = new Map<string, ThemeDefinition>();
  const hostIds = new Set<string>();
  for (const t of BUILT_IN_THEMES) byId.set(t.id, t);
  for (const t of hostThemes) {
    hostIds.add(t.id);
    byId.set(t.id, t);
  }
  for (const t of customThemes) {
    if (!RESERVED_THEME_IDS.has(t.id) && !hostIds.has(t.id)) byId.set(t.id, t);
  }
  return [...byId.values()];
}

export function findTheme(id: string): ThemeDefinition | null {
  return listThemes().find((t) => t.id === id) ?? null;
}

/** Installs or replaces a custom theme and persists it. Disambiguates IDs colliding with built-in or active host
 *  themes (e.g. exporting, editing, and re-importing a host theme) so the imported theme is immediately visible and
 *  deletable without shadowing the host theme or persisting a hidden ghost entry. */
export function installCustomTheme(theme: ThemeDefinition): ThemeDefinition {
  const { hostThemes, customThemes: current } = useThemeRegistry.getState();
  const blocked = new Set<string>([...RESERVED_THEME_IDS, ...hostThemes.map((t) => t.id)]);
  let id = theme.id;
  if (blocked.has(id)) {
    const withSuffix = (suffix: string) => `${id.slice(0, Math.max(1, 64 - suffix.length))}${suffix}`;
    let candidate = withSuffix("-custom");
    let n = 2;
    while (blocked.has(candidate)) {
      candidate = withSuffix(`-custom-${n++}`);
    }
    id = candidate;
  }
  const normalized: ThemeDefinition = { ...theme, id, source: "custom" };
  const next = [...current.filter((t) => t.id !== normalized.id), normalized];
  useThemeRegistry.setState({ customThemes: next });
  saveCustomThemesToStorage(next);
  return normalized;
}

/** Removes a user-imported custom theme by id. Built-in and host themes cannot be removed. */
export function removeCustomTheme(id: string): boolean {
  const current = useThemeRegistry.getState().customThemes;
  const next = current.filter((t) => t.id !== id);
  if (next.length === current.length) return false;
  useThemeRegistry.setState({ customThemes: next });
  saveCustomThemesToStorage(next);
  return true;
}

export interface ResolvedTheme {
  readonly theme: ThemeDefinition;
  readonly appearance: ThemeAppearance;
  readonly colors: ThemeColors;
}

/** Resolves `(themeId, preferredAppearance)` into concrete colors and effective light/dark appearance.
 *  Falls back to NuoCAD default if `themeId` is unknown/uninstalled. If a custom single-mode theme only defines one
 *  appearance (e.g. a dark VS Code theme), its own appearance wins so colors stay coherent. */
export function resolveActiveTheme(themeId: string, preferredAppearance: ThemeAppearance): ResolvedTheme {
  const theme = findTheme(themeId) ?? NUOCAD_THEME;
  const exact = getThemeColorsForMode(theme, preferredAppearance);
  if (exact) return { theme, appearance: preferredAppearance, colors: exact };
  return { theme, appearance: theme.appearance, colors: theme.colors };
}

export { DEFAULT_THEME_ID };
