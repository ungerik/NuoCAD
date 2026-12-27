// Runs the kernel gate's frozen set on two adapters side by side and sums up what was compared
// (docs/kernel-gate-km0-measuring.md, "Running the harness").
//
//   bun scripts/kernel/compare.ts [--second <file>] [--alone] [--disturb] [--json <file>] [<test file>...]
//
// --second   the second adapter (tests/kernel-gate/adapter.ts); without it today's once more, bundled so that it has an
//            OCCT instance of its own (with --alone on the instance the tests use, whose KernelFailure the app knows)
// --alone    the second adapter in today's place, nothing compared
// --disturb  unrelated memory allocated before every call
// Test files narrow the run to those of the set. Exit 1 when a test fails or a result differs.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { frozenFiles, frozenSet } from "../../tests/kernel-gate/frozen.js";
import { METHODS } from "../../tests/kernel-gate/methods.js";
import type { MethodTally } from "../../tests/kernel-gate/pair.js";
import type { GateReport } from "../../tests/kernel-gate/switch.js";
import { isRecordedPart } from "../../tests/shards.js";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const args = process.argv.slice(2);
const flag = (name: string): boolean => args.includes(name) && !!args.splice(args.indexOf(name), 1);
const option = (name: string): string | undefined => {
  if (!args.includes(name)) return undefined;
  const v = args.splice(args.indexOf(name), 2)[1];
  if (!v || v.startsWith("--")) throw new Error(`${name} needs a file`);
  return v;
};
const second = option("--second"), json = option("--json"), isAlone = flag("--alone"), disturb = flag("--disturb");
const unknown = args.find((a) => a.startsWith("--"));
if (unknown) throw new Error(`no option ${unknown}`);

const set = frozenSet();
const parts = fs.readdirSync(path.join(ROOT, "tests")).map((f) => `tests/${f}`).filter(isRecordedPart);
const files = args.length ? args : frozenFiles(set, parts);
// Inside the repository, where the module runner of the tests with a browser environment finds a file.
fs.mkdirSync(path.join(ROOT, "node_modules/.cache"), { recursive: true });
const dir = fs.mkdtempSync(path.join(ROOT, "node_modules/.cache/kernel-compare-"));
const apart = !second && !isAlone;
if (apart) {
  const built = spawnSync("bun", ["build", "tests/kernel-gate/today.ts", "--target=node", "--format=esm", `--outfile=${path.join(dir, "today-apart.mjs")}`], { cwd: ROOT, stdio: ["ignore", "ignore", "inherit"] });
  if (built.status !== 0) process.exit(1);
}
// Two adapters and the reads that compare them take a slow test past vitest's usual minute.
const run = spawnSync("bunx", ["vitest", "run", "--reporter=json", `--outputFile=${path.join(dir, "vitest.json")}`, "--testTimeout=300000", ...files], {
  cwd: ROOT,
  stdio: ["ignore", "ignore", "inherit"],
  env: { ...process.env, KERNEL: isAlone ? "second" : "both", KERNEL_SET: "frozen", KERNEL_REPORT: path.join(dir, "reports"), ...(second ? { KERNEL_SECOND: second } : apart ? { KERNEL_SECOND: "tests/kernel-gate/today-apart.ts", KERNEL_APART: path.join(dir, "today-apart.mjs") } : {}), ...(disturb ? { KERNEL_DISTURB: "1" } : {}) },
});
if (!fs.existsSync(path.join(dir, "vitest.json"))) {
  console.error("vitest wrote no result");
  process.exit(1);
}

