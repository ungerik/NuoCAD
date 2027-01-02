// What the sketch being edited shows over the canvas, ported from ui-egui viewport.rs and dim_view.rs: its points as
// 5 × 5 squares (locked `sketch_locked`, determined `sketch_point`, free `sketch`; the origin a yellow dot), the
// constraint glyphs (15 px boxes, `glyph_bg` with a `glyph_edge` rim; hovered, a label naming them and the entities they
// tie lit), the dimensions (12 pt text, 1 px lines, 9 px
// arrows; driven ones lighter), the "{name} — N degrees of freedom" line, and the inline editor a double-click on a
// dimension opens (Enter changes its value, Esc cancels). The other sketches show their standalone points (4 × 4 px in
// `sketch`, upstream #3267).

import { useEffect, useMemo, useReducer, useRef } from "react";
import { create } from "zustand";
import type { SketchView } from "../../ops/cadops";
import type { OpCall } from "../../runtime/protocol";
import { isDimension, measureDimension, ORIGIN } from "../../sketch/model";
import { flipsWhenNegative } from "../../sketch/negativeDimension";
import { reloadOnHotUpdate } from "../hot";
import { Icon } from "../icons/Icon";
import { prefs, usePrefs, type Prefs } from "../prefs";
import { onDesignLeft, useStore, type Sel } from "../store";
import { FIXED } from "../theme";
import { camera, halfHeight } from "../viewport/camera";
import { toScreen, view } from "../viewport/view";
import { conflictHeld, glyphEntities, glyphLabel, glyphLook, layoutDimensions, layoutGlyphs, pickAnnotation, type DimView, type Glyph } from "./annotate";
import { inactiveConstraints } from "../../sketch/spline";
import { LooseEndMarkers } from "./LooseEnds";
import { sketchAllowed } from "../viewport/selectMode";
import { controlPolygons, drawnPoints, pickWire } from "./wires";
import { asModel, curvePolyline, pickSketch, planeOnScreen, pointAt, standalonePoints } from "../../sketch/geom";
import { lineMidpoint, lineMidpointAt } from "./midpoints";
import { draftView } from "./draft";
import { dimensionBoxAt } from "./dims";
import { parseAngle, parseLength, valueOrExpr } from "./snap";
import { activeSketch, hidesLinked, projector, useTool } from "./tools";
import { sketchName } from "../shell/features";

/** The inline dimension editor: the dimension, the text typed, and the text it opened with (Enter on it changes nothing).
 *  `sketch` is the finished sketch the dimension is of, shown on the model (viewport/featureDims.ts); null for the open one. */
export const useDimEdit = create<{ id: string | null; text: string; opened?: string; freed?: boolean; sketch?: string | null }>()(() => ({ id: null, text: "" }));

/** Where the pointer is over a dimension or glyph (screen pixels), for the hovered glyph's label (sketch_tools.rs puts it at
 *  the pointer: a constraint with two glyphs labels the one under it). */
export const useAnnotationPointer = create<{ at: { x: number; y: number } | null }>()(() => ({ at: null }));

/** Finished sketch `of`, or the open one without it. */
function sketchOf(of: string | null | undefined): SketchView | null {
  return of ? (useStore.getState().snapshot?.sketches.find((k) => k.stepId === of) ?? null) : activeSketch();
}

/** mm per screen pixel at the camera's zoom. */
export function mmPerPx(): number {
  return (2 * halfHeight(camera.get())) / Math.max(1, view.height);
}

interface Annotations {
  readonly glyphs: readonly Glyph[];
  readonly dims: readonly DimView[];
}

/** The last layout of each sketch, with what it was laid out for: the view and the preferences. */
const laidOut = new WeakMap<SketchView, Annotations & { readonly plane: string | null; readonly px: number; readonly prefs: Prefs }>();

/** The open sketch's glyphs and dimensions on screen, laid out again only when the sketch, the view or the preferences
 *  changed: every pointer move picks among them, and every hover draws them. */
export function annotations(sk: SketchView): Annotations {
  const p = projector(sk), plane = planeOnScreen(p), px = mmPerPx(), pr = prefs();
  const last = laidOut.get(sk);
  if (last && plane !== null && last.plane === plane && last.px === px && last.prefs === pr) return last;
  const dims = layoutDimensions(sk, p, px, pr);
  const now = { glyphs: layoutGlyphs(sk, p, dims, pr.hide_constraint_glyphs_zoomed_out), dims, plane, px, prefs: pr };
  laidOut.set(sk, now);
  return now;
}

/** The entity of the open sketch under (x, y): a dimension's text, else a line's midpoint (upstream #5159), else a
 *  glyph, else a point, else a curve. Also tells the hovered glyph's label where the pointer is (useAnnotationPointer),
 *  or that it is off the annotations. */
