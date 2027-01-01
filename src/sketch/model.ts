// Sketch model, ported in shape from solidcraft's crates/sketch/src/model.rs (SPoint, Curve, Constraint,
// Sketch) and reduced to the ported vocabulary: points, lines, circles and arcs, the geometric constraints of
// the CONSTRAINTS panel, and the dimensions `sketch.dimension` places. Ids follow upstream: point 0 is the
// fixed `origin`; free points are `p1`…; curves are `l1`… (lines), `c1`… (circles), `a1`… (arcs), and a curve's
// own points are `<curve>.start`, `.end`, `.center`; every constraint, dimensions included, is `k1`…. Ids are
// minted from per-prefix counters and never reused; a step records the ids it minted (sketchops.ts SketchDecision).

import type { ThroughRecord } from "./throughPlane.js";
import type { DimensionRole, DimensionTolerance } from "./annotation.js";
import type { Vec2 } from "../kernel/types.js";
import { validatePatternConstraint, type SketchPattern } from "./pattern.js";
import { checkSpline, nearestOnSpline, smoothRefusal, splineRefusal } from "./spline.js";
import { ellipseRefusal, nearestOnEllipse } from "./ellipse.js";
import type { SketchGroup } from "./groups.js";
import type { OffsetChain } from "./offset.js";
import type { SketchWire, WireConstraint } from "./wire.js";

/** Lengths and coordinates beyond this (1 km) are refused: OCCT's precision model assumes a modelling range. */
export const MODEL_RANGE_MM = 1e6;

/** A radius a sketch accepts (upstream radius_in_range, at the modelling range): finite, positive, at most 1 km. */
export function radiusInRange(r: number): boolean {
  return Number.isFinite(r) && r > 1e-9 && r <= MODEL_RANGE_MM;
}

export interface SketchPoint {
  readonly id: string;
  pos: Vec2;
  readonly fixed: boolean;
  /** The link (link.ts) whose reference geometry the point is: fixed, it follows its source. */
  readonly link?: string;
}

export interface SketchLine {
  readonly id: string;
  readonly type: "line";
  readonly start: string; // point id
  readonly end: string; // point id
  construction: boolean;
  /** A centerline, or a line that runs on past both its points without end; either is construction geometry too, so it
   *  bounds no profile (upstream Curve.centerline and Curve.infinite, which there replace its construction flag). */
  lineType?: LineKind;
  /** The link whose reference geometry the curve is (link.ts). */
  readonly link?: string;
}

/** What a construction line is besides one (SketchLine.lineType). */
export type LineKind = "centerline" | "infinite";

export interface SketchCircle {
  readonly id: string;
  readonly type: "circle";
  readonly center: string; // point id
  /** Solved like a point position. */
  r: number;
  construction: boolean;
  /** The link whose reference geometry the circle is (link.ts): its radius is held. */
  readonly link?: string;
}

/** Counter-clockwise from `start` to `end` about `center` (upstream CurveKind::Arc); the solver keeps both ends
 *  on one circle. `reversed`: drawn clockwise, so `<id>.start` names `end` and `<id>.end` names `start`. */
export interface SketchArc {
  readonly id: string;
  readonly type: "arc";
  readonly center: string;
  readonly start: string;
  readonly end: string;
  readonly reversed: boolean;
  construction: boolean;
  /** The link whose reference geometry the arc is (link.ts). */
  readonly link?: string;
}

/** A spline (upstream CurveKind::Spline): through its `points` (fit points; a natural cubic, chord-length spaced) or,
 *  with `control`, a clamped uniform B-spline of `degree` over them, or, with `weights` too, rational Bézier pieces of that
 *  degree end to end (a conic is one of degree 2). A `periodic` fit spline closes smoothly: its last
 *  point is its first. Its ends are its first and last points (none when periodic). Defined in curves.ts and spline.ts. */
export interface SketchSpline {
  readonly id: string;
  readonly type: "spline";
  readonly points: readonly string[];
  readonly control: boolean;
  readonly degree: number;
  readonly periodic: boolean;
  /** One for each point; absent in a spline whose points all weigh alike. */
  readonly weights?: readonly number[];
  /** A fit spline's tangent handles (sketch.spline.handles): a point for each fit point, but a periodic one's last. The
   *  curve leaves the fit point towards it, and an open one's last lies behind its end. Without any the curve is the natural
   *  one through its points (curves.ts handleBeziers). */
  readonly handles?: readonly string[];
  construction: boolean;
  /** The link whose reference geometry the spline is (link.ts); never set yet, Project refuses a spline (projectedGeometry.ts NotPorted). */
  readonly link?: string;
}

/** An ellipse (upstream CurveKind::Ellipse): centre `center`, `major` the end of one axis (its major axis as drawn),
 *  `r` the radius across it (the minor radius; solved like a circle's). A closed curve: no ends. */
export interface SketchEllipse {
  readonly id: string;
  readonly type: "ellipse";
  readonly center: string;
  readonly major: string;
  r: number;
  construction: boolean;
  /** The link whose reference geometry the ellipse is (link.ts); never set yet, Project refuses an ellipse (projectedGeometry.ts NotPorted). */
  readonly link?: string;
}

export type SketchCurve = SketchLine | SketchCircle | SketchArc | SketchSpline | SketchEllipse;

/** Angles are radians in the model; commands take and report degrees. */
export type ConstraintKind =
  | { readonly kind: "horizontal"; readonly curve: string }
  | { readonly kind: "vertical"; readonly curve: string }
  | { readonly kind: "horizontal_points"; readonly a: string; readonly b: string }
  | { readonly kind: "vertical_points"; readonly a: string; readonly b: string }
  | { readonly kind: "coincident"; readonly a: string; readonly b: string }
  | { readonly kind: "point_on_curve"; readonly point: string; readonly curve: string }
  /** `point` at share `at` (0 to 1) of the length of `curve` from its start, or from where a closed curve starts: a circle on
   *  sketch +X, an ellipse at the end of its major axis, a periodic spline at its first point (upstream PointAlong). */
  | { readonly kind: "point_along"; readonly point: string; readonly curve: string; readonly at: number }
  | { readonly kind: "midpoint"; readonly point: string; readonly curve: string }
  | { readonly kind: "parallel"; readonly a: string; readonly b: string }
  | { readonly kind: "perpendicular"; readonly a: string; readonly b: string }
  | { readonly kind: "collinear"; readonly a: string; readonly b: string }
  | { readonly kind: "tangent"; readonly a: string; readonly b: string }
  | { readonly kind: "equal"; readonly a: string; readonly b: string }
  | { readonly kind: "concentric"; readonly a: string; readonly b: string }
  /** Curvature continuity (G2) where curves `a` and `b` share an end: tangent there with equal curvature (upstream
   *  Smooth, `sketch.constraint.curvature`). */
  | { readonly kind: "smooth"; readonly a: string; readonly b: string }
  /** Points `a` and `b` mirror images of each other about line `curve` (upstream Symmetric). */
  | { readonly kind: "symmetric"; readonly a: string; readonly b: string; readonly curve: string }
  | { readonly kind: "fix"; readonly point: string; readonly at: Vec2 }
  | { readonly kind: "distance"; readonly a: string; readonly b: string; readonly value: number }
  | { readonly kind: "distance_x"; readonly a: string; readonly b: string; readonly value: number }
  | { readonly kind: "distance_y"; readonly a: string; readonly b: string; readonly value: number }
  /** With `across`, `value` is twice the distance: the diameter of what turns about the line (upstream LinearDiameter). */
  | { readonly kind: "point_line_distance"; readonly point: string; readonly curve: string; readonly value: number; readonly across?: true }
  | { readonly kind: "length"; readonly curve: string; readonly value: number }
  /** The signed angle of a line's start-to-end direction from sketch +X (upstream LineAngle). */
  | { readonly kind: "line_angle"; readonly curve: string; readonly value: number }
  | { readonly kind: "radius"; readonly curve: string; readonly value: number }
  | { readonly kind: "diameter"; readonly curve: string; readonly value: number }
  /** Upstream LineCircleDistance (#4064): from line `a` to the edge of circle or arc `b` along the line's normal, the gap
   *  while the line misses it or, `inside`, how far the edge reaches past a line that cuts it; with `far`, to the edge
   *  that faces away from the line, |distance| + radius (#26202). */
  | { readonly kind: "line_circle_distance"; readonly a: string; readonly b: string; readonly value: number; readonly inside?: boolean; readonly far?: boolean }
  /** Upstream PointCircleDistance (#4064): from `point` to the edge of circle or arc `curve` along the radius through it,
   *  outside or, `inside`, how far within the edge it lies; with `far`, to the edge across the centre, distance + radius
   *  (#26202). Along `axis` x or y, the centre and the point are their offset along it apart and the edge is the circle's
   *  extreme point on that side (3680647ea1). */
  | { readonly kind: "point_circle_distance"; readonly point: string; readonly curve: string; readonly value: number; readonly inside?: boolean; readonly far?: boolean; readonly axis?: LinearAxis }
  /** Upstream CircleCircleDistance (#4064): between the edges of circles or arcs `a` and `b` along their centres' line:
   *  the gap while they are apart, how far they overlap while `crossing`, the narrowest gap while one is `nested` in the
   *  other; or to the edge of either that faces away from the other (#26202, upstream TwoCircles): both far edges
   *  (`overall`, distance + ra + rb), the far edge of `a` (`far_a`, distance + ra − rb) or of `b` (`far_b`,
   *  distance − ra + rb). Along `axis` x or y, the centres are their offset along it apart and the edges are the circles'
   *  extreme points along it (082ddf5740). Arcs are measured to their whole circles. */
  | { readonly kind: "circle_distance"; readonly a: string; readonly b: string; readonly value: number; readonly circles?: TwoCircles; readonly axis?: LinearAxis }
  /** Upstream ArcLength: the length of arc `curve` along it. */
  | { readonly kind: "arc_length"; readonly curve: string; readonly value: number }
  /** The angle from line `a`'s direction to line `b`'s, counter-clockwise, in (0, π); `flip` reverses `b`'s
   *  direction (upstream Angle::flip: the supplement of the angle the lines are drawn at). */
  | { readonly kind: "angle"; readonly a: string; readonly b: string; readonly value: number; readonly flip?: boolean }
  /** A pattern copy `q` of seed point `p` (pattern.ts): `p` turned by `angle` (radians) about `center`, then moved by `offset`
   *  and along and across the lines of `directions` (upstream PatternPoint). */
  | { readonly kind: "pattern_point"; readonly p: string; readonly q: string; readonly center: string | null; readonly angle: number; readonly offset: Vec2; readonly directions: readonly PatternDirection[] }
  /** A pattern copy circle `b` keeps the radius of its seed circle `a` (upstream PatternRadius). */
  | { readonly kind: "pattern_radius"; readonly a: string; readonly b: string }
  /** The distance an offset's copy stands from its source (upstream OffsetDistance): `curve` is the copy's first curve,
   *  `reverse` the side against the chain's left (offset.ts). It drives the offset, never the solver. */
  | { readonly kind: "offset_distance"; readonly curve: string; readonly value: number; readonly reverse: boolean }
  /** The gap between the radii of two circles or arcs (upstream CircleCircleDistance, nested, of concentric curves): what
   *  holds an offset's arc or circle at its distance once the offset is released (offset.ts releaseOffsets). */
  | { readonly kind: "radius_gap"; readonly a: string; readonly b: string; readonly value: number };

