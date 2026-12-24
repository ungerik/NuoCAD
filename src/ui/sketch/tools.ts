// Interactive sketch tools, ported from ui-egui tools.rs (Kind, Tool, on_click, place, run_shape, run_pick, finish):
// click points on the sketch plane, or pick sketch entities, and the tool runs the matching command. Drawing tools
// place their points through snapping (snap.ts) and the value boxes (dims.ts); a chained line continues from
// "<line>.end"; after a shape the tool stays active with its points cleared. Constraint tools take picks in click
// order; Horizontal/Vertical takes a line or two points. The Dimension tool (dim_view.rs) begins as soon as the picks
// determine a dimension: its value box shows what the geometry measures, the text follows the pointer until a click
// pins it, and Enter places it; a click on a line's midpoint picks the line, and the midpoint once a second entity
// follows (upstream #4872). Esc and right-click clear what is pending, then end the tool.

import { create } from "zustand";
import type { OpResult, SketchView } from "../../ops/cadops";
import { autoOrientation, MAX_EQUAL_CURVES, midpointOrientation, SKETCH_EDIT_KEYS } from "../../ops/sketchops";
import type { OpCall, PreviewSnapshot } from "../../runtime/protocol";
import { arcAngles, axisDir, centerOf, curveEnds, isAngle, radiusOf, type LinearAxis, type SketchModel, type SketchConstraint, resolvePoint } from "../../sketch/model";
import { flipsWhenNegative } from "../../sketch/negativeDimension";
import { MAX_PATH_POINTS, sharedEndAt, trimAlong, trimPathRun, type TrimPathRun } from "../../sketch/modify";
import { label } from "../commands";
import { unported } from "../unported";
import { prefs, snapSuppressed, type Prefs } from "../prefs";
import { onDesignLeft, useStore, type Sel } from "../store";
import { camera, gridStep, halfHeight } from "../viewport/camera";
import { toWorld } from "../viewport/scene";
import { onPlane, pixelSize, project } from "../viewport/view";
import { boxesFor, centerArcSweep, dimensionsOf, effective, followArcTurn, formatBox, live, lockedValue, placed, polygonSides, roundedRadius, validateBoxes, type DimBox } from "./dims";
import { slotWidthAt, tangentArcStartsAt } from "./outlines";
import { closesSpline, isSplineTool, splineParams } from "./splineTool";
import { ellipseCurve } from "../../sketch/ellipse";
import { alignmentPoints } from "./midpoints";
import { profileCurves } from "./chains";
import { inferenceConstraint, type Inference } from "./inference";
import { drawingLineType } from "./lineType";
import { reloadOnHotUpdate } from "../hot";
import { layoutDimensions } from "./annotate";
import { applyDimensionEdit, switchDimensionEdit, useDimEdit } from "./SketchOverlay";
import { circlesAxis, edgeDimension, farEdgeFromPoint, pickedFarSideAlong } from "../../sketch/edgeDimension";
import { ACTIVE_PICK_BONUS_PX, asModel, pickSketch, pointAt, POINT_PICK_PX, type P2, type Projector, type SketchHit } from "../../sketch/geom";
import { formatAngle, formatBare, formatLength, parseAngle, parseLength, snapPoint, valueOrExpr, type SnapCurve, type Snapped } from "./snap";
import { modelOperand, modelPickAt, modelRef, placedAgain, referenceClick, referenceMove, takesModelPicks, useReference } from "./reference";

export type ToolKind = { readonly kind: "draw"; readonly n: number } | { readonly kind: "pick"; readonly n: number } | { readonly kind: "hv" } | { readonly kind: "dimension" } | { readonly kind: "at" } | { readonly kind: "corner" } | { readonly kind: "reference" };

/** The ported tools (tools.rs Tool::for_command); `n` points complete a shape, 0 chains until finished. */
export const TOOLS: Readonly<Record<string, ToolKind>> = {
  "sketch.line": { kind: "draw", n: 0 },
  "sketch.rectangle.two_point": { kind: "draw", n: 2 },
  "sketch.rectangle.center": { kind: "draw", n: 2 },
  "sketch.rectangle.three_point": { kind: "draw", n: 3 },
  "sketch.circle.center": { kind: "draw", n: 2 },
  "sketch.circle.two_point": { kind: "draw", n: 2 },
  "sketch.circle.three_point": { kind: "draw", n: 3 },
  "sketch.polygon.inscribed": { kind: "draw", n: 2 },
  "sketch.polygon.circumscribed": { kind: "draw", n: 2 },
  "sketch.polygon.edge": { kind: "draw", n: 2 },
  "sketch.slot.center_to_center": { kind: "draw", n: 3 },
  "sketch.slot.overall": { kind: "draw", n: 3 },
  "sketch.slot.center_point": { kind: "draw", n: 3 },
  "sketch.line.midpoint": { kind: "draw", n: 2 },
  "sketch.arc.tangent": { kind: "draw", n: 2 },
  "sketch.arc.three_point": { kind: "draw", n: 3 },
  "sketch.arc.center_point": { kind: "draw", n: 3 },
  "sketch.point": { kind: "draw", n: 1 },
  // Fit points until finished (right-click, Esc) or closed on the first (splineTool.ts).
  "sketch.spline.fit_point": { kind: "draw", n: 0 },
  "sketch.spline.control_point": { kind: "draw", n: 0 },
  "sketch.ellipse": { kind: "draw", n: 3 },
  "sketch.dimension": { kind: "dimension" },
  "sketch.constraint.horizontal_vertical": { kind: "hv" },
  "sketch.constraint.fix": { kind: "pick", n: 1 },
  "sketch.constraint.coincident": { kind: "pick", n: 2 },
  "sketch.constraint.tangent": { kind: "pick", n: 2 },
  "sketch.constraint.equal": { kind: "pick", n: 2 },
  "sketch.constraint.parallel": { kind: "pick", n: 2 },
  "sketch.constraint.perpendicular": { kind: "pick", n: 2 },
  "sketch.constraint.concentric": { kind: "pick", n: 2 },
  "sketch.constraint.collinear": { kind: "pick", n: 2 },
  "sketch.constraint.curvature": { kind: "pick", n: 2 },
  "sketch.constraint.midpoint": { kind: "pick", n: 2 },
  "sketch.constraint.symmetry": { kind: "pick", n: 3 },
  // Lines until right-click or Esc applies them (sketch_tools.rs Mode::Entities(0) and finish).
  "sketch.constraint.polygon": { kind: "pick", n: 0 },
  // A click on a curve, where it lands (tools.rs Kind::Trim and the MODIFY tools).
  "sketch.trim": { kind: "at" },
  "sketch.extend": { kind: "at" },
  "sketch.break": { kind: "at" },
  // A corner point, then its value (tools.rs: Fillet and the chamfers pick the corner, the values follow).
  "sketch.fillet": { kind: "corner" },
  "sketch.chamfer.equal_distance": { kind: "corner" },
  "sketch.chamfer.two_distance": { kind: "corner" },
  "sketch.chamfer.distance_angle": { kind: "corner" },
  "sketch.rectangle.rounded": { kind: "draw", n: 2 },
  // The selection, mirrored about the line clicked.
  "sketch.mirror": { kind: "at" },
  // A click on model geometry, another sketch's curve or point, or an origin plane (sketch_tools.rs Mode::ModelRef).
  "sketch.project": { kind: "reference" },
  "sketch.include_3d": { kind: "reference" },
};

/** The open sketch's selected curves and points, as Mirror takes them. */
function selectedEntities(): string[] {
  return useStore.getState().selection.flatMap((q) => ((q.kind === "skcurve" || q.kind === "skpoint") && "id" in q && q.id !== "origin" ? [q.id as string] : []));
}

/** The values a corner tool asks for once its corner is picked, and what each starts at. */
export function cornerBoxes(cmd: string): DimBox[] {
  const b = (label: DimBox["label"], kind: DimBox["kind"], text: string): DimBox => ({ label, kind, text, locked: false });
  switch (cmd) {
    case "sketch.fillet": return [b("Radius", "param", "2")];
    case "sketch.chamfer.equal_distance": return [b("Distance", "param", "2")];
    case "sketch.chamfer.two_distance": return [b("Distance", "param", "2"), b("Distance 2", "param", "2")];
    case "sketch.chamfer.distance_angle": return [b("Distance", "param", "2"), b("Angle", "angle", "45")];
    default: return [];
  }
}

/** The status-bar hint while a tool is active (tools.rs hint). */
export function hint(id: string): string {
  switch (id) {
    case "sketch.line": return "Line: click points; right-click or Esc to finish";
    case "sketch.rectangle.two_point": return "Rectangle: click two opposite corners";
    case "sketch.rectangle.center": return "Center rectangle: click the centre, then a corner";
    case "sketch.rectangle.three_point": return "3-point rectangle: click the ends of one side, then the opposite side";
    case "sketch.circle.two_point": return "2-point circle: click the ends of a diameter";
    case "sketch.circle.three_point": return "3-point circle: click three points on the circle";
    case "sketch.polygon.inscribed": return "Inscribed polygon: click the centre, then a corner; type the sides in the Sides box";
    case "sketch.polygon.circumscribed": return "Circumscribed polygon: click the centre, then the middle of a side; type the sides in the Sides box";
    case "sketch.polygon.edge": return "Edge polygon: click the ends of one side; type the sides in the Sides box";
    case "sketch.slot.center_to_center": return "Slot: click both arc centres, then the width";
    case "sketch.slot.overall": return "Overall slot: click both ends, then the width";
    case "sketch.slot.center_point": return "Slot: click the centre, an arc centre, then the width";
    case "sketch.line.midpoint": return "Midpoint line: click the middle, then an end";
    case "sketch.arc.tangent": return "Tangent arc: click the end of a line or arc, then the arc's end";
    case "sketch.circle.center": return "Circle: click the centre, then a point on the circle";
    case "sketch.arc.three_point": return "Arc: click start, end, then a point on the arc";
    case "sketch.arc.center_point": return "Arc: click centre and start, go round either way and click the end, or type a signed sweep";
    case "sketch.point": return "Point: click where it goes";
    case "sketch.project": return "Project: click edges, faces, vertices, other sketches' curves, axes or planes";
    case "sketch.include_3d": return "Include 3D Geometry: click edges or vertices";
    case "sketch.spline.fit_point": return "Spline: click fit points; click the start to close smoothly, or right-click to finish; Backspace takes back a point";
    case "sketch.spline.control_point": return "Control point spline: click control points; right-click to finish";
    case "sketch.ellipse": return "Ellipse: click the centre, the end of the major axis, then a point on it";
    case "sketch.dimension": return "Dimension: pick one or two entities and type the value; click a dimension to edit it; Enter applies";
    case "sketch.constraint.horizontal_vertical": return "Horizontal/Vertical: pick a line, two points, or a point and a line; hold Shift to pick a line midpoint";
    case "sketch.constraint.coincident": return "Coincident: pick two points, or a point and a curve; hold Shift to pick a line midpoint";
    case "sketch.constraint.midpoint": return "MidPoint: pick a point and a line, or two lines to centre the second on the first";
    case "sketch.trim": return "Trim: click the piece of a curve to remove, or drag across the pieces to remove";
    case "sketch.mirror": return "Mirror: select the entities first (with no tool, a double-click picks a curve's chain), or click circles, points and closed regions to add them; then click the mirror line";
    case "sketch.fillet": return "Fillet: click the corners, or a corner's two lines or arcs, type the radius, Enter";
    case "sketch.chamfer.equal_distance":
    case "sketch.chamfer.two_distance":
    case "sketch.chamfer.distance_angle": return "Chamfer: click the corners, or a corner's two lines, type the values, Enter";
    case "sketch.rectangle.rounded": return "Rounded rectangle: click two opposite corners; type the corner radius in its box";
    case "sketch.extend": return "Extend: click a line or arc near the end to extend (Shift: click two curves to extend both to where they meet)";
    case "sketch.break": return "Break: click a curve where it crosses another to split it there, or a corner to pull its curves apart";
    case "sketch.constraint.symmetry": return "Symmetry: pick two points or two curves, then the symmetry line or point";
    case "sketch.constraint.polygon": return "Polygon: click the lines of a closed chain; right-click to apply";
    case "sketch.constraint.curvature": return "Curvature: click two curves that share an end";
    default: return id.startsWith("sketch.constraint.") ? "Constraint: pick the sketch entities" : "Click in the sketch";
  }
}

export interface Pt {
  readonly pos: P2;
  readonly ref?: string;
  /** The Line tool's inference the point snapped by (inference.ts). */
  readonly inference?: Inference;
}

