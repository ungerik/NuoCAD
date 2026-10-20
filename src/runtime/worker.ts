// The browser's UI runtime: a dedicated Web Worker that loads OCCT and planegcs once and answers protocol requests,
// so a long rebuild never freezes the page. Vite bundles this file as a module worker.

import ocWasm from "replicad-opencascadejs/wasm?url";
import gcsWasm from "@salusoft89/planegcs/dist/planegcs_dist/planegcs.wasm?url";
import { initReplicadKernel } from "../kernel/replicad.js";
import { internal } from "../ops/errors.js";
import { initPlanegcsSolver } from "../sketch/planegcs.js";
import type { Envelope, Hello, Request, Response } from "./protocol.js";
import { CadRuntime } from "./runtime.js";

// The DOM lib types `self` as a Window; in a dedicated worker it is the worker scope.
const scope = self as unknown as { postMessage(message: unknown): void; onmessage: ((e: MessageEvent) => void) | null };

async function start(): Promise<void> {
  let runtime: CadRuntime;
  try {
    const [kernel, solver] = await Promise.all([initReplicadKernel({ locateFile: () => ocWasm }), initPlanegcsSolver({ locateFile: () => gcsWasm })]);
    runtime = new CadRuntime(kernel, solver);
  } catch (e) {
    scope.postMessage({ kind: "failed", error: e instanceof Error ? e.message : String(e) } satisfies Hello);
    return;
  }
  scope.onmessage = (e: MessageEvent) => {
    const { id, body } = e.data as Envelope<Request>;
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

void start();
