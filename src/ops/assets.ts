// A design's assets (docs/solidcraft-porting-guide.md §3: imported assets are immutable and referenced by content hash):
// binaries the log names by `assets/<sha256>.<ext>`, kept beside the log and saved with it in the project file
// (src/project/container.ts). The core reads no files: the app and the MCP server put an image's, a STEP file's or a mesh
// file's bytes in (add), and a canvas.insert, file.insert_step or file.insert_mesh names the asset it got. Each asset is held once, however often it is
// added or named. A design whose log names no asset is saved as its log alone, as before.

import { badParams, type ErrorBase, type Result } from "./errors.js";
import { sha256Bytes } from "../util/sha256.js";
import { canvasImage, type ImageFormat } from "./canvas.js";
import { MAX_TOTAL_BYTES } from "../project/container.js";
import { sniffMeshFormat, type MeshFormat } from "../mesh/import.js";

/** An asset's name as the project file stores it (container.ts reads and hash-checks it). */
export const ASSET_NAME = /^assets\/([0-9a-f]{64})\.[a-z0-9]{1,8}$/;

/** What an image asset is: its name, format and size in pixels (canvas.ts canvasImage). */
export interface ImageAsset {
  readonly asset: string;
  readonly format: ImageFormat;
  /** Its size in pixels as the file stores it. */
  readonly pixels: readonly [number, number];
  /** Its EXIF orientation when it is not 1 (#19112). */
  readonly orientation?: number;
}

/** What a STEP asset is: its name and its size in bytes. */
export interface StepAsset {
  readonly asset: string;
  readonly format: "step";
  readonly bytes: number;
}

/** What a mesh asset is: its name, its format (by its bytes, sniffMeshFormat) and its size in bytes. */
export interface MeshAsset {
  readonly asset: string;
  readonly format: MeshFormat;
  readonly bytes: number;
}

/** An asset as asset.add answers: an image (a canvas's), a STEP file (file.insert_step's) or a mesh file
 *  (file.insert_mesh's). */
export type Asset = ImageAsset | StepAsset | MeshAsset;

/** The largest mesh file the design takes as an asset, as for a STEP file. */
export const MAX_MESH_BYTES = 256 * 1024 * 1024;

/** A mesh asset's name: `assets/<sha256>.<format>`, the format its bytes are in. */
export const MESH_ASSET = /^assets\/[0-9a-f]{64}\.(stl|obj|ply|3mf|gltf|glb)$/;

/** The format of the mesh asset `name` (its extension), or null for a name that is no mesh asset's. */
export function meshAssetFormat(name: string): MeshFormat | null {
  const m = MESH_ASSET.exec(name);
  return m ? (m[1] as MeshFormat) : null;
}

/** Whether `bytes` begin as a PNG or a JPEG does: an image, checked as a canvas image (addImage). */
function isImageFile(bytes: Uint8Array): boolean {
  return (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) || (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff);
}

/** The largest STEP file the design takes as an asset (it is kept beside the log and saved in the project file). */
export const MAX_STEP_BYTES = 256 * 1024 * 1024;

/** A STEP asset's name: `assets/<sha256>.step`. */
export const STEP_ASSET = /^assets\/[0-9a-f]{64}\.step$/;

/** Whether `bytes` begin as an ISO 10303-21 file does (white space and a UTF-8 byte order mark allowed before it). */
export function isStepFile(bytes: Uint8Array): boolean {
  let i = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  while (i < bytes.length && (bytes[i] === 0x20 || bytes[i] === 0x09 || bytes[i] === 0x0a || bytes[i] === 0x0d)) i++;
  const head = "ISO-10303-21;";
  for (let k = 0; k < head.length; k++) if (bytes[i + k] !== head.charCodeAt(k)) return false;
  return true;
}

export class AssetStore {
  private readonly held = new Map<string, Uint8Array>();
  private readonly images = new Map<string, ImageAsset>();

  /** `maxKept`: the most bytes the assets a save keeps may hold together (add); a test gives a smaller bound. */
  constructor(private readonly maxKept = MAX_TOTAL_BYTES) {}

  /** An image's bytes in, checked as a canvas image (PNG or JPEG, its bytes and declared pixels capped): its name, held
   *  once per hash, or why it is no canvas image. The bytes are copied, so the caller may reuse its buffer. */
  addImage(bytes: unknown): Result<ImageAsset> {
    if (!(bytes instanceof Uint8Array)) return { ok: false, error: badParams("asset.add", "/bytes", "the image file's bytes (a Uint8Array)", typeof bytes) };
    const image = canvasImage(bytes);
    if ("error" in image) return { ok: false, error: imageRefused(image.error) };
    const asset = `assets/${sha256Bytes(bytes)}.${image.ext}`;
    if (!this.held.has(asset)) this.held.set(asset, copyOf(bytes));
    const info: ImageAsset = { asset, format: image.format, pixels: [image.pixels[0], image.pixels[1]], ...(image.orientation !== 1 ? { orientation: image.orientation } : {}) };
    this.images.set(asset, info);
    return { ok: true, value: info };
  }

