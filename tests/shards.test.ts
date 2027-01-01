// The suite's split over CI's jobs (tests/shards.ts): nothing is left out, whatever the number of shards.

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { TestSpecification, Vitest } from "vitest/node";
import { SuiteSequencer } from "./shard-sequencer.js";
import { timesOf, type Report } from "../scripts/shard-times.js";
import { TIMES } from "./shard-times.js";
import { isDivided, isRecordedPart, LONGEST, LONGEST_CHECKS, shardOf, wholeFiles, type Shard } from "./shards.js";
import { nameOf, PARTS as RECORDED, recordings } from "./sessions-recorded.js";

const shards = (count: number): Shard[] => Array.from({ length: count }, (_, i) => ({ index: i + 1, count }));
const PARTS = Object.keys(RECORDED).map((p) => `/repo/tests/sessions-${p}.test.ts`);
const OTHERS = ["sketch", "mesh", "bridge", "hole", "words", "ui", "recorded-sessions", "threads"].map((f) => `/repo/tests/${f}.test.ts`);
/** Every test file there is that runs whole, by path. */
const WHOLE = readdirSync(import.meta.dirname, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".test.ts")).map((f) => path.join("/repo/tests", f)).filter((f) => !isDivided(f) && !isRecordedPart(f));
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
type Ran = Record<string, { passed: number; skipped: number }>;
/** How often each test of divided.check.ts and short.check.ts passed and was skipped, over a run of vitest for each list of arguments. */
function ran(...runs: readonly string[][]): Ran {
  const by: Ran = {}, dir = mkdtempSync(path.join(tmpdir(), "shards-")), file = path.join(dir, "result.json");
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
  it.each([1, 3, 4, 6, 7, 8, 10, 13])("together run everything once, split in %i", async (count) => {
    for (const part of PARTS) expect(shards(count).flatMap((s) => shardOf(recordings, s, part, nameOf)).sort(), part).toEqual([...recordings].sort());
    const runs = await Promise.all(shards(count).map(async (s) => (await sequencer(s).shard(specs)).map((f) => f.moduleId)));
    for (const files of runs) expect(files.filter((f) => !OTHERS.includes(f)).sort()).toEqual([...LONG, ...PARTS].sort());
    expect(runs.flat().filter((f) => OTHERS.includes(f)).sort()).toEqual([...OTHERS].sort());
  });

  // Value: protects=each whole file runs in exactly one shard and each recording in one for each part, whatever the times say:
  // for the files and recordings that nobody measured, and beside times whose file, test or recording is gone; fails_when=the split by
  // time leaves out what it has no time for, or what a stale time pushed aside; why_new=the whole files go by time since
  // 2027-01-01; seam=wholeFiles and shardOf on the suite's own files; no_claim=how even the shards are with such times.
  it.each([1, 2, 5, 8, 10, 11, 40])("run each file once whatever its time, split in %i", (count) => {
    const files = [...WHOLE, "/repo/tests/written-today.test.ts", "/repo/tests/browser-written-today.test.ts"];
    const gone = { "gone.test.ts": 99, "browser-gone.test.ts": 99, "sessions-golden.test.ts": { "gone.nuocad": 99, [nameOf(recordings[3]!)]: 50 }, "thread.test.ts": { "a gone test": 99 }, "ui.test.ts": { "divided once": 9 }, "shell.test.ts": 9 };
    for (const times of [TIMES, {}, gone, { ...TIMES, ...gone }]) {
      const to = wholeFiles(files, count, times);
      expect([...to.keys()].sort()).toEqual([...files].sort());
      for (const at of to.values()) expect(shards(count).map((s) => s.index)).toContain(at);
      // Another order of the files, as another machine may list them, gives the same split.
      expect([...wholeFiles([...files].reverse(), count, times)].sort()).toEqual([...to].sort());
      expect(shards(count).flatMap((s) => shardOf(recordings, s, "sessions-golden.test.ts", nameOf, times)).sort()).toEqual([...recordings].sort());
    }
  });

  // Value: protects=the shards come out even, which their number was chosen for; fails_when=a long test or file goes to a shard that
  // has more than another, or two browsers start on one machine while another has none; why_new=the fullest of eight shards had 30 %
  // more work than the average, 2027-01-01; seam=wholeFiles and shardOf; no_claim=that the times are still right.
  it("give what takes long to the shard that has the least", () => {
    const long = { "thread.test.ts": { first: 30, second: 20 }, "a.test.ts": 12, "b.test.ts": 11, "c.test.ts": 9 };
    // 30 | 20 | 12, 11, 9 then goes to 20 to make 29, and the short files fill up the last two.
    expect(shards(3).map((s) => shardOf(["second", "short", "first"], s, "thread.test.ts", String, long).filter((t) => t !== "short"))).toEqual([["first"], ["second"], []]);
    expect(Object.fromEntries(wholeFiles(["c.test.ts", "a.test.ts", "b.test.ts"], 3, long))).toEqual({ "a.test.ts": 3, "b.test.ts": 3, "c.test.ts": 2 });
    const browsers = WHOLE.filter((f) => f.includes("/browser-"));
    expect(browsers.length).toBeGreaterThan(3);
    for (const times of [TIMES, {}, { [path.basename(browsers[0]!)]: 1, "ui.test.ts": 500 }]) {
      const to = wholeFiles(WHOLE, browsers.length, times);
      expect(new Set(browsers.map((f) => to.get(f))).size).toBe(browsers.length);
    }
  });

  // Value: protects=the times can be measured again and are found again: by file, by a test's full name and by recording;
  // fails_when=scripts/shard-times.ts names a test other than tests/shard-runner.ts looks it up, which no run would tell but by its
  // length; why_new=the times are new; seam=a report as vitest's JSON reporter writes it; no_claim=the reporter's format.
  it("have their times from a report of the whole suite", () => {
    const test = (duration: number | null, ...names: string[]) => ({ ancestorTitles: names.slice(0, -1), title: names.at(-1)!, duration });
    const report: Report = {
      success: true,
      testResults: [
        { name: "/repo/tests/thread.test.ts", assertionResults: [test(6000, "a", "b", "c"), test(4900, "a", "short")] },
        { name: "/repo/tests/new.test.ts", assertionResults: [test(3000, "a"), test(2540, "b"), test(null, "skipped")] },
        { name: "/repo/tests/short.test.ts", assertionResults: [test(4000, "a")] },
        { name: "/repo/tests/sessions-golden.test.ts", assertionResults: [test(9000, "all", "has recordings"), test(3000, "all", "demos/a.nuocad", "golden"), test(3000, "all", "demos/a.nuocad", "file")] },
      ],
    };
    expect(timesOf(report)).toEqual({ "new.test.ts": 5.5, "sessions-golden.test.ts": { "demos/a.nuocad": 6 }, "thread.test.ts": { "a > b > c": 6 } });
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
    const first = ran(["--shard=1/2"]), second = ran(["--shard=2/2"]);
    const divided = Object.fromEntries(Object.keys({ ...first, ...second }).map((n) => [n, { passed: first[n]!.passed + second[n]!.passed, skipped: first[n]!.skipped + second[n]!.skipped }]));
    expect(Object.keys(divided).sort()).toEqual(names.sort());
    for (const n of names) expect(divided[n], n).toEqual({ passed: off(n) ? 0 : 1, skipped: off(n) ? 2 : 1 });
    // The two that tests/fixtures/shards/vitest.config.ts has times for, by their full names; going round they would be swapped.
    expect([first, second].map((by) => names.filter((n) => /, c$|found as well$/.test(n) && by[n]!.passed))).toEqual([["is one of a list, c"], ["a suite with hooks and one within is found as well"]]);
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

  // Value: protects=a merge skips checks only when every job of them passed on the pull request, and main's cache gets each of OCCT's
  // libraries that the skipped jobs would have saved there; fails_when=a job is added to either workflow and not to what the
  // note waits for, or a build with libraries of its own and not to those main gets; why_new=the kernel module's checks are
  // skipped after a merge since 2027-01-01; seam=the workflows' text; no_claim=what GitHub does with it.
  it("are noted as passed only after every job", () => {
    const jobsOf = (file: string): Map<string, string> => {
      const jobs = readFileSync(path.join(ROOT, ".github/workflows", file), "utf8").split(/^jobs:$/m)[1]!.split(/^ {2}(?=[\w-]+:$)/m).slice(1);
      return new Map(jobs.map((job) => [job.slice(0, job.indexOf(":")), job]));
    };
    const needs = (job: string): string[] => /^ {4}needs: \[(.*)\]$/m.exec(job)![1]!.split(", ").sort();
    const checks = jobsOf("checks.yml"), kernel = jobsOf("kernel-occt.yml");
    expect(needs(checks.get("tested")!)).toEqual([...checks.keys()].filter((j) => j !== "tested").sort());
    // tested and libraries run only after a merge.
    const own = [...kernel.keys()].filter((j) => !["tested", "libraries", "note"].includes(j)).sort();
    expect(needs(kernel.get("note")!)).toEqual(own);
    // The job has an `if` of its own, which has to ask for each.
    const asked = /^ {4}if: \$\{\{ (.*) \}\}$/m.exec(kernel.get("note")!)![1]!.split(" && ").sort();
    expect(asked).toEqual(["!cancelled()", "github.event_name == 'pull_request'", ...own.map((job) => `needs.${job}.result == 'success'`)].sort());
    const built = new Set([...kernel.get("occt")!.matchAll(/libraries: (\w+)/g)].map((m) => m[1]!));
    expect(/variant: \[(.*)\]/.exec(kernel.get("libraries")!)![1]!.split(", ").sort()).toEqual([...built].sort());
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
