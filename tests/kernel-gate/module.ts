// NuoCAD's own kernel module as the second adapter (adapter.ts), from where `cargo run -p xtask -- module` left it or
// from the folder NUOCAD_KERNEL_MODULE names. scripts/kernel/lane-occt.sh builds and copies it.

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { StartModule } from "../../src/kernel/client/instance.js";
import { initModuleKernel, type ModuleKernel } from "../../src/kernel/module.js";
import type { SecondAdapter } from "./adapter.js";
import { SLICE } from "./methods.js";

export const MODULE_FOLDER = path.resolve(import.meta.dirname, "../..", process.env.NUOCAD_KERNEL_MODULE ?? "kernel/build/module");

export async function openModule(): Promise<ModuleKernel> {
  const { default: start } = (await import(/* @vite-ignore */ pathToFileURL(path.join(MODULE_FOLDER, "nuocad-kernel.js")).href)) as { default: StartModule };
  // Read here: in a test's browser environment the module would ask the page's server for its file.
  return initModuleKernel(start, { module: WebAssembly.compile(fs.readFileSync(path.join(MODULE_FOLDER, "nuocad-kernel.wasm"))) });
}

/** Pieces of memory of changing sizes, some kept for a while: the next shape lands elsewhere. */
export function disturbance(kernel: ModuleKernel): () => void {
  const kept: (() => void)[] = [];
  let seed = 1;
  const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  return () => {
    for (let i = 0; i < 3 + next(6); i++) kept.push(kernel.instance.reserve(24 * (1 + next(400))));
    while (kept.length > 60) kept.splice(next(kept.length), 1)[0]!();
  };
}

export async function openAdapter(): Promise<SecondAdapter> {
  const kernel = await openModule();
  return { name: `NuoCAD's kernel module ${kernel.instance.build.id}`, methods: SLICE, kernel, disturb: disturbance(kernel), emptyCall: () => kernel.instance.emptyCall() };
}
