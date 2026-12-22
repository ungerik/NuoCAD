#!/usr/bin/env bun
// The optional lane of BenchCAD's cases, `scripts/test.sh --bench` (docs/plans/2026-12-21-benchcad-corpus.md, "Run
// time"): each case's checks in a vitest process of its own (tests/bench/case.ts), several at once, each stopped at a time
// limit, because the geometry kernel cannot be interrupted inside a boolean.
//
//   bun tests/bench/run.ts                    the optional cases (tests/bench/sessions/)
//   bun tests/bench/run.ts --core             the core cases (tests/sessions/benchcad-*), with the time each takes held
//                                             to the plan's budget: 2 s a case, 60 s together
//   bun tests/bench/run.ts <record_id>...     these cases, of either set
//     --limit <seconds>                       a case's time limit, start-up included (default 60)
//     --jobs <n>                              cases at once (default: half the processors)
//
// Times are the seconds a case's tests took, without the start-up (--core: without the scorer's check too). Measured with
// other cases beside it a time is an upper bound; `--jobs 1` measures one case alone.
// Exit 0 all passed · 1 a case failed, ran out of time or over the budget · 2 usage.

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "../..");
/** The plan's budget for the core set, in seconds. */
const CASE_BUDGET = 2, CORE_BUDGET = 60;

function usage(message: string): never {
  process.stderr.write(`${message}\nusage: bun tests/bench/run.ts [--core | <record_id>...] [--limit <seconds>] [--jobs <n>]\n`);
  process.exit(2);
}

let core = false, limit = 60, jobs = Math.max(1, Math.floor(os.availableParallelism() / 2));
const asked: string[] = [];
const args = process.argv.slice(2);
while (args.length) {
  const a = args.shift()!;
  const positive = () => {
    const n = Number(args.shift());
    return n > 0 && Number.isFinite(n) ? n : usage(`${a} takes a positive number`);
  };
  if (a === "--core") core = true;
  else if (a === "--limit") limit = positive();
  else if (a === "--jobs") jobs = Math.ceil(positive());
  else if (a.startsWith("-")) usage(`unknown argument: ${a}`);
  else asked.push(a);
}
if (core && asked.length) usage("--core or record ids, not both");

// Read here, not from checks.ts: that file is a vitest file's, and imports vitest.
const casesIn = (dir: string) => {
  const at = path.join(ROOT, dir);
  return fs.existsSync(at) ? fs.readdirSync(at).flatMap((f) => /^benchcad-(\w+)\.calls\.json$/.exec(f)?.[1] ?? []).sort() : [];
};
const sets = { core: casesIn("tests/sessions"), optional: casesIn("tests/bench/sessions") };
const unknown = asked.filter((id) => !sets.core.includes(id) && !sets.optional.includes(id));
if (unknown.length) usage(`no case ${unknown.join(", ")}`);
const cases = asked.length ? [...new Set(asked)] : core ? sets.core : sets.optional;

interface Outcome {
  readonly id: string;
  readonly ok: boolean;
  /** What its tests took, in seconds; null when it was stopped or never ran. */
  readonly seconds: number | null;
  readonly text: string;
}

const reports = fs.mkdtempSync(path.join(os.tmpdir(), "nuocad-bench-"));
const running = new Set<number>();
/** Stops a case: its process group, which this script made, so vitest's worker goes too. */
const stop = (pid: number) => {
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // It ended by itself in the meantime.
  }
};
// The cases run detached, so nothing else ends them when this script goes: a closed terminal (SIGHUP) included.
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.on(signal, () => {
    for (const pid of running) stop(pid);
    fs.rmSync(reports, { recursive: true, force: true });
    process.exit(1);
  });
}

function runCase(id: string, dir: string): Promise<Outcome> {
  const report = path.join(dir, `${id}.json`);
  // vitest fails a test over its own timeout (60 s in the config), which would keep a longer --limit from counting.
  const timeouts = [`--testTimeout=${limit * 1000}`, `--hookTimeout=${limit * 1000}`];
  return new Promise((done) => {
    const child = spawn("bun", ["x", "vitest", "run", "--config", "tests/bench/vitest.config.ts", "--reporter=default", "--reporter=json", `--outputFile.json=${report}`, ...timeouts], {
      cwd: ROOT,
      env: { ...process.env, NUOCAD_BENCH_CASE: id },
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let text = "", late = false;
    child.stdout.on("data", (d: Buffer) => (text += d.toString()));
    child.stderr.on("data", (d: Buffer) => (text += d.toString()));
    if (child.pid !== undefined) running.add(child.pid);
    const timer = setTimeout(() => {
      late = true;
      stop(child.pid!);
    }, limit * 1000);
    const end = (ok: boolean) => {
      clearTimeout(timer);
      if (child.pid !== undefined) running.delete(child.pid);
      let seconds: number | null = null;
      if (!late && fs.existsSync(report)) {
        try {
          const { testResults } = JSON.parse(fs.readFileSync(report, "utf8")) as { testResults: { assertionResults: { ancestorTitles: string[]; duration?: number | null }[] }[] };
          // The budget is the case's own checks. The scorer's check runs here for every case, in tests/benchcad.test.ts for two.
          seconds = testResults.flatMap((f) => f.assertionResults).filter((t) => !core || t.ancestorTitles[0] !== "scorer").reduce((sum, t) => sum + (t.duration ?? 0), 0) / 1000;
        } catch (e) {
          // vitest died while it wrote the report. Thrown on, this would end the script and leave the other cases running.
          text += `\nno readable report: ${(e as Error).message}`;
          ok = false;
        }
      }
      done({ id, ok: ok && !late, seconds, text: late ? `stopped after ${limit} s` : text });
    };
    child.on("error", (e) => {
      text += e.message;
      end(false);
    });
    child.on("close", (code) => end(code === 0));
  });
}

const queue = [...cases];
const outcomes: Outcome[] = [];
await Promise.all(
  Array.from({ length: Math.min(jobs, queue.length) }, async () => {
    for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
      const o = await runCase(id, reports);
      outcomes.push(o);
      process.stdout.write(`${o.ok ? "✓" : "✗"} ${id}${o.seconds === null ? "" : ` ${o.seconds.toFixed(1)} s`}\n`);
      if (!o.ok) process.stdout.write(`${o.text.trimEnd()}\n`);
    }
  }),
);
fs.rmSync(reports, { recursive: true, force: true });

const total = outcomes.reduce((sum, o) => sum + (o.seconds ?? 0), 0);
const failed = outcomes.filter((o) => !o.ok);
process.stdout.write(`${outcomes.length} BenchCAD cases, ${failed.length} failed, ${total.toFixed(1)} s of tests\n`);
let over = false;
if (core) {
  const slow = outcomes.filter((o) => (o.seconds ?? 0) > CASE_BUDGET);
  for (const o of slow) process.stdout.write(`over the core's ${CASE_BUDGET} s a case: ${o.id}, ${o.seconds!.toFixed(1)} s (measure it alone with --jobs 1, or move it to tests/bench/sessions/)\n`);
  if (total > CORE_BUDGET) process.stdout.write(`over the core's ${CORE_BUDGET} s together\n`);
  over = slow.length > 0 || total > CORE_BUDGET;
}
process.exit(failed.length || over ? 1 : 0);
