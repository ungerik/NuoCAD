// The sketch solver's WebAssembly file in NuoCAD's builds and tests. scripts/kernel/sketch-file.sh gets it into
// kernel/build/sketch; a build or a test run without the one of this checkout's sources stops here and says so.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { Plugin } from "vite";

const ROOT = path.resolve(import.meta.dirname, "../..");
const FILE = path.join(ROOT, "kernel/build/sketch/nuocad-sketch.wasm");
const EXPRESSION = 'new URL("../../kernel/build/sketch/nuocad-sketch.wasm", import.meta.url)';

/** The list of what is in the file, with its licences, from the repository's root. It goes where the file goes. */
export const SOLVER_LICENCES = "kernel/build/sketch/LICENCES.txt";
/** The file's name in the package, `nuocad/sketch-solver.wasm` (package.json's exports), and its licences' beside it. */
export const PACKED = "sketch-solver.wasm";
export const PACKED_LICENCES = "sketch-solver.LICENCES.txt";

/** Why the file is not there, or null. */
function missing(): string | null {
  // Windows has no bash of its own, and its checkouts may end lines another way, which gives the file another name.
  if (process.platform === "win32") return existsSync(FILE) ? null : `${FILE} is missing: scripts/kernel/sketch-file.sh gets it`;
  try {
    execFileSync(path.join(ROOT, "scripts/kernel/sketch-file.sh"), ["--check"], { stdio: ["ignore", "ignore", "pipe"], encoding: "utf8" });
    return null;
  } catch (e) {
    return (e as { stderr?: string }).stderr?.trim() || String(e);
  }
}

/** `where` the file goes. The app: Vite copies it by itself, for `new URL(…, import.meta.url)` in src/sketch/solver-file.ts.
 *  The package: Vite's library build would write it as text into the JavaScript for that expression; here it stays a file
 *  beside the modules, and they name it with the same expression, which Node resolves and a host's bundler follows. The
 *  tests: they name the file on disk, as a test with a page would ask its page's server for it. */
export function solverFile(where: "app" | "package" | "tests"): Plugin {
  return {
    name: "nuocad-solver-file",
    enforce: "pre",
    configResolved() {
      const why = missing();
      if (why) throw new Error(why);
    },
    transform(code, id) {
      if (where === "app" || id !== path.join(ROOT, "src/sketch/solver-file.ts")) return;
      if (!code.includes(EXPRESSION)) this.error("src/sketch/solver-file.ts names the solver's file another way than scripts/lib/viteSolverFile.ts looks for");
      if (where === "tests") return { code: code.replace(EXPRESSION, JSON.stringify(pathToFileURL(FILE).href)), map: null };
      const ref = this.emitFile({ type: "asset", fileName: PACKED, source: readFileSync(FILE) });
      this.emitFile({ type: "asset", fileName: PACKED_LICENCES, source: readFileSync(path.join(ROOT, SOLVER_LICENCES)) });
      return { code: code.replace(EXPRESSION, `import.meta.ROLLUP_FILE_URL_${ref}`), map: null };
    },
  };
}
