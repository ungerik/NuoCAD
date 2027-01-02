// Sketch editing commands, ported from solidcraft's crates/engine/src/cmd/sketch.rs (draw_line, circle_center,
// arc_three, draw_point, the constraint commands, dimension, construction, sketch_delete, and the CREATE shapes:
// rect_center, rect_three_point, circle_two, circle_three, polygon, polygon_edge, slot_parts) and sketch_create.rs
// (midpoint_line, arc_tangent, slot_center_point). Each applies its params
// to the open sketch's model and says how replay must solve it: geometry is kept even when the sketch does not
// solve (upstream `edit` with strict = false), while a constraint or dimension that over-constrains the sketch is
// refused (strict). Point arguments take upstream's forms: [x, y], a point id or `<curve>.start|end|center`, and
// the snapped forms the UI sends, "mid:<line>", "on:<curve>:x,y" and "x:<a>+<b>:x,y". Values are numbers in mm and degrees
// (parameter expressions are not ported). What an edit decides from the sketch as it lands (the ids it mints, the
// ties and constraints it infers by position, a dimension's kind and value) is recorded with it (SketchDecision) and
// applied as recorded on later replays.

import { dot as dot3 } from "../geom/vec3.js";
import type { Decided } from "../log/document.js";
import type { Vec2 } from "../kernel/types.js";
import { annotationProblem, annotationRow, scaledTolerance, type Annotation, type DimensionTolerance } from "../sketch/annotation.js";
import { BLEND_ORDERS, blendControls, type Continuity } from "../sketch/blend.js";
import { CURVE_MODES, drawConstructionLine, SECOND_CURVE_MODES, type LineMode } from "../sketch/constructionLine.js";
import { dragEntity, type Dragged, type DragSnap } from "../sketch/drag.js";
import { editGroup, type GroupEditCall } from "./groupEdit.js";
import { changeGroup, groupGuard, makeGroup, pruneGroups, ungroup, withGroups, type SketchGroup } from "../sketch/groups.js";
import { clearContents, keepSplits, middleOf as curveMiddle, renamedOffset, renamedPattern, replaceContents, setValues, type Replaced, type ReplaceMatch, type SketchClip } from "../sketch/replace.js";
import { conicWeights, divideCurves, transformEntities } from "../sketch/reshape.js";
import { equationOf, fitEquation, placeEquationAgain, placeEquationAgain3 } from "./equation.js";
import { detachPoint, mergeLines, unlinkCurveGroup } from "../sketch/rejoin.js";
import { FIT_TOLERANCE, fitWithinTolerance } from "../sketch/toleranceFit.js";
import { copyThrough, entitiesOf, mirror, moveInPlace, rigid } from "../sketch/transform.js";
import { cosSin, followPatternSeeds, placePattern, type SketchPattern } from "../sketch/pattern.js";
import { applyPattern, isPatternEdit, PATTERN_KEYS, type PatternMade } from "./sketchpattern.js";
import { filletAt, prepareCorner } from "../sketch/corners.js";
import { applyOffset, breakOffset, cornerCurves, placeOffsets, pruneOffsets, refuseMovingCopies, refuseOffsetEnds, releaseCornerOffsets, releaseOffsetsFollowing, type OffsetChain } from "../sketch/offset.js";
import { INSERT_GEOMETRY_KEYS, insertGeometry, type InsertGeometryParams } from "../sketch/insertGeometry.js";
import { collinearRefusal, fixedInTheWay } from "../sketch/refusal.js";
import { breakCurve, chamferCorner, cornerOf, extendCurve, extendPair, filletCorner, MAX_BREAK_POINTS, MAX_PATH_POINTS, trimCurve, trimPath, type TrimOutcome } from "../sketch/modify.js";
import type { Solve, SolveOptions, SolveReport } from "../sketch/solver.js";
import { addLink, addWireLink, anchorsOf, breakLink, followAnchors, followLink, linksOf, markFrozen, markReference, namedLinks, pruneLinks, sketchAxisCurve, sketchAxisGeom, sketchAxisLine, sketchAxisOf } from "../sketch/link.js";
import { projected } from "./spaceRefs.js";
import type { Through } from "../sketch/throughPlane.js";
import { drawSection } from "../sketch/sectionDraw.js";
import type { FitCurves } from "../sketch/sectionFit.js";
import { MissesFace } from "./spaceCurves.js";
import type { LineTypeName } from "./commands/sketchShapes.js";
import { controlPolygon, insertSplinePoint, removeSplinePoint } from "../sketch/splineEdit.js";
import { drawTouchingCircle } from "../sketch/tangentCircle.js";
import { isModelOperand, linkEdit, OPERAND_KEYS, projectOperands, refJson, type LinkedRefs, type ReadRefs } from "./projectedGeometry.js";
import { parseCrossing, placeCrossing } from "../sketch/crossing.js";
import { constrainPolygon, followCorners } from "../sketch/polygonConstraint.js";
import { autoConstrain } from "../sketch/autoConstrain.js";
import { constrainFromDatum, type Include } from "../sketch/datumConstrain.js";
import { showsDiameter, withDiameter } from "../sketch/diameter.js";
import { tieLooseEnds } from "../sketch/looseTies.js";
import type { Judge } from "../sketch/tries.js";
import { arcLength, edgeDimension, settlePointSide } from "../sketch/edgeDimension.js";
import { flipsWhenNegative, placeFreeSide } from "../sketch/negativeDimension.js";
import { apart, ellipseMinorFromPoint, MAX_SPLINE_POINTS } from "../sketch/curves.js";
import { consecutiveTogether, endLeg, fitEndDirection, ownPoints, SPLINE_DEGREE, splineCurve, splineDefect, splinePositions } from "../sketch/spline.js";
import { addHandles, fitTangents, guidesOf, isNatural, removeHandles, reverseHandles, setHandles, splineById, splineOfHandle, type HandleSet } from "../sketch/splineHandles.js";
import { meeting } from "../sketch/constraint-error.js";
import { ellipseAxisLines } from "../sketch/ellipse.js";
import { addDrawing, planDrawing, planForSketch } from "../sketch/drawing.js";
import { angleOf } from "./joints/exact.js";
import { drawingInsertParams, formatOf, INSERT_DXF_KEYS, INSERT_SVG_KEYS } from "./svgops.js";
import type { DrawingGeom } from "../sketch/svg.js";
import {
  emptySketch,
  addArc,
  addCircle,
  addConstraint,
  addLine,
  addLineAt,
  addEllipse,
  addSpline,
  addPoint,
  centerOf,
  circumcircle,
  setConstruction,
  coincidentGroups,
  canMergePoints,
  connectPoints,
  mergePoints,
  constraintRefs,
  createdBetween,
  sketchIds,
  curveById,
  curveEnds,
  curvePoints,
  dist,
  dropImpliedAxes,
  fresh,
  isDimension,
  lineEnds,
  MAX_ENTITIES,
  measureDimension,
  mapConstraintRefs,
  MODEL_RANGE_MM,
  ORIGIN,
  placeConstraint,
  placeCurve,
  pointById,
  projectOnCurve,
  radiusOf,
  ellipseSize,
  rectangleTwoPoint,
  renameCurve,
  reflect,
  resolvePoint,
  CONNECT_TOL,
  scaledForFirstDimension,
  sizesLoneCircle,
  sub,
  type ConstraintKind,
  type Created,
  type DimensionKind,
  type PointArg,
  type PointMerge,
  type SketchArc,
  type SketchCircle,
  type SketchConstraint,
  type SketchCurve,
  type SketchEllipse,
  type SketchLink,
  type SketchLine,
  type SketchModel,
  type SketchPoint,
  isAngle,
  isThreeD,
  idTaken,
} from "../sketch/model.js";
import { errorText } from "../util/error.js";
import type { Frame, Vec3 } from "../geom/types.js";
import { frameLocal, framePoint } from "../geom/frame.js";
import { hasWirePick, liftMove, readSpatial, spatialMove, type SpatialMoved } from "../sketch/spatialMove.js";
import { spatialMotion, type Motion } from "../sketch/wireGeom.js";
import { addText, cleanText, DEFAULT_TEXT_HEIGHT, LINE_SPACING, MAX_LETTER_SPACING, MAX_TEXT_CHARS, MAX_TEXT_HEIGHT, placeText, shapedCharacter, type SketchText } from "../sketch/text.js";
import { addBlendWire, addDrawnArc, addDrawnControl, addDrawnWire, addWireConstraint, blendsFollow, isLineWire, joinDrawnEnds, mapWireConstraint, MEET, moveDrawnPoints, needsWireSolve, NEEDS_3D, placeWire, placeWireConstraint, removeWires, SPACE_PLANES, wireById, wireConstraintsOf, wireConstraintWires, wirePointAt, wiresOf, type SketchWire, type WireConstraint, type WireMoves, type WirePlane } from "../sketch/wire.js";
import { refuseBlendInside, wireBlendControls, wireEndAt, type WireBlend } from "../sketch/wireBlend.js";
import { spacePlane } from "./spaceRefs.js";
import { dist3, inRange3, MAX_FIT_POINTS, MIN_CONTROL_POINTS } from "../sketch/wireGeom.js";

/** How replay solves the sketch after the edit. */
export interface SketchEdit {
  readonly created: Created;
  /** Refused when the solve fails (a constraint or dimension); geometry stays unsolved instead. */
  readonly strict: boolean;
  /** The just-added constraint, when the command adds one, for the redundancy check. */
  readonly constraint?: string;
  /** The degrees of freedom the edit takes away when none of the constraints it asks for is determined already (default
   *  1): fewer, and `if_redundant: "refuse"` refuses it as it lands. */
  readonly removes?: number;
  /** Upstream apply_in_order: the points held while the other entity moves, the first pick's as a rule (a MidPoint's
   *  line when its point was picked first, #5011); `holdSecond` is the way round tried next. */
  readonly holdFirst?: Hold;
  readonly holdSecond?: Hold;
  /** A dimension the sketch already determines becomes driven instead of refused (`if_redundant: "driven"`). */
  readonly drivenIfRedundant?: boolean;
  /** The factor the whole sketch was scaled by (the first dimension of an unsized sketch). */
  readonly scaled?: number;
  /** A negative distance flipped its free side to the other side of its reference (upstream #17503). */
  readonly flip?: true;
  /** A distance's solve started with its free side at the size (SketchDecision.placed). */
  readonly placed?: true;
  /** "middle" when upstream's #11043 rule picked the point it was scaled about (the middle of a drawing not tied to the
   *  origin, else the origin); absent when scale_about_origin asked for the origin or the dimension measures from it. */
  readonly scaledAbout?: "middle";
  /** The constraints the edit added only because of where it drew: ties to points it landed on, and what a line infers. */
  readonly incidental?: readonly string[];
  /** The new points the edit merged into existing points it landed on (connectPoints), in the order it merged them. */
  readonly merged?: readonly PointMerge[];
  /** sketch.constraint.coincident on two curve points that may merge (upstream c_coincident): once the solve holds and
   *  the Coincident is not redundant, `remove` is merged into `survive` and the constraint goes (replay.ts). */
  readonly mergeAfterSolve?: { readonly survive: string; readonly remove: string };
  /** How far a sketch.drag got toward the cursor, and where its grab ended up. */
  readonly dragged?: Dragged;
  /** sketch.extend: the point at the extension's stop (the grown end, or the far end of what it added; the joined end of
   *  the two-curve form). */
  readonly moved?: string;
  /** sketch.trim.path: each trim in the order the path crossed the pieces, and why crossings were passed over. */
  readonly trimmedPath?: TrimmedPath;
  /** The solve of the sketch as the edit left it, when the edit already ran one (a drag's snap): replay reuses it rather
   *  than solving the same model again. */
  readonly solved?: SolveReport;
  /** sketch.pattern.*: the pattern made or edited, and a circular pattern's centre point. */
  readonly pattern?: PatternMade;
  /** sketch.pattern.*: the step made a new pattern (its id is minted, so an amended step takes its earlier one back). */
  readonly mintedPattern?: boolean;
  /** sketch.move `spatial`: the 3D curves it moved or made, the planar entities it promoted and the constraints it let go. */
  readonly spatial?: SpatialMoved;
  /** sketch.project and sketch.intersect: the references left out. */
  readonly linked?: LinkedRefs;
  /** What the command answers beside the ids it made, read from the sketch once it is solved. */
  readonly reply?: (m: SketchModel) => Record<string, unknown>;
  /** sketch.replace: what it put in (SketchDecision.replaced). */
  readonly replaced?: Replaced;
  /** sketch.fit_curves_to_section: what its decision records beside its curves. */
  readonly section?: SectionRecord;
  /** The sketch is as it was: what was asked is so already. As it lands the call makes no step (cadops.ts editOp). */
  readonly unchanged?: true;
}

/** sketch.trim.path's reply (upstream TrimPathResult): `trimmed` names each curve cut back (or `deleted`, one nothing
 *  else crossed), `removed` each removed piece as a polyline, in the same order. */
export interface TrimmedPath {
  readonly trimmed: readonly ({ readonly trimmed: string } | { readonly deleted: string })[];
  readonly removed: readonly (readonly Vec2[])[];
  readonly skipped: readonly string[];
}

/** The commands that edit an open sketch, with the keys each takes (`sketch` names the open sketch). */
export const SKETCH_EDIT_KEYS = {
  "sketch.rectangle.two_point": ["p0", "p1", "construction", "connect", "sketch"],
  "sketch.line": ["points", "closed", "construction", "infer", "connect", "sketch"],
  "sketch.circle.center": ["center", "radius", "diameter", "through", "construction", "connect", "sketch"],
  "sketch.arc.three_point": ["start", "end", "through", "construction", "connect", "sketch"],
  "sketch.arc.center_point": ["center", "start", "end", "sweep", "clockwise", "construction", "connect", "sketch"],
  "sketch.rectangle.center": ["center", "corner", "construction", "connect", "sketch"],
  "sketch.rectangle.three_point": ["p0", "p1", "p2", "construction", "connect", "sketch"],
  "sketch.circle.two_point": ["p0", "p1", "construction", "connect", "sketch"],
  "sketch.circle.three_point": ["p0", "p1", "p2", "construction", "connect", "sketch"],
  "sketch.polygon.inscribed": ["center", "radius", "diameter", "sides", "angle", "construction", "connect", "sketch"],
  "sketch.polygon.circumscribed": ["center", "radius", "diameter", "sides", "angle", "construction", "connect", "sketch"],
  "sketch.polygon.edge": ["p0", "p1", "sides", "construction", "connect", "sketch"],
  "sketch.spline.fit_point": ["points", "periodic", "construction", "connect", "sketch"],
  "sketch.spline.control_point": ["points", "degree", "periodic", "control_polygon", "construction", "connect", "sketch"],
  "sketch.ellipse": ["center", "major", "minor", "minor_radius", "axes", "construction", "connect", "sketch"],
  "sketch.slot.center_to_center": ["p0", "p1", "width", "construction", "connect", "sketch"],
  "sketch.slot.overall": ["p0", "p1", "width", "construction", "connect", "sketch"],
  "sketch.slot.center_point": ["center", "end", "width", "construction", "connect", "sketch"],
  "sketch.line.midpoint": ["mid", "end", "construction", "sketch"],
  "sketch.arc.tangent": ["start", "end", "curve", "construction", "sketch"],
  "sketch.point": ["point", "connect", "sketch"],
  "sketch.point3d": ["point", "sketch"],
  "sketch.line3d": ["points", "sketch"],
  "sketch.arc3d": ["start", "through", "end", "sketch"],
  "sketch.spline3d": ["points", "sketch"],
  "sketch.spline3d.control_point": ["points", "sketch"],
  "sketch.options": ["sketch_3d", "grid", "slice", "sketch"],
  "sketch.constraint.horizontal_vertical": ["line", "points", "mode", "if_redundant", "sketch"],
  "sketch.constraint.coincident": ["a", "b", "if_redundant", "sketch"],
  "sketch.constraint.tangent": ["a", "b", "if_redundant", "sketch"],
  "sketch.constraint.equal": ["a", "b", "curves", "if_redundant", "sketch"],
  "sketch.constraint.parallel": ["a", "b", "if_redundant", "sketch"],
  "sketch.constraint.perpendicular": ["a", "b", "if_redundant", "sketch"],
  "sketch.constraint.concentric": ["a", "b", "if_redundant", "sketch"],
  "sketch.constraint.collinear": ["a", "b", "if_redundant", "sketch"],
  "sketch.constraint.curvature": ["a", "b", "if_redundant", "sketch"],
  "sketch.constraint.midpoint": ["point", "line", "a", "b", "if_redundant", "sketch"],
  "sketch.constraint.fix": ["entity", "entities", "fixed", "sketch"],
  "sketch.constraint.symmetry": ["a", "b", "line", "point", "sketch"],
  "sketch.constraint.polygon": ["lines", "sketch"],
  "sketch.constraint.along_axis": ["line", "lines", "axis", "sketch"],
  "sketch.constraint.on_plane": ["point", "points", "plane", "sketch"],
  "sketch.spline.handles": ["curve", "set", "remove", "sketch"],
  "sketch.constraint.pierce": ["point", "curve", "crossing", "near", "sketch"],
  "sketch.fit_curves_to_section": ["body", "tolerance", "curves", "near", "construction", "sketch"],
  "sketch.helix": ["face", "input", "turns", "pitch", "start", "end", "direction", "sketch"],
  "sketch.intersection_curve": ["a", "b", "sketch"],
  "sketch.project_to_surface": ["curves", "face", "faces", "direction", "flip", "past_edge", "sketch"],
  "sketch.auto_constrain": ["tolerance", "angle_tolerance", "dimensions", "datum", "sketch"],
  "sketch.dimension": ["entities", "type", "orientation", "value", "text_at", "driven", "scale_sketch", "scale_about_origin", "reading", "if_redundant", "far", "sketch"],
  "sketch.draw.dimensioned": ["command", "params", "dimensions", "sketch"],
  "sketch.construction": ["curves", "value", "sketch"],
  "sketch.toggle_diameter": ["constraint", "diameter", "sketch"],
  "sketch.loose_ends.tie": ["points", "leave", "within", "max_move", "sketch"],
  "sketch.auto_constrain_from_datum": ["datum", "include", "entities", "tolerance", "angle_tolerance", "sketch"],
  "sketch.toggle_driven": ["constraint", "driven", "value", "sketch"],
  "sketch.delete": ["entities", "sketch"],
  "sketch.drag": ["entity", "from", "to", "with", "constraint", "sketch"],
  "sketch.trim": ["curve", "at", "sketch"],
  "sketch.trim.path": ["points", "sketch"],
  "sketch.break": ["curve", "at", "points", "sketch"],
  "sketch.extend": ["curve", "curves", "at", "sketch"],
  "sketch.fillet": ["point", "points", "a", "b", "radius", "at", "sketch"],
  "sketch.chamfer.equal_distance": ["point", "points", "a", "b", "distance", "sketch"],
  "sketch.chamfer.two_distance": ["point", "points", "a", "b", "distance", "distance2", "sketch"],
  "sketch.chamfer.distance_angle": ["point", "points", "a", "b", "distance", "angle", "sketch"],
  "sketch.rectangle.rounded": ["p0", "p1", "radius", "construction", "connect", "sketch"],
  "sketch.mirror": ["entities", "line", "sketch"],
  "sketch.move": ["entities", "translate", "angle", "center", "copy", "rotate_constraints", "z", "spatial", "sketch"],
  "sketch.project": ["refs", "projection_link", "construction", "frozen", "outline", "sketch"],
  "sketch.intersect": ["refs", "projection_link", "construction", "sketch"],
  "sketch.include_3d": ["refs", "construction", "sketch"],
  "sketch.break_link": ["link", "entities", "sketch"],
  "sketch.freeze_link": ["link", "links", "entities", "sketch"],
  "sketch.remove_link": ["link", "links", "entities", "sketch"],
  "sketch.merge_lines": ["curves", "sketch"],
  "sketch.move_points": ["moves", "tolerance", "sketch"],
  "sketch.detach_point": ["curve", "point", "offset", "distance", "constraint", "sketch"],
  "sketch.unlink_curve_group": ["curve", "kind", "sketch"],
  "sketch.spline.reverse": ["curve", "sketch"],
  "sketch.spline.fit_tolerance": ["points", "tolerance", "periodic", "construction", "sketch"],
  "sketch.blend_curve": ["a", "b", "continuity", "construction", "sketch"],
  "sketch.construction_line": ["mode", "at", "through", "curve", "curve2", "angle", "offset", "near", "solution", "alternate", "length", "construction", "infinite", "sketch"],
  "sketch.dimension_tolerance": ["dimension", "tolerance", "role", "count", "sketch"],
  "sketch.conic": ["start", "end", "apex", "rho", "construction", "sketch"],
  "sketch.equation_curve": ["x", "y", "z", "explicit", "coordinates", "start", "end", "tolerance", "construction", "variable_unit", "sketch"],
  "sketch.point.divide": ["curve", "curves", "segments", "sketch"],
  "sketch.group.make": ["curves", "scale", "origin", "name", "show_constraints", "sketch"],
  "sketch.group.ungroup": ["group", "sketch"],
  "sketch.group.open": ["group", "edits", "broken", "sketch"],
  "sketch.replace": ["from", "map", "match", "values", "breaking", "sketch"],
  "sketch.group.edit": ["group", "name", "scale", "add", "remove", "show_constraints", "sketch"],
  "sketch.transform": ["entities", "factor", "scale_x", "scale_y", "angle", "center", "translate", "sketch"],
  "sketch.line_type": ["curves", "type", "sketch"],
  "sketch.circle.tangent": ["curves", "radius", "diameter", "near", "solution", "construction", "sketch"],
  "sketch.slot.arc": ["center", "start", "end", "sweep", "through", "width", "construction", "sketch"],
  "sketch.rectangle.edge_center": ["anchor", "corner", "line", "direction", "construction", "sketch"],
  "sketch.offset.break": ["curve", "sketch"],
  "sketch.text": ["text", "text_expression", "at", "height", "angle", "align", "vertical_align", "letter_spacing", "line_spacing", "italic", "sketch"],
  "sketch.spline.edit": ["curve", "insert", "remove", "control_polygon", "sketch"],
  "sketch.pattern.rectangular": PATTERN_KEYS["sketch.pattern.rectangular"],
  "sketch.pattern.circular": PATTERN_KEYS["sketch.pattern.circular"],
  "sketch.offset": ["curves", "distance", "side", "chain", "direction", "symmetric", "distance2", "flip", "instances", "param", "param2", "construction", "sketch"],
  "sketch.insert_svg": INSERT_SVG_KEYS,
  "sketch.insert_dxf": INSERT_DXF_KEYS,
  "sketch.insert_geometry": INSERT_GEOMETRY_KEYS,
} as const;

export type SketchEditCommand = keyof typeof SKETCH_EDIT_KEYS;

export function isSketchEdit(command: string): command is SketchEditCommand {
  return Object.hasOwn(SKETCH_EDIT_KEYS, command);
}

/** The steps replay runs as edits of an open sketch: the sketch edits, and canvas.to_sketch, which adds the curves it
 *  traced to the sketch it made (its `sketch`) in the same unit (cadops.ts traceCanvas). */
export type SketchStepCommand = SketchEditCommand | "canvas.to_sketch";

export function editsSketch(command: string): command is SketchStepCommand {
  return isSketchEdit(command) || command === "canvas.to_sketch";
}

/** Points (and circle radii) a solve holds where they are. */
export interface Hold {
  readonly points: readonly string[];
  readonly radii: readonly string[];
  /** What moves while the hold stays (upstream apply_in_order's mover): its points, its circles' radii and its lines,
   *  whose lengths and radii are kept in the first tries (keep_size) so it turns and slides rather than resizing.
   *  Absent where nothing is to keep its size: the hold is tried alone. */
  readonly mover?: { readonly points: readonly string[]; readonly radii: readonly string[]; readonly lines: readonly string[] };
}

/** The holds upstream apply_in_order tries in turn for one pick order: (1) the hold with the mover keeping its size (its
 *  circles' radii and its lines' lengths held), (2) the hold alone; then, with the points the two share let go so the
 *  mover can turn about its other end (a line tangent to an arc it ends on, whose centre is pinned), (3) as (1) and (4)
 *  with the mover's radii still held but its lines free, as upstream's second push keeps the extended radii. `sized`:
 *  the try keeps some size of the mover (replay runs its plain conflict check only after a try that keeps none). A
 *  mover with no size (a point) makes each kept-size try the same as the next, so each distinct try is made
 *  once. */
export function holdTries(h: Hold): { points: readonly string[]; radii: readonly string[]; keep: readonly string[]; sized: boolean }[] {
  const m = h.mover;
  if (!m) return [{ points: h.points, radii: h.radii, keep: [], sized: false }];
  const radii = [...h.radii, ...m.radii];
  const sized = m.lines.length > 0 || m.radii.length > 0;
  const tries: { points: readonly string[]; radii: readonly string[]; keep: readonly string[]; sized: boolean }[] = [{ points: h.points, radii, keep: m.lines, sized }];
  // A mover with an ellipse (holdOf lists it under both lines and radii: it keeps its major axis and holds its radius
  // across) next keeps its lengths with the ellipses' radii let go, so a tangency grows the ellipse across rather than
  // stretching its axis. NuoCAD's: upstream has no ellipse mover, and a mover without one keeps upstream's tries.
  const ellipses = new Set(m.radii.filter((id) => m.lines.includes(id)));
  if (ellipses.size) tries.push({ points: h.points, radii: [...h.radii, ...m.radii.filter((id) => !ellipses.has(id))], keep: m.lines, sized: true });
  tries.push({ points: h.points, radii: h.radii, keep: [], sized: false });
  const shared = new Set(m.points.filter((p) => h.points.includes(p)));
  if (shared.size) {
    const points = h.points.filter((p) => !shared.has(p));
    tries.push({ points, radii, keep: m.lines, sized }, { points, radii, keep: [], sized: m.radii.length > 0 });
  }
  const key = (t: (typeof tries)[number]) => JSON.stringify([t.points, t.radii, t.keep]);
  return tries.filter((t, i) => tries.findIndex((u) => key(u) === key(t)) === i);
}

/**
 * What a sketch edit made when it landed, recorded in its log entry: the points (where it drew them, before the solve)
 * and curves it made under the ids it minted, and every constraint it added, so the ties and constraints it inferred by
 * position, the closest ends it joined, a dimension's kind, reading and value and whether a typed value went driven are
 * kept. A later replay applies it as recorded (applyDecision): an amend or retract of an earlier step then never
 * renumbers, re-ties or re-reads what this step made. A fix records the ids it gave and is replayed on the points its
 * params name, where they are then. Construction switches, deletes, unfixing and a fix that toggles (a log written by
 * hand) act on the ids their params name and record nothing.
 */
export interface SketchDecision {
  readonly points: readonly SketchPoint[];
  readonly curves: readonly SketchCurve[];
  readonly constraints: readonly SketchConstraint[];
  /** The id counters after the step: an id the step minted, kept or not, is never minted again. */
  readonly counters: Readonly<Record<string, number>>;
  readonly strict: boolean;
  /** The constraint the step exists to add (a constraint command's, a dimension's): the step fails without it. */
  readonly primary?: string;
  readonly holdFirst?: Hold;
  readonly holdSecond?: Hold;
  /** The factor a first dimension scaled the sketch by. */
  readonly scaled?: number;
  /** A negative distance value flipped the dimension's free side (upstream #17503): the primary dimension holds the
   *  magnitude, and a replay flips again from the sketch as it then stands before placing it. */
  readonly flip?: true;
  /** On an amended distance the solver would leave on the wrong side otherwise: each replay starts its free side at the
   *  size, on the side it is on or across with `flip`, and a line whose middle that is goes along. */
  readonly placed?: true;
  /** On a distance amended to zero, where it shows no side: the size (mm) it had, at which the step leaves its points on
   *  the side they were on. An amend to another size keeps that side. */
  readonly sideAt?: number;
  /** "middle" when the rule (scaledForFirstDimension) picked the point it scaled the sketch about (the drawing's middle,
   *  or the origin when the drawing is tied to it): the rule runs again on the sketch as it stands when the step
   *  replays, so a drawing an earlier amend moved, onto or off the origin, still scales in place. Absent means the
   *  sketch origin: scale_about_origin asked for it, or the dimension measures from the origin. */
  readonly scaledAbout?: "middle";
  /** The ties and inferred constraints among `constraints` (SketchEdit.incidental), which go when what they hold is gone;
   *  any other constraint on an entity that is gone fails the step. */
  readonly incidental: readonly string[];
  /** The new points the step merged into existing points it landed on (connectPoints): a replay draws each as its own
   *  point, then merges it again when the point it joined is still there and a merge still allowed, ties it by a
   *  Coincident when not, and leaves it free when that point is gone (as a tie to it would go). */
  readonly merged?: readonly PointMerge[];
  /** sketch.constraint.coincident: the merge it made once its solve held (SketchEdit.mergeAfterSolve). A replay merges
   *  again when the merge is still allowed and the Coincident not redundant, and keeps the Coincident when not; a step
   *  recorded without it keeps its Coincident. */
  readonly coincidentMerge?: { readonly survive: string; readonly remove: string };
  /** The links a Project, Intersect or Include 3D step made (sketch/link.ts): replayed under their ids, their geometry
   *  read again from the design so it follows its source. */
  readonly links?: readonly SketchLink[];
  /** Where the linked points the step built on were when it landed (link.ts anchorsOf): replayed after its links moved
   *  all alike, its own new points move with them, so it keeps its side of them (upstream refresh). */
  readonly anchors?: Readonly<Record<string, Vec2>>;
  /** The patterns the step made (sketch.pattern.*), with their instances, placed after its constraints. */
  readonly patterns?: readonly SketchPattern[];
  /** The offset associations the step made (sketch.offset), placed after its curves and constraints. */
  readonly offsets?: readonly OffsetChain[];
  /** The 3D curves the step made (wire.ts), under the ids it minted, in the sketch's component's coordinates as they
   *  landed: a replay places them as recorded, so an amend of an earlier step or of the component's placement never
   *  moves them (upstream keeps a drawn wire's coordinates). */
  readonly wires?: readonly SketchWire[];
  /** The 3D constraints the step made: the joints of its wires' ends to the drawn ends they landed on. A joint to a wire
   *  that is gone goes with it. */
  readonly wireConstraints?: readonly WireConstraint[];
  /** The sketch axis lines (`x`, `y`) the step's constraints name but an earlier step made, as they were when it landed:
   *  a replay brings one back under these ids when that earlier step no longer makes it (retracted, or amended onto
   *  another axis), or names the axis line the sketch has by now, so the step stays on the axis it named. */
  readonly axisLines?: readonly AxisLineRecord[];
  /** sketch.fit_curves_to_section: the body its curves were fitted to, by name, and how far they were from its section. */
  readonly section?: SectionRecord;
  /** sketch.replace: what it put in, whose it was and the ids it has here. The step's lists hold all of the sketch then. */
  readonly replaced?: Replaced;
}

/** What a section fit was when it landed (SketchDecision.section). */
export interface SectionRecord {
  readonly body: string;
  readonly mesh: boolean;
  readonly tolerance: number;
  /** In mm, to a nanometre. */
  readonly deviation: number;
  /** The curves the sketch had already of it, which were left as they are: they trace the section with the step's own. */
  readonly twins?: readonly string[];
}

/** One sketch axis line a step used (SketchDecision.axisLines): its link, its line and the line's two points. */
export interface AxisLineRecord {
  readonly axis: "x" | "y";
  readonly link: SketchLink;
  readonly curve: SketchCurve;
  readonly points: readonly SketchPoint[];
}

/** The largest typed value sketch.draw.dimensioned takes, and the length (mm) a typed length must be above. */
export const MAX_TYPED_VALUE = 1e9;
export const MIN_TYPED_LENGTH = 1e-9;

/** The edits that change only what their params name, so that they make no id. */
const MAKES_NOTHING: ReadonlySet<string> = new Set(["sketch.construction", "sketch.line_type", "sketch.toggle_driven", "sketch.toggle_diameter", "sketch.delete", "sketch.break_link", "sketch.freeze_link", "sketch.remove_link", "sketch.move_points", "sketch.spline.reverse", "sketch.dimension_tolerance", "sketch.options"]);

/** Whether the edit may mint ids: construction switches, deletes, drags and unfixing act on what their params name. */
export function mints(command: SketchStepCommand, p: Record<string, unknown>): boolean {
  // A world move (`spatial`) mints the joints of the 3D curves it makes.
  if (command === "sketch.move") return p["copy"] === true || p["spatial"] !== undefined || (p["z"] !== undefined && p["z"] !== 0);
  // A drag mints only the constraint of the snap it let go on.
  if (command === "sketch.drag") return p["constraint"] !== undefined && p["constraint"] !== null;
  return !MAKES_NOTHING.has(command) && !(command === "sketch.constraint.fix" && p["fixed"] === false);
}

/** The edits that change, move and remove what is there, so record no decision (decides). */
const RERUNS: ReadonlySet<string> = new Set(["sketch.trim", "sketch.trim.path", "sketch.break", "sketch.extend", "sketch.fillet", "sketch.chamfer.equal_distance", "sketch.chamfer.two_distance", "sketch.chamfer.distance_angle", "sketch.rectangle.rounded", "sketch.merge_lines", "sketch.detach_point", "sketch.unlink_curve_group", "sketch.group.make", "sketch.group.ungroup", "sketch.group.open", "sketch.transform", "sketch.spline.handles", "sketch.offset.break", "sketch.group.edit", "sketch.spline.edit"]);

/** Whether the edit records a decision: one that mints, except a fix that toggles (no `fixed`, a log written by hand),
 *  which may unfix and so decides on every replay, and Trim, Break and Extend, which change and remove what is there (a
 *  decision only adds): they cut again on every replay, from the sketch as it then stands, minting their ids past every
 *  id the steps before them recorded. A drag moves again from where things stand on every replay; one with a snap
 *  records the constraints its snap added (applyDrag), so they keep their ids when an earlier step is amended and a later
 *  step that names one (a delete) still finds it. */
function decides(command: SketchStepCommand, p: Record<string, unknown>): boolean {
  if (command === "sketch.drag") return mints(command, p);
  if (RERUNS.has(command) || isPatternEdit(command, p)) return false;
  // A move changes what is there, so it moves again on every replay; a copy adds, and records what it added.
  if (command === "sketch.move" && p["copy"] !== true) return false;
  return mints(command, p) && !(command === "sketch.constraint.fix" && p["fixed"] !== true);
}

