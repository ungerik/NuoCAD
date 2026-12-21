// Theme tokens: two-tier architecture (docs/plans/2026-12-21-t3-ui-stack-and-themes.md).
// - Layer A (UI chrome): T3 Code's 61 semantic UI color roles (`src/ui/theme/`), written to both `--app-theme-*` and
//   Tailwind v4 semantic CSS variables (`--background`, `--card`, `--sidebar`, `--message-surface`, etc.).
// - Layer B (CAD viewport & geometry): upstream's token contract (solidcraft `generated/theme-tokens.json`, light and
//   dark baselines), harmonized safely with the active UI theme's canvas/accent and any optional `theme.cad` overrides.
//   `THEMES.dark` and `THEMES.light` keep the exact baseline values for deterministic headless rendering.

import generated from "./generated/theme-tokens.json";
import {
  mixThemeRgbColors,
  parseThemeRgbColor,
  readableThemeForeground,
  themeColorToOpaqueHex,
  themeRgbToHexColor,
} from "./theme/colors.js";
import { applyThemeCss } from "./theme/cssSanitizer.js";
import { APP_THEME_VARIABLES, DEFAULT_THEME_ID } from "./theme/palettes.js";
import { resolveActiveTheme, type ResolvedTheme } from "./theme/registry.js";
import { THEME_COLOR_ROLES, type CadTokenOverrides, type ThemeColors } from "./theme/types.js";
import type { ThemeName } from "./themeName.js";

export type { ThemeName };
export { DEFAULT_THEME_ID } from "./theme/palettes.js";
export type { CadTokenOverrides, ThemeAppearance, ThemeColorRole, ThemeColors, ThemeDefinition, ThemeFile } from "./theme/types.js";

/** Upstream's tokens, as generated (colours are CSS strings, sizes numbers in egui points = CSS px). */
type UpstreamTokens = typeof generated.light;

export interface Tokens extends UpstreamTokens {
  /** Dialog title and palette section fills (kept while legacy dialogs migrate in Stage T4). */
  heading_bg: string;
  subheading_bg: string;
}

const LIGHT: Tokens = { ...generated.light, heading_bg: "#dadfe7", subheading_bg: "#eaedf2" };
const DARK: Tokens = { ...(generated.dark as UpstreamTokens), heading_bg: "#262c37", subheading_bg: "#303744" };

/** Baseline CAD tokens (dark and light). Headless rendering pins directly to `THEMES.dark`. */
export const THEMES: Record<ThemeName, Tokens> = { light: LIGHT, dark: DARK };

/** Colours kept invariant across themes for CAD legibility (selection, hover halo, XYZ axes, sketch origin, agent). */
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
  axis_x: LIGHT.axis_x,
  axis_y: LIGHT.axis_y,
  axis_z: LIGHT.axis_z,
  sketch_origin: "#f0c83c",
  agent: "#b84cf0",
  agent_rim: "#ffffff",
  hover_face_lift: LIGHT.hover_face_lift,
  handle_core: LIGHT.icons.highlight,
  handle_case: LIGHT.icons.marker_halo,
} as const;

/** Namespaced `--app-theme-*` variables written onto `document.documentElement` by `applyTheme()` so an embedding
 *  host's generic `:root` Tailwind/shadcn tokens (`--background`, `--primary`, etc.) are never clobbered; `.nuocad-root`
 *  maps those generic tokens from `--app-theme-*` inside NuoCAD's subtree only (Decision 5). */
export function rootThemeCssVariables(c: ThemeColors): [name: string, value: string][] {
  const vars: [string, string][] = THEME_COLOR_ROLES.map((role) => [APP_THEME_VARIABLES[role], c[role]]);
  vars.push([
    "--app-theme-destructive-foreground",
    readableThemeForeground(parseThemeRgbColor(c.error, { r: 220, g: 38, b: 38 })),
  ]);
  return vars;
}

