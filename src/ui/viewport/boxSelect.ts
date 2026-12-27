// Box selection (ui-egui viewport.rs, the marquee: its press and release, box_select, box_takes_curve): a drag with the
// left button that starts on nothing a drag moves draws a rectangle or a lasso (view/boxSel.ts), and its release selects
// what it takes. In an open sketch that is its curves, 3D curves, points, dimensions and constraint glyphs, as far as the
// pick filters let them; on the model whole bodies and the regions of shown sketches; with a dialog open what its active
// input takes, edges before faces before bodies. Shift or Ctrl/Cmd at the release adds. What a face in front hides is
// taken too, as upstream's box takes it, except a region of which nothing in the box is drawn. Upstream read at solidcraft
// 0b976da3 (ATTRIBUTION.md).

import * as THREE from "three";
import { create } from "zustand";
import { ROOT_COMPONENT } from "../../log/document";
import type { DisplayTessellation, Vec3 } from "../../kernel/types";
import type { SketchView } from "../../ops/cadops";
import { boxFromDrag, boxTakes, lassoThrough, type BoxSel, type Px } from "../../view/boxSel";
import { curvePolyline } from "../../sketch/geom";
import { curvePoints, ORIGIN } from "../../sketch/model";
import { choosesPiece } from "./splitPick";
import { annotations } from "../sketch/SketchOverlay";
import { isPointWire, wiresOf } from "../sketch/wires";
import { activeSketch, hidesLinked, projector } from "../sketch/tools";
import { onDesignLeft, useStore, type Dialog } from "../store";
import { sketchAllowed, useSelectMode } from "./selectMode";
import { takeItems, type Item } from "./take";
import type { PickInput } from "./pick";
import { shownSketches } from "./planePick";
import { toWorld } from "./scene";
import { drawnAt } from "./shownPick";
import { curveSketches, profileSketches } from "./dialogPicks";
import { onPlane, toScreen } from "./view";
import { pickInput } from "./Viewport";

/** The box being dragged, for its drawing (SelectOverlay.tsx); null when there is none. */
export const useBox = create<{ box: BoxSel | null; inSketch: boolean }>()(() => ({ box: null, inSketch: false }));

let path: Px[] | null = null;

onDesignLeft(() => void boxCancel());
// A tool or dialog that opens or closes mid-drag takes the gesture over.
useStore.subscribe((s, was) => {
  if (path && (s.tool !== was.tool || s.dialog?.kind !== was.dialog?.kind)) boxCancel();
});

const CANVAS_PRESSES: ReadonlySet<Dialog["kind"]> = new Set(["insertCanvas", "calibrateCanvas", "straightenCanvas", "traceCanvas"]);

/** Whether a press in the view is the dialog's own: it places an image, points on one or a move's handles, or picks the
 *  piece a split keeps. It draws no box and, held, opens no list. */
export const ownPress = (d: Dialog | null): boolean => d !== null && (CANVAS_PRESSES.has(d.kind) || choosesPiece(d) || (d.kind === "sketchMove" && d.anchor));

/** A left press at (x, y) that grabbed nothing: moving on from it draws a box. */
export function boxPress(x: number, y: number): void {
  const s = useStore.getState(), d = s.dialog;
  path = s.tool || s.busy || d?.kind === "createSketch" || ownPress(d) ? null : [{ x, y }];
}

/** The press moved to (x, y), past a click's reach. */
export function boxMove(x: number, y: number): void {
  if (!path) return;
  path.push({ x, y });
  const box = useSelectMode.getState().lasso ? lassoThrough(path) : boxFromDrag(path[0]!, { x, y });
  useBox.setState({ box, inSketch: activeSketch() !== null });
}

/** Drops the box; whether one was being drawn. */
export function boxCancel(): boolean {
  const had = useBox.getState().box !== null;
  path = null;
  if (had) useBox.setState({ box: null });
  return had;
}

/** The release: selects what the box takes. `add`: Shift or Ctrl/Cmd held. */
export function boxRelease(add: boolean): void {
  const { box } = useBox.getState();
  boxCancel();
  if (box) takeItems(itemsIn(box), add);
}

/** Whether the box takes the polyline through projected points; never one with a point behind a perspective eye. */
const takes = (box: BoxSel, pts: readonly (Px | null)[]): boolean => pts.every((p) => p !== null) && boxTakes(box, pts as readonly Px[]);

