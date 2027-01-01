#!/usr/bin/env bun
// Generates the catalogue data that D3 is derived from (plan §7, "catalogue-first"):
//   spec/cad-catalogue.generated.ts   CommandId union + COMMAND_CATALOGUE (one entry per in-scope id)
//   docs/cad-catalogue.overlay.json   one entry per in-scope id keyed by upstreamId; authored fields kept
//   docs/generated/cad-tools.md       the method → MCP tool table that docs/cad-api.md links
//   src/runtime/generated/command-docs.json   what list_commands and describe_command say of the commands implemented by
//                                     hand (neither in the registry nor NuoCAD's own): the overlay's summary, schemas,
//                                     variants and modes
// Inputs: docs/solidcraft-port-ledger.json (scope block), docs/generated/solidcraft-commands.json (D8) and the command
// registry (src/ops/commands/): a command defined there gets its paramsSchema, resultSchema, effects and variants from its
// definition, marked "registry": true, and a schema written by hand earlier gives way to it. A command implemented by hand
// whose params src/ops checks with the schema builder (CODE_SCHEMAS) gets its paramsSchema from there. Every other one
// needs a summary and a paramsSchema written in the overlay: a run names one without them, and --check fails on it.
// Deterministic: sorted by id; re-running without upstream or overlay changes rewrites nothing. An authored
// overlay entry whose id left the scope is carried to its new id when the ledger's `renames` names one;
// otherwise the run stops (exit 1) unless --allow-drop says the hand-written fields may go.
// Usage: bun scripts/gen-catalogue.ts [--check] [--allow-drop]   (--check: exit 1 when any output would change)

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { APPEARANCE_PARAMS } from "../src/ops/appearance-params.js";
import { COMMAND_IDS } from "../src/ops/cadops.js";
import { REGISTRY } from "../src/ops/commands/index.js";
import { MATERIAL_PARAMS } from "../src/ops/material-params.js";
import { OWN_BY_ID } from "../src/ops/own-commands.js";
import { CONTACT_PARAMS } from "../src/ops/requirement-params.js";
import { isSectionCommand, SECTION_PARAMS } from "../src/ops/section-params.js";
import { toJsonSchema, type Schema } from "../src/ops/schema.js";
import { registryTakesExpressions, withExpressionsJson } from "../src/ops/exprFields.js";
import { inScope, type LedgerScope } from "./lib/ledger-model.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const USAGE = "usage: bun scripts/gen-catalogue.ts [--check] [--allow-drop]\n";
const args = process.argv.slice(2);
for (const a of args) {
  if (a === "-h" || a === "--help") { process.stdout.write(USAGE); process.exit(0); }
  if (a !== "--check" && a !== "--allow-drop") { process.stderr.write(`unknown argument: ${a}\n${USAGE}`); process.exit(2); }
}
const check = args.includes("--check");
const allowDrop = args.includes("--allow-drop");

interface UpstreamCommand { id: string; label: string; tab: string; panel: string; shortcut: string | null; params: string; planned?: string | null; source: string | null }
interface Ledger { pin: string; renames?: Record<string, string>; scope: LedgerScope }
export interface OverlayEntry {
  canonicalId: string;
  toolName: string;
  method: string;
  namespace: string;
  /** One sentence, written here for a command implemented by hand; a registry command's is in its definition. */
  summary?: string;
  effects: "read-only" | "mutating" | "file-io" | "external";
  batchable: boolean;
  supportedVariants: string[];
  rejectedModes: string[];
  dependencies: string[];
  paramsSchema: Record<string, unknown> | null;
  resultSchema: Record<string, unknown> | null;
  authored: boolean;
  /** Generated from the command's definition in src/ops/commands/ (never authored). */
  registry?: true;
  note?: string;
}

