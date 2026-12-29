// Stops a run with one clear line when the module it would use was built from other sources than the checkout's: its answers
// would be about code that is not there any more. For vitest (globalSetup) and scripts/kernel/compare.ts.

import { spawnSync } from "node:child_process";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "../..");

export default function moduleIsCurrent(): void {
  isCurrent(path.resolve(ROOT, process.env.NUOCAD_KERNEL_MODULE ?? "kernel/build/module"));
}

/** Throws unless the module in `folder` is of this checkout's sources. */
export function isCurrent(folder: string): void {
  const { status, stderr, error } = spawnSync(path.join(ROOT, "scripts/kernel/fetch.sh"), ["--check", folder], { encoding: "utf8" });
  if (status !== 0) throw new Error((error?.message ?? stderr).trim());
}
