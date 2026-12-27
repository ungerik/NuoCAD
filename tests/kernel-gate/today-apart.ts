// Today's adapter as a second one with an OCCT instance, a replicad and an adapter module of its own, as the new kernel
// module will have: what a test does to the OCCT it can reach is done to one side only, and the two heaps differ. It is
// bundled into one file first (scripts/kernel/compare.ts names it in KERNEL_APART), because Node hands every import of
// replicad the same copy.

import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import type { SecondAdapter } from "./adapter.js";
import type * as Bundle from "./today.js";

export async function openAdapter(): Promise<SecondAdapter> {
  const file = process.env.KERNEL_APART;
  if (!file) throw new Error("KERNEL_APART names no bundle of tests/kernel-gate/today.ts: run scripts/kernel/compare.ts");
  const { openAdapter: open } = (await import(/* @vite-ignore */ pathToFileURL(file).href)) as typeof Bundle;
  const wasm = createRequire(import.meta.url).resolve("replicad-opencascadejs/wasm");
  return { ...(await open({ locateFile: () => wasm })), name: "today's adapter once more, on an OCCT instance of its own" };
}
