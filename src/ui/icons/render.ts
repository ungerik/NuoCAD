// Icon rendering, ported from solidcraft's crates/icon-svg/src/lib.rs at 54dafd85 (the toolkit-free parser that
// crates/ui-egui/src/icon_svg.rs grew into): the SVG masters carry colour ROLES as literal source hex values
// (crates/color/inputs/palette.toml, vendored as src/ui/assets/icons/palette.toml), which become the light or dark theme
// colour; `currentColor` is the `line` role (lib.rs:20-21, :74); an accent (sketch, constraint, construction, …)
// replaces the three active roles; the gap role's source (`#ffffff`) erases what was drawn before it (`Knockout`,
// lib.rs:18-19, :82), done here with an SVG mask.

import palette from "../generated/icon-palette.json";
import { iconMarkupProblems } from "./allowlist";

export type Accent = "sketch" | "constraint" | "construction" | "surface" | "form" | "mesh";

type Pair = readonly [light: string, dark: string];

// The colour tables come from palette.toml and aliases.toml, generated into icon-palette.json by
// scripts/gen-ui-assets.ts, so they move with the vendored palette (upstream's single colour authority).
const pair = (r: { light: string; dark: string }): Pair => [r.light, r.dark];
/** Role source hex → [light, dark]: every role drawn by its source hex (line is `currentColor`, gap erases). */
const ROLES: Readonly<Record<string, Pair>> = Object.fromEntries(
  Object.entries(palette.roles)
    .filter(([name]) => name !== "line" && name !== "gap")
    .map(([, r]) => [r.source, pair(r)]),
);
/** `currentColor` (line art on the UI background). */
const LINE: Pair = pair(palette.roles.line);
const GUIDE = palette.roles.guide.source;
const GAP = palette.roles.gap.source;
/** The roles an accent replaces (the three active blues), by source hex. */
const ACTIVE_ROLES = ["active-1", "active-2", "active-3"] as const;
const ACTIVE = ACTIVE_ROLES.map((r) => palette.roles[r].source);

/** Accent → its colour for each role it replaces, by the role's source hex. */
const ACCENTS: Readonly<Record<string, ReadonlyMap<string, Pair>>> = Object.fromEntries(
  Object.entries(palette.accents as Record<string, Record<string, string[]>>).map(([name, roles]) => [
    name,
    new Map(Object.entries(roles).map(([role, p]): [string, Pair] => [palette.roles[role as keyof typeof palette.roles].source, [p[0]!, p[1]!]])),
  ]),
);

export interface IconTables {
  /** alias id → master id and optional accent (aliases.toml). */
  readonly aliases: ReadonlyMap<string, { master: string; accent?: Accent }>;
  /** icon id → default accent (palette.toml [icon-accents]). */
  readonly accents: ReadonlyMap<string, Accent>;
}

/** The vendored alias and default-accent tables. */
export const ICON_TABLES: IconTables = {
  aliases: new Map(Object.entries(palette.aliases as Record<string, { master: string; accent?: Accent }>)),
  accents: new Map(Object.entries(palette.iconAccents as Record<string, Accent>)),
};

/** The master to draw for an icon id, and its accent (an alias's own accent wins over the master's default). */
export function resolveIcon(id: string, tables: IconTables): { master: string; accent?: Accent } {
  const alias = tables.aliases.get(id);
  const master = alias?.master ?? id;
  const accent = alias?.accent ?? tables.accents.get(id) ?? tables.accents.get(master);
  return accent ? { master, accent } : { master };
}

/**
 * Recolours a master for a theme and accent. `uid` makes the gap masks' ids unique in the page.
 * Elements are drawn in order; a gap element masks out everything drawn before it.
 */
export function renderIcon(raw: string, opts: { dark: boolean; accent?: Accent; uid: string }): string {
  // A master with markup beyond drawing is drawn as nothing (allowlist.ts); the vendoring script refuses it too.
  if (!isDrawing(raw)) return EMPTY;
  const pick = (pair: Pair) => pair[opts.dark ? 1 : 0];
  const activeMap = new Map<string, string>();
  const accent = opts.accent ? ACCENTS[opts.accent] : undefined;
  for (const [hex, p] of accent ?? []) activeMap.set(hex, pick(p));
  const colour = (hex: string): string => {
    const h = hex.toLowerCase();
    return activeMap.get(h) ?? (ROLES[h] ? pick(ROLES[h]) : h === "currentcolor" ? pick(LINE) : hex);
  };
  const open = /^[\s\S]*?<svg[^>]*>/.exec(raw);
  if (!open) return raw;
  const body = raw.slice(open[0].length).replace(/<\/svg>\s*$/, "").replace(/<title>[\s\S]*?<\/title>/g, "");
  const elements = body.match(/<[a-zA-Z][^>]*\/>|<([a-zA-Z]+)[^>]*>[\s\S]*?<\/\1>/g) ?? [];
  let drawn = "";
  let masks = 0;
  for (let el of elements) {
    const isGap = new RegExp(`(fill|stroke)="${GAP}"`, "i").test(el);
    // A dashed visible stroke (`currentColor` or a role) is a guide, unless it is drawn in an active role or is a
    // knockout (lib.rs:157-169).
    if (!isGap && /stroke-dasharray/.test(el) && !ACTIVE.some((hex) => el.toLowerCase().includes(`stroke="${hex}"`))) {
      el = el.replace(/stroke="(#[0-9a-fA-F]{6}|currentColor)"/, `stroke="${GUIDE}"`);
    }
    if (isGap) {
      const id = `${opts.uid}-gap${++masks}`;
      const cut = el.replace(new RegExp(GAP, "gi"), "#000000");
      drawn = `<mask id="${id}" maskUnits="userSpaceOnUse" x="0" y="0" width="64" height="64"><rect width="64" height="64" fill="#ffffff"/>${cut}</mask><g mask="url(#${id})">${drawn}</g>`;
    } else {
      drawn += el.replace(/(fill|stroke)="(#[0-9a-fA-F]{6}|currentColor)"/g, (_m, attr: string, hex: string) => `${attr}="${colour(hex)}"`);
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">${drawn}</svg>`;
}

const EMPTY = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"></svg>';

/** Each master checked once: an icon is rendered again for every theme, size and accent. */
const DRAWING = new Map<string, boolean>();
function isDrawing(raw: string): boolean {
  let ok = DRAWING.get(raw);
  if (ok === undefined) DRAWING.set(raw, (ok = iconMarkupProblems(raw).length === 0));
  return ok;
}
