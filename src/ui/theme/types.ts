// Adapted from pingdotgg/t3code packages/shared/src/themePalettes.ts and themeFile.ts
// at 76143fe6955ccdf69291a425d65910d0c06019c3 (MIT License; see NOTICE and ATTRIBUTION.md).
// Pure types and constants (zero DOM or generated JSON imports) so `nuocad/ui` declarations can re-export them.

export type ThemeAppearance = "light" | "dark";

export const THEME_FILE_VERSION = 1 as const;
export const THEME_CSS_MAX_LENGTH = 100_000;

/** All 61 semantic UI color roles shared with T3 Code so future chat components and imported T3 themes work seamlessly. */
export const THEME_COLOR_ROLES = [
  "canvas",
  "chrome",
  "toolbar",
  "toolbarForeground",
  "toolbarBorder",
  "toolbarControl",
  "toolbarControlForeground",
  "toolbarControlHover",
  "surface",
  "surfaceRaised",
  "surfaceOverlay",
  "text",
  "textMuted",
  "border",
  "input",
  "focus",
  "accent",
  "accentForeground",
  "secondary",
  "secondaryForeground",
  "muted",
  "mutedForeground",
  "placeholder",
  "secondaryLabel",
  "iconMuted",
  "error",
  "errorForeground",
  "errorSurface",
  "warning",
  "warningForeground",
  "warningSurface",
  "update",
  "updateForeground",
  "updateSurface",
  "accentSurface",
  "accentSurfaceForeground",
  "messageSurface",
  "messageForeground",
  "messageAction",
  "messageActionForeground",
  "messageActionHover",
  "codeBackground",
  "codeForeground",
  "searchMatchBackground",
  "searchMatchForeground",
  "searchMatchActiveBackground",
  "searchMatchActiveForeground",
  "sidebar",
  "sidebarForeground",
  "sidebarMutedForeground",
  "sidebarControlSurface",
  "sidebarRowHover",
  "sidebarRowActive",
  "sidebarRowSelected",
  "sidebarBorder",
  "terminalBackground",
  "terminalForeground",
  "terminalCursor",
  "terminalSelection",
  "terminalScrollbar",
  "terminalScrollbarHover",
] as const;

export type ThemeColorRole = (typeof THEME_COLOR_ROLES)[number];
export type ThemeColors = Readonly<Record<ThemeColorRole, string>>;
export type ThemeColorOverrides = Readonly<Partial<Record<ThemeColorRole, string>>>;
export type ThemeVariants = Readonly<Partial<Record<ThemeAppearance, ThemeColors>>>;
export type ThemeVariantOverrides = Readonly<Partial<Record<ThemeAppearance, ThemeColorOverrides>>>;

export type ThemeSyntax = Readonly<
  Record<
    string,
    Readonly<{ color?: string; font_style?: "italic" | "normal"; font_weight?: 400 | 700 }>
  >
>;

/** Optional CAD viewport/sketch token overrides a theme may specify (Decision 2 of 2026-12-21-t3-ui-stack-and-themes.md). */
export interface CadTokenOverrides {
  readonly viewport_top?: string;
  readonly viewport_bottom?: string;
  readonly body?: string;
  readonly body_edge?: string;
  readonly sketch?: string;
  readonly sketch_fixed?: string;
  readonly sketch_locked?: string;
  readonly sketch_projected?: string;
  readonly sketch_point?: string;
  readonly sketch_point_free?: string;
  readonly sketch_accent?: string;
  readonly dimension?: string;
  readonly grid?: string;
  readonly grid_major?: string;
  readonly rubber_band?: string;
  readonly manipulator?: string;
  readonly preview_add?: string;
  readonly preview_cut?: string;
  readonly preview_new?: string;
  readonly preview_sketch?: string;
  readonly accent?: string;
  readonly accent_soft?: string;
}

export const CAD_TOKEN_OVERRIDE_KEYS: readonly (keyof CadTokenOverrides)[] = [
  "viewport_top",
  "viewport_bottom",
  "body",
  "body_edge",
  "sketch",
  "sketch_fixed",
  "sketch_locked",
  "sketch_projected",
  "sketch_point",
  "sketch_point_free",
  "sketch_accent",
  "dimension",
  "grid",
  "grid_major",
  "rubber_band",
  "manipulator",
  "preview_add",
  "preview_cut",
  "preview_new",
  "preview_sketch",
  "accent",
  "accent_soft",
];

export type ThemeSource = "builtin" | "custom" | "host";

export interface ThemeDefinition {
  readonly id: string;
  readonly label: string;
  readonly appearance: ThemeAppearance;
  readonly colors: ThemeColors;
  readonly variants?: ThemeVariants;
  readonly syntax?: Readonly<Partial<Record<ThemeAppearance, ThemeSyntax>>>;
  readonly css?: string;
  readonly cad?: CadTokenOverrides;
  readonly source?: ThemeSource;
}

/** T3 Code v1 JSON theme file format, extended with optional `cad` overrides for NuoCAD. */
export interface ThemeFile {
  readonly version: typeof THEME_FILE_VERSION;
  readonly id: string;
  readonly name: string;
  readonly appearance: ThemeAppearance;
  readonly colors: ThemeColorOverrides;
  readonly variants?: ThemeVariantOverrides;
  readonly syntax?: ThemeDefinition["syntax"];
  readonly css?: string;
  readonly cad?: CadTokenOverrides;
}
