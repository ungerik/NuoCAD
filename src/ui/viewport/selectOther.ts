// Select Other (ui-egui select_other.rs): a list of everything under one pixel of the view, for the thing a click cannot
// reach because something lies over it. Holding the left button still for half a second opens it, and so does Select Other…
// in the right-click menu; a row lights what it names, and a click on it does what a click on the thing would: select it,
// or put it into the open dialog's active input. Hidden bodies, the far side of a solid and the edges behind it are in it
// while Preferences › Sketch › "Select Other reaches hidden geometry" is on.
//
// And click cycling: a plain click repeated on the same pixel, with nothing changed since, selects the next thing there of
// those that show. Upstream read at solidcraft 0b976da3 (ATTRIBUTION.md).
//
// Once the things there belong to several components the list groups them and has chips (otherTree.ts).
//
// A component's group stands for the place it is in, which a click on the heading selects.

import * as THREE from "three";
import { create } from "zustand";
import type { Vec3 } from "../../kernel/types";
import { ROOT_COMPONENT } from "../../log/document";
import type { SketchView } from "../../ops/cadops";
import type { Snapshot } from "../../runtime/protocol";
import { curvePolyline, profileAt } from "../../sketch/geom";
import { ORIGIN, type SketchCurve } from "../../sketch/model";
import { hiddenBehind } from "../../view/cover";
import { cutAway } from "../../view/section";
import { rayPlane } from "../../view/planes";
import { occurrenceAt, placeLabel, placeOfBody } from "../../view/places";
import { selKey } from "../../view/selectRules";
import { canvasById } from "../canvasActions";
import { datumById } from "../planeActions";
import { prefs } from "../prefs";
import { featureList, sketchName } from "../shell/features";
import { lineMidpointAt } from "../sketch/midpoints";
import { isPointWire, segmentDistance, wiresOf } from "../sketch/wires";
import { activeSketch, hidesLinked, projector, toSketch } from "../sketch/tools";
import { onDesignLeft, useStore, type Dialog, type PlaneName, type Sel } from "../store";
import { curveItems, ownPress, sketchItems, takesSketchItems } from "./boxSelect";
import { camera, type V3 } from "./camera";
import { canvasAt } from "./canvasPick";
import { categoryOf, type Category, type Group, type TreeRow } from "./otherTree";
import { AXIS_PX, nearestCap, planeCorners, POINT_PX, raySegmentClosest, type Pick, type PickInput } from "./pick";
import { edgesNear, rayFaces } from "./pickMesh";
import { modelKinds, objectOf, sketchAllowed, useSelectMode, wholeMode } from "./selectMode";
import { sketchPartsAt, type ShownPart } from "./shownPick";
import { profileSketches } from "./dialogPicks";
import { selOf, take, type Item } from "./take";
import { inFront, pixelReach, rayAt, toScreen, view } from "./view";
import { pickInput } from "./Viewport";

export interface OtherRow extends TreeRow {
  readonly item: Item;
  /** What the row selects. */
  readonly sel: Sel;
}

/** How long (ms) a still press takes to open the list. */
export const HOLD_MS = 500;
/** A timer this late (ms) ran after a stall, not after a press held that long. */
const STALL_MS = 50;
/** The most rows of one kind. */
const MAX_PER_KIND = 20;
/** How far (px) a repeated click may be from the last one and still take the next thing. */
const CYCLE_SLOP = 4;
/** Two clicks within this (ms) are a double click, which takes no next thing. */
const DOUBLE_MS = 400;
const VERTEX_PX = 8, EDGE_PX = 6;
const SKETCH_POINT_PX = 10, SKETCH_CURVE_PX = 8;

/** Kinds in the list's order within one body, and of what no body has (select_other.rs rank). */
const KIND = { skpoint: 0, skmid: 0, skcurve: 1, skcons: 2, vertex: 3, edge: 4, face: 5, feature: 5, body: 6, component: 6, occurrence: 6, region: 7, excurve: 1, expoint: 0, cpoint: 3, plane: 8, cplane: 8, caxis: 9, canvas: 10, joint: 6 } as const;

interface Found {
  readonly item: Item;
  readonly sel: Sel;
  readonly kind: number;
  /** The body it is on and how far along the ray that body is met; what is on none comes before or after them all. */
  readonly depth: number;
}

