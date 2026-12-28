// A glTF 2.0 file opened: its JSON and its buffers, whether it is a .glb or a .gltf with embedded buffers, and the bytes of
// its images. gltf.ts reads meshes and materials from it, and the conversion of a file that keeps parts elsewhere or
// compresses them (src/formats/gltf.ts) writes a .glb from it.

import { fromBase64 } from "../../util/base64.js";
import { errorText } from "../../util/error.js";
import { MeshReadError } from "./types.js";

export interface GltfTextureRef {
  index: number;
  texCoord?: number;
  scale?: number;
  strength?: number;
  extensions?: { KHR_texture_transform?: { offset?: number[]; rotation?: number; scale?: number[]; texCoord?: number } };
}

export interface GltfMaterial {
  name?: string;
  pbrMetallicRoughness?: { baseColorFactor?: number[]; metallicFactor?: number; roughnessFactor?: number; baseColorTexture?: GltfTextureRef; metallicRoughnessTexture?: GltfTextureRef };
  normalTexture?: GltfTextureRef;
  occlusionTexture?: GltfTextureRef;
  emissiveTexture?: GltfTextureRef;
  emissiveFactor?: number[];
  alphaMode?: string;
  alphaCutoff?: number;
  extensions?: {
    KHR_materials_unlit?: object;
    KHR_materials_emissive_strength?: { emissiveStrength?: number };
    KHR_materials_transmission?: { transmissionFactor?: number };
    KHR_materials_pbrSpecularGlossiness?: { diffuseFactor?: number[]; diffuseTexture?: GltfTextureRef; glossinessFactor?: number };
  };
}

export interface GltfPrimitive {
  attributes?: Record<string, number>;
  indices?: number;
  mode?: number;
  material?: number;
  targets?: Record<string, number>[];
  extensions?: { KHR_draco_mesh_compression?: { bufferView: number; attributes: Record<string, number> } };
}

export interface GltfAccessor {
  bufferView?: number;
  byteOffset?: number;
  componentType: number;
  count: number;
  type: string;
  normalized?: boolean;
  sparse?: { count: number; indices: { bufferView: number; byteOffset?: number; componentType: number }; values: { bufferView: number; byteOffset?: number } };
  min?: number[];
  max?: number[];
}

export interface GltfMeshopt {
  buffer: number;
  byteOffset?: number;
  byteLength: number;
  byteStride: number;
  count: number;
  mode: string;
  filter?: string;
}

export interface GltfBufferView {
  buffer: number;
  byteOffset?: number;
  byteLength: number;
  byteStride?: number;
  target?: number;
  extensions?: { EXT_meshopt_compression?: GltfMeshopt; KHR_meshopt_compression?: GltfMeshopt };
}

export interface GltfNode {
  name?: string;
  mesh?: number;
  skin?: number;
  weights?: number[];
  children?: number[];
  matrix?: number[];
  translation?: number[];
  rotation?: number[];
  scale?: number[];
  extensions?: { EXT_mesh_gpu_instancing?: { attributes?: Record<string, number> }; KHR_node_visibility?: { visible?: boolean } };
}

export interface GltfTexture {
  sampler?: number;
  source?: number;
  extensions?: { EXT_texture_webp?: { source?: number }; EXT_texture_avif?: { source?: number }; KHR_texture_basisu?: { source?: number } };
}

export interface Gltf {
  asset?: { version?: string };
  scene?: number;
  scenes?: { nodes?: number[] }[];
  nodes?: GltfNode[];
  meshes?: { name?: string; weights?: number[]; primitives?: GltfPrimitive[] }[];
  skins?: { joints?: number[]; inverseBindMatrices?: number }[];
  accessors?: GltfAccessor[];
  bufferViews?: GltfBufferView[];
  buffers?: { uri?: string; byteLength: number }[];
  materials?: GltfMaterial[];
  textures?: GltfTexture[];
  samplers?: { wrapS?: number; wrapT?: number }[];
  images?: { name?: string; uri?: string; mimeType?: string; bufferView?: number }[];
  extensionsUsed?: string[];
  extensionsRequired?: string[];
}

export interface GltfFile {
  readonly json: Gltf;
  /** A buffer's bytes, an embedded one's decoded on first use; null for one kept in another file (`uri` names it) or
   *  without data. */
  readonly buffer: (index: number) => Uint8Array | null;
}

export function isGlb(bytes: Uint8Array): boolean {
  return bytes.length >= 12 && bytes[0] === 0x67 && bytes[1] === 0x6c && bytes[2] === 0x54 && bytes[3] === 0x46;
}

/** A JSON object with an `asset` naming glTF 2: what a .gltf file is. The whole text is searched: JSON may put its
 *  members in any order, an embedded buffer before the asset. */