/** The decision a run of the edit took: what `after` has that `before` did not, in the order the model holds it. */
export function decisionOf(command: SketchStepCommand, p: Record<string, unknown>, before: SketchModel, after: SketchModel, edit: SketchEdit): SketchDecision | undefined {
  if (!decides(command, p)) return undefined;
  // A replacement leaves nothing that was there, though what it put in may go by the same ids.
  if (edit.replaced) before = { ...before, points: before.points.filter((q) => q.id === ORIGIN), curves: [], constraints: [], links: [], patterns: [], offsets: [], wires: [], wireConstraints: [] };
  const old = new Set([...before.points, ...before.curves, ...before.constraints, ...(before.wires ?? []), ...(before.wireConstraints ?? [])].map((x) => x.id));
  const made = <T extends { id: string }>(xs: readonly T[]) => structuredClone(xs.filter((x) => !old.has(x.id)));
  const constraints = made(after.constraints);
  // A wire is recorded without its polyline: a replay makes it again from the fit points or exact pieces (placeWire).
  const wires = made(after.wires ?? []).map(({ pts: _pts, ...w }) => w as SketchWire);
  const wireConstraints = made(after.wireConstraints ?? []);
  const hadLinks = new Set(linksOf(before).map((l) => l.id));
  const links = structuredClone(linksOf(after).filter((l) => !hadLinks.has(l.id)));
  const kept = new Set((before.patterns ?? []).map((x) => x.id));
  const patterns = structuredClone((after.patterns ?? []).filter((x) => !kept.has(x.id)));
  const offsets = structuredClone((after.offsets ?? []).filter((o) => o.outputs.some((id) => !old.has(id))));
  const axisLines = usedAxisLines(after, hadLinks, constraints);
  return {
    ...(links.length ? { links } : {}),
    ...(axisLines.length ? { axisLines } : {}),
    ...((anchors) => (anchors ? { anchors } : {}))(anchorsOf(after, made(after.points).map((q) => q.id), made(after.curves), constraints)),
    points: made(after.points),
    curves: made(after.curves),
    constraints,
    ...(wires.length ? { wires } : {}),
    ...(wireConstraints.length ? { wireConstraints } : {}),
    incidental: (edit.incidental ?? []).filter((id) => constraints.some((c) => c.id === id)),
    ...(edit.merged?.length ? { merged: structuredClone(edit.merged) } : {}),
    counters: { ...after.counters },
    strict: edit.strict,
    ...(edit.constraint ? { primary: edit.constraint } : {}),
    ...(edit.holdFirst ? { holdFirst: edit.holdFirst } : {}),
    ...(edit.holdSecond ? { holdSecond: edit.holdSecond } : {}),
    ...(edit.scaled !== undefined ? { scaled: edit.scaled } : {}),
    ...(edit.scaledAbout ? { scaledAbout: edit.scaledAbout } : {}),
    ...(edit.flip ? { flip: true as const } : {}),
    ...(edit.placed ? { placed: true as const } : {}),
    ...(patterns.length ? { patterns } : {}),
    ...(offsets.length ? { offsets } : {}),
    ...(edit.section ? { section: edit.section } : {}),
    ...(edit.replaced ? { replaced: edit.replaced } : {}),
  };
}

/** The axis lines among the links `had` (made by earlier steps) whose line or points `constraints` name. */
function usedAxisLines(m: SketchModel, had: ReadonlySet<string>, constraints: readonly SketchConstraint[]): AxisLineRecord[] {
  const named = new Set(constraints.flatMap((k) => {
    const r = constraintRefs(k.kind);
    return [...r.points, ...r.curves];
  }));
  const out: AxisLineRecord[] = [];
  for (const l of linksOf(m)) {
    const axis = sketchAxisOf(l);
    if (!axis || !had.has(l.id)) continue;
    const c = m.curves.find((k) => k.link === l.id && k.type === "line");
    if (!c || c.type !== "line" || ![c.id, c.start, c.end].some((x) => named.has(x))) continue;
    out.push(structuredClone({ axis, link: l, curve: c, points: m.points.filter((q) => q.id === c.start || q.id === c.end) }));
  }
  return out;
}

/** `d` with the axis lines it recorded present in `m`: the sketch's own line of that axis when it has one (the decision's
 *  ids renamed to it), else the recorded line placed back under its ids (they are free: the step that minted them no
 *  longer makes them). */
function withAxisLines(m: SketchModel, d: SketchDecision): SketchDecision {
  if (!d.axisLines?.length) return d;
  const rename = new Map<string, string>();
  for (const a of d.axisLines) {
    const have = sketchAxisCurve(m, a.axis);
    const was = a.curve as { id: string; start: string; end: string };
    if (have !== null) {
      if (have === was.id) continue;
      const now = m.curves.find((c) => c.id === have) as { start: string; end: string };
      rename.set(was.id, have).set(was.start, now.start).set(was.end, now.end);
      continue;
    }
    const taken = (id: string) => m.points.some((q) => q.id === id) || m.curves.some((c) => c.id === id) || linksOf(m).some((l) => l.id === id);
    if ([a.link.id, was.id, was.start, was.end].some(taken)) {
      const id = sketchAxisLine(m, a.axis)!;
      const now = m.curves.find((c) => c.id === id) as { start: string; end: string };
      rename.set(was.id, id).set(was.start, now.start).set(was.end, now.end);
      continue;
    }
    m.links = [...linksOf(m), structuredClone(a.link)];
    for (const q of a.points) m.points.push(structuredClone(q));
    m.curves.push(structuredClone(a.curve));
    followLink(m, a.link.id, [sketchAxisGeom(a.axis)!]);
  }
  if (!rename.size) return d;
  const { axisLines, ...rest } = d;
  const swapped = JSON.parse(JSON.stringify(rest), (_k, v: unknown) => (typeof v === "string" && rename.has(v) ? rename.get(v) : v)) as SketchDecision;
  return { ...swapped, axisLines: axisLines! };
}

/**
 * Applies a recorded decision to `m` in place: the sketch scaled by the recorded factor (when nothing sizes it yet), then
 * the recorded points, curves and constraints under their ids. A curve on a point that is gone, or a constraint other
 * than a tie or an inferred one on an entity that is gone, fails the step (RangeError, as the edit itself would); a tie
 * or inferred constraint on an entity that is gone goes with it, as upstream's delete takes the constraints on what it
 * removes. A fix pins the points its params name where they are now, each under the id it recorded for that point (a
 * point another fix held when it landed gets `<point>.fix`), so an earlier change moves what it pins instead of fighting
 * it.
 */
export function applyDecision(command: SketchStepCommand, p: Record<string, unknown>, m: SketchModel, recorded: SketchDecision, read?: ReadRefs, held = 0): SketchEdit {
  if (command === "sketch.replace") clearContents(m);
  const d = unmerged(withAxisLines(m, recorded));
  const counters = countersOf(d);
  const before = sketchIds(m);
  const aboutOrigin = scalesAboutOrigin(d);
  const big = d.scaled !== undefined ? scaledForFirstDimension(m, d.scaled, aboutOrigin) : null;
  if (big) {
    m.points = big.points;
    m.curves = big.curves;
    m.constraints = big.constraints;
  }
  for (const q of d.points) {
    addPoint(m, q.pos, q.id, q.fixed);
    if (q.link !== undefined) m.points[m.points.length - 1] = { ...m.points[m.points.length - 1]!, link: q.link };
  }
  for (const c of d.curves) placeCurve(m, c);
  const wires: unknown = d.wires, wireCons: unknown = d.wireConstraints;
  if ((wires !== undefined && !Array.isArray(wires)) || (wireCons !== undefined && !Array.isArray(wireCons))) throw new RangeError("the recorded 3D curves and 3D constraints must be lists");
  for (const w of (wires ?? []) as SketchWire[]) placeWire(m, w, (id) => idTaken(m, id));
  const heldOn = command === "sketch.constraint.on_plane" ? heldPlane(p, read) : undefined;
  for (const c of (wireCons ?? []) as WireConstraint[]) placeWireConstraint(m, heldOn && c?.kind?.type === "on_plane" ? { ...c, kind: { ...c.kind, plane: heldOn } } : c, (id) => idTaken(m, id));
  const blends = ((wires ?? []) as SketchWire[]).filter((w) => w.blend).map((w) => w.id);
  if (blends.length) blendsFollow(m, new Set(blends));
  // A world copy off the plane turned the sketch 3D (spatialMove.ts); its decision records the 3D curves it made.
  if (command === "sketch.move" && p["spatial"] !== undefined && (wires as unknown[] | undefined)?.length) m.view = { ...m.view, three_d: true };
  if (command === "sketch.equation_curve") followEquation(m, p, d, held);
  followAnchors(m, d.anchors, d.points.map((q) => q.id));
  if (command === "sketch.constraint.polygon" && d.curves[0]) followCorners(m, d.curves[0].id, d.constraints);
  if (d.links?.length) {
    m.links = [...linksOf(m), ...structuredClone(d.links)];
    // The step's `outline` as it is now: an amend of it alone keeps the record.
    if (command === "sketch.project") {
      markReference(m, d.links.map((l) => l.id), p["outline"] === true);
      markFrozen(m, d.links.map((l) => l.id), p["frozen"] === true);
    }
    // Linked geometry follows its source: each link's reference read again from the design as it is now.
    for (const l of d.links) {
      // A text is set again from what its step says now: it reads nothing of the design but parameters.
      if (l.kind === "text") {
        placeText(m, l.id, sketchText(p));
        continue;
      }
      // A sketch axis's line depends on nothing outside the sketch: it stays on its axis.
      const axis = sketchAxisOf(l);
      if (axis) {
        followLink(m, l.id, [sketchAxisGeom(axis)!]);
        continue;
      }
      const g = read?.geom[l.ref];
      // A source gone while a later Break Link frees this link: the link keeps the geometry it recorded.
      if (g === null) continue;
      if (!g) throw new RangeError(`the step names no reference ${l.ref} for link ${l.id}`);
      if (g instanceof Error) throw g;
      followLink(m, l.id, g);
    }
  }
  if (command === "sketch.dimension") putMiddles(m, d.points.map((q) => q.id), d.constraints);
  // A negative distance flips again from the sketch as it now stands (upstream #17503), before its dimension is placed.
  if (d.flip || d.placed) {
    const k = primaryOf(d)?.kind;
    const put = !!k && isDimension(k) && placeFreeSide(m, k, k.value, d.flip ? -1 : 1, d.placed ? [...m.constraints, ...d.constraints] : []);
    if (d.flip && !put) throw new RangeError("a negative distance flips its free side, and neither side can move (both are fixed)");
  }
  const exists = (id: string) => m.points.some((q) => q.id === id) || m.curves.some((c) => c.id === id);
  const incidental = new Set(d.incidental);
  if (command === "sketch.constraint.fix") {
    const ids = new Map(d.constraints.flatMap((k) => (k.kind.kind === "fix" ? [[k.kind.point, k.id] as const] : [])));
    // What the step fixed when it landed, a point that an edit of an earlier step has linked since included: a later step
    // may name its constraint.
    const targets = fixTargets(m, p);
    for (const q of fixTargets(m, p, true)) if (ids.has(q)) targets.add(q);
    for (const q of targets) {
      // Fixing a point already fixed adds nothing, as the edit itself.
      if (m.constraints.some((c) => c.kind.kind === "fix" && c.kind.point === q)) continue;
      const id = ids.get(q);
      placeConstraint(m, { id: id !== undefined && !m.constraints.some((c) => c.id === id) ? id : `${q}.fix`, kind: { kind: "fix", point: q, at: pointById(m, q).pos }, driven: false });
    }
  } else {
    for (const k of d.constraints) {
      const r = constraintRefs(k.kind);
      // A tie or an inferred constraint goes with what it held; placing any other fails on what is gone.
      if (k.id !== d.primary && incidental.has(k.id) && ![...r.points, ...r.curves].every(exists)) continue;
      placeConstraint(m, k);
    }
  }
  for (const x of d.merged ?? []) mergeAgain(m, x);
  const patterns: unknown = d.patterns;
  if (patterns !== undefined && !Array.isArray(patterns)) throw new RangeError("the recorded sketch patterns must be a list");
  for (const x of (patterns ?? []) as SketchPattern[]) placePattern(m, x);
  if (patterns) followPatternSeeds(m);
  if (d.offsets?.length) placeOffsets(m, d.offsets, new Set(d.curves.map((c) => c.id)));
  for (const [prefix, n] of counters) m.counters[prefix] = Math.max(m.counters[prefix] ?? 0, n);
  if (command === "sketch.replace") {
    if (!d.replaced) throw new RangeError("the record of what the sketch was replaced by is missing");
    if (d.replaced.groups?.length) m.groups = structuredClone(d.replaced.groups) as SketchGroup[];
    pruneGroups(m);
    keepSplits(m);
    setValues(m, valuesOf(p), d.replaced.ids, d.replaced.name);
  }
  const primary = d.primary ? m.constraints.find((c) => c.id === d.primary) : undefined;
  const pair: unknown = d.coincidentMerge;
  const mergeAfterSolve = pair !== undefined && primary?.kind.kind === "coincident" ? coincidentMergeOf(pair, primary.kind) : undefined;
  return {
    created: createdBetween(before, m),
    strict: d.strict,
    ...(mergeAfterSolve ? { mergeAfterSolve } : {}),
    ...(primary ? { constraint: primary.id } : {}),
    ...(d.holdFirst ? { holdFirst: d.holdFirst } : {}),
    ...(d.holdSecond ? { holdSecond: d.holdSecond } : {}),
    ...(command === "sketch.dimension" && p["if_redundant"] === "driven" && primary && !primary.driven ? { drivenIfRedundant: true } : {}),
    ...(big ? { scaled: d.scaled } : {}),
    ...(big && d.scaledAbout ? { scaledAbout: d.scaledAbout } : {}),
    ...(patterns && (patterns as SketchPattern[]).length ? { pattern: patternMadeOf(m, (patterns as SketchPattern[])[0]!.id) } : {}),
  };
}

/** The plane an On Plane step names, where it is now. */
function heldPlane(p: Record<string, unknown>, read: ReadRefs | undefined): WirePlane {
  const own = spacePlane(p["plane"]);
  if (own) return { source: own, origin: [0, 0, 0], normal: SPACE_PLANES[own] };
  const g = read?.geom[0];
  if (g instanceof Error) throw g;
  const at = g?.[0];
  if (at?.kind !== "plane") throw new RangeError("plane must be xy, yz or xz, a construction plane, or a flat face {face: {step, role}}");
  return { source: refJson(read!.refs[0]!), origin: at.origin, normal: at.normal };
}

/**
 * What `said`, the params and records of steps, names of the equation curve `curve` by its place, which another number of points would move.
 * A 3D curve (`spatial`): 1 where they name a point past its first by its number, as `w1.3`, `w1@3` or in a recorded 3D
 * constraint; its end is its end with any number of them. A plane curve: into how many stretches each of its own has to be divided, at least, for the points between its own they name
 * (`s1.m0_1_2`, followEquation). 0: nothing.
 */
export function namedPlaces(said: readonly unknown[], curve: string, spatial: boolean): number {
  const named = spatial ? new RegExp(`"${curve}[.@](?:0*[1-9][0-9]*|through)"|"wire":"${curve}","index":[1-9]|"index":[1-9][0-9]*,"wire":"${curve}"`, "g") : new RegExp(`"${curve}\\.m[0-9]+_[0-9]+_([1-9][0-9]{0,2})"`, "g");
  let parts = 0;
  for (const s of said) {
    for (const [, of] of JSON.stringify(s, (key, v: unknown) => (key === "name" ? undefined : v)).matchAll(named)) {
      if (spatial) return 1;
      const n = Number(of), had = Math.max(parts, 1);
      parts = (had / gcd(had, n)) * n;
    }
  }
  return parts;
}

const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));


/** What a sketch.text step draws, its expressions worked out; what it leaves out is as a new text has it. */
function sketchText(p: Record<string, unknown>): SketchText {
  const said = p["text"] ?? (p["text_expression"] as { words?: unknown } | undefined)?.words, number = (key: string, or: number) => (typeof p[key] === "number" ? p[key] : or);
  const text = cleanText(str(said, "text")), stuck = shapedCharacter(text), height = number("height", DEFAULT_TEXT_HEIGHT), spacing = number("line_spacing", 1);
  if (!text.trim()) throw new RangeError("the text says nothing");
  if ([...text].length > MAX_TEXT_CHARS) throw new RangeError(`a text has at most ${MAX_TEXT_CHARS} characters`);
  if (stuck !== null) throw new RangeError(`\`${stuck}\` is of a script whose letters join or run from the right, which sketch.text cannot set: insert the text as a drawing (sketch.insert_svg, its text made outlines)`);
  if (!(height > 0 && height < MAX_TEXT_HEIGHT)) throw new RangeError(`height must be more than 0 and less than ${MAX_TEXT_HEIGHT} mm`);
  if (!(spacing >= LINE_SPACING.min && spacing <= LINE_SPACING.max)) throw new RangeError(`line_spacing must be from ${LINE_SPACING.min} to ${LINE_SPACING.max} times the font's own`);
  if (!(Math.abs(number("letter_spacing", 0)) <= MAX_LETTER_SPACING)) throw new RangeError(`letter_spacing must be at most ${MAX_LETTER_SPACING} mm either way`);
  return {
    text, at: vec2(p["at"], "at"), height, angle: number("angle", 0),
    align: (p["align"] as SketchText["align"] | undefined) ?? "left", vertical_align: (p["vertical_align"] as SketchText["vertical_align"] | undefined) ?? "baseline",
    letter_spacing: number("letter_spacing", 0), line_spacing: spacing, italic: p["italic"] === true,
  };
}

/** An equation curve's recorded points put where its formulas place them with the parameters as they are (upstream
 *  apply_equation_values), with more between them where those no longer keep it within its tolerance: an amend of the step
 *  fits them anew. `held`: what other steps name of it (namedPlaces): a 3D curve then keeps its number of points, a plane one
 *  the points named. */
function followEquation(m: SketchModel, p: Record<string, unknown>, d: SketchDecision, held: number): void {
  const eq = equationOf(p), wire = d.wires?.[0], spline = d.curves[0];
  if (wire && eq.z !== undefined) {
    const at = placeEquationAgain3(eq, wire.fit.length, held > 0);
    removeWires(m, new Set([wire.id]));
    placeWire(m, { ...wire, fit: at }, (id) => idTaken(m, id));
    if (at.length !== wire.fit.length) wireById(m, wire.id)!.refit = true;
  } else if (spline?.type === "spline" && eq.z === undefined) {
    const fit = placeEquationAgain(eq, spline.points.length, spline.periodic, Math.max(held, 1)), last = fit.points.length - 1;
    const points = fit.points.map(([x, y], i): string => {
      const was = i % fit.each === 0 ? spline.points[i / fit.each] : undefined;
      if (was !== undefined && !(i === last && spline.periodic && !fit.closed)) {
        if (i < last || !fit.closed) pointById(m, was).pos = [x, y];
        return was;
      }
      // One more between two of the recorded ones, by how far it is from the one to the other, so that it is the same point
      // with any number of them; or the end of a curve that closed before.
      const part = i % fit.each, common = gcd(part, fit.each);
      return addPoint(m, [x, y], i === last ? `${spline.id}.end` : `${spline.id}.m${Math.floor(i / fit.each)}_${part / common}_${fit.each / common}`, true).id;
    });
    m.curves = m.curves.map((c) => (c.id === spline.id && c.type === "spline" ? { ...c, points, periodic: fit.closed } : c));
  } else throw new RangeError("the step records another kind of curve than its formulas make");
}

/** What `one` or the list `many` of a command's params names, by id. */
function namedOnes(p: Record<string, unknown>, one: string, many: string): string[] {
  const list = p[one] !== undefined ? [p[one]] : p[many];
  if (!Array.isArray(list) || !list.length) throw new RangeError(`give \`${one}\` or \`${many}\``);
  return list.map((v, i) => str(v, p[one] !== undefined ? one : `${many}[${i}]`));
}

/** Moves drawn 3D points, and what is joined to them: as far as the 3D constraints let them, which the solver works out,
 *  where there are any but joints. */
function moveWirePoints(m: SketchModel, moves: WireMoves, solve: Solve | undefined): void {
  if (!needsWireSolve(m)) return moveDrawnPoints(m, moves);
  if (!solve?.wires) throw new RangeError("the sketch's 3D constraints need the sketch solver, which is not loaded");
  const { ok, failing, reason } = solve.wires(m, moves);
  if (!ok) throw new RangeError(reason ?? `the 3D constraints cannot hold the move: ${failing.join(", ")}`);
}

/** A recorded Coincident merge, checked against the Coincident it merges (a log written by hand may carry anything). */
function coincidentMergeOf(pair: unknown, k: { a: string; b: string }): { survive: string; remove: string } {
  const x = pair as { survive?: unknown; remove?: unknown } | null;
  if (x === null || typeof x !== "object" || typeof x.survive !== "string" || typeof x.remove !== "string" || ![k.a, k.b].includes(x.survive) || ![k.a, k.b].includes(x.remove) || x.survive === x.remove) {
    throw new RangeError("a recorded Coincident merge must name the two points of its Coincident");
  }
  return { survive: x.survive, remove: x.remove };
}

/** A recorded decision with its merges taken back (SketchDecision.merged): each merged point drawn again as its own point,
 *  under its id where it was drawn, and named again by the curves and constraints that named it. A log written by hand
 *  with a merge of another shape fails the step. */
function unmerged(d: SketchDecision): SketchDecision {
  const merged: unknown = d.merged;
  if (merged === undefined) return d;
  const ids = (xs: unknown) => Array.isArray(xs) && xs.every((x) => typeof x === "string");
  const ok = (x: unknown): x is PointMerge => {
    const r = x as Partial<Record<keyof PointMerge, unknown>> | null;
    return r !== null && typeof r === "object" && typeof r.point === "string" && Number.isSafeInteger(r.index) && (r.index as number) >= 0 && typeof r.into === "string" && r.point !== r.into && Array.isArray(r.pos) && r.pos.length === 2 && r.pos.every(Number.isFinite) && ids(r.curves) && ids(r.constraints);
  };
  if (!Array.isArray(merged) || !merged.every(ok)) throw new RangeError("a recorded point merge must name its point, the point it joined, where it was drawn, and the curves and constraints on it");
  let curves = [...d.curves], constraints = [...d.constraints];
  // The last merge first: a curve a later merge moved holds the point an earlier one left it on.
  for (const x of [...merged].reverse()) {
    const back = (q: string) => (q === x.into ? x.point : q);
    curves = curves.map((c) => (x.curves.includes(c.id) ? renameCurve(c, c.id, back) : c));
    constraints = constraints.map((c) => (x.constraints.includes(c.id) ? { ...c, kind: mapConstraintRefs(c.kind, back, (q) => q) } : c));
  }
  const points: SketchPoint[] = [...d.points];
  for (const x of [...merged].sort((a, b) => a.index - b.index)) points.splice(Math.min(x.index, points.length), 0, { id: x.point, pos: [x.pos[0], x.pos[1]], fixed: false });
  return { ...d, points, curves, constraints };
}

/** A recorded merge made again on the sketch as it now stands: into the point it joined when that is there and a merge
 *  still allowed, else a Coincident to it (upstream connect_points_keeping), under an id of the point's own so no counter
 *  moves; the point stays free when the point it joined is gone. */
function mergeAgain(m: SketchModel, x: PointMerge): void {
  if (!m.points.some((q) => q.id === x.into)) return;
  if (mergePoints(m, x.into, x.point)) return;
  const id = `${x.point}.tie`;
  if (m.constraints.some((c) => c.id === id)) return;
  placeConstraint(m, { id, kind: { kind: "coincident", a: x.into, b: x.point }, driven: false });
}

/** A pattern step's reply, from the pattern it recorded. */
function patternMadeOf(m: SketchModel, id: string): PatternMade {
  const p = m.patterns?.find((x) => x.id === id);
  return { pattern: id, ...(p?.kind.type === "circular" ? { center: p.kind.center } : {}) };
}

/** Whether a recorded decision scales about the sketch origin: when it records no pivot; "middle" runs the rule again on
 *  the sketch as it stands before the step; a log written by hand with anything else fails the step. */
function scalesAboutOrigin(d: SketchDecision): boolean {
  const a: unknown = d.scaledAbout;
  if (a === undefined) return true;
  if (a !== "middle") throw new RangeError(`the recorded scale pivot ${JSON.stringify(a)} is not "middle"`);
  return false;
}

/** A recorded decision of the shape replay and the amend paths read (a log written by hand may carry anything): points,
 *  curves and constraints with string ids (constraints with a kind), a string primary and a string list of incidental ids. */
export function isSketchDecision(d: unknown): d is SketchDecision {
  if (d === null || typeof d !== "object") return false;
  const { points, curves, constraints, primary, incidental, flip, placed, sideAt } = d as Partial<Record<keyof SketchDecision, unknown>>;
  const items = (xs: unknown) => Array.isArray(xs) && xs.every((x) => x !== null && typeof x === "object" && typeof (x as { id?: unknown }).id === "string");
  return items(points) && items(curves) && items(constraints)
    && (constraints as { kind?: unknown }[]).every((c) => c.kind !== null && typeof c.kind === "object")
    && (primary === undefined || typeof primary === "string")
    && (flip === undefined || flip === true)
    && (placed === undefined || placed === true)
    && (sideAt === undefined || (typeof sideAt === "number" && Number.isFinite(sideAt) && sideAt > 0))
    && Array.isArray(incidental) && incidental.every((x) => typeof x === "string");
}

/** A step's (or a trial's) recorded sketch decision, when it has that shape. */
export function sketchDecision(step: { readonly decided?: Decided | undefined }): SketchDecision | undefined {
  const d = step.decided?.["sketch"];
  return isSketchDecision(d) ? d : undefined;
}

/** The dimension or constraint a decision is of. */
export function primaryOf(d: SketchDecision | undefined): SketchConstraint | undefined {
  return d?.constraints.find((c) => c.id === d.primary);
}

/** A recorded counter: a lower-case prefix and a safe non-negative integer (a larger one would stop fresh() counting). */
export function isCounter(prefix: string, n: unknown): n is number {
  return /^[a-z]+$/.test(prefix) && Number.isSafeInteger(n) && (n as number) >= 0;
}

/** A recorded decision's id counters; a log written by hand with one out of range fails the step instead. */
function countersOf(d: SketchDecision): [string, number][] {
  const c: unknown = d.counters;
  if (c === null || typeof c !== "object") throw new RangeError("the recorded decision has no id counters");
  const out = Object.entries(c);
  const bad = out.find(([prefix, n]) => !isCounter(prefix, n));
  if (bad) throw new RangeError(`the recorded id counter ${JSON.stringify(bad[0])} is ${JSON.stringify(bad[1]) ?? String(bad[1])}, not a non-negative integer`);
  return out as [string, number][];
}

/** A recorded decision placed driven: the dimension a typed value or if_redundant made a reference, scaling nothing. */
export function drivenDecision(d: SketchDecision): SketchDecision {
  // A reference measures where the geometry is: it scales nothing and flips nothing.
  const { scaled, scaledAbout, flip, placed, sideAt, ...rest } = d;
  void scaled, void scaledAbout, void flip, void placed, void sideAt;
  return { ...rest, strict: false, constraints: d.constraints.map((c) => (c.id === d.primary ? { ...c, driven: true } : c)) };
}

/**
 * An amended step keeps its ids: what the re-run made (the ids in `edit`) takes the ids the step's earlier decision gave
 * the same entities: curves by position, a curve's own points by its role, other points by position, the primary
 * constraint as the primary and other constraints by the kind and entities they hold. Anything without a counterpart
 * keeps the fresh id it was minted. The counters go back to `counters` (where they stood before the re-run) past the
 * ids kept: the ids the re-run minted and gave up never left it.
 */
export function adoptIds(m: SketchModel, edit: SketchEdit, prior: SketchDecision, counters: Readonly<Record<string, number>>): SketchEdit {
  const made = new Set([...edit.created.points, ...edit.created.curves, ...edit.created.constraints, ...edit.created.dimensions]);
  const held = new Set([...m.points, ...m.curves, ...m.constraints].map((x) => x.id).filter((id) => !made.has(id)));
  const map = new Map<string, string>();
  const given = new Set<string>();
  const adopt = (from: string, to: string | undefined) => {
    if (to === undefined || held.has(to) || given.has(to) || map.has(from)) return;
    map.set(from, to);
    given.add(to);
  };
  // A rounded outline's offset keeps each role's id, a retired corner arc's too: its id is minted but never in the sketch.
  const roleSets = (m.offsets ?? []).filter((o) => o.roles && o.outputs.some((x) => made.has(x))).map((o) => o.roles!);
  const priorRoles = (prior.offsets ?? []).filter((o) => o.roles).map((o) => o.roles!);
  roleSets.forEach((roles, k) => roles.forEach((r, j) => {
    const was = priorRoles[k]?.[j];
    if (was && was.kind === r.kind) adopt(r.output, was.output);
  }));
  const reserved = roleSets.flat().map((r) => r.output);
  const priorReserved = new Set(priorRoles.flat().map((r) => r.output));
  // The other curves by position among the other curves: corner arcs that retire or revive change how many there are.
  const priorPlain = prior.curves.filter((c) => !priorReserved.has(c.id));
  // A sketch axis line keeps its id only on its own axis: a later step that named the axis holds that id.
  const axisNow = (id: string) => {
    const l = linksOf(m).find((x) => x.id === m.curves.find((c) => c.id === id)?.link);
    return l ? sketchAxisOf(l) : null;
  };
  const axisWas = (c: SketchCurve) => {
    const l = (prior.links ?? []).find((x) => x.id === c.link);
    return l ? sketchAxisOf(l) : null;
  };
  edit.created.curves.filter((id) => !reserved.includes(id)).forEach((id, i) => {
    const was = priorPlain[i];
    if (was && was.id[0] === id[0] && axisNow(id) === axisWas(was)) adopt(id, was.id);
  });
  // A curve's own points: a line's and an arc's ends and centre, a spline's `p<n>`, an ellipse's major end.
  const own = (id: string) => /^(.+)\.(start|end|center|major|p\d+)$/.exec(id);
  const priorPoints = new Set(prior.points.map((q) => q.id));
  // An axis line's two points go with its line: by role when the line kept its id, never to another line's points.
  const ends = (c: SketchCurve | undefined) => (c?.type === "line" ? [c.start, c.end] : []);
  const axisEndsNow = new Map(edit.created.curves.filter((id) => axisNow(id) !== null).flatMap((id) => ends(m.curves.find((c) => c.id === id)).map((q, i) => [q, [id, i] as const])));
  const axisEndsWas = new Set(prior.curves.filter((c) => axisWas(c) !== null).flatMap(ends));
  // The middles of lines go with their lines, in whichever order the re-run made them.
  const middlesOf = (ids: readonly string[], cs: readonly SketchConstraint[]) => ids.filter((id) => !own(id)).flatMap((id) => madeMiddles([id], cs).slice(0, 1));
  const middles = new Map(middlesOf(prior.points.map((q) => q.id), prior.constraints).map(({ point, line }) => [line, point]));
  for (const { point, line } of middlesOf(edit.created.points, m.constraints)) adopt(point, middles.get(map.get(line) ?? line));
  const plain = prior.points.filter((q) => !own(q.id) && !axisEndsWas.has(q.id) && !given.has(q.id)).map((q) => q.id);
  let next = 0;
  for (const id of edit.created.points) {
    const axisEnd = axisEndsNow.get(id);
    if (axisEnd) {
      const was = prior.curves.find((c) => c.id === map.get(axisEnd[0]));
      adopt(id, ends(was)[axisEnd[1]]);
      continue;
    }
    const o = own(id);
    if (o) {
      const curve = map.get(o[1]!);
      const to = curve ? `${curve}.${o[2]}` : undefined;
      // A spline's and an ellipse's own points follow its id even where the earlier run had none by that name (an
      // amend that gave a spline more points), so `s1.p3` never names a point of another spline. A corner arc the prior
      // decision had retired comes back under its role id, its own points under that id too.
      if (to && (priorPoints.has(to) || /^(major|p\d+)$/.test(o[2]!) || priorReserved.has(curve!))) adopt(id, to);
    } else if (!map.has(id)) adopt(id, plain[next++]);
  }
  // A point the re-run merged away keeps the id the earlier run gave it: a curve's own point by its role, another the id
  // of the earlier run's merge at its place.
  const priorMerged: unknown[] = Array.isArray(prior.merged) ? prior.merged : [];
  (edit.merged ?? []).forEach((x, i) => {
    const o = own(x.point), was = (priorMerged[i] as { point?: unknown } | undefined)?.point;
    const curve = o ? map.get(o[1]!) : undefined;
    adopt(x.point, o ? (curve ? `${curve}.${o[2]}` : undefined) : typeof was === "string" && !own(was) ? was : undefined);
  });
  const mergedIds = (edit.merged ?? []).map((x) => x.point);
  const holds = (kind: SketchConstraint["kind"]) => {
    const r = constraintRefs(kind);
    return `${kind.kind}(${[...r.points, ...r.curves].join(",")})`;
  };
  if (edit.constraint && prior.primary) adopt(edit.constraint, prior.primary);
  const rest = prior.constraints.filter((c) => c.id !== prior.primary).map((c) => ({ id: c.id, holds: holds(c.kind) }));
  const renamed = (x: string) => map.get(x) ?? x;
  for (const c of m.constraints) {
    if (!made.has(c.id) || c.id === edit.constraint) continue;
    const key = holds(mapConstraintRefs(c.kind, renamed, renamed));
    adopt(c.id, rest.find((x) => x.holds === key && !given.has(x.id))?.id);
  }
  const recount = (ids: readonly string[]) => {
    m.counters = { ...counters };
    // The pattern ids too: one minted afresh (no earlier one to take back) is never minted again.
    for (const x of [...ids, ...(m.patterns ?? []).map((p) => p.id)]) {
      const n = /^([a-z]+)(\d+)$/.exec(x);
      if (n) m.counters[n[1]!] = Math.max(m.counters[n[1]!] ?? 0, Number(n[2]));
    }
  };
  // A re-run pattern keeps the id its earlier record gave it, so a later edit by that id still finds it (the re-run minted
  // the next `pat` id; recount puts the counter back).
  const was: unknown = Array.isArray(prior.patterns) ? (prior.patterns[0] as { id?: unknown } | undefined)?.id : undefined;
  if (edit.pattern && edit.mintedPattern && typeof was === "string" && /^pat\d+$/.test(was) && edit.pattern.pattern !== was && !(m.patterns ?? []).some((x) => x.id === was)) {
    const from = edit.pattern.pattern;
    m.patterns = (m.patterns ?? []).map((x) => (x.id === from ? { ...x, id: was } : x));
    edit = { ...edit, pattern: { ...edit.pattern, pattern: was } };
  }
  // The links the re-run made take the ids the earlier decision gave its links, by position: a later Break Link by id
  // still finds its link. A new link is one minted past `counters` (link ids are minted like any id of the sketch).
  const linkIds = adoptLinkIds(m, prior, counters);
  const wireIds = adoptWireIds(m, edit, prior, held);
  if (wireIds.renamed) edit = { ...edit, created: { ...edit.created, constraints: edit.created.constraints.map(wireIds.renamed), ...(edit.created.wires ? { wires: edit.created.wires.map(wireIds.renamed) } : {}) } };
  if (!map.size) {
    recount([...made, ...mergedIds, ...reserved, ...linkIds, ...wireIds.ids]);
    return edit;
  }
  const id = renamed;
  m.points = m.points.map((q) => (made.has(q.id) ? { ...q, id: id(q.id) } : q));
  m.curves = m.curves.map((c) => {
    return made.has(c.id) ? renameCurve(c, id(c.id), id) : c;
  });
  m.constraints = m.constraints.map((c) => (made.has(c.id) ? { ...c, id: id(c.id), kind: mapConstraintRefs(c.kind, id, id) } : c));
  if (m.patterns) m.patterns = m.patterns.map((x) => renamedPattern(x, id));
  if (m.offsets) m.offsets = m.offsets.map((o) => renamedOffset(o, id));
  if (m.splits) m.splits = m.splits.map((x) => ({ ...x, curve: id(x.curve), pieces: x.pieces.map(id) }));
  recount([...[...made, ...mergedIds, ...reserved].map(id), ...linkIds, ...wireIds.ids]);
  const hold = (h: Hold | undefined): Hold | undefined =>
    h ? { points: h.points.map(id), radii: h.radii.map(id), ...(h.mover ? { mover: { points: h.mover.points.map(id), radii: h.mover.radii.map(id), lines: h.mover.lines.map(id) } } : {}) } : undefined;
  const holdFirst = hold(edit.holdFirst), holdSecond = hold(edit.holdSecond);
  return {
    ...edit,
    created: { points: edit.created.points.map(id), curves: edit.created.curves.map(id), constraints: edit.created.constraints.map(id), dimensions: edit.created.dimensions.map(id), ...(edit.created.wires ? { wires: edit.created.wires } : {}) },
    ...(edit.constraint ? { constraint: id(edit.constraint) } : {}),
    ...(edit.incidental ? { incidental: edit.incidental.map(id) } : {}),
    ...(edit.merged ? { merged: edit.merged.map((x) => ({ ...x, point: id(x.point), curves: x.curves.map(id), constraints: x.constraints.map(id) })) } : {}),
    ...(holdFirst ? { holdFirst } : {}),
    ...(holdSecond ? { holdSecond } : {}),
    ...(edit.moved ? { moved: id(edit.moved) } : {}),
    ...(edit.pattern ? { pattern: { pattern: edit.pattern.pattern, ...(edit.pattern.center ? { center: id(edit.pattern.center) } : {}) } } : {}),
    ...(edit.dragged?.snap?.constraints ? { dragged: { ...edit.dragged, snap: { ...(edit.dragged.snap.constraint ? { constraint: id(edit.dragged.snap.constraint) } : {}), constraints: edit.dragged.snap.constraints.map(id) } } } : {}),
  };
}

