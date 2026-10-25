#!/usr/bin/env bun
// Generates the ledger's `units[]` rows for every in-scope command id and FeatureKind (plan step 5):
// existing rows are kept as they are, apart from the line of a `source` whose file is the one the pin
// names (upstream edits move it); missing ones are added `not_started` with their upstream source at the
// pin (from docs/generated/solidcraft-commands.json and solidcraft-features.json). Rows whose id left
// the scope are reported, never deleted (a human decides: drop or keep with a note).
// Usage: bun scripts/gen-ledger-units.ts [--check]   (--check: exit 1 when rows would change)

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const USAGE = "usage: bun scripts/gen-ledger-units.ts [--check]\n";
const args = process.argv.slice(2);
for (const a of args) {
  if (a === "-h" || a === "--help") { process.stdout.write(USAGE); process.exit(0); }
  if (a !== "--check") { process.stderr.write(`unknown argument: ${a}\n${USAGE}`); process.exit(2); }
}
const check = args.includes("--check");
const ledgerPath = path.join(ROOT, "docs/solidcraft-port-ledger.json");

interface Unit { id: string; kind: string; source: string | null; target: string | null; status: string; lastReconciled: string | null; workflowTag: string; notes: string }
interface Ledger { pin: string; scope: { ids: string[]; prefixes: string[]; exclude: string[]; featureKinds: string[] }; units: Unit[] }

const ledger = JSON.parse(fs.readFileSync(ledgerPath, "utf8")) as Ledger;
const commands = (JSON.parse(fs.readFileSync(path.join(ROOT, "docs/generated/solidcraft-commands.json"), "utf8")) as { commands: { id: string; source: string | null }[] }).commands;
const features = JSON.parse(fs.readFileSync(path.join(ROOT, "docs/generated/solidcraft-features.json"), "utf8")) as { file: string; line: number; variants: { name: string }[] };

const { ids, prefixes, exclude, featureKinds } = ledger.scope;
const inScope = commands.filter((c) => (ids.includes(c.id) || prefixes.some((p) => c.id.startsWith(p))) && !exclude.includes(c.id));
const existing = new Map(ledger.units.map((u) => [`${u.kind}:${u.id}`, u]));
const variantNames = new Set(features.variants.map((v) => v.name));

let added = 0, moved = 0;
const units: Unit[] = ledger.units.map((u) => {
  // The line follows the pin; a source a human pointed at another file is theirs.
  const at = u.kind === "command" ? commands.find((c) => c.id === u.id)?.source : u.kind === "featureKind" && variantNames.has(u.id) ? `${features.file}:${features.line}` : null;
  const file = (s: string) => s.replace(/:\d+$/, "");
  if (!(at && u.source && file(u.source) === file(at) && u.source !== at)) return u;
  moved++;
  return { ...u, source: at };
});
for (const c of inScope) {
  if (existing.has(`command:${c.id}`)) continue;
  units.push({ id: c.id, kind: "command", source: c.source, target: null, status: "not_started", lastReconciled: null, workflowTag: "unresolved", notes: c.source ? "" : "registered through code the extractor does not index; source unknown" });
  added++;
}
for (const k of featureKinds) {
  if (existing.has(`featureKind:${k}`)) continue;
  if (!variantNames.has(k)) process.stderr.write(`warning: featureKinds entry ${k} is not a variant at the pin\n`);
  units.push({ id: k, kind: "featureKind", source: `${features.file}:${features.line}`, target: null, status: "not_started", lastReconciled: null, workflowTag: "unresolved", notes: "" });
  added++;
}
const scopeIds = new Set(inScope.map((c) => c.id));
const stray = units.filter((u) => (u.kind === "command" && !scopeIds.has(u.id)) || (u.kind === "featureKind" && !featureKinds.includes(u.id)));
for (const u of stray) process.stderr.write(`note: row ${u.kind}:${u.id} is no longer in scope; drop it or keep it with a note\n`);

const order: Record<string, number> = { command: 0, featureKind: 1, sketchModule: 2, fixture: 3, skill: 4 };
units.sort((a, b) => (order[a.kind] ?? 9) - (order[b.kind] ?? 9) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
const out = JSON.stringify({ ...ledger, units }, null, 2) + "\n";
const changed = out !== fs.readFileSync(ledgerPath, "utf8");
process.stderr.write(`${units.length} units (${added} added, ${moved} source lines moved, ${units.filter((u) => u.status === "ported" || u.status === "reconciled").length} ported or reconciled, ${stray.length} out of scope)${changed ? (check ? ": ledger is stale" : ": ledger written") : ": no change"}\n`);
if (changed && !check) fs.writeFileSync(ledgerPath, out);
if (changed && check) process.exit(1);
