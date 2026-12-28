// The images of imported materials in the app (docs/plans/2026-11-18-extensions-mesh-assemblies.md, "Imported
// materials"): fetched from the runtime once per image and kept while a mesh on show is painted with it, as textures for
// the viewport and as pixels for what is drawn or averaged without the graphics card (a section's cut faces, the live 3D
// view, the picture a Save takes where there is no WebGL). The browser decodes them, WebP and AVIF too.

import * as THREE from "three";
import { useEffect } from "react";
import { create } from "zustand";
import type { DisplayTessellation } from "../kernel/types";
import type { Rgba8 } from "../image/decode";
import { shownPaint, texturesOf, type MeshTexture, type TessellationPaint, type TextureWrap } from "../mesh/paint";
import type { BodyView } from "../runtime/protocol";
import { colorMaps, PaintStore, plainPaint } from "../view/paintTextures";
import { MAX_TEXTURE_SIDE, TextureBook } from "./canvases";
import { useStore } from "./store";

/** Counts the images that arrived: what draws with them looks again. */
export const usePaints = create<{ arrived: number }>(() => ({ arrived: 0 }));
const arrived = () => usePaints.setState((s) => ({ arrived: s.arrived + 1 }));

const imageBytes = async (asset: string, image: number): Promise<Uint8Array | null> => {
  const r = await useStore.getState().assetImage(asset, image);
  return r.ok ? r.value : null;
};

/** An image at most `side` pixels wide and high, its numbers as they are in the file; null where nothing decodes one. */
async function bitmapOf(bytes: Uint8Array, side: number): Promise<ImageBitmap | null> {
  if (typeof createImageBitmap !== "function") return null;
  const asIs = { premultiplyAlpha: "none", colorSpaceConversion: "none" } as const;
  const img = await createImageBitmap(new Blob([bytes as BlobPart]), asIs);
  const by = side / Math.max(img.width, img.height);
  if (by >= 1) return img;
  const small = await createImageBitmap(img, { resizeWidth: Math.max(1, Math.round(img.width * by)), resizeHeight: Math.max(1, Math.round(img.height * by)), resizeQuality: "high", ...asIs });
  img.close();
  return small;
}

async function pixelsOf(bytes: Uint8Array): Promise<Rgba8> {
  const img = typeof document === "undefined" ? null : await bitmapOf(bytes, 512);
  if (!img) throw new Error("nothing to decode with");
  const { width, height } = img, canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx?.drawImage(img, 0, 0);
  img.close();
  if (!ctx) throw new Error("no canvas to decode with");
  const { data } = ctx.getImageData(0, 0, width, height);
  return { width, height, rgba: new Uint8Array(data.buffer, data.byteOffset, data.byteLength) };
}

/** The images' pixels, for what draws no textures. */
export const paintPixels = new PaintStore(imageBytes, pixelsOf);

const WRAPS: Record<TextureWrap, THREE.Wrapping> = { repeat: THREE.RepeatWrapping, mirror: THREE.MirroredRepeatWrapping, clamp: THREE.ClampToEdgeWrapping };
const keyOf = (asset: string, t: MeshTexture) => `${asset}#${t.image}#${t.wrapS}#${t.wrapT}`;

async function load(key: string): Promise<THREE.Texture | null> {
  const [asset, image, wrapS, wrapT] = key.split("#") as [string, string, TextureWrap, TextureWrap];
  const bytes = await imageBytes(asset, Number(image));
  const img = bytes && (await bitmapOf(bytes, MAX_TEXTURE_SIDE));
  if (!img) return null;
  const t = new THREE.Texture(img);
  // The numbers as they are: the shader makes light of the colours itself, and a normal is none.
  t.colorSpace = THREE.NoColorSpace;
  t.flipY = false;
  t.premultiplyAlpha = false;
  t.wrapS = WRAPS[wrapS];
  t.wrapT = WRAPS[wrapT];
  t.anisotropy = 8;
  t.needsUpdate = true;
  return t;
}

const textures = new TextureBook<THREE.Texture>(
  load,
  (t) => {
    (t.image as ImageBitmap | null)?.close?.();
    t.dispose();
  },
  arrived,
);

/** Which texture an image of a paint has by now (materials.ts TextureFor). */
export const textureFor = (paint: TessellationPaint) => (t: MeshTexture): THREE.Texture | null => {
  const e = paint.asset ? textures.get(keyOf(paint.asset, t)) : undefined;
  return e?.state === "ready" ? e.texture : null;
};