/** adoptIds for 3D curves: the wires the re-run made take the ids of the prior decision's wires by position, those of a
 *  link by their place in it (a point's `q`
 *  for a point, a curve's `w` for a curve), and its 3D constraints those of the prior decision's by position. Renames them
 *  in the model; returns their ids as they now stand, and the rename when there was one. */
function adoptWireIds(m: SketchModel, edit: SketchEdit, prior: SketchDecision, held: ReadonlySet<string>): { ids: string[]; renamed?: (x: string) => string } {
  const made = new Set(edit.created.wires ?? []);
  const madeCons = new Set(edit.created.constraints.filter((id) => wireConstraintsOf(m).some((c) => c.id === id)));
  const map = new Map<string, string>(), given = new Set<string>();
  const adopt = (from: string, to: string | undefined) => {
    if (to === undefined || held.has(to) || given.has(to) || idTaken(m, to)) return;
    map.set(from, to);
    given.add(to);
  };
  const priorWires = (Array.isArray(prior.wires) ? prior.wires : []) as readonly { id?: unknown; link?: unknown }[];
  // A link's curves by their place in that link, which has its own id back by now: an amend that lays one more curve, or
  // onto one more face, moves the places of all the others.
  const linkOf = new Map(wiresOf(m).map((w) => [w.id, w.link])), groups = new Map<string | undefined, string[]>();
  for (const id of made) groups.set(linkOf.get(id), [...(groups.get(linkOf.get(id)) ?? []), id]);
  for (const [link, own] of groups) {
    const before = priorWires.filter((w) => (w?.link ?? undefined) === link);
    own.forEach((id, i) => {
      const was = before[i]?.id;
      if (typeof was === "string" && was[0] === id[0]) adopt(id, was);
    });
  }
  const priorCons: unknown[] = Array.isArray(prior.wireConstraints) ? prior.wireConstraints : [];
  [...madeCons].forEach((id, i) => {
    const was = (priorCons[i] as { id?: unknown } | undefined)?.id;
    if (typeof was === "string") adopt(id, was);
  });
  const renamed = (x: string) => map.get(x) ?? x;
  if (map.size) {
    m.wires = wiresOf(m).map((w) => (made.has(w.id) ? { ...w, id: renamed(w.id) } : w));
    m.wireConstraints = wireConstraintsOf(m).map((c) => (madeCons.has(c.id) || wireConstraintWires(c.kind).some((w) => made.has(w)) ? { id: renamed(c.id), kind: mapWireConstraint(c.kind, renamed) } : c));
  }
  return { ids: [...made, ...madeCons].map(renamed), ...(map.size ? { renamed } : {}) };
}

/** adoptIds for links: renames the links the re-run minted (past `counters`) to the ids of the prior decision's links,
 *  with the curves and points they own. A link takes the id of the prior link with the same source first (an amend that
 *  drops or reorders references, or skips one whose geometry the sketch already shows, moves the `ref` indices), then
 *  of the prior link at its `ref` index (a rebind changed its source). Returns the ids of the re-run's links as they now
 *  stand. */
function adoptLinkIds(m: SketchModel, prior: SketchDecision, counters: Readonly<Record<string, number>>): string[] {
  const minted = (x: string) => {
    const n = /^j(\d+)$/.exec(x);
    return n !== null && Number(n[1]) > (counters["j"] ?? 0);
  };
  const made = linksOf(m).filter((l) => minted(l.id));
  const fresh = made.map((l) => l.id);
  if (!fresh.length) return [];
  const held = new Set(linksOf(m).map((l) => l.id).filter((x) => !minted(x)));
  const map = new Map<string, string>();
  const given = new Set<string>();
  const was = (prior.links ?? []).filter((l) => typeof l.id === "string" && !held.has(l.id));
  const take = (from: SketchLink, match: (l: SketchLink) => boolean) => {
    if (map.has(from.id)) return;
    const to = was.find((l) => !given.has(l.id) && match(l));
    if (!to) return;
    map.set(from.id, to.id);
    given.add(to.id);
  };
  const key = (x: unknown) => JSON.stringify(x);
  for (const l of made) take(l, (p) => key(p.source) === key(l.source));
  // A sketch axis's link (ref -1) matches by its source only: an x axis's never takes a y axis's id.
  for (const l of made) take(l, (p) => p.ref === l.ref && sketchAxisOf(p) === null && sketchAxisOf(l) === null);
  if (map.size) {
    const id = (x: string) => map.get(x) ?? x;
    m.links = linksOf(m).map((l) => (map.has(l.id) ? { ...l, id: id(l.id) } : l));
    m.curves = m.curves.map((c) => (c.link !== undefined && map.has(c.link) ? { ...c, link: id(c.link) } : c));
    m.points = m.points.map((q) => (q.link !== undefined && map.has(q.link) ? { ...q, link: id(q.link) } : q));
    if (m.wires) m.wires = m.wires.map((w) => (w.link !== undefined && map.has(w.link) ? { ...w, link: id(w.link) } : w));
  }
  return fresh.map((x) => map.get(x) ?? x);
}

/** The edits that may not change linked reference geometry, with the word upstream's refusal names them by. */
const KEEPS_LINKS: Readonly<Record<string, string>> = { "sketch.trim": "Trim", "sketch.trim.path": "Trim", "sketch.extend": "Extend", "sketch.break": "Break", "sketch.fillet": "Fillet", "sketch.chamfer.equal_distance": "Chamfer", "sketch.chamfer.two_distance": "Chamfer", "sketch.chamfer.distance_angle": "Chamfer", "sketch.move": "Move", "sketch.mirror": "Mirror" };

/** sketch.replace's `values`, as the numbers they come to: a length in mm, an angle in radians. */
function valuesOf(p: Record<string, unknown>): { dimension: string; value: number; angle: boolean }[] {
  return ((p["values"] ?? []) as { dimension: string; length?: number; angle?: number }[]).map((v) => (v.angle !== undefined ? { dimension: v.dimension, value: (v.angle * Math.PI) / 180, angle: true } : { dimension: v.dimension, value: v.length!, angle: false }));
}

/** Applies a sketch command to `m` in place. Throws RangeError with an upstream-worded reason when the params do
 *  not fit the sketch; the caller restores the model then. Linked reference geometry (sketch/link.ts) is fixed: an edit
 *  that would change it is refused as upstream's curve_by_id does ("projected from the model — use Break Link"); a copy
 *  of it (Mirror, Move with copy) is built as new, normal geometry. `read`: the references a Project, Intersect or Include 3D step
 *  reads, as replay read them. */
export function applySketchEdit(command: SketchStepCommand, p: Record<string, unknown>, m: SketchModel, solve?: Solve, read?: ReadRefs, owner?: Frame, plane?: Frame): SketchEdit {
  if (command === "canvas.to_sketch") return applyTraced(p, m);
  const action = KEEPS_LINKS[command];
  // Snapshotted only for the edits that may not change linked geometry.
  const linked = action && linksOf(m).length ? new Map([...m.curves.filter((c) => c.link !== undefined).map((c) => [c.id, JSON.stringify({ ...c, construction: false })] as const), ...m.points.filter((q) => q.link !== undefined).map((q) => [q.id, JSON.stringify(q)] as const)]) : null;
  // A group keeps its shape: what changes one member alone, or drives wholly inside it, is refused (sketch/groups.ts).
  // A replacement takes the groups away with all else.
  const guard = command === "sketch.replace" ? null : groupGuard(m, command === "sketch.group.open" && typeof p["group"] === "string" ? p["group"] : undefined);
  let edit = applyEdit(command, p, m, solve, read, owner, plane);
  if (guard) {
    const held = m.constraints.length;
    guard(m, command === "sketch.delete" || command === "sketch.remove_link");
    pruneGroups(m);
    if (m.constraints.length !== held && edit.incidental) edit = { ...edit, incidental: edit.incidental.filter((id) => m.constraints.some((c) => c.id === id)) };
  }
  if (linked) {
    const now = new Map([...m.curves.map((c) => [c.id, JSON.stringify({ ...c, construction: false })] as const), ...m.points.map((q) => [q.id, JSON.stringify(q)] as const)]);
    const changed = [...linked].find(([id, was]) => now.get(id) !== was);
    const owner = changed && [...m.curves, ...m.points].find((x) => x.id === changed[0])?.link;
    if (owner !== undefined && linksOf(m).some((l) => l.id === owner && l.kind === "text")) throw new RangeError(`\`${changed![0]}\` is part of the text ${owner}, which changes as a whole with the step that made it (timeline.edit: \`at\`, \`angle\`, \`height\`…); sketch.break_link makes it ordinary curves`);
    if (changed) throw new RangeError(`\`${changed[0]}\` is projected from the model — use Break Link on it, then ${action} again`);
  }
  return edit;
}

