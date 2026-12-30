// The Preferences window's pages and its state (ui-egui prefs.rs PAGES and the pages in prefs/*.rs; the window's
// behaviour as prefs.rs and its window describe it: changes apply at once, Cancel puts back what the settings were when
// the window opened or at the last Apply, Apply keeps the window open, Restore page defaults resets the page shown, and
// a search shows every page's matching settings). Only the settings src/ui/prefs.ts holds are on the pages; pages and
// sections keep upstream's names and order, so a later port adds rows where upstream has them. The window draws in
// NuoCAD's own dialog style (Preferences.tsx): upstream's window design is under its brand licence (LICENSE-BRAND).
// Upstream read at solidcraft 578451de (ATTRIBUTION.md).

import { create } from "zustand";
import { useRecovery } from "../autosave";
import { computeSettings, resetComputeSettings, restoreComputeSettings, type ComputeSettings } from "../compute";
import { desktop } from "../desktop";
import { sameThemeFile } from "../theme/importers";
import { onOtherTabThemes, restoreCustomThemes, sameThemeLists, snapshotCustomThemes } from "../theme/registry";
import type { ThemeDefinition } from "../theme/types";
import { useVoice } from "../voice";
import { ARCBALL_SENSITIVITY, chosenPrefs, comboLabel, DEFAULT_PREFS, DIMENSION_TEXT_SCALE, onOtherTab, prefs, resetPage, restorePrefs, sameCombo, SNAP_SUPPRESS_CHOICES, type ModifierCombo, type PageId, type Prefs } from "../prefs";

type BoolKey = { [K in keyof Prefs]: Prefs[K] extends boolean ? K : never }[keyof Prefs];

/** One setting on a page. `help` is the hover text, which every setting has (upstream #32503); `enabledBy` a setting that must be on for this one to apply, `available` whether it can apply in this app at all. */
export type Row =
  | { readonly kind: "check"; readonly setting: BoolKey; readonly label: string; readonly help: string; readonly enabledBy?: BoolKey; readonly available?: () => boolean }
  | { readonly kind: "whole"; readonly setting: "length_decimals" | "angle_decimals"; readonly label: string; readonly help: string; readonly min: number; readonly max: number; readonly sample: (p: Prefs) => string }
  | { readonly kind: "choice"; readonly setting: "theme" | "sketch_exit_view" | "pick_mode" | "free_orbit_key" | "browser_scroll_wheel"; readonly label: string; readonly help: string; readonly options: readonly { readonly value: string; readonly label: string; readonly sub?: string }[] }
  /** A setting that is on or off, shown as two segments (prefs/navigation.rs Turntable | Free). */
  | { readonly kind: "toggle"; readonly setting: BoolKey; readonly label: string; readonly help: string; readonly off: string; readonly on: string }
  | { readonly kind: "combo"; readonly setting: "suppress_sketch_snap"; readonly label: string; readonly help: string; readonly options: readonly ModifierCombo[] }
  | { readonly kind: "scale"; readonly setting: "dimension_text_scale" | "arcball_sensitivity"; readonly label: string; readonly help: string; readonly min: number; readonly max: number; readonly step: number; readonly enabledBy?: BoolKey; readonly format?: (v: number) => string }
  | { readonly kind: "colour"; readonly setting: "dimension_colour"; readonly label: string; readonly help: string }
  | { readonly kind: "themes"; readonly setting: "theme_id"; readonly label: string; readonly help: string }
  | { readonly kind: "theme_slot"; readonly setting: "theme_id_light" | "theme_id_dark"; readonly appearance: "light" | "dark"; readonly label: string; readonly help: string }
  | { readonly kind: "action"; readonly label: string; readonly button: string; readonly help: string; readonly run: () => void }
  /** NuoCAD's Compute & MCP page (ComputePage.tsx), drawn by section; `keywords` are what a search finds it by. */
  | { readonly kind: "compute"; readonly section?: "mcp" | "provider"; readonly label: string; readonly keywords: readonly string[] };

export interface Section {
  readonly title: string;
  readonly rows: readonly Row[];
}

