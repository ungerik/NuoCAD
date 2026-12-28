// glTF 2.0, as a .glb or as a .gltf whose buffers are embedded (data: URIs). Upstream (crates/io/src/gltf_in.rs, at
// b01cd9515700, MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md) reads its metres as millimetres and
// its Y up, and keeps the node tree as nested components; NuoCAD brings it in flat (decision 43): one mesh per node
// that places a mesh, with the node's transform and its parents' applied, the node named after itself, else its mesh,
// else Mesh<k>. Triangles, strips and fans are read; points and lines, triangles that repeat a corner and
// indices after the last whole triangle are left out with a warning (upstream #34883).
//
// Its materials come along (paint.ts; decision 69): base colour, opacity, metalness, roughness, what glows, and the
// images for them, the bumps and the corners' shade. Upstream makes one body per mesh and material and keeps no image;
// here a mesh stays one body with a material per triangle, so a closed shape painted in two colours stays closed.
//
// The second reading (MeshReading; designs made before keep the first) also poses what moves: a mesh hung on bones stands
// as the bones do, shape keys count at the weights the file gives, instanced nodes place each instance, and a node the
// file hides (KHR_node_visibility) is left out. Animations are not played.
//
// Not read here: a buffer in another file and the compression extensions (Draco, meshopt), which src/formats/gltf.ts
// resolves into a plain .glb as the file is inserted; and the file's normals, as the display works out its own.

import { imageOf, openGltf, type Gltf, type GltfMaterial, type GltfTextureRef } from "./gltfFile.js";
import { MAX_FILE_PLACEMENTS, MAX_FILE_POINTS, MAX_FILE_TRIANGLES, MESH_READING, MeshReadError, type FileMesh, type MeshReading } from "./types.js";
import { linearHex, PLAIN_MATERIAL, srgbByte, turnCorners, type MeshMaterial, type MeshPaint, type MeshTexture, type TextureWrap } from "../paint.js";

export { isGlb, isGltfJson } from "./gltfFile.js";

/** The numbers of an accessor by its component type; `scale`: what stands for 1 where they are normalized. */
export const COMPONENTS: Readonly<Record<number, { size: number; read: (v: DataView, at: number) => number; scale: number }>> = {
  5120: { size: 1, read: (v, at) => v.getInt8(at), scale: 127 },
  5121: { size: 1, read: (v, at) => v.getUint8(at), scale: 255 },
  5122: { size: 2, read: (v, at) => v.getInt16(at, true), scale: 32767 },
  5123: { size: 2, read: (v, at) => v.getUint16(at, true), scale: 65535 },
  5125: { size: 4, read: (v, at) => v.getUint32(at, true), scale: 1 },
  5126: { size: 4, read: (v, at) => v.getFloat32(at, true), scale: 1 },
};
const WIDTH: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
/** An index list holds at most three per triangle. */
const MAX_INDICES = 3 * MAX_FILE_TRIANGLES;
/** The most points all shape keys together may move: each key costs as much as the mesh, whatever little the file holds. */
const MAX_MOVED = 4 * MAX_FILE_POINTS;
/** Extensions a file may require: read here, or changing only how it looks (every other KHR_materials_* too). */
const KNOWN = new Set(["KHR_texture_transform", "KHR_mesh_quantization", "EXT_mesh_gpu_instancing", "KHR_node_visibility", "KHR_lights_punctual", "EXT_texture_webp", "EXT_texture_avif", "KHR_texture_basisu", "KHR_animation_pointer", "KHR_xmp_json_ld"]);
/** Compression that src/formats/gltf.ts undoes as a file is inserted. */
const COMPRESSED = new Set(["KHR_draco_mesh_compression", "EXT_meshopt_compression", "KHR_meshopt_compression"]);
/** How much of what is behind a fully transmitting material (glass, KHR_materials_transmission) shows through it. */
const TRANSMITTED = 0.75;

/** A material as the reader uses it: with the UV set its images lie on, and how the file moves them there. */
interface ReadMaterial {
  readonly material: MeshMaterial;
  /** The images' UV set and transform (2×3, column by column); null: no image. */
  readonly uv: { readonly set: number; readonly m: readonly number[] } | null;
  /** An image is left out because it lies otherwise than the first. */
  readonly apart: boolean;
}

