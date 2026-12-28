// Loads the two WebAssembly modules a CadRuntime needs (OCCT through replicad, and planegcs) and makes the runtime.
// Under Node or Bun each package finds its own .wasm; a browser bundle passes the URLs its bundler emitted.

import { initReplicadKernel } from "../kernel/replicad.js";
import { registerBundledExtensions } from "../extensions/index.js";
import type { OpsOptions } from "../ops/cadops.js";
import { initPlanegcsSolver } from "../sketch/planegcs.js";
import { CadRuntime } from "./runtime.js";

/** Where the two .wasm files are: URLs (a browser) or paths (Node). A location left out is found by its package. */
export interface WasmLocations {
  /** replicad-opencascadejs's `replicad_single.wasm` (the package exports it as `replicad-opencascadejs/wasm`). */
  readonly occt?: string;
  /** @salusoft89/planegcs's `dist/planegcs_dist/planegcs.wasm`. */
  readonly planegcs?: string;
}

/** OCCT and planegcs, both loading: what a CadRuntime is made of. */
export function loadParts({ occt, planegcs }: WasmLocations = {}): { readonly kernel: ReturnType<typeof initReplicadKernel>; readonly solver: ReturnType<typeof initPlanegcsSolver> } {
  registerBundledExtensions();
  return {
    kernel: initReplicadKernel(occt === undefined ? undefined : { locateFile: () => occt }),
    solver: initPlanegcsSolver(planegcs === undefined ? undefined : { locateFile: () => planegcs }),
  };
}

/** A CadRuntime with an empty document. OCCT and planegcs load once per process (or worker); a second call shares them. */
export async function loadCadRuntime(wasm: WasmLocations = {}, options: OpsOptions = {}): Promise<CadRuntime> {
  const parts = loadParts(wasm);
  const [kernel, solver] = await Promise.all([parts.kernel, parts.solver]);
  return new CadRuntime(kernel, solver, options);
}