/** The axis a distance to a circle's edge measures along (upstream LinearAxis; absent: aligned, along the line through
 *  the centres or from the centre to the point). */
export type LinearAxis = "horizontal" | "vertical";

/** The unit direction of `axis`; undefined for aligned. */
export const axisDir = (axis: LinearAxis | undefined): Vec2 | undefined => (axis === "horizontal" ? [1, 0] : axis === "vertical" ? [0, 1] : undefined);

/**
 * Upstream cad_geom apart_along: how far apart `a` and `b` are, and the unit direction from `a` towards `b` it is measured
 * in. Along the unit direction `dir` when one is given: the size of their offset along it, in `dir` or its reverse,
 * whichever faces `b` (`dir` where they are level along it). Without: the distance between them, along the line from `a`
 * to `b` (+x where they coincide).
 */
export function apartAlong(a: Vec2, b: Vec2, dir?: Vec2): [number, Vec2] {
  if (dir) {
    const off = (b[0] - a[0]) * dir[0] + (b[1] - a[1]) * dir[1];
    return [Math.abs(off), off < 0 ? [-dir[0], -dir[1]] : dir];
  }
  const d = Math.sqrt((b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2);
  return [d, d > 0 && Number.isFinite(d) ? [(b[0] - a[0]) / d, (b[1] - a[1]) / d] : [1, 0]];
}

/** Upstream cad_geom circle_edge_gap_slopes: how a distance from a point to a circle's edge changes with how far the point
 *  lies from the centre and with the radius, +1 or −1 each: to the far edge with both; outside, to the near edge, with the
 *  first; within the near edge (`inside`) with the radius. */
export function circleEdgeGapSlopes(inside: boolean, far: boolean): [1 | -1, 1 | -1] {
  return far ? [1, 1] : inside ? [-1, 1] : [1, -1];
}

/** Upstream cad_geom circle_edge_gap: the distance to the edge of a circle of radius `radius` from a point `apart` from its
 *  centre, as `inside` and `far` say. */
export function circleEdgeGap(apart: number, radius: number, inside: boolean, far: boolean): number {
  const [byApart, byRadius] = circleEdgeGapSlopes(inside, far);
  return byApart * apart + byRadius * radius;
}

/** Upstream TwoCircles::of: how circles of radii `ra` and `rb` with centres `l` apart lie (absent: apart; touching counts
 *  as apart, or as nested when one touches the other from inside). */
export function circlesOf(l: number, ra: number, rb: number): "crossing" | "nested" | undefined {
  return l >= ra + rb ? undefined : l <= Math.abs(ra - rb) ? "nested" : "crossing";
}

/** Upstream TwoCircles::picked: the near edges as the circles lie, or the far edge of each one `farA` / `farB` names. */
export function circlesPicked(l: number, ra: number, rb: number, farA: boolean, farB: boolean): TwoCircles | undefined {
  return farA && farB ? "overall" : farA ? "far_a" : farB ? "far_b" : circlesOf(l, ra, rb);
}

/** Which edges a distance between two circles or arcs measures (upstream TwoCircles; absent: apart, the near edges). */
export type TwoCircles = "crossing" | "nested" | "overall" | "far_a" | "far_b";

/** Upstream TwoCircles::gap: what a distance between circles of radii `ra` and `rb` with centres `l` apart measures. */
export function circlesGap(circles: TwoCircles | undefined, l: number, ra: number, rb: number): number {
  switch (circles) {
    case "crossing": return ra + rb - l;
    case "nested": return Math.abs(ra - rb) - l;
    case "overall": return l + ra + rb;
    case "far_a": return l + ra - rb;
    case "far_b": return l - ra + rb;
    default: return l - ra - rb;
  }
}

/** Upstream TwoCircles::measured: as circlesGap, except that a far edge and a near one stay a distance apart once the
 *  circles have moved one inside the other, where the signed gap turns negative (4bc4242de2). */
export function circlesMeasured(circles: TwoCircles | undefined, l: number, ra: number, rb: number): number {
  const g = circlesGap(circles, l, ra, rb);
  return circles === "far_a" || circles === "far_b" ? Math.abs(g) : g;
}

/** A pattern copy's displacement along a sketch line (`[x, y]`: along the line's direction and across it, to its left). */
export type PatternDirection = readonly [string, Vec2] | null;

export type DimensionKind = Extract<ConstraintKind, { readonly value: number }>;

export interface SketchConstraint {
  readonly id: string;
  readonly kind: ConstraintKind;
  /** A reference (non-driving) constraint: sent to the solver with `driving: false`. */
  readonly driven: boolean;
  /** A dimension's text position (sketch coordinates) when placed by hand. */
  readonly textAt?: Vec2;
  /** What a dimension says beside its value (annotation.ts): a tolerance or fit, its role, how many features it counts. */
  readonly tolerance?: DimensionTolerance;
  readonly role?: Exclude<DimensionRole, "normal">;
  readonly count?: number;
  /** How many times as long as its step set it a later step made it (sketch.transform, sketch.group.ungroup,
   *  sketch.toggle_diameter); absent: 1. */
  readonly scaled?: number;
}

/** Linked reference geometry's record (upstream Link): what made it, from which reference of the step's params. Its curves
 *  and points carry its id (`link`). `source` is the reference as the step resolved it (sketch/link.ts, ops/projectedGeometry.ts). */
export interface SketchLink {
  readonly id: string;
  /** What made it; `text` is not read from the design but set from its own step's values (text.ts). */
  readonly kind: "project" | "include" | "intersect" | "text";
  readonly source: unknown;
  /** The index of the reference in the step's `refs` that made the link. */
  readonly ref: number;
  /** The geometry is there to draw against: the outline of the face the sketch lies on (sketch.project's `outline`), or a
   *  body's edge or corner a constraint or dimension names. A feature that names no curves or points leaves it out while
   *  anything else is drawn (link.ts featureCurves, ops/hole.ts). */
  readonly reference?: true;
  /** sketch.freeze_link, or a projection made `frozen`: the geometry stays as it is and no longer follows its source. */
  readonly frozen?: true;
  /** sketch.constraint.pierce: which of its source's crossings with the sketch's plane the point is, and what that one is
   *  known again by. */
  readonly crossing?: ThroughRecord;
}

/** The links whose curves count as drawn here: a section of a body, and a text. */
export const drawnLinks = (m: { readonly links?: readonly SketchLink[] }): ReadonlySet<string> => new Set((m.links ?? []).filter((l) => l.kind === "intersect" || l.kind === "text").map((l) => l.id));

export interface SketchModel {
  points: SketchPoint[];
  curves: SketchCurve[];
  constraints: SketchConstraint[];
  counters: Record<string, number>;
  /** Absent in a sketch that never held linked geometry. */
  links?: SketchLink[];
  /** The sketch's associative patterns (pattern.ts); absent when it has none. */
  patterns?: SketchPattern[];
  /** The offsets whose copies follow their source curves (offset.ts); absent when the sketch has none. */
  offsets?: OffsetChain[];
  /** The groups of curves that keep their shape (groups.ts); absent when the sketch has none. */
  groups?: SketchGroup[];
  /** Each Break or Trim that cut a curve into pieces, in the order they ran (modify.ts recordSplit): a feature that lists
   *  the curve lists every piece (upstream follow_split_curve, 53fceb367d). Absent when no cut made a piece. */
  splits?: CurveSplit[];
  /** The sketch's 3D curves (wire.ts, upstream wires); absent when it has none. */
  wires?: SketchWire[];
  /** The 3D constraints on them (upstream wire_constraints); absent when there are none. */
  wireConstraints?: WireConstraint[];
  /** The sketch's options (upstream SketchView, set by sketch.options); absent while every one is at its default. */
  view?: SketchOptions;
}

/** A sketch's own options, under upstream's SketchView names: `three_d` lets drawing leave the sketch plane (3D Sketch),
 *  `hide_grid` hides its grid while it is open, `slice` cuts away the model in front of its plane while it is open. Each
 *  is absent at its default (false). */
export interface SketchOptions {
  readonly three_d?: true;
  readonly hide_grid?: true;
  readonly slice?: true;
}

/** Whether the sketch has 3D on: its drawing may leave its plane (upstream view.three_d). */
export function isThreeD(m: SketchModel): boolean {
  return m.view?.three_d === true;
}

/** A curve a Break or Trim cut into `pieces` (in order along it: the curve itself when it is still there, then the new
 *  pieces); none when a later crossing of the same trim path took away a piece an earlier one made. `step` is the
 *  sketch step that cut it, set by replay once the step has run. */
export interface CurveSplit {
  readonly curve: string;
  readonly pieces: readonly string[];
  readonly step?: string;
}

export interface Created {
  points: string[];
  curves: string[];
  constraints: string[];
  dimensions: string[];
  /** The 3D curves the step made (upstream created.wires); absent when none. Their joints are among `constraints`. */
  wires?: string[];
}

export const ORIGIN = "origin";
/** How close (mm) a new point must land to an existing one to be connected to it (upstream CONNECT_TOL). */
export const CONNECT_TOL = 1e-6;
/** Upstream's MAX_POINTS-style bound: a sketch an agent writes stays a size the solver handles interactively. */
export const MAX_ENTITIES = 10_000;

export function emptySketch(): SketchModel {
  return { points: [{ id: ORIGIN, pos: [0, 0], fixed: true }], curves: [], constraints: [], counters: {} };
}

/** A dimension is a value-carrying constraint (upstream: `is_dimension = value().is_some()`). */
export function isDimension(kind: ConstraintKind): kind is DimensionKind {
  return "value" in kind;
}

export function isAngle(kind: ConstraintKind): boolean {
  return kind.kind === "angle" || kind.kind === "line_angle";
}

/** Upstream ConstraintKind::name: the short type name for listings, glyph tooltips and errors. */
export function constraintName(kind: ConstraintKind): string {
  switch (kind.kind) {
    case "coincident":
    case "point_on_curve": return "Coincident";
    case "horizontal":
    case "horizontal_points": return "Horizontal";
    case "vertical":
    case "vertical_points": return "Vertical";
    case "point_along": return "PointAlong";
    case "midpoint": return "MidPoint";
    case "parallel": return "Parallel";
    case "perpendicular": return "Perpendicular";
    case "collinear": return "Collinear";
    case "tangent": return "Tangent";
    case "equal": return "Equal";
    case "concentric": return "Concentric";
    case "smooth": return "Smooth";
    case "symmetric": return "Symmetry";
    case "fix": return "Fix";
    case "distance": return "Distance";
    case "distance_x": return "Horizontal Distance";
    case "distance_y": return "Vertical Distance";
    case "point_line_distance": return kind.across ? "Diameter" : "Distance";
    case "length": return "Length";
    case "line_angle": return "Angle";
    case "radius": return "Radius";
    case "diameter": return "Diameter";
    case "angle": return "Angle";
    case "line_circle_distance":
    case "point_circle_distance":
    case "circle_distance": return "Distance";
    case "arc_length": return "Arc Length";
    case "pattern_point":
    case "pattern_radius": return "Pattern";
    case "offset_distance": return "Offset";
    case "radius_gap": return "Distance";
  }
}

/** The point and curve ids a constraint refers to. */
export function constraintRefs(kind: ConstraintKind): { points: string[]; curves: string[] } {
  const points: string[] = [], curves: string[] = [];
  mapConstraintRefs(kind, (p) => (points.push(p), p), (c) => (curves.push(c), c));
  return { points, curves };
}

/** A curve's end points: a line's, an arc's or an open spline's (a circle, an ellipse and a periodic spline have none). */
export function endsOf(c: SketchCurve): string[] {
  return curveEnds(c) ?? [];
}

/** The points a curve is built on. */
export function curvePoints(c: SketchCurve): string[] {
  switch (c.type) {
    case "line": return [c.start, c.end];
    case "circle": return [c.center];
    case "arc": return [c.center, c.start, c.end];
    case "spline": return [...new Set([...c.points, ...(c.handles ?? [])])];
    case "ellipse": return [c.center, c.major];
  }
}

/** A curve's two ends (start, end); none for a circle or a closed (periodic) spline. */
export function curveEnds(c: SketchCurve): [string, string] | null {
  if (c.type === "circle" || c.type === "ellipse" || (c.type === "spline" && c.periodic)) return null;
  if (c.type === "spline") return [c.points[0]!, c.points[c.points.length - 1]!];
  return [c.start, c.end];
}

/** Whether any point, curve, constraint or pattern of the sketch has id `id` (upstream id_taken). */
export function idTaken(m: SketchModel, id: string): boolean {
  return id === ORIGIN || m.points.some((p) => p.id === id) || m.curves.some((c) => c.id === id) || m.constraints.some((c) => c.id === id) || m.patterns?.some((p) => p.id === id) === true || m.groups?.some((g) => g.id === id) === true || m.wires?.some((w) => w.id === id) === true || m.wireConstraints?.some((c) => c.id === id) === true;
}

/** A new unused id with the given prefix (`l` → `l3`). Throws past the safe integers, where `n++` stops counting. */
export function fresh(m: SketchModel, prefix: string): string {
  for (let n = (m.counters[prefix] ?? 0) + 1; ; n++) {
    if (!Number.isSafeInteger(n)) throw new RangeError(`the ${prefix} id counter is out of range`);
    const id = `${prefix}${n}`;
    if (!idTaken(m, id)) {
      m.counters[prefix] = n;
      return id;
    }
  }
}

function checkSize(m: SketchModel): void {
  if (m.points.length + m.curves.length + m.constraints.length >= MAX_ENTITIES) throw new RangeError(`a sketch holds at most ${MAX_ENTITIES} entities`);
}

export function addPoint(m: SketchModel, pos: Vec2, id?: string, fixed = false): SketchPoint {
  checkSize(m);
  const pid = id ?? fresh(m, "p");
  if (id !== undefined && idTaken(m, id)) throw new RangeError(`sketch id ${id} is taken`);
  const p: SketchPoint = { id: pid, pos: [pos[0], pos[1]], fixed };
  m.points.push(p);
  return p;
}

/** A curve's own point `<curve>.<role>` (a fresh `p` id when that name is taken). */
function ownPoint(m: SketchModel, curve: string, role: string, pos: Vec2): SketchPoint {
  const id = `${curve}.${role}`;
  return addPoint(m, pos, idTaken(m, id) ? undefined : id);
}

function curveId(m: SketchModel, prefix: string, id?: string): string {
  if (id === undefined) return fresh(m, prefix);
  if (!id) throw new RangeError("empty id");
  if (idTaken(m, id)) throw new RangeError(`sketch id ${id} is taken`);
  return id;
}

/** A line between existing points. */
export function addLine(m: SketchModel, start: string, end: string, construction = false, id?: string): SketchLine {
  checkSize(m);
  if (start === end) throw new RangeError("a line needs two distinct points");
  pointById(m, start), pointById(m, end);
  const l: SketchLine = { id: curveId(m, "l", id), type: "line", start, end, construction };
  m.curves.push(l);
  return l;
}

/** Whether `c` is a line without ends. */
export const isEndless = (c: SketchCurve): boolean => c.type === "line" && c.lineType === "infinite";

/** Refuses an endless line where a command works on a curve's ends or its length; `why` says which it lacks. */
export function refuseEndless(m: SketchModel, ids: readonly string[], why: string): void {
  const c = m.curves.find((x) => ids.includes(x.id) && isEndless(x));
  if (c) throw new RangeError(`\`${c.id}\` is an infinite line: ${why} (sketch.line_type makes it a construction line that ends at its points)`);
}

/** Makes a curve construction geometry or drawn: drawn, a line is no centerline and has ends; construction, it is no
 *  centerline, and an endless line stays one (upstream sketch.construction). */
export function setConstruction(c: SketchCurve, to: boolean): void {
  c.construction = to;
  if (c.type === "line" && (c.lineType === "centerline" || (!to && c.lineType))) delete c.lineType;
}

/** A line from `a` to `b`, each an existing point or a position for the line's own new point (upstream add_line). */
export function addLineAt(m: SketchModel, a: PointArg, b: PointArg, id?: string): SketchLine {
  checkSize(m);
  const lid = curveId(m, "l", id);
  const pa = a.ref ?? ownPoint(m, lid, "start", a.pos).id;
  const pb = b.ref !== undefined && b.ref !== pa ? b.ref : ownPoint(m, lid, "end", b.pos).id;
  const l: SketchLine = { id: lid, type: "line", start: pa, end: pb, construction: false };
  m.curves.push(l);
  return l;
}

export function addCircle(m: SketchModel, center: PointArg, r: number, id?: string): SketchCircle {
  checkSize(m);
  if (!radiusInRange(r)) throw new RangeError(`radius ${r} out of range`);
  const cid = curveId(m, "c", id);
  const c: SketchCircle = { id: cid, type: "circle", center: center.ref ?? ownPoint(m, cid, "center", center.pos).id, r, construction: false };
  m.curves.push(c);
  return c;
}

/** Counter-clockwise arc about `center` from `start` to `end`; a new end point is projected onto the circle through `start`. */
export function addArc(m: SketchModel, center: PointArg, start: PointArg, end: PointArg, reversed = false, id?: string): SketchArc {
  checkSize(m);
  // Math.sqrt, not Math.hypot (dist): the end placed here is recorded to the last bit, which Math.hypot may round
  // differently between JavaScript engines (curves.ts len).
  const r = Math.sqrt((start.pos[0] - center.pos[0]) ** 2 + (start.pos[1] - center.pos[1]) ** 2);
  if (!radiusInRange(r)) throw new RangeError("degenerate arc");
  const d = sub(end.pos, center.pos), len = Math.sqrt(d[0] * d[0] + d[1] * d[1]);
  if (!(len > 1e-12)) throw new RangeError("degenerate arc");
  const endPos: Vec2 = end.ref !== undefined ? end.pos : [center.pos[0] + (d[0] / len) * r, center.pos[1] + (d[1] / len) * r];
  const aid = curveId(m, "a", id);
  const c = center.ref ?? ownPoint(m, aid, "center", center.pos).id;
  const s = start.ref ?? ownPoint(m, aid, "start", start.pos).id;
  const e = end.ref !== undefined && end.ref !== s ? end.ref : ownPoint(m, aid, "end", endPos).id;
  const a: SketchArc = { id: aid, type: "arc", center: c, start: s, end: e, reversed, construction: false };
  m.curves.push(a);
  return a;
}

/** A spline over `points` (upstream sketch_create.rs spline): each an existing point or a position for a new point of
 *  its own (`<id>.start`, `<id>.p<i>`, `<id>.end`); a periodic one closes on its first point. Checked as upstream's
 *  add_curve checks it (spline.ts checkSpline). */
export function addSpline(m: SketchModel, points: readonly PointArg[], control: boolean, degree: number, periodic: boolean, id?: string, weights?: readonly number[]): SketchSpline {
  checkSize(m);
  const sid = curveId(m, "s", id);
  const n = points.length;
  const ids = points.map((a, i) => a.ref ?? ownPoint(m, sid, i === 0 ? "start" : i === n - 1 && !periodic ? "end" : `p${i}`, a.pos).id);
  if (periodic && ids[0] !== ids[n - 1]) ids.push(ids[0]!);
  const s: SketchSpline = { id: sid, type: "spline", points: ids, control, degree, periodic, ...(weights ? { weights: [...weights] } : {}), construction: false };
  checkSpline(m, s);
  m.curves.push(s);
  return s;
}

/** An ellipse about `center` through the end of its major axis `major`, `r` across it (upstream add_curve's checks:
 *  the ends differ, the radius in range); its own points are `<id>.center` and `<id>.major`. */
export function addEllipse(m: SketchModel, center: PointArg, major: PointArg, r: number, id?: string): SketchEllipse {
  checkSize(m);
  if (!radiusInRange(r) || dist(center.pos, major.pos) < 1e-9) throw new RangeError("degenerate ellipse");
  const eid = curveId(m, "e", id);
  const c = center.ref ?? ownPoint(m, eid, "center", center.pos).id;
  const mj = major.ref !== undefined && major.ref !== c ? major.ref : ownPoint(m, eid, "major", major.pos).id;
  const e: SketchEllipse = { id: eid, type: "ellipse", center: c, major: mj, r, construction: false };
  m.curves.push(e);
  return e;
}

/** Curve `c` under a new id, its points renamed by `point`. */
export function renameCurve(c: SketchCurve, id: string, point: (p: string) => string): SketchCurve {
  switch (c.type) {
    case "line": return { ...c, id, start: point(c.start), end: point(c.end) };
    case "circle": return { ...c, id, center: point(c.center) };
    case "arc": return { ...c, id, center: point(c.center), start: point(c.start), end: point(c.end) };
    case "spline": return { ...c, id, points: c.points.map(point), ...(c.handles ? { handles: c.handles.map(point) } : {}) };
    case "ellipse": return { ...c, id, center: point(c.center), major: point(c.major) };
  }
}

/** A curve as a step recorded it (sketchops.ts SketchDecision), under its own id and on its own points. */
export function placeCurve(m: SketchModel, c: SketchCurve): void {
  checkSize(m);
  curveId(m, c.id[0]!, c.id);
  for (const p of curvePoints(c)) pointById(m, p);
  if ((c.type === "circle" || c.type === "ellipse") && !radiusInRange(c.r)) throw new RangeError(`radius ${c.r} out of range`);
  if (c.type === "spline") checkSpline(m, c);
  if (c.type === "ellipse" && dist(pointById(m, c.center).pos, pointById(m, c.major).pos) < 1e-9) throw new RangeError("degenerate ellipse");
  m.curves.push(structuredClone(c));
}

/** A constraint as a step recorded it, under its own id; checked as a new one is. */
export function placeConstraint(m: SketchModel, c: SketchConstraint): void {
  checkSize(m);
  validate(m, c.kind);
  if (idTaken(m, c.id)) throw new RangeError(`sketch id ${c.id} is taken`);
  m.constraints.push(structuredClone(c));
}

/** A constraint kind with its point and curve ids passed through `point` and `curve`. */
export function mapConstraintRefs(kind: ConstraintKind, point: (id: string) => string, curve: (id: string) => string): ConstraintKind {
  switch (kind.kind) {
    case "horizontal":
    case "vertical":
    case "length":
    case "line_angle":
    case "radius":
    case "diameter":
    case "arc_length": return { ...kind, curve: curve(kind.curve) };
    case "offset_distance": return { ...kind, curve: curve(kind.curve) };
    case "horizontal_points":
    case "vertical_points":
    case "coincident":
    case "distance":
    case "distance_x":
    case "distance_y": return { ...kind, a: point(kind.a), b: point(kind.b) };
    case "point_on_curve":
    case "point_along":
    case "midpoint":
    case "point_line_distance":
    case "point_circle_distance": return { ...kind, point: point(kind.point), curve: curve(kind.curve) };
    case "parallel":
    case "perpendicular":
    case "collinear":
    case "tangent":
    case "equal":
    case "concentric":
    case "smooth":
    case "radius_gap":
    case "angle":
    case "line_circle_distance":
    case "circle_distance": return { ...kind, a: curve(kind.a), b: curve(kind.b) };
    case "symmetric": return { ...kind, a: point(kind.a), b: point(kind.b), curve: curve(kind.curve) };
    case "fix": return { ...kind, point: point(kind.point) };
    case "pattern_point": {
      // A recorded relation from a log written by hand may carry anything here: validate names the rule.
      if (!Array.isArray(kind.directions) || !kind.directions.every((d) => d === null || (Array.isArray(d) && typeof d[0] === "string"))) throw new RangeError("a pattern direction must be [line, [along, across]]");
      return { ...kind, p: point(kind.p), q: point(kind.q), center: kind.center === null ? null : point(kind.center), directions: kind.directions.map((d) => (d ? [curve(d[0]), d[1]] as const : null)) };
    }
    case "pattern_radius": return { ...kind, a: curve(kind.a), b: curve(kind.b) };
    default:
      // A recorded constraint from a log written by hand may name any kind.
      throw new RangeError(`unknown constraint kind ${JSON.stringify((kind as { kind?: unknown }).kind)}`);
  }
}

export function addConstraint(m: SketchModel, kind: ConstraintKind, driven = false, textAt?: Vec2): SketchConstraint {
  checkSize(m);
  validate(m, kind);
  const c: SketchConstraint = { id: fresh(m, "k"), kind, driven, ...(textAt ? { textAt } : {}) };
  m.constraints.push(c);
  return c;
}

/** Check ids and entity kinds of a constraint (upstream Sketch::validate). */
export function validate(m: SketchModel, k: ConstraintKind): void {
  const { points, curves } = constraintRefs(k);
  for (const p of points) pointById(m, p);
  for (const c of curves) curveById(m, c);
  const type = (id: string) => curveById(m, id).type;
  const line = (id: string, what: string) => {
    if (type(id) !== "line") throw new RangeError(`${what} ${id} must be a line`);
  };
  const round = (id: string, what: string) => {
    if (type(id) === "line" || type(id) === "spline") throw new RangeError(`${what} ${id} must be ${k.kind === "concentric" ? "a circle, an arc or an ellipse" : "a circle or an arc"}`);
  };
  const refused = splineRefusal(m, k) ?? ellipseRefusal(m, k) ?? smoothRefusal(m, k);
  if (refused) throw new RangeError(refused);
  switch (k.kind) {
    case "horizontal":
    case "vertical":
    case "length":
    case "line_angle": line(k.curve, "curve"); break;
    case "midpoint": line(k.curve, "curve"); break;
    case "symmetric": line(k.curve, "line"); if (k.a === k.b) throw new RangeError("choose two distinct points"); break;
    case "point_line_distance": line(k.curve, "curve"); break;
    case "parallel":
    case "perpendicular":
    case "collinear":
    case "angle": line(k.a, "a"); line(k.b, "b"); if (k.a === k.b) throw new RangeError("choose two distinct lines"); break;
    case "concentric":
    case "radius_gap": round(k.a, "a"); round(k.b, "b"); if (k.a === k.b) throw new RangeError("choose two distinct curves"); break;
    case "radius":
    case "diameter":
    case "point_circle_distance": round(k.curve, "curve"); break;
    case "line_circle_distance": line(k.a, "a"); round(k.b, "b"); break;
    case "circle_distance": round(k.a, "a"); round(k.b, "b"); if (k.a === k.b) throw new RangeError("choose two distinct curves"); break;
    case "arc_length": if (type(k.curve) !== "arc") throw new RangeError(`curve ${k.curve} must be an arc`); break;
    case "equal": if ((type(k.a) === "line") !== (type(k.b) === "line")) throw new RangeError("equal needs two lines or two circles/arcs"); if (k.a === k.b) throw new RangeError("choose two distinct curves"); break;
    case "tangent": if (type(k.a) === "line" && type(k.b) === "line") throw new RangeError("tangent needs a curve that is not straight: two lines take Parallel or Collinear"); if (k.a === k.b) throw new RangeError("choose two distinct curves"); break;
    case "coincident":
    case "horizontal_points":
    case "vertical_points":
    case "distance":
    case "distance_x":
    case "distance_y": if (k.a === k.b) throw new RangeError("choose two distinct points"); break;
    case "point_along":
      if (!(k.at >= 0 && k.at <= 1)) throw new RangeError("a share of a curve's length is between 0 and 1");
      if (curvePoints(curveById(m, k.curve)).includes(k.point)) throw new RangeError(`${k.point} is a point of ${k.curve}`);
      break;
    case "point_on_curve": if (curvePoints(curveById(m, k.curve)).includes(k.point)) throw new RangeError(`${k.point} is a point of ${k.curve}`); break;
    case "fix": if (!(Array.isArray(k.at) && k.at.length === 2 && k.at.every(Number.isFinite))) throw new RangeError(`a fix needs the position it holds ${k.point} at`); break;
    case "pattern_point":
    case "pattern_radius": validatePatternConstraint(m, k); break;
  }
  if (isDimension(k) && !(Number.isFinite(k.value) && (k.kind === "angle" ? k.value > 0 && k.value < Math.PI : k.kind === "line_angle" ? Math.abs(k.value) <= 2 * Math.PI : k.value >= 0))) {
    throw new RangeError(k.kind === "angle" ? "an angle must lie between 0 and 180 degrees" : k.kind === "line_angle" ? "a line angle must lie between -360 and 360 degrees" : "a dimension must be a non-negative length");
  }
}

export function pointById(m: SketchModel, id: string): SketchPoint {
  const p = m.points.find((x) => x.id === id);
  if (!p) throw new RangeError(`no sketch point ${id}`);
  return p;
}

export function curveById(m: SketchModel, id: string): SketchCurve {
  const c = m.curves.find((x) => x.id === id);
  if (!c) throw new RangeError(`no sketch curve ${id}`);
  return c;
}

/** A point reference: a point id, or `<curve>.start`, `.end`, `.center` (a reversed arc swaps start and end). */
export function resolvePoint(m: SketchModel, ref: string): string | null {
  if (m.points.some((p) => p.id === ref)) return ref;
  const dot = ref.lastIndexOf(".");
  if (dot < 0) return null;
  const c = m.curves.find((x) => x.id === ref.slice(0, dot));
  return c ? (curveRolePoint(c, ref.slice(dot + 1)) ?? null) : null;
}

/** The point curve `c`'s role names (`start`, `end`, `center`; a reversed arc swaps start and end), by the role alone. */
export function curveRolePoint(c: SketchCurve, role: string): string | undefined {
  if (c.type === "arc" && c.reversed) role = role === "start" ? "end" : role === "end" ? "start" : role;
  if (c.type === "ellipse") return role === "center" ? c.center : role === "major" ? c.major : undefined;
  if (c.type === "spline") {
    const ends = curveEnds(c);
    return ends && role === "start" ? ends[0] : ends && role === "end" ? ends[1] : undefined;
  }
  if (role === "center") return c.type === "line" ? undefined : c.center;
  if (c.type === "circle") return undefined;
  return role === "start" ? c.start : role === "end" ? c.end : undefined;
}

/** A point argument as drawing commands take it: a new point at `pos`, or the existing point `ref` (at `pos`). */
export interface PointArg {
  readonly pos: Vec2;
  readonly ref?: string;
}

/** Radius of a circle or arc; an ellipse's radius across (its radius as a radius dimension holds it, upstream). */
export function radiusOf(m: SketchModel, c: SketchCurve): number {
  if (c.type === "circle" || c.type === "ellipse") return c.r;
  if (c.type === "arc") return dist(pointById(m, c.center).pos, pointById(m, c.start).pos);
  throw new RangeError(`${c.id} is not round`);
}

/** An ellipse's size: the smaller of its radius across and its major half-axis (either at zero leaves no ellipse). */
export function ellipseSize(m: SketchModel, e: SketchEllipse): number {
  return Math.min(e.r, dist(pointById(m, e.center).pos, pointById(m, e.major).pos));
}

export function centerOf(m: SketchModel, c: SketchCurve): Vec2 {
  if (c.type === "line" || c.type === "spline" || c.type === "ellipse") throw new RangeError(`${c.id} is not round`);
  return pointById(m, c.center).pos;
}

/** A line's end positions. */
export function lineEnds(m: SketchModel, c: SketchCurve): [Vec2, Vec2] {
  if (c.type !== "line") throw new RangeError(`${c.id} is not a line`);
  return [pointById(m, c.start).pos, pointById(m, c.end).pos];
}

/** An arc's start and end angles (radians, end > start, so the arc runs counter-clockwise from start to end). */
export function arcAngles(m: SketchModel, a: SketchArc): [number, number] {
  return arcAnglesAt(pointById(m, a.center).pos, pointById(m, a.start).pos, pointById(m, a.end).pos);
}

/** arcAngles from the centre, start and end positions. */
export function arcAnglesAt(c: Vec2, s: Vec2, e: Vec2): [number, number] {
  const a0 = Math.atan2(s[1] - c[1], s[0] - c[0]);
  let a1 = Math.atan2(e[1] - c[1], e[0] - c[0]);
  while (a1 <= a0 + 1e-12) a1 += 2 * Math.PI;
  return [a0, a1];
}

/** The nearest point of a curve to `q`. */
export function projectOnCurve(m: SketchModel, c: SketchCurve, q: Vec2): Vec2 {
  if (c.type === "spline") return nearestOnSpline(m, c, q);
  if (c.type === "ellipse") return nearestOnEllipse(m, c, q);
  if (c.type === "line") {
    const [a, b] = lineEnds(m, c);
    const t = along(a, b, q, 0);
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  }
  const ctr = centerOf(m, c), r = radiusOf(m, c);
  let t = Math.atan2(q[1] - ctr[1], q[0] - ctr[0]);
  if (c.type === "arc") {
    const [a0, a1] = arcAngles(m, c);
    while (t < a0) t += 2 * Math.PI;
    if (t > a1) {
      // Off the arc: the nearer end.
      const s = pointById(m, c.start).pos, e = pointById(m, c.end).pos;
      return dist(q, s) <= dist(q, e) ? s : e;
    }
  }
  return [ctr[0] + r * Math.cos(t), ctr[1] + r * Math.sin(t)];
}

/** A point a merge may not take away or merge into (upstream point_is_protected): the origin, a fixed or linked point,
 *  a point of linked geometry or of an offset's copy, and a point a fix or a pattern holds. A merge into or away from one
 *  would lose what holds it: it gets a Coincident instead. */
export function pointIsProtected(m: SketchModel, id: string): boolean {
  if (id === ORIGIN) return true;
  const p = m.points.find((q) => q.id === id);
  if (!p || p.fixed || p.link !== undefined) return true;
  const offsetCurves = new Set((m.offsets ?? []).flatMap((o) => [...o.outputs, ...(o.roles ?? []).map((r) => r.output)]));
  if (m.curves.some((c) => (c.link !== undefined || offsetCurves.has(c.id)) && curvePoints(c).includes(id))) return true;
  if ((m.offsets ?? []).some((o) => (o.roles ?? []).some((r) => r.start === id || r.end === id))) return true;
  if ((m.patterns ?? []).some((x) => x.entities.includes(id) || (x.kind.type === "circular" && x.kind.center === id) || x.instances.some((i) => i.points.some(([a, b]) => a === id || b === id)))) return true;
  // A group holds its points, and its axis's, by their ids.
  if (m.groups?.some((g) => g.points.some(([q]) => q === id) || curvePoints(curveById(m, g.axis)).includes(id))) return true;
  return m.constraints.some((c) => (c.kind.kind === "fix" && c.kind.point === id) || (c.kind.kind === "pattern_point" && (c.kind.p === id || c.kind.q === id || c.kind.center === id)));
}

/** Whether point `remove` may be merged into point `survive` (upstream can_merge_points): two points, neither protected,
 *  no curve built on both (it would collapse) and no constraint but a Coincident naming both. */
export function canMergePoints(m: SketchModel, survive: string, remove: string): boolean {
  if (survive === remove || !m.points.some((q) => q.id === survive) || !m.points.some((q) => q.id === remove)) return false;
  if (pointIsProtected(m, survive) || pointIsProtected(m, remove)) return false;
  if (m.curves.some((c) => curvePoints(c).includes(survive) && curvePoints(c).includes(remove))) return false;
  return !m.constraints.some((c) => {
    if (c.kind.kind === "coincident") return false;
    const { points } = constraintRefs(c.kind);
    return points.includes(survive) && points.includes(remove);
  });
}

/** A merge a drawing made (connectPoints): its new point `point`, drawn at `pos`, became the existing point `into`; the
 *  curves and constraints that named it now name `into`. A replay takes the merge back and makes it again on the sketch
 *  as it then stands (sketchops.ts applyDecision). */
export interface PointMerge {
  readonly point: string;
  /** Where among the points the step made it was made: a replay draws it again there, so the sketch's points stand in
   *  the order they would without the merge. */
  readonly index: number;
  readonly into: string;
  readonly pos: Vec2;
  readonly curves: readonly string[];
  readonly constraints: readonly string[];
}

/** Merges point `remove` into point `survive` (upstream merge_points): the curves and constraints on `remove` move to
 *  `survive`, a Coincident left between a point and itself goes, so does a second Coincident of one pair, and `remove`
 *  goes. Returns the curves and constraints it moved, or null when the merge is not allowed (canMergePoints). */
export function mergePoints(m: SketchModel, survive: string, remove: string): { curves: string[]; constraints: string[] } | null {
  if (!canMergePoints(m, survive, remove)) return null;
  const to = (x: string) => (x === remove ? survive : x);
  const curves: string[] = [], constraints: string[] = [];
  m.curves = m.curves.map((c) => {
    if (!curvePoints(c).includes(remove)) return c;
    curves.push(c.id);
    return renameCurve(c, c.id, to);
  });
  const pairs = new Set<string>();
  m.constraints = m.constraints.flatMap((c) => {
    const named = constraintRefs(c.kind).points.includes(remove);
    const k = named ? { ...c, kind: mapConstraintRefs(c.kind, to, (x) => x) } : c;
    if (k.kind.kind === "coincident") {
      if (k.kind.a === k.kind.b) return [];
      const pair = [k.kind.a, k.kind.b].sort().join("\u0000");
      if (pairs.has(pair)) return [];
      pairs.add(pair);
    }
    if (named) constraints.push(k.id);
    return [k];
  });
  m.points = m.points.filter((q) => q.id !== remove);
  return { curves, constraints };
}

/** New points from index `first` on that land on an existing point (the origin included) are merged into it when both
 *  are plain points, else tied to it by a Coincident, as when a click snaps there (upstream connect_points_keeping;
 *  `connect: false` skips it). Each joins the oldest point there; the newest is joined first, as upstream. Returns the
 *  ties it added and the merges it made, in the order it made them. */
export function connectPoints(m: SketchModel, first: number): { ties: string[]; merged: PointMerge[] } {
  const old = m.points.slice(0, first);
  const hits: [string, SketchPoint, number][] = [];
  m.points.slice(first).forEach((q, i) => {
    const hit = old.find((o) => dist(o.pos, q.pos) < CONNECT_TOL);
    if (hit) hits.push([hit.id, q, i]);
  });
  const ties: string[] = [], merged: PointMerge[] = [];
  for (const [o, q, index] of hits.reverse()) {
    const moved = mergePoints(m, o, q.id);
    if (moved) merged.push({ point: q.id, index, into: o, pos: [q.pos[0], q.pos[1]], ...moved });
    else ties.push(addConstraint(m, { kind: "coincident", a: o, b: q.id }).id);
  }
  return { ties: ties.reverse(), merged };
}

/** Upstream drop_implied_axes: a horizontal/vertical a drawing added is dropped when another constraint already
 *  implies it (a rectangle drawn onto another's side shares that side through two coincident corners). */
export function dropImpliedAxes(m: SketchModel, cons: string[]): string[] {
  const groups = coincidentGroups(m);
  const root = (p: string) => groups.get(p) ?? p;
  const implied = (id: string): boolean => {
    const c = m.constraints.find((x) => x.id === id);
    if (!c || (c.kind.kind !== "horizontal" && c.kind.kind !== "vertical")) return false;
    const horizontal = c.kind.kind === "horizontal";
    const l = curveById(m, c.kind.curve) as SketchLine;
    const [ra, rb] = [root(l.start), root(l.end)];
    return m.constraints.some((o) => {
      if (o.id === id) return false;
      let ends: [string, string] | null = null;
      if ((horizontal && o.kind.kind === "horizontal") || (!horizontal && o.kind.kind === "vertical")) {
        if (o.kind.curve === l.id) return false;
        const ol = m.curves.find((x) => x.id === (o.kind as { curve: string }).curve);
        if (ol?.type === "line") ends = [ol.start, ol.end];
      } else if ((horizontal && o.kind.kind === "horizontal_points") || (!horizontal && o.kind.kind === "vertical_points")) {
        ends = [o.kind.a, o.kind.b];
      }
      if (!ends) return false;
      const [rp, rq] = [root(ends[0]), root(ends[1])];
      return rp !== rq && ((rp === ra && rq === rb) || (rp === rb && rq === ra));
    });
  };
  const dropped = new Set(cons.filter(implied));
  m.constraints = m.constraints.filter((c) => !dropped.has(c.id));
  return cons.filter((id) => !dropped.has(id));
}

/** Coincident points as one: each point id → its group's representative. */
export function coincidentGroups(m: SketchModel): Map<string, string> {
  const parent = new Map<string, string>();
  const find = (p: string): string => {
    let r = p;
    while (parent.has(r) && parent.get(r) !== r) r = parent.get(r)!;
    return r;
  };
  for (const c of m.constraints) {
    if (c.kind.kind !== "coincident") continue;
    const a = find(c.kind.a), b = find(c.kind.b);
    if (a !== b) parent.set(a, b);
  }
  const out = new Map<string, string>();
  for (const p of m.points) out.set(p.id, find(p.id));
  return out;
}

/** `sketch.rectangle.two_point`: four points, four lines closing the loop, horizontal/vertical constraints on the
 *  sides, then coincident ties to existing points the corners land on. Shared corner points make the loop closed.
 *  Returns the ids it created, in upstream's `created` shape. */
export function rectangleTwoPoint(m: SketchModel, p0: Vec2, p1: Vec2, connect = true): Created & { merged: PointMerge[] } {
  const [x0, y0] = p0, [x1, y1] = p1;
  if (x0 === x1 || y0 === y1) throw new RangeError("rectangle corners must differ in both x and y");
  const first = m.points.length;
  const a = addPoint(m, [x0, y0]), b = addPoint(m, [x1, y0]), c = addPoint(m, [x1, y1]), d = addPoint(m, [x0, y1]);
  const l1 = addLine(m, a.id, b.id), l2 = addLine(m, b.id, c.id), l3 = addLine(m, c.id, d.id), l4 = addLine(m, d.id, a.id);
  let cs = [
    addConstraint(m, { kind: "horizontal", curve: l1.id }).id,
    addConstraint(m, { kind: "vertical", curve: l2.id }).id,
    addConstraint(m, { kind: "horizontal", curve: l3.id }).id,
    addConstraint(m, { kind: "vertical", curve: l4.id }).id,
  ];
  const joined = connect ? connectPoints(m, first) : { ties: [], merged: [] };
  cs.push(...joined.ties);
  cs = dropImpliedAxes(m, cs);
  const kept = new Set(m.points.map((q) => q.id));
  return { points: [a.id, b.id, c.id, d.id].filter((id) => kept.has(id)), curves: [l1.id, l2.id, l3.id, l4.id], constraints: cs, dimensions: [], merged: joined.merged };
}

/** What a step added to a sketch: the ids `after` has and `before` did not, in creation order. */
export function createdBetween(before: SketchIds, after: SketchModel): Created {
  const old = new Set([...before.points, ...before.curves, ...before.constraints, ...(before.wires ?? []), ...(before.wireConstraints ?? [])].map((x) => x.id));
  const fresh = <T extends { id: string }>(xs: readonly T[]) => xs.filter((x) => !old.has(x.id));
  const cons = fresh(after.constraints);
  const wires = fresh(after.wires ?? []).map((w) => w.id);
  return {
    points: fresh(after.points).map((p) => p.id),
    curves: fresh(after.curves).map((c) => c.id),
    constraints: [...cons.filter((c) => !isDimension(c.kind)).map((c) => c.id), ...fresh(after.wireConstraints ?? []).map((c) => c.id)],
    dimensions: cons.filter((c) => isDimension(c.kind)).map((c) => c.id),
    ...(wires.length ? { wires } : {}),
  };
}

/** What a sketch held before an edit, for createdBetween. */
export interface SketchIds {
  readonly points: readonly { id: string }[];
  readonly curves: readonly { id: string }[];
  readonly constraints: readonly { id: string }[];
  readonly wires?: readonly { id: string }[];
  readonly wireConstraints?: readonly { id: string }[];
}

/** The ids a sketch holds now, for createdBetween after an edit. */
export function sketchIds(m: SketchModel): SketchIds {
  return { points: [...m.points], curves: [...m.curves], constraints: [...m.constraints], wires: [...(m.wires ?? [])], wireConstraints: [...(m.wireConstraints ?? [])] };
}

/** Circle through three points (upstream circumcircle); null when they are collinear, or its centre or radius is not
 *  finite or the radius is out of range (radiusInRange). */
export function circumcircle(a: Vec2, b: Vec2, c: Vec2): { center: Vec2; r: number } | null {
  const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
  if (Math.abs(d) < 1e-12) return null;
  const a2 = a[0] ** 2 + a[1] ** 2, b2 = b[0] ** 2 + b[1] ** 2, c2 = c[0] ** 2 + c[1] ** 2;
  const ux = (a2 * (b[1] - c[1]) + b2 * (c[1] - a[1]) + c2 * (a[1] - b[1])) / d;
  const uy = (a2 * (c[0] - b[0]) + b2 * (a[0] - c[0]) + c2 * (b[0] - a[0])) / d;
  const center: Vec2 = [ux, uy];
  const r = dist(center, a);
  return Number.isFinite(ux) && Number.isFinite(uy) && radiusInRange(r) ? { center, r } : null;
}

/** Upstream scaled_for_first_dimension: the whole sketch scaled by `factor`, when nothing in it fixes a size yet (no
 *  driving length dimension, nothing fixed but the origin) and its curves are one drawing (#3786): shapes nothing joins
 *  keep their size, and the dimension sizes only its own. It scales about the sketch origin when `aboutOrigin` asks (the
 *  behaviour before #11043) or the drawing is tied to the origin (the origin is one of its points, through a curve or a
 *  driving constraint, or a driving constraint holds something to the origin; NuoCAD has no projected sketch axes to tie
 *  it otherwise); else about the middle of the box around the drawing's points, so a shape drawn away from the origin
 *  keeps its place and only changes size (#11043), and about the origin too when that middle is out of the modelling
 *  range. Null when it may not scale, also when a scaled point or radius would leave the modelling range (upstream
 *  in_range and radius_in_range, at NuoCAD's bound). */
export function scaledForFirstDimension(m: SketchModel, factor: number, aboutOrigin: boolean): SketchModel | null {
  if (!(Number.isFinite(factor) && factor >= 1e-6 && factor <= 1e6)) return null;
  // A group keeps the size it was captured with.
  if (m.groups?.length) return null;
  // A pattern sizes the sketch too (upstream has_size): scaling would move the copies off the spacing it holds.
  const sizes = (m.patterns?.length ?? 0) > 0 || m.constraints.some((c) => c.kind.kind === "fix" || c.kind.kind === "pattern_point" || c.kind.kind === "pattern_radius" || (isDimension(c.kind) && !isAngle(c.kind) && !c.driven));
  const { find, roots } = drawingOf(m);
  if (sizes || m.points.some((p) => p.fixed && p.id !== ORIGIN) || roots.size > 1) return null;
  const [root] = roots;
  const heldToOrigin = () => m.constraints.some((c) => !c.driven && constraintRefs(c.kind).points.includes(ORIGIN));
  let about: Vec2 = [0, 0];
  if (!aboutOrigin && root !== undefined && find(ORIGIN) !== root && !heldToOrigin()) {
    let lo: Vec2 = [Infinity, Infinity], hi: Vec2 = [-Infinity, -Infinity];
    for (const p of m.points) {
      if (p.fixed || find(p.id) !== root) continue;
      lo = [Math.min(lo[0], p.pos[0]), Math.min(lo[1], p.pos[1])];
      hi = [Math.max(hi[0], p.pos[0]), Math.max(hi[1], p.pos[1])];
    }
    const mid: Vec2 = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2];
    if (mid.every((x) => Number.isFinite(x) && Math.abs(x) <= MODEL_RANGE_MM)) about = mid;
  }
  const out = structuredClone(m);
  for (const p of out.points) if (!p.fixed) p.pos = [about[0] + (p.pos[0] - about[0]) * factor, about[1] + (p.pos[1] - about[1]) * factor];
  for (const c of out.curves) if (c.type === "circle" || c.type === "ellipse") c.r *= factor;
  // Dimension texts keep their places relative to what they measure (upstream scaled_for_first_dimension).
  const scale = (t: Vec2): Vec2 => [about[0] + (t[0] - about[0]) * factor, about[1] + (t[1] - about[1]) * factor];
  out.constraints = out.constraints.map((c) => (c.textAt ? { ...c, textAt: scale(c.textAt) } : c));
  const inRange = out.points.every((p) => p.pos.every((x) => Number.isFinite(x) && Math.abs(x) <= MODEL_RANGE_MM));
  return inRange && out.curves.every((c) => (c.type !== "circle" && c.type !== "ellipse") || radiusInRange(c.r)) ? out : null;
}

