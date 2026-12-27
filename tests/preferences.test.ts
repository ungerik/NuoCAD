// Preferences (src/ui/prefs.ts, src/ui/dialogs/prefsPages.ts, src/ui/viewTurns.ts): how they are kept, how the window
// changes them, and what each ported setting does, driven as a person would (tools, keys, dialogs) on the app's store
// over an in-process runtime. Oracle values are upstream's defaults and the tests of the ported commits.

import { beforeEach, describe, expect, it } from "vitest";
import {
  configurePrefsStorage,
  CTRL_ALT,
  DEFAULT_PREFS,
  keyNames,
  parseStored,
  prefs,
  setPref,
  setPrefs,
  snapSuppressed,
  STORAGE_KEY,
  usePrefs,
  type PrefsStorage,
} from "../src/ui/prefs.js";
import { applyPending, openPreferences, PAGES, pressPrefsButton, searchHits, searchKey, setSearch, usePrefsWindow, wholeTyped } from "../src/ui/dialogs/prefsPages.js";
import { useStore } from "../src/ui/store.js";
import { activeSketch, commitDimension, endTool, preselectionCall, projector, scaleParams, setDimensionText, startTool, toolClick, toolMove, useTool } from "../src/ui/sketch/tools.js";
import { trackPointer } from "../src/ui/sketch/TrackingOverlay.js";
import { EMPTY_TRACKING, useTracking } from "../src/ui/sketch/tracking.js";
import { dragSnapAt } from "../src/ui/sketch/drag.js";
import { pixelSize } from "../src/ui/viewport/view.js";
import { DEFAULT_VOICE, setVoiceSettings, useVoice } from "../src/ui/voice.js";
import { cachedSketchSpanPx, dimensionText, glyphsVisibleAtScale, layoutDimensions, MIN_GLYPH_PX_PER_MM, MIN_GLYPH_SPAN_PX, sketchSpanPx } from "../src/ui/sketch/annotate.js";
import { annotations, dimensionColour } from "../src/ui/sketch/SketchOverlay.js";
import { readoutText } from "../src/ui/sketch/readout.js";
import { endRunningCommand } from "../src/ui/shell/Toolbar.js";
import { createSketchOn, finishSketch, start } from "../src/ui/actions.js";
import { editFeature } from "../src/ui/shell/Browser.js";
import { camera, DEFAULT_CAMERA, type OrbitCamera } from "../src/ui/viewport/camera.js";
import { STANDARD_VIEWS } from "../src/ui/viewport/gestures.js";
import { facedSketch, sameOrientation, viewAfterSketch } from "../src/ui/viewTurns.js";
import { mutated, screenOf, sketchOnXY, standInKeys } from "./ui-support.js";

const NO_MODS = { ctrl: false, alt: false, shift: false };

/** A Web Storage stand-in: what was written, and a `subscribe` another tab's writes go through. */
function memoryStorage(initial: Record<string, string> = {}): PrefsStorage & { data: Map<string, string>; writes: number; other(key: string, value: string | null): void } {
  const data = new Map(Object.entries(initial));
  const listeners = new Map<string, (v: string | null) => void>();
  return {
    data,
    writes: 0,
    getItem: (k) => data.get(k) ?? null,
    setItem(k, v) {
      this.writes++;
      data.set(k, v);
    },
    subscribe(k, l) {
      listeners.set(k, l);
      return () => listeners.delete(k);
    },
    other(k, v) {
      if (v === null) data.delete(k);
      else data.set(k, v);
      listeners.get(k)?.(v);
    },
  };
}

beforeEach(() => {
  // A storage first, then none: none after none would keep the last test's settings (a remount keeps the page's).
  configurePrefsStorage({ storage: memoryStorage() });
  configurePrefsStorage({ storage: null });
  usePrefsWindow.setState({ open: false, page: 0, filter: "", cursor: 0, reveal: null, snapshot: null, chosen: new Set() });
});

