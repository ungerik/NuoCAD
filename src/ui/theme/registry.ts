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
  themeSupportsAppearance,
} from "./palettes.js";
import type { ThemeAppearance, ThemeColors, ThemeDefinition } from "./types.js";

export const THEMES_STORAGE_KEY = "nuocad.themes";

interface ThemeRegistryState {
  readonly hostThemes: readonly ThemeDefinition[];
  /** The custom themes as last read from (or written to) storage: storage is their source of truth. */
  readonly customThemes: readonly ThemeDefinition[];
  /** Why the last import, delete or Cancel of custom themes was refused (storage could not be read or written, or the
   *  theme changed in another tab), or null once one succeeded. */
  readonly storageError: string | null;
}

export const useThemeRegistry = create<ThemeRegistryState>()(() => ({
  hostThemes: [],
  customThemes: [],
  storageError: null,
}));

let activeStorage: PrefsStorage | null = null;
let storageConfigured = false;
// Monotonic counter bumped on every configureThemes mount/unmount so in-flight async imports from a dead session abort.
let registryEpoch = 0;
// The raw JSON last read from or written to storage (undefined: none yet in this session). A read that finds other
// text took up another tab's write: the Preferences window hears of it (onOtherTabThemes).
let lastKnownRaw: string | null | undefined = undefined;
// In-memory custom themes held across consecutive `storage: null` mounts (matching prefs.ts's `held` semantics): with
// no storage, this list is the store.
let heldCustomThemes: ThemeDefinition[] = [];
/** This tab's recent changes to the stored list, kept for a short while. Storage has no transactions: two tabs can read
 *  the same list and each write its own change, and the later write drops the earlier one. When another tab's write
 *  arrives without a change this tab made within RECENT_CHANGE_MS, the change is applied to that list again and
 *  written back (reconcileOwnChanges), so both survive. */
type OwnChange = { readonly kind: "put" | "delete"; readonly theme: ThemeDefinition; readonly at: number };
let ownChanges: OwnChange[] = [];
/** How long this tab's own change outranks another tab's write that lacks it. Such a lost update takes two writes a few
 *  milliseconds apart; a person who sees the new theme in another tab and deletes it there takes longer than this, and
 *  that delete then stands. */
export const RECENT_CHANGE_MS = 1_000;
const otherTabThemeListeners = new Set<(before: readonly ThemeDefinition[], after: readonly ThemeDefinition[]) => void>();

const NOT_READ = "The saved themes could not be read, so nothing was changed. Try again in a moment.";
const NOT_SAVED =
  "The themes could not be saved (the browser's storage is full or not available), so nothing was changed.";
const CHANGED_ELSEWHERE =
  "This theme was changed in another tab, so it was not deleted. The gallery now shows that version.";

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

/** Reads the stored custom themes afresh (with no storage, the held list). A read that finds text other than the last
 *  known is published to the registry, and the Preferences window hears of it as another tab's change. Null when the
 *  storage cannot be read. */
function readStored(): ThemeDefinition[] | null {
  const s = storage();
  if (!s) return [...heldCustomThemes];
  let raw: string | null;
  try {
    raw = s.getItem(THEMES_STORAGE_KEY);
  } catch {
    return null;
  }
  const stored = parseStoredCustomThemes(raw);
  if (raw !== lastKnownRaw) {
    const before = useThemeRegistry.getState().customThemes;
    lastKnownRaw = raw;
    for (const fn of otherTabThemeListeners) fn(before, stored);
    useThemeRegistry.setState({ customThemes: stored });
  }
  return stored;
}

/** Writes `themes` (with no storage, holds them); false when the storage refused the write. */
function writeStored(themes: readonly ThemeDefinition[]): boolean {
  const s = storage();
  if (!s) {
    heldCustomThemes = [...themes];
    return true;
  }
  const serialized = JSON.stringify(themes.map(serializeThemeFile));
  try {
    s.setItem(THEMES_STORAGE_KEY, serialized);
  } catch {
    return false;
  }
  lastKnownRaw = serialized;
  return true;
}

/** Writes `next` and makes it the registry's custom themes; on a refused write nothing changes and the registry says
 *  why. Returns whether it was written. `changes` are this tab's edits in it, remembered for reconcileOwnChanges. */
function commit(next: readonly ThemeDefinition[], changes: readonly Omit<OwnChange, "at">[] = []): boolean {
  if (!writeStored(next)) {
    useThemeRegistry.setState({ storageError: NOT_SAVED });
    return false;
  }
  const at = Date.now();
  ownChanges = [...ownChanges.filter((c) => at - c.at < RECENT_CHANGE_MS), ...changes.map((c) => ({ ...c, at }))];
  useThemeRegistry.setState({ customThemes: next, storageError: null });
  return true;
}

