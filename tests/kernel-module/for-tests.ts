// The build of the module for tests alone (kernel/wasm/src/for_tests.rs, scripts/kernel/dev.sh tests), never published:
// the release's code with OCCT's measures apart from the kernel's operations, and a count of what the module holds.

import path from "node:path";
import { isCurrent } from "../kernel-gate/module-current.js";
import { MODULE_FOLDER, moduleFiles } from "../kernel-gate/module.js";
import type { KernelModule, StartModule } from "../../src/kernel/client/instance.js";
import { initModuleKernel, type ModuleKernel } from "../../src/kernel/module.js";
import type { Body, Vec3 } from "../../src/kernel/types.js";

const BUILD = path.resolve(import.meta.dirname, "../../kernel/build"), FOLDER = path.join(BUILD, "module-tests");
/** A checked build is checked alone (scripts/kernel/lane-occt.sh --checked), without the build for tests. */
export const CHECKED_BUILD = MODULE_FOLDER !== path.join(BUILD, "module");

interface ForTests extends KernelModule {
  _nuocad_test_volume(session: number, serial: number, accuracy: number, out: number): number;
  _nk_live_objects(): number;
}

export interface TestModule {
  readonly kernel: ModuleKernel;
  /** Volume and centre by OCCT's Gauss–Kronrod integration to 1e-12, over the whole body. */
  gaussKronrod(body: Body): { readonly volume: number; readonly centre: Vec3 };
  /** Objects of the C++ side, shapes above all, that are not freed. */
  liveObjects(): number;
}

export async function openForTests(): Promise<TestModule> {
  isCurrent(FOLDER);
  const { start, source } = await moduleFiles(FOLDER);
  let raw: ForTests | undefined;
  const watched: StartModule = async (options) => (raw = (await start(options)) as ForTests);
  const kernel = await initModuleKernel(watched, source), module = raw!;
  return {
    kernel,
    gaussKronrod(body) {
      const { session, serial } = kernel.idOf(body), at = module._nuocad_alloc(32) >>> 0;
      if (!at) throw new Error("no memory for the answer");
      try {
        if (module._nuocad_test_volume(session, serial, 1e-12, at) !== 0) throw new Error("OCCT could not integrate the body");
        const [volume, x, y, z] = new Float64Array(module.wasmMemory.buffer, at, 4) as unknown as [number, number, number, number];
        return { volume, centre: [x, y, z] };
      } finally {
        module._nuocad_free(at, 32);
      }
    },
    liveObjects: () => module._nk_live_objects() >>> 0,
  };
}
