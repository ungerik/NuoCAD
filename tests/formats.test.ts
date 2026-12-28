// File formats made into a .glb as a file is inserted (src/formats/, "File formats" in
// docs/plans/2026-11-18-extensions-mesh-assemblies.md, decision 71): glTF in several files, compressed glTF, zips, and the
// importers extensions register; and the materials a .glb brings in with its meshes (decision 69).

import { zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { loadCadRuntime } from "../src/lib/index.js";
import { convertFile, type Converted } from "../src/formats/convert.js";
import { writeGlb, type GlbScene } from "../src/formats/glb.js";
import { fileFinder, importerError, pathParts, type FileImporter } from "../src/formats/importer.js";
import { importMeshFile, readMeshFile } from "../src/mesh/import.js";
import { openGltf } from "../src/mesh/read/gltfFile.js";
import { mapMesh } from "../src/mesh/trimesh.js";
import { extensionError } from "../src/ops/registry.js";
import { encodePng } from "./image-fixtures.js";

const text = (v: unknown) => new TextEncoder().encode(typeof v === "string" ? v : JSON.stringify(v));
const base64 = (b: Uint8Array) => Buffer.from(b).toString("base64");
const png = (r: number, g: number, b: number) => encodePng(2, 2, new Uint8Array([0, 1, 2, 3].flatMap(() => [r, g, b, 255])));

/** A tetrahedron with a corner at the origin and edges of 1 along the axes, facing out. */
const POSITIONS = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]);
const UVS = new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]);
const INDICES = new Uint32Array([0, 2, 1, 0, 1, 3, 1, 2, 3, 0, 3, 2]);

/** The tetrahedron, its first two triangles red plastic and the others a picture on metal. */
const twoMaterials = (): GlbScene => ({
  meshes: [{ name: "Tetra", positions: POSITIONS, uvs: UVS, parts: [{ indices: INDICES.slice(0, 6), material: 0 }, { indices: INDICES.slice(6), material: 1 }] }],
  materials: [
    { name: "Red", color: "#c81e28", opacity: 0.5, metallic: 0, roughness: 0.4 },
    { name: "Plate", color: "#ffffff", opacity: 1, metallic: 1, roughness: 0.25, colorMap: { image: 0, wrapS: "repeat", wrapT: "mirror" }, normalMap: { image: 1, wrapS: "clamp", wrapT: "clamp", scale: 0.5 } },
  ],
  images: [{ name: "plate", bytes: png(40, 90, 200) }, { bytes: png(128, 128, 255) }],
});

const made = (r: Converted) => {
  if (!r.ok || r.kept) throw new Error(`not converted: ${JSON.stringify(r)}`);
  return r;
};
const tetra = (bytes: Uint8Array) => {
  const m = importMeshFile(readMeshFile(bytes, "glb", "x"), { gap: 0 }).meshes[0]!;
  return { triangles: m.mesh.indices.length / 3, kind: m.kind };
};