export function sketchSelAt(sk: SketchView, x: number, y: number, opts: { midpoints?: boolean } = {}): Sel | null {
  // With no dialog or tool to take it, a pick follows the filters (selectMode.ts): what they leave out is looked through.
  const st = useStore.getState(), filtered = !st.dialog && !st.tool;
  const may = (kind: Parameters<typeof sketchAllowed>[0], dimension?: boolean) => !filtered || sketchAllowed(kind, dimension);
  const laid = annotations(sk), glyphs = may("skcons") ? laid.glyphs : [], dims = may("skcons", true) ? laid.dims : [];
  const a = pickAnnotation(glyphs, dims, x, y);
  const text = a !== null && dims.some((d) => d.id === a);
  // With Projected Geometries off, hidden linked geometry is not picked (upstream dialogs.rs SnapPoints.takes).
  const skipLinked = hidesLinked(sk);
  // A 3D curve or point (wires.ts) is picked as the sketch's own: a 3D point beats a curve, a planar point beats both.
  const flat = pickSketch(sk, projector(sk), x, y, { preferMovable: true, skipLinked, points: may("skpoint"), curves: may("skcurve") });
  const spatial = flat?.kind === "point" ? null : pickWire(sk, toScreen, x, y, { points: may("skpoint"), curves: may("skcurve") });
  const hit = spatial && (spatial.kind === "point" || !flat) ? spatial : flat;
  // The midpoint wins over a point held there, not over a point nearer the pointer: on a line a few pixels long its
  // ends lie within the midpoint's reach and must stay pickable.
  const at = hit?.kind === "point" ? pointAt(sk, hit.id) : null;
  const s = at ? projector(sk)(at) : null;
  const pointPx = s ? Math.hypot(s.x - x, s.y - y) : Infinity;
  const near = text || opts.midpoints === false || !may("skmid") ? null : lineMidpointAt(sk, projector(sk), x, y, skipLinked);
  const mid = near && !(pointPx + 1 < near.d) ? near : null;
  useAnnotationPointer.setState({ at: a && !mid ? { x, y } : null });
  if (mid) return { kind: "skmid", id: mid.line };
  if (a) return { kind: "skcons", id: a };
  if (!hit) return null;
  return hit.kind === "point" ? { kind: "skpoint", id: hit.id } : { kind: "skcurve", id: hit.id };
}

/** The step that placed a dimension of the open sketch, or of finished sketch `of`, and the amend that sets its value
 *  (null when it has none to set). */
export function dimensionAmend(id: string, value: number, of?: string | null): { stepId: string; params: Record<string, unknown> } | null {
  const s = useStore.getState();
  const snap = s.snapshot;
  if (!snap) return null;
  // A later step scaled it (sketch.transform, sketch.group.ungroup), and will again: its own step holds the value before.
  value /= scaledBy(id, of);
  // Ids are numbered per sketch: only its own sketch's steps made this dimension (another sketch has its own k6).
  const owner = of ?? snap.state.activeSketch;
  const open = new Set(snap.steps.filter((x) => x.params["sketch"] === owner).map((x) => x.stepId));
  // A dimension made driving again by a later sketch.toggle_driven drives at that step's value: the amend goes there,
  // where an amend of the step that placed it would be overridden on replay (or refused, for one placed driven).
  // Only live steps count: Cancel Sketch leaves its session's steps on the path, retracted (state.steps' status).
  const live = new Set(snap.state.steps.filter((x) => x.status !== "retracted").map((x) => x.stepId));
  const toggle = snap.steps.filter((x) => open.has(x.stepId) && live.has(x.stepId) && !x.retracted && x.command === "sketch.toggle_driven" && x.params["constraint"] === id).at(-1);
  if (toggle) return toggle.params["driven"] === false ? { stepId: toggle.stepId, params: { value } } : null;
  const step = snap.state.steps.find((x) => open.has(x.stepId) && x.sketch?.created?.dimensions.includes(id));
  const params = snap.steps.find((x) => x.stepId === step?.stepId)?.params;
  if (!step || !params) return null;
  // The amend changes the value only: the core keeps the dimension the step placed (its recorded decision).
  if (step.command === "sketch.dimension") return params["driven"] === true ? null : { stepId: step.stepId, params: { value } };
  if (step.command === "sketch.offset") return offsetAmend(step.stepId, step.sketch!.created!.dimensions, params, id, value);
  if (step.command === "sketch.draw.dimensioned") {
    // Its dimensions were placed in the order of its roles (a typed sweep places no dimension).
    const dims = params["dimensions"] as Record<string, number>;
    const roles = Object.keys(dims).filter((r) => r !== "sweep");
    const role = roles[step.sketch!.created!.dimensions.indexOf(id)];
    return role ? { stepId: step.stepId, params: { dimensions: { ...dims, [role]: value } } } : null;
  }
  // A dimension a Trim, Fillet or Chamfer left when it released an offset (offset.ts releaseOffsets): the first of a
  // released chain's keeps the offset dimension's id, so the offset step above placed it; the rest, minted by the
  // releasing step, keep the offset's one distance too (upstream release_offsets: they share its parameter), so they
  // amend it as well. Found by the copy they hold (a point or curve the offset step made) and the distance they read.
  const sk = sketchOf(of);
  const k = sk?.constraints.find((x) => x.id === id)?.kind;
  if (!sk || (k?.kind !== "point_line_distance" && k?.kind !== "radius_gap")) return null;
  const ofCopy = (made: { points: readonly string[]; curves: readonly string[] }) => (k.kind === "point_line_distance" ? made.points.includes(k.point) : made.curves.includes(k.b));
  for (const o of snap.state.steps) {
    const made = o.sketch?.created;
    const oParams = snap.steps.find((x) => x.stepId === o.stepId)?.params;
    if (o.command !== "sketch.offset" || !open.has(o.stepId) || !live.has(o.stepId) || !made || !oParams || !ofCopy(made)) continue;
    // The side whose own released dimension holds a copy of the same chain: the copies joined end to end with the one
    // this dimension holds (a side's distance is one value, so two equal sides tell apart only by their copies).
    // A point no copy ends at any more (a fillet's or chamfer's kept corner) joins no chain: then the side whose own
    // released dimension reads the same distance, as one release sets the same value on all of a side's.
    const chain = copyChain(sk, made.curves, k.kind === "point_line_distance" ? k.point : k.b);
    const kindOf = (d: string) => sk.constraints.find((y) => y.id === d)?.kind;
    const first =
      made.dimensions.find((d) => {
        const x = kindOf(d);
        return (x?.kind === "point_line_distance" && chain.points.has(x.point)) || (x?.kind === "radius_gap" && chain.curves.has(x.b));
      }) ??
      made.dimensions.find((d) => {
        const x = kindOf(d);
        return (x?.kind === "point_line_distance" || x?.kind === "radius_gap") && x.value === k.value;
      });
    if (first) return offsetAmend(o.stepId, made.dimensions, oParams, first, value);
  }
  return null;
}

