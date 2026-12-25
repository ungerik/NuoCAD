// 3MF (upstream crates/io/src/threemf.rs read_3mf, at b01cd9515700, MIT OR Apache-2.0, taken under MIT; see NOTICE
// and ATTRIBUTION.md): the model part the package relationships name (else 3D/3dmodel.model), one mesh per build item,
// its object's mesh and components flattened through their transforms, objects in other model parts (the production
// extension's `p:path`) read too. Only the root model's build items count. A build item's mesh is named after its
// object, else Mesh<k>. The model's `unit` is the unit the file states.
//
// Where NuoCAD differs: the unit is not applied here but reported, and the import scales by it unless the call names
// another (decision 45); slice stacks (the slice extension) are left out and said (upstream #35823); colours and the slicer's object names (Metadata/Slic3r_PE_model.config) are not read.

import { unzipSync } from "fflate";
import { MAX_FILE_PLACEMENTS, MAX_FILE_POINTS, MAX_FILE_TRIANGLES, MeshReadError, type FileMesh, type MeshUnit } from "./types.js";

const UNITS: Record<string, MeshUnit> = { micron: "um", millimeter: "mm", centimeter: "cm", inch: "in", foot: "ft", meter: "m" };
/** The package's parts together may expand to this many bytes (upstream: 1 GB for the model parts). */
const MAX_EXPANDED = 1 << 30;
/** Components nest at most this deep (a cycle is refused before). */
const MAX_DEPTH = 64;

/** A 3MF transform, `m00 m01 m02 m10 m11 m12 m20 m21 m22 m30 m31 m32`: a point (row vector) times the matrix. */
type Transform = readonly number[];
const IDENTITY: Transform = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];

interface ObjectDef {
  readonly name: string;
  readonly vertices: number[];
  readonly triangles: number[];
  readonly components: { part: string | null; id: string; transform: Transform }[];
}

interface Model {
  readonly unit: MeshUnit | undefined;
  readonly objects: Map<string, ObjectDef>;
  readonly build: { part: string | null; id: string; transform: Transform }[];
  /** How many slice stacks the part holds, which are not read: their vertices are 2D points of a layer. */
  readonly sliceStacks: number;
}

export function isZip(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}

