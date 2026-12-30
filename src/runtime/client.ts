// The UI side of the runtime protocol: promises over a Worker, a MessagePort (a further client, serve.ts), or any
// transport with the same shape. A worker that dies (a module load error, an out-of-memory WASM heap) or a port whose
// other end closed answers every waiting and later request as `failed`. A message without the protocol's tag is the
// host's, and is ignored.

import { internal } from "../ops/errors.js";
import { isTagged, PROTOCOL, type Envelope, type Hello, type HelloAsked, type KernelArrival, type Pushed, type Request, type Response } from "./protocol.js";

export interface Transport {
  postMessage(message: unknown): void;
  onmessage: ((e: { data: unknown }) => void) | null;
  /** A Worker's error event: the worker is gone. */
  onerror?: ((e: unknown) => void) | null;
  /** A MessagePort's `close` event (its other end closed or was collected), where the engine fires it. */
  addEventListener?(type: "close", listener: () => void): void;
  /** Closes a MessagePort (close()). */
  close?(): void;
}

export class RuntimeClient {
  private next = 0;
  private readonly waiting = new Map<number, (r: Response) => void>();
  /** When each waiting request was sent, in that order. */
  private readonly sent = new Map<number, number>();
  private dead: string | null = null;
  private readonly listeners = new Set<(p: Pushed) => void>();
  /** The hello came: requests post at once from then on. */
  private started = false;
  /** Resolves with the runtime's hello: from then on it answers. OCCT may still load (see `kernel`). */
  readonly ready: Promise<void>;
  /** Resolves once OCCT loaded, so solids are answered without waiting; rejects with why it did not, or as `ready` does. */
  readonly kernel: Promise<void>;
  /** The hello said OCCT still loads, and it has not come yet. */
  kernelLoading = false;
  private kernelCame: (error?: string) => void = () => undefined;
  private refuseReady: (e: Error) => void = () => undefined;

  private readonly transport: Transport;

  /** Over a Worker running serveRuntime, a MessagePort connected to one (serve.ts), or any Transport. */
  constructor(transport: Transport | Worker | MessagePort) {
    // A Worker's and a MessagePort's onmessage take a MessageEvent, which carries the `data` a Transport's is called with.
    this.transport = transport as Transport;
    const arrival = new Promise<void>((resolve, reject) => {
      this.kernelCame = (error) => {
        this.kernelLoading = false;
        if (error === undefined) resolve();
        else reject(new Error(error));
      };
    });
    this.ready = new Promise((resolve, reject) => {
      this.refuseReady = reject;
      const transport = this.transport;
      transport.onerror = (e) => {
        const why = e instanceof Error ? e.message : typeof (e as { message?: unknown })?.message === "string" ? (e as { message: string }).message : "the worker stopped";
        this.stop(`the CAD runtime stopped: ${why}`);
      };
      // A MessagePort never fires an error event: its `close` event is how a runtime gone (the window reloaded, the
      // worker crashed) shows on a port. Engines without it leave only close() to end the waiting.
      if (typeof transport.addEventListener === "function") transport.addEventListener("close", () => this.stop("the CAD runtime stopped: its port closed"));
      transport.onmessage = (e) => {
        if (!isTagged(e.data) || (e.data["kind"] !== "ready" && e.data["kind"] !== "failed")) return; // not the hello
        const hello = e.data as unknown as Hello;
        if (hello.kind === "failed") {
          this.dead = `the CAD runtime did not start: ${hello.error}`;
          return reject(new Error(this.dead));
        }
        transport.onmessage = (m) => {
          if (!isTagged(m.data)) return;
          if (m.data["kind"] === "kernel") {
            const { error } = m.data as unknown as KernelArrival;
            return this.kernelCame(error === undefined ? undefined : `the CAD runtime did not start: ${error}`);
          }
          if (typeof m.data["body"] !== "object" || m.data["body"] === null) return;
          if (typeof m.data["id"] !== "number") {
            for (const listen of this.listeners) listen(m.data["body"] as Pushed);
            return;
          }
          const { id, body } = m.data as unknown as Envelope<Response>;
          const done = this.waiting.get(id);
          this.waiting.delete(id);
          this.sent.delete(id);
          done?.(body);
        };
        this.started = true;
        if (hello.kernel === "loading") this.kernelLoading = true;
        else this.kernelCame();
        resolve();
      };
      // A Worker's runtime may have said it before this client was made (protocol.ts HelloAsked). One that has not yet,
      // says it when it is ready, whether it hears this or not; a second hello is ignored. A MessagePort keeps what it
      // got until it is listened to, and a host's own Transport is the host's.
      if (typeof Worker === "function" && transport instanceof Worker) transport.postMessage({ nuocad: PROTOCOL, kind: "hello" } satisfies HelloAsked);
    });
    // A request awaits `ready` itself; a client nobody awaits must not report its stop as an unhandled rejection.
    this.ready.catch(() => undefined);
    this.kernel = this.ready.then(() => arrival);
    this.kernel.catch(() => undefined);
    arrival.catch(() => undefined); // stopped before the hello, `ready` rejects first and nothing awaits this one
  }

  /** Says goodbye to the runtime (it stops pushing to this client and ends a replay the client runs), then closes a
   *  MessagePort. Every request still waiting, and every later one, answers `failed`. */
  async close(): Promise<void> {
    if (this.dead) return;
    if (this.started) await this.request({ kind: "disconnect" });
    this.stop("the client was closed");
    this.transport.close?.();
  }

  /** The runtime is gone, or this client closed: every request answers `failed`. */
  get stopped(): boolean {
    return this.dead !== null;
  }

  /** When the oldest request still waiting for its answer was sent (Date.now()), or null when none waits. */
  waitingSince(): number | null {
    return this.sent.values().next().value ?? null;
  }

  /** The runtime is gone (or this client closed): every waiting request answers `failed`, and so will every later one. */
  private stop(why: string): void {
    if (this.dead) return;
    this.dead = why;
    this.refuseReady(new Error(why));
    this.kernelCame(why);
    for (const done of this.waiting.values()) done(this.failed());
    this.waiting.clear();
    this.sent.clear();
  }

  /** Waits for the worker's hello first: a message posted while it still loads its WebAssembly finds no handler and is
   *  lost, and a request sent then (the command line before "Starting the CAD runtime…" ends) would never be answered. */
  async request(body: Request): Promise<Response> {
    if (!this.started) await this.ready.catch(() => undefined);
    if (this.dead) return this.failed();
    const id = ++this.next;
    return new Promise((resolve) => {
      this.waiting.set(id, resolve);
      this.sent.set(id, Date.now());
      this.transport.postMessage({ nuocad: PROTOCOL, id, body } satisfies Envelope<Request>);
    });
  }

  /** Calls `listen` with what the runtime pushes unasked: another client changed the document (`revision`), or a command
   *  was registered (`commands.changed`). Returns the call that stops it. */
  onPush(listen: (p: Pushed) => void): () => void {
    this.listeners.add(listen);
    return () => void this.listeners.delete(listen);
  }

  private failed(): Response {
    return { kind: "failed", error: { ...internal(this.dead ?? "the CAD runtime stopped"), recovery: "reload the page" } };
  }
}
