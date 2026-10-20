// The UI side of the runtime protocol: promises over a Worker (or any transport with the same shape).

import type { Envelope, Hello, Request, Response } from "./protocol.js";

export interface Transport {
  postMessage(message: unknown): void;
  onmessage: ((e: { data: unknown }) => void) | null;
}

export class RuntimeClient {
  private next = 0;
  private readonly waiting = new Map<number, (r: Response) => void>();
  readonly ready: Promise<void>;

  constructor(private readonly transport: Transport) {
    this.ready = new Promise((resolve, reject) => {
      transport.onmessage = (e) => {
        const hello = e.data as Hello;
        if (hello.kind === "failed") return reject(new Error(`the CAD runtime did not start: ${hello.error}`));
        transport.onmessage = (m) => {
          const { id, body } = m.data as Envelope<Response>;
          const done = this.waiting.get(id);
          this.waiting.delete(id);
          done?.(body);
        };
        resolve();
      };
    });
  }

  request(body: Request): Promise<Response> {
    const id = ++this.next;
    return new Promise((resolve) => {
      this.waiting.set(id, resolve);
      this.transport.postMessage({ id, body } satisfies Envelope<Request>);
    });
  }
}
