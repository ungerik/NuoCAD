// Vendors solidcraft's UI assets at the ledger pin for the React UI port (the shell follows upstream's redesign, owner
// decision 2026-12-07; docs/plans/2026-12-07-shell-redesign.md, stage 1):
//   src/ui/assets/icons/        the icon masters (svg/{model,flat,workspace,small}) from crates/look/icons/design, its
//                               aliases.toml, and crates/color/inputs/palette.toml (upstream's single colour authority)
//   src/ui/generated/command-icons.json   command id → icon id, read from each CommandSpec's .icon("…") (the raw map)
//   src/ui/generated/commands.json        the in-scope commands in registry (toolbar) order with their icons (the UI reads this)
//   src/ui/generated/icon-palette.json    the icon roles, accents, default accents and aliases, read from the vendored
//                                         palette.toml and aliases.toml
// Licence: since 2026-11-10 most masters are under upstream's brand licence (LICENSE-BRAND §1b, §3a: using the interface
// icon artwork in another program needs the maintainers' written permission). A master is vendored only as published
// under MIT OR Apache-2.0: from the pin when its row in upstream's ATTRIBUTION.md names that licence, else as it was at
// the last commit before LICENSE-BRAND (PRE_BRAND, where every master's row named MIT OR Apache-2.0), else not at all
// (SOURCE.md lists which; NuoCAD draws its own in src/ui/assets/icons-nuocad for those its in-scope commands use, which
// this script never touches, and the UI draws the placeholder for the rest). LICENSE-BRAND §5 keeps earlier versions
// under their licences.
// A master with markup beyond drawing (src/ui/icons/allowlist.ts), or a palette.toml or aliases.toml whose shape the
// renderer cannot read (iconPaletteProblems), stops the run before anything is written.
// Reads the pinned revision with `git show` (no checkout, no build). Re-run it on every pin move:
//   bun scripts/gen-ui-assets.ts --repo ~/Projects/solidcraft [--rev <sha>] [--pre-brand <sha>]
// The palette alone, from the vendored TOML (no checkout; --check fails when the committed JSON differs):
//   bun scripts/gen-ui-assets.ts --palette [--check]
// The theme tokens come from scripts/gen-theme-tokens.ts.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { iconMarkupProblems } from "../src/ui/icons/allowlist";

/** The script runs under Bun (its TOML reader); the repository's type check has no Bun types. */
declare const Bun: { TOML: { parse(text: string): unknown } };

const root = path.resolve(import.meta.dirname, "..");
const args = process.argv.slice(2);
const opt = (name: string): string | undefined => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const iconDst = path.join(root, "src/ui/assets/icons");
const paletteOut = path.join(root, "src/ui/generated/icon-palette.json");

type Pair = { light: string; dark: string };
type Palette = { roles: Record<string, Pair & { source: string }>; accents: Record<string, Record<string, Pair>>; "icon-accents": Record<string, string[]> };
type Aliases = { alias: Record<string, string | { master: string; accent?: string }> };

/** The roles src/ui/icons/render.ts draws by name; every other role is drawn by its source hex. */
const NAMED_ROLES = ["line", "gap", "guide", "active-1", "active-2", "active-3"];

/** What in palette.toml and aliases.toml the renderer could not read (an upstream rename or a dropped table). */
function iconPaletteProblems(palette: unknown, aliases: unknown): string[] {
  const problems: string[] = [];
  const isTable = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
  const isPair = (v: unknown): boolean => isTable(v) && typeof v.light === "string" && typeof v.dark === "string";
  const p = isTable(palette) ? palette : {};
  const roles = isTable(p.roles) ? p.roles : (problems.push("palette.toml: no [roles] table"), {});
  for (const [name, r] of Object.entries(roles)) if (!isPair(r) || typeof (r as Record<string, unknown>).source !== "string") problems.push(`palette.toml: role ${name} needs source, light and dark`);
  for (const name of NAMED_ROLES) if (!(name in roles)) problems.push(`palette.toml: role ${name} is missing`);
  const accents = isTable(p.accents) ? p.accents : (problems.push("palette.toml: no [accents] table"), {});
  for (const [name, a] of Object.entries(accents)) {
    if (!isTable(a)) problems.push(`palette.toml: accent ${name} is not a table`);
    else for (const [role, pair] of Object.entries(a)) {
      if (!(role in roles)) problems.push(`palette.toml: accent ${name} colours role ${role}, which [roles] does not have`);
      if (!isPair(pair)) problems.push(`palette.toml: accent ${name}.${role} needs light and dark`);
    }
  }
  const iconAccents = isTable(p["icon-accents"]) ? p["icon-accents"] : (problems.push("palette.toml: no [icon-accents] table"), {});
  for (const [accent, ids] of Object.entries(iconAccents)) {
    if (!(accent in accents)) problems.push(`palette.toml: [icon-accents] names accent ${accent}, which [accents] does not have`);
    if (!Array.isArray(ids) || !ids.every((id) => typeof id === "string")) problems.push(`palette.toml: [icon-accents] ${accent} is not a list of icon ids`);
  }
  const al = isTable(aliases) && isTable(aliases.alias) ? aliases.alias : (problems.push("aliases.toml: no [alias] table"), {});
  for (const [id, a] of Object.entries(al)) {
    if (typeof a === "string") continue;
    if (!isTable(a) || typeof a.master !== "string") problems.push(`aliases.toml: alias ${id} needs a master`);
    else if (a.accent !== undefined && !(typeof a.accent === "string" && a.accent in accents)) problems.push(`aliases.toml: alias ${id} names accent ${String(a.accent)}, which [accents] does not have`);
  }
  return problems;
}