export function read3mf(bytes: Uint8Array): { meshes: FileMesh[]; unit: MeshUnit | undefined; warnings: string[] } {
  let files: Record<string, Uint8Array>;
  let expanded = 0;
  try {
    files = unzipSync(bytes, {
      filter: (f) => {
        expanded += f.originalSize;
        if (expanded > MAX_EXPANDED) throw new MeshReadError("3MF parts expand to more than 1 GB");
        return /\.(model|rels)$/i.test(f.name);
      },
    });
  } catch (e) {
    if (e instanceof MeshReadError) throw e;
    throw new MeshReadError(`3MF is not a zip package: ${e instanceof Error ? e.message : String(e)}`);
  }
  const key = (name: string) => name.replace(/^\//, "").toLowerCase();
  const parts = new Map(Object.entries(files).map(([n, b]) => [key(n), b]));
  let root = "3d/3dmodel.model";
  const rels = parts.get("_rels/.rels");
  if (rels) {
    for (const tag of tags(new TextDecoder().decode(rels))) {
      if (tag.name === "Relationship" && tag.attrs.Type?.endsWith("/3dmodel") && tag.attrs.Target) {
        root = key(tag.attrs.Target);
        break;
      }
    }
  }
  const models = new Map<string, Model>();
  const model = (part: string): Model => {
    let m = models.get(part);
    if (!m) {
      const xml = parts.get(part);
      if (!xml) throw new MeshReadError(`3MF: no model part \`${part}\``);
      m = parseModel(new TextDecoder().decode(xml));
      models.set(part, m);
    }
    return m;
  };
  const rootModel = model(root);
  const meshes: FileMesh[] = [];
  const warnings: string[] = [];
  let total = 0, points = 0, placements = 0;
  rootModel.build.forEach((item, k) => {
    const positions: number[] = [];
    const triangles: number[] = [];
    try {
      // The objects being flattened, outermost first: added on the way in and taken out on the way back, so a
      // placement costs no copy of the path (a file may make a million of them).
      const open = new Set<string>();
      const flatten = (part: string, id: string, xf: Transform) => {
        const at = `${part}#${id}`;
        if (open.has(at)) throw new MeshReadError(`object ${id} contains itself`);
        if (open.size > MAX_DEPTH) throw new MeshReadError(`components nest deeper than ${MAX_DEPTH}`);
        if (++placements > MAX_FILE_PLACEMENTS) throw new MeshReadError(`3MF places objects more than ${MAX_FILE_PLACEMENTS} times`);
        const m = model(part);
        const o = m.objects.get(id);
        if (!o) throw new MeshReadError(`no object ${id}${part === root ? "" : ` in ${part}`}`);
        // A part's own unit scales its coordinates to the root's unit.
        const scale = m.unit && rootModel.unit && m.unit !== rootModel.unit ? unitRatio(m.unit, rootModel.unit) : 1;
        const base = positions.length / 3;
        // A placement that mirrors turns each triangle over: its corners go the other way round to keep facing out.
        const mirrored = determinant(xf) < 0;
        points += o.vertices.length / 3;
        if (points > MAX_FILE_POINTS) throw new MeshReadError(`3MF with more than ${MAX_FILE_POINTS} points`);
        for (let i = 0; i + 2 < o.vertices.length; i += 3) {
          const [x, y, z] = apply(xf, o.vertices[i]! * scale, o.vertices[i + 1]! * scale, o.vertices[i + 2]! * scale);
          positions.push(x, y, z);
        }
        for (let t = 0; t + 2 < o.triangles.length; t += 3) {
          const [a, b, c] = [o.triangles[t]!, o.triangles[t + 1]!, o.triangles[t + 2]!];
          if (Math.max(a, b, c) >= o.vertices.length / 3) throw new MeshReadError(`object ${id} has a triangle naming a vertex it does not have`);
          if (mirrored) triangles.push(base + a, base + c, base + b);
          else triangles.push(base + a, base + b, base + c);
        }
        total += o.triangles.length / 3;
        if (total > MAX_FILE_TRIANGLES) throw new MeshReadError(`3MF with more than ${MAX_FILE_TRIANGLES} triangles`);
        // A component's offset is in the unit of the part that places it, scaled to the root's as its vertices are.
        open.add(at);
        for (const c of o.components) flatten(c.part ? key(c.part) : part, c.id, compose(scaleOffset(c.transform, scale), xf));
        open.delete(at);
      };
      flatten(item.part ? key(item.part) : root, item.id, item.transform);
    } catch (e) {
      if (e instanceof MeshReadError && /more than|expand/.test(e.message)) throw e;
      warnings.push(`build item ${k + 1}: ${e instanceof Error ? e.message : String(e)}`);
      return;
    }
    if (!triangles.length) {
      warnings.push(`build item ${k + 1} has no triangles`);
      return;
    }
    // Named after its object, in whichever part holds it (the item's model part was read by the flatten above).
    const name = model(item.part ? key(item.part) : root).objects.get(item.id)?.name.trim() || `Mesh${k + 1}`;
    meshes.push({ name, positions: Float64Array.from(positions), triangles: Uint32Array.from(triangles) });
  });
  // Of the model parts that were read: one that no build item reaches is not.
  let stacks = 0;
  for (const m of models.values()) stacks += m.sliceStacks;
  const note = `${stacks} slice stack(s) of the 3MF slice extension are not read: a body comes from the meshes of the objects`;
  if (!meshes.length) throw new MeshReadError(warnings[0] ? `${warnings[0]}${stacks ? ` (${note})` : ""}` : stacks ? note : "no meshes to build");
  if (stacks) warnings.unshift(note);
  return { meshes, unit: rootModel.unit, warnings };
}

/** `m` with its offset (the last row) scaled by `scale`. */
function scaleOffset(m: Transform, scale: number): Transform {
  return scale === 1 ? m : [...m.slice(0, 9), m[9]! * scale, m[10]! * scale, m[11]! * scale];
}

/** The determinant of the transform's 3×3 part: below 0 when it mirrors. */
function determinant(m: Transform): number {
  return m[0]! * (m[4]! * m[8]! - m[5]! * m[7]!) - m[1]! * (m[3]! * m[8]! - m[5]! * m[6]!) + m[2]! * (m[3]! * m[7]! - m[4]! * m[6]!);
}

function unitRatio(from: MeshUnit, to: MeshUnit): number {
  const mm = { um: 0.001, mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };
  return mm[from] / mm[to];
}

function parseModel(xml: string): Model {
  let unit: MeshUnit | undefined;
  const objects = new Map<string, ObjectDef>();
  const build: Model["build"] = [];
  let current: ObjectDef | null = null;
  let currentId = "";
  let inBuild = false, sliceStacks = 0, inStack = false;
  for (const tag of tags(xml)) {
    if (tag.name === "slicestack") {
      if (!tag.close) sliceStacks++;
      inStack = !tag.close && !tag.selfClosing;
      continue;
    }
    if (inStack) continue;
    switch (tag.name) {
      case "model":
        if (!tag.close) {
          const u = tag.attrs.unit ?? "millimeter";
          unit = UNITS[u];
          if (!unit) throw new MeshReadError(`3MF: unknown unit \`${u}\``);
        }
        break;
      case "object":
        if (tag.close) {
          if (current) objects.set(currentId, current);
          current = null;
        } else {
          currentId = tag.attrs.id ?? "";
          current = { name: tag.attrs.name ?? "", vertices: [], triangles: [], components: [] };
          if (tag.selfClosing) {
            objects.set(currentId, current);
            current = null;
          }
        }
        break;
      case "vertex":
        if (current && !tag.close) {
          const v = [tag.attrs.x, tag.attrs.y, tag.attrs.z].map(Number);
          if (!v.every((x) => Number.isFinite(x))) throw new MeshReadError("3MF: a vertex has a coordinate that is not a number");
          current.vertices.push(v[0]!, v[1]!, v[2]!);
        }
        break;
      case "triangle":
        if (current && !tag.close) {
          const t = [tag.attrs.v1, tag.attrs.v2, tag.attrs.v3].map(Number);
          if (!t.every((x) => Number.isInteger(x) && x >= 0)) throw new MeshReadError("3MF: a triangle has a vertex index that is not a whole number");
          current.triangles.push(t[0]!, t[1]!, t[2]!);
        }
        break;
      case "component":
        if (current && !tag.close) current.components.push({ part: tag.attrs.path ?? null, id: tag.attrs.objectid ?? "", transform: transform(tag.attrs.transform) });
        break;
      case "build":
        inBuild = !tag.close && !tag.selfClosing;
        break;
      case "item":
        if (inBuild && !tag.close) build.push({ part: tag.attrs.path ?? null, id: tag.attrs.objectid ?? "", transform: transform(tag.attrs.transform) });
        break;
    }
  }
  return { unit, objects, build, sliceStacks };
}

function transform(text: string | undefined): Transform {
  if (!text) return IDENTITY;
  const m = text.trim().split(/\s+/).map(Number);
  if (m.length !== 12 || !m.every((x) => Number.isFinite(x))) throw new MeshReadError(`3MF: the transform \`${text}\` is not 12 numbers`);
  return m;
}

function apply(m: Transform, x: number, y: number, z: number): [number, number, number] {
  return [
    x * m[0]! + y * m[3]! + z * m[6]! + m[9]!,
    x * m[1]! + y * m[4]! + z * m[7]! + m[10]!,
    x * m[2]! + y * m[5]! + z * m[8]! + m[11]!,
  ];
}

/** `inner` then `outer`: a point is moved by the component's transform, then by its parent's. */
function compose(inner: Transform, outer: Transform): Transform {
  const r: number[] = [];
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) r.push(inner[3 * i]! * outer[j]! + inner[3 * i + 1]! * outer[3 + j]! + inner[3 * i + 2]! * outer[6 + j]!);
  const t = apply(outer, inner[9]!, inner[10]!, inner[11]!);
  return [...r, ...t];
}