type P3 = readonly [number, number, number];
/** Whether the box takes a drawn thing made of `parts`: a window all of them, a crossing any. A part partly behind the eye
 *  is in no window. */
function takesParts(box: BoxSel, parts: readonly (readonly P3[])[]): boolean {
  const one = (p: readonly P3[]) => takes(box, p.map((q) => toScreen(q as Vec3)));
  return box.crossing ? parts.some(one) : parts.length > 0 && parts.every(one);
}

/** Whether a box or a pick in the open sketch goes to the sketch's own things: no dialog is out, or one that takes them. */
export const takesSketchItems = (d: Dialog | null): boolean => !d || d.kind === "sketchPattern" || d.kind === "sketchMove" || d.kind === "offset";

/** What `box` takes now. */
export function itemsIn(box: BoxSel): Item[] {
  const s = useStore.getState(), sk = activeSketch(), d = s.dialog;
  if (!s.snapshot) return [];
  if (sk && takesSketchItems(d)) return sketchItems(box, sk, d);
  return [...modelItems(box, d), ...curveItems(box, d), ...regionItems(box, d)];
}

export function sketchItems(box: BoxSel, sk: SketchView, d: Dialog | null): Item[] {
  const project = projector(sk), out: Item[] = [], missed = new Set<string>();
  const curves = !d || d.kind === "offset" || d.kind === "sketchPattern" || (d.kind === "sketchMove" && d.input === 0);
  const points = !d || (d.kind === "sketchPattern" && (d.input === 0 || (d.input === 1 && d.command === "sketch.pattern.circular"))) || d.kind === "sketchMove";
  const shown = (x: { readonly link?: unknown }) => x.link === undefined || !hidesLinked(sk);
  // The filters say what a selection takes: a dialog's input knows what it takes, as for a click (SketchOverlay.tsx sketchSelAt).
  if (curves && (d || sketchAllowed("skcurve"))) {
    for (const c of sk.curves) {
      if (!shown(c)) continue;
      if (takes(box, curvePolyline(sk, c).map(project))) out.push({ kind: "sketch", sel: { kind: "skcurve", id: c.id } });
      // Delete takes a point's curves with it: a window leaves a point out when it leaves out one of its curves (#33163).
      else if (!d && !box.crossing) for (const p of curvePoints(c)) missed.add(p);
    }
    if (!d) for (const w of wiresOf(sk)) if (!isPointWire(w) && takesParts(box, [w.pts])) out.push({ kind: "sketch", sel: { kind: "skcurve", id: w.id } });
  }
  if (points && (d || sketchAllowed("skpoint"))) {
    for (const p of sk.points) if (p.id !== ORIGIN && !missed.has(p.id) && shown(p) && takes(box, [project(p.pos)])) out.push({ kind: "sketch", sel: { kind: "skpoint", id: p.id } });
  }
  if (d) return out;
  const { glyphs, dims } = annotations(sk);
  if (sketchAllowed("skcons", true)) {
    for (const { id, at, half: { w, h } } of dims) if (boxTakes(box, [{ x: at.x - w, y: at.y - h }, { x: at.x + w, y: at.y - h }, { x: at.x + w, y: at.y + h }, { x: at.x - w, y: at.y + h }])) out.push({ kind: "sketch", sel: { kind: "skcons", id } });
  }
  if (sketchAllowed("skcons")) for (const g of glyphs) if (boxTakes(box, [g])) out.push({ kind: "sketch", sel: { kind: "skcons", id: g.id } });
  return out;
}

