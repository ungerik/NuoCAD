// Project and Include 3D Geometry as sketch tools, ported from ui-egui sketch_tools.rs (Mode::ModelRef: "click edges,
// faces, vertices, other sketches' curves, axes or planes") and tools.rs projection_preselection: while the sketch is
// open, a click on a model edge, face or corner, an origin plane, a curve or point of another sketch (or the origin and
// its axes in the browser) runs the command with that one reference, and the tool stays on for the next; a Project click
// on nothing says so (project_click, upstream 12cf0b295 #16343, read at 578451de). A selection
// made before the tool starts runs at once. Intersect picks through its dialog (Dialogs.tsx), with the same references.
// A pick names its source as the core takes it: a step and a role, never a point in space (porting guide §6). In
// Construction mode the three make construction curves (sketch_palette.rs apply_mode, upstream 07fa5e4f1 #9945, read
// at 578451de).
// The constraint tools take a body's edge or corner as well, where nothing of the open sketch is under the pointer
// (tools.rs Kind::Pick `model`, upstream d7252f224 #6348 and 3bab870ae #17976, read at b01cd951): the command projects it
// into the sketch in its own step.

import { create } from "zustand";
import type { SketchView } from "../../ops/cadops";
import type { BodyView, OpCall } from "../../runtime/protocol";
import type { EntityRef } from "../../log/document";
import { isModelOperand, OPERAND_KEYS } from "../../ops/links";
import { label } from "../commands";
import { useStore, type Sel } from "../store";
import { camera } from "../viewport/camera";
import { pickAt, type PickInput } from "../viewport/pick";
import { toWorld } from "../viewport/scene";
import { project } from "../viewport/view";
import { curvePolyline } from "../../sketch/geom";
import { drawingLineType } from "./lineType";
import { sketchName as sketchNameOf } from "../shell/features";

/** The click tools that take model references (Intersect is a dialog: actions.ts DIALOG_COMMANDS). */
export const REFERENCE_TOOLS: ReadonlySet<string> = new Set(["sketch.project", "sketch.include_3d"]);

/** The drawing line type as a reference command's param: in Construction mode the curves Project, Intersect and Include
 *  3D Geometry make are construction geometry, in the command's own step (sketch_palette.rs apply_mode, which upstream
 *  runs after every SKETCH › CREATE command; #9945 made it read the curves of their links). */
export function lineTypeParams(): { construction?: true } {
  return drawingLineType() === 1 ? { construction: true } : {};
}

export function isReferenceTool(cmd: string | null): boolean {
  return cmd !== null && REFERENCE_TOOLS.has(cmd);
}

/** What a reference tool shows under the pointer: a corner's place on screen, or another sketch's curve or point. */
export interface ReferenceHover {
  readonly x: number;
  readonly y: number;
  readonly label: string;
  /** Another sketch's curve under the pointer, as a polyline on screen. */
  readonly polyline?: readonly { readonly x: number; readonly y: number }[];
}

export const useReference = create<{ hover: ReferenceHover | null }>()(() => ({ hover: null }));

/** How near (px) a click must land to another sketch's curve or point. */
const CURVE_PX = 6;
const POINT_PX = 8;

/** What a model pick may be for each tool: Intersect cuts bodies, faces and edges; Include takes edges and corners. */
function accepts(cmd: string): Sel["kind"][] {
  // Intersect's bodies come through its dialog's Bodies filter.
  if (cmd === "sketch.intersect") return ["edge", "face"];
  if (cmd === "sketch.include_3d") return ["vertex", "edge", "face"];
  return ["vertex", "edge", "face", "plane"];
}

function modelInput(kinds: readonly Sel["kind"][]): PickInput | null {
  const s = useStore.getState();
  if (!s.snapshot) return null;
  return {
    bodies: s.snapshot.bodies,
    meshes: s.meshes,
    hidden: s.hiddenBodies,
    planeSize: s.showOrigin ? 0.15 * 0.4 * camera.get().distance : 0,
    accept: new Set(kinds),
    planesXray: false,
  };
}

/** A reference and how the status line names it. */
interface Found {
  readonly ref: unknown;
  readonly label: string;
  readonly sel?: Sel;
  readonly hover?: ReferenceHover;
}

/** The other sketches a reference tool can take curves and points from by a click: the finished ones before the open
 *  sketch that the viewport shows (an extruded sketch is hidden with its body, as upstream hides it). */