describe("a written .glb", () => {
  it("reads back with its triangles, materials and places on the images", () => {
    const bytes = writeGlb(twoMaterials());
    expect(writeGlb(twoMaterials())).toEqual(bytes);
    const mesh = readMeshFile(bytes, "glb", "x").meshes[0]!;
    expect(mesh.name).toBe("Tetra");
    expect([...mesh.paint!.materialOf]).toEqual([0, 0, 1, 1]);
    const [red, plate] = mesh.paint!.materials;
    expect(red).toMatchObject({ name: "Red", color: "#c81e28", opacity: 0.5, metallic: 0, roughness: 0.4 });
    expect(red!.colorMap).toBeUndefined();
    expect(plate).toMatchObject({ name: "Plate", metallic: 1, roughness: 0.25, colorMap: { image: 0, wrapS: "repeat", wrapT: "mirror" }, normalMap: { image: 1, wrapS: "clamp", wrapT: "clamp", scale: 0.5 } });
    // The third triangle's corners are the vertices 1, 2 and 3.
    expect([...mesh.paint!.uvs!.slice(12, 18)]).toEqual([1, 0, 0, 1, 1, 1]);
  });

  // The paint is held per triangle corner, so whatever changes the triangles has to carry it along.
  it("keeps each triangle's material and image places through the weld and a mirror", () => {
    const { mesh } = importMeshFile(readMeshFile(writeGlb(twoMaterials()), "glb", "x"), { gap: 0, up: "z", units: "mm" }).meshes[0]!;
    const uvAt = (m: typeof mesh) => {
      const seen = new Map<string, string>();
      m.indices.forEach((v, k) => seen.set([0, 1, 2].map((a) => Math.abs(m.positions[3 * v + a]!)).join(), [m.paint!.uvs![2 * k], m.paint!.uvs![2 * k + 1]].join()));
      return seen;
    };
    const expected = new Map([["0,0,0", "0,0"], ["1,0,0", "1,0"], ["0,1,0", "0,1"], ["0,0,1", "1,1"]]);
    expect(uvAt(mesh)).toEqual(expected);
    const mirrored = mapMesh(mesh, (x, y, z) => [-x, y, z], true);
    expect(uvAt(mirrored)).toEqual(expected);
    expect([...mirrored.paint!.materialOf]).toEqual([...mesh.paint!.materialOf]);
  });
});