const ledger = JSON.parse(fs.readFileSync(path.join(ROOT, "docs/solidcraft-port-ledger.json"), "utf8")) as Ledger;
const registry = JSON.parse(fs.readFileSync(path.join(ROOT, "docs/generated/solidcraft-commands.json"), "utf8")) as { sha: string; commands: UpstreamCommand[] };
const overlayPath = path.join(ROOT, "docs/cad-catalogue.overlay.json");
const existing: Record<string, OverlayEntry> = fs.existsSync(overlayPath) ? (JSON.parse(fs.readFileSync(overlayPath, "utf8")) as { entries: Record<string, OverlayEntry> }).entries : {};

/** The params of commands implemented by hand that src/ops already checks with a schema of the builder. */
const CODE_SCHEMAS = new Map<string, Schema<unknown>>(Object.entries({ ...APPEARANCE_PARAMS, ...MATERIAL_PARAMS, ...CONTACT_PARAMS, ...SECTION_PARAMS }));

const covered = inScope(registry.commands, ledger.scope).sort((a, b) => (a.id < b.id ? -1 : 1));

const READ_ONLY = new Set(["engine.script_types", "model.select", "sketch.inspect", "sketch.solve", "parameters.list", "parameters.users", "parameters.graph", "parameters.complete", "parameters.export", "expr.evaluate", "timeline.inspect", "timeline.dependents", "view.list", "document.inspect", "engine.commands", "engine.describe", "model.faces", "model.edges",
  "model.mesh", "model.threads", "model.body_features", "component.list", "component.links", "component.copies", "joint.list", "component.properties", "component.metadata", "occurrence.properties", "material.list", "material.inspect", "material.properties.validate", "material.properties.directional", "selection.get", "doc.info", "doc.recovery_list", "document.metadata", "document.revision", "sketch.references", "sketch.loose_ends", "sketch.constrainer", "view.status_details", "view.pick"]);
const FILE_IO = new Set(["file.export_face_dxf", "file.export", "file.insert_step", "file.insert_mesh", "file.save_mesh", "file.save", "doc.open", "sketch.export_dxf",
  "file.save_as", "file.revert_saved", "file.export_step", "file.export_stl", "file.export_3mf", "file.export_obj", "file.stl_to_step", "file.export_view_dxf", "doc.recover", "doc.recovery_discard", "sketch.insert_dxf", "sketch.insert_svg", "sketch.insert_airfoil", "sketch.drawing_bounds", "sketch.export_svg", "timeline.export_script", "component.insert_design", "component.update_links", "component.relink", "component.replace_with_link"]);

// History, evaluation-cutoff, camera and document-lifecycle commands never go in a batch: a batch evaluates in
// isolation and publishes at one boundary, so moving the head, the cutoff or the camera inside it means nothing. The
// design's own view basis and its saved views are entries of its log, as any change.
const NOT_BATCHABLE = new Set(["file.new", "timeline.roll_to", "timeline.rollback", "timeline.compute_all"]);
const DESIGN_VIEWS = new Set(["view.frame", "view.save", "view.delete"]);
function batchableOf(id: string, effects: OverlayEntry["effects"]): boolean {
  return effects === "mutating" && !NOT_BATCHABLE.has(id) && !id.startsWith("edit.") && (!id.startsWith("view.") || DESIGN_VIEWS.has(id));
}

