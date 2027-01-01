// Sweeps, revolves, lofts and wraps that make solids: the third family of step KM2 (solids.ts says of which plan).

import type { FAMILIES } from "../../../src/kernel/generated/api.js";
import { made, type Rules } from "../compare.js";

type Family = (typeof FAMILIES)["sweeps"][number];

export const SWEEPS: Rules<Family> = {
  sweep: made,
  sweepPath: made,
  checkSweep: (c, a, b) => c.like("what is wrong with it", a, b),
  screwSweep: made,
  revolve: made,
  revolveProfiles: made,
  loftProfiles: (c, a, b) => {
    made(c, a, b);
    c.exact("whether its walls cross", a.crosses, b.crosses);
  },
  wrap: made,
};
