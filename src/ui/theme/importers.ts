// Adapted from pingdotgg/t3code packages/shared/src/themeFile.ts at 76143fe6955ccdf69291a425d65910d0c06019c3
// (MIT License; see NOTICE and ATTRIBUTION.md).
// Parses and serializes T3 Code v1 JSON theme files (with optional NuoCAD `cad` overrides) and VS Code color themes.

import {
  createVividThemeColors,
  parseThemeColor,
  parseThemeRgbColor,
  readableThemeColorOn,
  themeColorToHex,
  themeColorToOpaqueHex,
  themeContrastRatio,
  themeOklchToRgb,
  themeRelativeLuminance,
  toCanonicalThemeColor,
} from "./colors.js";
import { getStandardThemeColors, RESERVED_THEME_IDS } from "./palettes.js";
import {
  CAD_TOKEN_OVERRIDE_KEYS,
  THEME_COLOR_ROLES,
  THEME_FILE_VERSION,
  type CadTokenOverrides,
  type ThemeAppearance,
  type ThemeColorOverrides,
  type ThemeColorRole,
  type ThemeColors,
  type ThemeDefinition,
  type ThemeFile,
  type ThemeSyntax,
  type ThemeVariants,
} from "./types.js";

const ROLE_SET: ReadonlySet<string> = new Set(THEME_COLOR_ROLES);
const CAD_KEY_SET: ReadonlySet<string> = new Set(CAD_TOKEN_OVERRIDE_KEYS);

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function isThemeAppearance(v: unknown): v is ThemeAppearance {
  return v === "light" || v === "dark";
}

export function isThemeId(v: unknown): v is string {
  return typeof v === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(v);
}

export function themeIdFromName(name: string): string {
  const slug = name
    .trim()
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  if (slug && !RESERVED_THEME_IDS.has(slug)) return slug;
  if (slug) return `${slug.slice(0, 41)}-custom`;
  // A name with no ASCII letters or digits ("Тёмная", "夜") gets an id from a hash of the name, so two such names do
  // not share one id.
  return `theme-${nameHash(name.trim().normalize("NFC"))}`;
}

/** A short stable hash of `text` (32-bit FNV-1a, base 36). */
function nameHash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36);
}

function parseColorOverrides(raw: unknown): { ok: true; overrides: ThemeColorOverrides } | { ok: false; error: string } {
  if (!isRecord(raw)) return { ok: false, error: "Theme colors must be a JSON object." };
  const overrides: Partial<Record<ThemeColorRole, string>> = {};
  for (const [key, val] of Object.entries(raw)) {
    if (!ROLE_SET.has(key)) continue;
    const canonical = toCanonicalThemeColor(val);
    if (!canonical) return { ok: false, error: `Invalid CSS color for role "${key}".` };
    overrides[key as ThemeColorRole] = canonical;
  }
  return { ok: true, overrides };
}

function parseCadOverrides(
  raw: unknown,
): { ok: true; cad: CadTokenOverrides | undefined } | { ok: false; error: string } {
  if (raw === undefined) return { ok: true, cad: undefined };
  if (!isRecord(raw)) return { ok: false, error: "Theme `cad` overrides must be a JSON object." };
  const cad: Record<string, string> = {};
  for (const [key, val] of Object.entries(raw)) {
    if (!CAD_KEY_SET.has(key)) continue;
    // A translucent override keeps its alpha (`#rrggbbaa`): resolveCadTokens (src/ui/theme.ts) composites it over the
    // canvas of the appearance shown, which differs between a theme's light and dark variants.
    const hex = typeof val === "string" ? themeColorToHex(val) : null;
    if (!hex) return { ok: false, error: `Invalid CSS color for CAD token "${key}".` };
    cad[key] = hex;
  }
  return { ok: true, cad: Object.keys(cad).length > 0 ? (cad as CadTokenOverrides) : undefined };
}

/** The most syntax entries kept per appearance, and the longest token name: a theme file may be 1 MB, and the syntax
 *  block is stored with the theme and parsed again at every load. */
const SYNTAX_MAX_ENTRIES = 256;
const SYNTAX_TOKEN_MAX_LENGTH = 128;

