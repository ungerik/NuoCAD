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

  it("leaves points and lines out with a warning", () => {
    const f = readMeshFile(gltf(square, [0, 1, 2], { primitives: [{ attributes: { POSITION: 0 }, mode: 0 }, { attributes: { POSITION: 0 }, indices: 1 }] }), "gltf", "x");
    expect(f.meshes[0]!.triangles.length).toBe(3);
    expect(f.warnings).toEqual(["1 primitive(s) of points or lines were left out"]);
  });

  it("refuses compression, a buffer in another file, sparse accessors and an accessor past its buffer", () => {
    const cases: [object, RegExp][] = [
      [{ extensionsRequired: ["KHR_draco_mesh_compression"] }, /needs KHR_draco_mesh_compression, which NuoCAD does not read/],
      [{ buffers: [{ byteLength: 60, uri: "part.bin" }] }, /keeps buffer 0 in another file \(part\.bin\)/],
      [{ accessors: [{ bufferView: 0, componentType: 5126, count: 4, type: "VEC3", sparse: { count: 1 } }] }, /sparse accessors are not read/],
      [{ accessors: [{ bufferView: 0, componentType: 5126, count: 5, type: "VEC3" }] }, /accessor 0 reaches past its buffer/],
    ];
    for (const [json, message] of cases) {
      expect(() => readMeshFile(gltf(square, [0, 1, 2], { json }), "gltf", "x"), String(message)).toThrow(message);
    }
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
    // Float bits of 0 are the index 0: the list reads as a triangle of three equal corners, which still parses.
    expect(readMeshFile(late, "gltf", "x").meshes[0]!.triangles.length).toBe(3);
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
    expect(() => importMeshFile(readMeshFile(big, "stl", "Big"), { units: "m", gap: 0 })).toThrow(/out of range/);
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
