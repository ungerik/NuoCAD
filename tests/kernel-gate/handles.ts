// An adapter's bodies behind handles that say nothing of what is behind them, as the bodies of another kernel would be: a
// piece of the harness or of the app that looks inside one is found (tests/kernel-gate.test.ts).

import { isMeshBody } from "../../src/kernel/meshbody.js";
import type { Body, GeometryKernel } from "../../src/kernel/types.js";
import type { AdapterKernel } from "./adapter.js";
import { exchangeBodies } from "./bodies.js";
import { SLICE, type Method } from "./methods.js";
import { methodOf } from "./wrapped.js";

/** `kernel` with its bodies behind handles. */
export function behindHandles(kernel: GeometryKernel, methods: readonly Method[] = SLICE): AdapterKernel {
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
  const behind = Object.fromEntries(methods.map((m) => [m, (...args: unknown[]) => exchangeBodies(methodOf(kernel, m)!(...exchangeBodies(args, opened)), handle)]));
  return { ...behind, memoryBytes: () => kernel.memoryBytes() };
}
