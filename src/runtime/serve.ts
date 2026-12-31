// What an embedding app's worker calls (`nuocad/worker`): serves a CadRuntime from the worker, loading the kernel module and
// the sketch solver, whose files the host's bundler emitted. How requests are answered, and while the kernel still loads, is
// in answer.ts.

import type { OpsOptions } from "../ops/cadops.js";
import { serveLoading, type WorkerScope } from "./answer.js";
import { loadParts, type WasmLocations } from "./load.js";

export type { WorkerScope } from "./answer.js";

/** Loads the runtime and answers requests until the worker ends; settles once the kernel loaded too. A load that fails is
 *  reported to every client, so a client's `ready` rejects, or its requests answer, with the reason instead of waiting. */
export async function serveRuntime(wasm: WasmLocations = {}, options: OpsOptions = {}, scope: WorkerScope = self as unknown as WorkerScope): Promise<void> {
  await serveLoading(loadParts(wasm), options, scope);
}
