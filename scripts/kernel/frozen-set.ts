// Lists what the kernel gate compares (docs/kernel-gate-km0-measuring.md): every test and every recorded session that
// calls the kernel and calls only the slice's methods (tests/kernel-gate/methods.ts).
//
// The set is frozen: once the gate has started it is not written again. Without --write the script says how the suite as
// it is now differs from it.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Op } from "../../src/kernel/kernel.js";
import { OPS } from "../../src/kernel/operations.js";
import { SLICE } from "../../tests/kernel-gate/slice.js";
import type { FileCalls } from "../../tests/kernel-gate/recorder.js";
import { FROZEN_FILE, frozenSet, recordingOf, type FrozenSet } from "../../tests/kernel-gate/frozen.js";
import { LEFT_OUT } from "../../tests/kernel-gate/left-out.js";
import { readFlags, withoutSwitches } from "./args.js";

const USAGE = `usage: bun scripts/kernel/frozen-set.ts [--from <dir>] [--write --commit <sha>]
  runs the whole suite under the recorder and says how it differs from the frozen set
  --from <dir>      reads the recordings of an earlier run instead (KERNEL_RECORD=<dir>)
  --write           writes tests/kernel-gate/frozen-set.json
  --commit <sha>    the commit of main the set is taken at, for --write`;

const ROOT = path.resolve(import.meta.dirname, "..", "..");
/** What the measuring's branch added to the suite of `main` for the set to cover every method. */
const ADDED = ["tests/kernel-slice.test.ts", "three-bodies-fillet.nuocad", "faces-lost.nuocad"];

const { given } = readFlags(USAGE, { "--from": true, "--write": false, "--commit": true }, false);
const commit = given.get("--commit")?.at(-1);
if (given.has("--write") && !commit) {
  console.error(`--write needs --commit <sha>\n${USAGE}`);
  process.exit(2);
}

const from = given.get("--from")?.at(-1);
let dir = from ?? "";
if (!from) {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "nuocad-kernel-calls-"));
  const run = spawnSync("bunx", ["vitest", "run", "--reporter=dot"], { cwd: ROOT, stdio: ["ignore", "ignore", "inherit"], env: { ...withoutSwitches(), KERNEL_RECORD: dir } });
  if (run.status !== 0) {
    console.error(`the suite fails under the recorder; its recordings are in ${dir}`);
    process.exit(1);
  }
}

const slice = new Set<Op>(SLICE);
const ordered = (ms: Iterable<Op>): Op[] => OPS.filter((m) => new Set(ms).has(m));
const files = fs.readdirSync(dir).filter((f) => f.endsWith(".json")).sort().map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")) as FileCalls);
if (!from) fs.rmSync(dir, { recursive: true, force: true });

interface Found {
  readonly file: string;
  readonly name: string;
  readonly methods: readonly Op[];
  /** It calls none itself: they are its file's, made in a hook that builds what the tests read. */
  readonly byHook: boolean;
}
const tests: Found[] = [];
const sessions = new Map<string, Set<Op>>(), checks = new Map<string, Record<string, string[]>>();
let all = 0;
for (const f of files) {
  for (const t of f.tests) {
    const methods = ordered([...Object.keys(f.hooks), ...Object.keys(t.calls)] as Op[]);
    const recording = recordingOf(f.file, t.name);
    if (recording) {
      if (!sessions.has(recording)) sessions.set(recording, new Set());
      for (const m of methods) sessions.get(recording)!.add(m);
      if (!checks.has(recording)) checks.set(recording, {});
      (checks.get(recording)![f.file] ??= []).push(t.name);
    } else {
      all++;
      if (methods.length) tests.push({ file: f.file, name: t.name, methods, byHook: !Object.keys(t.calls).length });
    }
  }
}
const calling = [...sessions].filter(([, ms]) => ms.size).map(([name, ms]) => ({ name, methods: ordered(ms) }));
const within = (ms: readonly Op[], s: ReadonlySet<Op>) => ms.every((m) => s.has(m));
const count = (s: ReadonlySet<Op>): [number, number] => [tests.filter((t) => within(t.methods, s)).length, calling.filter((t) => within(t.methods, s)).length];

