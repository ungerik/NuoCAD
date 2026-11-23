// Vendors solidcraft's UI assets at the ledger pin for the React UI port (the UI is ported from crates/ui-egui):
//   src/ui/assets/icons/        the icon masters (svg/{model,flat,workspace,small}), palette.toml and aliases.toml
//   src/ui/generated/command-icons.json   command id → icon id, read from each CommandSpec's .icon("…") (the raw map)
//   src/ui/generated/commands.json        the in-scope commands in registry (toolbar) order with their icons (the UI reads this)
//   src/ui/generated/icon-palette.json    the icon roles, accents, default accents and aliases, read from the vendored
//                                         palette.toml and aliases.toml (the palette is upstream's single colour authority)
// A master with markup beyond drawing (src/ui/icons/allowlist.ts), or a palette.toml or aliases.toml whose shape the
// renderer cannot read (iconPaletteProblems), stops the run before anything is written.
// Reads the pinned revision with `git show` (no checkout, no build). Not re-run on pin moves while the shell redesign
// waits for an owner decision (TODOS.md): the UI keeps the assets of e9b1a077 until then. When it is adopted:
//   bun scripts/gen-ui-assets.ts --repo ~/Projects/solidcraft [--rev <sha>]
// The icons are SolidCraft's own artwork (MIT OR Apache-2.0; ATTRIBUTION.md records them).
// The palette alone, from the vendored TOML (no checkout; --check fails when the committed JSON differs):
//   bun scripts/gen-ui-assets.ts --palette [--check]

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
  console.error("usage: bun scripts/gen-ui-assets.ts --repo <solidcraft checkout> [--rev <sha>] | --palette [--check]");
  process.exit(2);
}
const ledger = JSON.parse(fs.readFileSync(path.join(root, "docs/solidcraft-port-ledger.json"), "utf8")) as { pin: string };
const rev = opt("--rev") ?? ledger.pin;
const git = (...a: string[]): string => execFileSync("git", ["-C", repo, ...a], { encoding: "utf8", maxBuffer: 64 << 20 });
const sha = git("rev-parse", `${rev}^{commit}`).trim();

// ---- icon masters, read and checked before anything is written ------------------------------------------------
const iconSrc = "assets/icons/ui/design";
const files = git("ls-tree", "-r", "--name-only", sha, iconSrc)
  .split("\n")
  .filter((f) => /\/svg\/(model|flat|workspace|small)\/[^/]+\.svg$/.test(f) || f.endsWith("/palette.toml") || f.endsWith("/aliases.toml"));
const contents = new Map(files.map((f) => [f, git("show", `${sha}:${f}`)]));
const refused = files.filter((f) => f.endsWith(".svg")).flatMap((f) => iconMarkupProblems(contents.get(f)!).map((p) => `${f}: ${p}`));
if (refused.length) {
  console.error(`icon masters with markup beyond drawing (src/ui/icons/allowlist.ts); nothing written:\n  ${refused.join("\n  ")}`);
  process.exit(1);
}
const tomlAt = (name: string): string => contents.get(`${iconSrc}/${name}`) ?? "";
const paletteJson = iconPalette(tomlAt("palette.toml"), tomlAt("aliases.toml"), sha);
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
  const chunks = text.split("CommandSpec::new(").slice(1);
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
  commands: { id: string; label: string; tab: string; panel: string; shortcut: string | null }[];
};
const overlay = JSON.parse(fs.readFileSync(path.join(root, "docs/cad-catalogue.overlay.json"), "utf8")) as { entries: Record<string, unknown> };
const commands = registry.commands
  .filter((c) => c.id in overlay.entries)
  .map((c) => ({ id: c.id, label: c.label, tab: c.tab, panel: c.panel, shortcut: c.shortcut, icon: icons[c.id] ?? "placeholder" }));
fs.writeFileSync(
  path.join(outDir, "commands.json"),
  JSON.stringify({ $comment: "GENERATED by scripts/gen-ui-assets.ts: in-scope commands in upstream registry (toolbar) order. Do not edit.", sha: registry.sha, commands }, null, 2) + "\n",
);

// ---- icon masters ----------------------------------------------------------------------------------------------
fs.rmSync(iconDst, { recursive: true, force: true });
for (const f of files) {
  const rel = f.slice(iconSrc.length + 1);
  const dst = path.join(iconDst, rel);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.writeFileSync(dst, contents.get(f)!);
}
fs.writeFileSync(path.join(iconDst, "SOURCE.md"), `# Vendored icons\n\nSolidCraft's UI icon masters (\`${iconSrc}\`) at \`${sha}\`, MIT OR Apache-2.0, taken under MIT; see \`ATTRIBUTION.md\`. Regenerate with \`bun scripts/gen-ui-assets.ts --repo <solidcraft>\` (see the script's header for when); do not edit by hand.\n`);
fs.writeFileSync(paletteOut, paletteJson.json);
console.error(`${Object.keys(sorted).length} command icons and ${files.length} icon files at ${sha.slice(0, 12)}`);
