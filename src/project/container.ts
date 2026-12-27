// The project file (docs/plans/2026-11-18-construction-replay.md, "The project file"): a zip that holds
//
//   manifest.json            {"format": "nuocad-project/1"}: the container's own version, apart from the log's schema
//   log.jsonl                the document's log (src/log/file.ts): line 1 its header, then one record per line
//   assets/<sha256>.<ext>    binaries named by the SHA-256 of their bytes, referenced from log entries by that name
//   sessions/<id>.jsonl      session tracks for replay
//   audio.jsonl              the voice notes' index (src/project/audio.ts)
//   evidence.jsonl           export evidence records: each exported file's SHA-256 and log revision (./evidence.ts)
//
// and any other file, which a reader keeps and writes back unchanged. The reader takes hostile input, with upstream's
// bounds and refusals (docs/design-container.md at 122f1135): at most 10,000 entries, 256 MiB per part and as input,
// 512 MiB expanded in total; ZIP64, multi-disk archives, encryption, path traversal, duplicate names, a CRC or an asset
// hash that does not match are refused; everything is read in memory, nothing is extracted to disk. The zip's central
// directory is read here (fflate only inflates), so every bound is checked before a byte is expanded.

import { deflateSync, Inflate, zipSync, type Zippable } from "fflate";
import { crc32 } from "../util/crc32.js";
import { sha256Bytes } from "../util/sha256.js";

/** The extension a saved project gets. */
export const PROJECT_EXTENSION = ".nuocad";
export const PROJECT_FORMAT = "nuocad-project/1";
const FORMAT_PREFIX = "nuocad-project/";
const FORMAT_VERSION = 1;

export const MAX_ENTRIES = 10_000;
export const MAX_PART_BYTES = 256 * 2 ** 20;
export const MAX_TOTAL_BYTES = 512 * 2 ** 20;

export const PROJECT_CODES = {
  /** Not a zip (no end-of-central-directory record), or a structure that does not add up. */
  zip: "E_PROJECT_ZIP",
  /** ZIP64, several disks, encryption or a compression other than stored and deflate. */
  unsupported: "E_PROJECT_UNSUPPORTED",
  /** More entries, a larger part or a larger total than the bounds allow. */
  bounds: "E_PROJECT_BOUNDS",
  /** An entry name that is absolute, climbs out (`..`), uses a backslash or a drive, or is empty. */
  path: "E_PROJECT_PATH",
  /** Two entries with the same name. */
  duplicate: "E_PROJECT_DUPLICATE",
  /** A part whose bytes do not match its CRC or declared length. */
  crc: "E_PROJECT_CRC",
  /** manifest.json or log.jsonl is missing, or the manifest is not a NuoCAD project's. */
  format: "E_PROJECT_FORMAT",
  /** The container is a newer version than this app reads. */
  newer: "E_PROJECT_NEWER",
  /** An asset whose name is not `assets/<sha256>.<ext>`, or whose bytes do not hash to its name. */
  asset: "E_PROJECT_ASSET",
} as const;
export type ProjectCode = (typeof PROJECT_CODES)[keyof typeof PROJECT_CODES];

export interface ProjectRefusal {
  readonly code: ProjectCode;
  readonly what: string;
}

export interface Project {
  /** The manifest as read, keys this app does not know included (they are written back). */
  readonly manifest: Readonly<Record<string, unknown>>;
  /** log.jsonl's text. */
  readonly log: string;
  /** Every other file by its name: assets (hash-checked), session tracks and files this app does not know. */
  readonly files: ReadonlyMap<string, Uint8Array>;
}

export type ProjectRead = { readonly ok: true; readonly project: Project } | { readonly ok: false; readonly error: ProjectRefusal };

const MANIFEST = "manifest.json";
const LOG = "log.jsonl";
const ASSET = /^assets\/([0-9a-f]{64})\.[a-z0-9]{1,8}$/;

/** Whether `bytes` start as a zip does (a local file header): Open tells a project from a bare log by it. */
export function isZip(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}

/** A project with a log and no other files. */
export function newProject(log: string): Project {
  return { manifest: { format: PROJECT_FORMAT }, log, files: new Map() };
}