describe("where preferences are kept", () => {
  // Value: protects=prefs.rs lenient and solidcraft-web's settings storage (PrefsWriter, settings_written, #8644) under
  // NuoCAD's own namespaced key: a field of the wrong shape falls back alone, unknown fields and keys survive a write,
  // a change is written at once and the same text not again, another tab's write is taken up (and its removal ignored),
  // a host's storage, key and defaults are used; fails_when=one bad field resets every setting, a newer version's
  // settings are erased, a change waits for a later save, or a host's key is ignored; why_new=Preferences are new;
  // seam=configurePrefsStorage, setPref, parseStored; no_claim=the browser's own `storage` event (happy-dom lane).
  it("reads leniently, keeps what it does not know, and writes a change at once", () => {
    const stored = JSON.stringify({ perspective: true, preferences: { length_decimals: "two", angle_decimals: 3, theme: "light", future_setting: [1, 2] } });
    const s = memoryStorage({ [STORAGE_KEY]: stored });
    configurePrefsStorage({ storage: s });
    expect(prefs().length_decimals).toBe(DEFAULT_PREFS.length_decimals);
    expect(prefs().angle_decimals).toBe(3);
    expect(prefs().theme).toBe("light");
    expect(s.writes).toBe(0);
    setPref("escape_twice_finishes_sketch", false);
    expect(s.writes).toBe(1);
    const back = JSON.parse(s.data.get(STORAGE_KEY)!);
    expect(back.perspective).toBe(true);
    expect(back.preferences.future_setting).toEqual([1, 2]);
    expect(back.preferences.escape_twice_finishes_sketch).toBe(false);
    expect(back.preferences.angle_decimals).toBe(3);
    setPref("escape_twice_finishes_sketch", false); // nothing changed: not written again
    expect(s.writes).toBe(1);
    setPrefs({ angle_decimals: 9 as never, length_decimals: 4 }); // out of range: ignored; the other lands
    expect([prefs().angle_decimals, prefs().length_decimals]).toEqual([3, 4]);
  });

  // Value: protects=upstream f44cc19ede (prefs.rs escape_twice_migrated): double Esc no longer finishes a sketch by
  // default, a `true` stored before that is read as off once (it was saved under the old default), and turned on again
  // it stays across a reload; a stored `false` stays; fails_when=the default is still on, an old `true` keeps finishing
  // sketches, or a `true` chosen after the change is turned off again on the next read; why_new=solidcraft port at
  // b01cd951; seam=configurePrefsStorage, setPref, the stored text.
  it("reads double Esc as off by default, and an old stored on as off once", () => {
    expect(DEFAULT_PREFS.escape_twice_finishes_sketch).toBe(false);
    const s = memoryStorage({ [STORAGE_KEY]: JSON.stringify({ preferences: { escape_twice_finishes_sketch: true, angle_decimals: 3 } }) });
    configurePrefsStorage({ storage: s });
    expect([prefs().escape_twice_finishes_sketch, prefs().angle_decimals]).toEqual([false, 3]);
    setPref("angle_decimals", 4); // the next write drops the old value: it follows the default now
    expect(JSON.parse(s.data.get(STORAGE_KEY)!).preferences).toEqual({ angle_decimals: 4 });
    setPref("escape_twice_finishes_sketch", true);
    expect(JSON.parse(s.data.get(STORAGE_KEY)!).preferences).toEqual({ angle_decimals: 4, escape_twice_finishes_sketch: true, escape_twice_migrated: true });
    configurePrefsStorage({ storage: memoryStorage({ [STORAGE_KEY]: s.data.get(STORAGE_KEY)! }) });
    expect(prefs().escape_twice_finishes_sketch).toBe(true); // chosen since: it stays on
    configurePrefsStorage({ storage: memoryStorage({ [STORAGE_KEY]: JSON.stringify({ preferences: { escape_twice_finishes_sketch: false } }) }) });
    expect(prefs().escape_twice_finishes_sketch).toBe(false);
    configurePrefsStorage({ storage: memoryStorage({ [STORAGE_KEY]: JSON.stringify({ preferences: { escape_twice_finishes_sketch: true } }) }), defaults: { escape_twice_finishes_sketch: true } });
    expect(prefs().escape_twice_finishes_sketch).toBe(true); // a host's default is the default in force
  });

  it("takes up another tab's settings, and a host's storage, key and defaults", () => {
    const s = memoryStorage();
    configurePrefsStorage({ storage: s, key: "host:nuocad", defaults: { theme: "light", length_decimals: 99 as never } });
    expect(prefs().theme).toBe("light"); // the host's default
    expect(prefs().length_decimals).toBe(2); // an invalid host default is ignored
    s.other("host:nuocad", JSON.stringify({ preferences: { sketch_keys_only: true } }));
    expect(prefs().sketch_keys_only).toBe(true);
    expect(prefs().theme).toBe("light");
    expect(s.writes).toBe(0); // another tab's settings are not written back
    s.other("host:nuocad", null); // the site's data cleared: this tab keeps its settings
    expect(prefs().sketch_keys_only).toBe(true);
    s.other("nuocad.prefs", JSON.stringify({ preferences: { sketch_keys_only: false } })); // another app's key
    expect(prefs().sketch_keys_only).toBe(true);
    const others = s.data.get("nuocad.prefs");
    setPref("angle_decimals", 2);
    expect(JSON.parse(s.data.get("host:nuocad")!).preferences.angle_decimals).toBe(2);
    expect(s.data.get("nuocad.prefs")).toBe(others); // the other app's key is left alone
  });

  // Value: protects=a host's defaults (mountNuoCAD's `theme`, `preferences.defaults`) applying to every setting the user
  // has not chosen, also after the user changed another one, Cancelled a change, or restored a page's defaults;
  // fails_when=the first change writes every setting, freezing the host's defaults of the day into the user's storage;
  // why_new=review finding (storedText wrote every field); seam=configurePrefsStorage, setPref, the window's buttons.
  it("writes only the settings the user chose, so a host's later defaults reach the rest", () => {
    const s = memoryStorage();
    configurePrefsStorage({ storage: s, defaults: { theme: "light", length_decimals: 3 } });
    setPref("hide_constraint_glyphs_zoomed_out", false);
    expect(JSON.parse(s.data.get(STORAGE_KEY)!).preferences).toEqual({ hide_constraint_glyphs_zoomed_out: false });
    setPref("angle_decimals", DEFAULT_PREFS.angle_decimals); // chosen, though it is the default: kept from now on
    expect(Object.keys(JSON.parse(s.data.get(STORAGE_KEY)!).preferences)).toEqual(["angle_decimals", "hide_constraint_glyphs_zoomed_out"]);
    configurePrefsStorage({ storage: s, defaults: { theme: "dark", length_decimals: 4, angle_decimals: 3 } }); // the host's next release
    expect([prefs().theme, prefs().length_decimals, prefs().angle_decimals, prefs().hide_constraint_glyphs_zoomed_out]).toEqual(["dark", 4, DEFAULT_PREFS.angle_decimals, false]);

    // Changed and Cancelled: it follows the defaults again. Restore page defaults: the page's settings do too.
    openPreferences("Design");
    setPref("length_decimals", 5);
    pressPrefsButton("cancel");
    expect(JSON.parse(s.data.get(STORAGE_KEY)!).preferences.length_decimals).toBeUndefined();
    openPreferences("Design");
    pressPrefsButton("defaults");
    pressPrefsButton("ok");
    expect(prefs().angle_decimals).toBe(3);
    expect(JSON.parse(s.data.get(STORAGE_KEY)!).preferences).toEqual({ hide_constraint_glyphs_zoomed_out: false });
  });

  // Value: protects=mountNuoCAD's unmount taking its storage watcher with it; fails_when=another tab's writes still reach
  // an app that is gone, or a host's listener registry keeps NuoCAD's callback; why_new=review finding (unmount left the
  // watcher); seam=configurePrefsStorage's returned stop.
  it("stops watching the storage when told to, and only its own watch", () => {
    const s = memoryStorage();
    const stopFirst = configurePrefsStorage({ storage: s });
    const stop = configurePrefsStorage({ storage: s });
    stopFirst(); // configured again since: the newer watch stays
    s.other(STORAGE_KEY, JSON.stringify({ preferences: { sketch_keys_only: true } }));
    expect(prefs().sketch_keys_only).toBe(true);
    stop();
    s.other(STORAGE_KEY, JSON.stringify({ preferences: { sketch_keys_only: false } }));
    expect(prefs().sketch_keys_only).toBe(true);
  });

  // Value: protects=the voice note bindings following the storage the host gave (voice.ts appStorage, onStorageChanged):
  // read from it when mountNuoCAD points the app there, and written to it, under their own key beside the preferences;
  // fails_when=voice.ts still reads or writes the page's localStorage, or does not reload when the storage changes, so
  // a host's storage (or storage: null) is bypassed for the bindings; why_new=coverage audit (no test drove voice.ts
  // through a configured storage); seam=none; no_claim=the Voice Notes panel's capture of a key.
  // Value: protects=a stored theme id that is not one (spaces, a number) is refused and falls back alone: theme_id to
  // the default palette, theme_id_light to none, while a valid theme_id_dark is kept; fails_when=the theme id checks
  // are dropped (an invalid id reaches findTheme and the select) or one bad field resets the others; why_new=coverage
  // gap: the theme id fields' checks were untested; seam=configurePrefsStorage.
  it("refuses a stored invalid theme id and keeps a valid one", () => {
    const stored = JSON.stringify({ preferences: { theme_id: "bad id", theme_id_light: 7, theme_id_dark: "ocean" } });
    configurePrefsStorage({ storage: memoryStorage({ [STORAGE_KEY]: stored }) });
    expect(prefs().theme_id).toBe(DEFAULT_PREFS.theme_id);
    expect(prefs().theme_id_light).toBeNull();
    expect(prefs().theme_id_dark).toBe("ocean");
  });

  it("keeps the voice note bindings in the same storage as the preferences", () => {
    const bound = { key: { code: "KeyJ", mode: "toggle" as const }, mouse: { button: null, mode: "hold" as const } };
    const s = memoryStorage({ "nuocad.voice": JSON.stringify(bound) });
    configurePrefsStorage({ storage: s });
    expect(useVoice.getState().settings).toEqual(bound);
    const next = { ...bound, key: { code: "KeyK", mode: "hold" as const } };
    setVoiceSettings(next);
    expect(JSON.parse(s.data.get("nuocad.voice")!)).toEqual(next);
    configurePrefsStorage({ storage: null }); // no storage: the bindings go back to the defaults, and nothing is read
    expect(useVoice.getState().settings).toEqual(DEFAULT_VOICE);
  });

  it("keeps them in memory with no storage, and survives a storage that throws", () => {
    configurePrefsStorage({ storage: null });
    setPref("angle_decimals", 4);
    expect(prefs().angle_decimals).toBe(4);
    const broken: PrefsStorage = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("full");
      },
    };
    configurePrefsStorage({ storage: broken });
    expect(prefs()).toEqual(DEFAULT_PREFS);
    setPref("angle_decimals", 4);
    expect(prefs().angle_decimals).toBe(4);
    expect(parseStored("{not json").prefs).toEqual(DEFAULT_PREFS);
  });
});

