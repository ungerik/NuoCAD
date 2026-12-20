// A picture's labels (docs/plans/2026-12-18-agent-views.md step V3, "The label table"): what is seen in the agent's
// picture, largest first, each written as a short tag (a body's name, F1, E1, a sketch entity's id) where there is room,
// and the table that turns a tag into the ref a command takes. The pixels come from the agent canvas's id pass
// (viewport/agentCanvas.ts); sketch points and curves are projected from the sketch, with no test of what covers them.

import { MAX_LABELS, type LabelKind, type PictureEntity, type PictureLabel } from "../../mcp/view.js";
import { toWorld } from "../../geom/frame.js";
import { curvePolyline, standalonePoints } from "../sketch/geom.js";
import type { EntityPixels } from "../viewport/agentCanvas.js";
import type { Screen } from "./pick.js";
import type { useStore } from "../store.js";
import type { SketchView } from "../../ops/cadops.js";

type Store = ReturnType<typeof useStore.getState>;
type Px = readonly [number, number];

/** A body, face or edge with fewer visible pixels is not counted as seen (bodies: upstream's threshold). */
export const MIN_PIXELS = 12;
export const MIN_EDGE_PIXELS = 4;

/** Something seen that may get a label: what it names, how much of it is seen (pixels, or a curve's length on the
 *  picture), and where its label goes. */
export interface LabelCandidate {
  readonly entity: PictureEntity;
  readonly size: number;
  readonly anchor: Px;
  /** The tag when it is the entity's own name (a body's, a sketch entity's id); else F or E and a number. */
  readonly tag?: string;
}

/** The candidates of an id pass: bodies by name, faces and edges with their refs. */
export function pixelCandidates(kind: Exclude<LabelKind, "sketch">, pixels: readonly EntityPixels[], s: Store): LabelCandidate[] {
  const min = kind === "edges" ? MIN_EDGE_PIXELS : MIN_PIXELS;
  const bodies = s.snapshot?.bodies ?? [];
  return pixels
    .filter((p) => p.count >= min)
    .map((p): LabelCandidate => {
      if (kind === "bodies" || p.index === undefined) return { entity: { kind: "body", body: p.body }, size: p.count, anchor: p.anchor, tag: p.body };
      const list = bodies.find((b) => b.name === p.body)?.[kind];
      return { entity: { kind: kind === "faces" ? "face" : "edge", body: p.body, index: p.index, ref: list?.[p.index]?.ref ?? null }, size: p.count, anchor: p.anchor };
    });
}

/** The sketches whose entities a "sketch" picture labels: the open one, or with none open those the viewport draws
 *  (finished and not used up by an extrude, emboss or engrave). */
export function labelledSketches(s: Store): SketchView[] {
  const snap = s.snapshot;
  if (!snap) return [];
  const open = snap.sketches.find((k) => k.stepId === snap.state.activeSketch);
  if (open) return [open];
  const consumed = new Set((snap.steps ?? []).filter((x) => (x.command === "solid.extrude" || x.command === "solid.emboss" || x.command === "solid.engrave") && !x.retracted).map((x) => String(x.params["sketch"])));
  return snap.sketches.filter((k) => k.finished && !consumed.has(k.stepId));
}

/** The sketch points and curves on the picture: a curve at the middle of its length there, a point (one no curve
 *  holds) where it is. */
export function sketchCandidates(sketches: readonly SketchView[], screen: Screen, width: number, height: number): LabelCandidate[] {
  const inside = (p: { x: number; y: number } | null): p is { x: number; y: number } => p !== null && p.x >= 0 && p.y >= 0 && p.x <= width && p.y <= height;
  const out: LabelCandidate[] = [];
  for (const k of sketches) {
    for (const c of k.curves) {
      const pts = curvePolyline(k, c).map((p) => screen.toPixel(toWorld(k.frame, p)));
      if (pts.length < 2 || !pts.every((p) => p !== null)) continue;
      const seg = pts.slice(1).map((p, i) => Math.hypot(p!.x - pts[i]!.x, p!.y - pts[i]!.y));
      const length = seg.reduce((a, b) => a + b, 0);
      let at = length / 2, i = 0;
      while (i < seg.length - 1 && at > seg[i]!) at -= seg[i++]!;
      const a = pts[i]!, b = pts[i + 1]!, t = seg[i]! > 0 ? at / seg[i]! : 0;
      const mid = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
      if (!inside(mid)) continue;
      out.push({ entity: { kind: "sketch_curve", ref: { sketch: k.stepId, id: c.id } }, size: length, anchor: [Math.round(mid.x), Math.round(mid.y)], tag: c.id });
    }
    for (const p of standalonePoints(k)) {
      const q = screen.toPixel(toWorld(k.frame, p.pos));
      if (inside(q)) out.push({ entity: { kind: "sketch_point", ref: { sketch: k.stepId, id: p.id } }, size: 0, anchor: [Math.round(q.x), Math.round(q.y)], tag: p.id });
    }
  }
  return out;
}

/** Labels the candidates, largest first, at most MAX_LABELS: `write` puts a tag on the picture, false when there is no
 *  room. Faces are tagged F1, F2…, edges E1, E2…, in the order they are written. */
export function labelTable(candidates: readonly LabelCandidate[], write: (tag: string, at: Px) => boolean): { labelled: PictureLabel[]; unlabelled: PictureEntity[]; more: number } {
  const labelled: PictureLabel[] = [], unlabelled: PictureEntity[] = [];
  let more = 0;
  for (const c of [...candidates].sort((a, b) => b.size - a.size)) {
    if (labelled.length >= MAX_LABELS) {
      more++;
      continue;
    }
    const tag = c.tag ?? `${c.entity.kind === "face" ? "F" : "E"}${labelled.filter((l) => l.kind === c.entity.kind).length + 1}`;
    if (write(tag, c.anchor)) labelled.push({ label: tag, ...c.entity, pixel: c.anchor });
    else unlabelled.push(c.entity);
  }
  return { labelled, unlabelled, more };
}
