// Ported from solidcraft crates/io/src/blend/mesh.rs and mesh/shapes.rs at 0b976da3bc24 (solidcraft is MIT OR Apache-2.0,
// taken under MIT; see NOTICE and ATTRIBUTION.md): where a mesh's points, corners, faces and creases lie in each version.
// Upstream reads control cages of quads alone; faces of any number of corners, the images' places, colours, materials
// per face and the files before 2.63 are NuoCAD's.

import { BlendError, textAt, type View } from "./file.js";

/** A mesh of polygons, as modifiers work on it. */
export interface Poly {
  /** x, y, z per vertex, in the object's own units. */
  points: Float64Array;
  /** Where each face's corners start; one more than there are faces. */
  starts: Int32Array;
  /** The vertex at each corner. */
  corners: Int32Array;
  /** The material slot of each face. */
  slots: Int32Array;
  /** u, v per corner, v upwards from the image's bottom as Blender has it. */
  uvs: Float32Array | null;
  /** Red, green and blue in sRGB per corner. */
  colors: Uint8Array | null;
  /** How sharp a subdivision keeps an edge (edgeKey) or a vertex: 0 smooth, 10 fully sharp. */
  creases: Map<number, number>;
  corner: Map<number, number>;
}

export const faceCount = (m: Poly): number => m.starts.length - 1;

/** An edge by its two vertices, whichever comes first. */
export const edgeKey = (a: number, b: number): number => (a < b ? a * 0x4000000 + b : b * 0x4000000 + a);
export const edgeEnds = (key: number): [number, number] => [Math.floor(key / 0x4000000), key % 0x4000000];

/** More than this many points or corners is no mesh a design could hold (NuoCAD reads 5 million triangles). */
const MAX_COUNT = 40_000_000;

/** A named list of values with one per vertex, edge, face or corner. */
interface Layer {
  readonly name: string;
  readonly kind: "float2" | "float3" | "float" | "int" | "int2" | "byteColor" | "floatColor" | "other";
  readonly domain: "point" | "edge" | "face" | "corner";
  readonly bytes: Uint8Array;
  readonly single: boolean;
}

/** `wants` names the layer of image places and of colours each material slot reads (null: the mesh's active one). */
export interface LayerWish {
  readonly uv: (slot: number) => string | null;
  /** Undefined: the material reads no vertex colours. */
  readonly color: (slot: number) => string | null | undefined;
}

const KINDS: Record<number, Layer["kind"]> = { 3: "int", 4: "int2", 5: "float", 6: "float2", 7: "float3", 9: "byteColor", 10: "floatColor" };
const DOMAINS = ["point", "edge", "face", "corner"] as const;
/** CustomData's own numbers of the same kinds. */
const LEGACY_KINDS: Record<number, Layer["kind"]> = { 10: "float", 11: "int", 30: "float", 17: "byteColor", 47: "floatColor", 48: "float3", 49: "float2", 52: "int2" };

function layersOf(mesh: View): { layers: Layer[]; legacy: { type: number; name: string; view: View; domain: Layer["domain"]; active: boolean }[] } {
  const layers: Layer[] = [], legacy: ReturnType<typeof layersOf>["legacy"] = [];
  if (mesh.has("attribute_storage")) {
    const storage = mesh.in("attribute_storage");
    for (const a of storage.array("dna_attributes", storage.num("dna_attributes_num"), "Attribute")) {
      const nameBytes = a.raw("name");
      const single = a.num("storage_type") === 1;
      const data = a.array("data", 1, single ? "AttributeSingle" : "AttributeArray")[0];
      const bytes = data?.raw("data");
      if (!nameBytes || !bytes) continue;
      layers.push({ name: textAt(nameBytes, 0, nameBytes.length), kind: KINDS[a.num("data_type")] ?? "other", domain: DOMAINS[a.num("domain")] ?? "point", bytes, single: single || data!.num("is_single", 0) !== 0 });
    }
  }
  for (const [field, domain] of [["vdata", "point"], ["edata", "edge"], ["pdata", "face"], ["ldata", "corner"], ["fdata", "face"]] as const) {
    if (!mesh.has(field)) continue;
    const data = mesh.in(field);
    for (const l of data.array("layers", data.num("totlayer"), "CustomDataLayer")) {
      const type = l.num("type"), name = l.text("name");
      legacy.push({ type, name, view: l, domain, active: l.num("active_rnd", 0) === legacy.filter((x) => x.domain === domain && x.type === type).length });
      const kind = LEGACY_KINDS[type], bytes = kind && l.raw("data");
      if (kind && bytes && field !== "fdata" && !layers.some((x) => x.name === name && x.domain === domain)) layers.push({ name, kind, domain, bytes, single: false });
    }
  }
  return { layers, legacy };
}

