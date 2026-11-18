#!/usr/bin/env bun
// Validates a batch JSON file (spec/examples/*.batch.json) against docs/cad-catalogue.overlay.json:
// every command is in scope and batchable; params match the authored paramsSchema where one exists
// (a $ref stands for a result field whose type is not known here: params pass when they validate with
// each $ref read as a string or as a number, and schema errors at a $ref position are not reported);
// $ref targets are earlier steps only (a forward reference is rejected); the batch carries
// operationId and expected_revision. Exit 0 ok, 1 invalid, 2 usage.
// Usage: bun scripts/lib/validate-batch.ts <batch.json> [--overlay <path>]

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Ajv2020 from "ajv/dist/2020.js";

const USAGE = "usage: bun scripts/lib/validate-batch.ts <batch.json> [--overlay <path>]\n";
function usage(message: string): never {
  process.stderr.write(`${message}\n${USAGE}`);
  process.exit(2);
}
let file: string | undefined, overlayArg: string | undefined;
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
  const a = args[i]!;
  if (a === "-h" || a === "--help") { process.stdout.write(USAGE); process.exit(0); }
  else if (a === "--overlay") { overlayArg = args[++i]; if (!overlayArg) usage("--overlay needs a path"); }
  else if (a.startsWith("-")) usage(`unknown argument: ${a}`);
  else if (file) usage(`unexpected argument: ${a}`);
  else file = a;
}
if (!file) usage("a batch file is required");
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const overlayPath = overlayArg ?? path.join(root, "docs/cad-catalogue.overlay.json");

interface Overlay { entries: Record<string, { batchable: boolean; effects: string; paramsSchema: Record<string, unknown> | null }> }
interface Batch { operationId?: unknown; expected_revision?: unknown; steps?: { command?: unknown; params?: unknown; intent?: unknown }[] }

const overlay = JSON.parse(fs.readFileSync(overlayPath, "utf8")) as Overlay;
const batch = JSON.parse(fs.readFileSync(file, "utf8")) as Batch;
const errors: string[] = [];
const REF = /^#\/steps\/(\d+)\/result\/[A-Za-z_][A-Za-z0-9_./]*$/;

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
if (!isObject(batch)) {
  process.stderr.write(`${path.relative(root, file)}: batch: the file must hold one JSON object\nsee: docs/solidcraft-porting-guide.md#e_overlay\n`);
  process.exit(1);
}
// The envelope is spec/cad-api.ts BatchParams and BatchStep (plus a `$comment` annotation): anything else
// would be dropped by the runtime.
for (const k of Object.keys(batch)) if (!["steps", "operationId", "expected_revision", "$comment"].includes(k)) errors.push(`batch: unknown key ${k} (BatchParams has steps, operationId, expected_revision)`);
// The runtime's limits (src/log/document.ts MAX_ID_CHARS, MAX_INTENT_CHARS).
if (typeof batch.operationId !== "string" || !batch.operationId || batch.operationId.length > 200) errors.push("batch: operationId must be a non-empty string of at most 200 characters");
if (!Number.isInteger(batch.expected_revision) || (batch.expected_revision as number) < 0) errors.push("batch: expected_revision is required (a non-negative integer)");
if (!Array.isArray(batch.steps) || batch.steps.length === 0) errors.push("batch: steps must be a non-empty array");

/** Params pointers (as Ajv's instancePath) that hold a $ref, per step. */
const refsAt = new Map<number, string[]>();

/** Replace {$ref} placeholders with a dummy string, check their targets, and record where they sit. */
function substitute(value: unknown, stepIndex: number, pointer: string): unknown {
  if (Array.isArray(value)) return value.map((v, i) => substitute(v, stepIndex, `${pointer}/${i}`));
  if (value && typeof value === "object") {
    const o = value as Record<string, unknown>;
    if (typeof o["$ref"] === "string" && Object.keys(o).length === 1) {
      const m = REF.exec(o["$ref"]);
      if (!m) errors.push(`step ${stepIndex} ${pointer}: malformed $ref ${o["$ref"]} (expected #/steps/<n>/result/<field>)`);
      else if (Number(m[1]) >= stepIndex) errors.push(`step ${stepIndex} ${pointer}: forward reference to step ${m[1]} is rejected (only earlier steps)`);
      refsAt.set(stepIndex, [...(refsAt.get(stepIndex) ?? []), pointer.slice("/params".length)]);
      return "ref:" + o["$ref"];
    }
    return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, substitute(v, stepIndex, `${pointer}/${k}`)]));
  }
  return value;
}

/** Whether the params validate with some choice of a string or a number at each $ref (a $ref under a oneOf
 *  fails every branch with the wrong placeholder type, and the error lands above the $ref). */
function anyPlaceholderValid(validate: (v: unknown) => boolean, params: unknown, refs: readonly string[]): boolean {
  if (refs.length === 0 || refs.length > 8) return false;
  for (let mask = 1; mask < 1 << refs.length; mask++) {
    const variant = structuredClone(params) as Record<string, unknown>;
    refs.forEach((pointer, k) => {
      if (!(mask & (1 << k))) return;
      const keys = pointer.split("/").slice(1);
      let at: Record<string, unknown> = variant;
      for (const key of keys.slice(0, -1)) at = at[key] as Record<string, unknown>;
      at[keys.at(-1)!] = 0;
    });
    if (validate(variant)) return true;
  }
  return false;
}

const ajv = new Ajv2020({ allErrors: true, strict: false });
(Array.isArray(batch.steps) ? batch.steps : []).forEach((step: unknown, i) => {
  if (!isObject(step)) {
    errors.push(`step ${i}: must be an object {command, params, intent}`);
    return;
  }
  for (const k of Object.keys(step)) if (!["command", "params", "intent", "$comment"].includes(k)) errors.push(`step ${i}: unknown key ${k} (a step has command, params, intent)`);
  if (!isObject(step.params)) errors.push(`step ${i}: params must be an object of named parameters`);
  const cmd = String(step.command);
  const entry = overlay.entries[cmd];
  if (!entry) {
    errors.push(`step ${i}: ${cmd} is not in the catalogue scope`);
    return;
  }
  if (!entry.batchable) errors.push(`step ${i}: ${cmd} is not batchable (effects: ${entry.effects})`);
  if (typeof step.intent !== "string" || !step.intent || step.intent.length > 1000) errors.push(`step ${i}: intent must be a non-empty sentence of at most 1000 characters`);
  const params = substitute(isObject(step.params) ? step.params : {}, i, "/params");
  if (entry.paramsSchema) {
    const validate = ajv.compile(entry.paramsSchema);
    const refs = refsAt.get(i) ?? [];
    if (!validate(params) && !anyPlaceholderValid(validate, params, refs)) {
      const atRef = (at: string) => refs.some((r) => at === r || at.startsWith(`${r}/`));
      for (const e of validate.errors ?? []) if (!atRef(e.instancePath)) errors.push(`step ${i} (${cmd}) params${e.instancePath}: ${e.message ?? "invalid"}`);
    }
  }
});

if (errors.length) {
  for (const e of errors) process.stderr.write(`${path.relative(root, file)}: ${e}\n`);
  process.stderr.write(`see: docs/solidcraft-porting-guide.md#e_overlay\nfix: correct the batch: params must match the command's paramsSchema, a $ref may only point at an earlier step\n`);
  process.exit(1);
}
process.stderr.write(`${path.relative(root, file)}: ${(batch.steps as unknown[]).length} steps valid against the overlay\n`);
