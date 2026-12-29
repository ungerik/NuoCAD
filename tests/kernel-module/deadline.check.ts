// A boolean and a shell that are asked to stop at a deadline, and the session after it.

import { describe, expect, it } from "vitest";
import type { BooleanResult, Failure } from "../../src/kernel/generated/api.js";
import { holedPlates, MODULE_FOLDER, openModule } from "./module.js";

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
      const r = kernel.request({ op: "writeBodies", bodies: [body] });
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
    // A run on a busy machine can end before a deadline taken from the runs above: a shorter one then stops the next.
    const stoppedBy = (deadlineMs: number): Failure => {
      const r = kernel.request(join, { deadlineMs });
      if (!r.ok) return r.failure;
      if (deadlineMs <= 0) throw new Error(`a deadline of ${deadlineMs} ms stopped nothing`);
      const { session, serial } = (r.value as BooleanResult).body!;
      kernel.instance.release(session, serial);
      return stoppedBy(Math.floor(deadlineMs / 2));
    };
    // One already past, then in the middle of OCCT's own work and in the checks and names after it, however fast the build
    // and the machine are.
    for (const deadlineMs of [-5, 0, 0.1 * took, 0.3 * took, 0.6 * took].map(Math.floor)) {
      const f = stoppedBy(deadlineMs);
      expect(f.kind).toMatchObject({ type: "stopped" });
      // Wherever it stopped, between two calls of OCCT too.
      expect(f).toMatchObject({ operation: "boolean", input: "join of 1 target and 1 tool(s)" });
      expect(f.detail).toMatch(/^stopped at the deadline, after \d+ ms, during /);
      expect(answer()).toEqual(before);
    }
    expect(inputs()).toEqual(bytes);
    const whole = kernel.request(small.join, { deadlineMs: 60_000 });
    expect(whole.ok && whole.spent.asked).toBeGreaterThan(0);
  });

  it("stops a long shell, and leaves its body as it was", async () => {
    const kernel = await openModule(), { a: body } = holedPlates(kernel, FEW);
    const shell = { op: "shell", body, open: [], options: { thickness: 0.5, direction: "inside", tangentChain: false } } as const;
    const bytes = () => {
      const r = kernel.request({ op: "writeBodies", bodies: [body] });
      return r.ok ? [...r.value] : null;
    };
    const before = bytes(), t0 = performance.now();
    expect(kernel.request(shell).ok).toBe(true);
    // Halved until it stops one: the first run is the slowest.
    let failure: Failure | null = null;
    for (let deadlineMs = Math.floor((performance.now() - t0) / 2); !failure; deadlineMs = Math.floor(deadlineMs / 2)) {
      const r = kernel.request(shell, { deadlineMs });
      if (!r.ok && r.failure.kind.type === "stopped") failure = r.failure;
      else if (deadlineMs <= 0) throw new Error("no deadline stopped the shell");
    }
    expect(failure.detail).toMatch(/^stopped at the deadline, after \d+ ms, during /);
    expect(bytes()).toEqual(before);
  });
});
