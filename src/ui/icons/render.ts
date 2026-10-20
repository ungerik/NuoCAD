// Icon rendering, ported from solidcraft's crates/ui-egui/src/icon_svg.rs: the SVG masters carry colour ROLES as
// literal source hex values (assets/icons/ui/design/palette.toml), which become the light or dark theme colour; an
// accent (sketch, constraint, construction, …) replaces the three active roles; `#ffffff` is the gap role, which
// erases what was drawn before it (DestinationOut), done here with an SVG mask.

export type Accent = "sketch" | "constraint" | "construction" | "surface" | "form" | "mesh";

type Pair = readonly [light: string, dark: string];

/** Role source hex → [light, dark] (palette.toml [roles.*]). */
const ROLES: Readonly<Record<string, Pair>> = {
  "#34465b": ["#34465b", "#d8dfeb"], // ink
  "#e2e8ef": ["#e2e8ef", "#8da3c3"], // passive-1
  "#b8c3cf": ["#b8c3cf", "#6d81a2"], // passive-2
  "#8e9faf": ["#8e9faf", "#546782"], // passive-3
  "#6f879c": ["#6f879c", "#8093a4"], // guide
  "#b9ddf8": ["#b9ddf8", "#4ea1dc"], // active-1
  "#328bd3": ["#328bd3", "#3287d1"], // active-2
  "#236ead": ["#236ead", "#2976b8"], // active-3
};
/** `currentColor` (line art on the UI background). */
const LINE: Pair = ["#34465b", "#dbe4ee"];
const ACTIVE = ["#b9ddf8", "#328bd3", "#236ead"] as const;
const GUIDE = "#6f879c";
const GAP = "#ffffff";

/** Accent → [active-1, active-2, active-3] as [light, dark] (palette.toml [accents.*]). */
const ACCENTS: Readonly<Record<Accent, readonly [Pair, Pair, Pair]>> = {
  sketch: [["#bfe2cc", "#81a28e"], ["#439a65", "#459665"], ["#057f45", "#27864e"]],
  constraint: [["#f0cfca", "#b98c88"], ["#c1685f", "#b66b61"], ["#af4038", "#a05c54"]],
  construction: [["#ecd3b6", "#b19373"], ["#b8741f", "#b4711c"], ["#9c5600", "#a75d00"]],
  surface: [["#f1d2af", "#ba8f6a"], ["#c06f00", "#b86f04"], ["#a45000", "#95682d"]],
  form: [["#decff8", "#9c8dd2"], ["#9567e2", "#9066db"], ["#7349cd", "#7b63a6"]],
  mesh: [["#e5d99b", "#a9985f"], ["#a28200", "#9a8100"], ["#826700", "#857100"]],
};

export interface IconTables {
  /** alias id → master id and optional accent (aliases.toml). */
  readonly aliases: ReadonlyMap<string, { master: string; accent?: Accent }>;
  /** icon id → default accent (palette.toml [icon-accents]). */
  readonly accents: ReadonlyMap<string, Accent>;
}

/** Parses the two TOML tables icon rendering needs; both files use a small, fixed shape. */
export function parseIconTables(aliasesToml: string, paletteToml: string): IconTables {
  const aliases = new Map<string, { master: string; accent?: Accent }>();
  for (const line of aliasesToml.split("\n")) {
    const plain = /^\s*([a-z0-9_]+)\s*=\s*"([a-z0-9_]+)"/.exec(line);
    if (plain) aliases.set(plain[1]!, { master: plain[2]! });
    const rich = /^\s*([a-z0-9_]+)\s*=\s*\{\s*master\s*=\s*"([a-z0-9_]+)"\s*(?:,\s*accent\s*=\s*"([a-z-]+)")?\s*\}/.exec(line);
    if (rich) aliases.set(rich[1]!, rich[3] ? { master: rich[2]!, accent: rich[3] as Accent } : { master: rich[2]! });
  }
  const accents = new Map<string, Accent>();
  const section = paletteToml.split(/^\[icon-accents\]\s*$/m)[1]?.split(/^\[/m)[0] ?? "";
  for (const m of section.matchAll(/^\s*([a-z]+)\s*=\s*\[([^\]]*)\]/gm)) {
    for (const id of m[2]!.matchAll(/"([a-z0-9_]+)"/g)) accents.set(id[1]!, m[1] as Accent);
  }
  return { aliases, accents };
}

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
  const pick = (pair: Pair) => pair[opts.dark ? 1 : 0];
  const activeMap = new Map<string, string>();
  ACTIVE.forEach((hex, i) => activeMap.set(hex, opts.accent ? pick(ACCENTS[opts.accent][i]!) : pick(ROLES[hex]!)));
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
    // A dashed visible stroke is a guide, unless it is drawn in an active role (icon_svg.rs:349-354).
    if (/stroke-dasharray/.test(el) && !/stroke="#(b9ddf8|328bd3|236ead)"/i.test(el)) el = el.replace(/stroke="#[0-9a-fA-F]{6}"/, `stroke="${GUIDE}"`);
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
