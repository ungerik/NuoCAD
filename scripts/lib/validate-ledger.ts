#!/usr/bin/env bun
// Validates the ledger JSON against docs/solidcraft-port-ledger.schema.json (E_LEDGER_SCHEMA) and the
// discipline rules the schema cannot express (E_LEDGER_DISCIPLINE): a ported|reconciled row carries a
// lastReconciled SHA and an existing target file; a dropped row carries a note.
// Usage: bun scripts/lib/validate-ledger.ts [<ledger.json>] [--root <dir>]   Exit 0 ok, 1 invalid, 2 usage.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Ajv2020 from "ajv/dist/2020.js";

const USAGE = "usage: bun scripts/lib/validate-ledger.ts [<ledger.json>] [--root <dir>]\n";
function usage(message: string): never {
  process.stderr.write(`${message}\n${USAGE}`);
  process.exit(2);
}
let rootArg: string | undefined, fileArg: string | undefined;
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
  const a = args[i]!;
  if (a === "-h" || a === "--help") { process.stdout.write(USAGE); process.exit(0); }
  else if (a === "--root") { rootArg = args[++i]; if (!rootArg) usage("--root needs a directory"); }
  else if (a.startsWith("-")) usage(`unknown argument: ${a}`);
  else if (fileArg) usage(`unexpected argument: ${a}`);
  else fileArg = a;
}
const ROOT = rootArg ? path.resolve(rootArg) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const file = fileArg ?? path.join(ROOT, "docs/solidcraft-port-ledger.json");
const schemaPath = path.join(ROOT, "docs/solidcraft-port-ledger.schema.json");

const schema = JSON.parse(fs.readFileSync(schemaPath, "utf8"));
const data = JSON.parse(fs.readFileSync(file, "utf8")) as { units: { id: string; kind: string; status: string; lastReconciled?: string | null; target?: string | null; notes: string }[] };
const ajv = new Ajv2020({ allErrors: true });
let bad = 0;
if (!ajv.validate(schema, data)) {
  for (const e of ajv.errors ?? []) {
    process.stderr.write(`E_LEDGER_SCHEMA: ledger invalid at ${e.instancePath || "/"}: ${e.message ?? "invalid"}\n`);
    bad++;
  }
  process.stderr.write("see: docs/solidcraft-porting-guide.md#e_ledger_schema\nfix: correct the row named by the JSON pointer\n");
  process.exit(1);
}
for (const [i, u] of data.units.entries()) {
  const row = `${u.kind}:${u.id} (/units/${i})`;
  if (u.status === "ported" || u.status === "reconciled") {
    if (!u.lastReconciled) { process.stderr.write(`E_LEDGER_DISCIPLINE: ledger row ${row}: status ${u.status} needs lastReconciled\n`); bad++; }
    if (!u.target) { process.stderr.write(`E_LEDGER_DISCIPLINE: ledger row ${row}: status ${u.status} needs a target\n`); bad++; }
    else {
      const targetFile = u.target.split("#")[0]!;
      if (!fs.existsSync(path.join(ROOT, targetFile))) { process.stderr.write(`E_LEDGER_DISCIPLINE: ledger row ${row}: target ${targetFile} does not exist\n`); bad++; }
    }
  }
  if (u.status === "dropped" && !u.notes) { process.stderr.write(`E_LEDGER_DISCIPLINE: ledger row ${row}: a dropped row needs a note\n`); bad++; }
}
if (bad) {
  process.stderr.write("see: docs/solidcraft-porting-guide.md#e_ledger_discipline\nfix: complete the row in the same commit as the code\n");
  process.exit(1);
}
process.stderr.write(`${path.relative(ROOT, file)}: ${data.units.length} units valid\n`);