/** After another tab's write (the storage watcher): puts this tab's recent changes back into the list it wrote, when
 *  that list lost them (a theme this tab added is missing, or one it deleted is back as it was), and writes the result.
 *  A change older than RECENT_CHANGE_MS is the other tab's to override. */
function reconcileOwnChanges(): void {
  const stored = readStored();
  const now = Date.now();
  ownChanges = ownChanges.filter((c) => now - c.at < RECENT_CHANGE_MS);
  if (!stored || ownChanges.length === 0) return;
  const merged = new Map(stored.map((t) => [t.id, t] as const));
  let lost = false;
  for (const c of ownChanges) {
    const there = merged.get(c.theme.id);
    if (c.kind === "put" && !there) {
      merged.set(c.theme.id, c.theme);
      lost = true;
    } else if (c.kind === "delete" && there && sameThemeFile(there, c.theme)) {
      merged.delete(c.theme.id);
      lost = true;
    }
  }
  if (lost && writeStored([...merged.values()])) useThemeRegistry.setState({ customThemes: [...merged.values()] });
}

/** The custom themes read afresh from storage, or null (the registry then says why) when they cannot be read. */
function readForChange(): ThemeDefinition[] | null {
  const stored = readStored();
  if (!stored) useThemeRegistry.setState({ storageError: NOT_READ });
  return stored;
}

/** Restores custom themes to a previous snapshot (used by Preferences Cancel rollback). No-ops without touching storage
 *  or subscribers when custom themes did not change locally. Puts back only what this tab changed since the snapshot,
 *  and of that only the themes the freshly read stored list still has as this tab left them: a theme another tab
 *  added, replaced or removed meanwhile keeps that tab's version. Refused (nothing changes) when storage cannot be read
 *  or written: then it returns false and the registry's `storageError` says why. True when it put the themes back or
 *  had nothing to put back. */
