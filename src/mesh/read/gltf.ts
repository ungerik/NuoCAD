// glTF 2.0, as a .glb or as a .gltf whose buffers are embedded (data: URIs). Upstream (crates/io/src/gltf_in.rs, at
// b01cd9515700, MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md) reads its metres as millimetres and
// its Y up, and keeps the node tree as nested components; NuoCAD brings it in flat (decision 43): one mesh per node
// that places a mesh, with the node's transform and its parents' applied, the node named after itself, else its mesh,
// else Mesh<k>. Triangles, strips and fans are read; points and lines, triangles that repeat a corner and
// indices after the last whole triangle are left out with a warning (upstream #34883).
//
// Not read: a buffer in another file (an asset is one file), sparse accessors, the compression extensions (Draco,
// meshopt), materials and normals.

import { MAX_FILE_PLACEMENTS, MAX_FILE_POINTS, MAX_FILE_TRIANGLES, MeshReadError, type FileMesh } from "./types.js";

export function isGlb(bytes: Uint8Array): boolean {
  return bytes.length >= 12 && bytes[0] === 0x67 && bytes[1] === 0x6c && bytes[2] === 0x54 && bytes[3] === 0x46;
}

/** A JSON object with an `asset` naming glTF 2: what a .gltf file is. The whole text is searched: JSON may put its
 *  members in any order, an embedded buffer before the asset. */
export function isGltfJson(bytes: Uint8Array): boolean {
  const head = new TextDecoder().decode(bytes.subarray(0, Math.min(bytes.length, 4096))).trimStart();
  return head.startsWith("{") && /"asset"\s*:/.test(new TextDecoder().decode(bytes));
}

interface Gltf {
  asset?: { version?: string };
  scene?: number;
  scenes?: { nodes?: number[] }[];
  nodes?: { name?: string; mesh?: number; children?: number[]; matrix?: number[]; translation?: number[]; rotation?: number[]; scale?: number[] }[];
  meshes?: { name?: string; primitives?: { attributes?: Record<string, number>; indices?: number; mode?: number; extensions?: object }[] }[];
  accessors?: { bufferView?: number; byteOffset?: number; componentType: number; count: number; type: string; sparse?: unknown; normalized?: boolean }[];
  bufferViews?: { buffer: number; byteOffset?: number; byteLength: number; byteStride?: number }[];
  buffers?: { uri?: string; byteLength: number }[];
  extensionsRequired?: string[];
}

const COMPONENTS: Record<number, { size: number; read: (v: DataView, at: number) => number }> = {
  5120: { size: 1, read: (v, at) => v.getInt8(at) },
  5121: { size: 1, read: (v, at) => v.getUint8(at) },
  5122: { size: 2, read: (v, at) => v.getInt16(at, true) },
  5123: { size: 2, read: (v, at) => v.getUint16(at, true) },
  5125: { size: 4, read: (v, at) => v.getUint32(at, true) },
  5126: { size: 4, read: (v, at) => v.getFloat32(at, true) },
};
const WIDTH: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
/** An index list holds at most three per triangle. */
const MAX_INDICES = 3 * MAX_FILE_TRIANGLES;