/** The copies among `copies` joined end to end with the one `seed` names (a copy's point or a copy itself), and their
 *  points: one side's chain of an offset, which an offset's other side never touches. */
function copyChain(sk: SketchView, copies: readonly string[], seed: string): { curves: Set<string>; points: Set<string> } {
  const own = sk.curves.filter((c) => copies.includes(c.id));
  const ends = (c: (typeof own)[number]): string[] => ("start" in c && "end" in c ? [c.start, c.end] : []);
  const curves = new Set(own.filter((c) => c.id === seed || ends(c).includes(seed)).map((c) => c.id));
  const points = new Set<string>();
  for (let grew = true; grew; ) {
    grew = false;
    for (const c of own) {
      if (curves.has(c.id)) for (const q of ends(c)) points.add(q);
      else if (ends(c).some((q) => points.has(q))) (curves.add(c.id), (grew = true));
    }
  }
  if (!curves.size) points.add(seed);
  return { curves, points };
}

/** The amend of offset step `stepId` (its dimensions `dims`, its `params`) that sets its side's dimension `id`. */
function offsetAmend(stepId: string, dims: readonly string[], params: Record<string, unknown>, id: string, value: number): { stepId: string; params: Record<string, unknown> } | null {
  // The first side's dimension is `distance` (its sign kept: the side it went), the second side's is `distance2`; a
  // symmetric offset's two sides share `distance` (upstream: one parameter drives both).
  // Every group of curves the step offset places its sides' dimensions in this order, one or two per group.
  const side = dims.indexOf(id);
  const d = Number(params["distance"]);
  if (side < 0) return null;
  if (side % 2 === 1 && params["distance2"] !== undefined) return { stepId, params: { distance2: value } };
  return { stepId, params: { distance: d < 0 ? -value : value } };
}

/** What Enter on dimension `id` at `value` runs: the amend of the step whose params hold its value (dimensionAmend),
 *  else sketch.toggle_driven with `value`, which keeps a driving dimension driving at that value (AutoConstrain's, a
 *  Fillet's or a rounded rectangle's radius; upstream changes the parameter every driving dimension has, dim_view.rs
 *  change_value). `flips`: a negative distance may flip to the other side, which sketch.dimension's and an offset's
 *  amend do, and toggle_driven (upstream's parameters.change flips it); a sketch.draw.dimensioned amend takes sizes only.
 *  Of a finished sketch (`of`) sketch.toggle_driven names the sketch, and changes it in one step without opening it. Null
 *  when it has no value to change. */
export function dimensionEditCall(id: string, value: number | string, of?: string | null): { call: OpCall; flips: boolean } | null {
  // An expression (a string) goes only where the core evaluates one (exprFields.ts HAND_FIELDS): sketch.dimension's and
  // sketch.toggle_driven's value. An offset's or a typed shape's sizes take numbers (dimensionStep says which step it is).
  const step = typeof value === "string" ? dimensionStep(id, of) : null;
  const amend = typeof value === "number" ? dimensionAmend(id, value, of) : step && EXPR_STEPS.has(step.command) ? { stepId: step.stepId, params: { value: scaledBy(id, of) === 1 ? value : `(${value}) / ${scaledBy(id, of)}` } } : null;
  if (amend) {
    const command = useStore.getState().snapshot?.steps.find((x) => x.stepId === amend.stepId)?.command;
    return { call: { op: "amend", stepId: amend.stepId, params: amend.params }, flips: command === "sketch.dimension" || command === "sketch.offset" || command === "sketch.toggle_driven" };
  }
  if (step) return null;
  const c = sketchOf(of)?.constraints.find((x) => x.id === id);
  // An offset's own distance always drives its copies: toggle_driven refuses it.
  if (!c || !isDimension(c.kind) || c.driven || c.kind.kind === "offset_distance") return null;
  return { call: { op: "sketch.edit", command: "sketch.toggle_driven", params: { constraint: id, driven: false, value, ...(of ? { sketch: of } : {}) } }, flips: true };
}

/** The steps whose dimension value may be an expression (exprFields.ts HAND_FIELDS). */
const EXPR_STEPS: ReadonlySet<string> = new Set(["sketch.dimension", "sketch.toggle_driven"]);

/** The step whose params hold dimension `id`'s value (as dimensionAmend finds it), with its command and its recorded
 *  value, or null when no step holds one. */