/** Maps T3 Code's 61 UI roles onto both `--app-theme-*` and NuoCAD's Tailwind v4 semantic CSS variables. */
export function uiThemeCssVariables(c: ThemeColors): [name: string, value: string][] {
  const destructiveFg = readableThemeForeground(parseThemeRgbColor(c.error, { r: 220, g: 38, b: 38 }));
  const vars = rootThemeCssVariables(c);
  vars.push(
    ["--background", c.canvas],
    ["--foreground", c.text],
    ["--card", c.surface],
    ["--card-foreground", c.text],
    ["--popover", c.surfaceOverlay],
    ["--popover-foreground", c.text],
    ["--primary", c.accent],
    ["--primary-foreground", c.accentForeground],
    ["--secondary", c.secondary],
    ["--secondary-foreground", c.secondaryForeground],
    ["--muted", c.muted],
    ["--muted-foreground", c.mutedForeground],
    ["--ui-accent", c.accentSurface],
    ["--ui-accent-foreground", c.accentSurfaceForeground],
    ["--destructive", c.error],
    ["--destructive-foreground", destructiveFg],
    ["--ui-border", c.border],
    ["--ui-input", c.input],
    ["--ring", c.focus],
    ["--placeholder", c.placeholder],
    ["--secondary-label", c.secondaryLabel],
    ["--icon-muted", c.iconMuted],
    ["--ui-warning", c.warning],
    ["--warning-foreground", c.warningForeground],
    ["--warning-surface", c.warningSurface],
    ["--ui-error", c.error],
    ["--error-foreground", c.errorForeground],
    ["--error-surface", c.errorSurface],
    ["--update", c.update],
    ["--update-foreground", c.updateForeground],
    ["--code-background", c.codeBackground],
    ["--code-foreground", c.codeForeground],
    ["--message-surface", c.messageSurface],
    ["--message-foreground", c.messageForeground],
    ["--message-action", c.messageAction],
    ["--message-action-foreground", c.messageActionForeground],
    ["--message-action-hover", c.messageActionHover],
    ["--sidebar", c.sidebar],
    ["--sidebar-foreground", c.sidebarForeground],
    ["--sidebar-muted-foreground", c.sidebarMutedForeground],
    ["--sidebar-control-surface", c.sidebarControlSurface],
    ["--sidebar-row-hover", c.sidebarRowHover],
    ["--sidebar-row-active", c.sidebarRowActive],
    ["--sidebar-row-selected", c.sidebarRowSelected],
    ["--sidebar-border", c.sidebarBorder],
    ["--ui-toolbar", c.toolbar],
    ["--toolbar-foreground", c.toolbarForeground],
    ["--toolbar-border", c.toolbarBorder],
    ["--toolbar-control", c.toolbarControl],
    ["--toolbar-control-foreground", c.toolbarControlForeground],
    ["--toolbar-control-hover", c.toolbarControlHover],
  );
  return vars;
}

/** Resolves CAD tokens for the active UI theme (Decision 2): preserves high-contrast geometry/sketch baselines while
 *  harmonizing chrome/accents and subtly tinting viewport gradients, plus honoring any explicit `cad` overrides. */