function applyEdit(command: SketchEditCommand, p: Record<string, unknown>, m: SketchModel, solve?: Solve, read?: ReadRefs, owner?: Frame, plane?: Frame): SketchEdit {
  const before = sketchIds(m);
  const first = m.points.length;
  const created = (): Created => createdBetween(before, m);
  // A constraint's or dimension's model operands are projected first, in the same step, and stand for what they project to.
  if (OPERAND_KEYS[command]) p = projectOperands(command, p, m, read);
  const connect = p["connect"] !== false;
  /** Draws, then connects the new points that land on existing ones and drops axis constraints already implied. The ties
   *  and `inferred` are incidental (SketchDecision); any other constraint the drawing made (a snap's) holds what the user
   *  picked. */
  const draw = (curves: string[], inferred: string[] = []): SketchEdit => {
    if (p["construction"] === true) for (const id of curves) curveById(m, id).construction = true;
    const { ties, merged } = connect ? connectPoints(m, first) : { ties: [], merged: [] };
    dropImpliedAxes(m, inferred);
    return { created: created(), strict: false, incidental: [...inferred, ...ties], ...(merged.length ? { merged } : {}) };
  };
  switch (command) {
    case "sketch.rectangle.two_point": {
      const r = rectangleTwoPoint(m, vec2(p["p0"], "p0"), vec2(p["p1"], "p1"), connect);
      if (p["construction"] === true) for (const id of r.curves) curveById(m, id).construction = true;
      // Its axis constraints hold its own sides; its ties are where it landed.
      const made = created();
      return { created: made, strict: false, incidental: made.constraints, ...(r.merged.length ? { merged: r.merged } : {}) };
    }
    case "sketch.line": {
      const list = p["points"];
      if (!Array.isArray(list) || list.length < 2) throw new RangeError("a line needs 2 or more points");
      const closed = p["closed"] === true, infer = p["infer"] === true;
      const args = list.map((v) => pointArg(m, v));
      const n = args.length, segs = closed ? n : n - 1;
      const ids: (string | undefined)[] = args.map((a) => a.ref);
      const curves: string[] = [], cons: string[] = [];
      // The point an end ends up on: a ref to a point that existed before the command, or else the existing point
      // connectPoints ties it to (the first within the connect distance), or its own ref (a point this command made: a
      // polyline's previous end, a mid: or on: snap). Two ends that would both be tied to one point are caught however
      // far apart they are, on every segment.
      const old = m.points.slice(0, first);
      const landsOn = (q: PointArg) =>
        q.ref !== undefined && old.some((o) => o.id === q.ref) ? q.ref : ((connect ? old.find((o) => dist(o.pos, q.pos) < CONNECT_TOL)?.id : undefined) ?? q.ref);
      for (let i = 0; i < segs; i++) {
        const j = (i + 1) % n;
        const a = args[i]!, b = args[j]!;
        const pa: PointArg = ids[i] ? { pos: a.pos, ref: ids[i]! } : { pos: a.pos };
        const pb: PointArg = ids[j] ? { pos: b.pos, ref: ids[j]! } : { pos: b.pos };
        // Ends closer than the connect distance would both be connected to one point (upstream #11595); so would two
        // ends that each land on the same existing point (a NuoCAD addition: upstream compares the ends only).
        const on = landsOn(pa);
        if (dist(pa.pos, pb.pos) < CONNECT_TOL || (on !== undefined && on === landsOn(pb))) throw new RangeError("zero-length line");
        const l = addLineAt(m, pa, pb);
        ids[i] = l.start, ids[j] = l.end;
        if (infer) {
          const d: Vec2 = [pb.pos[0] - pa.pos[0], pb.pos[1] - pa.pos[1]], len = Math.hypot(d[0], d[1]);
          let axis = false;
          if (Math.abs(d[1]) <= len * 1e-9) cons.push(addConstraint(m, { kind: "horizontal", curve: l.id }).id), (axis = true);
          else if (Math.abs(d[0]) <= len * 1e-9) cons.push(addConstraint(m, { kind: "vertical", curve: l.id }).id), (axis = true);
          const k = inferAtStart(m, l.id, axis);
          if (k) cons.push(addConstraint(m, k).id);
        }
        curves.push(l.id);
      }
      return draw(curves, cons);
    }
    case "sketch.circle.center": {
      const r = radiusArg(p);
      const c = addCircle(m, pointArg(m, p["center"], "center"), r);
      // A through point that names a point stays on the circle (upstream #3099): with a placed centre it sets the radius.
      if (p["through"] !== undefined) {
        const t = pointArg(m, p["through"], "through");
        if (t.ref) addConstraint(m, { kind: "point_on_curve", point: t.ref, curve: c.id });
      }
      return draw([c.id]);
    }
    case "sketch.arc.three_point": {
      const a = pointArg(m, p["start"], "start"), b = pointArg(m, p["end"], "end");
      // A through point that names a point keeps it on the arc (upstream #2166).
      const t = pointArg(m, p["through"], "through");
      const circle = circumcircle(a.pos, t.pos, b.pos);
      if (!circle) throw new RangeError("the points are collinear");
      const o = circle.center;
      // Counter-clockwise from start to end must pass the through point; otherwise the arc runs from end to start.
      const ang = (q: Vec2) => Math.atan2(q[1] - o[1], q[0] - o[0]);
      const span = (from: number, to: number) => (((to - from) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
      const ccw = span(ang(a.pos), ang(t.pos)) < span(ang(a.pos), ang(b.pos));
      // Clockwise: stored counter-clockwise from the end and reversed, its own points named by the role the user drew
      // them in, so `<id>.start` is where the drawing started (TODOS.md "Name a clockwise three-point arc's own points").
      const arc = ccw ? addArc(m, { pos: o }, a, b) : addArcReversed(m, { pos: o }, a, b);
      if (t.ref) addConstraint(m, { kind: "point_on_curve", point: t.ref, curve: arc.id });
      return draw([arc.id]);
    }
    case "sketch.arc.center_point": {
      const c = pointArg(m, p["center"], "center"), a = pointArg(m, p["start"], "start");
      if (p["sweep"] !== undefined) {
        // Start point and signed sweep (degrees); a clockwise arc keeps `<id>.start` at the start.
        const sw = p["sweep"];
        if (typeof sw !== "number" || !(Math.abs(sw) > 1e-9 && Math.abs(sw) < 360)) throw new RangeError("sweep must be between -360 and 360 degrees (not 0)");
        const r = dist(a.pos, c.pos), t = Math.atan2(a.pos[1] - c.pos[1], a.pos[0] - c.pos[0]) + (sw * Math.PI) / 180;
        const end: PointArg = { pos: [c.pos[0] + r * Math.cos(t), c.pos[1] + r * Math.sin(t)] };
        const arc = sw > 0 ? addArc(m, c, a, end) : addArcReversed(m, c, a, end);
        return draw([arc.id]);
      }
      const b = pointArg(m, p["end"], "end");
      if (p["clockwise"] !== undefined && typeof p["clockwise"] !== "boolean") throw new RangeError("clockwise must be true or false");
      if (p["clockwise"] === true) {
        // Clockwise from start to end (upstream #6645): stored counter-clockwise from the end and reversed, as a negative
        // sweep is; the start keeps the radius and `<id>.start`, a new end goes onto the circle through the start.
        const r = dist(a.pos, c.pos), d = sub(b.pos, c.pos), len = Math.hypot(d[0], d[1]);
        if (!(len > 1e-12)) throw new RangeError("end must not be on center");
        const end: PointArg = b.ref ? b : { pos: [c.pos[0] + (d[0] / len) * r, c.pos[1] + (d[1] / len) * r] };
        return draw([addArcReversed(m, c, a, end).id]);
      }
      const arc = addArc(m, c, a, b);
      return draw([arc.id]);
    }
    case "sketch.rectangle.center": {
      // Upstream rect_center: both diagonals construction, the centre held at the middle of the first (a second midpoint
      // would be redundant: a parallelogram's diagonals bisect each other).
      const c = vec2(p["center"], "center"), k = vec2(p["corner"], "corner");
      const hx = Math.abs(k[0] - c[0]), hy = Math.abs(k[1] - c[1]);
      if (hx < 1e-9 || hy < 1e-9) throw new RangeError("the corner must differ from the centre in x and y");
      const { lines: l, points: q } = polygonLines(m, [[c[0] - hx, c[1] - hy], [c[0] + hx, c[1] - hy], [c[0] + hx, c[1] + hy], [c[0] - hx, c[1] + hy]]);
      const cons = rectangleAxes(m, l);
      const diag = addLine(m, q[0]!, q[2]!, true);
      addLine(m, q[1]!, q[3]!, true);
      const centre = addPoint(m, c);
      cons.push(addConstraint(m, { kind: "midpoint", point: centre.id, curve: diag.id }).id);
      return draw(l, cons);
    }
    case "sketch.rectangle.three_point": {
      // Upstream rect_three_point: the first edge p0 to p1, the opposite edge through p2; its sides are held square to
      // each other, not to the sketch axes.
      const a = vec2(p["p0"], "p0"), b = vec2(p["p1"], "p1"), c = vec2(p["p2"], "p2");
      const len = dist(a, b);
      if (len < 1e-9) throw new RangeError("p0 and p1 must differ");
      const n: Vec2 = [-(b[1] - a[1]) / len, (b[0] - a[0]) / len];
      const w = (c[0] - a[0]) * n[0] + (c[1] - a[1]) * n[1];
      if (Math.abs(w) < 1e-9) throw new RangeError("p2 must not be on the first edge");
      const { lines: l } = polygonLines(m, [a, b, [b[0] + n[0] * w, b[1] + n[1] * w], [a[0] + n[0] * w, a[1] + n[1] * w]]);
      const cons = [
        addConstraint(m, { kind: "perpendicular", a: l[0]!, b: l[1]! }).id,
        addConstraint(m, { kind: "parallel", a: l[0]!, b: l[2]! }).id,
        addConstraint(m, { kind: "parallel", a: l[1]!, b: l[3]! }).id,
      ];
      return draw(l, cons);
    }
    case "sketch.circle.two_point": {
      const a = vec2(p["p0"], "p0"), b = vec2(p["p1"], "p1");
      const r = dist(a, b) / 2;
      if (r < 1e-9) throw new RangeError("the points must differ");
      const c = addCircle(m, { pos: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] }, r);
      return draw([c.id]);
    }
    case "sketch.circle.three_point": {
      // A click snapped to a point keeps the circle on it (upstream #9858), as the 3-Point Arc's clicks do.
      const qs = (["p0", "p1", "p2"] as const).map((k) => pointArg(m, p[k], k));
      const circle = circumcircle(qs[0]!.pos, qs[1]!.pos, qs[2]!.pos);
      if (!circle) throw new RangeError("the points are collinear");
      const c = addCircle(m, { pos: circle.center }, circle.r);
      for (const q of qs) if (q.ref) addConstraint(m, { kind: "point_on_curve", point: q.ref, curve: c.id });
      return draw([c.id]);
    }
    case "sketch.polygon.inscribed":
    case "sketch.polygon.circumscribed": {
      const c = vec2(p["center"], "center"), r = radiusArg(p), n = sidesArg(p);
      const a = (angleArg(p, "angle") ?? 90) * (Math.PI / 180);
      if (command === "sketch.polygon.inscribed") return draw(...regularPolygon(m, c, r, a, n, true));
      return draw(...regularPolygon(m, c, r / Math.cos(Math.PI / n), a + Math.PI / n, n, false));
    }
    case "sketch.polygon.edge": {
      const a = vec2(p["p0"], "p0"), b = vec2(p["p1"], "p1"), n = sidesArg(p);
      const on = edgePolygon(a, b, n);
      if (!on) throw new RangeError("the points must differ");
      return draw(...regularPolygon(m, on.c, on.rv, on.start, n, true));
    }
    case "sketch.spline.fit_point": return draw([drawSpline(m, p, false)]);
    case "sketch.spline.control_point": {
      const id = drawSpline(m, p, true);
      if (p["control_polygon"] !== true) return draw([id]);
      const sides = controlPolygon(m, id);
      return { ...draw([id]), reply: () => ({ control_polygon: sides }) };
    }
    // Construction marks the ellipse (draw marks the curves it is given): its axes are construction lines anyway.
    case "sketch.ellipse": return draw([drawEllipse(m, p)[0]!]);
    case "sketch.slot.center_to_center":
      return draw(...straightSlot(m, vec2(p["p0"], "p0"), vec2(p["p1"], "p1"), widthArg(p)));
    case "sketch.slot.overall": {
      const a = vec2(p["p0"], "p0"), b = vec2(p["p1"], "p1"), w = widthArg(p);
      if (dist(a, b) < 1e-9) throw new RangeError("the slot ends must differ");
      const centres = slotOverallCentres(a, b, w);
      if (!centres) throw new RangeError("the slot must be longer than it is wide");
      return draw(...straightSlot(m, ...centres, w));
    }
    case "sketch.slot.center_point": {
      const c = vec2(p["center"], "center"), e = vec2(p["end"], "end");
      return draw(...straightSlot(m, ...slotCentrePointCentres(c, e), widthArg(p)));
    }
    case "sketch.line.midpoint": {
      // Upstream midpoint_line: the line runs from the end's mirror image through `mid` to `end`, held at its middle by
      // the midpoint (a point picked there, else a new one). Its ends tie to nothing (upstream draws it with `edit`).
      const end = vec2(p["end"], "end");
      const mid = pointArg(m, p["mid"], "mid");
      const start: Vec2 = [2 * mid.pos[0] - end[0], 2 * mid.pos[1] - end[1]];
      if (dist(start, end) < 1e-9) throw new RangeError("the end must differ from the midpoint");
      const l = addLineAt(m, { pos: start }, { pos: end });
      const q = mid.ref ?? addPoint(m, mid.pos).id;
      addConstraint(m, { kind: "midpoint", point: q, curve: l.id });
      if (p["construction"] === true) l.construction = true;
      return { created: created(), strict: false };
    }
    case "sketch.arc.tangent":
      return tangentArc(m, p, created);
    case "sketch.point": {
      // A point snapped while drawing (upstream #4691): the snap makes it, held by its constraint, as it does a line's
      // end, and ties it to nothing else. Upstream's snaps to the model (vertex, on_edge) wait for sketch.project.
      const v = p["point"];
      if (typeof v === "string" && (v.startsWith("mid:") || v.startsWith("on:") || v.startsWith("x:"))) {
        pointArg(m, v);
        return { created: created(), strict: false };
      }
      if (!Array.isArray(v)) throw new RangeError(`point must be [x, y], "mid:<line>", "on:<curve>:x,y" or "x:<a>+<b>:x,y"`);
      addPoint(m, vec2(v, "point"));
      return draw([]);
    }
    case "sketch.point3d":
    case "sketch.line3d":
    case "sketch.arc3d":
    case "sketch.spline3d":
    case "sketch.spline3d.control_point":
      return draw3d(command, p, m, created, owner);
    case "sketch.options": {
      const view: { three_d?: true; hide_grid?: true; slice?: true } = { ...m.view };
      for (const [key, field, on] of [["sketch_3d", "three_d", true], ["grid", "hide_grid", false], ["slice", "slice", true]] as const) {
        const v = p[key];
        if (v === undefined) continue;
        if (typeof v !== "boolean") throw new RangeError(`\`${key}\` must be true or false`);
        if (v === on) view[field] = true;
        else delete view[field];
      }
      if (Object.keys(view).length) m.view = view;
      else delete m.view;
      return { created: created(), strict: false };
    }
    case "sketch.constraint.horizontal_vertical": {
      const mode = p["mode"];
      if (mode !== undefined && mode !== "horizontal" && mode !== "vertical") throw new RangeError("mode must be horizontal or vertical");
      if (p["points"] !== undefined) {
        const pts = p["points"];
        if (!Array.isArray(pts) || pts.length < 2 || pts.length > MAX_ALIGN_POINTS) throw new RangeError(`points needs 2 to ${MAX_ALIGN_POINTS} distinct point references`);
        // Every pick is checked before any midpoint is placed; a midpoint a point already holds is that point.
        const targets = pts.map((v, i): AlignTarget => {
          const t = alignTarget(m, v, `points[${i}]`);
          const held = "midpoint" in t ? heldMidpoint(m, t.midpoint) : null;
          return held !== null ? { point: held } : t;
        });
        if (new Set(targets.map((t) => ("point" in t ? `p:${t.point}` : `m:${t.midpoint}`))).size !== targets.length) throw new RangeError("alignment needs distinct points");
        const [a, b, ...more] = targets.map((t) => materialize(m, t)) as [string, string, ...string[]];
        // Each point lines up with the first, which stays, along the axis of the first pair (upstream #34264).
        const d = sub(pointById(m, b).pos, pointById(m, a).pos);
        const kind = (mode ? mode === "horizontal" : Math.abs(d[0]) >= Math.abs(d[1])) ? ("horizontal_points" as const) : ("vertical_points" as const);
        if (!more.length) return constrain(m, created, { kind, a, b }, [{ point: a }], { point: b });
        const rest = [b, ...more], ids = rest.map((q) => addConstraint(m, { kind, a, b: q }).id);
        const others = rest.map((point): Ent => ({ point }));
        return { created: created(), strict: true, constraint: ids[0]!, removes: ids.length, holdFirst: holdWhile(m, [{ point: a }], others), holdSecond: holdWhile(m, others, [{ point: a }]) };
      }
      const l = curveRef(m, p["line"], "line");
      const [a, b] = lineEnds(m, curveById(m, l));
      const d = sub(b, a);
      const horizontal = mode ? mode === "horizontal" : Math.abs(d[0]) >= Math.abs(d[1]);
      return constrain(m, created, { kind: horizontal ? "horizontal" : "vertical", curve: l }, null, null);
    }
    case "sketch.constraint.coincident": {
      // A line's middle, {midpoint: <line>} as a selected midpoint is sent (upstream #10311): the point a Midpoint
      // constraint holds there stands for it, placed with one when there is none.
      const middle = (k: "a" | "b"): string | null => {
        const v = p[k];
        if (v === null || typeof v !== "object" || Array.isArray(v)) return null;
        const line = curveRef(m, (v as { midpoint?: unknown }).midpoint, `${k}.midpoint`);
        if (curveById(m, line).type !== "line") throw new RangeError(`${k}: a midpoint needs a line, and ${line} is not one`);
        return materialize(m, { midpoint: line });
      };
      const midA = middle("a"), midB = middle("b");
      const aRef = midA ?? str(p["a"], "a"), bRef = midB ?? str(p["b"], "b");
      const pa = resolvePoint(m, aRef), pb = resolvePoint(m, bRef);
      if ((midA || midB) && pa === pb) throw new RangeError("that point is already the line's midpoint");
      // A point onto a sketch axis, `x` or `y`, either pick order (upstream curve_or_axis): the axis's linked line.
      const axis = (r: string) => {
        const id = sketchAxisLine(m, r);
        return id === null ? undefined : curveById(m, id);
      };
      const ca = m.curves.find((c) => c.id === aRef) ?? (!midA && !pa && pb ? axis(aRef) : undefined);
      const cb = m.curves.find((c) => c.id === bRef) ?? (!midB && pa && !pb ? axis(bRef) : undefined);
      // Two circles or arcs (upstream #5038): the second lies on the first, Concentric and Equal in one step, the first
      // staying put. A half already there is not added again.
      if (!pa && !pb && ca && cb && (ca.type === "circle" || ca.type === "arc") && (cb.type === "circle" || cb.type === "arc") && ca.id !== cb.id) {
        const pair = (x: string, y: string) => (x === ca.id && y === cb.id) || (x === cb.id && y === ca.id);
        const has = (kind: "concentric" | "equal") => m.constraints.some((c) => !c.driven && c.kind.kind === kind && pair(c.kind.a, c.kind.b));
        const ids: string[] = [];
        if (!has("concentric")) ids.push(addConstraint(m, { kind: "concentric", a: ca.id, b: cb.id }).id);
        if (!has("equal")) ids.push(addConstraint(m, { kind: "equal", a: ca.id, b: cb.id }).id);
        if (!ids.length) throw new RangeError("these circles already lie on each other");
        const first: Ent[] = [{ curve: ca.id }], second: Ent = { curve: cb.id };
        return { created: created(), strict: true, constraint: ids[0]!, holdFirst: holdWhile(m, first, [second]), holdSecond: holdWhile(m, [second], first) };
      }
      // Two lines lie along one line: Collinear, the first staying (upstream 935fe72f8, #18281/#18232).
      if (!pa && !pb && ca?.type === "line" && cb?.type === "line") {
        if (ca.id === cb.id) throw new RangeError("choose two distinct lines");
        const held = m.constraints.find((c) => c.kind.kind === "collinear" && ((c.kind.a === ca.id && c.kind.b === cb.id) || (c.kind.a === cb.id && c.kind.b === ca.id)));
        if (held) throw new RangeError(`${ca.id} and ${cb.id} are already collinear (${held.id})`);
        return constrain(m, created, { kind: "collinear", a: ca.id, b: cb.id }, [{ curve: ca.id }], { curve: cb.id });
      }
      if (!pa && !pb && (ca?.type === "line") !== (cb?.type === "line") && ca && cb) throw new RangeError("two curves must both be straight lines, or both circles or arcs; otherwise choose a point and a curve");
      if (!pa && ca && pb) return constrain(m, created, { kind: "point_on_curve", point: pb, curve: ca.id }, [{ curve: ca.id }], { point: pb });
      if (!pa) throw new RangeError(`unknown sketch point ${aRef}`);
      if (pb) {
        if (pa === pb) throw new RangeError("choose two distinct points");
        const existing = m.constraints.find((c) => c.kind.kind === "coincident" && ((c.kind.a === pa && c.kind.b === pb) || (c.kind.a === pb && c.kind.b === pa)));
        if (existing) throw new RangeError(`${pa} and ${pb} are already coincident (${existing.id})`);
        // Said before the solve, which finds no solution there: the spline has no curve to solve with.
        const spline = m.curves.find((c) => c.type === "spline" && c.points.some((q, i) => i > 0 && [q, c.points[i - 1]].every((id) => id === pa || id === pb) && q !== c.points[i - 1]));
        if (spline) throw new RangeError(consecutiveTogether(spline.id));
        // Two points curves are built on merge into one once the solve holds (upstream c_coincident, #20489): the older
        // stays, where the solve put it.
        const pair = coincidentMergePair(m, pa, pb);
        return { ...constrain(m, created, { kind: "coincident", a: pa, b: pb }, [{ point: pa }], { point: pb }), ...(pair ? { mergeAfterSolve: pair } : {}) };
      }
      if (!cb) throw new RangeError(`unknown entity ${bRef}`);
      return constrain(m, created, { kind: "point_on_curve", point: pa, curve: cb.id }, [{ point: pa }], { curve: cb.id });
    }
    case "sketch.constraint.curvature": {
      // Upstream c_smooth: curves `a` and `b`, curvature continuous where they share an end (the first stays).
      const a = curveRef(m, p["a"], "a"), b = curveRef(m, p["b"], "b");
      return constrain(m, created, { kind: "smooth", a, b }, [{ curve: a }], { curve: b });
    }
    case "sketch.constraint.tangent":
    case "sketch.constraint.equal":
    case "sketch.constraint.parallel":
    case "sketch.constraint.perpendicular":
    case "sketch.constraint.concentric":
    case "sketch.constraint.collinear": {
      if (command === "sketch.constraint.equal" && p["curves"] !== undefined) return equalCurves(m, p, created);
      if (command === "sketch.constraint.tangent") {
        const atEnd = tangentAtEnd(m, p, created);
        if (atEnd) return atEnd;
      }
      if (command === "sketch.constraint.concentric") {
        const pointed = concentricPoint(m, p, created);
        if (pointed) return pointed;
      }
      // Tangent, Parallel, Perpendicular and Collinear take `x` / `y` for the sketch's axes (upstream two_curves_or_axes).
      const takesAxis = command !== "sketch.constraint.equal" && command !== "sketch.constraint.concentric";
      const operand = takesAxis ? curveOrAxisRef : curveRef;
      const a = operand(m, p["a"], "a"), b = operand(m, p["b"], "b");
      const kind = command.slice("sketch.constraint.".length) as "tangent" | "equal" | "parallel" | "perpendicular" | "concentric" | "collinear";
      return constrain(m, created, { kind, a, b }, [{ curve: a }], { curve: b });
    }
    case "sketch.auto_constrain": {
      if (!solve) throw new RangeError("sketch.auto_constrain needs the solver");
      autoConstrain(m, p, solve);
      return { created: created(), strict: false };
    }
    case "sketch.auto_constrain_from_datum": {
      const numbers = (key: string, otherwise: number) => (typeof p[key] === "number" ? p[key] : otherwise);
      const list = (key: string) => (Array.isArray(p[key]) ? { [key]: p[key] as string[] } : {});
      const done = constrainFromDatum(m, { datum: str(p["datum"], "datum"), ...(list("include") as { include?: Include[] }), ...list("entities"), tolerance: numbers("tolerance", 0.01), angle: (numbers("angle_tolerance", 1) * Math.PI) / 180 }, judge(command, solve));
      return { created: created(), strict: false, incidental: done.added.map((a) => a.constraint), reply: () => ({ ...done }), ...(done.added.length ? {} : { unchanged: true as const }) };
    }
    case "sketch.loose_ends.tie": {
      const list = (key: string) => (Array.isArray(p[key]) ? { [key]: p[key] as string[] } : {});
      const done = tieLooseEnds(m, { ...list("points"), ...list("leave"), ...(typeof p["within"] === "number" ? { within: p["within"] } : {}), ...(typeof p["max_move"] === "number" ? { maxMove: p["max_move"] } : {}) }, judge(command, solve));
      return { created: created(), strict: false, incidental: done.tied.map((t) => t.constraint), reply: () => ({ ...done }), ...(done.tied.length ? {} : { unchanged: true as const }) };
    }
    case "sketch.toggle_diameter": {
      const id = str(p["constraint"], "constraint"), diameter = p["diameter"] === true, now = withDiameter(m, id, diameter);
      if (now) m.constraints = m.constraints.map((c) => (c.id === id ? now : c));
      const reply = (x: SketchModel) => {
        const c = x.constraints.find((k) => k.id === id)!;
        return { constraint: id, diameter: showsDiameter(x, c) === true, value: (c.kind as DimensionKind).value, changed: now !== null, scaled_by: c.scaled ?? 1 };
      };
      return { created: created(), strict: false, reply, ...(now ? {} : { unchanged: true as const }) };
    }
    case "sketch.constraint.polygon": {
      const list = p["lines"];
      if (!Array.isArray(list)) throw new RangeError("lines must list the lines of a closed chain");
      const { constraints } = constrainPolygon(m, list.map((v, i) => curveRef(m, v, `lines[${i}]`)));
      return { created: created(), strict: true, constraint: constraints[0]! };
    }
    case "sketch.constraint.along_axis": {
      const axis = p["axis"];
      if (axis !== "x" && axis !== "y" && axis !== "z") throw new RangeError("axis must be x, y or z");
      const lines = namedOnes(p, "line", "lines");
      for (const id of lines) if (!isLineWire(wireById(m, id))) throw new RangeError(wireById(m, id) ? `\`${id}\` is not a 3D line` : `no 3D line \`${id}\``);
      const constraints = lines.map((line) => addWireConstraint(m, (prefix) => fresh(m, prefix), { type: "along_axis", line, axis }));
      return { created: created(), strict: false, reply: () => ({ constraints }) };
    }
    case "sketch.constraint.pierce": {
      const g = read?.geom[0], pierced = read?.pierced, point = pointRef(m, p["point"], "point");
      if (g instanceof Error) throw g;
      if (!g || !pierced) throw new RangeError("the step's reference was not read");
      const { link, points: [there] } = addLink(m, "intersect", refJson(read.refs[0]!), g, 0);
      m.links = linksOf(m).map((l) => (l.id === link ? { ...l, crossing: structuredClone(pierced.record) } : l));
      const words = { "1": "up", "0": "touch", "-1": "down" } as const, row = (x: Through, i: number) => ({ crossing: i + 1, at: [...x.at], way: words[`${x.way}`] });
      return {
        ...constrain(m, created, { kind: "coincident", a: there!, b: point }, [{ point: there! }], { point }),
        reply: () => ({ link, point, crossing: pierced.record.index + 1, at: [...pierced.all[pierced.record.index]!.at], crossings: pierced.all.map(row) }),
      };
    }
    case "sketch.fit_curves_to_section": {
      const g = read?.geom[0], cut = read?.section;
      if (g instanceof Error) throw g;
      if (!cut) throw new RangeError("the step's body was not read");
      const { name, mesh } = cut.source, tolerance = typeof p["tolerance"] === "number" ? p["tolerance"] : FIT_TOLERANCE.default;
      const near = Array.isArray(p["near"]) ? p["near"].map((v, i) => vec2(v, `near[${i}]`)) : undefined;
      const fit = drawSection(m, cut.contours, { tolerance, curves: (p["curves"] ?? "auto") as FitCurves, construction: p["construction"] === true, ...(near ? { near } : {}) }, name);
      const worst = fit.rows.reduce((a, b) => (b.measured.mm > a.measured.mm ? b : a)).measured;
      const reply = (now: SketchModel) => {
        let at = fit.after;
        return {
          body: { name, kind: mesh ? "mesh" : "solid" },
          contours: fit.rows.map(({ curves, closed, length, exact, measured }) => ({
            curves: now.curves.slice(at, (at += curves)).map((c) => c.id), closed, length_mm: length, exact, deviation_mm: measured.mm, at: [...measured.at], ...(measured.facets ? { facets_mm: measured.facets.mm } : {}),
          })),
          deviation_mm: worst.mm,
          left_out: { small: fit.small, drawn_already: fit.present },
        };
      };
      return { created: created(), strict: false, reply, section: { body: name, mesh, tolerance, deviation: Math.round(worst.mm * 1e6) / 1e6, ...(fit.twins.length ? { twins: fit.twins } : {}) } };
    }
    case "sketch.constraint.on_plane": {
      const on = heldPlane(p, read);
      const points = namedOnes(p, "point", "points").map((ref) => wirePointAt(m, ref));
      const constraints = points.map((point) => addWireConstraint(m, (prefix) => fresh(m, prefix), { type: "on_plane", point, plane: on }));
      return { created: created(), strict: false, reply: () => ({ constraints }) };
    }
    case "sketch.helix":
    case "sketch.intersection_curve": {
      if (!read) throw new RangeError("the step's references were not read");
      const g = read.geom[0], sources = read.refs.map(refJson);
      if (g instanceof Error) throw g;
      if (!g) throw new RangeError("the step's references cannot be read");
      const made = addWireLink(m, "include", command === "sketch.helix" ? { helix: sources[0] } : { intersection: sources }, g, 0);
      const h = read.notes?.helix;
      return { created: created(), strict: false, reply: () => (h ? { link: made.link, curve: made.wires![0]!, turns: h.turns, pitch: h.pitch, height: h.height, radius_start: h.radiusStart, radius_end: h.radiusEnd, start: [...h.start], end: [...h.end] } : { link: made.link, curves: [...made.wires!] }) };
    }
    case "sketch.project_to_surface": {
      if (!read) throw new RangeError("the step's references were not read");
      const { curves, faces } = projected(p), sources = read.refs.map(refJson);
      const links: { link: string; curve: unknown; face: unknown; curves: string[] }[] = [], skipped: { curve: unknown; reason: string }[] = [], cut: string[] = [];
      for (let c = 0; c < curves; c++) {
        const before = links.length, tried = new Set<string>();
        let missed: Error | undefined;
        for (let f = 0; f < faces; f++) {
          const g = read.geom[c * faces + f], face = sources[curves + f]!;
          // A face named twice counts once.
          if (tried.has(JSON.stringify(face))) continue;
          tried.add(JSON.stringify(face));
          if (g instanceof MissesFace) {
            missed ??= g;
            continue;
          }
          if (g instanceof Error) throw g;
          if (!g) throw new RangeError("the step's references cannot be read");
          const made = addWireLink(m, "project", { on_surface: { curve: sources[c], face } }, g, c * faces + f);
          links.push({ link: made.link, curve: sources[c], face, curves: [...made.wires!] });
          if (read.notes?.cut?.includes(c * faces + f)) cut.push(made.link);
        }
        if (links.length === before && missed) skipped.push({ curve: sources[c], reason: missed.message });
      }
      if (!links.length) throw new RangeError(skipped[0]!.reason);
      const warning = `${skipped.length} of ${curves} curves miss the face${faces > 1 ? "s" : ""} and were left out`;
      return { created: created(), strict: false, reply: () => ({ links, ...(skipped.length ? { skipped, warning } : {}), ...(cut.length ? { cut_at_edge: cut } : {}) }) };
    }
    case "sketch.constraint.midpoint": {
      if (p["a"] === undefined && p["b"] === undefined) {
        const point = pointRef(m, p["point"], "point"), line = curveRef(m, p["line"], "line");
        return constrain(m, created, { kind: "midpoint", point, curve: line }, [{ point }], { curve: line });
      }
      // `a` and `b` in pick order (upstream #3836): a point and a line either way round, or two lines whose midpoints
      // meet (the first line stays and the second moves).
      const ent = (k: "a" | "b"): Ent => {
        const r = str(p[k], k);
        const q = resolvePoint(m, r);
        if (q) return { point: q };
        if (!m.curves.some((c) => c.id === r)) throw new RangeError(`unknown sketch point or curve ${r}`);
        return { curve: r };
      };
      const a = ent("a"), b = ent("b");
      const line = (e: Ent): string | null => ("curve" in e && curveById(m, e.curve).type === "line" ? e.curve : null);
      const la = line(a), lb = line(b);
      // A point picked before its line (upstream #5011): the line stays and the point goes to its middle, rather than the
      // line turning about its far end; the line still moves when the point cannot.
      if ("point" in a && lb) return constrain(m, created, { kind: "midpoint", point: a.point, curve: lb }, [b], a);
      if ("point" in b && la) return constrain(m, created, { kind: "midpoint", point: b.point, curve: la }, [a], b);
      if (!la || !lb) throw new RangeError("MidPoint needs a point and a line, or two lines");
      if (la === lb) throw new RangeError("pick two different lines");
      // One point sits at the middle of both, reusing a midpoint either line already holds.
      const qa = heldMidpoint(m, la), qb = heldMidpoint(m, lb);
      const [q, l] = qa ? [qa, lb] : qb ? [qb, la] : [materialize(m, { midpoint: la }), lb];
      if (m.constraints.some((c) => c.kind.kind === "midpoint" && c.kind.point === q && c.kind.curve === l && !c.driven)) throw new RangeError("these lines already share their midpoint");
      return constrain(m, created, { kind: "midpoint", point: q, curve: l }, [a], b);
    }
    case "sketch.constraint.symmetry":
      return symmetry(m, p, created);
    case "sketch.constraint.fix": {
      const pts = fixTargets(m, p);
      const has = (q: string) => m.constraints.some((c) => c.kind.kind === "fix" && c.kind.point === q);
      const fix = typeof p["fixed"] === "boolean" ? p["fixed"] : ![...pts].every(has);
      for (const q of fix ? pts : fixTargets(m, p, true)) {
        if (fix && !has(q)) addConstraint(m, { kind: "fix", point: q, at: pointById(m, q).pos });
        if (!fix) m.constraints = m.constraints.filter((c) => !(c.kind.kind === "fix" && c.kind.point === q));
      }
      return { created: created(), strict: fix };
    }
    case "sketch.dimension":
      return dimension(m, p, created);
    case "sketch.draw.dimensioned": {
      const { incidental, merged } = drawDimensioned(m, p, solve);
      return { created: created(), strict: false, incidental, ...(merged?.length ? { merged } : {}) };
    }
    case "sketch.construction": {
      const ids = p["curves"];
      if (!Array.isArray(ids) || !ids.length) throw new RangeError("curves must list curve ids");
      const cs = ids.map((id, i) => curveById(m, str(id, `curves[${i}]`)));
      const to = typeof p["value"] === "boolean" ? p["value"] : !cs.every(isConstruction);
      for (const c of cs) setConstruction(c, to);
      return { created: created(), strict: false };
    }
    case "sketch.line_type": {
      const type = p["type"] as LineTypeName, switched: string[] = [];
      const lines = [...new Set((p["curves"] as unknown[]).map((v, i) => curveRef(m, v, `curves[${i}]`)))].map((id) => curveById(m, id));
      for (const c of lines) {
        if (c.type !== "line") throw new RangeError(`\`${c.id}\` is not a line: ${type === "normal" || type === "construction" ? "sketch.construction switches it" : `only a line can be ${type === "infinite" ? "infinite" : "a centerline"}`}`);
        if ((c.lineType ?? (c.construction ? "construction" : "normal")) === type) continue;
        switched.push(c.id);
        setConstruction(c, type !== "normal");
        if (type === "centerline" || type === "infinite") c.lineType = type;
        else delete c.lineType;
      }
      return { created: created(), strict: false, reply: () => ({ switched }) };
    }
    case "sketch.circle.tangent": {
      const r = p["radius"] ?? (typeof p["diameter"] === "number" ? p["diameter"] / 2 : undefined);
      const made = drawTouchingCircle(m, {
        curves: (p["curves"] as unknown[]).map((v, i) => curveRef(m, v, `curves[${i}]`)),
        ...(typeof r === "number" ? { radius: r } : {}),
        ...(p["near"] !== undefined ? { near: vec2(p["near"], "near") } : {}),
        ...(typeof p["solution"] === "number" ? { solution: p["solution"] } : {}),
      });
      return { ...draw([made.curve]), strict: true, reply: () => ({ ...made }) };
    }
    case "sketch.slot.arc": {
      const made = arcSlot(m, slotArc(p), widthArg(p));
      return { ...draw(made.curves, made.held), reply: () => ({ curves: made.curves, centre_arc: made.centreArc, middle: made.middle, width: made.width }) };
    }
    case "sketch.rectangle.edge_center": {
      const made = edgeCentreRectangle(m, p);
      const [a, b, c, d] = made.lines as [string, string, string, string];
      const corner = (line: string, end: "start" | "end") => (curveById(m, line) as SketchLine)[end];
      return { ...draw(made.lines, made.held), reply: () => ({ sides: { anchor: a, side_a: b, far: c, side_b: d }, corners: { anchor_start: corner(a, "start"), anchor_end: corner(a, "end"), far_end: corner(c, "start"), far_start: corner(c, "end") } }) };
    }
    case "sketch.spline.edit": {
      const curve = curveRef(m, p["curve"], "curve");
      // Out before in, so that a point may take the place of one that goes.
      const removed = ((p["remove"] as unknown[] | undefined) ?? []).map((v, i) => removeSplinePoint(m, curve, str(v, `remove[${i}]`)));
      const inserted = ((p["insert"] as { at: unknown; end?: "start" | "end" }[] | undefined) ?? []).map((v, i) => insertSplinePoint(m, curve, vec2(v.at, `insert[${i}].at`), v.end));
      const sides = p["control_polygon"] === true ? controlPolygon(m, curve) : undefined;
      return { created: created(), strict: false, reply: () => ({ curve, inserted, removed, ...(sides ? { control_polygon: sides } : {}) }) };
    }
    case "sketch.text": {
      const made = addText(m, sketchText(p));
      return { created: created(), strict: false, reply: () => ({ link: made.link, text: sketchText(p).text, widths: made.widths, missing: made.missing }) };
    }
    case "sketch.offset.break": {
      const curves = breakOffset(m, curveRef(m, p["curve"], "curve"));
      return { created: created(), strict: false, reply: () => ({ curves }) };
    }
    case "sketch.toggle_driven": {
      // Upstream toggle_driven: a dimension becomes a reference (driven) or drives again at the value it measures now. A
      // driving one the sketch already determines is refused (strict, the replay's redundancy check); one that is
      // already as asked changes nothing.
      const id = str(p["constraint"], "constraint");
      const i = m.constraints.findIndex((c) => c.id === id);
      if (i < 0) throw new RangeError(`no constraint ${id}`);
      const c = m.constraints[i]!;
      if (!isDimension(c.kind)) throw new RangeError(`${id} is not a dimension`);
      // An offset's distance always drives its copies (upstream refresh_offsets: exactly one driving distance).
      if (c.kind.kind === "offset_distance") throw new RangeError(`${id} is an offset's distance, which always drives its copies: delete it to keep the offset at this distance without a dimension`);
      const want = typeof p["driven"] === "boolean" ? p["driven"] : !c.driven;
      // `value` (mm, or degrees for an angle): the value it drives at, where upstream's dimension editor follows the
      // switch with parameters.change in the same undo step (dim_view.rs make_driving, #10018); NuoCAD's step takes it,
      // a number or an expression over the design's parameters (cadops.ts evaluates it to this number).
      const raw = p["value"];
      let typed: number | undefined;
      if (raw !== undefined) {
        if (want) throw new RangeError("value applies when the dimension drives again (driven: false)");
        if (typeof raw !== "number" || !Number.isFinite(raw) || Math.abs(raw) > MAX_TYPED_VALUE) throw new RangeError("value must be a number (mm, or degrees for an angle) or an expression that comes to one");
        // A distance with sides takes zero, and a negative one flips its free side to the other side of its reference at
        // the magnitude, which the dimension keeps (upstream parameters.rs normalize_negative_dimension, the
        // parameters.change that follows make_driving; #17503). The step records no decision, so a replay flips again
        // from the sketch as it then stands, as a dimension step's recorded flip does.
        typed = raw;
        if (!isAngle(c.kind) && flipsWhenNegative(c.kind)) {
          if (typed < 0) {
            if (!placeFreeSide(m, c.kind, -typed, -1, [])) throw new RangeError("a negative distance flips its free side, and neither side can move (both are fixed)");
            typed = -typed;
          }
        } else if (!isAngle(c.kind) && !(typed > 0)) {
          throw new RangeError(typed < 0 ? "a negative value flips a distance to the other side; a length, radius, diameter or arc length is never negative" : "value must be a length greater than zero");
        }
      }
      // Already driving (an earlier switch to a reference undone or retracted): the value still applies, so the step keeps
      // its intent on replay rather than failing. Strict as the switch to driving is, so a value the sketch cannot meet is
      // refused; with no constraint named, since the dimension was already there and takes no freedom away.
      if (!want && !c.driven && typed !== undefined) {
        const { scaled: _scaled, ...own } = c;
        m.constraints[i] = { ...own, kind: { ...c.kind, value: isAngle(c.kind) ? (typed * Math.PI) / 180 : typed } };
        return { created: created(), strict: true };
      }
      if (want === c.driven) return { created: created(), strict: false };
      // A point that crossed the edge of a circle while its dimension only measured stays where it is once the dimension
      // drives (upstream settle_point_side, 3cf72dd8a1).
      const settled = want ? c.kind : settlePointSide(m, c.kind);
      const kind = want ? c.kind : { ...settled, value: typed === undefined ? measureDimension(m, settled) : isAngle(c.kind) ? (typed * Math.PI) / 180 : typed };
      const { scaled, ...own } = c;
      // Driving again, it has the value this step gives it, whatever scaled it before.
      m.constraints[i] = { ...own, ...(want && scaled !== undefined ? { scaled } : {}), kind, driven: want };
      return want ? { created: created(), strict: false } : { created: created(), strict: true, constraint: id };
    }
    case "sketch.delete": {
      const ids = p["entities"];
      if (!Array.isArray(ids) || !ids.length) throw new RangeError("entities must list sketch entity ids");
      let named = ids.map((id, i) => str(id, `entities[${i}]`));
      // 3D curves and 3D constraints go after the planar ids are checked (upstream sketch_delete's order: a planar id
      // first, then a 3D constraint, then a wire); the wires joined to a deleted one stay, its joints go.
      const planar = (id: string) => id === ORIGIN || m.points.some((q) => q.id === id) || m.curves.some((c) => c.id === id) || m.constraints.some((c) => c.id === id);
      const wireCons = new Set(named.filter((id) => !planar(id) && wireConstraintsOf(m).some((c) => c.id === id)));
      const wires = new Set(named.filter((id) => !planar(id) && !wireCons.has(id) && wireById(m, id) !== undefined));
      named = named.filter((id) => !wireCons.has(id) && !wires.has(id));
      if (wireCons.size || wires.size) {
        for (const id of named) if (!planar(id)) throw new RangeError(`unknown sketch entity ${id}`);
        removeWires(m, wires, wireCons);
        pruneLinks(m);
        if (!named.length) return { created: created(), strict: false };
      }
      // A curve an offset follows can go: the offset is released and its copies stay as ordinary curves (upstream
      // e0c81dbd39), before the curves go so the copies' dimension leaves with the offset.
      const constraints = new Set(m.constraints.map((c) => c.id));
      releaseOffsetsFollowing(m, deletedCurves(m, named));
      // The offset's dimension named too has left with it (upstream sketch_delete sorts the ids before the release, and
      // a constraint already gone is no error).
      deleteEntities(m, named.filter((id) => !constraints.has(id) || m.constraints.some((c) => c.id === id)));
      pruneLinks(m);
      pruneOffsets(m);
      return { created: created(), strict: false };
    }
    case "sketch.trim": {
      trimCurve(m, curveRef(m, p["curve"], "curve"), vec2(p["at"], "at"));
      return { created: created(), strict: false };
    }
    case "sketch.trim.path": {
      const pts = p["points"];
      if (!Array.isArray(pts) || pts.length < 2 || pts.length > MAX_PATH_POINTS) throw new RangeError(`points must list 2 to ${MAX_PATH_POINTS} [x, y]`);
      const out = trimPath(m, pts.map((q, i) => vec2(q, `points[${i}]`)));
      const named = (t: TrimOutcome) => ("trimmed" in t ? { trimmed: t.trimmed } : { deleted: t.deleted });
      return { created: created(), strict: false, trimmedPath: { trimmed: out.trimmed.map(named), removed: out.trimmed.map((t) => t.removed), skipped: out.skipped } };
    }
    case "sketch.break": {
      const pts = p["points"];
      if (pts !== undefined && (!Array.isArray(pts) || !pts.length || pts.length > MAX_BREAK_POINTS)) throw new RangeError(`points must list 1 to ${MAX_BREAK_POINTS} [x, y]`);
      if ((pts === undefined) === (p["at"] === undefined)) throw new RangeError("give at, or points, not both");
      refuseOffsetEnds(m, curveRef(m, p["curve"], "curve"), "break");
      breakCurve(m, curveRef(m, p["curve"], "curve"), pts === undefined ? vec2(p["at"], "at") : null, pts === undefined ? null : pts.map((q, i) => vec2(q, `points[${i}]`)));
      return { created: created(), strict: false };
    }
    case "sketch.extend": {
      // One curve grown from its end nearest `at`, or two (`curves`) grown until they meet, `at` then one point per curve.
      let moved: string;
      if (p["curves"] === undefined) {
        refuseOffsetEnds(m, curveRef(m, p["curve"], "curve"), "extend");
        moved = extendCurve(m, curveRef(m, p["curve"], "curve"), vec2(p["at"], "at"), solve);
      } else {
        // The pair's shape is checked with the params (cadops editParamsError); a log written by hand still fails here
        // on a bad id or point, as each of these lookups throws.
        const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
        const cs = list(p["curves"]), at = p["at"] === undefined ? null : list(p["at"]);
        const ats = at === null ? null : ([vec2(at[0], "at[0]"), vec2(at[1], "at[1]")] as const);
        for (const [i, c] of cs.entries()) refuseOffsetEnds(m, curveRef(m, c, `curves[${i}]`), "extend");
        moved = extendPair(m, [curveRef(m, cs[0], "curves[0]"), curveRef(m, cs[1], "curves[1]")], ats, solve);
      }
      return { created: created(), strict: false, moved };
    }
    case "sketch.fillet": {
      // Upstream fillet: every corner rounded alike, the first arc carrying the radius dimension and the rest equal to it.
      const r = p["radius"];
      if (typeof r !== "number" || !(r > 1e-9 && r < 1e8)) throw new RangeError("radius must be positive");
      const arcs: string[] = [];
      releaseCornerOffsets(m, cornerCurves(m, cornerList(p)));
      for (const q of cornerList(p)) {
        const arc = filletAt(m, q, r);
        if (arcs.length) addConstraint(m, { kind: "equal", a: arcs[0]!, b: arc });
        else addConstraint(m, { kind: "radius", curve: arc, value: r });
        arcs.push(arc);
      }
      return { created: created(), strict: false };
    }
    case "sketch.chamfer.equal_distance":
    case "sketch.chamfer.two_distance":
    case "sketch.chamfer.distance_angle": {
      const d = p["distance"];
      if (typeof d !== "number" || !Number.isFinite(d)) throw new RangeError("`distance` must be a number");
      const dists = (angle: number): [number, number] => {
        if (command === "sketch.chamfer.equal_distance") return [d, d];
        if (command === "sketch.chamfer.two_distance") {
          if (typeof p["distance2"] !== "number" || !Number.isFinite(p["distance2"])) throw new RangeError("`distance2` must be a number");
          return [d, p["distance2"]];
        }
        if (typeof p["angle"] !== "number" || !Number.isFinite(p["angle"])) throw new RangeError("`angle` must be a number (degrees)");
        // Triangle corner–Ta–Tb: the corner's angle at the corner, `angle` at Ta.
        const a = (p["angle"] * Math.PI) / 180, opp = Math.PI - a - angle;
        if (!(a > 1e-6 && opp > 1e-6)) throw new RangeError("that angle does not meet the other line");
        return [d, (d * Math.sin(a)) / Math.sin(opp)];
      };
      // Every corner is cut alike; a corner named twice would be cut again where the first cut left a new corner.
      const list = cornerList(p);
      releaseCornerOffsets(m, cornerCurves(m, list));
      const seen = new Set<string>();
      for (const q of list) {
        prepareCorner(m, q);
        const k = cornerOf(m, q, "chamfer");
        const key = `${k.c}|${[k.la, k.lb].sort().join(",")}`;
        if (seen.has(key)) throw new RangeError("a corner is listed twice");
        seen.add(key);
      }
      for (const q of list) chamferCorner(m, cornerOf(m, q, "chamfer"), dists);
      return { created: created(), strict: false };
    }
    case "sketch.rectangle.rounded": {
      // Upstream rect_rounded: a 2-point rectangle whose four corners are filleted alike by the two sides meeting there
      // (#7878), and its centre (#7908) held at the middle of a construction diagonal between two opposite arc centres.
      const r = p["radius"];
      if (typeof r !== "number" || !(r > 1e-9 && r < 1e8)) throw new RangeError("radius must be positive");
      const a = vec2(p["p0"], "p0"), b = vec2(p["p1"], "p1");
      const half = 0.5 * Math.min(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]));
      if (half > 1e-9 && r >= half - 1e-9) throw new RangeError(`the radius must be less than half the shorter side (${half.toFixed(3)} mm)`);
      const lo: Vec2 = [Math.min(a[0], b[0]), Math.min(a[1], b[1])], hi: Vec2 = [Math.max(a[0], b[0]), Math.max(a[1], b[1])];
      const rect = rectangleTwoPoint(m, lo, hi, connect);
      const [bottom, right, top, left] = rect.curves as [string, string, string, string];
      if (p["construction"] === true) for (const id of rect.curves) curveById(m, id).construction = true;
      const arcs: string[] = [];
      for (const [x, y] of [[bottom, left], [bottom, right], [right, top], [top, left]] as const) {
        const arc = filletCorner(m, cornerOf(m, { a: x, b: y }), r);
        if (p["construction"] === true) curveById(m, arc).construction = true;
        if (arcs.length) addConstraint(m, { kind: "equal", a: arcs[0]!, b: arc });
        else addConstraint(m, { kind: "radius", curve: arc, value: r });
        arcs.push(arc);
      }
      const k0 = (curveById(m, arcs[0]!) as SketchArc).center, k1 = (curveById(m, arcs[2]!) as SketchArc).center;
      const diagonal = addLine(m, k0, k1, true);
      const centre = addPoint(m, [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2]);
      addConstraint(m, { kind: "midpoint", point: centre.id, curve: diagonal.id });
      return { created: created(), strict: false };
    }
    case "sketch.mirror": {
      const ids = p["entities"];
      if (!Array.isArray(ids) || !ids.length) throw new RangeError("entities must list sketch curves or points");
      // `x` / `y` mirror about the sketch's axes (upstream line_or_axis_ref, afe7dcd4e).
      mirror(m, ids.map((id, i) => str(id, `entities[${i}]`)), curveOrAxisRef(m, p["line"], "line"));
      return { created: created(), strict: false };
    }
    case "sketch.move": {
      // The world form (sketch.move `spatial`, spatialMove.ts): its planar shortcut runs the planar move below.
      const s = readSpatial(p);
      if (s) {
        const at = plane ?? { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] };
        const world = spatialMotion(s.center, s.rotation, s.translate);
        // Wires are kept in the component's coordinates: the world motion is taken there (upstream inverse_owner_frame).
        const motion = owner ? inComponent(owner, world) : world;
        const local = owner ? componentPlane(owner, at) : at;
        const moved = spatialMove(m, p, {
          plane: local,
          motion,
          planar: (q) => void planarMove(m, q),
          remove: (ids) => {
            deleteEntities(m, ids);
            pruneLinks(m);
            pruneOffsets(m);
          },
          fresh: (prefix) => fresh(m, prefix),
          moveDrawn: (moves) => moveWirePoints(m, moves, solve),
        });
        return { created: created(), strict: false, spatial: moved };
      }
      const rawEntities = p["entities"];
      const wirePicks = hasWirePick(m, typeof rawEntities === "string" ? [rawEntities] : Array.isArray(rawEntities) ? rawEntities : []);
      if (p["z"] !== undefined || wirePicks) {
        // In a 3D sketch (or when 3D wires are picked), the planar form also moves along the sketch normal
        // (upstream move_copy_in_plane's `z`, defaulting to 0 when omitted).
        const z = p["z"] === undefined ? 0 : p["z"];
        if (typeof z !== "number" || !Number.isFinite(z) || Math.abs(z) > 1e6) throw new RangeError("`z` must be a distance in mm");
        const at = plane ?? { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] };
        const motion = planarMotion(m, p);
        const copy = p["copy"] === true;
        const { z: _z, ...flat } = p;
        liftMove(m, p, z, {
          plane: owner ? componentPlane(owner, at) : at,
          f: motion.f,
          still: motion.still,
          threeD: isThreeD(m),
          fresh: (prefix) => fresh(m, prefix),
          moveDrawn: (moves) => moveWirePoints(m, moves, solve),
          remove: (ids) => {
            deleteEntities(m, ids);
            pruneLinks(m);
            pruneOffsets(m);
          },
          planar: (entities) => {
            const was = sketchIds(m);
            const picked = entitiesOf(m, [...entities]);
            if (!motion.still) planarMove(m, { ...flat, entities: [...entities] });
            else if (copy) copyThrough(m, picked.curves, picked.points, (q) => q, false, () => false, 1);
            if (!copy) return picked;
            const made = createdBetween(was, m);
            const onCurves = new Set(m.curves.flatMap(curvePoints));
            return { curves: made.curves, points: made.points.filter((q) => !onCurves.has(q)) };
          },
        });
        return { created: created(), strict: false };
      }
      planarMove(m, p);
      return { created: created(), strict: false };
    }
    case "sketch.project":
    case "sketch.intersect":
    case "sketch.include_3d": {
      if (!read) throw new RangeError(`${command} reads the design: it runs in replay`);
      const had = new Set(linksOf(m).map((l) => l.id));
      const linked = linkEdit(command, p, m, read);
      if (p["frozen"] === true) markFrozen(m, linksOf(m).filter((l) => !had.has(l.id)).map((l) => l.id), true);
      return { created: created(), strict: false, linked };
    }
    case "sketch.break_link": {
      // Upstream break_link: the link named, or the links of the curves and points named.
      for (const id of namedLinks(m, p)) breakLink(m, id);
      return { created: created(), strict: false };
    }
    case "sketch.freeze_link": {
      const links = namedLinks(m, p), axis = linksOf(m).find((l) => links.includes(l.id) && sketchAxisOf(l) !== null);
      const text = linksOf(m).find((l) => links.includes(l.id) && l.kind === "text");
      if (text) throw new RangeError(`${text.id} is a text: it follows its own step, and sketch.break_link makes it ordinary curves`);
      if (axis) throw new RangeError(`${axis.id} is a line on the sketch's own axis: it follows nothing that could move`);
      markFrozen(m, links, true);
      return { created: created(), strict: false, reply: () => ({ frozen: links }) };
    }
    case "sketch.remove_link": {
      const links = namedLinks(m, p), of = new Set(links);
      const curves = m.curves.filter((c) => c.link !== undefined && of.has(c.link)).map((c) => c.id);
      // An offset of a curve that goes is released, its copies staying, as for a delete.
      releaseOffsetsFollowing(m, new Set(curves));
      const own = m.points.filter((q) => q.link !== undefined && of.has(q.link)).map((q) => q.id);
      if (curves.length) deleteEntities(m, curves);
      // A point another curve was drawn on stays with that curve, free of the link; any other goes with what holds it.
      const drawn = new Set(m.curves.flatMap(curvePoints));
      const alone = own.filter((q) => !drawn.has(q) && m.points.some((x) => x.id === q));
      if (alone.length) deleteEntities(m, alone);
      const kept = m.points.filter((q) => own.includes(q.id)).map((q) => q.id);
      m.points = m.points.map((q) => (kept.includes(q.id) ? { id: q.id, pos: q.pos, fixed: false } : q));
      removeWires(m, new Set(wiresOf(m).filter((w) => w.link !== undefined && of.has(w.link)).map((w) => w.id)));
      m.links = linksOf(m).filter((l) => !of.has(l.id));
      pruneOffsets(m);
      return { created: created(), strict: false, reply: () => ({ removed: links, kept_points: kept }) };
    }
    case "sketch.merge_lines": {
      const list = p["curves"];
      if (!Array.isArray(list)) throw new RangeError("curves must list lines");
      const { line, removed } = mergeLines(m, list.map((v, i) => str(v, `curves[${i}]`)));
      return { created: created(), strict: false, reply: () => ({ line, removed }) };
    }
    case "sketch.move_points":
      if (!solve) throw new RangeError("sketch.move_points needs the solver");
      return movePoints(m, p, solve, owner);
    case "sketch.detach_point": {
      const curve = curveRef(m, p["curve"], "curve");
      const { point, detached } = detachPoint(m, curve, pointRef(m, p["point"], "point"), {
        ...(p["offset"] !== undefined ? { offset: vec2(p["offset"], "offset") } : {}),
        ...(typeof p["distance"] === "number" ? { distance: p["distance"] } : {}),
        ...(p["constraint"] !== undefined ? { constraint: str(p["constraint"], "constraint") } : {}),
      });
      return { created: created(), strict: false, reply: () => ({ point, detached_coincident: detached }) };
    }
    case "sketch.unlink_curve_group": {
      const made = unlinkCurveGroup(m, curveRef(m, p["curve"], "curve"), p["kind"] === "parallel" ? "parallel" : "equal");
      return { created: created(), strict: false, reply: () => ({ removed: made.removed, added: made.added }) };
    }
    case "sketch.spline.reverse": {
      const curve = curveRef(m, p["curve"], "curve"), c = curveById(m, curve);
      if (c.type !== "spline") throw new RangeError(`\`${curve}\` is not a spline`);
      if (c.link !== undefined) throw new RangeError(`\`${curve}\` is projected from the model and follows its source's direction: break its link first`);
      if ((m.offsets ?? []).some((o) => o.outputs.includes(curve) || o.sources.some((x) => x.curve === curve))) throw new RangeError(`\`${curve}\` is part of an offset, which follows its direction: delete the offset's distance first`);
      const handles = reverseHandles(m, c);
      m.curves = m.curves.map((x) => (x.id === curve && x.type === "spline" ? { ...x, points: [...x.points].reverse(), ...(handles ? { handles } : {}), ...(x.weights ? { weights: [...x.weights].reverse() } : {}) } : x));
      // A point that divides it stays where it is: its share is counted from the other end now.
      if (!c.periodic) m.constraints = m.constraints.map((k) => (k.kind.kind === "point_along" && k.kind.curve === curve ? { ...k, kind: { ...k.kind, at: 1 - k.kind.at } } : k));
      return { created: created(), strict: false, reply: () => ({ curve }) };
    }
    case "sketch.spline.handles": {
      const curve = curveRef(m, p["curve"], "curve"), had = splineById(m, curve), before = splineCurve(m, had), remove = p["remove"] === true;
      const sets = ((p["set"] ?? []) as HandleSet[]).map((x, i) => ({ ...x, point: pointRef(m, x.point, `set[${i}].point`) }));
      const missing = !remove && (!had.handles || guidesOf(m, had).length < had.handles.length);
      if (remove) removeHandles(m, curve);
      else addHandles(m, curve);
      const asked = remove ? new Map<string, Vec2>() : setHandles(m, curve, sets);
      const reply = (now: SketchModel) => {
        const s = splineById(now, curve), at = splineCurve(now, s);
        // Both are sampled at the same share of each span.
        const moved = before.reduce((best, q, i) => { const d = dist(q, at[i]!); return d > best.mm ? { mm: d, at: [...at[i]!] as Vec2 } : best; }, { mm: 0, at: [...at[0]!] as Vec2 });
        return {
          curve,
          handles: !s.handles ? [] : fitTangents(now, s).map((f) => {
            const to = asked.get(f.handle!);
            return { ...f, at: [...pointById(now, f.handle!).pos], ...(to ? { reached: dist(to, pointById(now, f.handle!).pos) <= 1e-6 } : {}) };
          }),
          natural: !s.handles || isNatural(splinePositions(now, s), s.handles.map((h) => pointById(now, h).pos), s.periodic),
          moved,
        };
      };
      return { created: created(), strict: false, reply, ...(!missing && !remove && !sets.length ? { unchanged: true as const } : {}) };
    }
    case "sketch.spline.fit_tolerance": {
      const list = p["points"];
      if (!Array.isArray(list)) throw new RangeError("points must list [x, y] places");
      const periodic = p["periodic"] === true;
      const fit = fitWithinTolerance(list.map((v, i) => vec2(v, `points[${i}]`)), typeof p["tolerance"] === "number" ? p["tolerance"] : FIT_TOLERANCE.default, periodic);
      const curve = addSpline(m, fit.chosen.map((pos) => ({ pos })), false, SPLINE_DEGREE, periodic).id;
      return { ...draw([curve]), reply: () => ({ curve, points: fit.chosen.length, deviation: fit.deviation }) };
    }
    case "sketch.blend_curve": {
      if (hasWirePick(m, [p["a"], p["b"]])) {
        const curve = blendCurve3d(m, p);
        return { created: created(), strict: false, reply: () => ({ curve }) };
      }
      const made = blendCurve(m, p);
      // Its inner control points tie to nothing they happen to lie on.
      if (p["construction"] === true) curveById(m, made).construction = true;
      return { created: created(), strict: false, reply: () => ({ curve: made }) };
    }
    case "sketch.construction_line": {
      const made = constructionLine(m, p);
      return { ...draw([]), strict: true, reply: () => made };
    }
    case "sketch.conic": {
      const [start, apex, end] = (["start", "apex", "end"] as const).map((k) => pointArg(m, p[k], k));
      if (dist(start!.pos, end!.pos) < 1e-9 || dist(start!.pos, apex!.pos) < 1e-9 || dist(end!.pos, apex!.pos) < 1e-9) throw new RangeError("start, end and apex must differ");
      const curve = addSpline(m, [start!, apex!, end!], true, 2, false, undefined, conicWeights(typeof p["rho"] === "number" ? p["rho"] : 0.5)).id;
      return { ...draw([curve]), reply: () => ({ curve }) };
    }
    case "sketch.equation_curve": {
      const eq = equationOf(p), spatial = eq.z !== undefined;
      if (spatial && !isThreeD(m)) throw new RangeError("a curve with z(t) leaves the sketch plane: turn on 3D Sketch (sketch.options sketch_3d: true)");
      const fit = fitEquation(eq), count = fit.points.length - (fit.closed ? 1 : 0);
      let curve: string;
      if (spatial) curve = addDrawnWire(m, (prefix) => fresh(m, prefix), fit.points).id;
      else {
        // Its points are the formulas' alone: fixed, and tied to nothing they land on.
        curve = addSpline(m, fit.points.slice(0, count).map(([x, y]) => ({ pos: [x, y] })), false, SPLINE_DEGREE, fit.closed).id;
        const own = curveById(m, curve);
        const points = new Set(curvePoints(own));
        m.points = m.points.map((q) => (points.has(q.id) ? { ...q, fixed: true } : q));
        if (p["construction"] === true) own.construction = true;
      }
      return { created: created(), strict: false, reply: () => ({ curve, points: count, closed: fit.closed, deviation: fit.deviation }) };
    }
    case "sketch.point.divide": {
      const list = (p["curves"] as unknown[] | undefined) ?? [p["curve"]];
      const made = divideCurves(m, list.map((v, i) => curveRef(m, v, p["curves"] ? `curves[${i}]` : "curve")), p["segments"] as number);
      return { created: created(), strict: true, reply: () => made };
    }
    case "sketch.group.make": {
      const made = makeGroup(m, {
        curves: (p["curves"] as unknown[]).map((v, i) => curveRef(m, v, `curves[${i}]`)),
        scale: p["scale"] === "free" ? "free" : "fixed",
        ...(p["origin"] !== undefined ? { origin: pointRef(m, p["origin"], "origin") } : {}),
        ...(p["name"] !== undefined ? { name: str(p["name"], "name") } : {}),
        ...(p["show_constraints"] === true ? { show: true } : {}),
      });
      return { created: created(), strict: true, reply: () => made };
    }
    case "sketch.group.edit": {
      const names = (k: "add" | "remove") => (p[k] === undefined ? {} : { [k]: (p[k] as unknown[]).map((v, i) => curveRef(m, v, `${k}[${i}]`)) });
      const made = changeGroup(m, str(p["group"], "group"), {
        ...(typeof p["name"] === "string" ? { name: p["name"] } : {}),
        ...(p["scale"] !== undefined ? { scale: p["scale"] === "free" ? "free" : "fixed" } : {}),
        ...names("add"), ...names("remove"),
        ...(typeof p["show_constraints"] === "boolean" ? { show: p["show_constraints"] } : {}),
      });
      return { created: created(), strict: true, reply: () => ({ ...made }) };
    }
    case "sketch.group.ungroup": {
      const made = ungroup(m, str(p["group"], "group"));
      return { created: created(), strict: true, reply: () => made };
    }
    case "sketch.replace": {
      const clip = p["start"] as SketchClip | undefined;
      if (!clip) throw new RangeError("the record of what the sketch was replaced by is missing");
      const was = structuredClone(m), all = sketchIds(emptySketch());
      const made = replaceContents(m, clip, (p["match"] ?? "place") as ReplaceMatch, (p["map"] ?? []) as { id: string; from: string }[]), { ids } = made.replaced;
      setValues(m, valuesOf(p), ids, clip.name);
      const reply = (now: SketchModel) => {
        const at = new Map(now.points.map((q) => [q.id, q.pos])), then = new Map(was.points.map((q) => [q.id, q.pos]));
        return {
          from: { sketch: clip.sketch, name: clip.name },
          ids: Object.fromEntries(Object.entries(ids).filter(([, id]) => at.has(id) || now.curves.some((c) => c.id === id))),
          kept: made.kept.map(({ id, from }) => {
            const a = was.curves.find((c) => c.id === id), b = now.curves.find((c) => c.id === id);
            const [x, y] = a && b ? [curveMiddle(a, then), curveMiddle(b, at)] : [then.get(id) ?? at.get(id)!, at.get(id) ?? then.get(id)!];
            return { id, from, moved_mm: dist(x, y), ...(a && b && a.type !== b.type ? { was: a.type, is: b.type } : {}) };
          }),
          removed: made.removed,
          dimensions: clip.model.constraints.flatMap((k) => {
            const here = now.constraints.find((c) => c.id === ids[k.id]);
            return here && isDimension(here.kind) ? [{ dimension: here.id, from: k.id, value: isAngle(here.kind) ? (here.kind.value * 180) / Math.PI : here.kind.value, unit: isAngle(here.kind) ? "deg" : "mm", driven: here.driven }] : [];
          }),
          unlinked: clip.unlinked.map((u) => ({ curves: u.curves.map((c) => ids[c]!), points: u.points.map((q) => ids[q]!), construction: u.reference })),
        };
      };
      return { created: createdBetween(all, m), strict: true, reply, replaced: made.replaced };
    }
    case "sketch.group.open": {
      if (!solve) throw new RangeError("sketch.group.open needs the solver");
      const made = editGroup(m, str(p["group"], "group"), p["edits"] as GroupEditCall[], p["broken"] === "drop" ? "drop" : "refuse", {
        solve,
        apply: (inner, params, x, held) => applySketchEdit(inner, lowerDimensionWords(inner, params), x, held, read, owner, plane),
        settle: (x, edit, held) => solveEdit(x, edit, held, () => undefined),
        refusal: (was, now, edit, report, held) => {
          const added = edit.constraint ? now.constraints.find((c) => c.id === edit.constraint)?.kind : undefined;
          if (report.status !== "ok") return report.reason ?? conflictsWith(inTheWay(now, was, report, held), was, added);
          return degenerateCurve(now) ?? (collapsed(was, now) || closedUp(was, now) ? COLLAPSES : null);
        },
      });
      return { created: created(), strict: true, reply: () => ({ ...made }) };
    }
    case "sketch.transform": {
      const n = (key: string, otherwise: number) => (typeof p[key] === "number" ? p[key] : otherwise), even = n("factor", 1);
      const entities = (p["entities"] as unknown[]).map((v, i) => str(v, `entities[${i}]`));
      const made = transformEntities(m, { entities, scale: [n("scale_x", even), n("scale_y", even)], angle: (n("angle", 0) * Math.PI) / 180, center: p["center"] === undefined ? [0, 0] : vec2(p["center"], "center"), translate: p["translate"] === undefined ? [0, 0] : vec2(p["translate"], "translate") });
      pruneLinks(m);
      return { created: created(), strict: false, reply: () => made };
    }
    case "sketch.dimension_tolerance": {
      const id = str(p["dimension"], "dimension"), i = m.constraints.findIndex((c) => c.id === id);
      const c = m.constraints[i];
      if (!c || !isDimension(c.kind)) throw new RangeError(wireConstraintsOf(m).some((x) => x.id === id) ? `\`${id}\` is a 3D dimension: 3D dimensions take no tolerance yet` : `no dimension \`${id}\` in this sketch`);
      const angle = isAngle(c.kind), { tolerance: t0, role: r0, count: n0, ...plain } = c;
      const given = p["tolerance"] as DimensionTolerance | null | undefined;
      const tolerance = given === undefined ? t0 : given === null ? undefined : angle ? scaledTolerance(given, (v) => (v * Math.PI) / 180) : given;
      const role = p["role"] === undefined ? r0 : p["role"] === "normal" ? undefined : (p["role"] as "auxiliary" | "exact");
      const count = p["count"] === undefined ? n0 : p["count"] === null ? undefined : (p["count"] as number);
      const now: Annotation = { ...(tolerance ? { tolerance } : {}), ...(role ? { role } : {}), ...(count !== undefined ? { count } : {}) };
      const wrong = annotationProblem(now, angle);
      if (wrong) throw new RangeError(wrong.why);
      m.constraints[i] = { ...plain, ...now };
      return { created: created(), strict: false, reply: () => ({ dimension: id, ...annotationRow(now, angle) }) };
    }
    case "sketch.drag": {
      if (!solve) throw new RangeError("sketch.drag needs the solver");
      return applyDrag(p, m, solve);
    }
    case "sketch.pattern.rectangular":
    case "sketch.pattern.circular": {
      // Upstream edit(…, strict = true): a pattern (or an edit of one) the sketch cannot hold is refused.
      const pattern = applyPattern(command, p, m);
      return { created: created(), strict: true, pattern, ...(p["pattern"] === undefined ? { mintedPattern: true } : {}) };
    }
    case "sketch.offset": {
      applyOffset(m, p);
      return { created: created(), strict: true };
    }
    case "sketch.insert_svg":
    case "sketch.insert_dxf": {
      // Upstream's insert (src/sketch/drawing.ts): geometry, not a constraint, so a sketch that does not solve keeps it.
      addDrawing(m, planForSketch(m, drawingInsertParams(p), formatOf(command)));
      return { created: created(), strict: false };
    }
    case "sketch.insert_geometry": {
      // Geometry, as a drawing is: a sketch whose constraints do not all hold keeps it and names them. A constraint goes
      // with what it holds when a later amend takes that away.
      insertGeometry(m, p as InsertGeometryParams);
      const made = created();
      return { created: made, strict: false, incidental: made.constraints };
    }
  }
}

