// The parts of finished sketches a pick with no dialog out takes (ui-egui viewport.rs pick_hits, at solidcraft 0b976da3):
// their points, then their curves, before any corner or edge of a body, unless the face in front hides them; and their
// closed regions among the faces, a region before the face it lies on. While a sketch is open the other sketches' regions
// are no pick (upstream #16197), their curves and points are. The filters leave each kind out; the selection mode does not.
//
// Departure: a finished sketch's own origin point is no pick, as nothing draws it.

import * as THREE from "three";
import type { SketchView } from "../../ops/cadops";
import { curvePolyline, POINT_PICK_PX, profileAt } from "../../sketch/geom";
import { ORIGIN, type SketchCurve } from "../../sketch/model";
import { hiddenBehind } from "../../view/cover";
import { cutAway } from "../../view/section";
import { isPointWire, segmentDistance, wiresOf } from "../sketch/wires";
import { hidesLinked, toSketch } from "../sketch/tools";
import { useStore, type Sel } from "../store";
import { rayFace } from "./pickMesh";
import { nearestCap, raySegmentClosest, type Pick, type PickInput } from "./pick";
import { shownSketches } from "./planePick";
import { toWorld } from "./scene";
import type { V3 } from "./camera";
import { useSelectMode } from "./selectMode";
import { onPlane, rayAt, toScreen, view } from "./view";

const CURVE_PICK_PX = 6;

export type ShownSel = Extract<Sel, { kind: "region" | "excurve" | "expoint" }>;

export interface ShownPart {
  readonly sel: ShownSel;
  readonly sketch: SketchView;
  readonly point: V3;
  /** How far from the pointer it is on screen; 0 for a region, which the pointer is in. */
  readonly px: number;
  /** How far along the ray from the eye. */
  readonly depth: number;
  /** A region the model hides: a pick of the model comes before it, but one that leaves the model out may take it. */
  readonly covered?: true;
}

const lines = new WeakMap<SketchCurve, readonly V3[]>();
/** A curve of a finished sketch in space, worked out once: every move of the pointer asks for all of them. */
function worldLine(sketch: SketchView, c: SketchCurve): readonly V3[] {
  const had = lines.get(c);
  if (had) return had;
  const line = curvePolyline(sketch, c).map((p) => toWorld(sketch.frame, p).toArray() as V3);
  lines.set(c, line);
  return line;
}

/** Everything of the shown sketches under (x, y): points and curves nearest the pointer first, those the model hides left
 *  out, then regions, the smallest first. `through`: nothing is hidden, nor any sketch a feature used. */
export function sketchPartsAt(x: number, y: number, input: PickInput, through = false): ShownPart[] {
  const s = useStore.getState(), { off } = useSelectMode.getState();
  if (!s.snapshot || s.dialog || s.tool || off.has("sketch")) return [];
  const open = s.snapshot.state.activeSketch ?? null;
  const ray = rayAt(x, y), from = ray.origin.toArray() as V3, along = ray.direction.toArray() as V3;
  const depthOf = (p: V3): number => (p[0] - from[0]) * along[0] + (p[1] - from[1]) * along[1] + (p[2] - from[2]) * along[2];
  const points: ShownPart[] = [], curves: ShownPart[] = [], regions: ShownPart[] = [];
  for (const sketch of through ? s.snapshot.sketches.filter((k) => k.finished) : shownSketches()) {
    if (sketch.stepId === open) continue;
    const id = sketch.stepId, linked = !hidesLinked(sketch);
    if (!off.has("sketch_points")) {
      const near = (key: string, p: V3) => {
        const q = toScreen(p), px = q ? Math.hypot(q.x - x, q.y - y) : Infinity;
        if (px <= POINT_PICK_PX) points.push({ sel: { kind: "expoint", sketch: id, id: key }, sketch, point: p, px, depth: depthOf(p) });
      };
      for (const p of sketch.points) if (p.id !== ORIGIN && (linked || p.link === undefined)) near(p.id, toWorld(sketch.frame, p.pos).toArray() as V3);
      for (const w of wiresOf(sketch)) if (isPointWire(w)) near(w.id, w.fit[0] as V3);
    }
    if (!off.has("sketch_curves")) {
      const near = (key: string, pts: readonly V3[]) => {
        let best: { px: number; point: V3 } | null = null;
        for (let i = 1; i < pts.length; i++) {
          const a = toScreen(pts[i - 1]!), b = toScreen(pts[i]!), px = a && b ? segmentDistance(a, b, x, y) : Infinity;
          if (px <= CURVE_PICK_PX && (!best || px < best.px)) best = { px, point: raySegmentClosest(ray.origin, ray.direction, pts[i - 1]!, pts[i]!) };
        }
        if (best) curves.push({ sel: { kind: "excurve", sketch: id, id: key }, sketch, ...best, depth: depthOf(best.point) });
      };
      for (const c of sketch.curves) if (linked || c.link === undefined) near(c.id, worldLine(sketch, c));
      for (const w of wiresOf(sketch)) if (!isPointWire(w)) near(w.id, w.pts as readonly V3[]);
    }
    if (open === null) {
      const on = onPlane(x, y, sketch.frame.origin, sketch.frame.normal), p = on && toSketch(sketch, x, y), index = p ? profileAt(sketch, p) : null;
      if (on && index !== null && depthOf(on as V3) >= 0) regions.push({ sel: { kind: "region", sketch: id, index }, sketch, point: on as V3, px: 0, depth: depthOf(on as V3) });
    }
  }
  const wires = [...points.sort((a, b) => a.px - b.px), ...curves.sort((a, b) => a.px - b.px)];
  const area = (r: ShownPart) => r.sketch.profiles[(r.sel as { index: number }).index]!.area;
  regions.sort((a, b) => area(a) - area(b));
  if (through || input.wireframe || !(wires.length + regions.length)) return [...wires, ...regions];
  const hides = frontCover(ray, input);
  // On the side a section hides no curve or point is picked, though the sketch is drawn there whole; a region is (viewport.rs `visible`).
  return [...wires.filter((p) => !hides(p.point) && !cutAway(input, p.point)), ...regions.map((r) => (hides(r.point) ? { ...r, covered: true as const } : r))];
}