function parseSyntax(raw: unknown): ThemeDefinition["syntax"] {
  if (!isRecord(raw)) return undefined;
  const syntax: Partial<Record<ThemeAppearance, ThemeSyntax>> = {};
  for (const appearance of ["light", "dark"] as const) {
    const block = raw[appearance];
    if (!isRecord(block)) continue;
    const entries: Record<string, ThemeSyntax[string]> = {};
    let kept = 0;
    for (const [token, val] of Object.entries(block)) {
      if (kept >= SYNTAX_MAX_ENTRIES) break;
      if (!isRecord(val) || token.length > SYNTAX_TOKEN_MAX_LENGTH) continue;
      const entry: { color?: string; font_style?: "italic" | "normal"; font_weight?: 400 | 700 } = {};
      if (typeof val["color"] === "string" && /^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i.test(val["color"])) {
        entry.color = val["color"];
      }
      if (val["font_style"] === "italic" || val["font_style"] === "normal") entry.font_style = val["font_style"];
      if (val["font_weight"] === 400 || val["font_weight"] === 700) entry.font_weight = val["font_weight"];
      if (Object.keys(entry).length > 0) {
        entries[token] = entry;
        kept += 1;
      }
    }
    if (Object.keys(entries).length > 0) syntax[appearance] = entries;
  }
  return Object.keys(syntax).length > 0 ? syntax : undefined;
}

function completeColors(appearance: ThemeAppearance, overrides: ThemeColorOverrides): ThemeColors {
  const base =
    overrides.canvas || overrides.accent
      ? createVividThemeColors(
          appearance,
          overrides.canvas ?? getStandardThemeColors(appearance).canvas,
          overrides.accent ?? getStandardThemeColors(appearance).accent,
        )
      : getStandardThemeColors(appearance);
  return { ...base, ...overrides };
}

export type ThemeImportResult =
  | {
      readonly ok: true;
      readonly theme: ThemeDefinition;
      /** The file had a `css` field, which was left out: a theme from a file keeps its colours only. */
      readonly cssIgnored?: true;
    }
  | { readonly ok: false; readonly error: string };

/** Parses a T3 Code v1 JSON theme file (also supporting NuoCAD's optional `cad` overrides). A file's `css` is
 *  ignored, never stored or applied (owner decision, 2026-12-21): free-form CSS from a file could hide or cover the
 *  app, so only host themes (mountNuoCAD's `themes`, given by the embedding page) carry CSS. This covers themes stored
 *  by an earlier version with CSS too, as they are read back through here. */
export function parseThemeFile(raw: unknown): ThemeImportResult {
  if (!isRecord(raw)) return { ok: false, error: "Theme file must be a JSON object." };
  if (raw["version"] !== THEME_FILE_VERSION) {
    return { ok: false, error: `Unsupported theme file version (expected ${THEME_FILE_VERSION}).` };
  }
  const rawName = typeof raw["name"] === "string" ? raw["name"].trim() : typeof raw["label"] === "string" ? raw["label"].trim() : "";
  if (!rawName || rawName.length > 48) return { ok: false, error: "Theme `name` must be 1–48 characters." };
  const rawId = typeof raw["id"] === "string" ? raw["id"].trim() : themeIdFromName(rawName);
  const id = isThemeId(rawId) && !RESERVED_THEME_IDS.has(rawId) ? rawId : themeIdFromName(rawName);
  const appearance = isThemeAppearance(raw["appearance"]) ? raw["appearance"] : "dark";

  const parsedColors = parseColorOverrides(raw["colors"]);
  if (!parsedColors.ok) return parsedColors;
  const colors = completeColors(appearance, parsedColors.overrides);

  let variants: ThemeVariants | undefined;
  if (raw["variants"] !== undefined) {
    if (!isRecord(raw["variants"])) return { ok: false, error: "Theme `variants` must be an object." };
    const next: Partial<Record<ThemeAppearance, ThemeColors>> = {};
    for (const mode of ["light", "dark"] as const) {
      if (raw["variants"][mode] === undefined) continue;
      const vParsed = parseColorOverrides(raw["variants"][mode]);
      if (!vParsed.ok) return vParsed;
      next[mode] = completeColors(mode, vParsed.overrides);
    }
    if (Object.keys(next).length > 0) variants = next;
  }

  const rawCss = raw["css"];
  const cssIgnored = typeof rawCss === "string" ? rawCss.trim() !== "" : rawCss !== undefined && rawCss !== null;

  const parsedCad = parseCadOverrides(raw["cad"]);
  if (!parsedCad.ok) return parsedCad;
  const syntax = parseSyntax(raw["syntax"]);

  return {
    ok: true,
    theme: {
      id,
      label: rawName,
      appearance,
      colors,
      ...(variants ? { variants } : {}),
      ...(syntax ? { syntax } : {}),
      ...(parsedCad.cad ? { cad: parsedCad.cad } : {}),
      source: "custom",
    },
    ...(cssIgnored ? { cssIgnored: true as const } : {}),
  };
}

