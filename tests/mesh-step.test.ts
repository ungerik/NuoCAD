// Mesh bodies as AP242 tessellated geometry (step M5 of docs/plans/2026-11-18-extensions-mesh-assemblies.md): a mesh
// written as one TRIANGULATED_FACE that OCCT reads into a surface-less face holding the mesh as its triangulation, and
// such a shape read back as the mesh. OCCT's STEP writer (write.step.tessellated 2, its default) writes that shape as
// TESSELLATED_SOLID beside an ordinary solid's MANIFOLD_SOLID_BREP, which is how a mesh body goes into a STEP export.

import { describe, expect, it } from "vitest";
import { getOC, type Shape3D } from "replicad";
import { meshShape, triangulatedMesh } from "../src/kernel/replicad.js";
import { meshBody } from "../src/kernel/meshbody.js";
import { meshStepText, stepReal } from "../src/mesh/step.js";
import { measureMesh, meshDefects, weldMesh, type TriMesh } from "../src/mesh/trimesh.js";
import { kernel, onReplicad } from "./support.js";

function cube(s = 10): TriMesh {
  const c = (i: number): number[] => [i & 1 ? s : 0, i & 2 ? s : 0, i & 4 ? s : 0];
  const quads = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
  const positions: number[] = [];
  for (const [a, b, cc, d] of quads) positions.push(...c(a!), ...c(b!), ...c(cc!), ...c(a!), ...c(cc!), ...c(d!));
  return weldMesh(positions, Array.from({ length: positions.length / 3 }, (_, i) => i), 0);
}

/** A 10 mm square in z = 0 as two triangles: an open mesh (a mesh surface). */
const square: TriMesh = { positions: Float64Array.from([0, 0, 0, 10, 0, 0, 10, 10, 0, 0, 10, 0]), indices: Uint32Array.from([0, 1, 2, 0, 2, 3]) };

describe("a STEP real", () => {
  it("has the decimal point STEP needs and reads back to the number", () => {
    expect(stepReal(0)).toBe("0.");
    expect(stepReal(-0)).toBe("0.");
    expect(stepReal(12)).toBe("12.");
    expect(stepReal(-2.5)).toBe("-2.5");
    expect(stepReal(1e-7)).toBe("1.E-7");
    expect(stepReal(1.5e21)).toBe("1.5E+21");
    expect(Number(stepReal(0.1 + 0.2))).toBe(0.1 + 0.2);
    expect(() => stepReal(Number.NaN)).toThrow(/finite/);
  });
});

describe("a mesh as tessellated STEP text", () => {
  it("holds the points and the triangles, 1-based, as one triangulated face", () => {
    const text = meshStepText(square, false);
    expect(text).toMatch(/^ISO-10303-21;/);
    expect(text).toContain("TESSELLATED_SHELL('',(#22),$);");
    expect(text).toContain("COORDINATES_LIST('',4,((0.,0.,0.),(10.,0.,0.),(10.,10.,0.),(0.,10.,0.)));");
    expect(text).toContain("TRIANGULATED_FACE('',#21,4,(),$,(),((1,2,3),(1,3,4)));");
    expect(meshStepText(cube(), true)).toContain("TESSELLATED_SOLID('',(#22),$);");
  });

  it("refuses a mesh with no triangles", () => {
    expect(() => meshStepText({ positions: new Float64Array(), indices: new Uint32Array() }, true)).toThrow(/no triangles/);
  });
});

describe("a mesh through OCCT", () => {
  it("comes back from its surface-less shape as the same mesh", onReplicad(() => {
    const shape = meshShape(cube(), true);
    try {
      expect(shape.wrapped.ShapeType()).toBe(getOC().TopAbs_ShapeEnum.TopAbs_SOLID);
      const back = triangulatedMesh(shape)!;
      expect(back.indices.length).toBe(36);
      expect(back.positions.length).toBe(24);
      expect(meshDefects(back)).toEqual({ open: 0, overShared: 0 });
      const m = measureMesh(back);
      expect(m.volume_mm3).toBeCloseTo(1000, 9);
      expect(m.area_mm2).toBeCloseTo(600, 9);
    } finally {
      shape.delete();
    }
  }));

  it("makes an open mesh a shell, and keeps its winding", onReplicad(() => {
    const shape = meshShape(square, false);
    try {
      expect(shape.wrapped.ShapeType()).toBe(getOC().TopAbs_ShapeEnum.TopAbs_SHELL);
      const back = triangulatedMesh(shape)!;
      expect(Array.from(back.indices)).toEqual([0, 1, 2, 0, 2, 3]);
      expect(meshDefects(back).open).toBe(4);
    } finally {
      shape.delete();
    }
  }));

  it("reads no mesh from a shape whose faces have surfaces", onReplicad(() => {
    const { body } = kernel.meshToSolid(meshBody(cube()), 0.05);
    expect(triangulatedMesh((body as unknown as { shape: Shape3D }).shape)).toBeNull();
  }));

  it("is written by OCCT's STEP writer as a TESSELLATED_SOLID beside a B-rep solid", onReplicad(() => {
    const o = getOC() as never as Record<string, any>;
    const mesh = meshShape(cube(), true);
    const { body } = kernel.meshToSolid(meshBody(cube()), 0.05);
    const solid = (body as unknown as { shape: Shape3D }).shape;
    const writer = new o.STEPControl_Writer();
    o.Interface_Static.SetIVal("write.step.schema", 5);
    try {
      for (const s of [solid, mesh]) writer.Transfer(s.wrapped, o.STEPControl_StepModelType.STEPControl_AsIs, true, new o.Message_ProgressRange());
      writer.Write("/mesh-step-test.step");
      const text = new TextDecoder().decode(o.FS.readFile("/mesh-step-test.step"));
      o.FS.unlink("/mesh-step-test.step");
      expect(text).toContain("MANIFOLD_SOLID_BREP(");
      expect(text).toContain("TESSELLATED_SOLID(");
      expect(text).toMatch(/TRIANGULATED_FACE\('',#\d+,8,/);
    } finally {
      writer.delete();
      mesh.delete();
    }
  }));
});