/** The icon tables the app renders with (icon-palette.json), from palette.toml and aliases.toml (Bun's TOML reader),
 *  or what in them the renderer could not read. */
function iconPalette(paletteToml: string, aliasesToml: string, sha: string): { json: string } | { problems: string[] } {
  let palette: unknown, aliases: unknown;
  try {
    palette = Bun.TOML.parse(paletteToml);
    aliases = Bun.TOML.parse(aliasesToml);
  } catch (e) {
    return { problems: [`palette.toml or aliases.toml does not parse: ${(e as Error).message}`] };
  }
  const problems = iconPaletteProblems(palette, aliases);
  if (problems.length) return { problems };
  const p = palette as Palette;
  const roles = Object.fromEntries(Object.entries(p.roles).map(([name, r]) => [name, { source: r.source.toLowerCase(), light: r.light, dark: r.dark }]));
  const accents = Object.fromEntries(
    Object.entries(p.accents).map(([name, a]) => [name, Object.fromEntries(Object.entries(a).map(([role, pair]) => [role, [pair.light, pair.dark]]))]),
  );
  const iconAccents: Record<string, string> = {};
  for (const [accent, ids] of Object.entries(p["icon-accents"])) for (const id of ids) iconAccents[id] = accent;
  const alias = Object.fromEntries(Object.entries((aliases as Aliases).alias).map(([id, a]) => [id, typeof a === "string" ? { master: a } : a]));
  return {
    json:
      JSON.stringify(
        { $comment: "GENERATED by scripts/gen-ui-assets.ts from src/ui/assets/icons/palette.toml and aliases.toml. Do not edit.", sha, roles, accents, iconAccents, aliases: alias },
        null,
        2,
      ) + "\n",
  };
}

/** Reads a TOML file that may be missing: a missing file is an empty one, which iconPaletteProblems names. */
const readOr = (file: string): string => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "");

if (args.includes("--palette")) {
  const source = /`([0-9a-f]{40})`/.exec(readOr(path.join(iconDst, "SOURCE.md")))?.[1] ?? "unknown";
  const out = iconPalette(readOr(path.join(iconDst, "palette.toml")), readOr(path.join(iconDst, "aliases.toml")), source);
  if ("problems" in out) {
    console.error(`the vendored icon palette cannot be read; nothing written:\n  ${out.problems.join("\n  ")}`);
    process.exit(1);
  }
  const { json } = out;
  if (args.includes("--check")) {
    const committed = fs.existsSync(paletteOut) ? fs.readFileSync(paletteOut, "utf8") : "";
    if (committed !== json) {
      console.error("src/ui/generated/icon-palette.json is stale: run bun scripts/gen-ui-assets.ts --palette");
      process.exit(1);
    }
  } else fs.writeFileSync(paletteOut, json);
  process.exit(0);
}

const repo = opt("--repo");
if (!repo) {
  console.error("usage: bun scripts/gen-ui-assets.ts --repo <solidcraft checkout> [--rev <sha>] [--pre-brand <sha>] | --palette [--check]");
  process.exit(2);
}
const ledger = JSON.parse(fs.readFileSync(path.join(root, "docs/solidcraft-port-ledger.json"), "utf8")) as { pin: string };
const rev = opt("--rev") ?? ledger.pin;
const git = (...a: string[]): string => execFileSync("git", ["-C", repo, ...a], { encoding: "utf8", maxBuffer: 64 << 20 });
const sha = git("rev-parse", `${rev}^{commit}`).trim();

