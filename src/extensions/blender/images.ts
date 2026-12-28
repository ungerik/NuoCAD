// The images a .blend's materials use: packed into the file, or lying beside it. PNG, JPEG and WebP go into the design as
// they are; the formats browsers do not draw (OpenEXR, which Blender asset sites use for normals and roughness, TIFF and
// TGA) are made into PNG. glTF keeps roughness and metalness in one image and opacity in the colour's, so images that
// Blender has apart are put together here.

import { decodeModelImage, encodePng, errorText, imageMime, linearOf, resizeImage, srgbByte, type Rgba8 } from "../../lib/sdk.js";
import type { View } from "./file.js";

/** The widest a composed or converted image gets; a view shows no more. */
const MAX_SIDE = 2048;
/** The most pixels an image is decoded at (8192 × 8192, as decodeModelImage has it): a small file can claim any number. */
const MAX_PIXELS = 2 ** 26;
/** The most bytes the samples of a TIFF may take: twice the largest picture with four of 16 bits a pixel. */
const MAX_SAMPLES = 2 ** 30;

/** One channel of a composed image: from an image, or null for the whole of it (255). */
export type Part = { readonly image: View; readonly channel: 0 | 1 | 2 | 3; readonly invert?: boolean; readonly color?: boolean } | null;

type Read = { readonly bytes: Uint8Array; readonly kind: "png" | "jpeg" | "webp" | "exr" | "tiff" | "tga"; readonly name: string };

export class ImageBook {
  readonly images: { name: string; bytes: Uint8Array }[] = [];
  /** Files the .blend names that were not given, as paths from its folder. */
  readonly missing = new Set<string>();
  private readonly read = new Map<number, Read | null>();
  private readonly pixels = new Map<string, Promise<Rgba8 | null>>();
  private readonly known = new Map<string, Promise<number | null>>();

  constructor(private readonly file: (path: string) => Uint8Array | null, private readonly say: (what: string) => void) {}

  private once(key: string, make: () => Promise<number | null>): Promise<number | null> {
    let n = this.known.get(key);
    if (!n) this.known.set(key, (n = make()));
    return n;
  }

  private add(name: string, bytes: Uint8Array): number {
    return this.images.push({ name, bytes }) - 1;
  }

  /** An image as it is, or made into a PNG; null when there is none to be had. `color`: its values are colours. */
  whole(image: View, color: boolean): Promise<number | null> {
    const r = this.bytesOf(image);
    if (!r) return Promise.resolve(null);
    if (Object.values(DRAWN).includes(r.kind)) return this.once(`${image.key}`, async () => this.add(r.name, r.bytes));
    return this.once(`${image.key} ${color}`, async () => {
      const p = await this.pixelsOf(image, color);
      return p && this.add(r.name, encodePng(p.rgba, p.width, p.height));
    });
  }

  /** An image of four channels taken from others; null when none of those is to be had. */
  composed(parts: readonly [Part, Part, Part, Part]): Promise<number | null> {
    const key = parts.map((p) => (p ? `${p.image.key}.${p.channel}${p.invert ? "-" : ""}${p.color ? "c" : ""}` : "1")).join(" ");
    return this.once(key, async () => {
      const from = await Promise.all(parts.map((p) => (p ? this.pixelsOf(p.image, p.color ?? false) : null)));
      const there = from.filter((x): x is Rgba8 => x !== null);
      if (!there.length) return null;
      const width = Math.max(...there.map((x) => x.width)), height = Math.max(...there.map((x) => x.height));
      const rgba = new Uint8Array(4 * width * height).fill(255);
      const names = new Set<string>();
      parts.forEach((p, k) => {
        const own = from[k];
        if (!p || !own) return;
        names.add(p.image.name);
        const sized = resizeImage(own, width, height).rgba;
        // A value read from an image kept as colours is the light it stands for, not the number in the file.
        const light = !p.color && p.channel !== 3 && this.isColor(p.image);
        for (let i = 0; i < width * height; i++) {
          let v = sized[4 * i + p.channel]!;
          if (light) v = Math.round(255 * linearOf(v));
          rgba[4 * i + k] = p.invert ? 255 - v : v;
        }
      });
      return this.add([...names].join(" + "), encodePng(rgba, width, height));
    });
  }

