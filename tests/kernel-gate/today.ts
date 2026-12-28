// Today's adapter as a second one, to check the harness with (tests/kernel-gate.test.ts) and to run beside itself on the
// whole frozen set. Its bodies are handles that say nothing of what is behind them, as a body of the new kernel module
// will be: a test or a piece of the app that looks inside one is found.

import { getOC } from "replicad";
import { isMeshBody } from "../../src/kernel/meshbody.js";
import { initReplicadKernel, type OcctSource } from "../../src/kernel/replicad.js";
import type { Body, GeometryKernel } from "../../src/kernel/types.js";
import type { SecondAdapter } from "./adapter.js";
import { exchangeBodies } from "./bodies.js";
import { partsOf, type Carrying } from "./carried.js";
import { SLICE, type Method } from "./methods.js";

/** `kernel` with its bodies behind handles. */
export const behindHandles = (kernel: GeometryKernel, methods: readonly Method[] = SLICE): Partial<GeometryKernel> => handled(kernel, methods).kernel;

/** The same, and what takes bodies of `kernel` over: each is the body it was, behind a handle. */
export function handled(kernel: GeometryKernel, methods: readonly Method[]): { readonly kernel: Partial<GeometryKernel>; readonly carrying: Carrying } {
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
  return {
    kernel: Object.fromEntries(methods.map((m) => [m, (...args: unknown[]) => exchangeBodies(f[m].apply(kernel, exchangeBodies(args, opened)), handle)])),
    carrying: { take: (bodies) => bodies.map(handle), parts: (bodies) => partsOf(bodies.map(opened)) },
  };
}

/** Lists of points of changing lengths in OCCT's own memory, some kept for a while: the next shape lands elsewhere. */
export function disturbance(): () => void {
  type Points = { delete(): void };
  const o = getOC() as unknown as { NCollection_Array1_gp_Pnt: new (first: number, last: number) => Points };
  const kept: Points[] = [];
  let seed = 1;
  const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  return () => {
    for (let i = 0; i < 3 + next(6); i++) kept.push(new o.NCollection_Array1_gp_Pnt(1, 1 + next(400)));
    while (kept.length > 60) kept.splice(next(kept.length), 1)[0]!.delete();
  };
}

/** The least that crosses into today's module: a coordinate read from a point already there. */
export function emptyCall(): () => void {
  const o = getOC() as unknown as { gp_Pnt: new (x: number, y: number, z: number) => { X(): number } };
  const point = new o.gp_Pnt(0, 0, 0);
  return () => void point.X();
}

export async function openAdapter(occt?: OcctSource): Promise<SecondAdapter> {
  const { kernel, carrying } = handled(await initReplicadKernel(occt), SLICE);
  return { name: "today's adapter once more", methods: SLICE, kernel, carrying, disturb: disturbance(), emptyCall: emptyCall() };
}