describe("the Preferences window", () => {
  // Value: protects=prefs.rs and its window's buttons: changes apply at once, Cancel puts back what the settings were
  // at opening or at the last Apply, Apply has work only after a change, OK keeps them, Restore page defaults resets
  // the page shown and no other; search lists matches page by page, Enter opens the one under the cursor with its row
  // outlined; fails_when=Cancel keeps a change, Apply does not move the snapshot, Defaults resets other pages, or a
  // search result opens the wrong page; why_new=Preferences are new; seam=openPreferences, pressPrefsButton, searchKey.
  it("applies at once, and Cancel, Apply, OK and Restore page defaults do what upstream's do", () => {
    openPreferences("Sketch");
    expect(PAGES[usePrefsWindow.getState().page]!.id).toBe("Sketch");
    expect(applyPending()).toBe(false);
    setPref("escape_twice_finishes_sketch", true);
    expect(prefs().escape_twice_finishes_sketch).toBe(true); // at once, before OK
    expect(applyPending()).toBe(true);
    pressPrefsButton("cancel");
    expect(prefs().escape_twice_finishes_sketch).toBe(false);
    expect(usePrefsWindow.getState().open).toBe(false);

    openPreferences("Sketch");
    setPref("escape_twice_finishes_sketch", true);
    pressPrefsButton("apply");
    expect(applyPending()).toBe(false);
    setPref("sketch_cursor_coordinates", false);
    pressPrefsButton("cancel"); // back to the Apply, not to the opening
    expect([prefs().escape_twice_finishes_sketch, prefs().sketch_cursor_coordinates]).toEqual([true, true]);

    setPref("angle_decimals", 3);
    openPreferences("Sketch");
    setPref("dimension_text_scale", 2);
    pressPrefsButton("defaults");
    expect(prefs().escape_twice_finishes_sketch).toBe(false);
    expect(prefs().dimension_text_scale).toBe(1);
    expect(prefs().angle_decimals).toBe(3); // the Design page's
    pressPrefsButton("ok");
    expect(prefs().escape_twice_finishes_sketch).toBe(false);
  });

  // Value: protects=the Shortcuts page's Voice notes button (which replaced the gear menu's Voice Notes… entry): it
  // closes Preferences keeping what was changed (as OK) and opens the Voice Notes panel; fails_when=the button cancels
  // the window (a change made before it is lost) or leaves the window open over the panel; why_new=coverage audit;
  // seam=none (the row's own run, as the button calls it); no_claim=the panel's contents.
  it("opens Voice Notes from the Shortcuts page, keeping the changes made", () => {
    useVoice.setState({ panel: false });
    openPreferences("Shortcuts");
    setPref("sketch_keys_only", true);
    const row = PAGES.find((p) => p.id === "Shortcuts")!.sections.flatMap((s) => s.rows).find((r) => r.kind === "action")!;
    expect(row.kind === "action" && row.button).toBe("Voice Notes…");
    if (row.kind === "action") row.run();
    expect(usePrefsWindow.getState().open).toBe(false);
    expect(prefs().sketch_keys_only).toBe(true);
    expect(useVoice.getState().panel).toBe(true);
  });

  it("searches every page and opens a result with its row outlined", () => {
    openPreferences("Appearance");
    expect(searchHits("decimals").map((h) => [PAGES[h.page]!.id, h.label])).toEqual([
      ["Design", "Length decimals"],
      ["Design", "Angle decimals"],
    ]);
    expect(searchHits("unless turned").map((h) => h.label)).toEqual(["When a sketch ends"]); // an option's label
    setSearch("decimals");
    expect(searchKey("ArrowDown")).toBe(true);
    expect(searchKey("Enter")).toBe(true);
    const w = usePrefsWindow.getState();
    expect([PAGES[w.page]!.id, w.filter, w.reveal?.label]).toEqual(["Design", "", "Angle decimals"]);
    expect(searchKey("Enter")).toBe(false); // no search: Enter is the window's
  });

  // Value: protects=a decimals field being typed into: cleared to type another number, it changes nothing until a
  // number is there; fails_when=Backspace sets 0 decimals at once (Number("") is 0); why_new=review finding;
  // seam=wholeTyped (the field's parse).
  it("reads a whole number field only once it holds a number", () => {
    expect([wholeTyped("", 0, 6), wholeTyped("  ", 0, 6), wholeTyped("-", 0, 6), wholeTyped("abc", 0, 6)]).toEqual([null, null, null, null]);
    expect([wholeTyped("4", 0, 6), wholeTyped("0", 0, 6), wholeTyped("9", 0, 6), wholeTyped("-2", 0, 6), wholeTyped("2.6", 0, 6)]).toEqual([4, 0, 6, 0, 3]);
  });

  // Value: protects=upstream's key texts on a Mac (command_surfaces.rs platform_key_text, #36430: "Alt+Left, Ctrl-click,
  // Altitude" reads "Option+Left, Cmd-click, Altitude"), and NuoCAD's double names read one key; fails_when=a Mac shows
  // Ctrl or Alt for a key its keyboard names otherwise, a word that only starts with one changes, or another platform's
  // text changes; why_new=solidcraft port at 0b976da3; seam=keyNames.
  it("names the keys as a Mac's keyboard does, and only there", () => {
    expect(keyNames("Alt+Left, Ctrl-click, Altitude", true)).toBe("Option+Left, Cmd-click, Altitude");
    expect(keyNames("Ctrl+Shift+S", true)).toBe("Cmd+Shift+S");
    expect([keyNames("Ctrl/Cmd or Alt: free", true), keyNames("Alt/Option", true)]).toEqual(["Cmd or Option: free", "Option"]);
    expect(keyNames("Alt+Left, Ctrl/Cmd-click", false)).toBe("Alt+Left, Ctrl/Cmd-click");
  });

  // Value: protects=upstream's rule that every setting has a tooltip (prefs.rs every_preferences_setting_has_a_tooltip,
  // #32503); fails_when=a setting is added without help, with an empty one or with its label repeated; why_new=
  // solidcraft port at 0b976da3; seam=PAGES (the window's own test reads the tooltips drawn).
  it("explains every setting", () => {
    const rows = PAGES.flatMap((p) => p.sections.flatMap((s) => s.rows)).flatMap((r) => (r.kind === "compute" ? [] : [r]));
    expect(rows.length).toBeGreaterThan(30);
    expect(rows.filter((r) => r.help.trim().length <= r.label.length).map((r) => r.label)).toEqual([]);
  });

  it("shows every field on a page, but for upstream's unpaged ones", () => {
    const keys = PAGES.flatMap((p) => p.sections.flatMap((s) => s.rows.flatMap((r) => ("setting" in r ? [r.setting] : []))));
    // frame_images_in_sketch is set from the Insert Canvas card only (prefs/fields/unpaged.rs).
    // The save_mesh_* fields are set from the Save as mesh dialog only (unpaged.rs save_mesh_format, save_mesh_quality).
    // sketch_grid_hidden is set from the Sketch Palette's Sketch Grid and the Display menu's Grid in a sketch (unpaged.rs).
    // browser_wheel_hint_dismissed is the smooth-wheel notice's "Don't ask again": on the Navigation page, so its Restore
    // page defaults asks again, but with no row (prefs.rs at b01cd951, upstream #16464).
    // export_visible_only is the File menu's Visible bodies only tick (unpaged.rs at 0b976da3, upstream #34582).
    // dimensions_on_face_click is the Selection mode menu's Show dimensions on click (unpaged.rs at 0b976da3).
    // check_for_updates is on the General page, which only the desktop app shows (src/electron/updates.ts, EL5).
    const unpaged = new Set(["frame_images_in_sketch", "sketch_grid_hidden", "browser_wheel_hint_dismissed", "export_visible_only", "dimensions_on_face_click", "check_for_updates"]);
    expect(new Set(keys)).toEqual(new Set(Object.keys(DEFAULT_PREFS).filter((k) => !unpaged.has(k) && !k.startsWith("save_mesh_"))));
  });
});