export function readMesh(mesh: View, object: View, wish: LayerWish, warn: (what: string) => void): Poly {
  const { file } = mesh, le = file.little;
  const count = (name: string) => {
    const n = mesh.num(name, 0);
    if (!(n >= 0 && n <= MAX_COUNT)) throw new BlendError(`its ${name} is damaged`);
    return n;
  };
  const { layers, legacy } = layersOf(mesh);
  const vertices = count("totvert");
  const points = new Float64Array(3 * vertices);
  const layer = (name: string, domain: Layer["domain"]) => layers.find((l) => l.name === name && l.domain === domain);
  const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);
  const need = (l: Layer, n: number, width: number) => {
    if (l.bytes.length < (l.single ? 1 : n) * width) throw new BlendError(`its ${l.name || "data"} is cut short`);
    return view(l.bytes);
  };
  /** The structures of a field that once pointed at them, or of the layer that holds them. */
  const old = (field: string, type: string, layerType: number, n: number): View[] => {
    if (!n || !file.struct(type)) return [];
    const own = mesh.has(field) ? mesh.array(field, n, type) : [];
    return own.length ? own : (legacy.find((l) => l.type === layerType)?.view.array("data", n, type) ?? []);
  };

  const position = layer("position", "point");
  if (position) {
    const v = need(position, vertices, 12);
    for (let i = 0; i < 3 * vertices; i++) points[i] = v.getFloat32(position.single ? 4 * (i % 3) : 4 * i, le);
  } else {
    const all = old("mvert", "MVert", 0, vertices);
    if (all.length < vertices) throw new BlendError("its points are missing");
    all.forEach((p, i) => points.set(p.nums("co", 3), 3 * i));
  }
  applyShapeKeys(mesh, object, points, warn);
  if (!points.every(Number.isFinite)) throw new BlendError("it has points that are no numbers");

  const faces = count("totpoly"), loops = count("totloop");
  const m: Poly = { points, starts: new Int32Array(1), corners: new Int32Array(0), slots: new Int32Array(0), uvs: null, colors: null, creases: new Map(), corner: new Map() };
  if (!faces) return legacyFaces(mesh, m, count("totface"), legacy, wish);

  const starts = new Int32Array(faces + 1), corners = new Int32Array(loops), slots = new Int32Array(faces);
  const cornerVertex = layer(".corner_vert", "corner");
  if (cornerVertex) {
    const v = need(cornerVertex, loops, 4);
    for (let i = 0; i < loops; i++) corners[i] = v.getInt32(cornerVertex.single ? 0 : 4 * i, le);
  } else {
    const all = old("mloop", "MLoop", 26, loops);
    if (all.length < loops) throw new BlendError("its corners are missing");
    all.forEach((l, i) => void (corners[i] = l.num("v")));
  }
  const offsets = mesh.raw("poly_offset_indices");
  if (offsets) {
    if (offsets.length < 4 * (faces + 1)) throw new BlendError("its faces are cut short");
    const v = view(offsets);
    for (let i = 0; i <= faces; i++) starts[i] = v.getInt32(4 * i, le);
  } else {
    const all = old("mpoly", "MPoly", 25, faces);
    if (all.length < faces) throw new BlendError("its faces are missing");
    let at = 0;
    const inOrder = all.every((p) => p.num("loopstart") === at && ((at += p.num("totloop")), true));
    if (!inOrder) throw new BlendError("its faces are out of order");
    all.forEach((p, i) => {
      starts[i] = p.num("loopstart");
      slots[i] = p.num("mat_nr", 0);
    });
    starts[faces] = at;
  }
  const material = layer("material_index", "face");
  if (material) {
    const v = need(material, faces, 4);
    for (let i = 0; i < faces; i++) slots[i] = v.getInt32(material.single ? 0 : 4 * i, le);
  }
  for (let i = 0; i < faces; i++) if (starts[i + 1]! < starts[i]!) throw new BlendError("its faces are damaged");
  if (starts[0] !== 0 || starts[faces]! > loops || corners.some((c) => c < 0 || c >= vertices)) throw new BlendError("its faces name points it does not have");

  // The layer each face's material reads: the one it names, else the mesh's active one, else the first.
  const uvLayers: { name: string; read: (corner: number) => [number, number] }[] = [];
  for (const l of layers) {
    if (l.kind !== "float2" || l.domain !== "corner" || l.name.startsWith(".")) continue;
    const v = need(l, loops, 8);
    uvLayers.push({ name: l.name, read: (i) => [v.getFloat32(l.single ? 0 : 8 * i, le), v.getFloat32(l.single ? 4 : 8 * i + 4, le)] });
  }
  for (const l of legacy) {
    if (l.type !== 16 || uvLayers.some((u) => u.name === l.name)) continue;
    const all = l.view.array("data", loops, "MLoopUV");
    if (all.length) uvLayers.push({ name: l.name, read: (i) => all[i]!.nums("uv", 2) as [number, number] });
  }
  const activeUv = attributeName(mesh, "default_uv_map_attribute") ?? legacy.find((l) => (l.type === 49 || l.type === 16) && l.active)?.name;
  const pick = <T extends { name: string }>(from: readonly T[], name: string | null, active: string | undefined): T | undefined => from.find((l) => l.name === name) ?? from.find((l) => l.name === active) ?? from[0];
  if (uvLayers.length) {
    const uvs = new Float32Array(2 * loops);
    const bySlot = new Map<number, (typeof uvLayers)[number]>();
    for (let f = 0; f < faces; f++) {
      let l = bySlot.get(slots[f]!);
      if (!l) bySlot.set(slots[f]!, (l = pick(uvLayers, wish.uv(slots[f]!), activeUv)!));
      for (let c = starts[f]!; c < starts[f + 1]!; c++) uvs.set(l.read(c), 2 * c);
    }
    m.uvs = uvs;
  }
  const colorLayers = layers.filter((l) => l.kind === "byteColor" || l.kind === "floatColor");
  const activeColor = attributeName(mesh, "default_color_attribute") ?? attributeName(mesh, "active_color_attribute");
  const asked = [...new Set(slots)].filter((s) => wish.color(s) !== undefined);
  if (colorLayers.length && asked.length) {
    const colors = new Uint8Array(3 * loops).fill(255);
    for (let f = 0; f < faces; f++) {
      const name = wish.color(slots[f]!);
      const l = name === undefined ? undefined : pick(colorLayers, name, activeColor);
      if (!l || (l.domain !== "corner" && l.domain !== "point")) continue;
      const width = l.kind === "byteColor" ? 4 : 16;
      const v = need(l, l.domain === "point" ? vertices : loops, width);
      for (let c = starts[f]!; c < starts[f + 1]!; c++) {
        const at = l.single ? 0 : width * (l.domain === "point" ? corners[c]! : c);
        for (let k = 0; k < 3; k++) colors[3 * c + k] = width === 4 ? v.getUint8(at + k) : srgb(v.getFloat32(at + 4 * k, le));
      }
    }
    m.colors = colors;
  }

  readCreases(mesh, m, count("totedge"), vertices, { layer, need, old });
  return { ...m, starts, corners, slots };
}