/** The asset name for `bytes` with extension `ext` (png, jpeg, step, …). */
export function assetName(bytes: Uint8Array, ext: string): string {
  return `assets/${sha256Bytes(bytes)}.${ext}`;
}

/** The assets of a project, by name (`assets/<sha256>.<ext>`, hash-checked when the file was read): what Open hands the
 *  runtime with the log, so the canvases' images come back. */
export function assetsOf(project: Project): Record<string, Uint8Array> {
  const out: Record<string, Uint8Array> = {};
  for (const [name, bytes] of project.files) if (ASSET.test(name)) out[name] = bytes;
  return out;
}

/** The session tracks of a project, by id (`sessions/<id>.jsonl`). */
export function sessionsOf(project: Project): Map<string, string> {
  const out = new Map<string, string>();
  for (const [name, bytes] of project.files) {
    const m = /^sessions\/([^/]+)\.jsonl$/.exec(name);
    if (m) out.set(m[1]!, new TextDecoder().decode(bytes));
  }
  return out;
}

/** Whether `bytes` look like a design file, told from the other files a design takes in: a zip with a project's manifest
 *  and log (a 3MF is a zip too), or text whose first line is a log's header. */
export function isDesignFile(bytes: Uint8Array): boolean {
  if (isZip(bytes)) {
    const dir = centralDirectory(bytes);
    return !("code" in dir) && dir.some((e) => e.name === MANIFEST) && dir.some((e) => e.name === LOG);
  }
  return /^\s*\{\s*"kind"\s*:\s*"header"/.test(new TextDecoder().decode(bytes.subarray(0, 200)));
}

/** A design file read: its project and whether it was one (a zip), or why it was refused. */
export type DesignRead = { ok: true; project: Project; zip: boolean } | { ok: false; code: ProjectCode; what: string };

/** A design file's project, as Open and the CLI read it: a zip as it is, a bare log (UTF-8 text) wrapped in an empty
 *  project. */
export function readDesignFile(bytes: Uint8Array, bounds: ReadBounds = PROJECT_BOUNDS): DesignRead {
  if (isZip(bytes)) {
    const r = readProject(bytes, bounds);
    return r.ok ? { ok: true, project: r.project, zip: true } : { ok: false, code: r.error.code, what: r.error.what };
  }
  // A bare log is one part: the same bound as a project's log.jsonl.
  if (bytes.length > bounds.file) return { ok: false, code: PROJECT_CODES.bounds, what: `the log is ${bytes.length} bytes, more than the ${bounds.file} a log may be` };
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return { ok: false, code: PROJECT_CODES.format, what: "the file is neither a NuoCAD project nor a log (it is not a zip and not UTF-8 text)" };
  }
  return { ok: true, project: newProject(text), zip: false };
}

/** A project writeProject will not write because readProject would refuse it (E_PROJECT_BOUNDS): thrown before any byte
 *  is written anywhere, so a save never replaces a file with one that does not open again. */
export class ProjectBoundsError extends Error {
  readonly code = PROJECT_CODES.bounds;
}

/** How writeProject writes a part: deflated at level 6, or stored as it is (an image asset or a 3MF, compressed already;
 *  a STEP file and a mesh of another format are deflated, DEFLATED_ASSET). */
export function partLevel(name: string): 0 | 6 {
  return name.startsWith("assets/") && !DEFLATED_ASSET.test(name) ? 0 : 6;
}

/** The assets a project file deflates: text and uncompressed binary files (a STEP file, an STL, OBJ, PLY or glTF mesh). */
const DEFLATED_ASSET = /\.(step|stl|obj|ply|gltf|glb)$/;

/** The bytes a part's data takes in the project file as writeProject writes it (partLevel; fflate's zipSync deflates
 *  each part on its own with the same options), headers apart. Exact, and as costly as the deflate. */
export function partZipBytes(name: string, bytes: Uint8Array): number {
  return partLevel(name) === 0 ? bytes.length : deflateSync(bytes, { level: 6 }).length;
}

/** The most bytes a part's data can take in the project file: fflate's own bound, the buffer its deflate writes into
 *  (it ends a block after about 7,000 literals, and a block that does not shorten its input costs 5 bytes more). */