/**
 * canvas.to_sketch's curves (upstream to_sketch's add_geometry): the lines and cubic control splines it traced, on the
 * sketch's plane, their ends joined within `join` mm, as sketch.insert_svg adds a drawing (the same plan, the same
 * limits). `traced` is what the tracer found when the step landed (replay.ts passes the step's record): the step is
 * replayed from its decision afterwards, so a replay never decodes or traces the picture again. Non-strict: geometry, no
 * constraint.
 */
function applyTraced(p: Record<string, unknown>, m: SketchModel): SketchEdit {
  const before = sketchIds(m);
  const t = p["traced"];
  const rec = t !== null && typeof t === "object" && !Array.isArray(t) ? (t as Record<string, unknown>) : null;
  const curves = rec?.["curves"], join = rec?.["join"];
  const isCurve = (c: unknown): c is number[] => Array.isArray(c) && (c.length === 4 || c.length === 8) && c.every((x) => typeof x === "number" && Number.isFinite(x));
  if (!Array.isArray(curves) || !curves.length || curves.length > MAX_ENTITIES || !curves.every(isCurve) || typeof join !== "number" || !(join > 0 && join < 1e6)) {
    throw new RangeError("canvas.to_sketch records the curves it traced when it lands, and this step has none");
  }
  const at = (c: readonly number[], i: number): Vec2 => [c[2 * i]!, c[2 * i + 1]!];
  const geom: DrawingGeom[] = curves.map((c) => (c.length === 4 ? { kind: "line", a: at(c, 0), b: at(c, 1), source: 0 } : { kind: "spline", pts: [0, 1, 2, 3].map((i) => at(c, i)), control: true, degree: 3, source: 0 }));
  addDrawing(m, { ...planDrawing(geom, (q) => q, 1, join), fixed: false, warnings: [], longSplines: 0 });
  return { created: createdBetween(before, m), strict: false };
}

/**
 * Upstream sketch.drag: positions only, run again on every replay from the sketch as it stands then (an earlier amend that
 * moved the geometry moves where the drag starts). Non-strict: a drag of a sketch that does not solve leaves it unsolved,
 * as a drawing does. With `constraint`, the snap it let go on is added after it (snapOnRelease); replayed from its record
 * (`recorded`), the snap's constraints are placed under the ids it recorded, under the same checks, instead of being
 * minted again.
 */
export function applyDrag(p: Record<string, unknown>, m: SketchModel, solve: Solve, recorded?: SketchDecision): SketchEdit {
  const before = sketchIds(m);
  const w = p["with"];
  if (w !== undefined && !Array.isArray(w)) throw new RangeError("with must list sketch entity ids");
  const others = w?.map((id, i) => str(id, `with[${i}]`));
  const snap = p["constraint"] === undefined || p["constraint"] === null ? null : snapCall(p["constraint"]);
  if (m.offsets?.length) {
    const grabbed = entitiesOf(m, [str(p["entity"], "entity"), ...(others ?? [])]);
    refuseMovingCopies(m, grabbed.curves, grabbed.points);
  }
  const dragged = dragEntity(m, { entity: str(p["entity"], "entity"), ...(p["from"] !== undefined ? { from: vec2(p["from"], "from") } : {}), to: vec2(p["to"], "to"), ...(others ? { with: others } : {}) }, solve);
  if (recorded) for (const [prefix, n] of countersOf(recorded)) m.counters[prefix] = Math.max(m.counters[prefix] ?? 0, n);
  // The snap's constraint lands before `created` is read, so the reply names it among what the step made.
  const add = recorded ? () => { for (const k of recorded.constraints) placeConstraint(m, structuredClone(k)); return undefined; } : snap ? () => applySketchEdit(snap.command, snap.params, m, solve).constraint : null;
  if (!add) return { created: createdBetween(before, m), strict: false, dragged };
  const { snap: kept, solved } = snapOnRelease(m, add, solve);
  return { created: createdBetween(before, m), strict: false, dragged: { ...dragged, snap: kept }, ...(solved ? { solved } : {}) };
}

/** How often points of 3D curves are aimed again at their places. */
const MAX_MOVE_ROUNDS = 20;

/** Upstream move_points and move3d: each point a move names (by reference, or the one nearest a place) dragged to where the
 *  move puts it, as far as the constraints let it; points of 3D curves go there together, with what is joined to them. */
function movePoints(m: SketchModel, p: Record<string, unknown>, solve: Solve, owner?: Frame): SketchEdit {
  const before = sketchIds(m), moves = p["moves"], tolerance = typeof p["tolerance"] === "number" ? p["tolerance"] : 0.1;
  if (!Array.isArray(moves) || !moves.length) throw new RangeError("moves must be a list of {point | near, to | by}");
  const spatial = wiresOf(m).flatMap((w) => w.fit.map((_, index) => ({ wire: w.id, index })));
  if (moves.length > m.points.length + spatial.length) throw new RangeError("moves lists more moves than the sketch has points");
  const inside = (q: Vec3): Vec3 => (owner ? frameLocal(owner, q) : q), outside = (q: Vec3): Vec3 => (owner ? framePoint(owner, q) : q);
  const three = (v: unknown): boolean => Array.isArray(v) && v.length === 3;
  const nearest = <T>(all: readonly T[], off: (x: T) => number, name: (x: T) => string, k: number, near: unknown): T => {
    const [best, next] = all.map((x) => ({ x, d: off(x) })).sort((a, b) => a.d - b.d);
    const at = (near as number[]).join(", ");
    if (!best || best.d > tolerance) throw new RangeError(`moves[${k}]: no sketch point within ${tolerance} mm of \`near\` [${at}]`);
    if (next && next.d - best.d <= 1e-9) throw new RangeError(`moves[${k}]: two sketch points are as close to \`near\` [${at}]: ${name(best.x)} and ${name(next.x)}; name the point`);
    return best.x;
  };
  const planar: { k: number; id: string; to: Vec2 }[] = [], drawn: { k: number; wire: string; index: number; to: Vec3 }[] = [];
  moves.forEach((v: Record<string, unknown>, k) => {
    const near = v["near"], name = v["point"];
    const in3d = near !== undefined ? three(near) : typeof name === "string" && resolvePoint(m, name) === null && hasWirePick(m, [name]);
    const given = v["to"] !== undefined ? "to" : "by", place = v[given], what = `moves[${k}].${given}`;
    if (!in3d) {
      const id = near === undefined ? pointRef(m, name, `moves[${k}].point`) : nearest(m.points, (q) => dist(q.pos, vec2(near, `moves[${k}].near`)), (q) => q.id, k, near).id;
      if (three(place)) throw new RangeError(`${what}: ${id} lies on the sketch plane, so it goes to [x, y]; sketch.move with \`z\` takes it off the plane`);
      const to = vec2(place, what), from = pointById(m, id).pos;
      planar.push({ k, id, to: given === "to" ? to : [from[0] + to[0], from[1] + to[1]] });
      return;
    }
    const at = (w: { wire: string; index: number }): Vec3 => wireById(m, w.wire)!.fit[w.index]!;
    let point: { wire: string; index: number };
    if (near === undefined) point = wirePointAt(m, name as string);
    else {
      // Joined ends are one place: the first of them stands for it.
      const from = inside(vec3(near, `moves[${k}].near`)), places = spatial.filter((w, i) => !spatial.slice(0, i).some((x) => dist3(at(x), at(w)) < MEET));
      point = nearest(places, (w) => dist3(at(w), from), (w) => `${w.wire}.${w.index}`, k, near);
    }
    refuseBlendInside(m, point.wire, point.index);
    const to = vec3(place, what), o = inside([0, 0, 0]), q = inside(to), from = at(point);
    drawn.push({ k, ...point, to: given === "to" ? q : [from[0] + q[0] - o[0], from[1] + q[1] - o[1], from[2] + q[2] - o[2]] });
  });
  refuseMovingCopies(m, [], planar.map((x) => x.id));
  for (const { id, to } of planar) dragEntity(m, { entity: id, to }, solve);
  if (drawn.length) {
    // The solver gives way at the moved points as much as at the others, so a point a constraint ties to another comes only
    // part of the way: it is aimed past its place by as much as it fell short, until it is there or gets no nearer.
    const at = () => drawn.map((x) => wireById(m, x.wire)!.fit[x.index]!);
    const far = (now: readonly Vec3[]) => Math.max(...now.map((q, i) => dist3(q, drawn[i]!.to)));
    let was = at(), aim = drawn.map((x) => x.to);
    for (let round = 0; round < MAX_MOVE_ROUNDS; round++) {
      const kept = m.wires, off = far(was);
      try {
        moveWirePoints(m, drawn.map(({ wire, index }, i) => ({ wire, index, to: aim[i]! })), solve);
      } catch (e) {
        if (round && e instanceof RangeError) break;
        throw e;
      }
      const now = at();
      if (round && !(far(now) < off)) {
        if (kept) m.wires = kept;
        break;
      }
      if (far(now) < 1e-10) break;
      aim = now.map((q, i) => {
        const asked = sub3(aim[i]!, was[i]!), went = sub3(q, was[i]!), share = Math.min(Math.max(dot3(went, asked) / dot3(asked, asked) || 0, 0.05), 1), left = sub3(drawn[i]!.to, q);
        return [q[0] + left[0] / share, q[1] + left[1] / share, q[2] + left[2] / share];
      });
      was = now;
    }
  }
  const reply = (now: SketchModel) => ({
    moved: [
      ...planar.map(({ k, id, to }) => {
        const at = now.points.find((q) => q.id === id)?.pos;
        return { k, row: at ? { point: id, to, at, reached: dist(at, to) <= 1e-6 } : { point: null, to, at: null, reached: false } };
      }),
      ...drawn.map(({ k, wire, index, to }) => {
        const w = wireById(now, wire), at = w?.fit[index];
        return { k, row: at ? { point: w!.fit.length === 1 ? wire : `${wire}.${index}`, to: outside(to), at: outside(at), reached: dist3(at, to) <= 1e-6 } : { point: null, to: outside(to), at: null, reached: false } };
      }),
    ].sort((a, b) => a.k - b.k).map((x) => x.row),
  });
  return { created: createdBetween(before, m), strict: false, reply };
}

/** sketch.blend_curve between ends of 3D curves (upstream blend_curve3d): a 3D control point spline joined to both, which
 *  is made again whenever they move. */
function blendCurve3d(m: SketchModel, p: Record<string, unknown>): string {
  if (!isThreeD(m)) throw new RangeError(NEEDS_3D);
  if (p["construction"] === true) throw new RangeError("a 3D curve is never construction geometry: leave out `construction`");
  const a = wireEndAt(m, String(p["a"]), "a"), b = wireEndAt(m, String(p["b"]), "b");
  const blend: WireBlend = { a, b, continuity: (p["continuity"] as Continuity | undefined) ?? "g1" };
  const mint = (prefix: string) => fresh(m, prefix), made = addBlendWire(m, mint, wireBlendControls(m, blend), blend);
  joinDrawnEnds(m, mint, [made.id]);
  return made.id;
}

/** The curve a blend leaves at a named end (`l1.end`, or a point a curve ends at) and that end: the curve the name gives,
 *  else the first drawn one that ends there, else a construction one. */
function blendEnd(m: SketchModel, v: unknown, what: string): { curve: SketchCurve; end: string; at: Vec2 } {
  const end = pointRef(m, v, what), at = pointById(m, end).pos;
  const ending = m.curves.filter((c) => curveEnds(c)?.includes(end) && (c.type !== "spline" || !c.periodic));
  const role = typeof v === "string" ? /^(.+)\.(?:start|end)$/.exec(v)?.[1] : undefined;
  const curve = ending.find((c) => c.id === role) ?? ending.find((c) => !c.construction) ?? ending[0];
  if (!curve) throw new RangeError(`\`${what}\` must be an end of a line, an arc or an open spline`);
  return { curve, end, at };
}

/** Upstream blend_curve: a spline from one curve's end to another's that runs on from both. With g1 it is a cubic control
 *  spline held tangent to each; with more, the one Bézier curve that shares that many derivatives with each. */
function blendCurve(m: SketchModel, p: Record<string, unknown>): string {
  const a = blendEnd(m, p["a"], "a"), b = blendEnd(m, p["b"], "b"), l = dist(a.at, b.at);
  if (a.curve.id === b.curve.id && a.end === b.end) throw new RangeError("the blend needs two different ends");
  if (!(l > 1e-9)) throw new RangeError("the two ends coincide: there is nothing to blend");
  const order = BLEND_ORDERS[(p["continuity"] as Continuity | undefined) ?? "g1"];
  let places: Vec2[] | null;
  if (order === 1) {
    const da = leavingDir(m, a.curve, a.end), db = leavingDir(m, b.curve, b.end);
    places = da && db && [a.at, [a.at[0] + (da[0] * l) / 3, a.at[1] + (da[1] * l) / 3], [b.at[0] + (db[0] * l) / 3, b.at[1] + (db[1] * l) / 3], b.at];
  } else places = blendControls(m, a, b, order);
  if (!places) throw new RangeError("a curve has no direction at its end");
  const n = places.length - 1;
  const made = addSpline(m, places.map((pos, i) => ({ pos, ...(i === 0 ? { ref: a.end } : i === n ? { ref: b.end } : {}) })), true, n, false);
  if (order === 1) for (const c of [a, b]) addConstraint(m, { kind: "tangent", a: made.id, b: c.curve.id });
  return made.id;
}

/** Whether a curve is plain construction geometry; a centerline is a kind of its own (upstream Curve.construction). */
const isConstruction = (c: SketchCurve) => c.construction && !(c.type === "line" && c.lineType === "centerline");

/** sketch.construction_line: the request read (an axis name becomes the axis's line, degrees become radians) and drawn. */
function constructionLine(m: SketchModel, p: Record<string, unknown>): { line: string; solutions: number; solution: number } {
  const mode = (p["mode"] as LineMode | undefined) ?? "free";
  const number = (k: string) => (typeof p[k] === "number" ? { [k]: p[k] } : {});
  const curve = CURVE_MODES.has(mode) ? curveOrAxisRef(m, p["curve"], "curve") : undefined;
  const curve2 = SECOND_CURVE_MODES.has(mode) ? curveOrAxisRef(m, p["curve2"], "curve2") : undefined;
  const at = pointArg(m, p["at"] ?? [0, 0], "at"), through = mode === "free" ? pointArg(m, p["through"], "through") : undefined;
  if (through && dist(at.pos, through.pos) < CONNECT_TOL) throw new RangeError("the two points coincide");
  const of = curve === undefined ? undefined : curveById(m, curve);
  return drawConstructionLine(m, {
    mode,
    at,
    ...(through ? { through } : {}),
    ...(curve !== undefined ? { curve } : {}),
    ...(curve2 !== undefined ? { curve2 } : {}),
    ...(typeof p["angle"] === "number" ? { angle: (p["angle"] * Math.PI) / 180 } : {}),
    ...number("offset"), ...number("length"), ...number("solution"),
    ...(p["near"] !== undefined ? { near: vec2(p["near"], "near") } : {}),
    ...(p["alternate"] === true ? { alternate: true } : {}),
    construction: p["construction"] !== false,
    infinite: p["infinite"] === true,
  }, (point) => (of ? leavingDir(m, of, point) : null));
}

/** A drag's `constraint` (upstream drag_end's): a sketch.constraint.* command and its params, the open sketch's. */
function snapCall(v: unknown): { command: SketchEditCommand; params: Record<string, unknown> } {
  if (v === null || typeof v !== "object" || Array.isArray(v)) throw new RangeError("constraint must be {command, params}");
  const { command, params } = v as { command?: unknown; params?: unknown };
  if (typeof command !== "string" || !command.startsWith("sketch.constraint.") || !isSketchEdit(command)) throw new RangeError("constraint.command must be a sketch.constraint.* command");
  if (params === null || typeof params !== "object" || Array.isArray(params)) throw new RangeError("constraint.params must be an object");
  return { command, params: params as Record<string, unknown> };
}

/**
 * Upstream drag_end: the constraint of the snap a drag let go on (a point on a point, on a line's middle or on a curve),
 * added after the drag and solved with the sketch. One the sketch cannot take (it conflicts, or holds only by shrinking a
 * curve to nothing) is not kept, nor one that names what is not there, nor any on a sketch that does not solve before it:
 * the drag stays and the reply says why. One that removes no degree of freedom (the point is already held there: a point
 * slid along the line it is on) adds nothing, as upstream's coincident finds the tie already made. Solved as it stands,
 * without the holds the constraint's own command tries in turn (apply_in_order), as the snap already put the point where
 * the constraint holds it.
 */
function snapOnRelease(m: SketchModel, add: () => string | undefined, solve: Solve): { snap: DragSnap; solved?: SolveReport } {
  let before: SketchModel | null = null;
  let was: SolveReport | null = null;
  /** Back to the sketch as the drag left it, whose solve (`was`) the edit hands on, so replay need not solve it again. */
  const restore = (snap: DragSnap) => {
    if (before) Object.assign(m, before);
    return { snap, ...(was ? { solved: was } : {}) };
  };
  const undo = (why: unknown) => restore({ error: errorText(why) });
  try {
    was = solve(m);
    // Taken after that solve, so the sketch restored on a refusal is the one `was` describes.
    before = structuredClone(m);
    if (was.status !== "ok") return undo("the sketch does not solve, so the snap's constraint was not added");
    const main = add();
    const report = solve(m);
    if (report.status !== "ok") return undo(report.reason ?? conflictsWith(inTheWay(m, before, report, solve), before, m.constraints.find((k) => k.id === main)?.kind));
    if (collapsed(before, m) || closedUp(before, m)) return undo(COLLAPSES);
    if (report.dof >= was.dof) return restore({});
    const old = new Set(before.constraints.map((k) => k.id));
    const constraints = m.constraints.filter((k) => !old.has(k.id)).map((k) => k.id);
    const first = main ?? constraints[0];
    return { snap: constraints.length ? { ...(first ? { constraint: first } : {}), constraints } : {}, solved: report };
  } catch (e) {
    // A solve that threw leaves no report to hand on: replay solves the sketch itself.
    was = null;
    return undo(e);
  }
}

/** The most constraints a sketch may have for its conflict to be looked for one by one (upstream CONFLICT_PROBE_MAX). */
const MOST_PROBED = 64;

/** What the edits that try with the solver ask of this module (sketch/tries.ts). */
function judge(command: string, solve: Solve | undefined): Judge {
  if (!solve) throw new RangeError(`${command} needs the solver`);
  return { solve, inTheWay, collapsed };
}

