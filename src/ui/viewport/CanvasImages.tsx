// Canvases in the viewport (ui-egui ref_images.rs and viewport-gpu view.rs `sc_image` at 54dafd856a4c): each visible
// canvas a textured quad on its four corners at its opacity, flipped by its corners (a mirrored image's bottom-left corner
// is on the right, canvas.ts canvasCorners), drawn after the opaque bodies and sketch lines with the depth test on and no
// depth written, so a body in front hides it, a body behind shows through it, and it never hides another canvas. It is
// pushed back a little in depth so a sketch's lines on its plane stay on top, and it is drawn before the other see-through
// things (profile fills, origin planes). An anchored canvas follows a sketch being dragged (its preview's points), and a
// dialog's or a drag's ghost stands in for a canvas while it shows what OK or the release would land. An image whose
// asset is missing is drawn as a hatched placeholder (upstream draws nothing). The selected and hovered canvases get an
// outline. Textures are made once per image drawn (canvases.ts TextureBook) from bytes fetched once per asset. A picture
// on a body's face itself (a decal) is drawn on the part of the face under it alone, hides with its body and in
// Wireframe, and shows whole while it is edited (decalCover.ts, upstream #25562).

import { useThree } from "@react-three/fiber";
import { useEffect, useMemo, useReducer } from "react";
import * as THREE from "three";
import { imageHeader } from "../../image/orientation";
import type { Vec3 } from "../../kernel/types";
import { canvasAssets, useMissingAssets } from "../canvasActions";
import { coverFaces, decalCover, type Cover } from "../decalCover";
import { followCorners, localImageBytes, MAX_TEXTURE_SIDE, TextureBook, useCanvasGhost, type TextureEntry } from "../canvases";
import { useStore } from "../store";
import { FIXED } from "../theme";
import { useCadTokens } from "../theme/hooks";
import { disposeLine, lineSegments } from "./lines";
import type { ViewScene } from "../../view/scene";
import type { DrawnOn, OwnObject } from "./scene";
import { useViewSettings } from "./viewSettings";
import { cutDesign } from "../section/shown";

/** Drawn before the other see-through things (profile fills and origin planes are 0). */
const CANVAS_ORDER = -1;

/** An image's bytes as a texture: decoded by the browser, at most MAX_TEXTURE_SIDE a side, in sRGB. A photo with an EXIF
 *  orientation (#19112) is drawn upright through a 2D canvas, whose drawImage applies it (HTML's `image-orientation:
 *  from-image`), so the texture fits the corners the core shapes by the picture as it shows. */
