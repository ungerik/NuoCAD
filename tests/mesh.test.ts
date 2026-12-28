// Mesh bodies and mesh import without the kernel (steps M2 and M3 of docs/plans/2026-11-18-extensions-mesh-assemblies.md):
// the weld, the orientation, the kind check, the measures and the display tessellation of src/mesh/trimesh.ts and
// src/mesh/display.ts, and each file reader of src/mesh/read/ with the import pipeline of src/mesh/import.ts. Expected
// values are worked out by hand from the shapes (a 10 mm cube: 1000 mm³, 600 mm², centre at its middle); the STL and
// 3MF files are written by NuoCAD's own writers (src/ops/stl.ts, src/ops/threemf.ts), which tests/stl-export.test.ts
// checks against the formats' layouts.

import { zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { displayMesh } from "../src/mesh/display.js";
import { importMeshFile, MeshReadError, previewMeshImport, readMeshFile, sniffMeshFormat } from "../src/mesh/import.js";
import { defectPlaces, measureMesh, meshDefects, meshKind, orientMesh, weldMesh, type TriMesh } from "../src/mesh/trimesh.js";
import { stlAscii, stlBinary } from "../src/ops/stl.js";
import { write3mf } from "../src/ops/threemf.js";
import { beyondAFan } from "../src/mesh/read/polygon.js";

/** A cube of side `s` with its corner at `o`, as 12 triangles facing out, every triangle with its own three points
 *  (an STL's layout). */
function cubeSoup(s = 10, o: readonly [number, number, number] = [0, 0, 0]): { positions: number[]; triangles: number[] } {
  const c = (i: number): number[] => [o[0] + (i & 1 ? s : 0), o[1] + (i & 2 ? s : 0), o[2] + (i & 4 ? s : 0)];
  // Quads by corner index (bit 0 x, bit 1 y, bit 2 z), counter-clockwise seen from outside.
  const quads = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
  const positions: number[] = [];
  for (const [a, b, cc, d] of quads) positions.push(...c(a!), ...c(b!), ...c(cc!), ...c(a!), ...c(cc!), ...c(d!));
  return { positions, triangles: Array.from({ length: positions.length / 3 }, (_, i) => i) };
}

function cube(s = 10): TriMesh {
  const { positions, triangles } = cubeSoup(s);
  return weldMesh(positions, triangles, 0);
}

function flipTriangle(m: TriMesh, t: number): TriMesh {
  const indices = Uint32Array.from(m.indices);
  [indices[3 * t + 1], indices[3 * t + 2]] = [indices[3 * t + 2]!, indices[3 * t + 1]!];
  return { positions: m.positions, indices };
}

describe("weld, orientation and kind", () => {
  it("welds an STL's triangle soup into a closed cube of 8 vertices", () => {
    const m = cube();
    expect(m.positions.length / 3).toBe(8);
    expect(m.indices.length / 3).toBe(12);
    expect(meshDefects(m)).toEqual({ open: 0, overShared: 0 });
    expect(meshKind(m)).toBe("body");
  });

  // Value: protects=decision 14's gap (points closer than it become one; 0 joins only equal points); fails_when=the
  // gap is ignored or applied as a radius past it; why_new=upstream joins only equal coordinates.
  it("joins points within the gap, and only equal points at a gap of 0", () => {
    const { positions, triangles } = cubeSoup();
    const shaken = positions.map((x, i) => x + (i % 7 === 0 ? 0.004 : 0));
    expect(meshKind(weldMesh(shaken, triangles, 0))).toBe("surface");
    const welded = weldMesh(shaken, triangles, 0.01);
    expect(welded.positions.length / 3).toBe(8);
    expect(meshKind(welded)).toBe("body");
    expect(weldMesh(shaken, triangles, 0.001).positions.length / 3).toBeGreaterThan(8);
  });

  it("drops a triangle the weld collapses", () => {
    const m = weldMesh([0, 0, 0, 1, 0, 0, 1, 0.001, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0], [0, 1, 2, 3, 4, 5], 0.01);
    expect(m.indices.length / 3).toBe(1);
    expect(m.positions.length / 3).toBe(3);
  });

  it("turns a triangle that faces the other way to agree with its sheet", () => {
    const { mesh, turned } = orientMesh(flipTriangle(cube(), 4));
    expect(turned).toBe(1);
    expect(meshKind(mesh)).toBe("body");
    expect(measureMesh(mesh).volume_mm3).toBeCloseTo(1000, 9);
  });

  it("turns a closed mesh that faces inward inside out", () => {
    let m = cube();
    for (let t = 0; t < 12; t++) m = flipTriangle(m, t);
    expect(measureMesh(m).volume_mm3).toBeCloseTo(-1000, 9);
    const { mesh, turned } = orientMesh(m);
    expect(turned).toBe(12);
    expect(measureMesh(mesh).volume_mm3).toBeCloseTo(1000, 9);
  });

  it("names a cube without its top a surface and says where it is open", () => {
    const m = cube();
    // Triangles 2 and 3 are the top (z = 10) quad.
    const indices = Uint32Array.from([...m.indices.subarray(0, 6), ...m.indices.subarray(12)]);
    const open: TriMesh = { positions: m.positions, indices };
    expect(meshDefects(open)).toEqual({ open: 4, overShared: 0 });
    expect(meshKind(open)).toBe("surface");
    const places = defectPlaces(open);
    expect(places.open).toHaveLength(4);
    for (const p of places.open) expect(p[2]).toBe(10);
    expect(measureMesh(open)).toMatchObject({ closed: false, volume_mm3: null, center_of_mass: null, area_mm2: 500 });
  });

  it("counts an edge three triangles share as over-shared", () => {
    const m = weldMesh([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], [0, 1, 2, 3, 4, 5, 6, 7, 8], 0);
    expect(meshDefects(m).overShared).toBeGreaterThan(0);
    expect(defectPlaces(m).overShared.length).toBeGreaterThan(0);
    expect(meshKind(m)).toBe("surface");
  });
});

describe("measures", () => {
  it("measures a closed cube as a solid", () => {
    const mm = measureMesh(cube());
    expect(mm.closed).toBe(true);
    expect(mm.volume_mm3).toBeCloseTo(1000, 9);
    expect(mm.area_mm2).toBeCloseTo(600, 9);
    expect(mm.center_of_mass![0]).toBeCloseTo(5, 9);
    expect(mm.center_of_mass![1]).toBeCloseTo(5, 9);
    expect(mm.center_of_mass![2]).toBeCloseTo(5, 9);
    expect(mm.bbox).toEqual({ min: [0, 0, 0], max: [10, 10, 10] });
    expect(mm.faces).toBe(12);
    expect(mm.edges).toBe(18);
  });

  it("keeps the volume of a cube far from the origin exact (measured from a point on it)", () => {
    const { positions, triangles } = cubeSoup(2, [1e5, -2e5, 3e5]);
    const mm = measureMesh(weldMesh(positions, triangles, 0));
    expect(mm.volume_mm3).toBeCloseTo(8, 6);
    expect(mm.center_of_mass![0]).toBeCloseTo(1e5 + 1, 6);
  });
});

describe("display", () => {
  it("draws a cube as six flat faces with twelve edge lines and no pickable edges", () => {
    const d = displayMesh(cube());
    expect(d.faces).toHaveLength(6);
    expect(d.lines.length / 6).toBe(12);
    expect(d.edges).toEqual([]);
    expect(d.positions.length / 3).toBe(24);
    for (let i = 0; i < d.normals.length; i += 3) expect(Math.hypot(d.normals[i]!, d.normals[i + 1]!, d.normals[i + 2]!)).toBeCloseTo(1, 6);
    const centers = d.faces.map((f) => f.center.map((x) => Math.round(x)).join(","));
    expect(centers.sort()).toEqual(["0,5,5", "10,5,5", "5,0,5", "5,10,5", "5,5,0", "5,5,10"]);
  });

  it("draws a finely faceted cylinder wall as one smooth face", () => {
    const n = 64, positions: number[] = [], triangles: number[] = [];
    for (let i = 0; i < n; i++) {
      const a = (2 * Math.PI * i) / n;
      positions.push(Math.cos(a), Math.sin(a), 0, Math.cos(a), Math.sin(a), 1);
    }
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      triangles.push(2 * i, 2 * j, 2 * j + 1, 2 * i, 2 * j + 1, 2 * i + 1);
    }
    const d = displayMesh(weldMesh(positions, triangles, 0));
    expect(d.faces).toHaveLength(1);
    // Only the two open rims are lines.
    expect(d.lines.length / 6).toBe(2 * n);
  });
});