/** The constraints an edit conflicts with, of those the sketch had before it (`before`), not the ones the edit itself added
 *  (upstream settle: a polygon's own equals are no reason). The solver names the ones it could not meet, which may leave out
 *  some the conflict needs, a Fix always, and take in others. So each constraint without which the edited sketch `m` still
 *  does not solve is dropped, and what is left is a set the edit conflicts with (upstream conflict_probe). The solver's names
 *  stand where the sketch is too large for that or the edit fails without any of them. An offset's dimension is in the way
 *  when they name it: the offset holds its distance itself, so the sketch solves no better without the dimension. So is a
 *  constraint they name without which the solver cannot read the sketch; one they do not name is left out then. */
export function inTheWay(m: SketchModel, before: SketchModel, { conflicting }: SolveReport, solve: Solve): string[] {
  const had = new Set(before.constraints.map((k) => k.id)), named = conflicting.filter((c) => had.has(c));
  if (m.constraints.length > MOST_PROBED) return named;
  let kept = m.constraints;
  const unread = new Set<string>();
  /** Null where the solver takes no such sketch, which says nothing of the constraint left out. */
  const holds = (constraints: SketchModel["constraints"]): boolean | null => {
    const t = structuredClone({ ...m, constraints });
    try {
      return solve(t).status === "ok" && !collapsed(m, t);
    } catch (e) {
      if (e instanceof RangeError) return null;
      throw e;
    }
  };
  try {
    if (holds(kept)) return named;
    for (const k of m.constraints) {
      const without = kept.filter((c) => c !== k);
      const offset = k.kind.kind === "offset_distance";
      if (!had.has(k.id)) continue;
      const solves = offset ? named.includes(k.id) : holds(without);
      if (solves === null && !named.includes(k.id)) unread.add(k.id);
      else if (solves === false) kept = without;
    }
  } catch {
    return named; // the solver crashed on one of them, and may not have started again for the next
  }
  const found = kept.flatMap((k) => (had.has(k.id) && !unread.has(k.id) ? [k.id] : []));
  return found.length ? found : named;
}

/** Why a constraint is refused for over-constraining the sketch it was added to (`before`): the constraints in the way
 *  (inTheWay), and the curves Fix holds among them. A Collinear (`added`) says what keeps its lines apart. */
export function conflictsWith(others: readonly string[], before: SketchModel, added?: ConstraintKind): string {
  return collinearRefusal(before, added, others) ?? `that would over-constrain the sketch (it conflicts with ${others.length ? others.join(", ") : "what the other constraints already determine"})${fixedInTheWay(before, others)}`;
}

/** Upstream apply_in_order: with one entity held (holdFirst), then the other (holdSecond), the constraint moves the
 *  free one, first keeping its size (holdTries); the positions of the first try that solves start the ordinary solve.
 *  A recorded hold names points and curves as they were when the step landed; an earlier amend may since have started
 *  a curve on another point (its own `<curve>.start` is then never minted), so each point resolves through the curves
 *  as they are now and anything gone is let go. */
