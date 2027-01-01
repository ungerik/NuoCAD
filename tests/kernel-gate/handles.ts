// An adapter's bodies behind handles that say nothing of what is behind them, as the bodies of another kernel would be: a
// piece of the harness or of the app that looks inside one is found (tests/kernel-gate.test.ts).

import { isMeshBody } from "../../src/kernel/meshbody.js";
import type { Kernel } from "../../src/kernel/kernel.js";
import type { Body } from "../../src/kernel/types.js";
import { exchangeBodies } from "./bodies.js";
import { wrapped } from "./wrapped.js";

/** `kernel` with its bodies behind handles. */
export function behindHandles<K extends Kernel>(kernel: K): K {
  const real = new WeakMap<Body, Body>();
  const handle = (body: Body): Body => {
    // A mesh body is plain data that the app reads as such (src/kernel/meshbody.ts).
    if (isMeshBody(body)) return body;
    const h = Object.freeze({ __brand: "Body" as const });
    real.set(h, body);
    return h;
  };
  const opened = (body: Body): Body => {
    const r = real.get(body) ?? (isMeshBody(body) ? body : undefined);
    if (!r) throw new Error("a body this adapter did not make");
    return r;
  };
  return wrapped(kernel, (request, budget) => exchangeBodies(kernel.run(exchangeBodies(request, opened), budget), handle));
}
