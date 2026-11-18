// Reads a design file off the page (src/ui/file.ts): inflating a project's parts and checking their CRC-32 and asset
// hashes takes seconds for a project near its size bound, which would freeze the page. One file per worker; the page
// terminates it once it has answered.

import { readDesignFile } from "./container.js";

// The DOM lib types `self` as a Window; in a dedicated worker it is the worker scope.
const scope = self as unknown as { postMessage(message: unknown): void; onmessage: ((e: MessageEvent) => void) | null };

scope.onmessage = (e: MessageEvent) => scope.postMessage(readDesignFile(e.data as Uint8Array));
