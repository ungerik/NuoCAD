// The project ZIP file (docs/plans/2026-11-18-construction-replay.md, "The project file";
// docs/plans/2026-12-21-file-storage.md, Decision D1): a zip that holds
//
//   manifest.json            {"format": "nuocad-project/1"}: the container's own version, apart from the log's schema
//   log.jsonl                the document's log (src/log/file.ts): line 1 its header, then one record per line
//   preview.png              representative preview PNG, stored uncompressed (level 0) for fast thumbnails & OS icons
//   screenshots.jsonl        saved screenshots index (src/project/screenshots.ts)
//   assets/<sha256>.<ext>    binaries named by the SHA-256 of their bytes, referenced from log/audio/screenshots
//   sessions/<id>.jsonl      session tracks for replay
//   audio.jsonl              the voice notes' index (src/project/audio.ts)
//   evidence.jsonl           export evidence records: each exported file's SHA-256 and log revision (./evidence.ts)
//
// and any other file, which a reader keeps and writes back unchanged. Compressible parts use maximum deflate
// compression (level 9); `preview.png` and already-compressed media assets are stored uncompressed (level 0).
// Shared bounds, path hygiene, manifest checks and asset hash verification live in `./tree.ts`.

import { deflateSync, Inflate, zipSync, type Zippable } from "fflate";
import { crc32 } from "../util/crc32.js";
import { sha256Bytes } from "../util/sha256.js";
import {
  ASSET_PATTERN,
  entriesToProject,
  fileRefusal,
  LOG_FILE,
  MANIFEST_FILE,
  MAX_ENTRIES,
  MAX_PART_BYTES,
  MAX_TOTAL_BYTES,
  partsRefusal,
  pathError,
  PREVIEW_FILE,
  PROJECT_BOUNDS,
  PROJECT_CODES,
  PROJECT_EXTENSION,
  PROJECT_FORMAT,
  ProjectBoundsError,
  projectToEntries,
  type Project,
  type ProjectBounds,
  type ProjectCode,
  type ProjectRead,
  type ProjectRefusal,
} from "./tree.js";

export {
  fileRefusal,
  LOG_FILE,
  MANIFEST_FILE,
  MAX_ENTRIES,
  MAX_PART_BYTES,
  MAX_TOTAL_BYTES,
  partsRefusal,
  pathError,
  PREVIEW_FILE,
  PROJECT_BOUNDS,
  PROJECT_CODES,
  PROJECT_EXTENSION,
  PROJECT_FORMAT,
  ProjectBoundsError,
  type Project,
  type ProjectBounds,
  type ProjectCode,
  type ProjectRead,
  type ProjectRefusal,
};

/** Maximum deflate level used for compressible parts of a `.nuocad` zip (Decision D1). */
export const ZIP_COMPRESSION_LEVEL = 9 as const;

/** Whether `bytes` start as a zip does (a local file header): Load tells a project from a bare log by it. */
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

/** The assets of a project, by name (`assets/<sha256>.<ext>`, hash-checked when loaded): what Open hands the runtime
 *  with the log, so the canvases' images and STEP/mesh files come back. */