describe("readers", () => {
  const m = cube();
  const mesh = { positions: m.positions, indices: m.indices };

  it("reads a binary and an ASCII STL back to the same closed cube", () => {
    for (const bytes of [stlBinary([mesh], "Cube").bytes, new TextEncoder().encode(stlAscii([mesh], "Cube").text)]) {
      expect(sniffMeshFormat(bytes)).toBe("stl");
      const file = readMeshFile(bytes, "stl", "Cube");
      expect(file.meshes).toHaveLength(1);
      expect(file.meshes[0]!.triangles.length / 3).toBe(12);
      const imported = importMeshFile(file, { units: "mm", gap: 0 });
      expect(imported.meshes[0]!.kind).toBe("body");
      expect(measureMesh(imported.meshes[0]!.mesh).volume_mm3).toBeCloseTo(1000, 6);
    }
  });

  it("uses the binary count that fits when the header's count is wrong", () => {
    const bytes = stlBinary([mesh], "Cube").bytes.slice();
    new DataView(bytes.buffer).setUint32(80, 0, true);
    expect(readMeshFile(bytes, "stl", "x").meshes[0]!.triangles.length / 3).toBe(12);
  });

  it("reads an OBJ's objects, quads and negative indices", () => {
    const text = [
      "# two objects",
      "o Cube",
      "v 0 0 0", "v 1 0 0", "v 1 1 0", "v 0 1 0",
      "f 1 2 3 4",
      "f -4 -1 -2 -3 # the same quad the other way",
      "g ignored after an o",
      "o Tri",
      "v 0 0 5", "v 1 0 5", "v 0 1 5",
      "f 5/1/1 6//2 7",
      "f 1 2 99",
    ].join("\n");
    const bytes = new TextEncoder().encode(text);
    expect(sniffMeshFormat(bytes)).toBe("obj");
    const file = readMeshFile(bytes, "obj", "file");
    expect(file.meshes.map((x) => [x.name, x.triangles.length / 3, x.positions.length / 3])).toEqual([["Cube", 4, 4], ["Tri", 1, 3]]);
    expect(file.warnings).toEqual(["1 vertex or face line(s) could not be read and were left out"]);
  });

  it("reads an ASCII and a binary PLY with faces, and refuses one without", () => {
    const ascii = "ply\nformat ascii 1.0\nelement vertex 4\nproperty float x\nproperty float y\nproperty float z\nproperty uchar red\nelement face 2\nproperty list uchar int vertex_indices\nend_header\n0 0 0 9\n1 0 0 9\n1 1 0 9\n0 1 0 9\n3 0 1 2\n3 0 2 3\n";
    const a = readMeshFile(new TextEncoder().encode(ascii), "ply", "Plate").meshes[0]!;
    expect([a.name, a.triangles.length / 3, Array.from(a.positions.subarray(6, 9))]).toEqual(["Plate", 2, [1, 1, 0]]);
    const head = new TextEncoder().encode("ply\nformat binary_big_endian 1.0\nelement vertex 3\nproperty double x\nproperty double y\nproperty double z\nelement face 1\nproperty list uchar uint vertex_index\nend_header\n");
    const body = new DataView(new ArrayBuffer(3 * 24 + 1 + 12));
    [0, 0, 0, 2, 0, 0, 0, 3, 0].forEach((v, i) => body.setFloat64(8 * i, v, false));
    body.setUint8(72, 3);
    [0, 1, 2].forEach((v, i) => body.setUint32(73 + 4 * i, v, false));
    const bytes = new Uint8Array([...head, ...new Uint8Array(body.buffer)]);
    expect(sniffMeshFormat(bytes)).toBe("ply");
    const b = readMeshFile(bytes, "ply", "Tri").meshes[0]!;
    expect([Array.from(b.positions), Array.from(b.triangles)]).toEqual([[0, 0, 0, 2, 0, 0, 0, 3, 0], [0, 1, 2]]);
    const cloud = "ply\nformat ascii 1.0\nelement vertex 1\nproperty float x\nproperty float y\nproperty float z\nend_header\n0 0 0\n";
    expect(() => readMeshFile(new TextEncoder().encode(cloud), "ply", "x")).toThrow(/point cloud/);
  });

  it("reads a 3MF's objects and the unit it states", () => {
    const bytes = write3mf([{ name: "Cube", mesh }, { name: "Twin", mesh }], "in").bytes;
    expect(sniffMeshFormat(bytes)).toBe("3mf");
    const file = readMeshFile(bytes, "3mf", "x");
    expect(file.unit).toBe("in");
    expect(file.meshes.map((x) => x.name)).toEqual(["Cube", "Twin"]);
    // Written in inches (10 mm as 0.3937… in), read back in the inches it states.
    const imported = importMeshFile(file, { gap: 0 });
    expect(imported.unit).toBe("in");
    expect(measureMesh(imported.meshes[0]!.mesh).volume_mm3).toBeCloseTo(1000, 3);
    // The call's unit overrides the stated one (decision 45).
    expect(measureMesh(importMeshFile(file, { units: "mm", gap: 0 }).meshes[0]!.mesh).volume_mm3).toBeCloseTo(1000 / 25.4 ** 3, 6);
  });

  it("flattens a 3MF's components through their transforms", () => {
    const xml = `<?xml version="1.0"?>
<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
 <resources>
  <object id="1" type="model"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/></vertices>
   <triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh></object>
  <object id="2" name="Pair &amp; more"><components><component objectid="1"/><component objectid="1" transform="1 0 0 0 1 0 0 0 1 10 0 0"/></components></object>
 </resources>
 <build><item objectid="2" transform="1 0 0 0 1 0 0 0 1 0 0 5"/></build>
</model>`;
    const bytes = zipSync({ "3D/3dmodel.model": new TextEncoder().encode(xml) });
    const f = readMeshFile(bytes, "3mf", "x");
    expect(f.meshes).toHaveLength(1);
    expect(f.meshes[0]!.name).toBe("Pair & more");
    expect(Array.from(f.meshes[0]!.positions)).toEqual([0, 0, 5, 1, 0, 5, 0, 1, 5, 10, 0, 5, 11, 0, 5, 10, 1, 5]);
  });

  it("reads a GLB in metres with Y up, its node transform applied, as millimetres with Z up", () => {
    const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const indices = new Uint16Array([0, 1, 2, 0]);
    const bin = new Uint8Array(44);
    bin.set(new Uint8Array(positions.buffer), 0);
    bin.set(new Uint8Array(indices.buffer), 36);
    const json = {
      asset: { version: "2.0" },
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ name: "Wing", mesh: 0, translation: [0, 0, 2] }],
      meshes: [{ name: "tri", primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
      accessors: [
        { bufferView: 0, componentType: 5126, count: 3, type: "VEC3" },
        { bufferView: 1, componentType: 5123, count: 3, type: "SCALAR" },
      ],
      bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 36 }, { buffer: 0, byteOffset: 36, byteLength: 6 }],
      buffers: [{ byteLength: 44 }],
    };
    let text = new TextEncoder().encode(JSON.stringify(json));
    text = Uint8Array.from([...text, ...new Array((4 - (text.length % 4)) % 4).fill(0x20)]);
    const glb = new Uint8Array(12 + 8 + text.length + 8 + bin.length);
    const v = new DataView(glb.buffer);
    v.setUint32(0, 0x46546c67, true);
    v.setUint32(4, 2, true);
    v.setUint32(8, glb.length, true);
    v.setUint32(12, text.length, true);
    v.setUint32(16, 0x4e4f534a, true);
    glb.set(text, 20);
    v.setUint32(20 + text.length, bin.length, true);
    v.setUint32(24 + text.length, 0x004e4942, true);
    glb.set(bin, 28 + text.length);
    expect(sniffMeshFormat(glb)).toBe("glb");
    const file = readMeshFile(glb, "glb", "x");
    expect([file.unit, file.up, file.meshes[0]!.name]).toEqual(["m", "y", "Wing"]);
    const imported = importMeshFile(file, { gap: 0 });
    // (x, y, z) m → (x, -z, y) mm: the node's z of 2 m is -2000 mm along Y.
    expect(Array.from(imported.meshes[0]!.mesh.positions)).toEqual([0, -2000, 0, 1000, -2000, 0, 0, -2000, 1000]);
    expect(imported.meshes[0]!.kind).toBe("surface");
  });
});

