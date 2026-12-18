// A design's assets (docs/solidcraft-porting-guide.md §3: imported assets are immutable and referenced by content hash):
// binaries the log names by `assets/<sha256>.<ext>`, kept beside the log and saved with it in the project file
// (src/project/container.ts). The core reads no files: the app and the MCP server put an image's bytes in (add), and a
// canvas.insert names the asset it got. Each asset is held once, however often it is added or named. A design whose log
// names no asset is saved as its log alone, as before.

import { badParams, type ErrorBase, type Result } from "./errors.js";
import { sha256Bytes } from "../util/sha256.js";
import { canvasImage, type ImageFormat } from "./canvas.js";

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

export class AssetStore {
  private readonly held = new Map<string, Uint8Array>();
  private readonly images = new Map<string, ImageAsset>();

  /** An image's bytes in, checked as a canvas image (PNG or JPEG, its bytes and declared pixels capped): its name, held
   *  once per hash, or why it is no canvas image. The bytes are copied, so the caller may reuse its buffer. */
  addImage(bytes: unknown): Result<ImageAsset> {
    if (!(bytes instanceof Uint8Array)) return { ok: false, error: badParams("asset.add", "/bytes", "the image file's bytes (a Uint8Array)", typeof bytes) };
    const image = canvasImage(bytes);
    if ("error" in image) return { ok: false, error: imageRefused(image.error) };
    const asset = `assets/${sha256Bytes(bytes)}.${image.ext}`;
    if (!this.held.has(asset)) this.held.set(asset, bytes.slice());
    const info: ImageAsset = { asset, format: image.format, pixels: [image.pixels[0], image.pixels[1]], ...(image.orientation !== 1 ? { orientation: image.orientation } : {}) };
    this.images.set(asset, info);
    return { ok: true, value: info };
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
      if (!this.held.has(name)) this.held.set(name, bytes.slice());
    }
    return refused;
  }

  has(name: string): boolean {
    return this.held.has(name);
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
  return { code: "BadParams", what: `asset.add: ${why}`, recovery: "give another image; nothing was changed", sideEffects: "none", context: { id: "asset.add", pointer: "/bytes", reason: why } };
}