/** The Dimension tool's value in progress (dim_view.rs live edit). */
export interface LiveDimension {
  readonly entities: readonly string[];
  readonly angle: boolean;
  /** A distance with sides (horizontal, vertical, point to point, point to line): a negative value flips it to the other
   *  side and zero is allowed (upstream dim_view.rs allows_zero, #17503). Absent: a size, more than zero. */
  readonly sided?: boolean;
  readonly text: string;
  /** Typed into: the value replaces the measured one. */
  readonly typed: boolean;
  /** Where the text goes (sketch coordinates); it follows the pointer until pinned by a click. */
  readonly at: P2 | null;
  readonly pinned: boolean;
  /** The dimension the dry run placed, with the sketch it placed it in: drawn live, its text at `at` (dim_view.rs show). */
  readonly draft: DimensionDraft | null;
  /** The picked circles or arcs clicked on their far side, measured to their far edge (`sketch.dimension`'s `far`,
   *  upstream #26202); absent when none was. */
  readonly far?: readonly string[];
  /** For a point and a circle or arc, the axis the text chose, sent as `orientation` so `far` names the edge clicked
   *  along it (dim_view.rs DimensionDraft.measures, 3680647ea1). */
  readonly orientation?: "aligned" | "horizontal" | "vertical";
}

/** A dry run's dimension and the sketch it is in (a midpoint pick may have added a point). */
export interface DimensionDraft {
  readonly sketch: SketchView;
  readonly constraint: SketchConstraint;
}

export interface ToolState {
  readonly pts: readonly Pt[];
  /** The snapped cursor, sketch coordinates; null when off the plane. */
  readonly hover: Snapped | null;
  readonly cursorPx: { readonly x: number; readonly y: number } | null;
  /** The sketch entity under the cursor (pick, Horizontal/Vertical and Dimension tools). */
  readonly hoverHit: SketchHit | null;
  readonly picks: readonly string[];
  readonly boxes: readonly DimBox[];
  /** Locked boxes of earlier stages of this shape (a centre arc's radius). */
  readonly history: readonly DimBox[];
  readonly stage: number;
  /** The value box that has the keyboard. */
  readonly focus: number | null;
  /** Where the press that started the shape was (press-drag-release, viewport.rs:2537-2548). */
  readonly pressAt: { readonly x: number; readonly y: number } | null;
  readonly dim: LiveDimension | null;
  /** The line midpoint under the cursor, offered as a point: Horizontal/Vertical with Shift (tools.rs midpoint_at), and
   *  the Dimension tool's midpoint snap (upstream #4872). */
  readonly hoverMid: { readonly line: string; readonly at: P2 } | null;
  /** The Dimension tool's first pick was a line's midpoint snap ("mid:<line>"): one pick measures the line, and a second
   *  measures from its midpoint (tools.rs point_picks). */
  readonly midSnap: string | null;
  /** A Trim drag's path so far (sketch coordinates), and the pieces letting go would remove (sketch_tools.rs
   *  trim_drag_*, TRIM_REMOVED). */
  readonly trimPath: readonly P2[] | null;
  readonly trimRemoved: readonly (readonly P2[])[];
  /** Where each segment of a Line chain started, oldest first: where the chain goes back to when Undo takes that segment
   *  away (sketch_line_arc.rs LineChain.back, upstream #10016). */
  readonly back: readonly Pt[];
  /** How far (radians, signed) the cursor has gone round a centre-point arc's centre since its start was placed: its
   *  sign is the way the arc runs (tools.rs arc_turn, upstream a95f30f18 #6645). */
  readonly arcTurn: number;
}

const initial: ToolState = { pts: [], hover: null, cursorPx: null, hoverHit: null, picks: [], boxes: [], history: [], stage: -1, focus: null, pressAt: null, dim: null, hoverMid: null, midSnap: null, trimPath: null, trimRemoved: [], back: [], arcTurn: 0 };
export const useTool = create<ToolState>()(() => initial);

/** Bumped whenever what the tool has pending is dropped (a new tool, Esc, undo, another command): a continuation of
 *  an earlier await (a drawn line's chain, a dimension's dry run) sees it changed and leaves the tool alone. */
let session = 0;

export interface Mods {
  readonly ctrl: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
}

export function activeSketch(): SketchView | null {
  const s = useStore.getState();
  const id = s.snapshot?.state.activeSketch;
  return s.snapshot?.sketches.find((k) => k.stepId === id) ?? null;
}

function toolKind(): ToolKind | null {
  const cmd = useStore.getState().tool;
  return cmd ? (TOOLS[cmd] ?? null) : null;
}

/** Screen position of a sketch point of the open sketch. */
export function projector(sk: SketchView): Projector {
  return (p) => project(toWorld(sk.frame, p).toArray() as [number, number, number]);
}

export function toSketch(sk: SketchView, x: number, y: number): P2 | null {
  const f = sk.frame;
  const w = onPlane(x, y, f.origin, f.normal);
  if (!w) return null;
  const d = [w[0] - f.origin[0], w[1] - f.origin[1], w[2] - f.origin[2]];
  return [d[0]! * f.xDir[0] + d[1]! * f.xDir[1] + d[2]! * f.xDir[2], d[0]! * f.yDir[0] + d[1]! * f.yDir[1] + d[2]! * f.yDir[2]];
}

export function snapCurves(sk: SketchView): SnapCurve[] {
  const m = asModel(sk);
  return sk.curves.flatMap((c): SnapCurve[] => {
    const construction = c.construction;
    if (c.type === "line") {
      const a = pointAt(sk, c.start), b = pointAt(sk, c.end);
      return a && b ? [{ id: c.id, type: "line", a, b, construction }] : [];
    }
    // A spline's points snap as points; its curve takes no point (model.ts splineRefusal), so no "On" snap.
    if (c.type === "spline") return [];
    // An ellipse snaps "On" its polyline; the command projects the click onto the exact curve.
    if (c.type === "ellipse") return [{ id: c.id, type: "ellipse", poly: ellipseCurve(m, c) }];
    const center = pointAt(sk, c.center);
    if (!center) return [];
    if (c.type === "circle") return [{ id: c.id, type: "circle", center, r: c.r, construction }];
    const s = pointAt(sk, c.start);
    if (!s) return [];
    const [a0, a1] = arcAngles(m, c);
    return [{ id: c.id, type: "arc", center, r: Math.hypot(s[0] - center[0], s[1] - center[1]), a0, a1, construction }];
  });
}

/** With Projected Geometries off (the sketch palette), the open sketch's linked curves and points are neither picked nor
 *  snapped to, as upstream's SnapPoints.takes drops them (dialogs.rs, "whose curves aren't picked either"). */
export function hidesLinked(sk: SketchView): boolean {
  return useStore.getState().hiddenProjected.has(sk.stepId);
}

/** The snapped sketch point under (x, y) (viewport.rs sketch_point_at). */
export function sketchPointAt(sk: SketchView, x: number, y: number, mods: Mods, prev: P2 | null): Snapped | null {
  const raw = toSketch(sk, x, y);
  if (!raw) return null;
  const hide = hidesLinked(sk);
  const linked = new Set(hide ? sk.curves.filter((c) => c.link !== undefined).map((c) => c.id) : []);
  return snapPoint({
    cursor: raw,
    px: pixelSize(camera.get()),
    points: hide ? sk.points.filter((p) => p.link === undefined) : sk.points,
    curves: snapCurves(sk).filter((c) => !linked.has(c.id)),
    prev,
    minor: gridStep(halfHeight(camera.get())).minor,
    snapOn: useStore.getState().snap,
    suppress: snapSuppressed(mods),
    // Shift prefers a line's midpoint, except where it holds a rectangle to a square (squaresRectangle).
    midpointsOnly: mods.shift && !squaresRectangle(useStore.getState().tool),
    lineTool: useStore.getState().tool === "sketch.line",
  });
}

export function startTool(cmd: string): void {
  dropTypedPreview();
  session++;
  dropTrimDryRun();
  // What was lit under the pointer was the last tool's, or no tool's, to pick.
  useStore.getState().setHover(null);
  useReference.setState({ hover: null });
  useStore.getState().setTool(cmd);
  useTool.setState({ ...initial, cursorPx: useTool.getState().cursorPx });
  useStore.getState().say(hint(cmd));
}

export function endTool(): void {
  dropTypedPreview();
  session++;
  // Where the Dimension tool's picks were clicked goes with them, so a later dimension of the same curves does not take
  // its side from here (upstream c48b7e39b7).
  pickedAt.clear();
  dropTrimDryRun();
  useStore.getState().setHover(null);
  useReference.setState({ hover: null });
  useStore.getState().setTool(null);
  useTool.setState(initial);
}

onDesignLeft(endTool);

/** Drops what the tool has pending and keeps the tool: undo, redo and other commands may remove what a chained line
 *  starts from or a pick names. */
export function resetToolPending(): void {
  dropTypedPreview();
  session++;
  pickedAt.clear();
  dropTrimDryRun();
  useTool.setState({ pts: [], picks: [], dim: null, boxes: [], history: [], stage: -1, focus: null, pressAt: null, hoverHit: null, hoverMid: null, midSnap: null, trimPath: null, trimRemoved: [], back: [] });
}

/** Whether Undo or Redo keeps the Line tool's chain (it has drawn a segment): the chain then rejoins what is left. */
export function keepsLineChain(): boolean {
  return useStore.getState().tool === "sketch.line" && useTool.getState().back.length > 0;
}

/** Whether a point argument still names something in the sketch: a point, a curve's end or centre, or a snap onto a
 *  curve ("mid:<line>", "on:<curve>:x,y") while its curve is there (upstream 6b1eb5796, #11181), or onto two curves'
 *  crossing ("x:<a>+<b>:x,y") while both are. */
function refExists(sk: SketchView, ref: string): boolean {
  if (ref.startsWith("mid:")) return sk.curves.some((c) => c.id === ref.slice(4));
  if (ref.startsWith("on:")) return sk.curves.some((c) => c.id === ref.slice(3, ref.indexOf(":", 3)));
  if (ref.startsWith("x:")) return ref.slice(2, ref.lastIndexOf(":")).split("+").every((id) => sk.curves.some((c) => c.id === id));
  return resolvePoint(asModel(sk), ref) !== null;
}

/**
 * After Undo or Redo, a Line chain whose point went with the segment undone goes back to the end of the last segment
 * still there, or to where the chain began, and ends when that point has gone too (sketch_line_arc.rs rejoin, upstream
 * #10016): clicking on from a point that no longer exists would only be refused.
 */
export function rejoinLineChain(): void {
  const sk = activeSketch();
  const st = useTool.getState();
  const current = st.pts.at(-1);
  if (!sk || useStore.getState().tool !== "sketch.line" || !current?.ref || refExists(sk, current.ref)) return;
  const back = [...st.back];
  let to: Pt | null = null;
  while (back.length) {
    const b = back.pop()!;
    if (!b.ref) {
      to = b;
      break;
    }
    if (refExists(sk, b.ref)) {
      const id = resolvePoint(asModel(sk), b.ref);
      to = { pos: (id && pointAt(sk, id)) || b.pos, ref: b.ref };
      break;
    }
  }
  session++;
  useTool.setState({ pts: to ? [to] : [], back, boxes: [], history: [], stage: -1, focus: null });
  useTool.setState(sync("sketch.line", useTool.getState()));
}

/** Shift in the Horizontal/Vertical tool offers a line's midpoint as a point (tools.rs midpoint_at, upstream #2087): the
 *  line under (x, y), when its midpoint is within `radius` px of it (the hover takes any distance, a click 12 px). */
export function midpointAt(sk: SketchView, x: number, y: number, radius: number): { line: string; at: P2 } | null {
  const hit = pickSketch(sk, projector(sk), x, y, { points: false, skipLinked: hidesLinked(sk) });
  const c = hit ? sk.curves.find((k) => k.id === hit.id) : undefined;
  if (c?.type !== "line") return null;
  const a = pointAt(sk, c.start), b = pointAt(sk, c.end);
  if (!a || !b) return null;
  const at: P2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const s = projector(sk)(at);
  return s && Math.hypot(s.x - x, s.y - y) <= radius ? { line: c.id, at } : null;
}

/**
 * The Dimension tool's midpoint pick at (x, y) (tools.rs on_click Kind::Dimension, upstream #4872): the line whose midpoint
 * the click snaps to, also through a point a driving midpoint constraint already holds there (an earlier dimension's), so
 * an overlapping curve that would win the ordinary hit cannot take it. None after a circle or an arc picked first, where a
 * line still measures the gap to it.
 */
export function dimensionMidpoint(sk: SketchView, x: number, y: number, first: string | undefined): { line: string; at: P2 } | null {
  const snap = sketchPointAt(sk, x, y, { ctrl: false, alt: false, shift: false }, null);
  if (!snap) return null;
  let line = snap.ref?.startsWith("mid:") ? snap.ref.slice(4) : undefined;
  if (!line && snap.pointId) {
    const held = sk.constraints.find((c) => !c.driven && c.kind.kind === "midpoint" && c.kind.point === snap.pointId);
    line = held ? (held.kind as { curve: string }).curve : undefined;
  }
  if (sk.curves.find((c) => c.id === line)?.type !== "line") return null;
  const f = first && !first.startsWith("mid:") ? sk.curves.find((c) => c.id === first) : undefined;
  if (f && f.type !== "line") return null;
  const l = sk.curves.find((c) => c.id === line) as { start: string; end: string };
  const a = pointAt(sk, l.start), b = pointAt(sk, l.end);
  return a && b ? { line: line!, at: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] } : null;
}

