import { defineConfig } from "vitest/config";
import { SuiteSequencer } from "./tests/shards.js";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    testTimeout: 60_000,
    hookTimeout: 60_000,
    globalSetup: ["tests/shards.ts"],
    sequence: { sequencer: SuiteSequencer },
  },
});
