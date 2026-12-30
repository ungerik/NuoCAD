// NuoCAD's two WebAssembly files in its builds and tests: the kernel module, which scripts/kernel/fetch.sh gets into
// kernel/build/module or scripts/kernel/dev.sh builds there, and the sketch solver, which scripts/kernel/sketch-file.sh gets
// into kernel/build/sketch. A build or a test run without the ones of this checkout's sources stops here and says so.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { normalizePath, type Plugin } from "vite";

const ROOT = path.resolve(import.meta.dirname, "../..");

interface WasmFile {
  /** From the repository's root, as the two below. */
  readonly file: string;
  /** The source file that names it, by `new URL("../../<file>", import.meta.url)`. */
  readonly namedIn: string;
  /** What is in the file, with its licences. It goes where the file goes. */
  readonly licences: string;
  /** Its name in the package (package.json's exports), and its licences' beside it. */
  readonly packed: string;
  readonly packedLicences: string;
  /** Exits 0 with `--check` when the file is this checkout's. */
  readonly check: string;
  /** What belongs to it and is packed unchanged beside it. */
  readonly script?: { readonly file: string; readonly packed: string };
}

const KERNEL = {
  file: "kernel/build/module/nuocad-kernel.wasm",
  namedIn: "src/kernel/module-file.ts",
  licences: "kernel/build/module/LICENCES.txt",
  packed: "nuocad-kernel.wasm",
  packedLicences: "nuocad-kernel.LICENCES.txt",
  check: "scripts/kernel/fetch.sh",
  script: { file: "kernel/build/module/nuocad-kernel.js", packed: "nuocad-kernel.js" },
} as const satisfies WasmFile;
const SOLVER = {
  file: "kernel/build/sketch/nuocad-sketch.wasm",
  namedIn: "src/sketch/solver-file.ts",
  licences: "kernel/build/sketch/LICENCES.txt",
  packed: "sketch-solver.wasm",
  packedLicences: "sketch-solver.LICENCES.txt",
  check: "scripts/kernel/sketch-file.sh",
} as const satisfies WasmFile;
const FILES: readonly WasmFile[] = [KERNEL, SOLVER];

/** The kernel module's name, from the repository's root. */
export const KERNEL_ID = "kernel/build/module/nuocad-kernel.id";

/** The lists of what is in the two files, with their licences, from the repository's root. */
export const WASM_LICENCES: readonly string[] = [KERNEL.licences, SOLVER.licences];

/** What Vite calls a file: with forward slashes, on Windows too. */
const idOf = (file: string): string => normalizePath(path.join(ROOT, file));

/** Why the file is not there, or null. */
function missing({ file, check }: WasmFile): string | null {
  // Windows has no bash of its own, and its checkouts may end lines another way, which gives the file another name.
  if (process.platform === "win32") return existsSync(path.join(ROOT, file)) ? null : `${file} is missing: ${check} gets it`;
  // scripts/kernel/newest.sh names another OCCT for the module it compares; this is about the one that ships.
  const { NUOCAD_KERNEL_OCCT_SOURCE: _, ...env } = process.env;
  try {
    execFileSync(path.join(ROOT, check), ["--check"], { env, stdio: ["ignore", "ignore", "pipe"], encoding: "utf8" });
    return null;
  } catch (e) {
    return (e as { stderr?: string }).stderr?.trim() || String(e);
  }
}

/** `where` the files go. The app: Vite copies them by itself, for the `new URL(…, import.meta.url)` that names each. The
 *  package: Vite's library build would write them as text into the JavaScript for that expression; here they stay files
 *  beside the modules, which name them with the same expression: Node resolves it and a host's bundler follows it. The
 *  kernel's own script is packed as it is too, so that whoever builds the module again with a changed OpenCascade replaces
 *  the two files and nothing else. The tests: they name the files on disk, as a test with a page would ask its page's server
 *  for them. */
export function wasmFiles(where: "app" | "package" | "tests"): Plugin {
  const byName = new Map(FILES.map((f) => [idOf(f.namedIn), f]));
  return {
    name: "nuocad-wasm-files",
    enforce: "pre",
    configResolved() {
      const why = FILES.map(missing).filter((w) => w !== null);
      if (why.length) throw new Error(why.join("\n"));
    },
    resolveId(id) {
      if (where === "package" && id.endsWith(`/${KERNEL.script.file}`)) return { id: `./${KERNEL.script.packed}`, external: true };
      return null;
    },
    transform(code, id) {
      // Told where its file is (src/kernel/load-module.ts), the script never looks beside itself: without this Vite would
      // copy the file a second time.
      if (id === idOf(KERNEL.script.file)) return { code: code.replace(/\(new URL\("nuocad-kernel\.wasm",\s*import\.meta\.url\)\)\.href/, '"nuocad-kernel.wasm"'), map: null };
      const f = byName.get(id);
      if (!f || where === "app") return;
      const expression = `new URL("../../${f.file}", import.meta.url)`;
      if (!code.includes(expression)) this.error(`${f.namedIn} names its file another way than scripts/lib/viteWasmFiles.ts looks for`);
      if (where === "tests") return { code: code.replace(expression, JSON.stringify(pathToFileURL(path.join(ROOT, f.file)).href)), map: null };
      const pack = (fileName: string, from: string) => this.emitFile({ type: "asset", fileName, source: readFileSync(path.join(ROOT, from)) });
      const ref = pack(f.packed, f.file);
      pack(f.packedLicences, f.licences);
      if (f.script) pack(f.script.packed, f.script.file);
      return { code: code.replace(expression, `import.meta.ROLLUP_FILE_URL_${ref}`), map: null };
    },
  };
}
