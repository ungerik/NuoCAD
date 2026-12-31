// What a fairing may be asked for (src/kernel/fair.ts), after solidcraft's FairOptions::checked at b01cd951
// (crates/kernel-solidcore/src/fair.rs). The fairing itself is tested in kernel/geom/src/fair.rs, and on surfaces in
// tests/surface-fair.test.ts.

import { describe, expect, it } from "vitest";
import { fairOptionsError, MAX_FAIR_ITERATIONS } from "../src/kernel/fair.js";
import type { FairOptions } from "../src/kernel/types.js";

describe("the options of a fairing", () => {
  const refused = (more: Partial<FairOptions>) => fairOptionsError({ strength: 1, iterations: 4, keepEdges: false, tolerance: 10, ...more });

  it("are taken within their limits, and refused by name past them", () => {
    for (const fine of [{}, { strength: 1e-3 }, { iterations: 1 }, { iterations: MAX_FAIR_ITERATIONS }, { tolerance: 1e-6 }]) expect(refused(fine)).toBeNull();
    for (const strength of [0, -0.5, 1.5, NaN, Infinity]) expect(refused({ strength })).toMatch(/strength/);
    for (const iterations of [0, MAX_FAIR_ITERATIONS + 1, 2.5]) expect(refused({ iterations })).toMatch(/iterations/);
    for (const tolerance of [0, -1, NaN, Infinity]) expect(refused({ tolerance })).toMatch(/tolerance/);
  });
});
