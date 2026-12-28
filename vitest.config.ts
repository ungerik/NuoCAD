import { defineConfig } from "vitest/config";
import { versionFile } from "./scripts/lib/viteVersion.js";
import { mcpAppViewer } from "./scripts/lib/mcpAppViewer.js";
import { solverFile } from "./scripts/lib/viteSolverFile.js";
import { SuiteSequencer } from "./tests/shards.js";

export default defineConfig({
  plugins: [versionFile(), mcpAppViewer(), solverFile({ package: false })],
  test: {
    include: ["tests/**/*.test.ts"],
    testTimeout: 60_000,
    hookTimeout: 60_000,
    globalSetup: ["tests/shards.ts"],
    sequence: { sequencer: SuiteSequencer },
  },
});
