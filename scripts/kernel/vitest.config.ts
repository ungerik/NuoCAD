import path from "node:path";
import { defineConfig } from "vitest/config";
import { SuiteSequencer } from "../../tests/shard-sequencer.js";

/** The kernel module's own checks, which scripts/kernel/lane-occt.sh runs after it built the module, all or a share of them
 *  (tests/shards.ts). */
export default defineConfig({
  root: path.resolve(import.meta.dirname, "../.."),
  // Generous: with the address sanitizer the longest, which run every operation of the kernel, take 5 to 6 minutes on GitHub's
  // machines, some of which are half as fast.
  test: {
    globalSetup: ["tests/kernel-gate/module-current.ts", "tests/shard-sequencer.ts"],
    include: ["tests/kernel-module/**/*.check.ts"],
    testTimeout: 900_000,
    hookTimeout: 900_000,
    runner: "./tests/shard-runner.ts",
    sequence: { sequencer: SuiteSequencer },
  },
});
