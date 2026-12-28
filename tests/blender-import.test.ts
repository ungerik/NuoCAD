// The Blender extension (src/extensions/blender/, "Blender files" in docs/plans/2026-11-18-extensions-mesh-assemblies.md):
// a real .blend against its publisher's glTF, damaged files, files made up for one question each (blend-fixture.ts), and the four modifiers against shapes worked out by hand.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { gzipSync, zlibSync } from "fflate";
import { convertFile } from "../src/formats/convert.js";
import { BLENDER } from "../src/extensions/blender/index.js";
import { unpacked } from "../src/extensions/blender/file.js";
import { IDENTITY, translation } from "../src/extensions/blender/matrix.js";
import { edgeKey, faceCount, type Poly } from "../src/extensions/blender/mesh.js";
import { mirror, repeat, solidify, subdivide, type Mirror } from "../src/extensions/blender/modifiers.js";
import { decodeImage } from "../src/image/decode.js";
import { importMeshFile, readMeshFile } from "../src/mesh/import.js";
import { openGltf } from "../src/mesh/read/gltfFile.js";
import { meshBox } from "../src/mesh/trimesh.js";
import { BlendWriter, NodeTree, type Block, type Values } from "./blend-fixture.js";
import { encodePng } from "./image-fixtures.js";

const CHAIR = new Uint8Array(fs.readFileSync(path.join(import.meta.dirname, "fixtures/blender/plastic_monobloc_chair_01.blend")));
const IMPORTERS = BLENDER.importers!.map((importer) => ({ importer, by: { id: BLENDER.id, version: BLENDER.version } }));
const convert = (bytes: Uint8Array, files: Record<string, Uint8Array> = {}) => convertFile({ name: "chair.blend", bytes, files }, IMPORTERS);

describe("a .blend file", () => {
  it("comes in as its publisher's glTF of it does, with its material", async () => {
    const r = await convert(CHAIR);
    if (!r.ok || r.kept) throw new Error(JSON.stringify(r));
    expect(r).toMatchObject({ source: { format: "blend", by: "com.nuocad.blender 1.0.0" }, title: "Blender", warnings: [] });
    const [m, ...others] = importMeshFile(readMeshFile(r.bytes, "glb", "x"), { gap: 0.01 }).meshes;
    expect(others).toEqual([]);
    expect(m!.mesh.indices.length / 3).toBe(3356);
    const { min, max } = meshBox(m!.mesh);
    [-320.9, -291.6, 0].forEach((v, k) => expect(min[k]).toBeCloseTo(v, 0));
    [320.9, 336, 879.8].forEach((v, k) => expect(max[k]).toBeCloseTo(v, 0));
    // Its images lie beside it: named as missing, and read once given.
    expect(r.missing.length).toBeGreaterThanOrEqual(3);
    const png = encodePng(2, 2, new Uint8Array(16).fill(200));
    const whole = await convert(CHAIR, Object.fromEntries(r.missing.map((n) => [n, png])));
    if (!whole.ok || whole.kept) throw new Error(JSON.stringify(whole));
    expect(whole.missing).toEqual([]);
    const paint = readMeshFile(whole.bytes, "glb", "x").meshes[0]!.paint!;
    expect(paint.materials[0]).toMatchObject({ colorMap: expect.anything(), normalMap: expect.anything(), surfaceMap: expect.anything() });
    expect(paint.uvs!.length).toBe(6 * 3356);
  });

  it("is refused in words when it is cut short, empty of a model or something else", async () => {
    const plain = await unpacked(CHAIR);
    for (const bytes of [plain.subarray(0, 40), plain.subarray(0, plain.length >> 1), CHAIR.subarray(0, 5000), gzipSync(new TextEncoder().encode("no Blender file"))]) {
      const r = await convert(bytes);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error.what).toMatch(/^[\w-]+\.blend: (?!.*(undefined|not a function|RangeError|must be))/);
    }
  });

  // The file is untrusted: whatever is wrong in it is refused or left out, and no pointer walk goes on for ever.
  it("with damaged bytes answers, whatever they are", async () => {
    const plain = await unpacked(CHAIR);
    for (let k = 0; k < 12; k++) {
      const bytes = plain.slice();
      for (let i = 0; i < 400; i++) bytes[12 + ((i * 7919 + k * 104729) * 31) % (bytes.length - 12)] = (i * 37 + k) & 255;
      expect(typeof (await convert(bytes)).ok).toBe("boolean");
    }
  }, 60_000);
});

const FACES = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
const CORNERS = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => [i & 1 ? 1 : -1, i & 2 ? 1 : -1, i & 4 ? 1 : -1]);

/** What a made-up file comes to: its meshes in mm, Z up, and what the import says. */
async function made(w: BlendWriter, files: Record<string, Uint8Array> = {}) {
  const r = await convert(w.file(), files);
  if (!r.ok || r.kept) throw new Error(JSON.stringify(r));
  const file = readMeshFile(r.bytes, "glb", "x");
  return { file, meshes: importMeshFile(file, { gap: 0 }).meshes, warnings: r.warnings.join("\n"), missing: r.missing };
}
const cubeIn = (w: BlendWriter, materials: readonly Block[] = []) => w.mesh("Cube", CORNERS, FACES, materials);

