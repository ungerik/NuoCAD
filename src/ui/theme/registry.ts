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
// Monotonic counter bumped on every configureThemes mount/unmount so in-flight async imports from a dead session abort.
let registryEpoch = 0;
// Last raw JSON string successfully read from or written to persistent storage (matching prefs.ts's `written` tracking)
// so QuotaExceededError/read-only storage never drops in-memory themes, while external tab writes still merge cleanly.
let lastKnownRaw: string | null = null;
// In-memory custom themes held across consecutive `storage: null` mounts (matching prefs.ts's `held` semantics).
let heldCustomThemes: ThemeDefinition[] = [];
const otherTabThemeListeners = new Set<(before: readonly ThemeDefinition[], after: readonly ThemeDefinition[]) => void>();

/** Returns the current registry session epoch (incremented on every `configureThemes` mount/unmount). */
export function getThemeRegistryEpoch(): number {
  return registryEpoch;
}

/** Subscribes to custom-theme updates synced from another tab (used by Preferences Cancel snapshot). */
export function onOtherTabThemes(
  fn: (before: readonly ThemeDefinition[], after: readonly ThemeDefinition[]) => void,
): () => void {
  otherTabThemeListeners.add(fn);
  return () => {
    otherTabThemeListeners.delete(fn);
  };
}

/** Returns a shallow snapshot of currently installed custom themes (for Preferences Cancel rollback). */
export function snapshotCustomThemes(): readonly ThemeDefinition[] {
  return [...useThemeRegistry.getState().customThemes];
}

/** Restores custom themes to a previous snapshot (used by Preferences Cancel rollback). No-ops without touching storage
 *  or subscribers when custom themes did not change locally; when rolling back local changes, preserves any concurrent
 *  peer-tab additions present in storage. */
export function restoreCustomThemes(snapshot: readonly ThemeDefinition[]): void {
  const cached = useThemeRegistry.getState().customThemes;
  if (JSON.stringify(snapshot) === JSON.stringify(cached)) return;
  const s = storage();
  const external = readLatestIfExternalChange(s, cached);
  let next: ThemeDefinition[];
  if (external === cached) {
    next = [...snapshot];
  } else {
    // Merge only the local delta (cached -> snapshot) onto the latest external storage list.
    const snapById = new Map(snapshot.map((t) => [t.id, t] as const));
    const cachedById = new Map(cached.map((t) => [t.id, t] as const));
    const merged = new Map(external.map((t) => [t.id, t] as const));
    // Re-add or revert any theme that existed in snapshot and was deleted or edited locally.
    for (const [id, theme] of snapById) {
      const local = cachedById.get(id);
      if (!local || JSON.stringify(local) !== JSON.stringify(theme)) merged.set(id, theme);
    }
    // Remove any theme that was added locally since the snapshot.
    for (const id of cachedById.keys()) {
      if (!snapById.has(id)) merged.delete(id);
    }
    next = [...merged.values()];
  }
  useThemeRegistry.setState({ customThemes: next });
  saveCustomThemesToStorage(next);
}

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

function parseStoredCustomThemes(raw: string | null): ThemeDefinition[] {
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

function loadCustomThemesFromStorage(s: PrefsStorage | null): ThemeDefinition[] {
  if (!s) {
    lastKnownRaw = null;
    return [];
  }
  let raw: string | null = null;
  try {
    raw = s.getItem(THEMES_STORAGE_KEY);
  } catch {
    return [];
  }
  lastKnownRaw = raw;
  return parseStoredCustomThemes(raw);
}

/** Re-reads storage only when its raw value differs from `lastKnownRaw` (an external tab wrote to it).
 *  When storage is unchanged or a prior `setItem` failed (e.g. QuotaExceededError), returns `cached` so in-memory
 *  themes are never silently dropped. */
function readLatestIfExternalChange(
  s: PrefsStorage | null,
  cached: readonly ThemeDefinition[],
): readonly ThemeDefinition[] {
  if (!s) return cached;
  let raw: string | null = null;
  try {
    raw = s.getItem(THEMES_STORAGE_KEY);
  } catch {
    return cached;
  }
  if (raw === lastKnownRaw) return cached;
  lastKnownRaw = raw;
  const external = parseStoredCustomThemes(raw);
  for (const fn of otherTabThemeListeners) fn(cached, external);
  return external;
}

function saveCustomThemesToStorage(themes: readonly ThemeDefinition[]): void {
  const s = storage();
  if (!s) {
    heldCustomThemes = [...themes];
    return;
  }
  const serialized = JSON.stringify(themes.map(serializeThemeFile));
  try {
    s.setItem(THEMES_STORAGE_KEY, serialized);
    lastKnownRaw = serialized;
  } catch {
    // Ignore quota or privacy-mode storage errors; keep lastKnownRaw untouched so in-memory themes are preserved.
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
  registryEpoch += 1;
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
    const before = useThemeRegistry.getState().customThemes;
    const after = s ? loadCustomThemesFromStorage(s) : [...heldCustomThemes];
    useThemeRegistry.setState({ customThemes: after });
    for (const fn of otherTabThemeListeners) fn(before, after);
  });
  return () => {
    registryEpoch += 1;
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

/** Installs or replaces a custom theme and persists it. Re-reads persistent storage before mutating so concurrent tabs
 *  do not clobber each other's themes. Disambiguates IDs colliding with built-in or active host themes against reserved,
 *  host, and existing custom IDs so an imported theme never shadows a host theme or overwrites an unrelated custom one. */
export function installCustomTheme(theme: ThemeDefinition): ThemeDefinition {
  const { hostThemes, customThemes: cached } = useThemeRegistry.getState();
  const s = storage();
  const current = readLatestIfExternalChange(s, cached);
  const blocked = new Set<string>([...RESERVED_THEME_IDS, ...hostThemes.map((t) => t.id)]);
  let id = theme.id;
  if (blocked.has(id)) {
    const taken = new Set<string>([...blocked, ...current.map((t) => t.id)]);
    const withSuffix = (suffix: string) => `${id.slice(0, Math.max(1, 64 - suffix.length))}${suffix}`;
    let candidate = withSuffix("-custom");
    let n = 2;
    while (taken.has(candidate)) {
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

/** Removes a user-imported custom theme by id, re-reading persistent storage if another tab updated it.
 *  Built-in and host themes cannot be removed. */
export function removeCustomTheme(id: string): boolean {
  const cached = useThemeRegistry.getState().customThemes;
  const s = storage();
  const current = readLatestIfExternalChange(s, cached);
  const next = current.filter((t) => t.id !== id);
  const removed = next.length !== current.length || cached.some((t) => t.id === id);
  if (!removed) return false;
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
