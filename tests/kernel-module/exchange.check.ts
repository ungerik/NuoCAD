// STEP files and solids from meshes on the module, where no test of the app comes.

import { describe, expect, it } from "vitest";
import { meshBody } from "../../src/kernel/meshbody.js";
import { FLAT } from "./exercise.js";
import { openModule } from "./module.js";

describe("an assembly's STEP file", () => {
  it("takes no notice of a product that nothing places", async () => {
    const kernel = await openModule(), ask = (root: number) => {
      const made = kernel.request({ op: "primitive", solid: { kind: "box", size: [10, 10, 10] }, frame: FLAT });
      if (!made.ok) throw new Error(made.failure.detail);
      const { body } = made.value, gone = { ...body, serial: body.serial + 1000 };
      const part = { name: "Part", bodies: [{ name: "Block", body }], children: [] };
      const stray = { name: "Stray", bodies: [{ name: "Gone", body: gone }], children: [{ product: 7, placement: [], name: "" }] };
      return kernel.request({ op: "writeStepAssembly", products: [part, stray], root });
    };
    const made = ask(0);
    if (!made.ok) throw new Error(made.failure.detail);
    const text = new TextDecoder().decode(made.value);
    expect(text).toContain("MANIFOLD_SOLID_BREP('Block'");
    expect(text).not.toContain("Stray");
    expect(ask(1)).toMatchObject({ ok: false, failure: { detail: "a product is placed that is not in the list (7)" } });
  });
});

describe("a solid from a mesh", () => {
  it("is refused where triangles of no area lie on each other, and the kernel goes on", async () => {
    const kernel = await openModule();
    const tetrahedron = [0, 2, 1, 0, 1, 3, 1, 2, 3, 0, 3, 2], flat = [4, 5, 6, 4, 6, 5];
    const positions = [0, 0, 0, 10, 0, 0, 0, 10, 0, 0, 0, 10, 20, 0, 0, 21, 0, 0, 22, 0, 0];
    const solid = (indices: number[]) => kernel.meshToSolid(meshBody({ positions: Float64Array.from(positions), indices: Uint32Array.from(indices) }), 0.01);
    expect(() => solid([...tetrahedron, ...flat])).toThrow(/^meshToSolid: some triangles of the mesh enclose nothing/);
    expect(solid(tetrahedron).topology.faces).toHaveLength(4);
  });
});
