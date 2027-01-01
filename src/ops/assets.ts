// A design's assets (docs/solidcraft-porting-guide.md §3: imported assets are immutable and referenced by content hash):
// binaries the log names by `assets/<sha256>.<ext>`, kept beside the log and saved with it in the project file
// (src/project/container.ts). The core reads no files: the app and the MCP server put an image's, a STEP file's or a mesh
// file's bytes in (add), and a canvas.insert, file.insert_step or file.insert_mesh names the asset it got. Each asset is
// held once, however often it is added or named, and each add is counted until its caller lets it go (release; the
// runtime lets a client's adds go when it disconnects): the app and an agent share one runtime, so one client letting go
// of a file must not take it from the other, and a file another call holds for a step not yet landed counts toward what
// a later add may take (saveRefusal). A design whose log names no asset is saved as its log alone, as before.

import { badParams, type ErrorBase, type Result } from "./errors.js";
import { sha256Bytes } from "../util/sha256.js";
import { canvasImage, type ImageFormat } from "./canvas.js";
import { baseParts, fileRefusal, isDesignFile, MAX_PART_BYTES, PROJECT_BOUNDS, partsRefusal, partZipBytes, partZipBytesAtMost, zipFramingBytes, type ProjectBounds } from "../project/container.js";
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

/** What a design file's asset is: its name and its size in bytes. */
export interface DesignAsset {
  readonly asset: string;
  readonly format: "nuocad";
  readonly bytes: number;
}

/** An asset as asset.add answers: an image (a canvas's), a STEP file (file.insert_step's), a mesh file
 *  (file.insert_mesh's) or a design file (component.insert_design's, inspect.compare_designs's or file.verify_export's). */
export type Asset = ImageAsset | StepAsset | MeshAsset | DesignAsset;

/** A design file's asset name: `assets/<sha256>.nuocad` (used by component.insert_design steps and reads such as inspect.compare_designs). */
export const DESIGN_ASSET = /^assets\/[0-9a-f]{64}\.nuocad$/;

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

