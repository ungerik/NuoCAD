import path from "node:path";
import { defineConfig } from "vitest/config";

/** The kernel module's own checks, which scripts/kernel/lane-occt.sh runs after it built the module. */
export default defineConfig({
  root: path.resolve(import.meta.dirname, "../.."),
  test: { globalSetup: ["tests/kernel-gate/module-current.ts"], include: ["tests/kernel-module/**/*.check.ts"], testTimeout: 120_000, hookTimeout: 120_000 },
});
