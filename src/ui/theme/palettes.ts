// Adapted from pingdotgg/t3code packages/shared/src/themePalettes.ts at 76143fe6955ccdf69291a425d65910d0c06019c3
// (MIT License; see NOTICE and ATTRIBUTION.md).
// Built-in themes for NuoCAD (zero T3 branding or trademarks).

import { createVividThemeColors } from "./colors.js";
import type { ThemeAppearance, ThemeColorRole, ThemeColors, ThemeDefinition } from "./types.js";

export const DEFAULT_THEME_ID = "nuocad" as const;

export const BUILT_IN_THEME_IDS = ["nuocad", "neutral", "grove", "ocean", "ember", "iris"] as const;
export type BuiltInThemeId = (typeof BUILT_IN_THEME_IDS)[number];

export const RESERVED_THEME_IDS: ReadonlySet<string> = new Set([
  "system",
  "light",
  "dark",
  ...BUILT_IN_THEME_IDS,
]);

/** Neutral zinc light palette (adapted from T3 Code's standard light colors). */
export const NEUTRAL_LIGHT_COLORS: ThemeColors = {
  searchMatchBackground: "#ffde8b",
  searchMatchForeground: "#21180a",
  searchMatchActiveBackground: "#eea52b",
  searchMatchActiveForeground: "#21180a",
  canvas: "#fcfcfc",
  chrome: "#fcfcfc",
  toolbar: "#fcfcfc",
  toolbarForeground: "#27272a",
  toolbarBorder: "#e4e4e7",
  toolbarControl: "#ffffff",
  toolbarControlForeground: "#27272a",
  toolbarControlHover: "#f4f4f5",
  surface: "#ffffff",
  surfaceRaised: "#fcfcfc",
  surfaceOverlay: "#ffffff",
  text: "#27272a",
  textMuted: "#71717b",
  border: "#e4e4e7",
  input: "#d4d4d8",
  focus: "#1b4ed8",
  accent: "#1b4ed8",
  accentForeground: "#ffffff",
  secondary: "#f4f4f5",
  secondaryForeground: "#27272a",
  muted: "#f4f4f5",
  mutedForeground: "#71717b",
  placeholder: "#71717b",
  secondaryLabel: "#71717b",
  iconMuted: "#71717b",
  error: "#fb2c36",
  errorForeground: "#c10007",
  errorSurface: "#fcebec",
  warning: "#fe9a00",
  warningForeground: "#bb4d00",
  warningSurface: "#fcf4e8",
  update: "#1b4ed8",
  updateForeground: "#1b4ed8",
  updateSurface: "#e0e6f7",
  accentSurface: "#eff6ff",
  accentSurfaceForeground: "#18181b",
  messageSurface: "#f4f4f5",
  messageForeground: "#27272a",
  messageAction: "#1b4ed8",
  messageActionForeground: "#ffffff",
  messageActionHover: "#3160db",
  codeBackground: "#f4f4f5",
  codeForeground: "#27272a",
  sidebar: "#fafafa",
  sidebarForeground: "#27272a",
  sidebarMutedForeground: "#71717b",
  sidebarControlSurface: "#f4f4f5",
  sidebarRowHover: "#f4f4f5",
  sidebarRowActive: "#e4e4e7",
  sidebarRowSelected: "#dbeafe",
  sidebarBorder: "#e4e4e7",
  terminalBackground: "#fcfcfc",
  terminalForeground: "#27272a",
  terminalCursor: "#26384e",
  terminalSelection: "#d0d6dd",
  terminalScrollbar: "#d6d6d6",
  terminalScrollbarHover: "#bdbdbd",
};

