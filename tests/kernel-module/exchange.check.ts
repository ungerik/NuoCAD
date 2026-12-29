// STEP files and solids from meshes on the module, where no test of the app comes.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { meshBody } from "../../src/kernel/meshbody.js";
import { initReplicadKernel, meshShape } from "../../src/kernel/replicad.js";
import { bytesOf } from "../kernel-gate/carried.js";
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

describe("an assembly asked for as the app does", () => {
  it("takes no notice of what nothing places, broken numbers and another kernel's bodies included", async () => {
    const kernel = await openModule(), other = await openModule();
    const [mine, its] = [kernel, other].map((k) => k.primitive({ kind: "box", size: [10, 10, 10] }, FLAT).body);
    const part = { name: "Part", bodies: [{ name: "Block", body: mine! }], children: [] };
    const stray = { name: "Stray", bodies: [{ name: "Its", body: its! }], children: [{ product: -1, placement: [], name: "" }] };
    expect(kernel.writeStepAssembly([part, stray], 0)).toContain("MANIFOLD_SOLID_BREP('Block'");
    expect(() => kernel.writeStepAssembly([part, stray], 1)).toThrow(/a product is placed that is not in the list \(-1\)/);
  });
});

describe("the bodies a STEP file is written from", () => {
  it("stay as they were, to the byte", async () => {
    const kernel = await openModule();
    const { body } = kernel.primitive({ kind: "box", size: [10, 20, 30] }, FLAT), was = kernel.writeBodies([body]);
    const look = { color: "#ff0000", opacity: 1 };
    kernel.writeStep("Box", [{ name: "Box", body, look, faces: [[2, look]] }]);
    expect(kernel.writeBodies([body])).toEqual(was);
    const at = (x: number) => ({ product: 0, placement: [1, 0, 0, x, 0, 1, 0, 0, 0, 0, 1, 0], name: "Box" });
    kernel.writeStepAssembly([{ name: "Box", bodies: [{ name: "Box", body }], children: [] }, { name: "Two", bodies: [], children: [at(0), at(50)] }], 1);
    expect(kernel.writeBodies([body])).toEqual(was);
  });
});

describe("one body twice in a STEP file", () => {
  it("is written under both names, the second as today's adapter copies it: without a coordinate of -0", async () => {
    const kernel = await openModule(), zero = { origin: [-0, -0, -0], xDir: [-1, -0, -0], yDir: [-0, -1, -0], normal: [-0, -0, 1] } as const;
    const { body } = kernel.primitive({ kind: "cylinder", radius: 4, height: 30 }, zero);
    const text = kernel.writeStep("Two", [{ name: "First", body }, { name: "Second", body }]);
    for (const name of ["First", "Second"]) expect(text).toContain(`MANIFOLD_SOLID_BREP('${name}'`);
    // Points in space, which have three numbers: those on a face, in its two parameters, are not moved.
    const [first, second] = text.split("MANIFOLD_SOLID_BREP('Second'").map((t) => [...t.matchAll(/CARTESIAN_POINT\('',\(([^,()]*,[^,()]*,[^,()]*)\)\)/g)].some((m) => /-0\.(,|$)/.test(m[1]!)));
    expect([first, second]).toEqual([true, false]);
  });
});

describe("a mesh in a STEP file", () => {
  it("is written also where the kernel holds it as a body, a face without a surface", async () => {
    // Today's adapter makes one: no operation of the module does.
    await initReplicadKernel();
    const positions = Float64Array.of(0, 0, 0, 10, 0, 0, 0, 10, 0), shape = meshShape({ positions, indices: Uint32Array.of(0, 1, 2) }, false);
    const kernel = await openModule(), [body] = kernel.readBodies(bytesOf([{ shape } as never]), { apart: true });
    const text = kernel.writeStep("Mesh", [{ name: "Mesh", body: body! }]);
    expect(text).toContain("TRIANGULATED_FACE");
    expect(text.replace(/\s/g, "")).toContain("((0.,0.,0.),(10.,0.,0.),(0.,10.,0.))");
  });

  it("is written with one form of zero", async () => {
    const kernel = await openModule();
    const body = meshBody({ positions: Float64Array.of(-0, 0, 0, 1, -0, 0, 0, 1, 0), indices: Uint32Array.of(0, 1, 2) });
    const text = kernel.writeStep("Mesh", [{ name: "Mesh", body }]);
    expect(text.replace(/\s/g, "")).toContain("((0.,0.,0.),(1.,0.,0.),(0.,1.,0.))");
  });

  it("is refused where a triangle names a point that its face has not", async () => {
    const kernel = await openModule();
    const text = fs.readFileSync(path.join(import.meta.dirname, "../fixtures/step/mesh_beside_solid.step"), "utf8");
    const triangle = "(1,2,3)\n    ,(1,3,4)";
    expect(text.split(triangle)).toHaveLength(2);
    for (const wrong of ["99", "0"]) {
      const broken = text.replace(triangle, triangle.replace("1", wrong));
      expect(() => kernel.readStep(new TextEncoder().encode(broken), "z")).toThrow(/^readStep: the file is broken: a triangle names a point that its face has not/);
    }
  });
});

describe("a solid from a mesh", () => {
  it("says what was stopped when its time is over", async () => {
    const kernel = await openModule();
    const mesh = { positions: Float64Array.of(0, 0, 0, 10, 0, 0, 0, 10, 0, 0, 0, 10), indices: Uint32Array.of(0, 2, 1, 0, 1, 3, 1, 2, 3, 0, 3, 2) };
    const made = kernel.request({ op: "meshToSolid", mesh, tolerance: 0.01 }, { deadlineMs: 0 });
    expect(made).toMatchObject({ ok: false, failure: { operation: "meshToSolid", input: "a mesh of 4 triangles, tolerance 0.01 mm", kind: { type: "stopped" } } });
  });

  it("is refused where triangles of no area lie on each other, and the kernel goes on", async () => {
    const kernel = await openModule();
    const tetrahedron = [0, 2, 1, 0, 1, 3, 1, 2, 3, 0, 3, 2], flat = [4, 5, 6, 4, 6, 5];
    const positions = [0, 0, 0, 10, 0, 0, 0, 10, 0, 0, 0, 10, 20, 0, 0, 21, 0, 0, 22, 0, 0];
    const solid = (indices: number[]) => kernel.meshToSolid(meshBody({ positions: Float64Array.from(positions), indices: Uint32Array.from(indices) }), 0.01);
    expect(() => solid([...tetrahedron, ...flat])).toThrow(/^meshToSolid: some triangles of the mesh enclose nothing/);
    expect(solid(tetrahedron).topology.faces).toHaveLength(4);
  });
});