function attributeName(mesh: View, field: string): string | undefined {
  const b = mesh.has(field) ? mesh.raw(field) : null;
  return b ? textAt(b, 0, b.length) : undefined;
}

const srgb = (linear: number): number => {
  const v = Math.max(0, Math.min(1, linear));
  return Math.round(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055));
};

/** Blender's crease of 0 to 1 as OpenSubdiv's sharpness, which it is the square root of. */
const sharpness = (crease: number): number => (crease > 0 ? 10 * Math.min(1, crease) ** 2 : 0);

function readCreases(
  mesh: View,
  m: Poly,
  edges: number,
  vertices: number,
  at: { layer: (name: string, domain: Layer["domain"]) => Layer | undefined; need: (l: Layer, n: number, width: number) => DataView; old: (field: string, type: string, layerType: number, n: number) => View[] },
): void {
  const le = mesh.file.little;
  const crease = at.layer("crease_edge", "edge") ?? at.layer("", "edge");
  const ends = at.layer(".edge_verts", "edge");
  const medge = !ends || !crease ? at.old("medge", "MEdge", 3, edges) : [];
  const set = (a: number, b: number, value: number) => void (value > 0 && m.creases.set(edgeKey(a, b), sharpness(value)));
  if (crease?.kind === "float") {
    const c = at.need(crease, edges, 4), e = ends && at.need(ends, edges, 8);
    for (let i = 0; i < edges; i++) {
      const value = c.getFloat32(crease.single ? 0 : 4 * i, le);
      if (e) set(e.getInt32(8 * i, le), e.getInt32(8 * i + 4, le), value);
      else if (medge[i]) set(medge[i]!.num("v1"), medge[i]!.num("v2"), value);
    }
  } else for (const e of medge) if (e.has("crease")) set(e.num("v1"), e.num("v2"), (e.num("crease") & 0xff) / 255);
  const corner = at.layer("crease_vert", "point");
  if (corner?.kind === "float") {
    const c = at.need(corner, vertices, 4);
    for (let i = 0; i < vertices; i++) {
      const s = sharpness(c.getFloat32(corner.single ? 0 : 4 * i, le));
      if (s) m.corner.set(i, s);
    }
  }
}

