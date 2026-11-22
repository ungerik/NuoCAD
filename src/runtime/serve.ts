// Serves a CadRuntime from a dedicated Web Worker: loads the WebAssembly, says hello, and answers each request envelope.
// The app's worker (src/runtime/worker.ts) and an embedding app's worker call it with the .wasm URLs their bundler
// emitted; RuntimeClient (src/runtime/client.ts) is the other end.

import { internal } from "../ops/errors.js";
import type { OpsOptions } from "../ops/cadops.js";
import { loadCadRuntime, type WasmLocations } from "./load.js";
import type { Envelope, Hello, Request, Response } from "./protocol.js";
import type { CadRuntime } from "./runtime.js";

/** What serveRuntime needs of a worker's global scope. */
export interface WorkerScope {
  postMessage(message: unknown): void;
  onmessage: ((e: MessageEvent) => void) | null;
}

/** Loads the runtime and answers requests until the worker ends. A load that fails is reported in the hello, so the
 *  client's `ready` rejects with the reason instead of waiting. */
export async function serveRuntime(wasm: WasmLocations, options: OpsOptions = {}, scope: WorkerScope = self as unknown as WorkerScope): Promise<void> {
  let runtime: CadRuntime;
  try {
    runtime = await loadCadRuntime(wasm, options);
  } catch (e) {
    scope.postMessage({ kind: "failed", error: e instanceof Error ? e.message : String(e) } satisfies Hello);
    return;
  }
  scope.onmessage = (e: MessageEvent) => {
    // The host's own code shares this worker: a message that is no request envelope is not the runtime's to answer, and
    // throwing on it would fire the worker's error event, which the client reads as the runtime gone.
    const envelope = e.data as Partial<Envelope<Request>> | null;
    if (typeof envelope !== "object" || envelope === null || typeof envelope.id !== "number" || typeof envelope.body !== "object" || envelope.body === null) return;
    const { id, body } = envelope as Envelope<Request>;
    // handle() answers defects itself; this is the last guard (an answer that cannot be cloned included), so the
    // client's waiting promise always resolves.
    try {
      scope.postMessage({ id, body: runtime.handle(body) } satisfies Envelope<Response>);
    } catch (err) {
      runtime.forgetHeld(); // the answer that failed to post may have carried meshes
      scope.postMessage({ id, body: { kind: "failed", error: internal(err instanceof Error ? err.message : String(err)) } } satisfies Envelope<Response>);
    }
  };
  scope.postMessage({ kind: "ready" } satisfies Hello);
}