export interface Page {
  readonly id: PageId;
  readonly label: string;
  /** The heading of the group this page starts in the list (prefs.rs WINDOW_PAGES group). */
  readonly group?: string;
  readonly subtitle: string;
  readonly sections: readonly Section[];
}

/** Opens the voice note bindings (NuoCAD's own panel), closing Preferences with its settings kept. */
function openVoiceNotes(): void {
  pressPrefsButton("ok");
  useVoice.setState({ panel: true });
}

/** The pages in upstream's order (prefs.rs PAGES: General, Appearance, Layout, Graphics, Design, Security, Sketch, Tools,
 *  Navigation, 3D mouse, Shortcuts, Assistant, Plugins), the ones NuoCAD has settings for. */
export const PAGES: readonly Page[] = [
  {
    id: "General",
    label: "General",
    group: "App",
    subtitle: desktop() ? "Unsaved changes, and updates of the desktop app." : "Unsaved changes.",
    sections: [
      {
        title: "Unsaved changes",
        rows: [
          {
            kind: "check",
            setting: "keep_unsaved_in_browser",
            label: "Keep unsaved changes in case of a crash",
            help: "A copy of a design with unsaved changes is kept on this computer, in the storage of this browser or app, until you save the design. After a crash NuoCAD offers it at the next start. Off: what was not saved is lost.",
            // Not in an app that embeds NuoCAD, nor where the browser can't.
            available: () => useRecovery.getState().on,
          },
        ],
      },
      // The desktop app's own (EL5).
      ...(desktop()
        ? ([
            {
              title: "Updates",
              rows: [
                {
                  kind: "check",
                  setting: "check_for_updates",
                  label: "Check for updates automatically",
                  help: "At the start and once a day, the app asks GitHub Releases for a newer version and downloads it; it installs when you quit, or by Help › Restart to Update. GitHub then gets your IP address, the app's version and your system (the privacy policy). Help › Check for Updates works either way.",
                },
              ],
            },
          ] satisfies Section[])
        : []),
    ],
  },
  {
    id: "Appearance",
    label: "Appearance",
    group: "Look",
    subtitle: "Colors, text and accessibility.",
    sections: [
      {
        title: "Theme",
        rows: [
          { kind: "choice", setting: "theme", label: "Theme", help: "Dark or light, or System, which follows your computer's own dark or light mode as it changes.", options: [{ value: "dark", label: "Dark" }, { value: "light", label: "Light" }, { value: "system", label: "System", sub: "Follows the OS" }] },
          { kind: "themes", setting: "theme_id", label: "Color palette", help: "Built-in themes or imported T3 Code v1 and VS Code JSON themes." },
          { kind: "theme_slot", setting: "theme_id_light", appearance: "light", label: "System light palette", help: "Optional palette used when Theme is System and the OS is in light mode." },
          { kind: "theme_slot", setting: "theme_id_dark", appearance: "dark", label: "System dark palette", help: "Optional palette used when Theme is System and the OS is in dark mode." },
        ],
      },
    ],
  },
  {
    id: "Design",
    label: "Design",
    group: "Work",
    subtitle: "What new designs start with.",
    sections: [
      {
        title: "Units and precision",
        rows: [
          { kind: "whole", setting: "length_decimals", label: "Length decimals", help: "How many decimals the lengths in a sketch show: its dimensions and the cursor's coordinates. The lengths themselves keep their full precision.", min: 0, max: 6, sample: (p) => `${(12.5).toFixed(p.length_decimals)} mm` },
          { kind: "whole", setting: "angle_decimals", label: "Angle decimals", help: "How many decimals the angles in a sketch show. The angles themselves keep their full precision.", min: 0, max: 6, sample: (p) => `${(45).toFixed(p.angle_decimals)}°` },
        ],
      },
    ],
  },
  {
    id: "Sketch",
    label: "Sketch",
    subtitle: "Drawing, snapping and selecting.",
    sections: [
      {
        title: "Snapping and guides",
        rows: [
          { kind: "check", setting: "sketch_tracking_guides", label: "Center and midpoint guides", help: "Temporary horizontal and vertical guides from hovered centers and edge midpoints." },
          {
            kind: "check",
            setting: "sketch_tracking_points",
            label: "Guides from sketch points too",
            help: "While a drawing tool waits for a point, hovering a line or arc end, a rectangle corner or a free point shows the same temporary dotted guide as a center or midpoint. Off: only centers and midpoints.",
            enabledBy: "sketch_tracking_guides",
          },
          { kind: "check", setting: "sketch_square_rectangles", label: "Shift makes a rectangle a square while drawing it", help: "Shift while drawing a 2-Point or Center Rectangle makes it a square and adds an Equal constraint. Off: Shift prefers a line midpoint there." },
          { kind: "combo", setting: "suppress_sketch_snap", label: "Hold to stop snapping", help: "While drawing or dragging a sketch point.", options: SNAP_SUPPRESS_CHOICES },
        ],
      },
      {
        title: "Drawing",
        rows: [
          { kind: "check", setting: "center_arc_follows_cursor", label: "Center-point arc follows the cursor", help: "A center point arc runs clockwise or counter-clockwise the way the cursor goes round its center. Off: always counter-clockwise from the start." },
          { kind: "check", setting: "sketch_mirror_auto_line", label: "Use the preselected construction line for Mirror", help: "When the selection holds exactly one straight construction line, Mirror takes it as the mirror line. Off: you pick the line in Mirror." },
          { kind: "check", setting: "first_dimension_scales", label: "The first dimension scales the drawing", help: "On: a sketch's first length dimension scales the drawing it measures, so its shape stays the same. Off: the dimension sizes only what it measures." },
          {
            kind: "check",
            setting: "first_dimension_scales_about_origin",
            label: "Scale about the sketch origin",
            help: "On: the drawing always grows or shrinks about the sketch origin, so a shape drawn away from the origin moves. Off: a drawing that nothing ties to the origin scales about its own middle and stays where it was drawn.",
            enabledBy: "first_dimension_scales",
          },
          { kind: "check", setting: "shortcut_again_ends_tool", label: "Pressing an active tool's shortcut again closes it", help: "Pressing the shortcut for the active tool or dialog again closes it, as Esc does. Off: pressing the shortcut restarts the tool or dialog." },
          { kind: "check", setting: "ribbon_click_ends_tool", label: "Clicking the running tool's button ends it", help: "A click on the lit toolbar button of the tool in use ends the tool, so clicks in the view select again. Off: the click starts the tool again." },
          { kind: "check", setting: "auto_project", label: "Project face edges into new sketches", help: "A sketch made on a body's face starts with the face's outline, linked to the body, so its edges, corners and middles snap. Off: the sketch starts empty, and Project adds what you pick." },
          { kind: "check", setting: "sketch_cursor_coordinates", label: "Show the cursor's coordinates in a sketch", help: "Beside the pointer, its X and Y from the sketch origin, also with no tool running. Off: only while a tool places a point." },
          { kind: "choice", setting: "pick_mode", label: "Click selects", help: "What a click on the model picks. The Selection mode menu in the navigation bar has more choices.", options: [{ value: "faces", label: "Faces and edges" }, { value: "bodies", label: "Whole bodies" }] },
          { kind: "check", setting: "select_other_hidden", label: "Select Other reaches hidden geometry", help: "On: include hidden bodies, sketches and occluded edges near the pointer. Off: use the original list of visible geometry under the pointer." },
          { kind: "scale", setting: "dimension_text_scale", label: "Dimension text size", help: "Scales dimension values in sketches.", min: DIMENSION_TEXT_SCALE.min, max: DIMENSION_TEXT_SCALE.max, step: 0.25 },
          { kind: "colour", setting: "dimension_colour", label: "Dimension color", help: "The theme's colors, or a color of your own for the lines, arrows and values. Selection, hover and conflicts keep their colors." },
        ],
      },
      {
        title: "Opening and closing",
        rows: [
          { kind: "check", setting: "sketch_open_look_at", label: "Turn to face a sketch when it opens", help: "Off: creating or editing a sketch leaves the view as it is. Look At faces the sketch when you want it." },
          { kind: "check", setting: "escape_twice_finishes_sketch", label: "Double Esc finishes the sketch", help: "Two quick presses of Esc end the sketch. Off: Esc only cancels the tool or the selection, and Finish Sketch ends the sketch." },
          {
            kind: "choice",
            setting: "sketch_exit_view",
            label: "When a sketch ends",
            help: "Where the view goes after Finish Sketch or a double Esc.",
            options: [
              { value: "previous", label: "Return to the view before" },
              { value: "keep", label: "Keep", sub: "default" },
              { value: "unless_rotated", label: "Unless turned", sub: "return if not rotated" },
            ],
          },
        ],
      },
      {
        title: "Marks in the sketch",
        rows: [{ kind: "check", setting: "hide_constraint_glyphs_zoomed_out", label: "Hide glyphs zoomed out", help: "Constraint glyphs leave the view when the sketch is zoomed out far enough that they would clutter it. Off: they stay at a fixed screen size at every zoom." }],
      },
    ],
  },
  {
    id: "Tools",
    label: "Tools",
    subtitle: "How modeling tools behave.",
    sections: [
      {
        title: "Create",
        rows: [
          { kind: "check", setting: "extrude_view_isometric", label: "Turn the view to isometric when Extrude opens", help: "Extrude turns the view to isometric each time it opens, so the depth can be seen. Off: the view stays as it is." },
          { kind: "check", setting: "extrude_view_return", label: "Go back to the earlier view when Extrude closes", help: "When Extrude has turned the view to isometric, the view goes back to where it was when Extrude closes. Off: it stays isometric.", enabledBy: "extrude_view_isometric" },
        ],
      },
    ],
  },
  {
    id: "Navigation",
    label: "Navigation",
    group: "Input",
    subtitle: "How the mouse and keys turn the view.",
    sections: [
      {
        // prefs/navigation.rs orbit_style and the texts of en.json's nav.* keys.
        title: "Orbit style",
        rows: [
          { kind: "toggle", setting: "free_orbit", label: "Orbit", off: "Turntable", on: "Free", help: "Mouse rotates through both poles and preserves roll. Hold Shift during an orbit drag to snap the view direction and roll." },
          { kind: "check", setting: "arcball_orbit", label: "Rounded Arcball (FreeCAD)", help: "Use FreeCAD's rounded arcball for orbit drags: moving the pointer near a screen corner rolls the model." },
          { kind: "scale", setting: "arcball_sensitivity", label: "Arcball sensitivity", help: "How far the model turns for a drag of the same length with the Rounded Arcball: at 2× twice as far as at 1×.", min: ARCBALL_SENSITIVITY.min, max: ARCBALL_SENSITIVITY.max, step: 0.05, enabledBy: "arcball_orbit", format: (v) => `${v.toFixed(2)}×` },
          { kind: "check", setting: "free_orbit_upright", label: "Turn around the vertical axis", help: "Sideways mouse drags spin the model around the world's vertical axis; up and down drags tilt over the top without a limit.", enabledBy: "free_orbit" },
          {
            kind: "choice",
            setting: "free_orbit_key",
            label: "Free orbit while holding",
            help: 'Hold this key when an orbit drag starts and that drag is a free orbit, or a turntable orbit if Free is chosen above. The drag keeps its style until the button is released. A key the mouse mapping already needs for the orbit (Ctrl/Cmd for the Ctrl+left orbit) does nothing.',
            options: [
              { value: "none", label: "No key" },
              { value: "alt", label: "Alt/Option" },
              { value: "ctrl", label: "Ctrl/Cmd" },
            ],
          },
          {
            kind: "check",
            setting: "upright_orbit_unrolls",
            label: "Orbiting stands a rolled view upright",
            help: "When the view is rolled, orbiting stands it upright again as you drag, and the model turns the way the pointer goes. Off: a rolled view keeps its roll while you orbit, so an upside-down view stays upside down.",
          },
          {
            kind: "check",
            setting: "nav_drag_keeps_mode",
            label: "A drag keeps the navigation it started with",
            help: "A middle drag goes on orbiting or panning as it began until the button is released, whatever keys are pressed or let go meanwhile. Off: Shift held at each moment of a middle drag decides.",
          },
        ],
      },
      {
        // prefs/navigation.rs wheel at b01cd951 (upstream 0efc31d7 #16464), the texts of en.json's prefs.browser_scroll_wheel*;
        // the help names NuoCAD's modifiers (Shift+swipe orbits here, gestures.ts).
        title: "Wheel and trackpad",
        rows: [
          {
            kind: "choice",
            setting: "browser_scroll_wheel",
            label: "Scroll wheel in the browser",
            help: "Automatic pans with two-finger scrolling, as trackpads expect, and offers once to make the wheel zoom when it sees a smooth-scroll mouse wheel. Always zoom makes vertical scrolling zoom, including smooth mouse wheels; hold Shift to orbit or Alt/Option to pan with two fingers. Always pan never asks.",
            options: [
              { value: "automatic", label: "Automatic" },
              { value: "always_zoom", label: "Always zoom" },
              { value: "always_pan", label: "Always pan" },
            ],
          },
        ],
      },
    ],
  },
  {
    id: "Shortcuts",
    label: "Shortcuts",
    subtitle: "Keys for each command.",
    sections: [
      {
        title: "Keys",
        rows: [
          {
            kind: "check",
            setting: "sketch_keys_only",
            label: "Keep model keys out of sketches",
            help: "While editing a sketch, only sketch keys and keys that work everywhere run; a model key such as E or F does nothing, so a stray key can't close a heavy sketch.",
          },
          { kind: "action", label: "Voice notes", button: "Voice Notes…", help: "The key and mouse button that record a voice note, and this design's notes", run: () => openVoiceNotes() },
        ],
      },
    ],
  },
  // NuoCAD's own page (docs/compute-bridge.md, docs/mcp-tutorial.md): MCP agent access and compute providers.
  {
    id: "Compute",
    label: "Compute & MCP",
    group: "Services",
    subtitle: "AI agents over MCP and compute providers for Unlimited-SVG.",
    sections: [
      {
        title: "MCP & Agent access",
        rows: [
          {
            kind: "compute",
            section: "mcp",
            label: "MCP & Agent access",
            keywords: ["MCP", "Model Context Protocol", "Agent access", "Claude Code", "Codex", "Antigravity", "nuocad-bridge", "Local bridge", "pairing", "agent", "debug window", "MCP debug", "tutorial"],
          },
        ],
      },
      {
        title: "Compute provider",
        rows: [
          {
            kind: "compute",
            section: "provider",
            label: "Compute provider",
            keywords: ["Unlimited-SVG", "Hugging Face", "HF Endpoint", "HF Space", "token", "Local bridge", "pairing", "Test connection"],
          },
        ],
      },
    ],
  },
];

