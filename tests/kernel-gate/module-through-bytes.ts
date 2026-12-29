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

import type { Body, GeometryKernel } from "../../src/kernel/types.js";
import { MODULE_METHODS, type ModuleKernel, type ModuleMethod } from "../../src/kernel/module.js";
import { isMeshBody } from "../../src/kernel/meshbody.js";
import type { SecondAdapter } from "./adapter.js";
import { carryingOf } from "./carried.js";
import { disturbance, openModule } from "./module.js";

const isBody = (x: unknown): x is Body => typeof x === "object" && x !== null && (x as Body).__brand === "Body" && !isMeshBody(x as Body);

/** Every body in a value, exchanged by `f`. */
function bodies(x: unknown, f: (b: Body) => Body): unknown {
  if (isBody(x)) return f(x);
  if (Array.isArray(x)) return x.map((v) => bodies(v, f));
  if (typeof x !== "object" || x === null || isMeshBody(x as Body) || ArrayBuffer.isView(x)) return x;
  return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, bodies(v, f)]));
}

/** `kernel` with the module's methods as said above. */
export function throughBytes(kernel: ModuleKernel): Partial<GeometryKernel> {
  const inputs = process.env.NUOCAD_KERNEL_INPUTS === "1", written = new WeakMap<Body, Uint8Array>();
  const readBack = (b: Body): Body => {
    if (!inputs) return kernel.readBodies(kernel.writeBodies([b]))[0]!;
    written.set(b, kernel.writeBodies([b]));
    return b;
  };
  const check = (method: string, args: readonly unknown[]) => {
    bodies(args, (b) => {
      const was = written.get(b), now = kernel.writeBodies([b]);
      written.set(b, now);
      const at = was ? was.findIndex((v, i) => v !== now[i]) : -1;
      if (was && (at >= 0 || was.length !== now.length)) throw new Error(`${method} changed the bytes of a body it was given (${was.length} bytes, now ${now.length}; the first that differs is ${at}: ${was[at]}, now ${now[at]})`);
      return b;
    });
  };
  /** A body handed over from the other adapter comes here for the first time. */
  const note = (args: readonly unknown[]) => bodies(args, (b) => {
    if (!written.has(b)) written.set(b, kernel.writeBodies([b]));
    return b;
  });
  const method = (m: ModuleMethod) => (...args: unknown[]) => {
    if (inputs) note(args);
    try {
      return bodies((kernel[m] as (...a: unknown[]) => unknown)(...args), readBack);
    } finally {
      if (inputs) check(m, args);
    }
  };
  return Object.fromEntries(MODULE_METHODS.map((m) => [m, method(m)])) as Partial<GeometryKernel>;
}

export async function openAdapter(): Promise<SecondAdapter> {
  const kernel = await openModule();
  return { name: `NuoCAD's kernel module ${kernel.instance.build.id}, bodies as bytes`, methods: MODULE_METHODS, kernel: throughBytes(kernel), disturb: disturbance(kernel), carrying: carryingOf(kernel) };
}
