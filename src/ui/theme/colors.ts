// Adapted from pingdotgg/t3code packages/shared/src/themeColors.ts at 76143fe6955ccdf69291a425d65910d0c06019c3
// (MIT License; see NOTICE and ATTRIBUTION.md).
// Zero-dependency CSS color parser (hex, rgb/rgba, hsl/hsla, oklch) and OKLCH gamut/contrast derivation.

import {
  THEME_COLOR_ROLES,
  type ThemeAppearance,
  type ThemeColorRole,
  type ThemeColors,
} from "./types.js";

export interface ThemeRgbColor {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

export interface ThemeOklch {
  readonly L: number;
  readonly C: number;
  readonly h: number;
}

export interface ParsedThemeColor {
  readonly color: ThemeOklch;
  readonly alpha: number;
}

export const THEME_WHITE_FOREGROUND: ThemeRgbColor = { r: 255, g: 255, b: 255 };
export const THEME_BLACK_FOREGROUND: ThemeRgbColor = { r: 0, g: 0, b: 0 };
const THEME_LIGHT_FOREGROUND: ThemeRgbColor = { r: 250, g: 250, b: 252 };
const THEME_DARK_FOREGROUND: ThemeRgbColor = { r: 24, g: 24, b: 27 };

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function srgbChannelToLinear(channel: number): number {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function linearChannelToSrgb(channel: number, round = true): number {
  const c = channel <= 0.0031308 ? channel * 12.92 : 1.055 * channel ** (1 / 2.4) - 0.055;
  const srgb = clamp(c, 0, 1) * 255;
  return round ? Math.round(srgb) : srgb;
}

export function themeRgbToOklch(color: ThemeRgbColor): ThemeOklch {
  const r = srgbChannelToLinear(color.r);
  const g = srgbChannelToLinear(color.g);
  const b = srgbChannelToLinear(color.b);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const bb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return { L: clamp(L, 0, 1), C: Math.max(0, Math.hypot(a, bb)), h: ((Math.atan2(bb, a) * 180) / Math.PI + 360) % 360 };
}

function oklchToRgbUnclamped({ L, C, h }: ThemeOklch): { r: number; g: number; b: number } {
  const hr = (h * Math.PI) / 180;
  const a = C * Math.cos(hr);
  const bb = C * Math.sin(hr);
  const l = (L + 0.3963377774 * a + 0.2158037573 * bb) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * bb) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * bb) ** 3;
  return {
    r: 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    g: -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    b: -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  };
}

export function mapThemeOklchToSrgbGamut(color: ThemeOklch): ThemeOklch {
  const isInGamut = (C: number) => {
    const linear = oklchToRgbUnclamped({ ...color, C });
    return [linear.r, linear.g, linear.b].every((ch) => ch >= -0.0001 && ch <= 1.0001);
  };
  if (isInGamut(color.C)) return color;
  let low = 0;
  let high = color.C;
  for (let i = 0; i < 20; i += 1) {
    const mid = (low + high) / 2;
    if (isInGamut(mid)) low = mid;
    else high = mid;
  }
  return { ...color, C: low };
}

export function themeOklchToRgb(color: ThemeOklch, round = true): ThemeRgbColor {
  const linear = oklchToRgbUnclamped(mapThemeOklchToSrgbGamut(color));
  return {
    r: linearChannelToSrgb(linear.r, round),
    g: linearChannelToSrgb(linear.g, round),
    b: linearChannelToSrgb(linear.b, round),
  };
}

export function formatThemeColorNumber(value: number, precision: number): string {
  const rounded = Math.abs(value) < 10 ** -precision / 2 ? 0 : value;
  return rounded.toFixed(precision).replace(/(?:\.0+|(?:(\.[0-9]*?)0+))$/, "$1");
}

