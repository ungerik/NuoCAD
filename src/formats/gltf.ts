// A glTF that a design cannot keep as it is, made into a plain .glb as it is inserted: one whose buffers or images lie in
// other files (what Poly Haven, Sketchfab and Blender's "glTF Separate" give), or whose meshes are compressed (Draco,
// meshopt). The .glb holds the same nodes, meshes, materials and images; only where the bytes are changes.

import { COMPONENTS } from "../mesh/read/gltf.js";
import { MeshReadError } from "../mesh/read/types.js";
import { errorText } from "../util/error.js";
import { dataUri, imageMime, isGlb, isGltfJson, openGltf, viewBytes, type Gltf, type GltfAccessor, type GltfFile } from "../mesh/read/gltfFile.js";
import { GlbBuffer } from "./glb.js";
import { ImportError, type FileImporter, type ImportInput, type ImportOutput } from "./importer.js";

const DRACO = "KHR_draco_mesh_compression";
const MESHOPT = ["EXT_meshopt_compression", "KHR_meshopt_compression"] as const;
/** The most bytes the parts may take in the .glb, decompressed: past it the .glb would not fit in a design either. */
const MAX_EXPANDED = 1 << 30;

/** NuoCAD reads a glTF itself; this makes one a design cannot keep as it is into one it can. */
export const GLTF_IMPORTER: FileImporter = {
  format: "gltf",
  title: "glTF",
  extensions: [".gltf", ".glb"],
  sniff: (bytes) => (isGlb(bytes) || isGltfJson(bytes)) && needsWork(bytes),
  convert: plainGltf,
};

/** Whether the file must be rewritten; a design keeps any other as it is. */
function needsWork(bytes: Uint8Array): boolean {
  const { json } = openGltf(bytes);
  const elsewhere = (x: { uri?: string }) => x.uri !== undefined && !x.uri.startsWith("data:");
  return (json.buffers ?? []).some(elsewhere) || (json.images ?? []).some(elsewhere) || [DRACO, ...MESHOPT].some((x) => json.extensionsUsed?.includes(x) || json.extensionsRequired?.includes(x));
}

/** The plain .glb of `input`, and the files it names that were not given: without a buffer the model cannot be read, so
 *  that is refused naming them; without an image its surfaces keep their plain colour. */
async function plainGltf(input: ImportInput): Promise<ImportOutput> {
  const opened = openGltf(input.bytes);
  const json = structuredClone(opened.json) as Gltf & Record<string, unknown>;
  const missing: string[] = [];
  const buffers = (json.buffers ?? []).map(({ uri }, k) => {
    if (uri === undefined || uri.startsWith("data:")) return opened.buffer(k);
    const given = input.file(uri);
    if (!given) missing.push(uri);
    return given;
  });
  const images = (json.images ?? []).map((i) => {
    if (i.uri === undefined) return null;
    const embedded = dataUri(i.uri);
    if (embedded) return embedded.bytes;
    const given = input.file(i.uri);
    if (!given) missing.push(i.uri);
    return given;
  });
  const lost = missing.filter((u) => json.buffers?.some((b) => b.uri === u));
  if (lost.length) throw new ImportError(`it keeps its shapes in ${lost.length === 1 ? "another file" : "other files"} (${[...new Set(lost)].join(", ")}): give ${lost.length === 1 ? "it" : "them"} with it`, [...new Set(missing)]);
  const file: GltfFile = { json, buffer: (k) => buffers[k] ?? null };
  const out = new GlbBuffer();
  let expanded = 0;
  const grow = (n: number) => {
    expanded += n;
    if (!(expanded <= MAX_EXPANDED)) throw new MeshReadError("the glTF's parts take more than 1 GB");
  };

  // The buffer views, decompressed where meshopt packed them, in one buffer.
  const dracoViews = new Set((json.meshes ?? []).flatMap((m) => (m.primitives ?? []).flatMap((p) => (p.extensions?.[DRACO] ? [p.extensions[DRACO].bufferView] : []))));
  const meshopt = (json.bufferViews ?? []).some((v) => MESHOPT.some((x) => v.extensions?.[x])) ? (await import("meshoptimizer/decoder")).MeshoptDecoder : null;
  if (meshopt) await meshopt.ready;
  const views = (json.bufferViews ?? []).map((v, k) => {
    if (dracoViews.has(k)) return -1;
    const packed = v.extensions?.EXT_meshopt_compression ?? v.extensions?.KHR_meshopt_compression;
    const keep = { ...(v.byteStride !== undefined ? { byteStride: v.byteStride } : {}), ...(v.target !== undefined ? { target: v.target } : {}) };
    if (!packed) {
      const own = viewBytes(file, k);
      // Views may name the same bytes again and again.
      if (own) grow(own.length);
      return out.view(own ?? new Uint8Array(0), keep);
    }
    const source = buffers[packed.buffer]?.subarray(packed.byteOffset ?? 0, (packed.byteOffset ?? 0) + packed.byteLength);
    if (!source || source.length !== packed.byteLength || !(packed.count >= 0) || !(packed.byteStride > 0)) throw new MeshReadError(`compressed buffer view ${k} has no data`);
    grow(packed.count * packed.byteStride);
    const plain = new Uint8Array(packed.count * packed.byteStride);
    try {
      meshopt!.decodeGltfBuffer(plain, packed.count, packed.byteStride, source, packed.mode, packed.filter);
    } catch (e) {
      throw new MeshReadError(`compressed buffer view ${k} cannot be read: ${errorText(e)}`);
    }
    return out.view(plain, keep);
  });
  for (const a of json.accessors ?? []) {
    if (a.bufferView !== undefined && views[a.bufferView] !== undefined) a.bufferView = views[a.bufferView]!;
    if (a.sparse) for (const part of [a.sparse.indices, a.sparse.values]) if (views[part.bufferView] !== undefined) part.bufferView = views[part.bufferView]!;
  }

  if (dracoViews.size) await expandDraco(file, out, grow);
  if (json.images) json.images = json.images.map((i, k) => {
    const bytes = images[k];
    if (i.uri === undefined) return { ...i, ...(i.bufferView !== undefined ? { bufferView: views[i.bufferView]! } : {}) };
    const mimeType = bytes && imageMime(bytes);
    // An image that was not given keeps its name, so the import says which it was.
    if (!bytes || !mimeType) return i.uri.startsWith("data:") ? { name: i.name ?? `image ${k}` } : { name: i.name ?? i.uri, uri: i.uri };
    const { uri, ...rest } = i;
    grow(bytes.length);
    return { ...rest, ...(i.name === undefined && !uri.startsWith("data:") ? { name: uri } : {}), mimeType, bufferView: out.view(bytes) };
  });
  const undone = new Set<string>([DRACO, ...MESHOPT]);
  for (const key of ["extensionsUsed", "extensionsRequired"] as const) {
    const left = json[key]?.filter((x) => !undone.has(x));
    if (left?.length) json[key] = left;
    else delete json[key];
  }
  return { model: out.file(json), warnings: [], ...(missing.length ? { missing } : {}) };
}