export function partZipBytesAtMost(bytes: number): number {
  return bytes + 5 * (1 + Math.ceil(bytes / 7000));
}

/** The bytes a project file of parts with these names takes besides the parts' data: each part's local header (30 bytes)
 *  and central directory record (46), its name in both, and the directory's end (22). fflate's zipSync writes no extra
 *  field and no comment for writeProject's parts. */
export function zipFramingBytes(names: readonly string[]): number {
  const enc = new TextEncoder();
  return 22 + names.reduce((sum, n) => sum + 76 + 2 * enc.encode(n).length, 0);
}

/** The parts every project file holds before its files, as writeProject writes them for a design with this log: the
 *  manifest (the least one; a project opened from a file may carry more in it) and the log. */
export function baseParts(log: string): [string, Uint8Array][] {
  const enc = new TextEncoder();
  return [
    [MANIFEST, enc.encode(JSON.stringify({ format: PROJECT_FORMAT }) + "\n")],
    [LOG, enc.encode(log)],
  ];
}

/** Bounds a project's parts are checked against (writeProject, and AssetStore.add before a save: one bound for both); a
 *  test gives smaller ones. */
export interface ProjectBounds {
  /** The most bytes the parts may hold together, expanded (MAX_TOTAL_BYTES). */
  readonly total: number;
  /** The most bytes the project file itself may be (MAX_PART_BYTES). */
  readonly file: number;
}

export const PROJECT_BOUNDS: ProjectBounds = { total: MAX_TOTAL_BYTES, file: MAX_PART_BYTES };

/** The bounds a file is read with: a design link's are tighter (./link.ts), and never wider than PROJECT_BOUNDS. */
export type ReadBounds = ProjectBounds;

/** What a refusal past the total or the file's bound advises: the files a design keeps cannot be let go by a retract. */
const KEEPS_EVERY_FILE = "a design keeps every file its log names, imports undone, deleted or amended to another file included, so a large import goes into a design of its own";

/** Why parts of these sizes are past the bounds readProject keeps before any is zipped (entries, a part, the parts in
 *  total), or null: writeProject's check, and AssetStore.add's with the parts it knows of. */
export function partsRefusal(parts: readonly (readonly [string, number])[], bounds: ProjectBounds = PROJECT_BOUNDS): string | null {
  if (parts.length > MAX_ENTRIES) return `the project would have ${parts.length} parts, more than the ${MAX_ENTRIES} a project may hold`;
  let total = 0;
  for (const [name, bytes] of parts) {
    if (bytes > MAX_PART_BYTES) return `${name} is ${bytes} bytes, more than the ${MAX_PART_BYTES} a part may be`;
    total += bytes;
  }
  return total > bounds.total ? `the project's parts are ${total} bytes together, more than the ${bounds.total} a project may hold: ${KEEPS_EVERY_FILE}` : null;
}

/** Why a project file of `bytes` (at least, `atLeast`) is past what readProject reads, or null. */
export function fileRefusal(bytes: number, bounds: ProjectBounds = PROJECT_BOUNDS, atLeast = false): string | null {
  return bytes > bounds.file ? `the project file would be ${atLeast ? "at least " : ""}${bytes} bytes, more than the ${bounds.file} a project may be: ${KEEPS_EVERY_FILE}` : null;
}

/** The project as zip bytes. Byte for byte the same for the same project (entries sorted, a fixed time); the JSON
 *  parts are deflated, assets stored as they are (an image, a 3MF is compressed already) but a STEP file and an STL, OBJ,
 *  PLY or glTF mesh, which deflate well (a binary STL repeats each corner in every triangle it is part of; partLevel).
 *  Throws ProjectBoundsError for a project past the bounds readProject keeps (entries, a part, the parts in total, the
 *  file itself): several large STEP files may each be within them and together not. `bounds`: a test gives smaller
 *  ones. */
