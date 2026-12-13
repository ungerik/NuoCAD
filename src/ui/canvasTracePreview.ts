// Trace Region's preview (docs/plans/2026-12-13-plan-scans.md, P5): the outlines canvas.to_sketch would make for the
// dialog's regions, traced here with the core's own tracer (src/ops/canvasTrace.ts) on the canvas's image, so what the
// viewport shows is what Trace lands; and each region on its own (upstream browser_canvas.rs at 0d753a90: one overlay per
// picked region, its row's colour), as the outlines of its flood. The image is decoded and reduced to the tracer's
// working size once per asset (a 36-megapixel JPEG takes about 0.7 s); a trace at that size takes a few milliseconds.
//
// A Ctrl/Cmd or Shift+click is resolved here too, against the image (upstream compute_selection): the region picked
// there already goes, else the region there is added. Clicks are resolved in the order made; a plain click drops the
// ones still waiting for the image, as upstream's clears its pending picks.

import { create } from "zustand";
import type { Vec2 } from "../kernel/types";
import type { CanvasView } from "../ops/canvas";
import { MAX_TRACE_REGIONS } from "../ops/canvasops";
import { DEFAULT_TRACE_TOLERANCE, flood, loadTraceImage, placementMaps, regionPixel, tracePicture, traceLoops, traceRefusal, type TraceImage, type TracedCurve, type TracePlacement } from "../ops/canvasTrace";
import { canvasAssets, canvasById } from "./canvasActions";
import { toggleTraceRegion, traceParams, tracePlacement, traceTolerance, type TraceCanvasState } from "./dialogs/canvas";
import { useStore } from "./store";

/** What the preview shows: the outlines as polylines on the plane the image is traced into (mm), and the counts, with
 *  each region's own outlines (`regions`, in the dialog's order, closed loops on that plane); or why the trace would be
 *  refused; or nothing yet. */
export type TracePreview =
  | { readonly state: "none" }
  | { readonly state: "loading" }
  | {
      readonly state: "ready";
      readonly canvas: string;
      readonly lines: readonly (readonly Vec2[])[];
      readonly regions: readonly (readonly (readonly Vec2[])[])[];
      readonly curves: number;
      readonly outlines: number;
      readonly holes: number;
    }
  | { readonly state: "error"; readonly error: string };

export const useTracePreview = create<{ preview: TracePreview }>(() => ({ preview: { state: "none" } }));

/** The colours of the region rows and overlays, by row (upstream region_colors: five theme accents, repeating). */
export const TRACE_REGION_COLORS = ["--sketch_accent", "--surface_accent", "--mesh_accent", "--form_accent", "--render_accent"] as const;
export const traceRegionColor = (i: number): string => `var(${TRACE_REGION_COLORS[i % TRACE_REGION_COLORS.length]})`;

const images = new Map<string, Promise<TraceImage | { error: string }>>();

/** The canvas's image at the tracer's working size, turned as the canvas shows it, decoded once per asset and
 *  orientation (null bytes: the asset is missing). */
function traceImage(asset: string, orientation: number): Promise<TraceImage | { error: string }> {
  const key = `${asset}#${orientation}`;
  let p = images.get(key);
  if (!p) {
    p = canvasAssets.bytes(asset).then((bytes) => {
      if (!bytes) return { error: "the canvas's image is not in the design" };
      const refused = traceRefusal(bytes);
      if (refused) return { error: refused };
      return loadTraceImage(bytes, undefined, orientation) ?? { error: "the canvas image cannot be read" };
    });
    images.set(key, p);
  }
  return p;
}

/** A region's flood, and its outlines on the working picture once asked for. */
interface RegionMask {
  readonly seed: readonly [number, number];
  readonly mask: Float64Array;
  loops?: readonly (readonly Vec2[])[];
}

/** Floods by picture, seed pixel and tolerance: a slider move floods each region again, a row's change only its own. */
const masks = new Map<TraceImage, Map<string, RegionMask>>();
const MAX_MASKS = 256;

function regionMask(img: TraceImage, seed: readonly [number, number], tolerance: number): RegionMask {
  let book = masks.get(img);
  if (!book) masks.set(img, (book = new Map()));
  const key = `${seed[0]},${seed[1]}@${tolerance}`;
  let m = book.get(key);
  if (!m) {
    if (book.size >= MAX_MASKS) book.clear();
    m = { seed, mask: flood(img.rgb, img.w, img.h, seed, tolerance) };
    book.set(key, m);
  }
  return m;
}

/** Upstream regions_match: two floods are one region when each takes the other's seed. */
function sameRegion(a: RegionMask, b: RegionMask, w: number): boolean {
  return b.mask[a.seed[1] * w + a.seed[0]] === 1 && a.mask[b.seed[1] * w + b.seed[0]] === 1;
}

/** The tolerance a pick is compared at (upstream: "pick identity uses the reference tolerance"). */
const PICK_TOLERANCE = DEFAULT_TRACE_TOLERANCE;

/** The region already picked that a pick at `at` falls into (upstream compute_selection), or null: the row whose marker
 *  was hit (`target`) first, then the highlighted one, then the rest from the last picked. Each region is compared at
 *  `tolerance`, the shared one, and the pick at the reference tolerance. */
