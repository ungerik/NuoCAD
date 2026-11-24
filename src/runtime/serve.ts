// Serves a CadRuntime from a dedicated Web Worker: loads the WebAssembly, says hello, and answers each request envelope.
// The app's worker (src/runtime/worker.ts) and an embedding app's worker call it with the .wasm URLs their bundler
// emitted; RuntimeClient (src/runtime/client.ts) is the other end.
//
// The worker's own scope is the first client. A `connect` message carrying a MessagePort adds another (an agent's server
// in an Electron main process, docs/plans/2026-11-22-mcp-library.md): it gets its own hello on the port and is answered
// by the same runtime, and a change through any client is pushed to the others. Its session ends when the port says it
// closed or the client says goodbye (a `disconnect` request, which RuntimeClient.close sends). Every message carries the protocol's
// tag (protocol.ts PROTOCOL): the host's own code shares the worker, and a message without the tag is not the runtime's.

import { internal } from "../ops/errors.js";
import type { OpsOptions } from "../ops/cadops.js";
import { loadCadRuntime, type WasmLocations } from "./load.js";
import { isTagged, PROTOCOL, type Envelope, type Hello, type Push, type Request, type Response } from "./protocol.js";
import type { CadRuntime } from "./runtime.js";

/** One end the runtime answers on: a worker's global scope or a MessagePort. */
export interface WorkerScope {
  postMessage(message: unknown): void;
  addEventListener(type: "message", listener: (e: MessageEvent) => void): void;
}

/** A further client's end: a MessagePort, which delivers only once started, and says when its other end closed. */
type PortEnd = WorkerScope & { start?(): void; addEventListener(type: "close", listener: () => void): void };

/** Loads the runtime and answers requests until the worker ends. A load that fails is reported in the hello (to the
 *  scope and to every port connected), so a client's `ready` rejects with the reason instead of waiting. */
export async function serveRuntime(wasm: WasmLocations, options: OpsOptions = {}, scope: WorkerScope = self as unknown as WorkerScope): Promise<void> {
  let runtime: CadRuntime | null = null;
  let failed: Hello | null = null;
  /** Ports connected before the WebAssembly loaded: answered once it has. */
  const waiting: PortEnd[] = [];
  scope.addEventListener("message", (e) => {
    const data: unknown = e.data;
    if (!isTagged(data) || data["kind"] !== "connect") return;
    const port = data["port"] as PortEnd | undefined;
    if (typeof port?.postMessage !== "function" || typeof port.addEventListener !== "function") return;
    if (runtime) answer(runtime, port);
    else if (failed) post(port, failed);
    else waiting.push(port);
  });
  try {
    runtime = await loadCadRuntime(wasm, options);
  } catch (e) {
    failed = { nuocad: PROTOCOL, kind: "failed", error: e instanceof Error ? e.message : String(e) };
    for (const end of [scope, ...waiting]) post(end, failed);
    return;
  }
  answer(runtime, scope);
  for (const port of waiting.splice(0)) answer(runtime, port);
}

/** Answers the request envelopes arriving on `end` as one session of the runtime, and says hello there. */
function answer(runtime: CadRuntime, end: WorkerScope | PortEnd): void {
  const session = runtime.connect((body) => post(end, { nuocad: PROTOCOL, body } satisfies Push));
  end.addEventListener("message", (e: MessageEvent) => {
    // A message that is no tagged request envelope is not the runtime's to answer, and throwing on it would fire the
    // worker's error event, which the client reads as the runtime gone.
    const envelope: unknown = e.data;
    if (!isTagged(envelope) || typeof envelope["id"] !== "number" || typeof envelope["body"] !== "object" || envelope["body"] === null) return;
    const id = envelope["id"];
    const body = envelope["body"] as Request;
    // handle() answers defects itself; this is the last guard (an answer that cannot be cloned included), so the
    // client's waiting promise always resolves.
    try {
      end.postMessage({ nuocad: PROTOCOL, id, body: runtime.handle(body, session) } satisfies Envelope<Response>);
    } catch (err) {
      runtime.forgetHeld(session); // the answer that failed to post may have carried meshes
      post(end, { nuocad: PROTOCOL, id, body: { kind: "failed", error: internal(err instanceof Error ? err.message : String(err)) } } satisfies Envelope<Response>);
    }
  });
  if ("start" in end && typeof end.start === "function") {
    // Where the engine fires it; elsewhere the session ends with the client's `disconnect` (RuntimeClient.close).
    (end as PortEnd).addEventListener("close", () => runtime.disconnect(session));
    end.start();
  }
  post(end, { nuocad: PROTOCOL, kind: "ready" } satisfies Hello);
}

/** Posts, ignoring an end that is gone (a closed port throws in some engines). */
function post(end: WorkerScope, message: unknown): void {
  try {
    end.postMessage(message);
  } catch {
    // nothing to tell: the client is gone
  }
}