/** What lies under (x, y), in the list's order. `through`: hidden bodies and what the model hides too. */
export function rowsAt(x: number, y: number, through: boolean = prefs().select_other_hidden): { readonly rows: readonly OtherRow[]; readonly total: number } {
  const d = useStore.getState().dialog, sk = activeSketch();
  const found = [...(sk && takesSketchItems(d) ? sketchAt(x, y, sk, d) : []), ...modelUnder(x, y, d, through), ...dialogCurvesAt(x, y, d), ...regionsAt(x, y, d), ...sketchParts(x, y, d, through), ...canvasRow(x, y, d)];
  const seen = new Set<string>(), all = found.filter((f) => {
    const place = f.item.kind === "model" && "body" in f.sel ? (f.item.pick.placement ?? 0) : 0, key = `${place}\n${selKey(f.sel)}`;
    return !seen.has(key) && seen.add(key);
  });
  all.sort((a, b) => group(a) - group(b) || (group(a) === 1 ? a.depth - b.depth : 0) || a.kind - b.kind);
  const n = new Map<number, number>();
  const rows = all.filter(({ kind }) => (n.set(kind, (n.get(kind) ?? 0) + 1), n.get(kind)! <= MAX_PER_KIND)).map(({ item, sel }) => ({ item, sel, ...nameOf(item, sel), ...placeOf(item, sel) }));
  return { rows, total: all.length };
}

/** The open sketch's own points and curves first, then the other sketches' things and construction points, then the bodies',
 *  then the rest. */
const group = (f: Found): number => (f.item.kind === "sketch" && f.sel.kind !== "skcons" ? -1 : f.sel.kind === "cpoint" || f.item.kind === "sketch" || f.item.kind === "curve" || f.item.kind === "point" ? 0 : Number.isFinite(f.depth) ? 1 : 2);

const around = (x: number, y: number, r: number) => ({ rect: { x0: x - r, y0: y - r, x1: x + r, y1: y + r }, crossing: true, lasso: [] });

/** The distance (px) from (x, y) to the polyline through `pts`; a part behind the eye is left out. */
function reachOf(pts: readonly ({ x: number; y: number } | null)[], x: number, y: number): number {
  let best = Infinity;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[i + 1] ?? a;
    if (a && b) best = Math.min(best, segmentDistance(a, b, x, y));
  }
  return best;
}

function curveReach(sk: SketchView, id: string, x: number, y: number): number {
  const c = sk.curves.find((q) => q.id === id), w = c ? undefined : wiresOf(sk).find((q) => q.id === id);
  return c ? reachOf(curvePolyline(sk, c).map(projector(sk)), x, y) : w ? reachOf(w.pts.map((p) => toScreen(p)), x, y) : Infinity;
}

function sketchAt(x: number, y: number, sk: SketchView, d: Dialog | null): Found[] {
  const far = new Map<Item, number>();
  for (const item of sketchItems(around(x, y, SKETCH_POINT_PX), sk, d)) {
    if (item.kind !== "sketch") continue;
    const { kind, id } = item.sel;
    const p = kind === "skpoint" ? sk.points.find((q) => q.id === id) : undefined;
    const px = p ? reachOf([projector(sk)(p.pos)], x, y) : kind === "skcurve" ? curveReach(sk, id, x, y) : 0;
    if (px <= (kind === "skcurve" ? SKETCH_CURVE_PX : SKETCH_POINT_PX)) far.set(item, px);
  }
  // The origin, and 3D points: a click picks them, a box leaves them out.
  if (!d && sketchAllowed("skpoint")) {
    const origin = sk.points.find((q) => q.id === ORIGIN), px = origin ? reachOf([projector(sk)(origin.pos)], x, y) : Infinity;
    if (px <= SKETCH_POINT_PX) far.set({ kind: "sketch", sel: { kind: "skpoint", id: ORIGIN } }, px);
    for (const w of wiresOf(sk).filter(isPointWire)) {
      const at = reachOf([toScreen(w.fit[0]!)], x, y);
      if (at <= SKETCH_POINT_PX) far.set({ kind: "sketch", sel: { kind: "skpoint", id: w.id } }, at);
    }
  }
  const mid = !d && sketchAllowed("skmid") ? lineMidpointAt(sk, projector(sk), x, y, hidesLinked(sk)) : null;
  if (mid) far.set({ kind: "sketch", sel: { kind: "skmid", id: mid.line } }, mid.d);
  return [...far].sort((a, b) => a[1] - b[1]).flatMap(([item]) => (item.kind === "sketch" ? [{ item, sel: item.sel, kind: KIND[item.sel.kind], depth: Infinity }] : []));
}

