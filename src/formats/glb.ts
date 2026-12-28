// Writes a .glb: what an importer of an extension gives (importer.ts) and what src/formats/gltf.ts makes of a glTF whose
// parts lay elsewhere. The same model gives the same bytes, so inserting a file twice keeps one asset.

import type { MeshMaterial, MeshTexture, TextureWrap } from "../mesh/paint.js";
import { linearOf, linearRgb } from "../mesh/paint.js";
import { MeshReadError } from "../mesh/read/types.js";
import { imageMime, type Gltf } from "../mesh/read/gltfFile.js";

/** A model as an importer describes it: Y up, in metres, its triangles counter-clockwise seen from outside. */
export interface GlbScene {
  /** Each mesh as often as it stands somewhere; without any, every mesh stands once where it is. */
  readonly nodes?: readonly GlbNode[];
  readonly meshes: readonly GlbMesh[];
  readonly materials?: readonly MeshMaterial[];
  /** The images the materials name by number (MeshTexture.image): PNG, JPEG, WebP or AVIF. */
  readonly images?: readonly { readonly name?: string; readonly bytes: Uint8Array }[];
}

export interface GlbNode {
  readonly name?: string;
  readonly mesh: number;
  /** Column by column, 4×4. */
  readonly matrix?: readonly number[];
}

export interface GlbMesh {
  readonly name?: string;
  /** x, y, z per vertex. */
  readonly positions: Float32Array;
  /** u, v per vertex, v downwards from the image's top. */
  readonly uvs?: Float32Array;
  /** Red, green and blue per vertex, sRGB. */
  readonly colors?: Uint8Array;
  /** Triangles by material: each three vertices per triangle. */
  readonly parts: readonly { readonly indices: Uint32Array; readonly material?: number }[];
}

const WRAPS: Record<TextureWrap, number> = { repeat: 10497, mirror: 33648, clamp: 33071 };

/** The bytes of a .glb gathered part by part, each at a multiple of four. */
export class GlbBuffer {
  private readonly parts: Uint8Array[] = [];
  private length = 0;
  readonly views: { buffer: 0; byteOffset: number; byteLength: number; byteStride?: number; target?: number }[] = [];

  /** The number of a new buffer view holding `bytes`. */
  view(bytes: Uint8Array, more: { byteStride?: number; target?: number } = {}): number {
    this.views.push({ buffer: 0, byteOffset: this.length, byteLength: bytes.length, ...more });
    this.parts.push(bytes);
    this.length += bytes.length;
    const pad = (4 - (this.length % 4)) % 4;
    if (pad) this.parts.push(new Uint8Array(pad)), (this.length += pad);
    return this.views.length - 1;
  }

  /** The .glb of `json`, whose buffer views are this buffer's. */
  file(json: Gltf & Record<string, unknown>): Uint8Array {
    const { buffers: _b, bufferViews: _v, ...rest } = json;
    let text = new TextEncoder().encode(JSON.stringify({ ...rest, ...(this.length ? { buffers: [{ byteLength: this.length }], bufferViews: this.views } : {}) }));
    const pad = (4 - (text.length % 4)) % 4;
    if (pad) {
      const longer = new Uint8Array(text.length + pad).fill(0x20);
      longer.set(text);
      text = longer;
    }
    const total = 12 + 8 + text.length + (this.length ? 8 + this.length : 0);
    if (total > 0xffffffff) throw new MeshReadError("the model is larger than a .glb can be (4 GB)");
    const out = new Uint8Array(total), view = new DataView(out.buffer);
    view.setUint32(0, 0x46546c67, true);
    view.setUint32(4, 2, true);
    view.setUint32(8, total, true);
    view.setUint32(12, text.length, true);
    view.setUint32(16, 0x4e4f534a, true);
    out.set(text, 20);
    if (this.length) {
      let at = 20 + text.length;
      view.setUint32(at, this.length, true);
      view.setUint32(at + 4, 0x004e4942, true);
      at += 8;
      for (const p of this.parts) out.set(p, at), (at += p.length);
    }
    return out;
  }
}

const bytesOf = (a: Float32Array | Uint32Array | Uint8Array): Uint8Array => new Uint8Array(a.buffer, a.byteOffset, a.byteLength);

type Vertices = Pick<GlbMesh, "positions" | "uvs" | "colors">;

/** Gives a part of `m` the vertices it uses and no others: every reader copies all that a part names, so a mesh in fifty
 *  materials would otherwise be read fifty times over. */
function ownVertices(m: GlbMesh): (part: GlbMesh["parts"][number]) => GlbMesh["parts"][number] & Vertices {
  const place = new Int32Array(m.positions.length / 3).fill(-1);
  return (part) => {
    const used: number[] = [];
    const indices = part.indices.map((v) => (place[v]! >= 0 ? place[v]! : (place[v] = used.push(v) - 1)));
    for (const v of used) place[v] = -1;
    const taken = <T extends Float32Array | Uint8Array>(from: T, width: number, out: T): T => {
      used.forEach((v, i) => { for (let k = 0; k < width; k++) out[width * i + k] = from[width * v + k]!; });
      return out;
    };
    return {
      ...part,
      indices,
      positions: taken(m.positions, 3, new Float32Array(3 * used.length)),
      ...(m.uvs ? { uvs: taken(m.uvs, 2, new Float32Array(2 * used.length)) } : {}),
      ...(m.colors ? { colors: taken(m.colors, 3, new Uint8Array(3 * used.length)) } : {}),
    };
  };
}

function extent(positions: Float32Array): { min: number[]; max: number[] } {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i++) {
    min[i % 3] = Math.min(min[i % 3]!, positions[i]!);
    max[i % 3] = Math.max(max[i % 3]!, positions[i]!);
  }
  return { min, max };
}

