// NuoCAD's kernel module with every body sent through bytes: each body an operation returns is written with OCCT's binary
// writer, dropped, and read back before anything uses it, so no two bodies share a part any more. For the gate's ninth
// measurement (docs/plans/2026-12-27-occt-kernel-module.md, "KM0 in more detail"):
//
//   bun scripts/kernel/compare.ts --second tests/kernel-gate/module-through-bytes.ts
//
// Two tests of the set differ then (docs/kernel-gate-km0.md, "Bodies as bytes"), so the kernel's lane does not run it.
//
// With NUOCAD_KERNEL_INPUTS=1 the bodies stay as they are, and each operation is checked instead for what it does to the bodies it
// is given: it fails when their bytes are others after it.

import type { Body } from "../../src/kernel/types.js";
import type { KernelRequest } from "../../src/kernel/kernel.js";
import type { ModuleKernel } from "../../src/kernel/module.js";
import { OPS } from "../../src/kernel/operations.js";
import { isMeshBody } from "../../src/kernel/meshbody.js";
import type { SecondAdapter } from "./adapter.js";
import { exchangeBodies } from "./bodies.js";
import { disturbance, openModule } from "./module.js";
import { wrapped } from "./wrapped.js";

/** Every exact body in a value, exchanged by `f`: a mesh body is no kernel's. */
const exactBodies = <T>(x: T, f: (b: Body) => Body): T => exchangeBodies(x, (b) => (isMeshBody(b) ? b : f(b)));

/** `kernel` as said above. */
export function throughBytes(kernel: ModuleKernel): ModuleKernel {
  const inputs = process.env.NUOCAD_KERNEL_INPUTS === "1", written = new WeakMap<Body, Uint8Array>();
  const readBack = (b: Body): Body => {
    if (!inputs) return kernel.readBodies(kernel.writeBodies([b]))[0]!;
    written.set(b, kernel.writeBodies([b]));
    return b;
  };
  const check = (request: KernelRequest) => {
    exactBodies(request, (b) => {
      const was = written.get(b), now = kernel.writeBodies([b]);
      written.set(b, now);
      const at = was ? was.findIndex((v, i) => v !== now[i]) : -1;
      if (was && (at >= 0 || was.length !== now.length)) throw new Error(`${request.op} changed the bytes of a body it was given (${was.length} bytes, now ${now.length}; the first that differs is ${at}: ${was[at]}, now ${now[at]})`);
      return b;
    });
  };
  return wrapped(kernel, (request, budget) => {
    try {
      return exactBodies(kernel.run(request, budget), readBack);
    } finally {
      if (inputs) check(request);
    }
  });
}

export async function openAdapter(): Promise<SecondAdapter> {
  const kernel = await openModule();
  return { name: `NuoCAD's kernel module ${kernel.instance.build.id}, bodies as bytes`, ops: OPS, kernel: throughBytes(kernel), disturb: disturbance(kernel) };
}