interface Tag {
  /** The element's local name (any namespace prefix dropped). */
  readonly name: string;
  readonly attrs: Readonly<Record<string, string>>;
  readonly close: boolean;
  readonly selfClosing: boolean;
}

/** The XML's element tags in order, with their attributes by local name (entities decoded); comments, processing
 *  instructions, declarations and CDATA are passed over. Enough for a 3MF model and its relationships. One pass over
 *  the text: a comment, declaration, quote or tag left open ends the read with a MeshReadError rather than being
 *  searched for again from every later `<`, which a crafted file could make take hours. */
function* tags(xml: string): Generator<Tag> {
  let at = 0;
  for (let lt = xml.indexOf("<"); lt >= 0; lt = xml.indexOf("<", at)) {
    if (xml.startsWith("<!--", lt)) at = after(xml, "-->", lt + 4, "a comment");
    else if (xml.startsWith("<![CDATA[", lt)) at = after(xml, "]]>", lt + 9, "a CDATA section");
    else if (xml[lt + 1] === "?" || xml[lt + 1] === "!") at = after(xml, ">", lt + 2, "a declaration");
    else {
      const tag = readTag(xml, lt);
      at = tag.end;
      yield tag.tag;
    }
  }
}

/** Where the text after the next `end` from `from` starts. */
function after(xml: string, end: string, from: number, what: string): number {
  const i = xml.indexOf(end, from);
  if (i < 0) throw new MeshReadError(`3MF: ${what} is not closed`);
  return i + end.length;
}

