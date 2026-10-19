#!/usr/bin/env bun
// Measures the token budget floor of the basic-set MCP tool schemas (plan D12): builds the tools array
// from the catalogue overlay (authored paramsSchema where present, else a draft JSON Schema derived from
// upstream's params doc) and sends it to Anthropic's messages.count_tokens. The count is a floor: draft
// schemas understate the final ones. Recorded in docs/cad-api.md with the date, model id and fallback count.
//
// Usage: bun scripts/count-tool-tokens.ts [--dry-run] [--model <id>] [--out <json>]
//        (fallback runner: bun x tsx scripts/count-tool-tokens.ts)
// Needs ANTHROPIC_API_KEY unless --dry-run. Never prints the key or any request header.
// Exit 0 ok · 1 check failed · 2 usage · 3 environment (E_NO_API_KEY, E_AUTH, E_RATE_LIMIT, E_NETWORK).

import fs from "node:fs";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";

/** Mirror of scripts/lib/errors.sh's code set; scripts/check-port-docs.sh diffs the two (E_CODE_UNANCHORED). */
export const ERROR_CODES = [
  "E_PREREQ", "E_PIN_MISSING", "E_TOOLCHAIN", "E_ENUM_NOT_FOUND", "E_ENUM_PARSE", "E_CLI_SHAPE", "E_COUNT_MISMATCH",
  "E_WORKTREE_EXISTS", "E_BUILD", "E_UNKNOWN_ID", "E_BROKEN_LINK", "E_STALE_RENDER", "E_LEDGER_SCHEMA", "E_FEATUREKINDS",
  "E_OVERLAY", "E_MANIFEST", "E_LEDGER_DISCIPLINE", "E_CODE_UNANCHORED", "E_ASSET_MISSING", "E_NO_API_KEY", "E_AUTH",
  "E_MODEL", "E_RATE_LIMIT", "E_NETWORK",
] as const;

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const DEFAULT_MODEL = "claude-opus-5-5";

function fail(code: (typeof ERROR_CODES)[number], what: string, fix: string, exit: number): never {
  process.stderr.write(`${code}: ${what}\nsee: docs/solidcraft-porting-guide.md#${code.toLowerCase()}\nfix: ${fix}\n`);
  process.exit(exit);
}

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const modelIdx = args.indexOf("--model");
const model = modelIdx >= 0 ? args[modelIdx + 1] : DEFAULT_MODEL;
const outIdx = args.indexOf("--out");
const outFile = outIdx >= 0 ? args[outIdx + 1] : null;
if (!model || args.some((a, i) => a.startsWith("--") && !["--dry-run", "--model", "--out"].includes(a) && i !== modelIdx + 1)) {
  process.stderr.write("usage: bun scripts/count-tool-tokens.ts [--dry-run] [--model <id>] [--out <json>]\n");
  process.exit(2);
}

interface Overlay { entries: Record<string, { toolName: string; effects: string; paramsSchema: Record<string, unknown> | null; supportedVariants: string[]; rejectedModes: string[] }> }
interface Registry { commands: { id: string; label: string; params: string }[] }
const overlay = JSON.parse(fs.readFileSync(path.join(ROOT, "docs/cad-catalogue.overlay.json"), "utf8")) as Overlay;
const registry = JSON.parse(fs.readFileSync(path.join(ROOT, "docs/generated/solidcraft-commands.json"), "utf8")) as Registry;
const byId = new Map(registry.commands.map((c) => [c.id, c]));

/** Draft schema from upstream's one-line params doc: `name: …`, `name?: …` keys with a type guess. */
function draftSchema(doc: string): { schema: Record<string, unknown>; guessed: number; opaque: number } {
  const props: Record<string, unknown> = {};
  const required: string[] = [];
  let guessed = 0, opaque = 0;
  const re = /\b([a-z][a-z0-9_]*)(\?)?:\s*([^;|]*)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(doc))) {
    const [, name, opt, rest] = m;
    const hint = (rest ?? "").trim().slice(0, 80);
    let t: Record<string, unknown>;
    if (/^\[x,\s*y\]/.test(hint) || /\[x,y\]/.test(hint)) t = { type: "array", items: { type: "number" }, minItems: 2, maxItems: 2 };
    else if (/^\[x,\s*y,\s*z\]/.test(hint) || /\[x,y,z\]/.test(hint)) t = { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3 };
    else if (/^bool/.test(hint)) t = { type: "boolean" };
    else if (/^(expr|number|deg|mm)\b/.test(hint) || /^\d/.test(hint)) t = { type: ["number", "string"] };
    else if (/^\[(names|ids|refs|body|curve ids|exprs?)/.test(hint)) t = { type: "array", items: { type: "string" } };
    else if (/^[a-z_]+(\|[a-z_]+)+/.test(hint)) t = { enum: hint.match(/^[a-z_]+(\|[a-z_]+)+/)![0].split("|") };
    else if (/^(id|name|string|path)\b/.test(hint)) t = { type: "string" };
    else { t = { description: hint }; opaque++; guessed--; }
    guessed++;
    props[name!] = { ...t, ...(hint && !("description" in t) ? { description: hint } : {}) };
    if (!opt) required.push(name!);
  }
  return { schema: { type: "object", properties: props, ...(required.length ? { required } : {}) }, guessed, opaque };
}