describe("glTF and 3MF reader paths", () => {
  const enc = (text: string) => new TextEncoder().encode(text);
  /** A .gltf with its one buffer as a base64 data URI: float32 positions, then uint32 indices. */
  const gltf = (positions: number[], indices: number[], extra: { mode?: number; node?: object; json?: object; primitives?: object[] } = {}) => {
    const p = new Float32Array(positions), i = new Uint32Array(indices);
    const bin = new Uint8Array(p.byteLength + i.byteLength);
    bin.set(new Uint8Array(p.buffer), 0);
    bin.set(new Uint8Array(i.buffer), p.byteLength);
    const json = {
      asset: { version: "2.0" },
      scenes: [{ nodes: [0] }],
      nodes: [{ mesh: 0, ...extra.node }],
      meshes: [{ name: "Part", primitives: extra.primitives ?? [{ attributes: { POSITION: 0 }, indices: 1, mode: extra.mode ?? 4 }] }],
      accessors: [
        { bufferView: 0, componentType: 5126, count: positions.length / 3, type: "VEC3" },
        { bufferView: 1, componentType: 5125, count: indices.length, type: "SCALAR" },
      ],
      bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: p.byteLength }, { buffer: 0, byteOffset: p.byteLength, byteLength: i.byteLength }],
      buffers: [{ byteLength: bin.length, uri: `data:application/octet-stream;base64,${btoa(String.fromCharCode(...bin))}` }],
      ...extra.json,
    };
    return enc(JSON.stringify(json));
  };
  /** The z of each triangle's normal, unscaled: positive when it turns counter-clockwise seen from +z. */
  const normalZ = (m: { positions: Float64Array; triangles: Uint32Array }) => {
    const out: number[] = [];
    for (let t = 0; t < m.triangles.length; t += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => 3 * m.triangles[t + k]!);
      const [ux, uy, vx, vy] = [m.positions[b!]! - m.positions[a!]!, m.positions[b! + 1]! - m.positions[a! + 1]!, m.positions[c!]! - m.positions[a!]!, m.positions[c! + 1]! - m.positions[a! + 1]!];
      out.push(Math.sign(ux * vy - uy * vx));
    }
    return out;
  };
  /** The signed volume of a file mesh: positive when its triangles face out. */
  const signedVolume = (m: { positions: Float64Array; triangles: Uint32Array }) => {
    let v = 0;
    const P = (i: number) => [m.positions[3 * i]!, m.positions[3 * i + 1]!, m.positions[3 * i + 2]!];
    for (let t = 0; t < m.triangles.length; t += 3) {
      const [a, b, c] = [P(m.triangles[t]!), P(m.triangles[t + 1]!), P(m.triangles[t + 2]!)];
      v += (a[0]! * (b[1]! * c[2]! - b[2]! * c[1]!) - a[1]! * (b[0]! * c[2]! - b[2]! * c[0]!) + a[2]! * (b[0]! * c[1]! - b[1]! * c[0]!)) / 6;
    }
    return v;
  };
  // A unit square at z 0: corners (0,0) (1,0) (1,1) (0,1).
  const square = [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0];

  it("reads a .gltf with an embedded buffer, and strips and fans with the winding of a triangle list", () => {
    const list = gltf(square, [0, 1, 2, 0, 2, 3]);
    expect(sniffMeshFormat(list)).toBe("gltf");
    const strip = gltf(square, [0, 1, 3, 2], { mode: 5 });
    const fan = gltf(square, [0, 1, 2, 3], { mode: 6 });
    for (const [what, bytes] of [["list", list], ["strip", strip], ["fan", fan]] as const) {
      const f = readMeshFile(bytes, "gltf", "x");
      expect(f.meshes[0]!.name, what).toBe("Part");
      expect(normalZ(f.meshes[0]!), what).toEqual([1, 1]);
    }
  });

  it("turns the triangles under a mirroring node, so a closed mesh still faces out", () => {
    const soup = cubeSoup(0.01);
    const plain = readMeshFile(gltf(soup.positions, soup.triangles), "gltf", "x").meshes[0]!;
    const mirrored = readMeshFile(gltf(soup.positions, soup.triangles, { node: { scale: [-1, 1, 1] } }), "gltf", "x").meshes[0]!;
    expect(signedVolume(plain)).toBeCloseTo(1e-6, 12);
    expect(signedVolume(mirrored)).toBeCloseTo(1e-6, 12);
    expect(mirrored.positions[3]).toBeCloseTo(-plain.positions[3]!, 12);
  });

  // Value: protects=a glTF's triangles that repeat a corner and its indices after the last whole triangle are counted as
  // left out, the joins of a strip not (upstream #34883), and a mesh of such triangles alone keeps its place in the file,
  // which saved imports name by number; fails_when=they go without a word, a stitched strip warns, or the meshes after an
  // empty one are renumbered; why_new=only points and lines were said; seam=readGltf.
  it("counts broken triangles and stray indices, and not a strip's joins", () => {
    expect(readMeshFile(gltf(square, [0, 1, 2, 0, 0, 1, 2, 3]), "gltf", "x")).toMatchObject({
      meshes: [{ triangles: Uint32Array.of(0, 1, 2) }],
      warnings: ["1 triangle(s) with a repeated corner were left out", "2 index(es) after the last whole triangle were left out"],
    });
    const strip = readMeshFile(gltf(square, [0, 1, 3, 3, 1, 2], { mode: 5 }), "gltf", "x");
    expect([strip.meshes[0]!.triangles.length / 3, strip.warnings]).toEqual([2, []]);
    const flat = { attributes: { POSITION: 0 }, indices: 1 };
    const two = readMeshFile(gltf(square, [0, 0, 1], { json: { nodes: [{ mesh: 0 }, { mesh: 1 }], scenes: [{ nodes: [0, 1] }], meshes: [{ name: "Flat", primitives: [flat] }, { name: "Square", primitives: [{ attributes: { POSITION: 0 }, mode: 6 }] }] } }), "gltf", "x");
    expect(two.meshes.map((x) => x.name)).toEqual(["Flat", "Square"]);
    expect(importMeshFile(two, { gap: 0 }).meshes.map((x) => [x.index, x.name])).toEqual([[1, "Square"]]);
  });

  it("leaves points and lines out with a warning", () => {
    const f = readMeshFile(gltf(square, [0, 1, 2], { primitives: [{ attributes: { POSITION: 0 }, mode: 0 }, { attributes: { POSITION: 0 }, indices: 1 }] }), "gltf", "x");
    expect(f.meshes[0]!.triangles.length).toBe(3);
    expect(f.warnings).toEqual(["1 primitive(s) of points or lines were left out"]);
  });

  it("refuses compression, a buffer in another file, a sparse accessor without its indices and an accessor past its buffer", () => {
    const cases: [object, RegExp][] = [
      [{ extensionsRequired: ["KHR_draco_mesh_compression"] }, /is compressed \(KHR_draco_mesh_compression\): insert it from its file/],
      [{ buffers: [{ byteLength: 60, uri: "part.bin" }] }, /keeps buffer 0 in another file \(part\.bin\)/],
      [{ accessors: [{ bufferView: 0, componentType: 5126, count: 4, type: "VEC3", sparse: { count: 1 } }] }, /accessor 0 is sparse in a way NuoCAD does not read/],
      [{ accessors: [{ bufferView: 0, componentType: 5126, count: 5, type: "VEC3" }] }, /accessor 0 reaches past its buffer/],
    ];
    for (const [json, message] of cases) {
      expect(() => readMeshFile(gltf(square, [0, 1, 2], { json }), "gltf", "x"), String(message)).toThrow(message);
    }
  });

  /** A .gltf whose accessors are `data`, each its numbers and type in a buffer view of its own. */
  const gltfOf = (json: object, data: readonly { readonly a: Float32Array | Uint32Array | Uint8Array; readonly type: string; readonly more?: object }[]) => {
    const parts = data.map((d) => new Uint8Array(d.a.buffer)), at: number[] = [];
    let length = 0;
    for (const x of parts) at.push(length), (length += Math.ceil(x.length / 4) * 4);
    const bin = new Uint8Array(length);
    parts.forEach((x, k) => bin.set(x, at[k]!));
    const width = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 } as Record<string, number>;
    return enc(JSON.stringify({
      asset: { version: "2.0" },
      buffers: [{ byteLength: length, uri: `data:application/octet-stream;base64,${btoa(String.fromCharCode(...bin))}` }],
      bufferViews: parts.map((x, k) => ({ buffer: 0, byteOffset: at[k], byteLength: x.length })),
      accessors: data.map((d, k) => ({ bufferView: k, componentType: d.a instanceof Float32Array ? 5126 : d.a instanceof Uint32Array ? 5125 : 5121, count: d.a.length / width[d.type]!, type: d.type, ...d.more })),
      scenes: [{ nodes: [0] }],
      ...json,
    }));
  };
  const corner = { a: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), type: "VEC3" };
  const reach = (m: { positions: Float64Array }) => [0, 1, 2].map((k) => Math.max(...[...m.positions].filter((_, i) => i % 3 === k)));

  it("fills a sparse accessor in from its few values", () => {
    const f = readMeshFile(gltfOf(
      { nodes: [{ mesh: 0 }], meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }] },
      [{ ...corner, more: { sparse: { count: 1, indices: { bufferView: 1, componentType: 5125 }, values: { bufferView: 2 } } } }, { a: new Uint32Array([1]), type: "SCALAR" }, { a: new Float32Array([5, 0, 0]), type: "VEC3" }],
    ), "gltf", "x");
    expect([...f.meshes[0]!.positions]).toEqual([0, 0, 0, 5, 0, 0, 0, 1, 0]);
  });

  // The second way a glTF's nodes are read; a design saved before keeps the first, so what it holds does not move.
  it("poses a mesh by its bones and shapes, repeats an instanced one and leaves a hidden one out, for new imports only", () => {
    const moved = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const posed = gltfOf(
      { nodes: [{ children: [1, 2] }, { mesh: 0, skin: 0, translation: [100, 0, 0] }, { translation: [0, 0, 7] }], skins: [{ joints: [2], inverseBindMatrices: 3 }], meshes: [{ primitives: [{ attributes: { POSITION: 0, JOINTS_0: 1, WEIGHTS_0: 2 } }] }] },
      [corner, { a: new Uint8Array(12), type: "VEC4" }, { a: new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]), type: "VEC4" }, { a: new Float32Array(moved), type: "MAT4" }],
    );
    expect(reach(readMeshFile(posed, "gltf", "x").meshes[0]!)).toEqual([1, 1, 7]);
    expect(reach(readMeshFile(posed, "gltf", "x", 1).meshes[0]!)).toEqual([101, 1, 0]);

    const shaped = gltfOf({ nodes: [{ mesh: 0 }], meshes: [{ weights: [0.5], primitives: [{ attributes: { POSITION: 0 }, targets: [{ POSITION: 1 }] }] }] }, [corner, { a: new Float32Array([0, 0, 4, 0, 0, 4, 0, 0, 4]), type: "VEC3" }]);
    expect(reach(readMeshFile(shaped, "gltf", "x").meshes[0]!)).toEqual([1, 1, 2]);
    expect(reach(readMeshFile(shaped, "gltf", "x", 1).meshes[0]!)).toEqual([1, 1, 0]);

    const many = gltfOf(
      { nodes: [{ children: [1, 2] }, { name: "Bolt", mesh: 0, extensions: { EXT_mesh_gpu_instancing: { attributes: { TRANSLATION: 1 } } } }, { mesh: 0, extensions: { KHR_node_visibility: { visible: false } } }], meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }] },
      [corner, { a: new Float32Array([0, 0, 0, 10, 0, 0, 20, 0, 0]), type: "VEC3" }],
    );
    const now = readMeshFile(many, "gltf", "x");
    expect(now.meshes.map((m) => [m.name, reach(m)[0]])).toEqual([["Bolt 1", 1], ["Bolt 2", 11], ["Bolt 3", 21]]);
    expect(now.warnings).toEqual(["1 node(s) the file hides were left out, with what is under them"]);
    expect(readMeshFile(many, "gltf", "x", 1).meshes).toHaveLength(2);
  });

  it("reads a material's values, the way its image is turned, and vertex colours", () => {
    const image = `data:image/png;base64,${btoa(String.fromCharCode(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0))}`;
    const f = readMeshFile(gltfOf(
      {
        nodes: [{ mesh: 0 }],
        meshes: [{ primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, material: 0 }, { attributes: { POSITION: 0, COLOR_0: 2 }, material: 1 }] }],
        materials: [
          { name: "Tiles", alphaMode: "MASK", alphaCutoff: 0.3, pbrMetallicRoughness: { metallicFactor: 0.2, roughnessFactor: 0.7, baseColorTexture: { index: 0, extensions: { KHR_texture_transform: { offset: [0.5, 0], scale: [2, 4] } } } } },
          { pbrMetallicRoughness: { baseColorFactor: [0, 0, 1, 0.5] }, alphaMode: "BLEND" },
        ],
        textures: [{ source: 0, sampler: 0 }],
        samplers: [{ wrapS: 33071, wrapT: 33648 }],
        images: [{ uri: image }],
      },
      [corner, { a: new Float32Array([0, 0, 1, 0, 0, 1]), type: "VEC2" }, { a: new Float32Array([1, 0, 0, 0, 1, 0, 1, 1, 1]), type: "VEC3" }],
    ), "gltf", "x");
    const paint = f.meshes[0]!.paint!;
    expect(paint.materials[0]).toMatchObject({ name: "Tiles", metallic: 0.2, roughness: 0.7, alphaCutoff: 0.3, colorMap: { image: 0, wrapS: "clamp", wrapT: "mirror" } });
    expect(paint.materials[1]).toMatchObject({ color: "#0000ff", opacity: 0.5, blend: true });
    expect([...paint.uvs!]).toEqual([0.5, 0, 2.5, 0, 0.5, 4, 0, 0, 0, 0, 0, 0]);
    expect([...paint.colors!]).toEqual([255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 0, 0, 0, 255, 0, 255, 255, 255]);
  });

  const tri = (id: string, name = "") =>
    `<object id="${id}" name="${name}"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/></vertices>` +
    `<triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh></object>`;

  it("imports a 3MF's good build items and warns of one that contains itself or names no object", () => {
    const xml = `<model unit="millimeter"><resources>${tri("1", "Good")}<object id="2"><components><component objectid="2"/></components></object></resources>` +
      `<build><item objectid="2"/><item objectid="1"/><item objectid="9"/></build></model>`;
    const f = readMeshFile(zipSync({ "3D/3dmodel.model": enc(xml) }), "3mf", "x");
    expect(f.meshes.map((m) => m.name)).toEqual(["Good"]);
    expect(f.warnings).toEqual(["build item 1: object 2 contains itself", "build item 3: no object 9"]);
    expect(() => readMeshFile(zipSync({ "3D/3dmodel.model": enc(`<model unit="furlong"></model>`) }), "3mf", "x")).toThrow(/unknown unit `furlong`/);
  });

  it("finds the root model through the package relationships, and scales another part's object to the root's unit", () => {
    const rels = `<Relationships><Relationship Target="/3D/main.model" Id="r0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>`;
    const main = `<model unit="micron"><resources></resources><build><item objectid="7" p:path="/3D/other.model"/></build></model>`;
    const other = `<model unit="millimeter"><resources>${tri("7", "Far")}</resources></model>`;
    const f = readMeshFile(zipSync({ "_rels/.rels": enc(rels), "3D/main.model": enc(main), "3D/other.model": enc(other) }), "3mf", "x");
    expect(f.unit).toBe("um");
    expect(f.meshes[0]!.name).toBe("Far");
    // 1 mm in the millimetre part is 1000 µm in the root's micron.
    expect(Array.from(f.meshes[0]!.positions)).toEqual([0, 0, 0, 1000, 0, 0, 0, 1000, 0]);
  });
});

