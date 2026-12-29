// Bodies the module cannot make itself yet: it takes them over from today's adapter (tests/kernel-gate/carried.ts), and
// what it does with them is compared.

import path from "node:path";
import { describe, expect, it } from "vitest";
import { bytesOf, partsIn, partsOf } from "../kernel-gate/carried.js";
import { everyCall } from "../kernel-gate/every.js";
import { openSecond } from "../kernel-gate/adapter.js";
import { pair, Watch } from "../kernel-gate/pair.js";
import { load, SESSIONS } from "../sessions-recorded.js";
import { solver } from "../support.js";
import { FLAT, at } from "./exercise.js";
import { openModule, stepFile } from "./module.js";
import { today } from "./today.js";
import { MODULE_METHODS } from "../../src/kernel/module.js";
import type { Body, GeometryKernel, NamedBody, RoledBody } from "../../src/kernel/types.js";
import { replayLog } from "../../src/ops/player.js";

const roled = (x: NamedBody): RoledBody => ({ body: x.body, faceRoles: x.topology.faces.map((f) => f.role) });

describe("bodies the module takes over", () => {
  it("answer as they do in today's adapter, whatever made them", async () => {
    const watch = new Watch(), second = await openSecond("tests/kernel-gate/module.ts");
    everyCall(pair(today, second, watch, { carry: true }) as GeometryKernel, stepFile());
    expect(watch.take()).toBeNull();
    for (const m of MODULE_METHODS) expect(watch.tallies[m]!.calls, m).toBeGreaterThan(0);
  });

  // A pipe with a branch: its mesh has edges that only one of the two faces beside them has points for.
  it("have a line for every edge", { timeout: 600_000 }, async () => {
    const watch = new Watch(), second = await openSecond("tests/kernel-gate/module.ts");
    const k = pair(today, second, watch, { carry: true }), ops = replayLog(k, solver, load(path.join(SESSIONS, "pipes.nuocad")).entries);
    for (const b of ops.displayBodies()) for (const tolerance of [0.1, 0.01]) k.tessellate(b.body, "display", tolerance);
    expect(watch.take()).toBeNull();
    expect(watch.tallies.tessellate!.calls).toBeGreaterThan(1);
  });

  it("share the parts they shared, a solid with the group it is in too", async () => {
    const kernel = await openModule();
    const box = today.primitive({ kind: "box", size: [30, 20, 10] }, FLAT), pin = today.primitive({ kind: "cylinder", radius: 4, height: 30 }, at([15, 10, -5]));
    const slab = today.primitive({ kind: "box", size: [2, 40, 40] }, at([4, -5, -5]));
    const cut = today.boolean("cut", roled(box), [roled(pin), roled(slab)]), [lump] = today.lumps(cut.body!);
    for (const bodies of [[cut.body!, box.body], [cut.body!, lump!], [lump!, cut.body!, box.body]] as Body[][]) {
      const own = kernel.readBodies(bytesOf(bodies), { apart: true });
      expect(own.length).toBe(bodies.length);
      expect(partsIn(kernel.writeBodies(own))).toBe(partsOf(bodies));
      // And once more through the module's own bytes.
      expect(partsIn(kernel.writeBodies(kernel.readBodies(kernel.writeBodies(own))))).toBe(partsOf(bodies));
      own.forEach((b, i) => expect(kernel.measure(b).volume_mm3).toBeCloseTo(today.measure(bodies[i]!).volume_mm3!, 6));
    }
    // Several bodies side by side are no compound.
    expect(() => kernel.readBodies(kernel.writeBodies(kernel.readBodies(bytesOf([box.body, pin.body]), { apart: true })), { apart: true })).toThrow("the bytes hold more than one shape");
    // A solid's parts are shells, without its volume.
    expect(() => kernel.readBodies(kernel.writeBodies([kernel.primitive({ kind: "box", size: [1, 1, 1] }, FLAT).body]), { apart: true })).toThrow("the bytes hold one body and no group of them");
  });
});