/** A page's place in the list as search results name it: "Group > Page" (prefs_window.rs page_path). */
export function pagePath(index: number): string {
  const page = PAGES[index];
  if (!page) return "";
  const group = PAGES.slice(0, index + 1).reverse().find((p) => p.group)?.group;
  return group ? `${group} > ${page.label}` : page.label;
}

/** The texts a search looks in: the row's label and, for a choice, its options. */
function rowTexts(row: Row): string[] {
  switch (row.kind) {
    case "choice":
      return [row.label, ...row.options.map((o) => o.label)];
    case "toggle":
      return [row.label, row.off, row.on];
    case "combo":
      return [row.label, ...row.options.map((o) => comboLabel(o))];
    case "compute":
      return [row.label, ...row.keywords];
    default:
      return [row.label];
  }
}

export function rowMatches(row: Row, query: string): boolean {
  const q = query.trim().toLowerCase();
  return q !== "" && rowTexts(row).some((t) => t.toLowerCase().includes(q));
}

export interface Hit {
  readonly page: number;
  readonly label: string;
}

/** Every matching setting, page by page in list order (prefs_window.rs page_body while searching). */
export function searchHits(query: string): Hit[] {
  return PAGES.flatMap((p, page) => p.sections.flatMap((s) => s.rows.filter((r) => rowMatches(r, query)).map((r) => ({ page, label: r.label }))));
}

