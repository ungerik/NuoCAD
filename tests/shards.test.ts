// The suite's split over CI's jobs (tests/shards.ts): nothing is left out, whatever the number of shards.

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { TestSpecification, Vitest } from "vitest/node";
import { SuiteSequencer } from "./shard-sequencer.js";
import { isDivided, LONGEST, LONGEST_CHECKS, shardOf, type Shard } from "./shards.js";
import { PARTS as RECORDED, recordings } from "./sessions-recorded.js";

const shards = (count: number): Shard[] => Array.from({ length: count }, (_, i) => ({ index: i + 1, count }));
const PARTS = Object.keys(RECORDED).map((p) => `/repo/tests/sessions-${p}.test.ts`);
const OTHERS = ["sketch", "mesh", "bridge", "hole", "words", "ui", "recorded-sessions", "threads"].map((f) => `/repo/tests/${f}.test.ts`);
const LONG = LONGEST.map((f) => `/repo/tests/${f}`);
const project = { name: "", config: { sequence: { groupOrder: 0 }, isolate: true } };
const specs = [...OTHERS, ...LONG, ...PARTS].map((moduleId) => ({ moduleId, project }) as unknown as TestSpecification);
/** A sequencer as vitest makes one, for a shard; `times` what an earlier run took, by file. */
const sequencer = (shard?: Shard, times: Readonly<Record<string, number>> = {}) =>
  new SuiteSequencer({ config: { root: "/repo", shard }, cache: { getTestSpecificationResult: (s: TestSpecification) => ({ failed: false, duration: times[s.moduleId] ?? 1 }) } } as unknown as Vitest);

const ROOT = path.resolve(import.meta.dirname, "..");
/** Runs vitest on the files of tests/fixtures/shards/ that are named. */
const vitest = (files: readonly string[], args: readonly string[]) =>
  spawnSync(process.execPath, [path.join(ROOT, "node_modules/vitest/vitest.mjs"), "run", "--config", "tests/fixtures/shards/vitest.config.ts", ...args, ...files], { cwd: ROOT, encoding: "utf8" });
/** How often each test of divided.check.ts and short.check.ts passed and was skipped, over a run of vitest for each list of arguments. */
function ran(...runs: readonly string[][]): Record<string, { passed: number; skipped: number }> {
  const by: Record<string, { passed: number; skipped: number }> = {}, dir = mkdtempSync(path.join(tmpdir(), "shards-")), file = path.join(dir, "result.json");
  try {
    for (const args of runs) {
      const { stderr, status } = vitest(["divided.check.ts", "short.check.ts"], ["--reporter=json", `--outputFile=${file}`, ...args]);
      expect(status, stderr).toBe(0);
      const { testResults } = JSON.parse(readFileSync(file, "utf8")) as { testResults: { assertionResults: { fullName: string; status: "passed" | "skipped" }[] }[] };
      for (const t of testResults.flatMap((f) => f.assertionResults)) (by[t.fullName] ??= { passed: 0, skipped: 0 })[t.status]++;
    }
  } finally {
    rmSync(dir, { recursive: true });
  }
  return by;
}