  /** The mean colour of an image, linear. */
  async mean(image: View): Promise<[number, number, number] | null> {
    const p = await this.pixelsOf(image, true);
    if (!p) return null;
    const sum = [0, 0, 0], step = Math.max(1, Math.floor((p.width * p.height) / 65536));
    let n = 0;
    for (let i = 0; i < p.width * p.height; i += step, n++) for (let k = 0; k < 3; k++) sum[k]! += linearOf(p.rgba[4 * i + k]!);
    return sum.map((v) => v / n) as [number, number, number];
  }

  private isColor(image: View): boolean {
    return !image.has("colorspace_settings") || /srgb/i.test(image.in("colorspace_settings").text("name"));
  }

  private bytesOf(image: View): Read | null {
    const known = this.read.get(image.key);
    if (known !== undefined) return known;
    const r = this.find(image);
    this.read.set(image.key, r);
    return r;
  }

  private find(image: View): Read | null {
    // Not a file: a render, a painting surface, a colour grid Blender generates.
    if (image.num("source") > 3 && image.num("source") !== 6) return null;
    const path = image.text(image.has("filepath") ? "filepath" : "name").replace(/<UDIM>|<UVTILE>/, "1001");
    if (image.num("source") === 6) this.say(`image \`${image.name}\` is several tiles: the first is used`);
    const packed = image.ref("packedfile") ?? image.list("packedfiles").map((p) => p.ref("packedfile"))[0] ?? null;
    const bytes = (packed && packedBytes(packed)) ?? this.file(path);
    if (!bytes) {
      if (path) this.missing.add(beside(path));
      return null;
    }
    const kind = kindOf(bytes, path);
    if (!kind) {
      this.say(`image \`${image.name}\` is in a format NuoCAD does not read: its surfaces keep a plain colour`);
      return null;
    }
    return { bytes, kind, name: image.name };
  }

  private pixelsOf(image: View, color: boolean): Promise<Rgba8 | null> {
    const r = this.bytesOf(image);
    if (!r) return Promise.resolve(null);
    const key = `${image.key} ${r.kind === "exr" && color}`;
    let p = this.pixels.get(key);
    if (!p)
      this.pixels.set(
        key,
        (p = decoded(r, color).then(small, (e) => {
          this.say(`image \`${r.name}\` cannot be read (${errorText(e)}): its surfaces keep a plain colour`);
          return null;
        })),
      );
    return p;
  }
}

function small(p: Rgba8): Rgba8 {
  const by = Math.min(1, MAX_SIDE / Math.max(p.width, p.height));
  return by < 1 ? resizeImage(p, Math.max(1, Math.round(p.width * by)), Math.max(1, Math.round(p.height * by))) : p;
}

function packedBytes(packed: View): Uint8Array | null {
  const all = packed.raw("data");
  return all ? all.subarray(0, Math.max(0, Math.min(all.length, packed.num("size")))) : null;
}

