// How often a fillet calls OCCT, which decides how long it takes on a body of many holes: the counts of
// tests/fillet-features.test.ts, from the module's own record of its calls instead of a watched OCCT.

import { describe, expect, it } from "vitest";
import type { Vec3 } from "../../src/kernel/types.js";
import { at, FLAT, plate, roled } from "./exercise.js";
import { MODULE_FOLDER, openModule } from "./module.js";

const kernel = await openModule();

// The address sanitizer makes a fillet about a hundred times slower. The calls are as many in every build.
const HOLES = MODULE_FOLDER.endsWith("-asan") ? [4, 8, 12] : [16, 34, 52];

/** The calls of the last operation, those of one function in a row taken as one. */
const calls = () => kernel.instance.debugArea()!.calls.at(-1)!.order;

describe("how often a fillet calls OCCT", () => {
  it.each([
    ["beside a hole under the round", (k: number) => [6 + 6 * (k % 8), 20 + 6 * Math.floor(k / 8), 1.5], 20],
    ["that the round takes whole", (k: number) => [3 + 3 * (k % 18), 1 + 1.5 * Math.floor(k / 18), 0.5], 0.5],
    ["half of which the round takes whole", (k: number) => [2 + Math.floor(k / 2) * 2, k % 2 ? 22 : 2, 0.5], 0.5],
  ] as const)("grows with a plate's holes %s, not with their square", (_, place, depth) => {
    const counted = (holes: number): number => {
      const block = kernel.take({ op: "extrude", profiles: [plate(60, 80, [])], frame: FLAT, extent: { type: "distance", distance: 20, direction: "positive" } });
      const circles = Array.from({ length: holes }, (_, k) => place(k) as unknown as readonly [number, number, number]);
      if (depth === 20) circles.push([30, 8, 2]);
      const pins = circles.map(([x, y, r]) => kernel.take({ op: "primitive", solid: { kind: "cylinder", radius: r, height: depth + 1 }, frame: at([x, y, 20 - depth]) }));
      const cut = kernel.take({ op: "boolean", operation: "cut", target: roled(block), tools: pins.map((p, k) => roled(p, `${k}:`)) });
      const front: Vec3 = [30, 0, 20];
      kernel.take({ op: "fillet", body: cut.body!, edges: [front], radius: 12 });
      return calls();
    };
    // As many holes more cost the same on a small plate as on a larger one.
    const [few, some, many] = HOLES.map(counted) as [number, number, number];
    expect(some).toBeGreaterThan(few);
    expect(many - some).toBeLessThan(1.05 * (some - few));
  });

  it("stays in proportion to the balls that the round cuts into", () => {
    const pin = kernel.take({ op: "primitive", solid: { kind: "cylinder", radius: 20, height: 20 }, frame: FLAT });
    const balls = [18, -18].map((x) => kernel.take({ op: "primitive", solid: { kind: "sphere", radius: 2.5 }, frame: at([x, 0, 13.5]) }));
    const made = kernel.take({ op: "boolean", operation: "join", target: { body: pin.body, faceRoles: ["side", "bottom", "top"] }, tools: balls.map(({ body }, k) => ({ body, faceRoles: [`ball${k}`] })) });
    const rim = made.topology.edges.filter((e) => Math.abs(e.midpoint[2] - 20) < 1e-6).map((e) => e.midpoint);
    kernel.take({ op: "fillet", body: made.body!, edges: rim, radius: 6 });
    // The kernel hands back the edge where a ball meets the pin, or the round, as a spline of up to 200 spans, and a look
    // at each of them would take many times as many.
    expect(calls()).toBeLessThan(3000);
  });
});
