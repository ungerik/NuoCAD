// Loads the sketch solver's WebAssembly file and makes solvers on it. The file is fetched and compiled once per process or
// worker; each solver runs an instance of its own (about 1 MB), so a crash in one is no other's.

import { compileWasm } from "../kernel/client/compile.js";
import { SketchKernel } from "../kernel/client/sketch.js";
import { KernelSolver } from "./kernel-solver.js";
import { SOLVER_FILE } from "./solver-file.js";

/** Compiled files by where they came from. */
const compiled = new Map<string, Promise<WebAssembly.Module>>();

/** A sketch solver. `wasm` is where its file is, when that is not where NuoCAD finds it by itself: an address, or a path
 *  under Node. A load that fails is forgotten, so the next solver tries again. */
export async function initSketchSolver({ wasm = SOLVER_FILE }: { readonly wasm?: string | URL } = {}): Promise<KernelSolver> {
  const from = String(wasm);
  let module = compiled.get(from);
  if (!module) {
    compiled.set(from, (module = compileWasm(wasm)));
    module.catch(() => compiled.delete(from));
  }
  try {
    return new KernelSolver(await SketchKernel.load(await module));
  } catch (e) {
    throw new Error(`the sketch solver did not load from ${from}: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
  }
}