export function matchTraceRegion(img: TraceImage, pl: TracePlacement, d: Pick<TraceCanvasState, "points" | "active">, tolerance: number, at: Vec2, target: number | null = null): number | null {
  const seed = regionPixel(pl, img.w, img.h, at);
  if (!seed) return null;
  const pick = regionMask(img, seed, PICK_TOLERANCE);
  const order = [target, d.active, ...d.points.map((_, i) => d.points.length - 1 - i)].filter((i): i is number => i !== null && i >= 0 && i < d.points.length);
  for (const i of new Set(order)) {
    const s = regionPixel(pl, img.w, img.h, [d.points[i]![0], d.points[i]![1]]);
    if (s && sameRegion(pick, regionMask(img, s, tolerance), img.w)) return i;
  }
  return null;
}

let picks: Promise<void> = Promise.resolve();
let pickGen = 0;

/** A plain click replaces the regions: the Ctrl/Shift+clicks still waiting for the image are dropped. */
export function dropTracePicks(): void {
  pickGen++;
}

/** Every Ctrl/Shift+click made so far, resolved. */
export function tracePicksSettled(): Promise<void> {
  return picks;
}

/** A Ctrl/Cmd or Shift+click at `at` on canvas `v` while Trace Region is open (`target`: the row whose marker it hit):
 *  the region there goes when it is picked already, else it is added (canvasPick.ts calls it). */
export function traceRegionPick(v: CanvasView, at: Vec2, target: number | null): Promise<void> {
  const gen = pickGen;
  const dialogGen = useStore.getState().dialogGen;
  picks = picks.then(async () => {
    const img = await traceImage(v.asset, v.orientation ?? 1);
    const s = useStore.getState();
    const d = s.dialog;
    if (gen !== pickGen || s.dialogGen !== dialogGen || d?.kind !== "traceCanvas" || d.canvas !== v.id) return;
    const now = canvasById(v.id) ?? v;
    // An image that cannot be read matches nothing: the region is added, and the preview says why it cannot trace.
    const matched = "error" in img ? null : matchTraceRegion(img, tracePlacement(now), d, traceTolerance(d) ?? DEFAULT_TRACE_TOLERANCE, at, target);
    const next = toggleTraceRegion(d, at, matched);
    if (!next) return s.say(`At most ${MAX_TRACE_REGIONS} shapes can be traced at once.`, true);
    s.patchDialog(next);
  });
  return picks;
}

/** A traced curve as a polyline: a line's two ends, a cubic Bézier sampled at 12 steps. */
export function curveLine(c: TracedCurve): Vec2[] {
  if (c.length === 4) return [[c[0]!, c[1]!], [c[2]!, c[3]!]];
  const out: Vec2[] = [];
  for (let i = 0; i <= 12; i++) {
    const t = i / 12, u = 1 - t;
    const k = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
    out.push([k[0]! * c[0]! + k[1]! * c[2]! + k[2]! * c[4]! + k[3]! * c[6]!, k[0]! * c[1]! + k[1]! * c[3]! + k[2]! * c[5]! + k[3]! * c[7]!]);
  }
  return out;
}

/** Each region's own outlines on the plane: its flood traced as the trace reads it (at 0.5), unsmoothed. */
function regionOutlines(img: TraceImage, pl: TracePlacement, points: readonly (readonly [number, number])[], tolerance: number): (readonly (readonly Vec2[])[])[] {
  const { tf } = placementMaps(pl, img.w, img.h);
  return points.map((p) => {
    const seed = regionPixel(pl, img.w, img.h, [p[0], p[1]]);
    if (!seed) return [];
    const m = regionMask(img, seed, tolerance);
    m.loops ??= traceLoops(m.mask, img.w, img.h, 0.5).map((l) => l.points);
    return m.loops.map((l) => l.map(tf));
  });
}

let generation = 0;

/** Traces the dialog's regions on `v` and publishes the outlines (or the refusal); the last call wins. */
export async function updateTracePreview(d: TraceCanvasState, v: CanvasView): Promise<void> {
  const gen = ++generation;
  const params = traceParams(d);
  if (typeof params === "string") {
    useTracePreview.setState({ preview: d.points.length && traceTolerance(d) === null ? { state: "error", error: params } : { state: "none" } });
    return;
  }
  if (useTracePreview.getState().preview.state !== "ready") useTracePreview.setState({ preview: { state: "loading" } });
  const img = await traceImage(v.asset, v.orientation ?? 1);
  if (gen !== generation) return;
  if ("error" in img) return useTracePreview.setState({ preview: { state: "error", error: img.error } });
  const pl = tracePlacement(v);
  const tolerance = traceTolerance(d)!;
  const t = tracePicture(img, pl, d.points.map((p) => ({ at: [p[0], p[1]], tolerance })));
  if ("error" in t) return useTracePreview.setState({ preview: { state: "error", error: t.error } });
  const regions = regionOutlines(img, pl, d.points, tolerance);
  useTracePreview.setState({ preview: { state: "ready", canvas: v.id, lines: t.curves.map(curveLine), regions, curves: t.curves.length, outlines: t.outlines, holes: t.holes } });
}

/** Clears the preview (the dialog closed). */
export function clearTracePreview(): void {
  generation++;
  dropTracePicks();
  useTracePreview.setState({ preview: { state: "none" } });
}