/** A path as Blender has it (`//textures\oak.png` beside the file, or from the disk's root) as one from the file's folder. */
function beside(path: string): string {
  const parts = path.replace(/\\/g, "/");
  return parts.startsWith("//") ? parts.slice(2).replace(/^\.\//, "") : parts.slice(parts.lastIndexOf("/") + 1);
}

/** The kinds a browser and NuoCAD draw as they are. */
const DRAWN: Readonly<Record<string, Read["kind"]>> = { "image/png": "png", "image/jpeg": "jpeg", "image/webp": "webp" };

function kindOf(b: Uint8Array, path: string): Read["kind"] | null {
  const drawn = DRAWN[imageMime(b) ?? ""];
  if (drawn) return drawn;
  const starts = (...m: number[]) => m.every((v, i) => b[i] === v);
  if (starts(0x76, 0x2f, 0x31, 0x01)) return "exr";
  if (starts(0x49, 0x49, 0x2a, 0) || starts(0x4d, 0x4d, 0, 0x2a)) return "tiff";
  if (/\.tga$/i.test(path)) return "tga";
  return null;
}

/** What a package of three.js gives. A host without the editor may leave three out (docs/library.md), and is told so. */
async function three<T>(load: () => Promise<T>): Promise<T> {
  try {
    return await load();
  } catch {
    throw new Error("OpenEXR, TIFF and TGA images need the package `three`, which is not installed here");
  }
}

/** The attributes of an OpenEXR header whose reader takes a fixed length, whatever the file says. */
const EXR_LENGTHS: Readonly<Record<string, number>> = { box2i: 16, chromaticities: 32, compression: 1, envmap: 1, float: 4, int: 4, lineOrder: 1, rational: 8, tiledesc: 9, timecode: 8, v2f: 8, v3f: 12 };

/** The bytes of a value of a TIFF's types 1 to 13. */
const TIFF_BYTES = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8, 4];
/** Those of one whole number above 0. */
const TIFF_NUMBERS = [256, 257, 258, 277, 278, 322, 323];
/** What a TIFF's picture needs of its directory: size, samples, colours, compression, strips and tiles. */
const TIFF_TAGS = new Set([256, 257, 258, 259, 262, 266, 273, 277, 278, 279, 284, 292, 293, 317, 320, 322, 323, 324, 325, 338, 339, 347, 512, 513, 514, 515, 519, 520, 521, 529, 530, 532]);

/** The file with its header checked, as the packages that read OpenEXR, TIFF and TGA files believe theirs: they make room
 *  for any size and follow any list, however long or endless. Throws at a header that is out of order. */
function checked({ bytes, kind }: Read): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(bytes), v = new DataView(out.buffer);
  const damaged = (): never => {
    throw new Error("its header is damaged");
  };
  let width = 0, height = 0;
  try {
    if (kind === "tga") [width, height] = [v.getUint16(12, true), v.getUint16(14, true)];
    else if (kind === "exr") {
      // A list of attributes: a name, a type, a length and the value; an empty name ends it. A file of several parts has
      // such a list for each, and an empty one after the last.
      let at = 8, more = true;
      const text = () => {
        const from = at;
        while (v.getUint8(at)) at++;
        return String.fromCharCode(...out.subarray(from, Math.min(at++, from + 256)));
      };
      while (more) {
        more = false;
        for (let name = text(); name; name = text()) {
          more = (out[5]! & 16) !== 0;
          const type = text(), size = v.getUint32(at, true), end = (at += 4) + size;
          if (size !== (EXR_LENGTHS[type] ?? size)) damaged();
          if (type === "chlist") {
            // Channels: a name and 16 bytes each, and an empty name.
            while (text()) at += 16;
            if (at !== end) damaged();
          }
          if (type === "box2i" && name === "dataWindow") {
            const [w, h] = [0, 4].map((k) => v.getInt32(at + 8 + k, true) - v.getInt32(at + k, true) + 1) as [number, number];
            if (!(w > 0 && h > 0)) damaged();
            if (w * h > width * height) [width, height] = [w, h];
          }
          at = end;
        }
      }
    } else {
      const little = out[0] === 0x49, directory = v.getUint32(4, little), entries = v.getUint16(directory, little);
      const number = new Map<number, number>();
      let parts = 0, taken = 0;
      for (let k = 0, at = directory + 2; k < entries; k++, at += 12) {
        const tag = v.getUint16(at, little), type = v.getUint16(at + 2, little), count = v.getUint32(at + 4, little), length = (TIFF_BYTES[type] ?? 0) * count;
        if (!TIFF_TAGS.has(tag)) {
          // Further directories, a camera's notes: emptied, as they are read too.
          v.setUint16(at, 0, little);
          v.setUint16(at + 2, 1, little);
          v.setUint32(at + 4, 0, little);
          continue;
        }
        const from = length <= 4 ? at + 8 : v.getUint32(at + 8, little);
        if (!length || from + length > out.length) damaged();
        const whole = (at: number) => (type === 3 ? v.getUint16(from + 2 * at, little) : type === 4 ? v.getUint32(from + 4 * at, little) : 0);
        number.set(tag, whole(0));
        // The bytes of each strip or tile, which its reader goes through one by one.
        if (tag === 279 || tag === 325) for (let i = 0; i < count; i++) parts++, (taken += whole(i));
      }
      if (TIFF_NUMBERS.some((tag) => number.get(tag) === 0)) damaged();
      // The length of a single part that is not packed is worked out from the picture's size instead.
      if ((parts > 1 || (number.get(259) ?? 1) !== 1) && taken > out.length) damaged();
      // The first picture alone is shown: no other follows.
      const next = directory + 2 + 12 * entries;
      if (next + 4 <= out.length) v.setUint32(next, 0, little);
      const samples = number.get(277) ?? 1, bits = number.get(258) ?? 1;
      [width, height] = [number.get(256) ?? 0, number.get(257) ?? 0];
      if ((width * height * samples * bits) / 8 > MAX_SAMPLES || (number.get(322) ?? 0) * (number.get(323) ?? 0) > MAX_PIXELS) damaged();
    }
  } catch {
    damaged();
  }
  if (!(width > 0 && height > 0)) damaged();
  if (width * height > MAX_PIXELS) throw new Error("it has more than 67 million pixels");
  return out;
}

