// Loads the two WebAssembly files a CadRuntime needs (OCCT through replicad, and the sketch solver) and makes the runtime.
// Under Node or Bun each is found where its package has it. A browser bundle passes the URL its bundler emitted for OCCT;
// the solver's file its bundler finds by itself (src/sketch/solver-file.ts).

import { initReplicadKernel } from "../kernel/replicad.js";
import { registerBundledExtensions } from "../extensions/index.js";
import type { OpsOptions } from "../ops/cadops.js";
import { initSketchSolver } from "../sketch/load-solver.js";
import { CadRuntime } from "./runtime.js";

/** Where the two .wasm files are: URLs (a browser) or paths (Node). A location left out is found by the package it is in. */
export interface WasmLocations {
  /** replicad-opencascadejs's `replicad_single.wasm` (the package exports it as `replicad-opencascadejs/wasm`). */
  readonly occt?: string;
  /** NuoCAD's sketch solver, `nuocad/sketch-solver.wasm`: only for a host that serves it from somewhere else than its
   *  bundler put it. */
  readonly sketch?: string;
}

/** OCCT and the sketch solver, both loading: what a CadRuntime is made of. */
export function loadParts({ occt, sketch }: WasmLocations = {}): { readonly kernel: ReturnType<typeof initReplicadKernel>; readonly solver: ReturnType<typeof initSketchSolver> } {
  registerBundledExtensions();
  return {
    kernel: initReplicadKernel(occt === undefined ? undefined : { locateFile: () => occt }),
    solver: initSketchSolver(sketch === undefined ? {} : { wasm: sketch }),
  };
}

/** A CadRuntime with an empty document. Both files load once per process (or worker); a second call shares them. */
export async function loadCadRuntime(wasm: WasmLocations = {}, options: OpsOptions = {}): Promise<CadRuntime> {
  const parts = loadParts(wasm);
  const [kernel, solver] = await Promise.all([parts.kernel, parts.solver]);
  return new CadRuntime(kernel, solver, options);
}
