// CadOps: sketch.create, the sketch editing commands (sketchops.ts: drawing, constraints, dimensions, delete),
// sketch.finish and sketch.cancel, solid.extrude (with profile picks, and join/cut/intersect), solid.fillet, solid.chamfer, solid.combine,
// solid.emboss and inspect.measure, the display reads and live
// preview the UI runtime uses, plus the log-level verbs every mutation needs (amend, retract,
// resolve, undo, redo, get_state, get_operation) and the generic execute(id, params). Every mutation
// takes `intent`, `expected_revision` (required) and `operationId` (idempotency key).
//
// Method names are the upstream id with the part after the namespace camel-cased
// (`sketch.rectangle.two_point` → ops.sketch.rectangleTwoPoint). Results and errors are values.
//
// solid.combine and the extrude's operation and targets adapt solidcraft crates/engine/src/cmd/features.rs (combine,
// extrude_from) at 54dafd856a4ca349dfce7ece7446447405a3a761 (MIT OR Apache-2.0, taken under MIT; see NOTICE and
// ATTRIBUTION.md): behaviour, not the Rust. solid.emboss adapts solidcraft crates/engine/src/cmd/features_more.rs (emboss)
// at 0d753a903ace19a2d8c0ddee6f98d845df70b223 (same licence): its parameters, defaults and refusals.
//
// The extrude's extent keys (through_all, to, to_offset, distance2, through_all2, taper, taper2) adapt solidcraft
// crates/engine/src/cmd/features.rs (the solid.extrude params doc, extent_param) and crates/engine/src/schema/features.rs
// (ExtrudeParams) at 0d753a903ace19a2d8c0ddee6f98d845df70b223 (same licence): their checks and refusals' wording.

import { GONE, nearestId } from "./ids.js";
import { EXPORT_DXF_KEYS, exportDxf, exportDxfOptions, exportGateError, type ExportDxfParams } from "./dxfops.js";
import { insertGeometryError, type InsertGeometryParams } from "../sketch/insertGeometry.js";
import { insertDrawingParamsError, insertDrawingReply, insertDrawingWarnings, type InsertDrawingCommand } from "./svgops.js";
import type { DrawingBounds, DrawingBoundsParams } from "./commands/sketch.drawing_bounds.js";
import type { SketchSweepParams, SketchSwept } from "./commands/sketch.sweep.js";
import type { SketchPictureParams, SketchPictureResult } from "./commands/sketch.picture.js";
import type { SolverReport } from "./commands/sketch.solver_report.js";
import type { ParameterSweepParams, ParameterSweepResult, ParameterVariantsParams, ParameterVariantsResult } from "./commands/inspect.parameter_sweep.js";
import type { SilhouetteParams, SilhouetteResult } from "./commands/inspect.silhouette.js";
import type { CompareParams, CompareResult } from "./commands/inspect.compare.js";
import type { CompareDesignsParams, CompareDesignsResult } from "./commands/inspect.compare_designs.js";
import type { ComparePictureParams, ComparedPicture } from "./commands/inspect.compare_picture.js";
import type { SavedMesh, SaveMeshParams } from "./commands/file.save_mesh.js";
import type { ExportStepParams, ExportedStep } from "./commands/file.export_step.js";
import type { StlToStep, StlToStepParams } from "./commands/file.stl_to_step.js";
import { withStepHeader } from "./step.js";
import type { CenterOfMassParams, CenterOfMassResult } from "./commands/inspect.center_of_mass.js";
import type { BodyWeight, MeasuredBodies, MeasuredCount, MeasureParams } from "./commands/inspect.measure.js";
import type { DxfExport } from "../sketch/dxf.js";
import { serializeLog } from "../log/file.js";
import { conflictKey, DocumentLog, isRefPath, MAX_ID_CHARS, MAX_INTENT_CHARS, mintStepId, ROOT_COMPONENT, type Decided, type Entry, type EntityRef, type Folded, type FoldedRequirement, type FoldedStep, type LogEntry, type Owned, type ResolutionChoice } from "../log/document.js";
import { KernelFailure, MAX_TAPER_DEG, MIN_LENGTH_MM, OPEN_BODY, type Body, type Frame, type GeometryKernel, type Measures, type StepFrame, type StepUp, type Topology, type Vec2, type Vec3 } from "../kernel/types.js";
import { isMeshBody } from "../kernel/meshbody.js";
import { restartsOf } from "../kernel/restarts.js";
import { isAngle, isDimension, isThreeD, MODEL_RANGE_MM, resolvePoint, type SketchOptions, type CurveSplit, type SketchConstraint, type SketchCurve, type SketchLink, type SketchModel } from "../sketch/model.js";
import type { Dragged } from "../sketch/drag.js";
import { featureCurves, OUTLINE_BEFORE } from "../sketch/link.js";
import type { SketchPattern } from "../sketch/pattern.js";
import { findProfiles, hasProjectedRim, namingPicks, outerCurves, type Profile, type ProfilePick } from "../sketch/profiles.js";
import { drawnProfileRegions } from "../sketch/linkRegions.js";
import type { SketchSolver, SolveReport } from "../sketch/solver.js";
import { inspectSketch, solvedReport, type SketchInspected as InspectReport, type SketchSolved } from "../sketch/inspect.js";
import { MAX_POLYGON_LINES, MIN_POLYGON_LINES } from "../sketch/polygonConstraint.js";
import { flipsWhenNegative } from "../sketch/negativeDimension.js";
import { canHaveBodies, FEATURE_SELECTIONS, featureIds, featureParamsError, namesTargets, type FeatureFrame } from "./featureBodies.js";
import { bodiesOwner, FEATURE_KEYS } from "../log/stepOrder.js";
import { BODY_MAKERS, FEATURE_COMMANDS, featureNamesOf, IMPORT_COMMANDS, meshReadingOf, NESTED, noSheetProfile, OWNER_COMMANDS, pointPick, edgeDecision, extrudeMayName, foundApart, onPathOf, parameterValues, parseVec3Param, profileDecision, profileSketches, Replayer, selectProfiles, sessionOpener, splitsSeenOf, thickenSource, type Conflict, type ReplayState, type SketchState, type StepResult, type TrialStart, resolvedStep, surfaceToolMakers, targetsDamaged, namesBody, recordedTargets } from "./replay.js";
import { isPrimitive, movedPrimitive, primitiveAmend, primitiveSaidTwice, primitiveParamsError, PRIMITIVE_KEYS, PRIMITIVE_REFUSED_KEYS, PRIMITIVES, turnOf, type BoxParams, type CylinderParams, type PrimitiveCommand, type SphereParams, type TorusParams } from "./primitives.js";
import { hasCorner } from "../kernel/mitre.js";
import { MAX_TWIST_DEG } from "../kernel/twist.js";
import { RIB_KEYS, RIB_REFUSED_KEYS, ribParamsError, WALL_COMMANDS, type RibParams, type WallCommand as WallCommandId } from "./rib.js";
import { COIL_KEYS, COIL_REFUSED_KEYS, coilParamsError, coilSaidTwice, movedCoil, type CoilParams } from "./coil.js";
import { resolveHoleSizing, sketchHolePoints, type ThreadInfo } from "./hole.js";
import { SHELL_KEYS, SHELL_REFUSED_KEYS, shellOptions, type SolidShellParams } from "./shell.js";
import { keptPieces, recordedPieces, SPLIT_BODY_KEYS, SPLIT_PIECE_KEYS, SPLIT_REFUSED_KEYS, splitBodyError, splitNames, splitRefList, withSplitRef, type SolidSplitBodyParams, type SplitPiece } from "./splitbody.js";
import { THREAD_KEYS, THREAD_REFUSED_KEYS, threadParamsError, threadPoint, type ThreadParams } from "./threadcut.js";
import { MAX_CHAIN_CURVES } from "../sketch/sheets.js";
import { MAX_PATH_CURVES, pathCurves, sweepOrientationParam } from "./spacePath.js";
import { DesignStates } from "./designState.js";
import { badParams, clip, conflict, designNotBuilt, disabled, evaluationFailed, fail, internal, kernelCrashed, kernelFailed, ok, sketchRefused, unknownCommand, unresolvedReference, type ErrorBase, type Result } from "./errors.js";
import { MAX_BREAK_POINTS, MAX_PATH_POINTS } from "../sketch/modify.js";
import { farAsEntities, isLinkCommand, isModelOperand, MAX_REFS, modelOperands, OPERAND_KEYS, parseLinkRef, refEntity, referenceKind, refJson, stepRefs, type LinkRef, type ReferenceKind } from "./links.js";
import { facePlanePath, flipAxis, flipFrame, keepFacing, parseFacePlane, parseFaceRef, resolveFrame } from "./sketchplane.js";
import { bodyDatum, changesInPlace, copiesBody, MOTION_COMMANDS, MOTION_LEFT_OUT, mirrorParamsError, motionRefs, moveParamsError, suffixedName, uniqueBodyName, withBodyDatum } from "./bodyMotion.js";
import { featureRefusal, isSolidPattern, namesByPlace, patternFaces, patternFeatures, patternGrid, renamesCopies, PATTERN_LEFT_OUT, patternNamesError, patternSketch, skipAsPlaces, solidPatternError, SOLID_PATTERN_KEYS, SOLID_PATTERNS, sourceNumbers, type PatternCircularParams, type PatternRectangularParams, type SolidPatternCommand, withNamedAxis } from "./bodyPattern.js";
import { makerStep, PLACE_MARK, POSITIONAL_ROLE, roleParts } from "./roles.js";
import { extentOf, isPlaneCommand, parsePlaneAxis, PLANE_KEYS, PLANE_ROLE, planeParamsError, planeRefOf, sketchAxis, type PlaneAtAngleParams, type PlaneCommand, type PlaneExtent, type PlaneOffsetParams, type PlaneState } from "./constructplane.js";
import { autoParamsError, constructMethods, constructRefKeys, constructRefList, constructSketchList, DATUM_KEYS, DATUM_LABEL, DATUM_ROLE, datumKind, datumOfRole, datumParamsError, isAutoCommand, isConstructCommand, isDatumCommand, methodCalls, methodLabels, refValue, withRefAt, type AutoCommand, type AxisState, type ConstructMethods, type DatumCommand, type DatumKind, type PointState } from "./construct.js";
import { parseRevolveAxis, REVOLVES, revolveParamsError, revolveRefList } from "./revolve.js";
import { extraSketches, LOFTS, loftParamsError, loftSections, sweepParamsError, SWEEPS } from "./sweeploft.js";
import { MATCH_KEEPS_CUTS, MATCH_KEEPS_FACES, namesFaces, patchDecision, recordedContinuity, SURFACE_TOOLS, surfaceEditParamsError, surfaceRefList, surfaceToolParamsError, trimDecision, trimTool } from "./surfacetools.js";
import { cornerSide, networkEntries, surfaceShapeParamsError } from "./surfaceshape.js";
import { chamferSize, MITRED, type SolidChamferParams } from "./chamfer.js";
import { EDGE_BLENDS, isEdgeRef, parseFilletEdges } from "./edgeRefs.js";
import { EDGE_PLACES, EDGES_NOW, movedPlaces, placeFor, recordedPlaces } from "./edgePlaces.js";
import { FILLET_KEYS, fullRoundError, isFullRound, type SolidFilletParams } from "./fullRound.js";
import { canonical } from "../util/json.js";
import { patternParamsError } from "./sketchpattern.js";
import { MAX_SPLINE_POINTS } from "../sketch/curves.js";
import { MAX_OFFSET_CURVES, offsetSides, offsetValueEdit, type OffsetChain, type OffsetSide } from "../sketch/offset.js";
import { sketchesOf } from "./views.js";
import { curvePieces, grooveWidth, mm, tightBend, toolError, type EngraveTool, type PathPiece } from "./engrave.js";
import { constraintRows } from "./rows.js";
import { bodyChanges, diffStates, type Changed } from "./changed.js";
import { noticesOf, type Notice } from "./notices.js";
import { copiedFeatureFailed, copyRefusal } from "./copycheck.js";
import { bodyChangesOf, bodyMovesOf, bodyStepsOf, bringPlan, foldPlan, profileSketchKey, rebasedProfileFrame, rebindRefs, retainedOf, sourceChangeOf, STEP_IDS_IN, withRebinds, type BodyChange, type Brought, type Rebinding } from "./pastenew.js";
import { REGISTRY } from "./commands/index.js";
import type { ClearanceParams, ClearanceResult } from "./commands/inspect.clearance.js";
import type { DistanceToBodyParams, DistanceToBodyResult } from "./commands/inspect.distance_to_body.js";
import type { EdgesParams, EdgesResult } from "./commands/inspect.edges.js";
import type { GapParams, GapResult } from "./commands/inspect.gap.js";
import type { InterferenceParams, InterferenceResult } from "./commands/inspect.interference.js";
import { parseToObject, readsModel, TAPER_THROUGH_ALL2, throughAll, twoSided } from "./extent.js";
import { ancestors, commonAncestor, losesPlacements, losesPlacementsText, pickedPlacement, pickFrame, placedPick, profileFrame, recordedFrame, toPickFrame, transformIn, worldOf } from "./frames.js";
import { substituteRefs } from "./refs.js";
import { withReadFields, type SketchInspected } from "./commands/sketch.inspect.js";
import { BuildRefused, isExtensionCommand, resolveReferences, sketchOf, type AnyCommandDef, type BuildContext, type GeneratedStep, type ReadContext } from "./registry.js";
import { entityRefsIn, heldRefs, importSource, parseImportSource, parseSources, PICKED, recordedPicked, recordedSources, refKey, SOURCES, type PickedFace, type RefSource, type SourceLookup, sourcesFor } from "./sources.js";
import { stepPartProperties } from "./step.js";
import { LinkMatcher, mapReference, planLinkUpdate, type BodySite, type LinkPlan, type LinkReport } from "./linkUpdate.js";
import type { FaceMatch } from "./linkMatch.js";
import { importPlan, type InsertStepParams, type LinkRecord } from "./commands/file.insert_step.js";
import { meshAssetFormat, MESH_ASSET, STEP_ASSET } from "./assets.js";
import { MAX_MESH_GAP, MESH_READING, MESH_UNITS, type MeshImportOptions, type MeshReading, type MeshUnit } from "../mesh/import.js";
import { validate, type ObjectSchema } from "./schema.js";
import { SELECTION_DELETE_KEYS, selectionDeleteError } from "./selectionops.js";
import { isMetadataCommand, metadataCall, metadataParamsError, METADATA_KEYS, type LogDates, type Metadata, type MetadataCommand } from "./metadata.js";
import { applyParameterCall, drivenOf, EMPTY_TABLE, findParam, givenParams, isParameterCommand, MAX_EXPRESSION_BYTES, PARAMETER_KEYS, recordedCall, type CallEnv, type DrivenName, type ParameterCommand } from "./parameters.js";
import { decidedDimensionIsAngle, definitionsIn, dimensionKindProblem, evaluateField, evaluateStep, exprFields, HAND_FIELDS, mistyped, overlong, registryTakesExpressions, renameInStep, renamer, replaceAt, valueAt, type ExprField } from "./exprFields.js";
import { extensionSchema, parameterRefused, parameterReply, retractedSteps, stepUsers, type FailedFeature, type ParameterReply, type Rebuilt } from "./paramops.js";
import { definition, evaluate, kindOf, references, valueOfKind, withoutFormulaMarker, type Lookup, type Value } from "./expr.js";
import { componentMetadataCall, isVirtual } from "./partprops.js";
import type { ComponentMetadataResult } from "./commands/component.metadata.js";
import { isSectionStep, planeRows, type KeptSection, type SectionPlane, type SectionState } from "./section.js";
import { planeNamed, sectionCall, type SectionPlanes, type SectionReply } from "./sectionCalls.js";
import { SectionHistory, type SectionStepView } from "./sectionHistory.js";
import type { SectionListResult, SectionMeasured } from "./commands/inspect.section.js";
import { isSectionCommand, SECTION_KEYS, SECTION_PARAMS, type SectionCommand, type SectionMeasureParams } from "./section-params.js";
import { CONTACT_PARAMS, isContactCommand, isRequirementCommand, MAX_CONTACTS, REQUIREMENT_KEYS, REQUIREMENT_PARAMS, weakenSchema, type ContactCommand, type RequirementCommand } from "./requirement-params.js";
import { checkOf, commandOf, commandOf as requirementCommand, contactInfo, requirementCounts, requirementRow, requirementsGate, unmetRequirements, loosens, nameOfMaker, type ContactInfo, type RequirementRow, type RequirementVerdict, type UnmetRequirement } from "./requirements.js";
import { CANVAS_KEYS, canvasParamsError, DECAL_KEYS, DECAL_NAME, decalPlane, DEFAULT_DECAL_OPACITY, facePoint, lockedReason, cloneCanvas, isCanvasCommand, point2, runCanvasStep, tracePoints, type CanvasCommand } from "./canvasops.js";
import { anchorFrame, canvasCorners, canvasHeight, canvasViews, shownPixels, fillOutline, freeCanvasName, originPlaneName, type CanvasAnchor, type CanvasState, type CanvasView } from "./canvas.js";
import { AssetStore, type Asset } from "./assets.js";
import { DEFAULT_TRACE_TOLERANCE, loadTraceImage, sharedTolerance, tracePicture, traceRefusal, WORK_RES, type TracePlacement, type TraceRegion } from "./canvasTrace.js";
import { amendDimension, dimensionChanges, valueEdited, withSignedAngle, type Tried } from "./dimensionAmend.js";
import { sketchRefuses, type MovedValue } from "./sketchTakes.js";
import { DIMENSIONED_ROLES, editsSketch, frozenToggle, isSketchEdit, lowerDimensionWords, MAX_ALIGN_POINTS, MAX_EQUAL_CURVES, MAX_POLYGON_SIDES, MAX_TYPED_VALUE, MIN_TYPED_LENGTH, primaryOf, SKETCH_EDIT_KEYS, sketchDecision, unknownDimensionWord, type DimensionStart, type SketchDecision, type SketchEditCommand, type TrimmedPath } from "./sketchops.js";
import { heightAbove, toLocal, toWorld } from "../geom/frame.js";
import { componentInstances, componentNameOf as componentNameIn, componentWorld, instanceAt, pathWorld, isOccurrenceCommand, keptByOutsidePlacements, occurrenceViews, type OccurrenceView, MAX_OCCURRENCES, MIRROR_BODY_KEYS, mirrorSpecOf, nearestOwnAxis, OCCURRENCE_KEYS, OCCURRENCE_LOGGED_KEYS, occurrenceName, occurrenceParamsError, occurrenceRefused, ownReflection, PLACEMENT_KEYS, PLACING_COMMANDS, readAngleRad, rebasePaths, resolveOccurrence, samePath, wouldContainItself, type Instance, type OccurrenceState } from "./occurrences.js";
import { applyDir, applyPoint, determinant, IDENTITY_MAT, invertRigid, isIdentityMat, isPlacement, MAX_PLACEMENT_DEPTH, mulMat, orthogonalityError, orthonormalised, placeFrame, readMat, rigidPlacement, ROTATION_TOLERANCE, rotationMat, tidyMat, translationMat, type Mat34 } from "../geom/placement.js";
import { MAX_COMPONENT_NAME as MAX_COMPONENT_NAME_CHARS } from "./components.js";
import { COMPONENT_KEYS, componentView, componentDepth, componentParamsError, componentRefused, componentsWithin, DEFAULT_ROOT_NAME, freshComponentName, isComponentCommand, MAX_COMPONENT_DEPTH, MAX_COMPONENTS, NON_AMENDABLE_COMPONENT_COMMANDS, parseComponentName, resolveComponent, type ComponentCommand, type ComponentView } from "./components.js";
import type { ComponentListParams, ComponentListResult } from "./commands/component.list.js";
import { APPEARANCE_KEYS, APPEARANCE_PARAMS } from "./appearance-params.js";
import { MATERIAL_KEYS, MATERIAL_LEFT_OUT, MATERIAL_PARAMS } from "./material-params.js";
import { materialCall, type MaterialResult } from "./materialops.js";
import { assignedMaterial, bodyMaterial, addsMass, emptyMaterials, gramsOf, isMaterialStep, materialOf, weightOfBody, type MaterialRef, type MaterialStep } from "./materials.js";
import { applyAppearanceStep, cloneAppearances, designGivesLook, emptyAppearances, isAppearanceStep, lookParam, lookValue, MAX_OVERRIDES, onFace, overrideCount, sameAppearances, sameLook, type AppearanceStep, type AssignDecided, type FaceTarget, type Look, type ReplaceDecided } from "./appearance.js";
import type { ComponentPropertiesParams, ComponentPropertiesResult } from "./commands/component.properties.js";
import type { OccurrencePropertiesParams, OccurrencePropertiesResult } from "./commands/occurrence.properties.js";
import { MAX_FIT_POINTS, MIN_CONTROL_POINTS, type WireExact } from "../sketch/wireGeom.js";
import { isPointWire, NEEDS_3D, wireById, wiresOf, type SketchWire, type WireConstraint } from "../sketch/wire.js";
import { spatialParamsError } from "../sketch/spatialMove.js";

/** The commands that draw 3D curves: available only in a sketch with 3D on (upstream in_sketch_3d). */
const DRAWS_3D: ReadonlySet<string> = new Set(["sketch.point3d", "sketch.line3d", "sketch.arc3d", "sketch.spline3d", "sketch.spline3d.control_point"]);

/** A value that takes an expression: a number, or an expression's text (`W / 2`), evaluated against the design's
 *  parameters (exprFields.ts HAND_FIELDS). */
export type Expr = number | string;

/** sketch.export_dxf's result: the DXF, and with `proceed` the requirements it went out with unmet. */
export type DxfExportResult = DxfExport & { readonly requirements_unmet?: readonly UnmetRequirement[] };

export interface Meta {
  readonly intent: string;
  readonly expected_revision: number;
  readonly operationId: string;
}

export interface OpResult extends ParameterReply {
  readonly revision: number;
  readonly head: number;
  readonly feature: string;
  readonly name?: string;
  /** construct.plane, .axis and .point: the command that took the references, whose step this is. */
  readonly method?: string;
  readonly created_bodies: readonly string[];
  readonly changed_bodies: readonly string[];
  readonly removed_bodies: readonly string[];
  /** A step that lists steps whose bodies it takes (`target_features`, `tool_features`, `body_features`): the bodies it
   *  took from each, by the names they have. A step it left out is in `warnings`. */
  readonly taken?: readonly { readonly feature: string; readonly bodies: readonly string[] }[];
  readonly created?: { points: string[]; curves: string[]; constraints: string[]; dimensions: string[]; wires?: string[] };
  readonly faces?: readonly { index: number; role: string }[];
  readonly edges?: readonly { index: number; role: string }[];
  /** sketch.drag: the part of the way to `to` the grab followed (0..1), where it ended up, and its snap constraint. */
  readonly dragged?: Dragged;
  /** sketch.extend: the point at the extension's stop (upstream ExtendResult.moved): the grown end, the far end of the
   *  line or arc it added, or the joined end of two curves; component.move_features: the moved feature names. */
  readonly moved?: string | readonly string[];
  /** sketch.constraint.coincident on two points curves are built on (upstream CoincidentMade::Merged): the point the two
   *  became, the older one; the Coincident goes with the merge, so `created` names no constraint. */
  readonly merged?: string;
  /** sketch.constraint.horizontal_vertical on three or more points (upstream AxisAlignResult): the constraint of each
   *  point with the first, in the order the points were given. */
  readonly constraints?: readonly string[];
  /** sketch.move `spatial` (upstream MoveResult): the planar curves and points that became 3D curves (a copy's new ids),
   *  the planar constraints the move let go, as `{id, kind}` in id order, and how many. */
  readonly promoted?: readonly string[];
  readonly released?: readonly { readonly id: string; readonly kind: string }[];
  readonly removed_constraints?: number;
  /** sketch.project and sketch.intersect (upstream ProjectResult): the references left out because the sketch shows them
   *  already, and the planes left out because they are parallel to the sketch and have no line on it. */
  readonly already_projected?: readonly string[];
  readonly projects_to_nothing?: readonly string[];
  /** sketch.pattern.*: the pattern made or edited (its id names it in a later edit), and a circular pattern's centre point
   *  (upstream PatternResult). */
  readonly pattern?: string;
  readonly center?: string;
  /** sketch.trim.path (upstream TrimPathResult): each trim in the order the path crossed the pieces (`trimmed`: the curve
   *  cut back, or `deleted`: one nothing else crossed), each removed piece as a polyline in the same order, and why
   *  crossings were passed over. */
  readonly trimmed?: TrimmedPath["trimmed"];
  readonly removed?: TrimmedPath["removed"];
  readonly skipped?: TrimmedPath["skipped"];
  /** sketch.offset (upstream OffsetResult.sides): each side's signed distance, its copies and the dimension driving it. */
  readonly sides?: readonly OffsetSide[];
  /** sketch.insert_svg (upstream DrawingInserted): the sketch the drawing went into (its sketch.create step id), the new
   *  sketch made for it (its step id; null when it went into a sketch that was open), the curves and the sketch texts it added (none:
   *  sketch text is not ported, and `warnings` counts the texts left out), the points it fixed (with `fixed: true`), and
   *  the sketch's solve afterwards (null when the solver did not run). */
  readonly sketch?: string;
  readonly created_sketch?: string | null;
  /** sketch.create with `project_edges` on a face (upstream `projected`): the link that holds the face's outline; null when
   *  the sketch cannot hold it, which `warnings` explains. */
  readonly projected?: string | null;
  readonly curves?: number;
  readonly texts?: number;
  readonly fixed?: number;
  readonly info?: { readonly solved: boolean; readonly dof: number } | null;
  /** solid.split_body with trim_planes: the piece each body is (the body itself first), as `trim_piece` names it: on which
   *  side of each plane it lies, and a point in it. */
  readonly pieces?: readonly { readonly body: string; readonly sides: readonly boolean[]; readonly at: Vec3 }[];
  /** Canvas commands (upstream CanvasPlaced, CanvasEdited, CanvasCalibrated, CanvasStraightened, CanvasDeleted and
   *  CanvasFramed): the canvas (its canvas.insert step id; `name` its name on insert, or the framing sketch's name), an
   *  inserted image's size in pixels and the frame `frame: true` drew, Calibrate's new width, Straighten's new angle and
   *  the turn it made (degrees), the canvas Delete removed, and the sketch points Frame Sketch tied the corners to. */
  readonly canvas?: string;
  readonly pixels?: readonly [number, number];
  readonly frame?: CanvasFramed;
  readonly width?: number;
  readonly angle?: number;
  readonly turned?: number;
  /** canvas.delete: the canvas's id; selection.delete (upstream SelectionDeleteResult): the features it deleted, by name
   *  (none: NuoCAD's deletes canvases only), with `deleted_canvases`, `deleted_joints`, `would_fail` and `skipped`. */
  readonly deleted?: string | readonly string[];
  /** selection.delete: the canvases it deleted, by their canvas.insert step ids (NuoCAD's; upstream lists none). */
  readonly deleted_canvases?: readonly string[];
  readonly deleted_joints?: readonly string[];
  readonly would_fail?: readonly string[];
  readonly bottom_left?: string;
  readonly bottom_right?: string;
  readonly top_left?: string;
  /** canvas.to_sketch (upstream CanvasTraced): with `sketch`, `name`, `canvas`, `curves` and `info`, how many outlines the
   *  picture held and how many of them were holes. */
  readonly outlines?: number;
  readonly holes?: number;
  /** document.metadata.set and document.metadata.remove (upstream MetadataSetResult, MetadataRemoveResult): the design's
   *  metadata object after the call. The keys the call changed are `changed.metadata` (upstream's `changed` and `removed`;
   *  here `changed` is the change report every entry carries); a call that changes nothing appends no entry. */
  readonly metadata?: Metadata;
  /** requirement.clearance, .no_overlap, .rationale and an amend of one: the requirement as the design now finds it
   *  (requirements.ts): pass, fail, conflict, unknown or inert, with the gap and the margin. */
  readonly requirement?: RequirementVerdict;
  /** assembly.intended_contact.add and .remove (upstream IntendedContactSaved, IntendedContactRemoved). */
  readonly intended_contact?: { readonly contact?: ContactInfo; readonly replaced?: boolean; readonly removed?: ContactInfo; readonly count: number };
  /** component.metadata.set (upstream ComponentMetadataSetResult): the component, its part properties and free properties
   *  after the call, and what the call changed (`properties.<name>` for a free property); a call that changes nothing
   *  appends no entry. Nested, as `component` and `metadata` name other things in this result. */
  readonly part?: { readonly component: string; readonly metadata: Readonly<Record<string, unknown>>; readonly properties: Readonly<Record<string, string>>; readonly changed_properties: readonly string[] };
  /** The Section Analysis commands' own reply (upstream SectionResult, SectionSaved, SectionShown, SectionDeleted). A call
   *  that changes only the section on show appends no entry. */
  readonly section_analysis?: SectionReply;
  /** solid.hole and solid.thread: the threads this step records, cosmetic or modelled, if any. */
  readonly threads?: readonly ThreadInfo[];
  /** solid.fillet's full round: the radius its two sides gave it. */
  readonly radius_applied?: number;
  /** appearance.assign and .paste (upstream AppearanceAssignResult): the targets and the look they got (null: cleared);
   *  appearance.replace (upstream AppearanceReplaceResult): how many overrides it rewrote. */
  readonly appearance?: { readonly bodies: readonly string[]; readonly faces: readonly { readonly body: string; readonly point: Vec3 }[]; readonly components: readonly string[]; readonly appearance: Look | null } | { readonly count: number };
  /** material.create, .edit, .delete, .assign, body.mass and component.physical_override: what upstream's replies hold
   *  (materialops.ts). Nested, as `bodies` and `component` name other things in this result. */
  readonly material?: MaterialResult;
  /** Component commands (C1): created/renamed/target component id, active component id, parent id, moved/deleted feature
   *  ids, moved body names, and created components from component.from_bodies. */
  readonly component?: string;
  readonly active?: string;
  /** component.activate with `occurrence`/`path` (step A1): the active placement, occurrence ids from the design down. */
  readonly active_path?: readonly string[];
  readonly parent?: string;
  readonly features?: readonly string[];
  readonly bodies?: readonly string[];
  readonly components?: readonly { readonly component: string; readonly name: string; readonly body: string }[];
  /** Occurrence commands (step A1): the occurrence placed, moved, grounded or reparented (its id; `occurrence_name` its
   *  name), its placement in its parent (row-major 3×4), whether it is grounded; component.paste_new and component.mirror:
   *  each placement made (`placements`). */
  readonly occurrence?: string;
  readonly occurrence_name?: string;
  readonly transform?: readonly number[];
  readonly grounded?: boolean;
  readonly pending?: boolean;
  readonly placements?: readonly { readonly component: string; readonly occurrence: string; readonly name: string; readonly as?: "instance" | "opposite_hand" }[];
  /** component.apply_link_update (step A3a): per import, what the matching kept, added and lost (decision 56), and the
   *  imports it left as they were (their one body not found again, a file that does not read). */
  readonly link_update?: { readonly report: readonly LinkReport[]; readonly failed: readonly { readonly component: string; readonly name: string; readonly step: string; readonly error: string }[]; readonly warnings?: readonly string[] };
  /** component.break_link: upstream's BreakLinkResult; a STEP link brings no history in. */
  readonly break_link?: { readonly component: string; readonly path: string; readonly history: boolean; readonly features: readonly string[]; readonly components: number; readonly parameters: readonly string[]; readonly renamed_parameters: readonly { from: string; to: string }[]; readonly nested_links: readonly string[]; readonly notices: readonly string[]; readonly warnings: readonly string[] };
  /** component.paste_new (upstream PasteNewResult.frozen_bodies): the bodies copied as frozen geometry, their features left
   *  with the original (step PN3 of the extensions plan's Paste New of moved work), by their names in the original. */
  readonly frozen_bodies?: readonly string[];
  /** component.delete: the steps of the deleted tree kept in the history because the components in `users` still use
   *  them (decision 63 of the extensions plan); absent when nothing outside uses the tree. */
  readonly kept?: readonly string[];
  readonly users?: readonly string[];
  readonly evaluation: {
    readonly status: StepResult["status"];
    readonly error?: ErrorBase;
    /** Why a `skipped` step did not build. */
    readonly reason?: string;
    readonly conflict?: Conflict;
    readonly sketch?: SolveReport;
  };
  readonly warnings: readonly string[];
  readonly operationId: string;
  /** What the entry changed (src/ops/changed.ts): sketches, bodies and other steps' statuses, before and after. Absent
   *  when nothing listed there changed, and on a preview. */
  readonly changed?: Changed;
  /** What the change may not have meant (src/ops/notices.ts); never a refusal. Absent when there is none, except on
   *  component.paste_new, which always carries it: there it also lists, as `retains_external`, what the copy still uses
   *  outside itself (upstream PasteNewResult.notices). */
  readonly notices?: readonly Notice[];
  /** An extension step: the steps its builder generated, by their local names (each the step id it has in the design). */
  readonly generated?: Readonly<Record<string, string>>;
  /** A batch: each step's result, in order (the batch's own fields are its last step's, with the final revision). */
  readonly batch?: readonly OpResult[];
}

/** One step of a batch: a mutating command, its params (`$<n>`, `$<n>.<path>` and `$<n>~3:top` strings name what step n made, as in a
 *  recorded session), and its own intent (default the batch's). */
export interface BatchStep {
  readonly command: string;
  readonly params?: Record<string, unknown>;
  readonly intent?: string;
}

/** The most steps one batch takes. */
export const MAX_BATCH_STEPS = 200;
/** The most steps one extension builder may generate. */
export const MAX_GENERATED_STEPS = 500;

/** Upstream CanvasFrame: the sketch a canvas was framed in, its name, and the points its corners follow. */
export interface CanvasFramed {
  readonly sketch: string;
  readonly name: string;
  readonly bottom_left: string;
  readonly bottom_right: string;
  readonly top_left: string;
}

/** A construction plane as a view draws and picks it (view/planes.ts drawnPlanes, sized by the camera): its frame in the
 *  plane's component (`component`, absent for the root), and what the flat face its definition reaches covers, as a
 *  rectangle `[x0, y0, x1, y1]` on the plane (absent when it reaches none). */
export interface PlaneView {
  readonly id: string;
  readonly name: string;
  readonly component?: string;
  readonly frame: Frame;
  readonly face?: PlaneExtent;
}

/** A construction axis, as PlaneView: a point on it and its unit direction, in its component. */
export interface AxisView {
  readonly id: string;
  readonly name: string;
  readonly component?: string;
  readonly origin: Vec3;
  readonly dir: Vec3;
}

/** A construction point, as PlaneView. */
export interface PointView {
  readonly id: string;
  readonly name: string;
  readonly component?: string;
  readonly at: Vec3;
}

export interface State {
  readonly revision: number;
  readonly head: number;
  readonly steps: readonly (StepResult & { readonly intent: string; readonly component?: string })[];
  readonly bodies: readonly { readonly name: string; readonly step: string; readonly measures: Measures; readonly component?: string }[];
  readonly conflicts: readonly Conflict[];
  readonly activeSketch: string | null;
  /** The construction planes the open sketch lies on, by step id: its own, and the planes, axes and points that one is made
   *  from, straight or through a sketch (after resolutions). Deleting one takes the open sketch with it. Absent when there are none. */
  readonly sketchPlanes?: readonly string[];
  /** The canvases (reference images), as the viewport draws them (canvas.ts CanvasView). */
  readonly canvases: readonly CanvasView[];
  /** The construction planes (constructplane.ts), in log order. Absent while the design has none, as the parts below. */
  readonly planes?: readonly PlaneView[];
  /** The construction axes and points (construct.ts), as `planes`. */
  readonly axes?: readonly AxisView[];
  readonly points?: readonly PointView[];
  /** The design properties (metadata.ts): the metadata object as the steps on the path leave it, keys sorted. Absent while
   *  the design has none, so a state without them reads as before. document.metadata reads them too. */
  readonly metadata?: Metadata;
  /** How many requirements stand in each status (requirements.ts; requirement.list lists them). Absent while the design
   *  has none. */
  readonly requirements?: { readonly pass: number; readonly fail: number; readonly conflict: number; readonly unknown: number; readonly inert: number };
  /** Each requirement in brief (requirements.ts RequirementRow), in the order made; absent while the design has none.
   *  The app's Requirements panel and export warning read it. */
  readonly requirement_rows?: readonly RequirementRow[];
  /** The Section Analysis of the view (session state, not saved with the design): each plane hides what lies on its normal
   *  side. Absent when there is none. `folder`: while the Analysis folder is hidden, the ids that come back with it. */
  readonly section?: SectionState;
  /** The saved Section Analyses, in the order made. Absent while the design has none. */
  readonly savedSections?: readonly KeptSection[];
  /** Threads recorded on live bodies (solid.hole, solid.thread). Absent while the design has none. */
  readonly threads?: readonly ThreadInfo[];
  /** Non-root components in creation order (C1). Absent when the design has only the root component. */
  readonly components?: readonly ComponentView[];
  /** Active component id (session state; absent when `"root"`). */
  readonly activeComponent?: string;
  /** Where the components are placed (step A1), in the order placed; absent when the design has no component. */
  readonly occurrences?: readonly OccurrenceView[];
  /** Each component's places in the world, by component id: occurrence ids from the design down and the world matrix
   *  (row-major 3×4) of the component's own frame there. Absent when the design has no component. */
  readonly instances?: Readonly<Record<string, readonly Instance[]>>;
  /** The active placement (component.activate `occurrence`/`path`; session state); absent when none was chosen. */
  readonly activePath?: readonly string[];
  /** Name of the root component when renamed from `"Untitled"` (absent otherwise). */
  readonly rootName?: string;
}

/** A body as the UI runtime draws it: the opaque kernel body and the roles of the step that built it. */
export interface DisplayBody {
  readonly name: string;
  readonly step: string;
  /** The step that made it, which a rename does not change: which body it is, whatever it is called (ReplayState.bodies). */
  readonly maker: string;
  readonly body: Body;
  readonly topology?: Topology;
  /** Owning component id; absent for root. */
  readonly component?: string;
  /** What the body shows of the design's looks (appearance.ts): its own, its component's or its material's look (null: the theme's
   *  colour), and each face with a look of its own as [face index, look]. Absent: none. */
  readonly looks?: BodyLookView;
  /** A surface body, or a mesh that does not close: it has no inside, so a section's cut of it has no face. */
  readonly open?: true;
}

/** A body's looks as the runtime sends them (DisplayBody.looks, BodyView.looks). */
export interface BodyLookView {
  readonly body: Look | null;
  readonly faces: readonly (readonly [number, Look])[];
  /** On a mesh body: the design gives it its look (its own, its component's or its material's), so its file's materials do not
   *  show under it (src/mesh/paint.ts shownPaint). */
  readonly given?: true;
}

/** A 3D sketch curve as the UI draws and picks it: its polyline and its fit points (world coordinates); an exact arc, or
 *  a control point spline of `control` degree (its fit points its control polygon). */
export interface WireView {
  readonly id: string;
  readonly pts: readonly Vec3[];
  readonly fit: readonly Vec3[];
  readonly arc?: true;
  readonly control?: number;
  /** A planar curve moved off its plane: its exact pieces, in world coordinates (no fit points). */
  readonly exact?: readonly WireExact[];
}

/** A closed region of a sketch as the UI draws and picks it: polylines in sketch coordinates. */
export interface ProfileView {
  readonly outer: readonly Vec2[];
  readonly holes: readonly (readonly Vec2[])[];
  /** The curves of the outer loop, a curve cut into pieces once for each. */
  readonly curves: readonly string[];
  /** The pick that names this profile alone (profiles.ts namingPicks): its curves where no other region has the same,
   *  else a point inside it. The UI's Extrude dialog keeps and sends these. */
  readonly pick: ProfilePick;
  /** Whether an extrude naming no profiles takes it (the default rule, profiles.ts defaultMaterial: the drawn curves'
   *  profiles, a loop inside another its hole and a loop inside that hole material again). */
  readonly material: boolean;
  readonly area: number;
}

/** A sketch on the path as the UI runtime draws it (solved positions). */
export interface SketchView {
  readonly stepId: string;
  readonly frame: Frame;
  readonly points: readonly { readonly id: string; readonly pos: Vec2; readonly fixed: boolean; readonly link?: string }[];
  readonly curves: readonly SketchCurve[];
  readonly constraints: readonly SketchConstraint[];
  /** What its linked curves and points were projected from (sketch/link.ts), when it has any. */
  readonly links?: readonly SketchLink[];
  /** The sketch's associative patterns (sketch/pattern.ts), when it has any. */
  readonly patterns?: readonly SketchPattern[];
  readonly closed: boolean;
  readonly finished: boolean;
  /** The last solve: degrees of freedom, conflicting and redundant constraints. */
  readonly report: SolveReport;
  /** For the sketch being edited: the points and curves the constraints determine (drawn in the fixed colour). */
  readonly determined?: { readonly points: readonly string[]; readonly curves: readonly string[] };
  readonly profiles: readonly ProfileView[];
  /** The offsets whose copies follow their sources (offset.ts), when the sketch has any. */
  readonly offsets?: readonly OffsetChain[];
  /** Why the sketch has no profiles although it has curves (too large to trace). */
  readonly profileError?: string;
  /** Owning component id; absent for root. */
  readonly component?: string;
  /** The 3D curves (sketch/wire.ts), in world coordinates; absent when the sketch has none. */
  readonly wires?: readonly WireView[];
  /** The 3D constraints on them (their joints); absent when there are none. */
  readonly wireConstraints?: readonly WireConstraint[];
  /** The sketch's options (sketch.options): `three_d` while it has 3D on, `hide_grid`, `slice`; absent at their defaults. */
  readonly options?: SketchOptions;
}

/** Params of the sketch editing commands (sketchops.ts has their rules). A point is [x, y], a point id or
 *  `<curve>.start|end|center`, "mid:<line>", "on:<curve>:x,y" or "x:<a>+<b>:x,y" (the crossing of two curves nearest x,y,
 *  held on both). */
export type PointRef = readonly [number, number] | string;
/** A point sketch.constraint.horizontal_vertical aligns: a point id, or a line's midpoint (reused when a midpoint
 *  constraint already holds a point there, else placed with one). */
export type AlignPoint = string | { readonly midpoint: string };
/** The corner a sketch fillet or chamfer takes. */
export interface CornerParams {
  point?: string;
  points?: (string | { point: string } | { a: string; b: string })[];
  a?: string;
  b?: string;
  sketch?: string;
}
/** Model geometry a constraint or dimension takes as an operand: projected into the sketch first, in the same step, it
 *  stands for the projected curve or point (links.ts OPERAND_KEYS; upstream #6348, #7912). */
export type ModelOperandRef = { edge: EntityRef } | { vertex: EntityRef } | { axis: "X" | "Y" | "Z" };
/** A sketch entity id, or model geometry. */
type Operand = string | ModelOperandRef;
export interface SketchEditParams {
  "sketch.rectangle.two_point": { p0: [number, number]; p1: [number, number]; construction?: boolean; connect?: boolean; sketch?: string };
  "sketch.line": { points: PointRef[]; closed?: boolean; construction?: boolean; infer?: boolean; connect?: boolean; sketch?: string };
  "sketch.circle.center": { center: PointRef; radius?: number; diameter?: number; through?: PointRef; construction?: boolean; connect?: boolean; sketch?: string };
  "sketch.arc.three_point": { start: PointRef; end: PointRef; through: PointRef; construction?: boolean; connect?: boolean; sketch?: string };
  /** `clockwise`: from start to end clockwise (upstream #6645), stored reversed so `<id>.start` stays at the start. */
  "sketch.arc.center_point": { center: PointRef; start: PointRef; end?: PointRef; sweep?: number; clockwise?: boolean; construction?: boolean; connect?: boolean; sketch?: string };
  "sketch.rectangle.center": { center: [number, number]; corner: [number, number]; construction?: boolean; connect?: boolean; sketch?: string };
  "sketch.rectangle.three_point": { p0: [number, number]; p1: [number, number]; p2: [number, number]; construction?: boolean; connect?: boolean; sketch?: string };
  "sketch.circle.two_point": { p0: [number, number]; p1: [number, number]; construction?: boolean; connect?: boolean; sketch?: string };
  /** A point id among p0, p1, p2 stays on the circle. */
  "sketch.circle.three_point": { p0: PointRef; p1: PointRef; p2: PointRef; construction?: boolean; connect?: boolean; sketch?: string };
  /** `radius` to the corners; `sides` 3 to 200 (6); `angle` of the first corner in degrees (90). */
  "sketch.polygon.inscribed": { center: [number, number]; radius?: number; diameter?: number; sides?: number; angle?: number; construction?: boolean; connect?: boolean; sketch?: string };
  /** `radius` to the middles of the sides; `sides` 3 to 200 (6); `angle` in degrees (90). */
  "sketch.polygon.circumscribed": { center: [number, number]; radius?: number; diameter?: number; sides?: number; angle?: number; construction?: boolean; connect?: boolean; sketch?: string };
  "sketch.polygon.edge": { p0: [number, number]; p1: [number, number]; sides?: number; construction?: boolean; connect?: boolean; sketch?: string };
  "sketch.spline.fit_point": { points: ([number, number] | string)[]; periodic?: boolean; construction?: boolean; connect?: boolean; sketch?: string };
  /** `periodic` is refused as true: only a cubic fit point spline closes smoothly (upstream Periodic<false>). */
  "sketch.spline.control_point": { points: ([number, number] | string)[]; periodic?: false; construction?: boolean; connect?: boolean; sketch?: string };
  /** `minor`: a point the ellipse passes through on the minor side, or `minor_radius`; `axes` (default true) adds its
   *  axes as construction lines. */
  "sketch.ellipse": { center: [number, number]; major: [number, number]; minor?: [number, number]; minor_radius?: number; axes?: boolean; construction?: boolean; connect?: boolean; sketch?: string };
  /** `p0`, `p1`: the centres of the round ends. */
  "sketch.slot.center_to_center": { p0: [number, number]; p1: [number, number]; width: number; construction?: boolean; connect?: boolean; sketch?: string };
  /** `p0`, `p1`: the slot's overall ends. */
  "sketch.slot.overall": { p0: [number, number]; p1: [number, number]; width: number; construction?: boolean; connect?: boolean; sketch?: string };
  /** `center`: the slot's middle; `end`: the centre of one round end. */
  "sketch.slot.center_point": { center: [number, number]; end: [number, number]; width: number; construction?: boolean; connect?: boolean; sketch?: string };
  /** `mid`: the line's middle ([x, y], a point id or a snap); `end`: one end. */
  "sketch.line.midpoint": { mid: PointRef; end: [number, number]; construction?: boolean; sketch?: string };
  /** `start`: the end point of a line or arc; `end`: [x, y] or a point the arc ends on; `curve`: the curve to leave
   *  (default: the drawn line or arc that ends at `start`). */
  "sketch.arc.tangent": { start: string; end: PointRef; curve?: string; construction?: boolean; sketch?: string };
  /** `point`: [x, y], or a snap that holds the point there: "mid:<line>", "on:<curve>:x,y" or "x:<a>+<b>:x,y". */
  "sketch.point": { point: [number, number] | string; connect?: boolean; sketch?: string };
  /** The 3D drawing commands (upstream sketch_3d.rs): world points [x, y, z] in mm, in a sketch with 3D on. */
  "sketch.point3d": { point: [number, number, number]; sketch?: string };
  "sketch.line3d": { points: [number, number, number][]; sketch?: string };
  "sketch.arc3d": { start: [number, number, number]; through: [number, number, number]; end: [number, number, number]; sketch?: string };
  "sketch.spline3d": { points: [number, number, number][]; sketch?: string };
  "sketch.spline3d.control_point": { points: [number, number, number][]; sketch?: string };
  /** Upstream sketch.options: `sketch_3d` lets drawing leave the plane; `grid` shows the sketch's grid and
   *  `slice` cuts away the model in front of its plane, while it is open. */
  "sketch.options": { sketch_3d?: boolean; grid?: boolean; slice?: boolean; sketch?: string };
  /** A line, or 2 to 200 points each lined up with the first. On every constraint with `if_redundant`: "refuse" turns away
   *  one the sketch already determines, which is otherwise kept and named redundant. */
  "sketch.constraint.horizontal_vertical": { line?: string; points?: AlignPoint[]; mode?: "horizontal" | "vertical"; if_redundant?: "refuse"; sketch?: string };
  /** `a`, `b`: points, curves, or a line's middle as {midpoint: <line>} (a point tied there stands for it). */
  "sketch.constraint.coincident": { a: AlignPoint | ModelOperandRef | { midpoint: { edge: EntityRef } }; b: AlignPoint | ModelOperandRef | { midpoint: { edge: EntityRef } }; if_redundant?: "refuse"; sketch?: string };
  "sketch.constraint.tangent": { a: Operand; b: Operand; if_redundant?: "refuse"; sketch?: string };
  "sketch.constraint.equal": { a: Operand; b: Operand; if_redundant?: "refuse"; sketch?: string } | { curves: string[]; if_redundant?: "refuse"; sketch?: string };
  /** The lines of a closed chain made a regular polygon: equal sides, every corner on one new construction circle. */
  "sketch.constraint.polygon": { lines: string[]; sketch?: string };
  /** Infer the constraints the drawing nearly has, then dimension it until nothing is left free (upstream run_auto):
   *  `tolerance` mm (default 0.01), `angle_tolerance` degrees (default 1), `dimensions` (default true), `datum` the
   *  point positions are measured from (default the origin). */
  "sketch.auto_constrain": { tolerance?: number; angle_tolerance?: number; dimensions?: boolean; datum?: string; sketch?: string };
  "sketch.constraint.parallel": { a: Operand; b: Operand; if_redundant?: "refuse"; sketch?: string };
  "sketch.constraint.perpendicular": { a: Operand; b: Operand; if_redundant?: "refuse"; sketch?: string };
  "sketch.constraint.concentric": { a: Operand; b: Operand; if_redundant?: "refuse"; sketch?: string };
  "sketch.constraint.collinear": { a: Operand; b: Operand; if_redundant?: "refuse"; sketch?: string };
  "sketch.constraint.curvature": { a: string; b: string; if_redundant?: "refuse"; sketch?: string };
  "sketch.constraint.midpoint": { point: Operand; line: Operand; if_redundant?: "refuse"; sketch?: string } | { a: Operand; b: Operand; if_redundant?: "refuse"; sketch?: string };
  "sketch.constraint.fix": { entity?: string; entities?: string[]; fixed?: boolean; sketch?: string };
  /** `a`, `b`: two points or two curves; `line`: the symmetry line, or `point` (also a point id as `line`). */
  "sketch.constraint.symmetry": { a: Operand; b: Operand; line?: Operand; point?: Operand; sketch?: string };
  "sketch.dimension": { entities: Operand[]; type?: "auto" | "distance" | "horizontal" | "vertical" | "distance_x" | "distance_y" | "offset" | "aligned" | "length" | "radius" | "diameter" | "angle" | "arc_length"; orientation?: "horizontal" | "vertical" | "aligned"; value?: Expr; text_at?: [number, number]; driven?: boolean; scale_sketch?: boolean; scale_about_origin?: boolean; reading?: "direct" | "supplement"; if_redundant?: "driven" | "refuse"; far?: Operand[]; sketch?: string };
  "sketch.draw.dimensioned": { command: "sketch.line" | "sketch.line.midpoint" | "sketch.rectangle.two_point" | "sketch.rectangle.center" | "sketch.rectangle.three_point" | "sketch.circle.center" | "sketch.circle.two_point" | "sketch.circle.three_point" | "sketch.arc.center_point" | "sketch.slot.center_to_center" | "sketch.slot.overall" | "sketch.slot.center_point" | "sketch.polygon.inscribed" | "sketch.polygon.circumscribed" | "sketch.polygon.edge" | "sketch.ellipse"; params: Record<string, unknown>; dimensions: Record<string, number>; sketch?: string };
  "sketch.construction": { curves: string[]; value?: boolean; sketch?: string };
  /** `constraint`: a dimension's id; `driven`: true makes it a reference, false drives the sketch at the value it
   *  measures now (default: the other one), or at `value`. `sketch`: the open sketch, or with none open a finished one,
   *  which is changed as one step without opening it. */
  "sketch.toggle_driven": { constraint: string; driven?: boolean; value?: Expr; sketch?: string };
  "sketch.delete": { entities: string[]; sketch?: string };
  /** `entity`: a point (id or `<curve>.start|end|center`) or a curve; `from`: where it was grabbed; `with`: the rest of a
   *  selection, moved with it as one; `constraint`: the snap it let go on (upstream drag_end's), a sketch.constraint.*
   *  command and its params (both required), added after the drag in the same step, or dropped (the reply's
   *  `dragged.snap.error`) when the sketch cannot take it; `dragged.snap.constraints` lists what it added. */
  "sketch.drag": { entity: string; from?: [number, number]; to: [number, number]; with?: string[]; constraint?: { command: string; params: Record<string, unknown> } | null; sketch?: string };
  /** `at`: a place on the piece of `curve` to remove (between the nearest crossings around it). */
  "sketch.trim": { curve: string; at: [number, number]; sketch?: string };
  /** `points`: a path drawn across the sketch (2 to 2000 [x, y]); every piece it crosses is trimmed as sketch.trim at that
   *  crossing, in the order the path crosses them, in one step. */
  "sketch.trim.path": { points: [number, number][]; sketch?: string };
  /** `at`: break at the crossings around it; or `points` projected onto the curve. */
  "sketch.break": { curve: string; at?: [number, number]; points?: [number, number][]; sketch?: string };
  /** One curve: `curve` (a line or arc) and `at`, near the end to grow: a line runs on to the nearest curve, or 50 mm
   *  into empty space; an arc grows along its circle, closing into a whole circle when nothing stops it. Or two:
   *  `curves`, grown until they meet and joined there, with `at` one point per curve (the end to grow; default the end
   *  nearest the meeting point). The reply's `moved` names the point at the stop. */
  "sketch.extend": { curve: string; at: [number, number]; sketch?: string } | { curves: [string, string]; at?: [[number, number], [number, number]]; sketch?: string };
  /** A corner of two lines: `point`, `a` and `b`, or `points` (each a point id, {point} or {a, b}), rounded alike. */
  "sketch.fillet": CornerParams & { radius: number; at?: [number, number] };
  "sketch.chamfer.equal_distance": CornerParams & { distance: number };
  /** `distance` along the corner's first line, `distance2` along the second. */
  "sketch.chamfer.two_distance": CornerParams & { distance: number; distance2: number };
  /** `distance` along the corner's first line; `angle` in degrees from it. */
  "sketch.chamfer.distance_angle": CornerParams & { distance: number; angle: number };
  /** `entities` mirrored about `line` (a line id), each copied point held symmetric to its original. */
  "sketch.mirror": { entities: string[]; line: string; sketch?: string };
  /** Turn by `angle` degrees about `center` ([x, y] or a point id; the origin by default), then move by `translate`;
   *  `copy` adds the moved copies instead. */
  "sketch.move": { entities: string[]; translate?: [number, number]; angle?: number; center?: [number, number] | string; z?: number; copy?: boolean; rotate_constraints?: boolean; spatial?: { center?: Vec3; rotation?: Vec3; translate?: Vec3 }; sketch?: string };
  /** A 2-point rectangle with its four corners filleted alike (`radius` below half the shorter side). */
  "sketch.rectangle.rounded": { p0: [number, number]; p1: [number, number]; radius: number; construction?: boolean; connect?: boolean; sketch?: string };
  /** `refs`: what to project (links.ts LinkRef): "origin", "X"|"Y"|"Z" or {axis}, {plane: XY|XZ|YZ}, {edge|face|vertex:
   *  {step, role}}, {body: {step}} (its outline), {sketch, curve} or {sketch, point} of an earlier sketch. Linked and
   *  fixed unless `projection_link: false`; `construction` makes the curves construction geometry. */
  "sketch.project": { refs: unknown[]; projection_link?: boolean; construction?: boolean; frozen?: boolean; outline?: boolean; sketch?: string };
  /** `refs`: {body}, {face}, {edge} or {sketch, curve}: where they cross the sketch plane, as curves or points. */
  "sketch.intersect": { refs: unknown[]; projection_link?: boolean; construction?: boolean; sketch?: string };
  /** `refs`: as Project; an edge or curve must lie in the sketch plane (3D curves are not ported). */
  "sketch.include_3d": { refs: unknown[]; construction?: boolean; sketch?: string };
  /** `link`: a link id (`j1`), or `entities`: linked curves or points; their links' geometry becomes normal geometry. */
  "sketch.break_link": { link?: string; entities?: string[]; sketch?: string };
  /** Associative copies of `entities` (curve and point ids) in rows along `dir` or the line `direction` (default sketch x)
   *  and, with `count2`, along `dir2` or `direction2` (default square to the first): `count` and `count2` instances (the
   *  original included, 500 at most in all), `spacing` and `spacing2` apart (signed; spacing2 defaults to spacing);
   *  `alignment` left|center|right places the copies before, around or after the original (default right); `reversed`
   *  flips the direction. With `pattern`, the existing pattern is edited: omitted values keep the pattern's, the copies
   *  that keep their slot keep their ids. The reply names the `pattern`. */
  "sketch.pattern.rectangular": {
    entities?: string[]; pattern?: string; count?: number; spacing?: number; count2?: number; spacing2?: number;
    dir?: [number, number]; dir2?: [number, number] | null; direction?: string | null; direction2?: string | null;
    alignment?: "left" | "center" | "right"; alignment2?: "left" | "center" | "right"; reversed?: boolean; reversed2?: boolean; sketch?: string;
  };
  /** Associative copies of `entities` turned about `center` (a point id, or [x, y] where a new point is placed): `count`
   *  instances (the original included, 500 at most) over `angle` degrees (default 360: a full turn spaces them
   *  angle/count apart, a partial one angle/(count−1)); `alignment` and `reversed` as for the rectangular pattern. With
   *  `pattern`, an edit as there. The reply names the `pattern` and its `center` point. */
  "sketch.pattern.circular": {
    entities?: string[]; pattern?: string; center?: [number, number] | string; count?: number; angle?: number;
    alignment?: "left" | "center" | "right"; reversed?: boolean; sketch?: string;
  };
  /** Copies of `curves` at `distance` mm (positive: left of the chain, or toward `side`), the connected chain each is in
   *  unless `chain: false`; `symmetric` or `distance2` add the other side; `flip` reverses the primary side. Each side is
   *  driven by an offset dimension, listed in the reply's `sides`; `construction` makes the copies construction geometry. */
  "sketch.offset": { curves: string[]; distance: number; side?: [number, number]; chain?: boolean; direction?: "one_side" | "symmetric"; symmetric?: boolean; distance2?: number; flip?: boolean; instances?: number; construction?: boolean; sketch?: string };
  /** An SVG drawing's curves into the open sketch (upstream sketch.insert_svg; src/sketch/drawing.ts): `text` the file's
   *  text (`path` is refused: the core reads no files); sized by `width`, else `height`, else `scale` (the drawn geometry's
   *  box, or with `size_from: "viewbox"` the sheet's), turned by `angle` degrees about the file's origin (or with
   *  `align: "center"` its middle), placed at `at`; its pixels read at `dpi`; ends within `tolerance` mm joined; runs of
   *  lines followed within `simplify` mm; every point it adds fixed with `fixed`. With no sketch open it goes into a new
   *  sketch on `plane` (default XY) called `name`, made in the same undo step (cadops.ts insertDrawing). */
  "sketch.insert_svg": {
    text: string; path?: null; at?: [number, number]; scale?: number; width?: number; height?: number; dpi?: number; size_from?: "geometry" | "viewbox";
    angle?: number; align?: "origin" | "center"; tolerance?: number; simplify?: number; fixed?: boolean; plane?: unknown; name?: string; sketch?: string;
  };
  /** A DXF drawing's entities into the open sketch (upstream sketch.insert_dxf; src/sketch/dxfRead.ts): `text` the file's
   *  text, or a binary DXF's bytes in base64 (`path` is refused: the core reads no files); its units by `$INSUNITS`,
   *  blocks expanded; placed, joined, simplified and fixed as sketch.insert_svg is, with no `dpi` and no sheet (a DXF has
   *  neither). With no sketch open it goes into a new sketch on `plane` called `name`, in the same undo step. */
  "sketch.insert_dxf": {
    text: string; path?: null; at?: [number, number]; scale?: number; width?: number; height?: number; dpi?: null; size_from?: "geometry";
    angle?: number; align?: "origin" | "center"; tolerance?: number; simplify?: number; fixed?: boolean; plane?: unknown; name?: string; sketch?: string;
  };
  /** NuoCAD's own (src/sketch/insertGeometry.ts): points, curves and geometric constraints into the open sketch in one
   *  step, under the ids given. */
  "sketch.insert_geometry": InsertGeometryParams;
}

/** What a live preview built: the draft's result and the design as it would be, never an entry. */
export interface Preview {
  readonly result: OpResult;
  readonly bodies: readonly DisplayBody[];
  readonly sketches: readonly SketchView[];
  readonly planes: readonly PlaneView[];
  readonly axes: readonly AxisView[];
  readonly points: readonly PointView[];
  /** Where each component shows as the preview leaves it (displayPlacements). */
  readonly placements: DisplayPlacements;
  /** The other steps that build now and would fail, if any. */
  readonly broken?: readonly FailedFeature[];
  /** Of a mirror that makes new bodies: whether an image touches or overlaps the body it was made from (upstream
   *  mirror_meets), which the Mirror dialog starts its Operation from. */
  readonly mirrorMeets?: boolean;
}

/** Where a UI draws each component's geometry (step A1): its bodies once per place in the world, its sketches once, at
 *  the active placement for the active component and at the first for the others. A component absent from `bodies`
 *  shows at the identity (the design itself, or a component placed nowhere). */
export interface DisplayPlacements {
  readonly bodies: ReadonlyMap<string, readonly Mat34[]>;
  readonly sketches: ReadonlyMap<string, Mat34>;
  /** Each component's first placement in the design's order (componentWorld), which references are read through. */
  readonly first: ReadonlyMap<string, Mat34>;
}

export type OperationStatus =
  | { readonly status: "committed"; readonly revision: number; readonly result?: OpResult }
  | { readonly status: "unknown" };

/** spec/cad-api.ts HistoryEntry: one line per log entry, as a Conflict's changelog lists them. */
export type HistoryEntry =
  | { readonly revision: number; readonly kind: "op"; readonly stepId: string; readonly command: string; readonly intent: string; readonly component?: string }
  | { readonly revision: number; readonly kind: "amend" | "retract"; readonly stepId: string; readonly intent: string }
  | { readonly revision: number; readonly kind: "resolution"; readonly conflictKey: string; readonly intent: string }
  | { readonly revision: number; readonly kind: "head"; readonly to: number; readonly intent: string }
  | { readonly revision: number; readonly kind: "requirement"; readonly stepId: string; readonly check: string | null; readonly intent: string };

/** A log entry as get_history lists it: HistoryEntry with where it sits (its index, whether it is on the effective path,
 *  root to head), when, under which operationId, the unit it belongs to, and an owned step's owner and local name. */
export type HistoryLine = HistoryEntry & {
  readonly index: number;
  readonly at: string;
  readonly operationId: string;
  readonly onPath: boolean;
  readonly unit?: string;
  readonly owner?: string;
  readonly local?: string;
};

/** A change Undo would take back or Redo bring back next (the app bar's tooltips name it, upstream a9de4af40e): the log
 *  entry the head is on, or the one a redo moves it to (a change of several entries: its last), and the command of the
 *  step it makes, amends or retracts (null for a resolution). */
export interface HistoryStepView {
  readonly kind: "op" | "amend" | "retract" | "resolution";
  readonly command: string | null;
  readonly intent: string;
}

/** The most entries one history read lists. */
export const MAX_HISTORY = 500;

type Edit<C extends SketchEditCommand> = (params: SketchEditParams[C], meta: Meta) => Result<OpResult>;

export interface CadOps {
  readonly sketch: {
    create(params: { plane: unknown; name?: string; flip?: boolean | "x" | "y"; project_edges?: boolean }, meta: Meta): Result<OpResult>;
    rectangleTwoPoint: Edit<"sketch.rectangle.two_point">;
    line: Edit<"sketch.line">;
    circleCenter: Edit<"sketch.circle.center">;
    arcThreePoint: Edit<"sketch.arc.three_point">;
    arcCenterPoint: Edit<"sketch.arc.center_point">;
    rectangleCenter: Edit<"sketch.rectangle.center">;
    rectangleThreePoint: Edit<"sketch.rectangle.three_point">;
    circleTwoPoint: Edit<"sketch.circle.two_point">;
    circleThreePoint: Edit<"sketch.circle.three_point">;
    polygonInscribed: Edit<"sketch.polygon.inscribed">;
    polygonCircumscribed: Edit<"sketch.polygon.circumscribed">;
    polygonEdge: Edit<"sketch.polygon.edge">;
    splineFitPoint: Edit<"sketch.spline.fit_point">;
    splineControlPoint: Edit<"sketch.spline.control_point">;
    ellipse: Edit<"sketch.ellipse">;
    slotCenterToCenter: Edit<"sketch.slot.center_to_center">;
    slotOverall: Edit<"sketch.slot.overall">;
    slotCenterPoint: Edit<"sketch.slot.center_point">;
    lineMidpoint: Edit<"sketch.line.midpoint">;
    arcTangent: Edit<"sketch.arc.tangent">;
    point: Edit<"sketch.point">;
    point3d: Edit<"sketch.point3d">;
    line3d: Edit<"sketch.line3d">;
    arc3d: Edit<"sketch.arc3d">;
    spline3d: Edit<"sketch.spline3d">;
    spline3dControlPoint: Edit<"sketch.spline3d.control_point">;
    options: Edit<"sketch.options">;
    create3d(params: { name?: string }, meta: Meta): Result<OpResult>;
    constraintHorizontalVertical: Edit<"sketch.constraint.horizontal_vertical">;
    constraintCoincident: Edit<"sketch.constraint.coincident">;
    constraintTangent: Edit<"sketch.constraint.tangent">;
    constraintEqual: Edit<"sketch.constraint.equal">;
    constraintPolygon: Edit<"sketch.constraint.polygon">;
    autoConstrain: Edit<"sketch.auto_constrain">;
    constraintParallel: Edit<"sketch.constraint.parallel">;
    constraintPerpendicular: Edit<"sketch.constraint.perpendicular">;
    constraintConcentric: Edit<"sketch.constraint.concentric">;
    constraintCollinear: Edit<"sketch.constraint.collinear">;
    constraintCurvature: Edit<"sketch.constraint.curvature">;
    constraintMidpoint: Edit<"sketch.constraint.midpoint">;
    constraintFix: Edit<"sketch.constraint.fix">;
    constraintSymmetry: Edit<"sketch.constraint.symmetry">;
    dimension: Edit<"sketch.dimension">;
    drawDimensioned: Edit<"sketch.draw.dimensioned">;
    construction: Edit<"sketch.construction">;
    toggleDriven: Edit<"sketch.toggle_driven">;
    delete: Edit<"sketch.delete">;
    drag: Edit<"sketch.drag">;
    trim: Edit<"sketch.trim">;
    trimPath: Edit<"sketch.trim.path">;
    break: Edit<"sketch.break">;
    extend: (params: SketchEditParams["sketch.extend"], meta: Meta) => Result<OpResult & { readonly moved?: string }>;
    fillet: Edit<"sketch.fillet">;
    chamferEqualDistance: Edit<"sketch.chamfer.equal_distance">;
    chamferTwoDistance: Edit<"sketch.chamfer.two_distance">;
    chamferDistanceAngle: Edit<"sketch.chamfer.distance_angle">;
    rectangleRounded: Edit<"sketch.rectangle.rounded">;
    mirror: Edit<"sketch.mirror">;
    move: Edit<"sketch.move">;
    project: Edit<"sketch.project">;
    intersect: Edit<"sketch.intersect">;
    include3d: Edit<"sketch.include_3d">;
    breakLink: Edit<"sketch.break_link">;
    redefine(params: { sketch: string; plane: unknown; flip?: boolean | "x" | "y" }, meta: Meta): Result<OpResult>;
    patternRectangular: Edit<"sketch.pattern.rectangular">;
    patternCircular: Edit<"sketch.pattern.circular">;
    offset: Edit<"sketch.offset">;
    insertSvg: Edit<"sketch.insert_svg">;
    insertDxf: Edit<"sketch.insert_dxf">;
    insertGeometry: Edit<"sketch.insert_geometry">;
    /** sketch.drawing_bounds, a read (src/ops/commands/sketch.drawing_bounds.ts): an SVG drawing's box, its sheet and its
     *  edges, before it is inserted. */
    drawingBounds(params: DrawingBoundsParams): Result<DrawingBounds>;
    finish(params: { sketch?: string }, meta: Meta): Result<OpResult>;
    /** sketch.export_dxf, a read (dxfops.ts): the sketch as DXF text, no log entry. */
    exportDxf(params: ExportDxfParams): Result<DxfExportResult>;
    cancel(params: Record<string, never>, meta: Meta): Result<OpResult>;
    edit(params: { sketch: string }, meta: Meta): Result<OpResult>;
    /** Upstream sketch.inspect, a read: the sketch's solve, its degrees of freedom and redundancy, and per curve and point
     *  whether the constraints determine it (src/sketch/inspect.ts). */
    inspect(params: { sketch?: string }): Result<SketchInspected>;
    /** Upstream sketch.solve, a read for agents: the solver's status and degrees of freedom. */
    solve(params: { sketch?: string }): Result<SketchSolved>;
    /** NuoCAD's own sketch.sweep, a read (src/ops/commands/sketch.sweep.ts): drives one driving dimension through a range on a copy to find where a planar linkage solves or locks. */
    sweep(params: SketchSweepParams): Result<SketchSwept>;
    /** NuoCAD's own sketch.solver_report, a read (src/ops/commands/sketch.solver_report.ts): the file of the solver's last crash. */
    solverReport(params?: { path?: null }): Result<SolverReport>;
    /** NuoCAD's own sketch.picture, a read (src/ops/commands/sketch.picture.ts): one sketch plane drawn at a known mm per pixel. */
    picture(params?: SketchPictureParams): Result<SketchPictureResult>;
  };
  readonly solid: {
    extrude(params: ExtrudeParams, meta: Meta): Result<OpResult>;
    fillet(params: { edges: EntityRef[] | { all: string }; radius: Expr }, meta: Meta): Result<OpResult>;
    chamfer(params: SolidChamferParams, meta: Meta): Result<OpResult>;
    shell(params: SolidShellParams, meta: Meta): Result<OpResult>;
    splitBody(params: SolidSplitBodyParams, meta: Meta): Result<OpResult>;
    hole(params: HoleParams, meta: Meta): Result<OpResult>;
  };
  readonly inspect: {
    /** count_only answers { body_count } alone; limit or offset page the bodies (upstream 711a833fe1). */
    measure(params: MeasureParams & { count_only: true }): Result<MeasuredCount>;
    measure(params: MeasureParams & { count_only?: false }): Result<MeasuredBodies>;
    // A flag known only at run time: either answer.
    measure(params: MeasureParams): Result<MeasuredBodies | MeasuredCount>;
    /** inspect.clearance, a read (src/ops/commands/inspect.clearance.ts): overlaps, near pairs and nearest neighbours. */
    clearance(params?: ClearanceParams): Result<ClearanceResult>;
    /** inspect.gap, NuoCAD's own read (src/ops/commands/inspect.gap.ts): the gap a clearance requirement measures. */
    gap(params: GapParams): Result<GapResult>;
    /** inspect.edges, NuoCAD's own read (src/ops/commands/inspect.edges.ts): how a body's edges and faces hang together. */
    edges(params: EdgesParams): Result<EdgesResult>;
    /** inspect.distance_to_body, a read (src/ops/commands/inspect.distance_to_body.ts): points to a solid's skin, signed. */
    distanceToBody(params: DistanceToBodyParams): Result<DistanceToBodyResult>;
    /** inspect.interference, a read (src/ops/commands/inspect.interference.ts): the pairs of bodies that share volume. */
    interference(params?: InterferenceParams): Result<InterferenceResult>;
    /** inspect.center_of_mass, a read (src/ops/commands/inspect.center_of_mass.ts): what bodies weigh and where they balance. */
    centerOfMass(params?: CenterOfMassParams): Result<CenterOfMassResult>;
    /** inspect.silhouette, a read (src/ops/commands/inspect.silhouette.ts): the bodies' outline from a view, run-length rows. */
    silhouette(params?: SilhouetteParams): Result<SilhouetteResult>;
    /** inspect.compare_picture, a read (src/ops/commands/inspect.compare_picture.ts): the outline against a reference picture. */
    comparePicture(params: ComparePictureParams): Result<ComparedPicture>;
    /** inspect.compare, a read (src/ops/commands/inspect.compare.ts): where two bodies differ, and by how much. */
    compare(params?: CompareParams): Result<CompareResult>;
    /** inspect.compare_designs, a read (src/ops/commands/inspect.compare_designs.ts): which bodies two designs, or two states of one, differ in. */
    compareDesigns(params: CompareDesignsParams): Result<CompareDesignsResult>;
    /** inspect.parameter_sweep, a read (src/ops/commands/inspect.parameter_sweep.ts): the design rebuilt in a copy at each value. */
    parameterSweep(params: ParameterSweepParams): Result<ParameterSweepResult>;
    /** inspect.parameter_variants, a read (the same file): named sets of parameter values side by side. */
    parameterVariants(params: ParameterVariantsParams): Result<ParameterVariantsResult>;
    /** Section Analysis (section.ts): a cut through the view by up to six planes, undone but not saved with the design. */
    section(params: Record<string, unknown>, meta: Meta): Result<OpResult>;
    /** The sections saved with the design: each call one step. `sectionShow` changes only the section on show. */
    sectionSave(params: Record<string, unknown>, meta: Meta): Result<OpResult>;
    sectionShow(params: Record<string, unknown>, meta: Meta): Result<OpResult>;
    sectionRename(params: Record<string, unknown>, meta: Meta): Result<OpResult>;
    sectionDelete(params: Record<string, unknown>, meta: Meta): Result<OpResult>;
    /** inspect.section.list and .measure, reads (src/ops/commands/inspect.section.ts). */
    sectionList(params?: Record<string, never>): Result<SectionListResult>;
    sectionMeasure(params: SectionMeasureParams): Result<SectionMeasured>;
  };
  readonly file: {
    /** file.save_mesh, a read (src/ops/commands/file.save_mesh.ts): the bodies as an STL file, no log entry. */
    saveMesh(params?: SaveMeshParams): Result<SavedMesh>;
    /** file.export_step, a read (src/ops/commands/file.export_step.ts): the bodies as a STEP file, no log entry. */
    exportStep(params?: ExportStepParams): Result<ExportedStep>;
    /** file.stl_to_step, a read (src/ops/commands/file.stl_to_step.ts): an STL asset as a STEP file of solids, no log
     *  entry, the design unchanged. */
    stlToStep(params: StlToStepParams): Result<StlToStep>;
    /** NuoCAD's own file.import_body: one body of a STEP asset (`solid`, 1-based, in the kernel's order), named `name`
     *  (default the next free BodyN), turned `up`. file.insert_step generates one per body of the file. */
    importBody(params: Record<string, unknown>, meta: Meta): Result<OpResult>;
    /** file.insert_step (src/ops/commands/file.insert_step.ts): a STEP asset's bodies in a new component, one
     *  file.import_body step per body, owned and locked by this step. */
    insertStep(params: Record<string, unknown>, meta: Meta): Result<OpResult>;
    /** NuoCAD's own file.import_mesh: one mesh of a mesh asset (`mesh`, 1-based in the file's order), imported with
     *  `units`, `gap` and `up` as a mesh body named `name`. file.insert_mesh generates one per mesh of the file. */
    importMesh(params: Record<string, unknown>, meta: Meta): Result<OpResult>;
    /** file.insert_mesh (src/ops/commands/file.insert_mesh.ts): a mesh asset's meshes as mesh bodies in a new component,
     *  one file.import_mesh step per mesh, owned and locked by this step. */
    insertMesh(params: Record<string, unknown>, meta: Meta): Result<OpResult>;
  };
  /** Canvases, reference images on planes (canvasops.ts). */
  readonly canvas: {
    insert(params: Record<string, unknown>, meta: Meta): Result<OpResult>;
    edit(params: Record<string, unknown>, meta: Meta): Result<OpResult>;
    frameSketch(params: Record<string, unknown>, meta: Meta): Result<OpResult>;
    calibrate(params: Record<string, unknown>, meta: Meta): Result<OpResult>;
    straighten(params: Record<string, unknown>, meta: Meta): Result<OpResult>;
    delete(params: Record<string, unknown>, meta: Meta): Result<OpResult>;
    toSketch(params: Record<string, unknown>, meta: Meta): Result<OpResult>;
    /** Upstream canvas.decal: an opaque image on a body's flat face, landed as a canvas.insert step on it. */
    decal(params: Record<string, unknown>, meta: Meta): Result<OpResult>;
  };
  /** Upstream selection.delete, the canvases part (selectionops.ts). */
  readonly selection: {
    delete(params: Record<string, unknown>, meta: Meta): Result<OpResult>;
  };
  /** Design properties (metadata.ts): document.metadata.set and document.metadata.remove, each one step; the read is the
   *  registry's document.metadata (src/ops/commands/document.metadata.ts). */
  readonly document: {
    /** document.metadata, a read (src/ops/commands/document.metadata.ts): the metadata object and the properties. */
    metadata(params?: Record<string, never>): Result<{ metadata: Metadata; properties: Record<string, string | null> }>;
    metadataSet(params: Record<string, unknown>, meta: Meta): Result<OpResult>;
    metadataRemove(params: Record<string, unknown>, meta: Meta): Result<OpResult>;
  };
  /** Requirements (requirements.ts, NuoCAD's own): each a step that builds nothing, evaluated after every replay. */
  readonly requirement: {
    clearance(params: Record<string, unknown>, meta: Meta): Result<OpResult>;
    noOverlap(params: Record<string, unknown>, meta: Meta): Result<OpResult>;
    rationale(params: Record<string, unknown>, meta: Meta): Result<OpResult>;
    /** requirement.list, a read (src/ops/commands/requirement.list.ts). */
    list(params?: Record<string, unknown>): Result<unknown>;
  };
  /** Upstream assembly.intended_contact.* (#32248; requirements.ts): pairs saved as touching or overlapping by design. */
  readonly assembly: {
    intendedContactAdd(params: Record<string, unknown>, meta: Meta): Result<OpResult>;
    intendedContactRemove(params: Record<string, unknown>, meta: Meta): Result<OpResult>;
    /** assembly.intended_contact.list, a read (src/ops/commands/assembly.intended_contact.list.ts). */
    intendedContactList(params?: Record<string, never>): Result<unknown>;
    /** assembly.bom, a read (src/ops/commands/assembly.bom.ts; bom.ts): the bill of materials of the design or a component. */
    bom(params?: Record<string, unknown>): Result<unknown>;
  };
  /** The design's parameters (parameters.ts; step P1 of the extensions plan): each change one step, design-wide; the reads
   *  are the registry's (src/ops/commands/parameters.ts). */
  readonly parameters: {
    add(params: Record<string, unknown>, meta: Meta): Result<OpResult>;
    change(params: Record<string, unknown>, meta: Meta): Result<OpResult>;
    rename(params: Record<string, unknown>, meta: Meta): Result<OpResult>;
    delete(params: Record<string, unknown>, meta: Meta): Result<OpResult>;
    favorite(params: Record<string, unknown>, meta: Meta): Result<OpResult>;
    move(params: Record<string, unknown>, meta: Meta): Result<OpResult>;
    comment(params: Record<string, unknown>, meta: Meta): Result<OpResult>;
    groupCreate(params: Record<string, unknown>, meta: Meta): Result<OpResult>;
    groupRename(params: Record<string, unknown>, meta: Meta): Result<OpResult>;
    groupDelete(params: Record<string, unknown>, meta: Meta): Result<OpResult>;
    groupAssign(params: Record<string, unknown>, meta: Meta): Result<OpResult>;
    nameDriven(params: Record<string, unknown>, meta: Meta): Result<OpResult>;
    import(params: Record<string, unknown>, meta: Meta): Result<OpResult>;
    list(params?: Record<string, unknown>): Result<unknown>;
    users(params: { name: string }): Result<unknown>;
    graph(params?: Record<string, never>): Result<unknown>;
    export(params?: Record<string, unknown>): Result<unknown>;
    complete(params?: Record<string, unknown>): Result<unknown>;
    preview(changes: Record<string, unknown>): Result<Preview>;
  };
  /** expr.evaluate, a read (src/ops/commands/parameters.ts). */
  readonly expr: {
    evaluate(params: { expression: string; unit?: string | null; kind?: string | null }): Result<unknown>;
  };
  /** Appearances (appearance.ts; the extensions plan's "Appearances"): assign, paste and replace are property steps, the
   *  rest reads (src/ops/commands/appearance.ts). */
  readonly appearance: {
    assign(params: Record<string, unknown>, meta: Meta): Result<OpResult>;
    paste(params: Record<string, unknown>, meta: Meta): Result<OpResult>;
    replace(params: Record<string, unknown>, meta: Meta): Result<OpResult>;
    copy(params: Record<string, unknown>): Result<unknown>;
    pickUp(params?: Record<string, unknown>): Result<unknown>;
    chain(params: Record<string, unknown>): Result<unknown>;
    list(params?: Record<string, unknown>): Result<unknown>;
    library(params?: Record<string, never>): Result<unknown>;
    paint(params: Record<string, unknown>): Result<unknown>;
    favorite(params: Record<string, unknown>): Result<unknown>;
  };
  /** Physical materials (materials.ts; the extensions plan's "Materials of bodies"): create, edit, delete and assign are
   *  property steps, the rest reads (src/ops/commands/material.ts). */
  readonly material: {
    create(params: Record<string, unknown>, meta: Meta): Result<OpResult>;
    edit(params: Record<string, unknown>, meta: Meta): Result<OpResult>;
    delete(params: Record<string, unknown>, meta: Meta): Result<OpResult>;
    assign(params: Record<string, unknown>, meta: Meta): Result<OpResult>;
    list(params?: Record<string, never>): Result<unknown>;
    inspect(params: Record<string, unknown>): Result<unknown>;
    propertiesValidate(params: Record<string, unknown>): Result<unknown>;
    propertiesDirectional(params: Record<string, unknown>): Result<unknown>;
  };
  readonly body: {
    /** body.mass, a property step: bodies left out of the mass, counted again, or a body given its own. */
    mass(params: Record<string, unknown>, meta: Meta): Result<OpResult>;
  };
  /** Construction planes (constructplane.ts): upstream construct.plane.offset and construct.plane.at_angle; and the axes,
   *  points and other planes of construct.ts. */
  readonly construct: ConstructMethods<(params: Record<string, unknown>, meta: Meta) => Result<OpResult>> & {
    planeOffset(params: PlaneOffsetParams, meta: Meta): Result<OpResult>;
    planeAtAngle(params: PlaneAtAngleParams, meta: Meta): Result<OpResult>;
  };
  /** Component tree commands (C1; components.ts, commands/component.list.ts, commands/component.properties.ts). */
  readonly component: {
    create(params: Record<string, unknown>, meta: Meta): Result<OpResult>;
    activate(params: Record<string, unknown>, meta: Meta): Result<OpResult>;
    activateParent(params: Record<string, unknown>, meta: Meta): Result<OpResult>;
    list(params?: ComponentListParams): Result<ComponentListResult>;
    rename(params: Record<string, unknown>, meta: Meta): Result<OpResult>;
    delete(params: Record<string, unknown>, meta: Meta): Result<OpResult>;
    fromBodies(params: Record<string, unknown>, meta: Meta): Result<OpResult>;
    moveFeatures(params: Record<string, unknown>, meta: Meta): Result<OpResult>;
    moveBodies(params: Record<string, unknown>, meta: Meta): Result<OpResult>;
    properties(params?: ComponentPropertiesParams): Result<ComponentPropertiesResult>;
    pasteNew(params: Record<string, unknown>, meta: Meta): Result<OpResult>;
    mirror(params: Record<string, unknown>, meta: Meta): Result<OpResult>;
    mirrorBody(params: Record<string, unknown>, meta: Meta): Result<OpResult>;
    physicalOverride(params: Record<string, unknown>, meta: Meta): Result<OpResult>;
  };
  /** Occurrence commands (step A1; occurrences.ts, commands/occurrence.properties.ts). */
  readonly occurrence: {
    copy(params: Record<string, unknown>, meta: Meta): Result<OpResult>;
    move(params: Record<string, unknown>, meta: Meta): Result<OpResult>;
    ground(params: Record<string, unknown>, meta: Meta): Result<OpResult>;
    reparent(params: Record<string, unknown>, meta: Meta): Result<OpResult>;
    properties(params: OccurrencePropertiesParams): Result<OccurrencePropertiesResult>;
  };
  execute(id: string, params: Record<string, unknown>, meta: Meta): Result<OpResult>;
  /** A read-only command of the registry (src/ops/commands/) by id: validated, its references resolved, never an entry. */
  read(id: string, params?: unknown): Result<unknown>;
  /** `current_names`: the names of bodies, and of a fillet's or chamfer's edges, in `params` are the ones they have now.
   *  Without it a name the step recorded keeps the body or edge it recorded, also after another took the name (the result
   *  warns of it). */
  amend(stepId: string, params: Record<string, unknown>, meta: Meta, options?: AmendOptions): Result<OpResult>;
  /** `weaken`: why a requirement that is not met is retracted (requirements.ts); refused without it. */
  retract(stepId: string, meta: Meta, weaken?: { reason: string }): Result<OpResult>;
  resolve(conflictKey: string, choice: ResolutionChoice, meta: Meta): Result<OpResult>;
  undo(meta: Meta): Result<OpResult>;
  redo(meta: Meta): Result<OpResult>;
  getState(): State;
  getOperation(operationId: string): OperationStatus;
  listCommands(): readonly { id: string; method: string; toolName: string }[];
}

export interface AmendOptions {
  readonly current_names?: boolean;
}

/** The keys a step names bodies under, whose makers `decided` records under the same key. */
const BODY_KEYS = ["targets", "tools", "bodies", "target", "body", "with", "tool", "tool_bodies", "up_to", "a", "b"] as const;
/** The commands with an operation that make a body of their own when it is absent, as with "new". */
const NEW_BY_DEFAULT: ReadonlySet<string> = new Set(["solid.extrude", "solid.pipe", "solid.sweep", "solid.coil", ...WALL_COMMANDS, "solid.revolve", "solid.loft", "surface.thicken", ...PRIMITIVES]);

/** The commands this pilot implements, with the keys each accepts (anything else is BadParams: a dropped key
 *  would change the design silently). */
const KEYS = {
  "sketch.create": ["plane", "name", "flip", "project_edges"],
  "sketch.create3d": ["name"],
  ...SKETCH_EDIT_KEYS,
  "sketch.redefine": ["sketch", "plane", "flip"],
  ...PLANE_KEYS,
  ...DATUM_KEYS,
  "construct.plane": ["refs", "with"],
  "construct.axis": ["refs", "with"],
  "construct.point": ["refs", "with"],
  "sketch.finish": ["sketch"],
  "sketch.cancel": [],
  "sketch.edit": ["sketch"],
  "sketch.inspect": ["sketch"],
  "sketch.solve": ["sketch"],
  "solid.extrude": ["sketch", "distance", "extent", "direction", "through_all", "to", "to_offset", "distance2", "through_all2", "taper", "taper2", "profiles", "name", "operation", "targets", "target_features", "touching", "all_bodies_touched"],
  "solid.fillet": FILLET_KEYS,
  "solid.chamfer": ["edges", "distance", "distance2", "angle", "flip", "tangent_chain", "corner"],
  "solid.combine": ["target", "tools", "tool_features", "operation", "keep_tools"],
  "solid.remove": ["bodies", "body_features"],
  "solid.move": ["bodies", "body_features", "translate", "axis", "angle", "origin", "about", "matrix", "tolerance", "copy", "name"],
  "solid.mirror": ["bodies", "plane", "combine", "name"],
  ...SOLID_PATTERN_KEYS,
  "solid.emboss": ["sketch", "profiles", "depth", "mode", "targets", "target_features", "face", "offset_x", "offset_y", "angle"],
  "solid.hole": [
    "position", "from_position", "sketch", "points", "flip", "single", "direction",
    "diameter", "clearance", "fit", "head", "head_gap", "depth", "to", "type",
    "tip_angle", "cb_diameter", "cb_depth", "cs_diameter", "cs_angle", "head_clearance",
    "thread", "series", "hand", "thread_class", "thread_depth", "modeled", "targets",
  ],
  "solid.pipe": ["path_sketch", "path", "diameter", "wall", "operation", "targets", "target_features", "name"],
  "solid.sweep": ["sketch", "profiles", "path_sketch", "path", "orientation", "twist", "operation", "targets", "target_features", "name"],
  "solid.coil": COIL_KEYS,
  "solid.rib": RIB_KEYS,
  "solid.web": RIB_KEYS,
  ...PRIMITIVE_KEYS,
  "solid.thread": THREAD_KEYS,
  "solid.shell": SHELL_KEYS,
  "solid.split_body": SPLIT_BODY_KEYS,
  "solid.split_piece": SPLIT_PIECE_KEYS,
  // NuoCAD's own (upstream has no engrave; guide §4): no overlay entry, its schema in src/ops/own-commands.ts.
  "solid.engrave": ["sketch", "curves", "tool", "targets", "face"],
  "solid.revolve": ["sketch", "profiles", "axis", "angle", "angle2", "direction", "convention", "to", "operation", "targets", "target_features", "touching", "name"],
  "solid.loft": ["sections", "operation", "targets", "target_features", "touching", "name"],
  "surface.extrude": ["sketch", "curves", "profiles", "distance", "extent", "direction", "name"],
  "surface.revolve": ["sketch", "curves", "profiles", "axis", "angle", "angle2", "direction", "symmetric", "faced", "whole_curves", "stays_surface", "name"],
  "surface.sweep": ["sketch", "curves", "profiles", "path_sketch", "path", "orientation", "scale", "whole_curves", "stays_surface", "name"],
  "surface.loft": ["sections", "faced", "stays_surface", "name"],
  "surface.thicken": ["bodies", "thickness", "symmetric", "operation", "targets", "target_features", "name"],
  // NuoCAD's own: one body of a STEP file, the step file.insert_step generates per body (its schema in own-commands.ts).
  "file.import_body": ["path", "solid", "name", "up", "frame", "complex_unit_factors"],
  // NuoCAD's own: one mesh of a mesh file, the step file.insert_mesh generates per mesh (its schema in own-commands.ts).
  "file.import_mesh": ["path", "mesh", "name", "units", "gap", "up"],
  "mesh.convert": ["body", "tolerance", "method", "repair"],
  "surface.stitch": ["bodies", "body_features", "tolerance", "allow_open", "stays_surface", "name"],
  "surface.unstitch": ["body", "faces", "name"],
  "surface.reverse_normal": ["body", "faces"],
  "surface.offset": ["faces", "distance", "chain", "tolerance", "stays_surface", "name"],
  "surface.patch": ["sketch", "profiles", "profiles_3d", "edges", "continuity", "points", "crown", "name"],
  "surface.trim": ["body", "plane", "tool", "curves", "keep", "with", "keep_with", "stitch", "extend"],
  "surface.untrim": ["face", "holes", "outer", "in_place", "name"],
  "surface.extend": ["edges", "distance", "mode", "angle", "up_to", "extend_target", "neighbours", "stays_surface"],
  "surface.ruled": ["edges", "distance", "mode", "angle", "direction", "face", "flip", "corners", "far", "stays_surface", "name"],
  "surface.blend": ["from", "to", "continuity", "bulge", "align", "seam", "stitch", "name"],
  "surface.boundary": ["sketch", "curves", "continuity", "crown", "samples", "u", "v", "operation", "name"],
  "surface.fillet": ["a", "b", "radius", "trim", "extend", "name"],
  "surface.chamfer": ["a", "b", "distance", "distance2", "angle", "flip", "trim", "extend", "name"],
  "surface.fair": ["body", "faces", "strength", "iterations", "keep_edges", "tolerance"],
  "surface.match": ["body", "faces", "target", "edges", "order", "keep_other_faces"],
  "inspect.measure": ["body", "count_only", "limit", "offset"],
  "sketch.export_dxf": EXPORT_DXF_KEYS,
  "edit.undo": [],
  "edit.redo": [],
  ...CANVAS_KEYS,
  "canvas.decal": DECAL_KEYS,
  "selection.delete": SELECTION_DELETE_KEYS,
  ...METADATA_KEYS,
  ...SECTION_KEYS,
  ...PARAMETER_KEYS,
  ...REQUIREMENT_KEYS,
  ...COMPONENT_KEYS,
  ...APPEARANCE_KEYS,
  ...MATERIAL_KEYS,
  "occurrence.copy": [...OCCURRENCE_KEYS["occurrence.copy"], ...OCCURRENCE_LOGGED_KEYS["occurrence.copy"]],
  "occurrence.move": OCCURRENCE_KEYS["occurrence.move"],
  "occurrence.ground": OCCURRENCE_KEYS["occurrence.ground"],
  "occurrence.reparent": OCCURRENCE_KEYS["occurrence.reparent"],
  "component.paste_new": OCCURRENCE_KEYS["component.paste_new"],
  "component.mirror": OCCURRENCE_KEYS["component.mirror"],
  // NuoCAD's own (src/ops/own-commands.ts): what component.mirror as opposite_hand records, one step per mirrored body.
  "component.mirror.body": MIRROR_BODY_KEYS,
} as const;
type KeyedCommand = keyof typeof KEYS;
/** The commands of WALL_COMMANDS there is a call for. */
type WallCommand = Extract<KeyedCommand, WallCommandId>;

/** The registry's mutating commands that build nothing: cadops runs them (execute), amending imports (step A3a). */
const LINK_STEPS: ReadonlySet<string> = new Set(["component.apply_link_update", "component.break_link"]);

/** The same commands named as the catalogue overlay names them, then the registry's reads that have no keys here (NuoCAD's
 *  own, at load: an extension's commands are listed by the runtime, src/runtime/commands.ts). */
// The registry's file-io commands are the host's to run (the MCP file tool), so the ops do not list them.
const COMMANDS: readonly { id: string; method: string; toolName: string }[] = [...Object.keys(KEYS), ...[...REGISTRY.values()].filter((d) => !(d.id in KEYS) && (d.effects === "read-only" || d.build || LINK_STEPS.has(d.id))).map((d) => d.id)].map((id) => {
  const [ns, ...rest] = id.split(".");
  return { id, method: `ops.${ns}.${rest.join("_").replace(/_([a-z0-9])/g, (_m, c: string) => c.toUpperCase())}`, toolName: id.replace(/\./g, "_") };
});

export { MODEL_RANGE_MM };
/** A stale write's Conflict lists at most this many of the latest entries (and counts the rest). */
const CHANGELOG_LIMIT = 20;
// Text an agent sends is bounded (src/log/document.ts): it is stored in the log and repeated in later results.
export { MAX_ID_CHARS, MAX_INTENT_CHARS };
/** Committed results kept for retries and get_operation. An older operationId still answers committed (without
 *  its result), and any resend of it is BadParams: the log keeps every operationId, so nothing is applied twice. */
export const COMMITTED_LIMIT = 1000;
/** Warnings one result carries; the rest are counted. */
export const WARNINGS_LIMIT = 20;
/** References one fillet may name (each edge once). */
export const MAX_FILLET_REFS = 1000;
/** The most bodies a combine's tools or an extrude's targets may name (upstream caps picks at 1000). */
export const MAX_BODY_REFS = 1000;
/** The largest turn an emboss's `angle` may give, in degrees (ten whole turns; whole turns change nothing). */
export const MAX_EMBOSS_ANGLE = 3600;

/** solid.emboss's params (upstream EMBOSS_CONTRACT; `face` a reference instead of upstream's point). */
export interface EmbossParams {
  sketch?: string;
  profiles?: "all" | (number | { curves: string[] } | { point: [number, number] })[];
  depth: number;
  mode?: "emboss" | "deboss";
  targets?: string[];
  target_features?: string[];
  face?: EntityRef;
  offset_x?: number;
  offset_y?: number;
  angle?: number;
}
/** solid.pipe's params (upstream PipeParams, crates/engine/src/schema/features.rs at b01cd951). */
export interface PipeParams {
  path_sketch: string;
  path: string[];
  diameter: number;
  wall?: number;
  operation?: "new" | "join" | "cut" | "intersect";
  targets?: string[];
  target_features?: string[];
  name?: string;
}

/** A sweep's path entry: a curve id of `path_sketch`, or a curve of another sketch (upstream PathEntry::OfSketch). */
export type SweepPathEntry = string | { sketch: string; curve: string };

/** solid.sweep's params (upstream SweepParams, crates/engine/src/schema/features.rs at b01cd951), without what is not
 *  ported yet (a face profile, a path of body edges, scale, guide rails). */
export interface SweepParams {
  sketch?: string;
  profiles?: "all" | (number | { curves: string[] } | { point: [number, number] })[];
  path_sketch: string;
  path: SweepPathEntry[] | string;
  orientation?: "perpendicular" | "parallel" | [number, number, number] | { direction: [number, number, number] } | { x: number; y: number; z: number };
  /** Degrees the profile turns about the path over its length, right-handed about the way it runs; within 4 turns. */
  twist?: number | string;
  operation?: "new" | "join" | "cut" | "intersect";
  targets?: string[];
  target_features?: string[];
  name?: string;
}

/** solid.hole's params (upstream HoleParams, crates/engine/src/schema/hole.rs at b01cd95157). */
export interface HoleParams {
  position?: readonly [number, number, number] | { x: number; y: number; z: number };
  from_position?: boolean;
  sketch?: string;
  points?: string[];
  flip?: boolean;
  single?: boolean;
  direction?: readonly [number, number, number] | { x: number; y: number; z: number };
  diameter?: Expr;
  clearance?: string;
  fit?: "close" | "normal" | "loose" | "fine" | "medium" | "coarse";
  head?: string;
  head_gap?: Expr;
  depth?: Expr;
  to?: readonly [number, number, number] | { point: readonly [number, number, number] } | { face: EntityRef } | { vertex: EntityRef };
  type?: "simple" | "drilled" | "counterbore" | "countersink";
  tip_angle?: Expr;
  cb_diameter?: Expr;
  cb_depth?: Expr;
  cs_diameter?: Expr;
  cs_angle?: Expr;
  head_clearance?: Expr;
  thread?: string;
  series?: "iso_metric_coarse" | "iso_metric_fine" | "unc" | "unf" | "bspp_g" | "bspt_r" | string;
  hand?: "right" | "left";
  thread_class?: string;
  thread_depth?: Expr;
  modeled?: boolean;
  targets?: string[];
}
/** solid.move's params (upstream MoveParams, its ported part; bodyMotion.ts says what they mean). */
export interface MoveParams {
  bodies?: string[];
  body_features?: string[];
  translate?: readonly [Expr, Expr, Expr];
  axis?: readonly [number, number, number];
  angle?: Expr;
  origin?: readonly [Expr, Expr, Expr];
  about?: { edge: EntityRef } | { face: EntityRef };
  matrix?: readonly number[] | readonly (readonly number[])[];
  tolerance?: number;
  copy?: boolean;
  name?: string;
}

/** solid.mirror's params (upstream MirrorParams, its ported part). */
export interface MirrorParams {
  bodies: string[];
  plane: string | { origin?: readonly [number, number, number]; normal: readonly [number, number, number] } | Frame | { origin: Vec3; x_dir: Vec3; y_dir: Vec3 } | { face: EntityRef };
  combine?: boolean;
  name?: string;
}

/** solid.engrave's params (NuoCAD's own command: src/ops/own-commands.ts holds its schema). */
export interface EngraveParams {
  sketch?: string;
  curves?: string[];
  tool: EngraveTool;
  targets?: string[];
  face?: EntityRef;
}
/** Points one sketch.line may chain, and entities one list param may name (upstream's 10 000). */
export const MAX_LIST = 10_000;

/** What a PilotCadOps takes besides its kernel and solver. */
export interface OpsOptions {
  /** The clock (ms since the epoch) entries are stamped with and step ids minted from; default Date.now. */
  readonly now?: () => number;
  /** The randomness of a step id, in [0, 1); default Math.random. */
  readonly random?: () => number;
  /** A replayer to share, so its memo serves several documents built from one log (a replay's prefixes). */
  readonly replayer?: Replayer;
  /** The design's assets (canvas images): a document built from a file's log gets the file's; a replay's prefixes share
   *  the open document's. Default: an empty store. */
  readonly assets?: AssetStore;
}

/** The commands the pilot implements itself. A log may also name the registry's builder steps (file.insert_step, extension
 *  steps): parse a log with loadableCommands(), not with these alone. */
export const COMMAND_IDS: ReadonlySet<string> = new Set(Object.keys(KEYS));

/**
 * Whether an extrude amend sends a default step back as the default (profiles: null, as Edit Extrude's OK does) while
 * the step recorded regions instead of the default rule: a log written before 2026-11-16, when defaults began recording
 * NESTED. Such a step decides afresh, so it records the rule and follows Edit Sketch from then on. It is upgraded only
 * when an amend asks for the default, never on Open or replay: the rule can take other regions than the ones recorded
 * (a loop inside a region is its hole), and opening a file must not change what it builds.
 */
function reaffirmsOlderDefault(step: FoldedStep, params: Record<string, unknown>): boolean {
  return params["profiles"] === null && step.params["profiles"] === undefined && step.decided?.["profiles"] !== NESTED;
}

/** The commands a log may name now: COMMAND_IDS and the extension steps registered in this process. An extension whose
 *  steps a file uses but which is not registered is refused by the loader, naming the command. */
export function loadableCommands(): ReadonlySet<string> {
  const out = new Set(COMMAND_IDS);
  for (const d of REGISTRY.values()) if (d.effects === "mutating" && d.build) out.add(d.id);
  return out;
}

/** The keys an implemented command accepts, or undefined for an id this pilot does not implement. */
export function commandKeys(id: string): readonly string[] | undefined {
  return Object.hasOwn(KEYS, id) ? KEYS[id as KeyedCommand] : undefined;
}

/** The step results on the path, without the copies getState makes: for NuoCAD's runtime, which reads them on every
 *  snapshot and preview frame (its pick references) and changes nothing. These are the replay state's own objects, memo
 *  topology included: editing what it returns corrupts the memo, so it stays out of the library's API (src/lib/index.ts
 *  does not export it) and a caller that must edit calls getState. */
export function replaySteps(ops: PilotCadOps): readonly StepResult[] {
  return replayStateOf(ops).steps;
}

/** The bodies, sketches and construction geometry as the steps so far leave them: for a converter of another program's
 *  file (src/solidcraft/), which reads them back after each step it runs. As `replaySteps`, the replay state's own objects. */
export function builtDesign(ops: PilotCadOps): Pick<ReplayState, "bodies" | "sketches" | "planes" | "axes" | "points"> {
  return replayStateOf(ops);
}

/** Which side of its cuts each piece of a split lies on, `+` or `-` per cut, the piece that keeps the name first: for a
 *  converter as builtDesign is. */
export function splitSides(ops: PilotCadOps, stepId: string): readonly string[] {
  return recordedPieces(foldedOf(ops).steps.find((s) => s.stepId === stepId)?.decided)?.map((p) => p.key) ?? [];
}

/** A body as a step left it (bodySteps): the step that made it, its shape and names, what it was built from (the body
 *  before the step and each body the step used up, as the steps before left them; for the faces an Unstitch took out, the
 *  body it took them out of), the makers of the bodies the step read for it and kept (the tools a combine kept, the body
 *  it is a copy of or whose faces it was made from), and whether the step only moved it, which keeps every name. */
export interface BodyMade {
  readonly maker: string;
  readonly body: Body;
  readonly topology: Topology;
  readonly from: readonly { readonly step: string; readonly maker: string }[];
  readonly read: readonly string[];
  readonly moved: boolean;
}

/** For the runtime, which tells a view what became of the entities of an older reference (src/view/names.ts): per step on
 *  the path that built bodies, each body it changed. As `replaySteps`, the replay state's own objects. */
export function bodySteps(ops: PilotCadOps): ReadonlyMap<string, readonly BodyMade[]> {
  const { parts, history, motions, steps } = replayStateOf(ops);
  const read = bodiesRead(foldedOf(ops), parts, steps);
  const unstitched = new Set(steps.filter((s) => s.command === "surface.unstitch").map((s) => s.stepId));
  // Per step, each body it changed or used up as the step before it left that.
  const before = new Map<string, { step: string; maker: string }[]>();
  const usedUp = new Map<string, Set<string>>();
  for (const [maker, events] of history) {
    let last: string | undefined;
    for (const { by, body } of events) {
      const built = body !== null && parts.get(by)?.some((p) => p.maker === maker);
      // A move to another component (not built by a step of its own) keeps the body as it was.
      if (body !== null && !built) continue;
      if (last !== undefined) before.set(by, [...(before.get(by) ?? []), { step: last, maker }]);
      if (body === null) usedUp.set(by, (usedUp.get(by) ?? new Set()).add(maker));
      last = body === null ? undefined : by;
    }
  }
  return new Map(
    [...parts].map(([step, made]) => [
      step,
      made.map(({ maker, body, topology }) => ({
        maker,
        body,
        topology,
        from: (before.get(step) ?? []).filter((b) => b.maker === maker || usedUp.get(step)?.has(b.maker) || (maker === step && unstitched.has(step))),
        read: read.get(step)?.filter((m) => m !== maker && !usedUp.get(step)?.has(m)) ?? [],
        moved: motions.get(maker)?.some((m) => m.step === step) ?? false,
      })),
    ]),
  );
}
let replayStateOf: (ops: PilotCadOps) => ReplayState;
let foldedOf: (ops: PilotCadOps) => Folded;

/** BodyMade.read by the step, some of them used up by it. */
function bodiesRead(folded: Folded, parts: ReplayState["parts"], steps: readonly StepResult[]): Map<string, readonly string[]> {
  const out = new Map<string, readonly string[]>();
  // The bodies a step took from the steps it lists are in its result, not in its entry.
  const taken = new Map(steps.flatMap((s) => (s.taken ? [[s.stepId, s.taken.flatMap((x) => x.bodies.map((b) => b.maker))] as const] : [])));
  for (const { stepId, command, params, decided } of folded.steps) {
    const made = parts.get(stepId);
    if (!made) continue;
    // The steps that made or changed them: as the entry holds a body, or in the reference of a face or an edge.
    let ids: readonly unknown[] = [];
    if (command === "solid.combine") ids = [decided?.["tools"], taken.get(stepId)].flat();
    else if (command === "solid.split_piece") ids = [params["split"]];
    else if (command === "surface.thicken" || ((MOTION_COMMANDS.has(command) || SOLID_PATTERNS.has(command) || SURFACE_TOOLS.has(command)) && made.some((p) => makerStep(p.maker) === stepId))) ids = [...Object.values(decided ?? {}).flat(), ...(taken.get(stepId) ?? []), ...entityRefsIn(params).map((r) => r.step), ...(SOLID_PATTERNS.has(command) ? (patternFeatures(params) ?? []) : [])];
    const makers = new Set(ids.flatMap((id) => (typeof id === "string" && id !== stepId ? (parts.get(makerStep(id)) ?? []).filter((p) => id === makerStep(id) || p.maker === id).map((p) => p.maker) : [])));
    if (makers.size) out.set(stepId, [...makers]);
  }
  return out;
}

/** The commands whose dialog's preview builds the step OK lands (upstream T-4536 evaluates a window's Join ahead; NuoCAD's
 *  preview already runs it): Extrude, the one upstream window with an Operation that NuoCAD has, and Emboss. */
const AHEAD_COMMANDS: ReadonlySet<string> = new Set(["solid.extrude", "solid.emboss", "solid.hole"]);

/** Each state's component places in the world (componentInstances), worked out once per state. */
const INSTANCES = new WeakMap<ReplayState, Map<string, Instance[]>>();

/** The faces a requirement's entry sent, by refKey: a link update sends every face, and picked those it `matched`. */
function sentFaces(e: Extract<Entry, { kind: "requirement" | "amend" }>): ReadonlySet<string> {
  const matched = e.decided?.["matched"];
  return new Set((Array.isArray(matched) ? (matched as { step: string; to: string }[]).map((x) => ({ step: x.step, role: x.to })) : entityRefsIn(e.params)).map(refKey));
}

/** The state as an extension's read gets it: with copies of the sketches, which it may solve in place to try something
 *  (Replayer.solveSketch). The state's own are the replayer's memo too (SketchState.model). */
function withOwnSketches(state: ReplayState): ReplayState {
  return {
    ...state,
    sketches: new Map([...state.sketches].map(([id, s]) => [id, { ...s, model: structuredClone(s.model) }])),
    projected: new Map([...state.projected].map(([id, m]) => [id, structuredClone(m)])),
  };
}

/** ReadContext.shortOfMemory: 3 of the 4 GB OCCT's module can have, which leaves room for the largest rebuild. */
const KERNEL_MEMORY_FULL = 3 * 2 ** 30;

export class PilotCadOps implements CadOps {
  private readonly log = new DocumentLog();
  private replayer: Replayer;
  /** How often the kernel had started again when the design was built on it (rebuild). */
  private builtOn: number;
  private folded: Folded = this.log.fold();
  private state: ReplayState = { steps: [], bodies: new Map(), components: new Map(), rootName: DEFAULT_ROOT_NAME, occurrences: new Map(), stepComponent: new Map(), deletedSteps: new Set(), makerOf: new Map(), consumedBy: new Map(), parts: new Map(), history: new Map(), material: new Map(), conflicts: [], openSketch: null, sketches: new Map(), decided: new Map(), removed: new Map(), projected: new Map(), canvases: new Map(), planes: new Map(), axes: new Map(), points: new Map(), metadata: {}, contacts: [], savedSections: [], requirements: [], threads: [], appearances: emptyAppearances(), materials: emptyMaterials(), looks: new Map(), motions: new Map(), copied: new Map(), splitOf: new Map(), parameters: EMPTY_TABLE };
  /** The Section Analysis on show and its undo: view state every client of the document shares, never logged. */
  private readonly section = new SectionHistory();
  /** Active component (session state, not logged; `"root"` for the design itself). */
  private _activeComponent: string = ROOT_COMPONENT;
  /** The active component's placement chosen for authoring (component.activate `occurrence`/`path`; session state). It
   *  counts only while it is still a placement of the active component: see activePath. */
  private _activePath: readonly string[] = [];
  /** Committed results by operationId, with the canonical form of the request they answered. */
  private readonly committed = new Map<string, { result: OpResult; request: string }>();
  /** Set while preview() runs a mutation: appendEntry then replays a copy of the log and keeps this state. `log`: the copy
   *  itself, while one call lands several entries that build on each other (chained). */
  private draft: { state: ReplayState; log?: DocumentLog; start?: TrialStart } | null = null;
  /** The expression texts of the call being run (expressed): the entry it appends records them in place of the numbers
   *  they came to. `stepId`: an amend's step; absent, the op the call appends. */
  private exprTexts: { readonly command: string; readonly stepId: string | undefined; readonly fields: readonly ExprText[] } | null = null;
  /** The log's fold as stored, while a call runs (mutate): `folded` is then its evaluated view, so a call's checks of
   *  other steps read numbers where the log holds expressions. Null outside a call. */
  private rawFolded: Folded | null = null;
  /** The step being amended by its bodies' current names (withBodyNames): the view of the log shows it under them. */
  private namedNow: string | null = null;
  /** The fillet or chamfer being amended by its edges' current names (withEdgeNames): the view of the log shows it so. */
  private edgesNow: string | null = null;
  /** The change the entries appended now belong to (a batch, an extension step), tagged on each entry (EntryMeta.unit). */
  private unit: string | null = null;
  /** The extension step and local name the op appended now is generated for (an extension step's build). */
  private owning: Owned | null = null;
  /** True while component.paste_new lands a copied or brought step: its recorded frames are the ones the paste gives it
   *  (the original's, rebased where its sketch moved; upstream copies Feature::profile_frame and the pick placements),
   *  not taken again from the parts as they stand (withFrames). */
  private keepFrames = false;
  /** True while occurrence.reparent rewrites the placement paths of the steps that read what it moved: each amend carries
   *  the step's own record, and a frame frozen when it was picked is not picked again (withFrames). */
  private keepRecorded = false;
  /** The extension step whose rebuild may amend and retract the steps it owns (owned steps are locked otherwise). */
  private regenerating: string | null = null;
  /** True while retractExtension is retracting an extension's own generated steps (finish + create in one unit). */
  private retractingExtension = false;
  private previews = 0;
  /** Set while preview() runs its mutation (a trial inside a commit sets `draft` too, but is no preview). */
  private previewing = false;
  /** The step id the last preview of an AHEAD_COMMANDS call built under, with the call and the revision it answered
   *  (`key`): OK of the same call at the same revision lands under it, so the replay memo hands it what the preview
   *  built instead of running the boolean again (upstream T-4536, crates/ui-egui/src/op_auto.rs OpCheck::joined). */
  private ahead: { key: string; stepId: string } | null = null;
  /** While a mutation of an AHEAD_COMMANDS call runs: its key, and whether it is a preview. Its first minted step id is
   *  the ahead one (mintStep). */
  private aheadMint: { key: string; preview: boolean } | null = null;

  /** The clock entries are stamped with and step ids are minted from (ms since the epoch), and the randomness of a
   *  step id: a test passes fixed ones so that building a design twice gives the same log. */
  private readonly now: () => number;
  private readonly random: () => number;
  /** The design's assets (assets.ts): the images its canvases name. */
  readonly assets: AssetStore;
  /** Other states of the design and design files, built for a read (inspect.compare_designs). */
  private readonly designs = new DesignStates();

  constructor(private readonly kernel: GeometryKernel, private readonly solver: SketchSolver, options: OpsOptions = {}) {
    this.replayer = options.replayer ?? new Replayer(kernel, solver);
    this.builtOn = this.kernelStarts;
    this.replayer.valueCheck ??= loadedParamsError;
    this.assets = options.assets ?? new AssetStore();
    // A file.import_body or file.import_mesh step reads its file from the design's assets as it replays.
    this.replayer.useAssets((name) => this.assets.stepBytes(name) ?? this.assets.meshBytes(name));
    this.now = options.now ?? Date.now;
    this.random = options.random ?? Math.random;
  }

  /**
   * A document whose log is `entries`, appended in order as they were recorded (each keeps what its step decided when it
   * landed) and replayed once. The entries are trusted to be well formed: a file goes through `parseLog`
   * (src/log/file.ts) first. A `head` entry that names no earlier entry throws.
   */
  static fromEntries(kernel: GeometryKernel, solver: SketchSolver, entries: readonly Entry[], options: OpsOptions = {}): PilotCadOps {
    const ops = new PilotCadOps(kernel, solver, options);
    for (const e of entries) ops.log.append(e);
    ops.folded = ops.foldOf(ops.log);
    ops.state = ops.replayer.replay(ops.folded);
    return ops;
  }

  private get kernelStarts(): number {
    return restartsOf(this.kernel)?.restarted ?? 0;
  }

  /** Whether the kernel started again since the design was built, so that its bodies are gone (rebuild). */
  get outdated(): boolean {
    return this.builtOn !== this.kernelStarts;
  }

  /** Builds the design anew from its log, after the kernel crashed and started again. The log, the files, undo, the
   *  results kept for a retry and the section on show stay as they are. A build that throws leaves the design as it was
   *  built before, whose bodies are gone but whose measures can still be read, and `outdated`. */
  rebuild(): void {
    const starts = this.kernelStarts, { replayer, folded } = this;
    this.designs.clear();
    try {
      this.replayer = replayer.afresh();
      this.folded = this.foldOf(this.log);
      this.state = this.replayer.replay(this.folded);
    } catch (e) {
      this.replayer = replayer;
      this.folded = folded;
      throw e;
    }
    this.builtOn = starts;
  }

  /** The time an entry records. */
  private stamp(): string {
    return new Date(this.now()).toISOString();
  }

  private mintStep(): string {
    const want = this.aheadMint;
    this.aheadMint = null;
    if (want) {
      const ahead = this.ahead;
      // A preview of the same call at the same revision builds under the same id again (and hits the memo); the commit
      // takes it once. An id the log already holds is never taken twice.
      if (ahead?.key === want.key && !this.log.all().some((e) => (e.entry as { stepId?: unknown }).stepId === ahead.stepId)) {
        if (!want.preview) this.ahead = null;
        return ahead.stepId;
      }
      const stepId = mintStepId(this.now(), this.random);
      if (want.preview) this.ahead = { key: want.key, stepId };
      return stepId;
    }
    return mintStepId(this.now(), this.random);
  }

  readonly sketch = {
    /**
     * Upstream sketch.create. `project_edges: true` projects the outline of the face the sketch goes on into it
     * (sketch_project.rs auto_project_face): NuoCAD logs that as the two steps it is, a sketch.create and a sketch.project
     * of the face, in one unit, so one undo takes both back. The reply is the sketch.create's with the outline's link id
     * (`projected`) and what the projection `created`; null, with a warning that says why, for an outline a sketch cannot
     * hold yet. A plane has no outline, so the key does nothing there. Absent is off: upstream's default is its session's
     * `sketch.auto_project` choice, which here is the app's preference (createSketchOn sends the key).
     */
    create: (params: { plane: unknown; name?: string; flip?: boolean | "x" | "y"; project_edges?: boolean }, meta: Meta): Result<OpResult> =>
      this.mutate("sketch.create", params, meta, () => {
        const bad = paramsError("sketch.create", params);
        if (bad) return fail(bad);
        if (params.project_edges && parseFacePlane(params.plane)) return this.createWithOutline(params, meta);
        const open = this.state.openSketch;
        if (open) return fail(disabled("sketch.create", `sketch ${open} is being edited`, "sketch.finish"));
        const clash = params.name ? this.sketchNamedLike(params.name) : null;
        if (clash) return fail(badParams("sketch.create", "/name", `a name no other sketch has, ASCII case ignored (sketch ${clash.stepId} is called ${clash.name})`, params.name));
        const placed = this.placedPlane("sketch.create", params.plane, params.flip);
        if (!placed.ok) return placed;
        const p = { plane: placed.value.plane, ...(params.name ? { name: params.name } : {}), ...(placed.value.flip ? { flip: placed.value.flip } : {}) };
        // A sketch on a face is tried first: a face that does not hold a sketch is refused, not logged as a failed step.
        if (parseFacePlane(p.plane)) {
          const stepId = this.mintStep();
          const tried = this.trial("sketch.create", () => this.appendOp("sketch.create", p, meta, stepId), stepId);
          if ("error" in tried) return fail(tried.error);
          return this.appendOp("sketch.create", p, meta, stepId);
        }
        return this.appendOp("sketch.create", p, meta);
      }),
    /**
     * Upstream sketch.redefine (Redefine Sketch Plane): the sketch moves to another plane or a flat face, with everything
     * in it and everything built from it. NuoCAD records it as an amend of the sketch's sketch.create (owner decision
     * 2026-11-19): it is never a step of its own, and Undo takes it back like any amend. Without `flip`, a plane that faces
     * the other way from the sketch's present one is turned over so the sketch keeps facing the way it did (#12705); the
     * amend records the flip it took. Refused when the new plane does not hold the sketch (a curved face, a face of a body
     * built after the sketch).
     */
    redefine: (params: { sketch: string; plane: unknown; flip?: boolean | "x" | "y" }, meta: Meta): Result<OpResult> =>
      this.mutate("sketch.redefine", params, meta, () => {
        const bad = paramsError("sketch.redefine", params);
        if (bad) return fail(bad);
        const id = this.sketchByKey(params.sketch);
        if (!id) return fail(badParams("sketch.redefine", "/sketch", "a sketch on the path: its sketch.create step id or its name", params.sketch));
        return this.replane("sketch.redefine", id, params.plane, params.flip, {}, meta);
      }),
    rectangleTwoPoint: this.editOp("sketch.rectangle.two_point"),
    line: this.editOp("sketch.line"),
    circleCenter: this.editOp("sketch.circle.center"),
    arcThreePoint: this.editOp("sketch.arc.three_point"),
    arcCenterPoint: this.editOp("sketch.arc.center_point"),
    rectangleCenter: this.editOp("sketch.rectangle.center"),
    rectangleThreePoint: this.editOp("sketch.rectangle.three_point"),
    circleTwoPoint: this.editOp("sketch.circle.two_point"),
    circleThreePoint: this.editOp("sketch.circle.three_point"),
    polygonInscribed: this.editOp("sketch.polygon.inscribed"),
    polygonCircumscribed: this.editOp("sketch.polygon.circumscribed"),
    polygonEdge: this.editOp("sketch.polygon.edge"),
    splineFitPoint: this.editOp("sketch.spline.fit_point"),
    splineControlPoint: this.editOp("sketch.spline.control_point"),
    ellipse: this.editOp("sketch.ellipse"),
    slotCenterToCenter: this.editOp("sketch.slot.center_to_center"),
    slotOverall: this.editOp("sketch.slot.overall"),
    slotCenterPoint: this.editOp("sketch.slot.center_point"),
    lineMidpoint: this.editOp("sketch.line.midpoint"),
    arcTangent: this.editOp("sketch.arc.tangent"),
    point: this.editOp("sketch.point"),
    point3d: this.editOp("sketch.point3d"),
    line3d: this.editOp("sketch.line3d"),
    arc3d: this.editOp("sketch.arc3d"),
    spline3d: this.editOp("sketch.spline3d"),
    spline3dControlPoint: this.editOp("sketch.spline3d.control_point"),
    options: this.editOp("sketch.options"),
    /**
     * Upstream sketch.create3d: a sketch on the active component's XY plane with 3D on. NuoCAD logs it as the two steps it
     * is, a sketch.create and a sketch.options {sketch_3d: true}, in one unit: one undo takes both back, as upstream's one
     * undo step. The reply is the sketch.create's (its `feature` the new sketch).
     */
    create3d: (params: { name?: string }, meta: Meta): Result<OpResult> =>
      this.mutate("sketch.create3d", params, meta, () => {
        const bad = paramsError("sketch.create3d", params);
        if (bad) return fail(bad);
        if (this.draft) return fail(disabled("sketch.create3d", "a preview shows one step, and a 3D sketch is two (the sketch and its 3D option)", "sketch.create, then sketch.options"));
        return this.inUnit(meta, (next) => {
          const made = this.sketch.create({ plane: "XY", ...(params.name !== undefined ? { name: params.name } : {}) }, next());
          if (!made.ok) return made;
          const on = this.sketch.options({ sketch_3d: true, sketch: made.value.feature }, next());
          if (!on.ok) return on;
          return ok({ ...made.value, revision: on.value.revision, head: on.value.head, operationId: meta.operationId });
        });
      }),
    constraintHorizontalVertical: this.editOp("sketch.constraint.horizontal_vertical"),
    constraintCoincident: this.editOp("sketch.constraint.coincident"),
    constraintTangent: this.editOp("sketch.constraint.tangent"),
    constraintEqual: this.editOp("sketch.constraint.equal"),
    constraintPolygon: this.editOp("sketch.constraint.polygon"),
    autoConstrain: this.editOp("sketch.auto_constrain"),
    constraintParallel: this.editOp("sketch.constraint.parallel"),
    constraintPerpendicular: this.editOp("sketch.constraint.perpendicular"),
    constraintConcentric: this.editOp("sketch.constraint.concentric"),
    constraintCollinear: this.editOp("sketch.constraint.collinear"),
    constraintCurvature: this.editOp("sketch.constraint.curvature"),
    constraintMidpoint: this.editOp("sketch.constraint.midpoint"),
    constraintFix: this.editOp("sketch.constraint.fix"),
    constraintSymmetry: this.editOp("sketch.constraint.symmetry"),
    dimension: this.editOp("sketch.dimension"),
    drawDimensioned: this.editOp("sketch.draw.dimensioned"),
    construction: this.editOp("sketch.construction"),
    toggleDriven: this.toggleDriven(),
    delete: this.editOp("sketch.delete"),
    drag: this.editOp("sketch.drag"),
    trim: this.editOp("sketch.trim"),
    trimPath: this.editOp("sketch.trim.path"),
    break: this.editOp("sketch.break"),
    extend: this.editOp("sketch.extend") as CadOps["sketch"]["extend"],
    fillet: this.editOp("sketch.fillet"),
    chamferEqualDistance: this.editOp("sketch.chamfer.equal_distance"),
    chamferTwoDistance: this.editOp("sketch.chamfer.two_distance"),
    chamferDistanceAngle: this.editOp("sketch.chamfer.distance_angle"),
    rectangleRounded: this.editOp("sketch.rectangle.rounded"),
    mirror: this.editOp("sketch.mirror"),
    move: this.editOp("sketch.move"),
    project: this.editOp("sketch.project"),
    intersect: this.editOp("sketch.intersect"),
    include3d: this.editOp("sketch.include_3d"),
    breakLink: this.editOp("sketch.break_link"),
    patternRectangular: this.editOp("sketch.pattern.rectangular"),
    patternCircular: this.editOp("sketch.pattern.circular"),
    offset: this.editOp("sketch.offset"),
    insertSvg: this.insertDrawing("sketch.insert_svg"),
    insertDxf: this.insertDrawing("sketch.insert_dxf"),
    insertGeometry: this.editOp("sketch.insert_geometry"),
    drawingBounds: (params: DrawingBoundsParams): Result<DrawingBounds> => this.read("sketch.drawing_bounds", params) as Result<DrawingBounds>,
    exportDxf: (params: ExportDxfParams): Result<DxfExportResult> => this.read("sketch.export_dxf", params) as Result<DxfExportResult>,
    inspect: (params: { sketch?: string }): Result<SketchInspected> => this.read("sketch.inspect", params) as Result<SketchInspected>,
    solve: (params: { sketch?: string }): Result<SketchSolved> => this.read("sketch.solve", params) as Result<SketchSolved>,
    sweep: (params: SketchSweepParams): Result<SketchSwept> => this.read("sketch.sweep", params) as Result<SketchSwept>,
    solverReport: (params: { path?: null } = {}): Result<SolverReport> => this.read("sketch.solver_report", params) as Result<SolverReport>,
    picture: (params: SketchPictureParams = {}): Result<SketchPictureResult> => this.read("sketch.picture", params) as Result<SketchPictureResult>,
    finish: (params: { sketch?: string }, meta: Meta): Result<OpResult> =>
      this.mutate("sketch.finish", params, meta, () => {
        const bad = paramsError("sketch.finish", params);
        if (bad) return fail(bad);
        const sketch = this.editedSketch("sketch.finish", params.sketch);
        if (!sketch.ok) return sketch;
        const comp = this.state.sketches.get(sketch.value)?.component ?? this._activeComponent;
        return this.appendOp("sketch.finish", { sketch: sketch.value }, meta, this.mintStep(), undefined, comp);
      }),
    /**
     * Upstream sketch.cancel (#3838): leaves the open sketch without keeping it, the design back as it was before the
     * sketch was created, as one entry (a retract of its sketch.create, as Delete in the timeline) that Undo brings back.
     * Refused, as upstream's once the undo history no longer leads back to where the sketch was opened, when the sketch
     * was finished before (a finish undone or retracted opened it again) or something outside it changed since it was
     * created: Undo is the way back then. NuoCAD opens a sketch only by creating it (Edit Sketch is not ported).
     */
    cancel: (params: Record<string, never>, meta: Meta): Result<OpResult> =>
      this.mutate("sketch.cancel", params, meta, () => {
        const bad = paramsError("sketch.cancel", params);
        if (bad) return fail(bad);
        const open = this.state.openSketch;
        if (!open) return fail(disabled("sketch.cancel", "no sketch is being edited", "sketch.create"));
        // An Edit Sketch session is taken back by retracting the step that opened it: its edits and finish go with it.
        const opener = this.openerOf(open);
        const why = this.cancelBlocker(open, opener);
        if (why) return fail(disabled("sketch.cancel", `${why}, so the undo history no longer leads back to where it was opened`, "edit.undo"));
        return this.appendEntry({ kind: "retract", stepId: opener, intent: meta.intent, operationId: meta.operationId, at: this.stamp() }, meta, open);
      }),
    /**
     * Upstream sketch.edit: opens a finished sketch for editing again, as one step (Undo takes it back). The sketch's
     * edits land after it, and its next sketch.finish closes it; the features built on the sketch rebuild from it then.
     * Until that finish they keep showing what they built (upstream rolls the timeline back to the sketch while it is
     * edited; NuoCAD's log has no marker). `sketch` is the sketch.create step id or the sketch's name. Refused while a
     * sketch is open, and for a sketch that is not finished.
     */
    edit: (params: { sketch: string }, meta: Meta): Result<OpResult> =>
      this.mutate("sketch.edit", params, meta, () => {
        const bad = paramsError("sketch.edit", params);
        if (bad) return fail(bad);
        const open = this.state.openSketch;
        if (open) return fail(disabled("sketch.edit", `sketch ${open} is being edited`, "sketch.finish"));
        const id = this.sketchByKey(params.sketch);
        if (!id) return fail(badParams("sketch.edit", "/sketch", "a sketch on the path: its sketch.create step id or its name", params.sketch));
        const sk = this.state.sketches.get(id);
        if (!sk?.closed) return fail(disabled("sketch.edit", `sketch ${id} did not build or is not finished`, "sketch.finish"));
        return this.appendOp("sketch.edit", { sketch: id }, meta, this.mintStep(), undefined, sk.component);
      }),
  };

  /** Construction planes, axes and points (constructplane.ts, construct.ts). */
  readonly construct = {
    /** Upstream construct.plane.offset: a plane `offset` mm along the normal of `base` (an origin plane, another
     *  construction plane, a flat face, or a sketch: its plane, centred on what is drawn), or parallel to it `through` a
     *  corner or a sketch point. */
    planeOffset: (params: PlaneOffsetParams, meta: Meta): Result<OpResult> => this.mutate("construct.plane.offset", params, meta, () => this.expressed("construct.plane.offset", params, meta, (p, m) => this.constructOp("construct.plane.offset", p, m))),
    /** Upstream construct.plane.at_angle: `base` turned `angle` degrees about `axis`, by the right-hand rule; without a
     *  base, a plane through the axis itself. */
    planeAtAngle: (params: PlaneAtAngleParams, meta: Meta): Result<OpResult> => this.mutate("construct.plane.at_angle", params, meta, () => this.expressed("construct.plane.at_angle", params, meta, (p, m) => this.constructOp("construct.plane.at_angle", p, m))),
    /** The commands of construct.ts, each under its name (`axisTwoPoints`): an axis, a point or a plane made from the faces,
     *  edges, corners, sketches and other construction geometry its params name. `plane`, `axis` and `point` land the first
     *  command of the family that builds from `refs`, tried in the catalogue's order with the references in every order: the
     *  step is that command's, and the reply names it. */
    ...constructMethods((id) => (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.constructCall(id, params, meta)),
  };

  readonly solid = {
    extrude: (params: ExtrudeParams, meta: Meta): Result<OpResult> =>
      this.mutate("solid.extrude", params, meta, () => this.expressed("solid.extrude", params, meta, (params, meta) => {
        const bad = paramsError("solid.extrude", params);
        if (bad) return fail(bad);
        if (this.state.openSketch) return fail(disabled("solid.extrude", "a sketch is being edited", "sketch.finish"));
        const sketch = params.sketch ?? this.lastSketch();
        if (!sketch) return fail(disabled("solid.extrude", "no finished sketch on the path", "sketch.create, sketch.rectangle.two_point, sketch.finish"));
        const unusable = this.sketchError(sketch);
        if (unusable) return fail(unusable);
        const picks = this.profilePicksError("solid.extrude", sketch, params.profiles);
        if (picks) return fail(picks);
        const operation = params.operation ?? "new";
        const targets = this.targetsError("solid.extrude", "/targets", params.targets);
        if (targets) return fail(targets);
        // Upstream: a cut or intersect with no body in its scope is an error; a join with none makes a new body.
        const listed = this.featuresError("solid.extrude", params);
        if (listed) return fail(listed);
        const named = namesTargets({ ...params });
        if ((operation === "cut" || operation === "intersect") && !named && !this.hasBodyInComponent()) return fail(disabled("solid.extrude", `no body to ${operation}`, "solid.extrude with operation new"));
        // An intersect's default scope refuses a surface body (replay boolScope), so one with only surfaces before it can't land.
        if (operation === "intersect" && !named && !this.hasSolidBody()) return fail(disabled("solid.extrude", "no solid body to intersect: the design has only surface bodies", "surface.thicken, or solid.extrude with operation new"));
        // The body name is fixed when the op lands, so a later retract never renames another body. Only an extrude that
        // makes a body takes one: a join with no body to join (neither in its component nor on its sketch's face), or a
        // new body.
        const joinOnFace =
          operation === "join" &&
          !named &&
          this.targetsDecision({ sketch, operation, ...(params.all_bodies_touched !== undefined ? { all_bodies_touched: params.all_bodies_touched } : {}) }) !== undefined;
        const makes = operation === "new" || (operation === "join" && !named && !joinOnFace && !this.hasSolidBody());
        if (params.name !== undefined && !makes) return fail(badParams("solid.extrude", "/name", "absent: a join while the design has bodies joins the bodies it touches and makes none to name", params.name));
        const name = params.name ?? (makes ? this.freshBodyName() : undefined);
        const taken = this.namesHeld();
        if (name !== undefined && taken.has(name)) return fail(badParams("solid.extrude", "/name", `a name no other body uses (taken: ${[...taken].join(", ")})`, name));
        const p: Record<string, unknown> = { sketch, ...(params.distance !== undefined ? { distance: params.distance } : {}), ...(name !== undefined ? { name } : {}) };
        for (const k of EXTENT_KEYS) if (params[k] !== undefined) p[k] = params[k];
        if (params.profiles !== undefined) p["profiles"] = params.profiles;
        if (params.operation !== undefined) p["operation"] = params.operation;
        if (params.targets !== undefined) p["targets"] = params.targets;
        if (params.target_features !== undefined) p["target_features"] = params.target_features;
        if (params.touching !== undefined) p["touching"] = params.touching;
        if (params.all_bodies_touched !== undefined) p["all_bodies_touched"] = params.all_bodies_touched;
        // To Object: a point is recorded as the corner or face there (by step and role, so it follows them), or as the
        // point when it is on no body.
        if (params.to !== undefined) {
          const to = this.extrudeTo("solid.extrude", sketch, params.to);
          if (!to.ok) return to;
          p["to"] = to.value;
        }
        const decided = composeDecided(this.extrudeDecision(p)?.["profiles"], this.targetsDecision(p));
        const stepId = this.mintStep();
        // An extrude that reads the model or leans its walls is tried first: one that would not build (a To object where
        // it starts, a slanted To face, a taper that closes the profile, nothing for Through All to cut) is refused, and the
        // design is left as it was, as upstream refuses it.
        if (extentTried(p) || params.target_features) {
          const tried = this.trial("solid.extrude", () => this.appendOp("solid.extrude", p, meta, stepId, decided), stepId);
          if ("error" in tried) return fail(tried.error);
        }
        return this.appendOp("solid.extrude", p, meta, stepId, decided);
      })),
    /**
     * Upstream solid.revolve (features.rs at b01cd951, docs/plans/2026-12-07-surfaces.md slice T3): the sketch's profiles
     * (`profiles`, by default as an extrude's) turned about `axis` by `angle` degrees (default 360; negative: the other
     * way), `angle2` the other side's (Two Sides), or split either side (`direction: "symmetric"`), or until `to`: a point,
     * a plane through the axis, or a flat face. A join, cut or intersect applies to `targets` as an extrude's does. Tried
     * first: an axis that crosses the profiles, or does not lie in the sketch's plane, is refused and nothing lands.
     */
    revolve: (params: RevolveParams, meta: Meta): Result<OpResult> =>
      this.mutate("solid.revolve", params, meta, () => {
        const id = "solid.revolve";
        const bad = paramsError(id, params);
        if (bad) return fail(bad);
        if (this.state.openSketch) return fail(disabled(id, "a sketch is being edited", "sketch.finish"));
        const sketch = params.sketch ?? this.lastSketch();
        if (!sketch) return fail(disabled(id, "no finished sketch on the path", "sketch.create, sketch.rectangle.two_point, sketch.finish"));
        const unusable = this.sketchError(sketch, id, this._activeComponent);
        if (unusable) return fail(unusable);
        const picks = this.profilePicksError(id, sketch, params.profiles);
        if (picks) return fail(picks);
        const operation = params.operation ?? "new";
        const targets = this.targetsError(id, "/targets", params.targets);
        if (targets) return fail(targets);
        const listed = this.featuresError(id, params);
        if (listed) return fail(listed);
        const named = namesTargets({ ...params });
        if ((operation === "cut" || operation === "intersect") && !this.hasBodyInComponent()) return fail(disabled(id, `no body to ${operation}`, "solid.revolve with operation new"));
        if (operation === "intersect" && !named && !this.hasSolidBody()) return fail(disabled(id, "no solid body to intersect: the design has only surface bodies", "surface.thicken, or solid.revolve with operation new"));
        const makes = operation === "new" || (operation === "join" && !named && !this.hasSolidBody());
        if (params.name !== undefined && !makes) return fail(badParams(id, "/name", "absent: a join while the design has bodies joins the bodies it touches and makes none to name", params.name));
        const name = params.name ?? (makes ? this.freshBodyName() : undefined);
        const taken = this.namesHeld();
        if (name !== undefined && taken.has(name)) return fail(badParams(id, "/name", `a name no other body uses (taken: ${[...taken].join(", ")})`, name));
        const p: Record<string, unknown> = { sketch, axis: params.axis, ...(name !== undefined ? { name } : {}) };
        for (const k of ["angle", "angle2", "direction", "convention", "to", "profiles", "operation", "targets", "target_features", "touching"] as const) if (params[k] !== undefined) p[k] = params[k];
        const refs = this.revolveRefs(id, p);
        if (!refs.ok) return refs;
        return this.landTried(id, refs.value, meta, composeDecided(this.extrudeDecision(refs.value)?.["profiles"], this.targetsDecision(refs.value)));
      }),
    /**
     * Upstream solid.loft (features.rs at b01cd951, slice T3): a solid through `sections` in order, each one profile of
     * its sketch (`profiles`, by default the sketch's one profile) or, first or last, a point of its sketch the loft
     * closes at; ruled between two sections, smooth through three or more; holes lofted through and cut. A join, cut or
     * intersect applies to `targets` as an extrude's does. Tried first: sections that cannot be lofted are refused.
     */
    loft: (params: LoftParams, meta: Meta): Result<OpResult> =>
      this.mutate("solid.loft", params, meta, () => {
        const id = "solid.loft";
        const bad = paramsError(id, params);
        if (bad) return fail(bad);
        if (this.state.openSketch) return fail(disabled(id, "a sketch is being edited", "sketch.finish"));
        const unusable = this.sectionsError(id, params.sections);
        if (unusable) return fail(unusable);
        const named = this.newSolidName(id, params as unknown as Record<string, unknown>);
        if (!named.ok) return named;
        const p: Record<string, unknown> = { sections: params.sections, ...(named.value !== undefined ? { name: named.value } : {}) };
        for (const k of ["operation", "targets", "target_features", "touching"] as const) if (params[k] !== undefined) p[k] = params[k];
        return this.landTried(id, p, meta, withSectionProfiles(composeDecided(undefined, this.targetsDecision(p)), this.loftDecision(p)));
      }),
    /**
     * Upstream solid.fillet: `edges` of one solid rounded by one `radius`, or with `type: "full_round"` the three `faces`
     * side, end, side of which the end becomes one half round (fullRound.ts). A full round is tried first, as upstream
     * refuses faces it cannot round between.
     */
    fillet: (params: SolidFilletParams, meta: Meta): Result<OpResult> =>
      this.mutate("solid.fillet", params, meta, () => this.expressed("solid.fillet", params, meta, (params, meta) => {
        const bad = paramsError("solid.fillet", params);
        if (bad) return fail(bad);
        if (this.state.openSketch) return fail(disabled("solid.fillet", "a sketch is being edited", "sketch.finish"));
        if (params.type === "full_round") {
          const faces = this.surfaceRefs("solid.fillet", "/faces", "face", params.faces);
          if (!faces.ok) return faces;
          return this.landTried("solid.fillet", { type: params.type, faces: faces.value.refs }, meta, undefined);
        }
        const refused = this.filletRefsError("solid.fillet", params.edges);
        if (refused) return fail(refused);
        return this.appendOp("solid.fillet", { edges: params.edges, radius: params.radius }, meta, this.mintStep(), this.filletDecision(params.edges));
      })),
    /**
     * Upstream solid.chamfer: a flat bevel on a solid's edges, each with its tangent chain. `distance` alone goes back
     * from the edge along both faces; with `distance2` it is along the first face and distance2 along the second; with
     * `angle` the bevel leaves the first face at that angle. The first face is the one that faces up most, the other with
     * `flip` (kernel/chamferSides.ts). Three bevels at a corner run on to a point, or with `corner: chamfer` are cut off
     * flat.
     */
    chamfer: (params: SolidChamferParams, meta: Meta): Result<OpResult> =>
      this.mutate("solid.chamfer", params, meta, () => this.expressed("solid.chamfer", params, meta, (params, meta) => {
        const id = "solid.chamfer";
        const bad = paramsError(id, params);
        if (bad) return fail(bad);
        if (this.state.openSketch) return fail(disabled(id, "a sketch is being edited", "sketch.finish"));
        const refused = this.filletRefsError(id, params.edges);
        if (refused) return fail(refused);
        const p: Record<string, unknown> = { edges: params.edges, distance: params.distance };
        for (const k of ["distance2", "angle", "flip", "tangent_chain", "corner"] as const) if (params[k] !== undefined) p[k] = params[k];
        return this.appendOp(id, p, meta, this.mintStep(), { ...this.filletDecision(params.edges), ...MITRED });
      })),
    /**
     * Upstream solid.combine: the target body joined with, cut by, or intersected with the tool bodies. The tools are
     * removed unless `keep_tools`; a cut that leaves nothing of the target removes it, and an empty intersection fails.
     * Bodies are named as they are now and recorded by the step that made each (a rename does not move the step).
     */
    combine: (params: { target: string; tools?: string[]; tool_features?: string[]; operation?: "join" | "cut" | "intersect"; keep_tools?: boolean }, meta: Meta): Result<OpResult> =>
      this.mutate("solid.combine", params, meta, () => {
        const bad = paramsError("solid.combine", params);
        if (bad) return fail(bad);
        if (this.state.openSketch) return fail(disabled("solid.combine", "a sketch is being edited", "sketch.finish"));
        const refused = this.combineBodiesError("solid.combine", params as unknown as Record<string, unknown>) ?? this.featuresError("solid.combine", params);
        if (refused) return fail(refused);
        const p: Record<string, unknown> = { target: params.target };
        for (const k of ["tools", "tool_features"] as const) if (params[k] !== undefined) p[k] = params[k];
        if (params.operation !== undefined) p["operation"] = params.operation;
        if (params.keep_tools !== undefined) p["keep_tools"] = params.keep_tools;
        // Steps that leave nothing to combine are refused (upstream: no input bodies remain).
        if (params.tool_features) return this.landTried("solid.combine", p, meta, this.combineDecision(p));
        return this.appendOp("solid.combine", p, meta, this.mintStep(), this.combineDecision(p));
      }),
    /**
     * Upstream solid.remove (features_more.rs 88, eval_more.rs 151): the named bodies leave the design from this step on
     * in the history, as a combine's tools do; undo, retract or Delete of the step brings them back. A body of any
     * component may be named (A2, decision 62 of the extensions plan); the step stays in the active component. Bodies
     * are named as they are now and recorded by the step that made each, so a rename does not move the step.
     */
    remove: (params: { bodies?: string[]; body_features?: string[] }, meta: Meta): Result<OpResult> =>
      this.mutate("solid.remove", params, meta, () => {
        const id = "solid.remove";
        const bad = paramsError(id, params);
        if (bad) return fail(bad);
        if (this.state.openSketch) return fail(disabled(id, "a sketch is being edited", "sketch.finish"));
        const refused = this.removeBodiesError(id, params.bodies ?? []) ?? this.featuresError(id, params);
        if (refused) return fail(refused);
        const p: Record<string, unknown> = {};
        for (const k of ["bodies", "body_features"] as const) if (params[k] !== undefined) p[k] = [...params[k]];
        if (params.body_features) return this.landTried(id, p, meta, this.removeDecision(p));
        return this.appendOp(id, p, meta, this.mintStep(), this.removeDecision(p));
      }),
    /**
     * Upstream solid.move (features.rs move_bodies at b01cd951): turns the bodies by `angle` degrees about `axis` (default
     * the Z axis) through `origin` (default the body's component's origin), or about an edge or a round face of the model
     * (`about`, the turn's way round by `axis`), then moves them along `translate`; or carries them by `matrix`. Vectors
     * are the world's. The bodies keep their names and their faces' names; with `copy` they stay and each gets a copy, a
     * body and a step of its own.
     */
    move: (params: MoveParams, meta: Meta): Result<OpResult> =>
      this.mutate("solid.move", params, meta, () => this.expressed("solid.move", params, meta, (params, meta) => this.motionOp("solid.move", params as unknown as Record<string, unknown>, meta))),
    /**
     * Upstream solid.mirror (features.rs mirror at b01cd951) for bodies: each body's reflection in `plane` (XY, XZ, YZ, a
     * plane by a point and a normal, or a flat face) as a new body, or joined to the body itself with `combine`.
     */
    mirror: (params: MirrorParams, meta: Meta): Result<OpResult> =>
      this.mutate("solid.mirror", params, meta, () => this.motionOp("solid.mirror", params as unknown as Record<string, unknown>, meta)),
    /**
     * Upstream solid.pattern.rectangular (features.rs rectangular_pattern_input at 0b976da3) for bodies, features
     * (earlier steps done again) or picked faces (the pocket, hole or boss they close in): copies along
     * `dir1`, and with `dir2` in a grid, by a count and a spacing, a count over an extent, a spacing over an extent, a list
     * of spacings or a total length. One step makes them all, each a body named after its original; `join` makes one body
     * of those that touch.
     */
    patternRectangular: (params: PatternRectangularParams, meta: Meta): Result<OpResult> =>
      this.mutate("solid.pattern.rectangular", params, meta, () => this.expressed("solid.pattern.rectangular", params, meta, (params, meta) => this.patternOp("solid.pattern.rectangular", params as unknown as Record<string, unknown>, meta))),
    /**
     * Upstream solid.pattern.circular (features.rs circular_pattern_input at 0b976da3) for bodies, features or picked
     * faces: `count` instances turned
     * about `axis`, spread over `angle` degrees (a whole turn by default), as solid.pattern.rectangular otherwise.
     */
    patternCircular: (params: PatternCircularParams, meta: Meta): Result<OpResult> =>
      this.mutate("solid.pattern.circular", params, meta, () => this.expressed("solid.pattern.circular", params, meta, (params, meta) => this.patternOp("solid.pattern.circular", params as unknown as Record<string, unknown>, meta))),
    /**
     * Upstream solid.emboss: closed profiles of a sketch (a logo, text, a plate outline) raised `depth` from the sketch's
     * plane and joined to the bodies they touch (`mode: emboss`, the default), or sunk `depth` into them and cut (`deboss`);
     * `targets` limits the bodies. With `face` (a face of a step's body, by role or index) they are laid on that face of
     * that body instead: a flat face along the sketch's normal; a cylinder wall wrapped round it when the sketch touches
     * the wall, else each profile at its centroid's place on the wall; a profile that runs off the face refuses the emboss.
     * With no face, a sketch tangent to a cylinder wall the profiles reach wraps them round it (unless a flat face in the
     * sketch's plane holds them all), the wall's body the one changed. `offset_x`, `offset_y` (mm; on a wrap, round the
     * wall and along it) and `angle` (degrees, counter-clockwise about the middle of the profiles' bounds) place the
     * profiles without changing the sketch. Any other curved face is refused as not ported; so is any emboss that would not
     * build: nothing lands.
     */
    emboss: (params: EmbossParams, meta: Meta): Result<OpResult> =>
      this.mutate("solid.emboss", params, meta, () => {
        const bad = paramsError("solid.emboss", params);
        if (bad) return fail(bad);
        if (this.state.openSketch) return fail(disabled("solid.emboss", "a sketch is being edited", "sketch.finish"));
        const sketch = params.sketch ?? this.lastSketch();
        if (!sketch) return fail(disabled("solid.emboss", "no finished sketch on the path", "sketch.create, sketch.rectangle.two_point, sketch.finish"));
        const unusable = this.sketchError(sketch, "solid.emboss");
        if (unusable) return fail(unusable);
        const picks = this.profilePicksError("solid.emboss", sketch, params.profiles);
        if (picks) return fail(picks);
        if (!params.targets && !params.target_features && !params.face && !this.hasBodyInComponent()) return fail(disabled("solid.emboss", "no body to emboss", "solid.extrude"));
        // A raised emboss's default scope leaves surface bodies alone (replay solidScope): with only surfaces it has none.
        if ((params.mode ?? "emboss") === "emboss" && !params.targets && !params.target_features && !params.face && !this.hasSolidBody()) return fail(disabled("solid.emboss", "no solid body to emboss: the design has only surface bodies", "surface.thicken, or solid.extrude"));
        const targets = this.targetsError("solid.emboss", "/targets", params.targets) ?? this.featuresError("solid.emboss", params);
        if (targets) return fail(targets);
        const p: Record<string, unknown> = { sketch, depth: params.depth };
        for (const k of ["profiles", "mode", "targets", "target_features", "offset_x", "offset_y", "angle"] as const) if (params[k] !== undefined) p[k] = params[k];
        if (params.face !== undefined) {
          const face = this.embossFace("solid.emboss", "solid.emboss", params.face, params.targets);
          if (!face.ok) return face;
          p["face"] = face.value;
        }
        const decided = composeDecided(this.extrudeDecision(p)?.["profiles"], this.targetsMakersDecision(p));
        // Tried on a copy first: an emboss that would not build (a profile off its face, a seam or an end of a wall in the way) is refused, and
        // the design is left as it was (upstream refuses it as a whole).
        const stepId = this.mintStep();
        const tried = this.trial("solid.emboss", () => this.appendOp("solid.emboss", p, meta, stepId, decided), stepId);
        if ("error" in tried) return fail(tried.error);
        return this.appendOp("solid.emboss", p, meta, stepId, decided);
      }),
    /**
     * NuoCAD's own solid.engrave (upstream has none): a groove cut along curves of a sketch (open or closed: lines, arcs,
     * circles, splines, ellipses; by default every drawn curve) by a tool turning about the sketch's normal, as a CNC
     * engraving bit cuts: a V (`angle` included, `depth`, `tip_diameter`), a ball (`diameter`, `depth`; deeper than its
     * radius the groove's walls run straight up) or a flat end mill (`diameter`, `depth`). The groove runs `depth` into
     * the bodies below the sketch's plane (`targets` limits them), or with `face` into that flat face of that body, the
     * curves laid on it along the sketch's normal. The reply's `width` is the groove's width at the face. A curve bending
     * tighter than the groove's half width, a tool as deep as the body is thick, curves off the face and a curved face are
     * refused; nothing lands.
     */
    engrave: (params: EngraveParams, meta: Meta): Result<OpResult> =>
      this.mutate("solid.engrave", params, meta, () => {
        const bad = paramsError("solid.engrave", params);
        if (bad) return fail(bad);
        if (this.state.openSketch) return fail(disabled("solid.engrave", "a sketch is being edited", "sketch.finish"));
        // A sketch named by its name is recorded by its step id, so a later rename keeps the engrave on it.
        const sketch = params.sketch === undefined ? this.lastSketch() : (this.sketchByKey(params.sketch) ?? params.sketch);
        if (!sketch) return fail(disabled("solid.engrave", "no finished sketch on the path", "sketch.create, sketch.line, sketch.finish"));
        const unusable = this.sketchError(sketch, "solid.engrave");
        if (unusable) return fail(unusable);
        const path = this.engravePathError("solid.engrave", sketch, params.curves, params.tool);
        if (path) return fail(path);
        if (!params.targets && !params.face && !this.hasBodyInComponent()) return fail(disabled("solid.engrave", "no body to engrave", "solid.extrude"));
        const targets = this.targetsError("solid.engrave", "/targets", params.targets);
        if (targets) return fail(targets);
        const p: Record<string, unknown> = { sketch, tool: params.tool };
        for (const k of ["curves", "targets"] as const) if (params[k] !== undefined) p[k] = params[k];
        if (params.face !== undefined) {
          const face = this.embossFace("solid.engrave", "solid.engrave", params.face, params.targets);
          if (!face.ok) return face;
          p["face"] = face.value;
        }
        const decided = composeDecided(undefined, this.targetsMakersDecision(p));
        // Tried on a copy first, as an emboss is: an engrave that would not build is refused and nothing lands.
        const stepId = this.mintStep();
        const tried = this.trial("solid.engrave", () => this.appendOp("solid.engrave", p, meta, stepId, decided), stepId);
        if ("error" in tried) return fail(tried.error);
        const r = this.appendOp("solid.engrave", p, meta, stepId, decided);
        return r.ok ? ok({ ...r.value, width: grooveWidth(params.tool) }) : r;
      }),
    /**
     * Upstream solid.hole: drills simple, drilled (with tip_angle), counterbore, or countersink holes at a 3D face point
     * (`position`, or `from_position: true` with `direction`) or at points of a sketch (`sketch` + optional `points`,
     * `flip`, `single`). Supports ISO 273 clearance sizing (`clearance`, `fit`, `head`, `head_gap`) and cosmetic tapped
     * threads (`thread`, `series`, `hand`, `thread_class`, `thread_depth`; cosmetic, or cut with `modeled: true`). Goes through
     * GeometryKernel.boolean("cut") with stable face roles.
     */
    hole: (params: HoleParams, meta: Meta): Result<OpResult> =>
      this.mutate("solid.hole", params, meta, () => this.expressed("solid.hole", params, meta, (params, meta) => {
        const id = "solid.hole";
        const bad = paramsError(id, params);
        if (bad) return fail(bad);
        if (this.state.openSketch) return fail(disabled(id, "a sketch is being edited", "sketch.finish"));
        if (!params.targets && !this.hasBodyInComponent()) return fail(disabled(id, "no body to drill", "solid.extrude"));
        const p: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(params)) {
          if (v === undefined) continue;
          if (k === "position") p[k] = parseVec3Param(v, false)!;
          else if (k === "direction") p[k] = parseVec3Param(v, false)!;
          else p[k] = v;
        }
        if (params.sketch !== undefined) {
          const sketch = this.sketchByKey(params.sketch) ?? params.sketch;
          const unusable = this.sketchError(sketch, id);
          if (unusable) return fail(unusable);
          const ptErr = this.holePointsError(id, sketch, params.points, params.single === true);
          if (ptErr) return fail(ptErr);
          p["sketch"] = sketch;
        }
        const targets = this.targetsError(id, "/targets", params.targets);
        if (targets) return fail(targets);
        if (params.to !== undefined) {
          const to = this.holeTo(id, p, params.to);
          if (!to.ok) return to;
          p["to"] = to.value;
        }
        const decided = composeDecided(undefined, this.targetsMakersDecision(p));
        const stepId = this.mintStep();
        const tried = this.trial(id, () => this.appendOp(id, p, meta, stepId, decided), stepId);
        if ("error" in tried) return fail(tried.error);
        return this.appendOp(id, p, meta, stepId, decided);
      })),
    /**
     * Upstream solid.pipe: a round pipe of `diameter` along `path` (curve ids of `path_sketch`, its planar curves and 3D
     * wires alike, chained end to end), hollow with a `wall` thickness. The circle stands square to the path where it
     * starts. With operation new a body of its own (`name`, default the next free BodyN); join, cut and intersect apply
     * it to `targets` as an extrude's tool. Tried first: a pipe that would not build is refused, and nothing lands.
     */
    pipe: (params: PipeParams, meta: Meta): Result<OpResult> =>
      this.mutate("solid.pipe", params, meta, () => {
        const id = "solid.pipe";
        const bad = paramsError(id, params);
        if (bad) return fail(bad);
        if (this.state.openSketch) return fail(disabled(id, "a sketch is being edited", "sketch.finish"));
        // A sketch named by its name is recorded by its step id, so a later rename keeps the pipe on it.
        const sketch = this.sketchByKey(params.path_sketch) ?? params.path_sketch;
        const unusable = this.sketchError(sketch, id);
        if (unusable) return fail(unusable);
        const unknown = this.pathCurvesError(id, sketch, params.path);
        if (unknown) return fail(unknown);
        const body = this.solidToolTarget(id, params.operation, params.targets, params.name, params.target_features);
        if ("error" in body) return fail(body.error);
        const p: Record<string, unknown> = { path_sketch: sketch, path: [...params.path], diameter: params.diameter, ...(body.name !== undefined ? { name: body.name } : {}) };
        if (params.wall !== undefined) p["wall"] = params.wall;
        if (params.operation !== undefined) p["operation"] = params.operation;
        if (params.targets !== undefined) p["targets"] = params.targets;
        if (params.target_features !== undefined) p["target_features"] = params.target_features;
        return this.commitSolidTool(id, p, meta, this.withMitres(composeDecided(undefined, this.targetsDecision(p)), p));
      }),
    /**
     * Upstream solid.coil: a round, square or triangular section wound about an axis (`base`, `axis`), its middle on a
     * circle of `diameter`; or `sketch`'s one closed profile (`profiles` picks it), wound from where it lies. Two of
     * `revolutions`, `height` and `pitch` give the third. With operation new a body of its
     * own (`name`); join, cut and intersect apply it to `targets` as an extrude's tool. Tried first: a coil that would
     * not build is refused, and nothing lands.
     */
    coil: (params: CoilParams, meta: Meta): Result<OpResult> =>
      this.mutate("solid.coil", params, meta, () => this.expressed("solid.coil", params, meta, (params, meta) => {
        const id = "solid.coil";
        const bad = paramsError(id, params);
        if (bad) return fail(bad);
        if (this.state.openSketch) return fail(disabled(id, "a sketch is being edited", "sketch.finish"));
        // A sketch named by its name is recorded by its step id, as a sweep's is.
        const sketch = params.sketch === undefined ? undefined : (this.sketchByKey(params.sketch) ?? params.sketch);
        if (sketch !== undefined) {
          const unusable = this.sketchError(sketch, id) ?? this.profilePicksError(id, sketch, params.profiles);
          if (unusable) return fail(unusable);
        }
        const body = this.solidToolTarget(id, params.operation, params.targets, params.name, params.target_features);
        if ("error" in body) return fail(body.error);
        const p: Record<string, unknown> = { ...Object.fromEntries(Object.entries(params).filter(([, v]) => v !== undefined)), ...(sketch !== undefined ? { sketch } : {}), ...(body.name !== undefined ? { name: body.name } : {}) };
        for (const k of coilSaidTwice(p)) delete p[k];
        return this.commitSolidTool(id, p, meta, composeDecided(sketch !== undefined ? this.extrudeDecision(p)?.["profiles"] : undefined, this.targetsDecision(p)));
      })),
    /**
     * Upstream solid.rib: a thin supporting wall along the open chain `curves` of a sketch make, `thickness` thick, filled
     * out to the faces of the part it meets (or `depth` far): across the sketch's plane, or along its normal (`direction`).
     * It joins the solids of its component; with operation new it is a body of its own that ends on their faces. Tried
     * first: a wall that would not build is refused, and nothing lands.
     */
    rib: (params: RibParams, meta: Meta): Result<OpResult> => this.wall("solid.rib", params, meta),
    /**
     * Upstream solid.web: a grid of such walls, one along each of `curves`, crossing where the curves cross: dividers in a
     * tray, the stiffening ribs of a pocket. It takes a rib's options. Each wall joins the bodies it lands on; with
     * operation new all of them are one body.
     */
    web: (params: RibParams, meta: Meta): Result<OpResult> => this.wall("solid.web", params, meta),
    /**
     * Upstream solid.box, solid.cylinder, solid.sphere and solid.torus: a basic solid in one step, by its sizes and its
     * place in the active component (src/ops/primitives.ts). With operation new a body of its own (`name`); join, cut and
     * intersect apply it to `targets` as an extrude's tool. Tried first: one that would not build is refused, and nothing
     * lands.
     */
    box: (params: BoxParams, meta: Meta): Result<OpResult> => this.primitive("solid.box", params, meta),
    cylinder: (params: CylinderParams, meta: Meta): Result<OpResult> => this.primitive("solid.cylinder", params, meta),
    sphere: (params: SphereParams, meta: Meta): Result<OpResult> => this.primitive("solid.sphere", params, meta),
    torus: (params: TorusParams, meta: Meta): Result<OpResult> => this.primitive("solid.torus", params, meta),
    /**
     * Upstream solid.thread: a screw thread on the round wall of a hole or a shaft (`face`), of the size named or the one
     * that fits the wall. Cosmetic, it is recorded on the body and changes no geometry (`State.threads`); `modeled: true`
     * sets the wall to the thread's size and cuts its groove. Tried first: a thread that does not fit, or would not build,
     * is refused and nothing lands.
     */
    thread: (params: ThreadParams, meta: Meta): Result<OpResult> =>
      this.mutate("solid.thread", params, meta, () => this.expressed("solid.thread", params, meta, (params, meta) => {
        const id = "solid.thread";
        const bad = paramsError(id, params);
        if (bad) return fail(bad);
        if (this.state.openSketch) return fail(disabled(id, "a sketch is being edited", "sketch.finish"));
        const face = this.surfaceRefs(id, "/face", "face", [params.face], undefined, true);
        if (!face.ok) return face;
        const p: Record<string, unknown> = { ...Object.fromEntries(Object.entries(params).filter(([, v]) => v !== undefined)), face: face.value.refs[0], ...(params.from !== undefined ? { from: threadPoint(params.from) } : {}) };
        return this.landTried(id, p, meta, params.modeled === true && params.start_on_face === undefined ? { start_on_face: true } : undefined);
      })),
    /**
     * Upstream solid.shell: a solid hollowed out, its walls `thickness` thick, the faces in `faces` opened (none: a closed
     * hollow body, `body` naming which when there are several). The outer faces keep their names; the inner side of a
     * wall is `<this step>:inner(<face>)`, and the rim round an opening keeps the opened face's name. Tried first: walls
     * the kernel cannot build, or builds wrong, are refused with the reason and nothing lands.
     */
    shell: (params: SolidShellParams, meta: Meta): Result<OpResult> =>
      this.mutate("solid.shell", params, meta, () => this.expressed("solid.shell", params, meta, (params, meta) => {
        const id = "solid.shell";
        const bad = paramsError(id, params);
        if (bad) return fail(bad);
        if (this.state.openSketch) return fail(disabled(id, "a sketch is being edited", "sketch.finish"));
        const faces = this.surfaceRefs(id, "/faces", "face", params.faces ?? []);
        if (!faces.ok) return faces;
        const p = this.shellParams({ ...params, faces: faces.value.refs }, this._activeComponent);
        const refused = this.shellBodyError(id, p, faces.value.makers, this._activeComponent);
        if (refused) return fail(refused);
        return this.landTried(id, p, meta, this.surfaceBodiesDecision(id, p));
      })),
    /**
     * Upstream solid.split_body: `body` cut into separate bodies by a plane (`plane`), several at once (`trim_planes`), a
     * face, its surface extended or as it is, whole bodies (`tool`) or curves of a `sketch`. The largest piece stays
     * the body: it keeps the name, unless `keep_name_at` puts that on another piece or a whole solid cuts, whose inside
     * keeps it (the first piece of a surface body, which has no volume). Each other piece is a body of a
     * solid.split_piece step of its own, named by `body_names` or `<body> (n)`, in one unit with the split. With
     * `trim_piece` only that piece of `trim_planes` is kept, as the body. Tried first: a tool that does not split the body
     * is refused and nothing lands.
     */
    splitBody: (params: SolidSplitBodyParams, meta: Meta): Result<OpResult> =>
      this.mutate("solid.split_body", params, meta, () => {
        const id = "solid.split_body";
        const bad = paramsError(id, params);
        if (bad) return fail(bad);
        if (this.state.openSketch) return fail(disabled(id, "a sketch is being edited", "sketch.finish"));
        const { body_name, body_names, ...sent } = Object.fromEntries(Object.entries(params).filter(([, v]) => v !== undefined));
        const named = this.splitParams(id, sent, this._activeComponent);
        if (!named.ok) return named;
        const p = named.value, decided = this.splitDecision(p), stepId = this.mintStep();
        const tried = this.trial(id, () => this.appendOp(id, p, meta, stepId, decided), stepId);
        if ("error" in tried) return fail(tried.error);
        const pieces = recordedPieces(tried.decided);
        if (!pieces) return this.appendOp(id, p, meta, stepId, decided);
        // An extension's rebuild amends the steps it made before by their names in the builder; pieces have none.
        if (this.owning !== null) return fail(disabled(id, "an extension's step cannot split a body into several yet", "trim_planes with trim_piece, which keeps one piece"));
        const given = body_names !== undefined ? (body_names as string[]) : body_name !== undefined ? [String(body_name)] : [];
        return this.landSplit(meta, stepId, { name: String(p["body"]), maker: decided["body"], several: p["trim_planes"] !== undefined }, pieces.map((made, i) => ({ made, piece: i ? null : undefined })), given, (record, m) => this.appendOp(id, p, m, stepId, { ...decided, ...facingOf(tried.decided), pieces: record }));
      }),
    /** The step solid.split_body writes per new body (NuoCAD's own); it is made by the split alone, and refused as a call. */
    splitPiece: (params: Record<string, unknown>, meta: Meta): Result<OpResult> =>
      this.mutate("solid.split_piece", params, meta, () => fail(paramsError("solid.split_piece", params) ?? disabled("solid.split_piece", "a piece of a split is made by the split itself", "solid.split_body"))),
    /**
     * Upstream solid.sweep: the sketch's profiles (as an extrude picks them; default every profile by the nesting rule)
     * swept along `path`, curve ids of `path_sketch` (planar curves and 3D wires alike) or `{sketch, curve}` for a curve of
     * another sketch, chained end to end from the end nearest the profile. `orientation`: perpendicular (the profile turns
     * with the path, the default), parallel (it keeps its plane) or a direction [x, y, z] it keeps pointing at. `twist`
     * (an angle or its expression, within 4 turns) turns the profile about the path evenly over its length. With
     * operation new a body of its own (`name`); join, cut and intersect apply it to `targets` as an extrude's tool. Tried
     * first: a sweep that would not build is refused, and nothing lands.
     */
    sweep: (params: SweepParams, meta: Meta): Result<OpResult> =>
      this.mutate("solid.sweep", params, meta, () => this.expressed("solid.sweep", params, meta, (params, meta) => {
        const id = "solid.sweep";
        const bad = paramsError(id, params);
        if (bad) return fail(bad);
        if (this.state.openSketch) return fail(disabled(id, "a sketch is being edited", "sketch.finish"));
        const given = params.sketch ?? this.lastSketch();
        if (!given) return fail(disabled(id, "no finished sketch on the path", "sketch.create, sketch.circle.center, sketch.finish"));
        // Sketches named by their names are recorded by their step ids, so a later rename keeps the sweep on them.
        const sketch = this.sketchByKey(given) ?? given;
        const unusable = this.sketchError(sketch, id);
        if (unusable) return fail(unusable);
        const picks = this.profilePicksError(id, sketch, params.profiles);
        if (picks) return fail(picks);
        const pathSketch = this.sketchByKey(params.path_sketch) ?? params.path_sketch;
        const pathUnusable = this.sketchError(pathSketch, id);
        if (pathUnusable) return fail(pathUnusable);
        const path: SweepPathEntry[] = [];
        for (const e of typeof params.path === "string" ? [params.path] : params.path) {
          if (typeof e === "string") {
            path.push(e);
            continue;
          }
          const other = this.sketchByKey(e.sketch) ?? e.sketch;
          const otherUnusable = this.sketchError(other, id);
          if (otherUnusable) return fail(otherUnusable);
          path.push(other === pathSketch ? e.curve : { sketch: other, curve: e.curve });
        }
        const unknown = this.sweepPathError(id, pathSketch, path);
        if (unknown) return fail(unknown);
        const body = this.solidToolTarget(id, params.operation, params.targets, params.name, params.target_features);
        if ("error" in body) return fail(body.error);
        const p: Record<string, unknown> = { sketch, path_sketch: pathSketch, path, ...(body.name !== undefined ? { name: body.name } : {}) };
        if (params.profiles !== undefined) p["profiles"] = params.profiles;
        const orientation = sweepOrientationParam(params.orientation);
        if (orientation !== "perpendicular") p["orientation"] = orientation;
        if (params.twist !== undefined) p["twist"] = params.twist;
        if (params.operation !== undefined) p["operation"] = params.operation;
        if (params.targets !== undefined) p["targets"] = params.targets;
        if (params.target_features !== undefined) p["target_features"] = params.target_features;
        return this.commitSolidTool(id, p, meta, this.withMitres(composeDecided(this.extrudeDecision(p)?.["profiles"], this.targetsDecision(p)), p));
      })),
  };

  /** Surface bodies (docs/plans/2026-12-07-surfaces.md): bodies with open edges, walls without caps, and Thicken, which
   *  grows one into a solid. */
  readonly surface = {
    /**
     * Upstream surface.extrude: sketch curves swept straight along the sketch's normal into a surface body (walls only, no
     * caps). `curves`: chains of curves meeting end to end, open or closed; `profiles` (the default when no curves are
     * given): the regions' boundaries, merged where picked regions touch. Each wall faces the curve's direction crossed with
     * the sketch's normal, so out of a profile. `extent` and `direction` as solid.extrude. Refused while a sketch is open.
     */
    extrude: (params: { sketch?: string; curves?: string[]; profiles?: "all" | (number | { curves: string[] } | { point: [number, number] })[]; distance: number; extent?: "distance" | "symmetric"; direction?: "positive" | "negative"; name?: string }, meta: Meta): Result<OpResult> =>
      this.mutate("surface.extrude", params, meta, () => this.expressed("surface.extrude", params, meta, (params, meta) => {
        const id = "surface.extrude";
        const bad = paramsError(id, params);
        if (bad) return fail(bad);
        if (this.state.openSketch) return fail(disabled(id, "a sketch is being edited", "sketch.finish"));
        const sketch = params.sketch ?? this.lastSketch();
        if (!sketch) return fail(disabled(id, "no finished sketch on the path", "sketch.create, sketch.line, sketch.finish"));
        const unusable = this.sketchError(sketch, id);
        if (unusable) return fail(unusable);
        const picks = this.profilePicksError(id, sketch, params.profiles);
        if (picks) return fail(picks);
        const unknown = this.curvesError(id, sketch, params.curves);
        if (unknown) return fail(unknown);
        const none = this.sheetProfilesError(id, sketch, params.curves);
        if (none) return fail(none);
        const name = params.name ?? this.freshBodyName();
        const taken = this.namesHeld();
        if (taken.has(name)) return fail(badParams(id, "/name", `a name no other body uses (taken: ${[...taken].join(", ")})`, name));
        const p: Record<string, unknown> = { sketch, distance: params.distance, name };
        if (params.curves !== undefined) p["curves"] = params.curves;
        if (params.profiles !== undefined) p["profiles"] = params.profiles;
        if (params.extent) p["extent"] = params.extent;
        if (params.direction) p["direction"] = params.direction;
        return this.appendOp(id, p, meta, this.mintStep(), this.sheetDecision(p));
      })),
    /**
     * Upstream surface.revolve (surface.rs at b01cd951, slice T3): sketch curves (`curves`) and/or profiles turned about
     * `axis` into a surface body with no caps, by `angle` (default 360), `angle2` or `symmetric` as solid.revolve's. Each
     * face faces as Surface Extrude's would (`faced`, default true); a full turn that closes stays a surface body unless
     * `stays_surface` is false. Tried first, as solid.revolve.
     */
    revolve: (params: SurfaceRevolveParams, meta: Meta): Result<OpResult> =>
      this.mutate("surface.revolve", params, meta, () => {
        const id = "surface.revolve";
        const bad = paramsError(id, params);
        if (bad) return fail(bad);
        if (this.state.openSketch) return fail(disabled(id, "a sketch is being edited", "sketch.finish"));
        const sketch = params.sketch ?? this.lastSketch();
        if (!sketch) return fail(disabled(id, "no finished sketch on the path", "sketch.create, sketch.line, sketch.finish"));
        const unusable = this.sketchError(sketch, id, this._activeComponent);
        if (unusable) return fail(unusable);
        const picks = this.profilePicksError(id, sketch, params.profiles);
        if (picks) return fail(picks);
        const unknown = this.curvesError(id, sketch, params.curves);
        if (unknown) return fail(unknown);
        const name = params.name ?? this.freshBodyName();
        const taken = this.namesHeld();
        if (taken.has(name)) return fail(badParams(id, "/name", `a name no other body uses (taken: ${[...taken].join(", ")})`, name));
        const p: Record<string, unknown> = { sketch, axis: params.axis, name };
        for (const k of ["curves", "profiles", "angle", "angle2", "direction", "symmetric", "faced", "whole_curves", "stays_surface"] as const) if (params[k] !== undefined) p[k] = params[k];
        const refs = this.revolveRefs(id, p);
        if (!refs.ok) return refs;
        return this.landTried(id, refs.value, meta, this.sheetDecision(refs.value));
      }),
    /**
     * Upstream surface.sweep (surface.rs at b01cd951, slice T3): sketch curves (`curves`) and/or profiles carried along
     * `path` as solid.sweep's into a surface body with no caps; each wall faces as Surface Extrude's would; a sweep whose
     * shells close stays a surface body unless `stays_surface` is false. Tried first, as solid.sweep.
     */
    sweep: (params: SurfaceSweepParams, meta: Meta): Result<OpResult> =>
      this.mutate("surface.sweep", params, meta, () => {
        const id = "surface.sweep";
        const bad = paramsError(id, params);
        if (bad) return fail(bad);
        if (this.state.openSketch) return fail(disabled(id, "a sketch is being edited", "sketch.finish"));
        const unusable = this.sketchError(params.sketch, id, this._activeComponent) ?? this.sketchError(params.path_sketch, id, this._activeComponent) ?? this.pathError(id, params.path_sketch, params.path);
        if (unusable) return fail(unusable);
        // Upstream #35787: a curve of a 3D sketch lies on no plane of its own to be moved from.
        const model = this.state.sketches.get(params.sketch)?.model;
        const wire = params.curves?.findIndex((c) => model !== undefined && wireById(model, c) !== undefined) ?? -1;
        if (wire >= 0) return fail({ code: "BadParams", what: `${id}: the profile curve \`${params.curves![wire]}\` is drawn in a 3D sketch, and a surface sweep takes its profile from a sketch on a plane: draw the profile in a sketch on the plane it lies in, then sweep that`, recovery: "fix the arguments and retry; nothing was changed", sideEffects: "none", context: { id, pointer: `/curves/${wire}` } });
        const picks = this.profilePicksError(id, params.sketch, params.profiles) ?? this.curvesError(id, params.sketch, params.curves);
        if (picks) return fail(picks);
        const name = params.name ?? this.freshBodyName();
        const taken = this.namesHeld();
        if (taken.has(name)) return fail(badParams(id, "/name", `a name no other body uses (taken: ${[...taken].join(", ")})`, name));
        const p: Record<string, unknown> = { sketch: params.sketch, path_sketch: params.path_sketch, path: params.path, name };
        for (const k of ["curves", "profiles", "orientation", "scale", "whole_curves", "stays_surface"] as const) if (params[k] !== undefined) p[k] = params[k];
        return this.landTried(id, p, meta, this.sheetDecision(p));
      }),
    /**
     * Upstream surface.loft (surface.rs at b01cd951, slice T3): a surface body through `sections` in order, each one
     * chain of its sketch's curves (`curves`) or one profile without holes; all open or all closed; ruled between two,
     * smooth through more; no caps. Each wall faces out of the region closed sections bound, or as Surface Extrude's
     * would (`faced`, default true); a loft whose shells close stays a surface unless `stays_surface` is false.
     */
    loft: (params: SurfaceLoftParams, meta: Meta): Result<OpResult> =>
      this.mutate("surface.loft", params, meta, () => {
        const id = "surface.loft";
        const bad = paramsError(id, params);
        if (bad) return fail(bad);
        if (this.state.openSketch) return fail(disabled(id, "a sketch is being edited", "sketch.finish"));
        const unusable = this.sectionsError(id, params.sections);
        if (unusable) return fail(unusable);
        const name = params.name ?? this.freshBodyName();
        const taken = this.namesHeld();
        if (taken.has(name)) return fail(badParams(id, "/name", `a name no other body uses (taken: ${[...taken].join(", ")})`, name));
        const p: Record<string, unknown> = { sections: params.sections, name };
        for (const k of ["faced", "stays_surface"] as const) if (params[k] !== undefined) p[k] = params[k];
        return this.landTried(id, p, meta, withSectionProfiles(undefined, this.loftDecision(p)));
      }),
    /**
     * Upstream surface.thicken: the surface body grown into a solid along its faces' normals by `thickness` (negative:
     * against them), or half each way when `symmetric`. The surface stays. With operation new the solid is a body of its
     * own (`name`, default the next free BodyN); a join, cut or intersect applies it to `targets` as an extrude's does
     * (default: every body before the step; a join leaves the surface bodies out, a cut too when it has a solid to cut and
     * else fails on any other surface its tool meets, an intersect only its own and fails on any other, as upstream's
     * apply_traced_with). Refused for a body that is closed already.
     */
    thicken: (params: { bodies: string[]; thickness: number; symmetric?: boolean; operation?: "new" | "join" | "cut" | "intersect"; targets?: string[]; target_features?: string[]; name?: string }, meta: Meta): Result<OpResult> =>
      this.mutate("surface.thicken", params, meta, () => this.expressed("surface.thicken", params, meta, (params, meta) => {
        const id = "surface.thicken";
        const bad = paramsError(id, params);
        if (bad) return fail(bad);
        if (this.state.openSketch) return fail(disabled(id, "a sketch is being edited", "sketch.finish"));
        const surface = this.surfaceBodyError(id, "/bodies/0", params.bodies[0]!);
        if (surface) return fail(surface);
        const targets = this.targetsError(id, "/targets", params.targets) ?? this.featuresError(id, params);
        if (targets) return fail(targets);
        const named = namesTargets({ ...params });
        // An intersect's default scope leaves the thicken's own surface out and refuses any other (replay boolScope).
        if (params.operation === "intersect" && !named && !this.hasSolidBody()) return fail(disabled(id, "no solid body to intersect: the design has only surface bodies", "operation new"));
        // Only a thicken that makes a body takes a name: a new body, or a join with no targets and no solid to join.
        const operation = params.operation ?? "new";
        const makes = operation === "new" || (operation === "join" && !named && !this.hasSolidBody());
        if (params.name !== undefined && !makes) return fail(badParams(id, "/name", "absent: a join while the design has solids joins the ones it touches and makes no body to name", params.name));
        const name = params.name ?? (makes ? this.freshBodyName() : undefined);
        const taken = this.namesHeld();
        if (name !== undefined && taken.has(name)) return fail(badParams(id, "/name", `a name no other body uses (taken: ${[...taken].join(", ")})`, name));
        const p: Record<string, unknown> = { bodies: [...params.bodies], thickness: params.thickness, ...(name !== undefined ? { name } : {}) };
        if (params.symmetric !== undefined) p["symmetric"] = params.symmetric;
        if (params.operation !== undefined) p["operation"] = params.operation;
        if (params.targets !== undefined) p["targets"] = params.targets;
        if (params.target_features !== undefined) {
          p["target_features"] = params.target_features;
          return this.landTried(id, p, meta, this.thickenDecision(p));
        }
        return this.appendOp(id, p, meta, this.mintStep(), this.thickenDecision(p));
      })),
    /**
     * Upstream surface.stitch: surface bodies sewn into one along the edges where they meet within `tolerance` (0, the
     * default: tight, a millionth of the bodies' size); a solid where they close. The first body keeps its name, and the
     * others are gone into it; `name` makes the result a body of its own instead. A result left open is reported in the
     * step's warning unless `allow_open` says it is meant. With `stays_surface` a result that closes stays a surface body
     * (no volume), to be trimmed or thickened further, until a stitch without it (of that body alone too) makes the solid.
     */
    stitch: (params: { bodies?: string[]; body_features?: string[]; tolerance?: number; allow_open?: boolean; stays_surface?: boolean; name?: string }, meta: Meta): Result<OpResult> =>
      this.mutate("surface.stitch", params, meta, () => {
        const id = "surface.stitch";
        const bad = paramsError(id, params);
        if (bad) return fail(bad);
        if (this.state.openSketch) return fail(disabled(id, "a sketch is being edited", "sketch.finish"));
        const bodies = this.targetsError(id, "/bodies", params.bodies) ?? (params.body_features ? this.featuresError(id, params) : this.stitchAloneError(id, params.bodies));
        if (bodies) return fail(bodies);
        const taken = this.namesHeld();
        if (params.name !== undefined && taken.has(params.name)) return fail(badParams(id, "/name", `a name no other body uses (taken: ${[...taken].join(", ")})`, params.name));
        const p: Record<string, unknown> = {};
        for (const k of ["bodies", "body_features"] as const) if (params[k] !== undefined) p[k] = [...params[k]];
        if (params.tolerance !== undefined) p["tolerance"] = params.tolerance;
        if (params.allow_open !== undefined) p["allow_open"] = params.allow_open;
        if (params.stays_surface !== undefined) p["stays_surface"] = params.stays_surface;
        if (params.name !== undefined) p["name"] = params.name;
        return this.landTried(id, p, meta, this.surfaceBodiesDecision(id, p));
      }),
    /**
     * Upstream surface.unstitch: the faces `faces` names (`{step, role}`; default every face) taken out of `body`, a sheet
     * each, into a new surface body (`name`, default the next free BodyN; upstream makes a body per face, NuoCAD one body
     * per step with the sheets inside). The faces left stay together under the body's name; a body with none left is
     * gone. A solid comes apart into surfaces.
     */
    unstitch: (params: { body: string; faces?: EntityRef[]; name?: string }, meta: Meta): Result<OpResult> =>
      this.mutate("surface.unstitch", params, meta, () => this.bodyFacesOp("surface.unstitch", params, meta)),
    /** Upstream surface.reverse_normal: the faces `faces` names (default all of them) of surface body `body` turned over.
     *  A solid's faces face out, and are refused. */
    reverseNormal: (params: { body: string; faces?: EntityRef[] }, meta: Meta): Result<OpResult> =>
      this.mutate("surface.reverse_normal", params, meta, () => this.bodyFacesOp("surface.reverse_normal", params, meta)),
    /**
     * Upstream surface.offset: copies of the faces `faces` names (`{step, role}`, all on one body), each moved `distance`
     * along its normals (negative: against them; 0 copies them), joined where neighbours' offsets meet within
     * `tolerance` (default 0.01 mm), into a new surface body (`name`). `chain`: each face's whole smooth chain of
     * neighbours. A result whose shells close stays a surface unless `stays_surface` is false.
     */
    offset: (params: { faces: EntityRef[]; distance: number; chain?: boolean; tolerance?: number; stays_surface?: boolean; name?: string }, meta: Meta): Result<OpResult> =>
      this.mutate("surface.offset", params, meta, () => {
        const id = "surface.offset";
        const bad = paramsError(id, params);
        if (bad) return fail(bad);
        if (this.state.openSketch) return fail(disabled(id, "a sketch is being edited", "sketch.finish"));
        const faces = this.surfaceRefs(id, "/faces", "face", params.faces);
        if (!faces.ok) return faces;
        if (new Set(faces.value.makers).size > 1) return fail(badParams(id, "/faces", "faces of one body", params.faces));
        const name = params.name ?? this.freshBodyName();
        const taken = this.namesHeld();
        if (taken.has(name)) return fail(badParams(id, "/name", `a name no other body uses (taken: ${[...taken].join(", ")})`, name));
        const p: Record<string, unknown> = { faces: faces.value.refs, distance: params.distance, name };
        if (params.chain !== undefined) p["chain"] = params.chain;
        if (params.tolerance !== undefined) p["tolerance"] = params.tolerance;
        if (params.stays_surface !== undefined) p["stays_surface"] = params.stays_surface;
        return this.landTried(id, p, meta, undefined);
      }),
    /**
     * Upstream surface.patch: a new surface body (`name`) that fills an opening. With `edges` (`{step, role}`, a closed
     * loop of a body's open edges, end to end): one face on them, the plane where the loop lies in one, else a smooth
     * surface meeting each face beside the loop as `continuity` asks (g0, g1 or g2: one word, a list of `{edge, g}`, the
     * rest g0, or `{all, edges}`), through `points` (at most 64), its middle made fuller by `crown` (−0.9…3) times the
     * loop's size. Without edges: a flat face on each region of `sketch` (default the last finished) that `profiles`
     * picks (default all).
     */
    patch: (params: { sketch?: string; profiles?: "all" | (number | { curves: string[] } | { point: [number, number] })[]; edges?: EntityRef[]; continuity?: unknown; points?: [number, number, number][]; crown?: number; name?: string }, meta: Meta): Result<OpResult> =>
      this.mutate("surface.patch", params, meta, () => {
        const id = "surface.patch";
        const bad = paramsError(id, params);
        if (bad) return fail(bad);
        if (this.state.openSketch) return fail(disabled(id, "a sketch is being edited", "sketch.finish"));
        const name = params.name ?? this.freshBodyName();
        const taken = this.namesHeld();
        if (taken.has(name)) return fail(badParams(id, "/name", `a name no other body uses (taken: ${[...taken].join(", ")})`, name));
        const p: Record<string, unknown> = { name };
        if (params.crown !== undefined) p["crown"] = params.crown;
        if (params.edges !== undefined) {
          const edges = this.surfaceRefs(id, "/edges", "edge", params.edges);
          if (!edges.ok) return edges;
          p["edges"] = edges.value.refs;
          // An entry of continuity names its edge as `edges` did; recorded by the roles `edges` recorded.
          if (params.continuity !== undefined) p["continuity"] = recordedContinuity(params.continuity, params.edges, edges.value.refs);
          if (params.points !== undefined) p["points"] = params.points;
          return this.landTried(id, p, meta, patchDecision(p));
        }
        const sketch = params.sketch ?? this.lastSketch();
        if (!sketch) return fail(disabled(id, "no finished sketch on the path", "sketch.create, sketch.line, sketch.finish"));
        const unusable = this.sketchError(sketch, id, this._activeComponent);
        if (unusable) return fail(unusable);
        const picks = this.profilePicksError(id, sketch, params.profiles);
        if (picks) return fail(picks);
        p["sketch"] = sketch;
        if (params.profiles !== undefined) p["profiles"] = params.profiles;
        return this.landTried(id, p, meta, this.sheetDecision(p));
      }),
    /**
     * Upstream surface.trim: surface body `body` cut, and what `keep` picks kept (one point: its side of the cut; several:
     * the pieces they lie on). The cut is a `plane` (XY, XZ, YZ or {origin, normal}), a `tool` ({body}: a whole cutting
     * sheet; a face {step, role}: its surface extended), or a sketch's `curves` swept through the surface along the
     * sketch's normal or `direction`. With `with` (another surface body) each is cut by the other and `keep_with` picks
     * what stays of it; `stitch` sews the two kept pieces into `body`.
     */
    trim: (params: TrimParams, meta: Meta): Result<OpResult> =>
      this.mutate("surface.trim", params, meta, () => {
        const id = "surface.trim";
        const bad = paramsError(id, params);
        if (bad) return fail(bad);
        if (this.state.openSketch) return fail(disabled(id, "a sketch is being edited", "sketch.finish"));
        const body = this.surfaceBodyError(id, "/body", params.body);
        if (body) return fail(body);
        const p: Record<string, unknown> = { body: params.body, keep: params.keep };
        if (params.with !== undefined) {
          const other = this.surfaceBodyError(id, "/with", params.with);
          if (other) return fail(other);
          p["with"] = params.with;
          p["keep_with"] = params.keep_with;
          if (params.stitch !== undefined) p["stitch"] = params.stitch;
          if (params.extend !== undefined) p["extend"] = params.extend;
        } else if (params.plane !== undefined) p["plane"] = params.plane;
        else if (params.tool !== undefined) {
          const t = trimTool(params.tool)!;
          if ("body" in t) {
            const cutter = this.targetsError(id, "/tool/body", [t.body]);
            if (cutter) return fail({ ...cutter, context: { ...cutter.context, pointer: "/tool/body" } });
            if (t.body === params.body) return fail(badParams(id, "/tool/body", "another body: the cutting body must be another body", t.body));
            p["tool"] = { body: t.body };
          } else {
            const face = this.surfaceRefs(id, "/tool", "face", [t.face]);
            if (!face.ok) return face;
            p["tool"] = face.value.refs[0];
          }
        } else if (params.curves !== undefined) {
          const sketch = params.curves.sketch;
          const unusable = this.sketchError(sketch, id, this._activeComponent);
          if (unusable) return fail(unusable);
          const unknown = this.curvesError(id, sketch, params.curves.curves);
          if (unknown) return fail({ ...unknown, context: { ...unknown.context, pointer: `/curves${String(unknown.context?.["pointer"] ?? "")}` } });
          p["curves"] = { ...params.curves };
        }
        return this.landTried(id, p, meta, { ...this.surfaceBodiesDecision(id, p), ...trimDecision(p) });
      }),
    /**
     * Upstream surface.untrim: face `face` ({step, role}) with holes taken away (`holes`: "all", the default, or an edge
     * {step, role} on each inner loop to remove) and, with `outer`, its outer boundary given back (a free-form surface's
     * own bounds, an analytic surface's span of the face). The face comes out as a new surface body (`name`), or, with
     * `in_place`, is untrimmed where it is in its surface body.
     */
    untrim: (params: UntrimParams, meta: Meta): Result<OpResult> =>
      this.mutate("surface.untrim", params, meta, () => {
        const id = "surface.untrim";
        const bad = paramsError(id, params);
        if (bad) return fail(bad);
        if (this.state.openSketch) return fail(disabled(id, "a sketch is being edited", "sketch.finish"));
        const face = this.surfaceRefs(id, "/face", "face", [params.face]);
        if (!face.ok) return face;
        const p: Record<string, unknown> = { face: face.value.refs[0] };
        if (params.holes !== undefined && params.holes !== "all") {
          const holes = this.surfaceRefs(id, "/holes", "edge", params.holes);
          if (!holes.ok) return holes;
          const off = holes.value.makers.findIndex((m) => m !== face.value.makers[0]);
          if (off >= 0) return fail(badParams(id, `/holes/${off}`, "an edge of the face's body", params.holes[off]));
          p["holes"] = holes.value.refs;
        } else if (params.holes !== undefined) p["holes"] = params.holes;
        if (params.outer !== undefined) p["outer"] = params.outer;
        if (params.in_place) {
          const held = [...this.state.bodies.values()].find((b) => b.maker === face.value.makers[0]);
          if (held && this.replayer.measure(held.body).closed) return fail(badParams(id, "/in_place", "false: a solid's face is copied out (in place untrims a surface body's face)", true));
          p["in_place"] = true;
        } else {
          const name = params.name ?? this.freshBodyName();
          if (this.namesHeld().has(name)) return fail(badParams(id, "/name", `a name no other body uses (taken: ${[...this.namesHeld()].join(", ")})`, name));
          p["name"] = name;
          if (params.in_place !== undefined) p["in_place"] = false;
        }
        return this.landTried(id, p, meta, undefined);
      }),
    /**
     * Upstream surface.extend: a surface body grown past its open edges `edges` ({step, role}, all on one body):
     * `distance` mm across the surface, or `up_to` a plane, a whole body ({body}), a face ({step, role}, its surface
     * extended) or "bounds" (the surface's own bounds). `mode`: natural (the surface itself continued; the default),
     * tangent (G1), curvature (G2), or law (a ruled strip off the edges at `angle` degrees to the surface). `neighbours`
     * (default true): a planar face's edges beside a moved edge lengthened to meet it. A result whose shells close stays a
     * surface unless `stays_surface` is false.
     */
    extend: (params: ExtendParams, meta: Meta): Result<OpResult> =>
      this.mutate("surface.extend", params, meta, () => {
        const id = "surface.extend";
        const bad = paramsError(id, params);
        if (bad) return fail(bad);
        if (this.state.openSketch) return fail(disabled(id, "a sketch is being edited", "sketch.finish"));
        const edges = this.surfaceRefs(id, "/edges", "edge", params.edges);
        if (!edges.ok) return edges;
        if (new Set(edges.value.makers).size > 1) return fail(badParams(id, "/edges", "edges of one surface body", params.edges));
        const held = [...this.state.bodies.values()].find((b) => b.maker === edges.value.makers[0]);
        if (held && this.replayer.measure(held.body).closed) return fail(badParams(id, "/edges", "open edges of a surface body (a solid has none)", params.edges));
        const p: Record<string, unknown> = { edges: edges.value.refs };
        for (const k of ["distance", "mode", "angle", "extend_target", "neighbours", "stays_surface"] as const) if (params[k] !== undefined) p[k] = params[k];
        if (params.up_to !== undefined) {
          const t = trimTool(params.up_to);
          if (t && "body" in t) {
            const stop = this.targetsError(id, "/up_to/body", [t.body]);
            if (stop) return fail({ ...stop, context: { ...stop.context, pointer: "/up_to/body" } });
            if (held && this.state.bodies.get(t.body)?.maker === held.maker) return fail(badParams(id, "/up_to/body", "another body: a surface can't extend up to itself", t.body));
            p["up_to"] = { body: t.body };
          } else if (t) {
            const face = this.surfaceRefs(id, "/up_to", "face", [t.face]);
            if (!face.ok) return face;
            p["up_to"] = face.value.refs[0];
          } else p["up_to"] = params.up_to;
        }
        return this.landTried(id, p, meta, this.surfaceBodiesDecision(id, p));
      }),
    /**
     * Upstream surface.ruled: a new surface body (`name`) of strips hanging off a chain of one body's edges (`edges`,
     * {step, role}, open or closed), each ruled by straight lines `distance` mm long: along the normal of the face beside
     * each edge (`mode` normal, the default), continuing that face (tangent), `angle` degrees from `direction` (else the
     * face's normal) turned away from the face (angle: a draft), or along `direction`. `face` ({step, role}) is the face the
     * directions come from (default: the face beside the most edges); `flip` turns the rulings round. Sharp corners are
     * mitred. A result whose shells close stays a surface unless `stays_surface` is false.
     */
    ruled: (params: RuledParams, meta: Meta): Result<OpResult> =>
      this.mutate("surface.ruled", params, meta, () => {
        const id = "surface.ruled";
        const bad = paramsError(id, params);
        if (bad) return fail(bad);
        if (this.state.openSketch) return fail(disabled(id, "a sketch is being edited", "sketch.finish"));
        const edges = this.surfaceRefs(id, "/edges", "edge", params.edges);
        if (!edges.ok) return edges;
        if (new Set(edges.value.makers).size > 1) return fail(badParams(id, "/edges", "edges of one body", params.edges));
        const p: Record<string, unknown> = { edges: edges.value.refs, distance: params.distance };
        if (params.face !== undefined) {
          const face = this.surfaceRefs(id, "/face", "face", [params.face]);
          if (!face.ok) return face;
          if (face.value.makers[0] !== edges.value.makers[0]) return fail(badParams(id, "/face", "a face of the edges' body", params.face));
          p["face"] = face.value.refs[0];
        }
        const name = params.name ?? this.freshBodyName();
        const taken = this.namesHeld();
        if (taken.has(name)) return fail(badParams(id, "/name", `a name no other body uses (taken: ${[...taken].join(", ")})`, name));
        for (const k of ["mode", "angle", "direction", "flip", "corners", "far", "stays_surface"] as const) if (params[k] !== undefined) p[k] = params[k];
        p["name"] = name;
        return this.landTried(id, p, meta, undefined);
      }),
    /**
     * Upstream surface.blend: a new surface body (`name`) spanning two open chains of edges, `from` and `to` ({step, role}
     * each, one chain of one body each, two bodies), bounded by them and the two straight lines joining their ends, meeting
     * the faces beside each chain as `continuity` asks ([from, to], g0, g1 or g2; default g1 both). `seam` ([from, to],
     * points or null): the end of each chain its stations start from (default: the pairing that does not twist).
     * `stitch` sews the blend onto both bodies into the one body `name`, both gone.
     */
    blend: (params: BlendParams, meta: Meta): Result<OpResult> =>
      this.mutate("surface.blend", params, meta, () => {
        const id = "surface.blend";
        const bad = paramsError(id, params);
        if (bad) return fail(bad);
        if (this.state.openSketch) return fail(disabled(id, "a sketch is being edited", "sketch.finish"));
        const p: Record<string, unknown> = {};
        const makers: string[] = [];
        for (const k of ["from", "to"] as const) {
          const edges = this.surfaceRefs(id, `/${k}`, "edge", params[k]);
          if (!edges.ok) return edges;
          if (new Set(edges.value.makers).size > 1) return fail(badParams(id, `/${k}`, "edges of one body", params[k]));
          p[k] = edges.value.refs;
          makers.push(edges.value.makers[0]!);
        }
        if (makers[0] === makers[1]) return fail(badParams(id, "/to", "edges of another body: a blend spans two bodies", params.to));
        const name = params.name ?? this.freshBodyName();
        const taken = this.namesHeld();
        if (taken.has(name)) return fail(badParams(id, "/name", `a name no other body uses (taken: ${[...taken].join(", ")})`, name));
        for (const k of ["continuity", "bulge", "align", "seam", "stitch"] as const) if (params[k] !== undefined) p[k] = params[k];
        p["name"] = name;
        return this.landTried(id, p, meta, undefined);
      }),
    /**
     * Upstream surface.boundary: a new surface body (`name`). A loop patch through 2 to 4 of `sketch`'s curves (`curves`,
     * default sketch the last finished): two are the sides of a bridge, the straight lines between their ends closing
     * it; three or four run round a loop end to end, in order. The patch is the loop's flat face in the sketch's plane
     * (every `continuity` holds there exactly); with `crown` (two curves only) its middle bows out of the plane. A network:
     * `u` (two or more curves one way, lofted through) and `v` (crossing every u-curve: a surface through all of them),
     * each entry a curve id of `sketch`, `{sketch?, curves}` (a chain of a sketch's curves) or `{point}`.
     */
    boundary: (params: BoundaryParams, meta: Meta): Result<OpResult> =>
      this.mutate("surface.boundary", params, meta, () => {
        const id = "surface.boundary";
        const bad = paramsError(id, params);
        if (bad) return fail(bad);
        if (this.state.openSketch) return fail(disabled(id, "a sketch is being edited", "sketch.finish"));
        const refused = this.boundaryError(id, params as unknown as Record<string, unknown>);
        if (refused) return fail(refused);
        const name = params.name ?? this.freshBodyName();
        const taken = this.namesHeld();
        if (taken.has(name)) return fail(badParams(id, "/name", `a name no other body uses (taken: ${[...taken].join(", ")})`, name));
        const p: Record<string, unknown> = {};
        // The sketch bare curve ids name: given, else the last finished.
        const needsSketch = params.u === undefined || [...params.u, ...(params.v ?? [])].some((e) => typeof e === "string" || ("curves" in e && e.sketch === undefined));
        if (needsSketch) p["sketch"] = params.sketch ?? this.lastSketch();
        for (const k of ["curves", "continuity", "crown", "samples", "u", "v", "operation"] as const) if (params[k] !== undefined) p[k] = params[k];
        p["name"] = name;
        return this.landTried(id, p, meta, undefined);
      }),
    /**
     * Upstream surface.fillet: an exact rolling-ball round of `radius` where two bodies meet, `a` and `b` ({body, point}
     * each: a body by name, and a point on it whose side of the other is kept; one of them may be a solid, whose face at
     * the point the ball rolls on, and which never changes). `trim`: both (default; each surface cut back and sewn to the
     * round, one body under a's name, b gone), first (only a), none (the round alone, a new body `name`). With a solid,
     * both and first alike cut back only the surface, under its name.
     */
    fillet: (params: SurfaceFilletParams, meta: Meta): Result<OpResult> =>
      this.mutate("surface.fillet", params, meta, () => this.cornerOp("surface.fillet", params as unknown as Record<string, unknown>, meta)),
    /**
     * Upstream surface.chamfer: a flat bevel where two bodies meet, as surface.fillet: `distance` back along each surface,
     * or along the reference surface with `distance2` (along the other) or `angle` (degrees, the bevel to the reference).
     * The reference is the surface whose normal at the seam's middle points most up (+Z); `flip`: most down.
     */
    chamfer: (params: SurfaceChamferParams, meta: Meta): Result<OpResult> =>
      this.mutate("surface.chamfer", params, meta, () => this.cornerOp("surface.chamfer", params as unknown as Record<string, unknown>, meta)),
    /**
     * Upstream surface.fair: the B-spline faces `faces` names (`{step, role}`; default every face) of `body` faired in
     * place: each face's inner control points move to lower its thin-plate (bending) energy, `strength` (0 to 1, default
     * 1: the whole least-squares step) of a step at a time for at most `iterations` (1 to 1000, default 1) steps, no control
     * point further than `tolerance` (mm; default a thousandth of the body's size), so the face stays that close to where
     * it was. `keep_edges` (default true) holds the row next to each edge too, so the face keeps meeting its neighbours in
     * tangent as well as position. The body keeps its name and every face, edge and corner. A face that is not a
     * B-spline (a plane, cylinder, cone, sphere, torus or revolution) is refused.
     */
    fair: (params: SurfaceFairParams, meta: Meta): Result<OpResult> =>
      this.mutate("surface.fair", params, meta, () => this.bodyFacesOp("surface.fair", params, meta)),
    /**
     * Upstream surface.match: a face of surface body `body` (`faces`, `{step, role}` on one face; default its first) is
     * rebuilt so that its side nearest the chain of `target`'s edges `edges` lies on that chain and meets the target's
     * surface there at `order` (g1, the default and the only one built: the tangent plane; upstream's default g2 is
     * refused), while the side opposite keeps its place and its tangent. Of the surfaces that do, the one closest to the
     * original is kept. The body keeps its name, and its other faces stay, joined to the rebuilt one wherever that still
     * runs along the edge they shared; a warning says where it no longer does, where it crosses one of them, and where
     * faces were turned over with it. `keep_other_faces: false` leaves the rebuilt face alone in the body.
     */
    match: (params: SurfaceMatchParams, meta: Meta): Result<OpResult> =>
      this.mutate("surface.match", params, meta, () => this.matchOp(params as unknown as Record<string, unknown>, meta)),
  };

  /** Mesh bodies (step M2 of docs/plans/2026-11-18-extensions-mesh-assemblies.md). */
  readonly mesh = {
    /** Upstream mesh.convert (decision 44, the faceted solid): a closed mesh body rebuilt as a solid of flat faces under
     *  its name, sewn within `tolerance` mm (default 0.05). The step records the step that built the body. */
    convert: (params: Record<string, unknown>, meta: Meta): Result<OpResult> =>
      this.mutate("mesh.convert", params, meta, () => {
        const id = "mesh.convert";
        const bad = paramsError(id, params);
        if (bad) return fail(bad);
        if (this.state.openSketch) return fail(disabled(id, "a sketch is being edited", "sketch.finish"));
        const name = params["body"] as string;
        const held = this.state.bodies.get(name);
        if (!held) return fail(badParams(id, "/body", `a mesh body of the design (no body \`${name}\`)`, name));
        if (!isMeshBody(held.body)) return fail(badParams(id, "/body", `a mesh body: \`${name}\` is already ${this.replayer.measure(held.body).closed ? "a solid" : "a surface"} body, there is nothing to convert`, name));
        if (held.component !== this._activeComponent) {
          const comp = this.state.components.get(held.component)?.name ?? held.component;
          return fail(disabled(id, `the mesh body is in component '${comp}': activate component '${comp}' first`, "component.activate"));
        }
        if (held.body.kind === "surface") return fail(badParams(id, "/body", `a closed mesh body: ${name} is a mesh surface (${held.body.defects.open} open edges${held.body.defects.overShared ? `, ${held.body.defects.overShared} over-shared` : ""}), which encloses no volume; import it again with a larger gap to close it`, name));
        const p: Record<string, unknown> = { body: name };
        for (const k of ["tolerance", "method", "repair"] as const) if (params[k] !== undefined) p[k] = params[k];
        return this.appendOp(id, p, meta, this.mintStep(), { body: held.step, ...this.boundMaker(held) });
      }),
  };

  /** spec/cad-api.ts EditOps: the namespace listCommands names for edit.undo and edit.redo. */
  readonly edit = {
    undo: (meta: Meta): Result<OpResult> => this.undo(meta),
    redo: (meta: Meta): Result<OpResult> => this.redo(meta),
  };

  readonly inspect = {
    measure: ((params: MeasureParams) => this.read("inspect.measure", params)) as CadOps["inspect"]["measure"],
    clearance: (params: ClearanceParams = {}): Result<ClearanceResult> => this.read("inspect.clearance", params) as Result<ClearanceResult>,
    gap: (params: GapParams): Result<GapResult> => this.read("inspect.gap", params) as Result<GapResult>,
    edges: (params: EdgesParams): Result<EdgesResult> => this.read("inspect.edges", params) as Result<EdgesResult>,
    distanceToBody: (params: DistanceToBodyParams): Result<DistanceToBodyResult> => this.read("inspect.distance_to_body", params) as Result<DistanceToBodyResult>,
    interference: (params: InterferenceParams = {}): Result<InterferenceResult> => this.read("inspect.interference", params) as Result<InterferenceResult>,
    centerOfMass: (params: CenterOfMassParams = {}): Result<CenterOfMassResult> => this.read("inspect.center_of_mass", params) as Result<CenterOfMassResult>,
    silhouette: (params: SilhouetteParams = {}): Result<SilhouetteResult> => this.read("inspect.silhouette", params) as Result<SilhouetteResult>,
    comparePicture: (params: ComparePictureParams): Result<ComparedPicture> => this.read("inspect.compare_picture", params) as Result<ComparedPicture>,
    compare: (params: CompareParams = {}): Result<CompareResult> => this.read("inspect.compare", params) as Result<CompareResult>,
    compareDesigns: (params: CompareDesignsParams): Result<CompareDesignsResult> => this.read("inspect.compare_designs", params) as Result<CompareDesignsResult>,
    parameterSweep: (params: ParameterSweepParams): Result<ParameterSweepResult> => this.read("inspect.parameter_sweep", params) as Result<ParameterSweepResult>,
    parameterVariants: (params: ParameterVariantsParams): Result<ParameterVariantsResult> => this.read("inspect.parameter_variants", params) as Result<ParameterVariantsResult>,
    section: (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.sectionStep("inspect.section", params, meta),
    sectionSave: (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.sectionStep("inspect.section.save", params, meta),
    sectionShow: (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.sectionStep("inspect.section.show", params, meta),
    sectionRename: (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.sectionStep("inspect.section.rename", params, meta),
    sectionDelete: (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.sectionStep("inspect.section.delete", params, meta),
    sectionList: (params: Record<string, never> = {}): Result<SectionListResult> => this.read("inspect.section.list", params) as Result<SectionListResult>,
    sectionMeasure: (params: SectionMeasureParams): Result<SectionMeasured> => this.read("inspect.section.measure", params) as Result<SectionMeasured>,
  };

  readonly file = {
    saveMesh: (params: SaveMeshParams = {}): Result<SavedMesh> => this.read("file.save_mesh", params) as Result<SavedMesh>,
    exportStep: (params: ExportStepParams = {}): Result<ExportedStep> => this.read("file.export_step", params) as Result<ExportedStep>,
    stlToStep: (params: StlToStepParams): Result<StlToStep> => this.read("file.stl_to_step", params) as Result<StlToStep>,
    insertStep: (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.execute("file.insert_step", params, meta),
    importBody: (params: Record<string, unknown>, meta: Meta): Result<OpResult> =>
      this.mutate("file.import_body", params, meta, () => {
        const id = "file.import_body";
        const bad = paramsError(id, params);
        if (bad) return fail(bad);
        if (this.state.openSketch) return fail(disabled(id, "a sketch is being edited", "sketch.finish"));
        const path = params["path"] as string;
        const up = (params["up"] ?? "z") as StepUp;
        const frame = (params["frame"] ?? "file") as StepFrame;
        // A body an import makes reads its file as the import records it.
        const factors = this.owning ? params["complex_unit_factors"] === true : this.readsFactors(path, params["complex_unit_factors"]);
        const read = this.replayer.stepFile(path, up, frame, factors);
        if ("error" in read) return fail(badParams(id, "/path", `a STEP file the kernel reads: ${read.error}`, path));
        const solid = params["solid"] as number;
        if (solid > read.shapes.length) return fail(badParams(id, "/solid", `a body of the file: 1 to ${read.shapes.length}`, solid));
        const name = (params["name"] as string | undefined) ?? this.freshBodyName();
        const taken = this.namesHeld();
        if (taken.has(name)) return fail(badParams(id, "/name", `a name no other body uses (taken: ${[...taken].join(", ")})`, name));
        const p: Record<string, unknown> = { path, solid, name };
        if (params["up"] !== undefined) p["up"] = params["up"];
        if (params["frame"] !== undefined) p["frame"] = params["frame"];
        if (factors) p["complex_unit_factors"] = true;
        return this.appendOp(id, p, meta, this.mintStep());
      }),
    insertMesh: (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.execute("file.insert_mesh", params, meta),
    importMesh: (params: Record<string, unknown>, meta: Meta): Result<OpResult> =>
      this.mutate("file.import_mesh", params, meta, () => {
        const id = "file.import_mesh";
        const bad = paramsError(id, params);
        if (bad) return fail(bad);
        if (this.state.openSketch) return fail(disabled(id, "a sketch is being edited", "sketch.finish"));
        const path = params["path"] as string;
        const options: MeshImportOptions = { gap: params["gap"] as number, ...(params["units"] !== undefined ? { units: params["units"] as MeshUnit } : {}), ...(params["up"] !== undefined ? { up: params["up"] as "y" | "z" } : {}) };
        const reading = this.meshReading(path, this.owning?.owner);
        const read = this.replayer.meshFile(path, options, reading);
        if ("error" in read) return fail(badParams(id, "/path", `a mesh file that imports: ${read.error}`, path));
        const mesh = params["mesh"] as number;
        if (!read.meshes.some((m) => m.index === mesh - 1)) return fail(badParams(id, "/mesh", `a mesh of the file the weld leaves: ${read.meshes.map((m) => m.index + 1).join(", ")}`, mesh));
        const name = (params["name"] as string | undefined) ?? this.freshBodyName();
        const taken = this.namesHeld();
        if (taken.has(name)) return fail(badParams(id, "/name", `a name no other body uses (taken: ${[...taken].join(", ")})`, name));
        const p: Record<string, unknown> = { path, mesh, name, gap: options.gap };
        if (params["units"] !== undefined) p["units"] = params["units"];
        if (params["up"] !== undefined) p["up"] = params["up"];
        return this.appendOp(id, p, meta, this.mintStep(), meshReadingDecision(path, reading));
      }),
  };

  /**
   * Canvases, reference images on planes (upstream sketch_canvas.rs; canvasops.ts, canvas.ts): Insert, Edit, Frame
   * Sketch, Calibrate, Straighten and Delete, each one step (Undo takes it back). A canvas is named by its canvas.insert
   * step id or its name, and recorded by its step id. They build no geometry; get_state and the snapshot list them.
   */
  readonly canvas = {
    insert: (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.mutate("canvas.insert", params, meta, () => this.insertCanvas(params, meta)),
    edit: (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.mutate("canvas.edit", params, meta, () => this.editCanvas(params, meta)),
    frameSketch: (params: Record<string, unknown>, meta: Meta): Result<OpResult> =>
      this.mutate("canvas.frame_sketch", params, meta, () => {
        const c = this.canvasCall("canvas.frame_sketch", params);
        if (!c.ok) return c;
        if (this.draft) return fail(disabled("canvas.frame_sketch", "a preview shows one step, and Frame Sketch draws a rectangle as steps of its own", "canvas.frame_sketch itself"));
        const name = typeof params["name"] === "string" ? params["name"] : undefined;
        return this.inUnit(meta, (next) => this.frameInSketch(c.value.id, name, next, meta));
      }),
    calibrate: (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.mutate("canvas.calibrate", params, meta, () => this.changeCanvas("canvas.calibrate", params, meta)),
    straighten: (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.mutate("canvas.straighten", params, meta, () => this.changeCanvas("canvas.straighten", params, meta)),
    delete: (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.mutate("canvas.delete", params, meta, () => this.changeCanvas("canvas.delete", params, meta)),
    toSketch: (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.mutate("canvas.to_sketch", params, meta, () => this.traceCanvas(params, meta)),
    decal: (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.mutate("canvas.decal", params, meta, () => this.insertDecal(params, meta)),
  };

  /**
   * Upstream selection.delete, the part NuoCAD has ported (selectionops.ts): the canvases named, each a canvas.delete, as
   * one change (Undo takes them back together). A locked canvas stays, its reason in `skipped` (#12310); nothing left to
   * delete refuses the call with the first reason. `dry_run` says what would happen and changes nothing.
   */
  readonly selection = {
    delete: (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.mutate("selection.delete", params, meta, () => this.deleteSelection(params, meta)),
  };

  /**
   * Design properties (upstream crates/engine/src/cmd/metadata.rs; metadata.ts): document.metadata.set takes `key` and
   * `value`, or `values` (all or nothing), and document.metadata.remove `key` or `keys`; each call is one step (one undo
   * step), recording only the keys it changes. A call that changes nothing appends nothing: its result names the revision
   * as it was, `feature` empty.
   */
  readonly document = {
    metadata: (params: Record<string, never> = {}): Result<{ metadata: Metadata; properties: Record<string, string | null> }> => this.read("document.metadata", params) as Result<{ metadata: Metadata; properties: Record<string, string | null> }>,
    metadataSet: (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.mutate("document.metadata.set", params, meta, () => this.changeMetadata("document.metadata.set", params, meta)),
    metadataRemove: (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.mutate("document.metadata.remove", params, meta, () => this.changeMetadata("document.metadata.remove", params, meta)),
  };

  /**
   * Requirements (docs/plans/2026-12-16-clearance-requirements.md; requirements.ts): requirement.clearance (a minimum gap,
   * optionally a fit band, along a direction, between chosen faces, less allowances), requirement.no_overlap and
   * requirement.rationale (prose only, inert). Each is one step that builds nothing, binds its bodies by the steps that
   * made them, and is evaluated after every replay; its result carries the verdict.
   */
  readonly requirement = {
    clearance: (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.mutate("requirement.clearance", params, meta, () => this.addRequirement("requirement.clearance", params, meta)),
    noOverlap: (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.mutate("requirement.no_overlap", params, meta, () => this.addRequirement("requirement.no_overlap", params, meta)),
    rationale: (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.mutate("requirement.rationale", params, meta, () => this.addRequirement("requirement.rationale", params, meta)),
    list: (params: Record<string, unknown> = {}): Result<unknown> => this.read("requirement.list", params),
  };

  /**
   * Intended contacts (upstream crates/engine/src/cmd/intended_contacts.rs at b01cd951, #32248; requirements.ts): add
   * saves a pair with why (a pair saved again takes the new reason: `replaced`), remove takes one out by its sides as now
   * named or as saved. Each one step; the sides are bound by the steps that made the bodies.
   */
  readonly assembly = {
    intendedContactAdd: (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.mutate("assembly.intended_contact.add", params, meta, () => this.changeContacts("assembly.intended_contact.add", params, meta)),
    intendedContactRemove: (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.mutate("assembly.intended_contact.remove", params, meta, () => this.changeContacts("assembly.intended_contact.remove", params, meta)),
    intendedContactList: (params: Record<string, never> = {}): Result<unknown> => this.read("assembly.intended_contact.list", params),
    bom: (params: Record<string, unknown> = {}): Result<unknown> => this.read("assembly.bom", params),
  };

  /**
   * Appearances (upstream crates/engine/src/cmd/inspect.rs `appearance`, `appearance_paste`, `appearance_replace` at
   * b01cd951; appearance.ts): assign gives bodies, faces and components a look or clears theirs, paste gives them the look
   * appearance.copy kept, replace rewrites every override with one exact look. Each is one step that builds nothing and
   * has no timeline row; a call that changes nothing adds none. The reads answer from the registry.
   */
  readonly appearance = {
    assign: (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.mutate("appearance.assign", params, meta, () => this.assignLook("appearance.assign", params, meta)),
    paste: (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.mutate("appearance.paste", params, meta, () => this.assignLook("appearance.paste", params, meta)),
    replace: (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.mutate("appearance.replace", params, meta, () => this.replaceLook(params, meta)),
    copy: (params: Record<string, unknown>): Result<unknown> => this.read("appearance.copy", params),
    pickUp: (params: Record<string, unknown> = {}): Result<unknown> => this.read("appearance.pick_up", params),
    chain: (params: Record<string, unknown>): Result<unknown> => this.read("appearance.chain", params),
    list: (params: Record<string, unknown> = {}): Result<unknown> => this.read("appearance.list", params),
    library: (params: Record<string, never> = {}): Result<unknown> => this.read("appearance.library", params),
    paint: (params: Record<string, unknown>): Result<unknown> => this.read("appearance.paint", params),
    favorite: (params: Record<string, unknown>): Result<unknown> => this.read("appearance.favorite", params),
  };

  /** Physical materials (materialops.ts): each change one property step, which builds nothing and has no timeline row; a
   *  call that changes nothing adds none. */
  readonly material = {
    create: (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.changeMaterials("material.create", params, meta),
    edit: (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.changeMaterials("material.edit", params, meta),
    delete: (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.changeMaterials("material.delete", params, meta),
    assign: (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.changeMaterials("material.assign", params, meta),
    list: (params: Record<string, never> = {}): Result<unknown> => this.read("material.list", params),
    inspect: (params: Record<string, unknown>): Result<unknown> => this.read("material.inspect", params),
    propertiesValidate: (params: Record<string, unknown>): Result<unknown> => this.read("material.properties.validate", params),
    propertiesDirectional: (params: Record<string, unknown>): Result<unknown> => this.read("material.properties.directional", params),
  };

  readonly body = {
    mass: (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.changeMaterials("body.mass", params, meta),
  };

  private changeMaterials(id: MaterialStep, params: Record<string, unknown>, meta: Meta): Result<OpResult> {
    return this.mutate(id, params, meta, () => {
      const shape = shapeError(id, params);
      if (shape) return fail(shape);
      const step = this.mintStep(), st = this.state;
      const call = materialCall(id, params, st, step, (name) => {
        const m = this.replayer.measure(st.bodies.get(name)!.body);
        return m.closed && (m.volume_mm3 ?? 0) > 0;
      });
      if (!call.ok) return call;
      const { decided, reply, changes } = call.value;
      if (!changes) return ok(this.unchanged(meta, { material: structuredClone(reply) }));
      const r = this.appendOp(id, params, meta, step, decided as unknown as Decided, ROOT_COMPONENT);
      return r.ok ? ok({ ...r.value, material: structuredClone(reply) }) : r;
    });
  }

  /** The look appearance.copy kept for appearance.paste: the session's, never the log's (upstream's clipboard). */
  private copiedLook: Look | null = null;

  /** The look a paste gives. Null when nothing was copied. A runtime serving several clients keeps each one's and sets
   *  it here for each request (CadRuntime.handle), as it does the active component. */
  get lookClipboard(): Look | null {
    return this.copiedLook;
  }

  set lookClipboard(look: Look | null) {
    this.copiedLook = look;
  }

  private assignLook(id: "appearance.assign" | "appearance.paste", params: Record<string, unknown>, meta: Meta): Result<OpResult> {
    const shape = shapeError(id, params) ?? validate(id, APPEARANCE_PARAMS[id], params);
    if (shape) return fail(shape);
    let look: Look | null;
    if (id === "appearance.paste") {
      if (!this.copiedLook) return fail(badParams(id, "/", "a look appearance.copy kept: nothing was copied yet", undefined));
      look = this.copiedLook;
    } else {
      const r = lookParam(params);
      if ("refused" in r) return fail(badParams(id, r.refused.pointer, r.refused.expected, r.refused.got));
      look = r.look;
    }
    const st = this.state;
    const bodies: { maker: string; body: string }[] = [];
    for (const [i, name] of ((params["bodies"] as string[] | null | undefined) ?? []).entries()) {
      const b = st.bodies.get(name);
      if (!b) return fail(badParams(id, `/bodies/${i}`, "`bodies` must list existing bodies", name));
      if (!bodies.some((x) => x.maker === b.maker)) bodies.push({ maker: b.maker, body: name });
    }
    const named = typeof params["body"] === "string" ? (params["body"] as string) : undefined;
    if (named !== undefined && !st.bodies.has(named)) return fail(badParams(id, "/body", "a body of the design", named));
    const faces: FaceTarget[] = [];
    const spots: { body: string; point: Vec3 }[] = [];
    for (const [i, v] of ((params["faces"] as unknown[] | null | undefined) ?? []).entries()) {
      const at = `/faces/${i}`;
      const target = this.faceTarget(id, at, v, named, look === null);
      if (!target.ok) return target;
      faces.push(target.value);
      spots.push({ body: target.value.body, point: target.value.point });
    }
    const components: string[] = [];
    for (const [i, c] of ((params["components"] as string[] | null | undefined) ?? []).entries()) {
      const r = resolveComponent(st, c);
      if ("error" in r) return fail(badParams(id, `/components/${i}`, r.error, c));
      if (!components.includes(r.id)) components.push(r.id);
    }
    if (!bodies.length && !faces.length && !components.length) return fail(badParams(id, "/", "give `bodies`, `faces` or `components`", undefined));
    // A clear takes away every entry on a cleared face, not only the one at the same spot (upstream): each is listed, so
    // replay drops it too. A face that shows the look already by an entry of its own is left as it is, so a repeat
    // changes nothing.
    const recorded: FaceTarget[] = [];
    for (const t of faces) {
      const mine = st.appearances.faces.filter((f) => f.maker === t.maker);
      if (look === null) {
        const b = st.bodies.get(t.body);
        const k = b ? this.replayer.facesAtPoint(b.body, t.point)[0] : undefined;
        // The entry the face shows too, where it was given on another piece of a face a later step split (it shows on all).
        const shown = k === undefined ? undefined : st.looks.get(t.body)?.faceEntries?.get(k);
        recorded.push(t, ...mine.filter((f) => !onFace(f, t) && ((b && k !== undefined && this.replayer.facesAtPoint(b.body, f.point).includes(k)) || f === shown)));
        continue;
      }
      const last = [...mine].reverse().find((f) => onFace(f, t));
      if (!(last && sameLook(last.look, look))) recorded.push(t);
    }
    const decided: AssignDecided = { look, bodies, faces: recorded.map((t) => ({ maker: t.maker, body: t.body, ref: t.ref, point: t.point })), components };
    const next = cloneAppearances(st.appearances);
    applyAppearanceStep(id, decided as unknown as Record<string, unknown>, next);
    const reply = { bodies: bodies.map((b) => b.body), faces: spots, components, appearance: look };
    if (sameAppearances(next, st.appearances)) return ok(this.unchanged(meta, { appearance: reply }));
    if (overrideCount(next) > MAX_OVERRIDES) return fail(badParams(id, "/", `a design keeps at most ${MAX_OVERRIDES} appearance overrides`, overrideCount(next)));
    const r = this.appendOp(id, params, meta, this.mintStep(), decided as unknown as Decided, ROOT_COMPONENT);
    if (!r.ok) return r;
    return ok({ ...r.value, appearance: reply });
  }

  /** A face of appearance.assign's `faces` bound: its body (by maker), its role where the pick names one, and the point.
   *  A clear at a point a face look is stored at takes it away even where no face is there now (upstream #29206). */
  private faceTarget(id: string, at: string, v: unknown, named: string | undefined, clearing: boolean): Result<FaceTarget> {
    const st = this.state;
    if (v !== null && typeof v === "object" && !Array.isArray(v) && "step" in v) {
      const ref = { step: String((v as { step: unknown }).step), role: String((v as unknown as { role: unknown }).role) };
      const names = named !== undefined ? [named] : [...st.bodies.keys()];
      for (const name of names) {
        const r = this.replayer.faceIndexOn(st, name, ref);
        if (!("index" in r)) continue;
        const b = st.bodies.get(name)!;
        const point = this.replayer.pointInFace(b.body, r.index);
        if (point) return ok({ maker: b.maker, body: name, ref, point });
      }
      return fail(badParams(id, at, `a face of a body: no face ${ref.role} of step ${ref.step}${named !== undefined ? ` on ${named}` : ""}`, v));
    }
    const point = (Array.isArray(v) ? v : (v as { point: Vec3 }).point) as Vec3;
    const own = !Array.isArray(v) && typeof (v as { body?: unknown }).body === "string" ? ((v as { body: string }).body) : named;
    if (own !== undefined && !st.bodies.has(own)) return fail(badParams(id, `${at}/body`, "a body of the design", own));
    const there = (name: string) => this.replayer.facesAtPoint(st.bodies.get(name)!.body, point).length > 0;
    const name = own !== undefined ? (there(own) ? own : undefined) : [...st.bodies.keys()].find(there);
    if (name === undefined) {
      const stored = clearing ? st.appearances.faces.find((f) => Math.hypot(f.point[0] - point[0], f.point[1] - point[1], f.point[2] - point[2]) < 1e-9 && (own === undefined || st.bodies.get(own)?.maker === f.maker)) : undefined;
      if (stored) return ok({ maker: stored.maker, body: stored.body, ref: stored.ref, point: stored.point });
      return fail(badParams(id, at, `no face at [${point.join(", ")}]`, v));
    }
    const b = st.bodies.get(name)!;
    const ref = this.replayer.facesNamedAt(st, name, point)[0] ?? null;
    return ok({ maker: b.maker, body: name, ref, point: [point[0], point[1], point[2]] });
  }

  private replaceLook(params: Record<string, unknown>, meta: Meta): Result<OpResult> {
    const id = "appearance.replace";
    const shape = shapeError(id, params) ?? validate(id, APPEARANCE_PARAMS[id], params);
    if (shape) return fail(shape);
    const from = lookValue(params["from"], "/from");
    if ("refused" in from) return fail(badParams(id, from.refused.pointer, from.refused.expected, from.refused.got));
    const to = lookValue(params["to"], "/to");
    if ("refused" in to) return fail(badParams(id, to.refused.pointer, to.refused.expected, to.refused.got));
    const st = this.state;
    if (overrideCount(st.appearances) > MAX_OVERRIDES) return fail(badParams(id, "/", `a design with at most ${MAX_OVERRIDES} appearance overrides`, overrideCount(st.appearances)));
    let scope: ReplaceDecided["scope"] = null;
    const sc = params["scope"] as { bodies?: string[] | null; components?: string[] | null } | null | undefined;
    if (sc) {
      const makers: string[] = [], components: string[] = [];
      for (const [i, name] of (sc.bodies ?? []).entries()) {
        const b = st.bodies.get(name);
        if (!b) return fail(badParams(id, `/scope/bodies/${i}`, "a body of the design", name));
        if (!makers.includes(b.maker)) makers.push(b.maker);
      }
      for (const [i, c] of (sc.components ?? []).entries()) {
        const r = resolveComponent(st, c);
        if ("error" in r) return fail(badParams(id, `/scope/components/${i}`, r.error, c));
        if (!components.includes(r.id)) components.push(r.id);
      }
      scope = { makers, components };
    }
    const decided: ReplaceDecided = { from: from.look, to: to.look, scope };
    const next = cloneAppearances(st.appearances);
    const count = applyAppearanceStep(id, decided as unknown as Record<string, unknown>, next);
    // Zero rewritten adds no history, and a look replaced by itself rewrites none (upstream replacing: `from == to` is no
    // change, count 0).
    if (count === 0 || sameLook(from.look, to.look) || sameAppearances(next, st.appearances)) return ok(this.unchanged(meta, { appearance: { count: 0 } }));
    const r = this.appendOp(id, params, meta, this.mintStep(), decided as unknown as Decided, ROOT_COMPONENT);
    if (!r.ok) return r;
    return ok({ ...r.value, appearance: { count } });
  }

  /** A call that changed nothing: the document as it stands, no entry. */
  private unchanged(meta: Meta, extra: Partial<OpResult>): OpResult {
    return { revision: this.log.revision, head: this.log.head, feature: "", created_bodies: [], changed_bodies: [], removed_bodies: [], evaluation: { status: "ok" }, warnings: [], operationId: meta.operationId, ...extra } as OpResult;
  }

  /** A requirement's bodies as the call names them: each a body of the design, recorded by the step that made it. */
  private requirementMakers(id: string, params: Record<string, unknown>, keep?: { decided?: Record<string, unknown> | undefined; params: Record<string, unknown> }): Result<{ a: string; b: string } | undefined> {
    if (!("a" in params)) return ok(undefined);
    const all = [...this.state.bodies.keys()];
    const makers: Record<string, string> = {};
    for (const k of ["a", "b"] as const) {
      const name = String(params[k]);
      // An unchanged side keeps the body it was bound to, renamed or gone.
      const kept = keep && keep.params[k] === name && typeof keep.decided?.[k] === "string" ? (keep.decided[k] as string) : undefined;
      const maker = kept ?? this.state.bodies.get(name)?.maker;
      if (!maker) return fail({ ...unresolvedReference(name, name, all, "bodies"), context: { pointer: `/${k}`, ref: name, candidates: all } });
      makers[k] = maker;
    }
    if (makers["a"] === makers["b"]) return fail(badParams(id, "/b", "another body than `a`", params["b"]));
    return ok({ a: makers["a"]!, b: makers["b"]! });
  }

  /** What a requirement's params get wrong that the schema cannot say: a band upside down, faces gone. Faces are looked
   *  up on the body each side names now: `bound` gives it for an amend (by the side's maker, renamed or not; null when
   *  it is gone), a call's names are the bodies'. */
  private requirementError(id: RequirementCommand, p: Record<string, unknown>, bound?: { a: string | null; b: string | null }): ErrorBase | null {
    const shape = validate(id, REQUIREMENT_PARAMS[id], p);
    if (shape) return shape;
    if (typeof p["max_mm"] === "number" && typeof p["min_mm"] === "number" && p["max_mm"] < p["min_mm"]) return badParams(id, "/max_mm", `at least min_mm (${p["min_mm"]})`, p["max_mm"]);
    const bodyOf = (k: "a" | "b") => (bound ? bound[k] : String(p[k]));
    for (const k of ["a", "b"] as const) {
      const faces = p[`${k}_faces`];
      const name = bodyOf(k);
      if (!Array.isArray(faces) || name === null || !this.state.bodies.has(name)) continue;
      for (const [i, ref] of (faces as { step: string; role: string }[]).entries()) {
        const r = this.replayer.faceIndexOn(this.state, name, ref);
        if ("error" in r) {
          const e = unresolvedReference(ref, ref.step, r.candidates);
          return { ...e, what: `${e.what} on ${name}: ${r.error}`, context: { pointer: `/${k}_faces/${i}`, ref, candidates: r.candidates } };
        }
      }
    }
    const along = p["along"] as { normal?: { step: string; role: string } } | undefined;
    if (along && typeof along === "object" && !Array.isArray(along) && along.normal) {
      const on = [bodyOf("a"), bodyOf("b")].filter((n): n is string => n !== null && this.state.bodies.has(n)).map((n) => this.replayer.faceIndexOn(this.state, n, along.normal!));
      if (on.length && !on.some((r) => "index" in r)) {
        const r = on[0] as { error: string; candidates: readonly string[] };
        const e = unresolvedReference(along.normal, along.normal.step, r.candidates);
        return { ...e, what: `${e.what}: ${r.error}`, context: { pointer: "/along/normal", ref: along.normal, candidates: r.candidates } };
      }
    }
    return null;
  }

  private addRequirement(id: RequirementCommand, params: Record<string, unknown>, meta: Meta): Result<OpResult> {
    const shape = shapeError(id, params);
    if (shape) return fail(shape);
    if (params["weaken"] !== undefined && params["weaken"] !== null) return fail(badParams(id, "/weaken", "absent: weaken is for an amend that loosens a requirement, or a retract of one that is not met", params["weaken"]));
    const bad = this.requirementError(id, params);
    if (bad) return fail(bad);
    const makers = this.requirementMakers(id, params);
    if (!makers.ok) return makers;
    const { weaken: _w, ...recorded } = params;
    void _w;
    const stepId = this.mintStep();
    const check = checkOf(id);
    const r = this.appendEntry({ kind: "requirement", stepId, ...(check ? { check } : {}), params: json(recorded), ...(makers.value ? { decided: makers.value } : {}), intent: meta.intent, operationId: meta.operationId, at: this.stamp() }, meta, stepId);
    if (!r.ok) return r;
    return ok({ ...r.value, ...this.verdictOf(stepId) });
  }

  /** The requirement's verdict in the state the last append left. */
  private verdictOf(stepId: string): { requirement?: RequirementVerdict } {
    const v = (this.draft?.state ?? this.state).requirements.find((x) => x.step === stepId);
    return v ? { requirement: structuredClone(v) } : {};
  }

  /** An amend of a requirement: the params checked as a call's, the bodies bound again where the amend names others, and a
   *  loosening refused without `weaken: {reason}`, which the step's decision keeps (with the status it had) as history. */
  private amendRequirement(command: RequirementCommand, stepId: string, params: Record<string, unknown>, meta: Meta): Result<OpResult> {
    if (params === null || typeof params !== "object" || Array.isArray(params)) return fail(badParams("amend", "/params", "an object of named parameters", params));
    const step = this.folded.requirements!.find((s) => s.stepId === stepId)!;
    const allowed = REQUIREMENT_KEYS[command];
    const unknown = Object.keys(params).find((k) => !allowed.includes(k));
    if (unknown !== undefined) return fail(badParams("amend", `/params/${unknown}`, `absent: ${command} takes ${allowed.join(", ")}`, params[unknown]));
    const { weaken, ...sent } = params;
    const merged: Record<string, unknown> = { ...step.params, ...sent };
    for (const [k, v] of Object.entries(merged)) if (v === null) delete merged[k];
    const shape = validate(command, REQUIREMENT_PARAMS[command], merged);
    if (shape) return fail({ ...shape, what: `amend: ${shape.what}` });
    const makers = this.requirementMakers(command, merged, { decided: step.decided as Record<string, unknown> | undefined, params: step.params });
    if (!makers.ok) return makers;
    // Faces are checked on the bodies the requirement is bound to: a side kept through a rename is its body's new name,
    // not a body that took the old one since.
    const bound = makers.value ? { a: nameOfMaker(this.state, makers.value.a), b: nameOfMaker(this.state, makers.value.b) } : undefined;
    const bad = this.requirementError(command, merged, bound);
    if (bad) return fail({ ...bad, what: `amend: ${bad.what}` });
    if (weaken !== undefined && weaken !== null) {
      const f = weakenSchema.check(weaken, "/params/weaken");
      if (f) return fail(badParams("amend", f.pointer, f.expected, f.got));
    }
    const verdict = this.state.requirements.find((v) => v.step === stepId);
    // A side's body counts as gone (moved without a reason) only when the design no longer has it: its step is off the
    // path, or built and the body was consumed. While its step does not build, the body may only be missing for now. Each
    // side by its own maker: the other side's conflict says nothing about this one.
    const gone = (m: string) => {
      if (nameOfMaker(this.state, m) !== null) return false;
      const made = this.state.steps.find((x) => x.stepId === m);
      return !made || made.status === "ok";
    };
    let loosened = loosens(command, step.params, merged, step.decided as { a?: unknown; b?: unknown } | undefined, makers.value, gone);
    // Re-sending a stale imported face with the same role string after an unmatched STEP update rebinds it onto the new
    // file (withSources), so require weaken:{reason} just as when the role string itself changes.
    if (command === "requirement.clearance") {
      const own = new Map(recordedSources(step).map((x) => [refKey(x), x]));
      if (own.size) {
        const look = this.sourceLookup();
        const stale = (ref: EntityRef) => {
          const src = own.get(refKey(ref));
          return src !== undefined && Object.entries(src.imports).some(([imp, was]) => importSource(look.step(imp)) !== was);
        };
        const repicked: string[] = [];
        for (const k of ["a_faces", "b_faces", "along"] as const) {
          if (sent[k] != null && entityRefsIn(sent[k]).some(stale)) {
            const tag = k === "along" ? "another direction" : `${k} narrowed or changed`;
            if (!loosened?.includes(tag)) repicked.push(`${k} re-picked on changed import`);
          }
        }
        if (repicked.length) loosened = loosened ? `${loosened}, ${repicked.join(", ")}` : repicked.join(", ");
      }
      // So does a face sent again under a name that an edit gave to another face since.
      const was = recordedPicked(step), makersNow = Object.values(makers.value ?? {});
      const traded = (ref: EntityRef) => {
        const p = was.get(refKey(ref));
        return p !== undefined && !makersNow.some((m) => this.replayer.pickedRole(this.state, m, { step: p.step, role: p.role }, p.among) === p.role);
      };
      const again = (["a_faces", "b_faces", "along"] as const).filter((k) => sent[k] != null && canonical(sent[k]) === canonical(step.params[k] ?? null) && entityRefsIn(sent[k]).some(traded));
      if (again.length) loosened = [...(loosened ? [loosened] : []), ...again.map((k) => `${k} re-picked: its name is another face's now`)].join(", ");
    }
    const reason = weaken !== null && typeof weaken === "object" && typeof (weaken as { reason?: unknown }).reason === "string" ? (weaken as { reason: string }).reason.trim() : "";
    // A reason is kept only with a loosening: one sent with an amend that loosens nothing would be dropped unsaid.
    if (!loosened && weaken !== undefined && weaken !== null) return fail(badParams("amend", "/params/weaken", "absent: weaken explains a loosening, and this amend loosens nothing", weaken));
    if (loosened && reason === "") {
      return fail(badParams("amend", "/params/weaken", `{reason}: this amend loosens the requirement (${loosened})${verdict && verdict.status !== "pass" && verdict.status !== "inert" ? `, which is ${verdict.status} now` : ""}; say why, and the requirement's history keeps it`, undefined));
    }
    // The amend keeps its own loosening only: the fold gathers the requirement's history from its amends.
    const decided: Decided = { ...(makers.value ?? {}), ...(loosened && reason ? { weakened: [{ reason, loosened, while: verdict?.status ?? "unknown", at: this.stamp() }] } : {}) };
    const r = this.appendEntry({ kind: "amend", stepId, params: json(sent), ...(Object.keys(decided).length ? { decided } : {}), intent: meta.intent, operationId: meta.operationId, at: this.stamp() }, meta, stepId);
    if (!r.ok) return r;
    return ok({ ...r.value, ...this.verdictOf(stepId) });
  }

  private changeContacts(id: ContactCommand, params: Record<string, unknown>, meta: Meta): Result<OpResult> {
    const shape = shapeError(id, params) ?? validate(id, CONTACT_PARAMS[id], params);
    if (shape) return fail(shape);
    const contacts = this.state.contacts;
    if (id === "assembly.intended_contact.add") {
      const makers = this.requirementMakers(id, params);
      if (!makers.ok) {
        // Upstream's wording for a side that is the other.
        return makers.error.context?.["pointer"] === "/b" && makers.error.code === "BadParams" ? fail(badParams(id, "/b", "`a` and `b` are the same part: another body", params["b"])) : makers;
      }
      const m = makers.value!;
      const replaced = contacts.some((c) => (c.a === m.a && c.b === m.b) || (c.a === m.b && c.b === m.a));
      if (!replaced && contacts.length >= MAX_CONTACTS) return fail(badParams(id, "/", `a design saves at most ${MAX_CONTACTS} intended contacts`, contacts.length));
      const r = this.appendOp(id, { a: params["a"], b: params["b"], reason: String(params["reason"]).trim() }, meta, this.mintStep(), m, ROOT_COMPONENT);
      if (!r.ok) return r;
      const after = this.draft?.state ?? this.state;
      const saved = after.contacts.find((c) => (c.a === m.a && c.b === m.b) || (c.a === m.b && c.b === m.a))!;
      return ok({ ...r.value, intended_contact: { contact: contactInfo(after, saved), replaced, count: after.contacts.length } });
    }
    // A side as now named (its body's name), or as saved when its body is gone: a pair whose body is gone can still be
    // removed, and a body that took a renamed body's old name names its own pair, not the renamed one's.
    const names = (v: unknown, maker: string, saved: string) => (typeof v === "string" && this.state.bodies.get(v)?.maker === maker) || (v === saved && nameOfMaker(this.state, maker) === null);
    const at = contacts.find((c) => (names(params["a"], c.a, c.a_name) && names(params["b"], c.b, c.b_name)) || (names(params["a"], c.b, c.b_name) && names(params["b"], c.a, c.a_name)));
    if (!at) return fail(badParams(id, "/", "a pair saved as an intended contact (assembly.intended_contact.list lists them)", { a: params["a"], b: params["b"] }));
    const removed = contactInfo(this.state, at);
    const r = this.appendOp(id, { a: params["a"], b: params["b"] }, meta, this.mintStep(), { a: at.a, b: at.b }, ROOT_COMPONENT);
    if (!r.ok) return r;
    return ok({ ...r.value, intended_contact: { removed, count: (this.draft?.state ?? this.state).contacts.length } });
  }

  /**
   * Section Analysis (upstream crates/engine/src/cmd/section.rs at 0b976da3; section.ts, sectionCalls.ts). The section on
   * show is view state, undone but not logged; a call that changes the saved sections is one step.
   */
  private sectionStep(id: SectionCommand, given: Record<string, unknown>, meta: Meta): Result<OpResult> {
    return this.mutate(id, given, meta, () => {
      const shape = shapeError(id, given);
      if (shape) return fail(shape);
      const params = this.evaluatedParams(id, given, SECTION_PARAMS[id]);
      if (!params.ok) return params;
      const bad = validate(id, SECTION_PARAMS[id], params.value);
      if (bad) return fail(bad);
      const call = sectionCall(id, params.value, { section: this.section.state, saved: (this.draft?.state ?? this.state).savedSections, planes: this.sectionPlanes() });
      if (!call.ok) return call;
      const { after, step, reply } = call.value;
      const r = step ? this.appendOp(id, step.params, meta, this.mintStep(), step.decided, ROOT_COMPONENT) : this.sectionResult(meta);
      if (!r.ok) return r;
      if (!this.draft) this.section.change(after, this.log, { command: id, intent: meta.intent, tied: step !== undefined, unit: this.unit });
      return ok({ ...r.value, section_analysis: reply });
    });
  }

  /** The result of a call that changes the section on show alone: the design and its revision stay. */
  private sectionResult(meta: Meta): Result<OpResult> {
    return ok({ revision: this.log.revision, head: this.log.head, feature: "", created_bodies: [], changed_bodies: [], removed_bodies: [], evaluation: { status: "ok" }, warnings: [], operationId: meta.operationId });
  }

  /** The construction planes a section can cut on (sectionCalls.ts planeNamed), where the view draws them. */
  private sectionPlanes(): SectionPlanes {
    return {
      find: (key) => {
        const found = planeNamed(key, this._activeComponent, [...this.state.planes], this.foldedSteps().filter((s) => !s.retracted));
        if (found === null || found === "unbuilt" || !("plane" in found)) return found;
        return { frame: found.plane.frame, world: this.displayPlacements().sketches.get(found.plane.component) ?? IDENTITY_MAT };
      },
    };
  }

  /** The section on show, and how many changes it has seen (the log's revision does not count them). */
  get sectionOnShow(): { readonly state: SectionState; readonly changes: number } {
    return { state: this.section.state, changes: this.section.changes };
  }

  private changeMetadata(id: MetadataCommand, params: Record<string, unknown>, meta: Meta): Result<OpResult> {
    const bad = paramsError(id, params);
    if (bad) return fail(bad);
    const call = metadataCall(id, this.state.metadata, params);
    if (!("next" in call)) return fail(call);
    if (call.recorded === null) {
      // Upstream: only a real change touches the design (an undo step, unsaved changes).
      return ok({ revision: this.log.revision, head: this.log.head, feature: "", created_bodies: [], changed_bodies: [], removed_bodies: [], evaluation: { status: "ok" }, warnings: [], operationId: meta.operationId, metadata: structuredClone(this.state.metadata) });
    }
    const r = this.appendOp(id, call.recorded, meta, this.mintStep(), undefined, ROOT_COMPONENT);
    if (!r.ok) return r;
    return ok({ ...r.value, metadata: structuredClone((this.draft?.state ?? this.state).metadata) });
  }

  /**
   * The design's parameters (step P1 of docs/plans/2026-11-18-extensions-mesh-assemblies.md, "Parameters"; upstream
   * crates/engine/src/cmd/parameters.rs; parameters.ts). Each call is one step of the log, design-wide, with upstream's
   * checks and words; a call that changes nothing appends nothing. A rename rewrites every value that reads the old name in
   * the same unit (each step keeps what it decided), and a change rebuilds the extension steps whose values come to other
   * numbers. The reads are registry commands (commands/parameters.*.ts, commands/expr.evaluate.ts).
   */
  readonly parameters = {
    add: (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.parameterCall("parameters.add", params, meta),
    change: (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.parameterCall("parameters.change", params, meta),
    rename: (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.parameterCall("parameters.rename", params, meta),
    delete: (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.parameterCall("parameters.delete", params, meta),
    favorite: (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.parameterCall("parameters.favorite", params, meta),
    move: (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.parameterCall("parameters.move", params, meta),
    comment: (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.parameterCall("parameters.comment", params, meta),
    groupCreate: (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.parameterCall("parameters.group.create", params, meta),
    groupRename: (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.parameterCall("parameters.group.rename", params, meta),
    groupDelete: (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.parameterCall("parameters.group.delete", params, meta),
    groupAssign: (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.parameterCall("parameters.group.assign", params, meta),
    nameDriven: (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.parameterCall("parameters.name_driven", params, meta),
    import: (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.parameterCall("parameters.import", params, meta),
    list: (params: Record<string, unknown> = {}): Result<unknown> => this.read("parameters.list", params),
    users: (params: { name: string }): Result<unknown> => this.read("parameters.users", params),
    graph: (params: Record<string, never> = {}): Result<unknown> => this.read("parameters.graph", params),
    export: (params: Record<string, unknown> = {}): Result<unknown> => this.read("parameters.export", params),
    complete: (params: Record<string, unknown> = {}): Result<unknown> => this.read("parameters.complete", params),
    /** The design with some parameters set to other expressions, worked out on a copy of the log and never written
     *  (replay with values from outside): `changes` as parameters.change takes it. The extension steps keep what they
     *  generated (a preview runs no builder); the result's warnings name each one that would be rebuilt. */
    preview: (changes: Record<string, unknown>): Result<Preview> => this.preview((meta) => this.parameters.change({ changes }, meta)),
  };

  readonly expr = {
    evaluate: (params: { expression: string; unit?: string | null; kind?: string | null }): Result<unknown> => this.read("expr.evaluate", params),
  };

  private parameterCall(id: ParameterCommand, params: Record<string, unknown>, meta: Meta): Result<OpResult> {
    return this.mutate(id, params, meta, () => this.changeParameters(id, params, meta));
  }

  /** A parameters.* call checked (applyParameterCall in "call" mode, with who reads each name) and landed. */
  private changeParameters(id: ParameterCommand, sent: Record<string, unknown>, meta: Meta): Result<OpResult> {
    const bad = paramsError(id, sent);
    if (bad) return fail(bad);
    const read = givenParams(id, sent);
    if ("error" in read) return fail(parameterRefused(id, read.error));
    const params = read.given;
    const now = this.draft?.state ?? this.state;
    const before = now.parameters;
    const applied = applyParameterCall(id, params, before, "call", this.paramEnv(now));
    if ("error" in applied) return fail(parameterRefused(id, applied.error, applied.whole));
    const nothing = canonical(applied.table) === canonical(before);
    if (nothing) {
      // Upstream: only a real change touches the design (an undo step, unsaved changes).
      const ev = parameterValues(now);
      return ok({ revision: this.log.revision, head: this.log.head, feature: "", created_bodies: [], changed_bodies: [], removed_bodies: [], evaluation: { status: "ok" }, warnings: [], operationId: meta.operationId, ...this.parameterNames(id, params, applied), ...parameterReply(id, params, applied, before, ev, { recomputed: 0, errors: [], warned: [] }, 0) });
    }
    // A driven dimension's sketch is recorded by its step id, which a rename of the sketch leaves alone; a unit the call
    // worked out is recorded too (recordedCall).
    const recorded = id === "parameters.name_driven" ? { ...params, sketch: applied.table.driven.at(-1)!.sketch } : recordedCall(id, params, before, applied.table);
    const stored = this.rawFolded ?? this.folded;
    const lookupBefore = this.paramLookup(now);
    const stepsBefore = new Map(stored.steps.map((s) => [s.stepId, s.params]));
    const warnings: string[] = [];
    return this.inUnit(meta, (next) => {
      const landed = this.appendOp(id, recorded, next(), this.mintStep(), undefined, ROOT_COMPONENT);
      if (!landed.ok) return landed;
      let last = landed.value;
      // A rename rewrites the values that read the old names (upstream rename_param: the references follow). The step
      // keeps what it decided: only the text of its expression changed. A preview appends one entry, so it renames none.
      let referencesUpdated = 0;
      if (applied.renames.length) {
        if (this.draft) warnings.push("a preview renames no value that reads the old name: the steps reading it fail there");
        else {
          const rename = renamer(new Map(applied.renames.map(([a, b]) => [a, b])));
          for (const s of stored.steps) {
            if (stored.retracted.has(s.stepId) || isParameterCommand(s.command)) continue;
            const partial = renameInStep(s.command, s.params, rename, extensionSchema);
            if (!partial) continue;
            // As renameMany holds the parameters' own expressions: past the limit the saved design would not open again.
            const long = overlong(exprFields(s.command, { ...s.params, ...partial }, extensionSchema));
            if (long) return fail(parameterRefused(id, `renaming makes ${long.pointer.slice(1)} of step ${s.stepId} (${s.command}) longer than ${MAX_EXPRESSION_BYTES} bytes`));
            const m = next(`${id}: ${applied.renames.map(([a, b]) => `${a} → ${b}`).join(", ")} in ${s.stepId}`);
            const r = this.appendEntry({ kind: "amend", stepId: s.stepId, params: json(partial), ...(s.decided ? { decided: json(s.decided) } : {}), intent: m.intent, operationId: m.operationId, at: this.stamp() }, m, s.stepId);
            if (!r.ok) return r;
            last = r.value;
            referencesUpdated++;
          }
        }
      }
      const lookupAfter = this.paramLookup();
      const rawNow = this.rawFolded ?? this.folded;
      const refused = sketchRefuses(now, this.draft?.state ?? this.state, rawNow.steps, movedValues(stepsBefore, rawNow, lookupBefore, lookupAfter), (sketch) => this.sketchLabel(sketch), (m) => this.replayer.solveSketch(m));
      if (refused) return fail(parameterRefused(id, refused));
      // The extension steps whose values now come to other numbers are rebuilt (their builders read numbers).
      const regenerated: string[] = [];
      for (const s of rawNow.steps) {
        const def = REGISTRY.get(s.command);
        // An extension step whose extension is not installed keeps what it was built with, and the report says so.
        if (!def && s.command.includes("/") && !rawNow.retracted.has(s.stepId) && s.owner === undefined) {
          const moved = textsIn(s.params).flatMap((t) => references(t)).filter((n, i, all) => all.indexOf(n) === i && canonical(lookupBefore(n)) !== canonical(lookupAfter(n)));
          if (moved.length) warnings.push(`extension step ${s.stepId} (${s.command}) reads ${moved.map((n) => `\`${n}\``).join(", ")}, which changed, but its extension is not installed: its steps keep the values they were built with`);
          continue;
        }
        if (!def?.build || rawNow.retracted.has(s.stepId) || s.owner !== undefined) continue;
        if (!exprFields(s.command, s.params, extensionSchema).length) continue;
        const was = evaluateStep(s.command, (stepsBefore.get(s.stepId) ?? s.params) as Record<string, unknown>, lookupBefore, extensionSchema);
        const is = evaluateStep(s.command, s.params, lookupAfter, extensionSchema);
        if (was.ok && is.ok && canonical(was.params) === canonical(is.params)) continue;
        if (this.draft) {
          warnings.push(`extension step ${s.stepId} (${s.command}) reads a changed parameter: a preview keeps the steps it generated as they were`);
          continue;
        }
        if (!is.ok) return fail(parameterRefused(id, `extension step ${s.stepId} (${s.command}): ${is.pointer.slice(1)}: \`${is.text}\`: ${is.error}`));
        const r = this.rebuildExtension(def, s.stepId, {}, next(`${id}: rebuild ${s.stepId}`), { params: (stepsBefore.get(s.stepId) ?? s.params) as Record<string, unknown>, lookup: lookupBefore });
        if (!r.ok) return fail({ ...r.error, what: `${id}: extension step ${s.stepId} (${s.command}) reads a changed parameter, and its rebuild was refused: ${r.error.what}` });
        last = r.value;
        regenerated.push(s.stepId);
      }
      const after = this.draft?.state ?? this.state;
      const ev = parameterValues(after);
      const rebuilt = rebuiltSteps(now, after, stored, (this.rawFolded ?? this.folded), lookupBefore, lookupAfter);
      return ok({
        ...last,
        feature: landed.value.feature,
        operationId: meta.operationId,
        warnings: [...warnings, ...last.warnings],
        ...this.parameterNames(id, params, applied),
        ...parameterReply(id, params, applied, after.parameters, ev, rebuilt, referencesUpdated),
        ...(regenerated.length ? { regenerated } : {}),
      });
    });
  }

  /** The reply fields an op result already has a key for: the parameter named (`name`), the one deleted, a driven
   *  dimension's sketch. */
  private parameterNames(id: ParameterCommand, params: Record<string, unknown>, applied: { readonly name?: string; readonly deleted?: string; readonly renames: readonly (readonly [string, string])[] }): Pick<OpResult, "name" | "deleted" | "sketch"> {
    if (applied.deleted !== undefined) return { deleted: applied.deleted };
    if (id === "parameters.rename" || id === "parameters.group.create" || id === "parameters.group.rename" || id === "parameters.group.delete" || id === "parameters.import") return {};
    if (id === "parameters.name_driven") return { name: applied.name!, sketch: String(params["sketch"]) };
    return applied.name !== undefined ? { name: applied.name } : {};
  }

  /** What a parameters.* call in "call" mode sees: who reads a name, the sketches' dimensions, the driven values now. */
  private paramEnv(state: ReplayState): CallEnv {
    const stored = this.rawFolded ?? this.folded;
    const sketchName = (id: string) => {
      const p = stored.steps.find((s) => s.stepId === id)?.params["name"];
      return typeof p === "string" ? p : id;
    };
    return {
      stepUsers: (name) => stepUsers(stored, name, sketchName, retractedSteps(state)),
      drivenDimension: (sketch, constraint) => {
        const id = state.sketches.has(sketch) ? sketch : this.sketchByKey(sketch);
        const sk = id ? state.sketches.get(id) : undefined;
        if (!id || !sk) return { error: `no sketch \`${sketch}\`: give its sketch.create step id or its name` };
        const c = sk.model.constraints.find((x) => x.id === constraint);
        if (!c || !isDimension(c.kind)) return { error: `\`${constraint}\` is not a dimension of sketch ${sketch}` };
        return { sketch: id, driven: c.driven === true };
      },
      driven: this.paramLookup(state),
    };
  }

  /** What a parameter's name reads now: the design's parameter values at the end of the path. */
  private paramLookup(state: ReplayState = this.draft?.state ?? this.state): Lookup {
    const ev = parameterValues(state);
    return (name) => ev.values.get(name) ?? { error: ev.errors.get(name) ?? `unknown parameter \`${name}\`` };
  }

  /** `f` with each hand-written tool's expressions as the numbers they come to (an expression that does not evaluate is
   *  left as its text: its step fails in replay), so a call's checks of other steps read numbers; a step amended by its
   *  bodies' current names shows those. */
  private evaluatedView(f: Folded): Folded {
    if (this.namedNow !== null) {
      const show = <S extends FoldedStep | FoldedRequirement>(s: S): S => (s.stepId === this.namedNow ? this.withNamesNow(s) : s);
      f = { ...f, steps: f.steps.map(show), ...(f.requirements ? { requirements: f.requirements.map(show) } : {}) };
    }
    if (this.edgesNow !== null) f = { ...f, steps: f.steps.map((s) => (s.stepId === this.edgesNow ? this.withEdgesNow(s) : s)) };
    let lookup: Lookup | undefined;
    let changed = false;
    const steps = f.steps.map((s) => {
      if (!Object.hasOwn(HAND_FIELDS, s.command) || !exprFields(s.command, s.params).length) return s;
      lookup ??= this.paramLookup(this.state);
      const r = evaluateStep(s.command, s.params, lookup);
      if (!r.ok || r.params === s.params) return s;
      changed = true;
      return { ...s, params: r.params };
    });
    return changed ? { ...f, steps } : f;
  }

  /**
   * A call with expressions in its values (exprFields.ts, decision 49): checked and run with the numbers they come to now,
   * while the entry it appends keeps their texts, so a later parameter change reaches the step. A definition typed as a
   * value (`width = 80`, decision 50; upstream #2916) lands a parameters.add first, in one unit with the call, the value
   * then reading the name; the result names the new parameters in `defined`. A preview adds no parameter: its value
   * reads the definition's expression. `stepId`: an amend's step, whose recorded `base` values decide a field's kind.
   */
  private expressed<P>(id: string, sent: P, meta: Meta, run: (params: P, meta: Meta) => Result<OpResult>, stepId?: string, base?: Record<string, unknown>): Result<OpResult> {
    const p = sent as unknown as Record<string, unknown>;
    if (p === null || typeof p !== "object" || Array.isArray(p) || !Object.hasOwn(HAND_FIELDS, id)) return run(sent, meta);
    const fieldsOf = (q: Record<string, unknown>): ExprField[] => exprFields(id, base ? { ...base, ...q } : q).filter((f) => !base || Object.hasOwn(q, f.pointer.split("/")[1]!));
    const fields = fieldsOf(p);
    if (!fields.length) return run(sent, meta);
    const who = stepId === undefined ? id : "amend";
    const at = (pointer: string) => (stepId === undefined ? pointer : `/params${pointer}`);
    const long = overlong(fields);
    if (long) return fail(badParams(who, at(long.pointer), `an expression of at most ${MAX_EXPRESSION_BYTES} bytes`, long.text));
    // An amend may give a value its recorded text again (`base` holds the numbers it comes to).
    const misread = mistyped(fields, stepId === undefined ? undefined : (this.rawFolded ?? this.folded).steps.find((s) => s.stepId === stepId)?.params);
    if (misread) return fail(badParams(who, at(misread.field.pointer), misreadWords(misread), misread.field.text));
    const typed = definitionsIn(id, base ? { ...base, ...p } : p).filter((d) => Object.hasOwn(p, d.pointer.split("/")[1]!));
    const again = typed.find((d, i) => typed.findIndex((x) => x.name === d.name) < i);
    if (again) return fail(badParams(who, at(again.pointer), `one definition of \`${again.name}\` per call`, `${again.name} = ${again.expression}`));
    const defs = this.draft ? [] : typed;
    // The design's own parameter where it has this very definition: it is read by its name, with its unit.
    const had = (d: (typeof typed)[number]) => findParam((this.draft?.state ?? this.state).parameters, d.name)?.expression.trim() === d.expression.trim();
    const read = this.draft ? typed.filter(had) : typed;
    // A preview adds no parameter: a value that reads a name the call defines looks up what the definition comes to, in the
    // unit the parameter would take. Definitions land in their order, so one reads those before it (`len = 10`,
    // `wide = len / 2`).
    const previewed = new Map<string, Value>();
    const now = this.draft?.state ?? this.state;
    let table = now.parameters;
    // A bare number takes the field's unit, none for a direction or a count; an expression with its own unit keeps it
    // (parameters.ts inferUnit).
    const defining = (d: (typeof typed)[number]) => ({ name: d.name, expression: d.expression, ...(d.kind === "auto" ? {} : { unit: d.kind === "angle" ? "deg" : d.kind === "length" ? "mm" : "" }) });
    const undefinable = (d: (typeof typed)[number], why: unknown) => fail(badParams(who, at(d.pointer), `a definition the design can take (${String(why)})`, `${d.name} = ${d.expression}`));
    const lookupNow = (): Lookup => {
      const design = this.paramLookup();
      return previewed.size ? (name) => previewed.get(name) ?? design(name) : design;
    };
    for (const d of this.draft ? typed : []) {
      if (had(d)) continue;
      const r = evaluate(d.expression, lookupNow()), text = `${d.name} = ${d.expression}`;
      if (!r.ok) return fail(badParams(who, at(d.pointer), `a number or an expression that evaluates (\`${text}\`: ${r.error})`, text));
      const takes = kindOf(r.value) === "unitless" && (d.kind === "angle" || d.kind === "length") ? valueOfKind(d.kind, r.value.value) : r.value;
      previewed.set(d.name, takes);
      // The call's own checks: a name the design has already, or one that is reserved.
      const added = applyParameterCall("parameters.add", defining(d), table, "call", this.paramEnv(now));
      if ("error" in added) return undefinable(d, parameterRefused("parameters.add", added.error).context["reason"]);
      table = added.table;
    }
    const go = (m: Meta): Result<OpResult> => {
      const named = read.length ? replaceAt(p, read.map((d) => ({ pointer: d.pointer, value: d.name }))) : p;
      const lookup = lookupNow();
      const texts: ExprText[] = [];
      for (const f of fieldsOf(named)) {
        const r = evaluateField(f.text, f.kind, lookup);
        if (!r.ok) return fail(badParams(who, at(f.pointer), `a number or an expression that evaluates (\`${f.text}\`: ${r.error})`, f.text));
        // A driven dimension is measured only once its sketch has run: a step before the sketch may not read it (upstream
        // check_driven_timeline). A new step lands after every sketch; an amend keeps its step's place.
        const early = stepId === undefined ? undefined : this.drivenAfter(stepId, references(f.text));
        if (early) return fail(badParams(who, at(f.pointer), `an expression this step can read (\`${early.name}\` is a driven dimension of sketch ${early.sketch}, which comes after this step)`, f.text));
        texts.push({ pointer: f.pointer, text: f.text, kind: f.kind, value: r.value });
      }
      const numbers = replaceAt(named, texts.map((t) => ({ pointer: t.pointer, value: t.value })));
      const outer = this.exprTexts;
      // A text that reads a definition only previewed names no parameter of the design: the entry holds its number.
      this.exprTexts = { command: id, stepId, fields: texts.filter((t) => !previewed.size || !references(definition(t.text)?.expression ?? t.text).some((n) => previewed.has(n))) };
      try {
        return run(numbers as P, m);
      } finally {
        this.exprTexts = outer;
      }
    };
    if (!defs.length) return go(meta);
    return this.inUnit(meta, (next) => {
      // The step id a preview built ahead (mintStep) belongs to the call's own step, not to the parameters it defines
      // first: it is held back until the definitions have landed.
      const ahead = this.aheadMint;
      this.aheadMint = null;
      const defined: string[] = [];
      for (const d of defs) {
        // A parameter that already has this expression is only read (the plan's "How parameters live in the log"): the
        // same definition typed into a second box adds nothing.
        if (had(d)) continue;
        const r = this.changeParameters("parameters.add", defining(d), next(`define ${d.name}`));
        if (!r.ok) return undefinable(d, r.error.context["reason"] ?? r.error.what);
        defined.push(d.name);
      }
      this.aheadMint = ahead;
      const r = go(next());
      return r.ok ? ok({ ...r.value, operationId: meta.operationId, ...(defined.length ? { defined } : {}) }) : r;
    });
  }

  /** A dimension value of the other kind than the dimension the call decided (dimensionKindProblem): checked once the
   *  dimension's kind is known, as the entry is appended. */
  private dimensionKindError(entry: Entry, x: NonNullable<typeof this.exprTexts>): ErrorBase | null {
    if (x.command !== "sketch.dimension" && x.command !== "sketch.toggle_driven") return null;
    const f = x.fields.find((g) => g.pointer === "/value");
    if (!f || !("params" in entry)) return null;
    const mine = x.stepId === undefined ? entry.kind === "op" && entry.command === x.command : entry.kind === "amend" && entry.stepId === x.stepId;
    if (!mine) return null;
    const step = x.stepId === undefined ? undefined : (this.rawFolded ?? this.folded).steps.find((s) => s.stepId === x.stepId);
    const params = { ...(step?.params ?? {}), ...(entry.params as Record<string, unknown>) };
    // An amend is judged by the decision it records: a sketch edit's trial append records none (it may measure something
    // else now, so the step's old decision says nothing), and the append after it records the trial's.
    const decided = "decided" in entry ? entry.decided : undefined;
    if (x.command === "sketch.dimension" && x.stepId !== undefined && decided === undefined) return null;
    const angle = x.command === "sketch.dimension"
      ? decidedDimensionIsAngle(decided ?? step?.decided)
      : this.sketches().find((s) => s.stepId === params["sketch"])?.constraints.find((c) => c.id === params["constraint"])?.kind;
    const isAngleDim = typeof angle === "boolean" ? angle : angle && isDimension(angle) ? isAngle(angle) : undefined;
    if (isAngleDim === undefined) return null;
    const why = dimensionKindProblem(f.text, isAngleDim, this.paramLookup());
    return why ? badParams(x.stepId === undefined ? x.command : "amend", x.stepId === undefined ? "/value" : "/params/value", `a value of the dimension's kind (\`${f.text}\`: ${why})`, f.text) : null;
  }

  /** The first of `names` that is a driven dimension whose sketch comes after step `stepId` on the path, if any. */
  private drivenAfter(stepId: string, names: readonly string[]): DrivenName | undefined {
    const steps = (this.rawFolded ?? this.folded).steps;
    const at = steps.findIndex((s) => s.stepId === stepId);
    const table = (this.draft?.state ?? this.state).parameters;
    for (const n of names) {
      const d = drivenOf(table, n);
      if (d && steps.findIndex((s) => s.stepId === d.sketch) > at) return d;
    }
    return undefined;
  }

  /**
   * Component tree commands (C1; components.ts, commands/component.list.ts, commands/component.properties.ts).
   * `component.create`, `.rename`, `.delete`, `.move_features` and `.move_bodies` land as `op` entries;
   * `component.activate` and `.activate.parent` update session state without writing a log entry;
   * `component.from_bodies` runs `component.create` + `component.move_bodies` per body in one undo unit.
   */
  readonly component = {
    create: (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.mutate("component.create", params, meta, () => this.createComponent(params, meta)),
    activate: (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.mutate("component.activate", params, meta, () => this.activateComponent(params, meta)),
    activateParent: (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.mutate("component.activate.parent", params, meta, () => this.activateParentComponent(params, meta)),
    list: (params: ComponentListParams = {}): Result<ComponentListResult> => this.read("component.list", params) as Result<ComponentListResult>,
    rename: (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.mutate("component.rename", params, meta, () => this.renameComponent(params, meta)),
    delete: (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.mutate("component.delete", params, meta, () => this.deleteComponent(params, meta)),
    fromBodies: (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.mutate("component.from_bodies", params, meta, () => this.fromBodiesComponent(params, meta)),
    moveFeatures: (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.mutate("component.move_features", params, meta, () => this.moveFeaturesComponent(params, meta)),
    moveBodies: (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.mutate("component.move_bodies", params, meta, () => this.moveBodiesComponent(params, meta)),
    properties: (params: ComponentPropertiesParams = {}): Result<ComponentPropertiesResult> => this.read("component.properties", params) as Result<ComponentPropertiesResult>,
    pasteNew: (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.mutate("component.paste_new", params, meta, () => this.pasteNewComponent(params, meta)),
    mirror: (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.mutate("component.mirror", params, meta, () => this.mirrorComponents(params, meta)),
    mirrorBody: (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.mutate("component.mirror.body", params, meta, () => this.mirrorBodyStep(params, meta)),
    /** component.metadata, a read (src/ops/commands/component.metadata.ts): a component's part properties. */
    metadata: (params: Record<string, unknown>): Result<ComponentMetadataResult> => this.read("component.metadata", params) as Result<ComponentMetadataResult>,
    /** component.physical_override (materialops.ts): the mass a robot's file gives the component, kept with the design. */
    physicalOverride: (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.changeMaterials("component.physical_override", params, meta),
    /** component.metadata.set (partprops.ts): a component's part properties and free properties, all or nothing, one step. */
    metadataSet: (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.mutate("component.metadata.set", params, meta, () => this.setComponentMetadata(params, meta)),
    /** component.links, a read (src/ops/commands/component.links.ts): the linked STEP imports. */
    links: (): Result<unknown> => this.read("component.links", {}),
    /** component.apply_link_update (step A3a): new copies of linked files matched in, as one undo unit. */
    applyLinkUpdate: (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.mutate("component.apply_link_update", params, meta, () => this.applyLinkUpdate(params, meta)),
    /** component.break_link (step A3a): a linked STEP component unlinked, its bodies kept. */
    breakLink: (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.mutate("component.break_link", params, meta, () => this.breakLink(params, meta)),
  };

  /** The virtual component `id` would hold something: its name, or null (upstream refuse_filled_virtual, checked before
   *  the step lands rather than after: a step a virtual component would hold is refused). */
  private virtualRefusal(id: string, target: string, pointer: string, got: unknown): ErrorBase | null {
    const c = this.state.components.get(target);
    if (!c || !isVirtual(c.metadata)) return null;
    return componentRefused(id, pointer, `\`${c.name}\` is a virtual component: it can't hold bodies, sketches, construction planes or components`, got);
  }

  private setComponentMetadata(params: Record<string, unknown>, meta: Meta): Result<OpResult> {
    const id = "component.metadata.set";
    const bad = paramsError(id, params);
    if (bad) return fail(bad);
    const resolved = resolveComponent(this.state, params["component"], "component");
    if ("error" in resolved) return fail(componentRefused(id, "/component", resolved.error, params["component"]));
    if (resolved.id === ROOT_COMPONENT) return fail(componentRefused(id, "/component", "the root is the design: its properties are document.metadata.set's", params["component"]));
    const c = this.state.components.get(resolved.id)!;
    const call = componentMetadataCall(resolved.id, { metadata: c.metadata, properties: c.properties }, params);
    if (!("next" in call)) return fail(call);
    if (isVirtual(call.next.metadata) && !isVirtual(c.metadata)) {
      // Upstream: the active component can't be virtual, nor can one that holds bodies, sketches or components; what it
      // holds is what is live now (upstream virtual_holding: canvases too, and a feature step that failed).
      if (this._activeComponent === resolved.id) return fail(componentRefused(id, "/virtual", "the active component can't be virtual: activate another one first", true));
      const holds =
        [...this.state.bodies.values()].some((b) => b.component === resolved.id) ||
        [...this.state.sketches.values()].some((k) => k.component === resolved.id) ||
        [...this.state.components.values()].some((x) => x.parent === resolved.id) ||
        [...this.state.canvases.values()].some((x) => x.component === resolved.id) ||
        this.datumNames(resolved.id).length > 0 ||
        this.state.steps.some((x) => x.status === "failed" && FEATURE_COMMANDS.has(x.command) && !this.state.deletedSteps.has(x.stepId) && this.state.stepComponent.get(x.stepId) === resolved.id);
      if (holds) return fail(componentRefused(id, "/virtual", `\`${c.name}\` is a virtual component: it can't hold bodies, sketches, construction planes or components`, true));
    }
    const reply = (state: ReplayState) => {
      const now = state.components.get(resolved.id);
      return { component: resolved.id, metadata: structuredClone(now?.metadata ?? {}), properties: { ...(now?.properties ?? {}) }, changed_properties: [...call.changed] };
    };
    if (call.recorded === null) {
      return ok({ revision: this.log.revision, head: this.log.head, feature: "", created_bodies: [], changed_bodies: [], removed_bodies: [], evaluation: { status: "ok" }, warnings: [], operationId: meta.operationId, part: reply(this.state) });
    }
    const r = this.appendOp(id, call.recorded, meta, this.mintStep(), undefined, resolved.id);
    if (!r.ok) return r;
    return ok({ ...r.value, part: reply(this.draft?.state ?? this.state) });
  }

  /** Runs `run` with `_activeComponent` temporarily set to `comp`, restoring it afterwards. */
  private withActiveComponent<T>(comp: string, run: () => T): T {
    const prev = this._activeComponent;
    this._activeComponent = comp;
    try {
      return run();
    } finally {
      this._activeComponent = prev;
    }
  }

  /** Session-only component reply (component.activate and component.activate.parent). */
  private sessionComponentResult(active: string, meta: Meta, path: readonly string[] = []): Result<OpResult> {
    return ok({
      revision: this.log.revision,
      head: this.log.head,
      feature: "",
      active,
      ...(path.length ? { active_path: [...path] } : {}),
      created_bodies: [],
      changed_bodies: [],
      removed_bodies: [],
      evaluation: { status: "ok" },
      warnings: [],
      operationId: meta.operationId,
    });
  }

  private createComponent(params: Record<string, unknown>, meta: Meta): Result<OpResult> {
    const id = "component.create";
    const bad = paramsError(id, params);
    if (bad) return fail(bad);
    if (this.state.openSketch) return fail(disabled(id, `sketch ${this.state.openSketch} is being edited`, "sketch.finish"));
    let parent = this._activeComponent;
    if (params["parent"] !== undefined) {
      const resolved = resolveComponent(this.state, params["parent"], "parent");
      if ("error" in resolved) return fail(componentRefused(id, "/parent", resolved.error, params["parent"]));
      parent = resolved.id;
    }
    if (this.state.components.size >= MAX_COMPONENTS) {
      return fail(componentRefused(id, "/", `at most ${MAX_COMPONENTS} components per design`));
    }
    if (componentDepth(this.state.components, parent) >= MAX_COMPONENT_DEPTH) {
      return fail(componentRefused(id, "/parent", `component nesting exceeds ${MAX_COMPONENT_DEPTH} levels`, parent));
    }
    // Which place of the parent the new component is made in (upstream: "parent_path belongs to another component"
    // otherwise): the path it is active at when it is made active. Session state, never logged.
    let parentPath: readonly string[] | undefined;
    if (params["parent_path"] !== undefined) {
      if (parent === ROOT_COMPONENT) return fail(componentRefused(id, "/parent_path", "the design is placed nowhere: `parent_path` belongs to another component", params["parent_path"]));
      const at = instanceAt(this.instancesOf(), parent, params["parent_path"]);
      if ("error" in at) return fail(componentRefused(id, "/parent_path", `\`parent_path\` belongs to another component: ${at.error}`, params["parent_path"]));
      parentPath = at.instance.path;
    }
    const filled = this.virtualRefusal(id, parent, "/parent", params["parent"] ?? parent);
    if (filled) return fail(filled);
    const rawName = typeof params["name"] === "string" ? params["name"].trim() : "";
    const name = rawName ? rawName : freshComponentName(this.state.components);
    const quantity = typeof params["bom_quantity"] === "string" && params["bom_quantity"] !== "" ? params["bom_quantity"] : undefined;
    const made_virtual = params["virtual"] === true;
    // Its first placement (step A1): a `transform` in the parent, `grounded`, or the `mirror` component.mirror records.
    const transform = params["transform"] !== undefined ? tidyMat(orthonormalised(rigidPlacement(params["transform"], 1e-6)!)) : null;
    const p: Record<string, unknown> = {
      name,
      ...(parent !== ROOT_COMPONENT ? { parent } : {}),
      ...(transform && !isIdentityMat(transform) ? { transform } : {}),
      ...(typeof params["grounded"] === "boolean" ? { grounded: params["grounded"] } : {}),
      ...(params["mirror"] !== undefined ? { mirror: params["mirror"] } : {}),
      ...(quantity !== undefined ? { bom_quantity: quantity } : {}),
      ...(made_virtual ? { virtual: true } : {}),
    };
    const stepId = this.mintStep();
    const r = this.appendOp(id, p, meta, stepId, undefined, parent);
    if (!r.ok) return r;
    // Upstream: a virtual component is not activated unless asked, and can't be when asked (componentParamsError).
    const activate = typeof params["activate"] === "boolean" ? params["activate"] : !made_virtual;
    if (activate && !this.draft && this.state.components.has(stepId)) {
      this._activeComponent = stepId;
      const own = [...this.state.occurrences.values()].find((o) => o.component === stepId);
      if (parentPath && own) this._activePath = [...parentPath, own.id];
    }
    return r;
  }

  private activateComponent(params: Record<string, unknown>, meta: Meta): Result<OpResult> {
    const id = "component.activate";
    const bad = paramsError(id, params);
    if (bad) return fail(bad);
    if (this.state.openSketch) return fail(disabled(id, `sketch ${this.state.openSketch} is being edited`, "sketch.finish"));
    const resolved = resolveComponent(this.state, params["component"], "component");
    if ("error" in resolved) return fail(componentRefused(id, "/component", resolved.error, params["component"]));
    if (isVirtual(this.state.components.get(resolved.id)?.metadata)) return fail(componentRefused(id, "/component", "a virtual component can't be the active component: it holds no geometry", params["component"]));
    let path: readonly string[] = [];
    if (params["occurrence"] !== undefined || params["path"] !== undefined) {
      if (resolved.id === ROOT_COMPONENT) return fail(componentRefused(id, "/occurrence", "the design itself is placed nowhere", params["occurrence"] ?? params["path"]));
      // `path` alone: its last id is the occurrence.
      const occurrence = params["occurrence"] ?? (params["path"] as readonly string[]).at(-1);
      const picked = this.pickPlacement(id, { ...params, component: resolved.id, occurrence }, true);
      if (!picked.ok) return picked;
      if (picked.value.occ.component !== resolved.id) return fail(componentRefused(id, "/occurrence", "`occurrence` must be a placement of `component`", params["occurrence"]));
      // Several places of one occurrence (its parent placed more than once): `path` says which.
      const places = (this.instancesOf().get(resolved.id) ?? []).filter((i) => i.path.at(-1) === picked.value.occ.id);
      if (params["path"] === undefined && places.length > 1) return fail(componentRefused(id, "/path", `the occurrence sits in ${places.length} places (its parent is placed more than once): give \`path\``));
      path = picked.value.instance.path;
    }
    if (!this.draft) {
      this._activeComponent = resolved.id;
      this._activePath = path;
    }
    return this.sessionComponentResult(resolved.id, meta, path);
  }

  private activateParentComponent(params: Record<string, unknown>, meta: Meta): Result<OpResult> {
    const id = "component.activate.parent";
    const bad = paramsError(id, params);
    if (bad) return fail(bad);
    if (this.state.openSketch) return fail(disabled(id, `sketch ${this.state.openSketch} is being edited`, "sketch.finish"));
    if (this._activeComponent === ROOT_COMPONENT) {
      return fail(disabled(id, "the design is active: it has no parent to return to", "component.activate"));
    }
    // From an exact placement, the component that placement sits in and its placement there (empty when that is the
    // design); an occurrence.copy may place a component in another parent than the one it was made in.
    const placedIn = this.activePath.length ? this.state.occurrences.get(this.activePath.at(-1)!)?.parent : undefined;
    const parent = placedIn ?? this.state.components.get(this._activeComponent)?.parent ?? ROOT_COMPONENT;
    const path = parent === ROOT_COMPONENT ? [] : this.activePath.slice(0, -1);
    if (!this.draft) {
      this._activeComponent = parent;
      this._activePath = path;
    }
    return this.sessionComponentResult(parent, meta, path);
  }

  /**
   * Occurrence commands (step A1; occurrences.ts). `occurrence.copy` lands as an op of its own (the new placement's id is
   * its stepId); `occurrence.move`, `.ground` and `.reparent` amend the entry that made the placement (owner decision of
   * 2026-12-20: a move is no step in the history); `component.paste_new` lands a copy of a component's steps as one unit;
   * `component.mirror` lands placements whose transform follows their source.
   */
  readonly occurrence = {
    copy: (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.mutate("occurrence.copy", params, meta, () => this.copyOccurrence(params, meta)),
    move: (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.mutate("occurrence.move", params, meta, () => this.moveOccurrence(params, meta)),
    ground: (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.mutate("occurrence.ground", params, meta, () => this.groundOccurrence(params, meta)),
    reparent: (params: Record<string, unknown>, meta: Meta): Result<OpResult> => this.mutate("occurrence.reparent", params, meta, () => this.reparentOccurrence(params, meta)),
    properties: (params: OccurrencePropertiesParams): Result<OccurrencePropertiesResult> => this.read("occurrence.properties", params) as Result<OccurrencePropertiesResult>,
  };

  /** Each component's places in the world as the committed (or draft) state has them, worked out once per state. */
  private instancesOf(state: ReplayState = this.draft?.state ?? this.state): Map<string, Instance[]> {
    let hit = INSTANCES.get(state);
    if (!hit) INSTANCES.set(state, (hit = componentInstances(state.occurrences)));
    return hit;
  }

  /** Why geometry can't move from component `a` to `b` as it is (step A1): it is built in its component's own frame, so
   *  the move keeps it in place only where both stand in one place, the same one. Null when they do. */
  private placementsDiffer(a: string, b: string): string | null {
    if (a === b) return null;
    const instances = this.instancesOf(this.state);
    const pa = a === ROOT_COMPONENT ? [{ world: IDENTITY_MAT }] : (instances.get(a) ?? []);
    const pb = b === ROOT_COMPONENT ? [{ world: IDENTITY_MAT }] : (instances.get(b) ?? []);
    const many = pa.length > 1 ? a : pb.length > 1 ? b : null;
    if (many) return `${this.componentNameOf(many)} is placed more than once: moving geometry into or out of it would change how often it shows (moving the geometry with its placement is not ported)`;
    const wa = pa[0]?.world ?? IDENTITY_MAT;
    const wb = pb[0]?.world ?? IDENTITY_MAT;
    if (wa.some((v, k) => Math.abs(v - wb[k]!) > 1e-9)) return `${this.componentNameOf(a)} and ${this.componentNameOf(b)} are placed differently: the geometry would jump (moving it with its placement is not ported; move one placement onto the other first)`;
    return null;
  }

  private componentNameOf(component: string): string {
    return componentNameIn(this.state, component);
  }

  /** The placement a call names, and the one of its places in the world it means: `occurrence` (an id or a name), or
   *  `component` (its first placement) where the command takes one; `path` picks among the places of a component inside a
   *  component placed several times (when `needUniquePath` is true, an ambiguous multi-placed parent requires `path`). */
  private pickPlacement(id: string, p: Record<string, unknown>, componentKey: boolean, needUniquePath = false): Result<{ occ: Readonly<OccurrenceState>; instance: Instance }> {
    let occId: string;
    if (p["occurrence"] !== undefined) {
      const r = resolveOccurrence(this.state.occurrences, (c) => this.componentNameOf(c), p["occurrence"]);
      if ("error" in r) return fail(occurrenceRefused(id, "/occurrence", r.error, p["occurrence"]));
      occId = r.id;
      if (componentKey && p["component"] !== undefined) {
        const c = resolveComponent(this.state, p["component"], "component");
        if ("error" in c || c.id !== this.state.occurrences.get(occId)!.component) return fail(occurrenceRefused(id, "/component", "`component` and `occurrence` name different components", p["component"]));
      }
    } else {
      const c = resolveComponent(this.state, p["component"], "component");
      if ("error" in c) return fail(occurrenceRefused(id, "/component", c.error, p["component"]));
      if (c.id === ROOT_COMPONENT) return fail(occurrenceRefused(id, "/component", "the design itself is placed nowhere", p["component"]));
      const first = [...this.state.occurrences.values()].find((o) => o.component === c.id);
      if (!first) return fail(occurrenceRefused(id, "/component", `component ${this.componentNameOf(c.id)} is placed nowhere`, p["component"]));
      occId = first.id;
    }
    const occ = this.state.occurrences.get(occId)!;
    const places = (this.instancesOf().get(occ.component) ?? []).filter((i) => i.path.at(-1) === occ.id);
    if (p["path"] !== undefined) {
      const at = instanceAt(this.instancesOf(), occ.component, p["path"]);
      if ("error" in at || at.instance.path.at(-1) !== occ.id) return fail(occurrenceRefused(id, "/path", "error" in at ? at.error : "`path` must end at the occurrence", p["path"]));
      return ok({ occ, instance: at.instance });
    }
    if (needUniquePath && places.length > 1) {
      return fail(occurrenceRefused(id, "/path", `${occurrenceName(this.componentNameOf(occ.component), occ.number)} stands in ${places.length} places (its parent is placed more than once): give \`path\``));
    }
    const instance = places[0];
    if (!instance) return fail(occurrenceRefused(id, "/occurrence", `${occurrenceName(this.componentNameOf(occ.component), occ.number)} is placed nowhere: its parent is not placed`, occ.id));
    return ok({ occ, instance });
  }

  /** Where a parent component's frame stands in the world: by `parent_path`, else its first place. */
  private parentWorld(id: string, parent: string, parentPath: unknown): Result<Mat34> {
    const place = this.parentPlace(id, parent, parentPath);
    return place.ok ? ok(place.value.world) : place;
  }

  /** The placement of the parent named that a new or moved placement goes into (its path empty for the design). */
  private parentPlace(id: string, parent: string, parentPath: unknown): Result<Instance> {
    if (parent === ROOT_COMPONENT) {
      if (parentPath !== undefined) return fail(occurrenceRefused(id, "/parent_path", "the design is placed nowhere: `parent_path` belongs to another component", parentPath));
      return ok({ path: [], world: IDENTITY_MAT });
    }
    if (parentPath !== undefined) {
      const at = instanceAt(this.instancesOf(), parent, parentPath);
      if ("error" in at) return fail(occurrenceRefused(id, "/parent_path", at.error, parentPath));
      return ok(at.instance);
    }
    const places = this.instancesOf().get(parent) ?? [];
    const active = parent === this._activeComponent ? this.activePath : [];
    const hit = (active.length ? places.find((i) => samePath(i.path, active)) : undefined) ?? places[0];
    if (!hit) return fail(occurrenceRefused(id, "/parent", `component ${this.componentNameOf(parent)} is placed nowhere`, parent));
    return ok(hit);
  }

  /** The reply of an occurrence command, its placement as the state has it after the entry. */
  private placementReply(r: OpResult, occId: string): OpResult {
    const o = (this.draft?.state ?? this.state).occurrences.get(occId);
    if (!o) return r;
    return { ...r, occurrence: o.id, occurrence_name: occurrenceName(this.componentNameOf(o.component), o.number), component: o.component, parent: o.parent, transform: [...o.transform], grounded: o.grounded };
  }

  /** An amend of a placing entry's placement keys (transform, grounded, parent). The keys are not what an extension's
   *  builder owns, so an imported or generated component is moved like any other; its rebuild leaves them alone. */
  private amendPlacement(id: string, occId: string, change: Record<string, unknown>, meta: Meta): Result<OpResult> {
    const step = this.folded.steps.find((s) => s.stepId === occId);
    if (!step || !PLACING_COMMANDS.has(step.command)) return fail(internal(`${id}: occurrence ${occId} has no placing entry`));
    const entry: Entry = { kind: "amend", stepId: occId, params: json(change), intent: meta.intent, operationId: meta.operationId, at: this.stamp() };
    const r = this.appendEntry(entry, meta, occId);
    return r.ok ? ok(this.placementReply(r.value, occId)) : r;
  }

  private copyOccurrence(params: Record<string, unknown>, meta: Meta): Result<OpResult> {
    const id = "occurrence.copy";
    const bad = paramsError(id, params);
    if (bad) return fail(bad);
    if (params["mirror"] !== undefined) return fail(occurrenceRefused(id, "/mirror", "a mirrored placement is made by component.mirror, which works out where it goes", params["mirror"]));
    if (this.state.openSketch) return fail(disabled(id, `sketch ${this.state.openSketch} is being edited`, "sketch.finish"));
    const src = this.pickPlacement(id, params, true, params["in_place"] === true);
    if (!src.ok) return src;
    const { occ, instance } = src.value;
    let parent = occ.parent;
    if (params["parent"] !== undefined) {
      const c = resolveComponent(this.state, params["parent"], "parent");
      if ("error" in c) return fail(occurrenceRefused(id, "/parent", c.error, params["parent"]));
      parent = c.id;
    }
    if (wouldContainItself(this.state.occurrences, occ.component, parent)) return fail(occurrenceRefused(id, "/parent", "a component can't contain itself", params["parent"]));
    if (this.state.occurrences.size >= MAX_OCCURRENCES) return fail(occurrenceRefused(id, "/", `at most ${MAX_OCCURRENCES} occurrences per design`));
    const pw = params["in_place"] === true || params["parent_path"] !== undefined ? this.parentWorld(id, parent, params["parent_path"]) : null;
    if (pw && !pw.ok) return pw;
    const t = (params["translate"] as Vec3 | undefined) ?? [0, 0, 0];
    let transform: Mat34;
    if (params["transform"] !== undefined) transform = rigidPlacement(params["transform"], 1e-6)!;
    else if (params["in_place"] === true) transform = mulMat(invertRigid(pw!.value), mulMat(translationMat(t), instance.world));
    else transform = mulMat(translationMat(t), occ.transform);
    // A `transform` within the 1e-6 the params check allows is stored as the rotation it is meant to be.
    transform = tidyMat(orthonormalised(transform));
    if (!isPlacement(transform)) return fail(occurrenceRefused(id, "/translate", "the copy would be placed out of range (within 1e9 mm)", params["translate"]));
    const record: Record<string, unknown> = { component: occ.component, ...(parent !== ROOT_COMPONENT ? { parent } : {}), ...(isIdentityMat(transform) ? {} : { transform }), ...(typeof params["grounded"] === "boolean" ? { grounded: params["grounded"] } : {}) };
    const stepId = this.mintStep();
    const r = this.appendOp(id, record, meta, stepId, undefined, parent);
    return r.ok ? ok(this.placementReply(r.value, stepId)) : r;
  }

  private moveOccurrence(params: Record<string, unknown>, meta: Meta): Result<OpResult> {
    const id = "occurrence.move";
    const bad = paramsError(id, params);
    if (bad) return fail(bad);
    if (this.state.openSketch) return fail(disabled(id, `sketch ${this.state.openSketch} is being edited`, "sketch.finish"));
    const world = params["space"] === "world";
    const picked = this.pickPlacement(id, params, false, world);
    if (!picked.ok) return picked;
    const { occ, instance } = picked.value;
    const placing = this.folded.steps.find((s) => s.stepId === occ.id)!;
    if (mirrorSpecOf(placing.params)) return fail(disabled(id, `${occurrenceName(this.componentNameOf(occ.component), occ.number)} is a mirror and follows its source`, "a move of the occurrence it mirrors, or of the mirror plane (component.mirror again)"));
    if (occ.grounded && params["move_grounded"] !== true) return fail(disabled(id, `${occurrenceName(this.componentNameOf(occ.component), occ.number)} is grounded`, "move_grounded: true, or occurrence.ground with grounded: false first"));
    const tol = typeof params["tolerance"] === "number" ? params["tolerance"] : ROTATION_TOLERANCE;
    // Where the parent's frame stands in the world, at the place picked.
    const parentWorld = mulMat(instance.world, invertRigid(occ.transform));
    let next: Mat34;
    const rigid = (m: Mat34, k: string): Result<Mat34> => {
      if (orthogonalityError(m) > tol || determinant(m) <= 0) return fail(occurrenceRefused(id, `/${k}`, `\`${k}\` must be a rigid move: a rotation and a translation (no scale, shear or mirror), within tolerance ${tol}`, params[k]));
      return ok(orthonormalised(m));
    };
    if (params["to"] !== undefined || params["to_matrix"] !== undefined) {
      let target: Mat34;
      if (params["to_matrix"] !== undefined) {
        const m = rigid(readMat(params["to_matrix"])!, "to_matrix");
        if (!m.ok) return m;
        target = m.value;
      } else {
        const to = params["to"] as { position: Vec3; axis?: Vec3; angle?: unknown };
        const turn = to.axis !== undefined ? rotationMat(to.axis, readAngleRad(to.angle)!) : IDENTITY_MAT;
        if (!turn) return fail(occurrenceRefused(id, "/to/axis", "the axis must not be zero", to.axis));
        target = mulMat(translationMat(to.position), turn);
      }
      next = world ? mulMat(invertRigid(parentWorld), target) : target;
    } else {
      let delta: Mat34;
      if (params["matrix"] !== undefined) {
        const m = rigid(readMat(params["matrix"])!, "matrix");
        if (!m.ok) return m;
        delta = m.value;
      } else {
        const t = (params["translate"] as Vec3 | undefined) ?? [0, 0, 0];
        let turn: Mat34 = IDENTITY_MAT;
        if (params["axis"] !== undefined) {
          const r = rotationMat(params["axis"] as Vec3, readAngleRad(params["angle"])!, (params["origin"] as Vec3 | undefined) ?? [0, 0, 0]);
          if (!r) return fail(occurrenceRefused(id, "/axis", "the axis must not be zero", params["axis"]));
          turn = r;
        }
        delta = mulMat(translationMat(t), turn);
      }
      next = world ? mulMat(invertRigid(parentWorld), mulMat(delta, mulMat(parentWorld, occ.transform))) : mulMat(delta, occ.transform);
    }
    next = tidyMat(orthonormalised(next));
    if (!isPlacement(next)) return fail(occurrenceRefused(id, "/translate", "the move would place it out of range (within 1e9 mm)", params["translate"] ?? params["to"] ?? params["to_matrix"] ?? params["matrix"]));
    const r = this.amendPlacement(id, occ.id, { transform: isIdentityMat(next) ? null : next }, meta);
    if (!r.ok) return r;
    return ok({ ...r.value, pending: false });
  }

  private groundOccurrence(params: Record<string, unknown>, meta: Meta): Result<OpResult> {
    const id = "occurrence.ground";
    const bad = paramsError(id, params);
    if (bad) return fail(bad);
    const picked = this.pickPlacement(id, params, false);
    if (!picked.ok) return picked;
    const { occ } = picked.value;
    const grounded = typeof params["grounded"] === "boolean" ? params["grounded"] : !occ.grounded;
    return this.amendPlacement(id, occ.id, { grounded }, meta);
  }

  private reparentOccurrence(params: Record<string, unknown>, meta: Meta): Result<OpResult> {
    const id = "occurrence.reparent";
    const bad = paramsError(id, params);
    if (bad) return fail(bad);
    if (this.state.openSketch) return fail(disabled(id, `sketch ${this.state.openSketch} is being edited`, "sketch.finish"));
    const picked = this.pickPlacement(id, params, false, true);
    if (!picked.ok) return picked;
    const { occ, instance } = picked.value;
    const c = resolveComponent(this.state, params["parent"], "parent");
    if ("error" in c) return fail(occurrenceRefused(id, "/parent", c.error, params["parent"]));
    const parent = c.id;
    if (parent === occ.parent) return fail(occurrenceRefused(id, "/parent", `it is in ${this.componentNameOf(parent)} already`, params["parent"]));
    if (wouldContainItself(this.state.occurrences, occ.component, parent)) return fail(occurrenceRefused(id, "/parent", "a component can't contain itself", params["parent"]));
    if (componentDepth(this.state.components, parent) >= MAX_COMPONENT_DEPTH) return fail(occurrenceRefused(id, "/parent", `component nesting exceeds ${MAX_COMPONENT_DEPTH} levels`, params["parent"]));
    const placing = this.folded.steps.find((s) => s.stepId === occ.id)!;
    if (mirrorSpecOf(placing.params)) return fail(disabled(id, "a mirror's placement follows its source", "component.mirror into another parent"));
    // It keeps its place in the world (upstream).
    const into = this.parentPlace(id, parent, params["parent_path"]);
    if (!into.ok) return into;
    const next = tidyMat(orthonormalised(mulMat(invertRigid(into.value.world), instance.world)));
    // Replay reads an absent `parent` as the component the entry was appended in: back to the design from a component, the
    // entry names "root" outright.
    const parentValue = parent !== ROOT_COMPONENT ? parent : placing.component !== undefined && placing.component !== ROOT_COMPONENT ? ROOT_COMPONENT : null;
    const change = { parent: parentValue, transform: isIdentityMat(next) ? null : next };
    const prior = this.state;
    const raw = this.rawFolded ?? this.folded;
    const live = raw.steps.filter((s) => !raw.retracted.has(s.stepId));
    // What reads geometry through the placement follows it (upstream component_reparent.rs): a face plane's, a canvas's
    // and a projection's `path`.
    const paths = new Map<string, Record<string, unknown>>();
    for (const s of live) {
      const moved = rebasePaths(s.params as Record<string, unknown>, occ.id, [...into.value.path, occ.id]);
      if (!moved) return fail(occurrenceRefused(id, "/parent", `moving ${occurrenceName(this.componentNameOf(occ.component), occ.number)} would nest a reference of step ${s.stepId} (${s.command}) more than ${MAX_PLACEMENT_DEPTH} placements deep`, params["parent"]));
      if (moved !== s.params) paths.set(s.stepId, Object.fromEntries(Object.entries(moved).filter(([k, v]) => v !== s.params[k])));
    }
    // An extrude, a sweep or a pipe of another component's sketch records its frame in their lowest common component
    // (frames.ts profileFrame), which the move may change.
    const framed = live.filter((s) => recordedFrame(s.decided?.["profile_frame"]) !== null);
    if (this.draft) {
      const r = this.amendPlacement(id, occ.id, change, meta);
      return r.ok && paths.size ? ok({ ...r.value, warnings: ["a preview leaves the references that read the placement as they are: the move itself carries them along", ...r.value.warnings] }) : r;
    }
    const names = occurrenceName(this.componentNameOf(occ.component), occ.number);
    return this.inUnit(meta, (nextMeta) => {
      const landed = this.amendPlacement(id, occ.id, change, nextMeta());
      if (!landed.ok) return landed;
      let last = landed.value;
      const held = this.keepRecorded;
      this.keepRecorded = true;
      try {
        for (const s of live) {
          const frame = framed.includes(s) ? this.rebasedProfileFrame(s, prior, this.state.occurrences) : null;
          const partial = paths.get(s.stepId);
          if (!frame && !partial) continue;
          const decided = frame ? { ...s.decided, profile_frame: frame } : s.decided;
          const m = nextMeta(`${id}: ${s.stepId} (${s.command}) follows ${names}`);
          const r = this.appendEntry({ kind: "amend", stepId: s.stepId, params: json(partial ?? {}), ...(decided ? { decided: json(decided) } : {}), intent: m.intent, operationId: m.operationId, at: this.stamp() }, m, s.stepId);
          if (!r.ok) return r;
          last = r.value;
        }
      } finally {
        this.keepRecorded = held;
      }
      const was = new Map(prior.steps.map((s) => [s.stepId, s.status]));
      const broke = this.state.steps.find((s) => s.status === "failed" && was.get(s.stepId) !== "failed");
      if (broke) return fail(occurrenceRefused(id, "/parent", `moving ${names} would break step ${broke.stepId} (${broke.command}): ${broke.error ?? "it does not build"}`, params["parent"]));
      const bodies = [...bodyChanges(prior, this.state)];
      const named = (c: "created" | "changed" | "removed") => bodies.filter(([, x]) => x === c).map(([n]) => n);
      return ok({
        ...this.placementReply(landed.value, occ.id),
        revision: last.revision,
        head: last.head,
        operationId: meta.operationId,
        warnings: last.warnings,
        created_bodies: named("created"),
        changed_bodies: named("changed"),
        removed_bodies: named("removed"),
      });
    });
  }

  /** The profile frame step `s` recorded, for the lowest component that holds it and its sketch after a placement moved
   *  into another component, so its bodies stay where they are (upstream component_reparent.rs `rebased_frames`); null
   *  when that component is the same one. */
  private rebasedProfileFrame(s: FoldedStep, before: ReplayState, after: ReadonlyMap<string, Readonly<OccurrenceState>>): Mat34 | null {
    const captured = recordedFrame(s.decided?.["profile_frame"]);
    const owner = before.sketches.get(String(s.params[s.command === "solid.pipe" ? "path_sketch" : "sketch"]))?.component;
    if (!captured || owner === undefined) return null;
    const reader = before.stepComponent.get(s.stepId) ?? s.component ?? ROOT_COMPONENT;
    const [old, now] = [commonAncestor(before.occurrences, reader, owner), commonAncestor(after, reader, owner)];
    if (old === now) return null;
    return tidyMat(orthonormalised(mulMat(transformIn(after, owner, now), mulMat(invertRigid(transformIn(before.occurrences, owner, old)), captured))));
  }

  /** Gives the bodies and components a paste made what their originals had when it started (upstream component_clone.rs
   *  1611-1622): the material, being left out of the mass or given one, and the mass override. `holderOf`: the copy of a body, by
   *  maker; `fresh`: the copy of a component. */
  private copyMaterials(was: ReplayState, inside: ReadonlySet<string>, holderOf: (maker: string) => string | undefined, fresh: ReadonlyMap<string, string>, next: (what?: string) => Meta): Result<void> {
    const nowOf = new Map([...this.state.bodies].map(([name, b]) => [b.maker, name]));
    const groups = new Map<string, { material: MaterialRef; bodies: { maker: string; body: string }[] }>();
    const leftOut: { maker: string; body: string }[] = [], counted: { maker: string; body: string }[] = [], ungiven: { maker: string; body: string }[] = [];
    const given: { mass: number; bodies: { maker: string; body: string }[] }[] = [];
    for (const [, b] of was.bodies) {
      if (!inside.has(b.component)) continue;
      const maker = holderOf(b.maker), body = maker === undefined ? undefined : nowOf.get(maker);
      if (maker === undefined || body === undefined) continue;
      const had = was.materials.bodies.get(b.maker)?.material, material = had ?? assignedMaterial(was.materials, b.maker);
      // A copy made inside the component follows the copy of its original, as the original's does.
      if (material && materialOf(was.materials, material) && (had || JSON.stringify(assignedMaterial(this.state.materials, maker)) !== JSON.stringify(material))) {
        const key = JSON.stringify(material);
        if (!groups.has(key)) groups.set(key, { material, bodies: [] });
        groups.get(key)!.bodies.push({ maker, body });
      }
      const mass = was.materials.given.get(b.maker), has = this.state.materials.given.get(maker);
      if (!addsMass(was.materials, b.maker)) leftOut.push({ maker, body });
      // A copy step landed again reads its source as it is now: one left out since the original was copied leaves out this,
      // and one given a mass since gives it this.
      else if (mass !== undefined) {
        if (mass !== has) given.push({ mass, bodies: [{ maker, body }] });
      } else if (!addsMass(this.state.materials, maker)) counted.push({ maker, body });
      else if (has !== undefined) ungiven.push({ maker, body });
    }
    const names = (list: readonly { body: string }[]) => list.map((x) => x.body);
    const steps: { id: MaterialStep; params: Record<string, unknown>; decided: unknown }[] = [...groups.values()].map(({ material, bodies }) => ({ id: "material.assign", params: { bodies: names(bodies), material: materialOf(was.materials, material)!.name }, decided: { material, bodies, each: true } }));
    for (const [bodies, include] of [[leftOut, false], [counted, true]] as const) if (bodies.length) steps.push({ id: "body.mass", params: { bodies: names(bodies), include }, decided: { include, bodies } });
    for (const { mass, bodies } of given) steps.push({ id: "body.mass", params: { body: bodies[0]!.body, mass }, decided: { mass, bodies } });
    if (ungiven.length) steps.push({ id: "body.mass", params: { bodies: names(ungiven), mass: null }, decided: { mass: null, bodies: ungiven } });
    for (const [component, override] of was.materials.overrides) {
      const copy = inside.has(component) ? fresh.get(component) : undefined;
      if (copy !== undefined) steps.push({ id: "component.physical_override", params: { component: copy, ...override }, decided: { component: copy, override } });
    }
    for (const s of steps) {
      const r = this.appendOp(s.id, s.params, next(), this.mintStep(), s.decided as Decided, ROOT_COMPONENT);
      if (!r.ok) return r;
    }
    return ok(undefined);
  }

  /**
   * component.paste_new: an independent copy of a component, its history and the components inside it, placed where the
   * source is (or translated). Every step of the source's components on the path is landed again under a new step id, its
   * params with every source step id replaced by the copy's (step ids are ULIDs, unique strings, so a replace of each,
   * whole or inside a role, renames every reference and nothing else), body names given a free `(n)` suffix. A body made
   * outside the tree and moved into it is a frozen import of its STEP snapshot (step PN3); a change a step outside made to
   * a body of the tree is frozen where it happened, and the copied steps it replaces are folded (step PN4), unless it is
   * one upstream brings into the copy as its own step (step PN5). One unit.
   */
  private pasteNewComponent(params: Record<string, unknown>, meta: Meta): Result<OpResult> {
    const id = "component.paste_new";
    const bad = paramsError(id, params);
    if (bad) return fail(bad);
    if (this.state.openSketch) return fail(disabled(id, `sketch ${this.state.openSketch} is being edited`, "sketch.finish"));
    if (this.draft) return fail(disabled(id, "a preview shows one step, and component.paste_new lands a copy of a component's history", "component.paste_new itself"));
    const src = this.pickPlacement(id, params, true, params["in_place"] === true);
    if (!src.ok) return src;
    const { occ, instance } = src.value;
    let parent = occ.parent;
    if (params["parent"] !== undefined) {
      const c = resolveComponent(this.state, params["parent"], "parent");
      if ("error" in c) return fail(occurrenceRefused(id, "/parent", c.error, params["parent"]));
      parent = c.id;
    }
    if (parent !== occ.parent && params["path"] === undefined) {
      const places = (this.instancesOf().get(occ.component) ?? []).filter((i) => i.path.at(-1) === occ.id);
      if (places.length > 1) return fail(occurrenceRefused(id, "/path", `${occurrenceName(this.componentNameOf(occ.component), occ.number)} stands in ${places.length} places (its parent is placed more than once): give \`path\``));
    }
    const inside = componentsWithin(this.state.components, occ.component);
    if (inside.has(parent)) return fail(occurrenceRefused(id, "/parent", "not the component or one inside it", params["parent"]));
    // What the copy is made of: the steps of the component and of the components defined inside it, in log order, each
    // where it stands now (upstream owned_feats, cc 816). Step PN2 of "Paste New of moved work, as upstream" (decision 68
    // of docs/plans/2026-11-18-extensions-mesh-assemblies.md): a component.move_features leaves no step in the copy
    // (upstream rewrites a feature's component in place), and a component.move_bodies is copied only when it moves bodies
    // between two components of the copy (transfer_into_copy, cc 2177).
    const live = (s: FoldedStep) => !this.folded.retracted.has(s.stepId) && !this.state.deletedSteps.has(s.stepId) && this.state.steps.find((x) => x.stepId === s.stepId)?.status !== "retracted";
    const moves = bodyMovesOf(this.folded, this.state, live);
    const leaving = new Set(moves.filter((m) => inside.has(m.from) && !inside.has(m.to)).map((m) => m.step.stepId));
    // A move that brings a body in from outside is not copied: the copy holds the body as frozen geometry where the move
    // put it (step PN3; upstream replays the entering transfer as no move, transfer_into_copy cc 2177-2186). One that also
    // moves bodies inside the tree is copied without the bodies that came in.
    const entering = moves.filter((m) => !inside.has(m.from) && inside.has(m.to));
    const enteringOnly = new Set(entering.filter((m) => moves.every((x) => x.step !== m.step || (!inside.has(x.from) && inside.has(x.to)))).map((m) => m.step.stepId));
    const steps = this.folded.steps.filter((s) => live(s) && s.command !== "component.move_features" && !leaving.has(s.stepId) && !enteringOnly.has(s.stepId) && (inside.has(s.stepId) && s.command === "component.create" ? true : inside.has(this.stepComponentOf(s.stepId))));
    const outside = steps.find((s) => s.owner !== undefined && !steps.some((x) => x.stepId === s.owner));
    if (outside) return fail(occurrenceRefused(id, "/component", `step ${outside.stepId} was generated by extension step ${outside.owner}, which is not in the component: copy the component that holds the extension step`, params["component"]));
    const copied = new Set(steps.map((s) => s.stepId));
    const sourceNames = featureNamesOf(this.folded, this.state.deletedSteps);
    const sourceLabel = (sid: string) => this.stepLabel(sourceNames, sid);
    const treeName = this.componentNameOf(occ.component);
    // What happened to each body while the tree held it that the copy does not repeat by copying a step (steps PN3 and
    // PN4 of "Paste New of moved work, as upstream"; upstream plan_external_features, cce 477-771, and the loop over the
    // copy's slots, cc 1036-1153): a body that came in from outside, and one a step outside changed in the tree, is
    // frozen there (a STEP snapshot of it as it stood right after, imported as "<body> Base", the copy's own body removed
    // first as "<body> External Update"); one a step outside removed, or that moved out, is removed there ("<body>
    // External Remove"), unless step PN5 brings it into the copy (below).
    // Step PN5: an outside step upstream brings into the copy (bringPlan, cce 477-599) lands there as the copy's own
    // step, in the copy of its bodies' component, its own coordinates moved by the frame change, its helper sketches
    // with it; every other outside change is frozen (PN4). When the copy with brought steps does not land, it is made
    // again with every one of them frozen (upstream build_to_retried, cc 737-757).
    let brought = 0;
    const stepComp = (sid: string) => this.stepComponentOf(sid);
    const occs = this.state.occurrences;
    const placedTimes = (c: string) => [...occs.values()].filter((o) => o.component === c).length;
    // Upstream compute_frame_delta (cce 218): inv(W(to)) · W(from), refused when it is not the identity and either
    // component is placed more than once.
    const frameDelta = (from: string, to: string): Mat34 | null => {
      if (from === to) return IDENTITY_MAT;
      const d = tidyMat(mulMat(invertRigid(worldOf(occs, to)), worldOf(occs, from)));
      if (!isIdentityMat(d, 1e-9) && ((from !== ROOT_COMPONENT && placedTimes(from) > 1) || (to !== ROOT_COMPONENT && placedTimes(to) > 1))) return null;
      return d;
    };
    // The copy asks no question the design has answered: a reference a rebind answered is copied as the answer.
    const answers = new Map(
      this.folded.steps.map((s) => {
        const a = withRebinds(s, this.folded);
        // The edges a blend's index picks meant are recorded beside its params: each rebound one is the answer.
        const edges = a !== s && a.decided?.["edges"] !== undefined ? recordedPicks(s, this.folded.resolutions) : undefined;
        const refs = a !== s && EDGE_BLENDS.has(s.command) ? parseFilletEdges(s.params["edges"]) : null, was = recordedPlaces(s.decided, refs?.refs.length ?? 0);
        // How each answer's edge lies was recorded with the answer.
        const places = (refs?.all ? [] : (refs?.refs ?? [])).map((r, i) => {
          const res = this.folded.resolutions.get(conflictKey(s.stepId, r));
          return (res && "rebind" in res ? res.edge_place : was[i]) ?? null;
        });
        const held = places.some((x) => x !== null);
        return [s.stepId, edges || held ? { ...a, decided: { ...a.decided, ...(edges ? { edges } : {}), ...(held ? { [EDGE_PLACES]: places } : {}) } } : a] as const;
      }),
    );
    const answered = (sid: string): FoldedStep => answers.get(sid)!;
    const attempt = (bringing: boolean): Result<OpResult> => {
      const order = new Map(this.folded.steps.map((s, i) => [s.stepId, i]));
      const liveIds = new Set(this.folded.steps.filter(live).map((s) => s.stepId));
      const isLive = (sid: string) => liveIds.has(sid);
      const bring: ReadonlyMap<string, Brought> = bringing ? bringPlan({ folded: this.folded, state: this.state, inside, root: occ.component, copied, live: isLive, componentOf: stepComp, bodies: bodyStepsOf(this.folded, this.state, isLive, stepComp), frameDelta }) : new Map();
      brought = [...bring.values()].filter((b) => b.helperOf === undefined).length;
      const { changes, outside: changedOutside } = bodyChangesOf(this.folded, this.state, inside, copied, isLive, stepComp, new Set(bring.keys()));
      // A copied step that changed a body while it was outside the tree would change it twice in the copy (upstream bases
      // the copy on the body where it came in); it changed the original's body outside the tree (cc 2004).
      for (const o of changedOutside) {
        if (!copied.has(makerStep(o.maker)) && !changes.some((c) => c.maker === o.maker)) continue;
        const entry = changes.find((c) => c.maker === o.maker && c.why === "entry" && c.index > o.index);
        return fail(occurrenceRefused(id, "/component", `copy would modify a source body; external destructive dependencies are not supported: ${sourceLabel(o.by)} changes ${o.name} ${entry ? `before step ${entry.by} moves it into ${treeName}` : `while it is outside ${treeName}`}`, params["component"]));
      }
      // A brought step as the copy lands it (upstream prepare_brought_feature, cce 826): narrowed to the tree's bodies, its
      // own coordinates moved by the frame change.
      const prepared = new Map<string, FoldedStep>();
      for (const [sid, b] of bring) prepared.set(sid, this.broughtStep(answered(sid), b));
      const candidates = this.folded.steps.filter((s) => copied.has(s.stepId) || bring.has(s.stepId)).map((s) => prepared.get(s.stepId) ?? answered(s.stepId));
      // Folding (cce 645-755): the copied and brought steps that only shaped a body before its last outside change, and
      // the snapshots before it nothing reads, are left out; the later steps' references to them are given the snapshot's
      // faces.
      const fold = foldPlan(candidates, order, this.state, changes, (sid) => {
        const b = bring.get(sid);
        return b ? new Set(b.makers) : undefined;
      });
      const landing = candidates.filter((s) => !fold.dropped.has(s.stepId));
      const landingIds = new Set(landing.map((s) => s.stepId));
      const freezes = changes.filter((c) => c.kind === "freeze" && !fold.skipped.has(c));
      const frozenMakers = new Set(freezes.filter((c) => !copied.has(makerStep(c.maker))).map((c) => c.maker));
      // The first snapshot of a body made outside the tree that came in is its base, first among the copy's steps of the
      // component it came into (upstream freezes it before the copied history, cc 1012), in upstream's words for a mesh.
      const firstOf = new Map<string, BodyChange>();
      for (const c of changes) if (!firstOf.has(c.maker)) firstOf.set(c.maker, c);
      const isBase = (c: BodyChange) => c.why === "entry" && !copied.has(makerStep(c.maker)) && firstOf.get(c.maker) === c;
      for (const c of freezes) {
        if (c.body && isMeshBody(c.body)) return fail(occurrenceRefused(id, "/component", isBase(c) ? `Paste New of a reassigned mesh body is not supported yet: ${c.name}` : `Paste New of a mesh body modified outside the component is not supported yet: ${c.name}`, params["component"]));
      }
      // A copied step that changes or removes a body outside the copy would change the original again (cc 2001, 2004).
      const change = sourceChangeOf(landing.filter((s) => !bring.has(s.stepId)).map((s) => s.stepId), (m) => copied.has(makerStep(m)) || frozenMakers.has(m), this.state);
      if (change) {
        const body = [...this.state.bodies].find(([, b]) => b.maker === change.maker)?.[0] ?? this.bodyNameNow(change.maker, sourceLabel(makerStep(change.maker)));
        const why = change.kind === "modify" ? "copy would modify a source body; external destructive dependencies are not supported" : "copy would remove a source body outside its independent history";
        return fail(occurrenceRefused(id, "/component", `${why}: ${sourceLabel(change.step)} ${change.kind === "modify" ? "changes" : "removes"} ${body}, which is not in ${treeName}`, params["component"]));
      }
      // The copy's history: the copied steps in log order, each change of a body at its place among them (before the copied
      // steps after it), a base right after the component.create that makes its component's copy.
      const plan: ({ readonly copy: FoldedStep } | { readonly change: BodyChange })[] = [];
      {
        const bases = new Map<string, BodyChange[]>();
        const placed = changes.filter((c) => !fold.skipped.has(c) && !isBase(c));
        for (const c of changes) if (!fold.skipped.has(c) && isBase(c)) bases.set(c.component, [...(bases.get(c.component) ?? []), c]);
        let d = 0;
        for (const [k, s] of this.folded.steps.entries()) {
          while (d < placed.length && placed[d]!.index <= k) plan.push({ change: placed[d++]! });
          if (!landingIds.has(s.stepId)) continue;
          plan.push({ copy: prepared.get(s.stepId) ?? answered(s.stepId) });
          if (s.command === "component.create") for (const c of bases.get(s.stepId) ?? []) plan.push({ change: c });
        }
        while (d < placed.length) plan.push({ change: placed[d++]! });
      }
      // The design before the copy, which the copy is checked against when it has landed (step PN6, copycheck.ts).
      const before = { steps: this.folded.steps, state: this.state };
      const sources = [...this.state.bodies].map(([name, b]) => ({ name, maker: b.maker, step: b.step, component: b.component }));
      const fresh = new Map<string, string>();
      // The copied steps' ids sort as the ids they stand for: roles hold step ids, and where a chamfer's two faces tie, the
      // face whose role sorts first takes the first distance, in the copy as in the original.
      const minted = landing.map(() => this.mintStep()).sort();
      [...landing].sort((a, b) => (a.stepId < b.stepId ? -1 : 1)).forEach((s, k) => fresh.set(s.stepId, minted[k]!));
      // Body names: each body made in the copy (including consumed intermediates) gets a name no body has, nor one a step
      // used up: it still goes by its name, and stands again when that step keeps its tools.
      const taken = this.namesHeld();
      const renamed = new Map<string, string>();
      const allocBodyName = (name: string) => {
        if (renamed.has(name)) return;
        const n = uniqueBodyName(name, (x) => x === name || taken.has(x));
        taken.add(n);
        renamed.set(name, n);
      };
      for (const [name, b] of this.state.bodies) {
        if (inside.has(b.component)) allocBodyName(name);
      }
      for (const s of landing) {
        if (s.command === "component.create" || s.command === "component.rename" || s.command === "sketch.create" || isConstructCommand(s.command)) continue;
        // A name of spaces alone is a name too.
        if (typeof s.params["name"] === "string" && taken.has(s.params["name"])) allocBodyName(s.params["name"]);
      }
      for (const s of landing) for (const n of givenNames(s)) if (taken.has(n)) allocBodyName(n);
      for (const c of freezes) allocBodyName(c.name);
      // The snapshots (upstream freeze_body_snapshot): each body written as a STEP file of its own (the kernel's
      // writeStep, NuoCAD's header), put in the design's assets as an imported file is, and read back as the copy's
      // file.import_body will read it. An asset added here is let go when the copy lands (the log names it then) and
      // dropped when it does not.
      const added: string[] = [];
      const letGo = (landed: boolean) => {
        for (const a of added) if (landed) this.assets.release(a);
        else this.dropAsset(a);
      };
      const snapshots = new Map<BodyChange, { readonly step: string; readonly path: string }>();
      for (const c of freezes) {
        let text: string;
        try {
          text = withStepHeader(this.replayer.stepText(`${c.name} independent base`, [{ name: c.name, body: c.body! }]), { fileName: `${c.name} independent base.step` });
        } catch (e) {
          letGo(false);
          return fail(occurrenceRefused(id, "/component", `the frozen copy of ${c.name} could not be written as STEP: ${e instanceof Error ? e.message : String(e)}`, params["component"]));
        }
        const asset = this.addAsset(new TextEncoder().encode(text));
        if (!asset.ok) {
          letGo(false);
          return asset;
        }
        added.push(asset.value.asset);
        const read = this.replayer.stepFile(asset.value.asset, "z", "file", false);
        if ("error" in read || read.shapes.length !== 1) {
          letGo(false);
          return fail(occurrenceRefused(id, "/component", `the frozen copy of ${c.name} does not read back as one body: ${"error" in read ? read.error : `${read.shapes.length} bodies`}`, params["component"]));
        }
        snapshots.set(c, { step: this.mintStep(), path: asset.value.asset });
      }
      // A copied move that also brought bodies in from outside moves only the others (the ones that came in are frozen).
      const given = new Map<string, { readonly params: Record<string, unknown>; readonly decided: Decided | undefined }>();
      for (const s of landing) {
        let p = s.params;
        let d = s.decided;
        if (s.command === "component.move_bodies" && Array.isArray(d?.["bodies"])) {
          const came = new Set(entering.filter((m) => m.step.stepId === s.stepId).map((m) => m.maker));
          if (came.size) {
            const keep = (d["bodies"] as unknown[]).map((m) => !(typeof m === "string" && came.has(m)));
            p = { ...p, bodies: (Array.isArray(p["bodies"]) ? (p["bodies"] as unknown[]) : []).filter((_, i) => keep[i] !== false) };
            d = { ...d, bodies: (d["bodies"] as unknown[]).filter((_, i) => keep[i]) };
          }
        }
        if (p !== s.params || d !== s.decided) given.set(s.stepId, { params: p, decided: d });
      }
      // Which snapshot holds each body as the copy lands, and which held it when each copied step landed: the copy's maker
      // of a body is the snapshot's import from there.
      interface Snap { readonly index: number; readonly step: string }
      const snapNow = new Map<string, Snap>();
      const snapsAt = new Map<string, ReadonlyMap<string, Snap>>();
      // A pattern's copy is known by its step and its place.
      const freshMaker = (maker: string): string | undefined => {
        const step = makerStep(maker), now = fresh.get(step);
        return now === undefined ? undefined : now + maker.slice(step.length);
      };
      const holderOf = (maker: string): string | undefined => snapNow.get(maker)?.step ?? (landingIds.has(makerStep(maker)) ? freshMaker(maker) : undefined);
      const sourceParts = this.state.parts, sourceMotions = this.state.motions;
      const makersOf = (t: string) => [t, ...(sourceParts.get(t) ?? []).map((x) => x.maker)];
      // A step `t` a role names whose faces a snapshot had replaced where the copy's producer landed (`at`).
      const superseded = (t: string, at: ReadonlyMap<string, Snap>) => {
        const was = landingIds.has(t) ? snapsAt.get(t) : undefined;
        return makersOf(t).some((m) => at.get(m) !== undefined && at.get(m) !== was?.get(m));
      };
      // The copied steps' references to faces, edges and corners of a body a snapshot holds, given the snapshot's as each
      // step lands (cc 1847-1921): those of a producer the copy does not land (outside, or folded) or that a later
      // snapshot replaced, on the snapshot; those of a copied producer that built on a snapshot, or whose role names faces
      // a snapshot replaced, on the copy's producer.
      const rebinding: Rebinding = {
        original: sourceParts,
        current: () => this.state.parts,
        target: (producer, role, part) => {
          if (!part) return undefined;
          const now = snapNow.get(part.maker);
          // The snapshot holds the body as it stood right after the step at `index`.
          const frozen = now && { step: now.step, maker: now.step, before: now.index + 1 };
          if (!landingIds.has(producer)) return frozen;
          const at = snapsAt.get(producer) ?? new Map<string, Snap>();
          const then = at.get(part.maker);
          if (now !== then && frozen) return frozen;
          if (then || (role !== undefined && (role.match(STEP_IDS_IN) ?? []).some((t) => superseded(t, at)))) return { step: fresh.get(producer)!, maker: then?.step ?? freshMaker(part.maker) ?? part.maker };
          return undefined;
        },
        placed: (part, before) => this.replayer.partAt(part, sourceMotions, before),
        reads: this.replayer,
        labelOf: sourceLabel,
        rebound: new Set(),
      };
      // Every step id of the copy in a param, whole or inside a string (a role names the faces of the steps that made them);
      // a body's maker, the snapshot that holds the body now.
      const remap = (v: unknown): unknown => {
        if (typeof v === "string") return snapNow.get(v)?.step ?? fresh.get(v) ?? v.replace(STEP_IDS_IN, (t) => fresh.get(t) ?? t);
        if (Array.isArray(v)) return v.map(remap);
        if (v !== null && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, remap(x)]));
        return v;
      };
      // A folded step a copied step still names after rebinding (one the snapshot holds no place for).
      const foldedIn = (v: unknown): string | undefined => {
        if (typeof v === "string") return (v.match(STEP_IDS_IN) ?? []).find((t) => fold.dropped.has(t) && !snapNow.has(t));
        if (Array.isArray(v)) for (const x of v) {
          const f = foldedIn(x);
          if (f) return f;
        }
        else if (v !== null && typeof v === "object") for (const x of Object.values(v)) {
          const f = foldedIn(x);
          if (f) return f;
        }
        return undefined;
      };
      const needParentWorld = params["in_place"] === true || parent !== occ.parent;
      const pw = needParentWorld || params["parent_path"] !== undefined ? this.parentWorld(id, parent, params["parent_path"]) : null;
      if (pw && !pw.ok) return pw;
      const t = (params["translate"] as Vec3 | undefined) ?? [0, 0, 0];
      let transform: Mat34;
      if (needParentWorld) transform = mulMat(invertRigid(pw!.value), mulMat(translationMat(t), instance.world));
      else transform = mulMat(translationMat(t), occ.transform);
      transform = tidyMat(orthonormalised(transform));
      const root = occ.component;
      const copySuffix = " (copy)";
      const rawCopyBase = this.componentNameOf(root);
      const copyName = rawCopyBase.length + copySuffix.length <= MAX_COMPONENT_NAME_CHARS
        ? `${rawCopyBase}${copySuffix}`
        : `${rawCopyBase.slice(0, MAX_COMPONENT_NAME_CHARS - copySuffix.length).trimEnd()}${copySuffix}`;
      // A reference's placement path into the copied tree (upstream cloned_path, cc 76): re-rooted at the copy's placement,
      // each later occurrence the copy's; one through an occurrence outside the copy, or that does not pass through the
      // copied component's placement, is refused in upstream's words.
      const copyPath = (): string[] => {
        const own = fresh.get(root)!;
        if (parent === ROOT_COMPONENT) return [own];
        if (parent === occ.parent) return [...instance.path.slice(0, -1), own];
        const given = params["parent_path"];
        if (isRefPath(given)) return [...given, own];
        return [...((this.instancesOf().get(parent) ?? [])[0]?.path ?? []), own];
      };
      const reroot = (v: unknown, label: string): unknown => {
        const walk = (x: unknown, top: boolean): unknown => {
          if (Array.isArray(x)) return x.map((y) => walk(y, false));
          if (x === null || typeof x !== "object") return x;
          const o = x as Record<string, unknown>;
          const out: Record<string, unknown> = Object.fromEntries(Object.entries(o).map(([k, y]) => [k, k === "path" ? y : walk(y, false)]));
          const path = o["path"];
          // A pipe's or a sweep's own `path` lists curves; a reference's names occurrences, beside what it reads.
          if (top || !isRefPath(path) || !["face", "edge", "vertex", "body", "sketch"].some((k) => k in o) || !path.every((p) => occs.has(p))) return out;
          if (!inside.has(occs.get(path.at(-1)!)!.component)) return out;
          const start = path.findIndex((p) => occs.get(p)!.component === root);
          if (start < 0) throw new RangeError(`copied ${label} placement is outside the copied component tree`);
          const mapped = copyPath();
          for (const p of path.slice(start + 1)) {
            const f = fresh.get(p);
            if (f === undefined) throw new RangeError(`copied ${label} path has an external descendant`);
            mapped.push(f);
          }
          if (mapped.length > MAX_PLACEMENT_DEPTH) throw new RangeError(`copied ${label} path exceeds placement depth limit`);
          out["path"] = mapped;
          return out;
        };
        return walk(v, true);
      };
      // The steps a copied step lists for their bodies (featureBodies.ts), as its copy lists them: the copy of each, and the
      // snapshots that hold bodies of it. One outside the copy stays for the bodies that stay outside, as a body named
      // there does; it goes where it has none, or the copy would change what it makes later (kept tools are only read).
      // `outsideLists`: per such copied step, the steps it lists that are not the copy's.
      const outsideLists = new Map<string, readonly string[]>();
      const copiedLists = (s: FoldedStep, p: Record<string, unknown>, d: Decided | undefined): { source: Record<string, unknown>; recorded: Decided | undefined } => {
        const ids = featureIds(s.command, p);
        const built = this.state.steps.find((r) => r.stepId === s.stepId);
        if (!ids || built?.status !== "ok") return { source: p, recorded: d };
        const reads = s.command === "solid.combine" && p["keep_tools"] === true;
        const outside: string[] = [];
        const now = new Map<string, readonly string[]>();
        const replaced = (step: string, by: readonly string[]) => (now.set(step, by), by);
        const list = ids.flatMap((step) => {
          const makers = (built.taken?.find((t) => t.feature === step)?.bodies ?? []).map((b) => b.maker);
          if (landingIds.has(step)) {
            // In the order of its bodies: a join keeps the first it meets.
            const own = fresh.get(step)!;
            const each = makers.map((m) => (snapNow.has(m) && snapsAt.get(step)?.get(m) !== snapNow.get(m) ? snapNow.get(m)!.step : own));
            return replaced(step, each.includes(own) || (snapNow.has(step) && each.length) ? each : [...each, own]);
          }
          const frozen = makers.filter((m) => snapNow.has(m));
          outside.push(...(frozen.length ? makers.filter((m) => !snapNow.has(m)) : makers.length || reads ? [step] : []));
          return replaced(step, frozen.length ? makers.map((m) => snapNow.get(m)?.step ?? m) : makers.length || reads ? [step] : []);
        });
        outsideLists.set(s.stepId, outside);
        const { features, bodies } = FEATURE_SELECTIONS[s.command]!;
        const { [features]: _was, ...rest } = p;
        void _was;
        // Where a listed step's bodies stood goes to the steps listed for it; a body the copy folds has no place there.
        const frames = Array.isArray(d?.["feature_frames"]) ? (d["feature_frames"] as FeatureFrame[]).filter((f) => f.body === undefined || !fold.dropped.has(f.body) || snapNow.has(f.body)).flatMap((f) => (f.feature === undefined ? [f] : [...new Set(now.get(f.feature) ?? [])].map((feature) => ({ ...f, feature })))) : null;
        // Snapshots beside a copied step give its bodies in another order: a join and a stitch keep the first.
        const makersNow = (built.taken ?? []).flatMap((t) => t.bodies.map((b) => b.maker));
        const order = makersNow.length > 1 && makersNow.some((m) => snapNow.has(m)) && s.command !== "solid.move" && s.command !== "solid.remove" ? makersNow : null;
        if (list.length) return { source: { ...rest, [features]: [...new Set(list)] }, recorded: frames || order ? { ...d, ...(frames ? { feature_frames: frames } : {}), ...(order ? { feature_order: order } : {}) } : d };
        // With no list left, a named body that is missing would no longer be passed over: it goes too.
        const at = this.folded.steps.findIndex((x) => x.stepId === s.stepId);
        const makers = d?.[bodies];
        if (!Array.isArray(makers)) return { source: rest, recorded: d };
        const stands = makers.map((m) => typeof m !== "string" || !!this.state.history.get(m)?.filter((e) => e.order < at).at(-1)?.body);
        const only = (v: unknown) => (Array.isArray(v) && v.length === makers.length ? v.filter((_, i) => stands[i]) : v);
        return { source: { ...rest, [bodies]: only(rest[bodies]) }, recorded: { ...d, [bodies]: only(makers), ...(d!["frames"] !== undefined ? { frames: only(d!["frames"]) } : {}) } };
      };
      const landed = this.inUnit(meta, (next) => {
        const copyOf = (maker: string): string | undefined => [...this.state.bodies].find(([, b]) => b.maker === maker)?.[0];
        const removedOut = new Set<string>();
        const frozenNames = new Map<string, string>();
        for (const item of plan) {
          if ("change" in item) {
            const c = item.change;
            const holder = holderOf(c.maker);
            const held = holder !== undefined ? copyOf(holder) : undefined;
            const into = remap(c.component) as string;
            if (held !== undefined) {
              // Upstream's `<body> External Update` before a new snapshot, `<body> External Remove` (feature names there;
              // the step's intent here).
              const r = this.appendOp("solid.remove", { bodies: [held] }, next(`${c.name} ${c.kind === "freeze" ? "External Update" : "External Remove"}`), this.mintStep(), { bodies: [holder!] }, into);
              if (!r.ok) return r;
              const failed = copiedFeatureFailed(this.state.steps.find((x) => x.stepId === r.value.feature), `the copy's removal of ${held}`);
              if (failed) return fail(evaluationFailed(r.value.feature, "solid.remove", failed));
            }
            if (c.kind === "remove") {
              removedOut.add(c.maker);
              continue;
            }
            // Upstream's `<body> Base` import of `<body> independent base` (a feature name and file there; the step's
            // intent and the STEP file's product here).
            const f = snapshots.get(c)!;
            const r = this.appendOp("file.import_body", { path: f.path, solid: 1, name: held ?? renamed.get(c.name)! }, next(`${c.name} Base`), f.step, undefined, into);
            if (!r.ok) return r;
            const made = this.state.steps.find((x) => x.stepId === f.step);
            const failed = copiedFeatureFailed(made, `the frozen copy of ${c.name}`);
            if (failed) return fail(evaluationFailed(f.step, "file.import_body", failed));
            snapNow.set(c.maker, { index: c.index, step: f.step });
            removedOut.delete(c.maker);
            if (!frozenNames.has(c.maker)) frozenNames.set(c.maker, c.name);
            continue;
          }
          const s = item.copy;
          const own = given.get(s.stepId);
          let { source, recorded } = copiedLists(s, own?.params ?? s.params, own ? own.decided : s.decided);
          if (snapNow.size || fold.dropped.size) {
            const rp = rebindRefs(source, rebinding);
            const rd = recorded ? rebindRefs(recorded, rebinding) : { value: undefined };
            const bad = "error" in rp ? rp.error : "error" in rd ? rd.error : null;
            if (bad !== null) return fail(occurrenceRefused(id, "/component", `${sourceLabel(s.stepId)} cannot be copied onto the frozen copy: ${bad}`, params["component"]));
            source = (rp as { value: unknown }).value as Record<string, unknown>;
            recorded = (rd as { value: unknown }).value as Decided | undefined;
            const gone = foldedIn(source) ?? foldedIn(recorded);
            if (gone !== undefined) return fail(occurrenceRefused(id, "/component", `${sourceLabel(s.stepId)} cannot be copied: it uses ${sourceLabel(gone)}, which the copy folds into a snapshot, and the snapshot holds nothing it names`, params["component"]));
          }
          let rooted: unknown;
          try {
            rooted = reroot(source, sourceLabel(s.stepId));
          } catch (e) {
            return fail(occurrenceRefused(id, "/component", e instanceof Error ? e.message : String(e), params["component"]));
          }
          recorded = this.pasteProfileFrame(s, recorded, bring, copied);
          let p = remap(structuredClone(rooted)) as Record<string, unknown>;
          if (s.stepId === root) {
            const { transform: _t, grounded: _g, mirror: _m, ...rest } = p;
            void _t, void _g, void _m;
            p = { ...rest, name: copyName, ...(parent !== ROOT_COMPONENT ? { parent } : { parent: undefined }), ...(isIdentityMat(transform) ? {} : { transform }) };
            if (p["parent"] === undefined) delete p["parent"];
          }
          // A body-making step names its body, and booleans/holes/thicken name their operands: keep the copy's body names in sync.
          if (typeof p["name"] === "string" && s.command !== "component.create" && s.command !== "component.rename" && s.command !== "sketch.create" && !isConstructCommand(s.command) && renamed.has(p["name"])) {
            p = { ...p, name: renamed.get(p["name"]) };
          }
          if (Array.isArray(p["body_names"])) p = { ...p, body_names: p["body_names"].map((n: unknown) => (typeof n === "string" ? (renamed.get(n) ?? n) : n)) };
          let decided = recorded ? (remap(structuredClone(recorded)) as Decided) : undefined;
          // An operand is called what the body its step recorded is called now: its recorded name may be the one another
          // body of the copy got.
          const nameNow = (maker: unknown, x: unknown) => (typeof x === "string" ? ((typeof maker === "string" ? copyOf(maker) : undefined) ?? renamed.get(x) ?? x) : x);
          if (typeof p["target"] === "string") p = { ...p, target: nameNow(decided?.["target"], p["target"]) };
          for (const k of ["tools", "targets", "bodies"] as const) {
            const named = p[k], makers = decided?.[k];
            if (!Array.isArray(named)) continue;
            if (!Array.isArray(makers) || makers.length !== named.length) {
              p = { ...p, [k]: named.map((x) => nameNow(undefined, x)) };
              continue;
            }
            // One body named twice, by its old and its new name, is named once.
            const once = makers.map((m, i) => makers.indexOf(m) === i);
            p = { ...p, [k]: named.map((x, i) => nameNow(makers[i], x)).filter((_, i) => once[i]) };
            decided = { ...decided, [k]: makers.filter((_, i) => once[i]) };
          }
          if (s.command === "solid.split_body") {
            const tool = p["tool"] as { body?: unknown } | undefined, makers = decided?.["tool_bodies"];
            p = { ...p, body: nameNow(decided?.["body"], p["body"]), ...(typeof tool?.body === "string" ? { tool: { body: nameNow(decided?.["tool"], tool.body) } } : {}), ...(Array.isArray(p["tool_bodies"]) ? { tool_bodies: p["tool_bodies"].map((x, i) => nameNow(Array.isArray(makers) ? makers[i] : undefined, x)) } : {}) };
          }
          const into = bring.get(s.stepId);
          const comp = into ? (remap(into.target) as string) : s.stepId === root ? parent : (remap(this.stepComponentOf(s.stepId)) as string);
          const owned = s.owner !== undefined && s.local !== undefined ? { owner: fresh.get(s.owner)!, local: s.local } : null;
          const outer = this.owning;
          const outerFrames = this.keepFrames;
          this.owning = owned;
          this.keepFrames = true;
          let r: Result<OpResult>;
          try {
            r = this.appendOp(s.command, p, next(`${meta.intent} (${s.command})`), fresh.get(s.stepId)!, decided, comp);
          } finally {
            this.owning = outer;
            this.keepFrames = outerFrames;
          }
          if (!r.ok) return r;
          const made = this.state.steps.find((x) => x.stepId === fresh.get(s.stepId));
          const failed = made && copiedFeatureFailed(made, `the copy of ${sourceLabel(s.stepId)}`);
          if (failed) return fail(evaluationFailed(made.stepId, made.command, failed));
          snapsAt.set(s.stepId, new Map(snapNow));
        }
        const copy = fresh.get(root)!;
        // A body made by a copied step that is outside the tree now for any other reason (cc 1507-1522): one removal at the
        // end of the copy, in the copy itself.
        const assignedOut = sources.filter((b) => copied.has(makerStep(b.maker)) && !inside.has(b.component) && !removedOut.has(b.maker)).map((b) => holderOf(b.maker)).filter((m): m is string => m !== undefined && copyOf(m) !== undefined);
        const outNames = assignedOut.map((m) => copyOf(m)!);
        if (outNames.length) {
          const r = this.appendOp("solid.remove", { bodies: outNames }, next("Assigned-out bodies"), this.mintStep(), { bodies: assignedOut }, copy);
          if (!r.ok) return r;
          const failed = copiedFeatureFailed(this.state.steps.find((x) => x.stepId === r.value.feature), `the copy's removal of ${outNames.join(", ")}`);
          if (failed) return fail(evaluationFailed(r.value.feature, "solid.remove", failed));
        }
        const weighing = this.copyMaterials(before.state, inside, holderOf, fresh, next);
        if (!weighing.ok) return weighing;
        const last = this.appendOp("component.rename", { component: copy, name: copyName }, next(), this.mintStep(), undefined, copy);
        if (!last.ok) return last;
        // Step PN6: the copy checked against the original as a whole (copycheck.ts): the original as it was, every step of
        // the copy built, and each body of the tree reproduced in the copy of its component. Refused whole otherwise.
        const copies = new Set([...inside].map((c) => fresh.get(c)).filter((c): c is string => c !== undefined));
        const refusal = copyRefusal({ before, after: { steps: this.folded.steps, state: this.state }, tree: inside, copies, identity: holderOf }, this.replayer);
        if (refusal) return fail(occurrenceRefused(id, "/component", refusal, params["component"]));
        const o = this.state.occurrences.get(copy)!;
        // What the copy still uses outside (upstream's notices, cc 1670-1830), after the notices of the entry itself, then
        // what it folded into a snapshot (cce 738-755, the notices upstream adds last).
        const names = featureNamesOf(this.folded, this.state.deletedSteps);
        const listing = landing.map((s) => (outsideLists.has(s.stepId) ? { ...s, params: { ...s.params, [FEATURE_SELECTIONS[s.command]!.features]: outsideLists.get(s.stepId) } } : s));
        const retained: Notice[] = retainedOf(listing, fresh, root, this.folded, this.state, (sid) => this.stepLabel(names, sid), new Set([...frozenMakers, ...rebinding.rebound])).map((r) => ({ code: "retains_external", what: r.what, entities: [r.step, r.target] }));
        const folds: Notice[] = fold.notices.map(({ cut, kind }) => ({ code: "folded", what: `${cut.name} copied as it was after ${sourceLabel(cut.by)}: ${kind === "features" ? "its earlier features were folded into the copy" : "its earlier history was folded into a snapshot"}`, entities: [snapshots.get(cut)!.step, cut.by] }));
        return ok({ ...this.placementReply(last.value, copy), operationId: meta.operationId, feature: copy, placements: [{ component: copy, occurrence: copy, name: occurrenceName(this.componentNameOf(copy), o.number) }], frozen_bodies: [...frozenNames.values()], notices: [...(last.value.notices ?? []), ...retained, ...folds] });
      });
      letGo(landed.ok);
      return landed;
    };
    const first = attempt(true);
    if (first.ok || brought === 0) return first;
    return attempt(false);
  }

  /**
   * An outside step as component.paste_new brings it into the copy (upstream prepare_brought_feature and
   * prepare_brought_kind, cce 780-905): a removal's `bodies` and a hole's, extrude's, pipe's or sweep's `targets` narrowed
   * to the tree's bodies it changed (the names and the recorded makers); with a frame change, a hole's `position` and
   * `direction` and an extrude's To point moved by it, and a helper sketch's named or explicit plane made explicit and
   * moved (its `flip` resolved on the plane it had), a face's or construction plane's recorded placement moved with it (upstream
   * reframe_plane_placements).
   */
  private broughtStep(s: FoldedStep, b: Brought): FoldedStep {
    let p: Record<string, unknown> = structuredClone(s.params);
    let d: Record<string, unknown> | undefined = s.decided ? (structuredClone(s.decided) as Record<string, unknown>) : undefined;
    const key = s.command === "solid.remove" ? "bodies" : s.command === "solid.hole" || s.command === "solid.extrude" || s.command === "solid.pipe" || s.command === "solid.sweep" || s.command === "solid.coil" || PRIMITIVES.has(s.command) ? "targets" : null;
    if (key && b.makers.length) {
      const recorded = Array.isArray(d?.[key]) ? (d[key] as unknown[]) : null;
      const listed = Array.isArray(p[key]) ? (p[key] as unknown[]) : null;
      const keep = recorded?.map((m) => typeof m === "string" && b.makers.includes(m));
      const makers = recorded && keep ? (recorded.filter((_, j) => keep[j]) as string[]) : [...b.makers];
      const nameOf = (m: string) => [...this.state.bodies].find(([, x]) => x.maker === m)?.[0] ?? b.names[b.makers.indexOf(m)] ?? m;
      d = { ...(d ?? {}), [key]: makers };
      p = { ...p, [key]: listed && recorded && keep && listed.length === recorded.length ? listed.filter((_, j) => keep[j]) : makers.map(nameOf) };
    }
    const m = b.delta;
    if (m) {
      const xyz = (v: unknown): Vec3 | null => {
        if (Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === "number")) return v as unknown as Vec3;
        const o = v as Record<string, unknown> | null;
        return o && typeof o === "object" && typeof o["x"] === "number" && typeof o["y"] === "number" && typeof o["z"] === "number" ? [o["x"], o["y"], o["z"]] : null;
      };
      const moved = (v: unknown, how: (m: Mat34, q: Vec3) => Vec3): unknown => {
        const q = xyz(v);
        if (!q) return v;
        const r = tidyMat(how(m, q));
        return Array.isArray(v) ? [...r] : { ...(v as Record<string, unknown>), x: r[0], y: r[1], z: r[2] };
      };
      if (s.command === "solid.hole") {
        if (p["position"] !== undefined) p["position"] = moved(p["position"], applyPoint);
        if (p["direction"] !== undefined) p["direction"] = moved(p["direction"], applyDir);
      }
      if (d?.[EDGE_PLACES] !== undefined) d = { ...d, [EDGE_PLACES]: movedPlaces(d[EDGE_PLACES], m) };
      if (s.command === "solid.coil") {
        const c = movedCoil(p, (v) => applyPoint(m, v), (v) => applyDir(m, v));
        p = { ...p, ...c, base: [...tidyMat(c.base)], axis: [...tidyMat(c.axis)] };
      }
      if (isPrimitive(s.command)) {
        const { params, turn } = movedPrimitive(s.command, p, turnOf(d), (v) => applyPoint(m, v), (v) => applyDir(m, v));
        for (const [k, v] of Object.entries(params)) p[k] = [...tidyMat(v as Vec3)];
        const { turn: _was, ...rest } = d ?? {};
        void _was;
        d = turn ? { ...rest, turn } : rest;
      }
      if (s.command === "solid.extrude" && p["to"] !== undefined) {
        const to = p["to"];
        if (Array.isArray(to)) p["to"] = moved(to, applyPoint);
        else if (to !== null && typeof to === "object" && "point" in to) p["to"] = { ...to, point: moved((to as Record<string, unknown>)["point"], applyPoint) };
      }
      if (s.command === "sketch.create") {
        if (parseFacePlane(p["plane"]) || planeRefOf(p["plane"])) {
          const was = recordedFrame(d?.["placement"]);
          if (was) d = { ...d, placement: tidyMat(mulMat(m, was)) };
        } else {
          const f = resolveFrame(p["plane"]);
          if (f) {
            if (p["flip"] === true) p["flip"] = flipAxis(true, f);
            p["plane"] = { origin: [...tidyMat(applyPoint(m, f.origin))], x_dir: [...tidyMat(applyDir(m, f.xDir))], y_dir: [...tidyMat(applyDir(m, f.yDir))] };
          }
        }
      }
    }
    return { ...s, params: p, ...(d ? { decided: d as Decided } : {}) };
  }

  /**
   * A copied or brought step's recorded profile frame in the copy (upstream cc 1325-1331, rebase_owned_profile_frame and
   * prepare_brought_feature, cce 875-934): taken again against where the step and its sketch land when either was
   * brought, and cleared for a copied step whose sketch is copied into its own component.
   */
  private pasteProfileFrame(s: FoldedStep, recorded: Decided | undefined, bring: ReadonlyMap<string, Brought>, copied: ReadonlySet<string>): Decided | undefined {
    const key = profileSketchKey(s.command);
    const m = recordedFrame(recorded?.["profile_frame"]);
    const sk = key ? s.params[key] : undefined;
    if (!m || typeof sk !== "string") return recorded;
    const was = { consumer: this.stepComponentOf(s.stepId), owner: this.stepComponentOf(sk) };
    const own = bring.get(s.stepId);
    const sb = bring.get(sk);
    let next: Mat34 | null;
    if (own || sb) next = rebasedProfileFrame(this.state.occurrences, m, was, { consumer: own ? own.target : was.consumer, owner: sb ? sb.target : was.owner }, own?.delta ?? IDENTITY_MAT, sb?.delta ?? IDENTITY_MAT);
    else if (copied.has(sk) && was.owner === was.consumer) next = null;
    else return recorded;
    const { profile_frame: _was, ...rest } = recorded!;
    void _was;
    const out = next ? { ...rest, profile_frame: [...next] } : rest;
    return Object.keys(out).length ? (out as Decided) : undefined;
  }

  /**
   * component.mirror (upstream component_mirror.rs): each source placed again as its mirror image across a world plane.
   * `as: instance` (default) places the same component again, reflected in its own mid-plane square to `symmetry` (auto:
   * the first of X, Y, Z the part is symmetric about, as the kernel finds it), which is rigid only for a part symmetric
   * there. `as: opposite_hand` makes a new component `<name> (mirror)` whose bodies are the source's mirrored in its own
   * plane (component.mirror.body, one step each, following the source body), placed rigidly. Both placements follow the
   * source's place and the plane (MirrorSpec). One unit.
   */
  private mirrorComponents(params: Record<string, unknown>, meta: Meta): Result<OpResult> {
    const id = "component.mirror";
    const bad = paramsError(id, params);
    if (bad) return fail(bad);
    if (this.state.openSketch) return fail(disabled(id, `sketch ${this.state.openSketch} is being edited`, "sketch.finish"));
    if (this.draft) return fail(disabled(id, "a preview shows one step, and component.mirror lands a placement per source", "component.mirror itself"));
    if (params["follow"] === false) return fail(occurrenceRefused(id, "/follow", "`follow: false` (a mirror that no longer follows its source) is not ported yet: every mirror follows"));
    const as = typeof params["as"] === "string" && params["as"].trim().toLowerCase() !== "instance" ? "opposite_hand" : "instance";
    const plane = params["plane"];
    const named: Record<string, { origin: Vec3; normal: Vec3 }> = { XY: { origin: [0, 0, 0], normal: [0, 0, 1] }, XZ: { origin: [0, 0, 0], normal: [0, 1, 0] }, YZ: { origin: [0, 0, 0], normal: [1, 0, 0] } };
    const pl = typeof plane === "string" ? named[plane.toUpperCase()]! : (plane as { origin: Vec3; normal: Vec3 });
    const len = Math.hypot(...pl.normal);
    const worldPlane = { origin: [...pl.origin] as Vec3, normal: [pl.normal[0] / len, pl.normal[1] / len, pl.normal[2] / len] as Vec3 };
    const symRaw = typeof params["symmetry"] === "string" ? params["symmetry"].trim().toUpperCase() : "AUTO";
    const sources: { occ: Readonly<OccurrenceState>; instance: Instance }[] = [];
    for (const [i, n] of (params["components"] as string[]).entries()) {
      const byOcc = resolveOccurrence(this.state.occurrences, (c) => this.componentNameOf(c), n);
      const picked = "id" in byOcc ? this.pickPlacement(id, { occurrence: byOcc.id }, false, true) : this.pickPlacement(id, { component: n }, false, true);
      if (!picked.ok) return fail({ ...picked.error, context: { ...picked.error.context, pointer: `/components/${i}` } });
      if (!sources.some((s) => s.occ.id === picked.value.occ.id)) sources.push(picked.value);
    }
    if (this.state.occurrences.size + sources.length > MAX_OCCURRENCES) return fail(occurrenceRefused(id, "/components", `at most ${MAX_OCCURRENCES} occurrences per design`));
    // `instance`: the part's own mid-plane it is symmetric about, decided now and recorded.
    const axes: (0 | 1 | 2)[] = [];
    for (const [i, src] of sources.entries()) {
      if (as === "opposite_hand") {
        const hasNested = [...this.state.occurrences.values()].some((o) => o.parent === src.occ.component);
        if (hasNested) {
          return fail(occurrenceRefused(id, `/components/${i}`, `${this.componentNameOf(src.occ.component)} holds nested placements: mirror each part on its own`, src.occ.id));
        }
        axes.push(nearestOwnAxis(src.instance.world, worldPlane.normal));
        continue;
      }
      const tried: (0 | 1 | 2)[] = symRaw === "AUTO" ? [0, 1, 2] : [(["X", "Y", "Z"] as const).indexOf(symRaw as "X")] as (0 | 1 | 2)[];
      const found = tried.find((k) => this.symmetricAbout(src.occ.component, k));
      if (found === undefined) return fail(occurrenceRefused(id, `/components/${i}`, symRaw === "AUTO" ? `${this.componentNameOf(src.occ.component)} is not symmetric about any of its own mid-planes, so the same part can't be its mirror image: use as: opposite_hand` : `${this.componentNameOf(src.occ.component)} is not symmetric about its own ${symRaw} mid-plane: use as: opposite_hand, or another symmetry`, sources[i]!.occ.id));
      axes.push(found);
    }
    return this.inUnit(meta, (next) => {
      const placements: { component: string; occurrence: string; name: string; as: "instance" | "opposite_hand" }[] = [];
      let last: Result<OpResult> = fail(internal("nothing mirrored"));
      for (const [i, { occ }] of sources.entries()) {
        const axis = axes[i]!;
        const mirror = { of: occ.id, plane: worldPlane, axis, ...(as === "instance" ? { mid: true } : {}) };
        if (as === "instance") {
          const stepId = this.mintStep();
          last = this.appendOp("occurrence.copy", { component: occ.component, ...(occ.parent !== ROOT_COMPONENT ? { parent: occ.parent } : {}), mirror }, next(), stepId, undefined, occ.parent);
          if (!last.ok) return last;
          const o = this.state.occurrences.get(stepId);
          placements.push({ component: occ.component, occurrence: stepId, name: o ? occurrenceName(this.componentNameOf(occ.component), o.number) : stepId, as });
          continue;
        }
        const srcName = this.componentNameOf(occ.component);
        const made = this.createComponent({ name: `${srcName} (mirror)`.slice(0, MAX_COMPONENT_NAME_CHARS), parent: occ.parent, activate: false, mirror }, next(`${meta.intent} (${srcName})`));
        if (!made.ok) return made;
        const comp = made.value.component!;
        last = made;
        for (const [name, b] of this.state.bodies) {
          if (b.component !== occ.component) continue;
          // As the step reads it: without spaces around it.
          let mirrored = suffixedName(name, " (mirror)").trim();
          const taken = this.namesHeld();
          for (let k = 2; taken.has(mirrored); k++) mirrored = suffixedName(name, ` (mirror ${k})`).trim();
          last = this.appendOp("component.mirror.body", { source: b.maker, axis, name: mirrored }, next(`${meta.intent} (${name})`), this.mintStep(), this.copyLeftOut(b.maker), comp);
          if (!last.ok) return last;
          const failed = last.value.evaluation.status === "failed" ? last.value.evaluation.error : undefined;
          if (failed) return fail(evaluationFailed(last.value.feature, "component.mirror.body", failed.what));
        }
        placements.push({ component: comp, occurrence: comp, name: occurrenceName(this.componentNameOf(comp), this.state.occurrences.get(comp)?.number ?? 1), as });
      }
      if (!last.ok) return last;
      return ok({ ...last.value, operationId: meta.operationId, feature: placements[0]?.occurrence ?? last.value.feature, placements });
    });
  }

  /** Whether a component's bodies are their own mirror image in its own mid-plane square to `axis`, as the kernel finds
   *  it (upstream symmetric_about): each closed body overlaps its mirror image by its whole volume. A component without a
   *  closed body is not. */
  private symmetricAbout(component: string, axis: 0 | 1 | 2): boolean {
    const bodies = [...this.state.bodies.values()].filter((b) => b.component === component);
    if (!bodies.length) return false;
    let lo = Infinity, hi = -Infinity;
    for (const b of bodies) {
      const box = this.replayer.measure(b.body).bbox;
      lo = Math.min(lo, box.min[axis]);
      hi = Math.max(hi, box.max[axis]);
    }
    return this.replayer.symmetricIn(bodies.map((b) => b.body), ownReflection(axis, (lo + hi) / 2));
  }

  private mirrorBodyStep(params: Record<string, unknown>, meta: Meta): Result<OpResult> {
    const id = "component.mirror.body";
    const bad = paramsError(id, params);
    if (bad) return fail(bad);
    if (this.state.openSketch) return fail(disabled(id, `sketch ${this.state.openSketch} is being edited`, "sketch.finish"));
    if (![...this.state.bodies.values()].some((b) => b.maker === params["source"])) return fail(occurrenceRefused(id, "/source", `no body made by step ${String(params["source"])}`, params["source"]));
    if (this.namesHeld().has(String(params["name"]).trim())) return fail(occurrenceRefused(id, "/name", `a body named ${String(params["name"])} exists already`, params["name"]));
    return this.appendOp(id, { ...params, name: String(params["name"]).trim() }, meta, this.mintStep(), this.copyLeftOut(params["source"]));
  }

  private renameComponent(params: Record<string, unknown>, meta: Meta): Result<OpResult> {
    const id = "component.rename";
    const bad = paramsError(id, params);
    if (bad) return fail(bad);
    const resolved = resolveComponent(this.state, params["component"], "component");
    if ("error" in resolved) return fail(componentRefused(id, "/component", resolved.error, params["component"]));
    const checked = parseComponentName(params["name"]);
    if ("error" in checked) return fail(componentRefused(id, "/name", checked.error, params["name"]));
    return this.appendOp(id, { component: resolved.id, name: checked.name }, meta, this.mintStep(), undefined, resolved.id);
  }

  private deleteComponent(params: Record<string, unknown>, meta: Meta): Result<OpResult> {
    const id = "component.delete";
    const bad = paramsError(id, params);
    if (bad) return fail(bad);
    if (this.state.openSketch) return fail(disabled(id, `sketch ${this.state.openSketch} is being edited`, "sketch.finish"));
    const resolved = resolveComponent(this.state, params["component"], "component");
    if ("error" in resolved) return fail(componentRefused(id, "/component", resolved.error, params["component"]));
    if (resolved.id === ROOT_COMPONENT) return fail(componentRefused(id, "/component", "the design itself can't be deleted", params["component"]));
    const target = this.state.components.get(resolved.id)!;
    const gone = componentsWithin(this.state.components, resolved.id);
    // A component made inside it that is also placed outside it stays (upstream components_kept_by_outside_placements).
    for (const k of keptByOutsidePlacements(this.state.components, this.state.occurrences, resolved.id, gone)) gone.delete(k);
    // A step another step generated (an import's body, the component it made) goes only with its owner and all the owner
    // generated (ownersWithin in replay.ts), so the delete is refused where the owner also made steps outside the tree.
    const live = (s: { stepId: string }) => !this.folded.retracted.has(s.stepId) && !this.state.deletedSteps.has(s.stepId);
    const inTree = (stepId: string) => gone.has(stepId) || gone.has(this.stepComponentOf(stepId));
    for (const s of this.folded.steps) {
      if (!live(s) || !s.owner || !inTree(s.stepId) || inTree(s.owner)) continue;
      const owner = s.owner;
      if (this.folded.steps.some((g) => g.owner === owner && live(g) && !inTree(g.stepId))) {
        const ownLock = this.ownedLock(id, s.stepId);
        if (ownLock) return fail(ownLock);
      }
    }
    // Steps of the tree that other components still use stay in the history (decision 63 of the extensions plan): replay
    // keeps them and warns (usedFromOutside in replay.ts), where upstream's component_removal.rs refuses a tree that
    // supplies a body transfer recorded outside it.
    return this.appendOp(id, { component: resolved.id }, meta, this.mintStep(), undefined, target.parent);
  }

  private moveBodiesComponent(params: Record<string, unknown>, meta: Meta): Result<OpResult> {
    const id = "component.move_bodies";
    const bad = paramsError(id, params);
    if (bad) return fail(bad);
    if (this.state.openSketch) return fail(disabled(id, `sketch ${this.state.openSketch} is being edited`, "sketch.finish"));
    const resolved = resolveComponent(this.state, params["component"], "component");
    if ("error" in resolved) return fail(componentRefused(id, "/component", resolved.error, params["component"]));
    const filled = this.virtualRefusal(id, resolved.id, "/component", params["component"]);
    if (filled) return fail(filled);
    const names = params["bodies"] as string[];
    const makers: string[] = [];
    for (const [i, name] of names.entries()) {
      const b = this.state.bodies.get(name);
      if (!b) return fail(componentRefused(id, `/bodies/${i}`, `no body \`${clip(name)}\``, name));
      const placed = this.placementsDiffer(b.component, resolved.id);
      if (placed) return fail(componentRefused(id, `/bodies/${i}`, placed, name));
      makers.push(b.maker);
    }
    return this.appendOp(id, { bodies: [...names], component: resolved.id }, meta, this.mintStep(), { bodies: makers }, resolved.id);
  }

  private fromBodiesComponent(params: Record<string, unknown>, meta: Meta): Result<OpResult> {
    const id = "component.from_bodies";
    const bad = paramsError(id, params);
    if (bad) return fail(bad);
    if (this.state.openSketch) return fail(disabled(id, `sketch ${this.state.openSketch} is being edited`, "sketch.finish"));
    if (this.draft) return fail(disabled(id, "a preview shows one step, and component.from_bodies creates a component per body", "component.from_bodies itself"));
    const names = params["bodies"] as string[];
    const parents: string[] = [];
    for (const [i, name] of names.entries()) {
      const b = this.state.bodies.get(name);
      if (!b) return fail(componentRefused(id, `/bodies/${i}`, `no body \`${clip(name)}\``, name));
      if (componentDepth(this.state.components, b.component) >= MAX_COMPONENT_DEPTH) {
        return fail(componentRefused(id, `/bodies/${i}`, `component nesting exceeds ${MAX_COMPONENT_DEPTH} levels`, name));
      }
      parents.push(b.component);
    }
    if (this.state.components.size + names.length > MAX_COMPONENTS) {
      return fail(componentRefused(id, "/bodies", `at most ${MAX_COMPONENTS} components per design`));
    }
    return this.inUnit(meta, (next) => {
      const created: { component: string; name: string; body: string }[] = [];
      let last: Result<OpResult> = fail(internal("nothing created"));
      for (let i = 0; i < names.length; i++) {
        const bodyName = names[i]!;
        const parent = parents[i]!;
        const compName = parseComponentName(bodyName);
        const name = "name" in compName ? compName.name : freshComponentName(this.state.components);
        const made = this.createComponent({ name, parent, activate: false }, next(`${meta.intent} (${name})`));
        if (!made.ok) return made;
        const compId = made.value.component!;
        const moved = this.moveBodiesComponent({ bodies: [bodyName], component: compId }, next(`${meta.intent} (${bodyName})`));
        if (!moved.ok) return moved;
        created.push({ component: compId, name, body: bodyName });
        last = moved;
      }
      if (!last.ok) return last;
      return ok({ ...last.value, operationId: meta.operationId, components: created });
    });
  }

  private moveFeaturesComponent(params: Record<string, unknown>, meta: Meta): Result<OpResult> {
    const id = "component.move_features";
    const bad = paramsError(id, params);
    if (bad) return fail(bad);
    if (this.state.openSketch) return fail(disabled(id, `sketch ${this.state.openSketch} is being edited`, "sketch.finish"));
    let dest = this._activeComponent;
    if (params["component"] !== undefined) {
      const resolved = resolveComponent(this.state, params["component"], "component");
      if ("error" in resolved) return fail(componentRefused(id, "/component", resolved.error, params["component"]));
      dest = resolved.id;
    }
    const filled = this.virtualRefusal(id, dest, "/component", params["component"] ?? dest);
    if (filled) return fail(filled);
    const rawList = params["features"] as string[];
    const retractedByRes = new Set(this.state.steps.filter((r) => r.status === "retracted").map((r) => r.stepId));
    const liveSteps = this.folded.steps.filter((s) => !this.folded.retracted.has(s.stepId) && !retractedByRes.has(s.stepId) && !this.state.deletedSteps.has(s.stepId));
    const namesById = featureNamesOf(this.folded, this.state.deletedSteps, retractedByRes);
    const find = this.featureFinder(liveSteps, namesById);
    const resolvedSteps: FoldedStep[] = [];
    const seen = new Set<string>();
    for (const [i, raw] of rawList.entries()) {
      const matches = find(raw);
      if (matches.length > 1) return fail(componentRefused(id, `/features/${i}`, `ambiguous feature \`${clip(raw)}\`; use its step id`, raw));
      const step = matches[0];
      if (!step) return fail(componentRefused(id, `/features/${i}`, `no feature \`${clip(raw)}\``, raw));
      if (step.command === "component.move_bodies") return fail(componentRefused(id, `/features/${i}`, "a recorded body transfer can't be moved", raw));
      if (!FEATURE_COMMANDS.has(step.command)) return fail(componentRefused(id, `/features/${i}`, `\`${clip(raw)}\` (${step.command}) is not a movable feature`, raw));
      const locked = this.ownedLock(id, step.stepId);
      if (locked) return fail(locked);
      if (!seen.has(step.stepId)) {
        seen.add(step.stepId);
        resolvedSteps.push(step);
      }
    }
    const toMove = resolvedSteps.filter((s) => this.stepComponentOf(s.stepId) !== dest);
    for (const s of toMove) {
      const placed = this.placementsDiffer(this.stepComponentOf(s.stepId), dest);
      if (placed) return fail(componentRefused(id, "/features", placed, s.stepId));
    }
    if (!toMove.length) {
      const destName = dest === ROOT_COMPONENT ? this.state.rootName : (this.state.components.get(dest)?.name ?? dest);
      return fail(componentRefused(id, "/features", `all requested features are already in \`${destName}\``));
    }
    const moving = new Set(toMove.map((s) => s.stepId));
    // Check sketch and construction plane name collisions in destination component (ASCII case-insensitive).
    const foldAscii = (s: string) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());
    const movingNames = new Map<string, string>();
    for (const s of toMove) {
      const datum = datumKind(s.command);
      if ((s.command !== "sketch.create" && !datum) || typeof s.params["name"] !== "string") continue;
      const what = datum ? `construction ${datum}` : "sketch";
      const foldedName = `${what} ${foldAscii(s.params["name"])}`;
      const prior = movingNames.get(foldedName);
      if (prior) {
        return fail(componentRefused(id, "/features", `two moving ${datum === "axis" ? "construction axes" : datum ? `${what}s` : "sketches"} share the name \`${s.params["name"]}\` (${prior} and ${s.stepId})`, s.params["name"]));
      }
      const clash = datum ? this.datumNamedLike(datum, s.params["name"], s.stepId, dest) : this.sketchNamedLike(s.params["name"], s.stepId, dest);
      if (clash && !moving.has(clash.stepId)) {
        return fail(componentRefused(id, "/features", `destination already has a ${what} named \`${clash.name}\` (${clash.stepId})`, s.params["name"]));
      }
      movingNames.set(foldedName, s.stepId);
    }
    for (const [bName, b] of this.state.bodies) {
      if (moving.has(b.maker) && b.transferred) {
        return fail(componentRefused(id, "/features", `body \`${bName}\` was transferred via component.move_bodies; its maker feature can't be moved`, bName));
      }
    }
    const cross = this.crossComponentMoveError(moving, dest, liveSteps, namesById);
    if (cross) return fail(cross);
    return this.appendOp(id, { features: toMove.map((s) => s.stepId), component: dest }, meta, this.mintStep(), undefined, dest);
  }

  /** The steps of `live` a feature is named by: the one with that id, else each one of that name (featureNamesOf). */
  private featureFinder(live: readonly FoldedStep[], names: ReadonlyMap<string, string>): (raw: string) => readonly FoldedStep[] {
    const byId = new Map(live.map((s) => [s.stepId, [s]])), byName = new Map<string, FoldedStep[]>();
    for (const s of live) if (FEATURE_COMMANDS.has(s.command)) byName.set(names.get(s.stepId) ?? s.stepId, [...(byName.get(names.get(s.stepId) ?? s.stepId) ?? []), s]);
    return (raw) => byId.get(raw) ?? byName.get(raw) ?? [];
  }

  /** The features a pattern copies, by step id or name, as it records them: each step id once. `stepId`: the pattern amended,
   *  which copies features before it; those it has already stay, also when they are gone (its replay says so). */
  private patternFeaturesNamed(id: string, raw: readonly string[], stepId?: string): Result<string[]> {
    const off = new Set(this.state.steps.filter((r) => r.status === "retracted").map((r) => r.stepId));
    const live = this.folded.steps.filter((s) => !this.folded.retracted.has(s.stepId) && !off.has(s.stepId) && !this.state.deletedSteps.has(s.stepId));
    const names = featureNamesOf(this.folded, this.state.deletedSteps, off), find = this.featureFinder(live, names);
    const amended = this.folded.steps.find((s) => s.stepId === stepId), had = amended ? (patternFeatures(amended.params) ?? []) : [];
    const order = this.folded.steps.map((s) => s.stepId);
    const out: string[] = [];
    for (const [i, x] of raw.entries()) {
      const bad = (expected: string) => fail(badParams(id, `/features/${i}`, expected, x));
      const matches = had.includes(x) ? this.folded.steps.filter((s) => s.stepId === x) : find(x);
      const step = matches[0];
      if (!step) return bad(`a feature of the design, by step id or name: no feature \`${clip(x)}\``);
      if (matches.length > 1) return bad(`a step id: ${matches.length} features are named \`${clip(x)}\` (${matches.map((s) => s.stepId).join(", ")})`);
      const refused = featureRefusal(names.get(step.stepId) ?? step.stepId, step.command, step.params);
      if (refused) return bad(`a feature a pattern can copy: ${refused}`);
      if (stepId !== undefined && (order.indexOf(step.stepId) >= order.indexOf(stepId) || this.dependsOn(step.stepId, stepId))) return bad(`a feature before step ${stepId} that does not build on it`);
      if (!out.includes(step.stepId)) out.push(step.stepId);
    }
    return ok(out);
  }

  /** Effective component of step `stepId` as the design stands (`"root"` when omitted). */
  private stepComponentOf(stepId: string): string {
    return this.state.stepComponent.get(stepId) ?? this.folded.steps.find((s) => s.stepId === makerStep(stepId))?.component ?? ROOT_COMPONENT;
  }

  /** A step as the timeline names it (featureNamesOf's `names`: a sketch by its name, a feature `<Kind><n>`), a component
   *  by its name, any other step by its id and command. */
  private stepLabel(names: ReadonlyMap<string, string>, stepId: string): string {
    const named = names.get(stepId);
    if (named !== undefined) return named;
    if (this.state.components.has(stepId)) return this.componentNameOf(stepId);
    const s = this.folded.steps.find((x) => x.stepId === stepId);
    return s ? `step ${stepId} (${s.command})` : stepId;
  }

  /** Producer step result and matching body part (when multi-body) for an entity reference. */
  /** Checks that moving `moving` features into `dest` changes no body a step works on without naming it. A reference across
   *  components is no reason to refuse (step A2, decision 62 of docs/plans/2026-11-18-extensions-mesh-assemblies.md): step
   *  ids survive the move. A join, cut, emboss, engrave, hole or thicken that names no targets takes the bodies of its own
   *  component, so moving it, or the body it worked on, away from the other would change what it builds; upstream refuses
   *  the same move ("works on bodies that would be split between components", component_move_features.rs). */
  private crossComponentMoveError(moving: ReadonlySet<string>, dest: string, liveSteps: readonly FoldedStep[], namesById: ReadonlyMap<string, string>): ErrorBase | null {
    const proposedStep = (sid: string): string => (moving.has(sid) ? dest : this.stepComponentOf(sid));
    const proposedMaker = (maker: string): string => {
      if (moving.has(makerStep(maker))) return dest;
      for (const b of this.state.bodies.values()) if (b.maker === maker) return b.component;
      return this.stepComponentOf(maker);
    };
    const labelOf = (sid: string) => `${namesById.get(sid) ?? sid} (${sid})`;
    const clash = (owner: string, target: string, what: string): ErrorBase =>
      componentRefused("component.move_features", "/features", `moving would split ${labelOf(owner)} from the ${what} (${target}) it works on without naming it; move them together or name its targets`);
    for (const s of liveSteps) {
      if (!FEATURE_COMMANDS.has(s.command)) continue;
      const implicit = s.command === "solid.emboss" || s.command === "solid.engrave" || s.command === "solid.hole" || (NEW_BY_DEFAULT.has(s.command) && (s.params["operation"] ?? "new") !== "new");
      if (!implicit || namesTargets(s.params) || (Array.isArray(s.decided?.["targets"]) && (s.decided["targets"] as unknown[]).length)) continue;
      // An emboss or engrave on a picked face names its body through the face: replay takes the face's body, whatever its
      // component.
      if ((s.command === "solid.emboss" || s.command === "solid.engrave") && s.params["face"] !== undefined && s.params["face"] !== null) continue;
      const sComp = proposedStep(s.stepId);
      const sMoves = moving.has(s.stepId);
      const sr = this.state.steps.find((x) => x.stepId === s.stepId);
      if (sr?.bodies?.length) {
        for (const part of sr.bodies) {
          if (makerStep(part.maker) !== s.stepId && (sMoves || moving.has(makerStep(part.maker))) && proposedMaker(part.maker) !== sComp) return clash(s.stepId, part.name, "body");
        }
      } else {
        const maker = this.state.makerOf.get(s.stepId);
        if (maker && makerStep(maker) !== s.stepId && (sMoves || moving.has(makerStep(maker))) && proposedMaker(maker) !== sComp) return clash(s.stepId, maker, "body made by");
      }
      // Bodies the step consumed (absorbed or removed), recorded in consumedBy.
      for (const [consumedMaker, byStep] of this.state.consumedBy) {
        if (byStep !== s.stepId || consumedMaker === s.stepId) continue;
        if ((sMoves || moving.has(makerStep(consumedMaker))) && proposedMaker(consumedMaker) !== sComp) return clash(s.stepId, consumedMaker, "consumed body made by");
      }
      // Moving it while another body stays before it in its original component would leave it evaluating against that
      // body on replay.
      if (sMoves) {
        const origComp = this.stepComponentOf(s.stepId);
        for (const prev of liveSteps) {
          if (prev === s) break;
          // A move or a mirror that changes its bodies in place makes no body of its own.
          if (!BODY_MAKERS.has(prev.command) || changesInPlace(prev.command, prev.params) || moving.has(prev.stepId)) continue;
          if (this.stepComponentOf(prev.stepId) === origComp) {
            return componentRefused("component.move_features", "/features", `cannot move implicit-target ${s.command} (${labelOf(s.stepId)}) while another body (${labelOf(prev.stepId)}) stays in its original component; move that body too or set explicit targets`);
          }
        }
      }
    }
    return null;
  }

  private deleteSelection(params: Record<string, unknown>, meta: Meta): Result<OpResult> {
    const id = "selection.delete";
    const bad = paramsError(id, params);
    if (bad) return fail(bad);
    const keys = (params["canvases"] as string[] | null | undefined) ?? [];
    const all = [...this.state.canvases.values()];
    const targets: CanvasState[] = [];
    const skipped: string[] = [];
    for (const [i, k] of keys.entries()) {
      // By step id, then by name, as canvas.delete finds it (upstream find).
      const c = this.state.canvases.get(k) ?? all.find((x) => x.name === k);
      if (!c) return fail(badParams(id, `/canvases/${i}`, `a canvas on the path: its canvas.insert step id or its name (no canvas \`${k}\`)`, k));
      if (targets.includes(c)) continue;
      if (c.locked) {
        const why = lockedReason(c);
        if (!skipped.includes(why)) skipped.push(why);
        continue;
      }
      targets.push(c);
    }
    if (!targets.length) return fail(canvasRefused(id, skipped[0] ?? "nothing to delete"));
    const report = { deleted: [] as string[], deleted_canvases: targets.map((c) => c.id), deleted_joints: [] as string[], would_fail: [] as string[], skipped };
    if (params["dry_run"] === true) {
      const s = this.log;
      return ok({ revision: s.revision, head: s.head, feature: "", created_bodies: [], changed_bodies: [], removed_bodies: [], evaluation: { status: "ok" }, warnings: [], operationId: meta.operationId, ...report });
    }
    const r = this.inUnit(meta, (next) => {
      let last: Result<OpResult> = fail(internal("nothing deleted"));
      for (const c of targets) {
        last = this.changeCanvas("canvas.delete", { canvas: c.id }, next(`${meta.intent} (${c.name})`));
        if (!last.ok) return last;
      }
      return last;
    });
    if (!r.ok) return r;
    const { canvas: _c, ...rest } = r.value;
    void _c;
    return ok({ ...rest, ...report, operationId: meta.operationId });
  }

  /** An image's or a STEP file's bytes into the design's assets (assets.ts), an image checked as a canvas image: the
   *  asset's name for canvas.insert's or file.insert_step's `path`, its format and size. Not a step: an asset no step
   *  names is not saved. One a save of the design would refuse (past what a project file holds, the log counted) is
   *  refused. */
  addAsset(bytes: Uint8Array): Result<Asset> {
    return this.assets.add(bytes, this.assetNames(), serializeLog(this.entries(), new Date(0).toISOString()));
  }

  /** The construction planes as a view draws and picks them. */
  planes(): PlaneView[] {
    return this.planesOf(this.state);
  }

  /** A design's construction axes and points as a view draws and picks them. */
  private linesAndPointsOf(state: ReplayState): { axes: AxisView[]; points: PointView[] } {
    const own = (x: AxisState | PointState) => ({ id: x.stepId, name: x.name, ...(x.component !== ROOT_COMPONENT ? { component: x.component } : {}) });
    return { axes: [...state.axes.values()].map((x) => ({ ...own(x), origin: x.origin, dir: x.dir })), points: [...state.points.values()].map((x) => ({ ...own(x), at: x.at })) };
  }

  /** The construction axes and points as a view draws and picks them. */
  axes(): AxisView[] {
    return this.linesAndPointsOf(this.state).axes;
  }
  points(): PointView[] {
    return this.linesAndPointsOf(this.state).points;
  }

  private planesOf(state: ReplayState): PlaneView[] {
    return [...state.planes.values()].map((p) => {
      const face = extentOf(p.frame, p.outline ?? []);
      return { id: p.stepId, name: p.name, ...(p.component !== ROOT_COMPONENT ? { component: p.component } : {}), frame: p.frame, ...(face ? { face } : {}) };
    });
  }

  /** What a rebind of the plane or face a sketch lies on records of where it reads it (frames.ts pickFrame); undefined when
   *  neither the sketch nor the rebind reads another component from outside the root. */
  private reboundPlacement(sketch: FoldedStep, to: EntityRef, comp: string): readonly number[] | null | undefined {
    const source = to.role === PLANE_ROLE ? this.state.planes.get(to.step)?.component : this.refComponent(to, "faces");
    // A placement the lost face was named through (`path`) that is none of the new face's component: tried and refused.
    const path = facePlanePath(sketch.params["plane"]);
    const named = path && source && !("error" in pathWorld(this.state.occurrences, source, path)) ? path : undefined;
    const m = source ? pickFrame(this.state, comp, source, named) : null;
    if (m) return tidyMat(m);
    return sketch.decided?.["placement"] !== undefined ? null : undefined;
  }

  /** State.sketchPlanes. */
  private planesUnderSketch(): string[] {
    const out = new Set<string>();
    const byId = new Map(this.folded.steps.map((s) => [s.stepId, s]));
    for (const todo = this.state.openSketch ? [this.state.openSketch] : []; todo.length; ) {
      const s = byId.get(todo.pop()!);
      if (!s || out.has(s.stepId)) continue;
      if (s.command === "sketch.create") {
        const plane = planeRefOf(s.params["plane"]);
        if (plane) todo.push(resolvedStep(s, this.folded, plane));
      } else if (isConstructCommand(s.command)) {
        out.add(s.stepId);
        todo.push(...constructRefList(s.params).filter((x) => datumOfRole(x.ref.role)).map((x) => resolvedStep(s, this.folded, x.ref)), ...constructSketchList(s.params).map((x) => x.sketch));
      }
    }
    return [...out];
  }

  /** The canvases as the viewport draws them (canvas.ts CanvasView), anchors read against the sketches as solved now. */
  canvases(): CanvasView[] {
    return canvasViews(this.state.canvases.values(), (id) => {
      const s = this.state.sketches.get(id);
      return s ? { frame: s.frame, model: s.model, name: this.sketchLabel(id) } : undefined;
    });
  }

  /** Lets go of an asset a caller added for a call that was refused: its bytes leave the store and the replayer's cache
   *  once no log entry names it and no other add of it is outstanding. Whether it went; an asset an entry names, undone
   *  ones included, stays (a redo reads it), unless `afterRead`: one put in only for a read, which leaves the design as
   *  the read found it. One another client of the runtime added and has not yet named in a step or let go stays either
   *  way (AssetStore.release). */
  dropAsset(name: string, afterRead = false): boolean {
    if (typeof name !== "string" || !this.assets.release(name) || (!afterRead && this.assetNames().includes(name))) return false;
    this.replayer.forgetStepFile(name);
    this.designs.forget(name);
    return this.assets.drop(name);
  }

  /** The asset names the log's entries name (canvas.insert's and the imports' `path`, as sent or amended): what a save
   *  keeps. */
  assetNames(): string[] {
    const out = new Set<string>();
    for (const r of this.log.all()) {
      const e = r.entry;
      if ((e.kind === "op" && (e.command === "canvas.insert" || ASSET_COMMANDS.has(e.command))) || e.kind === "amend") {
        const path = e.params["path"];
        if (typeof path === "string" && this.assets.has(path)) out.add(path);
      }
    }
    return [...out].sort();
  }

  /** A sketch's name as a canvas reply says it: its name, else its sketch.create step id. */
  private sketchLabel(id: string): string {
    const name = this.folded.steps.find((s) => s.stepId === id)?.params["name"];
    return typeof name === "string" ? name : id;
  }

  /** A canvas command's params checked and its canvas found (by step id, then by name, as upstream's find), with the
   *  params to record (the canvas by its step id). */
  private canvasCall(id: CanvasCommand, params: Record<string, unknown>): Result<{ id: string; canvas: Readonly<CanvasState>; recorded: Record<string, unknown> }> {
    const bad = paramsError(id, params);
    if (bad) return fail(bad);
    const key = params["canvas"] as string;
    const canvas = this.state.canvases.get(key) ?? [...this.state.canvases.values()].find((c) => c.name === key);
    if (!canvas) return fail(badParams(id, "/canvas", `a canvas on the path: its canvas.insert step id or its name (no canvas \`${key}\`)`, key));
    const recorded: Record<string, unknown> = { canvas: canvas.id };
    for (const [k, v] of Object.entries(params)) {
      if (k === "canvas" || (v === null && k !== "anchor")) continue;
      recorded[k] = (k === "a" || k === "b" || k === "center") ? point2(v) : v;
    }
    return ok({ id: canvas.id, canvas, recorded });
  }

  /** Upstream canvas.decal (add_decal): canvas.insert on the face `face` names, opaque and named Decal<n> unless the call
   *  says otherwise. It lands as a canvas.insert step: upstream's decal is a canvas on a face (its one list of canvases,
   *  Canvas::on_face), which the viewport draws as part of the body's look. */
  private insertDecal(params: Record<string, unknown>, meta: Meta): Result<OpResult> {
    const id = "canvas.decal";
    const bad = paramsError(id, params);
    if (bad) return fail(bad);
    const { face, ...rest } = params;
    const names = new Set([...this.state.canvases.values()].map((c) => c.name));
    const name = typeof rest["name"] === "string" ? rest["name"] : freeCanvasName(names, DECAL_NAME);
    return this.insertCanvas({ ...rest, plane: decalPlane(face), opacity: rest["opacity"] ?? DEFAULT_DECAL_OPACITY, name }, meta, id);
  }

  /** Upstream canvas.insert: the image asset `path` placed on its plane, with Frame Sketch's rectangle as well when
   *  `frame` asks (one undo step). The step records the image's format and size, so a replay needs no asset. `called`:
   *  the command the call named, which its refusals name (canvas.decal sends its call here as canvas.insert's). */
  private insertCanvas(params: Record<string, unknown>, meta: Meta, called: "canvas.insert" | "canvas.decal" = "canvas.insert"): Result<OpResult> {
    const id = "canvas.insert";
    const bad = paramsError(id, params);
    if (bad) return fail(bad);
    const image = this.assets.image(params["path"] as string);
    if (!image) return fail(badParams(called, "/path", "an image asset this design holds: put the image's bytes in first (the runtime's asset.add request; the MCP server does it for a file path)", params["path"]));
    const p: Record<string, unknown> = { path: image.asset };
    for (const k of ["plane", "offset", "center", "at", "width", "angle", "flip", "opacity"]) {
      const v = params[k];
      if (v === undefined || v === null) continue;
      p[k] = k === "center" ? point2(v) : k === "plane" && typeof v === "string" ? originPlaneName(v) : v;
    }
    const frame = params["frame"] ?? false;
    const open = this.state.openSketch;
    const openComp = open ? this.state.sketches.get(open)?.component : undefined;
    const insertComp = frame === true && openComp ? openComp : this._activeComponent;
    // A face picked by a point on it (upstream's {face: [x, y, z]}, canvas.decal's `face`) is recorded as the face there,
    // by its step and role, so the canvas follows that face; the point centres the image unless the call places it.
    const point = facePoint(p["plane"]);
    if (point) {
      const found = this.replayer.faceAtPoint(this.state, point, insertComp);
      if ("error" in found) return fail(canvasRefused(called, found.error));
      p["plane"] = { face: found.face };
      if (p["at"] === undefined && p["center"] === undefined) p["at"] = point;
    }
    // A face by its step and role, as sketch.create records it (an index becomes the role it names now).
    const onFace = parseFacePlane(p["plane"]) !== null;
    if (onFace) {
      const placed = this.placedPlane(id, p["plane"], undefined, undefined, undefined, insertComp);
      if (!placed.ok) return placed;
      p["plane"] = placed.value.plane;
    }
    // The name is fixed when the step lands, so a later insert or delete never renames this one.
    p["name"] = typeof params["name"] === "string" ? params["name"] : freeCanvasName(new Set([...this.state.canvases.values()].map((c) => c.name)));
    // The orientation is recorded only when it turns the image (upstream skips 1), so older steps read as they did.
    const decided = { format: image.format, pixels: [...image.pixels], ...(image.orientation !== undefined && image.orientation !== 1 ? { orientation: image.orientation } : {}) };
    // The reply's pixels are the image's as it shows (upstream CanvasPlaced, #19112).
    const shown = shownPixels(image);
    const stepId = this.mintStep();
    const reply = (r: Result<OpResult>, frame?: CanvasFramed): Result<OpResult> => {
      if (!r.ok) return r;
      // The frame's fields go under `frame` (upstream CanvasPlaced), not beside the canvas's.
      const { sketch: _s, bottom_left: _bl, bottom_right: _br, top_left: _tl, ...rest } = r.value;
      void _s, void _bl, void _br, void _tl;
      return ok({ ...rest, feature: stepId, canvas: stepId, name: p["name"] as string, pixels: shown, ...(frame ? { frame } : {}), operationId: meta.operationId });
    };
    // A canvas on a face is tried first: a face that holds no canvas (curved, gone) is refused, not logged as a failed
    // step, as a sketch on a face is.
    if (onFace) {
      const tried = this.trial(id, () => this.appendOp(id, p, meta, stepId, decided, insertComp), stepId);
      if ("error" in tried) return fail(tried.error);
    }
    if (frame === false) return reply(this.appendOp(id, p, meta, stepId, decided, insertComp));
    if (this.draft) return fail(disabled(id, "a preview shows one step, and `frame` draws a rectangle as steps of its own", "canvas.insert itself"));
    return this.inUnit(meta, (next) => {
      const placed = this.appendOp(id, p, next(), stepId, decided, insertComp);
      if (!placed.ok) return placed;
      const built = this.notBuilt(id, placed.value);
      if (built) return fail(built);
      // "auto": framed in the sketch being edited only when the image lies on its plane in the same component; otherwise a free image.
      const c = this.state.canvases.get(stepId)!;
      if (frame === "auto" && !(open && this.state.sketches.get(open)?.component === insertComp && this.cornersInSketch(c, open))) return reply(placed);
      const framed = this.frameInSketch(stepId, undefined, next, meta);
      if (!framed.ok) return framed;
      const f = framed.value;
      return reply(framed, { sketch: f.sketch!, name: f.name!, bottom_left: f.bottom_left!, bottom_right: f.bottom_right!, top_left: f.top_left! });
    });
  }

  /** Upstream canvas.edit: the canvas's placement, look, name, lock or anchor. An anchor names its sketch by step id or
   *  name (recorded as the step id) and is checked against the sketch as it is solved now. */
  private editCanvas(params: Record<string, unknown>, meta: Meta): Result<OpResult> {
    const id = "canvas.edit";
    const call = this.canvasCall(id, params);
    if (!call.ok) return call;
    const { canvas, recorded } = call.value;
    const anchor = recorded["anchor"];
    if (anchor !== undefined && anchor !== null) {
      const a = anchor as Record<string, unknown>;
      const canvasComp = canvas.component ?? ROOT_COMPONENT;
      const sketch = this.sketchByKey(a["sketch"] as string, canvasComp);
      if (!sketch || !this.state.sketches.has(sketch)) return fail(badParams(id, "/anchor/sketch", "a sketch on the path that built: its sketch.create step id or its name", a["sketch"]));
      recorded["anchor"] = { sketch, bottom_left: a["bottom_left"], bottom_right: a["bottom_right"], ...(a["top_left"] != null ? { top_left: a["top_left"] } : {}) };
    }
    const dry = cloneCanvas(canvas);
    const why = runCanvasStep(id, canvas.id, recorded, undefined, new Map([[canvas.id, dry]]));
    if ("error" in why) return fail(canvasRefused(id, why.error));
    if (dry.anchor && anchor != null) {
      const sk = this.state.sketches.get(dry.anchor.sketch)!;
      const held = anchorFrame(dry, dry.anchor, sk.model, this.sketchLabel(dry.anchor.sketch));
      if (!Array.isArray(held)) return fail(canvasRefused(id, held.error));
    }
    const r = this.appendOp(id, recorded, meta, this.mintStep(), undefined, canvas.component ?? ROOT_COMPONENT);
    return r.ok ? ok({ ...r.value, canvas: canvas.id }) : r;
  }

  /** Upstream calibrate, straighten and delete: checked on a copy of the canvas as replay runs them, then appended. */
  private changeCanvas(id: "canvas.calibrate" | "canvas.straighten" | "canvas.delete", params: Record<string, unknown>, meta: Meta): Result<OpResult> {
    const call = this.canvasCall(id, params);
    if (!call.ok) return call;
    const { canvas, recorded } = call.value;
    const dry = cloneCanvas(canvas);
    const done = runCanvasStep(id, canvas.id, recorded, undefined, new Map([[canvas.id, dry]]));
    if ("error" in done) return fail(canvasRefused(id, done.error));
    const r = this.appendOp(id, recorded, meta, this.mintStep(), undefined, canvas.component ?? ROOT_COMPONENT);
    if (!r.ok) return r;
    const extra: Partial<OpResult> =
      id === "canvas.calibrate" ? { canvas: canvas.id, width: dry.width }
      : id === "canvas.straighten" ? { canvas: canvas.id, angle: (dry.angle * 180) / Math.PI, turned: ((done.turned ?? 0) * 180) / Math.PI }
      : { deleted: canvas.id };
    return ok({ ...r.value, ...extra });
  }

  /** Upstream corners_in_sketch: the bottom-left, bottom-right and top-left corners of the canvas's frame (unmirrored) in
   *  the coordinates of sketch `sketch`, or null when the image does not lie on that sketch's plane. */
  private cornersInSketch(c: Readonly<CanvasState>, sketch: string): [Vec2, Vec2, Vec2] | null {
    const sk = this.state.sketches.get(sketch);
    if (!sk) return null;
    const world = canvasCorners(c).map((p) => toWorld(c.frame, p));
    const tolerance = 1e-6 * (1 + Math.max(c.width, canvasHeight(c)));
    if (!world.every((w) => Math.abs(heightAbove(sk.frame, w)) <= tolerance)) return null;
    const k = world.map((w) => toLocal(sk.frame, w));
    return c.flip ? [k[1]!, k[0]!, k[2]!] : [k[0]!, k[1]!, k[3]!];
  }

  /**
   * Upstream frame_canvas: a construction rectangle exactly around the canvas's image, and the canvas anchored to its
   * bottom-left, bottom-right and top-left corners, so the sketch's dimensions and constraints place, turn and size the
   * image. Into the sketch being edited (the image must lie on its plane; inside a closed outline of four lines there,
   * the image fills that outline instead of getting a rectangle), else into a new sketch on the canvas's plane, named
   * `name` (default `<canvas> frame`), which is finished. Runs inside a unit: a refusal takes everything back.
   */
  private frameInSketch(canvasId: string, name: string | undefined, next: (intent?: string) => Meta, meta: Meta): Result<OpResult> {
    const id = "canvas.frame_sketch";
    const c = this.state.canvases.get(canvasId)!;
    const canvasComp = c.component ?? ROOT_COMPONENT;
    const dry = runCanvasStep(id, canvasId, { canvas: canvasId }, { anchor: { sketch: "-", bottom_left: "-", bottom_right: "-" } }, new Map([[canvasId, cloneCanvas(c)]]));
    if ("error" in dry) return fail(canvasRefused(id, dry.error));
    const recorded = { canvas: canvasId, ...(name !== undefined ? { name } : {}) };
    const framed = (anchor: CanvasAnchor & { top_left: string }, sketchName: string): Result<OpResult> => {
      const r = this.appendOp(id, recorded, next(), this.mintStep(), { anchor }, canvasComp);
      if (!r.ok) return r;
      return ok({ ...r.value, canvas: canvasId, sketch: anchor.sketch, name: sketchName, bottom_left: anchor.bottom_left, bottom_right: anchor.bottom_right, top_left: anchor.top_left, operationId: meta.operationId });
    };
    const open = this.state.openSketch;
    let sketch: string, corners: [Vec2, Vec2, Vec2], sketchName = "";
    if (open) {
      if (this.state.sketches.get(open)?.component !== canvasComp) {
        return fail(canvasRefused(id, `${c.name} belongs to another component than the open sketch`));
      }
      sketchName = this.sketchLabel(open);
      const k = this.cornersInSketch(c, open);
      if (!k) return fail(canvasRefused(id, `${c.name} does not lie on the plane of sketch \`${sketchName}\`: put it on that plane, or finish the sketch to frame it in a new one`));
      // Inside a closed outline of four lines (a rectangle drawn there, projected edges): the image fills it.
      const fill = fillOutline(this.state.sketches.get(open)!.model, k);
      if (fill) return framed({ sketch: open, bottom_left: fill[0], bottom_right: fill[1], top_left: fill[2] }, sketchName);
      sketch = open;
      corners = k;
    } else {
      // The frame unmirrored: a mirrored image's bottom-left corner is the frame's bottom-right.
      const k = canvasCorners(c);
      corners = c.flip ? [k[1], k[0], k[2]] : [k[0], k[1], k[3]];
      const made = this.withActiveComponent(canvasComp, () => {
        sketchName = name !== undefined && name.trim() ? name : this.freeSketchName(`${c.name} frame`);
        return this.sketch.create({ plane: { origin: c.frame.origin, x_dir: c.frame.xDir, y_dir: c.frame.yDir }, name: sketchName }, next());
      });
      if (!made.ok) return made;
      sketch = made.value.feature;
    }
    // Its own points: a corner landing on a point of the sketch is tied to it only when asked.
    const drawn = this.sketch.rectangleThreePoint({ p0: corners[0], p1: corners[1], p2: corners[2], construction: true, connect: false } as never, next());
    if (!drawn.ok) return drawn;
    const notDrawn = this.notBuilt("sketch.rectangle.three_point", drawn.value);
    if (notDrawn) return fail(notDrawn);
    if (!open) {
      const finished = this.sketch.finish({}, next());
      if (!finished.ok) return finished;
      const notFinished = this.notBuilt("sketch.finish", finished.value);
      if (notFinished) return fail(notFinished);
    }
    // Its sides run bottom-left to bottom-right, …, top-left to bottom-left.
    const model = this.state.sketches.get(sketch)?.model;
    const side = (k: number) => {
      const curve = model?.curves.find((x) => x.id === drawn.value.created?.curves[k]);
      return curve?.type === "line" ? curve : undefined;
    };
    const bottom = side(0), left = side(3);
    if (!bottom || !left) return fail(internal("could not read the corners of the frame drawn"));
    return framed({ sketch, bottom_left: bottom.start, bottom_right: bottom.end, top_left: left.start }, sketchName);
  }

  /**
   * An amend of a canvas step: its keys checked as the command checks them (the canvas it changes stays the same), an
   * insert's new image read from the assets (the step records its format and size), and tried first: refused when the step
   * would fail (a locked or anchored canvas, say). Frame Sketch is not amended: its rectangle is steps of its sketch.
   */
  private amendCanvas(command: CanvasCommand, stepId: string, params: Record<string, unknown>, meta: Meta): Result<OpResult> {
    if (command === "canvas.to_sketch") return fail(badParams("amend", "/stepId", "a step with something to change: the curves Canvas to Sketch traced are what it recorded when it landed (undo it and trace again, or edit its sketch)", stepId));
    const bad = this.amendError(command, stepId, params);
    if (bad) return fail(bad);
    const step = this.folded.steps.find((s) => s.stepId === stepId)!;
    if (command === "canvas.frame_sketch") return fail(badParams("amend", "/stepId", "a step with something to change: Frame Sketch's rectangle is steps of its sketch (undo or retract it, or clear the canvas's anchor with canvas.edit)", stepId));
    const sent: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(params)) sent[k] = v !== null && (k === "a" || k === "b" || k === "center") ? point2(v) : v !== null && k === "plane" && typeof v === "string" ? originPlaneName(v) : v;
    const canvasComp = this.stepComponentOf(stepId);
    if (command === "canvas.insert" && parseFacePlane(sent["plane"])) {
      const placed = this.placedPlane("amend", sent["plane"], undefined, undefined, undefined, canvasComp);
      if (!placed.ok) return placed;
      sent["plane"] = placed.value.plane;
    }
    let decided = step.decided;
    if (command === "canvas.insert") {
      for (const k of ["frame", "resolution"]) if (params[k] != null) return fail(badParams("amend", `/${k}`, "absent: an amend changes the inserted image's step; frame it with canvas.frame_sketch", params[k]));
      delete sent["frame"], delete sent["resolution"];
      if (params["name"] === null) return fail(badParams("amend", "/name", "a name (a canvas keeps one)", null));
      if (typeof params["path"] === "string" && params["path"] !== step.params["path"]) {
        const image = this.assets.image(params["path"]);
        if (!image) return fail(badParams("amend", "/path", "an image asset this design holds: put the image's bytes in first (the runtime's asset.add request)", params["path"]));
        decided = { format: image.format, pixels: [...image.pixels], ...(image.orientation !== undefined && image.orientation !== 1 ? { orientation: image.orientation } : {}) };
      }
    } else if ("canvas" in params && params["canvas"] !== step.params["canvas"]) {
      return fail(badParams("amend", "/canvas", `unchanged (${String(step.params["canvas"])}): the step changes that canvas`, params["canvas"]));
    }
    const anchor = sent["anchor"];
    if (anchor !== null && typeof anchor === "object") {
      const a = anchor as Record<string, unknown>;
      const sketch = this.sketchByKey(a["sketch"] as string, canvasComp);
      if (!sketch || !this.state.sketches.has(sketch)) return fail(badParams("amend", "/anchor/sketch", "a sketch on the path: its sketch.create step id or its name", a["sketch"]));
      sent["anchor"] = { ...a, sketch };
    }
    const entry: Entry = { kind: "amend", stepId, params: json(sent), ...(decided ? { decided: json(decided) } : {}), intent: meta.intent, operationId: meta.operationId, at: this.stamp() };
    const outer = this.draft;
    this.draft = { state: this.state };
    try {
      const r = this.appendEntry(entry, meta, stepId);
      if (!r.ok) return r;
      const after = this.draft.state.steps.find((x) => x.stepId === stepId);
      if (after?.status === "failed") return fail(canvasRefused("amend", after.error ?? "the step would fail"));
    } finally {
      this.draft = outer;
    }
    return this.appendEntry(entry, meta, stepId);
  }

  /**
   * Upstream canvas.to_sketch (canvas_sketch.rs; canvasTrace.ts): the canvas's picture traced into a new sketch on the
   * canvas's plane (an anchored canvas's: its anchor sketch's, where its frame shows it), lying exactly on the image, as
   * lines and cubic control splines; with `at`, only the colour regions around those points. One undo step: the
   * sketch.create, one canvas.to_sketch step that adds the curves, and the sketch.finish. The tracer runs once, here: the
   * step records what it decided (its points and curves, a SketchDecision), so a replay or a reload never decodes or traces
   * the picture again, and the sketch does not change when the canvas does later (as upstream: the curves are the sketch's).
   */
  private traceCanvas(params: Record<string, unknown>, meta: Meta): Result<OpResult> {
    const id = "canvas.to_sketch";
    const bad = paramsError(id, params);
    if (bad) return fail(bad);
    if (this.draft) return fail(disabled(id, "a preview shows one step, and Canvas to Sketch makes a sketch of its own", "canvas.to_sketch itself"));
    if (this.state.openSketch) return fail(canvasRefused(id, "finish the sketch being edited first"));
    const all = [...this.state.canvases.values()];
    const key = params["canvas"];
    const c = key == null ? all.at(-1) : (this.state.canvases.get(key as string) ?? all.find((x) => x.name === key));
    if (!c) return fail(canvasRefused(id, all.length ? "no such canvas" : "the design has no canvas (Insert > Canvas first)"));
    const bytes = this.assets.get(c.asset);
    if (!bytes) return fail(canvasRefused(id, `the design does not hold ${c.name}'s image (${c.asset}): open the file with its assets, or insert the image again`));
    const refused = traceRefusal(bytes);
    if (refused) return fail(canvasRefused(id, refused));
    const points = params["at"] == null ? null : tracePoints(params["at"])!;
    const tolerance = typeof params["tolerance"] === "number" ? params["tolerance"] : DEFAULT_TRACE_TOLERANCE;
    // `regions` (each point with its own tolerance) or the `at` points sharing `tolerance` (paramsError refuses both).
    const picked = Array.isArray(params["regions"]) ? (params["regions"] as { at: unknown; tolerance: number }[]).map((r): TraceRegion => ({ at: point2(r.at)!, tolerance: r.tolerance })) : null;
    const regions = picked ?? (points ? sharedTolerance(points, tolerance) : null);
    const keepSmall = params["keep_small_contours"] === true;
    const resolution = typeof params["resolution"] === "number" ? params["resolution"] : WORK_RES;
    const img = loadTraceImage(bytes, resolution, c.orientation);
    if (!img) return fail(canvasRefused(id, "the canvas image cannot be read"));
    // An anchored canvas is traced where its frame shows it: into its sketch's plane, through the frame's corners.
    let placement: TracePlacement = { kind: "own", center: c.center, width: c.width, angle: c.angle, flip: c.flip };
    let frame: Frame = c.frame;
    const anchor = c.anchor ? this.state.sketches.get(c.anchor.sketch) : undefined;
    if (c.anchor && anchor) {
      const corners = anchorFrame(c, c.anchor, anchor.model, this.sketchLabel(c.anchor.sketch));
      if (Array.isArray(corners)) (placement = { kind: "frame", corners }), (frame = anchor.frame);
    }
    const traced = tracePicture(img, placement, regions, keepSmall);
    if ("error" in traced) return fail(canvasRefused(id, traced.error));
    const given = typeof params["name"] === "string" ? params["name"] : undefined;
    const canvasComp = c.component ?? ROOT_COMPONENT;
    return this.inUnit(meta, (next) => {
      let name = "";
      const made = this.withActiveComponent(canvasComp, () => {
        name = given ?? this.freeSketchName(`${c.name} sketch`);
        return this.sketch.create({ plane: { origin: frame.origin, x_dir: frame.xDir, y_dir: frame.yDir }, name }, next());
      });
      if (!made.ok) return made;
      const sketch = made.value.feature;
      const recorded: Record<string, unknown> = { canvas: c.id, sketch, ...(given !== undefined ? { name: given } : {}), ...(points ? { at: points.length === 1 && point2(params["at"]) ? points[0] : points } : {}), ...(typeof params["tolerance"] === "number" ? { tolerance } : {}), ...(picked ? { regions: picked.map((r) => ({ at: r.at, tolerance: r.tolerance })) } : {}), ...(typeof params["keep_small_contours"] === "boolean" ? { keep_small_contours: params["keep_small_contours"] } : {}), ...(typeof params["resolution"] === "number" ? { resolution } : {}) };
      const stepId = this.mintStep();
      const m = next();
      const tried = this.trial(id, () => this.appendOp(id, recorded, m, stepId, { traced: { curves: traced.curves, join: traced.join } }, canvasComp), stepId, false, sketch);
      if ("error" in tried) return fail(tried.error);
      const r = this.appendOp(id, recorded, m, stepId, tried.decided, canvasComp);
      if (!r.ok) return r;
      const notAdded = this.notBuilt(id, r.value);
      if (notAdded) return fail(notAdded);
      const finished = this.sketch.finish({}, next());
      if (!finished.ok) return finished;
      const report = r.value.evaluation.sketch;
      return ok({
        ...r.value,
        sketch,
        name,
        canvas: c.id,
        curves: r.value.created?.curves.length ?? 0,
        outlines: traced.outlines,
        holes: traced.holes,
        info: report && report.solver !== "error" && report.dof >= 0 ? { solved: report.status === "ok", dof: report.dof } : null,
        revision: finished.value.revision,
        head: finished.value.head,
        operationId: meta.operationId,
      });
    });
  }

  /** Upstream free_sketch_name: `name` if no sketch has it (ASCII case ignored), else the first free `name (2)`, … */
  private freeSketchName(name: string): string {
    if (!this.sketchNamedLike(name)) return name;
    for (let n = 2; ; n++) if (!this.sketchNamedLike(`${name} (${n})`)) return `${name} (${n})`;
  }


  /**
   * A read-only command of the registry (src/ops/commands/): looked up by id, its params validated against its schema,
   * its references resolved (a sketch by step id or name, the open sketch when absent), then answered from the document.
   * Nothing is appended. An id no command has is UnknownCommand with the nearest; a mutating command is BadParams at /id.
   * Absent params (undefined or null) are {} for every read, so a caller (the MCP read tool) may leave them out.
   */
  read(id: string, params?: unknown): Result<unknown> {
    if (typeof id !== "string" || !id) return fail(badParams("read", "/id", "a read-only command id from list_commands", id));
    const def = REGISTRY.get(id);
    if (!def || def.effects !== "read-only" || (!def.read && !def.ownChecks)) {
      if (!def && !COMMAND_IDS.has(id)) return fail(unknownCommand(id, nearestCommand(id)));
      return fail(badParams("read", "/id", "a read-only command (a mutation goes through execute, with meta)", id));
    }
    if (params == null) params = {};
    if (def.ownChecks) return this[def.ownChecks](params as never);
    // A read's numbers take an expression over the design's parameters too (decision 49), read as the numbers they come
    // to now. The parameters' own reads and expr.evaluate take expressions as text, which this leaves alone.
    if (params !== null && typeof params === "object" && !Array.isArray(params) && registryTakesExpressions(def)) {
      const evaluated = this.evaluatedParams(id, params as Record<string, unknown>, def.params as ObjectSchema<unknown>);
      if (!evaluated.ok) return evaluated;
      params = evaluated.value;
    }
    const bad = validate(id, def.params, params) ?? def.check?.(params);
    if (bad) return fail(bad);
    const state = def.extension ? withOwnSketches(this.state) : this.state;
    // Asked first before the first copy, not for every read: one that needs no kernel must not wait for it to load.
    let memoryBefore: number | null = null;
    const shortOfMemory = () => {
      const now = this.kernel.memoryBytes();
      memoryBefore ??= now;
      return now > KERNEL_MEMORY_FULL && now > memoryBefore;
    };
    const doc: ReadContext = { state, folded: this.folded, revision: this.log.revision, head: this.log.head, assets: this.assets, replayer: this.replayer, activeComponent: this._activeComponent, activePath: this.activePath, section: this.section.state, sectionPlanes: this.sectionPlanes(), dates: this.logDates(), designAt: this.designReader(id), solverCrash: this.solver.crash ?? null, shortOfMemory, withParameters: (changes) => {
      const tried = this.withParameters(changes);
      return def.extension && tried.built.ok ? { ...tried, built: ok(withOwnSketches(tried.built.value)) } : tried;
    } };
    const resolved = resolveReferences(def, params as Record<string, unknown>, doc);
    if (!resolved.ok) return resolved;
    const r = def.read!(resolved.value, doc);
    if (!r.ok || !id.startsWith("appearance.")) return r;
    // The looks a read answers with are the design's own objects: the caller gets copies, so changing one changes nothing.
    const value = structuredClone(r.value);
    // appearance.copy keeps its look for appearance.paste (upstream's session clipboard).
    if (id === "appearance.copy") this.copiedLook = structuredClone((value as { look: Look }).look);
    return ok(value);
  }

  /** Params with each expression in a number's place read as the number it comes to now. */
  private evaluatedParams(id: string, params: Record<string, unknown>, schema: ObjectSchema<unknown>): Result<Record<string, unknown>> {
    const misread = mistyped(exprFields(id, params, () => schema));
    if (misread) return fail(badParams(id, misread.field.pointer, misreadWords(misread), misread.field.text));
    const evaluated = evaluateStep(id, params, this.paramLookup(), () => schema);
    return evaluated.ok ? ok(evaluated.params) : fail(badParams(id, evaluated.pointer, `a number or an expression that evaluates (\`${evaluated.text}\`: ${evaluated.error})`, evaluated.text));
  }

  /** ReadContext.withParameters: a document of its own made from this one's log, sharing the replayer and the assets, with
   *  the change landed in it as any parameters.change lands. A preview would keep what extension steps generated. */
  private withParameters(changes: Readonly<Record<string, number | string>>): { ms: number; built: Result<ReplayState> } {
    return this.replayer.aside(() => {
      const copy = PilotCadOps.fromEntries(this.kernel, this.solver, this.log.all().map((e) => e.entry), { replayer: this.replayer, assets: this.assets });
      const started = performance.now();
      const r = copy.parameters.change({ changes }, { intent: "a copy with other parameter values", expected_revision: copy.log.revision, operationId: "~with-parameters" });
      return { ms: performance.now() - started, built: r.ok ? ok(copy.state) : r };
    });
  }

  /** ReadContext.designAt for one read by the command `id`. */
  private designReader(id: string): ReadContext["designAt"] {
    const now = { state: this.state, folded: this.folded, entries: this.log.all(), revision: this.log.revision, warnings: [] };
    return this.designs.reader({ id, now, replayer: this.replayer, asset: (name) => this.assets.designBytes(name) ?? this.assets.stepBytes(name) ?? this.assets.meshBytes(name), commands: loadableCommands(), paramsError: loadedParamsError });
  }

  /** When the design was made and last changed (metadata.ts LogDates): the `at` of the log's first entry and of the
   *  entry the head is on. */
  private logDates(): LogDates {
    const entries = this.log.all();
    return { created: entries[0]?.entry.at ?? null, modified: this.log.head >= 0 ? entries[this.log.head]!.entry.at : null };
  }

  /** sketch.inspect with #23's checks (its definition sets ownChecks): #23's report with stage 1's fields. */
  private inspectRead(params: { sketch?: string }): Result<SketchInspected> {
    const sk = this.readSketch("sketch.inspect", params);
    if (!sk.ok) return sk;
    return ok(withReadFields(this.inspectOf(sk.value), { replayer: this.replayer }, sk.value));
  }

  /** sketch.solve with #23's checks (its definition sets ownChecks). */
  private solveRead(params: { sketch?: string }): Result<SketchSolved> {
    const sk = this.readSketch("sketch.solve", params);
    if (!sk.ok) return sk;
    return ok(solvedReport(sk.value.report, this.replayer.profiles(sk.value).profiles.length));
  }

  /** What a body is made of and weighs: null for a surface body, 0 for one left out of the mass (upstream measure). */
  private weightOf(b: { readonly maker: string; readonly body: Body }): BodyWeight {
    const m = this.replayer.measure(b.body), { name, density } = bodyMaterial(this.state.materials, b.maker);
    const solid = m.closed && m.volume_mm3 !== null;
    const counts = addsMass(this.state.materials, b.maker);
    const weight = solid ? weightOfBody(this.state.materials, b.maker, m.volume_mm3!) : null;
    return { material: name, density_g_cm3: solid ? density : null, mass_g: weight && (counts ? weight.grams : 0), ...(counts ? {} : { left_out: true as const }), ...(weight?.given ? { mass_given: true as const } : {}) };
  }

  /** inspect.measure with the checks it had before the registry (its definition sets ownChecks). */
  private measureRead(params: MeasureParams): Result<MeasuredBodies | MeasuredCount> {
    const bad = paramsError("inspect.measure", params);
    if (bad) return fail(bad);
    const matching = [...this.state.bodies].filter(([name]) => !params.body || params.body === name);
    if (params.body && matching.length === 0) return fail(badParams("inspect.measure", "/body", `one of ${[...this.state.bodies.keys()].join(", ") || "(no bodies)"}`, params.body));
    // Upstream 711a833fe1: count_only counts the matching bodies, measuring none; limit and offset measure one page of
    // them and add offset and truncated. body_count is always the number matching, as upstream's reply gives it.
    if (params.count_only === true) return ok({ body_count: matching.length });
    const paged = params.limit !== undefined || params.offset !== undefined;
    const offset = params.offset ?? 0;
    const start = Math.min(offset, matching.length);
    const end = params.limit === undefined ? matching.length : Math.min(start + params.limit, matching.length);
    const bodies = matching.slice(start, end).map(([name, b]) => ({ name, measures: structuredClone(this.replayer.measure(b.body)), ...this.weightOf(b) }));
    return ok(paged ? { body_count: matching.length, bodies, offset, truncated: end < matching.length } : { body_count: matching.length, bodies });
  }

  /** sketch.export_dxf with the checks it had before the registry (its definition sets ownChecks). */
  private exportDxfRead(params: ExportDxfParams | undefined): Result<DxfExportResult> {
    // Absent params are {} (the typed exportDxf() takes none); anything else that is not an object is refused.
    if (params != null && (typeof params !== "object" || Array.isArray(params))) return fail(badParams("sketch.export_dxf", "/", "an object of named parameters", params));
    const opts = exportDxfOptions((params ?? {}) as Record<string, unknown>);
    if (!opts.ok) return opts;
    // The steps' statuses and intents only: getState would deep-copy every step and measure every body.
    const intents = new Map(this.folded.steps.map((s) => [s.stepId, s.intent]));
    const gate = exportGateError(this.state.steps.map((s) => ({ stepId: s.stepId, command: s.command, status: s.status, intent: intents.get(s.stepId) ?? "" })));
    if (gate) return fail(gate);
    const unmet = requirementsGate("sketch.export_dxf", this.state.requirements, (params as { proceed?: unknown } | undefined)?.proceed === true);
    if (unmet) return fail(unmet);
    const id = params?.sketch == null ? this.state.openSketch : this.sketchByKey(params.sketch);
    const view = id ? this.sketches().find((k) => k.stepId === id) : undefined;
    if (!view) return fail(badParams("sketch.export_dxf", "/sketch", params?.sketch == null ? "a sketch's step id or name (no sketch is open)" : "a sketch on the path: its sketch.create step id or its name", params?.sketch));
    const r = exportDxf({ points: view.points.map((q) => ({ ...q, pos: [q.pos[0], q.pos[1]] })), curves: [...view.curves], constraints: [...view.constraints], counters: {} }, opts.value);
    const went = unmetRequirements(this.state.requirements);
    return r.ok && went.length ? ok({ ...r.value, requirements_unmet: went }) : r;
  }

  execute(id: string, params: Record<string, unknown>, meta: Meta): Result<OpResult> {
    if (typeof id !== "string" || !id) return fail(badParams("execute", "/id", "a command id from list_commands", id));
    if (isDatumCommand(id)) return this.constructCall(id, params, meta);
    switch (id) {
      case "sketch.create": return this.sketch.create(params as { plane: unknown; name?: string }, meta);
      case "sketch.create3d": return this.sketch.create3d(params as { name?: string }, meta);
      case "sketch.redefine": return this.sketch.redefine(params as { sketch: string; plane: unknown }, meta);
      case "sketch.finish": return this.sketch.finish(params as { sketch?: string }, meta);
      case "sketch.cancel": return this.sketch.cancel(params as Record<string, never>, meta);
      case "sketch.edit": return this.sketch.edit(params as { sketch: string }, meta);
      case "construct.plane.offset": return this.construct.planeOffset(params as unknown as PlaneOffsetParams, meta);
      case "construct.plane.at_angle": return this.construct.planeAtAngle(params as unknown as PlaneAtAngleParams, meta);
      case "construct.plane":
      case "construct.axis":
      case "construct.point": return this.constructCall(id, params, meta);
      case "solid.extrude": return this.solid.extrude(params as { sketch?: string; distance: number }, meta);
      case "solid.fillet": return this.solid.fillet(params as unknown as SolidFilletParams, meta);
      case "solid.chamfer": return this.solid.chamfer(params as unknown as SolidChamferParams, meta);
      case "solid.combine": return this.solid.combine(params as { target: string; tools: string[] }, meta);
      case "solid.remove": return this.solid.remove(params as { bodies: string[] }, meta);
      case "solid.move": return this.solid.move(params as unknown as MoveParams, meta);
      case "solid.mirror": return this.solid.mirror(params as unknown as MirrorParams, meta);
      case "solid.pattern.rectangular": return this.solid.patternRectangular(params as unknown as PatternRectangularParams, meta);
      case "solid.pattern.circular": return this.solid.patternCircular(params as unknown as PatternCircularParams, meta);
      case "solid.emboss": return this.solid.emboss(params as unknown as EmbossParams, meta);
      case "solid.engrave": return this.solid.engrave(params as unknown as EngraveParams, meta);
      case "solid.hole": return this.solid.hole(params as unknown as HoleParams, meta);
      case "solid.revolve": return this.solid.revolve(params as unknown as RevolveParams, meta);
      case "surface.revolve": return this.surface.revolve(params as unknown as SurfaceRevolveParams, meta);
      case "solid.loft": return this.solid.loft(params as unknown as LoftParams, meta);
      case "surface.sweep": return this.surface.sweep(params as unknown as SurfaceSweepParams, meta);
      case "surface.loft": return this.surface.loft(params as unknown as SurfaceLoftParams, meta);
      case "surface.extrude": return this.surface.extrude(params as { distance: number }, meta);
      case "solid.pipe": return this.solid.pipe(params as unknown as PipeParams, meta);
      case "solid.coil": return this.solid.coil(params as unknown as CoilParams, meta);
      case "solid.rib": return this.solid.rib(params as unknown as RibParams, meta);
      case "solid.web": return this.solid.web(params as unknown as RibParams, meta);
      case "solid.box": return this.solid.box(params as unknown as BoxParams, meta);
      case "solid.cylinder": return this.solid.cylinder(params as unknown as CylinderParams, meta);
      case "solid.sphere": return this.solid.sphere(params as unknown as SphereParams, meta);
      case "solid.torus": return this.solid.torus(params as unknown as TorusParams, meta);
      case "solid.sweep": return this.solid.sweep(params as unknown as SweepParams, meta);
      case "solid.shell": return this.solid.shell(params as unknown as SolidShellParams, meta);
      case "solid.split_body": return this.solid.splitBody(params as unknown as SolidSplitBodyParams, meta);
      case "solid.split_piece": return this.solid.splitPiece(params, meta);
      case "solid.thread": return this.solid.thread(params as unknown as ThreadParams, meta);
      case "surface.thicken": return this.surface.thicken(params as { bodies: string[]; thickness: number }, meta);
      case "file.import_body": return this.file.importBody(params, meta);
      case "file.import_mesh": return this.file.importMesh(params, meta);
      case "mesh.convert": return this.mesh.convert(params, meta);
      case "surface.stitch": return this.surface.stitch(params as { bodies?: string[] }, meta);
      case "surface.unstitch": return this.surface.unstitch(params as { body: string }, meta);
      case "surface.reverse_normal": return this.surface.reverseNormal(params as { body: string }, meta);
      case "surface.offset": return this.surface.offset(params as { faces: EntityRef[]; distance: number }, meta);
      case "surface.patch": return this.surface.patch(params as Record<string, never>, meta);
      case "surface.trim": return this.surface.trim(params as unknown as TrimParams, meta);
      case "surface.untrim": return this.surface.untrim(params as unknown as UntrimParams, meta);
      case "surface.extend": return this.surface.extend(params as unknown as ExtendParams, meta);
      case "surface.ruled": return this.surface.ruled(params as unknown as RuledParams, meta);
      case "surface.blend": return this.surface.blend(params as unknown as BlendParams, meta);
      case "surface.boundary": return this.surface.boundary(params as unknown as BoundaryParams, meta);
      case "surface.fillet": return this.surface.fillet(params as unknown as SurfaceFilletParams, meta);
      case "surface.chamfer": return this.surface.chamfer(params as unknown as SurfaceChamferParams, meta);
      case "surface.fair": return this.surface.fair(params as unknown as SurfaceFairParams, meta);
      case "surface.match": return this.surface.match(params as unknown as SurfaceMatchParams, meta);
      case "edit.undo":
      case "edit.redo": {
        const bad = shapeError(id, params);
        if (bad) return fail(bad);
        return id === "edit.undo" ? this.undo(meta) : this.redo(meta);
      }
      default: {
        const def = REGISTRY.get(id);
        if (def?.effects === "read-only") return fail(badParams(id, "/", "a read: call read(id, params); it takes no meta", undefined));
        if (def?.effects === "file-io") return fail(badParams(id, "/", "a file command: the host runs it (the MCP file tool), since the runtime holds no files", undefined));
        if (def?.effects === "external") return fail(badParams(id, "/", "an external command: the host runs it (the MCP external tool); the runtime never does", undefined));
        // Linked files (step A3a): NuoCAD's own steps that amend imports, not builders (component.links.ts).
        if (id === "component.apply_link_update") return this.component.applyLinkUpdate(params, meta);
        if (id === "component.break_link") return this.component.breakLink(params, meta);
        if (def?.build) return this.extensionStep(def, params, meta);
        if (id === "sketch.insert_svg" || id === "sketch.insert_dxf") return this.insertDrawing(id)(params as never, meta);
        if (id === "sketch.toggle_driven") return this.toggleDriven()(params as never, meta);
        if (isSketchEdit(id)) return this.editOp(id)(params as never, meta);
        if (id === "selection.delete") return this.selection.delete(params, meta);
        if (id === "document.metadata.set") return this.document.metadataSet(params, meta);
        if (id === "document.metadata.remove") return this.document.metadataRemove(params, meta);
        if (isParameterCommand(id)) return this.parameterCall(id, params, meta);
        if (id === "requirement.clearance") return this.requirement.clearance(params, meta);
        if (id === "requirement.no_overlap") return this.requirement.noOverlap(params, meta);
        if (id === "requirement.rationale") return this.requirement.rationale(params, meta);
        if (id === "assembly.intended_contact.add") return this.assembly.intendedContactAdd(params, meta);
        if (id === "assembly.intended_contact.remove") return this.assembly.intendedContactRemove(params, meta);
        if (isSectionCommand(id)) return this.sectionStep(id, params, meta);
        if (id === "appearance.assign") return this.appearance.assign(params, meta);
        if (id === "appearance.paste") return this.appearance.paste(params, meta);
        if (id === "appearance.replace") return this.appearance.replace(params, meta);
        if (isMaterialStep(id)) return this.changeMaterials(id, params, meta);
        if (isComponentCommand(id)) {
          const m = {
            "component.create": "create",
            "component.activate": "activate",
            "component.activate.parent": "activateParent",
            "component.rename": "rename",
            "component.delete": "delete",
            "component.from_bodies": "fromBodies",
            "component.move_features": "moveFeatures",
            "component.move_bodies": "moveBodies",
            "component.metadata.set": "metadataSet",
          } as const;
          return this.component[m[id]](params, meta);
        }
        if (isOccurrenceCommand(id)) {
          if (id === "component.paste_new") return this.component.pasteNew(params, meta);
          if (id === "component.mirror") return this.component.mirror(params, meta);
          const m = { "occurrence.copy": "copy", "occurrence.move": "move", "occurrence.ground": "ground", "occurrence.reparent": "reparent" } as const;
          return this.occurrence[m[id]](params, meta);
        }
        if (id === "component.mirror.body") return this.component.mirrorBody(params, meta);
        if (id === "canvas.decal") return this.canvas.decal(params, meta);
        if (isCanvasCommand(id)) {
          const m = { "canvas.insert": "insert", "canvas.edit": "edit", "canvas.frame_sketch": "frameSketch", "canvas.calibrate": "calibrate", "canvas.straighten": "straighten", "canvas.delete": "delete", "canvas.to_sketch": "toSketch" } as const;
          return this.canvas[m[id]](params, meta);
        }
        return fail(unknownCommand(id, nearestCommand(id)));
      }
    }
  }

  /** Runs an amend whose params name bodies: with `current`, against the step as its bodies are called now, so a name it
   *  shows is one it holds and any other is read afresh; else against the names it recorded, and the result says which
   *  of them another body has now. */
  private withBodyNames(stepId: string, params: Record<string, unknown>, current: boolean, run: (params: Record<string, unknown>) => Result<OpResult>): Result<OpResult> {
    const step = this.folded.steps.find((s) => s.stepId === stepId) ?? this.folded.requirements?.find((s) => s.stepId === stepId);
    if (!step || params === null || typeof params !== "object" || ("command" in step && isConstructCommand(step.command)) || !BODY_KEYS.some((k) => k in params)) return run(params);
    if (!current) {
      const kept = this.keptNames(step, this.withNamesNow(step), params);
      const r = run(params);
      return r.ok && kept.length ? ok({ ...r.value, warnings: [...r.value.warnings, ...kept] }) : r;
    }
    // Kept as a mark rather than a changed step: a parameter the same call defines (`h = 3`) lands first, and the log is
    // read again after it.
    const outer = this.namedNow;
    this.namedNow = stepId;
    this.folded = this.evaluatedView(this.folded);
    // The step's other bodies are recorded under their current names too: a new tool A beside the target recorded as A,
    // which is called C now, would read as its own tool from then on.
    const now = this.withNamesNow(step).params;
    const others = BODY_KEYS.filter((k) => !(k in params) && JSON.stringify(now[k]) !== JSON.stringify(step.params[k]) && !textsIn(now[k]).some((n) => n.endsWith(GONE) && this.bodyMaker(n) === undefined));
    try {
      return run({ ...params, ...Object.fromEntries(others.map((k) => [k, Array.isArray(now[k]) ? [...new Set(now[k])] : now[k]])) });
    } finally {
      this.namedNow = outer;
      if (this.rawFolded !== null) this.folded = this.evaluatedView(this.rawFolded);
    }
  }

  /** Runs an amend that sends a fillet's or a chamfer's edges. With `current` they are named as they are now. Without it a
   *  name the step recorded keeps its edge, and the result says where another edge has that name now; but they are named as
   *  they are now too where nothing else can be meant: the step asks which edge it was (a conflict), or the list holds a
   *  recorded name beside the one its edge has now. */
  private withEdgeNames(stepId: string, params: Record<string, unknown>, current: boolean, run: (params: Record<string, unknown>) => Result<OpResult>): Result<OpResult> {
    const step = this.folded.steps.find((s) => s.stepId === stepId), sent = params !== null && typeof params === "object" ? parseFilletEdges(params["edges"]) : null;
    const held = step && EDGE_BLENDS.has(step.command) && !isFullRound(step.command, step.params) ? parseFilletEdges(step.params["edges"]) : null;
    if (!step || !sent || sent.all || !held || held.all || sent.refs.length > MAX_FILLET_REFS) return run(params);
    const names = new Set(sent.refs.map((r) => canonical(r)));
    const shown = this.meantFilletRefs(step, held.refs);
    const other = held.refs.flatMap((ref, i) => (ref.role !== undefined && names.has(canonical(ref)) && canonical(ref) !== canonical(shown[i]!) ? [{ ref, now: shown[i]! }] : []));
    const asked = this.state.steps.find((s) => s.stepId === stepId)?.status === "conflict";
    // The list as it is shown, which Edit Fillet sends with a new size: what the step recorded of its picks stays.
    if (current && !asked && canonical(sent.refs) === canonical(shown)) return run({ ...params, edges: step.params["edges"] });
    // Picks an edit has merged into one edge are shown as that edge each: sent back among others, it is meant once.
    const merged = new Set(shown.map((r) => canonical(r)).filter((k, i, all) => all.indexOf(k) !== i));
    if (merged.size && Array.isArray(params["edges"])) {
      const keys = sent.refs.map((r) => canonical(r));
      params = { ...params, edges: params["edges"].filter((_, i) => !merged.has(keys[i]!) || keys.indexOf(keys[i]!) === i) };
    }
    if (!current && !asked && !other.some(({ now }) => names.has(canonical(now)))) {
      const kept = other.flatMap(({ ref, now }) => (this.replayer.edgePlaceOf(this.state, ref) ? [`/params/edges: ${ref.role} of step ${ref.step} is the edge step ${stepId} recorded, now called ${now.role ?? now.index}; another edge has the name ${ref.role} now, and this amend did not take it (current_names: true reads the names as they are now)`] : []));
      const r = run(params);
      return r.ok && kept.length ? ok({ ...r.value, warnings: [...r.value.warnings, ...kept] }) : r;
    }
    const outer = this.edgesNow;
    this.edgesNow = stepId;
    this.folded = this.evaluatedView(this.folded);
    try {
      return run(params);
    } finally {
      this.edgesNow = outer;
      if (this.rawFolded !== null) this.folded = this.evaluatedView(this.rawFolded);
    }
  }

  /** A fillet's or a chamfer's `step` with its edges under the names they have now, each with how it lies now. */
  private withEdgesNow(step: FoldedStep): FoldedStep {
    const held = parseFilletEdges(step.params["edges"]);
    if (!held || held.all) return step;
    const edges = this.meantFilletRefs(step, held.refs), was = recordedPlaces(step.decided, held.refs.length);
    const places = edges.map((r, i) => this.replayer.edgePlaceOf(this.state, r) ?? placeFor(r, was[i]) ?? null);
    const { edges: _edges, [EDGE_PLACES]: _places, ...decided } = step.decided ?? {};
    void _edges, void _places;
    return { ...step, params: { ...step.params, edges }, decided: { ...decided, [EDGES_NOW]: true, ...(places.some((x) => x !== null) ? { [EDGE_PLACES]: places } : {}) } };
  }

  /** The name the body `maker` made has now, or had when a later step took it; `fallback` for a body no step records. A
   *  body its step makes no more (deleted, with its component or alone, failed, a cut now) whose name another body has is
   *  shown as gone, so the name means that other body. */
  private bodyNameNow(maker: unknown, fallback: unknown): string {
    if (typeof maker !== "string") return String(fallback);
    for (const [name, b] of this.state.bodies) if (b.maker === maker) return name;
    const usedUp = this.usedUpNames().get(maker);
    if (usedUp !== undefined) return usedUp;
    const made = this.folded.steps.find((x) => x.stepId === makerStep(maker) && !this.folded.retracted.has(x.stepId));
    let shown = made && typeof made.params["name"] === "string" ? made.params["name"] : String(fallback);
    // The body an edit finds by that name: one of the design, or one a later step used up.
    while (![undefined, maker].includes(this.bodyMaker(shown))) shown += GONE;
    return shown;
  }

  /** By its maker, the name of each body a later step used up or removed (not of one deleted with its component, whose name
   *  is free), in the order the steps used them up: it keeps the name, which may be one the design gave it and no step
   *  names. Read once per state. */
  private usedUpNames(): ReadonlyMap<string, string> {
    if (this.usedUpRead?.state !== this.state || this.usedUpRead.steps !== this.folded.steps) {
      const commands = new Map(this.folded.steps.map((x) => [x.stepId, x.command])), results = new Map(this.state.steps.map((r) => [r.stepId, r]));
      const names = new Map<string, string>();
      for (const [maker, by] of this.state.consumedBy) {
        const of = commands.get(by) === "component.delete" ? undefined : results.get(makerStep(maker));
        // A pattern makes several bodies: this one's name, not its step's first.
        const name = of?.stepId === maker ? of.bodyName : of && this.state.parts.get(of.stepId)?.find((p) => p.maker === maker)?.name;
        if (name !== undefined) names.set(maker, name);
      }
      this.usedUpRead = { state: this.state, steps: this.folded.steps, names };
    }
    return this.usedUpRead.names;
  }
  private usedUpRead: { readonly state: ReplayState; readonly steps: Folded["steps"]; readonly names: ReadonlyMap<string, string> } | null = null;

  /** The step that made the body a thicken or a mesh conversion recorded at step `at`: the maker it recorded beside it
   *  where that step changed several bodies (boundMaker), else the one of the body it left. */
  private readMaker(step: FoldedStep | FoldedRequirement, at: unknown): unknown {
    const maker = (step.decided as Record<string, unknown> | undefined)?.["maker"];
    return typeof maker === "string" ? maker : typeof at === "string" ? (this.state.makerOf.get(at) ?? at) : at;
  }

  /** `step` with the bodies it recorded under the names they have now. */
  private withNamesNow<S extends FoldedStep | FoldedRequirement>(step: S): S {
    // A thicken and a mesh conversion record the step they read the body at, which may have changed and not made it.
    const command = "command" in step ? step.command : null;
    const readAt = command === "surface.thicken" ? "bodies" : command === "mesh.convert" ? "body" : null;
    const params: Record<string, unknown> = { ...step.params };
    for (const k of BODY_KEYS) {
      const v = params[k], makers = k === "targets" && "command" in step ? recordedTargets(step) : (step.decided as Record<string, unknown> | undefined)?.[k];
      const now = (m: unknown, name: string) => this.bodyNameNow(k === readAt ? this.readMaker(step, m) : m, name);
      if (typeof v === "string") params[k] = now(makers, v);
      else if (Array.isArray(v)) params[k] = v.map((n: unknown, i) => (typeof n === "string" ? now(Array.isArray(makers) ? makers[i] : undefined, n) : n));
      else if (v !== null && typeof v === "object" && typeof (v as { body?: unknown }).body === "string") params[k] = { ...v, body: now(makers, (v as { body: string }).body) };
    }
    return { ...step, params };
  }

  /** What an amend that gives a recorded name says when another body has that name now: it keeps the body it recorded
   *  (`now`: the step as its bodies are called now), which the caller may not have meant. */
  private keptNames(step: FoldedStep | FoldedRequirement, now: FoldedStep | FoldedRequirement, params: Record<string, unknown>): string[] {
    const namesOf = (v: unknown): string[] => (Array.isArray(v) ? v : [v]).map((x: unknown) => String(x !== null && typeof x === "object" ? (x as { body?: unknown }).body : x));
    return BODY_KEYS.flatMap((k) => {
      if ((params[k] ?? null) === null || step.params[k] === undefined) return [];
      const sent = new Set(namesOf(params[k])), called = namesOf(now.params[k]);
      return namesOf(step.params[k]).flatMap((n, i) =>
        sent.has(n) && called[i] !== n && this.bodyMaker(n) !== undefined
          ? [`/params/${k}: ${n} is the body step ${step.stepId} recorded, now called ${called[i]!}; another body has the name ${n} now, and this amend did not take it (current_names: true reads the names as they are now)`]
          : [],
      );
    });
  }

  amend(stepId: string, params: Record<string, unknown>, meta: Meta, options: AmendOptions = {}): Result<OpResult> {
    const current = options.current_names === true;
    return this.mutate("amend", { stepId, params, ...(current ? { current_names: true } : {}) }, meta, () => this.withEdgeNames(stepId, params, current, (params) => this.withBodyNames(stepId, params, current, (params) => {
      const requirement = this.liveRequirement(stepId);
      if (requirement) return this.amendRequirement(commandOf(requirement.check), stepId, params, meta);
      const target = this.liveStep("amend", stepId);
      if (!target.ok) return target;
      const locked = this.ownedLock("amend", stepId);
      if (locked) return fail(locked);
      const ext = REGISTRY.get(target.value.command);
      // An import amended to another file is matched as a linked file's update is (decision 55): parts, placements, bodies
      // and faces found again keep their steps and the references into them. So is an amend of which bodies it takes
      // (body_index, flatten, up) once a matching wrote its maps: the builder takes only the bodies and parts they name.
      if (ext?.id === "file.insert_step" && params !== null && typeof params === "object" && !Array.isArray(params) && (params["path"] === undefined || typeof params["path"] === "string")) {
        const held = this.folded.steps.find((s) => s.stepId === stepId)!.params;
        const current = held["path"];
        // Values the matching reads (body_index, flatten, up) must be plain: an expression among them is rebuilt as X2 did.
        const plain = ["body_index", "flatten", "up"].every((k) => params[k] === undefined || params[k] === null || typeof params[k] !== "string" || k === "up") && ["undefined", "boolean"].includes(typeof (params["complex_unit_factors"] ?? undefined));
        // An older import given its real size (complex_unit_factors) once a matching wrote its maps: they know no parts where
        // its assembly could not be followed.
        const reselects = held["bodies"] !== undefined && (["body_index", "flatten", "up"].some((k) => params[k] !== undefined) || (params["complex_unit_factors"] === true && held["complex_unit_factors"] !== true));
        const file = typeof params["path"] === "string" ? params["path"] : current;
        if (plain && typeof file === "string" && (file !== current || reselects)) {
          const { path: _path, link, body_index, ...extra } = params;
          void _path;
          return this.linkUpdate("amend", [{ step: stepId, path: file, ...(link !== undefined ? { link: link as LinkRecord | null } : {}), ...(typeof body_index === "number" ? { body_index } : {}), ...(body_index === null ? { extra: { ...extra, body_index: null } } : Object.keys(extra).length ? { extra } : {}) }], meta, file === current);
        }
      }
      if (ext?.build) return this.rebuildExtension(ext, stepId, params, meta);
      if (isCanvasCommand(target.value.command)) return this.amendCanvas(target.value.command, stepId, params, meta);
      // A property step records what one call changed: a new call changes the properties (upstream has no amend of them).
      if (isMetadataCommand(target.value.command)) return fail(disabled("amend", `step ${stepId} (${target.value.command}) changed design properties, which an amend does not change`, "document.metadata.set or document.metadata.remove (or an undo of the step)"));
      // Upstream has no edit of a saved contact: saving the pair again replaces its reason.
      if (isContactCommand(target.value.command)) return fail(disabled("amend", `step ${stepId} (${target.value.command}) saved or removed an intended contact, which an amend does not change`, "assembly.intended_contact.add again (a pair saved again takes the new reason), assembly.intended_contact.remove, or an undo of the step"));
      if (isSectionStep(target.value.command)) return fail(disabled("amend", `step ${stepId} (${target.value.command}) changed the saved Section Analyses, which an amend does not change`, "inspect.section.save under the same name (it replaces the saved one), inspect.section.rename, inspect.section.delete, or an undo of the step"));
      // A look is given again, not edited (upstream has no edit of an assignment).
      if (isAppearanceStep(target.value.command)) return fail(disabled("amend", `step ${stepId} (${target.value.command}) gave or replaced looks, which an amend does not change`, "appearance.assign again (a later look wins), appearance.replace, or an undo of the step"));
      // So is a material, and what a body weighs with (materials.ts).
      if (isMaterialStep(target.value.command)) return fail(disabled("amend", `step ${stepId} (${target.value.command}) changed the design's materials or what counts in the mass, which an amend does not change`, "the command again (material.edit changes a material, a later material.assign wins), or an undo of the step"));
      if (NON_AMENDABLE_COMPONENT_COMMANDS.has(target.value.command)) {
        return fail(disabled("amend", `step ${stepId} (${target.value.command}) cannot be amended`, "undo or retract the step instead"));
      }
      // A parameter step records one call: a new call changes the parameters (upstream has no amend of them).
      if (isParameterCommand(target.value.command)) return fail(disabled("amend", `step ${stepId} (${target.value.command}) changed the design's parameters, which an amend does not change`, "another parameters.* call (or an undo of the step)"));
      // Expressions in the values sent are checked and tried as their numbers; the amend records their texts.
      const base = this.folded.steps.find((s) => s.stepId === stepId)!.params;
      // A rib's or a web's go in as its call records them first: a blank depth is no expression.
      const given = WALL_COMMANDS.has(target.value.command) ? this.wallAmend(params) : lowerDimensionWords(target.value.command, params);
      return this.expressed(target.value.command, given, meta, (params, meta) => {
        // A pipe's or a sweep's sketches named by their names are recorded by their step ids, as the op records them, and a
        // sweep's {sketch, curve} entry on `path_sketch` as the bare curve id.
        if ((target.value.command === "solid.pipe" || target.value.command === "solid.sweep") && params !== null && typeof params === "object" && !Array.isArray(params)) {
          const cur = this.folded.steps.find((s) => s.stepId === stepId)!.params;
          const next: Record<string, unknown> = { ...params };
          for (const k of ["sketch", "path_sketch"]) if (typeof next[k] === "string") next[k] = this.sketchByKey(next[k] as string) ?? next[k];
          const home = String(next["path_sketch"] ?? cur["path_sketch"]);
          // A bare curve id is a path of one, as solid.sweep records it.
          if (target.value.command === "solid.sweep" && typeof next["path"] === "string") next["path"] = [next["path"]];
          if (target.value.command === "solid.sweep" && Array.isArray(next["path"])) {
            next["path"] = next["path"].map((e: unknown) => {
              if (typeof e !== "object" || e === null || Array.isArray(e) || typeof (e as Record<string, unknown>)["sketch"] !== "string") return e;
              const o = e as Record<string, unknown>;
              const sketch = this.sketchByKey(o["sketch"] as string) ?? (o["sketch"] as string);
              return sketch === home ? o["curve"] : { ...o, sketch };
            });
          }
          params = next;
        }
        // A coil's sketch too.
        if (target.value.command === "solid.coil" && params !== null && typeof params === "object" && !Array.isArray(params) && typeof (params as Record<string, unknown>)["sketch"] === "string") {
          const named = (params as Record<string, unknown>)["sketch"] as string;
          params = { ...params, sketch: this.sketchByKey(named) ?? named };
        }
        // A basic solid's radius takes the place of its diameter, a box's centre that of its corner, and back.
        if (isPrimitive(target.value.command) && params !== null && typeof params === "object" && !Array.isArray(params)) params = primitiveAmend(target.value.command, base, params);
        if (NEW_BY_DEFAULT.has(target.value.command)) params = this.extrudeAmendName(stepId, params);
        if (target.value.command === "surface.fillet" || target.value.command === "surface.chamfer") params = this.cornerAmendName(stepId, params);
        if (target.value.command === "solid.shell") params = this.shellAmendParams(stepId, params);
        // Two picks of one face are one, as the pattern call takes them.
        if (isSolidPattern(target.value.command) && params !== null && typeof params === "object" && Array.isArray((params as Record<string, unknown>)["faces"])) {
          params = { ...params, faces: eachOnce((params as Record<string, unknown>)["faces"] as unknown[]) };
        }
        // Features are recorded by step id, as the pattern call records them.
        const features = isSolidPattern(target.value.command) && params !== null && typeof params === "object" && !Array.isArray(params) ? patternFeatures(params as Record<string, unknown>) : null;
        if (features) {
          const named = this.patternFeaturesNamed("amend", features, stepId);
          if (!named.ok) return named;
          params = { ...params, features: named.value };
        }
        // A full round's faces picked on the body as it is now, which the round itself or a later step names, are recorded as
        // the step before the round names them.
        if (params !== null && typeof params === "object" && isFullRound(target.value.command, { ...base, ...params }) && Array.isArray(params["faces"])) {
          params = { ...params, faces: params["faces"].map((f: unknown) => { const ref = parseFaceRef(f); return (ref && this.refBefore(ref, "faces", stepId)) ?? f; }) };
        }
        if (params !== null && typeof params === "object") params = withNamedAxis(target.value.command, params);
        const bad = this.amendError(target.value.command, stepId, params);
        if (bad) return fail(bad);
        if (target.value.command === "solid.split_body") return this.amendSplit(stepId, params, meta);
        // One body of a STEP file by itself: another file is read as a new step reads it (an import's own say how, and are
        // told by it).
        if (target.value.command === "file.import_body" && this.regenerating === null) params = this.withUnitsAmended(base, params);
        // A size said twice is kept once, as the call keeps it.
        const twice = isPrimitive(target.value.command) ? primitiveSaidTwice(target.value.command, { ...base, ...params }) : target.value.command === "solid.coil" ? coilSaidTwice({ ...base, ...params }) : [];
        if (twice.length) params = { ...params, ...Object.fromEntries(twice.map((k) => [k, null])) };
        // A surface tool's faces or edges are recorded by role, as the call records them.
        if (namesFaces(target.value.command, { ...base, ...params })) params = this.surfaceRefsByRole(target.value.command, stepId, params);
        // A revolve's axis edge or face and its To face too, checked as the call checks them.
        if (REVOLVES.has(target.value.command) && ("axis" in params || "to" in params)) {
          const sent: Record<string, unknown> = {};
          // The sketch too: it says whether a bare text is one of its lines or a construction axis.
          for (const k of ["sketch", "axis", "to"]) if (params[k] !== undefined && params[k] !== null) sent[k] = params[k];
          const refs = this.revolveRefs("amend", sent, this.stepComponentOf(stepId), target.value.command, stepId);
          if (!refs.ok) return refs;
          params = { ...params, ...refs.value };
        }
        // A move's edge or face to turn about, a mirror's face plane, as the call records them.
        if (MOTION_COMMANDS.has(target.value.command)) {
          const refs = this.motionRefsNamed("amend", target.value.command, params, stepId);
          if (!refs.ok) return refs;
          params = refs.value;
        }
        // What a ring turns about, as the call records it, and the copies it leaves out by their places.
        if (isSolidPattern(target.value.command)) {
          const refs = this.motionRefsNamed("amend", target.value.command, params, stepId);
          if (!refs.ok) return refs;
          params = this.patternAmended(target.value.command, this.folded.steps.find((s) => s.stepId === stepId)!, refs.value);
        }
        // What a construction plane is measured from, named and checked as the call does.
        if (isConstructCommand(target.value.command)) {
          // What is sent back as recorded stays: it may name what is gone, answered by a rebind.
          const sent = Object.fromEntries(Object.entries(params).filter(([k, v]) => canonical(v ?? null) !== canonical(base[k] ?? null)));
          const held = new Set(Object.values(base).flatMap((v) => (Array.isArray(v) ? v.map((x: unknown) => canonical(x)) : [])));
          const refs = this.constructRefs("amend", target.value.command, sent, this.stepComponentOf(stepId), stepId, held);
          if (!refs.ok) return refs;
          params = { ...params, ...refs.value };
        }
        // A new To object is recorded as the extrude records it (a point as the corner or face there), and must come before
        // the extrude: it reads the model as it stands at its place.
        if (target.value.command === "solid.extrude" && params["to"] !== undefined && params["to"] !== null) {
          const sketch = String(params["sketch"] ?? this.folded.steps.find((s) => s.stepId === stepId)!.params["sketch"]);
          const to = this.extrudeTo("amend", sketch, params["to"], stepId);
          if (!to.ok) return to;
          params = { ...params, to: to.value };
        }
        if (target.value.command === "solid.hole") {
          const cur = this.folded.steps.find((s) => s.stepId === stepId)!.params;
          const next: Record<string, unknown> = { ...params };
          if (typeof next["sketch"] === "string") next["sketch"] = this.sketchByKey(next["sketch"]) ?? next["sketch"];
          if (next["position"] !== undefined && next["position"] !== null) next["position"] = parseVec3Param(next["position"], false)!;
          if (next["direction"] !== undefined && next["direction"] !== null) next["direction"] = parseVec3Param(next["direction"], false)!;
          if (next["to"] !== undefined && next["to"] !== null) {
            const merged: Record<string, unknown> = { ...cur, ...next };
            for (const [k, v] of Object.entries(merged)) if (v === null) delete merged[k];
            const to = this.holeTo("amend", merged, next["to"], stepId);
            if (!to.ok) return to;
            next["to"] = to.value;
          }
          params = next;
        }
        const step = this.folded.steps.find((s) => s.stepId === stepId)!;
        // A new plane or flip moves the sketch: checked and tried as Redefine Sketch Plane does (a face before the sketch,
        // named by its role, and every step of the sketch still building there). An omitted flip keeps the recorded one.
        if (step.command === "sketch.create" && ("plane" in params || "flip" in params)) {
          // A sketch that stays on its construction plane keeps the reference as it is recorded, whatever answered it since.
          const plane = "plane" in params ? params["plane"] : planeRefOf(step.params["plane"]) ? undefined : step.params["plane"];
          const flip = "flip" in params ? (params["flip"] ?? false) : (step.params["flip"] ?? false);
          const { plane: _p, flip: _f, ...extra } = params;
          void _p, void _f;
          return this.replane("amend", stepId, plane, flip, extra, meta);
        }
        // Model operands and references picked by index are recorded by their roles, as the edit records them.
        const stepComp = this.stepComponentOf(stepId);
        const named = !isSketchEdit(step.command) ? ok(params) : isLinkCommand(step.command) ? this.namedRefs(step.command, params, stepComp) : this.namedOperands(step.command, params, stepComp);
        if (!named.ok) return named;
        params = named.value;
        const reference = referenceValueError(step, params);
        if (reference) return fail(reference);
        params = this.withoutShownCurves(step, params);
        // The two points of a distance in the other order are the same dimension, and stay in the order its record was made in.
        const own = step.command === "sketch.dimension" ? primaryOf(sketchDecision(step))?.kind : undefined;
        if (own && flipsWhenNegative(own) && "a" in own && Array.isArray(params["entities"]) && canonical([...params["entities"]].reverse()) === canonical(step.params["entities"])) params = { ...params, entities: step.params["entities"] };
        const kept = this.amendDecision(step, params);
        // A dimensioned shape's value edit keeps its roles in the order they were typed: the record pairs them by that order.
        const sent =
          step.command === "sketch.draw.dimensioned" && kept ? { ...params, dimensions: { ...(step.params["dimensions"] as object), ...(params["dimensions"] as object) } }
          : step.command === "sketch.toggle_driven" ? this.toggledValueOnAmend(step, params)
          : params;
        const entry = (decided: Decided | undefined, values: Record<string, unknown> = sent, at = this.stamp()): Entry => ({ kind: "amend", stepId, params: json(values), ...(decided ? { decided: json(decided) } : {}), intent: meta.intent, operationId: meta.operationId, at });
        // A sketch edit amended is tried first: refused when it would fail, as the edit itself would be, and otherwise it
        // records what the re-run decided (keeping the ids it gave).
        if (isSketchEdit(step.command)) {
          // A dimensioned shape's new typed values must solve, as the typed call checks each against a solve.
          const solves = step.command === "sketch.draw.dimensioned" && kept !== undefined;
          const tryOut = (e: Entry, start?: DimensionStart) => this.trial(step.command, () => this.appendEntry(e, meta, stepId), stepId, solves, String(step.params["sketch"]), start);
          if (step.command !== "sketch.dimension") {
            const tried = tryOut(entry(kept));
            return "error" in tried ? fail(tried.error) : this.appendEntry(entry(kept ?? tried.decided), meta, stepId);
          }
          // Its trials share one time: how many it takes shows nowhere in the design.
          const at = this.stamp();
          const amended = amendDimension(step, sent, {
            now: this.state.sketches.get(String(step.params["sketch"]))?.model,
            kept,
            fails: this.state.steps.find((s) => s.stepId === stepId)?.status === "failed",
            expression: typeof (this.rawFolded ?? this.folded).steps.find((s) => s.stepId === stepId)?.params["value"] === "string",
            tryOut: (values, decided, start) => tryOut(entry(decided, values, at), start),
          });
          return "error" in amended ? fail(amended.error) : this.appendEntry(entry(amended.decided, amended.params), meta, stepId);
        }
        // Other steps to take the bodies of are tried first, as they are when the step lands: they may leave nothing.
        const listKey = FEATURE_SELECTIONS[step.command]?.features;
        const relisted = listKey !== undefined && Array.isArray(params[listKey]) && canonical(params[listKey]) !== canonical(step.params[listKey] ?? null);
        if (relisted) {
          // Its own time, not the design's next: this trial lands nothing.
          const lost = this.unbuiltBy(stepId, () => this.appendEntry(entry(kept, undefined, new Date(0).toISOString()), meta, stepId));
          if (lost) return fail(badParams("amend", `/${listKey}`, `steps whose bodies can be made before this step (${lost})`, params[listKey]));
        }
        // Other bodies beside the steps too: without them those may be nothing.
        const bodiesKey = FEATURE_SELECTIONS[step.command]?.bodies;
        const unlisted = listKey !== undefined && listKey in params && featureIds(step.command, step.params) !== null;
        const retaken = relisted || unlisted || (((bodiesKey !== undefined && bodiesKey in params) || (step.command === "solid.combine" && "target" in params)) && featureIds(step.command, { ...step.params, ...params }) !== null);
        // An extrude that reads the model or leans its walls is tried first, as it is when it lands.
        if (step.command === "solid.extrude") {
          const merged: Record<string, unknown> = { ...step.params, ...params };
          for (const [k, v] of Object.entries(merged)) if (v === null) delete merged[k];
          if (extentTried(merged) || retaken) {
            const tried = this.trial(step.command, () => this.appendEntry(entry(kept), meta, stepId), stepId);
            if ("error" in tried) return fail(tried.error);
          }
        }
        if (retaken && (step.command === "solid.combine" || step.command === "solid.remove" || step.command === "solid.pipe" || step.command === "surface.thicken")) {
          // One time for the trial and the entry: the trial shows nowhere in the design.
          const e = entry(kept);
          const tried = this.trial(step.command, () => this.appendEntry(e, meta, stepId), stepId);
          return "error" in tried ? fail(tried.error) : this.appendEntry(e, meta, stepId);
        }
        // Tried first too: features that not every profile, path or body can take.
        if (step.command === "solid.emboss" || step.command === "solid.hole" || step.command === "solid.coil" || WALL_COMMANDS.has(step.command) || PRIMITIVES.has(step.command) || step.command === "solid.thread" || step.command === "solid.shell" || step.command === "solid.sweep" || step.command === "solid.pipe" || isFullRound(step.command, { ...step.params, ...params })) {
          const tried = this.trial(step.command, () => this.appendEntry(entry(kept), meta, stepId), stepId);
          if ("error" in tried) return fail(tried.error);
        }
        // A surface tool is tried first too, as it is when it lands: an amend it would refuse fresh is refused.
        if (REVOLVES.has(step.command) || SWEEPS.has(step.command) || LOFTS.has(step.command) || SURFACE_TOOLS.has(step.command) || MOTION_COMMANDS.has(step.command) || SOLID_PATTERNS.has(step.command)) {
          const tried = this.trial(step.command, () => this.appendEntry(entry(kept), meta, stepId), stepId);
          if ("error" in tried) return fail(tried.error);
        }
        // A construction plane, axis or point too; a plane records the face it is measured from when its axis alone says
        // (replay constructPlane).
        if (isConstructCommand(step.command)) {
          const tried = this.trial(step.command, () => this.appendEntry(entry(kept), meta, stepId), stepId);
          if ("error" in tried) return fail(tried.error);
          return this.appendEntry(entry(kept ?? tried.decided), meta, stepId);
        }
        return this.appendEntry(entry(kept), meta, stepId);
      }, stepId, base);
    })));
  }

  retract(stepId: string, meta: Meta, weaken?: { reason: string }): Result<OpResult> {
    return this.mutate("retract", weaken ? { stepId, weaken } : { stepId }, meta, () => {
      // Taking out a requirement that is not met is a weakening: refused without a reason, which the entry keeps.
      if (this.liveRequirement(stepId)) {
        const v = this.state.requirements.find((x) => x.step === stepId);
        const unmet = v !== undefined && v.status !== "pass" && v.status !== "inert";
        if (weaken !== undefined) {
          const f = weakenSchema.check(weaken, "/weaken");
          if (f) return fail(badParams("retract", f.pointer, f.expected, f.got));
        }
        const reason = typeof weaken?.reason === "string" ? weaken.reason.trim() : "";
        if (unmet && reason === "") return fail(badParams("retract", "/weaken", `{reason}: requirement ${stepId} is ${v.status} (${v.why ?? "not met"}); retracting it hides that, so say why`, undefined));
        return this.appendEntry({ kind: "retract", stepId, ...(reason ? { weaken: { reason, while: v?.status ?? "unknown" } } : {}), intent: meta.intent, operationId: meta.operationId, at: this.stamp() }, meta, stepId);
      }
      const target = this.liveStep("retract", stepId);
      if (!target.ok) return target;
      // Only a requirement's retract keeps a reason: one sent with another step would be dropped unsaid.
      if (weaken !== undefined) return fail(badParams("retract", "/weaken", `absent: weaken is for a retract of a requirement, and step ${stepId} is a ${target.value.command} step`, weaken));
      // A parameter step is taken back by another parameters.* call, which checks who reads the name (as amend refuses it):
      // a retract would skip parameters.delete's check, and a rename's rewritten values would read a name that is gone.
      if (isParameterCommand(target.value.command)) return fail(disabled("retract", `step ${stepId} (${target.value.command}) changed the design's parameters, which a retract does not take back`, "parameters.delete, a rename back with parameters.rename, another parameters.* call (or an undo of the step)"));
      const locked = this.ownedLock("retract", stepId);
      if (locked) return fail(locked);
      if (target.value.command === "solid.split_piece") {
        const split = String(this.folded.steps.find((s) => s.stepId === stepId)!.params["split"]);
        return fail(disabled("retract", `step ${stepId} holds a piece of the split ${split}, which goes with the split`, `solid.remove of the body, or a retract of ${split}`));
      }
      if (REGISTRY.get(target.value.command)?.build) return this.retractExtension(stepId, meta);
      if (target.value.command === "sketch.finish" && !this.retractingExtension) {
        // Reopening an earlier sketch while a later one exists would leave it neither open nor finished.
        const later = this.laterSketch(stepId);
        if (later) return fail(disabled("retract", `sketch ${later} comes after this finish on the path; retracting it would strand the earlier sketch`, `a retract or undo of sketch ${later} first`));
      }
      // Later steps keep what they recorded: a step on an entity this one made fails, a tie to it goes with it.
      return this.appendEntry({ kind: "retract", stepId, intent: meta.intent, operationId: meta.operationId, at: this.stamp() }, meta, stepId);
    });
  }

  resolve(key: string, choice: ResolutionChoice, meta: Meta): Result<OpResult> {
    return this.mutate("resolve", { conflictKey: key, choice }, meta, () => {
      const c = this.state.conflicts.find((x) => x.conflictKey === key);
      if (!c) return fail(badParams("resolve", "/conflictKey", `one of ${this.state.conflicts.map((x) => x.conflictKey).join(", ") || "(no open conflicts)"}`, key));
      const owner = this.folded.steps.find((s) => s.stepId === c.ownerStep);
      // A projection or a sketch on a face names faces, corners, bodies and sketch entities, not only edges.
      // An emboss's face is its one reference.
      const onFace = owner?.command === "solid.emboss" || owner?.command === "solid.engrave";
      // A look's references are faces (appearance.assign's `decided` faces).
      const onLook = owner !== undefined && isAppearanceStep(owner.command);
      // A canvas lies on its one face (a canvas.insert's plane, a decal's face), rebound as a look's face is.
      const onCanvas = owner?.command === "canvas.insert" || owner?.command === "canvas.decal";
      // An extrude's or hole's one reference is its To face or corner.
      const toObject = owner?.command === "solid.extrude" || owner?.command === "solid.hole" ? parseToObject(owner.params["to"]) : null;
      const onTo = toObject !== null && !("point" in toObject);
      // A surface tool names faces (an unstitch, a reverse, an offset) or edges (a patch).
      const revolveKind = owner && REVOLVES.has(owner.command) ? revolveRefList(owner.params).find((x) => x.ref.step === c.ref.step && x.ref.role === c.ref.role && x.ref.index === c.ref.index)?.kind : undefined;
      const motionKind = owner ? motionRefs(owner.command, owner.params).find((x) => x.ref.step === c.ref.step && x.ref.role === c.ref.role && x.ref.index === c.ref.index)?.kind : undefined;
      const splitKind = owner?.command === "solid.split_body" ? splitRefList(owner.params).find((x) => x.ref.step === c.ref.step && x.ref.role === c.ref.role && x.ref.index === c.ref.index)?.kind : undefined;
      // The construction axis or plane a body step turns about or mirrors in.
      const datumIn = owner ? bodyDatum(owner.command, owner.params) : null;
      const onDatum = datumIn && conflictKey(owner!.stepId, datumIn.ref) === conflictKey(owner!.stepId, c.ref) ? datumIn.key : undefined;
      const surfaceKind = onDatum ? undefined : revolveKind ?? motionKind ?? (splitKind === "face" ? splitKind : undefined) ?? (owner && namesFaces(owner.command, owner.params) ? (surfaceRefList(owner).find((x) => x.ref.step === c.ref.step && x.ref.role === c.ref.role && x.ref.index === c.ref.index)?.kind ?? (owner.command === "surface.patch" || owner.command === "surface.extend" ? "edge" : "face")) : undefined);
      const kind = onFace || onLook || onCanvas ? "face" : onTo ? ("face" in toObject ? "face" : "vertex") : onDatum ?? surfaceKind ?? splitKind ?? (owner ? referenceKind(owner, c.ref) : "edge");
      const bodyRef = kind === "body" || parseFilletEdges(owner?.params["edges"])?.all === true; // a body, or an {all: <step>} fillet
      if (!isRetractChoice(choice) && !isRebindChoice(choice, bodyRef)) {
        return fail(badParams("resolve", "/choice", bodyRef ? "{retract: true} or {rebind: {step}}" : "{retract: true} or {rebind: {step, role}} or {rebind: {step, index}}", choice));
      }
      let decided: ResolutionChoice | undefined;
      // A projection's references (an edge's too) and a sketch's face name geometry before the sketch; a fillet's edges may
      // be rebound to a later producer (guide §6).
      const ownerComp = owner ? this.stepComponentOf(owner.stepId) : this._activeComponent;
      if ("rebind" in choice && owner && ownerComp !== (owner.component ?? ROOT_COMPONENT)) {
        return fail(badParams("resolve", "/choice/rebind", "an unmoved step (retract the component.move_features that moved this step before rebinding its references)", choice.rebind));
      }
      const linked = owner !== undefined && (stepRefs(owner.command, owner.params) !== null || owner.command === "sketch.create" || isConstructCommand(owner.command) || splitKind === "plane" || onDatum !== undefined);
      if ("rebind" in choice && onFace) {
        // Checked as the emboss (or engrave) checks its face: a flat-or-not face of a step's body, the body its targets name.
        const targets = owner.params["targets"];
        const face = this.embossFace("resolve", owner.command as "solid.emboss" | "solid.engrave", choice.rebind, Array.isArray(targets) ? (targets as string[]) : undefined, keptMakers(targets, owner.decided?.["targets"]));
        if (!face.ok) return face;
        const order = this.folded.steps.map((s) => s.stepId);
        if (order.indexOf(face.value.step) > order.indexOf(owner.stepId)) return fail(badParams("resolve", "/choice/rebind", `a face of a body built before step ${owner.stepId}`, choice.rebind));
        if (canonical(face.value) !== canonical(choice.rebind)) decided = { rebind: face.value };
      } else if ("rebind" in choice && (onLook || onCanvas)) {
        // A face of a body the design has now, by its step and role, as a face look names it.
        const r = choice.rebind;
        const face = r.role !== undefined ? { step: r.step, role: r.role } : null;
        if (!face || ![...this.state.bodies.keys()].some((n) => "index" in this.replayer.faceIndexOn(this.state, n, face))) {
          return fail(badParams("resolve", "/choice/rebind", "a face of a body, as {step, role}", choice.rebind));
        }
      } else if ("rebind" in choice && onTo && owner) {
        // Checked as the extrude or hole checks its To object, built before the step.
        const to =
          owner.command === "solid.hole"
            ? this.holeTo("resolve", owner.params, { [kind]: choice.rebind }, owner.stepId, ownerComp)
            : this.extrudeTo("resolve", String(owner.params["sketch"]), { [kind]: choice.rebind }, owner.stepId);
        if (!to.ok) return to;
        const named = to.value[kind] as EntityRef;
        const placement = owner.command === "solid.extrude" ? toPickFrame(this.state, ownerComp, this.refComponent(named, kind === "face" ? "faces" : "vertices")) : null;
        if (placement || canonical(named) !== canonical(choice.rebind)) decided = { rebind: named, ...(placement ? { placement: tidyMat(placement) } : {}) };
      } else if ("rebind" in choice && surfaceKind && owner) {
        // Checked as the tool checks its own faces or edges, built before it; recorded by role.
        const named = this.surfaceRefs("resolve", "/choice/rebind", surfaceKind, [choice.rebind], motionKind ? this.refComponent(choice.rebind, motionKind === "face" ? "faces" : "edges") : ownerComp, true);
        if (!named.ok) return named;
        const to = named.value.refs[0]!;
        const order = this.folded.steps.map((s) => s.stepId);
        if (order.indexOf(to.step) >= order.indexOf(owner.stepId)) return fail(badParams("resolve", "/choice/rebind", `a ${surfaceKind} of a body built before step ${owner.stepId}`, choice.rebind));
        // A mirror's plane: the pick's placement too, as withFrames records it for the step.
        const placement = motionKind === "face" && owner.command === "solid.mirror" ? pickFrame(this.state, ownerComp, this.refComponent(to, "faces")) : null;
        if (placement || canonical(to) !== canonical(choice.rebind)) decided = { rebind: to, ...(placement ? { placement: tidyMat(placement) } : {}) };
      } else if ("rebind" in choice && linked) {
        const datum = isConstructCommand(owner.command) || splitKind === "plane" || onDatum !== undefined;
        const sketch = datum || owner.command === "sketch.create" ? owner.stepId : String(owner.params["sketch"]);
        const to = this.sketchNamed(kind, choice.rebind, ownerComp);
        // A plane's own reference may become a flat face, which it is then measured from.
        const as = kind === "plane" && to.role !== PLANE_ROLE ? "face" : kind;
        const refused = this.rebindError(as, to, sketch);
        if (refused) return fail(refused);
        const ofDatum = datumOfRole(to.role);
        const from = !datum ? ownerComp : ofDatum && as !== "face" ? this.datumStates(ofDatum).get(to.step)?.component : this.refComponent(to, as === "edge" ? "edges" : as === "vertex" ? "vertices" : "faces");
        if (from !== ownerComp) return fail(badParams("resolve", "/choice/rebind", splitKind ? "a plane or face in the component of the body it splits" : onDatum ? `${onDatum === "axis" ? "an axis" : "a plane or face"} of the step's own component` : `geometry in the construction ${datumKind(owner.command) ?? "plane"}'s own component`, choice.rebind));
        const named = this.namedRebind(as, to) ?? (to === choice.rebind ? undefined : to);
        if (named) decided = { rebind: named };
        // As one made on that face (constructPlane).
        if (owner.command === "construct.plane.offset" && kind === "plane" && as === "face") decided = { rebind: named ?? to, centred: true };
      } else if ("rebind" in choice) {
        const refused = this.edgeRefError("resolve", "/choice/rebind", choice.rebind, bodyRef) ?? this.otherBodyError(c, choice.rebind.step);
        if (refused) return fail(refused);
        // A rebind by index records the edge it means, as a fillet's own index picks do.
        const [role] = bodyRef ? [] : (edgeDecision([choice.rebind], (id) => this.edgesOf(id)) ?? []);
        // And how that edge lies, as a new fillet's or chamfer's does.
        const blended = !bodyRef && owner !== undefined && EDGE_BLENDS.has(owner.command) && !isFullRound(owner.command, owner.params);
        const place = blended ? this.replayer.edgePlaceOf(this.state, role ?? choice.rebind) : null;
        if (role || place) decided = { rebind: role ?? choice.rebind, ...(place ? { edge_place: place } : {}) };
      }
      // A rebind to an imported body records the files it was picked on, as an op's references do (src/ops/sources.ts).
      const sources = "rebind" in choice ? sourcesFor(decided ?? choice, this.sourceLookup(), []) : [];
      // A sketch keeps the placement its plane's or face's component had when it was picked (frames.ts): a rebind picks anew.
      if ("rebind" in choice && owner?.command === "sketch.create") {
        const rebind = decided && "rebind" in decided ? decided.rebind : choice.rebind;
        const placement = this.reboundPlacement(owner, rebind, ownerComp);
        if (placement !== undefined) decided = { rebind, placement };
      }
      const entryOf = (m: Meta): Entry => ({ kind: "resolution", conflictKey: key, choice: json(choice), ...(decided ? { decided: json(decided) } : {}), ...(sources.length ? { sources: json(sources) } : {}), intent: m.intent, operationId: m.operationId, at: this.stamp() });
      const entry = entryOf(meta);
      // A rebind of a projection or of a sketch's face is tried first, as Redefine Sketch Plane is: one the step cannot
      // build on (a curved face for a sketch, a source that projects to nothing) is refused, not logged as a failed step.
      // So is a fillet's or chamfer's to a body that is a surface where the step stands (a later step may close or open it).
      const fullRound = isFullRound(owner?.command ?? "", owner?.params);
      const blend = owner !== undefined && EDGE_BLENDS.has(owner.command) && !fullRound;
      if ("rebind" in choice && (linked || onFace || onTo || motionKind || blend || fullRound || splitKind || owner?.command === "solid.shell")) {
        const outer = this.draft;
        this.draft = { state: this.state };
        try {
          const r = this.appendEntry(entry, meta, c.ownerStep);
          if (!r.ok) return r;
          const after = this.draft.state.steps.find((x) => x.stepId === c.ownerStep);
          if (blend) {
            if (after?.error?.includes(OPEN_BODY)) return fail(badParams("resolve", "/choice/rebind", `an edge of a solid: where step ${owner.stepId} stands, ${OPEN_BODY}`, choice.rebind));
          } else if (after && after.status !== "ok" && after.status !== "conflict") return fail(sketchRefused("resolve", `rebound there, ${after.command} ${after.stepId} would ${after.status === "skipped" ? "be skipped" : "fail"}${after.error ? `: ${after.error}` : ""}`));
        } finally {
          this.draft = outer;
        }
      }
      // The outline of the face a sketch lies on asks the same question of the same face: it takes the sketch's answer, in
      // the same undo step. One it cannot take (a face whose outline the sketch cannot hold) stays an open conflict.
      const outline = owner?.command === "sketch.create" && "rebind" in choice ? this.faceOutline(owner.stepId) : null;
      if (outline) {
        return this.unitOrPreview(meta, (next) => {
          const before = this.state;
          const first = next();
          const answered = this.appendEntry(entryOf(first), first, c.ownerStep);
          // Its one reference may name the face otherwise than the sketch does (a sketch redefined onto the face a rebind gave).
          const same = this.state.conflicts.find((x) => x.ownerStep === outline);
          if (!answered.ok || !same) return answered.ok ? ok({ ...answered.value, operationId: meta.operationId }) : answered;
          const follows = this.resolve(same.conflictKey, choice, next());
          if (!follows.ok) return ok({ ...answered.value, operationId: meta.operationId });
          // What the two answers changed together: a body built on the outline comes back with the second one only.
          const { revision, head, warnings } = follows.value;
          const { changed: _changed, notices: _notices, ...reply } = answered.value;
          void _changed, void _notices;
          return ok({ ...reply, revision, head, warnings, ...this.unitBodies(before), ...this.changeReport(before, this.state, entry), operationId: meta.operationId });
        });
      }
      return this.appendEntry(entry, meta, c.ownerStep);
    });
  }

  undo(meta: Meta): Result<OpResult> {
    return this.mutate("edit.undo", {}, meta, () => {
      // The section on show has undo steps of its own, between the log's (sectionHistory.ts).
      if (this.section.nextUndo(this.log)) {
        if (!this.draft) this.section.undo(this.log);
        return this.sectionResult(meta);
      }
      const from = this.log.head;
      if (from < 0) return fail(disabled("edit.undo", "nothing to undo", "any mutation"));
      const unit = this.log.unitAt(from);
      const r = this.appendEntry({ kind: "head", to: this.log.previousOnPath(), intent: meta.intent, operationId: meta.operationId, at: this.stamp() }, meta, "");
      if (r.ok && !this.draft) this.section.logUndone(from, this.log.head, unit);
      return r;
    });
  }

  redo(meta: Meta): Result<OpResult> {
    return this.mutate("edit.redo", {}, meta, () => {
      if (this.section.nextRedo(this.log)) {
        if (!this.draft) this.section.redo(this.log);
        return this.sectionResult(meta);
      }
      // Read from the log's head entries, so a loaded document redoes what the saved one could.
      const to = this.section.mayRedoLog(this.log) ? this.log.redoTarget() : undefined;
      if (to === undefined) return fail(disabled("edit.redo", "nothing to redo, or something was appended since", "edit.undo"));
      const r = this.appendEntry({ kind: "head", to, intent: meta.intent, operationId: meta.operationId, at: this.stamp() }, meta, "");
      if (r.ok && !this.draft) this.section.logRedone(to);
      return r;
    });
  }

  /** The log's revision, without the copy getState makes. */
  get revision(): number {
    return this.log.revision;
  }

  /** How often the sketch solver crashed since it was loaded, whatever sketch it was. */
  get solverCrashes(): number {
    return this.solver.crash?.count ?? 0;
  }

  /** Active component id (session state; `"root"` for the design itself). */
  get activeComponent(): string {
    return this._activeComponent;
  }

  /** The active placement (component.activate `occurrence`/`path`), occurrence ids from the design down; empty when
   *  none was chosen or it no longer places the active component (an undo, a reparent, a delete). */
  get activePath(): readonly string[] {
    const path = this._activePath;
    if (!path.length || this._activeComponent === ROOT_COMPONENT) return [];
    const hit = (this.instancesOf(this.state).get(this._activeComponent) ?? []).some((i) => samePath(i.path, path));
    return hit ? path : [];
  }

  /** The placement chosen last as it was given, also while another session's component is the active one. */
  get chosenPath(): readonly string[] {
    return this._activePath;
  }

  /** Sets the session active component (falls back to root when `comp` does not exist, or is virtual: another session may
   *  have made it virtual since this one activated it). */
  setActiveComponent(comp: string): void {
    this._activeComponent = this.activatable(comp) ? comp : ROOT_COMPONENT;
  }

  /** `comp` can be the active component: the root, or a component on the path that is not virtual. */
  private activatable(comp: string): boolean {
    if (comp === ROOT_COMPONENT) return true;
    const c = this.state.components.get(comp);
    return c !== undefined && !isVirtual(c.metadata);
  }

  static {
    replayStateOf = (ops) => ops.state;
    foldedOf = (ops) => ops.folded;
  }

  getState(): State {
    const intents = new Map(this.folded.steps.map((s) => [s.stepId, s.intent]));
    const comps: ComponentView[] = [...this.state.components.values()].map(componentView);
    const under = this.planesUnderSketch();
    return {
      revision: this.log.revision,
      head: this.log.head,
      // Copies: a caller that edits what it read must not reach the memo's topology or the log.
      steps: this.state.steps.map((s) => {
        const comp = this.state.stepComponent.get(s.stepId);
        return { ...structuredClone(s), intent: intents.get(s.stepId) ?? "", ...(comp && comp !== ROOT_COMPONENT ? { component: comp } : {}) };
      }),
      bodies: [...this.state.bodies].map(([name, b]) => ({
        name,
        step: b.step,
        measures: structuredClone(this.replayer.measure(b.body)),
        ...(b.component !== ROOT_COMPONENT ? { component: b.component } : {}),
      })),
      conflicts: structuredClone([...this.state.conflicts]),
      activeSketch: this.state.openSketch,
      ...(under.length ? { sketchPlanes: under } : {}),
      canvases: this.canvases(),
      ...(this.state.planes.size ? { planes: this.planes() } : {}),
      ...(this.state.axes.size ? { axes: this.axes() } : {}),
      ...(this.state.points.size ? { points: this.points() } : {}),
      ...(Object.keys(this.state.metadata).length ? { metadata: structuredClone(this.state.metadata) } : {}),
      ...(this.state.requirements.length ? { requirements: requirementCounts(this.state.requirements), requirement_rows: this.state.requirements.map(requirementRow) } : {}),
      ...(this.section.state.planes.length ? { section: { planes: planeRows(this.section.state.planes), hatch: this.section.state.hatch, folder: this.section.state.folder } } : {}),
      ...(this.state.savedSections.length ? { savedSections: structuredClone([...this.state.savedSections]) } : {}),
      ...(this.state.threads.length ? { threads: structuredClone([...this.state.threads]) } : {}),
      ...(comps.length ? { components: comps } : {}),
      ...(this._activeComponent !== ROOT_COMPONENT ? { activeComponent: this._activeComponent } : {}),
      ...(this.state.occurrences.size ? { occurrences: occurrenceViews(this.state.occurrences, (c) => this.componentNameOf(c)), instances: Object.fromEntries([...this.instancesOf(this.state)].filter(([c]) => c !== ROOT_COMPONENT).map(([c, list]) => [c, list.map((i) => ({ path: [...i.path], world: [...i.world] }))])) } : {}),
      ...(this.activePath.length ? { activePath: [...this.activePath] } : {}),
      ...(this.state.rootName !== DEFAULT_ROOT_NAME ? { rootName: this.state.rootName } : {}),
    };
  }

  getOperation(operationId: string): OperationStatus {
    const c = this.committed.get(operationId);
    if (c) return { status: "committed", revision: c.result.revision, result: structuredClone(c.result) };
    const landed = this.log.findOperation(operationId);
    return landed ? { status: "committed", revision: landed.revision } : { status: "unknown" };
  }

  listCommands(): readonly { id: string; method: string; toolName: string }[] {
    return COMMANDS.map((c) => ({ ...c }));
  }

  /** The log's entries appended after revision `since` (default 0: all), oldest first, at most `limit` (default and
   *  cap MAX_HISTORY; past it, the latest are listed and the rest counted in `omitted`). Undone entries are listed too,
   *  off the path. */
  history(since = 0, limit = MAX_HISTORY): { revision: number; head: number; entries: HistoryLine[]; omitted: number } {
    const n = Math.max(1, Math.min(MAX_HISTORY, Number.isInteger(limit) ? limit : MAX_HISTORY));
    const after = this.log.since(Number.isInteger(since) ? since : 0);
    const shown = after.slice(-n);
    const onPath = new Set(this.log.path().map((e) => e.index));
    const entries = shown.map((e): HistoryLine => {
      const x = e.entry;
      return {
        ...historyEntry(e),
        index: e.index,
        at: x.at,
        operationId: x.operationId,
        onPath: x.kind === "head" ? false : onPath.has(e.index),
        ...(x.unit !== undefined ? { unit: x.unit } : {}),
        ...(x.kind === "op" && x.owner !== undefined ? { owner: x.owner, local: x.local! } : {}),
      };
    });
    return { revision: this.log.revision, head: this.log.head, entries, omitted: after.length - shown.length };
  }

  /** What Undo and Redo would change next, for the app bar's tooltips (upstream a9de4af40e names the next step). */
  nextUndoRedo(): { readonly undo: HistoryStepView | null; readonly redo: HistoryStepView | null } {
    const all = this.log.all();
    const commandOf = (stepId: string): string | null => {
      for (const e of all) {
        if (e.entry.kind === "op" && e.entry.stepId === stepId) return e.entry.command;
        if (e.entry.kind === "requirement" && e.entry.stepId === stepId) return requirementCommand(e.entry.check);
      }
      return null;
    };
    const view = (i: number | undefined): HistoryStepView | null => {
      const x = i === undefined || i < 0 ? undefined : all[i]?.entry;
      if (!x || x.kind === "head") return null;
      if (x.kind === "op") return { kind: "op", command: x.command, intent: x.intent };
      // A requirement is a step of its own: named by the call that made it, as an op is.
      if (x.kind === "requirement") return { kind: "op", command: requirementCommand(x.check), intent: x.intent };
      if (x.kind === "resolution") return { kind: "resolution", command: null, intent: x.intent };
      return { kind: x.kind, command: commandOf(x.stepId), intent: x.intent };
    };
    const ofSection = (s: SectionStepView | null): HistoryStepView | null => s && { kind: "op", command: s.command, intent: s.intent };
    return {
      undo: ofSection(this.section.nextUndo(this.log)) ?? view(this.log.head),
      redo: ofSection(this.section.nextRedo(this.log)) ?? (this.section.mayRedoLog(this.log) ? view(this.log.redoTarget()) : null),
    };
  }

  /** The log itself, for tests. */
  entries(): readonly LogEntry[] {
    return structuredClone([...this.log.all()]);
  }

  /** The steps on the path with their current params (amendments applied), for a UI's timeline and edit dialogs; `picks`,
   *  what an extrude's or fillet's picks mean: the regions its index picks or its default recorded, the edges a fillet's
   *  picks recorded or a rebind answering them names, by their names now (what the step builds, which the current index
   *  order may no longer give); `nested`, an extrude that recorded the default rule (an older one that recorded nothing takes every profile).
   *  A surface extrude's or engrave's `curves` are the list as later cuts left them (StepResult.followed), as upstream's
   *  stored list is rewritten at a cut: sent back in an amend, they change nothing (splitsSeen). `threaded`, where the
   *  wall of a solid.thread lay when it was threaded: a later step may have moved it; `turned`, a box or torus Paste New
   *  brought into a component placed turned: its own axes are not the component's; `shelled`, the
   *  body a solid.shell hollows, by its name now and its maker, and the step that names its faces as the shell met them,
   *  `prefixed` as StepResult.shelled says. */
  foldedSteps(): readonly { stepId: string; command: string; params: Record<string, unknown>; intent: string; retracted: boolean; component?: string; owner?: string; picks?: unknown[]; nested?: true; flatCorners?: true; bodyNames?: { target?: string; tools?: string[]; targets?: string[]; bodies?: string[] }; bodyMakers?: Record<string, string>; threaded?: { axis_point: Vec3; axis: Vec3 }; turned?: true; shelled?: { body: string; maker: string; before: string; prefixed: readonly string[] } }[] {
    const renamed = new Map(this.state.steps.flatMap((s) => (s.edges ? [[s.stepId, structuredClone([...s.edges]) as unknown[]] as const] : [])));
    return this.folded.steps.map((s) => {
      const makers = new Map<string, string>();
      const nameOf = (maker: unknown, fallback: unknown): string => {
        const name = this.bodyNameNow(maker, fallback);
        if (typeof maker === "string") makers.set(name, maker);
        return name;
      };
      const picks = renamed.get(s.stepId) ?? recordedPicks(s, this.folded.resolutions);
      const nested = (s.command === "solid.extrude" || s.command === "solid.emboss" || s.command === "solid.revolve" || s.command === "solid.sweep" || s.command === "solid.coil") && s.decided?.["profiles"] === NESTED;
      const flatCorners = s.command === "solid.chamfer" && s.params["corner"] === undefined && s.decided?.["corner"] === undefined;
      let bodyNames: { target?: string; tools?: string[]; targets?: string[]; bodies?: string[] } | undefined;
      if (s.command === "solid.combine") {
        const target = nameOf(s.decided?.["target"], s.params["target"]);
        const tools = Array.isArray(s.params["tools"])
          ? s.params["tools"].map((t, i) => nameOf(Array.isArray(s.decided?.["tools"]) ? s.decided["tools"][i] : undefined, t))
          : [];
        bodyNames = { target, tools };
      } else if ((s.command === "solid.remove" || MOTION_COMMANDS.has(s.command) || SOLID_PATTERNS.has(s.command)) && Array.isArray(s.params["bodies"])) {
        // The bodies it removes, moves or mirrors, by the makers it recorded: a body renamed since it landed shows its name now.
        bodyNames = { bodies: s.params["bodies"].map((b, i) => nameOf(Array.isArray(s.decided?.["bodies"]) ? s.decided["bodies"][i] : undefined, b)) };
      } else if ((NEW_BY_DEFAULT.has(s.command) || s.command === "solid.emboss" || s.command === "solid.engrave" || s.command === "solid.hole") && Array.isArray(s.params["targets"])) {
        const targets = s.params["targets"].map((t, i) => nameOf((recordedTargets(s) as unknown[] | undefined)?.[i], t));
        // An edit may have named one body by its old and its new name.
        bodyNames = { targets: [...new Set(targets)] };
      }
      if (s.command === "surface.thicken" && Array.isArray(s.params["bodies"])) {
        // The surface it thickens, by the step it bound (replay thickenBinding; that step's body's maker names it now).
        const maker = this.readMaker(s, Array.isArray(s.decided?.["bodies"]) ? s.decided["bodies"][0] : undefined);
        bodyNames = { ...bodyNames, bodies: s.params["bodies"].map((b, i) => (i === 0 ? nameOf(maker, b) : String(b))) };
      }
      // A stitch's bodies, and an unstitch's or a reverse's body (as its target), by the makers they recorded.
      if (s.command === "surface.stitch" && Array.isArray(s.params["bodies"])) {
        bodyNames = { bodies: s.params["bodies"].map((b, i) => nameOf(Array.isArray(s.decided?.["bodies"]) ? s.decided["bodies"][i] : undefined, b)) };
      }
      if ((s.command === "surface.unstitch" || s.command === "surface.reverse_normal" || s.command === "surface.fair" || s.command === "surface.trim" || s.command === "solid.shell") && typeof s.params["body"] === "string") {
        bodyNames = { target: nameOf(s.decided?.["body"], s.params["body"]) };
        if (s.command === "surface.trim" && typeof s.params["with"] === "string") bodyNames = { ...bodyNames, tools: [nameOf(s.decided?.["with"], s.params["with"])] };
      }
      // A split's body and the whole bodies it cuts with.
      if (s.command === "solid.split_body" && typeof s.params["body"] === "string") {
        const tool = trimTool(s.params["tool"]), more = Array.isArray(s.params["tool_bodies"]) ? s.params["tool_bodies"] : [], makers = Array.isArray(s.decided?.["tool_bodies"]) ? s.decided["tool_bodies"] : [];
        bodyNames = { target: nameOf(s.decided?.["body"], s.params["body"]), ...(tool && "body" in tool ? { tools: [nameOf(s.decided?.["tool"], tool.body), ...more.map((n, i) => nameOf(makers[i], n))] } : {}) };
      }
      // A match's body (its target) and the body it meets.
      if (s.command === "surface.match" && typeof s.params["body"] === "string" && typeof s.params["target"] === "string") {
        bodyNames = { target: nameOf(s.decided?.["body"], s.params["body"]), tools: [nameOf(s.decided?.["target"], s.params["target"])] };
      }
      // A surface extrude's or engrave's curves, or a pipe's or sweep's path, as later cuts left them, as upstream's list
      // rewritten at a cut.
      const res = this.state.steps.find((r) => r.stepId === s.stepId);
      const followed = res?.followed;
      const listKey = s.command === "solid.pipe" || s.command === "solid.sweep" ? "path" : "curves";
      const params = followed ? { ...structuredClone(s.params), [listKey]: [...followed] } : structuredClone(s.params);
      const thread = s.command === "solid.thread" ? res?.threads?.[0] : undefined;
      const comp = this.state.stepComponent.get(s.stepId) ?? s.component;
      const retracted = this.folded.retracted.has(s.stepId) || this.state.deletedSteps.has(s.stepId) || res?.status === "retracted";
      return { stepId: s.stepId, command: s.command, params, intent: s.intent, retracted, ...(comp && comp !== ROOT_COMPONENT ? { component: comp } : {}), ...(s.owner !== undefined ? { owner: s.owner } : {}), ...(picks ? { picks: structuredClone(picks) } : {}), ...(nested ? { nested: true as const } : {}), ...(flatCorners ? { flatCorners: true as const } : {}), ...(bodyNames ? { bodyNames } : {}), ...(makers.size ? { bodyMakers: Object.fromEntries(makers) } : {}), ...(thread ? { threaded: { axis_point: [...thread.axis_point], axis: [...thread.axis] } } : {}), ...(isPrimitive(s.command) && turnOf(s.decided) ? { turned: true as const } : {}), ...(res?.shelled ? { shelled: { body: this.bodyNameNow(res.shelled.maker, ""), ...res.shelled } } : {}) };
    });
  }

  /** The bodies a later step used up (a combine's tool), under the names an edit of a step before it finds them by. */
  usedUpBodies(): { readonly name: string; readonly maker: string }[] {
    return [...this.state.consumedBy.keys()].map((maker) => ({ name: this.bodyNameNow(maker, ""), maker })).filter((b) => this.bodyMaker(b.name) === b.maker);
  }

  /** What the kernel measured of a body as it was built. */
  measuresOf(body: Body): Measures {
    return this.replayer.measure(body);
  }

  /** How far in mm a body's display mesh may lie from it (Replayer.displayTolerance). */
  displayTolerance(body: Body): number {
    return this.replayer.displayTolerance(body);
  }

  /** The bodies as built, for a UI runtime to tessellate (not an agent tool: a Body is opaque). */
  displayBodies(): readonly DisplayBody[] {
    return displayBodiesOf(this.state, this.replayer);
  }

  /** Where each component's bodies and sketches are drawn (step A1; DisplayPlacements). */
  displayPlacements(state: ReplayState = this.state): DisplayPlacements {
    const instances = this.instancesOf(state);
    const bodies = new Map<string, Mat34[]>();
    const sketches = new Map<string, Mat34>();
    const first = new Map<string, Mat34>();
    const active = this.activePath;
    for (const [c, list] of instances) {
      if (c === ROOT_COMPONENT || !list.length) continue;
      bodies.set(c, list.map((i) => i.world));
      first.set(c, componentWorld(state.occurrences, c));
      const at = c === this._activeComponent && active.length ? list.find((i) => samePath(i.path, active)) : undefined;
      sketches.set(c, (at ?? list[0]!).world);
    }
    return { bodies, sketches, first };
  }

  /** The sketches on the path, for a UI runtime to draw. */
  sketches(): readonly SketchView[] {
    return sketchesOf(this.state, this.replayer);
  }

  /**
   * A live preview (docs/solidcraft-porting-guide.md §11): `run` calls one mutation (a typed op or amend) with the
   * meta it is given; the mutation is checked as usual but lands on a copy of the log, so it is never an entry and
   * the document, its revision and its committed results stay as they were.
   */
  preview(run: (meta: Meta) => Result<OpResult>): Result<Preview> {
    const meta: Meta = { intent: "preview", expected_revision: this.log.revision, operationId: `~preview-${++this.previews}` };
    const active = this._activeComponent;
    this.draft = { state: this.state };
    this.previewing = true;
    try {
      const r = run(meta);
      if (!r.ok) return r;
      const { state } = this.draft;
      const meets = r.value.created_bodies.flatMap((n) => {
        const body = state.bodies.get(n)?.body;
        const m = body ? this.replayer.meetsMirrorSource(body) : null;
        return m === null ? [] : [m];
      });
      const built = new Set(this.state.steps.flatMap((s) => (s.status === "ok" ? [s.stepId] : [])));
      const broken = state.steps.flatMap((s) => (s.status === "failed" && built.has(s.stepId) && s.stepId !== r.value.feature ? [{ feature: s.stepId, error: s.error ?? "failed" }] : []));
      return ok({ ...(meets.length ? { mirrorMeets: meets.includes(true) } : {}), ...(broken.length ? { broken } : {}), result: r.value, bodies: displayBodiesOf(this.draft.state, this.replayer), sketches: sketchesOf(this.draft.state, this.replayer, false), planes: this.planesOf(this.draft.state), ...this.linesAndPointsOf(this.draft.state), placements: this.displayPlacements(this.draft.state) });
    } finally {
      this._activeComponent = active;
      this.draft = null;
      this.previewing = false;
    }
  }

  /** A typed sketch edit: checked, then tried on a copy of the log; an edit the sketch cannot take is refused rather
   *  than landed as a failed step. The real append records what the trial decided and reuses its step id, so it hits
   *  the trial's memo entry. */
  private editOp<C extends SketchEditCommand>(command: C): (params: SketchEditParams[C], meta: Meta) => Result<OpResult> {
    return (params, meta) =>
      this.mutate(command, params, meta, () => this.expressed(command, lowerDimensionWords(command, params), meta, (params, meta) => {
        const bad = paramsError(command, params) ?? dimensionWordError(command, command, params as Record<string, unknown>);
        if (bad) return fail(bad);
        const sketch = this.editedSketch(command, (params as { sketch?: string }).sketch);
        if (!sketch.ok) return sketch;
        const sk = this.state.sketches.get(sketch.value);
        const skComp = sk?.component ?? this._activeComponent;
        const model = sk?.model;
        // Upstream in_sketch_3d: the 3D drawing commands are not available in a sketch with 3D off.
        if (DRAWS_3D.has(command) && model && !isThreeD(model)) return fail(disabled(command, NEEDS_3D, "sketch.options {sketch_3d: true}"));
        const given = { ...(params as Record<string, unknown>), sketch: sketch.value };
        const toggled = model ? frozenToggle(command, given, model) : given;
        const named = isLinkCommand(command) ? this.namedRefs(command, toggled, skComp) : this.namedOperands(command, toggled, skComp);
        if (!named.ok) return named;
        const p = named.value;
        const elsewhere = model ? this.ofAnotherSketch(command, p, sketch.value, model) : null;
        if (elsewhere) return fail(sketchRefused(command, elsewhere));
        const stepId = this.mintStep();
        const tried = this.trial(command, () => this.appendOp(command, p, meta, stepId, undefined, skComp), stepId, false, sketch.value);
        if ("error" in tried) return fail(tried.error);
        return this.appendOp(command, p, meta, stepId, tried.decided, skComp);
      }));
  }

  /** sketch.toggle_driven: of the open sketch, as any sketch edit. With no sketch open, `sketch` may name a finished one: it
   *  is opened, its dimension changed and the sketch finished as one unit, one undo (upstream's parameters.change takes a
   *  dimension of any sketch, open or not). Every later step rebuilds from it, as after an Edit Sketch. */
  private toggleDriven(): (params: SketchEditParams["sketch.toggle_driven"], meta: Meta) => Result<OpResult> {
    const edit = this.editOp("sketch.toggle_driven");
    return (params, meta) => {
      const named = params !== null && typeof params === "object" && !this.state.openSketch && typeof params.sketch === "string" ? this.sketchByKey(params.sketch) : null;
      if (!named || !this.state.sketches.get(named)?.closed) return edit(params, meta);
      return this.mutate("sketch.toggle_driven", params, meta, () =>
        this.unitOrPreview(meta, (next) => {
          const opened = this.sketch.edit({ sketch: named }, next());
          if (!opened.ok) return opened;
          const set = edit({ ...params, sketch: named }, next());
          if (!set.ok) return set;
          const done = this.sketch.finish({}, next());
          return done.ok ? ok({ ...set.value, ...done.value, feature: set.value.feature, operationId: meta.operationId }) : done;
        }));
    };
  }

  /** Why an Offset or MidPoint names a curve or point the edited sketch does not have but another sketch does, naming at
   *  most three of those (upstream unknown_curve_error, midpoint_ids_known). Null where no other sketch has it either: the
   *  edit's own refusal names it then. */
  private ofAnotherSketch(command: SketchEditCommand, p: Record<string, unknown>, sketch: string, model: SketchModel): string | null {
    const offset = command === "sketch.offset";
    if (!offset && command !== "sketch.constraint.midpoint") return null;
    const has = (m: SketchModel, id: string) => m.curves.some((c) => c.id === id) || (!offset && resolvePoint(m, id) !== null);
    const ids = (offset ? (Array.isArray(p["curves"]) ? p["curves"] : []) : [p["a"], p["b"], p["point"], p["line"]]).filter((x): x is string => typeof x === "string");
    const id = ids.find((x) => !has(model, x));
    if (id === undefined) return null;
    const owners = [...this.state.sketches].flatMap(([step, s], i) => (step !== sketch && has(s.model, id) ? [this.sketchTitle(step, i)] : []));
    if (!owners.length) return null;
    const named = owners.slice(0, 3).map((n) => `\`${n}\``).join(", ");
    const where = owners.length === 1 ? `belongs to ${named}` : `found in ${named}`;
    return offset
      ? `unknown curve \`${id}\` in the sketch being edited (${where}; edit that sketch or project the curve first)`
      : `unknown sketch point or curve \`${id}\`: it is not in the sketch being edited (${where}; project the curve first)`;
  }

  /** A sketch's name, or for one that has none the number it goes by among the sketches (from 0: `index`). */
  private sketchTitle(id: string, index: number): string {
    const name = this.folded.steps.find((s) => s.stepId === id)?.params["name"];
    return typeof name === "string" ? name : `Sketch${index + 1}`;
  }

  /**
   * A drawing insert (upstream sketch_import.rs insert): into the open sketch, or the sketch `sketch` names, as any sketch
   * edit; with no sketch open and none named, into a new sketch on `plane` (default XY, any plane sketch.create takes)
   * called `name`, and the reply's `created_sketch` names it. The new sketch is an ordinary sketch.create step and the
   * insert an ordinary sketch edit on it, logged as one unit: one undo takes both back, a refused insert leaves no empty
   * sketch, and replay and amend treat each as the step it is (canvas.to_sketch makes its sketch the same way). With a
   * sketch open, `plane` and `name` are left out of the step, as upstream ignores them there; one that could be no plane
   * or no name is refused all the same (upstream leaves both unchecked there).
   */
  private insertDrawing<C extends InsertDrawingCommand>(command: C): (params: SketchEditParams[C], meta: Meta) => Result<OpResult> {
    const edit = this.editOp(command);
    return (params, meta) => {
      const p = params as unknown as Record<string, unknown>;
      if (p === null || typeof p !== "object" || Array.isArray(p)) return edit(params, meta);
      if (this.state.openSketch || (p["sketch"] !== undefined && p["sketch"] !== null)) {
        const step = parseFacePlane(p["plane"])?.step ?? "";
        const bad = newSketchError(command, p) ?? (step.length > MAX_ID_CHARS ? badParams(command, "/plane/face/step", `a step id of at most ${MAX_ID_CHARS} characters`, brief(step)) : null);
        if (bad) return this.mutate(command, params, meta, () => fail(bad));
        const { plane: _plane, name: _name, ...rest } = p;
        void _plane, void _name;
        return edit(rest as never, meta);
      }
      return this.mutate(command, params, meta, () => {
        const bad = paramsError(command, params);
        if (bad) return fail(bad);
        if (this.draft) return fail(disabled(command, "a preview shows one step, and with no sketch open the insert makes a sketch of its own", `sketch.create first, then ${command}`));
        const { plane, name, ...rest } = p;
        return this.inUnit(meta, (next) => {
          const made = this.sketch.create({ plane: plane ?? "XY", ...(name !== undefined && name !== null ? { name: name as string } : {}) }, next());
          if (!made.ok) return made;
          const sketch = made.value.feature;
          const r = edit({ ...rest, sketch } as never, next());
          if (!r.ok) return r;
          return ok({ ...r.value, created_sketch: sketch, operationId: meta.operationId });
        });
      });
    };
  }

  /** Runs `append` on a copy of the log: the refusal when the sketch edit it lands would fail (or, with `solves`, when its
   *  solve aborted), or what the replay decided for `stepId` (for the real append to record) and `sketch` as it stands then.
   *  An amended dimension's free side starts from `start` there. */
  private trial(command: string, append: () => Result<OpResult>, stepId: string, solves = false, sketch?: string, start?: DimensionStart): Tried {
    const outer = this.draft;
    // A body step of a design saved before the refusal, which holds what it refuses already, may still be edited
    // (upstream refuse_emboss_apart).
    const held = !isSketchEdit(command) && this.state.steps.find((s) => s.stepId === stepId)?.landRefusal !== undefined;
    this.draft = { state: this.state, start: { stepId, ...(start ? { start } : {}), ...(held ? {} : { landing: true as const }) } };
    try {
      const r = append();
      if (!r.ok) return { error: r.error };
      const e = r.value.evaluation;
      const cause = e.error?.context["cause"];
      if (e.status === "failed") {
        const refused = sketchRefused(command, String(e.error?.context["detail"] ?? e.error?.what ?? "the edit does not apply"), typeof cause === "string" ? cause : undefined);
        // An over-constraining edit names the constraints it conflicts with as rows, as sketch.inspect shows them.
        const named = this.draft.state.steps.find((s) => s.stepId === stepId)?.conflicting;
        const sk = sketch === undefined ? undefined : this.draft.state.sketches.get(sketch);
        const rows = named && sk ? constraintRows(sk.model.constraints, named, sk.report.redundant) : [];
        return { error: rows.length ? { ...refused, context: { ...refused.context, conflicting: rows } } : refused };
      }
      // A reference whose source is gone or did not build is refused as it lands; on replay it is a conflict or a skip.
      if (e.status === "conflict" && e.conflict) {
        // A projection's corner, edge or face its step built but a later step took off the body (links.ts gone) is
        // refused with why, as upstream refuses it; a role the step never had is an unresolved reference.
        const ref = e.conflict.ref;
        const built = isLinkCommand(command) || OPERAND_KEYS[command] ? this.draft.state.steps.find((s) => s.stepId === ref.step)?.topology : undefined;
        const names = built ? [...built.faces, ...built.edges, ...(built.vertices ?? [])].some((x) => (ref.role !== undefined ? x.role === ref.role : x.index === ref.index)) : false;
        const why = this.draft.state.steps.find((s) => s.stepId === stepId)?.error;
        if (names && why) return { error: sketchRefused(command, why) };
        return { error: unresolvedReference(ref, ref.step, e.conflict.candidates) };
      }
      if (e.status === "skipped") return { error: disabled(command, e.reason ?? "a step it reads did not build", "an amend or retract of that step") };
      if (solves && e.sketch?.solver === "error") return { error: sketchRefused(command, `the solver aborted while solving the typed values${e.sketch.reason ? `: ${e.sketch.reason}` : ""}`) };
      const landRefusal = this.draft.state.steps.find((s) => s.stepId === stepId)?.landRefusal;
      if (landRefusal && !held) return { error: sketchRefused(command, landRefusal) };
      // A drag that moves nothing is refused as it lands, rather than logged as a step that changes nothing; on replay
      // (an earlier amend made it still) it stays an ordinary step (sketch/drag.ts Dragged.still).
      if (r.value.dragged?.still) return { error: sketchRefused(command, r.value.dragged.still) };
      return { decided: this.draft.state.decided.get(stepId), model: sketch === undefined ? undefined : this.draft.state.sketches.get(sketch)?.model };
    } finally {
      this.draft = outer;
    }
  }

  /** A generated step after `stepId` that built, and no longer does once `append` makes that step list its owner: it is
   *  built before it then (log/stepOrder.ts), where another body may still hold its name, or what it reads is not there
   *  yet. Null when there is none. */
  private unbuiltBy(stepId: string, append: () => Result<OpResult>): string | null {
    const outer = this.draft;
    const after = (steps: Folded["steps"]) => new Set(steps.slice(steps.findIndex((s) => s.stepId === stepId) + 1).map((s) => s.stepId));
    const behind = after(this.folded.steps);
    const built = new Set(this.state.steps.filter((s) => s.status === "ok" && behind.has(s.stepId)).map((s) => s.stepId));
    const draft: NonNullable<typeof this.draft> = { state: this.state, log: this.log };
    this.draft = draft;
    try {
      if (!append().ok) return null;
      const still = after(draft.log!.fold().steps);
      const lost = draft.state.steps.find((s) => s.status !== "ok" && built.has(s.stepId) && !still.has(s.stepId));
      return lost ? `step ${lost.stepId}: ${lost.error ?? "what it reads is made later"}` : null;
    } finally {
      this.draft = outer;
    }
  }

  /**
   * A batch (docs/cad-api.md §5): mutating commands run in order as one change under one operationId. Each step may name
   * what an earlier one made (`$<n>`, `$<n>.<path>`). The first step refused or not built (failed, skipped, in conflict)
   * aborts the batch: nothing of it stays, the revision is unchanged, and the refusal names the step (`index`,
   * `command`, `completed`, `rolled_back`). One undo takes the whole batch back.
   */
  batch(steps: readonly BatchStep[], meta: Meta): Result<OpResult> {
    return this.mutate("batch", { steps }, meta, () => {
      if (!Array.isArray(steps) || steps.length === 0 || steps.length > MAX_BATCH_STEPS) return fail(badParams("batch", "/steps", `a list of 1 to ${MAX_BATCH_STEPS} steps`, Array.isArray(steps) ? `${steps.length} steps` : steps));
      for (const [i, st] of steps.entries()) {
        const bad = this.batchStepError(st, i);
        if (bad) return fail(bad);
      }
      if (this.draft) return fail(disabled("batch", "a preview shows one step", "the batch itself"));
      return this.inUnit(meta, (next) => {
        const results: OpResult[] = [];
        for (const [i, st] of steps.entries()) {
          const abort = (e: ErrorBase): Result<OpResult> => fail({ ...e, what: `batch step ${i} (${st.command}): ${e.what}`, sideEffects: "none", recovery: `fix step ${i}, then send the whole batch again (nothing of it landed)`, context: { ...e.context, index: i, command: st.command, completed: i, rolled_back: true } });
          let params: Record<string, unknown>;
          try {
            params = substituteRefs(st.params ?? {}, results as unknown as Record<string, unknown>[]) as Record<string, unknown>;
          } catch (e) {
            return abort(badParams("batch", `/steps/${i}/params`, "a reference $<n> or $<n>.<path> to an earlier step of this batch", e instanceof Error ? e.message : String(e)));
          }
          const r = this.execute(st.command, params, next(st.intent));
          if (!r.ok) return abort(r.error);
          const notBuilt = this.notBuilt(st.command, r.value);
          if (notBuilt) return abort(notBuilt);
          results.push(r.value);
        }
        // The batch reports its last step that landed an entry: a design property step that changed nothing lands none
        // (an empty feature, no change report), and would hide the steps before it.
        const last = [...results].reverse().find((r) => r.feature !== "") ?? results.at(-1)!;
        return ok({ ...last, operationId: meta.operationId, batch: results });
      });
    });
  }

  /** What is wrong with a batch step before anything runs: an object with a mutating command a batch may hold. */
  private batchStepError(st: BatchStep, i: number): ErrorBase | null {
    if (st === null || typeof st !== "object" || Array.isArray(st)) return badParams("batch", `/steps/${i}`, "a step {command, params?, intent?}", st);
    const extra = Object.keys(st).find((k) => k !== "command" && k !== "params" && k !== "intent");
    if (extra !== undefined) return badParams("batch", `/steps/${i}/${brief(extra)}`, "absent: a step takes command, params and intent", (st as unknown as Record<string, unknown>)[extra]);
    if (typeof st.command !== "string" || !st.command) return badParams("batch", `/steps/${i}/command`, "a mutating command id from list_commands", st.command);
    if (st.params !== undefined && (st.params === null || typeof st.params !== "object" || Array.isArray(st.params))) return badParams("batch", `/steps/${i}/params`, "an object of the command's params", st.params);
    if (st.intent !== undefined && (typeof st.intent !== "string" || !st.intent.trim() || st.intent.length > MAX_INTENT_CHARS)) return badParams("batch", `/steps/${i}/intent`, `a line saying why, at most ${MAX_INTENT_CHARS} characters`, st.intent);
    if (st.command === "edit.undo" || st.command === "edit.redo") return badParams("batch", `/steps/${i}/command`, "a step that builds: undo and redo are not batchable (docs/cad-api.md §5)", st.command);
    const def = REGISTRY.get(st.command);
    if (def && def.effects !== "mutating") return badParams("batch", `/steps/${i}/command`, `a mutating command; ${st.command} is ${def.effects}`, st.command);
    if (!def && !COMMAND_IDS.has(st.command)) return unknownCommand(st.command, nearestCommand(st.command));
    return null;
  }

  /** Why a landed step counts as not built in a batch or a build (failed, skipped, in conflict), or null. */
  private notBuilt(command: string, r: OpResult): ErrorBase | null {
    const ev = r.evaluation;
    if (ev.status === "ok") return null;
    if (ev.error) return ev.error;
    const why = ev.reason ?? ev.conflict?.phrase ?? `the step would be ${ev.status}`;
    return { code: "EvaluationFailed", what: `${command} would be ${ev.status}: ${why}`, recovery: "change the params, or the steps it builds on", sideEffects: "none", context: { status: ev.status, ...(ev.conflict ? { conflict: ev.conflict } : {}) } };
  }

  /** What puts the log, the design and the committed results back as they are now. */
  private wayBack(): () => void {
    const mark = this.log.mark();
    const sectionBack = this.section.mark();
    const folded = this.folded, raw = this.rawFolded, state = this.state, activeComp = this._activeComponent;
    const committed = new Map(this.committed);
    return () => {
      this.log.rollback(mark);
      sectionBack();
      this.folded = folded;
      this.rawFolded = raw;
      this.state = state;
      this._activeComponent = activeComp;
      // Put back whole: past COMMITTED_LIMIT the unit's own results pushed out older ones, which a retry still asks for.
      this.committed.clear();
      for (const [k, v] of committed) this.committed.set(k, v);
    };
  }

  /**
   * Runs `run` as one change: each mutation it makes gets `next(intent)` (its intent, the revision before it, an
   * operationId under the unit's), and its entries are tagged with the unit, so undo takes them back together. A refusal
   * puts the log, the state and the committed results back as they were before the unit: nothing of it is published.
   */
  private inUnit(meta: Meta, run: (next: (intent?: string) => Meta) => Result<OpResult>): Result<OpResult> {
    const outer = this.unit;
    const rollback = this.wayBack();
    this.unit = outer ?? meta.operationId;
    let n = 0;
    const next = (intent?: string): Meta => {
      let opId: string;
      do {
        const suffix = `#${n++}`;
        const prefix = meta.operationId.slice(0, Math.max(1, MAX_ID_CHARS - suffix.length));
        opId = `${prefix}${suffix}`;
      } while (this.log.findOperation(opId));
      return { intent: (intent ?? meta.intent).slice(0, MAX_INTENT_CHARS), expected_revision: this.log.revision, operationId: opId };
    };
    try {
      const r = run(next);
      if (!r.ok) rollback();
      return r;
    } catch (e) {
      rollback();
      throw e;
    } finally {
      this.unit = outer;
    }
  }

  /** inUnit, also for a preview, whose draft holds one step: there the unit lands on the log, the draft takes the state it
   *  gave, and the log goes back to where it was. */
  private unitOrPreview(meta: Meta, run: (next: (intent?: string) => Meta) => Result<OpResult>): Result<OpResult> {
    const draft = this.draft;
    if (!draft) return this.inUnit(meta, run);
    let shown: { readonly result: Result<OpResult>; readonly state: ReplayState } | undefined;
    this.draft = null;
    try {
      const undone = this.inUnit(meta, (next) => {
        const result = run(next);
        shown = { result, state: this.state };
        return result.ok ? fail(disabled("preview", "a preview keeps nothing", "the call itself")) : result;
      });
      if (!shown?.result.ok) return undone;
      draft.state = shown.state;
      return shown.result;
    } finally {
      this.draft = draft;
    }
  }

  /** What a STEP asset holds, for file.insert_step's builder (BuildContext.stepFile): the kernel's bodies counted, the
   *  names its text holds, and the body names in use outside the steps `owner` generated (an amend renames its own
   *  bodies freely). */
  private stepFileInfo(asset: string, up: StepUp, factors: boolean, owner: string): ReturnType<NonNullable<BuildContext["stepFile"]>> {
    if (!STEP_ASSET.test(asset)) return { error: badParams("file.insert_step", "/path", "a STEP asset of this design, assets/<sha256>.step: put the file's bytes in first (the runtime's asset.add request; the MCP server does it for a file path)", asset) };
    const read = this.replayer.stepFile(asset, up, "file", factors);
    if ("error" in read) return { error: badParams("file.insert_step", "/path", `a STEP file the kernel reads: ${read.error}`, asset) };
    // The owner's own live body steps alone: its component.create's name is a component's, and a retracted step holds no
    // name, so neither may free a name another body holds.
    return { solids: read.shapes.filter((x) => x.solid).length, shells: read.shapes.filter((x) => !x.solid).length, entities: read.shapes.map((x) => x.entity), text: read.text, taken: this.namesTakenOutside(owner), plan: read.plan };
  }

  /** Whether a step made now of the STEP asset `path` records `complex_unit_factors`: where the file has a unit that is
   *  read otherwise with it, unless the call says false (`asked`). */
  private readsFactors(path: unknown, asked: unknown): boolean {
    return asked !== false && typeof path === "string" && this.replayer.unitsRead(path) !== null;
  }

  /** The values of a new STEP import with how it reads its file's units recorded (readsFactors). */
  private withUnitsRecorded(values: Record<string, unknown>): Record<string, unknown> {
    const { complex_unit_factors: asked, ...rest } = values;
    if (asked !== undefined && typeof asked !== "boolean") return values; // refused by its schema
    return this.readsFactors(rest["path"], asked) ? { ...rest, complex_unit_factors: true } : rest;
  }

  /** The change `params` of a STEP import that holds `held`, with how it reads its file's units: another file is read as a
   *  new import reads it, the same one as it was, unless the change says which. */
  private withUnitsAmended(held: Readonly<Record<string, unknown>>, params: Record<string, unknown>): Record<string, unknown> {
    const { complex_unit_factors: asked, ...rest } = params;
    const path = rest["path"] ?? held["path"];
    if (asked === undefined ? path === held["path"] : asked !== null && typeof asked !== "boolean") return params;
    if (this.readsFactors(path, asked === null ? false : asked)) return { ...rest, complex_unit_factors: true };
    return held["complex_unit_factors"] === undefined ? rest : { ...rest, complex_unit_factors: null };
  }

  /** Whether a STEP import came in flat only because its file's units were read by their names (`values`: without
   *  `complex_unit_factors`), so its assembly could not be followed as it can now. */
  private flatByUnits(values: InsertStepParams): boolean {
    if (values.complex_unit_factors === true || this.replayer.unitsRead(values.path) === null) return false;
    const followed = (factors: boolean): boolean => {
      const read = this.replayer.stepFile(values.path, values.up ?? "z", "file", factors);
      return !("error" in read) && importPlan(values, read.plan) !== null;
    };
    return !followed(false) && followed(true);
  }

  /** The body names in use outside the import `owner`'s own live body steps (an amend renames its own bodies freely). */
  private namesTakenOutside(owner: string): Set<string> {
    // The owner's own live body steps alone: its component.create's name is a component's, and a retracted step holds no
    // name, so neither may free a name another body holds.
    const own = new Set(this.folded.steps.filter((s) => s.owner === owner && IMPORT_COMMANDS.has(s.command) && !this.folded.retracted.has(s.stepId) && !this.state.deletedSteps.has(s.stepId)).map((s) => s.stepId));
    const taken = this.namesHeld();
    for (const s of this.folded.steps) if (own.has(s.stepId) && typeof s.params["name"] === "string") taken.delete(s.params["name"]);
    for (const [name, b] of this.state.bodies) if (own.has(b.maker)) taken.delete(name);
    return taken;
  }

  /** The way the import step `owner` (none: a new one) reads the mesh asset `path`: the one its file.import_mesh steps of
   *  that file recorded, so an amend of its values keeps each face's shape, else today's. */
  private meshReading(path: string, owner: string | undefined): MeshReading {
    const mine = owner === undefined ? undefined : this.folded.steps.find((s) => s.owner === owner && s.command === "file.import_mesh" && s.params["path"] === path);
    return mine ? meshReadingOf(mine.decided) : MESH_READING;
  }

  /** What a mesh asset holds as imported with `options`, for file.insert_mesh's builder (BuildContext.meshFile): its
   *  meshes, the unit and up axis taken, and the body names in use outside the steps `owner` generated. */
  private meshFileInfo(asset: string, options: MeshImportOptions, owner: string): ReturnType<NonNullable<BuildContext["meshFile"]>> {
    const format = meshAssetFormat(asset);
    if (!format) return { error: badParams("file.insert_mesh", "/path", "a mesh asset of this design, assets/<sha256>.stl, .obj, .ply, .3mf, .gltf or .glb: put the file's bytes in first (the runtime's asset.add request; the MCP server does it for a file path)", asset) };
    const read = this.replayer.meshFile(asset, options, this.meshReading(asset, owner));
    if ("error" in read) return { error: badParams("file.insert_mesh", "/path", `a mesh file that imports: ${read.error}`, asset) };
    return {
      format,
      unit: read.unit,
      up: read.up,
      meshes: read.meshes.map((m) => ({ index: m.index, name: m.name, kind: m.kind, triangles: m.mesh.indices.length / 3 })),
      warnings: read.warnings,
      taken: this.namesTakenOutside(owner),
    };
  }

  /** The refusal of an amend or retract of a step an extension step generated, unless its owner's rebuild makes it. */
  private ownedLock(id: string, stepId: string): ErrorBase | null {
    const owner = this.folded.steps.find((s) => s.stepId === stepId)?.owner;
    if (owner === undefined || owner === this.regenerating) return null;
    const command = this.folded.steps.find((s) => s.stepId === owner)?.command;
    const by = command !== undefined && OWNER_COMMANDS.has(command) ? `the ${command} step` : "extension step";
    return disabled(id, `step ${stepId} was generated by ${by} ${owner}, which manages it`, `an amend of ${owner} (its values), or a retract of it`);
  }

  /** The steps an extension's builder makes of `values`, checked: unique local names, NuoCAD's own mutating commands that
   *  build: no design property, requirement or intended contact, which are no features a rebuild could amend. */
  private buildSteps(def: AnyCommandDef, values: Record<string, unknown>, stepId: string): Result<readonly GeneratedStep[]> {
    const refused = (what: string, detail?: unknown): Result<never> => fail({ code: "EvaluationFailed", what: `the builder of ${def.id}${def.extension ? ` (extension ${def.extension.id} ${def.extension.version})` : ""} ${what}`, recovery: "change the step's values; if it fails again, report it to the extension's author", sideEffects: "none", context: { command: def.id, ...(detail !== undefined ? { detail } : {}) } });
    let out: readonly GeneratedStep[];
    try {
      // The steps on the path before the extension step (BuildContext): on an amend, those before the first step it
      // generated, so neither its own steps nor the ones after it reach the builder, and its output stays the same.
      const all = this.folded.steps;
      const first = all.findIndex((s) => s.owner === stepId || s.stepId === stepId);
      const steps = (first < 0 ? all : all.slice(0, first)).filter((s) => !this.folded.retracted.has(s.stepId)).map((s) => ({ stepId: s.stepId, command: s.command, params: structuredClone(s.params) }));
      // NuoCAD's own builders read STEP and mesh assets (file.insert_step, file.insert_mesh); an extension's sees no kernel.
      const ctx: BuildContext = def.extension ? { stepId, steps } : { stepId, steps, stepFile: (asset, up, factors) => this.stepFileInfo(asset, up, factors, stepId), meshFile: (asset, options) => this.meshFileInfo(asset, options, stepId) };
      out = def.build!(structuredClone(values), ctx);
    } catch (e) {
      if (e instanceof BuildRefused) return fail(e.error);
      return refused(`failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (!Array.isArray(out) || out.length > MAX_GENERATED_STEPS) return refused(`returned ${Array.isArray(out) ? `${out.length} steps, more than ${MAX_GENERATED_STEPS}` : "no list of steps"}`);
    const seen = new Set<string>();
    for (const [i, g] of out.entries()) {
      if (g === null || typeof g !== "object" || typeof g.local !== "string" || !g.local || g.local.length > MAX_ID_CHARS) return refused(`returned step ${i} without a local name`, g);
      if (seen.has(g.local)) return refused(`returned two steps named ${g.local}`);
      seen.add(g.local);
      // NuoCAD's own builders place parts (an assembly's import): component.create and occurrence.copy, in components
      // they made themselves.
      const placing = !def.extension && (g.command === "component.create" || g.command === "occurrence.copy");
      if (typeof g.command !== "string" || !COMMAND_IDS.has(g.command) || g.command === "edit.undo" || g.command === "edit.redo" || (isComponentCommand(g.command) && !placing) || isMetadataCommand(g.command) || isParameterCommand(g.command) || isRequirementCommand(g.command) || isContactCommand(g.command) || isAppearanceStep(g.command) || isMaterialStep(g.command) || isSectionCommand(g.command) || REGISTRY.get(g.command)?.effects === "read-only") return refused(`returned step ${g.local} with ${JSON.stringify(g.command)}, which is no NuoCAD step it may generate`);
      if (g.component !== undefined && (def.extension || !out.slice(0, i).some((x) => x.local === g.component && x.command === "component.create"))) return refused(`returned step ${g.local} in ${JSON.stringify(g.component)}, which is no component it made before`);
      if (g.params === null || typeof g.params !== "object" || Array.isArray(g.params)) return refused(`returned step ${g.local} without a params object`);
    }
    return ok(out);
  }

  /** An extension step (docs/plans/2026-11-18-extensions-mesh-assemblies.md, "Extension steps in the log"): its values
   *  checked, its builder run, each generated step landed as an ordinary op owned by it, then the step itself, which
   *  records the local names and the step ids they got. One unit: a generated step refused or not built lands nothing. */
  private extensionStep(def: AnyCommandDef, values: Record<string, unknown>, meta: Meta): Result<OpResult> {
    return this.mutate(def.id, values, meta, () => {
      // Its values may hold expressions (decision 49): checked and built as the numbers they come to; the step keeps the
      // texts, and a parameter change rebuilds it (changeParameters).
      if (def.id === "file.insert_step") values = this.withUnitsRecorded(values ?? {});
      const numbers = this.extensionNumbers(def, values ?? {}, def.id, "");
      if (!numbers.ok) return numbers;
      const bad = validate(def.id, def.params, numbers.value) ?? def.check?.(numbers.value) ?? null;
      if (bad) return fail(bad);
      if (this.draft) return fail(disabled(def.id, "a preview shows one step, and an extension step lands several", "the step itself"));
      const stepId = this.mintStep();
      const built = this.buildSteps(def, numbers.value, stepId);
      if (!built.ok) return built;
      const parentComp = this._activeComponent;
      const prior = this.state;
      return this.inUnit(meta, (next) => this.withActiveComponent(parentComp, () => {
        let ownComp: string | undefined;
        if (def.component === "own") {
          const at = ownPlacementOf(def, numbers.value);
          const made = this.generate(def, stepId, { local: "$component", command: "component.create", params: { name: ownComponentName(def, values), parent: parentComp, activate: false, ...(at ? { transform: at } : {}) } }, next());
          if (!made.ok) return made;
          ownComp = made.value;
          this._activeComponent = ownComp;
        }
        const generated: Record<string, string> = {};
        const home = this._activeComponent;
        for (const g of built.value) {
          this._activeComponent = g.component !== undefined ? generated[g.component]! : home;
          const r = this.generate(def, stepId, withLocals(def, g, generated, ownComp), next(g.intent));
          if (!r.ok) return r;
          generated[g.local] = r.value;
        }
        this._activeComponent = home;
        const decided: Decided = { extension: def.extension?.version ?? null, generated, ...(ownComp ? { component: ownComp } : {}) };
        const r = this.appendOp(def.id, values, next(), stepId, decided, parentComp);
        if (!r.ok) return r;
        // The unit's bodies, not only the last entry's (which builds nothing itself), and what its steps warned of.
        const ids = new Set(Object.values(generated));
        const warned = [...new Set(this.state.steps.filter((s) => ids.has(s.stepId) && s.warning).map((s) => s.warning!))];
        return ok({ ...r.value, ...this.unitBodies(prior), warnings: [...warned, ...r.value.warnings], operationId: meta.operationId, generated, ...(ownComp ? { component: ownComp } : {}) });
      }));
    });
  }

  /** One generated step landed for its owner: its step id, or why it was refused or did not build. */
  private generate(def: AnyCommandDef, owner: string, g: GeneratedStep, meta: Meta): Result<string> {
    const outer = this.owning;
    this.owning = { owner, local: g.local };
    let r: Result<OpResult>;
    try {
      r = this.execute(g.command, g.params, meta);
    } finally {
      this.owning = outer;
    }
    const error = !r.ok ? r.error : this.notBuilt(g.command, r.value);
    if (error) return fail({ ...error, what: `${def.id}: its step ${g.local} (${g.command}): ${error.what}`, context: { ...error.context, local: g.local, command: g.command } });
    return ok((r as { ok: true; value: OpResult }).value.feature);
  }

  /** An extension step's values with their expressions as the numbers they come to now, or the refusal naming the
   *  first that does not evaluate (`who` and the pointer's `prefix`: the call's id, or an amend's `/params`, with the
   *  values the step was `saved` with). */
  private extensionNumbers(def: AnyCommandDef, values: Record<string, unknown>, who: string, prefix: string, saved?: Record<string, unknown>): Result<Record<string, unknown>> {
    const fields = exprFields(def.id, values, extensionSchema);
    const long = overlong(fields);
    if (long) return fail(badParams(who, `${prefix}${long.pointer}`, `an expression of at most ${MAX_EXPRESSION_BYTES} bytes`, long.text));
    const misread = mistyped(fields, saved);
    if (misread) return fail(badParams(who, `${prefix}${misread.field.pointer}`, misreadWords(misread), misread.field.text));
    const r = evaluateStep(def.id, values, this.paramLookup(), extensionSchema);
    return r.ok ? ok(r.params) : fail(badParams(who, `${prefix}${r.pointer}`, `a number or an expression that evaluates (\`${r.text}\`: ${r.error})`, r.text));
  }

  /** An amend of an extension step: its new values built, the steps it owns changed by difference by local name (a
   *  changed one amended, a new one landed, a vanished one retracted, an unchanged one left alone), then the values
   *  amended. One unit. The result's `changed.values` lists the values that changed, as JSON Pointers. `was`: the step's
   *  values and the parameters they read before a parameter change that rebuilds it (changeParameters), so the builder's
   *  last output is worked out from the numbers it was built with. */
  private rebuildExtension(def: AnyCommandDef, stepId: string, params: Record<string, unknown>, meta: Meta, was?: { readonly params: Record<string, unknown>; readonly lookup: Lookup }): Result<OpResult> {
    if (params === null || typeof params !== "object" || Array.isArray(params)) return fail(badParams("amend", "/params", "an object of the step's values", params));
    const step = this.folded.steps.find((s) => s.stepId === stepId)!;
    if (def.id === "file.insert_step") params = this.withUnitsAmended(step.params, params);
    const values: Record<string, unknown> = { ...step.params, ...params };
    for (const [k, v] of Object.entries(values)) if (v === null) delete values[k];
    const numbers = this.extensionNumbers(def, values, "amend", "/params", step.params);
    if (!numbers.ok) return numbers;
    const bad = validate(def.id, def.params, numbers.value) ?? def.check?.(numbers.value) ?? null;
    if (bad) return fail({ ...bad, context: { ...bad.context, amend: stepId } });
    if (this.draft) return fail(disabled("amend", "a preview shows one step, and an extension step rebuilds several", "the amend itself"));
    const built = this.buildSteps(def, numbers.value, stepId);
    if (!built.ok) return built;
    const before = (step.decided?.["generated"] ?? {}) as Record<string, string>;
    // A builder is pure, so its last list is its output for the values as they were: a key it set then and leaves out
    // now is removed, while a key the command filled in itself (a sketch edit's open sketch) stays.
    const wasNumbers = evaluateStep(def.id, was?.params ?? step.params, was?.lookup ?? this.paramLookup(), extensionSchema);
    const lastBuilt = this.buildSteps(def, wasNumbers.ok ? wasNumbers.params : step.params, stepId);
    const builtBefore = new Map((lastBuilt.ok ? lastBuilt.value : []).map((g) => [g.local, g.params]));
    const valuesChanged = valueChanges(step.params, values);
    const rawOwnComp = typeof step.decided?.["component"] === "string" ? step.decided["component"] : undefined;
    const ownCompStep = rawOwnComp ? this.folded.steps.find((s) => s.stepId === rawOwnComp && s.command === "component.create" && s.owner === stepId && s.local === "$component") : undefined;
    const ownComp = ownCompStep?.stepId;
    const targetComp = ownComp && this.state.components.has(ownComp) ? ownComp : this.stepComponentOf(stepId);
    // An owner whose component a delete removed stays in the history only for the steps another component uses
    // (decision 63): its steps can change, but a new one would land outside every component, owned by a step the
    // delete takes once nothing uses it.
    const ownerComp = ownComp ?? this.stepComponentOf(stepId);
    const ownerGone = ownerComp !== ROOT_COMPONENT && !this.state.components.has(ownerComp);
    if (ownerGone) {
      const adds = built.value.filter((g) => {
        const id = before[g.local];
        const cur = this.folded.steps.find((s) => s.stepId === id && s.owner === stepId && s.local === g.local);
        return !(cur && cur.command === g.command && this.state.steps.some((s) => s.stepId === cur.stepId && s.status !== "retracted"));
      });
      if (adds.length) {
        return fail(disabled("amend", `${def.id} \`${String(step.params["name"] ?? stepId)}\` belongs to a deleted component, kept in the history because another component uses it, so an amend can change its steps but not add ${adds.map((g) => g.local).join(", ")}`, "undo the component delete"));
      }
    }
    // The same list as the steps it landed: a placement key a step holds otherwise was amended since by
    // occurrence.move, .ground or .reparent, which the builder does not own.
    const landedBefore = new Map((lastBuilt.ok ? lastBuilt.value : []).map((g) => [g.local, withLocals(def, g, before, ownComp).params]));
    const prior = this.state;
    return this.inUnit(meta, (next) => this.withActiveComponent(targetComp, () => {
      const outer = this.regenerating;
      this.regenerating = stepId;
      try {
        const ownsGenerated = (local: string, id: unknown): id is string =>
          typeof id === "string" && this.folded.steps.some((s) => s.stepId === id && s.owner === stepId && s.local === local);
        // A new name renames the step's own component, as the name named it when the step landed.
        const compName = ownComponentName(def, values);
        if (ownCompStep && this.state.components.has(ownCompStep.stepId) && ownCompStep.params["name"] !== compName) {
          const r = this.amend(ownCompStep.stepId, { name: compName }, next());
          if (!r.ok) return fail({ ...r.error, what: `${def.id}: its component: ${r.error.what}` });
        }
        // Where the values place the own component (file.insert_step's `matrix` or `translate`). When the numbers move it: an amend that
        // changes the values places it there; a parameter change moves it as upstream's expressed move does, unless the
        // placement is grounded or someone moved it since (occurrence.move amended the entry).
        if (def.ownPlacement && ownCompStep && this.state.components.has(ownCompStep.stepId)) {
          const want = ownPlacementOf(def, numbers.value);
          const had = ownPlacementOf(def, wasNumbers.ok ? wasNumbers.params : step.params);
          const same = (a: unknown, b: unknown): boolean => {
            const [x, y] = [readMat(a ?? IDENTITY_MAT), readMat(b ?? IDENTITY_MAT)];
            return !!x && !!y && x.every((v, i) => Math.abs(v - y[i]!) <= 1e-9);
          };
          const stated = valuesChanged.some((c) => /^\/(matrix|translate)(\/|$)/u.test(c.path));
          const follows = !this.state.occurrences.get(ownCompStep.stepId)?.grounded && same(ownCompStep.params["transform"], had);
          if (!same(want, had) && (stated || follows)) {
            const r = this.amend(ownCompStep.stepId, { transform: want ?? null }, next());
            if (!r.ok) return fail({ ...r.error, what: `${def.id}: its component's placement: ${r.error.what}` });
          }
        }
        const generated: Record<string, string> = {};
        const home = this._activeComponent;
        for (const raw of built.value) {
          const g = withLocals(def, raw, generated, ownComp);
          const into = raw.component !== undefined ? generated[raw.component]! : home;
          this._activeComponent = into;
          const rawId = before[g.local];
          const id = ownsGenerated(g.local, rawId) ? rawId : undefined;
          const live = id !== undefined ? this.state.steps.find((s) => s.stepId === id && s.status !== "retracted") : undefined;
          const current = live ? this.folded.steps.find((s) => s.stepId === id) : undefined;
          // A step of NuoCAD's own builder that now lands in another component (its part made again, or the import
          // flattened) is made again there: an amend cannot move a step. An owner a component delete kept (decision 63)
          // changes its steps where they are, in the deleted component: made again, they would lose what uses them.
          const moved = !ownerGone && !def.extension && current !== undefined && (current.component ?? ROOT_COMPONENT) !== into;
          if (current && current.command === g.command && !moved) {
            const landed = landedBefore.get(g.local);
            // `activate` is session state, never amended; a placement the user changed since stays theirs.
            // A stored transform was made orthonormal again, which moves its last bits: a move is more than that. An
            // identity placement is left out of the stored entry.
            const same = (k: string, a: unknown, b: unknown): boolean => {
              const [x, y] = k === "transform" ? [readMat(a ?? IDENTITY_MAT), readMat(b ?? IDENTITY_MAT)] : [null, null];
              return x && y ? x.every((v, i) => Math.abs(v - y[i]!) <= 1e-9) : canonical(a) === canonical(b);
            };
            const kept = (k: string): boolean =>
              (k === "activate" && g.command === "component.create") ||
              (PLACING_COMMANDS.has(g.command) && PLACEMENT_KEYS.has(k) && landed !== undefined && !same(k, current.params[k], landed[k]));
            const change: Record<string, unknown> = {};
            for (const [k, v] of Object.entries(g.params)) if (!kept(k) && canonical(v) !== canonical(current.params[k])) change[k] = v;
            for (const k of Object.keys(builtBefore.get(g.local) ?? {})) if (!kept(k) && !(k in g.params) && k in current.params) change[k] = null;
            if (Object.keys(change).length) {
              const r = this.amend(id!, change, next(g.intent));
              const error = !r.ok ? r.error : this.notBuilt(g.command, r.value);
              if (error) return fail({ ...error, what: `${def.id}: its step ${g.local} (${g.command}): ${error.what}`, context: { ...error.context, local: g.local } });
            }
            generated[g.local] = id!;
            continue;
          }
          if (current) {
            const r = this.retract(id!, next(g.intent));
            if (!r.ok) return r;
          }
          const r = this.generate(def, stepId, g, next(g.intent));
          if (!r.ok) return r;
          generated[g.local] = r.value;
        }
        this._activeComponent = home;
        for (const [local, id] of Object.entries(before)) {
          if (local in generated) continue;
          if (!ownsGenerated(local, id)) continue;
          if (!this.state.steps.some((s) => s.stepId === id && s.status !== "retracted")) continue;
          const r = this.retract(id, next());
          if (!r.ok) return r;
        }
        const unrecorded = this.recordGrownFrames(next);
        if (unrecorded) return fail(unrecorded);
        const entry: Entry = { kind: "amend", stepId, params: json(params), decided: json({ extension: def.extension?.version ?? null, generated, ...(ownComp ? { component: ownComp } : {}) }), ...this.entryMeta(next()) };
        const r = this.appendEntry(entry, meta, stepId);
        if (!r.ok) return r;
        return ok({ ...r.value, ...this.unitBodies(prior), operationId: meta.operationId, generated, changed: { ...r.value.changed, values: valuesChanged } });
      } finally {
        this.regenerating = outer;
      }
    }));
  }

  /** A retract of an extension step: the steps it owns go with it, as one unit. */
  /**
   * component.apply_link_update (step A3a, "Linked files (A3)", decision 55): new copies of linked STEP files, each an
   * asset the host added, brought in as one unit. The new copies are checked first, together with the assets the log
   * keeps, against the project file's limits. Then each import's parts, placements, bodies and faces are matched, old
   * file against new (src/ops/linkUpdate.ts), and its values amended to the new file with the maps that keep every
   * matched local (so its step id). Then each reference a step holds into a changed import, on the file it was picked
   * on, is matched from that file to the new one: one that matched gets a resolution with the new role and the new
   * file's sources (`match: "moved"` when a face moved within tolerance); one that did not stays a conflict. One undo
   * takes it all back.
   */
  private applyLinkUpdate(params: Record<string, unknown>, meta: Meta): Result<OpResult> {
    const id = "component.apply_link_update";
    const def = REGISTRY.get(id)!;
    const bad = validate(id, def.params, params);
    if (bad) return fail(bad);
    return this.linkUpdate(id, params["updates"] as { step: string; path: string; link?: LinkRecord | null; body_index?: number }[], meta, params["keep_units"] === true);
  }

  /** The update itself, for component.apply_link_update and for an amend of an import's file (`id` names the call).
   *  `keepUnits`: an import made before upstream's #40672 goes on reading a file's units as it did, so its bodies keep
   *  their size; otherwise they are given their real one first, in the same unit, so that the matching compares like sizes. */
  private linkUpdate(id: string, updates: readonly { step: string; path: string; link?: LinkRecord | null; body_index?: number; extra?: Record<string, unknown> }[], meta: Meta, keepUnits: boolean): Result<OpResult> {
    if (this.draft) return fail(disabled(id, "a preview shows one step, and an update amends imports and rebinds references", "the update itself"));
    const insert = REGISTRY.get("file.insert_step")!;
    const seen = new Set<string>();
    for (const [i, u] of updates.entries()) {
      const s = this.folded.steps.find((x) => x.stepId === u.step);
      const at = id === "amend" ? "/params" : `/updates/${i}`;
      if (!s || s.command !== "file.insert_step" || this.folded.retracted.has(u.step) || this.state.deletedSteps.has(u.step)) return fail(badParams(id, `${at}/step`, "a STEP import on the path: its file.insert_step step id (component.links names it)", u.step));
      if (seen.has(u.step)) return fail(badParams(id, `${at}/step`, "each import once", u.step));
      seen.add(u.step);
      if (!STEP_ASSET.test(u.path) || !this.assets.has(u.path)) return fail(badParams(id, `${at}/path`, "a STEP asset of this design, assets/<sha256>.step: put the file's bytes in first (asset.add)", u.path));
    }
    // Every revision stays in the project: the new copies together must still fit in a project file.
    const { refusal: limit, warning: near } = this.assets.checkLimits(updates.map((u) => u.path), this.assetNames(), serializeLog(this.entries(), new Date(0).toISOString()));
    if (limit) return fail(disabled(id, `with these files ${limit}`, "fewer files at once, or Break Link on a link whose revisions the project need not keep"));
    const matcher = new LinkMatcher({ stepFile: (a, up, frame, factors) => this.replayer.stepFile(a, up, frame, factors), measure: (b) => this.replayer.measure(b), faceDescriptors: (b) => this.replayer.faceDescriptors(b) });
    const failed: { component: string; name: string; step: string; error: string }[] = [];
    const work: { u: (typeof updates)[number]; step: FoldedStep; comp: string; name: string; values: InsertStepParams; plan: LinkPlan | null; real: Record<string, unknown> | null }[] = [];
    const warnings: string[] = [];
    for (const u of updates) {
      const step = this.folded.steps.find((s) => s.stepId === u.step)!;
      const evaluated = evaluateStep(insert.id, step.params, this.paramLookup(), extensionSchema);
      const saved = (evaluated.ok ? evaluated.params : step.params) as InsertStepParams;
      const own = step.decided?.["component"];
      const comp = typeof own === "string" && this.state.components.has(own) ? own : ROOT_COMPONENT;
      const name = this.componentNameOf(comp);
      // How the update reads the units. An import that reads them as it did before goes on so where it is asked to and its
      // new file has such a unit too; a file without one reads the same either way.
      const asked = u.extra?.["complex_unit_factors"], older = this.replayer.readsOldUnits(saved);
      const said = warnings.length;
      const kept = keepUnits && (u.path === saved.path ? saved.complex_unit_factors !== true : older && this.replayer.unitsRead(u.path) === "shapes");
      const factors = asked !== undefined ? asked === true : !kept;
      const flat = factors && u.extra?.["flatten"] === undefined && this.flatByUnits(saved) ? { flatten: true } : {};
      const real = older && factors ? { complex_unit_factors: true, ...flat } : null;
      if (real) warnings.push(`${name}: its file's units are read as the file states them now, where an older version could read an inch as 1 mm: check its size, and take out a scale made to correct it`);
      if ("flatten" in flat) warnings.push(`${name}: its file's assembly can be followed now, but its bodies stay together in one component, where the design's later steps know them: insert the file again to bring its parts in as components`);
      const values: InsertStepParams = { ...saved, ...real };
      // The same copy: only the record changes (a relink to a file with the copy's bytes), or how its units are read.
      if (values.path === u.path && u.body_index === undefined && u.extra === undefined) {
        work.push({ u, step, comp, name, values, plan: null, real });
        continue;
      }
      const read = this.replayer.unitsRead(u.path) !== null || saved.complex_unit_factors !== undefined ? { complex_unit_factors: this.readsFactors(u.path, factors) } : {};
      const extra = u.extra || "complex_unit_factors" in read || "flatten" in flat ? { ...u.extra, ...flat, ...read } : undefined;
      const names = new Map(this.folded.steps.filter((s) => s.owner === u.step && s.command === "file.import_body" && s.local !== undefined && typeof s.params["name"] === "string").map((s) => [s.local!, s.params["name"] as string]));
      const plan = planLinkUpdate(matcher, values, u.path, u.body_index, names, extra);
      if ("error" in plan) {
        failed.push({ component: comp, name, step: u.step, error: `keeps its bodies: ${plan.error}` });
        warnings.length = said;
      } else work.push({ u: { ...u, ...(extra ? { extra } : {}) }, step, comp, name, values, plan, real });
    }
    if (!work.length) return fail(disabled(id, `no import could be updated: ${failed.map((f) => `${f.name} ${f.error}`).join("; ")}`, "pick the body with body_index, or Relink to another file"));
    const prior = this.state;
    return this.inUnit(meta, (next) => {
      // What each import left before: its generated steps by local, the placements the user moved since, and root properties.
      const beforeSnap = new Map(
        work.map((w) => [
          w.step.stepId,
          {
            generated: this.generatedByLocal(w.step.stepId),
            userMoved: this.movedPlacements(insert, w.step),
            oldProps: this.stepRootProperties(matcher, w.values.path, w.values.up ?? "z", w.values.complex_unit_factors === true),
          },
        ]),
      );
      // How each body step read its file before the rebuild (an amend of `up` reads the new file another way).
      const readBefore = new Map(this.folded.steps.filter((s) => s.command === "file.import_body" && s.owner !== undefined && work.some((w) => w.step.stepId === s.owner)).map((s) => [s.stepId, { frame: s.params["frame"] === "part" ? ("part" as const) : ("file" as const), up: s.params["up"] === "y" ? ("y" as const) : ("z" as const) }]));
      let last: OpResult | null = null;
      // The bodies at their real size first, from the file they came from: nothing they are made of changes its name.
      for (const w of work) {
        if (!w.real) continue;
        const r = this.rebuildExtension(insert, w.step.stepId, w.real, last === null ? meta : next(`${meta.intent} (${w.name}: its units)`));
        if (!r.ok) return r;
        last = r.value;
      }
      const sized = this.state;
      for (const w of work) {
        const values: Record<string, unknown> = w.plan
          ? { ...w.u.extra, ...w.plan.values, ...(!w.plan.values.parts && w.values.parts !== undefined ? { parts: null, uses: null } : {}), ...(w.plan.values.body_index === undefined && w.values.body_index !== undefined ? { body_index: null } : {}) }
          : {};
        if (w.u.link !== undefined) values["link"] = w.u.link;
        if (!Object.keys(values).length) continue;
        // The first import that changes takes the call's own meta, so an amend of one import's file logs as an amend did
        // before the matching (and a retry finds its operationId); each further import mints its own.
        const r = this.rebuildExtension(insert, w.step.stepId, values, last === null ? meta : next(`${meta.intent} (${w.name})`));
        if (!r.ok) return r;
        last = r.value;
      }
      const rebinds = this.linkRebinds(new Set(work.filter((w) => w.plan).map((w) => w.step.stepId)), matcher, sized, next, readBefore);
      if (!rebinds.ok) return rebinds;
      if (rebinds.value.last) last = rebinds.value.last;
      if (!last) return fail(disabled(id, "nothing to change: each copy and record is the import's already", "an update with another file"));
      const report = work.map((w) => this.linkReport(w, beforeSnap.get(w.step.stepId)!, matcher, rebinds.value.moved));
      return ok({ ...last, feature: work[0]!.step.stepId, ...this.unitBodies(prior), link_update: { report, failed, ...(near || warnings.length ? { warnings: [...warnings, ...(near ? [near] : [])] } : {}) } });
    });
  }

  /** The steps the import `stepId` generated, by local name. */
  private generatedByLocal(stepId: string): Map<string, FoldedStep> {
    return new Map(this.folded.steps.filter((s) => s.owner === stepId && s.local !== undefined && !this.folded.retracted.has(s.stepId)).map((s) => [s.local!, s]));
  }

  /** The placements (by local) of an import that the user moved since the import placed them: their transform is no
   *  longer the one its builder gave (occurrence.move amended it). */
  private movedPlacements(def: AnyCommandDef, step: FoldedStep): Set<string> {
    const out = new Set<string>();
    const evaluated = evaluateStep(def.id, step.params, this.paramLookup(), extensionSchema);
    const built = this.buildSteps(def, evaluated.ok ? evaluated.params : step.params, step.stepId);
    if (!built.ok) return out;
    const landed = this.generatedByLocal(step.stepId);
    for (const g of built.value) {
      if (g.command !== "component.create" && g.command !== "occurrence.copy") continue;
      const s = landed.get(g.local);
      if (!s) continue;
      const [a, b] = [readMat(g.params["transform"] ?? IDENTITY_MAT), readMat(s.params["transform"] ?? IDENTITY_MAT)];
      if (a && b && a.some((v, i) => Math.abs(v - b[i]!) > 1e-6)) out.add(g.local);
    }
    return out;
  }

  /** The part properties the top product of a STEP asset gives its import (stepPartProperties). */
  private stepRootProperties(matcher: LinkMatcher, asset: string, up: StepUp, factors: boolean): Record<string, string> {
    const read = matcher.read(asset, up, "file", factors);
    return "error" in read ? {} : { ...stepPartProperties(read.text.root) };
  }

  /**
   * The rebinds of an update: each reference a live step holds (its own, or the one a rebind answered it with) whose
   * sources name a body of a changed import with another file than it reads now, matched from the file it was picked on
   * to the new one. A match is written as a resolution under the reference's conflict key; one whose role is not one
   * entity of its step's body before and after, or whose step's body is not built yet (it waits on a rebind of its own),
   * is tried again after the others landed, until no more match. Returns the last append and the moved references.
   */
  private linkRebinds(imports: ReadonlySet<string>, matcher: LinkMatcher, prior: ReplayState, next: (intent?: string) => Meta, readBefore: ReadonlyMap<string, { frame: "part" | "file"; up: StepUp }> = new Map()): Result<{ last: OpResult | null; moved: Map<string, { step: string; from: string; to: string }[]> }> {
    const moved = new Map<string, { step: string; from: string; to: string }[]>();
    if (!imports.size) return ok({ last: null, moved });
    const importOf = new Map(this.folded.steps.filter((s) => s.owner !== undefined && imports.has(s.owner) && s.command === "file.import_body").map((s) => [s.stepId, s.owner!]));
    const topologyOf = (state: ReplayState, step: string): Topology | undefined => state.steps.find((s) => s.stepId === step)?.topology;
    // A reference as the history names it: its role, or its place (`#<index>`).
    const named = (r: EntityRef): string => r.role ?? `#${r.index}`;
    const siteOf = (stepId: string, file?: string): BodySite | null => {
      const s = this.folded.steps.find((x) => x.stepId === stepId);
      const now = importSource(s);
      if (!s || now === null) return null;
      const parsed = parseImportSource(file ?? now);
      if (!parsed) return null;
      // The file a reference was picked on is read as the step read it before this update, the new one as it reads now.
      const was = file !== undefined ? readBefore.get(stepId) : undefined;
      return { asset: parsed.asset, solid: parsed.solid, frame: was?.frame ?? (s.params["frame"] === "part" ? "part" : "file"), up: was?.up ?? (s.params["up"] === "y" ? "y" : "z"), factors: !this.replayer.readsOldUnits(s.params) };
    };
    const changedMatches = (sources: RefSource, look: SourceLookup): Map<string, FaceMatch> | "none" | "unmatched" => {
      // Never rewrite a reference or clearance while another import it depends on is already stale (keeps its conflict).
      for (const [imp, was] of Object.entries(sources.imports)) {
        if (!importOf.has(imp) && importSource(look.step(imp)) !== was) return "unmatched";
      }
      const changed = Object.entries(sources.imports).filter(([imp, was]) => importOf.has(imp) && importSource(look.step(imp)) !== was);
      if (!changed.length) return "none";
      const matches = new Map<string, FaceMatch>();
      for (const [imp, was] of changed) {
        const from = siteOf(imp, was), to = siteOf(imp);
        const m = from && to ? matcher.faceMatch(from, to) : null;
        if (!m) return "unmatched";
        matches.set(imp, m);
      }
      return matches;
    };
    const done = new Set<string>();
    let last: OpResult | null = null;
    for (let pass = 0; pass < 8; pass++) {
      const look = this.sourceLookup();
      const entries: Entry[] = [];
      let owner = "";
      for (const s of this.folded.steps) {
        if (this.folded.retracted.has(s.stepId) || this.state.deletedSteps.has(s.stepId) || importOf.has(s.stepId) || (s.owner !== undefined && imports.has(s.owner))) continue;
        const own = new Map(recordedSources(s).map((x) => [refKey(x), x]));
        for (const ref of heldRefs(s)) {
          const key = conflictKey(s.stepId, ref);
          if (done.has(key)) continue;
          const res = this.folded.resolutions.get(key);
          if (res && "retract" in res) continue;
          const binding: EntityRef = res && "rebind" in res ? res.rebind : this.meantRef(s, ref);
          const sources = res && "rebind" in res ? parseSources(this.folded.resolutionSources?.get(key))[0] : own.get(refKey(ref));
          if (!sources) continue;
          const matches = changedMatches(sources, look);
          if (typeof matches === "string") continue;
          const after = topologyOf(this.state, binding.step);
          // Not built yet: its step waits on a rebind of its own, tried in the next pass.
          if (!after) continue;
          const mapped = mapReference(binding, matches, topologyOf(prior, binding.step), after, (id) => look.step(id) !== undefined);
          if (!mapped) continue;
          const rebind: EntityRef = { step: binding.step, role: mapped.role };
          const choice = { rebind };
          const recorded = sourcesFor(choice, look, []);
          // The same body in the same component: the placement the step, or an earlier rebind, recorded for it stands.
          const pick = placedPick(s);
          const placement = pick && refKey(pick.ref) === refKey(ref) ? pickedPlacement(this.folded, s, ref, pick.key) : undefined;
          const centred = res && "rebind" in res && res.centred ? { centred: true as const } : null;
          entries.push({ kind: "resolution", conflictKey: key, choice: json(choice), ...(placement !== undefined || centred ? { decided: json({ rebind, ...(placement !== undefined ? { placement } : {}), ...centred }) } : {}), ...(recorded.length ? { sources: json(recorded) } : {}), ...(mapped.moved ? { match: "moved" as const } : {}), ...this.entryMeta(next()) });
          done.add(key);
          owner = s.stepId;
          if (mapped.moved) {
            for (const imp of matches.keys()) {
              const top = importOf.get(imp)!;
              moved.set(top, [...(moved.get(top) ?? []), { step: s.stepId, from: named(binding), to: mapped.role }]);
            }
          }
        }
      }
      if (!entries.length) break;
      // One replay for the pass: every entry but the last appended as it is (a resolution needs no sources of an op's).
      for (const e of entries.slice(0, -1)) this.log.append(this.unit !== null ? { ...e, unit: this.unit } : e);
      const r = this.appendEntry(entries.at(-1)!, next(), owner);
      if (!r.ok) return r;
      last = r.value;
    }
    // A clearance's faces, once the steps they name are rebuilt: a requirement has no resolutions, so the update amends
    // it, all of its faces on a changed file matched or none (the others stay a conflict to pick again). The amend sends
    // the faces it holds and records the file each was matched to. It changes only face roles, each to the face matched
    // for it, so it is no weakening and is not asked why (amendRequirement's `loosens`); the same change sent by anyone
    // else still is.
    const look = this.sourceLookup();
    const amends: Entry[] = [];
    for (const req of this.folded.requirements ?? []) {
      if (this.folded.retracted.has(req.stepId)) continue;
      const own = new Map(recordedSources(req).map((x) => [refKey(x), x]));
      if (!own.size) continue;
      const picks = recordedPicked(req), sides = [req.decided?.["a"], req.decided?.["b"]].filter((m): m is string => typeof m === "string");
      const roles = new Map<string, string>();
      const matched: { step: string; from: string; to: string }[] = [];
      const turned: { step: string; from: string; to: string; tops: string[] }[] = [];
      let whole = true;
      for (const ref of entityRefsIn(req.params)) {
        const key = refKey(ref);
        const sources = own.get(key);
        if (!sources) continue;
        const matches = changedMatches(sources, look);
        if (matches === "none") continue;
        // The face it meant, which an edit before the update may have given another name.
        const side = sides.find((m) => prior.parts.get(ref.step)?.some((x) => x.maker === m)), role = ref.role;
        const meant = side === undefined || role === undefined ? role : (this.replayer.pickedRole(prior, side, { step: ref.step, role }, picks.get(key)?.among ?? null) ?? undefined);
        const mapped = matches !== "unmatched" && meant !== undefined ? mapReference({ ...ref, role: meant }, matches, topologyOf(prior, ref.step), topologyOf(this.state, ref.step), (id) => look.step(id) !== undefined) : null;
        if (!mapped) {
          whole = false;
          break;
        }
        roles.set(key, mapped.role);
        matched.push({ step: ref.step, from: named(ref), to: mapped.role });
        if (mapped.moved) turned.push({ step: req.stepId, from: named(ref), to: mapped.role, tops: [...(matches as Map<string, FaceMatch>).keys()].map((imp) => importOf.get(imp)!) });
      }
      if (!whole || !roles.size) continue;
      const moveRefs = (v: unknown): unknown => {
        if (Array.isArray(v)) return v.map(moveRefs);
        if (v === null || typeof v !== "object") return v;
        const o = v as Record<string, unknown>;
        if (typeof o["step"] === "string" && typeof o["role"] === "string") return { ...o, role: roles.get(refKey({ step: o["step"], role: o["role"] })) ?? o["role"] };
        return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, moveRefs(x)]));
      };
      const params = Object.fromEntries((["a_faces", "b_faces", "along"] as const).filter((k) => req.params[k] !== undefined && req.params[k] !== null).map((k) => [k, moveRefs(req.params[k])]));
      const d = req.decided as Record<string, unknown> | undefined;
      const makers = Object.fromEntries((["a", "b"] as const).filter((k) => typeof d?.[k] === "string").map((k) => [k, d![k]]));
      // `matched`: each face's role before and after, also one that stayed, so the history shows what the update moved.
      amends.push({ kind: "amend", stepId: req.stepId, params: json(params), decided: { ...makers, matched: json(matched) } as Decided, ...this.entryMeta(next()) });
      for (const t of turned) for (const top of t.tops) moved.set(top, [...(moved.get(top) ?? []), { step: t.step, from: t.from, to: t.to }]);
    }
    if (amends.length) {
      for (const e of amends.slice(0, -1)) {
        const sourced = this.withPicked(this.withSources(e));
        this.log.append(this.unit !== null ? { ...sourced, unit: this.unit } : sourced);
      }
      const e = amends.at(-1)!;
      const r = this.appendEntry(e, next(), (e as { stepId: string }).stepId);
      if (!r.ok) return r;
      last = r.value;
    }
    return ok({ last, moved });
  }

  /** A reference as its step meant it when it landed: a fillet's edge picked by index as the edge's role it recorded
   *  (recordedPicks), so the matching can follow it; any other reference as it is. */
  private meantRef(s: FoldedStep, ref: EntityRef): EntityRef {
    if (ref.role !== undefined || ref.index === undefined) return ref;
    const picks = EDGE_BLENDS.has(s.command) ? parseFilletEdges(s.params["edges"]) : null;
    const meant = picks && !picks.all ? (recordedPicks(s) as EntityRef[] | undefined) : undefined;
    const i = picks && meant ? picks.refs.findIndex((r) => r.step === ref.step && r.index === ref.index && r.role === undefined) : -1;
    const role = i >= 0 ? meant![i]?.role : undefined;
    return role !== undefined && meant![i]!.step === ref.step ? { step: ref.step, role } : ref;
  }

  /** One import's report (decision 56): what the matching kept, added and lost, by name, and what the update left to pick. */
  private linkReport(
    w: { step: FoldedStep; comp: string; name: string; plan: LinkPlan | null; u: { link?: LinkRecord | null } },
    snap: { readonly generated: ReadonlyMap<string, FoldedStep>; readonly userMoved: ReadonlySet<string>; readonly oldProps: Record<string, string> },
    matcher: LinkMatcher,
    moved: ReadonlyMap<string, { step: string; from: string; to: string }[]>,
  ): LinkReport {
    const { generated: before, userMoved, oldProps } = snap;
    const after = this.generatedByLocal(w.step.stepId);
    const nameOf = (s: FoldedStep | undefined) => (s && typeof s.params["name"] === "string" ? s.params["name"] : s?.stepId ?? "");
    const bodyName = (local: string, map: ReadonlyMap<string, FoldedStep>) => {
      const s = map.get(local);
      if (!s) return local;
      return [...this.state.bodies].find(([, b]) => b.maker === s.stepId || b.step === s.stepId)?.[0] ?? nameOf(s);
    };
    const placementName = (local: string, map: ReadonlyMap<string, FoldedStep>) => {
      const s = map.get(local);
      if (!s) return local;
      return s.command === "occurrence.copy" ? `${this.componentNameOf(String(s.params["component"]))} (${s.stepId})` : nameOf(s);
    };
    const plan = w.plan;
    const exists = (map: ReadonlyMap<string, FoldedStep>, command: string) => (l: string) => map.get(l)?.command === command;
    const placements = {
      kept: (plan?.placements.kept ?? []).filter(exists(after, "occurrence.copy")).map((l) => placementName(l, after)),
      new: (plan?.placements.added ?? []).filter(exists(after, "occurrence.copy")).map((l) => placementName(l, after)),
      gone: (plan?.placements.gone ?? []).filter(exists(before, "occurrence.copy")).map((l) => placementName(l, before)),
      user_moved: [...userMoved].filter((l) => after.has(l)).map((l) => placementName(l, after)),
    };
    let faces = { kept: 0, moved: 0, new: 0, gone: 0 };
    for (const { from, to } of plan?.bodies.kept.values() ?? []) {
      const m = matcher.faceMatch(from, to);
      if (!m) continue;
      faces = { kept: faces.kept + m.map.size - m.moved.size, moved: faces.moved + m.moved.size, new: faces.new + m.added.length, gone: faces.gone + m.gone.length + m.ambiguous.length };
    }
    const now = this.folded.steps.find((s) => s.stepId === w.step.stepId)!.params;
    const newProps = this.stepRootProperties(matcher, String(now["path"]), w.step.params["up"] === "y" ? "y" : "z", now["complex_unit_factors"] === true);
    const shown = this.state.components.get(w.comp)?.metadata ?? {};
    const properties = [...new Set([...Object.keys(oldProps), ...Object.keys(newProps)])].sort().filter((k) => oldProps[k] !== newProps[k]).map((k) => ({ property: k, from: oldProps[k] ?? null, to: newProps[k] ?? null, hidden: shown[k] !== (newProps[k] ?? undefined) }));
    const mine = new Set([...before.values(), ...after.values()].map((s) => s.stepId));
    const conflicts = this.state.steps.filter((s) => s.status === "conflict" && !mine.has(s.stepId)).map((s) => this.folded.steps.find((f) => f.stepId === s.stepId)!).filter((s) => recordedSources(s).some((x) => Object.keys(x.imports).some((imp) => mine.has(imp))) || [...(this.folded.resolutionSources ?? [])].some(([k, v]) => k.startsWith(`${s.stepId}:`) && parseSources(v).some((x) => Object.keys(x.imports).some((imp) => mine.has(imp))))).map((s) => s.stepId);
    // A clearance whose faces the update could not all match is a conflict of the requirement's own.
    for (const v of this.state.requirements) {
      if (v.status !== "conflict") continue;
      const req = this.folded.requirements?.find((r) => r.stepId === v.step);
      if (req && recordedSources(req).some((x) => Object.keys(x.imports).some((imp) => mine.has(imp)))) conflicts.push(v.step);
    }
    const link = (this.folded.steps.find((s) => s.stepId === w.step.stepId)!.params["link"] ?? null) as LinkRecord | null;
    return {
      component: w.comp,
      name: w.name,
      step: w.step.stepId,
      file: link && typeof link === "object" ? link.file : null,
      parts: {
        kept: (plan?.parts.kept ?? []).filter(exists(after, "component.create")).map((l) => nameOf(after.get(l))),
        new: (plan?.parts.added ?? []).filter(exists(after, "component.create")).map((l) => nameOf(after.get(l))),
        gone: (plan?.parts.gone ?? []).filter(exists(before, "component.create")).map((l) => nameOf(before.get(l))),
      },
      placements,
      bodies: {
        kept: [...(plan?.bodies.kept.keys() ?? [])].map((l) => bodyName(l, after)),
        new: (plan?.bodies.added ?? []).map((l) => bodyName(l, after)),
        gone: (plan?.bodies.gone ?? []).map((l) => nameOf(before.get(l))),
      },
      faces,
      properties,
      conflicts,
      moved_refs: moved.get(w.step.stepId) ?? [],
    };
  }

  /**
   * component.break_link (upstream component_link.rs break_link, at b01cd951): a linked STEP component unlinked by an
   * amend that removes its import's `link`. A STEP file has no history, so the bodies, their faces and every reference
   * stay as they are, imported bodies now; upstream's notice says so.
   */
  private breakLink(params: Record<string, unknown>, meta: Meta): Result<OpResult> {
    const id = "component.break_link";
    const def = REGISTRY.get(id)!;
    const bad = validate(id, def.params, params);
    if (bad) return fail(bad);
    const c = resolveComponent(this.state, params["component"]);
    if ("error" in c) return fail(badParams(id, "/component", c.error, params["component"]));
    const isLiveLink = (s: (typeof this.folded.steps)[number]) => s.command === "file.insert_step" && !this.folded.retracted.has(s.stepId) && !this.state.deletedSteps.has(s.stepId) && s.params["link"] !== undefined && typeof s.params["link"] !== "boolean";
    let step = this.folded.steps.find((s) => isLiveLink(s) && s.decided?.["component"] === c.id);
    if (!step && c.id === ROOT_COMPONENT) {
      // Matches component.links's fallback for a linked import whose own component was deleted while kept in history.
      const orphaned = this.folded.steps.filter((s) => isLiveLink(s) && !(typeof s.decided?.["component"] === "string" && this.state.components.has(s.decided["component"])));
      if (orphaned.length === 1) step = orphaned[0];
    }
    const link = step?.params["link"];
    if (!step || link === undefined || typeof link === "boolean") return fail(badParams(id, "/component", "a linked component (component.links lists them)", params["component"]));
    const name = this.componentNameOf(c.id);
    const r = this.rebuildExtension(REGISTRY.get("file.insert_step")!, step.stepId, { link: null }, meta);
    if (!r.ok) return r;
    return ok({ ...r.value, component: c.id, break_link: { component: c.id, path: (link as LinkRecord).file, history: false, features: [], components: 0, parameters: [], renamed_parameters: [], nested_links: [], notices: [`${name} was linked to a file a STEP reader or an importer read, which has no history: it keeps its bodies as imported bodies`], warnings: [] } });
  }

  private retractExtension(stepId: string, meta: Meta): Result<OpResult> {
    const step = this.folded.steps.find((s) => s.stepId === stepId)!;
    const owned = Object.entries((step.decided?.["generated"] ?? {}) as Record<string, unknown>)
      .filter((pair): pair is [string, string] => typeof pair[1] === "string" && this.folded.steps.some((s) => s.stepId === pair[1] && s.owner === stepId && s.local === pair[0]))
      .map(([, id]) => id);
    const rawOwnComp = typeof step.decided?.["component"] === "string" ? step.decided["component"] : undefined;
    const ownCompStep = rawOwnComp ? this.folded.steps.find((s) => s.stepId === rawOwnComp && s.command === "component.create" && s.owner === stepId && s.local === "$component") : undefined;
    const ownComp = ownCompStep?.stepId;
    const prior = this.state;
    return this.inUnit(meta, (next) => {
      const outer = this.regenerating;
      const outerRetracting = this.retractingExtension;
      this.regenerating = stepId;
      this.retractingExtension = true;
      try {
        // Latest first: a later generated step may read an earlier one.
        for (const id of [...owned].reverse()) {
          if (!this.state.steps.some((s) => s.stepId === id && s.status !== "retracted")) continue;
          const r = this.retract(id, next());
          if (!r.ok) return r;
        }
        if (ownComp && this.state.steps.some((s) => s.stepId === ownComp && s.status !== "retracted")) {
          const r = this.retract(ownComp, next());
          if (!r.ok) return r;
        }
        const r = this.appendEntry({ kind: "retract", stepId, ...this.entryMeta(next()) }, meta, stepId);
        return r.ok ? ok({ ...r.value, ...this.unitBodies(prior), operationId: meta.operationId }) : r;
      } finally {
        this.regenerating = outer;
        this.retractingExtension = outerRetracting;
      }
    });
  }

  /** An op or amend with the files its references to imported bodies were picked on (src/ops/sources.ts), recorded in
   *  its `decided`: a reference the amend leaves as it was keeps the file it was picked on. */
  private withSources(entry: Entry): Entry {
    if (entry.kind !== "op" && entry.kind !== "amend" && entry.kind !== "requirement") return entry;
    const step = entry.kind === "amend" ? this.folded.steps.find((s) => s.stepId === entry.stepId) : undefined;
    const requirement = entry.kind === "amend" && !step ? this.folded.requirements?.find((r) => r.stepId === entry.stepId) : undefined;
    const held = step ?? requirement;
    if (entry.kind === "amend" && !held) return entry;
    let params = entry.params;
    if (held) {
      const merged: Record<string, unknown> = { ...held.params, ...entry.params };
      for (const [k, v] of Object.entries(merged)) if (v === null) delete merged[k];
      params = merged;
    }
    // A look's faces picked by a point are bound to the face's role in its `decided` (appearance.ts FaceTarget): those
    // references were picked on a file too.
    const looked = entry.kind === "op" && isAppearanceStep(entry.command) ? (entry.decided?.["faces"] as unknown[] | undefined) : undefined;
    // A requirement has no resolutions: an amend that sends a face again picks it again, on the file its import reads now
    // (a step's face is picked again by a rebind, and an amend that copies its params keeps the file they were picked on).
    const resent = requirement ? new Set(entityRefsIn(entry.params).map((r) => refKey(r))) : null;
    const before = held ? recordedSources(held).filter((x) => !resent?.has(refKey(x))) : [];
    const sources = sourcesFor(looked ? [params, looked.map((f) => (f as { ref?: unknown }).ref ?? null)] : params, this.sourceLookup(), before);
    // The files are those of the references the entry holds now: an amend that copies the step's decision (a canvas's)
    // carries no record of a face it moved off.
    if (entry.decided === undefined || !(SOURCES in entry.decided)) return sources.length ? { ...entry, decided: { ...(entry.decided ?? {}), [SOURCES]: sources } } : entry;
    const { [SOURCES]: _old, ...rest } = entry.decided;
    void _old;
    if (sources.length) return { ...entry, decided: { ...rest, [SOURCES]: sources } };
    if (Object.keys(rest).length) return { ...entry, decided: rest };
    const { decided: _was, ...bare } = entry;
    void _was;
    return bare;
  }

  /** A step that builds from a sketch's profiles, marked `touches` in its `decided` when it lands, or chooses its profiles
   *  anew, on a sketch where a line and an arc that touch are one along a stretch: it takes the regions found with them
   *  one, where a step recorded without the mark keeps those it was made of (replay.ts foundApart). A copy (keepFrames)
   *  is built as its original was. */
  private withTouches(entry: Entry): Entry {
    if ((entry.kind !== "op" && entry.kind !== "amend") || (this.keepFrames && entry.kind === "op")) return entry;
    const held = entry.kind === "amend" ? this.folded.steps.find((s) => s.stepId === entry.stepId) : undefined;
    const command = entry.kind === "op" ? entry.command : held?.command;
    if (command === undefined || entry.decided?.["touches"] === true) return entry;
    const params = { ...held?.params, ...entry.params };
    const sketches = profileSketches(command, params);
    if (!sketches.length) return entry;
    const chosen = !held || ["sketch", "profiles", "sections", "curves"].some((k) => k in entry.params && canonical(entry.params[k] ?? null) !== canonical(held.params[k] ?? null));
    const touches = (held && !foundApart(held)) || (chosen && sketches.some((id) => {
      const sk = this.state.sketches.get(id);
      return sk !== undefined && this.replayer.profiles(sk).touches === true;
    }));
    return touches ? { ...entry, decided: { ...entry.decided, touches: true } } : entry;
  }

  /** A drag of a circle or arc by its edge alone, marked `whole` in its `decided` as it lands: where the constraints hold
   *  the radius it moves whole, where a drag recorded without the mark asked for the radius (drag.ts DragTarget.whole).
   *  A copy (keepFrames) moves it as its original did. */
  private withWhole(entry: Entry): Entry {
    if ((entry.kind !== "op" && entry.kind !== "amend") || (this.keepFrames && entry.kind === "op")) return entry;
    const held = entry.kind === "amend" ? this.folded.steps.find((s) => s.stepId === entry.stepId) : undefined;
    if ((entry.kind === "op" ? entry.command : held?.command) !== "sketch.drag" || entry.decided?.["whole"] === true) return entry;
    const p: Record<string, unknown> = { ...held?.params, ...entry.params };
    const curve = this.state.sketches.get(String(p["sketch"]))?.model.curves.find((c) => c.id === p["entity"]);
    if ((curve?.type !== "circle" && curve?.type !== "arc") || (Array.isArray(p["with"]) && p["with"].length)) return entry;
    return { ...entry, decided: { ...entry.decided, whole: true } };
  }

  /** An edit of a sketch with an offset of a rounded outline, marked `corners` in its `decided` as it lands: it may give the
   *  outline a corner, which the offset follows (offset.ts ofItsCurves), where one recorded without the mark was refused
   *  there, or a drag stopped (replay.ts keepRounded). A copy (keepFrames) does what its original did. */
  private withCorners(entry: Entry): Entry {
    if ((entry.kind !== "op" && entry.kind !== "amend") || (this.keepFrames && entry.kind === "op")) return entry;
    const held = entry.kind === "amend" ? this.folded.steps.find((s) => s.stepId === entry.stepId) : undefined;
    const command = entry.kind === "op" ? entry.command : held?.command;
    if (command === undefined || !editsSketch(command) || entry.decided?.["corners"] === true) return entry;
    const sketch = entry.params["sketch"] ?? held?.params["sketch"];
    const copies = (d: Decided | undefined) => command === "sketch.offset" && (d?.["sketch"] as SketchDecision | undefined)?.offsets?.some((o) => o.roles) === true;
    if (!this.state.sketches.get(String(sketch))?.model.offsets?.some((o) => o.roles) && !copies(entry.decided) && !copies(held?.decided)) return entry;
    return { ...entry, decided: { ...entry.decided, corners: true } };
  }

  /** The log folded, with which face each requirement picked (PickedFace) where it was saved without that, by 0.9.0 or
   *  before: read from the design as it stood when the face was sent, since any edit after it can have numbered the faces
   *  anew. The log itself is left as it is. */
  private foldOf(log: DocumentLog): Folded {
    const folded = log.fold();
    const missing = (req: FoldedRequirement) => {
      const have = recordedPicked(req);
      return folded.retracted.has(req.stepId) ? [] : entityRefsIn(req.params).filter((ref) => ref.role !== undefined && !have.has(refKey(ref)));
    };
    if (!folded.requirements?.some((req) => missing(req).length)) return folded;
    const path = log.path(), stood = new Map<Entry, ReplayState>();
    return {
      ...folded,
      requirements: folded.requirements.map((req) => {
        const found = missing(req).flatMap((ref) => this.recalled(log, path, stood, req, ref) ?? []);
        return found.length ? { ...req, decided: { ...req.decided, [PICKED]: [...recordedPicked(req).values(), ...found] } } : req;
      }),
    };
  }

  /** Which face `ref` of a requirement was when the last entry that sent it landed; null where that can't be read. `stood`:
   *  the design before each entry asked of so far. */
  private recalled(log: DocumentLog, path: readonly LogEntry[], stood: Map<Entry, ReplayState>, req: FoldedRequirement, ref: EntityRef): PickedFace | null {
    const key = refKey(ref), role = ref.role!;
    const sent = path.filter(({ entry: e }) => (e.kind === "requirement" || e.kind === "amend") && e.stepId === req.stepId && sentFaces(e).has(key)).at(-1);
    if (!sent) return null;
    // Another edit since can have given the requirement another body.
    const makers = [req.decided?.["a"], req.decided?.["b"]], asked = JSON.stringify([key, ...makers.map((m) => m ?? null)]);
    const known = this.replayer.recalls.get(sent.entry) ?? new Map<string, PickedFace | null>();
    this.replayer.recalls.set(sent.entry, known);
    if (!known.has(asked)) {
      let face: PickedFace | null = null;
      try {
        const state = stood.get(sent.entry) ?? this.replayer.replay(log.fold(sent.parent), []);
        stood.set(sent.entry, state);
        face = this.pickedNow(state, makers, { step: ref.step, role });
      } catch (e) {
        // The design opens all the same: the requirement is a conflict then.
        if (!(e instanceof KernelFailure)) throw e;
      }
      known.set(asked, face);
    }
    return known.get(asked)!;
  }

  /** Face `ref` of one of the bodies `makers` made, as it lies in `state` (PickedFace); null where none of them has it. */
  private pickedNow(state: ReplayState, makers: readonly unknown[], ref: { readonly step: string; readonly role: string }): PickedFace | null {
    for (const m of makers) {
      const among = typeof m === "string" ? this.replayer.pickedFace(state, m, ref) : null;
      if (among) return { ...ref, among };
    }
    return null;
  }

  /** A requirement, or an amend of one, with which of several faces of one name each of its faces is (PickedFace): a face
   *  the amend leaves as it was keeps what was recorded, one it sends is picked again. A link update sends every face, and
   *  picked those it `matched`. */
  private withPicked(entry: Entry): Entry {
    if (entry.kind !== "requirement" && entry.kind !== "amend") return entry;
    const held = entry.kind === "amend" ? this.folded.requirements?.find((r) => r.stepId === entry.stepId) : undefined;
    if (entry.kind === "amend" && !held) return entry;
    const params: Record<string, unknown> = { ...(held?.params ?? {}), ...entry.params };
    const before = held ? recordedPicked(held) : new Map<string, PickedFace>(), sent = sentFaces(entry);
    const makers = (["a", "b"] as const).map((k) => entry.decided?.[k] ?? held?.decided?.[k]);
    const picked = entityRefsIn(params).flatMap((ref) =>
      ref.role === undefined ? [] : ((sent.has(refKey(ref)) ? this.pickedNow(this.state, makers, { step: ref.step, role: ref.role }) : before.get(refKey(ref))) ?? []));
    return picked.length ? { ...entry, decided: { ...entry.decided, [PICKED]: picked } } : entry;
  }

  /**
   * An op or amend with the frames its reads of other components' geometry are kept in (frames.ts, step A2, with
   * upstream's conditions there), recorded in its `decided` as the parts stand when it lands: a sketch on another
   * component's face, a mirror in one (`placement`) and a projection's references to another component's sketch (`placements`, by the
   * reference's place in `refs`, null for one read live, such as body geometry), by a step outside the root (pickFrame);
   * an extrude's To face or corner in another component (`to_placement`, the root's too: toPickFrame); an extrude's or a
   * surface extrude's frame for another component's sketch made below their lowest common component (`profile_frame`:
   * profileFrame). An amend keeps what the step recorded unless it picks again: a sketch.create that sends `plane`, a new
   * `to`, new `refs`, or (as upstream recaptures the profile frame) a new `sketch`.
   */
  private withFrames(entry: Entry): Entry {
    if (entry.kind !== "op" && entry.kind !== "amend") return entry;
    if (this.keepRecorded || (this.keepFrames && entry.kind === "op")) return entry;
    const held = entry.kind === "amend" ? this.folded.steps.find((s) => s.stepId === entry.stepId) : undefined;
    if (entry.kind === "amend" && !held) return entry;
    const command = entry.kind === "op" ? entry.command : held!.command;
    const refsOf = stepRefs(command, held ? { ...held.params, ...entry.params } : entry.params);
    if (command !== "sketch.create" && command !== "solid.mirror" && command !== "solid.extrude" && command !== "surface.extrude" && command !== "solid.pipe" && command !== "solid.sweep" && command !== "solid.coil" && !refsOf) return entry;
    let params = entry.params;
    if (held) {
      const merged: Record<string, unknown> = { ...held.params, ...entry.params };
      for (const [k, v] of Object.entries(merged)) if (v === null) delete merged[k];
      params = merged;
    }
    const reader = entry.kind === "op" ? (entry.component ?? ROOT_COMPONENT) : (this.state.stepComponent.get(held!.stepId) ?? held!.component ?? ROOT_COMPONENT);
    const changed = (key: string) => held !== undefined && key in entry.params && canonical(entry.params[key] ?? null) !== canonical(held.params[key] ?? null);
    const frames: Record<string, unknown> = {};
    const record = (key: string, repicked: boolean, capture: () => unknown) => {
      if (held && !repicked) {
        if (held.decided?.[key] !== undefined) frames[key] = held.decided[key];
        return;
      }
      const v = capture();
      if (v !== undefined && v !== null) frames[key] = v;
    };
    // A reference that names a placement (`path`) is frozen where that placement stands, not the first.
    const pick = (src: string | null, from: string = reader, rule: (state: ReplayState, reader: string, source: string, path?: readonly string[]) => Mat34 | null = pickFrame, path?: readonly string[]) => {
      const m = src === null ? null : rule(this.state, from, src, path);
      return m ? tidyMat(m) : null;
    };
    if (command === "sketch.create") {
      const face = parseFacePlane(params["plane"]);
      const onPlane = planeRefOf(params["plane"]);
      record("placement", held !== undefined && "plane" in entry.params, () => onPlane ? pick(this.state.planes.get(onPlane.step)?.component ?? null) : (face ? pick(this.refComponent(face, "faces"), reader, pickFrame, facePlanePath(params["plane"])) : null));
    }
    if (command === "solid.mirror") {
      const face = motionRefs(command, params)[0]?.ref;
      record("placement", changed("plane"), () => (face ? pick(this.refComponent(face, "faces")) : null));
    }
    if (command === "solid.extrude") {
      const to = parseToObject(params["to"]);
      record("to_placement", changed("to"), () => (to && "face" in to ? pick(this.refComponent(to.face, "faces"), reader, toPickFrame) : to && "vertex" in to ? pick(this.refComponent(to.vertex, "vertices"), reader, toPickFrame) : null));
    }
    // Upstream constructor_profile_sketch: an extrude's, a surface extrude's, a sweep's and a coil's profile sketch, a
    // pipe's path sketch.
    if (command === "solid.extrude" || command === "surface.extrude" || command === "solid.sweep" || command === "solid.coil" || command === "solid.pipe") {
      const key = command === "solid.pipe" ? "path_sketch" : "sketch";
      const owner = typeof params[key] === "string" ? this.state.sketches.get(params[key])?.component : undefined;
      record("profile_frame", changed(key), () => {
        const m = owner === undefined ? null : profileFrame(this.state, reader, owner);
        return m ? tidyMat(m) : null;
      });
    }
    if (refsOf) {
      // A sketch edit reads into its sketch, whose component is the reader.
      const into = typeof params["sketch"] === "string" ? (this.state.sketches.get(params["sketch"])?.component ?? reader) : reader;
      const repicked = held !== undefined && canonical(stepRefs(command, params) ?? null) !== canonical(stepRefs(command, held.params) ?? null);
      record("placements", repicked, () => {
        const list = refsOf.map((v) => {
          const r = parseLinkRef(v);
          if (typeof r === "string" || r.kind === "origin" || r.kind === "axis" || r.kind === "plane") return null;
          // Another component's body geometry is read live, between the placements (upstream LinkPlacement): only a
          // reference to another component's sketch keeps the placement it was picked at (Link.sketch_placements).
          if (r.kind !== "sketch") return null;
          const sk = this.state.sketches.get(r.sketch) ?? [...this.state.sketches.values()].find((k) => this.folded.steps.some((s) => s.stepId === k.stepId && s.params["name"] === r.sketch));
          return sk ? pick(sk.component, into, pickFrame, r.path) : null;
        });
        return list.some((m) => m !== null) ? list : null;
      });
    }
    const { placement: _a, placements: _b, to_placement: _c, profile_frame: _d, ...rest } = entry.decided ?? {};
    void _a, void _b, void _c, void _d;
    const decided = { ...rest, ...frames };
    if (Object.keys(decided).length) return { ...entry, decided: json(decided) as Decided };
    const { decided: _was, ...bare } = entry;
    void _was;
    return bare as Entry;
  }

  /**
   * Upstream's refusal of a reference whose `path` names no placement of what it reads (EmbossFace::component_frame and
   * placement_frame: "the placement no longer exists", "belongs to another component"), as BadParams naming the path: a
   * sketch plane's `{face, path}` (sketch.create, canvas.insert) and a projection's references. Null when every path names
   * a placement of the reference's component, or the entry sends none.
   */
  private wrongPath(entry: Entry): ErrorBase | null {
    if (entry.kind !== "op" && entry.kind !== "amend") return null;
    const held = entry.kind === "amend" ? this.folded.steps.find((s) => s.stepId === entry.stepId) : undefined;
    const command = entry.kind === "op" ? entry.command : held?.command;
    if (!command) return null;
    const check = (pointer: string, path: readonly string[], component: string): ErrorBase | null => {
      const at = pathWorld(this.state.occurrences, component, path);
      return "error" in at ? badParams(command, pointer, `occurrence ids from the design down to a placement of ${this.componentNameOf(component)}, which the reference reads (${at.error})`, path) : null;
    };
    const plane = entry.params["plane"];
    const face = (command === "sketch.create" || command === "canvas.insert") ? parseFacePlane(plane) : null;
    const facePath = facePlanePath(plane);
    if (face && facePath) {
      const bad = check("/plane/path", facePath, this.refComponent(face, "faces"));
      if (bad) return bad;
    }
    const refs = "refs" in entry.params ? stepRefs(command, entry.params) : null;
    for (const [i, v] of (refs ?? []).entries()) {
      const r = parseLinkRef(v);
      if (typeof r === "string" || !("path" in r) || !r.path) continue;
      const component = r.kind === "sketch" ? (this.state.sketches.get(r.sketch)?.component ?? ROOT_COMPONENT) : this.refComponent(r.ref, r.kind === "edge" ? "edges" : r.kind === "vertex" ? "vertices" : "faces");
      const bad = check(`/refs/${i}/path`, r.path, component);
      if (bad) return bad;
    }
    return null;
  }

  /** The component of the body a reference `{step, role|index}` names, as the design stands: the body of the step's that
   *  holds the face, edge or corner (its maker's body now), else the step's component. */
  private refComponent(ref: EntityRef, kind: "faces" | "edges" | "vertices"): string {
    const made = this.state.steps.find((s) => s.stepId === ref.step);
    const parts = made?.bodies ?? (made?.bodyName && made.topology ? [{ name: made.bodyName, maker: this.state.makerOf.get(ref.step) ?? ref.step, topology: made.topology }] : []);
    const holds = (p: (typeof parts)[number]) => (p.topology[kind] ?? []).some((i) => (ref.role !== undefined ? i.role === ref.role : i.index === ref.index));
    const part = parts.find(holds) ?? parts[0];
    if (part) {
      for (const b of this.state.bodies.values()) if (b.maker === part.maker) return b.component;
      const byName = this.state.bodies.get(part.name);
      if (byName) return byName.component;
    }
    return this.state.stepComponent.get(ref.step) ?? ROOT_COMPONENT;
  }

  /** The steps and makers a reference's role is traced through to the imports it reaches (src/ops/sources.ts). */
  private sourceLookup(): SourceLookup {
    const steps = new Map(this.folded.steps.map((s) => [s.stepId, s]));
    return { step: (id) => steps.get(id), maker: (id) => this.state.makerOf.get(id) };
  }

  /** The bodies a unit of several entries made, changed and removed since `prior`: an extension step's own entry builds
   *  nothing, so its reply names what its generated steps did. */
  private unitBodies(prior: ReplayState): Pick<OpResult, "created_bodies" | "changed_bodies" | "removed_bodies"> {
    const bodies = [...bodyChanges(prior, this.state)];
    const named = (change: "created" | "changed" | "removed") => bodies.filter(([, c]) => c === change).map(([n]) => n);
    return { created_bodies: named("created"), changed_bodies: named("changed"), removed_bodies: named("removed") };
  }

  /** The meta fields an entry records for `meta`. */
  private entryMeta(meta: Meta): { intent: string; operationId: string; at: string } {
    return { intent: meta.intent, operationId: meta.operationId, at: this.stamp() };
  }

  /**
   * Every mutation runs through here. The meta triad is checked first; a retry (an operationId already
   * committed with the same request, compared in canonical form) returns the committed result before any
   * guard runs, so it can never be refused by state its first attempt changed, nor change state twice. An
   * operationId reused for a different request is refused. A stale expected_revision is a Conflict before
   * any guard reads state the writer has not seen.
   */
  private mutate(id: string, request: unknown, meta: Meta, run: () => Result<OpResult>): Result<OpResult> {
    const bad = metaError(id, meta);
    if (bad) return fail(bad);
    let fingerprint: string;
    try {
      // The whole request: the same operationId with another intent or another expected_revision is not a retry.
      fingerprint = canonical([id, request, meta.intent, meta.expected_revision]);
    } catch {
      return fail(badParams(id, "/", "JSON-serialisable params (no BigInt, no cycles)", "(not serialisable)"));
    }
    const sessionOnly = id === "component.activate" || id === "component.activate.parent";
    const prior = this.draft ? undefined : this.committed.get(meta.operationId);
    if (prior) {
      if (prior.request === fingerprint) {
        if (sessionOnly) {
          if (meta.expected_revision !== this.log.revision) {
            const since = this.log.since(meta.expected_revision);
            const tail = since.slice(-CHANGELOG_LIMIT);
            return fail(conflict(meta.expected_revision, this.log.revision, tail.map(historyEntry), since.length - tail.length));
          }
          if (this.state.openSketch) {
            return fail(disabled(id, `sketch ${this.state.openSketch} is being edited`, "sketch.finish"));
          }
          const target = prior.result.active;
          if (typeof target === "string" && (target === ROOT_COMPONENT || this.state.components.has(target))) {
            this._activeComponent = target;
            this._activePath = Array.isArray(prior.result.active_path) ? [...prior.result.active_path] : [];
            return ok(structuredClone(prior.result));
          }
          // Component no longer exists: fall through to re-run against live state.
        } else {
          return ok(structuredClone(prior.result));
        }
      } else {
        return fail(badParams(id, "/operationId", `a fresh operationId (this one committed a different request at revision ${prior.result.revision})`, meta.operationId));
      }
    }
    // A result too old to keep still has its entry: the operationId is spent, whatever the request.
    const landed = this.log.findOperation(meta.operationId);
    if (landed) return fail(badParams(id, "/operationId", `a fresh operationId (this one committed at revision ${landed.revision}; its result is no longer kept)`, meta.operationId));
    if (meta.expected_revision !== this.log.revision) {
      const since = this.log.since(meta.expected_revision);
      const tail = since.slice(-CHANGELOG_LIMIT);
      return fail(conflict(meta.expected_revision, this.log.revision, tail.map(historyEntry), since.length - tail.length));
    }
    // It would be built on bodies that are gone.
    if (this.outdated) return fail(designNotBuilt(id));
    // A dialog's call that its preview built ahead: the preview notes the step id, OK of the same call takes it.
    const ahead = AHEAD_COMMANDS.has(id) && this.aheadMint === null && (!this.draft || this.previewing) && !this.unit;
    if (ahead) this.aheadMint = { key: canonical([id, request, this.log.revision]), preview: this.previewing };
    let r: Result<OpResult>, threw: { readonly e: unknown } | null = null;
    const outermost = this.rawFolded === null;
    // What a crash of the kernel left of a change is no change: nothing of it lands.
    const kernel = outermost && !this.draft ? restartsOf(this.kernel) : null;
    const back = kernel && kernel.crashed === null ? this.wayBack() : null;
    if (outermost) {
      this.rawFolded = this.folded;
      this.folded = this.evaluatedView(this.folded);
    }
    try {
      r = run();
    } catch (e) {
      threw = { e };
    } finally {
      if (ahead) this.aheadMint = null;
      if (outermost) {
        this.folded = this.rawFolded!;
        this.rawFolded = null;
      }
    }
    const crash = back && kernel?.crashed;
    if (crash) {
      back();
      return fail(kernelCrashed(id, crash));
    }
    if (threw) {
      // Its entry can be in the log already.
      back?.();
      throw threw.e;
    }
    r = r!;
    if (r.ok && !this.draft) {
      this.committed.set(meta.operationId, { result: structuredClone(r.value), request: fingerprint });
      if (this.committed.size > COMMITTED_LIMIT) this.committed.delete(this.committed.keys().next().value!);
    }
    return r;
  }

  /** The sketch a sketch op edits: the open sketch, named or implied. */
  private editedSketch(id: string, named: string | undefined): Result<string> {
    const open = this.state.openSketch;
    if (!open) return fail(disabled(id, "no sketch is being edited", "sketch.create"));
    if (named !== undefined && named !== open) return fail(badParams(id, "/sketch", `the open sketch ${open} (sketch.edit opens a finished one)`, named));
    return ok(open);
  }

  /**
   * A sketch plane as a step records it: a face picked by index named by its role (an extrude's faces are indexed by
   * position), refused when its step built no body or has no such face, or when the body comes after the sketch being
   * redefined (`sketch`: a new plane may only depend on geometry before it, as upstream's redefine_sketch); and the flip it
   * takes, `"x"` or `"y"`: the one asked for, or for a redefine without one, the one that keeps the sketch facing the way
   * it did (`now`, its present frame; upstream keep_facing, #12705). A face takes no flip (paramsError).
   */
  private placedPlane(id: string, plane: unknown, flip: unknown, now?: Frame, sketch?: string, comp: string = this._activeComponent): Result<{ plane: unknown; flip?: "x" | "y" }> {
    const face = parseFacePlane(plane);
    if (face) {
      const producer = this.state.steps.find((s) => s.stepId === face.step);
      if (!producer?.topology) return fail(unresolvedReference(face, face.step, this.state.steps.filter((s) => s.topology).map((s) => s.stepId), "steps"));
      const unstable = positionalRoles(id, "/plane/face/step", producer, "face", face.step);
      if (unstable) return fail(unstable);
      const hit = producer.topology.faces.find((f) => (face.role !== undefined ? f.role === face.role : f.index === face.index));
      if (!hit) return fail(unresolvedReference(face, face.step, producer.topology.faces.map((f) => f.role)));
      const numbered = numberedRole(id, "/plane/face", hit.role, "face", face.step);
      if (numbered) return fail(numbered);
      if (sketch !== undefined) {
        const order = this.folded.steps.map((s) => s.stepId);
        if (order.indexOf(face.step) > order.indexOf(sketch)) return fail(badParams(id, "/plane/face", `a face of a body built before sketch ${sketch}: a sketch may only sit on geometry before it`, plane));
      }
      const path = facePlanePath(plane);
      return ok({ plane: { face: { step: face.step, role: hit.role }, ...(path ? { path: [...path] } : {}) } });
    }
    let frame = resolveFrame(plane);
    const built = planeRefOf(plane) ? this.planeByKey(String(plane), comp) : null;
    if (built) {
      if (sketch !== undefined) {
        const order = this.folded.steps.map((s) => s.stepId);
        if (order.indexOf(built.stepId) > order.indexOf(sketch)) return fail(badParams(id, "/plane", `a construction plane made before sketch ${sketch}: a sketch may only sit on geometry before it`, plane));
      }
      plane = built.stepId;
      // Seen from the sketch's component, whose frame `now` is in.
      frame = built.component === comp ? built.frame : placeFrame(transformIn(this.state.occurrences, built.component, comp), built.frame);
    }
    if (!frame) return fail(badParams(id, "/plane", `XY, XZ, YZ, a construction plane by its step id or name (${this.planeChoices(comp)}), {origin, x_dir, y_dir} or {face: {step, role}}`, plane));
    try {
      const axis = flip === undefined && now ? keepFacing(now, frame) : flipAxis(flip, frame);
      return ok({ plane, ...(axis ? { flip: axis } : {}) });
    } catch (e) {
      return fail(badParams(id, "/flip", "true, false, \"x\" or \"y\"", flip));
    }
  }

  /** A Project, Intersect or Include 3D call's references as its step records them: a face, edge or vertex picked by
   *  index named by its role, a sketch named by its name named by its sketch.create step id; refused when a model
   *  reference names a step that built no body, or no such face, edge or vertex. */
  private namedRefs(id: string, p: Record<string, unknown>, comp: string = this._activeComponent): Result<Record<string, unknown>> {
    const list = p["refs"];
    if (!Array.isArray(list)) return ok(p);
    const out: unknown[] = [];
    for (const [i, v] of list.entries()) {
      const r = parseLinkRef(v);
      if (typeof r === "string") return fail(badParams(id, `/refs/${i}`, r, v));
      const named = this.namedRef(id, `/refs/${i}`, r, comp);
      if (!named.ok) return named;
      out.push(refJson(named.value));
    }
    return ok({ ...p, refs: out });
  }

  /** One reference as a step records it (namedRefs): a face, edge or vertex picked by index named by its role, a sketch
   *  named by its name named by its sketch.create step id; refused when it names a step that built no body, or no such
   *  face, edge or vertex. `path`: where it sits in the params. */
  private namedRef(id: string, path: string, r: LinkRef, comp: string = this._activeComponent): Result<LinkRef> {
    if (r.kind === "edge" || r.kind === "face" || r.kind === "vertex" || r.kind === "body") {
      const producer = this.state.steps.find((s) => s.stepId === r.ref.step);
      if (!producer?.topology) return fail(unresolvedReference(r.ref, r.ref.step, this.state.steps.filter((s) => s.topology).map((s) => s.stepId), "steps"));
      if (r.kind === "body") {
        return ok(r);
      }
      const unstable = positionalRoles(id, `${path}/${r.kind}/step`, producer, r.kind, r.ref.step);
      if (unstable) return fail(unstable);
      const items: readonly { index: number; role: string }[] = r.kind === "edge" ? producer.topology.edges : r.kind === "face" ? producer.topology.faces : (producer.topology.vertices ?? []);
      const hit = items.find((x) => (r.ref.role !== undefined ? x.role === r.ref.role : x.index === r.ref.index));
      if (!hit) return fail(unresolvedReference(r.ref, r.ref.step, items.map((x) => x.role)));
      const numbered = numberedRole(id, `${path}/${r.kind}`, hit.role, r.kind, r.ref.step);
      if (numbered) return fail(numbered);
      return ok({ kind: r.kind, ref: { step: r.ref.step, role: hit.role }, ...(r.path ? { path: r.path } : {}) });
    }
    if (r.kind === "sketch") {
      const sk = this.sketchByKey(r.sketch, comp);
      if (!sk) return fail(badParams(id, `${path}/sketch`, `a sketch on the path (no sketch \`${r.sketch}\`)`, r.sketch));
      return ok({ ...r, sketch: sk });
    }
    return ok(r);
  }

  /** A constraint's or dimension's model operands (links.ts modelOperands) as its step records them, each named as
   *  namedRef names a projection's reference; the params unchanged when it has none. */
  private namedOperands(id: string, p: Record<string, unknown>, comp: string = this._activeComponent): Result<Record<string, unknown>> {
    const ops = modelOperands(id, p);
    if (!Array.isArray(ops)) return fail(badParams(id, ops.path, ops.expected, ops.got));
    if (!ops.length) return ok(p);
    const out: Record<string, unknown> = { ...p };
    if (Array.isArray(p["entities"])) out["entities"] = [...p["entities"]];
    for (const o of ops) {
      const path = o.index !== undefined ? `/${o.key}/${o.index}` : `/${o.key}`;
      const named = this.namedRef(id, o.midpoint ? `${path}/midpoint` : path, o.ref, comp);
      if (!named.ok) return named;
      const v = o.midpoint ? { midpoint: refJson(named.value) } : refJson(named.value);
      if (o.index !== undefined) (out["entities"] as unknown[])[o.index] = v;
      else out[o.key] = v;
    }
    // A model edge in `far` is recorded as its entity is (03376f9a2a).
    return ok(farAsEntities(id, p, out));
  }

  /** The step that opened the open sketch's session: its sketch.create, or the last sketch.edit on the path. */
  private openerOf(sketch: string): string {
    const edit = this.folded.steps.filter((s) => s.command === "sketch.edit" && s.params["sketch"] === sketch && !this.folded.retracted.has(s.stepId)).at(-1);
    return edit?.stepId ?? sketch;
  }

  /** The sketch a read names (its sketch.create step id or its name), else the open one (upstream sketch_store::target). */
  private readSketch(id: "sketch.inspect" | "sketch.solve", params: { sketch?: string }): Result<SketchState> {
    const bad = paramsError(id, params);
    if (bad) return fail(bad);
    if (params.sketch === undefined) {
      const open = this.state.openSketch;
      if (!open) return fail(disabled(id, "no sketch is being edited; name one with `sketch`", "sketch.edit"));
      return ok(this.state.sketches.get(open)!);
    }
    const key = this.sketchByKey(params.sketch);
    const sk = key ? this.state.sketches.get(key) : undefined;
    if (!sk) return fail(badParams(id, "/sketch", "a sketch on the path: its sketch.create step id or its name", params.sketch));
    return ok(sk);
  }

  /** sketch.inspect's reply for a sketch on the path. */
  private inspectOf(sk: SketchState): InspectReport {
    const name = this.sketchTitle(sk.stepId, [...this.state.sketches.keys()].indexOf(sk.stepId));
    return inspectSketch({
      id: sk.stepId,
      name,
      frame: sk.frame,
      model: sk.model,
      report: sk.report,
      profiles: this.replayer.profiles(sk).profiles,
      // A sketch past replay.ts DETERMINED_MAX reports determination: "skipped".
      determined: this.replayer.determined(sk.model),
      open: !sk.closed,
    });
  }

  /** A sketch by its sketch.create step id or its name, among the sketches on the path (registry.ts sketchOf, the rule
   *  the reads use too). */
  private sketchByKey(key: string, comp: string = this._activeComponent): string | null {
    return sketchOf({ state: this.state, folded: this.folded, activeComponent: comp }, key);
  }

  /** The sketch on the path in `comp` (default active component), other than `exceptStep`, whose name is `name` with ASCII
   *  case ignored, with its name as stored, or null. Upstream refuses a second sketch by a name in use within a component
   *  (#17968): a reference by that name could otherwise mean either. */
  private sketchNamedLike(name: string, exceptStep?: string, comp: string = this._activeComponent): { stepId: string; name: string } | null {
    const fold = (s: string) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());
    for (const s of this.folded.steps) {
      const held = s.params["name"];
      const sk = this.state.sketches.get(s.stepId);
      if (s.command === "sketch.create" && s.stepId !== exceptStep && sk && sk.component === comp && typeof held === "string" && fold(held) === fold(name)) {
        return { stepId: s.stepId, name: held };
      }
    }
    return null;
  }

  /** Why sketch.cancel may not take the open sketch's session away, or null: the session was finished before (a
   *  sketch.finish for it anywhere in the log after its opener, on the path or undone), or an entry since its opener
   *  concerns something outside the session. The session's own steps are the sketch ops it opened: an extrude that names
   *  the sketch, and a sketch step from before Edit Sketch reopened it, are outside it, so amending or deleting one blocks
   *  the cancel (the cancel retracts only the opener, which would leave that amend in place). */
  private cancelBlocker(sketch: string, opener: string): string | null {
    const all = this.log.all();
    const from = all.findIndex((e) => e.entry.kind === "op" && e.entry.stepId === opener);
    if (all.slice(from + 1).some((e) => e.entry.kind === "op" && e.entry.command === "sketch.finish" && e.entry.params["sketch"] === sketch)) return opener === sketch ? "the sketch was finished before" : "the sketch was finished since Edit Sketch opened it";
    const own = new Set([opener, ...this.folded.steps.filter((s) => s.command.startsWith("sketch.") && sessionOpener(this.folded, s)?.stepId === opener).map((s) => s.stepId)]);
    const path = this.log.path();
    const since = path.slice(path.findIndex((e) => e.entry.kind === "op" && e.entry.stepId === opener) + 1);
    // A design property step concerns no sketch (it builds nothing): one set while the sketch was open stays when the
    // cancel retracts the opener, as upstream keeps the properties outside the timeline. So do a requirement and an
    // intended contact, with their amends and retracts: they build nothing and have no timeline row.
    const inert = new Set([...(this.folded.requirements ?? []).map((r) => r.stepId), ...this.folded.steps.filter((s) => isContactCommand(s.command) || isAppearanceStep(s.command) || isMaterialStep(s.command) || isSectionStep(s.command)).map((s) => s.stepId)]);
    const outside = since.find((e) => !("stepId" in e.entry) || (!own.has(e.entry.stepId) && e.entry.kind !== "requirement" && !inert.has(e.entry.stepId) && !(e.entry.kind === "op" && (isMetadataCommand(e.entry.command) || isParameterCommand(e.entry.command)))));
    return outside ? `something outside the sketch changed since ${opener === sketch ? "it was created" : "Edit Sketch opened it"}` : null;
  }

  /** The sketch.finish steps on the path for a sketch, last one last, with their replay status. */
  private finishesOf(sketch: string): StepResult[] {
    const ids = new Set(this.folded.steps.filter((s) => s.command === "sketch.finish" && s.params["sketch"] === sketch).map((s) => s.stepId));
    return this.state.steps.filter((s) => ids.has(s.stepId) && s.status !== "retracted");
  }

  /** An extrude (an emboss, an engrave, a hole, a surface extrude, a pipe, a sweep, a coil: `command`) may build from a sketch.create that built and whose last finish solved, in any component (step A2). The commands main's surface tools added (#86: a revolve, a loft, a surface revolve, sweep, loft, patch, trim or boundary) pass `comp` and still keep to it until A2 reaches them. */
  private sketchError(sketch: string, command: "solid.extrude" | "solid.emboss" | "solid.engrave" | "solid.hole" | "solid.pipe" | "solid.sweep" | "solid.coil" | WallCommand | "surface.extrude" | "solid.revolve" | "solid.loft" | "surface.revolve" | "surface.sweep" | "surface.loft" | "surface.patch" | "surface.trim" | "surface.boundary" | "solid.split_body" = "solid.extrude", comp?: string): ErrorBase | null {
    const create = this.state.steps.find((s) => s.stepId === sketch && s.command === "sketch.create");
    const sk = this.state.sketches.get(sketch);
    if (!create || create.status !== "ok" || this.state.deletedSteps.has(sketch) || !sk) {
      const usable = this.state.steps.filter((s) => s.command === "sketch.create" && s.status === "ok" && !this.state.deletedSteps.has(s.stepId) && this.state.sketches.has(s.stepId)).map((s) => s.stepId);
      return unresolvedReference({ step: sketch }, sketch, usable, "sketches");
    }
    if (comp !== undefined && sk.component !== comp) {
      return badParams(command, "/sketch", "a sketch in the active component: cross-component references wait for step A2", sketch);
    }
    const last = this.finishesOf(sketch).at(-1);
    if (!last) return disabled(command, `sketch ${sketch} is not finished`, "sketch.finish");
    if (last.status !== "ok") return disabled(command, `sketch ${sketch} did not solve (${last.error ?? "failed"})`, "an amend or retract of its geometry");
    return null;
  }

  /** One basic solid's step (`solid.box`, `solid.cylinder`, `solid.sphere`, `solid.torus`). */
  private primitive(id: PrimitiveCommand, params: BoxParams | CylinderParams | SphereParams | TorusParams, meta: Meta): Result<OpResult> {
    return this.mutate(id, params, meta, () => this.expressed(id, params, meta, (params, meta) => {
      const bad = paramsError(id, params);
      if (bad) return fail(bad);
      if (this.state.openSketch) return fail(disabled(id, "a sketch is being edited", "sketch.finish"));
      const body = this.solidToolTarget(id, params.operation, params.targets, params.name);
      if ("error" in body) return fail(body.error);
      const p: Record<string, unknown> = { ...Object.fromEntries(Object.entries(params).filter(([, v]) => v !== undefined)), ...(body.name !== undefined ? { name: body.name } : {}) };
      for (const k of primitiveSaidTwice(id, p)) delete p[k];
      return this.commitSolidTool(id, p, meta, composeDecided(undefined, this.targetsDecision(p)));
    }));
  }

  /** One step of thin walls along curves (`solid.rib`, `solid.web`). */
  private wall(id: WallCommand, params: RibParams, meta: Meta): Result<OpResult> {
    // A blank depth is one left out, as upstream's dialog and command take it.
    const sent = params !== null && typeof params === "object" && !Array.isArray(params) && ((params.depth as unknown) === null || (typeof params.depth === "string" && !params.depth.trim())) ? (({ depth: _, ...rest }) => rest)(params) : params;
    return this.mutate(id, sent, meta, () => this.expressed(id, sent, meta, (params, meta) => {
      const bad = paramsError(id, params);
      if (bad) return fail(bad);
      if (this.state.openSketch) return fail(disabled(id, "a sketch is being edited", "sketch.finish"));
      // A sketch named by its name is recorded by its step id, so it may be renamed.
      const sketch = params.sketch === undefined ? this.lastSketch() : (this.sketchByKey(params.sketch) ?? params.sketch);
      if (!sketch) return fail(disabled(id, "no finished sketch on the path", "sketch.create, sketch.line, sketch.finish"));
      const unusable = this.sketchError(sketch, id) ?? this.wallCurvesError(id, sketch, params.curves);
      if (unusable) return fail(unusable);
      const operation = params.operation ?? "join";
      const body = this.solidToolTarget(id, operation, undefined, params.name);
      if ("error" in body) return fail(body.error);
      const p: Record<string, unknown> = { ...Object.fromEntries(Object.entries(params).filter(([, v]) => v !== undefined)), sketch, operation, ...(body.name !== undefined ? { name: body.name } : {}) };
      return this.commitSolidTool(id, p, meta, undefined);
    }));
  }

  /** An amend of a rib or a web as its call would record it: the sketch by its step id, no depth for a blank one, and an
   *  operation taken back as a join. */
  private wallAmend(params: Record<string, unknown>): Record<string, unknown> {
    if (params === null || typeof params !== "object" || Array.isArray(params)) return params;
    const out = { ...params };
    if (typeof out["sketch"] === "string") out["sketch"] = this.sketchByKey(out["sketch"]) ?? out["sketch"];
    if (typeof out["depth"] === "string" && !out["depth"].trim()) out["depth"] = null;
    if (out["operation"] === null) out["operation"] = "join";
    return out;
  }

  /** Curves of a rib or a web the sketch does not have (a construction curve carries a wall too, as upstream's). */
  private wallCurvesError(id: string, sketch: string, curves: unknown): ErrorBase | null {
    const sk = this.state.sketches.get(sketch);
    if (!sk || !Array.isArray(curves)) return null;
    const i = curves.findIndex((c) => !sk.model.curves.some((x) => x.id === c));
    if (i < 0) return null;
    const have = sk.model.curves.map((x) => x.id);
    return badParams(id, `/curves/${i}`, `a curve of sketch ${sketch} (${have.slice(0, 20).join(", ") || "none"}${have.length > 20 ? ", …" : ""})`, curves[i]);
  }

  /** Shared target/body/name validation for solid tool builders (`solid.pipe`, `solid.sweep`, `solid.coil`, the basic
   *  solids). */
  private solidToolTarget(id: "solid.pipe" | "solid.sweep" | "solid.coil" | WallCommand | PrimitiveCommand, op: "new" | "join" | "cut" | "intersect" | undefined, targets: readonly string[] | undefined, givenName: string | undefined, features?: readonly string[]): { readonly name: string | undefined } | { readonly error: ErrorBase } {
    const operation = op ?? "new";
    const targetErr = this.targetsError(id, "/targets", targets) ?? this.featuresError(id, { target_features: features });
    if (targetErr) return { error: targetErr };
    const named = targets !== undefined || features !== undefined;
    if ((operation === "cut" || operation === "intersect") && !named && !this.hasBodyInComponent()) return { error: disabled(id, `no body to ${operation}`, `${id} with operation new`) };
    if (operation === "intersect" && !named && !this.hasSolidBody()) return { error: disabled(id, "no solid body to intersect: the design has only surface bodies", "operation new") };
    const makes = operation === "new" || (operation === "join" && !named && !this.hasSolidBody());
    if (givenName !== undefined && !makes) return { error: badParams(id, "/name", "absent: a join while the design has bodies joins the bodies it touches and makes none to name", givenName) };
    const name = givenName ?? (makes ? this.freshBodyName() : undefined);
    const taken = this.namesHeld();
    if (name !== undefined && taken.has(name)) return { error: badParams(id, "/name", `a name no other body uses (taken: ${[...taken].join(", ")})`, name) };
    return { name };
  }

  /** What a pipe or a sweep records along several curves, or along one with a corner in it: that the corners of its path are
   *  upstream's mitres, `mitred` (smlib_sweeps.rs cornered). A step without it keeps the shape it was saved with
   *  (GeometryKernel.sweepPath `asSaved`). */
  private withMitres(decided: Decided | undefined, params: Record<string, unknown>): Decided | undefined {
    const path: unknown = params["path"];
    if (!Array.isArray(path) || (path.length < 2 && !this.cornerIn(params["path_sketch"], path[0]))) return decided;
    return { ...(decided ?? {}), mitred: true };
  }

  /** Whether one curve of a path (a curve id of `home`, or {sketch, curve}) turns a corner: a spline that comes back to its
   *  start there, or a drawing's spline of straight pieces. */
  private cornerIn(home: unknown, entry: unknown): boolean {
    const { sketch, curve } = typeof entry === "object" && entry !== null ? (entry as { sketch?: unknown; curve?: unknown }) : { sketch: home, curve: entry };
    const sk = this.state.sketches.get(String(sketch)), read = sk && pathCurves(sk.model, sk.frame, null, [String(curve)]);
    return Array.isArray(read) && read.some((c) => c.pieces.length > 0 && hasCorner(c.pieces));
  }

  /** Trial-then-append helper shared by `solid.pipe`, `solid.sweep`, `solid.coil` and the basic solids. */
  private commitSolidTool(id: "solid.pipe" | "solid.sweep" | "solid.coil" | WallCommand | PrimitiveCommand, p: Record<string, unknown>, meta: Meta, decided: Decided | undefined): Result<OpResult> {
    const stepId = this.mintStep();
    const tried = this.trial(id, () => this.appendOp(id, p, meta, stepId, decided), stepId);
    if ("error" in tried) return fail(tried.error);
    return this.appendOp(id, p, meta, stepId, decided);
  }

  /** A path curve the sketch has neither as a curve nor as a 3D wire, refused before anything lands (upstream's
   *  "unknown path curve" on the timeline, here at once). */
  private pathCurvesError(id: string, sketch: string, path: readonly string[]): ErrorBase | null {
    const sk = this.state.sketches.get(sketch);
    if (!sk) return null;
    const point = path.findIndex((c) => isPointWire(wireById(sk.model, c)));
    if (point >= 0) return badParams(id, `/path/${point}`, `a curve: \`${path[point]}\` is a 3D point, which a path cannot follow`, path[point]);
    const i = path.findIndex((c) => !sk.model.curves.some((x) => x.id === c) && !wireById(sk.model, c));
    if (i < 0) return null;
    const have = [...sk.model.curves.map((x) => x.id), ...(sk.model.wires ?? []).map((w) => w.id)];
    return badParams(id, `/path/${i}`, `unknown path curve \`${path[i]}\`: a curve or 3D wire of sketch ${sketch} (${have.slice(0, 20).join(", ") || "none"})`, path[i]);
  }

  /** A sweep's path entries its sketches do not have: a bare id is a curve or 3D wire of `pathSketch`, `{sketch, curve}`
   *  one of that sketch. */
  private sweepPathError(id: string, pathSketch: string, path: readonly SweepPathEntry[]): ErrorBase | null {
    const home = this.sketchByKey(pathSketch) ?? pathSketch;
    const listed = new Set<string>();
    for (let i = 0; i < path.length; i++) {
      const e = path[i]!;
      const sketch = typeof e === "string" ? pathSketch : e.sketch;
      const curve = typeof e === "string" ? e : e.curve;
      // Each curve once, however it is named: a bare id and {sketch: path_sketch, curve} (by id or by name) are one curve.
      const key = canonical([typeof e === "string" ? home : (this.sketchByKey(e.sketch) ?? e.sketch), curve]);
      if (listed.has(key)) return badParams(id, `/path/${i}`, "each curve once", typeof e === "string" ? e : brief(e));
      listed.add(key);
      const sk = this.state.sketches.get(sketch);
      const at = typeof e === "string" ? `/path/${i}` : `/path/${i}/curve`;
      if (sk && isPointWire(wireById(sk.model, curve))) return badParams(id, at, `a curve: \`${curve}\` is a 3D point, which a path cannot follow`, curve);
      if (!sk || sk.model.curves.some((x) => x.id === curve) || wireById(sk.model, curve)) continue;
      const have = [...sk.model.curves.map((x) => x.id), ...(sk.model.wires ?? []).map((w) => w.id)];
      return badParams(id, at, `unknown path curve \`${curve}\`: a curve or 3D wire of sketch ${sketch} (${have.slice(0, 20).join(", ") || "none"})`, curve);
    }
    return null;
  }

  /** Picked curves the sketch does not have, or construction curves (they bound nothing and sweep nothing), refused
   *  before anything lands. */
  private curvesError(id: string, sketch: string, curves: unknown): ErrorBase | null {
    const sk = this.state.sketches.get(sketch);
    if (!sk || !Array.isArray(curves)) return null;
    const i = curves.findIndex((c) => !sk.model.curves.some((x) => x.id === c && !x.construction));
    if (i < 0) return null;
    const have = sk.model.curves.filter((x) => !x.construction).map((x) => x.id);
    return badParams(id, `/curves/${i}`, `a curve of sketch ${sketch} that is not construction geometry (${have.slice(0, 20).join(", ") || "none"}${have.length > 20 ? ", …" : ""})`, curves[i]);
  }

  /** A surface of every profile (no `curves`) of a sketch that has none, refused with what to list instead. */
  private sheetProfilesError(id: string, sketch: string, curves: unknown): ErrorBase | null {
    const sk = this.state.sketches.get(sketch);
    const why = sk && !(Array.isArray(curves) && curves.length) ? noSheetProfile(sk.model, this.replayer.profiles(sk)) : null;
    return why === null ? null : { code: "BadParams", what: `${id}: ${why}`, recovery: "fix the arguments and retry; nothing was changed", sideEffects: "none", context: { id, pointer: "/curves" } };
  }

  /** One body to stitch on its own: a surface body whose shells close (a stitch's `stays_surface`), which a stitch makes a
   *  solid. Any other has nothing to be sewn to. */
  private stitchAloneError(id: string, names: unknown): ErrorBase | null {
    if (!Array.isArray(names) || names.length !== 1) return null;
    const b = this.state.bodies.get(String(names[0]));
    if (b && !isMeshBody(b.body) && this.replayer.closedShell(b.body)) return null;
    return badParams(id, "/bodies", `a list of 2 to ${MAX_BODY_REFS} surface body names (one alone only where its faces close: a stitch makes a solid of it)`, names);
  }

  /** A body thicken may grow: one on the path (in any component) that is a surface body (open edges, or a closed shell
   *  kept a surface). */
  private surfaceBodyError(id: string, pointer: string, name: string): ErrorBase | null {
    const b = this.state.bodies.get(name);
    if (!b) return badParams(id, pointer, `a body on the path (${[...this.state.bodies.keys()].join(", ") || "no bodies"})`, name);
    if (isMeshBody(b.body)) return badParams(id, pointer, `a surface body (one with open edges): ${name} is a mesh body, and ${id} needs an exact surface`, name);
    if (this.replayer.measure(b.body).closed) return badParams(id, pointer, `a surface body (one with open edges): ${name} is closed already`, name);
    return null;
  }

  /** Profile picks the sketch cannot take, refused before anything lands (upstream #5023): more picks than it has
   *  profiles, or an index it does not have. A repeated index is refused with the params (paramsError); a region picked
   *  twice through an index and a {curves} pick still fails the step. */
  private profilePicksError(id: string, sketch: string, profiles: unknown): ErrorBase | null {
    const sk = this.state.sketches.get(sketch);
    if (!sk || !Array.isArray(profiles)) return null;
    const have = this.replayer.profiles(sk).profiles.length; // cached by the sketch's hash, as the UI snapshot reads them
    if (profiles.length > have) return badParams(id, "/profiles", `at most ${have} picks: sketch ${sketch} has ${have} profile${have === 1 ? "" : "s"}`, `${profiles.length} picks`);
    const i = profiles.findIndex((x) => Number.isInteger(x) && (x as number) >= have);
    return i < 0 ? null : badParams(id, `/profiles/${i}`, `a profile index below ${have}: sketch ${sketch} has ${have} profile${have === 1 ? "" : "s"}`, profiles[i]);
  }

  /** The sketch of the last sketch.finish on the path in `comp` (default active component), whatever its status (an unsolved one is refused, never skipped). */
  private lastSketch(comp: string = this._activeComponent): string | null {
    const finishIds = new Set(this.state.steps.filter((s) => s.command === "sketch.finish" && s.status !== "retracted").map((s) => s.stepId));
    const last = this.folded.steps.filter((s) => finishIds.has(s.stepId) && this.state.sketches.get(String(s.params["sketch"]))?.component === comp).at(-1);
    return last ? String(last.params["sketch"]) : null;
  }

  /** A later sketch.create on the path than the given finish step, if any. */
  private laterSketch(finishStep: string): string | null {
    const order = this.folded.steps.map((s) => s.stepId);
    const at = order.indexOf(finishStep);
    const retractedByRes = new Set(this.state.steps.filter((r) => r.status === "retracted").map((r) => r.stepId));
    const later = this.folded.steps.slice(at + 1).find(
      (s) => s.command === "sketch.create" && !this.folded.retracted.has(s.stepId) && !(retractedByRes.has(s.stepId) && !this.state.deletedSteps.has(s.stepId)),
    );
    return later?.stepId ?? null;
  }

  /**
   * A toggle_driven amend's value read as a value edit reads it: from the side the point is on now, a negative value
   * turning it over and a positive one keeping it (upstream's parameters.change after the step's flip). The step replays
   * from the sketch before it, so its value is recorded signed as whether that replay flips: the recorded flip, turned
   * over by a negative value. Only for a sided distance: a size is never negative, and an angle's sign is its own.
   */
  private toggledValueOnAmend(step: FoldedStep, params: Record<string, unknown>): Record<string, unknown> {
    const v = params["value"], was = step.params["value"];
    if (typeof v !== "number" || typeof was !== "number" || !(was < 0)) return params;
    const k = this.sketches().find((s) => s.stepId === step.params["sketch"])?.constraints.find((c) => c.id === step.params["constraint"])?.kind;
    if (!k || !isDimension(k) || isAngle(k) || !flipsWhenNegative(k)) return params;
    return { ...params, value: -v };
  }

  /**
   * The decision an amend records without trying the step, or undefined when the amended step decides afresh (a sketch
   * edit's trial then supplies it). Keys sent back unchanged change nothing. An extrude keeps the regions it recorded
   * unless the amend changes its profiles or its sketch; a fillet's picks it already had keep the edges they recorded,
   * and only new index picks are read as the document stands. A new value for a driving dimension is a value edit, as
   * upstream's parameter edit: it keeps what the step decided (its kind and reading, the factor it scaled the sketch by)
   * and changes the value only; so are new typed values of a dimensioned shape for the same roles. A reference's value
   * amend never gets here: referenceValueError refuses it first.
   */
  private amendDecision(held: FoldedStep, params: Record<string, unknown>): Decided | undefined {
    const decided = this.amendedDecision(held, params);
    // The order a copy takes its bodies in (paste_new's copiedLists) holds while the steps it listed stay in their order,
    // before any it lists now: a new order is the caller's.
    const order = held.decided?.["feature_order"], was = featureIds(held.command, held.params) ?? [], now = featureIds(held.command, { ...held.params, ...params });
    const stay = order !== undefined && now ? was.filter((x) => now.includes(x)) : [];
    return stay.length && stay.every((x, i) => now![i] === x) ? { ...decided, feature_order: order } : decided;
  }

  private amendedDecision(held: FoldedStep, params: Record<string, unknown>): Decided | undefined {
    // Targets given for a step a damaged file records others for are read afresh, though its text stays the same.
    const afresh = "targets" in params && targetsDamaged(held);
    const step = afresh ? { ...held, decided: { ...held.decided, targets: undefined } } : held;
    const merged: Record<string, unknown> = { ...step.params, ...params };
    for (const [k, v] of Object.entries(merged)) if (v === null) delete merged[k];
    const defaults = step.command === "sketch.offset" ? OFFSET_KEY_DEFAULTS : KEY_DEFAULTS;
    const meaning = (v: unknown, key: string) => v ?? defaults[key] ?? null;
    // The bodies it names and the steps it lists beside them are one choice.
    const beside = FEATURE_SELECTIONS[step.command];
    const changed = (key: string): boolean => (key in params && (canonical(meaning(params[key], key)) !== canonical(meaning(step.params[key], key)) || (key === "targets" && afresh))) || (key === beside?.bodies && changed(beside.features));
    // The makers the step recorded for the targets it names.
    const kept = keptMakers(step.params["targets"], recordedTargets(step));
    /** The corners of a pipe or a sweep: an edit of more than its name builds them as a new one's (withMitres). */
    const mitres = (decided: Decided | undefined) => (step.decided?.["mitred"] === true || Object.keys(params).some((k) => k !== "name" && changed(k)) ? this.withMitres(decided, merged) : decided);
    switch (step.command) {
      case "construct.plane.offset":
      case "construct.plane.at_angle":
        // While it keeps its sketch line, a plane keeps the way it turns about it.
        return changed("axis") ? undefined : !changed("base") ? step.decided : step.decided?.["along_line"] === undefined ? undefined : { along_line: step.decided["along_line"] };
      case "solid.extrude": {
        const profiles = changed("profiles") || changed("sketch") || reaffirmsOlderDefault(step, params) ? this.extrudeDecision(merged, step)?.["profiles"] : step.decided?.["profiles"];
        // The bodies it targets are read again when what decides them changes: its targets, its operation, its sketch (the
        // face a join's sketch is on).
        const targets = changed("targets") || changed("operation") || changed("sketch") || changed("all_bodies_touched") || changed("to") ? this.targetsDecision(merged, kept) : step.decided?.["targets"];
        return composeDecided(profiles, targets);
      }
      case "solid.loft": {
        const targets = composeDecided(undefined, changed("targets") || changed("operation") ? this.targetsDecision(merged, kept) : step.decided?.["targets"]);
        return withSectionProfiles(targets, changed("sections") ? this.loftDecision(merged, step) : (step.decided?.["section_profiles"] as (ProfilePick[] | null)[] | undefined));
      }
      case "solid.revolve": {
        const profiles = changed("profiles") || changed("sketch") ? this.extrudeDecision(merged, step)?.["profiles"] : step.decided?.["profiles"];
        const targets = changed("targets") || changed("operation") || changed("sketch") || changed("to") ? this.targetsDecision(merged, kept) : step.decided?.["targets"];
        return composeDecided(profiles, targets);
      }
      case "solid.combine":
        return changed("target") || changed("tools") ? this.combineDecision(merged, step, params) : step.decided;
      case "solid.remove":
        return changed("bodies") ? this.removeDecision(merged, step) : step.decided;
      case "solid.move":
      case "solid.mirror":
        return changed("bodies") ? this.motionDecision(step.command, merged, this.stepComponentOf(step.stepId), step) : step.decided;
      case "solid.pattern.rectangular":
      case "solid.pattern.circular":
        if (changed("bodies") || changed("features")) return this.patternDecision(step.command, merged, this.stepComponentOf(step.stepId), step);
        return renamesCopies(step.command, step, merged) ? withNamedGrid(step.command, merged, step.decided) : step.decided;
      case "solid.emboss": {
        const profiles = changed("profiles") || changed("sketch") ? this.extrudeDecision(merged, step)?.["profiles"] : step.decided?.["profiles"];
        const targets = changed("targets") ? this.targetsMakersDecision(merged, kept) : step.decided?.["targets"];
        return composeDecided(profiles, targets);
      }
      case "solid.engrave": {
        return withSplitsSeen(composeDecided(undefined, changed("targets") ? this.targetsMakersDecision(merged, kept) : step.decided?.["targets"]), this.splitsSeen(step, merged, params, changed("sketch")));
      }
      case "solid.hole": {
        return composeDecided(undefined, changed("targets") ? this.targetsMakersDecision(merged, kept) : step.decided?.["targets"]);
      }
      case "surface.loft":
        return withSectionProfiles(undefined, changed("sections") ? this.loftDecision(merged, step) : (step.decided?.["section_profiles"] as (ProfilePick[] | null)[] | undefined));
      case "surface.extrude":
      case "surface.revolve":
      case "surface.sweep": {
        const { splits_seen: _s, ...decided } = step.decided ?? {};
        void _s;
        return withSplitsSeen(changed("profiles") || changed("sketch") ? this.sheetDecision(merged, step) : Object.keys(decided).length ? decided : undefined, this.splitsSeen(step, merged, params, changed("sketch")));
      }
      case "solid.fillet": {
        const { [EDGES_NOW]: _now, ...decided } = (changed("edges") ? this.filletDecision(merged["edges"], step) : step.decided) ?? {};
        void _now;
        const all = { ...decided, ...this.edgesNamedNow(step) };
        return Object.keys(all).length ? all : undefined;
      }
      case "solid.chamfer": {
        // How its corners close by default stays as it landed: an edit of an older chamfer does not change its corners.
        const corner = step.decided?.["corner"];
        const from = changed("edges") ? this.filletDecision(merged["edges"], step) : step.decided;
        const edges = from?.["edges"], places = from?.[EDGE_PLACES];
        const all = { ...(edges === undefined ? {} : { edges }), ...(places === undefined ? {} : { [EDGE_PLACES]: places }), ...(corner === undefined ? {} : { corner }), ...this.edgesNamedNow(step) };
        return Object.keys(all).length ? all : undefined;
      }
      case "solid.pipe": {
        const decided = composeDecided(undefined, changed("targets") || changed("operation") ? this.targetsDecision(merged, kept) : step.decided?.["targets"]);
        return withSplitsSeen(mitres(decided), this.pathSplitsSeen(step, merged, params, changed("path_sketch")));
      }
      case "solid.coil": {
        const profiles = merged["sketch"] === undefined ? undefined : changed("profiles") || changed("sketch") ? this.extrudeDecision(merged, step)?.["profiles"] : step.decided?.["profiles"];
        return composeDecided(profiles, changed("targets") || changed("operation") ? this.targetsDecision(merged, kept) : step.decided?.["targets"]);
      }
      case "solid.rib":
      case "solid.web":
        return withSplitsSeen(undefined, this.splitsSeen(step, merged, params, changed("sketch")));
      case "solid.thread":
        // A groove cut before threads turned with the part keeps its start on the world axes; one first cut by this edit
        // starts as a new one does.
        if (merged["modeled"] !== true || merged["start_on_face"] !== undefined) return undefined;
        return step.params["modeled"] !== true || changed("start_on_face") ? { start_on_face: true } : step.decided;
      case "solid.box":
      case "solid.cylinder":
      case "solid.sphere":
      case "solid.torus": {
        const decided = composeDecided(undefined, changed("targets") || changed("operation") ? this.targetsDecision(merged, kept) : step.decided?.["targets"]);
        const turn = step.decided?.["turn"];
        return turn === undefined ? decided : { ...decided, turn };
      }
      case "solid.sweep": {
        const profiles = changed("profiles") || changed("sketch") ? this.extrudeDecision(merged, step)?.["profiles"] : step.decided?.["profiles"];
        const decided = composeDecided(profiles, changed("targets") || changed("operation") ? this.targetsDecision(merged, kept) : step.decided?.["targets"]);
        return withSplitsSeen(mitres(decided), this.pathSplitsSeen(step, merged, params, changed("path_sketch")));
      }
      case "mesh.convert": {
        const held = changed("body") ? this.state.bodies.get(String(merged["body"])) : undefined;
        return changed("body") ? (held ? { body: held.step, ...this.boundMaker(held) } : undefined) : step.decided;
      }
      case "surface.thicken": {
        const source = changed("bodies") ? this.thickenDecision(merged) : step.decided;
        const bodies = source?.["bodies"], maker = source?.["maker"];
        const targets = changed("targets") || changed("operation") ? this.targetsDecision(merged, kept) : step.decided?.["targets"];
        return bodies === undefined && targets === undefined ? undefined : { ...(bodies !== undefined ? { bodies } : {}), ...(maker !== undefined ? { maker } : {}), ...(targets !== undefined ? { targets } : {}) };
      }
      case "surface.stitch":
        return changed("bodies") ? this.surfaceBodiesDecision(step.command, merged, keptMakers(step.params["bodies"], step.decided?.["bodies"])) : step.decided;
      case "surface.unstitch":
      case "surface.reverse_normal":
      case "surface.fair":
      case "solid.shell":
        return changed("body") ? this.surfaceBodiesDecision(step.command, merged) : step.decided;
      case "surface.trim":
      case "surface.extend": {
        const trim = step.command === "surface.trim";
        const keys = trim ? ["body", "with", "tool"] : ["up_to"];
        if (!keys.some(changed)) return trim && changed("keep") ? { ...step.decided, ...trimDecision(merged) } : step.decided;
        // Names the step held keep their makers (a rename since); a name changed is read now.
        const held = new Map<string, string>();
        for (const k of keys) {
          const was = k === "tool" || k === "up_to" ? trimTool(step.params[k]) : null;
          const name = was && "body" in was ? was.body : typeof step.params[k] === "string" ? (step.params[k] as string) : undefined;
          const maker = step.decided?.[k];
          if (name !== undefined && typeof maker === "string" && !changed(k)) held.set(name, maker);
        }
        const makers = this.surfaceBodiesDecision(step.command, merged, held);
        return trim ? { ...makers, ...trimDecision(merged) } : makers;
      }
      case "surface.match": {
        if (!["body", "target", "faces", "edges"].some(changed)) return step.decided;
        const held = new Map<string, string>();
        for (const k of ["body", "target"] as const) {
          const maker = step.decided?.[k];
          if (step.params[k] === merged[k] && typeof maker === "string") held.set(String(merged[k]), maker);
        }
        // A match saved before the other faces stayed still gives the rebuilt face alone once it is edited (upstream edit.rs).
        return { ...this.surfaceBodiesDecision(step.command, merged, held), ...MATCH_KEEPS_CUTS, ...(step.decided?.["keeps_faces"] === true ? MATCH_KEEPS_FACES : {}) };
      }
      case "surface.fillet":
      case "surface.chamfer": {
        if (!changed("a") && !changed("b")) return step.decided;
        // A side whose body name did not change keeps its maker (a rename since); a name changed is read now.
        const held = new Map<string, string>();
        for (const k of ["a", "b"] as const) {
          const was = cornerSide(step.params[k]), now = cornerSide(merged[k]), maker = step.decided?.[k];
          if (was && now && was.body === now.body && typeof maker === "string") held.set(was.body, maker);
        }
        return this.surfaceBodiesDecision(step.command, merged, held);
      }
      case "file.import_mesh":
        // The same file keeps the way its faces were read; another one is read today's way.
        return changed("path") ? meshReadingDecision(String(merged["path"]), MESH_READING) : step.decided;
      case "surface.patch":
        if (merged["edges"] !== undefined) return ["edges", "continuity", "points", "crown"].some(changed) ? patchDecision(merged) : step.decided;
        return changed("profiles") || changed("sketch") || changed("edges") ? this.sheetDecision(merged, step) : step.decided;
      case "sketch.dimension": {
        const d = sketchDecision(step), k = primaryOf(d), value = params["value"];
        if (!d || !k || k.driven || !isDimension(k.kind) || typeof value !== "number" || dimensionChanges(step, params).length) return undefined;
        const edited = valueEdited(d, value);
        return edited ? { sketch: edited } : undefined;
      }
      case "sketch.project": {
        // A projection that is frozen, or stays so, keeps the geometry it holds: decided afresh it would read its source
        // again, on the plane its sketch has now, or be refused for a source that is gone. Only the curves' line type and
        // whether it is the face's outline may change; an amend of the latter alone keeps a linked one's ids the same way. One that is to follow again follows from there, as it does on a replay (link.ts followLink): decided
        // afresh, what it gained before the freeze would get other ids than what the sketch builds on it names.
        const was = step.params["frozen"] === true;
        if (!(was || merged["frozen"] === true || changed("outline")) || changed("refs") || changed("projection_link")) return undefined;
        const d = was ? sketchDecision(step) : this.projectionNow(step);
        if (!d) return undefined;
        const construction = merged["construction"] === true;
        return { sketch: changed("construction") ? { ...d, curves: d.curves.map((c) => ({ ...c, construction })) } : d };
      }
      case "sketch.offset": {
        // A new distance is a value edit, as upstream's parameter change: the copies keep their ids and sides.
        const d = sketchDecision(step);
        if (!d || Object.keys(params).some((key) => key !== "distance" && key !== "distance2" && changed(key))) return undefined;
        const edited = offsetValueEdit(d, step.params, merged);
        return edited ? { sketch: edited } : undefined;
      }
      case "sketch.draw.dimensioned": {
        // New typed values for the same roles are value edits too: the shape keeps its ids, ties and other values.
        const d = sketchDecision(step);
        const roles = dimensionedRoles(step);
        const was = step.params["dimensions"] as Record<string, unknown> | undefined;
        const now = params["dimensions"];
        if (!d || !roles || !was || Object.keys(params).some((key) => key !== "dimensions" && changed(key)) || now === null || typeof now !== "object" || Array.isArray(now)) return undefined;
        const typed = now as Record<string, unknown>;
        if (Object.keys(typed).length !== Object.keys(was).length || Object.keys(typed).some((r) => !(r in was)) || typed["sweep"] !== was["sweep"]) return undefined;
        const values = new Map<string, number>();
        for (const [role, v] of Object.entries(typed)) {
          if (role === "sweep" || v === was[role]) continue;
          const k = roles.get(role);
          if (!k || k.driven || typeof v !== "number" || !Number.isFinite(v) || Math.abs(v) > MAX_TYPED_VALUE || (!isAngle(k.kind) && !(v > MIN_TYPED_LENGTH))) return undefined;
          values.set(k.id, isAngle(k.kind) ? (v * Math.PI) / 180 : v);
        }
        return { sketch: { ...d, constraints: d.constraints.map((c) => (values.has(c.id) ? { ...c, kind: { ...c.kind, value: values.get(c.id)! } as SketchConstraint["kind"] } : c)) } };
      }
      default:
        return undefined;
    }
  }

  /** What an extrude's index picks mean now (replay.ts profileDecision), for its entry; an extrude that names none records
   *  NESTED, the default rule (profiles.ts nestedMaterial over takenProfiles: nested loops of the drawn curves are holes), which replay runs again on the sketch as it
   *  then stands: an outline Edit Sketch rounds keeps its body, and a loop drawn inside a region becomes its hole. */
  private extrudeDecision(params: Record<string, unknown>, step?: FoldedStep): Decided | undefined {
    const sketch = this.state.sketches.get(String(params["sketch"]));
    const profiles = sketch ? (params["profiles"] === undefined ? NESTED : regionsDecision(sketch.model, params["profiles"], recordedOn(step, params))) : undefined;
    return profiles ? { profiles } : undefined;
  }

  /** What each loft section's index and point picks mean now (as an extrude's, profileDecision), for its entry: one per
   *  section, null where a section picks by curves, by a sketch point or not at all (its one profile, read on replay).
   *  Profiles are numbered by area, so after an earlier amend the same index could name another region. */
  private loftDecision(params: Record<string, unknown>, step?: FoldedStep): (ProfilePick[] | null)[] | undefined {
    const sections = params["sections"];
    if (!Array.isArray(sections)) return undefined;
    const had = step?.params["sections"], were = step?.decided?.["section_profiles"];
    const picks = sections.map((raw, i): ProfilePick[] | null => {
      const section = raw as { sketch?: unknown; profiles?: unknown } | null;
      if (section === null || typeof section !== "object" || section.profiles === undefined) return null;
      const sketch = this.state.sketches.get(String(section.sketch));
      if (!sketch) return null;
      const same = Array.isArray(had) && Array.isArray(were) && (had[i] as { sketch?: unknown } | null | undefined)?.sketch === section.sketch;
      return regionsDecision(sketch.model, section.profiles, same ? were[i] : undefined) ?? null;
    });
    return picks.some((x) => x !== null) ? picks : undefined;
  }

  /**
   * The cuts an amend's curve list already reflects, for a surface extrude's or an engrave's entry. Upstream's
   * follow_split_curve rewrites the stored list at a cut, and a later edit's list stands as given; NuoCAD follows the
   * cuts on replay (replay.ts splitsAfter) and shows the list as followed (foldedSteps). An amend whose `curves` is that
   * list never gets here (withoutShownCurves drops it). One that names another list records each cut the sketch has now, as the curve it cut and the pieces it gave, so replay does not follow those
   * again: the amend named the pieces it wanted. A cut that runs again and cuts otherwise (its step amended) is followed.
   * An amend that names no curves and keeps its sketch keeps what the step had.
   */
  /** An amend's params without a surface extrude's or engrave's `curves` when they are the list as shown (foldedSteps:
   *  the step's list as later cuts left it): sent back unchanged, they change nothing, and the cuts are still followed
   *  (Edit Engrave's OK after a depth edit; a Break taken back leaves the list as the step had it). */
  private withoutShownCurves(step: FoldedStep, params: Record<string, unknown>): Record<string, unknown> {
    const pathed = step.command === "solid.pipe" || step.command === "solid.sweep";
    if (step.command !== "surface.extrude" && step.command !== "surface.revolve" && step.command !== "surface.sweep" && step.command !== "solid.engrave" && !WALL_COMMANDS.has(step.command) && !pathed) return params;
    // A pipe's or a sweep's `path` is the list a cut rewrites; its sketch is `path_sketch`.
    const key = pathed ? "path" : "curves", owner = pathed ? "path_sketch" : "sketch";
    const sent = params[key];
    if (!Array.isArray(sent) || (owner in params && params[owner] !== step.params[owner])) return params;
    const shown = this.foldedSteps().find((x) => x.stepId === step.stepId)?.params[key];
    if (canonical(sent) !== canonical(shown)) return params;
    const { [key]: _c, ...rest } = params;
    void _c;
    return rest;
  }

  private splitsSeen(step: FoldedStep, params: Record<string, unknown>, sent: Record<string, unknown>, sketchChanged: boolean): readonly CurveSplit[] | undefined {
    const had = splitsSeenOf(step.decided);
    if (!("curves" in sent) && !sketchChanged) return had;
    if (!Array.isArray(params["curves"])) return undefined;
    const splits = this.state.sketches.get(String(params["sketch"]))?.model.splits ?? [];
    const seen = splits.flatMap((x) => (x.step === undefined ? [] : [{ curve: x.curve, pieces: [...x.pieces], step: x.step }]));
    return seen.length ? seen : undefined;
  }

  /** splitsSeen for a pipe's or a sweep's `path`: an amend that sends the path names the pieces of every cut its sketches
   *  hold, so replay follows only a Break or Trim that runs after the amend, not one the amended path already reflects. */
  private pathSplitsSeen(step: FoldedStep, params: Record<string, unknown>, sent: Record<string, unknown>, sketchChanged: boolean): readonly CurveSplit[] | undefined {
    const had = splitsSeenOf(step.decided);
    if (!("path" in sent) && !sketchChanged) return had;
    const path = params["path"];
    const entries: unknown[] = Array.isArray(path) ? path : typeof path === "string" ? [path] : [];
    const sketches = new Set([String(params["path_sketch"]), ...entries.flatMap((e) => (typeof e === "object" && e !== null ? [String((e as Record<string, unknown>)["sketch"])] : []))]);
    const seen = [...sketches].flatMap((id) => (this.state.sketches.get(id)?.model.splits ?? []).flatMap((x) => (x.step === undefined ? [] : [{ curve: x.curve, pieces: [...x.pieces], step: x.step }])));
    return seen.length ? seen : undefined;
  }

  /** What a surface extrude's index and point picks mean now (as an extrude's), for its entry; nothing for its default,
   *  every profile, which replay reads from the sketch as it then stands (upstream's default is all, not nested). */
  private sheetDecision(params: Record<string, unknown>, step?: FoldedStep): Decided | undefined {
    const sketch = this.state.sketches.get(String(params["sketch"]));
    if (!sketch || params["profiles"] === undefined) return undefined;
    const profiles = regionsDecision(sketch.model, params["profiles"], recordedOn(step, params));
    return profiles ? { profiles } : undefined;
  }

  /** An amend of a surface tool, checked as the call checks it on the params the step will have: bodies and faces or
   *  edges made before it, names no other body holds, a patch's sketch and picks. */
  private surfaceAmendError(command: string, stepId: string, params: Record<string, unknown>, current: Record<string, unknown>, merged: Record<string, unknown>, comp: string): ErrorBase | null {
    const step = this.folded.steps.find((s) => s.stepId === stepId)!;
    const changed = (k: string) => k in params && canonical(params[k] ?? null) !== canonical(current[k] ?? null);
    const order = this.folded.steps.map((s) => s.stepId);
    if (command === "surface.stitch" && changed("bodies")) {
      const kept = keptMakers(current["bodies"], step.decided?.["bodies"]);
      const refused = this.targetsError("amend", "/bodies", merged["bodies"], kept, comp) ?? this.madeAfterError(stepId, "/bodies", merged["bodies"] ?? [], kept);
      if (refused) return refused;
    }
    let bodyMaker: string | undefined;
    let targetMaker: string | undefined;
    if (command === "surface.match") {
      if (changed("body") || changed("target")) {
        const refused = this.matchBodiesError("amend", merged, comp);
        if (refused) return refused;
        for (const k of ["body", "target"] as const) {
          const late = changed(k) ? this.madeAfterError(stepId, `/${k}`, merged[k]) : null;
          if (late) return late;
        }
      }
      const makerOf = (k: "body" | "target") => (changed(k) || typeof step.decided?.[k] !== "string" ? this.bodyMaker(String(merged[k])) : (step.decided[k] as string));
      bodyMaker = makerOf("body");
      targetMaker = makerOf("target");
    }
    if (command === "surface.unstitch" || command === "surface.reverse_normal" || command === "surface.fair" || (command === "solid.shell" && merged["body"] !== undefined)) {
      const kept = keptMakers([current["body"]], [step.decided?.["body"]]);
      if (changed("body")) {
        const refused = this.targetsError("amend", "/body", [merged["body"]], kept, comp) ?? this.madeAfterError(stepId, "/body", merged["body"], kept);
        if (refused) return { ...refused, context: { ...refused.context, pointer: "/body" } };
      }
      bodyMaker = changed("body") ? this.bodyMaker(String(merged["body"])) : (typeof step.decided?.["body"] === "string" ? step.decided["body"] : this.bodyMaker(String(merged["body"])));
    }
    if (command === "surface.trim") {
      for (const k of ["body", "with"]) {
        if (!changed(k) || typeof merged[k] !== "string") continue;
        const refused = this.targetsError("amend", `/${k}`, [merged[k]], undefined, comp) ?? this.madeAfterError(stepId, `/${k}`, merged[k], new Map());
        if (refused) return { ...refused, context: { ...refused.context, pointer: `/${k}` } };
      }
    }
    // A whole body a trim cuts with or an extension goes up to, named anew, is made before the step.
    if (command === "surface.trim" || command === "surface.extend") {
      const k = command === "surface.trim" ? "tool" : "up_to";
      const named = changed(k) ? trimTool(merged[k]) : null;
      const late = named && "body" in named ? this.madeAfterError(stepId, `/${k}/body`, named.body) : null;
      if (late) return late;
    }
    // Each list of faces or edges the step names, read as the call reads it.
    for (const { key, kind } of uniqueKeys(surfaceRefList({ command, params: merged }))) {
      if (!changed(key)) continue;
      const single = !Array.isArray(merged[key]);
      const list = this.shellFacesMeant(step, single ? [merged[key]] : (merged[key] as unknown[]));
      const named = this.surfaceRefs("amend", `/${key}`, kind, list, this.facesComponent(command, list) ?? comp, single);
      if (!named.ok) return named.error;
      const several = isSolidPattern(command) ? this.facesOnSeveral("amend", list, named.value.makers) : null;
      if (several) return several;
      // The step keeps its place in the log: it reads faces and edges built before it, never its own or a later step's.
      const later = named.value.refs.findIndex((r) => order.indexOf(r.step) >= order.indexOf(stepId) || this.dependsOn(r.step, stepId));
      if (later >= 0) return badParams("amend", single ? `/${key}` : `/${key}/${later}`, `a ${kind} of a step before ${stepId} that does not build on it`, named.value.refs[later]);
      if ((command === "surface.offset" || command === "surface.extend" || command === "surface.ruled" || command === "surface.blend") && key !== "up_to" && new Set(named.value.makers).size > 1) return badParams("amend", `/${key}`, `${kind}s of one body`, merged[key]);
      const off = bodyMaker === undefined || key !== "faces" ? -1 : named.value.makers.findIndex((m) => m !== bodyMaker);
      if (off >= 0) return badParams("amend", `/faces/${off}`, `a face of ${String(merged["body"])}`, (merged["faces"] as unknown[])[off]);
      if (command === "solid.shell" && new Set(named.value.makers).size > 1) return this.shellBodyError("amend", merged, named.value.makers, comp);
      const offEdge = targetMaker === undefined || key !== "edges" ? -1 : named.value.makers.findIndex((m) => m !== targetMaker);
      if (offEdge >= 0) return badParams("amend", `/edges/${offEdge}`, `an edge of ${String(merged["target"])}`, (merged["edges"] as unknown[])[offEdge]);
      if (command === "surface.match" && key === "faces" && new Set(named.value.refs.map((r) => `${r.step}\u0000${r.role}`)).size > 1) return badParams("amend", "/faces", "faces that name one face: match one face", merged["faces"]);
    }
    if (command === "solid.shell" && merged["faces"] === undefined && merged["body"] === undefined) {
      return badParams("amend", "/body", "the body to hollow, by name: a shell that opens no face needs it", undefined);
    }
    if ((command === "surface.fillet" || command === "surface.chamfer") && (changed("a") || changed("b"))) {
      // A side whose body did not change stands as the step found it: at the head of the log a trim-both corner has
      // sewn the other body into it, so it is not looked up there. A body named anew is, and is made before the step.
      const held = new Set<string>();
      for (const k of ["a", "b"] as const) {
        const was = cornerSide(current[k]), now = cornerSide(merged[k]);
        if (was && now && was.body === now.body) held.add(now.body);
      }
      const refused = this.cornerBodiesError("amend", merged, comp, held);
      if (refused) return refused;
      for (const k of ["a", "b"] as const) {
        const now = cornerSide(merged[k]);
        const late = now && !held.has(now.body) ? this.madeAfterError(stepId, `/${k}/body`, now.body) : null;
        if (late) return late;
      }
    }
    if (command === "surface.boundary" && ["sketch", "curves", "u", "v"].some(changed)) {
      const refused = this.boundaryError("amend", merged, comp);
      if (refused) return refused;
    }
    if (command === "surface.patch" && (changed("sketch") || changed("profiles")) && merged["edges"] === undefined) {
      const sketch = String(merged["sketch"]);
      const refused = this.sketchError(sketch, "surface.patch", comp) ?? this.profilePicksError("amend", sketch, merged["profiles"]);
      if (refused) return refused;
    }
    const cornerUnnamed = (command === "surface.fillet" || command === "surface.chamfer") && (merged["trim"] ?? "both") !== "none";
    if (params["name"] === null && !cornerUnnamed && !["surface.reverse_normal", "surface.fair", "surface.match", "surface.stitch", "surface.trim", "surface.extend", "surface.untrim"].includes(command)) return badParams("amend", "/name", "a non-empty string (a body keeps a name)", null);
    if (changed("name") && typeof params["name"] === "string" && this.namesHeld(stepId).has(params["name"])) return badParams("amend", "/name", "a name no other body uses", params["name"]);
    return null;
  }

  /** An unstitch, a reverse normal or a fair: `body` a body of the active component (a surface for a reverse), `faces`
   *  faces on it named by role. A fair records its tolerance, the default read off the body now (upstream records its
   *  expression the same way). */
  private bodyFacesOp(id: "surface.unstitch" | "surface.reverse_normal" | "surface.fair", params: { body: string; faces?: EntityRef[]; name?: string } & Partial<SurfaceFairParams>, meta: Meta): Result<OpResult> {
    const bad = paramsError(id, params);
    if (bad) return fail(bad);
    if (this.state.openSketch) return fail(disabled(id, "a sketch is being edited", "sketch.finish"));
    const body = this.targetsError(id, "/body", [params.body]);
    if (body) return fail({ ...body, context: { ...body.context, pointer: "/body" } });
    const held = this.state.bodies.get(params.body)!;
    if (id === "surface.reverse_normal" && this.replayer.measure(held.body).closed) return fail(badParams(id, "/body", "a surface body: a solid's faces face out (unstitch it into surfaces first)", params.body));
    const p: Record<string, unknown> = { body: params.body };
    if (params.faces !== undefined) {
      const faces = this.surfaceRefs(id, "/faces", "face", params.faces);
      if (!faces.ok) return faces;
      const off = faces.value.makers.findIndex((m) => m !== held.maker);
      if (off >= 0) return fail(badParams(id, `/faces/${off}`, `a face of ${params.body}`, params.faces[off]));
      p["faces"] = faces.value.refs;
    }
    if (id === "surface.fair") {
      for (const k of ["strength", "iterations", "keep_edges"] as const) if (params[k] !== undefined) p[k] = params[k];
      p["tolerance"] = params.tolerance ?? defaultFairTolerance(this.replayer.measure(held.body).bbox);
    }
    if (id === "surface.unstitch") {
      const name = params.name ?? this.freshBodyName();
      const taken = this.namesHeld();
      if (taken.has(name)) return fail(badParams(id, "/name", `a name no other body uses (taken: ${[...taken].join(", ")})`, name));
      p["name"] = name;
    }
    return this.landTried(id, p, meta, this.surfaceBodiesDecision(id, p));
  }

  /** A shell's params as its entry holds them: no `faces` for a closed hollow body, which then names its body, the one
   *  solid of `comp` when the call names none. */
  private shellParams(params: Record<string, unknown>, comp: string): Record<string, unknown> {
    const p = Object.fromEntries(Object.entries(params).filter(([, v]) => v !== undefined));
    if (Array.isArray(p["faces"]) && !p["faces"].length) delete p["faces"];
    if (p["faces"] === undefined && p["body"] === undefined) {
      const solids = this.solidsOf(comp);
      if (solids.length === 1) p["body"] = solids[0];
    }
    return p;
  }

  /** The names of the solids of component `comp`. */
  private solidsOf(comp: string): string[] {
    return [...this.state.bodies].flatMap(([name, b]) => (b.component === comp && !isMeshBody(b.body) && this.replayer.measure(b.body).closed ? [name] : []));
  }

  /** What is wrong with the body a shell hollows: none named without faces, one not in component `comp`, or faces
   *  (`makers`: the bodies they are on) of several bodies or of another than `body`. */
  private shellBodyError(id: string, p: Record<string, unknown>, makers: readonly string[], comp: string): ErrorBase | null {
    const called = (maker: string) => nameOfMaker(this.state, maker) ?? maker;
    const on = [...new Set(makers)];
    if (on.length > 1) return badParams(id, "/faces", "faces of one body: shell one body at a time", `faces of ${on.map(called).join(" and ")}`);
    if (p["body"] === undefined) return on.length ? null : badParams(id, "/body", `the body to hollow, by name: a shell that opens no face needs it unless the component has one solid (${this.solidsOf(comp).join(", ") || "it has none"})`, undefined);
    const refused = this.targetsError(id, "/body", [p["body"]], undefined, comp);
    if (refused) return { ...refused, context: { ...refused.context, pointer: "/body" } };
    return on.length && on[0] !== this.bodyMaker(String(p["body"])) ? badParams(id, "/faces", `faces of ${String(p["body"])}`, `faces of ${called(on[0]!)}`) : null;
  }

  /** An amend that leaves a shell with no face to open names the body it hollows, which its faces said until then. An
   *  empty list of faces removes them, as null does. */
  private shellAmendParams(stepId: string, params: Record<string, unknown>): Record<string, unknown> {
    if (params === null || typeof params !== "object" || Array.isArray(params)) return params;
    const sent = Array.isArray(params["faces"]) && !params["faces"].length ? { ...params, faces: null } : params;
    const current = this.folded.steps.find((s) => s.stepId === stepId)?.params ?? {};
    const left = (k: string) => (k in sent ? sent[k] : current[k]) ?? undefined;
    if (left("faces") !== undefined || left("body") !== undefined) return sent;
    // Of a shell that failed too, which made no body, and of a body a later step used up.
    const name = this.foldedSteps().find((s) => s.stepId === stepId)?.shelled?.body;
    return name ? { ...sent, body: name } : sent;
  }

  /** The faces an amend of a shell sends as they are looked up: one a rebind of this shell answers is the face that names,
   *  so that a kept face whose own step no longer has it is not refused. Other steps' lists stay as they are. */
  private shellFacesMeant(step: FoldedStep, faces: readonly unknown[]): readonly unknown[] {
    return ((step.command === "solid.shell" || isFullRound(step.command, step.params)) && reboundRefs(step.stepId, faces as EntityRef[], this.folded.resolutions)) || faces;
  }

  /** An amend's faces and edges of a surface tool recorded by role, as the call records them. A face of a shell that a
   *  rebind answers stays as it is: the rebind goes by it. */
  private surfaceRefsByRole(command: string, stepId: string, params: Record<string, unknown>): Record<string, unknown> {
    const step = this.folded.steps.find((s) => s.stepId === stepId);
    let out = params;
    for (const { key, kind } of uniqueKeys(surfaceRefList({ command, params }))) {
      const single = !Array.isArray(params[key]);
      const sent = single ? [params[key]] : (params[key] as unknown[]);
      const meant = step ? this.shellFacesMeant(step, sent) : sent;
      const named = this.surfaceRefs("amend", `/${key}`, kind, meant, this.facesComponent(command, meant) ?? this.stepComponentOf(stepId));
      if (named.ok) out = { ...out, [key]: single ? named.value.refs[0] : named.value.refs.map((r, i) => (meant[i] === sent[i] ? r : (sent[i] as EntityRef))) };
    }
    return out;
  }

  /** A revolve's axis edge or face and its To face, each recorded by role as a surface tool's are (surfaceRefs), and an
   *  axis's other sketch, checked as the call reads it: a sketch of the active component on the path. */
  private revolveRefs(id: string, p: Record<string, unknown>, comp: string = this._activeComponent, command = id, of?: string): Result<Record<string, unknown>> {
    const datum = this.bodyDatumNamed(id, command, p, comp, of);
    if (!datum.ok) return datum;
    let out = datum.value;
    p = out;
    for (const { key, path, kind, ref } of revolveRefList(p)) {
      const named = this.surfaceRefs(id, path, kind, [ref], comp);
      if (!named.ok) return named;
      out = { ...out, [key]: { [kind]: named.value.refs[0] } };
    }
    const axis = parseRevolveAxis(p["axis"]);
    if (axis?.kind === "other") {
      const other = this.state.sketches.get(axis.sketch);
      const usable = this.state.steps.filter((s) => s.command === "sketch.create" && s.status === "ok" && !this.state.deletedSteps.has(s.stepId) && this.state.sketches.has(s.stepId)).map((s) => s.stepId);
      if (!other) return fail(badParams(id, "/axis/sketch", `a sketch's sketch.create step id (${usable.join(", ") || "none"})`, axis.sketch));
      if (other.component !== comp) return fail(badParams(id, "/axis/sketch", "a sketch in the active component: cross-component references wait for step A2", axis.sketch));
      const line = other.model.curves.find((c) => c.id === axis.curve);
      if (line?.type !== "line") return fail(badParams(id, "/axis/curve", `a line of sketch ${axis.sketch}`, axis.curve));
    }
    return { ok: true, value: out };
  }

  /** A boundary's sketches and curves, checked against the document: each sketch finished in `comp`, each curve one of
   *  its own that is not construction geometry. */
  /** surface.fillet and surface.chamfer: both bodies on the path in the active component, not both solids; `name` (trim
   *  none) free; the bodies' makers recorded. */
  private cornerOp(id: "surface.fillet" | "surface.chamfer", params: Record<string, unknown>, meta: Meta): Result<OpResult> {
    const bad = paramsError(id, params);
    if (bad) return fail(bad);
    if (this.state.openSketch) return fail(disabled(id, "a sketch is being edited", "sketch.finish"));
    const refused = this.cornerBodiesError(id, params);
    if (refused) return fail(refused);
    const p: Record<string, unknown> = {};
    for (const k of KEYS[id]!) if (params[k] !== undefined && k !== "name") p[k] = params[k];
    if (params["trim"] === "none") {
      const name = typeof params["name"] === "string" ? params["name"] : this.freshBodyName();
      const taken = this.namesHeld();
      if (taken.has(name)) return fail(badParams(id, "/name", `a name no other body uses (taken: ${[...taken].join(", ")})`, name));
      p["name"] = name;
    }
    return this.landTried(id, p, meta, this.surfaceBodiesDecision(id, p));
  }

  /** surface.match: `body` a surface body and `target` another body, both on the path in the active component; the
   *  faces one face of `body`, the edges `target`'s; the bodies' makers recorded. */
  private matchOp(params: Record<string, unknown>, meta: Meta): Result<OpResult> {
    const id = "surface.match";
    const bad = paramsError(id, params);
    if (bad) return fail(bad);
    if (this.state.openSketch) return fail(disabled(id, "a sketch is being edited", "sketch.finish"));
    const refused = this.matchBodiesError(id, params);
    if (refused) return fail(refused);
    const body = this.state.bodies.get(String(params["body"]))!, target = this.state.bodies.get(String(params["target"]))!;
    const p: Record<string, unknown> = { body: params["body"], target: params["target"] };
    if (params["faces"] !== undefined) {
      const faces = this.surfaceRefs(id, "/faces", "face", params["faces"] as unknown[]);
      if (!faces.ok) return faces;
      const off = faces.value.makers.findIndex((m) => m !== body.maker);
      if (off >= 0) return fail(badParams(id, `/faces/${off}`, `a face of ${String(params["body"])}`, (params["faces"] as unknown[])[off]));
      if (new Set(faces.value.refs.map((r) => `${r.step}\u0000${r.role}`)).size > 1) return fail(badParams(id, "/faces", "faces that name one face: match one face", params["faces"]));
      p["faces"] = faces.value.refs;
    }
    const edges = this.surfaceRefs(id, "/edges", "edge", params["edges"] as unknown[]);
    if (!edges.ok) return edges;
    const off = edges.value.makers.findIndex((m) => m !== target.maker);
    if (off >= 0) return fail(badParams(id, `/edges/${off}`, `an edge of ${String(params["target"])}`, (params["edges"] as unknown[])[off]));
    p["edges"] = edges.value.refs;
    // Upstream's default is g2, which this OCCT build cannot hold against a face (kernel faceFillOrder): the g1 a match
    // takes instead is written into the step, so a later g2 would not change what an old log builds.
    p["order"] = params["order"] ?? "g1";
    if (params["keep_other_faces"] !== undefined) p["keep_other_faces"] = params["keep_other_faces"];
    return this.landTried(id, p, meta, { ...this.surfaceBodiesDecision(id, p), ...MATCH_KEEPS_CUTS, ...MATCH_KEEPS_FACES });
  }

  /** A match's bodies, checked against the document: both on the path in `comp`, `body` a surface. */
  private matchBodiesError(id: string, p: Record<string, unknown>, comp: string = this._activeComponent): ErrorBase | null {
    for (const k of ["body", "target"] as const) {
      const b = this.state.bodies.get(String(p[k]));
      if (!b) return badParams(id, `/${k}`, `a body on the path (${[...this.state.bodies.keys()].join(", ") || "no bodies"})`, p[k]);
      if (b.component !== comp) return badParams(id, `/${k}`, "a body in the active component: cross-component references wait for step A2", p[k]);
    }
    if (this.replayer.measure(this.state.bodies.get(String(p["body"]))!.body).closed) return badParams(id, "/body", "a surface body: match rebuilds a surface body, and this one is closed", p["body"]);
    return null;
  }

  /** A surface fillet's or chamfer's bodies, checked against the document. */
  private cornerBodiesError(id: string, p: Record<string, unknown>, comp: string = this._activeComponent, held: ReadonlySet<string> = new Set()): ErrorBase | null {
    const solid: boolean[] = [];
    for (const k of ["a", "b"] as const) {
      const side = cornerSide(p[k]);
      // A side an amend keeps is checked by the step's replay, against the body as it stands there.
      if (!side || held.has(side.body)) continue;
      const b = this.state.bodies.get(side.body);
      if (!b) return badParams(id, `/${k}/body`, `a body on the path (${[...this.state.bodies.keys()].join(", ") || "no bodies"})`, side.body);
      if (b.component !== comp) return badParams(id, `/${k}/body`, "a body in the active component: cross-component references wait for step A2", side.body);
      solid.push(this.replayer.measure(b.body).closed);
    }
    if (solid[0] && solid[1]) return badParams(id, "/b/body", "a surface body: a and b are both solids, and one of them must be a surface", cornerSide(p["b"])?.body);
    return null;
  }

  private boundaryError(id: string, p: Record<string, unknown>, comp: string = this._activeComponent): ErrorBase | null {
    const own = typeof p["sketch"] === "string" ? p["sketch"] : this.lastSketch(comp);
    const check = (sketch: string | null, curves: unknown, pointer: string): ErrorBase | null => {
      if (sketch === null) return disabled(id, "no finished sketch on the path", "sketch.create, sketch.line, sketch.finish");
      const unusable = this.sketchError(sketch, "surface.boundary", comp);
      if (unusable) return { ...unusable, context: { ...unusable.context, pointer: `${pointer}/sketch` } };
      const unknown = this.curvesError(id, sketch, curves);
      return unknown ? { ...unknown, context: { ...unknown.context, pointer: `${pointer}${String(unknown.context?.["pointer"] ?? "")}` } } : null;
    };
    if (p["u"] === undefined) return check(own, p["curves"], "");
    for (const k of ["u", "v"] as const) {
      const entries = networkEntries(p[k], k);
      if (typeof entries === "string") continue;
      for (const [i, e] of entries.entries()) {
        if (!("curves" in e)) continue;
        const bad = check(e.sketch ?? own, e.curves, `/${k}/${i}`);
        if (bad) return bad;
      }
    }
    return null;
  }

  /** A body step tried first and refused when it would not build (as an emboss), else appended. */
  /** A solid sweep's or loft's body name, checked as a revolve's: a new body (or a join with nothing to join) takes
   *  `name` or the next free BodyN; a cut, an intersect or a join while the design has bodies makes none to name. */
  private newSolidName(id: string, params: Record<string, unknown>): Result<string | undefined> {
    const operation = params["operation"] ?? "new";
    const targets = this.targetsError(id, "/targets", params["targets"]) ?? this.featuresError(id, params);
    if (targets) return fail(targets);
    if ((operation === "cut" || operation === "intersect") && !this.hasBodyInComponent()) return fail(disabled(id, `no body to ${operation}`, `${id} with operation new`));
    if (operation === "intersect" && !namesTargets(params) && !this.hasSolidBody()) return fail(disabled(id, "no solid body to intersect: the design has only surface bodies", `surface.thicken, or ${id} with operation new`));
    const makes = operation === "new" || (operation === "join" && !namesTargets(params) && !this.hasSolidBody());
    if (params["name"] !== undefined && !makes) return fail(badParams(id, "/name", "absent: a join while the design has bodies joins the bodies it touches and makes none to name", params["name"]));
    const name = typeof params["name"] === "string" ? params["name"] : makes ? this.freshBodyName() : undefined;
    const taken = this.namesHeld();
    if (name !== undefined && taken.has(name)) return fail(badParams(id, "/name", `a name no other body uses (taken: ${[...taken].join(", ")})`, name));
    return { ok: true, value: name };
  }

  /** A sweep's path curves its path sketch does not have, refused before anything lands. */
  private pathError(id: string, sketch: string, path: unknown): ErrorBase | null {
    const sk = this.state.sketches.get(sketch);
    if (!sk || !Array.isArray(path)) return null;
    const i = path.findIndex((c) => !sk.model.curves.some((x) => x.id === c));
    if (i < 0) return null;
    const have = sk.model.curves.map((x) => x.id);
    return badParams(id, `/path/${i}`, `a curve of sketch ${sketch} (${have.slice(0, 20).join(", ") || "none"}${have.length > 20 ? ", …" : ""})`, path[i]);
  }

  /** A loft's sections, checked against the document: each sketch finished in `comp`, its picks and curves its own, a
   *  point section's point one of its sketch's. */
  private sectionsError(id: string, sections: unknown, comp: string = this._activeComponent): ErrorBase | null {
    const list = loftSections({ sections });
    if (!list) return null;
    for (const [i, s] of list.entries()) {
      const unusable = this.sketchError(s.sketch, id as "solid.loft", comp);
      if (unusable) return { ...unusable, context: { ...unusable.context, pointer: `/sections/${i}/sketch` } };
      const at = (e: ErrorBase | null) => (e ? { ...e, context: { ...e.context, pointer: `/sections/${i}${String(e.context?.["pointer"] ?? "")}` } } : null);
      if ("point" in s) {
        const sk = this.state.sketches.get(s.sketch)!;
        if (!sk.model.points.some((x) => x.id === s.point)) return badParams(id, `/sections/${i}/point`, `a point of sketch ${s.sketch}`, s.point);
        continue;
      }
      const bad = at(this.profilePicksError(id, s.sketch, s.profiles)) ?? at(this.curvesError(id, s.sketch, s.curves));
      if (bad) return bad;
    }
    return null;
  }

  /**
   * A split's params as its step records them, checked against the design: the body and the tool bodies of component `comp`,
   * its faces by role, its planes and its sketch by step id. `of`: the split an amend changes, which reads only what comes
   * before it; what the amend leaves as it was stays as recorded.
   */
  private splitParams(id: string, p: Readonly<Record<string, unknown>>, comp: string, of?: FoldedStep): Result<Record<string, unknown>> {
    let out: Record<string, unknown> = { ...p };
    const was = of?.params, kept = of ? this.splitMakersKept(of) : undefined;
    const same = (k: string) => was !== undefined && canonical(was[k] ?? null) === canonical(p[k] ?? null);
    const order = this.folded.steps.map((s) => s.stepId);
    const late = (step: string) => of !== undefined && (order.indexOf(step) >= order.indexOf(of.stepId) || this.dependsOn(step, of.stepId));
    const tool = trimTool(p["tool"]);
    const bodies: [string, string, unknown][] = [["body", "/body", p["body"]], ...(tool && "body" in tool ? [["tool", "/tool/body", tool.body] as [string, string, unknown]] : []), ...(Array.isArray(p["tool_bodies"]) ? p["tool_bodies"].map((n, i): [string, string, unknown] => ["tool_bodies", `/tool_bodies/${i}`, n]) : [])];
    for (const [key, pointer, name] of bodies) {
      if (same(key)) continue;
      const refused = this.targetsError(id, pointer, [name], kept, comp) ?? (of ? this.madeAfterError(of.stepId, pointer, name, kept) : null);
      if (refused) return fail({ ...refused, context: { ...refused.context, pointer } });
    }
    for (const { path, kind, ref } of splitRefList(p)) {
      const key = path.split("/")[1]!;
      if (same(key)) continue;
      if (kind === "plane") {
        const at = this.planeByKey(ref.step, comp);
        if (!at) return fail(badParams(id, path, `XY, XZ, YZ, {origin, normal}, a flat face {face: {step, role}}, or a construction plane by its step id or name (${this.planeChoices(comp)})`, ref.step));
        if (at.component !== comp) return fail(badParams(id, path, "a construction plane in the active component: cross-component references wait for step A2", ref.step));
        if (late(at.stepId)) return fail(badParams(id, path, `a construction plane made before the split ${of!.stepId}`, ref.step));
        out = withSplitRef(out, path, { ...ref, step: at.stepId });
        continue;
      }
      const named = this.surfaceRefs(id, path, "face", [ref], comp, true);
      if (!named.ok) return named;
      const before = of ? this.refBefore(named.value.refs[0]!, "faces", of.stepId) : named.value.refs[0]!;
      if (!before || late(before.step)) return fail(badParams(id, path, `a face of a body built before the split ${of!.stepId}`, ref));
      out = withSplitRef(out, path, before);
    }
    if (p["sketch"] !== undefined && !(same("sketch") && same("line") && same("curves"))) {
      const sketch = this.sketchByKey(String(p["sketch"]), comp) ?? String(p["sketch"]);
      const unusable = this.sketchError(sketch, "solid.split_body", comp);
      if (unusable) return fail(unusable);
      if (late(sketch)) return fail(badParams(id, "/sketch", `a sketch made before the split ${of!.stepId}`, p["sketch"]));
      const unknown = this.curvesError(id, sketch, p["line"] !== undefined ? [p["line"]] : p["curves"]);
      if (unknown) return fail(p["line"] !== undefined ? { ...unknown, context: { ...unknown.context, pointer: "/line" } } : unknown);
      out["sketch"] = sketch;
    }
    return ok(out);
  }

  /** By the names a split's params hold, the makers of the bodies it recorded. */
  private splitMakersKept(step: FoldedStep): Map<string, string> {
    const tool = trimTool(step.params["tool"]), d = step.decided;
    const more = Array.isArray(step.params["tool_bodies"]) ? step.params["tool_bodies"] : [];
    return keptMakers([step.params["body"], tool && "body" in tool ? tool.body : null, ...more], [d?.["body"], d?.["tool"], ...(Array.isArray(d?.["tool_bodies"]) ? d["tool_bodies"] : [])]);
  }

  /** The makers of the bodies a split names, for its entry: a rename later leaves it on them (`kept`: an amend's). */
  private splitDecision(p: Readonly<Record<string, unknown>>, kept?: ReadonlyMap<string, string>): Decided {
    const makerOf = (n: unknown) => kept?.get(String(n)) ?? this.bodyMaker(String(n));
    const body = makerOf(p["body"]), tool = trimTool(p["tool"]), by = tool && "body" in tool ? makerOf(tool.body) : undefined;
    const more = Array.isArray(p["tool_bodies"]) ? p["tool_bodies"].map(makerOf) : [];
    return { ...(body ? { body } : {}), ...(by ? { tool: by } : {}), ...(more.length && more.every((m) => m !== undefined) ? { tool_bodies: more } : {}) };
  }

  /**
   * Lands a split with the pieces it makes: its own entry (`land`, given what it records of them), then a solid.split_piece
   * step for each piece that has none yet (`piece` null), in one unit. The split's reply answers for them together.
   */
  private landSplit(meta: Meta, stepId: string, body: { readonly name: string; readonly maker: unknown; readonly several: boolean }, pieces: ReturnType<typeof keptPieces>, given: readonly string[], land: (record: readonly SplitPiece[], meta: Meta) => Result<OpResult>): Result<OpResult> {
    const minted = new Map(pieces.flatMap(({ piece }, i) => (piece === null ? [[i, this.mintStep()] as const] : [])));
    const record = pieces.map(({ made, piece }, i): SplitPiece => {
      const step = minted.get(i) ?? piece;
      return step ? { ...made, piece: step } : made;
    });
    if (!minted.size) {
      const landed = land(record, meta);
      return landed.ok ? ok({ ...landed.value, ...this.splitReply(body, record, this.draft?.state ?? this.state) }) : landed;
    }
    const held = this.namesHeld();
    const names = splitNames(body.name, minted.size, given, (n) => held.has(n));
    const comp = this.folded.steps.some((s) => s.stepId === stepId) ? this.stepComponentOf(stepId) : this._activeComponent;
    return this.unitOrPreview(meta, (next) => {
      const before = this.state;
      const first = land(record, next());
      if (!first.ok) return first;
      let last = first;
      for (const [i, step] of [...minted.values()].entries()) {
        const made = this.appendOp("solid.split_piece", { split: stepId, name: names[i]! }, next(), step, undefined, comp);
        if (!made.ok) return made;
        last = made;
      }
      const { changed: _changed, notices: _notices, ...reply } = first.value;
      void _changed, void _notices;
      const entry = this.log.all().at(-1)!.entry;
      return ok({ ...reply, revision: last.value.revision, head: last.value.head, warnings: [...new Set([...first.value.warnings, ...last.value.warnings])], ...this.unitBodies(before), ...this.changeReport(before, this.state, entry), ...this.splitReply(body, record, this.state), operationId: meta.operationId });
    });
  }

  /** The pieces of a split by several planes, for its reply. */
  private splitReply(of: { readonly maker: unknown; readonly several: boolean }, pieces: readonly SplitPiece[], state: ReplayState): Pick<OpResult, "pieces"> {
    if (!of.several) return {};
    const made = pieces.flatMap((x) => {
      const maker = x.piece ?? of.maker;
      const hit = [...state.bodies].find(([, b]) => b.maker === maker);
      const at = hit && this.replayer.pointOn(hit[1].body);
      return hit && at ? [{ body: hit[0], sides: [...x.key].map((c) => c === "+"), at }] : [];
    });
    return { pieces: made };
  }

  /** An amend of a split: its pieces are made afresh and matched with those it recorded, so each body stays the piece it
   *  was; a piece that is new gets a step, and the step of one that is gone goes with it (replay splitPieceBody). */
  private amendSplit(stepId: string, params: Record<string, unknown>, meta: Meta): Result<OpResult> {
    const step = this.folded.steps.find((s) => s.stepId === stepId)!;
    const merged = Object.fromEntries(Object.entries({ ...step.params, ...params }).filter(([, v]) => v !== null && v !== undefined));
    const named = this.splitParams("amend", merged, this.stepComponentOf(stepId), step);
    if (!named.ok) return named;
    const sent = Object.fromEntries(Object.entries(params).map(([k, v]) => [k, v === null || v === undefined ? null : named.value[k]]));
    const decided = this.splitDecision(named.value, this.splitMakersKept(step));
    const entry = (values: Record<string, unknown>, record: Decided, m: Meta): Entry => ({ kind: "amend", stepId, params: json(values), decided: json(record), intent: m.intent, operationId: m.operationId, at: this.stamp() });
    const was = recordedPieces(step.decided);
    const moved = canonical(named.value["keep_name_at"] ?? null) !== canonical(step.params["keep_name_at"] ?? null);
    // The point the name was put by counts once: from then on the name stays on that piece, wherever an edit takes it.
    const values = was && !moved && step.params["keep_name_at"] !== undefined ? { ...sent, keep_name_at: null } : sent;
    const tried = this.trial(step.command, () => this.appendEntry(entry(values, decided, meta), meta, stepId), stepId);
    if ("error" in tried) return fail(tried.error);
    const now = recordedPieces(tried.decided);
    if (!now) return this.appendEntry(entry(sent, decided, meta), meta, stepId);
    if (step.owner !== undefined) return fail(disabled("amend", "an extension's step cannot split a body into several yet", "trim_planes with trim_piece, which keeps one piece"));
    const pieces = was ? keptPieces(now, was, moved && named.value["keep_name_at"] !== undefined) : now.map((made, i) => ({ made, piece: i ? null : undefined }));
    return this.landSplit(meta, stepId, { name: this.bodyNameNow(decided["body"], named.value["body"]), maker: decided["body"], several: named.value["trim_planes"] !== undefined }, pieces, [], (record, m) => this.appendEntry(entry(sent, { ...decided, ...facingOf(tried.decided), pieces: record }, m), m, stepId));
  }

  private landTried(id: string, p: Record<string, unknown>, meta: Meta, decided: Decided | undefined): Result<OpResult> {
    const stepId = this.mintStep();
    const tried = this.trial(id, () => this.appendOp(id, p, meta, stepId, decided), stepId);
    if ("error" in tried) return fail(tried.error);
    return this.appendOp(id, p, meta, stepId, decided);
  }

  /** A construction command: what it names checked and recorded by step id and role, its name decided (construction geometry
   *  keeps one, so a rename never leaves a step that names it by name behind), then tried first: one that comes to nothing
   *  is refused. */
  private constructOp(id: PlaneCommand | DatumCommand, params: object, meta: Meta): Result<OpResult> {
    const bad = paramsError(id, params);
    if (bad) return fail(bad);
    if (this.state.openSketch) return fail(disabled(id, "a sketch is being edited", "sketch.finish"));
    const given = params as Record<string, unknown>;
    const sent: Record<string, unknown> = {};
    for (const k of isPlaneCommand(id) ? PLANE_KEYS[id] : DATUM_KEYS[id]) if (given[k] !== undefined) sent[k] = given[k];
    const refs = this.constructRefs(id, id, sent);
    if (!refs.ok) return refs;
    const kind = datumKind(id)!;
    const clash = typeof given["name"] === "string" ? this.datumNamedLike(kind, given["name"]) : null;
    if (clash) return fail(badParams(id, "/name", datumClash(kind, clash), given["name"]));
    const p = { ...refs.value, name: given["name"] ?? this.freshDatumName(kind) };
    const stepId = this.mintStep();
    const tried = this.trial(id, () => this.appendOp(id, p, meta, stepId), stepId);
    if ("error" in tried) return fail(tried.error);
    const r = this.appendOp(id, p, meta, stepId, tried.decided);
    return r.ok ? ok({ ...r.value, name: String(p.name) }) : r;
  }

  /** A command of construct.ts, as `execute` and its own method run it. */
  private constructCall(id: DatumCommand | AutoCommand, params: Record<string, unknown>, meta: Meta): Result<OpResult> {
    return this.mutate(id, params, meta, () => (isAutoCommand(id) ? this.constructAuto(id, params, meta) : this.expressed(id, params, meta, (p, m) => this.constructOp(id, p, m))));
  }

  /** construct.plane, .axis and .point (construct.ts methodCalls): the first call that builds. The refusal, when none does,
   *  is the first a command gave that takes the references, else a list of the commands. */
  private constructAuto(id: AutoCommand, params: Record<string, unknown>, meta: Meta): Result<OpResult> {
    const bad = paramsError(id, params);
    if (bad) return fail(bad);
    if (this.state.openSketch) return fail(disabled(id, "a sketch is being edited", "sketch.finish"));
    const { aheadMint, ahead } = this;
    let first: ErrorBase | null = null, lacks = false;
    for (const call of methodCalls(id, params["refs"] as unknown[], (params["with"] ?? {}) as Record<string, unknown>)) {
      // Each try takes the step id a preview of this call built ahead: only the one that builds keeps it.
      this.aheadMint = aheadMint;
      this.ahead = ahead;
      let fits = true;
      const command = call.id as PlaneCommand | DatumCommand;
      const r = this.expressed(command, call.params, meta, (p, m) => {
        const unfit = paramsError(command, p);
        // A param beside the references that is wrong, or an offset that is missing, is what to say: the command does take
        // these references. Without an angle a plane at an angle is not what was asked for (upstream requires it there).
        const key = String(unfit?.context?.["pointer"]).split("/")[1] ?? "";
        fits = unfit === null || !(constructRefKeys(command).includes(key) || (key === "angle" && p["angle"] === undefined));
        return unfit ? fail(unfit) : this.constructOp(command, p, m);
      });
      if (r.ok) return ok({ ...r.value, method: command });
      if (!fits) continue;
      // A reference that names nothing comes before a value that is missing: no command takes it.
      const at = String(r.error.context?.["pointer"]).split("/")[1] ?? "";
      const named = r.error.code === "UnresolvedReference" || constructRefKeys(command).includes(at);
      if (first && !(lacks && named)) continue;
      first = r.error;
      lacks = !named && r.error.code === "BadParams";
    }
    return fail(first ?? badParams(id, "/refs", `references one of its commands takes (${methodLabels(id)})`, params["refs"]));
  }

  /** Plane<n>, Axis<n> or Point<n>, the lowest number no construction geometry of the kind has in the active component. */
  private freshDatumName(kind: DatumKind): string {
    const taken = new Set(this.datumNames(this._activeComponent, kind).map((x) => foldCase(x.name)));
    let n = 1;
    while (taken.has(`${kind}${n}`)) n++;
    return `${DATUM_LABEL[kind]}${n}`;
  }

  /** The construction plane, axis or point in `comp`, other than `exceptStep`, called `name` with ASCII case ignored, as
   *  sketchNamedLike. A plane and an axis may share a name: a reference says which kind it names. */
  private datumNamedLike(kind: DatumKind, name: string, exceptStep?: string, comp: string = this._activeComponent): { stepId: string; name: string } | null {
    return this.datumNames(comp, kind).find((x) => x.stepId !== exceptStep && foldCase(x.name) === foldCase(name)) ?? null;
  }

  /** The names the construction geometry of `comp` has (of one kind, or all), read from the log and not from what built: a
   *  step in conflict keeps its name. */
  private datumNames(comp: string, kind?: DatumKind): { readonly stepId: string; readonly name: string }[] {
    const gone = new Set(this.state.steps.filter((x) => x.status === "retracted").map((x) => x.stepId));
    return this.folded.steps
      .filter((s) => (kind ? datumKind(s.command) === kind : isConstructCommand(s.command)) && !gone.has(s.stepId) && this.stepComponentOf(s.stepId) === comp)
      .map((s) => ({ stepId: s.stepId, name: String(s.params["name"] ?? "") }));
  }

  private datumStates(kind: DatumKind): ReadonlyMap<string, Readonly<PlaneState | AxisState | PointState>> {
    return kind === "plane" ? this.state.planes : kind === "axis" ? this.state.axes : this.state.points;
  }

  /** Construction geometry that built, by its step id or by its name in `comp`. */
  private datumByKey(kind: DatumKind, key: string, comp: string = this._activeComponent): Readonly<PlaneState | AxisState | PointState> | null {
    const all = this.datumStates(kind);
    return all.get(key) ?? [...all.values()].find((x) => x.component === comp && x.name === key) ?? null;
  }

  /** What the refusal of unknown construction geometry lists. */
  private datumChoices(kind: DatumKind, comp: string): string {
    return [...this.datumStates(kind).values()].map((x) => (x.component === comp ? `${x.name} (${x.stepId})` : x.stepId)).join(", ") || "none yet";
  }

  /** A construction plane that built, by its step id or by its name in `comp`. */
  private planeByKey(key: string, comp: string = this._activeComponent): Readonly<PlaneState> | null {
    return this.datumByKey("plane", key, comp) as Readonly<PlaneState> | null;
  }

  /** What the refusal of an unknown construction plane lists. */
  private planeChoices(comp: string): string {
    return this.datumChoices("plane", comp);
  }

  /**
   * What a construction step's params name (`command`'s), as the step records it: other construction geometry by its step id,
   * a face, edge or corner by its role, a sketch by its step id; each in `comp`, the step's component, and (for an amend,
   * `of`) made before it, so none waits for itself.
   */
  private constructRefs(id: string, command: string, p: Record<string, unknown>, comp: string = this._activeComponent, of?: string, held?: ReadonlySet<string>): Result<Record<string, unknown>> {
    // An entry of a list that an amend sends back as recorded (`held`) stays too.
    const kept = (at: string) => {
      const [, key, i] = at.split("/");
      return held !== undefined && i !== undefined && held.has(canonical((p[key!] as unknown[])[Number(i)]));
    };
    let out = { ...p };
    const order = this.folded.steps.map((s) => s.stepId);
    const what = datumKind(command)!;
    const elsewhere = what === "plane" ? "in the plane's own component (make the plane in that component: a sketch of any component may use it)" : `in the ${what}'s own component (make the ${what} in that component)`;
    const early = (path: string, step: string, got: unknown): ErrorBase | null =>
      of === undefined || order.indexOf(step) < order.indexOf(of) ? null : badParams(id, path, `made before construction ${what} ${of}: ${what === "axis" ? "an axis" : `a ${what}`} may only be ${what === "plane" ? "measured" : "made"} from what comes before it`, got);
    for (const { at, path, kind, ref, bare } of constructRefList(p)) {
      if (kept(at)) continue;
      const datum = datumOfRole(ref.role);
      if (kind === "plane" || kind === "axis" || kind === "construct_point") {
        const found = this.datumByKey(datum!, ref.step, comp);
        const origin = datum === "plane" ? "XY, XZ, YZ, or " : datum === "axis" ? "X, Y, Z, or " : "";
        if (!found) return fail(badParams(id, path, `${origin}a construction ${datum} by its step id or name (${this.datumChoices(datum!, comp)})`, ref.step));
        if (found.component !== comp) return fail(badParams(id, path, `a construction ${datum} ${elsewhere}`, ref.step));
        const late = early(path, found.stepId, ref.step);
        if (late) return fail(late);
        out = withRefAt(out, at, refValue({ step: found.stepId, role: DATUM_ROLE[datum!] }, bare));
        continue;
      }
      const named = this.namedRef(id, at, { kind, ref }, comp);
      if (!named.ok) return named;
      const to = (named.value as { ref: EntityRef }).ref;
      if (this.refComponent(to, kind === "face" ? "faces" : kind === "edge" ? "edges" : "vertices") !== comp) return fail(badParams(id, path, `a ${kind === "vertex" ? "corner" : kind} of a body ${elsewhere}`, ref));
      const late = early(path, to.step, ref);
      if (late) return fail(late);
      out = withRefAt(out, at, { [kind]: to });
    }
    for (const { at, path, sketch, point, curve } of constructSketchList(p)) {
      if (kept(at)) continue;
      const key = this.sketchByKey(sketch, comp);
      const sk = key === null ? undefined : this.state.sketches.get(key);
      if (!sk) return fail(badParams(id, path, "a sketch on the path: its sketch.create step id or its name", sketch));
      if (sk.component !== comp) return fail(badParams(id, path, `a sketch ${elsewhere}`, sketch));
      const late = early(path, sk.stepId, sketch);
      if (late) return fail(late);
      out = withRefAt(out, path, sk.stepId);
      if (curve !== undefined) {
        // A plane at an angle turns about a line; the other commands say themselves which curves they take.
        const axis = isPlaneCommand(command) && at === "/axis" ? sketchAxis(sk, curve) : null;
        if (typeof axis === "string") return fail(badParams(id, `${at}/curve`, `a line of sketch ${sketch} (${axis})`, curve));
        const curves = [...sk.model.curves, ...wiresOf(sk.model)].map((c) => c.id);
        if (!curves.includes(curve)) return fail(badParams(id, `${at}/curve`, `a curve of sketch ${sketch} (${curves.slice(0, 40).join(", ")})`, curve));
      }
      if (point !== undefined && resolvePoint(sk.model, point) === null) return fail(badParams(id, `${at}/point`, `a point of sketch ${sketch}, or <curve>.start, .end or .center (unknown sketch point \`${point}\`)`, point));
    }
    return ok(out);
  }

  /**
   * A surface tool's faces or edges (`kind`): each `{step, role}` (or `{step, index}`, recorded by its role) of a step
   * whose roles are stable, on a body of the active component, each once; with the maker of the body each is on.
   * `single`: the param holds one reference, not a list, so `pointer` is that reference's own.
   */
  private surfaceRefs(id: string, pointer: string, kind: "face" | "edge", list: readonly unknown[], comp: string = this._activeComponent, single = false): Result<{ refs: EntityRef[]; makers: string[] }> {
    const refs: EntityRef[] = [];
    const makers: string[] = [];
    for (const [i, raw] of list.entries()) {
      const ref = raw as EntityRef;
      const at = single ? pointer : `${pointer}/${i}`;
      const producer = this.state.steps.find((s) => s.stepId === ref.step);
      if (!producer?.topology) return fail({ ...this.unknownProducer(ref), context: { pointer: at, ref } });
      const unstable = positionalRoles(id, `${at}/step`, producer, kind, ref.step);
      if (unstable) return fail(unstable);
      const items = kind === "face" ? producer.topology.faces : producer.topology.edges;
      const hit = items.find((x) => (ref.role !== undefined ? x.role === ref.role : x.index === ref.index));
      if (!hit) return fail(unresolvedReference(ref, ref.step, items.map((x) => x.role)));
      const numbered = numberedRole(id, at, hit.role, kind, ref.step);
      if (numbered) return fail(numbered);
      const named = { step: ref.step, role: hit.role };
      if (this.refComponent(named, kind === "face" ? "faces" : "edges") !== comp) return fail(badParams(id, at, `a ${kind} of a body in the active component: cross-component references wait for step A2`, raw));
      if (refs.some((r) => r.step === named.step && r.role === named.role)) return fail(badParams(id, at, `each ${kind} once`, raw));
      const part = producer.bodies?.find((b) => (kind === "face" ? b.topology.faces : b.topology.edges).some((x) => x.role === hit.role));
      refs.push(named);
      makers.push(part?.maker ?? this.state.makerOf.get(ref.step) ?? ref.step);
    }
    return ok({ refs, makers });
  }

  /** The makers of the bodies a stitch, an unstitch or a reverse normal names, for its entry (replay surfaceToolMakers): a
   *  rename later leaves the step on the bodies it named. `kept`: names the step held, by maker (an amend). */
  private surfaceBodiesDecision(command: string, params: Record<string, unknown>, kept?: ReadonlyMap<string, string>): Decided | undefined {
    const makerOf = (n: unknown) => kept?.get(String(n)) ?? this.bodyMaker(String(n));
    if (command === "surface.stitch") {
      const list = Array.isArray(params["bodies"]) ? params["bodies"] : [];
      const makers = list.map(makerOf);
      return makers.length && makers.every((m) => m !== undefined) ? { bodies: makers as string[] } : undefined;
    }
    if (command === "surface.match") {
      const out: Record<string, string> = {};
      for (const k of ["body", "target"] as const) {
        const m = makerOf(params[k]);
        if (m) out[k] = m;
      }
      return Object.keys(out).length ? out : undefined;
    }
    if (command === "surface.unstitch" || command === "surface.reverse_normal" || command === "surface.fair" || (command === "solid.shell" && params["body"] !== undefined)) {
      const maker = makerOf(params["body"]);
      return maker ? { body: maker } : undefined;
    }
    // A surface fillet's or chamfer's two bodies.
    if (command === "surface.fillet" || command === "surface.chamfer") {
      const out: Record<string, string> = {};
      for (const k of ["a", "b"] as const) {
        const side = cornerSide(params[k]);
        const m = side ? makerOf(side.body) : undefined;
        if (m) out[k] = m;
      }
      return Object.keys(out).length ? out : undefined;
    }
    // A trim's body, its other surface and its cutting sheet; an extension's body to go up to (each by maker).
    if (command === "surface.trim" || command === "surface.extend") {
      const out: Record<string, string> = {};
      const by = (k: string, v: unknown) => {
        const m = typeof v === "string" ? makerOf(v) : undefined;
        if (m) out[k] = m;
      };
      if (command === "surface.trim") {
        by("body", params["body"]);
        by("with", params["with"]);
        const t = trimTool(params["tool"]);
        if (t && "body" in t) by("tool", t.body);
      } else {
        const t = trimTool(params["up_to"]);
        if (t && "body" in t) by("up_to", t.body);
      }
      return Object.keys(out).length ? out : undefined;
    }
    return undefined;
  }

  /** The step that made the body a thicken names, for its entry: replay reads the body that step built (thickenBinding),
   *  so renaming the body later, or another body taking its name after it is retracted, leaves the thicken as it was. */
  private thickenDecision(params: Record<string, unknown>): Decided | undefined {
    const source = thickenSource(params);
    const held = source === null ? undefined : this.state.bodies.get(source);
    const targets = this.targetsDecision(params);
    return held || targets ? { ...(held ? { bodies: [held.step], ...this.boundMaker(held) } : {}), ...(targets ? { targets } : {}) } : undefined;
  }

  /** Which body a step that binds one by its last step means, when that step changed the body and did not make it: the
   *  body's maker, beside the step (replay boundBody). A move of several bodies needs it now, and one of a single body once
   *  its bodies are edited. */
  private boundMaker(held: { readonly step: string; readonly maker: string }): { maker?: string } {
    return held.step === held.maker ? {} : { maker: held.maker };
  }

  /** Whether `comp` (default active component) has any body. */
  /** Whether `comp` has a body: what a step that names no body works on (one that names a body or a face may work on another
   *  component's, decision 62 of the extensions plan). */
  private hasBodyInComponent(comp: string = this._activeComponent): boolean {
    for (const b of this.state.bodies.values()) if (b.component === comp) return true;
    return false;
  }

  /** Whether `comp` (default active component) has a solid (closed) body: a join with no targets and none to join makes a new body. */
  private hasSolidBody(comp: string = this._activeComponent): boolean {
    for (const b of this.state.bodies.values()) if (b.component === comp && !isMeshBody(b.body) && this.replayer.measure(b.body).closed) return true;
    return false;
  }

  /** What a fillet's index picks mean (replay.ts edgeDecision) and how each picked edge lies (edgePlaces.ts), for its entry: an
   *  amended fillet's pick the step already had keeps what it recorded (nothing, in a design saved before places were), and
   *  only new picks are read from the document as it stands. */
  private filletDecision(edges: unknown, was?: FoldedStep): Decided | undefined {
    const parsed = parseFilletEdges(edges);
    if (!parsed || parsed.all) return undefined;
    const recorded = was ? (recordedPicks(was) as EntityRef[] | undefined) : undefined;
    const had = (was && parseFilletEdges(was.params["edges"])?.refs) ?? [], places = recordedPlaces(was?.decided, had.length);
    const kept = new Map(had.map((r, i) => [canonical(r), { ref: recorded?.[i] ?? r, place: places[i] ?? null }] as const));
    const refs = parsed.refs.map((r) => kept.get(canonical(r))?.ref ?? r);
    const named = refs.some((r) => r.index !== undefined) ? edgeDecision(refs, (id) => this.edgesOf(id)) : refs;
    const lie = parsed.refs.map((r, i) => {
      const held = kept.get(canonical(r));
      // An edge of a design saved before places were is the one that has its name now.
      return held?.place ?? (held && was && this.answered(was.stepId, r) ? null : this.replayer.edgePlaceOf(this.state, named?.[i] ?? r));
    });
    const decided = { ...(named && parsed.refs.some((r) => r.index !== undefined) ? { edges: named } : {}), ...(lie.some((x) => x !== null) ? { [EDGE_PLACES]: lie } : {}) };
    return Object.keys(decided).length ? decided : undefined;
  }

  /** Whether an answered conflict says what the pick `ref` of step `stepId` means. */
  private answered(stepId: string, ref: EntityRef): boolean {
    return this.folded.resolutions.has(conflictKey(stepId, ref));
  }

  /** What an amend by its edges' current names records of that, for the answers the step got before not to hold for them. */
  private edgesNamedNow(step: FoldedStep): Decided {
    return this.edgesNow === step.stepId ? { [EDGES_NOW]: true } : {};
  }

  /** The edges a fillet's picks mean: a pick the step already had stands for the edge a rebind answering it names, or the
   *  edge it recorded, by the name it has now; a new pick for itself. */
  private meantFilletRefs(step: FoldedStep, refs: readonly EntityRef[]): EntityRef[] {
    const old = parseFilletEdges(step.params["edges"]);
    if (!old || old.all) return [...refs];
    const now = this.state.steps.find((s) => s.stepId === step.stepId)?.edges;
    const meant = now ?? (recordedPicks(step, this.folded.resolutions) as EntityRef[] | undefined);
    const byPick = new Map(old.refs.map((o, i) => [canonical(o), meant?.[i] ?? o] as const));
    return refs.map((r) => byPick.get(canonical(r)) ?? r);
  }

  /** The edges a step built, as the document stands. */
  private edgesOf(stepId: string): Topology["edges"] | undefined {
    return this.state.steps.find((s) => s.stepId === stepId)?.topology?.edges;
  }

  /** The requirement `stepId` names, when it is one on the path and not retracted. */
  private liveRequirement(stepId: string) {
    return this.folded.requirements?.find((r) => r.stepId === stepId && !this.folded.retracted.has(stepId));
  }

  /** A step amend and retract may target: on the path and not retracted or deleted with its component. */
  private liveStep(id: string, stepId: string): Result<StepResult> {
    const step = this.state.steps.find((s) => s.stepId === stepId);
    if (!step) return fail(badParams(id, "/stepId", "a step on the path", stepId));
    if (this.state.deletedSteps.has(stepId)) return fail(badParams(id, "/stepId", "a step that has not been deleted with its component", stepId));
    if (step.status === "retracted") {
      // A sketch's own step leaves with its retracted sketch.create (Delete, Cancel Sketch) without a retract of its own.
      const sketch = this.folded.retracted.has(stepId) ? undefined : this.folded.steps.find((s) => s.stepId === stepId)?.params["sketch"];
      const expected = sketch === undefined ? "a step that is not retracted" : `a step whose sketch is on the path (it went with sketch ${String(sketch)}, retracted; undoing back past that retract brings both back)`;
      return fail(badParams(id, "/stepId", expected, stepId));
    }
    return ok(step);
  }

  /** sketch.create with `project_edges` on a face: the sketch, and the face's outline projected into it, as one unit. */
  private createWithOutline(params: { plane: unknown; name?: string; flip?: boolean | "x" | "y"; project_edges?: boolean }, meta: Meta): Result<OpResult> {
    const { project_edges: _on, ...create } = params;
    void _on;
    return this.unitOrPreview(meta, (next) => {
      const made = this.sketch.create(create, next());
      if (!made.ok) return made;
      const sketch = made.value.feature;
      const drawn = this.sketch.project({ refs: [this.folded.steps.find((s) => s.stepId === sketch)!.params["plane"]], outline: true, sketch }, next(`${meta.intent}: the face's outline`));
      // An outline the sketch cannot hold (an ellipse, a spline) is no reason to refuse the sketch.
      if (!drawn.ok) return ok({ ...made.value, projected: null, warnings: [`the face's outline is not in the sketch: ${drawn.error.what}`, ...made.value.warnings], operationId: meta.operationId });
      const { revision, head, created, evaluation, warnings } = drawn.value;
      return ok({ ...made.value, revision, head, ...(created ? { created } : {}), evaluation, warnings, projected: this.state.sketches.get(sketch)?.model.links?.at(-1)?.id ?? null, operationId: meta.operationId });
    });
  }

  /** A sketch plane or a projection's reference as step `stepId` reads it: its face, or the one a rebind answered it with. */
  private faceRead(stepId: string, plane: unknown): unknown {
    const face = parseFacePlane(plane);
    const res = face ? this.folded.resolutions.get(conflictKey(stepId, face)) : undefined;
    return res && "rebind" in res ? { ...(plane as Record<string, unknown>), face: res.rebind } : plane;
  }

  /** The step that projects the outline of the face `sketch` lies on, while it is linked and follows that face: a
   *  sketch.project of the face alone as the sketch's first step (createWithOutline's, or one drawn by hand), each read
   *  after its rebinds. Null when there is none. */
  private faceOutline(sketch: string): string | null {
    const live = this.folded.steps.filter((s) => !this.folded.retracted.has(s.stepId));
    const plane = live.find((s) => s.stepId === sketch)?.params["plane"];
    if (!parseFacePlane(plane)) return null;
    const first = live.find((s) => s.params["sketch"] === sketch);
    if (first?.command !== "sketch.project" || first.params["projection_link"] === false || first.params["frozen"] === true) return null;
    const refs = first.params["refs"];
    return Array.isArray(refs) && refs.length === 1 && samePlace(this.faceRead(first.stepId, refs[0]), this.faceRead(sketch, plane)) ? first.stepId : null;
  }

  /** The record of projection `step` with the curves and points its links hold now: since it landed its source may have
   *  gained or lost some (link.ts rebuildLink), and what the sketch builds on them names them by the ids they have.
   *  Undefined when it did not build or holds no links. */
  private projectionNow(step: FoldedStep): SketchDecision | undefined {
    const d = sketchDecision(step);
    // As the step leaves the sketch: a later step may have deleted, freed or merged some of it.
    const model = this.state.projected.get(step.stepId);
    if (!d?.links?.length || !model) return undefined;
    const links = new Set(d.links.map((l) => l.id));
    const held = <T extends { readonly link?: string }>(xs: readonly T[]): T[] => structuredClone(xs.filter((x) => x.link !== undefined && links.has(x.link)));
    return { ...d, points: held(model.points), curves: held(model.curves), counters: { ...model.counters } };
  }

  /** The flip a sketch takes on the plane it is on, as placedPlane records one: `now` is its frame with `was`, the flip it
   *  has, applied. */
  private turnedOver(id: string, flip: unknown, now: Frame | undefined, was: unknown): Result<{ plane?: unknown; flip?: "x" | "y" }> {
    try {
      // A sketch that did not build has no frame to choose the axis from: replay chooses it.
      if (!now) return ok(flip ? { flip: flip as "x" | "y" } : {});
      const axis = flipAxis(flip, was === "x" || was === "y" ? flipFrame(now, was === "y") : now);
      return ok(axis ? { flip: axis } : {});
    } catch {
      return fail(badParams(id, "/flip", "true, false, \"x\" or \"y\"", flip));
    }
  }

  /**
   * Moves sketch `id` to `plane` (Redefine Sketch Plane, and an amend of its sketch.create that changes its plane or flip):
   * the plane checked as placedPlane checks it (a face before the sketch, named by its role; `flip` undefined keeps the
   * sketch facing the way it did), or only turned over where it lies (`plane` undefined), recorded as an amend of the
   * sketch.create with `extra` (an amend's other keys), and
   * tried first (upstream redefine_sketch): refused when the sketch, or a step of it that built, would not build there.
   */
  private replane(id: KeyedCommand | "amend", sketch: string, plane: unknown, flip: unknown, extra: Record<string, unknown>, meta: Meta): Result<OpResult> {
    const sk = this.state.sketches.get(sketch);
    const now = sk?.frame;
    const skComp = sk?.component ?? this.stepComponentOf(sketch);
    const skStep = this.folded.steps.find((s) => s.stepId === sketch);
    if (skStep && skComp !== (skStep.component ?? ROOT_COMPONENT) && (parseFacePlane(plane) || planeRefOf(plane))) {
      return fail(badParams(id, "/plane", "an origin or custom plane (retract the component.move_features that moved this sketch before redefining it onto a face or a construction plane)", plane));
    }
    const placed = plane === undefined ? this.turnedOver(id, flip, now, skStep?.params["flip"]) : this.placedPlane(id, plane, flip, now, sketch, skComp);
    if (!placed.ok) return placed;
    // The outline of the face the sketch leaves stays where it is, frozen: read from the old face onto the new plane it
    // would fold up. Upstream (redefine_in_place) breaks its link instead; here the sketch's dimensions replay, and would
    // move curves that are free, and an extrude that names no profiles would take the outline for drawn.
    const built = (step: string) => this.state.steps.find((s) => s.stepId === step)?.status === "ok";
    const outline = plane !== undefined && built(sketch) ? this.faceOutline(sketch) : null;
    if (outline && built(outline) && !samePlace(placed.value.plane, this.faceRead(sketch, skStep?.params["plane"]))) {
      return this.unitOrPreview(meta, (next) => {
        // Appended rather than amended: a step another component's features were moved to takes no amend, and nothing the
        // sketch holds changes with it.
        const step = this.folded.steps.find((s) => s.stepId === outline)!;
        const now = this.projectionNow(step);
        const m = next();
        const kept = this.appendEntry({ kind: "amend", stepId: outline, params: { frozen: true }, ...(now ? { decided: json({ ...step.decided, sketch: now }) } : {}), ...this.entryMeta(m) }, m, outline);
        if (!kept.ok) return kept;
        const moved = this.replane(id, sketch, plane, flip, extra, next());
        return moved.ok ? ok({ ...moved.value, operationId: meta.operationId }) : moved;
      });
    }
    const amended = { ...extra, ...(plane === undefined ? {} : { plane: placed.value.plane }), flip: placed.value.flip ?? null };
    const entry: Entry = { kind: "amend", stepId: sketch, params: json(amended), intent: meta.intent, operationId: meta.operationId, at: this.stamp() };
    const before = new Map(this.state.steps.map((x) => [x.stepId, x.status] as const));
    const own = new Set([sketch, ...this.folded.steps.filter((x) => x.params["sketch"] === sketch).map((x) => x.stepId)]);
    const outer = this.draft;
    this.draft = { state: this.state };
    try {
      const r = this.appendEntry(entry, meta, sketch);
      if (!r.ok) return r;
      const broke = this.draft.state.steps.find((x) => own.has(x.stepId) && before.get(x.stepId) === "ok" && x.status !== "ok");
      if (broke) return fail(sketchRefused(id, `on that plane ${broke.command} ${broke.stepId} would ${broke.status === "conflict" ? "lose its reference" : broke.status === "skipped" ? "be skipped" : "fail"}${broke.error ? `: ${broke.error}` : ""}`));
    } finally {
      this.draft = outer;
    }
    return this.appendEntry(entry, meta, sketch);
  }

  /** An amend must pass what the typed call checks, on the params the step will have after it. */
  private amendError(command: string, stepId: string, params: Record<string, unknown>): ErrorBase | null {
    const shape = shapeError("amend", params);
    if (shape) return shape;
    if (!(command in KEYS)) return badParams("amend", "/stepId", "a step of a command this pilot implements", command);
    if (command === "sketch.edit") return badParams("amend", "/stepId", "a step with something to change: an Edit Sketch step only opens its sketch (undo or retract it instead)", stepId);
    // The keys as sent: a null removes a key below, so an unknown key set to null must be refused here.
    const allowed: readonly string[] = KEYS[command as KeyedCommand];
    for (const [k, v] of Object.entries(params)) if (!allowed.includes(k)) return badParams("amend", `/${brief(k)}`, `absent: ${command} takes ${allowed.join(", ")}`, v);
    const current = this.folded.steps.find((s) => s.stepId === stepId)?.params ?? {};
    // An amend sets keys; null removes an optional one (as DocumentLog.fold does).
    const merged: Record<string, unknown> = { ...current, ...params };
    for (const [k, v] of Object.entries(merged)) if (v === null) delete merged[k];
    // The names a pattern gave its copies follow them to another count (patternAmended): only names sent are checked.
    const checked = isSolidPattern(command) && !("body_names" in params) ? without(merged, "body_names") : merged;
    const bad = paramsError(command as KeyedCommand, checked) ?? dimensionWordError("amend", command, params);
    if (bad) return { ...bad, context: { ...bad.context, amend: stepId } };
    if (command === "solid.split_body") {
      for (const k of ["body_name", "body_names"]) if (k in params) return badParams("amend", `/${k}`, "absent: they name the new bodies as the split makes them; rename a body by an amend of its own step's name", params[k]);
    }
    if (command === "solid.split_piece") {
      if ("split" in params && params["split"] !== current["split"]) return badParams("amend", "/split", `unchanged (${String(current["split"])}): a piece stays with its split`, params["split"]);
      if (params["name"] === null) return badParams("amend", "/name", "a non-empty string (a body keeps a name)", null);
      if (typeof params["name"] === "string" && params["name"] !== current["name"] && this.namesHeld(stepId).has(params["name"])) return badParams("amend", "/name", "a name no other body uses", params["name"]);
    }
    if (command === "sketch.create" && "project_edges" in params) {
      return badParams("amend", "/project_edges", "absent: the face's outline is a sketch.project step of its own; retract that step, or project the face with sketch.project", params["project_edges"]);
    }
    if (command === "sketch.insert_svg" || command === "sketch.insert_dxf") {
      for (const k of ["plane", "name"]) {
        if (params[k] !== undefined && params[k] !== null) return badParams("amend", `/${k}`, "absent: the sketch an insert made with none open is a sketch.create step of its own; amend that step's plane or name", params[k]);
      }
    }
    if ((isSketchEdit(command) || command === "sketch.finish") && "sketch" in params && params["sketch"] !== current["sketch"]) {
      return badParams("amend", "/sketch", `unchanged (${String(current["sketch"])}): geometry does not move between sketches`, params["sketch"]);
    }
    const stepRec = this.folded.steps.find((s) => s.stepId === stepId);
    const stepComp = this.stepComponentOf(stepId);
    if (stepRec && stepComp !== (stepRec.component ?? ROOT_COMPONENT)) {
      const scopeKeys = [
        "operation", "targets", "target", "tools", "bodies", ...FEATURE_KEYS, "face", "to", "edges", "axis", "body", "tool", "tool_faces", "tool_bodies", "trim_planes",
        "sketch", "path_sketch", "sections", "plane", "base", "through", "pivot", "through_all", "through_all2", "refs", "entities",
      ];
      const held = (p: Record<string, unknown>, k: string): unknown => (k === "operation" && p[k] === "new" && NEW_BY_DEFAULT.has(command) ? null : (p[k] ?? null));
      const touchesMovedScope =
        scopeKeys.some((k) => !(isPrimitive(command) && (k === "base" || k === "axis")) && k in params && canonical(held(params, k)) !== canonical(held(current, k)))
        || (isSketchEdit(command) && (stepRefs(command, params) !== null || (Array.isArray(modelOperands(command, params)) && (modelOperands(command, params) as unknown[]).length > 0)));
      if (touchesMovedScope) {
        return badParams("amend", "/stepId", "an unmoved step (retract the component.move_features that moved this step before changing its boolean operation or references)", stepId);
      }
    }
    if (command === "occurrence.copy") {
      for (const k of ["translate", "in_place", "occurrence", "path", "parent_path"]) {
        if (k in params) return badParams("amend", `/${k}`, `absent: ${k} is not stored on occurrence.copy (use occurrence.move or occurrence.reparent)`, params[k]);
      }
      if ("component" in params && params["component"] !== current["component"]) {
        return badParams("amend", "/component", "unchanged: an occurrence's component cannot be amended", params["component"]);
      }
      if ("mirror" in params) return badParams("amend", "/mirror", "absent: a mirror's placement is owned by component.mirror", params["mirror"]);
      if (mirrorSpecOf(current) && ("transform" in params || "parent" in params)) {
        return badParams("amend", "transform" in params ? "/transform" : "/parent", "absent: a mirror's placement follows its source", params["transform"] ?? params["parent"]);
      }
      if ("parent" in params) {
        const compId = String(current["component"] ?? "");
        let nextParent: string;
        if (params["parent"] === null) {
          nextParent = stepRec?.component ?? ROOT_COMPONENT;
        } else {
          const resolved = resolveComponent(this.state, params["parent"], "parent");
          if ("error" in resolved) return badParams("amend", "/parent", resolved.error, params["parent"]);
          nextParent = resolved.id;
        }
        if (wouldContainItself(this.state.occurrences, compId, nextParent)) {
          return badParams("amend", "/parent", "a component can't contain itself", params["parent"]);
        }
        if (componentDepth(this.state.components, nextParent) >= MAX_COMPONENT_DEPTH) {
          return badParams("amend", "/parent", `component nesting exceeds ${MAX_COMPONENT_DEPTH} levels`, params["parent"]);
        }
      }
    }
    if (command === "component.create") {
      if ("parent" in params) return badParams("amend", "/parent", "absent: a component's parent cannot be amended", params["parent"]);
      if ("activate" in params) return badParams("amend", "/activate", "absent: activate is session state and cannot be amended", params["activate"]);
      if ("mirror" in params) return badParams("amend", "/mirror", "absent: a mirror's placement is owned by component.mirror", params["mirror"]);
      if (mirrorSpecOf(current) && "transform" in params) return badParams("amend", "/transform", "absent: a mirror's placement follows its source", params["transform"]);
      for (const k of ["bom_quantity", "virtual"]) if (k in params) return badParams("amend", `/${k}`, `absent: change a component's ${k} with component.metadata.set`, params[k]);
      if ("name" in params && (params["name"] === null || (typeof params["name"] === "string" && !params["name"].trim()))) {
        return badParams("amend", "/name", "a non-empty string (a component keeps a name)", params["name"]);
      }
    }
    if (command === "component.rename") {
      if ("component" in params) return badParams("amend", "/component", "absent: rename target cannot be amended", params["component"]);
      if ("name" in params && (params["name"] === null || (typeof params["name"] === "string" && !params["name"].trim()))) {
        return badParams("amend", "/name", "a non-empty string", params["name"]);
      }
    }
    // Only a new name is checked: a sketch from a log saved before the check may share its name with another and keep it.
    const datum = datumKind(command);
    if (datum && "name" in params) {
      if (params["name"] === null) return badParams("amend", "/name", `a name (a construction ${datum} keeps one)`, null);
      const held = params["name"] === current["name"] ? null : this.datumNamedLike(datum, String(params["name"]), stepId, stepComp);
      if (held) return badParams("amend", "/name", datumClash(datum, held), params["name"]);
    }
    const renamed = command === "sketch.create" && typeof params["name"] === "string" && params["name"] !== current["name"];
    const clash = renamed ? this.sketchNamedLike(params["name"] as string, stepId, stepComp) : null;
    if (clash) return badParams("amend", "/name", `a name no other sketch has, ASCII case ignored (sketch ${clash.stepId} is called ${clash.name})`, params["name"]);
    if (command === "solid.pipe" && ("path_sketch" in params || "path" in params)) {
      const sketch = String(merged["path_sketch"]);
      const unusable = this.sketchError(sketch, command);
      if (unusable) return unusable;
      const unknown = Array.isArray(merged["path"]) ? this.pathCurvesError("amend", sketch, merged["path"].map(String)) : null;
      if (unknown) return unknown;
    }
    if (command === "solid.coil" && typeof merged["sketch"] === "string" && ("sketch" in params || "profiles" in params)) {
      const unusable = this.sketchError(merged["sketch"], command) ?? this.profilePicksError("amend", merged["sketch"], merged["profiles"]);
      if (unusable) return unusable;
    }
    if (WALL_COMMANDS.has(command) && ("sketch" in params || "curves" in params)) {
      const unusable = this.sketchError(String(merged["sketch"]), command as WallCommand) ?? this.wallCurvesError("amend", String(merged["sketch"]), merged["curves"]);
      if (unusable) return unusable;
    }
    if (command === "solid.sweep") {
      for (const k of ["sketch", "path_sketch"]) {
        if (!(k in params)) continue;
        const unusable = this.sketchError(String(params[k]), command);
        if (unusable) return unusable;
      }
      if ("sketch" in params || "profiles" in params) {
        const picks = this.profilePicksError("amend", String(merged["sketch"]), merged["profiles"]);
        if (picks) return picks;
      }
      if ("path_sketch" in params || "path" in params) {
        const path = Array.isArray(merged["path"]) ? (merged["path"] as SweepPathEntry[]) : [];
        for (const e of path) {
          if (typeof e !== "string") {
            const unusable = this.sketchError(e.sketch, command);
            if (unusable) return unusable;
          }
        }
        const unknown = this.sweepPathError("amend", String(merged["path_sketch"]), path);
        if (unknown) return unknown;
      }
    }
    // A pipe's, a sweep's or a coil's Target Bodies and name are checked as an extrude's are: a target no body holds, or one made
    // after the step, and a name another body holds would land and then fail the step on replay, its body gone.
    if (command === "solid.pipe" || command === "solid.sweep" || command === "solid.coil" || WALL_COMMANDS.has(command) || PRIMITIVES.has(command)) {
      const step = this.folded.steps.find((s) => s.stepId === stepId)!;
      if (params["name"] === null && (merged["operation"] ?? "new") === "new") return badParams("amend", "/name", "a non-empty string (a body keeps a name)", null);
      const targets = this.amendTargetsError(stepId, params, merged);
      if (targets) return targets;
      if (typeof params["name"] === "string" && params["name"] !== current["name"] && this.namesHeld(stepId).has(params["name"])) {
        return badParams("amend", "/name", "a name no other body uses", params["name"]);
      }
    }
    if (SWEEPS.has(command) && ["path_sketch", "path"].some((k) => k in params)) {
      const unusable = this.sketchError(String(merged["path_sketch"]), command as "solid.sweep", stepComp) ?? this.pathError("amend", String(merged["path_sketch"]), merged["path"]);
      if (unusable) return unusable;
    }
    if (LOFTS.has(command) && "sections" in params) {
      const unusable = this.sectionsError("amend", merged["sections"], stepComp);
      if (unusable) return unusable;
    }
    if (command === "solid.extrude" || command === "surface.extrude" || command === "solid.revolve" || command === "surface.revolve" || SWEEPS.has(command) || LOFTS.has(command)) {
      if ("sketch" in params) {
        const unusable = this.sketchError(String(params["sketch"]), command as "solid.extrude", command === "solid.extrude" || command === "surface.extrude" ? undefined : stepComp);
        if (unusable) return unusable;
      }
      if ((command === "surface.extrude" || command === "surface.revolve" || command === "surface.sweep") && ("curves" in params || "sketch" in params)) {
        const unknown = this.curvesError("amend", String(merged["sketch"]), merged["curves"]) ?? this.sheetProfilesError("amend", String(merged["sketch"]), merged["curves"]);
        if (unknown) return unknown;
      }
      // Picks sent back as they are, or as the regions they recorded (Edit Extrude always sends those), were checked when
      // they landed and keep what they recorded, even after the sketch lost a profile; changed picks, or picks moved to
      // another sketch, are read against the sketch.
      const step = this.folded.steps.find((s) => s.stepId === stepId)!;
      const same = (v: unknown) => v !== undefined && canonical(params["profiles"] ?? null) === canonical(v);
      const kept = !("profiles" in params) || same(current["profiles"]) || same(recordedPicks(step));
      if (("sketch" in params && params["sketch"] !== current["sketch"]) || !kept) {
        const picks = this.profilePicksError("amend", String(merged["sketch"]), merged["profiles"]);
        if (picks) return picks;
      }
      if (params["name"] === null && (merged["operation"] ?? "new") === "new") return badParams("amend", "/name", "a non-empty string (a body keeps a name)", null);
      const targets = this.amendTargetsError(stepId, params, merged);
      if (targets) return targets;
      if (typeof params["name"] === "string" && params["name"] !== current["name"] && this.namesHeld(stepId).has(params["name"])) {
        return badParams("amend", "/name", "a name no other body uses", params["name"]);
      }
    }
    if (command === "solid.emboss" || command === "solid.engrave") {
      const step = this.folded.steps.find((s) => s.stepId === stepId)!;
      if ("sketch" in params && params["sketch"] !== current["sketch"]) {
        const unusable = this.sketchError(String(params["sketch"]), command);
        if (unusable) return unusable;
      }
      if (command === "solid.engrave" && ["sketch", "curves", "tool"].some((k) => k in params)) {
        const path = this.engravePathError("amend", String(merged["sketch"]), merged["curves"] as string[] | undefined, merged["tool"] as EngraveTool);
        if (path) return path;
      }
      const same = (v: unknown) => v !== undefined && canonical(params["profiles"] ?? null) === canonical(v);
      const kept = !("profiles" in params) || same(current["profiles"]) || same(recordedPicks(step));
      if (command === "solid.emboss" && (("sketch" in params && params["sketch"] !== current["sketch"]) || !kept)) {
        const picks = this.profilePicksError("amend", String(merged["sketch"]), merged["profiles"]);
        if (picks) return picks;
      }
      const targets = this.amendTargetsError(stepId, params, merged);
      if (targets) return targets;
      if (("face" in params && canonical(params["face"] ?? null) !== canonical(current["face"] ?? null)) || ("targets" in params && merged["face"] !== undefined)) {
        if (merged["face"] !== undefined) {
          const face = this.embossFace("amend", command, merged["face"], merged["targets"] as string[] | undefined, keptMakers(current["targets"], recordedTargets(step)));
          if (!face.ok) return face.error;
          const order = this.folded.steps.map((s) => s.stepId);
          if (order.indexOf(face.value.step) > order.indexOf(stepId)) return badParams("amend", "/face", `a face of a body built before step ${stepId}: the ${command === "solid.engrave" ? "engrave" : "emboss"} reads the body as it stands at its place`, params["face"]);
        }
      }
    }
    if (command === "solid.hole") {
      const step = this.folded.steps.find((s) => s.stepId === stepId)!;
      if (typeof merged["sketch"] === "string") {
        const sketch = this.sketchByKey(merged["sketch"], stepComp) ?? merged["sketch"];
        const sketchChanged = "sketch" in params && sketch !== current["sketch"];
        if (sketchChanged) {
          const unusable = this.sketchError(sketch, "solid.hole");
          if (unusable) return unusable;
        }
        const pointsChanged = "points" in params && canonical(params["points"] ?? null) !== canonical(current["points"] ?? null);
        const singleChanged = "single" in params && Boolean(params["single"]) !== Boolean(current["single"]);
        if (sketchChanged || pointsChanged || singleChanged) {
          const ptErr = this.holePointsError("amend", sketch, merged["points"] as string[] | undefined, merged["single"] === true);
          if (ptErr) return ptErr;
        }
      }
      const targets = this.amendTargetsError(stepId, params, merged);
      if (targets) return targets;
    }
    const sel = FEATURE_SELECTIONS[command];
    if (sel && sel.features in params) {
      const listed = this.featuresError(command, merged, this.folded.steps.find((s) => s.stepId === stepId));
      if (listed) return listed;
    }
    if (command === "solid.combine" && (("target" in params && params["target"] !== current["target"]) || ("tools" in params && canonical(params["tools"]) !== canonical(current["tools"])))) {
      const step = this.folded.steps.find((s) => s.stepId === stepId)!;
      const refused = this.combineBodiesError("amend", merged, step, params)
        ?? ("target" in params && params["target"] !== current["target"] ? this.madeAfterError(stepId, "/target", merged["target"]) : null)
        ?? ("tools" in params ? this.madeAfterError(stepId, "/tools", merged["tools"] ?? [], keptMakers(current["tools"], step.decided?.["tools"])) : null);
      if (refused) return refused;
    }
    if (command === "solid.remove" && "bodies" in params && canonical(params["bodies"]) !== canonical(current["bodies"])) {
      const refused = this.removeBodiesError("amend", (merged["bodies"] ?? []) as unknown[], this.folded.steps.find((s) => s.stepId === stepId)!);
      if (refused) return refused;
    }
    if (MOTION_COMMANDS.has(command)) {
      const step = this.folded.steps.find((s) => s.stepId === stepId)!;
      // Whether a step copies or changes its bodies in place is what its bodies are to every later step.
      for (const k of ["copy", "combine"]) {
        if (k in params && (params[k] ?? false) !== (current[k] ?? false)) return badParams("amend", `/${k}`, `unchanged (${String(current[k] ?? false)}): a step that copies makes bodies of its own, one that does not changes the bodies it names; run ${command} again and retract this one`, params[k]);
      }
      if ("bodies" in params && canonical(params["bodies"]) !== canonical(current["bodies"])) {
        if (copiesBody(command, merged) && (merged["bodies"] as unknown[]).length !== 1) return badParams("amend", "/bodies", `one body: each copy is a step of its own; copy another with ${command}`, params["bodies"]);
        const refused = this.removeBodiesError("amend", (merged["bodies"] ?? []) as unknown[], step);
        if (refused) return refused;
      }
      if ("name" in params && params["name"] !== current["name"]) {
        if (params["name"] === null) return badParams("amend", "/name", "a non-empty string (a body keeps a name)", null);
        if (this.namesHeld(stepId).has(String(params["name"]))) return badParams("amend", "/name", "a name no other body uses", params["name"]);
      }
    }
    if (isSolidPattern(command)) {
      const step = this.folded.steps.find((s) => s.stepId === stepId)!;
      // What it copies is what the step makes to every later one: bodies of its own, or a change of the faces' body.
      for (const k of ["features", "faces", "bodies"]) if ((merged[k] === undefined) !== (current[k] === undefined)) return badParams("amend", `/${k}`, `${current[k] === undefined ? "absent" : "a list"}: a pattern of faces changes their body, one of bodies makes bodies of its own, one of features does what they do; run ${command} again and retract this one`, params[k]);
      const refused = (Array.isArray(merged["bodies"]) && "bodies" in params && canonical(params["bodies"]) !== canonical(current["bodies"]) ? this.removeBodiesError("amend", merged["bodies"] as unknown[], step) : null)
        ?? ("axis" in params || "body_names" in params ? this.patternError("amend", command, merged, stepId) : null);
      if (refused) return refused;
    }
    if (command === "surface.thicken") {
      if ("bodies" in params && canonical(params["bodies"] ?? null) !== canonical(current["bodies"] ?? null)) {
        const source = String((merged["bodies"] as unknown[])[0]);
        const surface = this.surfaceBodyError("amend", "/bodies/0", source);
        if (surface) return surface;
        // The thicken keeps its place in the log, so it can only read a body made before it.
        const order = this.folded.steps.map((s) => s.stepId);
        const maker = this.state.bodies.get(source)!.step;
        if (order.indexOf(maker) > order.indexOf(stepId)) return badParams("amend", "/bodies/0", `a surface body made before the thicken (${source} is made by step ${maker}, after it)`, source);
      }
      if (params["name"] === null && (merged["operation"] ?? "new") === "new") return badParams("amend", "/name", "a non-empty string (a body keeps a name)", null);
      const targets = this.amendTargetsError(stepId, params, merged);
      if (targets) return targets;
      if (typeof params["name"] === "string" && params["name"] !== current["name"] && this.namesHeld(stepId).has(params["name"])) {
        return badParams("amend", "/name", "a name no other body uses", params["name"]);
      }
    }
    // An import's body takes a name no other body holds, as every body maker's amend does: two bodies of one name would
    // leave one of them out of the design.
    if (IMPORT_COMMANDS.has(command) && typeof params["name"] === "string" && params["name"] !== current["name"] && this.importNamesHeld(stepId).has(params["name"])) {
      return badParams("amend", "/name", "a name no other body uses", params["name"]);
    }
    if (namesFaces(command, merged)) {
      const refused = this.surfaceAmendError(command, stepId, params, current, merged, stepComp);
      if (refused) return refused;
    }
    // A toggle records the value it took (frozenToggle): removing it would make the step toggle again on every replay.
    if (command === "sketch.constraint.fix" && params["fixed"] === null) return badParams("amend", "/fixed", "true or false: a fix records whether it fixed or unfixed", null);
    if (command === "sketch.construction" && params["value"] === null) return badParams("amend", "/value", "true or false: a construction switch records the value it set", null);
    if (command === "sketch.toggle_driven" && params["driven"] === null) return badParams("amend", "/driven", "true or false: a driven switch records the value it set", null);
    // Edges sent back as they are (Edit Fillet always sends them) were checked when they landed; a rebind may answer them.
    // Changed edges are checked by what they mean: a pick the step already had by its rebind or its recorded edge.
    if (EDGE_BLENDS.has(command) && !isFullRound(command, merged) && "edges" in params && canonical(params["edges"] ?? null) !== canonical(current["edges"] ?? null)) {
      const parsed = parseFilletEdges(params["edges"]);
      // The cap first: the meaning of each pick is looked up for every pick sent.
      if (parsed && parsed.refs.length > MAX_FILLET_REFS) return badParams("amend", "/edges", `at most ${MAX_FILLET_REFS} references`, `${parsed.refs.length} references`);
      const step = this.folded.steps.find((s) => s.stepId === stepId)!;
      const meant = parsed && !parsed.all ? this.meantFilletRefs(step, parsed.refs) : params["edges"];
      const refused = this.filletRefsError("amend", meant);
      if (refused) return refused;
      // A fillet may not build on itself, or on a step that builds on it.
      const loop = parseFilletEdges(meant)!.refs.find((r) => r.step === stepId || this.dependsOn(r.step, stepId));
      if (loop) return badParams("amend", "/edges", `a step that does not depend on ${stepId} (the ${command === "solid.fillet" ? "fillet" : "chamfer"} would build on itself)`, loop);
    }
    return null;
  }

  /** Why the targets an amend sends are refused: a body the design has not, or one made after the step. Targets sent back
   *  as they are were checked when they landed. */
  private amendTargetsError(stepId: string, params: Record<string, unknown>, merged: Record<string, unknown>): ErrorBase | null {
    const step = this.folded.steps.find((s) => s.stepId === stepId)!, held = step.params["targets"];
    if (!("targets" in params) || canonical(params["targets"] ?? null) === canonical(held ?? null)) return null;
    const kept = keptMakers(held, recordedTargets(step));
    return this.targetsError("amend", "/targets", merged["targets"], kept) ?? this.madeAfterError(stepId, "/targets", merged["targets"] ?? [], kept);
  }

  /** Whether `step` consumes `target`, directly or through its producers (after resolutions). */
  private dependsOn(step: string, target: string): boolean {
    const byId = new Map(this.folded.steps.map((s) => [s.stepId, s]));
    const seen = new Set<string>();
    for (const todo = [step]; todo.length; ) {
      const id = todo.pop()!;
      if (id === target) return true;
      if (seen.has(id)) continue;
      seen.add(id);
      const s = byId.get(id);
      if (!s) continue;
      if (typeof s.params["sketch"] === "string") todo.push(s.params["sketch"]);
      for (const ref of [...(parseFilletEdges(s.params["edges"])?.refs ?? []), ...(isFullRound(s.command, s.params) ? surfaceRefList(s).map((x) => x.ref) : [])]) {
        const res = this.folded.resolutions.get(conflictKey(id, ref));
        todo.push(res && "rebind" in res ? res.rebind.step : ref.step);
      }
    }
    return false;
  }

  /** The references of a fillet: one body (in any component), each ref resolvable now (role or index on an extrude; {all} on any body). */
  private filletRefsError(id: string, edges: unknown): ErrorBase | null {
    const parsed = parseFilletEdges(edges);
    if (!parsed) return badParams(id, "/edges", "a non-empty list of {step, role} or {step, index}, or {all: <step>}", edges);
    if (parsed.refs.length > MAX_FILLET_REFS) return badParams(id, "/edges", `at most ${MAX_FILLET_REFS} references`, `${parsed.refs.length} references`);
    for (const ref of parsed.refs) {
      const refused = this.edgeRefError(id, "/edges", ref, parsed.all);
      if (refused) return refused;
    }
    // Several steps may name edges of one body (an extrude its own, a chamfer on it the ones it made).
    const first = parsed.refs[0]!;
    const away = parsed.refs.find((r) => r.step !== first.step && !this.sameBodySteps(first.step, r.step));
    if (away) return badParams(id, "/edges", "edges of one body", edges);
    // A surface body's faces need not face one way, and a filleted one thickens into a broken solid: rounding a surface
    // is upstream's surface.fillet (S5 of docs/plans/2026-12-07-surfaces.md), not solid.fillet.
    const target = this.state.steps.find((s) => s.stepId === parsed.refs[0]!.step)?.bodyName;
    const body = target === undefined ? undefined : this.state.bodies.get(target);
    if (body && isMeshBody(body.body)) {
      return badParams(id, "/edges", `edges of a solid body: ${target} is a mesh body (mesh bodies have no edges); mesh.convert makes a solid of a closed one`, edges);
    }
    if (body && !this.replayer.measure(body.body).closed) {
      return badParams(id, "/edges", `edges of a closed body: ${target} is a surface body (open edges); thicken it first (surface.fillet and surface.chamfer work where two surfaces meet)`, edges);
    }
    const producer = this.state.steps.find((s) => s.stepId === parsed.refs[0]!.step);
    if (id === "solid.chamfer" && parsed.all && producer?.bodies) {
      return badParams(id, "/edges", `the edges to chamfer: step ${producer.stepId} changed ${producer.bodies.length} bodies (${producer.bodies.map((b) => b.name).join(", ")}), and {all: <step>} names one`, edges);
    }
    // Each edge once: a role and an index may name the same edge, so compare the edges they resolve to.
    if (!parsed.all) {
      const seen = new Set<string>();
      for (const ref of parsed.refs) {
        const edge = this.edgesOf(ref.step)!.find((e) => (ref.role !== undefined ? e.role === ref.role : e.index === ref.index))!;
        const key = `${ref.step} ${edge.index}`;
        if (seen.has(key)) return badParams(id, "/edges", "each edge once", ref);
        seen.add(key);
      }
    }
    return null;
  }

  /** Whether two steps built or changed the same body (one of the bodies, for a step that changed several). */
  private sameBodySteps(a: string, b: string): boolean {
    const bodiesOf = (id: string) => {
      const s = this.state.steps.find((x) => x.stepId === id);
      return s?.bodies?.map((x) => x.name) ?? (s?.bodyName !== undefined ? [s.bodyName] : []);
    };
    const names = bodiesOf(a);
    return bodiesOf(b).some((n) => names.includes(n));
  }

  /** A reference a fillet or a rebind may use: an extrude's role or index, or (for {all}) any step that built a body. */
  private edgeRefError(id: string, pointer: string, ref: EntityRef, wholeBody: boolean): ErrorBase | null {
    const producer = this.state.steps.find((s) => s.stepId === ref.step);
    if (!producer || !producer.topology) return this.unknownProducer(ref);
    if (wholeBody) return null;
    if (!NAMED_STEPS.has(producer.command)) {
      return badParams(id, pointer, `edges of a ${[...NAMED_STEPS].join(", ")} step: the edges of a ${producer.command} result have no stable roles yet; use {all: <step>} or the extrude's edge roles`, ref);
    }
    const hit = producer.topology.edges.find((e) => (ref.role !== undefined ? e.role === ref.role : e.index === ref.index));
    return hit ? numberedRole(id, pointer, hit.role, "edge", ref.step) : unresolvedReference(ref, ref.step, producer.topology.edges.map((e) => e.role));
  }

  /** What a rebind of a projection's reference, or of a sketch's face, must name (`kind`, referenceKind): a body built
   *  before the sketch (`sketch`, its sketch.create) with such an edge, face or corner; or another sketch made before it,
   *  with such a curve or point. */
  private rebindError(kind: ReferenceKind, to: EntityRef, sketch: string): ErrorBase | null {
    const order = this.folded.steps.map((s) => s.stepId);
    // As readLink and the sketch's plane read it: geometry made before the sketch's sketch.create, never the sketch itself.
    const datum = datumKind(this.folded.steps.find((s) => s.stepId === sketch)?.command ?? "");
    if (datum && order.indexOf(to.step) >= order.indexOf(sketch)) return badParams("resolve", "/choice/rebind/step", `a step before construction ${datum} ${sketch}: ${datum === "plane" ? "a plane may only be measured" : `${datum === "axis" ? "an axis" : "a point"} may only be made`} from what comes before it`, to.step);
    if (to.step === sketch) return badParams("resolve", "/choice/rebind/step", "another sketch or body: a sketch cannot project its own geometry", to.step);
    if (order.indexOf(to.step) < 0 || order.indexOf(to.step) > order.indexOf(sketch)) return badParams("resolve", "/choice/rebind/step", `a step before sketch ${sketch}: a reference may only name geometry made before its sketch`, to.step);
    if (kind === "curve" || kind === "point") {
      const sk = this.state.sketches.get(to.step);
      if (!sk) return unresolvedReference(to, to.step, [...this.state.sketches.keys()], "sketches");
      const ids = kind === "curve" ? sk.model.curves.map((c) => c.id) : sk.model.points.map((p) => p.id);
      return to.role !== undefined && ids.includes(to.role) ? null : unresolvedReference(to, to.step, ids);
    }
    const names = kind === "construct_point" ? "point" : kind === "plane" || kind === "axis" ? kind : null;
    if (names) {
      const all = this.datumStates(names);
      return to.role === DATUM_ROLE[names] && all.has(to.step) ? null : unresolvedReference(to, to.step, [...all.keys()], "steps");
    }
    const producer = this.state.steps.find((s) => s.stepId === to.step);
    if (!producer?.topology) return unresolvedReference(to, to.step, this.state.steps.filter((s) => s.topology).map((s) => s.stepId), "steps");
    if (kind === "body") {
      return null;
    }
    const unstable = positionalRoles("resolve", "/choice/rebind/step", producer, kind, to.step);
    if (unstable) return unstable;
    const items: readonly { index: number; role: string }[] = kind === "edge" ? producer.topology.edges : kind === "face" ? producer.topology.faces : (producer.topology.vertices ?? []);
    const hit = items.find((x) => (to.role !== undefined ? x.role === to.role : x.index === to.index));
    if (!hit) return unresolvedReference(to, to.step, items.map((x) => x.role));
    const numbered = numberedRole("resolve", "/choice/rebind", hit.role, kind, to.step);
    if (numbered) return numbered;
    return null;
  }

  /** A rebind to a curve or point of a sketch named as a projection may name it (its sketch.create `name`), under that
   *  sketch's step id; any other rebind as given. */
  private sketchNamed(kind: ReferenceKind, to: EntityRef, comp: string = this._activeComponent): EntityRef {
    const datum = kind === "plane" || kind === "axis" || kind === "construct_point" ? datumOfRole(to.role) : null;
    if (datum) return { step: this.datumByKey(datum, to.step, comp)?.stepId ?? to.step, role: DATUM_ROLE[datum] };
    if ((kind !== "curve" && kind !== "point") || this.folded.steps.some((s) => s.stepId === to.step)) return to;
    const id = this.sketchByKey(to.step, comp);
    return id ? { ...to, step: id } : to;
  }

  /** An edge, face or corner rebound by index, recorded as the role it means now (as a fillet's index rebind is). */
  private namedRebind(kind: ReferenceKind, to: EntityRef): EntityRef | undefined {
    if (to.index === undefined || (kind !== "face" && kind !== "vertex" && kind !== "edge")) return undefined;
    const topo = this.state.steps.find((s) => s.stepId === to.step)?.topology;
    const items: readonly { index: number; role: string }[] = kind === "edge" ? (topo?.edges ?? []) : kind === "face" ? (topo?.faces ?? []) : (topo?.vertices ?? []);
    const role = items.find((x) => x.index === to.index)?.role;
    return role === undefined ? undefined : { step: to.step, role };
  }

  /** A reference whose step built no body: a body's name where its step was meant names that step; anything else lists
   *  the steps that built one. */
  private unknownProducer(ref: EntityRef): ErrorBase {
    const body = this.state.bodies.get(ref.step);
    if (body) {
      const e = unresolvedReference(ref, ref.step, [body.step], "steps");
      return { ...e, fix: `${brief(ref.step)} is a body, last built by step ${body.step}: name that step` };
    }
    const built = this.state.steps.filter((s) => s.topology && s.status !== "retracted").map((s) => s.stepId);
    const onPath = this.state.steps.some((s) => s.stepId === ref.step && s.status !== "retracted");
    const e = unresolvedReference(ref, ref.step, built, "steps");
    if (!built.length) return e;
    return { ...e, fix: onPath ? `step ${brief(ref.step)} built no body: use one of the steps in context.candidates` : `no step ${brief(ref.step)} on the path: use one of the steps in context.candidates` };
  }

  /** A rebind must keep the fillet on one body: the steps its other references resolve to, when on the path. */
  private otherBodyError(c: Conflict, target: string): ErrorBase | null {
    const owner = this.folded.steps.find((s) => s.stepId === c.ownerStep);
    const parsed = parseFilletEdges(owner?.params["edges"]);
    if (!parsed || parsed.all) return null;
    const onPath = onPathOf(this.folded);
    for (const ref of parsed.refs) {
      const key = conflictKey(c.ownerStep, ref);
      if (key === c.conflictKey) continue;
      const res = this.folded.resolutions.get(key);
      const step = res && "rebind" in res ? res.rebind.step : ref.step;
      if (onPath.has(step) && step !== target && !this.sameBodySteps(step, target)) {
        return badParams("resolve", "/choice/rebind/step", `the body the ${owner?.command === "solid.chamfer" ? "chamfer" : "fillet"}'s other edges are on (step ${step})`, target);
      }
    }
    return null;
  }

  /** The step that made body `name` (its identity): the body as it stands, else the extrude that named it (a body a
   *  boolean on the path consumed is still that step's). */
  private bodyMaker(name: string): string | undefined {
    const made = this.state.bodies.get(name)?.maker;
    if (made) return made;
    return this.folded.steps.find((s) => namesBody(s.command) && s.params["name"] === name && extrudeMayName(s.params) && !this.folded.retracted.has(s.stepId) && !this.state.deletedSteps.has(s.stepId) && !(s.command === "solid.split_piece" && this.state.steps.some((r) => r.stepId === s.stepId && r.status === "retracted")))?.stepId
      ?? [...this.usedUpNames()].find(([, n]) => n === name)?.[0];
  }

  /** A body a new step may name: one of the design. An amend may also name one a step on the path consumed (the amended
   *  step itself, a combine's tool), which replay reads as it stood before. */
  private knownBody(id: string, name: string): boolean {
    return this.state.bodies.has(name) || (id === "amend" && this.bodyMaker(name) !== undefined);
  }

  /** A body an amend names for step `stepId` that a later step makes, or that a step before it removed: the step cannot
   *  use it (replay reads each body as it stands at the step's place in the log). `names`: one name or a list; a name the
   *  step already held (`kept`) passes. */
  private madeAfterError(stepId: string, pointer: string, names: unknown, kept?: ReadonlyMap<string, string>): ErrorBase | null {
    const at = this.folded.steps.findIndex((s) => s.stepId === stepId);
    const list = Array.isArray(names) ? names : [names];
    for (const [i, n] of list.entries()) {
      if (kept?.has(String(n))) continue;
      const maker = this.bodyMaker(String(n));
      const made = maker === undefined ? -1 : this.folded.steps.findIndex((s) => s.stepId === makerStep(maker));
      if (made > at) return badParams("amend", Array.isArray(names) ? `${pointer}/${i}` : pointer, `a body made before step ${stepId} (step ${makerStep(maker!)} makes ${String(n)} after it)`, n);
      // A body a step before this one removed is not there for it to use (it would only fail on replay).
      const by = maker === undefined ? undefined : this.state.consumedBy.get(maker);
      const removed = by === undefined ? -1 : this.folded.steps.findIndex((s) => s.stepId === by);
      if (removed >= 0 && removed < at) return badParams("amend", Array.isArray(names) ? `${pointer}/${i}` : pointer, `a body that stands at step ${stepId} (step ${by} removed ${String(n)} before it)`, n);
    }
    return null;
  }

  /** An extrude's targets: bodies of the design in any component, each by its name (an amend may keep a body the step already held by its
   *  pre-rename name). */
  /** A step's named target bodies: each a body of the design, in any component (step A2). The surface tools main added
   *  (#86) pass `comp` and keep to it until A2 reaches them. */
  private targetsError(id: string, pointer: string, targets: unknown, kept?: ReadonlyMap<string, string>, comp?: string): ErrorBase | null {
    if (!Array.isArray(targets)) return null;
    for (const [i, t] of targets.entries()) {
      const name = String(t);
      if (!kept?.has(name) && !this.knownBody(id, name)) return badParams(id, `${pointer}/${i}`, `a body of the design (${[...this.state.bodies.keys()].join(", ") || "none"})`, t);
      if (comp === undefined) continue;
      const cur = this.state.bodies.get(name);
      const maker = cur ? cur.maker : (kept?.get(name) ?? this.bodyMaker(name));
      const bodyComp = cur ? cur.component : (maker ? this.stepComponentOf(maker) : undefined);
      if (bodyComp !== undefined && bodyComp !== comp) return badParams(id, `${pointer}/${i}`, "a body in the active component: cross-component references wait for step A2", t);
    }
    return null;
  }

  /** An engrave's curves the sketch does not have or cannot cut along: an id it lacks, a construction curve, a point
   *  (no curve at all), and a curve bending tighter than the tool's groove is half wide (the swept groove would fold over
   *  itself), refused with where and the least radius the tool needs. */
  private engravePathError(id: string, sketch: string, curves: readonly string[] | undefined, tool: EngraveTool): ErrorBase | null {
    const sk = this.state.sketches.get(sketch);
    if (!sk) return null;
    const m = sk.model;
    const picked: SketchCurve[] = [];
    if (curves) {
      for (const [i, cid] of curves.entries()) {
        const c = m.curves.find((x) => x.id === cid);
        if (!c) return badParams(id, `/curves/${i}`, `a curve of sketch ${sketch} (${m.curves.filter((x) => !x.construction).map((x) => x.id).slice(0, 20).join(", ") || "it has none"})`, cid);
        if (c.construction) return badParams(id, `/curves/${i}`, "a drawn curve: a construction curve guides the sketch and cuts nothing", cid);
        picked.push(c);
      }
    } else picked.push(...featureCurves(m));
    if (!picked.length) return disabled(id, `sketch ${sketch} has no drawn curves to engrave`, "sketch.line, sketch.arc, sketch.spline");
    const pieces: PathPiece[] = picked.flatMap((c) => curvePieces(m, c).map((segment) => ({ curveId: c.id, segment })));
    const w = grooveWidth(tool) / 2;
    const tight = tightBend(pieces, w * (1 + 1e-9));
    if (!tight) return null;
    const e = badParams(id, "/tool", `a tool whose groove is narrower than twice the tightest bend's radius: curve ${tight.curveId} bends with a radius of ${mm(tight.radius)} mm at (${mm(tight.at[0])}, ${mm(tight.at[1])}), so the groove's half width must be less than ${mm(tight.radius)} mm (it is ${mm(w)} mm)`, tool);
    return { ...e, context: { ...e.context, curve: tight.curveId, at: tight.at, radius: tight.radius, min_radius: w } };
  }

  /**
   * An emboss's face as its step records it: a face picked by index named by its role, refused when its step built no
   * body or has no such face, when its role holds a position number (POSITIONAL_ROLE), or when `targets` names any body but the
   * face's own (upstream: an emboss on a picked face has that one target). `kept`: names the step already held, by maker.
   */
  private embossFace(id: string, command: "solid.emboss" | "solid.engrave", face: unknown, targets: readonly string[] | undefined, kept?: ReadonlyMap<string, string>): Result<{ step: string; role: string }> {
    const ref = parseFaceRef(face);
    if (!ref) return fail(badParams(id, "/face", "{step, role} or {step, index}: a face of a step that built a body", brief(face)));
    const producer = this.state.steps.find((s) => s.stepId === ref.step);
    if (!producer?.topology) return fail(unresolvedReference(ref, ref.step, this.state.steps.filter((s) => s.topology).map((s) => s.stepId), "steps"));
    const unstable = positionalRoles(id, "/face/step", producer, "face", ref.step);
    if (unstable) return fail(unstable);
    const hit = producer.topology.faces.find((f) => (ref.role !== undefined ? f.role === ref.role : f.index === ref.index));
    if (!hit) return fail(unresolvedReference(ref, ref.step, producer.topology.faces.map((f) => f.role)));
    const numbered = numberedRole(id, "/face", hit.role, "face", ref.step);
    if (numbered) return fail(numbered);
    if (targets !== undefined) {
      const part = producer.bodies?.find((b) => b.topology.faces.some((f) => f.role === hit.role));
      const maker = part?.maker ?? this.state.makerOf.get(ref.step);
      const name = part?.name ?? producer.bodyName;
      const named = targets.length === 1 ? (kept?.get(targets[0]!) ?? this.bodyMaker(targets[0]!)) : undefined;
      if (targets.length !== 1 || named !== maker) return fail(badParams(id, "/targets", `absent, or [${name}]: ${command === "solid.engrave" ? "an engrave" : "an emboss"} on a face changes the face's body only`, targets));
    }
    return ok({ step: ref.step, role: hit.role });
  }

  /** What an emboss's, engrave's or hole's targets mean, recorded when it lands: the maker of each body it names;
   *  undefined when it names none. */
  private targetsMakersDecision(params: Record<string, unknown>, kept?: ReadonlyMap<string, string>): string[] | undefined {
    const targets = params["targets"];
    if (!Array.isArray(targets) || !targets.length) return undefined;
    const makers = targets.map((t) => kept?.get(String(t)) ?? this.bodyMaker(String(t)));
    return makers.every((m) => m !== undefined) ? (makers as string[]) : undefined;
  }

  /** What an extrude's targets mean, recorded when it lands: the maker of each body it names, or for a join from a sketch on
   *  a body's face that names none, that body's (upstream stores the face's body as the join's targets). Undefined for a
   *  new body, and for a join, cut or intersect whose scope is every body before it. */
  private targetsDecision(params: Record<string, unknown>, kept?: ReadonlyMap<string, string>): string[] | undefined {
    const operation = params["operation"] ?? "new";
    if (operation === "new") return undefined;
    const targets = params["targets"];
    if (Array.isArray(targets) && targets.length) {
      const makers = targets.map((t) => kept?.get(String(t)) ?? this.bodyMaker(String(t)));
      return makers.every((m) => m !== undefined) ? (makers as string[]) : undefined;
    }
    // Steps whose bodies it takes say its targets, so the face's body is none by default (upstream).
    if (namesTargets(params)) return undefined;
    // Upstream all_bodies_touched (31ad5114b8): no default of its own, every body the tool touches at each rebuild.
    if (operation !== "join" || params["all_bodies_touched"] === true) return undefined;
    const create = this.folded.steps.find((s) => s.stepId === params["sketch"] && s.command === "sketch.create");
    const face = create ? parseFacePlane(create.params["plane"]) : null;
    if (!create || !face) return undefined;
    const res = this.folded.resolutions.get(conflictKey(create.stepId, face));
    // The face's own body: a step that changed several (a cut across two) holds each one's faces apart.
    const on = res && "rebind" in res ? res.rebind : face;
    const part = this.state.steps.find((s) => s.stepId === on.step)?.bodies?.find((b) => b.topology.faces.some((f) => (on.role !== undefined ? f.role === on.role : f.index === on.index)));
    const maker = part?.maker ?? this.state.makerOf.get(on.step);
    if (!maker) return undefined;
    // Upstream: a join To Object from a face joins the body its To face or corner is on as well.
    const to = this.toMaker(params["to"]);
    return to && to !== maker ? [maker, to] : [maker];
  }

  /** The maker of the body an extrude's `to` face or corner is on, as the design stands; undefined for a point. */
  private toMaker(value: unknown): string | undefined {
    const to = parseToObject(value);
    const ref = to && "face" in to ? to.face : to && "vertex" in to ? to.vertex : null;
    if (!ref) return undefined;
    const part = this.state.steps.find((s) => s.stepId === ref.step)?.bodies?.find((b) => (("face" in to! ? b.topology.faces : b.topology.vertices) ?? []).some((x) => x.role === ref.role));
    return part?.maker ?? this.state.makerOf.get(ref.step);
  }

  /** Shared To Object resolution for `solid.extrude` and `solid.hole`: `{face}` / `{vertex}` normalized to its role
   *  (refusing positional roles and geometry built at or after `before`), or a point resolved via `resolvePoint`. */
  private resolveToObject(
    id: string,
    value: unknown,
    resolvePointAt: (point: readonly [number, number, number]) => Result<Record<string, unknown>>,
    before: string | undefined,
    ownerLabel: string,
  ): Result<Record<string, unknown>> {
    const to = parseToObject(value);
    if (!to) return fail(badParams(id, "/to", "a point [x, y, z], {face: {step, role}} or {vertex: {step, role}}", brief(value)));
    let named: Record<string, unknown>;
    if ("point" in to) {
      if (!Array.isArray(value)) return ok({ point: [...to.point] });
      const resolved = resolvePointAt(to.point);
      if (!resolved.ok) return resolved;
      named = resolved.value;
    } else {
      const kind = "face" in to ? "face" : "vertex";
      const ref = "face" in to ? to.face : to.vertex;
      const producer = this.state.steps.find((s) => s.stepId === ref.step);
      if (!producer?.topology) return fail(unresolvedReference(ref, ref.step, this.state.steps.filter((s) => s.topology).map((s) => s.stepId), "steps"));
      const unstable = positionalRoles(id, `/to/${kind}/step`, producer, kind, ref.step);
      if (unstable) return fail(unstable);
      const all = kind === "face" ? producer.topology.faces : (producer.topology.vertices ?? []);
      const hit = all.find((x) => (ref.role !== undefined ? x.role === ref.role : x.index === ref.index));
      if (!hit) return fail(unresolvedReference(ref, ref.step, all.map((x) => x.role)));
      const numbered = numberedRole(id, `/to/${kind}`, hit.role, kind, ref.step);
      if (numbered) return fail(numbered);
      named = { [kind]: { step: ref.step, role: hit.role } };
    }
    const refKind = "face" in named ? "face" : "vertex" in named ? "vertex" : null;
    const ref = (named["face"] ?? named["vertex"]) as EntityRef | undefined;
    if (before !== undefined && ref) {
      const order = this.folded.steps.map((s) => s.stepId);
      if (order.indexOf(ref.step) >= order.indexOf(before)) return fail(badParams(id, "/to", `a face or corner of a body built before step ${before}: the ${ownerLabel} reads the model as it stands at its place`, brief(value)));
    }
    return ok(named);
  }

  /**
   * An extrude's `to` as the step records it: a point `[x, y, z]` becomes the corner there, else the face there parallel
   * to the sketch (Replayer toAtPoint), else `{point}`; `{face}` and `{vertex}` by their step and role (an index becomes
   * the role it names now). `before`: the To object must be built before that step (an amend or a rebind).
   */
  private extrudeTo(id: string, sketch: string, value: unknown, before?: string): Result<Record<string, unknown>> {
    return this.resolveToObject(
      id,
      value,
      (point) => {
        const sk = this.state.sketches.get(sketch);
        const frame = sk?.frame;
        if (!frame) return ok({ point: [...point] });
        // A corner or face of another component's body is picked where its placement puts it (A2).
        const found = this.replayer.toAtPoint(this.state, point, frame.normal, undefined, undefined, sk.component);
        if ("error" in found) return fail(sketchRefused(id, found.error));
        return ok(found.to as Record<string, unknown>);
      },
      before,
      "extrude",
    );
  }

  /** Points of a sketch-placed hole: every named point must exist in the sketch, or when omitted the sketch must hold at
   *  least one standalone point or circle centre (and exactly one when `single: true`). */
  private holePointsError(id: string, sketch: string, points: readonly string[] | undefined, single = false): ErrorBase | null {
    const sk = this.state.sketches.get(sketch);
    if (!sk) return null;
    if (points !== undefined) {
      if (single && points.length !== 1) return badParams(id, "/points", "a single sketch point [id] when single is true", points);
      for (const [i, pid] of points.entries()) {
        if (!resolvePoint(sk.model, pid)) {
          const have = sk.model.points.map((pt) => pt.id);
          return badParams(id, `/points/${i}`, `a point of sketch ${sketch} (${have.slice(0, 20).join(", ") || "it has none"})`, pid);
        }
      }
      return null;
    }
    const found = sketchHolePoints(sk.model);
    if (!found.length) {
      return badParams(id, "/sketch", "a sketch with at least one standalone point or circle centre to drill at (line and arc ends are not hole sites)", sketch);
    }
    if (single && found.length !== 1) {
      return badParams(id, "/single", `a single sketch point when single is true (sketch ${sketch} has ${found.length} hole points; name one in points)`, true);
    }
    return null;
  }

  /** A hole's `to` target as the step records it: `{face}` or `{vertex}` normalized to its role (refusing positional roles
   *  and geometry built at or after `before`), or a point `[x, y, z]` resolved via `toAtPoint` along the hole axis when known. */
  private holeTo(id: string, p: Record<string, unknown>, value: unknown, before?: string, comp: string = before ? this.stepComponentOf(before) : this._activeComponent): Result<Record<string, unknown>> {
    return this.resolveToObject(
      id,
      value,
      (point) => {
        // On amend, evaluate against the model state prior to `before` so the hole's own cut (or later steps/renames)
        // does not erase the entry face or return stepIds >= before.
        let evalState = this.state;
        let targets = Array.isArray(p["targets"]) ? p["targets"].filter((x): x is string => typeof x === "string") : undefined;
        if (before !== undefined) {
          const idx = this.folded.steps.findIndex((s) => s.stepId === before);
          if (idx >= 0) {
            evalState = this.replayer.replay({ ...this.folded, steps: this.folded.steps.slice(0, idx) }, []);
            const step = this.folded.steps[idx]!;
            const decidedTargets = step.decided?.["targets"];
            if (Array.isArray(decidedTargets)) {
              const nameByMaker = new Map<string, string>();
              for (const [name, b] of evalState.bodies) nameByMaker.set(b.maker, name);
              const resolved = decidedTargets.flatMap((m) => (typeof m === "string" && nameByMaker.has(m) ? [nameByMaker.get(m)!] : []));
              if (resolved.length) targets = resolved;
            }
          }
        }
        const useSketch = typeof p["sketch"] === "string";
        const single = p["single"] === true;
        const explicitDir = useSketch && !single ? undefined : parseVec3Param(p["direction"]);
        const sk = useSketch ? evalState.sketches.get(String(p["sketch"])) : undefined;
        let singlePos: readonly [number, number, number] | undefined;
        if (useSketch && single && sk) {
          const listed = Array.isArray(p["points"]) ? (p["points"] as string[]) : null;
          const ptId = listed?.[0] ?? sketchHolePoints(sk.model)[0];
          const resolvedId = ptId ? resolvePoint(sk.model, ptId) : null;
          const pt = resolvedId ? sk.model.points.find((q) => q.id === resolvedId) : undefined;
          if (pt) singlePos = toWorld(sk.frame, pt.pos);
        }
        const pos = singlePos ?? parseVec3Param(p["position"], false);
        let axis: readonly [number, number, number] | undefined = explicitDir ?? undefined;
        if (!axis && useSketch && !single && sk) axis = sk.frame.normal;
        if (!axis && pos) axis = this.replayer.holeDirectionAt(evalState, pos, targets, comp) ?? undefined;
        if (!axis && useSketch && sk) axis = sk.frame.normal;
        if (!axis) return ok({ point: [...point] });
        const found = this.replayer.toAtPoint(evalState, point, axis, undefined, 1e-4, comp);
        if ("error" in found) return fail(sketchRefused(id, found.error));
        return ok(found.to as Record<string, unknown>);
      },
      before,
      "hole",
    );
  }

  /** A combine's bodies: its target and each tool a body of the design (in any component, decision 62 of the extensions plan). On amend, an unchanged target or kept tool may
   *  still carry its pre-rename name via the step's recorded maker, while checking that target and tools remain distinct
   *  bodies by maker. */
  private combineBodiesError(id: string, params: Record<string, unknown>, step?: FoldedStep, sent?: Record<string, unknown>): ErrorBase | null {
    const names = [...this.state.bodies.keys()].join(", ") || "none";
    const targetChanged = !step || (sent !== undefined && "target" in sent && sent["target"] !== step.params["target"]);
    const toolsChanged = !step || (sent !== undefined && "tools" in sent && canonical(sent["tools"]) !== canonical(step.params["tools"]));
    if (targetChanged && !this.knownBody(id, String(params["target"]))) return badParams(id, "/target", `a body of the design (${names})`, params["target"]);
    const keptTools = step ? keptMakers(step.params["tools"], step.decided?.["tools"]) : undefined;
    const tools = (params["tools"] ?? []) as unknown[];
    if (toolsChanged) {
      for (const [i, t] of tools.entries()) {
        const tName = String(t);
        if (!keptTools?.has(tName) && !this.knownBody(id, tName)) return badParams(id, `/tools/${i}`, `a body of the design (${names})`, t);
      }
    }
    if (step) {
      const targetMaker = targetChanged ? this.bodyMaker(String(params["target"])) : (typeof step.decided?.["target"] === "string" ? step.decided["target"] : this.bodyMaker(String(params["target"])));
      const toolMakers = toolsChanged
        ? tools.map((t) => keptTools?.get(String(t)) ?? this.bodyMaker(String(t)))
        : (Array.isArray(step.decided?.["tools"]) ? step.decided["tools"] : tools.map((t) => this.bodyMaker(String(t))));
      if (targetMaker !== undefined && toolMakers.includes(targetMaker)) return badParams(id, "/tools", "bodies other than the target: a body cannot be its own tool", tools);
      const known = toolMakers.filter((m): m is string => typeof m === "string");
      if (new Set(known).size !== known.length) return badParams(id, "/tools", "each body once", tools);
    }
    return null;
  }

  /** A remove's bodies: each a body of the design (any component, decision 62), refused as upstream's fn remove refuses
   *  it ("no body `<b>`"). On amend (`step`), a name the step already held passes through its recorded maker, even if
   *  that body has been renamed or a later step consumed it since; a new name must be a body made before the step. */
  private removeBodiesError(id: string, bodies: readonly unknown[], step?: FoldedStep): ErrorBase | null {
    const kept = step ? keptMakers(step.params["bodies"], step.decided?.["bodies"]) : undefined;
    const names = [...this.state.bodies.keys()].join(", ") || "none";
    for (const [i, b] of bodies.entries()) {
      const n = String(b);
      if (kept?.has(n)) continue;
      if (!this.knownBody(id, n)) return badParams(id, `/bodies/${i}`, `a body of the design (no body \`${clip(n)}\`; bodies: ${clip(names)})`, b);
    }
    if (step) {
      const makers = bodies.map((b) => kept?.get(String(b)) ?? this.bodyMaker(String(b))).filter((m): m is string => typeof m === "string");
      if (new Set(makers).size !== makers.length) return badParams(id, "/bodies", "each body once", bodies);
      return this.madeAfterError(step.stepId, "/bodies", bodies, kept);
    }
    return null;
  }

  /** The makers of the bodies the listed steps, the steps they generated or a split's further pieces made or changed. */
  private bodiesOfSteps(ids: readonly string[]): string[] {
    const own = new Set(ids);
    return [...new Set(this.folded.steps.filter((s) => own.has(s.stepId) || own.has(bodiesOwner(s) ?? "")).flatMap((s) => (this.state.parts.get(s.stepId) ?? []).map((p) => p.maker)))];
  }

  /** Why the steps a call lists for their bodies (featureBodies.ts) are refused: one that is not in the design or was
   *  deleted, one that can hold no body, and on an amend (`step`) one after the step amended. A step listed before
   *  stays: it is left out with a warning once it has nothing to give. */
  private featuresError(command: string, params: object, step?: FoldedStep): ErrorBase | null {
    const sel = FEATURE_SELECTIONS[command];
    const ids = featureIds(command, params as Record<string, unknown>);
    if (!sel || !ids) return null;
    const id = step ? "amend" : command;
    const held = new Set(step ? featureIds(command, step.params) : null);
    const steps = this.folded.steps;
    const at = step ? steps.findIndex((s) => s.stepId === step.stepId) : steps.length;
    for (const [i, x] of ids.entries()) {
      if (held.has(x)) continue;
      const pointer = `/${sel.features}/${i}`;
      const k = steps.findIndex((s) => s.stepId === x);
      const s = steps[k];
      if (!s || this.state.steps.find((r) => r.stepId === x)?.status === "retracted") return badParams(id, pointer, "the step id of a step of the design (its bodies are taken, whichever they are when the design is rebuilt)", x);
      if (!canHaveBodies(s.command)) return badParams(id, pointer, `a step that makes or changes bodies (step ${x} is a ${s.command})`, x);
      if (k >= at) return badParams(id, pointer, `a step before step ${step?.stepId ?? ""} (${s.command} ${x} comes after it)`, x);
    }
    return null;
  }

  /** What a remove's bodies mean, recorded when it lands: the step that made each (a rename does not move them). On
   *  amend, a name the step already held keeps its recorded maker. */
  private removeDecision(params: Record<string, unknown>, step?: FoldedStep): Decided | undefined {
    const kept = step ? keptMakers(step.params["bodies"], step.decided?.["bodies"]) : undefined;
    const bodies = (Array.isArray(params["bodies"]) ? params["bodies"] : []).map((b) => kept?.get(String(b)) ?? this.bodyMaker(String(b)));
    return bodies.length && bodies.every((b) => typeof b === "string") ? { bodies } : undefined;
  }

  /** solid.move and solid.mirror (bodyMotion.ts): checked, tried, and landed as one step for bodies changed in place, or
   *  as one step a copy, all in one unit: each copy's body is its own step's, so a reference to it binds by that step. */
  private motionOp(id: "solid.move" | "solid.mirror", params: Record<string, unknown>, meta: Meta): Result<OpResult> {
    const bad = paramsError(id, params);
    if (bad) return fail(bad);
    if (this.state.openSketch) return fail(disabled(id, "a sketch is being edited", "sketch.finish"));
    const names = (params["bodies"] ?? []) as string[];
    const refused = this.removeBodiesError(id, names) ?? this.featuresError(id, params);
    if (refused) return fail(refused);
    const refs = this.motionRefsNamed(id, id, params);
    if (!refs.ok) return refs;
    const p: Record<string, unknown> = {};
    for (const k of KEYS[id]) if (refs.value[k] !== undefined) p[k] = refs.value[k];
    const comp = this._activeComponent;
    if (changesInPlace(id, p)) return this.landTried(id, p, meta, this.motionDecision(id, p, comp));
    const taken = this.namesHeld();
    if (p["name"] !== undefined) {
      if (names.length > 1) return fail(badParams(id, "/name", "absent for several bodies: each copy is named after its body (Name (2)); copy one body at a time to name its copy", p["name"]));
      if (taken.has(String(p["name"]))) return fail(badParams(id, "/name", `a name no other body uses (taken: ${[...taken].join(", ")})`, p["name"]));
    }
    // Every copy is read off the design as it stands before the call, its name fixed as it lands.
    const copies = names.map((body) => {
      const name = p["name"] === undefined ? uniqueBodyName(body, (n) => taken.has(n)) : String(p["name"]);
      taken.add(name);
      const q = { ...p, bodies: [body], name };
      return { params: q, decided: this.motionDecision(id, q, comp) };
    });
    if (copies.length === 1) return this.landTried(id, copies[0]!.params, meta, copies[0]!.decided);
    return this.inUnit(meta, (next) => this.chained(() => {
      const before = this.state;
      const made: OpResult[] = [];
      for (const c of copies) {
        const r = this.landTried(id, c.params, next(), c.decided);
        if (!r.ok) return r;
        made.push(r.value);
      }
      // What the copies changed together, not the last one alone.
      const { changed: _changed, notices: _notices, ...last } = made.at(-1)!;
      void _changed, void _notices;
      return ok({ ...last, ...this.changeReport(before, this.state, this.log.all().at(-1)!.entry), operationId: meta.operationId, features: made.map((r) => r.feature), created_bodies: copies.map((c) => c.params.name), warnings: [...new Set(made.flatMap((r) => r.warnings))] });
    }));
  }

  /** solid.pattern.rectangular and solid.pattern.circular (bodyPattern.ts): checked, tried, and landed as one step that makes
   *  every copy. */
  private patternOp(id: SolidPatternCommand, params: Record<string, unknown>, meta: Meta): Result<OpResult> {
    if (params !== null && typeof params === "object") params = withNamedAxis(id, params);
    const bad = paramsError(id, params);
    if (bad) return fail(bad);
    if (this.state.openSketch) return fail(disabled(id, "a sketch is being edited", "sketch.finish"));
    const refused = this.removeBodiesError(id, (params["bodies"] as string[] | undefined) ?? []) ?? this.patternError(id, id, params);
    if (refused) return fail(refused);
    const refs = this.motionRefsNamed(id, id, params);
    if (!refs.ok) return refs;
    const faces = patternFaces(params);
    if (faces) {
      // Two picks of one face are one (upstream).
      const named = this.surfaceRefs(id, "/faces", "face", eachOnce(faces), this.refComponent(faces[0]!, "faces"));
      if (!named.ok) return named;
      const several = this.facesOnSeveral(id, faces, named.value.makers);
      if (several) return fail(several);
      refs.value["faces"] = named.value.refs;
    }
    const features = patternFeatures(params);
    if (features) {
      const named = this.patternFeaturesNamed(id, features);
      if (!named.ok) return named;
      refs.value["features"] = named.value;
    }
    const p: Record<string, unknown> = {};
    for (const k of KEYS[id]) if (refs.value[k] !== undefined) p[k] = refs.value[k];
    const skip = skipAsPlaces(id, p);
    if (skip) p["skip"] = skip;
    else delete p["skip"];
    return this.landTried(id, p, meta, this.patternDecision(id, p, this._activeComponent));
  }

  /** The component of the first of the faces a pattern copies: they may be of any, all of one body (facesOnSeveral). */
  private facesComponent(command: string, faces: readonly unknown[]): string | undefined {
    const first = isSolidPattern(command) ? parseFaceRef(faces[0]) : null;
    return first ? this.refComponent(first, "faces") : undefined;
  }

  /** Faces a pattern copies that lie on several bodies (`makers`, of each), refused in upstream's words. */
  private facesOnSeveral(id: string, faces: readonly unknown[], makers: readonly string[]): ErrorBase | null {
    const on = [...new Set(makers)].map((m) => nameOfMaker(this.state, m) ?? m);
    return on.length > 1 ? badParams(id, "/faces", `faces of one body: the picked faces are on ${on[0]!} and ${on[1]!}: pick faces of one body, or make one pattern per body`, faces) : null;
  }

  /** What is wrong with a pattern that only the design shows: the names of its copies, and the sketch line its axis names
   *  (built before step `stepId`, the one amended). */
  private patternError(id: string, command: SolidPatternCommand, params: Record<string, unknown>, stepId?: string): ErrorBase | null {
    const names = Array.isArray(params["body_names"]) ? (params["body_names"] as string[]) : [];
    const held = names.some((n) => n.trim()) ? this.namesHeld(stepId) : null;
    const taken = held ? names.findIndex((n) => n.trim() && held.has(n)) : -1;
    if (taken >= 0) return badParams(id, `/body_names/${taken}`, `a name no other body uses (taken: ${[...held!].join(", ")})`, names[taken]);
    const axis = patternSketch(command, params);
    if (!axis) return null;
    const order = this.folded.steps.map((s) => s.stepId);
    const sketch = this.state.sketches.get(axis.sketch);
    if (!sketch || (stepId !== undefined && order.indexOf(axis.sketch) > order.indexOf(stepId))) return badParams(id, "/axis/sketch", `the sketch.create step id of a sketch${stepId === undefined ? "" : ` before step ${stepId}`} (${[...this.state.sketches.keys()].join(", ") || "none"})`, axis.sketch);
    return sketch.model.curves.find((c) => c.id === axis.curve)?.type === "line" ? null : badParams(id, "/axis/curve", `a line of sketch ${axis.sketch}`, axis.curve);
  }

  /** An amend of a pattern as it is recorded: the copies it leaves out by their places, and the names its copies were given
   *  still theirs where another count puts them elsewhere in the list. */
  private patternAmended(command: SolidPatternCommand, step: FoldedStep, sent: Record<string, unknown>): Record<string, unknown> {
    const base = step.params, merged = { ...base, ...sent };
    for (const [k, v] of Object.entries(merged)) if (v === null) delete merged[k];
    const out = { ...sent };
    if (Array.isArray(sent["skip"])) out["skip"] = skipAsPlaces(command, merged) ?? null;
    if (!("body_names" in sent) && Array.isArray(base["body_names"]) && renamesCopies(command, step, merged)) {
      const names = namesByPlace(command, step, merged);
      if (canonical(names) !== canonical(base["body_names"])) out["body_names"] = names;
    }
    return out;
  }

  /** What a pattern's bodies mean, recorded when it lands (bodyPattern.ts PatternDecision). An amend that takes a body out,
   *  or adds one, leaves the others the numbers their copies are known by. */
  private patternDecision(command: SolidPatternCommand, params: Record<string, unknown>, comp: string, step?: FoldedStep): Decided | undefined {
    const world = worldOf(this.state.occurrences, comp);
    const frame = step ? step.decided?.["frame"] : isIdentityMat(world, 1e-12) ? undefined : tidyMat(world);
    if (params["faces"] !== undefined) return frame === undefined ? undefined : { frame };
    // The features are step ids in the params; bodies are named there, and recorded by their makers.
    const features = patternFeatures(params), makers = features ? undefined : this.removeDecision(params, step);
    const copied = features ?? (makers?.["bodies"] as string[] | undefined);
    if (!copied) return undefined;
    const before = features ? patternFeatures(step?.params ?? {}) : step?.decided?.["bodies"];
    const was = Array.isArray(before) ? (before as string[]) : [];
    const had = new Map(sourceNumbers(step?.decided, was.length).map((n, i) => [was[i]!, n]));
    // A number is used once: a later step may still name a copy of a body that has left the list.
    const given = step?.decided?.["last"];
    let last = Math.max(typeof given === "number" ? given : 0, ...had.values());
    const numbers = copied.map((m) => had.get(m) ?? ++last);
    const out = { ...(features ? {} : { bodies: copied }), ...(numbers.some((n, i) => n !== i + 1) ? { numbers } : {}), ...(last > Math.max(...numbers) ? { last } : {}), ...(frame !== undefined ? { frame } : {}) };
    return withNamedGrid(command, params, out);
  }

  /** Runs `run`, whose entries build on each other in a preview too: each lands on the draft's log the one before left. */
  private chained<T>(run: () => T): T {
    const draft = this.draft;
    if (!draft) return run();
    draft.log = this.log.clone();
    try {
      return run();
    } finally {
      delete draft.log;
    }
  }

  /** A revolve's or circular pattern's `axis` or a mirror's `plane` that names construction geometry of `comp`, recorded by
   *  the step that made it, so a rename leaves it alone. A bare text is a construction axis where the revolve's sketch has
   *  no curve of that id, as upstream reads it. `of`: the step amended, which may only name what was made before it. */
  private bodyDatumNamed(id: string, command: string, p: Record<string, unknown>, comp: string, of?: string): Result<Record<string, unknown>> {
    const held = of === undefined ? undefined : this.folded.steps.find((s) => s.stepId === of);
    const text = REVOLVES.has(command) ? p["axis"] : undefined;
    const sketch = this.state.sketches.get(String(p["sketch"] ?? held?.params["sketch"]));
    if (typeof text === "string" && !["X", "Y", "Z", "x", "y"].includes(text) && !sketch?.model.curves.some((c) => c.id === text) && this.datumByKey("axis", text, comp)) p = { ...p, axis: { axis: text } };
    const datum = bodyDatum(command, p);
    if (!datum || (held && canonical(held.params[datum.key] ?? null) === canonical(p[datum.key]))) return ok(p);
    const { key, ref } = datum;
    const found = this.datumByKey(key, ref.step, comp);
    const others = key === "axis" ? "X, Y, Z, {origin, dir}, {sketch, curve}, {edge}, {face}" : "XY, XZ, YZ, {origin, normal}, {face: {step, role}}";
    if (!found) return fail(badParams(id, `/${key}`, `${others} or a construction ${key} by its step id or name (${this.datumChoices(key, comp)})`, ref.step));
    if (found.component !== comp) return fail(badParams(id, `/${key}`, `a construction ${key} of the step's own component (make the ${key} in that component)`, ref.step));
    const order = this.folded.steps.map((s) => s.stepId);
    if (of !== undefined && (order.indexOf(found.stepId) >= order.indexOf(of) || this.dependsOn(found.stepId, of))) return fail(badParams(id, `/${key}`, `a construction ${key} made before step ${of}`, ref.step));
    return ok(withBodyDatum(p, key, found.stepId));
  }

  /** A move's `about` or a mirror's face plane with its reference checked and named by role (surfaceRefs), on a body of any
   *  component. `stepId`: the step amended, which may only name geometry made before it. */
  private motionRefsNamed(id: string, command: string, params: Record<string, unknown>, stepId?: string): Result<Record<string, unknown>> {
    const datum = this.bodyDatumNamed(id, command, params, stepId === undefined ? this._activeComponent : this.stepComponentOf(stepId), stepId);
    if (!datum.ok) return datum;
    let out = datum.value;
    for (const { key, path, kind, ref } of motionRefs(command, params)) {
      const held = stepId === undefined ? undefined : this.folded.steps.find((s) => s.stepId === stepId)?.params[key];
      if (canonical(held ?? null) === canonical(params[key])) continue;
      const named = this.surfaceRefs(id, path, kind, [ref], this.refComponent(ref, kind === "face" ? "faces" : "edges"), true);
      if (!named.ok) return named;
      if (stepId !== undefined) {
        const before = this.refBefore(named.value.refs[0]!, kind === "face" ? "faces" : "edges", stepId);
        if (!before) return fail(badParams(id, path, `a ${kind} of a body built before step ${stepId}`, ref));
        out = { ...out, [key]: { [kind]: before } };
        continue;
      }
      out = { ...out, [key]: { [kind]: named.value.refs[0] } };
    }
    return ok(out);
  }

  /** A face or edge named by role, as a step before `stepId` names it: itself when its step is before it, else the one of
   *  the same name on the body as the last step before it left it (picked in the view, the geometry of a body `stepId`
   *  changes is named by `stepId` itself). Null when the body had no such face or edge there. */
  private refBefore(ref: EntityRef, kind: "faces" | "edges", stepId: string): EntityRef | null {
    const order = this.folded.steps.map((s) => s.stepId);
    const at = order.indexOf(stepId);
    if (order.indexOf(ref.step) < at) return ref;
    const holds = (step: string) => this.state.parts.get(step) ?? [];
    const maker = holds(ref.step).find((p) => p.topology[kind].some((x) => x.role === ref.role))?.maker;
    if (maker === undefined || ref.role === undefined) return null;
    // A step that changed several bodies has the maker in front of each name.
    const plain = (role: string) => roleParts(role).map((r) => (r.startsWith(`${maker}:`) ? r.slice(maker.length + 1) : r)).join("|");
    for (const step of order.slice(0, at).reverse()) {
      const part = holds(step).find((p) => p.maker === maker);
      if (!part) continue;
      const same = part.topology[kind].filter((x) => plain(x.role) === plain(ref.role!));
      return same.length === 1 ? { step, role: same[0]!.role } : null;
    }
    return null;
  }

  /** The body, by its maker, that a copy of the first of a step's bodies is of. */
  private copiedMaker(makers: Decided | undefined): unknown {
    return Array.isArray(makers?.["bodies"]) ? makers["bodies"][0] : undefined;
  }

  /** What a mirrored copy of the body `maker` made records where that body is left out of the mass: the copy stays out too
   *  (upstream #39806). */
  private copyLeftOut(maker: unknown): Decided | undefined {
    return typeof maker === "string" && !addsMass(this.state.materials, maker) ? { left_out: true } : undefined;
  }

  /** What a move's or a mirror's bodies mean, recorded when it lands: the step that made each (as removeDecision), and for a
   *  move where the bodies' components stood (`frames`, by body; left out when all stand at the identity) and, for a
   *  copy of another component's body, where that body stood seen from the step's component (`copy_frame`). An amend keeps
   *  what the step recorded, or used, of the bodies it held, also where it now lists their steps instead, or the other way
   *  round; one it did not hold is taken as the bodies stand now.
   *  `grown`: the listed steps got bodies in components the move has no frame of (recordGrownFrames). */
  private motionDecision(command: string, params: Record<string, unknown>, comp: string, step?: FoldedStep, grown = false): Decided | undefined {
    const makers = this.removeDecision(params, step);
    const listed = featureIds(command, params);
    // A mirrored copy of a body left out of the mass stays out too; one saved before that counts, for as long as an edit
    // leaves it a copy of the same body.
    if (command === "solid.mirror" && !changesInPlace(command, params)) {
      const same = step && this.copiedMaker(makers) === this.copiedMaker(step.decided);
      const out = same ? step.decided?.["left_out"] === true : this.copyLeftOut(this.copiedMaker(makers)) !== undefined;
      if (out) return { ...makers, left_out: true };
    }
    if (command !== "solid.move" || (!makers && !listed)) return makers;
    const held = new Map<unknown, unknown>();
    const was = step?.decided;
    if (Array.isArray(was?.["bodies"])) was["bodies"].forEach((m: unknown, i: number) => held.set(m, Array.isArray(was["frames"]) ? was["frames"][i] : null));
    const componentOf = (maker: string) => [...this.state.bodies.values()].find((b) => b.maker === maker)?.component ?? this.stepComponentOf(maker);
    // The component the step finds the body in, which a later step may have moved to another.
    const place = step ? this.folded.steps.findIndex((s) => s.stepId === step.stepId) : Infinity;
    const foundIn = (maker: string) => this.state.history.get(maker)?.filter((e) => e.order < place).at(-1)?.component ?? componentOf(maker);
    const list = (makers?.["bodies"] ?? []) as string[];
    const standing = (component: string) => {
      const w = worldOf(this.state.occurrences, component);
      return isIdentityMat(w, 1e-12) ? null : tidyMat(w);
    };
    // Where the components of the listed steps' bodies stood, and the components above them (which bodies those are is
    // replay's to say): by component; for one of the steps alone (`feature` too), which an edit listed when the component
    // stood elsewhere; and for one body alone, for as long as the steps give it.
    const stood = Array.isArray(was?.["feature_frames"]) ? (was["feature_frames"] as FeatureFrame[]) : [];
    const stoodAt = new Map(stood.flatMap((f) => (f.component !== undefined && f.feature === undefined ? [[f.component, f.frame ?? null] as const] : [])));
    const ownFrame = new Map(stood.flatMap((f) => (f.body !== undefined ? [[f.body, f.frame ?? null] as const] : [])));
    const ofStep = (frames: readonly FeatureFrame[], feature: string, component: string) => frames.find((f) => f.feature === feature && f.component === component);
    // The bodies its listed steps gave it, as replay read them (Replayer.withFeatureBodies).
    const built = step && this.state.steps.find((s) => s.stepId === step.stepId);
    if (!grown)
      for (const { feature, bodies } of built?.taken ?? [])
        for (const { maker } of bodies) {
          const c = foundIn(maker);
          const alone = ofStep(stood, feature, c);
          if (!held.has(maker)) held.set(maker, ownFrame.has(maker) ? ownFrame.get(maker) : alone ? alone.frame : stoodAt.has(c) ? stoodAt.get(c) : standing(c));
        }
    // A frame of its own that a step which built did not use is of a body it no longer takes.
    const frameOf = (m: string): unknown => (held.has(m) ? (held.get(m) ?? null) : ownFrame.has(m) && built?.status !== "ok" ? ownFrame.get(m) : standing(componentOf(m)));
    const frames = list.map(frameOf);
    const from = params["copy"] === true ? list[0]! : undefined;
    // An in-place move of one body names its faces as the body does (`top`), one of several by their makers
    // (`<maker>:top`). Which it was when it landed holds however its bodies are edited, as later steps name them so:
    // `bare` is the maker of the body whose names stay plain, null for none, recorded where the bodies now say otherwise.
    // Every name is told apart where the move lists steps: how many bodies those give may change.
    const first = Array.isArray(was?.["bodies"]) ? was["bodies"] : list;
    const bare: unknown = was?.["bare"] !== undefined ? was["bare"] : !(listed && !was) && first.length === 1 ? first[0] : null;
    const told = !listed && (from !== undefined || bare === (list.length === 1 ? list[0] : null));
    const occ = this.state.occurrences;
    const given = listed ? this.bodiesOfSteps(listed) : [];
    const homesOfBodies = new Set(given.map(foundIn));
    // The bodies an edit adds are those of the steps it lists anew that it did not hold: they are taken as they stand now.
    const listedBefore = (step && !grown ? featureIds(command, step.params) : listed) ?? [];
    const gaveBefore = new Set(this.bodiesOfSteps(listedBefore));
    const added = (m: string) => !held.has(m) && !gaveBefore.has(m);
    // A component it has no frame of yet stood as the bodies it held there did, unless the edit adds others there.
    const met = new Set(given.filter(added).map(foundIn));
    for (const m of given) if (held.has(m) && !stoodAt.has(foundIn(m)) && !met.has(foundIn(m))) stoodAt.set(foundIn(m), held.get(m) ?? null);
    // A component there was not when the move landed stood where it stands now in the closest one above it that has a
    // frame. One that only holds others, with no body of its own to move, stood as one of those that has a frame did.
    const carried = (frame: unknown, from: string, component: string): Mat34 | null => {
      const w = mulMat(recordedFrame(frame) ?? IDENTITY_MAT, mulMat(invertRigid(worldOf(occ, from)), worldOf(occ, component)));
      return isIdentityMat(w, 1e-12) ? null : tidyMat(w);
    };
    const stoodIn = (component: string): Mat34 | null => {
      const by = grown ? ancestors(occ, component).find((a) => a !== ROOT_COMPONENT && stoodAt.has(a)) : undefined;
      const from = by ?? (homesOfBodies.has(component) ? undefined : [...stoodAt.keys()].find((c) => c !== ROOT_COMPONENT && ancestors(occ, c).includes(component)));
      return from === undefined ? standing(component) : carried(stoodAt.get(from), from, component);
    };
    // The listed steps' own components too, and an import's: one without a body yet may get one.
    const homesOf = (id: string) => [this.stepComponentOf(id), this.folded.steps.find((s) => s.stepId === id)?.decided?.["component"]].filter((c): c is string => typeof c === "string");
    const components = [...new Set([...homesOfBodies, ...(listed ?? []).flatMap(homesOf)].flatMap((c) => ancestors(occ, c)))].filter((c) => c !== ROOT_COMPONENT);
    const placed: FeatureFrame[] = components.map((component) => ({ component, frame: stoodAt.has(component) ? stoodAt.get(component) : stoodIn(component) }));
    const byComponent = new Map(placed.map((f) => [f.component, f.frame ?? null]));
    const alone = listed ? stood.filter((f) => f.feature !== undefined && listed.includes(f.feature) && listedBefore.includes(f.feature)) : [];
    for (const feature of listed ?? []) {
      const own = this.bodiesOfSteps([feature]);
      const anew = !listedBefore.includes(feature);
      // One it held every body of goes on as those did.
      const places = anew ? (own.length && !own.some(added) ? [] : [...own.filter(added).map(foundIn), ...homesOf(feature)]) : grown ? own.map(foundIn).filter((c) => !stoodAt.has(c)) : [];
      for (const component of new Set(places)) {
        // A later component of a step with places of its own stood as the closest one above it did.
        const from = anew ? undefined : ancestors(occ, component).find((a) => ofStep(stood, feature, a) || stoodAt.has(a));
        const above = from === undefined ? undefined : ofStep(stood, feature, from);
        if (component === ROOT_COMPONENT || (!anew && !above)) continue;
        const frame = above ? carried(above.frame, from!, component) : standing(component);
        if (canonical(frame) !== canonical(byComponent.get(component) ?? null)) alone.push({ feature, component, frame });
      }
    }
    placed.push(...alone);
    for (const m of given) {
      const c = foundIn(m);
      if (!held.has(m) && !added(m) && !ownFrame.has(m)) continue;
      const frame = (held.has(m) ? held.get(m) : added(m) ? standing(componentOf(m)) : ownFrame.get(m)) ?? null;
      // Any of the steps may be the first to give it once another is edited.
      const others = [byComponent.get(c) ?? null, ...alone.filter((f) => f.component === c).map((f) => f.frame ?? null)];
      if (others.some((f) => canonical(f) !== canonical(frame))) placed.push({ body: m, frame });
    }
    const rel = from === undefined ? null : held.has(from) ? was?.["copy_frame"] : toPickFrame(this.state, comp, componentOf(from));
    return { ...makers, ...(placed.length ? { feature_frames: placed } : {}), ...(told ? {} : { bare }), ...(frames.some((f) => f !== null) ? { frames } : {}), ...(Array.isArray(rel) ? { copy_frame: held.has(from!) ? rel : tidyMat(rel) } : {}) };
  }

  /** After an owner's rebuild: each move that lists steps, and now takes bodies of a component it has no frame of (a part a
   *  new file added), records where that component would have stood when the move landed. Without it the new bodies would
   *  move along with every later turn of their assembly, and those beside them not. */
  private recordGrownFrames(next: (intent?: string) => Meta): ErrorBase | null {
    for (const s of this.folded.steps) {
      if (s.command !== "solid.move" || !featureIds(s.command, s.params) || this.folded.retracted.has(s.stepId) || this.state.deletedSteps.has(s.stepId)) continue;
      const had = Array.isArray(s.decided?.["feature_frames"]) ? (s.decided["feature_frames"] as FeatureFrame[]) : [];
      const now = (this.motionDecision(s.command, s.params, this.stepComponentOf(s.stepId), s, true)?.["feature_frames"] ?? []) as FeatureFrame[];
      const added = now.filter((f) => f.component !== undefined && !had.some((h) => h.feature === f.feature && h.component === f.component));
      if (!added.length) continue;
      const meta = next();
      const r = this.appendEntry({ kind: "amend", stepId: s.stepId, params: {}, decided: json({ ...s.decided, feature_frames: [...had, ...added] }), ...this.entryMeta(meta) }, meta, s.stepId);
      if (!r.ok) return r.error;
    }
    return null;
  }

  /** What a combine's bodies mean, recorded when it lands: the step that made each (a rename does not move them). On
   *  amend, an unchanged target or kept tool preserves its recorded maker even if that body has since been renamed. */
  private combineDecision(params: Record<string, unknown>, step?: FoldedStep, sent?: Record<string, unknown>): Decided | undefined {
    const targetChanged = !step || (sent !== undefined && "target" in sent && sent["target"] !== step.params["target"]);
    const toolsChanged = !step || (sent !== undefined && "tools" in sent && canonical(sent["tools"]) !== canonical(step.params["tools"]));
    const target = targetChanged ? this.bodyMaker(String(params["target"])) : (typeof step.decided?.["target"] === "string" ? step.decided["target"] : this.bodyMaker(String(params["target"])));
    const keptTools = step ? keptMakers(step.params["tools"], step.decided?.["tools"]) : undefined;
    const list = Array.isArray(params["tools"]) ? params["tools"] : [];
    const tools = toolsChanged
      ? list.map((t) => keptTools?.get(String(t)) ?? this.bodyMaker(String(t)))
      : (Array.isArray(step.decided?.["tools"]) ? step.decided["tools"] : list.map((t) => this.bodyMaker(String(t))));
    return target && tools.every((t) => typeof t === "string") ? { target, tools } : undefined;
  }

  /** Names an import's body may not take on an amend (namesHeld). While its owner rebuilds it, the owner's other body
   *  steps are left out: their names were chosen with this one's (stepFileInfo's `taken`), and they take their new ones
   *  in turn, so bodies that trade names (a revised file listing them the other way round) do not refuse each other. */
  private importNamesHeld(stepId: string): Set<string> {
    const held = this.namesHeld(stepId);
    const owner = this.folded.steps.find((s) => s.stepId === stepId)?.owner;
    if (owner === undefined || owner !== this.regenerating) return held;
    const siblings = new Set(this.folded.steps.filter((s) => s.owner === owner && IMPORT_COMMANDS.has(s.command) && s.stepId !== stepId).map((s) => s.stepId));
    for (const s of this.folded.steps) if (siblings.has(s.stepId) && typeof s.params["name"] === "string") held.delete(s.params["name"]);
    for (const [name, b] of this.state.bodies) if (siblings.has(b.maker)) held.delete(name);
    return held;
  }

  /** Names a new or renamed body may not take: every built body, and every step on the path that names one (an extrude, a
   *  surface extrude or a thicken; built or not). */
  private namesHeld(exceptStep?: string): Set<string> {
    const held = new Set<string>();
    const retractedByRes = new Set(this.state.steps.filter((r) => r.status === "retracted").map((r) => r.stepId));
    for (const [name, b] of this.state.bodies) if (b.step !== exceptStep && (exceptStep === undefined || !b.maker.startsWith(`${exceptStep}${PLACE_MARK}`))) held.add(name);
    for (const s of this.folded.steps) {
      if (!(namesBody(s.command) || SOLID_PATTERNS.has(s.command)) || s.stepId === exceptStep || this.folded.retracted.has(s.stepId) || this.state.deletedSteps.has(s.stepId) || retractedByRes.has(s.stepId)) continue;
      for (const n of givenNames(s)) held.add(n);
      if (typeof s.params["name"] === "string" && extrudeMayName(s.params)) held.add(s.params["name"]);
    }
    for (const [maker, name] of this.usedUpNames()) if (makerStep(maker) !== exceptStep) held.add(name);
    return held;
  }

  /** Edit Extrude switching the operation: a name the step held goes when it stops making a body (a cut, an intersect, or
   *  a join with targets), and New Body without a name gets a fresh one, as the extrude would on landing. A name the amend
   *  sends is left to the checks. */
  private extrudeAmendName(stepId: string, params: Record<string, unknown>): Record<string, unknown> {
    if (params === null || typeof params !== "object" || Array.isArray(params) || "name" in params) return params;
    const current = this.folded.steps.find((s) => s.stepId === stepId)?.params ?? {};
    const merged: Record<string, unknown> = { ...current, ...params };
    for (const [k, v] of Object.entries(merged)) if (v === null) delete merged[k];
    if (merged["name"] !== undefined && !extrudeMayName(merged)) return { ...params, name: null };
    if (merged["name"] === undefined && (merged["operation"] ?? "new") === "new") return { ...params, name: this.freshBodyName() };
    return params;
  }

  /** A surface fillet's or chamfer's name follows its trim, as an extrude's follows its operation: only trim none makes a
   *  body to name, so an amend away from none drops the name, and one to none that names none gets a fresh one. */
  private cornerAmendName(stepId: string, params: Record<string, unknown>): Record<string, unknown> {
    if (params === null || typeof params !== "object" || Array.isArray(params) || "name" in params || !("trim" in params)) return params;
    const current = this.folded.steps.find((s) => s.stepId === stepId)?.params ?? {};
    const trim = params["trim"] ?? "both";
    if (trim !== "none" && current["name"] !== undefined) return { ...params, name: null };
    if (trim === "none" && current["name"] === undefined) return { ...params, name: this.freshBodyName() };
    return params;
  }

  /** `BodyN` with the smallest N no held name and no logged op has used (a retracted extrude may come back). */
  private freshBodyName(): string {
    const used = this.namesHeld();
    for (const rec of this.log.all()) {
      const e = rec.entry;
      if ((e.kind === "op" || e.kind === "amend") && typeof e.params["name"] === "string") used.add(e.params["name"]);
    }
    for (let n = 1; ; n++) if (!used.has(`Body${n}`)) return `Body${n}`;
  }

  private appendOp(command: string, params: Record<string, unknown>, meta: Meta, stepId = this.mintStep(), decided?: Decided, component: string = this._activeComponent): Result<OpResult> {
    return this.appendEntry(
      {
        kind: "op",
        stepId,
        command,
        params: json(params),
        ...(component !== ROOT_COMPONENT ? { component } : {}),
        ...(decided ? { decided: json(decided) } : {}),
        intent: meta.intent,
        operationId: meta.operationId,
        at: this.stamp(),
      },
      meta,
      stepId,
    );
  }

  /** Why a file holding this entry would be refused when it is opened (parseLog's check of its values), or null. A call's own
   *  values are checked before; this holds for those a command works out (a rename's expressions, a copy's names), so no
   *  change leaves a design that does not open again. */
  private unreadable(entry: Entry): ErrorBase | null {
    let command: string, wrong: string | null;
    if (entry.kind === "op") wrong = loadedParamsError((command = entry.command), entry.params);
    else if (entry.kind === "requirement") wrong = loadedParamsError((command = commandOf(entry.check)), entry.params);
    else if (entry.kind === "amend") {
      const stored = this.rawFolded ?? this.folded;
      const step = stored.steps.find((s) => s.stepId === entry.stepId);
      const requirement = step ? undefined : (stored.requirements ?? []).find((s) => s.stepId === entry.stepId);
      if (!step && !requirement) return null;
      command = step ? step.command : commandOf(requirement!.check);
      const merged = Object.fromEntries(Object.entries({ ...(step ?? requirement!).params, ...entry.params }).filter(([, v]) => v !== null));
      wrong = loadedParamsError(command, merged, entry.params);
    } else return null;
    if (!wrong) return null;
    return { code: "BadParams", what: `${wrong}: a design file cannot hold this, so it would not open again`, recovery: "change the request (a shorter name or expression); nothing was changed", sideEffects: "none", context: { command, reason: wrong } };
  }

  private appendEntry(entry: Entry, meta: Meta, feature: string): Result<OpResult> {
    const wrongPath = this.wrongPath(entry);
    if (wrongPath) return fail(wrongPath);
    if (this.exprTexts !== null) {
      const wrong = this.dimensionKindError(entry, this.exprTexts);
      if (wrong) return fail(wrong);
      const expressed = withTexts(entry, this.exprTexts, this.paramLookup());
      if ("error" in expressed) return fail(expressed.error);
      entry = expressed;
    }
    entry = this.withPicked(this.withSources(entry));
    entry = this.withCorners(this.withWhole(this.withTouches(this.withFrames(entry))));
    if (this.unit !== null) entry = { ...entry, unit: this.unit };
    if (this.owning !== null && entry.kind === "op") entry = { ...entry, ...this.owning };
    const unreadable = this.unreadable(entry);
    if (unreadable) return fail(unreadable);
    // A draft (preview) appends to a copy of the log and leaves this document as it was.
    const log = this.draft ? (this.draft.log ?? this.log).clone() : this.log;
    if (this.draft?.log) this.draft.log = log;
    const prior = this.state;
    const mark = log.mark();
    const rec = log.append(entry);
    const folded = this.foldOf(log);
    // A draft (a preview, or a commit's trial) keeps the committed requirement verdicts, so a drag does not measure them per
    // frame: they are evaluated when the change lands. A draft that adds, amends or retracts a requirement evaluates them, so
    // its preview answers with the verdict it would land with.
    const target = entry.kind === "amend" || entry.kind === "retract" ? entry.stepId : null;
    const ofRequirement = entry.kind === "requirement" || (target !== null && (this.folded.requirements ?? []).some((s) => s.stepId === target));
    const state = this.replayer.replay(folded, this.draft && !ofRequirement ? this.state.requirements : undefined, this.draft?.start);
    const lost = this.placementsLost(entry, prior, state, folded, log, mark.head);
    if (lost) {
      log.rollback(mark);
      return fail(lost);
    }
    if (this.draft) this.draft.state = state;
    else {
      this.state = state;
      if (entry.kind !== "head") this.section.appended();
      if (this.rawFolded !== null) {
        this.rawFolded = folded;
        this.folded = this.evaluatedView(folded);
      } else this.folded = folded;
      // An undo, redo or retract may leave the active component gone, or virtual again (it holds no geometry).
      if (!this.activatable(this._activeComponent)) this._activeComponent = ROOT_COMPONENT;
    }
    const step = state.steps.find((s) => s.stepId === feature);
    const bodies = [...bodyChanges(prior, state)];
    const named = (change: "created" | "changed" | "removed") => bodies.filter(([, c]) => c === change).map(([n]) => n);
    const created_bodies = named("created"), changed_bodies = named("changed"), removed_bodies = named("removed");
    const evaluation: OpResult["evaluation"] = step
      ? {
          status: step.status,
          ...(step.status === "failed" && step.error ? { error: evaluationFailed(step.stepId, step.command, step.error, step.cause) } : {}),
          ...(step.status === "skipped" && step.error ? { reason: step.error } : {}),
          ...(step.conflict ? { conflict: structuredClone(step.conflict) } : {}),
          ...(step.sketch?.report ? { sketch: structuredClone(step.sketch.report) } : {}),
        }
      : { status: "ok" };
    const warnings: string[] = [];
    if (step?.warning) warnings.push(step.warning);
    // Another sketch may come to follow a body as it was before a later step (its curve projected into the one finished now).
    const told = new Map(prior.steps.map((s) => [s.stepId, s.warning]));
    for (const s of state.steps) if (s.stepId !== feature && s.warning?.includes(OUTLINE_BEFORE) && !told.get(s.stepId)?.includes(OUTLINE_BEFORE)) warnings.push(`step ${s.stepId} (${s.command}): ${s.warning}`);
    // Upstream append_extrude_advice (1dd68b6210, 4ad76b754d, #32645): a join that names no profiles takes what was drawn,
    // so over a projected outline and its inward offset it fills the centre; its reply, made or amended, says how to
    // pick the rim.
    if (entry.kind === "op" || entry.kind === "amend") {
      const made = folded.steps.find((s) => s.stepId === feature);
      if (made?.command === "solid.extrude" && made.decided?.["profiles"] === NESTED && made.params["operation"] === "join") {
        const sk = state.sketches.get(String(made.params["sketch"]));
        if (sk && hasProjectedRim(sk.model, this.replayer.profiles(sk))) warnings.push(PROJECTED_RIM_ADVICE);
      }
    }
    for (const c of state.conflicts) if (c.ownerStep !== feature) warnings.push(`open conflict ${c.conflictKey}: ${brief(c.phrase)}`);
    for (const s of state.steps) {
      if (s.stepId === feature) continue;
      if (s.status === "failed") warnings.push(`step ${s.stepId} (${s.command}) is unbuildable: ${s.error}`);
      if (s.status === "skipped") warnings.push(`step ${s.stepId} (${s.command}) is skipped: ${s.error}`);
    }
    // Every requirement not met (requirements.ts): fail, conflict and unknown; pass and inert are not problems.
    for (const v of state.requirements) if (v.status === "fail" || v.status === "conflict" || v.status === "unknown") warnings.push(`requirement ${v.step} ${v.status === "fail" ? "fails" : v.status === "conflict" ? "conflicts" : "is unknown"}: ${brief(v.why ?? "")} (${brief(v.prose)})`);
    // The entry has landed: a change report that throws must not turn it into a failure the operationId then refuses to
    // retry. Its warning goes first, so the cut below never drops it.
    let report: { changed?: Changed; notices?: Notice[] } = {};
    try {
      report = this.changeReport(prior, state, entry);
    } catch (e) {
      warnings.unshift(`no change report for this entry: ${e instanceof Error ? e.message : String(e)}`);
    }
    // An inserted drawing's own warnings (the texts it left out) come first, as upstream's DrawingInserted.warnings.
    if (step?.status === "ok" && (step.command === "sketch.insert_svg" || step.command === "sketch.insert_dxf")) {
      const params = folded.steps.find((s) => s.stepId === feature)?.params;
      if (params) warnings.unshift(...insertDrawingWarnings(step.command, params, state.sketches.get(String(params["sketch"]))?.model, step.sketch?.created));
    }
    // Every result names the document's open problems; past WARNINGS_LIMIT it counts the rest (get_state lists them).
    if (warnings.length > WARNINGS_LIMIT) warnings.splice(WARNINGS_LIMIT, Infinity, `${warnings.length - WARNINGS_LIMIT} more open conflicts and unbuilt steps: see get_state`);
    const created = step?.sketch?.created;
    // An extrude's name is fixed when it lands, so it is reported even when the step did not build.
    const op = folded.steps.find((s) => s.stepId === feature);
    const name = step?.bodyName ?? (op && BODY_MAKERS.has(op.command) && typeof op.params["name"] === "string" ? op.params["name"] : undefined);
    return ok({
      revision: rec.revision,
      head: log.head,
      feature,
      ...(name ? { name } : {}),
      created_bodies,
      changed_bodies,
      removed_bodies,
      ...(step?.taken ? { taken: step.taken.map((x) => ({ feature: x.feature, bodies: x.bodies.map((b) => b.name) })) } : {}),
      ...(created ? { created: { points: [...created.points], curves: [...created.curves], constraints: [...created.constraints], dimensions: [...created.dimensions], ...(created.wires?.length ? { wires: [...created.wires] } : {}) } } : {}),
      ...(step?.topology
        ? { faces: step.topology.faces.map((f) => ({ index: f.index, role: f.role })), edges: step.topology.edges.map((e) => ({ index: e.index, role: e.role })) }
        : step?.command.startsWith("solid.") || step?.command.startsWith("surface.") ? { faces: [], edges: [] } : {}),
      ...(step?.sketch?.dragged ? { dragged: structuredClone(step.sketch.dragged) } : {}),
      ...(step?.sketch?.moved ? { moved: step.sketch.moved } : {}),
      ...(step?.sketch?.merged ? { merged: step.sketch.merged } : {}),
      ...(op?.command === "sketch.constraint.horizontal_vertical" && step?.status === "ok" && Array.isArray(op.params["points"]) && op.params["points"].length > 2 ? { constraints: alignments(sketchDecision(op)) } : {}),
      // A world move (sketch.move `spatial`): what it promoted to 3D curves and the planar constraints it let go.
      ...(step?.sketch?.spatial ? { promoted: [...step.sketch.spatial.promoted], released: structuredClone([...step.sketch.spatial.released]), removed_constraints: step.sketch.spatial.released.length } : {}),
      ...(step?.sketch?.linked?.present.length ? { already_projected: [...step.sketch.linked.present] } : {}),
      ...(step?.sketch?.linked?.noTrace.length ? { projects_to_nothing: [...step.sketch.linked.noTrace] } : {}),
      ...(step?.sketch?.pattern ? { pattern: step.sketch.pattern.pattern, ...(step.sketch.pattern.center ? { center: step.sketch.pattern.center } : {}) } : {}),
      // A trim along a path's removed pieces are its reply only: the steps leave them out (ReplayState.removed).
      ...(step?.sketch?.trimmedPath ? { ...structuredClone(step.sketch.trimmedPath), removed: structuredClone(state.removed.get(feature) ?? []) } : {}),
      // The sides the step made, as it recorded them: a later step may have released them since.
      ...(op?.command === "sketch.offset" && step?.status === "ok" && created ? { sides: offsetSides(sketchDecision(op) ?? { constraints: [] }, created.curves) } : {}),
      ...((op?.command === "sketch.insert_svg" || op?.command === "sketch.insert_dxf") && step?.status === "ok" && created ? insertDrawingReply(op.params, created, step.sketch?.report) : {}),
      ...(step?.threads?.length ? { threads: structuredClone([...step.threads]) } : {}),
      ...(step?.radiusApplied !== undefined ? { radius_applied: step.radiusApplied } : {}),
      ...(step?.componentResult?.kind === "create" ? { component: step.componentResult.component, name: step.componentResult.name, parent: step.componentResult.parent } : {}),
      ...(step?.componentResult?.kind === "rename" ? { component: step.componentResult.component, name: step.componentResult.name } : {}),
      ...(step?.componentResult?.kind === "delete" ? { deleted: [...step.componentResult.deleted], features: [...step.componentResult.features], ...(step.componentResult.kept.length ? { kept: [...step.componentResult.kept], users: [...step.componentResult.users] } : {}) } : {}),
      ...(step?.componentResult?.kind === "move_features" ? { moved: [...step.componentResult.moved], component: step.componentResult.component, bodies: [...step.componentResult.bodies] } : {}),
      ...(step?.componentResult?.kind === "move_bodies" ? { bodies: [...step.componentResult.bodies], component: step.componentResult.component, features: [feature] } : {}),
      evaluation,
      warnings,
      operationId: meta.operationId,
      ...report,
    });
  }

  /** Why `entry` may not land: it makes a join or a Combine before a component's second placement leave a body in fewer
   *  places than it stood in before, as a body of its own or as a part of what an earlier state of that step made of it.
   *  Replay refuses the step for the placements made before it only: a component placed again after its body was used up
   *  loses nothing, and the finished log does not tell the two apart. What stood before is read off the design in which the
   *  steps this entry repairs were whole (`beforeBreak`). Undo and redo go where the design was. `log` holds the entry; the
   *  design stood at `head` before it. */
  private placementsLost(entry: Entry, prior: ReplayState, state: ReplayState, folded: Folded, log: DocumentLog, head: number): ErrorBase | null {
    if (entry.kind === "head" || new Set([...state.occurrences.values()].map((o) => o.component)).size === state.occurrences.size) return null;
    const after = standing(state, folded), current = standing(prior, log.fold(head));
    let whole: { state: ReplayState; folded: Folded } | undefined;
    for (const [maker, by] of state.consumedBy) {
      const step = folded.steps.find((s) => s.stepId === by);
      if (!step || !(step.command === "solid.combine" || booleanOf(step) === "join")) continue;
      // A Combine's cut that leaves nothing of its target takes the target from every place, as any cut does.
      const target = step.command === "solid.combine" ? (step.decided ?? state.decided.get(by))?.["target"] : undefined;
      const result = state.makerOf.get(by) ?? (typeof target === "string" ? target : undefined);
      const used = state.history.get(maker)?.at(-1);
      const into = result === undefined ? undefined : after(result)?.component;
      if (!used || into === undefined || maker === target || (prior.consumedBy.get(maker) === by && current(maker)?.component === into)) continue;
      whole ??= this.beforeBreak(log, head, prior, state);
      const before = standing(whole.state, whole.folded)(maker);
      const places = (s: ReplayState) => (componentInstances(s.occurrences).get(used.component) ?? []).map((i) => i.path.join("/"));
      // A body that shows only because the step is broken had been used up, but not in a place made since.
      const had = whole.state.consumedBy.has(maker) ? new Set(places(whole.state)) : null;
      const shows = [...prior.bodies.values()].some((b) => b.maker === maker) && !(had && places(state).every((path) => had.has(path)));
      if (!(before?.shows && losesPlacements(state.occurrences, before.component, into)) && !(shows && losesPlacements(state.occurrences, used.component, into))) continue;
      const id = entry.kind === "op" ? entry.command : entry.kind;
      return kernelFailed(id, `${losesPlacementsText(step.command, used.name)} (step ${by}, ${step.command})`, `change that step's bodies, or leave ${used.name} where the step does not reach it`);
    }
    return null;
  }

  /** The design as it last was, at `head` or before, with none of the steps broken that are in `prior` and build in `state`;
   *  `prior` when there are none. What a broken step shows meanwhile is not what the design was: a value that breaks a join,
   *  or the move that brought a body to it, shows the body again, and the value put back loses nothing (owner, 2026-12-23);
   *  one that breaks the body itself hides placements that a change made meanwhile would take. A step that builds or places
   *  at the end of the design breaks none before it, so what it left is not replayed. */
  private beforeBreak(log: DocumentLog, head: number, prior: ReplayState, state: ReplayState): { state: ReplayState; folded: Folded } {
    const builds = new Set(state.steps.filter((s) => s.status === "ok").map((s) => s.stepId));
    const repaired = new Set(prior.steps.filter((s) => s.status !== "ok" && builds.has(s.stepId)).map((s) => s.stepId));
    let was = prior, at = head;
    const broken = () => was.steps.some((s) => s.status !== "ok" && repaired.has(s.stepId));
    const path = log.path(head);
    for (let i = path.length - 1; i > 0 && broken(); i--) {
      const { entry } = path[i]!;
      if (entry.kind === "op" && !repaired.has(entry.stepId) && /^(solid|surface|occurrence)\./.test(entry.command)) continue;
      at = path[i - 1]!.index;
      was = this.replayer.replay(log.fold(at), []);
    }
    return { state: was, folded: log.fold(at) };
  }

  /** The change report and notices of an entry that landed (none for a draft: a preview or a sketch edit's trial). */
  private changeReport(before: ReplayState, after: ReplayState, entry: Entry): { changed?: Changed; notices?: Notice[] } {
    if (this.draft) return {};
    const changed = diffStates(before, after, entry, this.replayer);
    const notices = noticesOf(before, after, entry, this.replayer);
    return { ...(Object.keys(changed).length ? { changed } : {}), ...(notices.length ? { notices } : {}) };
  }
}

/** What a step does to the bodies it is given: an operation of its own ("new" where it names none), a Combine's (a join
 *  where it names none), and the one an emboss, a deboss, an engrave or a hole has without saying so. */
function booleanOf(step: FoldedStep): unknown {
  if (step.command === "solid.engrave" || step.command === "solid.hole") return "cut";
  if (step.command === "solid.emboss") return step.params["mode"] === "deboss" ? "cut" : "join";
  return step.params["operation"] ?? (step.command === "solid.combine" ? "join" : "new");
}

/** Where a body (its maker) stands where a design ends, itself or as a part of what later steps made of it (a join, or an
 *  unstitch, whose faces are a new body; not a cut or an intersect, which throws the bodies it uses up away): the
 *  component, and whether it `shows` there. For a body gone by then, the component it had last. */
function standing(state: ReplayState, folded: Folded): (maker: string) => { component: string; shows: boolean } | null {
  const live = new Map([...state.bodies.values()].map((b) => [b.maker, b.component]));
  const cuts = new Set(folded.steps.filter((s) => ["cut", "intersect"].includes(booleanOf(s) as string)).map((s) => s.stepId));
  return (maker) => {
    const seen = new Set<string>();
    let component: string | undefined;
    for (let m: string | undefined = maker; m !== undefined && !seen.has(m); ) {
      const at = live.get(m);
      if (at !== undefined) return { component: at, shows: true };
      component = state.history.get(m)?.at(-1)?.component ?? component;
      seen.add(m);
      const by = state.consumedBy.get(m);
      m = by !== undefined && !cuts.has(by) ? state.makerOf.get(by) : undefined;
    }
    return component === undefined ? null : { component, shows: false };
  };
}

function historyEntry(e: LogEntry): HistoryEntry {
  const x = e.entry;
  switch (x.kind) {
    case "op": return { revision: e.revision, kind: "op", stepId: x.stepId, command: x.command, intent: x.intent, ...(x.component !== undefined ? { component: x.component } : {}) };
    case "amend":
    case "retract": return { revision: e.revision, kind: x.kind, stepId: x.stepId, intent: x.intent };
    case "resolution": return { revision: e.revision, kind: "resolution", conflictKey: x.conflictKey, intent: x.intent };
    case "head": return { revision: e.revision, kind: "head", to: x.to, intent: x.intent };
    case "requirement": return { revision: e.revision, kind: "requirement", stepId: x.stepId, check: x.check ?? null, intent: x.intent };
  }
}

/** A long string cut for an error or a warning, so a refusal never repeats a megabyte back. */
function brief(v: unknown): unknown {
  return typeof v === "string" && v.length > 120 ? `${v.slice(0, 120)}… (${v.length} characters)` : v;
}

/** A JSON copy: the log never holds an object the caller can still change. */
function json<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** The meta triad of every mutation. */
function metaError(id: string, meta: Meta): ErrorBase | null {
  if (meta === null || typeof meta !== "object") return badParams(id, "/meta", "{intent, expected_revision, operationId}", meta);
  if (typeof meta.intent !== "string" || !meta.intent || meta.intent.length > MAX_INTENT_CHARS) return badParams(id, "/intent", `a non-empty sentence of at most ${MAX_INTENT_CHARS} characters`, brief(meta.intent));
  if (!Number.isInteger(meta.expected_revision) || meta.expected_revision < 0) return badParams(id, "/expected_revision", "the revision you read (a non-negative integer)", meta.expected_revision);
  if (typeof meta.operationId !== "string" || !meta.operationId || meta.operationId.length > MAX_ID_CHARS) return badParams(id, "/operationId", `a non-empty string of at most ${MAX_ID_CHARS} characters (a client-generated idempotency key)`, brief(meta.operationId));
  return null;
}

/** Params arrive as JSON from agents: anything but an object, or an unknown key, is a BadParams value. */
function shapeError(id: KeyedCommand | "amend", params: unknown): ErrorBase | null {
  if (params === null || typeof params !== "object" || Array.isArray(params)) return badParams(id, "/", "an object of named parameters", params);
  if (id === "amend") return null; // the target command's keys are checked on the merged params
  const allowed: readonly string[] = KEYS[id];
  for (const [k, v] of Object.entries(params)) {
    const unported = NOT_PORTED_KEYS[id]?.[k];
    if (unported && !allowed.includes(k)) return badParams(id, `/${k}`, unported, v);
    if (!allowed.includes(k)) return badParams(id, `/${k}`, `absent: ${id} takes ${allowed.join(", ") || "no params"}`, v);
  }
  return null;
}

/** The commands whose faces, edges and corners carry roles: an extrude's from its profiles, a fillet's kept from its input
 *  and its rounds named after the edges they replaced, a boolean's (combine, emboss, engrave) from its operands' faces. */

/** A generated step of NuoCAD's own builder with its `$<local>` params landed as step ids: an earlier generated step's,
 *  or `$component` the owner's own component. An extension's step, and a string naming no local, are left as they are.
 *  Only the keys that name a component are read so: a name from a file's text that starts with `$` stays a name. */
const LOCAL_KEYS: ReadonlySet<string> = new Set(["parent", "component"]);
function withLocals(def: AnyCommandDef, g: GeneratedStep, generated: Readonly<Record<string, string>>, ownComp: string | undefined): GeneratedStep {
  if (def.extension) return g;
  let params: Record<string, unknown> | null = null;
  for (const [k, v] of Object.entries(g.params)) {
    if (!LOCAL_KEYS.has(k) || typeof v !== "string" || !v.startsWith("$")) continue;
    const local = v.slice(1);
    const id = local === "component" ? ownComp : generated[local];
    if (id === undefined) continue;
    params ??= { ...g.params };
    params[k] = id;
  }
  return params ? { ...g, params } : g;
}

/** The name a step that makes its own component (registry `component: "own"`) gives it: its `name` value, else the
 *  command's componentName, else the extension's own name. */
/** Where a builder's values place its own component (CommandDef.ownPlacement), as the entry stores it (made orthonormal,
 *  its last bits tidied), or null for the identity. */
function ownPlacementOf(def: AnyCommandDef, values: Record<string, unknown>): Mat34 | null {
  const m = def.ownPlacement?.(values) ?? null;
  return m && !isIdentityMat(m, 1e-12) ? tidyMat(orthonormalised(m)) : null;
}

function ownComponentName(def: AnyCommandDef, values: Record<string, unknown>): string {
  const raw = typeof values["name"] === "string" ? values["name"].trim() : "";
  return raw || (def.componentName ?? def.id.split("/").at(-1) ?? def.id);
}

/** What a file.import_mesh step records of the way it reads its file: an OBJ's or PLY's faces and a glTF's nodes, where
 *  there are two ways (MeshReading); nothing for the first way or another format. */
function meshReadingDecision(path: string, reading: MeshReading): Decided | undefined {
  const format = meshAssetFormat(path);
  return reading > 1 && (format === "obj" || format === "ply" || format === "gltf" || format === "glb") ? { reading } : undefined;
}

// A surface step's faces and edges are named as an extrude's are (side:<curve>, top, bottom, a patch's `patch`, and the
// roles a stitch, an unstitch, a reverse or an offset carries from the faces it was given), so they are referenceable
// too: an imported shell's faces must be (docs/plans/2026-12-07-surfaces.md, slice T1).
const NAMED_STEPS: ReadonlySet<string> = new Set(["solid.extrude", "solid.fillet", "solid.chamfer", "solid.combine", "solid.emboss", "solid.engrave", "solid.hole", "solid.move", "solid.mirror", ...SOLID_PATTERNS, "solid.pipe", "solid.sweep", "solid.coil", ...WALL_COMMANDS, ...PRIMITIVES, "solid.thread", "solid.shell", "solid.split_body", "solid.split_piece", "file.import_body", "file.import_mesh", "mesh.convert", "solid.revolve", "surface.revolve", "surface.sweep", "solid.loft", "surface.loft", "surface.extrude", "surface.thicken", "surface.stitch", "surface.unstitch", "surface.reverse_normal", "surface.offset", "surface.patch", "surface.trim", "surface.untrim", "surface.extend", "surface.ruled", "surface.blend", "surface.boundary", "surface.fillet", "surface.chamfer", "surface.fair", "surface.match"]);

/** The steps whose `path` names a design asset beside canvas.insert: the imports and the steps they generate. */
const ASSET_COMMANDS: ReadonlySet<string> = new Set(["file.insert_step", "file.import_body", "file.insert_mesh", "file.import_mesh"]);

/**
 * A face, edge or corner of a step that names them only by position on its body is refused as a reference: the numbering
 * moves when the step is amended, and the sketch or projection would silently move with it.
 */
function positionalRoles(id: string, path: string, producer: { readonly command: string }, kind: "face" | "edge" | "vertex" | string, step: string): ErrorBase | null {
  if (NAMED_STEPS.has(producer.command)) return null;
  const what = kind === "vertex" ? "corner" : kind;
  return badParams(id, path, `a ${what} of an extrude step, by its role: step ${step} (${producer.command}) numbers its ${what}s by position, which moves when it is amended; name the extrude's ${what} instead (it reads the body as it stands)`, step);
}

/** A face, edge or corner named after a position number (POSITIONAL_ROLE). */
function numberedRole(id: string, path: string, role: string, kind: string, step: string): ErrorBase | null {
  if (!POSITIONAL_ROLE.test(role)) return null;
  const what = kind === "vertex" ? "corner" : kind;
  return badParams(id, path, `a ${what} named by a stable role: ${role} on step ${step} holds a number by position, which moves when an earlier step is amended; name a face, edge or corner with a role (an extrude's, a fillet's round, a boolean's)`, role);
}

/** A decision with the cuts an amend's curve list already reflects (CadOps.splitsSeen), or without any. */
function withSplitsSeen(decided: Decided | undefined, seen: readonly CurveSplit[] | undefined): Decided | undefined {
  if (seen === undefined) return decided;
  return { ...(decided ?? {}), splits_seen: seen };
}

/** An extrude's decision from its two parts (the regions it builds, the bodies it targets), or undefined when it has none. */
/** A loft's decision with the picks each section's profiles meant when the step landed (CadOps.loftDecision). */
function withSectionProfiles(decided: Decided | undefined, picks: readonly (ProfilePick[] | null)[] | undefined): Decided | undefined {
  return picks === undefined ? decided : { ...(decided ?? {}), section_profiles: picks };
}

function composeDecided(profiles: unknown, targets: unknown): Decided | undefined {
  if (profiles === undefined && targets === undefined) return undefined;
  return { ...(profiles !== undefined ? { profiles } : {}), ...(targets !== undefined ? { targets } : {}) };
}

/** An extrude's params (upstream ExtrudeParams, its ported part): the distance or a reach from the model (Through All, To
 *  Object), a second side (Two Sides), a taper per side. */
export interface ExtrudeParams {
  sketch?: string;
  distance?: Expr;
  extent?: "distance" | "symmetric" | "through_all";
  direction?: "positive" | "negative";
  through_all?: boolean;
  to?: [number, number, number] | { point: [number, number, number] } | { face: EntityRef } | { vertex: EntityRef };
  to_offset?: Expr;
  distance2?: Expr;
  through_all2?: boolean;
  taper?: Expr;
  taper2?: Expr;
  profiles?: "all" | (number | { curves: string[] } | { point: [number, number] })[];
  name?: string;
  operation?: "new" | "join" | "cut" | "intersect";
  targets?: string[];
  target_features?: string[];
  touching?: "one_body";
  all_bodies_touched?: boolean;
}

/** The keys an extrude records as sent that say where it runs (beside `distance` and `to`). */
const EXTENT_KEYS = ["extent", "direction", "through_all", "to_offset", "distance2", "through_all2", "taper", "taper2"] as const;

/** Whether an extrude is tried before it lands: it reads the model (Through All, To Object) or leans its walls. */
function extentTried(p: Readonly<Record<string, unknown>>): boolean {
  return readsModel(p) || (typeof p["taper"] === "number" && p["taper"] !== 0) || (typeof p["taper2"] === "number" && p["taper2"] !== 0);
}

/** Upstream keys a command does not take yet, with what to send instead (shapeError). */
const NOT_PORTED_KEYS: Partial<Record<string, Readonly<Record<string, string>>>> = {
  ...MATERIAL_LEFT_OUT,
  ...MOTION_LEFT_OUT,
  ...PATTERN_LEFT_OUT,
  "appearance.assign": {
    pbr: "absent: NuoCAD's looks are a colour, an opacity and a name, without a PBR response (only an imported model keeps the metalness, roughness and images of its own materials)",
  },
  "solid.extrude": {
    to2: "absent: a second side To Object is not ported; give the second side distance2 or through_all2",
    to_offset2: "absent: a second side To Object is not ported, nor its offset; give the second side distance2 or through_all2",
    extend_to_face: "absent: To Object reaches its face's or corner's level; extending the profile to a face's outline is not ported",
    to_body_apart: "absent: a join To Object joins the bodies targets names, or with none the sketch face's body and the To object's (to_body_apart is not ported)",
    start_offset: "absent: an extrude starts on its sketch's plane (Start Offset is not ported)",
    from: "absent: an extrude starts on its sketch's plane (From Object is not ported)",
    from_offset: "absent: an extrude starts on its sketch's plane (From Object is not ported)",
    thin: "absent: a thin extrude (a wall along the profile) is not ported",
    convention: "absent: extent symmetric splits the distance in halves (upstream's total convention; the per-side one is not ported)",
    symmetric_offset: "absent: a symmetric extrude's offset is not ported",
    corner: "absent: NuoCAD drafts the walls of lines, arcs and circles and keeps their corners (the corner rule is not ported)",
  },
  "solid.pipe": {
    path_body: "absent: a pipe along a body's edges is not ported yet; give path_sketch and path",
    path_edges: "absent: a pipe along a body's edges is not ported yet; give path_sketch and path",
    keep_removed: "absent: a cut that also keeps the material it removes as bodies is not ported yet",
    new_component: "absent: operation new_component is not ported yet; make the component first (component.create)",
    component_name: "absent: operation new_component is not ported yet; make the component first (component.create)",
    all_bodies_touched: "absent: a join, cut or intersect applies to targets, or with none to every body before it",
    body_name: "absent: give the new body's name as name",
    body_names: "absent: give the new body's name as name",
    participants: "absent: use targets to limit which bodies a join, cut or intersect applies to",
  },
  "solid.coil": COIL_REFUSED_KEYS,
  "solid.rib": RIB_REFUSED_KEYS,
  "solid.web": RIB_REFUSED_KEYS,
  ...PRIMITIVE_REFUSED_KEYS,
  "solid.thread": THREAD_REFUSED_KEYS,
  "solid.shell": SHELL_REFUSED_KEYS,
  "solid.split_body": SPLIT_REFUSED_KEYS,
  "solid.sweep": {
    face: "absent: a sweep of a body's planar face is not ported yet; draw the profile in a sketch on the face",
    face_body: "absent: a sweep of a body's planar face is not ported yet; draw the profile in a sketch on the face",
    path_body: "absent: a sweep along a body's edges is not ported yet; give path_sketch and path",
    path_edges: "absent: a sweep along a body's edges is not ported yet; give path_sketch and path",
    scale: "absent: an end scale is not ported yet",
    rails: "absent: guide rails are not ported yet",
    rail_fit: "absent: guide rails are not ported yet",
    whole_curves: "absent: NuoCAD keeps a wall per profile piece (upstream's whole_curves face merging is not ported yet)",
    keep_removed: "absent: a cut that also keeps the material it removes as bodies is not ported yet",
    new_component: "absent: operation new_component is not ported yet; make the component first (component.create)",
    component_name: "absent: operation new_component is not ported yet; make the component first (component.create)",
    all_bodies_touched: "absent: a join, cut or intersect applies to targets, or with none to every body before it",
    body_name: "absent: give the new body's name as name",
    body_names: "absent: give the new body's name as name",
    participants: "absent: use targets to limit which bodies a join, cut or intersect applies to",
  },
  "solid.revolve": {
    face: "absent: a revolve turns a sketch's profiles (a body's flat face as the profile is not ported yet; sketch on the face and project its edges)",
    face_body: "absent: a revolve turns a sketch's profiles (a body's flat face as the profile is not ported yet)",
    fixed: "absent: a revolve turns a sketch's profiles (a body's flat face as the profile is not ported yet)",
    new_component: "absent: the body goes in the active component (operation new_component is not ported)",
    component_name: "absent: the body goes in the active component (operation new_component is not ported)",
    keep_removed: "absent: a cut keeps no removed pieces as bodies (keep_removed is not ported)",
    body_name: "absent: `name` names the body the revolve makes (a feature has no name of its own in NuoCAD)",
  },
  "surface.revolve": {
    body_name: "absent: `name` names the surface body the revolve makes (a feature has no name of its own in NuoCAD)",
  },
  "surface.sweep": {
    path_body: "absent: the path is a chain of path_sketch's curves (a chain of a body's edges as the path is not ported yet; project the edges into a sketch)",
    path_edges: "absent: the path is a chain of path_sketch's curves (a chain of a body's edges as the path is not ported yet)",
    twist: "absent: the curves keep their turn about the path (a twist along it is not ported yet)",
    rails: "absent: guide rails are not ported yet",
    rail_fit: "absent: guide rails are not ported yet",
    body_name: "absent: `name` names the surface body the sweep makes (a feature has no name of its own in NuoCAD)",
  },
  "solid.loft": {
    rails: "absent: guide rails are not ported yet (the loft runs ruled between two sections, smooth through more)",
    rail_fit: "absent: guide rails are not ported yet",
    centerline: "absent: a centerline is not ported yet",
    connectors: "absent: connectors are not ported yet (the sections' vertices pair as the kernel pairs them)",
    leave: "absent: end angles and strengths are not ported yet",
    continuity: "absent: the loft only passes through its end sections (g0; tangent or curvature ends are not ported yet)",
    new_component: "absent: the body goes in the active component (operation new_component is not ported)",
    component_name: "absent: the body goes in the active component (operation new_component is not ported)",
    keep_removed: "absent: a cut keeps no removed pieces as bodies (keep_removed is not ported)",
    body_name: "absent: `name` names the body the loft makes (a feature has no name of its own in NuoCAD)",
  },
  "surface.loft": {
    continuity: "absent: the loft only passes through its end sections (g0; tangent or curvature ends are not ported yet)",
    crown: "absent: end crowns go with continuity above g0, which is not ported yet",
    rails: "absent: guide rails are not ported yet",
    rail_fit: "absent: guide rails are not ported yet",
    connectors: "absent: connectors are not ported yet",
    leave: "absent: end angles and strengths are not ported yet",
    sampled_ends: "absent: ends above g0 are not ported yet",
    body_name: "absent: `name` names the surface body the loft makes (a feature has no name of its own in NuoCAD)",
  },
  "surface.ruled": {
    body: "absent: `edges` names the edges by reference ({step, role}), which says the body (upstream's body and points are picks)",
  },
  "surface.blend": {
    body_name: "absent: `name` names the surface body the blend makes (a feature has no name of its own in NuoCAD)",
  },
  "surface.boundary": {
    body_name: "absent: `name` names the surface body the boundary makes (a feature has no name of its own in NuoCAD)",
  },
  "surface.fillet": {
    body_name: "absent: `name` names the body trim none makes (a feature has no name of its own in NuoCAD)",
  },
  "surface.chamfer": {
    body_name: "absent: `name` names the body trim none makes (a feature has no name of its own in NuoCAD)",
  },
  "solid.chamfer": {
    body: "absent: `edges` names the edges by reference ({step, role}), which says the body (upstream's body and points are picks)",
    name: "absent: a chamfer changes a body and does not name one (a feature has no name of its own in NuoCAD)",
    radius: "absent: a chamfer is sized by distance, with distance2 or angle; solid.fillet takes a radius",
  },
  "solid.hole": {
    far: "absent: a far-side counterbore or countersink seat is not ported yet",
    bridge: "absent: 3D-print counterbore bridge layers are not ported yet",
    references: "absent: edge/vertex offset references are not ported yet; place the hole with position or sketch points",
    measure_from: "absent: measure_from is not ported yet",
    ease_out: "absent: a modelled thread's runout is not ported yet; its groove stops square where the thread ends",
    participants: "absent: use targets to limit which bodies the hole cuts",
    body: "absent: use targets to limit which bodies the hole cuts",
    name: "absent: a hole cuts existing bodies and does not name a body",
    body_name: "absent: a hole cuts existing bodies and does not name a body",
    body_names: "absent: a hole cuts existing bodies and does not name a body",
  },
};

/** An extrude's extent keys (upstream extent_param and ExtrudeParams' checks): the distance or what reaches from the model,
 *  the direction, the second side and the tapers, with upstream's words where it refuses the same thing. */
function extentParamsError(id: string, p: Record<string, unknown>): ErrorBase | null {
  const all = throughAll(p), to = p["to"] !== undefined, symmetric = p["extent"] === "symmetric";
  const finite = (k: string, what: string) => (p[k] === undefined || (typeof p[k] === "number" && Number.isFinite(p[k]) && Math.abs(p[k] as number) <= MODEL_RANGE_MM) ? null : badParams(id, `/${k}`, what, p[k]));
  const taper = (k: string) => (p[k] === undefined || (typeof p[k] === "number" && Number.isFinite(p[k]) && Math.abs(p[k] as number) < MAX_TAPER_DEG) ? null : badParams(id, `/${k}`, "a draft angle in degrees between −90 and 90 (positive grows the profile toward the far end)", p[k]));
  return (
    (p["extent"] === "to_next" ? badParams(id, "/extent", "distance, symmetric or through_all (To Next is not ported)", p["extent"]) : oneOf(id, p, "extent", ["distance", "symmetric", "through_all"])) ??
    (p["through_all"] === undefined || typeof p["through_all"] === "boolean" ? null : badParams(id, "/through_all", "true or false", p["through_all"])) ??
    (p["through_all"] === true && p["extent"] === "distance" ? badParams(id, "/extent", "absent, symmetric or through_all with through_all: true", p["extent"]) : null) ??
    (all && to ? badParams(id, "/to", "absent with Through All: give through_all or to, not both", brief(p["to"])) : null) ??
    (all || to ? (p["distance"] === undefined ? null : badParams(id, "/distance", `absent with ${to ? "To Object" : "Through All"}: the model gives the distance`, p["distance"])) : positiveLength(id, p, "distance")) ??
    oneOf(id, p, "direction", ["positive", "negative"]) ??
    (symmetric && p["direction"] !== undefined ? badParams(id, "/direction", "absent for a symmetric extent (it grows both ways)", p["direction"]) : null) ??
    (to && parseToObject(p["to"]) === null ? badParams(id, "/to", "a point [x, y, z], {face: {step, role}} or {vertex: {step, role}}", brief(p["to"])) : null) ??
    (to && symmetric ? badParams(id, "/extent", "absent with to: To Object runs one way, to the object", p["extent"]) : null) ??
    (to && p["direction"] !== undefined ? badParams(id, "/direction", "absent with to: To Object runs toward the object", p["direction"]) : null) ??
    finite("to_offset", `a number in mm within ±${MODEL_RANGE_MM} (past the object, or short of it when negative)`) ??
    (p["to_offset"] !== undefined && !to ? badParams(id, "/to_offset", "absent without to (it offsets the To object)", p["to_offset"]) : null) ??
    (p["distance2"] === undefined || (typeof p["distance2"] === "number" && Number.isFinite(p["distance2"]) && Math.abs(p["distance2"]) >= MIN_LENGTH_MM && Math.abs(p["distance2"]) <= MODEL_RANGE_MM) ? null : badParams(id, "/distance2", `a number in mm from ${MIN_LENGTH_MM} to ${MODEL_RANGE_MM} either way (negative turns the second side)`, p["distance2"])) ??
    (p["through_all2"] === undefined || typeof p["through_all2"] === "boolean" ? null : badParams(id, "/through_all2", "true or false", p["through_all2"])) ??
    (p["distance2"] !== undefined && p["through_all2"] === true ? badParams(id, "/through_all2", "absent with distance2: give distance2 or through_all2 for the second side, not both", p["through_all2"]) : null) ??
    (symmetric && twoSided(p) ? badParams(id, p["distance2"] !== undefined ? "/distance2" : "/through_all2", "absent for a symmetric extent: Two Sides is for direction positive or negative, not symmetric", p[p["distance2"] !== undefined ? "distance2" : "through_all2"]) : null) ??
    taper("taper") ??
    taper("taper2") ??
    (p["taper2"] !== undefined && p["distance2"] === undefined ? badParams(id, "/taper2", "absent without distance2: `taper2` goes with `distance2` (the second side's taper)", p["taper2"]) : null) ??
    (p["through_all2"] === true && typeof p["taper"] === "number" && p["taper"] !== 0 ? badParams(id, "/taper", TAPER_THROUGH_ALL2, p["taper"]) : null)
  );
}

/** Which way each plane of a split faced as it was tried, for its entry (replay splitBody). */
const facingOf = (tried: Decided | undefined): Decided => (tried?.["facing"] === undefined ? {} : { facing: tried["facing"] });

/** Per body name a step already held, the maker step it recorded for it (so an amend keeps renamed bodies). */
function keptMakers(names: unknown, makers: unknown): Map<string, string> {
  const out = new Map<string, string>();
  if (Array.isArray(names) && Array.isArray(makers)) {
    names.forEach((n, i) => {
      if (typeof n === "string" && typeof makers[i] === "string") out.set(n, makers[i]!);
    });
  }
  return out;
}

/** Every text in a step's values, nested ones included: what an expression of a step nothing describes may be. */
function textsIn(v: unknown): string[] {
  if (typeof v === "string") return [v];
  if (Array.isArray(v)) return v.flatMap(textsIn);
  if (v !== null && typeof v === "object") return Object.values(v).flatMap(textsIn);
  return [];
}

/** What a value refused by `mistyped` must be, with the reason (a number typed with a thousands separator). */
const misreadWords = (m: { readonly field: ExprField; readonly error: string }): string => `a number without a thousands separator (\`${m.field.text}\`: ${m.error})`;

/** An expression a call sent: where, its text, and what it came to. */
interface ExprText {
  readonly pointer: string;
  readonly text: string;
  readonly kind: ExprField["kind"];
  readonly value: number;
}

/** An entry of the call `x` is running with the expression texts in place of the numbers they came to (expressed). A
 *  value the call recorded otherwise is left alone; one it recorded negated (a dimension's value signed as the side it
 *  kept) keeps the text negated, without the `=` a formula may start with. That makes it longer and one level deeper: past
 *  what an expression may be, it is refused, as the design would not open again. */
function withTexts(entry: Entry, x: { readonly command: string; readonly stepId: string | undefined; readonly fields: readonly ExprText[] }, lookup: Lookup): Entry | { readonly error: ErrorBase } {
  const mine = x.stepId === undefined ? entry.kind === "op" && entry.command === x.command : entry.kind === "amend" && entry.stepId === x.stepId;
  if (!mine || !("params" in entry)) return entry;
  const params = entry.params as Record<string, unknown>;
  const put: { pointer: string; value: unknown }[] = [];
  for (const f of x.fields) {
    const v = valueAt(params, f.pointer);
    if (v === f.value) put.push({ pointer: f.pointer, value: f.text });
    else if (typeof v === "number" && f.value !== 0 && v === -f.value) {
      // A preview still holds a definition whole (`w = 10`): it is the expression that is turned over.
      const value = `-(${definition(f.text)?.expression ?? withoutFormulaMarker(f.text)})`, r = evaluateField(value, f.kind, lookup);
      const amend = x.stepId !== undefined;
      if (!r.ok) return { error: badParams(amend ? "amend" : x.command, `${amend ? "/params" : ""}${f.pointer}`, `an expression that evaluates negated too, \`-(…)\`, as the dimension is turned over (${r.error})`, f.text) };
      put.push({ pointer: f.pointer, value });
    }
  }
  if (!put.length) return entry;
  const decided = "decided" in entry && x.command === "sketch.dimension" && put.some((t) => t.pointer === "/value") ? withSignedAngle(entry.decided) : undefined;
  return { ...entry, params: replaceAt(params, put), ...(decided ? { decided: json(decided) } : {}) } as Entry;
}

/** The sketch steps whose value came to another number between two states (sketchRefuses). */
function movedValues(before: ReadonlyMap<string, FoldedStep["params"]>, after: Folded, lookupBefore: Lookup, lookupAfter: Lookup): MovedValue[] {
  const out: MovedValue[] = [];
  for (const step of after.steps) {
    if (!editsSketch(step.command) || after.retracted.has(step.stepId) || !exprFields(step.command, step.params).length) continue;
    const old = before.get(step.stepId);
    const a = old && evaluateStep(step.command, old, lookupBefore), b = evaluateStep(step.command, step.params, lookupAfter);
    const was = a?.ok ? a.params["value"] : null, is = b.ok ? b.params["value"] : null;
    if (was !== is) out.push({ step, was, is });
  }
  return out;
}

/** How many steps' values came to other numbers between two states, the steps that built before and fail now, and those
 *  whose warning is another one now (upstream's `recomputed`, `errors` and `warnings` of parameters.change). */
function rebuiltSteps(before: ReplayState, after: ReplayState, foldedBefore: Folded, foldedAfter: Folded, lookupBefore: Lookup, lookupAfter: Lookup): Rebuilt {
  const was = new Map(foldedBefore.steps.map((s) => [s.stepId, s]));
  let recomputed = 0;
  for (const s of foldedAfter.steps) {
    if (isParameterCommand(s.command) || !exprFields(s.command, s.params, extensionSchema).length) continue;
    const old = was.get(s.stepId);
    const a = old ? evaluateStep(old.command, old.params, lookupBefore, extensionSchema) : null;
    const b = evaluateStep(s.command, s.params, lookupAfter, extensionSchema);
    if (!a || canonical(a.ok ? a.params : a) !== canonical(b.ok ? b.params : b)) recomputed++;
  }
  const status = new Map(before.steps.map((s) => [s.stepId, s.status]));
  const errors = after.steps.filter((s) => s.status === "failed" && status.get(s.stepId) !== "failed" && !isParameterCommand(s.command)).map((s) => ({ feature: s.stepId, error: s.error ?? "failed" }));
  const warning = new Map(before.steps.map((s) => [s.stepId, s.warning ?? null]));
  // A step that fails is in `errors` only.
  const warned = after.steps.filter((s) => s.status === "ok" && (s.warning ?? null) !== (warning.get(s.stepId) ?? null) && !isParameterCommand(s.command)).map((s) => ({ feature: s.stepId, warning: s.warning ?? null }));
  return { recomputed, errors, warned };
}

/** What is wrong with the list of bodies a remove, a move or a mirror names (upstream features_more.rs 1178: `bodies` must
 *  list bodies). */
function bodyListError(id: string, p: Readonly<Record<string, unknown>>): ErrorBase | null {
  const bodies = p["bodies"];
  if (bodies === undefined && featureIds(id, p)) return null;
  if (!Array.isArray(bodies) || !bodies.length) return badParams(id, "/bodies", `a list of 1 to ${MAX_BODY_REFS} body names: \`bodies\` must list bodies`, brief(bodies));
  return (
    (bodies.length <= MAX_BODY_REFS && bodies.every((b) => typeof b === "string" && b.length > 0 && b.length <= MAX_ID_CHARS) ? null : badParams(id, "/bodies", `a list of 1 to ${MAX_BODY_REFS} body names`, brief(bodies))) ??
    (new Set(bodies).size === bodies.length ? null : badParams(id, "/bodies", "each body once", bodies))
  );
}

/** `list` without the entries that repeat an earlier one. */
function eachOnce<T>(list: readonly T[]): T[] {
  return [...new Map(list.map((x) => [canonical(x), x])).values()];
}

/** The names a pattern gives its copies (`body_names`), those left to the pattern apart. */
function givenNames(s: Pick<FoldedStep, "command" | "params">): string[] {
  const names = SOLID_PATTERNS.has(s.command) ? s.params["body_names"] : undefined;
  return Array.isArray(names) ? names.filter((n): n is string => typeof n === "string" && n.trim() !== "") : [];
}

/** What a pattern with `params` records, `decided`, with the grid its names are for (PatternDecision). */
function withNamedGrid(command: SolidPatternCommand, params: Record<string, unknown>, decided: Decided | undefined): Decided | undefined {
  const { grid: _was, ...rest } = (decided ?? {}) as Record<string, unknown>;
  void _was;
  const out = { ...rest, ...(givenNames({ command, params }).length ? { grid: patternGrid(command, params) } : {}) };
  return Object.keys(out).length ? out : undefined;
}

/** `params` without `key`. */
function without(params: Readonly<Record<string, unknown>>, key: string): Record<string, unknown> {
  return Object.fromEntries(Object.entries(params).filter(([k]) => k !== key));
}

/** What is wrong with the names a pattern gives its copies (patternNamesError). */
function patternNamesProblem(id: SolidPatternCommand, p: Readonly<Record<string, unknown>>, anyCount = false): ErrorBase | null {
  const wrong = patternNamesError(id, p, anyCount);
  return wrong && badParams(id, wrong[0], wrong[1], brief(wrong[2]));
}

/** Whether two sketch planes, or a plane and a projection's reference, name the same face at the same placement. */
function samePlace(a: unknown, b: unknown): boolean {
  const x = parseFacePlane(a), y = parseFacePlane(b);
  return x !== null && y !== null && canonical(x) === canonical(y) && canonical(facePlanePath(a) ?? null) === canonical(facePlanePath(b) ?? null);
}

/** What a command's params must be, independent of the document's state (typed calls and amends share it). */
function paramsError(id: KeyedCommand, params: unknown): ErrorBase | null {
  if (isFullRound(id, params)) {
    // Before the keys the command takes: a full round refuses more of upstream's, each in its own words.
    const wrong = fullRoundError(params as Record<string, unknown>);
    return wrong && badParams(id, wrong.pointer, wrong.expected, brief(wrong.value));
  }
  const shape = shapeError(id, params);
  if (shape) return shape;
  const p = params as Record<string, unknown>;
  const listed = featureParamsError(id, p);
  if (listed) return badParams(id, listed[0], listed[1], brief(listed[2]));
  if (isDatumCommand(id) || isAutoCommand(id)) {
    const wrong = isAutoCommand(id) ? autoParamsError(id, p) : datumParamsError(id, p, MODEL_RANGE_MM);
    return wrong && badParams(id, wrong[0], wrong[1], brief(wrong[2]));
  }
  switch (id) {
    case "sketch.redefine":
    case "sketch.create": {
      const plane = p["plane"];
      if (id === "sketch.redefine" && !(typeof p["sketch"] === "string" && p["sketch"].length > 0 && p["sketch"].length <= MAX_ID_CHARS)) return badParams(id, "/sketch", "a sketch: its sketch.create step id or its name", p["sketch"]);
      if (p["flip"] !== undefined && p["flip"] !== true && p["flip"] !== false && p["flip"] !== "x" && p["flip"] !== "y") return badParams(id, "/flip", "true, false, \"x\" or \"y\"", p["flip"]);
      const bad = planeError(id, plane);
      if (bad) return bad;
      // Upstream flip_param: a face already faces outward.
      if (isFacePlane(plane) && p["flip"] !== undefined && p["flip"] !== false) return badParams(id, "/flip", "absent: flip is for origin and explicit planes; a face already faces outward", p["flip"]);
      if (p["project_edges"] !== undefined && typeof p["project_edges"] !== "boolean") return badParams(id, "/project_edges", "true or false", p["project_edges"]);
      return id === "sketch.create" ? optionalString(id, p, "name") : null;
    }
    case "sketch.create3d": return optionalString(id, p, "name");
    case "construct.plane.offset":
    case "construct.plane.at_angle": {
      const bad = planeParamsError(id, p, MODEL_RANGE_MM);
      return bad && badParams(id, ...bad);
    }
    case "sketch.rectangle.two_point": {
      const bad = optionalString(id, p, "sketch") ?? boundedValues(id, p) ?? editParamsError(id, p);
      if (bad) return bad;
      for (const k of ["p0", "p1"] as const) if (!inRangeVec(p[k], 2)) return badParams(id, `/${k}`, `[x, y] in mm within ±${MODEL_RANGE_MM}`, p[k]);
      const [x0, y0] = p["p0"] as [number, number], p1 = p["p1"] as [number, number];
      if (Math.abs(x0 - p1[0]) < MIN_LENGTH_MM || Math.abs(y0 - p1[1]) < MIN_LENGTH_MM) return badParams(id, "/p1", `a corner at least ${MIN_LENGTH_MM} mm from p0 in both x and y`, p1);
      return null;
    }
    case "sketch.line":
    case "sketch.circle.center":
    case "sketch.arc.three_point":
    case "sketch.arc.center_point":
    case "sketch.rectangle.center":
    case "sketch.rectangle.three_point":
    case "sketch.circle.two_point":
    case "sketch.circle.three_point":
    case "sketch.polygon.inscribed":
    case "sketch.polygon.circumscribed":
    case "sketch.polygon.edge":
    case "sketch.spline.fit_point":
    case "sketch.spline.control_point":
    case "sketch.ellipse":
    case "sketch.slot.center_to_center":
    case "sketch.slot.overall":
    case "sketch.slot.center_point":
    case "sketch.line.midpoint":
    case "sketch.arc.tangent":
    case "sketch.point":
    case "sketch.point3d":
    case "sketch.line3d":
    case "sketch.arc3d":
    case "sketch.spline3d":
    case "sketch.spline3d.control_point":
    case "sketch.options":
    case "sketch.constraint.horizontal_vertical":
    case "sketch.constraint.coincident":
    case "sketch.constraint.tangent":
    case "sketch.constraint.equal":
    case "sketch.constraint.parallel":
    case "sketch.constraint.perpendicular":
    case "sketch.constraint.concentric":
    case "sketch.constraint.collinear":
    case "sketch.constraint.curvature":
    case "sketch.constraint.midpoint":
    case "sketch.constraint.fix":
    case "sketch.constraint.symmetry":
    case "sketch.constraint.polygon":
    case "sketch.auto_constrain":
    case "sketch.dimension":
    case "sketch.draw.dimensioned":
    case "sketch.construction":
    case "sketch.toggle_driven":
    case "sketch.delete":
    case "sketch.drag":
    case "sketch.trim":
    case "sketch.trim.path":
    case "sketch.break":
    case "sketch.extend":
    case "sketch.fillet":
    case "sketch.chamfer.equal_distance":
    case "sketch.chamfer.two_distance":
    case "sketch.chamfer.distance_angle":
    case "sketch.rectangle.rounded":
    case "sketch.mirror":
    case "sketch.move":
    case "sketch.project":
    case "sketch.intersect":
    case "sketch.include_3d":
    case "sketch.break_link":
    case "sketch.pattern.rectangular":
    case "sketch.pattern.circular":
    case "sketch.offset":
      return optionalString(id, p, "sketch") ?? boundedValues(id, p) ?? editParamsError(id, p);
    case "sketch.insert_geometry": {
      // Its lists run longer and nest deeper than boundedValues takes: insertGeometryError checks every value.
      const bad = insertGeometryError(p);
      return optionalString(id, p, "sketch") ?? (bad && badParams(id, bad[0], bad[1], brief(bad[2])));
    }
    case "sketch.insert_svg":
    case "sketch.insert_dxf":
      // The file's text is no short id (boundedValues): svgops.ts checks it, and every other key.
      return optionalString(id, p, "sketch") ?? insertDrawingParamsError(id, p) ?? newSketchError(id, p);
    case "sketch.finish":
      return optionalString(id, p, "sketch");
    case "sketch.cancel":
      return null;
    case "sketch.edit":
      return typeof p["sketch"] === "string" && p["sketch"].length > 0 && p["sketch"].length <= MAX_ID_CHARS ? null : badParams(id, "/sketch", "a sketch: its sketch.create step id or its name", p["sketch"]);
    case "solid.extrude":
      return (
        optionalString(id, p, "sketch") ??
        optionalString(id, p, "name") ??
        boundedValues(id, p, false) ??
        (p["profiles"] === undefined || p["profiles"] === "all" || (Array.isArray(p["profiles"]) && p["profiles"].length > 0) ? null : badParams(id, "/profiles", "\"all\", or a non-empty list of profile indices or {curves: [ids]}", p["profiles"])) ??
        pickShapeError(id, p["profiles"]) ??
        repeatedIndex(id, p["profiles"]) ??
        extentParamsError(id, p) ??
        (p["operation"] === "auto" ? badParams(id, "/operation", "new, join, cut or intersect (auto, which picks one from what the profile touches, is not ported)", p["operation"]) : oneOf(id, p, "operation", ["new", "join", "cut", "intersect"])) ??
        (p["targets"] === undefined || (Array.isArray(p["targets"]) && p["targets"].length > 0 && p["targets"].length <= MAX_BODY_REFS && p["targets"].every((t) => typeof t === "string" && t.length > 0 && t.length <= MAX_ID_CHARS) && new Set(p["targets"]).size === p["targets"].length) ? null : badParams(id, "/targets", `a list of 1 to ${MAX_BODY_REFS} body names, each once`, brief(p["targets"]))) ??
        (p["targets"] !== undefined && (p["operation"] ?? "new") === "new" ? badParams(id, "/targets", "absent for a new body (targets are what a join, cut or intersect applies to)", p["targets"]) : null) ??
        (p["name"] !== undefined && !extrudeMayName(p) ? badParams(id, "/name", "absent: a cut, an intersect or a join with targets makes no body to name", p["name"]) : null) ??
        (p["touching"] === "separate" ? badParams(id, "/touching", "one_body: NuoCAD keeps a join's pieces in one body (upstream's separate, which makes each a body of its own, is not ported)", p["touching"]) : oneOf(id, p, "touching", ["one_body"])) ??
        (p["all_bodies_touched"] === undefined || typeof p["all_bodies_touched"] === "boolean" ? null : badParams(id, "/all_bodies_touched", "true or false", p["all_bodies_touched"]))
      );
    case "solid.combine": {
      // The tools' steps may stand in for their names.
      const tools = p["tools"] ?? (featureIds(id, p) ? [] : undefined);
      return (
        (typeof p["target"] === "string" && p["target"].length > 0 && p["target"].length <= MAX_ID_CHARS ? null : badParams(id, "/target", "a body's name", brief(p["target"]))) ??
        (Array.isArray(tools) && (tools.length > 0 || p["tools"] === undefined) && tools.length <= MAX_BODY_REFS && tools.every((t) => typeof t === "string" && t.length > 0 && t.length <= MAX_ID_CHARS) ? null : badParams(id, "/tools", `a list of 1 to ${MAX_BODY_REFS} body names`, brief(tools))) ??
        (new Set(tools as string[]).size === (tools as string[]).length ? null : badParams(id, "/tools", "each body once", tools)) ??
        ((tools as string[]).includes(p["target"] as string) ? badParams(id, "/tools", "bodies other than the target: a body cannot be its own tool", tools) : null) ??
        oneOf(id, p, "operation", ["join", "cut", "intersect"]) ??
        (p["keep_tools"] === undefined || typeof p["keep_tools"] === "boolean" ? null : badParams(id, "/keep_tools", "true or false", p["keep_tools"]))
      );
    }
    case "solid.remove":
      return bodyListError(id, p);
    case "solid.move":
    case "solid.mirror": {
      const wrong = id === "solid.move" ? moveParamsError(p) : mirrorParamsError(p);
      return (
        bodyListError(id, p) ??
        (wrong ? badParams(id, wrong[0], wrong[1], brief(wrong[2])) : null) ??
        optionalString(id, p, "name") ??
        (p["name"] !== undefined && !copiesBody(id, p) ? badParams(id, "/name", id === "solid.move" ? "absent without copy: a moved body keeps its name" : "absent with combine: each body keeps its name", p["name"]) : null)
      );
    }
    case "solid.pattern.rectangular":
    case "solid.pattern.circular": {
      const wrong = solidPatternError(id, p);
      // Its faces and features are read with the rest.
      return (p["faces"] === undefined && p["features"] === undefined ? bodyListError(id, p) : null) ?? (wrong ? badParams(id, wrong[0], wrong[1], brief(wrong[2])) : null) ?? patternNamesProblem(id, p);
    }
    case "solid.emboss":
      return (
        optionalString(id, p, "sketch") ??
        (p["profiles"] === undefined || p["profiles"] === "all" || (Array.isArray(p["profiles"]) && p["profiles"].length > 0) ? null : badParams(id, "/profiles", "\"all\", or a non-empty list of profile indices or {curves: [ids]}", brief(p["profiles"]))) ??
        pickShapeError(id, p["profiles"]) ??
        repeatedIndex(id, p["profiles"]) ??
        boundedValues(id, p, false) ??
        positiveLength(id, p, "depth") ??
        oneOf(id, p, "mode", ["emboss", "deboss"]) ??
        (p["targets"] === undefined || (Array.isArray(p["targets"]) && p["targets"].length > 0 && p["targets"].length <= MAX_BODY_REFS && p["targets"].every((t) => typeof t === "string" && t.length > 0 && t.length <= MAX_ID_CHARS) && new Set(p["targets"]).size === p["targets"].length) ? null : badParams(id, "/targets", `a list of 1 to ${MAX_BODY_REFS} body names, each once`, brief(p["targets"]))) ??
        (p["face"] === undefined || parseFaceRef(p["face"]) ? null : badParams(id, "/face", "a face of a step's body: {step, role} or {step, index} (upstream's point on the face is a pick, which NuoCAD names by reference)", brief(p["face"]))) ??
        (["offset_x", "offset_y"] as const).map((k) => (p[k] === undefined || (typeof p[k] === "number" && Number.isFinite(p[k]) && Math.abs(p[k]) <= MODEL_RANGE_MM) ? null : badParams(id, `/${k}`, `a number in mm within ±${MODEL_RANGE_MM} (this value takes no expression yet)`, p[k]))).find((e) => e) ??
        (p["angle"] === undefined || (typeof p["angle"] === "number" && Number.isFinite(p["angle"]) && Math.abs(p["angle"]) <= MAX_EMBOSS_ANGLE) ? null : badParams(id, "/angle", `a number of degrees within ±${MAX_EMBOSS_ANGLE} (this value takes no expression yet)`, p["angle"]))
      );
    case "solid.engrave": {
      const tool = toolError(p["tool"], MIN_LENGTH_MM, MODEL_RANGE_MM);
      const curves = p["curves"];
      return (
        optionalString(id, p, "sketch") ??
        (curves === undefined || (Array.isArray(curves) && curves.length > 0 && curves.length <= MAX_LIST && curves.every((c) => typeof c === "string" && c.length > 0 && c.length <= MAX_ID_CHARS) && new Set(curves).size === curves.length) ? null : badParams(id, "/curves", `a list of 1 to ${MAX_LIST} curve ids of the sketch, each once`, brief(curves))) ??
        (tool ? badParams(id, tool.pointer, tool.expected, brief(tool.value)) : null) ??
        (p["targets"] === undefined || (Array.isArray(p["targets"]) && p["targets"].length > 0 && p["targets"].length <= MAX_BODY_REFS && p["targets"].every((t) => typeof t === "string" && t.length > 0 && t.length <= MAX_ID_CHARS) && new Set(p["targets"]).size === p["targets"].length) ? null : badParams(id, "/targets", `a list of 1 to ${MAX_BODY_REFS} body names, each once`, brief(p["targets"]))) ??
        (p["face"] === undefined || parseFaceRef(p["face"]) ? null : badParams(id, "/face", "a face of a step's body: {step, role} or {step, index}", brief(p["face"])))
      );
    }
    case "solid.hole": {
      const bounded = boundedValues(id, p, false);
      if (bounded) return bounded;
      const hasPos = p["position"] !== undefined;
      const hasSketch = p["sketch"] !== undefined;
      if (hasPos && hasSketch) return badParams(id, "/sketch", "absent with position: give position or sketch, not both", p["sketch"]);
      if (!hasPos && !hasSketch) return badParams(id, "/position", "a 3D point [x, y, z] on a face, or sketch (with optional points)", undefined);
      if (hasPos && parseVec3Param(p["position"], false) === null) return badParams(id, "/position", "[x, y, z] or {x, y, z} in mm", brief(p["position"]));
      if (hasSketch && !(typeof p["sketch"] === "string" && p["sketch"].length > 0 && p["sketch"].length <= MAX_ID_CHARS)) return badParams(id, "/sketch", "a sketch: its sketch.create step id or its name", brief(p["sketch"]));
      if (p["from_position"] !== undefined && typeof p["from_position"] !== "boolean") return badParams(id, "/from_position", "true or false", p["from_position"]);
      if (p["from_position"] === true) {
        if (hasSketch) return badParams(id, "/from_position", "absent with sketch: from_position is for a free 3D position", p["from_position"]);
        if (p["to"] !== undefined) return badParams(id, "/to", "absent with from_position", brief(p["to"]));
        if (p["direction"] === undefined) return badParams(id, "/direction", "a non-zero [x, y, z]: from_position needs direction", undefined);
      }
      if (p["points"] !== undefined) {
        if (!hasSketch) return badParams(id, "/points", "absent without sketch: points names points of a sketch", brief(p["points"]));
        const pts = p["points"];
        if (!(Array.isArray(pts) && pts.length > 0 && pts.length <= MAX_LIST && pts.every((x) => typeof x === "string" && x.length > 0 && x.length <= MAX_ID_CHARS) && new Set(pts).size === pts.length)) {
          return badParams(id, "/points", `a non-empty list of at most ${MAX_LIST} unique sketch point ids`, brief(pts));
        }
      }
      if (p["flip"] !== undefined && typeof p["flip"] !== "boolean") return badParams(id, "/flip", "true or false", p["flip"]);
      if (p["flip"] === true && !hasSketch) return badParams(id, "/flip", "absent without sketch: flip reverses sketch-point holes", p["flip"]);
      if (p["single"] !== undefined && typeof p["single"] !== "boolean") return badParams(id, "/single", "true or false", p["single"]);
      if (p["single"] === true) {
        if (!hasSketch) return badParams(id, "/single", "absent without sketch: single drills one sketch point as a single-point hole", p["single"]);
        if (p["flip"] === true) return badParams(id, "/flip", "absent with single: a single hole takes one point and no flip", p["flip"]);
        if (p["points"] !== undefined && (!Array.isArray(p["points"]) || p["points"].length !== 1)) return badParams(id, "/points", "a single sketch point [id] when single is true", brief(p["points"]));
      }
      if (p["direction"] !== undefined && parseVec3Param(p["direction"], true) === null) return badParams(id, "/direction", "a non-zero [x, y, z] or {x, y, z}", brief(p["direction"]));
      if (p["depth"] !== undefined && p["to"] !== undefined) return badParams(id, "/to", "absent with depth: give depth or to, not both", brief(p["to"]));
      if (p["depth"] !== undefined) {
        const dErr = positiveLength(id, p, "depth");
        if (dErr) return dErr;
      }
      if (p["to"] !== undefined && parseToObject(p["to"]) === null) return badParams(id, "/to", "a point [x, y, z], {face: {step, role}} or {vertex: {step, role}}", brief(p["to"]));
      if (p["targets"] !== undefined && !(Array.isArray(p["targets"]) && p["targets"].length > 0 && p["targets"].length <= MAX_BODY_REFS && p["targets"].every((t) => typeof t === "string" && t.length > 0 && t.length <= MAX_ID_CHARS) && new Set(p["targets"]).size === p["targets"].length)) {
        return badParams(id, "/targets", `a list of 1 to ${MAX_BODY_REFS} body names, each once`, brief(p["targets"]));
      }
      const sized = resolveHoleSizing(p);
      if (!sized.ok) return badParams(id, sized.pointer, sized.expected, brief(sized.value));
      return null;
    }
    case "solid.fillet":
      if (p["type"] !== undefined && p["type"] !== "constant") return badParams(id, "/type", "constant (the default: edges and one radius) or full_round (three faces); chord, two_distance, variable, spline and curvature are not ported", p["type"]);
      if (p["faces"] !== undefined) return badParams(id, "/faces", "absent: faces are a full round's (type full_round); name the edges to round", p["faces"]);
      return positiveLength(id, p, "radius") ?? (parseFilletEdges(p["edges"]) ? null : badParams(id, "/edges", "a non-empty list of {step, role} or {step, index}, or {all: <step>}", p["edges"]));
    case "solid.chamfer": {
      const long = positiveLength(id, p, "distance") ?? (p["distance2"] === undefined ? null : positiveLength(id, p, "distance2"));
      if (long) return long;
      const size = chamferSize(p);
      if (!size.ok) return badParams(id, size.pointer, size.expected, brief(size.value));
      return parseFilletEdges(p["edges"]) ? null : badParams(id, "/edges", "a non-empty list of {step, role} or {step, index}, or {all: <step>}", p["edges"]);
    }
    case "solid.shell": {
      const long = p["thickness"] === undefined ? null : positiveLength(id, p, "thickness");
      if (long) return long;
      const read = shellOptions(p);
      return read.ok ? boundedValues(id, p, false) : badParams(id, read.pointer, read.expected, brief(read.value));
    }
    case "solid.split_body": {
      const wrong = splitBodyError(p);
      return wrong ? badParams(id, wrong.pointer, wrong.expected, brief(wrong.value)) : boundedValues(id, p, false);
    }
    case "solid.split_piece":
      for (const k of SPLIT_PIECE_KEYS) if (typeof p[k] !== "string" || !p[k].trim()) return badParams(id, `/${k}`, k === "split" ? "the step id of the solid.split_body the body is a piece of" : "the body's name", p[k]);
      return boundedValues(id, p, false);
    case "surface.extrude":
      return (
        optionalString(id, p, "sketch") ??
        optionalString(id, p, "name") ??
        boundedValues(id, p, false) ??
        (p["curves"] === undefined || (Array.isArray(p["curves"]) && p["curves"].length > 0 && p["curves"].length <= MAX_CHAIN_CURVES && p["curves"].every((c) => typeof c === "string")) ? null : badParams(id, "/curves", `a non-empty list of at most ${MAX_CHAIN_CURVES} curve ids`, p["curves"])) ??
        (Array.isArray(p["curves"]) && new Set(p["curves"]).size !== p["curves"].length ? badParams(id, "/curves", "each curve once", p["curves"]) : null) ??
        (p["profiles"] === undefined || p["profiles"] === "all" || (Array.isArray(p["profiles"]) && p["profiles"].length > 0) ? null : badParams(id, "/profiles", "\"all\", or a non-empty list of profile indices or {curves: [ids]}", p["profiles"])) ??
        pickShapeError(id, p["profiles"]) ??
        repeatedIndex(id, p["profiles"]) ??
        positiveLength(id, p, "distance") ??
        oneOf(id, p, "extent", ["distance", "symmetric"]) ??
        oneOf(id, p, "direction", ["positive", "negative"]) ??
        (p["extent"] === "symmetric" && p["direction"] !== undefined ? badParams(id, "/direction", "absent for a symmetric extent (it grows both ways)", p["direction"]) : null)
      );
    case "surface.thicken": {
      const bodies = p["bodies"], t = p["thickness"];
      if (!(Array.isArray(bodies) && bodies.length > 0 && bodies.every((b) => typeof b === "string" && b.length > 0 && b.length <= MAX_ID_CHARS))) return badParams(id, "/bodies", "a list of one surface body name", bodies);
      if (bodies.length > 1) return badParams(id, "/bodies", "one body (thickening several in one step is not ported yet)", `${bodies.length} bodies`);
      if (!(typeof t === "number" && Number.isFinite(t) && Math.abs(t) >= MIN_LENGTH_MM && Math.abs(t) <= MODEL_RANGE_MM)) return badParams(id, "/thickness", `a number in mm, ${MIN_LENGTH_MM} to ${MODEL_RANGE_MM} either way (negative: against the faces' normals), or an expression that comes to one`, t);
      if (p["symmetric"] !== undefined && typeof p["symmetric"] !== "boolean") return badParams(id, "/symmetric", "true or false", p["symmetric"]);
      return solidOpParamsError(id, p);
    }
    case "file.import_body":
      return (
        (typeof p["path"] === "string" && STEP_ASSET.test(p["path"]) ? null : badParams(id, "/path", "a STEP asset of this design, assets/<sha256>.step (the runtime's asset.add names it)", brief(p["path"]))) ??
        (Number.isSafeInteger(p["solid"]) && (p["solid"] as number) >= 1 ? null : badParams(id, "/solid", "a whole number of at least 1: which body of the file, in the kernel's order", p["solid"])) ??
        optionalString(id, p, "name") ??
        oneOf(id, p, "up", ["z", "y"]) ??
        oneOf(id, p, "frame", ["file", "part"]) ??
        (p["frame"] === "part" && p["up"] !== undefined && p["up"] !== "z" ? badParams(id, "/up", "absent with frame: part (a body in its part's frame is turned by its component's placement)", p["up"]) : null) ??
        (p["complex_unit_factors"] === undefined || typeof p["complex_unit_factors"] === "boolean" ? null : badParams(id, "/complex_unit_factors", "true or false", p["complex_unit_factors"]))
      );
    case "mesh.convert":
      return (
        (typeof p["body"] === "string" && p["body"] ? null : badParams(id, "/body", "the name of a mesh body", p["body"])) ??
        (p["tolerance"] === undefined || (typeof p["tolerance"] === "number" && Number.isFinite(p["tolerance"]) && p["tolerance"] > 0 && p["tolerance"] <= 10) ? null : badParams(id, "/tolerance", "a length above 0 and at most 10 mm (default 0.05)", p["tolerance"])) ??
        (p["method"] === undefined || p["method"] === "standard" ? null : badParams(id, "/method", "standard: the faceted solid (reconstruct, which fits planes, cylinders, cones, spheres and tori, is not ported)", p["method"])) ??
        (p["repair"] === undefined || p["repair"] === false ? null : badParams(id, "/repair", "false: repair is not ported (import the mesh again with a larger gap to close it)", p["repair"]))
      );
    case "file.import_mesh":
      return (
        (typeof p["path"] === "string" && MESH_ASSET.test(p["path"]) ? null : badParams(id, "/path", "a mesh asset of this design, assets/<sha256>.stl, .obj, .ply, .3mf, .gltf or .glb (the runtime's asset.add names it)", brief(p["path"]))) ??
        (Number.isSafeInteger(p["mesh"]) && (p["mesh"] as number) >= 1 ? null : badParams(id, "/mesh", "a whole number of at least 1: which mesh of the file, in its order", p["mesh"])) ??
        (typeof p["gap"] === "number" && Number.isFinite(p["gap"]) && p["gap"] >= 0 && p["gap"] <= MAX_MESH_GAP ? null : badParams(id, "/gap", `0 to ${MAX_MESH_GAP} mm: points closer than this become one vertex`, p["gap"])) ??
        optionalString(id, p, "name") ??
        oneOf(id, p, "units", Object.keys(MESH_UNITS)) ??
        oneOf(id, p, "up", ["z", "y"])
      );
    case "surface.stitch":
    case "surface.unstitch":
    case "surface.reverse_normal":
    case "surface.fair":
    case "surface.match":
    case "surface.offset":
    case "surface.patch": {
      const bad = surfaceToolParamsError(id, p, { maxBodies: MAX_BODY_REFS, maxId: MAX_ID_CHARS, range: MODEL_RANGE_MM });
      if (bad) return badParams(id, bad[0], bad[1], brief(bad[2]));
      return id === "surface.patch" ? (p["profiles"] === undefined || p["profiles"] === "all" || (Array.isArray(p["profiles"]) && p["profiles"].length > 0) ? null : badParams(id, "/profiles", "\"all\", or a non-empty list of profile indices or {curves: [ids]}", brief(p["profiles"]))) ?? pickShapeError(id, p["profiles"]) ?? repeatedIndex(id, p["profiles"]) : null;
    }
    case "surface.trim":
    case "surface.untrim":
    case "surface.extend": {
      const bad = surfaceEditParamsError(id, p, { maxId: MAX_ID_CHARS, range: MODEL_RANGE_MM });
      return bad ? badParams(id, bad[0], bad[1], brief(bad[2])) : null;
    }
    case "surface.ruled":
    case "surface.blend":
    case "surface.boundary":
    case "surface.fillet":
    case "surface.chamfer": {
      const bad = surfaceShapeParamsError(id, p, { maxId: MAX_ID_CHARS, range: MODEL_RANGE_MM });
      return bad ? badParams(id, bad[0], bad[1], brief(bad[2])) : null;
    }
    case "solid.revolve":
    case "surface.revolve": {
      // The sketch's picks as an extrude's (solid) or a surface extrude's (surface), then the axis, angles and To Object.
      const picked =
        optionalString(id, p, "sketch") ??
        optionalString(id, p, "name") ??
        (p["profiles"] === undefined || p["profiles"] === "all" || (Array.isArray(p["profiles"]) && p["profiles"].length > 0) ? null : badParams(id, "/profiles", "\"all\", or a non-empty list of profile indices or {curves: [ids]}", brief(p["profiles"]))) ??
        pickShapeError(id, p["profiles"]) ??
        repeatedIndex(id, p["profiles"]) ??
        (id === "surface.revolve" && p["curves"] !== undefined && !(Array.isArray(p["curves"]) && p["curves"].length > 0 && p["curves"].length <= MAX_CHAIN_CURVES && p["curves"].every((c) => typeof c === "string")) ? badParams(id, "/curves", `a non-empty list of at most ${MAX_CHAIN_CURVES} curve ids`, brief(p["curves"])) : null) ??
        (Array.isArray(p["curves"]) && new Set(p["curves"]).size !== p["curves"].length ? badParams(id, "/curves", "each curve once", brief(p["curves"])) : null);
      if (picked) return picked;
      const bad = revolveParamsError(id, p);
      if (bad) return badParams(id, bad[0], bad[1], brief(bad[2]));
      if (id === "surface.revolve") return null;
      return (
        (p["targets"] === undefined || (Array.isArray(p["targets"]) && p["targets"].length > 0 && p["targets"].length <= MAX_BODY_REFS && p["targets"].every((t) => typeof t === "string" && t.length > 0 && t.length <= MAX_ID_CHARS) && new Set(p["targets"]).size === p["targets"].length) ? null : badParams(id, "/targets", `a list of 1 to ${MAX_BODY_REFS} body names, each once`, brief(p["targets"]))) ??
        (p["targets"] !== undefined && (p["operation"] ?? "new") === "new" ? badParams(id, "/targets", "absent for a new body (targets are what a join, cut or intersect applies to)", p["targets"]) : null) ??
        (p["name"] !== undefined && !extrudeMayName(p) ? badParams(id, "/name", "absent: a cut, an intersect or a join with targets makes no body to name", p["name"]) : null) ??
        (p["touching"] === "separate" ? badParams(id, "/touching", "one_body: NuoCAD keeps a join's pieces in one body (upstream's separate, which makes each a body of its own, is not ported)", p["touching"]) : oneOf(id, p, "touching", ["one_body"]))
      );
    }
    case "surface.sweep":
    case "solid.loft":
    case "surface.loft": {
      // A sweep's picks as a revolve's, then its path and how the profile rides it; a loft's sections.
      const sweep = SWEEPS.has(id);
      const picked =
        optionalString(id, p, "name") ??
        (sweep ? (optionalString(id, p, "sketch") ?? (p["sketch"] === undefined ? badParams(id, "/sketch", "the sketch.create step id of the profile's sketch", undefined) : null)) : null) ??
        (sweep && !(p["profiles"] === undefined || p["profiles"] === "all" || (Array.isArray(p["profiles"]) && p["profiles"].length > 0)) ? badParams(id, "/profiles", "\"all\", or a non-empty list of profile indices or {curves: [ids]}", brief(p["profiles"])) : null) ??
        (sweep ? (pickShapeError(id, p["profiles"]) ?? repeatedIndex(id, p["profiles"])) : null) ??
        (id === "surface.sweep" && p["curves"] !== undefined && !(Array.isArray(p["curves"]) && p["curves"].length > 0 && p["curves"].length <= MAX_CHAIN_CURVES && p["curves"].every((c) => typeof c === "string")) ? badParams(id, "/curves", `a non-empty list of at most ${MAX_CHAIN_CURVES} curve ids`, brief(p["curves"])) : null) ??
        (Array.isArray(p["curves"]) && new Set(p["curves"]).size !== p["curves"].length ? badParams(id, "/curves", "each curve once", brief(p["curves"])) : null);
      if (picked) return picked;
      if (!sweep) {
        const sections = Array.isArray(p["sections"]) ? p["sections"] : [];
        for (const [i, s] of sections.entries()) {
          const profiles = s !== null && typeof s === "object" ? (s as Record<string, unknown>)["profiles"] : undefined;
          const shape = pickShapeError(id, profiles) ?? repeatedIndex(id, profiles);
          if (shape) return badParams(id, `/sections/${i}${shape.context?.["pointer"] ?? "/profiles"}`, "a profile index (0, 1, …), {curves: [curve ids]} or {point: [x, y]}", brief(profiles));
        }
      }
      const bad = sweep ? sweepParamsError(id as "solid.sweep" | "surface.sweep", p) : loftParamsError(id as "solid.loft" | "surface.loft", p);
      if (bad) return badParams(id, bad[0], bad[1], brief(bad[2]));
      if (id.startsWith("surface.")) return null;
      return (
        (p["targets"] === undefined || (Array.isArray(p["targets"]) && p["targets"].length > 0 && p["targets"].length <= MAX_BODY_REFS && p["targets"].every((t) => typeof t === "string" && t.length > 0 && t.length <= MAX_ID_CHARS) && new Set(p["targets"]).size === p["targets"].length) ? null : badParams(id, "/targets", `a list of 1 to ${MAX_BODY_REFS} body names, each once`, brief(p["targets"]))) ??
        (p["targets"] !== undefined && (p["operation"] ?? "new") === "new" ? badParams(id, "/targets", "absent for a new body (targets are what a join, cut or intersect applies to)", p["targets"]) : null) ??
        (p["name"] !== undefined && !extrudeMayName(p) ? badParams(id, "/name", "absent: a cut, an intersect or a join with targets makes no body to name", p["name"]) : null) ??
        (p["touching"] === "separate" ? badParams(id, "/touching", "one_body: NuoCAD keeps a join's pieces in one body (upstream's separate, which makes each a body of its own, is not ported)", p["touching"]) : oneOf(id, p, "touching", ["one_body"]))
      );
    }
    case "solid.pipe": {
      const path = p["path"];
      return (
        (typeof p["path_sketch"] === "string" && p["path_sketch"].length > 0 && p["path_sketch"].length <= MAX_ID_CHARS ? null : badParams(id, "/path_sketch", "a sketch: its sketch.create step id or its name", brief(p["path_sketch"]))) ??
        (Array.isArray(path) && path.every((c) => typeof c === "string" && c.length > 0 && c.length <= MAX_ID_CHARS) ? null : path !== null && typeof path === "object" ? badParams(id, "/path", "the path's curves must all be in `path_sketch`: curve ids, in order", brief(path)) : badParams(id, "/path", "`path` must list curve ids", brief(path))) ??
        ((path as unknown[]).length >= 1 && (path as unknown[]).length <= MAX_PATH_CURVES ? null : badParams(id, "/path", `the path needs 1…${MAX_PATH_CURVES} curves`, brief(path))) ??
        (new Set(path as string[]).size === (path as string[]).length ? null : badParams(id, "/path", "each curve once", brief(path))) ??
        (typeof p["diameter"] === "number" && Number.isFinite(p["diameter"]) && p["diameter"] / 2 > MIN_LENGTH_MM && p["diameter"] <= MODEL_RANGE_MM ? null : badParams(id, "/diameter", `the outside diameter: a number in mm above ${2 * MIN_LENGTH_MM}, at most ${MODEL_RANGE_MM} (pipe diameter must be positive; expressions are not ported yet)`, p["diameter"])) ??
        (p["wall"] === undefined || (typeof p["wall"] === "number" && Number.isFinite(p["wall"]) && p["wall"] > 0 && typeof p["diameter"] === "number" && p["wall"] < p["diameter"] / 2) ? null : badParams(id, "/wall", "the wall must be thinner than the radius: a thickness in mm above 0 and below half the diameter (absent: a solid pipe)", p["wall"])) ??
        solidOpParamsError(id, p)
      );
    }
    case "solid.coil": {
      const wrong = coilParamsError(p);
      return boundedValues(id, p, false) ?? optionalString(id, p, "sketch") ?? profilesError(id, p) ?? (wrong ? badParams(id, wrong[0], wrong[1], brief(wrong[2])) : solidOpParamsError(id, p));
    }
    case "solid.rib":
    case "solid.web": {
      const wrong = ribParamsError(id, p);
      return boundedValues(id, p, false) ?? optionalString(id, p, "sketch") ?? (wrong ? badParams(id, wrong[0], wrong[1], brief(wrong[2])) : optionalString(id, p, "name"));
    }
    case "solid.box":
    case "solid.cylinder":
    case "solid.sphere":
    case "solid.torus": {
      const wrong = primitiveParamsError(id, p);
      return (
        boundedValues(id, p, false) ??
        (wrong ? badParams(id, wrong[0], wrong[1], brief(wrong[2])) : solidOpParamsError(id, p)) ??
        (p["touching"] === "separate" ? badParams(id, "/touching", "one_body: NuoCAD keeps a join's pieces in one body (upstream's separate, which makes each a body of its own, is not ported)", p["touching"]) : oneOf(id, p, "touching", ["one_body"]))
      );
    }
    case "solid.thread": {
      if (!parseFaceRef(p["face"])) return badParams(id, "/face", "the round wall the thread runs on: {step, role} (or {step, index})", brief(p["face"]));
      const wrong = threadParamsError(p);
      return boundedValues(id, p, false) ?? (wrong ? badParams(id, wrong[0], wrong[1], brief(wrong[2])) : null);
    }
    case "solid.sweep": {
      const raw = p["path"];
      const path = typeof raw === "string" ? [raw] : raw;
      const entryOk = (e: unknown) => (typeof e === "string" && e.length > 0 && e.length <= MAX_ID_CHARS) || (typeof e === "object" && e !== null && !Array.isArray(e) && Object.keys(e).every((k) => k === "sketch" || k === "curve") && typeof (e as Record<string, unknown>)["sketch"] === "string" && ((e as Record<string, unknown>)["sketch"] as string).length > 0 && ((e as Record<string, unknown>)["sketch"] as string).length <= MAX_ID_CHARS && typeof (e as Record<string, unknown>)["curve"] === "string" && ((e as Record<string, unknown>)["curve"] as string).length > 0 && ((e as Record<string, unknown>)["curve"] as string).length <= MAX_ID_CHARS);
      const keyOf = (e: unknown) => (typeof e === "string" ? `\u0000${e}` : canonical(e));
      const orient = p["orientation"] === undefined ? null : sweepOrientationParam(p["orientation"]);
      const orientErr = typeof orient === "string" && orient !== "perpendicular" && orient !== "parallel" ? badParams(id, "/orientation", orient, brief(p["orientation"])) : null;
      return (
        optionalString(id, p, "sketch") ??
        profilesError(id, p) ??
        (typeof p["path_sketch"] === "string" && p["path_sketch"].length > 0 && p["path_sketch"].length <= MAX_ID_CHARS ? null : badParams(id, "/path_sketch", "a sketch: its sketch.create step id or its name", brief(p["path_sketch"]))) ??
        (Array.isArray(path) ? null : badParams(id, "/path", "`path` must list curve ids", brief(raw))) ??
        ((path as unknown[]).every(entryOk) ? null : badParams(id, `/path/${(path as unknown[]).findIndex((e) => !entryOk(e))}`, "each `path` entry must be a curve id or {sketch, curve}", brief((path as unknown[]).find((e) => !entryOk(e))))) ??
        ((path as unknown[]).length >= 1 && (path as unknown[]).length <= MAX_PATH_CURVES ? null : badParams(id, "/path", `the path needs 1…${MAX_PATH_CURVES} curves`, brief(raw))) ??
        (new Set((path as unknown[]).map(keyOf)).size === (path as unknown[]).length ? null : badParams(id, "/path", "each curve once", brief(raw))) ??
        orientErr ??
        (p["twist"] === undefined || (typeof p["twist"] === "number" && Math.abs(p["twist"]) <= MAX_TWIST_DEG) ? null : badParams(id, "/twist", `the angle the profile turns about the path over its length: within four turns (${-MAX_TWIST_DEG} to ${MAX_TWIST_DEG} deg), or an expression`, brief(p["twist"]))) ??
        solidOpParamsError(id, p)
      );
    }
    case "inspect.measure":
      // Upstream read_limit and read_offset (711a833fe1): whole numbers, limit at least 1; null is absent there, refused here
      // as every NuoCAD key refuses null.
      return (
        optionalString(id, p, "body") ??
        (p["count_only"] === undefined || typeof p["count_only"] === "boolean" ? null : badParams(id, "/count_only", "true or false", p["count_only"])) ??
        (p["limit"] === undefined || (Number.isSafeInteger(p["limit"]) && (p["limit"] as number) >= 1) ? null : badParams(id, "/limit", "a whole number of at least 1", p["limit"])) ??
        (p["offset"] === undefined || (Number.isSafeInteger(p["offset"]) && (p["offset"] as number) >= 0) ? null : badParams(id, "/offset", "a whole number of at least 0", p["offset"]))
      );
    case "sketch.export_dxf":
      return null; // dxfops.ts checks its params
    case "sketch.inspect":
    case "sketch.solve":
      return optionalString(id, p, "sketch");
    case "edit.undo":
    case "edit.redo":
      return null;
    case "canvas.insert":
    case "canvas.edit":
    case "canvas.frame_sketch":
    case "canvas.calibrate":
    case "canvas.straighten":
    case "canvas.delete":
    case "canvas.to_sketch":
    case "canvas.decal":
      return canvasParamsError(id, p);
    case "selection.delete":
      return selectionDeleteError(p);
    case "document.metadata.set":
    case "document.metadata.remove":
      return metadataParamsError(id, p);
    case "parameters.add":
    case "parameters.change":
    case "parameters.rename":
    case "parameters.delete":
    case "parameters.favorite":
    case "parameters.move":
    case "parameters.comment":
    case "parameters.group.create":
    case "parameters.group.rename":
    case "parameters.group.delete":
    case "parameters.group.assign":
    case "parameters.name_driven":
    case "parameters.import":
      // Upstream's handlers read the rest (parameters.ts applyParameterCall), with their words.
      return null;
    case "requirement.clearance":
    case "requirement.no_overlap":
    case "requirement.rationale":
      return validate(id, REQUIREMENT_PARAMS[id], p);
    case "inspect.section":
    case "inspect.section.save":
    case "inspect.section.show":
    case "inspect.section.rename":
    case "inspect.section.delete":
      return validate(id, SECTION_PARAMS[id], p);
    case "assembly.intended_contact.add":
    case "assembly.intended_contact.remove":
      return validate(id, CONTACT_PARAMS[id], p);
    case "appearance.assign":
    case "appearance.paste":
    case "appearance.replace":
      return validate(id, APPEARANCE_PARAMS[id], p);
    case "material.create":
    case "material.edit":
    case "material.delete":
    case "material.assign":
    case "body.mass":
    case "component.physical_override":
      return validate(id, MATERIAL_PARAMS[id], p);
    case "component.create":
    case "component.activate":
    case "component.activate.parent":
    case "component.rename":
    case "component.delete":
    case "component.from_bodies":
    case "component.move_features":
    case "component.move_bodies":
    case "component.metadata.set":
      return componentParamsError(id, p);
    case "occurrence.copy":
    case "occurrence.move":
    case "occurrence.ground":
    case "occurrence.reparent":
    case "component.paste_new":
    case "component.mirror":
    case "component.mirror.body":
      return occurrenceParamsError(id, p);
  }
}

/** A canvas command's refusal with upstream's reason (sketch_canvas.rs `bad`): a locked or anchored canvas, points that
 *  coincide, an image off the open sketch's plane. */
function canvasRefused(id: string, reason: string): ErrorBase {
  return { code: "BadParams", what: `${id}: ${reason}`, recovery: "change the request (get_state lists the canvases); nothing was changed", sideEffects: "none", context: { id, reason } };
}

/** A profile pick that is neither an index (0, 1, …), exactly {curves: [ids]} nor exactly {point: [x, y]} (upstream
 *  #5023 reads picks with the params; another key would be stored in the log as sent). */
function pickShapeError(id: string, profiles: unknown): ErrorBase | null {
  if (!Array.isArray(profiles)) return null;
  const only = (x: unknown, key: string) => x !== null && typeof x === "object" && !Array.isArray(x) && Object.keys(x).length === 1 && key in x;
  const curvesOnly = (x: unknown) => only(x, "curves") && isCurvesPick(x) && (x as { curves: unknown[] }).curves.length > 0;
  const pointOnly = (x: unknown) => only(x, "point") && pointPick(x) !== null;
  const i = profiles.findIndex((x) => !((Number.isInteger(x) && (x as number) >= 0) || curvesOnly(x) || pointOnly(x)));
  return i < 0 ? null : badParams(id, `/profiles/${i}`, "a profile index (0, 1, …), {curves: [curve ids]} or {point: [x, y]}", profiles[i]);
}

/** A profile index listed twice (upstream #5023: refused while the params are read, not built once per copy). */
function repeatedIndex(id: string, profiles: unknown): ErrorBase | null {
  if (!Array.isArray(profiles)) return null;
  const i = profiles.findIndex((x, k) => Number.isInteger(x) && profiles.indexOf(x) !== k);
  return i < 0 ? null : badParams(id, `/profiles/${i}`, `each profile index once (profile ${String(profiles[i])} is listed twice)`, profiles[i]);
}

/** What is wrong with a loaded op's params (or an amended step's, merged) by the checks its live call runs that need no
 *  document: paramsError's keys, ranges, list and id bounds, and a fillet's reference count. A log from a file can then
 *  hand replay nothing a call could not, and anything a call could, so a saved design always opens again. */
export function loadedParamsError(id: string, params: Record<string, unknown>, sent?: Record<string, unknown>): string | null {
  const ext = isExtensionCommand(id) ? REGISTRY.get(id) : undefined;
  // Values holding expressions come to their numbers only against the design's parameters, which replay folds from the
  // whole log: here a text in a number's place is checked for its length, and replay checks the numbers it comes to
  // (Replayer.valueCheck), failing the step as it would fail a later change of a parameter.
  const texts = exprFields(id, params, extensionSchema);
  const long = overlong(texts);
  if (long) return `${id}: ${long.pointer} must be an expression of at most ${MAX_EXPRESSION_BYTES} bytes`;
  if (ext?.build) return texts.length ? null : (validate(id, ext.params, params)?.what ?? null);
  if (!(id in KEYS)) return null;
  if (isAutoCommand(id)) return `${id}: a step names the command it was built with (${id}.*)`;
  if (sent && isParameterCommand(id)) return `amend: ${id} changed the design's parameters, which an amend does not change`;
  // A property step is never amended (amend refuses it: change the properties with another call), so no file holds one.
  if (sent && isMetadataCommand(id)) return `amend: ${id} changed design properties, which an amend does not change`;
  if (sent && isContactCommand(id)) return `amend: ${id} saved or removed an intended contact, which an amend does not change`;
  if (sent && isSectionStep(id)) return `amend: ${id} changed the saved Section Analyses, which an amend does not change`;
  if (sent && isAppearanceStep(id)) return `amend: ${id} gave or replaced looks, which an amend does not change`;
  if (sent && isMaterialStep(id)) return `amend: ${id} changed the design's materials, which an amend does not change`;
  if (sent && NON_AMENDABLE_COMPONENT_COMMANDS.has(id)) {
    return `amend: ${id} cannot be amended`;
  }
  if (sent && id === "component.create") {
    // `parent`, `transform` and `grounded` are its first placement's, which occurrence.reparent, .move and .ground amend.
    if ("activate" in sent) return "amend: component.create activate is session state and cannot be amended";
    if ("bom_quantity" in sent || "virtual" in sent) return "amend: component.create bom_quantity and virtual are changed with component.metadata.set";
    if ("name" in sent && (sent["name"] === null || (typeof sent["name"] === "string" && !sent["name"].trim()))) return "amend: component.create name cannot be cleared";
  }
  if (sent && id === "component.rename") {
    if ("component" in sent) return "amend: component.rename target cannot be amended";
    if ("name" in sent && (sent["name"] === null || (typeof sent["name"] === "string" && !sent["name"].trim()))) return "amend: component.rename name cannot be cleared";
  }
  // An amend's keys as sent, as amendError checks them before merging (a key set to null is checked too).
  const allowed: readonly string[] = KEYS[id as KeyedCommand];
  const unknown = sent && Object.keys(sent).find((k) => !allowed.includes(k));
  if (unknown !== undefined) return `amend: ${id} takes ${allowed.join(", ")}, not ${unknown}`;
  // canvas.to_sketch records the sketch it made beside the keys a call sends (traceCanvas).
  if (id === "canvas.to_sketch") {
    const { sketch, ...sent } = params;
    if (!(typeof sketch === "string" && sketch.length > 0 && sketch.length <= MAX_ID_CHARS)) return "canvas.to_sketch: its step records `sketch`, the sketch it adds to";
    params = sent;
  }
  if (texts.length) return null;
  // A pattern's names were counted against its copies when they were given: a parameter may have changed how many it has.
  const bad = isSolidPattern(id) ? (paramsError(id, without(params, "body_names")) ?? patternNamesProblem(id, params, true)) : paramsError(id as KeyedCommand, params);
  if (bad) return bad.what;
  const refs = EDGE_BLENDS.has(id) ? parseFilletEdges(params["edges"])?.refs.length ?? 0 : 0;
  return refs > MAX_FILLET_REFS ? `${id}: at most ${MAX_FILLET_REFS} references, not ${refs}` : null;
}

/** Agent input stays bounded: every number finite and within the modelling range, every string a short id, every
 *  list at most MAX_LIST long, nesting shallow. The evaluator checks what the values mean. `snaps`: the params may hold
 *  points, so an "on:" string is a point snapped onto a curve whose coordinates are bounded too (a body name is not). */
function boundedValues(id: string, params: Record<string, unknown>, snaps = true): ErrorBase | null {
  const walk = (v: unknown, path: string, depth: number): ErrorBase | null => {
    if (typeof v === "number") return Number.isFinite(v) && Math.abs(v) <= MODEL_RANGE_MM ? null : badParams(id, path, `a finite number within ±${MODEL_RANGE_MM}`, v);
    if (typeof v === "string") {
      if (!(v.length > 0 && v.length <= MAX_ID_CHARS)) return badParams(id, path, `a non-empty string of at most ${MAX_ID_CHARS} characters`, brief(v));
      // A point snapped onto a curve carries its coordinates in the string: "on:<curve>:x,y".
      const xy = snaps && (v.startsWith("on:") || v.startsWith("x:")) ? v.slice(v.lastIndexOf(":") + 1).split(",").map(Number) : [];
      return xy.every((x) => Number.isFinite(x) && Math.abs(x) <= MODEL_RANGE_MM) ? null : badParams(id, path, `"on:<curve>:x,y" or "x:<a>+<b>:x,y" with x and y within ±${MODEL_RANGE_MM}`, brief(v));
    }
    if (typeof v === "boolean" || v === null || v === undefined) return null;
    if (depth > 3) return badParams(id, path, "a flatter value", "(nested too deep)");
    if (Array.isArray(v)) {
      if (v.length > MAX_LIST) return badParams(id, path, `at most ${MAX_LIST} items`, `${v.length} items`);
      for (let i = 0; i < v.length; i++) {
        const bad = walk(v[i], `${path}/${i}`, depth + 1);
        if (bad) return bad;
      }
      return null;
    }
    if (typeof v === "object") {
      // Keys are bounded like ids and lists: an object is stored in the log and hashed on every replay as sent.
      const keys = Object.keys(v);
      if (keys.length > MAX_LIST) return badParams(id, path, `at most ${MAX_LIST} keys`, `${keys.length} keys`);
      const long = keys.find((k) => k.length > MAX_ID_CHARS);
      if (long !== undefined) return badParams(id, `${path}/${brief(long)}`, `a key of at most ${MAX_ID_CHARS} characters`, `${long.length} characters`);
      for (const [k, x] of Object.entries(v)) {
        const bad = walk(x, `${path}/${brief(k)}`, depth + 1);
        if (bad) return bad;
      }
      return null;
    }
    return badParams(id, path, "JSON values", typeof v);
  };
  for (const [k, v] of Object.entries(params)) {
    const bad = walk(v, `/${k}`, 0);
    if (bad) return bad;
  }
  return null;
}

/** The shape of a sweep's or a coil's `profiles`. */
function profilesError(id: string, p: Record<string, unknown>): ErrorBase | null {
  return (
    (p["profiles"] === undefined || p["profiles"] === "all" || (Array.isArray(p["profiles"]) && p["profiles"].length > 0) ? null : badParams(id, "/profiles", "\"all\", or a non-empty list of profile indices or {curves: [ids]}", brief(p["profiles"]))) ??
    pickShapeError(id, p["profiles"]) ??
    repeatedIndex(id, p["profiles"])
  );
}

/** Shared operation/targets/name validation for solid builders (`solid.pipe`, `solid.sweep`, `solid.coil`, the basic solids, `surface.thicken`). */
function solidOpParamsError(id: string, p: Record<string, unknown>): ErrorBase | null {
  return (
    oneOf(id, p, "operation", ["new", "join", "cut", "intersect"]) ??
    (p["targets"] === undefined || (Array.isArray(p["targets"]) && p["targets"].length > 0 && p["targets"].length <= MAX_BODY_REFS && p["targets"].every((t) => typeof t === "string" && t.length > 0 && t.length <= MAX_ID_CHARS) && new Set(p["targets"]).size === p["targets"].length) ? null : badParams(id, "/targets", `a list of 1 to ${MAX_BODY_REFS} body names, each once`, brief(p["targets"]))) ??
    (p["targets"] !== undefined && (p["operation"] ?? "new") === "new" ? badParams(id, "/targets", "absent for a new body (targets are what a join, cut or intersect applies to)", p["targets"]) : null) ??
    optionalString(id, p, "name") ??
    (p["name"] !== undefined && !extrudeMayName(p) ? badParams(id, "/name", "absent: a cut, an intersect or a join with targets makes no body to name", p["name"]) : null)
  );
}

/** The required keys and value kinds of the sketch edits; what the ids name is the evaluator's to check. */
function editParamsError(id: SketchEditCommand, p: Record<string, unknown>): ErrorBase | null {
  const point = (k: string) => (inRangeVec(p[k], 2) || typeof p[k] === "string" ? null : badParams(id, `/${k}`, "[x, y] in mm, a point id like \"l1.end\", \"mid:<line>\" or \"on:<curve>:x,y\"", p[k]));
  const ref = (k: string) => (typeof p[k] === "string" ? null : badParams(id, `/${k}`, "a sketch entity id", p[k]));
  /** A sketch entity id, or model geometry the step projects first (links.ts OPERAND_KEYS). */
  const MODEL = "{edge: {step, role}}, {vertex: {step, role}} or {axis: \"X\" | \"Y\" | \"Z\"}";
  const operand = (k: string) => (typeof p[k] === "string" || isModelOperand(p[k]) ? null : badParams(id, `/${k}`, `a sketch entity id, or model geometry: ${MODEL}`, p[k]));
  const ids = (k: string) => (Array.isArray(p[k]) && p[k].length > 0 && p[k].every((x) => typeof x === "string") ? null : badParams(id, `/${k}`, "a non-empty list of sketch entity ids", p[k]));
  const flag = (k: string) => (p[k] === undefined || typeof p[k] === "boolean" ? null : badParams(id, `/${k}`, "true or false", p[k]));
  const flags = (...ks: string[]) => ks.map(flag).find(Boolean) ?? null;
  const vec = (k: string) => (inRangeVec(p[k], 2) ? null : badParams(id, `/${k}`, `[x, y] in mm within ±${MODEL_RANGE_MM}`, p[k]));
  const vec3 = (k: string) => (inRangeVec(p[k], 3) ? null : badParams(id, `/${k}`, `a point [x, y, z] in mm within ±${MODEL_RANGE_MM}`, p[k]));
  const sides = () => (p["sides"] === undefined || (typeof p["sides"] === "number" && Number.isInteger(p["sides"]) && p["sides"] >= 3 && p["sides"] <= MAX_POLYGON_SIDES) ? null : badParams(id, "/sides", `an integer from 3 to ${MAX_POLYGON_SIDES}`, p["sides"]));
  const length = (k: string) => (typeof p[k] === "number" && p[k] >= MIN_LENGTH_MM && p[k] <= MODEL_RANGE_MM ? null : badParams(id, `/${k}`, `a length from ${MIN_LENGTH_MM} to ${MODEL_RANGE_MM} mm (this value takes no expression yet)`, p[k]));
  /** A corner: `point`, `a` and `b`, or `points`, one of the three. */
  const corners = () => {
    const given = ["point", "points", "a"].filter((k) => p[k] !== undefined);
    if (given.length !== 1 || (p["a"] === undefined) !== (p["b"] === undefined)) return badParams(id, "/point", "a corner: point, a and b (two lines), or points: [corners], one of them", p["point"]);
    if (p["points"] !== undefined && !(Array.isArray(p["points"]) && p["points"].length > 0)) return badParams(id, "/points", "a non-empty list of corners: point ids, {point} or {a, b}", p["points"]);
    return p["point"] !== undefined ? ref("point") : p["a"] !== undefined ? ref("a") ?? ref("b") : null;
  };
  // The unknown-key check has let it through only for the constraints that take it.
  const refusing = id.startsWith("sketch.constraint.") ? oneOf(id, p, "if_redundant", ["refuse"]) : null;
  if (refusing) return refusing;
  switch (id) {
    case "sketch.rectangle.two_point": return flags("construction", "connect");
    case "sketch.line": {
      const pts = p["points"];
      if (!Array.isArray(pts) || pts.length < 2) return badParams(id, "/points", "a list of 2 or more points", pts);
      const badPoint = pts.findIndex((x) => !(inRangeVec(x, 2) || typeof x === "string"));
      if (badPoint >= 0) return badParams(id, `/points/${badPoint}`, "[x, y] in mm or a point id", pts[badPoint]);
      return flags("closed", "construction", "infer", "connect");
    }
    case "sketch.circle.center": {
      const r = p["radius"] ?? p["diameter"];
      if (p["radius"] !== undefined && p["diameter"] !== undefined) return badParams(id, "/diameter", "absent when radius is given", p["diameter"]);
      if (!(typeof r === "number" && r >= MIN_LENGTH_MM)) return badParams(id, p["radius"] !== undefined ? "/radius" : "/diameter", `a length of at least ${MIN_LENGTH_MM} mm`, r);
      return point("center") ?? (p["through"] !== undefined ? point("through") : null) ?? flags("construction", "connect");
    }
    case "sketch.arc.three_point": return point("start") ?? point("end") ?? point("through") ?? flags("construction", "connect");
    case "sketch.arc.center_point":
      if ((p["end"] === undefined) === (p["sweep"] === undefined)) return badParams(id, "/end", "an end point, or sweep: signed degrees instead", p["end"]);
      return point("center") ?? point("start") ?? (p["end"] !== undefined ? point("end") : null) ?? (p["sweep"] === undefined || typeof p["sweep"] === "number" ? null : badParams(id, "/sweep", "signed degrees", p["sweep"])) ?? (p["clockwise"] !== undefined && p["sweep"] !== undefined ? badParams(id, "/clockwise", "absent with sweep (its sign says the way round)", p["clockwise"]) : null) ?? flags("construction", "connect", "clockwise");
    case "sketch.rectangle.center": return vec("center") ?? vec("corner") ?? flags("construction", "connect");
    case "sketch.rectangle.three_point": return vec("p0") ?? vec("p1") ?? vec("p2") ?? flags("construction", "connect");
    case "sketch.circle.two_point": return vec("p0") ?? vec("p1") ?? flags("construction", "connect");
    case "sketch.circle.three_point": return point("p0") ?? point("p1") ?? point("p2") ?? flags("construction", "connect");
    case "sketch.polygon.inscribed":
    case "sketch.polygon.circumscribed": {
      const r = p["radius"] ?? p["diameter"];
      if (p["radius"] !== undefined && p["diameter"] !== undefined) return badParams(id, "/diameter", "absent when radius is given", p["diameter"]);
      if (!(typeof r === "number" && r >= MIN_LENGTH_MM && r <= MODEL_RANGE_MM)) return badParams(id, p["radius"] !== undefined ? "/radius" : "/diameter", `a length from ${MIN_LENGTH_MM} to ${MODEL_RANGE_MM} mm`, r);
      if (p["angle"] !== undefined && !(typeof p["angle"] === "number" && Number.isFinite(p["angle"]))) return badParams(id, "/angle", "degrees", p["angle"]);
      return vec("center") ?? sides() ?? flags("construction", "connect");
    }
    case "sketch.polygon.edge": return vec("p0") ?? vec("p1") ?? sides() ?? flags("construction", "connect");
    case "sketch.ellipse": {
      // A number, as upstream takes one; expressions over parameters are not ported (a string is refused).
      if ((p["minor"] === undefined) === (p["minor_radius"] === undefined)) return badParams(id, "/minor", "a point [x, y] on the minor side, or minor_radius instead (one of them)", p["minor"]);
      if (p["minor_radius"] !== undefined && !(typeof p["minor_radius"] === "number" && p["minor_radius"] >= MIN_LENGTH_MM && p["minor_radius"] <= MODEL_RANGE_MM)) return badParams(id, "/minor_radius", `a length from ${MIN_LENGTH_MM} to ${MODEL_RANGE_MM} mm (this value takes no expression yet)`, p["minor_radius"]);
      return vec("center") ?? vec("major") ?? (p["minor"] !== undefined ? vec("minor") : null) ?? flags("axes", "construction", "connect");
    }
    case "sketch.spline.fit_point":
    case "sketch.spline.control_point": {
      const pts = p["points"];
      if (!Array.isArray(pts) || pts.length < 2 || pts.length > MAX_SPLINE_POINTS) return badParams(id, "/points", `a list of 2 to ${MAX_SPLINE_POINTS} points`, pts);
      const badPoint = pts.findIndex((x) => !(inRangeVec(x, 2) || typeof x === "string"));
      if (badPoint >= 0) return badParams(id, `/points/${badPoint}`, "[x, y] in mm, a point id like \"l1.end\", \"mid:<line>\" or \"on:<curve>:x,y\"", pts[badPoint]);
      if (id === "sketch.spline.control_point" && p["periodic"] === true) return badParams(id, "/periodic", "false or absent: only a cubic fit point spline closes smoothly (sketch.spline.fit_point)", p["periodic"]);
      return flags("periodic", "construction", "connect");
    }
    case "sketch.slot.center_to_center":
    case "sketch.slot.overall": return vec("p0") ?? vec("p1") ?? length("width") ?? flags("construction", "connect");
    case "sketch.slot.center_point": return vec("center") ?? vec("end") ?? length("width") ?? flags("construction", "connect");
    case "sketch.line.midpoint": return point("mid") ?? vec("end") ?? flags("construction");
    case "sketch.arc.tangent": return ref("start") ?? point("end") ?? (p["curve"] !== undefined ? ref("curve") : null) ?? flags("construction");
    case "sketch.point3d": return vec3("point");
    case "sketch.arc3d": return vec3("start") ?? vec3("through") ?? vec3("end");
    case "sketch.line3d":
    case "sketch.spline3d":
    case "sketch.spline3d.control_point": {
      const pts = p["points"], min = id === "sketch.spline3d.control_point" ? MIN_CONTROL_POINTS : 2;
      if (!Array.isArray(pts) || pts.length < min || pts.length > MAX_FIT_POINTS) return badParams(id, "/points", `${min} to ${MAX_FIT_POINTS} points [x, y, z]`, pts);
      const badPoint = pts.findIndex((x) => !inRangeVec(x, 3));
      return badPoint >= 0 ? badParams(id, `/points/${badPoint}`, `[x, y, z] in mm within ±${MODEL_RANGE_MM}`, pts[badPoint]) : null;
    }
    case "sketch.options":
      // Upstream answers a call that sets nothing with the options as they are; NuoCAD's read is sketch.inspect's.
      if (p["sketch_3d"] === undefined && p["grid"] === undefined && p["slice"] === undefined) return badParams(id, "/sketch_3d", "an option to set, sketch_3d, grid or slice (sketch.inspect reads them)", undefined);
      return flags("sketch_3d", "grid", "slice");
    case "sketch.point": {
      const v = p["point"];
      const snap = typeof v === "string" && (v.startsWith("mid:") || v.startsWith("on:") || v.startsWith("x:"));
      return (inRangeVec(v, 2) || snap ? null : badParams(id, "/point", "[x, y] in mm, or a snap: \"mid:<line>\", \"on:<curve>:x,y\" or \"x:<a>+<b>:x,y\" (snaps to the model are not ported yet)", v)) ?? flags("connect");
    }
    case "sketch.constraint.horizontal_vertical":
      if ((p["line"] === undefined) === (p["points"] === undefined)) return badParams(id, "/line", "a line id, or points: [ids] instead", p["line"]);
      if (p["points"] !== undefined && !(Array.isArray(p["points"]) && p["points"].length >= 2 && p["points"].length <= MAX_ALIGN_POINTS && p["points"].every(isAlignPoint))) return badParams(id, "/points", `2 to ${MAX_ALIGN_POINTS} distinct point ids, any of them {midpoint: <line id>}`, brief(p["points"]));
      return (p["line"] !== undefined ? ref("line") : null) ?? oneOf(id, p, "mode", ["horizontal", "vertical"]);
    case "sketch.constraint.equal":
      if (p["curves"] === undefined) return operand("a") ?? operand("b");
      if (p["a"] !== undefined || p["b"] !== undefined) return badParams(id, "/a", "a and b, or curves: [ids], not both", p["a"] ?? p["b"]);
      return Array.isArray(p["curves"]) && p["curves"].length >= 2 && p["curves"].length <= MAX_EQUAL_CURVES && p["curves"].every((x) => typeof x === "string")
        ? null
        : badParams(id, "/curves", `2 to ${MAX_EQUAL_CURVES} line or circle/arc ids, each made equal to the first`, p["curves"]);
    case "sketch.constraint.coincident": {
      // A line's middle as {midpoint: <line>} (upstream #10311), as Horizontal/Vertical takes it.
      const pick = (k: string) => (isAlignPoint(p[k]) || isModelOperand(p[k]) ? null : badParams(id, `/${k}`, `a sketch entity id, {midpoint: <line id>}, model geometry (${MODEL}) or an edge's middle, {midpoint: {edge}}`, p[k]));
      return pick("a") ?? pick("b");
    }
    case "sketch.constraint.tangent":
    case "sketch.constraint.parallel":
    case "sketch.constraint.perpendicular":
    case "sketch.constraint.concentric":
    case "sketch.constraint.collinear": return operand("a") ?? operand("b");
    case "sketch.constraint.curvature": return ref("a") ?? ref("b");
    case "sketch.auto_constrain":
      for (const k of ["tolerance", "angle_tolerance"] as const) if (p[k] !== undefined && !(typeof p[k] === "number" && Number.isFinite(p[k]))) return badParams(id, `/${k}`, k === "tolerance" ? "a distance in mm (0 or less reads as 0.01)" : "degrees (0 or less reads as 1)", p[k]);
      return (p["datum"] !== undefined ? ref("datum") : null) ?? flags("dimensions");
    case "sketch.constraint.polygon":
      return Array.isArray(p["lines"]) && p["lines"].length >= MIN_POLYGON_LINES && p["lines"].length <= MAX_POLYGON_LINES && p["lines"].every((x) => typeof x === "string" && x.length > 0 && x.length <= MAX_ID_CHARS)
        ? null
        : badParams(id, "/lines", `${MIN_POLYGON_LINES} to ${MAX_POLYGON_LINES} line ids of a closed chain`, p["lines"]);
    case "sketch.constraint.midpoint":
      if (p["a"] === undefined && p["b"] === undefined) return operand("point") ?? operand("line");
      if (p["point"] !== undefined || p["line"] !== undefined) return badParams(id, "/a", "point and line, or a and b in pick order, not both", p["a"]);
      return operand("a") ?? operand("b");
    case "sketch.constraint.symmetry":
      if (p["line"] === undefined && p["point"] === undefined) return badParams(id, "/line", "the symmetry line's id, or point: a point id", undefined);
      return operand("a") ?? operand("b") ?? (p["line"] !== undefined ? operand("line") : null) ?? (p["point"] !== undefined ? operand("point") : null);
    case "sketch.constraint.fix":
      if (p["entity"] === undefined && p["entities"] === undefined) return badParams(id, "/entity", "a point or curve id (or entities: [ids])", undefined);
      return (p["entity"] !== undefined ? ref("entity") : null) ?? (p["entities"] !== undefined ? ids("entities") : null) ?? flag("fixed");
    case "sketch.dimension": {
      const e = p["entities"];
      if (!(Array.isArray(e) && (e.length === 1 || e.length === 2) && e.every((x) => typeof x === "string" || isModelOperand(x)))) return badParams(id, "/entities", `one or two sketch entity ids, or model geometry (${MODEL})`, e);
      // A negative distance flips to the other side (upstream #17503); the edit refuses it for a length or radius.
      if (p["value"] !== undefined && typeof p["value"] !== "number") return badParams(id, "/value", "a number in mm, negative for a distance on the other side (degrees for an angle), or an expression that comes to one", p["value"]);
      if (p["text_at"] !== undefined && !inRangeVec(p["text_at"], 2)) return badParams(id, "/text_at", "[x, y] in mm", p["text_at"]);
      // Upstream #26202: the circles or arcs among `entities` measured to their far edge.
      const far = p["far"];
      if (far !== undefined && far !== null && !(Array.isArray(far) && far.length <= 2 && far.every((x) => (typeof x === "string" && x.length >= 1 && x.length <= 200) || isModelOperand(x)))) return badParams(id, "/far", "the ids of circles or arcs among `entities`, or a model edge as `entities` names it", far);
      return optionalString(id, p, "type") ?? optionalString(id, p, "orientation") ?? oneOf(id, p, "reading", ["direct", "supplement"]) ?? oneOf(id, p, "if_redundant", ["driven", "refuse"]) ?? flags("driven", "scale_sketch", "scale_about_origin");
    }
    case "sketch.draw.dimensioned": {
      const create = p["command"];
      if (typeof create !== "string" || !Object.hasOwn(DIMENSIONED_ROLES, create)) return badParams(id, "/command", `one of ${Object.keys(DIMENSIONED_ROLES).join(", ")}`, create);
      const inner = p["params"], dims = p["dimensions"];
      if (inner === null || typeof inner !== "object" || Array.isArray(inner)) return badParams(id, "/params", `the params of ${create}`, inner);
      if (dims === null || typeof dims !== "object" || Array.isArray(dims) || !Object.values(dims).every((v) => typeof v === "number")) return badParams(id, "/dimensions", `{role: number} with roles from ${DIMENSIONED_ROLES[create]!.join(", ")}`, dims);
      return nestedEditError(id, "/params", create as SketchEditCommand, inner as Record<string, unknown>);
    }
    case "sketch.construction": return ids("curves") ?? flag("value");
    case "sketch.toggle_driven": return ref("constraint") ?? flag("driven") ?? (p["value"] === undefined || (typeof p["value"] === "number" && Number.isFinite(p["value"])) ? null : badParams(id, "/value", "a number: mm, or degrees for an angle", p["value"]));
    case "sketch.delete": return ids("entities");
    case "sketch.trim": return ref("curve") ?? vec("at");
    case "sketch.trim.path": {
      const pts = p["points"];
      if (!Array.isArray(pts) || pts.length < 2 || pts.length > MAX_PATH_POINTS) return badParams(id, "/points", `2 to ${MAX_PATH_POINTS} [x, y] in mm: a path drawn across the sketch`, brief(pts));
      const bad = pts.findIndex((q) => !inRangeVec(q, 2));
      return bad >= 0 ? badParams(id, `/points/${bad}`, `[x, y] in mm within ±${MODEL_RANGE_MM}`, pts[bad]) : null;
    }
    case "sketch.extend": {
      if (p["curves"] === undefined) return ref("curve") ?? vec("at");
      if (p["curve"] !== undefined) return badParams(id, "/curve", "give `curve` with `at` (one curve) or `curves` (two curves), not both", p["curve"]);
      const cs = p["curves"];
      if (!(Array.isArray(cs) && cs.length === 2 && cs.every((x) => typeof x === "string"))) return badParams(id, "/curves", "`curves` must be a list of exactly two curve ids", cs);
      const at = p["at"];
      if (at !== undefined && !(Array.isArray(at) && at.length === 2 && at.every((q) => inRangeVec(q, 2)))) return badParams(id, "/at", `with \`curves\`, \`at\` is one point per curve: [[x,y],[x,y]] in mm within ±${MODEL_RANGE_MM}`, at);
      return null;
    }
    // `at` picks the side of a whole circle kept when it is rounded with a line (with a and b; upstream ignores it otherwise).
    case "sketch.fillet": return corners() ?? length("radius") ?? (p["at"] === undefined ? null : vec("at"));
    case "sketch.chamfer.equal_distance": return corners() ?? length("distance");
    case "sketch.chamfer.two_distance": return corners() ?? length("distance") ?? length("distance2");
    case "sketch.chamfer.distance_angle": return corners() ?? length("distance") ?? (typeof p["angle"] === "number" && p["angle"] > 0 && p["angle"] < 180 ? null : badParams(id, "/angle", "degrees between 0 and 180", p["angle"]));
    case "sketch.mirror": return ids("entities") ?? ref("line");
    case "sketch.move": {
      const sp = spatialParamsError(p);
      if (sp) return badParams(id, sp.path, sp.expected, brief(sp.value));
      if (p["translate"] !== undefined && !inRangeVec(p["translate"], 2)) return badParams(id, "/translate", `[dx, dy] in mm within ±${MODEL_RANGE_MM}`, p["translate"]);
      if (p["angle"] !== undefined && !(typeof p["angle"] === "number" && Number.isFinite(p["angle"]))) return badParams(id, "/angle", "degrees", p["angle"]);
      if (p["center"] !== undefined && !(inRangeVec(p["center"], 2) || typeof p["center"] === "string")) return badParams(id, "/center", "[x, y] in mm or a point id", p["center"]);
      if (p["z"] !== undefined && !(typeof p["z"] === "number" && Number.isFinite(p["z"]) && Math.abs(p["z"]) <= MODEL_RANGE_MM)) return badParams(id, "/z", `a distance in mm within ±${MODEL_RANGE_MM}`, p["z"]);
      return ids("entities") ?? flags("copy", "rotate_constraints");
    }
    case "sketch.rectangle.rounded": return vec("p0") ?? vec("p1") ?? length("radius") ?? flags("construction", "connect");
    case "sketch.project":
    case "sketch.intersect":
    case "sketch.include_3d": {
      const refs = p["refs"];
      if (!Array.isArray(refs) || !refs.length || refs.length > MAX_REFS) return badParams(id, "/refs", `1 to ${MAX_REFS} references: what to ${id === "sketch.intersect" ? "intersect" : "project"}`, brief(refs));
      for (const [i, v] of refs.entries()) {
        const r = parseLinkRef(v);
        if (typeof r === "string") return badParams(id, `/refs/${i}`, r, v);
        if (id === "sketch.intersect" && !["body", "face", "edge", "sketch"].includes(r.kind) && !(r.kind === "axis")) return badParams(id, `/refs/${i}`, "{body}, {face}, {edge}, {sketch, curve} or an axis: what crosses the sketch plane", v);
      }
      return flags("projection_link", "construction", "frozen", "outline");
    }
    case "sketch.break_link":
      if (p["link"] === undefined && p["entities"] === undefined) return badParams(id, "/link", "a link id (j1), or entities: [linked curves or points]", undefined);
      return (p["link"] !== undefined ? ref("link") : null) ?? (p["entities"] !== undefined ? ids("entities") : null);
    case "sketch.pattern.rectangular":
    case "sketch.pattern.circular": {
      const bad = patternParamsError(id, p);
      return bad ? badParams(id, bad.path, bad.expected, p[bad.path.slice(1)]) : null;
    }
    case "sketch.insert_geometry": {
      const bad = insertGeometryError(p);
      return bad && badParams(id, bad[0], bad[1], brief(bad[2]));
    }
    case "sketch.insert_svg":
    case "sketch.insert_dxf":
      return insertDrawingParamsError(id, p) ?? newSketchError(id, p);
    case "sketch.offset": {
      const cs = p["curves"];
      if (!(Array.isArray(cs) && cs.length > 0 && cs.length <= MAX_OFFSET_CURVES && cs.every((x) => typeof x === "string"))) return badParams(id, "/curves", `1 to ${MAX_OFFSET_CURVES} curve ids`, brief(cs));
      const signed = (k: string, positive: boolean) => (typeof p[k] === "number" && (positive ? p[k] > 0 : p[k] !== 0) ? null : badParams(id, `/${k}`, `a ${positive ? "positive" : "nonzero"} length in mm (this value takes no expression yet)`, p[k]));
      for (const k of ["param", "param2"]) if (p[k] !== undefined) return badParams(id, `/${k}`, "absent: parameters are not ported yet (the offset's dimension drives its distance)", p[k]);
      if (p["instances"] !== undefined && p["instances"] !== 1) return badParams(id, "/instances", "1: offsets stacked one behind another are not ported yet", p["instances"]);
      return signed("distance", false) ?? (p["distance2"] !== undefined ? signed("distance2", true) : null) ?? (p["side"] !== undefined ? vec("side") : null) ?? oneOf(id, p, "direction", ["one_side", "symmetric"]) ?? flags("chain", "symmetric", "flip", "construction");
    }
    case "sketch.break": {
      if ((p["at"] === undefined) === (p["points"] === undefined)) return badParams(id, "/at", "[x, y] near where to break, or points: [[x, y], …] instead", p["at"]);
      if (p["points"] !== undefined) {
        const pts = p["points"];
        if (!Array.isArray(pts) || !pts.length || pts.length > MAX_BREAK_POINTS) return badParams(id, "/points", `1 to ${MAX_BREAK_POINTS} [x, y] in mm`, pts);
        const bad = pts.findIndex((q) => !inRangeVec(q, 2));
        if (bad >= 0) return badParams(id, `/points/${bad}`, `[x, y] in mm within ±${MODEL_RANGE_MM}`, pts[bad]);
      }
      return ref("curve") ?? (p["at"] !== undefined ? vec("at") : null);
    }
    case "sketch.drag":
      if (!inRangeVec(p["to"], 2)) return badParams(id, "/to", `[x, y] in mm within ±${MODEL_RANGE_MM}`, p["to"]);
      if (p["from"] !== undefined && !inRangeVec(p["from"], 2)) return badParams(id, "/from", `[x, y] in mm within ±${MODEL_RANGE_MM}, where the entity was grabbed`, p["from"]);
      return ref("entity") ?? (p["with"] !== undefined ? ids("with") : null) ?? dragConstraintError(id, p["constraint"]);
  }
}

/** sketch.drag's `constraint`: absent or null, or a sketch.constraint.* command with params that command takes. */
function dragConstraintError(id: string, c: unknown): ErrorBase | null {
  if (c === undefined || c === null) return null;
  if (typeof c !== "object" || Array.isArray(c) || Object.keys(c).some((k) => k !== "command" && k !== "params")) return badParams(id, "/constraint", "{command, params}: the snap constraint to add on release", c);
  const { command, params } = c as { command?: unknown; params?: unknown };
  if (typeof command !== "string" || !command.startsWith("sketch.constraint.") || !isSketchEdit(command)) return badParams(id, "/constraint/command", "a sketch.constraint.* command", command);
  if (params === null || typeof params !== "object" || Array.isArray(params)) return badParams(id, "/constraint/params", `the params of ${command}`, params);
  return nestedEditError(id, "/constraint/params", command, params as Record<string, unknown>);
}

/** The params at `path` of a sketch edit run within `id`: only the keys `command` takes (`sketch` is the outer one's),
 *  checked as that command checks them. */
function nestedEditError(id: string, path: string, command: SketchEditCommand, params: Record<string, unknown>): ErrorBase | null {
  const allowed: readonly string[] = SKETCH_EDIT_KEYS[command];
  const extra = Object.keys(params).find((k) => !allowed.includes(k) || k === "sketch");
  if (extra) return badParams(id, `${path}/${brief(extra)}`, `absent: ${command} takes ${allowed.filter((k) => k !== "sketch").join(", ")}`, params[extra]);
  const nested = editParamsError(command, params);
  return nested ? { ...nested, context: { ...nested.context, within: id } } : null;
}

/** The constraints a Horizontal/Vertical of several points recorded, one for each point after the first. */
function alignments(d: SketchDecision | undefined): string[] {
  return (d?.constraints ?? []).flatMap((c) => (c.kind.kind === "horizontal_points" || c.kind.kind === "vertical_points" ? [c.id] : []));
}

function isAlignPoint(v: unknown): boolean {
  if (typeof v === "string") return true;
  return v !== null && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length === 1 && typeof (v as { midpoint?: unknown }).midpoint === "string";
}

function inRangeVec(v: unknown, n: number): boolean {
  return Array.isArray(v) && v.length === n && v.every((x) => typeof x === "number" && Number.isFinite(x) && Math.abs(x) <= MODEL_RANGE_MM);
}

/** Why the name of construction geometry is refused when another of its kind in its component has it. */
const datumClash = (kind: DatumKind, held: { stepId: string; name: string }): string => `a name no other construction ${kind} of the component has, ASCII case ignored (${kind} ${held.stepId} is called ${held.name})`;

const isFacePlane = (plane: unknown): boolean => plane !== null && typeof plane === "object" && !Array.isArray(plane) && "face" in plane;

/** What is wrong with a sketch plane as sketch.create takes it (an origin plane, {origin, x_dir, y_dir}, or a face by
 *  {face: {step, role}}), or null. Whether the face exists is the create's to check (placedPlane). */
function planeError(id: string, plane: unknown): ErrorBase | null {
  // A construction plane's step id or name: whether the design has it is the create's to check (placedPlane).
  if (planeRefOf(plane)) return (plane as string).length <= MAX_ID_CHARS ? null : badParams(id, "/plane", `a construction plane's step id or name of at most ${MAX_ID_CHARS} characters`, brief(plane));
  if (isFacePlane(plane)) return parseFacePlane(plane) ? null : badParams(id, "/plane/face", "{face: {step, role}, path?}: a flat face of a body built before the sketch, and the occurrence ids from the design down to the placement of its part to sketch on (absent: its first)", plane);
  if (plane !== null && typeof plane === "object" && !Array.isArray(plane)) {
    for (const k of Object.keys(plane)) if (!["origin", "x_dir", "y_dir"].includes(k)) return badParams(id, `/plane/${k}`, "absent: a plane takes origin, x_dir, y_dir", (plane as Record<string, unknown>)[k]);
    const origin = (plane as Record<string, unknown>)["origin"];
    if (origin !== undefined && !inRangeVec(origin, 3)) return badParams(id, "/plane/origin", `[x, y, z] in mm within ±${MODEL_RANGE_MM}`, origin);
  }
  if (!resolveFrame(plane)) return badParams(id, "/plane", "XY, XZ, YZ, a construction plane by its step id or name, {origin, x_dir, y_dir} with non-zero perpendicular axes, or {face: {step, role}}", plane);
  return null;
}

/** A drawing insert's new sketch, made when none is open: `plane` as sketch.create takes it, `name` a short string (null
 *  is the key left out). Whether the name is free, and the face there, sketch.create checks when it runs. */
function newSketchError(id: string, p: Record<string, unknown>): ErrorBase | null {
  if (p["plane"] !== undefined && p["plane"] !== null) {
    const bad = planeError(id, p["plane"]);
    if (bad) return bad;
  }
  return p["name"] === null ? null : optionalString(id, p, "name");
}

/** sketch.dimension's `type` or `orientation` as a live call or an amend sends it (`who`): refused when it is no word the
 *  command knows. No part of paramsError, which a loaded log is held to as well. */
function dimensionWordError(who: string, command: string, sent: Readonly<Record<string, unknown>>): ErrorBase | null {
  const bad = command === "sketch.dimension" ? unknownDimensionWord(sent) : null;
  return bad && badParams(who, `/${bad.key}`, `one of ${bad.words.join(", ")}`, brief(sent[bad.key]));
}

function optionalString(id: string, params: object, key: string): ErrorBase | null {
  const v = (params as Record<string, unknown>)[key];
  return v === undefined || (typeof v === "string" && v.length > 0 && v.length <= MAX_ID_CHARS) ? null : badParams(id, `/${key}`, `a non-empty string of at most ${MAX_ID_CHARS} characters`, brief(v));
}

function positiveLength(id: string, params: object, key: string): ErrorBase | null {
  const v = (params as Record<string, unknown>)[key];
  return typeof v === "number" && Number.isFinite(v) && v >= MIN_LENGTH_MM && v <= MODEL_RANGE_MM ? null : badParams(id, `/${key}`, `a number in mm from ${MIN_LENGTH_MM} to ${MODEL_RANGE_MM}${exprNote(id, key)}`, v);
}

/** `s` as a name is compared: ASCII case ignored. */
const foldCase = (s: string) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());

/** What a refusal of a number says of expressions: the fields that take one (exprFields.ts HAND_FIELDS, decision 49 of
 *  the extensions plan) take "an expression that comes to one"; the others take none yet. */
function exprNote(id: string, key: string): string {
  return HAND_FIELDS[id]?.[key] !== undefined ? ", or an expression that comes to one" : " (this value takes no expression yet)";
}

function oneOf(id: string, params: object, key: string, values: readonly string[]): ErrorBase | null {
  const v = (params as Record<string, unknown>)[key];
  return v === undefined || values.includes(v as string) ? null : badParams(id, `/${key}`, `one of ${values.join(", ")}`, v);
}

/** What a step recorded for its regions, while `params` keep its sketch: an amend's picks are matched against it. */
const recordedOn = (step: FoldedStep | undefined, params: Record<string, unknown>): unknown => (step && step.params["sketch"] === params["sketch"] ? step.decided?.["profiles"] : undefined);

/** The regions picks name now, for the step to record: across reference geometry where projected curves cut them, each
 *  with its holes and what lies beside it where its curves name it (replay.ts profileDecision). */
function regionsDecision(model: SketchModel, sel: unknown, was?: unknown): ProfilePick[] | undefined {
  const wide = acrossReferences(model, sel);
  return wide ? (profileDecision(model, wide) ?? wide) : profileDecision(model, sel, was);
}

/** The regions an extrude recorded (for its picks or its default) or the edges a fillet's index picks recorded,
 *  when they have the shape replay applies (a log written by hand may carry anything); with `resolutions`, a fillet's
 *  pick a rebind answers stands for the rebound edge. A shell records none: its faces, where a rebind answers one. */
export function recordedPicks(s: FoldedStep, resolutions?: Folded["resolutions"]): unknown[] | undefined {
  if (s.command === "solid.shell" || isFullRound(s.command, s.params)) return resolutions && reboundRefs(s.stepId, surfaceRefList(s).map(({ ref }) => ref), resolutions);
  const regions = s.command === "solid.extrude" || s.command === "solid.emboss" || s.command === "solid.sweep" || s.command === "solid.coil" || s.command === "surface.extrude" || REVOLVES.has(s.command) || SWEEPS.has(s.command);
  const picks = regions ? s.decided?.["profiles"] : EDGE_BLENDS.has(s.command) ? s.decided?.["edges"] : undefined;
  const refs = EDGE_BLENDS.has(s.command) ? parseFilletEdges(s.params["edges"]) : null;
  // A region's holes and what lay beside it are the step's own record: a pick is its curves.
  if (regions) return Array.isArray(picks) && picks.every(isCurvesPick) ? picks.map((x: { curves: string[] }) => ({ curves: x.curves })) : undefined;
  const recorded = Array.isArray(picks) && picks.every(isEdgeRef) && picks.length === refs?.refs.length ? picks : undefined;
  if (!refs || refs.all || !resolutions) return recorded;
  return reboundRefs(s.stepId, refs.refs, resolutions, recorded as EntityRef[] | undefined) ?? recorded;
}

/** What the picks `refs` of step `stepId` mean where a rebind answers one of them: the reference it names, else what the
 *  step `recorded` for the pick, else the pick. Undefined where none is answered. */
function reboundRefs(stepId: string, refs: readonly EntityRef[], resolutions: Folded["resolutions"], recorded?: readonly EntityRef[]): EntityRef[] | undefined {
  let rebound = false;
  const meant = refs.map((r, i) => {
    const res = resolutions.get(conflictKey(stepId, r));
    if (res && "rebind" in res) return (rebound = true), res.rebind;
    return recorded?.[i] ?? r;
  });
  return rebound ? meant : undefined;
}

/** What a default join over a projected outline and its inward offset says (upstream append_extrude_advice's words). */
export const PROJECTED_RIM_ADVICE =
  'Join filled the area inside the offset. The projected outline is reference geometry. To join the rim instead, set `profiles` to `[{"point":[x,y]}]` with a point between the two loops.';

/** An extrude's recorded region: `{curves: [ids]}`. */
function isCurvesPick(x: unknown): boolean {
  const curves = x !== null && typeof x === "object" ? (x as { curves?: unknown }).curves : undefined;
  return Array.isArray(curves) && curves.every((c) => typeof c === "string");
}

/**
 * Picked regions across reference geometry (upstream #5302, sketch/linkRegions.ts): the regions explicit picks take once
 * each is widened to the drawn profile that projected curves cut it from, as `{curves}` picks (or points where curves do
 * not name a region alone); undefined when the widening adds nothing (no linked curves, nothing cut) or the picks do not
 * resolve, so the step records what it would without it.
 */
function acrossReferences(model: SketchModel, sel: unknown): ProfilePick[] | undefined {
  if (!Array.isArray(sel) || !model.curves.some((c) => c.link !== undefined)) return undefined;
  try {
    const found = findProfiles(model).profiles;
    // selectProfiles traces the sketch again: its regions are found among these by their curves and area.
    const key = (p: Profile) => `${outerCurves(p).join(",")}|${p.area.toFixed(9)}`;
    const keys = found.map(key);
    const picked = selectProfiles(model, sel).map((p) => keys.indexOf(key(p)));
    if (picked.some((i) => i < 0)) return undefined;
    const wide = drawnProfileRegions(model, found, picked);
    if (wide.length === new Set(picked).size) return undefined;
    const names = namingPicks(found);
    const picks = wide.map((i) => names[i]!);
    selectProfiles(model, picks);
    return picks;
  } catch {
    return undefined;
  }
}

/** What an absent key means (the typed call's default): a key sent with that value changes nothing. */
const KEY_DEFAULTS: Readonly<Record<string, unknown>> = { driven: false, scale_sketch: false, scale_about_origin: false, type: "auto", connect: true, construction: false, projection_link: true, frozen: false, outline: false, closed: false, infer: false, extent: "distance", direction: "positive" };
/** sketch.offset's: its `direction` is not an extrude's. */
const OFFSET_KEY_DEFAULTS: Readonly<Record<string, unknown>> = { direction: "one_side", chain: true, flip: false, symmetric: false, instances: 1, construction: false };

/** A dimensioned shape's typed values as it recorded them: each role but sweep, in the order it was typed, to the dimension
 *  it placed (driven when the sketch already determined it). Null when the record does not line up with the params. */
function dimensionedRoles(step: FoldedStep): Map<string, SketchConstraint> | null {
  const d = sketchDecision(step);
  const dims = step.params["dimensions"];
  if (!d || dims === null || typeof dims !== "object" || Array.isArray(dims)) return null;
  const roles = Object.keys(dims).filter((r) => r !== "sweep");
  const placed = d.constraints.filter((c) => isDimension(c.kind) && !(d.incidental ?? []).includes(c.id));
  return placed.length === roles.length ? new Map(roles.map((r, i) => [r, placed[i]!])) : null;
}

/** A value amend of a reference: a driven dimension shows what the sketch measures, so a new value for it is refused as the
 *  typed call's would be (unless the same amend makes it driving); so is a dimensioned shape's typed value the sketch
 *  already determined when it landed. */
function referenceValueError(step: FoldedStep, params: Record<string, unknown>): ErrorBase | null {
  const d = sketchDecision(step);
  if (step.command === "sketch.dimension" && params["value"] !== undefined && params["value"] !== null) {
    const k = primaryOf(d);
    const driven = k ? k.driven : step.params["driven"] === true;
    // The value it has, sent back with the rest of its params, changes nothing.
    if (driven && canonical(params["value"]) !== canonical(step.params["value"] ?? null) && params["driven"] !== false && params["driven"] !== null) {
      return badParams("amend", "/value", "absent: this dimension is a reference (driven) and shows what the sketch measures; amend driven: false with the value to make it drive", params["value"]);
    }
  }
  const typed = params["dimensions"];
  const was = step.params["dimensions"];
  if (step.command === "sketch.draw.dimensioned" && typed !== null && typeof typed === "object" && !Array.isArray(typed) && was !== null && typeof was === "object" && !Array.isArray(was)) {
    const roles = dimensionedRoles(step);
    for (const [role, v] of Object.entries(typed)) {
      const old = (was as Record<string, unknown>)[role];
      if (role in was && v !== old && roles?.get(role)?.driven) {
        return badParams("amend", `/dimensions/${brief(role)}`, `unchanged (${String(old)}): the sketch already determined the ${role} when the shape landed, so it is a reference`, v);
      }
    }
  }
  return null;
}

function isRetractChoice(c: unknown): boolean {
  return c !== null && typeof c === "object" && Object.keys(c).length === 1 && (c as { retract?: unknown }).retract === true;
}

function isRebindChoice(c: unknown, bodyRef: boolean): c is { rebind: EntityRef } {
  if (c === null || typeof c !== "object" || Object.keys(c).length !== 1) return false;
  const r = (c as { rebind?: unknown }).rebind;
  // A whole-body conflict is answered by a step alone; a role or index there would be dropped silently.
  if (bodyRef) return r !== null && typeof r === "object" && Object.keys(r).length === 1 && typeof (r as { step?: unknown }).step === "string";
  return isEdgeRef(r);
}


/** The command id nearest to `id` by edit distance, of every listed command or of `among` (none for an id too long to be
 *  a typo, or an empty list). */
export function nearestCommand(id: string, among: readonly string[] = COMMANDS.map((c) => c.id)): string | null {
  return nearestId(id, among);
}

function displayBodiesOf(state: ReplayState, replayer: Pick<Replayer, "measure">): DisplayBody[] {
  const steps = new Map(state.steps.map((s) => [s.stepId, s]));
  return [...state.bodies].map(([name, b]) => {
    // A step that changed several bodies: this body's part of its topology.
    const s = steps.get(b.step);
    const topology = s?.bodies?.find((x) => x.name === name)?.topology ?? s?.topology;
    const looks = state.looks.get(name);
    return { name, step: b.step, maker: b.maker, body: b.body, ...(replayer.measure(b.body).closed ? {} : { open: true as const }), ...(topology ? { topology: structuredClone(topology) } : {}), ...(b.component !== ROOT_COMPONENT ? { component: b.component } : {}), ...(looks ? { looks: { body: looks.body, faces: [...looks.faces].sort((x, y) => x[0] - y[0]), ...(isMeshBody(b.body) && designGivesLook(looks) ? { given: true as const } : {}) } } : {}) };
  });
}

/** The values that differ between an extension step's values before and after, as JSON Pointers below the values with
 *  what they were and are (absent: undefined, left out of the JSON). Lists and objects are compared down to their
 *  leaves; at most 100 are listed. */
export function valueChanges(before: unknown, after: unknown, path = ""): { path: string; from?: unknown; to?: unknown }[] {
  const out: { path: string; from?: unknown; to?: unknown }[] = [];
  const walk = (a: unknown, b: unknown, at: string): void => {
    if (out.length >= 100) return;
    const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object";
    if (isObj(a) && isObj(b) && Array.isArray(a) === Array.isArray(b)) {
      const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
      for (const k of keys) walk(a[k], b[k], `${at}/${k.replace(/~/g, "~0").replace(/\//g, "~1")}`);
      return;
    }
    if (canonical(a ?? null) === canonical(b ?? null) && (a === undefined) === (b === undefined)) return;
    out.push({ path: at || "/", ...(a !== undefined ? { from: a } : {}), ...(b !== undefined ? { to: b } : {}) });
  };
  walk(before, after, path);
  return out;
}

/** The keys a surface tool's references sit under, each once, with their kind. */
function uniqueKeys(list: readonly { key: string; kind: "face" | "edge" }[]): { key: string; kind: "face" | "edge" }[] {
  const out: { key: string; kind: "face" | "edge" }[] = [];
  for (const x of list) if (!out.some((y) => y.key === x.key)) out.push({ key: x.key, kind: x.kind });
  return out;
}

/** surface.trim's params (upstream surface.trim). */
export interface TrimParams {
  body: string;
  keep: [number, number, number] | [number, number, number][];
  plane?: unknown;
  tool?: { body: string } | EntityRef;
  curves?: { sketch: string; curves?: string[]; direction?: "normal" | [number, number, number] };
  with?: string;
  keep_with?: [number, number, number] | [number, number, number][];
  stitch?: boolean;
  extend?: boolean;
}

/** surface.untrim's params (upstream surface.untrim). */
export interface UntrimParams {
  face: EntityRef;
  holes?: "all" | EntityRef[];
  outer?: boolean;
  in_place?: boolean;
  name?: string;
}

/** solid.revolve's params (upstream solid.revolve; src/ops/revolve.ts reads the axis and To Object). */
export interface RevolveParams {
  sketch?: string;
  profiles?: unknown;
  axis: unknown;
  angle?: number;
  angle2?: number;
  direction?: "symmetric" | "positive";
  convention?: "sketch_normal";
  to?: unknown;
  operation?: "new" | "join" | "cut" | "intersect";
  targets?: string[];
  target_features?: string[];
  touching?: "one_body";
  name?: string;
}

/** surface.revolve's params (upstream surface.revolve). */
export interface SurfaceRevolveParams {
  sketch?: string;
  curves?: string[];
  profiles?: unknown;
  axis: unknown;
  angle?: number;
  angle2?: number;
  direction?: "symmetric" | "positive";
  symmetric?: boolean;
  faced?: boolean;
  whole_curves?: boolean;
  stays_surface?: boolean;
  name?: string;
}

/** surface.sweep's params (upstream surface.sweep). */
export interface SurfaceSweepParams {
  sketch: string;
  curves?: string[];
  profiles?: unknown;
  path_sketch: string;
  path: string[];
  orientation?: "perpendicular" | "parallel" | [number, number, number];
  scale?: number;
  whole_curves?: boolean;
  stays_surface?: boolean;
  name?: string;
}

/** solid.loft's params (upstream solid.loft): sections {sketch, profiles?} or {sketch, point, tip?}. */
export interface LoftParams {
  sections: Record<string, unknown>[];
  operation?: "new" | "join" | "cut" | "intersect";
  targets?: string[];
  target_features?: string[];
  touching?: "one_body";
  name?: string;
}

/** surface.loft's params (upstream surface.loft): sections {sketch, curves?, profiles?}. */
export interface SurfaceLoftParams {
  sections: Record<string, unknown>[];
  faced?: boolean;
  stays_surface?: boolean;
  name?: string;
}

/** surface.ruled's params (upstream surface.ruled; edges and face by reference). */
export interface RuledParams {
  edges: EntityRef[];
  distance: number;
  mode?: "normal" | "tangent" | "angle" | "direction";
  angle?: number;
  direction?: [number, number, number];
  face?: EntityRef;
  flip?: boolean;
  corners?: "mitre" | "round";
  far?: null[];
  stays_surface?: boolean;
  name?: string;
}

/** surface.blend's params (upstream surface.blend; each chain's edges by reference). */
export interface BlendParams {
  from: EntityRef[];
  to: EntityRef[];
  continuity?: ["g0" | "g1" | "g2", "g0" | "g1" | "g2"];
  bulge?: [number, number];
  align?: unknown;
  seam?: [[number, number, number] | null, [number, number, number] | null];
  stitch?: boolean;
  name?: string;
}

/** One side of a surface fillet or chamfer: a body by name, and a point on it that picks the side kept. */
export interface CornerSideParams {
  body: string;
  point: [number, number, number];
}

/** surface.fillet's params (upstream surface.fillet; `extend` is not ported). */
export interface SurfaceFilletParams {
  a: CornerSideParams;
  b: CornerSideParams;
  radius: number;
  trim?: "both" | "first" | "none";
  extend?: boolean;
  name?: string;
}

/** surface.fair's params (upstream surface.fair; faces by reference, not by a point on them). */
export interface SurfaceFairParams {
  body: string;
  faces?: EntityRef[];
  strength?: number;
  iterations?: number;
  keep_edges?: boolean;
  tolerance?: number;
}

/** surface.match's params (upstream surface.match; faces and edges by reference, not by points on them). */
export interface SurfaceMatchParams {
  body: string;
  faces?: EntityRef[];
  target: string;
  edges: EntityRef[];
  /** g1 only for now (upstream's default g2 is refused by name); recorded at landing. */
  order?: "g1";
  /** Whether the body's other faces stay, joined to the rebuilt one: default true. A match saved before they stayed gives the
   *  rebuilt face alone until an edit sets this. */
  keep_other_faces?: boolean;
}

/** Upstream fair's default tolerance: a thousandth of the body's size (its box's diagonal), at least 1e-6 mm, to six
 *  decimals as upstream writes it. */
export function defaultFairTolerance(bbox: { readonly min: readonly number[]; readonly max: readonly number[] }): number {
  const size = Math.hypot(bbox.max[0]! - bbox.min[0]!, bbox.max[1]! - bbox.min[1]!, bbox.max[2]! - bbox.min[2]!);
  return Number(Math.max(size * 1e-3, 1e-6).toFixed(6));
}

/** surface.chamfer's params (upstream surface.chamfer; `extend` is not ported). */
export interface SurfaceChamferParams {
  a: CornerSideParams;
  b: CornerSideParams;
  distance: number;
  distance2?: number;
  angle?: number;
  flip?: boolean;
  trim?: "both" | "first" | "none";
  extend?: boolean;
  name?: string;
}

/** surface.boundary's params (upstream surface.boundary; a network's body edges are not ported). */
export interface BoundaryParams {
  sketch?: string;
  curves?: string[];
  continuity?: string | string[];
  crown?: number;
  samples?: number;
  u?: (string | { sketch?: string; curves: string[] } | { point: [number, number, number] })[];
  v?: (string | { sketch?: string; curves: string[] } | { point: [number, number, number] })[];
  operation?: "new" | "join";
  name?: string;
}

/** surface.extend's params (upstream surface.extend). */
export interface ExtendParams {
  edges: EntityRef[];
  distance?: number;
  mode?: "natural" | "tangent" | "curvature" | "law";
  angle?: number;
  up_to?: unknown;
  extend_target?: boolean;
  neighbours?: boolean;
  stays_surface?: boolean;
}
