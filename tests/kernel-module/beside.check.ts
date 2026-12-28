// Cases the frozen set does not hold, on today's adapter and on the module: the names and the refusals have to be the same.

import { describe, expect, it } from "vitest";
import { initReplicadKernel } from "../../src/kernel/replicad.js";
import { KernelFailure, type GeometryKernel, type RoledBody, type Topology } from "../../src/kernel/types.js";
import { meshBody } from "../../src/kernel/meshbody.js";
import type { ModuleMethod } from "../../src/kernel/module.js";
import { at, FLAT } from "./exercise.js";
import { openModule } from "./module.js";

type Slice = Pick<GeometryKernel, ModuleMethod>;
const kernels: readonly Slice[] = [await initReplicadKernel(), await openModule()];

const roled = ({ body, topology }: { body: RoledBody["body"]; topology: Topology }, prefix = ""): RoledBody => ({ body, faceRoles: topology.faces.map((f) => `${prefix}${f.role}`) });
/** What `f` answers on both, or the sentence it ends in. */
const both = (f: (kernel: Slice) => unknown) => kernels.map((k) => {
  try {
    return f(k);
  } catch (e) {
    if (!(e instanceof KernelFailure)) throw e;
    return e.message;
  }
});

describe("beside today's adapter", () => {
  it.each(["join", "cut", "intersect"] as const)("names the faces of a %s of two bodies that share a part of a ring", (operation) => {
    const [today, module] = both((k) => {
      const ring = k.primitive({ kind: "torus", major: 20, minor: 5 }, FLAT), block = k.primitive({ kind: "box", size: [60, 30, 4] }, at([-30, 0, -2]));
      const joined = k.boolean("join", roled(ring), [roled(block, "block:")]);
      const whole = { body: joined.body!, topology: joined.topology };
      // The round leaves the ring's faces as they are, so the two bodies have them in common.
      const corner = whole.topology.edges.find((e) => Math.abs(Math.abs(e.midpoint[0]) - 30) < 1e-6 && Math.abs(e.midpoint[1] - 30) < 1e-6 && Math.abs(e.midpoint[2]) < 1e-6)!;
      const rounded = k.fillet(whole.body, [corner.midpoint], 3);
      const { topology, pieces } = k.boolean(operation, roled(rounded, "a:"), [roled(whole, "b:")]);
      return { pieces, names: topology.faces.map((f) => [f.role, f.also ?? []]) };
    });
    expect(module).toEqual(today);
  });

  it("refuses a midpoint that is no place, and a face that is none, in the same words", () => {
    const asked: ((k: Slice, box: RoledBody["body"]) => unknown)[] = [
      (k, box) => k.fillet(box, [[Number.NaN, 0, 5]], 1).topology,
      (k, box) => k.fillet(box, [[0, 0, 5], [Infinity, 0, 5]], 1).topology,
      (k, box) => k.facesShare(box, -1, box, 0),
      (k, box) => k.facesShare(box, 0, box, 1.5),
      (k, box) => k.faceStays(box, 0, box, 6, []),
      (k, box) => k.faceStays(box, 0, box, 0, [{ body: box, faces: [Number.NaN] }]),
      (k, box) => k.boolean("cut", { body: box, faceRoles: [] }, []),
      (k) => k.readStep(new Uint8Array(), "z"),
      // Two things wrong: the same one is named.
      (k) => k.boolean("cut", { body: meshBody({ positions: [], indices: [] } as never), faceRoles: [] }, []),
      (k) => k.readStep(new Uint8Array(), "x" as never),
    ];
    for (const ask of asked) {
      const [today, module] = both((k) => ask(k, k.primitive({ kind: "box", size: [10, 10, 10] }, FLAT).body));
      expect(module, ask.toString()).toEqual(today);
      expect(module).toBeTypeOf("string");
    }
  });
});