// Findings of the branch's adversarial review (Codex and Claude) that the readers now handle.
describe("reader fixes from review", () => {
  const enc = (text: string) => new TextEncoder().encode(text);
  const tri = (id: string) =>
    `<object id="${id}"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/></vertices>` +
    `<triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh></object>`;

  it("turns a 3MF triangle over under a mirroring placement, and keeps it under a plain one", () => {
    const xml = `<model unit="millimeter"><resources>${tri("1")}<object id="2"><components><component objectid="1"/>` +
      `<component objectid="1" transform="-1 0 0 0 1 0 0 0 1 0 0 0"/></components></object></resources><build><item objectid="2"/></build></model>`;
    const f = readMeshFile(zipSync({ "3D/3dmodel.model": enc(xml) }), "3mf", "x").meshes[0]!;
    // The first copy as written (0 1 2); the mirrored one, its x negated, with its last two corners swapped (3 5 4) so
    // it still turns counter-clockwise seen from +z.
    expect(Array.from(f.triangles)).toEqual([0, 1, 2, 3, 5, 4]);
    expect(Array.from(f.positions.slice(9))).toEqual([0, 0, 0, -1, 0, 0, 0, 1, 0]);
  });

  it("places a component in another part at an offset in that part's unit", () => {
    const rels = `<Relationships><Relationship Target="/3D/main.model" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>`;
    const main = `<model unit="millimeter"><resources></resources><build><item objectid="5" p:path="/3D/inch.model"/></build></model>`;
    const inch = `<model unit="inch"><resources>${tri("1")}<object id="5"><components><component objectid="1" transform="1 0 0 0 1 0 0 0 1 2 0 0"/></components></object></resources></model>`;
    const f = readMeshFile(zipSync({ "_rels/.rels": enc(rels), "3D/main.model": enc(main), "3D/inch.model": enc(inch) }), "3mf", "x");
    // 2 in along x is 50.8 mm, and the triangle's 1 in sides 25.4 mm.
    expect(Array.from(f.meshes[0]!.positions).map((v) => Math.round(v * 1000) / 1000)).toEqual([50.8, 0, 0, 76.2, 0, 0, 50.8, 25.4, 0]);
  });

  it("refuses a binary PLY list whose length is negative instead of reading backwards for ever", () => {
    const head = "ply\nformat binary_little_endian 1.0\nelement vertex 3\nproperty float x\nproperty float y\nproperty float z\n" +
      "element face 1\nproperty list uchar int vertex_indices\nelement junk 1000000\nproperty list char int skipped\nend_header\n";
    const body = new DataView(new ArrayBuffer(36 + 13 + 1));
    [0, 0, 0, 1, 0, 0, 0, 1, 0].forEach((v, i) => body.setFloat32(4 * i, v, true));
    body.setUint8(36, 3);
    [0, 1, 2].forEach((v, i) => body.setInt32(37 + 4 * i, v, true));
    body.setInt8(49, -1);
    const bytes = Uint8Array.from([...enc(head), ...new Uint8Array(body.buffer)]);
    const t = performance.now();
    expect(() => readMeshFile(bytes, "ply", "x")).toThrow(/a PLY list has the length -1/);
    expect(performance.now() - t).toBeLessThan(2000);
  });

  it("refuses a glTF index list of floats, and finds a .gltf whose asset comes after a large embedded buffer", () => {
    const p = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0]);
    const bytes = new Uint8Array(p.buffer);
    const uri = `data:application/octet-stream;base64,${btoa(String.fromCharCode(...bytes))}`;
    const json = (indexType: number, pad = "") => `{"buffers":[{"byteLength":48,"uri":"${uri}"}],"pad":"${pad}","asset":{"version":"2.0"},` +
      `"bufferViews":[{"buffer":0,"byteLength":36},{"buffer":0,"byteOffset":36,"byteLength":12}],` +
      `"accessors":[{"bufferView":0,"componentType":5126,"count":3,"type":"VEC3"},{"bufferView":1,"componentType":${indexType},"count":3,"type":"SCALAR"}],` +
      `"meshes":[{"primitives":[{"attributes":{"POSITION":0},"indices":1}]}]}`;
    expect(() => readMeshFile(enc(json(5126)), "gltf", "x")).toThrow(/index accessor 1 is not a list of whole numbers/);
    const late = enc(json(5125, " ".repeat(100_000)));
    expect(sniffMeshFormat(late)).toBe("gltf");
    // Float bits of 0 are the index 0: the list reads as a triangle of three equal corners, which is left out; the mesh
    // keeps its place in the file.
    expect(readMeshFile(late, "gltf", "x")).toMatchObject({ meshes: [{ name: "x" }], warnings: ["1 triangle(s) with a repeated corner were left out"] });
  });
});