/** The material for corners without places on its images, which would all show the images' first pixel. */
function bare(m: ReadMaterial): ReadMaterial {
  const { colorMap: _c, normalMap: _n, surfaceMap: _s, emissiveMap, occlusionMap: _o, emissive, ...rest } = m.material;
  return { material: { ...rest, ...(emissive && !emissiveMap ? { emissive } : {}) }, uv: null, apart: false };
}

export function readGltf(bytes: Uint8Array, defaultName: string, reading: MeshReading = MESH_READING): { meshes: FileMesh[]; warnings: string[] } {
  const file = openGltf(bytes);
  const { json, buffer } = file;
  const required = (json.extensionsRequired ?? []).filter((x) => !KNOWN.has(x) && !x.startsWith("KHR_materials_"));
  if (required.length) {
    if (required.every((x) => COMPRESSED.has(x))) throw new MeshReadError(`the glTF file is compressed (${required.join(", ")}): insert it from its file, which decompresses it, or export it again without compression`);
    throw new MeshReadError(`the glTF file needs ${required.join(", ")}, which NuoCAD does not read`);
  }
  for (const [k, b] of (json.buffers ?? []).entries()) {
    if (b.uri !== undefined && !b.uri.startsWith("data:")) throw new MeshReadError(`the glTF file keeps buffer ${k} in another file (${b.uri}): insert it together with that file, as a .glb, or with its buffers embedded`);
  }
  /** Accessor `index`'s values, refused when it holds more than `most` elements (checked before anything is allocated),
   *  and for an index list unless it is whole numbers, one per element. */
  const accessor = (index: number, what: string, most: number, as: "numbers" | "indices" | "positions" = "numbers"): { values: Float64Array; width: number } => {
    const a = json.accessors?.[index];
    if (!a) throw new MeshReadError(`${what}: no accessor ${index}`);
    const c = COMPONENTS[a.componentType], width = WIDTH[a.type];
    if (!c || !width) throw new MeshReadError(`${what}: accessor ${index} has a type NuoCAD does not read`);
    if (!Number.isSafeInteger(a.count) || a.count < 0) throw new MeshReadError(`${what}: accessor ${index} has the count ${a.count}`);
    if (a.count > most) throw new MeshReadError(`glTF with more than ${most === MAX_INDICES ? MAX_FILE_TRIANGLES + " triangles" : MAX_FILE_POINTS + " points"}`);
    const indices = as === "indices";
    if (indices && (width !== 1 || (a.componentType !== 5121 && a.componentType !== 5123 && a.componentType !== 5125))) throw new MeshReadError(`${what}: the index accessor ${index} is not a list of whole numbers`);
    /** `count` elements of `per` numbers at a buffer view's bytes, given to `take`. */
    const each = (view: number, offset: number, type: { size: number; read: (v: DataView, at: number) => number }, per: number, count: number, tight: boolean, take: (i: number, k: number, v: number) => void) => {
      const bv = json.bufferViews?.[view];
      const buf = bv ? buffer(bv.buffer) : null;
      if (!bv || !buf) throw new MeshReadError(`${what}: buffer view ${view} has no data`);
      const data = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
      const stride = tight ? type.size * per : (bv.byteStride ?? type.size * per);
      const base = (bv.byteOffset ?? 0) + offset;
      if (count && base + stride * (count - 1) + type.size * per > Math.min(buf.byteLength, (bv.byteOffset ?? 0) + bv.byteLength)) throw new MeshReadError(`${what}: accessor ${index} reaches past its buffer`);
      for (let i = 0; i < count; i++) for (let k = 0; k < per; k++) take(i, k, type.read(data, base + i * stride + k * type.size));
    };
    // Whole numbers that stand for 0 to 1 (or -1 to 1), as quantized files store UVs, colours and positions. The first
    // reading took positions as the numbers they are, and a design made with it keeps its size.
    const scale = a.normalized && !indices && !(as === "positions" && reading === 1) ? c.scale : 1;
    const read = (v: number) => (scale === 1 ? v : Math.max(v / scale, -1));
    // Without a buffer view its values are zeros, which only a sparse accessor fills.
    if (a.bufferView === undefined && !a.sparse) throw new MeshReadError(`${what}: accessor ${index} has no buffer view`);
    const values = new Float64Array(a.count * width);
    if (a.bufferView !== undefined) each(a.bufferView, a.byteOffset ?? 0, c, width, a.count, false, (i, k, v) => void (values[i * width + k] = read(v)));
    if (a.sparse) {
      const s = a.sparse, at = COMPONENTS[s.indices?.componentType];
      if (!at || !Number.isSafeInteger(s.count) || s.count < 0 || s.count > a.count) throw new MeshReadError(`${what}: accessor ${index} is sparse in a way NuoCAD does not read`);
      const where = new Uint32Array(s.count);
      each(s.indices.bufferView, s.indices.byteOffset ?? 0, at, 1, s.count, true, (i, _, v) => void (where[i] = v));
      if (where.some((i) => i >= a.count)) throw new MeshReadError(`${what}: accessor ${index} fills in values it does not have`);
      each(s.values.bufferView, s.values.byteOffset ?? 0, c, width, s.count, true, (i, k, v) => void (values[where[i]! * width + k] = read(v)));
    }
    return { values, width };
  };
  /** Per image asked for: its media type, or null when it cannot be shown. */
  const mimes = new Map<number, string | null>();
  const mimeOf = (image: number): string | null => {
    let mime = mimes.get(image);
    if (mime === undefined) mimes.set(image, (mime = imageOf(file, image)?.mime ?? null));
    return mime;
  };
  const materials = readMaterials(json, mimeOf), bared = new Map<ReadMaterial, ReadMaterial>();
  const meshes: FileMesh[] = [];
  const warnings: string[] = [];
  let total = 0, points = 0, moved = 0, placements = 0, leftOut = 0, degenerate = 0, stray = 0, hidden = 0, unread = 0, unplaced = 0;
  /** What a surface alone needs, its colours or its places on the images: null when it cannot be read. The mesh is read
   *  without it, as it was before NuoCAD read colours, so no design made then loses its body. */
  const looks = (index: number | undefined, what: string, count: number): ReturnType<typeof accessor> | null => {
    if (index === undefined) return null;
    try {
      return accessor(index, what, count);
    } catch {
      unread++;
      return null;
    }
  };
  /** Bones' matrices for a skin, per joint: where the joint stands now times where it was when the mesh was bound. */
  const bones = new Map<number, number[][] | null>();
  const world = new Map<number, number[]>();
  const bonesOf = (skin: number): number[][] | null => {
    const known = bones.get(skin);
    if (known !== undefined) return known;
    const s = json.skins?.[skin];
    let out: number[][] | null = null;
    if (s?.joints?.length) {
      const inverse = s.inverseBindMatrices !== undefined ? accessor(s.inverseBindMatrices, `skin ${skin}`, MAX_FILE_POINTS) : null;
      if (inverse && (inverse.width !== 16 || inverse.values.length < 16 * s.joints.length)) throw new MeshReadError(`skin ${skin}: inverseBindMatrices is not a matrix per joint`);
      out = s.joints.map((j, k) => multiply(world.get(j) ?? IDENTITY, inverse ? Array.from(inverse.values.subarray(16 * k, 16 * k + 16)) : IDENTITY));
    }
    bones.set(skin, out);
    return out;
  };
  const meshOf = (m: number, xf: number[], name: string, posed: { readonly skin?: number | undefined; readonly weights?: readonly number[] | undefined } = {}) => {
    const mesh = json.meshes?.[m];
    if (!mesh) throw new MeshReadError(`no mesh ${m}`);
    const positions: number[] = [];
    const triangles: number[] = [];
    const materialOf: number[] = [], corners: number[] = [], shades: number[] = [];
    const used: MeshMaterial[] = [];
    const numberOf = new Map<ReadMaterial | null, number>();
    const drawn = (json.materials?.length ?? 0) > 0;
    /** Whether any primitive so far had UVs or vertex colours: the corners before get white and (0, 0). */
    let mapped = false, shaded = false;
    // Whether the file gives the mesh a triangle, usable or not: one that has only unusable ones keeps its place among
    // the file's meshes, which an import's steps name by number, and the import says that nothing of it is left.
    let given = false;
    const matrices = reading > 1 && posed.skin !== undefined ? bonesOf(posed.skin) : null;
    const weights = reading > 1 ? (posed.weights ?? mesh.weights ?? []) : [];
    for (const p of mesh.primitives ?? []) {
      const mode = p.mode ?? 4;
      if (mode < 4 || mode > 6) {
        leftOut++;
        continue;
      }
      const at = p.attributes?.POSITION;
      if (at === undefined) continue;
      // Points are counted per use: each primitive, and each node placing the mesh, copies all of its POSITION accessor.
      const pos = accessor(at, `mesh ${m}`, MAX_FILE_POINTS - points, "positions");
      if (pos.width !== 3) throw new MeshReadError(`mesh ${m}: POSITION is not VEC3`);
      points += pos.values.length / 3;
      const base = positions.length / 3, before = triangles.length;
      const count = pos.values.length / 3;
      weights.forEach((w, k) => {
        const target = w ? p.targets?.[k]?.["POSITION"] : undefined;
        if (target === undefined) return;
        if ((moved += count) > MAX_MOVED) throw new MeshReadError(`glTF whose shape keys move points more than ${MAX_MOVED} times`);
        const by = accessor(target, `mesh ${m}`, count);
        if (by.values.length === pos.values.length) for (let i = 0; i < by.values.length; i++) pos.values[i]! += w * by.values[i]!;
      });
      const bound = matrices && bindings(p.attributes!, count, (a) => accessor(a, `mesh ${m}`, count));
      for (let i = 0; i < count; i++) {
        const x = pos.values[3 * i]!, y = pos.values[3 * i + 1]!, z = pos.values[3 * i + 2]!;
        const q = bound ? hung(bound, matrices!, i, x, y, z) : null;
        positions.push(...(q ?? transformPoint(xf, x, y, z)));
      }
      const idx = p.indices !== undefined ? Array.from(accessor(p.indices, `mesh ${m}`, MAX_INDICES, "indices").values) : Array.from({ length: count }, (_, i) => i);
      if (idx.some((i) => !(i >= 0 && i < count))) throw new MeshReadError(`mesh ${m}: an index names a vertex the primitive does not have`);
      // The primitive's material, its corners' places on the images and their colours.
      let own = p.material !== undefined ? (materials[p.material] ?? null) : null;
      const color = looks(p.attributes!["COLOR_0"], `mesh ${m}`, count);
      const tint = color && color.width >= 3 && color.values.length === color.width * count ? color : null;
      const uv = own?.uv ? looks(p.attributes![`TEXCOORD_${own.uv.set}`], `mesh ${m}`, count) : null;
      const place = uv && uv.width === 2 && uv.values.length === 2 * count ? uv.values : null;
      if (own?.uv && !place) {
        // Those that cannot be read are counted already.
        if (uv || p.attributes![`TEXCOORD_${own.uv.set}`] === undefined) unplaced++;
        if (!bared.has(own)) bared.set(own, bare(own));
        own = bared.get(own)!;
      }
      let number = numberOf.get(own);
      if (number === undefined) numberOf.set(own, (number = used.push(own?.material ?? PLAIN_MATERIAL) - 1));
      if (tint && !shaded) {
        shaded = true;
        for (let i = 0; i < 3 * triangles.length; i++) shades.push(255);
      }
      if (place && !mapped) {
        mapped = true;
        for (let i = 0; i < 2 * triangles.length; i++) corners.push(0);
      }
      let whole = 0;
      const add = (a: number, b: number, c: number) => {
        whole++;
        if (a === b || b === c || c === a) return;
        triangles.push(base + a, base + b, base + c);
        materialOf.push(number!);
        for (const i of [a, b, c]) {
          if (mapped) {
            const u = place?.[2 * i] ?? 0, v = place?.[2 * i + 1] ?? 0, t = own?.uv?.m;
            corners.push(...(place && t ? [t[0]! * u + t[2]! * v + t[4]!, t[1]! * u + t[3]! * v + t[5]!] : [0, 0]));
          }
          if (shaded) for (let k = 0; k < 3; k++) shades.push(tint ? srgbByte(tint.values[tint.width * i + k]!) : 255);
        }
      };
      if (mode === 4) {
        for (let i = 0; i + 2 < idx.length; i += 3) add(idx[i]!, idx[i + 1]!, idx[i + 2]!);
        stray += idx.length % 3;
        // A strip or fan repeats an index on purpose, to stitch runs together: only a list's are left out of the model.
        degenerate += whole - (triangles.length - before) / 3;
      }
      else if (mode === 5) for (let i = 0; i + 2 < idx.length; i++) i % 2 ? add(idx[i + 1]!, idx[i]!, idx[i + 2]!) : add(idx[i]!, idx[i + 1]!, idx[i + 2]!);
      else for (let i = 1; i + 1 < idx.length; i++) add(idx[0]!, idx[i]!, idx[i + 1]!);
      given ||= whole > 0;
      total += whole;
      if (total > MAX_FILE_TRIANGLES) throw new MeshReadError(`glTF with more than ${MAX_FILE_TRIANGLES} triangles`);
    }
    if (!given) return;
    let paint: MeshPaint | null = drawn || shaded ? { materials: used, materialOf: Uint32Array.from(materialOf), ...(mapped ? { uvs: Float32Array.from(corners) } : {}), ...(shaded ? { colors: Uint8Array.from(shades) } : {}) } : null;
    // A mesh hung on bones stands where they do: its node's own transform, mirroring or not, does not count.
    if (!matrices && determinant(xf) < 0) {
      for (let i = 0; i + 2 < triangles.length; i += 3) [triangles[i + 1], triangles[i + 2]] = [triangles[i + 2]!, triangles[i + 1]!];
      if (paint) paint = turnCorners(paint, () => true);
    }
    meshes.push({ name, positions: Float64Array.from(positions), triangles: Uint32Array.from(triangles), ...(paint ? { paint } : {}) });
  };
  /** Each node the scene places, with its transform; the meshes are read after, as bones may come later in the tree. */
  const placed: { readonly n: number; readonly xf: number[] }[] = [];
  const visit = (n: number, parent: number[], depth: number, out = false) => {
    const node = json.nodes?.[n];
    if (!node) throw new MeshReadError(`no node ${n}`);
    if (depth > 64) throw new MeshReadError("nodes nest deeper than 64 (or contain themselves)");
    if (++placements > MAX_FILE_PLACEMENTS) throw new MeshReadError(`glTF places nodes more than ${MAX_FILE_PLACEMENTS} times`);
    // A hidden node is not placed, nor what is under it; but a bone among them still holds the mesh that hangs on it.
    if (!out && reading > 1 && node.extensions?.KHR_node_visibility?.visible === false) (out = true), hidden++;
    const xf = multiply(parent, local(node));
    world.set(n, xf);
    if (node.mesh !== undefined && !out) placed.push({ n, xf });
    for (const c of node.children ?? []) visit(c, xf, depth + 1, out);
  };
  const scene = json.scenes?.[json.scene ?? 0];
  if (scene) {
    for (const n of scene.nodes ?? []) visit(n, IDENTITY, 0);
    for (const { n, xf } of placed) {
      const node = json.nodes![n]!;
      const name = node.name?.trim() || json.meshes?.[node.mesh!]?.name?.trim() || `Mesh${meshes.length + 1}`;
      const at = reading > 1 ? instances(node.extensions?.EXT_mesh_gpu_instancing?.attributes, (a) => accessor(a, `node ${n}`, MAX_FILE_PLACEMENTS - placements)) : null;
      if (!at) meshOf(node.mesh!, xf, name, { skin: node.skin, weights: node.weights });
      else {
        placements += at.length;
        at.forEach((t, k) => meshOf(node.mesh!, multiply(xf, t), at.length > 1 ? `${name} ${k + 1}` : name, { weights: node.weights }));
      }
    }
  } else (json.meshes ?? []).forEach((m, k) => meshOf(k, IDENTITY, m.name?.trim() || (k ? `${defaultName} ${k + 1}` : defaultName)));
  if (leftOut) warnings.push(`${leftOut} primitive(s) of points or lines were left out`);
  if (degenerate) warnings.push(`${degenerate} triangle(s) with a repeated corner were left out`);
  if (stray) warnings.push(`${stray} index(es) after the last whole triangle were left out`);
  if (hidden) warnings.push(`${hidden} node(s) the file hides were left out, with what is under them`);
  if (unread) warnings.push(`the colours or image places of ${unread} primitive(s) cannot be read: they show their material's plain colour`);
  if (unplaced) warnings.push(`${unplaced} primitive(s) have no place for each corner on their material's images: they show its plain colour`);
  const missing = missingImages(json, mimeOf);
  if (missing.length) warnings.push(`the image(s) ${missing.join(", ")} cannot be shown: their surfaces have their plain colour`);
  const apart = materials.filter((m) => m.apart).map((m) => m.material.name);
  if (apart.length) warnings.push(`images that lie on the mesh in another way than the first image of their material are left out (${apart.slice(0, 5).join(", ")}${apart.length > 5 ? ", …" : ""})`);
  if (materials.some((m) => m.material.colorMap && /webp|avif/.test(mimeOf(m.material.colorMap.image) ?? ""))) warnings.push("its colour images are WebP or AVIF, which only the app shows: a picture made without a browser and a 3MF export have the materials' plain colours");
  if (!meshes.length) throw new MeshReadError("the glTF file has no triangles");
  return { meshes, warnings };
}