function effectsOf(id: string): OverlayEntry["effects"] {
  if (FILE_IO.has(id)) return "file-io";
  if (isSectionCommand(id)) return "mutating";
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
for (const c of covered) {
  const prev = existing[c.id];
  const base: OverlayEntry = {
    canonicalId: c.id,
    toolName: toolOf(c.id),
    method: methodOf(c.id),
    namespace: c.id.split(".")[0]!,
    ...(prev?.summary ? { summary: prev.summary } : {}),
    effects: effectsOf(c.id),
    batchable: batchableOf(c.id, effectsOf(c.id)),
    supportedVariants: [],
    rejectedModes: [],
    dependencies: [],
    paramsSchema: null,
    resultSchema: null,
    authored: false,
  };
  // Authored fields survive regeneration; derived fields are recomputed unless the entry is authored.
  const e: OverlayEntry = prev?.authored ? { ...base, ...prev, method: base.method, namespace: base.namespace } : { ...base, ...(prev ? { supportedVariants: prev.supportedVariants, rejectedModes: prev.rejectedModes, dependencies: prev.dependencies, note: prev.note } : {}) };
  // A registry command's fields come from its definition: the registry wins over a schema written by hand earlier. A
  // builder command's and a read's numbers also take an expression (step P1, decision 49).
  const def = REGISTRY.get(c.id);
  if (def) {
    const params = toJsonSchema(def.params);
    Object.assign(e, { effects: def.effects, supportedVariants: [...(def.supported ?? [])], rejectedModes: [...(def.rejected ?? [])], paramsSchema: registryTakesExpressions(def) ? withExpressionsJson(params) : params, resultSchema: toJsonSchema(def.result), authored: false, registry: true });
    delete e.summary;
  } else delete e.registry;
  const held = CODE_SCHEMAS.get(c.id);
  // A section's numbers take an expression, as a registry command's do.
  if (held) e.paramsSchema = isSectionCommand(c.id) ? withExpressionsJson(toJsonSchema(held)) : toJsonSchema(held);
  e.batchable = batchableOf(c.id, e.effects); // always derived, authored or not
  if (e.note === undefined) delete e.note;
  entries[c.id] = e;
}
// Authored entries that left the scope: carried through a rename, else the run stops.
const dropped: string[] = [];
for (const [id, prev] of Object.entries(existing)) {
  if (!prev.authored || entries[id]) continue;
  const to = ledger.renames?.[id];
  const target = to ? entries[to] : undefined;
  if (target && !target.authored) {
    const carried: OverlayEntry = { ...target, ...(prev.summary ? { summary: prev.summary } : {}), supportedVariants: prev.supportedVariants, rejectedModes: prev.rejectedModes, dependencies: prev.dependencies, paramsSchema: CODE_SCHEMAS.has(to!) ? target.paramsSchema : prev.paramsSchema, resultSchema: prev.resultSchema, authored: true, note: [prev.note, `renamed upstream from ${id}`].filter(Boolean).join(" ") };
    entries[to!] = carried;
    process.stderr.write(`carried authored entry ${id} → ${to} (ledger renames)\n`);
  } else dropped.push(id);
}
if (dropped.length && !allowDrop) {
  for (const id of dropped) process.stderr.write(`authored overlay entry ${id} is no longer in scope and no rename carries it: add it to the ledger's renames map, restore it to the scope, or rerun with --allow-drop\n`);
  process.exit(1);
}
const toolNames = new Map<string, string>();
for (const [id, e] of Object.entries(entries)) {
  const dup = toolNames.get(e.toolName);
  if (dup) throw new Error(`duplicate toolName ${e.toolName} for ${dup} and ${id}`);
  toolNames.set(e.toolName, id);
}

const overlayOut = JSON.stringify({ $comment: "Catalogue overlay (plan D3): one entry per in-scope upstream id. Fields marked authored:true are hand-written and kept by scripts/gen-catalogue.ts; everything else is derived from docs/generated/solidcraft-commands.json and the ledger scope. toolName is the MCP tool; it is looked up here, never parsed back into an id.", pin: ledger.pin, entries }, null, 2) + "\n";

// Ids and every derived string go through JSON.stringify: the generated file is code, the registry is data.
const union = covered.map((c) => `  | ${JSON.stringify(c.id)}`).join("\n");
const catalogue = covered
  .map((c) => {
    const e = entries[c.id]!;
    return `  ${JSON.stringify(c.id)}: { upstreamId: ${JSON.stringify(c.id)}, canonicalId: ${JSON.stringify(e.canonicalId)}, toolName: ${JSON.stringify(e.toolName)}, method: ${JSON.stringify(e.method)}, namespace: ${JSON.stringify(e.namespace)}, effects: ${JSON.stringify(e.effects)}, batchable: ${e.batchable}, label: ${JSON.stringify(c.label)}, tab: ${JSON.stringify(c.tab)}, panel: ${JSON.stringify(c.panel)}, shortcut: ${JSON.stringify(c.shortcut)}, planned: ${JSON.stringify(c.planned ?? null)}, paramsDoc: ${JSON.stringify(c.params)}, source: ${JSON.stringify(c.source)} },`;
  })
  .join("\n");
const tsOut = `// GENERATED by scripts/gen-catalogue.ts from docs/generated/solidcraft-commands.json (upstream ${registry.sha.slice(0, 12)})
// and docs/solidcraft-port-ledger.json (scope). Do not edit. ${covered.length} in-scope commands.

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

// Rows are keyed by the upstream id (the overlay key); the canonical id may diverge from it later.
const byNs = new Map<string, [string, OverlayEntry][]>();
for (const [id, e] of Object.entries(entries)) byNs.set(e.namespace, [...(byNs.get(e.namespace) ?? []), [id, e]]);
let md = `# Method → MCP tool table\n\nGenerated by \`scripts/gen-catalogue.ts\` from the catalogue overlay at upstream \`${ledger.pin.slice(0, 12)}\`; ${covered.length} in-scope commands. Do not edit. Columns: upstream id, CadOps method, MCP tool, effects, batchable, params schema (registry: generated from src/ops/commands/; code: from the schema src/ops checks the params with).\n`;
for (const ns of [...byNs.keys()].sort()) {
  md += `\n## ${ns} (${byNs.get(ns)!.length})\n\n| Upstream id | Method | Tool | Effects | Batchable | Schema |\n|---|---|---|---|---|---|\n`;
  for (const [id, e] of byNs.get(ns)!.sort(([a], [b]) => (a < b ? -1 : 1))) {
    md += `| \`${id}\` | \`${e.method}\` | \`${e.toolName}\` | ${e.effects} | ${e.batchable ? "yes" : "no"} | ${e.registry ? "registry" : CODE_SCHEMAS.has(id) ? "code" : e.paramsSchema ? "authored" : "draft from params doc"} |\n`;
  }
}

// The commands implemented by hand, one line each, so a change of one is a one-line diff.
const undescribed: string[] = [];
const docs = [...COMMAND_IDS].filter((id) => !REGISTRY.has(id) && !OWN_BY_ID.has(id)).sort().flatMap((id) => {
  const e = entries[id];
  if (!e?.summary || !e.paramsSchema) {
    undescribed.push(id);
    return [];
  }
  return [`${JSON.stringify(id)}: ${JSON.stringify({ summary: e.summary, params: e.paramsSchema, result: e.resultSchema, supported: e.supportedVariants, rejected: e.rejectedModes })}`];
});
const docsOut = `{\n${docs.join(",\n")}\n}\n`;

const outputs: [string, string][] = [
  [overlayPath, overlayOut],
  [path.join(ROOT, "spec/cad-catalogue.generated.ts"), tsOut],
  [path.join(ROOT, "docs/generated/cad-tools.md"), md],
  [path.join(ROOT, "src/runtime/generated/command-docs.json"), docsOut],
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
process.stderr.write(`${covered.length} in-scope commands, ${Object.values(entries).filter((e) => e.authored).length} authored entries, ${changed} file(s) ${check ? "stale" : "written"}\n`);
for (const id of undescribed) process.stderr.write(`${id} is implemented by hand, but its entry in docs/cad-catalogue.overlay.json has no ${entries[id]?.summary ? "paramsSchema" : "summary"}: describe_command would have nothing to say of it\n`);
if (check && (changed || undescribed.length)) process.exit(1);
