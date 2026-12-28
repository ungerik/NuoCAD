// Puts the sketch solver's WebAssembly file into the package (vite.lib.config.ts). Vite's library build would write it as
// text into the JavaScript, for `new URL(…, import.meta.url)` in src/sketch/solver-file.ts. Here it stays a file beside the
// modules, and they name it with that same expression, which Node resolves and a host's bundler follows. The tests
// (vitest.config.ts) name the file on disk: a test with a page would ask its page's server for it.
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { Plugin } from "vite";

const ROOT = path.resolve(import.meta.dirname, "../..");
const EXPRESSION = 'new URL("../../kernel/build/sketch/nuocad-sketch.wasm", import.meta.url)';

/** The file's name in the package: `nuocad/sketch-solver.wasm` (package.json's exports). */
export const PACKED = "sketch-solver.wasm";

export function solverFile({ package: packed }: { readonly package: boolean }): Plugin {
  return {
    name: "nuocad-solver-file",
    enforce: "pre",
    transform(code, id) {
      if (id !== path.join(ROOT, "src/sketch/solver-file.ts")) return;
      if (!code.includes(EXPRESSION)) this.error("src/sketch/solver-file.ts names the solver's file another way than scripts/lib/viteSolverFile.ts looks for");
      const file = path.join(ROOT, "kernel/build/sketch/nuocad-sketch.wasm");
      if (!packed) return { code: code.replace(EXPRESSION, JSON.stringify(pathToFileURL(file).href)), map: null };
      const ref = this.emitFile({ type: "asset", fileName: PACKED, source: readFileSync(file) });
      return { code: code.replace(EXPRESSION, `import.meta.ROLLUP_FILE_URL_${ref}`), map: null };
    },
  };
}