/** Each Draco primitive's triangles and attributes as plain accessors, written to `out`. */
async function expandDraco(file: GltfFile, out: GlbBuffer, grow: (bytes: number) => void): Promise<void> {
  const draco = await (await import("./vendor/dracoDecoder.js")).default();
  const { json } = file;
  const accessors = (json.accessors ??= []);
  const decoder = new draco.Decoder();
  /** A decoded array copied out of the decoder's memory. */
  const copied = (bytes: number, read: (at: number) => boolean): Uint8Array => {
    grow(bytes);
    const at = draco._malloc(bytes);
    try {
      if (!at || !read(at)) throw new MeshReadError("a Draco mesh cannot be read");
      return new Uint8Array(draco.HEAPF32.buffer, at, bytes).slice();
    } finally {
      draco._free(at);
    }
  };
  try {
    for (const [m, mesh] of (json.meshes ?? []).entries())
      for (const p of mesh.primitives ?? []) {
        const packed = p.extensions?.[DRACO];
        if (!packed) continue;
        const bytes = viewBytes(file, packed.bufferView);
        if (!bytes) throw new MeshReadError(`mesh ${m}: its compressed data is missing`);
        const model = new draco.Mesh();
        try {
          const status = decoder.DecodeArrayToMesh(bytes, bytes.length, model);
          if (!status.ok()) throw new MeshReadError(`mesh ${m}: Draco: ${status.error_msg()}`);
          const faces = model.num_faces(), points = model.num_points();
          const indices = copied(12 * faces, (at) => decoder.GetTrianglesUInt32Array(model, 12 * faces, at));
          const plain = (a: GltfAccessor): number => accessors.push(a) - 1;
          // The decoder gives single triangles, also of a primitive the file calls a strip.
          p.mode = 4;
          p.indices = plain({ bufferView: out.view(indices, { target: 34963 }), componentType: 5125, count: 3 * faces, type: "SCALAR" });
          const attributes: Record<string, number> = { ...p.attributes };
          for (const [name, id] of Object.entries(packed.attributes)) {
            const a = decoder.GetAttributeByUniqueId(model, id), width = a.num_components();
            const type = ["", "SCALAR", "VEC2", "VEC3", "VEC4"][width];
            if (!type) continue;
            const values = copied(4 * width * points, (at) => decoder.GetAttributeDataArrayForAllPoints(model, a, draco.DT_FLOAT32, 4 * width * points, at));
            // The decoder gives a normalized attribute's whole numbers as 0 to 1; a file may say so on its accessor alone.
            const said = accessors[p.attributes?.[name] ?? -1];
            const scale = said?.normalized && !a.normalized() ? (COMPONENTS[said.componentType]?.scale ?? 1) : 1;
            if (scale !== 1) {
              const f = new Float32Array(values.buffer);
              for (let i = 0; i < f.length; i++) f[i] = f[i]! / scale;
            }
            attributes[name] = plain({ bufferView: out.view(values, { target: 34962 }), componentType: 5126, count: points, type, ...(name === "POSITION" && said?.min ? { min: said.min, max: said.max! } : {}) });
          }
          p.attributes = attributes;
          const { [DRACO]: _, ...others } = p.extensions as Record<string, unknown>;
          if (Object.keys(others).length) p.extensions = others as NonNullable<typeof p.extensions>;
          else delete p.extensions;
        } finally {
          draco.destroy(model);
        }
      }
  } finally {
    draco.destroy(decoder);
  }
  // The accessors the packed primitives had name no data; those left without a view would be refused, so they go to zero.
  for (const a of accessors) if (a.bufferView === -1) delete a.bufferView;
}