export function formatOklchThemeColor(color: ThemeOklch, alpha = 1): string {
  const normalizedHue = color.C < 0.0000005 ? 0 : ((color.h % 360) + 360) % 360;
  const body = `${formatThemeColorNumber(color.L, 6)} ${formatThemeColorNumber(color.C, 6)} ${formatThemeColorNumber(normalizedHue, 3)}`;
  return alpha < 1 ? `oklch(${body} / ${formatThemeColorNumber(alpha, 4)})` : `oklch(${body})`;
}

export function themeRgbToHexColor(color: ThemeRgbColor): string {
  return `#${[color.r, color.g, color.b]
    .map((ch) => Math.round(clamp(ch, 0, 255)).toString(16).padStart(2, "0"))
    .join("")}`;
}

export function themeOklchToThemeColor(color: ThemeOklch, alpha = 1): string {
  return formatOklchThemeColor(mapThemeOklchToSrgbGamut(color), alpha);
}

export function themeRgbToThemeColor(color: ThemeRgbColor, alpha = 1): string {
  return formatOklchThemeColor(themeRgbToOklch(color), alpha);
}

// A whole CSS <number> token: `12`, `-.5`, `1e3`. Number.parseFloat would take `12px` or `0.5garbage` by its prefix.
const NUMBER_TOKEN = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

/** `text` as a number when it is a whole number token, else NaN. */
function cssNumber(text: string): number {
  return NUMBER_TOKEN.test(text) ? Number(text) : Number.NaN;
}

/** A number, or a percentage scaled so that 100% is `full`; NaN for anything else. */
function cssNumberOrPercent(text: string, full: number): number {
  return text.endsWith("%") ? (cssNumber(text.slice(0, -1)) / 100) * full : cssNumber(text);
}

function parseAlpha(raw: string | undefined): number | null {
  if (raw === undefined) return 1;
  const s = raw.trim().toLowerCase();
  if (s === "none") return 0;
  const n = cssNumberOrPercent(s, 1);
  return Number.isFinite(n) ? clamp(n, 0, 1) : null;
}

function parseAngle(raw: string): number | null {
  const s = raw.trim().toLowerCase();
  if (s === "none") return 0;
  // One way to match each number (no overlapping digit repetitions), so a long malformed angle fails in linear time.
  const m = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))(deg|rad|grad|turn)?$/.exec(s);
  if (!m) return null;
  const n = Number.parseFloat(m[1]!);
  if (!Number.isFinite(n)) return null;
  switch (m[2]) {
    case "rad":
      return (n * 180) / Math.PI;
    case "grad":
      return n * 0.9;
    case "turn":
      return n * 360;
    default:
      return n;
  }
}

