// The images of imported materials (src/mesh/paint.ts) as pixels, where they are read without a graphics card: by the
// software renderer (render.ts), and wherever a painted surface must be one colour (the live 3D view, a section's cut
// faces, a 3MF file). Pure: whoever has the design fetches the bytes.

import type { DisplayTessellation } from "../kernel/types.js";
import { decodeImage, resizeTriangle, type Rgba8 } from "../image/decode.js";
import { linearHex, linearOf, texturesOf, wrapped, type MeshMaterial, type MeshTexture, type TessellationPaint } from "../mesh/paint.js";

/** The widest an image is kept at; a picture an agent takes is rarely wider. */
const MAX_SIDE = 1024;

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

/** The images loaded so far, and those that cannot be: a WebP or AVIF one, which only a browser reads, among them. */
export class PaintStore {
  private readonly held = new Map<string, PaintImage | null>();
  constructor(private readonly load: (asset: string, image: number) => Promise<Uint8Array | null>, private readonly decode: (bytes: Uint8Array) => Promise<Rgba8> | Rgba8 = decodeImage) {}

  readonly get: PaintImages = (asset, image) => this.held.get(`${asset}#${image}`) ?? null;

  /** Loads what the paints draw with and drops the rest. */
  async want(paints: Iterable<TessellationPaint>, only: (m: MeshMaterial) => readonly MeshTexture[] = texturesOf): Promise<void> {
    const wanted = new Map<string, [string, number]>();
    for (const p of paints) if (p.asset) for (const m of p.materials) for (const t of only(m)) wanted.set(`${p.asset}#${t.image}`, [p.asset, t.image]);
    for (const key of this.held.keys()) if (!wanted.has(key)) this.held.delete(key);
    for (const [key, [asset, image]] of wanted) {
      if (this.held.has(key)) continue;
      let made: PaintImage | null = null;
      try {
        const bytes = await this.load(asset, image);
        if (bytes) made = paintImage(await this.decode(bytes));
      } catch {
        // An image that cannot be decoded: its material's plain colour is drawn.
      }
      this.held.set(key, made);
    }
  }
}

/** Per face of a painted mesh its mean colour, `#rrggbb` in sRGB, and opacity: the material's, by what its image shows on
 *  the face's triangles. */
export function faceColors(mesh: Pick<DisplayTessellation, "positions" | "indices" | "faces">, paint: TessellationPaint, images: PaintImages): { color: string; opacity: number }[] {
  return mesh.faces.map((f, k) => {
    const m = paint.materials[paint.faceMaterial[k]!]!;
    return meanColor(m, paint, images, function* () {
      for (let i = f.start; i < f.start + f.count; i += 3) yield [mesh.indices[i]!, mesh.indices[i + 1]!, mesh.indices[i + 2]!] as const;
    }(), mesh.positions);
  });
}

/** The mean colour of a material over triangles (three vertices each), weighted by their area. */
export function meanColor(m: MeshMaterial, paint: Pick<TessellationPaint, "asset" | "uvs" | "colors">, images: PaintImages, triangles: Iterable<readonly [number, number, number]>, positions: ArrayLike<number>): { color: string; opacity: number } {
  const factor = [1, 3, 5].map((i) => linearOf(parseInt(m.color.slice(i, i + 2), 16))) as [number, number, number];
  const image = m.colorMap && paint.asset && paint.uvs ? images(paint.asset, m.colorMap.image) : null;
  if (!image && !paint.colors) return { color: m.color, opacity: m.opacity };
  const level = image ? Math.max(0, image.levels.length - 8) : 0; // 128 pixels a side: the mean of a few
  const sum = [0, 0, 0];
  let area = 0, alpha = 0;
  for (const [a, b, c] of triangles) {
    const e = [0, 1, 2].map((k) => positions[3 * b + k]! - positions[3 * a + k]!), g = [0, 1, 2].map((k) => positions[3 * c + k]! - positions[3 * a + k]!);
    const w = Math.hypot(e[1]! * g[2]! - e[2]! * g[1]!, e[2]! * g[0]! - e[0]! * g[2]!, e[0]! * g[1]! - e[1]! * g[0]!) || 1e-12;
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
    area += w;
  }
  return area ? { color: linearHex(sum[0]! / area, sum[1]! / area, sum[2]! / area), opacity: m.opacity * (alpha / area) } : { color: m.color, opacity: m.opacity };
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
  const faces = faceColors(mesh, paint, get);
  const sum = [0, 0, 0, 0];
  let area = 0;
  mesh.faces.forEach((f, k) => {
    let own = 0;
    for (let i = f.start; i < f.start + f.count; i += 3) {
      const [a, b, c] = [0, 1, 2].map((j) => 3 * mesh.indices[i + j]!) as [number, number, number], p = mesh.positions;
      const e = [0, 1, 2].map((j) => p[b + j]! - p[a + j]!), g = [0, 1, 2].map((j) => p[c + j]! - p[a + j]!);
      own += Math.hypot(e[1]! * g[2]! - e[2]! * g[1]!, e[2]! * g[0]! - e[0]! * g[2]!, e[0]! * g[1]! - e[1]! * g[0]!);
    }
    for (let j = 0; j < 3; j++) sum[j]! += own * linearOf(parseInt(faces[k]!.color.slice(1 + 2 * j, 3 + 2 * j), 16));
    sum[3]! += own * faces[k]!.opacity;
    area += own;
  });
  const color = area ? linearHex(sum[0]! / area, sum[1]! / area, sum[2]! / area) : (faces[0]?.color ?? "#cccccc"), opacity = area ? sum[3]! / area : 1;
  const each = faces.map((f, k) => [k, step(f.color), Math.round(f.opacity * 20) / 20] as const);
  const patches = each.reduce((n, f, i) => n + (i === 0 || f[1] !== each[i - 1]![1] || f[2] !== each[i - 1]![2] ? 1 : 0), 0);
  const made: PlainPaint = { color, opacity, faces: patches > 1 && patches <= MOST_PATCHES ? each : [] };
  plain.set(paint, { images: used, made });
  return made;
}
