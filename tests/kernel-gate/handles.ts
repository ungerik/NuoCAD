// An adapter's bodies behind handles that say nothing of what is behind them, as the bodies of another kernel would be: a
// piece of the harness or of the app that looks inside one is found (tests/kernel-gate.test.ts).

import { isMeshBody } from "../../src/kernel/meshbody.js";
import type { Body, GeometryKernel } from "../../src/kernel/types.js";
import { exchangeBodies } from "./bodies.js";
import { SLICE, type Method } from "./methods.js";

/** `kernel` with its bodies behind handles. */
export function behindHandles(kernel: GeometryKernel, methods: readonly Method[] = SLICE): Partial<GeometryKernel> {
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
  const f = kernel as unknown as Record<Method, (...args: unknown[]) => unknown>;
  return Object.fromEntries(methods.map((m) => [m, (...args: unknown[]) => exchangeBodies(f[m].apply(kernel, exchangeBodies(args, opened)), handle)]));
}
