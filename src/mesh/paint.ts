// The materials a mesh came with from its file (docs/plans/2026-11-18-extensions-mesh-assemblies.md, "Imported
// materials", decisions 69 to 72): what a glTF's material says in the parts NuoCAD draws, which triangle has which, and
// where each triangle's corners lie on the images. An imported mesh alone has them: a look the design gives (decision
// 60) stays a colour, an opacity and a name. The mesh carries them through the weld, a turned triangle, a move and a
// mirror (trimesh.ts), so a copy, a pattern or a mirrored body keeps what it was painted with. Pure: no kernel, no DOM.

import type { Look } from "../ops/appearance.js";

export type TextureWrap = "repeat" | "mirror" | "clamp";

/** An image of the mesh's file, by its number in the file (glTF `images`), and how it goes on past its edges. */
export interface MeshTexture {
  readonly image: number;
  readonly wrapS: TextureWrap;
  readonly wrapT: TextureWrap;
}

export interface MeshMaterial {
  /** Its name in the file, or `Material <n>`. */
  readonly name: string;
  /** `#rrggbb` in sRGB; multiplies the colour image, as glTF's base colour factor does. */
  readonly color: string;
  /** 0 (clear) to 1. */
  readonly opacity: number;
  /** 0 (plastic, wood, paint) to 1 (bare metal). */
  readonly metallic: number;
  /** 0 (a mirror) to 1 (chalk). */
  readonly roughness: number;
  /** What it gives off by itself, `#rrggbb` in sRGB; absent: nothing. */
  readonly emissive?: string;
  /** Drawn in its own colour, without light (KHR_materials_unlit). */
  readonly unlit?: true;
  /** The colour image's alpha: below this it is not there (`alphaMode` MASK). Without it, `blend` says the alpha shows
   *  what is behind; with neither the image's alpha is ignored, as glTF says of an opaque material. */
  readonly alphaCutoff?: number;
  readonly blend?: true;
  readonly colorMap?: MeshTexture;
  /** Bumps and scratches, tangent space, `scale` times as steep. */
  readonly normalMap?: MeshTexture & { readonly scale: number };
  /** Roughness in green and metalness in blue, each multiplying the value above. */
  readonly surfaceMap?: MeshTexture;
  readonly emissiveMap?: MeshTexture;
  /** How far light reaches into corners, in red. */
  readonly occlusionMap?: MeshTexture & { readonly strength: number };
}

export interface MeshPaint {
  /** The mesh asset the images are in (`assets/<sha256>.glb`); absent while the file is no asset yet (a preview). */
  readonly asset?: string;
  readonly materials: readonly MeshMaterial[];
  /** Per triangle: its material. */
  readonly materialOf: Uint32Array;
  /** Per triangle corner: u and v on the images, v downwards from the top (glTF's); absent without images. */
  readonly uvs?: Float32Array;
  /** Per triangle corner: red, green and blue in sRGB, multiplying the material's colour; absent without any. */
  readonly colors?: Uint8Array;
}

/** A paint as a display tessellation has it: a material per face and the corners' values per vertex. */
export interface TessellationPaint {
  readonly asset?: string;
  readonly materials: readonly MeshMaterial[];
  /** Per face of the tessellation: its material. */
  readonly faceMaterial: Uint32Array;
  /** Two per vertex. */
  readonly uvs?: Float32Array;
  /** Three per vertex, sRGB. */
  readonly colors?: Uint8Array;
}

/** The paint a body shows: its file's, while no look the design gives covers it (BodyLookView.given); null: none. */
export function shownPaint(mesh: { readonly paint?: TessellationPaint }, looks: { readonly given?: true } | undefined): TessellationPaint | null {
  return mesh.paint && !looks?.given ? mesh.paint : null;
}

/** glTF's material of a primitive that names none: white, and its default metalness of 1 taken as 0, as viewers show it. */
export const PLAIN_MATERIAL: MeshMaterial = { name: "Material", color: "#ffffff", opacity: 1, metallic: 0, roughness: 1 };

