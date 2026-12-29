// Canvases in the app (docs/plans/2026-12-13-plan-scans.md, P4): the maths behind drawing, picking, dragging and the
// Calibrate and Straighten picks, the asset bytes each image is drawn from, and the bookkeeping of its texture. Ported in
// spirit from ui-egui ref_images.rs (what is drawn), browser_canvas.rs (the point picks: a click on the image, within 5%
// of its edges, as a point on the canvas's plane in mm) and the core's own transitions (src/ops/canvasops.ts), which the
// dialogs run on a copy of the canvas to preview what OK lands: a canvas step is pure maths, so the preview is exact.
//
// Where NuoCAD differs from upstream (each a request of the P4 step): a canvas is picked and dragged in the viewport
// (upstream has no viewport hit for canvases); a pick snaps to a sketch point on the canvas's plane within 8 px
// (upstream takes the raw click); an image whose asset is missing is drawn as a placeholder (upstream draws nothing).
// Pure apart from the small stores and the asset cache at the end; tests/ui-canvases.test.ts tests it.

import { create } from "zustand";
import type { Frame, Vec2, Vec3 } from "../kernel/types";
import type { SketchView } from "../ops/cadops";
import { anchorFrame, canvasCorners, type CanvasState, type CanvasView } from "../ops/canvas";
import { cloneCanvas, runCanvasStep, type CanvasCommand } from "../ops/canvasops";
import { asModel } from "../sketch/geom";
import { toLocal, toWorld } from "../geom/frame";
import { dot } from "../geom/vec3";

/** How far outside its image a click still lands on a canvas, as a share of its width and height (upstream 5%). */
export const PICK_MARGIN = 0.05;
/** How near (px) a pick must be to a sketch point to take it. */
export const SNAP_PX = 8;
/** The longest side (px) an image is drawn at (upstream ref_images.rs decodes at most 2048 px a side). */
export const MAX_TEXTURE_SIDE = 2048;

/** Upstream's refusals, as its menu and card say them (browser.rs:3587-3600). */
export const LOCKED_TIP = "The canvas is locked. Unlock it first.";
export const ANCHORED_TIP = "The canvas follows points of a sketch. Change that sketch instead.";

/** A canvas view as the core's state, its angle back in radians: what the core's transitions run on. */
export function stateOf(v: CanvasView): CanvasState {
  return {
    id: v.id,
    name: v.name,
    asset: v.asset,
    format: v.format,
    pixels: [v.pixels[0], v.pixels[1]],
    orientation: v.orientation ?? 1,
    frame: v.plane,
    center: [v.center[0], v.center[1]],
    width: v.width,
    angle: (v.angle * Math.PI) / 180,
    opacity: v.opacity,
    flip: v.flip,
    visible: v.visible,
    locked: v.locked,
    anchor: v.anchor ? { ...v.anchor } : null,
  };
}

/** A canvas's world corners (bottom-left, bottom-right, top-right, top-left of its image) from its own placement. */
export function placedCorners(c: Pick<CanvasState, "frame" | "center" | "width" | "angle" | "flip" | "pixels"> & { readonly orientation?: number }): [Vec3, Vec3, Vec3, Vec3] {
  return canvasCorners(c).map((p) => toWorld(c.frame, p)) as [Vec3, Vec3, Vec3, Vec3];
}

/** What a canvas command would leave of a canvas (the core's own transition run on a copy): its state and the corners it
 *  would be drawn at, or the core's refusal. An anchored canvas keeps the corners its sketch gives it. */
export function previewStep(v: CanvasView, command: Exclude<CanvasCommand, "canvas.insert" | "canvas.frame_sketch" | "canvas.delete">, params: Readonly<Record<string, unknown>>): { readonly state: CanvasState; readonly corners: readonly [Vec3, Vec3, Vec3, Vec3] } | { readonly error: string } {
  const c = cloneCanvas(stateOf(v));
  const done = runCanvasStep(command, v.id, { ...params, canvas: v.id }, undefined, new Map([[v.id, c]]));
  if ("error" in done) return { error: done.error };
  const stillAnchored = c.anchor !== null && v.anchored && JSON.stringify(c.anchor) === JSON.stringify(v.anchor);
  return { state: c, corners: stillAnchored ? v.corners : placedCorners(c) };
}

