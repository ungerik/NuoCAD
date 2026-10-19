#!/usr/bin/env bun
// Validates a batch JSON file (spec/examples/*.batch.json) against docs/cad-catalogue.overlay.json:
// every command is in scope and batchable; params match the authored paramsSchema where one exists
// ($ref placeholders are substituted with a type-appropriate dummy before schema validation);
// $ref targets are earlier steps only (a forward reference is rejected); the batch carries
// operationId and expected_revision. Exit 0 ok, 1 invalid, 2 usage.
// Usage: bun scripts/lib/validate-batch.ts <batch.json> [--overlay <path>]

import fs from "node:fs";
import path from "node:path";
import Ajv2020 from "ajv/dist/2020.js";

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith("--"));
if (!file) {
  process.stderr.write("usage: bun scripts/lib/validate-batch.ts <batch.json> [--overlay <path>]\n");
  process.exit(2);
}
const overlayIdx = args.indexOf("--overlay");
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../..");
const overlayPath = overlayIdx >= 0 ? args[overlayIdx + 1]! : path.join(root, "docs/cad-catalogue.overlay.json");

interface Overlay { entries: Record<string, { batchable: boolean; effects: string; paramsSchema: Record<string, unknown> | null }> }
interface Batch { operationId?: unknown; expected_revision?: unknown; steps?: { command?: unknown; params?: unknown; intent?: unknown }[] }

const overlay = JSON.parse(fs.readFileSync(overlayPath, "utf8")) as Overlay;
const batch = JSON.parse(fs.readFileSync(file, "utf8")) as Batch;
const errors: string[] = [];
const REF = /^#\/steps\/(\d+)\/result\/[A-Za-z_][A-Za-z0-9_./]*$/;

if (typeof batch.operationId !== "string" || !batch.operationId) errors.push("batch: operationId must be a non-empty string");
if (typeof batch.expected_revision !== "number") errors.push("batch: expected_revision is required (a number)");
if (!Array.isArray(batch.steps) || batch.steps.length === 0) errors.push("batch: steps must be a non-empty array");

/** Replace {$ref} placeholders with a dummy of the right shape and record the referenced step indexes. */
function substitute(value: unknown, stepIndex: number, pointer: string): unknown {
  if (Array.isArray(value)) return value.map((v, i) => substitute(v, stepIndex, `${pointer}/${i}`));
  if (value && typeof value === "object") {
    const o = value as Record<string, unknown>;
    if (typeof o["$ref"] === "string" && Object.keys(o).length === 1) {
      const m = REF.exec(o["$ref"]);
      if (!m) errors.push(`step ${stepIndex} ${pointer}: malformed $ref ${o["$ref"]} (expected #/steps/<n>/result/<field>)`);
      else if (Number(m[1]) >= stepIndex) errors.push(`step ${stepIndex} ${pointer}: forward reference to step ${m[1]} is rejected (only earlier steps)`);
      return "ref:" + o["$ref"];
    }
    return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, substitute(v, stepIndex, `${pointer}/${k}`)]));
  }
  return value;
}

const ajv = new Ajv2020({ allErrors: true, strict: false });
(batch.steps ?? []).forEach((step, i) => {
  const cmd = String(step.command);
  const entry = overlay.entries[cmd];
  if (!entry) {
    errors.push(`step ${i}: ${cmd} is not in the catalogue scope`);
    return;
  }
  if (!entry.batchable) errors.push(`step ${i}: ${cmd} is not batchable (effects: ${entry.effects})`);
  if (typeof step.intent !== "string" || !step.intent) errors.push(`step ${i}: intent must be a non-empty sentence`);
  const params = substitute(step.params ?? {}, i, "/params");
  if (entry.paramsSchema) {
    const validate = ajv.compile(entry.paramsSchema);
    if (!validate(params)) {
      for (const e of validate.errors ?? []) errors.push(`step ${i} (${cmd}) params${e.instancePath}: ${e.message ?? "invalid"}`);
    }
  }
});

if (errors.length) {
  for (const e of errors) process.stderr.write(`${path.relative(root, file)}: ${e}\n`);
  process.stderr.write(`see: docs/solidcraft-porting-guide.md#e_overlay\nfix: correct the batch; a $ref may only point at an earlier step\n`);
  process.exit(1);
}
process.stderr.write(`${path.relative(root, file)}: ${batch.steps!.length} steps valid against the overlay\n`);