// ---- icon masters, read and checked before anything is written ------------------------------------------------
/** The parent of 312454f899 (2026-11-10), the upstream commit that added LICENSE-BRAND and moved the masters to
 *  crates/look: the last revision whose masters were all published under MIT OR Apache-2.0. */
const PRE_BRAND = opt("--pre-brand") ?? "a34756830185f82da3a0e3ddd1ea25ef21111558";
const iconSrc = "crates/look/icons/design";
const preBrandSrc = "assets/icons/ui/design";
const paletteSrc = "crates/color/inputs/palette.toml";
const OPEN = "MIT OR Apache-2.0";
const isMaster = (rel: string): boolean => /^svg\/(model|flat|workspace|small)\/[^/]+\.svg$/.test(rel);
/** path → the licence its row in upstream's ATTRIBUTION.md names (the table's last column). */
function licences(rev: string): Map<string, string> {
  const rows = new Map<string, string>();
  for (const line of git("show", `${rev}:ATTRIBUTION.md`).split("\n")) {
    const cells = line.split("|").map((c) => c.trim());
    if (cells.length >= 6 && cells[1]) rows.set(cells[1], cells[cells.length - 2]!);
  }
  return rows;
}
const preSha = git("rev-parse", `${PRE_BRAND}^{commit}`).trim();
const pinLicences = licences(sha);
const preLicences = licences(preSha);
const preMasters = new Set(git("ls-tree", "-r", "--name-only", preSha, preBrandSrc).split("\n").map((f) => f.slice(preBrandSrc.length + 1)).filter(isMaster));
/** Vendored path (relative to src/ui/assets/icons) → where it is read from upstream. */
const sources = new Map<string, { rev: string; path: string }>();
const fromPreBrand: string[] = [];
const notTaken: string[] = [];
for (const f of git("ls-tree", "-r", "--name-only", sha, iconSrc).split("\n")) {
  const rel = f.slice(iconSrc.length + 1);
  if (rel === "aliases.toml") sources.set(rel, { rev: sha, path: f });
  if (!isMaster(rel)) continue;
  const pre = `${preBrandSrc}/${rel}`;
  if (pinLicences.get(f) === OPEN) sources.set(rel, { rev: sha, path: f });
  else if (preMasters.has(rel) && preLicences.get(pre) === OPEN) {
    sources.set(rel, { rev: preSha, path: pre });
    fromPreBrand.push(rel);
  } else notTaken.push(rel);
}
sources.set("palette.toml", { rev: sha, path: paletteSrc });
const files = [...sources.keys()].sort();
const contents = new Map(files.map((rel) => [rel, git("show", `${sources.get(rel)!.rev}:${sources.get(rel)!.path}`)]));
const refused = files.filter((f) => f.endsWith(".svg")).flatMap((f) => iconMarkupProblems(contents.get(f)!).map((p) => `${sources.get(f)!.path}: ${p}`));
if (refused.length) {
  console.error(`icon masters with markup beyond drawing (src/ui/icons/allowlist.ts); nothing written:\n  ${refused.join("\n  ")}`);
  process.exit(1);
}
const paletteJson = iconPalette(contents.get("palette.toml") ?? "", contents.get("aliases.toml") ?? "", sha);
if ("problems" in paletteJson) {
  console.error(`upstream's icon palette has a shape the renderer cannot read (src/ui/icons/render.ts); nothing written:\n  ${paletteJson.problems.join("\n  ")}`);
  process.exit(1);
}

