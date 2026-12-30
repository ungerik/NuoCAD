// Serves a CadRuntime from a dedicated Web Worker: loads the WebAssembly, says hello, and answers each request envelope.
// serveRuntime (serve.ts) is what an embedding app's worker calls; the app's own worker (worker.ts) calls serveLoading
// with loaders of its own. RuntimeClient (src/runtime/client.ts) is the other end.
//
// The hello comes as soon as the sketch solver is there. The kernel, fifteen times its size, may still load then: the hello says
// so (`kernel: "loading"`), a request that may need it waits (lateKernel.ts needsKernel), with every later one behind it,
// and a `kernel` message tells each client when it came or why it did not.
//
// A client asks for the hello as it starts to listen (protocol.ts HelloAsked): one made after the runtime was ready missed
// it, for a worker's message waits for nobody.
//
// The worker's own scope is the first client. A `connect` message carrying a MessagePort adds another (an agent's server
// in an Electron main process, docs/plans/2026-11-22-mcp-library.md): it gets its own hello on the port and is answered
// by the same runtime, and a change through any client is pushed to the others. Its session ends when the port says it
// closed or the client says goodbye (a `disconnect` request, which RuntimeClient.close sends). Every message carries the protocol's
// tag (protocol.ts PROTOCOL): the host's own code shares the worker, and a message without the tag is not the runtime's.

import { internal } from "../ops/errors.js";
import type { OpsOptions } from "../ops/cadops.js";
import type { GeometryKernel } from "../kernel/types.js";
import type { SketchSolver } from "../sketch/solver.js";
import { lateKernel, needsKernel } from "./lateKernel.js";
import { isTagged, PROTOCOL, type Envelope, type Hello, type KernelArrival, type Push, type Request, type Response } from "./protocol.js";
import { CadRuntime } from "./runtime.js";
import { errorText } from "../util/error.js";

/** One end the runtime answers on: a worker's global scope or a MessagePort. */
export interface WorkerScope {
  postMessage(message: unknown): void;
  addEventListener(type: "message", listener: (e: MessageEvent) => void): void;
}

/** A further client's end: a MessagePort, which delivers only once started, and says when its other end closed. */
type PortEnd = WorkerScope & { start?(): void; addEventListener(type: "close", listener: () => void): void };

/** What a runtime is made of, each loading: the kernel module behind the kernel, the sketch solver's file behind the solver. */
export interface RuntimeParts {
  readonly kernel: Promise<GeometryKernel>;
  readonly solver: Promise<SketchSolver>;
}

/** Answers requests until the worker ends, from the moment the solver loaded; settles once the kernel did too. A load
 *  that fails before the hello is reported in it (to the scope and to every port connected), so a client's `ready`
 *  rejects with the reason instead of waiting; a kernel that fails after it answers every request that needs it. */
export async function serveLoading(parts: RuntimeParts, options: OpsOptions = {}, scope: WorkerScope = self as unknown as WorkerScope): Promise<void> {
  let begun: { readonly runtime: CadRuntime; readonly held: Held } | null = null;
  let failed: Hello | null = null;
  const late = lateKernel(parts.kernel);
  /** Ports connected before the solver loaded: answered once it has. */
  const waiting: PortEnd[] = [];
  scope.addEventListener("message", (e) => {
    const data: unknown = e.data;
    if (!isTagged(data)) return;
    if (data["kind"] === "hello" && failed) return post(scope, failed); // a runtime that started answers it below
    if (data["kind"] !== "connect") return;
    const port = data["port"] as PortEnd | undefined;
    if (typeof port?.postMessage !== "function" || typeof port.addEventListener !== "function") return;
    if (begun) answer(begun.runtime, begun.held, port);
    else if (failed) post(port, failed);
    else waiting.push(port);
  });
  let runtime: CadRuntime;
  try {
    // A kernel that failed first fails the start, as it does when it fails while the solver still loads.
    const solver = await Promise.race([parts.solver, late.settled.then((f) => (f ? Promise.reject(f.error) : parts.solver))]);
    runtime = new CadRuntime(late.kernel, solver, options);
  } catch (e) {
    failed = { nuocad: PROTOCOL, kind: "failed", error: errorText(e) };
    for (const end of [scope, ...waiting]) post(end, failed);
    return;
  }
  const held: Held = { due: late.loaded ? null : [], missing: null, told: [] };
  begun = { runtime, held };
  answer(runtime, held, scope);
  for (const port of waiting.splice(0)) answer(runtime, held, port);
  const failure = await late.settled;
  if (failure) held.missing = errorText(failure.error);
  const due = held.due ?? [];
  held.due = null;
  for (const tell of held.told.splice(0)) tell();
  for (const { run } of due) run();
}