/** The dimension of the open sketch whose text is under (x, y) (dim_view.rs hit_text). */
function dimensionTextAt(sk: SketchView, x: number, y: number): string | null {
  const d = layoutDimensions(sk, projector(sk), pixelSize(camera.get())).find((v) => Math.abs(x - v.at.x) <= v.half.w && Math.abs(y - v.at.y) <= v.half.h);
  return d?.id ?? null;
}

/** The Dimension tool's picks with `target` added (tools.rs dimension_picks): one line measures its length; a second
 *  entity turns a first midpoint snap into the midpoint it names and is itself its midpoint snap when it has one. */
function dimensionPicks(st: ToolState, target: { id: string; mid: boolean }, snap: string | null): string[] {
  const picks = [...st.picks];
  if (target.mid && picks.length === 1 && st.midSnap) picks[0] = st.midSnap;
  picks.push(picks.length === 1 ? (snap ?? target.id) : target.id);
  return picks;
}

/** The tools whose Shift-click takes a line's midpoint as a point (tools.rs midpoint_at): Horizontal/Vertical (upstream
 *  #2087) and, in NuoCAD, Coincident, whose command takes `{midpoint}` as either operand. */
function takesShiftMidpoint(cmd: string | null): boolean {
  return cmd === "sketch.constraint.horizontal_vertical" || cmd === "sketch.constraint.coincident";
}

/** Shift held, as the last pointer move or key saw it (a rectangle held to a square reads it when it is placed). */
let shiftDown = false;

/** Whether Shift holds the rectangle tool `cmd` draws to a square (tool_modifiers.rs SquareRectangle, upstream 502f725f9,
 *  #18114): a 2-Point or Center Rectangle with Preferences › Sketch › "Shift makes a rectangle a square while drawing
 *  it" on (off by default: Shift then prefers a line midpoint there, as it always has). */
export function squaresRectangle(cmd: string | null): boolean {
  return (cmd === "sketch.rectangle.two_point" || cmd === "sketch.rectangle.center") && prefs().sketch_square_rectangles;
}

/** The rectangle's second point held to a square while Shift is down (tools.rs squared): the side is the larger of the
 *  two distances from the first point, in the direction the cursor went; a snap on the corner no longer applies once it
 *  has moved. */
export function squared(cmd: string, pts: readonly Pt[], p: Snapped | null): Snapped | null {
  const first = pts.length === 1 ? pts[0] : undefined;
  if (!p || !first || !shiftDown || !squaresRectangle(cmd)) return p;
  const d = [p.pos[0] - first.pos[0], p.pos[1] - first.pos[1]] as const;
  const side = Math.max(Math.abs(d[0]), Math.abs(d[1]));
  const corner: P2 = [first.pos[0] + (d[0] < 0 ? -side : side), first.pos[1] + (d[1] < 0 ? -side : side)];
  return corner[0] === p.pos[0] && corner[1] === p.pos[1] ? p : { pos: corner, label: null };
}

/** Shift pressed or released: Horizontal/Vertical and Coincident offer or withdraw a line's midpoint at once, and a
 *  rectangle becomes a square or stops being one, as upstream reads the modifiers every frame, not only when the pointer
 *  moves. */
export function shiftChanged(down: boolean): void {
  const st = useTool.getState();
  shiftDown = down;
  const tool = useStore.getState().tool;
  if (!(takesShiftMidpoint(tool) || squaresRectangle(tool)) || !st.cursorPx) return;
  toolMove(st.cursorPx.x, st.cursorPx.y, { ctrl: false, alt: false, shift: down });
}

/** A Horizontal/Vertical pick as the command takes it: a point id, or a midpoint pick ("mid:<line>") as {midpoint}. */
function alignArg(pick: string): string | { midpoint: string } {
  return pick.startsWith("mid:") ? { midpoint: pick.slice(4) } : pick;
}

/** Constraints of two curves: their commands take no point, so a click on a curve's end picks the curve (tools.rs
 *  curve_operands, upstream #12092). Tangent takes a curve's end point too (that end then lies on the other curve,
 *  upstream #13356), so it picks points first; Polygon takes lines only. */
const CURVE_OPERANDS: ReadonlySet<string> = new Set(["sketch.constraint.curvature", "sketch.constraint.collinear", "sketch.constraint.equal", "sketch.constraint.parallel", "sketch.constraint.perpendicular", "sketch.constraint.polygon"]);

/** Whether a constraint tool takes a body's corner: not the constraints of two curves, nor Tangent, whose points are the
 *  ends of the sketch's own curves (tools.rs seed_constraint_preselection takes_external_points). */
function takesCorners(cmd: string): boolean {
  return !CURVE_OPERANDS.has(cmd) && cmd !== "sketch.constraint.tangent";
}

/** What the tool picks: the two-curve constraints and the MODIFY tools take curves, so their hover and their click both
 *  skip points. */
function pickOptions(cmd: string): { points: boolean } {
  // Mirror takes points too: a click on one adds it to what is mirrored (#11700).
  return { points: !CURVE_OPERANDS.has(cmd) && (TOOLS[cmd]?.kind !== "at" || cmd === "sketch.mirror") };
}

/** The boxes of the shape's current stage (sketch_dims.rs sync): new boxes when a point was placed. */
function sync(cmd: string, st: ToolState): Partial<ToolState> {
  if (st.stage === st.pts.length) return {};
  let history = st.history;
  if (st.stage === 1 && st.pts.length === 2 && (cmd === "sketch.arc.center_point" || cmd === "sketch.ellipse" || cmd.startsWith("sketch.slot."))) history = [...history, ...st.boxes.filter((b) => b.locked)];
  else if (st.pts.length <= st.stage || cmd === "sketch.line") history = [];
  const boxes = boxesFor(cmd, st.pts.length);
  return { boxes, history, stage: st.pts.length, focus: boxes.length ? 0 : null };
}

/** The point the preview and the boxes show for the hover. */
export function shownPoint(cmd: string, st: Pick<ToolState, "hover" | "pts" | "history" | "boxes">): P2 | null {
  if (!st.hover) return null;
  const pts = st.pts.map((p) => p.pos);
  const all = [...st.history, ...st.boxes];
  return cmd === "sketch.line" ? placed(cmd, pts, all, st.hover).pos : effective(cmd, pts, all, st.hover.pos);
}

/** The midpoint the overlay offers (a ring and its label, ToolOverlay): the one under the cursor, unless it is picked
 *  already (then it shows as picked only, its 6 px ring). */
export function offeredMidpoint(st: Pick<ToolState, "hoverMid" | "picks" | "midSnap">): ToolState["hoverMid"] {
  return st.hoverMid && ![...st.picks, st.midSnap].includes(`mid:${st.hoverMid.line}`) ? st.hoverMid : null;
}

export function toolMove(x: number, y: number, mods: Mods): void {
  const sk = activeSketch();
  const cmd = useStore.getState().tool;
  const kind = toolKind();
  if (!sk || !cmd || !kind) return;
  const st = useTool.getState();
  if (kind.kind === "reference") return referenceMove(x, y, cmd);
  if (kind.kind !== "draw") {
    const hit = pickSketch(sk, projector(sk), x, y, { ...pickOptions(cmd), skipLinked: hidesLinked(sk) });
    // The same entity keeps its object, so what draws the hover does not redraw on every move.
    const same = hit && st.hoverHit && hit.kind === st.hoverHit.kind && hit.id === st.hoverHit.id;
    // With nothing of the sketch there, a constraint tool lights the body's edge or corner a click would take.
    if (takesModelPicks(cmd) && kind.kind === "pick") {
      const model = hit ? null : modelPickAt(x, y, cmd, takesCorners(cmd));
      const found = model && !("refused" in model) ? model : null;
      useStore.getState().setHover(found?.sel ?? null);
      useReference.setState({ hover: found?.hover ?? null });
    }
    const offered = takesShiftMidpoint(cmd) && mods.shift ? midpointAt(sk, x, y, Infinity) : kind.kind === "dimension" && !st.dim?.typed && st.picks.length < 2 ? dimensionMidpoint(sk, x, y, st.picks[0]) : null;
    // Every tool tracks the snapped point under the pointer, for its ring, snap label and coordinates (tools.rs on_hover):
    // with Shift, Horizontal/Vertical's or Coincident's offered midpoint.
    const hover: Snapped | null = takesShiftMidpoint(cmd) && offered ? { pos: offered.at, label: "Midpoint" } : sketchPointAt(sk, x, y, mods, null);
    const patch: { -readonly [K in keyof ToolState]?: ToolState[K] } = { hoverHit: same ? st.hoverHit : hit, cursorPx: { x, y }, hoverMid: offered, hover };
    if (st.dim && !st.dim.pinned) {
      const at = toSketch(sk, x, y);
      if (at) {
        patch.dim = { ...st.dim, at };
        if (orientation(sk, st.dim.entities, st.dim.at) !== orientation(sk, st.dim.entities, at)) void rederive(at);
      }
    }
    useTool.setState(patch);
    return;
  }
  const prev = st.pts.at(-1)?.pos ?? null;
  shiftDown = mods.shift;
  const hover = squared(cmd, st.pts, sketchPointAt(sk, x, y, mods, prev));
  // A centre-point arc follows the way the cursor goes round its centre (tools.rs on_hover, follow_arc_turn, #6645),
  // unless Preferences › Sketch › "Center-point arc follows the cursor" is off: then it runs counter-clockwise.
  const [c, a] = st.pts;
  const arcTurn = cmd === "sketch.arc.center_point" && prefs().center_arc_follows_cursor && st.pts.length === 2 && c && a && hover ? followArcTurn(c.pos, a.pos, hover.pos, st.arcTurn) : 0;
  const next: ToolState = { ...st, hover, cursorPx: { x, y }, arcTurn, ...sync(cmd, st) };
  // Boxes not typed into follow the cursor (sketch_dims.rs boxes).
  const e = shownPoint(cmd, next);
  let boxes = next.boxes;
  if (e) {
    const values = live(cmd, next.pts.map((p) => p.pos), e, pixelSize(camera.get()), arcTurn);
    boxes = boxes.map((b, i) => (b.locked || !values[i] ? b : { ...b, text: formatBox(b, values[i]!.value) }));
  }
  useTool.setState({ ...next, boxes });
}

/** A press on the tool's own value box that lands on a sketch point goes to the tool as a click there, where the box
 *  would take it to edit its value (viewport.rs over_tool_boxes, upstream e77c55549 #10600); elsewhere on the box it
 *  edits the box. Returns whether the tool took it. */
export async function clickThroughBox(x: number, y: number, mods: Mods = { ctrl: false, alt: false, shift: false }): Promise<boolean> {
  const sk = activeSketch();
  const kind = toolKind();
  if (!sk || kind?.kind !== "draw") return false;
  const prev = useTool.getState().pts.at(-1)?.pos ?? null;
  if (!sketchPointAt(sk, x, y, mods, prev)?.pointId) return false;
  toolMove(x, y, mods);
  await toolClick(x, y, false, mods);
  return true;
}

export function toolPress(x: number, y: number): void {
  useTool.setState({ pressAt: { x, y } });
}

/** Screen distance the pointer moves before a Trim drag's path takes another point (sketch_tools.rs TRIM_STEP_PX). */
const TRIM_STEP_PX = 4;
/** Where the Trim drag's path took its last point, on screen. */
let trimLast: { x: number; y: number } | null = null;

/** The Trim drag's dry run: a copy of the sketch on screen, trimmed along the path so far. Each move continues it with
 *  the new end of the path only (upstream reruns the whole path on every move, which lags on a large sketch). `failed`:
 *  the copy threw part way, so the preview stops where it got to and the release leaves the path to sketch.trim.path. */
let dryRun: { readonly sketch: SketchView; readonly start: P2; readonly model: SketchModel; readonly run: TrimPathRun; failed: boolean } | null = null;

/** Forgets the Trim drag's last point and dry run (with the copy of the sketch it holds). */
function dropTrimDryRun(): void {
  trimLast = null;
  dryRun = null;
}

/** The pieces a Trim along `path` removes from the sketch on screen (upstream's dry run): a new sketch on screen or a new
 *  path starts the dry run again on a copy. A dry run that threw keeps the pieces it found and goes no further: rerunning
 *  the whole path on every move would throw again, and lag. */
function trimmedAlong(sk: SketchView, path: readonly P2[]): P2[][] {
  if (!dryRun || dryRun.sketch !== sk || dryRun.start !== path[0]) {
    dryRun = { sketch: sk, start: path[0]!, model: { ...asModel(sk), points: [...sk.points] as SketchModel["points"], curves: [...sk.curves], ...(sk.offsets ? { offsets: structuredClone(sk.offsets) as NonNullable<SketchModel["offsets"]> } : {}) }, run: trimPathRun(), failed: false };
  }
  if (!dryRun.failed) {
    try {
      trimAlong(dryRun.model, path, dryRun.run);
    } catch {
      dryRun.failed = true;
    }
  }
  return dryRun.run.trimmed.map((t) => t.removed);
}

