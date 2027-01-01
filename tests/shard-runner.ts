// Vitest's runner, which in a shard of the suite (`vitest run --shard=<i>/<n>`) leaves out the tests of a divided file that
// are the other shards' (tests/shards.ts). They are reported as skipped there, so the passed tests of all shards together are
// those of a run without --shard. The shares go by a test's name and its place in the file, so every shard has to find the
// same tests in it: none may be there or not by the time, the machine or the shard. Without --shard this is vitest's own runner.

import { inject, TestRunner, type RunnerTask, type RunnerTestFile, type RunnerTestSuite, type VitestTestRunner } from "vitest";
import { isDivided, shardOf, type Shard } from "./shards.js";

const runs = (t: RunnerTask): boolean => t.mode === "run" || t.mode === "queued";
/** The tests below `suite` that would run, in the file's order. */
const testsOf = (suite: RunnerTestSuite): RunnerTask[] => suite.tasks.flatMap((t) => (!runs(t) ? [] : t.type === "suite" ? testsOf(t) : [t]));

/** Whether a suite that would run has no test at all, `suite` or one below it: a list of cases that came out empty, for which
 *  vitest fails the suite. */
const isEmpty = (suite: RunnerTestSuite): boolean => runs(suite) && (!suite.tasks.length || suite.tasks.some((t) => t.type === "suite" && isEmpty(t)));

/** Marks what is another shard's as skipped. A suite without a test for this shard goes whole, with its hooks, unless it is
 *  empty: that one fails in every shard. Returns the tests below such suites: vitest does not come to them, and would report
 *  them as still to run. */
function leaveOut(suite: RunnerTestSuite, mine: ReadonlySet<RunnerTask>, gone = false): RunnerTask[] {
  const whole = gone || (!isEmpty(suite) && !testsOf(suite).some((t) => mine.has(t)));
  const unsaid = suite.tasks.filter(runs).flatMap((t) => {
    if (t.type === "suite") return leaveOut(t, mine, whole);
    if (mine.has(t)) return [];
    t.mode = "skip";
    t.result = { state: "skip" };
    return whole ? [t] : [];
  });
  if (whole) suite.mode = "skip";
  return unsaid;
}

export default class ShardRunner extends TestRunner {
  async onBeforeRunFiles(files: RunnerTestFile[]): Promise<void> {
    const shard: Shard | null = inject("shard");
    if (!shard) return;
    for (const file of files.filter((f) => isDivided(f.filepath) && f.result?.state !== "fail")) {
      const all = testsOf(file);
      // A file without a test fails, as it does without --shard.
      if (!all.length) continue;
      const unsaid = leaveOut(file, new Set(shardOf(all, shard, file.filepath, (t) => t.fullTestName ?? t.name, inject("times"))));
      await (this as VitestTestRunner).onTaskUpdate?.(unsaid.map((t) => [t.id, t.result, t.meta]), []);
    }
  }
}