/** What of the model the pointer is over: per body its corners, edges, faces along the ray and itself; then planes. */
function modelUnder(x: number, y: number, d: Dialog | null, through: boolean): Found[] {
  const input = pickInput(through);
  if (!input) return [];
  const s = useStore.getState(), mode = useSelectMode.getState(), accept = d ? input.accept : new Set(modelKinds(mode));
  const ray = rayAt(x, y), from = ray.origin.toArray() as V3, along = ray.direction.toArray() as V3;
  const hidden = through ? new Set<string>() : input.hidden;
  const slack = 0.02 * view.pickRadius;
  // A section's cut face hides the faces behind it even where the list reaches the hidden, and stands for its body
  // (viewport.rs pick_hits: the cap). What the section cuts away is not in the meshes, so it is not in the list.
  const cap = nearestCap(from, along, input), uncovered = (t: number) => !cap || t <= cap.distance;
  const bodies = input.bodies.flatMap((b) => {
    const mesh = input.meshes.get(b.meshId);
    if (!mesh || hidden.has(b.name)) return [];
    const own = nearestCap(from, along, input, b)?.distance;
    return [{ b, mesh, faces: rayFaces(mesh, from, along).filter((f) => uncovered(f.distance)), cut: own !== undefined && uncovered(own) ? own : undefined }];
  });
  const face = bodies.reduce<{ distance: number; flat: Parameters<typeof hiddenBehind>[2] } | null>((best, { b, faces: [f] }) => (f && (!best || f.distance < best.distance) ? { distance: f.distance, flat: b.faces[f.face]?.flat } : best), null);
  const front = cap && !(face && face.distance <= cap.distance) ? { distance: cap.distance, flat: { origin: ray.at(cap.distance, new THREE.Vector3()).toArray() as Vec3, normal: cap.normal } } : face;
  const covered = !through && front && !input.wireframe ? hiddenBehind({ origin: from, dir: along }, front.distance, front.flat, slack) : () => false;
  const depthOf = (p: Vec3): number => (p[0] - from[0]) * along[0] + (p[1] - from[1]) * along[1] + (p[2] - from[2]) * along[2];
  const reach = pixelReach(EDGE_PX);
  const out: Found[] = [];
  for (const { b, mesh, faces, cut } of bodies) {
    const place = b.placement === undefined ? {} : { placement: b.placement };
    const own: { sel: Sel; px: number; at: Vec3; t: number }[] = [];
    if (accept.has("vertex")) {
      (b.vertices ?? []).forEach((v, index) => {
        const q = toScreen(v.point), px = q ? Math.hypot(q.x - x, q.y - y) : Infinity;
        if (px <= VERTEX_PX && !cutAway(input, v.point) && !covered(v.point)) own.push({ sel: { kind: "vertex", body: b.name, index }, px, at: v.point, t: depthOf(v.point) });
      });
    }
    if (accept.has("edge")) {
      for (const index of edgesNear(mesh, from, along, reach)) {
        const e = mesh.edges[index]!;
        let best: { px: number; at: Vec3 } | null = null;
        for (let i = e.start; i + 1 < e.start + e.count; i += 2) {
          const p = [...mesh.lines.subarray(3 * i, 3 * i + 3)] as unknown as Vec3, q = [...mesh.lines.subarray(3 * i + 3, 3 * i + 6)] as unknown as Vec3;
          const px = reachOf([toScreen(p), toScreen(q)], x, y);
          if (px > EDGE_PX || (best && px >= best.px) || !toScreen(p) || !toScreen(q)) continue;
          const at = raySegmentClosest(ray.origin, ray.direction, p as V3, q as V3);
          if (!covered(at)) best = { px, at };
        }
        if (best) own.push({ sel: { kind: "edge", body: b.name, index }, ...best, t: depthOf(best.at) });
      }
    }
    // Behind the front face only with what is hidden asked for; of a dialog's own input every body takes one face.
    const met = through ? faces : faces.slice(0, 1);
    if (accept.has("face")) for (const f of met) own.push({ sel: { kind: "face", body: b.name, index: f.face }, px: f.distance, at: ray.at(f.distance, new THREE.Vector3()).toArray() as Vec3, t: f.distance });
    const first = Math.min(faces[0]?.distance ?? Infinity, cut ?? Infinity), depth = Math.min(...own.map((o) => o.t), first);
    own.sort((p, q) => KIND[p.sel.kind as "face"] - KIND[q.sel.kind as "face"] || p.px - q.px);
    for (const { sel, at } of own) {
      const pick: Pick = { sel, point: new THREE.Vector3(...at), ...place };
      const shown = d ? sel : objectOf(pick, s.snapshot);
      out.push({ item: { kind: "model", pick }, sel: shown, kind: KIND[shown.kind as "face"], depth });
    }
    // The body itself, from a face or a cut face; in a whole-object mode a face stands for what it belongs to already.
    // With no dialog out `accept` has the body where a cut face may be picked (selectMode.ts modelKinds).
    const whole = accept.has("body") ? d !== null || !faces.length || !wholeMode(mode.mode) : !wholeMode(mode.mode) && accept.has("face") && faces.length > 0;
    if (whole && first < Infinity) {
      const pick: Pick = { sel: { kind: "body", body: b.name }, point: ray.at(first, new THREE.Vector3()), ...place }, sel = d ? pick.sel : objectOf(pick, s.snapshot);
      out.push({ item: { kind: "model", pick }, sel, kind: KIND[sel.kind as "body"], depth });
    }
  }
  return [...out, ...planesUnder(ray, input, accept, front && !through ? front.distance + slack : Infinity), ...axesAndPointsUnder(x, y, ray, input, accept, covered)];
}

