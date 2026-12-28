// What reads and exports say of the materials an imported mesh came with (src/mesh/paint.ts; the extensions plan's
// "Imported materials", decision 69): the materials themselves for an agent, and one plain colour each for a file format
// that holds no images (3MF).

import type { TriMesh } from "../mesh/trimesh.js";
import type { MeshMaterial } from "../mesh/paint.js";
import { decodeModelImage } from "../image/decode.js";
import { gltfImage } from "../mesh/read/gltfFile.js";
import { meanColor, paintImage, type PaintImage, type PaintImages } from "../view/paintTextures.js";

/** A material as appearance.list answers it. */
export interface ImportedMaterial {
  readonly name: string;
  readonly color: string;
  readonly opacity: number;
  readonly metalness: number;
  readonly roughness: number;
  readonly images: ("color" | "normal" | "surface" | "emissive" | "occlusion")[];
  readonly triangles: number;
}

const imagesOf = (m: MeshMaterial): ImportedMaterial["images"] => [
  ...(m.colorMap ? (["color"] as const) : []),
  ...(m.normalMap ? (["normal"] as const) : []),
  ...(m.surfaceMap ? (["surface"] as const) : []),
  ...(m.emissiveMap ? (["emissive"] as const) : []),
  ...(m.occlusionMap ? (["occlusion"] as const) : []),
];

/** The materials the mesh's triangles have, in the file's order. */
export function importedMaterials(mesh: TriMesh): ImportedMaterial[] {
  const paint = mesh.paint;
  if (!paint) return [];
  const triangles = new Array<number>(paint.materials.length).fill(0);
  for (const m of paint.materialOf) triangles[m]!++;
  return paint.materials.flatMap((m, k) => (triangles[k] ? [{ name: m.name, color: m.color, opacity: m.opacity, metalness: m.metallic, roughness: m.roughness, images: imagesOf(m), triangles: triangles[k]! }] : []));
}

/** The images of the design's mesh assets, each decoded once; null for one only a browser decodes. `asset` gives an asset's
 *  bytes. */
export function assetImages(asset: (name: string) => Uint8Array | undefined): PaintImages {
  const held = new Map<string, PaintImage | null>();
  return (name, index) => {
    const key = `${name}#${index}`;
    let made = held.get(key);
    if (made === undefined) {
      made = null;
      try {
        const bytes = asset(name), found = bytes && gltfImage(bytes, index);
        if (found) made = paintImage(decodeModelImage(found.bytes));
      } catch {
        // Not an image this decodes.
      }
      held.set(key, made);
    }
    return made;
  };
}

/** Each material as one colour, the mean of what its image shows on its triangles, and each triangle's place in that list.
 *  A material whose image is not among `images` keeps its own colour. */
export function meanLooks(mesh: TriMesh, images: PaintImages): { readonly looks: readonly { readonly color: string; readonly opacity: number }[]; readonly of: Uint32Array } | null {
  const paint = mesh.paint;
  if (!paint) return null;
  const mine: number[][] = paint.materials.map(() => []);
  paint.materialOf.forEach((m, t) => mine[m]!.push(t));
  // A vertex per corner, as the paint holds its values.
  const positions = new Float64Array(3 * mesh.indices.length);
  for (let i = 0; i < mesh.indices.length; i++) for (let a = 0; a < 3; a++) positions[3 * i + a] = mesh.positions[3 * mesh.indices[i]! + a]!;
  const looks: { color: string; opacity: number }[] = [], place = new Map<number, number>();
  paint.materials.forEach((m, k) => {
    if (!mine[k]!.length) return;
    place.set(k, looks.length);
    looks.push(meanColor(m, paint, images, (function* () {
      for (const t of mine[k]!) yield [3 * t, 3 * t + 1, 3 * t + 2] as const;
    })(), positions));
  });
  return { looks, of: Uint32Array.from(paint.materialOf, (m) => place.get(m)!) };
}
