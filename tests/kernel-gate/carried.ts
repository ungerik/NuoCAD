// Bodies of today's adapter handed over to the second one (pair.ts): while only some methods run on both, a call can be
// given a body that a method made which the second adapter does not have yet. The bytes are OCCT's own binary format, which
// both builds of OCCT read alike.
//
// Two bodies can hold the same face, as a part and what a cut left of it do, and some answers depend on that. So what
// bodies share has to be shared on the other side too: bodies that go over together go in one compound, and how many
// parts they have together is what the two sides are compared by.

import { getOC } from "replicad";
import type { ModuleKernel } from "../../src/kernel/module.js";
import { KernelFailure, type Body } from "../../src/kernel/types.js";

export interface Carrying {
  /** Bodies of its own from today's, in their order; what those share, its bodies share. `bytes` gives them in OCCT's
   *  binary format, as the parts of one compound. */
  take(bodies: readonly Body[], bytes: () => Uint8Array): Body[];
  /** How many distinct parts (solids, shells, faces, edges and so on) bodies of its own have together. */
  parts(bodies: readonly Body[]): number;
  /** Whether a refusal says that the adapter does not have what the call needs yet: such a call is left to today's. */
  lacks?(thrown: unknown): boolean;
}

interface Occt {
  readonly TopoDS_Builder: new () => { MakeCompound(c: unknown): void; Add(to: unknown, part: unknown): void; delete(): void };
  readonly TopoDS_Compound: new () => { delete(): void };
  readonly Message_ProgressRange: new () => { delete(): void };
  readonly BinTools: { Write(shape: unknown, file: string, range: unknown): boolean };
  readonly FS: { readFile(file: string): Uint8Array; unlink(file: string): void };
}

/** Bodies of today's adapter as the parts of one compound, in OCCT's binary format. */
export function bytesOf(bodies: readonly Body[]): Uint8Array {
  const file = "carried.bin", o = getOC() as unknown as Occt, builder = new o.TopoDS_Builder(), compound = new o.TopoDS_Compound(), range = new o.Message_ProgressRange();
  try {
    builder.MakeCompound(compound);
    for (const b of bodies) builder.Add(compound, (b as unknown as { shape: { wrapped: unknown } }).shape.wrapped);
    if (!o.BinTools.Write(compound, file, range)) throw new Error("OCCT could not write the bodies");
    const bytes = Uint8Array.from(o.FS.readFile(file));
    // It lies in the instance's memory.
    o.FS.unlink(file);
    return bytes;
  } finally {
    for (const x of [range, compound, builder]) x.delete();
  }
}

/** How many distinct parts such bytes hold. */
export function partsIn(bytes: Uint8Array): number {
  const mark = new TextEncoder().encode("\nTShapes ");
  let at = 0;
  while (at < bytes.length && !mark.every((c, i) => bytes[at + i] === c)) at++;
  const count = Number.parseInt(new TextDecoder().decode(bytes.subarray(at + mark.length, at + mark.length + 12)), 10);
  if (!Number.isInteger(count)) throw new Error("the bytes are not OCCT's binary format");
  return count;
}

/** The same of today's bodies; the compound round them is no part. */
export const partsOf = (bodies: readonly Body[]): number => partsIn(bytesOf(bodies)) - 1;

/** The kernel module takes them as bytes. */
export const carryingOf = (kernel: ModuleKernel): Carrying => ({
  take: (_, bytes) => kernel.readBodies(bytes(), { apart: true }),
  parts: (bodies) => partsIn(kernel.writeBodies(bodies)),
  lacks: (e) => {
    const kind = e instanceof KernelFailure ? e.failure?.kind : undefined;
    return kind?.type === "refused" && kind.refusal === "unsupported";
  },
});
