// Loads the two WebAssembly files a CadRuntime needs (NuoCAD's kernel module, which holds OpenCascade, and the sketch
// solver) and makes the runtime. Under Node, Bun or a host's bundler each is found by itself (src/kernel/module-file.ts,
// src/sketch/solver-file.ts).

import { initKernel } from "../kernel/load-module.js";
import type { GeometryKernel } from "../kernel/types.js";
import { registerBundledExtensions } from "../extensions/index.js";
import type { OpsOptions } from "../ops/cadops.js";
import { initSketchSolver } from "../sketch/load-solver.js";
import type { RuntimeParts } from "./answer.js";
import { CadRuntime } from "./runtime.js";

/** Where the two .wasm files are, for a host that serves them from somewhere else than its bundler put them: URLs (a
 *  browser) or paths (Node). */
export interface WasmLocations {
  /** NuoCAD's kernel module, `nuocad/kernel.wasm`. */
  readonly kernel?: string | URL;
  /** NuoCAD's sketch solver, `nuocad/sketch-solver.wasm`. */
  readonly sketch?: string | URL;
}

export interface LoadOptions extends OpsOptions {
  /** Another kernel than NuoCAD's module, whose file then is not loaded: the earlier one, `initReplicadKernel()` of
   *  `nuocad/replicad`, until it goes. */
  readonly kernel?: GeometryKernel | Promise<GeometryKernel>;
}

/** The kernel and the sketch solver, both loading: what a CadRuntime is made of. */
export function loadParts({ kernel, sketch }: WasmLocations = {}, other?: LoadOptions["kernel"]): RuntimeParts {
  registerBundledExtensions();
  return {
    kernel: other ? Promise.resolve(other) : initKernel(kernel === undefined ? {} : { wasm: kernel }),
    solver: initSketchSolver(sketch === undefined ? {} : { wasm: sketch }),
  };
}

/** A CadRuntime with an empty document. Each file loads once per process (or worker); a second call shares them. */
export async function loadCadRuntime(wasm: WasmLocations = {}, { kernel: other, ...options }: LoadOptions = {}): Promise<CadRuntime> {
  const parts = loadParts(wasm, other);
  const [kernel, solver] = await Promise.all([parts.kernel, parts.solver]);
  return new CadRuntime(kernel, solver, options);
}