/** The bodies, faces or edges the box takes: whole bodies with no dialog, else what its active input takes. */
function modelItems(box: BoxSel, d: Dialog | null): Item[] {
  const s = useStore.getState(), input = pickInput();
  if (!input) return [];
  const kind = !d ? "body" : (["edge", "face", "body"] as const).find((k) => input.accept.has(k));
  if (!kind) return [];
  // Bodies boxed for a selection or to be moved are the active component's (viewport.rs scoped_bodies).
  const scoped = kind === "body" && (!d || d.kind === "moveBodies");
  const active = s.snapshot!.state.activeComponent ?? ROOT_COMPONENT;
  const parent = new Map((s.snapshot!.state.components ?? []).map((c) => [c.id, c.parent]));
  const inScope = (id: string | undefined): boolean => active === ROOT_COMPONENT || (id !== undefined && id !== ROOT_COMPONENT && (id === active || inScope(parent.get(id))));
  const out = new Map<string, Item>();
  for (const b of input.bodies) {
    const mesh = input.meshes.get(b.meshId);
    if (!mesh || input.hidden.has(b.name) || (scoped && !inScope(b.component))) continue;
    const place = b.placement === undefined ? {} : { placement: b.placement };
    const put = (key: string, item: Item) => void (out.has(key) || out.set(key, item));
    if (kind === "body") {
      // By its edges; an imported mesh by the lines drawn on it, or by its triangles when it is smooth all over. Of a body a
      // section cuts, what is left of it, with the outline of the cut.
      const cut = input.section?.bodies.get(b)?.lines ?? NO_LINES;
      const drawn = [...paired(linePoints(mesh.lines, 0, mesh.lines.length / 3)), ...paired(linePoints(cut, 0, cut.length / 3))];
      if (takesParts(box, drawn.length ? drawn : triangles(mesh))) put(b.name, { kind: "model", pick: { sel: { kind: "body", body: b.name }, point: new THREE.Vector3(), ...place } });
    } else if (kind === "edge") {
      mesh.edges.forEach((e, index) => {
        if (takesParts(box, paired(linePoints(mesh.lines, e.start, e.count)))) put(`${b.name}\n${index}`, { kind: "model", pick: { sel: { kind: "edge", body: b.name, index }, point: new THREE.Vector3(...e.midpoint), ...place } });
      });
    } else {
      mesh.faces.forEach((f, index) => {
        if (f.count >= 3 && takesParts(box, outline(mesh, index))) put(`${b.name}\n${index}`, { kind: "model", pick: { sel: { kind: "face", body: b.name, index }, point: middle(mesh, f.start), ...place } });
      });
    }
  }
  return [...out.values()];
}

const at3 = (a: Float32Array, i: number): Vec3 => [a[3 * i]!, a[3 * i + 1]!, a[3 * i + 2]!];

const NO_LINES = new Float32Array(0);
const linePoints = (lines: Float32Array, start: number, count: number): P3[] => Array.from({ length: count }, (_, i) => at3(lines, start + i));

/** Segment pairs, each as a polyline of its own. */
const paired = (pts: readonly P3[]): P3[][] => Array.from({ length: Math.floor(pts.length / 2) }, (_, i) => [pts[2 * i]!, pts[2 * i + 1]!]);

const triangles = (mesh: DisplayTessellation): P3[][] => Array.from({ length: Math.floor(mesh.indices.length / 3) }, (_, i) => [0, 1, 2, 0].map((k) => at3(mesh.positions, mesh.indices[3 * i + k]!)));

/** The middle of a mesh's triangle at `start` in its indices. */
function middle(mesh: DisplayTessellation, start: number): THREE.Vector3 {
  const v = new THREE.Vector3();
  for (let k = 0; k < 3; k++) v.add(new THREE.Vector3(...at3(mesh.positions, mesh.indices[start + k]!)));
  return v.divideScalar(3);
}

/** A face's outline: the sides of its triangles that no other of them shares; all of them for a face with no outline (a
 *  whole sphere). */