export function resolveCadTokens(
  appearance: ThemeName,
  colors: ThemeColors,
  cadOverrides?: CadTokenOverrides,
): Tokens {
  const base = THEMES[appearance];
  const canvasRgb = parseThemeRgbColor(colors.canvas, appearance === "dark" ? { r: 20, g: 22, b: 27 } : { r: 247, g: 248, b: 250 });
  const hex = (v: string, fallback: string) => themeColorToOpaqueHex(v, canvasRgb) ?? fallback;
  const baseTopRgb = parseThemeRgbColor(base.viewport_top, canvasRgb);
  const baseBotRgb = parseThemeRgbColor(base.viewport_bottom, canvasRgb);
  // Subtle 22% blend keeps CAD shading readable while making custom themes feel cohesive in the 3D viewport.
  const viewportTop = themeRgbToHexColor(mixThemeRgbColors(baseTopRgb, canvasRgb, 0.22));
  const viewportBottom = themeRgbToHexColor(mixThemeRgbColors(baseBotRgb, canvasRgb, 0.22));
  const safeCadOverrides: Record<string, string> = {};
  if (cadOverrides) {
    for (const [k, v] of Object.entries(cadOverrides)) {
      if (typeof v !== "string") continue;
      const converted = themeColorToOpaqueHex(v, canvasRgb);
      if (converted) safeCadOverrides[k] = converted;
    }
  }

  return {
    ...base,
    // Legacy chrome variables mapped directly to active UI theme roles so unmigrated panels re-theme immediately.
    panel: hex(colors.sidebar, base.panel),
    toolbar: hex(colors.toolbar, base.toolbar),
    app_bar: hex(colors.chrome, base.app_bar),
    app_bar_text: hex(colors.toolbarForeground, base.app_bar_text),
    app_bar_hover: hex(colors.toolbarControlHover, base.app_bar_hover),
    text: hex(colors.text, base.text),
    text_dim: hex(colors.mutedForeground, base.text_dim),
    border: hex(colors.border, base.border),
    field: hex(colors.toolbarControl, base.field),
    hover: hex(colors.sidebarRowHover, base.hover),
    accent: hex(colors.accent, base.accent),
    accent_soft: hex(colors.accentSurface, base.accent_soft),
    overlay: hex(colors.surfaceOverlay, base.overlay),
    heading_bg: hex(colors.surfaceRaised, base.heading_bg),
    subheading_bg: hex(colors.muted, base.subheading_bg),
    viewport_top: viewportTop,
    viewport_bottom: viewportBottom,
    ...(safeCadOverrides as CadTokenOverrides),
  };
}

/** Returns the harmonized CAD Tokens for `(appearance, themeId)` so Three.js & SVG overlays match the active theme. */
export function activeCadTokens(appearance: ThemeName, themeId: string = DEFAULT_THEME_ID): Tokens {
  const resolved = resolveActiveTheme(themeId, appearance);
  return resolveCadTokens(resolved.appearance, resolved.colors, resolved.theme.cad);
}

/** The CSS custom properties a CAD token set writes. */
export function cssVariables(t: Tokens): [name: string, value: string][] {
  return Object.entries(t).flatMap(([k, v]): [string, string][] =>
    typeof v === "string" || typeof v === "number" ? [[`--${k}`, String(v)]] : [],
  );
}

/** Every root CSS property `applyTheme` can touch (used by `mount.tsx` to restore the host's root cleanly on unmount). */
export const ALL_THEME_CSS_PROPERTIES: readonly string[] = [
  ...new Set([
    ...cssVariables(THEMES.dark).map(([k]) => k),
    ...cssVariables(THEMES.light).map(([k]) => k),
    ...rootThemeCssVariables(resolveActiveTheme(DEFAULT_THEME_ID, "dark").colors).map(([k]) => k),
    "color-scheme",
    "accent-color",
  ]),
];

/** Applies both UI theme variables (`--app-theme-*`) and harmonized CAD tokens to `document.documentElement`. */
export function applyTheme(name: ThemeName, themeId: string = DEFAULT_THEME_ID): ResolvedTheme {
  const resolved = resolveActiveTheme(themeId, name);
  const cad = resolveCadTokens(resolved.appearance, resolved.colors, resolved.theme.cad);
  const root = document.documentElement;
  for (const [k, v] of cssVariables(cad)) root.style.setProperty(k, v);
  for (const [k, v] of rootThemeCssVariables(resolved.colors)) root.style.setProperty(k, v);
  root.dataset["theme"] = resolved.appearance;
  root.dataset["themeId"] = resolved.theme.id;
  root.classList.toggle("dark", resolved.appearance === "dark");
  root.style.colorScheme = resolved.appearance;
  root.style.accentColor = cad.accent;
  applyThemeCss(resolved.theme.css);
  return resolved;
}