/** With Trim, a press that moves draws a path from the press to (x, y), and the pieces it crosses light up; letting go
 *  trims them all in one step (sketch_tools.rs trim_drag_start, trim_drag_to). */
export function trimDragTo(x: number, y: number): void {
  const sk = activeSketch();
  if (!sk || useStore.getState().tool !== "sketch.trim") return;
  const st = useTool.getState();
  let path = st.trimPath;
  if (!path) {
    const a = st.pressAt && toSketch(sk, st.pressAt.x, st.pressAt.y);
    if (!a) return;
    path = [a];
    trimLast = st.pressAt;
  }
  const patch: Partial<ToolState> = { trimPath: path, hoverHit: null, cursorPx: { x, y } };
  const q = toSketch(sk, x, y);
  if (q && path.length < MAX_PATH_POINTS && (!trimLast || Math.hypot(x - trimLast.x, y - trimLast.y) >= TRIM_STEP_PX)) {
    path = [...path, q];
    trimLast = { x, y };
    Object.assign(patch, { trimPath: path, trimRemoved: trimmedAlong(sk, path) });
    if (path.length === MAX_PATH_POINTS) useStore.getState().say(`Trim: the path holds at most ${MAX_PATH_POINTS} points; let go to trim what it has crossed`, true);
  }
  useTool.setState(patch);
}

/** The Trim drag's path with the release point (x, y) as its last, when the pointer moved since the path took its last
 *  point and the path has room: a flick across a curve under TRIM_STEP_PX before the release still crosses it (NuoCAD's:
 *  upstream's path ends at its last step). */
function trimPathTo(sk: SketchView, path: readonly P2[], x: number, y: number): readonly P2[] {
  const q = toSketch(sk, x, y);
  const moved = !trimLast || trimLast.x !== x || trimLast.y !== y;
  return q && moved && path.length < MAX_PATH_POINTS ? [...path, q] : path;
}

/** The browser took the pointer away during a press (viewport onPointerCancel): a Trim drag's path is dropped and nothing
 *  is trimmed, so a later click does not commit it. */
export function trimDragCancel(): void {
  dropTrimDryRun();
  useTool.setState({ trimPath: null, trimRemoved: [], pressAt: null });
}

/** The Break tool's point for a click on curve `id`: an end of it within the point pick radius that another curve meets
 *  there, which Break separates (upstream #7410 snaps the click to it), else where the click landed. */
function breakAt(sk: SketchView, id: string, x: number, y: number, at: P2): P2 {
  const c = sk.curves.find((k) => k.id === id);
  const ends = c && curveEnds(c);
  if (!ends) return at;
  const m = asModel(sk), scr = projector(sk);
  let best: { pos: P2; d: number } | null = null;
  for (const e of ends) {
    const pos = sk.points.find((p) => p.id === e)?.pos;
    const s = pos && scr(pos);
    const d = s ? Math.hypot(s.x - x, s.y - y) : Infinity;
    if (pos && d <= POINT_PICK_PX + ACTIVE_PICK_BONUS_PX && (!best || d < best.d) && sharedEndAt(m, id, pos) !== null) best = { pos, d };
  }
  return best?.pos ?? at;
}

/** Two-point tools also take press, drag and release; a release within 24 px of its press is the click itself. Other
 *  tools take a press that became a drag as a click at the release (viewport.rs:408, 2537-2548). */
export async function toolClick(x: number, y: number, released: boolean, mods: Partial<Mods> = {}): Promise<void> {
  const st = useTool.getState();
  const press = st.pressAt;
  useTool.setState({ pressAt: null });
  const cmd = useStore.getState().tool;
  if (mods.shift !== undefined) shiftDown = mods.shift;
  if (st.trimPath) {
    // A Trim drag is let go: every piece its path, run on to the release, crossed is trimmed in one step. A path that
    // crossed nothing was a click that moved on the way (#2448): the release clicks (viewport.rs trim_drag_end). A dry
    // run that threw cannot tell: the path goes to sketch.trim.path, which refuses one that crosses nothing.
    const sk = cmd === "sketch.trim" && !useStore.getState().busy ? activeSketch() : null;
    const path = sk ? trimPathTo(sk, st.trimPath, x, y) : st.trimPath;
    const removed = sk && path !== st.trimPath ? trimmedAlong(sk, path) : st.trimRemoved;
    const crossed = removed.length > 0 || dryRun?.failed === true;
    dropTrimDryRun();
    useTool.setState({ trimPath: null, trimRemoved: [] });
    if (!sk) return;
    if (crossed && path.length >= 2) {
      await edit({ op: "sketch.edit", command: "sketch.trim.path", params: { points: path.map((q) => [q[0], q[1]] as [number, number]) } }, "trim along a path");
      return;
    }
    released = false;
  }
  const kind = toolKind();
  const sk = activeSketch();
  // While an edit is in flight the sketch on screen is the one before it: a click would build on stale geometry.
  if (!cmd || !kind || !sk || useStore.getState().busy) return;
  if (kind.kind === "reference") return released ? undefined : referenceClick(x, y, cmd);
  const twoPoint = kind.kind === "draw" && kind.n === 2;
  if (released && (!twoPoint || !press || Math.hypot(x - press.x, y - press.y) < 24)) return;
  if (kind.kind === "draw") {
    if (!st.hover) return;
    // A tangent arc starts only at the end of a drawn line or arc (upstream #10653): another first click is refused.
    if (cmd === "sketch.arc.tangent" && !st.pts.length && !tangentArcStartsAt(asModel(sk), st.hover.pointId ?? st.hover.ref)) return useStore.getState().say("Tangent arc: click the end of a line or arc", true);
    if (isSplineTool(cmd) && splineClosing(sk, cmd, st, x, y)) return void finishSpline(true);
    const p = placed(cmd, st.pts.map((q) => q.pos), [...st.history, ...st.boxes], st.hover);
    // A repeated first point supplies no extent: keep waiting rather than try a degenerate shape (tools.rs:198).
    const first = st.pts[0];
    if (kind.n !== 1 && st.pts.length === 1 && first && first.pos[0] === p.pos[0] && first.pos[1] === p.pos[1] && !st.boxes.some((b) => b.locked)) return;
    // A spline's consecutive points must differ (checkSpline): a repeated click (a double-click to finish) adds none.
    const last = st.pts.at(-1);
    if (isSplineTool(cmd) && last && last.pos[0] === p.pos[0] && last.pos[1] === p.pos[1]) return;
    return place(p);
  }
  const hit = pickSketch(sk, projector(sk), x, y, { ...pickOptions(cmd), skipLinked: hidesLinked(sk) });
  if (kind.kind === "corner") {
    // A corner point: the values to apply appear beside the first, and Enter (enterBoxes) applies them. More corners
    // clicked are cut alike in the same step, and a corner clicked again is let go (upstream 8be56316f, #8998).
    if (hit?.kind === "point") {
      const held = st.pts.filter((q) => q.ref); // a curve pair's point carries no ref
      const pts = held.some((q) => q.ref === hit.id) ? held.filter((q) => q.ref !== hit.id) : [...held, { pos: sk.points.find((q) => q.id === hit.id)!.pos, ref: hit.id }];
      const picks = pts.map((q) => q.ref!);
      if (!pts.length) return void useTool.setState({ pts, picks, boxes: [], focus: null });
      useTool.setState({ pts, picks, boxes: held.length ? st.boxes : cornerBoxes(cmd), focus: held.length ? (st.focus ?? 0) : 0 });
      return;
    }
    // Or its two curves (sketch_corner_ui_tests.rs, #1824): two lines that share no end, which the command brings to
    // where they meet, or a corner whose point ends a third line. The values appear beside the second click.
    const landed = toSketch(sk, x, y);
    if (hit?.kind !== "curve" || !landed) return;
    const first = st.picks[0];
    if (first === undefined || st.boxes.length) {
      useTool.setState({ picks: [hit.id], pts: [], boxes: [], focus: null });
      return useStore.getState().say(`${label(cmd)}: click the second curve, or a corner point`);
    }
    if (first === hit.id) return useStore.getState().say(`${label(cmd)}: click a different curve`, true);
    useTool.setState({ picks: [first, hit.id], pts: [{ pos: landed }], boxes: cornerBoxes(cmd), focus: 0 });
    return;
  }
  if (kind.kind === "at") {
    const landed = toSketch(sk, x, y);
    // Mirror: a circle, an arc or a point clicked after the tool opened joins what is mirrored, or leaves it (upstream
    // feeac232f, #11700); only a line is a mirror line.
    if (cmd === "sketch.mirror" && hit && (hit.kind === "point" || sk.curves.find((c) => c.id === hit.id)?.type !== "line")) {
      if (hit.id === "origin") return;
      useStore.getState().select({ kind: hit.kind === "point" ? "skpoint" : "skcurve", id: hit.id }, "toggle");
      return useStore.getState().say("Mirror: click the mirror line, or more entities to mirror");
    }
    // Mirror: a click inside a closed region, off its curves, adds its outline and holes to what is mirrored, or takes
    // them out when all are in (upstream 6c764dce0, #8390).
    if (cmd === "sketch.mirror" && !hit && landed) {
      const curves = profileCurves(sk, landed, hidesLinked(sk));
      if (!curves) return;
      const s = useStore.getState();
      const has = (id: string) => s.selection.some((q) => q.kind === "skcurve" && q.id === id);
      const all = curves.every(has);
      useStore.setState({ selection: all ? s.selection.filter((q) => !(q.kind === "skcurve" && curves.includes(q.id))) : [...s.selection, ...curves.filter((id) => !has(id)).map((id) => ({ kind: "skcurve" as const, id }))] });
      return s.say("Mirror: click the mirror line, or more entities to mirror");
    }
    if (!hit || hit.kind !== "curve" || !landed) return;
    const at = cmd === "sketch.break" ? breakAt(sk, hit.id, x, y, landed) : landed;
    if (cmd === "sketch.mirror") {
      const entities = selectedEntities().filter((id) => id !== hit.id);
      if (!entities.length) return useStore.getState().say("Mirror: select the entities to mirror first", true);
      await edit({ op: "sketch.edit", command: "sketch.mirror", params: { entities, line: hit.id } }, `mirror ${entities.join(", ")} about ${hit.id}`);
      return;
    }
    if (cmd === "sketch.extend" && mods.shift) {
      // The pair chord (sketch_tools.rs EXTEND_PAIR): the first Shift-click remembers its curve and point, the second runs
      // the two-curve form with both, each growing from the end nearest the point clicked on it.
      const first = st.picks[0], firstAt = st.pts[0]?.pos;
      if (first === undefined || !firstAt) {
        useTool.setState({ picks: [hit.id], pts: [{ pos: at }] });
        return useStore.getState().say("Extend: Shift-click the second curve");
      }
      if (first === hit.id) return useStore.getState().say("Extend: Shift-click a different curve", true);
      useTool.setState({ picks: [], pts: [], hoverHit: null });
      await edit({ op: "sketch.edit", command: "sketch.extend", params: { curves: [first, hit.id], at: [[firstAt[0], firstAt[1]], [at[0], at[1]]] } }, `extend ${first} and ${hit.id} to meet`);
      return;
    }
    if (cmd === "sketch.extend") useTool.setState({ picks: [], pts: [] });
    const verb = cmd === "sketch.trim" ? "trim" : cmd === "sketch.extend" ? "extend" : "break";
    await edit({ op: "sketch.edit", command: cmd as "sketch.trim", params: { curve: hit.id, at: [at[0], at[1]] } }, `${verb} ${hit.id}`);
    useTool.setState({ hoverHit: null });
    return;
  }
  if (kind.kind === "pick") {
    // Coincident takes a line's middle, Shift-clicked as Horizontal/Vertical takes it (NuoCAD's: upstream's tool takes
    // none, and a midpoint selected without a tool goes through preselectionCall, #10311).
    const mid = cmd === "sketch.constraint.coincident" && mods.shift ? midpointAt(sk, x, y, 12) : null;
    // With nothing of the sketch there, a body's edge or corner (tools.rs Kind::Pick `model`, #6348).
    const model = mid || hit || kind.n === 0 ? null : modelPickAt(x, y, cmd, takesCorners(cmd));
    if (model && "refused" in model) return useStore.getState().say(model.refused, true);
    const id = mid ? `mid:${mid.line}` : (hit?.id ?? model?.pick);
    if (!id || st.picks.includes(id)) return;
    const picks = [...st.picks, id];
    if (kind.n === 0 || picks.length < kind.n) return void useTool.setState({ picks });
    useTool.setState({ picks: [] });
    await runPick(cmd, picks);
    return;
  }
  if (kind.kind === "hv") {
    // A point, or with Shift a line's midpoint (tools.rs on_click); picks are kept until the alignment lands.
    const mid = mods.shift ? midpointAt(sk, x, y, 12) : null;
    const point = mid ? `mid:${mid.line}` : hit?.kind === "point" ? hit.id : null;
    if (point) {
      const first = st.picks[0];
      if (!first) return void useTool.setState({ picks: [point] });
      if (first === point) return;
      const mine = session;
      const r = await edit({ op: "sketch.edit", command: "sketch.constraint.horizontal_vertical", params: { points: [alignArg(first), alignArg(point)] } }, `align ${first} and ${point}`);
      if (r && mine === session) useTool.setState({ picks: [] });
    } else if (!mods.shift && hit?.kind === "curve" && sk.curves.find((c) => c.id === hit.id)?.type === "line") {
      // A line on its own is made horizontal or vertical; a line after a point lines the point up with the line's
      // middle, in the mode the line's own axis suggests (tools.rs point_line_alignment, upstream #617).
      const first = st.picks[0];
      const params = first ? pointLineAlignment(sk, alignArg(first), hit.id) : { line: hit.id };
      const mine = session;
      const r = await edit({ op: "sketch.edit", command: "sketch.constraint.horizontal_vertical", params }, first ? `align ${first} with the middle of ${hit.id}` : `make ${hit.id} horizontal or vertical`);
      if (r && mine === session) useTool.setState({ picks: [] });
    }
    return;
  }
  // The Dimension tool (tools.rs Kind::Dimension). A midpoint snap wins over the ordinary hit; a point or a line may
  // follow a midpoint and make the dimension measure from it, a circle or an arc does not.
  // An existing dimension's editor still open: a typed value applies first (the tool's own value box would take the
  // keyboard and close it unapplied) and that ends the click, whose picks were read before the edit landed; a value
  // that does not apply keeps the editor open. One left as it opened just closes: a reference dimension stays one, as
  // switchDimensionEdit leaves it.
  const editing = useDimEdit.getState();
  if (editing.id) {
    // On another dimension's text the switch applies a typed value, then opens that one (#15792).
    const onText = st.picks.length ? null : dimensionTextAt(sk, x, y);
    if (onText) return switchDimensionEdit(onText);
    if (editing.text === editing.opened) useDimEdit.setState({ id: null });
    else return void (await applyDimensionEdit());
  }
  const at = toSketch(sk, x, y);
  const mid = st.picks.length < 2 ? dimensionMidpoint(sk, x, y, st.picks[0]) : null;
  const snap = mid ? `mid:${mid.line}` : null;
  const target = mid ? { id: mid.line, curve: true, mid: true } : hit ? { id: hit.id, curve: hit.kind === "curve", mid: hit.kind === "point" || sk.curves.find((c) => c.id === hit.id)?.type === "line" } : null;
  const fresh = target !== null && !st.picks.includes(target.id) && st.picks.length < 2;
  // Where on a circle or arc it was clicked chooses its near or far edge (tools.rs click, #26202): only a click that adds
  // it to the dimension, not one that places the text, nor one once its value is being typed. A first pick starts over.
  if (!st.picks.length) pickedAt.clear();
  if (target && fresh && !mid && hit?.kind === "curve" && at && !st.dim?.typed) pickedAt.set(target.id, at);
  if (st.dim) {
    // Before anything is typed, another entity joins the dimension (a distance, an angle between lines).
    if (target && fresh && !st.dim.typed) {
      const picks = dimensionPicks(st, target, snap);
      useTool.setState({ picks });
      await beginDimension(picks, at);
      return;
    }
    // Otherwise the click places the text; the value keeps the keyboard.
    if (at) {
      useTool.setState({ dim: { ...st.dim, at, pinned: true } });
      if (orientation(sk, st.dim.entities, st.dim.at) !== orientation(sk, st.dim.entities, at)) await rederive(at);
    }
    return;
  }
  // Before a new dimension is under way, a click on an existing one's text edits its value; the tool stays on for the
  // next dimension (tools.rs on_click, upstream #5451).
  if (!st.picks.length) {
    const text = dimensionTextAt(sk, x, y);
    if (text) return switchDimensionEdit(text);
  }
  if (!target || !fresh) return;
  const picks = dimensionPicks(st, target, snap);
  useTool.setState({ picks, ...(st.picks.length ? {} : { midSnap: snap }) });
  if (target.curve || picks.length === 2) await beginDimension(picks, at);
}

