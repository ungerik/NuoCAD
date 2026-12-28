// Today's adapter as a second one with an OCCT instance, a replicad and an adapter module of its own, as the new kernel
// module will have: what a test does to the OCCT it can reach is done to one side only, and the two heaps differ. It is
// bundled into one file first (scripts/kernel/compare.ts names it in KERNEL_APART), because Node hands every import of
// replicad the same copy.

import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { KernelFailure } from "../../src/kernel/types.js";
import type { SecondAdapter } from "./adapter.js";
import type * as Bundle from "./today.js";

export async function openAdapter(): Promise<SecondAdapter> {
  const file = process.env.KERNEL_APART;
  if (!file) throw new Error("KERNEL_APART names no bundle of tests/kernel-gate/today.ts: run scripts/kernel/compare.ts");
  const { openAdapter: open } = (await import(/* @vite-ignore */ pathToFileURL(file).href)) as typeof Bundle;
  const wasm = createRequire(import.meta.url).resolve("replicad-opencascadejs/wasm");
  const adapter = await open({ locateFile: () => wasm });
  // The bundle has a KernelFailure of its own, which the app would not know.
  const known = (e: unknown): unknown => {
    const f = e as Partial<KernelFailure> | null;
    return f?.operation !== undefined && f.detail !== undefined && f.inputSummary !== undefined ? new KernelFailure(f.operation, f.detail, f.inputSummary) : e;
  };
  const kernel = Object.fromEntries(Object.entries(adapter.kernel).map(([m, f]) => [m, (...args: unknown[]) => {
    try {
      return (f as (...a: unknown[]) => unknown)(...args);
    } catch (e) {
      throw known(e);
    }
  }]));
  // It takes no bodies over: those of the app are in another instance, and this one has no way to read them.
  const { carrying: _, ...rest } = adapter;
  return { ...rest, kernel, name: "today's adapter once more, on an OCCT instance of its own" };
}