/** The whole number `text` names within [min, max], or null for an empty field or anything else (a number out of range
 *  is clamped). */
export function wholeTyped(text: string, min: number, max: number): number | null {
  if (text.trim() === "") return null;
  const v = Math.round(Number(text));
  return Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : null;
}

/** Whether a row's setting applies now (a row under a setting that is off is dimmed). */
export function rowEnabled(row: Row, p: Prefs): boolean {
  if ("available" in row && row.available?.() === false) return false;
  return !("enabledBy" in row && row.enabledBy) || p[row.enabledBy];
}

export interface PrefsWindowState {
  readonly open: boolean;
  /** The page shown, an index into PAGES. */
  readonly page: number;
  /** The search text; empty shows the page as it is. */
  readonly filter: string;
  /** The search result under the cursor (Up and Down move it, Enter opens it). */
  readonly cursor: number;
  /** The row a chosen result outlines on its page, until another is chosen. */
  readonly reveal: Hit | null;
  /** The settings Cancel puts back: as they were when the window opened or at the last Apply. */
  readonly snapshot: Prefs | null;
  /** Which settings the user had chosen at the snapshot: Cancel puts the others back to following the defaults. */
  readonly chosen: ReadonlySet<keyof Prefs>;
  /** The Compute page's settings at the snapshot (compute.ts), which Cancel puts back too. */
  readonly compute: ComputeSettings | null;
  /** The installed custom themes at the snapshot (theme/registry.ts), which Cancel puts back too. */
  readonly customThemes: readonly ThemeDefinition[] | null;
}

