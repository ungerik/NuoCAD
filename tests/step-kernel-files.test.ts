// STEP files that OCCT wrote by its own calls, not through NuoCAD's kernel, and meshes through the kernel's own writer
// and back. Everything here goes through Kernel or the commands, so it runs on any kernel.
//
// Two of the files are what tests wrote by OCCT's own calls on 2026-12-29 (tests/fixtures/step/):
//   two_parts_placed.step   an assembly "Rig" of two parts, Short and Tall, each placed by a translation
//   mesh_beside_solid.step  a cube of 10 mm as a solid, and beside it the same cube as triangles alone
// and the third is a cylinder as NuoCAD writes it, its round wall rewritten by a script:
//   spline_cylinder.step    radius 10 mm, 60 mm high, the wall a rational B-spline of degree 2 in three arcs of 120 degrees

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { isMeshBody, meshBody, type MeshBody } from "../src/kernel/meshbody.js";
import type { Body } from "../src/kernel/types.js";
import { measureMesh, weldMesh, type TriMesh } from "../src/mesh/trimesh.js";
import { DesignOps } from "../src/ops/cadops.js";
import { kernel, meta, must, solver } from "./support.js";

const fixture = (name: string) => new Uint8Array(fs.readFileSync(path.join(import.meta.dirname, "fixtures/step", name)));
const FLAT = { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] } as const;

/** A cube, each side two triangles. */
function cube(s = 10): TriMesh {
  const at = (i: number): number[] => [i & 1 ? s : 0, i & 2 ? s : 0, i & 4 ? s : 0];
  const sides = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
  const positions = sides.flatMap(([a, b, c, d]) => [a, b, c, a, c, d].flatMap((i) => at(i!)));
  return weldMesh(positions, positions.slice(0, positions.length / 3).map((_, i) => i), 0);
}
const square: TriMesh = { positions: Float64Array.from([0, 0, 0, 10, 0, 0, 10, 10, 0, 0, 10, 0]), indices: Uint32Array.from([0, 1, 2, 0, 2, 3]) };

function meshOf(body: Body): MeshBody {
  if (!isMeshBody(body)) throw new Error("not a mesh body");
  return body;
}
/** Bodies as the kernel writes them, and what it reads of that. */
function throughAFile(...bodies: readonly Body[]) {
  const text = kernel.take({ op: "writeStep", product: "Part", bodies: bodies.map((body, k) => ({ name: `Body ${k + 1}`, body })) });
  return { text, shapes: kernel.take({ op: "readStep", file: new TextEncoder().encode(text), up: "z", frame: "file" }).shapes };
}

describe("files of other systems", () => {
  it("names each solid an assembly places after its own entity", () => {
    const ops = new DesignOps(kernel, solver);
    const { asset } = must(ops.addAsset(fixture("two_parts_placed.step")));
    must(ops.execute("file.insert_step", { path: asset }, meta(ops, "the rig")));
    expect(ops.getState().bodies.map((b) => [b.name, Math.round(b.measures.volume_mm3!)]).sort()).toEqual([["Short", 320], ["Tall", 576]]);
  });

  it("reads where an assembly places its parts", () => {
    const placed = kernel.take({ op: "readStep", file: fixture("two_parts_placed.step"), up: "z", frame: "part" }).shapes.map((s) => s.location?.filter((_, k) => k % 4 === 3));
    expect(placed).toEqual([[30, 0, 0], [60, 15, 0]]);
  });

  // Many programs write every surface of a STEP file as a spline. Integrated by OCCT's fixed order this one had 0.9 % more
  // volume and 0.2 % more area.
  it("measures a cylinder whose wall is a rational spline", () => {
    const { shapes: [cylinder] } = kernel.take({ op: "readStep", file: fixture("spline_cylinder.step"), up: "z", frame: "file" }), m = kernel.take({ op: "measure", body: cylinder!.body });
    expect(cylinder!.topology.faces).toHaveLength(3);
    expect(Math.abs(m.volume_mm3! / (6000 * Math.PI) - 1)).toBeLessThan(1e-6);
    expect(Math.abs(m.area_mm2 / (1400 * Math.PI) - 1)).toBeLessThan(1e-6);
    expect(Math.hypot(m.center_of_mass![0], m.center_of_mass![1], m.center_of_mass![2] - 30)).toBeLessThan(1e-4);
  });

  it("reads triangles without surfaces as a mesh body, beside a solid", () => {
    const { shapes, leftOut } = kernel.take({ op: "readStep", file: fixture("mesh_beside_solid.step"), up: "z", frame: "file" });
    expect(leftOut).toBe(0);
    expect(shapes.map((s) => [isMeshBody(s.body), s.solid, s.valid, s.topology.faces.length])).toEqual([[false, true, true, 6], [true, true, true, 0]]);
    for (const s of shapes) expect(kernel.take({ op: "measure", body: s.body }).volume_mm3).toBeCloseTo(1000, 9);
  });
});

describe("a mesh through the kernel's STEP writer and reader", () => {
  it("comes back as the same closed mesh", () => {
    const { text, shapes } = throughAFile(meshBody(cube()));
    expect(text).toContain("TESSELLATED_SOLID(");
    expect(text).toMatch(/TRIANGULATED_FACE\('',#\d+,8,/);
    const back = meshOf(shapes[0]!.body);
    expect([shapes.length, shapes[0]!.solid, back.kind]).toEqual([1, true, "body"]);
    expect([back.mesh.positions.length, back.mesh.indices.length]).toEqual([24, 36]);
    const m = measureMesh(back.mesh);
    expect(m.volume_mm3).toBeCloseTo(1000, 9);
    expect(m.area_mm2).toBeCloseTo(600, 9);
  });

  it("stays a shell when it is open, and keeps its winding", () => {
    const { text, shapes } = throughAFile(meshBody(square));
    expect(text).toContain("TESSELLATED_SHELL(");
    const back = meshOf(shapes[0]!.body);
    expect([shapes[0]!.solid, back.kind, back.defects.open]).toEqual([false, "surface", 4]);
    expect([...back.mesh.positions]).toEqual([...square.positions]);
    expect([...back.mesh.indices]).toEqual([...square.indices]);
  });

  it("is written beside an exact solid, which stays exact", () => {
    const { text, shapes } = throughAFile(kernel.take({ op: "primitive", solid: { kind: "box", size: [10, 10, 10] }, frame: FLAT }).body, meshBody(cube()));
    expect(text).toContain("MANIFOLD_SOLID_BREP('Body 1'");
    expect(shapes.map((s) => isMeshBody(s.body))).toEqual([false, true]);
  });

  it("is turned with the file that has Y up", () => {
    const text = kernel.take({ op: "writeStep", product: "Part", bodies: [{ name: "Sheet", body: meshBody(square) }] });
    const { shapes } = kernel.take({ op: "readStep", file: new TextEncoder().encode(text), up: "y", frame: "file" });
    expect([...meshOf(shapes[0]!.body).mesh.positions]).toEqual([0, 0, 0, 10, 0, 0, 10, 0, 10, 0, 0, 10]);
  });
});
