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

  // Every reader copies all the vertices a part names: a mesh in many materials names each part's own alone.
  it("gives each material's triangles their own vertices", () => {
    const n = 50, own = (from: Float32Array, width: number) => Float32Array.from({ length: n * from.length }, (_, i) => from[i % from.length]! + (width === 3 && i % 3 === 0 ? Math.floor(i / from.length) * 2 : 0));
    const bytes = writeGlb({
      meshes: [{ positions: own(POSITIONS, 3), uvs: own(UVS, 2), parts: Array.from({ length: n }, (_, k) => ({ indices: INDICES.map((v) => v + 4 * k), material: k })) }],
      materials: Array.from({ length: n }, (_, k) => ({ name: `M${k}`, color: "#808080", opacity: 1, metallic: 0, roughness: 1, colorMap: { image: 0, wrapS: "repeat" as const, wrapT: "repeat" as const } })),
      images: [{ bytes: png(1, 2, 3) }],
    });
    const { json } = openGltf(bytes);
    expect(json.meshes![0]!.primitives!.map((p) => json.accessors![p.attributes!["POSITION"]!]!.count)).toEqual(new Array(n).fill(4));
    const mesh = readMeshFile(bytes, "glb", "x").meshes[0]!;
    expect(mesh.triangles).toHaveLength(12 * n);
    const last = 3 * mesh.triangles.at(-1)!;
    expect([...mesh.positions.subarray(last, last + 3)]).toEqual([2 * (n - 1), 1, 0]);
    expect([...mesh.paint!.uvs!.slice(-2)]).toEqual([0, 1]);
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

/** A glTF of the tetrahedron in one file; `more` changes or adds to it, `extra` bytes follow the positions and indices. */
const gltf = (more: Record<string, unknown> = {}, extra = new Uint8Array(0)) => {
  const bytes = new Uint8Array(96 + extra.length);
  bytes.set(new Uint8Array(POSITIONS.buffer));
  bytes.set(new Uint8Array(INDICES.buffer), 48);
  bytes.set(extra, 96);
  return text({
    asset: { version: "2.0" },
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: "Tetra" }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 0 }] }],
    materials: [{ name: "M" }],
    buffers: [{ byteLength: bytes.length, uri: `data:application/octet-stream;base64,${base64(bytes)}` }],
    bufferViews: [{ buffer: 0, byteLength: 48 }, { buffer: 0, byteOffset: 48, byteLength: 48 }, ...(extra.length ? [{ buffer: 0, byteOffset: 96, byteLength: extra.length }] : [])],
    accessors: [{ bufferView: 0, componentType: 5126, count: 4, type: "VEC3" }, { bufferView: 1, componentType: 5125, count: 12, type: "SCALAR" }],
    ...more,
  });
};
/** The tetrahedron with its places on an image, `UVS` as the bytes that follow. */
const PLACED = {
  meshes: [{ primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 2 }, indices: 1, material: 0 }] }],
  accessors: [{ bufferView: 0, componentType: 5126, count: 4, type: "VEC3" }, { bufferView: 1, componentType: 5125, count: 12, type: "SCALAR" }, { bufferView: 2, componentType: 5126, count: 4, type: "VEC2" }],
};
const POSITION = { bufferView: 0, componentType: 5126, count: 4, type: "VEC3" }, INDEX = { bufferView: 1, componentType: 5125, count: 12, type: "SCALAR" };

