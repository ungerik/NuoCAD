// The environment switches of the kernel gate, for the kernel that tests/support.ts shares (docs/kernel-gate-km0-measuring.md,
// "Running two adapters side by side"):
//
//   KERNEL=second|both         which adapter the tests get: the second in place of the kernel module that ships, or both, each
//                              call compared; a test whose calls differ fails when it ends. Without it the module that ships
//   KERNEL_SECOND=<file>       the second adapter (adapter.ts); without it the module in the folder NUOCAD_KERNEL_MODULE names
//   KERNEL_SET=frozen          only the tests of the frozen set, the others skipped
//   KERNEL_DISTURB=1           unrelated memory is allocated before every call
//   KERNEL_REPORT=<directory>  what was compared, one file per test file
//   KERNEL_RECORD=<directory>  which methods each test calls, one file per test file (recorder.ts)
//
// scripts/kernel/compare.ts sets them.

import fs from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeEach, expect } from "vitest";
import type { ModuleKernel } from "../../src/kernel/module.js";
import type { GeometryKernel } from "../../src/kernel/types.js";
import { openSecond } from "./adapter.js";
import type { Moved } from "./compare.js";
import { frozenSet, inFrozenSet } from "./frozen.js";
import { disturbance } from "./module.js";
import { alone, pair, Watch, type Tallies } from "./pair.js";
import { CallRecorder, reportName } from "./recorder.js";

/** What one test file's run compared. */
export interface GateReport {
  readonly file: string;
  readonly second: string;
  readonly tests: readonly { readonly name: string; readonly differs: string | null; readonly moved?: Moved | null }[];
  readonly tallies: Tallies;
}

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const ADAPTERS = ["second", "both"] as const;

export function gateFromEnvironment(env: NodeJS.ProcessEnv = process.env): { kernel(ships: ModuleKernel): Promise<GeometryKernel>; hook(): void } | null {
  const { KERNEL: which, KERNEL_SET: only, KERNEL_REPORT: report, KERNEL_RECORD: record } = env;
  if (which !== undefined && !ADAPTERS.includes(which as never)) throw new Error(`KERNEL is ${ADAPTERS.join(" or ")}, or not set, not ${which}`);
  if (only !== undefined && only !== "frozen") throw new Error(`KERNEL_SET is frozen or not set, not ${only}`);
  if (env.KERNEL_DISTURB !== undefined && env.KERNEL_DISTURB !== "1") throw new Error(`KERNEL_DISTURB is 1 or not set, not ${env.KERNEL_DISTURB}`);
  // Set by hand without KERNEL, each of these would leave a green run that compared nothing.
  const idle = !which ? ["KERNEL_SECOND", "KERNEL_DISTURB", "KERNEL_REPORT"].filter((k) => env[k] !== undefined) : [];
  if (idle.length) throw new Error(`${idle.join(", ")} without KERNEL=second or KERNEL=both compares nothing`);
  if (!which && !only && !record) return null;
  if (record && which) throw new Error("KERNEL_RECORD records the calls to one kernel: not together with KERNEL");
  const disturb = env.KERNEL_DISTURB === "1";
  const recorder = record ? new CallRecorder() : null, watch = new Watch(), set = only ? frozenSet() : null;
  const tests: { name: string; differs: string | null; moved: Moved | null }[] = [];
  let name = "";
  const file = () => path.relative(ROOT, expect.getState().testPath!);
  return {
    async kernel(ships) {
      if (recorder) return recorder.watch(ships);
      if (!which) return ships;
      const second = await openSecond(env.KERNEL_SECOND);
      name = second.name;
      if (disturb && !second.disturb) throw new Error(`KERNEL_DISTURB: ${name} has no disturb (tests/kernel-gate/adapter.ts)`);
      if (which === "second") return alone(second, watch, disturb);
      const ours = disturbance(ships);
      return pair(ships, second, watch, disturb ? () => (ours(), second.disturb!()) : undefined);
    },
    hook() {
      // Registered as support.ts loads, before a test file's own hooks: it starts before them and ends after them.
      let runs = true;
      beforeEach(({ task, skip }) => {
        runs = !set || inFrozenSet(set, file(), task.fullTestName);
        if (!runs) skip("not in the kernel gate's frozen set");
        recorder?.start(task.fullTestName);
      });
      afterEach(({ task }) => {
        recorder?.end();
        // What differed in a hook before a skipped test is left for the next test or the file's end: a skipped one can't fail.
        if (!which || !runs) return;
        const { moved } = watch, differs = watch.take();
        tests.push({ name: task.fullTestName, differs, moved });
        if (differs) throw new Error(differs);
      });
      afterAll(() => {
        if (recorder) recorder.write(record!, file());
        if (report) {
          fs.mkdirSync(report, { recursive: true });
          fs.writeFileSync(path.join(report, reportName(file())), JSON.stringify({ file: file(), second: name, tests, tallies: watch.tallies } satisfies GateReport));
        }
        const differs = watch.take();
        if (differs) throw new Error(differs);
      });
    },
  };
}
