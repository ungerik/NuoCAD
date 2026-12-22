// The package's UI entry (`nuocad/ui`): the NuoCAD app mounted into an element of the host's page, connected to a
// runtime the host starts (`nuocad/worker`). The build extracts the app's stylesheet (imported by App.tsx, so no
// declaration names it), which the host imports as `nuocad/ui/style.css`; its rules are scoped under `.nuocad-root`, so
// the host sizes the element it mounts into (the standalone app's index.html sizes html, body and #root). NuoCAD's
// viewport and tools as components in a host's own shell are step E8
// of docs/plans/2026-11-18-extensions-mesh-assemblies.md.

export { mountNuoCAD, type MountedNuoCAD, type MountOptions } from "../ui/mount.js";
export { createVividThemeColors } from "../ui/theme/colors.js";
export { importThemeJson, parseThemeFile, parseVsCodeThemeFile, serializeThemeFile } from "../ui/theme/importers.js";
export { BUILT_IN_THEMES } from "../ui/theme/palettes.js";
export type { McpEdition, McpTutorialOptions } from "../ui/mcpTutorial.js";
export type { ThemeName } from "../ui/themeName.js";
export type { CadTokenOverrides, ThemeAppearance, ThemeColorRole, ThemeColors, ThemeDefinition, ThemeFile } from "../ui/theme/types.js";
export type { Prefs, PrefsOptions, PrefsStorage } from "../ui/prefs.js";