/** Strips JSONC comments (`//`, `/* ... *\/`) and trailing commas so standard VS Code theme files parse cleanly. */
export function stripJsonc(text: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    const next = text[i + 1];
    if (inString) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      i += 1;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < text.length && text[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i += 1;
      i += 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  // Strip trailing commas outside string literals so ",}" or ",]" inside strings stay untouched.
  let clean = "";
  let inStr = false;
  let esc = false;
  for (let j = 0; j < out.length; j += 1) {
    const ch = out[j]!;
    if (inStr) {
      clean += ch;
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      clean += ch;
      continue;
    }
    if (ch === ",") {
      let k = j + 1;
      while (k < out.length && /\s/.test(out[k]!)) k += 1;
      if (out[k] === "}" || out[k] === "]") continue;
    }
    clean += ch;
  }
  return clean;
}

function firstValidColor(colors: Record<string, unknown>, keys: readonly string[], minAlpha = 0): string | undefined {
  for (const key of keys) {
    const val = colors[key];
    const parsed = parseThemeColor(val);
    if (!parsed || parsed.alpha < minAlpha) continue;
    const canonical = toCanonicalThemeColor(val);
    if (canonical) return canonical;
  }
  return undefined;
}

/** The least contrast of the accent on the selected sidebar row an imported VS Code theme keeps (3:1, WCAG's for
 *  large or bold text: the selected Preferences page is 12.5 px semibold). */
const SELECTED_ROW_MIN_CONTRAST = 3;

/** Parses a VS Code / OpenVSX color-theme JSON object and maps workbench colors into T3 Code's 61 roles. */
export function parseVsCodeThemeFile(raw: unknown, fallbackName = "VS Code Theme"): ThemeImportResult {
  if (!isRecord(raw)) return { ok: false, error: "VS Code theme must be a JSON object." };
  const colorsMap = raw["colors"];
  if (!isRecord(colorsMap)) {
    return { ok: false, error: "VS Code theme must include a `colors` object." };
  }

  const label =
    (typeof raw["name"] === "string" && raw["name"].trim()) ||
    (typeof raw["label"] === "string" && raw["label"].trim()) ||
    fallbackName.trim() ||
    "VS Code Theme";

  const editorBg = firstValidColor(colorsMap, ["editor.background", "workbench.background", "sideBar.background"], 0.5);
  if (!editorBg) {
    return { ok: false, error: "VS Code theme must specify an opaque `editor.background` (or `sideBar.background`)." };
  }

  let appearance: ThemeAppearance;
  if (raw["type"] === "light" || raw["type"] === "hcLight") appearance = "light";
  else if (raw["type"] === "dark" || raw["type"] === "hcDark" || raw["type"] === "hc") appearance = "dark";
  else {
    const parsed = parseThemeColor(editorBg);
    const lum = parsed ? themeRelativeLuminance(themeOklchToRgb(parsed.color)) : 0;
    appearance = lum < 0.179 ? "dark" : "light";
  }

  const accent =
    firstValidColor(colorsMap, [
      "button.background",
      "focusBorder",
      "activityBarBadge.background",
      "textLink.foreground",
      "statusBar.background",
    ]) ?? (appearance === "dark" ? "#3b82f6" : "#2563eb");

  const derived = createVividThemeColors(appearance, editorBg, accent);
  const pick = (...keys: string[]) => firstValidColor(colorsMap, keys);

  const overrides: Partial<Record<ThemeColorRole, string>> = {};
  const set = (role: ThemeColorRole, val: string | undefined) => {
    if (val) overrides[role] = val;
  };

  set("canvas", editorBg);
  set("chrome", pick("titleBar.activeBackground", "activityBar.background", "editorGroupHeader.tabsBackground"));
  set("toolbar", pick("titleBar.activeBackground", "editorGroupHeader.tabsBackground", "sideBar.background"));
  set("toolbarForeground", pick("titleBar.activeForeground", "foreground", "editor.foreground"));
  set("toolbarBorder", pick("titleBar.border", "panel.border", "sideBar.border"));
  set("surface", pick("editorWidget.background", "sideBar.background", "editor.background"));
  set("surfaceRaised", pick("editorWidget.background", "dropdown.background", "menu.background"));
  set("surfaceOverlay", pick("menu.background", "quickInput.background", "editorHoverWidget.background", "editorWidget.background"));
  const mutedText = pick("descriptionForeground", "editorLineNumber.foreground", "tab.inactiveForeground");
  set("text", pick("editor.foreground", "foreground"));
  set("textMuted", mutedText);
  set("mutedForeground", mutedText);
  set("placeholder", mutedText);
  set("secondaryLabel", mutedText);
  set("iconMuted", mutedText);
  set("border", pick("panel.border", "editorWidget.border", "sideBar.border", "contrastBorder"));
  set("input", pick("input.border", "dropdown.border", "panel.border"));
  set("focus", pick("focusBorder", "button.background"));
  set("accent", accent);
  set("accentForeground", pick("button.foreground", "activityBarBadge.foreground"));
  set("secondary", pick("button.secondaryBackground", "input.background", "dropdown.background"));
  set("secondaryForeground", pick("button.secondaryForeground", "input.foreground", "foreground"));
  set("error", pick("editorError.foreground", "errorForeground", "list.errorForeground"));
  set("errorForeground", pick("errorForeground", "editorError.foreground"));
  set("warning", pick("editorWarning.foreground", "list.warningForeground"));
  set("warningForeground", pick("editorWarning.foreground", "list.warningForeground"));
  set("codeBackground", pick("textCodeBlock.background", "editor.background"));
  set("codeForeground", pick("editor.foreground", "foreground"));
  set("sidebar", pick("sideBar.background", "activityBar.background"));
  set("sidebarForeground", pick("sideBar.foreground", "foreground"));
  set("sidebarMutedForeground", pick("sideBarSectionHeader.foreground", "descriptionForeground"));
  set("sidebarBorder", pick("sideBar.border", "panel.border"));
  set("sidebarRowHover", pick("list.hoverBackground"));
  set("sidebarRowActive", pick("list.activeSelectionBackground", "list.inactiveSelectionBackground"));
  set("sidebarRowSelected", pick("list.activeSelectionBackground"));
  set("terminalBackground", pick("terminal.background", "panel.background", "editor.background"));
  set("terminalForeground", pick("terminal.foreground", "editor.foreground", "foreground"));
  set("terminalCursor", pick("terminalCursor.foreground", "editorCursor.foreground"));
  set("terminalSelection", pick("terminal.selectionBackground", "editor.selectionBackground"));

  // Ensure readable contrast on sidebar, muted and label text if the VS Code theme omitted them or gave low-contrast or
  // translucent values. A translucent surface is measured as it shows, over the canvas behind it; dialog field labels
  // (secondaryLabel, dialogs.css .lbl) sit on the popover surface (surfaceOverlay).
  const finalColors: ThemeColors = { ...derived, ...overrides };
  const readable = (color: string, surface: string) =>
    toCanonicalThemeColor(readableThemeColorOn(color, surface, 4.5, finalColors.canvas));
  const checkedSidebarFg = readable(finalColors.sidebarForeground, finalColors.sidebar);
  const checkedMutedFg = readable(finalColors.mutedForeground, finalColors.muted);
  const checkedTextMuted = readable(finalColors.textMuted, finalColors.canvas);
  const checkedSecondaryLabel = readable(finalColors.secondaryLabel, finalColors.surfaceOverlay);
  const safeColors: ThemeColors = {
    ...finalColors,
    ...(checkedSidebarFg ? { sidebarForeground: checkedSidebarFg } : {}),
    ...(checkedMutedFg ? { mutedForeground: checkedMutedFg } : {}),
    ...(checkedTextMuted ? { textMuted: checkedTextMuted } : {}),
    ...(checkedSecondaryLabel ? { secondaryLabel: checkedSecondaryLabel } : {}),
  };
  // The selected Preferences page (dialogs.css .prefs-page.on) draws the accent on sidebarRowSelected; VS Code themes
  // often give list.activeSelectionBackground and button.background the same blue, which would hide that text. Such a
  // selection fill gives way to the derived one, which is built around the accent.
  const backdrop = parseThemeRgbColor(safeColors.canvas, appearance === "dark" ? { r: 20, g: 21, b: 25 } : { r: 252, g: 252, b: 252 });
  const contrastOn = (fg: string, bg: string) => {
    const bgHex = themeColorToOpaqueHex(bg, backdrop);
    const fgHex = bgHex ? themeColorToOpaqueHex(fg, parseThemeRgbColor(bgHex, backdrop)) : null;
    return fgHex && bgHex ? themeContrastRatio(parseThemeRgbColor(fgHex, backdrop), parseThemeRgbColor(bgHex, backdrop)) : 0;
  };
  const colors: ThemeColors =
    contrastOn(safeColors.accent, safeColors.sidebarRowSelected) < SELECTED_ROW_MIN_CONTRAST
      ? { ...safeColors, sidebarRowSelected: derived.sidebarRowSelected }
      : safeColors;

  return {
    ok: true,
    theme: {
      id: themeIdFromName(label),
      label: label.slice(0, 48),
      appearance,
      colors,
      source: "custom",
    },
  };
}

/** Auto-detects and parses either a T3 Code v1 theme JSON or a VS Code / OpenVSX color-theme JSON/JSONC file. */
export function importThemeJson(text: string, fallbackName?: string): ThemeImportResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripJsonc(text));
  } catch (err) {
    return { ok: false, error: `Invalid JSON: ${err instanceof Error ? err.message : String(err)}` };
  }
  if (!isRecord(parsed)) return { ok: false, error: "Theme file must contain a JSON object." };
  if (parsed["version"] === THEME_FILE_VERSION) return parseThemeFile(parsed);
  if (isRecord(parsed["colors"])) {
    const keys = Object.keys(parsed["colors"]);
    const looksVsCode = keys.some((k) => k.includes(".")) || "tokenColors" in parsed || "type" in parsed;
    if (looksVsCode) return parseVsCodeThemeFile(parsed, fallbackName);
  }
  return parseThemeFile(parsed);
}