const TAG_NAME = /[A-Za-z_][\w.:-]*/y;
const SPACE = /\s/;

/** The element tag that opens at `lt`, and where the text after it starts. */
function readTag(xml: string, lt: number): { tag: Tag; end: number } {
  const bad = (): MeshReadError => new MeshReadError(`3MF: the XML tag at character ${lt} is malformed`);
  let i = lt + 1;
  const close = xml[i] === "/";
  if (close) i++;
  TAG_NAME.lastIndex = i;
  const name = TAG_NAME.exec(xml)?.[0];
  if (!name) throw bad();
  i += name.length;
  const attrs: Record<string, string> = {};
  for (;;) {
    const spaced = i;
    while (i < xml.length && SPACE.test(xml[i]!)) i++;
    if (xml[i] === ">") return { tag: { name: localName(name), attrs, close, selfClosing: false }, end: i + 1 };
    if (xml[i] === "/" && xml[i + 1] === ">") return { tag: { name: localName(name), attrs, close, selfClosing: true }, end: i + 2 };
    if (i === spaced || i >= xml.length) throw bad();
    const from = i;
    while (i < xml.length && xml[i] !== "=" && xml[i] !== ">" && xml[i] !== "/" && !SPACE.test(xml[i]!)) i++;
    const attr = xml.slice(from, i);
    while (i < xml.length && SPACE.test(xml[i]!)) i++;
    if (xml[i] !== "=") throw bad();
    i++;
    while (i < xml.length && SPACE.test(xml[i]!)) i++;
    const quote = xml[i];
    if (quote !== '"' && quote !== "'") throw bad();
    const shut = xml.indexOf(quote, i + 1);
    if (shut < 0) throw bad();
    attrs[localName(attr)] = entities(xml.slice(i + 1, shut));
    i = shut + 1;
  }
}

function localName(name: string): string {
  const i = name.indexOf(":");
  return i < 0 ? name : name.slice(i + 1);
}

function entities(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_, e: string) => {
    if (e[0] === "#") {
      const cp = e[1] === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return cp <= 0x10ffff ? String.fromCodePoint(cp) : "\ufffd";
    }
    return { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" }[e as "amp"]!;
  });
}