/** Upstream lone_circle_for (#11438): a radius or diameter as the first dimension of a sketch whose only curve is a circle
 *  does not scale the sketch: it cannot distort the circle, so scaling would only move its centre. */
export function sizesLoneCircle(m: SketchModel, k: DimensionKind): boolean {
  return (k.kind === "radius" || k.kind === "diameter") && m.curves.length === 1 && m.curves[0]!.type === "circle";
}

/** The sketch's drawings: curves and driving constraints join the points they are built on or refer to (a constraint on
 *  a curve, its points), and the origin is a point like any other. `roots` holds one point per drawing that has a curve;
 *  `find` names the drawing a point belongs to. */
function drawingOf(m: SketchModel): { find: (p: string) => string; roots: Set<string> } {
  const parent = new Map<string, string>();
  const find = (p: string): string => {
    let r = p;
    while (parent.has(r) && parent.get(r) !== r) r = parent.get(r)!;
    parent.set(p, r);
    return r;
  };
  const join = (ids: readonly string[]) => {
    for (let i = 1; i < ids.length; i++) parent.set(find(ids[i]!), find(ids[0]!));
  };
  const byId = new Map(m.curves.map((c) => [c.id, c]));
  for (const c of m.curves) join(curvePoints(c));
  for (const c of m.constraints) {
    if (c.driven) continue;
    const r = constraintRefs(c.kind);
    join([...r.points, ...r.curves.flatMap((id) => (byId.has(id) ? curvePoints(byId.get(id)!) : []))]);
  }
  return { find, roots: new Set(m.curves.map((c) => find(curvePoints(c)[0]!))) };
}

