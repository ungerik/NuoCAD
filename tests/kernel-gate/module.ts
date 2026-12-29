// NuoCAD's own kernel module as the second adapter (adapter.ts), from kernel/build/module, where scripts/kernel/dev.sh and
// scripts/kernel/lane-occt.sh leave the one they build, or from the folder NUOCAD_KERNEL_MODULE names.

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { ModuleSource, StartModule } from "../../src/kernel/client/instance.js";
import { initModuleKernel, MODULE_METHODS, type ModuleKernel } from "../../src/kernel/module.js";
import type { SecondAdapter } from "./adapter.js";
import { carryingOf } from "./carried.js";

export const MODULE_FOLDER = path.resolve(import.meta.dirname, "../..", process.env.NUOCAD_KERNEL_MODULE ?? "kernel/build/module");

/** The module's start function and its code. */
export async function moduleFiles(folder = MODULE_FOLDER): Promise<{ readonly start: StartModule; readonly source: ModuleSource }> {
  const { default: own } = (await import(/* @vite-ignore */ pathToFileURL(path.join(folder, "nuocad-kernel.js")).href)) as { default: StartModule };
  // The sanitizers of the checked builds write what they find there. The lane reads it from a file: a test's console is lost.
  const errors = process.env.NUOCAD_KERNEL_ERRORS;
  const start: StartModule = errors ? (options) => own({ ...options, printErr: (line: string) => fs.appendFileSync(errors, `${line}\n`) }) : own;
  // Read here: in a test's browser environment the module would ask the page's server for its file.
  return { start, source: { module: WebAssembly.compile(fs.readFileSync(path.join(folder, "nuocad-kernel.wasm"))) } };
}

export async function openModule(): Promise<ModuleKernel> {
  const { start, source } = await moduleFiles();
  return initModuleKernel(start, source);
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
  return { name: `NuoCAD's kernel module ${kernel.instance.build.id}`, methods: MODULE_METHODS, kernel, disturb: disturbance(kernel), carrying: carryingOf(kernel), emptyCall: () => kernel.instance.emptyCall() };
}