console.log(`${all} tests share the kernel of tests/support.ts, ${tests.length} of them call it; ${sessions.size} recordings, ${calling.length} of them call it.\n`);
console.log("methods added in turn                    tests  sessions");
let grown = new Set<Op>(SLICE.slice(0, 7));
const line = (what: string, [t, s]: [number, number]) => console.log(`${what.padEnd(40)} ${String(t).padStart(5)}  ${String(s).padStart(8)}`);
line("the plan's seven", count(grown));
for (const m of SLICE.slice(7)) line(`+ ${m}`, count((grown = new Set([...grown, m]))));
for (const m of ordered([...new Set([...tests, ...calling].flatMap((x) => x.methods))].filter((m) => !slice.has(m)))) {
  const [t, s] = count(new Set([...slice, m])), [t0, s0] = count(slice);
  if (t - t0 >= 20 || s - s0 >= 2) line(`  not taken: ${m} would add`, [t - t0, s - s0]);
}

const left = LEFT_OUT.flatMap((x) => tests.filter((t) => t.file === x.file && t.name.startsWith(x.name) && within(t.methods, slice)).map((t) => ({ file: t.file, name: t.name, reason: x.reason })));
for (const x of LEFT_OUT) if (!left.some((l) => l.file === x.file && l.name.startsWith(x.name))) throw new Error(`left-out.ts names a test that is not there or calls more than the slice: ${x.file}: ${x.name}`);
const isOut = (t: Found) => left.some((l) => l.file === t.file && l.name === t.name);
const taken = tests.filter((t) => within(t.methods, slice) && !isOut(t));
const byFile: Record<string, Record<string, string>> = {};
for (const t of taken) (byFile[t.file] ??= {})[t.name] = t.methods.join(" ");
const chosen = calling.filter((c) => within(c.methods, slice)).sort((a, b) => (a.name < b.name ? -1 : 1));
const set: FrozenSet = {
  commit: commit ?? "",
  slice: SLICE,
  added: ADDED,
  tests: byFile,
  sessions: Object.fromEntries(chosen.map((c) => [c.name, c.methods.join(" ")])),
  checks: Object.fromEntries(chosen.map((c) => [c.name, checks.get(c.name)!])),
};

console.log(`\nthe set: ${taken.length} tests in ${Object.keys(byFile).length} files and ${Object.keys(set.sessions).length} sessions; ${left.length} tests left out`);
console.log(`${taken.filter((t) => t.byHook).length} of the tests call nothing themselves and are counted for what their file's hooks call\n`);
console.log("method         tests  sessions");
const calls = (s: string, m: Op) => s.split(" ").includes(m);
let uncovered = 0;
for (const m of SLICE) {
  const t = taken.filter((x) => x.methods.includes(m)).length, s = Object.values(set.sessions).filter((x) => calls(x, m)).length;
  if (!t || !s) uncovered++;
  console.log(`${m.padEnd(13)} ${String(t).padStart(6)}  ${String(s).padStart(8)}`);
}
if (uncovered) console.log(`\n${uncovered} method(s) without a test or without a session`);

if (given.has("--write")) {
  fs.writeFileSync(FROZEN_FILE, `${JSON.stringify(set, null, 1)}\n`);
  console.log(`\nwrote ${path.relative(ROOT, FROZEN_FILE)}`);
} else if (fs.existsSync(FROZEN_FILE)) {
  const was = frozenSet(), keys = (s: FrozenSet) => [...Object.entries(s.tests).flatMap(([f, ts]) => Object.keys(ts).map((n) => `${f}: ${n}`)), ...Object.keys(s.sessions), ...Object.values(s.checks).flatMap((byFile) => Object.entries(byFile).flatMap(([f, ns]) => ns.map((n) => `${f}: ${n}`)))];
  const now = new Set(keys(set)), then = new Set(keys(was));
  for (const k of then) if (!now.has(k)) console.log(`frozen, and not found any more: ${k}`);
  const news = [...now].filter((k) => !then.has(k)).length;
  if (news) console.log(`${news} tests, sessions or checks of a session are new since the set was frozen, or call fewer methods`);
}
