// The images of imported materials (src/mesh/paint.ts) as pixels, where they are read without a graphics card: by the
// software renderer (render.ts), and wherever a painted surface must be one colour (the live 3D view, a section's cut
// faces, a 3MF file). Pure: whoever has the design fetches the bytes.

import type { DisplayTessellation } from "../kernel/types.js";
import { triangleArea } from "../mesh/display.js";
import { decodeImage, resizeTriangle, type Rgba8 } from "../image/decode.js";
import { linearHex, linearOf, linearRgb, texturesOf, wrapped, type MeshMaterial, type MeshTexture, type TessellationPaint } from "../mesh/paint.js";

/** The widest an image is kept at; a picture an agent takes is rarely wider. */
const MAX_SIDE = 1024;
/** The most one image may take while it is decoded: 8192 by 8192 pixels. */
const MAX_DECODED = 256 * 2 ** 20;

/** A model's image decoded; a larger one than that is refused, as a small file can claim any size. */
export const decodedPaint = (bytes: Uint8Array): Rgba8 => decodeImage(bytes, MAX_DECODED);

/** An image and its halvings, down to one pixel. */
export interface PaintImage {
  readonly levels: readonly Rgba8[];
}

export function paintImage(img: Rgba8): PaintImage {
  const by = Math.min(1, MAX_SIDE / Math.max(img.width, img.height));
  let level = by < 1 ? resizeTriangle(img, Math.max(1, Math.round(img.width * by)), Math.max(1, Math.round(img.height * by))) : img;
  const levels = [level];
  while (level.width > 1 || level.height > 1) levels.push((level = halved(level)));
  return { levels };
}

function halved(a: Rgba8): Rgba8 {
  const width = Math.max(1, a.width >> 1), height = Math.max(1, a.height >> 1), rgba = new Uint8Array(4 * width * height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const x0 = Math.min(a.width - 1, 2 * x), x1 = Math.min(a.width - 1, 2 * x + 1), y0 = Math.min(a.height - 1, 2 * y), y1 = Math.min(a.height - 1, 2 * y + 1);
      for (let k = 0; k < 4; k++)
        rgba[4 * (y * width + x) + k] = (a.rgba[4 * (y0 * a.width + x0) + k]! + a.rgba[4 * (y0 * a.width + x1) + k]! + a.rgba[4 * (y1 * a.width + x0) + k]! + a.rgba[4 * (y1 * a.width + x1) + k]! + 2) >> 2;
    }
  return { width, height, rgba };
}

/** Red, green, blue and alpha (0 to 255) at u, v, between the four nearest pixels of the halving `level`. */
export function sampled(image: PaintImage, t: Pick<MeshTexture, "wrapS" | "wrapT">, u: number, v: number, level = 0): [number, number, number, number] {
  const img = image.levels[Math.max(0, Math.min(image.levels.length - 1, Math.round(level)))]!;
  const x = wrapped(u, t.wrapS) * img.width - 0.5, y = wrapped(v, t.wrapT) * img.height - 0.5;
  const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
  const near = (i: number, n: number, wrap: string) => (wrap === "repeat" ? (i + n) % n : Math.max(0, Math.min(n - 1, i)));
  const xs = [near(x0, img.width, t.wrapS), near(x0 + 1, img.width, t.wrapS)], ys = [near(y0, img.height, t.wrapT), near(y0 + 1, img.height, t.wrapT)];
  const out: [number, number, number, number] = [0, 0, 0, 0];
  for (let j = 0; j < 2; j++)
    for (let i = 0; i < 2; i++) {
      const at = 4 * (ys[j]! * img.width + xs[i]!), w = (i ? fx : 1 - fx) * (j ? fy : 1 - fy);
      for (let k = 0; k < 4; k++) out[k]! += w * img.rgba[at + k]!;
    }
  return out;
}

/** What draws with images asks for them by the mesh asset they are in and their number there. */
export type PaintImages = (asset: string, image: number) => PaintImage | null;

/** The colour image alone: what a view needs that shows a painted surface in plain colours. */
export const colorMaps = (m: MeshMaterial): readonly MeshTexture[] => (m.colorMap ? [m.colorMap] : []);

/** The images loaded so far or loading, and those that cannot be: a WebP or AVIF one, which only a browser reads, among
 *  them. */
export class PaintStore {
  private readonly held = new Map<string, { image: PaintImage | null; readonly loaded: Promise<void> }>();
  constructor(private readonly load: (asset: string, image: number) => Promise<Uint8Array | null>, private readonly decode: (bytes: Uint8Array) => Promise<Rgba8> | Rgba8 = decodedPaint) {}

  readonly get: PaintImages = (asset, image) => this.held.get(`${asset}#${image}`)?.image ?? null;

  /** Loads the images of the paints that `only` names, and drops those of other paints. Answers these paints' images,
   *  which stay with who asked: another `want` meanwhile, for another design, drops them here alone. */
  async want(paints: Iterable<TessellationPaint>, only: (m: MeshMaterial) => readonly MeshTexture[] = texturesOf): Promise<PaintImages> {
    const kept = new Set<string>(), loads: Promise<void>[] = [];
    for (const { asset, materials } of paints) {
      if (!asset) continue;
      for (const m of materials) {
        for (const t of texturesOf(m)) kept.add(`${asset}#${t.image}`);
        for (const t of only(m)) loads.push(this.loaded(asset, t.image));
      }
    }
    for (const key of this.held.keys()) if (!kept.has(key)) this.held.delete(key);
    const mine = new Map(this.held);
    await Promise.all(loads);
    return (asset, image) => mine.get(`${asset}#${image}`)?.image ?? null;
  }