describe("snapping, guides, readout and decimals", () => {
  // Value: protects=prefs.rs suppress_sketch_snap_held (default Ctrl/Cmd or Alt, each alone; another choice needs its
  // keys), length_decimals and angle_decimals in the readout and the dimension texts (upstream 9c891e89e, #18253);
  // fails_when=Shift chosen still lets Ctrl stop snapping, or a label keeps two decimals after the preference changed;
  // why_new=Preferences are new; seam=snapSuppressed, readoutText, dimensionText.
  it("follow the preferences", () => {
    expect(snapSuppressed({ ctrl: true, alt: false })).toBe(true);
    expect(snapSuppressed({ ctrl: false, alt: true })).toBe(true);
    setPref("suppress_sketch_snap", { shift: true, ctrl: false, alt: false });
    expect(snapSuppressed({ ctrl: true, alt: true, shift: false })).toBe(false);
    expect(snapSuppressed({ ctrl: false, alt: false, shift: true })).toBe(true);
    setPref("suppress_sketch_snap", CTRL_ALT);
    expect(readoutText([10.04, -4.5])).toBe("10.04 mm, -4.50 mm");
    setPrefs({ length_decimals: 3, angle_decimals: 0 });
    expect(readoutText([10.04, -4.5])).toBe("10.040 mm, -4.500 mm");
    const sixty = { kind: "angle", a: "l1", b: "l2", value: Math.PI / 3 } as const;
    expect(dimensionText(sixty, false)).toBe("60°");
    setPref("angle_decimals", 3);
    expect(dimensionText(sixty, false)).toBe("60.000°");
    expect(dimensionText({ kind: "radius", curve: "c", value: 2.5 }, true)).toBe("(R2.500 mm)");
  });
});