/** Why a canvas's placement cannot change (upstream's disabled reasons), or null: locked first, then anchored. */
export function placementRefusal(v: Pick<CanvasView, "locked" | "anchor">): string | null {
  return v.locked ? LOCKED_TIP : v.anchor ? ANCHORED_TIP : null;
}

// ---- rays, planes and hits ------------------------------------------------------------------------------------------

/** A view ray: from `origin` along `direction`. */
export interface Ray3 {
  readonly origin: Vec3;
  readonly direction: Vec3;
}

/** Where a ray meets a plane, and how far along it (t ≥ 0 in front of the origin); null when it runs along the plane. */
export function rayOnPlane(ray: Ray3, f: Frame): { readonly at: Vec3; readonly t: number } | null {
  const denom = dot(f.normal, ray.direction);
  if (Math.abs(denom) < 1e-12) return null;
  const t = (dot(f.normal, f.origin) - dot(f.normal, ray.origin)) / denom;
  return { at: [ray.origin[0] + ray.direction[0] * t, ray.origin[1] + ray.direction[1] * t, ray.origin[2] + ray.direction[2] * t], t };
}

/** Where a point of a canvas's plane lies on its image: u along the bottom edge, v up the left one, 0 to 1 inside. */
export function imageUv(corners: readonly [Vec3, Vec3, Vec3, Vec3], f: Frame, at: Vec3): Vec2 | null {
  const [bl, br, , tl] = corners.map((c) => toLocal(f, c)) as [Vec2, Vec2, Vec2, Vec2];
  const p = toLocal(f, at);
  const e1: Vec2 = [br[0] - bl[0], br[1] - bl[1]], e2: Vec2 = [tl[0] - bl[0], tl[1] - bl[1]], d: Vec2 = [p[0] - bl[0], p[1] - bl[1]];
  const det = e1[0] * e2[1] - e1[1] * e2[0];
  if (Math.abs(det) < 1e-18) return null;
  return [(d[0] * e2[1] - d[1] * e2[0]) / det, (e1[0] * d[1] - e1[1] * d[0]) / det];
}

/** A click on a canvas: where the ray meets its image (within `margin` of its edges), as a world point, a point on the
 *  canvas's plane (mm, the coordinates canvas.calibrate, .straighten and .edit's `center` take), its place on the image
 *  and its depth along the ray; null when the ray misses it. */
export interface CanvasHit {
  readonly id: string;
  readonly world: Vec3;
  readonly local: Vec2;
  readonly uv: Vec2;
  readonly t: number;
}

export function canvasHit(v: Pick<CanvasView, "id" | "frame" | "plane" | "corners">, ray: Ray3, margin = 0): CanvasHit | null {
  const on = rayOnPlane(ray, v.frame);
  if (!on || on.t < 0) return null;
  const uv = imageUv(v.corners, v.frame, on.at);
  if (!uv || uv[0] < -margin || uv[0] > 1 + margin || uv[1] < -margin || uv[1] > 1 + margin) return null;
  return { id: v.id, world: on.at, local: toLocal(v.plane, on.at), uv, t: on.t };
}

/** The nearest visible canvas a ray hits (the front one where they overlap), or null. `hidden` says which don't count where
 *  the ray hits them. */
export function canvasUnder(canvases: readonly CanvasView[], ray: Ray3, hidden: (v: CanvasView, at: Vec3) => boolean = () => false): CanvasHit | null {
  let best: CanvasHit | null = null;
  for (const v of canvases) {
    if (!v.visible) continue;
    const h = canvasHit(v, ray);
    if (h && (!best || h.t < best.t) && !hidden(v, h.world)) best = h;
  }
  return best;
}

/** The centre a drag moves a canvas to: its centre when the press was at `from`, moved as far as the pointer went (both
 *  points on its plane, mm). */
export function draggedCenter(center: Vec2, from: Vec2, to: Vec2): Vec2 {
  return [center[0] + to[0] - from[0], center[1] + to[1] - from[1]];
}

/** Rounds a dragged coordinate to a step that reads well at this zoom (a tenth of the grid's minor step, at least 1 µm),
 *  so canvas.edit records 12.3 rather than 12.3000000017. */
