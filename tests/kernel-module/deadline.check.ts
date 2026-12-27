// A boolean that is asked to stop at a deadline, and the session after it.

import { describe, expect, it } from "vitest";
import type { BooleanResult } from "../../src/kernel/generated/api.js";
import { failureOf, holedPlates, MODULE_FOLDER, openModule } from "./module.js";

// The address sanitizer makes a boolean about a hundred times slower.
const [MANY, FEW] = MODULE_FOLDER.endsWith("-asan") ? [2, 1] : [6, 2];

describe("a deadline", () => {
  it("stops a long boolean, and the session builds the same as before", async () => {
    const kernel = await openModule(), { a, b, join } = holedPlates(kernel, MANY);
    const small = holedPlates(kernel, FEW);
    const answer = () => {
      const r = kernel.request(small.join);
      if (!r.ok) throw new Error(r.failure.detail);
      return { ...(r.value as BooleanResult), body: null };
    };
    const inputs = () => [a, b].map((body) => {
      const r = kernel.request({ op: "writeBody", body });
      return r.ok ? [...r.value] : null;
    });
    const before = answer(), bytes = inputs();
    // The first run is the slowest: the engine still optimizes the module's code.
    const took = Math.min(...[1, 2, 3].map(() => {
      const t0 = performance.now(), full = kernel.request(join), ms = performance.now() - t0;
      if (!full.ok) throw new Error(full.failure.detail);
      const { session, serial } = (full.value as BooleanResult).body!;
      kernel.instance.release(session, serial);
      return ms;
    }));
    // In the middle of OCCT's own work and in the checks and names after it, however fast the build and the machine are.
    for (const deadlineMs of [0, 0.1 * took, 0.3 * took, 0.6 * took].map(Math.floor)) {
      const f = failureOf(kernel, join, { deadlineMs });
      expect(f.kind).toMatchObject({ type: "stopped" });
      expect(f.detail).toMatch(/^stopped at the deadline, after \d+ ms, during /);
      expect(answer()).toEqual(before);
    }
    expect(inputs()).toEqual(bytes);
    const whole = kernel.request(small.join, { deadlineMs: 60_000 });
    expect(whole.ok && whole.spent.asked).toBeGreaterThan(0);
  });
});