describe("a made-up .blend file", () => {
  it("places what its scene shows, and says what lies in another file", async () => {
    const w = new BlendWriter(), cube = cubeIn(w);
    const set = w.collection("Set", [w.object("Inner", cube, { loc: [3, 0, 0] })]);
    w.scene([w.object("Cube", cube), w.object("Copy", undefined, { transflag: 256, instance_collection: set, loc: [0, 5, 0] }), w.add("ID", { name: "OBLibrary part" }, "ID")]);
    const m = await made(w);
    expect(m.meshes.map((x) => meshBox(x.mesh).min.map(Math.round))).toEqual([[-1000, -1000, -1000], [2000, 4000, -1000]]);
    expect(m.warnings).toMatch(/`Library part`: lies in another \.blend file/);
  });

  // A file of a few kilobytes can name more places, or more ways to a node, than could ever be walked.
  it("whose collections hold each other many times over is refused at once", async () => {
    const w = new BlendWriter(), cube = cubeIn(w);
    let c = w.collection("C0", []);
    for (let k = 1; k <= 40; k++) c = w.collection(`C${k}`, [], [c, c]);
    w.scene([w.object("Cube", cube), w.object("Many", undefined, { transflag: 256, instance_collection: c })]);
    const r = await convert(w.file());
    expect(!r.ok && r.error.what).toMatch(/collections hold each other too many times/);
  }, 20_000);

  it("works a node out once, however many ways lead to it", async () => {
    const w = new BlendWriter(), t = new NodeTree();
    let from = w.node(t, "ShaderNodeMixRGB", { Fac: 0.5, Color1: [1, 0, 0, 1], Color2: [1, 0, 0, 1] });
    for (let k = 0; k < 40; k++) from = w.node(t, "ShaderNodeMixRGB", { Fac: 0.5, Color1: from, Color2: from });
    w.node(t, "ShaderNodeOutputMaterial", { Surface: w.node(t, "ShaderNodeBsdfPrincipled", { "Base Color": from, Metallic: 1, Roughness: 0.25 }) }, { flag: 64 });
    // Groups two of which are in each one around them, forty deep.
    let group = new NodeTree();
    w.node(group, "NodeGroupOutput", { Color: [0, 1, 0, 1] }, { flag: 64 });
    for (let k = 0; k < 40; k++) {
      const id = w.tree(group), outer = new NodeTree();
      const twice = [0, 1].map(() => w.node(outer, "ShaderNodeGroup", {}, { id }));
      w.node(outer, "NodeGroupOutput", { Color: w.node(outer, "ShaderNodeMixRGB", { Fac: 0.5, Color1: twice[0]!, Color2: twice[1]! }) }, { flag: 64 });
      group = outer;
    }
    const nested = new NodeTree();
    w.node(nested, "ShaderNodeOutputMaterial", { Surface: w.node(nested, "ShaderNodeBsdfPrincipled", { "Base Color": w.node(nested, "ShaderNodeGroup", {}, { id: w.tree(group) }) }) }, { flag: 64 });
    const red = w.material("Red", { use_nodes: 1, nodetree: w.tree(t) }), deep = w.material("Deep", { use_nodes: 1, nodetree: w.tree(nested) });
    w.scene([w.object("Cube", cubeIn(w, [red, deep]))]);
    const m = await made(w);
    expect(m.file.meshes[0]!.paint!.materials).toMatchObject([{ name: "Red", color: "#ff0000", metallic: 1, roughness: 0.25 }, { name: "Deep" }]);
    expect(m.warnings).toMatch(/`Deep`: its nodes cannot be read \(they hold each other too many times over\)/);
  }, 20_000);

  it("shows a collection included in one the view layer excludes", async () => {
    const w = new BlendWriter(), cube = cubeIn(w);
    const inner = w.add("LayerCollection", { collection: w.collection("Inner", [w.object("Shown", cube)]) });
    const outer = w.add("LayerCollection", { collection: w.collection("Outer", [w.object("Excluded", cube, { loc: [5, 0, 0] })]), flag: 16, layer_collections: w.list([inner]) });
    const view = w.add("ViewLayer", { layer_collections: w.list([outer]) });
    w.add("Scene", { id: { name: "SCScene" }, view_layers: w.list([view]) }, "SC");
    expect((await made(w)).file.meshes.map((m) => m.name)).toEqual(["Shown"]);
  });

  it("passes a muted node by and leaves a muted link out", async () => {
    const w = new BlendWriter(), t = new NodeTree(), cut = new NodeTree();
    const muted = w.node(t, "ShaderNodeInvert", { Color: [1, 0, 0, 1] }, { flag: 512 });
    w.node(t, "ShaderNodeOutputMaterial", { Surface: w.node(t, "ShaderNodeBsdfPrincipled", { "Base Color": muted }) }, { flag: 64 });
    const lit = w.node(cut, "ShaderNodeBsdfPrincipled", { "Base Color": [0, 1, 0, 1] });
    w.node(cut, "ShaderNodeOutputMaterial", { Surface: lit }, { flag: 64 });
    cut.links[0]!.own["flag"] = 16;
    const mute = w.material("Mute", { use_nodes: 1, nodetree: w.tree(t) }), off = w.material("Off", { use_nodes: 1, nodetree: w.tree(cut), r: 0, g: 0, b: 1 });
    w.scene([w.object("Cube", cubeIn(w, [mute, off]))]);
    expect((await made(w)).file.meshes[0]!.paint!.materials).toMatchObject([{ name: "Mute", color: "#ff0000" }, { name: "Off", color: "#0000ff" }]);
  });

  it("mixes two shaders by a factor typed in, and is not shiny for the one it leaves out", async () => {
    const w = new BlendWriter();
    const mixed = (Fac: number) => {
      const t = new NodeTree(), body = w.node(t, "ShaderNodeBsdfDiffuse", { Color: [1, 0, 0, 1] }), shine = w.node(t, "ShaderNodeBsdfGlossy", { Color: [0, 0, 1, 1], Roughness: 0.25 });
      w.node(t, "ShaderNodeOutputMaterial", { Surface: w.node(t, "ShaderNodeMixShader", { Fac, Shader: body, Shader_001: shine }) }, { flag: 64 });
      return w.material(`Mix ${Fac}`, { use_nodes: 1, nodetree: w.tree(t) });
    };
    w.scene([w.object("Cube", cubeIn(w, [mixed(0), mixed(1), mixed(0.25)]))]);
    const m = await made(w);
    expect(m.file.meshes[0]!.paint!.materials).toMatchObject([{ color: "#ff0000", roughness: 1 }, { color: "#0000ff", roughness: 0.25, metallic: 1 }, { color: "#ff0000", roughness: 1 }]);
    expect(m.warnings).toMatch(/`Mix 0.25`: of the shaders it mixes/);
    expect(m.warnings).not.toMatch(/`Mix [01]`/);
  });

  it("turns an object about an axis, and by its delta on top", async () => {
    const w = new BlendWriter(), rod = w.mesh("Rod", [[0, 0, 0], [4, 0, 0], [4, 1, 0], [0, 1, 0]], [[0, 1, 2, 3]]);
    // A quarter turn about Z, then one about X: the rod along X stands up.
    w.scene([w.object("Rod", rod, { rotmode: -1, rotAxis: [0, 0, 1], rotAngle: Math.PI / 2, drotAxis: [1, 0, 0], drotAngle: Math.PI / 2 })]);
    const { min, max } = meshBox((await made(w)).meshes[0]!.mesh);
    expect([...min, ...max].map((v) => Math.round(v) + 0)).toEqual([-1000, 0, 0, 0, 0, 4000]);
  });

  it("names a modifier it does not apply, a Multiresolution's too", async () => {
    const w = new BlendWriter();
    w.scene([w.object("Face", cubeIn(w), { modifiers: w.list([w.add("MultiresModifierData", { modifier: { mode: 1 } })], "modifier") })]);
    expect((await made(w)).warnings).toMatch(/`Face`: comes without its Multires modifier/);
  });

  // An Array's step is as long as the mesh before it, which no longer has what a Bisect cut away.
  it("repeats a mesh by its size after the modifiers before", async () => {
    const w = new BlendWriter(), plate = w.mesh("Plate", [[-5, 0, 0], [2, 0, 0], [2, 1, 0], [-5, 1, 0]], [[0, 1, 2, 3]]);
    const halved = w.add("MirrorModifierData", { modifier: { mode: 1 }, flag: 8 | 256, tolerance: 0.001, bisect_threshold: 0.001 });
    const twice = w.add("ArrayModifierData", { modifier: { mode: 1 }, offset_type: 2, scale: [1, 0, 0], count: 2 } satisfies Values);
    w.scene([w.object("Plate", plate, { modifiers: w.list([halved, twice], "modifier") })]);
    const { min, max } = meshBox((await made(w)).meshes[0]!.mesh);
    expect([min[0], max[0]].map(Math.round)).toEqual([-2000, 6000]);
  });

  it("does not open an image that claims more pixels than a computer holds", async () => {
    const w = new BlendWriter(), t = new NodeTree();
    const image = w.add("Image", { id: { name: "IMHuge" }, filepath: "//huge.tga", source: 1 }, "IM");
    w.node(t, "ShaderNodeOutputMaterial", { Surface: w.node(t, "ShaderNodeBsdfPrincipled", { "Base Color": w.node(t, "ShaderNodeTexImage", {}, { id: image }) }) }, { flag: 64 });
    w.scene([w.object("Cube", cubeIn(w, [w.material("Skin", { use_nodes: 1, nodetree: w.tree(t) })]))]);
    const huge = new Uint8Array(64);
    huge.set([0, 0, 10, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff, 0xff, 0xff, 32, 0]);
    expect((await made(w)).missing).toEqual(["huge.tga"]);
    expect((await made(w, { "huge.tga": huge })).warnings).toMatch(/image `Huge` cannot be read \(it has more than 67 million pixels\)/);
  });

  // A header can hide its size from a quick look, but not from the package that reads the picture and makes room for it.
  it("does not open an image whose size is hidden in a damaged header", async () => {
    const said = async (name: string, bytes: Uint8Array) => {
      const w = new BlendWriter(), t = new NodeTree(), image = w.add("Image", { id: { name: "IMHuge" }, filepath: `//${name}`, source: 1 }, "IM");
      w.node(t, "ShaderNodeOutputMaterial", { Surface: w.node(t, "ShaderNodeBsdfPrincipled", { "Base Color": w.node(t, "ShaderNodeTexImage", {}, { id: image }) }) }, { flag: 64 });
      w.scene([w.object("Cube", cubeIn(w, [w.material("Skin", { use_nodes: 1, nodetree: w.tree(t) })]))]);
      return (await made(w, { [name]: bytes })).warnings;
    };
    // A directory of a TIFF; `more`: further entries. The next one follows at `next`.
    const tiff = (side: number, type = 4, count = 1, more: readonly (readonly [tag: number, type: number, count: number, value: number])[] = [], next = 0) => {
      const entries = [[256, type, count, side], [257, type, count, side], ...more] as const;
      const b = new Uint8Array(8 + 2 + 12 * entries.length + 4 + 16).fill(200), v = new DataView(b.buffer);
      b.set([0x49, 0x49, 0x2a, 0, 8, 0, 0, 0]);
      v.setUint16(8, entries.length, true);
      entries.forEach((e, i) => {
        v.setUint16(10 + 12 * i, e[0], true);
        v.setUint16(12 + 12 * i, e[1], true);
        v.setUint32(14 + 12 * i, e[2], true);
        v.setUint32(18 + 12 * i, e[3], true);
      });
      v.setUint32(b.length - 20, next, true);
      return b;
    };
    expect(await said("a.tif", tiff(12_000))).toMatch(/more than 67 million pixels/);
    for (const bytes of [tiff(12_000, 12), tiff(12_000, 4, 2), tiff(2).subarray(0, 30)]) expect(await said("a.tif", bytes)).toMatch(/its header is damaged/);
    // A whole picture is shown, though its directory names itself as the next one, and as one inside it, and has a list
    // without an end.
    const picture = [[258, 3, 1, 8], [259, 3, 1, 1], [262, 3, 1, 1], [273, 4, 1, 8 + 2 + 12 * 10 + 4], [277, 3, 1, 1], [279, 4, 1, 4], [330, 4, 1, 8], [40_000, 3, 0xffffffff, 8]] as const;
    expect(await said("a.tif", tiff(2, 4, 1, picture, 8))).toBe("");
    // Tiles without a width, and strips longer than the file, would be gone through for ever.
    const strips = [[258, 3, 1, 8], [259, 3, 1, 1], [262, 3, 1, 1], [273, 4, 2, 40], [277, 3, 1, 1], [279, 4, 2, 2]] as const;
    expect(await said("a.tif", tiff(2, 4, 1, [...picture.slice(0, 6), [322, 3, 1, 0], [323, 3, 1, 16], [324, 4, 1, 8], [325, 4, 1, 4]]))).toMatch(/its header is damaged/);
    expect(await said("a.tif", tiff(2, 4, 1, strips))).toMatch(/its header is damaged/);
    expect(await said("a.tif", tiff(2, 4, 1, [[258, 9, 1, 2000], ...picture.slice(1, 6)]))).toMatch(/its header is damaged/);
    // Small files whose tiles or strips cover far more than the picture.
    expect(await said("a.tif", tiff(20_000, 4, 1, [[256, 4, 1, 1], [322, 4, 1, 20_000], [323, 3, 1, 1], [324, 4, 1, 8], [325, 4, 1, 1]]))).toMatch(/its header is damaged/);
    expect(await said("a.tif", tiff(8000, 4, 1, [[262, 3, 1, 1], [273, 4, 8, 8], [279, 3, 8, 8]]))).toMatch(/its header is damaged/);
    // Two rows that are the same may share their bytes, and a part that packs well is whole: in one strip and in several.
    const shared = [[258, 3, 1, 8], [259, 3, 1, 1], [262, 3, 1, 1], [273, 4, 2, 0], [277, 3, 1, 1], [278, 3, 1, 1], [279, 4, 2, 0]] as const, rows = tiff(16, 4, 1, shared);
    const lists = new DataView(rows.buffer), end = rows.length - 16;
    lists.setUint32(18 + 12 * 1, 2, true);
    [8, 8, 16, 16].forEach((n, i) => lists.setUint32(end + 4 * i, n, true));
    lists.setUint32(18 + 12 * 5, end, true);
    lists.setUint32(18 + 12 * 8, end + 8, true);
    expect(await said("a.tif", rows)).toBe("");
    // LZW codes, each a run one longer than the one before, past the 511th that takes ten bits; and one that names a run
    // not made yet, which would send the reader of three.js in a circle.
    const lzw = (codes: number[]) => {
      const bits = codes.map((c, i) => c.toString(2).padStart(i > 254 ? 10 : 9, "0")).join("");
      return Uint8Array.from({ length: Math.ceil(bits.length / 8) }, (_, i) => parseInt(bits.slice(8 * i, 8 * i + 8).padEnd(8, "0"), 2));
    };
    const packed = (data: Uint8Array) => {
      const head = (at: number) => tiff(150, 4, 1, [[257, 4, 1, 301], [258, 3, 1, 8], [259, 3, 1, 5], [262, 3, 1, 1], [273, 4, 1, at], [277, 3, 1, 1], [279, 4, 1, data.length]]);
      return new Uint8Array(Buffer.concat([head(head(0).length), data]));
    };
    expect(await said("a.tif", packed(lzw([256, 200, ...Array.from({ length: 299 }, (_, k) => 258 + k), 257])))).toBe("");
    expect(await said("a.tif", packed(lzw([256, 200, 400, 257])))).toMatch(/a part of it cannot be unpacked/);
    expect(await said("a.tif", tiff(2, 4, 1, [picture[0], [259, 3, 1, 34_713], ...picture.slice(2, 6)]))).toMatch(/packed in a way NuoCAD does not read/);
    // The bytes given stay as they are, a Buffer's too.
    const given = Buffer.from(tiff(2, 4, 1, picture, 8)), before = Buffer.from(given);
    await said("a.tif", given);
    expect(given.equals(before)).toBe(true);
    expect(await said("a.tif", tiff(8000, 4, 1, [[258, 3, 1, 64], [277, 3, 1, 60_000]]))).toMatch(/its header is damaged/);
    // A small window in a comment, 40 KB of it, then the window that counts.
    const attribute = (name: string, type: string, value: Uint8Array) => [...Buffer.from(`${name}\0${type}\0`), ...new Uint8Array(Uint32Array.of(value.length).buffer), ...value];
    const box = (side: number) => new Uint8Array(Int32Array.of(0, 0, side - 1, side - 1).buffer);
    const comment = new Uint8Array(40_000), start = [0x76, 0x2f, 0x31, 0x01, 2, 0, 0, 0];
    comment.set(attribute("dataWindow", "box2i", box(2)));
    const exr = Uint8Array.from([...start, ...attribute("comments", "string", comment), ...attribute("dataWindow", "box2i", box(20_000)), 0]);
    expect(await said("a.exr", exr)).toMatch(/more than 67 million pixels/);
    // Its reader takes four bytes of a whole number however long the file says it is: the window hides in the rest.
    const hidden = new Uint8Array(Buffer.concat([new Uint8Array(4), Uint8Array.from(attribute("dataWindow", "box2i", box(20_000)))]));
    expect(await said("a.exr", Uint8Array.from([...start, ...attribute("count", "int", hidden), ...attribute("dataWindow", "box2i", box(2)), 0]))).toMatch(/its header is damaged/);
  });

  // The reader of three.js loses most of a Zip-compressed part that packs well.
  it("reads a Zip-compressed TIFF of one colour whole, in one strip and in several", async () => {
    for (const strips of [1, 4]) {
      const side = 1024, data = Array.from({ length: strips }, () => zlibSync(new Uint8Array((side * side) / strips).fill(200)));
      const entries: number[][] = [[256, 3, 1, side], [257, 3, 1, side], [258, 3, 1, 8], [259, 3, 1, 8], [262, 3, 1, 1], [273, 4, strips], [277, 3, 1, 1], [278, 3, 1, side / strips], [279, 4, strips]];
      const lists = 8 + 2 + 12 * entries.length + 4, start = lists + 8 * strips, at = data.map((_, i) => start + i * data[0]!.length);
      const b = new Uint8Array(start + strips * data[0]!.length), v = new DataView(b.buffer);
      b.set([0x49, 0x49, 0x2a, 0, 8, 0, 0, 0, entries.length, 0]);
      entries.forEach(([tag, type, count, value], i) => {
        v.setUint16(10 + 12 * i, tag!, true);
        v.setUint16(12 + 12 * i, type!, true);
        v.setUint32(14 + 12 * i, count!, true);
        v.setUint32(18 + 12 * i, value ?? (strips === 1 ? (tag === 273 ? at[0]! : data[0]!.length) : tag === 273 ? lists : lists + 4 * strips), true);
      });
      data.forEach((d, i) => (b.set(d, at[i]), v.setUint32(lists + 4 * i, at[i]!, true), v.setUint32(lists + 4 * (strips + i), d.length, true)));
      const w = new BlendWriter(), t = new NodeTree(), image = w.add("Image", { id: { name: "IMFlat" }, filepath: "//flat.tif", source: 1 }, "IM");
      w.node(t, "ShaderNodeOutputMaterial", { Surface: w.node(t, "ShaderNodeBsdfPrincipled", { "Base Color": w.node(t, "ShaderNodeTexImage", {}, { id: image }) }) }, { flag: 64 });
      w.scene([w.object("Cube", cubeIn(w, [w.material("Skin", { use_nodes: 1, nodetree: w.tree(t) })]))]);
      const r = await convert(w.file(), { "flat.tif": b });
      if (!r.ok || r.kept) throw new Error(JSON.stringify(r));
      const { json, buffer } = openGltf(r.bytes), view = json.bufferViews![json.images![0]!.bufferView!]!;
      const { rgba } = decodeImage(buffer(0)!.subarray(view.byteOffset ?? 0, (view.byteOffset ?? 0) + view.byteLength));
      expect(rgba.length).toBe(4 * side * side);
      expect(rgba.every((x, i) => x === (i % 4 === 3 ? 255 : 200))).toBe(true);
    }
  });

  it("shows a cut-out in glass, and cuts it at half of what the image leaves", async () => {
    const w = new BlendWriter();
    const leaf = (blend_method: number, more: Record<string, number> = {}, own: Values = {}) => {
      const t = new NodeTree(), image = w.node(t, "ShaderNodeTexImage", {}, { id: w.add("Image", { id: { name: "IMLeaf" }, filepath: "//leaf.png", source: 1 }, "IM") });
      w.node(t, "ShaderNodeOutputMaterial", { Surface: w.node(t, "ShaderNodeBsdfPrincipled", { Alpha: image, ...more }) }, { flag: 64 });
      return w.material(`Leaf ${blend_method}`, { use_nodes: 1, nodetree: w.tree(t), blend_method, ...own });
    };
    const glass = { "Transmission Weight": 1 };
    // An image's alpha times nothing: not there at all.
    const gone = new NodeTree(), none = w.node(gone, "ShaderNodeMath", { Value: w.node(gone, "ShaderNodeTexImage", {}, { id: w.add("Image", { id: { name: "IMLeaf" }, filepath: "//leaf.png", source: 1 }, "IM") }), Value_001: 0 }, { custom1: 2 });
    w.node(gone, "ShaderNodeOutputMaterial", { Surface: w.node(gone, "ShaderNodeBsdfPrincipled", { Alpha: none }) }, { flag: 64 });
    w.scene([w.object("Cube", cubeIn(w, [leaf(0, glass), leaf(4, glass), leaf(3, glass, { alpha_threshold: 0.75 }), leaf(5, glass), w.material("Gone", { use_nodes: 1, nodetree: w.tree(gone), blend_method: 4 })]))]);
    const { materials } = (await made(w, { "leaf.png": encodePng(2, 2, new Uint8Array(16).fill(255)) })).file.meshes[0]!.paint!;
    for (const m of materials.slice(0, 3)) expect(m.alphaCutoff).toBeLessThan(m.opacity);
    expect(materials.slice(0, 4).map((m) => m.alphaCutoff)).toEqual([0.5, 0.5, 0.75, undefined]);
    expect(materials[4]!.alphaCutoff).toBeGreaterThan(materials[4]!.opacity);
    expect(materials[3]).toMatchObject({ opacity: 0.25, blend: true });
  });

  it("follows a long chain of nodes, and says when one is too long rather than show a colour that is not its own", async () => {
    const w = new BlendWriter();
    const chain = (n: number) => {
      const t = new NodeTree();
      let from = w.node(t, "ShaderNodeMixRGB", { Fac: 0.5, Color1: [1, 0, 0, 1], Color2: [1, 0, 0, 1] });
      for (let k = 1; k < n; k++) from = w.node(t, "ShaderNodeMixRGB", { Fac: 0, Color1: from, Color2: [0, 0, 1, 1] });
      w.node(t, "ShaderNodeOutputMaterial", { Surface: w.node(t, "ShaderNodeBsdfPrincipled", { "Base Color": from }) }, { flag: 64 });
      return w.material(`Chain ${n}`, { use_nodes: 1, nodetree: w.tree(t) });
    };
    // What a factor of 0 leaves out may be as long as it likes.
    const t = new NodeTree();
    let long = w.node(t, "ShaderNodeInvert", { Color: [1, 0, 0, 1] });
    for (let k = 0; k < 600; k++) long = w.node(t, "ShaderNodeInvert", { Color: long });
    w.node(t, "ShaderNodeOutputMaterial", { Surface: w.node(t, "ShaderNodeBsdfPrincipled", { "Base Color": w.node(t, "ShaderNodeMixRGB", { Fac: 0, Color1: [0, 1, 0, 1], Color2: long }) }) }, { flag: 64 });
    w.scene([w.object("Cube", cubeIn(w, [chain(200), chain(600), w.material("Aside", { use_nodes: 1, nodetree: w.tree(t) })]))]);
    const m = await made(w);
    expect(m.file.meshes[0]!.paint!.materials[2]).toMatchObject({ name: "Aside", color: "#00ff00" });
    expect(m.warnings).not.toMatch(/Aside/);
    expect(m.file.meshes[0]!.paint!.materials[0]).toMatchObject({ name: "Chain 200", color: "#ff0000" });
    expect(m.warnings).toMatch(/`Chain 600`: its nodes cannot be read \(they lie more than 500 deep\)/);
    expect(m.warnings).not.toMatch(/Chain 200/);
  });

  it("counts the nodes read over all materials", async () => {
    const w = new BlendWriter();
    let group = new NodeTree();
    w.node(group, "NodeGroupOutput", { Color: [0, 1, 0, 1] }, { flag: 64 });
    for (let k = 0; k < 14; k++) {
      const id = w.tree(group), outer = new NodeTree();
      const twice = [0, 1].map(() => w.node(outer, "ShaderNodeGroup", {}, { id }));
      w.node(outer, "NodeGroupOutput", { Color: w.node(outer, "ShaderNodeMixRGB", { Fac: 0.5, Color1: twice[0]!, Color2: twice[1]! }) }, { flag: 64 });
      group = outer;
    }
    const t = new NodeTree();
    w.node(t, "ShaderNodeOutputMaterial", { Surface: w.node(t, "ShaderNodeBsdfPrincipled", { "Base Color": w.node(t, "ShaderNodeGroup", {}, { id: w.tree(group) }) }) }, { flag: 64 });
    const nodetree = w.tree(t), all = Array.from({ length: 40 }, (_, k) => w.material(`M${k}`, { use_nodes: 1, nodetree }));
    w.scene([w.object("Many", w.mesh("Many", CORNERS, Array.from({ length: 40 }, (_, k) => FACES[k % 6]!), all))]);
    const m = await made(w);
    expect(m.file.meshes[0]!.paint!.materials[0]).toMatchObject({ name: "M0", color: "#00ff00" });
    expect(m.warnings).toMatch(/`M39`: its nodes cannot be read \(they hold each other too many times over\)/);
  }, 30_000);

  it("passes a muted Mix by without its factor, and takes a group's typed factor as one", async () => {
    const w = new BlendWriter(), t = new NodeTree(), g = new NodeTree(), o = new NodeTree();
    const mix = w.node(t, "ShaderNodeMix", { Factor_Float: 0.5, A_Float: 0.125, B_Float: 0.875 }, { flag: 512 });
    w.node(t, "ShaderNodeOutputMaterial", { Surface: w.node(t, "ShaderNodeBsdfPrincipled", { "Base Color": [1, 0, 0, 1], Roughness: mix }) }, { flag: 64 });
    const body = w.node(g, "ShaderNodeBsdfDiffuse", { Color: [1, 0, 0, 1] }), shine = w.node(g, "ShaderNodeBsdfGlossy", { Color: [0, 0, 1, 1], Roughness: 0.25 });
    w.node(g, "NodeGroupOutput", { Color: w.node(g, "ShaderNodeMixShader", { Fac: w.node(g, "NodeGroupInput"), Shader: body, Shader_001: shine }) }, { flag: 64 });
    w.node(o, "ShaderNodeOutputMaterial", { Surface: w.node(o, "ShaderNodeGroup", { Color: 0 }, { id: w.tree(g) }) }, { flag: 64 });
    w.scene([w.object("Cube", cubeIn(w, [w.material("Muted", { use_nodes: 1, nodetree: w.tree(t) }), w.material("Group", { use_nodes: 1, nodetree: w.tree(o) })]))]);
    const m = await made(w);
    expect(m.file.meshes[0]!.paint!.materials).toMatchObject([{ name: "Muted", roughness: 0.125 }, { name: "Group", color: "#ff0000", roughness: 1 }]);
    expect(m.warnings).not.toMatch(/of the shaders it mixes/);
  });

  it("of more triangles than a design holds is refused before they are all made", async () => {
    const w = new BlendWriter(), big = w.mesh("Big", CORNERS, Array.from({ length: 50_000 }, (_, k) => FACES[k % 6]!));
    w.scene(Array.from({ length: 60 }, (_, k) => w.object(`Big ${k}`, big, { loc: [3 * k, 0, 0] })));
    const r = await convert(w.file());
    expect(!r.ok && r.error.what).toMatch(/more than 5 million triangles, more than a design can hold/);
  }, 30_000);

  // Two Mirrors make 64 of each face: too many after six levels of subdivision, not after five.
  it("subdivides a mesh less that its other modifiers would make too large", async () => {
    const w = new BlendWriter(), guide = w.object("Guide", undefined, { constraints: w.list([w.add("bConstraint")]) });
    const mirrors = [guide, undefined].map((mirror_ob) => w.add("MirrorModifierData", { modifier: { mode: 1 }, flag: 8 | 16 | 32, mirror_ob }));
    const mesh = w.mesh("Large", CORNERS, [...FACES, ...FACES, ...FACES]);
    w.scene([w.object("Large", mesh, { modifiers: w.list([w.add("SubsurfModifierData", { modifier: { mode: 1 }, subdivType: 1, levels: 6 }), ...mirrors], "modifier") }),
      w.object("Ball", cubeIn(w), { modifiers: w.list([w.add("SubsurfModifierData", { modifier: { mode: 1 }, subdivType: 0, levels: 5 })], "modifier"), loc: [9, 0, 0] })]);
    const r = await convert(w.file());
    if (!r.ok || r.kept) throw new Error(JSON.stringify(r));
    expect([...r.warnings].sort()).toEqual(["`Guide`: a constraint that places it is not worked out: it may stand elsewhere", "`Large`: its smooth surface has fewer faces than in Blender: it is larger than a design can hold"]);
    // What was said of the try that did not fit is taken back: all copies are there.
    const u = new BlendWriter(), row = u.add("ArrayModifierData", { modifier: { mode: 1 }, offset_type: 1, offset: [9, 0, 0], count: 100 }), across = u.add("MirrorModifierData", { modifier: { mode: 1 }, flag: 8 | 16 | 32 });
    u.scene([u.object("Row", cubeIn(u), { modifiers: u.list([u.add("SubsurfModifierData", { modifier: { mode: 1 }, subdivType: 1, levels: 6 }), row, across], "modifier") })]);
    expect((await convert(u.file()) as { warnings?: string[] }).warnings).toEqual(["`Row`: its smooth surface has fewer faces than in Blender: it is larger than a design can hold"]);
    // The others keep theirs, and one that no subdivision made large is left out at once.
    expect(importMeshFile(readMeshFile(r.bytes, "glb", "x"), { gap: 0 }).meshes.map((m) => m.mesh.indices.length / 3)).toContain(2 * 6 * 4 ** 5);
    const v = new BlendWriter(), grid = v.mesh("Grid", CORNERS, Array.from({ length: 50_000 }, (_, k) => FACES[k % 6]!));
    const thrice = [0, 1, 2].map(() => v.add("MirrorModifierData", { modifier: { mode: 1 }, flag: 8 | 16 | 32 }));
    const smooth = () => v.list([v.add("SubsurfModifierData", { modifier: { mode: 1 }, subdivType: 0, levels: 3 })], "modifier");
    v.scene([v.object("Grid", grid, { modifiers: v.list(thrice, "modifier") }), v.object("Ball", cubeIn(v), { modifiers: smooth() })]);
    const m = await made(v);
    expect(m.warnings).toBe("`Grid`: is left out: with its modifiers it is larger than a design can hold");
    expect(m.meshes.map((x) => x.mesh.indices.length / 3)).toEqual([2 * 6 * 4 ** 3]);
  }, 60_000);
});