export function roundTo(v: number, step: number): number {
  const s = Math.max(step, 1e-3);
  const digits = Math.max(0, Math.ceil(-Math.log10(s)));
  return Number((Math.round(v / s) * s).toFixed(Math.min(digits, 9)));
}

// ---- snapping a pick to a sketch point ------------------------------------------------------------------------------

/** A sketch point a pick may snap to: where it is in the world and on screen. */
export interface SnapCandidate {
  readonly world: Vec3;
  readonly screen: { readonly x: number; readonly y: number } | null;
  readonly label: string;
}

/** The sketch points that lie on a canvas's plane (within a micrometre-scale tolerance), as snap candidates. */
export function pointsOnPlane(sketches: readonly SketchView[], plane: Frame, screen: (w: Vec3) => { x: number; y: number } | null): SnapCandidate[] {
  const out: SnapCandidate[] = [];
  for (const sk of sketches) {
    for (const p of sk.points) {
      const w = toWorld(sk.frame, p.pos);
      const off = dot(plane.normal, [w[0] - plane.origin[0], w[1] - plane.origin[1], w[2] - plane.origin[2]]);
      if (Math.abs(off) > 1e-6 * (1 + Math.hypot(...w))) continue;
      out.push({ world: w, screen: screen(w), label: p.id });
    }
  }
  return out;
}

/** The candidate nearest the pointer within `px`, or null. */
export function snapNear(candidates: readonly SnapCandidate[], x: number, y: number, px = SNAP_PX): SnapCandidate | null {
  let best: SnapCandidate | null = null, bestD = px;
  for (const c of candidates) {
    if (!c.screen) continue;
    const d = Math.hypot(c.screen.x - x, c.screen.y - y);
    if (d <= bestD) (best = c), (bestD = d);
  }
  return best;
}

// ---- anchored canvases follow a sketch being dragged ----------------------------------------------------------------

/** An anchored canvas's corners against the sketches shown now (a sketch drag's preview moves its points before anything
 *  lands): the corners its anchor sketch gives it there, or its corners as the snapshot has them. */
export function followCorners(v: CanvasView, sketches: readonly SketchView[]): readonly [Vec3, Vec3, Vec3, Vec3] {
  if (!v.anchor || !v.anchored) return v.corners;
  const sk = sketches.find((k) => k.stepId === v.anchor!.sketch);
  if (!sk) return v.corners;
  const held = anchorFrame(v, v.anchor, asModel(sk), sk.stepId);
  return Array.isArray(held) ? (held.map((p) => toWorld(sk.frame, p)) as [Vec3, Vec3, Vec3, Vec3]) : v.corners;
}

// ---- textures: one per image drawn, freed when nothing draws it ------------------------------------------------------

/** Where an image's texture stands: loading, drawn, or missing (its asset is not in the design: drawn as a placeholder). */
export type TextureEntry<T> = { readonly state: "loading" } | { readonly state: "ready"; readonly texture: T } | { readonly state: "missing" };

/**
 * The textures the viewport draws, by image key (an asset name, or a dialog's local image): `want` names the keys drawn
 * now; a new key starts loading, a key no longer wanted has its texture disposed (or, still loading, disposed when it
 * arrives). `changed` is called when a texture arrives or turns out missing, so the view redraws.
 */
export class TextureBook<T> {
  private readonly entries = new Map<string, { entry: TextureEntry<T>; gen: number; loaded: Promise<void> }>();
  private gen = 0;
  constructor(
    private readonly load: (key: string) => Promise<T | null>,
    private readonly dispose: (t: T) => void,
    private readonly changed: () => void = () => undefined,
  ) {}

  /** The keys drawn now: the others go. */
  want(keys: Iterable<string>): void {
    const wanted = new Set(keys);
    for (const [key, e] of this.entries) {
      if (wanted.has(key)) continue;
      if (e.entry.state === "ready") this.dispose(e.entry.texture);
      this.entries.delete(key);
    }
    for (const key of wanted) {
      if (this.entries.has(key)) continue;
      const gen = ++this.gen;
      const held = { entry: { state: "loading" } as TextureEntry<T>, gen, loaded: Promise.resolve() };
      this.entries.set(key, held);
      held.loaded = this.load(key).then(
        (t) => this.arrived(key, gen, t),
        () => this.arrived(key, gen, null),
      );
    }
  }

