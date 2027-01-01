// A picture's labels (docs/plans/2026-12-18-agent-views.md step V3, "The label table"): what is seen in the agent's
// picture, largest first, each written as a short tag (a body's name, F1, E1, a sketch entity's id) where there is room,
// and the table that turns a tag into the ref a command takes. The pixels come from an id pass (the tab's agent canvas,
// ui/viewport/agentCanvas.ts, or the headless renderer, render.ts); sketch points and curves are projected from the
// sketch, with no test of what covers them.

import { MAX_LABELS, type PictureEntity, type PictureLabel } from "../mcp/view.js";
import { toWorld } from "../geom/frame.js";
import { consumedSketches } from "../ops/views.js";
import { curvePolyline, standalonePoints } from "../sketch/geom.js";
import type { Screen } from "./project.js";
import type { ViewScene } from "./scene.js";
import type { SketchView } from "../ops/cadops.js";

type Px = readonly [number, number];

/** What an entity shows in a picture: its visible pixels and where its label goes (picture pixels from the top left). */
export interface EntityPixels {
  readonly body: string;
  /** The face's or edge's index in the body; absent for a body. */
  readonly index?: number;
  readonly count: number;
  readonly anchor: Px;
}

/** What an id pass counts: whole bodies, each face, or each edge. */
export type IdKind = "bodies" | "faces" | "edges";

/** The visible pixels of each id of a picture `w` × `h` (`idAt`: the id drawn at a pixel, 0 for none, 1 to `keys.length`
 *  for `keys`), and where each one's label goes: its pixel nearest the middle of its pixels. An entity drawn twice (a
 *  preview over a body) counts once, the larger. */
export function entityPixels(idAt: (x: number, y: number) => number, w: number, h: number, keys: readonly { readonly body: string; readonly index?: number }[]): EntityPixels[] {
  const n = keys.length;
  const count = new Float64Array(n + 1), sx = new Float64Array(n + 1), sy = new Float64Array(n + 1);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const k = idAt(x, y);
      if (k > 0 && k <= n) (count[k]!++, (sx[k]! += x), (sy[k]! += y));
    }
  const anchor = new Map<number, [number, number]>();
  const far = new Map<number, number>();
  for (let k = 1; k <= n; k++) {
    if (!count[k]) continue;
    const cx = Math.round(sx[k]! / count[k]!), cy = Math.round(sy[k]! / count[k]!);
    if (idAt(cx, cy) === k) anchor.set(k, [cx, cy]);
    else far.set(k, Infinity);
  }
  // An entity whose middle is not its own (a ring, an L, a curved edge): its topmost pixel in the middle's column, else
  // its pixel nearest the middle, all in one sweep. Not simply the nearest: a ring's top and bottom are about as near,
  // and which one wins would hang on a pixel's difference between the tab's renderer and the software one (V5).
  if (far.size) {
    const top = new Map<number, [number, number]>();
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const k = idAt(x, y);
        const best = far.get(k);
        if (best === undefined) continue;
        if (x === Math.round(sx[k]! / count[k]!) && !top.has(k)) top.set(k, [x, y]);
        const d = (x - sx[k]! / count[k]!) ** 2 + (y - sy[k]! / count[k]!) ** 2;
        if (d < best) (far.set(k, d), anchor.set(k, [x, y]));
      }
    for (const [k, at] of top) anchor.set(k, at);
  }
  const out = new Map<string, EntityPixels>();
  keys.forEach((key, i) => {
    const k = i + 1, a = anchor.get(k);
    const id = key.index === undefined ? key.body : `${key.body}\u0000${key.index}`;
    if (a && (out.get(id)?.count ?? 0) < count[k]!) out.set(id, { ...key, count: count[k]!, anchor: a });
  });
  return [...out.values()];
}

/** The most faded bodies that are each counted alone: a pass reads the whole picture back. */
const MAX_FADED_PASSES = 24;

