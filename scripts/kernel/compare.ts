// Runs the kernel gate's frozen set on two adapters side by side and sums up what was compared
// (docs/kernel-gate-km0-measuring.md, "Running two adapters side by side").
//
// Exit 0 when every member of the set that was asked for ran, was compared and passed, and nothing differs; 1 otherwise;
// 2 on wrong usage.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { frozenFiles, frozenSet } from "../../tests/kernel-gate/frozen.js";
import { METHODS } from "../../tests/kernel-gate/methods.js";
import type { GateReport } from "../../tests/kernel-gate/switch.js";
import { verdictOf, type VitestResult } from "../../tests/kernel-gate/verdict.js";
import { isRecordedPart } from "../../tests/shards.js";
import { readFlags, withoutSwitches } from "./args.js";

const USAGE = `usage: bun scripts/kernel/compare.ts [--second <file>] [--alone] [--disturb] [--json <file>] [<test file>...]
  --second <file>  the second adapter (tests/kernel-gate/adapter.ts); without it today's once more, bundled so that it
                   has an OCCT instance of its own (with --alone: on the instance the tests use)
  --alone          the second adapter in today's place, nothing compared
  --disturb        unrelated memory allocated before every call
  --json <file>    writes the outcome as data
  <test file>...   only the set's tests in these files`;
const ROOT = path.resolve(import.meta.dirname, "..", "..");
const { given, rest: named } = readFlags(USAGE, { "--second": true, "--alone": false, "--disturb": false, "--json": true }, true);
const second = given.get("--second")?.at(-1), json = given.get("--json")?.at(-1), isAlone = given.has("--alone"), disturb = given.has("--disturb");

const set = frozenSet();
const parts = fs.readdirSync(path.join(ROOT, "tests")).map((f) => `tests/${f}`).filter(isRecordedPart);
// Inside the repository, where the module runner of the tests with a browser environment finds a file.
fs.mkdirSync(path.join(ROOT, "node_modules/.cache"), { recursive: true });
const dir = fs.mkdtempSync(path.join(ROOT, "node_modules/.cache/kernel-compare-"));
try {
  process.exitCode = run() ? 0 : 1;
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}

function run(): boolean {
  const adapter: Record<string, string> = second ? { KERNEL_SECOND: second } : {};
  if (!second && !isAlone) {
    adapter.KERNEL_SECOND = "tests/kernel-gate/today-apart.ts";
    adapter.KERNEL_APART = path.join(dir, "today-apart.mjs");
    const built = spawnSync("bun", ["build", "tests/kernel-gate/today.ts", "--target=node", "--format=esm", `--outfile=${adapter.KERNEL_APART}`], { cwd: ROOT, stdio: ["ignore", "ignore", "inherit"] });
    if (built.status !== 0) return false;
  }
  const resultFile = path.join(dir, "vitest.json"), reportDir = path.join(dir, "reports");
  // Two adapters and the reads that compare them take a slow test past vitest's usual minute.
  const vitest = spawnSync("bunx", ["vitest", "run", "--reporter=json", `--outputFile=${resultFile}`, "--testTimeout=300000", "--hookTimeout=300000", ...(named.length ? named : frozenFiles(set, parts))], {
    cwd: ROOT,
    stdio: ["ignore", "ignore", "inherit"],
    env: { ...withoutSwitches(), KERNEL: isAlone ? "second" : "both", KERNEL_SET: "frozen", KERNEL_REPORT: reportDir, ...adapter, ...(disturb ? { KERNEL_DISTURB: "1" } : {}) },
  });
  if (!fs.existsSync(resultFile)) {
    console.error("vitest wrote no result");
    return false;
  }
  const result = JSON.parse(fs.readFileSync(resultFile, "utf8")) as VitestResult;
  const reports = fs.existsSync(reportDir) ? fs.readdirSync(reportDir).map((f) => JSON.parse(fs.readFileSync(path.join(reportDir, f), "utf8")) as GateReport) : [];
  const v = verdictOf(set, result, reports, named, ROOT, vitest.status);

  console.log(`second adapter: ${reports[0]?.second ?? "?"}${isAlone ? ", alone" : ""}${disturb ? ", memory disturbed before every call" : ""}`);
  console.log(`${v.passed} tests passed, ${v.failed.length} failed, results differ in ${v.differing.length}\n`);
  console.log("method          calls  refused  differ  bodies      numbers  same bits  worst share of tolerance   meshes  same triangles");
  for (const m of METHODS) {
    const t = v.methods[m];
    if (t) console.log(`${m.padEnd(13)} ${String(t.calls).padStart(7)} ${String(t.refused).padStart(8)} ${String(t.different).padStart(7)} ${String(t.bodies).padStart(7)} ${String(t.values).padStart(12)} ${(t.values ? `${((100 * t.identical) / t.values).toFixed(3)}%` : "").padStart(10)} ${(t.values ? t.worst.toExponential(1) : "").padStart(25)} ${String(t.meshes || "").padStart(8)} ${String(t.meshes ? t.sameMeshes : "").padStart(15)}`);
  }
  for (const f of v.filesFailed) console.log(`\nFILE FAILED ${f.file}\n${f.message.slice(0, 600)}`);
  for (const t of v.failed) console.log(`\nFAILED ${t.file}: ${t.name}\n${t.why.slice(0, 1200)}`);
  for (const m of v.notRun) console.log(`\nNOT RUN ${m}`);
  for (const m of v.notCompared) console.log(`\nNOT COMPARED ${m}`);
  for (const f of v.noMember) console.log(`\nNO TEST OF THE SET in ${f}`);
  if (!v.ok) console.log(`\nNOT IN AGREEMENT: see above; vitest ended with ${vitest.status ?? vitest.signal}`);
  if (json) fs.writeFileSync(json, `${JSON.stringify({ second: reports[0]?.second, alone: isAlone, disturb, ...v }, null, 1)}\n`);
  return v.ok;
}
