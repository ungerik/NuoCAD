// Bodies as bytes: what they share, and which bytes are refused.

import { describe, expect, it } from "vitest";
import { at, FLAT, roled } from "./exercise.js";
import { openModule, partsIn } from "./module.js";
import type { Body } from "../../src/kernel/types.js";

describe("bodies written and read again", () => {
  it("share the parts they shared, a solid with the group it is in too", async () => {
    const kernel = await openModule(), other = await openModule();
    const box = kernel.take({ op: "primitive", solid: { kind: "box", size: [30, 20, 10] }, frame: FLAT }), pin = kernel.take({ op: "primitive", solid: { kind: "cylinder", radius: 4, height: 30 }, frame: at([15, 10, -5]) });
    const slab = kernel.take({ op: "primitive", solid: { kind: "box", size: [2, 40, 40] }, frame: at([4, -5, -5]) });
    const cut = kernel.take({ op: "boolean", operation: "cut", target: roled(box), tools: [roled(pin), roled(slab)] }), [lump] = kernel.take({ op: "lumps", body: cut.body! });
    const alone = (bodies: readonly Body[]) => bodies.reduce((n, b) => n + partsIn(kernel.writeBodies([b])), 0);
    for (const bodies of [[cut.body!, box.body], [cut.body!, lump!], [lump!, cut.body!, box.body]]) {
      const bytes = kernel.writeBodies(bodies), read = other.readBodies(bytes);
      expect(partsIn(bytes)).toBeLessThan(alone(bodies));
      expect(read.length).toBe(bodies.length);
      expect(partsIn(other.writeBodies(read))).toBe(partsIn(bytes));
      read.forEach((b, i) => expect(other.take({ op: "measure", body: b }).volume_mm3).toBeCloseTo(kernel.take({ op: "measure", body: bodies[i]! }).volume_mm3!, 9));
    }
    // Several bodies side by side are no compound.
    expect(() => kernel.readBodies(kernel.writeBodies([box.body, pin.body]), { apart: true })).toThrow("the bytes hold more than one shape");
    // A solid's parts are shells, without its volume.
    expect(() => kernel.readBodies(kernel.writeBodies([box.body]), { apart: true })).toThrow("the bytes hold one body and no group of them");
  });
});
