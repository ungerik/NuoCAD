// The kernel while its WebAssembly still loads. OCCT is 23 MB (5.2 MB compressed), the sketch solver 1.6 MB (0.3), and a design
// without bodies needs only the second: a runtime starts on a LateKernel, answers what never reaches OCCT (sketches on
// the origin planes and on construction planes, parameters, and the reads of both) at once, and keeps the rest waiting
// until OCCT is there (answer.ts).

import type { GeometryKernel } from "../kernel/types.js";
import { isExtensionCommand } from "../ops/registry.js";
import type { OpCall, Request } from "./protocol.js";

export interface LateKernel {
  /** The kernel to build a runtime on now: every method calls the loaded kernel's, and throws while there is none. */
  readonly kernel: GeometryKernel;
  /** Whether the kernel loaded. */
  readonly loaded: boolean;
  /** Settles when the load ended: fulfilled with null once it loaded, or with why it did not. It never rejects. */
  readonly settled: Promise<{ readonly error: unknown } | null>;
}

export function lateKernel(loading: Promise<GeometryKernel>): LateKernel {
  let real: GeometryKernel | null = null;
  const calls = new Map<PropertyKey, unknown>();
  const kernel = new Proxy({} as GeometryKernel, {
    get(_, name) {
      if (real) {
        const own = (real as unknown as Record<PropertyKey, unknown>)[name];
        if (typeof own !== "function") return own;
        // Bound once, so a caller that compares or keeps the method sees one function.
        let bound = calls.get(name);
        if (!bound) calls.set(name, (bound = own.bind(real)));
        return bound;
      }
      // A caller may take a method before the kernel is there and call it after (Replayer's cached reads do).
      return (...args: unknown[]) => {
        if (!real) throw new Error(`the kernel was asked for ${String(name)} before OpenCascade loaded`);
        return ((real as unknown as Record<PropertyKey, (...a: unknown[]) => unknown>)[name]!)(...args);
      };
    },
    has: (_, name) => real !== null && name in real,
  });
  const settled = loading.then(
    (k) => {
      real = k;
      return null;
    },
    (error: unknown) => ({ error }),
  );
  return {
    kernel,
    get loaded() {
      return real !== null;
    },
    settled,
  };
}

/** Whether answering `req` may reach the kernel in a design none of whose steps did. Everything that may waits for it, so
 *  while the kernel loads the design holds only sketches, planes and parameters, and none of these requests reaches it. */
export function needsKernel(req: Request): boolean {
  switch (req.kind) {
    case "snapshot":
    case "state":
    case "history":
    case "operation":
    case "sketch.inspect":
    case "commands":
    case "describe":
    case "check":
    case "log":
    case "asset":
    case "asset.image":
    case "formats":
    case "file.convert":
    case "asset.drop":
    case "new":
    case "disconnect":
      return false;
    case "mutate":
    case "apply":
      return callNeedsKernel(req.mutation?.call);
    case "preview":
      return callNeedsKernel(req.call);
    // The Parameters window reads its list again after each change: waiting, it would hold up the sketch behind it.
    case "read":
      return !commandWithoutKernel(req.id);
    default:
      return true;
  }
}

function callNeedsKernel(call: OpCall | undefined): boolean {
  switch (call?.op) {
    case "sketch.create":
    case "sketch.finish":
    case "sketch.cancel":
    // These change steps of the design, none of which reached the kernel.
    case "amend":
    case "retract":
    case "undo":
    case "redo":
      return false;
    case "execute":
      return !commandWithoutKernel(call.id);
    case "sketch.edit": // the runtime runs whatever command it names
      return !commandWithoutKernel(call.command);
    case "batch":
      return !Array.isArray(call.steps) || !call.steps.every((s) => commandWithoutKernel((s as { command?: unknown } | null)?.command));
    default:
      return true;
  }
}

/** Whether a command never reaches the kernel. An extension's may, whatever it is called (`sketch.parts/plate`). */
function commandWithoutKernel(id: unknown): boolean {
  return typeof id === "string" && !isExtensionCommand(id) && (id.startsWith("sketch.") || id.startsWith("construct.") || id.startsWith("parameters."));
}