/** A mesh's hold on its bones: four or eight joints with their weights per vertex. */
type Bindings = readonly { readonly joints: Float64Array; readonly weights: Float64Array }[];

function bindings(attributes: Record<string, number>, count: number, read: (a: number) => { values: Float64Array; width: number }): Bindings | null {
  const sets = [0, 1].flatMap((k) => {
    const j = attributes[`JOINTS_${k}`], w = attributes[`WEIGHTS_${k}`];
    if (j === undefined || w === undefined) return [];
    const joints = read(j), weights = read(w);
    return joints.width === 4 && weights.width === 4 && joints.values.length === 4 * count && weights.values.length === 4 * count ? [{ joints: joints.values, weights: weights.values }] : [];
  });
  return sets.length ? sets : null;
}

/** Vertex `i` where its bones hold it; null when none does. */
function hung(bound: Bindings, matrices: readonly number[][], i: number, x: number, y: number, z: number): [number, number, number] | null {
  let sum = 0, px = 0, py = 0, pz = 0;
  for (const { joints, weights } of bound)
    for (let k = 4 * i; k < 4 * i + 4; k++) {
      const w = weights[k]!, m = matrices[joints[k]!];
      if (!(w > 0) || !m) continue;
      const q = transformPoint(m, x, y, z);
      sum += w;
      px += w * q[0];
      py += w * q[1];
      pz += w * q[2];
    }
  return sum > 0 ? [px / sum, py / sum, pz / sum] : null;
}

