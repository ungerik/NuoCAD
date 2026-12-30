// Preferences (ui-egui prefs.rs, its preference_settings! table, and solidcraft-web's settings storage): the settings
// the Preferences window edits, each with upstream's field name, default and page, kept in the browser between visits.
// Only the settings NuoCAD has behaviour for are here; their names and defaults are upstream's, so a later port adds
// rows without renaming any.
//
// Storage: one JSON object under one key, `{"preferences": {...}}` as upstream keeps them (lib.rs SolveApp::prefs,
// "preferences"). Reading is lenient (prefs.rs lenient): a field missing or of the wrong shape takes its default and
// the others are kept; fields and top-level keys this version does not know are kept and written back, so an older
// and a newer NuoCAD sharing a browser do not erase each other's settings. Only the settings the user chose are written
// (upstream writes every field): a setting left alone follows the defaults in force, which a host may give and later
// change (mountNuoCAD's `theme` and `preferences.defaults`). A change is written at once, and another tab
// of the app that writes the key is heard through the browser's `storage` event and taken up (solidcraft-web
// main.rs PrefsWriter, settings_written, upstream #8644).
//
// NuoCAD can be mounted into another app's page (docs/library.md), so it does not assume it owns the page's storage:
// the key is namespaced (`nuocad.prefs`), and the host may give its own storage and key, or none (settings then last
// for the page's life only), through mountNuoCAD's `preferences` option.
// Upstream read at solidcraft 578451de (ATTRIBUTION.md).

import { create } from "zustand";
import { PICK_MODES, type PickMode } from "../view/selectNames.js";
import { DEFAULT_NAVIGATION, type ViewerNavigation } from "./viewport/navigationDefaults.js";
import { isThemeId } from "./theme/importers.js";
import { DEFAULT_THEME_ID } from "./theme/palettes.js";

/** The key the app keeps the preferences under (prefs.rs STORAGE_KEY is `solidcraft.prefs`). */
export const STORAGE_KEY = "nuocad.prefs";

/** Where preferences are kept: the Web Storage shape, so `localStorage`, `sessionStorage` or a host's own object fits. */
export interface PrefsStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  /** Calls `listener` with the new text when something else (another tab) writes `key`; returns the unsubscribe. A
   *  storage without it is not watched. The browser's own storages are watched through the `storage` event. */
  subscribe?(key: string, listener: (value: string | null) => void): () => void;
}

/** Modifier keys held together (tool_modifiers.rs ModifierCombo; `ctrl` is Ctrl, or Cmd on macOS). */
export interface ModifierCombo {
  readonly shift: boolean;
  readonly ctrl: boolean;
  readonly alt: boolean;
}

export const CTRL_ALT: ModifierCombo = { shift: false, ctrl: true, alt: true };
/** The choices of "Hold to stop snapping" (tool_modifiers.rs SNAP_SUPPRESS_CHOICES). */
export const SNAP_SUPPRESS_CHOICES: readonly ModifierCombo[] = [CTRL_ALT, { shift: false, ctrl: true, alt: false }, { shift: false, ctrl: false, alt: true }, { shift: true, ctrl: false, alt: false }];

export type ThemePref = "dark" | "light" | "system";
/** Where the view goes when a sketch ends (prefs.rs SketchExitView). */
export type SketchExitView = "previous" | "keep" | "unless_rotated";
export type Rgb = readonly [number, number, number];

