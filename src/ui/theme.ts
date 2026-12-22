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
import { CAD_TOKEN_OVERRIDE_KEYS, THEME_COLOR_ROLES, type CadTokenOverrides, type ThemeColors } from "./theme/types.js";
import type { ThemeName } from "./themeName.js";

/** The CAD tokens a theme's `cad` section may set. A host theme reaches resolveCadTokens unparsed, so a key outside
 *  this list (say `background`) would otherwise become a `--background` of its own inside .nuocad-root, over the UI's. */
const CAD_OVERRIDE_KEYS: ReadonlySet<string> = new Set(CAD_TOKEN_OVERRIDE_KEYS);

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
  construction_plane: LIGHT.construction_plane,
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
      if (typeof v !== "string" || !CAD_OVERRIDE_KEYS.has(k)) continue;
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

/** The CAD tokens' CSS variables, as one `.nuocad-root` rule in an adopted style sheet. Their names are generic
 *  (`--accent`, `--border`, `--text`, `--error`), so on the page's root element they would restyle an embedding host
 *  that uses the same names for as long as NuoCAD is mounted. Null until applyTheme first writes them. */
let cadSheet: CSSStyleSheet | null = null;

function canAdoptSheets(): boolean {
  return typeof document !== "undefined" && typeof CSSStyleSheet !== "undefined" && "adoptedStyleSheets" in document;
}

/** Writes the CAD variables, color-scheme and accent-color scoped to `.nuocad-root`; false where the browser cannot
 *  adopt a style sheet (the caller then writes them on the root element). */
function applyScopedCadVariables(cad: Tokens, appearance: ThemeName): boolean {
  if (!canAdoptSheets()) return false;
  const declarations = [...cssVariables(cad), ["color-scheme", appearance], ["accent-color", cad.accent]] as const;
  const text = `.nuocad-root { ${declarations.map(([k, v]) => `${k}: ${v};`).join(" ")} }`;
  if (!cadSheet) {
    cadSheet = new CSSStyleSheet();
    // First, so a host theme's own CSS (applyThemeCss, adopted after it) can still override a variable.
    document.adoptedStyleSheets = [cadSheet, ...document.adoptedStyleSheets];
  }
  cadSheet.replaceSync(text);
  return true;
}

/** Removes the CAD variables' style sheet (mountNuoCAD's unmount). */
export function detachCadVariables(): void {
  if (!cadSheet || !canAdoptSheets()) return;
  const sheet = cadSheet;
  document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => s !== sheet);
  cadSheet = null;
}

/** Applies the UI theme variables (`--app-theme-*`) to `document.documentElement` and the harmonized CAD tokens to
 *  `.nuocad-root` (applyScopedCadVariables). The `dark` class that Tailwind's `dark:` variant reads goes on NuoCAD's
 *  own `.nuocad-root` (App.tsx, from the store's theme), never on the page's `<html>`, whose dark mode belongs to an
 *  embedding host. */
export function applyTheme(name: ThemeName, themeId: string = DEFAULT_THEME_ID): ResolvedTheme {
  const resolved = resolveActiveTheme(themeId, name);
  const cad = resolveCadTokens(resolved.appearance, resolved.colors, resolved.theme.cad);
  const root = document.documentElement;
  if (!applyScopedCadVariables(cad, resolved.appearance)) {
    for (const [k, v] of cssVariables(cad)) root.style.setProperty(k, v);
    root.style.colorScheme = resolved.appearance;
    root.style.accentColor = cad.accent;
  }
  for (const [k, v] of rootThemeCssVariables(resolved.colors)) root.style.setProperty(k, v);
  root.dataset["theme"] = resolved.appearance;
  root.dataset["themeId"] = resolved.theme.id;
  // Only a host theme's CSS applies (the embedding page's own); a theme imported from a file carries none.
  applyThemeCss(resolved.theme.source === "host" ? resolved.theme.css : undefined);
  return resolved;
}