/** The transforms an instanced node places its mesh at (EXT_mesh_gpu_instancing), or null for a node that is not. */
function instances(attributes: Record<string, number> | undefined, read: (a: number) => { values: Float64Array; width: number }): number[][] | null {
  if (!attributes) return null;
  const list = (name: string, width: number) => {
    const at = attributes[name];
    if (at === undefined) return null;
    const a = read(at);
    return a.width === width ? a.values : null;
  };
  const t = list("TRANSLATION", 3), r = list("ROTATION", 4), s = list("SCALE", 3);
  const count = t ? t.length / 3 : r ? r.length / 4 : s ? s.length / 3 : 0;
  if (!count || (r && r.length / 4 !== count) || (s && s.length / 3 !== count)) return null;
  return Array.from({ length: count }, (_, i) => local({ ...(t ? { translation: [...t.subarray(3 * i, 3 * i + 3)] } : {}), ...(r ? { rotation: [...r.subarray(4 * i, 4 * i + 4)] } : {}), ...(s ? { scale: [...s.subarray(3 * i, 3 * i + 3)] } : {}) }));
}

const WRAP: Record<number, TextureWrap> = { 33071: "clamp", 33648: "mirror", 10497: "repeat" };
/** Image types a texture is taken in: PNG and JPEG everywhere, the other two in the app alone (a browser decodes them). */
const SHOWN = new Set(["image/png", "image/jpeg", "image/webp", "image/avif"]);

