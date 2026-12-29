// Freeing the bodies of a kernel whose memory lies outside JavaScript's: who made them, and which are still wanted
// (docs/kernel-api.md, "Bodies: who holds one, and when it goes").

import type { BodyId } from "./generated/api.js";
import type { Body } from "./types.js";

/** The bodies made for one holder, a runtime's designs, that it has not let go of. */
export interface BodyLedger { readonly live: Map<number, BodyId> }

/** What a kernel offers beside GeometryKernel when its bodies lie outside JavaScript's memory: a holder that says which it
 *  still has. Another holder's bodies, and those made while none was named, are left alone. */
export interface KeepsBodies {
  ledger(): BodyLedger;
  /** Runs `f`; the bodies made meanwhile are entered in `ledger`. */
  madeFor<T>(ledger: BodyLedger, f: () => T): T;
  /** Enters bodies that were made for no holder in `ledger`, whose holder has them now. */
  takeOver(ledger: BodyLedger, bodies: ReadonlySet<Body>): void;
  /** Frees the ledger's bodies that are not in `held`, and says how many. */
  letGo(ledger: BodyLedger, held: ReadonlySet<Body>): number;
}

/** `kernel` as one that keeps its bodies until it is told, or null: today's adapter leaves it to the finalizers, and a
 *  LateKernel is none until it has loaded. */
export const keepsBodies = (kernel: object): KeepsBodies | null => ("letGo" in kernel ? (kernel as KeepsBodies) : null);