/** Faces over points, without images, colours or creases. */
function poly(points: number[], faces: number[][]): Poly {
  const starts = [0];
  for (const f of faces) starts.push(starts.at(-1)! + f.length);
  return { points: Float64Array.from(points), starts: Int32Array.from(starts), corners: Int32Array.from(faces.flat()), slots: new Int32Array(faces.length), uvs: null, colors: null, creases: new Map(), corner: new Map() };
}
/** A cube of side 2 about the origin, its faces facing out. */
const cube = () => poly(CORNERS.flat(), FACES);
const square = (x0 = 0) => poly([x0, 0, 0, x0 + 1, 0, 0, x0 + 1, 1, 0, x0, 1, 0], [[0, 1, 2, 3]]);

const points = (m: Poly) => m.points.length / 3;
/** How often each edge is run, one way and the other: a closed mesh facing one way runs each once in each. */
function closed(m: Poly): boolean {
  const runs = new Map<string, number>();
  for (let f = 0; f < faceCount(m); f++) {
    const c = [...m.corners.subarray(m.starts[f]!, m.starts[f + 1]!)];
    c.forEach((a, i) => runs.set(`${a}>${c[(i + 1) % c.length]}`, (runs.get(`${a}>${c[(i + 1) % c.length]}`) ?? 0) + 1));
  }
  return [...runs].every(([k, n]) => n === 1 && runs.get(k.split(">").reverse().join(">")) === 1);
}
/** Six times the volume a closed mesh encloses is the sum over its triangles; positive when it faces out. */
function volume(m: Poly): number {
  let six = 0;
  const p = (v: number) => [m.points[3 * v]!, m.points[3 * v + 1]!, m.points[3 * v + 2]!] as const;
  for (let f = 0; f < faceCount(m); f++) {
    const a = p(m.corners[m.starts[f]!]!);
    for (let i = m.starts[f]! + 1; i + 1 < m.starts[f + 1]!; i++) {
      const b = p(m.corners[i]!), c = p(m.corners[i + 1]!);
      six += a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
    }
  }
  return six / 6;
}