  /** An image's, a STEP file's or a mesh file's bytes in (asset.add): a STEP file (ISO 10303-21 text, isStepFile) as a
   *  STEP asset, a PNG or JPEG checked as a canvas image (addImage), a file of a mesh format (sniffMeshFormat) as a mesh
   *  asset, anything else refused as a canvas image. `kept` names the assets a save keeps now (the ones the log
   *  names): one that would take them past what a project file holds (MAX_TOTAL_BYTES) is refused and not kept. */
  add(bytes: unknown, kept: Iterable<string> = []): Result<Asset> {
    const before = this.held.size;
    const mesh = bytes instanceof Uint8Array && !isStepFile(bytes) && !isImageFile(bytes) ? sniffMeshFormat(bytes) : null;
    const r: Result<Asset> = bytes instanceof Uint8Array && isStepFile(bytes) ? this.addStep(bytes) : mesh ? this.addMesh(bytes, mesh) : this.addImage(bytes);
    if (!r.ok) return r;
    let total = this.held.get(r.value.asset)!.length;
    for (const name of new Set(kept)) if (name !== r.value.asset) total += this.held.get(name)?.length ?? 0;
    if (total <= this.maxKept) return r;
    if (this.held.size > before) this.drop(r.value.asset);
    return {
      ok: false,
      error: imageRefused(
        `with this file the design's files would be ${total} bytes together, more than the ${this.maxKept} a project file holds. A design keeps every file its log names, imports undone, deleted or amended to another file included: import this one into a design of its own`,
      ),
    };
  }

  /** A STEP file's bytes in, its size capped (MAX_STEP_BYTES): its name. What it holds is read when a step names it. */
  addStep(bytes: unknown): Result<StepAsset> {
    if (!(bytes instanceof Uint8Array)) return { ok: false, error: badParams("asset.add", "/bytes", "the STEP file's bytes (a Uint8Array)", typeof bytes) };
    if (!isStepFile(bytes)) return { ok: false, error: imageRefused("not a STEP file: it does not begin with ISO-10303-21;") };
    if (bytes.length > MAX_STEP_BYTES) return { ok: false, error: imageRefused(`the STEP file has ${bytes.length} bytes, more than the ${MAX_STEP_BYTES} a design keeps`) };
    const asset = `assets/${sha256Bytes(bytes)}.step`;
    if (!this.held.has(asset)) this.held.set(asset, copyOf(bytes));
    return { ok: true, value: { asset, format: "step", bytes: bytes.length } };
  }

  /** A mesh file's bytes in, as the format its bytes are in (sniffMeshFormat), its size capped (MAX_MESH_BYTES): its
   *  name. What it holds is read when a step names it. */
  addMesh(bytes: unknown, format: MeshFormat): Result<MeshAsset> {
    if (!(bytes instanceof Uint8Array)) return { ok: false, error: badParams("asset.add", "/bytes", "the mesh file's bytes (a Uint8Array)", typeof bytes) };
    if (bytes.length > MAX_MESH_BYTES) return { ok: false, error: imageRefused(`the mesh file has ${bytes.length} bytes, more than the ${MAX_MESH_BYTES} a design keeps`) };
    const asset = `assets/${sha256Bytes(bytes)}.${format}`;
    if (!this.held.has(asset)) this.held.set(asset, copyOf(bytes));
    return { ok: true, value: { asset, format, bytes: bytes.length } };
  }

  /** A mesh asset's bytes as the store holds them (not a copy: the caller only reads them), or undefined. */
  meshBytes(name: string): Uint8Array | undefined {
    return MESH_ASSET.test(name) ? this.held.get(name) : undefined;
  }

  /** A STEP asset's bytes as the store holds them (not a copy: the caller only reads them), or undefined. */
  stepBytes(name: string): Uint8Array | undefined {
    return STEP_ASSET.test(name) ? this.held.get(name) : undefined;
  }

  /** An image asset the store holds, as a canvas reads it; null when it is not here or is no canvas image. */
  image(name: string): ImageAsset | null {
    const known = this.images.get(name);
    if (known) return known;
    const bytes = this.held.get(name);
    if (!bytes) return null;
    const image = canvasImage(bytes);
    if ("error" in image) return null;
    const info: ImageAsset = { asset: name, format: image.format, pixels: [image.pixels[0], image.pixels[1]], ...(image.orientation !== 1 ? { orientation: image.orientation } : {}) };
    this.images.set(name, info);
    return info;
  }

  /** Assets as a project file holds them (Open): each name must be `assets/<sha256>.<ext>` and its bytes must hash to
   *  it (container.ts checks both when it reads a file; a caller with bytes from elsewhere is checked here). Returns the
   *  names refused. */
  load(files: Iterable<readonly [string, Uint8Array]>): string[] {
    const refused: string[] = [];
    for (const [name, bytes] of files) {
      const m = ASSET_NAME.exec(name);
      if (!m || !(bytes instanceof Uint8Array) || sha256Bytes(bytes) !== m[1]) {
        refused.push(name);
        continue;
      }
      if (!this.held.has(name)) this.held.set(name, copyOf(bytes));
    }
    return refused;
  }

  has(name: string): boolean {
    return this.held.has(name);
  }

  /** Lets an asset go (PilotCadOps.dropAsset decides whether it may): whether it was held. */
  drop(name: string): boolean {
    this.images.delete(name);
    return this.held.delete(name);
  }

  /** An asset's bytes (a copy), or undefined. */
  get(name: string): Uint8Array | undefined {
    return this.held.get(name)?.slice();
  }

  /** The assets among `names` this store holds, by name (copies): what a save writes beside the log. */
  pick(names: Iterable<string>): Map<string, Uint8Array> {
    const out = new Map<string, Uint8Array>();
    for (const n of names) {
      const b = this.held.get(n);
      if (b) out.set(n, b.slice());
    }
    return out;
  }
}

function imageRefused(why: string): ErrorBase {
  return { code: "BadParams", what: `asset.add: ${why}`, recovery: "give another image, STEP file or mesh file; nothing was changed", sideEffects: "none", context: { id: "asset.add", pointer: "/bytes", reason: why } };
}

/** The bytes in an array of their own: a Node Buffer's slice() is a view of the caller's memory, so the caller changing
 *  its Buffer would change the asset its hash names. */
function copyOf(bytes: Uint8Array): Uint8Array {
  return new Uint8Array(bytes);
}
