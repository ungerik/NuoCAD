// What a kernel can say of a failure after the fact: the file that makes the same request fail again
// (docs/kernel-api.md, "Reproduction files").

import type { Failure, Reproduction } from "./generated/api.js";
import type { KernelRequest } from "./kernel.js";

/** What a kernel offers beside Kernel (kernel.ts) when it can write a failure down. */
export interface Reports {
  /** Which module it is: a hash over what it was built from. */
  readonly build: string;
  /** The file of `failure`, which `request` gave. Null when it can't be made to fail again by itself: the kernel crashed on
   *  it, which can be the fault of what ran before, or since, so that the bodies the request names are gone; or the request
   *  never reached the module. */
  reproduction(request: KernelRequest, failure: Failure): Reproduction | null;
}

/** `kernel` as one that writes failures down, or null where it does not. */
export const reportsOf = (kernel: object | undefined): Reports | null => (kernel && "reproduction" in kernel ? (kernel as Reports) : null);