/** Neutral zinc dark palette (adapted from T3 Code's standard dark colors). */
export const NEUTRAL_DARK_COLORS: ThemeColors = {
  searchMatchBackground: "#8c6c1f",
  searchMatchForeground: "#f5f5f5",
  searchMatchActiveBackground: "#eea52b",
  searchMatchActiveForeground: "#21180a",
  canvas: "#0a0a0a",
  chrome: "#0a0a0a",
  toolbar: "#0e0e10",
  toolbarForeground: "#f5f5f5",
  toolbarBorder: "#1e1e22",
  toolbarControl: "#141417",
  toolbarControlForeground: "#f5f5f5",
  toolbarControlHover: "#1c1c20",
  surface: "#121215",
  surfaceRaised: "#18181c",
  surfaceOverlay: "#1b1b20",
  text: "#f4f4f5",
  textMuted: "#8b8b95",
  border: "#222227",
  input: "#27272d",
  focus: "#346bf1",
  accent: "#346bf1",
  accentForeground: "#ffffff",
  secondary: "#18181c",
  secondaryForeground: "#f4f4f5",
  muted: "#18181c",
  mutedForeground: "#8b8b95",
  placeholder: "#71717a",
  secondaryLabel: "#8b8b95",
  iconMuted: "#8b8b95",
  error: "#fb414a",
  errorForeground: "#ff6467",
  errorSurface: "#301214",
  warning: "#fe9a00",
  warningForeground: "#ffb900",
  warningSurface: "#312108",
  update: "#346bf1",
  updateForeground: "#51a2ff",
  updateSurface: "#121b34",
  accentSurface: "#172554",
  accentSurfaceForeground: "#f5f5f5",
  messageSurface: "#16161a",
  messageForeground: "#f4f4f5",
  messageAction: "#346bf1",
  messageActionForeground: "#ffffff",
  messageActionHover: "#3061d9",
  codeBackground: "#111114",
  codeForeground: "#f4f4f5",
  sidebar: "#09090b",
  sidebarForeground: "#f1f3f7",
  sidebarMutedForeground: "#9ca3af",
  sidebarControlSurface: "#141417",
  sidebarRowHover: "#18181c",
  sidebarRowActive: "#222227",
  sidebarRowSelected: "#172554",
  sidebarBorder: "#1e1e22",
  terminalBackground: "#0a0a0a",
  terminalForeground: "#f5f5f5",
  terminalCursor: "#b4cbff",
  terminalSelection: "#343a47",
  terminalScrollbar: "#222222",
  terminalScrollbarHover: "#363636",
};

/** NuoCAD Default: refined dark/light engineering slate tuned for CAD precision and low glare. */
export const NUOCAD_THEME: ThemeDefinition = {
  id: "nuocad",
  label: "NuoCAD",
  appearance: "dark",
  source: "builtin",
  colors: {
    ...NEUTRAL_DARK_COLORS,
    canvas: "#14161b",
    chrome: "#111318",
    toolbar: "#171a21",
    toolbarBorder: "#262b36",
    toolbarControl: "#20242e",
    toolbarControlHover: "#2a303d",
    surface: "#1a1d24",
    surfaceRaised: "#20242e",
    surfaceOverlay: "#232833",
    border: "#2a303d",
    input: "#323948",
    focus: "#3b82f6",
    accent: "#3b82f6",
    secondary: "#232834",
    muted: "#1e222b",
    mutedForeground: "#98a2b3",
    textMuted: "#98a2b3",
    accentSurface: "#1d3557",
    messageSurface: "#1e222b",
    codeBackground: "#111318",
    sidebar: "#15181f",
    sidebarBorder: "#262b36",
    sidebarControlSurface: "#1e222b",
    sidebarRowHover: "#212632",
    sidebarRowActive: "#282e3c",
    sidebarRowSelected: "#1d3557",
  },
  variants: {
    light: {
      ...NEUTRAL_LIGHT_COLORS,
      canvas: "#f7f8fa",
      chrome: "#eff1f5",
      toolbar: "#f5f6f9",
      toolbarBorder: "#dde1e9",
      toolbarControl: "#ffffff",
      toolbarControlHover: "#eaedf3",
      surface: "#ffffff",
      surfaceRaised: "#f9fafc",
      surfaceOverlay: "#ffffff",
      border: "#dde1e9",
      input: "#cbd2de",
      focus: "#2563eb",
      accent: "#2563eb",
      accentSurface: "#e0ecff",
      sidebar: "#f3f5f8",
      sidebarBorder: "#dde1e9",
      sidebarRowHover: "#e9edf4",
      sidebarRowActive: "#dfe5ef",
      sidebarRowSelected: "#dbeafe",
    },
  },
};

export const NEUTRAL_THEME: ThemeDefinition = {
  id: "neutral",
  label: "Neutral",
  appearance: "dark",
  source: "builtin",
  colors: NEUTRAL_DARK_COLORS,
  variants: { light: NEUTRAL_LIGHT_COLORS },
};

export const GROVE_THEME: ThemeDefinition = {
  id: "grove",
  label: "Grove",
  appearance: "dark",
  source: "builtin",
  colors: createVividThemeColors("dark", "#1c2822", "#34d399"),
  variants: {
    light: createVividThemeColors("light", "#f4f8f5", "#0f766e"),
  },
};

export const OCEAN_THEME: ThemeDefinition = {
  id: "ocean",
  label: "Ocean",
  appearance: "dark",
  source: "builtin",
  colors: createVividThemeColors("dark", "#141f2d", "#38bdf8"),
  variants: {
    light: createVividThemeColors("light", "#f4f8fc", "#0369a1"),
  },
};

export const EMBER_THEME: ThemeDefinition = {
  id: "ember",
  label: "Ember",
  appearance: "dark",
  source: "builtin",
  colors: createVividThemeColors("dark", "#211916", "#f97316"),
  variants: {
    light: createVividThemeColors("light", "#faf6f3", "#c2410c"),
  },
};