function hslToRgb(h: number, s: number, l: number): ThemeRgbColor {
  const hue = ((h % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = l - c / 2;
  let r = 0;
  let g = 0;
  let b = 0;
  if (hue < 60) [r, g, b] = [c, x, 0];
  else if (hue < 120) [r, g, b] = [x, c, 0];
  else if (hue < 180) [r, g, b] = [0, c, x];
  else if (hue < 240) [r, g, b] = [0, x, c];
  else if (hue < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return { r: (r + m) * 255, g: (g + m) * 255, b: (b + m) * 255 };
}

function splitColorArgs(body: string): { readonly channels: readonly [string, string, string]; readonly alphaRaw: string | undefined } | null {
  if (body.includes(",")) {
    const parts = body.split(",").map((p) => p.trim());
    if (parts.length !== 3 && parts.length !== 4) return null;
    return { channels: [parts[0]!, parts[1]!, parts[2]!], alphaRaw: parts[3] };
  }
  const slashParts = body.split("/");
  if (slashParts.length > 2) return null;
  const [channelsPart, a] = slashParts;
  const channels = (channelsPart ?? "").trim().split(/\s+/).filter(Boolean);
  if (channels.length !== 3) return null;
  return { channels: [channels[0]!, channels[1]!, channels[2]!], alphaRaw: a };
}

/** The longest colour string parsed: the longest literal colour (`oklch(0.123456 0.123456 123.456 / 0.1234)`, or an
 *  rgba() with percentages) is well under it, and a theme file of up to 1 MB never reaches the regexes with more. */
const THEME_COLOR_MAX_LENGTH = 128;

/** Parses literal CSS colors: #rgb, #rgba, #rrggbb, #rrggbbaa, rgb(), rgba(), hsl(), hsla(), oklch(), transparent. */
export function parseThemeColor(value: unknown): ParsedThemeColor | null {
  if (typeof value !== "string" || value.length > THEME_COLOR_MAX_LENGTH) return null;
  const input = value.trim();
  if (!input) return null;
  const lower = input.toLowerCase();
  if (lower === "transparent") return { color: { L: 0, C: 0, h: 0 }, alpha: 0 };
  if (lower === "black") return { color: { L: 0, C: 0, h: 0 }, alpha: 1 };
  if (lower === "white") return { color: { L: 1, C: 0, h: 0 }, alpha: 1 };

  if (input.startsWith("#")) {
    const hex = input.slice(1);
    if (/^[0-9a-f]{3,4}$/i.test(hex)) {
      const r = Number.parseInt(hex[0]! + hex[0]!, 16);
      const g = Number.parseInt(hex[1]! + hex[1]!, 16);
      const b = Number.parseInt(hex[2]! + hex[2]!, 16);
      const a = hex.length === 4 ? Number.parseInt(hex[3]! + hex[3]!, 16) / 255 : 1;
      return { color: themeRgbToOklch({ r, g, b }), alpha: a };
    }
    if (/^[0-9a-f]{6}(?:[0-9a-f]{2})?$/i.test(hex)) {
      const r = Number.parseInt(hex.slice(0, 2), 16);
      const g = Number.parseInt(hex.slice(2, 4), 16);
      const b = Number.parseInt(hex.slice(4, 6), 16);
      const a = hex.length === 8 ? Number.parseInt(hex.slice(6, 8), 16) / 255 : 1;
      return { color: themeRgbToOklch({ r, g, b }), alpha: a };
    }
    return null;
  }

  const fnMatch = /^(oklch|rgba?|hsla?)\(([^)]+)\)$/i.exec(input);
  if (!fnMatch) return null;
  const fn = fnMatch[1]!.toLowerCase();
  const body = fnMatch[2]!.trim();

  if (fn === "oklch") {
    const slashParts = body.split("/");
    if (slashParts.length > 2) return null;
    const [channelsPart, alphaPart] = slashParts;
    const parts = (channelsPart ?? "").trim().split(/\s+/).filter(Boolean);
    if (parts.length !== 3) return null;
    const rawL = parts[0]!.toLowerCase();
    const rawC = parts[1]!.toLowerCase();
    const rawH = parts[2]!;
    const L = rawL === "none" ? 0 : cssNumberOrPercent(rawL, 1);
    const C = rawC === "none" ? 0 : cssNumberOrPercent(rawC, 0.4);
    const h = parseAngle(rawH);
    const alpha = parseAlpha(alphaPart);
    if (!Number.isFinite(L) || !Number.isFinite(C) || h === null || alpha === null) return null;
    return { color: { L: clamp(L, 0, 1), C: Math.max(0, C), h: ((h % 360) + 360) % 360 }, alpha };
  }

  if (fn === "rgb" || fn === "rgba") {
    const split = splitColorArgs(body);
    if (!split) return null;
    const { channels, alphaRaw } = split;
    const parseCh = (s: string) => (s.toLowerCase() === "none" ? 0 : cssNumberOrPercent(s, 255));
    const r = parseCh(channels[0]);
    const g = parseCh(channels[1]);
    const b = parseCh(channels[2]);
    const alpha = parseAlpha(alphaRaw);
    if (![r, g, b].every(Number.isFinite) || alpha === null) return null;
    return { color: themeRgbToOklch({ r: clamp(r, 0, 255), g: clamp(g, 0, 255), b: clamp(b, 0, 255) }), alpha };
  }

  if (fn === "hsl" || fn === "hsla") {
    const split = splitColorArgs(body);
    if (!split) return null;
    const { channels, alphaRaw } = split;
    const h = parseAngle(channels[0]);
    const s = cssNumberOrPercent(channels[1], 1);
    const l = cssNumberOrPercent(channels[2], 1);
    const alpha = parseAlpha(alphaRaw);
    if (h === null || !Number.isFinite(s) || !Number.isFinite(l) || alpha === null) return null;
    return { color: themeRgbToOklch(hslToRgb(h, clamp(s, 0, 1), clamp(l, 0, 1))), alpha };
  }

  return null;
}

export function toCanonicalThemeColor(value: unknown): string | null {
  const parsed = parseThemeColor(value);
  return parsed ? formatOklchThemeColor(parsed.color, parsed.alpha) : null;
}

export function isThemeColor(value: unknown): value is string {
  return toCanonicalThemeColor(value) !== null;
}

export function themeColorToHex(value: string): string | null {
  const parsed = parseThemeColor(value);
  if (!parsed) return null;
  const opaque = themeRgbToHexColor(themeOklchToRgb(parsed.color));
  if (parsed.alpha >= 1) return opaque;
  return `${opaque}${Math.round(parsed.alpha * 255).toString(16).padStart(2, "0")}`;
}

/** Converts any CSS theme color to a strictly opaque 6-digit `#rrggbb` hex string (compositing alpha over `backdrop`
 *  when present) so Three.js `Color` and `<input type="color">` always receive a valid value. */
export function themeColorToOpaqueHex(value: string, backdrop?: ThemeRgbColor): string | null {
  const parsed = parseThemeColor(value);
  if (!parsed) return null;
  const rgb = themeOklchToRgb(parsed.color);
  if (parsed.alpha >= 1) return themeRgbToHexColor(rgb);
  const bg = backdrop ?? { r: 0, g: 0, b: 0 };
  return themeRgbToHexColor(mixThemeRgbColors(bg, rgb, parsed.alpha));
}

export function parseThemeRgbColor(value: string, fallback: ThemeRgbColor): ThemeRgbColor {
  const parsed = parseThemeColor(value);
  return parsed ? themeOklchToRgb(parsed.color) : fallback;
}

export function mixThemeRgbColors(base: ThemeRgbColor, overlay: ThemeRgbColor, amount: number): ThemeRgbColor {
  return {
    r: base.r + (overlay.r - base.r) * amount,
    g: base.g + (overlay.g - base.g) * amount,
    b: base.b + (overlay.b - base.b) * amount,
  };
}

export function themeRelativeLuminance(color: ThemeRgbColor): number {
  const lin = (ch: number) => {
    const n = ch / 255;
    return n <= 0.03928 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(color.r) + 0.7152 * lin(color.g) + 0.0722 * lin(color.b);
}

export function themeContrastRatio(a: ThemeRgbColor, b: ThemeRgbColor): number {
  const l1 = themeRelativeLuminance(a);
  const l2 = themeRelativeLuminance(b);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

export function solveOklchLightness(
  base: ThemeOklch,
  against: ReadonlyArray<ThemeRgbColor>,
  minContrast: number,
  direction: "lighter" | "darker",
): ThemeOklch {
  const contrastOf = (c: ThemeOklch) =>
    Math.min(...against.map((surface) => themeContrastRatio(themeOklchToRgb(c), surface)));
  if (contrastOf(base) >= minContrast) return base;
  let low = direction === "lighter" ? base.L : 0;
  let high = direction === "lighter" ? 1 : base.L;
  for (let i = 0; i < 18; i += 1) {
    const mid = (low + high) / 2;
    if (contrastOf({ ...base, L: mid }) >= minContrast) {
      if (direction === "lighter") high = mid;
      else low = mid;
    } else {
      if (direction === "lighter") low = mid;
      else high = mid;
    }
  }
  return { ...base, L: direction === "lighter" ? high : low };
}

export function readableThemeForeground(surface: ThemeRgbColor): string {
  const darkContrast = themeContrastRatio(THEME_DARK_FOREGROUND, surface);
  const lightContrast = themeContrastRatio(THEME_LIGHT_FOREGROUND, surface);
  return themeRgbToThemeColor(lightContrast >= darkContrast ? THEME_LIGHT_FOREGROUND : THEME_DARK_FOREGROUND);
}

/** `color` when it reads on `surface` with at least `minContrast`, else an opaque colour of its hue that does. Both
 *  are measured as they show: a translucent `color` composited over the surface (a VS Code `#ffffff00` is invisible),
 *  and a translucent `surface` composited over `backdrop` (what is behind it, the canvas; black when not given). */
export function readableThemeColorOn(color: string, surface: string, minContrast: number, backdrop?: string): string {
  const parsedColor = parseThemeColor(color);
  const parsedSurface = parseThemeColor(surface);
  if (!parsedColor || !parsedSurface) return color;
  const behind = backdrop === undefined ? THEME_BLACK_FOREGROUND : parseThemeRgbColor(backdrop, THEME_BLACK_FOREGROUND);
  const surfaceRgb = mixThemeRgbColors(behind, themeOklchToRgb(parsedSurface.color), parsedSurface.alpha);
  const shown = mixThemeRgbColors(surfaceRgb, themeOklchToRgb(parsedColor.color), parsedColor.alpha);
  if (themeContrastRatio(shown, surfaceRgb) >= minContrast) return color;
  const direction = themeRelativeLuminance(surfaceRgb) < 0.179 ? "lighter" : "darker";
  const solved = solveOklchLightness(parsedColor.color, [surfaceRgb], minContrast, direction);
  return themeRgbToHexColor(themeOklchToRgb(solved));
}

/** Derives a complete, WCAG-checked 61-role T3 Code palette from a canvas background and accent color. */
export function createVividThemeColors(
  appearance: ThemeAppearance,
  backgroundValue: string,
  accentValue: string,
): ThemeColors {
  const canvasRgb = parseThemeRgbColor(
    backgroundValue,
    appearance === "dark" ? { r: 20, g: 21, b: 25 } : { r: 252, g: 252, b: 252 },
  );
  const accentRgb = parseThemeRgbColor(accentValue, appearance === "dark" ? { r: 59, g: 130, b: 246 } : { r: 27, g: 78, b: 216 });
  const canvas = themeRgbToOklch(canvasRgb);
  const accent = themeRgbToOklch(accentRgb);
  const dark = themeRelativeLuminance(canvasRgb) < 0.179;
  const hue = accent.C < 0.02 ? canvas.h : accent.h;
  const tintC = Math.min(0.035, Math.max(0.004, accent.C * 0.18));
  const step = dark ? 1 : -1;

  const surfaceAt = (deltaL: number, chroma = tintC): ThemeOklch => ({
    L: clamp(canvas.L + step * deltaL, 0.04, 0.985),
    C: chroma,
    h: hue,
  });

  const textBase: ThemeOklch = { L: dark ? 0.95 : 0.2, C: Math.min(0.025, accent.C * 0.18), h: hue };
  const text = solveOklchLightness(textBase, [canvasRgb], 7, dark ? "lighter" : "darker");
  const textRgb = themeOklchToRgb(text);
  const mutedMix = mixThemeRgbColors(canvasRgb, textRgb, dark ? 0.62 : 0.56);
  const textMuted = solveOklchLightness(themeRgbToOklch(mutedMix), [canvasRgb], 4.5, dark ? "lighter" : "darker");

  const surface = surfaceAt(0.015);
  const surfaceRaised = surfaceAt(0.042);
  const surfaceOverlay = surfaceAt(0.065);
  const sidebar = surfaceAt(0.028, tintC * 1.15);
  const sidebarRgb = themeOklchToRgb(sidebar);
  const border = surfaceAt(dark ? 0.14 : 0.11, Math.min(0.055, accent.C * 0.28));
  const input = surfaceAt(dark ? 0.18 : 0.15, Math.min(0.065, accent.C * 0.32));
  const secondary = surfaceAt(dark ? 0.08 : 0.05, Math.min(0.07, accent.C * 0.35));
  const secondaryRgb = themeOklchToRgb(secondary);
  const muted = surfaceAt(dark ? 0.055 : 0.035, Math.min(0.05, accent.C * 0.25));
  const mutedRgb = themeOklchToRgb(muted);
  const accentSurface = surfaceAt(dark ? 0.11 : 0.07, Math.min(0.09, accent.C * 0.45));
  const accentSurfaceRgb = themeOklchToRgb(accentSurface);
  const messageSurface = surfaceAt(dark ? 0.085 : 0.055, Math.min(0.08, accent.C * 0.38));
  const messageSurfaceRgb = themeOklchToRgb(messageSurface);
  const codeBackground = surfaceAt(dark ? -0.02 : 0.03, tintC * 0.7);
  const updateSurface = surfaceAt(dark ? 0.12 : 0.08, Math.min(0.1, accent.C * 0.5));
  const toolbarControl = surfaceAt(dark ? 0.06 : 0.03, tintC);
  const toolbarControlHover = surfaceAt(dark ? 0.1 : 0.06, tintC * 1.2);

  const fgOn = (bg: ThemeRgbColor): string =>
    themeOklchToThemeColor(solveOklchLightness(textBase, [bg], 4.6, dark ? "lighter" : "darker"));

  const accentFg = readableThemeForeground(accentRgb);
  const errorBase = dark ? "#fb414a" : "#dc2626";
  const errorFgBase = dark ? "#ff6467" : "#991b1b";
  const warningBase = "#f59e0b";
  const warningFgBase = dark ? "#fbbf24" : "#92400e";
  const errorSurfRgb = mixThemeRgbColors(canvasRgb, parseThemeRgbColor(errorBase, canvasRgb), dark ? 0.16 : 0.08);
  const warnSurfRgb = mixThemeRgbColors(canvasRgb, parseThemeRgbColor(warningBase, canvasRgb), dark ? 0.16 : 0.08);

  const actionHover = { ...accent, L: clamp(accent.L + (dark ? 0.05 : -0.05), 0.2, 0.9) };
  const resolved: Record<ThemeColorRole, string> = {
    canvas: themeRgbToThemeColor(canvasRgb),
    chrome: themeRgbToThemeColor(canvasRgb),
    toolbar: themeOklchToThemeColor(surface),
    toolbarForeground: themeOklchToThemeColor(text),
    toolbarBorder: themeOklchToThemeColor(border),
    toolbarControl: themeOklchToThemeColor(toolbarControl),
    toolbarControlForeground: themeOklchToThemeColor(text),
    toolbarControlHover: themeOklchToThemeColor(toolbarControlHover),
    surface: themeOklchToThemeColor(surface),
    surfaceRaised: themeOklchToThemeColor(surfaceRaised),
    surfaceOverlay: themeOklchToThemeColor(surfaceOverlay),
    text: themeOklchToThemeColor(text),
    textMuted: themeOklchToThemeColor(textMuted),
    border: themeOklchToThemeColor(border),
    input: themeOklchToThemeColor(input),
    focus: themeRgbToThemeColor(accentRgb),
    accent: themeRgbToThemeColor(accentRgb),
    accentForeground: accentFg,
    secondary: themeOklchToThemeColor(secondary),
    secondaryForeground: fgOn(secondaryRgb),
    muted: themeOklchToThemeColor(muted),
    mutedForeground: themeOklchToThemeColor(
      solveOklchLightness(textMuted, [mutedRgb, canvasRgb], 4.5, dark ? "lighter" : "darker"),
    ),
    placeholder: themeOklchToThemeColor(textMuted),
    secondaryLabel: themeOklchToThemeColor(textMuted),
    iconMuted: themeOklchToThemeColor(textMuted),
    error: toCanonicalThemeColor(errorBase)!,
    errorForeground: themeOklchToThemeColor(
      solveOklchLightness(themeRgbToOklch(parseThemeRgbColor(errorFgBase, canvasRgb)), [errorSurfRgb], 4.6, dark ? "lighter" : "darker"),
    ),
    errorSurface: themeRgbToThemeColor(errorSurfRgb),
    warning: toCanonicalThemeColor(warningBase)!,
    warningForeground: themeOklchToThemeColor(
      solveOklchLightness(themeRgbToOklch(parseThemeRgbColor(warningFgBase, canvasRgb)), [warnSurfRgb], 4.6, dark ? "lighter" : "darker"),
    ),
    warningSurface: themeRgbToThemeColor(warnSurfRgb),
    update: themeRgbToThemeColor(accentRgb),
    updateForeground: themeOklchToThemeColor(
      solveOklchLightness(accent, [themeOklchToRgb(updateSurface)], 4.6, dark ? "lighter" : "darker"),
    ),
    updateSurface: themeOklchToThemeColor(updateSurface),
    accentSurface: themeOklchToThemeColor(accentSurface),
    accentSurfaceForeground: fgOn(accentSurfaceRgb),
    messageSurface: themeOklchToThemeColor(messageSurface),
    messageForeground: fgOn(messageSurfaceRgb),
    messageAction: themeRgbToThemeColor(accentRgb),
    messageActionForeground: accentFg,
    messageActionHover: themeOklchToThemeColor(actionHover),
    codeBackground: themeOklchToThemeColor(codeBackground),
    codeForeground: fgOn(themeOklchToRgb(codeBackground)),
    searchMatchBackground: dark ? "oklch(0.55 0.1 85)" : "oklch(0.915 0.11 85)",
    searchMatchForeground: dark ? "oklch(0.97 0 0)" : "oklch(0.22 0.03 77)",
    searchMatchActiveBackground: "oklch(0.774 0.152 74.3)",
    searchMatchActiveForeground: "oklch(0.216 0.028 77.4)",
    sidebar: themeOklchToThemeColor(sidebar),
    sidebarForeground: fgOn(sidebarRgb),
    sidebarMutedForeground: themeOklchToThemeColor(
      solveOklchLightness(textMuted, [sidebarRgb], 4.5, dark ? "lighter" : "darker"),
    ),
    sidebarControlSurface: themeOklchToThemeColor(surfaceAt(dark ? 0.07 : 0.04, tintC)),
    sidebarRowHover: themeOklchToThemeColor(surfaceAt(dark ? 0.075 : 0.055, tintC * 1.3)),
    sidebarRowActive: themeOklchToThemeColor(surfaceAt(dark ? 0.11 : 0.08, tintC * 1.5)),
    sidebarRowSelected: themeOklchToThemeColor(accentSurface),
    sidebarBorder: themeOklchToThemeColor(border),
    terminalBackground: themeRgbToThemeColor(canvasRgb),
    terminalForeground: themeOklchToThemeColor(text),
    terminalCursor: themeRgbToThemeColor(accentRgb),
    terminalSelection: themeOklchToThemeColor(accentSurface),
    terminalScrollbar: themeOklchToThemeColor(surfaceAt(dark ? 0.2 : 0.16, 0.005)),
    terminalScrollbarHover: themeOklchToThemeColor(surfaceAt(dark ? 0.3 : 0.25, 0.005)),
  };

  // Sanity: guarantee every role key is populated.
  for (const role of THEME_COLOR_ROLES) {
    if (!resolved[role]) resolved[role] = themeRgbToThemeColor(canvasRgb);
  }
  return resolved;
}