  private arrived(key: string, gen: number, t: T | null): void {
    const e = this.entries.get(key);
    if (!e || e.gen !== gen) {
      // Not wanted any more (or wanted again since, under a later load): this one is freed at once.
      if (t !== null) this.dispose(t);
      return;
    }
    e.entry = t === null ? { state: "missing" } : { state: "ready", texture: t };
    this.changed();
  }

  get(key: string): TextureEntry<T> | undefined {
    return this.entries.get(key)?.entry;
  }

  /** When every texture wanted now has arrived or turned out missing; null when none is loading. */
  loading(): Promise<unknown> | null {
    const loads = [...this.entries.values()].filter((e) => e.entry.state === "loading").map((e) => e.loaded);
    return loads.length ? Promise.all(loads) : null;
  }

  /** Forgets the keys found missing, so the next `want` of them loads again (another design opened). */
  retryMissing(): void {
    for (const [key, e] of this.entries) if (e.entry.state === "missing") this.entries.delete(key);
  }

  /** The keys held (loading, drawn or missing). */
  keys(): string[] {
    return [...this.entries.keys()];
  }

  /** Frees every texture (the view unmounts). */
  clear(): void {
    this.want([]);
  }
}

// ---- asset bytes: fetched once per asset ----------------------------------------------------------------------------

/** Bytes by asset name, fetched once: an asset's name is its content's hash, so the bytes never change. A failed fetch
 *  (an asset the design does not hold: E_ASSET_MISSING) is remembered until `forgetMissing` (a design opened, an image
 *  added), so the view does not ask again on every redraw. */
export class AssetCache {
  private readonly held = new Map<string, Promise<Uint8Array | null>>();
  private readonly missing = new Set<string>();
  /** How many fetches were sent (for tests: a second draw of the same image sends none). */
  fetches = 0;
  constructor(private readonly fetch: (name: string) => Promise<Uint8Array | null>) {}

  bytes(name: string): Promise<Uint8Array | null> {
    if (this.missing.has(name)) return Promise.resolve(null);
    let p = this.held.get(name);
    if (!p) {
      this.fetches++;
      const gone = () => {
        this.held.delete(name);
        this.missing.add(name);
        return null;
      };
      p = this.fetch(name).then((b) => b ?? gone(), gone);
      this.held.set(name, p);
    }
    return p;
  }

  isMissing(name: string): boolean {
    return this.missing.has(name);
  }

  forgetMissing(): void {
    this.missing.clear();
  }
}

/** Images a dialog shows before they are assets (Insert Canvas's picked file), by key `local:<n>`. */
const localImages = new Map<string, Uint8Array>();
let localCount = 0;

/** Registers an image's bytes for drawing before it is an asset; answers its key. */
export function localImage(bytes: Uint8Array): string {
  const key = `local:${++localCount}`;
  localImages.set(key, bytes);
  return key;
}

export function dropLocalImage(key: string): void {
  localImages.delete(key);
}

export function localImageBytes(key: string): Uint8Array | undefined {
  return localImages.get(key);
}

// ---- what the viewport draws over the committed canvases ------------------------------------------------------------

/** A canvas drawn somewhere other than the snapshot says, while a dialog or a drag shows what OK or the release would
 *  land (`id`: the canvas it stands in for, hidden meanwhile; absent for an image not inserted yet), or an image a dialog
 *  is about to insert (`image`: its local key). */
export interface CanvasGhost {
  readonly id?: string;
  readonly image?: string;
  /** An image about to go on a body's face, which it must win over (CanvasImages.tsx). */
  readonly onFace?: boolean;
  readonly corners: readonly [Vec3, Vec3, Vec3, Vec3];
  readonly opacity: number;
}

export const useCanvasGhost = create<{ ghost: CanvasGhost | null }>(() => ({ ghost: null }));

/** The pointer over the viewport while Calibrate or Straighten picks: where a click would land (snapped or not), for the
 *  markers and Straighten's rubber line. */
export const useCanvasPointer = create<{ at: { readonly local: Vec2; readonly world: Vec3; readonly snapped: string | null } | null }>(() => ({ at: null }));
