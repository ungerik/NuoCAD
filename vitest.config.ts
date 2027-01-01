import { defineConfig } from "vitest/config";
import { versionFile } from "./scripts/lib/viteVersion.js";
import { mcpAppViewer } from "./scripts/lib/mcpAppViewer.js";
import { wasmFiles } from "./scripts/lib/viteWasmFiles.js";
import { SuiteSequencer } from "./tests/shard-sequencer.js";

export default defineConfig({
  plugins: [versionFile(), mcpAppViewer(), wasmFiles("tests")],
  test: {
    include: ["tests/**/*.test.ts"],
    testTimeout: 60_000,
    hookTimeout: 60_000,
    globalSetup: ["tests/shard-sequencer.ts"],
    runner: "./tests/shard-runner.ts",
    sequence: { sequencer: SuiteSequencer },
  },
});