export interface Prefs extends ViewerNavigation {
  readonly theme: ThemePref;
  /** Active UI theme id (built-in, host-provided, or custom imported). Default `"nuocad"`. */
  readonly theme_id: string;
  /** Optional light-mode palette override when `theme === "system"` (`null` follows `theme_id`). */
  readonly theme_id_light: string | null;
  /** Optional dark-mode palette override when `theme === "system"` (`null` follows `theme_id`). */
  readonly theme_id_dark: string | null;
  readonly length_decimals: number;
  readonly angle_decimals: number;
  readonly sketch_tracking_guides: boolean;
  readonly sketch_tracking_points: boolean;
  readonly sketch_square_rectangles: boolean;
  readonly suppress_sketch_snap: ModifierCombo;
  readonly center_arc_follows_cursor: boolean;
  readonly sketch_mirror_auto_line: boolean;
  readonly first_dimension_scales: boolean;
  readonly first_dimension_scales_about_origin: boolean;
  readonly shortcut_again_ends_tool: boolean;
  readonly ribbon_click_ends_tool: boolean;
  readonly auto_project: boolean;
  readonly sketch_cursor_coordinates: boolean;
  readonly sketch_open_look_at: boolean;
  readonly escape_twice_finishes_sketch: boolean;
  readonly sketch_exit_view: SketchExitView;
  readonly select_other_hidden: boolean;
  /** What a click on the model picks (viewport/selectMode.ts), kept as last chosen. */
  readonly pick_mode: PickMode;
  /** A click on a face also shows the dimensions that made it (viewport/featureDims.ts). */
  readonly dimensions_on_face_click: boolean;
  readonly hide_constraint_glyphs_zoomed_out: boolean;
  readonly dimension_text_scale: number;
  readonly dimension_colour: Rgb | null;
  readonly extrude_view_isometric: boolean;
  readonly extrude_view_return: boolean;
  readonly nav_drag_keeps_mode: boolean;
  readonly browser_wheel_hint_dismissed: boolean;
  readonly sketch_keys_only: boolean;
  readonly frame_images_in_sketch: boolean;
  /** A new sketch starts with its Sketch Grid off: the choice made last in an open sketch (prefs/fields/unpaged.rs at
   *  b01cd951, upstream be9ecd4d0c, #28838). */
  readonly sketch_grid_hidden: boolean;
  /** File › Visible bodies only (prefs/fields/unpaged.rs, upstream #34582): ticked, Export STEP leaves hidden bodies out
   *  and Save as mesh starts with the shown ones. Kept as last ticked; set from the menu only. */
  readonly export_visible_only: boolean;
  /** Save as mesh (prefs/fields/unpaged.rs): the last format and quality, set from the dialog only. */
  readonly save_mesh_format: "stl" | "3mf" | "3mf-tagged";
  readonly save_mesh_quality: "standard" | "fine" | "finest";
  /** Save as mesh, NuoCAD's own: a chord tolerance in mm in place of the quality (null: the quality), ASCII rather than
   *  binary, the unit, which bodies, and one file per body (a zip). */
  readonly save_mesh_chord: number | null;
  readonly save_mesh_ascii: boolean;
  readonly save_mesh_units: "mm" | "cm" | "m" | "in" | "ft";
  readonly save_mesh_bodies: "selected" | "visible" | "all";
  readonly save_mesh_per_body: boolean;
  /** The desktop app checks GitHub Releases for a newer version by itself (NuoCAD's own, docs/plans/2026-12-20-
   *  electron-edition.md EL5); Help › Check for Updates works either way. */
  readonly check_for_updates: boolean;
  /** A copy of unsaved changes is kept in the browser and offered after a crash (src/ui/autosave.ts). */
  readonly keep_unsaved_in_browser: boolean;
}

/** The Preferences pages: upstream's, and NuoCAD's own Compute (its settings are src/ui/compute.ts's, not fields here).
 *  General holds only the desktop app's update setting so far, and only the desktop app shows it. */
export type PageId = "General" | "Appearance" | "Design" | "Sketch" | "Tools" | "Navigation" | "Shortcuts" | "Compute";

/** What a stored value must be to be taken (anything else falls back to the field's default). */
type Check<T> = (v: unknown) => v is T;

const bool: Check<boolean> = (v): v is boolean => typeof v === "boolean";
const oneOf =
  <T extends string>(...values: readonly T[]): Check<T> =>
  (v): v is T =>
    typeof v === "string" && (values as readonly string[]).includes(v);
const wholeIn =
  (lo: number, hi: number): Check<number> =>
  (v): v is number =>
    typeof v === "number" && Number.isInteger(v) && v >= lo && v <= hi;
const numberIn =
  (lo: number, hi: number): Check<number> =>
  (v): v is number =>
    typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi;