export function writeGlb(scene: GlbScene): Uint8Array {
  const out = new GlbBuffer();
  const accessors: object[] = [];
  const accessor = (data: Float32Array | Uint32Array | Uint8Array, type: "SCALAR" | "VEC2" | "VEC3" | "VEC4", target: number, more: object = {}): number => {
    const width = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[type];
    accessors.push({ bufferView: out.view(bytesOf(data), { target }), componentType: data instanceof Float32Array ? 5126 : data instanceof Uint32Array ? 5125 : 5121, count: data.length / width, type, ...more });
    return accessors.length - 1;
  };
  const used = new Set<string>();
  const images = (scene.images ?? []).map((i, k) => {
    const mimeType = imageMime(i.bytes);
    if (!mimeType) throw new MeshReadError(`image ${i.name ?? k} is no PNG, JPEG, WebP or AVIF`);
    return { ...(i.name ? { name: i.name } : {}), mimeType, bufferView: out.view(i.bytes) };
  });
  const samplers: { wrapS: number; wrapT: number }[] = [];
  const textures: object[] = [];
  const known = new Map<string, number>();
  const texture = (t: MeshTexture): number => {
    const key = `${t.image} ${t.wrapS} ${t.wrapT}`;
    let n = known.get(key);
    if (n !== undefined) return n;
    let sampler = samplers.findIndex((s) => s.wrapS === WRAPS[t.wrapS] && s.wrapT === WRAPS[t.wrapT]);
    if (sampler < 0) sampler = samplers.push({ wrapS: WRAPS[t.wrapS], wrapT: WRAPS[t.wrapT] }) - 1;
    const mime = images[t.image]?.mimeType, by = mime === "image/webp" ? "EXT_texture_webp" : mime === "image/avif" ? "EXT_texture_avif" : null;
    if (!mime) throw new MeshReadError(`a material names image ${t.image}, which the model does not have`);
    if (by) used.add(by);
    n = textures.push({ sampler, ...(by ? { extensions: { [by]: { source: t.image } } } : { source: t.image }) }) - 1;
    known.set(key, n);
    return n;
  };
  const linear = (hex: string): number[] => linearRgb(hex).map((v) => Number(v.toFixed(6)));
  const materials = (scene.materials ?? []).map((m) => {
    if (m.unlit) used.add("KHR_materials_unlit");
    return {
      name: m.name,
      pbrMetallicRoughness: {
        baseColorFactor: [...linear(m.color), m.opacity],
        metallicFactor: m.metallic,
        roughnessFactor: m.roughness,
        ...(m.colorMap ? { baseColorTexture: { index: texture(m.colorMap) } } : {}),
        ...(m.surfaceMap ? { metallicRoughnessTexture: { index: texture(m.surfaceMap) } } : {}),
      },
      ...(m.normalMap ? { normalTexture: { index: texture(m.normalMap), scale: m.normalMap.scale } } : {}),
      ...(m.occlusionMap ? { occlusionTexture: { index: texture(m.occlusionMap), strength: m.occlusionMap.strength } } : {}),
      ...(m.emissive ? { emissiveFactor: linear(m.emissive) } : {}),
      ...(m.emissiveMap ? { emissiveTexture: { index: texture(m.emissiveMap) } } : {}),
      ...(m.alphaCutoff !== undefined ? { alphaMode: "MASK", alphaCutoff: m.alphaCutoff } : m.blend || m.opacity < 1 ? { alphaMode: "BLEND" } : {}),
      ...(m.unlit ? { extensions: { KHR_materials_unlit: {} } } : {}),
    };
  });
  const meshes = scene.meshes.map((m) => {
    const parts = m.parts.filter((p) => p.indices.length);
    return { ...(m.name ? { name: m.name } : {}), primitives: (parts.length > 1 ? parts.map(ownVertices(m)) : parts.map((p) => ({ ...m, ...p }))).map((p) => ({
      attributes: {
        POSITION: accessor(p.positions, "VEC3", 34962, p.positions.length ? extent(p.positions) : {}),
        ...(p.uvs ? { TEXCOORD_0: accessor(p.uvs, "VEC2", 34962) } : {}),
        // Linear, as glTF has a vertex's colour, in floats: a byte would lose the dark ones.
        ...(p.colors ? { COLOR_0: accessor(Float32Array.from(p.colors, linearOf), "VEC3", 34962) } : {}),
      },
      indices: accessor(p.indices, "SCALAR", 34963),
      ...(p.material !== undefined ? { material: p.material } : {}),
    })) };
  });
  const nodes = (scene.nodes ?? scene.meshes.map((m, k): GlbNode => ({ mesh: k, ...(m.name ? { name: m.name } : {}) }))).map((n) => ({ ...(n.name ? { name: n.name } : {}), mesh: n.mesh, ...(n.matrix ? { matrix: [...n.matrix] } : {}) }));
  const needed = [...used].filter((x) => x.startsWith("EXT_texture_"));
  return out.file({
    asset: { version: "2.0", generator: "NuoCAD" } as Gltf["asset"] & object,
    ...(used.size ? { extensionsUsed: [...used] } : {}),
    ...(needed.length ? { extensionsRequired: needed } : {}),
    scene: 0,
    scenes: [{ nodes: nodes.map((_, i) => i) }],
    nodes,
    meshes,
    accessors: accessors as unknown as NonNullable<Gltf["accessors"]>,
    ...(materials.length ? { materials } : {}),
    ...(images.length ? { images } : {}),
    ...(textures.length ? { textures, samplers } : {}),
  } as Gltf & Record<string, unknown>);
}