export function dimensionStep(id: string, of?: string | null): { stepId: string; command: string; value: unknown } | null {
  const amend = dimensionAmend(id, 0, of);
  if (!amend) return null;
  const step = useStore.getState().snapshot?.steps.find((x) => x.stepId === amend.stepId);
  return step ? { stepId: step.stepId, command: step.command, value: step.params["value"] } : null;
}

/** How many times as long as its step set it later steps made dimension `id` (SketchConstraint.scaled). */
const scaledBy = (id: string, of?: string | null): number => sketchOf(of)?.constraints.find((c) => c.id === id)?.scaled ?? 1;

/** The expression a dimension's value was given as (`width / 2`), shown as typed in its editor; null for a number, and
 *  for a dimension a later step scaled, whose value is not what its expression comes to. */
export function dimensionExpression(id: string, of?: string | null): string | null {
  const step = dimensionStep(id, of);
  return step && EXPR_STEPS.has(step.command) && typeof step.value === "string" && scaledBy(id, of) === 1 ? step.value : null;
}

/** Bumped by every editor opening, so a freed edit whose dry run comes back after another opening (or Esc) opens nothing. */
let editTicket = 0;

/** Esc: a freed edit whose dry run is still out opens nothing when it comes back. */
export function dropPendingDimensionEdit(): void {
  editTicket++;
}

export function startDimensionEdit(id: string, of: string | null = null): void {
  editTicket++;
  const sk = sketchOf(of);
  const c = sk?.constraints.find((x) => x.id === id);
  if (!c || !isDimension(c.kind)) return;
  if (c.driven && of) return useStore.getState().say("A driven (reference) dimension shows a value; edit its sketch to make it driving");
  if (c.driven) return void startFreedEdit(id);
  const angle = c.kind.kind === "angle" || c.kind.kind === "line_angle";
  // A value given as an expression opens as typed (decision 50), so Enter without typing changes nothing.
  const text = dimensionExpression(id, of) ?? (angle ? `${Number(((c.kind.value * 180) / Math.PI).toFixed(3))} deg` : `${Number(c.kind.value.toFixed(3))} mm`);
  useDimEdit.setState({ id, text, opened: text, freed: false, sketch: of });
}

/** A driven dimension opens at the value it measures when nothing fixes it any more, so it may drive again (a dry run
 *  of sketch.toggle_driven says so); Enter makes it driving at the typed value in one step (dim_view.rs freed and
 *  make_driving, upstream ea9ea7bba, #10018). One the sketch still determines says why it has no value to change. */
async function startFreedEdit(id: string): Promise<void> {
  const s = useStore.getState();
  const ticket = editTicket;
  const r = await s.dryRun({ op: "sketch.edit", command: "sketch.toggle_driven", params: { constraint: id, driven: false } });
  if (ticket !== editTicket) return;
  const c = activeSketch()?.constraints.find((x) => x.id === id);
  if (r?.kind === "preview" && !r.ok && r.error.code === "Stopped") return s.say("Finding out whether the sketch determines this dimension took too long and was stopped", true);
  if (!c || !isDimension(c.kind) || !(r?.kind === "preview" && r.ok)) return s.say("A driven (reference) dimension the sketch determines shows a value; it has none to change", true);
  const angle = c.kind.kind === "angle" || c.kind.kind === "line_angle";
  let value = c.kind.value;
  try {
    value = measureDimension(asModel(activeSketch()!), c.kind);
  } catch {
    // The stored value stands.
  }
  const text = angle ? `${Number(((value * 180) / Math.PI).toFixed(3))} deg` : `${Number(value.toFixed(3))} mm`;
  // Opened at the shown text, as a driving one: Enter without typing makes it drive at what it measures (no rounded
  // value sent back), and a switch to another dimension leaves it driven.
  useDimEdit.setState({ id, text, opened: text, freed: true, sketch: null });
}

onDesignLeft(() => {
  dropPendingDimensionEdit();
  useDimEdit.setState({ id: null });
});
// It subscribes at load: a hot update reloads the page rather than subscribing twice (hot.ts).
reloadOnHotUpdate(import.meta.hot);

/** Another dimension double-clicked while one is edited (upstream ce5d2733a, #15792): the typed value applies first, as
 *  Enter does, then the other opens with its value selected; a value that does not apply keeps the editor where it is,
 *  with its error, and nothing switches. */
export async function switchDimensionEdit(id: string): Promise<void> {
  const cur = useDimEdit.getState();
  if (cur.id && cur.id !== id && cur.text !== cur.opened) {
    await applyDimensionEdit();
    if (useDimEdit.getState().id === cur.id) return;
  }
  startDimensionEdit(id);
}

