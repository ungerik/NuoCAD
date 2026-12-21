// Unified theme registry: combines built-in themes, host-provided themes (mountNuoCAD / E7), and user-imported custom
// themes persisted in PrefsStorage under `nuocad.themes` (respecting host storage & storage: null).

import { create } from "zustand";
import type { PrefsStorage } from "../prefs.js";
import { parseThemeFile, sameThemeFile, serializeThemeFile } from "./importers.js";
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
  /** Why the last change to the custom themes was not saved (it lasts until the page is closed), or null once saved. */
  readonly saveError: string | null;
}

export const useThemeRegistry = create<ThemeRegistryState>()(() => ({
  hostThemes: [],
  customThemes: [],
  saveError: null,
}));

let activeStorage: PrefsStorage | null = null;
let storageConfigured = false;
// Monotonic counter bumped on every configureThemes mount/unmount so in-flight async imports from a dead session abort.
let registryEpoch = 0;
// Last raw JSON string successfully read from or written to persistent storage (matching prefs.ts's `written` tracking)
// so QuotaExceededError/read-only storage never drops in-memory themes, while external tab writes still merge cleanly.
let lastKnownRaw: string | null = null;
// Whether the stored collection was read once in this storage session: until it was, a write would put this tab's few
// themes over every theme saved there, so changes stay in memory.
let storageRead = false;
// This tab's changes that are not saved yet (a failed write, or storage not read): a theme, or null for one removed.
// They are laid over every list read from storage until a write succeeds, so another tab's update does not drop them.
const pending = new Map<string, ThemeDefinition | null>();
// In-memory custom themes held across consecutive `storage: null` mounts (matching prefs.ts's `held` semantics).
let heldCustomThemes: ThemeDefinition[] = [];
const otherTabThemeListeners = new Set<(before: readonly ThemeDefinition[], after: readonly ThemeDefinition[]) => void>();

const NOT_READ =
  "The saved themes could not be read, so this change was not saved: it lasts until the page is closed.";
const NOT_SAVED =
  "The themes could not be saved (the browser's storage is full or not available): this change lasts until the page is closed.";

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

/** Whether two lists hold the same themes by id, compared as stored theme files (sameThemeFile), in any order. */
export function sameThemeLists(a: readonly ThemeDefinition[], b: readonly ThemeDefinition[]): boolean {
  if (a.length !== b.length) return false;
  const byId = new Map(b.map((t) => [t.id, t] as const));
  return a.every((t) => sameThemeFile(t, byId.get(t.id)));
}

/** Restores custom themes to a previous snapshot (used by Preferences Cancel rollback). No-ops without touching storage
 *  or subscribers when custom themes did not change locally. Puts back only what this tab changed since the snapshot,
 *  and of that only the themes the latest stored list still has as this tab left them: a theme another tab added,
 *  replaced or removed meanwhile keeps that tab's version. */
