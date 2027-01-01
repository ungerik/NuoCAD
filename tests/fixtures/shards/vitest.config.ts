import path from "node:path";
import { defineConfig } from "vitest/config";
import { SuiteSequencer } from "../../shard-sequencer.js";

/** The two files beside this one, divided as the suite's long files are (vitest.config.ts). */
export default defineConfig({
  root: path.resolve(import.meta.dirname, "../../.."),
  test: { include: ["tests/fixtures/shards/*.check.ts"], globalSetup: ["tests/shard-sequencer.ts"], runner: "./tests/shard-runner.ts", sequence: { sequencer: SuiteSequencer } },
});