/** The construction axes and points of `input` as near the pointer as a click reaches (pick.ts), nearest first. A point is
 *  drawn over the model; an axis `covered` by it is none, unless a dialog waits for an axis. */
function axesAndPointsUnder(x: number, y: number, ray: THREE.Ray, input: PickInput, accept: ReadonlySet<Sel["kind"]>, covered: (p: Vec3) => boolean): Found[] {
  const met: { sel: Sel; px: number; at: V3 }[] = [];
  if (accept.has("cpoint")) for (const p of input.points ?? []) met.push({ sel: { kind: "cpoint", step: p.id }, px: reachOf([toScreen(p.at)], x, y), at: p.at });
  if (accept.has("caxis")) {
    for (const { id, ends } of input.axes ?? []) {
      const seen = inFront(...ends);
      if (!seen) continue;
      const at = raySegmentClosest(ray.origin, ray.direction, ...seen);
      if (input.axesXray || !covered(at)) met.push({ sel: { kind: "caxis", step: id }, px: reachOf(seen.map((p) => toScreen(p)), x, y), at });
    }
  }
  return met
    .filter((m) => m.px <= (m.sel.kind === "cpoint" ? POINT_PX : AXIS_PX))
    .sort((a, b) => a.px - b.px)
    .map(({ sel, at }) => ({ item: { kind: "model", pick: { sel, point: new THREE.Vector3(...at) } }, sel, kind: KIND[sel.kind as "caxis"], depth: Infinity }));
}

/** The origin planes and construction planes of `input` that the ray meets, nearest first; none past `within` unless a dialog
 *  waits for a plane, which draws them through the model. */
function planesUnder(ray: THREE.Ray, input: PickInput, accept: ReadonlySet<Sel["kind"]>, within: number): Found[] {
  const met: { sel: Sel; t: number }[] = [];
  if (accept.has("plane") && input.planeSize > 0) {
    for (const name of ["XY", "XZ", "YZ"] as PlaneName[]) {
      const [a, b, c, e] = planeCorners(name, input.planeSize);
      const at = ray.intersectTriangle(a!, b!, c!, false, new THREE.Vector3()) ?? ray.intersectTriangle(a!, c!, e!, false, new THREE.Vector3());
      if (at) met.push({ sel: { kind: "plane", name }, t: at.distanceTo(ray.origin) });
    }
  }
  if (accept.has("cplane")) {
    for (const p of input.planes ?? []) {
      const t = rayPlane({ origin: ray.origin.toArray() as Vec3, dir: ray.direction.toArray() as Vec3 }, p);
      if (t !== null) met.push({ sel: { kind: "cplane", step: p.id }, t });
    }
  }
  return met
    .filter((m) => input.planesXray || m.t <= within)
    .sort((a, b) => a.t - b.t)
    .map(({ sel, t }) => ({ item: { kind: "model", pick: { sel, point: ray.at(t, new THREE.Vector3()) } }, sel, kind: KIND.plane, depth: Infinity }));
}