const tools: { name: string; description: string; input_schema: Record<string, unknown> }[] = [];
let authored = 0, fallback = 0, opaqueTotal = 0;
for (const [id, e] of Object.entries(overlay.entries).sort()) {
  const up = byId.get(id);
  const label = up?.label ?? id;
  const doc = up?.params ?? "";
  let schema: Record<string, unknown>;
  if (e.paramsSchema) { schema = e.paramsSchema; authored++; }
  else {
    const d = draftSchema(doc);
    schema = d.schema;
    fallback++;
    opaqueTotal += d.opaque;
  }
  const meta = { intent: { type: "string", description: "why this step, one sentence" }, expected_revision: { type: "integer" }, operationId: { type: "string" } };
  const input = e.effects === "read-only" ? schema : { ...schema, properties: { ...(schema["properties"] as object), ...meta }, required: [...((schema["required"] as string[]) ?? []), "intent", "expected_revision", "operationId"] };
  const desc = `${label} (${id}). ${e.effects}.` + (e.rejectedModes.length ? ` Not supported: ${e.rejectedModes.slice(0, 3).join("; ")}.` : "") + (e.paramsSchema ? "" : ` Params: ${doc.slice(0, 300)}`);
  tools.push({ name: e.toolName, description: desc.replace(/\s+/g, " ").trim(), input_schema: input });
}
for (const name of ["execute", "batch", "list_commands", "get_state", "get_history", "get_operation"]) {
  tools.push({ name, description: `NuoCAD ${name} (non-catalogue tool).`, input_schema: { type: "object" } });
}

const serialised = JSON.stringify(tools);
const summary = { date: new Date().toISOString().slice(0, 10), model, toolCount: tools.length, authoredSchemas: authored, fallbackSchemas: fallback, opaqueParams: opaqueTotal, serialisedBytes: serialised.length };

if (dryRun) {
  process.stdout.write(JSON.stringify({ ...summary, tokens: null, tools }, null, 1) + "\n");
  process.stderr.write(`dry run: ${tools.length} tools, ${authored} authored, ${fallback} of ${authored + fallback} params schemas fell back to a draft (${opaqueTotal} opaque params), ${serialised.length} bytes serialised\n`);
  process.exit(0);
}

if (!process.env["ANTHROPIC_API_KEY"]) fail("E_NO_API_KEY", "ANTHROPIC_API_KEY is not set", "export ANTHROPIC_API_KEY=… (or use --dry-run)", 3);
const client = new Anthropic({ maxRetries: 3 });
try {
  const res = await client.messages.countTokens({
    model,
    messages: [{ role: "user", content: "Build a 40 by 30 plate, 20 thick, with rounded vertical corners." }],
    tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.input_schema as never })),
  });
  const out = { ...summary, tokens: res.input_tokens };
  process.stdout.write(JSON.stringify(out, null, 1) + "\n");
  if (outFile) fs.writeFileSync(outFile, JSON.stringify(out, null, 1) + "\n");
  process.stderr.write(`${res.input_tokens} input tokens for ${tools.length} tools on ${model}; ${fallback} of ${authored + fallback} params schemas fell back to a draft\n`);
} catch (e) {
  const err = e as { status?: number; headers?: Record<string, string>; message?: string; name?: string };
  const rid = err.headers?.["request-id"] ?? "unknown";
  if (err.status === 401) fail("E_AUTH", `authentication failed (request-id ${rid})`, "re-export ANTHROPIC_API_KEY; no retry", 3);
  if (err.status === 404) fail("E_MODEL", `model not found: ${model} (request-id ${rid})`, "pass --model <id>", 2);
  if (err.status === 429 || err.status === 529) fail("E_RATE_LIMIT", `rate limited after retries (request-id ${rid})`, "wait and rerun", 3);
  if (err.status === undefined) fail("E_NETWORK", `network error: ${err.name ?? "unknown"}`, "check the connection or proxy", 3);
  fail("E_NETWORK", `HTTP ${err.status} (request-id ${rid})`, "inspect the response; the key is never printed", 3);
}