/** The image a texture shows: its own PNG or JPEG where it names one, else the WebP or AVIF an extension names. */
function sourceOf(json: Gltf, texture: number, mime: (image: number) => string | null): number | null {
  const t = json.textures?.[texture];
  const from = [t?.source, t?.extensions?.EXT_texture_webp?.source, t?.extensions?.EXT_texture_avif?.source];
  return from.find((i): i is number => i !== undefined && SHOWN.has(mime(i) ?? "")) ?? null;
}

/** Images a material's textures name that cannot be shown, by name. */
function missingImages(json: Gltf, mime: (image: number) => string | null): string[] {
  const out = new Set<string>();
  for (const m of Array.isArray(json.materials) ? json.materials : []) {
    const gloss = m?.extensions?.KHR_materials_pbrSpecularGlossiness;
    for (const ref of [m?.pbrMetallicRoughness?.baseColorTexture, gloss?.diffuseTexture, m?.pbrMetallicRoughness?.metallicRoughnessTexture, m?.normalTexture, m?.emissiveTexture, m?.occlusionTexture]) {
      if (!ref || sourceOf(json, ref.index, mime) !== null) continue;
      const t = json.textures?.[ref.index], image = json.images?.[t?.source ?? t?.extensions?.KHR_texture_basisu?.source ?? -1];
      const uri = image?.uri?.startsWith("data:") ? undefined : image?.uri;
      out.add(uri ?? image?.name ?? `of texture ${ref.index}`);
    }
  }
  return [...out].slice(0, 10);
}