export function sourceSketches(): SketchView[] {
  const s = useStore.getState();
  const snap = s.snapshot;
  const open = snap?.state.activeSketch;
  if (!snap || !open) return [];
  const order = new Map(snap.steps.map((x, i) => [x.stepId, i]));
  const at = order.get(open) ?? Infinity;
  const consumed = new Set(snap.steps.filter((x) => x.command === "solid.extrude" && !x.retracted).map((x) => String(x.params["sketch"])));
  return snap.sketches.filter((k) => k.stepId !== open && k.finished && !consumed.has(k.stepId) && (order.get(k.stepId) ?? Infinity) < at);
}

/** A sketch as the browser and timeline name it: by the name it was given, else `Sketch2`. */
function sketchName(stepId: string): string {
  const snap = useStore.getState().snapshot;
  return (snap && sketchNameOf(snap, stepId)) ?? "a sketch";
}

/** Another sketch's point or curve under (x, y): the nearest point of any source sketch, else the nearest curve. */
function sketchAt(x: number, y: number, cmd: string): Found | null {
  let best: (Found & { px: number }) | null = null;
  const sketches = sourceSketches();
  if (cmd !== "sketch.intersect") {
    for (const sk of sketches) {
      const name = sketchName(sk.stepId);
      for (const p of sk.points) {
        if (p.id === "origin") continue;
        const q = project(toWorld(sk.frame, p.pos).toArray() as [number, number, number]);
        const px = Math.hypot(q.x - x, q.y - y);
        if (px <= POINT_PX && (!best || px < best.px)) best = { px, ref: { sketch: sk.stepId, point: p.id }, label: `point ${p.id} of ${name}`, hover: { x: q.x, y: q.y, label: `point ${p.id} of ${name}` } };
      }
    }
  }
  // A point under the pointer wins over any curve: a curve ends at its points.
  if (best) return best;
  for (const sk of sketches) {
    const name = sketchName(sk.stepId);
    for (const c of sk.curves) {
      const pts = curvePolyline(sk, c).map((p) => project(toWorld(sk.frame, p).toArray() as [number, number, number]));
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1]!, b = pts[i]!;
        const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
        const t = l2 > 0 ? Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / l2)) : 0;
        const px = Math.hypot(a.x + dx * t - x, a.y + dy * t - y);
        if (px <= CURVE_PX && (!best || px < best.px)) best = { px, ref: { sketch: sk.stepId, curve: c.id }, label: `curve ${c.id} of ${name}`, hover: { x, y, label: `curve ${c.id} of ${name}`, polyline: pts } };
      }
    }
  }
  return best;
}

/** What a reference tool would take at (x, y): another sketch's point or curve, else a model corner, edge, face, origin
 *  plane or body. A pick the core cannot name yet (a fillet's own edge) says so. */
export function referenceAt(x: number, y: number, cmd: string): Found | { readonly refused: string } | null {
  const own = sketchAt(x, y, cmd);
  if (own) return own;
  const input = modelInput(accepts(cmd));
  const p = input ? pickAt(x, y, input) : null;
  if (!p) return null;
  return modelRef(p.sel, p.point.toArray() as [number, number, number]);
}

/** A model selection as a reference: an edge, face or corner by its step and role, an origin plane, axis or the origin,
 *  a body by the step that built it. */
export function modelRef(sel: Sel, at?: readonly [number, number, number]): Found | { readonly refused: string } | null {
  const snap = useStore.getState().snapshot;
  const body = (name: string) => snap?.bodies.find((b) => b.name === name);
  switch (sel.kind) {
    case "plane": return { ref: { plane: sel.name }, label: `${sel.name} plane`, sel };
    case "axis": return { ref: { axis: sel.name }, label: `${sel.name} axis`, sel };
    case "origin": return { ref: "origin", label: "origin", sel };
    case "body": {
      const b = body(sel.body);
      return b ? { ref: { body: { step: b.step } }, label: b.name, sel } : null;
    }
    case "edge":
    case "face":
    case "vertex": {
      const b = body(sel.body);
      const item = sel.kind === "edge" ? b?.edges[sel.index] : sel.kind === "face" ? b?.faces[sel.index] : b?.vertices?.[sel.index];
      if (!b || !item) return null;
      if (!item.ref) return { refused: b.mesh ? `\`${item.label}\` is a ${sel.kind} of mesh body \`${b.name}\` (a mesh, not a solid): use Convert Mesh to make it a solid first` : `${item.label}: this ${sel.kind} has no stable reference yet (it was not made by an extrude)` };
      const hover = sel.kind === "vertex" && at ? (() => { const q = project(at); return { x: q.x, y: q.y, label: item.label }; })() : undefined;
      // A face's pick carries its index beside its role: the role is what the core keeps (guide §6).
      const named = item.ref.role !== undefined ? { step: item.ref.step, role: item.ref.role } : { step: item.ref.step, index: item.ref.index };
      return { ref: { [sel.kind]: named }, label: item.label, sel, ...(hover ? { hover } : {}) };
    }
    default:
      return null;
  }
}

