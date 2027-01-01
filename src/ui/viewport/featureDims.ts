// The dimensions of a clicked feature on the model (ui-egui feature_dims.rs and browser.rs dims_overlay, upstream #6642),
// while the preference "Show dimensions on click" is on: a plain click on a face shows the values of the feature that made
// it and the dimensions of that feature's sketch; one on an edge those of the later of its two faces' features; a click on
// a finished sketch's curve, point or region, or on its row, that sketch's dimensions; a feature's row what a click on its
// face shows. The menus' "Edit Dimensions" shows the same with the preference off. Anything else, a click on empty space,
// Esc, a dialog, a tool and an open sketch hide them. Nothing of it is a step of the design.
//
// An extrude's Distance and Distance 2 are dimension lines beside its profile whose arrowhead one drags; the other values
// are listed at the clicked place. A value changed there amends the feature's step: one undo step. FeatureDimsOverlay.tsx draws.
//
// Upstream read at solidcraft 0b976da3 (ATTRIBUTION.md). Departures:
// - Upstream's values are numbered parameters (d1, d2) that parameters.change sets. NuoCAD's are the params the feature's
//   step holds, so a value left at its default (a taper of 0) has no row, and a change is an amend of the step.
// - A drag goes in whole millimetres (upstream's preference dimension_step_mm at its default; NuoCAD has no such
//   preference) and is free with the keys that free the other handles (Grab.tsx), Alt among them.
// - A value typed that is refused keeps the box open with the text, as NuoCAD's sketch dimensions do.

import { create } from "zustand";
import { add, dot, scale, sub } from "../../geom/vec3";
import { ROOT_COMPONENT } from "../../log/document";
import type { SketchView } from "../../ops/cadops";
import { isConstructCommand } from "../../ops/construct";
import { secondSide } from "../../ops/extent";
import type { BodyView, Snapshot, StepParams } from "../../runtime/protocol";
import { SelectRefused } from "../../view/selectNames";
import { alongLine } from "../dialogs/extrudeArrow";
import { featureOfEdge, featureOfFace } from "../dialogs/featurePicks";
import { reloadOnHotUpdate } from "../hot";
import { angleText, lengthNumber, prefs, setPref, usePrefs, type Prefs } from "../prefs";
import { featureList } from "../shell/features";
import type { MenuItem } from "../shell/Menu";
import { useDimEdit } from "../sketch/SketchOverlay";
import { parseAngle, parseLength, valueOrExpr } from "../sketch/snap";
import { onDesignLeft, useStore, type Sel } from "../store";
import type { V3 } from "./camera";
import { toScreen, viewRay } from "./view";

type P = { readonly x: number; readonly y: number };

/** The arrowhead at a dimension's moving end, and how near the pointer takes it (feature_dims.rs ARROW_PX, GRAB_PX), px. */
export const ARROW_PX = 9;
export const GRAB_PX = 9;
/** How far a dimension line stands off the profile (STANDOFF_PX), px. */
const STANDOFF_PX = 26;
/** The least an arrowhead stands off where its distance starts, so a short one still has one to grab (STUB_PX), px. */
const STUB_PX = 30;
/** The listed values: how far left of the clicked place they end, and the step between rows (LIST_PX, ROW_PX), px. */
export const LIST_PX = 22;
export const ROW_PX = 18;
/** What a drag goes in, mm (dimension_step_mm's default). */
const STEP_MM = 1;

type Kind = "length" | "angle" | "number" | "count";

/** The values each feature shows, in the order its window lists them, by upstream's labels (doc/document.rs `walk`): the
 *  param that holds one (`translate/0`, the first of a list), its label and its kind. Points, sketch coordinates and lists
 *  of spacings are left out, and a hole shows its depth only (feature_dims.rs inputs). */