export async function applyDimensionEdit(): Promise<void> {
  const { id, text, opened, freed, sketch: of } = useDimEdit.getState();
  // The shown value is rounded: sending it back unchanged would move the geometry and give the step a value of its own.
  // A freed one drives again at the value it measures.
  const untouched = text === opened;
  if (id && untouched && !freed) return useDimEdit.setState({ id: null });
  // An edit in flight lands first: this amend reads the step's params from the snapshot it leaves. If the editor moved
  // on meanwhile (closed, another dimension, other text), that press is spent.
  if (useStore.getState().busy) {
    await useStore.getState().settled();
    const now = useDimEdit.getState();
    if (now.id !== id || now.text !== text) return;
  }
  const sk = sketchOf(of);
  const c = sk?.constraints.find((x) => x.id === id);
  if (!id || !c || !isDimension(c.kind)) return useDimEdit.setState({ id: null });
  const angle = c.kind.kind === "angle" || c.kind.kind === "line_angle";
  // A number, or the text as an expression or a definition (`w = 20`) over the design's parameters (decision 50); the core
  // evaluates it, refuses it with its reason, or makes the parameter in the same step.
  const v = valueOrExpr(text, angle ? parseAngle : parseLength);
  const s = useStore.getState();
  if (freed && untouched) {
    const r = await s.mutate({ op: "sketch.edit", command: "sketch.toggle_driven", params: { constraint: id, driven: false } }, `make ${id} driving`);
    if (r.ok && useDimEdit.getState().id === id) useDimEdit.setState({ id: null });
    return;
  }
  // A freed driven dimension drives again at the typed value, in one step.
  const edit = freed ? { call: { op: "sketch.edit", command: "sketch.toggle_driven", params: { constraint: id, driven: false, value: v } } as OpCall, flips: true } : v === null ? null : dimensionEditCall(id, v, of);
  // A distance with sides takes zero, and a negative value flips it to the other side (upstream #17503) where the call
  // flips it: sketch.dimension's and an offset's amend, and sketch.toggle_driven (a freed dimension's, or one whose step
  // holds no value; upstream's parameters.change). A size must be more than zero.
  const sided = flipsWhenNegative(c.kind) && (edit?.flips ?? true);
  if (v === null || (typeof v === "number" && !angle && !sided && !(v > 0))) return s.say(`Dimension: type a ${angle ? "number of degrees" : sided ? "length (negative for the other side)" : "length greater than zero"}, or an expression such as width / 2`, true);
  if (!edit) return s.say(typeof v === "string" ? "Dimension: this dimension's value takes a number, not an expression" : "Dimension: this dimension has no value to change", true);
  const call = edit.call;
  const r = await s.mutate(call, `set ${id} to ${typeof v === "string" ? v : angle ? `${v}°` : `${v} mm`}`);
  // Close this editor only: another dimension may have been opened while the amend was in flight.
  // A refusal (an expression that does not evaluate) keeps the editor open with the text; mutate says why.
  if (r.ok && useDimEdit.getState().id === id) useDimEdit.setState({ id: null });
}

/** The open sketch's status line (viewport.rs Sketch status): its freedom once it has geometry, standalone points
 *  included (NuoCAD says "no geometry yet" before that, where upstream counts the empty sketch's 0). */
export function dofLine(name: string, sk: Pick<SketchView, "curves" | "points" | "report">): string {
  if (!sk.curves.length && sk.points.every((p) => p.id === ORIGIN)) return `${name} — no geometry yet`;
  const r = sk.report;
  return `${name} — ${r.status !== "ok" ? (r.reason ? "does not solve" : "constraints conflict") : r.dof === 0 ? "fully constrained" : `${r.dof} degree${r.dof === 1 ? "" : "s"} of freedom`}`;
}

/** The hovered glyph's label beside the pointer, clear of the cursor (glyphLabelAt), else beside the glyph: its own component, so moving over an annotation
 *  re-renders the label and not the overlay. */
function GlyphTip({ glyph, label }: { glyph: { x: number; y: number }; label: string }) {
  const at = useAnnotationPointer((s) => s.at) ?? glyph;
  // The label's size as .glyphtip draws it: 11 px text, 3 px padding.
  const size = { w: label.length * 6.2 + 6, h: 20 };
  const { left, top } = glyphLabelAt(at, { x: glyph.x - 7.5, y: glyph.y - 7.5, w: 15, h: 15 }, size, { w: view.width, h: view.height });
  return (
    <div className="glyphtip" style={{ left, top }}>
      {label}
    </div>
  );
}

/** How far below and right of the pointer's hot spot a cursor can reach (sketch_tools.rs CURSOR_REACH). */
const CURSOR_REACH = 32;

/** Where the hovered glyph's label goes (sketch_tools.rs glyph_label_rect, upstream #10794): above the glyph and the
 *  pointer, where no cursor reaches; without room there, left of both; else below them past the cursor; else right of
 *  the cursor; else kept inside the view. */
export function glyphLabelAt(pointer: { x: number; y: number }, glyph: { x: number; y: number; w: number; h: number }, size: { w: number; h: number }, bounds: { w: number; h: number }): { left: number; top: number } {
  const GAP = 6;
  const fitX = (l: number) => Math.max(0, Math.min(bounds.w - size.w, l));
  const fitY = (t: number) => Math.max(0, Math.min(bounds.h - size.h, t));
  const above = Math.min(pointer.y, glyph.y) - GAP - size.h;
  if (above >= 0) return { left: fitX(glyph.x), top: above };
  const left = Math.min(pointer.x, glyph.x) - GAP - size.w;
  if (left >= 0) return { left, top: fitY(glyph.y + glyph.h / 2 - size.h / 2) };
  const below = Math.max(pointer.y + CURSOR_REACH, glyph.y + glyph.h) + GAP;
  if (below + size.h <= bounds.h) return { left: fitX(glyph.x), top: below };
  const right = Math.max(pointer.x + CURSOR_REACH, glyph.x + glyph.w) + GAP;
  if (right + size.w <= bounds.w) return { left: right, top: fitY(glyph.y + glyph.h / 2 - size.h / 2) };
  return { left: fitX(glyph.x), top: fitY(above) };
}

