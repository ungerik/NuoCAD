// What the checks in this folder share. They run by scripts/kernel/lane-occt.sh, which builds the module first, and not
// with the ordinary tests, which need no kernel module: hence `.check.ts`.

import fs from "node:fs";
import path from "node:path";
import { moduleFiles, openModule } from "../kernel-gate/module.js";
import { FLAT, plate } from "./exercise.js";
import type { ModuleKernel } from "../../src/kernel/module.js";
import type { BodyId, Failure, Request, RoledBody } from "../../src/kernel/generated/api.js";
import { KernelFailure, type Body } from "../../src/kernel/types.js";

export { MODULE_FOLDER } from "../kernel-gate/module.js";
export { moduleFiles, openModule };
export const STEP_FILE = path.resolve(import.meta.dirname, "../fixtures/step/cylinder_twice.step");
export const stepFile = (): Uint8Array => new Uint8Array(fs.readFileSync(STEP_FILE));

/** A body that no operation makes, from bodies/ (what they are: bodies/README.md). */
export const savedBody = (kernel: ModuleKernel, name: string): Body => kernel.readBodies(new Uint8Array(fs.readFileSync(path.join(import.meta.dirname, "bodies", `${name}.bin`))), { apart: true })[0]!;

/** How many distinct parts (solids, shells, faces, edges and so on) bodies in OCCT's binary format hold. */
export function partsIn(bytes: Uint8Array): number {
  const mark = new TextEncoder().encode("\nTShapes ");
  let at = 0;
  while (at < bytes.length && !mark.every((c, i) => bytes[at + i] === c)) at++;
  const count = Number.parseInt(new TextDecoder().decode(bytes.subarray(at + mark.length, at + mark.length + 12)), 10);
  if (!Number.isInteger(count)) throw new Error("the bytes are not OCCT's binary format");
  return count;
}

/** The sentence `f` is refused with. */
export function refusalOf(f: () => unknown): string {
  try {
    f();
  } catch (e) {
    if (e instanceof KernelFailure) return e.message;
    throw e;
  }
  throw new Error("it was not refused");
}

/** The failure a request ends in. */
export function failureOf(kernel: ModuleKernel, request: Request, budget = {}): Failure {
  const r = kernel.request(request, budget);
  if (r.ok) throw new Error(`${request.op} did not fail`);
  return r.failure;
}

/** Two plates of `n` × `n` holes each, one turned against the other: a boolean of many seconds. */
export function holedPlates(kernel: ModuleKernel, n: number): { readonly a: BodyId; readonly b: BodyId; readonly join: Request } {
  const made = [0, 1].map((k) => {
    const holes = Array.from({ length: n * n }, (_, i) => [5 + 10 * (i % n) + 3 * k, 5 + 10 * Math.floor(i / n) + 3 * k, 2.2] as const);
    const r = kernel.request({ op: "extrude", profiles: [plate(10 * n + 3, 10 * n + 3, holes)], frame: { ...FLAT, origin: [0, 0, 5 * k] }, extent: { type: "distance", distance: 10, direction: "positive" } });
    if (!r.ok) throw new Error(r.failure.detail);
    return r.value;
  });
  const roled = (k: number): RoledBody => ({ body: made[k]!.body, faceRoles: made[k]!.topology.faces.map((f) => f.role) });
  const a = roled(0), b = roled(1);
  return { a: a.body, b: b.body, join: { op: "boolean", operation: "join", target: a, tools: [b] } };
}