export function restoreCustomThemes(snapshot: readonly ThemeDefinition[]): void {
  const cached = useThemeRegistry.getState().customThemes;
  if (sameThemeLists(snapshot, cached)) return;
  const current = readLatestIfExternalChange(storage(), cached);
  const snapById = new Map(snapshot.map((t) => [t.id, t] as const));
  const cachedById = new Map(cached.map((t) => [t.id, t] as const));
  const merged = new Map(current.map((t) => [t.id, t] as const));
  for (const id of new Set([...snapById.keys(), ...cachedById.keys()])) {
    const before = snapById.get(id);
    const local = cachedById.get(id);
    if (sameThemeFile(before, local)) continue;
    if (!sameThemeFile(merged.get(id), local)) continue;
    if (before) merged.set(id, before);
    else merged.delete(id);
    pending.set(id, before ?? null);
  }
  const order = new Map(snapshot.map((t, i) => [t.id, i] as const));
  const next = [...merged.values()].sort(
    (a, b) => (order.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (order.get(b.id) ?? Number.MAX_SAFE_INTEGER),
  );
  commit(next);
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

/** `stored` with this tab's unsaved changes laid over it. */
function withPending(stored: ThemeDefinition[]): ThemeDefinition[] {
  if (pending.size === 0) return stored;
  const merged = new Map(stored.map((t) => [t.id, t] as const));
  for (const [id, theme] of pending) {
    if (theme) merged.set(id, theme);
    else merged.delete(id);
  }
  return [...merged.values()];
}

function loadCustomThemesFromStorage(s: PrefsStorage | null): ThemeDefinition[] {
  lastKnownRaw = null;
  storageRead = false;
  if (!s) return [];
  let raw: string | null = null;
  try {
    raw = s.getItem(THEMES_STORAGE_KEY);
  } catch {
    return [];
  }
  lastKnownRaw = raw;
  storageRead = true;
  return withPending(parseStoredCustomThemes(raw));
}

/** Re-reads storage only when its raw value differs from `lastKnownRaw` (an external tab wrote to it), or when it was
 *  not read yet in this session. When storage is unchanged or cannot be read, returns `cached` so in-memory themes are
 *  never silently dropped; a list read from storage keeps this tab's unsaved changes. */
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
  if (storageRead && raw === lastKnownRaw) return cached;
  storageRead = true;
  lastKnownRaw = raw;
  const external = withPending(parseStoredCustomThemes(raw));
  for (const fn of otherTabThemeListeners) fn(cached, external);
  return external;
}

/** Writes `themes` (or holds them, with no storage); returns why they were not saved, or null. */
function saveCustomThemesToStorage(themes: readonly ThemeDefinition[]): string | null {
  const s = storage();
  if (!s) {
    heldCustomThemes = [...themes];
    pending.clear();
    return null;
  }
  if (!storageRead) return NOT_READ;
  const serialized = JSON.stringify(themes.map(serializeThemeFile));
  try {
    s.setItem(THEMES_STORAGE_KEY, serialized);
  } catch {
    // Quota or privacy-mode storage errors: lastKnownRaw stays, and `pending` keeps the change over later reads.
    return NOT_SAVED;
  }
  lastKnownRaw = serialized;
  pending.clear();
  return null;
}

/** Makes `next` the custom themes and saves them, showing in the registry's `saveError` whether that worked. */
function commit(next: readonly ThemeDefinition[]): void {
  const saveError = saveCustomThemesToStorage(next);
  useThemeRegistry.setState({ customThemes: next, saveError });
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
  pending.clear();
  const currentStorage = storage();
  const hostThemes = (options.hostThemes ?? []).map((t) => ({ ...t, source: "host" as const }));
  const customThemes = currentStorage ? loadCustomThemesFromStorage(currentStorage) : [...heldCustomThemes];
  useThemeRegistry.setState({ hostThemes, customThemes, saveError: null });
  const unwatch = watchThemeStorage(currentStorage, () => {
    const s = storage();
    if (!s) return;
    const before = useThemeRegistry.getState().customThemes;
    const after = readLatestIfExternalChange(s, before);
    if (after !== before) useThemeRegistry.setState({ customThemes: after });
  });
  return () => {
    registryEpoch += 1;
    unwatch();
    activeStorage = prevStorage;
    storageConfigured = prevConfigured;
    pending.clear();
    // Never touch browser localStorage when unmounting a host session that supplied its own storage (null or custom):
    // the page's own storage is read afresh at its next use instead.
    let nextCustom: ThemeDefinition[];
    if (explicitStorage && !prevConfigured) {
      nextCustom = [];
      lastKnownRaw = null;
      storageRead = false;
    } else if (prevConfigured && prevStorage === null) {
      nextCustom = [...heldCustomThemes];
    } else {
      nextCustom = loadCustomThemesFromStorage(storage());
    }
    useThemeRegistry.setState({ hostThemes: prevHostThemes, customThemes: nextCustom, saveError: null });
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

/** Installs an imported custom theme and persists it. Re-reads persistent storage before mutating so concurrent tabs
 *  do not clobber each other's themes. An import never replaces another theme: an id a built-in or active host theme
 *  has becomes `<id>-custom` (then `-custom-2`, ...), and an id a different custom theme has gets `-2`, `-3`, ...
 *  (importers derive ids from names, so "Blue Sky" and "Blue + Sky" share one). Importing a theme identical to an
 *  installed one returns that one and changes nothing. */
export function installCustomTheme(theme: ThemeDefinition): ThemeDefinition {
  const { hostThemes, customThemes: cached } = useThemeRegistry.getState();
  const current = readLatestIfExternalChange(storage(), cached);
  const blocked = new Set<string>([...RESERVED_THEME_IDS, ...hostThemes.map((t) => t.id)]);
  const byId = new Map(current.map((t) => [t.id, t] as const));
  const base = theme.id;
  const stem = blocked.has(base) ? "-custom" : "";
  const withSuffix = (suffix: string) => `${base.slice(0, Math.max(1, 64 - suffix.length))}${suffix}`;
  for (let n = 1; ; n += 1) {
    const id = n === 1 ? (stem ? withSuffix(stem) : base) : withSuffix(`${stem}-${n}`);
    if (blocked.has(id)) continue;
    const normalized: ThemeDefinition = { ...theme, id, source: "custom" };
    const existing = byId.get(id);
    if (existing && sameThemeFile(existing, normalized)) return existing;
    if (existing) continue;
    pending.set(id, normalized);
    commit([...current, normalized]);
    return normalized;
  }
}

/** Removes a user-imported custom theme by id, re-reading persistent storage if another tab updated it.
 *  Built-in and host themes cannot be removed. */
export function removeCustomTheme(id: string): boolean {
  const cached = useThemeRegistry.getState().customThemes;
  const current = readLatestIfExternalChange(storage(), cached);
  const next = current.filter((t) => t.id !== id);
  const removed = next.length !== current.length || cached.some((t) => t.id === id);
  if (!removed) return false;
  pending.set(id, null);
  commit(next);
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