/** Whether a click at (x, y) closes the spline being drawn on its first point (sketch_tools.rs periodic_start_snap). */
export function splineClosing(sk: SketchView, cmd: string, st: Pick<ToolState, "pts">, x: number, y: number): boolean {
  const first = st.pts[0] && projector(sk)(st.pts[0].pos);
  return !!first && closesSpline(cmd, st.pts.map((p) => p.pos), Math.hypot(first.x - x, first.y - y));
}

/** Runs the spline tool with its points (closed round when `periodic`) and clears them; the tool stays. */
async function finishSpline(periodic: boolean): Promise<void> {
  const cmd = useStore.getState().tool, st = useTool.getState();
  if (!cmd || st.pts.length < 2) return;
  useTool.setState({ pts: [], boxes: [], history: [], stage: -1, focus: null });
  const mine = session;
  const r = await draw(cmd, splineParams(cmd, st.pts.map(arg), periodic) as Record<string, unknown>, [], `a ${periodic ? "closed " : ""}spline through ${st.pts.length} points`);
  // Refused: the points stay, so the drawing can go on or be taken back.
  if (!r && mine === session) useTool.setState({ pts: st.pts });
}

/** Backspace while a spline is drawn takes back its last point (tools.rs undo_spline_point); false when not drawing one. */
export function undoSplinePoint(): boolean {
  const st = useTool.getState();
  if (!isSplineTool(useStore.getState().tool) || !st.pts.length) return false;
  useTool.setState({ pts: st.pts.slice(0, -1) });
  return true;
}

/** Put down the next point of the shape; the last point runs the command (tools.rs place). */
export async function place(p: Pt): Promise<void> {
  const cmd = useStore.getState().tool;
  const kind = toolKind();
  if (!cmd || kind?.kind !== "draw") return;
  const st = useTool.getState();
  const bad = validateBoxes([...st.history, ...st.boxes]);
  if (bad) return useStore.getState().say(bad, true);
  const pts = [...st.pts, p];
  if (cmd === "sketch.line") {
    if (pts.length < 2) return void useTool.setState({ pts, ...sync(cmd, { ...st, pts }) });
    const [a, b] = [pts.at(-2)!, pts.at(-1)!];
    const angled = lockedValue(st.boxes, "Angle") !== null;
    const mine = session;
    const r = await draw(cmd, { points: [arg(a), arg(b)], infer: !angled }, st.boxes, `a line ${formatLength(Math.hypot(b.pos[0] - a.pos[0], b.pos[1] - a.pos[1]))} long`);
    const id = r?.created?.curves[0];
    if (!id || mine !== session) return;
    // Chain: the next segment starts at this one's end point; Undo can bring it back to this one's start (#10016). It
    // moves on before the inference's dry run below, so a click meanwhile starts from this end, not from `a` again.
    const end: Pt = { pos: b.pos, ref: `${id}.end` };
    useTool.setState({ pts: [end], boxes: [], history: [], stage: -1, focus: null, back: [...useTool.getState().back, { pos: a.pos, ...(a.ref ? { ref: a.ref } : {}) }] });
    useTool.setState(sync(cmd, useTool.getState()));
    // The end snapped by an inference: its constraint joins the line (inference.rs commit), not with a typed angle.
    if (b.inference && !angled && Math.hypot(b.inference.at[0] - b.pos[0], b.inference.at[1] - b.pos[1]) < 1e-9) await addInferred(b.inference, id);
    return;
  }
  if (kind.n > 0 && pts.length >= kind.n) {
    useTool.setState({ pts: [], boxes: [], history: [], stage: -1, focus: null });
    const mine = session;
    const ok = await runShape(cmd, pts, [...st.history, ...st.boxes]);
    if (!ok && mine === session) useTool.setState({ pts: pts.slice(0, -1), ...sync(cmd, { ...st, pts: pts.slice(0, -1) }) });
    return;
  }
  useTool.setState({ pts, ...sync(cmd, { ...st, pts }) });
}

/** The constraint of the inference the line `line` was drawn by, when the sketch does not already have it (upstream's
 *  `if_redundant: "refuse"`): a dry run first, and the constraint only when the sketch still solves and loses a degree
 *  of freedom by it. */
async function addInferred(i: Inference, line: string): Promise<void> {
  const call = inferenceConstraint(i, line);
  const before = activeSketch()?.report;
  if (!call || !before || before.status !== "ok") return;
  const { snapshot, designs } = useStore.getState(), revision = snapshot?.state.revision;
  const r = await useStore.getState().dryRun(call);
  // Anything that landed meanwhile (an Undo of the line, the next segment) makes the dry run's answer stale: the
  // constraint is left out rather than put on a line that may be gone.
  if (useStore.getState().snapshot?.state.revision !== revision || useStore.getState().designs !== designs) return;
  const after = r?.kind === "preview" && r.ok ? r.preview.sketches.find((k) => k.stepId === activeSketch()?.stepId)?.report : null;
  if (!after || after.status !== "ok" || after.dof >= before.dof) return;
  await edit(call, `${line} ${i.kind === "extension" ? "on the extension of" : i.kind === "center" ? "through the centre of" : `${i.kind} to`} ${i.curve} (inferred)`);
}

function arg(p: Pt): unknown {
  return p.ref ?? [p.pos[0], p.pos[1]];
}

/** Whether a snap holds the point it places where it is: a midpoint, on-curve or crossing snap (tools.rs run_shape,
 *  upstream #4691, #15387). */
function holdingSnap(ref: string | undefined): ref is string {
  return ref !== undefined && (ref.startsWith("mid:") || ref.startsWith("on:") || ref.startsWith("x:"));
}

/** A circle's or centre arc's centre (tools.rs run_shape): a midpoint, on-curve or crossing snap as itself, so the centre
 *  is held there; anything else, an existing point included, as its place. */
function centreArg(p: Pt): unknown {
  return holdingSnap(p.ref) ? p.ref : xy(p);
}

function xy(p: Pt): [number, number] {
  return [p.pos[0], p.pos[1]];
}

async function edit(call: OpCall, intent: string): Promise<OpResult | null> {
  const r = await useStore.getState().mutate(call, intent);
  return r.ok ? r.result : null;
}

/** Geometry and typed values are committed as one step (tools.rs draw): sketch.draw.dimensioned when a box is typed. */
async function draw(cmd: string, params: Record<string, unknown>, boxes: readonly DimBox[], intent: string): Promise<OpResult | null> {
  // In Construction mode the curves are drawn as construction geometry in the drawing's own step, so one Undo takes the
  // whole drawing away (sketch_palette.rs apply_mode); a command without curves (Point) takes no line type.
  if (drawingLineType() === 1 && (SKETCH_EDIT_KEYS as Record<string, readonly string[]>)[cmd]?.includes("construction")) params = { ...params, construction: true };
  const dims = dimensionsOf(boxes);
  const text = Object.entries(dims).map(([k, v]) => `${k} ${k === "angle" || k === "sweep" ? `${v}°` : `${v} mm`}`).join(", ");
  const r = !Object.keys(dims).length
    ? await edit({ op: "sketch.edit", command: cmd, params } as OpCall, intent)
    : await edit({ op: "sketch.edit", command: "sketch.draw.dimensioned", params: { command: cmd as "sketch.line", params, dimensions: dims } }, `${intent} (${text})`);
  return r;
}