/** One of the "Hold to stop snapping" choices (the window offers no other, and a combo of no key would never stop it). */
const combo: Check<ModifierCombo> = (v): v is ModifierCombo => {
  const o = v as Record<string, unknown> | null;
  return typeof o === "object" && o !== null && !Array.isArray(o) && bool(o["shift"]) && bool(o["ctrl"]) && bool(o["alt"]) && SNAP_SUPPRESS_CHOICES.some((c) => c.shift === o["shift"] && c.ctrl === o["ctrl"] && c.alt === o["alt"]);
};
const rgbOrNull: Check<Rgb | null> = (v): v is Rgb | null => v === null || (Array.isArray(v) && v.length === 3 && v.every((c) => wholeIn(0, 255)(c)));

export type { BrowserScrollWheel, FreeOrbitKey } from "./viewport/navigationDefaults.js";
/** The Rounded Arcball's angle multiplier range (prefs/fields/navigation.rs arcball_sensitivity). */
export const ARCBALL_SENSITIVITY = { min: 0.25, max: 4 } as const;

/** How far a sketch dimension's text may be scaled (prefs.rs DIMENSION_TEXT_SCALE). */
export const DIMENSION_TEXT_SCALE = { min: 0.5, max: 2.5 } as const;

interface Field<T> {
  readonly default: T;
  /** The page whose Restore page defaults resets it; null: no page shows or resets it (upstream's unpaged fields). */
  readonly page: PageId | null;
  readonly check: Check<T>;
}

const themeIdOrNull: Check<string | null> = (v): v is string | null => v === null || isThemeId(v);