export const usePrefsWindow = create<PrefsWindowState>()(() => ({ open: false, page: 0, filter: "", cursor: 0, reveal: null, snapshot: null, chosen: new Set(), compute: null, customThemes: null }));

/** Opens Preferences at `page` (prefs.rs open_at), taking the snapshot Cancel puts back. Open already, it shows the page. */
export function openPreferences(page: PageId | number = 0): void {
  const index = typeof page === "number" ? page : PAGES.findIndex((p) => p.id === page);
  const at = Math.max(0, Math.min(PAGES.length - 1, index < 0 ? 0 : index));
  const s = usePrefsWindow.getState();
  const keep = s.open && s.snapshot;
  usePrefsWindow.setState({
    open: true,
    page: at,
    filter: "",
    cursor: 0,
    reveal: null,
    snapshot: keep ? s.snapshot : prefs(),
    chosen: keep ? s.chosen : chosenPrefs(),
    compute: keep ? s.compute : computeSettings(),
    customThemes: keep ? s.customThemes : snapshotCustomThemes(),
  });
}

// Another tab's settings taken up while the window is open become part of its snapshot, so Cancel puts back only what
// was changed here (it would otherwise write the opening snapshot over the other tab's change, in both tabs).
onOtherTab((before, after) => {
  const w = usePrefsWindow.getState();
  if (!w.open || !w.snapshot) return;
  const snapshot = { ...w.snapshot } as Record<string, unknown>;
  const chosen = new Set(w.chosen);
  for (const k of Object.keys(DEFAULT_PREFS) as (keyof Prefs)[]) {
    if (JSON.stringify(before.prefs[k]) === JSON.stringify(after.prefs[k]) && before.chosen.has(k) === after.chosen.has(k)) continue;
    snapshot[k] = after.prefs[k];
    if (after.chosen.has(k)) chosen.add(k);
    else chosen.delete(k);
  }
  usePrefsWindow.setState({ snapshot: snapshot as unknown as Prefs, chosen });
});