// ---- command icons -------------------------------------------------------------------------------------------
const cmdFiles = git("ls-tree", "-r", "--name-only", sha, "crates/engine/src/cmd").split("\n").filter((f) => f.endsWith(".rs"));
const icons: Record<string, string> = {};
for (const file of cmdFiles) {
  const text = git("show", `${sha}:${file}`);
  const consts = new Map<string, string>();
  for (const m of text.matchAll(/const\s+([A-Z_]+)\s*:\s*&str\s*=\s*"([^"]+)"/g)) consts.set(m[1]!, m[2]!);
  // Most commands are `CommandSpec::new("id", …)…`; the Construction Line family is built by a `variant!("id", …)` macro
  // (sketch_construction.rs) whose result takes `.icon(…)` the same way.
  const chunks = text.split(/CommandSpec::new\(|\bvariant!\(/).slice(1);
  for (const chunk of chunks) {
    const head = /^\s*(?:"([^"]+)"|([A-Z_]+))/.exec(chunk);
    const id = head?.[1] ?? (head?.[2] ? consts.get(head[2]) : undefined);
    const icon = /\.icon\(\s*"([^"]+)"\s*\)/.exec(chunk)?.[1];
    if (id && icon && !(id in icons)) icons[id] = icon;
  }
}
const outDir = path.join(root, "src/ui/generated");
fs.mkdirSync(outDir, { recursive: true });
const sorted = Object.fromEntries(Object.entries(icons).sort(([a], [b]) => (a < b ? -1 : 1)));
fs.writeFileSync(
  path.join(outDir, "command-icons.json"),
  JSON.stringify({ $comment: "GENERATED by scripts/gen-ui-assets.ts from solidcraft's CommandSpec .icon() calls. Do not edit.", sha, icons: sorted }, null, 2) + "\n",
);

// ---- toolbar commands ------------------------------------------------------------------------------------------
// Registry order is toolbar order upstream (command_specs(); no order field). Only in-scope commands are kept: the
// overlay's keys are the ledger's scope.
const registry = JSON.parse(fs.readFileSync(path.join(root, "docs/generated/solidcraft-commands.json"), "utf8")) as {
  sha: string;
  commands: { id: string; label: string; tab: string; panel: string; shortcut: string | null; icon?: string | null }[];
};
const overlay = JSON.parse(fs.readFileSync(path.join(root, "docs/cad-catalogue.overlay.json"), "utf8")) as { entries: Record<string, unknown> };
const commands = registry.commands
  .filter((c) => c.id in overlay.entries)
  // A command registered outside crates/engine/src/cmd (since 0d753a90 `solid.cam` lives in crates/engine-cam) takes the
  // icon the registry snapshot reports for it.
  .map((c) => ({ id: c.id, label: c.label, tab: c.tab, panel: c.panel, shortcut: c.shortcut, icon: icons[c.id] ?? c.icon ?? "placeholder" }));
fs.writeFileSync(
  path.join(outDir, "commands.json"),
  JSON.stringify({ $comment: "GENERATED by scripts/gen-ui-assets.ts: in-scope commands in upstream registry (toolbar) order. Do not edit.", sha: registry.sha, commands }, null, 2) + "\n",
);

// ---- icon masters ----------------------------------------------------------------------------------------------
fs.rmSync(iconDst, { recursive: true, force: true });
for (const rel of files) {
  const dst = path.join(iconDst, rel);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.writeFileSync(dst, contents.get(rel)!);
}
const names = (list: string[]): string => (list.length ? list.map((f) => `\`${f.slice(4, -4)}\``).join(", ") : "none");
const masters = files.filter((f) => f.endsWith(".svg")).length;
fs.writeFileSync(
  path.join(iconDst, "SOURCE.md"),
  `# Vendored icons

SolidCraft's UI icon masters (\`${iconSrc}/svg\`) and \`aliases.toml\` at \`${sha}\`, and its icon palette
(\`${paletteSrc}\`) at the same commit: MIT OR Apache-2.0, taken under MIT; see \`ATTRIBUTION.md\`. Regenerate
with \`bun scripts/gen-ui-assets.ts --repo <solidcraft>\`; do not edit by hand.

Only masters published under MIT OR Apache-2.0 are vendored (upstream's \`LICENSE-BRAND\` §3a: its brand-licensed icon
artwork needs the maintainers' written permission in another program). ${masters} masters:

- ${masters - fromPreBrand.length} from \`${sha}\`, whose row in upstream's \`ATTRIBUTION.md\` names MIT OR Apache-2.0;
- ${fromPreBrand.length} as they were at \`${preSha}\` (\`${preBrandSrc}/svg\`), the last commit before
  \`LICENSE-BRAND\`, because the pin has them under the brand licence: ${names(fromPreBrand)};
- not vendored, ${notTaken.length} masters first published under the brand licence (or with no row in upstream's
  \`ATTRIBUTION.md\`); NuoCAD draws its own for those its in-scope commands use (\`src/ui/assets/icons-nuocad\`), the
  other commands draw the placeholder: ${names(notTaken)}.
`,
);
fs.writeFileSync(paletteOut, paletteJson.json);
console.error(`${Object.keys(sorted).length} command icons and ${masters} icon masters at ${sha.slice(0, 12)} (${fromPreBrand.length} from ${preSha.slice(0, 12)}, ${notTaken.length} not taken)`);