/** What a dimension measures on the sketch as it is (mm, radians for angles; upstream measure_dimension). */
export function measureDimension(m: SketchModel, k: DimensionKind): number {
  const at = (p: string) => pointById(m, p).pos;
  const dir = (id: string): Vec2 => {
    const [a, b] = lineEnds(m, curveById(m, id));
    return [b[0] - a[0], b[1] - a[1]];
  };
  switch (k.kind) {
    case "distance": return dist(at(k.a), at(k.b));
    case "distance_x": return Math.abs(at(k.b)[0] - at(k.a)[0]);
    case "distance_y": return Math.abs(at(k.b)[1] - at(k.a)[1]);
    case "point_line_distance": {
      const [a, b] = lineEnds(m, curveById(m, k.curve)), q = at(k.point);
      return ((k.across ? 2 : 1) * Math.abs((b[0] - a[0]) * (q[1] - a[1]) - (b[1] - a[1]) * (q[0] - a[0]))) / dist(a, b);
    }
    case "length": {
      const [a, b] = lineEnds(m, curveById(m, k.curve));
      return dist(a, b);
    }
    case "line_angle": {
      const d = dir(k.curve);
      return Math.atan2(d[1], d[0]);
    }
    // On an ellipse, a radius holds its minor radius (upstream).
    case "radius": return radiusOf(m, curveById(m, k.curve));
    case "diameter": return 2 * radiusOf(m, curveById(m, k.curve));
    case "radius_gap": return Math.abs(radiusOf(m, curveById(m, k.b)) - radiusOf(m, curveById(m, k.a)));
    case "offset_distance": return Math.abs(m.offsets?.find((o) => o.outputs.includes(k.curve))?.distance ?? k.value);
    case "angle": {
      const da = dir(k.a), d = dir(k.b), db: Vec2 = k.flip ? [-d[0], -d[1]] : d;
      const t = Math.atan2(da[0] * db[1] - da[1] * db[0], da[0] * db[0] + da[1] * db[1]);
      return t < 0 ? t + 2 * Math.PI : t;
    }
    case "line_circle_distance": {
      const [a, b] = lineEnds(m, curveById(m, k.a)), c = curveById(m, k.b), q = centerOf(m, c);
      const off = Math.abs((b[0] - a[0]) * (q[1] - a[1]) - (b[1] - a[1]) * (q[0] - a[0])) / dist(a, b), r = radiusOf(m, c);
      return k.far ? off + r : k.inside ? r - off : off - r;
    }
    case "point_circle_distance": {
      const c = curveById(m, k.curve), d = apartAlong(centerOf(m, c), at(k.point), axisDir(k.axis))[0];
      return circleEdgeGap(d, radiusOf(m, c), k.inside === true, k.far === true);
    }
    case "circle_distance": {
      const a = curveById(m, k.a), b = curveById(m, k.b), l = apartAlong(centerOf(m, a), centerOf(m, b), axisDir(k.axis))[0];
      return circlesMeasured(k.circles, l, radiusOf(m, a), radiusOf(m, b));
    }
    case "arc_length": {
      const c = curveById(m, k.curve);
      if (c.type !== "arc") throw new RangeError(`${k.curve} is not an arc`);
      const [a0, a1] = arcAngles(m, c);
      return radiusOf(m, c) * (a1 - a0);
    }
  }
}