onOtherTabThemes((before, after) => {
  const w = usePrefsWindow.getState();
  if (!w.open || w.customThemes === null) return;
  // Merge only the peer tab's (before -> after) delta into the open snapshot so uncommitted local deletes/imports still
  // roll back cleanly on Cancel (matching onOtherTab above). Themes compare as stored theme files: a theme read back
  // from storage has its colours canonicalized, which is no change.
  const beforeById = new Map(before.map((t) => [t.id, t] as const));
  const afterById = new Map(after.map((t) => [t.id, t] as const));
  const nextSnap = new Map(w.customThemes.map((t) => [t.id, t] as const));
  for (const [id, theme] of afterById) {
    const prev = beforeById.get(id);
    if (!sameThemeFile(prev, theme)) nextSnap.set(id, theme);
  }
  for (const id of beforeById.keys()) {
    if (!afterById.has(id)) nextSnap.delete(id);
  }
  usePrefsWindow.setState({ customThemes: [...nextSnap.values()] });
});

const samePrefs = (a: Prefs, b: Prefs): boolean =>
  (Object.keys(DEFAULT_PREFS) as (keyof Prefs)[]) .every((k) => {
    const x = a[k], y = b[k];
    if (k === "suppress_sketch_snap") return sameCombo(x as ModifierCombo, y as ModifierCombo);
    return JSON.stringify(x) === JSON.stringify(y);
  });