describe("a glTF that a design cannot keep as it is", () => {
  const bin = new Uint8Array(POSITIONS.byteLength + INDICES.byteLength);
  bin.set(new Uint8Array(POSITIONS.buffer));
  bin.set(new Uint8Array(INDICES.buffer), POSITIONS.byteLength);
  const separate = (more: object = {}) => ({
    asset: { version: "2.0" },
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ name: "Tetra", primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 0 }] }],
    materials: [{ name: "M", pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
    textures: [{ source: 0 }],
    images: [{ uri: "textures/blue%20plate.png" }],
    buffers: [{ byteLength: bin.length, uri: "part.bin" }],
    bufferViews: [{ buffer: 0, byteLength: POSITIONS.byteLength }, { buffer: 0, byteOffset: POSITIONS.byteLength, byteLength: INDICES.byteLength }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 4, type: "VEC3" }, { bufferView: 1, componentType: 5125, count: 12, type: "SCALAR" }],
    ...more,
  });

  it("is refused without its shapes, taken without an image, and whole with both", async () => {
    const file = { name: "part.gltf", bytes: text(separate()) };
    const bare = await convertFile(file, []);
    expect(bare).toMatchObject({ ok: false, missing: ["part.bin", "textures/blue%20plate.png"] });
    expect(!bare.ok && bare.error.what).toContain("keeps its shapes in another file (part.bin)");
    const plain = made(await convertFile({ ...file, files: { "part.bin": bin } }, []));
    expect(plain).toMatchObject({ source: { file: "part.gltf", format: "gltf" }, title: "glTF", missing: ["textures/blue%20plate.png"] });
    expect(tetra(plain.bytes)).toEqual({ triangles: 4, kind: "body" });
    // Picked in a dialog a file has no folder: its name alone finds it.
    const whole = made(await convertFile({ ...file, files: { "part.bin": bin, "blue plate.png": png(0, 0, 255) } }, []));
    expect(whole.missing).toEqual([]);
    expect(openGltf(whole.bytes).json.images).toHaveLength(1);
    expect(readMeshFile(whole.bytes, "glb", "x").meshes[0]!.paint!.materials[0]!.colorMap).toMatchObject({ image: 0 });
  });

  it("goes in as it is when it is one plain file, and so does a file of another format", async () => {
    const one = separate({ images: undefined, textures: undefined, materials: [{}], buffers: [{ byteLength: bin.length, uri: `data:application/octet-stream;base64,${base64(bin)}` }] });
    expect(await convertFile({ name: "one.gltf", bytes: text(one) }, [])).toEqual({ ok: true, kept: true });
    expect(await convertFile({ name: "two.glb", bytes: writeGlb(twoMaterials()) }, [])).toEqual({ ok: true, kept: true });
    expect(await convertFile({ name: "a.obj", bytes: text("v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n") }, [])).toEqual({ ok: true, kept: true });
  });

  // The tetrahedron with its image places, encoded with Google's draco3d 1.5.7 at 12 and 10 bits.
  const DRACO = "RFJBQ08CAgEBAAAABAQBAwAAAS8BARD/AmZAAv8AAAAAAAEACQMAAAIBAwkCAAECAQEBAAMDARABMAMAUIIkkQQAAAAA/w8AAAAAAAAAAAAAAAAAAAAAgD8MAQEBAAMDASABIAMA8IMLBgAAAAD/AwAAAAAAAAAAAAAAAIA/Cg==";
  it("is decompressed when Draco packed it", async () => {
    const packed = Buffer.from(DRACO, "base64");
    const json = {
      asset: { version: "2.0" },
      extensionsUsed: ["KHR_draco_mesh_compression"],
      extensionsRequired: ["KHR_draco_mesh_compression"],
      nodes: [{ mesh: 0 }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, indices: 2, extensions: { KHR_draco_mesh_compression: { bufferView: 0, attributes: { POSITION: 0, TEXCOORD_0: 1 } } } }] }],
      accessors: [{ componentType: 5126, count: 4, type: "VEC3" }, { componentType: 5126, count: 4, type: "VEC2" }, { componentType: 5125, count: 12, type: "SCALAR" }],
      buffers: [{ byteLength: packed.length, uri: `data:application/octet-stream;base64,${DRACO}` }],
      bufferViews: [{ buffer: 0, byteLength: packed.length }],
    };
    const r = made(await convertFile({ name: "d.gltf", bytes: text(json) }, []));
    expect(tetra(r.bytes)).toEqual({ triangles: 4, kind: "body" });
    expect(openGltf(r.bytes).json.extensionsRequired ?? []).toEqual([]);
    const reach = Math.max(...readMeshFile(r.bytes, "glb", "x").meshes[0]!.positions);
    expect(reach).toBeCloseTo(1, 3);
    const damaged = { ...json, buffers: [{ byteLength: packed.length, uri: `data:application/octet-stream;base64,${base64(packed.map((b, i) => (i > 8 ? 255 - b : b)))}` }] };
    expect(await convertFile({ name: "d.gltf", bytes: text(damaged) }, [])).toMatchObject({ ok: false });
  });

  it("is decompressed when meshopt packed it", async () => {
    const { MeshoptEncoder } = await import("meshoptimizer/encoder");
    await MeshoptEncoder.ready;
    const vertices = MeshoptEncoder.encodeGltfBuffer(new Uint8Array(POSITIONS.buffer), 4, 12, "ATTRIBUTES");
    const triangles = MeshoptEncoder.encodeGltfBuffer(new Uint8Array(INDICES.buffer), 12, 4, "TRIANGLES");
    const both = new Uint8Array(vertices.length + triangles.length);
    both.set(vertices);
    both.set(triangles, vertices.length);
    const json = separate({
      extensionsUsed: ["EXT_meshopt_compression"],
      extensionsRequired: ["EXT_meshopt_compression"],
      images: undefined,
      textures: undefined,
      materials: [{}],
      buffers: [{ byteLength: both.length, uri: `data:application/octet-stream;base64,${base64(both)}` }, { byteLength: bin.length, extensions: { EXT_meshopt_compression: { fallback: true } } }],
      bufferViews: [
        { buffer: 1, byteLength: 48, byteStride: 12, extensions: { EXT_meshopt_compression: { buffer: 0, byteOffset: 0, byteLength: vertices.length, byteStride: 12, count: 4, mode: "ATTRIBUTES" } } },
        { buffer: 1, byteOffset: 48, byteLength: 48, extensions: { EXT_meshopt_compression: { buffer: 0, byteOffset: vertices.length, byteLength: triangles.length, byteStride: 4, count: 12, mode: "TRIANGLES" } } },
      ],
    });
    const r = made(await convertFile({ name: "m.gltf", bytes: text(json) }, []));
    expect(tetra(r.bytes)).toEqual({ triangles: 4, kind: "body" });
  });

  it("is taken out of a zip with the files beside it", async () => {
    const zip = zipSync({ "chair/readme.txt": text("hi"), "chair/part.gltf": text(separate()), "chair/part.bin": bin, "chair/textures/blue plate.png": png(0, 0, 255), "__MACOSX/chair/._part.gltf": text("x") });
    expect(made(await convertFile({ name: "chair.zip", bytes: zip }, []))).toMatchObject({ source: { file: "part.gltf", format: "gltf" }, missing: [] });
    // A 3MF is a zip too, and stays one.
    expect(await convertFile({ name: "a.3mf", bytes: zipSync({ "[Content_Types].xml": text("<x/>"), "3D/3dmodel.model": text("<model/>") }) }, [])).toEqual({ ok: true, kept: true });
  });
});