/** The share of a project file's limits past which an update of linked files warns (decision 56). */
export const NEAR_LIMITS = 0.8;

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
  /** The adds of each asset not yet let go (add, release): while one is, another caller's release keeps the bytes. */
  private readonly adds = new Map<string, number>();
  /** Each asset's bytes in the project file as a save writes it (container.ts partZipBytes), measured once: an asset's
   *  bytes never change. */
  private readonly zipped = new Map<string, number>();

  /** `bounds`: what a save refuses past (container.ts PROJECT_BOUNDS, writeProject's), checked by add; a test gives
   *  smaller ones. */
  constructor(private readonly bounds: ProjectBounds = PROJECT_BOUNDS) {}

  /** A store of its own with the same files, for a copy of the design: what the copy puts in never reaches this one. The
   *  bytes are shared, as they never change. */
  copy(): AssetStore {
    const c = new AssetStore(this.bounds);
    for (const [k, v] of this.held) c.held.set(k, v);
    for (const [k, v] of this.images) c.images.set(k, v);
    for (const [k, v] of this.adds) c.adds.set(k, v);
    for (const [k, v] of this.zipped) c.zipped.set(k, v);
    return c;
  }

  /** An image's bytes in, checked as a canvas image (PNG or JPEG, its bytes and declared pixels capped): its name, held
   *  once per hash, or why it is no canvas image. The bytes are copied, so the caller may reuse its buffer. */
  private addImage(bytes: unknown): Result<ImageAsset> {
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
   *  asset, anything else refused as a canvas image. `kept` names the assets a save keeps now (the ones the log names)
   *  and `log` is the log a save writes: a file a save of them, of the files other adds hold for a step not yet landed,
   *  and of it would refuse (saveRefusal) is refused and not kept. Each add is counted until the caller lets it go
   *  (release). A design file (isDesignFile) is a design asset, put in for a read: no save writes it, so it is held to
   *  the size of a design file alone. */
  add(bytes: unknown, kept: Iterable<string> = [], log = ""): Result<Asset> {
    if (bytes instanceof Uint8Array && isDesignFile(bytes)) return this.addDesign(bytes);
    const before = this.held.size;
    const mesh = bytes instanceof Uint8Array && !isStepFile(bytes) && !isImageFile(bytes) ? sniffMeshFormat(bytes) : null;
    const r: Result<Asset> = bytes instanceof Uint8Array && isStepFile(bytes) ? this.addStep(bytes) : mesh ? this.addMesh(bytes, mesh) : this.addImage(bytes);
    if (!r.ok) return r;
    const refused = this.saveRefusal(r.value.asset, kept, log);
    if (!refused) {
      this.adds.set(r.value.asset, (this.adds.get(r.value.asset) ?? 0) + 1);
      return r;
    }
    if (this.held.size > before) this.drop(r.value.asset);
    return { ok: false, error: imageRefused(`with this file ${refused}`) };
  }

  /** The parts a save would write for `assets` beside `kept` and other in-flight adds, with lazy deflated sizing. */
  private measurePack(assets: readonly string[], kept: Iterable<string>, log: string): {
    readonly parts: readonly (readonly [string, number])[];
    readonly maxZip: number;
    zipSize(): number;
  } {
    const base = baseParts(log);
    const names = [...new Set([...kept, ...[...this.adds.keys()].filter((n) => !DESIGN_ASSET.test(n)), ...assets])].filter((n) => this.held.has(n)).sort();
    const parts: (readonly [string, number])[] = [...base.map(([n, b]) => [n, b.length] as const), ...names.map((n) => [n, this.held.get(n)!.length] as const)];
    const framing = zipFramingBytes(parts.map(([n]) => n));
    const maxZip = parts.reduce((sum, [, bytes]) => sum + partZipBytesAtMost(bytes), framing);
    let cached: number | undefined;
    const zipSize = (): number => {
      if (cached !== undefined) return cached;
      let size = base.reduce((sum, [n, b]) => sum + partZipBytes(n, b), framing);
      for (const n of names) {
        let z = this.zipped.get(n);
        if (z === undefined) this.zipped.set(n, (z = partZipBytes(n, this.held.get(n)!)));
        size += z;
      }
      return (cached = size);
    };
    return { parts, maxZip, zipSize };
  }

  /**
   * Why a save would refuse the design with `asset` beside the assets `kept` names, the ones other adds hold (a batch's
   * earlier steps, another client's call: a save keeps them once their steps land, and the log never lets a named
   * asset go) and the log `log`, or null: the bounds
   * writeProject checks (container.ts partsRefusal and fileRefusal), one bound for both, with the parts writeProject
   * writes that the store knows (the least manifest, the log, the assets) and the zip's framing of them. The parts a
   * save adds that the store does not know (session tracks, export evidence, voice notes, a fuller manifest) only add
   * bytes, so a file refused here is one every save would refuse; one let through may still take a design with large
   * tracks or notes past them, and the save says so. The project file's size is measured only near its bound: each
   * asset deflated once, as a save deflates it.
   */
  private saveRefusal(asset: string, kept: Iterable<string>, log: string): string | null {
    return this.refusalFor(this.measurePack([asset], kept, log));
  }

  private refusalFor(pack: ReturnType<AssetStore["measurePack"]>): string | null {
    const refused = partsRefusal(pack.parts, this.bounds);
    if (refused) return refused;
    if (pack.maxZip <= this.bounds.file) return null;
    return fileRefusal(pack.zipSize(), this.bounds, true);
  }

  private nearWarningFor(pack: ReturnType<AssetStore["measurePack"]>, share: number): string | null {
    const total = pack.parts.reduce((sum, [, bytes]) => sum + bytes, 0);
    const percent = (part: number, whole: number): number => Math.round((100 * part) / whole);
    const advice = "a design keeps every revision of a linked file: Break Link on a link whose revisions it need not keep, or put a large import into a design of its own";
    if (total > share * this.bounds.total) return `the project's parts are ${total} bytes together, ${percent(total, this.bounds.total)}% of the ${this.bounds.total} a project may hold: ${advice}`;
    if (pack.maxZip <= share * this.bounds.file) return null;
    const size = pack.zipSize();
    return size > share * this.bounds.file ? `the project file would be ${size} bytes, ${percent(size, this.bounds.file)}% of the ${this.bounds.file} a project may be: ${advice}` : null;
  }

  /** Why a save would refuse the design with all of `assets` beside the ones `kept` names (and those other adds hold), as
   *  saveRefusal says it, and else a warning when it comes past `share` of a project file's limits (the parts together, or
   *  the project file's size): an update of linked files checks its new copies together (component.apply_link_update),
   *  and says so when they come near (decision 56: every revision stays in the project). */
  checkLimits(assets: readonly string[], kept: Iterable<string>, log: string, share = NEAR_LIMITS): { readonly refusal: string | null; readonly warning: string | null } {
    const pack = this.measurePack(assets, kept, log);
    const refusal = this.refusalFor(pack);
    return { refusal, warning: refusal ? null : this.nearWarningFor(pack, share) };
  }

  /** A STEP file's bytes in, its size capped (MAX_STEP_BYTES): its name. What it holds is read when a step names it. */
  private addStep(bytes: unknown): Result<StepAsset> {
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

  /** A design file's bytes in, its size capped: its name. What it holds is read when a comparison names it. */
  private addDesign(bytes: Uint8Array): Result<DesignAsset> {
    if (bytes.length > MAX_PART_BYTES) return { ok: false, error: imageRefused(`the design file has ${bytes.length} bytes, more than the ${MAX_PART_BYTES} one may be`) };
    const asset = `assets/${sha256Bytes(bytes)}.nuocad`;
    if (!this.held.has(asset)) this.held.set(asset, copyOf(bytes));
    this.adds.set(asset, (this.adds.get(asset) ?? 0) + 1);
    return { ok: true, value: { asset, format: "nuocad", bytes: bytes.length } };
  }

  /** A design asset's bytes as the store holds them (not a copy: the caller only reads them), or undefined. */
  designBytes(name: string): Uint8Array | undefined {
    return DESIGN_ASSET.test(name) ? this.held.get(name) : undefined;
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

  /** Every asset held. */
  names(): string[] {
    return [...this.held.keys()];
  }

  has(name: string): boolean {
    return this.held.has(name);
  }

  /** Lets go of one add of an asset (a caller's whose call was refused): whether no add of it is left, so its bytes may
   *  go (DesignOps.dropAsset). An asset added twice, by two clients of one runtime, stays until both let go. */
  release(name: string): boolean {
    const n = this.adds.get(name) ?? 0;
    if (n > 1) {
      this.adds.set(name, n - 1);
      return false;
    }
    this.adds.delete(name);
    return true;
  }

  /** Lets an asset go (DesignOps.dropAsset decides whether it may): whether it was held. */
  /** The assets among `names` themselves, no copies: for whoever keeps them and only reads. */
  hold(names: Iterable<string>): Map<string, Uint8Array> {
    return new Map([...names].flatMap((n) => { const b = this.held.get(n); return b ? [[n, b] as const] : []; }));
  }

  drop(name: string): boolean {
    this.images.delete(name);
    this.adds.delete(name);
    this.zipped.delete(name);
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
  return { code: "BadParams", what: `asset.add: ${why}`, recovery: "give another image, STEP file, mesh file or design file; nothing was changed", sideEffects: "none", context: { id: "asset.add", pointer: "/bytes", reason: why } };
}

/** The bytes in an array of their own: a Node Buffer's slice() is a view of the caller's memory, so the caller changing
 *  its Buffer would change the asset its hash names. */
function copyOf(bytes: Uint8Array): Uint8Array {
  return new Uint8Array(bytes);
}