/** The visible pixels of a picture some of whose bodies are faded: a faded body covers nothing, so what shows through it
 *  counts as seen, and so does the faded body itself where nothing solid is in front (upstream raster/visibility.rs).
 *  `pass` runs an id pass over the bodies it counts, with others that only cover, and with faded ones that cover with
 *  the solid faces a section closed them with alone. Each faded body has a pass of its own.
 *  Past MAX_FADED_PASSES they share passes, those another faded one covers whole getting a further one, until a pass
 *  shows no more: what one shows only through another may then be missed. */
export function layeredPixels<B extends { readonly name: string }>(bodies: readonly B[], faded: (b: B) => boolean, pass: (counted: readonly B[], covering: readonly B[], capped: readonly B[]) => EntityPixels[]): EntityPixels[] {
  const solid = bodies.filter((b) => !faded(b));
  let rest = bodies.filter(faded);
  if (!rest.length) return pass(bodies, [], []);
  const out = new Map<string, EntityPixels>();
  const add = (list: readonly EntityPixels[]) => {
    for (const p of list) {
      const id = JSON.stringify([p.body, p.index]);
      if ((out.get(id)?.count ?? 0) < p.count) out.set(id, p);
    }
  };
  add(pass(solid, [], rest));
  if (rest.length <= MAX_FADED_PASSES) {
    for (const b of rest) add(pass([b], solid, rest.filter((x) => x !== b)));
    return [...out.values()];
  }
  const all = rest;
  while (rest.length) {
    const now = rest, seen = pass(now, solid, all.filter((b) => !now.includes(b)));
    add(seen);
    const names = new Set(seen.map((p) => p.body));
    const next = rest.filter((b) => !names.has(b.name));
    if (next.length === rest.length) break;
    rest = next;
  }
  return [...out.values()];
}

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
export function pixelCandidates(kind: IdKind, pixels: readonly EntityPixels[], s: ViewScene): LabelCandidate[] {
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
export function labelledSketches(s: ViewScene): SketchView[] {
  const snap = s.snapshot;
  if (!snap) return [];
  if (s.picture?.sketches) return snap.sketches.filter((k) => s.picture!.sketches!.has(k.stepId));
  const open = snap.sketches.find((k) => k.stepId === snap.state.activeSketch);
  if (open) return [open];
  const consumed = consumedSketches(snap.steps ?? []);
  return snap.sketches.filter((k) => k.finished && !consumed.has(k.stepId));
}

/** The sketch points and curves on the picture: a curve at the middle of its length there, a point (one no curve
 *  holds) where it is. */
export function sketchCandidates(sketches: readonly SketchView[], screen: Screen): LabelCandidate[] {
  const { width, height } = screen;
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
 *  room. Faces are tagged F1, F2…, edges E1, E2…, numbered by body name and then index among those seen. */
export function labelTable(candidates: readonly LabelCandidate[], write: (tag: string, at: Px) => boolean): { labelled: PictureLabel[]; unlabelled: PictureEntity[]; more: number } {
  const labelled: PictureLabel[] = [], unlabelled: PictureEntity[] = [];
  let more = 0;
  // Faces and edges are numbered by body name and index, not by size: two edges of one length are seen a few pixels
  // apart by the tab's renderer and the software one, and would swap numbers (V5's parity test). Size orders only who
  // gets room first, so a number may be skipped when its entity has none.
  const numbered = candidates.filter((c) => c.tag === undefined).sort((a, b) => (a.entity.body ?? "").localeCompare(b.entity.body ?? "") || (a.entity.index ?? 0) - (b.entity.index ?? 0));
  const number = new Map(numbered.map((c, i) => [c, i + 1]));
  for (const c of [...candidates].sort((a, b) => b.size - a.size)) {
    if (labelled.length >= MAX_LABELS) {
      more++;
      continue;
    }
    const tag = c.tag ?? `${c.entity.kind === "face" ? "F" : "E"}${number.get(c)!}`;
    if (write(tag, c.anchor)) labelled.push({ label: tag, ...c.entity, pixel: c.anchor });
    else unlabelled.push(c.entity);
  }
  return { labelled, unlabelled, more };
}