function readMaterials(json: Gltf, mime: (image: number) => string | null): ReadMaterial[] {
  if (!Array.isArray(json.materials)) return [];
  return json.materials.map((m, k) => {
    try {
      return readMaterial(json, m, k, mime);
    } catch {
      // A damaged material costs the mesh its look, not its shape.
      return { material: { ...PLAIN_MATERIAL, name: `Material ${k + 1}` }, uv: null, apart: false };
    }
  });
}

function readMaterial(json: Gltf, m: GltfMaterial, k: number, mime: (image: number) => string | null): ReadMaterial {
  const pbr = m.pbrMetallicRoughness ?? {}, gloss = m.extensions?.KHR_materials_pbrSpecularGlossiness;
  const share = (v: unknown, other: number) => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : other);
  const base = gloss?.diffuseFactor ?? pbr.baseColorFactor ?? [];
  const baseRef = gloss ? gloss.diffuseTexture : pbr.baseColorTexture;
  /** The first texture's UV set and transform: a mesh carries one place per corner, so the others must lie as it does. */
  let uv: ReadMaterial["uv"] = null, apart = false;
  const map = (ref: GltfTextureRef | undefined): MeshTexture | null => {
    if (!ref) return null;
    const image = sourceOf(json, ref.index, mime);
    if (image === null) return null;
    const t = ref.extensions?.KHR_texture_transform;
    const own = { set: t?.texCoord ?? ref.texCoord ?? 0, m: uvMatrix(t) };
    if (!uv) uv = own;
    else if (uv.set !== own.set || uv.m.some((v, i) => Math.abs(v - own.m[i]!) > 1e-6)) return (apart = true), null;
    const s = json.samplers?.[json.textures![ref.index]!.sampler ?? -1];
    return { image, wrapS: WRAP[s?.wrapS ?? 10497] ?? "repeat", wrapT: WRAP[s?.wrapT ?? 10497] ?? "repeat" };
  };
  const colorMap = map(baseRef), surfaceMap = gloss ? null : map(pbr.metallicRoughnessTexture), normalMap = map(m.normalTexture), emissiveMap = map(m.emissiveTexture), occlusionMap = map(m.occlusionTexture);
  const strength = m.extensions?.KHR_materials_emissive_strength?.emissiveStrength;
  const glow = (m.emissiveFactor ?? []).map((v) => share(v, 0) * (typeof strength === "number" && Number.isFinite(strength) ? Math.max(0, strength) : 1));
  const glows = glow.length >= 3 && glow.some((v) => v > 0);
  const blend = m.alphaMode === "BLEND", solid = share(base[3], 1), cutoff = share(m.alphaCutoff, 0.5);
  const through = 1 - TRANSMITTED * share(m.extensions?.KHR_materials_transmission?.transmissionFactor, 0);
  const material: MeshMaterial = {
    name: m.name?.trim() || `Material ${k + 1}`,
    color: linearHex(share(base[0], 1), share(base[1], 1), share(base[2], 1)),
    opacity: (blend ? solid : 1) * through,
    metallic: gloss ? 0 : share(pbr.metallicFactor, 1),
    roughness: gloss ? 1 - share(gloss.glossinessFactor, 1) : share(pbr.roughnessFactor, 1),
    ...(glows ? { emissive: linearHex(glow[0]!, glow[1]!, glow[2]!) } : {}),
    ...(m.extensions?.KHR_materials_unlit ? { unlit: true as const } : {}),
    // What is not cut away is opaque, so the material's own alpha moves the cut (past 1: all of it goes).
    ...(m.alphaMode === "MASK" ? { alphaCutoff: cutoff === 0 ? 0 : Math.min(2, (cutoff * through) / solid) } : {}),
    ...(blend ? { blend: true as const } : {}),
    ...(colorMap ? { colorMap } : {}),
    ...(normalMap ? { normalMap: { ...normalMap, scale: typeof m.normalTexture?.scale === "number" ? m.normalTexture.scale : 1 } } : {}),
    ...(surfaceMap ? { surfaceMap } : {}),
    ...(emissiveMap && glows ? { emissiveMap } : {}),
    ...(occlusionMap ? { occlusionMap: { ...occlusionMap, strength: share(m.occlusionTexture?.strength, 1) } } : {}),
  };
  return { material, uv, apart };
}