// A file the user picks, or one stored in a shared project and read again on every replay, may be built to make a
// reader work without end. Each case here is a few hundred bytes that took hours (or ran out of memory) before the
// readers bounded their work; each must now be refused as a MeshReadError within a second.
describe("crafted files are refused quickly", () => {
  const enc = (text: string) => new TextEncoder().encode(text);
  const zip3mf = (xml: string) => zipSync({ "3D/3dmodel.model": enc(xml) });
  const refusedQuickly = (read: () => unknown, message: RegExp) => {
    const t = performance.now();
    let thrown: unknown = null;
    try {
      read();
    } catch (e) {
      thrown = e;
    }
    const took = performance.now() - t;
    expect(thrown).toBeInstanceOf(MeshReadError);
    expect((thrown as Error).message).toMatch(message);
    // Within a second alone; the bound leaves room for a loaded machine running every suite at once.
    expect(took).toBeLessThan(5000);
  };

  it("refuses a 3MF whose components share a child 40 levels deep (2^40 placements)", () => {
    let objects = `<object id="40" type="model"><components></components></object>`;
    for (let i = 39; i >= 0; i--) objects += `<object id="${i}" type="model"><components><component objectid="${i + 1}"/><component objectid="${i + 1}"/></components></object>`;
    const bytes = zip3mf(`<model unit="millimeter"><resources>${objects}</resources><build><item objectid="0"/></build></model>`);
    refusedQuickly(() => readMeshFile(bytes, "3mf", "x"), /more than 1000000 times/);
  });

  it("refuses a glTF whose nodes share a child 40 levels deep", () => {
    const nodes = Array.from({ length: 41 }, (_, i) => (i < 40 ? { children: [i + 1, i + 1] } : {}));
    const bytes = enc(JSON.stringify({ asset: { version: "2.0" }, scenes: [{ nodes: [0] }], nodes }));
    refusedQuickly(() => readMeshFile(bytes, "gltf", "x"), /more than 1000000 times/);
  });

  it("refuses a 3MF with an unclosed comment opener repeated (quadratic for a regex scan)", () => {
    const bytes = zip3mf("<!--".repeat(200_000));
    refusedQuickly(() => readMeshFile(bytes, "3mf", "x"), /comment is not closed/);
  });

  it("refuses a 3MF tag whose quote never closes, and reads quoted > in attributes", () => {
    refusedQuickly(() => readMeshFile(zip3mf(`<model unit="millimeter"><object id="1" name='${"<a ".repeat(100_000)}`), "3mf", "x"), /malformed/);
    const xml = `<model unit="millimeter"><resources><object id="1" name="a > b"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/>
<vertex x="0" y="1" z="0"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh></object></resources><build><item objectid="1"/></build></model>`;
    expect(readMeshFile(zip3mf(xml), "3mf", "x").meshes[0]!.name).toBe("a > b");
  });

  it("refuses a 3MF that places one many-pointed object again and again without nesting", () => {
    const vertices = `<vertex x="0" y="0" z="0"/>`.repeat(100_000);
    const items = `<item objectid="1"/>`.repeat(201);
    const bytes = zip3mf(`<model unit="millimeter"><resources><object id="1"><mesh><vertices>${vertices}</vertices></mesh></object></resources><build>${items}</build></model>`);
    refusedQuickly(() => readMeshFile(bytes, "3mf", "x"), /more than 5000000 points/);
  });

  it("refuses a glTF accessor with no buffer view (zero-filled at any count, so no bytes back it)", () => {
    const primitives = Array.from({ length: 40 }, () => ({ attributes: { POSITION: 0 }, indices: 1 }));
    const json = {
      asset: { version: "2.0" },
      meshes: [{ primitives }],
      accessors: [{ componentType: 5126, count: 1_000_000, type: "VEC3" }, { componentType: 5125, count: 3, type: "SCALAR" }],
    };
    refusedQuickly(() => readMeshFile(enc(JSON.stringify(json)), "gltf", "x"), /accessor 0 has no buffer view/);
  });

  it("refuses a glTF accessor count too large to allocate, and a version that is not a string", () => {
    const huge = { asset: { version: "2.0" }, meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }], accessors: [{ componentType: 5126, count: 1e12, type: "VEC3" }] };
    refusedQuickly(() => readMeshFile(enc(JSON.stringify(huge)), "gltf", "x"), /more than 5000000 points/);
    refusedQuickly(() => readMeshFile(enc(JSON.stringify({ asset: { version: 2 } })), "gltf", "x"), /is not 2\.0/);
    // A field of the wrong type the reader does not check is still the file's fault.
    const wrong = { asset: { version: "2.0" }, scenes: [{ nodes: 5 }] };
    refusedQuickly(() => readMeshFile(enc(JSON.stringify(wrong)), "gltf", "x"), /GLTF file is malformed/);
  });

  it("passes over a PLY element without properties whatever count it names", () => {
    const ply = "ply\nformat ascii 1.0\nelement vertex 3\nproperty float x\nproperty float y\nproperty float z\n" +
      "element face 1\nproperty list uchar int vertex_indices\nelement junk 1000000000000000\nend_header\n0 0 0\n1 0 0\n0 1 0\n3 0 1 2\n";
    const t = performance.now();
    expect(Array.from(readMeshFile(enc(ply), "ply", "Tri").meshes[0]!.triangles)).toEqual([0, 1, 2]);
    expect(performance.now() - t).toBeLessThan(2000);
  });
});