export const FEATURE_VALUES: Readonly<Record<string, readonly (readonly [key: string, label: string, kind: Kind])[]>> = {
  "solid.extrude": [["distance", "Distance", "length"], ["distance2", "Distance 2", "length"], ["taper", "Taper angle", "angle"], ["taper2", "Taper angle 2", "angle"], ["to_offset", "To offset", "length"]],
  "solid.revolve": [["angle", "Angle", "angle"], ["angle2", "Angle 2", "angle"]],
  "solid.fillet": [["radius", "Radius", "length"]],
  "solid.chamfer": [["distance", "Distance", "length"], ["distance2", "Distance 2", "length"], ["angle", "Angle", "angle"]],
  "solid.vertex_chamfer": [["distance", "Distance", "length"], ["distance2", "Distance 2", "length"], ["distance3", "Distance 3", "length"]],
  "solid.hole": [["depth", "Depth", "length"]],
  "solid.move": [["translate/0", "X distance", "length"], ["translate/1", "Y distance", "length"], ["translate/2", "Z distance", "length"], ["angle", "Angle", "angle"]],
  "solid.pattern.rectangular": [["count1", "Quantity", "count"], ["spacing1", "Spacing", "length"], ["extent1", "Distance", "length"], ["count2", "Quantity 2", "count"], ["spacing2", "Spacing 2", "length"], ["extent2", "Distance 2", "length"]],
  "solid.pattern.circular": [["count", "Quantity", "count"], ["angle", "Angle", "angle"]],
  "solid.pattern.path": [["count", "Quantity", "count"], ["spacing", "Spacing", "length"], ["distance", "Distance", "length"], ["start", "Start", "length"], ["start_fraction", "Start fraction", "number"]],
  "solid.coil": [["diameter", "Diameter", "length"], ["pitch", "Pitch", "length"], ["revolutions", "Revolutions", "number"], ["height", "Height", "length"], ["section_size", "Section size", "length"], ["start_angle", "Start angle", "angle"]],
  "solid.pipe": [["diameter", "Diameter", "length"], ["wall", "Wall", "length"]],
  "solid.sweep": [["twist", "Twist", "angle"]],
  "solid.thread": [["length", "Length", "length"], ["offset", "Offset", "length"]],
  "solid.box": [["length", "Length", "length"], ["width", "Width", "length"], ["height", "Height", "length"]],
  "solid.cylinder": [["radius", "Radius", "length"], ["diameter", "Diameter", "length"], ["height", "Height", "length"]],
  "solid.cone": [["radius", "Radius", "length"], ["diameter", "Diameter", "length"], ["top_radius", "Top radius", "length"], ["top_diameter", "Top diameter", "length"], ["height", "Height", "length"]],
  "solid.sphere": [["radius", "Radius", "length"], ["diameter", "Diameter", "length"]],
  "solid.torus": [["major", "Major radius", "length"], ["minor", "Minor radius", "length"]],
  "solid.wedge": [["length", "Length", "length"], ["width", "Width", "length"], ["height", "Height", "length"], ["top_x_min", "Top X min", "length"], ["top_x_max", "Top X max", "length"], ["top_z_min", "Top Z min", "length"], ["top_z_max", "Top Z max", "length"]],
  "solid.shell": [["thickness", "Thickness", "length"]],
  "solid.rib": [["thickness", "Thickness", "length"], ["depth", "Depth", "length"], ["draft", "Draft angle", "angle"]],
  "solid.web": [["thickness", "Thickness", "length"], ["depth", "Depth", "length"], ["draft", "Draft angle", "angle"]],
  "solid.emboss": [["depth", "Depth", "length"], ["offset_x", "Offset X", "length"], ["offset_y", "Offset Y", "length"], ["angle", "Angle", "angle"]],
  "surface.extrude": [["distance", "Distance", "length"]],
  "surface.revolve": [["angle", "Angle", "angle"], ["angle2", "Angle 2", "angle"]],
  "surface.thicken": [["thickness", "Thickness", "length"]],
  "surface.offset": [["distance", "Distance", "length"]],
  "surface.extend": [["distance", "Distance", "length"], ["angle", "Angle", "angle"]],
  "surface.ruled": [["distance", "Distance", "length"], ["angle", "Angle", "angle"]],
  "surface.fillet": [["radius", "Radius", "length"]],
  "surface.chamfer": [["distance", "Distance", "length"], ["distance2", "Distance 2", "length"], ["angle", "Angle", "angle"]],
  "construct.plane.offset": [["offset", "Offset", "length"]],
  "construct.plane.at_angle": [["angle", "Angle", "angle"]],
  "construct.plane.tangent": [["angle", "Angle", "angle"]],
  "construct.plane.along_path": [["t", "Position", "number"]],
  "construct.point.along_path": [["t", "Position", "number"]],
};

/** One of a feature's values: millimetres, degrees or a plain number; null for an expression not evaluated yet. */
export interface Input {
  readonly key: string;
  readonly label: string;
  readonly kind: Kind;
  /** The expression it was given as, or null for a number. */
  readonly text: string | null;
  readonly value: number | null;
}