export function restoreCustomThemes(snapshot: readonly ThemeDefinition[]): boolean {
  const shown = useThemeRegistry.getState().customThemes;
  if (sameThemeLists(snapshot, shown)) return true;
  const current = readForChange();
  if (!current) return false;
  const snapById = new Map(snapshot.map((t) => [t.id, t] as const));
  const shownById = new Map(shown.map((t) => [t.id, t] as const));
  const merged = new Map(current.map((t) => [t.id, t] as const));
  const changes: Omit<OwnChange, "at">[] = [];
  for (const id of new Set([...snapById.keys(), ...shownById.keys()])) {
    const before = snapById.get(id);
    const local = shownById.get(id);
    if (sameThemeFile(before, local)) continue;
    if (!sameThemeFile(merged.get(id), local)) continue;
    if (before) merged.set(id, before), changes.push({ kind: "put", theme: before });
    else if (local) merged.delete(id), changes.push({ kind: "delete", theme: local });
  }
  if (changes.length === 0) return true;
  const order = new Map(snapshot.map((t, i) => [t.id, i] as const));
  const next = [...merged.values()].sort(
    (a, b) => (order.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (order.get(b.id) ?? Number.MAX_SAFE_INTEGER),
  );
  return commit(next, changes);
}

function watchThemeStorage(s: PrefsStorage | null, onUpdate: () => void): () => void {
  if (!s) return () => {};
  if (s.subscribe) {
    let off: () => void;
    try {
      off = s.subscribe(THEMES_STORAGE_KEY, () => onUpdate());
    } catch {
      return () => {};
    }
    // A host's unsubscribe that throws must not stop the rest of an unmount (configureThemes' cleanup, mount.tsx).
    return () => {
      try {
        off();
      } catch {
        // the host's subscription is the host's to clean up
      }
    };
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

/** The stored custom themes for a new session (empty, and the registry says why, when they cannot be read). */
function loadSession(): { customThemes: ThemeDefinition[]; storageError: string | null } {
  lastKnownRaw = undefined;
  const s = storage();
  if (!s) return { customThemes: [...heldCustomThemes], storageError: null };
  try {
    const raw = s.getItem(THEMES_STORAGE_KEY);
    lastKnownRaw = raw;
    return { customThemes: parseStoredCustomThemes(raw), storageError: null };
  } catch {
    return { customThemes: [], storageError: NOT_READ };
  }
}

/** Configures custom theme persistence and optional host themes (called from mountNuoCAD). */
export function configureThemes(options: {
  readonly storage?: PrefsStorage | null;
  readonly hostThemes?: readonly ThemeDefinition[];
}): () => void {
  registryEpoch += 1;
  ownChanges = [];
  const prevStorage = activeStorage;
  const prevConfigured = storageConfigured;
  const prevHostThemes = useThemeRegistry.getState().hostThemes;
  const explicitStorage = options.storage !== undefined;
  if (explicitStorage) {
    activeStorage = options.storage ?? null;
    storageConfigured = true;
  }
  const hostThemes = (options.hostThemes ?? []).map((t) => ({ ...t, source: "host" as const }));
  useThemeRegistry.setState({ hostThemes, ...loadSession() });
  // Another tab's write is taken up as read; a read that fails leaves the list shown as it is.
  const unwatch = watchThemeStorage(storage(), reconcileOwnChanges);
  return () => {
    registryEpoch += 1;
    ownChanges = [];
    unwatch();
    activeStorage = prevStorage;
    storageConfigured = prevConfigured;
    // Never touch browser localStorage when unmounting a host session that supplied its own storage (null or custom):
    // the page's own storage is read afresh at its next use instead.
    if (explicitStorage && !prevConfigured) {
      lastKnownRaw = undefined;
      useThemeRegistry.setState({ hostThemes: prevHostThemes, customThemes: [], storageError: null });
    } else {
      useThemeRegistry.setState({ hostThemes: prevHostThemes, ...loadSession(), storageError: null });
    }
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

/** Installs an imported custom theme into storage, computed from a fresh read of the stored list. An import never
 *  replaces another theme: an id a built-in or active host theme has becomes `<id>-custom` (then `-custom-2`, ...), and
 *  an id a different stored theme has gets `-2`, `-3`, ... (importers derive ids from names, so "Blue Sky" and
 *  "Blue + Sky" share one). Importing a theme identical to a stored one returns that one and writes nothing. A custom
 *  theme carries no CSS (only host themes may). Returns null, changing nothing, when storage cannot be read or
 *  written (the registry's `storageError` says why). */
export function installCustomTheme(theme: ThemeDefinition): ThemeDefinition | null {
  const current = readForChange();
  if (!current) return null;
  const { css: _css, ...withoutCss } = theme;
  const blocked = new Set<string>([...RESERVED_THEME_IDS, ...useThemeRegistry.getState().hostThemes.map((t) => t.id)]);
  const byId = new Map(current.map((t) => [t.id, t] as const));
  const base = theme.id;
  const stem = blocked.has(base) ? "-custom" : "";
  const withSuffix = (suffix: string) => `${base.slice(0, Math.max(1, 64 - suffix.length))}${suffix}`;
  for (let n = 1; ; n += 1) {
    const id = n === 1 ? (stem ? withSuffix(stem) : base) : withSuffix(`${stem}-${n}`);
    if (blocked.has(id)) continue;
    const normalized: ThemeDefinition = { ...withoutCss, id, source: "custom" };
    const existing = byId.get(id);
    if (existing && sameThemeFile(existing, normalized)) {
      useThemeRegistry.setState({ storageError: null });
      return existing;
    }
    if (existing) continue;
    return commit([...current, normalized], [{ kind: "put", theme: normalized }]) ? normalized : null;
  }
}

/** Deletes a user-imported custom theme from storage, computed from a fresh read. Deletes it only while the stored
 *  version is the one this tab shows: one another tab changed meanwhile is kept, and the gallery shows that version
 *  with the reason (`storageError`). Returns whether the theme is gone (true also when another tab deleted it); false
 *  when the delete was refused. Built-in and host themes cannot be removed. */
export function removeCustomTheme(id: string): boolean {
  const shown = useThemeRegistry.getState().customThemes.find((t) => t.id === id);
  const current = readForChange();
  if (!current) return false;
  const stored = current.find((t) => t.id === id);
  if (!stored) {
    useThemeRegistry.setState({ customThemes: current, storageError: null });
    return true;
  }
  if (!shown || !sameThemeFile(stored, shown)) {
    useThemeRegistry.setState({ customThemes: current, storageError: CHANGED_ELSEWHERE });
    return false;
  }
  return commit(
    current.filter((t) => t.id !== id),
    [{ kind: "delete", theme: stored }],
  );
}

/** The palette to show in `mode`: `theme_id` when it has that variant (or is unknown, which falls back to the
 *  default); otherwise the System palette of that appearance when one is set and has it; otherwise the default
 *  `nuocad`. Both Light/Dark choosers (selectAppearance) and the initial preferences of a mount use it, so a
 *  single-mode palette never keeps the UI in the other appearance. */
export function paletteForAppearance(
  p: { readonly theme_id: string; readonly theme_id_light: string | null; readonly theme_id_dark: string | null },
  mode: ThemeAppearance,
): string {
  const current = findTheme(p.theme_id);
  if (!current || themeSupportsAppearance(current, mode)) return p.theme_id;
  const slotId = mode === "light" ? p.theme_id_light : p.theme_id_dark;
  const slot = slotId ? findTheme(slotId) : null;
  return slot && themeSupportsAppearance(slot, mode) ? slot.id : DEFAULT_THEME_ID;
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
