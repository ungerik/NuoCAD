// A glTF as Poly Haven, Sketchfab and Blender's "glTF Separate" give one: the .gltf, its .bin and its image, each a file
// (tests of the inserting of one). A tetrahedron of 1 m edges in one material with a colour image.

import { encodePng } from "./image-fixtures";

export function MATERIALS_GLTF(): { gltf: Uint8Array; bin: Uint8Array; image: Uint8Array } {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]), uvs = new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]);
  const indices = new Uint32Array([0, 2, 1, 0, 1, 3, 1, 2, 3, 0, 3, 2]);
  const parts = [positions, uvs, indices].map((a) => new Uint8Array(a.buffer));
  const bin = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  const views = parts.map((p, k) => {
    const byteOffset = parts.slice(0, k).reduce((n, q) => n + q.length, 0);
    bin.set(p, byteOffset);
    return { buffer: 0, byteOffset, byteLength: p.length };
  });
  const json = {
    asset: { version: "2.0" },
    scenes: [{ nodes: [0] }],
    nodes: [{ name: "Plate", mesh: 0 }],
    meshes: [{ name: "Plate", primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, indices: 2, material: 0 }] }],
    materials: [{ name: "Plate", pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0.5, roughnessFactor: 0.5 } }],
    textures: [{ source: 0 }],
    images: [{ uri: "textures/plate.png" }],
    buffers: [{ byteLength: bin.length, uri: "plate.bin" }],
    bufferViews: views,
    accessors: [
      { bufferView: 0, componentType: 5126, count: 4, type: "VEC3" },
      { bufferView: 1, componentType: 5126, count: 4, type: "VEC2" },
      { bufferView: 2, componentType: 5125, count: 12, type: "SCALAR" },
    ],
  };
  return { gltf: new TextEncoder().encode(JSON.stringify(json)), bin, image: encodePng(2, 2, new Uint8Array([220, 30, 30, 255, 220, 30, 30, 255, 30, 30, 220, 255, 30, 30, 220, 255])) };
}
