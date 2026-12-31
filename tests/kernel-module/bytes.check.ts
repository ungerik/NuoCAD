// Bodies as bytes: what they share, and which bytes are refused.

import { describe, expect, it } from "vitest";
import { FLAT, at } from "./exercise.js";
import { openModule, partsIn } from "./module.js";
import type { Body, NamedBody, RoledBody } from "../../src/kernel/types.js";

const roled = (x: NamedBody): RoledBody => ({ body: x.body, faceRoles: x.topology.faces.map((f) => f.role) });

describe("bodies written and read again", () => {
  it("share the parts they shared, a solid with the group it is in too", async () => {
    const kernel = await openModule(), other = await openModule();
    const box = kernel.primitive({ kind: "box", size: [30, 20, 10] }, FLAT), pin = kernel.primitive({ kind: "cylinder", radius: 4, height: 30 }, at([15, 10, -5]));
    const slab = kernel.primitive({ kind: "box", size: [2, 40, 40] }, at([4, -5, -5]));
    const cut = kernel.boolean("cut", roled(box), [roled(pin), roled(slab)]), [lump] = kernel.lumps(cut.body!);
    const alone = (bodies: readonly Body[]) => bodies.reduce((n, b) => n + partsIn(kernel.writeBodies([b])), 0);
    for (const bodies of [[cut.body!, box.body], [cut.body!, lump!], [lump!, cut.body!, box.body]]) {
      const bytes = kernel.writeBodies(bodies), read = other.readBodies(bytes);
      expect(partsIn(bytes)).toBeLessThan(alone(bodies));
      expect(read.length).toBe(bodies.length);
      expect(partsIn(other.writeBodies(read))).toBe(partsIn(bytes));
      read.forEach((b, i) => expect(other.measure(b).volume_mm3).toBeCloseTo(kernel.measure(bodies[i]!).volume_mm3!, 9));
    }
    // Several bodies side by side are no compound.
    expect(() => kernel.readBodies(kernel.writeBodies([box.body, pin.body]), { apart: true })).toThrow("the bytes hold more than one shape");
    // A solid's parts are shells, without its volume.
    expect(() => kernel.readBodies(kernel.writeBodies([box.body]), { apart: true })).toThrow("the bytes hold one body and no group of them");
  });
});