/** Whether Apply has anything to do: a setting changed since the window opened or the last Apply. */
export function applyPending(s: PrefsWindowState = usePrefsWindow.getState()): boolean {
  return (
    s.open &&
    s.snapshot !== null &&
    (!samePrefs(s.snapshot, prefs()) ||
      (s.compute !== null && JSON.stringify(s.compute) !== JSON.stringify(computeSettings())) ||
      (s.customThemes !== null && !sameThemeLists(s.customThemes, snapshotCustomThemes())))
  );
}

export type WindowButton = "ok" | "cancel" | "apply" | "defaults";

/** What a footer button does (prefs_window.rs press): OK closes keeping the settings, Cancel (also Esc and ×) puts the
 *  snapshot back and closes, Apply makes the settings the new snapshot, Restore page defaults resets the page shown. */
export function pressPrefsButton(button: WindowButton): void {
  const s = usePrefsWindow.getState();
  if (!s.open) return;
  switch (button) {
    case "ok":
      return usePrefsWindow.setState({ open: false, filter: "", reveal: null, snapshot: null, compute: null, customThemes: null });
    case "cancel":
      // Themes first: when the storage refuses to put them back, Cancel is refused as a whole and the window stays
      // open on the Appearance page, whose gallery says why, so a deleted theme is not lost with the snapshot. OK
      // still closes, keeping the changes.
      if (s.customThemes !== null && !restoreCustomThemes(s.customThemes)) {
        const appearance = PAGES.findIndex((pg) => pg.id === "Appearance");
        if (appearance >= 0) showPage(appearance);
        return;
      }
      if (s.snapshot) restorePrefs(s.snapshot, s.chosen);
      if (s.compute) restoreComputeSettings(s.compute);
      return usePrefsWindow.setState({ open: false, filter: "", reveal: null, snapshot: null, compute: null, customThemes: null });
    case "apply":
      return usePrefsWindow.setState({ snapshot: prefs(), chosen: chosenPrefs(), compute: computeSettings(), customThemes: snapshotCustomThemes() });
    case "defaults": {
      const page = PAGES[s.page];
      if (page?.id === "Compute") resetComputeSettings();
      else if (page) resetPage(page.id);
      return;
    }
  }
}

/** Shows page `index` alone (a page in the list clicked): the search ends. */
export function showPage(index: number): void {
  usePrefsWindow.setState({ page: index, filter: "", cursor: 0, reveal: null });
}

/** Types into the search (prefs_window.rs search_header): the cursor goes back to the first result. */
export function setSearch(filter: string): void {
  usePrefsWindow.setState({ filter, cursor: 0 });
}

/** Up and Down move through the results; Enter shows a result's page with its row outlined and ends the search
 *  (prefs_window.rs drive_search, open_result). Returns whether the key was taken. */
export function searchKey(key: string): boolean {
  const s = usePrefsWindow.getState();
  if (!s.filter.trim()) return false;
  const hits = searchHits(s.filter);
  if (key === "ArrowDown") return usePrefsWindow.setState({ cursor: Math.min(Math.max(0, hits.length - 1), s.cursor + 1) }), true;
  if (key === "ArrowUp") return usePrefsWindow.setState({ cursor: Math.max(0, s.cursor - 1) }), true;
  if (key === "Enter") {
    const hit = hits[Math.min(s.cursor, hits.length - 1)];
    if (!hit) return false;
    usePrefsWindow.setState({ page: hit.page, filter: "", cursor: 0, reveal: hit });
    return true;
  }
  if (key === "Escape") return usePrefsWindow.setState({ filter: "", cursor: 0 }), true;
  return false;
}