/** A dimension's colour: Preferences › Sketch › Dimension color's own colour when set, else the theme's, or text_dim
 *  for a driven one (prefs.rs dimension_colour, upstream c1500382e). Conflicts, selection and hover keep theirs. */
export function dimensionColour(driven: boolean, p: Prefs = prefs()): string {
  const c = p.dimension_colour;
  return c ? `rgb(${c[0]}, ${c[1]}, ${c[2]})` : driven ? "var(--text_dim)" : "var(--dimension)";
}

/** A dimension's lines, arcs and arrows, and its text on the viewport-coloured box unless `text` is false (the value
 *  editor covers it). */
export function DimShape({ d, color, text }: { d: DimView; color: string; text: boolean }) {
  // Preferences › Sketch › Dimension text size (the box was laid out at this scale, annotate.ts layoutDimensions).
  const scale = usePrefs((s) => s.prefs.dimension_text_scale);
  return (
    <g stroke={color} fill={color}>
      {d.lines.map(([a, b], i) => (
        <line key={i} x1={a.x} y1={a.y} x2={b.x} y2={b.y} strokeWidth={1} />
      ))}
      {d.arcs.map((arc, i) => (
        <polyline key={`a${i}`} points={arc.map((q) => `${q.x},${q.y}`).join(" ")} fill="none" strokeWidth={1} />
      ))}
      {d.arrows.map((t, i) => (
        <polygon key={`t${i}`} points={t.map((q) => `${q.x},${q.y}`).join(" ")} stroke="none" />
      ))}
      {text && (
        <>
          <rect x={d.at.x - d.half.w} y={d.at.y - d.half.h} width={2 * d.half.w} height={2 * d.half.h} rx={2} className="dimbox" stroke="none" />
          <text x={d.at.x} y={d.at.y + 5 * scale} textAnchor="middle" stroke="none" className="dimtext" style={scale === 1 ? undefined : { fontSize: `${13 * scale}px` }}>
            {d.text}
          </text>
        </>
      )}
    </g>
  );
}

/** The open sketch as the overlay draws it: where a preview stands for it (a drag, a dimension's typed value), its
 *  points and the committed constraints at their previewed places, so the whole sketch is drawn as the preview leaves it
 *  (dim_view.rs show, upstream #11584); what the preview adds (the dimension being typed) is drawn as the draft. */
function shownSketch(sk: SketchView | null, previewed: readonly SketchView[] | undefined): SketchView | null {
  const p = sk && previewed?.find((k) => k.stepId === sk.stepId);
  if (!sk || !p) return sk;
  const ids = new Set(sk.constraints.map((c) => c.id));
  return { ...p, constraints: p.constraints.filter((c) => ids.has(c.id)) };
}

