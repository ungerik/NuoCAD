// The project's own tests on the sketch solver gate's solvers (gate-solver.ts): no test file is changed.
//
//   KS0_MODE=rust|beside [KS0_OUT=<dir>] bunx vitest run --config scripts/kernel/sketch/vitest.config.ts [<test files>]

import path from "node:path";
import { mergeConfig } from "vitest/config";
import base from "../../../vitest.config.js";

const root = path.resolve(import.meta.dirname, "../../..");
const real = path.join(root, "src/sketch/planegcs.ts");

export default mergeConfig(base, {
  root,
  plugins: [
    {
      name: "ks0-solver",
      enforce: "pre",
      async resolveId(source: string, importer: string | undefined) {
        if (!source.endsWith("/planegcs.js") || !importer || importer.startsWith(import.meta.dirname)) return null;
        return path.resolve(path.dirname(importer), source.replace(/\.js$/, ".ts")) === real ? path.join(import.meta.dirname, "gate-solver.ts") : null;
      },
    },
  ],
  test: { setupFiles: [path.join(import.meta.dirname, "setup.ts")] },
});
