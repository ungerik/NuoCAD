#!/usr/bin/env bun
// Generates the catalogue data that D3 is derived from (plan §7, "catalogue-first"):
//   spec/cad-catalogue.generated.ts   CommandId union + COMMAND_CATALOGUE (one entry per in-scope id)
//   docs/cad-catalogue.overlay.json   one entry per in-scope id keyed by upstreamId; authored fields kept
//   docs/generated/cad-tools.md       the method → MCP tool table that docs/cad-api.md links
// Inputs: docs/solidcraft-port-ledger.json (scope block) and docs/generated/solidcraft-commands.json (D8).
// Deterministic: sorted by id; re-running without upstream or overlay changes rewrites nothing.
// Usage: bun scripts/gen-catalogue.ts [--check]   (--check: exit 1 when any output would change)

import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const check = process.argv.includes("--check");

interface UpstreamCommand { id: string; label: string; tab: string; panel: string; shortcut: string | null; params: string; planned?: string | null; source: string | null }
interface Ledger { pin: string; scope: { ids: string[]; prefixes: string[]; exclude: string[] } }
export interface OverlayEntry {
  canonicalId: string;
  toolName: string;
  method: string;
  namespace: string;
  effects: "read-only" | "mutating" | "file-io" | "external";
  batchable: boolean;
  supportedVariants: string[];
  rejectedModes: string[];
  dependencies: string[];
  paramsSchema: Record<string, unknown> | null;
  resultSchema: Record<string, unknown> | null;
  authored: boolean;
  note?: string;
}

const ledger = JSON.parse(fs.readFileSync(path.join(ROOT, "docs/solidcraft-port-ledger.json"), "utf8")) as Ledger;
const registry = JSON.parse(fs.readFileSync(path.join(ROOT, "docs/generated/solidcraft-commands.json"), "utf8")) as { sha: string; commands: UpstreamCommand[] };
const overlayPath = path.join(ROOT, "docs/cad-catalogue.overlay.json");
const existing: Record<string, OverlayEntry> = fs.existsSync(overlayPath) ? (JSON.parse(fs.readFileSync(overlayPath, "utf8")) as { entries: Record<string, OverlayEntry> }).entries : {};

const { ids, prefixes, exclude } = ledger.scope;
const inScope = registry.commands
  .filter((c) => (ids.includes(c.id) || prefixes.some((p) => c.id.startsWith(p))) && !exclude.includes(c.id))
  .sort((a, b) => (a.id < b.id ? -1 : 1));

const READ_ONLY = new Set(["sketch.inspect", "sketch.solve", "parameters.list", "parameters.users", "parameters.graph", "parameters.complete", "parameters.export", "expr.evaluate", "timeline.inspect", "timeline.dependents", "view.list", "document.inspect", "engine.commands", "model.faces", "model.edges"]);
const FILE_IO = new Set(["file.export", "file.insert_step", "file.insert_mesh", "file.save_mesh", "file.save", "doc.open", "sketch.export_dxf", "parameters.import", "parameters.export"]);

function effectsOf(id: string): OverlayEntry["effects"] {
  if (FILE_IO.has(id)) return "file-io";
  if (READ_ONLY.has(id) || id.startsWith("inspect.")) return "read-only";
  return "mutating";
}
function methodOf(id: string): string {
  const [ns, ...rest] = id.split(".");
  const tail = rest.join("_").replace(/_([a-z0-9])/g, (_m, c: string) => c.toUpperCase());
  return `ops.${ns}.${tail}`;
}
function toolOf(id: string): string {
  return id.replace(/\./g, "_");
}

const entries: Record<string, OverlayEntry> = {};
for (const c of inScope) {
  const prev = existing[c.id];
  const base: OverlayEntry = {
    canonicalId: c.id,
    toolName: toolOf(c.id),
    method: methodOf(c.id),
    namespace: c.id.split(".")[0]!,
    effects: effectsOf(c.id),
    batchable: effectsOf(c.id) === "mutating",
    supportedVariants: [],
    rejectedModes: [],
    dependencies: [],
    paramsSchema: null,
    resultSchema: null,
    authored: false,
  };
  // Authored fields survive regeneration; derived fields are recomputed unless the entry is authored.
  entries[c.id] = prev?.authored ? { ...base, ...prev, method: base.method, namespace: base.namespace } : { ...base, ...(prev ? { supportedVariants: prev.supportedVariants, rejectedModes: prev.rejectedModes, dependencies: prev.dependencies, note: prev.note } : {}) };
  if (entries[c.id]!.note === undefined) delete entries[c.id]!.note;
}
const toolNames = new Map<string, string>();
for (const [id, e] of Object.entries(entries)) {
  const dup = toolNames.get(e.toolName);
  if (dup) throw new Error(`duplicate toolName ${e.toolName} for ${dup} and ${id}`);
  toolNames.set(e.toolName, id);
}