/** The curves of shown sketches under the pointer, for a dialog's curve input. */
function dialogCurvesAt(x: number, y: number, d: Dialog | null): Found[] {
  const snap = useStore.getState().snapshot;
  return curveItems(around(x, y, EDGE_PX), d)
    .flatMap((item) => {
      const sk = item.kind === "curve" ? (snap?.sketches.find((k) => k.stepId === item.sketch) ?? null) : null;
      return sk && item.kind === "curve" ? [{ item, px: curveReach(sk, item.curve, x, y) }] : [];
    })
    .filter((f) => f.px <= EDGE_PX)
    .sort((a, b) => a.px - b.px)
    .map(({ item }) => ({ item, sel: selOf(item), kind: KIND.skcurve, depth: Infinity }));
}

/** The regions under the pointer, for a dialog's Profile input: one a sketch. */
function regionsAt(x: number, y: number, d: Dialog | null): Found[] {
  return profileSketches(d).flatMap((sketch): Found[] => {
    const p = toSketch(sketch, x, y), index = p ? profileAt(sketch, p) : null;
    if (index === null) return [];
    const item: Item = { kind: "region", sketch, index };
    return [{ item, sel: selOf(item), kind: KIND.region, depth: Infinity }];
  });
}

/** The points, curves and regions of the finished sketches there, with no dialog out (shownPick.ts). */
function sketchParts(x: number, y: number, d: Dialog | null, through: boolean): Found[] {
  const input = d ? null : pickInput(through);
  if (!input) return [];
  return sketchPartsAt(x, y, input, through).filter((p) => !p.covered).map((p) => ({ item: itemOfPart(p), sel: p.sel, kind: KIND[p.sel.kind], depth: Infinity }));
}

export function itemOfPart({ sel, sketch }: ShownPart): Item {
  return sel.kind === "region" ? { kind: "region", sketch, index: sel.index } : sel.kind === "excurve" ? { kind: "curve", sketch: sel.sketch, curve: sel.id } : { kind: "point", sketch: sel.sketch, point: sel.id };
}

function canvasRow(x: number, y: number, d: Dialog | null): Found[] {
  const hit = d ? null : canvasAt(x, y);
  if (!hit) return [];
  const sel: Sel = { kind: "canvas", id: hit.id };
  return [{ item: { kind: "model", pick: { sel, point: new THREE.Vector3() } }, sel, kind: KIND.canvas, depth: Infinity }];
}

// ---- names (select_other.rs label, icon) ------------------------------------------------------------------------------

const CURVE_NAME: Readonly<Record<SketchCurve["type"], string>> = { line: "Line", circle: "Circle", arc: "Arc", spline: "Spline", ellipse: "Ellipse" };
const CURVE_ICON: Readonly<Record<SketchCurve["type"], string>> = { line: "line", circle: "circle", arc: "arc_tangent", spline: "spline", ellipse: "ellipse" };

const numberOf = (id: string): string | null => /(\d+)$/.exec(id)?.[1] ?? null;

/** "Line 3", with what it is besides: a construction, projected or intersected curve. */
export function curveLabel(sk: SketchView, id: string): string {
  const c = sk.curves.find((q) => q.id === id);
  if (!c) return wiresOf(sk).some((w) => w.id === id) ? `3D Curve ${numberOf(id) ?? 0}` : id;
  const like = sk.curves.filter((q) => q.type === c.type);
  const link = c.link === undefined ? undefined : sk.links?.find((l) => l.id === c.link);
  return `${CURVE_NAME[c.type]} ${numberOf(id) ?? like.indexOf(c) + 1}${c.link !== undefined ? (link?.kind === "intersect" ? " (intersected)" : " (projected)") : c.construction ? " (construction)" : ""}`;
}

/** "Point (arc 2 centre)": the role it plays in the first curve that uses it. */
export function pointLabel(sk: SketchView, id: string): string {
  if (id === ORIGIN) return "Origin";
  const p = sk.points.find((q) => q.id === id);
  if (!p) return wiresOf(sk).some((w) => w.id === id) ? `3D Point ${numberOf(id) ?? 0}` : id;
  const fixed = p.fixed || sk.constraints.some((k) => k.kind.kind === "fix" && k.kind.point === id);
  for (const c of sk.curves) {
    const role =
      (c.type === "line" || c.type === "arc") && c.start === id ? "start"
      : (c.type === "line" || c.type === "arc") && c.end === id ? "end"
      : c.type !== "line" && c.type !== "spline" && c.center === id ? "centre"
      : c.type === "ellipse" && c.major === id ? "major axis end"
      : c.type === "spline" && c.points.includes(id) ? `point ${c.points.indexOf(id) + 1}`
      : null;
    if (role) return `Point (${CURVE_NAME[c.type].toLowerCase()} ${numberOf(c.id) ?? 0} ${role}${fixed ? ", fixed" : ""})`;
  }
  return `Point ${numberOf(id) ?? sk.points.indexOf(p) + 1}${fixed ? " (fixed)" : ""}`;
}

