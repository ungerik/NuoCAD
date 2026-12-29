// What an embedding app's worker calls (`nuocad/worker`): serves a CadRuntime from the worker, loading OCCT from
// the .wasm URL the host's bundler emitted, and the sketch solver. How requests are answered, and while OCCT still loads, is in answer.ts.

import type { OpsOptions } from "../ops/cadops.js";
import { serveLoading, type WorkerScope } from "./answer.js";
import { loadParts, type WasmLocations } from "./load.js";

export type { WorkerScope } from "./answer.js";

/** Loads the runtime and answers requests until the worker ends; settles once OCCT loaded too. A load that fails is
 *  reported to every client, so a client's `ready` rejects, or its requests answer, with the reason instead of waiting. */
export async function serveRuntime(wasm: WasmLocations, options: OpsOptions = {}, scope: WorkerScope = self as unknown as WorkerScope): Promise<void> {
  await serveLoading(loadParts(wasm), options, scope);
}