describe("the snapping and guide preferences in a sketch", () => {
  // Value: protects=the places that stop snapping reading "Hold to stop snapping" (TrackingOverlay trackPointer and
  // drag.ts dragSnapAt through snapSuppressed: with Shift chosen, Ctrl no longer stops them and Shift does) and the
  // guide preferences (inference.rs track_and_show: "Center and midpoint guides" off shows none; "Guides from sketch
  // points too" off keeps a drawing tool from waking a free point); fails_when=either place still tests Ctrl/Alt
  // directly, or a guide preference is not read; why_new=coverage audit (snapSuppressed was tested alone, not where it
  // is used); seam=none (trackPointer and dragSnapAt as the viewport calls them); no_claim=the SVG of the guides.
  it("reach the guides and the drag's snap", async () => {
    await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.circle.center", params: { center: [0, 20], radius: 4 } }, "a circle");
    await mutated({ op: "sketch.edit", command: "sketch.point", params: { point: [-20, -20] } }, "a point");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[30, -10], [40, 0]], infer: false } }, "a line");
    const sk = activeSketch()!, p = projector(sk);
    const at = (q: readonly [number, number]) => p(q)!;
    const guides = (mods: typeof NO_MODS) => {
      useTracking.setState({ tracking: EMPTY_TRACKING, guides: [] });
      for (const q of [[0.2, 20.1], [25, 20.05]] as const) trackPointer(at(q).x, at(q).y, mods, false); // the centre, then along its horizontal
      return useTracking.getState().guides.length;
    };
    const ctrl = { ...NO_MODS, ctrl: true }, shift = { ...NO_MODS, shift: true };
    expect([guides(NO_MODS) > 0, guides(ctrl)]).toEqual([true, 0]);
    const free = sk.points.find((q) => q.pos[0] === -20 && q.pos[1] === -20)!;
    const px = pixelSize(camera.get());
    const grab = { entity: (sk.curves.find((c) => c.type === "line") as { start: string }).start, from: [30, -10] as [number, number], with: [] };
    const near: [number, number] = [-20 + 2 * px, -20];
    expect(dragSnapAt(grab, near, px, NO_MODS)?.target).toEqual({ kind: "point", id: free.id });
    expect(dragSnapAt(grab, near, px, ctrl)).toBeNull();

    setPref("suppress_sketch_snap", { shift: true, ctrl: false, alt: false });
    expect(guides(ctrl)).toBeGreaterThan(0); // Ctrl no longer stops them
    expect(guides(shift)).toBe(0);
    expect(dragSnapAt(grab, near, px, ctrl)?.target).toEqual({ kind: "point", id: free.id });
    expect(dragSnapAt(grab, near, px, shift)).toBeNull();
    setPref("suppress_sketch_snap", CTRL_ALT);

    setPref("sketch_tracking_guides", false);
    expect(guides(NO_MODS)).toBe(0);
    setPref("sketch_tracking_guides", true);

    // A drawing tool waiting for a point: the free point wakes a reference only with "Guides from sketch points too".
    startTool("sketch.line");
    const wakeFree = () => {
      useTracking.setState({ tracking: EMPTY_TRACKING, guides: [] });
      trackPointer(at(free.pos).x, at(free.pos).y, NO_MODS, false);
      return useTracking.getState().tracking.anchor;
    };
    expect(wakeFree()).toEqual({ kind: "point", id: free.id });
    setPref("sketch_tracking_points", false);
    expect(wakeFree()).toBeNull();
    endTool();
  });
});

describe("constraint glyphs and dimension text", () => {
  // Value: protects=upstream 8f67c7fb9 (#10518, glyphs stay while a large sketch fills the view; the preference off
  // keeps them at every zoom) and c1500382e (#14121, dimension text size scales the value's box, a custom colour
  // replaces the theme's for driving and driven dimensions); fails_when=a 500 mm sketch zoomed to fit loses its
  // glyphs, the preference off still hides them, or the box keeps its size; why_new=Preferences are new;
  // seam=glyphsVisibleAtScale, layoutDimensions, dimensionColour.
  it("follow upstream's rules and the preferences", async () => {
    const small = () => 40;
    expect(glyphsVisibleAtScale(MIN_GLYPH_PX_PER_MM, true, small)).toBe(true);
    expect(glyphsVisibleAtScale(0.5, true, small)).toBe(false);
    expect(glyphsVisibleAtScale(0.5, true, () => MIN_GLYPH_SPAN_PX - 1)).toBe(false);
    expect(glyphsVisibleAtScale(1.5, true, () => 500 * 1.5)).toBe(true);
    expect(glyphsVisibleAtScale(0.1, false, small)).toBe(true);

    await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [30, 0]], infer: false } }, "a line");
    await mutated({ op: "sketch.edit", command: "sketch.dimension", params: { entities: ["l1"], value: 30 } }, "its length");
    const sk = activeSketch()!;
    const project = (p: readonly [number, number]) => ({ x: p[0] * 4, y: -p[1] * 4 });
    const [one] = layoutDimensions(sk, project, 0.25);
    setPref("dimension_text_scale", 2);
    const [two] = layoutDimensions(sk, project, 0.25);
    expect(two!.half.h).toBeCloseTo(2 * one!.half.h, 9);
    expect(two!.half.w - 3).toBeCloseTo(2 * (one!.half.w - 3), 9);
    expect([dimensionColour(false), dimensionColour(true)]).toEqual(["var(--dimension)", "var(--text_dim)"]);
    setPref("dimension_colour", [0x12, 0x34, 0x56]);
    expect([dimensionColour(false), dimensionColour(true)]).toEqual(["rgb(18, 52, 86)", "rgb(18, 52, 86)"]);
  });

  // Value: protects=the hover path zoomed out: the span is measured once per sketch and view, not on every pointer move;
  // fails_when=each layout walks every curve again, or a changed view keeps a stale span; why_new=review finding
  // (sketchSpanPx on every render and pick); seam=cachedSketchSpanPx.
  it("measures a sketch's span again only when the sketch or the view changed", async () => {
    await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.circle.center", params: { center: [0, 0], radius: 10 } }, "a circle");
    const sk = activeSketch()!;
    let calls = 0;
    const at = (k: number) => (p: readonly [number, number]) => (calls++, { x: p[0] * k, y: -p[1] * k });
    const small = at(0.5);
    const span = cachedSketchSpanPx(sk, small);
    expect(span).toBeCloseTo(sketchSpanPx(sk, at(0.5)), 9);
    calls = 0;
    expect(cachedSketchSpanPx(sk, small)).toBe(span);
    expect(calls).toBe(4); // the four points that tell the view, and no curve
    expect(cachedSketchSpanPx(sk, at(1))).toBeCloseTo(2 * span, 9); // zoomed: measured again
  });

  it("lays the glyphs and dimensions out again only when the sketch, the view or a preference changed", async () => {
    await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [30, 0]], infer: false } }, "a line");
    await mutated({ op: "sketch.edit", command: "sketch.dimension", params: { entities: ["l1"], value: 30 } }, "its length");
    const sk = activeSketch()!;
    const first = annotations(sk);
    expect(annotations(sk)).toBe(first);
    camera.set({ ...camera.get(), distance: camera.get().distance / 2 });
    const zoomed = annotations(sk);
    expect(zoomed.dims[0]!.at).not.toEqual(first.dims[0]!.at);
    setPref("dimension_text_scale", 2);
    expect(annotations(sk).dims[0]!.half.h).toBeCloseTo(2 * zoomed.dims[0]!.half.h, 9);
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 10], [30, 10]], infer: false } }, "another");
    await mutated({ op: "sketch.edit", command: "sketch.dimension", params: { entities: ["l2"], value: 30 } }, "its length");
    expect(annotations(activeSketch()!).dims).toHaveLength(2);
  });
});