function outline(mesh: DisplayTessellation, index: number): P3[][] {
  const f = mesh.faces[index]!, sides = new Map<string, { n: number; seg: P3[] }>();
  const key = (p: P3) => p.map((v) => Math.round(v * 1e4)).join(",");
  for (let i = f.start; i + 2 < f.start + f.count; i += 3) {
    const t = [0, 1, 2].map((k) => at3(mesh.positions, mesh.indices[i + k]!));
    for (let k = 0; k < 3; k++) {
      const a = t[k]!, b = t[(k + 1) % 3]!, [ka, kb] = [key(a), key(b)];
      if (ka === kb) continue;
      const id = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`, side = sides.get(id);
      if (side) side.n++;
      else sides.set(id, { n: 1, seg: [a, b] });
    }
  }
  const all = [...sides.values()], rim = all.filter((x) => x.n === 1);
  return (rim.length ? rim : all).map((x) => x.seg);
}

/** The curves of shown sketches the box takes for a dialog's curve input; Intersect's when the box took nothing of the
 *  model. The filters say what a selection takes, not a dialog, so that a box takes what a click does (upstream's box
 *  leaves out here what they switch off, its click does not). */
export function curveItems(box: BoxSel, d: Dialog | null): Item[] {
  if (!d || (d.kind === "intersect" && modelItems(box, d).length)) return [];
  const from = curveSketches(d), crossed = d.kind === "intersect";
  return from.flatMap((k): Item[] => {
    const flat = k.curves.filter((c) => (d.kind === "rib" || crossed || !c.construction) && takes(box, curvePolyline(k, c).map(projector(k))));
    const wires = d.kind === "pipe" || d.kind === "sweep" ? wiresOf(k).filter((w) => !isPointWire(w) && takesParts(box, [w.pts])) : [];
    return [...flat, ...wires].map((c) => ({ kind: "curve", sketch: k.stepId, curve: c.id }));
  });
}

/** How many points of a region's outline are asked whether a body hides them. */
const SHOWS_SAMPLES = 8;

/** The stretch of the segment a–b inside `r`, as fractions of it; null when none is. */
function within({ x0, y0, x1, y1 }: BoxSel["rect"], a: Px, b: Px): readonly [number, number] | null {
  let from = 0, to = 1;
  for (const [p, d, lo, hi] of [[a.x, b.x - a.x, x0, x1], [a.y, b.y - a.y, y0, y1]] as const) {
    if (d === 0) {
      if (p < lo || p > hi) return null;
      continue;
    }
    const [s, e] = d > 0 ? [(lo - p) / d, (hi - p) / d] : [(hi - p) / d, (lo - p) / d];
    from = Math.max(from, s), to = Math.min(to, e);
  }
  return from <= to ? [from, to] : null;
}

/** Whether the view draws the part of a region the box reaches (viewport.rs profile_shows). A window holds the whole
 *  region, so a point inside it or on its outline will do; a crossing takes it by the outline within the box, which is asked
 *  there, however narrow the box. `outer`: the outline in space, closed. */
function regionShows(box: BoxSel, outer: readonly P3[], sketch: SketchView, input: PickInput): boolean {
  const every = <T>(list: readonly T[]): T[] => list.filter((_, i) => i % Math.max(1, Math.ceil(list.length / SHOWS_SAMPLES)) === 0);
  if (!box.crossing) return every(outer).some((p) => drawnAt(p as Vec3, input));
  const { origin, normal } = sketch.frame;
  const reached = outer.flatMap((b, i) => {
    const p = i ? toScreen(outer[i - 1] as Vec3) : null, q = p && toScreen(b as Vec3), part = q && within(box.rect, p, q);
    return part ? [{ p, q, part }] : [];
  });
  const each = Math.ceil(SHOWS_SAMPLES / Math.max(1, reached.length));
  return every(reached).some(({ p, q, part: [from, to] }) =>
    Array.from({ length: each + 1 }, (_, k) => from + ((to - from) * k) / each).some((f) => {
      const at = onPlane(p.x + (q.x - p.x) * f, p.y + (q.y - p.y) * f, origin, normal);
      return at !== null && drawnAt(at, input);
    }),
  );
}

/** The regions of the shown sketches the box takes for the selection. In wireframe nothing hides them. */
function shownRegions(box: BoxSel): Item[] {
  const input = pickInput();
  if (!input || useSelectMode.getState().off.has("sketch")) return [];
  return shownSketches().flatMap((sketch) => sketch.profiles.flatMap((p, index): Item[] => {
    const outer = [...p.outer, p.outer[0]!].map((q): P3 => toWorld(sketch.frame, q).toArray());
    return takesParts(box, [outer]) && (input.wireframe || regionShows(box, outer, sketch, input)) ? [{ kind: "region", sketch, index }] : [];
  }));
}

/** The regions the box takes: of the shown sketches, or for a dialog's Profile input of one, its own before any other.
 *  The filters say what a selection takes, not a dialog. */
function regionItems(box: BoxSel, d: Dialog | null): Item[] {
  if (!d) return shownRegions(box);
  for (const sketch of profileSketches(d)) {
    const project = projector(sketch);
    const found = sketch.profiles.flatMap((p, index) => (takes(box, [...p.outer, p.outer[0]!].map(project)) ? [{ kind: "region" as const, sketch, index }] : []));
    if (found.length) return found;
  }
  return [];
}