async function decoded(r: Read, color: boolean): Promise<Rgba8> {
  if (r.kind === "png" || r.kind === "jpeg") return decodeModelImage(r.bytes);
  if (r.kind === "webp") throw new Error("NuoCAD does not put a WebP image together with others: save it as PNG");
  const { buffer } = checked(r);
  if (r.kind === "exr") {
    const [{ EXRLoader }, { FloatType, RedFormat }] = await three(() => Promise.all([import("three/examples/jsm/loaders/EXRLoader.js"), import("three")]));
    const loader = new EXRLoader();
    loader.setDataType(FloatType);
    const t = loader.parse(buffer) as unknown as { width: number; height: number; data: Float32Array; format: number };
    const channels = t.format === RedFormat ? 1 : 4, rgba = new Uint8Array(4 * t.width * t.height);
    const byte = (v: number) => (color ? srgbByte(v) : Math.round(255 * Math.max(0, Math.min(1, v))));
    for (let y = 0; y < t.height; y++)
      for (let x = 0; x < t.width; x++) {
        // The loader keeps the lowest row first, as a graphics card does.
        const from = channels * ((t.height - 1 - y) * t.width + x), to = 4 * (y * t.width + x);
        for (let k = 0; k < 3; k++) rgba[to + k] = byte(t.data[from + (channels === 1 ? 0 : k)]!);
        rgba[to + 3] = channels === 1 ? 255 : Math.round(255 * Math.max(0, Math.min(1, t.data[from + 3]!)));
      }
    return { width: t.width, height: t.height, rgba };
  }
  const loader = r.kind === "tga" ? new (await three(() => import("three/examples/jsm/loaders/TGALoader.js"))).TGALoader() : new (await three(() => import("three/examples/jsm/loaders/TIFFLoader.js"))).TIFFLoader();
  const t = loader.parse(buffer) as unknown as { width: number; height: number; data: Uint8Array };
  if (!(t.width > 0) || t.data.length < 4 * t.width * t.height) throw new Error("it holds no picture");
  return { width: t.width, height: t.height, rgba: new Uint8Array(t.data) };
}