const overlayOut = JSON.stringify({ $comment: "Catalogue overlay (plan D3): one entry per in-scope upstream id. Fields marked authored:true are hand-written and kept by scripts/gen-catalogue.ts; everything else is derived from docs/generated/solidcraft-commands.json and the ledger scope. toolName is the MCP tool; it is looked up here, never parsed back into an id.", pin: ledger.pin, entries }, null, 2) + "\n";

const union = inScope.map((c) => `  | "${c.id}"`).join("\n");
const catalogue = inScope
  .map((c) => {
    const e = entries[c.id]!;
    return `  "${c.id}": { upstreamId: "${c.id}", canonicalId: "${e.canonicalId}", toolName: "${e.toolName}", method: "${e.method}", namespace: "${e.namespace}", effects: "${e.effects}", batchable: ${e.batchable}, label: ${JSON.stringify(c.label)}, tab: ${JSON.stringify(c.tab)}, panel: ${JSON.stringify(c.panel)}, shortcut: ${JSON.stringify(c.shortcut)}, planned: ${JSON.stringify(c.planned ?? null)}, paramsDoc: ${JSON.stringify(c.params)}, source: ${JSON.stringify(c.source)} },`;
  })
  .join("\n");
const tsOut = `// GENERATED by scripts/gen-catalogue.ts from docs/generated/solidcraft-commands.json (upstream ${registry.sha.slice(0, 12)})
// and docs/solidcraft-port-ledger.json (scope). Do not edit. ${inScope.length} in-scope commands.

/** Every upstream id in the port scope. Typed methods exist for a few; the rest go through execute(). */
export type CommandId =
${union};

export type Effects = "read-only" | "mutating" | "file-io" | "external";

export interface CatalogueEntry {
  readonly upstreamId: CommandId;
  /** NuoCAD's id for the command; equal to upstreamId until a deliberate divergence is recorded. */
  readonly canonicalId: string;
  /** The MCP tool name; looked up here, never parsed back into an id. */
  readonly toolName: string;
  /** The CadOps method path (\`ops.<namespace>.<camelCase>\`). */
  readonly method: string;
  readonly namespace: string;
  readonly effects: Effects;
  readonly batchable: boolean;
  readonly label: string;
  readonly tab: string;
  readonly panel: string;
  readonly shortcut: string | null;
  readonly planned: string | null;
  /** Upstream's one-line params doc. Documentation, never the contract: the contract is paramsSchema in the overlay. */
  readonly paramsDoc: string;
  readonly source: string | null;
}

export const COMMAND_CATALOGUE: Readonly<Record<CommandId, CatalogueEntry>> = {
${catalogue}
};

export const COMMAND_IDS: readonly CommandId[] = Object.keys(COMMAND_CATALOGUE) as CommandId[];
`;

const byNs = new Map<string, OverlayEntry[]>();
for (const e of Object.values(entries)) byNs.set(e.namespace, [...(byNs.get(e.namespace) ?? []), e]);
let md = `# Method → MCP tool table\n\nGenerated by \`scripts/gen-catalogue.ts\` from the catalogue overlay at upstream \`${ledger.pin.slice(0, 12)}\`; ${inScope.length} in-scope commands. Do not edit. Columns: upstream id, CadOps method, MCP tool, effects, batchable, authored params schema.\n`;
for (const ns of [...byNs.keys()].sort()) {
  md += `\n## ${ns} (${byNs.get(ns)!.length})\n\n| Upstream id | Method | Tool | Effects | Batchable | Schema |\n|---|---|---|---|---|---|\n`;
  for (const e of byNs.get(ns)!.sort((a, b) => (a.canonicalId < b.canonicalId ? -1 : 1))) {
    md += `| \`${e.canonicalId}\` | \`${e.method}\` | \`${e.toolName}\` | ${e.effects} | ${e.batchable ? "yes" : "no"} | ${e.paramsSchema ? "authored" : "draft from params doc"} |\n`;
  }
}

const outputs: [string, string][] = [
  [overlayPath, overlayOut],
  [path.join(ROOT, "spec/cad-catalogue.generated.ts"), tsOut],
  [path.join(ROOT, "docs/generated/cad-tools.md"), md],
];
let changed = 0;
for (const [file, content] of outputs) {
  const old = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
  if (old === content) continue;
  changed++;
  if (check) process.stderr.write(`stale: ${path.relative(ROOT, file)}\n`);
  else {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
}
process.stderr.write(`${inScope.length} in-scope commands, ${Object.values(entries).filter((e) => e.authored).length} authored schemas, ${changed} file(s) ${check ? "stale" : "written"}\n`);
if (check && changed) process.exit(1);