describe("an extension's importer", () => {
  const importer = (convert: FileImporter["convert"]): FileImporter => ({ format: "tet", title: "Tetra", extensions: [".tet"], sniff: (b) => b[0] === 0x54, convert });
  const by = { id: "studio.example.tet", version: "1.2.3" };

  it("makes the .glb a design keeps, and says who made it and what is missing", async () => {
    const reads = importer((input) => ({ model: twoMaterials(), warnings: ["no bones"], missing: input.file("a/skin.png") ? [] : ["a/skin.png", "a/skin.png"] }));
    const r = made(await convertFile({ name: "x.tet", bytes: text("T") }, [{ importer: reads, by }]));
    expect(r).toMatchObject({ source: { file: "x.tet", format: "tet", by: "studio.example.tet 1.2.3" }, title: "Tetra", warnings: ["no bones"], missing: ["a/skin.png"] });
    expect(tetra(r.bytes).triangles).toBe(4);
    expect(made(await convertFile({ name: "x.tet", bytes: text("T"), files: { "skin.png": text("p") } }, [{ importer: reads, by }])).missing).toEqual([]);
  });

  it("that fails refuses the file and nothing more", async () => {
    const r = await convertFile({ name: "x.tet", bytes: text("T") }, [{ importer: importer(() => { throw new TypeError("undefined is not a tetrahedron"); }), by }]);
    expect(r).toMatchObject({ ok: false, error: { code: "BadParams" } });
  });

  it("is checked as the extension is registered", () => {
    const good = importer(() => ({ model: twoMaterials(), warnings: [] }));
    expect(importerError("x.y", good)).toBeNull();
    expect(importerError("x.y", { ...good, format: "T E T" })).toContain("short lower-case id");
    expect(importerError("x.y", { ...good, extensions: ["tet"] })).toContain("file extensions");
    expect(extensionError({ id: "x.y", version: "1.0.0", importers: [good] })).toBeNull();
    expect(extensionError({ id: "x.y", version: "1.0.0" })).toContain("no commands and no importers");
  });

  it("is there for .blend files wherever the runtime is", async () => {
    const rt = await loadCadRuntime();
    expect(rt.handle({ kind: "formats" })).toMatchObject({ formats: [{ format: "blend", title: "Blender", extensions: [".blend"], by: { id: "com.nuocad.blender" } }] });
  });

  it("finds a companion by its path below the folder, else by a name only one file has", () => {
    expect(pathParts("C:\\models\\..\\tex\\oak%20plank.png")).toEqual(["tex", "oak plank.png"]);
    const a = text("a"), b = text("b"), find = fileFinder({ "textures/oak.png": a, "other/ash.png": b, "third/ash.png": a });
    expect(find("//textures\\Oak.png")).toBe(a);
    expect(find("/home/me/work/textures/oak.png")).toBe(a);
    expect(find("oak.png")).toBe(a);
    expect(find("ash.png")).toBeNull();
    expect(find("other/ash.png")).toBe(b);
  });
});