export function readGltf(bytes: Uint8Array, defaultName: string): { meshes: FileMesh[]; warnings: string[] } {
  let json: Gltf;
  const buffers: (Uint8Array | null)[] = [];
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
    throw new MeshReadError(`not a glTF file: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (typeof json.asset?.version !== "string" || !json.asset.version.startsWith("2")) throw new MeshReadError(`glTF version ${json.asset?.version ?? "(none)"} is not 2.0`);
  const required = (json.extensionsRequired ?? []).filter((x) => x !== "KHR_materials_unlit" && x !== "KHR_texture_transform");
  if (required.length) throw new MeshReadError(`the glTF file needs ${required.join(", ")}, which NuoCAD does not read (compressed meshes: export it again without compression)`);
  for (const [k, b] of (json.buffers ?? []).entries()) {
    if (b.uri === undefined) buffers[k] = k === 0 ? bin : null;
    else if (b.uri.startsWith("data:")) {
      const comma = b.uri.indexOf(",");
      if (comma < 0 || !/;base64$/.test(b.uri.slice(0, comma))) throw new MeshReadError(`buffer ${k}: only base64 data URIs are read`);
      buffers[k] = Uint8Array.from(atob(b.uri.slice(comma + 1)), (c) => c.charCodeAt(0));
    } else throw new MeshReadError(`the glTF file keeps buffer ${k} in another file (${b.uri}): insert it as a .glb, or with its buffers embedded`);
  }
  /** Accessor `index`'s values, refused when it holds more than `most` elements (checked before anything is allocated),
   *  and for an index list (`indices`) unless it is whole numbers, one per element. */
  const accessor = (index: number, what: string, most: number, indices = false): { values: Float64Array; width: number } => {
    const a = json.accessors?.[index];
    if (!a) throw new MeshReadError(`${what}: no accessor ${index}`);
    if (a.sparse) throw new MeshReadError(`${what}: sparse accessors are not read`);
    const c = COMPONENTS[a.componentType], width = WIDTH[a.type];
    if (!c || !width) throw new MeshReadError(`${what}: accessor ${index} has a type NuoCAD does not read`);
    if (!Number.isSafeInteger(a.count) || a.count < 0) throw new MeshReadError(`${what}: accessor ${index} has the count ${a.count}`);
    if (a.count > most) throw new MeshReadError(`glTF with more than ${most === MAX_INDICES ? MAX_FILE_TRIANGLES + " triangles" : MAX_FILE_POINTS + " points"}`);
    if (indices && (width !== 1 || (a.componentType !== 5121 && a.componentType !== 5123 && a.componentType !== 5125))) throw new MeshReadError(`${what}: the index accessor ${index} is not a list of whole numbers`);
    // An accessor without a buffer view is all zeros (only sparse accessors, which are not read, fill it): no mesh.
    if (a.bufferView === undefined) throw new MeshReadError(`${what}: accessor ${index} has no buffer view`);
    const bv = json.bufferViews?.[a.bufferView];
    const buf = bv ? buffers[bv.buffer] : null;
    if (!bv || !buf) throw new MeshReadError(`${what}: buffer view ${a.bufferView} has no data`);
    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    const stride = bv.byteStride ?? c.size * width;
    const base = (bv.byteOffset ?? 0) + (a.byteOffset ?? 0);
    if (a.count && base + stride * (a.count - 1) + c.size * width > Math.min(buf.byteLength, (bv.byteOffset ?? 0) + bv.byteLength)) throw new MeshReadError(`${what}: accessor ${index} reaches past its buffer`);
    const values = new Float64Array(a.count * width);
    for (let i = 0; i < a.count; i++) for (let k = 0; k < width; k++) values[i * width + k] = c.read(view, base + i * stride + k * c.size);
    return { values, width };
  };
  const meshes: FileMesh[] = [];
  const warnings: string[] = [];
  let total = 0, points = 0, placements = 0, leftOut = 0, degenerate = 0, stray = 0;
  const meshOf = (m: number, xf: number[], name: string) => {
    const mesh = json.meshes?.[m];
    if (!mesh) throw new MeshReadError(`no mesh ${m}`);
    const positions: number[] = [];
    const triangles: number[] = [];
    // Whether the file gives the mesh a triangle, usable or not: one that has only unusable ones keeps its place among
    // the file's meshes, which an import's steps name by number, and the import says that nothing of it is left.
    let given = false;
    for (const p of mesh.primitives ?? []) {
      const mode = p.mode ?? 4;
      if (mode < 4 || mode > 6) {
        leftOut++;
        continue;
      }
      const at = p.attributes?.POSITION;
      if (at === undefined) continue;
      // Points are counted per use: each primitive, and each node placing the mesh, copies all of its POSITION accessor.
      const pos = accessor(at, `mesh ${m}`, MAX_FILE_POINTS - points);
      if (pos.width !== 3) throw new MeshReadError(`mesh ${m}: POSITION is not VEC3`);
      points += pos.values.length / 3;
      const base = positions.length / 3, before = triangles.length;
      for (let i = 0; i < pos.values.length; i += 3) positions.push(...transformPoint(xf, pos.values[i]!, pos.values[i + 1]!, pos.values[i + 2]!));
      const count = pos.values.length / 3;
      const idx = p.indices !== undefined ? Array.from(accessor(p.indices, `mesh ${m}`, MAX_INDICES, true).values) : Array.from({ length: count }, (_, i) => i);
      if (idx.some((i) => !(i >= 0 && i < count))) throw new MeshReadError(`mesh ${m}: an index names a vertex the primitive does not have`);
      let whole = 0;
      const add = (a: number, b: number, c: number) => {
        whole++;
        if (a !== b && b !== c && c !== a) triangles.push(base + a, base + b, base + c);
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
    if (determinant(xf) < 0) for (let i = 0; i + 2 < triangles.length; i += 3) [triangles[i + 1], triangles[i + 2]] = [triangles[i + 2]!, triangles[i + 1]!];
    if (given) meshes.push({ name, positions: Float64Array.from(positions), triangles: Uint32Array.from(triangles) });
  };
  const visit = (n: number, parent: number[], depth: number) => {
    const node = json.nodes?.[n];
    if (!node) throw new MeshReadError(`no node ${n}`);
    if (depth > 64) throw new MeshReadError("nodes nest deeper than 64 (or contain themselves)");
    if (++placements > MAX_FILE_PLACEMENTS) throw new MeshReadError(`glTF places nodes more than ${MAX_FILE_PLACEMENTS} times`);
    const xf = multiply(parent, local(node));
    if (node.mesh !== undefined) meshOf(node.mesh, xf, node.name?.trim() || json.meshes?.[node.mesh]?.name?.trim() || `Mesh${meshes.length + 1}`);
    for (const c of node.children ?? []) visit(c, xf, depth + 1);
  };
  const scene = json.scenes?.[json.scene ?? 0];
  if (scene) for (const n of scene.nodes ?? []) visit(n, IDENTITY, 0);
  else (json.meshes ?? []).forEach((m, k) => meshOf(k, IDENTITY, m.name?.trim() || (k ? `${defaultName} ${k + 1}` : defaultName)));
  if (leftOut) warnings.push(`${leftOut} primitive(s) of points or lines were left out`);
  if (degenerate) warnings.push(`${degenerate} triangle(s) with a repeated corner were left out`);
  if (stray) warnings.push(`${stray} index(es) after the last whole triangle were left out`);
  if (!meshes.length) throw new MeshReadError("the glTF file has no triangles");
  return { meshes, warnings };
}

/** Column-major 4×4, as glTF writes a matrix. */
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

function local(node: NonNullable<Gltf["nodes"]>[number]): number[] {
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