export function SketchOverlay() {
  const snap = useStore((s) => s.snapshot);
  const theme = useStore((s) => s.theme);
  const hover = useStore((s) => s.hover);
  const selection = useStore((s) => s.selection);
  const picks = useTool((s) => s.picks);
  const hoverHit = useTool((s) => s.hoverHit);
  const liveDim = useTool((s) => s.dim);
  const tool = useStore((s) => s.tool);
  // The sketch's look follows Preferences (dimension text and colour, decimals, glyphs zoomed out).
  const pr = usePrefs((s) => s.prefs);
  const edit = useDimEdit();
  const [, tick] = useReducer((n: number) => n + 1, 0);
  useEffect(() => camera.subscribe(tick), []);
  void theme;
  const hiddenProjected = useStore((x) => x.hiddenProjected);
  const preview = useStore((s) => s.preview);
  const sk = shownSketch(activeSketch(), preview?.snapshot.sketches);
  // Found once per snapshot: only where they are on screen changes as the camera moves.
  const loose = useMemo(() => (snap ? snap.sketches.filter((k) => k.stepId !== snap.state.activeSketch).map((k) => ({ sketch: k, points: standalonePoints(k) })).filter((k) => k.points.length) : []), [snap]);
  if (!snap) return null;
  const standalone = loose.flatMap(({ sketch, points }) => points.map((pt) => projector(sketch)(pt.pos)));
  const others = (
    <svg className="sketch-overlay" style={{ position: "absolute", left: 0, top: 0, width: "100%", height: "100%", pointerEvents: "none" }}>
      {standalone.map((s, i) => (s ? <rect key={i} x={s.x - 2} y={s.y - 2} width={4} height={4} fill="var(--sketch)" /> : null))}
    </svg>
  );
  if (!sk) return standalone.length ? others : null;
  const p = projector(sk);
  const { glyphs, dims } = annotations(sk);
  type SkSel = Extract<Sel, { kind: "skpoint" | "skcurve" | "skcons" }>;
  // As store.ts sameSel compares them: one key per selected item, so a lookup is not a pass over the selection.
  const selected = new Set(selection.map((x) => JSON.stringify(x)));
  const hoverKey = hover ? JSON.stringify(hover) : null;
  const lit = (sel: SkSel) => selected.has(JSON.stringify(sel)) || (sel.kind !== "skcons" && picks.includes(sel.id));
  const hovered = (sel: SkSel) => (hoverKey !== null && hoverKey === JSON.stringify(sel)) || (hoverHit !== null && sel.kind !== "skcons" && hoverHit.id === sel.id);
  const locked = new Set(sk.constraints.flatMap((c) => (c.kind.kind === "fix" ? [c.kind.point] : [])));
  const hideLinked = hiddenProjected.has(sk.stepId);
  const determined = new Set(sk.determined?.points ?? []);
  const conflicting = new Set(sk.report.conflicting);
  // Points a conflicting constraint holds, in the conflict colour (#7244).
  const held = conflictHeld(sk).points;
  const redundant = new Set(sk.report.redundant);
  const inactive = new Set(inactiveConstraints(asModel(sk)));
  const name = sketchName(snap, sk.stepId) ?? "the sketch";
  const editing = edit.sketch ? undefined : dims.find((d) => d.id === edit.id);
  const draft = liveDim ? draftView(liveDim, p, mmPerPx(), liveDim.typed && preview ? sk : undefined) : null;
  const editorAt = editing ? dimensionBoxAt(editing.at, false, view) : null;
  // A glyph is lit when any constraint it stands for is selected, or when it is hovered; the hovered one (else a
  // selected one) lights the entities its constraints tie and the hovered one shows its label.
  const selectedCons = new Set(selection.flatMap((x) => (x.kind === "skcons" ? [x.id] : [])));
  const hoverId = hover?.kind === "skcons" ? hover.id : null;
  const looks = glyphs.map((g) => glyphLook(g, { lit: g.group.some((id) => selectedCons.has(id)) || g.id === hoverId, conflicting, redundant, inactive }));
  const hoverGlyph = glyphs.find((g) => g.id === hoverId);
  const litGlyph = hoverGlyph ?? glyphs.find((g) => g.group.some((id) => selectedCons.has(id)));
  const tied = litGlyph ? glyphEntities(sk, litGlyph) : null;
  // Line midpoints selected (sel_edge) or hovered (hover_profile_edge): a 2 px triangle and "MID" (viewport.rs
  // midpoint_marker); a selected one drawn once.
  // The hover of a midpoint belongs to no tool: a tool running (or one that just ran) leaves it unlit.
  const midIds = [...new Set([...selection.flatMap((x) => (x.kind === "skmid" ? [x.id] : [])), ...(hover?.kind === "skmid" && !tool ? [hover.id] : [])])];
  const mids = midIds.flatMap((id) => {
    const at = lineMidpoint(sk, id);
    const s = at && p(at);
    const color = selection.some((x) => x.kind === "skmid" && x.id === id) ? FIXED.sel_edge : FIXED.hover_profile_edge;
    return s ? [{ id, at: s, color }] : [];
  });
  return (
    <>
      {standalone.length > 0 && others}
      <svg className="sketch-overlay" style={{ position: "absolute", left: 0, top: 0, width: "100%", height: "100%", pointerEvents: "none" }}>
        {/* Upstream's order (viewport.rs overlays, then dim_view, then sketch_tools): points, dimensions, the lit
            glyph's entities, then the glyphs on top. */}
        {sk.points.map((pt) => {
          const s = p(pt.pos);
          if (!s) return null;
          const sel = { kind: "skpoint" as const, id: pt.id };
          const ring = lit(sel) ? FIXED.sel_edge : hovered(sel) ? FIXED.hover_profile_edge : null;
          if (pt.text || (pt.link !== undefined && hideLinked)) return null;
          if (pt.id === ORIGIN)
            return (
              <g key={pt.id}>
                <circle cx={s.x} cy={s.y} r={3.5} fill={FIXED.sketch_origin} stroke="var(--body_edge)" strokeWidth={1} />
                {ring && <circle cx={s.x} cy={s.y} r={6} fill="none" stroke={ring} strokeWidth={2} />}
              </g>
            );
          // What a conflicting constraint holds shows the conflict first; linked reference geometry is drawn purple.
          const fill = held.has(pt.id) ? "var(--error)" : pt.link !== undefined ? "var(--sketch_projected)" : locked.has(pt.id) || pt.fixed ? "var(--sketch_locked)" : determined.has(pt.id) || sk.report.dof === 0 ? "var(--sketch_point)" : "var(--sketch)";
          return (
            <g key={pt.id}>
              <rect x={s.x - 2.5} y={s.y - 2.5} width={5} height={5} fill={fill} />
              {ring && <circle cx={s.x} cy={s.y} r={6} fill="none" stroke={ring} strokeWidth={2} />}
            </g>
          );
        })}
        <WireMarks sk={sk} lit={(id) => lit({ kind: "skpoint", id })} hovered={(id) => hovered({ kind: "skpoint", id })} />
        <LooseEndMarkers sk={sk} project={p} />
        {dims.map((d) => {
          const sel = { kind: "skcons" as const, id: d.id };
          const color = conflicting.has(d.id) ? "var(--error)" : lit(sel) || hovered(sel) ? "var(--accent)" : dimensionColour(d.driven, pr);
          return <DimShape key={d.id} d={d} color={color} text={d !== editing} />;
        })}
        {/* The Dimension tool's draft, drawn as it will be placed (dim_view.rs show); a pinned value box covers its text. */}
        {draft && <DimShape d={draft} color={dimensionColour(liveDim!.draft!.constraint.driven, pr)} text={!liveDim!.pinned} />}
        {tied && (
          <g stroke="var(--accent)" fill="var(--accent)">
            {tied.curves.map((id) => {
              const c = sk.curves.find((x) => x.id === id);
              const pts = c ? curvePolyline(sk, c).map((q) => p(q)) : [];
              return pts.every(Boolean) ? <polyline key={id} points={pts.map((q) => `${q!.x},${q!.y}`).join(" ")} fill="none" strokeWidth={3} strokeOpacity={0.7} /> : null;
            })}
            {tied.points.map((id) => {
              const at = pointAt(sk, id);
              const s = at ? p(at) : null;
              return s ? <circle key={id} cx={s.x} cy={s.y} r={4.5} stroke="none" /> : null;
            })}
          </g>
        )}
        {glyphs.map((g, i) => {
          // A shared MidPoint glyph is lit, failing or dimmed for every constraint it stands for.
          const look = looks[i]!;
          return (
            <g key={`${g.id}-${i}`}>
              {/* A faint leader back to the entity when the glyph was pushed away from it. */}
              {g.leader && <line x1={g.leader.x} y1={g.leader.y} x2={g.x} y2={g.y} stroke="var(--text_dim)" strokeOpacity={0.6} strokeWidth={0.8} />}
              <rect x={g.x - 7.5} y={g.y - 7.5} width={15} height={15} rx={3} fill={look.fill} stroke={look.edge} strokeWidth={1} strokeDasharray={look.dashed ? "2 2" : undefined} />
              {g.letter && (
                <text x={g.x} y={g.y + 4} textAnchor="middle" className="glyphtext" style={{ fill: look.ink }} opacity={look.dim ? 0.45 : 1}>
                  {g.letter}
                </text>
              )}
            </g>
          );
        })}
        {mids.map((m) => (
          <g key={`mid-${m.id}`} stroke={m.color} fill="none">
            <polygon points={`${m.at.x},${m.at.y - 6} ${m.at.x + 6},${m.at.y + 5} ${m.at.x - 6},${m.at.y + 5}`} strokeWidth={2} />
            <text x={m.at.x + 10} y={m.at.y - 8} stroke="none" fill={m.color} className="midtext">
              MID
            </text>
          </g>
        ))}
      </svg>
      {/* Glyph icons go in HTML: the vendored icon renderer emits markup, not SVG nodes. */}
      {glyphs.map((g, i) =>
        g.icon ? (
          <div key={`i${g.id}-${i}`} className="glyphicon" style={{ left: g.x - 6.5, top: g.y - 6.5, opacity: looks[i]!.dim ? 0.45 : 1 }}>
            <Icon id={g.icon} size={13} />
          </div>
        ) : null,
      )}
      {hoverGlyph && <GlyphTip glyph={hoverGlyph} label={glyphLabel(hoverGlyph, redundant, inactive)} />}
      <div className={`dof ${sk.report.status !== "ok" ? "error" : ""}`}>
        {dofLine(name, sk)}
      </div>
      {editing && editorAt && <DimensionEditor at={editorAt} />}
    </>
  );
}