/** Whether a constraint tool takes a body's edge or corner as a pick (links.ts OPERAND_KEYS). The Dimension tool's command
 *  takes them too, but the tool does not pick them yet (TODOS.md). */
export function takesModelPicks(cmd: string | null): boolean {
  return cmd !== null && cmd !== "sketch.dimension" && Object.hasOwn(OPERAND_KEYS, cmd);
}

/** How near (px) a Coincident pick on a body's edge must be to the edge's middle to take that middle (tools.rs
 *  EDGE_MIDDLE_PX). */
const EDGE_MIDDLE_PX = 8;

/** A body's edge or corner as a constraint tool's pick: its operand as JSON, so it sits among the picks' ids (tools.rs
 *  run_pick). */
interface ModelPick {
  readonly pick: string;
  readonly sel: Sel;
  readonly hover: ReferenceHover | null;
}

/** The middle of a body's straight edge (one segment as drawn), or null: a circle's edge has no middle to hold. */
function edgeMiddle(body: BodyView | undefined, index: number): readonly [number, number, number] | null {
  const e = body && useStore.getState().meshes.get(body.meshId)?.edges[index];
  return e && e.count === 2 ? e.midpoint : null;
}

/** Why a constraint tool does not take an edge or a corner in a further place of its component: a constraint reads the
 *  first (links.ts parseOperand). */
const FURTHER_PLACE = "a constraint reads the first placement of a component placed more than once: pick the edge or corner there";

/** Whether body `name` stands in more than one place (BodyView.placement), so that a selection of its edge or corner does
 *  not say which it means. */
export function placedAgain(name: string): boolean {
  return useStore.getState().snapshot?.bodies.some((b) => b.name === name && b.placement !== undefined) ?? false;
}

/** The body's edge, or with `corners` its corner, that constraint tool `cmd` would take at (x, y): Coincident takes a
 *  straight edge near its middle as that middle (#17920). One the core cannot name yet says so. */
export function modelPickAt(x: number, y: number, cmd: string, corners: boolean): ModelPick | { readonly refused: string } | null {
  if (!takesModelPicks(cmd)) return null;
  const input = modelInput(corners ? ["vertex", "edge"] : ["edge"]);
  const p = input ? pickAt(x, y, input) : null;
  const found = p && modelRef(p.sel, p.point.toArray() as [number, number, number]);
  if (!found || "refused" in found) return found;
  if (p.placement !== undefined) return { refused: `${found.label}: ${FURTHER_PLACE}` };
  const sel = p.sel;
  if (cmd === "sketch.constraint.coincident" && sel.kind === "edge") {
    const mid = edgeMiddle(input!.bodies.find((b) => b.name === sel.body), sel.index);
    const at = mid && project([...mid]);
    if (at && Math.hypot(at.x - x, at.y - y) <= EDGE_MIDDLE_PX) return { pick: JSON.stringify({ midpoint: found.ref }), sel, hover: { x: at.x, y: at.y, label: "Midpoint" } };
  }
  return { pick: JSON.stringify(found.ref), sel, hover: found.hover ?? null };
}

/** The operand a pick of a body's edge or corner names, or null for a pick of the sketch's own (an id, `mid:`, `axis:`). */
export function modelOperand(pick: string): Record<string, unknown> | null {
  if (!pick.startsWith("{")) return null;
  let v: unknown;
  try {
    v = JSON.parse(pick);
  } catch {
    return null; // an id of the sketch's own: a log may hold any text as one
  }
  return isModelOperand(v) ? (v as Record<string, unknown>) : null;
}

/** The body items a constraint tool's picks name, found on `bodies` by their references: the edges to light, and where to
 *  ring a corner or an edge's middle. */