/** The images a material draws with. */
export function texturesOf(m: MeshMaterial): MeshTexture[] {
  return [m.colorMap, m.normalMap, m.surfaceMap, m.emissiveMap, m.occlusionMap].filter((t): t is MeshTexture => t !== undefined);
}

/** The triangles of `paint` that `kept` lists, in that order (the weld drops those that collapsed). */
export function keepTriangles(paint: MeshPaint, kept: ArrayLike<number>): MeshPaint {
  const materialOf = new Uint32Array(kept.length);
  const uvs = paint.uvs && new Float32Array(6 * kept.length), colors = paint.colors && new Uint8Array(9 * kept.length);
  for (let i = 0; i < kept.length; i++) {
    const t = kept[i]!;
    materialOf[i] = paint.materialOf[t]!;
    if (uvs) for (let k = 0; k < 6; k++) uvs[6 * i + k] = paint.uvs![6 * t + k]!;
    if (colors) for (let k = 0; k < 9; k++) colors[9 * i + k] = paint.colors![9 * t + k]!;
  }
  return { ...paint, materialOf, ...(uvs ? { uvs } : {}), ...(colors ? { colors } : {}) };
}

/** `paint` with the second and third corners swapped on each triangle `turned` says was turned round. */
export function turnCorners(paint: MeshPaint, turned: (triangle: number) => boolean): MeshPaint {
  if (!paint.uvs && !paint.colors) return paint;
  const swap = <T extends Float32Array | Uint8Array>(from: T, width: number): T => {
    const out = from.slice() as T;
    for (let t = 0; t < paint.materialOf.length; t++) {
      if (!turned(t)) continue;
      for (let k = 0; k < width; k++) {
        out[3 * width * t + width + k] = from[3 * width * t + 2 * width + k]!;
        out[3 * width * t + 2 * width + k] = from[3 * width * t + width + k]!;
      }
    }
    return out;
  };
  return { ...paint, ...(paint.uvs ? { uvs: swap(paint.uvs, 2) } : {}), ...(paint.colors ? { colors: swap(paint.colors, 3) } : {}) };
}

/** The look a body shows where a material can only be a colour (STEP, the looks agents read): a mesh all of one material
 *  without a colour image or vertex colours. Null for any other: meanColor (paintTextures.ts) works those out from the
 *  images. */
export function plainLook(paint: MeshPaint): Look | null {
  const [m] = paint.materials;
  return paint.materials.length === 1 && m && !m.colorMap && !paint.colors ? { name: lookName(m.name), color: m.color, opacity: m.opacity } : null;
}

/** A material's name as a look may be labelled (appearance.ts isLabel): without control characters, at most 128. */
export function lookName(name: string): string {
  return [...name.replace(/\p{Cc}/gu, " ").trim()].slice(0, 128).join("") || "Material";
}

/** A linear colour value, 0 to 1, as an sRGB byte. */
export function srgbByte(linear: number): number {
  const v = Math.max(0, Math.min(1, linear));
  return Math.round(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055));
}

/** An sRGB byte as a linear value, 0 to 1. */
export function linearOf(byte: number): number {
  const v = byte / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

/** The linear values, 0 to 1, of `#rrggbb` in sRGB. */
export function linearRgb(hex: string): [number, number, number] {
  return [1, 3, 5].map((i) => linearOf(parseInt(hex.slice(i, i + 2), 16))) as [number, number, number];
}

/** `#rrggbb` of a linear colour. */
export function linearHex(r: number, g: number, b: number): string {
  return `#${[r, g, b].map((v) => srgbByte(v).toString(16).padStart(2, "0")).join("")}`;
}

/** Where `v` lies on an image that goes on as `wrap` says, 0 to 1. */
export function wrapped(v: number, wrap: TextureWrap): number {
  if (!Number.isFinite(v)) return 0;
  if (wrap === "clamp") return Math.max(0, Math.min(1, v));
  if (wrap === "repeat") return v - Math.floor(v);
  const t = v - 2 * Math.floor(v / 2);
  return t <= 1 ? t : 2 - t;
}