/** KHR_texture_transform as a 2×3 matrix, column by column: scaled, turned, then moved. */
function uvMatrix(t: { offset?: number[]; rotation?: number; scale?: number[] } | undefined): number[] {
  const [ox, oy] = t?.offset ?? [0, 0], [sx, sy] = t?.scale ?? [1, 1], r = t?.rotation ?? 0;
  const c = Math.cos(r), s = Math.sin(r);
  return [c * (sx ?? 1), -s * (sx ?? 1), s * (sy ?? 1), c * (sy ?? 1), ox ?? 0, oy ?? 0];
}

/** Column-major 4×4, as glTF writes a matrix. */
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

function local(node: { matrix?: number[]; translation?: number[]; rotation?: number[]; scale?: number[] }): number[] {
  if (node.matrix?.length === 16) return node.matrix;
  const [tx, ty, tz] = node.translation ?? [0, 0, 0];
  const [x, y, z, w] = node.rotation ?? [0, 0, 0, 1];
  const [sx, sy, sz] = node.scale ?? [1, 1, 1];
  const r = [
    1 - 2 * (y! * y! + z! * z!), 2 * (x! * y! + z! * w!), 2 * (x! * z! - y! * w!),
    2 * (x! * y! - z! * w!), 1 - 2 * (x! * x! + z! * z!), 2 * (y! * z! + x! * w!),
    2 * (x! * z! + y! * w!), 2 * (y! * z! - x! * w!), 1 - 2 * (x! * x! + y! * y!),
  ];
  return [r[0]! * sx!, r[1]! * sx!, r[2]! * sx!, 0, r[3]! * sy!, r[4]! * sy!, r[5]! * sy!, 0, r[6]! * sz!, r[7]! * sz!, r[8]! * sz!, 0, tx!, ty!, tz!, 1];
}

function multiply(a: number[], b: number[]): number[] {
  const out = new Array<number>(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) out[4 * c + r]! += a[4 * k + r]! * b[4 * c + k]!;
  return out;
}

function transformPoint(m: number[], x: number, y: number, z: number): [number, number, number] {
  return [m[0]! * x + m[4]! * y + m[8]! * z + m[12]!, m[1]! * x + m[5]! * y + m[9]! * z + m[13]!, m[2]! * x + m[6]! * y + m[10]! * z + m[14]!];
}

function determinant(m: number[]): number {
  return m[0]! * (m[5]! * m[10]! - m[9]! * m[6]!) - m[4]! * (m[1]! * m[10]! - m[9]! * m[2]!) + m[8]! * (m[1]! * m[6]! - m[5]! * m[2]!);
}
