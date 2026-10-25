// The UI side of the runtime protocol: promises over a Worker (or any transport with the same shape). A worker that
// dies (a module load error, an out-of-memory WASM heap) answers every waiting and later request as `failed`.

import { internal } from "../ops/errors.js";
import type { Envelope, Hello, Request, Response } from "./protocol.js";

export interface Transport {
  postMessage(message: unknown): void;
  onmessage: ((e: { data: unknown }) => void) | null;
  /** A Worker's error event: the worker is gone. */
  onerror?: ((e: unknown) => void) | null;
}

export class RuntimeClient {
  private next = 0;
  private readonly waiting = new Map<number, (r: Response) => void>();
  private dead: string | null = null;
  /** The hello came: requests post at once from then on. */
  private started = false;
  readonly ready: Promise<void>;

  constructor(private readonly transport: Transport) {
    this.ready = new Promise((resolve, reject) => {
      transport.onerror = (e) => {
        const why = e instanceof Error ? e.message : typeof (e as { message?: unknown })?.message === "string" ? (e as { message: string }).message : "the worker stopped";
        this.dead = `the CAD runtime stopped: ${why}`;
        reject(new Error(this.dead));
        for (const done of this.waiting.values()) done(this.failed());
        this.waiting.clear();
      };
      transport.onmessage = (e) => {
        const hello = e.data as Hello;
        if (hello.kind === "failed") {
          this.dead = `the CAD runtime did not start: ${hello.error}`;
          return reject(new Error(this.dead));
        }
        transport.onmessage = (m) => {
          const { id, body } = m.data as Envelope<Response>;
          const done = this.waiting.get(id);
          this.waiting.delete(id);
          done?.(body);
        };
        this.started = true;
        resolve();
      };
    });
  }

  /** Waits for the worker's hello first: a message posted while it still loads its WebAssembly finds no handler and is
   *  lost, and a request sent then (the command line before "Starting the CAD runtime…" ends) would never be answered. */
  async request(body: Request): Promise<Response> {
    if (!this.started) await this.ready.catch(() => undefined);
    if (this.dead) return this.failed();
    const id = ++this.next;
    return new Promise((resolve) => {
      this.waiting.set(id, resolve);
      this.transport.postMessage({ id, body } satisfies Envelope<Request>);
    });
  }

  private failed(): Response {
    return { kind: "failed", error: { ...internal(this.dead ?? "the CAD runtime stopped"), recovery: "reload the page" } };
  }
}