  private loaded(asset: string, image: number): Promise<void> {
    const key = `${asset}#${image}`, known = this.held.get(key);
    if (known) return known.loaded;
    const load = async (): Promise<void> => {
      try {
        const bytes = await this.load(asset, image);
        if (bytes) entry.image = paintImage(await this.decode(bytes));
      } catch {
        // An image that cannot be decoded: its material's plain colour is drawn.
      }
    };
    const entry: { image: PaintImage | null; loaded: Promise<void> } = { image: null, loaded: Promise.resolve() };
    this.held.set(key, entry);
    return (entry.loaded = load());
  }
}

/** The mean colour of a material over triangles (three vertices each), `#rrggbb` in sRGB, and opacity, by what its image
 *  shows on them, weighted by their area, which it gives too. */
export function meanColor(m: MeshMaterial, paint: Pick<TessellationPaint, "asset" | "uvs" | "colors">, images: PaintImages, triangles: Iterable<readonly [number, number, number]>, positions: ArrayLike<number>): { color: string; opacity: number; area: number } {
  const factor = linearRgb(m.color);
  const image = m.colorMap && paint.asset && paint.uvs ? images(paint.asset, m.colorMap.image) : null;
  const level = image ? Math.max(0, image.levels.length - 8) : 0; // 128 pixels a side: the mean of a few
  const sum = [0, 0, 0];
  let area = 0, alpha = 0;
  for (const [a, b, c] of triangles) {
    const w = triangleArea(positions, 3 * a, 3 * b, 3 * c) || 1e-12;
    area += w;
    if (!image && !paint.colors) continue;
    const own = [...factor];
    let through = 1;
    if (image) {
      const at = (k: number) => (paint.uvs![2 * a + k]! + paint.uvs![2 * b + k]! + paint.uvs![2 * c + k]!) / 3;
      const s = sampled(image, m.colorMap!, at(0), at(1), level);
      for (let k = 0; k < 3; k++) own[k]! *= linearOf(s[k]!);
      if (m.blend) through = s[3] / 255;
    }
    if (paint.colors) for (let k = 0; k < 3; k++) own[k]! *= (linearOf(paint.colors[3 * a + k]!) + linearOf(paint.colors[3 * b + k]!) + linearOf(paint.colors[3 * c + k]!)) / 3;
    for (let k = 0; k < 3; k++) sum[k]! += w * own[k]!;
    alpha += w * through;
  }
  if (!area || (!image && !paint.colors)) return { color: m.color, opacity: m.opacity, area };
  return { color: linearHex(sum[0]! / area, sum[1]! / area, sum[2]! / area), opacity: m.opacity * (alpha / area), area };
}

/** A painted body in plain colours, for a view that draws no images: its mean colour, and its faces' own where they
 *  differ. A model of very many patches gets the mean alone: each patch is a draw of its own there. */
export interface PlainPaint {
  readonly color: string;
  readonly opacity: number;
  readonly faces: readonly (readonly [face: number, color: string, opacity: number])[];
}

const MOST_PATCHES = 500;
const plain = new WeakMap<TessellationPaint, { readonly images: readonly (PaintImage | null)[]; readonly made: PlainPaint }>();

export function plainPaint(mesh: Pick<DisplayTessellation, "positions" | "indices" | "faces">, paint: TessellationPaint, images: PaintImages | undefined): PlainPaint {
  const get: PaintImages = images ?? (() => null);
  const used = paint.materials.map((m) => (m.colorMap && paint.asset ? get(paint.asset, m.colorMap.image) : null));
  const known = plain.get(paint);
  if (known && known.images.every((x, i) => x === used[i])) return known.made;
  // To steps of 8 of 255, so faces that look the same are drawn as one.
  const step = (hex: string) => `#${[1, 3, 5].map((i) => Math.min(255, Math.round(parseInt(hex.slice(i, i + 2), 16) / 8) * 8).toString(16).padStart(2, "0")).join("")}`;
  const faces = mesh.faces.map((f, k) => {
    const triangles = function* () {
      for (let i = f.start; i < f.start + f.count; i += 3) yield [mesh.indices[i]!, mesh.indices[i + 1]!, mesh.indices[i + 2]!] as const;
    };
    return meanColor(paint.materials[paint.faceMaterial[k]!]!, paint, get, triangles(), mesh.positions);
  });
  const sum = [0, 0, 0];
  let area = 0, seen = 0;
  for (const f of faces) {
    linearRgb(f.color).forEach((v, j) => (sum[j]! += f.area * v));
    seen += f.area * f.opacity;
    area += f.area;
  }
  const color = area ? linearHex(sum[0]! / area, sum[1]! / area, sum[2]! / area) : (faces[0]?.color ?? "#cccccc"), opacity = area ? seen / area : 1;
  const each = faces.map((f, k) => [k, step(f.color), Math.round(f.opacity * 20) / 20] as const);
  const patches = each.reduce((n, f, i) => n + (i === 0 || f[1] !== each[i - 1]![1] || f[2] !== each[i - 1]![2] ? 1 : 0), 0);
  const made: PlainPaint = { color, opacity, faces: patches > 1 && patches <= MOST_PATCHES ? each : [] };
  plain.set(paint, { images: used, made });
  return made;
}