export function solveEdit(model: SketchModel, edit: SketchEdit, solve: Solve, solved: NonNullable<SolveOptions["solved"]>): SolveReport {
  // The edit already solved the sketch as it left it (a drag's snap): no holds apply, so that solve stands.
  if (edit.solved) return edit.solved;
  const pointsNow = (ids: readonly string[]) => [...new Set(ids.flatMap((id) => resolvePoint(model, id) ?? []))];
  const curvesNow = (ids: readonly string[]) => ids.filter((id) => model.curves.some((c) => c.id === id));
  let plain: SolveReport | null = null;
  for (const hold of [edit.holdFirst, edit.holdSecond]) {
    if (!hold) continue;
    for (const t of holdTries(hold)) {
      const trial = structuredClone(model);
      // The mover's lines keep their length for this try only (upstream's temporary __keep_size constraints).
      const keep = curvesNow(t.keep).flatMap((id): SketchConstraint[] => {
        const c = trial.curves.find((x) => x.id === id)!;
        if (c.type === "line") {
          const [a, b] = lineEnds(trial, c);
          // sqrt, not Math.hypot (dist): what is solved with it may be measured and recorded, and hypot's last bit differs
          // between JavaScript engines.
          return [{ id: `__keep_size:${id}`, kind: { kind: "length", curve: id, value: Math.sqrt((b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2) }, driven: false }];
        }
        // An ellipse keeps its major axis as it is (length and direction: its centre-to-major offset), so with its radius
        // held it slides whole; the solver otherwise meets a tangency by stretching or turning the axis.
        if (c.type !== "ellipse") return [];
        const o = pointById(trial, c.center).pos, mj = pointById(trial, c.major).pos;
        return [
          { id: `__keep_size:${id}:x`, kind: { kind: "distance_x", a: c.center, b: c.major, value: Math.abs(mj[0] - o[0]) }, driven: false },
          { id: `__keep_size:${id}:y`, kind: { kind: "distance_y", a: c.center, b: c.major, value: Math.abs(mj[1] - o[1]) }, driven: false },
        ];
      });
      trial.constraints = [...trial.constraints, ...keep];
      const ok = solve(trial, { hold: pointsNow(t.points), holdRadii: curvesNow(t.radii) }).status === "ok";
      if (!ok || collapsed(model, trial)) {
        // Each try only adds equations, so a sketch the constraint makes inconsistent fails them all: once a try that
        // keeps no size of the mover fails (a resizing constraint fails the kept-size try by design, and solves the
        // next), one plain solve tells, and a conflict is reported without the remaining tries (a refusal used to cost
        // up to nine solves). A solution that only misses the tolerance (`reason`) is no conflict: the next try may meet it.
        if (!t.sized) plain ??= solve(structuredClone(model), { solved });
        if (plain && plain.status !== "ok" && plain.conflicting.length && !plain.reason) return plain;
        continue;
      }
      // The try's solve may also have retired or revived an offset's corner arcs (offset.ts commitConvex): the
      // offsets and id counters go with the curves, so the two never disagree.
      model.points = trial.points;
      model.curves = trial.curves;
      model.counters = trial.counters;
      if (trial.offsets) model.offsets = trial.offsets;
      return solve(model, { solved });
    }
  }
  return solve(model, { solved });
}

/** Why an edit is refused that leaves a curve its drawing would have refused: an ellipse with no major axis (its major
 *  end on its centre: addEllipse refuses one drawn so, and no solver can orient it), or a spline whose points no longer
 *  make a curve (spline.ts splineDefect); null when every curve is still one. */
export function degenerateCurve(m: SketchModel): string | null {
  const e = m.curves.find((c) => c.type === "ellipse" && !(dist(pointById(m, c.center).pos, pointById(m, c.major).pos) >= 1e-9));
  if (e) return `that would leave ellipse ${e.id} with no major axis: its major end on its centre`;
  for (const c of m.curves) {
    const why = c.type === "spline" ? splineDefect(m, c) : null;
    if (why) return why;
  }
  return null;
}

/** Why a constraint that holds only by shrinking a curve to nothing (collapsed) is refused. */
export const COLLAPSES = "that would over-constrain the sketch (it can only hold by shrinking a curve to nothing)";

/** Upstream `collapsed`: did a solve shrink a line or an arc to nothing (a degenerate way to satisfy tangency)? */
export function collapsed(before: SketchModel, after: SketchModel): boolean {
  const size = (m: SketchModel, id: string): number | null => {
    const c = m.curves.find((x) => x.id === id);
    // A spline has no size of its own to shrink: its points are held as points are.
    // An ellipse's size is the smaller of its radius across and its major half-axis: either at zero leaves no ellipse.
    return !c || c.type === "spline" ? null : c.type === "line" ? dist(...lineEnds(m, c)) : c.type === "ellipse" ? ellipseSize(m, c) : radiusOf(m, c);
  };
  return before.curves.some((c) => {
    const b = size(before, c.id), a = size(after, c.id);
    return b !== null && a !== null && b > 1e-6 && a < b * 1e-3;
  });
}

/** Did a solve close an arc up, both its ends on one point whatever its radius: longer than 1e-3 mm before and shorter
 *  than 1e-5 after (upstream shrunk judges an arc by its radius and by its length, each against its own size, #35313)?
 *  Asked of an edit as it lands, not of a recorded one, which keeps what it built. An arc whose sweep closed to nothing
 *  can read as a whole turn, so the way round between its ends counts too. */
export function closedUp(before: SketchModel, after: SketchModel): boolean {
  const size = (m: SketchModel, id: string): number | null => {
    const c = m.curves.find((x) => x.id === id);
    if (c?.type !== "arc") return null;
    const l = arcLength(m, c);
    return Math.min(l, 2 * Math.PI * radiusOf(m, c) - l);
  };
  return before.curves.some((c) => {
    const b = size(before, c.id), a = size(after, c.id);
    return b !== null && a !== null && b > 1e-3 && a < 1e-5;
  });
}

/**
 * Upstream c_symmetry: `a` and `b`, two points or two curves, mirror images of each other about `line`, or about `point`
 * (also a point id given as `line`, "origin" too). Two lines mirror their ends, each paired with the other line's end
 * nearest its mirror image (#2961, #2940); two circles or arcs mirror their centres and take equal radii. About a point,
 * each pair is joined by a construction line the point is the midpoint of. The first entity and the line or point stay,
 * the second mirrors onto them (apply_in_order). `line` may be `x` or `y`, the sketch's own axes (curveOrAxisRef).
 */
function symmetry(m: SketchModel, p: Record<string, unknown>, created: () => Created): SketchEdit {
  const ra = str(p["a"], "a"), rb = str(p["b"], "b");
  const ent = (r: string): Ent => {
    const q = resolvePoint(m, r);
    if (q) return { point: q };
    return { curve: curveById(m, r).id };
  };
  const ea = ent(ra), eb = ent(rb);
  const lineRef = p["line"];
  // `line` naming a point, not a curve or a sketch axis, is the centre (upstream symmetry_center).
  const centre = p["point"] !== undefined ? pointRef(m, p["point"], "point") : typeof lineRef === "string" && !m.curves.some((c) => c.id === lineRef) && !sketchAxisGeom(lineRef) ? resolvePoint(m, lineRef) : null;
  if (centre === null && lineRef === undefined) throw new RangeError("give the symmetry line, or a point to be symmetric about");
  const l = centre === null ? curveOrAxisRef(m, lineRef, "line") : null;
  if (l !== null && curveById(m, l).type !== "line") throw new RangeError(`the symmetry line ${l} must be a line`);
  const pos = (q: string) => pointById(m, q).pos;
  // The point pairs to mirror, and an Equal for two round curves.
  let pairs: [string, string][];
  let equal: [string, string] | null = null;
  if ("point" in ea && "point" in eb) pairs = [[ea.point, eb.point]];
  else if ("curve" in ea && "curve" in eb) {
    const ca = curveById(m, ea.curve), cb = curveById(m, eb.curve);
    if (ca.id === cb.id) throw new RangeError("choose two distinct curves");
    if (ca.type === "line" && cb.type === "line") {
      const mirror = (q: string): Vec2 => {
        if (centre !== null) return [2 * pos(centre)[0] - pos(q)[0], 2 * pos(centre)[1] - pos(q)[1]];
        const [o, e] = lineEnds(m, curveById(m, l!));
        return reflect(o, e, pos(q));
      };
      const near = (i: string, j: string) => dist(mirror(i), pos(j));
      const crossed = near(ca.start, cb.end) + near(ca.end, cb.start) < near(ca.start, cb.start) + near(ca.end, cb.end);
      pairs = crossed ? [[ca.start, cb.end], [ca.end, cb.start]] : [[ca.start, cb.start], [ca.end, cb.end]];
    } else if ((ca.type === "circle" || ca.type === "arc") && (cb.type === "circle" || cb.type === "arc")) {
      pairs = [[ca.center, cb.center]];
      equal = [ca.id, cb.id];
    } else throw new RangeError("symmetry needs two lines or two circles/arcs");
  } else throw new RangeError("symmetry needs two points or two curves");
  const ids: string[] = [];
  for (const [a, b] of pairs) {
    if (a === b) throw new RangeError("choose two distinct points");
    if (centre !== null) {
      if (a === centre || b === centre) throw new RangeError("symmetry about a point needs two other points");
      const join = addLine(m, a, b, true);
      ids.push(addConstraint(m, { kind: "midpoint", point: centre, curve: join.id }).id);
    } else ids.push(addConstraint(m, { kind: "symmetric", a, b, curve: l! }).id);
  }
  if (equal) ids.push(addConstraint(m, { kind: "equal", a: equal[0], b: equal[1] }).id);
  const pivot: Ent = centre !== null ? { point: centre } : { curve: l! };
  return { created: created(), strict: true, constraint: ids[0]!, holdFirst: holdWhile(m, [ea, pivot], [eb]), holdSecond: holdWhile(m, [eb, pivot], [ea]) };
}

/** The corners a fillet or chamfer takes (upstream corner_list): `point`, `a` and `b`, or `points` (each a point
 *  reference, {point} or {a, b}). */
function cornerList(p: Record<string, unknown>): { point?: string; a?: string; b?: string; at?: Vec2 }[] {
  const one = (v: unknown, what: string): { point?: string; a?: string; b?: string } => {
    if (typeof v === "string") return { point: v };
    if (v !== null && typeof v === "object" && !Array.isArray(v)) {
      const o = v as Record<string, unknown>;
      if (typeof o["point"] === "string") return { point: o["point"] };
      if (typeof o["a"] === "string" && typeof o["b"] === "string") return { a: o["a"], b: o["b"] };
    }
    throw new RangeError(`${what} must be a corner point, {point} or {a, b}`);
  };
  if (p["points"] !== undefined) {
    const list = p["points"];
    if (!Array.isArray(list) || !list.length || list.length > MAX_LIST_CORNERS) throw new RangeError(`points must list 1 to ${MAX_LIST_CORNERS} corners`);
    return list.map((v, i) => one(v, `points[${i}]`));
  }
  if (p["point"] !== undefined) return [one(p["point"], "point")];
  // `at` (sketch.fillet): the side of a whole circle kept when it is rounded with a line (corners.ts openCircleCorner).
  return [{ ...one({ a: p["a"], b: p["b"] }, "a and b"), ...(p["at"] !== undefined ? { at: vec2(p["at"], "at") } : {}) }];
}

/** The most corners one fillet or chamfer takes. */
const MAX_LIST_CORNERS = 1000;

/** The most curves one Equal over a list takes (upstream equal_curves). */
export const MAX_EQUAL_CURVES = 200;
/** The most points one sketch.constraint.horizontal_vertical lines up (upstream align_axes). */
export const MAX_ALIGN_POINTS = 200;

/** Upstream equal_curves (#4985): `curves` lists 2 to 200 lines or circles/arcs, each made equal to the first in one step.
 *  A pair already equal is not constrained twice; the solve moves as little as it can, so a dimensioned curve keeps its
 *  size and the others take it. NuoCAD refuses `a`/`b` given with `curves`, where upstream ignores them. */
function equalCurves(m: SketchModel, p: Record<string, unknown>, created: () => Created): SketchEdit {
  if (p["a"] !== undefined || p["b"] !== undefined) throw new RangeError("give curves, or a and b, not both");
  const list = p["curves"];
  if (!Array.isArray(list) || list.length < 2 || list.length > MAX_EQUAL_CURVES) throw new RangeError(`curves must list 2 to ${MAX_EQUAL_CURVES} lines or circles/arcs`);
  const ids: string[] = [];
  list.forEach((v, i) => {
    const id = curveRef(m, v, `curves[${i}]`);
    if (ids.includes(id)) throw new RangeError(`${id} is listed twice`);
    ids.push(id);
  });
  const [first, ...rest] = ids as [string, ...string[]];
  const added: string[] = [];
  for (const c of rest) {
    const already = m.constraints.some((k) => k.kind.kind === "equal" && ((k.kind.a === first && k.kind.b === c) || (k.kind.a === c && k.kind.b === first)));
    if (!already) added.push(addConstraint(m, { kind: "equal", a: first, b: c }).id);
  }
  return { created: created(), strict: true, removes: rest.length, ...(added.length ? { constraint: added[0]! } : {}) };
}

/** The point a Tangent operand names when it names no curve (upstream tangent_end, #12092). */
function tangentEnd(m: SketchModel, v: unknown): string | null {
  // `x` and `y` name the sketch's axes even before their lines exist: a point called `x` does not take the axis's place.
  if (typeof v !== "string" || m.curves.some((c) => c.id === v) || sketchAxisGeom(v)) return null;
  return resolvePoint(m, v);
}

/** The one curve that ends at point `q`, leaving out `other`; null when none or several do (upstream ended_by). Where a spline
 *  ends with one line or arc there, it is the line or the arc (NuoCAD's own: upstream refuses the point). */
function endedBy(m: SketchModel, q: string, other: string | null): string | null {
  const owners = m.curves.filter((c) => c.id !== other && (curveEnds(c)?.includes(q) ?? false));
  const plain = owners.filter((c) => c.type !== "spline");
  return owners.length === 1 ? owners[0]!.id : plain.length === 1 ? plain[0]!.id : null;
}

/** Whether `k` already holds through the sketch's own driving constraints (upstream already_held): the same coincidence
 *  either way round, or a point on a curve that is one of the curve's ends, a point it is drawn through, or tied to one. */
function alreadyHeld(m: SketchModel, k: ConstraintKind): boolean {
  const joined = (p: string, q: string) => p === q || m.constraints.some((c) => !c.driven && c.kind.kind === "coincident" && ((c.kind.a === p && c.kind.b === q) || (c.kind.a === q && c.kind.b === p)));
  if (k.kind === "coincident") return joined(k.a, k.b);
  if (k.kind === "point_on_curve") {
    const c = curveById(m, k.curve);
    const on = [...(curveEnds(c) ?? []), ...ownPoints(c)];
    return on.some((e) => joined(k.point, e)) || m.constraints.some((x) => !x.driven && x.kind.kind === "point_on_curve" && x.kind.point === k.point && x.kind.curve === k.curve);
  }
  return false;
}

/** Refuses a Tangent of `a` and `b` that would hold elsewhere than at the end picked. It names no place: of two where the curves
 *  meet the solver takes one (constraint-error.ts meeting). Only splines and ellipses can be tangent to a curve in both. `picks`:
 *  each operand's curve, the operand as given and the end it names. */
function refuseOtherEnd(m: SketchModel, a: string, b: string, picks: readonly (readonly [string, unknown, string | null])[]): void {
  if (![a, b].some((c) => ["spline", "ellipse"].includes(curveById(m, c).type))) return;
  const met = meeting(m, curveById(m, a), curveById(m, b));
  const groups = coincidentGroups(m), root = (q: string) => groups.get(q) ?? q;
  for (const [id, given, end] of picks) {
    if (!met || end === null) continue;
    const ends = curveEnds(curveById(m, id)), loop = ends !== null && root(ends[0]) === root(ends[1]);
    // A spline that ends in the point it starts from is read at its start there.
    if (ends && ends[0] === ends[1] && typeof given === "string" && given.endsWith(".end")) throw new RangeError(`${id} starts and ends at ${end}, and a Tangent holds its start there, not its end`);
    const held = loop ? [met.a, met.b].includes(end) : [met.a, met.b].some((q) => root(q) === root(end));
    if (!held) throw new RangeError(`${a} and ${b} meet at ${met.a} too, and a Tangent holds them there, not at ${end}: for both ends, draw a short line from ${end} and make each curve tangent to it`);
  }
}

/**
 * Tangent with a curve's end point for `a` or `b` (upstream tangent_at_end, #12092, #13356): that end lies on the other
 * curve (or on the other end point), and the curve it ends is tangent to the other curve there, both in one step. An end
 * that already lies there adds only the tangency, which is then redundant when it holds already. A line's end picked
 * with a curve is what moves (the line turns about its far end); at a joint the curve it ends stays and the other moves;
 * otherwise the first pick stays. Null when both operands are curves.
 */
function tangentAtEnd(m: SketchModel, p: Record<string, unknown>, created: () => Created): SketchEdit | null {
  const pa = tangentEnd(m, p["a"]), pb = tangentEnd(m, p["b"]);
  if (pa === null && pb === null) return null;
  const notAnEnd = (key: string) => new RangeError(`${String(p[key])} is not the end of one curve: pick a curve, or the end point of a line, an arc or a spline`);
  const ca = pa === null ? curveOrAxisRef(m, p["a"], "a") : null;
  const cb = pb === null ? curveOrAxisRef(m, p["b"], "b") : null;
  // `<curve>.start` / `.end` names its curve (upstream end_owner): at a merged joint two curves end at the one point.
  const endOwner = (v: unknown) => {
    const c = typeof v === "string" ? /^(.+)\.(start|end)$/.exec(v)?.[1] : undefined;
    return c !== undefined && m.curves.some((x) => x.id === c && curveEnds(x) !== null) ? c : null;
  };
  const a = ca ?? endOwner(p["a"]) ?? endedBy(m, pa!, cb);
  if (!a) throw notAnEnd("a");
  const b = cb ?? endOwner(p["b"]) ?? endedBy(m, pb!, a);
  if (!b) throw notAnEnd("b");
  if (a === b) throw new RangeError("pick two different curves");
  const touch: ConstraintKind | null =
    pa !== null && pb !== null ? (pa !== pb ? { kind: "coincident", a: pa, b: pb } : null)
    : pa !== null ? { kind: "point_on_curve", point: pa, curve: b }
    : { kind: "point_on_curve", point: pb!, curve: a };
  // A joint: the end already lies on the other curve (it is that curve's end, or joined to it).
  const joint = touch === null || alreadyHeld(m, touch);
  if (touch && !joint) addConstraint(m, touch);
  const tangent = addConstraint(m, { kind: "tangent", a, b });
  refuseOtherEnd(m, a, b, [[a, p["a"], pa], [b, p["b"], pb]]);
  const end = pa !== null && pb === null ? { q: pa, own: a, other: b } : pb !== null && pa === null ? { q: pb, own: b, other: a } : null;
  const own = end ? curveById(m, end.own) : null;
  if (end && !joint && own?.type === "line") {
    const far = own.start === end.q ? own.end : own.start;
    const first: Ent[] = [{ curve: end.other }, { point: far }], second: Ent = { point: end.q };
    return { created: created(), strict: true, constraint: tangent.id, holdFirst: holdWhile(m, first, [second]), holdSecond: holdWhile(m, [second], first) };
  }
  const [stay, moves] = end && joint ? [end.own, end.other] : [a, b];
  return { created: created(), strict: true, constraint: tangent.id, holdFirst: holdWhile(m, [{ curve: stay }], [{ curve: moves }]), holdSecond: holdWhile(m, [{ curve: moves }], [{ curve: stay }]) };
}

/** Concentric with a circle, an arc or an ellipse (NuoCAD's own) and a sketch point, either way round (upstream #10487, c_concentric): the point and
 *  the centre coincide, the first pick staying. Null when the operands are not one round curve and one point. */
function concentricPoint(m: SketchModel, p: Record<string, unknown>, created: () => Created): SketchEdit | null {
  const round = (v: unknown) => (typeof v === "string" ? m.curves.find((c): c is SketchCircle | SketchArc | SketchEllipse => c.id === v && (c.type === "circle" || c.type === "arc" || c.type === "ellipse")) : undefined);
  const point = (v: unknown) => (typeof v === "string" && !m.curves.some((c) => c.id === v) ? resolvePoint(m, v) : null);
  const ca = round(p["a"]), cb = round(p["b"]), pa = point(p["a"]), pb = point(p["b"]);
  const pair = ca && pb ? { c: ca, q: pb, curveFirst: true } : cb && pa ? { c: cb, q: pa, curveFirst: false } : null;
  if (!pair) return null;
  const centre = pair.c.center;
  if (pair.q === centre) throw new RangeError(`${pair.q} is already the centre of ${pair.c.id}`);
  const first: Ent = pair.curveFirst ? { curve: pair.c.id } : { point: pair.q };
  const second: Ent = pair.curveFirst ? { point: pair.q } : { curve: pair.c.id };
  return constrain(m, created, { kind: "coincident", a: centre, b: pair.q }, [first], second);
}

/** The points sketch.constraint.fix acts on: the points named, and the points of the curves named (upstream fixes the
 *  curve, which also holds its radius), never the origin nor a linked point: projected geometry is always fixed, and
 *  upstream c_fix leaves it alone (a Fix on it would only be redundant). */
function fixTargets(m: SketchModel, p: Record<string, unknown>, linked = false): Set<string> {
  const refs: string[] = [];
  if (p["entity"] !== undefined) refs.push(str(p["entity"], "entity"));
  if (p["entities"] !== undefined) {
    if (!Array.isArray(p["entities"])) throw new RangeError("entities must be a list of ids");
    refs.push(...p["entities"].map((e, i) => str(e, `entities[${i}]`)));
  }
  if (!refs.length) throw new RangeError("entity or entities must name sketch points or curves");
  const pts = new Set<string>();
  for (const r of refs) {
    const pid = resolvePoint(m, r);
    if (pid) pts.add(pid);
    else for (const q of curvePoints(curveById(m, r))) pts.add(q);
  }
  pts.delete(ORIGIN);
  // Upstream c_fix skips linked points: projected geometry is always fixed. An unfix still reaches them.
  if (!linked) for (const q of pts) if (pointById(m, q).link !== undefined) pts.delete(q);
  return pts;
}

/**
 * A toggle's value as it lands: fix/unfix and normal/construction are decided from the sketch when `fixed` or `value`
 * is absent, so the step records the value it took, and a replay after an earlier step changed does not flip it. The
 * params as they are when the step names its value or names entities the sketch lacks (the edit refuses those).
 */
export function frozenToggle(command: SketchEditCommand, p: Record<string, unknown>, m: SketchModel): Record<string, unknown> {
  try {
    if (command === "sketch.constraint.fix" && typeof p["fixed"] !== "boolean") {
      const has = (q: string) => m.constraints.some((c) => c.kind.kind === "fix" && c.kind.point === q);
      return { ...p, fixed: ![...fixTargets(m, p)].every(has) };
    }
    if (command === "sketch.toggle_driven" && typeof p["driven"] !== "boolean" && typeof p["constraint"] === "string") {
      const c = m.constraints.find((k) => k.id === p["constraint"]);
      if (c) return { ...p, driven: !c.driven };
    }
    if (command === "sketch.construction" && typeof p["value"] !== "boolean" && Array.isArray(p["curves"]) && p["curves"].length) {
      const cs = p["curves"].map((id, i) => curveById(m, str(id, `curves[${i}]`)));
      return { ...p, value: !cs.every(isConstruction) };
    }
  } catch {
    // Unknown entities: the edit itself refuses them.
  }
  return p;
}

/** A clockwise arc from `start` to `end`: stored counter-clockwise from `end` to `start`, reversed, with its own
 *  points still named `<id>.start` (where it starts) and `<id>.end`. */
function addArcReversed(m: SketchModel, c: PointArg, start: PointArg, end: PointArg) {
  const id = fresh(m, "a");
  const s = start.ref ?? addPoint(m, start.pos, `${id}.start`).id;
  const e = end.ref ?? addPoint(m, end.pos, `${id}.end`).id;
  return addArc(m, c, { pos: end.pos, ref: e }, { pos: start.pos, ref: s }, true, id);
}

/** A closed outline through `corners` on new points (upstream polygon_lines): its lines in order, and its corners. */
function polygonLines(m: SketchModel, corners: readonly Vec2[]): { lines: string[]; points: string[] } {
  const points = corners.map((c) => addPoint(m, c).id);
  return { lines: points.map((a, i) => addLine(m, a, points[(i + 1) % points.length]!).id), points };
}

/** An axis-aligned rectangle's horizontal and vertical constraints (upstream rect_constraints), bottom, top, right, left. */
function rectangleAxes(m: SketchModel, l: readonly string[]): string[] {
  return [
    addConstraint(m, { kind: "horizontal", curve: l[0]! }).id,
    addConstraint(m, { kind: "horizontal", curve: l[2]! }).id,
    addConstraint(m, { kind: "vertical", curve: l[1]! }).id,
    addConstraint(m, { kind: "vertical", curve: l[3]! }).id,
  ];
}

/** The most sides a polygon takes (upstream sides()). */
export const MAX_POLYGON_SIDES = 200;

/**
 * Upstream polygon(): `n` equal sides with corners `rv` from `c`, the first at angle `start`, tied to a construction
 * circle about the centre. Inscribed: the corners lie on that circle. Circumscribed: the circle touches the first side and
 * the corners lie on a second, concentric construction circle, which keeps the polygon regular (equal sides tangent to
 * one circle leave every other corner free, upstream #7395). Returns the sides and the polygon's constraints.
 */
function regularPolygon(m: SketchModel, c: Vec2, rv: number, start: number, n: number, inscribed: boolean): [string[], string[]] {
  const { lines: l, points: q } = polygonLines(m, polygonCorners(c, rv, start, n));
  const cons = l.slice(1).map((b, i) => addConstraint(m, { kind: "equal", a: l[i]!, b }).id);
  const support = addCircle(m, { pos: c }, inscribed ? rv : rv * Math.cos(Math.PI / n));
  support.construction = true;
  if (inscribed) {
    for (const pt of q) cons.push(addConstraint(m, { kind: "point_on_curve", point: pt, curve: support.id }).id);
  } else {
    const ring = addCircle(m, { pos: c }, rv);
    ring.construction = true;
    cons.push(addConstraint(m, { kind: "concentric", a: support.id, b: ring.id }).id);
    for (const pt of q) cons.push(addConstraint(m, { kind: "point_on_curve", point: pt, curve: ring.id }).id);
    cons.push(addConstraint(m, { kind: "tangent", a: l[0]!, b: support.id }).id);
  }
  return [l, cons];
}

/** The `n` corners of a regular polygon about `c` with circumradius `rv`, the first at angle `start` (radians),
 *  counter-clockwise. Shared by the polygon commands and the tools' previews. */
export function polygonCorners(c: Vec2, rv: number, start: number, n: number): Vec2[] {
  return Array.from({ length: n }, (_, i): Vec2 => [c[0] + rv * Math.cos(start + (2 * Math.PI * i) / n), c[1] + rv * Math.sin(start + (2 * Math.PI * i) / n)]);
}

/** The regular `n`-gon with the side `a` to `b` (upstream polygon_edge): its centre to the left of that side, its
 *  circumradius, and the angle of corner `a`; null when `a` and `b` (nearly) meet. */
export function edgePolygon(a: Vec2, b: Vec2, n: number): { c: Vec2; rv: number; start: number } | null {
  const e = dist(a, b);
  if (!(e >= 1e-9)) return null;
  const rv = e / (2 * Math.sin(Math.PI / n)), apothem = rv * Math.cos(Math.PI / n);
  const d: Vec2 = [(b[0] - a[0]) / e, (b[1] - a[1]) / e];
  const c: Vec2 = [(a[0] + b[0]) / 2 - d[1] * apothem, (a[1] + b[1]) / 2 + d[0] * apothem];
  return { c, rv, start: Math.atan2(a[1] - c[1], a[0] - c[0]) };
}

/** An overall slot's arc centres: its ends `a` and `b` moved in by half the width `w`; null unless it is longer than wide. */
export function slotOverallCentres(a: Vec2, b: Vec2, w: number): [Vec2, Vec2] | null {
  const len = dist(a, b);
  if (len <= w) return null;
  const d: Vec2 = [(b[0] - a[0]) / len, (b[1] - a[1]) / len], h = w / 2;
  return [[a[0] + d[0] * h, a[1] + d[1] * h], [b[0] - d[0] * h, b[1] - d[1] * h]];
}

/** A centre-point slot's arc centres: the end `e` and its mirror image through the middle `c`. */
export function slotCentrePointCentres(c: Vec2, e: Vec2): [Vec2, Vec2] {
  return [[2 * c[0] - e[0], 2 * c[1] - e[1]], e];
}

/**
 * Upstream slot_parts: a straight slot with arc centres `c0` and `c1`, two lines and two equal arc caps tangent where they
 * meet, and its middle (#7908): a point held at the midpoint of a construction line between the arc centres, which adds
 * no freedom. Returns the curves (line, far cap, line, near cap) and the slot's constraints.
 */
function straightSlot(m: SketchModel, c0: Vec2, c1: Vec2, w: number): [string[], string[]] {
  const len = dist(c0, c1);
  if (len < 1e-9) throw new RangeError("the slot ends must differ");
  const h = w / 2, n: Vec2 = [-(c1[1] - c0[1]) / len, (c1[0] - c0[0]) / len];
  const at = (o: Vec2, s: number): Vec2 => [o[0] + n[0] * h * s, o[1] + n[1] * h * s];
  const [p0, p1, p2, p3] = [at(c0, -1), at(c1, -1), at(c1, 1), at(c0, 1)].map((q) => addPoint(m, q)) as [SketchPoint, SketchPoint, SketchPoint, SketchPoint];
  const l1 = addLine(m, p0.id, p1.id);
  const a1 = addArc(m, { pos: c1 }, { pos: p1.pos, ref: p1.id }, { pos: p2.pos, ref: p2.id });
  const l2 = addLine(m, p2.id, p3.id);
  const a0 = addArc(m, { pos: c0 }, { pos: p3.pos, ref: p3.id }, { pos: p0.pos, ref: p0.id });
  const cons = ([[l1, a1], [l2, a1], [l1, a0], [l2, a0]] as const).map(([l, a]) => addConstraint(m, { kind: "tangent", a: l.id, b: a.id }).id);
  cons.push(addConstraint(m, { kind: "equal", a: a0.id, b: a1.id }).id);
  const axis = addLine(m, a0.center, a1.center, true);
  const middle = addPoint(m, [(c0[0] + c1[0]) / 2, (c0[1] + c1[1]) / 2]);
  cons.push(addConstraint(m, { kind: "midpoint", point: middle.id, curve: axis.id }).id);
  return [[l1.id, a1.id, l2.id, a0.id], cons];
}

/** A polygon's `sides`: an integer from 3 to 200, 6 when absent (upstream sides()). */
function sidesArg(p: Record<string, unknown>): number {
  const n = p["sides"] ?? 6;
  if (typeof n !== "number" || !Number.isInteger(n) || n < 3 || n > MAX_POLYGON_SIDES) throw new RangeError(`sides must be an integer from 3 to ${MAX_POLYGON_SIDES}`);
  return n;
}

/** An optional angle in degrees. */
function angleArg(p: Record<string, unknown>, key: string): number | null {
  const v = p[key];
  if (v === undefined) return null;
  if (typeof v !== "number" || !Number.isFinite(v)) throw new RangeError(`${key} must be a number of degrees`);
  return v;
}

/** The arc along the middle of a curved slot: its centre, its radius, and its angle from `from` counter-clockwise through
 *  `sweep` (upstream arc_slot_center and arc_slot_three). */
function slotArc(p: Record<string, unknown>): { o: Vec2; r: number; from: number; sweep: number } {
  const s = vec2(p["start"], "start"), turn = 2 * Math.PI;
  const span = (from: number, to: number) => (((to - from) % turn) + turn) % turn;
  if (p["through"] !== undefined) {
    const t = vec2(p["through"], "through"), e = vec2(p["end"], "end"), cc = circumcircle(s, t, e);
    if (!cc) throw new RangeError("the three points lie on one line");
    const at = (q: Vec2) => angleOf(q[1] - cc.center[1], q[0] - cc.center[0]);
    // Counter-clockwise from the start it must pass the place between; otherwise it runs from the end.
    const ahead = span(at(s), at(t)) < span(at(s), at(e));
    return { o: cc.center, r: cc.r, from: at(ahead ? s : e), sweep: ahead ? span(at(s), at(e)) : span(at(e), at(s)) };
  }
  const o = vec2(p["center"], "center"), r = apart(o, s);
  if (r < 1e-9) throw new RangeError("the start must differ from the centre");
  const from = angleOf(s[1] - o[1], s[0] - o[0]);
  if (typeof p["sweep"] === "number") return { o, r, from, sweep: (p["sweep"] * Math.PI) / 180 };
  const e = vec2(p["end"], "end");
  if (dist(o, e) < 1e-9) throw new RangeError("the end must differ from the centre");
  return { o, r, from, sweep: span(from, angleOf(e[1] - o[1], e[0] - o[0])) };
}

/** Upstream arc_slot: two sides and a construction arc between them about one centre, and two round ends tangent to both
 *  sides, which makes them equal. A point stays at the middle of the construction arc, as far from one end as from the
 *  other. The width is the diameter of a round end. */
function arcSlot(m: SketchModel, { o, r, from, sweep }: { o: Vec2; r: number; from: number; sweep: number }, w: number): { curves: string[]; held: string[]; centreArc: string; middle: string; width: string } {
  const h = w / 2, to = from + sweep;
  if (h >= r - 1e-9) throw new RangeError("the slot is as wide as its arc's diameter or wider");
  if (!(sweep > 1e-6 && sweep < 2 * Math.PI - 1e-6)) throw new RangeError("the slot's arc needs a length, less than a whole turn");
  // Past half a turn the round ends come towards each other; upstream draws them through each other.
  if (sweep > Math.PI && 2 * r * Math.sin(Math.PI - sweep / 2) <= w + 1e-9) throw new RangeError(`the slot's round ends would meet: between their centres are ${Number((2 * r * Math.sin(Math.PI - sweep / 2)).toFixed(3))} mm, and the slot is ${w} mm wide. Make its arc shorter, or draw a ring of two circles`);
  const at = (t: number, rr: number) => { const [cos, sin] = cosSin(t); return addPoint(m, [o[0] + cos * rr, o[1] + sin * rr]); };
  const on = (q: SketchPoint) => ({ pos: q.pos, ref: q.id });
  const centre = addPoint(m, o), ps = at(from, r), pe = at(to, r), mid = at(from + sweep / 2, r);
  const os = at(from, r + h), is = at(from, r - h), oe = at(to, r + h), ie = at(to, r - h);
  const outer = addArc(m, on(centre), on(os), on(oe)), inner = addArc(m, on(centre), on(is), on(ie));
  const far = addArc(m, on(pe), on(oe), on(ie)), near = addArc(m, on(ps), on(is), on(os));
  const along = addArc(m, on(centre), on(ps), on(pe));
  along.construction = true;
  const held = ([[outer, far], [inner, far], [outer, near], [inner, near]] as const).map(([a, b]) => addConstraint(m, { kind: "tangent", a: a.id, b: b.id }).id);
  held.push(addConstraint(m, { kind: "point_on_curve", point: mid.id, curve: along.id }).id);
  held.push(addConstraint(m, { kind: "equal", a: addLine(m, mid.id, ps.id, true).id, b: addLine(m, mid.id, pe.id, true).id }).id);
  const width = addConstraint(m, { kind: "diameter", curve: far.id, value: w }).id;
  return { curves: [outer.id, far.id, inner.id, near.id], held, centreArc: along.id, middle: mid.id, width };
}

/** Upstream rect_edge_center: a rectangle with `anchor` at the middle of its first side and `corner` on the opposite one. */
function edgeCentreRectangle(m: SketchModel, p: Record<string, unknown>): { lines: string[]; held: string[] } {
  const along = p["line"] ?? (typeof p["anchor"] === "string" && p["anchor"].startsWith("mid:") ? p["anchor"].slice(4) : undefined);
  const anchor = pointArg(m, p["anchor"], "anchor"), a = anchor.pos, k = vec2(p["corner"], "corner");
  let d: Vec2 = p["direction"] !== undefined ? vec2(p["direction"], "direction") : [1, 0];
  if (along !== undefined) {
    const l = curveById(m, curveOrAxisRef(m, along, "line"));
    if (l.type !== "line") throw new RangeError(`\`${l.id}\` is not a line`);
    d = sub(pointById(m, l.end).pos, pointById(m, l.start).pos);
  }
  const len = Math.sqrt(d[0] ** 2 + d[1] ** 2);
  if (!(len > 1e-9)) throw new RangeError("the direction has no length");
  d = [d[0] / len, d[1] / len];
  const n: Vec2 = [-d[1], d[0]], rel = sub(k, a), w = rel[0] * n[0] + rel[1] * n[1], h = Math.abs(rel[0] * d[0] + rel[1] * d[1]);
  const least = 1e-9 * Math.max(Math.hypot(...a), Math.hypot(...k), 1);
  if (!(Math.abs(w) >= least && h >= least)) throw new RangeError("the corner must be off the anchored side's line and not straight across from the anchor");
  const at = (s: number, t: number): Vec2 => [a[0] + d[0] * s + n[0] * t, a[1] + d[1] * s + n[1] * t];
  const { lines } = polygonLines(m, [at(-h, 0), at(h, 0), at(h, w), at(-h, w)]);
  const [l0, l1, l2, l3] = lines as [string, string, string, string];
  const across = Math.abs(d[1]) < 1e-12, up = Math.abs(d[0]) < 1e-12;
  const kinds: ConstraintKind[] = across || up
    ? [{ kind: across ? "horizontal" : "vertical", curve: l0 }, { kind: across ? "horizontal" : "vertical", curve: l2 }, { kind: across ? "vertical" : "horizontal", curve: l1 }, { kind: across ? "vertical" : "horizontal", curve: l3 }]
    : [{ kind: "perpendicular", a: l0, b: l1 }, { kind: "parallel", a: l0, b: l2 }, { kind: "parallel", a: l1, b: l3 }];
  const held = kinds.map((kind) => addConstraint(m, kind).id);
  held.push(addConstraint(m, { kind: "midpoint", point: anchor.ref ?? addPoint(m, a).id, curve: l0 }).id);
  return { lines, held };
}

/** A slot's `width` (upstream slot_width): a positive number below 1e9 mm (expressions are not ported). */
function widthArg(p: Record<string, unknown>): number {
  const w = p["width"];
  if (w !== undefined && typeof w !== "number") throw new RangeError("`width` must be a number");
  if (!(typeof w === "number" && w > 1e-9 && w < 1e9)) throw new RangeError("`width` must be positive");
  return w;
}

/** The direction leaving curve `c` at its end point `q`, continuing the curve past that end (upstream leaving_dir); null
 *  when `q` is not an end of a line, an arc or a spline that is not periodic. An arc's stored ends run counter-clockwise,
 *  whichever way it was drawn; a control point spline leaves its ends along its end legs (a clamped B-spline's end
 *  tangent), a fit point spline along its natural cubic's end tangent (spline.ts fitEndDirection). */
export function leavingDir(m: SketchModel, c: SketchCurve, q: string): Vec2 | null {
  const unit = (v: Vec2): Vec2 | null => {
    const l = Math.hypot(v[0], v[1]);
    return l > 1e-12 && Number.isFinite(l) ? [v[0] / l, v[1] / l] : null;
  };
  if (c.type === "line") {
    const a = pointById(m, c.start).pos, b = pointById(m, c.end).pos;
    return q === c.end ? unit(sub(b, a)) : q === c.start ? unit(sub(a, b)) : null;
  }
  if (c.type === "spline") {
    if (c.periodic || (q !== c.points[0] && q !== c.points.at(-1))) return null;
    if (!c.control) {
      const into = fitEndDirection(m, c, q);
      return into && [-into[0], -into[1]];
    }
    const leg = endLeg(c, q);
    return unit(sub(pointById(m, leg.end).pos, pointById(m, leg.next).pos));
  }
  if (c.type !== "arc" || (q !== c.start && q !== c.end)) return null;
  const v = sub(pointById(m, q).pos, pointById(m, c.center).pos);
  const ccw = unit([-v[1], v[0]]);
  if (!ccw) return null;
  return q === c.end ? ccw : [-ccw[0], -ccw[1]];
}

/** The centre of the arc that leaves `start` in direction `dir` and ends at `end`, and whether it runs counter-clockwise;
 *  null straight ahead or back, where no arc does (upstream tangent_arc_centre). */
export function tangentArcCentre(dir: Vec2, start: Vec2, end: Vec2): { center: Vec2; ccw: boolean } | null {
  const n: Vec2 = [-dir[1], dir[0]], d = sub(end, start);
  const len = Math.hypot(d[0], d[1]), den = 2 * (n[0] * d[0] + n[1] * d[1]);
  if (len < 1e-9 || Math.abs(den) < 1e-9 * Math.max(len, 1e-9)) return null;
  const k = (len * len) / den;
  return { center: [start[0] + n[0] * k, start[1] + n[1] * k], ccw: den > 0 };
}

/** The curve a tangent arc leaves from at point `picked`, and the end point it leaves at (upstream
 *  tangent_start_candidates and tangent_start_curve): the picked point first, then any other point at the same place (a
 *  trimmed arc's end lies on the end of the curve that trimmed it, #1485); with `curve`, that curve. */
export function tangentStart(m: SketchModel, picked: string, curve?: string): { curve: SketchCurve; point: string } | null {
  const at = pointById(m, picked).pos;
  const tol = 1e-6 * Math.max(Math.hypot(at[0], at[1]), 1);
  const candidates = [picked, ...m.points.filter((q) => q.id !== picked && dist(q.pos, at) <= tol).map((q) => q.id)];
  const curves = curve !== undefined ? [curveById(m, curve)] : m.curves.filter((c) => !c.construction);
  for (const q of candidates) for (const c of curves) if (leavingDir(m, c, q)) return { curve: c, point: q };
  return null;
}

/** Upstream arc_tangent: an arc leaving the end of a line, an arc or a spline along it, to `end` (coordinates, or a
 *  point it then ends on, so a chain can close), held tangent to that curve. */
function tangentArc(m: SketchModel, p: Record<string, unknown>, created: () => Created): SketchEdit {
  const startRef = p["start"];
  // A snapped place that is no point yet ("on:l3:…", "mid:l1") is no end to start from (upstream #10653).
  if (typeof startRef === "string" && startRef.includes(":")) throw new RangeError("`start` must be the end point of a line or arc");
  const picked = pointRef(m, startRef, "start");
  const endV = p["end"];
  const endRef = typeof endV === "string" ? pointRef(m, endV, "end") : undefined;
  const end = endRef !== undefined ? pointById(m, endRef).pos : vec2(endV, "end");
  const curve = p["curve"] !== undefined ? curveRef(m, p["curve"], "curve") : undefined;
  const from = tangentStart(m, picked, curve);
  if (!from) throw new RangeError(curve !== undefined ? "`start` is not an end of that curve" : "no line, arc or spline ends at `start`");
  const s0 = pointById(m, from.point).pos;
  const t = tangentArcCentre(leavingDir(m, from.curve, from.point)!, s0, end);
  if (!t) throw new RangeError("the end is straight ahead: draw a line instead");
  const start: PointArg = { pos: s0, ref: from.point }, stop: PointArg = endRef !== undefined ? { pos: end, ref: endRef } : { pos: end };
  const arc = t.ccw ? addArc(m, { pos: t.center }, start, stop) : addArcReversed(m, { pos: t.center }, start, stop);
  if (p["construction"] === true) arc.construction = true;
  addConstraint(m, { kind: "tangent", a: from.curve.id, b: arc.id });
  return { created: created(), strict: false };
}

/** The creators `sketch.draw.dimensioned` takes, and the dimension roles each offers (upstream sketch_dimensioned.rs). */
export const DIMENSIONED_ROLES: Readonly<Record<string, readonly string[]>> = {
  "sketch.line": ["length", "angle"],
  "sketch.line.midpoint": ["length", "angle"],
  "sketch.rectangle.two_point": ["width", "height"],
  "sketch.rectangle.center": ["width", "height"],
  "sketch.rectangle.three_point": ["width", "height"],
  "sketch.circle.center": ["radius", "diameter"],
  "sketch.circle.two_point": ["radius", "diameter"],
  "sketch.circle.three_point": ["radius", "diameter"],
  "sketch.arc.center_point": ["radius", "sweep"],
  // Its major radius from the centre to the end of the major axis, and its minor radius (upstream 80fb02f0b, #10279).
  "sketch.ellipse": ["major_radius", "minor_radius"],
  "sketch.slot.center_to_center": ["length", "width"],
  "sketch.slot.overall": ["length", "width"],
  "sketch.slot.center_point": ["length", "width"],
  "sketch.polygon.inscribed": ["radius"],
  "sketch.polygon.circumscribed": ["radius"],
  // A polygon drawn by a side can be sized by that side instead (upstream #11271).
  "sketch.polygon.edge": ["radius", "length"],
};

/**
 * Upstream `sketch.draw.dimensioned`: a shape and the values typed while drawing it, as one step. Each typed value
 * becomes a driving dimension; one the sketch already determines (a rectangle drawn onto another's side) is placed
 * driven instead of refused, and one it determines with another value refuses the step. A typed sweep places the
 * arc's end (the sweep dimension itself is not ported).
 */
function drawDimensioned(m: SketchModel, p: Record<string, unknown>, solve?: Solve): { incidental: readonly string[]; merged?: readonly PointMerge[] } {
  const create = p["command"];
  const roles = typeof create === "string" ? DIMENSIONED_ROLES[create] : undefined;
  if (!roles || !isSketchEdit(create as string)) throw new RangeError(`command must be one of ${Object.keys(DIMENSIONED_ROLES).join(", ")}`);
  const params = p["params"], dims = p["dimensions"];
  if (params === null || typeof params !== "object" || Array.isArray(params)) throw new RangeError("params must be an object");
  if (dims === null || typeof dims !== "object" || Array.isArray(dims)) throw new RangeError("dimensions must be an object");
  const entries = Object.entries(dims as Record<string, unknown>);
  const bad = entries.find(([role]) => !roles.includes(role));
  if (bad) throw new RangeError(`${create} takes the dimensions ${roles.join(", ")}, not ${bad[0]}`);
  if ("radius" in dims && "diameter" in dims) throw new RangeError("choose radius or diameter, not both");
  if ("radius" in dims && "length" in dims) throw new RangeError("choose radius or length, not both");
  const inner: Record<string, unknown> = { ...(params as Record<string, unknown>) };
  for (const [role, v] of entries) {
    if (typeof v !== "number" || !Number.isFinite(v) || Math.abs(v) > MAX_TYPED_VALUE) throw new RangeError(`the ${role} dimension must be a number`);
    if (role !== "angle" && role !== "sweep" && !(v > MIN_TYPED_LENGTH)) throw new RangeError(`the ${role} dimension must be positive`);
    if (role === "sweep") {
      if (!(Math.abs(v) > 1e-9 && Math.abs(v) < 360)) throw new RangeError("sweep must be nonzero and less than a full turn");
      inner["sweep"] = v;
      delete inner["end"];
    }
  }
  // Upstream measures an overall slot's length between its caps (overall_length, not ported); NuoCAD dimensions the
  // straight side to the length less the width, the same slot as long as the width stays.
  if (create === "sketch.slot.overall" && typeof (dims as Record<string, unknown>)["length"] === "number") {
    const width = (dims as Record<string, unknown>)["width"] ?? inner["width"];
    if (typeof width === "number" && (dims as Record<string, number>)["length"]! <= width + 1e-9) throw new RangeError("overall slot length must exceed its width");
  }
  if (create === "sketch.line") {
    if (inner["closed"] === true || !Array.isArray(inner["points"]) || inner["points"].length !== 2) throw new RangeError("dimensioned line creation needs exactly two points");
    if ("angle" in dims) inner["infer"] = false;
  }
  const shape = applySketchEdit(create as SketchEditCommand, inner, m);
  const curves = shape.created.curves;
  const curve = (i: number) => {
    const c = curves[i];
    if (!c) throw new RangeError("the creator did not return the expected curve");
    return c;
  };
  // Each typed value is checked against the solve before it; a sketch that does not solve takes them unchecked. The checks
  // solve copies: the step moves nothing until replay solves it, so its recorded decision places what this placed.
  const base = solve?.(structuredClone(m));
  let dof = base?.status === "ok" ? base.dof : Infinity;
  for (const [role, value] of entries) {
    if (role === "sweep") continue;
    let v = value as number;
    const [entities, type] =
      create === "sketch.line" || create === "sketch.line.midpoint" ? [[curve(0)], role]
      // Upstream dimensions the major radius with its `major` type; NuoCAD has none, and measures the same size as the
      // distance from the centre to the end of the major axis. A radius on an ellipse is its minor radius.
      : create === "sketch.ellipse" ? role === "major_radius" ? ellipseMajorEnds(m, curve(0)) : [[curve(0)], "radius"]
      : (create as string).startsWith("sketch.rectangle.") ? [[curve(role === "height" ? 1 : 0)], "length"]
      : (create as string).startsWith("sketch.slot.") ? role === "width" ? [[curve(1)], "diameter"] : [[curve(0)], "length"]
      : (create as string).startsWith("sketch.polygon.") ? role === "length" ? [[curve(0)], "length"] : [[supportCircle(m, curves)], "radius"]
      : [[curve(0)], role];
    if (create === "sketch.slot.overall" && role === "length") v -= ((dims as Record<string, unknown>)["width"] ?? inner["width"]) as number;
    const before = structuredClone(m);
    dimension(m, { entities, type, value: v }, () => ({ points: [], curves: [], constraints: [], dimensions: [] }));
    const r = base?.status === "ok" ? solve?.(structuredClone(m)) : undefined;
    if (r && r.status !== "ok") throw new RangeError(`the ${role} dimension conflicts with the sketch: other constraints already determine it with a different value`);
    if (r && r.dof >= dof) {
      // Already determined: a driven reference instead.
      Object.assign(m, before);
      dimension(m, { entities, type, driven: true }, () => ({ points: [], curves: [], constraints: [], dimensions: [] }));
    } else if (r) dof = r.dof;
  }
  return { incidental: shape.incidental ?? [], ...(shape.merged ? { merged: shape.merged } : {}) };
}

/** An ellipse's centre and the end of its major axis, measured as a distance: its major radius. */
function ellipseMajorEnds(m: SketchModel, id: string): [string[], string] {
  const e = curveById(m, id);
  if (e.type !== "ellipse") throw new RangeError("the creator did not return the expected curve");
  return [[e.center, e.major], "distance"];
}

/** A polygon's support circle: the first circle it made (upstream PolygonResult.support_circle). */
function supportCircle(m: SketchModel, curves: readonly string[]): string {
  const c = curves.find((id) => curveById(m, id).type === "circle");
  if (!c) throw new RangeError("the polygon's support circle is missing");
  return c;
}

type Ent = { point: string } | { curve: string };

function holdOf(m: SketchModel, ents: readonly Ent[]): { points: string[]; radii: string[]; lines: string[] } {
  const points: string[] = [], radii: string[] = [], lines: string[] = [];
  for (const e of ents) {
    if ("point" in e) points.push(e.point);
    else {
      const c = curveById(m, e.curve);
      points.push(...curvePoints(c));
      // A circle's, an arc's or an ellipse's radius (upstream hold_of holds every curve's radius; an arc moved onto a point
      // keeps its size, #10487).
      if (c.type === "circle" || c.type === "arc" || c.type === "ellipse") radii.push(c.id);
      // A line keeps its length and an ellipse its major axis on the try that keeps the mover's size (replay.ts keep).
      if (c.type === "line" || c.type === "ellipse") lines.push(c.id);
    }
  }
  return { points, radii, lines };
}

/**
 * What a dimension that names an ellipse's centre holds, so the ellipse keeps its size as upstream's solve keeps it
 * (TODOS "An ellipse whose centre is dimensioned to fixed geometry shrinks"). Upstream solves a new dimension with
 * nothing held, by least-change steps in its own variables (an ellipse's centre, major end and minor radius): nothing
 * asks the minor radius to change, so it stays, and an ellipse with its major axis line (its centre bisecting it) moves
 * whole, the axis's midpoint spreading the centre's move over its ends. Without a hold the least change may reshape it (a
 * centre dimensioned 10 mm along shrank the ellipse, or the dimension was refused). So an ellipse with a major axis line
 * moves whole (the mover try that keeps its major axis and radius, holdTries), and one without moves its centre alone, its
 * major end and minor radius held. Undefined when the dimension names no ellipse's centre; a try that does not solve falls
 * back to the ordinary solve.
 */
function ellipseCentreHold(m: SketchModel, k: DimensionKind): Hold | undefined {
  const refs = constraintRefs(k);
  const named = new Set(refs.points);
  // A dimension that also names the ellipse itself, a point of it or of its axis lines (the centre to its own major end),
  // or a point Coincident with one, measures its size: the centre and the major end share the change, and only the minor
  // radius is held, which nothing asks to change (holding the major end too met the value by sliding the centre the
  // whole way).
  const groups = coincidentGroups(m), root = (q: string) => groups.get(q) ?? q;
  const namedRoots = new Set([...named].map(root));
  const ownSize = (e: SketchEllipse) => {
    const axes = ellipseAxisLines(m, e);
    const own = [e.major, ...[axes.major, axes.minor].flatMap((l) => (l ? curvePoints(curveById(m, l)) : []))];
    return refs.curves.includes(e.id) || own.some((q) => root(q) !== root(e.center) && namedRoots.has(root(q)));
  };
  const ellipses = m.curves.filter((c): c is SketchEllipse => c.type === "ellipse" && c.link === undefined && named.has(c.center));
  if (!ellipses.length) return undefined;
  const sized = ellipses.filter(ownSize);
  const whole = ellipses.filter((e) => !sized.includes(e) && ellipseAxisLines(m, e).major !== undefined);
  const alone = ellipses.filter((e) => !sized.includes(e) && !whole.includes(e));
  return {
    points: alone.map((e) => e.major),
    radii: [...alone, ...sized].map((e) => e.id),
    ...(whole.length ? { mover: holdOf(m, whole.map((e) => ({ curve: e.id }))) } : {}),
  };
}

/** The merge a Coincident between points `a` and `b` makes once its solve holds (upstream c_coincident): both points on
 *  curves and a merge allowed, the older point survives. */
function coincidentMergePair(m: SketchModel, a: string, b: string): { survive: string; remove: string } | null {
  const onCurve = (q: string) => m.curves.some((c) => curvePoints(c).includes(q));
  if (!onCurve(a) || !onCurve(b)) return null;
  const ia = m.points.findIndex((q) => q.id === a), ib = m.points.findIndex((q) => q.id === b);
  const [survive, remove] = ia < ib ? [a, b] : [b, a];
  return canMergePoints(m, survive, remove) ? { survive, remove } : null;
}

/** Hold `stay` while `mover` moves (one pick order of upstream apply_in_order). */
function holdWhile(m: SketchModel, stay: readonly Ent[], mover: readonly Ent[]): Hold {
  const { points, radii } = holdOf(m, stay);
  return { points, radii, mover: holdOf(m, mover) };
}

function constrain(m: SketchModel, created: () => Created, kind: ConstraintKind, first: Ent[] | null, second: Ent | null): SketchEdit {
  const c = addConstraint(m, kind);
  return {
    created: created(),
    strict: true,
    constraint: c.id,
    ...(first && second ? { holdFirst: holdWhile(m, first, [second]), holdSecond: holdWhile(m, [second], first) } : {}),
  };
}

/** Upstream infer_at_start: tangent to an arc, or perpendicular to a line, that the new line starts from exactly so
 *  (parallel continuations are left alone; a perpendicular between two axis-aligned lines would be redundant). */
function inferAtStart(m: SketchModel, lineId: string, axis: boolean): ConstraintKind | null {
  const l = curveById(m, lineId);
  if (l.type !== "line") return null;
  const [pa, pb] = lineEnds(m, l);
  const len = dist(pa, pb);
  const u: Vec2 = [(pb[0] - pa[0]) / len, (pb[1] - pa[1]) / len];
  for (const o of m.curves) {
    if (o.id === lineId || !curvePoints(o).includes(l.start) || ((o.type === "circle" || o.type === "arc") && o.center === l.start)) continue;
    if (o.type === "arc") {
      const c = centerOf(m, o), rl = dist(pa, c);
      if (rl > 0 && Math.abs(((pa[0] - c[0]) * u[0] + (pa[1] - c[1]) * u[1]) / rl) < 1e-9) return { kind: "tangent", a: o.id, b: lineId };
    } else if (o.type === "line") {
      const [oa, ob] = lineEnds(m, o), ol = dist(oa, ob);
      const v: Vec2 = [(ob[0] - oa[0]) / ol, (ob[1] - oa[1]) / ol];
      const oAxis = Math.abs(v[0]) < 1e-9 || Math.abs(v[1]) < 1e-9;
      if (Math.abs(u[0] * v[0] + u[1] * v[1]) < 1e-9 && !(axis && oAxis)) return { kind: "perpendicular", a: o.id, b: lineId };
    }
  }
  return null;
}

/** Upstream `dimension`: one or two entities, the type inferred from them (and from `text_at` for two points or a
 *  slanted line), the value in mm (degrees for an angle; default: what the geometry measures now). `reading` picks
 *  which of the two angles between two lines it measures (upstream picks by the text's sector, not ported). */
function dimension(m: SketchModel, p: Record<string, unknown>, created: () => Created): SketchEdit {
  const ents = p["entities"];
  if (!Array.isArray(ents) || ents.length < 1 || ents.length > 2) throw new RangeError("entities must list one or two sketch entities");
  const ty = dimensionType(p);
  const textAt = p["text_at"] === undefined ? undefined : vec2(p["text_at"], "text_at");
  const ent = (v: unknown, i: number): Ent => {
    const r = str(v, `entities[${i}]`);
    if (m.curves.some((c) => c.id === r)) return { curve: r };
    // `x` / `y`: the sketch's axis line (upstream #2364), shared with the constraints on that axis.
    const axis = sketchAxisLine(m, r);
    if (axis !== null) return { curve: axis };
    const q = resolvePoint(m, r);
    if (q) return { point: q };
    // A line's midpoint (upstream #4872): the point a midpoint constraint already holds there, else one placed with it.
    if (r.startsWith("mid:")) {
      if (curveById(m, r.slice(4)).type !== "line") throw new RangeError("a midpoint reference needs a line");
      return { point: materialize(m, { midpoint: r.slice(4) }) };
    }
    throw new RangeError(`unknown sketch entity ${r}`);
  };
  const e0 = ent(ents[0], 0), e1 = ents.length > 1 ? ent(ents[1], 1) : null;
  const midpoints = ents.every((r) => typeof r === "string" && r.startsWith("mid:"));
  let k: DimensionKind;
  let alt: DimensionKind | null = null; // the other reading of an angle between two lines
  // A free line measured to an origin or sketch axis: kept parallel to it unless its direction is set (upstream).
  let keepParallel: { line: string; to: string } | null = null;
  const reading = p["reading"];
  if (reading !== undefined && reading !== "direct" && reading !== "supplement") throw new RangeError("reading must be direct or supplement");
  // To a circle's edge, or an arc's length (upstream #4064, #1803, #754); `far` takes a circle or arc to its far edge
  // (#26202).
  const far = farCircles(m, p, ents);
  const taken = { farTaken: false };
  const edge = edgeDimension(m, e0, e1, ty, { far, taken, ...(textAt ? { textAt } : {}) });
  if (edge) k = edge;
  else if (ty === "arc_length") throw new RangeError("arc_length needs an arc, alone or with one of its end points");
  else if (!e1 && "curve" in e0) {
    const c = curveById(m, e0.curve);
    if (c.type === "line" && ty === "angle") {
      const [a, b] = lineEnds(m, c);
      k = { kind: "line_angle", curve: c.id, value: Math.atan2(b[1] - a[1], b[0] - a[0]) };
    } else if (c.type === "line") {
      const [a, b] = lineEnds(m, c);
      const o = autoOrientation(ty, a, b, textAt);
      k = o === "horizontal" ? { kind: "distance_x", a: c.start, b: c.end, value: Math.abs(b[0] - a[0]) }
        : o === "vertical" ? { kind: "distance_y", a: c.start, b: c.end, value: Math.abs(b[1] - a[1]) }
        : { kind: "length", curve: c.id, value: dist(a, b) };
    } else {
      if (c.type === "spline") throw new RangeError(`${c.id} is a spline: dimension its points instead`);
      // An ellipse's dimension is its minor radius (upstream: a radius on an ellipse holds its minor radius).
      if (c.type === "ellipse" && ty === "diameter") throw new RangeError(`${c.id} is an ellipse: dimension its minor radius (a radius dimension) instead`);
      const r = radiusOf(m, c);
      const diameter = ty === "diameter" || (ty !== "radius" && c.type === "circle");
      k = diameter ? { kind: "diameter", curve: c.id, value: 2 * r } : { kind: "radius", curve: c.id, value: r };
    }
  } else if (e1 && "point" in e0 && "point" in e1) {
    const a = pointById(m, e0.point).pos, b = pointById(m, e1.point).pos;
    const o = midpoints ? midpointOrientation(ty, a, b, textAt) : autoOrientation(ty, a, b, textAt);
    k = o === "horizontal" ? { kind: "distance_x", a: e0.point, b: e1.point, value: Math.abs(b[0] - a[0]) }
      : o === "vertical" ? { kind: "distance_y", a: e0.point, b: e1.point, value: Math.abs(b[1] - a[1]) }
      : { kind: "distance", a: e0.point, b: e1.point, value: dist(a, b) };
  } else if (e1 && (("point" in e0 && "curve" in e1) || ("curve" in e0 && "point" in e1))) {
    const q = "point" in e0 ? e0.point : (e1 as { point: string }).point;
    const l = curveById(m, "curve" in e0 ? e0.curve : (e1 as { curve: string }).curve);
    if (l.type !== "line") refusePair(m, e0, e1);
    const [a, b] = lineEnds(m, l), pq = pointById(m, q).pos;
    const len = dist(a, b);
    k = { kind: "point_line_distance", point: q, curve: l.id, value: Math.abs(((b[0] - a[0]) * (pq[1] - a[1]) - (b[1] - a[1]) * (pq[0] - a[0])) / len) };
  } else if (e1 && "curve" in e0 && "curve" in e1) {
    const ca = curveById(m, e0.curve), cb = curveById(m, e1.curve);
    if (ca.type !== "line" || cb.type !== "line") refusePair(m, e0, e1);
    const [a0, a1] = lineEnds(m, ca), [b0, b1] = lineEnds(m, cb);
    const da = sub(a1, a0), db = sub(b1, b0);
    const cross = da[0] * db[1] - da[1] * db[0], dot = da[0] * db[0] + da[1] * db[1];
    if (Math.abs(cross) < 1e-9 * Math.hypot(...da) * Math.hypot(...db) && ty !== "angle") {
      // Parallel lines: the distance between them, from the first line's start to the second (as upstream), unless the
      // first is an origin or sketch axis and the second is not linked: the axis is the reference in either pick order,
      // and the free line is kept parallel to it (upstream b41c817b1, #10669).
      const axisFirst = isAxisLine(m, ca) && cb.link === undefined;
      // `line`'s start is measured to `reference`.
      const [line, reference, q, r0, r1] = axisFirst ? [cb, ca, b0, a0, a1] : [ca, cb, a0, b0, b1];
      const dr = sub(r1, r0);
      k = { kind: "point_line_distance", point: line.start, curve: reference.id, value: Math.abs((dr[0] * (q[1] - r0[1]) - dr[1] * (q[0] - r0[0])) / Math.hypot(...dr)) };
      if (isAxisLine(m, reference) && line.link === undefined) keepParallel = { line: line.id, to: reference.id };
    } else {
      // Two lines make two angles, θ and 180° − θ. Two lines from one shared end measure the angle between them, from
      // that end towards their other ends (upstream #2724); other lines the acute one. The value or `reading` may ask
      // for the other.
      const shared = angleFromSharedEnd(ca.id, cb.id, [a0, a1], [b0, b1]);
      let ang = Math.atan2(cross, dot);
      let [ka, kb] = [ca.id, cb.id];
      if (ang < 0) (ang = -ang), ([ka, kb] = [kb, ka]);
      const direct: DimensionKind = shared?.between ?? { kind: "angle", a: ka, b: kb, value: ang };
      const supplement: DimensionKind = shared?.supplement ?? { kind: "angle", a: kb, b: ka, value: Math.PI - ang, flip: true };
      [k, alt] = reading === "direct" ? [direct, null] : reading === "supplement" ? [supplement, null] : shared || ang <= Math.PI / 2 ? [direct, supplement] : [supplement, direct];
    }
  } else {
    throw new RangeError("cannot dimension that combination of entities");
  }
  if (far.size && !taken.farTaken) throw new RangeError("`far` takes a circle or arc measured from a point, a line or another circle or arc");
  if (reading !== undefined && k.kind !== "angle") throw new RangeError("reading applies to an angle between two lines");
  const angle = k.kind === "angle" || k.kind === "line_angle";
  let value = k.value;
  let negative = false;
  const start = p["start"] as DimensionStart | undefined;
  if (p["value"] !== undefined) {
    const v = p["value"];
    if (typeof v !== "number" || !Number.isFinite(v)) throw new RangeError("value must be a number (mm, or degrees for an angle) or an expression that comes to one");
    value = angle ? (v * Math.PI) / 180 : v;
    if (alt && Math.abs(value - alt.value) < Math.abs(value - k.value)) k = alt;
    // A negative distance flips its free side to the other side of its reference (upstream #17503), after the first
    // dimension's scaling below: the drawing scales by the magnitude, then the side flips. An amend's trial run may say
    // where it starts from (dimensionAmend.ts onKeptSide).
    if (!angle && p["driven"] !== true) {
      if (value < 0 && !flipsWhenNegative(k)) throw new RangeError("a negative value flips a distance to the other side; a length, radius, diameter or arc length is never negative");
      negative = start === undefined ? value < 0 : startFlags(start).flip;
      value = Math.abs(value);
    }
  }
  if (p["driven"] === true) {
    const c = addConstraint(m, k, true, textAt);
    return { created: created(), strict: false, constraint: c.id };
  }
  let scaled: number | undefined;
  let scaledAbout: "middle" | undefined;
  // The first length dimension of a sketch with nothing sized yet scales it (upstream #1365), about the origin when the
  // drawing is tied to it or scale_about_origin asks, else about its own middle (#11043); a lone circle's radius or
  // diameter scales nothing (#11438). A dimension measured from the origin ties the drawing to it: scaled about its
  // middle, the drawing would not hold the value, and the solve would distort it.
  if (p["scale_sketch"] === true && !angle && k.value > 1e-12 && !sizesLoneCircle(m, k)) {
    const factor = value / k.value;
    const aboutOrigin = p["scale_about_origin"] === true || constraintRefs(k).points.includes(ORIGIN);
    const big = Math.abs(factor - 1) > 1e-9 ? scaledForFirstDimension(m, factor, aboutOrigin) : null;
    if (big) {
      m.points = big.points;
      m.curves = big.curves;
      m.constraints = big.constraints;
      scaled = factor;
      // The rule's pick, recorded as the rule so a replay decides it again: a point recorded here would go stale when an
      // earlier amend moves the drawing (onto or off the origin, or to a middle at the origin).
      if (!aboutOrigin) scaledAbout = "middle";
    }
  }
  putMiddles(m, created().points, m.constraints);
  let flip = false;
  const { placed } = startFlags(start);
  if (negative || placed) flip = placeFreeSide(m, k, value, negative ? -1 : 1, placed ? m.constraints : []) && negative;
  if (negative) {
    // Neither side can move: with if_redundant: "driven" the dimension stays where it is, and the redundancy check makes
    // it a reference when the sketch already holds that distance; otherwise it is refused.
    if (!flip && p["if_redundant"] !== "driven") throw new RangeError("a negative distance flips its free side, and neither side can move (both are fixed)");
  }
  const c = addConstraint(m, { ...k, value } as DimensionKind, false, textAt);
  // The distance holds one end of the line; it stays parallel to the axis so the whole line keeps that distance, unless
  // something already sets its direction.
  if (keepParallel && !directionFixed(m, keepParallel.line)) addConstraint(m, { kind: "parallel", a: keepParallel.line, b: keepParallel.to });
  const ellipses = ellipseCentreHold(m, k);
  return {
    created: created(),
    strict: true,
    constraint: c.id,
    ...(ellipses ? { holdFirst: ellipses } : {}),
    ...(p["if_redundant"] === "driven" ? { drivenIfRedundant: true } : {}),
    ...(scaled !== undefined ? { scaled } : {}),
    ...(scaledAbout ? { scaledAbout } : {}),
    ...(flip ? { flip: true as const } : {}),
    ...(placed ? { placed: true as const } : {}),
  };
}

/** Where a distance's free side starts the solve that gives it its size: where it is, across from there at the size (a
 *  flip), at the size on the side it is on, or across with a line it is the middle of (SketchDecision.placed). */
export const DIMENSION_STARTS = ["drawn", "across", "placed", "placed across"] as const;
export type DimensionStart = (typeof DIMENSION_STARTS)[number];

/** A start as a decision records it. */
export function startFlags(start: DimensionStart | undefined): { readonly flip: boolean; readonly placed: boolean } {
  return { flip: start === "across" || start === "placed across", placed: start === "placed" || start === "placed across" };
}

/** Where a decided distance starts from. */
export function startOf(d: { readonly flip?: boolean | undefined; readonly placed?: boolean | undefined } | undefined): DimensionStart {
  return d?.flip ? (d.placed ? "placed across" : "across") : d?.placed ? "placed" : "drawn";
}

/** What `far` must be, in upstream's words (schema/sketch_dimension.rs FAR_FORM). */
export const FAR_FORM = "`far` must list the ids of circles or arcs among `entities`";

/** Upstream dimension_result's `far` (#26202): ids from `entities` of circles or arcs to measure to their far edge, the
 *  side that faces away from the other entity; each must be one of the entities and a circle or arc. */
function farCircles(m: SketchModel, p: Record<string, unknown>, ents: readonly unknown[]): Set<string> {
  const f = p["far"];
  if (f === undefined || f === null) return new Set();
  if (!Array.isArray(f) || !f.every((x) => typeof x === "string" || isModelOperand(x))) throw new RangeError(FAR_FORM);
  // A model edge none of the entities names (one they name is by now the curve it projects to, projectedGeometry.ts farAsEntities).
  if (f.some(isModelOperand)) throw new RangeError("`far` names an object, which is not one of the `entities`");
  const stray = f.find((id) => !ents.includes(id));
  if (stray !== undefined) throw new RangeError(`\`far\` names \`${stray}\`, which is not one of the \`entities\``);
  const notRound = f.find((id) => !m.curves.some((c) => c.id === id && (c.type === "circle" || c.type === "arc")));
  if (notRound !== undefined) throw new RangeError(`\`far\` names \`${notRound}\`, which is not a circle or arc`);
  return new Set(f as string[]);
}

/** Refuses two entities no dimension rule took (an ellipse or a spline with a line, circle, arc or point) in upstream's
 *  words, the last arm of sketch.rs dimension_result, naming the pair in pick order. */
function refusePair(m: SketchModel, e0: Ent, e1: Ent): never {
  const kinds = [e0, e1].map((e) => ("point" in e ? "point" : curveById(m, e.curve).type));
  const pair = kinds.map((k) => (/^[aeiou]/.test(k) ? `an ${k}` : `a ${k}`)).join(" and ");
  throw new RangeError(`cannot dimension that combination of entities: ${pair}`);
}

/** Upstream's dimension types NuoCAD has not ported: refused by name rather than measured as auto. */
const UNPORTED_DIMENSION_TYPES = ["sweep", "overall_length", "major", "minor"];
const DIMENSION_TYPES = ["auto", "distance", "horizontal", "vertical", "distance_x", "distance_y", "offset", "aligned", "length", "radius", "diameter", "angle", "arc_length"];
const DIMENSION_ORIENTATIONS = ["horizontal", "vertical", "aligned"];

/** The `type` or `orientation` of a live sketch.dimension call or amend that is no word dimensionType knows (letter case
 *  ignored), or null. NuoCAD's (owner, 2026-12-23): upstream measures an unknown type as auto and ignores an unknown
 *  orientation, so `type: "raduis"` on a circle sets its diameter and says nothing. */
export function unknownDimensionWord(p: Readonly<Record<string, unknown>>): { readonly key: "type" | "orientation"; readonly words: readonly string[] } | null {
  const known = (v: unknown, words: readonly string[]) => typeof v !== "string" || words.includes(v.toLowerCase());
  if (!known(p["type"], [...DIMENSION_TYPES, "arclength", ...UNPORTED_DIMENSION_TYPES])) return { key: "type", words: DIMENSION_TYPES };
  if (!known(p["orientation"], DIMENSION_ORIENTATIONS)) return { key: "orientation", words: DIMENSION_ORIENTATIONS };
  return null;
}

/** A live sketch.dimension call's or amend's params with `type` and `orientation` in lower case, as the log records them:
 *  what reads a recorded step (an expression's kind, the catalogue's schema) finds one spelling. */
export function lowerDimensionWords<P>(command: string, params: P): P {
  if (command !== "sketch.dimension" || params === null || typeof params !== "object" || Array.isArray(params)) return params;
  const words = Object.entries(params).filter(([k, v]) => (k === "type" || k === "orientation") && typeof v === "string");
  // Upstream's other spelling of arc_length is recorded as the one the schema has.
  const word = (v: string) => (v === "arclength" ? "arc_length" : v);
  return words.length ? { ...params, ...Object.fromEntries(words.map(([k, v]) => [k, word((v as string).toLowerCase())])) } : params;
}

/** Upstream dimension_result's type (sketch.rs:3686-3692), both inputs in lower case (lowerDimensionWords): `orientation` horizontal
 *  or vertical turns type auto or distance into that axis's distance, distance_x and distance_y are horizontal and
 *  vertical, offset is a distance; another orientation is ignored and another type passes on, as upstream's (a live call
 *  with such a word is refused before: unknownDimensionWord). */
function dimensionType(p: Record<string, unknown>): string {
  const ty = dimensionReading(p);
  if (UNPORTED_DIMENSION_TYPES.includes(ty)) throw new RangeError(`dimension type ${ty} is not ported`);
  return ty;
}

/** What a sketch.dimension's `type` and `orientation` together ask it to measure (dimensionType, which refuses the types
 *  not ported): an amend that leaves this as it was measures the same thing. */
export function dimensionReading(p: Readonly<Record<string, unknown>>): string {
  const ty = p["type"] === undefined ? "auto" : str(p["type"], "type");
  const o = p["orientation"] === undefined ? undefined : str(p["orientation"], "orientation");
  if ((ty === "distance" || ty === "auto") && (o === "horizontal" || o === "vertical")) return o;
  // `aligned`, as orientation or as type, is the distance between them wherever the text is (c7ffca3d2a, #26398).
  if ((ty === "distance" || ty === "auto") && o === "aligned") return "distance";
  return ty === "distance_x" ? "horizontal" : ty === "distance_y" ? "vertical" : ty === "offset" || ty === "aligned" ? "distance" : ty;
}

/** Whether `c` is the linked line of an origin axis ({axis}) or a sketch axis (`x` / `y`). */
function isAxisLine(m: SketchModel, c: SketchCurve): boolean {
  if (c.type !== "line" || c.link === undefined) return false;
  const l = linksOf(m).find((x) => x.id === c.link);
  if (!l) return false;
  const s = l.source as { axis?: unknown } | null;
  return sketchAxisOf(l) !== null || (s !== null && typeof s === "object" && typeof s.axis === "string");
}

/**
 * Upstream direction_fixed: whether the sketch's driving constraints already fix line `l`'s direction: a Horizontal,
 * Vertical or angle on it (or Horizontal/Vertical on its two ends), or a Parallel, Collinear, Perpendicular or Angle to a
 * line whose direction is fixed or which is linked. A relation to free lines only makes them turn together, so it does
 * not count.
 */
function directionFixed(m: SketchModel, l: string): boolean {
  const absolute = (x: string) => {
    const c = m.curves.find((k) => k.id === x);
    const ends = c?.type === "line" ? [c.start, c.end] : null;
    return m.constraints.some((k) => {
      if (k.driven) return false;
      const kk = k.kind;
      if (kk.kind === "horizontal_points" || kk.kind === "vertical_points") return ends !== null && ((kk.a === ends[0] && kk.b === ends[1]) || (kk.a === ends[1] && kk.b === ends[0]));
      return (kk.kind === "horizontal" || kk.kind === "vertical" || kk.kind === "line_angle") && kk.curve === x;
    });
  };
  const linked = (x: string) => m.curves.some((c) => c.id === x && c.link !== undefined);
  const seen = new Set([l]);
  const next = [l];
  while (next.length) {
    const x = next.pop()!;
    if (absolute(x) || (x !== l && linked(x))) return true;
    for (const k of m.constraints) {
      if (k.driven) continue;
      const kk = k.kind;
      if (kk.kind !== "parallel" && kk.kind !== "collinear" && kk.kind !== "perpendicular" && kk.kind !== "angle") continue;
      const o = kk.a === x ? kk.b : kk.b === x ? kk.a : null;
      if (o !== null && !seen.has(o)) (seen.add(o), next.push(o));
    }
  }
  return false;
}

/** Upstream angle_from_shared_end: the angle between two lines that run from one shared end, from that end towards their
 *  other ends, and its supplement; null when they share no end or are collinear. */
function angleFromSharedEnd(a: string, b: string, [a0, a1]: [Vec2, Vec2], [b0, b1]: [Vec2, Vec2]): { between: DimensionKind; supplement: DimensionKind } | null {
  const tol = 1e-9 * Math.max(dist(a0, a1), dist(b0, b1), 1);
  // The sign that turns each line's direction into its ray away from the shared end.
  const signs = ([[a0, b0, 1, 1], [a0, b1, 1, -1], [a1, b0, -1, 1], [a1, b1, -1, -1]] as const).find(([p, q]) => dist(p, q) <= tol);
  if (!signs) return null;
  const [, , sa, sb] = signs;
  const ra = [(a1[0] - a0[0]) * sa, (a1[1] - a0[1]) * sa] as const, rb = [(b1[0] - b0[0]) * sb, (b1[1] - b0[1]) * sb] as const;
  let ang = Math.atan2(ra[0] * rb[1] - ra[1] * rb[0], ra[0] * rb[0] + ra[1] * rb[1]);
  let [first, second] = [[a, sa], [b, sb]] as [[string, number], [string, number]];
  if (ang < 0) (ang = -ang), ([first, second] = [second, first]);
  if (!(ang > 1e-9 && ang < Math.PI - 1e-9)) return null;
  // The constraint turns the first line's direction onto the second's, negated when the two rays run against their
  // lines' directions differently.
  const flip = first[1] * second[1] < 0;
  return {
    between: { kind: "angle", a: first[0], b: second[0], value: ang, ...(flip ? { flip } : {}) },
    supplement: { kind: "angle", a: second[0], b: first[0], value: Math.PI - ang, ...(!flip ? { flip: true } : {}) },
  };
}

/** Upstream auto_orientation: with `auto`, text placed past the two points' perpendiculars measures the horizontal
 *  distance above or below them and the vertical one beside them; otherwise (or when they line up with an axis) the
 *  distance between them. */
export function autoOrientation(ty: string, a: Vec2, b: Vec2, textAt: Vec2 | undefined): string {
  if (ty !== "auto" || !textAt) return ty === "horizontal" || ty === "vertical" ? ty : "distance";
  const d = sub(b, a), len = Math.hypot(d[0], d[1]);
  const along = ((textAt[0] - a[0]) * d[0] + (textAt[1] - a[1]) * d[1]) / len;
  const between = (v: number, p: number, q: number) => Math.min(p, q) <= v && v <= Math.max(p, q);
  if (Math.abs(d[0]) <= 1e-9 * len || Math.abs(d[1]) <= 1e-9 * len || !Number.isFinite(along) || (along >= 0 && along <= len)) return "distance";
  if (between(textAt[0], a[0], b[0])) return "horizontal";
  if (between(textAt[1], a[1], b[1])) return "vertical";
  return "distance";
}

/** Upstream midpoint_orientation (#4872): two line midpoints with `auto` pick an axis as soon as the text leaves their
 *  bounding box, horizontal above or below it and vertical beside it, so a shallow diagonal needs no long pointer move;
 *  otherwise as autoOrientation. */
export function midpointOrientation(ty: string, a: Vec2, b: Vec2, textAt: Vec2 | undefined): string {
  const d = sub(b, a), len = Math.hypot(d[0], d[1]);
  if (ty === "auto" && textAt && Math.abs(d[0]) > 1e-9 * len && Math.abs(d[1]) > 1e-9 * len) {
    const between = (v: number, p: number, q: number) => Math.min(p, q) <= v && v <= Math.max(p, q);
    if (between(textAt[0], a[0], b[0]) && !between(textAt[1], a[1], b[1])) return "horizontal";
    if (between(textAt[1], a[1], b[1]) && !between(textAt[0], a[0], b[0])) return "vertical";
  }
  return autoOrientation(ty, a, b, textAt);
}

/** The curves a delete of `ids` takes away: those named and those on a named point. */
function deletedCurves(m: SketchModel, ids: readonly string[]): Set<string> {
  const named = new Set(ids);
  return new Set(m.curves.filter((c) => named.has(c.id) || curvePoints(c).some((q) => named.has(q))).map((c) => c.id));
}

/** Upstream sketch_delete: curves (their own points go when no other curve uses them), points (the curves on them
 *  go too) and constraints; constraints that name anything removed go with it. The origin stays. */
export function deleteEntities(m: SketchModel, ids: readonly string[]): void {
  const curves = new Set<string>(), points = new Set<string>(), cons = new Set<string>();
  for (const id of ids) {
    if (m.curves.some((c) => c.id === id)) curves.add(id);
    else if (id === ORIGIN) throw new RangeError("the sketch origin cannot be deleted");
    else if (m.points.some((q) => q.id === id)) points.add(id);
    else if (m.constraints.some((c) => c.id === id)) cons.add(id);
    else throw new RangeError(`unknown sketch entity ${id}`);
  }
  for (const q of points) {
    const s = splineOfHandle(m, q);
    if (s && !curves.has(s.id) && !s.points.some((p) => points.has(p))) throw new RangeError(`\`${q}\` is a tangent handle of \`${s.id}\`: take its handles away with sketch.spline.handles {curve: "${s.id}", remove: true}, or set the one there`);
  }
  for (const c of m.curves) if (curvePoints(c).some((q) => points.has(q))) curves.add(c.id);
  // The lines that show a spline's tangents go with it.
  for (const c of m.curves) if (c.type === "spline" && curves.has(c.id)) for (const g of guidesOf(m, c)) curves.add(g);
  const owned = m.curves.filter((c) => curves.has(c.id)).flatMap(curvePoints);
  m.curves = m.curves.filter((c) => !curves.has(c.id));
  const used = new Set(m.curves.flatMap(curvePoints));
  for (const q of owned) if (q !== ORIGIN && !used.has(q)) points.add(q);
  m.points = m.points.filter((q) => !points.has(q.id));
  m.constraints = m.constraints.filter((c) => {
    if (cons.has(c.id)) return false;
    const r = constraintRefs(c.kind);
    return !r.points.some((q) => points.has(q)) && !r.curves.some((x) => curves.has(x));
  });
}

type AlignTarget = { point: string } | { midpoint: string };

/** One of sketch.constraint.horizontal_vertical's points: a point reference, or `{midpoint: <line>}` (upstream #2087). */
function alignTarget(m: SketchModel, v: unknown, what: string): AlignTarget {
  if (v !== null && typeof v === "object" && !Array.isArray(v)) {
    const keys = Object.keys(v);
    const line = (v as { midpoint?: unknown }).midpoint;
    if (keys.length !== 1 || typeof line !== "string") throw new RangeError(`${what} must be a point id or {midpoint: <line id>}`);
    if (curveById(m, line).type !== "line") throw new RangeError("a midpoint reference needs a line");
    return { midpoint: line };
  }
  return { point: pointRef(m, v, what) };
}

/** The point a target names: a line's midpoint is the point a driving midpoint constraint already holds there (one a
 *  drawing made included; coincident coordinates are not enough), else a new point with a midpoint constraint. */
function materialize(m: SketchModel, t: AlignTarget): string {
  if ("point" in t) return t.point;
  const held = heldMidpoint(m, t.midpoint);
  if (held) return held;
  const q = addPoint(m, middleOf(m, curveById(m, t.midpoint)));
  addConstraint(m, { kind: "midpoint", point: q.id, curve: t.midpoint });
  return q.id;
}

function middleOf(m: SketchModel, line: SketchCurve): Vec2 {
  const [a, b] = lineEnds(m, line);
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
}

/** The points among `made` that `constraints` hold at a line's middle, each with that line. */
export function madeMiddles(made: readonly string[], constraints: readonly SketchConstraint[]): { point: string; line: string }[] {
  return constraints.flatMap(({ kind }) => (kind.kind === "midpoint" && made.includes(kind.point) ? [{ point: kind.point, line: kind.curve }] : []));
}

/** Puts those points in the middle of their lines, before a dimension's free side is flipped: the edit and its replay start
 *  from the same place to the last digit, which may decide where the solver goes. */
function putMiddles(m: SketchModel, made: readonly string[], constraints: readonly SketchConstraint[]): void {
  for (const { point, line } of madeMiddles(made, constraints)) {
    const c = m.curves.find((x) => x.id === line);
    if (c?.type === "line") pointById(m, point).pos = middleOf(m, c);
  }
}

/** The point a driving midpoint constraint holds at the middle of `line` (one a drawing made included). */
function heldMidpoint(m: SketchModel, line: string): string | null {
  const held = m.constraints.find((c) => c.kind.kind === "midpoint" && c.kind.curve === line && !c.driven);
  return held ? (held.kind as { point: string }).point : null;
}

/** Upstream sketch_create.rs spline: a spline through (or, `control`, over) the `points`, cubic; `periodic` closes a fit
 *  spline smoothly through its first point again (a last point on the first is that point). */
function drawSpline(m: SketchModel, p: Record<string, unknown>, control: boolean): string {
  const list = p["points"];
  if (!Array.isArray(list) || list.length < 2 || list.length > MAX_SPLINE_POINTS) throw new RangeError(`a spline needs 2 to ${MAX_SPLINE_POINTS} points`);
  const periodic = p["periodic"] === true;
  if (periodic && control) throw new RangeError("periodic mode requires a cubic fit spline");
  const args = list.slice(0, -1).map((v, i) => pointArg(m, v, `points/${i}`));
  // A periodic spline's last point on its first is that point: what its argument made ("mid:", "on:") is taken back.
  const made = { points: m.points.length, constraints: m.constraints.length, counters: { ...m.counters } };
  const last = pointArg(m, list.at(-1), `points/${list.length - 1}`), first = args[0]!;
  if (periodic && ((first.ref !== undefined && first.ref === last.ref) || dist(first.pos, last.pos) < CONNECT_TOL)) {
    m.points.length = made.points;
    m.constraints.length = made.constraints;
    for (const k of Object.keys(m.counters)) if (!(k in made.counters)) delete m.counters[k];
    Object.assign(m.counters, made.counters);
  } else args.push(last);
  return addSpline(m, args, control, control && typeof p["degree"] === "number" ? p["degree"] : SPLINE_DEGREE, periodic).id;
}

/** Upstream sketch_create.rs ellipse: centre, the end of the major axis, and the minor radius or a point it passes
 *  through on the minor side; with `axes` (the default) its major and minor axes as construction lines through the
 *  centre, held by two midpoints, a perpendicular and the minor axis's end on the ellipse, so it keeps its 5 degrees of
 *  freedom. The ellipse's id comes first. */
function drawEllipse(m: SketchModel, p: Record<string, unknown>): string[] {
  const c = vec2(p["center"], "center"), mj = vec2(p["major"], "major");
  const a = dist(c, mj);
  if (!(a > 1e-9)) throw new RangeError("the major axis end must differ from the centre");
  let r: number;
  if (typeof p["minor_radius"] === "number") r = p["minor_radius"];
  else if (p["minor"] !== undefined) r = ellipseMinorFromPoint(c, mj, vec2(p["minor"], "minor"));
  else throw new RangeError("needs `minor` [x,y] or `minor_radius`");
  if (!(r > 1e-9 && r <= MODEL_RANGE_MM)) throw new RangeError("the minor radius must be positive");
  const e = addEllipse(m, { pos: c }, { pos: mj }, r);
  if (p["axes"] === false) return [e.id];
  const u: Vec2 = [(mj[0] - c[0]) / a, (mj[1] - c[1]) / a], n: Vec2 = [-u[1] * r, u[0] * r];
  const m2 = addPoint(m, [2 * c[0] - mj[0], 2 * c[1] - mj[1]]), n1 = addPoint(m, [c[0] + n[0], c[1] + n[1]]), n2 = addPoint(m, [c[0] - n[0], c[1] - n[1]]);
  const major = addLine(m, m2.id, e.major, true), minor = addLine(m, n2.id, n1.id, true);
  addConstraint(m, { kind: "midpoint", point: e.center, curve: major.id });
  addConstraint(m, { kind: "midpoint", point: e.center, curve: minor.id });
  addConstraint(m, { kind: "perpendicular", a: minor.id, b: major.id });
  addConstraint(m, { kind: "point_on_curve", point: n1.id, curve: e.id });
  return [e.id, major.id, minor.id];
}

/** A point argument (upstream parg plus snap_points' string forms). */
function pointArg(m: SketchModel, v: unknown, what = "point"): PointArg {
  if (Array.isArray(v)) return { pos: vec2(v, what) };
  if (typeof v !== "string") throw new RangeError(`${what} must be [x, y], a point id like "l1.end", "mid:<line>", "on:<curve>:x,y" or "x:<a>+<b>:x,y"`);
  const crossing = parseCrossing(v, what);
  if (crossing) {
    const id = placeCrossing(m, crossing, what);
    return { pos: pointById(m, id).pos, ref: id };
  }
  if (v.startsWith("mid:")) {
    const l = curveById(m, v.slice(4));
    if (l.type !== "line") throw new RangeError(`${l.id} is not a line`);
    const q = addPoint(m, middleOf(m, l));
    addConstraint(m, { kind: "midpoint", point: q.id, curve: l.id });
    return { pos: q.pos, ref: q.id };
  }
  if (v.startsWith("on:")) {
    const rest = v.slice(3), colon = rest.lastIndexOf(":");
    const c = curveById(m, rest.slice(0, colon));
    const xy = rest.slice(colon + 1).split(",").map(Number);
    if (colon < 0 || xy.length !== 2 || !xy.every(Number.isFinite)) throw new RangeError(`${what} must be "on:<curve>:x,y"`);
    const at = projectOnCurve(m, c, [xy[0]!, xy[1]!]);
    if (!at.every(Number.isFinite)) throw new RangeError(`${what}: x,y does not project onto ${c.id}`);
    const q = addPoint(m, at);
    addConstraint(m, { kind: "point_on_curve", point: q.id, curve: c.id });
    return { pos: q.pos, ref: q.id };
  }
  const id = resolvePoint(m, v);
  if (!id) throw new RangeError(`unknown sketch point ${v}`);
  return { pos: pointById(m, id).pos, ref: id };
}

function pointRef(m: SketchModel, v: unknown, what: string): string {
  const r = str(v, what);
  const id = resolvePoint(m, r);
  if (!id) throw new RangeError(`unknown sketch point ${r}`);
  return id;
}

function curveRef(m: SketchModel, v: unknown, what: string): string {
  const r = str(v, what);
  return curveById(m, r).id;
}

/** Upstream line_or_axis_ref: a curve id, or `x` / `y` for the sketch's own axes (a curve with that id wins). An axis
 *  becomes the sketch's linked construction line on it (link.ts sketchAxisLine), added on first use and reported in
 *  `created`. */
function curveOrAxisRef(m: SketchModel, v: unknown, what: string): string {
  const r = str(v, what);
  if (m.curves.some((c) => c.id === r)) return r;
  const axis = sketchAxisLine(m, r);
  if (axis !== null) return axis;
  throw new RangeError(`unknown sketch curve ${r} (x and y name the sketch's own axes)`);
}

function radiusArg(p: Record<string, unknown>): number {
  const r = typeof p["radius"] === "number" ? p["radius"] : typeof p["diameter"] === "number" ? p["diameter"] / 2 : NaN;
  if (p["radius"] === undefined && p["diameter"] === undefined) throw new RangeError("needs radius or diameter");
  if (!(r > 1e-9) || !Number.isFinite(r)) throw new RangeError("radius must be positive");
  return r;
}

function vec2(v: unknown, what: string): Vec2 {
  if (Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === "number" && Number.isFinite(x))) return [v[0], v[1]];
  throw new RangeError(`${what} must be [x, y]`);
}