export function pickedModel(picks: readonly string[], bodies: readonly BodyView[]): { edges: Sel[]; points: (readonly [number, number, number])[] } {
  const edges: Sel[] = [], points: (readonly [number, number, number])[] = [];
  for (const pick of picks) {
    const o = modelOperand(pick);
    if (!o) continue;
    const { edge, vertex } = (o["midpoint"] ?? o) as { edge?: EntityRef; vertex?: EntityRef };
    const named = (r: EntityRef | undefined) => (x: BodyView["edges"][number]) => r !== undefined && x.ref?.step === r.step && (r.role !== undefined ? x.ref.role === r.role : x.ref.index === r.index);
    for (const b of bodies) {
      if (b.placement !== undefined) continue; // the operand reads the first place
      b.edges.forEach((e, index) => {
        if (!named(edge)(e)) return;
        edges.push({ kind: "edge", body: b.name, index });
        const mid = o["midpoint"] ? edgeMiddle(b, index) : null;
        if (mid) points.push(mid);
      });
      for (const v of b.vertices ?? []) if (named(vertex)(v)) points.push(v.point);
    }
  }
  return { edges, points };
}

/** The pointer moved with a reference tool on: what a click would take is lit (a model item as the viewport hover, another
 *  sketch's curve or a corner drawn over the canvas). */
export function referenceMove(x: number, y: number, cmd: string): void {
  const found = referenceAt(x, y, cmd);
  const s = useStore.getState();
  if (!found || "refused" in found) {
    s.setHover(null);
    useReference.setState({ hover: null });
    return;
  }
  s.setHover(found.sel ?? null);
  useReference.setState({ hover: found.hover ?? null });
}

/** The command with one reference, as a sketch edit. */
function call(cmd: string, refs: unknown[]): OpCall {
  return { op: "sketch.edit", command: cmd as "sketch.project", params: { refs, ...lineTypeParams() } };
}

/** Runs the tool's command on the references; the status line says what it added. */
async function run(cmd: string, refs: unknown[], what: string): Promise<boolean> {
  const s = useStore.getState();
  const r = await s.mutate(call(cmd, refs), `${label(cmd)} ${what}`);
  if (!r.ok) return false;
  const made = r.result.created;
  const curves = made?.curves.length ?? 0, points = made?.points.length ?? 0;
  // A result the sketch hides said nothing (upstream link_status): the line says why it does not show.
  const hidden = s.snapshot?.state.activeSketch && useStore.getState().hiddenProjected.has(s.snapshot.state.activeSketch) ? " (hidden: Projected Geometries is off in the sketch palette)" : "";
  s.say(`${label(cmd)}: ${what}, ${curves ? `${curves} curve${curves === 1 ? "" : "s"}` : `${points} point${points === 1 ? "" : "s"}`} added${hidden}`);
  return true;
}

/** A click with a reference tool on: the item under it is taken (the tool stays on). */
export async function referenceClick(x: number, y: number, cmd: string): Promise<void> {
  const found = referenceAt(x, y, cmd);
  // A Project click on nothing says so instead of returning as if the tool were not running (sketch_tools.rs
  // project_click, upstream 12cf0b295 #16343; its click in a hole's opening, which projects the rim, is not ported).
  if (!found) return cmd === "sketch.project" ? useStore.getState().say("Project: nothing under the cursor", true) : undefined;
  if ("refused" in found) return useStore.getState().say(found.refused, true);
  useReference.setState({ hover: null });
  await run(cmd, [found.ref], found.label);
}

/** A browser row (the origin, an axis, a plane) clicked while a reference tool is on: it is taken. True when it was. */
export async function referenceBrowserPick(sel: Sel): Promise<boolean> {
  const cmd = useStore.getState().tool;
  if (!isReferenceTool(cmd)) return false;
  const found = modelRef(sel);
  if (!found || "refused" in found) return false;
  await run(cmd!, [found.ref], found.label);
  return true;
}

/** Upstream projection_preselection: a selection made before the tool starts, every item of it a reference, runs at once
 *  (at most 1000; a part of it is never taken). */
export function referencePreselection(cmd: string, selection: readonly Sel[]): OpCall | null {
  if (!REFERENCE_TOOLS.has(cmd) || !selection.length || selection.length > 1000) return null;
  const refs: unknown[] = [];
  for (const sel of selection) {
    const found = modelRef(sel);
    if (!found || "refused" in found) return null;
    refs.push(found.ref);
  }
  return call(cmd, refs);
}
