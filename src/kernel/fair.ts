// What a fairing may be asked for. The fairing itself, which moves the inner control points of a face to the least-bending
// shape, is in the kernel module (kernel/geom/src/fair.rs).

import type { FairOptions } from "./types.js";

/** Most fairing steps one run takes. */
export const MAX_FAIR_ITERATIONS = 1000;

/** Why these options are refused, or null (solidcraft's FairOptions::checked). */
export function fairOptionsError(o: FairOptions): string | null {
  if (!(Number.isFinite(o.strength) && o.strength > 0 && o.strength <= 1)) return `the fairing strength ${o.strength} must be greater than 0 and at most 1`;
  if (!(Number.isInteger(o.iterations) && o.iterations >= 1 && o.iterations <= MAX_FAIR_ITERATIONS)) return `${o.iterations} fairing iterations (1 to ${MAX_FAIR_ITERATIONS})`;
  if (!(Number.isFinite(o.tolerance) && o.tolerance > 0)) return `the fairing tolerance ${o.tolerance} must be a positive number of mm`;
  return null;
}