/** Before 2.63 a mesh had triangles and quads: four corners in one record, the fourth 0 for a triangle. */
function legacyFaces(mesh: View, m: Poly, faces: number, legacy: ReturnType<typeof layersOf>["legacy"], wish: LayerWish): Poly {
  if (!faces) return m;
  const all = mesh.array("mface", faces, "MFace");
  if (all.length < faces) throw new BlendError("its faces are missing");
  const layers = legacy.filter((l) => l.type === 5 && l.domain === "face");
  const starts = new Int32Array(faces + 1), slots = new Int32Array(faces), corners: number[] = [], uvs: number[] = [];
  const byName = new Map(layers.map((l) => [l.name, l.view.array("data", faces, "MTFace")]));
  const fallback = layers.find((l) => l.active)?.name ?? layers[0]?.name;
  const plain = !layers.length && mesh.has("mtface") ? mesh.array("mtface", faces, "MTFace") : [];
  const vertices = m.points.length / 3;
  all.forEach((f, i) => {
    slots[i] = f.num("mat_nr", 0);
    const v = [f.num("v1"), f.num("v2"), f.num("v3"), f.num("v4")];
    if (!v[3]) v.pop();
    if (v.some((x) => x < 0 || x >= vertices)) throw new BlendError("its faces name points it does not have");
    corners.push(...v);
    starts[i + 1] = corners.length;
    const named = wish.uv(slots[i]!);
    const face = ((named !== null ? byName.get(named) : undefined) ?? byName.get(fallback ?? "") ?? plain)[i];
    for (let k = 0; k < v.length; k++) uvs.push(face ? face.num("uv", undefined, 2 * k) : 0, face ? face.num("uv", undefined, 2 * k + 1) : 0);
  });
  if (mesh.has("medge")) for (const e of mesh.array("medge", mesh.num("totedge", 0), "MEdge")) if (e.num("crease", 0)) m.creases.set(edgeKey(e.num("v1"), e.num("v2")), sharpness((e.num("crease") & 0xff) / 255));
  return { ...m, starts, slots, corners: Int32Array.from(corners), uvs: layers.length || plain.length ? Float32Array.from(uvs) : null };
}

/** The mesh in the shape its shape keys give it now: the basis, and each key's difference from the one it builds on. */
function applyShapeKeys(mesh: View, object: View, points: Float64Array, warn: (what: string) => void): void {
  const key = mesh.ref("key");
  if (!key) return;
  const blocks = key.list("block");
  const values = blocks.map((b): Float32Array | null => {
    const raw = b.raw("data");
    if (!raw || raw.length < 4 * points.length || b.num("totelem") * 3 !== points.length) return null;
    const v = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    return Float32Array.from({ length: points.length }, (_, i) => v.getFloat32(4 * i, mesh.file.little));
  });
  const reference = key.ref("refkey");
  const basis = Math.max(0, blocks.findIndex((b) => b.at === reference?.at));
  if (!values[basis]) return;
  // 0: the keys follow one another in time, which only Blender itself works out.
  if (key.num("type") === 0) return warn("its shape keys follow a time line, which NuoCAD does not read: it comes in its basis shape");
  const only = object.num("shapeflag", 0) & 1 ? object.num("shapenr", 1) - 1 : -1;
  points.set(values[only] ?? values[basis]!);
  if (only >= 0) return;
  let masked = false;
  blocks.forEach((b, k) => {
    const weight = b.num("curval"), own = values[k], from = values[b.num("relative", 0)] ?? values[basis]!;
    if (k === basis || !own || !weight || b.num("flag") & 1) return;
    if (b.text("vgroup")) return void (masked = true);
    for (let i = 0; i < points.length; i++) points[i] = points[i]! + weight * (own[i]! - from[i]!);
  });
  if (masked) warn("a shape key that a vertex group limits is left out");
}