const slackNow = (): number => 0.02 * view.pickRadius;

/** Whether the view draws `p`, a point of a sketch: no face of a body, nor a section's cut face, is in front of it. */
export function drawnAt(p: V3, input: PickInput): boolean {
  const at = toScreen(p);
  return at !== null && !frontCover(rayAt(at.x, at.y), input)(p);
}

/** Whether the face the ray meets first hides a point. */
function frontCover(ray: THREE.Ray, input: PickInput): (p: V3) => boolean {
  const from = ray.origin.toArray() as V3, along = ray.direction.toArray() as V3;
  let front = null as { t: number; flat: Parameters<typeof hiddenBehind>[2] } | null;
  for (const b of input.bodies) {
    const mesh = input.hidden.has(b.name) ? undefined : input.meshes.get(b.meshId);
    const hit: ReturnType<typeof rayFace> = mesh?.indices.length ? rayFace(mesh, from, along, front?.t) : null;
    if (hit) front = { t: hit.distance, flat: b.faces[hit.face]?.flat };
  }
  // A section's cut face hides what is behind it as a face does.
  const cap = nearestCap(from, along, input);
  if (cap && !(front && front.t <= cap.distance)) front = { t: cap.distance, flat: { origin: ray.at(cap.distance, new THREE.Vector3()).toArray() as V3, normal: cap.normal } };
  return front ? hiddenBehind({ origin: from, dir: along }, front.t, front.flat, slackNow()) : () => false;
}

/** What a pick at (x, y) meets of the shown sketches before `model`, the pick of the model there; null when that comes
 *  first. */
export function shownPartOver(x: number, y: number, input: PickInput, model: Pick | null): ShownPart | null {
  const parts = sketchPartsAt(x, y, input), first = parts[0];
  if (!first) return null;
  if (model?.sel.kind === "cpoint") {
    // Among points the nearest is picked, and any point before a curve or a region.
    const at = toScreen(model.point.toArray() as V3);
    return first.sel.kind === "expoint" && (!at || first.px <= Math.hypot(at.x - x, at.y - y)) ? first : null;
  }
  if (first.sel.kind !== "region") return first;
  // A region lies among the faces: a corner, an edge or an axis there is picked before it.
  if (!model) return first;
  if (model.sel.kind === "vertex" || model.sel.kind === "edge" || model.sel.kind === "caxis") return null;
  const at = model.point.distanceTo(rayAt(x, y).origin) + (model.sel.kind === "plane" || model.sel.kind === "cplane" ? slackNow() : 0);
  return parts.find((r) => r.depth - slackNow() <= at) ?? null;
}