describe("a glTF's looks and poses", () => {
  // The first reading took normalized positions as the whole numbers they are; a design made with it keeps its size.
  it("read normalized positions as fractions, but for designs made before", () => {
    const shorts = new Int16Array(16);
    [0, 0, 0, 32767, 0, 0, 0, 32767, 0, 0, 0, 32767].forEach((v, i) => (shorts[4 * Math.floor(i / 3) + (i % 3)] = v));
    const file = gltf({ accessors: [{ bufferView: 2, componentType: 5122, normalized: true, count: 4, type: "VEC3" }, INDEX], bufferViews: [{ buffer: 0, byteLength: 48 }, { buffer: 0, byteOffset: 48, byteLength: 48 }, { buffer: 0, byteOffset: 96, byteLength: 32, byteStride: 8 }] }, new Uint8Array(shorts.buffer));
    const reach = (reading?: 1 | 2) => Math.max(...readMeshFile(file, "gltf", "x", reading).meshes[0]!.positions);
    expect([reach(1), reach(2), reach()]).toEqual([32767, 1, 1]);
  });

  it("cost a mesh with unreadable colours its colours alone", () => {
    const file = readMeshFile(gltf({ meshes: [{ primitives: [{ attributes: { POSITION: 0, COLOR_0: 2 }, indices: 1, material: 0 }] }], accessors: [POSITION, INDEX, { componentType: 5126, count: 4, type: "VEC3" }] }), "gltf", "x");
    expect(file.meshes[0]!.triangles).toHaveLength(12);
    expect(file.warnings.join()).toMatch(/colours or image places of 1 primitive/);
  });

  it("cost a mesh with a damaged material that material alone", () => {
    const file = readMeshFile(gltf({ materials: [{ name: "M", pbrMetallicRoughness: { baseColorTexture: { index: 0, extensions: { KHR_texture_transform: { offset: 5 } } } } }], textures: [{ source: 0 }], images: [{ uri: `data:image/png;base64,${base64(png(1, 2, 3))}` }] }), "gltf", "x");
    expect(file.meshes[0]!.paint!.materials).toMatchObject([{ name: "Material 1" }]);
  });

  // glTF compares the image's alpha times the material's own with the cutoff; what is left is opaque.
  it("cut a masked material where the image's alpha times its own is below the cutoff", () => {
    const cutoff = (alpha: number) => readMeshFile(gltf({ materials: [{ alphaMode: "MASK", alphaCutoff: 0.4, pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, alpha] } }] }), "gltf", "x").meshes[0]!.paint!.materials[0]!;
    expect(cutoff(1)).toMatchObject({ alphaCutoff: 0.4, opacity: 1 });
    expect(cutoff(0.5)).toMatchObject({ alphaCutoff: 0.8, opacity: 1 });
    expect(cutoff(0).alphaCutoff).toBeGreaterThan(1);
  });

  it("leave out an image that lies otherwise than the first, and say so", () => {
    const image = { uri: `data:image/png;base64,${base64(png(1, 2, 3))}` };
    const file = readMeshFile(gltf({ materials: [{ name: "Tiles", pbrMetallicRoughness: { baseColorTexture: { index: 0 } }, normalTexture: { index: 0, texCoord: 1 } }], textures: [{ source: 0 }], images: [image], ...PLACED }, new Uint8Array(UVS.buffer)), "gltf", "x");
    expect(file.meshes[0]!.paint!.materials[0]).toMatchObject({ colorMap: { image: 0 } });
    expect(file.meshes[0]!.paint!.materials[0]!.normalMap).toBeUndefined();
    expect(file.warnings.join()).toMatch(/lie on the mesh in another way.*Tiles/);
  });

  // Without places every corner would show the image's first pixel.
  it("leave out the images of a mesh that has no places on them", () => {
    const image = { uri: `data:image/png;base64,${base64(png(1, 2, 3))}` };
    const textured = { name: "T", alphaMode: "MASK", emissiveFactor: [1, 1, 1], emissiveTexture: { index: 0 }, pbrMetallicRoughness: { baseColorFactor: [1, 0, 0, 1], baseColorTexture: { index: 0 } } };
    const file = readMeshFile(gltf({ materials: [textured], textures: [{ source: 0 }], images: [image] }), "gltf", "x");
    const [m] = file.meshes[0]!.paint!.materials;
    expect(m).toMatchObject({ name: "T", color: "#ff0000", alphaCutoff: 0.5 });
    expect([m!.colorMap, m!.emissiveMap, m!.emissive]).toEqual([undefined, undefined, undefined]);
    expect(file.warnings.join()).toMatch(/1 primitive\(s\) have no place for each corner on their material's images/);
    // Places for two of the four corners are none.
    const short = readMeshFile(gltf({ materials: [textured], textures: [{ source: 0 }], images: [image], ...PLACED, accessors: [...PLACED.accessors.slice(0, 2), { bufferView: 2, componentType: 5126, count: 2, type: "VEC2" }] }, new Uint8Array(UVS.buffer)), "gltf", "x");
    expect(short.warnings.join()).toMatch(/1 primitive\(s\) have no place for each corner/);
  });

  // The bones of a figure are often under a node that is hidden; the figure still hangs on them.
  it("hold a mesh on bones the file hides", () => {
    const joints = new Uint8Array(16), weights = new Float32Array(16);
    for (let v = 0; v < 4; v++) weights[4 * v] = 1;
    const extra = new Uint8Array(80);
    extra.set(joints);
    extra.set(new Uint8Array(weights.buffer), 16);
    const file = readMeshFile(gltf({
      extensionsUsed: ["KHR_node_visibility"],
      scenes: [{ nodes: [0, 1] }],
      nodes: [{ mesh: 0, skin: 0 }, { name: "Rig", extensions: { KHR_node_visibility: { visible: false } }, children: [2, 3] }, { name: "Bone", translation: [0, 0, 7] }, { mesh: 0, name: "Helper" }],
      skins: [{ joints: [2] }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0, JOINTS_0: 2, WEIGHTS_0: 3 }, indices: 1 }] }],
      accessors: [POSITION, INDEX, { bufferView: 2, componentType: 5121, count: 4, type: "VEC4" }, { bufferView: 2, byteOffset: 16, componentType: 5126, count: 4, type: "VEC4" }],
    }, extra), "gltf", "x");
    expect(file.meshes).toHaveLength(1);
    expect(Math.min(...file.meshes[0]!.positions.filter((_, i) => i % 3 === 2))).toBe(7);
  });
});