/** Every stored field, its default and page (prefs.rs preference_settings!; the defaults are upstream's). */
export const FIELDS: { readonly [K in keyof Prefs]: Field<Prefs[K]> } = {
  theme: { default: "dark", page: "Appearance", check: oneOf("dark", "light", "system") },
  theme_id: { default: DEFAULT_THEME_ID, page: "Appearance", check: isThemeId },
  theme_id_light: { default: null, page: "Appearance", check: themeIdOrNull },
  theme_id_dark: { default: null, page: "Appearance", check: themeIdOrNull },
  length_decimals: { default: 2, page: "Design", check: wholeIn(0, 6) },
  angle_decimals: { default: 1, page: "Design", check: wholeIn(0, 6) },
  sketch_tracking_guides: { default: true, page: "Sketch", check: bool },
  sketch_tracking_points: { default: true, page: "Sketch", check: bool },
  sketch_square_rectangles: { default: false, page: "Sketch", check: bool },
  suppress_sketch_snap: { default: CTRL_ALT, page: "Sketch", check: combo },
  center_arc_follows_cursor: { default: true, page: "Sketch", check: bool },
  sketch_mirror_auto_line: { default: true, page: "Sketch", check: bool },
  first_dimension_scales: { default: true, page: "Sketch", check: bool },
  first_dimension_scales_about_origin: { default: false, page: "Sketch", check: bool },
  shortcut_again_ends_tool: { default: true, page: "Sketch", check: bool },
  ribbon_click_ends_tool: { default: true, page: "Sketch", check: bool },
  auto_project: { default: true, page: "Sketch", check: bool },
  sketch_cursor_coordinates: { default: true, page: "Sketch", check: bool },
  sketch_open_look_at: { default: true, page: "Sketch", check: bool },
  // Off since upstream f44cc19ede (2026-12-13): Esc only cancels the tool, dialog or selection; Finish Sketch ends it.
  escape_twice_finishes_sketch: { default: false, page: "Sketch", check: bool },
  sketch_exit_view: { default: "keep", page: "Sketch", check: oneOf("previous", "keep", "unless_rotated") },
  select_other_hidden: { default: true, page: "Sketch", check: bool },
  // On the Sketch page, whose defaults take back its own choice of whole bodies and leave any other mode (resetPage).
  pick_mode: { default: "faces", page: null, check: oneOf(...PICK_MODES) },
  dimensions_on_face_click: { default: false, page: "Sketch", check: bool },
  hide_constraint_glyphs_zoomed_out: { default: true, page: "Sketch", check: bool },
  dimension_text_scale: { default: 1, page: "Sketch", check: numberIn(DIMENSION_TEXT_SCALE.min, DIMENSION_TEXT_SCALE.max) },
  dimension_colour: { default: null, page: "Sketch", check: rgbOrNull },
  extrude_view_isometric: { default: false, page: "Tools", check: bool },
  extrude_view_return: { default: false, page: "Tools", check: bool },
  // Navigation (prefs/fields/navigation.rs): upstream's defaults, the turntable orbit with no flip key.
  arcball_orbit: { default: DEFAULT_NAVIGATION.arcball_orbit, page: "Navigation", check: bool },
  arcball_sensitivity: { default: DEFAULT_NAVIGATION.arcball_sensitivity, page: "Navigation", check: numberIn(ARCBALL_SENSITIVITY.min, ARCBALL_SENSITIVITY.max) },
  free_orbit: { default: DEFAULT_NAVIGATION.free_orbit, page: "Navigation", check: bool },
  free_orbit_key: { default: DEFAULT_NAVIGATION.free_orbit_key, page: "Navigation", check: oneOf("none", "alt", "ctrl") },
  free_orbit_upright: { default: DEFAULT_NAVIGATION.free_orbit_upright, page: "Navigation", check: bool },
  nav_drag_keeps_mode: { default: true, page: "Navigation", check: bool },
  upright_orbit_unrolls: { default: DEFAULT_NAVIGATION.upright_orbit_unrolls, page: "Navigation", check: bool },
  // Wheel and trackpad (prefs.rs at b01cd951, upstream 0efc31d7 #16464): browser only upstream, as NuoCAD always is.
  // The notice's "Don't ask again" has no row, but Restore page defaults resets it, as upstream's page does.
  browser_scroll_wheel: { default: DEFAULT_NAVIGATION.browser_scroll_wheel, page: "Navigation", check: oneOf("automatic", "always_zoom", "always_pan") },
  browser_wheel_hint_dismissed: { default: false, page: "Navigation", check: bool },
  sketch_keys_only: { default: false, page: "Shortcuts", check: bool },
  // Insert Canvas's "Frame the image in the sketch" (prefs/fields/unpaged.rs at 0d753a90): kept for the next image, set
  // from the card only.
  frame_images_in_sketch: { default: false, page: null, check: bool },
  // The Sketch Grid choice made last (prefs/fields/unpaged.rs at b01cd951): set from the Sketch Palette's box and the
  // Display menu's Grid in a sketch; no page shows or resets it.
  sketch_grid_hidden: { default: false, page: null, check: bool },
  // Save as mesh (prefs/fields/unpaged.rs at 0d753a90): the last choices, set from the dialog only. NuoCAD offers STL
  // alone, but keeps upstream's field and values. The chord, ASCII, unit, bodies and per-body fields are NuoCAD's.
  export_visible_only: { default: false, page: null, check: bool },
  save_mesh_format: { default: "stl", page: null, check: oneOf("stl", "3mf", "3mf-tagged") },
  save_mesh_quality: { default: "standard", page: null, check: oneOf("standard", "fine", "finest") },
  save_mesh_chord: { default: null, page: null, check: (v): v is number | null => v === null || numberIn(0.001, 1000)(v) },
  save_mesh_ascii: { default: false, page: null, check: bool },
  save_mesh_units: { default: "mm", page: null, check: oneOf("mm", "cm", "m", "in", "ft") },
  save_mesh_bodies: { default: "visible", page: null, check: oneOf("selected", "visible", "all") },
  save_mesh_per_body: { default: false, page: null, check: bool },
  check_for_updates: { default: true, page: "General", check: bool },
  // On, where upstream's is off: upstream's other autosave (autosave_minutes, every five minutes) is on instead, which
  // NuoCAD does not have. It asks on leaving either way (upstream's keep_unsaved_also_asks, on by default there too).
  keep_unsaved_in_browser: { default: true, page: "General", check: bool },
};

const KEYS = Object.keys(FIELDS) as (keyof Prefs)[];