/** A value being dragged: `live` is where the drag has it, `done` once let go, while the change computes. */
interface Drag {
  readonly key: string;
  readonly start: number;
  readonly live: number;
  readonly free: boolean;
  readonly done?: true;
}

export interface FeatureDimsState {
  /** The step whose values show, and the sketch whose dimensions do. */
  readonly feature: string | null;
  readonly sketch: string | null;
  /** Where the click was on the model: the values without a line are listed beside it. */
  readonly at: V3 | null;
  readonly drag: Drag | null;
  /** The value box a click opened, and the text it opened with (Enter on it changes nothing). */
  readonly edit: { readonly key: string; readonly text: string; readonly opened: string } | null;
  /** What the expressions among the values come to, by kind and text. */
  readonly evaluated: Readonly<Record<string, number>>;
  /** Edit Dimensions asked for them: the preference switched off does not hide them. */
  readonly asked: boolean;
}

const NOTHING: FeatureDimsState = { feature: null, sketch: null, at: null, drag: null, edit: null, evaluated: {}, asked: false };
export const useFeatureDims = create<FeatureDimsState>()(() => NOTHING);

const evalKey = (kind: Kind, text: string) => `${kind}:${text}`;

/** Hides what shows, giving up a drag and an open value box. */
export function hideFeatureDims(): void {
  const s = useFeatureDims.getState();
  if (s.feature === null && s.sketch === null) return;
  if (useDimEdit.getState().sketch != null) useDimEdit.setState({ id: null });
  useFeatureDims.setState(NOTHING);
}

/** Esc during a drag gives it up: the value stays as it was. */
export function cancelFeatureDrag(): boolean {
  const d = useFeatureDims.getState().drag;
  if (!d || d.done) return false;
  useFeatureDims.setState({ drag: null });
  return true;
}

/** The step's live entry, unless it is retracted or undone. */
const stepOf = (id: string | null, snap: Snapshot | null | undefined): StepParams | undefined => (id === null ? undefined : snap?.steps.find((s) => s.stepId === id && !s.retracted));

function paramAt(params: Readonly<Record<string, unknown>>, key: string): unknown {
  const [name, index] = key.split("/");
  const v = params[name!];
  return index === undefined ? v : Array.isArray(v) ? v[Number(index)] : undefined;
}

/** A step's values, in the order its window lists them. */
export function inputsOf(step: Pick<StepParams, "command" | "params">, evaluated: Readonly<Record<string, number>> = {}): Input[] {
  // An extrude To Object or Through All ends where the model says: a distance the step still holds has no effect.
  const p = step.params, reached = step.command === "solid.extrude" && (p["to"] !== undefined || p["through_all"] === true);
  return (FEATURE_VALUES[step.command] ?? []).flatMap(([key, label, kind]): Input[] => {
    const v = paramAt(p, key);
    if (reached && key === "distance") return [];
    if (typeof v === "number") return [{ key, label, kind, text: null, value: v }];
    return typeof v === "string" ? [{ key, label, kind, text: v, value: evaluated[evalKey(kind, v)] ?? null }] : [];
  });
}

/** The sketch a feature was made from (context_menu.rs feature_and_sketch): its profile's, or the one its path is on. */
export function sketchOfFeature(step: Pick<StepParams, "params">, snap: Pick<Snapshot, "sketches">): string | null {
  const nested = Object.values(step.params).map((v) => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as { sketch?: unknown }).sketch : undefined));
  return [step.params["sketch"], step.params["path_sketch"], ...nested].find((id): id is string => typeof id === "string" && snap.sketches.some((k) => k.stepId === id)) ?? null;
}

/** Whether the design is an assembly (drawing/template.rs is_assembly): two components placed, or one beside a feature of
 *  the design's own. There a click on a component picks it to move and join, so only the active level's things show. */
function isAssembly(snap: Snapshot): boolean {
  const placed = snap.state.occurrences?.length ?? 0;
  return placed > 1 || (placed === 1 && featureList(snap).some((f) => (f.component ?? ROOT_COMPONENT) === ROOT_COMPONENT && f.command !== "sketch.create" && !isConstructCommand(f.command)));
}