export function isGltfJson(bytes: Uint8Array): boolean {
  const head = new TextDecoder().decode(bytes.subarray(0, Math.min(bytes.length, 4096))).trimStart();
  return head.startsWith("{") && /"asset"\s*:/.test(new TextDecoder().decode(bytes));
}

/** The bytes of a data: URI and its media type, or null for any other URI. */
export function dataUri(uri: string): { readonly bytes: Uint8Array; readonly mime: string } | null {
  if (!uri.startsWith("data:")) return null;
  const comma = uri.indexOf(",");
  const head = uri.slice(5, Math.max(comma, 5));
  if (comma < 0 || !/;base64$/.test(head)) throw new MeshReadError("only base64 data URIs are read");
  return { bytes: fromBase64(uri.slice(comma + 1)), mime: head.slice(0, -7) };
}

export function openGltf(bytes: Uint8Array): GltfFile {
  let json: Gltf;
  let bin: Uint8Array | null = null;
  try {
    if (isGlb(bytes)) {
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      if (view.getUint32(4, true) !== 2) throw new MeshReadError(`glTF version ${view.getUint32(4, true)} is not 2`);
      let at = 12;
      let text = "";
      while (at + 8 <= bytes.length) {
        const length = view.getUint32(at, true), type = view.getUint32(at + 4, true);
        const chunk = bytes.subarray(at + 8, at + 8 + length);
        if (chunk.length !== length) throw new MeshReadError("the GLB file ends early");
        if (type === 0x4e4f534a) text = new TextDecoder().decode(chunk);
        else if (type === 0x004e4942 && !bin) bin = chunk;
        at += 8 + length;
      }
      json = JSON.parse(text) as Gltf;
    } else json = JSON.parse(new TextDecoder().decode(bytes)) as Gltf;
  } catch (e) {
    if (e instanceof MeshReadError) throw e;
    throw new MeshReadError(`not a glTF file: ${errorText(e)}`);
  }
  if (typeof json?.asset?.version !== "string" || !json.asset.version.startsWith("2")) throw new MeshReadError(`glTF version ${json?.asset?.version ?? "(none)"} is not 2.0`);
  const held = new Map<number, Uint8Array | null>();
  const buffer = (k: number): Uint8Array | null => {
    let own = held.get(k);
    if (own !== undefined) return own;
    const b = json.buffers?.[k];
    try {
      own = b?.uri !== undefined ? (dataUri(b.uri)?.bytes ?? null) : b && k === 0 ? bin : null;
    } catch (e) {
      throw new MeshReadError(`buffer ${k}: ${errorText(e)}`);
    }
    held.set(k, own);
    return own;
  };
  return { json, buffer };
}

/** A buffer view's bytes, or null when its buffer has none or it reaches past it. */
export function viewBytes(file: GltfFile, view: number | undefined): Uint8Array | null {
  const bv = view === undefined ? undefined : file.json.bufferViews?.[view];
  const buffer = bv ? file.buffer(bv.buffer) : null;
  if (!bv || !buffer) return null;
  const from = bv.byteOffset ?? 0;
  return from >= 0 && bv.byteLength >= 0 && from + bv.byteLength <= buffer.length ? buffer.subarray(from, from + bv.byteLength) : null;
}

/** The media type of an image by its first bytes, or null: what a browser or this package's decoders may show. */
export function imageMime(b: Uint8Array): string | null {
  const text = (at: number, s: string) => [...s].every((c, i) => b[at + i] === c.charCodeAt(0));
  if (b[0] === 0x89 && text(1, "PNG")) return "image/png";
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (text(0, "RIFF") && text(8, "WEBP")) return "image/webp";
  if (text(4, "ftypavif")) return "image/avif";
  if (b[0] === 0xab && text(1, "KTX 2")) return "image/ktx2";
  return null;
}

/** Image `index` of an opened file: its bytes and media type; null when the file does not hold it. */
export function imageOf(file: GltfFile, index: number): { readonly bytes: Uint8Array; readonly mime: string } | null {
  const image = file.json.images?.[index];
  if (!image) return null;
  let bytes: Uint8Array | null;
  try {
    bytes = typeof image.uri === "string" ? (dataUri(image.uri)?.bytes ?? null) : viewBytes(file, image.bufferView);
  } catch {
    return null;
  }
  const mime = bytes && imageMime(bytes);
  return bytes && mime ? { bytes, mime } : null;
}

/** An image of a mesh asset's file (paint.ts MeshTexture.image), a copy; null when the file does not hold it. */
export function gltfImage(bytes: Uint8Array, index: number): { readonly bytes: Uint8Array; readonly mime: string } | null {
  try {
    const image = imageOf(openGltf(bytes), index);
    return image && { bytes: image.bytes.slice(), mime: image.mime };
  } catch (e) {
    if (e instanceof MeshReadError) return null;
    throw e;
  }
}