export function writeProject(project: Project, bounds: ProjectBounds = PROJECT_BOUNDS): Uint8Array {
  const enc = new TextEncoder();
  const mtime = new Date(1980, 0, 1);
  const parts: Zippable = {};
  parts[MANIFEST] = [enc.encode(JSON.stringify({ ...project.manifest, format: PROJECT_FORMAT }) + "\n"), { level: 6, mtime }];
  parts[LOG] = [enc.encode(project.log), { level: 6, mtime }];
  for (const name of [...project.files.keys()].sort()) {
    if (name === MANIFEST || name === LOG) continue;
    parts[name] = [project.files.get(name)!, { level: partLevel(name), mtime }];
  }
  const sizes = (Object.entries(parts) as [string, [Uint8Array, unknown]][]).map(([name, [bytes]]) => [name, bytes.length] as const);
  const refused = partsRefusal(sizes, bounds);
  if (refused) throw new ProjectBoundsError(refused);
  const zip = zipSync(parts);
  const tooLarge = fileRefusal(zip.length, bounds);
  if (tooLarge) throw new ProjectBoundsError(tooLarge);
  return zip;
}

/** Reads a project file, refusing what the bounds and checks above refuse. */
export function readProject(bytes: Uint8Array, bounds: ReadBounds = PROJECT_BOUNDS): ProjectRead {
  const refuse = (code: ProjectCode, what: string): ProjectRead => ({ ok: false, error: { code, what } });
  if (bytes.length > bounds.file) return refuse(PROJECT_CODES.bounds, `the file is ${bytes.length} bytes, more than the ${bounds.file} a project may be`);
  const dir = centralDirectory(bytes);
  if ("code" in dir) return { ok: false, error: dir };
  const files = new Map<string, Uint8Array>();
  let total = 0;
  for (const e of dir) {
    total += e.size;
    if (total > bounds.total) return refuse(PROJECT_CODES.bounds, `the parts expand to more than ${bounds.total} bytes in total`);
    const data = expand(bytes, e);
    if ("code" in data) return { ok: false, error: data };
    if (e.name.endsWith("/")) continue; // a directory entry: nothing to keep
    files.set(e.name, data);
  }
  const manifestBytes = files.get(MANIFEST);
  const logBytes = files.get(LOG);
  if (!manifestBytes || !logBytes) return refuse(PROJECT_CODES.format, `a NuoCAD project holds ${MANIFEST} and ${LOG}; this zip lacks ${!manifestBytes ? MANIFEST : LOG}`);
  let manifest: unknown;
  try {
    manifest = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(manifestBytes));
  } catch {
    return refuse(PROJECT_CODES.format, `${MANIFEST} is not JSON`);
  }
  const format = manifest !== null && typeof manifest === "object" && !Array.isArray(manifest) ? (manifest as Record<string, unknown>)["format"] : undefined;
  if (typeof format !== "string" || !format.startsWith(FORMAT_PREFIX)) return refuse(PROJECT_CODES.format, `${MANIFEST} names format ${JSON.stringify(format)}, not ${PROJECT_FORMAT}`);
  const version = Number(format.slice(FORMAT_PREFIX.length));
  if (!Number.isInteger(version) || version < 1) return refuse(PROJECT_CODES.format, `${MANIFEST} names format ${JSON.stringify(format)}, not ${PROJECT_FORMAT}`);
  if (version > FORMAT_VERSION) return refuse(PROJECT_CODES.newer, `the project is ${format}, newer than the ${PROJECT_FORMAT} this app reads: open it with a newer NuoCAD`);
  let log: string;
  try {
    log = new TextDecoder("utf-8", { fatal: true }).decode(logBytes);
  } catch {
    return refuse(PROJECT_CODES.format, `${LOG} is not UTF-8 text`);
  }
  files.delete(MANIFEST);
  files.delete(LOG);
  for (const [name, data] of files) {
    if (!name.startsWith("assets/")) continue;
    const m = ASSET.exec(name);
    if (!m) return refuse(PROJECT_CODES.asset, `asset ${JSON.stringify(name)} is not named assets/<sha256>.<ext>`);
    if (sha256Bytes(data) !== m[1]) return refuse(PROJECT_CODES.asset, `asset ${name} does not hash to its name: the file is damaged or was edited`);
  }
  return { ok: true, project: { manifest: manifest as Record<string, unknown>, log, files } };
}

interface DirEntry {
  readonly name: string;
  readonly method: number;
  readonly crc: number;
  readonly compressed: number;
  readonly size: number;
  readonly localOffset: number;
}

