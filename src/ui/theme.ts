// Theme tokens: upstream's token contract (solidcraft crates/theme/src/lib.rs:1041 `pub struct Tokens`, 271 fields at
// 54dafd85) with its light and dark values (crates/theme/src/palettes.rs `Tokens::light()` :24, `Tokens::dark()` :343),
// generated into generated/theme-tokens.json by scripts/gen-theme-tokens.ts. Two fields are not taken (the JSON's
// `notTaken`: `borders` and `analysis`, constants defined outside palettes.rs that the shell does not draw yet). Dark is
// the default theme (ui-egui prefs.rs:467). The shell reads the tokens as CSS variables; the viewport reads the same
// values for three.js.

import generated from "./generated/theme-tokens.json";

import type { ThemeName } from "./themeName";
export type { ThemeName };

/** Upstream's tokens, as generated (colours are CSS strings, sizes numbers in egui points = CSS px). */
type UpstreamTokens = typeof generated.light;

export interface Tokens extends UpstreamTokens {
  /** Dialog title and palette section fills. Upstream dropped them from `Tokens` after e9b1a077 (assets/styles/ui/
   *  palettes.rs:74-75 and :173-174 there) when its cards replaced those headings; NuoCAD keeps them until stage 4 of
   *  docs/plans/2026-12-07-shell-redesign.md (the cards) replaces its headings too. */
  heading_bg: string;
  subheading_bg: string;
}

const LIGHT: Tokens = { ...generated.light, heading_bg: "#dadfe7", subheading_bg: "#eaedf2" };
const DARK: Tokens = { ...(generated.dark as UpstreamTokens), heading_bg: "#262c37", subheading_bg: "#303744" };

export const THEMES: Record<ThemeName, Tokens> = { light: LIGHT, dark: DARK };

/** Colours upstream keeps the same in both themes (palettes.rs sets them in light() and dark() leaves them), plus the
 *  two NuoCAD draws that are not tokens upstream. */
export const FIXED = {
  sel_face: LIGHT.sel_face,
  sel_edge: LIGHT.sel_edge,
  sel_edge_rim: LIGHT.sel_edge_rim,
  body_selected: LIGHT.body_selected,
  hover_halo: LIGHT.hover_edge_halo,
  hover_profile_edge: LIGHT.hover_profile_edge,
  origin_plane: LIGHT.origin_plane,
  origin_plane_edge: LIGHT.origin_plane_edge,
  origin_plane_hover: LIGHT.origin_plane_hover,
  /** The one set of X, Y and Z colours for every axis drawn: origin axes and the view triad alike (lib.rs:1253-1258,
   *  #976). */
  axis_x: LIGHT.axis_x,
  axis_y: LIGHT.axis_y,
  axis_z: LIGHT.axis_z,
  /** The sketch origin's dot (ui-egui viewport.rs:12673, a literal there). */
  sketch_origin: "#f0c83c",
  /** What an agent lights for the user (view.highlight, docs/plans/2026-12-18-agent-views.md V3): NuoCAD's own, apart
   *  from the selection's blue and the hover's lift, the same in both themes. */
  agent: "#b84cf0",
  agent_rim: "#ffffff",
  /** NuoCAD's app-bar mark: light, mid and dark faces and the edge (palettes.rs:132 at e9b1a077). */
  logo: ["#609eec", "#3a88ee", "#376cc5", "#ffffff"],
  /** Faces under the cursor are drawn this much lighter per channel (lib.rs `hover_face_lift`). */
  hover_face_lift: LIGHT.hover_face_lift,
  /** The placement handles' core and the casing under it (place_gizmo/look.rs core, casing: the icon highlight and the
   *  marker halo), white with a dark edge in both themes so they carry on any body. */
  handle_core: LIGHT.icons.highlight,
  handle_case: LIGHT.icons.marker_halo,
} as const;

/** The CSS custom properties a theme sets: every token whose value is a colour or a number (lists and structs stay in
 *  TypeScript). Numbers are unitless; multiply by 1px in CSS where a length is meant. */
export function cssVariables(t: Tokens): [name: string, value: string][] {
  return Object.entries(t).flatMap(([k, v]): [string, string][] => (typeof v === "string" || typeof v === "number" ? [[`--${k}`, String(v)]] : []));
}

/** Writes the tokens as CSS variables (`--panel`, `--text_dim`, …) on the document root. */
export function applyTheme(name: ThemeName): void {
  const root = document.documentElement;
  for (const [k, v] of cssVariables(THEMES[name])) root.style.setProperty(k, v);
  root.dataset["theme"] = name;
  // Native controls (checkboxes, select lists, scrollbars) follow the theme, checked boxes in its accent.
  root.style.colorScheme = name;
  root.style.accentColor = THEMES[name].accent;
}
