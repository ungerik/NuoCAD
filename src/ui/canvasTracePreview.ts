// Trace Region's preview (docs/plans/2026-12-13-plan-scans.md, P5): the outlines canvas.to_sketch would make for the
// dialog's points and tolerance, traced here with the core's own tracer (src/ops/canvasTrace.ts) on the canvas's image,
// so what the viewport shows is what Trace lands. The image is decoded and reduced to the tracer's working size once
// per asset (a 36-megapixel JPEG takes about 0.7 s); a trace at that size takes a few milliseconds.

import { create } from "zustand";
import type { Vec2 } from "../kernel/types";
import type { CanvasView } from "../ops/canvas";
import { loadTraceImage, sharedTolerance, tracePicture, traceRefusal, type TraceImage, type TracedCurve } from "../ops/canvasTrace";
import { canvasAssets } from "./canvasActions";
import { traceParams, tracePlacement, traceTolerance, type TraceCanvasState } from "./dialogs/canvas";

/** What the preview shows: the outlines as polylines on the plane the image is traced into (mm), and the counts; or why
 *  the trace would be refused; or nothing yet. */
export type TracePreview =
  | { readonly state: "none" }
  | { readonly state: "loading" }
  | { readonly state: "ready"; readonly canvas: string; readonly lines: readonly (readonly Vec2[])[]; readonly curves: number; readonly outlines: number; readonly holes: number }
  | { readonly state: "error"; readonly error: string };

export const useTracePreview = create<{ preview: TracePreview }>(() => ({ preview: { state: "none" } }));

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

let generation = 0;

/** Traces the dialog's points on `v` and publishes the outlines (or the refusal); the last call wins. */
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
  const t = tracePicture(img, tracePlacement(v), sharedTolerance(d.points, traceTolerance(d)!));
  if ("error" in t) return useTracePreview.setState({ preview: { state: "error", error: t.error } });
  useTracePreview.setState({ preview: { state: "ready", canvas: v.id, lines: t.curves.map(curveLine), curves: t.curves.length, outlines: t.outlines, holes: t.holes } });
}

/** Clears the preview (the dialog closed). */
export function clearTracePreview(): void {
  generation++;
  useTracePreview.setState({ preview: { state: "none" } });
}