/** Driven (reference) dimensions show what the geometry measures: their values follow each solve. */
export function refreshDriven(m: SketchModel): void {
  m.constraints = m.constraints.map((c) => (c.driven && isDimension(c.kind) ? { ...c, kind: { ...c.kind, value: measureDimension(m, c.kind) } } : c));
}

/** `q` mirrored across the line through `a` and `b`; `q` itself for a line of no length. */
export function reflect(a: Vec2, b: Vec2, q: Vec2): Vec2 {
  const d = sub(b, a), len2 = d[0] ** 2 + d[1] ** 2;
  if (len2 < 1e-18) return [q[0], q[1]];
  const t = ((q[0] - a[0]) * d[0] + (q[1] - a[1]) * d[1]) / len2;
  return [2 * (a[0] + d[0] * t) - q[0], 2 * (a[1] + d[1] * t) - q[1]];
}

export function dist(a: Vec2, b: Vec2): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

export function sub(a: Vec2, b: Vec2): Vec2 {
  return [a[0] - b[0], a[1] - b[1]];
}

/** Where `q` projects onto the way from `a` to `b`, as a fraction of it clamped to 0..1; `none` when `a` is `b`. */
export function along(a: Vec2, b: Vec2, q: Vec2, none: number): number {
  const d = sub(b, a), len2 = d[0] * d[0] + d[1] * d[1];
  return len2 > 1e-24 ? Math.max(0, Math.min(1, ((q[0] - a[0]) * d[0] + (q[1] - a[1]) * d[1]) / len2)) : none;
}