/** A row's name on its own and, where it differs, under its body or sketch. */
function nameOf(item: Item, sel: Sel): { label: string; short: string; icon: string } {
  const { label, short, icon } = nameIn(item, sel);
  return { label, short: short ?? label, icon };
}

function nameIn(item: Item, x: Sel): { label: string; short?: string; icon: string } {
  const snap = useStore.getState().snapshot!, sk = activeSketch();
  if (item.kind === "region") return { label: `Profile ${item.index + 1} · ${sketchName(snap, item.sketch.stepId) ?? "a sketch"}`, short: `Profile ${item.index + 1}`, icon: "sketch" };
  if (item.kind === "curve") {
    const from = snap.sketches.find((k) => k.stepId === item.sketch)!;
    const name = curveLabel(from, item.curve);
    return { label: `${name} · ${sketchName(snap, item.sketch) ?? "a sketch"}`, short: name, icon: CURVE_ICON[from.curves.find((c) => c.id === item.curve)?.type ?? "spline"] };
  }
  if (item.kind === "point") {
    const name = pointLabel(snap.sketches.find((k) => k.stepId === item.sketch)!, item.point);
    return { label: `${name} · ${sketchName(snap, item.sketch) ?? "a sketch"}`, short: name, icon: "point" };
  }
  switch (x.kind) {
    case "skpoint": return { label: sk ? pointLabel(sk, x.id) : x.id, icon: "point" };
    case "skmid": return { label: `MID · ${sk ? curveLabel(sk, x.id) : x.id}`, icon: "point" };
    case "skcurve": return { label: sk ? curveLabel(sk, x.id) : x.id, icon: CURVE_ICON[sk?.curves.find((c) => c.id === x.id)?.type ?? "spline"] };
    case "skcons": return { label: `Constraint ${x.id}`, icon: "dimension" };
    case "vertex": return { label: `Vertex · ${x.body}`, short: "Vertex", icon: "point" };
    case "edge": return { label: `Edge ${x.index + 1} · ${x.body}`, short: `Edge ${x.index + 1}`, icon: "fillet" };
    case "face": return { label: `Face ${x.index + 1} · ${x.body}`, short: `Face ${x.index + 1}`, icon: "presspull" };
    case "body": return { label: `Body · ${x.body}`, short: x.body, icon: "body" };
    case "feature": return { label: featureList(snap).find((f) => f.step === x.step)?.name ?? x.step, icon: "presspull" };
    case "component": return { label: snap.state.components?.find((c) => c.id === x.id)?.name ?? x.id, icon: "component" };
    case "occurrence": return { label: placeLabel(x.path, snap), short: occurrenceAt(x.path, snap)?.name ?? "Component", icon: "component" };
    case "plane": return { label: `${x.name} Plane`, icon: "plane" };
    case "cplane": return { label: datumById(x.step)?.name ?? x.step, icon: "plane" };
    case "caxis": return { label: datumById(x.step)?.name ?? x.step, icon: "axis" };
    case "cpoint": return { label: datumById(x.step)?.name ?? x.step, icon: "point" };
    case "canvas": return { label: canvasById(x.id)?.name ?? "Canvas", icon: "canvas" };
    case "joint": return { label: snap.state.joints?.find((j) => j.id === x.id)?.name ?? "Joint", icon: "joint" };
    default: return { label: x.kind, icon: "select" };
  }
}

/** The occurrences of `path`, outermost first (select_other.rs occurrence_chain). */
function placesOf(path: readonly string[], snap: Snapshot): Group[] {
  return path.map((id, k) => ({ key: `place:${path.slice(0, k + 1).join("/")}`, name: snap.state.occurrences?.find((o) => o.id === id)?.name ?? id, kind: "component", place: path.slice(0, k + 1) }));
}