export function assetsOf(project: Project): Record<string, Uint8Array> {
  const out: Record<string, Uint8Array> = {};
  for (const [name, bytes] of project.files) if (ASSET_PATTERN.test(name)) out[name] = bytes;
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
    return !("code" in dir) && dir.some((e) => e.name === MANIFEST_FILE) && dir.some((e) => e.name === LOG_FILE);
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

/** How writeProject writes a part: `preview.png` and already-compressed media assets are stored uncompressed (level 0);
 *  every other part (JSON, JSONL, STEP, STL, OBJ, PLY, glTF) is deflated at maximum compression (level 9). */
export function partLevel(name: string): 0 | 9 {
  if (name === PREVIEW_FILE) return 0;
  return name.startsWith("assets/") && !DEFLATED_ASSET.test(name) ? 0 : ZIP_COMPRESSION_LEVEL;
}

/** The assets a project file deflates: text and uncompressed binary files (a STEP file, an STL, OBJ, PLY or glTF mesh). */
const DEFLATED_ASSET = /\.(step|stl|obj|ply|gltf|glb)$/;

/** The bytes a part's data takes in the project file as writeProject writes it (partLevel; fflate's zipSync deflates
 *  each part on its own with the same options), headers apart. Exact, and as costly as the deflate. */
export function partZipBytes(name: string, bytes: Uint8Array): number {
  const level = partLevel(name);
  return level === 0 ? bytes.length : deflateSync(bytes, { level }).length;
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
    [MANIFEST_FILE, enc.encode(JSON.stringify({ format: PROJECT_FORMAT }) + "\n")],
    [LOG_FILE, enc.encode(log)],
  ];
}

/** The bounds a file is read with: a design link's are tighter (./link.ts), and never wider than PROJECT_BOUNDS. */
export type ReadBounds = ProjectBounds;

/** The project as zip bytes. Byte for byte the same for the same project (entries sorted, a fixed time); compressible
 *  parts are deflated at max compression (level 9), `preview.png` and already-compressed assets are stored as they are
 *  (level 0). Throws ProjectBoundsError for a project past the bounds readProject keeps. */
export function writeProject(project: Project, bounds: ProjectBounds = PROJECT_BOUNDS, options?: { readonly includeSessions?: boolean | undefined }): Uint8Array {
  const mtime = new Date(1980, 0, 1);
  const entries = projectToEntries(project, bounds, options);
  const parts: Zippable = {};
  for (const [name, bytes] of entries) {
    parts[name] = [bytes, { level: partLevel(name), mtime }];
  }
  const zip = zipSync(parts);
  const tooLarge = fileRefusal(zip.length, bounds);
  if (tooLarge) throw new ProjectBoundsError(tooLarge);
  return zip;
}

/** Fast-path extraction of a single entry (e.g. `preview.png`) from a `.nuocad` zip by scanning only the central
 *  directory without expanding any other part. Returns null if the file is not a valid zip or lacks `entryName`. */
export function readZipEntry(bytes: Uint8Array, entryName: string): Uint8Array | null {
  if (!isZip(bytes) || bytes.length > MAX_PART_BYTES) return null;
  const dir = centralDirectory(bytes);
  if ("code" in dir) return null;
  const target = dir.find((e) => e.name === entryName);
  if (!target) return null;
  const data = expand(bytes, target);
  return "code" in data ? null : data;
}

/** The names in a zip, and a reader of one of them: another program's zip (a solidcraft design, src/solidcraftImport/file.ts),
 *  read under the checks and bounds a project's is. `read` gives null for a name the zip lacks. */
export function openZip(bytes: Uint8Array, bounds: ReadBounds = PROJECT_BOUNDS): { readonly names: readonly string[]; read(name: string): Uint8Array | ProjectRefusal | null } | ProjectRefusal {
  if (bytes.length > bounds.file) return { code: PROJECT_CODES.bounds, what: `the file is ${bytes.length} bytes, more than the ${bounds.file} a design file may be` };
  const dir = centralDirectory(bytes);
  if ("code" in dir) return dir;
  const total = dir.reduce((n, e) => n + e.size, 0);
  if (total > bounds.total) return { code: PROJECT_CODES.bounds, what: `the parts expand to more than ${bounds.total} bytes in total` };
  return {
    names: dir.map((e) => e.name),
    read: (name) => {
      const e = dir.find((x) => x.name === name);
      return e ? expand(bytes, e) : null;
    },
  };
}

/** Fast-path thumbnail reader for `.nuocad` zips: extracts `preview.png` without unpacking `log.jsonl` or `assets/*`. */
export function readZipPreview(bytes: Uint8Array): Uint8Array | null {
  return readZipEntry(bytes, PREVIEW_FILE);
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
  return entriesToProject(files);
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