describe("the suite's shards", () => {
  // Value: protects=every recording is checked in exactly one shard for each kind of check, every long file runs in all of
  // them and every other one in exactly one, so CI's jobs together are the whole suite; fails_when=the split drops or repeats a
  // recording or a file, or a divided file is given to one shard only while its tests are still divided; why_new=the split is new
  // (CI took 10 to 16 minutes, 2026-12-22); seam=SuiteSequencer over a stand-in for vitest's context; no_claim=how even the shards are.
  it.each([1, 3, 4, 6, 7, 8])("together run everything once, split in %i", async (count) => {
    for (const part of PARTS) expect(shards(count).flatMap((s) => shardOf(recordings, s, part)).sort(), part).toEqual([...recordings].sort());
    const runs = await Promise.all(shards(count).map(async (s) => (await sequencer(s).shard(specs)).map((f) => f.moduleId)));
    for (const files of runs) expect(files.filter((f) => !OTHERS.includes(f)).sort()).toEqual([...LONG, ...PARTS].sort());
    expect(runs.flat().filter((f) => OTHERS.includes(f)).sort()).toEqual([...OTHERS].sort());
  });

  // Value: protects=every shard gets some of the long tests of a list that alternates between short and long ones, as the demos'
  // in tests/sessions.test.ts do; fails_when=a shard takes every count-th test only, which for an even count are all of one kind;
  // why_new=found in a review, 2027-01-01: four of CI's eight shards drew all the demos' pictures; seam=shardOf; no_claim=how long
  // a share takes.
  it.each([2, 4, 6, 8])("share out a list that alternates between two kinds, split in %i", (count) => {
    const list = Array.from({ length: count * 4 }, (_, i) => i);
    for (const s of shards(count)) expect(shardOf(list, s).filter((i) => i % 2), `shard ${s.index}`).toHaveLength(2);
  });

  // Value: protects=each test of a divided file runs in exactly one shard, with the hooks of its suite, and is reported as
  // skipped in the others; fails_when=tests/shard-runner.ts leaves a test out of every shard, or a vitest update no longer calls
  // it or no longer heeds what it marks; why_new=files are divided by test since 2027-01-01; seam=none, vitest itself on
  // tests/fixtures/shards/; no_claim=that the tests of the long files do not build on each other.
  it("run each test of a divided file in exactly one of them", () => {
    const whole = ran([]), names = Object.keys(whole);
    expect(names).toHaveLength(9);
    const off = (n: string): boolean => n.includes("skipped everywhere");
    for (const n of names) expect(whole[n], n).toEqual({ passed: off(n) ? 0 : 1, skipped: off(n) ? 1 : 0 });
    const divided = ran(["--shard=1/2"], ["--shard=2/2"]);
    expect(Object.keys(divided).sort()).toEqual(names.sort());
    for (const n of names) expect(divided[n], n).toEqual({ passed: off(n) ? 0 : 1, skipped: off(n) ? 2 : 1 });
  });

  // Value: protects=a list of cases that comes out empty fails a divided file in every shard, as it does without one;
  // fails_when=tests/shard-runner.ts marks the suite without a test as another shard's, and vitest then says nothing of it;
  // why_new=found in a review, 2027-01-01; seam=as above; no_claim=what vitest writes about it.
  it.each([[[]], [["--shard=1/2"]], [["--shard=2/2"]]])("fail for a suite without a test, with the arguments %j", (args) => {
    const { stdout, stderr, status } = vitest(["empty.check.ts", "short.check.ts"], args);
    expect(status).toBe(1);
    expect(stdout + stderr).toContain("No test found in suite");
  });

  // A file renamed or removed would drop out of the lists unnoticed.
  it("divide files that there are", () => {
    for (const file of LONGEST) expect(existsSync(new URL(file, import.meta.url)), file).toBe(true);
    for (const file of LONGEST_CHECKS) expect(existsSync(new URL(`kernel-module/${file}`, import.meta.url)), file).toBe(true);
    for (const file of readdirSync(new URL("kernel-module", import.meta.url)).filter((f) => f.includes(".check."))) expect(isDivided(file), file).toBe(true);
    expect(OTHERS.filter(isDivided)).toEqual([]);
    // Each shard would start a browser of its own (LONGEST).
    for (const file of LONGEST) expect(readFileSync(new URL(file, import.meta.url), "utf8"), file).not.toContain("browser/chrome");
  });

  // Value: protects=CI starts every shard of the suite, and every part of the kernel's lane for each build of the module;
  // fails_when=a shard or a part is added or taken away in one place only, so that tests run nowhere or twice; why_new=two
  // workflows have a split since 2027-01-01; seam=the workflows' text and the lane's own list of its parts; no_claim=that the jobs are
  // required for a merge.
  it("are all started in CI", () => {
    const checks = readFileSync(path.join(ROOT, ".github/workflows/checks.yml"), "utf8");
    const listed = JSON.parse(/^ +shard: (\[.*\])$/m.exec(checks)![1]!) as number[];
    expect(listed).toEqual(listed.map((_, i) => i + 1));
    expect([...new Set([...checks.matchAll(/matrix\.shard \}\}(?:\/| of )(\d+)/g)].map((m) => Number(m[1])))]).toEqual([listed.length]);
  });
  it.each(["release", "assert", "asan", "ubsan"])("run every part of the kernel's lane once in CI, on the build %s", (variant) => {
    const lane = (args: readonly string[]) => spawnSync(path.join(ROOT, "scripts/kernel/lane-occt.sh"), [...args, "--list-parts"], { encoding: "utf8" }).stdout.trim().split(" ");
    const lanes = [...readFileSync(path.join(ROOT, ".github/workflows/kernel-occt.yml"), "utf8").matchAll(/^ +- \{ name: .* lane: "(.*)" \}$/gm)].map((m) => m[1]!);
    // Nothing else, as `--list-parts` and `--help` end the lane before it checks anything.
    for (const args of lanes) expect(args).toMatch(/^(--checked \w+)?( ?--part \w+)*( --shard \d+\/\d+)?$/);
    const jobs = lanes.map((args) => args.split(" "));
    const own = jobs.filter((args) => (args.includes("--checked") ? args[args.indexOf("--checked") + 1] : "release") === variant);
    // The shards of each part, which must be those of one split: 1/4 to 4/4, and 1/1 for a part that runs whole.
    const started: Record<string, string[]> = {};
    for (const args of own) {
      const named = args.filter((_, i) => args[i - 1] === "--part"), shard = args.includes("--shard") ? args[args.indexOf("--shard") + 1]! : "1/1";
      for (const part of named.length ? named : lane(args)) (started[part] ??= []).push(shard);
    }
    expect(Object.keys(started).sort()).toEqual(lane(variant === "release" ? [] : ["--checked", variant]).sort());
    for (const [part, of] of Object.entries(started)) expect(of.sort((a, b) => parseInt(a) - parseInt(b)), part).toEqual(of.map((_, i) => `${i + 1}/${of.length}`));
  });

  it("give the whole suite without a shard", () => {
    expect(shardOf(recordings, null)).toEqual(recordings);
    expect(shardOf(recordings, undefined)).toEqual(recordings);
  });

  // Value: protects=the longest files start first, on a machine that has no times of an earlier run and on one that has;
  // fails_when=they are left to vitest's order, which goes by file size there; why_new=they ran last in CI; seam=as
  // above; no_claim=the order of the other files, which stays vitest's.
  it("start the longest files first, then the recorded sessions'", async () => {
    const sorted = (await sequencer(undefined, { [OTHERS[2]!]: 9 }).sort(specs)).map((f) => f.moduleId);
    expect(sorted.slice(0, LONG.length)).toEqual(LONG);
    expect(sorted.slice(LONG.length, LONG.length + PARTS.length)).toEqual(PARTS);
    expect(sorted[LONG.length + PARTS.length]).toBe(OTHERS[2]);
    expect(sorted).toHaveLength(specs.length);
  });
});
