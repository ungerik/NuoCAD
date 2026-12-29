import path from "node:path";
import { defineConfig } from "vitest/config";

/** The kernel module's own checks, which scripts/kernel/lane-occt.sh runs after it built the module. */
export default defineConfig({
  root: path.resolve(import.meta.dirname, "../.."),
  // Generous: with the address sanitizer the longest take 1 to 2 minutes on GitHub's machines, some of which are half as fast.
  test: { globalSetup: ["tests/kernel-gate/module-current.ts"], include: ["tests/kernel-module/**/*.check.ts"], testTimeout: 300_000, hookTimeout: 300_000 },
});
