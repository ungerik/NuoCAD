// Which kernel NuoCAD's own commands (nuocad-mcp, nuocad-bridge) run on: its module, or with NUOCAD_KERNEL=replicad the one
// before it, whose packages (replicad, replicad-opencascadejs) must then be installed. The choice goes with replicad, at step
// KM4 of docs/plans/2026-12-27-occt-kernel-module.md.

import { loadCadRuntime } from "./load.js";
import type { CadRuntime } from "./runtime.js";

export async function loadChosenRuntime(env: Readonly<Record<string, string | undefined>> = process.env): Promise<CadRuntime> {
  const { NUOCAD_KERNEL: name } = env;
  if (!name) return loadCadRuntime();
  if (name !== "replicad") throw new Error(`NUOCAD_KERNEL is replicad or not set, not ${name}`);
  const { initReplicadKernel } = await import("../kernel/replicad.js").catch((e: unknown) => {
    throw new Error("NUOCAD_KERNEL=replicad needs two packages that are not installed: npm install replicad replicad-opencascadejs", { cause: e });
  });
  return loadCadRuntime({}, { kernel: initReplicadKernel() });
}