/** What a click on `sel` shows. */
function shownBy(sel: Sel | null, snap: Snapshot): Pick<FeatureDimsState, "feature" | "sketch"> | null {
  const assembly = isAssembly(snap), active = snap.state.activeComponent ?? ROOT_COMPONENT;
  const here = (component: string | undefined) => !assembly || (component ?? ROOT_COMPONENT) === active;
  const ofBody = (name: string, feature: (b: BodyView) => string | null) => {
    const b = snap.bodies.find((x) => x.name === name && x.placement === undefined);
    return b && here(b.component) ? feature(b) : null;
  };
  let id: string | null = null;
  if (sel?.kind === "face") id = ofBody(sel.body, (b) => featureOfFace(b, sel.index, snap));
  else if (sel?.kind === "edge") id = ofBody(sel.body, (b) => featureOfEdge(b, sel.index, snap));
  else if (sel?.kind === "feature" || sel?.kind === "cplane" || sel?.kind === "caxis" || sel?.kind === "cpoint") id = here(stepOf(sel.step, snap)?.component) ? sel.step : null;
  else if (sel?.kind === "sketch") id = here(stepOf(sel.step, snap)?.component) ? sel.step : null;
  else if (sel?.kind === "region" || sel?.kind === "excurve" || sel?.kind === "expoint") id = here(stepOf(sel.sketch, snap)?.component) ? sel.sketch : null;
  return dimensionsOf(id, snap);
}

/** What shows for step `id`: its values and its sketch's dimensions, a sketch's own; null when it has neither. */
function dimensionsOf(id: string | null, snap: Snapshot): Pick<FeatureDimsState, "feature" | "sketch"> | null {
  const step = stepOf(id, snap);
  if (!step) return null;
  if (snap.sketches.some((k) => k.stepId === step.stepId)) return { feature: null, sketch: step.stepId };
  const sketch = sketchOfFeature(step, snap);
  return sketch !== null || inputsOf(step).length ? { feature: step.stepId, sketch } : null;
}

/** A plain click picked `sel`, at `at` on the model (feature_dims.rs clicked). */
export function showFeatureDims(sel: Sel | null, at: V3 | null = null): void {
  const s = useStore.getState(), snap = s.snapshot;
  if (!snap || busyElsewhere(s)) return;
  const show = prefs().dimensions_on_face_click ? shownBy(sel, snap) : null;
  hideFeatureDims();
  if (!show) return;
  useFeatureDims.setState({ ...NOTHING, ...show, at });
  evaluateTexts();
}

/** The menus' "Edit Dimensions" row for the feature or sketch `step` (context_menu.rs, `ui.editDimensions`): shows its
 *  dimensions whatever the preference; `at`: where on the model it was asked for. */
export function editDimensionsItem(step: string, at: V3 | null = null): MenuItem {
  const s = useStore.getState(), show = s.snapshot && dimensionsOf(step, s.snapshot);
  const disabled = !show ? "it has no dimension or value to change" : busyElsewhere(s) ? "finish the open sketch, dialog or tool first" : null;
  return {
    label: "Edit Dimensions",
    icon: "dimension",
    disabled,
    run: () => {
      const now = useStore.getState(), shown = now.snapshot && dimensionsOf(step, now.snapshot);
      if (!shown || busyElsewhere(now)) return;
      hideFeatureDims();
      useFeatureDims.setState({ ...NOTHING, ...shown, at, asked: true });
      evaluateTexts();
    },
  };
}

/** A dialog, a tool, an open sketch or a replay takes the clicks. */
const busyElsewhere = (s: ReturnType<typeof useStore.getState>): boolean => s.dialog !== null || s.tool !== null || s.replay !== null || s.snapshot?.state.activeSketch != null;

/** Asks the core what the expressions among the values come to. */
function evaluateTexts(): void {
  const s = useStore.getState(), { feature } = useFeatureDims.getState(), step = stepOf(feature, s.snapshot);
  if (!step) return;
  for (const { kind, text } of inputsOf(step)) {
    if (text === null) continue;
    void s.read("expr.evaluate", { expression: text, kind: kind === "length" || kind === "angle" ? kind : "unitless" }).then((r) => {
      const v = r.ok ? (r.value as { ok: boolean; value?: unknown }) : null;
      if (v?.ok && typeof v.value === "number" && useFeatureDims.getState().feature === feature) useFeatureDims.setState((d) => ({ evaluated: { ...d.evaluated, [evalKey(kind, text)]: v.value as number } }));
    });
  }
}