describe("ending tools and the sketch with keys", () => {
  // Value: protects=toolbar.rs end_running_command behind ribbon_click_ends_tool and shortcut_again_ends_tool (off:
  // the command starts again), the double Esc behind escape_twice_finishes_sketch (upstream 6f5894683, #12069: off, ten
  // quick presses keep even a blank sketch open), and keymap.rs command_for behind sketch_keys_only (6be5be7f0,
  // #7675: E in a sketch runs nothing, Measure's I still does); fails_when=a preference off still ends the tool or the
  // sketch, or a model key still runs in a sketch; why_new=Preferences are new; seam=the keydown listener with
  // stand-in events, endRunningCommand, commandForKey.
  it("follow the preferences", async () => {
    await sketchOnXY();
    const key = await standInKeys();
    const { commandForKey } = await import("../src/ui/keys.js"); // after standInKeys, which gives the module a window
    setPref("shortcut_again_ends_tool", false);
    key("l");
    key("l");
    expect(useStore.getState().tool).toBe("sketch.line"); // started again, not ended
    expect(endRunningCommand("sketch.line", "button")).toBe(true); // the button's own preference is still on
    setPref("ribbon_click_ends_tool", false);
    startTool("sketch.line");
    expect(endRunningCommand("sketch.line", "button")).toBe(false);

    endTool();
    setPref("escape_twice_finishes_sketch", false);
    const sketch = useStore.getState().snapshot!.state.activeSketch;
    let t = 200_000;
    for (let i = 0; i < 10; i++) key("Escape", { timeStamp: (t += 50) });
    await useStore.getState().settled();
    expect(useStore.getState().snapshot!.state.activeSketch).toBe(sketch);
    expect(useStore.getState().tool).toBeNull();
    setPref("escape_twice_finishes_sketch", true);
    key("Escape", { timeStamp: (t += 1000) });
    key("Escape", { timeStamp: (t += 50) });
    for (let i = 0; i < 50 && useStore.getState().snapshot!.state.activeSketch !== null; i++) await new Promise((r) => setTimeout(r, 2));
    expect(useStore.getState().snapshot!.state.activeSketch).toBeNull(); // on: a quick pair takes the blank sketch away

    expect(commandForKey("e", true, false)?.id).toBe("solid.extrude"); // off: E in a sketch runs Extrude
    expect(commandForKey("e", true, true)).toBeUndefined();
    expect(commandForKey("i", true, true)?.id).toBe("inspect.measure");
    expect(commandForKey("l", true, true)?.id).toBe("sketch.line");
    expect(commandForKey("l", false, true)).toBeUndefined();
    expect(commandForKey("l", false, false)?.id).toBe("sketch.line");
  });
});

describe("the first dimension, the centre-point arc and Mirror", () => {
  // Value: protects=upstream 3bcd93e2c (#4109): with "The first dimension scales the drawing" off, the Dimension tool
  // sends scale_sketch false and the first dimension sizes only what it measures; "Scale about the sketch origin" adds
  // scale_about_origin; the centre-point arc runs counter-clockwise with its preference off; Mirror's preselected
  // construction line is not taken with its preference off; fails_when=the drawing scales anyway, the arc follows the
  // cursor, or Mirror applies at once; why_new=Preferences are new; seam=the Dimension tool (toolClick, commitDimension),
  // toolMove, preselectionCall.
  it("follow the preferences", async () => {
    expect(scaleParams()).toEqual({ scale_sketch: true });
    setPref("first_dimension_scales_about_origin", true);
    expect(scaleParams()).toEqual({ scale_sketch: true, scale_about_origin: true });
    setPref("first_dimension_scales", false);
    expect(scaleParams()).toEqual({ scale_sketch: false });

    const rt = await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [20, 0]], infer: false } }, "a line");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 5], [10, 5]], infer: false } }, "another");
    startTool("sketch.dimension");
    const on = screenOf([10, 0]);
    await toolClick(on.x, on.y, false);
    for (let i = 0; i < 50 && !useTool.getState().dim; i++) await new Promise((r) => setTimeout(r, 2));
    setDimensionText("40");
    await commitDimension();
    await useStore.getState().settled();
    expect(rt.ops.foldedSteps().at(-1)!.params).toMatchObject({ entities: ["l1"], value: 40, scale_sketch: false });
    const l2 = activeSketch()!.curves.find((c) => c.id === "l2") as { start: string; end: string };
    const at = (id: string) => activeSketch()!.points.find((p) => p.id === id)!.pos;
    expect(Math.hypot(at(l2.end)[0] - at(l2.start)[0], at(l2.end)[1] - at(l2.start)[1])).toBeCloseTo(10, 6); // not scaled

    setPref("center_arc_follows_cursor", false);
    startTool("sketch.arc.center_point");
    for (const q of [[0, 30], [10, 30]] as const) {
      const s = screenOf(q);
      toolMove(s.x, s.y, NO_MODS);
      await toolClick(s.x, s.y, false, NO_MODS);
    }
    for (const q of [[7, 23], [0, 20]] as const) {
      const s = screenOf(q);
      toolMove(s.x, s.y, NO_MODS); // clockwise round the centre
    }
    expect(useTool.getState().arcTurn).toBe(0);

    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[-5, -10], [-5, 10]], infer: false, construction: true } }, "a construction line");
    const sk = activeSketch()!;
    const cl = sk.curves.at(-1)!.id;
    const sel = [{ kind: "skcurve", id: "l1" }, { kind: "skcurve", id: cl }];
    setPref("sketch_mirror_auto_line", true);
    expect(preselectionCall("sketch.mirror", sel)).toMatchObject({ command: "sketch.mirror", params: { line: cl } });
    setPref("sketch_mirror_auto_line", false);
    expect(preselectionCall("sketch.mirror", sel)).toBeNull();
  });
});