async function runShape(cmd: string, p: readonly Pt[], boxes: readonly DimBox[]): Promise<boolean> {
  const d = (a: number, b: number) => Math.hypot(p[a]!.pos[0] - p[b]!.pos[0], p[a]!.pos[1] - p[b]!.pos[1]);
  let params: Record<string, unknown>;
  let intent: string;
  switch (cmd) {
    case "sketch.rectangle.two_point":
      params = { p0: xy(p[0]!), p1: xy(p[1]!) };
      intent = `a ${formatLength(Math.abs(p[1]!.pos[0] - p[0]!.pos[0]))} × ${formatLength(Math.abs(p[1]!.pos[1] - p[0]!.pos[1]))} rectangle`;
      break;
    case "sketch.rectangle.rounded": {
      const radius = lockedValue(boxes, "Radius") ?? roundedRadius(p[0]!.pos, p[1]!.pos);
      params = { p0: xy(p[0]!), p1: xy(p[1]!), radius };
      intent = `a rounded rectangle with ${formatLength(radius)} corners`;
      break;
    }
    case "sketch.rectangle.center":
      params = { center: xy(p[0]!), corner: xy(p[1]!) };
      intent = `a ${formatLength(2 * Math.abs(p[1]!.pos[0] - p[0]!.pos[0]))} × ${formatLength(2 * Math.abs(p[1]!.pos[1] - p[0]!.pos[1]))} rectangle about its centre`;
      break;
    case "sketch.ellipse":
      params = { center: xy(p[0]!), major: xy(p[1]!), minor: xy(p[2]!) };
      intent = `an ellipse ${formatLength(2 * d(0, 1))} long`;
      break;
    case "sketch.rectangle.three_point":
      params = { p0: xy(p[0]!), p1: xy(p[1]!), p2: xy(p[2]!) };
      intent = "a three-point rectangle";
      break;
    case "sketch.circle.two_point":
      params = { p0: xy(p[0]!), p1: xy(p[1]!) };
      intent = `a circle of diameter ${formatLength(d(0, 1))}`;
      break;
    case "sketch.circle.three_point":
      // Each click goes as its snap, so a click snapped to a point or curve keeps the circle on it (upstream #9858).
      params = { p0: arg(p[0]!), p1: arg(p[1]!), p2: arg(p[2]!) };
      intent = "a three-point circle";
      break;
    case "sketch.polygon.inscribed":
    case "sketch.polygon.circumscribed": {
      const sides = polygonSides(boxes);
      const angle = (Math.atan2(p[1]!.pos[1] - p[0]!.pos[1], p[1]!.pos[0] - p[0]!.pos[0]) * 180) / Math.PI;
      params = { center: xy(p[0]!), radius: d(0, 1), sides, angle };
      intent = `a ${sides}-sided polygon`;
      break;
    }
    case "sketch.polygon.edge": {
      const sides = polygonSides(boxes);
      params = { p0: xy(p[0]!), p1: xy(p[1]!), sides };
      intent = `a ${sides}-sided polygon on a ${formatLength(d(0, 1))} side`;
      break;
    }
    case "sketch.slot.center_to_center":
    case "sketch.slot.overall":
    case "sketch.slot.center_point": {
      // A typed width seeds the creator too: an overall slot places its cap centres from it (tools.rs run_shape).
      const width = lockedValue(boxes, "Width") ?? slotWidthAt(p[0]!.pos, p[1]!.pos, p[2]!.pos);
      params = cmd === "sketch.slot.center_point" ? { center: xy(p[0]!), end: xy(p[1]!), width } : { p0: xy(p[0]!), p1: xy(p[1]!), width };
      intent = `a slot ${formatLength(width)} wide`;
      break;
    }
    case "sketch.line.midpoint":
      params = { mid: arg(p[0]!), end: xy(p[1]!) };
      intent = `a line ${formatLength(2 * d(0, 1))} long about its middle`;
      break;
    case "sketch.arc.tangent":
      params = { start: p[0]!.ref!, end: p[1]!.ref && !p[1]!.ref.includes(":") ? p[1]!.ref : xy(p[1]!) };
      intent = `a tangent arc from ${p[0]!.ref}`;
      break;
    case "sketch.circle.center":
      // A centre snapped to an existing point goes as its place, where `connect` ties them with a Coincident the sketch
      // shows (#7299); a midpoint or on-curve snap goes as itself. A second click snapped to a point keeps the circle on
      // that point (upstream #3099).
      params = { center: centreArg(p[0]!), radius: d(0, 1), ...(p[1]!.ref ? { through: p[1]!.ref } : {}) };
      intent = `a circle of diameter ${formatLength(2 * d(0, 1))}`;
      break;
    case "sketch.arc.three_point":
      params = { start: arg(p[0]!), end: arg(p[1]!), through: arg(p[2]!) };
      intent = "a three-point arc";
      break;
    case "sketch.arc.center_point": {
      const sweep = lockedValue(boxes, "Sweep");
      // The centre as the circle's (#7299, upstream fac811565). A clicked end goes clockwise when the cursor went round
      // that way (#6645): the core stores the arc reversed, its start keeping `<id>.start`.
      const clockwise = sweep === null && centerArcSweep(p[0]!.pos, p[1]!.pos, p[2]!.pos, useTool.getState().arcTurn) < 0;
      params = sweep !== null ? { center: centreArg(p[0]!), start: arg(p[1]!), sweep: (sweep * 180) / Math.PI } : { center: centreArg(p[0]!), start: arg(p[1]!), end: xy(p[2]!), ...(clockwise ? { clockwise: true } : {}) };
      intent = `an arc of radius ${formatLength(d(0, 1))} about its centre`;
      break;
    }
    case "sketch.point":
      // A midpoint, on-curve or crossing snap goes as itself, so the point is held there (upstream #4691, #15387); a snap
      // to an existing point goes as its place, where `connect` joins them.
      params = { point: holdingSnap(p[0]!.ref) ? p[0]!.ref : xy(p[0]!) };
      intent = `a point at ${p[0]!.pos[0].toFixed(2)}, ${p[0]!.pos[1].toFixed(2)}`;
      break;
    default:
      return false;
  }
  // Held to a square: one side equal to the next, so one dimension then defines it (tools.rs place, upstream 502f725f9).
  // Typed sizes win over the square: with both a width and a height typed, an Equal would fight them. Upstream folds
  // the Equal into the rectangle's undo step; here it is a step of its own, as a line's inferred constraint is.
  const square = squaresRectangle(cmd) && shiftDown && !(lockedValue(boxes, "Width") !== null && lockedValue(boxes, "Height") !== null);
  const r = await draw(cmd, params, boxes, intent);
  if (!r) return false;
  const sides = r.created?.curves ?? [];
  if (square && sides.length >= 2) {
    await edit({ op: "sketch.edit", command: "sketch.constraint.equal", params: { curves: [sides[0]!, sides[1]!] } }, "hold the square's sides equal");
  }
  return true;
}

/** The picks in pick order: MidPoint takes a point and a line either way round, or two lines (upstream #3836). */
async function runPick(cmd: string, k: readonly string[]): Promise<void> {
  await edit(pickCall(cmd, k), `${label(cmd)}: ${k.map(pickName).join(", ")}`);
}

function pickCall(cmd: string, k: readonly string[]): OpCall {
  const operand = (pick: string) => modelOperand(pick) ?? axisArg(pick) ?? alignArg(pick);
  const symmetry = () => {
    const { a, b, line } = symmetryOperands(k);
    return { a: operand(a), b: operand(b), line: operand(line) };
  };
  const params = cmd === "sketch.constraint.fix" ? { entity: k[0] } : cmd === "sketch.constraint.symmetry" ? symmetry() : cmd === "sketch.constraint.polygon" ? { lines: [...k] } : { a: operand(k[0]!), b: operand(k[1]!) };
  return { op: "sketch.edit", command: cmd, params } as OpCall;
}

/** A pick as the intent names it: a body's edge or corner by its role. */
function pickName(pick: string): string {
  const o = modelOperand(pick);
  if (!o) return pick;
  const [kind, ref] = Object.entries((o["midpoint"] ?? o) as Record<string, { role?: string; index?: number }>)[0]!;
  return `${o["midpoint"] ? "the middle of " : ""}${kind} ${ref.role ?? ref.index}`;
}

/** The constraints whose sketch curves must be straight, or must not be (tools.rs curve_compatible_with_constraint). */
const LINE_OPERANDS: ReadonlySet<string> = new Set(["sketch.constraint.parallel", "sketch.constraint.perpendicular", "sketch.constraint.collinear", "sketch.constraint.midpoint"]);

/** A selected item as constraint tool `cmd` would pick it, or null when it takes none such. */
function pickOfSelection(cmd: string, x: { readonly kind: string; readonly id?: string }): string | null {
  switch (x.kind) {
    case "skpoint": return CURVE_OPERANDS.has(cmd) ? null : x.id!;
    case "skcurve": {
      const type = activeSketch()?.curves.find((c) => c.id === x.id)?.type;
      if (!type || (LINE_OPERANDS.has(cmd) && type !== "line") || (cmd === "sketch.constraint.concentric" && type === "line")) return null;
      return x.id!;
    }
    case "skmid": return cmd === "sketch.constraint.coincident" ? `mid:${x.id!}` : null;
    case "edge":
    case "vertex": {
      if (!takesModelPicks(cmd) || (x.kind === "vertex" && !takesCorners(cmd))) return null;
      const item = x as Extract<Sel, { kind: "edge" | "vertex" }>;
      // Which place of a component placed again was selected is not known: the tool starts without it.
      if (placedAgain(item.body)) return null;
      const found = modelRef(item);
      return found && !("refused" in found) ? JSON.stringify(found.ref) : null;
    }
    default: return null;
  }
}

/** A selection as `cmd`'s picks, in the order selected; null when an item is none or one is named twice. */
function picksOfSelection(cmd: string, sel: readonly { readonly kind: string; readonly id?: string }[]): string[] | null {
  const picks = sel.map((x) => pickOfSelection(cmd, x));
  return picks.length && picks.every((p) => p !== null) && new Set(picks).size === picks.length ? (picks as string[]) : null;
}

/** The picks a constraint tool starts with: a selection of fewer items than it takes, so the rest are clicked (tools.rs
 *  seed_constraint_preselection). None when any of it does not fit. */
export function seedPicks(cmd: string, sel: readonly { readonly kind: string; readonly id?: string }[]): string[] | null {
  const kind = TOOLS[cmd];
  return kind?.kind === "pick" && sel.length < kind.n ? picksOfSelection(cmd, sel) : null;
}

/** An origin axis among a pick tool's picks, `axis:X`, as the command takes it: `{axis: "X"}`, projected into the sketch. */
function axisArg(pick: string): { axis: "X" | "Y" | "Z" } | null {
  return pick === "axis:X" || pick === "axis:Y" || pick === "axis:Z" ? { axis: pick.slice(5) as "X" | "Y" | "Z" } : null;
}

/** The sketch's own `x` / `y` that origin axis `name` lies along, or null (upstream tools.rs own_axis). */
function ownAxis(sk: SketchView, name: "X" | "Y" | "Z"): "x" | "y" | null {
  const i = name === "X" ? 0 : name === "Y" ? 1 : 2;
  const through = sk.frame.origin.every((v, j) => Math.abs(v - (j === i ? v : 0)) < 1e-9);
  if (!through) return null;
  if (Math.abs(Math.abs(sk.frame.xDir[i]!) - 1) < 1e-9) return "x";
  if (Math.abs(Math.abs(sk.frame.yDir[i]!) - 1) < 1e-9) return "y";
  return null;
}

/**
 * An origin axis clicked in the browser while a constraint tool is picking (upstream tools.rs axis_pick and axis_operand,
 * #10669, #15461): either pick of Coincident, Collinear and Tangent takes it, as the sketch's own `x` / `y` when the axis
 * lies along it, else as the axis reference the command projects; Symmetry takes its own axis as its third pick. True
 * when the tool took it.
 */
export async function axisBrowserPick(name: "X" | "Y" | "Z"): Promise<boolean> {
  const cmd = useStore.getState().tool, sk = activeSketch(), st = useTool.getState();
  if (!cmd || !sk || TOOLS[cmd]?.kind !== "pick") return false;
  const own = ownAxis(sk, name);
  const pick = cmd === "sketch.constraint.symmetry" ? (st.picks.length === 2 ? own : null)
    : cmd === "sketch.constraint.coincident" || cmd === "sketch.constraint.collinear" || cmd === "sketch.constraint.tangent" ? (own ?? `axis:${name}`)
    : null;
  if (!pick || st.picks.includes(pick)) return false;
  const picks = [...st.picks, pick];
  const n = (TOOLS[cmd] as { n: number }).n;
  if (picks.length < n) {
    useTool.setState({ picks });
    return true;
  }
  useTool.setState({ picks: [] });
  await runPick(cmd, picks);
  return true;
}

/** Symmetry's three picks as a, b and the line (upstream tools.rs symmetry operands, #1796): the only construction line
 *  among three curves is the symmetry line whatever the pick order, as is the only line among two points and a line (a
 *  body's edge counts as a line, its corner as a point: symmetry_args_with); otherwise the last pick. */
export function symmetryOperands(k: readonly string[]): { a: string; b: string; line: string } {
  const sk = activeSketch();
  const curve = (id: string) => sk?.curves.find((c) => c.id === id);
  const edge = (id: string) => modelOperand(id)?.["edge"] !== undefined;
  const lines = k.filter((id) => curve(id)?.type === "line" || edge(id));
  const construction = lines.filter((id) => curve(id)?.construction);
  const points = k.filter((id) => !curve(id) && !edge(id));
  const line = lines.length === 3 && construction.length === 1 ? construction[0]! : points.length === 2 && lines.length === 1 ? lines[0]! : k[2]!;
  const [a, b] = k.filter((id) => id !== line) as [string, string];
  return { a, b, line };
}

/** Horizontal/Vertical of a point and a line (#617): the point lined up with the line's midpoint, horizontally when the
 *  line runs closer to X, else vertically. */
function pointLineAlignment(sk: SketchView, point: string | { midpoint: string }, line: string): { points: [string | { midpoint: string }, { midpoint: string }]; mode: "horizontal" | "vertical" } {
  const l = sk.curves.find((c) => c.id === line) as { start: string; end: string };
  const a = pointAt(sk, l.start)!, b = pointAt(sk, l.end)!;
  return { points: [point, { midpoint: line }], mode: Math.abs(b[0] - a[0]) >= Math.abs(b[1] - a[1]) ? "horizontal" : "vertical" };
}