interface VitestResult {
  readonly testResults: readonly { readonly name: string; readonly status: string; readonly message: string; readonly assertionResults: readonly { readonly fullName: string; readonly status: string; readonly failureMessages?: readonly string[] }[] }[];
}
const result = JSON.parse(fs.readFileSync(path.join(dir, "vitest.json"), "utf8")) as VitestResult;
const reports = fs.existsSync(path.join(dir, "reports")) ? fs.readdirSync(path.join(dir, "reports")).map((f) => JSON.parse(fs.readFileSync(path.join(dir, "reports", f), "utf8")) as GateReport) : [];
const plain = (title: string): string => title.replaceAll(" > ", " ");
const all = result.testResults.flatMap((f) => f.assertionResults.map((t) => ({ file: path.relative(ROOT, f.name), ...t })));
const failed = all.filter((t) => t.status === "failed");
const passed = all.filter((t) => t.status === "passed").length;
const differing = reports.flatMap((r) => r.tests.filter((t) => t.differs).map((t) => ({ file: r.file, name: t.name, differs: t.differs! })));

const total: Partial<Record<string, MethodTally>> = {};
for (const r of reports) {
  for (const [m, t] of Object.entries(r.tallies)) {
    const sum = (total[m] ??= { values: 0, identical: 0, worst: 0, meshes: 0, sameMeshes: 0, calls: 0, refused: 0, bodies: 0, different: 0 });
    for (const k of Object.keys(sum) as (keyof MethodTally)[]) sum[k] = k === "worst" ? Math.max(sum[k], t[k]) : sum[k] + t[k];
  }
}

console.log(`second adapter: ${reports[0]?.second ?? "?"}${isAlone ? ", alone" : ""}${disturb ? ", memory disturbed before every call" : ""}`);
console.log(`${passed} tests passed, ${failed.length} failed, ${differing.length} of them because results differ\n`);
console.log("method          calls  refused  differ  bodies      numbers  same bits  worst share of tolerance   meshes  same triangles");
for (const m of METHODS) {
  const t = total[m];
  if (t) console.log(`${m.padEnd(13)} ${String(t.calls).padStart(7)} ${String(t.refused).padStart(8)} ${String(t.different).padStart(7)} ${String(t.bodies).padStart(7)} ${String(t.values).padStart(12)} ${(t.values ? `${((100 * t.identical) / t.values).toFixed(3)}%` : "").padStart(10)} ${(t.values ? t.worst.toExponential(1) : "").padStart(25)} ${String(t.meshes || "").padStart(8)} ${String(t.meshes ? t.sameMeshes : "").padStart(15)}`);
}
// A file whose kernel did not start has its tests skipped, none failed.
for (const f of result.testResults) if (f.status === "failed" && !f.assertionResults.some((t) => t.status === "failed")) console.log(`\nFILE FAILED ${path.relative(ROOT, f.name)}\n${f.message.slice(0, 600)}`);
for (const t of failed) console.log(`\nFAILED ${t.file}: ${t.fullName}\n${(differing.find((d) => d.file === t.file && plain(d.name) === plain(t.fullName))?.differs ?? t.failureMessages?.[0] ?? "").slice(0, 1200)}`);
// A frozen test that did not run is no agreement: renamed, removed, skipped, or in a file that failed to load. Vitest's own
// result says so, with a title's parts joined by a space.
{
  const ran = new Set(all.filter((t) => t.status === "passed" || t.status === "failed").map((t) => `${t.file}: ${plain(t.fullName)}`));
  const wanted = Object.entries(set.tests).filter(([f]) => !args.length || args.some((a) => f.includes(a.replace(/^\.\//, ""))));
  const missing = wanted.flatMap(([f, ts]) => Object.keys(ts).map((n) => `${f}: ${plain(n)}`).filter((n) => !ran.has(n)));
  if (!args.length) missing.push(...Object.keys(set.sessions).filter((s) => ![...ran].some((n) => n.includes(`) ${s} `))));
  for (const m of missing) console.log(`\nNOT RUN ${m}`);
  if (missing.length) process.exitCode = 1;
  if (!ran.size) {
    console.log("\nNO TEST of the frozen set ran");
    process.exitCode = 1;
  }
}
if (json) fs.writeFileSync(json, `${JSON.stringify({ second: reports[0]?.second, alone: isAlone, disturb, passed, failed: failed.map((t) => ({ file: t.file, name: t.fullName })), differing, methods: total }, null, 1)}\n`);
fs.rmSync(dir, { recursive: true, force: true });
if (run.status !== 0 || differing.length) process.exitCode = 1;