useStore.subscribe((s, was) => {
  const shown = useFeatureDims.getState();
  if (shown.feature === null && shown.sketch === null) return;
  if (busyElsewhere(s)) return hideFeatureDims();
  // Something else selected, whatever selected it: only a plain click asks for dimensions, and does so after it.
  if (s.selection !== was.selection && s.snapshot === was.snapshot) return hideFeatureDims();
  if (s.snapshot !== was.snapshot) evaluateTexts();
});
usePrefs.subscribe((s) => {
  if (!s.prefs.dimensions_on_face_click && !useFeatureDims.getState().asked) hideFeatureDims();
});
onDesignLeft(hideFeatureDims);
reloadOnHotUpdate(import.meta.hot);

/** Runs `select.dimensions_on_click`: `on`, or the other way round without it. Returns what the command answers. */
export function setDimensionsOnClick(params: Readonly<Record<string, unknown>>): { on: boolean } {
  const extra = Object.keys(params).find((k) => k !== "on");
  if (extra !== undefined) throw new SelectRefused(`unknown field \`${extra}\`, expected \`on\``, `/params/${extra}`);
  const given = params["on"];
  if (given != null && typeof given !== "boolean") throw new SelectRefused("on must be true or false", "/params/on");
  const on = given ?? !prefs().dimensions_on_face_click;
  setPref("dimensions_on_face_click", on);
  return { on };
}

// ---- where the values are drawn --------------------------------------------------------------------------------------

/** A value drawn as a dimension line: from `from` to its moving end `base + dir · value / per`, `off` beside the profile.
 *  `per` is 2 for a symmetric extrude, whose distance is the whole of both sides. */
export interface DimLine {
  readonly from: V3;
  readonly base: V3;
  readonly dir: V3;
  readonly per: number;
  readonly off: V3;
}

/** The dimension lines of an extrude whose sides end at a distance, by param (feature_dims.rs extrude_lines). */
export function extrudeLines(step: Pick<StepParams, "command" | "params">, sketch: SketchView | undefined, inputs: readonly Input[]): Map<string, DimLine> {
  const out = new Map<string, DimLine>(), p = step.params;
  const first = inputs.find((v) => v.key === "distance"), second = inputs.find((v) => v.key === "distance2");
  if (step.command !== "solid.extrude" || !sketch || first?.value == null) return out;
  const n = sketch.frame.normal, f = sketch.frame;
  const world = ([x, y]: readonly [number, number]): V3 => add(f.origin, add(scale(f.xDir, x), scale(f.yDir, y)));
  const points = sketch.profiles.flatMap((r) => r.outer.map(world));
  // The line stands beside the profile's point furthest right on the screen, out from the profile's middle.
  let foot: V3 | null = null, right = -Infinity;
  for (const q of points) {
    const s = toScreen(q);
    if (s && s.x > right) (right = s.x), (foot = q);
  }
  if (!foot) return out;
  const away = sub(foot, scale(points.reduce<V3>((a, q) => add(a, q), [0, 0, 0]), 1 / points.length));
  const flat = sub(away, scale(n, dot(away, n))), length = Math.sqrt(dot(flat, flat));
  const outward: V3 = length > 1e-9 ? scale(flat, 1 / length) : [0, 0, 0];
  const a = toScreen(foot), b = toScreen(add(foot, outward)), perMm = a && b ? Math.hypot(b.x - a.x, b.y - a.y) : 0;
  const off = scale(outward, perMm > 1e-4 ? STANDOFF_PX / perMm : 1);
  const negative = p["direction"] === "negative";
  if (p["extent"] === "symmetric") {
    out.set("distance", { from: sub(foot, scale(n, first.value / 2)), base: foot, dir: n, per: 2, off });
    return out;
  }
  out.set("distance", { from: foot, base: foot, dir: scale(n, negative ? -1 : 1), per: 1, off });
  if (second?.value != null && p["through_all2"] !== true) out.set("distance2", { from: foot, base: foot, dir: scale(n, secondSide(first.value, negative, false)), per: 1, off });
  return out;
}

/** A value as drawn: with `line`, the dimension line and its arrowhead; without, a row of the list. */
export interface Shown {
  readonly input: Input;
  readonly words: string;
  readonly line?: {
    readonly of: DimLine;
    /** The dimension line's start, its arrowhead's tip and the unit direction it points, on screen. */
    readonly start: P;
    readonly tip: P;
    readonly toward: P;
    /** The thin lines out from the profile, at both ends. */
    readonly out: readonly (readonly [P, P])[];
  };
  /** A line's value starts here; a list's row ends here. Both are centred on its height. */
  readonly at: P;
}