/** A complete preselection applies at once (tools.rs constraint_preselection): the call, or null. */
export function preselectionCall(cmd: string, sel: readonly { kind: string; id?: string }[]): OpCall | null {
  // A body's edge or corner beside the sketch's own (sketch_selection.rs external_ref, #25898): at least one of them is the
  // sketch's, as two that their bodies fix cannot be constrained to each other.
  const tool = TOOLS[cmd];
  const isModel = (s: { kind: string }) => s.kind === "edge" || s.kind === "vertex";
  if (tool?.kind === "pick" && takesModelPicks(cmd) && sel.length === tool.n && sel.some(isModel) && !sel.every(isModel)) {
    const picks = picksOfSelection(cmd, sel);
    return picks && pickCall(cmd, picks);
  }
  // Two points, line midpoints among them, line up (selection.rs alignment_points, upstream #5159).
  const aligned = cmd === "sketch.constraint.horizontal_vertical" && sel.some((s) => s.kind === "skmid") ? alignmentPoints(sel) : null;
  if (aligned) return { op: "sketch.edit", command: "sketch.constraint.horizontal_vertical", params: { points: aligned } };
  const sk = activeSketch();
  // Mirror with exactly one straight construction line among the selection: it is the mirror line and the rest is
  // mirrored about it (upstream d5e953871, #10486), unless Preferences › Sketch › "Use the preselected construction
  // line for Mirror" is off (dialogs.rs sketch_mirror_auto_line).
  if (cmd === "sketch.mirror" && sk) {
    if (!prefs().sketch_mirror_auto_line) return null;
    const lines = sel.filter((x) => x.kind === "skcurve" && sk.curves.some((c) => c.id === x.id && c.type === "line" && c.construction));
    const rest = sel.filter((x) => !lines.includes(x) && (x.kind === "skcurve" || x.kind === "skpoint") && x.id !== "origin");
    return lines.length === 1 && rest.length ? { op: "sketch.edit", command: "sketch.mirror", params: { entities: rest.map((x) => x.id!), line: lines[0]!.id! } } : null;
  }
  // A point and a line, either order (#617).
  const pl = sel.length === 2 ? (sel[0]!.kind === "skpoint" ? [sel[0]!, sel[1]!] : [sel[1]!, sel[0]!]) : null;
  if (cmd === "sketch.constraint.horizontal_vertical" && sk && pl && pl[0]!.kind === "skpoint" && pl[1]!.kind === "skcurve" && sk.curves.find((c) => c.id === pl[1]!.id)?.type === "line") {
    return { op: "sketch.edit", command: "sketch.constraint.horizontal_vertical", params: pointLineAlignment(sk, pl[0]!.id!, pl[1]!.id!) };
  }
  // Fix takes the selected points and curves, the selected dimensions and glyphs left out (a box over a corner takes
  // its dimensions too; upstream 7139ee9d2, #11663); up to 10,000.
  if (cmd === "sketch.constraint.fix") {
    const kept = sel.filter((x) => x.kind !== "skcons");
    if (kept.length && kept.length <= 10_000 && kept.every((x) => x.kind === "skpoint" || x.kind === "skcurve")) return { op: "sketch.edit", command: cmd, params: { entities: kept.map((x) => x.id!) } };
    return null;
  }
  // A line's midpoint selected with no tool, and a point or a curve, either way round (sketch_selection.rs
  // coincident_operands, upstream #10311): the midpoint goes as `{midpoint: <line>}`.
  if (cmd === "sketch.constraint.coincident" && sel.length === 2 && sel.some((s) => s.kind === "skmid")) {
    const operand = (s: { kind: string; id?: string }) => (s.kind === "skmid" ? { midpoint: s.id! } : s.kind === "skpoint" || s.kind === "skcurve" ? s.id! : null);
    const [a, b] = sel.map(operand);
    return a !== null && b !== null && a !== undefined && b !== undefined && JSON.stringify(a) !== JSON.stringify(b) ? { op: "sketch.edit", command: cmd, params: { a, b } } : null;
  }
  const ids = sel.map((s) => (s.kind === "skpoint" || s.kind === "skcurve" ? s.id! : null));
  if (!ids.length || ids.some((x) => x === null) || new Set(ids).size !== ids.length) return null;
  const [a, b] = ids as string[];
  const curve = (i: number) => sel[i]!.kind === "skcurve";
  switch (cmd) {
    case "sketch.constraint.horizontal_vertical":
      if (ids.length === 1 && curve(0)) return { op: "sketch.edit", command: cmd, params: { line: a! } };
      if (ids.length === 2 && !curve(0) && !curve(1)) return { op: "sketch.edit", command: cmd, params: { points: [a!, b!] } };
      return null;
    case "sketch.constraint.coincident": return ids.length === 2 ? { op: "sketch.edit", command: cmd, params: { a: a!, b: b! } } : null;
    // A circle or arc and a point, either way round (upstream #10487, tools.rs constraint_preselection).
    case "sketch.constraint.concentric": {
      if (ids.length !== 2 || curve(0) === curve(1)) return null;
      // The curve must be a circle or an arc; a line and a point is not a Concentric.
      const c = activeSketch()?.curves.find((x) => x.id === (curve(0) ? a : b));
      return c && c.type !== "line" ? { op: "sketch.edit", command: cmd, params: { a: a!, b: b! } } : null;
    }
    // Two points or two curves, then the line or point they mirror about (tools.rs constraint_preselection).
    case "sketch.constraint.symmetry": return ids.length === 3 ? { op: "sketch.edit", command: cmd, params: symmetryOperands(ids as string[]) } : null;
    // The selected lines of a closed chain (sketch_selection.rs polygon).
    case "sketch.constraint.polygon": return ids.length >= 3 && sel.every((x) => x.kind === "skcurve") ? { op: "sketch.edit", command: cmd, params: { lines: ids as string[] } } : null;
    // Three or more curves: all equal to the first, in pick order (upstream #4985); two go through the tool.
    case "sketch.constraint.equal": return ids.length >= 3 && ids.length <= MAX_EQUAL_CURVES && sel.every((x) => x.kind === "skcurve") ? { op: "sketch.edit", command: cmd, params: { curves: ids as string[] } } : null;
    case "sketch.constraint.midpoint":
      if (ids.length !== 2 || (!curve(0) && !curve(1))) return null;
      // Two lines centre the second on the first (upstream #3836).
      if (curve(0) && curve(1)) return { op: "sketch.edit", command: cmd, params: { a: a!, b: b! } };
      return { op: "sketch.edit", command: cmd, params: curve(0) ? { point: b!, line: a! } : { point: a!, line: b! } };
    default: return null;
  }
}

/** The dimension the picks determine: what it measures shows in its value box, or a determined one is placed driven
 *  at once (dim_view.rs begin_live, begin_dimension). */
async function beginDimension(entities: readonly string[], at: P2 | null): Promise<void> {
  const s = useStore.getState();
  const sk = activeSketch();
  const choice = sk ? edgeChoice(sk, entities, at) : { far: [] };
  const params = { entities: [...entities], ...(at ? { text_at: [at[0], at[1]] as [number, number] } : {}), ...choiceParams(choice) };
  const mine = session;
  const r = await s.dryRun({ op: "sketch.edit", command: "sketch.dimension", params });
  // Esc, another tool or a later pick while the dry run was out: its answer is for picks that are gone.
  if (!r || mine !== session || useTool.getState().picks.join() !== entities.join()) return;
  if (r.kind === "failed") {
    useTool.setState({ picks: [], dim: null });
    return s.say(`Dimension: ${r.error.what}`, true);
  }
  if (r.kind !== "preview") return;
  if (!r.ok) {
    if (r.error.context["cause"] === "determined") {
      useTool.setState({ picks: [], dim: null });
      await edit({ op: "sketch.edit", command: "sketch.dimension", params: { ...params, driven: true } }, `a reference dimension of ${entities.join(", ")}`);
      return;
    }
    // Not a dimension yet (a single point): wait for another pick.
    if (entities.length < 2) return;
    useTool.setState({ picks: [], dim: null });
    s.say(`Dimension: ${r.error.what}`, true);
    return;
  }
  const d = draftOf(r.preview);
  if (!d) return;
  useTool.setState({ dim: { entities, angle: d.angle, sided: d.sided, text: d.text, typed: false, at, pinned: false, draft: d.draft, ...choiceOf(choice) }, focus: 0 });
}

/** Where the Dimension tool's curve picks were clicked, in sketch coordinates (dim_view.rs PICKED_AT): on a circle or arc,
 *  the side clicked chooses its near or far edge (#26202). A first pick clears it. */
const pickedAt = new Map<string, P2>();

/** What the picks and the text choose for a dimension to a circle's edge: `far`, the circles or arcs clicked on their far
 *  side from the other entity, and for a point and a circle the axis sent as `orientation`. */
export interface EdgeChoice {
  readonly far: readonly string[];
  readonly orientation?: "aligned" | "horizontal" | "vertical";
  /** What the command will place with them (its kind and axis): a text move that changes it makes the dimension again. */
  readonly measures?: string;
}

/** The circles or arcs among two picked `entities` clicked on their far side from the other entity, for a dimension that
 *  measures along `axis` (dim_view.rs Picks::far, picked_far_side_along). A pick with no click (a preselection) is on its
 *  near side. */
export function farPicks(sk: SketchView, entities: readonly string[], axis?: LinearAxis, clicks: ReadonlyMap<string, P2> = pickedAt): string[] {
  if (entities.length !== 2) return [];
  const m = asModel(sk);
  const [a, b] = entities as [string, string];
  return ([[a, b], [b, a]] as const).filter(([self, other]) => {
    const at = clicks.get(self);
    return at !== undefined && pickedFarSideAlong(m, self, other, at, axis);
  }).map(([self]) => self);
}

/**
 * The edges and axis two picks choose with the text at `at` (dim_view.rs make_draft): the far sides clicked; between two
 * circles or arcs, along x or y the edge on the side of the centre clicked, kept when the command still measures along
 * that axis with it (circles_axis_of, e0e562c8c2); from a point, the axis the text chooses for the edge clicked and the
 * edge clicked along it (point_circle_choice, 3680647ea1). Computed from the sketch on screen with the command's own rules
 * (edgeDimension), so the call names them as upstream's second try does.
 */
export function edgeChoice(sk: SketchView, entities: readonly string[], at: P2 | null, clicks: ReadonlyMap<string, P2> = pickedAt): EdgeChoice {
  const far = farPicks(sk, entities, undefined, clicks);
  if (entities.length !== 2) return { far };
  const m = asModel(sk);
  const ent = (e: string) => (m.curves.some((c) => c.id === e) ? { curve: e } : m.points.some((q) => q.id === e) ? { point: e } : null);
  const [e0, e1] = entities.map(ent);
  if (!e0 || !e1) return { far };
  const made = (f: readonly string[], ty = "auto") => {
    try {
      return edgeDimension(m, e0, e1, ty, { far: new Set(f), ...(at ? { textAt: [at[0], at[1]] as const } : {}) });
    } catch {
      return null;
    }
  };
  const measures = (k: ReturnType<typeof made>) => (k ? `${k.kind}:${"axis" in k ? k.axis ?? "" : ""}:${"circles" in k ? k.circles ?? "" : ""}` : "");
  const k = made(far);
  if (k?.kind === "circle_distance") {
    const axis = k.axis ?? (at ? circlesAxis(m, k, at) : undefined);
    if (axis) {
      const along = farPicks(sk, entities, axis, clicks);
      const again = along.join() !== far.join() ? made(along) : null;
      if (again?.kind === "circle_distance" && again.axis === axis) return { far: along, measures: measures(again) };
    }
    return { far, measures: measures(k) };
  }
  if (k?.kind === "point_circle_distance") {
    const c = m.curves.find((x) => x.id === k.curve)!, click = clicks.get(k.curve), q = m.points.find((x) => x.id === k.point)!.pos;
    const farAlong = (axis: LinearAxis | undefined) => click !== undefined && farEdgeFromPoint(centerOf(m, c), radiusOf(m, c), q, click, axisDir(axis));
    const axis = at ? circlesAxis(m, { kind: "point_circle_distance", point: k.point, curve: k.curve, value: 0, ...(farAlong(undefined) ? { far: true } : {}) }, at) : undefined;
    const edge = farAlong(axis);
    if (!edge && axis === k.axis) return { far: [], measures: measures(k) };
    const chosen = { far: edge ? [k.curve] : [], orientation: axis ?? "aligned" } as const;
    return { ...chosen, measures: measures(made(chosen.far, axis ?? "distance")) };
  }
  return { far, measures: measures(k) };
}

/** `far` and `orientation` for a dimension's params, when a pick is on its far side or the axis is chosen (dim_view.rs
 *  with_far, DimensionDraft::params). */
const choiceParams = (c: { readonly far?: readonly string[] | undefined; readonly orientation?: EdgeChoice["orientation"] | undefined }): { far?: string[]; orientation?: NonNullable<EdgeChoice["orientation"]> } => ({
  ...(c.far?.length ? { far: [...c.far] } : {}),
  ...(c.orientation ? { orientation: c.orientation } : {}),
});

