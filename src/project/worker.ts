// Reads and writes a design file off the page (src/ui/file.ts): inflating a project's parts and checking their CRC-32
// and asset hashes, or deflating them (a STEP file of up to 256 MiB is text and is deflated), takes seconds for a project
// near its size bound, which would freeze the page. One file per worker; the page terminates it once it has answered.
//
// A message is `{ read: bytes, bounds }` to read (readDesignFile's answer comes back), or `{ write: project }` to write
// (WorkerWrite comes back: writeProject's bytes, or why its bounds refuse the project).

import { ProjectBoundsError, readDesignFile, writeProject, type Project, type ReadBounds } from "./container.js";

/** What the worker answers a write: the project file's bytes, or the ProjectBoundsError's message. */
export type WorkerWrite = { readonly ok: true; readonly bytes: Uint8Array } | { readonly ok: false; readonly bounds: string };

// The DOM lib types `self` as a Window; in a dedicated worker it is the worker scope.
const scope = self as unknown as { postMessage(message: unknown, transfer?: Transferable[]): void; onmessage: ((e: MessageEvent) => void) | null };

scope.onmessage = (e: MessageEvent) => {
  const data = e.data as { read: Uint8Array; bounds?: ReadBounds } | { write: Project };
  if ("read" in data) return scope.postMessage(readDesignFile(data.read, data.bounds));
  let answer: WorkerWrite;
  try {
    answer = { ok: true, bytes: writeProject(data.write) };
  } catch (err) {
    // Anything else thrown reaches the page as the worker's error, and the page writes the file itself.
    if (!(err instanceof ProjectBoundsError)) throw err;
    answer = { ok: false, bounds: err.message };
  }
  // The bytes are handed over, not copied: the worker is done with them.
  scope.postMessage(answer, answer.ok ? [answer.bytes.buffer as ArrayBuffer] : []);
};
