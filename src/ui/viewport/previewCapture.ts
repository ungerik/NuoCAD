// The picture of the design a Save keeps as preview.png (docs/plans/2026-12-21-file-storage.md, Decision D5): the visible
// bodies alone, from a camera, drawn by the mounted viewport or, without one, by the software renderer. The Save dialog's
// live view (PreviewViewport.tsx) and a plain Save (src/ui/storage.ts) take it the same way.

import type { DisplayTessellation } from "../../kernel/types";
import { encodeMaxPng, recompressPngMax } from "../../project/png";
import type { Snapshot } from "../../runtime/protocol";
import { THUMB_HEIGHT, THUMB_WIDTH } from "../../runtime/thumbnail";
import { renderScene } from "../../view/render";
import { sceneOfSnapshot, type ViewScene } from "../../view/scene";
import { paintPixels, paintsReady, texturesReady } from "../paints";
import { useStore } from "../store";
import { agentCanvasReady, drawModel } from "./agentCanvas";
import type { OrbitCamera } from "./camera";

/** Builds a clean software `ViewScene` of all visible bodies (with appearances, no sketches/chrome). */
export function softwareScene(): ViewScene | null {
  const s = useStore.getState();
  if (!s.snapshot) return null;
  const visibleBodies = s.snapshot.bodies.filter((b) => !s.hiddenBodies.has(b.name));
  if (visibleBodies.length === 0) return null;
  const meshes: Record<string, DisplayTessellation> = {};
  for (const b of visibleBodies) {
    const m = s.meshes.get(b.meshId);
    if (m) meshes[b.meshId] = m;
  }
  if (Object.keys(meshes).length === 0) return null;
  const snap: Snapshot = { ...s.snapshot, bodies: visibleBodies, sketches: [], meshes };
  return { ...sceneOfSnapshot(snap), textures: paintPixels.get };
}

async function canvasToPngBytes(canvas: HTMLCanvasElement): Promise<Uint8Array | null> {
  // Prefer direct RGBA pixel read + encodeMaxPng (adaptive row filters + RGB stripping + zlib level 9) over
  // canvas.toBlob("image/png"), which uses fast/weak zlib compression in browsers.
  const ctx = canvas.getContext("2d");
  if (ctx && typeof ctx.getImageData === "function" && canvas.width > 0 && canvas.height > 0) {
    try {
      const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
      return encodeMaxPng(new Uint8Array(img.data.buffer, img.data.byteOffset, img.data.byteLength), canvas.width, canvas.height);
    } catch {
      // Fall through to toBlob
    }
  }
  if (typeof canvas.toBlob === "function") {
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    if (blob) return recompressPngMax(new Uint8Array(await blob.arrayBuffer()));
  }
  return null;
}

/** The longest a Save's preview waits for its images: the file picker opens only within seconds of the click. */
export const SAVE_TEXTURES_MS = 700;

/** The design as `cam` sees it, as max-compressed PNG bytes; null when nothing is on show, it can't be drawn or another
 *  design was opened while its images loaded, for `texturesMs` at most. */
export async function capturePreview(cam: OrbitCamera, width = THUMB_WIDTH, height = THUMB_HEIGHT, texturesMs = SAVE_TEXTURES_MS): Promise<Uint8Array | null> {
  const design = useStore.getState().designs, left = () => useStore.getState().designs !== design;
  if (agentCanvasReady()) {
    await texturesReady(texturesMs);
    if (left()) return null;
    try {
      const drawn = drawModel(cam, { width, height, grid: false, axes: false, ids: null, cleanModel: true });
      const bytes = await canvasToPngBytes(drawn.canvas);
      if (bytes && bytes.length > 0) return bytes;
    } catch {
      // Fall through to software renderer
    }
  }
  await paintsReady(texturesMs);
  if (left()) return null;
  const scene = softwareScene();
  if (!scene) return null;
  const { img } = renderScene(scene, cam, width, height, null, { grid: false, axes: false });
  return encodeMaxPng(img.data, width, height);
}
