import { defineConfig } from "vitest/config";

// The optional BenchCAD cases (`scripts/test.sh --bench`): tests/bench/run.ts runs this once per case, named by
// NUOCAD_BENCH_CASE. The default config leaves tests/bench/case.ts out, since it is no *.test.ts.
export default defineConfig({
  test: {
    include: ["tests/bench/case.ts"],
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
