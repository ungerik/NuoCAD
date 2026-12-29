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

  // A box of 40 × 30 × 20 on each, its faces in the order the kernel has them.
  const box = (k: Slice) => k.primitive({ kind: "box", size: [40, 30, 20] }, FLAT);
  type Box = ReturnType<typeof box>;
  const face = ({ topology }: Box, role: string) => topology.faces.find((f) => f.role === role)!.index;
  const size = { distance: 2, distance2: null, angle: null, flip: false, corner: "mitre" } as const;
  const walls = { thickness: 2, direction: "inside", tangentChain: false } as const;
  const level = { origin: [0, 0, 0], normal: [0, 0, 1] } as const;
  const all = (b: Box) => b.topology.faces.map((f) => f.index);
  const sheet = (k: Slice, b: Box) => k.offsetFaces(b, [face(b, "+z")], 1, 1e-4, false, false);

  it.each<[string, (k: Slice, b: Box) => unknown]>([
    ["a chamfer of no edge", (k, b) => k.chamfer(b.body, [], size)],
    ["a chamfer where no edge is", (k, b) => k.chamfer(b.body, [[1, 1, 1]], size)],
    ["a chamfer of no length", (k, b) => k.chamfer(b.body, "all", { ...size, distance: 0 })],
    ["a chamfer whose length is no number", (k, b) => k.chamfer(b.body, "all", { ...size, distance: NaN })],
    ["a chamfer whose second length is no number", (k, b) => k.chamfer(b.body, "all", { ...size, distance2: Infinity })],
    ["a chamfer at half a turn", (k, b) => k.chamfer(b.body, "all", { ...size, angle: Math.PI })],
    ["a chamfer at an angle that is no number", (k, b) => k.chamfer(b.body, "all", { ...size, angle: NaN })],
    ["a chamfer larger than the body", (k, b) => k.chamfer(b.body, "all", { ...size, distance: 25 })],
    ["a full round of one face three times", (k, b) => k.fullRound(b.body, [0, 0, 0])],
    ["a full round of a face the body lacks", (k, b) => k.fullRound(b.body, [0, 1, 99])],
    ["a shell with every face open", (k, b) => k.shell(b.body, all(b), walls)],
    ["a shell of a face the body lacks", (k, b) => k.shell(b.body, [7], walls)],
    ["a shell without a thickness", (k, b) => k.shell(b.body, [], { ...walls, thickness: 0 })],
    ["a shell whose thickness is no number", (k, b) => k.shell(b.body, [], { ...walls, thickness: NaN })],
    ["a shell that fills the body", (k, b) => k.shell(b.body, [], { ...walls, thickness: 10 })],
    ["a shell of a sheet", (k, b) => k.shell(sheet(k, b).body, [], walls)],
    ["a draft too steep", (k, b) => k.draftFaces(b.body, b.topology, [{ index: face(b, "+x"), pull: [0, 0, 1] }], level, 89.9)],
    ["a draft of a face square to its pull", (k, b) => k.draftFaces(b.body, b.topology, [{ index: face(b, "+z"), pull: [0, 0, 1] }], level, 5)],
    ["an offset of no face", (k, b) => k.offsetFaces(b, [], 1, 1e-4, false, false)],
    ["an offset of a face the body lacks", (k, b) => k.offsetFaces(b, [6], 1, 1e-4, false, false)],
    ["an offset by what is no number", (k, b) => k.offsetFaces(b, [0], NaN, 1e-4, false, false)],
    ["an offset too far", (k, b) => k.offsetFaces(b, [0], 1e8, 1e-4, false, false)],
    ["an offset without a tolerance", (k, b) => k.offsetFaces(b, [0], 1, 0, false, false)],
    ["an offset that folds a round", (k) => {
      const pin = k.primitive({ kind: "cylinder", radius: 3, height: 10 }, FLAT);
      return k.offsetFaces(pin, [pin.topology.faces.find((f) => f.role === "side")!.index], -3, 1e-4, false, false);
    }],
    ["a solid thickened", (k, b) => k.thicken(b.body, 1, false, b.topology)],
    ["a sheet thickened by nothing", (k, b) => {
      const s = sheet(k, b);
      return k.thicken(s.body, 0, false, s.topology);
    }],
    ["a sheet thickened by what is no number", (k, b) => {
      const s = sheet(k, b);
      return k.thicken(s.body, Infinity, true, s.topology);
    }],
  ])("refuses %s in the same words", (_, ask) => {
    const [today, module] = both((k) => ask(k, box(k)));
    expect(module).toEqual(today);
    expect(module).toBeTypeOf("string");
  });

  it("offsets by nothing and by a distance, open and closed, with the same names", () => {
    const [today, module] = both((k) => {
      const b = box(k);
      return [0, 2, -2].flatMap((distance) => [true, false].map((solid) => k.offsetFaces(b, all(b), distance, 1e-4, true, solid).topology.faces.map((f) => [f.role, f.center])));
    });
    expect(module).toEqual(today);
    expect(module).toHaveLength(6);
  });
});
