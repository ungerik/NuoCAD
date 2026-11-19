// Theme tokens, ported from solidcraft's assets/styles/ui/palettes.rs (light :9-133, dark overrides :135-188) and the
// icon palette (assets/icons/ui/design/palette.toml). Dark is the default theme (ui-egui prefs.rs:467). The shell
// reads them as CSS variables; the viewport reads the same values for three.js.

export type ThemeName = "dark" | "light";

export interface Tokens {
  // Shell
  app_bar: string;
  app_bar_text: string;
  app_bar_hover: string;
  toolbar: string;
  panel: string;
  panel_header: string;
  border: string;
  text: string;
  text_dim: string;
  accent: string;
  accent_soft: string;
  sketch_accent: string;
  error: string;
  warning: string;
  hover: string;
  field: string;
  timeline: string;
  timeline_item: string;
  timeline_item_error: string;
  timeline_marker: string;
  dialog_bg: string;
  dialog_border: string;
  heading_bg: string;
  subheading_bg: string;
  chip: string;
  overlay: string;
  box_window: string;
  box_crossing: string;
  // Viewport
  viewport_top: string;
  viewport_bottom: string;
  grid: string;
  grid_major: string;
  body: string;
  body_edge: string;
  sketch: string;
  sketch_fixed: string;
  sketch_point: string;
  sketch_locked: string;
  /** Linked reference geometry (palettes.rs sketch_projected). */
  sketch_projected: string;
  construction: string;
  profile_fill: string;
  rubber_band: string;
  dimension: string;
  glyph_bg: string;
  glyph_edge: string;
  glyph_text: string;
  manipulator: string;
  preview_add: string;
  preview_new: string;
  preview_cut: string;
}

/** Colours shared by both themes (palettes.rs keeps them in the light block and dark does not override them). */
export const FIXED = {
  sel_face: "#4c7fcb",
  sel_edge: "#007fff",
  sel_edge_rim: "#7fbfff",
  body_selected: "#6eaaeb",
  hover_halo: "#cbcbcb",
  hover_profile_edge: "#4b81fd",
  origin_plane: "rgba(249,184,134,0.369)",
  origin_plane_edge: "rgba(214,140,84,0.784)",
  origin_plane_hover: "rgba(120,130,230,0.588)",
  axis_x: "#ff0000",
  axis_y: "#00ff00",
  axis_z: "#0202f8",
  triad_x: "#dc3c3c",
  triad_y: "#3caa3c",
  triad_z: "#3c64e6",
  sketch_origin: "#f0c83c",
  logo: ["#609eec", "#3a88ee", "#376cc5", "#ffffff"],
  /** Faces under the cursor are drawn this much lighter per channel (palettes.rs:32 hover_face_lift). */
  hover_face_lift: 40,
} as const;

const LIGHT: Tokens = {
  app_bar: "#343840",
  app_bar_text: "#e6eaf2",
  app_bar_hover: "rgba(255,255,255,0.11)",
  toolbar: "#f6f7f9",
  panel: "#fafbfc",
  panel_header: "#eceef2",
  border: "#d0d4dc",
  text: "#262a32",
  text_dim: "#6e7480",
  accent: "#2678da",
  accent_soft: "#d6e6fa",
  sketch_accent: "#057f45",
  error: "#d63636",
  warning: "#de961e",
  hover: "#e2eaf6",
  field: "#ffffff",
  timeline: "#e8ebf0",
  timeline_item: "#ffffff",
  timeline_item_error: "#fadcdc",
  timeline_marker: "#464c58",
  dialog_bg: "#fafbfc",
  dialog_border: "#d0d4dc",
  heading_bg: "#dadfe7",
  subheading_bg: "#eaedf2",
  chip: "#2678da",
  overlay: "rgba(255,255,255,0.92)",
  box_window: "#2678da",
  box_crossing: "#28a050",
  viewport_top: "#f0f3f7",
  viewport_bottom: "#cbd2dd",
  grid: "#c4cad4",
  grid_major: "#aab2be",
  body: "#b0bac6",
  body_edge: "#282c34",
  sketch: "#1e5ac8",
  sketch_fixed: "#141414",
  sketch_point: "#000000",
  sketch_locked: "#008c3c",
  sketch_projected: "#963cbe",
  construction: "#e68228",
  profile_fill: "rgba(255,196,120,0.275)",
  rubber_band: "#1e78e6",
  dimension: "#242830",
  glyph_bg: "#ffffff",
  glyph_edge: "#be6e64",
  glyph_text: "#af4038",
  manipulator: "#286edc",
  preview_add: "#70a0e2",
  preview_new: "#f0e169",
  preview_cut: "rgba(232,84,44,0.431)",
};

const DARK: Tokens = {
  ...LIGHT,
  app_bar: "#1c1f26",
  toolbar: "#252931",
  panel: "#272b34",
  panel_header: "#2f343e",
  border: "#3f4552",
  text: "#dee2e8",
  text_dim: "#949ba8",
  accent: "#3a88ee",
  accent_soft: "#2a466e",
  sketch_accent: "#27864e",
  error: "#f06460",
  warning: "#ecaa46",
  hover: "#363d4a",
  field: "#1e2229",
  timeline: "#21252d",
  timeline_item: "#343a46",
  timeline_item_error: "#6e3236",
  timeline_marker: "#aab2c0",
  dialog_bg: "#3b4453",
  dialog_border: "#485363",
  heading_bg: "#262c37",
  subheading_bg: "#303744",
  chip: "#3b65a8",
  overlay: "rgba(34,38,46,0.94)",
  box_window: "#4696ff",
  box_crossing: "#50c878",
  viewport_top: "#2e3440",
  viewport_bottom: "#2e3440",
  grid: "#3b414c",
  grid_major: "#494f5a",
  body: "#989ca2",
  body_edge: "#101012",
  sketch: "#5c96ff",
  sketch_fixed: "#e8eaee",
  sketch_point: "#e8eaee",
  sketch_locked: "#60cc74",
  sketch_projected: "#cd78d7",
  profile_fill: "rgba(120,150,200,0.157)",
  rubber_band: "#5ca0ff",
  dimension: "#e0e4ea",
  glyph_bg: "#2c323c",
  glyph_edge: "#c88278",
  glyph_text: "#a05c54",
};

export const THEMES: Record<ThemeName, Tokens> = { light: LIGHT, dark: DARK };

/** Writes the tokens as CSS variables (`--panel`, `--text_dim`, …) on the document root. */
export function applyTheme(name: ThemeName): void {
  const root = document.documentElement;
  for (const [k, v] of Object.entries(THEMES[name])) root.style.setProperty(`--${k}`, v);
  root.dataset["theme"] = name;
  // Native controls (checkboxes, select lists, scrollbars) follow the theme, checked boxes in its accent.
  root.style.colorScheme = name;
  root.style.accentColor = THEMES[name].accent;
}