describe("Blender's modifiers", () => {
  const acrossX: Mirror = { axes: [true, false, false], bisect: [false, false, false], flip: [false, false, false], merge: true, tolerance: 0.001, bisectTolerance: 0.001, mirrorU: false, mirrorV: false, frame: IDENTITY };

  it("Mirror doubles a half and joins it where the halves meet, facing the same way", () => {
    const m = mirror(square(), acrossX);
    expect([faceCount(m), points(m)]).toEqual([2, 6]);
    expect(Math.min(...m.points)).toBe(-1);
    // Both squares face +Z: the area the two enclose about the origin has one sign.
    const area = (f: number) => {
      const c = [...m.corners.subarray(m.starts[f]!, m.starts[f + 1]!)];
      return c.reduce((s, a, i) => s + m.points[3 * a]! * m.points[3 * c[(i + 1) % 4]! + 1]! - m.points[3 * c[(i + 1) % 4]!]! * m.points[3 * a + 1]!, 0) / 2;
    };
    expect([area(0), area(1)]).toEqual([1, 1]);
    expect(points(mirror(square(), { ...acrossX, merge: false }))).toBe(8);
  });

  it("Mirror with Bisect cuts a whole mesh at the plane first", () => {
    const whole = poly([-1, 0, 0, 2, 0, 0, 2, 1, 0, -1, 1, 0], [[0, 1, 2, 3]]);
    const m = mirror(whole, { ...acrossX, bisect: [true, false, false] });
    expect(faceCount(m)).toBe(2);
    expect([Math.min(...m.points), Math.max(...m.points)]).toEqual([-2, 2]);
  });

  it("Array sets copies in a row and merges those that touch", () => {
    const { mesh: row } = repeat(square(), { count: 4, step: translation(1, 0, 0) });
    expect([faceCount(row), points(row), Math.max(...row.points)]).toEqual([4, 16, 4]);
    // A point merged into another stays in the list, used by no face.
    const { mesh: joined } = repeat(square(), { count: 4, step: translation(1, 0, 0), merge: 0.01 });
    expect(new Set(joined.corners).size).toBe(10);
    const smooth = subdivide(joined, { levels: 2, smooth: true, useCreases: true, keepCorners: true }).mesh;
    expect(faceCount(smooth)).toBe(4 * 16);
    expect(smooth.points.every(Number.isFinite)).toBe(true);
    expect(repeat(square(), { count: 4, step: translation(1, 0, 0), merge: 0.01 }).apart).toBeUndefined();
    // A mesh smaller than the distance it merges at would have each of its points compared with each.
    const side = 80, fine: number[] = [], left = { pairs: 1_000_000 };
    for (let i = 0; i < side * side; i++) fine.push((i % side) / side, Math.floor(i / side) / side, 0);
    const tiny = repeat(poly(fine, [[0, 1, side + 1, side]]), { count: 400, step: translation(1, 0, 0), merge: 2 }, left);
    expect([tiny.count, tiny.apart, left.pairs < 0]).toEqual([400, true, true]);
    // It leaves the next one enough for its own few.
    expect(new Set(repeat(square(), { count: 4, step: translation(1, 0, 0), merge: 0.01 }, left).mesh.corners).size).toBe(10);
    // Points no face uses count too: a mesh of one face among millions of them is not repeated a million times.
    const heavy = { ...square(), points: new Float64Array(3 * 2_500_000) };
    expect(repeat(heavy, { count: 1_000_000, step: translation(1, 0, 0) }).count).toBe(2);
  });

  it("Solidify gives a sheet a closed shell of the thickness named", () => {
    const shell = { thickness: 0.1, offset: -1, even: true, rim: true, shell: true, flip: false, slot: 0, rimSlot: 0 };
    const m = solidify(square(), shell, 1);
    expect([faceCount(m), points(m), closed(m)]).toEqual([6, 8, true]);
    expect(volume(m)).toBeCloseTo(0.1, 9);
    const z = [...m.points].filter((_, i) => i % 3 === 2);
    expect([Math.min(...z), Math.max(...z)]).toEqual([-0.1, 0]);
    const middle = [...solidify(square(), { ...shell, offset: 0 }, 1).points].filter((_, i) => i % 3 === 2);
    expect([Math.min(...middle), Math.max(...middle)]).toEqual([-0.05, 0.05]);
    // Only Rim: the sheet as it is and a wall along each of its edges, without the second side.
    const walls = solidify(square(), { ...shell, shell: false }, 1);
    expect(faceCount(walls)).toBe(5);
    expect([...walls.corners.subarray(0, 4)].sort()).toEqual([0, 1, 2, 3]);
    // The sheet's own faces are the outer side, with Flip the inner one, whichever way the thickness goes; the other side
    // is new, turned over, and has the material the modifier names.
    for (const [offset, thickness, flip, own] of [[-1, 0.1, false, 0], [-1, -0.1, false, 0.1], [1, 0.1, false, 0.1], [1, -0.1, false, 0], [-1, 0.1, true, -0.1], [1, 0.1, true, 0]] as const) {
      const how = { ...shell, offset, thickness, flip, slot: 1 }, both = solidify(square(), how, 2), one = solidify(square(), { ...how, shell: false }, 2);
      const heights = (s: Poly, f: number) => [...new Set([...s.corners.subarray(4 * f, 4 * f + 4)].map((v) => s.points[3 * v + 2]! + 0))];
      const at = both.slots.indexOf(0), what = `${offset} ${thickness} ${flip}`;
      expect([heights(one, 0), heights(both, at), [...both.slots.subarray(0, 2)].sort()], what).toEqual([[own], [own], [0, 1]]);
      expect([...one.corners.subarray(0, 4)].map((v) => v % 4), what).toEqual([0, 1, 2, 3]);
    }
  });

  // A corner v of n faces lies on Catmull and Clark's surface at (n²·v + 4·Σe + Σf) / (n·(n + 5)), with e the far ends of
  // its edges and f the far corners of its faces: half the control cube's corner here.
  it("Subdivision smooths a cube to the surface's limit and keeps a creased one", () => {
    const how = { levels: 3, smooth: true, useCreases: true, keepCorners: false };
    const { mesh: m, levels } = subdivide(cube(), how);
    expect([levels, faceCount(m), closed(m)]).toEqual([3, 6 * 64, true]);
    // At a corner (1, 1, 1): v = 1; the three edge neighbours sum to 1 per axis; the three opposite face corners to -1.
    const limit = (9 * 1 + 4 * 1 + -1) / (3 * 8);
    const corner = Array.from({ length: points(m) }, (_, i) => i).find((i) => [0, 1, 2].every((k) => Math.abs(m.points[3 * i + k]! - limit) < 1e-9));
    expect(corner).toBeDefined();
    const sharp = cube();
    const edges = new Map<number, number>();
    for (let f = 0; f < 6; f++) for (let i = 0; i < 4; i++) edges.set(edgeKey(sharp.corners[4 * f + i]!, sharp.corners[4 * f + ((i + 1) % 4)]!), 10);
    expect(volume(subdivide({ ...sharp, creases: edges }, how).mesh)).toBeCloseTo(8, 9);
    expect(volume(subdivide(cube(), { ...how, smooth: false }).mesh)).toBeCloseTo(8, 9);
  });
});