/** What waits for the kernel, one queue over all clients: they work on one design, and an Open answered after another
 *  client's later edit would take away what that client was told had landed. */
interface Held {
  /** The requests waiting for the kernel (`needs`), in order, with those sent after them; null once it settled. */
  due: { readonly end: WorkerScope | PortEnd; readonly needs: boolean; readonly run: () => void }[] | null;
  /** Why the kernel did not load, once it is known. */
  missing: string | null;
  /** Tells each client that listened while the kernel loaded that it came, or why it did not. */
  readonly told: (() => void)[];
}

/** Answers the request envelopes arriving on `end` as one session of the runtime, and says hello there. */
function answer(runtime: CadRuntime, held: Held, end: WorkerScope | PortEnd): void {
  const session = runtime.connect((body) => post(end, { nuocad: PROTOCOL, body } satisfies Push));
  const arrival = () => post(end, { nuocad: PROTOCOL, kind: "kernel", ...(held.missing !== null ? { error: held.missing } : {}) } satisfies KernelArrival);
  const hello = () => {
    post(end, { nuocad: PROTOCOL, kind: "ready", ...(held.due || held.missing !== null ? { kernel: "loading" } : {}) } satisfies Hello);
    // A client made only now (it asks) missed the failure too: a bare hello would tell it that the kernel is there.
    if (held.missing !== null) arrival();
  };
  /** A client that leaves takes what it still waited for with it, and what waited only behind that is answered. */
  const leave = () => {
    if (!held.due) return;
    held.due = held.due.filter((x) => x.end !== end);
    while (held.due[0]?.needs === false) held.due.shift()!.run();
  };
  end.addEventListener("message", (e: MessageEvent) => {
    // A message that is no tagged request envelope is not the runtime's to answer, and throwing on it would fire the
    // worker's error event, which the client reads as the runtime gone.
    const envelope: unknown = e.data;
    if (isTagged(envelope) && envelope["kind"] === "hello") return hello();
    if (!isTagged(envelope) || typeof envelope["id"] !== "number" || typeof envelope["body"] !== "object" || envelope["body"] === null) return;
    const id = envelope["id"];
    const body = envelope["body"] as Request;
    /** Whether the runtime answers it beside the design's requests (CadRuntime.aside), which this starts. */
    const beside = (): boolean => {
      const aside = runtime.aside(body, session);
      const failed = (err: unknown): Response => ({ kind: "failed", error: internal(errorText(err)) });
      void aside?.catch(failed).then((r) => post(end, { nuocad: PROTOCOL, id, body: r } satisfies Envelope<Response>));
      return aside !== null;
    };
    // request() answers defects itself; this is the last guard (an answer that cannot be cloned included), so the
    // client's waiting promise always resolves.
    const run = () => {
      const fail = (err: unknown) => {
        runtime.forgetHeld(session); // the answer that failed to post may have carried meshes
        post(end, { nuocad: PROTOCOL, id, body: { kind: "failed", error: internal(errorText(err)) } } satisfies Envelope<Response>);
      };
      const reply = (r: Response) => end.postMessage({ nuocad: PROTOCOL, id, body: r } satisfies Envelope<Response>);
      try {
        if (held.missing !== null && needsKernel(body)) throw new Error(`OpenCascade did not load: ${held.missing}`);
        if (beside()) return;
        const answered = runtime.request(body, session);
        // It is there at once unless the kernel crashed and starts again.
        if (answered instanceof Promise) answered.then(reply).catch(fail);
        else reply(answered);
      } catch (err) {
        fail(err);
      }
    };
    // Converting a design builds it, which waits for the kernel in its turn (run).
    if (!needsKernel(body) && beside()) return;
    if (body.kind === "disconnect") leave();
    else if (held.due) {
      const needs = needsKernel(body);
      if (needs || held.due.length > 0) return void held.due.push({ end, needs, run });
    }
    run();
  });
  if ("start" in end && typeof end.start === "function") {
    // Where the engine fires it; elsewhere the session ends with the client's `disconnect` (RuntimeClient.close).
    (end as PortEnd).addEventListener("close", () => {
      leave();
      runtime.disconnect(session);
    });
    end.start();
  }
  hello();
  if (held.due) held.told.push(arrival);
}

/** Posts, ignoring an end that is gone (a closed port throws in some engines). */
function post(end: WorkerScope, message: unknown): void {
  try {
    end.postMessage(message);
  } catch {
    // nothing to tell: the client is gone
  }
}