describe("a glTF that a design cannot keep as it is", () => {
  const bin = new Uint8Array(POSITIONS.byteLength + INDICES.byteLength + UVS.byteLength);
  bin.set(new Uint8Array(POSITIONS.buffer));
  bin.set(new Uint8Array(INDICES.buffer), POSITIONS.byteLength);
  bin.set(new Uint8Array(UVS.buffer), POSITIONS.byteLength + INDICES.byteLength);
  const separate = (more: object = {}) => ({
    asset: { version: "2.0" },
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ name: "Tetra", primitives: PLACED.meshes[0]!.primitives }],
    materials: [{ name: "M", pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
    textures: [{ source: 0 }],
    images: [{ uri: "textures/blue%20plate.png" }],
    buffers: [{ byteLength: bin.length, uri: "part.bin" }],
    bufferViews: [{ buffer: 0, byteLength: POSITIONS.byteLength }, { buffer: 0, byteOffset: POSITIONS.byteLength, byteLength: INDICES.byteLength }, { buffer: 0, byteOffset: POSITIONS.byteLength + INDICES.byteLength, byteLength: UVS.byteLength }],
    accessors: PLACED.accessors,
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
    // A file may call the packed triangles a strip: the decoder gives them one by one all the same.
    const [strip] = json.meshes[0]!.primitives;
    const striped = made(await convertFile({ name: "d.gltf", bytes: text({ ...json, meshes: [{ primitives: [{ ...strip, mode: 5 }] }] }) }, []));
    expect(tetra(striped.bytes)).toEqual({ triangles: 4, kind: "body" });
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
    // What the zip lacks may lie beside it, as a person adds it in the dialog.
    const without = zipSync({ "part.gltf": text(separate()), "part.bin": bin });
    expect(made(await convertFile({ name: "chair.zip", bytes: without }, [])).missing).toEqual(["textures/blue%20plate.png"]);
    expect(made(await convertFile({ name: "chair.zip", bytes: without, files: { "blue plate.png": png(0, 0, 255) } }, [])).missing).toEqual([]);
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
    // Two files whose names differ in their capitals alone are told apart, and neither stands for a third spelling.
    const both = fileFinder({ "Oak.png": a, "oak.png": b });
    expect([both("Oak.png"), both("oak.png"), both("OAK.png")]).toEqual([a, b, null]);
    // More of the path counts before its capitals do.
    expect(fileFinder({ "Textures/Oak.png": a, "oak.png": b })("textures/oak.png")).toBe(a);
  });
});