/** Which of a paint's images are there: changes as one arrives. */
export function texturesThere(paint: TessellationPaint): string {
  const there = textureFor(paint);
  return paint.materials.map((m) => texturesOf(m).map((t) => (there(t) ? 1 : 0)).join("")).join(" ");
}

/** The paints the bodies on show wear, the open preview's among them. */
function shownPaints(s: Pick<ReturnType<typeof useStore.getState>, "snapshot" | "meshes" | "preview">): TessellationPaint[] {
  const out = new Set<TessellationPaint>();
  const add = (bodies: readonly BodyView[] | undefined, meshes: ReadonlyMap<string, DisplayTessellation>) => {
    for (const b of bodies ?? []) {
      const m = meshes.get(b.meshId) ?? s.meshes.get(b.meshId), p = m && shownPaint(m, b.looks);
      if (p?.asset) out.add(p);
    }
  };
  add(s.snapshot?.bodies, s.meshes);
  add(s.preview?.snapshot.bodies, s.preview?.meshes ?? s.meshes);
  return [...out];
}

/** Loads the pixels of what is on show, for a view that draws no textures; at once when they are there. `ms`: the longest
 *  to wait for them. */
export async function paintsReady(ms?: number): Promise<void> {
  const loaded = paintPixels.want(shownPaints(useStore.getState()), colorMaps);
  await (ms === undefined ? loaded : Promise.race([loaded, new Promise((resolve) => setTimeout(resolve, ms))]));
}

const wantTextures = (paints: readonly TessellationPaint[]) => textures.want(paints.flatMap((p) => p.materials.flatMap((m) => texturesOf(m).map((t) => keyOf(p.asset!, t)))));

/** The longest a picture waits for its images. */
export const TEXTURES_MS = 5000;

/** Whether the viewport draws the bodies on show with their images, waiting for those still loading: a picture taken right
 *  after an import would show plain colours otherwise. */
export async function texturesReady(ms = TEXTURES_MS): Promise<boolean> {
  const loading = () => (wantTextures(shownPaints(useStore.getState())), textures.loading());
  let left: Promise<unknown> | null = loading();
  if (!left) return true;
  let timer: ReturnType<typeof setTimeout> | undefined, late = false;
  const end = new Promise<void>((resolve) => (timer = setTimeout(() => resolve(void (late = true)), ms)));
  // What is on show may change meanwhile, to a body with images of its own.
  for (; left && !late; left = loading()) await Promise.race([left, end]);
  clearTimeout(timer);
  // React puts them into the scene; a hidden tab draws no frame to wait for.
  await new Promise((resolve) => setTimeout(resolve, 50));
  return !loading();
}

/** Keeps the images of the bodies on show loaded while the viewport is mounted. */
export function PaintImages(): null {
  const snapshot = useStore((s) => s.snapshot), meshes = useStore((s) => s.meshes), preview = useStore((s) => s.preview);
  useEffect(() => {
    const paints = shownPaints({ snapshot, meshes, preview });
    wantTextures(paints);
    // The pixels are loaded by what needs them; those of what is gone go.
    void paintPixels.want(paints, () => []);
  }, [snapshot, meshes, preview]);
  useEffect(() => () => textures.clear(), []);
  return null;
}

/** The one colour a painted body has where it shows none of its images (a section's cut faces, a hovered face): the mean
 *  of the whole or of a face. Null for a body without a paint on show. */
export function paintColor(view: BodyView, mesh: DisplayTessellation | undefined, face?: number): string | null {
  const paint = mesh && shownPaint(mesh, view.looks);
  if (!paint) return null;
  const plain = plainPaint(mesh, paint, paintPixels.get);
  return (face !== undefined ? plain.faces[face]?.[1] : undefined) ?? plain.color;
}

/** paintColor for a component: loads the pixels it is worked out from, and gives the new colour as they arrive. Without a
 *  `mesh`: null. */
export function usePaintColor(view: BodyView, mesh: DisplayTessellation | undefined, face?: number): string | null {
  const color = usePaints(() => paintColor(view, mesh, face));
  const painted = color !== null;
  useEffect(() => {
    if (painted) void paintsReady().then(arrived);
  }, [painted, mesh]);
  return color;
}
