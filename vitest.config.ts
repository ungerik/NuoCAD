import { defineConfig } from "vitest/config";
import { versionFile } from "./scripts/lib/viteVersion.js";
import { SuiteSequencer } from "./tests/shards.js";

export default defineConfig({
  plugins: [versionFile()],
  test: {
    include: ["tests/**/*.test.ts"],
    testTimeout: 60_000,
    hookTimeout: 60_000,
    globalSetup: ["tests/shards.ts"],
    sequence: { sequencer: SuiteSequencer },
  },
});