describe("Shift draws a square rectangle", () => {
  // Value: protects=upstream 502f725f9 (#18114, #18146): with "Shift makes a rectangle a square" on, Shift holds a 2-Point
  // or Center Rectangle's corner to the larger of its two distances and adds an Equal on two sides; off (the default),
  // Shift prefers a line's midpoint as before and no Equal is added; fails_when=the square is not square, the Equal is
  // missing, or the default changes; why_new=Preferences are new; seam=toolMove, toolClick with Shift.
  it("squares the corner and adds an Equal only with the preference on", async () => {
    for (const [on, cmd] of [[true, "sketch.rectangle.two_point"], [true, "sketch.rectangle.center"], [false, "sketch.rectangle.two_point"]] as const) {
      configurePrefsStorage({ storage: null });
      setPref("sketch_square_rectangles", on);
      const rt = await sketchOnXY();
      startTool(cmd);
      const a = screenOf([2, 3]);
      toolMove(a.x, a.y, NO_MODS);
      await toolClick(a.x, a.y, false, NO_MODS);
      const b = screenOf([14.3, 9.1]);
      const shift = { ...NO_MODS, shift: true };
      toolMove(b.x, b.y, shift);
      const hover = useTool.getState().hover!.pos;
      // The larger of the two distances (12.3 mm across, after the grid's snap) both ways: a square.
      if (on) expect(hover[0] - 2).toBeCloseTo(hover[1] - 3, 9), expect(hover[0] - 2).toBeGreaterThan(12);
      await toolClick(b.x, b.y, false, shift);
      await useStore.getState().settled();
      const steps = rt.ops.foldedSteps();
      const equal = steps.find((s) => s.command === "sketch.constraint.equal");
      expect(Boolean(equal), `${cmd} ${on}`).toBe(on);
      const sk = activeSketch()!;
      const lines = sk.curves.filter((c) => c.type === "line") as { start: string; end: string }[];
      const len = (l: { start: string; end: string }) => {
        const p = sk.points.find((q) => q.id === l.start)!.pos, q = sk.points.find((r) => r.id === l.end)!.pos;
        return Math.hypot(q[0] - p[0], q[1] - p[1]);
      };
      if (on) expect(len(lines[0]!)).toBeCloseTo(len(lines[1]!), 6);
      else expect(len(lines[0]!)).not.toBeCloseTo(len(lines[1]!), 1);
    }
  });
});

describe("the view around a sketch and around Extrude", () => {
  // Value: protects=upstream 94b399e98 (#9188: with "Turn to face a sketch when it opens" off the view stays),
  // 436ee9509 (#7038: "When a sketch ends" Keep, Return to the view before, and Unless turned, which goes back only
  // when the sketch view was panned or zoomed, not turned), f0d47e1d2 (#9176: Extrude opening turns the view to
  // isometric, closing goes back when asked) and 8ac4c0360 (#10571: back to the view Extrude was clicked in from an
  // open sketch); fails_when=the view turns with the preference off, the end of a sketch ignores the choice, a turned
  // sketch view is undone by Unless turned, or Extrude leaves the view isometric when asked to go back;
  // why_new=Preferences are new; seam=createSketchOn, finishSketch, start("solid.extrude"), viewAfterSketch.
  const front: OrbitCamera = { ...DEFAULT_CAMERA, yaw: 0.3, pitch: 0.2, distance: 80 };
  it("decides where the view goes when a sketch ends", () => {
    const facing: OrbitCamera = { ...front, yaw: 0, pitch: Math.PI / 2 - 1e-4 };
    const panned: OrbitCamera = { ...facing, target: [5, 5, 0], distance: 40, perspective: true };
    expect(viewAfterSketch("keep", front, facing, panned)).toBeNull();
    expect(viewAfterSketch("previous", front, facing, panned)).toEqual({ ...front, perspective: true });
    expect(viewAfterSketch("unless_rotated", front, facing, panned)).toEqual({ ...front, perspective: true });
    expect(viewAfterSketch("unless_rotated", front, facing, { ...facing, yaw: 0.2 })).toBeNull();
    expect(sameOrientation(facing, { ...facing, pitch: facing.pitch - 0.001 })).toBe(true);
  });

  it("follows the preferences when a sketch opens and ends, and when Extrude opens and closes", async () => {
    const { connected } = await import("./ui-support.js");
    await connected();
    camera.set(front);
    setPref("sketch_open_look_at", false);
    await createSketchOn("XY");
    expect(useStore.getState().lookAtSketch).toBe(0);
    expect(camera.goal()).toEqual(front);
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [20, 10] } }, "a rectangle");
    camera.set({ ...front, yaw: 1 });
    setPref("sketch_exit_view", "previous");
    await finishSketch();
    expect(camera.goal()).toEqual(front);

    // Turned to face it (the Viewport's look-at stands in here), panned, then Unless turned goes back.
    setPref("sketch_open_look_at", true);
    setPref("sketch_exit_view", "unless_rotated");
    camera.set(front);
    await createSketchOn("XZ");
    expect(useStore.getState().lookAtSketch).toBe(1);
    const sketch = useStore.getState().snapshot!.state.activeSketch!;
    const facing = { ...front, yaw: 0, pitch: 0 };
    camera.set(facing);
    facedSketch(sketch, camera.goal());
    camera.set({ ...facing, distance: 30 });
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [20, 10] } }, "a rectangle");
    setPrefs({ extrude_view_isometric: true, extrude_view_return: true });
    // Extrude from the open sketch: the sketch's end goes back to `front`; Extrude turns to isometric and, closed,
    // goes back to the view it was clicked in.
    await start("solid.extrude");
    expect(useStore.getState().dialog?.kind).toBe("extrude");
    const iso = STANDARD_VIEWS[6]!;
    expect([camera.goal().yaw, camera.goal().pitch]).toEqual([iso.yaw, iso.pitch]);
    useStore.getState().openDialog(null);
    expect(camera.goal()).toEqual({ ...facing, distance: 30 });
  });

  // Value: protects=upstream edit_sketch_in calling look_at_opened_sketch: Edit Sketch turns to the sketch and its end
  // follows "When a sketch ends", as a new sketch's does; fails_when=only Create Sketch saves the view, so an edited
  // sketch never turns or goes back; why_new=review finding; seam=editFeature, finishSketch.
  it("turns to a sketch opened with Edit Sketch, and back when it ends", async () => {
    const { connected } = await import("./ui-support.js");
    await connected();
    setPref("sketch_open_look_at", false);
    await createSketchOn("XY");
    const sketch = useStore.getState().snapshot!.state.activeSketch!;
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [20, 10] } }, "a rectangle");
    await finishSketch();
    setPrefs({ sketch_open_look_at: true, sketch_exit_view: "previous" });
    camera.set(front);
    const looks = useStore.getState().lookAtSketch;
    await editFeature(sketch);
    expect(useStore.getState().snapshot!.state.activeSketch).toBe(sketch);
    expect(useStore.getState().lookAtSketch).toBe(looks + 1);
    const facing = { ...front, yaw: 0, pitch: Math.PI / 2 - 1e-4 };
    camera.set(facing);
    facedSketch(sketch, camera.goal());
    camera.set({ ...facing, yaw: 1 });
    await finishSketch();
    expect(camera.goal()).toEqual(front);
  });
});