/** The component `id` and those around it, outermost first, without the root (component_chain). */
function componentsOf(id: string | undefined): Group[] {
  const all = useStore.getState().snapshot?.state.components ?? [], out: Group[] = [];
  for (let at = id; at !== undefined && at !== ROOT_COMPONENT && out.length < all.length; ) {
    const c = all.find((q) => q.id === at);
    if (!c) break;
    out.unshift({ key: `component:${c.id}`, name: c.name, kind: "component" });
    at = c.parent;
  }
  return out;
}

/** What the browser lists the row under, and the chip it goes with (select_other.rs hierarchy_for). */
function placeOf(item: Item, x: Sel): Omit<TreeRow, "label" | "short" | "icon"> {
  const snap = useStore.getState().snapshot!;
  const inSketch = (sk: SketchView | null | undefined): Group[] => (sk ? [...componentsOf(sk.component), { key: `sketch:${sk.stepId}`, name: sketchName(snap, sk.stepId) ?? "a sketch", kind: "sketch" }] : []);
  if (item.kind === "region") return { category: "sketch", groups: inSketch(item.sketch) };
  if (item.kind === "curve" || item.kind === "point") return { category: "sketch", groups: inSketch(snap.sketches.find((k) => k.stepId === item.sketch)) };
  if (item.kind === "sketch") return { category: "sketch", groups: inSketch(activeSketch()) };
  const category = categoryOf(x.kind);
  switch (x.kind) {
    case "vertex": case "edge": case "face": case "body": {
      const place = item.pick.placement ?? 0, body = snap.bodies.find((b) => b.name === x.body && (b.placement ?? 0) === place);
      return { category, own: x.kind === "body", groups: [...placesOf(body ? placeOfBody(body, snap) : [], snap), { key: `body:${x.body}${place ? `@${place}` : ""}`, name: x.body, kind: "body" }] };
    }
    case "component": return { category, own: true, groups: componentsOf(x.id) };
    case "occurrence": return { category, own: true, groups: placesOf(x.path, snap) };
    case "feature": return { category, groups: componentsOf(snap.steps.find((s) => s.stepId === x.step)?.component) };
    default: return { category, groups: [] };
  }
}

// ---- the open list ------------------------------------------------------------------------------------------------------

export interface OtherList {
  /** The pixel it lists, in the viewport. */
  readonly x: number;
  readonly y: number;
  readonly rows: readonly OtherRow[];
  readonly total: number;
  /** Shift or Ctrl/Cmd was held when it opened: a row adds. */
  readonly add: boolean;
  /** The row the pointer is on, or the place of the group it is on. */
  readonly lit: number | readonly string[] | null;
  /** The chip that is on (null: all), and the groups folded (otherTree.ts). */
  readonly filter: Category | null;
  readonly folded: ReadonlySet<string>;
}

export const useSelectOther = create<{ list: OtherList | null }>()(() => ({ list: null }));

export function closeSelectOther(): void {
  if (!useSelectOther.getState().list) return;
  useSelectOther.setState({ list: null });
  useStore.getState().setHover(null);
}

onDesignLeft(closeSelectOther);
// Its rows name things of one state of the design, for one input of one dialog.
useStore.subscribe((s, was) => {
  if (s.snapshot?.state.revision !== was.snapshot?.state.revision || s.dialog !== was.dialog || s.tool !== was.tool) closeSelectOther();
});

/** Opens the list for the pixel (x, y) of the viewport; says so when nothing is there. */
export function openSelectOther(x: number, y: number, add = false): boolean {
  const s = useStore.getState();
  if (!s.snapshot || s.tool || s.replay || s.busy || ownPress(s.dialog)) return false;
  const { rows, total } = rowsAt(x, y);
  if (!rows.length) {
    s.say("Nothing to select here");
    return false;
  }
  s.setHover(null);
  useSelectOther.setState({ list: { x, y, rows, total, add, lit: null, filter: null, folded: new Set() } });
  return true;
}

/** Lights row `at`, or the place `at` of a group's heading (null: none). */
export function hoverOther(at: number | readonly string[] | null): void {
  const { list } = useSelectOther.getState();
  if (!list || list.lit === at) return;
  useSelectOther.setState({ list: { ...list, lit: at } });
  useStore.getState().setHover(at === null ? null : typeof at === "number" ? (list.rows[at]?.sel ?? null) : { kind: "occurrence", path: at });
}

/** A click on a chip: only its kind is listed; on the one that is on, all again. */
export function filterOther(category: Category | null): void {
  const { list } = useSelectOther.getState();
  if (!list) return;
  useSelectOther.setState({ list: { ...list, filter: list.filter === category ? null : category, lit: null } });
  useStore.getState().setHover(null);
}