describe("import", () => {
  const stl = stlBinary([{ positions: cube().positions, indices: cube().indices }], "Cube").bytes;

  it("scales by the unit given", () => {
    const r = importMeshFile(readMeshFile(stl, "stl", "Cube"), { units: "cm", gap: 0 });
    expect(r.unit).toBe("cm");
    expect(measureMesh(r.meshes[0]!.mesh).bbox.max).toEqual([100, 100, 100]);
  });

  // Value: protects=decision 14 (a file's unit is never assumed); fails_when=an STL without units imports as mm;
  // why_new=upstream defaults the unit to mm.
  it("refuses an STL without a unit", () => {
    expect(() => importMeshFile(readMeshFile(stl, "stl", "Cube"), { gap: 0 })).toThrow(MeshReadError);
  });

  it("refuses coordinates out of range at the unit", () => {
    const big = stlBinary([{ positions: Float64Array.from(cube().positions, (x) => x * 1e7), indices: cube().indices }], "Big").bytes;
    expect(() => importMeshFile(readMeshFile(big, "stl", "Big"), { units: "m", gap: 0 })).toThrow("mesh `Big` reaches 100000000 from the origin, which at m is 100000000000 mm, past the limit of 1000000000 mm; units that fit: mm, cm");
  });

  // Value: protects=a mesh past the coordinate limit at its unit is refused with the limit, how far the file reaches and
  // the units that fit (upstream #34258, mesh_out_of_range_at_a_unit_names_the_limit_the_reach_and_the_units_that_fit);
  // fails_when=the message leaves out what to change, or a reach a hair past the limit prints as the limit;
  // why_new=the refusal said "out of range at this unit" alone; seam=importMeshFile; no_claim=the readers' own limits.
  it("names the reach of a mesh out of range and the units that fit", () => {
    const at = (text: string, units: "mm" | "cm" | "m" | "in") => importMeshFile(readMeshFile(new TextEncoder().encode(text), "obj", "x"), { units, gap: 0 });
    const part = "o part\nv 4000000 0 0\nv 4000010 0 0\nv 4000000 10 0\nv 4000000 0 10\nf 1 3 2\nf 1 2 4\nf 1 4 3\nf 2 3 4\n";
    expect(() => at(part, "m")).toThrow("mesh `part` reaches 4000010 from the origin, which at m is 4000010000 mm, past the limit of 1000000000 mm; units that fit: mm, cm, in");
    expect(() => at("o big\nv 2e9 0 0\nv 0 1 0\nv 0 0 1\nf 1 2 3\n", "cm")).toThrow(/; no unit brings it within the limit; move it nearer the origin in the file$/u);
    expect(at(part, "mm").meshes).toHaveLength(1);
    expect(at(part, "in").meshes).toHaveLength(1);
    expect(() => at("o hair\nv 1000000.0001 0 0\nv 0 1 0\nv 0 0 1\nf 1 2 3\n", "m")).toThrow("mesh `hair` reaches 1000000.0001 from the origin, which at m is 1000000000.1 mm, past the limit of 1000000000 mm; units that fit: mm, cm, in, ft");
  });

  it("stands a Y-up file up", () => {
    const r = importMeshFile(readMeshFile(stl, "stl", "Cube"), { units: "mm", gap: 0, up: "y" });
    expect(measureMesh(r.meshes[0]!.mesh).bbox).toEqual({ min: [0, -10, 0], max: [10, 0, 10] });
    expect(r.meshes[0]!.kind).toBe("body");
    expect(measureMesh(r.meshes[0]!.mesh).volume_mm3).toBeCloseTo(1000, 9);
  });
});

describe("the import dialog's preview", () => {
  const file = readMeshFile(stlBinary([{ positions: cube().positions, indices: cube().indices }], "Cube").bytes, "stl", "Cube");

  it("gives each mesh's size and state at the unit chosen", () => {
    const p = previewMeshImport(file, { units: "cm", gap: 0 });
    if ("error" in p) throw new Error(p.error);
    expect(p.statedUnit).toBeUndefined();
    expect(p.meshes).toEqual([{ name: "Cube", triangles: 12, min: [0, 0, 0], size: [100, 100, 100], kind: "body", open: 0, overShared: 0, collapsed: 0 }]);
  });

  it("gives the refusal instead of throwing", () => {
    expect(previewMeshImport(file, { gap: 0 })).toEqual({ format: "stl", error: "a STL file states no unit: name the unit its coordinates are in" });
  });

  it("gives the unit a 3MF states, so the dialog fills it in", () => {
    const threemf = readMeshFile(write3mf([{ name: "Cube", mesh: { positions: cube().positions, indices: cube().indices } }], "in").bytes, "3mf", "Cube");
    const p = previewMeshImport(threemf, { gap: 0 });
    if ("error" in p) throw new Error(p.error);
    expect(p.statedUnit).toBe("in");
    expect(p.unit).toBe("in");
  });
});

