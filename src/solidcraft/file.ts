// Reading a solidcraft design file (docs/plans/2026-12-28-solidcraft-files.md): a `.sc` (or the older `.solidcraft`),
// which is a zip holding `document.json` and the STEP and mesh files it uses as `blobs/<sha256>.<ext>`, or the same
// document as plain JSON. Written from upstream's docs/design-container.md at 0b976da3; no code of it is copied. What the
// document says becomes NuoCAD steps in ./convert.ts.
//
// The file comes from outside: the zip is read under the bounds and checks of a NuoCAD project (src/project/container.ts),
// a blob must have the SHA-256 it is named by, and every field is checked where it is used.

import { isDesignFile, isZip, openZip, PROJECT_BOUNDS } from "../project/container.js";
import { sha256Bytes } from "../util/sha256.js";

/** The file extensions of a solidcraft design, without the dot. */
export const SOLIDCRAFT_EXTENSIONS = ["sc", "solidcraft"] as const;

/** The newest document format the converter was written for (upstream at 0b976da3). A newer file is still read: what it
 *  holds that this version does not know is listed as left out. */
export const SOLIDCRAFT_FORMAT = 102;

export type Json = Readonly<Record<string, unknown>>;

export const isObject = (v: unknown): v is Json => v !== null && typeof v === "object" && !Array.isArray(v);
export const objects = (v: unknown): Json[] => (Array.isArray(v) ? v.filter(isObject) : []);
export const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
export const text = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : undefined);

/** Upstream's record of the shapes it computed, as far as the converter uses it: each sketch's plane as it was placed, and
 *  the bodies the design ended with. Only when it was computed from the document it lies beside. */
export interface SolidcraftCache {
  readonly planes: ReadonlyMap<number, { readonly origin: Vec; readonly x_dir: Vec; readonly y_dir: Vec }>;
  readonly bodies: readonly string[] | null;
}
type Vec = readonly [number, number, number];

export interface SolidcraftFile {
  readonly document: Json;
  /** The document's format number (1 for a document without one). */
  readonly format: number;
  readonly cache: SolidcraftCache | null;
  /** A blob the document names, checked against its name; or why it cannot be read. */
  blob(name: string): Uint8Array | { readonly what: string };
}

export type SolidcraftRead = { readonly ok: true; readonly file: SolidcraftFile } | { readonly ok: false; readonly what: string };

const CONTAINER_FORMAT = /^(?:solidcraft|solvecraft)-container\/(\d+)$/;
const DOCUMENT_FORMAT = /^(?:solidcraft|solvecraft)\/(\d+)$/;

/** Whether `bytes` are a solidcraft design, by what they hold: Open tells it from a NuoCAD project (also a zip) and from a
 *  log (also text) by it, whatever the file is called. */
