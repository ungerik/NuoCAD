// GLB files (binary glTF 2.0) from print tessellations (file.save_mesh `format: glb`): NuoCAD's own writer of what
// upstream's file.export gives the format for. glTF is in metres with Y up, so the coordinates are written in metres as the
// design has them, Z up, and the root node turns them. One node per object, named after it, and with parts one node over
// those that belong together. A triangle's colour is its look's (threemf.ts MeshObject), one primitive a colour. No normals:
// a reader shades such a mesh flat, as the specification asks, which is the mesh as it is.

import type { MeshLook, MeshObject, MeshPart } from "./threemf.js";

const JSON_CHUNK = 0x4e4f534a, BIN_CHUNK = 0x004e4942;
/** Quarter turn about X: the design's Z is glTF's Y. */
const Z_UP = [-Math.SQRT1_2, 0, 0, Math.SQRT1_2];
const NO_LOOK: MeshLook = { color: "#b3b3b3", opacity: 1 };

/** An sRGB channel as the linear number glTF takes. */
const linear = (c: number): number => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const round = (x: number): number => Number(x.toPrecision(6));

export function writeGlb(objects: readonly MeshObject[], parts: readonly MeshPart[] = []): { bytes: Uint8Array; triangles: number[] } {
  const views: object[] = [], accessors: object[] = [], chunks: Uint8Array[] = [], materials: object[] = [], materialAt = new Map<string, number>();
  let length = 0;
  const view = (data: Float32Array | Uint32Array, target: number): number => {
    const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    views.push({ buffer: 0, byteOffset: length, byteLength: bytes.length, target });
    chunks.push(bytes);
    length += bytes.length;
    return views.length - 1;
  };
  const material = (look: MeshLook): number => {
    const key = `${look.color} ${look.opacity}`, known = materialAt.get(key);
    if (known !== undefined) return known;
    const [r, g, b] = [1, 3, 5].map((i) => round(linear(parseInt(look.color.slice(i, i + 2), 16) / 255)));
    materials.push({ name: look.color, pbrMetallicRoughness: { baseColorFactor: [r, g, b, look.opacity], metallicFactor: 0, roughnessFactor: 0.6 }, ...(look.opacity < 1 ? { alphaMode: "BLEND" } : {}) });
    materialAt.set(key, materials.length - 1);
    return materials.length - 1;
  };
  const triangles: number[] = [];
  const meshes = objects.map((o) => {
    const metres = Float32Array.from(o.mesh.positions, (x) => x / 1000), low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
    metres.forEach((x, i) => { low[i % 3] = Math.min(low[i % 3]!, x); high[i % 3] = Math.max(high[i % 3]!, x); });
    accessors.push({ bufferView: view(metres, 34962), componentType: 5126, count: metres.length / 3, type: "VEC3", min: low, max: high });
    const position = accessors.length - 1, groups = new Map<number, number[]>();
    for (let t = 0; t + 2 < o.mesh.indices.length; t += 3) {
      const look = o.triLooks?.[t / 3] ?? 0, group = groups.get(look) ?? [];
      if (!group.length) groups.set(look, group);
      group.push(o.mesh.indices[t]!, o.mesh.indices[t + 1]!, o.mesh.indices[t + 2]!);
    }
    triangles.push(Math.floor(o.mesh.indices.length / 3));
    return {
      name: o.name,
      primitives: [...groups].sort((a, b) => a[0] - b[0]).map(([look, indices]) => {
        accessors.push({ bufferView: view(Uint32Array.from(indices), 34963), componentType: 5125, count: indices.length, type: "SCALAR" });
        return { attributes: { POSITION: position }, indices: accessors.length - 1, material: material((look ? o.looks?.[look - 1] : o.look) ?? NO_LOOK) };
      }),
    };
  });
  // The root, the objects, then a node over each part's.
  const inPart = new Set(parts.flatMap((p) => p.members));
  const nodes = [
    { name: "Design", rotation: Z_UP, children: [...objects.keys()].filter((k) => !inPart.has(k)).map((k) => k + 1).concat(parts.map((_, k) => objects.length + 1 + k)) },
    ...objects.map((o, mesh) => ({ name: o.name, mesh })),
    ...parts.map((p) => ({ name: p.name, children: p.members.map((k) => k + 1) })),
  ];
  const json = new TextEncoder().encode(JSON.stringify({ asset: { version: "2.0", generator: "NuoCAD" }, scene: 0, scenes: [{ nodes: [0] }], nodes, meshes, materials, accessors, bufferViews: views, buffers: [{ byteLength: length }] }));
  const text = Math.ceil(json.length / 4) * 4, bytes = new Uint8Array(28 + text + length), head = new DataView(bytes.buffer);
  [0x46546c67, 2, bytes.length, text, JSON_CHUNK].forEach((v, k) => head.setUint32(4 * k, v, true));
  bytes.fill(0x20, 20 + json.length, 20 + text);
  bytes.set(json, 20);
  head.setUint32(20 + text, length, true);
  head.setUint32(24 + text, BIN_CHUNK, true);
  let at = 28 + text;
  for (const c of chunks) {
    bytes.set(c, at);
    at += c.length;
  }
  return { bytes, triangles };
}