export const DEFAULT_PREFS: Prefs = Object.fromEntries(KEYS.map((k) => [k, FIELDS[k].default])) as unknown as Prefs;

/** The stored object as read: the preferences, the fields of them this version does not know, and the other top-level
 *  keys (kept so a newer version's settings survive this one writing). */
export interface Stored {
  readonly prefs: Prefs;
  /** The settings the user chose (stored, or set since): only these are written, the rest follow the defaults. */
  readonly chosen: ReadonlySet<keyof Prefs>;
  /** Known fields whose stored value this version does not accept (a newer NuoCAD's wider range or new option): written
   *  back as they were until the user chooses that setting here. */
  readonly kept: Readonly<Record<string, unknown>>;
  readonly unknownPrefs: Readonly<Record<string, unknown>>;
  readonly rest: Readonly<Record<string, unknown>>;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Stored beside a chosen `escape_twice_finishes_sketch` once it was read with double Esc off by default (prefs.rs
 *  `escape_twice_migrated`, upstream f44cc19ede). A stored `true` without it was saved under the old default: it is read
 *  once as not chosen, so it follows the new default (off), and turned on again it stays. */
const ESCAPE_TWICE_MIGRATED = "escape_twice_migrated";

/** Reads stored preferences leniently (prefs.rs lenient): each field missing or of the wrong shape takes its default
 *  (`defaults`: the table's, or those a host gave). */
export function parseStored(text: string | null, defaults: Prefs = DEFAULT_PREFS): Stored {
  let v: unknown = null;
  try {
    v = text ? JSON.parse(text) : null;
  } catch {
    v = null;
  }
  const top = isObject(v) ? v : {};
  const p = isObject(top["preferences"]) ? top["preferences"] : {};
  const chosen = new Set(KEYS.filter((k) => (FIELDS[k].check as Check<unknown>)(p[k])));
  const unmigrated = p["escape_twice_finishes_sketch"] === true && p[ESCAPE_TWICE_MIGRATED] !== true;
  if (unmigrated) chosen.delete("escape_twice_finishes_sketch");
  const prefs = Object.fromEntries(KEYS.map((k) => [k, chosen.has(k) ? p[k] : defaults[k]])) as unknown as Prefs;
  const known = (k: string) => Object.hasOwn(FIELDS, k);
  const kept = Object.fromEntries(Object.entries(p).filter(([k]) => known(k) && !chosen.has(k as keyof Prefs) && !(unmigrated && k === "escape_twice_finishes_sketch")));
  const unknownPrefs = Object.fromEntries(Object.entries(p).filter(([k]) => !known(k) && k !== ESCAPE_TWICE_MIGRATED));
  const rest = Object.fromEntries(Object.entries(top).filter(([k]) => k !== "preferences"));
  return { prefs, chosen, kept, unknownPrefs, rest };
}

/** The text stored for `s`: values kept from a newer version, the chosen known fields in table order, then the unknown
 *  ones as they were read. */
export function storedText(s: Stored): string {
  const kept = Object.fromEntries(Object.entries(s.kept).filter(([k]) => !s.chosen.has(k as keyof Prefs)));
  const migrated = s.chosen.has("escape_twice_finishes_sketch") ? { [ESCAPE_TWICE_MIGRATED]: true } : {};
  return JSON.stringify({ ...s.rest, preferences: { ...kept, ...Object.fromEntries(KEYS.filter((k) => s.chosen.has(k)).map((k) => [k, s.prefs[k]])), ...migrated, ...s.unknownPrefs } });
}

export const usePrefs = create<Stored>()(() => ({ prefs: DEFAULT_PREFS, chosen: new Set(), kept: {}, unknownPrefs: {}, rest: {} }));

/** The settings the user chose now (the Preferences window keeps them with its snapshot, for Cancel). */
export function chosenPrefs(): ReadonlySet<keyof Prefs> {
  return usePrefs.getState().chosen;
}

/** The preferences now. */
export function prefs(): Prefs {
  return usePrefs.getState().prefs;
}

/** The page's own storage, if the browser lets the page have it (a sandboxed frame or blocked cookies throw). */
function browserStorage(): PrefsStorage | null {
  try {
    return (globalThis as { localStorage?: Storage }).localStorage ?? null;
  } catch {
    return null;
  }
}

/** Where the preferences go, and under which key (null keeps them in memory only), and the defaults in force. */
let target: { storage: PrefsStorage | null; key: string; defaults: Prefs } = { storage: null, key: STORAGE_KEY, defaults: DEFAULT_PREFS };
/** The text this page last wrote or read (solidcraft-web PrefsWriter): the same text is not written again, and text
 *  another tab wrote is not written back. */
let written: string | null = null;
let unwatch: (() => void) | null = null;
/** The settings kept under keys of their own that are watched with the preferences, and what watches one more. */
const alsoWatched = new Map<string, (value: string | null) => void>();
let watchMore: ((key: string, heard: (value: string | null) => void) => void) | null = null;
/** configurePrefsStorage has run (a later one with no storage keeps what this page holds). */
let configured = false;
const reloaders = new Set<() => void>();
const otherTab = new Set<(before: Stored, after: Stored) => void>();

/** Takes up text another tab wrote under the key. A key taken away (the site's data cleared) leaves this tab's settings
 *  (settings_written). */
function heard(value: string | null): void {
  if (value === null || value === written) return;
  written = value;
  const before = usePrefs.getState();
  usePrefs.setState(parseStored(value, target.defaults));
  for (const l of otherTab) l(before, usePrefs.getState());
}

/** Runs `listener` after another tab's settings were taken up (the Preferences window moves its Cancel snapshot along,
 *  so Cancel does not undo them); returns the unsubscribe. */
export function onOtherTab(listener: (before: Stored, after: Stored) => void): () => void {
  otherTab.add(listener);
  return () => otherTab.delete(listener);
}

/** Calls `heard` with the new text when another tab writes `key`; returns what stops it. */
function watchStorage(storage: PrefsStorage, key: string, heard: (value: string | null) => void): () => void {
  if (storage.subscribe) {
    // A host's subscribe that throws leaves the storage unwatched, not the app unmounted; so does an unsubscribe that
    // throws, which would otherwise stop the rest of mountNuoCAD's unmount.
    let off: () => void;
    try {
      off = storage.subscribe(key, heard);
    } catch {
      return () => {};
    }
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
    const s = e as StorageEvent;
    // Another app's keys, or the same key in another storage, are not ours.
    if (s.key === key && s.storageArea === storage) heard(s.newValue);
  };
  w.addEventListener("storage", on);
  return () => w.removeEventListener!("storage", on);
}

export interface PrefsOptions {
  /** Where the preferences are kept: the page's `localStorage` when left out, a host's own storage, or `null` for
   *  none (they last as long as the page). */
  readonly storage?: PrefsStorage | null;
  /** The key they are kept under; default `nuocad.prefs`. Another app on the same origin keeps its own key. */
  readonly key?: string;
  /** Defaults in place of upstream's, for settings the user has not chosen (and what Restore page defaults goes back
   *  to). Values that fail a field's check are ignored. */
  readonly defaults?: Partial<Prefs>;
}

/** The table's defaults with a host's valid ones over them. */
export function withDefaults(over: Partial<Prefs> = {}): Prefs {
  return withValid(DEFAULT_PREFS, over);
}

/** Where preferences are read from and written to, and reads them from there (mountNuoCAD calls it; tests too). The
 *  other settings the app keeps in the browser (voice note bindings) follow through `onStorageChanged`. Returns what
 *  stops watching that storage for other tabs' writes (mountNuoCAD's unmount calls it); a later call stops it too. */
export function configurePrefsStorage(options: PrefsOptions = {}): () => void {
  unwatch?.();
  unwatch = null;
  const storage = options.storage === undefined ? browserStorage() : options.storage;
  const moved = !configured || storage !== target.storage || (options.key ?? STORAGE_KEY) !== target.key;
  // With no storage the settings last as long as the page: mounted again without one, it keeps those it holds.
  const held = configured && storage === null && target.storage === null ? storedText(usePrefs.getState()) : null;
  target = { storage, key: options.key ?? STORAGE_KEY, defaults: withDefaults(options.defaults) };
  configured = true;
  let text: string | null = held;
  try {
    if (storage) text = storage.getItem(target.key);
  } catch {
    text = null; // a storage that cannot be read starts from the defaults
  }
  written = text;
  usePrefs.setState(parseStored(text, target.defaults));
  const stops = storage ? [[target.key, heard] as const, ...alsoWatched].map(([key, l]) => watchStorage(storage, key, l)) : [];
  const stop = () => stops.splice(0).forEach((off) => off());
  watchMore = (key, l) => void (storage && stops.push(watchStorage(storage, key, l)));
  unwatch = stop;
  if (moved) for (const r of reloaders) r();
  return () => {
    if (unwatch !== stop) return; // configured again since: that watch is not this one's to stop
    stop();
    unwatch = null;
  };
}

/** The storage the app keeps its settings in (null: none), for settings kept under their own key (voice.ts). */
export function appStorage(): PrefsStorage | null {
  return target.storage;
}

/** Calls `heard` with the new text when another tab writes `key` in the app's storage, as long as the preferences are
 *  watched: from configurePrefsStorage until what it returned is called (the app unmounted). */
export function watchAppStorage(key: string, heard: (value: string | null) => void): void {
  alsoWatched.set(key, heard);
  if (unwatch) watchMore?.(key, heard);
}

/** Runs `reload` whenever configurePrefsStorage points the app at another storage or key; returns the unsubscribe. */
export function onStorageChanged(reload: () => void): () => void {
  reloaders.add(reload);
  return () => reloaders.delete(reload);
}

/** Writes the preferences now held, unless they are what was last written or read (a change is written at once). */
function persist(): void {
  const text = storedText(usePrefs.getState());
  if (text === written || !target.storage) return;
  try {
    target.storage.setItem(target.key, text);
    written = text;
  } catch {
    // Full or refused: the settings still apply to this page, and the next change tries again.
  }
}

/** Changes one preference (and stores it). */
export function setPref<K extends keyof Prefs>(key: K, value: Prefs[K]): void {
  setPrefs({ [key]: value } as Partial<Prefs>);
}

/** Changes several preferences at once (and stores them, as the user's choice). Values that fail their field's check
 *  are ignored. */
export function setPrefs(patch: Partial<Prefs>): void {
  const s = usePrefs.getState();
  const next = { ...s.prefs } as Record<string, unknown>;
  const chosen = new Set(s.chosen);
  for (const [k, v] of Object.entries(patch)) {
    const f = Object.hasOwn(FIELDS, k) ? (FIELDS[k as keyof Prefs] as Field<unknown>) : undefined;
    if (f && f.check(v)) next[k] = v, chosen.add(k as keyof Prefs);
  }
  usePrefs.setState({ prefs: next as unknown as Prefs, chosen });
  persist();
}

/** Puts back preferences as they were, with which of them the user had chosen then (the Preferences window's Cancel):
 *  a setting changed and cancelled follows the defaults again if it did before. */
export function restorePrefs(saved: Prefs, chosen: ReadonlySet<keyof Prefs>): void {
  usePrefs.setState({ prefs: withValid(usePrefs.getState().prefs, saved), chosen: new Set(chosen) });
  persist();
}

/** `base` with the valid fields of `over`. */
function withValid(base: Prefs, over: Partial<Prefs>): Prefs {
  const next = { ...base } as Record<string, unknown>;
  for (const [k, v] of Object.entries(over)) if (Object.hasOwn(FIELDS, k) && (FIELDS[k as keyof Prefs].check as Check<unknown>)(v)) next[k] = v;
  return next as unknown as Prefs;
}

/** Changes the default in force for one setting, which a setting the user has not chosen takes at once (mountNuoCAD's
 *  palette that follows a saved Light or Dark). Nothing is written: only the user's choices are. */
export function setDefault<K extends keyof Prefs>(key: K, value: Prefs[K]): void {
  if (target.defaults[key] === value || !(FIELDS[key].check as Check<unknown>)(value)) return;
  target = { ...target, defaults: { ...target.defaults, [key]: value } };
  const s = usePrefs.getState();
  if (!s.chosen.has(key)) usePrefs.setState({ prefs: { ...s.prefs, [key]: value } });
}

/** Restore page defaults (prefs.rs reset_preferences): every field of `page` back to the defaults in force, which it
 *  follows again (no longer the user's choice). */
export function resetPage(page: PageId): void {
  const s = usePrefs.getState();
  const keys = KEYS.filter((k) => FIELDS[k].page === page || (k === "pick_mode" && page === "Sketch" && s.prefs.pick_mode === "bodies"));
  const chosen = new Set(s.chosen);
  for (const k of keys) chosen.delete(k);
  // A newer version's value for them goes too: the page follows the defaults now.
  const kept = Object.fromEntries(Object.entries(s.kept).filter(([k]) => !keys.includes(k as keyof Prefs)));
  usePrefs.setState({ prefs: withValid(s.prefs, Object.fromEntries(keys.map((k) => [k, target.defaults[k]])) as Partial<Prefs>), chosen, kept });
  persist();
}

// --- What the preferences decide, for the places that read them -----------------------------------------------------

/** On macOS Ctrl is Cmd and Alt is Option (tool_modifiers.rs Platform). */
export function isMac(): boolean {
  const n = (globalThis as { navigator?: { platform?: string; userAgent?: string } }).navigator;
  return /Mac|iPhone|iPad/.test(n?.platform ?? n?.userAgent ?? "");
}

/** A combo as Preferences shows it (tool_modifiers.rs shown_label): "Ctrl/Cmd or Alt" for the default, else the keys
 *  joined by "+". */
export function comboLabel(c: ModifierCombo, mac = isMac()): string {
  const ctrl = mac ? "Cmd" : "Ctrl/Cmd", alt = mac ? "Option" : "Alt";
  if (c.ctrl && c.alt && !c.shift) return `${ctrl} or ${alt}`;
  const parts = [c.shift && "Shift", c.ctrl && ctrl, c.alt && alt].filter((p): p is string => Boolean(p));
  return parts.length ? parts.join("+") : "None";
}

/** A fixed text's key names as the platform's keyboard says them (ui-egui command_surfaces.rs platform key text, upstream
 *  #36430): on a Mac Cmd for Ctrl and Option for Alt, whole words only; elsewhere the text as it is. Never for a text
 *  that may hold a user's own name: "Alt" there is no key. */
export function keyNames(text: string, mac = isMac()): string {
  return mac ? text.replace(/\bCtrl(\/Cmd)?\b/g, "Cmd").replace(/\bAlt(\/Option)?\b/g, "Option") : text;
}

export const sameCombo = (a: ModifierCombo, b: ModifierCombo): boolean => a.shift === b.shift && a.ctrl === b.ctrl && a.alt === b.alt;

/** Whether the "Hold to stop snapping" keys are held (prefs.rs suppress_sketch_snap_held): with the default, Ctrl/Cmd
 *  or Alt each stops it; another choice needs its keys held (others may be held too). `ctrl` is Ctrl or Cmd. */
export function snapSuppressed(mods: { readonly ctrl: boolean; readonly alt: boolean; readonly shift?: boolean }, p: Prefs = prefs()): boolean {
  const c = p.suppress_sketch_snap;
  if (sameCombo(c, CTRL_ALT)) return mods.ctrl || mods.alt;
  if (!c.shift && !c.ctrl && !c.alt) return false;
  return (!c.shift || Boolean(mods.shift)) && (!c.ctrl || mods.ctrl) && (!c.alt || mods.alt);
}

/** A length's number with the Length decimals preference (prefs.rs length_number, mm). */
export function lengthNumber(mm: number, p: Prefs = prefs()): string {
  return mm.toFixed(p.length_decimals);
}

/** An angle in degrees with the Angle decimals preference (dim_view.rs label_marked, upstream #18253). */
export function angleText(degrees: number, p: Prefs = prefs()): string {
  return `${degrees.toFixed(Math.min(6, p.angle_decimals))}°`;
}