describe("the theme preference", () => {
  // Value: protects=the Appearance page's Theme (prefs.rs theme, dark by default): it is a preference like the others,
  // System among its choices; fails_when=the default changes or System is refused; why_new=Preferences are new;
  // seam=setPref, usePrefs.
  it("is dark by default and takes System", () => {
    expect(prefs().theme).toBe("dark");
    setPref("theme", "system");
    expect(usePrefs.getState().prefs.theme).toBe("system");
  });
});

describe("what the pre-landing review found", () => {
  // Value: protects=the review fixes in prefs.ts and prefsPages.ts: a "Hold to stop snapping" combo outside its four
  // choices falls back to the default; a value a newer NuoCAD stored that this one refuses survives this one's writes
  // until the user chooses that setting or restores its page; mounting again without storage keeps the page's settings;
  // a host subscribe that throws does not break configuring; Cancel keeps another tab's change taken up meanwhile;
  // fails_when=any of these regress (the snap can never be stopped, a newer setting is erased, a remount resets the
  // settings, a mount throws, Cancel undoes the other tab); why_new=review findings p1/red-team#2,#3,
  // p1/outside-voice#2,#3,#4; seam=none; no_claim=the browser's storage event (happy-dom lane covers it).
  it("keeps the snap combo to its choices and a newer version's values", () => {
    const none = JSON.stringify({ preferences: { suppress_sketch_snap: { shift: false, ctrl: false, alt: false }, length_decimals: 8, theme: "high_contrast" } });
    const s = memoryStorage({ [STORAGE_KEY]: none });
    configurePrefsStorage({ storage: s });
    expect(prefs().suppress_sketch_snap).toEqual(CTRL_ALT);
    expect([prefs().length_decimals, prefs().theme]).toEqual([2, "dark"]);
    setPref("sketch_keys_only", true);
    const written = () => JSON.parse(s.data.get(STORAGE_KEY)!).preferences;
    expect(written()).toMatchObject({ length_decimals: 8, theme: "high_contrast", sketch_keys_only: true });
    setPref("length_decimals", 3);
    expect(written().length_decimals).toBe(3);
    openPreferences("Appearance");
    pressPrefsButton("defaults");
    pressPrefsButton("ok");
    expect(written()).not.toHaveProperty("theme");
  });

  it("keeps the page's settings over a remount without storage, and survives a subscribe that throws", () => {
    configurePrefsStorage({ storage: null });
    setPref("angle_decimals", 4);
    configurePrefsStorage({ storage: null, defaults: { length_decimals: 3 } });
    expect([prefs().angle_decimals, prefs().length_decimals]).toEqual([4, 3]);
    const throwing: PrefsStorage = {
      getItem: () => null,
      setItem: () => undefined,
      subscribe: () => {
        throw new Error("no listeners here");
      },
    };
    expect(() => configurePrefsStorage({ storage: throwing })).not.toThrow();
    setPref("angle_decimals", 2);
    expect(prefs().angle_decimals).toBe(2);
  });

  it("keeps another tab's change when the window is cancelled", () => {
    const s = memoryStorage();
    configurePrefsStorage({ storage: s });
    openPreferences("Sketch");
    setPref("escape_twice_finishes_sketch", true); // changed here, in the window
    const mine = JSON.parse(s.data.get(STORAGE_KEY)!);
    s.other(STORAGE_KEY, JSON.stringify({ ...mine, preferences: { ...mine.preferences, angle_decimals: 5 } })); // another tab
    expect(prefs().angle_decimals).toBe(5);
    pressPrefsButton("cancel");
    expect(prefs().escape_twice_finishes_sketch).toBe(false); // this window's change goes
    expect(prefs().angle_decimals).toBe(5); // the other tab's stays
    expect(JSON.parse(s.data.get(STORAGE_KEY)!).preferences).toEqual({ angle_decimals: 5 });
  });
});