/** The value of the dimension being edited, typed over its text: Enter changes it, Esc or a press elsewhere leaves it. */
export function DimensionEditor({ at }: { at: { left: number; top: number } }) {
  const edit = useDimEdit();
  const editor = useRef<HTMLInputElement>(null);
  useEffect(() => editor.current?.select(), [edit.id]);
  return (
    <input
      ref={editor}
      className="dimeditor"
      style={at}
      value={edit.text}
      placeholder={`Dimension: ${edit.id}`}
      autoFocus
      onChange={(e) => useDimEdit.setState({ text: e.target.value })}
      onPointerDown={(e) => e.stopPropagation()}
      onBlur={() => useDimEdit.setState({ id: null })}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") void applyDimensionEdit();
        else if (e.key === "Escape") useDimEdit.setState({ id: null });
      }}
    />
  );
}

/** The open sketch's 3D curves over the view (sketch3d.rs show at b01cd951): each control point spline's control
 *  polygon dashed 1 px in rubber_band, then every drawn point as a 6 px square in sketch_point_free, a selected 3D point
 *  in the accent colour with the 6 px ring a planar point's selection wears. */
function WireMarks({ sk, lit, hovered }: { sk: SketchView; lit: (id: string) => boolean; hovered: (id: string) => boolean }) {
  const polygons = controlPolygons(sk).flatMap((poly) => {
    const legs = poly.map((q) => toScreen(q));
    return legs.every((s) => s !== null) ? [legs.map((s) => `${s!.x},${s!.y}`).join(" ")] : [];
  });
  return (
    <g className="sketch-wires">
      {polygons.map((pts, i) => (
        <polyline key={`c${i}`} points={pts} fill="none" stroke="var(--rubber_band)" strokeWidth={1} strokeDasharray="4 3" />
      ))}
      {drawnPoints(sk).map(({ wire, index, at }) => {
        const s = toScreen(at);
        if (!s) return null;
        const on = lit(wire);
        const ring = on ? FIXED.sel_edge : hovered(wire) ? FIXED.hover_profile_edge : null;
        return (
          <g key={`${wire}:${index}`} data-wire={wire}>
            <rect x={s.x - 3} y={s.y - 3} width={6} height={6} fill={on ? "var(--accent)" : "var(--sketch_point_free)"} />
            {ring && <circle cx={s.x} cy={s.y} r={6} fill="none" stroke={ring} strokeWidth={2} />}
          </g>
        );
      })}
    </g>
  );
}