export const IRIS_THEME: ThemeDefinition = {
  id: "iris",
  label: "Iris",
  appearance: "dark",
  source: "builtin",
  colors: createVividThemeColors("dark", "#1c1829", "#a78bfa"),
  variants: {
    light: createVividThemeColors("light", "#f7f5fc", "#6d28d9"),
  },
};

export const BUILT_IN_THEMES: readonly ThemeDefinition[] = [
  NUOCAD_THEME,
  NEUTRAL_THEME,
  GROVE_THEME,
  OCEAN_THEME,
  EMBER_THEME,
  IRIS_THEME,
];

export function getStandardThemeColors(appearance: ThemeAppearance): ThemeColors {
  return appearance === "dark" ? NUOCAD_THEME.colors : NUOCAD_THEME.variants!.light!;
}

export function getThemeColorsForMode(theme: ThemeDefinition, mode: ThemeAppearance): ThemeColors | null {
  if (theme.appearance === mode) return theme.colors;
  return theme.variants?.[mode] ?? null;
}

export function getThemeModes(theme: ThemeDefinition): readonly ThemeAppearance[] {
  return (["dark", "light"] as const).filter((m) => getThemeColorsForMode(theme, m) !== null);
}

export function themeSupportsAppearance(theme: ThemeDefinition, mode: ThemeAppearance): boolean {
  return getThemeColorsForMode(theme, mode) !== null;
}

/** T3 Code's `--app-theme-*` CSS variables mapped from each role. */
export const APP_THEME_VARIABLES: Readonly<Record<ThemeColorRole, string>> = {
  canvas: "--app-theme-canvas",
  chrome: "--app-theme-chrome",
  toolbar: "--app-theme-toolbar",
  toolbarForeground: "--app-theme-toolbar-foreground",
  toolbarBorder: "--app-theme-toolbar-border",
  toolbarControl: "--app-theme-toolbar-control",
  toolbarControlForeground: "--app-theme-toolbar-control-foreground",
  toolbarControlHover: "--app-theme-toolbar-control-hover",
  surface: "--app-theme-surface",
  surfaceRaised: "--app-theme-surface-raised",
  surfaceOverlay: "--app-theme-surface-overlay",
  text: "--app-theme-text",
  textMuted: "--app-theme-text-muted",
  border: "--app-theme-border",
  input: "--app-theme-input",
  focus: "--app-theme-focus",
  accent: "--app-theme-accent",
  accentForeground: "--app-theme-accent-foreground",
  secondary: "--app-theme-secondary",
  secondaryForeground: "--app-theme-secondary-foreground",
  muted: "--app-theme-muted",
  mutedForeground: "--app-theme-muted-foreground",
  placeholder: "--app-theme-placeholder",
  secondaryLabel: "--app-theme-secondary-label",
  iconMuted: "--app-theme-icon-muted",
  error: "--app-theme-error",
  errorForeground: "--app-theme-error-foreground",
  errorSurface: "--app-theme-error-surface",
  warning: "--app-theme-warning",
  warningForeground: "--app-theme-warning-foreground",
  warningSurface: "--app-theme-warning-surface",
  update: "--app-theme-update",
  updateForeground: "--app-theme-update-foreground",
  updateSurface: "--app-theme-update-surface",
  accentSurface: "--app-theme-accent-surface",
  accentSurfaceForeground: "--app-theme-accent-surface-foreground",
  messageSurface: "--app-theme-message-surface",
  messageForeground: "--app-theme-message-foreground",
  messageAction: "--app-theme-message-action",
  messageActionForeground: "--app-theme-message-action-foreground",
  messageActionHover: "--app-theme-message-action-hover",
  codeBackground: "--app-theme-code-background",
  codeForeground: "--app-theme-code-foreground",
  searchMatchBackground: "--app-theme-search-match-background",
  searchMatchForeground: "--app-theme-search-match-foreground",
  searchMatchActiveBackground: "--app-theme-search-match-active-background",
  searchMatchActiveForeground: "--app-theme-search-match-active-foreground",
  sidebar: "--app-theme-sidebar",
  sidebarForeground: "--app-theme-sidebar-foreground",
  sidebarMutedForeground: "--app-theme-sidebar-muted-foreground",
  sidebarControlSurface: "--app-theme-sidebar-control-surface",
  sidebarRowHover: "--app-theme-sidebar-row-hover",
  sidebarRowActive: "--app-theme-sidebar-row-active",
  sidebarRowSelected: "--app-theme-sidebar-row-selected",
  sidebarBorder: "--app-theme-sidebar-border",
  terminalBackground: "--app-theme-terminal-background",
  terminalForeground: "--app-theme-terminal-foreground",
  terminalCursor: "--app-theme-terminal-cursor",
  terminalSelection: "--app-theme-terminal-selection-background",
  terminalScrollbar: "--app-theme-terminal-scrollbar",
  terminalScrollbarHover: "--app-theme-terminal-scrollbar-hover",
};
