import path from "node:path";
import { defineConfig } from "vitest/config";
import { SuiteSequencer } from "../../shard-sequencer.js";

/** The files beside this one, divided as the suite's long files are (vitest.config.ts). Two tests are known to take long: the
 *  longer one goes to the first shard, the other one to the second. */
const times = { "divided.check.ts": { "a suite with hooks > and one within > is found as well": 8, "is one of a list, c": 9 } };

export default defineConfig({
  root: path.resolve(import.meta.dirname, "../../.."),
  test: { provide: { times }, include: ["tests/fixtures/shards/*.check.ts"], globalSetup: ["tests/shard-sequencer.ts"], runner: "./tests/shard-runner.ts", sequence: { sequencer: SuiteSequencer } },
});