async function textureOf(bytes: Uint8Array): Promise<THREE.Texture | null> {
  if (typeof document === "undefined" || typeof URL.createObjectURL !== "function") return null;
  const url = URL.createObjectURL(new Blob([bytes as BlobPart]));
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const w = img.naturalWidth, h = img.naturalHeight;
    if (!w || !h) return null;
    const k = Math.min(1, MAX_TEXTURE_SIDE / Math.max(w, h));
    const turned = (imageHeader(bytes)?.orientation ?? 1) !== 1;
    let t: THREE.Texture;
    if (k < 1 || turned) {
      const cv = document.createElement("canvas");
      cv.width = Math.max(1, Math.round(w * k));
      cv.height = Math.max(1, Math.round(h * k));
      cv.getContext("2d")?.drawImage(img, 0, 0, cv.width, cv.height);
      t = new THREE.CanvasTexture(cv);
    } else {
      t = new THREE.Texture(img);
    }
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 4;
    t.needsUpdate = true;
    return t;
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function loadTexture(key: string): Promise<THREE.Texture | null> {
  const bytes = key.startsWith("local:") ? localImageBytes(key) : await canvasAssets.bytes(key);
  return bytes ? textureOf(bytes) : null;
}

/** The placeholder for an image whose asset is missing: hatched, with a line saying so. */
function placeholderTexture(): THREE.Texture | null {
  if (typeof document === "undefined") return null;
  const cv = document.createElement("canvas");
  cv.width = cv.height = 256;
  const g = cv.getContext("2d");
  if (!g) return null;
  g.fillStyle = "rgb(128,128,128)";
  g.fillRect(0, 0, 256, 256);
  g.strokeStyle = "rgb(200,60,60)";
  g.lineWidth = 6;
  for (let i = -256; i < 512; i += 32) {
    g.beginPath();
    g.moveTo(i, 256);
    g.lineTo(i + 256, 0);
    g.stroke();
  }
  g.fillStyle = "rgb(255,255,255)";
  g.font = "bold 26px sans-serif";
  g.textAlign = "center";
  g.fillText("image missing", 128, 136);
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

interface Item {
  readonly key: string;
  readonly image: string;
  readonly corners: readonly [Vec3, Vec3, Vec3, Vec3];
  readonly opacity: number;
  readonly outline: "selected" | "hover" | null;
  /** It lies in a body's face: placed there, or shown under the pointer before the click that places it. */
  readonly onFace?: "placed" | "preview";
  /** A decal's part of its face (decalCover.ts); absent: the whole picture. */
  readonly cover?: Cover;
  /** The bodies a decal's part of a face is on. */
  readonly on?: Omit<DrawnOn, "cut">;
  /** A decal on what a picture of the agent's with its own section leaves of the face. */
  readonly recover?: (s: ViewScene) => Cover;
}

const NOTHING: Cover = { positions: [], uvs: [] };

/** A decal's geometry: the face's triangles under it, each point at its place in the picture. */
function coverGeometry(c: Cover): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute([...c.positions], 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute([...c.uvs], 2));
  return g;
}

/** A decal as one picture of the agent's shows it (agentCanvas.ts), in the look the viewport gives it; null where nothing
 *  of its face is left. */
export function decalForPicture(cover: Cover, material: THREE.Material): OwnObject | null {
  if (!cover.positions.length) return null;
  const geometry = coverGeometry(cover), object = new THREE.Mesh(geometry, material);
  object.renderOrder = CANVAS_ORDER;
  return { object, free: () => geometry.dispose() };
}

export function CanvasImages() {
  const canvases = useStore((s) => s.snapshot?.state.canvases);
  const sketches = useStore((s) => s.preview?.snapshot.sketches ?? s.snapshot?.sketches);
  const selection = useStore((s) => s.selection);
  const hover = useStore((s) => s.hover);
  const ghost = useCanvasGhost((g) => g.ghost);
  const missing = useMissingAssets((m) => m.names);
  const bodies = useStore((s) => s.snapshot?.bodies);
  const meshes = useStore((s) => cutDesign(s).meshes), section = useStore((s) => cutDesign(s).section !== undefined);
  const hidden = useStore((s) => s.hiddenBodies);
  const dialog = useStore((s) => s.dialog);
  const wireframe = useViewSettings((v) => v.visualStyle === 2);
  const invalidate = useThree((s) => s.invalidate);
  const [, bump] = useReducer((n: number) => n + 1, 0);
  const book = useMemo(() => new TextureBook<THREE.Texture>(loadTexture, (t) => t.dispose(), bump), []);
  const placeholder = useMemo(placeholderTexture, []);
  useEffect(() => () => {
    book.clear();
    placeholder?.dispose();
  }, [book, placeholder]);
  // Another design opened (the missing set emptied): images found missing are asked for again.
  useEffect(() => {
    if (missing.size === 0) book.retryMissing();
  }, [missing, book]);

  const items = useMemo((): Item[] => {
    const out: Item[] = [];
    const picked = new Set(selection.flatMap((x) => (x.kind === "canvas" ? [x.id] : [])));
    // The canvas a card is open on: edited, and with Calibrate or Straighten, its points being picked.
    const carded = dialog && "canvas" in dialog && typeof dialog.canvas === "string" ? dialog : null;
    for (const v of canvases ?? []) {
      const g = ghost?.id === v.id ? ghost : null;
      if (!v.visible && !g) continue;
      const opacity = g ? g.opacity : v.opacity;
      const corners = g ? g.corners : followCorners(v, sketches ?? []);
      let cover: Cover | undefined, on: Item["on"], recover: Item["recover"];
      if (v.face) {
        const edited = carded?.canvas === v.id && (carded.kind === "editCanvas" || carded.kind === "calibrateCanvas" || carded.kind === "straightenCanvas");
        const picking = edited && carded.kind !== "editCanvas";
        if (wireframe && !edited) continue;
        if (!picking) {
          const { face, plane } = v;
          const faces = coverFaces(face, plane, bodies ?? [], meshes, hidden), shown = decalCover(corners, faces);
          // Off its face (or its body hidden), nothing of it is drawn, unless it is the one being edited. Where the section
          // on show takes the face, a picture cut otherwise may still show it.
          if (shown.positions.length === 0 && !edited && !section) continue;
          if (shown.positions.length || !edited) (cover = shown), (on = { on: faces.map(({ body: b }) => ({ body: b.name, placement: b.placement ?? 0 })) });
          recover = (s) => (s.snapshot ? decalCover(corners, coverFaces(face, plane, s.snapshot.bodies, s.meshes, s.hiddenBodies)) : NOTHING);
        }
      }
      out.push({
        key: v.id,
        image: v.asset,
        corners,
        opacity,
        outline: cover?.positions.length === 0 ? null : picked.has(v.id) ? "selected" : hover?.kind === "canvas" && hover.id === v.id ? "hover" : null,
        ...(v.face ? { onFace: "placed" as const } : {}),
        ...(cover ? { cover } : {}),
        ...(on ? { on } : {}),
        ...(on && recover ? { recover } : {}),
      });
    }
    if (ghost?.image) out.push({ key: "ghost", image: ghost.image, corners: ghost.corners, opacity: ghost.opacity, outline: "hover", ...(ghost.onFace ? { onFace: "preview" } : {}) });
    return out;
  }, [canvases, sketches, selection, hover, ghost, bodies, meshes, section, hidden, dialog, wireframe]);

  const wanted = [...new Set(items.map((i) => i.image))].sort().join("\n");
  useEffect(() => {
    book.want(wanted ? wanted.split("\n") : []);
    bump();
  }, [wanted, book]);
  useEffect(() => invalidate(), [items, invalidate]);

  return (
    <>
      {items.map((i) => (
        <CanvasQuad key={i.key} item={i} entry={book.get(i.image)} placeholder={placeholder} />
      ))}
    </>
  );
}

function CanvasQuad({ item, entry, placeholder }: { item: Item; entry: TextureEntry<THREE.Texture> | undefined; placeholder: THREE.Texture | null }) {
  const map = entry?.state === "ready" ? entry.texture : entry?.state === "missing" ? placeholder : null;
  const geometry = useMemo(() => {
    const g = item.cover ? coverGeometry(item.cover) : new THREE.BufferGeometry();
    if (!item.cover) {
      g.setAttribute("position", new THREE.Float32BufferAttribute(item.corners.flat(), 3));
      // Bottom-left, bottom-right, top-right, top-left of the image: the image's own corners, mirrored or not.
      g.setAttribute("uv", new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2));
      g.setIndex([0, 1, 2, 0, 2, 3]);
    }
    g.computeBoundingSphere();
    return g;
  }, [item.corners, item.cover]);
  const material = useMemo(
    () =>
      new THREE.MeshBasicMaterial({
        transparent: true,
        side: THREE.DoubleSide,
        depthWrite: false,
        depthFunc: THREE.LessEqualDepth,
        // Behind the lines on its plane: they win the depth test where they are drawn.
        polygonOffset: true,
        polygonOffsetFactor: 1,
        polygonOffsetUnits: 4,
        toneMapped: false,
      }),
    [],
  );
  const { onFace } = item;
  useEffect(() => {
    material.map = map;
    material.opacity = item.opacity;
    // A decal lies in its face, which is pushed back by its slope too (materials.ts): by less than that, or the face wins
    // over parts of it, more the steeper it is seen. By some, as the face's edges draw on top of it. The face under the
    // pointer is lit, pulled forward (scene.tsx FaceHighlight): the preview goes before that.
    material.polygonOffsetFactor = onFace === "preview" ? -2 : onFace ? 0.5 : 1;
    material.polygonOffsetUnits = onFace === "preview" ? -16 : 4;
    material.needsUpdate = true;
  }, [material, map, item.opacity, onFace]);
  const cadTokens = useCadTokens();
  const outline = useMemo(() => {
    if (!item.outline) return null;
    const [a, b, c, d] = item.corners;
    const pos = [a, b, b, c, c, d, d, a].flat();
    const l = item.outline === "selected" ? lineSegments(pos, { color: FIXED.sel_edge, width: 2, depthTest: false }) : lineSegments(pos, { color: cadTokens.accent, width: 1.5, depthTest: false });
    l.renderOrder = 9;
    return l;
  }, [item.corners, item.outline, cadTokens.accent]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  useEffect(() => () => material.dispose(), [material]);
  useEffect(() => () => void (outline && disposeLine(outline)), [outline]);
  return (
    <>
      {map && <mesh geometry={geometry} material={material} renderOrder={CANVAS_ORDER} userData={item.on ? ({ ...item.on, ...(item.recover ? { cut: (s) => decalForPicture(item.recover!(s), material) } : {}) } satisfies DrawnOn) : {}} />}
      {outline && <primitive object={outline} />}
    </>
  );
}