describe("what a mesh file's reader leaves out", () => {
  const enc = (text: string) => new TextEncoder().encode(text);
  const cubeBytes = () => stlBinary([cube()], "Cube").bytes.slice();
  const facet = (last: string) => `facet normal 0 0 1\n outer loop\n  vertex 0 0 0\n  vertex 1 0 0\n  vertex ${last}\n endloop\nendfacet\n`;
  const read = (bytes: Uint8Array) => {
    const f = readMeshFile(bytes, "stl", "x");
    return { triangles: f.meshes[0]!.triangles.length / 3, warnings: f.warnings };
  };

  // Value: protects=an STL's import says which triangles it left out, binary or text, and nothing about a clean file or a
  // header count of 0 (upstream #34817, stl_import_says_which_triangles_it_left_out and the three tests beside it);
  // fails_when=a facet with a bad vertex, or one that is never ended, goes without a word, or a kept triangle changes;
  // why_new=an STL's warnings were always empty; seam=readStl; no_claim=a truncated binary STL by its name (its bytes
  // are not taken for a mesh file).
  it("counts an STL's unusable triangles", () => {
    expect(read(cubeBytes())).toEqual({ triangles: 12, warnings: [] });
    const zero = cubeBytes();
    new DataView(zero.buffer).setUint32(80, 0, true);
    expect(read(zero)).toEqual({ triangles: 12, warnings: [] });
    // Triangle 0 has a NaN x, triangle 1 a coordinate of 1e10.
    const bad = cubeBytes();
    new DataView(bad.buffer).setFloat32(96, NaN, true);
    new DataView(bad.buffer).setFloat32(146, 1e10, true);
    const said = (n: number) => `${n} STL triangle(s) were left out: a coordinate is missing, not a number or out of range, or the facet is not three vertices or is never ended`;
    expect(read(bad)).toEqual({ triangles: 10, warnings: [said(2)] });
    expect(read(cubeBytes().slice(0, 84 + 10 * 50))).toEqual({ triangles: 10, warnings: ["the STL ends early: its header counts 2 more triangle(s) than the file holds, and they are missing"] });
    // A vertex that is not a number, and a facet the file ends inside.
    expect(read(enc(`solid t\n${facet("0 1 0")}${facet("1 1 0")}${facet("0 1 x")}facet normal 0 0 1\n outer loop\n  vertex 0 0 0\n`))).toEqual({ triangles: 2, warnings: [said(2)] });
    // A facet that starts before the one before it ended runs into it: both are left out.
    expect(read(enc(`solid t\n${facet("0 1 0")}facet normal 0 0 1\n outer loop\n  vertex 0 0 0\n  vertex 1 0 0\n${facet("0 1 0")}`))).toEqual({ triangles: 1, warnings: [said(2)] });
    // One without a readable vertex counts too, at the end of the file or before the next facet.
    expect(read(enc(`solid t\n${facet("0 1 0")}facet normal 0 0 1\n outer loop\n`))).toEqual({ triangles: 1, warnings: [said(1)] });
    expect(read(enc(`solid t\nfacet normal 0 0 1\n outer loop\n  vertex a b c\n${facet("0 1 0")}`))).toEqual({ triangles: 1, warnings: [said(1)] });
  });

  // Value: protects=an ASCII STL is read whatever case its keywords are in and saved as UTF-8 or UTF-16, a binary one
  // whose header looks like either stays binary, and a file too short says so (upstream #35808,
  // ascii_stl_in_capitals_or_utf16_is_read); fails_when=such a file is no mesh file to Insert Mesh, or a binary STL is
  // read as text; why_new=the reader wanted lower case UTF-8; seam=sniffMeshFormat, readStl.
  it("reads an ASCII STL in capitals or UTF-16", () => {
    const lower = `solid t\n${facet("0 1 0")}${facet("1 1 0")}endsolid t\n`;
    const want = readMeshFile(enc(lower), "stl", "x").meshes[0]!.positions;
    expect(want).toHaveLength(18);
    const utf16 = (text: string, little: boolean) => {
      const out = new DataView(new ArrayBuffer(2 * text.length + 2));
      [0xfeff, ...Array.from(text, (c) => c.charCodeAt(0))].forEach((u, i) => out.setUint16(2 * i, u, little));
      return new Uint8Array(out.buffer);
    };
    for (const bytes of [enc(lower.toUpperCase()), enc(lower.replaceAll("vertex", "Vertex").replaceAll("solid", "Solid")), enc(`\ufeff${lower}`), utf16(lower, true), utf16(lower, false)]) {
      expect(sniffMeshFormat(bytes)).toBe("stl");
      expect(readMeshFile(bytes, "stl", "x").meshes[0]!.positions).toEqual(want);
    }
    // Only a line that starts with `facet` makes a file text.
    for (const header of [enc("SOLID exported by something"), Uint8Array.from([0xff, 0xfe, ...enc("binary header")]), utf16("solid", true), enc("SOLID facet normals"), enc("solid facet normals")]) {
      for (const count of [12, 0]) {
        const bytes = cubeBytes();
        bytes.fill(0, 0, 80);
        bytes.set(header);
        new DataView(bytes.buffer).setUint32(80, count, true);
        expect(sniffMeshFormat(bytes)).toBe("stl");
        expect(read(bytes)).toEqual({ triangles: 12, warnings: [] });
      }
    }
    for (const text of ["", "solid", "solid x\nendsolid x\n"]) expect(() => readMeshFile(enc(text), "stl", "x")).toThrow(`the file is ${text.length} byte(s), too short for an STL`);
  });

  // Value: protects=an OBJ's lines, points and free-form elements are counted as left out, a data line that ends in a
  // backslash goes on in the next, and a file whose faces are all unreadable says so (upstream #34876, #35807);
  // fails_when=a long face written over two lines is dropped, a name that ends in a backslash swallows the next line, or
  // the refusal says the file has no faces; why_new=none of it was read or said; seam=readObj.
  it("says what an OBJ holds beside faces, and joins a line that goes on", () => {
    const obj = (text: string) => readMeshFile(enc(text), "obj", "x");
    const three = "v 0 0 0\nv 1 0 0\nv 0 1 0\n";
    expect(obj(`${three}f 1 2 3\nl 1 2\nl 2 3\np 1\ncurv 0 1 1 2 3\nsurf 0 1 0 1 1 2 3\n`).warnings).toEqual([
      "2 line (l) element(s) are not faces and were left out",
      "1 point (p) element(s) are not faces and were left out",
      "2 free-form curve or surface (curv, curv2, surf) element(s) are not faces and were left out",
    ]);
    const quad = obj("v 0 0 0\nv 1 0 \\\n0\nv 0 1 0\nv 1 1 0\nf 1 2 \\\n  4 \\\n3\n");
    expect([quad.warnings, quad.meshes[0]!.positions.length / 3, quad.meshes[0]!.triangles.length / 3, Array.from(quad.meshes[0]!.positions.subarray(3, 6))]).toEqual([[], 4, 2, [1, 0, 0]]);
    expect(obj(`o C:\\parts\\\n${three}f 1 2 3\n`)).toMatchObject({ warnings: [], meshes: [{ name: "C:\\parts\\" }] });
    for (const text of [`${three}f 1 2 3 \\`, `${three.trimEnd()} # note \\\nf 1 2 3\n`, `${three}f 1 2 \\\n3 # done\n`]) expect(obj(text).meshes[0]!.triangles.length / 3, text).toBe(1);
    // The first way of reading, a design made before, reads the two halves as two lines.
    expect(readMeshFile(enc(`${three}f 1 2 3\nf 1 2 \\\n3\n`), "obj", "x", 1)).toMatchObject({ warnings: ["1 vertex or face line(s) could not be read and were left out"] });
    for (const text of ["v nan 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n", `${three}f 1 2 4\n`, `${three}f 0 1 2\n`, "v 0 0 0\nv 1 0 0\nf 1 2\n"]) expect(() => obj(text), text).toThrow(/^OBJ has no usable faces: \d+ vertex or face line\(s\) could not be read/u);
    for (const text of ["", "v 0 0 0\nl 1 1\n", "v nan 0 0\n"]) expect(() => obj(text), text).toThrow(/^OBJ has no faces$/u);
  });

  // Value: protects=a concave OBJ or PLY face is split inside its outline, from whichever corner it starts, and a face
  // nothing fills better keeps its fan (upstream #37681, a_concave_face_keeps_its_notch and polygon.rs's tests);
  // fails_when=the notch of an L is covered, a triangle turns over, a corner written twice brings the fan back, or a
  // face that crosses itself loses triangles; why_new=every face was a fan; seam=beyondAFan, readObj, readPly.
  it("keeps the notch of a concave face", () => {
    type P = [number, number, number];
    const areas = (at: (i: number) => ArrayLike<number>, t: ArrayLike<number>) => Array.from({ length: t.length / 3 }, (_, k) => {
      const [a, b, c] = [at(t[3 * k]!), at(t[3 * k + 1]!), at(t[3 * k + 2]!)];
      const [u, v] = [[0, 1, 2].map((i) => b[i]! - a[i]!), [0, 1, 2].map((i) => c[i]! - a[i]!)] as [number[], number[]];
      return [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!].map((x) => x / 2);
    });
    const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
    const ell: [number, number][] = [[0, 0], [2, 0], [2, 1], [1, 1], [1, 2], [0, 2]];
    for (let start = 0; start < 6; start++) {
      const round = (k: number) => (start + k) % 6;
      const faces = [[5, 4, 3, 2, 1, 0].map(round), [0, 1, 2, 3, 4, 5].map((k) => round(k) + 6), ...ell.map((_, k) => [k, (k + 1) % 6, ((k + 1) % 6) + 6, k + 6])];
      const text = [...[0, 1].flatMap((z) => ell.map(([x, y]) => `v ${x} ${y} ${z}`)), ...faces.map((f) => `f ${f.map((i) => i + 1).join(" ")}`)].join("\n");
      const plate = readMeshFile(enc(text), "obj", "plate").meshes[0]!;
      const at = (i: number) => plate.positions.subarray(3 * i, 3 * i + 3);
      expect(plate.triangles.length / 3).toBe(2 * 4 + 6 * 2);
      expect(sum(areas(at, plate.triangles).map((n) => Math.hypot(...n))), `corner ${start}`).toBeCloseTo(2 * 3 + 8, 12);
      expect(measureMesh(weldMesh(plate.positions, plate.triangles, 0)).volume_mm3).toBeCloseTo(3, 12);
    }
    // A quad with one corner pushed in is cut along its other diagonal, its faces before its vertices too.
    const [vertex, face] = ["element vertex 4\nproperty float x\nproperty float y\nproperty float z\n", "element face 1\nproperty list uchar uint vertex_index\n"];
    for (const [elements, rows] of [[vertex + face, "4 0 0\n1 1 0\n0 4 0\n0 0 0\n4 0 1 2 3\n"], [face + vertex, "4 0 1 2 3\n4 0 0\n1 1 0\n0 4 0\n0 0 0\n"]]) {
      const bytes = enc(`ply\nformat ascii 1.0\n${elements}end_header\n${rows}`);
      const corners = (reading?: 1) => { const t = readMeshFile(bytes, "ply", "Dart", reading).meshes[0]!.triangles; return [0, 3].map((k) => Array.from(t.subarray(k, k + 3)).sort()).sort(); };
      expect(corners()).toEqual([[0, 1, 3], [1, 2, 3]]);
      expect(corners(1)).toEqual([[0, 1, 2], [0, 2, 3]]);
    }
    // A comb of `teeth` teeth: its base 1 high, and half as much again in the teeth.
    const comb = (teeth: number): P[] => [[2 * teeth, 0, 1], [2 * teeth, 3, 1], ...Array.from({ length: teeth }, (_, i) => teeth - 1 - i).flatMap((k): P[] => [[2 * k + 1, 1, 1], [2 * k, 3, 1]]), [0, 0, 1]];
    const flat: P[] = ell.map(([x, y]) => [x, y, 0]);
    const from2: P[] = [...flat.slice(1), flat[0]!];
    const line: P[] = [[2, 0, 0], [2, 1, 0], [1, 1, 0], [1, 2, 0], [0, 2, 0], [0, 1, 0], [0, 0, 0], [1, 0, 0]];
    for (const [corners, area, whole] of [[comb(40), 160, 81], [from2, 3, 4], [[...from2, from2[0]!, from2[0]!], 3, 4], [from2.flatMap((p) => [p, p]), 3, 4], [line, 3, 6]] as [P[], number, number][]) {
      const split = beyondAFan(corners)!;
      const z = areas((i) => corners[i]!, split.flat()).map((n) => n[2]!);
      expect(split).toHaveLength(corners.length - 2);
      expect(z.every((a) => a >= 0)).toBe(true);
      expect(z.filter((a) => a > 1e-12)).toHaveLength(whole);
      expect(sum(z)).toBeCloseTo(area, 9);
      // Every corner is used, one in line with its neighbours too, so the face beside it still meets it.
      expect(new Set(split.flat()).size).toBe(corners.length);
    }
    // Nothing better than the fan: a convex face, one that crosses itself or runs back along its side, one too long.
    expect(beyondAFan([[0, 0, 0], [2, 0, 0], [2, 2, 0], [0, 2, 0]])).toBeNull();
    expect(beyondAFan([[0, 0, 0], [3, 3, 0], [3, 0, 0], [0, 2, 0]])).toBeNull();
    expect(beyondAFan([[0, 0, 0], [2, 0, 0], [2, 1, 0], [3, 0, 0]])).toBeNull();
    expect(beyondAFan(comb(100))).not.toBeNull();
    expect(beyondAFan(comb(5000))).toBeNull();
    const started = performance.now();
    expect(beyondAFan(comb(4990))).toHaveLength(9981);
    expect(performance.now() - started).toBeLessThan(5000);
  });

  // Value: protects=a 3MF's slice stacks are left out and said, their 2D vertices no mesh's (upstream #35823,
  // a_slice_stack_is_left_out_and_said); fails_when=a stack goes without a word, or a file of stacks alone is refused
  // without naming them; why_new=the reader passed them over silently; seam=read3mf.
  it("says that a 3MF's slice stacks are not read", () => {
    const stack = '<s:slicestack id="7" zbottom="0"><s:slice ztop="0.5"><s:vertices><s:vertex x="0" y="0"/><s:vertex x="1" y="0"/></s:vertices><s:polygon startv="0"><s:segment v2="1"/></s:polygon></s:slice></s:slicestack>';
    const tri = '<object id="1" name="Tri"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh></object>';
    const file = (resources: string, item = "1") => zipSync({ "3D/3dmodel.model": enc(`<model unit="millimeter" xmlns:s="http://schemas.microsoft.com/3dmanufacturing/slice/2015/07"><resources>${resources}</resources><build><item objectid="${item}"/></build></model>`) });
    const note = (n: number) => `${n} slice stack(s) of the 3MF slice extension are not read: a body comes from the meshes of the objects`;
    expect(readMeshFile(file(tri), "3mf", "x").warnings).toEqual([]);
    expect(readMeshFile(file(stack + tri), "3mf", "x")).toMatchObject({ meshes: [{ name: "Tri" }], warnings: [note(1)] });
    expect(readMeshFile(file(`${tri}${stack}<s:slicestack id="8"/>`), "3mf", "x").warnings).toEqual([note(2)]);
    expect(() => readMeshFile(file(`${stack}<object id="1" slicestackid="7"/>`), "3mf", "x")).toThrow(note(1));
    expect(() => readMeshFile(file('<s:slicestack id="8"/>', "9"), "3mf", "x")).toThrow(`build item 1: no object 9 (${note(1)})`);
  });
});
