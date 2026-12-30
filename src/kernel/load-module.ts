// Starts NuoCAD's kernel module. Its file is fetched and compiled once per process or worker, and one instance of it runs
// there; each kernel is a session of its own on that instance (docs/kernel-api.md, "Bodies: who holds one, and when it goes").

import startModule from "../../kernel/build/module/nuocad-kernel.js";
import { compileWasm } from "./client/compile.js";
import { KernelInstance } from "./client/instance.js";
import { KERNEL_FILE } from "./module-file.js";
import { ModuleKernel } from "./module.js";

export interface KernelSource {
  /** Where the module's file is, when that is not where NuoCAD finds it by itself: an address, or a path under Node. */
  readonly wasm?: string | URL;
  /** The same file, already compiling: for a page's worker that asks for it before this code has loaded. */
  readonly compiled?: Promise<WebAssembly.Module>;
}

/** Instances by where their file came from. */
const instances = new Map<string, Promise<KernelInstance>>();

/** The instance of the kernel module that everything in this process or worker shares. A load that fails is forgotten, so
 *  the next call tries again; so is an instance that a trap ended, so what is made after one works, while the sessions of the
 *  old instance keep refusing. */
export async function loadKernel({ wasm = KERNEL_FILE, compiled }: KernelSource = {}): Promise<KernelInstance> {
  const from = String(wasm);
  // Where an instance is there already, nobody waits for the caller's own: its failure must not end the process.
  void Promise.resolve(compiled).catch(() => undefined);
  try {
    for (;;) {
      let loading = instances.get(from);
      if (!loading) {
        const started = (loading = KernelInstance.load(startModule, { module: compiled ?? compileWasm(wasm) }));
        instances.set(from, started);
        started.catch(() => void (instances.get(from) === started && instances.delete(from)));
      }
      const instance = await loading;
      if (!instance.crash) return instance;
      if (instances.get(from) === loading) instances.delete(from);
    }
  } catch (e) {
    throw new Error(`the kernel module did not load from ${from}: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
  }
}

/** A kernel with no bodies, for a CadRuntime or a PilotCadOps: a session of its own. */
export const initKernel = async (source?: KernelSource): Promise<ModuleKernel> => new ModuleKernel(await loadKernel(source));
