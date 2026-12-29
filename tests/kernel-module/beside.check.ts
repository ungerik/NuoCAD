// Cases the frozen set does not hold, on today's adapter and on the module: the names and the refusals have to be the same.

import { describe, expect, it } from "vitest";
import { drawRectangle, type Sketch } from "replicad";
import { initReplicadKernel } from "../../src/kernel/replicad.js";
import { KernelFailure, type GeometryKernel, type RoledBody, type Topology, type Vec3 } from "../../src/kernel/types.js";
import { meshBody } from "../../src/kernel/meshbody.js";
import type { ModuleMethod } from "../../src/kernel/module.js";
import { at, FLAT } from "./exercise.js";
import { bytesOf } from "../kernel-gate/carried.js";
import { openModule } from "./module.js";

type Slice = Pick<GeometryKernel, ModuleMethod>;
const own = await openModule();
const kernels: readonly Slice[] = [await initReplicadKernel(), own];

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

// What tests/tessellation.test.ts and tests/stl-export.test.ts make by hand round a replicad shape, asked for through the
// interface: those tests go with today's adapter (tests/kernel-gate/test-kinds.ts).
describe("a mesh for printing", () => {
  const box = (k: Slice, min: Vec3, max: Vec3) => k.primitive({ kind: "box", size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]] }, at(min));
  const joined = (k: Slice, a: ReturnType<Slice["primitive"]>, b: ReturnType<Slice["primitive"]>) => k.boolean("join", roled(a), [roled(b, "b:")]).body!;

  it("is refused for two boxes joined at an edge, whose faces meet four at it", () => {
    const [today, module] = both((k) => k.tessellate(joined(k, box(k, [0, 0, 0], [10, 10, 10]), box(k, [10, 10, 0], [20, 20, 10])), "print"));
    expect(module).toMatch(/not closed: 0 open edges, 2 edges run twice the same way/);
    expect(module).toBe(today);
  });

  // TODO at the merge of the surface operations: a sheet of `patchRegions` in place of the body handed over.
  it("is refused for a sheet, which has a mesh for display", () => {
    const [sheet] = own.readBodies(bytesOf([{ __brand: "Body", shape: (drawRectangle(10, 10).sketchOnPlane("XY") as Sketch).face() } as unknown as RoledBody["body"]]), { apart: true });
    expect(own.tessellate(sheet!, "display").indices.length).toBe(6);
    expect(() => own.tessellate(sheet!, "print")).toThrow(/^tessellate: the body is a surface body \(4 open edges\).*Thicken/);
  });

  it("is refused for a speck that welding leaves empty", () => {
    const speck = (k: Slice) => k.primitive({ kind: "box", size: [1e-4, 1e-4, 1e-4] }, at([1000, 0, 0])).body;
    expect(both((k) => k.tessellate(speck(k), "display").indices.length)).toEqual([36, 36]);
    const [today, module] = both((k) => k.tessellate(speck(k), "print"));
    expect(module).toMatch(/the print mesh is empty/);
    expect(module).toBe(today);
  });

  it("keeps a low boss 10 m out, and is refused 100 m out", () => {
    const bossed = (k: Slice, x: number) => joined(k, box(k, [x, 0, 0], [x + 100, 100, 10]), box(k, [x + 40, 40, 10], [x + 60, 60, 10.3]));
    for (const x of [0, 1e4]) expect(both((k) => { const m = k.tessellate(bossed(k, x), "print"); return [m.positions.length / 3, m.indices.length]; })).toEqual([[16, 84], [16, 84]]);
    const [today, module] = both((k) => k.tessellate(bossed(k, 1e5), "print"));
    expect(module).toMatch(/too far from the origin to print within 0.01 mm/);
    expect(module).toBe(today);
  });
});