/** The canonical text of a theme: serialized, parsed again and serialized, which is the form a theme takes once it is
 *  stored and read back (parsing completes and canonicalizes its colours). Two themes are the same when their keys are,
 *  whichever of them came from storage. */
const themeKeys = new WeakMap<ThemeDefinition, string>();
export function themeFileKey(theme: ThemeDefinition): string {
  const known = themeKeys.get(theme);
  if (known !== undefined) return known;
  const parsed = parseThemeFile(serializeThemeFile(theme));
  const key = JSON.stringify(serializeThemeFile(parsed.ok ? { ...parsed.theme, id: theme.id } : theme));
  themeKeys.set(theme, key);
  return key;
}

/** Whether `a` and `b` are the same theme file (both absent counts as the same). */
export function sameThemeFile(a: ThemeDefinition | undefined, b: ThemeDefinition | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return themeFileKey(a) === themeFileKey(b);
}

/** Serializes any ThemeDefinition into a T3 Code v1 compatible JSON theme file. */
export function serializeThemeFile(theme: ThemeDefinition): ThemeFile {
  return {
    version: THEME_FILE_VERSION,
    id: theme.id,
    name: theme.label,
    appearance: theme.appearance,
    colors: theme.colors,
    ...(theme.variants ? { variants: theme.variants } : {}),
    ...(theme.syntax ? { syntax: theme.syntax } : {}),
    ...(theme.css ? { css: theme.css } : {}),
    ...(theme.cad ? { cad: theme.cad } : {}),
  };
}