/** Folds the group `key`, or opens it. */
export function foldOther(key: string): void {
  const { list } = useSelectOther.getState();
  if (!list) return;
  const folded = new Set(list.folded);
  if (!folded.delete(key)) folded.add(key);
  useSelectOther.setState({ list: { ...list, folded } });
}

/** Takes the place of a group's heading (select_other.rs choose_occurrence): only a selection holds one, so with a
 *  dialog out the heading folds instead. */
export function chooseOtherPlace(path: readonly string[], add = false): void {
  const { list } = useSelectOther.getState();
  closeSelectOther();
  if (!list) return;
  const sel: Sel = { kind: "occurrence", path }, adds = add || list.add;
  useStore.getState().select(sel, adds ? "toggle" : "replace");
  if (!adds) noteClick(list.x, list.y, sel, -Infinity);
}

/** Takes row `i`, as a click on what it names; `add` as Shift or Ctrl/Cmd. */
export function chooseOther(i: number, add = false): void {
  const { list } = useSelectOther.getState(), row = list?.rows[i];
  closeSelectOther();
  if (!list || !row) return;
  const adds = add || list.add;
  take(row.item, adds);
  if (!adds && !useStore.getState().dialog) noteClick(list.x, list.y, row.sel, -Infinity);
}

// ---- press and hold ---------------------------------------------------------------------------------------------------

let holding: ReturnType<typeof setTimeout> | null = null;

/** A press that opens the list by being held. `held` runs then, also over nothing: the press is no click or drag any more. */
export function holdPress(x: number, y: number, add: boolean, held: () => void): void {
  holdCancel();
  const s = useStore.getState();
  if (s.tool || s.busy || s.replay || !s.snapshot || ownPress(s.dialog)) return;
  const due = performance.now() + HOLD_MS;
  const fire = () => {
    holding = null;
    // After a stall the release may still wait in line behind this timer: it gets its turn first.
    if (performance.now() - due > STALL_MS && !waited) {
      waited = true;
      holding = setTimeout(fire, STALL_MS);
    } else {
      openSelectOther(x, y, add);
      held();
    }
  };
  let waited = false;
  holding = setTimeout(fire, HOLD_MS);
}

/** Whether a press is being held that may still open the list. */
export const isHeld = (): boolean => holding !== null;

/** The press moved or ended before the list opened. */
export function holdCancel(): void {
  if (holding !== null) clearTimeout(holding);
  holding = null;
}

// ---- click cycling ----------------------------------------------------------------------------------------------------

let last: { readonly x: number; readonly y: number; readonly at: number; readonly chosen: string; readonly selection: readonly Sel[]; readonly key: string } | null = null;

/** What a repeated click must find unchanged: the model, the view, the sketch and the filters. */
function cycleKey(): string {
  const s = useStore.getState(), { mode, off } = useSelectMode.getState();
  return JSON.stringify([s.snapshot?.state.revision, s.snapshot?.state.activeSketch, camera.get(), mode, [...off], s.dialog?.kind, [...s.hiddenBodies]]);
}

/** A plain click selected `sel` at (x, y) at the time `at`. */
export function noteClick(x: number, y: number, sel: Sel | null, at: number): void {
  last = sel && { x, y, at, chosen: selKey(sel), selection: useStore.getState().selection, key: cycleKey() };
}

/** A plain click at (x, y): when it repeats the last one with nothing changed since, it selects the next thing there and
 *  this returns true. */
export function cycleClick(x: number, y: number, at: number): boolean {
  const s = useStore.getState(), was = last;
  if (!was || s.dialog || at - was.at < DOUBLE_MS || Math.hypot(x - was.x, y - was.y) > CYCLE_SLOP || was.selection !== s.selection || was.key !== cycleKey()) return false;
  // One thing drawn in two places is one to select, in the place it is met first.
  const keys = new Set<string>(), rows = rowsAt(x, y, false).rows.filter((r) => !keys.has(selKey(r.sel)) && keys.add(selKey(r.sel)));
  if (rows.length < 2) return false;
  const next = (rows.findIndex((r) => selKey(r.sel) === was.chosen) + 1) % rows.length, row = rows[next]!;
  take(row.item, false);
  useStore.getState().say(`${row.label} (${next + 1} of ${rows.length})`);
  noteClick(was.x, was.y, row.sel, at);
  return true;
}