/** A feature's values where the camera has them (feature_dims.rs layout). `live` replaces a dragged value. */
export function layoutValues(step: StepParams, snap: Snapshot, o: { evaluated: Readonly<Record<string, number>>; at: V3 | null; live?: { readonly key: string; readonly live: number } | null }): Shown[] {
  const inputs = inputsOf(step, o.evaluated).map((v) => (o.live?.key === v.key ? { ...v, value: o.live.live } : v));
  const lines = extrudeLines(step, snap.sketches.find((k) => k.stepId === step.params["sketch"]), inputs);
  const out: Shown[] = [], listed: Input[] = [];
  for (const v of inputs) {
    const l = lines.get(v.key);
    if (!l || v.value === null) {
      listed.push(v);
      continue;
    }
    const end = add(l.base, scale(l.dir, v.value / l.per));
    const a = toScreen(add(l.from, l.off)), b = toScreen(add(end, l.off));
    const p = toScreen(add(l.base, l.off)), q = toScreen(add(add(l.base, l.off), l.dir));
    const run = p && q ? Math.hypot(q.x - p.x, q.y - p.y) : 0;
    // Seen end on, the line is a point: nothing to draw or to drag.
    if (!a || !b || !p || !q || run < 1e-6) continue;
    const sign = v.value < 0 ? -1 : 1, toward = { x: (sign * (q.x - p.x)) / run, y: (sign * (q.y - p.y)) / run };
    const reach = (b.x - a.x) * toward.x + (b.y - a.y) * toward.y;
    const tip = reach < STUB_PX ? { x: a.x + toward.x * STUB_PX, y: a.y + toward.y * STUB_PX } : b;
    const across = toward.y > 0 ? { x: toward.y, y: -toward.x } : { x: -toward.y, y: toward.x };
    const ext = [l.from, end].flatMap((w): [P, P][] => {
      const s = toScreen(w), e = toScreen(add(w, scale(l.off, 1.25)));
      return s && e ? [[s, e]] : [];
    });
    out.push({ input: v, words: valueText(v), line: { of: l, start: a, tip, toward, out: ext }, at: { x: (a.x + tip.x) / 2 + across.x * 8, y: (a.y + tip.y) / 2 + across.y * 8 } });
  }
  const anchor = listed.length ? listAnchor(step, snap, o.at) : null, s = anchor && toScreen(anchor);
  if (s) listed.forEach((v, row) => out.push({ input: v, words: `${v.label} ${valueText(v)}`, at: { x: s.x - LIST_PX, y: s.y + row * ROW_PX } }));
  return out;
}

/** Where the values without a line are listed: the clicked place, else the middle of the feature's first face, else of its
 *  profile, else of the body it made (feature_dims.rs list_anchor). */
function listAnchor(step: StepParams, snap: Snapshot, at: V3 | null): V3 | null {
  if (at) return at;
  const { meshes } = useStore.getState();
  for (const b of snap.bodies) {
    if (b.placement !== undefined) continue;
    const k = b.faces.findIndex((_, i) => featureOfFace(b, i, snap) === step.stepId), c = k < 0 ? undefined : meshes.get(b.meshId)?.faces[k]?.center;
    if (c) return c;
  }
  const sk = snap.sketches.find((k) => k.stepId === sketchOfFeature(step, snap)), points = sk?.profiles.flatMap((p) => p.outer) ?? [];
  if (sk && points.length) {
    const [x, y] = points.reduce(([a, b], q) => [a + q[0] / points.length, b + q[1] / points.length], [0, 0]);
    return add(sk.frame.origin, add(scale(sk.frame.xDir, x!), scale(sk.frame.yDir, y!)));
  }
  const plane = snap.planes?.find((k) => k.id === step.stepId);
  if (plane) return plane.frame.origin;
  const box = snap.state.bodies.find((b) => b.step === step.stepId)?.measures.bbox;
  return box ? scale(add(box.min, box.max), 0.5) : null;
}