export function isSolidcraftFile(bytes: Uint8Array): boolean {
  if (isZip(bytes)) {
    // A project keeps files it does not know, whatever they are called.
    if (isDesignFile(bytes)) return false;
    const zip = openZip(bytes);
    return !("code" in zip) && zip.names.includes("document.json");
  }
  // A JSON document may hold its format anywhere, so its head only has to be an object that is no log's header.
  const head = new TextDecoder().decode(bytes.subarray(0, 4096));
  if (!/^\uFEFF?\s*\{/.test(head) || /^\uFEFF?\s*\{\s*"kind"\s*:\s*"header"/.test(head)) return false;
  const doc = parseObject(bytes);
  return doc !== null && isDocument(doc);
}

const isDocument = (doc: Json): boolean => Array.isArray(doc["features"]) && (doc["format"] === undefined ? Array.isArray(doc["params"]) : typeof doc["format"] === "string" && DOCUMENT_FORMAT.test(doc["format"]));

function parseObject(bytes: Uint8Array): Json | null {
  try {
    const v: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    return isObject(v) ? v : null;
  } catch {
    return null;
  }
}

export function readSolidcraftFile(bytes: Uint8Array): SolidcraftRead {
  const refuse = (what: string): SolidcraftRead => ({ ok: false, what });
  if (!isZip(bytes)) {
    if (bytes.length > PROJECT_BOUNDS.file) return refuse(`the file is ${bytes.length} bytes, more than the ${PROJECT_BOUNDS.file} a design file may be`);
    const doc = parseObject(bytes);
    if (!doc || !isDocument(doc)) return refuse("the file is no solidcraft design: it is neither a zip nor a design document in JSON");
    return { ok: true, file: { document: doc, format: formatOf(doc), cache: null, blob: (name) => ({ what: `the file holds no ${name}: a design saved as plain JSON has no files beside it` }) } };
  }
  const zip = openZip(bytes);
  if ("code" in zip) return refuse(zip.what);
  const part = (name: string): Uint8Array | string => {
    const data = zip.read(name);
    return data === null ? `the zip holds no ${name}` : "code" in data ? data.what : data;
  };
  if (zip.names.includes("container.json")) {
    const head = part("container.json");
    if (typeof head === "string") return refuse(head);
    const format = parseObject(head)?.["format"];
    const m = typeof format === "string" ? CONTAINER_FORMAT.exec(format) : null;
    if (!m) return refuse("the file's container.json is not a solidcraft container's");
    if (Number(m[1]) > 1) return refuse(`the file is a solidcraft container of version ${m[1]}, and this version of NuoCAD reads version 1`);
  }
  const body = part("document.json");
  if (typeof body === "string") return refuse(body);
  const doc = parseObject(body);
  if (!doc || !isDocument(doc)) return refuse("the file's document.json is not a solidcraft design document");
  return {
    ok: true,
    file: {
      document: doc,
      format: formatOf(doc),
      cache: readCache(zip.names.includes("cache/model.json") ? part("cache/model.json") : "", sha256Bytes(body)),
      blob: (name) => {
        const m = /^blobs\/([0-9a-f]{64})\.[a-z0-9]+$/.exec(name);
        if (!m) return { what: `${JSON.stringify(name.slice(0, 100))} names no file of a solidcraft design` };
        const data = part(name);
        if (typeof data === "string") return { what: data };
        return sha256Bytes(data) === m[1] ? data : { what: `${name} is damaged: its contents do not match its name` };
      },
    },
  };
}

function formatOf(doc: Json): number {
  const m = typeof doc["format"] === "string" ? DOCUMENT_FORMAT.exec(doc["format"]) : null;
  return m ? Number(m[1]) : 1;
}

const isVec = (v: unknown): v is Vec => Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === "number" && Number.isFinite(x));

function readCache(data: Uint8Array | string, documentHash: string): SolidcraftCache | null {
  const cache = typeof data === "string" ? null : parseObject(data);
  // Computed from another state of the document: what it says may be of a design that is gone.
  if (!cache || cache["document"] !== documentHash || !isObject(cache["model"])) return null;
  const model = cache["model"];
  const planes = new Map<number, { origin: Vec; x_dir: Vec; y_dir: Vec }>();
  for (const s of objects(model["sketches"])) {
    const p = s["plane"];
    if (typeof s["feature"] === "number" && isObject(p) && isVec(p["origin"]) && isVec(p["x_dir"]) && isVec(p["y_dir"])) planes.set(s["feature"], { origin: p["origin"], x_dir: p["x_dir"], y_dir: p["y_dir"] });
  }
  // The last state's bodies, by their place in model_bodies: a place, or since cache format 10 the
  // first place and how many bodies follow from it.
  const last = objects(model["states"]).at(-1)?.["bodies"];
  const made = Array.isArray(model["model_bodies"]) ? (model["model_bodies"] as unknown[]) : [];
  const names: (string | undefined)[] = [];
  for (const b of Array.isArray(last) ? (last as unknown[]) : []) {
    const [first, count] = Array.isArray(b) ? (b as unknown[]) : [b, 1];
    // Every body stands once: a record that says more is none of solidcraft's.
    if (!Number.isInteger(first) || !Number.isInteger(count) || names.length + (count as number) > made.length) return { planes, bodies: null };
    for (let i = 0; i < (count as number); i++) {
      const body = made[(first as number) + i];
      names.push(isObject(body) ? text(body["name"]) : undefined);
    }
  }
  return { planes, bodies: Array.isArray(last) && names.every((n): n is string => n !== undefined) ? names : null };
}

/** The mesh a `.mesh` blob holds: xyz per vertex and three vertex numbers per triangle. Null for a blob that is not one. */
export function meshOfBlob(bytes: Uint8Array): { readonly positions: Float64Array; readonly triangles: Uint32Array } | null {
  if (bytes.length < 24 || new TextDecoder().decode(bytes.subarray(0, 8)) !== "SCMESH01") return null;
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const coords = Number(v.getBigUint64(8, true)), indices = Number(v.getBigUint64(16, true));
  if (coords % 3 !== 0 || indices % 3 !== 0 || 24 + coords * 8 + indices * 4 !== bytes.length) return null;
  const positions = new Float64Array(coords), triangles = new Uint32Array(indices);
  for (let i = 0; i < coords; i++) positions[i] = v.getFloat64(24 + i * 8, true);
  for (let i = 0; i < indices; i++) triangles[i] = v.getUint32(24 + coords * 8 + i * 4, true);
  return triangles.every((i) => i < coords / 3) ? { positions, triangles } : null;
}

/** A mesh as an ASCII PLY file, which keeps every coordinate as written and the points its triangles share. */
export function plyOf(positions: ArrayLike<number>, triangles: ArrayLike<number>): Uint8Array {
  const out = ["ply", "format ascii 1.0", `element vertex ${positions.length / 3}`, "property double x", "property double y", "property double z", `element face ${triangles.length / 3}`, "property list uchar int vertex_indices", "end_header"];
  for (let i = 0; i < positions.length; i += 3) out.push(`${positions[i]} ${positions[i + 1]} ${positions[i + 2]}`);
  for (let i = 0; i < triangles.length; i += 3) out.push(`3 ${triangles[i]} ${triangles[i + 1]} ${triangles[i + 2]}`);
  return new TextEncoder().encode(out.join("\n") + "\n");
}