function str(v: unknown, what: string): string {
  if (typeof v !== "string" || !v) throw new RangeError(`${what} must be an id`);
  return v;
}

/** A 3D point a 3D drawing command takes (upstream point3): `[x, y, z]` in world mm, within the modelling range. */
function vec3(v: unknown, what: string): Vec3 {
  if (!inRange3(v)) throw new RangeError(`\`${what}\` must be a point [x, y, z]`);
  return [v[0], v[1], v[2]];
}

/** A list of 3D points (`points`), `min` to MAX_FIT_POINTS of them. */
function vec3List(v: unknown, min: number): Vec3[] {
  if (!Array.isArray(v)) throw new RangeError("`points` must list [x,y,z] points");
  if (v.length < min || v.length > MAX_FIT_POINTS) throw new RangeError(`\`points\` needs ${min} to ${MAX_FIT_POINTS} points`);
  return v.map((q) => {
    if (!inRange3(q)) throw new RangeError("a point must be [x, y, z]");
    return [q[0], q[1], q[2]] as Vec3;
  });
}


/** A world motion taken into the coordinates of a component placed at `owner` (upstream inverse_owner_frame). */
function inComponent(owner: Frame, f: Motion): Motion {
  const point = (q: Vec3) => frameLocal(owner, f.point(framePoint(owner, q)));
  const o = point([0, 0, 0]);
  return { point, dir: (v) => sub3(point(v), o) };
}

/** The sketch plane (`plane`, world) in the coordinates of a component placed at `owner`. */
function componentPlane(owner: Frame, plane: Frame): Frame {
  const dir = (v: Vec3) => sub3(frameLocal(owner, [plane.origin[0] + v[0], plane.origin[1] + v[1], plane.origin[2] + v[2]]), frameLocal(owner, plane.origin));
  return { origin: frameLocal(owner, plane.origin), xDir: dir(plane.xDir), yDir: dir(plane.yDir), normal: dir(plane.normal) };
}

const sub3 = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

/** The planar form of sketch.move's motion: turn by `angle` (degrees) about `center` (default the sketch origin), then
 *  move by `translate`; `still` when it moves nothing. */
function planarMotion(m: SketchModel, p: Record<string, unknown>): { f: (q: Vec2) => Vec2; angle: number; still: boolean } {
  const t: Vec2 = p["translate"] === undefined ? [0, 0] : vec2(p["translate"], "translate");
  const deg = p["angle"] === undefined ? 0 : p["angle"];
  if (typeof deg !== "number" || !Number.isFinite(deg)) throw new RangeError("angle must be a number of degrees");
  const c: Vec2 = p["center"] === undefined ? [0, 0] : typeof p["center"] === "string" ? pointById(m, pointRef(m, p["center"], "center")).pos : vec2(p["center"], "center");
  const angle = (deg * Math.PI) / 180;
  return { f: rigid([c[0], c[1]], angle, t), angle, still: Math.hypot(t[0], t[1]) < 1e-12 && Math.abs(angle) < 1e-12 };
}

/** The planar form of sketch.move (upstream move_copy_in_plane): turn by `angle` (degrees) about `center`, then move by
 *  `translate`; with `copy` the turned and moved copies are added and the entities stay. */
function planarMove(m: SketchModel, p: Record<string, unknown>): void {
  const ids = p["entities"];
  if (!Array.isArray(ids) || !ids.length) throw new RangeError("entities must list sketch curves or points");
  const names = ids.map((id, i) => str(id, `entities[${i}]`));
  const { f, angle, still: none } = planarMotion(m, p);
  if (none) throw new RangeError("give a move (translate) or a turn (angle)");
  if (p["copy"] === true) {
    const { curves, points } = entitiesOf(m, names);
    copyThrough(m, curves, points, f, false, () => false, 1);
    return;
  }
  // A member of a group brings the whole group and its axis (upstream with_groups).
  const whole = withGroups(m, names).ids, moving = entitiesOf(m, whole);
  refuseMovingCopies(m, moving.curves, moving.points);
  const was = new Map(m.points.map((q) => [q.id, q.pos] as const));
  const moved = moveInPlace(m, whole, f, angle, p["rotate_constraints"] !== false);
  const to = new Map(moved.map((q) => [q, pointById(m, q).pos] as const));
  // Copies go where their moved seeds take them before the solve, which then keeps them (upstream follow_pattern_seeds).
  followPatternSeeds(m);
  // A copy moved while its seed stays goes back to its seed's image: say so rather than record a move that moves nothing
  // (upstream's solve puts it back silently; a drag of a copy moves its seed instead). A copy moved with its seed, directly
  // or through the seed's own pattern, goes where the seed takes it, which is not where the move would put it when the
  // move does not commute with the pattern's turn.
  const seedOf = new Map(m.constraints.flatMap((c) => (c.kind.kind === "pattern_point" ? [[c.kind.q, c.kind.p] as const] : [])));
  const still = (id: string) => {
    const a = was.get(id), b = pointById(m, id).pos;
    return a !== undefined && a[0] === b[0] && a[1] === b[1];
  };
  const back = moved.find((q) => {
    const seed = seedOf.get(q);
    if (seed === undefined || !still(seed)) return false;
    const [x, y] = pointById(m, q).pos, [tx, ty] = to.get(q)!;
    return Math.hypot(x - tx, y - ty) > 1e-6;
  });
  if (back) throw new RangeError(`${back} is a pattern copy and follows its seed: move the seed, or drag the copy`);
}

/**
 * The 3D drawing commands (upstream sketch_3d.rs point3d, line3d, arc3d, spline3d, spline3d_control): world points,
 * kept in the sketch's component's coordinates (`owner`, the component's placement; absent at the root), each wire's
 * ends joined to the drawn ends they land on. Non-strict, as upstream's `edit(.., strict = false)`. A line through n
 * points is n − 1 two-point wires.
 */
function draw3d(command: "sketch.point3d" | "sketch.line3d" | "sketch.arc3d" | "sketch.spline3d" | "sketch.spline3d.control_point", p: Record<string, unknown>, m: SketchModel, created: () => Created, owner?: Frame): SketchEdit {
  if (!isThreeD(m)) throw new RangeError(NEEDS_3D);
  const local = (q: Vec3): Vec3 => (owner ? frameLocal(owner, q) : q);
  const mint = (prefix: string) => fresh(m, prefix);
  const ids: string[] = [];
  switch (command) {
    case "sketch.point3d":
      ids.push(addDrawnWire(m, mint, [local(vec3(p["point"], "point"))]).id);
      break;
    case "sketch.line3d": {
      const pts = vec3List(p["points"], 2).map(local);
      for (let i = 1; i < pts.length; i++) ids.push(addDrawnWire(m, mint, [pts[i - 1]!, pts[i]!]).id);
      break;
    }
    case "sketch.arc3d": {
      const start = vec3(p["start"], "start"), through = vec3(p["through"], "through"), end = vec3(p["end"], "end");
      ids.push(addDrawnArc(m, mint, local(start), local(through), local(end)).id);
      break;
    }
    case "sketch.spline3d":
      ids.push(addDrawnWire(m, mint, vec3List(p["points"], 2).map(local)).id);
      break;
    case "sketch.spline3d.control_point":
      ids.push(addDrawnControl(m, mint, vec3List(p["points"], MIN_CONTROL_POINTS).map(local)).id);
      break;
  }
  joinDrawnEnds(m, mint, ids);
  return { created: created(), strict: false };
}