const EOCD = 0x06054b50;
const ZIP64_LOCATOR = 0x07064b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

/** The central directory's entries, checked: names, bounds, methods, no ZIP64, one disk. */
function centralDirectory(bytes: Uint8Array): DirEntry[] | ProjectRefusal {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const refuse = (code: ProjectCode, what: string): ProjectRefusal => ({ code, what });
  // The end record is the last 22 bytes plus a comment of at most 65,535.
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 0xffff); i--) {
    if (v.getUint32(i, true) === EOCD && i + 22 + v.getUint16(i + 20, true) === bytes.length) {
      end = i;
      break;
    }
  }
  if (end < 0) return refuse(PROJECT_CODES.zip, "the file is not a zip (no end-of-central-directory record)");
  if (end >= 20 && v.getUint32(end - 20, true) === ZIP64_LOCATOR) return refuse(PROJECT_CODES.unsupported, "the zip is ZIP64, which a project never needs");
  const disk = v.getUint16(end + 4, true), cdDisk = v.getUint16(end + 6, true);
  const onDisk = v.getUint16(end + 8, true), count = v.getUint16(end + 10, true);
  const cdSize = v.getUint32(end + 12, true), cdOffset = v.getUint32(end + 16, true);
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) return refuse(PROJECT_CODES.unsupported, "the zip is ZIP64, which a project never needs");
  if (disk !== 0 || cdDisk !== 0 || onDisk !== count) return refuse(PROJECT_CODES.unsupported, "the zip spans several disks");
  if (count > MAX_ENTRIES) return refuse(PROJECT_CODES.bounds, `the zip has ${count} entries, more than ${MAX_ENTRIES}`);
  if (cdOffset + cdSize > end) return refuse(PROJECT_CODES.zip, "the zip's central directory runs past its end record");
  const out: DirEntry[] = [];
  const names = new Set<string>();
  const utf8 = new TextDecoder("utf-8", { fatal: true });
  let p = cdOffset;
  for (let k = 0; k < count; k++) {
    if (p + 46 > end || v.getUint32(p, true) !== CENTRAL) return refuse(PROJECT_CODES.zip, `the zip's central directory is damaged at entry ${k + 1}`);
    const flags = v.getUint16(p + 8, true), method = v.getUint16(p + 10, true);
    const crc = v.getUint32(p + 16, true), compressed = v.getUint32(p + 20, true), size = v.getUint32(p + 24, true);
    const nameLen = v.getUint16(p + 28, true), extraLen = v.getUint16(p + 30, true), commentLen = v.getUint16(p + 32, true);
    const startDisk = v.getUint16(p + 34, true), localOffset = v.getUint32(p + 42, true);
    if (p + 46 + nameLen > end) return refuse(PROJECT_CODES.zip, `the zip's central directory is damaged at entry ${k + 1}`);
    let name: string;
    try {
      name = utf8.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    } catch {
      return refuse(PROJECT_CODES.path, `entry ${k + 1}'s name is not UTF-8`);
    }
    if (compressed === 0xffffffff || size === 0xffffffff || localOffset === 0xffffffff || startDisk === 0xffff) return refuse(PROJECT_CODES.unsupported, `entry ${JSON.stringify(name)} is ZIP64, which a project never needs`);
    if (startDisk !== 0) return refuse(PROJECT_CODES.unsupported, "the zip spans several disks");
    if (flags & 1) return refuse(PROJECT_CODES.unsupported, `entry ${JSON.stringify(name)} is encrypted`);
    if (method !== 0 && method !== 8) return refuse(PROJECT_CODES.unsupported, `entry ${JSON.stringify(name)} uses compression method ${method} (stored and deflate are read)`);
    const bad = pathError(name);
    if (bad) return refuse(PROJECT_CODES.path, `entry ${JSON.stringify(name)} ${bad}`);
    if (names.has(name)) return refuse(PROJECT_CODES.duplicate, `the zip holds ${JSON.stringify(name)} twice`);
    names.add(name);
    if (size > MAX_PART_BYTES) return refuse(PROJECT_CODES.bounds, `entry ${JSON.stringify(name)} expands to ${size} bytes, more than ${MAX_PART_BYTES}`);
    if (method === 0 && compressed !== size) return refuse(PROJECT_CODES.zip, `stored entry ${JSON.stringify(name)} declares ${compressed} bytes stored but ${size} expanded`);
    out.push({ name, method, crc, compressed, size, localOffset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

/** Why an entry name may not be used, or null: only relative paths that stay inside the archive. */
function pathError(name: string): string | null {
  if (name === "" || name.length > 1024) return "has an empty or overlong name";
  if (name.includes("\\")) return "uses a backslash";
  if (name.startsWith("/") || /^[A-Za-z]:/.test(name)) return "is an absolute path";
  if (name.includes("\0")) return "contains a NUL character";
  const segments = name.replace(/\/$/, "").split("/");
  if (segments.some((s) => s === ".." || s === "." || s === "")) return "climbs out of the archive or has an empty segment";
  // Save hands the names to fflate as object keys: "__proto__" would set the object's prototype, not name a file.
  if (name === "__proto__") return "is named __proto__";
  return null;
}

/** An entry's bytes, from its local header, checked against the directory's length and CRC. */
function expand(bytes: Uint8Array, e: DirEntry): Uint8Array | ProjectRefusal {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const refuse = (code: ProjectCode, what: string): ProjectRefusal => ({ code, what });
  if (e.localOffset + 30 > bytes.length || v.getUint32(e.localOffset, true) !== LOCAL) return refuse(PROJECT_CODES.zip, `entry ${JSON.stringify(e.name)} has no local header where the directory says`);
  const nameLen = v.getUint16(e.localOffset + 26, true), extraLen = v.getUint16(e.localOffset + 28, true);
  const localName = bytes.subarray(e.localOffset + 30, e.localOffset + 30 + nameLen);
  if (new TextDecoder().decode(localName) !== e.name) return refuse(PROJECT_CODES.duplicate, `entry ${JSON.stringify(e.name)}'s local header names another file`);
  const start = e.localOffset + 30 + nameLen + extraLen;
  if (start + e.compressed > bytes.length) return refuse(PROJECT_CODES.zip, `entry ${JSON.stringify(e.name)} runs past the end of the file`);
  const raw = bytes.subarray(start, start + e.compressed);
  let data: Uint8Array;
  if (e.method === 0) data = raw.slice();
  else {
    const inflated = inflateBounded(raw, e.size);
    if (inflated === "damaged") return refuse(PROJECT_CODES.crc, `entry ${JSON.stringify(e.name)} does not inflate`);
    if (inflated === "too long") return refuse(PROJECT_CODES.crc, `entry ${JSON.stringify(e.name)} expands to more than ${e.size} bytes where its directory says ${e.size}`);
    data = inflated;
  }
  if (data.length !== e.size) return refuse(PROJECT_CODES.crc, `entry ${JSON.stringify(e.name)} expands to ${data.length} bytes where its directory says ${e.size}`);
  if (crc32(data) !== e.crc) return refuse(PROJECT_CODES.crc, `entry ${JSON.stringify(e.name)} does not match its CRC: the file is damaged`);
  return data;
}

/** Compressed bytes inflated per step: deflate expands at most about 1032 times, so one step yields at most about 4 MiB
 *  before the size check sees it. */
const INFLATE_STEP = 4096;

/** A deflated entry's bytes, inflated a step at a time and stopped as soon as they pass `size`: a stream that expands far
 *  past its declared length costs one step's work, not the whole expansion. */
function inflateBounded(raw: Uint8Array, size: number): Uint8Array | "too long" | "damaged" {
  let n = 0;
  let over = false;
  try {
    // Inside the try: a declared size the browser cannot allocate refuses the file, as damage does.
    const out = new Uint8Array(size);
    const inf = new Inflate((chunk) => {
      if (over) return;
      if (n + chunk.length > size) return void (over = true);
      out.set(chunk, n);
      n += chunk.length;
    });
    for (let i = 0; i < raw.length && !over; i += INFLATE_STEP) inf.push(raw.subarray(i, i + INFLATE_STEP), i + INFLATE_STEP >= raw.length);
    if (raw.length === 0) inf.push(raw, true);
    return over ? "too long" : out.subarray(0, n);
  } catch {
    return "damaged";
  }
}