/** The choice as a LiveDimension holds it. */
const choiceOf = (c: EdgeChoice): { far?: readonly string[]; orientation?: NonNullable<EdgeChoice["orientation"]> } => ({ ...(c.far.length ? { far: c.far } : {}), ...(c.orientation ? { orientation: c.orientation } : {}) });

/** The dimension a dry run placed: whether it is an angle and whether it has sides, what it measures as the value box shows
 *  it, and the draft drawn live. */
function draftOf(p: PreviewSnapshot): { angle: boolean; sided: boolean; text: string; driven: boolean; draft: DimensionDraft } | null {
  const id = p.result.created?.dimensions[0];
  const sk = p.sketches.find((k) => k.stepId === useStore.getState().snapshot?.state.activeSketch);
  const c = sk?.constraints.find((x) => x.id === id);
  if (!sk || !c || !("value" in c.kind)) return null;
  const angle = isAngle(c.kind);
  return { angle, sided: flipsWhenNegative(c.kind), text: angle ? formatAngle((c.kind.value * 180) / Math.PI) : formatBare(c.kind.value), driven: c.driven, draft: { sketch: sk, constraint: c } };
}

/** The draft as it is drawn now: its text where the tool has it, and the typed value once it parses (a length greater
 *  than zero, or degrees; a distance with sides drawn at the magnitude of a negative value). */
export function shownDraft(d: LiveDimension): DimensionDraft | null {
  if (!d.draft) return null;
  const c = d.draft.constraint;
  const v = d.typed ? (d.angle ? parseAngle(d.text) : parseLength(d.text)) : null;
  const value = v === null || (!d.angle && !(d.sided ? v !== 0 : v > 0)) ? null : d.angle ? (v * Math.PI) / 180 : Math.abs(v);
  const kind = value !== null && "value" in c.kind ? { ...c.kind, value } : c.kind;
  return { sketch: d.draft.sketch, constraint: { ...c, kind, ...(d.at ? { textAt: [d.at[0], d.at[1]] as const } : {}) } as SketchConstraint };
}

/** What a text position makes a dimension of two points or one line measure (sketchops.ts autoOrientation): the
 *  distance between them across from them, the horizontal span above or below, the vertical one beside them, and for two
 *  line midpoints an axis as soon as the text leaves their box (midpointOrientation); to a circle's edge, the edges and
 *  axis it chooses (edgeChoice); null for picks whose kind does not follow the text. */
function orientation(sk: SketchView, entities: readonly string[], at: P2 | null): string | null {
  if (!at) return null;
  // To a circle's edge: what the edges and axis the text chooses make (edgeChoice; 082ddf5740, 3680647ea1).
  if (entities.some((e) => sk.curves.some((c) => c.id === e && (c.type === "circle" || c.type === "arc")))) {
    const c = edgeChoice(sk, entities, at);
    return `${c.measures ?? ""}|${c.far.join()}|${c.orientation ?? ""}`;
  }
  const line = entities.length === 1 ? sk.curves.find((c) => c.id === entities[0]) : undefined;
  const [a, b] = line?.type === "line" ? [pointAt(sk, line.start), pointAt(sk, line.end)] : entities.length === 2 && !entities.some((e) => sk.curves.some((c) => c.id === e)) ? [entityPoint(sk, entities[0]!), entityPoint(sk, entities[1]!)] : [];
  if (!a || !b) return null;
  return entities.length === 2 && entities.every((e) => e.startsWith("mid:")) ? midpointOrientation("auto", a, b, at) : autoOrientation("auto", a, b, at);
}

/** Where a dimension's point entity is: a point, or a line's midpoint ("mid:<line>"). */
function entityPoint(sk: SketchView, e: string): P2 | null {
  if (!e.startsWith("mid:")) return pointAt(sk, e) ?? null;
  const l = sk.curves.find((c) => c.id === e.slice(4));
  const a = l?.type === "line" ? pointAt(sk, l.start) : null, b = l?.type === "line" ? pointAt(sk, l.end) : null;
  return a && b ? [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] : null;
}

/** Upstream dim_view move_text (#3168): the text moved to where the dimension measures something else, so a value
 *  nothing was typed into yet becomes what the new dimension measures: the box shows what Enter will place (Enter sends
 *  no value until one is typed). One the sketch already determines keeps the draft. */
async function rederive(at: P2): Promise<void> {
  const d = useTool.getState().dim;
  if (!d) return;
  const mine = session;
  const sk = activeSketch();
  const choice = sk ? edgeChoice(sk, d.entities, at) : { far: [] };
  const r = await useStore.getState().dryRun({ op: "sketch.edit", command: "sketch.dimension", params: { entities: [...d.entities], text_at: [at[0], at[1]], ...choiceParams(choice) } });
  const now = useTool.getState().dim;
  if (mine !== session || !now || now.entities.join() !== d.entities.join()) return;
  // The edges and axis follow the text even where the value does not: Enter sends them with the moved text_at.
  const { far: _far, orientation: _orientation, ...rest } = now;
  const chosen = { ...rest, ...choiceOf(choice) };
  const d2 = r && r.kind === "preview" && r.ok ? draftOf(r.preview) : null;
  if (!d2 || d2.driven) {
    useTool.setState({ dim: chosen });
    return;
  }
  // A typed value stays and is previewed as the new kind, the one Enter will place at this text position; the draft
  // drawn follows it. An angle and a length do not trade places by moving the text.
  if (now.typed) {
    if (d2.angle !== now.angle) return;
    const dim = { ...chosen, sided: d2.sided, draft: d2.draft };
    useTool.setState({ dim });
    return void useStore.getState().requestPreview(typedDimensionCall(dim));
  }
  useTool.setState({ dim: { ...chosen, angle: d2.angle, sided: d2.sided, text: d2.text, draft: d2.draft } });
}

export function setDimensionText(text: string): void {
  const d = useTool.getState().dim;
  if (!d) return;
  const dim = { ...d, text, typed: true };
  useTool.setState({ dim });
  // While a value is typed, the whole sketch is drawn as it would leave it (dim_view.rs reevaluate, upstream 8fb046aaa,
  // #11584): a preview of the dimension at that value; a value that does not parse previews nothing.
  useStore.getState().requestPreview(typedDimensionCall(dim));
}

/** The dimension at its typed value, as the preview draws the sketch with it; null until a value parses. */
function typedDimensionCall(d: LiveDimension): OpCall | null {
  // A number, or an expression or a definition over the design's parameters, which the preview evaluates (decision 50).
  const v = valueOrExpr(d.text, d.angle ? parseAngle : parseLength);
  // A distance with sides takes zero and a negative value (the flip), as Enter does.
  if (v === null || (typeof v === "number" && !d.angle && !d.sided && !(v > 0))) return null;
  return { op: "sketch.edit", command: "sketch.dimension", params: { entities: [...d.entities], value: v, ...scaleParams(), ...(d.at ? { text_at: [d.at[0], d.at[1]] as [number, number] } : {}), ...choiceParams(d) } };
}

/** What the Dimension tool asks of a sketch's first length dimension (dim_view.rs DimensionDraft params): scale the
 *  drawing to it unless Preferences › Sketch › "The first dimension scales the drawing" is off (upstream 3bcd93e2c,
 *  #4109), about the sketch origin when "Scale about the sketch origin" is on. */
export function scaleParams(p: Prefs = prefs()): { scale_sketch: boolean; scale_about_origin?: true } {
  return { scale_sketch: p.first_dimension_scales, ...(p.first_dimension_scales && p.first_dimension_scales_about_origin ? { scale_about_origin: true as const } : {}) };
}

/** The typed dimension's preview goes with the dimension (Enter, Esc, another tool). */
function dropTypedPreview(): void {
  if (useTool.getState().dim?.typed) useStore.getState().requestPreview(null);
}

/** Enter: the dimension with the typed value (or the measured one), placed where its text is. Nothing typed, the core
 *  measures the kind the text position gives: the box may still show the previous kind's value while its re-derivation
 *  is out. */
export async function commitDimension(): Promise<void> {
  const d = useTool.getState().dim;
  if (!d || useStore.getState().busy) return;
  // A number, or an expression or a definition (`w = 20`) over the design's parameters (decision 50): the core evaluates it,
  // refuses it with its reason, or makes the parameter in the same step.
  const v = d.typed ? valueOrExpr(d.text, d.angle ? parseAngle : parseLength) : null;
  if (d.typed && v === null) return useStore.getState().say(`Dimension: type a ${d.angle ? "number of degrees" : "length such as 20 or 20 mm"}, or an expression such as width / 2`, true);
  // A distance with sides takes zero, and a negative value flips it to the other side (upstream dim_view.rs allows_zero,
  // #17503); a size must be more than zero.
  if (typeof v === "number" && !d.angle && !d.sided && !(v > 0)) return useStore.getState().say("Dimension: enter a dimension greater than zero", true);
  const params = { entities: [...d.entities], ...(v !== null ? { value: v } : {}), ...scaleParams(), ...(d.at ? { text_at: [d.at[0], d.at[1]] as [number, number] } : {}), ...choiceParams(d) };
  const mine = session;
  const r = await edit({ op: "sketch.edit", command: "sketch.dimension", params }, `dimension ${d.entities.join(", ")} ${v === null ? "as measured" : `to ${typeof v === "string" ? v : d.angle ? `${v}°` : `${v} mm`}`}`);
  if (r && mine === session) {
    dropTypedPreview();
    useTool.setState({ dim: null, picks: [] });
  }
}

/** Esc and right-click (tools.rs finish): pending points, picks or a dimension are cleared and the tool stays; with
 *  nothing pending, the tool ends. */
export function toolEscape(): void {
  const st = useTool.getState();
  // A tool that picks until finished applies its picks (sketch_tools.rs finish, Mode::Entities(0)).
  const cmd = useStore.getState().tool;
  if (cmd && st.picks.length && TOOLS[cmd]?.kind === "pick" && (TOOLS[cmd] as { n: number }).n === 0) {
    const picks = st.picks;
    useTool.setState({ picks: [] });
    return void runPick(cmd, picks);
  }
  // A spline finishes with the points placed so far (tools.rs finish, sketch_tools.rs run_points).
  if (isSplineTool(useStore.getState().tool) && st.pts.length >= 2) return void finishSpline(false);
  if (st.dim || st.pts.length || st.picks.length || st.trimPath) return resetToolPending();
  endTool();
}

export function setBox(i: number, text: string): void {
  const st = useTool.getState();
  useTool.setState({ boxes: st.boxes.map((b, k) => (k === i ? { ...b, text, locked: true } : b)) });
}

export function cycleBox(backwards: boolean): void {
  const st = useTool.getState();
  if (!st.boxes.length) return;
  const f = st.focus ?? 0;
  useTool.setState({ focus: (f + (backwards ? st.boxes.length - 1 : 1)) % st.boxes.length });
}

/** A corner tool's Enter: the corner picked, cut with the values in its boxes. */
async function applyCorner(cmd: string, st: ToolState): Promise<void> {
  // The corner points picked, or the two curves picked for one corner.
  const corners = st.pts.flatMap((q) => (q.ref ? [q.ref] : []));
  const pair = !corners.length && st.picks.length === 2 ? { a: st.picks[0]!, b: st.picks[1]! } : null;
  if ((!corners.length && !pair) || useStore.getState().busy) return;
  const values = st.boxes.map((b) => (b.kind === "angle" ? parseAngle(b.text) : parseLength(b.text)));
  if (values.some((v) => v === null || !(v > 0))) return useStore.getState().say(`${label(cmd)}: type positive values ${unported().expressions}`, true);
  const [v0, v1] = values as number[];
  const at = pair ? { a: pair.a, b: pair.b } : corners.length > 1 ? { points: corners } : { point: corners[0] };
  const params: Record<string, unknown> =
    cmd === "sketch.fillet" ? { ...at, radius: v0 }
    : cmd === "sketch.chamfer.two_distance" ? { ...at, distance: v0, distance2: v1 }
    : cmd === "sketch.chamfer.distance_angle" ? { ...at, distance: v0, angle: v1 }
    : { ...at, distance: v0 };
  const mine = session;
  const r = await edit({ op: "sketch.edit", command: cmd, params } as unknown as OpCall, `${label(cmd)} at ${pair ? `${pair.a} and ${pair.b}` : corners.join(", ")}`);
  if (r && mine === session) useTool.setState({ pts: [], picks: [], boxes: [], focus: null });
}

/** Enter in a value box places the point the boxes describe (sketch_dims.rs show). */
export async function enterBoxes(): Promise<void> {
  const cmd = useStore.getState().tool;
  const st = useTool.getState();
  if (cmd && TOOLS[cmd]?.kind === "corner") return applyCorner(cmd, st);
  if (!cmd || !st.hover || useStore.getState().busy) return;
  const e = shownPoint(cmd, st);
  if (e) await place({ pos: e });
}

// It subscribes at load: a hot update reloads the page rather than subscribing twice (hot.ts).
reloadOnHotUpdate(import.meta.hot);