/** A value as written beside its dimension, as a sketch dimension's is. */
export function valueText({ kind, value, text }: Pick<Input, "kind" | "value" | "text">, p: Prefs = prefs()): string {
  if (value === null) return text ?? "";
  return kind === "length" ? `${lengthNumber(value, p)} mm` : kind === "angle" ? angleText(value, p) : `${Number(value.toFixed(6))}`;
}

// ---- changing a value ------------------------------------------------------------------------------------------------

/** What a press on an arrowhead keeps: the line, the value there, and where along the line the pointer took it. */
export interface Press {
  readonly key: string;
  readonly line: DimLine;
  readonly start: number;
  readonly at: number | null;
}

const along = (l: DimLine, p: P): number | null => alongLine(viewRay(p.x, p.y), add(l.base, l.off), l.dir);

export const pressValue = (s: Shown, p: P): Press => ({ key: s.input.key, line: s.line!.of, start: s.input.value!, at: along(s.line!.of, p) });

/** `value` in whole steps, or as it is when `free`. */
export const snapped = (value: number, free: boolean): number => (free ? value : Math.round(value / STEP_MM) * STEP_MM);

/** Follows the pointer along the dimension line: shown at once, changed when the drag ends. */
export function dragValue(press: Press, p: P, free: boolean): void {
  // Given up meanwhile (Esc, a command started): the rest of the gesture moves nothing.
  if (!useFeatureDims.getState().drag) return;
  const t = along(press.line, p);
  if (t === null || press.at === null) return;
  const live = snapped(press.start + (t - press.at) * press.line.per, free);
  if (Number.isFinite(live)) useFeatureDims.setState({ drag: { key: press.key, start: press.start, live, free } });
}

export function startValueDrag(s: Shown): void {
  useFeatureDims.setState({ edit: null, drag: { key: s.input.key, start: s.input.value!, live: s.input.value!, free: false } });
}

/** The drag is over: the feature takes the dragged value in one undo step. */
export async function endValueDrag(): Promise<void> {
  const d = useFeatureDims.getState().drag;
  if (!d || d.done) return;
  if (d.live === d.start) return useFeatureDims.setState({ drag: null });
  const held: Drag = { ...d, done: true };
  useFeatureDims.setState({ drag: held });
  await changeValue(d.key, d.live);
  if (useFeatureDims.getState().drag === held) useFeatureDims.setState({ drag: null });
}

/** Amends the shown feature's step so that its param `key` is `value`. */
async function changeValue(key: string, value: number | string): Promise<boolean> {
  const s = useStore.getState(), step = stepOf(useFeatureDims.getState().feature, s.snapshot), row = step && inputsOf(step).find((v) => v.key === key);
  if (!step || !row) return false;
  const [name, index] = key.split("/"), list = step.params[name!];
  const param = index === undefined ? value : (list as readonly unknown[]).map((x, i) => (i === Number(index) ? value : x));
  const feature = featureList(s.snapshot!).find((f) => f.step === step.stepId)?.name ?? step.stepId;
  const words = typeof value === "string" ? value : valueText({ kind: row.kind, value, text: null });
  return (await s.mutate({ op: "amend", stepId: step.stepId, params: { [name!]: param } }, `set ${feature}'s ${row.label} to ${words}`)).ok;
}

/** A click on a value or its arrowhead opens the box to type it in. */
export function editValue({ kind, key, text, value }: Input): void {
  const opened = text ?? (kind === "length" ? `${value} mm` : kind === "angle" ? `${value} deg` : `${value}`);
  useFeatureDims.setState({ drag: null, edit: { key, text: opened, opened } });
}

/** Enter in the box: a number, a value with its unit, or an expression over the design's parameters. */
export async function applyValue(): Promise<void> {
  const { edit, feature } = useFeatureDims.getState(), step = stepOf(feature, useStore.getState().snapshot);
  if (!edit) return;
  const row = step && inputsOf(step).find((v) => v.key === edit.key);
  if (!row || edit.text.trim() === edit.opened.trim()) return useFeatureDims.setState({ edit: null });
  const plain = (t: string) => (/^[-+]?(\d+\.?\d*|\.\d+)$/.test(t) ? Number(t) : null);
  const v = valueOrExpr(edit.text, row.kind === "length" ? parseLength : row.kind === "angle" ? parseAngle : plain);
  if (v === null) return useStore.getState().say(`${row.label}: type a number or an expression such as width / 2`, true);
  if ((await changeValue(edit.key, v)) && useFeatureDims.getState().edit === edit) useFeatureDims.setState({ edit: null });
}
