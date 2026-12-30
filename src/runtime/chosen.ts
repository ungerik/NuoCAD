// Which kernel NuoCAD's own commands (nuocad-mcp, nuocad-bridge) and scripts run on: its module, or with
// NUOCAD_KERNEL=replicad the one before it, whose packages (replicad, replicad-opencascadejs) must then be installed. The
// choice goes with replicad, at step KM4 of docs/plans/2026-12-27-occt-kernel-module.md.

import { initKernel } from "../kernel/load-module.js";
import type { GeometryKernel } from "../kernel/types.js";
import { loadCadRuntime } from "./load.js";
import type { CadRuntime } from "./runtime.js";

type Env = Readonly<Record<string, string | undefined>>;

/** The kernel before the module where the environment asks for it; null for the module. */
export async function replicadIfChosen(env: Env = process.env): Promise<GeometryKernel | null> {
  const { NUOCAD_KERNEL: name } = env;
  if (!name) return null;
  if (name !== "replicad") throw new Error(`NUOCAD_KERNEL is replicad or not set, not ${name}`);
  const { initReplicadKernel } = await import("../kernel/replicad.js").catch((e: unknown) => {
    if ((e as { code?: unknown } | null)?.code !== "ERR_MODULE_NOT_FOUND") throw e; // they are there, and fail
    throw new Error("NUOCAD_KERNEL=replicad needs two packages that are not installed: npm install replicad replicad-opencascadejs", { cause: e });
  });
  return initReplicadKernel();
}

/** The kernel for a script that has no runtime. */
export const chosenKernel = async (env: Env = process.env): Promise<GeometryKernel> => (await replicadIfChosen(env)) ?? initKernel();

export async function loadChosenRuntime(env: Env = process.env): Promise<CadRuntime> {
  const kernel = await replicadIfChosen(env);
  return kernel ? loadCadRuntime({}, { kernel: Promise.resolve(kernel) }) : loadCadRuntime();
}
