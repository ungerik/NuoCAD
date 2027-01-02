// Replay: fold the log's effective path, then execute each step in order through the kernel and solver
// seams. Memoised on (stepId, resolved params, resolved binding refs, the step's own resolutions, input
// hashes of consumed steps); docs/design.md names the whole active resolution set, but a step's own
// resolutions suffice because its resolved refs and its producer's hash are already in the key. A step
// that fails lands as `failed` (the entry stays, downstream dependents are skipped, revision has already
// advanced); a binding that does not resolve is a `conflict` with a conflictKey the owner answers through
// a resolution entry. A step whose entry records what it decided when it landed (a sketch edit's ids, ties and
// inferred constraints, an extrude's regions, a fillet's edges) is replayed from that record. A sketch edit without
// one is decided here, and what it decided is handed back (ReplayState.decided) for its append to record; an
// extrude's index picks or default regions and a fillet's index picks are read from the document by cadops when it
// appends (profileDecision, edgeDecision).
//
// A boolean (solid.combine, an extrude's join, cut or intersect) follows solidcraft crates/doc/src/eval.rs (Combine,
// apply_traced_with) at 54dafd856a4ca349dfce7ece7446447405a3a761 (MIT OR Apache-2.0, taken under MIT; see NOTICE and
// ATTRIBUTION.md): it changes its targets and removes its tools, so a step may build several bodies (buildBodies). A body
// is known by its maker, the step that made it: a rename keeps every step that names it.
//
// solid.emboss is adapted from solidcraft crates/doc/src/eval_more.rs (Emboss) and crates/feature-plastic/src/emboss.rs
// (emboss_project_pieces, the flat-face half of infer_cylinder_emboss) at 0d753a903ace19a2d8c0ddee6f98d845df70b223 (MIT
// OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md): the slab, the prisms, the refusals and the warnings, not
// the Rust; the cylinder wrap and the lay of a sketch off a wall (emboss_cylinder_at, emboss_impl, infer_cylinder_emboss,
// emboss_project_pieces' cylinder branch, features_more.rs infer_emboss_selection) at the same commit. Other curved faces,
// tangent rings and walls that are not a rectangle in angle and height are refused as not ported.
//
// An extrude's span (Through All, To Object, Two Sides, the taper) is read at its place in the log by the rules of
// src/ops/extent.ts, adapted from solidcraft crates/doc/src/eval.rs at 0d753a903ace19a2d8c0ddee6f98d845df70b223 (same
// licence); its To face or corner is a reference a lost face turns into a conflict, as an emboss's face.

import { emptySketch, isAngle, isDimension, lineEnds, measureDimension, mergePoints, pointById, resolvePoint, type Created, type CurveSplit, type SketchConstraint, type SketchLink, type SketchModel } from "../sketch/model.js";
import { isKeptPick, keptPicks, pickedOutlines, regionPieces, type KeptPick } from "../sketch/profileFallback.js";
import { crossingNote, crossingRegions, findProfiles, loopPolyline, nestedMaterial, outerCurves, profileAtPoint, profileByCurves, takenProfiles, type Profile, type ProfileResult, type RegionOutline, signedArea } from "../sketch/profiles.js";
import type { Dragged } from "../sketch/drag.js";
import { SolverRestarting, type Determination, type Freedoms, type SketchSolver, type Solve, type SolveOptions, type SolveReport, type WireSolveReport } from "../sketch/solver.js";
import { needsWireSolve, wireConstraintsOf, wireConstraintWires, type WireMoves } from "../sketch/wire.js";
import { isSpaceCurve, linkReads } from "./spaceRefs.js";
import { readPierce } from "./pierce.js";
import { sectionOf, sectionSource, type SectionSource } from "./sectionCut.js";
import type { SectionContour } from "../sketch/sectionFit.js";
import { isThroughRecord } from "../sketch/throughPlane.js";
import { MissesFace, readSpaceSource, spaceCurves, type Recall, type SpaceSource } from "./spaceCurves.js";
import type { AnswerOf, Kernel, KernelRequest, RequestOf } from "../kernel/kernel.js";
import { faultOf, type Fault } from "./failures.js";
import { namedAs, type RepairReport, type SplitTool, type EdgeAt, type BooleanResult, type ChamferSize, type FaceSetRefusal, type FaceSetTool, KernelFailure, MIN_LENGTH_MM, type Body, type BodyDistance, type PointToSkin, type BooleanOperation, type DisplayTessellation, type EdgeTopology, type FaceDescriptor, type FaceInfo, type FaceSurface, type Notice, type RoledBody, type Extent, type Frame, type Measures, type PrintTessellation, type SpacePiece, type StepFrame, type StepProduct, type StepRead, type StepBody, type StepUp, type Topology, type Vec2, type Vec3, type SweepOrientation, type PlanarAxis, type PlanarPath, type LoftSection, type ProfileSegment, type SegmentChain, type RevolveSpan, type TrimKeep, type TrimTool, type ExtendMode, type ExtendLimit, type NetworkCurve, type SplitCut, type SplitLump, type PatchContinuity, type CornerShape, type CornerSide, type CornerTrim, type SectionRegion } from "../kernel/types.js";
import type { SketchClip } from "../sketch/replace.js";
import { adoptIds, applyDecision, applyDrag, applySketchEdit, closedUp, collapsed, COLLAPSES, conflictsWith, degenerateCurve, decisionOf, drivenDecision, editsSketch, inTheWay, isCounter, isSketchDecision, isSketchEdit, mints, namedPlaces, solveEdit, type DimensionStart, type SketchDecision, type SketchEdit, type SketchEditCommand, type SketchStepCommand, type TrimmedPath } from "./sketchops.js";
import type { SpatialMoved } from "../sketch/spatialMove.js";
import type { PatternMade } from "./sketchpattern.js";
import { AXIS_ROLE, conflictKey, foldPath, refOfConflictKey, ROOT_COMPONENT, type Decided, type EntityRef, type Folded, type FoldedStep, type LogEntry } from "../log/document.js";
import { isLinkCommand, LinkConflict, LinkSkipped, NotPorted, parseLinkRef, readHeldPlane, readLink, rebound, refEntity, stepLinkKind, stepRefs, type LinkedRefs, type LinkRef, type LinkWorld, type ReadRefs } from "./projectedGeometry.js";
import { faceFrame, facePlanePath, flipAxis, flipFrame, parseFacePlane, parseFaceRef, resolveFrame } from "./sketchplane.js";
import { chamferSize } from "./chamfer.js";
import { EDGE_BLENDS, isEdgeRef, parseFilletEdges } from "./edgeRefs.js";
import { fullRoundError, isFullRound } from "./fullRound.js";
import { blendContinuity, blendSeams, boundaryContinuity, CORNER_TRIMS, cornerSide, networkEntries, ruledMode } from "./surfaceshape.js";
import { shellOptions } from "./shell.js";
import { largestFirst, MAX_SPLIT_PIECES, parseSplitPlane, recordedGroups, recordedPieces, splitBodyError, splitBy, splitGroups, splitPiece, splitRefList, turnedRound, type SplitPiece } from "./splitbody.js";
import { CROWN_MAX, CROWN_MIN, cuttingPlane, extendUpTo, keepPoints, OFFSET_TOLERANCE, parseEdgeRefs, parseFaceRefs, patchContinuity, patchPoints, namesFaces, SURFACE_MODIFIERS, SURFACE_TOOLS, surfaceRefList, surfaceToolRefs, trimTool } from "./surfacetools.js";
import { inferWrap, layOnWall, NOT_FITTING, placeProfiles, planWrap, rectangleProfile, regionCentroid, ringOnAxis, tangentWalls, wallBounds, WallNotPorted, wallTouching, type WrapPlan } from "./emboss.js";
import { curvePieces, facePolygons, frameOnPlane, grooveWidth, mm, onFacePolygons, pathSamples, splitBezier, tightBend, toolError, toolSection, toolStops, type EngraveTool, type PathPiece } from "./engrave.js";
import { MODEL_RANGE_MM } from "../sketch/model.js";
import { parseRevolveAxis, parseRevolveTo, revolveParamsError, revolveRefList, revolveSpan, REVOLVES } from "./revolve.js";
import { extraSketches, loftParamsError, loftSections, parseSweepOrientation, sweepParamsError, type LoftSectionParam } from "./sweeploft.js";
import { canHaveBodies, FEATURE_SELECTIONS, featureIds, featureParamsError, generatedBy, namesTargets, type FeatureBodies, type FeatureFrame } from "./featureBodies.js";
import { alignMotion, type AlignHow, type AlignSide } from "./align.js";
import { filledCells } from "./boundaryFill.js";
import { sweptSolid, type SweepMotion } from "./solidSweep.js";
import { BODY_STEPS, DEFAULT_REPAIR_GAP, givenBodyNames, isVec3, bodyStepBodies, bodyStepError, bodyStepMade, bodyStepMakers, bodyStepMakes, bodyStepRefs, bodyStepSketches } from "./bodySteps.js";
import { bodyDatum, changesInPlace, copiedNames, handedOn, mirrorMotion, mirrorParamsError, MOTION_COMMANDS, motionRefs, motionSince, movedThread, movedTopology, moveMotion, moveParamsError, parseMirrorPlane, parseMoveAbout, rolesThrough, sameThread, turnedBy, uniqueBodyName, type BodyMotion } from "./bodyMotion.js";
import { planeOf, type PatternWay } from "./pathPattern.js";
import { featureRefusal, isSolidPattern, MAX_SOLID_INSTANCES, patternFaces, patternFeatures, namesByPlace, patternGrid, patternIndex, patternMaker, solidPatternError, patternEdges, patternSketch, patternSketchId, patternSlots, patternSource, SOLID_PATTERNS, sourceNumbers, type PatternProblem, type PatternSlot, type PatternSpace, type SolidPatternCommand } from "./bodyPattern.js";
import { makerStep, PLACE_MARK, roleParts } from "./roles.js";
import { extrudeSpan, parseToObject, readsModel, throughAll, TO_NOT_PARALLEL } from "./extent.js";
import { areLinkShapes, featureCurves, freedAt, freedBy, isFreed, linkShapes, linksMeant, OUTLINE_BEFORE, placeFreed, placeLinkShapes, type LinkGeom } from "../sketch/link.js";
import { sha256 } from "../util/sha256.js";
import { isCanvasCommand, runCanvasStep, type FaceBase } from "./canvasops.js";
import { buildPlane, edgeAxis, isPlaneCommand, lineInFrame, originAt, outlinePoints, parsePlaneAxis, parsePlaneBase, PLANE_ROLE, placeBase, placeLine, planeParamsError, planeRefOf, sketchAxis, sketchCentrePlane, canonicalDirection, type MeasuredPlane, type PlaneCommand, type PlaneInputs, type PlaneState } from "./constructplane.js";
import { type AxisState, constructRefList, constructSketchList, DATUM_COMMANDS, DATUM_LABEL, type DatumCommand, DatumError, datumKind, datumParamsError, type DatumSource, type FoundEdge, type FoundFace, type FoundPlane, isConstructCommand, isDatumCommand, parseGeoRef, placedCurve, placedSurface, pointOf, type PointState, resolveAxis, resolvePlane, resolvePointAt, roundAxis, roundSurface } from "./construct.js";
import { DATUM_LINEAR, DatumRefusal } from "../geom/datum.js";
import { placedPiece as pieceAt, reversePieces, tangentChain } from "./datumPath.js";
import type { CanvasState } from "./canvas.js";
import { curveChains, profileChains, reversedChain, reversedSegment, sheetChains } from "../sketch/sheets.js";
import { followSplits } from "../sketch/modify.js";
import { collinearRefusal } from "../sketch/refusal.js";
import { chainPath, fromProfileOnClosedPath, pathCurves, sweepOrientationOf, type PathCurve } from "./spacePath.js";
import { isPointWire, wireById } from "../sketch/wire.js";
import { limitsOf, unlessStopped } from "../kernel/limits.js";
import { crashesOf, type Crashes } from "../kernel/restarts.js";
import { pieceEnd, pieceStart, pieceTangent, reversePiece } from "../kernel/spacePath.js";
import { applyMetadataStep, BOM_QUANTITY, isMetadataCommand, VIRTUAL, type Metadata } from "./metadata.js";
import { applyParameterCall, drivenOf, EMPTY_TABLE, evaluateTable, isParameterCommand, noValue, type Evaluated, type ParamTable } from "./parameters.js";
import { decidedDimensionIsAngle, dimensionKindProblem, evaluateStep, takesTexts } from "./exprFields.js";
import type { Lookup } from "./expr.js";
import { applyComponentMetadataStep } from "./partprops.js";
import { addSeed, applyMaterialStep, assignedMaterial, bodyMaterial, copyMass, emptyMaterials, giveLinked, isMaterialStep, materialDecidedError, type MaterialTable } from "./materials.js";
import { matchInSheet } from "./matchSheet.js";
import { appearanceDecidedError, applyAppearanceStep, bodyLookOf, emptyAppearances, importedLook, isAppearanceStep, type Appearances, type BodyLooks, type FaceLook, type ImportedPaint, type Look } from "./appearance.js";
import { componentOfLocal, DESIGN_BODY, INSERT_DESIGN, linkValuesOf, MAX_LINK_DEPTH, moving, placeInDesign, TOO_DEEP, type DesignFileRead, type DesignProperties, type LinkedBody, type LinkValues } from "./linkedDesign.js";
import { canonical } from "../util/json.js";
import { readStepText, stepPaints, stepPartProperties, type StepPaint, type StepProduct as StepFileProduct, type StepText } from "./step.js";
import { readStepAssembly, stepAssemblyPlan, type StepPlan } from "./stepAssembly.js";
import { middleAt, standingEdges } from "./standingEdge.js";
import { stepNotes } from "./stepNotes.js";
import { stepUnits } from "./stepUnits.js";
import { edgeKey, edgeMeant, edgePlace, placeFor, recordedPlaces, type EdgeMate, type EdgePlace } from "./edgePlaces.js";
import { heldRefs, parseSources, type PickedPlace, type PickedPlaces, recordedSources, type RefSource, type SourceLookup, sourceText, staleSource } from "./sources.js";
import { errorText } from "../util/error.js";
import { composeFrame, heightAbove, IDENTITY_FRAME, toLocal, toWorld } from "../geom/frame.js";
import { componentDepth, componentFrame, componentsWithin, DEFAULT_ROOT_NAME, freshComponentName, isLoggedComponentCommand, MAX_COMPONENT_DEPTH, MAX_COMPONENTS, parseComponentName, type ComponentState } from "./components.js";
import { componentWorld, keptByOutsidePlacements, MAX_OCCURRENCES, middlesOf, mirrorSpecOf, nextOccurrenceNumber, ownReflection, PLACING_COMMANDS, placedBomType, placementOf, resolveMirroredPlacements, wouldContainItself, type MirrorSpec, type OccurrenceState } from "./occurrences.js";
import { applyDir, applyPoint, IDENTITY_MAT, invertRigid, isIdentityMat, mulMat, placeFrame, translationMat, type Mat34 } from "../geom/placement.js";
import { capturedProfileRel, commonAncestor, losesPlacements, losesPlacementsText, pickedPlacement, placementChains, recordedFrame, sourceWorld, transformIn } from "./frames.js";
import { add, cross, dist3, dot, normalize, scale, sub, unit } from "../geom/vec3.js";
import { isContactCommand } from "./requirement-params.js";
import { applySectionStep, isSectionStep, type KeptSection } from "./section.js";
import { applyContactStep, evaluateRequirements, type IntendedContact, type RequirementVerdict } from "./requirements.js";
import { directionalGap, type DirectionalGap } from "./clearance.js";
import { compareBodies, type BodyComparison, type CompareBodiesOptions } from "./compareBodies.js";
import { isMeshBody, meshBody } from "../kernel/meshbody.js";
import { DEFAULT_CONVERT_TOLERANCE, importMeshFile, MESH_UNITS, MeshReadError, meshWarning, readMeshFile, type MeshImport, type MeshImportOptions, type MeshUnit } from "../mesh/import.js";
import type { TriMesh } from "../mesh/trimesh.js";
import { plainLook } from "../mesh/paint.js";
import { meshAssetFormat } from "./assets.js";
import { twistWallsError, wallsOf } from "./sweptWalls.js";
import { coilMotion, coilParamsError, coilSweep, coilWallsError } from "./coil.js";
import { ribParamsError, WALL_COMMANDS, wallSpec } from "./rib.js";
import { buildWalls, wallPieces } from "./ribWalls.js";
import { cornerCuts, takesCorner } from "./cornerCut.js";
import { coneProfile, isPrimitive, primitiveParamsError, PRIMITIVES, primitiveSolid, turnError, turnOf, wedgeMesh, wedgeRoles } from "./primitives.js";
import { planThread, sideOf, sizedWall, startOnFace, threadCutPlausible, threadGroove, threadOnWall, threadParamsError, threadPoint, threadRun, threadTools, threadWall, wallCutThrough, MAX_THREAD_TURNS, type ThreadGroove, type ThreadPlan, type ThreadWall } from "./threadcut.js";
import { counterboreTooDeep, holePointRole, holeRecessDepth, holeRevolveFrame, holeToolSection, resolveHoleSizing, sketchHolePoints, type ResolvedHoleSizing, type ThreadInfo } from "./hole.js";

/** Who a step result is for. */
type StepOf = Pick<StepResult, "stepId" | "command">;
/** A step that refused or broke: `error` says why. */
const stepFailed = (step: StepOf, error: string, fault?: Fault | null): { result: StepResult } => ({ result: { stepId: step.stepId, command: step.command, status: "failed", error, ...(fault ? { fault } : {}), memoHit: false } });
/** A step that did not run because something it reads did not build. */
const stepSkipped = (step: StepOf, error: string): { result: StepResult } => ({ result: { stepId: step.stepId, command: step.command, status: "skipped", error, memoHit: false } });
/** A step that waits for an answer: the reference it holds, `ref`, is gone, and `candidates` are what it could mean now. */
const stepConflict = (step: StepOf & Pick<FoldedStep, "intent">, ref: EntityRef, candidates: readonly string[], error: string): { result: StepResult } => ({
  result: {
    stepId: step.stepId,
    command: step.command,
    status: "conflict",
    conflict: { conflictKey: conflictKey(step.stepId, ref), ownerStep: step.stepId, ref: { ...ref }, phrase: step.intent, reason: "orphan", candidates },
    error,
    memoHit: false,
  },
});
/** A step taken off the path (what it reads is gone). */
const stepRetracted = (step: StepOf): { result: StepResult } => ({ result: { stepId: step.stepId, command: step.command, status: "retracted", memoHit: false } });

/** design.md: the memo is bounded (200 entries). Entries the current replay used are never evicted. */
const MEMO_LIMIT = 200;
/** The most points and radii of a sketch whose determined ones are read: that costs about as much as one more solve, seconds
 *  for a larger sketch that is one connected group, and the worker answers nothing while it runs. */
export const DETERMINED_MAX = 1000;
/** The most questions `freedoms()` asks (three per open point and two per open radius): each costs a rank of the whole sketch. */
export const FREEDOM_PROBES = 150;
/** Entries kept by the display-only caches of a sketch's profiles and what it determines. */
const DISPLAY_CACHE_LIMIT = 50;
/** NuoCAD's own steps that build nothing themselves and own the steps their builder generated, as an extension step
 *  does (the registry's `build`): file.insert_step, file.insert_mesh and component.insert_design. */
export const OWNER_COMMANDS: ReadonlySet<string> = new Set(["file.insert_step", "file.insert_mesh", INSERT_DESIGN]);
/** The steps an import generates, one body each: a STEP file's (file.import_body), a mesh file's (file.import_mesh) and a
 *  linked design's (file.import_design_body). */
export const IMPORT_COMMANDS: ReadonlySet<string> = new Set(["file.import_body", "file.import_mesh", DESIGN_BODY]);

/** STEP files whose bodies the replayer keeps read (stepFile), and mesh files kept imported (meshFile). */
const STEP_READS_LIMIT = 8;
/** STEP files whose top product the replayer keeps (stepRoot): a few strings each. */
const STEP_ROOTS_LIMIT = 1024;
/** Linked designs the replayer keeps built (designFile). */
const DESIGN_READS_LIMIT = 16;
/** A step's error text is cut to this many characters (describe). */
const ERROR_CHARS = 400;

export interface Conflict {
  readonly conflictKey: string;
  readonly ownerStep: string;
  readonly ref: EntityRef;
  readonly phrase: string;
  readonly reason: "orphan";
  /** Roles the referenced step exposes now, if it exists on the path. */
  readonly candidates: readonly string[];
}

export type StepStatus = "ok" | "failed" | "conflict" | "skipped" | "retracted";

export interface StepResult {
  readonly stepId: string;
  readonly command: string;
  readonly status: StepStatus;
  readonly error?: string;
  /** What the kernel says of a step it did not build (failures.ts), with the bodies it was asked about: getState leaves it
   *  out. */
  readonly fault?: Fault;
  /** Why a sketch edit failed, for a caller that acts on it: a dimension the sketch already determines can be placed
   *  driven instead. */
  readonly cause?: "determined" | "not_ported";
  /** A sketch edit refused as over-constraining: the constraints the solver named as conflicting with it. */
  readonly conflicting?: readonly string[];
  /** Why a step that built is refused as it lands or is amended (DesignOps.trial), though a design saved with it opens
   *  as it was. */
  readonly landRefusal?: string;
  readonly conflict?: Conflict;
  readonly bodyName?: string;
  /** What the step's references name: its body's faces, edges and corners, or for a step that changed several bodies (a
   *  cut across two), all of theirs, the primary body's first (StepPart). */
  readonly topology?: Topology;
  /** A step that changed several bodies: each body's part of `topology`, the primary body's first. */
  readonly bodies?: readonly { readonly name: string; readonly maker: string; readonly topology: Topology }[];
  /** A step that built but not quite as upstream would (a boolean whose result is in several pieces, kept as one body). */
  readonly warning?: string;
  /** Sketch steps: `curves` lists the sketch's curves on sketch.finish and the curves the op created on edits;
   *  `report` is the solve after the step; `created` on edits; `scaled` when a first dimension scaled the sketch; `dragged`
   *  on a sketch.drag; `trimmedPath` on a sketch.trim.path, without its removed pieces (ReplayState.removed). */
  readonly sketch?: { readonly report?: SolveReport; readonly curves: readonly string[]; readonly created?: Created; readonly scaled?: number; readonly dragged?: Dragged; readonly moved?: string; readonly trimmedPath?: Omit<TrimmedPath, "removed">; readonly pattern?: PatternMade; readonly merged?: string; readonly spatial?: SpatialMoved; readonly linked?: LinkedRefs; /** What the command answers beside (SketchEdit.reply). */ readonly reply?: Readonly<Record<string, unknown>>; /** The step changed nothing (SketchEdit.unchanged). */ readonly unchanged?: true };
  /** canvas.straighten: the turn it made, in radians. */
  readonly turned?: number;
  /** A surface extrude, engrave, pipe or sweep whose listed curves a later Break or Trim cut: the curves it swept or cut,
   *  each cut curve's pieces in its place (followSplits); what an edit dialog shows as picked. A sweep's `{sketch, curve}`
   *  entries stay in that form. Absent when that is its list. */
  readonly followed?: readonly (string | { readonly sketch: string; readonly curve: string })[];
  /** Tapped solid.hole and solid.thread: the threads this step records, cosmetic or modelled. Absent without one. */
  readonly threads?: readonly ThreadInfo[];
  /** solid.fillet's full round: the radius the two sides gave it (upstream radius_applied). */
  readonly radiusApplied?: number;
  /** body.repair: what was wrong with the body and what was done about it. */
  readonly repaired?: RepairReport;
  /** solid.shell, and a pattern of picked faces: the maker of the body it hollows or repeats them on, and the step that had last changed that body, which names the body's
   *  faces as they stood before it (also of a step that failed); `prefixed`: the roles it names with the maker's id before
   *  them (`<maker>:top` for `top`), as a boolean leaves them. */
  readonly shelled?: { readonly maker: string; readonly before: string; readonly prefixed: readonly string[] };
  /** A fillet or chamfer that found a picked edge under another name than it was picked by (edgePlaces.ts): the names its
   *  edges have now, in the picks' order. Absent when they are those it recorded. */
  readonly edges?: readonly EntityRef[];
  /** A fillet or chamfer that is not built: which of its picks, by their place in the list, name no edge that is found.
   *  `unknown` where the kernel failed on looking for them. */
  readonly edgesLost?: readonly number[] | "unknown";
  /** A step that lists steps whose bodies it takes (featureBodies.ts): the bodies it took from each. */
  readonly taken?: readonly FeatureBodies[];
  /** Component tree step results (C1): create, rename, delete, move_features, move_bodies. */
  readonly componentResult?:
    | { readonly kind: "create"; readonly component: string; readonly name: string; readonly parent: string }
    | { readonly kind: "rename"; readonly component: string; readonly name: string }
    | { readonly kind: "delete"; readonly deleted: readonly string[]; readonly features: readonly string[]; readonly kept: readonly string[]; readonly users: readonly string[] }
    | { readonly kind: "move_features"; readonly moved: readonly string[]; readonly component: string; readonly bodies: readonly string[] }
    | { readonly kind: "move_bodies"; readonly bodies: readonly string[]; readonly component: string };
  readonly memoHit: boolean;
}

/** What two closed bodies share: the intersection's volume, surface area, bounding box and centre of mass. */
export interface SharedVolume {
  readonly volume_mm3: number;
  readonly area_mm2: number;
  readonly bbox: { readonly min: Vec3; readonly max: Vec3 };
  readonly center: Vec3;
}

/** Triangles for a view to draw: xyz per vertex and three vertex indices per triangle (plain arrays, so they cross the
 *  runtime protocol as JSON). */
export interface EvidenceMesh {
  readonly positions: number[];
  readonly indices: number[];
}

export interface ReplayState {
  readonly steps: readonly StepResult[];
  /** Each body by name: its shape, the step that last built it, its maker (the step that made it a body: its identity,
   *  which a rename of the body does not change), and its owning component (`"root"` or a component's stepId). */
  /** `own`: on a state as the world shows it (worldState), a placed body's own name and body, on which its faces are
   *  named (the kernel's transform keeps the order of faces). */
  readonly bodies: ReadonlyMap<string, { readonly body: Body; readonly step: string; readonly maker: string; readonly component: string; readonly transferred?: boolean; readonly own?: { readonly name: string; readonly body: Body } }>;
  /** Created (non-root) components on the path, in creation order, by their `component.create` stepId. */
  readonly components: ReadonlyMap<string, Readonly<ComponentState>>;
  /** Name of the root component (the design itself; default "Untitled", changed by `component.rename` on root). */
  readonly rootName: string;
  /** The placements on the path (step A1), in creation order, by the stepId of the entry that made each: a component's
   *  first is its `component.create`'s. */
  readonly occurrences: ReadonlyMap<string, Readonly<OccurrenceState>>;
  /** Effective component of each step after any `component.move_features` (`"root"` or a component's stepId). */
  readonly stepComponent: ReadonlyMap<string, string>;
  /** Steps removed by `component.delete`. */
  readonly deletedSteps: ReadonlySet<string>;
  /** Steps of a deleted component that stay in the history, as something outside it uses them. */
  readonly keptByDeletes: ReadonlySet<string>;
  /** Per step that built a body, the maker of the body it built (a join's, the target's). */
  readonly makerOf: ReadonlyMap<string, string>;
  /** Per maker whose body a step removed (a boolean consumed it), that step. */
  readonly consumedBy: ReadonlyMap<string, string>;
  /** Per step that built bodies, each body as that step built it with its part of the step's topology (StepPart): what a
   *  `{step, role}` reference of a later step names, read where it stood (component.paste_new rebinds references on a
   *  frozen body, src/ops/pastenew.ts). */
  readonly parts: ReadonlyMap<string, readonly StepPart[]>;
  /** Per maker, what happened to its body in log order (Ctx.bodyHistory, whatever names it had): each shape a step gave
   *  it, each move to another component, its removal (`body` null). component.paste_new reads where a body was and what
   *  changed it outside the copied tree (src/ops/pastenew.ts bodyTimelinesOf). */
  readonly history: ReadonlyMap<string, readonly BodyEvent[]>;
  /** What each step does to a body it changes (materialChange). */
  readonly material: ReadonlyMap<string, MaterialChange>;
  /** Ctx.motions: what carries a face, edge or corner read off a body when a step built it to where the body is now. */
  readonly motions: ReadonlyMap<string, readonly BodyMotion[]>;
  /** Per step that made a copy of a body, which keeps the names of its faces, the maker of that body (Ctx.copied). */
  readonly copied: ReadonlyMap<string, string>;
  /** Per solid.split_piece step that built, the place in the log of the split whose piece it is. */
  readonly splitOf: ReadonlyMap<string, number>;
  readonly conflicts: readonly Conflict[];
  /** The sketch.create step whose sketch is open for editing (created on the path, not yet finished). */
  readonly openSketch: string | null;
  /** Every sketch on the path by its sketch.create step, with solved positions once finished; for display only. */
  readonly sketches: ReadonlyMap<string, Readonly<SketchState>>;
  /** What this pass decided for steps whose entries record no decision, by step: what an append records. */
  readonly decided: ReadonlyMap<string, Decided>;
  /** Per sketch.trim.path step that trimmed on this pass, the pieces it removed as polylines: its reply only
   *  (OpResult.removed), kept out of the steps so a document's state does not carry every past path's polylines. */
  readonly removed: ReadonlyMap<string, TrimmedPath["removed"]>;
  /** Per sketch.project step that built on this pass, the sketch as the step left it: what its links held before the steps
   *  after it, which a freeze of the projection records. */
  readonly projected: ReadonlyMap<string, Readonly<SketchModel>>;
  /** Per sketch.fit_curves_to_section step, the body its section was cut from as it stands at the step's place now, or why
   *  there is none: what sketch.section_deviation measures the step's curves against. */
  readonly sectioned: ReadonlyMap<string, SectionSource | { readonly error: string }>;
  /** The canvases (reference images) the canvas steps on the path leave, by canvas.insert step id, in the order they
   *  were inserted (canvasops.ts). They build no geometry: the bodies and sketches never read them. */
  readonly canvases: ReadonlyMap<string, Readonly<CanvasState>>;
  /** The construction planes on the path (constructplane.ts), by the step that makes each, in log order. */
  readonly planes: ReadonlyMap<string, Readonly<PlaneState>>;
  /** The construction axes and points on the path (construct.ts), as `planes`. */
  readonly axes: ReadonlyMap<string, Readonly<AxisState>>;
  readonly points: ReadonlyMap<string, Readonly<PointState>>;
  /** The design properties the property steps on the path leave (metadata.ts): the design's `metadata` object, its keys
   *  sorted. They build no geometry. */
  readonly metadata: Metadata;
  /** The design's parameters, as the parameter steps on the path leave them (parameters.ts). Design-wide: folded before
   *  any other step runs, so every step's expressions read the same table. */
  readonly parameters: ParamTable;
  /** The pairs saved as touching or overlapping by design (requirements.ts, assembly.intended_contact.*), in the order
   *  saved. They build no geometry. */
  readonly contacts: readonly IntendedContact[];
  /** The saved Section Analyses (section.ts), in the order they were made. */
  readonly savedSections: readonly KeptSection[];
  /** Each requirement on the path as this pass found it (requirements.ts), evaluated against the end of the path. */
  readonly requirements: readonly RequirementVerdict[];
  /** Threads recorded by tapped holes and solid.thread on live bodies (body name updated on rename, removed if body is
   *  gone). */
  readonly threads: readonly ThreadInfo[];
  /** Where the plain holes of live bodies were drilled from (ThreadInfo.plain); not whether their walls are still there. */
  readonly drilled: readonly ThreadInfo[];
  /** The looks the appearance steps on the path give (appearance.ts): bodies by maker, faces, components by id. They
   *  build no geometry. */
  readonly appearances: Readonly<Appearances>;
  /** Each body's faces, edges and corners as they are named now, by its name. */
  readonly named: ReadonlyMap<string, Topology>;
  /** What the material steps on the path give (materials.ts): the design's materials, the bodies' by maker, the bodies left
   *  out of the mass, the mass overrides by component. They build no geometry. */
  readonly materials: Readonly<MaterialTable>;
  /** What each body shows, by its name (appearance.ts BodyLooks): only bodies that show a look of the design's. */
  readonly looks: ReadonlyMap<string, BodyLooks>;
}

/** The sketch edits whose run reads the sketch's plane and its component's placement (world points and motions). */
const THREE_D_PLACED: ReadonlySet<string> = new Set(["sketch.point3d", "sketch.line3d", "sketch.arc3d", "sketch.spline3d", "sketch.spline3d.control_point", "sketch.move"]);

/** What a sketch is drawn on (SketchState.drawnOn). */
export interface DrawnOn {
  readonly what: "face" | "plane";
  readonly component: string;
  readonly frame: Frame;
  readonly by: Mat34 | null;
  /** Which placement of its component, where the sketch's plane names one. */
  readonly path?: readonly string[];
}

export interface SketchState {
  readonly stepId: string;
  /** Its plane in its component's coordinates; `component.move_features` takes it along into another component's. */
  frame: Frame;
  /** Owning component (`"root"` or a component's stepId); updated by `component.move_features`. */
  component: string;
  /** Drawn on a face or a construction plane: that one's component, its plane there, and the placement that carries it
   *  into the sketch's component (null: none, as within one component). */
  drawnOn?: DrawnOn;
  /** The memo holds the same object, and so do the states of other replays: it is never changed once its step has run. A
   *  step that changes the sketch copies it first and puts the copy here (sketchEdit). */
  model: SketchModel;
  /** sketch.finish ran on it: no more geometry goes in. */
  closed: boolean;
  /** Closed and solved: consumers may build from it. */
  finished: boolean;
  /** The last solve: after the latest edit, or the finish. */
  report: SolveReport;
  /** The replay's chain hash of the sketch as it is now: equal hashes, equal models (display caches key on it). */
  hash: string;
}

/** What a body step made: each body it built or changed, and each it removed (`body` null: a boolean consumed it). */
interface Outcome {
  /** `motion`: a body the step moved where it is (solid.move), and how, in its component's coordinates. `component`: the
   *  one a new body goes into, where that is not the step's (a pattern's copy stays in its original's). */
  readonly changes: readonly { readonly name: string; readonly maker: string; readonly body: Body | null; readonly topology?: Topology; readonly motion?: Mat34; readonly component?: string }[];
  /** The body the step reports (StepResult.bodyName and topology): an extrude's or a combine's target. */
  readonly primary?: string;
  readonly warning?: string;
  /** Why the call or an edit that lands this is refused, where a step that an earlier step's edit brought there
   *  still builds, with a warning (StepResult.landRefusal). */
  readonly landRefusal?: string;
  readonly threads?: readonly ThreadInfo[];
  /** Removed bodies whose material another one holds now, by their makers: a join's, or an intersect's tools. Their
   *  threads go to it. */
  readonly absorbed?: readonly { readonly into: string; readonly makers: readonly string[] }[];
  /** StepResult.radiusApplied. */
  readonly radiusApplied?: number;
  /** StepResult.repaired. */
  readonly repaired?: RepairReport;
  /** An import's: what the file paints the body it made with (appearance.ts ImportedPaint). */
  readonly paint?: ImportedPaint;
  /** A linked design's body: what it is made of and weighs there. */
  readonly weighs?: Pick<LinkedBody, "material" | "leftOut" | "mass">;
  /** A split's: its pieces in their order, the body itself first (Ctx.splitPieces); `fresh` where the step recorded none. */
  readonly split?: { readonly pieces: readonly SplitMade[]; readonly fresh: boolean; readonly facing: readonly (Vec3 | null)[] };
  /** What the step did to bodies that were there before it, for a pattern to do again at other places. */
  readonly applied?: readonly Applied[];
}

/** One thing a step did to bodies, kept beside its result (Outcome.applied) so a pattern of features can do it again at
 *  other places (upstream feature_tools): its coordinates are those of component `component`. */
type Applied = {
  /** How the names of its faces begin, after the maker of the body they are on: the step, or a pattern's copy of one. */
  readonly label: string;
  readonly component: string;
} & (AppliedTool | AppliedHole | AppliedBlend);

/** The bodies a step's tool names (their makers), or the component whose every body it may change. */
type AppliedOn = readonly string[] | { readonly component: string };

/** A body joined to others, or cut from them. `again`: what it is at another place, where it reaches as far as the bodies
 *  there do (Through All); null where that is the same shape moved. */
interface AppliedTool {
  readonly kind: "tool";
  readonly op: "join" | "cut";
  readonly on: AppliedOn;
  readonly tools: readonly RoledBody[];
  readonly again?: (m: Mat34, bodies: readonly { min: Vec3; max: Vec3 }[]) => { body: Body; topology: Topology } | null;
}

/** Holes, drilled again from the face at each place. `side`: the sketch's normal for holes at its points, which run into
 *  the material on either side of it (`flip`: out of it). */
interface AppliedHole {
  readonly kind: "hole";
  readonly on: AppliedOn;
  readonly spec: HoleSpec;
  readonly spots: readonly HoleSpot[];
  readonly side?: { readonly normal: Vec3; readonly flip: boolean };
  readonly tools: readonly Body[];
}

/** Edges of the body `body` rounded (`size` a radius) or cut back, by their middles. */
interface AppliedBlend {
  readonly kind: "blend";
  readonly body: string;
  readonly size: ChamferSize | number;
  readonly mids: readonly Vec3[] | "all";
}

/** What every spot of a hole step is drilled with. */
interface HoleSpec extends Pick<ResolvedHoleSizing, "diameter" | "form" | "thread" | "clearance"> {
  /** How deep; through everything ahead without it, or to each spot's own `to`. */
  readonly depth?: number;
  /** Measured from the spot itself, wherever the material begins (`from_position`). */
  readonly fromPosition: boolean;
}

/** Where a hole ends (To Object). */
type HoleEnd = { readonly kind: "point"; readonly point: Vec3 } | { readonly kind: "plane"; readonly origin: Vec3; readonly normal: Vec3 };

/** One place a hole is drilled at, and which way. */
interface HoleSpot {
  readonly at: Vec3;
  readonly dir: Vec3;
  /** The sketch point it is at. */
  readonly point: string | null;
  readonly to?: HoleEnd;
  /** Whose hole it is (Applied.label), where not the step's own. */
  readonly label?: string;
}

/** A hole's tool at one spot; its faces' names wait for the body they are cut into. */
interface SpotTool {
  readonly spot: HoleSpot;
  readonly body: Body;
  readonly faceRoles: readonly string[];
  readonly depth: number;
  readonly finiteDepth: boolean;
}

/** One piece a split made: what the split records of it, and its body (null: a piece it recorded and makes no more). */
interface SplitMade {
  readonly record: SplitPiece;
  readonly made: { readonly body: Body; readonly topology: Topology } | null;
}

/** What the pieces of a split take over from the body it cut, as it was then (Replayer.pieceCarries). */
interface SplitCarried {
  readonly look: Look | null;
  readonly faces: readonly { readonly role: string; readonly point: Vec3; readonly look: Look }[];
  readonly paint: ImportedPaint | null;
  readonly threads: readonly ThreadInfo[];
}

/** What a step picked as a place (Replayer.stepPick): the point, which way a flat face, a round edge or a plane faces, the
 *  axis of a round edge or face, and the body it is on, by its maker. */
interface StepPick {
  readonly kind: "point" | "circle" | "face" | "round" | "curved" | "plane";
  readonly at: Vec3;
  readonly way?: Vec3;
  readonly line?: { readonly origin: Vec3; readonly dir: Vec3 };
  readonly frame?: Frame;
  readonly maker?: string;
}

/** A face a step names, on the body `on` of the step it is named on: its number there, a point inside it, and that body's
 *  maker and name (pickedFaces). `what` names it in a message. */
interface PickedFaceAt {
  readonly at: Vec3;
  readonly maker: string;
  readonly name: string;
  readonly role: string;
  readonly on: Body;
  readonly index: number;
  readonly what: string;
}

interface Memo {
  result: StepResult;
  /** A body step: what it made (buildBodies), and the names of the bodies it met as it met them (a hit under other names
   *  renames them). */
  outcome?: Outcome;
  names?: readonly string[];
  /** Sketch edits and sketch.finish: the solved model, restored on a hit instead of editing and solving again. Shared
   *  with the sketch's state, not copied (SketchState.model). */
  model?: SketchModel;
  /** A sketch edit decided on that pass: what its append records. */
  decided?: SketchDecision;
  /** A sketch.trim.path: the curves it trimmed or deleted that were there before it (trimmedBefore), and the pieces it
   *  removed (the reply of an append that finds the run its preview built). */
  trimmed?: readonly string[];
  removed?: TrimmedPath["removed"];
  /** What a sketch edit's solves asked for the sketch as it was last solved (lastSolved), and what they were given. That
   *  comes from the log, which the key does not hold, so a hit counts only while the answers are the same. */
  from?: readonly AskedSolved[];
  /** The replay that last used the entry. */
  gen: number;
}

/** What a trial run (cadops.ts trial) knows of the step it tries. */
export interface TrialStart {
  readonly stepId: string;
  /** What the step it decides afresh starts from: where the free side of an amended dimension is, or the contents a
   *  sketch.replace puts in. */
  readonly start?: DimensionStart | SketchClip;
  /** An amended step as it was. Absent for a new one. */
  readonly was?: FoldedStep;
  /** The step lands or is edited now, and holds nothing yet that would refuse it: a pipe whose path rules it out is refused
   *  before the kernel builds it, as reading the volume of what it builds may never end. */
  readonly landing?: true;
}

interface Ctx {
  sketches: Map<string, SketchState>;
  /** Per step that built a body, its primary body (name, shape), the topology its references name (every body it changed,
   *  the primary's first) and each body's part of it. */
  bodyOfStep: Map<string, { body: Body; name: string; topology: Topology; hash: string; parts: readonly StepPart[] }>;
  stepHash: Map<string, string>;
  /** Steps on the effective path and not retracted (by an entry, by a resolution as replay goes, or with their sketch: a
   *  sketch's own steps leave with its retracted sketch.create, noSketch). */
  onPath: Set<string>;
  /** Sketches whose sketch.create a resolution's retract took off on this pass (the face it sat on is gone): their own
   *  steps leave with them, as with a sketch.create retracted by an entry (noSketch). */
  sketchesOff: Set<string>;
  openSketch: SketchState | null;
  bodies: Map<string, { body: Body; step: string; maker: string; component: string; transferred?: boolean }>;
  components: Map<string, ComponentState>;
  rootName: string;
  occurrences: Map<string, OccurrenceState>;
  /** The placements a mirror derives from their source (occurrences.ts MirrorSpec), resolved after every step. */
  mirrored: Map<string, MirrorSpec>;
  /** Where each mirrored placement stands while this pass runs: where the pass before put it (none on the first pass:
   *  the identity), as upstream's occurrence holds the transform its last follow_mirrors gave it. */
  mirrorSeeds: ReadonlyMap<string, Mat34>;
  readonly trialStart: TrialStart | undefined;
  /** Whether a step of this pass read one component's geometry from another's frame (relativeFrame, a recorded profile
   *  frame): only then can a mirrored placement that moved at the end change what the pass built. */
  placementsRead: boolean;
  stepComponent: Map<string, string>;
  /** Components whose parent was retracted/deleted on this pass: their descendants and steps retract transitively. */
  componentsOff: Set<string>;
  deletedSteps: Set<string>;
  /** The components component.delete steps removed on this pass, so a later delete releases the steps an earlier one kept
   *  once nothing outside uses them any more (decision 63). */
  deletedComponents: Set<string>;
  /** The steps component.delete steps kept on this pass (decision 63): a later delete counts them again but names only
   *  what it keeps itself. */
  keptByDeletes: Set<string>;
  /** ReplayState.makerOf. */
  makerOf: Map<string, string>;
  /** Per maker step, the name its body has on this pass (its extrude's `name` as amended). */
  makers: Map<string, string>;
  /** Each body's topology, as the step that built it named its faces (a boolean names its operands' faces by them). */
  topologyOf: Map<Body, Topology>;
  /** Per step that built, what it did to bodies before it (Outcome.applied; empty for one that has nothing to repeat). */
  applied: Map<string, readonly Applied[]>;
  /** Per body name a boolean removed (a tool it consumed, a body a cut emptied), the step that removed it. */
  consumed: Map<string, string>;
  /** Each body name's shapes as its steps built them, with each step's place in the log: a step that reads a body (a
   *  projection, a sketch on a face) reads it as it stood at the step's own place in the log (bodyAt), even when replay
   *  runs the step later, after a session it waits for. */
  bodyHistory: Map<string, BodyAt[]>;
  /** Per maker, the in-place moves of its body in the order they ran (solid.move): a reference names a face by the step
   *  that built it, and is read where these carried it (builtAt). */
  motions: Map<string, BodyMotion[]>;
  /** ReplayState.copied. */
  copied: Map<string, string>;
  /** Per split that built, the further pieces it recorded by the solid.split_piece step whose body each is. */
  splitPieces: Map<string, { readonly source: string; readonly component: string; readonly pieces: ReadonlyMap<string, SplitMade>; readonly carried: ReadonlyMap<string, SplitCarried> }>;
  /** Each step's place in the log. */
  order: Map<string, number>;
  decided: Map<string, Decided>;
  /** Per sketch, the counters past every id a recorded decision on the path minted (floorOf). */
  floors: Map<string, Record<string, number>>;
  /** Per step without a record of its own, the counters past every id the steps before it on its sketch recorded. */
  floorsBefore: Map<string, Record<string, number>>;
  /** Per sketch, the curves edits that record no decision made on this pass (a trim's pieces, a fillet's arc): their ids
   *  change when an earlier amend mints above the path's floor, so a trim along a path neither records nor compares them. */
  unstable: Map<string, Set<string>>;
  /** ReplayState.removed. */
  removed: Map<string, TrimmedPath["removed"]>;
  /** ReplayState.projected, filled as the pass runs. */
  projected: Map<string, Readonly<SketchModel>>;
  /** ReplayState.sectioned, filled as the pass runs. */
  sectioned: Map<string, SectionSource | { readonly error: string }>;
  /** Per Break Link step, the Project steps that kept geometry because it frees their links (detachedRefs), and what each
   *  would have been without it: should the Break Link not succeed, they are that instead (replay's run loop). */
  relied: Map<string, { step: string; result: StepResult }[]>;
  /** Per step that lists steps (featureBodies.ts), the makers of the bodies it took. */
  taken?: Map<string, readonly string[]>;
  /** The steps of an edited sketch that read a body as it stood before a later move of it (replayPass openEdited). */
  readsBefore?: Set<string>;
  /** The sketch steps that read a body while an earlier step that changes bodies still waited, with those steps and what the
   *  step read (replayPass staleOutlines). */
  readEarly?: Map<string, { readonly passed: readonly FoldedStep[]; read?: ReadRefs }>;
  /** The waiting component moves a sketch step was read as if they had run (moveTakes), and those known to fail. */
  countedMoves: Set<string>;
  failingMoves: ReadonlySet<string>;
  /** ReplayState.canvases. */
  canvases: Map<string, CanvasState>;
  /** ReplayState.planes, .axes and .points. */
  planes: Map<string, PlaneState>;
  axes: Map<string, AxisState>;
  points: Map<string, PointState>;
  /** ReplayState.metadata. */
  metadata: Record<string, unknown>;
  /** ReplayState.parameters. */
  parameters: ParamTable;
  /** The parameter values the steps' expressions read, worked out again when a named driven dimension gets measured. */
  paramValues: { readonly known: string; readonly ev: Evaluated } | null;
  /** ReplayState.contacts. */
  contacts: IntendedContact[];
  /** ReplayState.savedSections. */
  savedSections: KeptSection[];
  /** ReplayState.appearances. */
  appearances: Appearances;
  /** ReplayState.materials. */
  materials: MaterialTable;
  /** What the pass's steps do to `materials`, each at its step's place in the log (materialsAt): applied in that order at
   *  the end of the pass, as a body and its copies may be built after later steps (a sketch opened again). */
  readonly materialChanges: { readonly at: number; readonly apply: (t: MaterialTable) => void }[];
  /** What each import step's file paints its body with, by the step (the body's maker). */
  importedPaint: Map<string, ImportedPaint>;
  /** Threads recorded by tapped holes and solid.thread so far. */
  threads: ThreadInfo[];
}

/** What the replayer read of a STEP asset: the kernel's bodies, the names in its text (read once with it), each body's
 *  colours (`paints`, by the kernel's order), how many solids the text names that the kernel did not bring (OCCT drops a
 *  solid it cannot read without a word), what else its text says was guessed or left out (stepNotes), and its product
 *  tree with the plan an import brings it in by (stepAssemblyPlan): null for a file that places no product in
 *  another, `{error}` when the tree cannot be followed or disagrees with the kernel's bodies (the import comes in flat). */
export type StepFileRead = StepRead & { readonly missing: number; readonly text: StepText; readonly notes: readonly string[]; readonly paints: readonly (StepPaint | null)[]; readonly plan: StepPlan | { readonly error: string } | null };

/** What a STEP file reads otherwise with its units' factors (Replayer.unitsRead). */
export type UnitsRead = "shapes" | "placements" | null;

/** A sketch as it was last solved (Replayer.lastSolved), and what holds it (heldBy). */
interface LastSolved {
  readonly model: SketchModel;
  readonly held: string;
}

/** A question for the last solved state: what held the sketch that asked, and the hash of the state it was given. */
interface AskedSolved {
  readonly held: string;
  readonly hash: string | null;
}

/** The measures kept per body for its places (measurePlaced): a part placed this often in one design is read in full
 *  without measuring it again; a place moved since falls out last-read first. */
const PLACED_MEASURES = 1024;

export class Replayer {
  /** Keyed by the full memo key (it includes the stepId), so both sides of an undo/redo stay cached. */
  private memo = new Map<string, Memo>();
  private gen = 0;
  /** Bodies are immutable once built, so their measures are computed once. */
  private readonly measures = new WeakMap<Body, Measures>();
  /** A mirror image's source body, with the plane it was reflected in, in the source's coordinates (meetsMirrorSource). */
  private readonly mirrored = new WeakMap<Body, { readonly source: Body; readonly plane: { readonly origin: Vec3; readonly normal: Vec3 } }>();
  private readonly placedMeasures = new WeakMap<Body, Map<string, Measures>>();
  private readonly placedBodies = new WeakMap<Body, Map<string, Body>>();
  /** A body's display triangles for an outline (outlineMesh). */
  private readonly outlines = new WeakMap<Body, Pick<DisplayTessellation, "positions" | "indices">>();
  /** A body's faces as the kernel names them now, read once per body (a requirement's faces are looked up on every
   *  replay). */
  private readonly topologies = new WeakMap<Body, Topology>();
  /** What picked faces of a body close in (faceSet), by the faces and their names. */
  private readonly faceSets = new WeakMap<Body, Map<string, { readonly value: FaceSetTool | FaceSetRefusal } | { readonly failure: KernelFailure }>>();
  /** Reads of a pair of bodies (a distance, an overlap), by the two bodies and what was read. */
  private readonly pairCache = new WeakMap<Body, WeakMap<Body, Map<string, unknown>>>();
  /** The 3D curves a sketch's steps took from the design (spaceCurves.ts), by the first body they read and the rest of
   *  what they were made of: bodies never change, and every replay asks again. */
  private readonly spaceMade = new WeakMap<object, Map<string, unknown>>();
  private readonly bodyNumbers = new WeakMap<Body, number>();
  private bodiesNumbered = 0;
  private readonly recallSpace: Recall = (bodies, key, build) => {
    const number = (b: Body) => this.bodyNumbers.get(b) ?? (this.bodyNumbers.set(b, ++this.bodiesNumbered), this.bodiesNumbered);
    const at: object = bodies[0] ?? this.spaceMade, k = hash([bodies.map(number), key]);
    let own = this.spaceMade.get(at);
    if (!own || own.size > 500) this.spaceMade.set(at, (own = new Map()));
    if (!own.has(k)) own.set(k, build());
    return own.get(k) as ReturnType<typeof build>;
  };
  /** What the constraints determine, by sketch content (display only, so a small cache). */
  private readonly determinations = new Map<string, Determination | null>();
  private readonly wireSolves = new Map<string, WireSolveReport | null>();
  /** Which coordinates are free, by sketch content (reads only, so a small cache). */
  private readonly freedomCache = new Map<string, Freedoms | null>();
  private readonly profileCache = new Map<string, ProfileResult>();
  /** What the kernel says of a tapered extrude that builds past where its profile closes (pastClosing), by sketch content,
   *  the profiles taken and the extent. */
  private readonly closingCache = new Map<string, string | null>();
  /** The self-crossing outlines of a sketch that bound several of the profiles "every profile" takes, by sketch content. */
  private readonly crossingCache = new Map<string, ReturnType<typeof crossingRegions>>();

  /** The kernel's reads of a body (an edge's curve, a face, a section, an outline), cached per body: bodies are
   *  immutable, and a Project step reads its sources again on every replay. */
  private readonly readCache = new WeakMap<Body, Map<string, unknown>>();
  /** Functions alone, into which heldBodies (held.ts) does not follow: they lead to the kernel, which has the bodies of
   *  other designs too. */
  private readsMade?: Kernel;

  /** A sketch after one of its steps in an earlier design (sketchAt), by the last entry of that design's path and the
   *  step: entries never change, so neither does what they make. */
  private earlierSketches = new WeakMap<LogEntry, Map<string, LastSolved | null>>();
  /** Set in a replayer that runs an earlier design without its solves being given their last solved state: whether one of
   *  them asked for it (sketchAt). */
  private unaided: { asked: boolean } | null = null;
  /** What the solver threw first in this replayer's solves, for whoever made it for one replay (sketchAt). */
  private threw: unknown;

  /** The design's STEP files, by asset name (useAssets). */
  private assetBytes: (name: string) => Uint8Array | undefined = () => undefined;
  /** What the kernel read of a STEP file, by asset name and which way up: the file is fixed by its hash, so it is read once
   *  (a small cache: each entry holds every body of the file). */
  private readonly stepReads = new Map<string, StepFileRead | { readonly error: string }>();
  /** A mesh file's meshes as imported with a unit, a gap and an up axis (meshFile): fixed by the file's hash and those. */
  private readonly meshReads = new Map<string, MeshImport | { readonly error: string }>();
  /** The designs linked in this one as built from their files with the values a link gives (designFile), by asset and
   *  values, and what each gives the components made of it, kept apart as stepRoots is. */
  private readonly designReads = new Map<string, DesignFileRead>();
  private readonly designProperties = new Map<string, DesignProperties>();
  /** Builds a linked design (DesignOps.readLinked, set by DesignOps), and how many designs this one is linked in. */
  designReader: ((bytes: Uint8Array, values: LinkValues, inner: Replayer) => DesignFileRead) | null = null;
  private depth = 0;
  /** The part properties each STEP asset's top product gives (step.ts stepPartProperties of StepText.root, its values
   *  capped): a few short strings a file, kept apart from stepReads (taken from it when the file was read there, else
   *  read from the text alone) so an import's part properties never make the kernel read a file again. */
  private readonly stepRoots = new Map<string, ReturnType<typeof stepPartProperties>>();
  /** What each STEP asset reads otherwise with its units' factors (unitsRead). */
  private readonly unitReads = new Map<string, UnitsRead>();

  /** The checks a call runs on a step's values (cadops.ts loadedParamsError), run on the numbers a step's expressions come
   *  to: a parameter change that takes a value out of its range fails the step, as the call would be refused. */
  valueCheck: ((command: string, params: Record<string, unknown>) => string | null) | null = null;

  constructor(
    private readonly kernel: Kernel,
    private readonly solver: SketchSolver,
    /** How many entries the memo holds before the stale ones go (evictStale). */
    private readonly memoLimit = MEMO_LIMIT,
  ) {}

  /** A replayer of its own that starts with what this one has built, for a look at another state of the design
   *  (designState.ts): a step the two states share gives the very same body, and nothing here is evicted for it. It keeps
   *  all it builds, so it is let go after use. */
  fork(): Replayer {
    const f = new Replayer(this.kernel, this.solver, Infinity);
    f.gen = this.gen;
    for (const [k, m] of this.memo) f.memo.set(k, { ...m });
    for (const [k, r] of this.stepReads) f.stepReads.set(k, r);
    for (const [k, r] of this.meshReads) f.meshReads.set(k, r);
    for (const [k, r] of this.designReads) f.designReads.set(k, r);
    for (const [k, r] of this.designProperties) f.designProperties.set(k, r);
    f.designReader = this.designReader;
    f.depth = this.depth;
    f.assetBytes = this.assetBytes;
    f.valueCheck = this.valueCheck;
    f.earlierSketches = this.earlierSketches;
    return f;
  }

  /** A replayer that has built nothing, in place of this one: for after the kernel started again, when every body this one
   *  holds is gone and what it noted of its last calls may be the crash's doing. */
  afresh(): Replayer {
    const r = new Replayer(this.kernel, this.solver, this.memoLimit);
    r.designReader = this.designReader;
    r.depth = this.depth;
    r.assetBytes = this.assetBytes;
    r.valueCheck = this.valueCheck;
    return r;
  }

  /** A replayer for a design linked in this one's. */
  within(): Replayer {
    const r = new Replayer(this.kernel, this.solver);
    r.designReader = this.designReader;
    r.depth = this.depth + 1;
    return r;
  }

  /** What crashed the kernel, so that it is not run a third time. */
  get crashes(): Crashes {
    return crashesOf(this.kernel);
  }

  /** A STEP import's component takes the part number, description and revision of the file's top product (owner,
   *  2026-12-20; step.ts stepPartProperties), as the import's step lands, so a component.metadata.set after it changes
   *  them and an amend to another file reads them again. A value too long (MAX_IMPORTED_TEXT_BYTES) is left out. */
  private importPartProperties(step: FoldedStep, ctx: Ctx): void {
    const own = step.decided?.["component"];
    const c = typeof own === "string" ? ctx.components.get(own) : undefined;
    const path = step.params["path"];
    if (!c || typeof path !== "string") return;
    for (const [key, value] of Object.entries(this.stepProperties(path))) applyComponentMetadataStep({ component: own, [key]: value }, c);
  }

  /** The part properties the STEP asset `name` gives its import (stepPartProperties of its top product, cached in
   *  stepRoots), or none when the design holds no such asset. */
  private stepProperties(name: string): ReturnType<typeof stepPartProperties> {
    const known = this.stepRoots.get(name);
    if (known) return known;
    // The import's file.import_body steps have most often read the file's text already.
    const read = this.stepReads.get(`${name}\u0000z`) ?? this.stepReads.get(`${name}\u0000y`);
    let root: StepFileProduct | null;
    if (read && "text" in read) root = read.text.root;
    else {
      const bytes = this.assetBytes(name);
      if (!bytes) return {};
      root = readStepText(bytes).root;
    }
    const properties = stepPartProperties(root);
    this.stepRoots.set(name, properties);
    while (this.stepRoots.size > STEP_ROOTS_LIMIT) this.stepRoots.delete(this.stepRoots.keys().next().value!);
    return properties;
  }

  /** Where file.import_body and file.import_mesh steps read their files: the design's assets (cadops passes its
   *  AssetStore). */
  useAssets(bytes: (name: string) => Uint8Array | undefined): void {
    this.assetBytes = bytes;
  }

  /** What of the STEP asset `name` reads otherwise once its units are read by their factors (stepUnits.ts, upstream
   *  #40672): the shapes' sizes, only the placements, or nothing (most files). */
  unitsRead(name: string): UnitsRead {
    const known = this.unitReads.get(name);
    if (known !== undefined) return known;
    const bytes = this.assetBytes(name);
    if (!bytes) return null;
    const units = stepUnits(bytes);
    const read = units && (units.shapes ? "shapes" : "placements");
    this.unitReads.set(name, read);
    return read;
  }

  /** Whether an import with `params` reads its file's units as builds before upstream's #40672 did, where that gives its
   *  bodies another size. */
  readsOldUnits(params: Readonly<Record<string, unknown>>): boolean {
    return params["complex_unit_factors"] !== true && this.unitsRead(String(params["path"])) === "shapes";
  }

  /** The bodies the STEP asset `name` holds, turned `up` (the kernel's readStep), read once per file; why not, when the
   *  design holds no such asset or the kernel cannot read it. `factors`: its units read by their factors, as an import
   *  that records `complex_unit_factors` reads them; false: as builds before upstream's #40672 did. */
  stepFile(name: string, up: StepUp, frame: StepFrame, factors: boolean): StepFileRead | { readonly error: string; readonly failure?: KernelFailure } {
    // Most files read the same either way: one read serves old and new imports.
    const anew = factors && this.unitsRead(name) !== null;
    const key = `${name}\u0000${up}\u0000${frame}${anew ? "\u0000factors" : ""}`;
    const known = this.stepReads.get(key);
    if (known) {
      // Most recently used last, so the oldest goes first.
      this.stepReads.delete(key);
      this.stepReads.set(key, known);
      return known;
    }
    const file = this.assetBytes(name);
    if (!file) return { error: `the design holds no STEP file ${name}: put its bytes in first (the runtime's asset.add request)` };
    const units = anew ? stepUnits(file) : null;
    const bytes = units?.bytes ?? file;
    let read: ReturnType<Replayer["stepFile"]>;
    try {
      const shapes = this.kernel.take({ op: "readStep", file: bytes, up, frame });
      // OCCT leaves out a solid it cannot read (a shell it cannot find, an entity it does not know) and says nothing: the
      // solids the text names and the reader did not bring are counted, so the import says so.
      const full = readStepText(bytes);
      // Each body's colours are read now, and the instances they came from let go: a cached read keeps no copy of the
      // file's styles (their texts would keep the whole decoded file alive).
      const paints = stepPaints(full, shapes.shapes.map((x) => ({ entity: x.entity, faceCount: x.topology.faces.length })));
      const { styling: _styling, ...text } = full;
      const notes = stepNotes(bytes);
      // The product tree, in the file frame (where the kernel's placements are the file's): the plan an import follows.
      let plan: StepFileRead["plan"] = null;
      if (frame === "file") {
        const tree = readStepAssembly(bytes, units?.lengths);
        plan = tree && !("error" in tree) ? stepAssemblyPlan(tree, shapes.shapes.map((x) => x.entity), shapes.shapes.map((x) => x.location)) : tree;
      }
      // The free curves OCCT made edges of are said by name, not counted again among the loose ones.
      read = { ...shapes, leftOut: shapes.leftOut === notes.curves ? 0 : shapes.leftOut, text, paints, plan, notes: notes.notes, missing: Math.max(0, text.solidNames.length - shapes.shapes.filter((x) => x.solid).length) };
    } catch (e) {
      if (!(e instanceof KernelFailure)) throw e;
      const why = stepNotes(bytes).nothing;
      read = { error: `the STEP file cannot be read: ${e.detail}${why ? ` (${why})` : ""}`, failure: e };
    }
    this.stepReads.set(key, read);
    while (this.stepReads.size > STEP_READS_LIMIT) this.stepReads.delete(this.stepReads.keys().next().value!);
    return read;
  }

  /** The meshes of the mesh asset `name` as imported with `options` (src/mesh/import.ts: scaled to mm, stood up, welded,
   *  oriented and checked), done once per file and options (decision 42: the welded mesh is not stored, the file is); why
   *  not, when the design holds no such asset or the file cannot be read or imported so. */
  meshFile(name: string, options: MeshImportOptions): MeshImport | { readonly error: string } {
    const key = `${name}\u0000${options.units ?? ""}\u0000${options.gap}\u0000${options.up ?? ""}`;
    const known = this.meshReads.get(key);
    if (known) {
      this.meshReads.delete(key);
      this.meshReads.set(key, known);
      return known;
    }
    const format = meshAssetFormat(name);
    const bytes = format ? this.assetBytes(name) : undefined;
    if (!format || !bytes) return { error: `the design holds no mesh file ${name}: put its bytes in first (the runtime's asset.add request)` };
    let read: MeshImport | { readonly error: string };
    try {
      read = importMeshFile(readMeshFile(bytes, format, ""), options, name);
    } catch (e) {
      if (!(e instanceof MeshReadError)) throw e;
      read = { error: e.message };
    }
    this.meshReads.set(key, read);
    while (this.meshReads.size > STEP_READS_LIMIT) this.meshReads.delete(this.meshReads.keys().next().value!);
    return read;
  }

  /** The design the asset `name` holds, built from its own history with `values` for its parameters, on its own; why not,
   *  when this design holds no such asset or that one cannot be linked. Built once per file and values. */
  designFile(name: string, values: LinkValues): DesignFileRead {
    const key = `${name}\u0000${canonical(values)}`;
    const known = this.designReads.get(key);
    if (known) {
      this.designReads.delete(key);
      this.designReads.set(key, known);
      return known;
    }
    const bytes = this.assetBytes(name);
    if (!bytes) return { error: `the design holds no design file ${name}: put its bytes in first (the runtime's asset.add request)` };
    if (!this.designReader) return { error: "no reader of design files is set" };
    if (this.depth >= MAX_LINK_DEPTH) return { error: TOO_DEEP };
    const read = this.designReader(bytes, values, this.within());
    this.designReads.set(key, read);
    while (this.designReads.size > DESIGN_READS_LIMIT) this.designReads.delete(this.designReads.keys().next().value!);
    if (!("error" in read)) {
      this.designProperties.set(key, { root: read.metadata, parts: new Map(read.components.map((c) => [c.id, { metadata: c.metadata, properties: c.properties }])) });
      while (this.designProperties.size > STEP_ROOTS_LIMIT) this.designProperties.delete(this.designProperties.keys().next().value!);
    }
    return read;
  }

  /** The steps of the design that `step` shows a body of, for the files its faces are numbered by; undefined for another
   *  step, or where that design does not open. */
  linkedSources(step: Pick<FoldedStep, "command" | "params"> | undefined): SourceLookup | undefined {
    if (step?.command !== DESIGN_BODY || typeof step.params["path"] !== "string") return undefined;
    const d = this.designFile(step.params["path"], (step.params["parameters"] ?? {}) as LinkValues);
    return "error" in d ? undefined : d.sources;
  }

  /** The components a linked design's step made take the part properties it has there, as that step lands: the design's own
   *  for the link's component, its components' for theirs. A component.metadata.set after it changes them. */
  private linkedProperties(step: FoldedStep, folded: Folded, ctx: Ctx): void {
    const path = step.params["path"];
    if (typeof path !== "string") return;
    const values = linkValuesOf(folded, step.stepId);
    const key = `${path}\u0000${canonical(values)}`;
    if (!this.designProperties.has(key)) this.designFile(path, values);
    const given = this.designProperties.get(key);
    if (!given) return;
    const own = step.decided?.["component"];
    const root = typeof own === "string" ? ctx.components.get(own) : undefined;
    if (root) {
      const { properties, ...rest } = given.root as { properties?: unknown };
      Object.assign(root.metadata, structuredClone(rest));
      if (properties !== null && typeof properties === "object") Object.assign(root.properties, structuredClone(properties));
    }
    for (const s of folded.steps) {
      const c = s.owner === step.stepId && s.local !== undefined ? ctx.components.get(s.stepId) : undefined;
      const part = c && given.parts.get(componentOfLocal(s.local!) ?? "");
      if (!c || !part) continue;
      Object.assign(c.metadata, structuredClone(part.metadata));
      Object.assign(c.properties, part.properties);
    }
  }

  /** Each face of `body` as matching a linked file's revision needs it (the kernel's faceDescriptors, cached per body). */
  faceDescriptors(body: Body): readonly FaceDescriptor[] {
    return this.reads.take({ op: "faceDescriptors", body });
  }

  /** What a read asks the kernel of finished bodies; the answers of those that READS names are kept per body. */
  ask<const R extends KernelRequest>(request: R): AnswerOf<R> {
    return this.reads.take(request);
  }

  /** How the edges and faces of `body` hang together (the kernel's edgeTopology, cached per body). */
  edgeTopology(body: Body): EdgeTopology {
    return this.reads.take({ op: "edgeTopology", body });
  }

  /** Forgets what was read of the STEP or mesh asset `name` (dropped from the design's assets). */
  forgetStepFile(name: string): void {
    for (const key of [...this.stepReads.keys()]) if (key.startsWith(`${name}\u0000`)) this.stepReads.delete(key);
    for (const key of [...this.meshReads.keys()]) if (key.startsWith(`${name}\u0000`)) this.meshReads.delete(key);
    for (const reads of [this.designReads, this.designProperties]) for (const key of [...reads.keys()]) if (key.startsWith(`${name}\u0000`)) reads.delete(key);
    this.stepRoots.delete(name);
    this.unitReads.delete(name);
  }

  /** The kernel with its body reads cached, made on first use (a test may construct the ops before its kernel loads). */
  private get reads(): Kernel {
    if (this.readsMade) return this.readsMade;
    const kernel = this.kernel;
    const take = <const R extends KernelRequest>(request: R): AnswerOf<R> => {
      if (!isRead(request)) return kernel.take(request);
      const { body, ...asked } = request;
      let m = this.readCache.get(body);
      if (!m) this.readCache.set(body, (m = new Map()));
      const k = JSON.stringify(asked);
      if (m.has(k)) return structuredClone(m.get(k)) as AnswerOf<R>;
      const r = kernel.take(request);
      m.set(k, structuredClone(r));
      return r;
    };
    return (this.readsMade = { take, run: (request, budget) => kernel.run(request, budget), memoryBytes: () => kernel.memoryBytes() });
  }

  /** `keep`: the requirements' verdicts to carry instead of evaluating them (a preview or a trial keeps the committed
   *  ones, so requirements settle when the change lands, never per frame of a drag). `trialStart`: a trial's (TrialStart). */
  replay(folded: Folded, keep?: readonly RequirementVerdict[], trialStart?: TrialStart): ReplayState {
    // Upstream follows the mirrors after an evaluation and evaluates again while one moved (component_mirror.rs place,
    // up to one more time than there are mirrors), so a feature that reads where a mirrored part stands sees where the
    // mirror puts it. NuoCAD replays again with each mirrored placement where the pass before resolved it, when a step
    // read across components and a mirrored placement moved.
    let seeds: ReadonlyMap<string, Mat34> = new Map();
    const certain = new Set<string>();
    const failing = new Set<string>();
    for (let pass = 0; ; pass++) {
      let done = this.replayPass(folded, seeds, trialStart, certain, failing);
      // A wait it did without that was needed after all, or a move it counted on that failed: again, with that known (each
      // turn makes one more certain or failing).
      while (done.needed.length || done.failed.length) {
        for (const w of done.needed) certain.add(w);
        for (const m of done.failed) failing.add(m);
        done = this.replayPass(folded, seeds, trialStart, certain, failing);
      }
      const { state, resolved } = done;
      const moved = resolved !== null && [...resolved].some(([id, m]) => !sameMat(m, seeds.get(id) ?? IDENTITY_MAT));
      if (!moved || pass > resolved.size) {
        // Requirements are evaluated against the end of the path, after every step (requirements.ts).
        const hasRequirements = (folded.requirements ?? []).some((r) => !folded.retracted.has(r.stepId));
        const requirements = keep ? [...keep] : hasRequirements ? evaluateRequirements(state, folded, this) : [];
        // No design that went without what a time limit stopped gets out, as whoever asked may keep it.
        const limits = limitsOf(this.kernel);
        if (limits?.stopped) limits.stopWhenOver();
        return { ...state, requirements };
      }
      seeds = resolved;
    }
  }

  /** One pass of replay with the mirrored placements standing at `seeds` while it runs; `resolved`, where the mirrors put
   *  them at its end, only when a step of the pass read across components (else null: nothing it built can depend on
   *  them). `certain`: the waits for a move that may not matter (waitKey) which do; `needed`, the ones this pass did
   *  without and should not have. `failing`: the component moves known to fail (moveTakes); `failed`, those this pass
   *  counted on that did too, as far as it can tell. */
  private replayPass(folded: Folded, seeds: ReadonlyMap<string, Mat34>, trialStart: TrialStart | undefined, certain: ReadonlySet<string>, failing: ReadonlySet<string>): { state: Omit<ReplayState, "requirements">; resolved: ReadonlyMap<string, Mat34> | null; needed: string[]; failed: string[] } {
    this.gen++;
    const conflicts: Conflict[] = [];
    const ctx: Ctx = { sketches: new Map(), bodyOfStep: new Map(), motions: new Map(), copied: new Map(), splitPieces: new Map(), stepHash: new Map(), onPath: onPathOf(folded), sketchesOff: new Set(), openSketch: null, bodies: new Map(), components: new Map(), rootName: DEFAULT_ROOT_NAME, occurrences: new Map(), mirrored: new Map(), mirrorSeeds: seeds, trialStart, placementsRead: false, stepComponent: new Map(), componentsOff: new Set(), deletedSteps: new Set(), deletedComponents: new Set(), keptByDeletes: new Set(), makerOf: new Map(), makers: new Map(), consumed: new Map(), topologyOf: new Map(), applied: new Map(), bodyHistory: new Map(), order: new Map(folded.steps.map((s, i) => [s.stepId, i])), decided: new Map(), floors: new Map(), floorsBefore: new Map(), unstable: new Map(), removed: new Map(), projected: new Map(), sectioned: new Map(), relied: new Map(), canvases: new Map(), planes: new Map(), axes: new Map(), points: new Map(), metadata: {}, contacts: [], savedSections: [], parameters: EMPTY_TABLE, paramValues: null, appearances: emptyAppearances(), materials: emptyMaterials(), materialChanges: [], importedPaint: new Map(), threads: [], countedMoves: new Set(), failingMoves: failing };
    const results = new Map<string, StepResult>();
    const openUnder: SketchState[] = [];
    // The parameter steps on the path are folded first, in their order (parameters.ts): the table is design-wide, so a
    // change appended at the end is what every step before it reads too. A step that no longer applies fails at its place.
    const paramResults = new Map<string, StepResult>();
    for (const step of folded.steps) {
      if (!isParameterCommand(step.command) || folded.retracted.has(step.stepId)) continue;
      const r = applyParameterCall(step.command, step.params, ctx.parameters, "replay");
      if ("error" in r) paramResults.set(step.stepId, stepFailed(step, r.error).result);
      else {
        ctx.parameters = r.table;
        paramResults.set(step.stepId, { stepId: step.stepId, command: step.command, status: "ok", memoHit: false });
      }
    }
    // A key of what the steps run so far, the parameters and the resolutions of conflicts are, which is what a step can read:
    // an edit of a sketch is logged after the step that builds on it and runs before it. Made only after a crash.
    const befores: string[] = [];
    const before = (): string => {
      if (!befores.length) befores.push(hash([folded.steps.filter((s) => isParameterCommand(s.command) && !folded.retracted.has(s.stepId)).map((s) => s.params), [...folded.resolutions]]));
      const ran = [...results.keys()];
      for (let i = befores.length; i <= ran.length; i++) {
        const s = folded.steps[ctx.order.get(ran[i - 1]!)!]!;
        befores.push(hash([befores[i - 1], s.stepId, s.command, s.params, s.decided ?? null, folded.retracted.has(s.stepId)]));
      }
      return befores[ran.length]!;
    };
    const run = (step: FoldedStep) => {
      let r: { result: StepResult; openSketch?: SketchState | null };
      if (waiting.length && stepRefs(step.command, step.params) && !isFrozenLink(step)) {
        const at = ctx.order.get(step.stepId)!;
        const passed = waiting.filter((w) => still(w) && ctx.order.get(w.stepId)! < at && changesModel(w) && ctx.onPath.has(w.stepId));
        if (passed.length) (ctx.readEarly ??= new Map()).set(step.stepId, { passed });
      }
      limitsOf(this.kernel)?.stopWhenOver();
      try {
        const done = paramResults.get(step.stepId);
        if (done) r = { result: done };
        else {
          const evaluated = this.evaluated(step, ctx);
          // A step that is gone with its sketch, its Edit Sketch session or its component is retracted (or skipped) by
          // runStep before it reads a value: an expression that no longer evaluates there does not fail it.
          const given = "step" in evaluated && featureIds(step.command, step.params) && !outOfScope(step, folded, ctx) ? this.withFeatureBodies(evaluated.step, folded, ctx, results) : null;
          const now = given ?? evaluated;
          const one = "result" in now ? step : now.step;
          const own = () => `step ${hash([one.stepId, one.command, one.params, one.decided ?? null, before()])}`;
          r = "result" in now && !outOfScope(step, folded, ctx) ? now : this.crashes.knows(own) ? stepFailed(step, CRASHES, { crash: this.crashes.said(own) ?? CRASHES }) : this.crashes.during(own, () => this.runStep(one, folded, ctx));
          const noted = "step" in evaluated ? evaluated.step : step;
          const unseen = r.result.status === "ok" ? this.pieceNotes(noted, folded, ctx).join("; ") : null;
          const notes = r.result.status === "ok" && given && "step" in given ? given.warnings : [];
          if (unseen || notes.length) r = { ...r, result: { ...r.result, warning: [...notes, r.result.warning, unseen].filter(Boolean).join("; ") } };
          if (given && "step" in given && given.taken.length) r = { ...r, result: { ...r.result, taken: given.taken } };
        }
      } catch (e) {
        unlessStopped(e);
        // A step never throws out of replay: it lands as failed.
        r = stepFailed(step, describe(e), faultOf(e));
      }
      if (EDGE_BLENDS.has(step.command) && ["failed", "skipped", "conflict"].includes(r.result.status)) {
        // Whatever kept it from being built: an edit that repairs it shows and reads its edges by the names they have now.
        const own = () => `edges of step ${hash([step.stepId, step.command, step.params, step.decided ?? null, before()])}`;
        try {
          const now = this.crashes.knows(own) ? { edgesLost: "unknown" as const } : this.crashes.during(own, () => this.presentEdges(step, folded, ctx));
          if (now) r = { ...r, result: { ...r.result, ...now } };
        } catch (e) {
          unlessStopped(e);
          // They stay as they were picked; the step says already why it is not built.
          r = { ...r, result: { ...r.result, edgesLost: "unknown" } };
        }
      }
      // A sketch made while the history was rolled back stands before later ones, and is still open in a file saved then: once
      // those are finished, it is the open one again.
      if (r.openSketch && ctx.openSketch && r.openSketch !== ctx.openSketch) openUnder.push(ctx.openSketch);
      if (r.openSketch !== undefined) ctx.openSketch = r.openSketch ?? openUnder.filter((s) => !s.closed).at(-1) ?? null;
      results.set(step.stepId, r.result);
      if (r.result.conflict) conflicts.push(r.result.conflict);
      // A Break Link a Project step relied on to keep geometry whose source is gone did not free it: the step is what it
      // would have been without it (a conflict, a skip or a failure), so the stale link does not pass silently.
      if (r.result.status !== "ok") {
        for (const x of ctx.relied.get(step.stepId) ?? []) {
          results.set(x.step, x.result);
          if (x.result.conflict) conflicts.push(x.result.conflict);
        }
      }
    };
    // Steps run in log order, except that a step whose declared producers (after resolutions) are on the
    // path and not built yet waits for them: a resolution may rebind a consumer to a producer appended
    // after it. A waiting step runs as soon as nothing it waits for is left; of what is left at the end, a step in a cycle
    // runs as is. A circle that goes through a wait for a move that lists steps (movesAffecting) is opened: that step runs
    // without waiting for it, and the pass is done again with the wait where the move turns out to take what the step reads.
    // A sketch's steps keep their order: one waits while an earlier step of its sketch waits (a sketch on a face, or a
    // projection, waiting for what it reads).
    // A step that reads or changes bodies also keeps its place among the steps that change them (heldBy): a fillet named by
    // an edge of the first extrude waits for the joins and cuts logged between them, though it names none.
    const sketchOf = (x: FoldedStep): string | null => (x.command === "sketch.create" ? x.stepId : (editsSketch(x.command) || x.command === "sketch.finish" || x.command === "sketch.edit") && typeof x.params["sketch"] === "string" ? x.params["sketch"] : null);
    // The waits of an edited sketch for a move that openEdited took away (waitKey).
    const opened = new Set<string>();
    const producerLists = new Map<Folded, Map<string, string[]>>();
    const producers = (step: FoldedStep, by = folded) => {
      let lists = producerLists.get(by);
      if (!lists) producerLists.set(by, (lists = new Map()));
      let all = lists.get(step.stepId);
      if (!all) lists.set(step.stepId, (all = this.producersOf(step, by)));
      return opened.size ? all.filter((p) => !opened.has(waitKey(step.stepId, p))) : all;
    };
    let waiting: FoldedStep[] = [];
    // Every step that has waited, by its id: one whose result is there waits no more.
    const queued = new Map<string, FoldedStep>();
    const still = (s: FoldedStep): boolean => !results.has(s.stepId);
    // The earlier steps of a step's sketch that still wait.
    const sketchBefore = (step: FoldedStep): string[] => {
      const own = sketchOf(step);
      if (own === null) return [];
      const out: string[] = [];
      for (const w of waiting) {
        if (w === step) break;
        if (still(w) && sketchOf(w) === own) out.push(w.stepId);
      }
      return out;
    };
    const waits = (step: FoldedStep, by = folded) => {
      const known = holders.get(step.stepId);
      if (known && still(known)) return true;
      return producers(step, by).some((p) => ctx.onPath.has(p) && !results.has(p)) || sketchBefore(step).length > 0 || heldBy(step) !== null;
    };
    // The step logged before `step` and still waiting that holds up `step`, which reads or changes bodies (holdsUp); null
    // for none. One that waits for `step` in turn holds nothing up (a sketch edited to use an edge of the body
    // its own pocket is in is read before the pocket). Kept until that step has run.
    const holders = new Map<string, FoldedStep>();
    const readers = new Map<string, boolean>();
    const readsBodies = (s: FoldedStep): boolean => {
      let reads = readers.get(s.stepId);
      if (reads === undefined) readers.set(s.stepId, (reads = this.readsBodies(s, folded)));
      return reads;
    };
    // Where in the log a step reads the bodies: at its own place, a mirrored component's body after the last step of the
    // component it copies. The steps of a deleted sketch count, as it waits for them: they leave the path only when they
    // run, so the path is taken as it stands before the pass.
    const places = new Map<string, number>();
    const path = new Set(ctx.onPath);
    const placeOf = (step: FoldedStep): number => {
      let at = places.get(step.stepId);
      if (at === undefined) {
        at = ctx.order.get(step.stepId)!;
        if (step.command === "component.mirror.body") for (const p of producers(step)) if (path.has(p)) at = Math.max(at, ctx.order.get(p) ?? 0);
        places.set(step.stepId, at);
      }
      return at;
    };
    const heldBy = (step: FoldedStep): FoldedStep | null => {
      holders.delete(step.stepId);
      if (!waiting.length || !readsBodies(step)) return null;
      const at = placeOf(step);
      for (const w of waiting) {
        if (ctx.order.get(w.stepId)! >= at) break;
        if (w === step || !still(w) || !holdsUp(w, step) || !ctx.onPath.has(w.stepId) || waitersOf(step).has(w.stepId)) continue;
        holders.set(step.stepId, w);
        return w;
      }
      return null;
    };
    // The waiting steps that wait for `step`, over others too. Of the waits heldBy adds, those of
    // the steps that read the bodies before `step` does count, so that where they close a circle the last step in the log
    // gives way. Kept while the waits stand: a step that waits for another does so until that one has run. A step others wait
    // for that waits too (`awaited`), one run out of its turn and a wait taken away change them (forget).
    const awaited = new Set<string>();
    const waiters = new Map<string, Set<string>>();
    let named: Map<string, FoldedStep[]> | null = null;
    const forget = () => (waiters.clear(), holders.clear(), (named = null));
    const waitersOf = (step: FoldedStep): Set<string> => {
      const known = waiters.get(step.stepId);
      if (known) return known;
      const direct = (named ??= namedWaiters());
      const at = placeOf(step);
      const out = new Set<string>();
      const stack = [step];
      let earlier: FoldedStep[] | null = null;
      while (stack.length) {
        const x = stack.pop()!;
        const more = [...(direct.get(x.stepId) ?? [])];
        if (x !== step && (changesModel(x) || (readsGroups(x) && waiting.some(regroups))) && ctx.onPath.has(x.stepId)) {
          // Up the log first, so that each of them finds those before it known.
          if (!earlier) for (const s of (earlier = waiting.filter((s) => still(s) && s !== step && readsBodies(s) && placeOf(s) < at))) waitersOf(s);
          const from = ctx.order.get(x.stepId)!;
          for (const s of earlier) if (s !== x && holdsUp(x, s) && placeOf(s) > from && !out.has(s.stepId) && !waitersOf(s).has(x.stepId)) more.push(s);
        }
        for (const s of more) if (!out.has(s.stepId) && still(s)) out.add(s.stepId), stack.push(s);
      }
      waiters.set(step.stepId, out);
      return out;
    };
    // Per step, the waiting ones that name it (producers) and the next one of its sketch.
    const namedWaiters = (): Map<string, FoldedStep[]> => {
      const out = new Map<string, FoldedStep[]>();
      const add = (to: string, s: FoldedStep) => {
        const list = out.get(to);
        if (list) list.push(s);
        else out.set(to, [s]);
      };
      const last = new Map<string, string>();
      for (const s of waiting) {
        if (!still(s)) continue;
        for (const p of producers(s)) if (ctx.onPath.has(p) && !results.has(p)) add(p, s);
        const own = sketchOf(s);
        if (own === null) continue;
        const before = last.get(own);
        if (before !== undefined) add(before, s);
        last.set(own, s.stepId);
      }
      return out;
    };
    // The waiting steps `step` waits for, over others too: itself among them where it waits in a circle.
    const waitedFor = (step: FoldedStep): Set<string> => {
      const seen = new Set<string>();
      const stack = [step];
      while (stack.length) {
        const s = stack.pop()!;
        for (const id of [...producers(s), ...sketchBefore(s)]) {
          const next = queued.get(id);
          if (next && still(next) && !seen.has(id)) seen.add(id), stack.push(next);
        }
      }
      return seen;
    };
    // The waiting steps that nothing holds up run, always the first of them in the log: a step may free an earlier one (a
    // mirrored component's body, which waits for the component's later steps), and that one runs before the steps after it.
    const drain = () => {
      for (let s: FoldedStep | undefined; (s = waiting.find((x) => !waits(x))); ) {
        run(s);
        waiting = waiting.filter(still);
      }
    };
    // Only a move that lists steps may take fewer bodies than its entry tells.
    const told: Folded | null = folded.steps.some((s) => (s.command === "solid.move" || s.command === "component.move_bodies") && featureIds(s.command, s.params)) ? { ...folded } : null;
    if (told) TOLD_WAITS.set(told, { certain, left: new Map() });
    const guessed: { step: string; move: string; reads: ReadonlySet<string> }[] = [];
    const circles = (step: FoldedStep): boolean => waitedFor(step).has(step.stepId);
    // A sketch edited after a move to use a body the move takes, where a shape drawn from the sketch stands before the move
    // (a pocket in that body): the move waits for the pocket, the pocket for the edit's Finish Sketch and the edit for the
    // move. The edit reads the body as it stood before the move, as the sketch's place in the design has it, and the pocket
    // follows the edit. So does the edit of another sketch that this one reads (its edge projected): it waits for the move in
    // the same circle. A move waits for every solid step before it, so one that takes none of the sketch's shapes is read
    // past too; a move with none of them before it is still waited for.
    const openEdited = (finish: FoldedStep) => {
      const byId = new Map(waiting.map((s) => [s.stepId, s]));
      const behind = waitedFor(finish);
      // Whether each move met waits for this finish.
      const closes = new Map<string, boolean>();
      const before = opened.size;
      for (const s of waiting) {
        if (sketchOf(s) === null || (s !== finish && !behind.has(s.stepId))) continue;
        for (const id of this.movesRead(s, folded)) {
          const move = byId.get(id);
          if (!move) continue;
          if (!closes.has(id)) closes.set(id, waitedFor(move).has(finish.stepId));
          if (closes.get(id)) opened.add(waitKey(s.stepId, id)), (ctx.readsBefore ??= new Set()).add(s.stepId);
        }
      }
      if (opened.size > before) forget(), drain();
    };
    // A circle is opened where the log closes it, not at the end: the steps after it build on its steps. `circled`: one
    // was closed, and some of its steps may still wait for a step to come.
    let circled = false;
    const openCircles = () => {
      if (!told) return;
      for (let next: FoldedStep | undefined; (next = waiting.find((s) => !waits(s, told) && circles(s))); ) {
        const step = next;
        for (const w of TOLD_WAITS.get(told)!.left.get(step.stepId) ?? []) if (!results.has(w.move)) guessed.push({ step: step.stepId, ...w });
        run(step);
        waiting = waiting.filter((s) => s !== step);
        forget();
        drain();
      }
      circled &&= waiting.length > 0;
    };
    for (const step of folded.steps) {
      if (folded.retracted.has(step.stepId)) {
        results.set(step.stepId, stepRetracted(step).result);
        continue;
      }
      if (waits(step)) {
        waiting.push(step);
        queued.set(step.stepId, step);
        if (step.command === "sketch.finish") openEdited(step);
        // It may close a circle through one that was only held up, which then runs.
        if (awaited.has(step.stepId)) {
          const held = waiting.filter((s) => holders.has(s.stepId));
          forget();
          if (held.some((s) => !waits(s))) drain();
        }
        for (const id of producers(step)) awaited.add(id);
        circled ||= told !== null && !results.has(step.stepId) && circles(step);
      } else {
        run(step);
        drain();
      }
      if (circled) openCircles();
    }
    // What is left waits for a step that waits for it in turn: the first of those runs as is, and the steps after it in their
    // turn, so one that was only held up behind the circle still runs after what it names.
    while (waiting.length) {
      const next = waiting.find(circles) ?? waiting[0]!;
      run(next);
      waiting = waiting.filter(still);
      forget();
      drain();
    }
    for (const [finish, why] of this.staleOutlines(folded, ctx)) {
      const made = results.get(finish);
      if (made?.status === "ok") results.set(finish, { ...made, warning: [made.warning, why].filter(Boolean).join("; ") });
    }
    // The bodies such a move took are known now: a step waits for it as for a move of those bodies by name.
    const needed = guessed.filter(({ move, reads }) => ctx.taken?.get(move)?.some((m) => reads.has(makerStep(m)))).map(({ step, move }) => waitKey(step, move));
    // A feature or a body such a move lists can be gone only once the steps before it have run (an answer that retracts it).
    // A move of bodies may have failed only for what was read wrongly here (a body that did not build from it), so it is
    // told after the waits and the moves that list something off the path, which fail whatever was read, and one at a time.
    const broken = [...ctx.countedMoves].filter((id) => results.get(id)?.status !== "ok").sort((a, b) => ctx.order.get(a)! - ctx.order.get(b)!);
    const offPath = broken.filter((id) => {
      const move = folded.steps[ctx.order.get(id)!]!, bodies = move.decided?.["bodies"];
      return move.command === "component.move_features" || (Array.isArray(bodies) && bodies.some((m) => typeof m === "string" && !ctx.onPath.has(makerStep(m))));
    });
    const failed = needed.length ? [] : offPath.length ? offPath : broken.slice(0, 1);
    // Planes, axes and points in the log's order too: one that waited for a sketch opened again was built after later ones.
    inLogOrder(ctx.planes, ctx.order);
    inLogOrder(ctx.axes, ctx.order);
    inLogOrder(ctx.points, ctx.order);
    // Placements in the order the log made them, each numbered there: the lowest number no earlier placement of its
    // component holds. A placement that waits for a later parent (a reparent) keeps its name.
    if (ctx.occurrences.size) {
      const placed = [...ctx.occurrences.values()];
      const at = new Map(folded.steps.map((s, i) => [s.stepId, i]));
      placed.sort((a, b) => (at.get(a.id) ?? 0) - (at.get(b.id) ?? 0));
      ctx.occurrences.clear();
      // Upstream's default grounding: the design's first part (the first component.create the log keeps) is grounded,
      // every later one is not, unless its entry says.
      const firstPart = folded.steps.find((s) => s.command === "component.create" && !folded.retracted.has(s.stepId))?.stepId;
      const byId = new Map(folded.steps.map((s) => [s.stepId, s]));
      for (const o of placed) {
        const step = byId.get(o.id);
        const grounded = step?.command === "component.create" && typeof step.params["grounded"] !== "boolean" ? o.id === firstPart : o.grounded;
        ctx.occurrences.set(o.id, { ...o, grounded, number: nextOccurrenceNumber(ctx.occurrences, o.component) });
      }
    }
    // Mirrored placements follow their source's place in the world as it stands at the end (step A1).
    if (ctx.mirrored.size) {
      const failed = resolveMirroredPlacements(ctx.occurrences, ctx.mirrored, middlesOf(ctx.bodies, (b) => this.measure(b).bbox));
      for (const [id, why] of failed) {
        const s = folded.steps.find((x) => x.stepId === id);
        if (s) results.set(id, stepFailed(s, why).result);
      }
    }
    this.evictStale();
    // Deleted component steps leave the active path: mark them retracted and drop their conflicts so downstream
    // exports, requirements, warnings, resolve(), and geometry lookups never see zombie deleted steps.
    if (ctx.deletedSteps.size) {
      for (const s of folded.steps) {
        if (ctx.deletedSteps.has(s.stepId)) results.set(s.stepId, stepRetracted(s).result);
      }
    }
    const activeConflicts = ctx.deletedSteps.size ? conflicts.filter((c) => !ctx.deletedSteps.has(c.ownerStep)) : conflicts;
    const consumedBy = new Map<string, string>();
    for (const history of ctx.bodyHistory.values()) for (const h of history) if (h.body === null) consumedBy.set(h.maker, h.step);
    const liveByMaker = new Map<string, { readonly name: string; readonly body: Body }>();
    for (const [name, b] of ctx.bodies) liveByMaker.set(b.maker, { name, body: b.body });
    const marks = ctx.threads.flatMap((t) => {
      if (ctx.deletedSteps.has(t.step)) return [];
      const live = liveByMaker.get(t.maker);
      if (!live) return [];
      // Whether a plain hole's wall is left is asked where its mark is read (inspect.holes).
      if (!t.plain && !this.hasThreadWall(live.body, t)) return [];
      return [live.name === t.body ? t : { ...t, body: live.name }];
    });
    const threads = marks.filter((t) => !t.plain), drilled = marks.filter((t) => t.plain);
    for (const c of ctx.materialChanges.sort((a, b) => a.at - b.at)) c.apply(ctx.materials);
    const state = { steps: folded.steps.map((s) => results.get(s.stepId)!), bodies: ctx.bodies, components: ctx.components, rootName: ctx.rootName, occurrences: ctx.occurrences, stepComponent: ctx.stepComponent, deletedSteps: ctx.deletedSteps, keptByDeletes: ctx.keptByDeletes, makerOf: ctx.makerOf, consumedBy, parts: new Map([...ctx.bodyOfStep].map(([id, b]) => [id, b.parts])), history: historyByMaker(ctx), material: new Map(folded.steps.map((s) => [s.stepId, materialChange(s)])), motions: ctx.motions, copied: ctx.copied, splitOf: new Map([...ctx.splitPieces].flatMap(([split, x]) => [...x.pieces.keys()].map((piece) => [piece, ctx.order.get(split) ?? 0] as const))), conflicts: activeConflicts, openSketch: ctx.openSketch?.stepId ?? null, sketches: ctx.sketches, decided: ctx.decided, removed: ctx.removed, projected: ctx.projected, sectioned: ctx.sectioned, canvases: ctx.canvases, planes: ctx.planes, axes: ctx.axes, points: ctx.points, metadata: ctx.metadata, parameters: ctx.parameters, contacts: ctx.contacts, savedSections: ctx.savedSections, threads, drilled, appearances: ctx.appearances, materials: ctx.materials, named: new Map([...ctx.bodies].flatMap(([name, b]) => { const t = ctx.topologyOf.get(b.body); return t ? [[name, t] as const] : []; })), looks: new Map<string, BodyLooks>() };
    state.looks = this.resolveLooks({ ...state, requirements: [] }, ctx);
    const resolved = ctx.placementsRead && ctx.mirrored.size ? new Map([...ctx.mirrored.keys()].flatMap((id) => { const o = ctx.occurrences.get(id); return o ? [[id, o.transform] as const] : []; })) : null;
    return { state, resolved, needed, failed };
  }

  /** Whether a component's bodies as a whole are their own image under the reflection `m` (upstream symmetric_about):
   *  each closed body's reflected image overlaps the component's bodies by its whole volume, as the kernel finds it. A
   *  body that is not closed, or that the kernel cannot decide, is not. */
  symmetricIn(bodies: readonly Body[], m: Mat34): boolean {
    try {
      const tools = bodies.map((o) => ({ body: o, faceRoles: [] }));
      for (const b of bodies) {
        const ms = this.measure(b);
        if (!ms.closed || !ms.volume_mm3) return false;
        const image = this.kernel.take({ op: "transform", body: b, matrix: m });
        const shared = this.kernel.take({ op: "boolean", operation: "intersect", target: { body: image, faceRoles: [] }, tools });
        const v = shared.body ? (this.kernel.take({ op: "measure", body: shared.body }).volume_mm3 ?? 0) : 0;
        if (Math.abs(v - ms.volume_mm3) > 1e-6 * Math.max(1, ms.volume_mm3)) return false;
      }
      return true;
    } catch (e) {
      unlessStopped(e);
      return false;
    }
  }

  /** The Finish Sketch steps whose sketch follows a body as it stood before a later step changed it, each with what to
   *  say. A shape drawn from the sketch stands before that step (a pocket before a fillet), so a sketch opened again after
   *  both reads the body as it was before the pocket: what it projected while it was open is not what it has once finished.
   *  Every step is built now, so each such reference is read again with the sketch step standing just before and just after
   *  each step its reading passed over. */
  private staleOutlines(folded: Folded, ctx: Ctx): Map<string, string> {
    const by = new Map<string, { readonly steps: Set<FoldedStep>; readonly sketch: string }>();
    if (!ctx.readEarly) return new Map();
    const { readsBefore: _, ...rest } = ctx;
    const now: Ctx = { ...rest, relied: new Map(), order: new Map(ctx.order) };
    for (const [id, { passed, read }] of ctx.readEarly) {
      const own = ctx.order.get(id)!;
      const step = folded.steps[own]!;
      const target = ctx.sketches.get(String(step.params["sketch"]));
      const opener = sessionOpener(folded, step);
      const finish = opener && folded.steps.find((s) => s.command === "sketch.finish" && sessionOpener(folded, s) === opener && ctx.onPath.has(s.stepId));
      if (!read || !target || !finish) continue;
      // The references to a body whose geometry the sketch still has linked.
      const recorded = (step.decided?.["sketch"] ?? ctx.decided.get(id)?.["sketch"]) as SketchDecision | undefined;
      const present = new Set([...target.model.curves, ...target.model.points, ...(target.model.wires ?? [])].flatMap((x) => (x.link !== undefined ? [x.link] : [])));
      const linked = new Set((Array.isArray(recorded?.links) ? recorded.links : []).flatMap((l) => (present.has(l.id) ? [l.ref] : [])));
      const space = isSpaceCurve(step.command);
      const refs = read.refs.flatMap((ref, i) => ("ref" in ref && (space ? [...linked].some((l) => linkReads(step.command, step.params, l, i)) : read.geom[i] !== null && linked.has(i)) ? [i] : []));
      if (!refs.length) continue;
      // What those read with the step standing at `place`, null for each when one is gone there; null as a whole where that
      // cannot be told (a placement that is no longer there).
      type Geom = ReadRefs["geom"][number];
      const at = (place: number): readonly Geom[] | null => {
        now.order.set(id, place);
        try {
          const r = this.readRefs(step, step.command as SketchEditCommand, target, folded, now);
          return "result" in r ? read.geom.map(() => null) : r.read.geom;
        } catch (e) {
          unlessStopped(e);
          return null;
        } finally {
          now.order.set(id, own);
        }
      };
      const same = (a: readonly Geom[], b: readonly Geom[]) => (space ? [...linked] : refs).every((i) => sameLinkGeom(a[i] ?? null, b[i] ?? null));
      const last = at(own);
      if (!last || same(read.geom, last)) continue;
      const makers = new Set(refs.flatMap((i) => this.builtAt(ctx, (read.refs[i] as { ref: EntityRef }).ref.step, id)?.parts.map((p) => p.maker) ?? []));
      const changers = new Set([...ctx.bodyHistory.values()].flatMap((h) => h.flatMap((x) => (makers.has(x.maker) ? [x.step, ...(x.by ? [x.by] : [])] : []))));
      const told = by.get(finish.stepId) ?? { steps: new Set(), sketch: target.stepId };
      for (const w of passed) {
        if (!changers.has(w.stepId)) continue;
        const place = ctx.order.get(w.stepId)!;
        const before = at(place - 0.5), after = at(place + 0.5);
        if (before && after && !same(before, after)) told.steps.add(w);
      }
      if (told.steps.size) by.set(finish.stepId, told);
    }
    return new Map([...by].map(([finish, { steps, sketch }]) => {
      const list = [...steps].map((s) => `${s.stepId} (${s.command})`);
      const one = list.length === 1;
      const own = [...steps].some((s) => this.producersOf(s, folded).includes(sketch));
      const why = !own ? `a shape drawn from this sketch comes before ${one ? "it" : "them"}` : one ? "it is drawn from this sketch" : "one of them is drawn from this sketch";
      const named = list.length > 3 ? `${list.slice(0, 3).join(", ")} and ${list.length - 3} more` : list.join(", ");
      return [finish, `${OUTLINE_BEFORE} step${one ? "" : "s"} ${named}: ${why}, so what the sketch projects from the body is not what it shows while it is open; use a new sketch to follow the body as it is now`] as const;
    }));
  }

  /** The moves a step of an edited sketch waits for because they take a body it reads, without a move whose own faces or
   *  edges it names. */
  private movesRead(step: FoldedStep, folded: Folded): string[] {
    const reads = step.command === "sketch.edit" ? this.sessionReads(step, folded) : isLinkCommand(step.command) || (isSketchEdit(step.command) && stepRefs(step.command, step.params)) ? this.linkProducers(step, folded) : [];
    return movesAffecting(step, folded, reads).filter((id) => !reads.includes(id));
  }

  /** Whether a step builds on the bodies as they stand at its place in the log: one that makes, changes or places bodies, a
   *  construction plane, axis or point, a canvas on a face, a sketch on a face, and the step that opens a sketch for
   *  projections of the model or constraints on it (not each of those: only one sketch is open at a time, so its steps run
   *  together). */
  private readsBodies(step: FoldedStep, folded: Folded): boolean {
    const p = step.params;
    if (step.command === "sketch.create") return parseFacePlane(p["plane"]) !== null || this.sessionReads(step, folded).length > 0;
    if (step.command === "sketch.edit") return this.sessionReads(step, folded).length > 0;
    if (step.command === "canvas.insert") return parseFacePlane(p["plane"]) !== null;
    return isConstructCommand(step.command) || changesModel(step) || step.command === "component.mirror.body";
  }

  /** The steps a step consumes, with resolutions applied: the entity set it declares (design.md, Replay). */
  private producersOf(step: FoldedStep, folded: Folded): string[] {
    const p = step.params;
    const compDep = step.component && step.component !== ROOT_COMPONENT ? [step.component] : [];
    // The construction axis or plane a body step turns about or mirrors in.
    const datum = bodyDatum(step.command, p);
    const withComp = (deps: string[]) => (compDep.length || datum ? [...compDep, ...(datum ? [resolvedStep(step, folded, datum.ref)] : []), ...deps] : deps);
    // A constraint or dimension on model geometry reads it as a projection does.
    if (isLinkCommand(step.command) || (isSketchEdit(step.command) && stepRefs(step.command, p))) {
      const links = this.linkProducers(step, folded);
      return withComp([...(typeof p["sketch"] === "string" ? [p["sketch"]] : []), ...links, ...movesAffecting(step, folded, links)]);
    }
    if (editsSketch(step.command)) return withComp(typeof p["sketch"] === "string" ? [p["sketch"]] : []);
    if (step.command === "sketch.create" || step.command === "sketch.edit") {
      // A session waits, as a whole, for what its projections read: a sketch's steps run in their order and only one sketch
      // is open at a time, so the step that opens it waits rather than the projection alone. A sketch on a face waits for
      // the body (after resolutions): an earlier sketch's Edit Sketch may rebuild it later in the log.
      // Edit Sketch reads its sketch too.
      const reads = this.sessionReads(step, folded);
      const out = [...(step.command === "sketch.edit" && typeof p["sketch"] === "string" ? [p["sketch"]] : []), ...reads, ...movesAffecting(step, folded, reads)];
      const face = step.command === "sketch.create" ? parseFacePlane(p["plane"]) : null;
      if (face) {
        const res = folded.resolutions.get(conflictKey(step.stepId, face));
        const faceStep = res && "rebind" in res ? res.rebind.step : face.step;
        out.push(faceStep, ...movesAffecting(step, folded, [faceStep]), ...(facePlanePath(p["plane"]) ?? []));
      }
      const onPlane = step.command === "sketch.create" ? planeRefOf(p["plane"]) : null;
      if (onPlane) {
        const at = resolvedStep(step, folded, onPlane);
        out.push(at, ...movesAffecting(step, folded, [at]));
      }
      return withComp(out);
    }
    if (isConstructCommand(step.command)) {
      // A plane, axis or point waits for the planes and bodies it names, and for a sketch it names with its last finish, as an extrude.
      const own = constructRefList(p).map(({ ref }) => resolvedStep(step, folded, ref));
      for (const { sketch } of constructSketchList(p)) {
        const finish = folded.steps.filter((s) => s.command === "sketch.finish" && s.params["sketch"] === sketch && !folded.retracted.has(s.stepId) && !sessionRetracted(folded, s)).at(-1);
        own.push(sketch, ...(finish ? [finish.stepId] : []));
      }
      return withComp([...own, ...movesAffecting(step, folded, own)]);
    }
    switch (step.command) {
      case "component.create": {
        const deps: string[] = [];
        if (typeof p["parent"] === "string" && p["parent"] !== ROOT_COMPONENT) deps.push(p["parent"]);
        const mirror = mirrorSpecOf(p);
        if (mirror && mirror.of !== step.stepId) deps.push(mirror.of);
        return withComp(deps);
      }
      case "component.rename":
      case "component.metadata.set": {
        const c = typeof p["component"] === "string" && p["component"] !== ROOT_COMPONENT ? [p["component"]] : [];
        return withComp(c);
      }
      case "occurrence.copy": {
        const ids = [p["component"], p["parent"]].filter((x): x is string => typeof x === "string" && x !== ROOT_COMPONENT);
        const mirror = mirrorSpecOf(p);
        if (mirror && mirror.of !== step.stepId) ids.push(mirror.of);
        return withComp(ids);
      }
      case "component.mirror.body": {
        // It follows its source body: it waits for every step of the source body's effective component (accounting for
        // component.from_bodies / .move_bodies / .move_features), wherever it stands in the log, and reads the body as
        // it is once they have run.
        const maker = typeof p["source"] === "string" ? p["source"] : "";
        const { component: sourceComp, moveSteps } = effectiveStepComponent(folded, maker);
        const deps = new Set<string>(moveSteps);
        if (maker && maker !== step.stepId) deps.add(makerStep(maker));
        for (const s of folded.steps) {
          if (s === step || s.stepId === step.component) continue;
          if (PLACING_COMMANDS.has(s.command) || s.command === "component.delete" || s.command === "component.mirror.body") continue;
          // A sketch opened again does not move the copy to a later place: where a body follows the sketch, that body's step
          // waits for it.
          if (s.command === "sketch.edit" || sessionOpener(folded, s)?.command === "sketch.edit") continue;
          const sc = effectiveStepComponent(folded, s.stepId).component;
          if (sc === sourceComp && sc !== (step.component ?? ROOT_COMPONENT)) deps.add(s.stepId);
        }
        return withComp([...deps]);
      }
      case "component.delete": {
        const target = typeof p["component"] === "string" ? p["component"] : "";
        const gone = staticSubtree(folded, target, step);
        // The trees earlier deletes removed: the steps they kept are counted again with this one (decision 63).
        for (const s of folded.steps) {
          if (s === step) break;
          if (s.command === "component.delete" && typeof s.params["component"] === "string") for (const c of staticSubtree(folded, s.params["component"], s)) gone.add(c);
        }
        const deps: string[] = [];
        const seen = new Set<string>();
        const add = (id: string) => {
          if (seen.has(id)) return;
          seen.add(id);
          deps.push(id);
        };
        const stepOrder = new Map(folded.steps.map((s, i) => [s.stepId, i]));
        const myIdx = stepOrder.get(step.stepId) ?? Infinity;
        let transferredOut = false;
        const owners = ownersWithin(folded, (s) => gone.has(s.stepId) || gone.has(s.component ?? ROOT_COMPONENT), step);
        for (const s of folded.steps) {
          if (s === step) break;
          const sc = s.component ?? ROOT_COMPONENT;
          if (gone.has(s.stepId) || gone.has(sc) || owners.has(s.stepId) || s.command === "component.move_bodies" || s.command === "component.move_features" || s.command === "component.delete") {
            add(s.stepId);
            if (s.command === "component.move_bodies") {
              const makers = Array.isArray(s.decided?.["bodies"]) ? (s.decided["bodies"] as unknown[]).filter((x): x is string => typeof x === "string") : null;
              if (!makers || makers.some((m) => {
                const ms = folded.steps.find((x) => x.stepId === makerStep(m));
                return gone.has(m) || (ms !== undefined && gone.has(ms.component ?? ROOT_COMPONENT));
              })) {
                transferredOut = true;
              }
            }
          } else if (transferredOut && isBodyModifier(s) && !hasRebindAfter(s, folded, stepOrder, myIdx)) {
            add(s.stepId);
          }
        }
        return deps;
      }
      case "component.move_features": {
        const dest = typeof p["component"] === "string" && p["component"] !== ROOT_COMPONENT ? [p["component"]] : [];
        const moved = new Set(Array.isArray(p["features"]) ? (p["features"] as unknown[]).filter((x): x is string => typeof x === "string") : []);
        const deps: string[] = [...dest];
        for (const s of folded.steps) {
          if (s === step) break;
          if (moved.has(s.stepId) || (typeof s.params["sketch"] === "string" && moved.has(s.params["sketch"])) || s.command === "component.move_bodies" || s.command === "component.move_features" || s.command === "component.delete") {
            deps.push(s.stepId);
          }
        }
        return deps;
      }
      case "component.move_bodies": {
        const c = typeof p["component"] === "string" && p["component"] !== ROOT_COMPONENT ? [p["component"]] : [];
        const makers = new Set(Array.isArray(step.decided?.["bodies"]) ? (step.decided["bodies"] as unknown[]).filter((x): x is string => typeof x === "string").map(makerStep) : []);
        const bodyNames = new Set(Array.isArray(p["bodies"]) ? (p["bodies"] as unknown[]).filter((x): x is string => typeof x === "string") : []);
        const stepOrder = new Map(folded.steps.map((s, i) => [s.stepId, i]));
        const myIdx = stepOrder.get(step.stepId) ?? Infinity;
        const deps: string[] = [...c];
        for (const s of folded.steps) {
          if (s === step) break;
          if (makers.size > 0 ? makers.has(s.stepId) : (BODY_MAKERS.has(s.command) && typeof s.params["name"] === "string" && bodyNames.has(s.params["name"]))) {
            deps.push(s.stepId);
          } else if (s.command === "component.move_bodies" || s.command === "component.move_features" || s.command === "component.delete") {
            deps.push(s.stepId);
          } else if (isBodyModifier(s) && !hasRebindAfter(s, folded, stepOrder, myIdx)) {
            deps.push(s.stepId);
          }
        }
        return deps;
      }
      case "sketch.finish":
        return withComp(typeof p["sketch"] === "string" ? [p["sketch"]] : []);
      case "solid.extrude": {
        // The sketch and its last finish on the path: a sketch finished again after its finish was retracted, or after
        // Edit Sketch opened it again, must close before the extrude reads it, so the extrude builds from the sketch as
        // the last edit left it (a session Cancel Sketch took back does not count).
        if (typeof p["sketch"] !== "string") return compDep;
        const finish = folded.steps.filter((s) => s.command === "sketch.finish" && s.params["sketch"] === p["sketch"] && !folded.retracted.has(s.stepId) && !sessionRetracted(folded, s)).at(-1);
        const own = finish ? [p["sketch"], finish.stepId] : [p["sketch"]];
        const refs = [p["sketch"]];
        // To Object reads its face's or corner's step (after its resolution: a rebind may name a later one).
        const to = parseToObject(p["to"]);
        const ref = to && "face" in to ? to.face : to && "vertex" in to ? to.vertex : null;
        const res = ref ? folded.resolutions.get(conflictKey(step.stepId, ref)) : undefined;
        if (ref) {
          const toStep = res && "rebind" in res ? res.rebind.step : ref.step;
          own.push(toStep);
          refs.push(toStep);
        }
        // A join, cut or intersect reads the bodies as they stand at its place in the log, and so does Through All.
        // A new body waits only for moves affecting its sketch/To-object and deletes of a reused body name.
        return withComp((p["operation"] === undefined || p["operation"] === "new") && !throughAll(p) && p["through_all2"] !== true ? [...own, ...movesAffecting(step, folded, refs), ...deletesForName(step, folded)] : [...own, ...bodyStepsBefore(step, folded)]);
      }
      case "solid.combine":
      case "solid.remove":
        return withComp(bodyStepsBefore(step, folded));
      case "solid.move":
      case "solid.mirror":
        // The bodies as they stand at its place in the log, and the step whose edge or face it turns about or mirrors in.
        return withComp([
          ...bodyStepsBefore(step, folded),
          ...motionRefs(step.command, p).map(({ ref }) => {
            const res = folded.resolutions.get(conflictKey(step.stepId, ref));
            return res && "rebind" in res ? res.rebind.step : ref.step;
          }),
        ]);
      case "solid.pattern.rectangular":
      case "solid.pattern.circular":
      case "solid.pattern.path": {
        // The bodies as they stand at its place in the log, what a ring's axis or a path is read off, and the steps of the
        // faces it copies.
        const sketch = patternSketchId(step.command, p);
        const finish = sketch === undefined ? undefined : folded.steps.filter((s) => s.command === "sketch.finish" && s.params["sketch"] === sketch && !folded.retracted.has(s.stepId) && !sessionRetracted(folded, s)).at(-1);
        return withComp([...bodyStepsBefore(step, folded), ...(sketch === undefined ? [] : [sketch]), ...(finish ? [finish.stepId] : []), ...[...motionRefs(step.command, p), ...surfaceRefList(step)].map(({ ref }) => resolvedStep(step, folded, ref))]);
      }
      case "solid.emboss":
      case "solid.engrave": {
        // The sketch and its last finish, the bodies as they stand at its place in the log, and the face's step (after its
        // resolution: a rebind may name a later one).
        if (typeof p["sketch"] !== "string") return withComp(bodyStepsBefore(step, folded));
        const finish = folded.steps.filter((s) => s.command === "sketch.finish" && s.params["sketch"] === p["sketch"] && !folded.retracted.has(s.stepId) && !sessionRetracted(folded, s)).at(-1);
        const face = parseFaceRef(p["face"]);
        const res = face ? folded.resolutions.get(conflictKey(step.stepId, face)) : undefined;
        const faceStep = face ? [res && "rebind" in res ? res.rebind.step : face.step] : [];
        return withComp([p["sketch"], ...(finish ? [finish.stepId] : []), ...bodyStepsBefore(step, folded), ...faceStep]);
      }
      case "solid.hole": {
        const own: string[] = [];
        if (typeof p["sketch"] === "string") {
          const finish = folded.steps.filter((s) => s.command === "sketch.finish" && s.params["sketch"] === p["sketch"] && !folded.retracted.has(s.stepId) && !sessionRetracted(folded, s)).at(-1);
          own.push(p["sketch"], ...(finish ? [finish.stepId] : []));
        }
        const to = parseToObject(p["to"]);
        const ref = to && "face" in to ? to.face : to && "vertex" in to ? to.vertex : null;
        if (ref) {
          const res = folded.resolutions.get(conflictKey(step.stepId, ref));
          own.push(res && "rebind" in res ? res.rebind.step : ref.step);
        }
        return withComp([...own, ...bodyStepsBefore(step, folded)]);
      }
      case "canvas.insert": {
        // A canvas on a face waits for the face's step (after its resolution: a rebind may name a later one).
        const face = parseFacePlane(p["plane"]);
        if (!face) return compDep;
        const res = folded.resolutions.get(conflictKey(step.stepId, face));
        const faceStep = res && "rebind" in res ? res.rebind.step : face.step;
        return withComp([faceStep, ...movesAffecting(step, folded, [faceStep]), ...(facePlanePath(p["plane"]) ?? [])]);
      }
      case "canvas.edit":
      case "canvas.frame_sketch":
      case "canvas.calibrate":
      case "canvas.straighten":
      case "canvas.delete":
        // The canvas's insert (recorded by its step id): a step of a canvas whose insert waits for its face waits too.
        return withComp(typeof p["canvas"] === "string" ? [p["canvas"]] : []);
      case "solid.pipe": {
        // As solid.extrude: the path's sketch and its last finish; a new body waits for moves affecting the sketch and
        // deletes of a reused body name, a join, cut or intersect for the bodies as they stand at its place in the log.
        const sk = p["path_sketch"];
        if (typeof sk !== "string") return withComp(bodyStepsBefore(step, folded));
        const finish = folded.steps.filter((s) => s.command === "sketch.finish" && s.params["sketch"] === sk && !folded.retracted.has(s.stepId) && !sessionRetracted(folded, s)).at(-1);
        const own = finish ? [sk, finish.stepId] : [sk];
        return withComp((p["operation"] ?? "new") === "new" ? [...own, ...movesAffecting(step, folded, [sk]), ...deletesForName(step, folded)] : [...own, ...bodyStepsBefore(step, folded)]);
      }
      case "solid.box":
      case "solid.cylinder":
      case "solid.cone":
      case "solid.sphere":
      case "solid.torus":
      case "solid.wedge":
        // A new basic solid reads no more than a deleted body's name; a join, cut or intersect the bodies as they stand.
        return withComp((p["operation"] ?? "new") === "new" ? deletesForName(step, folded) : bodyStepsBefore(step, folded));
      case "solid.coil": {
        // A new coil reads nothing but its sketch, when it has one (as solid.pipe), and a deleted body's name; a join, cut or
        // intersect the bodies as they stand.
        const sk = p["sketch"];
        const finish = typeof sk === "string" ? folded.steps.filter((s) => s.command === "sketch.finish" && s.params["sketch"] === sk && !folded.retracted.has(s.stepId) && !sessionRetracted(folded, s)).at(-1) : undefined;
        const own = typeof sk === "string" ? [sk, ...(finish ? [finish.stepId] : [])] : [];
        return withComp((p["operation"] ?? "new") === "new" ? [...own, ...(typeof sk === "string" ? movesAffecting(step, folded, [sk]) : []), ...deletesForName(step, folded)] : [...own, ...bodyStepsBefore(step, folded)]);
      }
      case "solid.rib":
      case "solid.web": {
        // The sketch and its last finish, and the bodies as they stand at its place in the log: its walls run to them
        // whether they join them or not.
        const sk = p["sketch"];
        if (typeof sk !== "string") return withComp(bodyStepsBefore(step, folded));
        const finish = folded.steps.filter((s) => s.command === "sketch.finish" && s.params["sketch"] === sk && !folded.retracted.has(s.stepId) && !sessionRetracted(folded, s)).at(-1);
        return withComp([sk, ...(finish ? [finish.stepId] : []), ...bodyStepsBefore(step, folded), ...movesAffecting(step, folded, [sk]), ...deletesForName(step, folded)]);
      }
      case "solid.sweep": {
        // As solid.pipe, for the profile's sketch and every sketch the path names.
        const sketches = [...new Set([p["sketch"], p["path_sketch"], ...(Array.isArray(p["path"]) ? p["path"].map((e) => (typeof e === "object" && e !== null ? (e as Record<string, unknown>)["sketch"] : undefined)) : [])].filter((x): x is string => typeof x === "string"))];
        const own = sketches.flatMap((sk) => {
          const finish = folded.steps.filter((s) => s.command === "sketch.finish" && s.params["sketch"] === sk && !folded.retracted.has(s.stepId) && !sessionRetracted(folded, s)).at(-1);
          return finish ? [sk, finish.stepId] : [sk];
        });
        return withComp((p["operation"] ?? "new") === "new" ? [...own, ...movesAffecting(step, folded, sketches), ...deletesForName(step, folded)] : [...own, ...bodyStepsBefore(step, folded)]);
      }
      case "surface.extrude": {
        // As solid.extrude: the sketch and its last finish on the path, plus targeted moves and reused-name deletes.
        if (typeof p["sketch"] !== "string") return withComp(deletesForName(step, folded));
        const finish = folded.steps.filter((s) => s.command === "sketch.finish" && s.params["sketch"] === p["sketch"] && !folded.retracted.has(s.stepId) && !sessionRetracted(folded, s)).at(-1);
        return withComp([...(finish ? [p["sketch"], finish.stepId] : [p["sketch"]]), ...movesAffecting(step, folded, [p["sketch"]]), ...deletesForName(step, folded)]);
      }
      case "solid.revolve":
      case "surface.revolve": {
        // As an extrude: the sketch and its last finish, and an axis's other sketch and its finish; the steps its axis edge
        // or face and its To face name (after resolutions); a join, cut or intersect reads the bodies as they stand.
        const own: string[] = [];
        const sketchOf = (id: string) => {
          const finish = folded.steps.filter((s) => s.command === "sketch.finish" && s.params["sketch"] === id && !folded.retracted.has(s.stepId) && !sessionRetracted(folded, s)).at(-1);
          own.push(id, ...(finish ? [finish.stepId] : []));
        };
        if (typeof p["sketch"] === "string") sketchOf(p["sketch"]);
        const axis = parseRevolveAxis(p["axis"]);
        if (axis?.kind === "other") sketchOf(axis.sketch);
        for (const { ref } of revolveRefList(p)) {
          const res = folded.resolutions.get(conflictKey(step.stepId, ref));
          own.push(res && "rebind" in res ? res.rebind.step : ref.step);
        }
        const fresh = step.command === "surface.revolve" || (p["operation"] ?? "new") === "new";
        return withComp(fresh ? [...own, ...movesAffecting(step, folded, own), ...deletesForName(step, folded)] : [...own, ...bodyStepsBefore(step, folded)]);
      }
      case "surface.sweep":
      case "solid.loft":
      case "surface.loft": {
        // As a revolve: every sketch it reads (the profile's, the path's, each section's) and its last finish; a join,
        // cut or intersect reads the bodies as they stand.
        const own: string[] = [];
        for (const id of [...(typeof p["sketch"] === "string" ? [p["sketch"]] : []), ...extraSketches(step.command, p)]) {
          if (own.includes(id)) continue;
          const finish = folded.steps.filter((s) => s.command === "sketch.finish" && s.params["sketch"] === id && !folded.retracted.has(s.stepId) && !sessionRetracted(folded, s)).at(-1);
          own.push(id, ...(finish ? [finish.stepId] : []));
        }
        const fresh = step.command.startsWith("surface.") || (p["operation"] ?? "new") === "new";
        return withComp(fresh ? [...own, ...movesAffecting(step, folded, own), ...deletesForName(step, folded)] : [...own, ...bodyStepsBefore(step, folded)]);
      }
      case "surface.thicken": {
        // The step that made the body it thickens, as the thicken recorded it, or for an entry that records none the
        // last step before it in the log that makes a body of that name (thickenMaker).
        const bound = thickenBinding(step) ?? thickenMaker(step, folded);
        const own = bound === null ? [] : [bound];
        // A join, cut or intersect reads the bodies as they stand at its place in the log, as an extrude's does.
        return withComp(p["operation"] === undefined || p["operation"] === "new" ? [...own, ...movesAffecting(step, folded, own), ...deletesForName(step, folded)] : [...own, ...bodyStepsBefore(step, folded)]);
      }
      case "mesh.convert": {
        // The step that built the mesh body it converts, as recorded (convertBinding), and the moves of that body since.
        const bound = convertBinding(step) ?? convertMaker(step, folded);
        const own = bound === null ? [] : [bound];
        return withComp([...own, ...movesAffecting(step, folded, own)]);
      }
      case "surface.stitch":
      case "surface.unstitch":
      case "surface.reverse_normal":
      case "surface.offset":
      case "surface.patch":
      case "surface.trim":
      case "surface.untrim":
      case "surface.extend":
      case "surface.ruled":
      case "surface.blend":
      case "surface.boundary":
      case "surface.fillet":
      case "surface.chamfer":
      case "surface.fair":
      case "surface.match": {
        // A patch of a sketch's regions and a trim by a sketch's curves read the sketch and its last finish; every surface
        // tool reads the steps its faces or edges name (after resolutions) and the bodies as they stand at its place.
        const own: string[] = [];
        const curves = p["curves"];
        const sketch = typeof p["sketch"] === "string" ? p["sketch"] : curves !== null && typeof curves === "object" && typeof (curves as { sketch?: unknown }).sketch === "string" ? (curves as { sketch: string }).sketch : undefined;
        // A boundary network's other sketches too.
        for (const sk of [...(sketch !== undefined ? [sketch] : []), ...extraSketches(step.command, p)]) {
          if (own.includes(sk)) continue;
          const finish = folded.steps.filter((s) => s.command === "sketch.finish" && s.params["sketch"] === sk && !folded.retracted.has(s.stepId) && !sessionRetracted(folded, s)).at(-1);
          own.push(sk, ...(finish ? [finish.stepId] : []));
        }
        for (const { ref } of surfaceRefList(step)) {
          const res = folded.resolutions.get(conflictKey(step.stepId, ref));
          own.push(res && "rebind" in res ? res.rebind.step : ref.step);
        }
        return withComp([...own, ...bodyStepsBefore(step, folded)]);
      }
      case "solid.split_body": {
        // The steps whose faces or planes it names (after a resolution), its sketch and the sketch's last finish, and the
        // bodies as they stand at its place.
        const own = splitRefList(p).map(({ ref }) => resolvedStep(step, folded, ref));
        if (typeof p["sketch"] === "string") {
          const finish = folded.steps.filter((s) => s.command === "sketch.finish" && s.params["sketch"] === p["sketch"] && !folded.retracted.has(s.stepId) && !sessionRetracted(folded, s)).at(-1);
          own.push(p["sketch"], ...(finish ? [finish.stepId] : []));
        }
        return withComp([...own, ...bodyStepsBefore(step, folded)]);
      }
      case "solid.split_piece":
        return withComp(typeof p["split"] === "string" && p["split"] !== step.stepId ? [p["split"]] : []);
      case "solid.offset_face":
      case "solid.transform_face":
      case "solid.replace_face":
      case "face.delete":
      case "solid.split_face":
      case "solid.vertex_chamfer":
      case "body.repair":
      case "solid.scale":
      case "solid.align":
      case "solid.bounding_solid":
      case "solid.boundary_fill":
      case "solid.solid_sweep": {
        // The steps whose faces, edges, corners and planes it names (after a resolution), its sketch and that sketch's last
        // finish, and the bodies as they stand at its place.
        const sketches = bodyStepSketches(step.command, p).flatMap(({ id: sk }) => {
          const finish = folded.steps.filter((s) => s.command === "sketch.finish" && s.params["sketch"] === sk && !folded.retracted.has(s.stepId) && !sessionRetracted(folded, s)).at(-1);
          return finish ? [sk, finish.stepId] : [sk];
        });
        return withComp([...bodyStepRefs(step.command, p).map(({ ref }) => resolvedStep(step, folded, ref)), ...sketches, ...bodyStepsBefore(step, folded)]);
      }
      case "solid.shell":
      case "solid.thread": {
        // The step whose face it runs on, or each whose face it opens (after a resolution) and the bodies as they stand at its place.
        const own = surfaceRefList(step).map(({ ref }) => {
          const res = folded.resolutions.get(conflictKey(step.stepId, ref));
          return res && "rebind" in res ? res.rebind.step : ref.step;
        });
        return withComp([...own, ...bodyStepsBefore(step, folded)]);
      }
      case "solid.fillet":
      case "solid.chamfer": {
        if (isFullRound(step.command, p)) {
          // As a shell: the steps whose faces it names, and the bodies as they stand at its place.
          const own = surfaceRefList(step).map(({ ref }) => resolvedStep(step, folded, ref));
          return withComp([...own, ...bodyStepsBefore(step, folded)]);
        }
        const edgeSteps = (parseFilletEdges(p["edges"])?.refs ?? []).map((ref) => {
          const res = folded.resolutions.get(conflictKey(step.stepId, ref));
          return res && "rebind" in res ? res.rebind.step : ref.step;
        });
        return withComp([...edgeSteps, ...movesAffecting(step, folded, edgeSteps)]);
      }
      default:
        return compDep;
    }
  }

  /** What the Project, Intersect and Include 3D steps of the session `opener` opens read (linkProducers), once per fold. */
  private sessionReads(opener: FoldedStep, folded: Folded): readonly string[] {
    let byOpener = SESSION_READS.get(folded);
    if (!byOpener) {
      byOpener = new Map();
      for (const s of folded.steps) {
        if (!stepRefs(s.command, s.params)) continue;
        const o = sessionOpener(folded, s);
        if (o) byOpener.set(o.stepId, [...(byOpener.get(o.stepId) ?? []), ...this.linkProducers(s, folded)]);
      }
      SESSION_READS.set(folded, byOpener);
    }
    return (byOpener.get(opener.stepId) ?? []).filter((id) => id !== opener.stepId);
  }

  /** The steps a Project, Intersect or Include 3D step reads (after resolutions): a model reference's step, an earlier
   *  sketch with its last finish on the path, so an Edit Sketch of it further down the log is what the projection sees,
   *  and the placements a reference's `path` names, which a reparent may have put into a component made later. */
  private linkProducers(step: FoldedStep, folded: Folded): string[] {
    const list = stepRefs(step.command, step.params);
    if (!list) return [];
    const out: string[] = [];
    for (const v of list) {
      const r = parseLinkRef(v);
      if (typeof r === "string") continue;
      const named = refEntity(r);
      if (!named) continue;
      const res = folded.resolutions.get(conflictKey(step.stepId, named));
      const eff = res && "rebind" in res ? rebound(r, res.rebind) : r;
      const id = refEntity(eff)!.step;
      if ("path" in r && r.path) out.push(...r.path);
      if (eff.kind !== "sketch") out.push(id);
      else {
        const create = folded.steps.find((s) => s.command === "sketch.create" && (s.stepId === id || s.params["name"] === id));
        if (!create) continue;
        const finish = folded.steps.filter((s) => s.command === "sketch.finish" && s.params["sketch"] === create.stepId && !folded.retracted.has(s.stepId) && !sessionRetracted(folded, s)).at(-1);
        out.push(create.stepId, ...(finish ? [finish.stepId] : []));
      }
    }
    return out;
  }

  /**
   * A reference to an imported body picked on another file than the import reads now (src/ops/sources.ts): a conflict
   * on that reference, as an orphaned one is, with the roles of the body the import makes now as candidates; answered by
   * a rebind (the face meant, in the new file) or a retract. A reference a rebind answered is checked against the files
   * the rebind was picked on, and asks again under the same key; one a retract answered is not checked. Null when every
   * reference names the file it was picked on.
   */
  private staleReference(step: FoldedStep, folded: Folded, ctx: Ctx): { result: StepResult } | null {
    if (isFrozenLink(step)) return null;
    const stepAt = (id: string) => folded.steps[ctx.order.get(id) ?? -1];
    const look = { step: stepAt, maker: (id: string) => ctx.makerOf.get(id), inner: (id: string) => this.linkedSources(stepAt(id)) };
    const answered = folded.resolutionSources;
    // Each reference with the files to check: its own, or, once a rebind answered it, the rebind's.
    const checks: { ref: EntityRef; sources: RefSource[] }[] = [];
    const seen = new Set<string>();
    for (const s of recordedSources(step)) {
      const ref: EntityRef = s.role !== undefined ? { step: s.step, role: s.role } : { step: s.step, index: s.index ?? 0 };
      const key = conflictKey(step.stepId, ref);
      seen.add(key);
      const res = folded.resolutions.get(key);
      if (!res) checks.push({ ref, sources: [s] });
      else if ("rebind" in res) checks.push({ ref, sources: parseSources(answered?.get(key)) });
    }
    // A rebind of a reference that named no imported body may name one. A resolution is checked only while the step still
    // holds its reference (decision 55): a sketch amended off an imported face asks nothing about that face again.
    let held: Set<string> | null = null;
    for (const [key, sources] of answered ?? []) {
      if (seen.has(key) || !key.startsWith(`${step.stepId}:`) || !("rebind" in (folded.resolutions.get(key) ?? {}))) continue;
      held ??= new Set(heldRefs(step).map((r) => conflictKey(step.stepId, r)));
      if (!held.has(key)) continue;
      const ref = refOfConflictKey(key, step.stepId);
      if (ref) checks.push({ ref, sources: parseSources(sources) });
    }
    for (const { ref, sources } of checks) {
      const stale = staleSource(sources, look);
      if (!stale) continue;
      const picked = stale.ref;
      const topology = ctx.bodyOfStep.get(picked.step)?.topology;
      // A corner is named by three faces or more, an edge by two, a face by none.
      const bars = (picked.role ?? ref.role ?? "").split("|").length - 1;
      const kind = bars === 0 ? "face" : bars === 1 ? "edge" : "corner";
      const candidates = topology ? (kind === "face" ? topology.faces : kind === "edge" ? topology.edges : (topology.vertices ?? [])).map((x) => x.role) : [];
      const named = (r: EntityRef) => `${kind} ${r.role ?? r.index} of step ${r.step}`;
      const again = conflictKey(step.stepId, picked) === conflictKey(step.stepId, ref) ? "" : ` (picked again for ${named(ref)})`;
      const error = `${named(picked)}${again} was picked on ${sourceText(stale.was)}, and the import now reads ${sourceText(stale.now)}: pick the ${kind} again`;
      return stepConflict(step, ref, candidates, error);
    }
    return null;
  }

  /** An `occurrence.copy` (step A1): another placement of a component in a parent, by `transform` or derived from the
   *  occurrence it mirrors (`mirror`, as: instance). Gone with its component or its parent. */
  private runOccurrenceCopy(step: FoldedStep, folded: Folded, ctx: Ctx): { result: StepResult } {
    const p = step.params;
    const base = { stepId: step.stepId, command: step.command };
    const component = typeof p["component"] === "string" ? p["component"] : "";
    const parent = typeof p["parent"] === "string" ? p["parent"] : (step.component ?? ROOT_COMPONENT);
    const gone = (id: string) => folded.retracted.has(id) || ctx.deletedSteps.has(id) || ctx.componentsOff.has(id);
    for (const id of [component, parent]) {
      if (id === ROOT_COMPONENT || ctx.components.has(id)) continue;
      if (gone(id)) {
        ctx.onPath.delete(step.stepId);
        return stepRetracted(base);
      }
      return ctx.onPath.has(id) ? stepSkipped(base, `component ${id} did not build`) : stepFailed(base, `no component ${id}`);
    }
    if (component === ROOT_COMPONENT) return stepFailed(base, "the design itself is placed nowhere");
    if (wouldContainItself(ctx.occurrences, component, parent)) return stepFailed(base, "a component can't contain itself");
    if (ctx.occurrences.size >= MAX_OCCURRENCES) return stepFailed(base, "too many occurrences");
    const mirror = mirrorSpecOf(p);
    const transform = mirror ? (ctx.mirrorSeeds.get(step.stepId) ?? IDENTITY_MAT) : placementOf(p);
    if (!transform) return stepFailed(base, "`transform` must be a rigid placement (12 numbers, a rotation and a translation within 1e9 mm)");
    if (mirror) ctx.mirrored.set(step.stepId, mirror);
    ctx.occurrences.set(step.stepId, { id: step.stepId, component, parent, transform, grounded: p["grounded"] === true, number: nextOccurrenceNumber(ctx.occurrences, component), ...bomTypeIn(p) });
    ctx.stepComponent.set(step.stepId, parent);
    return { result: { ...base, status: "ok", memoHit: false } };
  }

  /** A `component.mirror.body` (NuoCAD's own; what `component.mirror` as opposite_hand makes): one body of the source
   *  component mirrored in its own plane square to `axis`, through its origin, following the source body (it reads it
   *  as it is once every step of its component has run). The mirrored component's placement does the rest. */
  private runMirrorBody(step: FoldedStep, ctx: Ctx): { result: StepResult } {
    const p = step.params;
    const maker = typeof p["source"] === "string" ? p["source"] : "";
    const axis = p["axis"] === 0 || p["axis"] === 1 || p["axis"] === 2 ? p["axis"] : null;
    const name = typeof p["name"] === "string" && p["name"].trim() ? p["name"].trim() : null;
    if (axis === null || !name) return stepFailed(step, "a mirrored body needs its source, an axis (0, 1 or 2) and a name");
    const sourceName = ctx.makers.get(maker);
    const source = sourceName === undefined ? undefined : ctx.bodies.get(sourceName);
    if (!source || source.maker !== maker) return stepFailed(step, `the body it mirrors (made by step ${maker}) is not in the design`);
    const taken = ctx.bodies.get(name);
    if (taken && taken.maker !== step.stepId) return stepFailed(step, `a body named ${name} exists already`);
    const m = ownReflection(axis);
    ctx.copied.set(step.stepId, maker);
    materialsAt(ctx, step.stepId, (t) => {
      addSeed(t, step.stepId, maker);
      copyMass(t, { maker: step.stepId, name }, maker);
    });
    const topology = ctx.topologyOf.get(source.body);
    const key = hash([step.command, ctx.stepHash.get(source.step) ?? source.step, maker, axis]);
    return this.buildBody(step, ctx, key, name, step.stepId, () => {
      const body = this.kernel.take({ op: "transform", body: source.body, matrix: m });
      return { body, topology: topology ? handedOn(movedTopology(topology, m)) : this.kernel.take({ op: "topology", body }) };
    });
  }

  /** The bodies step `id` built, with their faces, edges and corners where the bodies' in-place moves before step `at` (by
   *  default every one so far) carried them: a reference names geometry by the step that built it, and is read off the
   *  body as it stands. The entry itself when nothing moved them since. */
  private builtAt(ctx: Ctx, id: string, at?: string): { body: Body; name: string; topology: Topology; hash: string; parts: readonly StepPart[] } | undefined {
    const built = ctx.bodyOfStep.get(id);
    if (!built) return undefined;
    const before = at === undefined ? Infinity : (ctx.order.get(at) ?? Infinity);
    const parts = built.parts.map((p) => this.partAt(p, ctx.motions, before));
    if (parts.every((p, i) => p === built.parts[i])) return built;
    return { body: parts[0]!.body, name: built.name, topology: joinedTopology(parts), hash: hash([built.hash, parts.map((p, i) => motionSince(ctx.motions.get(p.maker), built.parts[i]!.moves, before))]), parts };
  }

  /** The body a thicken or a mesh.convert works on, which it names `name`: the one the step it binds (`bound`) built, of
   *  several the one of the maker it recorded (cadops boundMaker). When that step no longer changes that body (a move given
   *  other bodies, or taken back), the body as it stands at the step's place. */
  private boundBody(ctx: Ctx, bound: string | null, step: FoldedStep, name: unknown): ReturnType<Replayer["builtAt"]> {
    const maker = step.decided?.["maker"];
    const built = bound === null ? undefined : this.builtAt(ctx, bound, step.stepId);
    if (typeof maker !== "string") return built;
    // A step still there that did not build the body holds this one up, as any step that names it.
    if (!built && bound !== null && ctx.onPath.has(bound)) return undefined;
    const of = (b: typeof built) => {
      const part = b?.parts.find((x) => x.maker === maker);
      if (!b || !part) return undefined;
      return b.parts.length === 1 ? b : { body: part.body, name: part.name, topology: part.topology, hash: hash([b.hash, part.maker]), parts: [part] };
    };
    const own = of(built);
    if (own) return own;
    const now = this.namedBody(ctx, maker, name, step.stepId);
    return "error" in now ? undefined : of(this.builtAt(ctx, now.step, step.stepId));
  }

  /** One body of a step (StepPart) where its in-place moves before log place `before` carried it; itself for none. */
  partAt(p: StepPart, motions: ReadonlyMap<string, readonly BodyMotion[]>, before = Infinity): StepPart {
    const all = motions.get(p.maker);
    const m = motionSince(all, p.moves, before);
    if (!m) return p;
    return { ...p, body: this.placedBody(p.body, m), topology: movedTopology(p.topology, m), moves: p.moves + all!.slice(p.moves).filter((x) => x.order < before).length };
  }

  /** An in-place move of the body `maker` made: what is known of the body by its place goes along (its cosmetic threads,
   *  the points its face looks and imported face colours were given at, the pictures on its faces, which upstream places
   *  where the face is now). */
  private carry(ctx: Ctx, maker: string, motion: BodyMotion): void {
    for (const c of ctx.canvases.values()) {
      if (c.on !== maker) continue;
      const into = relativeFrame(ctx, c.component ?? ROOT_COMPONENT, componentOfBody(ctx, ctx.makers.get(maker) ?? "", motion.step));
      c.frame = placeFrame(into ? mulMat(into, mulMat(motion.m, invertRigid(into))) : motion.m, c.frame);
    }
    ctx.motions.set(maker, [...(ctx.motions.get(maker) ?? []), motion]);
    ctx.threads = ctx.threads.map((t) => (t.maker === maker ? movedThread(t, motion.m) : t));
    ctx.appearances.faces.forEach((f, i) => {
      if (f.maker === maker) ctx.appearances.faces[i] = { ...f, point: applyPoint(motion.m, f.point) };
    });
    const paint = ctx.importedPaint.get(maker);
    if (paint) ctx.importedPaint.set(maker, { ...paint, faces: paint.faces.map((f) => ({ ...f, point: applyPoint(motion.m, f.point) })) });
  }

  /**
   * solid.move and solid.mirror (bodyMotion.ts; upstream eval.rs Move and Mirror). A move without `copy` moves its bodies
   * where they are: each keeps its name, its maker and its faces' names, and a mirror with `combine` joins each body with
   * its own image. A copying move and a mirror without `combine` make one new body beside the one they name, in the
   * step's component (one body a step: cadops logs a step per body). Bodies are read by the makers the step recorded, so a
   * rename moves nothing.
   */
  private runMotion(step: FoldedStep, folded: Folded, ctx: Ctx, ownComp: string): { result: StepResult } {
    const p = step.params;
    const fail = (error: string) => stepFailed(step, error);
    const mirror = step.command === "solid.mirror";
    const bad = mirror ? mirrorParamsError(p) : moveParamsError(p);
    if (bad) return fail(`${bad[0].slice(1)} must be ${bad[1]}`);
    const names = Array.isArray(p["bodies"]) ? p["bodies"] : [];
    if (!names.length) return fail("`bodies` must list bodies");
    const makers = Array.isArray(step.decided?.["bodies"]) ? step.decided["bodies"] : [];
    const bodies: ResolvedBody[] = [];
    for (const [i, n] of names.entries()) {
      const b = this.namedBody(ctx, typeof makers[i] === "string" ? makers[i] : undefined, n, step.stepId);
      if ("error" in b) return fail(`body ${i + 1}: ${b.error}`);
      if (bodies.some((x) => x.maker === b.maker)) return fail(`body ${b.name} is listed twice`);
      bodies.push(b);
    }
    // What the motion is taken from on the model: a move's axis, a mirror's plane.
    let line: { origin: Vec3; dir: Vec3; component: string } | null = null;
    let plane: { origin: Vec3; normal: Vec3 } | null = null;
    if (mirror) {
      const given = parseMirrorPlane(p["plane"])!;
      if ("face" in given) {
        const located = this.locateFace(step, given.face, folded, ctx);
        if ("retracted" in located) {
          ctx.onPath.delete(step.stepId);
          return stepRetracted(step);
        }
        if ("result" in located) return located;
        const own = located.geometry.plane;
        if (!own) return fail(`face ${located.info.role} of step ${located.ref.step} is curved: a mirror needs a flat face`);
        const rel = this.pickedFrame(ctx, pickedPlacement(folded, step, given.face, "placement"), ownComp, located.component);
        plane = rel ? { origin: applyPoint(rel, own.origin), normal: applyDir(rel, own.normal) } : own;
      } else if ("plane" in given) {
        const located = this.locatePlane(step, given.plane, folded, ctx);
        if ("retracted" in located) {
          ctx.onPath.delete(step.stepId);
          return stepRetracted(step);
        }
        if ("result" in located) return located;
        if (located.component !== ownComp) return fail("the mirror plane belongs to another component: make the plane in the mirror's own");
        plane = { origin: located.frame.origin, normal: located.frame.normal };
      } else plane = given;
    } else {
      const about = parseMoveAbout(p["about"]);
      if (about) {
        const found = this.modelLine(step, folded, ctx, about, (maker, name, what) => {
          const b = this.namedBody(ctx, typeof maker === "string" ? maker : undefined, name, step.stepId);
          return "error" in b ? fail(`${what}: ${b.error}`) : b;
        });
        if ("retracted" in found) {
          ctx.onPath.delete(step.stepId);
          return stepRetracted(step);
        }
        if ("result" in found) return found;
        line = found;
      }
    }
    // Each body's motion, in its own component's coordinates.
    const frames = Array.isArray(step.decided?.["frames"]) ? step.decided["frames"] : [];
    const motionOf = (b: ResolvedBody, i: number): Mat34 => {
      if (plane) return mirrorMotion(plane, relativeFrame(ctx, b.component, ownComp));
      const rel = line ? relativeFrame(ctx, b.component, line.component) : null;
      return moveMotion(p, recordedFrame(frames[i]), line ? (rel ? { origin: applyPoint(rel, line.origin), dir: applyDir(rel, line.dir) } : line) : undefined);
    };
    const motions = bodies.map(motionOf);
    const named = (b: ResolvedBody) => ctx.topologyOf.get(b.body) ?? this.kernel.take({ op: "topology", body: b.body });
    const keyOf = (extra: unknown[]) => hash([step.stepId, bodies.map((b, i) => [b.maker, ctx.stepHash.get(b.step) ?? "", motions[i]]), ...extra]);
    if (!changesInPlace(step.command, p)) {
      if (bodies.length !== 1) return fail("a step copies one body: copy each in a step of its own");
      const source = bodies[0]!;
      const holds = (n: string) => ctx.bodies.has(n) || ctx.consumed.has(n);
      const name = typeof p["name"] === "string" && p["name"].trim() ? p["name"] : uniqueBodyName(source.name, holds);
      const taken = nameTaken(ctx, name);
      if (taken) return fail(taken);
      // The copy is the step's component's, where the source's placement showed it when a move was made; a mirror reads
      // the placements as they are, as its plane is read.
      const rel = mirror ? relativeFrame(ctx, ownComp, source.component) : source.component === ownComp ? null : (recordedFrame(step.decided?.["copy_frame"]) ?? relativeFrame(ctx, ownComp, source.component));
      const m = rel ? mulMat(rel, motions[0]!) : motions[0]!;
      const copyOf = (): Body => {
        const body = this.kernel.take({ op: "transform", body: source.body, matrix: m });
        if (plane) {
          const into = relativeFrame(ctx, source.component, ownComp);
          this.mirrored.set(body, { source: source.body, plane: into ? { origin: applyPoint(into, plane.origin), normal: applyDir(into, plane.normal) } : plane });
        }
        return body;
      };
      ctx.copied.set(step.stepId, source.maker);
      const made = this.buildBody(step, ctx, keyOf(["copy", rel]), name, step.stepId, () => ({
        body: copyOf(),
        topology: copiedNames(movedTopology(named(source), m), step.stepId, (r) => qualified(ctx, r)),
      }));
      if (made.result.status === "ok") {
        this.copyCarries(ctx, source, { name, maker: step.stepId, topology: made.result.topology! }, m);
        materialsAt(ctx, step.stepId, (t) => copyMass(t, { maker: step.stepId, name }, source.maker));
      }
      return made;
    }
    if (!mirror) {
      // Of several bodies, each one's faces are told apart by its maker, as a boolean's operands are. A move whose bodies
      // were edited names them as it did when it landed (cadops motionDecision), or the later steps would lose their faces.
      const bare = step.decided?.["bare"] === undefined ? (bodies.length === 1 ? bodies[0]!.maker : null) : step.decided["bare"];
      return this.buildBodies(step, ctx, keyOf(["names", bare]), bodies.map((b) => b.name), () => ({
        changes: bodies.map((b, i) => {
          const t = b.maker === bare ? named(b) : qualifiedTopology(ctx, b.maker, named(b));
          return { name: b.name, maker: b.maker, body: this.kernel.take({ op: "transform", body: b.body, matrix: motions[i]! }), topology: handedOn(movedTopology(t, motions[i]!)), motion: motions[i]! };
        }),
        primary: bodies[0]!.name,
      }));
    }
    const open = bodies.find((b) => this.isSurface(b.body));
    if (open) return fail(surfaceRefusal(open, "join"));
    const made = this.buildBodies(step, ctx, keyOf(["combine"]), bodies.map((b) => b.name), () => {
      const warnings: string[] = [];
      const changes = bodies.map((b, i) => {
        const own = this.roled(ctx, b);
        const image = { body: this.kernel.take({ op: "transform", body: b.body, matrix: motions[i]! }), faceRoles: own.faceRoles.map((r) => `${step.stepId}:${r}`) };
        const joined = this.kernel.take({ op: "boolean", operation: "join", target: own, tools: [image] });
        if (joined.pieces > 1) warnings.push(piecesWarning(b.name, joined.pieces));
        return { name: b.name, maker: b.maker, body: joined.body, topology: joined.topology };
      });
      return { changes, primary: bodies[0]!.name, ...(warnings.length ? { warning: warnings.join("; ") } : {}) };
    });
    // Each body's threads are on its image too, turned the other way (upstream copied_threads), except one that lands on a
    // thread the body has already, as in a second mirror in one plane (upstream dedup_threads).
    if (made.result.status === "ok") {
      for (const t of [...ctx.threads]) {
        const i = bodies.findIndex((b) => b.maker === t.maker);
        const image = i < 0 ? null : { ...movedThread(t, motions[i]!), step: step.stepId };
        if (image && !ctx.threads.some((x) => sameThread(x, image))) ctx.threads.push(image);
      }
    }
    return made;
  }

  /**
   * solid.pattern.rectangular and solid.pattern.circular of whole bodies (bodyPattern.ts; upstream eval.rs pattern_bodies
   * and join_pattern_copies). Every copy is a body of its own in the component of the body it is of, known by the step and
   * its place in the pattern (patternMaker), so another count, spacing or skip leaves the other copies and what names them
   * as they were. With `join`, the bodies and copies that touch or overlap become one body, the first of the bodies among
   * them, or the first copy where none is.
   */
  private runPattern(step: FoldedStep, folded: Folded, ctx: Ctx, ownComp: string): { result: StepResult } {
    const p = step.params;
    if (!isSolidPattern(step.command)) return stepFailed(step, `${step.command} is no pattern`);
    const command = step.command, join = p["join"] === true;
    const fail = (error: string) => stepFailed(step, error);
    const problem = (x: PatternProblem) => fail(`${x[0].slice(1)} must be ${x[1]}`);
    const bad = solidPatternError(command, p);
    if (bad) return problem(bad);
    const faces = patternFaces(p);
    if (faces) return this.patternOfFaces(step, command, faces, folded, ctx, ownComp);
    const features = patternFeatures(p);
    if (features) return this.patternOfFeatures(step, command, features, folded, ctx, ownComp);
    const given = Array.isArray(p["bodies"]) ? p["bodies"] : [];
    if (!given.length) return fail("`bodies` must list bodies");
    const makers = Array.isArray(step.decided?.["bodies"]) ? step.decided["bodies"] : [];
    const bodies: ResolvedBody[] = [];
    for (const [i, n] of given.entries()) {
      const b = this.namedBody(ctx, typeof makers[i] === "string" ? makers[i] : undefined, n, step.stepId);
      if ("error" in b) return fail(`body ${i + 1}: ${b.error}`);
      if (bodies.some((x) => x.maker === b.maker)) return fail(`body ${b.name} is listed twice`);
      bodies.push(b);
    }
    const open = join ? bodies.find((b) => this.isSurface(b.body)) : undefined;
    if (open) return fail(surfaceRefusal(open, "join"));
    const line = this.patternLine(step, folded, ctx, ownComp);
    if (line && "retracted" in line) {
      ctx.onPath.delete(step.stepId);
      return stepRetracted(step);
    }
    if (line && "result" in line) return line;
    // From the component of each body to the step's, whose coordinates the places are in.
    const into = bodies.map((b) => relativeFrame(ctx, ownComp, b.component));
    const width = (dir: Vec3): number => {
      const [x, y] = frameAxes(dir), flat: Mat34 = [dir[0], dir[1], dir[2], 0, x[0], x[1], x[2], 0, y[0], y[1], y[2], 0];
      const spans = bodies.map((b, i) => this.measurePlaced(b.body, into[i] ? mulMat(flat, into[i]) : flat).bbox);
      return Math.max(...spans.map((s) => s.max[0])) - Math.min(...spans.map((s) => s.min[0]));
    };
    const way = this.patternWay(step, folded, ctx, ownComp, () => {
      const at = bodies.map((b, i) => middleOf(this.measurePlaced(b.body, into[i] ?? IDENTITY_MAT).bbox));
      return scale(at.reduce((a, b) => add(a, b)), 1 / at.length);
    });
    if (way && "retracted" in way) {
      ctx.onPath.delete(step.stepId);
      return stepRetracted(step);
    }
    if (way && "result" in way) return way;
    const shown = (r: { result: StepResult }) => (way ? followedIn(way.listed, way.followed, r) : r);
    const space: PatternSpace = { frame: recordedFrame(step.decided?.["frame"]), ...(line ? { line } : {}), ...(way ? { way } : {}), width };
    const placed = patternSlots(command, p, space);
    if (!isSlots(placed)) return shown(problem(placed));
    const { slots, left } = join ? offOriginal(placed) : { slots: placed, left: undefined };
    // Each copy: what it is of, what carries that body there in its own coordinates, who it is and what it is called.
    const numbers = sourceNumbers(step.decided, bodies.length);
    const copies = this.patternNames(step, folded, ctx, command, bodies, numbers, slots);
    if (typeof copies === "string") return shown(fail(copies));
    const moves = copies.map(({ source, slot }) => {
      const rel = into[source];
      return rel ? mulMat(invertRigid(rel), mulMat(slot.m, rel)) : slot.m;
    });
    const order = ctx.order.get(step.stepId) ?? 0;
    copies.forEach((c, k) => {
      ctx.order.set(c.maker, order + (k + 1) / (copies.length + 1));
      ctx.stepComponent.set(c.maker, bodies[c.source]!.component);
      ctx.copied.set(c.maker, bodies[c.source]!.maker);
    });
    const key = hash([step.stepId, "pattern", join, bodies.map((b) => [b.maker, b.component, ctx.stepHash.get(b.step) ?? ""]), copies.map((c, k) => [c.maker, moves[k]]), ...(join ? crossKeys(ctx, bodies[0]!.component, bodies) : [])]);
    const namedTopology = (b: ResolvedBody) => ctx.topologyOf.get(b.body) ?? this.kernel.take({ op: "topology", body: b.body });
    const names = [...bodies.map((b) => b.name), ...copies.map((c) => c.name)];
    const made = shown(this.buildBodies(step, ctx, key, names, () => {
      const built = copies.map((c, k) => {
        const source = bodies[c.source]!;
        return { name: c.name, maker: c.maker, component: source.component, step: step.stepId, body: this.kernel.take({ op: "transform", body: source.body, matrix: moves[k]! }), topology: copiedNames(movedTopology(namedTopology(source), moves[k]!), c.maker, (r) => qualified(ctx, r), true) };
      });
      if (!join) return { changes: built, ...(built.length ? { primary: built[0]!.name } : {}) };
      return warnedOf(this.joinedCopies(ctx, step, bodies, built), left);
    }));
    if (made.result.status !== "ok") return made;
    copies.forEach((c, k) => this.patternCopyCarries(ctx, step, bodies[c.source]!, c, moves[k]!));
    // Copies of several bodies joined with each other are of no one of them, and count; so do those of a pattern of features.
    if (!join || bodies.length === 1) for (const c of copies) if (ctx.bodies.get(c.name)?.maker === c.maker) materialsAt(ctx, step.stepId, (t) => copyMass(t, c, bodies[c.source]!.maker));
    this.joinedKeepThreads(ctx, step, bodies);
    return made;
  }

  /** What copy `copy` of a pattern takes over from the body it is of, carried there by `m`: all copyCarries says, or, where
   *  copies are joined, the look of one that stayed a body of its own, and the threads, which the body it is part of has
   *  then. `topology`: the names of its faces as it was copied, where the step changed it since. `threads`: which of the
   *  source's threads are on it. */
  private patternCopyCarries(ctx: Ctx, step: FoldedStep, source: ResolvedBody, copy: { readonly name: string; readonly maker: string; readonly topology?: Topology }, m: Mat34, threads: (t: ThreadInfo) => boolean = () => true): void {
    const e = ctx.bodies.get(copy.name), own = e?.maker === copy.maker ? e : undefined;
    if (step.params["join"] !== true && own) return this.copyCarries(ctx, source, { name: copy.name, maker: copy.maker, topology: copy.topology ?? ctx.topologyOf.get(own.body)! }, m, threads);
    const holder = own ?? this.joinedInto(ctx, step, copy.maker);
    if (!holder) return;
    // Copies joined into a body of the step's own follow the material of all they are of (upstream's unanimous seeds).
    if (makerStep(holder.maker) === step.stepId) materialsAt(ctx, step.stepId, (t) => addSeed(t, holder.maker, source.maker));
    const look = own ? ctx.appearances.bodies.get(source.maker) : undefined;
    if (look && !ctx.appearances.bodies.has(copy.maker)) ctx.appearances.bodies.set(copy.maker, { look: look.look, body: copy.name });
    const rel = relativeFrame(ctx, holder.component, source.component);
    for (const t of ctx.threads.filter((x) => x.maker === source.maker && x.step !== step.stepId && threads(x))) {
      const image = { ...movedThread(t, rel ? mulMat(rel, m) : m), step: step.stepId, maker: holder.maker, body: ctx.makers.get(holder.maker)! };
      if (!ctx.threads.some((x) => sameThread(x, image))) ctx.threads.push(image);
    }
  }

  /** The body `step` built that has faces of the body of `maker`, which it joined to it. */
  private joinedInto(ctx: Ctx, step: FoldedStep, maker: string): { readonly maker: string; readonly component: string } | undefined {
    return [...ctx.bodies.values()].find((b) => b.step === step.stepId && ctx.topologyOf.get(b.body)?.faces.some((f) => [f.role, ...(f.also ?? [])].some((r) => r.startsWith(`${maker}:`))));
  }

  /** The threads of those of `bodies` that pattern `step` joined to another body are that body's now. */
  private joinedKeepThreads(ctx: Ctx, step: FoldedStep, bodies: readonly ResolvedBody[]): void {
    const left = new Set([...ctx.bodies.values()].map((b) => b.maker));
    for (const b of bodies) {
      const holder = left.has(b.maker) || !ctx.threads.some((t) => t.maker === b.maker) ? undefined : this.joinedInto(ctx, step, b.maker);
      if (holder) this.giveThreads(ctx, b, holder);
    }
  }

  /** The threads of body `from` are body `into`'s from here on, in its component's coordinates. One it has already is not
   *  listed twice. */
  private giveThreads(ctx: Ctx, from: { readonly maker: string; readonly component: string }, into: { readonly maker: string; readonly component: string }): void {
    const rel = relativeFrame(ctx, into.component, from.component), had = ctx.threads.filter((t) => t.maker === into.maker);
    ctx.threads = ctx.threads.flatMap((t) => {
      if (t.maker !== from.maker) return [t];
      const given = { ...(rel ? movedThread(t, rel) : t), maker: into.maker, body: ctx.makers.get(into.maker)! };
      return had.some((x) => sameThread(x, given)) ? [] : [given];
    });
  }

  /**
   * A pattern of picked faces (upstream crates/doc/src/eval_pattern_faces.rs): what the faces close in on their body, a
   * pocket, a hole or a boss, is cut from that body, or joined to it, at every place. The kernel makes it from the body as
   * it stands (the kernel's faceSetTool), so a body without steps of its own, a file's, takes it too, and a deeper
   * pocket is copied deeper. A copy keeps the shape it was picked with: one that runs over the body's edge is cut off
   * there. Its faces are `<body maker>:<step>~3:<the face's own name>`.
   */
  private patternOfFaces(step: FoldedStep, command: SolidPatternCommand, faces: readonly EntityRef[], folded: Folded, ctx: Ctx, ownComp: string): { result: StepResult } {
    const p = step.params, fail = (error: string) => stepFailed(step, error);
    const found = this.pickedFaces(step, faces, folded, ctx);
    if ("result" in found) return found;
    const { located } = found;
    const first = located[0]!, other = located.find((f) => f.maker !== first.maker);
    if (other) return fail(`the picked faces are on ${first.name} and ${other.name}: pick faces of one body, or make one pattern per body`);
    const body = this.namedBody(ctx, first.maker, first.name, step.stepId);
    if ("error" in body) return fail(`body: ${body.error}`);
    if (this.isSurface(body.body)) return fail(`${body.name} is a ${isMeshBody(body.body) ? "mesh" : "surface"} body: a pattern of faces needs a solid body`);
    const line = this.patternLine(step, folded, ctx, ownComp);
    if (line && "retracted" in line) {
      ctx.onPath.delete(step.stepId);
      return stepRetracted(step);
    }
    if (line && "result" in line) return line;
    const target = this.roled(ctx, body), topology = ctx.topologyOf.get(body.body) ?? this.kernel.take({ op: "topology", body: body.body });
    const picked = new Set<number>();
    for (const f of located) {
      const k = this.leftOfFace(body, topology, f);
      if (!k?.length || (k.length > 1 && !k.pieces)) return fail(`Pattern: no face of ${body.name} is left of ${f.what}: edit the pattern and pick the faces again`);
      for (const i of k) picked.add(i);
    }
    const prefix = `${body.maker}:`, rel = relativeFrame(ctx, ownComp, body.component);
    const made = () => this.faceSet(body.body, [...picked].sort((a, b) => a - b), target.faceRoles.map((r) => (r.startsWith(prefix) ? r.slice(prefix.length) : r)));
    // Only a total length asks how wide the picked shape is, on every replay: faceSet keeps the answer.
    const width = (dir: Vec3): number => {
      const set = made();
      if (typeof set === "string") throw new Error(FACE_SET_REFUSED[set]);
      const [x, y] = frameAxes(dir), flat: Mat34 = [dir[0], dir[1], dir[2], 0, x[0], x[1], x[2], 0, y[0], y[1], y[2], 0];
      const spans = set.tools.map((t) => this.measurePlaced(t.body, rel ? mulMat(flat, rel) : flat).bbox);
      return Math.max(...spans.map((s) => s.max[0])) - Math.min(...spans.map((s) => s.min[0]));
    };
    let slots: ReturnType<typeof patternSlots>;
    try {
      slots = patternSlots(command, p, { frame: recordedFrame(step.decided?.["frame"]), ...(line ? { line } : {}), width });
    } catch (e) {
      return fail(describe(e));
    }
    if (!isSlots(slots)) return fail(`${slots[0].slice(1)} must be ${slots[1]}`);
    const copies = slots.map((s) => ({ maker: patternMaker(step.stepId, s.place), m: rel ? mulMat(invertRigid(rel), mulMat(s.m, rel)) : s.m }));
    const key = hash([step.stepId, "pattern faces", body.maker, ctx.stepHash.get(body.step) ?? "", [...picked].sort((a, b) => a - b), copies]);
    const { result } = this.buildBodies(step, ctx, key, [body.name], () => {
      const set = made();
      if (typeof set === "string") throw new Error(FACE_SET_REFUSED[set]);
      const warnings: string[] = [], more = set.added.length;
      if (more) warnings.push(`also copied ${more} more face${more === 1 ? "" : "s"} of the same pocket or boss, which the picked faces need to close`);
      const tools = copies.map((c) => set.tools.map((t): RoledBody => ({ body: this.kernel.take({ op: "transform", body: t.body, matrix: c.m }), faceRoles: t.faceRoles.map((r) => `${prefix}${c.maker}:${r}`) })));
      const met = tools.filter((ts) => ts.some((t) => this.kernel.take({ op: "meets", a: body.body, b: t.body })));
      const outside = (n: number): void => void (n && warnings.push(`${n} of ${tools.length} copies fall outside ${backticked([body])} and change nothing`));
      const as = (now: Body | null, of?: Topology): Outcome => ({ changes: [{ name: body.name, maker: body.maker, body: now, ...(of ? { topology: of } : {}) }], ...(now ? { primary: body.name } : {}), ...(warnings.length ? { warning: warnings.join("; ") } : {}) });
      const pieces = met.length ? this.kernel.take({ op: "lumps", body: body.body }).length : 0;
      if (set.joins) {
        const apart = tools.findIndex((ts) => !met.includes(ts));
        if (apart >= 0) throw new Error(`copy ${apart + 1} of the picked shape does not touch ${body.name}: change the spacing or count so every copy lands on the body`);
      }
      if (!met.length) {
        outside(tools.length);
        return as(body.body, topology);
      }
      const now = this.withCopies(set.joins ? "join" : "cut", target, met.flat());
      if (!set.joins) {
        // A copy that left no face on the body may only touch it: it takes nothing then either.
        const left = new Set(now.topology.faces.map((f) => f.role.slice(prefix.length).split(":")[0]!));
        const idle = now.body ? met.filter((ts) => !left.has(copies[tools.indexOf(ts)]!.maker) && ts.every((t) => !this.kernel.take({ op: "boolean", operation: "intersect", target, tools: [t] }).body)) : [];
        outside(tools.length - met.length + idle.length);
      }
      if (set.joins && now.pieces > pieces) throw new Error(`a copy of the picked shape only touches ${body.name} along an edge or at a point: change the spacing or count`);
      if (!now.body) warnings.push(`the cut removes all of ${backticked([body])}`);
      else if (now.pieces > Math.max(pieces, 1)) warnings.push(piecesWarning(body.name, now.pieces));
      return as(now.body, now.body ? now.topology : undefined);
    });
    return { result: { ...result, shelled: { maker: body.maker, before: body.step, prefixed: rolesUnder(prefix, topology) } } };
  }

  /**
   * A pattern of features (upstream eval.rs replay_pattern): what each feature did, done again at every place, feature by
   * feature in the order of the log, so a hole goes through a copied boss and a chamfer finds the edge of a copied hole. A
   * boss or a cut is the step's own shape moved there (Outcome.applied), one Through All as long as the bodies there need;
   * a hole is drilled from the face at its copy; a fillet or a chamfer takes the edge at the moved place, which another of
   * the features makes. A feature that names its bodies changes those, any other one every body of its component it meets.
   * A feature that made a body of its own is copied as it made it, each copy a body as in a pattern of bodies, and what
   * the other features did to that body they do to its copies. The copies' faces are `<body maker>:<step>~3:<feature>:<role>`.
   */
  private patternOfFeatures(step: FoldedStep, command: SolidPatternCommand, given: readonly string[], folded: Folded, ctx: Ctx, ownComp: string): { result: StepResult } {
    const p = step.params, fail = (error: string) => stepFailed(step, error);
    const labels = featureNamesOf(folded, ctx.deletedSteps), nameOf = (id: string) => labels.get(id) ?? id;
    const here = ctx.order.get(step.stepId) ?? Infinity, orderOf = (id: string) => ctx.order.get(id) ?? Infinity;
    const componentNow = (maker: string) => [...ctx.bodies.values()].find((b) => b.maker === maker)?.component ?? ctx.stepComponent.get(maker) ?? ownComp;
    const numbers = sourceNumbers(step.decided, given.length);
    const sources: FeatureSource[] = [];
    for (const [i, id] of given.entries()) {
      const src = folded.steps.find((s) => s.stepId === id);
      if (!src) return fail(`no feature \`${id}\``);
      if (!ctx.onPath.has(id) || ctx.deletedSteps.has(id)) return fail(`feature ${id} (${src.command}) is not in the design any more: take it out of the pattern's \`features\``);
      if (orderOf(id) >= here) return fail(`\`${nameOf(id)}\` comes after the pattern: a pattern copies the features before it`);
      const refused = featureRefusal(nameOf(id), src.command, src.params);
      if (refused) return fail(refused);
      const did = ctx.applied.get(id);
      if (!did) return stepSkipped(step, `producer step ${id} did not build`);
      const built = this.builtAt(ctx, id, step.stepId), part = built?.parts.find((x) => x.maker === id);
      if (built?.parts.some((x) => x.maker !== id && makerStep(x.maker) === id)) return fail(`\`${nameOf(id)}\` makes bodies of its own: give those in \`bodies\` instead`);
      if (!part && !did.length) return fail(`\`${nameOf(id)}\` cannot be patterned yet`);
      const body = part ? { name: ctx.makers.get(id) ?? part.name, body: part.body, step: id, maker: id, component: componentNow(id), topology: part.topology } : null;
      // A body the feature changed may have been moved since: the copies are where it is now.
      const changed = ctx.bodyOfStep.get(id)?.parts ?? [], on = changed[0], since = on ? motionSince(ctx.motions.get(on.maker), on.moves, here) : null;
      // A body given to another component since keeps its coordinates there (component.move_bodies, move_features), and what
      // the step did to it goes along, unless another of its bodies stayed.
      const nowIn = (c: string): string => {
        const there = changed.filter((x) => componentAt(ctx, x.maker, id) === c).map((x) => componentNow(x.maker));
        return there.length ? (there.includes(c) ? c : there[0]!) : c === (src.component ?? ROOT_COMPONENT) ? (ctx.stepComponent.get(id) ?? c) : c;
      };
      const applied = did.map((a): Applied => (a.kind === "blend" ? { ...a, component: componentNow(a.body) } : { ...a, component: nowIn(a.component), on: isMakers(a.on) ? a.on : { component: nowIn(a.on.component) } }));
      sources.push({ id, number: numbers[i]!, command: src.command, params: src.params, applied, body, on: on?.maker ?? null, moved: since ? { m: since, component: componentNow(on!.maker) } : null });
    }
    sources.sort((a, b) => orderOf(a.id) - orderOf(b.id));
    const open = p["join"] === true ? sources.find((s) => s.body && this.isSurface(s.body.body))?.body : undefined;
    if (open) return fail(surfaceRefusal(open, "join"));
    const line = this.patternLine(step, folded, ctx, ownComp);
    if (line && "retracted" in line) {
      ctx.onPath.delete(step.stepId);
      return stepRetracted(step);
    }
    if (line && "result" in line) return line;
    // The motion of a feature's bodies since it, in component `c`; and slot motion `m`, given in the step's component.
    const since = (src: FeatureSource, c: string): Mat34 | null => {
      const rel = src.moved && relativeFrame(ctx, c, src.moved.component);
      return src.moved && (rel ? mulMat(rel, mulMat(src.moved.m, invertRigid(rel))) : src.moved.m);
    };
    const inside = (m: Mat34, c: string): Mat34 => {
      const rel = relativeFrame(ctx, ownComp, c);
      return rel ? mulMat(invertRigid(rel), mulMat(m, rel)) : m;
    };
    // Only a total length asks how wide the features are.
    const width = (dir: Vec3): number => {
      const [x, y] = frameAxes(dir), flat: Mat34 = [dir[0], dir[1], dir[2], 0, x[0], x[1], x[2], 0, y[0], y[1], y[2], 0];
      const spans = sources.flatMap((src) => [
        ...(src.body ? [{ body: src.body.body, component: src.body.component, m: null }] : []),
        ...src.applied.flatMap((a) => (a.kind === "blend" ? [] : a.tools.map((t) => ({ body: "faceRoles" in t ? t.body : t, component: a.component, m: since(src, a.component) })))),
      ]).map(({ body, component, m }) => {
        const rel = relativeFrame(ctx, ownComp, component), into = rel ? mulMat(flat, rel) : flat;
        return this.measurePlaced(body, m ? mulMat(into, m) : into).bbox;
      });
      return spans.length ? Math.max(...spans.map((s) => s.max[0])) - Math.min(...spans.map((s) => s.min[0])) : 0;
    };
    // The middle of the box round all the features are made of, a hole by the places it is drilled at; a rounding has none.
    const way = this.patternWay(step, folded, ctx, ownComp, () => {
      const at = sources.flatMap((src) => [
        ...(src.body ? [this.boxIn(ctx, ownComp, src.body.component, src.body.body, null)] : []),
        ...src.applied.flatMap((a): { min: Vec3; max: Vec3 }[] => {
          const m = since(src, a.component), rel = relativeFrame(ctx, ownComp, a.component), here = (q: Vec3) => (rel ? applyPoint(rel, m ? applyPoint(m, q) : q) : m ? applyPoint(m, q) : q);
          return a.kind === "blend" ? [] : a.kind === "hole" ? a.spots.map((x) => ({ min: here(x.at), max: here(x.at) })) : a.tools.map((t) => this.boxIn(ctx, ownComp, a.component, t.body, m));
        }),
      ]);
      return at.length ? middleOf(at.reduce((a, b) => ({ min: [Math.min(a.min[0], b.min[0]), Math.min(a.min[1], b.min[1]), Math.min(a.min[2], b.min[2])], max: [Math.max(a.max[0], b.max[0]), Math.max(a.max[1], b.max[1]), Math.max(a.max[2], b.max[2])] }))) : null;
    });
    if (way && "retracted" in way) {
      ctx.onPath.delete(step.stepId);
      return stepRetracted(step);
    }
    if (way && "result" in way) return way;
    const shown = (r: { result: StepResult }) => (way ? followedIn(way.listed, way.followed, r) : r);
    const placed = patternSlots(command, p, { frame: recordedFrame(step.decided?.["frame"]), ...(line ? { line } : {}), ...(way ? { way } : {}), width });
    if (!isSlots(placed)) return shown(fail(`${placed[0].slice(1)} must be ${placed[1]}`));
    const { slots, left } = offOriginal(placed);
    const size = slots.length * sources.reduce((n, src) => n + src.applied.length + (src.body ? 1 : 0), 0);
    if (size > MAX_SOLID_INSTANCES) return fail(`the pattern would repeat ${size} features (its own copies of ${sources.length}): at most ${MAX_SOLID_INSTANCES} in one pattern`);
    const copies = this.patternNames(step, folded, ctx, command, sources.map((s) => s.body), sources.map((s) => s.number), slots);
    if (typeof copies === "string") return fail(copies);
    copies.forEach((c, k) => {
      const source = sources[c.source]!.body!;
      ctx.order.set(c.maker, here + (k + 1) / (copies.length + 1));
      ctx.stepComponent.set(c.maker, source.component);
      ctx.copied.set(c.maker, source.maker);
    });
    // The bodies the features work on, as they stand at the pattern's place. A copied one's copies are made as it goes.
    const bodies = new Map<string, ResolvedBody>();
    for (const src of sources) {
      for (const a of src.applied) {
        const on = a.kind === "blend" ? [a.body] : a.on;
        if (!isMakers(on)) for (const b of this.bodiesIn(ctx, on.component, step.stepId)) bodies.set(b.maker, b);
        else for (const maker of on) {
          if (sources.some((s) => s.body?.maker === maker)) continue;
          const b = this.namedBody(ctx, maker, undefined, step.stepId);
          if ("error" in b) return fail(`\`${nameOf(src.id)}\`: ${b.error}`);
          bodies.set(maker, b);
        }
      }
      const own = src.body && this.namedBody(ctx, src.id, undefined, step.stepId);
      if (own && !("error" in own)) bodies.set(own.maker, own);
    }
    const scope = [...bodies.values()].sort((a, b) => orderOf(a.maker) - orderOf(b.maker));
    const key = hash([
      step.stepId, "pattern features", p["join"] === true,
      sources.map((s) => [s.id, s.number, nameOf(s.id), ctx.stepHash.get(s.id) ?? "", s.moved, [...s.applied.map((a) => a.component), ...(s.body ? [s.body.component] : [])].map((c) => { const rel = relativeFrame(ctx, ownComp, c); return [c, rel && placementKey(rel)]; })]),
      slots.map((s) => [s.place, s.m]),
      scope.map((b) => [b.maker, b.component, ctx.stepHash.get(b.step) ?? ""]),
      copies.map((c) => c.maker),
      ...crossKeys(ctx, ownComp, scope),
    ]);
    const moves = (src: FeatureSource, c: string) => slots.map((s) => {
      const first = since(src, c), m = inside(s.m, c);
      return first ? mulMat(m, first) : m;
    });
    const made = shown(this.buildBodies(step, ctx, key, [...scope.map((b) => b.name), ...copies.map((c) => c.name)], () => warnedOf(this.repeated(ctx, step, sources, slots, scope, copies.map((c) => ({ ...c, source: sources[c.source]! })), { nameOf, since, moves }), left)));
    if (made.result.status !== "ok") return made;
    for (const c of copies) {
      // A copy is what its feature made: a thread of another step is on it only where the pattern cut it again (repeated).
      const source = sources[c.source]!.body!;
      this.patternCopyCarries(ctx, step, source, { name: c.name, maker: c.maker, topology: copiedNames(source.topology, c.maker, (r) => qualified(ctx, r), true) }, inside(c.slot.m, source.component), (t) => t.step === source.maker);
    }
    this.joinedKeepThreads(ctx, step, scope);
    return made;
  }

  /** The boolean of `target` with a pattern's copies: with all of them at once or, where the kernel cannot resolve that, one
   *  after the other, from the first and else from the last: with some orders it finds where the bodies meet, with others
   *  not. */
  private withCopies(op: "join" | "cut", target: RoledBody, tools: readonly RoledBody[]): BooleanResult {
    try {
      return this.kernel.take({ op: "boolean", operation: op, target, tools });
    } catch (e) {
      if (tools.length < 2 || tools.length > MAX_ONE_BY_ONE || !(e instanceof KernelFailure)) throw e;
      const made = this.oneByOne(op, target, tools) ?? this.oneByOne(op, target, [...tools].reverse());
      if (!made) throw e;
      return made;
    }
  }

  /** `target` joined with or cut by one of `tools` after the other, one the kernel refuses later than the rest; null when it
   *  refuses all that are left. */
  private oneByOne(op: "join" | "cut", target: RoledBody, tools: readonly RoledBody[]): BooleanResult | null {
    let made: BooleanResult | null = null;
    // What a face took in before the last of them (FaceInfo.also).
    const also = new Map<string, readonly string[]>();
    for (let left = tools; left.length; ) {
      const refused: RoledBody[] = [];
      for (const tool of left) {
        try {
          made = this.kernel.take({ op: "boolean", operation: op, target: made ? { body: made.body!, faceRoles: rolesByIndex(made.topology) } : target, tools: [tool] });
        } catch (e) {
          if (!(e instanceof KernelFailure)) throw e;
          refused.push(tool);
          continue;
        }
        if (!made.body) return made;
        for (const f of made.topology.faces) if (f.also) also.set(f.role, [...new Set([...(also.get(f.role) ?? []), ...f.also])]);
      }
      if (refused.length === left.length) return null;
      left = refused;
    }
    return made && { ...made, topology: { ...made.topology, faces: made.topology.faces.map((f) => (also.has(f.role) ? { ...f, also: also.get(f.role)! } : f)) } };
  }

  /** What patternOfFeatures builds: every feature of `sources` done again at every slot, on `scope`. */
  private repeated(ctx: Ctx, step: FoldedStep, sources: readonly FeatureSource[], slots: readonly PatternSlot[], scope: readonly ResolvedBody[], copies: readonly { readonly source: FeatureSource; readonly slot: PatternSlot; readonly maker: string; readonly name: string }[], use: { readonly nameOf: (id: string) => string; readonly since: (src: FeatureSource, c: string) => Mat34 | null; readonly moves: (src: FeatureSource, c: string) => Mat34[] }): Outcome {
    /** The bodies as they are so far, the copies made so far among them, by maker; and those a join made part of another. */
    const now = new Map(scope.map((b) => [b.maker, b])), joinedTo = new Map<string, string>();
    const changed = new Set<string>(), apart = new Set<string>(), pieces = new Map<string, number>();
    /** The copies joined so far, each in the frame of its component, with the body it became part of. */
    const filled: { readonly tool: RoledBody; readonly component: string; readonly label: string; readonly maker: string }[] = [];
    /** With `join`, the bodies copied and their copies (`label`: their makers), as the feature `source` made them. */
    const whole: { readonly tool: RoledBody; readonly component: string; readonly label: string; readonly source: FeatureSource; readonly slot: PatternSlot | null }[] = [];
    const applied: Applied[] = [], warnings: string[] = [], threads: ThreadInfo[] = [];
    const orderOf = (b: ResolvedBody) => ctx.order.get(b.maker) ?? Infinity;
    const labelAt = (slot: PatternSlot) => patternMaker(step.stepId, slot.place);
    const put = (b: ResolvedBody, body: Body, topology: Topology, count?: number) => {
      ctx.topologyOf.set(body, topology);
      now.set(b.maker, { ...b, body });
      changed.add(b.maker);
      if (count !== undefined) pieces.set(b.maker, count);
    };
    const remove = (b: ResolvedBody) => (now.delete(b.maker), changed.add(b.maker));
    const bodyOf = (maker: string): string => (joinedTo.has(maker) ? bodyOf(joinedTo.get(maker)!) : maker);
    /** The body `maker` made, at `slot` its copy there where the pattern copies it. */
    const bodyFor = (maker: string, slot: PatternSlot | null): ResolvedBody | undefined => {
      return now.get(bodyOf((slot && copies.find((c) => c.source.id === maker && c.slot === slot)?.maker) ?? maker));
    };
    const targetsOf = (on: AppliedOn, slot: PatternSlot | null, op: "join" | "cut"): ResolvedBody[] => {
      const all = isMakers(on) ? [...new Set(on.flatMap((m) => bodyFor(m, slot) ?? []))] : [...now.values()].filter((b) => b.component === on.component).sort((a, b) => orderOf(a) - orderOf(b));
      const solids = this.solidScope(all, isMakers(on), op);
      if (typeof solids === "string") throw new RangeError(solids);
      return solids;
    };
    const inFrame = (body: Body, to: string, from: string): Body => {
      const rel = relativeFrame(ctx, to, from);
      return rel ? this.placedBody(body, rel) : body;
    };
    /** Whether tools `cutters`, named `label`, took anything from `before`, which is `after` now. */
    const cutSome = (before: ResolvedBody, after: Topology | null, label: string, cutters: readonly Body[]): boolean => {
      const own = `${before.maker}:${label}:`;
      if (after?.faces.some((f) => [f.role, ...(f.also ?? [])].some((r) => r.startsWith(own)))) return true;
      return cutters.some((body) => this.kernel.take({ op: "boolean", operation: "intersect", target: this.roled(ctx, before), tools: [{ body, faceRoles: [] }] }).body !== null);
    };
    const idle = (hits: readonly boolean[]) => {
      const none = hits.filter((h) => !h).length;
      if (none) warnings.push(`${none} of ${hits.length} cut copies remove no material`);
    };
    for (const src of sources) {
      const shapes = src.applied.filter((a) => a.kind === "tool" && a.op === "cut" || a.kind === "hole"), hits: boolean[] = [];
      for (const a of src.applied) {
        const at = use.moves(src, a.component), still = use.since(src, a.component);
        const label = (k: number) => `${labelAt(slots[k]!)}:${a.label}`;
        if (a.kind === "blend") {
          applied.push(...this.repeatedBlend(ctx, step, a, slots, at, label, use.nameOf(src.id), (slot) => bodyFor(a.body, slot), now, put, warnings));
          continue;
        }
        const on = a.on, op = a.kind === "hole" ? "cut" : a.op;
        const targets = slots.map((slot) => targetsOf(on, slot, op));
        const reach = [...new Map(targets.flat().map((t) => [t.maker, t])).values()];
        if (a.kind === "hole") {
          const groups = new Map<string, number[]>();
          targets.forEach((ts, k) => {
            const id = ts.map((t) => t.maker).join(" ");
            groups.set(id, [...(groups.get(id) ?? []), k]);
          });
          const hit = slots.map(() => false);
          const drillInto = (into: readonly ResolvedBody[], spotsIn: (viewed: readonly ResolvedBody[]) => HoleSpot[]) => {
            const seen = this.seenFrom(ctx, a.component, into), viewed = seen.map((v) => v.seen), spots = spotsIn(viewed);
            const tools = this.holeTools(a.spec, spots, viewed), out = this.drill(ctx, step, a.spec, tools, into.map((target, i) => ({ target, ...seen[i]! })));
            for (const c of out.changes) {
              const before = now.get(c.maker)!;
              slots.forEach((_, k) => {
                if (!hit[k]) hit[k] = cutSome(before, c.topology ?? null, label(k), tools.filter((t) => t.spot.label === label(k)).map((t) => inFrame(t.body, before.component, a.component)));
              });
              if (c.body) put(before, c.body, c.topology!, this.kernel.take({ op: "lumps", body: c.body }).length);
              else remove(before);
            }
            threads.push(...out.threads);
            // Pieces are told of once, for the whole pattern.
            warnings.push(...out.warnings.filter((w) => !w.includes(" pieces that share no face")));
            return { spots, tools };
          };
          for (const ks of groups.values()) {
            // As the groups before this one left them.
            const into = targets[ks[0]!]!.flatMap((t) => now.get(t.maker) ?? []);
            if (!into.length) continue;
            const { spots, tools } = drillInto(into, (viewed) => ks.flatMap((k) => this.spotsAt(a, viewed, at[k]!, label(k))));
            for (const k of ks) applied.push({ kind: "hole", label: label(k), component: a.component, on: isMakers(on) ? into.map((t) => t.maker) : on, spec: a.spec, spots: spots.filter((s) => s.label === label(k)), tools: tools.filter((t) => t.spot.label === label(k)).map((t) => t.body) });
          }
          hits.push(...hit);
          continue;
        }
        const placed = at.map((m, k) => {
          const boxes = a.again ? targets[k]!.map((t) => { const rel = relativeFrame(ctx, a.component, t.component); return (rel ? this.measurePlaced(t.body, rel) : this.measure(t.body)).bbox; }) : [];
          const longer = a.again?.(m, boxes);
          return longer ? [{ body: longer.body, faceRoles: rolesByIndex(longer.topology) }] : a.tools.map((t) => ({ body: this.kernel.take({ op: "transform", body: t.body, matrix: m }), faceRoles: t.faceRoles }));
        });
        placed.forEach((tools, k) => applied.push({ kind: "tool", op: a.op, label: label(k), component: a.component, on: isMakers(on) ? targets[k]!.map((t) => t.maker) : on, tools }));
        const onto = (tools: readonly RoledBody[], t: ResolvedBody, named: string): RoledBody[] => tools.map((x) => ({ body: inFrame(x.body, t.component, a.component), faceRoles: x.faceRoles.map((r) => `${t.maker}:${named}:${r}`) }));
        if (a.op === "cut") {
          const hit = slots.map(() => false);
          // What a copied boss put back into the cut that is copied is cut out again, and no more than that: a feature
          // after the cut keeps what it added there. Upstream refilled_cut_tools; a drilled hole is left as it is there too.
          const first = still ? a.tools.map((x) => ({ ...x, body: this.kernel.take({ op: "transform", body: x.body, matrix: still }) })) : a.tools;
          const own = filled.length + whole.length ? targetsOf(on, null, op) : [];
          const partsIn = (t: ResolvedBody, tools: readonly RoledBody[], named: string, within: { readonly tool: RoledBody; readonly component: string; readonly label: string }): RoledBody[] => {
            const body = inFrame(within.tool.body, t.component, within.component);
            return onto(tools, t, named).flatMap((x) => {
              if (!this.toolMeets(body, x.body)) return [];
              const part = this.kernel.take({ op: "boolean", operation: "intersect", target: x, tools: [{ body, faceRoles: within.tool.faceRoles.map((r) => `${t.maker}:${within.label}:${r}`) }] });
              return part.body && this.measure(part.body).volume_mm3! >= REFILL_MIN_VOLUME ? [{ body: part.body, faceRoles: rolesByIndex(part.topology) }] : [];
            });
          };
          // New bodies the pattern joins would fill each other's cuts the same way: what the cut took from the body it was
          // made in it takes from that body's copies, and a copied cut that names its body from the others of them.
          const carriers = whole.filter((w) => !w.slot && own.some((t) => t.maker === w.label)).map((w) => w.source);
          const carried = whole.filter((w) => carriers.includes(w.source));
          const refillOf = (t: ResolvedBody): RoledBody[] => {
            const self = carried.find((w) => w.label === t.maker);
            return [
              ...(own.includes(t) ? filled.filter((w) => bodyOf(w.maker) === t.maker).flatMap((w) => partsIn(t, first, a.label, w)) : []),
              ...(self?.slot ? carried.filter((w) => !w.slot).flatMap((w) => partsIn(t, first, a.label, w)) : []),
              ...(self && isMakers(on) ? carried.filter((w) => w.slot && w.slot !== self.slot).flatMap((w) => partsIn(t, placed[slots.indexOf(w.slot!)]!, label(slots.indexOf(w.slot!)), w)) : []),
            ];
          };
          const all = [...new Map([...reach, ...carried.flatMap((w) => now.get(w.label) ?? [])].map((t) => [t.maker, t])).values()];
          for (const t of all) {
            const cutters = placed.map((tools, k) => (targets[k]!.includes(t) ? onto(tools, t, label(k)).filter((x) => this.toolMeets(t.body, x.body)) : []));
            const cutting = [...cutters.flat(), ...refillOf(t)];
            if (!cutting.length) continue;
            if (this.isSurface(t.body)) throw new KernelFailure("boolean", surfaceRefusal(t, "cut"), step.command);
            const cut = this.withCopies("cut", this.roled(ctx, t), cutting);
            cutters.forEach((xs, k) => {
              if (xs.length && !hit[k]) hit[k] = cutSome(t, cut.body ? cut.topology : null, label(k), xs.map((x) => x.body));
            });
            if (cut.body) put(t, cut.body, cut.topology, cut.pieces);
            else {
              remove(t);
              warnings.push(`the cut removes all of \`${t.name}\``);
            }
          }
          hits.push(...hit);
          continue;
        }
        // Joins: each copy to every body it meets, which become one, as the feature itself joins them; a copy that meets
        // none belongs with a copy it meets, else to the first body, as a piece of its own.
        const meets = placed.map((tools, k) => targets[k]!.filter((t) => tools.some((x) => this.kernel.take({ op: "meets", a: t.body, b: inFrame(x.body, t.component, a.component) }))));
        for (let more = true; more; ) {
          more = false;
          meets.forEach((ts, k) => {
            const beside = ts.length ? -1 : meets.findIndex((us, j) => us.length > 0 && placed[j]!.some((x) => placed[k]!.some((y) => this.kernel.take({ op: "meets", a: x.body, b: y.body }))));
            if (beside >= 0) meets[k] = [meets[beside]![0]!], (more = true);
          });
        }
        const group = new Map(reach.map((t) => [t.maker, t.maker]));
        const leadOf = (maker: string): string => (group.get(maker) === maker ? maker : leadOf(group.get(maker)!));
        const alone = new Set<string>();
        meets.forEach((ts, k) => {
          const first = ts[0] ?? targets[k]![0];
          if (!first) throw new RangeError(`\`${use.nameOf(src.id)}\` joins a body that is not in the design any more`);
          if (!ts.length) alone.add(first.maker), (meets[k] = [first]);
          for (const t of ts.slice(1)) {
            const [x, y] = [leadOf(first.maker), leadOf(t.maker)].sort((m, n) => (ctx.order.get(m) ?? Infinity) - (ctx.order.get(n) ?? Infinity)) as [string, string];
            group.set(y, x);
          }
        });
        for (const lead of reach.filter((t) => leadOf(t.maker) === t.maker)) {
          const mine = meets.flatMap((ts, k) => (leadOf(ts[0]!.maker) === lead.maker ? [k] : []));
          if (!mine.length) continue;
          const others = reach.filter((t) => t !== lead && leadOf(t.maker) === lead.maker);
          const lost = others.find((t) => losesPlacements(ctx.occurrences, t.component, lead.component));
          if (lost) throw new Error(losesPlacementsText(step.command, lost.name));
          const joined = this.withCopies("join", this.roled(ctx, lead), [...mine.flatMap((k) => onto(placed[k]!, lead, label(k))), ...others.map((t) => this.roledIn(ctx, t, lead.component))]);
          for (const t of others) remove(t), joinedTo.set(t.maker, lead.maker);
          put(lead, joined.body!, joined.topology, joined.pieces);
          for (const k of mine) for (const tool of placed[k]!) filled.push({ tool, component: a.component, label: label(k), maker: lead.maker });
          if ([lead, ...others].some((t) => alone.has(t.maker))) apart.add(lead.maker);
        }
      }
      if (shapes.length) idle(hits);
      if (src.body) {
        const own = src.body, keep = (body: Body, maker: string, slot: PatternSlot | null) => {
          if (step.params["join"] === true) whole.push({ tool: { body, faceRoles: rolesByIndex(own.topology) }, component: own.component, label: maker, source: src, slot });
        };
        keep(own.body, own.maker, null);
        for (const c of copies.filter((x) => x.source === src)) {
          // `own` stands where its moves since carried it.
          const m = use.moves({ ...src, moved: null }, own.component)[slots.indexOf(c.slot)]!;
          const body = this.kernel.take({ op: "transform", body: own.body, matrix: m });
          keep(body, c.maker, c.slot);
          put({ name: c.name, maker: c.maker, component: own.component, step: step.stepId, body: own.body }, body, copiedNames(movedTopology(own.topology, m), c.maker, (r) => qualified(ctx, r), true));
        }
      }
      // Upstream pattern_chain_note: a pattern among the features gives its own copies, not what they were copied from.
      if (SOLID_PATTERNS.has(src.command)) {
        const left = (patternFeatures(src.params) ?? []).filter((id) => !sources.some((s) => s.id === id)).map((id) => `\`${use.nameOf(id)}\``);
        const mine = `\`${use.nameOf(src.id)}\``;
        if (left.length) warnings.push(left.length === 1 ? `copies only the copies ${mine} made, not ${left[0]} itself: add ${left[0]} to repeat it too` : `copies only the copies ${mine} made, not ${left.slice(0, -1).join(", ")} and ${left.at(-1)} themselves: add them to repeat them too`);
      }
    }
    const was = new Map(scope.map((b) => [b.maker, b])), made = new Set(copies.map((c) => c.maker));
    let joined: Outcome | null = null;
    if (step.params["join"] === true && made.size) {
      const topology = (b: ResolvedBody) => ctx.topologyOf.get(b.body) ?? this.kernel.take({ op: "topology", body: b.body });
      const originals = sources.flatMap((s) => (s.body && now.get(s.id)) ?? []);
      const built = [...made].flatMap((m) => now.get(m) ?? []).map((b) => ({ ...b, topology: topology(b) }));
      if (built.length) joined = this.joinedCopies(ctx, step, originals, built, joinedTo);
      for (const b of [...originals, ...built]) if (joined) changed.delete(b.maker);
      if (joined) for (const b of originals) if (b !== was.get(b.maker) && !joined.changes.some((c) => c.maker === b.maker)) changed.add(b.maker);
    }
    const changes: Outcome["changes"][number][] = [];
    for (const maker of changed) {
      const b = now.get(maker), before = was.get(maker);
      if (b) changes.push({ name: b.name, maker, body: b.body, component: b.component, ...(ctx.topologyOf.has(b.body) ? { topology: ctx.topologyOf.get(b.body)! } : {}) });
      else if (before) changes.push({ name: before.name, maker, body: null });
      const count = pieces.get(maker) ?? 1;
      if (b && count > 1 && count > (before ? this.kernel.take({ op: "lumps", body: before.body }).length : 1)) warnings.push(apart.has(maker) ? `the joined piece doesn't touch \`${b.name}\`, so \`${b.name}\` is now in ${count} separate pieces (New Body makes it a body of its own)` : piecesWarning(b.name, count));
    }
    if (joined?.warning) warnings.push(joined.warning);
    changes.push(...(joined?.changes ?? []));
    // With nothing changed (a count of 1, or every copy beside the body) the step still stands for the body it works on, so
    // that what names a copy of another count asks for its place, and does not take the step for a failed one.
    const still = changes.length ? undefined : sources.flatMap((s) => (s.on !== null && now.get(s.on)) || [])[0];
    if (still) changes.push({ name: still.name, maker: still.maker, body: still.body, component: still.component, topology: ctx.topologyOf.get(still.body) ?? this.kernel.take({ op: "topology", body: still.body }) });
    // The bodies that were there first, as the pattern's step changes them; then its copies.
    changes.sort((a, b) => (ctx.order.get(a.maker) ?? Infinity) - (ctx.order.get(b.maker) ?? Infinity));
    const primary = changes.find((c) => c.body)?.name;
    const kept = threads.flatMap((t) => {
      const b = bodyFor(t.maker, null);
      if (!b) return [];
      const from = scope.find((x) => x.maker === t.maker)?.component ?? ctx.stepComponent.get(t.maker), rel = from === undefined ? null : relativeFrame(ctx, b.component, from);
      return [{ ...(rel ? movedThread(t, rel) : t), maker: b.maker, body: b.name }];
    });
    return { changes, ...(primary === undefined ? {} : { primary }), ...(warnings.length ? { warning: [...new Set(warnings)].join("; ") } : {}), ...(kept.length ? { threads: kept } : {}), applied };
  }

  /** The spots of hole `a` carried by `m`, each from the face the drill enters by there; `label` names the copy. */
  private spotsAt(a: AppliedHole, viewed: readonly ResolvedBody[], m: Mat34, label: string): HoleSpot[] {
    const spots = a.spots.map((s) => movedSpot(s, m));
    // Holes at a sketch's points go into the material on either side of it, wherever it is at the copy.
    const side = a.side && this.sketchHoleDir(viewed, spots.map((s) => s.at), normalize(applyDir(m, a.side.normal)));
    return spots.map((s) => {
      const dir: Vec3 = side ? (a.side!.flip ? [-side[0] || 0, -side[1] || 0, -side[2] || 0] : [side[0] || 0, side[1] || 0, side[2] || 0]) : s.dir;
      return { ...s, dir, label, at: a.spec.fromPosition ? s.at : this.snapSpotToEntryFace(viewed, s.at, dir, true) };
    });
  }

  /** The fillet or chamfer `a` at every slot: on the body's copy there, else on the body, else on another one
   *  the pattern changed that has the edge. All the edges of a body are rounded together. */
  private repeatedBlend(ctx: Ctx, step: FoldedStep, a: Applied & AppliedBlend, slots: readonly PatternSlot[], at: readonly Mat34[], label: (k: number) => string, name: string, bodyAtSlot: (slot: PatternSlot) => ResolvedBody | undefined, now: ReadonlyMap<string, ResolvedBody>, put: (b: ResolvedBody, body: Body, topology: Topology) => void, warnings: string[]): Applied[] {
    const chamfer = typeof a.size !== "number";
    const picked = new Map<string, Vec3[] | "all">(), out: Applied[] = [];
    slots.forEach((slot, k) => {
      const own = bodyAtSlot(slot);
      if (a.mids === "all") {
        // Every edge of a body: of its copy, which the pattern makes.
        if (!own || own.step !== step.stepId || now.get(own.maker) !== own || own.maker === a.body) throw new RangeError(`${name} ${chamfer ? "chamfers" : "rounds"} every edge of its body: pattern that body's feature with it, or name the edges`);
        picked.set(own.maker, "all");
        out.push({ ...a, label: label(k), body: own.maker });
        return;
      }
      const mids = a.mids.map((q) => applyPoint(at[k]!, q));
      const candidates = [...(own ? [own] : []), ...[...now.values()].filter((b) => b !== own && !this.isSurface(b.body))];
      const placed = (b: ResolvedBody, q: Vec3) => {
        const rel = relativeFrame(ctx, b.component, a.component);
        return this.edgeThrough(ctx, b.body, rel ? applyPoint(rel, q) : q);
      };
      let missing = mids[0]!;
      const on = candidates.find((b) => {
        const gone = mids.find((q) => !placed(b, q));
        if (gone && b === own) missing = gone;
        return !gone;
      });
      if (!on) throw new RangeError(`${name} has no edge at (${missing.map((x) => mm(x)).join(", ")}) to ${chamfer ? "chamfer" : "round"}, the patterned position of its edge. The corner there may already be ${chamfer ? "chamfered" : "rounded"}; otherwise select the feature that makes that edge with it, so it is patterned too`);
      const list = picked.get(on.maker) ?? [];
      if (list !== "all") for (const q of mids.map((x) => placed(on, x)!)) if (!list.some((x) => Math.hypot(x[0] - q[0], x[1] - q[1], x[2] - q[2]) < 1e-9)) list.push(q);
      picked.set(on.maker, list);
      out.push({ ...a, label: label(k), body: on.maker, component: on.component, mids: mids.map((x) => placed(on, x)!) });
    });
    for (const [maker, mids] of picked) {
      const b = now.get(maker)!, topology = ctx.topologyOf.get(b.body) ?? this.kernel.take({ op: "topology", body: b.body });
      const names = { topology, blend: namedAs(`${step.stepId}:blend`) };
      const made = blended(this.kernel, typeof a.size === "number" ? { op: "fillet", body: b.body, edges: mids, radius: a.size, names } : { op: "chamfer", body: b.body, edges: mids, size: a.size, names });
      for (const n of made.notices) warnings.push(n.detail);
      put(b, made.body, made.topology);
    }
    return out;
  }

  /** The middle of the edge of `body` that goes through `q`: the edge with its middle there, else the one between the faces
   *  there (a circle's middle is where its seam puts it, which a turned copy of a hole has elsewhere). */
  private edgeThrough(ctx: Ctx, body: Body, q: Vec3): Vec3 | null {
    const topology = ctx.topologyOf.get(body) ?? this.kernel.take({ op: "topology", body });
    const near = (m: Vec3) => Math.hypot(m[0] - q[0], m[1] - q[1], m[2] - q[2]) < 1e-6;
    const exact = topology.edges.find((e) => near(e.midpoint));
    if (exact) return exact.midpoint;
    const faces = new Set(this.reads.take({ op: "facesAt", body, at: q }));
    if (faces.size < 2) return null;
    const through = topology.edges.filter((e) => {
      const c = this.kernel.take({ op: "edgeCurve", body, at: e.midpoint });
      if (c?.kind === "line") return Math.abs(Math.hypot(...sub(q, c.a)) + Math.hypot(...sub(q, c.b)) - Math.hypot(...sub(c.b, c.a))) < 1e-7;
      return c?.kind === "circle" && Math.abs(Math.hypot(...sub(q, c.center)) - c.r) < 1e-6 && Math.abs(dot(sub(q, c.center), c.normal)) < 1e-6;
    });
    return through.length === 1 ? through[0]!.midpoint : null;
  }

  /** The kernel's faceSetTool, once for a body, the faces and their names; a KernelFailure is kept too (pairRead). */
  private faceSet(body: Body, faces: readonly number[], roles: readonly string[]): FaceSetTool | FaceSetRefusal {
    let known = this.faceSets.get(body);
    if (!known) this.faceSets.set(body, (known = new Map()));
    const key = canonical([faces, roles]);
    let got = known.get(key);
    if (!got) {
      try {
        got = { value: this.kernel.take({ op: "faceSetTool", body, faces, roles }) };
      } catch (e) {
        if (!(e instanceof KernelFailure)) throw e;
        got = { failure: e };
      }
      known.set(key, got);
    }
    if ("failure" in got) throw got.failure;
    return got.value;
  }

  /** The path solid.pattern.path runs along, in the coordinates of its component: a sketch's curves, where a cut one stands
   *  for its pieces, or a body's edges. `seed`: the middle of what it copies. Null for another pattern. */
  private patternWay(step: FoldedStep, folded: Folded, ctx: Ctx, ownComp: string, seed: () => Vec3 | null): (PatternWay & { listed: readonly string[] | null; followed: readonly string[] | null }) | { result: StepResult } | { retracted: true } | null {
    if (step.command !== "solid.pattern.path") return null;
    const edges = patternEdges(step.params);
    if (!edges) {
      const path = this.stepPath(step, ctx, ownComp);
      if ("result" in path) return path;
      const sketch = ctx.sketches.get(String(step.params["path_sketch"]))!;
      // A 3D curve lies in the plane it was drawn in, not the sketch's.
      const own = path.followed.some((id) => wireById(sketch.model, id)) ? planeOf(path.pieces) : null;
      return { pieces: path.pieces, normal: own ?? sketch.frame.normal, edges: false, seed, listed: path.listed, followed: path.followed };
    }
    const on = this.edgesOnOneBody(step, folded, ctx, edges, (maker, name, what) => {
      const b = this.namedBody(ctx, typeof maker === "string" ? maker : undefined, name, step.stepId);
      return "error" in b ? stepFailed(step, `${what}: ${b.error}`) : b;
    });
    if ("retracted" in on || "result" in on) return on;
    const rel = relativeFrame(ctx, ownComp, on.body.component);
    const curves = on.at.map((at, i): PathCurve => {
      const pieces = this.kernel.take({ op: "edgePieces", body: on.body.body, at }) ?? [];
      return { id: `edge:${i}`, pieces: rel ? pieces.map((p) => placedPiece(p, rel)) : pieces, wire: false };
    });
    const none = curves.findIndex((c) => !c.pieces.length);
    if (none >= 0) return stepFailed(step, `edge ${none + 1} of the path has no curve to follow`);
    const pieces = chainPath(oneWay(curves), null);
    if (typeof pieces === "string") return stepFailed(step, `the path's edges: ${pieces}`);
    return { pieces, normal: planeOf(pieces) ?? [0, 0, 1], edges: true, seed, listed: null, followed: null };
  }

  /** The box round `body` of component `from`, moved there by `m`, seen from component `to`. */
  private boxIn(ctx: Ctx, to: string, from: string, body: Body, m: Mat34 | null): { min: Vec3; max: Vec3 } {
    const rel = relativeFrame(ctx, to, from) ?? IDENTITY_MAT;
    return this.measurePlaced(body, m ? mulMat(rel, m) : rel).bbox;
  }

  /** The line a ring turns about where its axis is read off the model or a sketch, in the coordinates of the step's
   *  component; null for an axis given by its numbers. */
  private patternLine(step: FoldedStep, folded: Folded, ctx: Ctx, ownComp: string): { origin: Vec3; dir: Vec3 } | { result: StepResult } | { retracted: true } | null {
    const fail = (error: string) => stepFailed(step, error);
    const sketch = patternSketch(step.command, step.params), ref = motionRefs(step.command, step.params)[0], datum = bodyDatum(step.command, step.params);
    let line: { origin: Vec3; dir: Vec3; component: string };
    if (sketch) {
      const sk = ctx.sketches.get(sketch.sketch);
      if (!sk) return ctx.onPath.has(sketch.sketch) ? stepSkipped(step, `sketch ${sketch.sketch} did not build`) : fail(`sketch ${sketch.sketch} of the axis is not on the path`);
      const c = sk.model.curves.find((x) => x.id === sketch.curve);
      if (c?.type !== "line") return fail(c ? `\`${sketch.curve}\` is not a line` : `unknown sketch line \`${sketch.curve}\``);
      const [a, b] = lineEnds(sk.model, c).map((x) => toWorld(sk.frame, x)) as [Vec3, Vec3];
      line = { origin: a, dir: sub(b, a), component: sk.component };
    } else if (ref) {
      const found = this.modelLine(step, folded, ctx, { kind: ref.kind, ref: ref.ref }, (maker, name, what) => {
        const b = this.namedBody(ctx, typeof maker === "string" ? maker : undefined, name, step.stepId);
        return "error" in b ? fail(`${what}: ${b.error}`) : b;
      });
      if (!("origin" in found)) return found;
      line = found;
    } else if (datum) {
      const found = this.locateDatum(step, datum.ref, "axis", ctx.axes, folded, ctx);
      if (!("origin" in found)) return found;
      line = found;
    } else return null;
    if (!(Math.hypot(...line.dir) > 1e-12)) return fail("the pattern's axis has no direction");
    const rel = relativeFrame(ctx, ownComp, line.component);
    return rel ? { origin: applyPoint(rel, line.origin), dir: applyDir(rel, line.dir) } : line;
  }

  /** Who each copy is and what it is called: the name `body_names` gives it, else its body's with the first free number
   *  (`Cube (2)`), in the order body by body and copy by copy. A skipped copy uses its name up, so the others keep theirs
   *  (upstream), and a name another step on the path gives its body is left to that. A null among `bodies` is a feature
   *  that makes no body: it has its share of `body_names`, unused. */
  private patternNames(step: FoldedStep, folded: Folded, ctx: Ctx, command: SolidPatternCommand, bodies: readonly (ResolvedBody | null)[], numbers: readonly number[], slots: readonly PatternSlot[]): { source: number; slot: PatternSlot; maker: string; name: string }[] | string {
    const { count, at } = patternIndex(patternGrid(command, step.params));
    // Another value of a parameter leaves every name with its copy: read by its place in the grid it was given for.
    const names = namesByPlace(command, step, step.params);
    const taken = new Set([...ctx.bodies.keys(), ...ctx.consumed.keys()]);
    for (const s of folded.steps) {
      if (s === step || folded.retracted.has(s.stepId)) continue;
      if (namesBody(s.command) && typeof s.params["name"] === "string" && extrudeMayName(s.params)) taken.add(s.params["name"]);
      if (SOLID_PATTERNS.has(s.command) || BODY_STEPS.has(s.command)) for (const n of givenBodyNames(s.params)) taken.add(n);
    }
    const givenName = (i: number) => (typeof names[i] === "string" && names[i].trim() ? names[i] : undefined);
    const own = Array.from({ length: bodies.length * count }, (_, i) => givenName(i)).filter((n) => n !== undefined);
    const twice = own.find((n, i) => own.indexOf(n) !== i);
    if (twice !== undefined) return `body name ${twice} is given to two copies`;
    const free = new Set([...taken, ...own]);
    const all = bodies.map((b, s) => Array.from({ length: count }, (_, k) => {
      const mine = givenName(s * count + k);
      if (mine !== undefined) return mine;
      if (!b) return "";
      const name = uniqueBodyName(b.name, (n) => free.has(n));
      free.add(name);
      return name;
    }));
    const out: { source: number; slot: PatternSlot; maker: string; name: string }[] = [];
    for (const s of bodies.keys()) {
      if (!bodies[s]) continue;
      for (const slot of slots) {
        const k = at(slot.place), name = all[s]![k]!;
        const holder = ctx.bodies.get(name);
        if (holder) return `body name ${name} is already used by step ${makerStep(holder.maker)}`;
        out.push({ source: s, slot, maker: patternMaker(step.stepId, slot.place, numbers[s]!), name });
      }
    }
    return out;
  }

  /** The bodies and the copies of them joined where they touch or overlap (upstream join_pattern_copies): one body for each
   *  group, the first original in it, else its first copy. An original that nothing touches stays as it is. `joinedTo` gets
   *  the body each one is part of now, by their makers. */
  private joinedCopies(ctx: Ctx, step: FoldedStep, bodies: readonly ResolvedBody[], built: readonly (ResolvedBody & { readonly topology: Topology })[], joinedTo?: Map<string, string>): Outcome {
    // All in the coordinates of the first body's component, where the placements put them.
    const home = (bodies[0] ?? built[0])!.component;
    const all = [...bodies.map((b) => ({ ...b, original: true, roles: this.roled(ctx, b).faceRoles })), ...built.map((b) => ({ ...b, original: false, roles: rolesByIndex(b.topology) }))].map((b) => {
      const rel = relativeFrame(ctx, home, b.component);
      return { ...b, here: rel ? this.placedBody(b.body, rel) : b.body };
    });
    const boxes = all.map((b) => this.measure(b.here).bbox);
    const near = (a: number, b: number) => [0, 1, 2].every((k) => boxes[a]!.min[k]! <= boxes[b]!.max[k]! + MIN_LENGTH_MM && boxes[b]!.min[k]! <= boxes[a]!.max[k]! + MIN_LENGTH_MM);
    const left = new Set(all.keys());
    const changes: Outcome["changes"][number][] = [], warnings: string[] = [];
    for (const first of all.keys()) {
      if (!left.delete(first)) continue;
      const group = [first];
      for (const at of group) for (const k of [...left]) if (near(at, k) && this.kernel.take({ op: "meets", a: all[at]!.here, b: all[k]!.here })) {
        left.delete(k);
        group.push(k);
      }
      // The originals come first in `all`, so the lowest of a group is its body.
      const [lead, ...others] = group.sort((a, b) => a - b).map((k) => all[k]!);
      if (!others.length) {
        if (!lead!.original) changes.push(built.find((b) => b.maker === lead!.maker)!);
        continue;
      }
      const lost = others.find((o) => o.original && losesPlacements(ctx.occurrences, o.component, lead!.component));
      if (lost) throw new Error(losesPlacementsText(step.command, lost.name));
      const rel = lead!.component === home ? null : relativeFrame(ctx, lead!.component, home);
      const seen = (o: (typeof all)[number]): RoledBody => ({ body: o.component === lead!.component ? o.body : rel ? this.placedBody(o.here, rel) : o.here, faceRoles: o.roles });
      const joined = this.withCopies("join", seen(lead!), others.map(seen));
      if (joined.pieces > 1) warnings.push(piecesWarning(lead!.name, joined.pieces));
      changes.push({ name: lead!.name, maker: lead!.maker, body: joined.body, topology: joined.topology, component: lead!.component });
      for (const o of others) {
        joinedTo?.set(o.maker, lead!.maker);
        if (o.original) changes.push({ name: o.name, maker: o.maker, body: null });
      }
    }
    const primary = changes.find((c) => c.body)?.name;
    return { changes, ...(primary === undefined ? {} : { primary }), ...(warnings.length ? { warning: warnings.join("; ") } : {}) };
  }

  /** What a copy takes over from the body it was made from (upstream copy_keeps_appearance, copies_keep_looks,
   *  copied_threads): its look and its faces' looks as they are at the step, the colours its file gave it, its threads. A
   *  look given to either body later is that body's own. */
  private copyCarries(ctx: Ctx, source: ResolvedBody, copy: { readonly name: string; readonly maker: string; readonly topology: Topology }, m: Mat34, threads: (t: ThreadInfo) => boolean = () => true): void {
    const step = makerStep(copy.maker);
    const a = ctx.appearances;
    materialsAt(ctx, step, (t) => addSeed(t, copy.maker, source.maker));
    const look = a.bodies.get(source.maker);
    if (look && !a.bodies.has(copy.maker)) a.bodies.set(copy.maker, { look: look.look, body: copy.name });
    // The copy's faces are the source's, in the same order.
    const faceAt = (at: Vec3): string | undefined => {
      const k = this.reads.take({ op: "facesAt", body: source.body, at });
      return k.length === 1 ? copy.topology.faces.find((f) => f.index === k[0])?.role : undefined;
    };
    for (const f of a.faces.filter((x) => x.maker === source.maker)) {
      const places: Vec3[] = [];
      const producer = f.ref ? this.builtAt(ctx, f.ref.step) : undefined;
      const info = f.ref ? producer?.topology.faces.find((x) => x.role === f.ref!.role) : undefined;
      if (producer && info && f.ref) {
        const part = partOf(producer, "faces", f.ref);
        if (part.maker !== source.maker) continue;
        for (const k of this.facePieces(source.body, part, info.index - part.faceOffset)) {
          const inside = this.reads.take({ op: "faceInside", body: source.body, face: k });
          if (inside) places.push(inside);
        }
      }
      for (const at of places.length ? places : [f.point]) {
        const role = faceAt(at);
        if (role !== undefined) a.faces.push({ maker: copy.maker, body: copy.name, ref: { step, role }, point: applyPoint(m, at), look: f.look });
      }
    }
    const paint = ctx.importedPaint.get(source.maker);
    if (paint) {
      ctx.importedPaint.set(copy.maker, {
        body: paint.body,
        faces: paint.faces.flatMap((f) => {
          const role = faceAt(f.point);
          return role === undefined ? [] : [{ role, point: applyPoint(m, f.point), look: f.look }];
        }),
      });
    }
    ctx.threads.push(...ctx.threads.filter((t) => t.maker === source.maker && threads(t)).map((t) => ({ ...movedThread(t, m), step, maker: copy.maker, body: copy.name })));
  }

  /** The faces of `body` lying on face `was` of the body a step built (`part`): the pieces later steps left of it. */
  private facePieces(body: Body, part: StepPart, was: number): number[] {
    if (part.body === body) return [was];
    return this.topologyOf(body).faces.flatMap((nf) => {
      const p = this.reads.take({ op: "faceInside", body, face: nf.index });
      return p && this.reads.take({ op: "facesAt", body: part.body, at: p }).includes(was) ? [nf.index] : [];
    });
  }

  /** Runs a logged component tree step (`component.create`, `.rename`, `.delete`, `.move_features`, `.move_bodies`). */
  private runComponentStep(step: FoldedStep, folded: Folded, ctx: Ctx): { result: StepResult; openSketch?: SketchState | null } {
    const p = step.params;
    const base = { stepId: step.stepId, command: step.command };
    switch (step.command) {
      case "component.create": {
        if (step.stepId === ROOT_COMPONENT) return stepFailed(base, `component id "${ROOT_COMPONENT}" is reserved`);
        if (ctx.components.has(step.stepId)) return stepFailed(base, `duplicate component id ${step.stepId}`);
        const parent = typeof p["parent"] === "string" ? p["parent"] : (step.component ?? ROOT_COMPONENT);
        if (parent !== ROOT_COMPONENT && !ctx.components.has(parent)) {
          if (folded.retracted.has(parent) || ctx.deletedSteps.has(parent) || ctx.componentsOff.has(parent)) {
            ctx.onPath.delete(step.stepId);
            ctx.componentsOff.add(step.stepId);
            return stepRetracted(base);
          }
          return ctx.onPath.has(parent)
            ? stepSkipped(base, `parent component ${parent} did not build`)
            : stepFailed(base, `no parent component ${parent}`);
        }
        if (ctx.components.size >= MAX_COMPONENTS) return stepFailed(base, "too many components");
        if (componentDepth(ctx.components, parent) >= MAX_COMPONENT_DEPTH) return stepFailed(base, "new component exceeds occurrence depth limit");
        const mirror = mirrorSpecOf(p);
        const transform = mirror ? (ctx.mirrorSeeds.get(step.stepId) ?? IDENTITY_MAT) : placementOf(p);
        if (!transform) return stepFailed(base, "`transform` must be a rigid placement (12 numbers, a rotation and a translation within 1e9 mm)");
        if (mirror) ctx.mirrored.set(step.stepId, mirror);
        if (ctx.occurrences.size >= MAX_OCCURRENCES) return stepFailed(base, "too many occurrences");
        const raw = typeof p["name"] === "string" ? p["name"].trim() : "";
        const name = raw ? raw : freshComponentName(ctx.components);
        const frame = composeFrame(componentFrame(ctx.components, parent), IDENTITY_FRAME);
        // Upstream's default (the design's first part grounded) is settled after the run, in log order.
        const grounded = typeof p["grounded"] === "boolean" ? p["grounded"] : false;
        // The part properties a create takes (upstream's create sets them as component.metadata.set would).
        const metadata: Record<string, unknown> = {};
        if (typeof p["bom_quantity"] === "string" && p["bom_quantity"] !== "") metadata[BOM_QUANTITY] = p["bom_quantity"];
        if (p["virtual"] === true) metadata[VIRTUAL] = true;
        ctx.components.set(step.stepId, { id: step.stepId, name, parent, frame, metadata, properties: {} });
        ctx.occurrences.set(step.stepId, { id: step.stepId, component: step.stepId, parent, transform, grounded, number: nextOccurrenceNumber(ctx.occurrences, step.stepId), ...bomTypeIn(p) });
        ctx.stepComponent.set(step.stepId, parent);
        return { result: { ...base, status: "ok", componentResult: { kind: "create", component: step.stepId, name, parent }, memoHit: false } };
      }
      case "component.rename": {
        const comp = typeof p["component"] === "string" ? p["component"] : (step.component ?? ROOT_COMPONENT);
        const parsed = parseComponentName(p["name"]);
        if ("error" in parsed) return stepFailed(base, parsed.error);
        if (comp === ROOT_COMPONENT) {
          ctx.rootName = parsed.name;
        } else {
          const c = ctx.components.get(comp);
          if (!c) return stepFailed(base, `no component ${comp}`);
          c.name = parsed.name;
        }
        return { result: { ...base, status: "ok", componentResult: { kind: "rename", component: comp, name: parsed.name }, memoHit: false } };
      }
      case "component.metadata.set": {
        // A component's part properties (partprops.ts): the design's are document.metadata.set's.
        const comp = typeof p["component"] === "string" ? p["component"] : "";
        if (comp === ROOT_COMPONENT) return stepFailed(base, "the root is the design: its properties are document.metadata.set's");
        const c = ctx.components.get(comp);
        if (!c) return stepFailed(base, `no component ${comp}`);
        const error = applyComponentMetadataStep(p, c);
        return error === null ? { result: { ...base, status: "ok", memoHit: false } } : stepFailed(base, error);
      }
      case "component.delete": {
        const target = typeof p["component"] === "string" ? p["component"] : "";
        if (target === ROOT_COMPONENT) return stepFailed(base, "the design itself can't be deleted");
        if (!ctx.components.has(target)) return stepFailed(base, `no component ${target}`);
        const tree = componentsWithin(ctx.components, target);
        // A component made inside it that is also placed outside it stays, with everything inside it (upstream
        // component_removal.rs components_kept_by_outside_placements: "they go with the last placement"); only its
        // placements inside the deleted tree go, and it moves up to the component the deleted one sat in.
        const placedOutside = keptByOutsidePlacements(ctx.components, ctx.occurrences, target, tree);
        for (const k of placedOutside) tree.delete(k);
        // Reference counting (decision 63 of docs/plans/2026-11-18-extensions-mesh-assemblies.md): the steps of the deleted
        // tree that something outside it still uses stay in the history, where they still run; the rest leave it. From
        // the delete on, the tree's components, bodies and sketches are gone either way. The steps an earlier delete kept
        // are counted again with the tree, so they leave once their last user goes with it.
        const earlier = new Set(ctx.deletedComponents);
        const gone = new Set([...tree, ...earlier]);
        const stepComp = (s: FoldedStep) => ctx.stepComponent.get(s.stepId) ?? s.component ?? ROOT_COMPONENT;
        // The components in it whose steps are suppressed are not in the tree, which holds what is built.
        const asleep = suppressedWithin(folded, gone, stepComp, step);
        for (const c of asleep.gone) gone.add(c), ctx.deletedComponents.add(c);
        // What an earlier delete kept, an import's owner step in another component included.
        const keptBefore = (s: FoldedStep) => ctx.keptByDeletes.has(s.stepId) || earlier.has(s.stepId) || earlier.has(stepComp(s));
        const owners = ownersWithin(folded, (s) => ctx.deletedSteps.has(s.stepId) || gone.has(s.stepId) || gone.has(stepComp(s)), step);
        // A linked design that still stands outside keeps its link, whose step stands in this or an earlier deleted component.
        const links = folded.steps.filter((s) => s.command === INSERT_DESIGN && !folded.retracted.has(s.stepId) && ctx.components.has(String(s.decided?.["component"])) && !gone.has(String(s.decided?.["component"]))).map((s) => s.stepId);
        const use = usedFromOutside(step, folded, ctx, gone, owners, [...asleep.placed, ...links]);
        const componentName = (c: string) => (c === ROOT_COMPONENT ? ctx.rootName : (ctx.components.get(c)?.name ?? c));
        const userNames = new Map([...use.users].map((c) => [c, componentName(c)]));
        const up = ctx.components.get(target)!.parent;
        for (const k of placedOutside) {
          const c = ctx.components.get(k)!;
          if (tree.has(c.parent)) ctx.components.set(k, { ...c, parent: up });
        }
        const deletedComps = [...ctx.components.keys()].filter((id) => tree.has(id));
        for (const id of deletedComps) {
          ctx.components.delete(id);
          ctx.deletedComponents.add(id);
        }
        // Its placements go, and every placement inside it (upstream: "its subcomponents, occurrences and features").
        for (const [oid, o] of [...ctx.occurrences]) if (gone.has(o.component) || gone.has(o.parent)) ctx.occurrences.delete(oid);
        const atOrder = ctx.order.get(step.stepId) ?? Infinity;
        for (const [name, b] of [...ctx.bodies]) {
          if (!gone.has(b.component)) continue;
          ctx.bodies.delete(name);
          recordBodyHistory(ctx, name, atOrder, { body: null, step: step.stepId, maker: b.maker, component: b.component });
          ctx.consumed.set(name, step.stepId);
        }
        let closedOpen = false;
        for (const [sid, sk] of [...ctx.sketches]) {
          if (!gone.has(sk.component)) continue;
          ctx.sketches.delete(sid);
          if (ctx.openSketch?.stepId === sid) closedOpen = true;
        }
        for (const [cid, cv] of [...ctx.canvases]) {
          if (gone.has(cv.component ?? ROOT_COMPONENT)) ctx.canvases.delete(cid);
        }
        for (const datums of [ctx.planes, ctx.axes, ctx.points]) {
          for (const [did, datum] of [...datums]) if (gone.has(datum.component)) datums.delete(did);
        }
        const deletedFeatures: string[] = [];
        const keptSteps: string[] = [];
        for (const s of folded.steps) {
          if (s === step) break;
          // A suppressed step goes with its component too: no unsuppress brings it back.
          if ((folded.retracted.has(s.stepId) && !folded.suppressed?.has(s.stepId)) || ctx.deletedSteps.has(s.stepId)) continue;
          // A kept component's own step stays: its placement inside the deleted tree goes with the tree (below).
          if (s.command === "component.create" && placedOutside.has(s.stepId)) continue;
          // A placement of a deleted component goes with it.
          const placesGone = s.command === "occurrence.copy" && gone.has(String(s.params["component"]));
          if (!gone.has(s.stepId) && !gone.has(stepComp(s)) && !owners.has(s.stepId) && !placesGone) continue;
          if (!placesGone && use.kept.has(s.stepId)) {
            // The warning names what this delete keeps; what an earlier one kept stays as it was.
            if (!keptBefore(s)) keptSteps.push(s.stepId);
            ctx.keptByDeletes.add(s.stepId);
            continue;
          }
          ctx.deletedSteps.add(s.stepId);
          ctx.onPath.delete(s.stepId);
          if (!tree.has(s.stepId) && FEATURE_COMMANDS.has(s.command)) deletedFeatures.push(s.stepId);
        }
        let warning: string | undefined;
        if (keptSteps.length) {
          const names = featureNamesOf(folded, ctx.deletedSteps);
          const users = [...use.users].map((c) => `\`${userNames.get(c) ?? c}\``).join(", ");
          // A step with no feature name: a component by its name, an import by its own, else its command.
          const label = (id: string) => {
            const k = folded.steps.find((x) => x.stepId === id);
            if (!k) return id;
            const name = typeof k.params["name"] === "string" ? k.params["name"] : null;
            return k.command === "component.create" ? `component \`${name ?? id}\`` : name !== null ? `${k.command} \`${name}\`` : k.command;
          };
          const kept = keptSteps.map((id) => names.get(id) ?? label(id));
          const one = keptSteps.length === 1;
          warning = `${one ? "1 step" : `${keptSteps.length} steps`} of the deleted component ${one ? "stays" : "stay"} in the history because ${users} still ${use.users.size === 1 ? "uses" : "use"} ${one ? "it" : "them"}: ${kept.slice(0, 20).join(", ")}${kept.length > 20 ? ", …" : ""}`;
        }
        return {
          result: { ...base, status: "ok", componentResult: { kind: "delete", deleted: deletedComps, features: deletedFeatures, kept: keptSteps, users: keptSteps.length ? [...use.users] : [] }, ...(warning ? { warning } : {}), memoHit: false },
          ...(closedOpen ? { openSketch: null } : {}),
        };
      }
      case "component.move_bodies": {
        const dest = typeof p["component"] === "string" ? p["component"] : (step.component ?? ROOT_COMPONENT);
        if (dest !== ROOT_COMPONENT && !ctx.components.has(dest)) return stepFailed(base, `no component ${dest}`);
        const names = Array.isArray(p["bodies"]) ? (p["bodies"] as unknown[]) : [];
        const makers = Array.isArray(step.decided?.["bodies"]) ? (step.decided["bodies"] as unknown[]) : [];
        if (!names.length) return stepFailed(base, "bodies must list bodies");
        const resolved: { name: string; entry: { body: Body; step: string; maker: string; component: string; transferred?: boolean } }[] = [];
        for (let i = 0; i < names.length; i++) {
          const maker = typeof makers[i] === "string" ? (makers[i] as string) : undefined;
          let name: string | undefined;
          let b: { body: Body; step: string; maker: string; component: string; transferred?: boolean } | undefined;
          if (maker !== undefined) {
            const byMaker = ctx.makers.get(maker);
            const found = byMaker !== undefined ? ctx.bodies.get(byMaker) : undefined;
            if (!byMaker || !found || found.maker !== maker) {
              return stepFailed(base, `the body step ${maker} made (\`${String(names[i])}\`) is not in the design`);
            }
            name = byMaker;
            b = found;
          } else {
            name = typeof names[i] === "string" ? (names[i] as string) : undefined;
            b = name !== undefined ? ctx.bodies.get(name) : undefined;
            if (!name || !b) return stepFailed(base, `no body \`${String(names[i])}\``);
          }
          resolved.push({ name, entry: b });
        }
        const atOrder = ctx.order.get(step.stepId) ?? Infinity;
        for (const { name, entry } of resolved) {
          ctx.bodies.set(name, { ...entry, component: dest, transferred: true });
          recordBodyHistory(ctx, name, atOrder, { body: entry.body, step: entry.step, maker: entry.maker, component: dest, by: step.stepId });
        }
        return { result: { ...base, status: "ok", componentResult: { kind: "move_bodies", bodies: resolved.map((r) => r.name), component: dest }, memoHit: false } };
      }
      case "component.move_features": {
        const dest = typeof p["component"] === "string" ? p["component"] : (step.component ?? ROOT_COMPONENT);
        if (dest !== ROOT_COMPONENT && !ctx.components.has(dest)) return stepFailed(base, `no component ${dest}`);
        const rawFeatures = Array.isArray(p["features"]) ? (p["features"] as unknown[]).filter((x): x is string => typeof x === "string") : [];
        const features = [...new Set(rawFeatures)];
        if (!features.length) return stepFailed(base, "features must list features");
        // Build O(N) lookup indices once so validation and transfer stay linear even on large logs.
        const liveIds = new Set<string>();
        const sketchChildren = new Map<string, string[]>();
        const asleep = (id: unknown) => typeof id === "string" && folded.suppressed?.has(id) === true;
        for (const s of folded.steps) {
          // A suppressed feature, and what was drawn in a suppressed sketch, moves too: it is there when it comes back.
          const sleeps = asleep(s.stepId) || (asleep(s.params["sketch"]) && !folded.retracted.has(s.stepId));
          if (ctx.deletedSteps.has(s.stepId) || (!sleeps && (folded.retracted.has(s.stepId) || !ctx.onPath.has(s.stepId)))) continue;
          liveIds.add(s.stepId);
          if (typeof s.params["sketch"] === "string" && (editsSketch(s.command) || s.command === "sketch.finish" || s.command === "sketch.edit")) {
            const list = sketchChildren.get(s.params["sketch"]);
            if (list) list.push(s.stepId);
            else sketchChildren.set(s.params["sketch"], [s.stepId]);
          }
        }
        // Validate every feature before mutating state so a failed move leaves nothing half-moved.
        for (const fid of features) {
          if (!liveIds.has(fid)) return stepFailed(base, `no feature ${fid}`);
        }
        const featureSet = new Set(features);
        const namesById = featureNamesOf(folded, ctx.deletedSteps);
        const movedNames: string[] = [];
        for (const fid of features) {
          ctx.stepComponent.set(fid, dest);
          const sk = ctx.sketches.get(fid);
          if (sk) {
            const now = sketchAfter(ctx, [step], sk);
            if (now.frame !== sk.frame) {
              sk.hash = hash([sk.hash, now.frame]);
              ctx.stepHash.set(fid, sk.hash);
              sk.frame = now.frame;
              if (now.drawnOn) sk.drawnOn = now.drawnOn;
            }
            sk.component = dest;
          }
          if (sk || asleep(fid)) {
            for (const cid of sketchChildren.get(fid) ?? []) ctx.stepComponent.set(cid, dest);
          }
          const datum = ctx.planes.get(fid) ?? ctx.axes.get(fid) ?? ctx.points.get(fid);
          if (datum) datum.component = dest;
          movedNames.push(namesById.get(fid) ?? fid);
        }
        const movedBodies: string[] = [];
        const atOrder = ctx.order.get(step.stepId) ?? Infinity;
        for (const [name, b] of [...ctx.bodies]) {
          if (!featureSet.has(makerStep(b.maker))) continue;
          ctx.bodies.set(name, { ...b, component: dest });
          recordBodyHistory(ctx, name, atOrder, { body: b.body, step: b.step, maker: b.maker, component: dest, by: step.stepId });
          movedBodies.push(name);
        }
        return { result: { ...base, status: "ok", componentResult: { kind: "move_features", moved: movedNames, component: dest, bodies: movedBodies }, memoHit: false } };
      }
      default:
        return stepFailed(base, `unknown component command ${step.command}`);
    }
  }

  /** The step with its expressions evaluated against the parameters (exprFields.ts), or its failure naming the value
   *  that does not evaluate. A step without expressions comes back as it is. */
  private evaluated(step: FoldedStep, ctx: Ctx): { step: FoldedStep } | { result: StepResult } {
    if (!takesTexts(step.command)) return { step };
    const r = evaluateStep(step.command, step.params, parameterLookup(ctx));
    if (!r.ok) return stepFailed(step, `${r.pointer.slice(1)}: \`${r.text}\`: ${r.error}`);
    // A dimension's value of the other kind than the dimension (exprFields.ts dimensionKindProblem): a length parameter
    // on an angle, or an angle on a length, fails the step rather than setting the number in the wrong unit.
    const text = step.params["value"];
    if (typeof text === "string" && (step.command === "sketch.dimension" || step.command === "sketch.toggle_driven")) {
      const angle = step.command === "sketch.dimension"
        ? decidedDimensionIsAngle(step.decided)
        : (() => {
            const c = (ctx.sketches.get(String(step.params["sketch"] ?? "")) ?? ctx.openSketch)?.model.constraints.find((x) => x.id === step.params["constraint"]);
            return c && isDimension(c.kind) ? isAngle(c.kind) : undefined;
          })();
      const why = angle === undefined ? null : dimensionKindProblem(text, angle, parameterLookup(ctx));
      if (why) return stepFailed(step, `value: \`${text}\`: ${why}`);
    }
    if (r.params === step.params) return { step };
    const bad = this.valueCheck?.(step.command, r.params);
    if (bad) return stepFailed(step, `${bad} (what its expressions come to with the parameters as they are)`);
    return { step: { ...step, params: r.params, ...(step.decided ? { decided: dimensionValued(step, r.params) } : {}) } };
  }

  /**
   * `step`, which lists steps whose bodies it takes (featureBodies.ts), as one that lists those bodies by name and maker,
   * so it runs as any other: the bodies it names, then each listed step's as they stand here (upstream
   * resolve_body_inputs). What it left out is in `warnings`; with nothing left it fails.
   */
  private withFeatureBodies(step: FoldedStep, folded: Folded, ctx: Ctx, results: ReadonlyMap<string, StepResult>): { step: FoldedStep; taken: FeatureBodies[]; warnings: string[] } | { result: StepResult } {
    const sel = FEATURE_SELECTIONS[step.command]!;
    const bad = featureParamsError(step.command, step.params);
    if (bad) return stepFailed(step, `${bad[0].slice(1)} must be ${bad[1]}`);
    // Its own bodies are recorded wrongly: the step says so itself (extrudeScope).
    if (sel.bodies === "targets" && targetsDamaged(step)) return { step, taken: [], warnings: [] };
    const { [sel.features]: _ids, ...params } = step.params;
    void _ids;
    const at = ctx.order.get(step.stepId) ?? Infinity;
    const makers = new Map<string, { readonly body: ResolvedBody; readonly frame: unknown }>();
    const warnings: string[] = [];
    const named = Array.isArray(params[sel.bodies]) ? (params[sel.bodies] as unknown[]) : [];
    const recorded = Array.isArray(step.decided?.[sel.bodies]) ? (step.decided[sel.bodies] as unknown[]) : [];
    const frames = Array.isArray(step.decided?.["frames"]) ? step.decided["frames"] : [];
    for (const [i, n] of named.entries()) {
      const b = this.namedBody(ctx, typeof recorded[i] === "string" ? recorded[i] : undefined, n, step.stepId);
      if ("error" in b) warnings.push(`\`${String(n)}\` is missing and was skipped (${b.error})`);
      else if (!makers.has(b.maker)) makers.set(b.maker, { body: b, frame: frames[i] ?? null });
    }
    const byName = makers.size;
    // Where a move's step found a component's bodies when it landed (cadops motionDecision), else where it is now.
    const frameOf = ({ component, maker }: ResolvedBody, feature: string): unknown => {
      const all = Array.isArray(step.decided?.["feature_frames"]) ? (step.decided["feature_frames"] as FeatureFrame[]) : [];
      const held = all.find((f) => f?.body === maker) ?? all.find((f) => f?.component === component && f.feature === feature) ?? all.find((f) => f?.component === component && f.feature === undefined);
      if (held) return held.frame ?? null;
      if (component === ROOT_COMPONENT) return null;
      ctx.placementsRead = true;
      return componentWorld(ctx.occurrences, component);
    };
    const generated = generatedBy(folded.steps);
    const taken: FeatureBodies[] = [];
    for (const id of featureIds(step.command, step.params)!) {
      const from = folded.steps[ctx.order.get(id) ?? -1];
      if (!from) {
        warnings.push(`step ${id} no longer exists and was skipped`);
        continue;
      }
      if (ctx.order.get(id)! >= at) return stepFailed(step, `step ${id} (${from.command}) must come before the step that takes its bodies`);
      const label = `step ${id} (${from.command})`;
      const result = results.get(id);
      if (folded.retracted.has(id) || ctx.deletedSteps.has(id) || result?.status === "retracted") {
        warnings.push(`${label} is left out: it was deleted`);
        continue;
      }
      // Its own bodies, and those of the steps it generated (an import's, an extension step's).
      const own = new Set<string>();
      for (const s of [from, ...(generated.get(id) ?? [])]) {
        if ((ctx.order.get(s.stepId) ?? Infinity) >= at) continue;
        for (const part of ctx.bodyOfStep.get(s.stepId)?.parts ?? []) own.add(part.maker);
      }
      const bodies: ResolvedBody[] = [];
      for (const maker of [...own].sort((a, b) => (ctx.order.get(a) ?? Infinity) - (ctx.order.get(b) ?? Infinity))) {
        const b = this.namedBody(ctx, maker, undefined, step.stepId);
        if (!("error" in b)) bodies.push(b);
      }
      if (!bodies.length) {
        warnings.push(result && result.status !== "ok" ? `${label} currently has no bodies: it did not build` : own.size ? `${label} currently has no bodies: later steps used them up` : `${label} currently has no bodies`);
        continue;
      }
      taken.push({ feature: id, bodies: bodies.map((b) => ({ name: b.name, maker: b.maker })) });
      for (const b of bodies) if (!makers.has(b.maker)) makers.set(b.maker, { body: b, frame: step.command === "solid.move" ? frameOf(b, id) : null });
    }
    if (!makers.size) return stepFailed(step, `no input bodies remain: ${warnings.join("; ")}`);
    // A copy lists the snapshots of some of a step's bodies beside it: its bodies come in the order recorded then (cadops
    // copiedLists), as a join keeps the first it meets.
    const order = Array.isArray(step.decided?.["feature_order"]) ? (step.decided["feature_order"] as unknown[]) : [];
    if (order.length) {
      const place = (maker: string, i: number) => (i < byName ? -1 : order.includes(maker) ? order.indexOf(maker) : order.length);
      const sorted = [...makers].map((x, i) => ({ x, at: place(x[0], i) })).sort((a, b) => a.at - b.at);
      makers.clear();
      for (const { x } of sorted) makers.set(...x);
    }
    (ctx.taken ??= new Map()).set(step.stepId, [...makers.keys()]);
    const list = [...makers.values()];
    const decided: Decided = { ...step.decided, [sel.bodies]: [...makers.keys()], ...(step.command === "solid.move" ? { frames: list.map((x) => x.frame) } : {}) };
    return { step: { ...step, params: { ...params, [sel.bodies]: list.map((x) => x.body.name) }, decided }, taken, warnings };
  }

  private runStep(step: FoldedStep, folded: Folded, ctx: Ctx): { result: StepResult; openSketch?: SketchState | null } {
    const p = step.params;
    const base = { stepId: step.stepId, command: step.command };
    // Every step belongs to one component (left out for root) and runs chronologically;
    // component.move_features transfers ownership at its own place in the log.
    // Design-wide metadata and intended-contact steps always run in root scope.
    const ownComp = isContactCommand(step.command) || isMetadataCommand(step.command) || isAppearanceStep(step.command) || isMaterialStep(step.command) || isSectionStep(step.command) ? ROOT_COMPONENT : (step.component ?? ROOT_COMPONENT);
    if (step.command !== "component.create" && ownComp !== ROOT_COMPONENT && !ctx.components.has(ownComp)) {
      if (folded.retracted.has(ownComp) || ctx.deletedSteps.has(ownComp) || ctx.componentsOff.has(ownComp)) {
        ctx.onPath.delete(step.stepId);
        return stepRetracted(base);
      }
      return ctx.onPath.has(ownComp)
        ? stepSkipped(base, `component ${ownComp} did not build`)
        : stepFailed(base, `component ${ownComp} is not on the path`);
    }
    ctx.stepComponent.set(step.stepId, ownComp);
    if (isLoggedComponentCommand(step.command)) return this.runComponentStep(step, folded, ctx);
    const stale = this.staleReference(step, folded, ctx);
    if (stale) return stale;
    if (step.command === "occurrence.copy") return this.runOccurrenceCopy(step, folded, ctx);
    if (step.command === "component.mirror.body") return this.runMirrorBody(step, ctx);
    /** A sketch op whose sketch is missing: skipped when the sketch.create is on the path but did not build. A step of
     *  the sketch itself (an edit, its finish) whose sketch.create was retracted (Delete, Cancel Sketch) is gone with it,
     *  as upstream's sketch is one feature, and comes back with it on Undo; an extrude of it fails. A sketch.create a
   *  resolution retracted on this pass (ctx.sketchesOff) takes its steps alike. */
    const noSketch = (): { result: StepResult } => {
      const id = String(p["sketch"]);
      if ((editsSketch(step.command) || step.command === "sketch.finish" || step.command === "sketch.edit") && (folded.retracted.has(id) || ctx.sketchesOff.has(id))) {
        ctx.onPath.delete(step.stepId);
        return stepRetracted(base);
      }
      return ctx.onPath.has(id)
        ? stepSkipped(base, `sketch ${id} did not build`)
        : stepFailed(base, `sketch ${id} is not on the path`);
    };
    // A step of an Edit Sketch session whose opening was taken back (Cancel Sketch, Delete in the timeline) goes with it,
    // as the steps of a retracted sketch.create do.
    if ((editsSketch(step.command) || step.command === "sketch.finish") && sessionRetracted(folded, step)) {
      ctx.onPath.delete(step.stepId);
      return stepRetracted(base);
    }
    if (editsSketch(step.command)) return this.sketchEdit(step, step.command, folded, ctx, noSketch);
    // An extension step builds nothing itself: the steps its builder generated are ordinary steps of the log, which
    // replay builds as any step, so a design opens the same with or without the extension (extensions plan, "Extension
    // steps in the log"). Opening never runs a builder. NuoCAD's own owner steps (file.insert_step,
    // file.insert_mesh) are such steps too.
    if (step.command.includes("/") || OWNER_COMMANDS.has(step.command)) {
      if (step.command === "file.insert_step") this.importPartProperties(step, ctx);
      if (step.command === INSERT_DESIGN) this.linkedProperties(step, folded, ctx);
      return { result: { ...base, status: "ok", memoHit: false } };
    }
    // A design property step changes the metadata (metadata.ts) and builds no geometry: nothing waits for it, and it reads
    // nothing a memo keys. The whole object's limits are a call's: a step a retract of an earlier one leaves past them still
    // applies, as a property step has no row in the timeline to amend or delete (metadata.ts header).
    // An intended contact changes the pairs saved: it builds no geometry, waits for nothing and never fails on replay, as
    // it has no row in the timeline. (A requirement is an entry of its own, evaluated after the steps: requirements.ts.)
    if (isContactCommand(step.command)) {
      applyContactStep(step, ctx.contacts, (name) => ctx.bodies.get(name)?.maker);
      return { result: { ...base, status: "ok", memoHit: false } };
    }
    // A Section Analysis saved, renamed or deleted (section.ts): it builds no geometry and has no row in the timeline.
    if (isSectionStep(step.command)) {
      const malformed = applySectionStep(step.stepId, step.command, p, step.decided, ctx.savedSections);
      return malformed === null ? { result: { ...base, status: "ok", memoHit: false } } : stepFailed(base, malformed);
    }
    // A look given, cleared or replaced (appearance.ts) changes the design's looks: it builds no geometry, waits for nothing
    // and never fails on replay, as it has no row in the timeline. What it bound when it landed is its `decided`; a target
    // gone keeps its look, unattached, until it is back.
    if (isAppearanceStep(step.command)) {
      // A `decided` of another shape (a file edited by hand) fails this step alone.
      const malformed = appearanceDecidedError(step.command, step.decided);
      if (malformed) return stepFailed(base, malformed);
      // A conflict on a face it names (its file replaced) answered: a retract drops the step, as a fillet's does, and a
      // rebind names the face meant in its place.
      const faces = (step.decided?.["faces"] as { ref?: { step: string; role: string } | null }[] | undefined) ?? [];
      let decided = step.decided;
      for (const [i, f] of faces.entries()) {
        const res = f.ref ? folded.resolutions.get(conflictKey(step.stepId, f.ref)) : undefined;
        if (!res) continue;
        if ("retract" in res) {
          ctx.onPath.delete(step.stepId);
          return stepRetracted(base);
        }
        const rebound = res.rebind.role !== undefined ? { step: res.rebind.step, role: res.rebind.role } : null;
        if (!rebound) continue;
        const now = [...((decided!["faces"] as unknown[]) ?? [])];
        now[i] = { ...(now[i] as object), ref: rebound };
        decided = { ...decided, faces: now };
      }
      applyAppearanceStep(step.command, decided, ctx.appearances);
      return { result: { ...base, status: "ok", memoHit: false } };
    }
    // So does a material made, changed, deleted or given, a body left out of the mass and a mass override (materials.ts).
    if (isMaterialStep(step.command)) {
      const malformed = materialDecidedError(step.command, step.decided);
      if (malformed) return stepFailed(base, malformed);
      const command = step.command, decided = step.decided!;
      materialsAt(ctx, step.stepId, (t) => applyMaterialStep(command, step.stepId, decided, t));
      return { result: { ...base, status: "ok", memoHit: false } };
    }
    if (isMetadataCommand(step.command)) {
      const error = applyMetadataStep(step.command, p, ctx.metadata);
      return error === null ? { result: { ...base, status: "ok", memoHit: false } } : stepFailed(base, error);
    }
    // A canvas step changes the canvases (canvasops.ts) and builds no geometry: nothing waits for it, and it reads nothing
    // a memo keys. A canvas it names that is gone (deleted, undone, retracted) fails it, as a refusal would have.
    if (isCanvasCommand(step.command)) {
      // A canvas on a face lies where the face is at the step's place in the log, as a sketch on a face does: a face gone
      // is a conflict, a producer that did not build skips the step, a curved face fails it.
      let face: FaceBase | undefined;
      const onFace = step.command === "canvas.insert" ? parseFacePlane(p["plane"]) : null;
      if (onFace) {
        const located = this.locateFace(step, onFace, folded, ctx);
        if ("retracted" in located) {
          ctx.onPath.delete(step.stepId);
          return stepRetracted(base);
        }
        if ("result" in located) return located;
        const { info, geometry, at } = located;
        if (!geometry.plane) return stepFailed(base, `face ${info.role} of step ${located.ref.step} is curved: a canvas goes on a flat face or a plane`);
        // On another component's face: where its placement puts the face, seen from the canvas's component (A2).
        const rel = relativeFrame(ctx, ownComp, located.component, facePlanePath(p["plane"]));
        const own = faceFrame(geometry.plane.origin, geometry.plane.normal);
        const on = { ref: located.ref, maker: located.part.maker };
        face = rel ? { frame: placeFrame(rel, own), at: applyPoint(rel, at), ...on } : { frame: own, at, ...on };
      }
      const r = runCanvasStep(step.command, step.stepId, p, step.decided, ctx.canvases, face, ownComp === ROOT_COMPONENT ? undefined : ownComp, componentFrame(ctx.components, ownComp));
      return "error" in r ? stepFailed(base, r.error) : { result: { ...base, status: "ok", ...(r.turned !== undefined ? { turned: r.turned } : {}), memoHit: false } };
    }
    if (isPlaneCommand(step.command)) return this.constructPlane(step, step.command, folded, ctx);
    if (isDatumCommand(step.command)) return this.constructDatum(step, step.command, folded, ctx);
    switch (step.command) {
      case "sketch.edit": {
        // Upstream edit_sketch: a finished sketch opens again for editing. Its consumers wait for its next finish
        // (producersOf), so they rebuild from the sketch as the session leaves it.
        const target = ctx.sketches.get(String(p["sketch"]));
        if (!target) return noSketch();
        if (!target.closed) return stepFailed(base, `sketch ${target.stepId} is open already`);
        target.closed = false;
        target.finished = false;
        return { result: { ...base, status: "ok", memoHit: false }, openSketch: target };
      }
      case "sketch.create": {
        const placed = this.sketchPlane(step, folded, ctx);
        if ("result" in placed) return placed;
        const frame = placed.frame;
        // A sketch on a face or a construction plane is where that is now: its hash follows it.
        const s: SketchState = { stepId: step.stepId, frame, ...(placed.drawnOn ? { drawnOn: placed.drawnOn } : {}), component: ownComp, model: emptySketch(), closed: false, finished: false, report: { status: "ok", dof: 0, redundant: [], conflicting: [], solver: "none" }, hash: hash(placed.follows || p["flip"] !== undefined ? [step.stepId, p, frame] : [step.stepId, p]) };
        ctx.sketches.set(step.stepId, s);
        ctx.stepHash.set(step.stepId, s.hash);
        return { result: { ...base, status: "ok", memoHit: false }, openSketch: s };
      }
      case "sketch.finish": {
        const target = ctx.sketches.get(String(p["sketch"]));
        if (!target) return noSketch();
        const key = hash([step.stepId, modelHash(target.model)]);
        const hit = this.memoGet(step.stepId, key);
        // The model is rebuilt from its ops on every replay: a hit restores the solved positions, a miss solves.
        let report: SolveReport;
        let thrown: string | undefined;
        if (hit?.result.sketch?.report && hit.model) {
          report = hit.result.sketch.report;
          target.model = hit.model;
        } else {
          target.model = structuredClone(target.model);
          try {
            report = this.solver.solve(target.model);
          } catch (e) {
            // A solver abort is a failed solve: the sketch closes like any finish, and nothing is cached.
            thrown = describe(e);
            report = { status: "failed", dof: -1, redundant: [], conflicting: [], solver: "error", reason: thrown };
          }
        }
        // A sketch that does not solve is closed but not finished: its consumers are skipped.
        target.closed = true;
        target.finished = report.status === "ok";
        target.report = report;
        // The sketch's input hash is its solved content on its plane: consumers (extrude) key their memo on it.
        const contentHash = hash([key, modelHash(target.model), target.frame]);
        ctx.stepHash.set(step.stepId, contentHash);
        ctx.stepHash.set(target.stepId, contentHash);
        target.hash = contentHash;
        const error = thrown ? `the solver aborted: ${thrown}` : `sketch does not solve: ${report.reason ?? `conflicting ${report.conflicting.join(",") || "none"}`}`;
        const result: StepResult = {
          ...base,
          status: report.status === "ok" ? "ok" : "failed",
          ...(report.status === "ok" ? {} : { error }),
          sketch: { report, curves: target.model.curves.map((c) => c.id) },
          memoHit: Boolean(hit),
        };
        if (!hit && !thrown) this.memoSet(step.stepId, key, { result: { ...result, memoHit: false }, model: target.model, gen: this.gen });
        return ctx.openSketch === target ? { result, openSketch: null } : { result };
      }
      case "solid.extrude": {
        const target = ctx.sketches.get(String(p["sketch"]));
        if (!target) return noSketch();
        if (!target.finished) return stepSkipped(base, "sketch is not finished or did not solve");
        const malformed = extentError(p);
        if (malformed) return stepFailed(base, malformed);
        const operation = p["operation"] ?? "new";
        if (operation !== "new" && operation !== "join" && operation !== "cut" && operation !== "intersect") return stepFailed(base, `unknown operation ${JSON.stringify(operation)} (new, join, cut, intersect)`);
        // Index picks build the regions they named when the step landed (profileDecision).
        // "nested": the default rule runs on the sketch as it stands (a loop Edit Sketch draws inside a region is its hole,
        // and an outline it rounds keeps its body). Its regions follow from the sketch's content, which the sketch's hash
        // already keys, so the profile search runs only when the memo misses.
        const recorded = givenProfiles(step);
        // Upstream extrude_from: a join, cut or intersect applies the extruded tool to the bodies it targets.
        const scope = operation === "new" ? null : this.boolScope(step, folded, ctx, operation);
        if (scope && "result" in scope) return scope;
        // Where it runs: Through All and To Object read the model as it stands at the step's place, so the span is read
        // again on every replay and keys the memo (the tool depends on nothing else of the model).
        // Another component's sketch is extruded where its placement puts it, seen from the step's component (A2): live, or
        // through the frame the step captured when it was made (profileRel).
        const profileRel = this.profileRel(step, folded, ctx, ownComp, target.component);
        const frame = profileRel ? placeFrame(profileRel, target.frame) : target.frame;
        const spanned = this.extrudeSpanOf(step, folded, ctx, frame, operation, scope);
        if ("result" in spanned) return spanned;
        const extent = spanned.span;
        const tool = () => this.kernel.take({ op: "extrude", profiles: this.pickedProfiles(target, recorded), frame, extent });
        const shape = [step.stepId, extent, recorded, ctx.stepHash.get(target.stepId) ?? "", ...(profileRel ? [["profile frame", placementKey(profileRel)]] : [])];
        // Upstream crossing_loop_notes (f29a1ae335, #29849): an extrude of every profile says when an outline of its sketch
        // crosses itself. Read from the sketch as it stands on every replay, outside the memo, so it comes and goes with
        // the crossing and names the sketch and the feature as they are called now.
        const noted = (built: { result: StepResult }): { result: StepResult } => {
          if (built.result.status !== "ok") return built;
          // Upstream append_extrude_advice (#34705): a profile whose sides lie almost on a line makes only a sliver.
          const flat = this.profiles(target).profiles.some(isFlatProfile) && this.pickedProfiles(target, recorded).some(isFlatProfile);
          const loops = this.crossings(target);
          // Every profile: "all", or the default rule where nothing nests (upstream stores All then).
          const all = loops.length > 0 && (recorded === "all" || (recorded === NESTED && nestedMaterial(takenProfiles(target.model, this.profiles(target))) === null));
          // OCCT runs a tapered circle on through its tip: a new step or an edit is refused, a saved design keeps its body.
          const past = extent.type === "span" && extent.taper ? this.pastClosing(target, recorded, extent) : null;
          const notes = [...(past ? [past] : []), ...(flat ? [FLAT_PROFILE_NOTE] : []), ...(all ? loops.map((l) => crossingNote(sketchNameOf(ctx, folded, target.stepId), extrudeNameOf(folded, step.stepId), "extrudes", l)) : [])];
          if (!notes.length) return built;
          return { result: { ...built.result, warning: [built.result.warning, ...notes].filter(Boolean).join("; "), ...(past ? { landRefusal: built.result.landRefusal ?? past } : {}) } };
        };
        // A join with nothing to join makes a new body, as a new extrude does.
        if (!scope || (operation === "join" && !scope.targets.length)) {
          // Names are minted when the op is appended and amends are validated, so the fallback only serves a log
          // written by hand.
          const { name, taken } = newBodyName(step, ctx, folded);
          if (taken) return stepFailed(base, taken);
          return noted(this.buildBody(step, ctx, hash(shape), name, step.stepId, tool));
        }
        const key = hash([...shape, operation, scope.named, scope.targets.map((t) => [t.maker, ctx.stepHash.get(t.step) ?? ""]), ...crossKeys(ctx, ownComp, scope.targets), ...leftKey(ctx, scope)]);
        return noted(this.buildBodies(step, ctx, key, scopeNames(scope), () => {
          const outcome = this.applyTool(ctx, step, operation as BooleanOperation, tool(), scope);
          if (!readsModel(p) || !outcome.applied) return outcome;
          // Through All reaches as far as the bodies at a copy's place do; To Object keeps its distance from the sketch.
          const profiles = this.pickedProfiles(target, recorded);
          const toLevel = spanned.toLevel === undefined ? {} : { toLevel: spanned.toLevel };
          const again: AppliedTool["again"] = (m, bodies) => {
            const at = placeFrame(m, frame);
            const there = extrudeSpan(p, operation, at.origin, at.normal, { bodies, ...toLevel });
            return "error" in there || canonical(there.span) === canonical(extent) ? null : this.kernel.take({ op: "extrude", profiles, frame: at, extent: there.span });
          };
          return { ...outcome, applied: outcome.applied.map((a) => (a.kind === "tool" ? { ...a, again } : a)) };
        }));
      }
      case "solid.combine": {
        const operation = p["operation"] ?? "join";
        if (operation !== "join" && operation !== "cut" && operation !== "intersect") return stepFailed(base, `unknown operation ${JSON.stringify(operation)} (join, cut, intersect)`);
        const tools = Array.isArray(p["tools"]) ? p["tools"] : [];
        const makers = step.decided?.["tools"];
        const tm = step.decided?.["target"];
        const target = this.namedBody(ctx, typeof tm === "string" ? tm : undefined, p["target"], step.stepId);
        if ("error" in target) return stepFailed(base, `target: ${target.error}`);
        const toolBodies: ResolvedBody[] = [];
        for (const [i, t] of tools.entries()) {
          const b = this.namedBody(ctx, Array.isArray(makers) && typeof makers[i] === "string" ? makers[i] : undefined, t, step.stepId);
          if ("error" in b) return stepFailed(base, `tool ${i + 1}: ${b.error}`);
          if (b.maker === target.maker) return stepFailed(base, `body ${b.name} is the target: a body cannot be its own tool`);
          if (toolBodies.some((x) => x.maker === b.maker)) return stepFailed(base, `body ${b.name} is a tool twice`);
          toolBodies.push(b);
        }
        if (!toolBodies.length) return stepFailed(base, "tools must list bodies");
        // Upstream Combine (#15913, #18708): a boolean needs closed solids, so a surface body is refused by name.
        const open = operation === "join" ? [target, ...toolBodies].find((b) => this.isSurface(b.body)) : toolBodies.find((b) => this.isSurface(b.body)) ?? (this.isSurface(target.body) ? target : undefined);
        if (open) return stepFailed(base, open === target || operation === "join" || isMeshBody(open.body) ? surfaceRefusal(open, operation) : `"${open.name}" isn't a closed solid (it has open edges), so it can't ${operation}. Thicken it first, or use a closed body as the tool`);
        const keep = p["keep_tools"] === true;
        // Upstream (eval.rs Combine): consuming a part's first placement would delete every other placement silently. It
        // counts the part's own placements alone; one placed once in a part placed twice is lost the same way.
        if (!keep) {
          for (const t of toolBodies) {
            if (t.component === target.component) continue;
            let placed = 0;
            for (const o of ctx.occurrences.values()) if (o.component === t.component) placed++;
            if (placed > 1 || losesPlacements(ctx.occurrences, t.component, target.component)) return stepFailed(base, losesPlacementsText(step.command, t.name));
          }
        }
        const key = hash([step.stepId, operation, keep, [target, ...toolBodies].map((t) => [t.maker, ctx.stepHash.get(t.step) ?? ""]), ...crossKeys(ctx, target.component, toolBodies)]);
        return this.buildBodies(step, ctx, key, [target, ...toolBodies].map((t) => t.name), () => {
          // A tool of another component is moved into the target's (A2, upstream ToolFrames::install): where its placement
          // puts it, seen from the target's component.
          const made = this.kernel.take({ op: "boolean", operation, target: this.roled(ctx, target), tools: toolBodies.map((t) => this.roledIn(ctx, t, target.component)) });
          // Upstream: a combine's empty intersection is an error; a cut that removes all of the target removes the body.
          if (!made.body && operation === "intersect") throw new KernelFailure("boolean", emptyIntersection(target.name, "check that the tool bodies overlap"), "solid.combine");
          const warnings = [
            ...(made.pieces > 1 ? [piecesWarning(target.name, made.pieces)] : []),
            // Upstream warn_empty_cut (c59170af69, #29774): a cut that leaves the target as it was says so.
            ...(operation === "cut" && made.body && this.sameVolume(target.body, made.body) ? [`the cut removes no material; check that the tool bodies overlap \`${target.name}\``] : []),
            // Upstream #34736 and #34754: a cut that takes the whole target, and a join whose tools lie inside it, say so.
            ...(operation === "cut" && !made.body ? [`the cut removes all of \`${target.name}\``] : []),
            ...(operation === "join" && made.body && this.sameVolume(target.body, made.body) ? [joinAddsNothing(target.name, "check where it lies, the direction and the size")] : []),
          ];
          return {
            changes: [{ name: target.name, maker: target.maker, body: made.body, ...(made.body ? { topology: made.topology } : {}) }, ...(keep ? [] : toolBodies.map((t) => ({ name: t.name, maker: t.maker, body: null })))],
            primary: target.name,
            ...(warnings.length ? { warning: warnings.join("; ") } : {}),
            // Upstream keeps the threads of a tool that is used up, under its old name. A cut leaves only the tool's outside.
            ...(keep || operation === "cut" ? {} : { absorbed: [{ into: target.maker, makers: toolBodies.map((t) => t.maker) }] }),
            ...(operation === "intersect" ? {} : { applied: [{ kind: "tool" as const, label: step.stepId, component: target.component, op: operation, on: [target.maker], tools: toolBodies.map((t) => this.roledIn(ctx, t, target.component)) }] }),
          };
        });
      }
      case "solid.remove": {
        // Upstream Remove (eval_more.rs 151): the named bodies leave the design at the step, as a combine's tools do. Each
        // body is the one its maker (the step the remove recorded when it landed) made, whatever it is called now, in any
        // component (A2, decision 62 of the extensions plan); the step stays in its own component.
        const bodies = Array.isArray(p["bodies"]) ? p["bodies"] : [];
        if (!bodies.length) return stepFailed(base, "no bodies to remove");
        const makers = step.decided?.["bodies"];
        const gone: ResolvedBody[] = [];
        for (const [i, b] of bodies.entries()) {
          const r = this.namedBody(ctx, Array.isArray(makers) && typeof makers[i] === "string" ? makers[i] : undefined, b, step.stepId);
          if ("error" in r) return stepFailed(base, `body ${i + 1}: ${r.error}`);
          if (gone.some((x) => x.maker === r.maker)) return stepFailed(base, `body ${r.name} is listed twice`);
          gone.push(r);
        }
        const key = hash([step.stepId, gone.map((b) => [b.maker, ctx.stepHash.get(b.step) ?? ""])]);
        return this.buildBodies(step, ctx, key, gone.map((b) => b.name), () => ({ changes: gone.map((b) => ({ name: b.name, maker: b.maker, body: null })) }));
      }
      case "solid.move":
      case "solid.mirror":
        return this.runMotion(step, folded, ctx, ownComp);
      case "solid.pattern.rectangular":
      case "solid.pattern.circular":
      case "solid.pattern.path":
        return this.runPattern(step, folded, ctx, ownComp);
      case "solid.emboss":
        return this.emboss(step, folded, ctx, noSketch);
      case "solid.engrave":
        return this.engrave(step, folded, ctx, noSketch);
      case "solid.hole":
        return this.hole(step, folded, ctx, noSketch);
      case "file.import_body": {
        // One body of a STEP file (a design asset, fixed by its hash), as the kernel reads it: the solid or surface body
        // `solid` (1-based, in the reader's order), turned `up`. Made by file.insert_step, one step per body.
        const path = p["path"];
        const k = p["solid"];
        const up = p["up"] ?? "z";
        // `frame: part` (an assembly's import, step A1's placements): the body in its own part's frame, placed by its
        // component; otherwise where the file places it.
        const frame = p["frame"] ?? "file";
        // How it reads the file's units, as the step records it: a step made before upstream's #40672 keeps its size.
        const factors = p["complex_unit_factors"] === true;
        if (typeof path !== "string") return stepFailed(base, "path must name a STEP asset of the design (assets/<sha256>.step)");
        if (!(typeof k === "number" && Number.isSafeInteger(k) && k >= 1)) return stepFailed(base, "solid must be a whole number of at least 1");
        if (up !== "z" && up !== "y") return stepFailed(base, `up must be "z" or "y", not ${JSON.stringify(up)}`);
        if (frame !== "file" && frame !== "part") return stepFailed(base, `frame must be "file" or "part", not ${JSON.stringify(frame)}`);
        if (frame === "part" && up !== "z") return stepFailed(base, "a body in its part's frame is turned by its component's placement, not by up");
        // An import that brings an assembly in flat although it was not asked to says why (the owner's flatten).
        const ownerStep = step.owner !== undefined ? folded.steps[ctx.order.get(step.owner) ?? -1] : undefined;
        const flatOnPurpose = ownerStep?.params["flatten"] === true || ownerStep?.params["body_index"] !== undefined;
        const { name, taken } = newBodyName(step, ctx, folded);
        if (taken) return stepFailed(base, taken);
        // The file is read inside the build, behind the memo: a replay that finds the body built reads no file (a design
        // of more imports than the read cache holds would read them all again on every change otherwise).
        // Whether the file is there is part of the key: a build that failed for want of it is built when it comes.
        return this.buildBodies(step, ctx, hash([step.stepId, path, k, up, frame, flatOnPurpose, this.assetBytes(path) !== undefined, ...(factors ? ["factors"] : [])]), [name], () => {
          const read = this.stepFile(path, up, frame, factors);
          if ("error" in read) throw new Error(read.error, { cause: read.failure });
          const shape = read.shapes[k - 1];
          if (!shape) throw new Error(`the STEP file holds ${read.shapes.length} bodies, not ${k}`);
          // Loose faces and edges (construction geometry, reference surfaces) belong to no body: every Import step of
          // the file says so, and file.insert_step's reply says it once.
          const warnings = [
            ...(shape.valid ? [] : [`OCCT's checker finds body ${k} of the STEP file unsound; it came in as the file has it`]),
            ...(read.leftOut > 0 ? [`the STEP file also holds ${read.leftOut} loose faces and edges in no solid or shell; they were left out`] : []),
            ...(read.missing > 0 ? [`the STEP file names ${read.missing} more solids than OCCT could read; they were left out`] : []),
            ...read.notes.map((n) => `the STEP file: ${n}`),
            ...(frame === "file" && !flatOnPurpose && read.plan && "error" in read.plan ? [`the STEP file's assembly tree could not be followed (${read.plan.error}): it came in flat, a body per placement`] : []),
          ];
          const warning = warnings.length ? warnings.join("; ") : undefined;
          // The file's colours for the body and its faces (extensions plan AP3), each face by the role this step gives it.
          const painted = read.paints[k - 1] ?? null;
          const paint: ImportedPaint | null = painted && {
            body: painted.body && importedLook(painted.body),
            faces: painted.faces.flatMap(([k, c]) => {
              const f = shape.topology.faces.find((x) => x.index === k);
              return f ? [{ role: f.role, point: f.center, look: importedLook(c) }] : [];
            }),
          };
          return { changes: [{ name, maker: step.stepId, body: shape.body, topology: shape.topology }], primary: name, ...(warning ? { warning } : {}), ...(paint ? { paint } : {}) };
        });
      }
      case "file.import_design_body": {
        // One finished body of a linked design (a design asset, fixed by its hash), built there with the link's values: the
        // one the step `body` made in that design, where its component stands there (`at`, the placements from the design
        // down) when it came in without that design's components. Made by component.insert_design, one step per body.
        const path = p["path"], maker = p["body"], at = p["at"], values = p["parameters"] ?? {};
        if (typeof path !== "string") return stepFailed(base, "path must name a design asset of the design (assets/<sha256>.nuocad)");
        if (typeof maker !== "string") return stepFailed(base, "body must be the id of the step that made the body in its design");
        if (at !== undefined && !(Array.isArray(at) && at.length && at.every((x) => typeof x === "string"))) return stepFailed(base, "at must be the placements of its component, from that design down");
        if (values === null || typeof values !== "object" || Array.isArray(values) || !Object.values(values).every((v) => typeof v === "number" && Number.isFinite(v))) return stepFailed(base, "parameters must hold numbers");
        const { name, taken } = newBodyName(step, ctx, folded);
        if (taken) return stepFailed(base, taken);
        return this.buildBodies(step, ctx, hash([step.stepId, path, maker, at ?? null, values, this.assetBytes(path) !== undefined]), [name], () => {
          const d = this.designFile(path, values as LinkValues);
          if ("error" in d) throw new Error(d.error);
          const b = d.bodies.find((x) => x.maker === maker);
          if (!b) throw new Error("the linked design has this body no more: update its link");
          const world = at ? placeInDesign(d, b.component, at as string[]) : IDENTITY_MAT;
          if (!world) throw new Error("the linked design has this placement no more: update its link");
          const m = moving(world);
          // Its faces are named by this step and the step that made them there, so no name is taken for one of this design's
          // steps: a design saved under another name holds the same step ids.
          const roled = (role: string) => role.split("|").map((r) => `${step.stepId}:${r}`).join("|");
          const topology = rolesThrough(m ? movedTopology(b.topology, m) : b.topology, roled);
          const body = m ? this.kernel.take({ op: "transform", body: b.body, matrix: m }) : b.body;
          const threads = b.threads.map((t) => ({ ...(m ? movedThread(t, m) : t), step: step.stepId, body: name, maker: step.stepId }));
          const paint = b.paint && { ...b.paint, faces: b.paint.faces.map((f) => ({ ...f, role: roled(f.role), point: m ? applyPoint(m, f.point) : f.point })) };
          return { changes: [{ name, maker: step.stepId, body, topology }], primary: name, ...(threads.length ? { threads } : {}), ...(paint ? { paint } : {}), ...(b.material || b.leftOut || b.mass !== null ? { weighs: { material: b.material, leftOut: b.leftOut, mass: b.mass } } : {}) };
        });
      }
      case "file.import_mesh": {
        // One mesh of a mesh file (a design asset, fixed by its hash), imported as file.insert_mesh imported it: scaled
        // by `units`, stood up by `up`, welded within `gap` (decision 42: read again on every replay, not stored). A
        // closed mesh is a MeshBody, an open one a MeshSurface. Made by file.insert_mesh, one step per mesh.
        const path = p["path"];
        const k = p["mesh"];
        const gap = p["gap"];
        const units = p["units"];
        const up = p["up"];
        if (typeof path !== "string") return stepFailed(base, "path must name a mesh asset of the design (assets/<sha256>.stl, .obj, .ply, .3mf, .gltf or .glb)");
        if (!(typeof k === "number" && Number.isSafeInteger(k) && k >= 1)) return stepFailed(base, "mesh must be a whole number of at least 1");
        if (!(typeof gap === "number" && Number.isFinite(gap) && gap >= 0)) return stepFailed(base, "gap must be 0 or more mm");
        if (units !== undefined && !(typeof units === "string" && units in MESH_UNITS)) return stepFailed(base, `units must be one of ${Object.keys(MESH_UNITS).join(", ")}`);
        if (up !== undefined && up !== "z" && up !== "y") return stepFailed(base, `up must be "z" or "y", not ${JSON.stringify(up)}`);
        const { name, taken } = newBodyName(step, ctx, folded);
        if (taken) return stepFailed(base, taken);
        const options: MeshImportOptions = { gap, ...(units !== undefined ? { units: units as MeshUnit } : {}), ...(up !== undefined ? { up: up as "y" | "z" } : {}) };
        return this.buildBodies(step, ctx, hash([step.stepId, path, k, gap, units ?? null, up ?? null, this.assetBytes(path) !== undefined]), [name], () => {
          const read = this.meshFile(path, options);
          if ("error" in read) throw new Error(read.error);
          const m = read.meshes.find((x) => x.index === k - 1);
          if (!m) throw new Error(`mesh ${k} of the file has no triangles left after welding within ${gap} mm, or the file holds fewer meshes`);
          const body = meshBody(m.mesh);
          // What the file's reading left out (a build item naming no object, a mesh the weld emptied) is said once, on
          // the step of the file's first mesh, so file.insert_mesh's result carries it.
          const warnings = [...(read.meshes[0] === m ? read.warnings : []), meshWarning(name, m)].filter((w): w is string => !!w);
          // A mesh all of one plain material is a body of that look, as a STEP file's colour is one (decision 70); one with
          // images or several materials is drawn from its paint, which the mesh carries.
          const look = m.mesh.paint && plainLook(m.mesh.paint);
          return { changes: [{ name, maker: step.stepId, body, topology: this.kernel.take({ op: "topology", body }) }], primary: name, ...(warnings.length ? { warning: warnings.join("; ") } : {}), ...(look ? { paint: { body: look, faces: [] } } : {}) };
        });
      }
      case "mesh.convert": {
        // Upstream MeshConvert (decision 44, the faceted solid only): a closed mesh body rebuilt as a solid of flat faces,
        // which takes the mesh's place under its name. The body is the one the step it recorded built, whatever it is
        // called now (a rename keeps the conversion).
        const tolerance = p["tolerance"] ?? DEFAULT_CONVERT_TOLERANCE;
        if (!(typeof tolerance === "number" && Number.isFinite(tolerance) && tolerance > 0 && tolerance <= 10)) return stepFailed(base, "tolerance must be a length above 0 and at most 10 mm");
        if (p["method"] !== undefined && p["method"] !== "standard") return stepFailed(base, "method reconstruct is not ported: the standard method (the faceted solid) is");
        if (p["repair"] !== undefined && p["repair"] !== false) return stepFailed(base, "repair is not ported: import the mesh with a larger gap to close it");
        const bound = convertBinding(step) ?? convertMaker(step, folded);
        const made = this.boundBody(ctx, bound, step, p["body"]);
        if (!made) {
          if (bound !== null && ctx.onPath.has(bound)) return stepSkipped(base, `producer step ${bound} did not build body ${String(p["body"])}`);
          return stepFailed(base, bound !== null ? `the mesh body it converts (made by step ${bound}) is not on the path` : `no body ${String(p["body"])} made before it on the path`);
        }
        const maker = made.parts[0]?.maker ?? bound!;
        const name = ctx.makers.get(maker) ?? made.name;
        const current = ctx.bodies.get(name);
        if (!current || current.maker !== maker) return stepFailed(base, `body ${name} is gone (step ${ctx.consumed.get(name) ?? "?"} removed it)`);
        if (current.component !== ownComp) return stepFailed(base, "activate the mesh body's component before converting it");
        if (!isMeshBody(current.body)) return stepFailed(base, `\`${name}\` is already ${this.isSurface(current.body) ? "a surface" : "a solid"} body: there is nothing to convert`);
        const { mesh } = current.body;
        const key = hash([step.stepId, tolerance, maker, ctx.stepHash.get(current.step) ?? made.hash]);
        return this.buildBody(step, ctx, key, name, maker, () => this.kernel.take({ op: "meshToSolid", mesh, tolerance }));
      }
      case "solid.pipe":
        return this.pipe(step, folded, ctx);
      case "solid.box":
      case "solid.cylinder":
      case "solid.cone":
      case "solid.sphere":
      case "solid.torus":
      case "solid.wedge":
        return this.primitive(step, folded, ctx);
      case "solid.coil":
        return this.coil(step, folded, ctx, noSketch);
      case "solid.rib":
      case "solid.web":
        return this.walls(step, folded, ctx, noSketch);
      case "solid.thread":
        return this.thread(step, folded, ctx);
      case "solid.shell":
        return this.shell(step, folded, ctx);
      case "solid.offset_face":
      case "solid.transform_face":
      case "solid.replace_face":
      case "face.delete":
      case "solid.split_face":
        return this.faceEdit(step, folded, ctx, ownComp);
      case "solid.vertex_chamfer":
        return this.cutCorners(step, folded, ctx, ownComp);
      case "body.repair":
        return this.repairBody(step, ctx, ownComp);
      case "solid.scale":
        return this.scaleBodies(step, folded, ctx, ownComp);
      case "solid.align":
        return this.alignBodies(step, folded, ctx, ownComp);
      case "solid.bounding_solid":
        return this.boundingSolid(step, folded, ctx, ownComp);
      case "solid.boundary_fill":
        return this.boundaryFill(step, folded, ctx, ownComp);
      case "solid.solid_sweep":
        return this.solidSweep(step, folded, ctx, ownComp);
      case "solid.split_body":
        return this.splitBody(step, folded, ctx, ownComp);
      case "solid.split_piece":
        return this.splitPieceBody(step, ctx);
      case "solid.sweep":
        return this.sweep(step, folded, ctx, noSketch);
      case "solid.revolve":
      case "surface.revolve":
        return this.revolveStep(step, folded, ctx, ownComp, noSketch);
      case "surface.sweep":
        return this.sweepStep(step, folded, ctx, ownComp, noSketch);
      case "solid.loft":
      case "surface.loft":
        return this.loftStep(step, folded, ctx, ownComp);
      case "surface.extrude": {
        const target = ctx.sketches.get(String(p["sketch"]));
        if (!target) return noSketch();
        if (!target.finished) return stepSkipped(base, "sketch is not finished or did not solve");
        // A Break or Trim of a listed curve after this step lists every piece (upstream follow_split_curve, 53fceb367d); a
        // cut before it made the curves the step picked from. A failure reads with the pieces followed too.
        const listed = Array.isArray(p["curves"]) ? p["curves"].map(String) : [];
        const curves = followSplits(listed, target.model.splits, splitsAfter(step, ctx));
        const failedSheet = (error: string) => followedIn(listed, curves, stepFailed(base, error));
        const extent = sheetExtent(p);
        if (!extent) return failedSheet("distance must be a positive finite number and extent/direction a known value");
        const { name, taken } = newBodyName(step, ctx, folded);
        if (taken) return failedSheet(taken);
        // Picks are checked when the step lands (curvesError); an edit of the sketch since may have deleted a picked curve
        // or made it construction geometry, which sweeps nothing.
        const gone = curves.find((id) => !target.model.curves.some((c) => c.id === id && !c.construction));
        if (gone !== undefined) return failedSheet(`curve ${gone} is not in the sketch any more, or is construction geometry now (it sweeps nothing)`);
        // Profiles are swept when picked, and by default when no curves are (upstream sheet_inputs): every profile, their
        // shared sides merged away. Index and point picks build the regions they named when the step landed.
        const recorded = step.decided?.["profiles"] ?? p["profiles"] ?? (curves.length ? undefined : "all");
        // Another component's sketch, where its placement puts it (A2), as solid.extrude's.
        const profileRel = this.profileRel(step, folded, ctx, ownComp, target.component);
        const frame = profileRel ? placeFrame(profileRel, target.frame) : target.frame;
        const key = hash([step.stepId, extent, recorded ?? null, curves, ctx.stepHash.get(target.stepId) ?? "", ...(profileRel ? [["profile frame", placementKey(profileRel)]] : [])]);
        return followedIn(listed, curves, this.buildBody(step, ctx, key, name, step.stepId, () => {
          const loops = recorded === undefined ? [] : profileChains(sheetProfiles(target.model, this.profiles(target), recorded, curves.length > 0));
          return this.kernel.take({ op: "extrudeSheet", chains: sheetChains(loops, curveChains(target.model, curves)), frame, extent });
        }));
      }
      case "surface.thicken": {
        const t = p["thickness"];
        if (!(typeof t === "number" && Number.isFinite(t) && Math.abs(t) >= MIN_LENGTH_MM)) return stepFailed(base, `thickness must be a finite number at least ${MIN_LENGTH_MM} mm either way`);
        // As the command checks them (cadops paramsError): a log edited by hand does not build an unknown operation.
        if (p["symmetric"] !== undefined && typeof p["symmetric"] !== "boolean") return stepFailed(base, "symmetric must be true or false");
        const operation = p["operation"] ?? "new";
        if (operation !== "new" && operation !== "join" && operation !== "cut" && operation !== "intersect") return stepFailed(base, `unknown operation ${JSON.stringify(operation)} (new, join, cut, intersect)`);
        const symmetric = p["symmetric"] === true;
        const source = thickenSource(p);
        if (source === null) return stepFailed(base, "bodies must name one surface body");
        // The body the step it recorded built, whatever that body is called now (a rename keeps the thicken, and a body
        // that takes the name of a retracted one is not read instead); an entry that records none reads the body the last
        // step before it of that name built, never one made after it. A maker on the path that did not build skips the
        // thicken.
        const recorded = thickenBinding(step);
        const bound = recorded ?? thickenMaker(step, folded);
        const made = this.boundBody(ctx, bound, step, source);
        const current = made ? { step: bound!, body: made.body } : undefined;
        if (!made || !current) {
          if (bound !== null && ctx.onPath.has(bound)) return stepSkipped(base, `producer step ${bound} did not build body ${source}`);
          return stepFailed(base, recorded !== null ? `the surface body it thickens (made by step ${recorded}) is not on the path` : `no body ${source} made before it on the path`);
        }
        // The surface is thickened in its own component's coordinates: a new body is moved into the step's, a tool into
        // each target's (applyTool), where the placements put them (A2, live).
        const sourceComp = componentOfBody(ctx, made.parts[0]?.name ?? made.name, step.stepId);
        const sheetRel = relativeFrame(ctx, ownComp, sourceComp);
        const shape = [step.stepId, t, symmetric, made.hash, ...(sheetRel ? [["sheet frame", placementKey(sheetRel)]] : [])];
        const tool = () => this.kernel.take({ op: "thicken", source: { body: current.body, topology: made.topology }, thickness: t, symmetric });
        // Upstream apply_traced: a join, cut or intersect applies the thickened solid to the bodies it targets, as an
        // extrude's does; the surface stays (a thicken leaves its own surface alone unless it names it).
        // Its own surface is known by its maker (the bound step may be a later one that changed the body).
        const scope = operation === "new" ? null : this.boolScope(step, folded, ctx, operation, ctx.makerOf.get(current.step) ?? current.step);
        if (scope && "result" in scope) return scope;
        if (!scope || (operation === "join" && !scope.targets.length)) {
          const { name, taken } = newBodyName(step, ctx, folded);
          if (taken) return stepFailed(base, taken);
          return this.buildBody(step, ctx, hash(shape), name, step.stepId, () => {
            const solid = tool();
            return sheetRel ? { body: this.kernel.take({ op: "transform", body: solid.body, matrix: sheetRel }), topology: movedTopology(solid.topology, sheetRel) } : solid;
          });
        }
        const key = hash([...shape, operation, scope.named, scope.targets.map((b) => [b.maker, ctx.stepHash.get(b.step) ?? ""]), ...crossKeys(ctx, sourceComp, scope.targets), ...leftKey(ctx, scope)]);
        return this.buildBodies(step, ctx, key, scopeNames(scope), () => this.applyTool(ctx, step, operation as BooleanOperation, tool(), scope, undefined, sourceComp));
      }
      case "surface.stitch":
      case "surface.unstitch":
      case "surface.reverse_normal":
      case "surface.offset":
      case "surface.patch":
      case "surface.trim":
      case "surface.untrim":
      case "surface.extend":
      case "surface.ruled":
      case "surface.blend":
      case "surface.boundary":
      case "surface.fillet":
      case "surface.chamfer":
      case "surface.fair":
      case "surface.match":
        return this.surfaceTool(step, folded, ctx, ownComp);
      case "solid.fillet":
      case "solid.chamfer": {
        if (isFullRound(step.command, p)) return this.fullRound(step, folded, ctx);
        const chamfer = step.command === "solid.chamfer" ? chamferSize(p) : null;
        if (chamfer && !chamfer.ok) return stepFailed(base, `${chamfer.pointer.slice(1)} must be ${chamfer.expected}`);
        const radius = p["radius"];
        if (!chamfer && !(typeof radius === "number" && Number.isFinite(radius) && radius >= MIN_LENGTH_MM)) return stepFailed(base, `radius must be a finite number of at least ${MIN_LENGTH_MM} mm`);
        const parsed = parseFilletEdges(p["edges"]);
        if (!parsed) return stepFailed(base, "edges must be a list of {step, role|index} references or {all: <step>}");
        const { refs, all } = parsed;
        // A retract that answers a conflict drops the fillet: its consumers then see it off the path.
        if (refs.some((ref) => "retract" in (folded.resolutions.get(conflictKey(step.stepId, ref)) ?? {}))) {
          ctx.onPath.delete(step.stepId);
          return stepRetracted(base);
        }
        const { effective, renamed, untold } = this.blendPicks(step, folded, ctx, refs, all);
        const conflictOf = (ref: EntityRef, candidates: readonly string[], error: string) => stepConflict(step, ref, candidates, error);
        // A producer that left the path orphans its reference; one on the path that did not build skips the fillet.
        for (let i = 0; i < refs.length; i++) {
          const eff = effective[i]!;
          if (!ctx.onPath.has(eff.step)) return conflictOf(refs[i]!, [], `${all ? "body" : `edge ${eff.role ?? eff.index}`} of step ${eff.step} is not on the path`);
        }
        const stepIds = [...new Set(effective.map((r) => r.step))];
        for (const id of stepIds) {
          if (!ctx.bodyOfStep.has(id)) return stepSkipped(base, `producer step ${id} did not build`);
        }
        if (untold.length) {
          const eff = effective[untold[0]!]!;
          return conflictOf(refs[untold[0]!]!, ctx.bodyOfStep.get(eff.step)!.parts.flatMap((x) => x.topology.edges.map((e) => e.role)), `edge ${eff.role} of step ${eff.step} may be another edge than the one picked: the step has several edges of that name now, and an edit can number them anew. Pick the edge again`);
        }
        // Each step's body as its later moves carried it (builtAt), edge and body alike.
        const moved = new Map(stepIds.map((id) => [id, this.builtAt(ctx, id, step.stepId)!]));
        const producerOf = (ref: EntityRef) => moved.get(ref.step)!;
        const producer = producerOf(effective[0]!);
        const sameBody = (a: StepPart, b: StepPart) => a.maker === b.maker && a.name === b.name;
        // Several steps may name edges of one body: an extrude its own, a chamfer on it the ones it made.
        if (!effective.every((ref) => producerOf(ref).parts.some((x) => producer.parts.some((y) => sameBody(x, y))))) {
          return stepFailed(base, `all edges must belong to one body; the references (after resolutions) name steps ${stepIds.join(", ")}`);
        }
        // {all} names one body: which of several is not said, and their order moves when that step is amended.
        if (chamfer && all && producer.parts.length > 1) return stepFailed(base, `step ${effective[0]!.step} changed ${producer.parts.length} bodies (${producer.parts.map((x) => x.name).join(", ")}): name the edges to chamfer instead of {all: <step>}`);
        // The body of the step the edges are on (a cut across two bodies changed both): every edge on one of them.
        const part = all ? producer.parts[0]! : partOf(producer, "edges", effective[0]!);
        const mids: Vec3[] = [];
        // The body each edge is named on, and the hash of the step that made it so.
        const namedOn: Body[] = [], namedBy: string[] = [];
        if (!all) {
          for (let i = 0; i < refs.length; i++) {
            const eff = effective[i]!;
            const maker = producerOf(eff);
            const edge = maker.topology.edges.find((e) => (eff.role !== undefined ? e.role === eff.role : e.index === eff.index));
            if (!edge) return conflictOf(refs[i]!, maker.topology.edges.map((e) => e.role), `edge ${eff.role ?? eff.index} does not exist on step ${eff.step}`);
            const on = partOf(maker, "edges", eff);
            if (!sameBody(on, part)) return stepFailed(base, `all edges must belong to one body; the edges name both ${part.name} and ${on.name} (step ${eff.step})`);
            // Each edge once: the API refuses a repeat, and a hand-written log must not make OCCT scan it again.
            if (!mids.some((m) => m === edge.midpoint)) mids.push(edge.midpoint), namedOn.push(on.body), namedBy.push(maker.hash);
          }
        }
        // The fillet applies to the body as it is now (after earlier fillets on it), located by the producer's roles. A body
        // a boolean consumed is not there to round: its edges are the result's now, named by the boolean's step.
        const current = ctx.bodies.get(part.name);
        if (!current) return stepFailed(base, `body ${part.name} is gone (step ${ctx.consumed.get(part.name) ?? "?"} removed it): name the edges of the step that combined it`);
        if (current.maker !== part.maker) return stepFailed(base, `body ${part.name} is now a different body (made by step ${current.maker}, not ${part.maker})`);
        const ownResolutions = refs.map((r) => folded.resolutions.get(conflictKey(step.stepId, r)) ?? null);
        // The body too: one step may have changed several, and {all} of another one is the same but for that.
        const key = hash([step.stepId, chamfer ? chamfer.size : radius, all ? "all" : mids, namedBy, current.maker, ctx.stepHash.get(current.step) ?? producer.hash, ownResolutions]);
        const built = this.buildBody(step, ctx, key, part.name, current.maker, () => {
          // Faces the fillet did not replace keep their roles; a round is `<fillet step>:blend(<edge>)`, qualified by the
          // step so a boolean keeps it as it is (qualified).
          const topology = ctx.topologyOf.get(current.body) ?? this.kernel.take({ op: "topology", body: current.body });
          const names = { topology, blend: namedAs(`${step.stepId}:blend`) };
          const made = blended(this.kernel, chamfer
            ? { op: "chamfer", body: current.body, edges: all ? "all" : mids, size: chamfer.size, names, namedOn }
            : { op: "fillet", body: current.body, edges: all ? "all" : mids, radius: radius as number, names, namedOn });
          return { body: made.body, topology: made.topology, ...(made.notices.length ? { warning: made.notices.map((n) => n.detail).join("; ") } : {}), applied: [{ kind: "blend", label: step.stepId, component: current.component, body: current.maker, size: chamfer ? chamfer.size : (radius as number), mids: all ? "all" : mids }] };
        });
        return renamed ? { result: { ...built.result, edges: effective } } : built;
      }
      default:
        return stepFailed(base, `no evaluator for ${step.command}`);
    }
  }

  /** What the picks `refs` of a blend mean: a rebind that answers one, an index pick by the edge it named when the step landed
   *  (edgeDecision), and each edge by the name it has now (`renamed`: another than it was picked by), as an edit can cut an
   *  edge in more or fewer pieces, numbered anew. `untold`: the picks of which that can't be told. */
  private blendPicks(step: FoldedStep, folded: Folded, ctx: Ctx, refs: readonly EntityRef[], all: boolean): { readonly effective: EntityRef[]; readonly renamed: boolean; readonly untold: readonly number[] } {
    const named = step.decided?.["edges"], decided = Array.isArray(named) && named.length === refs.length && named.every(isEdgeRef) ? named : null;
    const recorded = recordedPlaces(step.decided, refs.length);
    const untold: number[] = [];
    let renamed = false;
    const effective = refs.map((ref, i): EntityRef => {
      const resolution = folded.resolutions.get(conflictKey(step.stepId, ref));
      const rebound = resolution && "rebind" in resolution ? resolution : null;
      if (all) return rebound ? { step: rebound.rebind.step } : (decided?.[i] ?? ref);
      const eff = rebound?.rebind ?? decided?.[i] ?? ref, place = placeFor(eff, rebound ? rebound.edge_place : recorded[i]);
      const built = ctx.onPath.has(eff.step) ? ctx.bodyOfStep.get(eff.step) : undefined;
      if (!place || !built) return eff;
      const role = this.edgeRoleOf(built.parts, place);
      if (role === null) untold.push(i);
      if (role === null || role === eff.role) return eff;
      renamed = true;
      return { step: eff.step, role };
    });
    return { effective, renamed, untold };
  }

  /** The edges of a blend that is not built by the names they have now, where another than one was picked by, and which of
   *  them are not found; null where it names none. */
  private presentEdges(step: FoldedStep, folded: Folded, ctx: Ctx): Pick<StepResult, "edges" | "edgesLost"> | null {
    const parsed = isFullRound(step.command, step.params) ? null : parseFilletEdges(step.params["edges"]);
    if (!parsed || parsed.all) return null;
    const { effective, renamed, untold } = this.blendPicks(step, folded, ctx, parsed.refs, false);
    const edgesLost = effective.flatMap((ref, i) => (untold.includes(i) || !hasEdge(ctx.bodyOfStep.get(ref.step)?.parts ?? [], ref) ? [i] : []));
    return { ...(renamed ? { edges: effective } : {}), ...(edgesLost.length ? { edgesLost } : {}) };
  }

  /**
   * The surface tools for imported shells (docs/plans/2026-12-07-surfaces.md, slice T1; upstream eval_surface.rs Stitch,
   * Unstitch, ReverseNormal, SurfaceOffset and Patch). Bodies are read by the makers the step recorded (a rename keeps
   * the step), faces and edges by their references after resolutions, where they are on the bodies as they stand at the
   * step's place in the log.
   */
  private surfaceTool(step: FoldedStep, folded: Folded, ctx: Ctx, ownComp: string): { result: StepResult } {
    const p = step.params;
    const base = { stepId: step.stepId, command: step.command };
    const fail = (error: string) => stepFailed(base, error);
    const named = (b: ResolvedBody) => ({ body: b.body, topology: ctx.topologyOf.get(b.body) ?? this.kernel.take({ op: "topology", body: b.body }) });
    const bodyOf = (maker: unknown, name: unknown, what: string): ResolvedBody | { result: StepResult } => {
      const b = this.namedBody(ctx, typeof maker === "string" ? maker : undefined, name, step.stepId);
      if ("error" in b) return fail(`${what}: ${b.error}`);
      if (b.component !== ownComp) return fail(`${what}: body ${b.name} belongs to another component; cross-component references wait for step A2`);
      return b;
    };
    const newName = (): string | { result: StepResult } => {
      const { name, taken } = newBodyName(step, ctx, folded);
      return taken ? fail(taken) : name;
    };
    switch (step.command) {
      case "surface.stitch": {
        const names = Array.isArray(p["bodies"]) ? p["bodies"] : [];
        const makers = Array.isArray(step.decided?.["bodies"]) ? step.decided["bodies"] : [];
        if (!names.length) return fail("bodies must name the surface bodies to stitch");
        const parts: ResolvedBody[] = [];
        for (const [i, n] of names.entries()) {
          const b = bodyOf(makers[i], n, `body ${i + 1}`);
          if ("result" in b) return b;
          if (parts.some((x) => x.maker === b.maker)) return fail(`body \`${b.name}\` was listed more than once`);
          parts.push(b);
        }
        if (parts.length === 1 && !this.closedShell(parts[0]!.body)) return fail(`one body to stitch is a surface body whose faces close, to make a solid of: \`${parts[0]!.name}\` has nothing to be sewn to`);
        const tolerance = p["tolerance"] ?? 0;
        if (!(typeof tolerance === "number" && Number.isFinite(tolerance) && tolerance >= 0)) return fail("tolerance must be a finite length of 0 or more (0: tight)");
        const allowOpen = p["allow_open"] === true;
        const staysSurface = p["stays_surface"] === true;
        // Sewn into the first body, which keeps its name and maker; a name makes the result a body of the step's own.
        const name = typeof p["name"] === "string" ? p["name"] : undefined;
        if (name !== undefined && ctx.bodies.has(name)) return fail(`body name ${name} is already used by step ${ctx.bodies.get(name)!.step}`);
        const first = parts[0]!;
        const key = hash([step.stepId, tolerance, allowOpen, staysSurface, name ?? null, parts.map((b) => [b.maker, ctx.stepHash.get(b.step) ?? ""])]);
        return this.buildBodies(step, ctx, key, parts.map((b) => b.name), () => {
          // Each body's faces keep their roles qualified by its maker, as a boolean's operands' (roled): two surfaces of
          // one sketch both have a `side:l1`.
          const made = this.kernel.take({ op: "stitch", parts: parts.map((b) => { const n = named(b); return { body: n.body, topology: qualifiedTopology(ctx, b.maker, n.topology) }; }), tolerance, countSeams: false, staysSurface });
          const resultName = name ?? first.name;
          return {
            changes: [{ name: resultName, maker: name !== undefined ? step.stepId : first.maker, body: made.body, topology: made.topology }, ...parts.filter((b) => name !== undefined || b !== first).map((b) => ({ name: b.name, maker: b.maker, body: null }))],
            primary: resultName,
            // Upstream's warning for a sheet left open; allow_open says it is meant.
            ...(made.open > 0 && !allowOpen ? { warning: `Stitch result \`${resultName}\` remains open (boundary edges: ${made.open}).` } : {}),
          };
        });
      }
      case "surface.unstitch":
      case "surface.reverse_normal":
      case "surface.fair": {
        const body = bodyOf(step.decided?.["body"], p["body"], "body");
        if ("result" in body) return body;
        const refs = p["faces"] === undefined ? undefined : parseFaceRefs(p["faces"]);
        if (refs === null) return fail("faces must be a list of {step, role} references");
        const picked = this.surfaceFaces(step, folded, ctx, body, refs);
        if ("retracted" in picked) {
          ctx.onPath.delete(step.stepId);
          return stepRetracted(base);
        }
        if ("result" in picked) return picked;
        const shape = [step.stepId, picked.faces, body.maker, ctx.stepHash.get(body.step) ?? ""];
        if (step.command === "surface.fair") {
          const strength = p["strength"] ?? 1, iterations = p["iterations"] ?? 1, keepEdges = p["keep_edges"] ?? true, tolerance = p["tolerance"];
          if (!(typeof strength === "number" && typeof iterations === "number" && typeof keepEdges === "boolean" && typeof tolerance === "number")) return fail("strength, iterations, keep_edges and tolerance must be numbers and a boolean");
          const options = { strength, iterations, keepEdges, tolerance };
          const count = picked.faces === "all" ? named(body).topology.faces.length : picked.faces.length;
          return this.buildBodies(step, ctx, hash([...shape, strength, iterations, keepEdges, tolerance]), [body.name], () => {
            const made = this.kernel.take({ op: "fairFaces", source: named(body), faces: picked.faces, options });
            const r = made.report;
            return {
              changes: [{ name: body.name, maker: body.maker, body: made.body, topology: made.topology }],
              primary: body.name,
              // Upstream's warning: how far the run went.
              warning: `faired ${count} face(s): energy ${r.energyBefore.toFixed(6)} → ${r.energyAfter.toFixed(6)} in ${r.steps} step(s), control points moved up to ${r.movement.toFixed(4)} mm`,
            };
          });
        }
        if (step.command === "surface.reverse_normal") {
          // Upstream: a solid's faces face out; turning one over would turn the solid inside out.
          if (!this.isSurface(body.body)) return fail("a solid's faces face out: unstitch it into surfaces first");
          return this.buildBody(step, ctx, hash(shape), body.name, body.maker, () => this.kernel.take({ op: "reverseFaces", source: named(body), faces: picked.faces }));
        }
        // The faces taken out go to a new body, a sheet per face (upstream makes a body per face; owner decision
        // 2026-12-20: one body per step, its pieces inside); the faces left stay under the body's name, and a body with
        // none left is gone, as upstream's.
        const name = newName();
        if (typeof name !== "string") return name;
        return this.buildBodies(step, ctx, hash([...shape, name]), [body.name], () => {
          const made = this.kernel.take({ op: "unstitch", source: named(body), faces: picked.faces });
          return {
            changes: [{ name, maker: step.stepId, body: made.taken.body, topology: made.taken.topology }, made.rest ? { name: body.name, maker: body.maker, body: made.rest.body, topology: made.rest.topology } : { name: body.name, maker: body.maker, body: null }],
            primary: name,
          };
        });
      }
      case "surface.offset": {
        const refs = parseFaceRefs(p["faces"]);
        if (!refs) return fail("faces must be a non-empty list of {step, role} references");
        const distance = p["distance"];
        if (!(typeof distance === "number" && Number.isFinite(distance) && Math.abs(distance) <= MODEL_RANGE_MM)) return fail(`distance must be a finite length within ${MODEL_RANGE_MM} mm either way`);
        const tolerance = p["tolerance"] ?? OFFSET_TOLERANCE;
        if (!(typeof tolerance === "number" && Number.isFinite(tolerance) && tolerance > 0)) return fail("tolerance must be a finite length above 0");
        const chain = p["chain"] === true;
        const solid = p["stays_surface"] === false;
        // The faces' body: the one the first face is on (each other face must be on it too).
        const first = this.locateFace(step, refs[0]!, folded, ctx);
        if ("retracted" in first) {
          ctx.onPath.delete(step.stepId);
          return stepRetracted(base);
        }
        if ("result" in first) return first;
        const body = bodyOf(first.part.maker, first.part.name, "faces");
        if ("result" in body) return body;
        const picked = this.surfaceFaces(step, folded, ctx, body, refs);
        if ("retracted" in picked) {
          ctx.onPath.delete(step.stepId);
          return stepRetracted(base);
        }
        if ("result" in picked) return picked;
        const name = newName();
        if (typeof name !== "string") return name;
        const key = hash([step.stepId, picked.faces, distance, tolerance, chain, solid, name, body.maker, ctx.stepHash.get(body.step) ?? ""]);
        return this.buildBody(step, ctx, key, name, step.stepId, () => this.kernel.take({ op: "offsetFaces", source: named(body), faces: picked.faces as number[], distance, tolerance, chain, solid }));
      }
      case "surface.patch": {
        const crown = p["crown"] ?? 0;
        if (!(typeof crown === "number" && Number.isFinite(crown) && crown >= CROWN_MIN && crown <= CROWN_MAX)) return fail(`crown must be a number from ${CROWN_MIN} to ${CROWN_MAX}`);
        if (p["edges"] === undefined) {
          // Planar patches of a sketch's regions (upstream Patch on a sketch): every profile unless it picks some.
          if (p["continuity"] !== undefined || p["points"] !== undefined) return fail("`continuity` and `points` are for a patch on a loop of edges");
          const target = ctx.sketches.get(String(p["sketch"]));
          if (!target) return ctx.onPath.has(String(p["sketch"])) ? stepSkipped(base, `sketch ${String(p["sketch"])} did not build`) : fail(`sketch ${String(p["sketch"])} is not on the path`);
          if (target.component !== ownComp) return fail(`sketch ${target.stepId} belongs to another component; cross-component references wait for step A2`);
          if (!target.finished) return stepSkipped(base, "sketch is not finished or did not solve");
          const name = newName();
          if (typeof name !== "string") return name;
          const recorded = givenProfiles(step);
          const key = hash([step.stepId, recorded, name, ctx.stepHash.get(target.stepId) ?? ""]);
          return this.buildBody(step, ctx, key, name, step.stepId, () => this.kernel.take({ op: "patchRegions", profiles: this.pickedProfiles(target, recorded), frame: target.frame }));
        }
        const refs = surfaceToolRefs(step)?.refs;
        if (!refs) return fail("edges must be a non-empty list of {step, role} references");
        const continuity = patchContinuity(p["continuity"], refs);
        if (typeof continuity === "string") return fail(continuity);
        const points = patchPoints(p["points"]);
        if (typeof points === "string") return fail(points);
        if (points.length && crown !== 0 && continuity.every((g) => g === "g0")) return fail("with points, crown needs a g1 or higher edge");
        const sources: ResolvedBody[] = [];
        const edges: { at: Vec3; continuity: (typeof continuity)[number] }[] = [];
        for (const [i, ref] of refs.entries()) {
          const located = this.locateEdge(step, ref, folded, ctx);
          if ("retracted" in located) {
            ctx.onPath.delete(step.stepId);
            return stepRetracted(base);
          }
          if ("result" in located) return located;
          const { edge, part } = located;
          const b = bodyOf(part.maker, part.name, `edge ${edge.role}`);
          if ("result" in b) return b;
          if (!sources.some((x) => x.maker === b.maker)) sources.push(b);
          edges.push({ at: edge.midpoint, continuity: continuity[i]! });
        }
        const name = newName();
        if (typeof name !== "string") return name;
        const key = hash([step.stepId, edges, points, crown, name, sources.map((b) => [b.maker, ctx.stepHash.get(b.step) ?? ""])]);
        return this.buildBody(step, ctx, key, name, step.stepId, () => this.kernel.take({ op: "patchEdges", sources: sources.map(named), edges, points, crown }));
      }
      case "surface.trim": {
        const body = bodyOf(step.decided?.["body"], p["body"], "body");
        if ("result" in body) return body;
        if (!this.isSurface(body.body)) return fail(`Trim cuts surface bodies, and ${body.name} is a solid: unstitch it into surfaces first`);
        const keep = keepPoints(p["keep"]);
        if (!keep) return fail("keep must be [x, y, z] or a list of points");
        const keepOf = (pts: Vec3[]): TrimKeep => (pts.length === 1 ? { side: pts[0]! } : { regions: pts });
        // A cut by a surface: the other's one face's surface extended, else its whole sheet as it is (upstream).
        const cutWith = (b: ResolvedBody): TrimTool => (named(b).topology.faces.length === 1 ? { kind: "surface", body: b.body, face: 0 } : { kind: "sheet", body: b.body });
        if (p["with"] !== undefined && p["with"] !== null) {
          const other = bodyOf(step.decided?.["with"], p["with"], "with");
          if ("result" in other) return other;
          if (other.maker === body.maker) return fail("`with` must be another surface body");
          if (!this.isSurface(other.body)) return fail(`a mutual trim cuts two surface bodies, and ${other.name} is a solid`);
          const keepWith = keepPoints(p["keep_with"]);
          if (!keepWith) return fail("keep_with must be [x, y, z] or a list of points");
          const stitch = p["stitch"] === true;
          const key = hash([step.stepId, keep, keepWith, stitch, [body, other].map((b) => [b.maker, ctx.stepHash.get(b.step) ?? ""])]);
          return this.buildBodies(step, ctx, key, [body.name, other.name], () => {
            const a = this.kernel.take({ op: "trim", source: named(body), tool: cutWith(other), keep: keepOf(keep) });
            const b = this.kernel.take({ op: "trim", source: named(other), tool: cutWith(body), keep: keepOf(keepWith) });
            // Each piece's roles qualified by its body's maker, as a stitch's are: two sheets of the same shape (two walls)
            // would otherwise both hold side:l1 and trim:side:l1, and a pick of the second would edit the first.
            if (!stitch) return { changes: [{ name: body.name, maker: body.maker, body: a.body, topology: qualifiedTopology(ctx, body.maker, a.topology) }, { name: other.name, maker: other.maker, body: b.body, topology: qualifiedTopology(ctx, other.maker, b.topology) }], primary: body.name };
            // Sewn into the body, `with` gone into it (upstream: refused where the pieces share no edge).
            const pieces = [{ body: a.body, topology: qualifiedTopology(ctx, body.maker, a.topology) }, { body: b.body, topology: qualifiedTopology(ctx, other.maker, b.topology) }];
            const sewn = this.kernel.take({ op: "stitch", parts: pieces, tolerance: 0, staysSurface: false, countSeams: true });
            if (!sewn.seams) throw new KernelFailure("trim", `the kept pieces of ${body.name} and ${other.name} don't meet along an edge: they can't be stitched`, "mutual trim");
            return { changes: [{ name: body.name, maker: body.maker, body: sewn.body, topology: sewn.topology }, { name: other.name, maker: other.maker, body: null }], primary: body.name };
          });
        }
        let tool: TrimTool;
        let toolKey: unknown;
        let picked = false;
        if (p["plane"] !== undefined) {
          const plane = cuttingPlane(p["plane"]);
          if (!plane) return fail("plane must be XY, XZ, YZ or {origin, normal}");
          tool = { kind: "plane", ...plane };
          toolKey = plane;
        } else if (p["tool"] !== undefined) {
          const t = trimTool(p["tool"]);
          if (!t) return fail("tool must be {body} or a face {step, role}");
          if ("body" in t) {
            const cutter = bodyOf(step.decided?.["tool"], t.body, "tool");
            if ("result" in cutter) return cutter;
            if (cutter.maker === body.maker) return fail("the cutting body must be another body");
            // By a body that closes, one point keeps its side and a list, of one point too, the pieces it picks.
            tool = { kind: "sheet", body: cutter.body, sides: true };
            picked = Array.isArray((p["keep"] as unknown[])[0]);
            toolKey = [cutter.maker, ctx.stepHash.get(cutter.step) ?? "", picked];
          } else {
            const face = this.faceOnBody(step, folded, ctx, t.face, bodyOf);
            if ("retracted" in face) {
              ctx.onPath.delete(step.stepId);
              return stepRetracted(base);
            }
            if ("result" in face) return face;
            tool = { kind: "surface", body: face.body.body, face: face.index };
            toolKey = [face.body.maker, face.index, ctx.stepHash.get(face.body.step) ?? ""];
          }
        } else {
          const c = p["curves"] as { sketch?: unknown; curves?: unknown; direction?: unknown } | undefined;
          if (!c || typeof c.sketch !== "string") return fail("give `plane`, `tool`, `curves` or `with`");
          const target = ctx.sketches.get(c.sketch);
          if (!target) return ctx.onPath.has(c.sketch) ? stepSkipped(base, `sketch ${c.sketch} did not build`) : fail(`sketch ${c.sketch} is not on the path`);
          if (target.component !== ownComp) return fail(`sketch ${target.stepId} belongs to another component; cross-component references wait for step A2`);
          if (!target.finished) return stepSkipped(base, "sketch is not finished or did not solve");
          const ids = Array.isArray(c.curves) ? c.curves.map(String) : featureCurves(target.model).map((k) => k.id);
          const gone = ids.find((id) => !target.model.curves.some((k) => k.id === id && !k.construction));
          if (gone !== undefined) return fail(`curve ${gone} is not in the sketch any more, or is construction geometry now`);
          if (!ids.length) return fail(`sketch ${target.stepId} has no curves to trim with`);
          const along = Array.isArray(c.direction) ? (c.direction as unknown as Vec3) : target.frame.normal;
          let chains: ReturnType<typeof curveChains>;
          try {
            chains = curveChains(target.model, ids);
          } catch (e) {
            return fail(errorText(e));
          }
          tool = { kind: "curves", chains, frame: target.frame, along };
          toolKey = [ids, along, ctx.stepHash.get(target.stepId) ?? ""];
        }
        const key = hash([step.stepId, keep, toolKey, body.maker, ctx.stepHash.get(body.step) ?? ""]);
        return this.buildBody(step, ctx, key, body.name, body.maker, () => this.kernel.take({ op: "trim", source: named(body), tool, keep: picked ? { regions: keep } : keepOf(keep) }));
      }
      case "surface.untrim": {
        const faceRef = parseFaceRef(p["face"]);
        if (!faceRef) return fail("face must be a face {step, role}");
        const face = this.faceOnBody(step, folded, ctx, faceRef, bodyOf);
        if ("retracted" in face) {
          ctx.onPath.delete(step.stepId);
          return stepRetracted(base);
        }
        if ("result" in face) return face;
        let holes: Vec3[] | "all" = "all";
        if (p["holes"] !== undefined && p["holes"] !== "all") {
          const refs = parseEdgeRefs(p["holes"]);
          if (!refs) return fail("holes must be \"all\" or a list of edges {step, role}");
          holes = [];
          for (const ref of refs) {
            const e = this.edgeOnBody(step, folded, ctx, ref, bodyOf);
            if ("retracted" in e) {
              ctx.onPath.delete(step.stepId);
              return stepRetracted(base);
            }
            if ("result" in e) return e;
            if (e.body.maker !== face.body.maker) return fail(`edge ${e.role} is on body ${e.body.name}, not on the face's body ${face.body.name}`);
            holes.push(e.at);
          }
        }
        const outer = p["outer"] === true;
        const inPlace = p["in_place"] === true;
        const shape = [step.stepId, face.index, holes, outer, inPlace, face.body.maker, ctx.stepHash.get(face.body.step) ?? ""];
        if (inPlace) {
          if (!this.isSurface(face.body.body)) return fail(`a solid's face is copied out (${face.body.name} is a solid): in_place untrims a surface body's face`);
          return this.buildBody(step, ctx, hash(shape), face.body.name, face.body.maker, () => this.kernel.take({ op: "untrim", source: named(face.body), face: face.index, holes, outer, inPlace: true }));
        }
        const name = newName();
        if (typeof name !== "string") return name;
        return this.buildBody(step, ctx, hash([...shape, name]), name, step.stepId, () => this.kernel.take({ op: "untrim", source: named(face.body), face: face.index, holes, outer, inPlace: false }));
      }
      case "surface.extend": {
        const refs = parseEdgeRefs(p["edges"]);
        if (!refs) return fail("edges must be a non-empty list of {step, role} references");
        const at: Vec3[] = [];
        let body: ResolvedBody | null = null;
        for (const ref of refs) {
          const e = this.edgeOnBody(step, folded, ctx, ref, bodyOf);
          if ("retracted" in e) {
            ctx.onPath.delete(step.stepId);
            return stepRetracted(base);
          }
          if ("result" in e) return e;
          if (body && e.body.maker !== body.maker) return fail(`edge ${e.role} is on body ${e.body.name}, not ${body.name}: the edges must be on one body`);
          body = e.body;
          at.push(e.at);
        }
        const b = body!;
        if (!this.isSurface(b.body)) return fail(`a solid has no open edge to extend (${b.name} is a solid): Extend grows a surface body`);
        const mode = (p["mode"] ?? "natural") as ExtendMode;
        const angle = typeof p["angle"] === "number" ? (p["angle"] * Math.PI) / 180 : 0;
        const options = { angle, neighbours: p["neighbours"] !== false, solid: p["stays_surface"] === false };
        let limit: ExtendLimit;
        let limitKey: unknown;
        if (p["up_to"] === undefined) {
          const d = p["distance"];
          if (!(typeof d === "number" && Number.isFinite(d) && d > 0)) return fail("distance must be a positive length (or give up_to)");
          limit = { distance: d };
          limitKey = d;
        } else {
          const target = extendUpTo(p["up_to"]);
          if (!target) return fail("up_to must be a plane, {body}, a face {step, role} or \"bounds\"");
          if ("bounds" in target) (limit = { bounds: true }), (limitKey = "bounds");
          else if ("plane" in target) (limit = { upTo: { kind: "plane", ...target.plane } }), (limitKey = target.plane);
          else if ("body" in target) {
            const stop = bodyOf(step.decided?.["up_to"], target.body, "up_to");
            if ("result" in stop) return stop;
            if (stop.maker === b.maker) return fail("a surface can't extend up to itself");
            limit = { upTo: { kind: "sheet", body: stop.body } };
            limitKey = [stop.maker, ctx.stepHash.get(stop.step) ?? ""];
          } else {
            const face = this.faceOnBody(step, folded, ctx, target.face, bodyOf);
            if ("retracted" in face) {
              ctx.onPath.delete(step.stepId);
              return stepRetracted(base);
            }
            if ("result" in face) return face;
            limit = { upTo: { kind: "surface", body: face.body.body, face: face.index } };
            limitKey = [face.body.maker, face.index, ctx.stepHash.get(face.body.step) ?? ""];
          }
        }
        const key = hash([step.stepId, at, mode, options, limitKey, b.maker, ctx.stepHash.get(b.step) ?? ""]);
        return this.buildBodies(step, ctx, key, [b.name], () => {
          const { body, topology, meets } = this.kernel.take({ op: "extend", source: named(b), edges: at, mode, limit, options });
          const made: Outcome = { changes: [{ name: b.name, maker: b.maker, body, topology }], primary: b.name };
          // Refused as it lands; where an earlier step's edit brings it there later, it keeps its body with a warning.
          return meets === "own" ? refusedAsItLands(made, EXTENSION_MEETS.own) : meets ? { ...made, warning: EXTENSION_MEETS[meets] } : made;
        });
      }
      case "surface.ruled": {
        const refs = parseEdgeRefs(p["edges"]);
        if (!refs) return fail("edges must be a non-empty list of {step, role} references");
        const picked = this.edgesOnOneBody(step, folded, ctx, refs, bodyOf);
        if ("retracted" in picked) {
          ctx.onPath.delete(step.stepId);
          return stepRetracted(base);
        }
        if ("result" in picked) return picked;
        const b = picked.body;
        const distance = p["distance"];
        if (!(typeof distance === "number" && Number.isFinite(distance) && distance > 0)) return fail("distance must be a positive length");
        const mode = ruledMode(p);
        if (typeof mode === "string") return fail(mode);
        let face: number | null = null;
        if (p["face"] !== undefined) {
          const ref = parseFaceRef(p["face"]);
          if (!ref) return fail("face must be a face {step, role}");
          const f = this.faceOnBody(step, folded, ctx, ref, bodyOf);
          if ("retracted" in f) {
            ctx.onPath.delete(step.stepId);
            return stepRetracted(base);
          }
          if ("result" in f) return f;
          if (f.body.maker !== b.maker) return fail(`face ${ref.role ?? ref.index} is on body ${f.body.name}, not on the edges' body ${b.name}`);
          face = f.index;
        }
        const name = newName();
        if (typeof name !== "string") return name;
        const options = { distance, mode, face, flip: p["flip"] === true, solid: p["stays_surface"] === false };
        const key = hash([step.stepId, picked.at, options, name, b.maker, ctx.stepHash.get(b.step) ?? ""]);
        return this.buildBody(step, ctx, key, name, step.stepId, () => this.kernel.take({ op: "ruled", source: named(b), edges: picked.at, options }));
      }
      case "surface.match": {
        const body = bodyOf(step.decided?.["body"], p["body"], "body");
        if ("result" in body) return body;
        const target = bodyOf(step.decided?.["target"], p["target"], "target");
        if ("result" in target) return target;
        if (body.maker === target.maker) return fail("target must be another body than body");
        // Upstream: a match rebuilds a surface body.
        if (!this.isSurface(body.body)) return fail("match rebuilds a surface body: this one is closed");
        // The op records the order; a log without one reads g1, the default it records (g2 the kernel refuses).
        const order = p["order"] ?? "g1";
        if (order !== "g1" && order !== "g2") return fail("order must be g1 or g2");
        const faceRefs = p["faces"] === undefined ? undefined : parseFaceRefs(p["faces"]);
        if (faceRefs === null) return fail("faces must be a list of {step, role} references");
        const picked = this.surfaceFaces(step, folded, ctx, body, faceRefs);
        if ("retracted" in picked) {
          ctx.onPath.delete(step.stepId);
          return stepRetracted(base);
        }
        if ("result" in picked) return picked;
        // Upstream: without picks, the body's first face.
        const faces = picked.faces === "all" ? [0] : [...new Set(picked.faces)];
        if (faces.length !== 1) return fail("the faces name different faces: match one face");
        const edgeRefs = parseEdgeRefs(p["edges"]);
        if (!edgeRefs) return fail("edges must be a non-empty list of {step, role} references");
        const chain = this.edgesOnOneBody(step, folded, ctx, edgeRefs, bodyOf);
        if ("retracted" in chain) {
          ctx.onPath.delete(step.stepId);
          return stepRetracted(base);
        }
        if ("result" in chain) return chain;
        if (chain.body.maker !== target.maker) return fail(`edges must be edges of the target ${target.name}`);
        const keeps = p["keep_other_faces"] ?? true;
        if (typeof keeps !== "boolean") return fail("keep_other_faces must be true or false");
        const key = hash([step.stepId, faces, chain.at, order, keeps, [body, target].map((b) => [b.maker, ctx.stepHash.get(b.step) ?? ""])]);
        return this.buildBodies(step, ctx, key, [body.name], () => {
          const made = matchInSheet(this.kernel, named(body), faces[0]!, named(target), chain.at, order, keeps);
          const lost = named(body).topology.faces.length - 1;
          const said = keeps ? (made.notes.length ? `Match on \`${body.name}\`: ${made.notes.join("; ")}.` : null) : lost > 0 ? `Match keeps only the face it rebuilds: \`${body.name}\` loses its other faces (${lost}).` : null;
          return {
            changes: [{ name: body.name, maker: body.maker, body: made.body, topology: made.topology }],
            primary: body.name,
            ...(said ? { warning: said } : {}),
          };
        });
      }
      case "surface.blend": {
        const sides: { body: ResolvedBody; at: Vec3[] }[] = [];
        for (const k of ["from", "to"]) {
          const refs = parseEdgeRefs(p[k]);
          if (!refs) return fail(`${k} must be a non-empty list of {step, role} references`);
          const picked = this.edgesOnOneBody(step, folded, ctx, refs, bodyOf);
          if ("retracted" in picked) {
            ctx.onPath.delete(step.stepId);
            return stepRetracted(base);
          }
          if ("result" in picked) return picked;
          sides.push(picked);
        }
        const [a, b] = sides as [(typeof sides)[number], (typeof sides)[number]];
        if (a.body.maker === b.body.maker) return fail("a blend spans two bodies: `to` names edges of `from`'s body");
        const continuity = blendContinuity(p["continuity"]);
        if (typeof continuity === "string") return fail(`continuity must be ${continuity}`);
        const seams = blendSeams(p["seam"]);
        if (!seams) return fail("seam must be [[x, y, z] | null, [x, y, z] | null]");
        const name = newName();
        if (typeof name !== "string") return name;
        const stitch = p["stitch"] === true;
        const side = (s: (typeof sides)[number], k: 0 | 1) => ({ source: named(s.body), edges: s.at, continuity: continuity[k], seam: seams[k] });
        const key = hash([step.stepId, a.at, b.at, continuity, seams, stitch, name, [a, b].map((s) => [s.body.maker, ctx.stepHash.get(s.body.step) ?? ""])]);
        if (!stitch) return this.buildBody(step, ctx, key, name, step.stepId, () => this.kernel.take({ op: "blend", from: side(a, 0), to: side(b, 1) }));
        const solid = [a, b].find((s) => !this.isSurface(s.body.body));
        if (solid) return fail(`not supported yet: stitching a blend onto a solid (${solid.body.name}: its edges already join two faces); stitch blends between surface bodies`);
        // Sewn onto both bodies into one body of the step's own, both gone (upstream: refused where nothing is sewn).
        return this.buildBodies(step, ctx, key, [a.body.name, b.body.name], () => {
          const made = this.kernel.take({ op: "blend", from: side(a, 0), to: side(b, 1) });
          const parts = [{ body: made.body, topology: qualifiedTopology(ctx, step.stepId, made.topology) }, ...[a, b].map((s) => { const n = named(s.body); return { body: n.body, topology: qualifiedTopology(ctx, s.body.maker, n.topology) }; })];
          const before = parts.reduce((m, x) => m + this.kernel.take({ op: "openEdges", body: x.body }), 0);
          const sewn = this.kernel.take({ op: "stitch", parts, tolerance: 0, staysSurface: false, countSeams: false });
          if (sewn.open >= before) throw new KernelFailure("blend", `the blend meets neither ${a.body.name} nor ${b.body.name} along an edge to stitch`, "stitch");
          return { changes: [{ name, maker: step.stepId, body: sewn.body, topology: sewn.topology }, { name: a.body.name, maker: a.body.maker, body: null }, { name: b.body.name, maker: b.body.maker, body: null }], primary: name };
        });
      }
      case "surface.boundary": {
        const sketchOf = (id: unknown): SketchState | { result: StepResult } => {
          const target = ctx.sketches.get(String(id));
          if (!target) return ctx.onPath.has(String(id)) ? stepSkipped(base, `sketch ${String(id)} did not build`) : fail(`sketch ${String(id)} is not on the path`);
          if (target.component !== ownComp) return fail(`sketch ${target.stepId} belongs to another component; cross-component references wait for step A2`);
          if (!target.finished) return stepSkipped(base, "sketch is not finished or did not solve");
          return target;
        };
        const chainOf = (target: SketchState, ids: readonly string[], what: string): SegmentChain | string => {
          const gone = ids.find((id) => !target.model.curves.some((k) => k.id === id && !k.construction));
          if (gone !== undefined) return `curve ${gone} is not in sketch ${target.stepId} any more, or is construction geometry now`;
          try {
            const chains = curveChains(target.model, ids);
            return chains.length === 1 ? chains[0]! : `${what}: the curves must meet end to end in one chain (they make ${chains.length})`;
          } catch (e) {
            return `${what}: ${errorText(e)}`;
          }
        };
        const name = newName();
        if (typeof name !== "string") return name;
        if (p["u"] === undefined) {
          const target = sketchOf(p["sketch"]);
          if ("result" in target) return target;
          const curves = Array.isArray(p["curves"]) ? (p["curves"] as string[]) : [];
          const continuity = boundaryContinuity(p["continuity"], curves.length);
          if (typeof continuity === "string") return fail(`continuity must be ${continuity}`);
          const sides: { chain: SegmentChain; label: string; continuity: PatchContinuity }[] = [];
          for (const [i, id] of curves.entries()) {
            const chain = chainOf(target, [id], `curve ${id}`);
            if (typeof chain === "string") return fail(chain);
            // g3 holds on the flat patch exactly; a crown with g3 is refused before it lands.
            const g = continuity[i]!;
            sides.push({ chain, label: id, continuity: g === "g3" ? "g2" : g });
          }
          const crown = typeof p["crown"] === "number" ? p["crown"] : 0;
          const key = hash([step.stepId, curves, continuity, crown, name, ctx.stepHash.get(target.stepId) ?? ""]);
          return this.buildBody(step, ctx, key, name, step.stepId, () => this.kernel.take({ op: "boundaryLoop", frame: target.frame, sides, crown }));
        }
        const read = (k: "u" | "v"): NetworkCurve[] | { result: StepResult } => {
          if (p[k] === undefined) return [];
          const entries = networkEntries(p[k], k);
          if (typeof entries === "string") return fail(`${k} must be ${entries}`);
          const out: NetworkCurve[] = [];
          for (const [i, e] of entries.entries()) {
            const label = `${k}${i + 1}`;
            if ("point" in e) {
              out.push({ point: e.point, label });
              continue;
            }
            const target = sketchOf(e.sketch ?? p["sketch"]);
            if ("result" in target) return target;
            const chain = chainOf(target, e.curves, label);
            if (typeof chain === "string") return fail(chain);
            out.push({ frame: target.frame, chain, label });
          }
          return out;
        };
        const u = read("u");
        if ("result" in u) return u;
        const v = read("v");
        if ("result" in v) return v;
        const sketches = [...new Set([...(typeof p["sketch"] === "string" ? [p["sketch"]] : []), ...extraSketches(step.command, p)])];
        const key = hash([step.stepId, p["u"], p["v"] ?? null, name, sketches.map((id) => ctx.stepHash.get(id) ?? "")]);
        return this.buildBodies(step, ctx, key, [name], () => {
          const { off, body, topology } = this.kernel.take({ op: "boundaryNetwork", u, v });
          return { changes: [{ name, maker: step.stepId, body, topology }], primary: name, ...(off ? { warning: off, landRefusal: off } : {}) };
        });
      }
      case "surface.fillet":
      case "surface.chamfer": {
        const sides: { body: ResolvedBody; keep: Vec3 }[] = [];
        for (const k of ["a", "b"] as const) {
          const side = cornerSide(p[k]);
          if (!side) return fail(`${k} must be {body, point}`);
          const body = bodyOf(step.decided?.[k], side.body, k);
          if ("result" in body) return body;
          sides.push({ body, keep: side.point });
        }
        const [a, b] = sides as [(typeof sides)[number], (typeof sides)[number]];
        if (a.body.maker === b.body.maker) return fail("a and b must be two different bodies");
        const solid = sides.map((s) => !this.isSurface(s.body.body));
        if (solid[0] && solid[1]) return fail(`${a.body.name} and ${b.body.name} are both solids: one of them must be a surface`);
        const trim = (p["trim"] ?? "both") as CornerTrim;
        if (!(CORNER_TRIMS as readonly unknown[]).includes(trim)) return fail("trim must be both, first or none");
        const num = (k: string) => (typeof p[k] === "number" ? (p[k] as number) : null);
        const shape: CornerShape =
          step.command === "surface.fillet"
            ? { kind: "fillet", radius: num("radius") ?? NaN }
            : { kind: "chamfer", distance: num("distance") ?? NaN, distance2: num("distance2"), angle: num("angle") === null ? null : (num("angle")! * Math.PI) / 180, flip: p["flip"] === true };
        const side = (s: (typeof sides)[number]): CornerSide => {
          const n = named(s.body);
          return { source: { body: n.body, topology: qualifiedTopology(ctx, s.body.maker, n.topology) }, name: s.body.name, keep: s.keep };
        };
        const name = trim === "none" ? newName() : null;
        if (name !== null && typeof name !== "string") return name;
        const key = hash([step.stepId, shape, trim, name, sides.map((s) => [s.keep, s.body.maker, ctx.stepHash.get(s.body.step) ?? ""])]);
        if (name !== null) return this.buildBody(step, ctx, key, name, step.stepId, () => this.kernel.take({ op: "surfaceCorner", a: side(a), b: side(b), shape, trim }));
        // Both: sewn into a, b gone; first, or beside a solid: the surface cut back under its own name.
        const kept = solid[0] ? b : a;
        const gone = !solid[0] && !solid[1] && trim === "both" ? [b] : [];
        return this.buildBodies(step, ctx, key, [kept.body.name, ...gone.map((g) => g.body.name)], () => {
          const made = this.kernel.take({ op: "surfaceCorner", a: side(a), b: side(b), shape, trim });
          return { changes: [{ name: kept.body.name, maker: kept.body.maker, body: made.body, topology: made.topology }, ...gone.map((g) => ({ name: g.body.name, maker: g.body.maker, body: null }))], primary: kept.body.name };
        });
      }
      default:
        return fail(`no evaluator for ${step.command}`);
    }
  }

  /**
   * solid.revolve and surface.revolve (docs/plans/2026-12-07-surfaces.md, slice T3; upstream features.rs revolve and
   * surface.rs surface_revolve at b01cd951): a sketch's profiles, or its curves, turned about an axis in the sketch's
   * plane. The axis and the To object are read again on every replay from what they name (a line of this sketch or of
   * another, a world axis or line, a model edge or cylinder face, a flat face), so the revolve follows them; the memo keys
   * on what they read. A solid revolve joins, cuts or intersects as an extrude does.
   */
  private revolveStep(step: FoldedStep, folded: Folded, ctx: Ctx, ownComp: string, noSketch: () => { result: StepResult }): { result: StepResult } {
    const p = step.params;
    const base = { stepId: step.stepId, command: step.command };
    const fail = (error: string) => stepFailed(base, error);
    const target = ctx.sketches.get(String(p["sketch"]));
    if (!target) return noSketch();
    if (target.component !== ownComp) return fail(`sketch ${target.stepId} belongs to another component; cross-component references wait for step A2`);
    if (!target.finished) return stepSkipped(base, "sketch is not finished or did not solve");
    const bad = revolveParamsError(step.command as "solid.revolve" | "surface.revolve", p);
    if (bad) return fail(`${bad[0].slice(1)} must be ${bad[1]}`);
    const axis = this.revolveAxisIn(step, folded, ctx, target, ownComp);
    if ("retracted" in axis) {
      ctx.onPath.delete(step.stepId);
      return stepRetracted(base);
    }
    if ("result" in axis) return axis;
    const span = this.revolveSpanOf(step, folded, ctx);
    if ("retracted" in span) {
      ctx.onPath.delete(step.stepId);
      return stepRetracted(base);
    }
    if ("result" in span) return span;
    if (step.command === "surface.revolve") {
      // As surface.extrude: a Break or Trim of a listed curve after this step lists every piece.
      const listed = Array.isArray(p["curves"]) ? p["curves"].map(String) : [];
      const curves = followSplits(listed, target.model.splits, splitsAfter(step, ctx));
      const failedSheet = (error: string) => followedIn(listed, curves, fail(error));
      const { name, taken } = newBodyName(step, ctx, folded);
      if (taken) return failedSheet(taken);
      const gone = curves.find((id) => !target.model.curves.some((c) => c.id === id && !c.construction));
      if (gone !== undefined) return failedSheet(`curve ${gone} is not in the sketch any more, or is construction geometry now (it turns nothing)`);
      // Upstream sheet_inputs: the profiles picked, and every profile when no curves are.
      const recorded = step.decided?.["profiles"] ?? p["profiles"] ?? (curves.length ? undefined : "all");
      // Upstream's defaults: each face faces as Surface Extrude's would, and a full turn that closes stays a surface body.
      const options = { faced: p["faced"] !== false, solid: p["stays_surface"] === false };
      const key = hash([step.stepId, axis.axis, span.span, options, recorded ?? null, curves, ctx.stepHash.get(target.stepId) ?? ""]);
      return followedIn(listed, curves, this.buildBody(step, ctx, key, name, step.stepId, () => {
        const loops = recorded === undefined ? [] : profileChains(sheetProfiles(target.model, this.profiles(target), recorded, curves.length > 0));
        return this.kernel.take({ op: "revolveSheet", chains: sheetChains(loops, curveChains(target.model, curves)), frame: target.frame, axis: axis.axis, span: span.span, options });
      }));
    }
    const operation = p["operation"] ?? "new";
    if (operation !== "new" && operation !== "join" && operation !== "cut" && operation !== "intersect") return fail(`unknown operation ${JSON.stringify(operation)} (new, join, cut, intersect)`);
    const recorded = givenProfiles(step);
    const scope = operation === "new" ? null : this.boolScope(step, folded, ctx, operation);
    if (scope && "result" in scope) return scope;
    const tool = () => this.kernel.take({ op: "revolveProfiles", profiles: this.pickedProfiles(target, recorded), frame: target.frame, axis: axis.axis, span: span.span });
    const shape = [step.stepId, axis.axis, span.span, recorded, ctx.stepHash.get(target.stepId) ?? ""];
    return this.ownBodyOrApplied(step, folded, ctx, operation, scope, shape, tool);
  }

  /**
   * surface.sweep (docs/plans/2026-12-07-surfaces.md, slice T3; upstream surface.rs surface_sweep at b01cd951): a
   * sketch's curves, or its profiles' boundaries, carried along a chain of another sketch's curves, from the path's end
   * nearest the profile (upstream path_segments_at). The path is read again on every replay (a Break of a path curve
   * lists every piece), so the sweep follows it. solid.sweep is `sweep` (the 3D sketches plan's W9).
   */
  private sweepStep(step: FoldedStep, folded: Folded, ctx: Ctx, ownComp: string, noSketch: () => { result: StepResult }): { result: StepResult } {
    const p = step.params;
    const base = { stepId: step.stepId, command: step.command };
    const fail = (error: string) => stepFailed(base, error);
    const target = ctx.sketches.get(String(p["sketch"]));
    if (!target) return noSketch();
    if (target.component !== ownComp) return fail(`sketch ${target.stepId} belongs to another component; cross-component references wait for step A2`);
    if (!target.finished) return stepSkipped(base, "sketch is not finished or did not solve");
    const bad = sweepParamsError("surface.sweep", p);
    if (bad) return fail(`${bad[0].slice(1)} must be ${bad[1]}`);
    const pathSketch = this.otherSketch(step, ctx, ownComp, String(p["path_sketch"]), "path");
    if ("result" in pathSketch) return pathSketch;
    const pathIds = followSplits((p["path"] as unknown[]).map(String), pathSketch.model.splits, splitsAfter(step, ctx));
    const gone = pathIds.find((id) => !pathSketch.model.curves.some((c) => c.id === id));
    if (gone !== undefined) return fail(`path curve ${gone} is not in sketch ${pathSketch.stepId} any more`);
    const pathChains = curveChains(pathSketch.model, pathIds);
    if (pathChains.length !== 1) return fail(`the path curves must meet end to end in one chain (they make ${pathChains.length})`);
    const options = { orientation: parseSweepOrientation(p["orientation"])!, ...(typeof p["scale"] === "number" ? { scale: p["scale"] } : {}) };
    // Upstream path_segments_at: an open path runs from its end nearest the profile.
    const pathFrom = (start: Vec3): PlanarPath => {
      const chain = pathChains[0]!;
      const a = toWorld(pathSketch.frame, segmentEnds(chain[0]!)[0]), b = toWorld(pathSketch.frame, segmentEnds(chain.at(-1)!)[1]);
      const far = Math.hypot(a[0] - start[0], a[1] - start[1], a[2] - start[2]) > Math.hypot(b[0] - start[0], b[1] - start[1], b[2] - start[2]);
      return { frame: pathSketch.frame, segments: far && Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) > 1e-9 ? [...chain].reverse().map(reversedSegment) : chain };
    };
    const reads = [pathIds, options, ctx.stepHash.get(target.stepId) ?? "", ctx.stepHash.get(pathSketch.stepId) ?? ""];
    // As surface.revolve: a Break or Trim of a listed curve after this step lists every piece.
    const listed = Array.isArray(p["curves"]) ? p["curves"].map(String) : [];
    const curves = followSplits(listed, target.model.splits, splitsAfter(step, ctx));
    const failedSheet = (error: string) => followedIn(listed, curves, fail(error));
    const { name, taken } = newBodyName(step, ctx, folded);
    if (taken) return failedSheet(taken);
    const missing = curves.find((id) => !target.model.curves.some((c) => c.id === id && !c.construction));
    if (missing !== undefined) return failedSheet(`curve ${missing} is not in the sketch any more, or is construction geometry now (it sweeps nothing)`);
    const recorded = step.decided?.["profiles"] ?? p["profiles"] ?? (curves.length ? undefined : "all");
    // Upstream's defaults: each wall faces as Surface Extrude's would, and a sweep whose shells close stays a surface.
    const sheet = { faced: true, solid: p["stays_surface"] === false };
    const key = hash([step.stepId, ...reads, sheet, recorded ?? null, curves]);
    return followedIn(listed, curves, this.buildBody(step, ctx, key, name, step.stepId, () => {
      const loops = recorded === undefined ? [] : profileChains(sheetProfiles(target.model, this.profiles(target), recorded, curves.length > 0));
      const chains = sheetChains(loops, curveChains(target.model, curves).map(counterClockwise));
      const along = pathFrom(toWorld(target.frame, chainCentre(chains[0]!)));
      tooTight(along, chains, target.frame, options.orientation);
      return saying(wallWithoutWidth(along, chains, target.frame), () => this.kernel.take({ op: "sweepSheet", chains, frame: target.frame, path: along, options: { ...options, ...sheet } }));
    }));
  }

  /**
   * solid.loft and surface.loft (slice T3; upstream features.rs loft and surface.rs surface_loft at b01cd951): a body
   * through sections in order, each a profile (solid) or one chain of curves (surface) of its sketch, or a sketch point
   * the solid closes at; ruled between two sections, smooth through three or more. Every section's sketch is read
   * again on each replay, so the loft follows their edits. A solid loft joins, cuts or intersects as an extrude does.
   */
  private loftStep(step: FoldedStep, folded: Folded, ctx: Ctx, ownComp: string): { result: StepResult } {
    const p = step.params;
    const base = { stepId: step.stepId, command: step.command };
    const fail = (error: string) => stepFailed(base, error);
    const bad = loftParamsError(step.command as "solid.loft" | "surface.loft", p);
    if (bad) return fail(`${bad[0].slice(1)} must be ${bad[1]}`);
    const sections: { sketch: SketchState; param: LoftSectionParam }[] = [];
    // A section's index and point picks build the regions they named when the step landed (CadOps.loftDecision).
    const recorded = step.decided?.["section_profiles"];
    for (const [i, given] of loftSections(p)!.entries()) {
      const sketch = this.otherSketch(step, ctx, ownComp, given.sketch, "section");
      if ("result" in sketch) return sketch;
      const picks = Array.isArray(recorded) ? recorded[i] : undefined;
      const param = picks && "profiles" in given ? { ...given, profiles: picks } : given;
      sections.push({ sketch, param });
    }
    const reads = [sections.map((s) => [s.param, ctx.stepHash.get(s.sketch.stepId) ?? ""])];
    if (step.command === "surface.loft") {
      const { name, taken } = newBodyName(step, ctx, folded);
      if (taken) return fail(taken);
      const sheet = { faced: p["faced"] !== false, solid: p["stays_surface"] === false };
      return this.buildBody(step, ctx, hash([step.stepId, ...reads, sheet]), name, step.stepId, () =>
        this.kernel.take({ op: "loftSheet", sections: sections.map((s, i) => ({ frame: s.sketch.frame, chain: loftChain(s.sketch.model, this.profiles(s.sketch), s.param, i, sketchNameOf(ctx, folded, s.sketch.stepId)) })), options: sheet }),
      );
    }
    const operation = p["operation"] ?? "new";
    const scope = operation === "new" ? null : this.boolScope(step, folded, ctx, operation as BooleanOperation);
    if (scope && "result" in scope) return scope;
    const tool = () => {
      const { crosses, ...made } = this.kernel.take({ op: "loftProfiles", sections: sections.map(({ sketch, param }, i) => this.loftSection(sketch, param, i)) });
      return { ...made, ...(crosses ? { refused: LOFT_CROSSES } : {}) };
    };
    const shape = [step.stepId, ...reads];
    return this.ownBodyOrApplied(step, folded, ctx, operation as BooleanOperation | "new", scope, shape, tool);
  }

  /** A section of a solid loft as the kernel takes it. */
  private loftSection(sketch: Readonly<SketchState>, param: LoftSectionParam, i: number): LoftSection {
    if ("point" in param) return { point: toWorld(sketch.frame, pointById(sketch.model, param.point).pos) };
    const picked = this.pickedProfiles(sketch, param.profiles ?? NESTED);
    if (picked.length !== 1) throw new RangeError(`section ${i}: sketch ${sketch.stepId} has ${picked.length} profiles: pick one`);
    return { frame: sketch.frame, profile: picked[0]! };
  }

  /** A loft by itself, as its sections make it, before it joins or cuts anything and before later steps (solid.loft.handles):
   *  the sections' outlines in their planes, and the walls through them. `picks`: what the step recorded of its picks. */
  loftAlone(state: Pick<ReplayState, "sketches">, command: "solid.loft" | "surface.loft", params: Record<string, unknown>, picks?: unknown): { readonly sections: readonly LoftOutline[]; readonly body: Body; readonly topology: Topology; readonly crosses: boolean } {
    const given = loftSections(params)!.map((x, i) => {
      const sketch = state.sketches.get(x.sketch), pick = Array.isArray(picks) ? picks[i] : undefined;
      if (!sketch) throw new RangeError(`section ${i}: sketch ${x.sketch} is not in the design`);
      return { sketch, param: pick && "profiles" in x ? { ...x, profiles: pick } : x };
    });
    if (command === "surface.loft") {
      const sections = given.map(({ sketch, param }, i) => ({ frame: sketch.frame, chain: loftChain(sketch.model, this.profiles(sketch), param, i, sketch.stepId) }));
      const made = this.kernel.take({ op: "loftSheet", sections, options: { faced: params["faced"] !== false, solid: false } });
      return { sections: sections.map((x, i) => ({ sketch: given[i]!.sketch.stepId, frame: x.frame, loops: [x.chain] })), body: made.body, topology: made.topology, crosses: false };
    }
    const sections = given.map(({ sketch, param }, i) => this.loftSection(sketch, param, i)), made = this.kernel.take({ op: "loftProfiles", sections });
    return { sections: sections.map((x, i) => ({ sketch: given[i]!.sketch.stepId, ...("point" in x ? { point: x.point } : { frame: x.frame, loops: [x.profile.outer, ...x.profile.holes].map((l) => l.segments) }) })), body: made.body, topology: made.topology, crosses: made.crosses };
  }

  /** A sketch a sweep's path or a loft's section is drawn in: on the path, finished, in the step's component. */
  private otherSketch(step: FoldedStep, ctx: Ctx, ownComp: string, id: string, what: string): SketchState | { result: StepResult } {
    const base = { stepId: step.stepId, command: step.command };
    const s = ctx.sketches.get(id);
    if (!s) return ctx.onPath.has(id) ? stepSkipped(base, `sketch ${id} did not build`) : stepFailed(base, `sketch ${id} of the ${what} is not on the path`);
    if (s.component !== ownComp) return stepFailed(base, `sketch ${id} of the ${what} belongs to another component; cross-component references wait for step A2`);
    if (!s.finished) return stepSkipped(base, `sketch ${id} of the ${what} is not finished or did not solve`);
    return s;
  }

  /** A revolve's axis in its sketch's plane (upstream eval.rs revolve_axis): a line of the sketch, the sketch's x or y, a
   *  world axis through the origin, a line in space, a line of another sketch, a straight or circular edge (through its
   *  centre along its normal), the axis of a cylindrical, cone or torus face or a construction axis. Any but the sketch's own must lie in the sketch's plane. */
  private revolveAxisIn(step: FoldedStep, folded: Folded, ctx: Ctx, target: SketchState, ownComp: string): { axis: PlanarAxis } | { result: StepResult } | { retracted: true } {
    const base = { stepId: step.stepId, command: step.command };
    const fail = (error: string) => stepFailed(base, error);
    const a = parseRevolveAxis(step.params["axis"]);
    if (!a) return fail("axis must be a line of the sketch, x, y, X, Y, Z, {origin, dir}, {sketch, curve}, {edge}, {face} or a construction axis");
    const frame = target.frame;
    const lineOf = (model: SketchModel, curve: string): [Vec2, Vec2] | string => {
      const c = model.curves.find((x) => x.id === curve);
      if (!c) return `unknown sketch line \`${curve}\``;
      if (c.type !== "line") return `\`${curve}\` is not a line`;
      return lineEnds(model, c);
    };
    // upstream line_in_sketch_plane: a world line as a point and direction in the sketch's plane.
    const inPlane = (origin: Vec3, dir: Vec3, words = "the revolve axis does not lie in the sketch plane"): { axis: PlanarAxis } | { result: StepResult } => {
      const len = Math.hypot(...dir);
      if (!(len > 1e-12)) return fail("revolve axis has no direction");
      const d: Vec3 = [dir[0] / len, dir[1] / len, dir[2] / len];
      if (Math.abs(dot(d, frame.normal)) > 1e-9 || Math.abs(heightAbove(frame, origin)) > 1e-6) return fail(words);
      return { axis: { origin: toLocal(frame, origin), direction: [dot(d, frame.xDir), dot(d, frame.yDir)] } };
    };
    switch (a.kind) {
      case "line": {
        const ends = lineOf(target.model, a.curve);
        if (typeof ends === "string") return fail(ends);
        return { axis: { origin: ends[0], direction: [ends[1][0] - ends[0][0], ends[1][1] - ends[0][1]] } };
      }
      case "sketch":
        return { axis: { origin: [0, 0], direction: a.axis === "x" ? [1, 0] : [0, 1] } };
      case "world":
        return inPlane([0, 0, 0], a.axis === "X" ? [1, 0, 0] : a.axis === "Y" ? [0, 1, 0] : [0, 0, 1], `the ${a.axis} axis does not lie in the sketch plane`);
      case "line3":
        return inPlane(a.origin, a.dir);
      case "other": {
        const other = ctx.sketches.get(a.sketch);
        if (!other) return ctx.onPath.has(a.sketch) ? stepSkipped(base, `sketch ${a.sketch} did not build`) : fail(`sketch ${a.sketch} of the axis is not on the path`);
        if (other.component !== ownComp) return fail(`sketch ${a.sketch} of the axis belongs to another component; cross-component references wait for step A2`);
        const ends = lineOf(other.model, a.curve);
        if (typeof ends === "string") return fail(ends);
        const o = toWorld(other.frame, ends[0]);
        const b = toWorld(other.frame, ends[1]);
        return inPlane(o, [b[0] - o[0], b[1] - o[1], b[2] - o[2]]);
      }
      case "edge": {
        const bodyOf = (maker: unknown, name: unknown, what: string): ResolvedBody | { result: StepResult } => {
          const b = this.namedBody(ctx, typeof maker === "string" ? maker : undefined, name, step.stepId);
          if ("error" in b) return fail(`${what}: ${b.error}`);
          if (b.component !== ownComp) return fail(`${what}: body ${b.name} belongs to another component; cross-component references wait for step A2`);
          return b;
        };
        const line = this.modelLine(step, folded, ctx, a, bodyOf);
        return "origin" in line ? inPlane(line.origin, line.dir) : line;
      }
      case "face": {
        const line = this.modelLine(step, folded, ctx, a, () => fail("a face"));
        return "origin" in line ? inPlane(line.origin, line.dir) : line;
      }
      case "axis": {
        const line = this.locateDatum(step, a.ref, "axis", ctx.axes, folded, ctx);
        if (!("origin" in line)) return line;
        if (line.component !== ownComp) return fail(`construction axis ${line.name} belongs to another component; cross-component references wait for step A2`);
        // A revolve turns its own way, by its direction: Reverse direction on its axis leaves it as it was (upstream
        // construction_axis_unreversed_in).
        const back = folded.steps.find((s) => s.stepId === line.stepId)?.params["reverse"] === true ? -1 : 1;
        return inPlane(line.origin, [line.dir[0] * back, line.dir[1] * back, line.dir[2] * back]);
      }
    }
  }

  /** The line a straight edge runs along, a circular edge turns about (through its centre) or a cylindrical face has for
   *  its axis, in the coordinates of the component its body is in: a revolve's axis, a move's `about`. */
  private modelLine(step: FoldedStep, folded: Folded, ctx: Ctx, a: { readonly kind: "edge" | "face"; readonly ref: EntityRef }, bodyOf: (maker: unknown, name: unknown, what: string) => ResolvedBody | { result: StepResult }): { origin: Vec3; dir: Vec3; component: string } | { result: StepResult } | { retracted: true } {
    const fail = (error: string) => stepFailed(step, error);
    if (a.kind === "edge") {
      const edge = this.edgeOnBody(step, folded, ctx, a.ref, bodyOf);
      if ("retracted" in edge || "result" in edge) return edge;
      const curve = edge.kept[0]?.curve;
      if (!curve) return fail(`edge ${edge.role} is no longer on ${edge.body.name}: a later step changed it`);
      if (curve.kind === "line") return { origin: curve.a, dir: sub(curve.b, curve.a), component: edge.body.component };
      if (curve.kind === "circle" || curve.kind === "arc") return { origin: curve.center, dir: curve.normal, component: edge.body.component };
      return fail(`edge ${edge.role} is neither straight nor circular: the axis is a straight edge, a circular edge (through its centre) or the axis of a cylinder, cone or torus`);
    }
    const located = this.locateFace(step, a.ref, folded, ctx);
    if ("retracted" in located || "result" in located) return located;
    const k = this.facesHolding(located.now, located.at);
    const surface = k.length === 1 ? this.reads.take({ op: "faceSurfaces", body: located.now })[k[0]!] : undefined;
    const line = roundAxis(surface);
    return line ? { ...line, component: located.component } : fail(`face ${located.info.role} is not a cylinder, cone or torus`);
  }

  /** Where a revolve runs: its angles (revolveSpan), or To Object: a point, a plane, or a flat face (its plane). */
  private revolveSpanOf(step: FoldedStep, folded: Folded, ctx: Ctx): { span: RevolveSpan } | { result: StepResult } | { retracted: true } {
    const p = step.params;
    if (p["to"] === undefined) return { span: revolveSpan(p) };
    const to = parseRevolveTo(p["to"]);
    if (!to) return stepFailed(step, "to must be a point [x, y, z], a plane or {face: {step, role}}");
    if ("point" in to) return { span: { toPoint: to.point } };
    if ("plane" in to) return { span: { toPlane: to.plane } };
    const located = this.locateFace(step, to.face, folded, ctx);
    if ("retracted" in located || "result" in located) return located;
    if (!located.geometry.plane) return stepFailed(step, `face ${located.info.role} of step ${located.ref.step} is curved: a revolve turns to a flat face, a plane or a point`);
    return { span: { toPlane: located.geometry.plane } };
  }

  /** A face a surface tool names (after resolutions) on the body it is on as that stands at the step: the body and the
   *  face's number on it. */
  /** Edges named by reference, all on one body: the body and each edge's midpoint, in the order named. */
  private edgesOnOneBody(step: FoldedStep, folded: Folded, ctx: Ctx, refs: readonly EntityRef[], bodyOf: (maker: unknown, name: unknown, what: string) => ResolvedBody | { result: StepResult }): { body: ResolvedBody; at: Vec3[] } | { result: StepResult } | { retracted: true } {
    const at: Vec3[] = [];
    let body: ResolvedBody | null = null;
    for (const ref of refs) {
      const e = this.edgeOnBody(step, folded, ctx, ref, bodyOf);
      if ("retracted" in e || "result" in e) return e;
      if (body && e.body.maker !== body.maker) return stepFailed(step, `edge ${e.role} is on body ${e.body.name}, not ${body.name}: the edges must be on one body`);
      body = e.body;
      at.push(e.at);
    }
    return { body: body!, at };
  }

  /** The faces of a body a face's own point lies on: of several in the kernel's reach, the one that holds it, as the rim of
   *  walls so thin beside the body that its neighbours are in reach too. */
  private facesHolding(body: Body, at: Vec3): readonly number[] {
    const near = this.reads.take({ op: "facesAt", body, at });
    const on = near.length > 1 ? this.reads.take({ op: "facesAt", body, at, within: 1e-5 }) : near;
    return on.length === 1 ? on : near;
  }

  /** Whether what stands at the point `at` of face `index` of the solid `was` on the solid `now` faces the other way: the
   *  face is there, but the material on its other side. A sheet has no such side. */
  private turnedOver(was: Body, index: number, now: Body, at: Vec3): boolean {
    if (was === now || isMeshBody(was) || isMeshBody(now)) return false;
    const n = this.reads.take({ op: "faceNormal", body: was, face: index, at }), there = this.facesHolding(now, at).map((k) => this.reads.take({ op: "faceNormal", body: now, face: k, at }));
    if (!n || !there.length || !there.every((m) => m && dot(m, n) < 0)) return false;
    return this.reads.take({ op: "openEdges", body: was }) === 0 && this.reads.take({ op: "openEdges", body: now }) === 0;
  }

  private faceOnBody(step: FoldedStep, folded: Folded, ctx: Ctx, ref: EntityRef, bodyOf: (maker: unknown, name: unknown, what: string) => ResolvedBody | { result: StepResult }): { body: ResolvedBody; index: number } | { result: StepResult } | { retracted: true } {
    const located = this.locateFace(step, ref, folded, ctx);
    if ("retracted" in located || "result" in located) return located;
    const body = bodyOf(located.part.maker, located.part.name, `face ${located.info.role}`);
    if ("result" in body) return body;
    const k = this.facesHolding(body.body, located.at);
    if (k.length !== 1) return stepFailed(step, `face ${located.info.role} of step ${located.ref.step} is not one face of ${body.name} as it stands`);
    return { body, index: k[0]! };
  }

  /** An edge a step names, after the step's resolution, as the step that made it left it: its topology entry and the body
   *  part it is on. Lost, or its step not built, as locateFace has it. */
  private locateEdge(step: FoldedStep, edge: EntityRef, folded: Folded, ctx: Ctx): { retracted: true } | { result: StepResult } | { edge: Topology["edges"][number]; part: StepPart } {
    const resolution = folded.resolutions.get(conflictKey(step.stepId, edge));
    if (resolution && "retract" in resolution) return { retracted: true };
    const ref = resolution && "rebind" in resolution ? resolution.rebind : edge;
    if (!ctx.onPath.has(ref.step)) return stepConflict(step, edge, [], `edge ${ref.role ?? ref.index} of step ${ref.step} is not on the path`);
    const producer = this.builtAt(ctx, ref.step, step.stepId);
    if (!producer) return stepSkipped(step, `producer step ${ref.step} did not build`);
    const found = producer.topology.edges.find((e) => (ref.role !== undefined ? e.role === ref.role : e.index === ref.index));
    if (!found) return stepConflict(step, edge, producer.topology.edges.map((e) => e.role), `edge ${ref.role ?? ref.index} does not exist on step ${ref.step}`);
    return { edge: found, part: partOf(producer, "edges", ref) };
  }

  /** An edge a step names (after resolutions): the body it is on, its midpoint there, and what stands of it (standingEdges).
   *  Its midpoint is the one its step gave it, by which the kernel finds it, unless other edges pass that
   *  point too: then it is the one the edge has now. */
  private edgeOnBody(step: FoldedStep, folded: Folded, ctx: Ctx, ref: EntityRef, bodyOf: (maker: unknown, name: unknown, what: string) => ResolvedBody | { result: StepResult }): { body: ResolvedBody; at: Vec3; role: string; kept: readonly EdgeAt[] } | { result: StepResult } | { retracted: true } {
    const located = this.locateEdge(step, ref, folded, ctx);
    if ("retracted" in located || "result" in located) return located;
    const { edge, part } = located;
    const body = bodyOf(part.maker, part.name, `edge ${edge.role}`);
    if ("result" in body) return body;
    const kept = standingEdges(this.reads, part.body, body.body, edge.midpoint), now = kept[0];
    const others = this.reads.take({ op: "edgesAt", body: body.body, at: edge.midpoint }).length > kept.length;
    if (!now && others) return stepFailed(step, `edge ${edge.role} is no longer on ${body.name}: a later step changed it`);
    return { body, at: now && (others || kept.length > 1) && !middleAt(edge.midpoint)(now) ? now.mid : edge.midpoint, role: edge.role, kept };
  }

  /** The faces of `body` a surface tool names (`refs`, after resolutions), by their number on the body as it stands at
   *  the step; every face when it names none. A face on another body, or one named twice, fails the step. */
  private surfaceFaces(step: FoldedStep, folded: Folded, ctx: Ctx, body: ResolvedBody, refs: readonly EntityRef[] | undefined): { faces: number[] | "all" } | { result: StepResult } | { retracted: true } {
    if (refs === undefined) return { faces: "all" };
    const out: number[] = [];
    for (const ref of refs) {
      const located = this.locateFace(step, ref, folded, ctx);
      if ("retracted" in located || "result" in located) return located;
      const what = `face ${located.info.role} of step ${located.ref.step}`;
      if (located.part.maker !== body.maker) return stepFailed(step, `${what} is on body ${located.part.name}, not ${body.name}: the faces must be on one body`);
      const k = this.facesHolding(body.body, located.at);
      if (k.length !== 1) return stepFailed(step, `${what} is not one face of ${body.name} as it stands`);
      if (out.includes(k[0]!)) return stepFailed(step, `${what} is named twice`);
      out.push(k[0]!);
    }
    return { faces: out };
  }

  /**
   * A sketch edit (sketchops.ts): applied to the open sketch's model, then solved. A step with a recorded decision is
   * applied as recorded; one without is run and decides (an amended one keeping the ids it gave and minting above every id
   * recorded on the path, any other above the ids recorded before it; an edit that mints nothing has no floor), and its
   * decision goes to ReplayState.decided.
   * Memoised on the step, its params, its decision (or the floor it mints above) and the sketch's state before it; a hit
   * restores the solved model. An edit that throws, or a strict one (a constraint or dimension) that over-constrains the
   * sketch, fails and leaves the model as it was, so later edits still apply.
   */
  private sketchEdit(step: FoldedStep, command: SketchStepCommand, folded: Folded, ctx: Ctx, noSketch: () => { result: StepResult }): { result: StepResult } {
    const p = step.params;
    // canvas.to_sketch's trial run (cadops.ts traceCanvas) records what it traced; the step keeps only the decision.
    const traced = command === "canvas.to_sketch" && !step.decided?.["sketch"] ? (step.decided?.["traced"] ?? null) : undefined;
    const base = { stepId: step.stepId, command: step.command };
    const target = ctx.sketches.get(String(p["sketch"]));
    if (!target) return noSketch();
    if (target.closed) return stepFailed(base, `sketch ${target.stepId} is already finished`);
    // Project, Intersect and Include 3D read their references from the design as it stands: what they read keys the memo.
    let read: ReadRefs | undefined;
    if (command !== "canvas.to_sketch" && stepRefs(command, p)) {
      const r = this.readRefs(step, command, target, folded, ctx);
      if ("result" in r) return r;
      read = r.read;
      const early = ctx.readEarly?.get(step.stepId);
      if (early) early.read = read;
    }
    const record = step.decided;
    const decided = record?.["sketch"] as SketchDecision | undefined;
    // The decision an amend replaced, whose ids the re-run keeps: one of another shape (a log written by hand) is ignored.
    const was = decided ? undefined : step.prior?.["sketch"];
    const prior = isSketchDecision(was) ? was : undefined;
    const start = !decided && ctx.trialStart?.stepId === step.stepId ? ctx.trialStart.start : undefined;
    const input = ctx.stepHash.get(target.stepId) ?? "";
    // A step decided on this pass mints above the floor, so the floor is part of its key: the same amend after an undo and a
    // new op must not reuse ids that op has taken since.
    const floor = decided || !mints(command, p) ? undefined : this.floorOf(step, folded, ctx, prior !== undefined || step.amended === true);
    // Break Link records where it left what it freed (link.ts placeFreed); its record keys the run.
    const freedRec = command === "sketch.break_link" && isFreed(record?.["freed"]) ? record["freed"] : undefined;
    const freedIds = command === "sketch.break_link" && !freedRec ? freedBy(target.model, p) : undefined;
    // Freeze Link records the whole geometry of its links, and puts it back on every replay (link.ts placeLinkShapes).
    const held = command === "sketch.freeze_link" ? record?.["shapes"] : undefined, shapesRec = areLinkShapes(held) ? held : undefined;
    const shaping = command === "sketch.freeze_link" && !shapesRec;
    const sources = read ? read.geom.map((g) => (g instanceof Error ? { error: g.message } : g)) : freedRec ? [freedRec] : shapesRec;
    // What a trial traced keys its run as the floor does: the append that records the decision finds the trial's memo.
    const tracedKey = traced === undefined ? undefined : hash(traced);
    // The 3D drawing commands and a world move read where the sketch and its component are.
    const at = THREE_D_PLACED.has(command) ? sketchAfter(ctx, ctx.readEarly?.get(step.stepId)?.passed ?? [], target) : target;
    const placed = THREE_D_PLACED.has(command) ? [at.frame, at.component === ROOT_COMPONENT ? null : componentFrame(ctx.components, at.component)] : null;
    // What the design's steps name of an equation curve by its place, which stays there when its points are placed again. What
    // a step that is being tried names anew is a place of the curve as it is, so that counts once the step has landed.
    const spatial = p["z"] !== undefined, drawn = command === "sketch.equation_curve" ? (spatial ? decided?.wires?.[0] : decided?.curves[0])?.id : undefined;
    const fitHeld = drawn === undefined ? 0 : namedPlaces(folded.steps.flatMap((s): unknown[] => {
      if (s === step || (folded.retracted.has(s.stepId) && !folded.suppressed?.has(s.stepId))) return [];
      const named = s.stepId === ctx.trialStart?.stepId ? ctx.trialStart.was : s;
      if (!named) return [];
      const sketch = named.params["sketch"];
      // Curves of another sketch have the same ids: of a step elsewhere what it says of this one, of one here all but what
      // it says of others.
      return sketch === target.stepId || (typeof sketch !== "string" && editsSketch(s.command)) ? [named.params, named.decided ?? null].map((v) => ownOf(target.stepId, v)) : saidOf(target.stepId, named.params);
    }), drawn, spatial);
    const keyOf = (d: SketchDecision | undefined, was: SketchDecision | undefined) => {
      const base = [step.stepId, p, d ?? null, was ?? null, input, d ? null : (floor ?? null), ...(placed ? [placed] : []), ...(fitHeld ? [`held ${fitHeld}`] : [])];
      return hash([...base, ...(sources ? [sources] : []), ...(read?.section && !d ? [read.section.contours] : []), ...(tracedKey !== undefined && !d ? [tracedKey] : []), ...(start && !d ? [start] : [])]);
    };
    const key = keyOf(decided, prior);
    // The chain hash names what the step made: a step decided on this pass and its append replaying the record chain alike,
    // so the steps after an amended one find what the amend's dry run built.
    // So does the last solved state a solve started from, where it asked for one: the key does not hold it.
    const from: AskedSolved[] = [];
    const ask = (held: string) => {
      const last = this.lastSolved(step, target.stepId, folded, held);
      return { model: last?.model, asked: { held, hash: last && modelHash(last.model) } };
    };
    const solved = () => {
      const { model, asked } = ask(heldBy(target.model));
      from.push(asked);
      return model;
    };
    const chain = (d: SketchDecision | undefined, status: StepStatus, aborted: boolean) => hash([d ? keyOf(d, undefined) : key, status, aborted, ...from.flatMap((a) => a.hash ?? [])]);
    // A trim along a path records the curves it trimmed when it landed; one that now trims others fails rather than cut
    // whatever an earlier change moved under its path. The check is not memoised: the memo keeps the run itself.
    const unstable = ctx.unstable.get(target.stepId) ?? new Set<string>();
    ctx.unstable.set(target.stepId, unstable);
    const stable = (ids: readonly string[]) => ids.filter((id) => !unstable.has(id));
    const recordedAll = trimmedRecord(step.decided?.["trimmed"]);
    const recorded = recordedAll && stable(recordedAll);
    const retrimmed = (all: readonly string[] | undefined): string | null => {
      const now = all && stable(all);
      return recorded && now && canonical([...recorded].sort()) !== canonical([...now].sort())
        ? `the path now trims ${now.join(", ") || "no curve that was there before it"} where it trimmed ${recorded.join(", ") || "only pieces other edits cut"} when it landed: an earlier change moved the sketch under it; amend its points or retract it`
        : null;
    };
    // What an edit with no decision made is renumbered by an earlier amend (see Ctx.unstable).
    const markUnstable = (r: StepResult, d: SketchDecision | undefined) => {
      if (r.status === "ok" && !d) for (const id of r.sketch?.created?.curves ?? []) unstable.add(id);
    };
    /** Whether a solve that asked would be given the same state again. */
    const still = ({ held, hash }: AskedSolved): boolean => {
      try {
        return ask(held).asked.hash === hash;
      } catch {
        return false;
      }
    };
    const known = this.memoGet(step.stepId, key), hit = known?.from?.every(still) === false ? undefined : known;
    from.push(...(hit?.from ?? []));
    const hitWrong = hit && hit.result.status === "ok" ? retrimmed(hit.trimmed) : null;
    if (hit && hitWrong) {
      target.hash = chain(decided, "failed", false);
      ctx.stepHash.set(target.stepId, target.hash);
      return { result: { ...base, status: "failed", error: hitWrong, memoHit: true } };
    }
    if (hit) {
      if (hit.trimmed && !recorded) ctx.decided.set(step.stepId, { trimmed: stable(hit.trimmed) });
      if (freedIds && hit.model && hit.result.status === "ok") ctx.decided.set(step.stepId, { freed: freedAt(hit.model, freedIds) });
      if (shaping && hit.model && hit.result.status === "ok") ctx.decided.set(step.stepId, { shapes: linkShapes(hit.model, frozenBy(hit.result)) });
      if (hit.removed && hit.result.status === "ok") ctx.removed.set(step.stepId, hit.removed);
      if (read && hit.model && hit.result.status === "ok") ctx.projected.set(step.stepId, hit.model);
      markUnstable(hit.result, decided ?? hit.decided);
      if (hit.model) target.model = hit.model;
      if (hit.result.sketch?.report) target.report = hit.result.sketch.report;
      if (hit.decided && !decided) ctx.decided.set(step.stepId, { sketch: hit.decided });
      target.hash = chain(decided ?? hit.decided, hit.result.status, false); // as the miss that stored it chained
      ctx.stepHash.set(target.stepId, target.hash);
      return { result: { ...hit.result, memoHit: true } };
    }
    // The run changes a copy: `before` may be a memo's (SketchState.model).
    const before = target.model;
    target.model = structuredClone(before);
    // A solver abort is never cached: once the solver works, the next replay solves the step again.
    let aborted = false;
    const unlessAborted = <T>(run: () => T): T => {
      try {
        return run();
      } catch (e) {
        if (!(e instanceof RangeError)) {
          aborted = true;
          this.threw ??= e;
        }
        throw e;
      }
    };
    const solve: Solve = Object.assign(
      (m: SketchModel, opts?: SolveOptions) => {
        try {
          return this.solver.solve(m, opts);
        } catch (e) {
          aborted = true;
          this.threw ??= e;
          throw e;
        }
      },
      { wires: (m: SketchModel, moves?: WireMoves) => unlessAborted(() => this.wiresSolved(m, moves)) },
    );
    /** What this run decided (a step replayed from its record decides nothing). */
    let made: SketchDecision | undefined;
    const apply = (params: Record<string, unknown>, d: SketchDecision | undefined): SketchEdit => {
      // A drag moves again on every replay; its record keeps only the ids of the constraints its snap added.
      if (d) return command === "sketch.drag" ? applyDrag(params, target.model, solve, d) : applyDecision(command, params, target.model, d, read, fitHeld);
      for (const [prefix, n] of Object.entries(floor ?? {})) target.model.counters[prefix] = Math.max(target.model.counters[prefix] ?? 0, n);
      const counters = { ...target.model.counters };
      // The 3D drawing commands take world points and keep them in the sketch's component's coordinates.
      const owner = at.component === ROOT_COMPONENT ? undefined : componentFrame(ctx.components, at.component);
      const e = applySketchEdit(command, traced !== undefined ? { ...params, traced } : start ? { ...params, start } : params, target.model, solve, read, owner, at.frame);
      // A replacement was told the ids its earlier run gave (SketchClip.ids).
      const kept = prior && !e.replaced ? adoptIds(target.model, e, prior, counters) : e;
      made = decisionOf(command, params, before, target.model, kept);
      return kept;
    };
    const settle = (result: StepResult, trim?: Pick<Memo, "trimmed" | "removed">): { result: StepResult } => {
      const ok = result.status === "ok";
      if (!ok) target.model = before;
      const decision = ok ? made : undefined;
      const model = ok ? target.model : undefined;
      if (read && model) ctx.projected.set(step.stepId, model);
      if (!aborted) {
        const memo: Memo = { result, ...(model ? { model } : {}), ...(decision ? { decided: decision } : {}), ...trim, ...(from.length ? { from } : {}), gen: this.gen };
        this.memoSet(step.stepId, key, memo);
        // The append that records the decision replays it on this same sketch, and finds what this run built.
        if (decision) this.memoSet(step.stepId, keyOf(decision, undefined), memo);
      }
      if (decision) ctx.decided.set(step.stepId, { sketch: decision });
      target.hash = chain(decided ?? decision, result.status, aborted);
      ctx.stepHash.set(target.stepId, target.hash);
      return { result };
    };
    const failed = (error: string, cause?: "determined" | "not_ported", conflicting?: readonly string[]) => settle({ ...base, status: "failed", error, ...(cause ? { cause } : {}), ...(conflicting?.length ? { conflicting: [...conflicting] } : {}), memoHit: false });
    let edit: SketchEdit;
    try {
      edit = apply(p, decided);
    } catch (e) {
      unlessStopped(e);
      return failed(describe(e), e instanceof NotPorted ? "not_ported" : undefined);
    }
    // What holds the 3D curves is solved apart from the sketch, whose own curves it never reads.
    if (needsWireSolve(target.model) && canonical([before.wires ?? [], before.wireConstraints ?? []]) !== canonical([target.model.wires ?? [], target.model.wireConstraints ?? []])) {
      try {
        const wires = solve.wires!(target.model);
        if (!wires.ok) return failed(wires.reason ?? `the 3D constraints cannot all hold: ${wireConflict(target.model, wires.failing)}`);
      } catch (e) {
        unlessStopped(e);
        return failed(describe(e));
      }
    }
    // The cuts this step made are its own: a feature follows the pieces of a cut that ran after it (followSplits).
    if (target.model.splits?.some((x) => x.step === undefined)) target.model.splits = target.model.splits.map((x) => (x.step === undefined ? { ...x, step: step.stepId } : x));
    if (freedRec) placeFreed(target.model, freedRec);
    else if (freedIds) ctx.decided.set(step.stepId, { freed: freedAt(target.model, freedIds) });
    if (shapesRec) placeLinkShapes(target.model, shapesRec);
    let report: SolveReport;
    try {
      report = solveEdit(target.model, edit, solve, solved);
    } catch (e) {
      aborted = true;
      if (edit.strict) return failed(`the solver aborted: ${describe(e)}`);
      // Geometry stays where it was drawn, as for a solve that fails.
      report = { status: "failed", dof: -1, redundant: [], conflicting: [], solver: "error", reason: describe(e) };
    }
    const flat = degenerateCurve(target.model);
    if (flat) return failed(flat);
    // A change that would put a pattern copy out of range (moving a seed, or an offset source a pattern copies), or make the
    // sketch too large for the solver, is refused like a strict one: landed, it would fail every later solve of the sketch.
    // A strict edit is refused below anyway, after its reference-dimension fallback (if_redundant) is tried.
    if (!edit.strict && !aborted && report.status !== "ok" && report.lasting && target.report.status === "ok") return failed(report.reason ?? "the sketch would not solve");
    // A dimensioned shape replayed from its record whose typed value an earlier change now determines otherwise fails, as it
    // was refused when it landed (sketchops.ts drawDimensioned), rather than leave the whole sketch unsolved.
    if (decided && command === "sketch.draw.dimensioned" && !aborted && report.status !== "ok" && target.report.status === "ok") {
      return failed(`a typed dimension conflicts with the sketch: other constraints already determine it with a different value (conflicting ${report.conflicting.join(",") || "none"})`);
    }
    const added = edit.constraint ? target.model.constraints.find((c) => c.id === edit.constraint) : undefined;
    // A constraint satisfied only by shrinking a curve to nothing (two parallel lines made perpendicular) is a conflict.
    if (edit.strict && report.status === "ok" && collapsed(before, target.model)) return failed(collinearRefusal(before, added?.kind, []) ?? COLLAPSES);
    if (edit.strict) {
      // Upstream `redundancy`: a constraint that removes no degree of freedom is redundant (measured against the last
      // solve that held); a dimension the sketch already determines may not drive it. One the sketch determines with
      // another value conflicts, and is refused even with if_redundant: "driven".
      const conflicts = report.status !== "ok";
      const dimension = added !== undefined && isDimension(added.kind);
      const redundant = !conflicts && added !== undefined && target.report.status === "ok" && report.dof >= target.report.dof && !(dimension && takesAnother(target.model, added.id, solve));
      // A recorded if_redundant dimension with no value of its own recorded what it measured: once an earlier change
      // determines that otherwise, it follows as the reference it asked to be (a typed value conflicts, as it lands).
      const follows = conflicts && decided !== undefined && p["value"] === undefined && target.report.status === "ok";
      if ((redundant || follows) && dimension && edit.drivenIfRedundant) {
        target.model = structuredClone(before);
        try {
          edit = decided
            ? apply(p, drivenDecision(decided))
            : apply({ ...p, driven: true, value: undefined, if_redundant: undefined, scale_sketch: undefined }, undefined);
          report = solveEdit(target.model, edit, solve, solved);
        } catch (e) {
          return failed(describe(e));
        }
      } else if (conflicts) {
        // The rows name what the message names: the constraints the sketch had before this edit.
        if (report.reason) return failed(report.reason);
        const others = inTheWay(target.model, before, report, solve);
        return failed(conflictsWith(others, before, added?.kind), undefined, others);
      } else if (redundant && dimension) {
        return failed("that dimension is already determined by other constraints; add it as a driven (reference) dimension with driven: true", "determined");
      }
    }
    // A Coincident between two curve points merges them once its solve holds, unless it is redundant (upstream
    // c_coincident keeps a redundant one so the caller sees it): the older point stays where the solve put it.
    let merged: string | undefined;
    const pair = edit.mergeAfterSolve;
    if (pair && report.status === "ok" && !(target.report.status === "ok" && report.dof >= target.report.dof) && mergePoints(target.model, pair.survive, pair.remove)) {
      merged = pair.survive;
      const gone = new Set([pair.remove, ...(edit.constraint ? [edit.constraint] : [])]);
      const keep = (ids: readonly string[]) => ids.filter((id) => !gone.has(id) && (target.model.points.some((q) => q.id === id) || target.model.constraints.some((c) => c.id === id)));
      edit = { ...edit, created: { ...edit.created, constraints: keep(edit.created.constraints), points: keep(edit.created.points) } };
      if (made) made = { ...made, coincidentMerge: { survive: pair.survive, remove: pair.remove } };
      report = { ...report, redundant: report.redundant.filter((id) => !gone.has(id)), conflicting: report.conflicting.filter((id) => !gone.has(id)) };
    }
    // Geometry that does not solve is kept where it was drawn (the solver leaves positions unchanged on failure).
    const path = edit.trimmedPath;
    const trimmed = path ? trimmedBefore(path, before) : undefined;
    const trim = path && trimmed ? { trimmed, removed: path.removed } : undefined;
    const trimmedPath = path ? { trimmed: path.trimmed, skipped: path.skipped } : undefined;
    const wrong = retrimmed(trimmed);
    if (wrong) {
      // The run is memoised as it went, so a replay whose record matches it reuses it; this pass fails the step.
      const kept = target.report;
      target.report = report;
      settle({ ...base, status: "ok", sketch: { report, curves: edit.created.curves, created: edit.created, ...(trimmedPath ? { trimmedPath } : {}) }, memoHit: false }, trim);
      target.model = before;
      target.report = kept;
      target.hash = chain(decided, "failed", aborted);
      ctx.stepHash.set(target.stepId, target.hash);
      return stepFailed(base, wrong);
    }
    if (trimmed && !recorded) ctx.decided.set(step.stepId, { trimmed: stable(trimmed) });
    if (path) ctx.removed.set(step.stepId, path.removed);
    const free = target.report.status === "ok" ? target.report.dof - report.dof : undefined;
    target.report = report;
    markUnstable({ ...base, status: "ok", sketch: { curves: [], created: edit.created }, memoHit: false }, decided ?? made);
    // Refused as it lands only: an earlier step's edit may close an arc up later (#35313).
    const closed = edit.strict && report.status === "ok" && closedUp(before, target.model);
    // `if_redundant: "refuse"` on a constraint asks about the sketch it lands on: one an earlier change determines later is
    // kept, as any redundant constraint is.
    const determined = !decided && p["if_redundant"] === "refuse" && command.startsWith("sketch.constraint.") && report.status === "ok" && free !== undefined && free < (edit.removes ?? 1);
    const landRefusal = closed ? COLLAPSES : determined ? "that would over-constrain the sketch (it is already determined by other constraints)" : undefined;
    if (shaping && edit.reply) ctx.decided.set(step.stepId, { shapes: linkShapes(target.model, edit.reply(target.model)["frozen"] as string[]) });
    return settle({ ...base, status: "ok", ...(landRefusal ? { landRefusal } : {}), ...(closed ? { warning: "the dimension holds only by shrinking a curve to nothing" } : {}), sketch: { report, curves: edit.created.curves, created: edit.created, ...(edit.scaled !== undefined ? { scaled: edit.scaled } : {}), ...(edit.dragged ? { dragged: edit.dragged } : {}), ...(edit.moved ? { moved: edit.moved } : {}), ...(trimmedPath ? { trimmedPath } : {}), ...(edit.pattern ? { pattern: edit.pattern } : {}), ...(merged ? { merged } : {}), ...(edit.spatial ? { spatial: edit.spatial } : {}), ...(edit.linked ? { linked: edit.linked } : {}), ...(edit.reply ? { reply: edit.reply(target.model) } : {}), ...(edit.unchanged ? { unchanged: true as const } : {}) }, memoHit: false }, trim);
  }

  /**
   * The plane a sketch.create puts its sketch on: a named or explicit plane, a construction plane by its step, or a planar
   * face of a body built before it (`{face: {step, role}}`, upstream's sketch on a face), each found again where it is now
   * (`follows`); turned over by `flip`. A face
   * whose step is off the path, whose role is gone, or which a step before the sketch removed from its body is a
   * conflict, answered by a resolution; one whose step did not build skips the sketch.
   */
  /**
   * A face a step names (`face`, a sketch's plane or an emboss's face), after the step's resolution, as it stands at the
   * step's place in the log: the body part it is on, its topology entry, the body as it stands there (`now`), a point on
   * the face (`at`) and the face's geometry. A face whose step is off the path, whose role is gone or which a later step
   * took off the body is a conflict keyed by the face as the step names it; a producer that did not build skips the step;
   * a retract answering the conflict is `retracted` (the caller takes the step off the path).
   */
  private locateFace(step: FoldedStep, face: EntityRef, folded: Folded, ctx: Ctx): { retracted: true } | { result: StepResult } | { ref: EntityRef; part: StepPart; info: Topology["faces"][number]; now: Body; at: Vec3; geometry: NonNullable<AnswerOf<RequestOf<"faceGeometry">>>; component: string } {
    const base = { stepId: step.stepId, command: step.command };
    let ref = face;
    const resolution = folded.resolutions.get(conflictKey(step.stepId, face));
    if (resolution && "retract" in resolution) return { retracted: true };
    if (resolution && "rebind" in resolution) ref = resolution.rebind;
    const conflictOf = (candidates: readonly string[], error: string) => stepConflict(step, face, candidates, error);
    if (!ctx.onPath.has(ref.step)) return conflictOf([], `the face's step ${ref.step} is not on the path`);
    const producer = this.builtAt(ctx, ref.step, step.stepId);
    if (!producer) return stepSkipped(base, `producer step ${ref.step} did not build`);
    const info = producer.topology.faces.find((f) => (ref.role !== undefined ? f.role === ref.role : f.index === ref.index));
    if (!info) return conflictOf(producer.topology.faces.map((f) => f.role), `face ${ref.role ?? ref.index} does not exist on step ${ref.step}`);
    // The body of the step the face is on (a cut across two bodies changed both), and the face's own number on it.
    const part = partOf(producer, "faces", ref);
    // A body a boolean took away before the step is gone with its faces, as a face a fillet removed is.
    const removedBy = removedBefore(ctx, part.name, part.maker, step.stepId);
    if (removedBy) return conflictOf([], `face ${info.role} of step ${ref.step} is on ${part.name}, which step ${removedBy} removed: name a face of that step's result`);
    const now = bodyAt(ctx, part.name, step.stepId) ?? part.body;
    let at = this.reads.take({ op: "faceInside", body: part.body, face: info.index - part.faceOffset }) ?? info.center;
    // Read from the body as it stands: a face a step before this one removed is gone.
    let geometry = this.reads.take({ op: "faceGeometry", body: now, at });
    // The other side of it, as the inside of walls a shell grew outward from it, is not the face.
    if (geometry && this.turnedOver(part.body, info.index - part.faceOffset, now, at)) geometry = null;
    // A flat face a later step built on (an emboss, a boss joined over the point read inside it) is still there with that
    // point covered: the one face of the body as it stands in the same plane, facing the same way, is that face. Two or
    // more there (a groove cut the face in two) stay a conflict.
    if (!geometry) {
      const was = this.reads.take({ op: "faceGeometry", body: part.body, at })?.plane;
      const coplanar = was ? this.reads.take({ op: "faceSurfaces", body: now }).flatMap((f, k) => (f.kind === "plane" && dot(f.normal, was.normal) > 1 - 1e-9 && Math.abs(dot([f.origin[0] - was.origin[0], f.origin[1] - was.origin[1], f.origin[2] - was.origin[2]], was.normal)) < 1e-6 ? [k] : [])) : [];
      const inside = coplanar.length === 1 ? this.reads.take({ op: "faceInside", body: now, face: coplanar[0]! }) : null;
      const there = inside ? this.reads.take({ op: "faceGeometry", body: now, at: inside }) : null;
      if (inside && there) [at, geometry] = [inside, there];
    }
    // As a cylinder wall an emboss wrapped over: the one face of the body as it stands on the same cylinder, from the same
    // side, is that face.
    if (!geometry) {
      const before = this.reads.take({ op: "faceSurfaces", body: part.body });
      const was = this.reads.take({ op: "facesAt", body: part.body, at }).map((k) => before[k]).find((s) => s?.kind === "cylinder");
      if (was?.kind === "cylinder") {
        const offAxis = (p: Vec3) => {
          const w: Vec3 = [p[0] - was.origin[0], p[1] - was.origin[1], p[2] - was.origin[2]];
          const h = dot(w, was.axis);
          return Math.hypot(w[0] - was.axis[0] * h, w[1] - was.axis[1] * h, w[2] - was.axis[2] * h);
        };
        const same = this.reads.take({ op: "faceSurfaces", body: now }).flatMap((f, k) => (f.kind === "cylinder" && f.convex === was.convex && Math.abs(f.radius - was.radius) < 1e-6 && Math.abs(Math.abs(dot(f.axis, was.axis)) - 1) < 1e-9 && offAxis(f.origin) < 1e-6 ? [k] : []));
        const inside = same.length === 1 ? this.reads.take({ op: "faceInside", body: now, face: same[0]! }) : null;
        const there = inside ? this.reads.take({ op: "faceGeometry", body: now, at: inside }) : null;
        if (inside && there) [at, geometry] = [inside, there];
      }
    }
    // The face a step before this one removed (a fillet) is a conflict, as a face whose step is retracted: the step does
    // not build on a face the model no longer has, and a rebind to a face still there, or a retract, answers it.
    if (!geometry) {
      const still = part.topology.faces.filter((f) => {
        const k = f.index - part.faceOffset, inside = this.reads.take({ op: "faceInside", body: part.body, face: k }) ?? f.center;
        return f.index !== info.index && this.reads.take({ op: "faceGeometry", body: now, at: inside }) && !this.turnedOver(part.body, k, now, inside);
      });
      return conflictOf(still.map((f) => f.role), `face ${info.role} of step ${ref.step} is no longer on ${part.name}: a later step changed it`);
    }
    // `at` and `geometry` are in the coordinates of the face's own component (a reader in another one moves them,
    // relativeFrame).
    return { ref, part, info, now, at, geometry, component: componentOfBody(ctx, part.name, step.stepId) };
  }

  private sketchPlane(step: FoldedStep, folded: Folded, ctx: Ctx): { frame: Frame; follows: boolean; drawnOn?: DrawnOn } | { result: StepResult } {
    const p = step.params;
    const base = { stepId: step.stepId, command: step.command };
    const face = parseFacePlane(p["plane"]);
    let frame: Frame | null, drawnOn: DrawnOn | undefined;
    const comp = readerOf(ctx, step);
    const onPlane = planeRefOf(p["plane"]);
    if (face || onPlane) {
      const located = face ? this.locateFace(step, face, folded, ctx) : this.locatePlane(step, onPlane!, folded, ctx);
      if ("retracted" in located) {
        ctx.onPath.delete(step.stepId);
        ctx.sketchesOff.add(step.stepId);
        return stepRetracted(base);
      }
      if ("result" in located) return located;
      const own = "frame" in located ? located.frame : located.geometry.plane && faceFrame(located.geometry.plane.origin, located.geometry.plane.normal);
      if (!own) return stepFailed(base, `face ${"info" in located ? located.info.role : ""} of step ${located.ref.step} is curved: a sketch goes on a flat face or a plane`);
      // A face of another component's body is where that component's placement puts it, seen from the sketch's own
      // (A2, live): the sketch's hash holds the frame, so a move rebuilds what is built on it.
      // A sketch of a component other than the root keeps the placement recorded when it was made (frozen at the pick,
      // upstream FaceAnchor.placement): moving either part leaves it where it was in its own part, while the face's own
      // shape stays live. A construction plane of another component is read the same way.
      // A rebind to another component's plane or face recorded that component's placement: the one the sketch recorded is
      // of the reference it lost.
      const rel = this.pickedFrame(ctx, pickedPlacement(folded, step, face ?? onPlane!, "placement"), comp, located.component, facePlanePath(p["plane"]));
      frame = rel ? placeFrame(rel, own) : own;
      drawnOn = { what: "info" in located ? "face" : "plane", component: located.component, frame: own, by: rel, ...(face && facePlanePath(p["plane"]) ? { path: facePlanePath(p["plane"])! } : {}) };
    } else {
      const local = resolveFrame(p["plane"]);
      frame = local ? composeFrame(componentFrame(ctx.components, comp), local) : null;
    }
    if (!frame) return stepFailed(base, `unknown plane ${JSON.stringify(p["plane"])}`);
    // Upstream flip_param, as paramsError refuses it: a face already faces outward, so a log or amend carrying a flip on
    // one is refused rather than built into the material.
    if (face && p["flip"] !== undefined && p["flip"] !== null && p["flip"] !== false) {
      return stepFailed(base, "`flip` is for origin, construction and explicit planes; a face already faces outward");
    }
    // `true` turns about the axis the typed call would have recorded (flipAxis): an amend or a log written by hand may
    // carry it as sent.
    let axis: "x" | "y" | null;
    try {
      axis = flipAxis(p["flip"], frame);
    } catch {
      return stepFailed(base, `flip must be true, false, "x" or "y", not ${JSON.stringify(p["flip"])}`);
    }
    return { frame: axis ? flipFrame(frame, axis === "y") : frame, follows: face !== null || onPlane !== null, ...(drawnOn ? { drawnOn } : {}) };
  }

  /**
   * A construction plane a step names (a sketch's plane, or the plane another one is measured from), after the step's
   * resolution, as locateFace finds a face: a plane whose step is off the path is a conflict keyed by `{step, role:
   * "plane"}`, one that did not build skips the step. A resolution may rebind it to another construction plane or to a
   * flat face, whose frame then stands in for it.
   */
  private locatePlane(step: FoldedStep, plane: EntityRef, folded: Folded, ctx: Ctx): { retracted: true } | { result: StepResult } | ({ ref: EntityRef; component: string } & MeasuredPlane) {
    const base = { stepId: step.stepId, command: step.command };
    const key = conflictKey(step.stepId, plane);
    const resolution = folded.resolutions.get(key);
    if (resolution && "retract" in resolution) return { retracted: true };
    const ref = resolution && "rebind" in resolution ? resolution.rebind : plane;
    if (ref.role !== PLANE_ROLE) {
      const located = this.locateFace(step, plane, folded, ctx);
      if ("retracted" in located || "result" in located) return located;
      const found = this.flatFace(located);
      return found ? { ref, ...found, component: located.component } : stepFailed(base, `face ${located.info.role} of step ${ref.step} is curved: pick a flat face or a plane`);
    }
    if (!ctx.onPath.has(ref.step)) return stepConflict(step, plane, [], `the construction plane's step ${ref.step} is not on the path`);
    const found = ctx.planes.get(ref.step);
    return found ? { ref, frame: found.frame, outline: found.outline, component: found.component } : stepSkipped(base, `construction plane ${ref.step} did not build`);
  }

  /** A construction axis or point a step names, found as locatePlane finds a plane; a resolution may rebind it to another
   *  of its kind. */
  private locateDatum<S extends AxisState | PointState>(step: FoldedStep, datum: EntityRef, what: "axis" | "point", all: ReadonlyMap<string, S>, folded: Folded, ctx: Ctx): { retracted: true } | { result: StepResult } | S {
    const key = conflictKey(step.stepId, datum);
    const resolution = folded.resolutions.get(key);
    if (resolution && "retract" in resolution) return { retracted: true };
    const ref = resolution && "rebind" in resolution ? resolution.rebind : datum;
    if (!ctx.onPath.has(ref.step)) return stepConflict(step, datum, [], `the construction ${what}'s step ${ref.step} is not on the path`);
    return all.get(ref.step) ?? stepSkipped(step, `construction ${what} ${ref.step} did not build`);
  }

  /** A located face's plane and outline; null for a curved face. */
  private flatFace(located: { geometry: NonNullable<AnswerOf<RequestOf<"faceGeometry">>> }): MeasuredPlane | null {
    const { plane, loops } = located.geometry;
    if (!plane) return null;
    const frame = faceFrame(plane.origin, plane.normal);
    return { frame, outline: outlinePoints(frame, loops[0] ?? []) };
  }

  /**
   * A construction plane's step (constructplane.ts): the plane, face, sketch, edge and corner its params name, found as they
   * stand at the step's place in the log and in the plane's component, then the plane they come to. Nothing of it is
   * recorded but which of an edge's flat faces a plane about that edge alone is measured from (`decided.base`), and
   * whether a plane about a sketch line turns the way the line is drawn (`decided.along_line`).
   */
  private constructPlane(step: FoldedStep, command: PlaneCommand, folded: Folded, ctx: Ctx): { result: StepResult } {
    const p = step.params;
    const base = { stepId: step.stepId, command: step.command };
    const fail = (error: string) => stepFailed(base, error);
    const malformed = planeParamsError(command, p, MODEL_RANGE_MM);
    if (malformed) return fail(`${malformed[0].slice(1)} must be ${malformed[1]}`);
    const comp = readerOf(ctx, step);
    const own = componentFrame(ctx.components, comp);
    const off = (): { result: StepResult } => {
      ctx.onPath.delete(step.stepId);
      return stepRetracted(base);
    };
    const sketchOf = (id: string): SketchState | { result: StepResult } => {
      const s = ctx.sketches.get(id);
      if (!s) return ctx.onPath.has(id) ? stepSkipped(base, `sketch ${id} did not build`) : fail(`sketch ${id} is not on the path`);
      return s.finished ? s : stepSkipped(base, `sketch ${id} is not finished or did not solve`);
    };
    let from: PlaneInputs["base"] = null;
    let face: EntityRef | null = null;
    const b = parsePlaneBase(p["base"]);
    if (b?.kind === "origin") from = { frame: composeFrame(own, resolveFrame(b.plane)!), outline: null };
    else if (b?.kind === "sketch") {
      const s = sketchOf(b.sketch);
      if ("result" in s) return s;
      from = placeBase(relativeFrame(ctx, comp, s.component), { frame: sketchCentrePlane(s), outline: null });
    } else if (b?.kind === "plane") {
      const ref = planeRefOf(b.plane)!;
      const located = this.locatePlane(step, ref, folded, ctx);
      if ("retracted" in located) return off();
      if ("result" in located) return located;
      // A plane gone and answered with a flat face starts at the face's centre, as one made on that face does.
      if (command === "construct.plane.offset" && located.ref.role !== PLANE_ROLE) face = ref;
      else from = placeBase(relativeFrame(ctx, comp, located.component), located);
    } else if (b?.kind === "face") face = b.ref;
    if (face) {
      const located = this.locateFace(step, face, folded, ctx);
      if ("retracted" in located) return off();
      if ("result" in located) return located;
      const flat = this.flatFace(located);
      if (!flat) return fail(`face ${located.info.role} of step ${located.ref.step} is curved: a plane is measured from a flat face`);
      // Upstream anchors a plane offset from a face at the face's centre, and one at an angle at the world origin laid
      // onto it (`centred`, on unless the call says).
      const k = this.facesHolding(located.now, located.at);
      const centre = command === "construct.plane.offset" && p["centred"] !== false && k.length === 1 ? this.topologyOf(located.now).faces.find((f) => f.index === k[0])?.center : undefined;
      const at = centre ? { ...flat, frame: originAt(flat.frame, toLocal(flat.frame, centre)) } : flat;
      from = placeBase(relativeFrame(ctx, comp, located.component), at);
    }
    let point: Vec3 | null = null;
    const at = p["through"] ?? p["pivot"];
    if (at !== undefined) {
      const found = this.fromReferences(step, ctx, () => pointOf(this.datumSource(step, folded, ctx), parseGeoRef(at)!));
      if ("result" in found) return found;
      point = found.value;
    }
    let axis: PlaneInputs["axis"];
    const a = command === "construct.plane.at_angle" ? parsePlaneAxis(p["axis"]) : null;
    if (a?.kind === "world") axis = lineInFrame(own, { origin: [0, 0, 0], dir: a.axis === "X" ? [1, 0, 0] : a.axis === "Y" ? [0, 1, 0] : [0, 0, 1] });
    else if (a?.kind === "line3") axis = lineInFrame(own, a);
    else if (a?.kind === "axis") {
      const located = this.locateDatum(step, { step: a.axis, role: AXIS_ROLE }, "axis", ctx.axes, folded, ctx);
      if ("retracted" in located) return off();
      if ("result" in located) return located;
      axis = placeLine(relativeFrame(ctx, comp, located.component), { origin: located.origin, dir: located.dir });
    }
    else if (a?.kind === "sketch") {
      const s = sketchOf(a.sketch);
      if ("result" in s) return s;
      const recorded = step.decided?.["along_line"];
      const line = sketchAxis(s, a.curve, typeof recorded === "boolean" ? recorded : undefined);
      if (typeof line === "string") return fail(`${line} in sketch ${a.sketch}`);
      if (!from && !line.sketch) return fail(`\`${a.curve}\` is a 3D sketch line, which has no sketch plane to measure the angle from: give \`base\`, or pick a line of a 2D sketch`);
      if (recorded === undefined) ctx.decided.set(step.stepId, { along_line: line.along });
      const rel = relativeFrame(ctx, comp, s.component);
      axis = rel && line.sketch ? { ...placeLine(rel, line), sketch: placeFrame(rel, line.sketch) } : placeLine(rel, line);
    } else if (a?.kind === "edge") {
      const bodyOf = (maker: unknown, name: unknown, what: string): ResolvedBody | { result: StepResult } => {
        const found = this.namedBody(ctx, typeof maker === "string" ? maker : undefined, name, step.stepId);
        return "error" in found ? fail(`${what}: ${found.error}`) : found;
      };
      const edge = this.edgeOnBody(step, folded, ctx, a.ref, bodyOf);
      if ("retracted" in edge) return off();
      if ("result" in edge) return edge;
      const curve = edge.kept[0]?.curve;
      if (!curve) return fail(`edge ${edge.role} is no longer on ${edge.body.name}: a later step changed it`);
      const line = edgeAxis(curve);
      if (!line) return fail(`edge ${edge.role} is neither straight nor circular: the axis is a straight edge, a circular edge (through its centre) or the axis of a cylinder, cone or torus`);
      const rel = relativeFrame(ctx, comp, edge.body.component);
      axis = placeLine(rel, line);
      if (!from) {
        const flat = curve.kind === "line" ? this.flatFaceAt(ctx, edge.body, edge.at, step.decided?.["base"]) : null;
        if (!flat) return fail(`no flat face runs along edge ${edge.role}: give \`base\`, the plane the angle is measured from`);
        if (step.decided?.["base"] === undefined) ctx.decided.set(step.stepId, { base: flat.role });
        from = placeBase(rel, flat);
      }
    } else if (a?.kind === "face") {
      const located = this.locateFace(step, a.ref, folded, ctx);
      if ("retracted" in located) return off();
      if ("result" in located) return located;
      const k = this.facesHolding(located.now, located.at);
      const line = roundAxis(k.length === 1 ? this.reads.take({ op: "faceSurfaces", body: located.now })[k[0]!] : undefined);
      if (!line) return fail(`face ${located.info.role} is not a cylinder, cone or torus`);
      axis = placeLine(relativeFrame(ctx, comp, located.component), { origin: line.origin, dir: canonicalDirection(line.dir) });
    }
    const built = buildPlane(command, p, { base: from, ...(axis ? { axis } : {}), point });
    if ("error" in built) return fail(built.error);
    const name = typeof p["name"] === "string" ? p["name"] : step.stepId;
    ctx.planes.set(step.stepId, { stepId: step.stepId, name, component: comp, frame: built.frame, outline: built.outline });
    ctx.stepHash.set(step.stepId, hash([step.stepId, built.frame]));
    return { result: { ...base, status: "ok", ...(built.warning ? { warning: built.warning } : {}), memoHit: false } };
  }

  /**
   * What the references of a construction plane, axis or point give (construct.ts), found as they stand at the step's place
   * in the log and brought into its component's coordinates. A reference that gives nothing throws a DatumStop with what
   * the step is then.
   */
  private datumSource(step: FoldedStep, folded: Folded, ctx: Ctx): DatumSource {
    const comp = readerOf(ctx, step);
    const own = componentFrame(ctx.components, comp);
    const stop = (why: { retracted: true } | { result: StepResult }): never => {
      throw new DatumStop(why);
    };
    const got = <T extends object>(found: T | { retracted: true } | { result: StepResult }): T => ("retracted" in found || "result" in found ? stop(found) : found);
    const failed = (error: string): never => stop(stepFailed(step, error));
    /** What takes geometry of `component` into the step's own coordinates, and back. */
    const from = (component: string) => {
      const m = relativeFrame(ctx, comp, component), back = m && invertRigid(m);
      return {
        point: (p: Vec3): Vec3 => (m ? applyPoint(m, p) : p),
        dir: (d: Vec3): Vec3 => (m ? applyDir(m, d) : d),
        inverse: (p: Vec3): Vec3 => (back ? applyPoint(back, p) : p),
        plane: (f: MeasuredPlane): FoundPlane => placeBase(m, f),
        frame: (f: Frame): Frame => (m ? placeFrame(m, f) : f),
      };
    };
    const source: DatumSource = {
      own,
      face: (ref): FoundFace => {
        const located = got(this.locateFace(step, ref, folded, ctx));
        const { now } = located, to = from(located.component);
        const k = this.facesHolding(now, located.at);
        const index = k.length === 1 ? k[0]! : failed(`face ${located.info.role} of step ${located.ref.step} is not one face of ${located.part.name} as it stands`);
        const flat = this.flatFace(located);
        const centre = flat && this.topologyOf(now).faces.find((f) => f.index === index)?.center;
        const surface = roundSurface(this.reads.take({ op: "faceSurfaces", body: now })[index]);
        const nearestOn = (face: number) => (p: Vec3) => {
          const q = this.reads.take({ op: "faceNearest", body: now, face, at: to.inverse(p) });
          return q && { at: to.point(q.at), normal: to.dir(q.normal) };
        };
        const box = this.measure(now).bbox;
        return {
          plane: flat && to.plane(centre ? { ...flat, frame: originAt(flat.frame, toLocal(flat.frame, centre)) } : flat),
          surface: surface && placedSurface(surface, to.point, to.dir),
          inside: to.point(located.at),
          reach: Math.max(dist3(box.min, box.max) * 1e-6, DATUM_LINEAR),
          nearest: nearestOn(index),
          // Past this many faces the ones joined to the picked face are not walked (upstream TANGENT_POINT_FACES).
          joined: () => (this.topologyOf(now).faces.length > 10_000 ? null : this.reads.take({ op: "smoothFaces", body: now, face: index }).filter((f) => f !== index).map(nearestOn)),
        };
      },
      edge: (ref): FoundEdge => {
        const edge = got(this.edgeOnBody(step, folded, ctx, ref, (maker, name, what) => {
          const found = this.namedBody(ctx, typeof maker === "string" ? maker : undefined, name, step.stepId);
          return "error" in found ? stepFailed(step, `${what}: ${found.error}`) : found;
        }));
        const { body } = edge.body, to = from(edge.body.component);
        const gone = () => failed(`edge ${edge.role} is no longer on ${edge.body.name}: a later step changed it`);
        const { kept } = edge;
        const now = kept[0] ?? gone();
        /** The pieces of an edge of the body by its midpoint, which an edge that ends there does not have. */
        const piecesOf = (mid: Vec3) => {
          const at = this.reads.take({ op: "edgesAt", body, at: mid });
          return (at.find(middleAt(mid)) ?? at[0] ?? gone()).pieces.map((x) => pieceAt(x, to.point, to.dir));
        };
        /** The edges of the smooth chain the edge is in, in order, each with whether it runs against the chain. */
        const chainOf = () => {
          const ends = this.reads.take({ op: "edgeEnds", body });
          if (!ends.length) return failed(`edge ${edge.role} has no exact curve`);
          const picked = ends.reduce((best, e, i) => (dist3(e.mid, now.mid) < dist3(ends[best]!.mid, now.mid) ? i : best), 0);
          const order = tangentChain(ends, picked);
          return order === "branches" ? order : order.map(({ k, reversed }) => ({ ...ends[k]!, reversed }));
        };
        return {
          curve: placedCurve(now.curve, to.point, to.dir),
          pieces: () =>
            kept.length > 1 && kept.every((x) => x.ends)
              ? failed(`edge ${edge.role} is not one edge of ${edge.body.name} as it stands: a later step cut it in two`)
              : now.pieces.map((x) => pieceAt(x, to.point, to.dir)),
          chain: () => {
            const order = chainOf();
            if (order === "branches") return order;
            return order.map(({ mid, reversed }) => (reversed ? reversePieces(piecesOf(mid)) : piecesOf(mid)));
          },
          walls: (p, chain) => {
            const q = to.inverse(p);
            let beside = this.reads.take({ op: "facesAt", body, at: q });
            if (beside.length > 2) {
              // At a corner: only the two faces along the edge of the path that ends (or starts) there.
              const order = chain ? chainOf() : "branches";
              const along = order === "branches" ? now.mid : order.find((e) => dist3(e.start, q) <= 1e-6 || dist3(e.end, q) <= 1e-6)?.mid ?? now.mid;
              const both = this.reads.take({ op: "facesAt", body, at: along });
              beside = beside.filter((f) => both.includes(f));
            }
            return beside.flatMap((f) => {
              const on = this.reads.take({ op: "faceNearest", body, face: f, at: q });
              return on ? [to.dir(on.normal)] : [];
            });
          },
        };
      },
      vertex: (ref) => {
        const at = got(this.locateVertex(step, ref, folded, ctx));
        return from(at.component).point(at.point);
      },
      plane: (ref) => {
        const at = got(this.locatePlane(step, ref, folded, ctx));
        // Answered by a face, it is the plane that face gives when it is named itself, its origin at the face's centre.
        return at.ref.role === PLANE_ROLE ? from(at.component).plane(at) : source.face(ref).plane!;
      },
      axis: (ref) => {
        const at = got(this.locateDatum(step, ref, "axis", ctx.axes, folded, ctx)), to = from(at.component);
        return { origin: to.point(at.origin), dir: to.dir(at.dir) };
      },
      point: (ref) => {
        const at = got(this.locateDatum(step, ref, "point", ctx.points, folded, ctx));
        return from(at.component).point(at.at);
      },
      sketch: (id) => {
        const s = ctx.sketches.get(id);
        if (!s) return ctx.onPath.has(id) ? stop(stepSkipped(step, `sketch ${id} did not build`)) : failed(`sketch ${id} is not on the path`);
        if (!s.finished) return stop(stepSkipped(step, `sketch ${id} is not finished or did not solve`));
        const to = from(s.component);
        // A 3D curve is held in its component's coordinates, a sketch's frame already with its component's placement.
        const place = s.component === ROOT_COMPONENT && comp === ROOT_COMPONENT ? null : to.frame(componentFrame(ctx.components, s.component));
        return { frame: to.frame(s.frame), model: s.model, place };
      },
    };
    return source;
  }

  /** What `read` takes from a construction step's references (datumSource), or what the step is when one gives nothing. */
  private fromReferences<T>(step: FoldedStep, ctx: Ctx, read: () => T): { readonly value: T } | { readonly result: StepResult } {
    try {
      return { value: read() };
    } catch (e) {
      if (e instanceof DatumError || e instanceof DatumRefusal) return stepFailed(step, e.message);
      if (!(e instanceof DatumStop)) throw e;
      if ("result" in e.stop) return e.stop;
      ctx.onPath.delete(step.stepId);
      return stepRetracted(step);
    }
  }

  /** The step of a construction plane, axis or point made from picked geometry (construct.ts): the references its params
   *  name, then what they come to. Nothing is recorded: each replay takes it afresh. */
  private constructDatum(step: FoldedStep, command: DatumCommand, folded: Folded, ctx: Ctx): { result: StepResult } {
    const p = step.params;
    const malformed = datumParamsError(command, p, MODEL_RANGE_MM);
    if (malformed) return stepFailed(step, `${malformed[0].slice(1)} must be ${malformed[1]}`);
    const { stepId } = step, component = readerOf(ctx, step);
    const own = { stepId, name: typeof p["name"] === "string" ? p["name"] : stepId, component };
    const made = this.fromReferences(step, ctx, () => {
      const source = this.datumSource(step, folded, ctx);
      const kind = datumKind(command);
      if (kind === "axis") {
        const axis = resolveAxis(command, p, source);
        ctx.axes.set(stepId, { ...own, ...axis });
        ctx.stepHash.set(stepId, hash([stepId, axis]));
      } else if (kind === "point") {
        const { at } = resolvePointAt(command, p, source);
        ctx.points.set(stepId, { ...own, at });
        ctx.stepHash.set(stepId, hash([stepId, at]));
      } else {
        const plane = resolvePlane(command, p, source);
        ctx.planes.set(stepId, { ...own, frame: plane.frame, outline: plane.outline });
        ctx.stepHash.set(stepId, hash([stepId, plane.frame]));
      }
    });
    if ("result" in made) return made;
    return { result: { stepId, command, status: "ok", memoHit: false } };
  }

  /** The flat face of `body` a plane about its straight edge (through `at`) alone is measured from (upstream
   *  flat_face_at_edge): the one of role `recorded` while it runs along the edge, else the first that does. */
  private flatFaceAt(ctx: Ctx, body: ResolvedBody, at: Vec3, recorded: unknown): (MeasuredPlane & { readonly role: string }) | null {
    const surfaces = this.reads.take({ op: "faceSurfaces", body: body.body });
    const faces = ctx.topologyOf.get(body.body)?.faces ?? [];
    const flat = this.reads.take({ op: "facesAt", body: body.body, at }).filter((k) => surfaces[k]?.kind === "plane").map((k) => {
      const role = faces.find((f) => f.index === k)?.role ?? String(k);
      return { k, role: qualified(ctx, role) ? role : `${body.maker}:${role}` };
    });
    const pick = flat.find((f) => f.role === recorded) ?? flat[0];
    const inside = pick ? this.reads.take({ op: "faceInside", body: body.body, face: pick.k }) : null;
    const geometry = inside ? this.reads.take({ op: "faceGeometry", body: body.body, at: inside }) : null;
    const found = geometry ? this.flatFace({ geometry }) : null;
    return found ? { ...found, role: pick!.role } : null;
  }

  /**
   * The references a Project, Intersect or Include 3D step reads (projectedGeometry.ts), with the step's resolutions applied, each
   * read against the design as replay has built it up to the step. A reference whose source is gone makes the step a
   * conflict (keyed by the reference as the step names it); one whose producer did not build skips it; a retract answering
   * one takes the step off the path. Anything else a reference cannot give is kept as its error, thrown when the edit
   * reaches it.
   */
  private readRefs(step: FoldedStep, command: SketchEditCommand, target: SketchState, folded: Folded, ctx: Ctx): { read: ReadRefs } | { result: StepResult } {
    const base = { stepId: step.stepId, command: step.command };
    // A Project, Intersect or Include 3D step's refs, or a constraint's or dimension's model operands (projectedGeometry.ts stepRefs).
    const list = stepRefs(command, step.params);
    if (!list || !list.length) return stepFailed(base, "refs must list what to project");
    // Where the sketch is at this place in the log: an earlier move of it to another component may still wait, for what
    // is made from the sketch and so for this very session (holdsUp, waitersOf). Another sketch it reads is taken where
    // the waiting moves put it too, and so is a body where one of them takes this sketch; else a body is read as it stood
    // before them (openEdited), which Finish Sketch warns about (staleOutlines).
    const passed = ctx.readEarly?.get(step.stepId)?.passed ?? [];
    const { component, frame: targetFrame } = sketchAfter(ctx, passed, target);
    const sketchMoves = passed.some((s) => s.command === "component.move_features" && moveTakes(ctx, s, target.stepId)) ? passed : [];
    const sketchIn = (sk: SketchState): string => sketchAfter(ctx, passed, sk).component;
    const findSketch = (key: string): SketchState | undefined => {
      const direct = ctx.sketches.get(key);
      if (direct) return direct;
      let fallback: SketchState | undefined;
      for (const s of folded.steps) {
        if (s.command !== "sketch.create" || s.params["name"] !== key) continue;
        const sk = ctx.sketches.get(s.stepId);
        if (!sk) continue;
        if (sketchIn(sk) === component) return sk;
        if (!fallback) fallback = sk;
      }
      return fallback;
    };
    const world: LinkWorld = {
      kernel: this.reads,
      frame: targetFrame,
      sketch: target.stepId,
      onPath: (id) => ctx.onPath.has(id),
      built: (id, kind, ref) => {
        const b = this.builtAt(ctx, id, step.stepId);
        return b ? (kind && ref ? partOf(b, kind, ref) : b.parts[0]!) : undefined;
      },
      current: (name) => bodyAt(ctx, name, step.stepId),
      removedBy: (name, maker) => removedBefore(ctx, name, maker, step.stepId),
      sketchOf: (key) => {
        const sk = findSketch(key);
        if (!sk) return null;
        const create = folded.steps.find((s) => s.stepId === sk.stepId);
        return { stepId: sk.stepId, name: typeof create?.params["name"] === "string" ? create.params["name"] : sk.stepId, frame: sketchAfter(ctx, passed, sk).frame, model: sk.model };
      },
      order: (id) => ctx.order.get(id) ?? Infinity,
      planeOf: (id) => ctx.planes.get(id)?.frame,
    };
    // Geometry of another component is read where its placement puts it, seen from the sketch's component (A2, live):
    // the sketch's plane is taken into the source's own coordinates for the read, which gives the same sketch geometry as
    // moving the source onto the plane. What the read gives keys the step's memo, so a move rebuilds it.
    const sourceOf = (r: LinkRef): string | null => {
      if (r.kind === "origin" || r.kind === "axis" || r.kind === "plane") return null;
      if (r.kind === "sketch") {
        const sk = findSketch(r.sketch);
        return sk ? sketchIn(sk) : null;
      }
      if (r.kind === "construct") return ctx.planes.get(r.ref.step)?.component ?? null;
      const b = r.kind === "body" ? world.built(r.ref.step) : world.built(r.ref.step, r.kind === "vertex" ? "vertices" : r.kind === "edge" ? "edges" : "faces", r.ref);
      return b ? componentAfter(ctx, sketchMoves, componentOfBody(ctx, b.name, step.stepId), makerStep(b.maker), b.maker) : null;
    };
    // A reference to another component's sketch, projected into a sketch outside the root, keeps the placement it
    // recorded (`decided.placements`, by the reference's place in `refs`; upstream Link.sketch_placements); body geometry
    // is recorded null and read live.
    const pinned = Array.isArray(step.decided?.["placements"]) ? (step.decided["placements"] as unknown[]) : [];
    const worldOf = (r: LinkRef, i: number): LinkWorld => {
      const source = sourceOf(r);
      let path = "path" in r ? r.path : undefined;
      // The body is read before it moved into the component whose placement the path names, which left it where it was: that
      // placement must still be there, and the body is read in the component it was in.
      const holder = path && ctx.readsBefore?.has(step.stepId) ? ctx.occurrences.get(path.at(-1)!)?.component : undefined;
      if (path && holder !== undefined && source !== null && holder !== source) {
        sourceWorld(ctx.occurrences, holder, path);
        path = undefined;
      }
      const rel = source === null ? null : this.pickedFrame(ctx, pinned[i], component, source, path);
      return rel ? { ...world, rel, frame: placeFrame(invertRigid(rel), targetFrame) } : world;
    };
    const refs: LinkRef[] = [];
    const geom: (ReturnType<typeof readLink> | Error | null)[] = [];
    const frozen = isFrozenLink(step);
    const sources: (SpaceSource | Error | null)[] = [];
    let pierced: ReadRefs["pierced"], section: ReadRefs["section"];
    const detached = frozen ? new Map<number, string[]>() : this.detachedRefs(step, folded, ctx);
    // A retract answering any of its references takes the step off the path, whatever the others read now.
    for (const v of list) {
      const parsed = parseLinkRef(v);
      const named = typeof parsed === "string" ? null : refEntity(parsed);
      const resolution = named ? folded.resolutions.get(conflictKey(step.stepId, named)) : undefined;
      if (resolution && "retract" in resolution) {
        ctx.onPath.delete(step.stepId);
        return stepRetracted(base);
      }
    }
    for (const v of list) {
      const parsed = parseLinkRef(v);
      if (typeof parsed === "string") {
        refs.push({ kind: "origin" });
        geom.push(new RangeError(`cannot read reference ${JSON.stringify(v)?.slice(0, 80)}: ${parsed}`));
        continue;
      }
      const named = refEntity(parsed);
      const resolution = named ? folded.resolutions.get(conflictKey(step.stepId, named)) : undefined;
      const effective = resolution && "rebind" in resolution ? rebound(parsed, resolution.rebind) : parsed;
      refs.push(effective);
      // A frozen projection keeps what it recorded: its source is not read (upstream refresh_links, `l.frozen`).
      if (frozen) {
        geom.push(null);
        continue;
      }
      // Where the source is read from: a placement it names that is not there fails the step (upstream's reason).
      const seenFrom = worldOf(effective, refs.length - 1);
      try {
        if (isSpaceCurve(command)) sources.push(readSpaceSource(seenFrom, effective));
        else if (command === "sketch.constraint.pierce") {
          const d = step.decided?.["sketch"], was = isSketchDecision(d) ? d.links?.[0]?.crossing : undefined;
          const read = readPierce(seenFrom, effective, step.params, isThroughRecord(was) ? was : undefined);
          pierced = read;
          geom.push(read.geom);
        } else if (command === "sketch.fit_curves_to_section") {
          // The step keeps the curves it chose: once it has, its body is only looked up, for who asks how far they are off.
          const chosen = isSketchDecision(step.decided?.["sketch"]);
          if (chosen) ctx.sectioned.set(step.stepId, { error: "its body was not read" });
          const source = sectionSource(seenFrom, effective);
          ctx.sectioned.set(step.stepId, source);
          if (!chosen) section = { source, contours: this.sectionContours(source) };
          geom.push(null);
        } else geom.push(command === "sketch.constraint.on_plane" ? readHeldPlane(seenFrom, effective) : readLink(seenFrom, effective, stepLinkKind(command)));
      } catch (e) {
        unlessStopped(e);
        if (ctx.sectioned.has(step.stepId)) ctx.sectioned.set(step.stepId, { error: describe(e) });
        // A source that is gone (retracted, not built, changed) no longer matters to geometry the step made unlinked
        // (projection_link: false) or whose every link a later Break Link frees: the step's record keeps it.
        const without: StepResult =
          e instanceof LinkConflict && named
            ? stepConflict(step, named, e.candidates, e.message).result
            : e instanceof LinkSkipped
              ? stepSkipped(base, e.message).result
              : stepFailed(base, `${describe(e)} (the Break Link that would free it did not)`).result;
        const freeing = detached.get(refs.length - 1);
        if (freeing) {
          // Kept as recorded; should a Break Link it relies on fail, the step is `without` after all.
          for (const b of freeing) ctx.relied.set(b, [...(ctx.relied.get(b) ?? []), { step: step.stepId, result: without }]);
          // A plane the step left out as it landed (linkEdit) reads as it did then, so the append finds what the trial made.
          (isSpaceCurve(command) ? sources : geom).push(effective.kind === "plane" && !freeing.length && e instanceof RangeError ? e : null);
          continue;
        }
        if (without.status === "conflict" || without.status === "skipped") return { result: without };
        (isSpaceCurve(command) ? sources : geom).push(e instanceof Error ? e : new RangeError(String(e)));
      }
    }
    if (!isSpaceCurve(command) || frozen) return { read: { refs, geom, ...(pierced ? { pierced } : {}), ...(section ? { section } : {}) } };
    const made = spaceCurves(this.reads, command, step.params, sources, targetFrame, this.recallSpace);
    // A curve that can no longer be made matters only to a link that still follows it: the step made none where a curve
    // missed its face, and a later Break Link may free one.
    const links = this.linksOfStep(step, folded, ctx);
    const freed = made.geom.map((g, k) => {
      const own = links?.links.filter((l) => l.ref === k);
      // One that missed its face as it landed says so again, so that the append finds what the trial made.
      if (!(g instanceof Error) || !links || (g instanceof MissesFace && !own!.length) || !own!.every((l) => links.broken.has(l.id))) return g;
      for (const l of own!) {
        const b = links.broken.get(l.id)!;
        ctx.relied.set(b, [...(ctx.relied.get(b) ?? []), { step: step.stepId, result: stepFailed(base, `${g.message} (the Break Link that would free it did not)`).result }]);
      }
      return null;
    });
    return { read: { refs, geom: freed, notes: made.notes } };
  }

  /** The contours in which a sketch's plane cuts a body (ReplayState.sectioned); none where it misses it. */
  sectionContours(source: SectionSource): SectionContour[] {
    return sectionOf(source, (body, plane) => this.reads.take({ op: "sectionPieces", body, plane }));
  }

  /**
   * The references of a Project, Intersect or Include 3D step whose geometry no longer follows its source, by index:
   * with a recorded decision, a reference none of the step's links names (projection_link: false, or nothing new), or
   * one whose every link a later Break Link on the path frees (by its id or by an entity it owns), with those Break Link
   * steps (none for a reference no link names).
   */
  private detachedRefs(step: FoldedStep, folded: Folded, ctx: Ctx): Map<number, string[]> {
    const list = stepRefs(step.command, step.params), made = this.linksOfStep(step, folded, ctx);
    const out = new Map<number, string[]>();
    // A 3D point on a plane makes no link, and follows its plane.
    if (!made || !list || step.command === "sketch.constraint.on_plane") return out;
    list.forEach((_, i) => {
      const own = made.links.filter((l) => linkReads(step.command, step.params, l.ref, i));
      if (own.every((l) => made.broken.has(l.id))) out.set(i, [...new Set(own.map((l) => made.broken.get(l.id)!))]);
    });
    return out;
  }

  /** The links a step recorded, and of those a later Break Link on the path frees, that step; null before it landed. */
  private linksOfStep(step: FoldedStep, folded: Folded, ctx: Ctx): { readonly links: readonly SketchLink[]; readonly broken: ReadonlyMap<string, string> } | null {
    const d = step.decided?.["sketch"];
    if (!isSketchDecision(d)) return null;
    const links = Array.isArray(d.links) ? d.links : [];
    const owner = new Map<string, string>();
    for (const x of [...d.curves, ...d.points, ...(Array.isArray(d.wires) ? d.wires : [])] as { id: string; link?: unknown }[]) if (typeof x.link === "string") owner.set(x.id, x.link);
    // Each link's first later Break Link on the path.
    const broken = new Map<string, string>();
    const sketch = step.params["sketch"];
    for (const s of folded.steps.slice(folded.steps.indexOf(step) + 1)) {
      if (!LETS_GO.has(s.command) || s.params["sketch"] !== sketch || !ctx.onPath.has(s.stepId)) continue;
      for (const l of linksMeant(s.params, (e) => owner.get(e))) if (!broken.has(l)) broken.set(l, s.stepId);
    }
    return { links, broken };
  }

  /** The counters a sketch edit decided on this pass mints above: past every id the recorded decisions of the steps before
   *  it on its sketch minted, so a log decided step by step replays as it was decided; with `all`, past every id recorded
   *  on the sketch's path, a later step's and a retracted step's included (an amended step, whose new ids must meet
   *  none of them). One walk per sketch and replay serves both. A counter a log written by hand got wrong is left out: the
   *  step that recorded it fails on it. */
  private floorOf(step: FoldedStep, folded: Folded, ctx: Ctx, all: boolean): Record<string, number> {
    const sketch = String(step.params["sketch"]);
    let floor = ctx.floors.get(sketch);
    if (!floor) {
      floor = {};
      for (const s of folded.steps) {
        if (s.params["sketch"] !== sketch) continue;
        if (!s.decided?.["sketch"]) ctx.floorsBefore.set(s.stepId, { ...floor });
        for (const d of [s.decided?.["sketch"], s.prior?.["sketch"]]) {
          const counters = (d as { counters?: unknown } | undefined)?.counters;
          if (counters === null || typeof counters !== "object") continue;
          for (const [prefix, n] of Object.entries(counters)) if (isCounter(prefix, n)) floor[prefix] = Math.max(floor[prefix] ?? 0, n);
        }
      }
      ctx.floors.set(sketch, floor);
    }
    return all ? floor : (ctx.floorsBefore.get(step.stepId) ?? {});
  }

  /**
   * The sketch of `step` as it was last solved after that step, for a solver that cannot solve it from where it was drawn
   * (SolveOptions.solved). A replay solves a sketch step by step from its drawing, so a value changed much later can ask a
   * step for a solution far from what is there. The state comes from the log alone, so that a design opened again solves
   * as it did while it was edited: the designs the path went through since the step was made are looked at, the latest
   * first, each just before a change that can reach the sketch, and the first in which the sketch solved after the step,
   * held by the same constraints (`held`), gives it. Where other constraints held it, its points stand where those put
   * them, and nothing that holds the sketch now would say why.
   *
   * An earlier design's solves are given their own last solved state, or a value changed ten times would start where the
   * first change left it. Those that need it are run after the ones before them, so that each finds what it asks for and
   * a long history does not nest.
   */
  private lastSolved(step: FoldedStep, sketch: string, folded: Folded, held: string): LastSolved | null {
    if (this.unaided) {
      this.unaided.asked = true;
      return null;
    }
    const path = folded.path ?? [];
    const made = path.findIndex(({ entry: e }) => e.kind === "op" && e.stepId === step.stepId);
    if (made < 0) return null;
    const { whole, own } = this.ownSteps(folded, step.stepId, sketch);
    const waiting: (readonly LogEntry[])[] = [];
    let reaches = false, last: LastSolved | null = null;
    for (let i = path.length - 1; i > made && !last; i--) {
      const e = path[i]!.entry;
      // A step made after this one reaches it as a parameter, or in the sketch a projection is from (ownSteps).
      reaches ||= e.kind === "op" ? isParameterCommand(e.command) || own.has(e.stepId) : e.kind === "amend" || e.kind === "retract" ? whole || own.has(e.stepId) : e.kind === "resolution" && whole;
      // The entries of one change are one step back.
      if (!reaches || (e.unit !== undefined && i - 1 > made && path[i - 1]!.entry.unit === e.unit)) continue;
      reaches = false;
      const earlier = path.slice(0, i), was = this.sketchAt(earlier, step.stepId, sketch, true);
      if (was === undefined) waiting.push(earlier);
      else if (was?.held === held) last = was;
    }
    for (const earlier of waiting.reverse()) {
      const was = this.sketchAt(earlier, step.stepId, sketch, false);
      if (was?.held === held) last = was;
    }
    return last;
  }

  /** The sketch after `step` in the design whose path is `path`; null where it did not solve there. With `unaided` its solves
   *  are not given their last solved state, and undefined says that one of them asked for it. */
  private sketchAt(path: readonly LogEntry[], step: string, sketch: string, unaided: boolean): LastSolved | null | undefined {
    const end = path.at(-1)!;
    let known = this.earlierSketches.get(end);
    if (!known) this.earlierSketches.set(end, (known = new Map()));
    const there = known.get(step);
    if (there !== undefined) return there;
    const was = foldPath(path);
    const at = was.steps.findIndex((s) => s.stepId === step);
    const { whole, own } = this.ownSteps(was, step, sketch);
    const back = this.fork();
    if (unaided) back.unaided = { asked: false };
    // The parameters hold for the whole design, wherever they were made.
    const steps = was.steps.filter((s, i) => own.has(s.stepId) || (whole && i <= at));
    const state = back.replay({ ...was, steps }, []);
    // A solver that starts again says nothing of the sketch: the solve that asked is put off with it. A crash of its own
    // comes again each time, and is an answer.
    if (back.threw instanceof SolverRestarting) throw back.threw;
    if (back.unaided?.asked) return undefined;
    const found = state.sketches.get(sketch), solved = back.threw === undefined && found?.report.status === "ok" && state.steps.find((s) => s.stepId === step)?.status === "ok";
    const last = solved ? { model: found.model, held: heldBy(found.model) } : null;
    known.set(step, last);
    return last;
  }

  /** The steps whose changes can reach sketch `sketch` as it is after `step`: its own up to there and the parameters. `whole`: all
   *  steps, since one of its own reads something outside of it (a face it is on, a projected edge, its component). What it
   *  reads may be made later in the log, as by an Edit Sketch of the sketch a projection is from: those steps are of `own` too. */
  private ownSteps(folded: Folded, step: string, sketch: string): { readonly whole: boolean; readonly own: ReadonlySet<string> } {
    const at = folded.steps.findIndex((s) => s.stepId === step);
    const mine = folded.steps.slice(0, at + 1).filter((s) => s.stepId === sketch || s.params["sketch"] === sketch);
    const own = new Set([...mine, ...folded.steps.filter((s) => isParameterCommand(s.command))].map((s) => s.stepId));
    const whole = mine.some((s) => this.producersOf(s, folded).some((p) => !own.has(p)));
    if (!whole) return { whole, own };
    const order = new Map(folded.steps.map((s, i) => [s.stepId, i])), read = [...mine];
    for (const s of read) {
      for (const p of this.producersOf(s, folded)) {
        const i = order.get(p);
        if (i === undefined || own.has(p)) continue;
        // A sketch is read as its last finish leaves it, with all its steps up to there.
        const from = folded.steps[i]!.params["sketch"];
        if (from === sketch) continue;
        for (const t of folded.steps.slice(0, i + 1)) {
          if (own.has(t.stepId) || !(t.stepId === p || (from !== undefined && t.params["sketch"] === from))) continue;
          own.add(t.stepId);
          read.push(t);
        }
      }
    }
    return { whole, own };
  }

  /** profiles.ts crossingRegions of the sketch as it stands, cached by its hash as its profiles are. */
  crossings(sk: Readonly<SketchState>): ReturnType<typeof crossingRegions> {
    let found = this.crossingCache.get(sk.hash);
    if (!found) {
      found = crossingRegions(sk.model, this.profiles(sk));
      this.crossingCache.set(sk.hash, found);
      if (this.crossingCache.size > DISPLAY_CACHE_LIMIT) this.crossingCache.delete(this.crossingCache.keys().next().value!);
    }
    return found;
  }

  /** Solves a sketch model in place through the replayer's solver (for read-only probes such as sketch.sweep on a copy). */
  solveSketch(model: SketchModel, options?: SolveOptions): SolveReport {
    return this.solver.solve(model, options);
  }

  /** A sketch edit tried on a copy of `model`, as a step would run it: the sketch as the edit left it (`drawn`) and as the
   *  solve did (`model`; where it was drawn when the solve fails). Throws what the edit refuses, as a RangeError. */
  trySketchEdit(model: SketchModel, command: SketchEditCommand, params: Record<string, unknown>): { readonly drawn: SketchModel; readonly model: SketchModel; readonly edit: SketchEdit; readonly report: SolveReport } {
    const copy = structuredClone(model), solve: Solve = (m, options) => this.solver.solve(m, options);
    const edit = applySketchEdit(command, params, copy, solve), drawn = structuredClone(copy);
    return { drawn, edit, report: solveEdit(copy, edit, solve, () => model), model: copy };
  }

  /** The profiles of a sketch as it is now, cached by its chain hash (tracing circles is costly, and every snapshot shows
   *  every sketch). A sketch the tracer throws on has none, with the reason. */
  profiles(sk: Readonly<SketchState>): ProfileResult {
    let found = this.profileCache.get(sk.hash);
    if (found) {
      this.profileCache.delete(sk.hash); // most recently used last, so eviction takes the stale ones
    } else {
      try {
        found = findProfiles(sk.model);
      } catch (e) {
        found = { profiles: [], error: `profiles could not be found: ${errorText(e)}` };
      }
    }
    this.profileCache.set(sk.hash, found);
    if (this.profileCache.size > DISPLAY_CACHE_LIMIT) this.profileCache.delete(this.profileCache.keys().next().value!);
    return found;
  }

  /** The profiles of a sketch that `sel` picks. */
  private pastClosing(sk: Readonly<SketchState>, sel: unknown, extent: Extent): string | null {
    const key = hash([sk.hash, sel, extent]);
    let found = this.closingCache.get(key);
    if (found === undefined) found = this.kernel.take({ op: "checkTaper", profiles: this.pickedProfiles(sk, sel), extent });
    this.closingCache.delete(key);
    this.closingCache.set(key, found);
    if (this.closingCache.size > DISPLAY_CACHE_LIMIT) this.closingCache.delete(this.closingCache.keys().next().value!);
    return found;
  }

  private pickedProfiles(sk: Readonly<SketchState>, sel: unknown): Profile[] {
    return selectProfiles(sk.model, this.profiles(sk), sel);
  }

  /** What a step says of the picked regions it builds from pieces, their outlines being cut now (upstream
   *  profile_fallback_notes). Read from the sketch as it stands on every replay, outside the memo. */
  private pieceNotes(step: FoldedStep, folded: Folded, ctx: Ctx): string[] {
    return profileSketches(step.command, step.params).flatMap((id, i) => {
      const sk = ctx.sketches.get(id);
      const given = givenProfiles(step, i);
      if (!sk || !Array.isArray(given) || !given.some(isKeptPick)) return [];
      const outers = this.profiles(sk).profiles.map(outerCurves);
      if (!given.some((x) => isKeptPick(x) && "missing" in profileByCurves(outers, x.curves))) return [];
      const notes: ((sketch: string) => string)[] = [];
      try {
        selectProfiles(sk.model, this.profiles(sk), given, notes);
      } catch {
        return [];
      }
      return notes.map((n) => n(sketchNameOf(ctx, folded, sk.stepId)));
    });
  }

  /** What the constraints of a sketch determine (for display), cached by content. A sketch of more than DETERMINED_MAX points
   *  and radii, or one the solver throws on, shows none. */
  determined(model: SketchModel): Determination | null {
    const solver = this.solver;
    if (!solver.determined || model.points.length + radiusCurves(model) > DETERMINED_MAX) return null;
    return probeCached(this.determinations, hash(serialiseSketch(model)), () => solver.determined!(structuredClone(model)));
  }

  /** A solve of a sketch's 3D curves in place (SketchSolver.solveWires). */
  private wiresSolved(m: SketchModel, moves?: WireMoves): WireSolveReport {
    if (!this.solver.solveWires) throw new RangeError("the sketch's 3D constraints need the sketch solver, which is not loaded");
    return this.solver.solveWires(m, moves);
  }

  /** What the 3D constraints of a sketch leave its 3D curves (sketch.inspect `wires_solve`); null without any, or where the
   *  solver gives no answer. */
  wiresSolve(model: SketchModel): WireSolveReport | null {
    if (!model.wireConstraints?.length) return null;
    return probeCached(this.wireSolves, hash([model.wires, model.wireConstraints]), () => this.wiresSolved(structuredClone(model)));
  }

  /** Which coordinates and radii of a sketch are free (sketch.inspect), cached by content beside `determined`, whose
   *  answer it reuses so only what that left undetermined is asked again, at two poses (kernel/sketch/src/freedoms.rs), counted at
   *  three per open point and two per open radius against FREEDOM_PROBES. Null past that, without a solver that answers
   *  it, or when the solver throws. */
  freedoms(model: SketchModel): Freedoms | null {
    const solver = this.solver;
    if (!solver.freedoms) return null;
    const determined = this.determined(model);
    if (!determined) return null;
    const open = 3 * model.points.filter((p) => !p.fixed && !determined.points.has(p.id)).length + 2 * model.curves.filter((c) => (c.type === "circle" || c.type === "ellipse") && !determined.curves.has(c.id)).length;
    if (open > FREEDOM_PROBES) return null;
    return probeCached(this.freedomCache, hash(serialiseSketch(model)), () => solver.freedoms!(structuredClone(model), determined));
  }

  /** A step that produces a body: memo hit, or build through the kernel; either way the body becomes `name`'s current shape.
   *  `maker` is the body's identity: the step itself for a new body, the body's maker for a step that changes it. */
  private buildBody(step: FoldedStep, ctx: Ctx, key: string, name: string, maker: string, build: () => SweptTool & { applied?: readonly Applied[] }): { result: StepResult } {
    return this.buildBodies(step, ctx, key, [name], () => {
      const made = build();
      return withFlaws({ changes: [{ name, maker, body: made.body, topology: made.topology }], primary: name, ...(made.applied ? { applied: made.applied } : {}) }, made);
    });
  }

  /** A step that changes bodies (a boolean changes its targets and removes its tools): memo hit, or build through the
   *  kernel. The step reports its primary body (its name) and the topology of every body it changed, the primary's first
   *  (StepPart). The memo entry is keyed on the bodies' makers, not their names (`names`, as the step meets them, which its
   *  outcome carries): a rename of a body renames the outcome a hit reuses and rebuilds nothing. */
  private buildBodies(step: FoldedStep, ctx: Ctx, key: string, names: readonly string[], build: () => Outcome): { result: StepResult } {
    const stepComp = ctx.stepComponent.get(step.stepId) ?? step.component ?? ROOT_COMPONENT;
    const settle = (outcome: Outcome): { topology?: Topology; bodies?: StepResult["bodies"] } => {
      if (outcome.absorbed && ctx.threads.length) {
        const byMaker = new Map([...ctx.bodies.values()].map((b) => [b.maker, b]));
        for (const a of outcome.absorbed) {
          const into = byMaker.get(a.into);
          for (const from of a.makers.flatMap((m) => byMaker.get(m) ?? [])) if (into) this.giveThreads(ctx, from, into);
        }
      }
      for (const c of outcome.changes) {
        const prev = ctx.bodies.get(c.name);
        const sameBody = prev !== undefined && prev.maker === c.maker;
        const comp = sameBody ? prev.component : (c.component ?? stepComp);
        const history = ctx.bodyHistory.get(c.name) ?? [];
        // A body stands no earlier in the log than the one it was built on: a fillet rebound onto a later extrude is built
        // right after that extrude, so a step between them reads the fillet's body, not the extrude's sharp one.
        const after = history.reduce((m, h) => Math.max(m, h.order), -Infinity);
        history.push({ order: Math.max(ctx.order.get(step.stepId) ?? Infinity, after), body: c.body, step: step.stepId, maker: c.maker, component: comp });
        ctx.bodyHistory.set(c.name, history);
        if (c.motion) this.carry(ctx, c.maker, { order: history.at(-1)!.order, step: step.stepId, m: c.motion });
        if (c.body) {
          ctx.bodies.set(c.name, { body: c.body, step: step.stepId, maker: c.maker, component: comp, ...(sameBody && prev.transferred ? { transferred: true } : {}) });
          if (c.topology) ctx.topologyOf.set(c.body, c.topology);
          ctx.makers.set(c.maker, c.name);
          ctx.consumed.delete(c.name);
        } else {
          ctx.bodies.delete(c.name);
          ctx.consumed.set(c.name, step.stepId);
        }
      }
      ctx.stepHash.set(step.stepId, key);
      ctx.applied.set(step.stepId, outcome.applied ?? []);
      if (outcome.threads?.length) ctx.threads.push(...outcome.threads);
      if (outcome.paint) ctx.importedPaint.set(step.stepId, outcome.paint);
      const { weighs } = outcome;
      if (weighs) materialsAt(ctx, step.stepId, (t) => giveLinked(t, step.stepId, outcome.primary!, weighs));
      if (outcome.split) this.settleSplit(step, ctx, outcome.split, outcome.changes[0]!.maker, stepComp);
      const built = outcome.changes.filter((c) => c.body && c.topology);
      const primary = built.find((c) => c.name === outcome.primary);
      if (!primary) return {};
      const { topology, parts } = stepParts([primary, ...built.filter((c) => c !== primary)] as StepChange[], (maker) => ctx.motions.get(maker)?.length ?? 0);
      ctx.bodyOfStep.set(step.stepId, { body: primary.body!, name: primary.name, topology, hash: key, parts });
      ctx.makerOf.set(step.stepId, primary.maker);
      return { topology, ...(parts.length > 1 ? { bodies: parts.map((p) => ({ name: p.name, maker: p.maker, topology: p.topology })) } : {}) };
    };
    const resultOf = (outcome: Outcome, made: { topology?: Topology; bodies?: StepResult["bodies"] }, memoHit: boolean): StepResult => ({
      stepId: step.stepId,
      command: step.command,
      status: "ok",
      ...(made.topology ? { bodyName: outcome.primary!, topology: made.topology } : {}),
      ...(made.bodies ? { bodies: made.bodies } : {}),
      ...(outcome.warning ? { warning: outcome.warning } : {}),
      ...(outcome.landRefusal ? { landRefusal: outcome.landRefusal } : {}),
      ...(outcome.threads?.some((t) => !t.plain) ? { threads: outcome.threads.filter((t) => !t.plain) } : {}),
      ...(outcome.radiusApplied !== undefined ? { radiusApplied: outcome.radiusApplied } : {}),
      ...(outcome.repaired ? { repaired: outcome.repaired } : {}),
      memoHit,
    });
    const memoKey = key;
    const hit = this.memoGet(step.stepId, memoKey);
    const cached = hit?.outcome;
    if (hit && cached && hit.result.status === "ok") {
      const outcome = renamedOutcome(cached, hit.names ?? names, names);
      const lost = overtaken(step, ctx, outcome);
      if (lost) return stepFailed(step, lost);
      return { result: resultOf(outcome, settle(outcome), true) };
    }
    // A build that failed fails again on the same inputs: it is cached too, so a failing step (a kernel trap
    // among them) does not run again on every later replay. Its message names the bodies, so a rename builds it again.
    if (hit?.result.status === "failed" && canonical(hit.names ?? []) === canonical(names)) return { result: { ...hit.result, memoHit: true } };
    const crashing = `build ${memoKey}`;
    if (this.crashes.knows(() => crashing)) return stepFailed(step, CRASHES, { crash: this.crashes.said(() => crashing) ?? CRASHES });
    this.crashes.blame(crashing);
    try {
      const outcome = build();
      // Measured as part of the build, so reads never call the kernel: a body the kernel cannot measure is a
      // failed (and cached) build like any other, and the body before it stays.
      for (const c of outcome.changes) if (c.body) this.measure(c.body);
      const lost = overtaken(step, ctx, outcome);
      if (lost) {
        // The build is cached, not the refusal: it depends on the order of the steps, which a hit checks again.
        this.memoSet(step.stepId, memoKey, { result: { stepId: step.stepId, command: step.command, status: "ok", memoHit: false }, outcome, names, gen: this.gen });
        return stepFailed(step, lost);
      }
      const result = resultOf(outcome, settle(outcome), false);
      this.memoSet(step.stepId, memoKey, { result, outcome, names, gen: this.gen });
      return { result };
    } catch (e) {
      unlessStopped(e);
      const result: StepResult = { ...stepFailed(step, describe(e), faultOf(e)).result, ...(e instanceof NotPorted ? { cause: "not_ported" as const } : {}) };
      this.memoSet(step.stepId, memoKey, { result, names, gen: this.gen });
      return { result };
    }
  }

  /** A body a step names, as it stands at the step's place in the log (bodyEntryAt: replay may run the step after a later
   *  step on the body): by its maker (what the step recorded when it landed, so a rename does not move it), else by the
   *  name in its params (a log written by hand). */
  private namedBody(ctx: Ctx, maker: string | undefined, name: unknown, at: string): ResolvedBody | { error: string } {
    const gone = (n: string, by: string | undefined) => ({ error: `body ${n} is gone: step ${by ?? ctx.consumed.get(n)} removed it` });
    if (maker !== undefined) {
      const n = ctx.makers.get(maker);
      const e = n === undefined ? undefined : bodyEntryAt(ctx, n, at);
      if (n !== undefined && e?.body && e.maker === maker) return { name: n, body: e.body, step: e.step, maker, component: e.component };
      if (n !== undefined && e && !e.body) return gone(n, e.step);
      return { error: `the body step ${maker} made is not in the design (the step is off the path or did not build)` };
    }
    if (typeof name !== "string") return { error: "a body name" };
    const e = bodyEntryAt(ctx, name, at);
    if (e?.body) return { name, body: e.body, step: e.step, maker: e.maker, component: e.component };
    return e ? gone(name, e.step) : { error: `no body ${name}` };
  }

  /** The bodies a join, cut or intersect extrude or thicken applies to (extrudeScope), less the surface bodies none of them
   *  acts on (upstream apply_traced_with, #12326, #17587): a join that names no target leaves every surface body alone, a
   *  cut that names none leaves them alone when it has a solid to cut (and otherwise each one its tool misses, applyTool),
   *  and a thicken leaves its own surface (made by step `source`) alone unless it names it. Any other surface body is
   *  refused, naming it: a join, cut or intersect needs a solid. A cut or intersect with no body before it fails; a join
   *  left with none makes a new body. */
  private boolScope(step: FoldedStep, folded: Folded, ctx: Ctx, operation: BooleanOperation, source?: string): BoolScope | { result: StepResult } {
    const fail = (error: string) => stepFailed(step, error);
    const scope = this.extrudeScope(step, folded, ctx, operation);
    if ("result" in scope) return scope;
    const { named } = scope;
    if (!scope.targets.length) return operation === "join" ? scope : fail(`no body to ${operation}: the design has no body before this step`);
    const targets = this.solidScope(scope.targets, named, operation, source);
    if (typeof targets === "string") return fail(targets);
    if (!targets.length && operation === "intersect") return fail("there is no body to cut or intersect");
    return { targets, named, left: operation === "cut" ? meshesLeft(scope.targets, targets) : [] };
  }

  /** `targets` less the surface bodies a boolean that `named` them or not leaves alone (boolScope; an emboss's and an
   *  engrave's scope too, as upstream's apply_traced takes theirs), or the refusal of the first surface body it can't. */
  private solidScope(scope: readonly ResolvedBody[], named: boolean, operation: BooleanOperation, source?: string): ResolvedBody[] | string {
    const surface = (b: ResolvedBody) => this.isSurface(b.body);
    const cutsSolids = operation === "cut" && !named && scope.some((b) => !surface(b));
    const targets: ResolvedBody[] = [];
    for (const b of scope) {
      if (!surface(b)) targets.push(b);
      else if ((operation === "join" && !named) || cutsSolids || (!named && b.maker === source)) continue;
      else if (operation === "cut" && !named) targets.push(b);
      else return surfaceRefusal(b, operation);
    }
    return targets;
  }

  /** Whether a body is a surface body whose faces close (a stitch's or a revolve's `stays_surface`): no solid, no open edge. */
  closedShell(body: Body): boolean {
    return !isMeshBody(body) && !this.measure(body).closed && this.kernel.take({ op: "openEdges", body }) === 0;
  }

  /** Whether a body is no solid to join, cut or intersect: a surface body (open edges), or a mesh body, closed or not. */
  private isSurface(body: Body): boolean {
    return isMeshBody(body) || !this.measure(body).closed;
  }

  /** Whether a cut's tool meets `target`, which an unnamed cut may hold as a surface body it leaves alone when missed
   *  (solidScope): the kernel cannot measure a mesh body against a solid, so a mesh is met when the boxes overlap. */
  private toolMeets(target: Body, tool: Body): boolean {
    if (!isMeshBody(target)) return this.kernel.take({ op: "meets", a: target, b: tool });
    const a = this.measure(target).bbox, b = this.measure(tool).bbox;
    return [0, 1, 2].every((k) => a.min[k]! <= b.max[k]! + MIN_LENGTH_MM && b.min[k]! <= a.max[k]! + MIN_LENGTH_MM);
  }

  /** Upstream mesh_left_alone (#36141): what a cut that names no body and removes nothing says of the first mesh body it
   *  left alone whose box one of the tools comes into: `toolsIn` gives them in that body's own coordinates. */
  private meshNear(scope: BoolScope, toolsIn: (mesh: ResolvedBody) => readonly Body[]): string | null {
    const mesh = scope.left?.find((b) => toolsIn(b).some((t) => this.toolMeets(b.body, t)));
    return mesh ? `it comes near a mesh, which it leaves alone: \`${mesh.name}\` is a mesh body, and a cut needs a solid: use Convert Mesh to make it a solid first` : null;
  }

  /** The bodies a join, cut or intersect extrude applies to (upstream extrude_from): the targets it recorded or names;
   *  else, for a join from a sketch on a body's face, that body; else every body standing before the step in the log. */
  private extrudeScope(step: FoldedStep, folded: Folded, ctx: Ctx, operation: BooleanOperation, faceRule = true): { targets: ResolvedBody[]; named: boolean } | { result: StepResult } {
    const p = step.params;
    const stepComp = ctx.stepComponent.get(step.stepId) ?? step.component ?? ROOT_COMPONENT;
    const decided = step.decided?.["targets"];
    const names = Array.isArray(p["targets"]) ? (p["targets"] as unknown[]) : undefined;
    // The bodies are read by what the step recorded, so one it does not name would change, or be left out, unseen.
    if (targetsDamaged(step)) return stepFailed(step, `the target bodies the step recorded are not those it names (${names?.length ? names.join(", ") : "none"}): the file is damaged; amend the step's targets`);
    if (Array.isArray(decided) || names?.length) {
      const out: ResolvedBody[] = [];
      for (const [i, x] of (Array.isArray(decided) ? decided : names!).entries()) {
        const b = Array.isArray(decided) ? this.namedBody(ctx, typeof x === "string" ? x : undefined, names?.[i], step.stepId) : this.namedBody(ctx, undefined, x, step.stepId);
        if ("error" in b) return stepFailed(step, `target ${i + 1}: ${b.error}`);
        if (!out.some((o) => o.maker === b.maker)) out.push(b);
      }
      return { targets: out, named: true };
    }
    if (faceRule && operation === "join" && p["all_bodies_touched"] !== true) {
      const face = this.faceBody(folded, ctx, p["sketch"], step.stepId);
      // Upstream: a join from a face takes that face's body and, To Object, the body `to` lies on.
      const to = face ? this.toBody(step, folded, ctx) : null;
      if (face) {
        return { targets: to && to.maker !== face.maker ? [face, to] : [face], named: true };
      }
    }
    // Every body in the step's component as it stands at the step's place, in the order their makers come in the log (a
    // join that meets none joins the first, upstream's document order). Bodies in other components are out of scope.
    return { targets: this.bodiesIn(ctx, stepComp, step.stepId), named: false };
  }

  /** The bodies of `component` as they stand at step `at`, in the order their makers come in the log. */
  private bodiesIn(ctx: Ctx, component: string, at: string): ResolvedBody[] {
    const all: ResolvedBody[] = [];
    for (const name of ctx.bodyHistory.keys()) {
      const e = bodyEntryAt(ctx, name, at);
      if (e?.body && e.component === component) all.push({ name, body: e.body, step: e.step, maker: e.maker, component: e.component });
    }
    return all.sort((a, b) => (ctx.order.get(a.maker) ?? Infinity) - (ctx.order.get(b.maker) ?? Infinity) || (a.maker < b.maker ? -1 : a.maker > b.maker ? 1 : 0));
  }

  /**
   * Where an extrude runs (extent.ts extrudeSpan) at its place in the log: To Object's level read from its face (a flat
   * face parallel to the sketch: a slanted or curved one is refused, upstream's words), its corner or its point, and
   * Through All's reach from the bodies in its scope (its targets; every body before it for a new body). A face or corner
   * that is gone makes the step a conflict, as an emboss's face does; a retract of it retracts the step.
   */
  private extrudeSpanOf(step: FoldedStep, folded: Folded, ctx: Ctx, frame: Frame, operation: string, scope: { targets: readonly ResolvedBody[] } | null): { span: Extract<Extent, { type: "span" }>; toLevel?: number } | { result: StepResult } {
    const p = step.params;
    const base = { stepId: step.stepId, command: step.command };
    const failed = (error: string) => stepFailed(base, error);
    const level = (q: Vec3) => dot([q[0] - frame.origin[0], q[1] - frame.origin[1], q[2] - frame.origin[2]], frame.normal);
    // `frame` is in the step's component's coordinates: a face, corner or body of another component is read where its
    // placement puts it (A2, live), and the span it gives keys the memo.
    const reader = readerOf(ctx, step);
    let toLevel: number | undefined;
    if (p["to"] !== undefined) {
      const to = parseToObject(p["to"]);
      if (!to) return failed("to must be a point [x, y, z], {face: {step, role}} or {vertex: {step, role}}");
      if ("point" in to) toLevel = level(to.point);
      else {
        const located = "face" in to ? this.locateFace(step, to.face, folded, ctx) : this.locateVertex(step, to.vertex, folded, ctx);
        if ("retracted" in located) {
          ctx.onPath.delete(step.stepId);
          return stepRetracted(base);
        }
        if ("result" in located) return located;
        // The placement recorded at the pick (upstream PickedPlacement), for a reader in the root too.
        const rel = this.pickedFrame(ctx, pickedPlacement(folded, step, "face" in to ? to.face : to.vertex, "to_placement"), reader, located.component);
        if ("point" in located) toLevel = level(rel ? applyPoint(rel, located.point) : located.point);
        else {
          const own = located.geometry.plane;
          const plane = own && rel ? { origin: applyPoint(rel, own.origin), normal: applyDir(rel, own.normal) } : own;
          if (!plane || Math.abs(dot(plane.normal, frame.normal)) < 1 - 1e-9) return failed(TO_NOT_PARALLEL);
          toLevel = level(plane.origin);
        }
      }
    }
    let bodies: { min: Vec3; max: Vec3 }[] = [];
    if (readsModel(p)) {
      const all = scope ?? this.extrudeScope(step, folded, ctx, "cut", false);
      if ("result" in all) return all;
      bodies = all.targets.map((t) => {
        const rel = relativeFrame(ctx, reader, t.component);
        return (rel ? this.measurePlaced(t.body, rel) : this.measure(t.body)).bbox;
      });
    }
    const r = extrudeSpan(p, operation, frame.origin, frame.normal, toLevel === undefined ? { bodies } : { toLevel, bodies });
    return "error" in r ? failed(r.error) : { ...r, ...(toLevel === undefined ? {} : { toLevel }) };
  }

  /** The body an extrude's `to` face or corner is on, as it stands at the step's place; null for a point, or none. */
  private toBody(step: FoldedStep, folded: Folded, ctx: Ctx): ResolvedBody | null {
    const to = parseToObject(step.params["to"]);
    const ref0 = to && "face" in to ? to.face : to && "vertex" in to ? to.vertex : null;
    if (!ref0) return null;
    const res = folded.resolutions.get(conflictKey(step.stepId, ref0));
    const ref = res && "rebind" in res ? res.rebind : ref0;
    const producer = ctx.bodyOfStep.get(ref.step);
    if (!producer) return null;
    const part = partOf(producer, to && "face" in to ? "faces" : "vertices", ref);
    const b = this.namedBody(ctx, part.maker, part.name, step.stepId);
    return "error" in b ? null : b;
  }

  /** A corner an extrude runs to (`to: {vertex}`), as locateFace finds a face: its point on the step's body, while the body
   *  as it stands still has a corner there; a corner that is gone is a conflict a rebind or a retract answers. */
  private locateVertex(step: FoldedStep, vertex: EntityRef, folded: Folded, ctx: Ctx): { retracted: true } | { result: StepResult } | { ref: EntityRef; point: Vec3; maker: string; component: string } {
    const base = { stepId: step.stepId, command: step.command };
    let ref = vertex;
    const resolution = folded.resolutions.get(conflictKey(step.stepId, vertex));
    if (resolution && "retract" in resolution) return { retracted: true };
    if (resolution && "rebind" in resolution) ref = resolution.rebind;
    const conflictOf = (candidates: readonly string[], error: string) => stepConflict(step, vertex, candidates, error);
    if (!ctx.onPath.has(ref.step)) return conflictOf([], `the corner's step ${ref.step} is not on the path`);
    const producer = this.builtAt(ctx, ref.step, step.stepId);
    if (!producer) return stepSkipped(base, `producer step ${ref.step} did not build`);
    const corners = producer.topology.vertices ?? [];
    const info = corners.find((v) => (ref.role !== undefined ? v.role === ref.role : v.index === ref.index));
    if (!info) return conflictOf(corners.map((v) => v.role), `corner ${ref.role ?? ref.index} does not exist on step ${ref.step}`);
    const part = partOf(producer, "vertices", ref);
    const removedBy = removedBefore(ctx, part.name, part.maker, step.stepId);
    if (removedBy) return conflictOf([], `corner ${info.role} of step ${ref.step} is on ${part.name}, which step ${removedBy} removed: name a corner of that step's result`);
    const now = bodyAt(ctx, part.name, step.stepId) ?? part.body;
    const near = (q: Vec3) => Math.hypot(q[0] - info.point[0], q[1] - info.point[1], q[2] - info.point[2]) <= 1e-6;
    if (now !== part.body && !(this.kernel.take({ op: "topology", body: now }).vertices ?? []).some((v) => near(v.point))) {
      return conflictOf(corners.filter((v) => (this.kernel.take({ op: "topology", body: now }).vertices ?? []).some((w) => Math.hypot(w.point[0] - v.point[0], w.point[1] - v.point[1], w.point[2] - v.point[2]) <= 1e-6)).map((v) => v.role), `corner ${info.role} of step ${ref.step} is no longer on ${part.name}: a later step changed it`);
    }
    // In the coordinates of the corner's own component, as locateFace's face.
    return { ref, point: info.point, maker: part.maker, component: componentOfBody(ctx, part.name, step.stepId) };
  }

  /** The body a sketch's face is on, as it stands now (after the sketch's face resolution), or null for a sketch on a plane. */
  faceBody(folded: Folded, ctx: Ctx, sketch: unknown, at: string): ResolvedBody | null {
    const create = folded.steps.find((s) => s.stepId === sketch && s.command === "sketch.create");
    const face = create ? parseFacePlane(create.params["plane"]) : null;
    if (!create || !face) return null;
    const res = folded.resolutions.get(conflictKey(create.stepId, face));
    const ref = res && "rebind" in res ? res.rebind : face;
    const producer = ctx.bodyOfStep.get(ref.step);
    if (!producer) return null;
    const part = partOf(producer, "faces", ref);
    const b = this.namedBody(ctx, part.maker, part.name, at);
    return "error" in b ? null : b;
  }

  /** An operand of a boolean: the body with each face's role, qualified by the body's maker unless the role already is (a
   *  face keeps the name it got first through every later boolean, as upstream's `F<feature>:<role>`). */
  private roled(ctx: Ctx, t: ResolvedBody): RoledBody {
    const faceRoles: string[] = [];
    for (const f of ctx.topologyOf.get(t.body)?.faces ?? []) faceRoles[f.index] = qualified(ctx, f.role) ? f.role : `${t.maker}:${f.role}`;
    return { body: t.body, faceRoles };
  }

  /** The placement a read by a step of `reader` of `source`'s geometry goes through: the one the step recorded when it
   *  was made (`recorded`, frozen at the pick: frames.ts pickFrame and toPickFrame), else the live one (relativeFrame);
   *  null for the identity, or for a read within one component. */
  private pickedFrame(ctx: Ctx, recorded: unknown, reader: string, source: string, path?: readonly string[]): Mat34 | null {
    const pinned = recordedFrame(recorded);
    if (reader === source || !pinned) return relativeFrame(ctx, reader, source, path);
    // As upstream source_to_author: the placement a frozen read names must still be there (a missing or reparented
    // source fails rather than silently reading another).
    if (path) sourceWorld(ctx.occurrences, source, path);
    return isIdentityMat(pinned) ? null : pinned;
  }

  /** The placements a pipe or a sweep of a step of `consumer` reads its sketches through (upstream ReadFrames::of and
   *  ReadFrames::relative): with the frame it captured when it was made (`decided.profile_frame`, taken against the
   *  common ancestor of `consumer` and the first of `owners`, its profile's or path's component), inv(captured) · (the
   *  sketch's component in that ancestor, live), while every one of `owners` shares that ancestor; else each live
   *  (relativeFrame). Null for the identity. */
  private readFrames(step: FoldedStep, ctx: Ctx, consumer: string, owners: readonly string[]): (owner: string) => Mat34 | null {
    const captured = recordedFrame(step.decided?.["profile_frame"]);
    const ancestor = commonAncestor(ctx.occurrences, consumer, owners[0] ?? ROOT_COMPONENT);
    const use = captured !== null && owners.every((o) => commonAncestor(ctx.occurrences, consumer, o) === ancestor);
    return (owner) => {
      if (!use) return relativeFrame(ctx, consumer, owner);
      ctx.placementsRead = true;
      const m = mulMat(invertRigid(captured), transformIn(ctx.occurrences, owner, ancestor));
      return isIdentityMat(m) ? null : m;
    };
  }

  /** The placement an extrude or a surface extrude of a step of `consumer` reads `owner`'s sketch through: with the frame
   *  it captured when it was made (`decided.profile_frame`, frames.ts profileFrame), inv(captured) · (the sketch's
   *  component in their lowest common component, live), so the body follows the sketch's component and not its own;
   *  else live. The captured frame applies only while the To object, when it is another component's, shares that
   *  ancestor (upstream ReadFrames::of): else each is read live. Null for the identity. */
  private profileRel(step: FoldedStep, folded: Folded, ctx: Ctx, consumer: string, owner: string): Mat34 | null {
    if (consumer === owner) return null;
    const captured = recordedFrame(step.decided?.["profile_frame"]);
    if (!captured) return relativeFrame(ctx, consumer, owner);
    const ancestor = commonAncestor(ctx.occurrences, consumer, owner);
    const to = step.command === "solid.extrude" ? this.toBody(step, folded, ctx) : null;
    if (to && to.component !== consumer && commonAncestor(ctx.occurrences, consumer, to.component) !== ancestor) return relativeFrame(ctx, consumer, owner);
    ctx.placementsRead = true;
    const m = capturedProfileRel(ctx, captured, consumer, owner);
    return isIdentityMat(m) ? null : m;
  }

  /** roled, the body moved into component `frame`'s coordinates from its own (relativeFrame): a boolean's operand of
   *  another component, where that component's placement puts it. The kernel's transform keeps the order of faces, so
   *  the roles stay on their faces. */
  private roledIn(ctx: Ctx, t: ResolvedBody, frame: string): RoledBody {
    const own = this.roled(ctx, t);
    const m = relativeFrame(ctx, frame, t.component);
    return m ? { body: this.placedBody(t.body, m), faceRoles: own.faceRoles } : own;
  }

  /** What a step leaves that makes a tool from `shape`: the bodies of `scope` with the tool applied as `operation` says, or
   *  a body of its own when it makes a new one, or joins and there is nothing to join. `tool` is told which, as the walls of a
   *  body of its own are limited as a new one's whatever the operation says: the memo holds it by its shape. */
  private ownBodyOrApplied(step: FoldedStep, folded: Folded, ctx: Ctx, operation: BooleanOperation | "new", scope: BoolScope | null, shape: readonly unknown[], tool: (use: BooleanOperation | "new") => SweptTool): { result: StepResult } {
    if (!scope || operation === "new" || (operation === "join" && !scope.targets.length)) {
      const { name, taken } = newBodyName(step, ctx, folded);
      return taken ? stepFailed(step, taken) : this.buildBody(step, ctx, hash(shape), name, step.stepId, () => tool("new"));
    }
    const key = hash([...shape, operation, scope.named, scope.targets.map((t) => [t.maker, ctx.stepHash.get(t.step) ?? ""]), ...crossKeys(ctx, readerOf(ctx, step), scope.targets), ...leftKey(ctx, scope)]);
    return this.buildBodies(step, ctx, key, scopeNames(scope), () => {
      const made = tool(operation);
      return withFlaws(saying(made.refused, () => this.applyTool(ctx, step, operation, made, scope)), made);
    });
  }

  /** Upstream's join, cut and intersect of an extruded tool with its targets. A join joins the targets the tool meets into
   *  the first of them (the first target when it meets none: the tool joins as a separate piece, as upstream, which says
   *  so) and removes the others, refusing one that would go from other placements too (losesPlacements); a cut cuts each
   *  target the tool meets and removes one it cuts away whole; an intersect keeps of each target what lies in the tool,
   *  and removes a body it does not meet, except a named target, whose empty intersection is an error. The
   *  tool's faces are named `<body maker>:<extrude step>:<role>` on each body they land on (upstream `F<feature>:<role>`,
   *  with the body: a cut across two bodies names each pocket's faces apart), so no face of the result takes the name of
   *  one of the body's own faces. */
  private applyTool(ctx: Ctx, step: FoldedStep, operation: BooleanOperation, tool: { body: Body; topology: Topology }, scope: BoolScope, emboss?: "emboss" | "deboss" | "engrave", toolFrame: string = readerOf(ctx, step)): Outcome {
    const { targets, named } = scope;
    const thicken = step.command === "surface.thicken";
    const applied: Pick<Outcome, "applied"> = operation === "intersect" ? {} : { applied: [{ kind: "tool", label: step.stepId, component: toolFrame, op: operation, on: appliedOn(ctx, step, scope), tools: [{ body: tool.body, faceRoles: rolesByIndex(tool.topology) }] }] };
    // The tool is built in component `toolFrame`'s coordinates (the step's own unless the caller says): a target of
    // another component gets it moved into its own (A2, upstream ToolFrames::install), where the placements put it.
    const toolIn = (t: ResolvedBody): Body => {
      const m = relativeFrame(ctx, t.component, toolFrame);
      return m ? this.placedBody(tool.body, m) : tool.body;
    };
    const toolOn = (t: ResolvedBody): RoledBody => {
      const faceRoles: string[] = [];
      for (const f of tool.topology.faces) faceRoles[f.index] = `${t.maker}:${step.stepId}:${f.role}`;
      return { body: toolIn(t), faceRoles };
    };
    if (operation === "join") {
      const met = targets.filter((t) => this.kernel.take({ op: "meets", a: t.body, b: toolIn(t) }));
      const first = met[0] ?? targets[0]!;
      const others = met.filter((t) => t !== first);
      // Upstream refuses this in Combine alone; here every join does (owner, 2026-12-23).
      const lost = others.find((t) => losesPlacements(ctx.occurrences, t.component, first.component));
      if (lost) throw new Error(losesPlacementsText(step.command, lost.name));
      const made = this.kernel.take({ op: "boolean", operation: "join", target: this.roled(ctx, first), tools: [toolOn(first), ...others.map((t) => this.roledIn(ctx, t, first.component))] });
      // Upstream note_join_apart (#4434): a join that meets nothing still joins, to the first target as a separate piece.
      const apart = !met.length && made.pieces > 1;
      // Upstream #34754: a join whose material lies inside the body already changes nothing, and says so.
      const alone = emboss === "emboss" && made.body ? this.embossApart(first.name, made.body, [first.body, ...others.map((t) => this.roledIn(ctx, t, first.component).body)]) : null;
      const nothing = met.length > 0 && !others.length && made.body !== null && this.sameVolume(first.body, made.body);
      const warnings = [
        // An emboss has no operation to pick, so no New Body to point to (upstream note_join_apart's hint, which gives a rib
        // or a web none either, #23673).
        ...(apart ? [`the joined piece doesn't touch \`${first.name}\`, so \`${first.name}\` is now in ${made.pieces} separate pieces${emboss || WALL_COMMANDS.has(step.command) ? "" : " (New Body makes it a body of its own)"}`] : made.pieces > 1 ? [piecesWarning(first.name, made.pieces)] : []),
        ...(nothing ? [emboss === "emboss" ? embossChangedNothing(emboss) : joinAddsNothing(first.name, isPrimitive(step.command) || thicken ? "check where it lies, the direction and the size" : "check where its profile lies, the direction and the distance")] : []),
      ];
      return {
        changes: [{ name: first.name, maker: first.maker, body: made.body, topology: made.topology }, ...others.map((t) => ({ name: t.name, maker: t.maker, body: null }))],
        primary: first.name,
        ...(warnings.length ? { warning: warnings.join("; ") } : {}),
        ...(others.length ? { absorbed: [{ into: first.maker, makers: others.map((t) => t.maker) }] } : {}),
        ...(alone ? { landRefusal: alone } : {}),
        ...applied,
      };
    }
    const changes: Outcome["changes"][number][] = [];
    const warnings: string[] = [];
    for (const t of targets) {
      const meets = this.toolMeets(t.body, toolIn(t));
      if (!meets && operation === "cut") continue;
      // A surface body left in a cut's scope (boolScope) is cut only by a tool that misses it, which leaves it alone.
      if (this.isSurface(t.body)) throw new KernelFailure("boolean", surfaceRefusal(t, operation), step.command);
      const made = meets ? this.kernel.take({ op: "boolean", operation, target: this.roled(ctx, t), tools: [toolOn(t)] }) : null;
      if (!made?.body && operation === "intersect" && named) throw new KernelFailure("boolean", emptyIntersection(t.name, thicken ? "check that the thickened surface overlaps" : "check that the profile overlaps"), step.command);
      changes.push({ name: t.name, maker: t.maker, body: made?.body ?? null, ...(made?.body ? { topology: made.topology } : {}) });
      if (made && made.pieces > 1) warnings.push(piecesWarning(t.name, made.pieces));
    }
    // Upstream #9969: a cut whose tool lies clear of every target (a profile beside the body, a distance that stops short,
    // the wrong direction) changes nothing, and says so.
    const kept = (c: Outcome["changes"][number]) => c.body !== null && this.sameVolume(targets.find((t) => t.maker === c.maker)!.body, c.body);
    // Upstream #10940: a deboss whose tool lies clear of the body says so in its own words; a thicken's says what
    // upstream's warn_empty_cut says for it (fa54c63e77, #30117).
    if (operation === "cut" && changes.every(kept)) {
      warnings.push(emboss === "engrave" ? "the engrave removes no material; check where its curves lie, which side of the face the sketch is on, and the targets" : emboss ? embossChangedNothing(emboss) : thicken ? "the cut removes no material; check that the thickened surface overlaps a body" : "the cut removes no material; check where its profile lies, the direction and the distance");
      const mesh = this.meshNear(scope, (b) => [toolIn(b)]);
      if (mesh) warnings.push(mesh);
    }
    // Upstream note_cut_removed: a cut that covers a whole body takes it out of the design, almost never what a cut means.
    const gone = operation === "cut" ? changes.filter((c) => !c.body) : [];
    if (gone.length) warnings.push(`the ${emboss ?? "cut"} removes all of ${backticked(gone)}`);
    const primary = changes.find((c) => c.body)?.name;
    return { changes, ...(primary ? { primary } : {}), ...(warnings.length ? { warning: warnings.join("; ") } : {}), ...applied };
  }

  /**
   * Upstream solid.emboss (crates/doc/src/eval_more.rs, Emboss): the profiles, placed by the offsets and the angle, raised
   * `depth` from the sketch's plane and joined to the targets (emboss), or sunk `depth` into them and cut (deboss), as an
   * extrude's join or cut applies its tool (applyTool); with `face`, laid on that face of its body instead (embossOnFace,
   * embossOnWall). With no face, a sketch tangent to a cylinder wall the profiles reach wraps them round it
   * (inferWrapTarget, wrapOnWall).
   */
  private emboss(step: FoldedStep, folded: Folded, ctx: Ctx, noSketch: () => { result: StepResult }): { result: StepResult } {
    const p = step.params;
    const base = { stepId: step.stepId, command: step.command };
    const failed = (error: string) => stepFailed(base, error);
    const target = ctx.sketches.get(String(p["sketch"]));
    if (!target) return noSketch();
    if (!target.finished) return stepSkipped(base, "sketch is not finished or did not solve");
    const depth = p["depth"];
    if (!(typeof depth === "number" && Number.isFinite(depth) && depth >= MIN_LENGTH_MM)) return failed(`the emboss depth must be a finite number of at least ${MIN_LENGTH_MM} mm`);
    const mode = p["mode"] ?? "emboss";
    if (mode !== "emboss" && mode !== "deboss") return failed(`unknown mode ${JSON.stringify(mode)} (emboss or deboss)`);
    const place: number[] = [];
    for (const k of ["offset_x", "offset_y", "angle"]) {
      const v = p[k] ?? 0;
      if (!(typeof v === "number" && Number.isFinite(v))) return failed(`${k} must be a finite number`);
      place.push(v);
    }
    const [dx, dy, angle] = place as [number, number, number];
    const deboss = mode === "deboss";
    const recorded = givenProfiles(step);
    const profiles = () => placeProfiles(this.pickedProfiles(target, recorded), dx, dy, angle);
    const shape = [step.stepId, depth, mode, dx, dy, angle, recorded, ctx.stepHash.get(target.stepId) ?? ""];
    const face = parseFaceRef(p["face"]);
    if (p["face"] !== undefined && !face) return failed("face must be {step, role} or {step, index}");
    if (face) {
      const located = this.locateFace(step, face, folded, ctx);
      if ("retracted" in located) {
        ctx.onPath.delete(step.stepId);
        return stepRetracted(base);
      }
      if ("result" in located) return located;
      const body = this.namedBody(ctx, located.part.maker, located.part.name, step.stepId);
      if ("error" in body) return failed(`the face's body: ${body.error}`);
      // A face of a surface body is no solid to raise onto or sink into (upstream apply_traced refuses a named surface).
      if (this.isSurface(body.body)) return failed(surfaceRefusal(body, deboss ? "cut" : "join"));
      // Upstream: an emboss on a picked face keeps that face's body as its one target.
      const decided = step.decided?.["targets"];
      const names = Array.isArray(p["targets"]) ? (p["targets"] as unknown[]) : undefined;
      if (Array.isArray(decided) ? decided.length !== 1 || decided[0] !== body.maker : names !== undefined && (names.length !== 1 || names[0] !== body.name)) {
        return failed(`an emboss on a face keeps the face's body, ${body.name}, as its one target`);
      }
      // The face's body is worked in its own component's coordinates: the sketch is taken there, where the placements
      // put it (A2, live), and the face's point and the body stay as they are.
      const sketchRel = relativeFrame(ctx, body.component, target.component);
      const frame = sketchRel ? placeFrame(sketchRel, target.frame) : target.frame;
      const key = hash([...shape, "face", located.ref, located.at, body.maker, ctx.stepHash.get(body.step) ?? "", ...(sketchRel ? [["sketch frame", placementKey(sketchRel)]] : [])]);
      return this.buildBodies(step, ctx, key, [body.name], () => this.embossOnFace(ctx, step, body, located.at, located.info.role, frame, profiles(), depth, deboss));
    }
    const all = this.extrudeScope(step, folded, ctx, deboss ? "cut" : "join", false);
    if ("result" in all) return all;
    const solids = this.solidScope(all.targets, all.named, deboss ? "cut" : "join");
    if (typeof solids === "string") return failed(solids);
    const scope = { targets: solids, named: all.named };
    if (!scope.targets.length) return failed("there is no body to emboss: the design has no body before this step");
    // With no face the tool is built in the sketch's component (upstream), and each target of another component reads it
    // where the placements put it (applyTool).
    const key = hash([...shape, scope.named, scope.targets.map((t) => [t.maker, ctx.stepHash.get(t.step) ?? ""]), ...crossKeys(ctx, target.component, scope.targets)]);
    return this.buildBodies(step, ctx, key, scope.targets.map((t) => t.name), () => {
      const placed = profiles();
      // A deboss with only surface bodies in scope keeps them (solidScope), but a wall to wrap onto is a solid's. The walls
      // are looked for on the targets as the sketch's component sees them.
      const seen = this.seenFrom(ctx, target.component, scope.targets.filter((t) => !this.isSurface(t.body)));
      const wrap = this.inferWrapTarget(seen.map((v) => v.seen), target.frame, placed, deboss ? -depth : depth);
      if (wrap) {
        const back = seen.find((v) => v.seen === wrap.body)!.back;
        return this.homed(this.wrapOnWall(ctx, step, wrap.body, target.frame, placed, wrap.plan, depth, deboss), back);
      }
      const tool = this.kernel.take({ op: "extrude", profiles: placed, frame: target.frame, extent: { type: "distance", distance: depth, direction: deboss ? "negative" : "positive" } });
      return this.applyTool(ctx, step, deboss ? "cut" : "join", tool, scope, deboss ? "deboss" : "emboss", target.component);
    });
  }

  /** `bodies` as component `frame` sees them (relativeFrame): each one of another component moved there (placedBody),
   *  its topology moved with it so its faces keep their roles (roled), with `back`, the placement that returns what is
   *  built on it to its own component (null for a body already in `frame`). For a step whose tool depends on the shape of
   *  its targets (a hole's entry faces, an emboss's wall, an engrave's depth). */
  private seenFrom(ctx: Ctx, frame: string, bodies: readonly ResolvedBody[]): { readonly seen: ResolvedBody; readonly back: Mat34 | null }[] {
    return bodies.map((b) => {
      const m = relativeFrame(ctx, frame, b.component);
      if (!m) return { seen: b, back: null };
      const body = this.placedBody(b.body, m);
      const topology = ctx.topologyOf.get(b.body);
      if (topology && !ctx.topologyOf.has(body)) ctx.topologyOf.set(body, movedTopology(topology, m));
      return { seen: { ...b, body }, back: invertRigid(m) };
    });
  }

  /** An outcome built on bodies seen from another component (seenFrom) returned to their own: each body it changed moved
   *  by `back`, its topology with it. The identity (`back` null) returns it as it is. */
  private homed(outcome: Outcome, back: Mat34 | null): Outcome {
    if (!back) return outcome;
    const applied = outcome.applied?.map((a) => (a.kind === "tool" ? { ...a, tools: a.tools.map((t) => ({ ...t, body: this.kernel.take({ op: "transform", body: t.body, matrix: back }) })) } : a));
    return { ...outcome, ...(applied ? { applied } : {}), changes: outcome.changes.map((c) => (c.body ? { ...c, body: this.kernel.take({ op: "transform", body: c.body, matrix: back }), ...(c.topology ? { topology: movedTopology(c.topology, back) } : {}) } : c)) };
  }

  /**
   * Upstream emboss_project_pieces on a flat face: a slab of the face from just inside it to `depth` out (an emboss) or
   * from `depth` in to just outside (a deboss), so the pieces overlap the body rather than touch it; each profile's prism
   * across the slab, cut to it, is that profile's piece, which is then joined to or cut from the body. A profile whose prism
   * misses the slab, or which the slab does not cut in two (it runs off the face, or over a hole in it), is refused with
   * upstream's words, and the emboss with it: no letter goes missing. A cylinder wall goes to embossOnWall; any other
   * curved face is refused as not ported.
   */
  private embossOnFace(ctx: Ctx, step: FoldedStep, body: ResolvedBody, at: Vec3, role: string, frame: Frame, profiles: readonly Profile[], depth: number, deboss: boolean): Outcome {
    const geometry = this.reads.take({ op: "faceGeometry", body: body.body, at });
    if (!geometry) throw new RangeError(`face ${role} is not on ${body.name}`);
    if (!geometry.plane) {
      const surfaces = this.reads.take({ op: "faceSurfaces", body: body.body });
      const k = this.reads.take({ op: "facesAt", body: body.body, at }).find((i) => surfaces[i]?.kind === "cylinder");
      if (k === undefined) throw new NotPorted(`face ${role} is curved but not a cylinder wall: an emboss onto a round, a sphere or a free-form face is not ported yet; pick a flat face or a cylinder wall, or leave out face to raise the profiles from the sketch's plane`);
      return this.embossOnWall(ctx, step, body, at, k, frame, profiles, depth, deboss);
    }
    const overlap = Math.min(2, Math.max(0.1, depth * 0.2));
    const [lo, hi] = deboss ? [-depth, overlap] : [-overlap, depth];
    const slab = this.kernel.take({ op: "faceSlab", body: body.body, at, from: lo, to: hi });
    const roles = (t: Topology) => {
      const out: string[] = [];
      for (const f of t.faces) out[f.index] = f.role;
      return out;
    };
    // The prisms reach past the slab on both sides along the sketch's normal.
    const { min, max } = this.measure(slab.body).bbox;
    const heights = [0, 1, 2, 3, 4, 5, 6, 7].map((k) => {
      const c: Vec3 = [k & 1 ? max[0] : min[0], k & 2 ? max[1] : min[1], k & 4 ? max[2] : min[2]];
      return (c[0] - frame.origin[0]) * frame.normal[0] + (c[1] - frame.origin[1]) * frame.normal[1] + (c[2] - frame.origin[2]) * frame.normal[2];
    });
    const start = Math.min(...heights) - depth - 1, end = Math.max(...heights) + depth + 1;
    const from: Frame = { ...frame, origin: [frame.origin[0] + frame.normal[0] * start, frame.origin[1] + frame.normal[1] * start, frame.origin[2] + frame.normal[2] * start] };
    const slabRoled: RoledBody = { body: slab.body, faceRoles: roles(slab.topology) };
    const pieces: { body: Body; topology: Topology }[] = [];
    const missed: number[] = [];
    profiles.forEach((profile, i) => {
      const prism = this.kernel.take({ op: "extrude", profiles: [profile], frame: from, extent: { type: "distance", distance: end - start, direction: "positive" } });
      const prismRoled: RoledBody = { body: prism.body, faceRoles: roles(prism.topology) };
      const piece = this.kernel.take({ op: "boolean", operation: "intersect", target: prismRoled, tools: [slabRoled] });
      // The face cuts the prism in two where the profile lies within it; one piece means the profile runs off the face.
      const rest = piece.body ? this.kernel.take({ op: "boolean", operation: "cut", target: prismRoled, tools: [slabRoled] }) : null;
      if (!piece.body || rest?.pieces !== 2) missed.push(i + 1);
      else pieces.push({ body: piece.body, topology: piece.topology });
    });
    if (missed.length) {
      const n = profiles.length;
      const last = missed[missed.length - 1]!;
      const which = missed.length === 1 ? `profile ${last} of ${n} lies` : `profiles ${missed.slice(0, -1).join(", ")} and ${last} of ${n} lie`;
      throw new RangeError(`emboss: the text is not fitting the selected target face. Either scale the face up or the text down (${which} off it)`);
    }
    // The pieces' faces are named on the body as an extrude's tool faces are (applyTool): <body maker>:<step>:<role>.
    const tools: RoledBody[] = pieces.map((pc) => ({ body: pc.body, faceRoles: roles(pc.topology).map((r) => `${body.maker}:${step.stepId}:${r}`) }));
    return this.embossPieces(ctx, step, body, tools, deboss);
  }

  /**
   * solid.engrave (NuoCAD's own; upstream has none): a groove along sketch curves, cut by a tool rotationally symmetric
   * about the face normal, as a CNC engraving bit cuts. The tool's section is swept along each curve with its up held on
   * the normal and united with the tool's solid of revolution where it plunges, turns a sharp corner and lifts
   * (engraveTool), then cut from the targets as an extrude's cut applies its tool (applyTool). With `face` (a flat face of
   * a step's body) the curves are laid on that face along the sketch's normal and must lie on it; without one the groove
   * runs on the sketch's plane into the bodies below it. A curved face, or a sketch tangent to a cylinder wall the curves
   * reach, is refused as not ported.
   */
  /**
   * Upstream solid.pipe (crates/doc/src/eval.rs at b01cd951, the Pipe tool and pipe_region): a circle of `diameter`, with
   * a hole `wall` thick when given, swept along the path's curves (planar curves and 3D wires of `path_sketch`, chained
   * end to end by chainPath), square to the path where it starts. Faces `start` and `end` (an open path's caps), `side`
   * (the outside) and `inner` (a hollow pipe's bore). New body, or applied to the targets as an extrude's tool is. A bend
   * tighter than the pipe's radius, or a path that comes back into the pipe, is refused as a sweep's is (sweepFlaw);
   * upstream builds the true shape round an arc (TODOS.md).
   */
  private pipe(step: FoldedStep, folded: Folded, ctx: Ctx): { result: StepResult } {
    const p = step.params;
    const base = { stepId: step.stepId, command: step.command };
    const ownComp = ctx.stepComponent.get(step.stepId) ?? step.component ?? ROOT_COMPONENT;
    const id = String(p["path_sketch"]);
    const target = ctx.sketches.get(id);
    if (!target) return ctx.onPath.has(id) ? stepSkipped(base, `sketch ${id} did not build`) : stepFailed(base, `sketch ${id} is not on the path`);
    if (!target.finished) return stepSkipped(base, "sketch is not finished or did not solve");
    // A path sketch of another component is read where the placements put it, through the frame the pipe captured when it
    // was made (`decided.profile_frame`, upstream #27764: a Pipe stores Feature::profile_frame as an extrude does), else
    // live (A2; upstream ReadFrames::of with the path's component).
    const pathRel = this.readFrames(step, ctx, ownComp, [target.component])(target.component);
    const worldBack = worldWiresBack(ctx, ownComp);
    // A Break or Trim of a listed curve after this step lists every piece in its place, as an engrave's path follows them
    // (upstream keeps a pipe whose path line is broken, sketch_modify_tests.rs:11601).
    const listed = Array.isArray(p["path"]) ? p["path"].map(String) : [];
    const ids = followSplits(listed, target.model.splits, splitsAfter(step, ctx));
    const shown = (r: { result: StepResult }) => followedIn(listed, ids, r);
    const failed = (error: string) => shown(stepFailed(base, error));
    const diameter = p["diameter"];
    if (!(typeof diameter === "number" && Number.isFinite(diameter) && diameter / 2 > MIN_LENGTH_MM)) return failed("pipe diameter must be positive");
    const r = diameter / 2;
    const wall = p["wall"] ?? null;
    if (wall !== null && !(typeof wall === "number" && wall > 0 && wall < r)) return failed("the wall must be thinner than the radius");
    const operation = p["operation"] ?? "new";
    if (operation !== "new" && operation !== "join" && operation !== "cut" && operation !== "intersect") return failed(`unknown operation ${JSON.stringify(operation)} (new, join, cut, intersect)`);
    const place = target.component === ROOT_COMPONENT ? null : componentFrame(ctx.components, target.component);
    const read = pathCurves(target.model, target.frame, place, ids);
    if (typeof read === "string") return failed(read);
    const resolved = curvesInFrame(read, target.model, pathRel, worldBack);
    const pieces = chainPath(resolved, null);
    if (typeof pieces === "string") return failed(pieces);
    // The section stands at the path's start, square to its first tangent (upstream start_of_path).
    const start = pieceStart(pieces[0]!), tangent = pieceTangent(pieces[0]!, 0);
    const xDir = normalize(Math.abs(tangent[0]) < 0.9 ? [0, -tangent[2], tangent[1]] : [-tangent[2], 0, tangent[0]]);
    const yDir: Vec3 = [tangent[1] * xDir[2] - tangent[2] * xDir[1], tangent[2] * xDir[0] - tangent[0] * xDir[2], tangent[0] * xDir[1] - tangent[1] * xDir[0]];
    const ring = (radius: number, curveId: string) => ({ segments: [{ kind: "circle" as const, center: [0, 0] as Vec2, r: radius, curveId }] });
    const section = { frame: { origin: start, xDir, yDir, normal: tangent }, outer: ring(r, "side"), holes: wall !== null ? [ring(r - wall, "inner")] : [], wallRole: { before: "", after: "" } };
    // The whole tube, bore and all: its walls cross where two tubes do, however thin they are.
    const outline = [{ outer: section.outer, holes: [] }], flaw = () => sweepFlaw(this.kernel, pieces, "perpendicular", section.frame, outline);
    const tool = (): SweptTool => {
      const refused = flaw();
      return { ...saying(refused, () => this.kernel.take({ op: "sweepPath", section, path: { pieces }, orientation: "perpendicular" })), ...(refused ? { refused } : {}) };
    };
    const shape = [step.stepId, diameter, wall, ids, ctx.stepHash.get(target.stepId) ?? "", target.frame, place, ...framesKey(pathRel, worldBack)];
    const scope = operation === "new" ? null : this.boolScope(step, folded, ctx, operation);
    if (scope && "result" in scope) return shown(scope);
    // Before the memo: a change of the path that folds the pipe later builds it with a warning, as opening the design does.
    const refused = ctx.trialStart?.landing && ctx.trialStart.stepId === step.stepId ? flaw() : null;
    if (refused) return failed(refused);
    return shown(this.ownBodyOrApplied(step, folded, ctx, operation, scope, shape, tool));
  }

  /**
   * Upstream solid.coil (crates/doc/src/eval.rs at b01cd951, FeatureKind::Coil): a round, square or triangular section,
   * or the one closed profile of `sketch` where it lies, wound about `axis` through `base` (src/ops/coil.ts works out the
   * section and the motion). Faces `start` and `end` (the wire's ends) and one a section side and turn: `side:wire` for a
   * round wire, `side:bottom`, `side:outer`, `side:top` and `side:inner` for the others, `side:<curve>` for a sketch's,
   * `#2` and on for the turns after the first (a sketch's spline has several walls a turn, numbered on). New body, or
   * applied to the targets as an extrude's tool is.
   */
  private coil(step: FoldedStep, folded: Folded, ctx: Ctx, noSketch: () => { result: StepResult }): { result: StepResult } {
    const p = step.params;
    const base = { stepId: step.stepId, command: step.command };
    const wrong = coilParamsError(p);
    if (wrong) return stepFailed(base, `${wrong[0]}: ${wrong[1]}`);
    const operation = p["operation"] ?? "new";
    if (operation !== "new" && operation !== "join" && operation !== "cut" && operation !== "intersect") return stepFailed(base, `unknown operation ${JSON.stringify(operation)} (new, join, cut, intersect)`);
    let shape: unknown[], tool: (use: string) => { body: Body; topology: Topology };
    if (p["sketch"] !== undefined) {
      const target = ctx.sketches.get(String(p["sketch"]));
      if (!target) return noSketch();
      if (!target.finished) return stepSkipped(base, "sketch is not finished or did not solve");
      // Another component's sketch is read through the frame captured when the coil was made, as a sweep's profile is.
      const ownComp = ctx.stepComponent.get(step.stepId) ?? step.component ?? ROOT_COMPONENT;
      const rel = this.readFrames(step, ctx, ownComp, [target.component])(target.component);
      const frame = rel ? placeFrame(rel, target.frame) : target.frame;
      const recorded = givenProfiles(step);
      const { axis, pitch, turns } = coilMotion(p);
      shape = [step.stepId, recorded, ctx.stepHash.get(target.stepId) ?? "", frame, axis, pitch, turns];
      tool = (use) => {
        const profiles = this.pickedProfiles(target, recorded);
        if (profiles.length !== 1) throw new RangeError(`a coil from a sketch takes one closed profile, and this names ${profiles.length}: pick one with profiles`);
        const { outer, holes } = profiles[0]!;
        if (holes.length) throw new RangeError("a coil from a sketch takes a profile without holes: wind the outline, then cut a coil of the hole's profile from it");
        const walls = coilWallsError(wallsOf(outer), turns, use);
        if (walls) throw new RangeError(walls);
        return this.kernel.take({ op: "screwSweep", section: outer, frame, axis, pitch, turns });
      };
    } else {
      const { section, frame, axis, pitch, turns } = coilSweep(p);
      shape = [step.stepId, section, frame, axis, pitch, turns];
      tool = () => this.kernel.take({ op: "screwSweep", section, frame, axis, pitch, turns });
    }
    const scope = operation === "new" ? null : this.boolScope(step, folded, ctx, operation);
    if (scope && "result" in scope) return scope;
    return this.ownBodyOrApplied(step, folded, ctx, operation, scope, shape, tool);
  }

  /**
   * Upstream solid.rib and solid.web (crates/doc/src/eval_more.rs at 0b976da3, FeatureKind::Rib): thin walls along curves
   * of a sketch, run to the bodies they face (ribWalls.ts), as one tool joined to the solids of the step's component, or
   * ended on those bodies' faces as a body of its own. The walls are built in the sketch's component against every body, each
   * where the placements put it. Faces: `side:<curve>` along a curve in the sketch's plane, `side:<curve>:left` and
   * `:right` beside it along the normal, `top` and `bottom` square to the normal, `side:<curve> start edge` and
   * `side:<curve> end edge` at the ends, and `side:<curve> left edge` or `right edge` along the far side, each by the
   * way the curve there was drawn; on a rib or a web of its own, the part's face with a curve after it where that cuts it
   * (byCurves). A web's flat faces have their wall's curve after them too, `top@<curve>`.
   */
  private walls(step: FoldedStep, folded: Folded, ctx: Ctx, noSketch: () => { result: StepResult }): { result: StepResult } {
    const p = step.params;
    const base = { stepId: step.stepId, command: step.command };
    const wrong = ribParamsError(step.command, p);
    if (wrong) return stepFailed(base, `${wrong[0]}: ${wrong[1]}`);
    const target = ctx.sketches.get(String(p["sketch"]));
    if (!target) return noSketch();
    if (!target.finished) return stepSkipped(base, "sketch is not finished or did not solve");
    const listed = (p["curves"] as unknown[]).map(String);
    const curves = followSplits(listed, target.model.splits, splitsAfter(step, ctx));
    const failed = (error: string) => followedIn(listed, curves, stepFailed(base, error));
    const gone = curves.find((id) => !target.model.curves.some((c) => c.id === id));
    if (gone !== undefined) return failed(`curve ${gone} is not in the sketch any more`);
    const spec = wallSpec(step.command, p, curves), ownComp = readerOf(ctx, step);
    const standing = this.standingBodies(ctx, step);
    const shape = [step.stepId, spec, ctx.stepHash.get(target.stepId) ?? "", standing.map((b) => [b.maker, ctx.stepHash.get(b.step) ?? ""]), ...crossKeys(ctx, target.component, standing)];
    const tool = () => {
      const supports = this.seenFrom(ctx, target.component, standing).map(({ seen }) => ({ ...this.roled(ctx, seen), name: seen.name, solid: !this.isSurface(seen.body) }));
      return buildWalls(this.kernel, spec, target.model, target.frame, supports);
    };
    let scope: BoolScope | null = null;
    if (!spec.fitted) {
      const all = this.extrudeScope(step, folded, ctx, "join", false);
      if ("result" in all) return all;
      const solids = this.solidScope(all.targets, all.named, "join");
      if (typeof solids === "string") return failed(solids);
      scope = { targets: solids, named: all.named };
    }
    if (!scope?.targets.length) {
      const { name, taken } = newBodyName(step, ctx, folded);
      if (taken) return failed(taken);
      const home = relativeFrame(ctx, ownComp, target.component);
      const key = hash([...shape, "new", ...(home ? [["sketch frame", placementKey(home)]] : [])]);
      return followedIn(listed, curves, this.buildBody(step, ctx, key, name, step.stepId, () => {
        const made = tool();
        return home ? { body: this.kernel.take({ op: "transform", body: made.body, matrix: home }), topology: movedTopology(made.topology, home) } : made;
      }));
    }
    const key = hash([...shape, "join", scope.targets.map((t) => [t.maker, ctx.stepHash.get(t.step) ?? ""]), ...crossKeys(ctx, target.component, scope.targets)]);
    return followedIn(listed, curves, this.buildBodies(step, ctx, key, scopeNames(scope), () => this.joinWalls(ctx, step, tool(), scope, target.component)));
  }

  /** Walls joined to the solids they touch. Upstream joins a web's walls one by one, so each goes to the solids it touches
   *  itself or through a wall it crosses: walls on two parts leave them two bodies, a wall across both makes them one.
   *  Walls that touch no solid go to the first, as any join's do, which says so. */
  private joinWalls(ctx: Ctx, step: FoldedStep, walls: { body: Body; topology: Topology }, scope: BoolScope, frame: string): Outcome {
    const seen = this.seenFrom(ctx, frame, scope.targets).map((t) => t.seen.body);
    const groups: { pieces: (typeof walls)[]; on: Set<number> }[] = [], loose: (typeof walls)[] = [];
    for (const piece of step.command === "solid.web" ? wallPieces(this.kernel, walls) : []) {
      const on = new Set(seen.flatMap((b, i) => (this.kernel.take({ op: "meets", a: b, b: piece.body }) ? [i] : [])));
      if (!on.size) {
        loose.push(piece);
        continue;
      }
      // Groups this piece links become one with it.
      const linked = groups.filter((g) => [...g.on].some((i) => on.has(i)));
      for (const g of linked) groups.splice(groups.indexOf(g), 1);
      groups.push({ pieces: [...linked.flatMap((g) => g.pieces), piece], on: new Set([...linked.flatMap((g) => [...g.on]), ...on]) });
    }
    if (groups.length + (loose.length ? 1 : 0) < 2) return this.applyTool(ctx, step, "join", walls, scope, undefined, frame);
    const one = (pieces: (typeof walls)[]) => {
      if (pieces.length === 1) return pieces[0]!;
      const [first, ...rest] = pieces.map((w): RoledBody => ({ body: w.body, faceRoles: w.topology.faces.map((f) => f.role) })) as [RoledBody, ...RoledBody[]];
      const made = this.kernel.take({ op: "boolean", operation: "join", target: first, tools: rest });
      return { body: made.body!, topology: made.topology };
    };
    const outcomes = groups.map((g) => this.applyTool(ctx, step, "join", one(g.pieces), { ...scope, targets: scope.targets.filter((_, i) => g.on.has(i)) }, undefined, frame));
    const changes = new Map(outcomes.flatMap((o) => o.changes).map((c) => [c.maker, c]));
    // A group whose walls all lie inside their part adds nothing to it, which is worth saying only of the whole web.
    const adds = (o: Outcome) => o.changes.length > 1 || !this.sameVolume(scope.targets.find((t) => t.maker === o.changes[0]!.maker)!.body, o.changes[0]!.body!);
    const quiet = loose.length > 0 || outcomes.some(adds);
    const applied = outcomes.flatMap((o) => o.applied ?? []);
    const warnings = outcomes.flatMap((o) => (o.warning && (!quiet || adds(o)) ? [o.warning] : []));
    if (loose.length) {
      const first = scope.targets[0]!, now = changes.get(first.maker);
      if (now?.body && now.topology) ctx.topologyOf.set(now.body, now.topology);
      const last = this.applyTool(ctx, step, "join", one(loose), { ...scope, targets: [now?.body ? { ...first, body: now.body } : first] }, undefined, frame);
      for (const c of last.changes) changes.set(c.maker, c);
      if (last.warning) warnings.push(last.warning);
      applied.push(...(last.applied ?? []));
    }
    // In the order of the bodies, the first of them the step's own.
    const ordered = scope.targets.flatMap((t) => changes.get(t.maker) ?? []);
    return {
      changes: ordered,
      primary: ordered.find((c) => c.body)!.name,
      ...(warnings.length ? { warning: warnings.join("; ") } : {}),
      absorbed: outcomes.flatMap((o) => o.absorbed ?? []),
      // A pattern repeats each group by itself, so its copies leave the parts apart too, on any of the step's targets.
      applied: applied.map((a) => ({ ...a, on: appliedOn(ctx, step, scope) })),
    };
  }

  /** Every body, in any component, as it stands at the step's place, in the order their makers come in the log. */
  private standingBodies(ctx: Ctx, step: FoldedStep): ResolvedBody[] {
    const all: ResolvedBody[] = [];
    for (const name of ctx.bodyHistory.keys()) {
      const e = bodyEntryAt(ctx, name, step.stepId);
      if (e?.body) all.push({ name, body: e.body, step: e.step, maker: e.maker, component: e.component });
    }
    return all.sort((a, b) => (ctx.order.get(a.maker) ?? Infinity) - (ctx.order.get(b.maker) ?? Infinity) || (a.maker < b.maker ? -1 : a.maker > b.maker ? 1 : 0));
  }

  /**
   * Upstream solid.box, solid.cylinder, solid.cone, solid.sphere, solid.torus and solid.wedge (crates/doc/src/eval.rs at b01cd951): a basic solid of
   * the sizes and at the place its params give (src/ops/primitives.ts), its faces named as the kernel's primitive says.
   * New body, or applied to the targets as an extrude's tool is.
   */
  private primitive(step: FoldedStep, folded: Folded, ctx: Ctx): { result: StepResult } {
    const p = step.params;
    if (!isPrimitive(step.command)) return stepFailed(step, `${step.command} makes no basic solid`);
    const wrong = primitiveParamsError(step.command, p);
    if (wrong) return stepFailed(step, `${wrong[0]}: ${wrong[1]}`);
    const damaged = turnError(step.decided);
    if (damaged) return stepFailed(step, damaged);
    const operation = p["operation"] ?? "new";
    if (operation !== "new" && operation !== "join" && operation !== "cut" && operation !== "intersect") return stepFailed(step, `unknown operation ${JSON.stringify(operation)} (new, join, cut, intersect)`);
    const { solid, frame } = primitiveSolid(step.command, p, turnOf(step.decided));
    // As text: `hash` rounds numbers to nine decimals, and an axis turned by less still moves the far end of a long body.
    const shape = [step.stepId, JSON.stringify([solid, frame])];
    const tool = () => {
      if (solid.kind === "wedge") {
        // Nor a wedge: its flat faces, closed to a solid and named by the way they look.
        const made = this.kernel.take({ op: "meshToSolid", mesh: wedgeMesh(solid, frame), tolerance: 1e-7 }), names = wedgeRoles(solid, frame, made.topology);
        return { body: made.body, topology: rolesThrough(made.topology, (role) => roleParts(role).map((part) => names.get(part) ?? part).sort().join("|")) };
      }
      if (solid.kind !== "cone") return this.kernel.take({ op: "primitive", solid, frame });
      // The kernel has no cone of its own: its half section, turned once round the axis.
      const made = this.kernel.take({ op: "revolveProfiles", profiles: [coneProfile(solid)], frame: { origin: frame.origin, xDir: frame.xDir, yDir: frame.normal, normal: cross(frame.xDir, frame.normal) }, axis: { origin: [0, 0], direction: [0, 1] }, span: { start: 0, sweep: 360 } });
      return { body: made.body, topology: rolesThrough(made.topology, (role) => role.replace(/side:(bottom|side|top)/g, "$1")) };
    };
    const scope = operation === "new" ? null : this.boolScope(step, folded, ctx, operation);
    if (scope && "result" in scope) return scope;
    return this.ownBodyOrApplied(step, folded, ctx, operation, scope, shape, tool);
  }

  /**
   * Upstream solid.thread (crates/doc/src/eval_thread.rs at b01cd951, FeatureKind::Thread): a screw thread on the round
   * wall `face` names, of the size asked or the one that fits it (src/ops/threadcut.ts). Cosmetic, it records the thread
   * on the body (ThreadInfo) and changes no body, so a later step's references keep naming the steps before it. Modelled,
   * the wall is set to the thread's size and the groove cut into it: faces `root`, `lower` and `upper`, one a turn (`#2` and
   * on after the first), named as an extrude's tool faces are (applyTool); the wall keeps its role.
   */
  private thread(step: FoldedStep, folded: Folded, ctx: Ctx): { result: StepResult } {
    const p = step.params;
    const base = { stepId: step.stepId, command: step.command };
    const failed = (error: string) => stepFailed(base, error);
    const wrong = threadParamsError(p);
    if (wrong) return failed(`${wrong[0]}: ${wrong[1]}`);
    const face = parseFaceRef(p["face"]);
    if (!face) return failed("face must be {step, role} or {step, index}");
    const located = this.locateFace(step, face, folded, ctx);
    if ("retracted" in located) {
      ctx.onPath.delete(step.stepId);
      return stepRetracted(base);
    }
    if ("result" in located) return located;
    const body = this.namedBody(ctx, located.part.maker, located.part.name, step.stepId);
    if ("error" in body) return failed(`the face's body: ${body.error}`);
    if (this.isSurface(body.body)) return failed(surfaceRefusal(body, "cut"));
    // The thread is worked in the body's own coordinates; `from` is given in the step's component's.
    const given = p["from"] === undefined ? null : threadPoint(p["from"]);
    const rel = given ? relativeFrame(ctx, body.component, readerOf(ctx, step)) : null;
    const from = given && rel ? applyPoint(rel, given) : given;
    const modeled = p["modeled"] === true, starts = typeof p["starts"] === "number" ? p["starts"] : 1;
    const onFace = modeled && p["start_on_face"] !== false;
    const key = hash([step.stepId, ["designation", "series", "class", "hand", "extent", "length", "offset", "to_bottom"].map((k) => p[k] ?? null), starts, modeled, ...(onFace ? ["start_on_face"] : []), from, located.ref, located.at, body.maker, ctx.stepHash.get(body.step) ?? ""]);
    return this.buildBodies(step, ctx, key, [body.name], () => {
      const surfaces = this.reads.take({ op: "faceSurfaces", body: body.body });
      const index = this.reads.take({ op: "facesAt", body: body.body, at: located.at }).find((k) => surfaces[k]?.kind === "cylinder");
      const wall = index === undefined ? null : threadWall(this.kernel, body.body, surfaces, index);
      if (index === undefined || !wall) throw new RangeError("Thread needs the round wall of a hole or shaft; for a threaded hole in this face, use Hole with a thread.");
      const on = threadOnWall(p, wall.internal, 2 * wall.radius);
      if ("error" in on) throw new RangeError(on.error);
      const groove = threadGroove(on.thread, wall.internal);
      const plan = planThread(this.kernel, body.body, wall, groove, {
        modeled,
        toBottom: p["to_bottom"] === true,
        length: p["length"] as number | undefined,
        offset: p["offset"] as number | undefined,
        ...(from ? { from: dot(sub(from, wall.origin), wall.axis) } : {}),
      });
      const info: ThreadInfo = {
        step: step.stepId,
        body: body.name,
        maker: body.maker,
        designation: on.spelled,
        size: on.thread.designation,
        series: on.thread.series,
        major_diameter: on.thread.majorDiameter,
        pitch: on.thread.pitch,
        drill_diameter: +(2 * (modeled ? groove.crestR : wall.radius)).toFixed(9),
        internal: wall.internal,
        axis_point: add(wall.origin, wall.axis, wall.start),
        axis: wall.axis,
        start: plan.start - wall.start,
        end: plan.end - wall.start,
        ...(on.class !== undefined ? { class: on.class } : {}),
        hand: on.hand,
        ...(starts > 1 ? { starts } : {}),
        ...(modeled ? { modeled: true as const } : {}),
      };
      if (!modeled) return { changes: [], threads: [info] };
      const own = this.roled(ctx, body);
      // Known for a Cylinder's side and an extruded sketch circle's (upstream face_seam); another wall, as an imported or
      // a revolved one, keeps the start on the world axes.
      const side = onFace ? sideOf(own.faceRoles[index]!, body.maker) : null, maker = side && folded.steps.find((s) => s.stepId === side.step);
      const known = maker && (side.curve === undefined ? maker.command === "solid.cylinder" : maker.command === "solid.extrude" && ctx.sketches.get(String(maker.params["sketch"]))?.model.curves.find((c) => c.id === side.curve)?.type === "circle");
      const across = known ? startOnFace(surfaces[index]!) : undefined;
      const made = this.cutThreads(own, [{ wall: across ? { ...wall, across } : wall, groove, plan, role: own.faceRoles[index]!, designation: on.thread.designation, starts, hand: on.hand, own: (r) => `${body.maker}:${step.stepId}:${r}` }]);
      return {
        changes: [{ name: body.name, maker: body.maker, body: made.body, topology: made.topology }],
        primary: body.name,
        ...(made.pieces > 1 ? { warning: piecesWarning(body.name, made.pieces) } : {}),
        threads: [info],
      };
    });
  }

  /** What is left of a picked face on its body as it stands (`topology`: that body's), by index: `pieces` where it was cut
   *  apart and every one is told by its name, else the faces at the place it had. Null when it is gone and another face is
   *  level with it. */
  private leftOfFace(body: ResolvedBody, topology: Topology, f: PickedFaceAt): (readonly number[] & { pieces?: true }) | null {
    if (f.on === body.body) return [f.index];
    const prefix = `${body.maker}:`;
    /** A role without the maker's id before it and without the numbers of its pieces. */
    const line = (role: string) => (role.startsWith(prefix) ? role.slice(prefix.length) : role).replace(/(#\d+)+$/, "");
    let k = this.facesHolding(body.body, f.at);
    // A hole made since may have its edge just there: of the faces that meet at it, the one in the picked face's plane.
    const surface = k.length > 1 ? this.reads.take({ op: "faceSurfaces", body: f.on })[f.index] : undefined;
    if (surface?.kind === "plane") {
      const now = this.reads.take({ op: "faceSurfaces", body: body.body });
      k = k.filter((i) => { const x = now[i]; return x?.kind === "plane" && dot(x.normal, surface.normal) > 1 - 1e-9; });
    }
    // A face that is gone, found again as the only one level with it, may be another, as the second of two bosses.
    if (!this.reads.take({ op: "facesAt", body: f.on, at: f.at, within: 1e-5 }).includes(f.index)) return null;
    // What is left of the face: those of its name that lie on it, or it on them where it grew. What a later step put just
    // there instead, as a post level with the face round it, is another face.
    const left = topology.faces.filter((x) => {
      if (line(x.role) !== line(f.role)) return false;
      const inside = k.length === 1 && k[0] === x.index ? null : this.reads.take({ op: "faceInside", body: body.body, face: x.index });
      return !inside || this.reads.take({ op: "facesAt", body: f.on, at: inside, within: 1e-5 }).includes(f.index);
    });
    return left.length ? Object.assign(left.map((x) => x.index), { pieces: true as const }) : k;
  }

  /**
   * Upstream solid.shell (crates/doc/src/eval.rs at b01cd951, FeatureKind::Shell): a solid hollowed out, the faces named
   * opened (none: a closed hollow body, named by `body`). The body keeps its name and its outer faces their roles; the
   * inner side of a wall is `<step>:inner(<role>)`, the rim round an opening keeps the opened face's role (kernel
   * ShellNames). Two references to what is now one face count once, as upstream's picks do. A cavity that cuts the body apart
   * leaves it one body in several pieces, with the warning a boolean gives (upstream makes a body of each).
   */
  private shell(step: FoldedStep, folded: Folded, ctx: Ctx): { result: StepResult } {
    const p = step.params;
    const base = { stepId: step.stepId, command: step.command };
    const failed = (error: string) => stepFailed(base, error);
    const read = shellOptions(p);
    if (!read.ok) return failed(`${read.pointer.slice(1)} must be ${read.expected}`);
    const found = this.pickedFaces(step, read.faces, folded, ctx);
    if ("result" in found) return found;
    const { located } = found;
    const first = located[0];
    const other = located.find((f) => f.maker !== first!.maker);
    if (other) return failed(`the picked faces are on more than one body (${first!.name} and ${other.name}): shell one body at a time`);
    if (!first && p["body"] === undefined) return failed("a shell that opens no face needs the body named");
    const maker = typeof step.decided?.["body"] === "string" ? step.decided["body"] : undefined;
    const body = p["body"] === undefined ? this.namedBody(ctx, first!.maker, first!.name, step.stepId) : this.namedBody(ctx, maker, p["body"], step.stepId);
    if ("error" in body) return failed(`body: ${body.error}`);
    if (first && first.maker !== body.maker) return failed(`${first.what} is on body ${first.name}, not ${body.name}: the faces must be on one body`);
    if (body.component !== readerOf(ctx, step)) return failed(`body ${body.name} belongs to another component; cross-component references wait for step A2`);
    const topology = ctx.topologyOf.get(body.body) ?? this.kernel.take({ op: "topology", body: body.body }), prefix = `${body.maker}:`;
    const opened = new Set<number>();
    for (const f of located) {
      const k = this.pickedFaceNow(f, body, topology, "open");
      if (typeof k === "string") return failed(k);
      opened.add(k);
    }
    const open = [...opened];
    const { options } = read;
    const prefixed = rolesUnder(prefix, topology);
    const key = hash([step.stepId, open, options.thickness, options.direction, options.tangentChain, body.maker, ctx.stepHash.get(body.step) ?? ""]);
    const { result } = this.buildBodies(step, ctx, key, [body.name], () => {
      const made = this.kernel.take({ op: "shell", body: body.body, open, options, names: { topology, inner: namedAs(`${step.stepId}:inner`), opening: namedAs(`${step.stepId}:opening`) } });
      return {
        changes: [{ name: body.name, maker: body.maker, body: made.body, topology: made.topology }],
        primary: body.name,
        ...(made.pieces > 1 ? { warning: piecesWarning(body.name, made.pieces) } : {}),
      };
    });
    return { result: { ...result, shelled: { maker: body.maker, before: body.step, prefixed } } };
  }

  /** Each body's faces as a step that may change several names them, recorded when it lands (`decided.bare`) so that an edit
   *  of its bodies leaves the names later steps use: of one body plainly (`top`), of several by their makers (`<maker>:top`),
   *  as a move does. */
  private namesOfEach(step: FoldedStep, ctx: Ctx, bodies: readonly ResolvedBody[]): { key: unknown; of: (b: ResolvedBody) => Topology } {
    const told = step.decided?.["bare"], bare = told === undefined ? (bodies.length === 1 ? bodies[0]!.maker : null) : told;
    if (told === undefined) this.decide(ctx, step, { bare });
    return { key: bare, of: (b) => (b.maker === bare ? this.namedSource(ctx, b).topology : qualifiedTopology(ctx, b.maker, this.namedSource(ctx, b).topology)) };
  }

  /** Adds to what a step records as it lands. */
  private decide(ctx: Ctx, step: FoldedStep, what: Readonly<Record<string, unknown>>): void {
    ctx.decided.set(step.stepId, { ...(ctx.decided.get(step.stepId) as Record<string, unknown> | undefined), ...what });
  }

  /** The bodies a step of bodySteps.ts names under `key`, by the makers it recorded, each once: of the step's own
   *  component, and no mesh. */
  private stepBodies(step: FoldedStep, ctx: Ctx, key: string, ownComp: string): ResolvedBody[] | { result: StepResult } {
    const makers = [step.decided?.[key]].flat(), out: ResolvedBody[] = [];
    for (const { path, name } of bodyStepBodies(step.command, step.params).filter((b) => b.key === key)) {
      const i = Number(path.split("/")[2] ?? 0), body = this.namedBody(ctx, typeof makers[i] === "string" ? makers[i] : undefined, name, step.stepId);
      if ("error" in body) return stepFailed(step, `${path.slice(1)}: ${body.error}`);
      if (body.component !== ownComp) return stepFailed(step, `body ${body.name} belongs to another component; cross-component references wait for step A2`);
      if (isMeshBody(body.body)) return stepFailed(step, `${body.name} is a mesh body: use Convert Mesh to make it a solid first`);
      if (out.some((b) => b.maker === body.maker)) return stepFailed(step, `body ${body.name} is listed twice`);
      out.push(body);
    }
    return out;
  }

  /** What a step's param `key` picks as a place (a point, or a corner, an edge, a face or a construction plane of the model),
   *  in the coordinates of the step's component: the corner, the middle of a straight edge, the centre of a round one, the
   *  middle of a face or the plane's origin; `line`, the axis of a round edge or face. */
  private stepPick(step: FoldedStep, key: string, folded: Folded, ctx: Ctx, ownComp: string): StepPick | { result: StepResult } {
    const v = step.params[key], fail = (error: string) => stepFailed(step, `${key}: ${error}`);
    if (isVec3(v)) return { kind: "point", at: v };
    const pick = bodyStepRefs(step.command, step.params).find((r) => r.path.startsWith(`/${key}/`));
    if (!pick) {
      const plane = parseMirrorPlane((v as { plane?: unknown } | undefined)?.plane);
      const frame = resolveFrame((v as { plane?: unknown } | undefined)?.plane);
      return plane && "normal" in plane ? { kind: "plane", at: plane.origin, way: unit(plane.normal), ...(frame ? { frame } : {}) } : fail("a point, or a corner, an edge, a face or a plane of the model");
    }
    const off = (): { result: StepResult } => (ctx.onPath.delete(step.stepId), stepRetracted(step));
    const own = (component: string) => (component === ownComp ? null : fail("it belongs to another component; cross-component references wait for step A2"));
    switch (pick.kind) {
      case "vertex": {
        const at = this.locateVertex(step, pick.ref, folded, ctx);
        if ("retracted" in at) return off();
        return "result" in at ? at : (own(at.component) ?? { kind: "point", at: at.point, maker: at.maker });
      }
      case "edge": {
        const edge = this.edgeOnBody(step, folded, ctx, pick.ref, (maker, name, what) => {
          const b = this.namedBody(ctx, typeof maker === "string" ? maker : undefined, name, step.stepId);
          return "error" in b ? fail(`${what}: ${b.error}`) : b;
        });
        if ("retracted" in edge) return off();
        if ("result" in edge) return edge;
        const curve = edge.kept[0]?.curve, maker = edge.body.maker;
        if (!curve) return fail(`edge ${edge.role} is no longer on ${edge.body.name}: a later step changed it`);
        const away = own(edge.body.component);
        if (away) return away;
        if (curve.kind === "circle" || curve.kind === "arc") return { kind: "circle", at: curve.center, ...this.rimWay(edge.body.body, edge.kept[0]!.mid, curve.normal), line: { origin: curve.center, dir: curve.normal }, maker };
        return { kind: "point", at: edge.at, maker };
      }
      case "plane": {
        const at = this.locatePlane(step, pick.ref, folded, ctx);
        if ("retracted" in at) return off();
        return "result" in at ? at : (own(at.component) ?? { kind: "plane", at: at.frame.origin, way: at.frame.normal, frame: at.frame });
      }
      case "face": {
        const face = this.locateFace(step, pick.ref, folded, ctx);
        if ("retracted" in face) return off();
        if ("result" in face) return face;
        const away = own(face.component);
        if (away) return away;
        const maker = face.part.maker, k = this.facesHolding(face.now, face.at);
        const middle = this.reads.take({ op: "topology", body: face.now }).faces.find((f) => f.index === k[0])?.center ?? face.at;
        if (face.geometry.plane) return { kind: "face", at: middle, way: face.geometry.plane.normal, maker };
        const line = roundAxis(k.length === 1 ? this.reads.take({ op: "faceSurfaces", body: face.now })[k[0]!] : undefined);
        return line ? { kind: "round", at: middle, line, maker } : { kind: "curved", at: middle, maker };
      }
    }
  }

  /** Which way a round edge faces out of its body: as the flat face it is the rim of does. None between two round faces. */
  private rimWay(body: Body, mid: Vec3, axis: Vec3): { way?: Vec3 } {
    const edge = this.reads.take({ op: "topology", body }).edges.find((e) => dist3(e.midpoint, mid) < 1e-6)?.index;
    for (const face of edge === undefined ? [] : (this.edgeTopology(body).edges[edge]?.faces ?? [])) {
      const at = this.reads.take({ op: "faceInside", body, face }), plane = at && this.reads.take({ op: "faceGeometry", body, at })?.plane;
      if (plane && Math.abs(dot(unit(plane.normal), unit(axis))) > 1 - 1e-9) return { way: unit(plane.normal) };
    }
    return {};
  }

  /** One side of an Align (align.ts) as its param `key` says it, in the coordinates of the step's component, with the maker
   *  of the body it is on. */
  private alignSide(step: FoldedStep, key: string, folded: Folded, ctx: Ctx, ownComp: string): (AlignSide & { maker?: string }) | { result: StepResult } {
    const v = step.params[key], fail = (error: string) => stepFailed(step, `${key}: ${error}`);
    if (v === "origin") return { at: [0, 0, 0], way: null };
    if (isVec3(v)) return { at: v, way: null };
    const o = v as { x?: Vec3; middle?: boolean; sketch?: string; point?: string; curve?: string; frame?: { origin?: Vec3; z: Vec3; x?: Vec3 } }, x = o.x ? { x: o.x } : {};
    if (o.frame) return { at: o.frame.origin ?? [0, 0, 0], way: o.frame.z, round: true, ...(o.frame.x ? { x: o.frame.x } : {}) };
    if (o.sketch !== undefined) {
      const sketch = ctx.sketches.get(o.sketch);
      if (!sketch) return ctx.onPath.has(o.sketch) ? stepSkipped(step, `sketch ${o.sketch} did not build`) : fail(`sketch ${o.sketch} is not on the path`);
      if (sketch.component !== ownComp) return fail(`sketch ${o.sketch} belongs to another component; cross-component references wait for step A2`);
      if (!sketch.finished) return stepSkipped(step, "sketch is not finished or did not solve");
      const m = sketch.model, curve = m.curves.find((c) => c.id === o.curve);
      if (o.curve !== undefined && !curve) return fail(`the sketch has no curve ${o.curve}`);
      if (curve && !("center" in curve)) return fail(`curve ${curve.id} is no circle, arc or ellipse`);
      const id = curve && "center" in curve ? curve.center : resolvePoint(m, o.point!);
      if (id === null) return fail(`the sketch has no point ${o.point}`);
      return { at: toWorld(sketch.frame, pointById(m, id).pos), way: sketch.frame.normal, round: true, x: sketch.frame.xDir, ...x };
    }
    const pick = this.stepPick(step, key, folded, ctx, ownComp);
    if ("result" in pick) return pick;
    const on = pick.maker === undefined ? {} : { maker: pick.maker };
    switch (pick.kind) {
      case "point": return { at: pick.at, way: null, ...on };
      case "circle": return pick.way ? { at: pick.at, way: pick.way, round: true, ...x, ...on } : fail("that round edge lies between two curved faces and faces out of its body neither way");
      case "face": return { at: pick.at, way: pick.way!, flat: o.middle !== true, ...x, ...on };
      case "plane": return { at: pick.at, way: pick.way!, flat: true, ...(pick.frame ? { x: pick.frame.xDir } : {}), ...x };
      // A round face has an axis, and says nothing of a place along it: for `coaxial` alone.
      case "round": return step.params["coaxial"] === true ? { at: pick.line!.origin, way: pick.line!.dir, round: true, ...on } : fail("that face is not flat: name its round edge, or give coaxial: true to use its axis");
      case "curved": return fail("that face is neither flat nor round");
    }
  }

  /** solid.align (upstream eval_more.rs Align): bodies moved so that one of their sides meets a side of what stays, worked
   *  out again at every rebuild, so they follow what they are aligned to. Each keeps its name and its faces' roles. */
  private alignBodies(step: FoldedStep, folded: Folded, ctx: Ctx, ownComp: string): { result: StepResult } {
    const p = step.params, fail = (error: string) => stepFailed(step, error);
    const wrong = bodyStepError(step.command, p);
    if (wrong) return fail(`${wrong[0].slice(1)} must be ${wrong[1]}`);
    const bodies = this.stepBodies(step, ctx, "bodies", ownComp);
    if ("result" in bodies) return bodies;
    if (!bodies.length) return fail("bodies must list bodies");
    const from = this.alignSide(step, "from", folded, ctx, ownComp);
    if ("result" in from) return from;
    const to = this.alignSide(step, "to", folded, ctx, ownComp);
    if ("result" in to) return to;
    const moves = (maker: string) => bodies.some((b) => b.maker === maker), named = (maker: string) => ctx.makers.get(maker) ?? maker;
    if (from.maker !== undefined && !moves(from.maker)) return fail(`from is on ${named(from.maker)}, which is not moved: pick the start on a body in \`bodies\``);
    if (to.maker !== undefined && moves(to.maker)) return fail(`to is on ${named(to.maker)}, a body that moves: pick the target on what stays`);
    const motion = alignMotion(from, to, p as AlignHow);
    if (typeof motion === "string") return fail(motion);
    const names = this.namesOfEach(step, ctx, bodies);
    return this.buildBodies(step, ctx, hash([step.stepId, motion, names.key, bodies.map((b) => [b.maker, ctx.stepHash.get(b.step) ?? ""])]), bodies.map((b) => b.name), () => ({
      changes: bodies.map((b) => ({ name: b.name, maker: b.maker, body: this.kernel.take({ op: "transform", body: b.body, matrix: motion }), topology: handedOn(movedTopology(names.of(b), motion)), motion })),
      primary: bodies[0]!.name,
    }));
  }

  /** A body with its faces' names, as the kernel's edits take it. */
  private namedSource(ctx: Ctx, b: ResolvedBody): { body: Body; topology: Topology } {
    return { body: b.body, topology: ctx.topologyOf.get(b.body) ?? this.kernel.take({ op: "topology", body: b.body }) };
  }

  /** The plane a step's param says (parseMirrorPlane), in the coordinates of the step's component. */
  private stepPlane(step: FoldedStep, v: unknown, folded: Folded, ctx: Ctx, ownComp: string): { origin: Vec3; normal: Vec3 } | { result: StepResult } {
    const read = parseMirrorPlane(v);
    if (!read) return stepFailed(step, `${JSON.stringify(v)} is no plane`);
    if (!("plane" in read) && !("face" in read)) return { origin: read.origin, normal: unit(read.normal) };
    const located = "plane" in read ? this.locatePlane(step, read.plane, folded, ctx) : this.locateFace(step, read.face, folded, ctx);
    if ("retracted" in located) {
      ctx.onPath.delete(step.stepId);
      return stepRetracted(step);
    }
    if ("result" in located) return located;
    if (located.component !== ownComp) return stepFailed(step, "the plane belongs to another component; cross-component references wait for step A2");
    if ("frame" in located) return { origin: located.frame.origin, normal: located.frame.normal };
    const own = located.geometry.plane;
    return own ? { origin: own.origin, normal: own.normal } : stepFailed(step, `face ${located.info.role} of step ${located.ref.step} is curved: a flat face says a plane`);
  }

  /**
   * solid.offset_face, solid.transform_face, solid.replace_face, face.delete and solid.split_face (upstream eval.rs
   * OffsetFace, TransformFace, DeleteFace and SplitFace, and eval_more.rs ReplaceFace): faces of a body that stands moved,
   * taken away or cut apart. The body keeps its name, its maker and every face its role; the pieces of a face that was cut
   * are numbered (`top#1`, `top#2`). A distance or a motion of nothing leaves the faces where they are, as upstream: a
   * parameter may pass through it. Only a split takes faces of several bodies.
   */
  private faceEdit(step: FoldedStep, folded: Folded, ctx: Ctx, ownComp: string): { result: StepResult } {
    const p = step.params, fail = (error: string) => stepFailed(step, error);
    const wrong = bodyStepError(step.command, p);
    if (wrong) return fail(`${wrong[0].slice(1)} must be ${wrong[1]}`);
    const splits = step.command === "solid.split_face", toDo = { "solid.offset_face": "offset", "solid.transform_face": "move", "solid.replace_face": "replace", "face.delete": "delete" }[step.command] ?? "split";
    const refs = step.command === "solid.transform_face" ? [parseFaceRef(p["face"])!].filter(Boolean) : (parseFaceRefs(p["faces"]) ?? []);
    if (!refs.length) return fail("name the faces, each {step, role}");
    const found = this.pickedFaces(step, refs, folded, ctx);
    if ("result" in found) return found;
    const on: { body: ResolvedBody; topology: Topology; faces: number[] }[] = [];
    for (const f of found.located) {
      let own = on.find((x) => x.body.maker === f.maker);
      if (!own) {
        if (on.length && !splits) return fail(`the picked faces are on more than one body (${on[0]!.body.name} and ${f.name}): one body at a time`);
        const body = this.namedBody(ctx, f.maker, f.name, step.stepId);
        if ("error" in body) return fail(`the face's body: ${body.error}`);
        if (body.component !== ownComp) return fail(`body ${body.name} belongs to another component; cross-component references wait for step A2`);
        if (isMeshBody(body.body)) return fail(`${body.name} is a mesh body: use Convert Mesh to make it a solid first`);
        if (!splits && !(step.command === "face.delete" && p["heal"] === false) && this.isSurface(body.body)) return fail(`${body.name} is a surface body: ${toDo === "delete" ? "face.delete closes the gap of a solid; give heal: false to take a surface body's faces away" : `this needs a solid to ${toDo} a face of`}`);
        on.push((own = { body, topology: this.namedSource(ctx, body).topology, faces: [] }));
      }
      const k = this.pickedFaceNow(f, own.body, own.topology, toDo);
      if (typeof k === "string") return fail(k);
      if (!own.faces.includes(k)) own.faces.push(k);
    }
    /** What a body comes to, and what of the step's params it is made from. */
    let edit: (source: { body: Body; topology: Topology }, faces: readonly number[]) => { body: Body; topology: Topology };
    let by: readonly unknown[];
    const moved = (move: Extract<RequestOf<"moveFaces">, { by: unknown }>["by"] | null): typeof edit => (source, faces) => (move ? this.kernel.take({ op: "moveFaces", source, faces, by: move }) : source);
    switch (step.command) {
      case "solid.offset_face": {
        const distance = p["distance"] as number;
        by = p["sides"] === "straight" ? [distance, "straight"] : [distance];
        if (p["sides"] === "straight" && Math.abs(distance) >= 1e-9) {
          edit = (source, faces) => this.facesPulled(step, source, faces, distance);
          break;
        }
        edit = moved(Math.abs(distance) < 1e-9 ? null : { kind: "offset", distance });
        break;
      }
      case "solid.transform_face": {
        const own = on[0]!, face = own.topology.faces.find((x) => x.index === own.faces[0])!;
        const angle = typeof p["angle"] === "number" ? p["angle"] % 360 : 0, t = (p["translate"] as Vec3 | undefined) ?? [0, 0, 0];
        const turn = angle ? turnedBy((p["axis"] as Vec3 | undefined) ?? [0, 0, 1], angle, (p["origin"] as Vec3 | undefined) ?? face.center) : IDENTITY_MAT;
        const matrix = mulMat(translationMat(t), turn);
        by = [matrix];
        edit = moved(angle === 0 && Math.hypot(...t) < 1e-9 ? null : { kind: "motion", matrix });
        break;
      }
      case "solid.replace_face": {
        const onto = this.stepPlane(step, p["target"] ?? { face: p["target_face"] }, folded, ctx, ownComp);
        if ("result" in onto) return onto;
        by = [onto.origin, onto.normal];
        edit = moved({ kind: "onto", plane: onto });
        break;
      }
      case "face.delete": {
        const heal = p["heal"] !== false;
        by = [heal];
        edit = (source, faces) => {
          if (heal) return this.kernel.take({ op: "removeFaces", source, faces });
          const { rest } = this.kernel.take({ op: "unstitch", source, faces });
          if (!rest) throw new RangeError(`those are all the faces of ${on[0]!.body.name}: solid.remove takes a whole body away`);
          return rest;
        };
        break;
      }
      default: {
        const tool = this.faceSplitter(step, folded, ctx, ownComp, on.map((x) => x.body));
        if ("result" in tool) return tool;
        by = tool.key;
        edit = (source, faces) => this.kernel.take({ op: "splitFaces", source, faces, tools: tool.tools, ...(tool.laid ? { laid: tool.laid } : {}) });
      }
    }
    const names = splits ? this.namesOfEach(step, ctx, on.map((x) => x.body)) : null;
    const key = hash([step.stepId, by, names?.key ?? null, on.map((x) => [x.faces, x.body.maker, ctx.stepHash.get(x.body.step) ?? ""])]);
    const built = this.buildBodies(step, ctx, key, on.map((x) => x.body.name), () => ({
      changes: on.map(({ body, topology, faces }) => ({ name: body.name, maker: body.maker, ...edit({ body: body.body, topology: names?.of(body) ?? topology }, faces) })),
      primary: on[0]!.body.name,
    }));
    if (built.result.status === "ok" && !splits) this.dropLostThreads(ctx, on[0]!.body);
    return built;
  }

  /** Flat faces of a body pulled out of it, or pushed in, by their outlines alone (upstream solid.press_pull, an extrude from
   *  the face): each keeps its role where it comes to lie, and a new wall is `<step>:side(<edge>)` by the edge it rises
   *  from. Every outline is read off the body as it was, so the order of the faces does not count. */
  private facesPulled(step: FoldedStep, source: { body: Body; topology: Topology }, faces: readonly number[], distance: number): { body: Body; topology: Topology } {
    const roleOf = (k: number) => source.topology.faces.find((f) => f.index === k)!.role;
    const slabs = faces.map((k) => {
      const at = this.reads.take({ op: "faceInside", body: source.body, face: k }), role = roleOf(k);
      if (!at || this.reads.take({ op: "faceSurfaces", body: source.body })[k]?.kind !== "plane") throw new RangeError(`face ${role} is curved: straight sides rise from a flat face; leave \`sides\` out to move a curved one`);
      const slab = this.kernel.take({ op: "faceSlab", body: source.body, at, from: Math.min(0, distance), to: Math.max(0, distance) });
      const end = distance > 0 ? "top" : "bottom", foot = distance > 0 ? "bottom" : "top";
      const rises = (wall: string) => {
        const e = slab.topology.edges.find((x) => roleParts(x.role).includes(wall) && roleParts(x.role).includes(foot));
        return e && source.topology.edges.find((x) => Math.hypot(...sub(x.midpoint, e.midpoint)) < 1e-6)?.role;
      };
      const faceRoles: string[] = [];
      for (const f of slab.topology.faces) faceRoles[f.index] = f.role === end ? role : f.role === foot ? `${step.stepId}:${role}~${foot}` : `${step.stepId}:side(${rises(f.role) ?? f.role})`;
      return { body: slab.body, faceRoles };
    });
    let own = source;
    for (const slab of slabs) {
      const faceRoles: string[] = [];
      for (const f of own.topology.faces) faceRoles[f.index] = f.role;
      const made = this.kernel.take({ op: "boolean", operation: distance > 0 ? "join" : "cut", target: { body: own.body, faceRoles }, tools: [slab] });
      if (!made.body) throw new RangeError("pushed that far in, the faces leave nothing of the body");
      own = { body: made.body, topology: made.topology };
    }
    return own;
  }

  /** solid.vertex_chamfer (upstream eval.rs VertexChamfer): corners of a body cut off, each by the plane through a point on
   *  its three edges. The body keeps its name and its faces their roles; each triangle is `<step>:blend(<corner>)`. */
  private cutCorners(step: FoldedStep, folded: Folded, ctx: Ctx, ownComp: string): { result: StepResult } {
    const p = step.params, fail = (error: string) => stepFailed(step, error);
    const wrong = bodyStepError(step.command, p);
    if (wrong) return fail(`${wrong[0].slice(1)} must be ${wrong[1]}`);
    const corners: { at: Vec3; name: string }[] = [];
    let maker: string | undefined;
    for (const { ref } of bodyStepRefs(step.command, p)) {
      const at = this.locateVertex(step, ref, folded, ctx);
      if ("retracted" in at) return ctx.onPath.delete(step.stepId), stepRetracted(step);
      if ("result" in at) return at;
      if (at.component !== ownComp) return fail("a corner belongs to another component; cross-component references wait for step A2");
      if (maker !== undefined && at.maker !== maker) return fail(`the picked corners are on more than one body (${ctx.makers.get(maker) ?? maker} and ${ctx.makers.get(at.maker) ?? at.maker}): one body at a time`);
      maker = at.maker;
      corners.push({ at: at.point, name: at.ref.role ?? String(at.ref.index) });
    }
    if (maker === undefined) return fail("name the corners, each {step, role}");
    const body = this.namedBody(ctx, maker, ctx.makers.get(maker) ?? maker, step.stepId);
    if ("error" in body) return fail(`the corners' body: ${body.error}`);
    if (isMeshBody(body.body)) return fail(`${body.name} is a mesh body: use Convert Mesh to make it a solid first`);
    if (this.isSurface(body.body)) return fail(`${body.name} is a surface body: this cuts corners off a solid`);
    const d = p["distance"] as number, distances = [d, (p["distance2"] as number | undefined) ?? d, (p["distance3"] as number | undefined) ?? d] as const;
    const cuts = cornerCuts(corners, this.reads.take({ op: "edgeShapes", body: body.body }), distances);
    if (typeof cuts === "string") return fail(cuts);
    const key = hash([step.stepId, distances, corners, maker, ctx.stepHash.get(body.step) ?? ""]);
    return this.buildBodies(step, ctx, key, [body.name], () => {
      let own = this.namedSource(ctx, body);
      for (const [i, cut] of cuts.entries()) {
        const made = this.kernel.take({ op: "meshToSolid", mesh: cut.tool, tolerance: 1e-7 }), name = `${step.stepId}:blend(${corners[i]!.name})`;
        const source = (x: { body: Body; topology: Topology }, role: (f: FaceInfo) => string) => ({ body: x.body, faceRoles: x.topology.faces.reduce<string[]>((all, f) => ((all[f.index] = role(f)), all), []) });
        // The tool's other faces lie outside the body: only its base, which looks away from the corner, leaves one.
        const tool = source(made, (f) => (dot(f.normal, cut.normal) < -1 + 1e-9 ? name : `${name}~${f.index}`)), target = source(own, (f) => f.role);
        const where = `(${cut.at.map((x) => +x.toFixed(6) + 0).join(", ")})`;
        const taken = this.kernel.take({ op: "boolean", operation: "intersect", target, tools: [tool] });
        if (!taken.body || !takesCorner(this.reads.take({ op: "measure", body: taken.body }).volume_mm3 ?? 0, cut)) throw new RangeError(`the corner at ${where} can't be cut off: it must point outward between three flat faces, with no other part of ${body.name} in the way`);
        const rest = this.kernel.take({ op: "boolean", operation: "cut", target, tools: [tool] });
        if (!rest.body) throw new RangeError(`cutting the corner at ${where} off would leave nothing of ${body.name}`);
        own = { body: rest.body, topology: rest.topology };
      }
      return { changes: [{ name: body.name, maker: body.maker, ...own }], primary: body.name };
    });
  }

  /** What solid.split_face cuts with: a plane, the surface of a face, or curves of a sketch. A planar curve is carried on
   *  past its open ends and swept along the sketch's normal; with a `direction` of its own, and for a 3D curve, it is laid
   *  onto the faces instead, a 3D curve without one by the shortest way. */
  private faceSplitter(step: FoldedStep, folded: Folded, ctx: Ctx, ownComp: string, on: readonly ResolvedBody[]): { tools: SplitTool[]; laid?: { pieces: SpacePiece[]; along?: Vec3 }; key: unknown[] } | { result: StepResult } {
    const p = step.params, fail = (error: string) => stepFailed(step, error);
    if (p["plane"] !== undefined) {
      const plane = this.stepPlane(step, p["plane"], folded, ctx, ownComp);
      return "result" in plane ? plane : { tools: [{ kind: "plane", ...plane }], key: ["plane", plane.origin, plane.normal] };
    }
    if (p["tool"] !== undefined) {
      const face = this.faceOnBody(step, folded, ctx, parseFaceRef(p["tool"])!, (maker, name, what) => {
        const b = this.namedBody(ctx, typeof maker === "string" ? maker : undefined, name, step.stepId);
        if ("error" in b) return fail(`${what}: ${b.error}`);
        return b.component === ownComp ? b : fail(`${what}: body ${b.name} belongs to another component; cross-component references wait for step A2`);
      });
      if ("retracted" in face) {
        ctx.onPath.delete(step.stepId);
        return stepRetracted(step);
      }
      return "result" in face ? face : { tools: [{ kind: "surface", body: face.body.body, face: face.index }], key: ["surface", face.body.maker, ctx.stepHash.get(face.body.step) ?? "", face.index] };
    }
    const id = String(p["sketch"]), sketch = ctx.sketches.get(id);
    if (!sketch) return ctx.onPath.has(id) ? stepSkipped(step, `sketch ${id} did not build`) : fail(`sketch ${id} is not on the path`);
    if (sketch.component !== ownComp) return fail(`sketch ${id} belongs to another component; cross-component references wait for step A2`);
    if (!sketch.finished) return stepSkipped(step, "sketch is not finished or did not solve");
    const planar = sketch.model.curves.filter((c) => !c.construction).map((c) => c.id);
    const named = Array.isArray(p["wires"]) ? p["wires"].map(String) : null;
    const wires = named ?? (planar.length ? [] : (sketch.model.wires ?? []).filter((w) => !isPointWire(w)).map((w) => w.id));
    const ids = wires.length ? wires : planar;
    if (!ids.length) return fail(`sketch ${id} has no curve to split the faces with`);
    const along = p["direction"] as Vec3 | undefined;
    if (!wires.length && !along) {
      let chains: ProfileSegment[][];
      try {
        chains = p["loops"] === true ? curveChains(sketch.model, ids) : ids.map((c) => [...curvePieces(sketch.model, sketch.model.curves.find((x) => x.id === c)!)]);
      } catch (e) {
        return fail(e instanceof Error ? e.message : String(e));
      }
      return { tools: chains.map((chain) => ({ kind: "curves", chain, frame: sketch.frame, extend: true })), key: ["curves", chains, sketch.frame] };
    }
    const place = ownComp === ROOT_COMPONENT ? null : componentFrame(ctx.components, ownComp), curves = pathCurves(sketch.model, sketch.frame, place, ids);
    if (typeof curves === "string") return fail(curves);
    // An open curve runs on straight past its ends, further than the bodies reach.
    const boxes = on.map((b) => this.reads.take({ op: "measure", body: b.body }).bbox), reach = 2 * Math.max(...boxes.map((b) => Math.hypot(...sub(b.max, b.min))));
    const pieces = curves.flatMap(({ id, pieces }): SpacePiece[] => {
      const from = pieceStart(pieces[0]!), to = pieceEnd(pieces.at(-1)!);
      if (Math.hypot(...sub(from, to)) < 1e-6) return [...pieces];
      const back = pieceTangent(pieces[0]!, 0), on = pieceTangent(pieces.at(-1)!, 1);
      return [{ kind: "line", from: add(from, back, -reach), to: from, curveId: id }, ...pieces, { kind: "line", from: to, to: add(to, on, reach), curveId: id }];
    });
    return { tools: [], laid: { pieces, ...(along ? { along } : {}) }, key: ["laid", pieces, along ?? null] };
  }

  /** Takes the threads and plain holes off the record whose wall a step moved or took away: of body `was`, those round whose
   *  axis the body as it stands has no wall of their size any more. */
  private dropLostThreads(ctx: Ctx, was: ResolvedBody): void {
    const now = ctx.bodies.get(was.name);
    if (!now || !ctx.threads.some((t) => t.maker === was.maker)) return;
    const walls = (b: Body) => this.reads.take({ op: "faceSurfaces", body: b }).flatMap((f) => (f.kind === "cylinder" ? [f] : []));
    const before = walls(was.body), after = walls(now.body);
    const round = (t: ThreadInfo) => (f: ReturnType<typeof walls>[number]) => {
      const w = sub(f.origin, t.axis_point);
      return Math.abs(dot(f.axis, t.axis)) > 1 - 1e-9 && Math.hypot(...sub(w, scale(t.axis, dot(w, t.axis)))) < 1e-6;
    };
    const radii = (fs: ReturnType<typeof walls>, t: ThreadInfo) => fs.filter(round(t)).map((f) => f.radius);
    ctx.threads = ctx.threads.filter((t) => {
      if (t.maker !== was.maker) return true;
      const had = radii(before, t), has = radii(after, t);
      return !had.length || had.some((r) => has.some((x) => Math.abs(x - r) < 1e-6));
    });
  }

  /** body.repair: an open or faulty body made sound (the kernel's `repair`). The body keeps its name and its faces their
   *  roles; a hole that was closed has the face `<step>:patch`. */
  private repairBody(step: FoldedStep, ctx: Ctx, ownComp: string): { result: StepResult } {
    const p = step.params, bodies = this.stepBodies(step, ctx, "body", ownComp);
    if ("result" in bodies) return bodies;
    const body = bodies[0];
    if (!body) return stepFailed(step, "body: a body's name");
    const gap = (p["gap"] as number | undefined) ?? DEFAULT_REPAIR_GAP, patchHoles = p["patch_holes"] === true;
    const key = hash([step.stepId, gap, patchHoles, body.maker, ctx.stepHash.get(body.step) ?? ""]);
    return this.buildBodies(step, ctx, key, [body.name], () => {
      const made = this.kernel.take({ op: "repair", source: this.namedSource(ctx, body), gap, patchHoles });
      return { changes: [{ name: body.name, maker: body.maker, body: made.body, topology: rolesThrough(made.topology, (r) => r.split("|").map((x) => (/^patch(#\d+)?$/.test(x) ? `${step.stepId}:${x}` : x)).join("|")) }], primary: body.name, repaired: made.report };
    });
  }

  /** The box round `bodies`, as they stand. */
  private boxRound(bodies: readonly Body[]): { min: Vec3; max: Vec3 } {
    const boxes = bodies.map((body) => this.reads.take({ op: "measure", body }).bbox);
    const ends = (k: "min" | "max", f: (...n: number[]) => number) => [0, 1, 2].map((i) => f(...boxes.map((b) => b[k][i]!))) as unknown as Vec3;
    return { min: ends("min", Math.min), max: ends("max", Math.max) };
  }

  /** solid.scale (upstream eval.rs Scale): bodies grown or shrunk about one point, alike in every direction or by a factor for
   *  each. They keep their names and their faces' roles. A `size` is kept as the factors that reach it from the size the
   *  bodies had when the step landed (`decided.size_from`), so a later change of them scales with it. Threads and holes of a
   *  scaled body are no standard ones any more: they go off the record, with a warning. */
  private scaleBodies(step: FoldedStep, folded: Folded, ctx: Ctx, ownComp: string): { result: StepResult } {
    const p = step.params, fail = (error: string) => stepFailed(step, error);
    const wrong = bodyStepError(step.command, p);
    if (wrong) return fail(`${wrong[0].slice(1)} must be ${wrong[1]}`);
    const bodies = this.stepBodies(step, ctx, "bodies", ownComp);
    if ("result" in bodies) return bodies;
    if (!bodies.length) return fail("bodies must list bodies");
    let factors: Vec3;
    if (p["size"] !== undefined) {
      const recorded = step.decided?.["size_from"], box = isVec3(recorded) ? null : this.boxRound(bodies.map((b) => b.body));
      const from = box ? sub(box.max, box.min) : (recorded as Vec3);
      const flat = (p["size"] as (number | null)[]).findIndex((x, i) => x !== null && !(from[i]! > 1e-9));
      if (flat >= 0) return fail(`the bodies are flat along ${"XYZ"[flat]}, so no factor gives them a size there: leave it out`);
      factors = (p["size"] as (number | null)[]).map((x, i) => (x === null ? 1 : x / from[i]!)) as unknown as Vec3;
      if (box) this.decide(ctx, step, { size_from: from });
    } else factors = typeof p["factor"] === "number" ? [p["factor"], p["factor"], p["factor"]] : (p["factors"] as Vec3);
    let about = (p["origin"] as Vec3 | undefined) ?? ([0, 0, 0] as Vec3);
    if (p["about"] === "centre") {
      const box = this.boxRound(bodies.map((b) => b.body));
      about = scale(add(box.min, box.max), 0.5);
    } else if (p["about"] !== undefined) {
      const at = this.stepPick(step, "about", folded, ctx, ownComp);
      if ("result" in at) return at;
      about = at.at;
    }
    const names = this.namesOfEach(step, ctx, bodies);
    const key = hash([step.stepId, JSON.stringify([factors, about]), names.key, bodies.map((b) => [b.maker, ctx.stepHash.get(b.step) ?? ""])]);
    const same = factors.every((k) => k === 1), lost = same ? [] : ctx.threads.filter((t) => bodies.some((b) => b.maker === t.maker));
    const on = (q: Vec3): Vec3 => [about[0] + factors[0] * (q[0] - about[0]), about[1] + factors[1] * (q[1] - about[1]), about[2] + factors[2] * (q[2] - about[2])];
    // A normal goes by the factors' inverses.
    const facing = (n: Vec3): Vec3 => unit([n[0] / factors[0], n[1] / factors[1], n[2] / factors[2]]);
    const built = this.buildBodies(step, ctx, key, bodies.map((b) => b.name), () => ({
      changes: bodies.map((b) => {
        const t = names.of(b);
        if (same) return { name: b.name, maker: b.maker, body: b.body, topology: handedOn(t) };
        const body = this.kernel.take({ op: "scale", body: b.body, about, factors });
        // The kernel keeps the order of the faces, edges and corners.
        return { name: b.name, maker: b.maker, body, topology: handedOn({ faces: t.faces.map((f) => ({ ...f, center: on(f.center), normal: facing(f.normal) })), edges: t.edges.map((e) => ({ ...e, midpoint: on(e.midpoint) })), ...(t.vertices ? { vertices: t.vertices.map((v) => ({ ...v, point: on(v.point) })) } : {}) }) };
      }),
      primary: bodies[0]!.name,
    }));
    if (built.result.status !== "ok" || same) return built;
    ctx.threads = ctx.threads.filter((t) => !lost.includes(t));
    this.scaleCarries(ctx, bodies, on);
    const threaded = bodies.flatMap((b) => lost.filter((t) => t.maker === b.maker && !t.plain).map((t) => `scaling ${b.name} dropped thread record ${t.designation} (a scaled body no longer carries that standard thread)`));
    return threaded.length ? { result: { ...built.result, warning: [built.result.warning, ...new Set(threaded)].filter(Boolean).join("; ") } } : built;
  }

  /** The points by which the looks of faces were given, on bodies that were scaled, where they are now (as `carry`). */
  private scaleCarries(ctx: Ctx, bodies: readonly ResolvedBody[], on: (q: Vec3) => Vec3): void {
    const own = new Set(bodies.map((b) => b.maker));
    ctx.appearances.faces.forEach((f, i) => {
      if (own.has(f.maker)) ctx.appearances.faces[i] = { ...f, point: on(f.point) };
    });
    for (const maker of own) {
      const paint = ctx.importedPaint.get(maker);
      if (paint) ctx.importedPaint.set(maker, { ...paint, faces: paint.faces.map((f) => ({ ...f, point: on(f.point) })) });
    }
  }

  /** solid.bounding_solid (upstream eval.rs BoundingSolid): a box round bodies as they stand, larger by a margin. */
  private boundingSolid(step: FoldedStep, folded: Folded, ctx: Ctx, ownComp: string): { result: StepResult } {
    const p = step.params, fail = (error: string) => stepFailed(step, error);
    const wrong = bodyStepError(step.command, p);
    if (wrong) return fail(`${wrong[0].slice(1)} must be ${wrong[1]}`);
    const { name, taken } = newBodyName(step, ctx, folded);
    if (taken) return fail(taken);
    let bodies: { body: Body; key: unknown }[];
    if (p["bodies"] !== undefined) {
      const named = this.stepBodies(step, ctx, "bodies", ownComp);
      if ("result" in named) return named;
      bodies = named.map((b) => ({ body: b.body, key: [b.maker, ctx.stepHash.get(b.step) ?? ""] }));
    } else bodies = this.bodiesIn(ctx, ownComp, step.stepId).map((b) => ({ body: b.body, key: [b.maker, ctx.stepHash.get(b.step) ?? ""] }));
    if (!bodies.length) return fail("no bodies to bound");
    const margins = (p["margins"] as number[] | undefined) ?? Array<number>(6).fill((p["margin"] as number | undefined) ?? 0);
    return this.buildBody(step, ctx, hash([step.stepId, margins, bodies.map((b) => b.key)]), name, step.stepId, () => {
      const box = this.boxRound(bodies.map((b) => b.body));
      const min = box.min.map((x, i) => x - margins[2 * i]!) as unknown as Vec3, max = box.max.map((x, i) => x + margins[2 * i + 1]!) as unknown as Vec3;
      if (!min.every((x, i) => x < max[i]!)) throw new RangeError("a side's margin reaches past the opposite side of the bodies");
      return this.kernel.take({ op: "primitive", solid: { kind: "box", size: sub(max, min) }, frame: { origin: min, xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] } });
    });
  }

  /** The solids a step names under `key` (stepBodies), none of them open. */
  private stepSolids(step: FoldedStep, ctx: Ctx, key: string, ownComp: string): ResolvedBody[] | { result: StepResult } {
    const bodies = this.stepBodies(step, ctx, key, ownComp);
    if ("result" in bodies) return bodies;
    const open = bodies.find((b) => !this.measure(b.body).closed);
    return open ? stepFailed(step, `${open.name} is a surface body: ${step.command} needs closed solids as tools`) : bodies;
  }

  /** What a join, cut or intersect of a step of bodySteps.ts applies to (boolScope): `but` are the bodies it leaves alone
   *  unless it names them. Null for a new body. */
  private stepScope(step: FoldedStep, folded: Folded, ctx: Ctx, but: readonly ResolvedBody[]): BoolScope | null | { result: StepResult } {
    const operation = (step.params["operation"] ?? "new") as BooleanOperation | "new";
    if (operation === "new") return null;
    const scope = this.boolScope(step, folded, ctx, operation);
    if ("result" in scope) return scope;
    const left = scope.targets.filter((t) => !but.some((b) => b.maker === t.maker));
    if (scope.named && left.length < scope.targets.length) return stepFailed(step, `${but.find((b) => scope.targets.some((t) => t.maker === b.maker))!.name} is the tool: it cannot be a target too`);
    return left.length || operation === "join" ? { ...scope, targets: left } : stepFailed(step, `no body to ${operation} but the tool`);
  }

  /** solid.boundary_fill (upstream eval.rs BoundaryFill; boundaryFill.ts): a body for each cell, or all of them joined to
   *  others, cut from them or kept to what they share. */
  private boundaryFill(step: FoldedStep, folded: Folded, ctx: Ctx, ownComp: string): { result: StepResult } {
    const p = step.params, fail = (error: string) => stepFailed(step, error);
    const wrong = bodyStepError(step.command, p);
    if (wrong) return fail(`${wrong[0].slice(1)} must be ${wrong[1]}`);
    const tools = this.stepSolids(step, ctx, "tools", ownComp);
    if ("result" in tools) return tools;
    const planes: { origin: Vec3; normal: Vec3 }[] = [];
    for (const v of (p["planes"] as unknown[] | undefined) ?? []) {
      const plane = this.stepPlane(step, v, folded, ctx, ownComp);
      if ("result" in plane) return plane;
      planes.push(plane);
    }
    const removes = p["remove_tools"] === true, scope = this.stepScope(step, folded, ctx, removes ? tools : []);
    if (scope && "result" in scope) return scope;
    const points = p["cells"] as Vec3[], operation = (p["operation"] ?? "new") as BooleanOperation | "new";
    const key = [step.stepId, operation, JSON.stringify([points, planes]), removes, tools.map((b) => [b.maker, ctx.stepHash.get(b.step) ?? ""])];
    const cells = () => filledCells(this.kernel, tools.map((t) => ({ ...this.roled(ctx, t), name: t.name })), planes, points);
    const gone = removes ? tools.map((t) => ({ name: t.name, maker: t.maker, body: null })) : [];
    if (!scope || !scope.targets.length) {
      const makers = Array.from({ length: points.length }, (_, k) => (k ? `${step.stepId}${PLACE_MARK}${k + 1}` : step.stepId)), names = this.cellNames(step, folded, ctx, makers.length);
      const order = ctx.order.get(step.stepId) ?? 0;
      for (const [k, name] of names.entries()) {
        // A removed tool's name is free only after this step.
        const holder = ctx.bodies.get(name);
        if (holder) return fail(`body name ${name} is already used by step ${makerStep(holder.maker)}`);
        if (k) ctx.order.set(makers[k]!, order + k / (makers.length + 1)), ctx.stepComponent.set(makers[k]!, ownComp);
      }
      return this.buildBodies(step, ctx, hash(key), [...names, ...gone.map((g) => g.name)], () => ({
        changes: [...cells().map((c, k) => ({ name: names[k]!, maker: makers[k]!, body: c.body, topology: rolesThrough(c.topology, (role) => roleParts(role).map((r) => `${step.stepId}:${r}`).join("|")) })), ...gone],
        primary: names[0]!,
      }));
    }
    return this.buildBodies(step, ctx, hash([...key, scope.named, scope.targets.map((t) => [t.maker, ctx.stepHash.get(t.step) ?? ""]), ...crossKeys(ctx, readerOf(ctx, step), scope.targets), ...leftKey(ctx, scope)]), [...scopeNames(scope), ...gone.map((g) => g.name)], () => {
      const [first, ...rest] = cells().map((c) => ({ body: c.body, faceRoles: rolesByIndex(c.topology), topology: c.topology }));
      const made = rest.length ? this.kernel.take({ op: "boolean", operation: "join", target: first!, tools: rest }) : first!;
      const outcome = this.applyTool(ctx, step, operation as BooleanOperation, { body: made.body!, topology: made.topology }, scope);
      return { ...outcome, changes: [...outcome.changes, ...gone] };
    });
  }

  /** What the bodies a fill makes are called: as its step says, else the first free names. */
  private cellNames(step: FoldedStep, folded: Folded, ctx: Ctx, count: number): string[] {
    const given = (step.params["body_names"] as unknown[] | undefined) ?? [], said = Array.from({ length: count }, (_, k) => (k ? given[k] : (step.params["name"] ?? given[0]))), own = new Set(said);
    let n = 0;
    return said.map((x) => {
      if (typeof x === "string") return x;
      for (const held = namesGiven(folded); ; ) {
        const name = `Body${++n}`;
        if (!own.has(name) && !held.has(name) && !ctx.bodies.has(name) && !ctx.consumed.has(name)) return name;
      }
    });
  }

  /** solid.solid_sweep (upstream eval_solid_sweep.rs; solidSweep.ts): what a solid passes through as it is carried along. */
  private solidSweep(step: FoldedStep, folded: Folded, ctx: Ctx, ownComp: string): { result: StepResult } {
    const p = step.params, fail = (error: string) => stepFailed(step, error);
    const wrong = bodyStepError(step.command, p);
    if (wrong) return fail(`${wrong[0].slice(1)} must be ${wrong[1]}`);
    const tools = this.stepSolids(step, ctx, "tool", ownComp);
    if ("result" in tools) return tools;
    const tool = tools[0]!, along = this.stepMotion(step, ctx, ownComp);
    if ("result" in along) return along;
    const shown = (r: { result: StepResult }) => (along.followed ? followedIn(along.listed!, along.followed, r) : r);
    const scope = this.stepScope(step, folded, ctx, [tool]);
    if (scope && "result" in scope) return shown(scope);
    const operation = (p["operation"] ?? "new") as BooleanOperation | "new";
    return shown(this.ownBodyOrApplied(step, folded, ctx, operation, scope, [step.stepId, JSON.stringify(along.motion), tool.maker, ctx.stepHash.get(tool.step) ?? ""], () => {
      const { body, topology } = this.namedSource(ctx, tool);
      return sweptSolid(this.kernel, { body, topology: handedOn(topology) }, along.motion);
    }));
  }

  /** How a solid sweep carries its tool, its path's curves where they lie now: a curve cut after the step stands for all its
   *  pieces (followSplits). */
  private stepMotion(step: FoldedStep, ctx: Ctx, ownComp: string): { motion: SweepMotion; listed?: readonly string[]; followed?: readonly string[] } | { result: StepResult } {
    const p = step.params, kind = (p["motion"] ?? "path") as SweepMotion["kind"];
    if (kind === "slide") return { motion: { kind, along: scale(unit(p["direction"] as Vec3), p["distance"] as number) } };
    if (kind !== "path") {
      const axis = { origin: (p["origin"] as Vec3 | undefined) ?? [0, 0, 0], direction: (p["axis"] as Vec3 | undefined) ?? [0, 0, 1] }, angle = p["angle"] as number;
      return { motion: kind === "turn" ? { kind, axis, angle } : { kind, axis, angle, pitch: p["pitch"] as number } };
    }
    const path = this.stepPath(step, ctx, ownComp);
    return "result" in path ? path : { motion: { kind, pieces: path.pieces }, listed: path.listed, followed: path.followed };
  }

  /** The path a step of bodySteps.ts or a pattern names (`path_sketch` and `path`), in the coordinates of its component. */
  private stepPath(step: FoldedStep, ctx: Ctx, ownComp: string): { pieces: SpacePiece[]; listed: readonly string[]; followed: readonly string[] } | { result: StepResult } {
    const id = String(step.params["path_sketch"]), sketch = ctx.sketches.get(id);
    if (!sketch) return ctx.onPath.has(id) ? stepSkipped(step, `sketch ${id} did not build`) : stepFailed(step, `sketch ${id} is not on the path`);
    if (sketch.component !== ownComp) return stepFailed(step, `sketch ${id} belongs to another component; cross-component references wait for step A2`);
    if (!sketch.finished) return stepSkipped(step, "sketch is not finished or did not solve");
    const listed = (step.params["path"] as unknown[]).map(String), followed = followSplits(listed, sketch.model.splits, splitsAfter(step, ctx));
    const shown = (error: string) => followedIn(listed, followed, stepFailed(step, error));
    const place = sketch.component === ROOT_COMPONENT ? null : componentFrame(ctx.components, sketch.component);
    const read = pathCurves(sketch.model, sketch.frame, place, followed);
    if (typeof read === "string") return shown(read);
    const pieces = chainPath(curvesInFrame(read, sketch.model, null, worldWiresBack(ctx, ownComp)), null);
    return typeof pieces === "string" ? shown(pieces) : { pieces, listed, followed };
  }

  /** The faces a shell, a full round or a pattern names, as the steps they are named on left them, or why the step stops there: a
   *  reference that names none is a conflict, one answered by a retract takes the step off the path. */
  private pickedFaces(step: FoldedStep, refs: readonly EntityRef[], folded: Folded, ctx: Ctx): { located: PickedFaceAt[] } | { result: StepResult } {
    const located: PickedFaceAt[] = [];
    for (const ref of refs) {
      const face = this.locateFace(step, ref, folded, ctx);
      if ("retracted" in face) {
        ctx.onPath.delete(step.stepId);
        return stepRetracted({ stepId: step.stepId, command: step.command });
      }
      if ("result" in face) return face;
      located.push({ at: face.at, maker: face.part.maker, name: face.part.name, role: face.info.role, on: face.part.body, index: face.info.index - face.part.faceOffset, what: `face ${face.info.role} of step ${face.ref.step}` });
    }
    return { located };
  }

  /** Which face of `body`, as it stands with `topology`, the picked face `f` is now, or why none is: it is gone, or a later
   *  step cut it apart. `toDo` says in the message what the step does with it. */
  private pickedFaceNow(f: PickedFaceAt, body: ResolvedBody, topology: Topology, toDo: string): number | string {
    const k = this.leftOfFace(body, topology, f);
    if (!k) return `${f.what} is no longer on ${body.name}, which has another face level with it: name the face to ${toDo}`;
    // Cut apart since, it is no longer one to name, and its middle does not say which piece is meant.
    if (k.length > 1 && k.pieces) return `${f.what} is in ${k.length} pieces on ${body.name}: name ${toDo === "open" ? "those" : "the one"} to ${toDo} as step ${body.step} does (${k.map((i) => topology.faces.find((x) => x.index === i)!.role).join(", ")})`;
    return k.length === 1 ? k[0]! : `${f.what} is not one face of ${body.name} as it stands`;
  }

  /**
   * solid.fillet's full round (upstream eval_full_round.rs at 0b976da3): the second of the three faces named made one half
   * round between the other two, whose distance sets its radius anew on every replay. The body keeps its name and its other
   * faces their roles; the round is `<step>:blend(<the end's role>)`.
   */
  private fullRound(step: FoldedStep, folded: Folded, ctx: Ctx): { result: StepResult } {
    const failed = (error: string) => stepFailed({ stepId: step.stepId, command: step.command }, error);
    const bad = fullRoundError(step.params);
    if (bad) return failed(`${bad.pointer.slice(1)} must be ${bad.expected}`);
    const found = this.pickedFaces(step, step.params["faces"] as EntityRef[], folded, ctx);
    if ("result" in found) return found;
    const { located } = found, first = located[0]!;
    const other = located.find((f) => f.maker !== first.maker);
    if (other) return failed(`a full round takes three faces of one solid, and these are on ${first.name} and ${other.name}`);
    const body = this.namedBody(ctx, first.maker, first.name, step.stepId);
    if ("error" in body) return failed(`body: ${body.error}`);
    if (body.component !== readerOf(ctx, step)) return failed(`body ${body.name} belongs to another component; cross-component references wait for step A2`);
    const topology = ctx.topologyOf.get(body.body) ?? this.kernel.take({ op: "topology", body: body.body });
    const at: number[] = [];
    for (const f of located) {
      const k = this.pickedFaceNow(f, body, topology, "round");
      if (typeof k === "string") return failed(k);
      at.push(k);
    }
    const key = hash([step.stepId, "full_round", at, body.maker, ctx.stepHash.get(body.step) ?? ""]);
    return this.buildBodies(step, ctx, key, [body.name], () => {
      const made = this.kernel.take({ op: "fullRound", body: body.body, faces: at as [number, number, number], names: { topology, blend: namedAs(`${step.stepId}:blend`) } });
      return { changes: [{ name: body.name, maker: body.maker, body: made.body, topology: made.topology }], primary: body.name, radiusApplied: made.radius };
    });
  }

  /**
   * solid.split_body (upstream eval.rs FeatureKind::Split and eval_plane_trim.rs at 0b976da3): the body cut apart by a
   * plane, several planes, a face's surface, faces as they are, whole bodies or a chain of sketch curves. The body itself
   * is the first piece: it keeps its name, its maker and its faces' names; a face along the cut is `<step>:cut` (`cut(2)`
   * by the second plane, `cut(<face>)` by a face of a body, `cut(<curve>)` by a curve). The other pieces are the bodies of
   * the solid.split_piece steps the split recorded (splitbody.ts), found again by where they lie and by their faces. A
   * split that recorded none (it is being tried) orders its pieces as upstream does and reports them (`decided`).
   */
  private splitBody(step: FoldedStep, folded: Folded, ctx: Ctx, ownComp: string): { result: StepResult } {
    const p = step.params;
    const base = { stepId: step.stepId, command: step.command };
    const fail = (error: string) => stepFailed(base, error);
    const bad = splitBodyError(p);
    if (bad) return fail(`${bad.pointer.slice(1)} must be ${bad.expected}`);
    const bodyOf = (maker: unknown, name: unknown, what: string): ResolvedBody | { result: StepResult } => {
      const b = this.namedBody(ctx, typeof maker === "string" ? maker : undefined, name, step.stepId);
      if ("error" in b) return fail(`${what}: ${b.error}`);
      if (b.component !== ownComp) return fail(`${what}: body ${b.name} belongs to another component; cross-component references wait for step A2`);
      return isMeshBody(b.body) ? fail(`${what}: ${b.name} is a mesh body: use Convert Mesh to make it a solid first`) : b;
    };
    const named = (b: ResolvedBody) => ctx.topologyOf.get(b.body) ?? this.kernel.take({ op: "topology", body: b.body });
    const hashOf = (b: ResolvedBody) => [b.maker, ctx.stepHash.get(b.step) ?? ""];
    const off = (): { result: StepResult } => {
      ctx.onPath.delete(step.stepId);
      return stepRetracted(base);
    };
    const body = bodyOf(step.decided?.["body"], p["body"], "body");
    if ("result" in body) return body;
    const topology = named(body), solid = !this.isSurface(body.body), by = splitBy(p), self = `\`${body.name}\``;
    const recorded = recordedPieces(step.decided), faced = recorded ? step.decided!["facing"] : undefined;
    const cuts: SplitCut[] = [];
    /** The whole bodies it cuts with, as they are called now: a refusal names them. */
    const toolNames: string[] = [];
    /** Whether a solid is among them. */
    let wholeSolid = false;
    const cutKey: unknown[] = [];
    const facing: (Vec3 | null)[] = [];
    const cutRole = (of?: string) => `${step.stepId}:cut${of === undefined ? "" : `(${of})`}`;
    const missed = (what: string) => `${what} does not cut ${self}: the whole body is on one side of it, so there is nothing to split off`;
    const byPlane = (plane: { origin: Vec3; normal: Vec3 }, role: string, refusal: string | null) => {
      const normal = unit(plane.normal), round = Array.isArray(faced) && turnedRound(faced[cuts.length], normal);
      facing.push(round ? scale(normal, -1) : normal);
      cuts.push({ tool: { kind: "plane", origin: plane.origin, normal: facing.at(-1)! }, role, refusal });
      cutKey.push(["plane", plane.origin, facing.at(-1)!]);
    };
    /** The plane of a flat face, facing out of its body. */
    const planeOfFace = (ref: EntityRef, curved: (what: string) => string): { origin: Vec3; normal: Vec3 } | { result: StepResult } => {
      const located = this.locateFace(step, ref, folded, ctx);
      if ("retracted" in located) return off();
      if ("result" in located) return located;
      if (located.component !== ownComp) return fail(`face ${located.info.role} of step ${located.ref.step} belongs to another component; cross-component references wait for step A2`);
      const own = located.geometry.plane;
      return own ? { origin: own.origin, normal: own.normal } : fail(curved(`face ${located.info.role} of step ${located.ref.step}`));
    };
    switch (by.kind) {
      case "planes": {
        if (by.several && !solid) return fail("trimming with planes requires a solid body");
        for (const [i, v] of by.planes.entries()) {
          const read = parseSplitPlane(v)!;
          let plane: { origin: Vec3; normal: Vec3 };
          if ("plane" in read) {
            const located = this.locatePlane(step, read.plane, folded, ctx);
            if ("retracted" in located) return off();
            if ("result" in located) return located;
            if (located.component !== ownComp) return fail("the splitting plane belongs to another component; cross-component references wait for step A2");
            plane = { origin: located.frame.origin, normal: located.frame.normal };
          } else if ("face" in read) {
            const located = planeOfFace(read.face, (what) => `${what} is curved: a splitting plane needs a flat face`);
            if ("result" in located) return located;
            plane = located;
          } else plane = read;
          byPlane(plane, cutRole(by.planes.length > 1 ? String(i + 1) : undefined), by.several ? null : missed("the splitting plane"));
        }
        break;
      }
      case "facePlane": {
        const plane = planeOfFace(by.face, () => "the splitting tool face is no longer planar");
        if ("result" in plane) return plane;
        byPlane(plane, cutRole(), missed("the plane of the tool face"));
        break;
      }
      case "surface": {
        const face = this.faceOnBody(step, folded, ctx, by.face, bodyOf);
        if ("retracted" in face) return off();
        if ("result" in face) return face;
        cuts.push({ tool: { kind: "surface", body: face.body.body, face: face.index }, role: cutRole(), refusal: "the tool does not split the body" });
        cutKey.push(["surface", hashOf(face.body), face.index]);
        break;
      }
      case "faces": {
        const at: number[] = [];
        let tool: ResolvedBody | undefined;
        for (const ref of by.faces) {
          const face = this.faceOnBody(step, folded, ctx, ref, bodyOf);
          if ("retracted" in face) return off();
          if ("result" in face) return face;
          tool ??= face.body;
          if (face.body.maker !== tool.maker) return fail(`the tool faces are on more than one body (${tool.name} and ${face.body.name}): pick faces of one body`);
          if (!at.includes(face.index)) at.push(face.index);
        }
        cuts.push({ tool: { kind: "faces", body: tool!.body, faces: at }, role: at.length > 1 ? rolesOf(named(tool!)).map(cutRole) : cutRole(), refusal: "the tool faces do not cut the body through" });
        cutKey.push(["faces", hashOf(tool!), at]);
        break;
      }
      case "bodies": {
        const makers = [step.decided?.["tool"], ...(Array.isArray(step.decided?.["tool_bodies"]) ? (step.decided["tool_bodies"] as unknown[]) : [])];
        const seen: string[] = [];
        for (const [i, name] of by.bodies.entries()) {
          const tool = bodyOf(makers[i], name, i ? `tool body ${i + 1}` : "tool");
          if ("result" in tool) return tool;
          if (tool.maker === body.maker) return fail(`${self} cannot split itself`);
          if (seen.includes(tool.maker)) return fail(`\`${tool.name}\` is a splitting tool twice`);
          seen.push(tool.maker);
          toolNames.push(tool.name);
          wholeSolid ||= !this.isSurface(tool.body);
          const several = by.bodies.length > 1;
          // One surface body cuts a solid as its picked faces do, and is refused in the same words.
          const sheet = !several && solid && this.isSurface(tool.body);
          cuts.push({ tool: { kind: "faces", body: tool.body, faces: "all" }, role: rolesOf(named(tool)).map((r) => cutRole(several && !qualified(ctx, r) ? `${tool.maker}:${r}` : r)), refusal: sheet ? "the tool faces do not cut the body through" : `\`${tool.name}\` does not cut ${self} through` });
          cutKey.push(["body", hashOf(tool)]);
        }
        break;
      }
      case "curves": {
        const sketch = ctx.sketches.get(by.sketch);
        if (!sketch) return ctx.onPath.has(by.sketch) ? stepSkipped(base, `sketch ${by.sketch} did not build`) : fail(`sketch ${by.sketch} is not on the path`);
        if (sketch.component !== ownComp) return fail(`sketch ${sketch.stepId} belongs to another component; cross-component references wait for step A2`);
        if (!sketch.finished) return stepSkipped(base, "sketch is not finished or did not solve");
        const curves = by.curves.map((id) => sketch.model.curves.find((k) => k.id === id));
        const gone = curves.findIndex((c) => !c);
        if (gone >= 0) return fail(`curve ${by.curves[gone]!} is not in the sketch any more`);
        let chains: ReturnType<typeof curveChains>;
        try {
          chains = curveChains(sketch.model, by.curves);
        } catch (e) {
          return fail(e instanceof Error ? e.message : String(e));
        }
        if (chains.length !== 1) return fail("the sketch curves must join end to end into one chain");
        // Upstream runs a chain the way its first curve is drawn, and an arc counter-clockwise.
        const first = curves[0]!, chain = first.type === "arc" && first.reversed ? reversedChain(chains[0]!) : chains[0]!;
        const line = solid && by.extend && chain.length === 1 && chain[0]!.kind === "line";
        cuts.push({ tool: { kind: "curves", chain, frame: sketch.frame, extend: by.extend }, role: namedAs(cutRole()), refusal: line ? missed("the plane through the sketch line") : `the sketch curves do not cut ${self} through` });
        cutKey.push(["curves", chain, sketch.frame, by.extend]);
      }
    }
    const one = p["trim_piece"] as { sides: boolean[]; at?: Vec3 } | undefined, nameAt = p["keep_name_at"] as Vec3 | undefined;
    const key = hash([step.stepId, cutKey, one ?? null, one ? null : recorded ? ["recorded", recorded] : ["fresh", nameAt ?? null], ...hashOf(body)]);
    const { result } = this.buildBodies(step, ctx, key, [body.name, ...toolNames], () => {
      const source = { body: body.body, topology };
      const outcome = (made: { body: Body; topology: Topology }, more: Partial<Outcome>): Outcome => ({ changes: [{ name: body.name, maker: body.maker, ...made }], primary: body.name, ...more });
      const together = (lumps: readonly SplitLump[]) => {
        if (new Set(lumps.map((l) => l.key)).size < 2) throw new KernelFailure("split", "the trimming planes do not split the body", `${cuts.length} plane(s)`);
        if (lumps.length > MAX_SPLIT_PIECES) throw new KernelFailure("split", `a plane trim can produce at most ${MAX_SPLIT_PIECES} pieces`, `${lumps.length} pieces`);
      };
      const { had, lumps, edges } = this.kernel.take({ op: "split", source, cuts, ...(!one && recorded ? { sides: recorded.map((r) => r.key) } : {}) });
      const joined = (group: readonly number[]) => this.kernel.take({ op: "joinLumps", lumps: group.map((i) => ({ body: lumps[i]!.body, faceRoles: lumps[i]!.faceRoles })), edges });
      if (one) {
        const side = one.sides.map((s) => (s ? "+" : "-")).join("");
        together(lumps);
        const made = lumps.flatMap((l, i) => (l.key === side ? [joined([i])] : []));
        const hit = one.at ? made.filter((x) => this.kernel.take({ op: "holds", body: x.body, at: one.at! })) : made;
        if (hit.length !== 1) throw new KernelFailure("split", "the selected trim piece can no longer be identified", `${made.length} piece(s) on those sides`);
        // No further pieces: the steps of those it made before an edit kept one piece alone go (splitPieceBody).
        return outcome(hit[0]!, { split: { pieces: [], fresh: false, facing } });
      }
      if (recorded) {
        const { groups, more } = recordedGroups(lumps, recorded);
        const pieces = recorded.map((record, i): SplitMade => ({ record, made: groups[i]!.length ? joined(groups[i]!) : null }));
        const first = pieces.findIndex((x) => x.record.piece === undefined);
        const kept = pieces[first]?.made;
        if (!kept) throw new KernelFailure("split", `the piece that keeps the name ${self} is no longer there: edit the split`, `${groups.filter((g) => g.length).length} of ${recorded.length} pieces`);
        return outcome(kept, { split: { pieces, fresh: false, facing }, ...(more ? { warning: `${self} falls into more pieces than when it was split: each new one stays with the piece next to it (edit the split to make bodies of them)` } : {}) });
      }
      if (by.kind === "planes" && by.several) together(lumps);
      const inOrder = splitGroups(lumps, had, by.kind === "planes" && by.several);
      // A whole solid that cuts says which piece is meant, the part inside it, and so does `keep_name_at`. An open sheet's
      // pieces have no volume.
      const byOrder = !solid || nameAt !== undefined || (by.kind === "bodies" && wholeSolid);
      const groups = byOrder ? inOrder : largestFirst(lumps, inOrder);
      if (groups.length > MAX_SPLIT_PIECES) throw new KernelFailure("split", `a split can make at most ${MAX_SPLIT_PIECES} bodies`, `${groups.length} pieces`);
      const pieces = groups.map((g): SplitMade => ({ record: splitPiece(lumps, g), made: joined(g) }));
      if (pieces.length < 2) throw new KernelFailure("split", "the tool does not split the body", "one piece");
      if (nameAt) {
        const hit = pieces.filter((x) => this.kernel.take({ op: "holds", body: x.made!.body, at: nameAt }));
        if (!hit.length) throw new KernelFailure("split", "keep_name_at is outside every split piece; choose a point on the piece that should keep the name", JSON.stringify(nameAt));
        if (hit.length > 1) throw new KernelFailure("split", "keep_name_at lies on more than one split piece; choose a point on only one piece", JSON.stringify(nameAt));
        pieces.unshift(...pieces.splice(pieces.indexOf(hit[0]!), 1));
      }
      return outcome(pieces[0]!.made!, { split: { pieces, fresh: true, facing } });
    });
    if (result.status === "ok") this.pieceCarries(step, ctx, body);
    return { result };
  }

  /** What a split made, for the steps of its further pieces (splitPieceBody) and, of one that recorded none, for its entry. */
  private settleSplit(step: FoldedStep, ctx: Ctx, split: NonNullable<Outcome["split"]>, source: string, component: string): void {
    if (split.fresh) {
      ctx.decided.set(step.stepId, { pieces: split.pieces.map((x) => x.record), ...(split.facing.length ? { facing: split.facing } : {}) });
      return;
    }
    ctx.splitPieces.set(step.stepId, { source, component, pieces: new Map(split.pieces.flatMap((x) => (x.record.piece === undefined ? [] : [[x.record.piece, x] as const]))), carried: new Map() });
  }

  /** The body of a split's further piece, a step of its own (NuoCAD's own; upstream's pieces are bodies of the split). It
   *  goes with the split: taken back with it, and when an edit of the split leaves the piece out. */
  private splitPieceBody(step: FoldedStep, ctx: Ctx): { result: StepResult } {
    const id = String(step.params["split"]), name = step.params["name"];
    if (typeof name !== "string" || !name.trim()) return stepFailed(step, "a piece of a split needs a name");
    const off = (): { result: StepResult } => {
      ctx.onPath.delete(step.stepId);
      return stepRetracted(step);
    };
    if (!ctx.onPath.has(id)) return off();
    const split = ctx.splitPieces.get(id);
    if (!split) return stepSkipped(step, `the split ${id} it is a piece of did not build`);
    const piece = split.pieces.get(step.stepId);
    if (!piece) return off();
    if (!piece.made) return stepFailed(step, "the split does not make this piece any more: the body it cuts, or what cuts it, has changed");
    const taken = nameTaken(ctx, name);
    if (taken) return stepFailed(step, taken);
    const { made } = piece;
    // It stays with the body it was cut from, in that body's component.
    ctx.stepComponent.set(step.stepId, split.component);
    ctx.copied.set(step.stepId, split.source);
    const built = this.buildBody(step, ctx, hash([step.command, ctx.stepHash.get(id) ?? id, step.stepId]), name, step.stepId, () => ({ body: made.body, topology: copiedNames(made.topology, step.stepId, (r) => qualified(ctx, r)) }));
    const carried = split.carried.get(step.stepId);
    if (built.result.status === "ok" && carried) {
      const a = ctx.appearances;
      if (carried.look && !a.bodies.has(step.stepId)) a.bodies.set(step.stepId, { look: carried.look, body: name });
      materialsAt(ctx, id, (t) => {
        const material = assignedMaterial(t, split.source);
        if (material) t.bodies.set(step.stepId, { material, body: name });
      });
      const roles = new Map(made.topology.faces.map((f) => [f.role, f.index]));
      const now = (role: string) => built.result.topology!.faces.find((f) => f.index === roles.get(role))!.role;
      a.faces.push(...carried.faces.map((f) => ({ maker: step.stepId, body: name, ref: { step: step.stepId, role: now(f.role) }, point: f.point, look: f.look })));
      if (carried.paint) ctx.importedPaint.set(step.stepId, { ...carried.paint, faces: carried.paint.faces.map((f) => ({ ...f, role: now(f.role) })) });
      ctx.threads.push(...carried.threads.map((t) => ({ ...t, step: step.stepId, maker: step.stepId, body: name })));
    }
    return built;
  }

  /** What each further piece of a split takes over from the body `was` it was cut from, as that is at the split: its look,
   *  the looks and the file's colours of the faces the piece has a part of, its threads (one whose wall is on another piece
   *  goes when the design is read). */
  private pieceCarries(step: FoldedStep, ctx: Ctx, was: ResolvedBody): void {
    const split = ctx.splitPieces.get(step.stepId);
    if (!split) return;
    const a = ctx.appearances, paint = ctx.importedPaint.get(was.maker);
    const looks = a.faces.filter((f) => f.maker === was.maker);
    const threads = ctx.threads.filter((t) => t.maker === was.maker);
    /** The faces of the body before the split a face look is on. */
    const facesOf = (f: { readonly ref?: { readonly step: string; readonly role: string } | null; readonly point: Vec3 }): number[] => {
      const producer = f.ref ? this.builtAt(ctx, f.ref.step) : undefined;
      const info = f.ref ? producer?.topology.faces.find((x) => x.role === f.ref!.role) : undefined;
      const part = producer && info ? partOf(producer, "faces", f.ref!) : undefined;
      const pieces = part && part.maker === was.maker ? this.facePieces(was.body, part, info!.index - part.faceOffset) : [];
      return pieces.length ? pieces : this.reads.take({ op: "facesAt", body: was.body, at: f.point }).slice(0, 1);
    };
    const looked = looks.map((f) => ({ look: f.look, on: facesOf(f) }));
    const painted = (paint?.faces ?? []).map((f) => ({ look: f.look, on: facesOf({ ref: { step: was.maker, role: f.role }, point: f.point }) }));
    const carried = new Map<string, SplitCarried>();
    for (const [id, { made }] of split.pieces) {
      if (!made) continue;
      // Each face of the piece by the one it was part of; a face along the cut was part of none.
      const from = looked.length || painted.length
        ? made.topology.faces.flatMap((f) => {
            const point = this.reads.take({ op: "faceInside", body: made.body, face: f.index }), k = point ? this.reads.take({ op: "facesAt", body: was.body, at: point, within: 1e-5 }) : [];
            return point && k.length === 1 ? [{ role: f.role, point, was: k[0]! }] : [];
          })
        : [];
      const on = (list: typeof looked) => list.flatMap(({ look, on }) => from.filter((f) => on.includes(f.was)).map((f) => ({ role: f.role, point: f.point, look })));
      carried.set(id, { look: a.bodies.get(was.maker)?.look ?? null, faces: on(looked), paint: paint ? { body: paint.body, faces: on(painted) } : null, threads });
    }
    ctx.splitPieces.set(step.stepId, { ...split, carried });
  }

  /** `target` with the grooves of modelled threads cut into its walls, each wall set to its thread's size first (it keeps
   *  its role `role`; `own` names the groove's faces). One boolean cuts them all; one that takes off more than the grooves
   *  hold, or clearly less, is a kernel failure. Turns count once a start. `turnsBefore`: those the step has cut into other
   *  bodies, which count toward its limit. */
  private cutThreads(target: RoledBody, threads: readonly { readonly wall: ThreadWall; readonly groove: ThreadGroove; readonly plan: ThreadPlan; readonly role: string; readonly designation: string; readonly starts: number; readonly hand: "right" | "left"; readonly own: (role: string) => string }[], turnsBefore = 0): { body: Body; topology: Topology; pieces: number; turns: number } {
    // Counted before the first groove is swept: neither the sweeps nor the boolean can be interrupted.
    const turns = threads.reduce((n, t) => n + threadRun(t.wall, t.groove, t.plan, t.starts).turns * t.starts, turnsBefore);
    if (turns > MAX_THREAD_TURNS) throw new RangeError(`the modelled threads of one step are limited to ${MAX_THREAD_TURNS} turns together, and these have ${Math.round(turns)}${turnsBefore > 0 ? " or more" : ""}: make them shorter, cosmetic, or in several steps`);
    const surfaces = this.reads.take({ op: "faceSurfaces", body: target.body });
    let sized = target;
    const tools: RoledBody[] = [], grooves: { volume: number; runOff: number; turns: number; whole: boolean }[] = [];
    for (const t of threads) {
      const through = wallCutThrough(surfaces, t.wall, t.groove, t.plan, t.designation);
      if (through) throw new RangeError(through);
      const cut = threadTools(this.kernel, t.wall, t.groove, t.plan, t.starts, t.hand, t.own);
      sized = sizedWall(this.kernel, sized, t.wall, t.groove, t.plan, t.role, t.own, t.designation);
      tools.push(...cut.tools);
      grooves.push({ ...cut, whole: t.wall.whole });
    }
    const made = this.kernel.take({ op: "boolean", operation: "cut", target: sized, tools });
    const before = this.measure(sized.body).volume_mm3, after = made.body ? this.measure(made.body).volume_mm3 : null;
    if (!made.body || before === null || after === null || !threadCutPlausible(before - after, grooves)) {
      throw new KernelFailure("thread", `the kernel could not cut the ${threads.map((t) => t.designation).join(", ")} groove cleanly; make the thread a little longer or shorter, or cosmetic`, `${before ?? "?"} mm³ before, ${after ?? "?"} after, grooves ${grooves.map((g) => g.volume.toFixed(3)).join(", ")}`);
    }
    return { body: made.body, topology: made.topology, pieces: made.pieces, turns };
  }

  /**
   * Upstream solid.sweep (crates/doc/src/eval.rs at b01cd951, FeatureKind::Sweep): the sketch's profiles (as an extrude
   * picks them) swept along `path`, curves of `path_sketch` or `{sketch, curve}` of other sketches, chained end to end
   * from the end nearest the first profile's centroid. The profile is swept where it lies: one drawn part way along the
   * path passes through the body where it is, and a closed path of one plane starts where the profile crosses it
   * (from_profile_on_closed_path). `orientation`: perpendicular (default), parallel, or a direction [x, y, z]. `twist`:
   * degrees the profile turns about the path over its length. Faces as an extrude's: `start`, `end` and `side:<curve>`,
   * the same with a twist as without, but for a wall for each piece of the path where the plain sweep has one over several.
   */
  private sweep(step: FoldedStep, folded: Folded, ctx: Ctx, noSketch: () => { result: StepResult }): { result: StepResult } {
    const p = step.params;
    const base = { stepId: step.stepId, command: step.command };
    const ownComp = ctx.stepComponent.get(step.stepId) ?? step.component ?? ROOT_COMPONENT;
    const target = ctx.sketches.get(String(p["sketch"]));
    if (!target) return noSketch();
    if (!target.finished) return stepSkipped(base, "sketch is not finished or did not solve");
    // The path's sketches: `path_sketch` for a bare id, the entry's own for {sketch, curve}.
    const pathSketch = String(p["path_sketch"]);
    // A bare string is one curve of `path_sketch`, as upstream reads it.
    const entries: unknown[] = Array.isArray(p["path"]) ? p["path"] : typeof p["path"] === "string" ? [p["path"]] : [];
    const used = new Map<string, SketchState>();
    for (const id of new Set([pathSketch, ...entries.map((e) => (typeof e === "object" && e !== null ? String((e as Record<string, unknown>)["sketch"]) : pathSketch))])) {
      const sk = ctx.sketches.get(id);
      if (!sk) return ctx.onPath.has(id) ? stepSkipped(base, `sketch ${id} did not build`) : stepFailed(base, `sketch ${id} is not on the path`);
      if (!sk.finished) return stepSkipped(base, "sketch is not finished or did not solve");
      used.set(id, sk);
    }
    // The profile and each path sketch of another component are read where the placements put them, through the frame
    // the sweep captured when it was made (`decided.profile_frame`) while every sketch it reads shares the profile's
    // common ancestor with the sweep's component, else each live (A2; upstream ReadFrames::of over sweep_readers).
    const pathOwners = entries.map((e) => used.get(typeof e === "object" && e !== null ? String((e as Record<string, unknown>)["sketch"]) : pathSketch)!.component);
    const frames = this.readFrames(step, ctx, ownComp, [target.component, ...pathOwners]);
    const profileRel = frames(target.component);
    const profileFrame = profileRel ? placeFrame(profileRel, target.frame) : target.frame;
    const worldBack = worldWiresBack(ctx, ownComp);
    // A Break or Trim of a listed curve after this step lists every piece in its place, as a pipe's path follows them.
    const after = splitsAfter(step, ctx);
    const followed = entries.flatMap((e): (string | { sketch: string; curve: string })[] => {
      if (typeof e === "object" && e !== null) {
        const o = e as Record<string, unknown>;
        const sk = used.get(String(o["sketch"]))!;
        return followSplits([String(o["curve"])], sk.model.splits, after).map((curve) => ({ sketch: String(o["sketch"]), curve }));
      }
      return followSplits([String(e)], used.get(pathSketch)!.model.splits, after);
    });
    const shown = (r: { result: StepResult }) => followedIn(entries, followed, r);
    const failed = (error: string) => shown(stepFailed(base, error));
    const operation = p["operation"] ?? "new";
    if (operation !== "new" && operation !== "join" && operation !== "cut" && operation !== "intersect") return failed(`unknown operation ${JSON.stringify(operation)} (new, join, cut, intersect)`);
    const orientation = sweepOrientationOf(p["orientation"]);
    if (typeof orientation === "string" && orientation !== "perpendicular" && orientation !== "parallel") return failed(orientation);
    const twist = typeof p["twist"] === "number" ? p["twist"] : 0;
    const curves: PathCurve[] = [];
    for (const e of followed) {
      const sk = used.get(typeof e === "string" ? pathSketch : e.sketch)!;
      const place = sk.component === ROOT_COMPONENT ? null : componentFrame(ctx.components, sk.component);
      const resolved = pathCurves(sk.model, sk.frame, place, [typeof e === "string" ? e : e.curve]);
      if (typeof resolved === "string") return failed(resolved);
      curves.push(...curvesInFrame(resolved, sk.model, frames(sk.component), worldBack));
    }
    const recorded = givenProfiles(step);
    const pathKey = [...used.values()].map((sk) => [sk.stepId, ctx.stepHash.get(sk.stepId) ?? "", sk.frame, sk.component === ROOT_COMPONENT ? null : componentFrame(ctx.components, sk.component), ...framesKey(frames(sk.component), worldBack)]);
    const shape = [step.stepId, recorded, ctx.stepHash.get(target.stepId) ?? "", profileFrame, followed, orientation, pathKey, ...(twist ? [twist] : [])];
    const tool = (): SweptTool => {
      const profiles = this.pickedProfiles(target, recorded);
      if (!profiles.length) throw new RangeError(`sketch ${target.stepId} has no profile to sweep`);
      const start = toWorld(profileFrame, regionCentroid(profiles[0]!));
      const chained = chainPath(curves, start);
      if (typeof chained === "string") throw new RangeError(chained);
      // The closed-path split reads the curves of one plane (upstream: a path across sketches that closes is followed
      // as listed); a 3D wire's path is followed as chained.
      const onePlane = used.size === 1 && curves.every((c) => !c.wire);
      const pieces = onePlane ? fromProfileOnClosedPath(chained, profileFrame, start) : chained;
      const tooMany = twistWallsError(profiles.flatMap((prof) => [prof.outer, ...prof.holes].map(wallsOf)), pieces.length, twist, operation);
      if (tooMany) throw new RangeError(tooMany);
      const sweep = (turn: number) => profiles.map((prof) => this.kernel.take({ op: "sweepPath", section: { frame: profileFrame, outer: prof.outer, holes: prof.holes }, path: { pieces }, orientation: orientation as SweepOrientation, twist: turn }));
      // A twisted sweep that crosses itself is refused by the kernel (twistCrosses).
      const refused = twist ? null : sweepFlaw(this.kernel, pieces, orientation as SweepOrientation, profileFrame, profiles);
      const flaw = refused ? { refused } : {};
      const swept = saying(refused, () => sweep(twist));
      if (swept.length === 1) return { ...swept[0]!, ...flaw };
      const roled = (xs: typeof swept): RoledBody[] => xs.map((x) => ({ body: x.body, faceRoles: rolesOf(x.topology) }));
      const [first, ...rest] = twist ? keepNames(this.kernel, roled(swept), () => roled(sweep(0))) : roled(swept);
      const joined = saying(refused, () => this.kernel.take({ op: "boolean", operation: "join", target: first!, tools: rest }));
      if (!joined.body) throw new RangeError("the swept profiles leave no body");
      return { body: joined.body, topology: joined.topology, ...flaw };
    };
    const scope = operation === "new" ? null : this.boolScope(step, folded, ctx, operation);
    if (scope && "result" in scope) return shown(scope);
    return shown(this.ownBodyOrApplied(step, folded, ctx, operation, scope, shape, tool));
  }

  private engrave(step: FoldedStep, folded: Folded, ctx: Ctx, noSketch: () => { result: StepResult }): { result: StepResult } {
    const p = step.params;
    const base = { stepId: step.stepId, command: step.command };
    const target = ctx.sketches.get(String(p["sketch"]));
    if (!target) return noSketch();
    if (!target.finished) return stepSkipped(base, "sketch is not finished or did not solve");
    // A Break or Trim of a listed curve after this step lists every piece in its place, as surface.extrude follows them
    // (upstream follow_split_curve, 53fceb367d, covers surface.extrude only; owner decision 2026-12-18 for engrave).
    const listed = Array.isArray(p["curves"]) ? p["curves"].map(String) : null;
    const ids = listed ? followSplits(listed, target.model.splits, splitsAfter(step, ctx)) : null;
    // Every outcome from here on, a failure too, reads with the pieces followed, so Edit Engrave starts from them.
    const shown = (r: { result: StepResult }) => followedIn(listed, ids, r);
    const failed = (error: string) => shown(stepFailed(base, error));
    const bad = toolError(p["tool"], MIN_LENGTH_MM, MODEL_RANGE_MM);
    if (bad) return failed(`tool${bad.pointer.slice("/tool".length)}: ${bad.expected}`);
    const tool = p["tool"] as EngraveTool;
    const curves = [];
    for (const id of ids ?? featureCurves(target.model).map((c) => c.id)) {
      const c = target.model.curves.find((x) => x.id === id);
      if (!c) return failed(`curve ${id} is not in sketch ${target.stepId}`);
      curves.push(c);
    }
    if (!curves.length) return failed(`sketch ${target.stepId} has no drawn curves to engrave`);
    const pieces: PathPiece[] = curves.flatMap((c) => curvePieces(target.model, c).map((segment) => ({ curveId: c.id, segment })));
    const shape = [step.stepId, tool, ids ?? "all", ctx.stepHash.get(target.stepId) ?? ""];
    const face = parseFaceRef(p["face"]);
    if (p["face"] !== undefined && !face) return failed("face must be {step, role} or {step, index}");
    if (face) {
      const located = this.locateFace(step, face, folded, ctx);
      if ("retracted" in located) {
        ctx.onPath.delete(step.stepId);
        return shown(stepRetracted(base));
      }
      if ("result" in located) return shown(located);
      const body = this.namedBody(ctx, located.part.maker, located.part.name, step.stepId);
      if ("error" in body) return failed(`the face's body: ${body.error}`);
      if (this.isSurface(body.body)) return failed(surfaceRefusal(body, "cut"));
      // As an emboss on a picked face: the face's body is the one target.
      const decided = step.decided?.["targets"];
      const names = Array.isArray(p["targets"]) ? (p["targets"] as unknown[]) : undefined;
      if (Array.isArray(decided) ? decided.length !== 1 || decided[0] !== body.maker : names !== undefined && (names.length !== 1 || names[0] !== body.name)) {
        return failed(`an engrave on a face keeps the face's body, ${body.name}, as its one target`);
      }
      // As an emboss on a face: the sketch is taken into the face's body's component (A2, live).
      const sketchRel = relativeFrame(ctx, body.component, target.component);
      const sketchFrame = sketchRel ? placeFrame(sketchRel, target.frame) : target.frame;
      const key = hash([...shape, "face", located.ref, located.at, body.maker, ctx.stepHash.get(body.step) ?? "", ...(sketchRel ? [["sketch frame", placementKey(sketchRel)]] : [])]);
      const role = located.info.role;
      return shown(this.buildBodies(step, ctx, key, [body.name], () => {
        const geometry = this.reads.take({ op: "faceGeometry", body: body.body, at: located.at });
        if (!geometry) throw new RangeError(`face ${role} is not on ${body.name}`);
        if (!geometry.plane) throw new NotPorted(`face ${role} is curved: an engrave on a curved face (a cylinder wall, a round, a ring of faces tangent to each other) is not ported yet; pick a flat face, or leave out face to cut from the sketch's plane`);
        const n = unitVec(geometry.plane.normal);
        const along = n[0] * sketchFrame.normal[0] + n[1] * sketchFrame.normal[1] + n[2] * sketchFrame.normal[2];
        if (Math.abs(along) < 1 - 1e-9) throw new RangeError(`the sketch is not parallel to face ${role}: an engrave lays the curves on the face along the sketch's normal, so the sketch's plane must be parallel to the face`);
        const frame = frameOnPlane(sketchFrame, geometry.plane.origin);
        const polys = facePolygons(geometry, frame);
        const off = pathSamples(pieces).find((q) => !onFacePolygons(polys, q.at, 1e-5));
        if (off) throw new RangeError(`curve ${off.curveId} runs off face ${role} at (${mm(off.at[0])}, ${mm(off.at[1])}) in the sketch: the curves of an engrave on a face must lie on it`);
        return this.engraveInto(ctx, step, frame, n, pieces, tool, [body], true, body.component);
      }));
    }
    const all = this.extrudeScope(step, folded, ctx, "cut", false);
    if ("result" in all) return shown(all);
    const solids = this.solidScope(all.targets, all.named, "cut");
    if (typeof solids === "string") return failed(solids);
    const scope = { targets: solids, named: all.named };
    if (!scope.targets.length) return failed("there is no body to engrave: the design has no body before this step");
    // With no face the groove is cut from the sketch's plane in the sketch's component, as an emboss's tool (A2).
    const key = hash([...shape, scope.named, scope.targets.map((t) => [t.maker, ctx.stepHash.get(t.step) ?? ""]), ...crossKeys(ctx, target.component, scope.targets)]);
    return shown(this.buildBodies(step, ctx, key, scope.targets.map((t) => t.name), () => {
      this.refuseEngraveOnWalls(this.seenFrom(ctx, target.component, scope.targets).map((v) => v.seen), target.frame, pieces);
      return this.engraveInto(ctx, step, target.frame, target.frame.normal, pieces, tool, scope.targets, scope.named, target.component);
    }));
  }

  /** The groove cut from the targets: refused where a curve bends tighter than the groove's half width (the swept section
   *  would cross itself), or where the tool would cut through a target it meets (as deep as the target is thick below the
   *  face, measured along the normal over its bounding box). */
  private engraveInto(ctx: Ctx, step: FoldedStep, frame: Frame, normal: Vec3, pieces: readonly PathPiece[], tool: EngraveTool, targets: readonly ResolvedBody[], named: boolean, toolFrame: string): Outcome {
    const w = grooveWidth(tool) / 2;
    const tight = tightBend(pieces, w * (1 + 1e-9));
    if (tight) {
      throw new RangeError(`curve ${tight.curveId} bends with a radius of ${mm(tight.radius)} mm at (${mm(tight.at[0])}, ${mm(tight.at[1])}) in the sketch, tighter than the groove's half width: the tool needs a radius of more than ${mm(w)} mm there (a narrower tool, a shallower V, or a wider curve)`);
    }
    const made = this.engraveTool(frame, normal, pieces, tool);
    // `frame` is in component `toolFrame`'s coordinates: the targets are read as it sees them (seenFrom).
    for (const { seen: t } of this.seenFrom(ctx, toolFrame, targets)) {
      // A surface body the groove meets is refused by applyTool, naming it; it has no thickness to cut through.
      if (this.isSurface(t.body) || !this.kernel.take({ op: "meets", a: t.body, b: made.body })) continue;
      const { min, max } = this.measure(t.body).bbox;
      let below = -Infinity;
      for (let k = 0; k < 8; k++) {
        const c: Vec3 = [k & 1 ? max[0] : min[0], k & 2 ? max[1] : min[1], k & 4 ? max[2] : min[2]];
        below = Math.max(below, (frame.origin[0] - c[0]) * normal[0] + (frame.origin[1] - c[1]) * normal[1] + (frame.origin[2] - c[2]) * normal[2]);
      }
      if (tool.depth >= below - 1e-9) throw new RangeError(`the tool cuts ${mm(tool.depth)} mm deep, through \`${t.name}\`, which is ${mm(Math.max(0, below))} mm thick below the face: an engrave cuts a groove into a body, not through it; make the depth less than ${mm(Math.max(0, below))} mm`);
    }
    return this.applyTool(ctx, step, "cut", made, { targets, named }, "engrave", toolFrame);
  }

  /**
   * Upstream solid.hole (crates/doc/src/eval.rs hole_feature_tools / hole_tools_reaching): drills simple, drilled,
   * counterbore or countersink holes (direct diameter, ISO 273 clearance with optional screw-head recess, or tapped
   * with tabulated tap drill and cosmetic ThreadInfo recorded) at `position` or at points of `sketch`, cutting through
   * the kernel's boolean("cut") with the boolean face-role rules (`<maker>:<step>:<role>`).
   */
  private hole(step: FoldedStep, folded: Folded, ctx: Ctx, noSketch: () => { result: StepResult }): { result: StepResult } {
    const p = step.params;
    const base = { stepId: step.stepId, command: step.command };
    const failed = (error: string) => stepFailed(base, error);

    const sized = resolveHoleSizing(p);
    if (!sized.ok) return failed(sized.expected);
    const { diameter, form, thread: threadSpec, clearance } = sized.value;

    // Resolve targets (recorded makers in decided.targets, or face-sketch default, else all bodies before this step).
    const useSketch = typeof p["sketch"] === "string";
    const single = p["single"] === true;
    const flip = p["flip"] === true;
    const fromPosition = p["from_position"] === true;

    let scope: BoolScope;
    const all = this.extrudeScope(step, folded, ctx, "cut", false);
    if ("result" in all) return all;
    if (!all.named && useSketch) {
      const faceBody = this.faceBody(folded, ctx, p["sketch"], step.stepId);
      const raw = faceBody ? [faceBody] : all.targets;
      const solids = this.solidScope(raw, Boolean(faceBody), "cut");
      if (typeof solids === "string") return failed(solids);
      scope = { targets: solids, named: Boolean(faceBody), left: meshesLeft(raw, solids) };
    } else {
      const solids = this.solidScope(all.targets, all.named, "cut");
      if (typeof solids === "string") return failed(solids);
      scope = { targets: solids, named: all.named, left: meshesLeft(all.targets, solids) };
    }
    if (!scope.targets.length) return failed("there is no body to drill: the design has no body before this step");

    // The tools are built in the sketch's component (upstream), or the step's for a hole at `position`; `position`,
    // `direction` and a `to` point are the step's. The targets are read as that component sees them (seenFrom) and each
    // target of another one gets the tools moved into its own coordinates for the cut (A2, live).
    const ownComp = readerOf(ctx, step);
    const sketchState = useSketch ? ctx.sketches.get(String(p["sketch"])) : undefined;
    const toolComp = sketchState?.component ?? ownComp;
    const paramRel = relativeFrame(ctx, toolComp, ownComp);
    const seenAll = this.seenFrom(ctx, toolComp, scope.targets);
    const viewed = seenAll.map((v) => v.seen);

    // Resolve To Object (if given), with conflict/retract support matching solid.extrude.
    let toTarget: HoleEnd | null = null;
    let toKey: unknown = null;
    if (p["to"] !== undefined) {
      const to = parseToObject(p["to"]);
      if (!to) return failed("to must be a point [x, y, z], {face: {step, role}} or {vertex: {step, role}}");
      if ("point" in to) {
        toTarget = { kind: "point", point: paramRel ? applyPoint(paramRel, to.point) : to.point };
        toKey = to;
      } else if ("vertex" in to) {
        const located = this.locateVertex(step, to.vertex, folded, ctx);
        if ("retracted" in located) {
          ctx.onPath.delete(step.stepId);
          return stepRetracted(base);
        }
        if ("result" in located) return located;
        const rel = relativeFrame(ctx, toolComp, located.component);
        const point = rel ? applyPoint(rel, located.point) : located.point;
        toTarget = { kind: "point", point };
        toKey = ["vertex", located.ref, point];
      } else {
        const located = this.locateFace(step, to.face, folded, ctx);
        if ("retracted" in located) {
          ctx.onPath.delete(step.stepId);
          return stepRetracted(base);
        }
        if ("result" in located) return located;
        const own = located.geometry.plane;
        if (!own) return failed("to face must be a flat face");
        const rel = relativeFrame(ctx, toolComp, located.component);
        const plane = rel ? { origin: applyPoint(rel, own.origin), normal: applyDir(rel, own.normal) } : own;
        toTarget = { kind: "plane", origin: plane.origin, normal: normalize(plane.normal) };
        toKey = ["face", located.ref, plane.origin, plane.normal];
      }
    }

    // Resolve spots and drill direction.
    const givenDir = parseVec3Param(p["direction"]);
    const explicitDir = givenDir && paramRel ? applyDir(paramRel, givenDir) : givenDir;
    let sketchHash = "";
    let spots: { at: Vec3; point: string | null }[] = [];
    let dir: Vec3;
    let gonePoints: string[] = [];

    if (useSketch) {
      const target = ctx.sketches.get(String(p["sketch"]));
      if (!target) return noSketch();
      if (!target.finished) return stepSkipped(base, "sketch is not finished or did not solve");
      sketchHash = ctx.stepHash.get(target.stepId) ?? "";
      const listed = Array.isArray(p["points"]) ? (p["points"] as string[]) : null;
      const ids = listed ?? sketchHolePoints(target.model);
      if (!ids.length) {
        return failed("the sketch has no points or circle centres to drill at (line and arc ends are not hole sites): add a point where each hole goes");
      }
      const pointById = new Map(target.model.points.map((pt) => [pt.id, pt]));
      const seen = new Set<string>();
      for (const id of ids) {
        const pid = resolvePoint(target.model, id);
        const pt = pid ? pointById.get(pid) : undefined;
        if (!pt) {
          gonePoints.push(id);
          continue;
        }
        if (seen.has(pt.id)) continue;
        seen.add(pt.id);
        spots.push({ at: toWorld(target.frame, pt.pos), point: single ? null : pt.id });
      }
      if (!spots.length) {
        return failed(`sketch point(s) ${gonePoints.map((x) => `\`${x}\``).join(", ")} (none of the hole's points is left in its sketch)`);
      }
      if (single) {
        if (spots.length !== 1 || flip) return failed("a `single` hole takes one sketch point and no `flip`");
        if (explicitDir) {
          dir = explicitDir;
        } else {
          const entry = this.findHoleEntryFace(viewed, spots[0]!.at);
          if (!entry) return failed("no face at `position`; give `direction`");
          if (!entry.outwardNormal) return failed("cannot infer drilling direction on this curved face; pass an explicit `direction`");
          dir = [-entry.outwardNormal[0] || 0, -entry.outwardNormal[1] || 0, -entry.outwardNormal[2] || 0];
        }
      } else {
        const baseDir = this.sketchHoleDir(viewed, spots.map((s) => s.at), target.frame.normal);
        dir = flip ? [-baseDir[0] || 0, -baseDir[1] || 0, -baseDir[2] || 0] : [baseDir[0] || 0, baseDir[1] || 0, baseDir[2] || 0];
      }
      // Upstream holes_on_surface: snap floating sketch points in air forward along `dir` to the first entry face
      // they reach, so blind depths and counterbore shoulders measure from the material surface rather than air.
      // Points already on a face or strictly inside a body stay where placed.
      spots = spots.map((s) => ({ ...s, at: this.snapSpotToEntryFace(viewed, s.at, dir) }));
    } else {
      const pos = parseVec3Param(p["position"], false);
      if (!pos) return failed("`position` must be [x, y, z] (or give `sketch` and `points`)");
      const entry = this.findHoleEntryFace(viewed, pos);
      if (fromPosition) {
        if (entry) return failed("the hole's position is already on a face. Omit from_position");
        if (!explicitDir) return failed("`from_position` needs `direction`");
        dir = [explicitDir[0] || 0, explicitDir[1] || 0, explicitDir[2] || 0];
      } else {
        if (!entry) {
          return failed(`\`position\` [${pos[0]}, ${pos[1]}, ${pos[2]}] is not on a face of a body; pick a point on the face to drill`);
        }
        if (explicitDir) {
          dir = [explicitDir[0] || 0, explicitDir[1] || 0, explicitDir[2] || 0];
        } else {
          if (!entry.outwardNormal) return failed("cannot infer drilling direction on this curved face; pass an explicit `direction`");
          dir = [-entry.outwardNormal[0] || 0, -entry.outwardNormal[1] || 0, -entry.outwardNormal[2] || 0];
        }
      }
      spots = [{ at: pos, point: null }];
    }

    const explicitDepth = typeof p["depth"] === "number" ? p["depth"] : undefined;
    const key = hash([
      step.stepId,
      diameter,
      form,
      threadSpec ? [threadSpec.spelled, threadSpec.threadDepth ?? null, ...(threadSpec.modeled ? ["modeled"] : [])] : null,
      spots,
      dir,
      explicitDepth ?? null,
      toKey,
      fromPosition,
      sketchHash,
      scope.named,
      scope.targets.map((t) => [t.maker, ctx.stepHash.get(t.step) ?? ""]),
      ...crossKeys(ctx, toolComp, scope.targets),
      ...leftKey(ctx, scope),
      ...(clearance ? [clearance] : []),
    ]);

    const res = this.buildBodies(step, ctx, key, scopeNames(scope), () => {
      const spec: HoleSpec = { diameter, form, ...(clearance ? { clearance } : {}), ...(threadSpec ? { thread: threadSpec } : {}), ...(toTarget || explicitDepth === undefined ? {} : { depth: explicitDepth }), fromPosition };
      const placed = spots.map((spot): HoleSpot => ({ ...spot, dir, ...(toTarget ? { to: toTarget } : {}) }));
      const tools = this.holeTools(spec, placed, viewed);
      const { changes, warnings, threads } = this.drill(ctx, step, spec, tools, scope.targets.map((target, i) => ({ target, ...seenAll[i]! })));

      const kept = (c: Outcome["changes"][number]) => c.body !== null && this.sameVolume(scope.targets.find((t) => t.maker === c.maker)!.body, c.body);
      if (changes.every(kept)) {
        warnings.push("the hole removes no material; check where its position lies, the direction and the depth");
        const mesh = this.meshNear(scope, (b) => {
          const into = relativeFrame(ctx, b.component, toolComp);
          return tools.map((t) => (into ? this.placedBody(t.body, into) : t.body));
        });
        if (mesh) warnings.push(mesh);
      }
      // Upstream #10702: a hole wider than the part takes all of it away, almost never what a hole means.
      const gone = changes.filter((c) => !c.body);
      if (gone.length) warnings.push(`the hole removes all of ${backticked(gone)}`);
      const primary = changes.find((c) => c.body)?.name;
      return {
        changes,
        ...(primary ? { primary } : {}),
        ...(warnings.length ? { warning: warnings.join("; ") } : {}),
        ...(threads.length ? { threads } : {}),
        applied: [{ kind: "hole", label: step.stepId, component: toolComp, on: appliedOn(ctx, step, scope), spec, spots: placed, ...(sketchState && !single ? { side: { normal: sketchState.frame.normal, flip } } : {}), tools: tools.map((t) => t.body) }],
      };
    });

    if (gonePoints.length && res.result.status === "ok") {
      const note = `sketch point(s) ${gonePoints.map((x) => `\`${x}\``).join(", ")} no longer exist in the sketch and were skipped`;
      return { result: { ...res.result, warning: [res.result.warning, note].filter(Boolean).join("; ") } };
    }
    return res;
  }

  /** A hole's tool at each spot, among `viewed`, the bodies it is drilled into as the spots' component sees them (upstream
   *  hole_tools_reaching). */
  private holeTools(spec: HoleSpec, spots: readonly HoleSpot[], viewed: readonly ResolvedBody[]): SpotTool[] {
    const { diameter, form, fromPosition } = spec;
    // Overall scale of the bodies in scope for run-on & through-all reach.
    let maxDiag = 1;
    for (const t of viewed) {
      const { min, max } = this.measure(t.body).bbox;
      const diag = Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
      if (Number.isFinite(diag) && diag > maxDiag) maxDiag = diag;
    }
    const maxRadius = holeRadius(spec);

    const recess = holeRecessDepth(diameter, form);

    // Build cutting tool for each spot.
    const out: SpotTool[] = [];
    for (const spot of spots) {
      const { dir, to: toTarget } = spot, negDir: Vec3 = [-dir[0] || 0, -dir[1] || 0, -dir[2] || 0];
      let spotDepth: number;
      let isBlind: boolean;
      let spotForm = form;
      if (toTarget) {
        if (toTarget.kind === "point") {
          spotDepth = dot(sub(toTarget.point, spot.at), dir);
        } else {
          const denom = dot(dir, toTarget.normal);
          if (Math.abs(denom) <= 1e-9) throw new RangeError("to face is parallel to the hole axis");
          spotDepth = dot(sub(toTarget.origin, spot.at), toTarget.normal) / denom;
        }
        if (!(spotDepth > MIN_LENGTH_MM)) throw new RangeError("hole depth to object must be positive");
        if (form.kind === "counterbore" && !(form.cbDepth < spotDepth)) {
          throw new RangeError(counterboreTooDeep(form.cbDepth, spotDepth));
        }
        if (form.kind === "countersink" && form.headClearance > 0 && !(form.headClearance < spotDepth)) {
          throw new RangeError("the countersink head clearance must be shallower than the hole");
        }
        isBlind = true;
      } else if (spec.depth !== undefined) {
        spotDepth = spec.depth;
        isBlind = true;
      } else {
        // Through All: reach past every target body whose solid intersects this hole's cylinder along `dir`
        // (ignoring laterally or diagonally disjoint bodies so an unrelated tall body cannot defeat #9088).
        let maxAhead = 0;
        for (const t of viewed) {
          const span = rayHitsBboxSpan(this.measure(t.body).bbox, spot.at, dir, maxRadius);
          if (span && span[1] > maxAhead) maxAhead = span[1];
        }
        // Upstream recess_past_exit (#33664): a counterbore or head clearance whose floor lies on the face the hole
        // comes out of runs past it, so the hole is as wide as the recess all the way; one that stops short of the
        // face by however little keeps its floor (#38537).
        const wide = form.kind === "counterbore" ? form.cbDepth : form.kind === "countersink" ? form.headClearance : 0;
        const past = wide > 0 ? this.holeExit(viewed, spot.at, dir, wide, maxRadius, maxRadius, Math.max(1e-7, maxDiag * 1e-9), true) : null;
        if (past !== null) {
          const deep = wide + holeRunOn(past, maxDiag);
          if (form.kind === "counterbore") spotForm = { ...form, cbDepth: deep };
          else if (form.kind === "countersink") spotForm = { ...form, headClearance: deep };
        }
        spotDepth = Math.max(Math.max(maxAhead, 0) + Math.max(maxDiag * 0.2, 2.0), recess + 1.0);
        isBlind = false;
      }

      // Upstream #17873: a finite depth or To Object ending on a far exit face (with no other target body right behind
      // it) is a through hole — suppress the drill tip and extend the bore slightly past the exit face so OCCT never
      // leaves a coplanar film. Uses a fixed 1e-4 mm surface distance check and measures clearance against both body
      // slabs and individual target faces (handling concave single bodies like C-brackets and oblique gaps).
      const nominalDepth = spotDepth;
      const finiteDepth = isBlind;
      if (isBlind && !fromPosition) {
        const gap = this.holeExit(viewed, spot.at, dir, spotDepth, diameter / 2, maxRadius, 1e-4, false);
        if (gap !== null) {
          // Suppress drill tip independently of how much extension fits in the gap so a tiny gap never restores a tip.
          isBlind = false;
          spotDepth += holeRunOn(gap, maxDiag);
        }
      }

      // Run-on above the entry face: 0 for from_position, outward/flipped holes, internal sketches, or backed
      // interfaces; otherwise enough to pierce flat, slanted, or curved entries cleanly without gouging any
      // overhanging face or body behind spot.at.
      let top = 0;
      if (!fromPosition) {
        let entering: { outwardNormal: Vec3 | null; isCurved: boolean } | null = null;
        let backed = false;
        let backGap = Infinity;
        for (const t of viewed) {
          if (this.isSurface(t.body)) continue;
          const backSpan = rayHitsBboxSpan(this.measure(t.body).bbox, spot.at, negDir, maxRadius);
          if (backSpan && backSpan[0] > 1e-4 && backSpan[0] < backGap) backGap = backSpan[0];
          const surfaces = this.reads.take({ op: "faceSurfaces", body: t.body });
          const hits = this.reads.take({ op: "facesAt", body: t.body, at: spot.at });
          for (const idx of hits) {
            const surf = surfaces[idx];
            if (!surf) continue;
            const info = surfaceNormalAndDist(surf, spot.at);
            if (!info) {
              if (!entering) entering = { outwardNormal: null, isCurved: true };
              continue;
            }
            if (info.dist > 1e-3) continue;
            const align = dot(info.normal, dir);
            if (align < -1e-6) {
              if (!entering || !entering.outwardNormal) entering = { outwardNormal: info.normal, isCurved: info.isCurved };
            } else if (align > 1e-6) {
              backed = true;
            }
          }
        }
        if (entering && !backed) {
          let rise = 0;
          if (entering.isCurved) {
            rise = maxRadius * 1.1;
          } else if (entering.outwardNormal) {
            const cos = Math.min(1, Math.abs(dot(entering.outwardNormal, dir)));
            if (cos < 1e-3) throw new RangeError("hole direction is nearly tangent to the entry face");
            if (cos < 1 - 1e-6) {
              rise = Math.min((maxRadius * Math.sqrt(1 - cos * cos)) / cos, MODEL_RANGE_MM * 0.5);
            }
          }
          const wantTop = Math.min(0.5, Math.max(maxDiag * 0.01, 0.1)) + rise;
          for (const t of viewed) {
            if (this.isSurface(t.body)) continue;
            const fg = this.nearestFaceGapAlong(t.body, this.reads.take({ op: "faceSurfaces", body: t.body }), spot.at, negDir, maxRadius, wantTop + 0.5);
            if (fg < backGap) backGap = fg;
          }
          top = Number.isFinite(backGap) ? Math.min(wantTop, backGap * 0.5) : wantTop;
        }
      }

      const frame = holeRevolveFrame(spot.at, dir);
      const section = holeToolSection(diameter, spotDepth, top, spotForm, isBlind);
      const made = this.kernel.take({ op: "revolve", section, frame, axis: { origin: [0, 0], direction: [0, 1] }, angle: 360 });
      const prefix = spot.point !== null ? `${holePointRole(spot.point)}:` : "";
      const faceRoles: string[] = [];
      for (const f of made.topology.faces) faceRoles[f.index] = `${prefix}${f.role.replace(/^side:/, "")}`;
      out.push({ spot, body: made.body, faceRoles, depth: nominalDepth, finiteDepth });
    }
    return out;
  }

  /** The holes `tools` cut into each of `targets` they meet, seen from the holes' component (seenFrom), with their threads. */
  private drill(ctx: Ctx, step: FoldedStep, spec: HoleSpec, tools: readonly SpotTool[], targets: readonly { readonly target: ResolvedBody; readonly seen: ResolvedBody; readonly back: Mat34 | null }[]): { changes: Outcome["changes"][number][]; warnings: string[]; threads: ThreadInfo[] } {
    const { diameter, form, thread: threadSpec } = spec;
    const recess = holeRecessDepth(diameter, form), maxRadius = holeRadius(spec);
    // Cut every target body the tools meet through the kernel's boolean("cut").
    const changes: Outcome["changes"][number][] = [];
    const warnings: string[] = [];
    const threads: ThreadInfo[] = [];
    let threadTurns = 0;

    for (const { target: t, seen, back: into } of targets) {
      // Into the target's own coordinates (A2): `into` carries the tool component's there.
      const toolIn = (b: Body) => (into ? this.placedBody(b, into) : b);
      const hitting = tools.filter((sd) => this.toolMeets(t.body, toolIn(sd.body)));
      if (!hitting.length) continue;
      if (this.isSurface(t.body)) throw new KernelFailure("boolean", surfaceRefusal(t, "cut"), step.command);
      const cutters: RoledBody[] = hitting.map((sd) => ({
        body: toolIn(sd.body),
        faceRoles: sd.faceRoles.map((r) => `${t.maker}:${sd.spot.label ?? step.stepId}:${r}`),
      }));
      let made = this.kernel.take({ op: "boolean", operation: "cut", target: this.roled(ctx, t), tools: cutters });
      if (threadSpec && made.body && !this.sameVolume(t.body, made.body)) {
        const bbox = this.measure(seen.body).bbox;
        const drilled = made.body, found: ThreadInfo[] = [], cuts: Parameters<Replayer["cutThreads"]>[1][number][] = [];
        for (const sd of hitting) {
          const { dir } = sd.spot;
          // The thread's axis is the bore's on the cut body, in the body's own coordinates.
          const axisAt = into ? applyPoint(into, sd.spot.at) : sd.spot.at, axisDir = into ? applyDir(into, dir) : dir;
          // Prefer exact axial extent of the surviving cylindrical bore face (accurate for oblique and multi-body
          // cuts); fall back to the ray-bbox interval only if no matching cylinder face survived.
          const boreSpan = this.threadBoreSpan(drilled, axisAt, axisDir, diameter / 2);
          const fallbackSpan = rayHitsBboxSpan(bbox, sd.spot.at, dir, maxRadius);
          const bodyStart = boreSpan ? Math.max(0, boreSpan[0]) : fallbackSpan ? Math.max(0, fallbackSpan[0]) : 0;
          const bodyEnd = boreSpan ? Math.max(0, boreSpan[1]) : fallbackSpan ? Math.max(0, fallbackSpan[1]) : Math.max(0, bboxAhead(bbox, sd.spot.at, dir));
          const wallStart = Math.max(recess, bodyStart);
          const wallEnd = sd.finiteDepth ? Math.min(sd.depth, bodyEnd) : bodyEnd;
          if (!boreSpan || wallEnd <= wallStart + 1e-6) {
            warnings.push("the hole recess leaves no cylindrical wall to thread");
            continue;
          }
          let end = wallEnd;
          if (threadSpec.threadDepth !== undefined) {
            const askedEnd = recess + threadSpec.threadDepth;
            if (askedEnd <= bodyStart + 1e-6) {
              warnings.push("thread_depth ends before the hole enters the body; no thread recorded");
              continue;
            }
            if (askedEnd > wallEnd + 1e-6) {
              warnings.push("thread_depth exceeds the cylindrical wall; threading the full wall");
            } else {
              end = askedEnd;
            }
          }
          const info: ThreadInfo = {
            step: step.stepId,
            body: t.name,
            maker: t.maker,
            designation: threadSpec.spelled,
            size: threadSpec.parsed.designation,
            series: threadSpec.parsed.series,
            major_diameter: threadSpec.parsed.majorDiameter,
            pitch: threadSpec.parsed.pitch,
            drill_diameter: diameter,
            internal: true,
            axis_point: axisAt,
            axis: axisDir,
            start: wallStart,
            end,
            ...(threadSpec.threadClass ? { class: threadSpec.threadClass } : {}),
            hand: threadSpec.hand,
            ...(threadSpec.modeled ? { modeled: true as const } : {}),
          };
          found.push(info);
          if (!threadSpec.modeled) continue;
          // The bore's wall, threaded from its entry (upstream thread_on_in on the hole's own wall).
          const surfaces = this.reads.take({ op: "faceSurfaces", body: drilled });
          const index = surfaces.findIndex((s) => { const at = wallSpan(s, axisAt, axisDir, diameter / 2, true); return at !== null && at[1] > wallStart && at[0] < wallEnd; });
          const wall = index < 0 ? null : threadWall(this.kernel, drilled, surfaces, index);
          if (!wall) throw new RangeError(`the hole leaves no round wall to model a ${threadSpec.parsed.designation} thread in; make the thread cosmetic`);
          const groove = threadGroove(threadSpec.parsed, true);
          // The hole may start or end in an older bore of its diameter, whose wall runs on from its own: the thread keeps
          // to the hole. Without one the wall's own ends are the hole's: in a slanted face it starts before the point.
          const along = (x: number) => dot(sub(add(axisAt, axisDir, x), wall.origin), wall.axis), out = dot(wall.axis, axisDir) * Infinity;
          const older = this.reads.take({ op: "faceSurfaces", body: t.body }).some((s) => { const at = wallSpan(s, axisAt, axisDir, diameter / 2, true); return at !== null && at[0] < wallStart - 1e-6; });
          const near = older ? along(wallStart) : -out, far = threadSpec.threadDepth !== undefined || sd.finiteDepth ? along(end) : out;
          const plan = planThread(this.kernel, drilled, wall, groove, {
            modeled: true,
            toBottom: false,
            span: [Math.min(near, far), Math.max(near, far)],
          });
          cuts.push({ wall, groove, plan, role: made.topology.faces.find((f) => f.index === index)!.role, designation: threadSpec.parsed.designation, starts: 1, hand: threadSpec.hand, own: (r) => `${t.maker}:${sd.spot.label ?? step.stepId}:${sd.spot.point === null ? "" : `${holePointRole(sd.spot.point)}:`}thread:${r}` });
        }
        if (cuts.length) {
          const faceRoles: string[] = [];
          for (const f of made.topology.faces) faceRoles[f.index] = f.role;
          const cut = this.cutThreads({ body: drilled, faceRoles }, cuts, threadTurns);
          made = cut;
          threadTurns = cut.turns;
        }
        threads.push(...found.filter((info) => this.hasThreadWall(made.body!, info)));
      }
      if (!threadSpec && made.body) {
        for (const { spot } of hitting) {
          const plain = spec.clearance ? { clearance: spec.clearance } : {};
          threads.push({ step: step.stepId, body: t.name, maker: t.maker, designation: "", size: "", series: "iso_metric_coarse", major_diameter: diameter, pitch: 0, drill_diameter: diameter, internal: true, axis_point: into ? applyPoint(into, spot.at) : spot.at, axis: into ? applyDir(into, spot.dir) : spot.dir, start: 0, end: 0, hand: "right", plain });
        }
      }
      changes.push({ name: t.name, maker: t.maker, body: made.body, ...(made.body ? { topology: made.topology } : {}) });
      if (made.pieces > 1) warnings.push(piecesWarning(t.name, made.pieces));
    }
    return { changes, warnings, threads };
  }

  /** Whether a hole drilled `depth` along `dir` from `at` ends on a face it comes out of, within `tolerance`, with no
   *  other body right behind it: the free gap ahead (Infinity when nothing follows), else null. The gap is measured
   *  against the bodies' boxes and their faces (concave single bodies like C-brackets, oblique gaps). `flat`: only on a
   *  flat face square to the hole. */
  private holeExit(viewed: readonly ResolvedBody[], at: Vec3, dir: Vec3, depth: number, radius: number, maxRadius: number, tolerance: number, flat: boolean): number | null {
    const end = add(at, dir, depth);
    let exits = false, enters = false, gap = Infinity;
    for (const t of viewed) {
      if (this.isSurface(t.body)) continue;
      const span = rayHitsBboxSpan(this.measure(t.body).bbox, at, dir, maxRadius);
      if (span && span[0] > depth + 1e-4 && span[0] - depth < gap) gap = span[0] - depth;
      const surfaces = this.reads.take({ op: "faceSurfaces", body: t.body });
      for (const idx of this.reads.take({ op: "facesAt", body: t.body, at: end })) {
        const surf = surfaces[idx];
        const info = surf && surfaceNormalAndDist(surf, end);
        if (!info || info.dist > tolerance) continue;
        const align = dot(info.normal, dir);
        if (flat ? align > 1 - 1e-9 && !info.isCurved : align > 0.5) exits = true;
        else if (align < -0.5) enters = true;
      }
      const faceGap = this.nearestFaceGapAlong(t.body, surfaces, end, dir, radius, 1.0);
      if (faceGap < gap) gap = faceGap;
    }
    return exits && !enters ? gap : null;
  }

  /** Infer the drilling axis at a 3D point on a body face (used by `holeTo` when `direction` is omitted). */
  holeDirectionAt(state: ReplayState, at: Vec3, targets?: readonly string[], component?: string): Vec3 | null {
    const scope: { readonly body: Body }[] = [];
    if (targets?.length) {
      for (const name of targets) {
        const b = state.bodies.get(name);
        if (b && (component === undefined || b.component === component)) scope.push(b);
      }
    } else {
      for (const b of state.bodies.values()) {
        if (component === undefined || b.component === component) scope.push(b);
      }
    }
    const entry = this.findHoleEntryFace(scope, at);
    if (!entry?.outwardNormal) return null;
    return [-entry.outwardNormal[0] || 0, -entry.outwardNormal[1] || 0, -entry.outwardNormal[2] || 0];
  }

  /** Combined axial [lo, hi] interval of all concave cylindrical bore faces on `body` coaxial with `(axisPoint, axis)`
   *  and matching `radius`, or null if none survives. */
  private threadBoreSpan(body: Body, axisPoint: Vec3, axis: Vec3, radius: number): readonly [number, number] | null {
    if (this.isSurface(body)) return null;
    const spans = this.reads.take({ op: "faceSurfaces", body }).flatMap((s) => { const at = wallSpan(s, axisPoint, axis, radius, true); return at ? [at] : []; });
    return spans.length ? [Math.min(...spans.map((x) => x[0])), Math.max(...spans.map((x) => x[1]))] : null;
  }

  /** Whether `body` still has the round wall recorded thread `t` runs on (a hole's, or a shaft's), overlapping `[t.start, t.end]`. */
  private hasThreadWall(body: Body, t: ThreadInfo): boolean {
    if (this.isSurface(body)) return false;
    return this.reads.take({ op: "faceSurfaces", body }).some((s) => {
      const at = wallSpan(s, t.axis_point, t.axis, t.drill_diameter / 2, t.internal);
      return at !== null && Math.min(at[1], t.end) - Math.max(at[0], t.start) > 1e-3;
    });
  }

  /** Nearest distance along `rayDir` (up to `maxDist`) from `origin` to any planar face of `body` hit by the cutting
   *  cylinder of radius `radius`, accounting for oblique leading-edge reach on slanted faces. Handles concave single
   *  bodies (e.g. C-brackets) and adjacent plates across small gaps. */
  private nearestFaceGapAlong(
    body: Body,
    surfaces: readonly FaceSurface[],
    origin: Vec3,
    rayDir: Vec3,
    radius: number,
    maxDist: number,
  ): number {
    let best = Infinity;
    for (let idx = 0; idx < surfaces.length; idx++) {
      const surf = surfaces[idx]!;
      if (surf.kind !== "plane") continue;
      const n = normalize(surf.normal);
      const denom = dot(rayDir, n);
      if (Math.abs(denom) <= 1e-3) continue;
      // Only an opposing face (facing back toward origin) can block advancement into air; same-side faces are exits.
      if (denom >= 0) continue;
      const tCenter = dot(sub(surf.origin, origin), n) / denom;
      // Leading edge of an oblique cylinder of radius `radius` meets the plane earlier by radius * tan(theta).
      const absCos = Math.min(1, Math.abs(denom));
      const obliqueShift = (radius * Math.sqrt(Math.max(0, 1 - absCos * absCos))) / absCos;
      const tEdge = tCenter - obliqueShift;
      if (tCenter <= 1e-4 || tEdge >= maxDist || tEdge >= best) continue;
      const ptCenter: Vec3 = [origin[0] + rayDir[0] * tCenter, origin[1] + rayDir[1] * tCenter, origin[2] + rayDir[2] * tCenter];
      let hit = this.reads.take({ op: "facesAt", body, at: ptCenter }).includes(idx);
      if (!hit && obliqueShift > 1e-6) {
        // Also check the leading edge point on the plane in case only the cylinder rim overlaps the face.
        const perpX = n[0] - denom * rayDir[0], perpY = n[1] - denom * rayDir[1], perpZ = n[2] - denom * rayDir[2];
        const pLen = Math.hypot(perpX, perpY, perpZ);
        if (pLen > 1e-9) {
          const ptEdge: Vec3 = [
            origin[0] + rayDir[0] * tEdge + (perpX / pLen) * radius,
            origin[1] + rayDir[1] * tEdge + (perpY / pLen) * radius,
            origin[2] + rayDir[2] * tEdge + (perpZ / pLen) * radius,
          ];
          hit = this.reads.take({ op: "facesAt", body, at: ptEdge }).includes(idx);
        }
      }
      if (hit) best = Math.max(0, tEdge);
    }
    return best;
  }

  /** Find the closest face of `bodies` that truly holds `at` (within a fixed 1e-3 mm distance for planar/cylindrical
   *  faces rather than facesAt's diagonal-scaled tolerance), returning its exact outward normal at `at` (null for
   *  unsupported non-planar/non-cylindrical surfaces) and whether it is curved. */
  private findHoleEntryFace(
    bodies: readonly { readonly body: Body }[],
    at: Vec3,
  ): { faceIndex: number; outwardNormal: Vec3 | null; isCurved: boolean } | null {
    let best: { faceIndex: number; outwardNormal: Vec3 | null; isCurved: boolean; dist: number } | null = null;
    for (const b of bodies) {
      if (this.isSurface(b.body)) continue;
      const hits = this.reads.take({ op: "facesAt", body: b.body, at });
      if (!hits.length) continue;
      const surfaces = this.reads.take({ op: "faceSurfaces", body: b.body });
      for (const idx of hits) {
        const surf = surfaces[idx];
        const info = surf ? surfaceNormalAndDist(surf, at) : null;
        if (info) {
          if (info.dist > 1e-3) continue;
          if (!best || info.dist < best.dist - 1e-9 || (Math.abs(info.dist - best.dist) <= 1e-9 && !best.outwardNormal)) {
            best = { faceIndex: idx, outwardNormal: info.normal, isCurved: info.isCurved, dist: info.dist };
          }
        } else if (!best) {
          best = { faceIndex: idx, outwardNormal: null, isCurved: true, dist: 1e-3 };
        }
      }
    }
    return best ? { faceIndex: best.faceIndex, outwardNormal: best.outwardNormal, isCurved: best.isCurved } : null;
  }

  /** Snap an off-face sketch point in air forward along `dir` to the first entry face it reaches (matching upstream
   *  `holes_on_surface`), leaving points already on a face or strictly inside a body unchanged. With `fromInside`, a point
   *  inside a body goes back against `dir` to the face the drill enters by, as a pattern's copy of a hole does. */
  private snapSpotToEntryFace(bodies: readonly ResolvedBody[], at: Vec3, dir: Vec3, fromInside = false): Vec3 {
    if (this.findHoleEntryFace(bodies, at)) return at;
    if (fromInside) {
      const out: Vec3 = [-dir[0] || 0, -dir[1] || 0, -dir[2] || 0], hit = this.nextFaceAlong(bodies, at, out);
      if (hit && !hit.enters) return hit.at;
    }
    const hit = this.nextFaceAlong(bodies, at, dir);
    return hit?.enters ? hit.at : at;
  }

  /** The first flat or round face of `bodies` ahead of `at` along `dir`, and whether `dir` runs into the material there; one
   *  body's exit where another begins counts as an exit. */
  private nextFaceAlong(bodies: readonly ResolvedBody[], at: Vec3, dir: Vec3): { readonly at: Vec3; readonly enters: boolean } | null {
    let bestT = Infinity;
    let bestIsEntry = false;
    let bestPt: Vec3 | null = null;
    for (const b of bodies) {
      if (this.isSurface(b.body)) continue;
      const surfaces = this.reads.take({ op: "faceSurfaces", body: b.body });
      for (let idx = 0; idx < surfaces.length; idx++) {
        const surf = surfaces[idx]!;
        const ts: number[] = [];
        if (surf.kind === "plane") {
          const n = normalize(surf.normal);
          const denom = dot(dir, n);
          if (Math.abs(denom) > 1e-9) {
            const t = dot(sub(surf.origin, at), n) / denom;
            if (t > 1e-6 && t <= bestT + 1e-5) ts.push(t);
          }
        } else if (surf.kind === "cylinder") {
          const ax = surf.axis;
          const d0 = sub(at, surf.origin);
          const dDotA = dot(d0, ax);
          const dirDotA = dot(dir, ax);
          const ox = d0[0] - dDotA * ax[0], oy = d0[1] - dDotA * ax[1], oz = d0[2] - dDotA * ax[2];
          const dx = dir[0] - dirDotA * ax[0], dy = dir[1] - dirDotA * ax[1], dz = dir[2] - dirDotA * ax[2];
          const A = dx * dx + dy * dy + dz * dz;
          if (A > 1e-12) {
            const B = 2 * (ox * dx + oy * dy + oz * dz);
            const C = ox * ox + oy * oy + oz * oz - surf.radius * surf.radius;
            const disc = B * B - 4 * A * C;
            if (disc >= 0) {
              const sq = Math.sqrt(disc);
              for (const t of [(-B - sq) / (2 * A), (-B + sq) / (2 * A)]) {
                if (t > 1e-6 && t <= bestT + 1e-5) ts.push(t);
              }
            }
          }
        }
        ts.sort((a, b) => a - b);
        for (const t of ts) {
          if (t > bestT + 1e-5) continue;
          const pt: Vec3 = [at[0] + dir[0] * t, at[1] + dir[1] * t, at[2] + dir[2] * t];
          if (!this.reads.take({ op: "facesAt", body: b.body, at: pt }).includes(idx)) continue;
          const info = surfaceNormalAndDist(surf, pt);
          if (!info) continue;
          const align = dot(info.normal, dir);
          if (Math.abs(align) <= 1e-6) continue;
          if (Math.abs(t - bestT) <= 1e-5) {
            // Flush multi-body interface: an exit face at the same distance proves `at` lies inside a solid.
            if (align > 0) bestIsEntry = false;
          } else if (t < bestT) {
            bestT = t;
            bestIsEntry = align < 0;
            bestPt = pt;
          }
        }
      }
    }
    return bestPt ? { at: bestPt, enters: bestIsEntry } : null;
  }

  /** Upstream `sketch_hole_dir`: choose `-normal` if material touches or lies on that side of the sketch spots, else
   *  `+normal` if material touches or lies on that side, else `-normal`. */
  private sketchHoleDir(bodies: readonly ResolvedBody[], spots: readonly Vec3[], normal: Vec3): Vec3 {
    const down: Vec3 = [-normal[0], -normal[1], -normal[2]];
    let anyTouchUp = false;
    for (const spot of spots) {
      const entry = this.findHoleEntryFace(bodies, spot);
      if (!entry?.outwardNormal) continue;
      const align = dot(entry.outwardNormal, normal);
      if (align > 0.5) return down;
      if (align < -0.5) anyTouchUp = true;
    }
    if (anyTouchUp) return normal;
    const anyAhead = (d: Vec3) =>
      spots.some((spot) =>
        bodies.some((b) => {
          const bbox = this.measure(b.body).bbox;
          const { min, max } = bbox;
          const pad = 1e-3;
          if (bboxAhead(bbox, spot, d) <= pad) return false;
          // Ray intersects inflated bbox along +d
          let lo = 0, hi = Infinity;
          for (let i = 0; i < 3; i++) {
            if (Math.abs(d[i]!) < 1e-12) {
              if (spot[i]! < min[i]! - pad || spot[i]! > max[i]! + pad) return false;
            } else {
              const t1 = (min[i]! - pad - spot[i]!) / d[i]!;
              const t2 = (max[i]! + pad - spot[i]!) / d[i]!;
              lo = Math.max(lo, Math.min(t1, t2));
              hi = Math.min(hi, Math.max(t1, t2));
            }
          }
          return lo <= hi && hi > pad;
        }),
      );
    return anyAhead(down) || !anyAhead(normal) ? down : normal;
  }

  /**
   * The engraving tool's solid: the section swept along each path piece (its up on `normal`), and the tool's solid of
   * revolution (axis on the normal) at each stop toolStops names. Faces are named by the curve and the section piece they
   * come from (`<curve>:wall`, `<curve>:floor`; `<curve end>:wall` for a stop's solid, as `l2.end:wall`), which applyTool
   * qualifies with the body and the step. A free-form piece whose sweep the kernel refuses (a bend that folds the section
   * over itself) is cut in halves and swept again, down to sixteenths, the halves united as the stops are.
   */
  private engraveTool(frame: Frame, normal: Vec3, pieces: readonly PathPiece[], tool: EngraveTool): { body: Body; topology: Topology } {
    const section = toolSection(tool, false), half = toolSection(tool, true);
    const renamed = (made: { body: Body; topology: Topology }, name: string): RoledBody => {
      const faceRoles: string[] = [];
      for (const f of made.topology.faces) faceRoles[f.index] = `${name}:${f.role.replace(/^side:/, "")}`;
      return { body: made.body, faceRoles };
    };
    const sweep = (segment: PathPiece["segment"], depth: number): { body: Body; topology: Topology }[] => {
      try {
        return [this.kernel.take({ op: "sweep", section, path: { frame, segments: [segment] }, binormal: normal })];
      } catch (e) {
        if (!(e instanceof KernelFailure) || segment.kind !== "bezier" || depth >= 4) throw e;
        return splitBezier(segment).flatMap((s) => sweep(s, depth + 1));
      }
    };
    const parts: RoledBody[] = [];
    for (const p of pieces) for (const made of sweep(p.segment, 0)) parts.push(renamed(made, p.curveId));
    // Points closer than this are one stop (the sketch's own join tolerance is far finer).
    const { min, max } = boundsOf(pieces);
    const tol = Math.max(1e-6, Math.hypot(max[0] - min[0], max[1] - min[1]) * 1e-9);
    const x = frame.xDir;
    const side: Vec3 = [x[1] * normal[2] - x[2] * normal[1], x[2] * normal[0] - x[0] * normal[2], x[0] * normal[1] - x[1] * normal[0]];
    for (const stop of toolStops(pieces, tol)) {
      const at = toWorld(frame, stop.at);
      const made = this.kernel.take({ op: "revolve", section: half, frame: { origin: at, xDir: x, yDir: normal, normal: side }, axis: { origin: [0, 0], direction: [0, 1] }, angle: 360 });
      parts.push(renamed(made, stop.name));
    }
    const [first, ...rest] = parts as [RoledBody, ...RoledBody[]];
    if (!rest.length) {
      const topology = this.kernel.take({ op: "topology", body: first.body });
      return { body: first.body, topology: { ...topology, faces: topology.faces.map((f) => ({ ...f, role: first.faceRoles[f.index] ?? f.role })) } };
    }
    const joined = this.kernel.take({ op: "boolean", operation: "join", target: first, tools: rest });
    if (!joined.body) throw new KernelFailure("boolean", "the engraving tool's pieces did not unite into a solid", "solid.engrave");
    return { body: joined.body, topology: joined.topology };
  }

  /** As upstream refuses a groove on a wall: a sketch tangent to a cylinder wall of a target that the curves reach is a groove
   *  on a curved face, which is not ported, unless a flat face of that body in the sketch's plane holds every curve (a flat
   *  top whose edges are rounded). */
  private refuseEngraveOnWalls(targets: readonly ResolvedBody[], frame: Frame, pieces: readonly PathPiece[]): void {
    const samples = pathSamples(pieces);
    const points = samples.map((q) => toWorld(frame, q.at));
    for (const t of targets) {
      const surfaces = this.kernel.take({ op: "faceSurfaces", body: t.body });
      const { min, max } = this.measure(t.body).bbox;
      const tol = Math.max(1e-6, Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) * 1e-7);
      if (!tangentWalls(surfaces, frame, points, tol).length) continue;
      const holds = surfaces.some((s, k) => {
        if (s.kind !== "plane" || Math.abs(Math.abs(s.normal[0] * frame.normal[0] + s.normal[1] * frame.normal[1] + s.normal[2] * frame.normal[2]) - 1) > 1e-9) return false;
        const off = (s.origin[0] - frame.origin[0]) * frame.normal[0] + (s.origin[1] - frame.origin[1]) * frame.normal[1] + (s.origin[2] - frame.origin[2]) * frame.normal[2];
        if (Math.abs(off) > tol) return false;
        const at = this.reads.take({ op: "faceInside", body: t.body, face: k });
        const geometry = at ? this.reads.take({ op: "faceGeometry", body: t.body, at }) : null;
        if (!geometry) return false;
        const polys = facePolygons(geometry, frame);
        return samples.every((q) => onFacePolygons(polys, q.at, 1e-5));
      });
      if (holds) continue;
      throw new NotPorted(`the sketch is tangent to a cylinder wall of ${t.name} that the curves reach: an engrave on a curved face is not ported yet; pick a flat face with face, or move the sketch off the wall`);
    }
  }

  /**
   * Upstream infer_emboss_selection: with no face picked, a sketch tangent to a cylinder wall of a target body, which the
   * profiles reach, wraps them round that wall (inferWrap), unless a flat face of that body in the sketch's plane holds
   * every profile (#21195: a flat top with rounded edges, a pocket floor with rounded inside corners). The body whose wall
   * it is becomes the emboss's one target; two such bodies are refused. Null when no target has such a wall: the profiles
   * are raised from the sketch's plane. Upstream records the face it finds; NuoCAD finds it again at each replay, from the
   * same rule.
   */
  private inferWrapTarget(targets: readonly ResolvedBody[], frame: Frame, profiles: readonly Profile[], depth: number): { body: ResolvedBody; plan: WrapPlan } | null {
    let chosen: { body: ResolvedBody; plan: WrapPlan } | null = null;
    for (const t of targets) {
      const surfaces = this.reads.take({ op: "faceSurfaces", body: t.body });
      if (!surfaces.some((s) => s.kind === "cylinder")) continue;
      const tol = this.wallTolerance(t.body);
      let plan: WrapPlan | null = null;
      let refused: unknown = null;
      try {
        plan = inferWrap(surfaces, frame, profiles, depth, tol);
      } catch (e) {
        if (!(e instanceof RangeError)) throw e;
        refused = e;
      }
      if (!plan && !refused) continue;
      // A flat face in the sketch's plane that holds every profile: the slab of the face cuts each profile's prism in two.
      const holds = surfaces.some((s, k) => {
        if (s.kind !== "plane" || Math.abs(Math.abs(s.normal[0] * frame.normal[0] + s.normal[1] * frame.normal[1] + s.normal[2] * frame.normal[2]) - 1) > 1e-9) return false;
        const off = (s.origin[0] - frame.origin[0]) * frame.normal[0] + (s.origin[1] - frame.origin[1]) * frame.normal[1] + (s.origin[2] - frame.origin[2]) * frame.normal[2];
        if (Math.abs(off) > tol) return false;
        const at = this.reads.take({ op: "faceInside", body: t.body, face: k });
        return at !== null && this.flatFaceHolds(t.body, at, frame, profiles);
      });
      if (holds) continue;
      if (refused) throw wallError(refused);
      if (chosen) throw new RangeError("multiple tangent cylinders match the selected profiles; select a target face or body");
      chosen = { body: t, plan: plan! };
    }
    return chosen;
  }

  /** The tolerance the wall rules read a body at: 1e-7 of its size, at least 1e-6 mm. */
  private wallTolerance(body: Body): number {
    const { min, max } = this.measure(body).bbox;
    return Math.max(1e-6, Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) * 1e-7);
  }

  /**
   * Upstream Emboss on a picked cylinder wall (face `k` of the body, `at` a point on it): a sketch tangent to the wall
   * wraps its profiles round it (planWrap, the picked face choosing among the walls the sketch touches); any other sketch
   * lays each profile on the wall at its centroid and cuts its prism to the wall's ring (layOnWall, upstream
   * emboss_project_pieces' cylinder branch), the pieces then joined to the body or cut from it.
   */
  private embossOnWall(ctx: Ctx, step: FoldedStep, body: ResolvedBody, at: Vec3, k: number, frame: Frame, profiles: readonly Profile[], depth: number, deboss: boolean): Outcome {
    const surfaces = this.reads.take({ op: "faceSurfaces", body: body.body });
    const tol = this.wallTolerance(body.body);
    const signed = deboss ? -depth : depth;
    let plan: WrapPlan | null;
    try {
      plan = inferWrap(surfaces, frame, profiles, signed, tol) && planWrap(surfaces, frame, profiles, signed, tol, at, false);
    } catch (e) {
      throw wallError(e);
    }
    if (plan) return this.wrapOnWall(ctx, step, body, frame, profiles, plan, depth, deboss);
    const { ring, prisms, stacked } = layOnWall(surfaces, k, at, frame, profiles, signed, tol);
    const band = ringOnAxis(ring.origin, ring.axis, ring.rIn, ring.rOut, ring.zLo, ring.zHi, "ring");
    const slab = this.kernel.take({ op: "extrude", profiles: [band.profile], frame: band.frame, extent: { type: "distance", distance: band.length, direction: "positive" } });
    const slabRoled: RoledBody = { body: slab.body, faceRoles: rolesOf(slab.topology) };
    const pieces: RoledBody[] = [];
    prisms.forEach(({ profile, frame: on, pad }) => {
      const from: Frame = { ...on, origin: [on.origin[0] - on.normal[0] * pad, on.origin[1] - on.normal[1] * pad, on.origin[2] - on.normal[2] * pad] };
      const prism = this.kernel.take({ op: "extrude", profiles: [profile], frame: from, extent: { type: "distance", distance: 2 * pad, direction: "positive" } });
      const piece = this.kernel.take({ op: "boolean", operation: "intersect", target: { body: prism.body, faceRoles: rolesOf(prism.topology) }, tools: [slabRoled] });
      if (!piece.body) throw new RangeError(`emboss: ${NOT_FITTING}`);
      pieces.push({ body: piece.body, faceRoles: rolesOf(piece.topology).map((r) => `${body.maker}:${step.stepId}:${r}`) });
    });
    const made = this.embossPieces(ctx, step, body, pieces, deboss);
    return stacked ? refusedAsItLands(made, STACKED_EMBOSS) : made;
  }

  /**
   * Upstream emboss_cylinder_at: the profiles wrapped round the planned wall, from the wall to `depth` out of the material
   * (emboss) or into it (deboss), the wrapped solid overlapping the body a little on the other side of the wall so the
   * boolean meets volume, not a face; whole-turn bands round a whole wall as rings. On a partial wall the box the profiles
   * span is first checked against the rest of the body (upstream meets): raised material must not run into it, sunk
   * material must not break out of it.
   */
  private wrapOnWall(ctx: Ctx, step: FoldedStep, body: ResolvedBody, frame: Frame, profiles: readonly Profile[], plan: WrapPlan, depth: number, deboss: boolean): Outcome {
    const r = plan.radius;
    const raised = !deboss;
    // Raised material grows away from the axis outside a wall, towards it inside a bore.
    const away = plan.outside === raised;
    // The overlap reaches into the material when raised, into the open when sunk; round a whole wall it stays within half
    // the material's thickness.
    let overlap = Math.min(2, Math.max(0.1, depth * 0.2), r * 0.25);
    if (plan.whole && raised) overlap = Math.min(overlap, (plan.outside ? r - plan.whole.inner : plan.whole.outer - r) / 2);
    const [from, to] = away ? [r - overlap, r + depth] : [r - depth, r + overlap];
    const wall = { origin: plan.origin, axis: plan.axis, radius: r };
    if (!plan.whole) {
      const { lo, hi } = wallBounds(frame, plan, profiles);
      const sector = this.kernel.take({ op: "wrap", profiles: [rectangleProfile(lo, hi, "sector")], frame: wallTouching(plan), wall, from: Math.min(r, plan.cap), to: Math.max(r, plan.cap) });
      const sectorRoled: RoledBody = { body: sector.body, faceRoles: [] };
      const bodyRoled: RoledBody = { body: body.body, faceRoles: [] };
      const met = raised ? this.kernel.take({ op: "boolean", operation: "intersect", target: bodyRoled, tools: [sectorRoled] }) : this.kernel.take({ op: "boolean", operation: "cut", target: sectorRoled, tools: [bodyRoled] });
      // Touching along the wall is not meeting: what a boolean leaves of it there is a sliver, not volume. A result with
      // open edges (no volume to measure) is taken as meeting, so a broken boolean is refused rather than wrapped past.
      const metVolume = met.body ? this.measure(met.body).volume_mm3 : 0;
      if (met.body && (metVolume === null || metVolume > 1e-6 * (this.measure(sector.body).volume_mm3 ?? 0))) {
        throw new RangeError(raised ? "cylinder emboss: the raised profile runs into another part of the body" : "cylinder emboss: the sunk profile breaks through another face of the body");
      }
    }
    const made = plan.bands
      ? plan.bands.map((b, i) => {
          const ring = ringOnAxis(plan.origin, plan.axis, from, to, b.lo, b.hi, `band${i + 1}`);
          return this.kernel.take({ op: "extrude", profiles: [ring.profile], frame: ring.frame, extent: { type: "distance", distance: ring.length, direction: "positive" } });
        })
      : [this.kernel.take({ op: "wrap", profiles, frame, wall, from, to })];
    const tools = made.map((t) => ({ body: t.body, faceRoles: rolesOf(t.topology).map((role) => `${body.maker}:${step.stepId}:${role}`) }));
    return this.embossPieces(ctx, step, body, tools, deboss);
  }

  /** The emboss's pieces joined to the body (emboss) or cut from it (deboss), with the warnings of a body left in pieces
   *  and of a boolean that changed nothing. */
  private embossPieces(ctx: Ctx, step: FoldedStep, body: ResolvedBody, tools: readonly RoledBody[], deboss: boolean): Outcome {
    const made = this.kernel.take({ op: "boolean", operation: deboss ? "cut" : "join", target: this.roled(ctx, body), tools });
    if (!made.body) throw new KernelFailure("boolean", "a profile would leave nothing of the body", "solid.emboss");
    const warnings = [
      ...(made.pieces > 1 ? [piecesWarning(body.name, made.pieces)] : []),
      ...(this.sameVolume(body.body, made.body) ? [embossChangedNothing(deboss ? "deboss" : "emboss")] : []),
    ];
    const outcome: Outcome = { changes: [{ name: body.name, maker: body.maker, body: made.body, topology: made.topology }], primary: body.name, ...(warnings.length ? { warning: warnings.join("; ") } : {}), applied: [{ kind: "tool", label: step.stepId, component: body.component, op: deboss ? "cut" : "join", on: [body.maker], tools: tools.map((t) => ({ body: t.body, faceRoles: t.faceRoles.map((r) => r.slice(`${body.maker}:${step.stepId}:`.length)) })) }] };
    const apart = deboss ? null : this.embossApart(body.name, made.body, [body.body]);
    return apart ? { ...outcome, landRefusal: apart } : outcome;
  }

  /** Upstream emboss_apart (#34369): why an emboss that left `made`, the body named `name`, is refused as it lands: one of
   *  its pieces holds nothing of `olds`, the bodies it joined. An emboss has no New Body for a piece of its own. A piece
   *  the kernel cannot intersect counts as holding some. */
  private embossApart(name: string, made: Body, olds: readonly Body[]): string | null {
    const lumps = this.kernel.take({ op: "lumps", body: made });
    if (lumps.length < 2) return null;
    const holds = (piece: Body) => olds.some((old) => {
      try {
        return this.kernel.take({ op: "boolean", operation: "intersect", target: { body: piece, faceRoles: [] }, tools: [{ body: old, faceRoles: [] }] }).body !== null;
      } catch (e) {
        unlessStopped(e);
        return true;
      }
    });
    if (lumps.every(holds)) return null;
    return `the raised profile doesn't touch \`${name}\` and would leave it in ${lumps.length} separate pieces; draw the profile over the body, or pick a target \`face\` to raise it onto`;
  }

  /** Whether the flat face of `body` at `at` holds every profile: the face's thin slab cuts each profile's prism in two. */
  private flatFaceHolds(body: Body, at: Vec3, frame: Frame, profiles: readonly Profile[]): boolean {
    const slab = this.kernel.take({ op: "faceSlab", body, at, from: -0.5, to: 0.5 });
    const from: Frame = { ...frame, origin: [frame.origin[0] - frame.normal[0] * 2, frame.origin[1] - frame.normal[1] * 2, frame.origin[2] - frame.normal[2] * 2] };
    return profiles.every((profile) => {
      const prism = this.kernel.take({ op: "extrude", profiles: [profile], frame: from, extent: { type: "distance", distance: 4, direction: "positive" } });
      return this.kernel.take({ op: "boolean", operation: "cut", target: { body: prism.body, faceRoles: [] }, tools: [{ body: slab.body, faceRoles: [] }] }).pieces === 2;
    });
  }

  /** Whether a boolean left a body as it was: the same volume to 1e-9 of it (upstream cut_left_bodies_unchanged compares
   *  exact volumes to 1e-12; OCCT's are integrated, so a rebuilt body's may differ in the last digits). */
  private sameVolume(before: Body, after: Body): boolean {
    const a = this.measure(before).volume_mm3;
    const b = this.measure(after).volume_mm3;
    if (a === null || b === null) return false;
    return Math.abs(a - b) <= 1e-9 * Math.max(Math.abs(a), Math.abs(b));
  }

  /**
   * Upstream's face picked by a point on it (sketch_face.rs, the point form of `{face: [x, y, z]}`): the one flat face of
   * a body in `state` that holds `at` (kernel facesAt, upstream faces_within), named as a step records a face, by the
   * step that last built its body and the face's role there. A point on two flat faces (where they meet, or on two
   * bodies) is ambiguous; on a curved face alone, curved; on none, picked off every face. NuoCAD's reasons say to name the
   * face by `{step, role}` where upstream's say to give the body and face index.
   */
  faceAtPoint(state: ReplayState, at: Vec3, component?: string): { readonly face: EntityRef } | { readonly error: string } {
    const where = `[${at.join(", ")}]`;
    const steps = new Map(state.steps.map((s) => [s.stepId, s]));
    let curved = false;
    const flat: { name: string; step: string; index: number; body: Body }[] = [];
    for (const [name, b] of state.bodies) {
      if (component !== undefined && b.component !== component) continue;
      for (const index of this.reads.take({ op: "facesAt", body: b.body, at })) {
        if (this.reads.take({ op: "faceSurfaces", body: b.body })[index]?.kind === "plane") flat.push({ name, step: b.step, index, body: b.body });
        else curved = true;
      }
    }
    const [first, second] = flat;
    if (second) {
      return first!.name === second.name
        ? { error: `the face pick ${where} is ambiguous: it is on two faces of ${first!.name}, where they meet; pick a point inside one of them` }
        : { error: `the face pick ${where} is ambiguous: it is on a face of ${first!.name} and a face of ${second.name}; name the face as {face: {step, role}} instead` };
    }
    if (!first) {
      return curved
        ? { error: "the selected face is curved or is not an exact plane; choose a flat face, or a plane" }
        : { error: `no face of a body is at ${where}; pick a point on a flat face, or a plane` };
    }
    // The face's role, as the runtime names a picked face (runtime.ts faceRefs): the face of the step's topology (this
    // body's part of it, for a step that changed several) at the face's centre.
    const s = steps.get(first.step);
    const topology = s?.bodies?.find((x) => x.name === first.name)?.topology ?? s?.topology;
    const center = this.kernel.take({ op: "topology", body: first.body }).faces[first.index]?.center;
    const named = center && namedFace(topology?.faces, first.index, (f) => Math.hypot(f.center[0] - center[0], f.center[1] - center[1], f.center[2] - center[2]) <= 1e-6);
    if (!named) return { error: `the face at ${where} on ${first.name} has no name a step can follow; name a face as {face: {step, role}} (get_state lists them)` };
    return { face: { step: first.step, role: named.role } };
  }

  /**
   * What an extrude's `to` point names, as it lands (upstream To Object picks by a point): a corner of a body there, else
   * the flat face there parallel to the sketch (`normal`; on an edge, the one of its two faces that is), else the point
   * itself when it is on no body. A face there that is slanted or curved is upstream's refusal; two parallel faces of two
   * bodies are ambiguous. `reader`: the component the step reads for (its sketch's); a body of another component is
   * picked where its placement puts it (A2, as upstream's pickers look at the world): the point, a point in the world,
   * and the normal, in the reader's frame, are taken into that component's own. A body of the reader's own component is
   * picked by the point as it is.
   */
  toAtPoint(state: ReplayState, world: Vec3, worldNormal: Vec3, component?: string, exactTol?: number, reader?: string): { readonly to: { face: EntityRef } | { vertex: EntityRef } | { point: Vec3 } } | { readonly error: string } {
    const where = `[${world.join(", ")}]`;
    const readerWorld = reader === undefined ? IDENTITY_MAT : componentWorld(state.occurrences, reader);
    const seen = new Map<string, { at: Vec3; normal: Vec3 }>();
    const inFrame = (c: string): { at: Vec3; normal: Vec3 } => {
      if (reader === undefined || c === reader) return { at: world, normal: worldNormal };
      let hit = seen.get(c);
      if (!hit) {
        const back = invertRigid(componentWorld(state.occurrences, c));
        seen.set(c, (hit = { at: applyPoint(back, world), normal: applyDir(mulMat(back, readerWorld), worldNormal) }));
      }
      return hit;
    };
    const steps = new Map(state.steps.map((s) => [s.stepId, s]));
    const near = (a: Vec3, b: Vec3, tol: number) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) <= tol;
    const partTopology = (step: string, name: string) => {
      const s = steps.get(step);
      return s?.bodies?.find((x) => x.name === name)?.topology ?? s?.topology;
    };
    for (const [name, b] of state.bodies) {
      if (component !== undefined && b.component !== component) continue;
      const { at } = inFrame(b.component);
      const m = this.measure(b.body).bbox;
      const diagTol = Math.max(Math.hypot(m.max[0] - m.min[0], m.max[1] - m.min[1], m.max[2] - m.min[2]) * 1e-4, 1e-5);
      const tol = exactTol !== undefined ? Math.min(diagTol, exactTol) : diagTol;
      const corner = (this.kernel.take({ op: "topology", body: b.body }).vertices ?? []).find((v) => near(v.point, at, tol));
      if (!corner) continue;
      const named = partTopology(b.step, name)?.vertices?.find((v) => near(v.point, corner.point, 1e-6));
      if (!named) return { error: `the corner at ${where} on ${name} has no name a step can follow; name it as {vertex: {step, role}} (get_state lists them)` };
      return { to: { vertex: { step: b.step, role: named.role } } };
    }
    const parallel: { name: string; step: string; index: number; body: Body }[] = [];
    let other = false;
    for (const [name, b] of state.bodies) {
      if (component !== undefined && b.component !== component) continue;
      const { at, normal } = inFrame(b.component);
      for (const index of this.reads.take({ op: "facesAt", body: b.body, at })) {
        const surface = this.reads.take({ op: "faceSurfaces", body: b.body })[index];
        if (exactTol !== undefined && surface) {
          const info = surfaceNormalAndDist(surface, at);
          if (info && info.dist > exactTol) continue;
        }
        const n = surface?.kind === "plane" ? surface.normal : null;
        if (n && Math.abs(n[0] * normal[0] + n[1] * normal[1] + n[2] * normal[2]) >= 1 - 1e-9) parallel.push({ name, step: b.step, index, body: b.body });
        else other = true;
      }
    }
    const [first, second] = parallel;
    if (second) return { error: `the To pick ${where} is ambiguous: it is on a face of ${first!.name} and a face of ${second.name}; name the face as {face: {step, role}} instead` };
    if (!first) return other ? { error: TO_NOT_PARALLEL } : { to: { point: world } };
    const center = this.kernel.take({ op: "topology", body: first.body }).faces[first.index]?.center;
    const named = center && namedFace(partTopology(first.step, first.name)?.faces, first.index, (f) => near(f.center, center, 1e-6));
    if (!named) return { error: `the face at ${where} on ${first.name} has no name a step can follow; name a face as {face: {step, role}} (get_state lists them)` };
    return { to: { face: { step: first.step, role: named.role } } };
  }

  /** The body's print tessellation within `tolerance` mm (file.save_mesh): not cached, an export asks once. A body that
   *  does not mesh closed is refused (a KernelFailure, the kernel's tessellate). */
  printMesh(body: Body, tolerance: number): PrintTessellation {
    return this.kernel.take({ op: "tessellate", body, purpose: "print", tolerance });
  }

  /** The body's display triangles within `tolerance` mm, a surface body's too, which printMesh refuses
   *  (inspect.compare_designs' evidence): not cached, a comparison asks once. */
  drawnMesh(body: Body, tolerance: number): DisplayTessellation {
    return this.kernel.take({ op: "tessellate", body, purpose: "display", tolerance });
  }

  /** A closed mesh rebuilt as a solid of flat faces within `tolerance` mm (file.stl_to_step, as mesh.convert builds it):
   *  not cached, a conversion asks once. A KernelFailure when the kernel cannot make it one. */
  meshSolid(mesh: TriMesh, tolerance: number): Body {
    return this.kernel.take({ op: "meshToSolid", mesh, tolerance }).body;
  }

  /** STEP text of `bodies` as named solids of one product (the kernel's writeStep), its header OCCT's. A KernelFailure when
   *  the kernel cannot write them. */
  stepText(product: string, bodies: readonly StepBody[]): string {
    return this.kernel.take({ op: "writeStep", product, bodies });
  }

  /** STEP text of an assembly (the kernel's writeStepAssembly), for file.export_step. */
  stepAssemblyText(products: readonly StepProduct[], root: number): string {
    return this.kernel.take({ op: "writeStepAssembly", products, root });
  }

  /** `body` where `world` puts it (a new body; the same one for the identity), for an export that writes each placement. */
  placedBody(body: Body, world: Mat34, live = 0): Body {
    if (isIdentityMat(world)) return body;
    // Kept per body and place, so the checks that compare placed bodies (worldBodies) find their pairs measured before.
    // Each is a whole copy of the body: `live` (how many places the body stands in now) of them and a few more.
    const key = world.join(",");
    let byPlace = this.placedBodies.get(body);
    if (!byPlace) this.placedBodies.set(body, (byPlace = new Map()));
    let b = byPlace.get(key);
    if (b) byPlace.delete(key);
    else {
      // A body that is only in the making (a hole's tool) has no measures to know it by: its crash is the step's.
      const measures = this.measures.get(body), own = () => `place ${key} ${JSON.stringify(measures)}`;
      if (measures && this.crashes.knows(own)) throw new KernelFailure("transform", "OpenCascade crashes on putting the body there", key);
      const place = () => this.kernel.take({ op: "transform", body, matrix: world });
      b = measures ? this.crashes.during(own, place) : place();
      while (byPlace.size >= live + 16) byPlace.delete(byPlace.keys().next().value!);
    }
    byPlace.set(key, b);
    return b;
  }

  /** The shortest distance between two bodies, or chosen faces of each (by index), on their exact faces: cached per pair
   *  of bodies, as bodies are immutable. A KernelFailure when the kernel cannot measure it. */
  distanceBetween(a: Body, b: Body, aFaces?: readonly number[], bFaces?: readonly number[]): BodyDistance {
    return this.pairRead(a, b, `distance\u0000${JSON.stringify([aFaces ?? null, bFaces ?? null])}`, () => this.kernel.take({ op: "distance", a, b, ...(aFaces ? { aFaces } : {}), ...(bFaces ? { bFaces } : {}) }));
  }

  /** The regions where a plane cuts a solid body (inspect.section.measure), on its exact faces. */
  sectionRegions(body: Body, plane: { readonly origin: Vec3; readonly normal: Vec3 }): readonly SectionRegion[] {
    return this.kernel.take({ op: "sectionRegions", body, plane });
  }

  /** Where points lie to a closed solid's skin (inspect.distance_to_body), negative inside. A KernelFailure when the kernel
   *  cannot measure it. */
  signedDistances(body: Body, points: readonly Vec3[]): readonly PointToSkin[] {
    return this.kernel.take({ op: "signedDistances", body, points });
  }

  /** The volume two closed bodies share (their intersection, measured): its volume, surface area, bounding box and centre
   *  of mass; null when they share none. Cached per pair of bodies. A KernelFailure when the intersection fails. */
  overlapOf(a: Body, b: Body): SharedVolume | null {
    return this.pairRead(a, b, "overlap", () => {
      const r = this.kernel.take({ op: "boolean", operation: "intersect", target: { body: a, faceRoles: [] }, tools: [{ body: b, faceRoles: [] }] });
      if (!r.body) return null;
      const m = this.kernel.take({ op: "measure", body: r.body });
      // A shared part the kernel gives no volume for (open, not closed) is not "none": NaN, which no check reads as clear.
      return { volume_mm3: m.volume_mm3 ?? NaN, area_mm2: m.area_mm2, bbox: m.bbox, center: m.center_of_mass ?? [(m.bbox.min[0] + m.bbox.max[0]) / 2, (m.bbox.min[1] + m.bbox.max[1]) / 2, (m.bbox.min[2] + m.bbox.max[2]) / 2] };
    });
  }

  /** The volume `a` and `b` share as triangles for a view to draw (inspect.clearance's `evidence`), at a chord of 0.2 %
   *  of its size and at least 0.001 mm, as upstream's Interference dialog meshes it; null when they share none. Cached
   *  per pair of bodies. */
  overlapMesh(a: Body, b: Body): EvidenceMesh | null {
    return this.pairRead(a, b, "overlap_mesh", () => {
      const r = this.kernel.take({ op: "boolean", operation: "intersect", target: { body: a, faceRoles: [] }, tools: [{ body: b, faceRoles: [] }] });
      if (!r.body) return null;
      const { min, max } = this.kernel.take({ op: "measure", body: r.body }).bbox;
      const size = Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
      const t = this.kernel.take({ op: "tessellate", body: r.body, purpose: "display", tolerance: Math.max(size * 2e-3, 1e-3) });
      return { positions: Array.from(t.positions, (v) => Math.round(v * 1e4) / 1e4), indices: Array.from(t.indices) };
    });
  }

  /** Where two bodies differ and by how much (compareBodies.ts, inspect.compare). A pair's last comparison is kept, not one
   *  for every set of options: it can hold the triangles of all its regions. */
  compareBodies(a: Body, b: Body, options: CompareBodiesOptions): BodyComparison {
    const key = `compare\u0000${JSON.stringify(options)}`;
    const held = this.pairCache.get(a)?.get(b);
    for (const k of held?.keys() ?? []) if (k.startsWith("compare\u0000") && k !== key) held!.delete(k);
    return this.pairRead(a, b, key, () => compareBodies(this.kernel, a, b, options));
  }

  /** How far `a` (or its faces) moves along the unit vector `dir` before it touches `b` (or its faces): the directional
   *  gap (clearance.ts directionalGap), cached per pair of bodies, direction and faces. */
  gapAlong(a: Body, b: Body, dir: Vec3, aFaces?: readonly number[], bFaces?: readonly number[]): DirectionalGap {
    const key = `along\u0000${JSON.stringify([dir, aFaces ?? null, bFaces ?? null])}`;
    return this.pairRead(a, b, key, () => directionalGap((shift) => this.kernel.take({ op: "distance", a, b, ...(aFaces ? { aFaces } : {}), ...(bFaces ? { bFaces } : {}), shift }), { a: this.measure(a).bbox, b: this.measure(b).bbox }, dir));
  }

  /** What each body shows at the end of the path (appearance.ts BodyLooks): its own look, its component's or its
   *  material's, and each face's own look, a later entry winning on a face two name. A body that shows none of the design's is left out. */
  private resolveLooks(state: ReplayState, ctx: Ctx): Map<string, BodyLooks> {
    const a = ctx.appearances;
    const out = new Map<string, BodyLooks>();
    if (!a.bodies.size && !a.faces.length && !a.components.size && !ctx.importedPaint.size && !ctx.materials.bodies.size) return out;
    for (const [name, b] of ctx.bodies) {
      const own = bodyLookOf(a, b.maker, b.component, bodyMaterial(ctx.materials, b.maker).look);
      // The file's colours are a fallback (upstream display_look_with_look, imported_face_colors): the body's under any look
      // the design gives the body, its component or its material, its faces' unless the design gives the body a look of its own.
      const paint = ctx.importedPaint.get(b.maker);
      const { look, source } = !paint?.body || (own.look && !(paint.own && own.source === "material")) ? own : { look: paint.body, source: "imported" as const };
      const faces = new Map<number, Look>();
      const importedFaces = new Set<number>();
      if (paint?.faces.length && !a.bodies.has(b.maker)) {
        // The body as the import made it: its faces are the file's, in order. Changed by a later step: each face found by
        // its role, as a face look given to it would be.
        const made = ctx.bodyOfStep.get(b.maker);
        const asMade = made?.body === b.body ? new Map(made.topology.faces.map((x) => [x.role, x.index])) : null;
        for (const f of paint.faces) {
          const index = asMade?.get(f.role);
          const at = asMade ? (index === undefined ? [] : [index]) : this.lookFaces(state, ctx, name, b.body, { maker: b.maker, body: name, ref: { step: makerStep(b.maker), role: f.role }, point: f.point, look: f.look });
          for (const k of at) {
            faces.set(k, f.look);
            importedFaces.add(k);
          }
        }
      }
      const entries = new Map<number, FaceLook>();
      for (const f of a.faces) {
        if (f.maker !== b.maker) continue;
        for (const k of this.lookFaces(state, ctx, name, b.body, f)) {
          faces.set(k, f.look);
          entries.set(k, f);
          importedFaces.delete(k);
        }
      }
      if (look || faces.size) out.set(name, { body: look, source, faces, ...(importedFaces.size ? { importedFaces } : {}), ...(entries.size ? { faceEntries: entries } : {}) });
    }
    return out;
  }

  /** faceLookIndices, where a kernel read that fails leaves the look unattached: looks are resolved after the steps, so
   *  a throw here would fail the whole replay rather than one look. */
  private lookFaces(state: ReplayState, ctx: Ctx, name: string, body: Body, f: FaceLook): number[] {
    try {
      return this.faceLookIndices(state, ctx, name, body, f);
    } catch (e) {
      unlessStopped(e);
      return [];
    }
  }

  /**
   * The faces of body `name` (`body`, as it stands) a face look is on: the face its `{step, role}` names now; where a
   * later step split that face, each piece lying on it (upstream: a slot cut across a painted top leaves both halves
   * painted); where the role is gone but its step stands, the face at the point the look was given at (upstream's
   * fallback). None while the step that made the face is not on the path or did not build: the look waits, unattached,
   * and never jumps to a neighbour (upstream #23861).
   */
  private faceLookIndices(state: ReplayState, ctx: Ctx, name: string, body: Body, f: FaceLook): number[] {
    const at = (): number[] => this.reads.take({ op: "facesAt", body, at: f.point }).slice(0, 1);
    if (!f.ref) return at();
    const made = state.steps.find((x) => x.stepId === f.ref!.step);
    const producer = this.builtAt(ctx, f.ref.step);
    const info = producer?.topology.faces.find((x) => x.role === f.ref!.role);
    if (made?.status === "ok" && producer && info) {
      const part = partOf(producer, "faces", f.ref);
      if (part.maker === f.maker) {
        // The body as its step made it: the role's face as is. Changed since: every face lying on the role's face, so each
        // piece of one a later step split, wherever the cut ran (one off its centre leaves a piece the role's own place no
        // longer names).
        const pieces = this.facePieces(body, part, info.index - part.faceOffset);
        if (pieces.length) return pieces;
      }
    }
    const r = this.faceIndexOn(state, name, f.ref);
    if ("index" in r) return [r.index];
    if (!made || made.status !== "ok") return [];
    return at();
  }

  /**
   * The face `ref` names (`{step, role}`: a role of that step's topology) on body `name` now, by index in its face order:
   * `pieces`, all that later steps left of it (one where none cut it in two), and `index`, the piece where its centre was,
   * else the first. An error, with the roles the step exposes, when the step did not build, its topology has no such role,
   * the body no longer has that face (a later step cut it away or changed it), or what is left of it is not certain.
   */
  faceIndexOn(state: ReplayState, name: string, ref: { readonly step: string; readonly role: string; readonly picked?: PickedPlaces | null }): { readonly index: number; readonly pieces: readonly number[] } | { readonly error: string; readonly candidates: readonly string[] } {
    const b = state.bodies.get(name);
    if (!b) return { error: `${name} is no body`, candidates: [] };
    const s = state.steps.find((x) => x.stepId === ref.step);
    if (!s || s.status !== "ok") return { error: `step ${ref.step} ${s ? "did not build" : "is not on the path"}`, candidates: [] };
    // Where the body's moves since carried it (solid.move). A step that changed one body names only that body's faces: the
    // step's maker must be this body's.
    const kept = partOn(state, ref.step, b.maker);
    if (!kept) return { error: `step ${ref.step} did not build ${name}`, candidates: [] };
    const part = this.partAt(kept, state.motions);
    const candidates = part.topology.faces.map((f) => f.role);
    const meant = ref.picked === undefined ? ref.role : this.pickedRole(state, b.maker, ref, ref.picked);
    if (meant === null) return { error: `face ${ref.role} of step ${ref.step} may be another face than the one picked: the step has several faces of that name, and an edit can number them anew. Pick the face again`, candidates };
    const info = part.topology.faces.find((f) => f.role === meant);
    if (!info) return { error: `face ${ref.role} does not exist on step ${ref.step}`, candidates };
    // A placed body's faces are found on the body as its steps built it: the index is the same on the placed one.
    let pieces: readonly number[];
    try {
      pieces = this.survivingPieces(state, b.own?.body ?? b.body, part, info.index - part.faceOffset, ref.step);
    } catch (e) {
      // A body the kernel reads no surfaces of (a mesh): what is left of the face is not known.
      if (!(e instanceof KernelFailure)) throw e;
      pieces = [];
    }
    if (!pieces.length) return { error: `face ${ref.role} of step ${ref.step} is no longer on ${name}: a later step changed it`, candidates };
    const at = pieces.length > 1 ? this.facesHolding(b.own?.body ?? b.body, info.center) : [];
    return { index: pieces.find((k) => at.includes(k)) ?? pieces[0]!, pieces };
  }

  /**
   * The edge `ref` names (`{step, role}`: a role of that step's topology) on body `name` now, by index in its edge order:
   * found as a step finds one it names (edgeOnBody). An error, with the edges the step named, when the step did not build or
   * names no such edge, when no edge passes the middle it had any more, or when a later step cut it in two.
   */
  edgeIndexOn(state: ReplayState, name: string, ref: { readonly step: string; readonly role: string }): { readonly index: number } | { readonly error: string; readonly candidates: readonly string[] } {
    const b = state.bodies.get(name);
    if (!b) return { error: `${name} is no body`, candidates: [] };
    const s = state.steps.find((x) => x.stepId === ref.step);
    if (!s || s.status !== "ok") return { error: `step ${ref.step} ${s ? "did not build" : "is not on the path"}`, candidates: [] };
    const kept = partOn(state, ref.step, b.maker);
    if (!kept) return { error: `step ${ref.step} did not build ${name}`, candidates: [] };
    const part = this.partAt(kept, state.motions), candidates = part.topology.edges.map((e) => e.role);
    const edge = part.topology.edges.find((e) => e.role === ref.role);
    if (!edge) return { error: `edge ${ref.role} does not exist on step ${ref.step}`, candidates };
    // A placed body's edges are found on the body as its steps built it: the index is the same on the placed one.
    const own = b.own?.body ?? b.body;
    let index: readonly number[];
    try {
      const mids = this.reads.take({ op: "edgeShapes", body: own });
      index = standingEdges(this.reads, part.body, own, edge.midpoint).flatMap((e) => mids.filter((m) => dist3(m.mid, e.mid) <= 1e-6).map((m) => m.index));
    } catch (e) {
      // A body the kernel reads no curves of (a mesh): what is left of the edge is not known.
      if (!(e instanceof KernelFailure)) throw e;
      index = [];
    }
    if (!index.length) return { error: `edge ${ref.role} of step ${ref.step} is no longer on ${name}: a later step changed it`, candidates };
    if (index.length > 1) return { error: `edge ${ref.role} of step ${ref.step} is in ${index.length} pieces on ${name} (edges ${index.join(", ")} in its order): name one of them`, candidates };
    return { index: index[0]! };
  }

  /** For each named edge of a step's body, the faces it bounds, by the body's own index, and the names without numbers of
   *  those at its ends. */
  private readonly edgeFaces = new WeakMap<Topology, readonly { readonly faces: readonly number[]; readonly ends: ReadonlySet<string> }[]>();
  private edgeFacesOf({ body, topology, faceOffset }: StepPart): readonly { readonly faces: readonly number[]; readonly ends: ReadonlySet<string> }[] {
    const known = this.edgeFaces.get(topology);
    if (known) return known;
    const { edges, faces } = this.reads.take({ op: "edgeTopology", body }), nameAt = new Map(topology.faces.map((f) => [f.index - faceOffset, edgeKey(f.role)]));
    const ends = edges.map(() => new Set<string>());
    for (const { loops } of faces) {
      for (const loop of loops) {
        loop.forEach((k, i) => {
          for (const next of [loop[(i + 1) % loop.length]!, loop.at(i - 1)!]) {
            for (const f of edges[next]!.faces) if (!edges[k]!.faces.includes(f)) ends[k]!.add(nameAt.get(f)!);
          }
        });
      }
    }
    // Named edges are in the order of their names, the kernel's in the body's: an edge is known by its middle.
    const mids = this.kernel.take({ op: "topology", body }).edges.map((e) => e.midpoint), at = new Map(mids.map((m, k) => [m.join(), k]));
    const out = topology.edges.map(({ midpoint }) => {
      const k = at.get(midpoint.join()) ?? mids.reduce((best, m, i) => (dist3(m, midpoint) < dist3(mids[best]!, midpoint) ? i : best), 0);
      return { faces: [...new Set(edges[k]!.faces)], ends: ends[k]! };
    });
    this.edgeFaces.set(topology, out);
    return out;
  }

  /** The edges on the bodies a step built that have the name `role`, but for its numbers. `of`: how many there were when the
   *  edge looked for was picked. */
  private edgeMates(parts: readonly StepPart[], role: string, of = 1): { readonly role: string; readonly part: StepPart; readonly mate: EdgeMate }[] {
    const key = edgeKey(role), found = parts.flatMap((part) => part.topology.edges.flatMap((e, k) => (edgeKey(e.role) === key ? [{ part, e, k }] : [])));
    // One that always was alone is known by its name: nothing of the body is read.
    if (found.length === 1 && of === 1) return found.map(({ part, e }) => ({ role: e.role, part, mate: { mid: e.midpoint, ends: new Set<string>(), axes: () => [] } }));
    return found.map(({ part, e, k }) => {
      const { faces, ends } = this.edgeFacesOf(part)[k]!;
      return { role: e.role, part, mate: { mid: e.midpoint, ends, axes: () => this.reads.take({ op: "facesAmong", body: part.body, faces }).flatMap((f) => f.axes) } };
    });
  }

  /** How the edge `ref` names lies in the body its step built, for a fillet or chamfer to find it again; null where the step
   *  has no such edge. */
  edgePlaceOf(state: ReplayState, ref: EntityRef): EdgePlace | null {
    if (ref.role === undefined) return null;
    const mates = this.edgeMates(state.parts.get(ref.step) ?? [], ref.role), at = mates.findIndex((m) => m.role === ref.role);
    return at < 0 ? null : edgePlace(ref.role, mates.map((m) => m.mate), at);
  }

  /** The name now of the edge picked at `place` on the bodies its step built: null when that can't be told, and the name it
   *  had where the step has none of that name any more. */
  private edgeRoleOf(parts: readonly StepPart[], place: EdgePlace): string | null {
    const mates = this.edgeMates(parts, place.role, place.of);
    if (!mates.length) return place.role;
    const near = (a: Vec3, b: Vec3) => dist3(a, b) < 1e-5;
    const at = edgeMeant(place, mates.map((m) => m.mate), (k) => this.reads.take({ op: "edgesAt", body: mates[k]!.part.body, at: place.at }).some((e) => near(e.mid, mates[k]!.mate.mid)));
    return at === null ? null : mates[at]!.role;
  }

  /** Whether the bodies its step built have an edge that `ref` names. */
  findsEdge(state: ReplayState, ref: EntityRef): boolean {
    return hasEdge(state.parts.get(ref.step) ?? [], ref);
  }

  /** Which face `ref` names, for a reference that has to find it again (PickedFace): how it lay among the faces it shared a
   *  name with. Null where it names no face of the body `maker` made. */
  pickedFace(state: ReplayState, maker: string, ref: { readonly step: string; readonly role: string }): PickedPlaces | null {
    const part = partOn(state, ref.step, maker);
    return part && namesOf(part.topology).has(ref.role) ? this.numbered(state, maker, ref).map((x) => ({ step: x.step, of: x.faces.length, way: lies(x, x.at), ...besides(x), axes: x.faces[x.at]!.axes.map((a) => a.map((c) => Math.round(c * 1e5) / 1e5 || 0)) })) : null;
  }

  /** The name now of the face a reference to `ref` meant when it was `picked`; null when that can't be told: another
   *  step cuts the face now, or one cuts it into more or fewer pieces, the pieces lie another way round one another, or
   *  `picked` is null: which face it was is not known. */
  pickedRole(state: ReplayState, maker: string, ref: { readonly step: string; readonly role: string }, picked: PickedPlaces | null): string | null {
    const part = partOn(state, ref.step, maker);
    if (!part || !namesOf(part.topology).has(ref.role)) return picked ? null : ref.role;
    if (!picked) return null;
    const now = this.numbered(state, maker, ref);
    const meant = (xs: readonly Numbered[]) => xs.length === picked.length && xs.every((x, i) => x.step === picked[i]!.step && x.at === placeOf(picked[i]!, x));
    if (meant(now)) return ref.role;
    // A copy only carries the names it was given.
    if (now.some((x) => x.carried)) return null;
    const others = (rootsOf(part.topology).get(rootRole(ref.role)) ?? []).filter((f) => f.role !== ref.role && meant(this.numbered(state, maker, { step: ref.step, role: f.role })));
    return others.length === 1 ? others[0]!.role : null;
  }

  /** The steps that numbered a face among others of its name (`side`, `side#2`), the first one first, each with those faces
   *  and which of them it is. Where a step cuts a face in two or makes several, the kernel numbers them by their exact
   *  coordinates; the steps after it, a move, a turn or a copy too, carry the names on whichever way round the faces come to
   *  lie. So the face is followed back by its name to the step it is from, and looked at where each step on the way left it. */
  private numbered(state: ReplayState, maker: string, ref: { readonly step: string; readonly role: string }): readonly Numbered[] {
    const out: Numbered[] = [];
    let at = state.steps.findIndex((x) => x.stepId === ref.step), role = ref.role;
    for (;;) {
      const step = state.steps[at]!.stepId, part = partOn(state, step, maker);
      if (!part) break;
      const from = (name: string) => earlierFace(state, at, maker, name), own = from(role);
      const mates = (rootsOf(part.topology).get(rootRole(role)) ?? []).filter((f) => {
        if (f.role === role) return true;
        const x = from(f.role);
        return own === null ? x === null : x !== null && x.at === own.at && x.maker === own.maker && x.role === own.role;
      });
      if (mates.length > 1) {
        const name = role, nameAt = new Map(part.topology.faces.map((f) => [f.index - part.faceOffset, rootRole(f.role)]));
        const faces = this.reads.take({ op: "facesAmong", body: part.body, faces: mates.map((f) => f.index - part.faceOffset) }).map(({ inside, area, round, beside, axes }, k): Mate => {
          const { center } = mates[k]!;
          return { center, area, reach: dist3(center, inside), round, beside: new Set(beside.flatMap((i) => nameAt.get(i) ?? [])), axes };
        });
        out.push({ step, faces, at: mates.findIndex((f) => f.role === name), carried: own === null && (state.copied.has(step) || state.copied.has(maker)) });
      }
      if (!own) break;
      ({ at, maker, role } = own);
    }
    return out.reverse();
  }

  /** piecesOf for the body as it stands (`now`), where the face was there all the while: material cut away and put back by
   *  a later step (a boss as high as the face was) is a face of that step, not of the one that made the first. While steps
   *  only take material, or only add it, a part of the face there at the end was there throughout, so the body is looked at
   *  where the one turns into the other. */
  private survivingPieces(state: ReplayState, now: Body, part: StepPart, was: number, since: string): readonly number[] {
    const pieces = this.piecesOf(now, part.body, was);
    if (!pieces.length) return pieces;
    const between: { readonly body: Body; readonly faces: readonly number[] }[] = [];
    let key = "", before = part, last: MaterialChange | null = null;
    for (const s of state.steps.slice(state.steps.findIndex((x) => x.stepId === since) + 1)) {
      const made = partOn(state, s.stepId, part.maker), change = state.material.get(s.stepId) ?? "both";
      if (!made || change === "none") continue;
      if (last !== null && (change === "both" || change !== last)) {
        const { body } = this.partAt(before, state.motions), faces = this.piecesOf(body, part.body, was);
        if (!faces.length) return faces;
        between.push({ body, faces });
        key += `\u0000${s.stepId}:${faces.join()}`;
      }
      before = made;
      last = change;
    }
    if (!between.length) return pieces;
    // The bodies between are those `now` was built from, so their steps name them.
    return pieces.filter((k) => this.pairRead(now, part.body, `stays\u0000${k}\u0000${was}${key}`, () => this.kernel.take({ op: "faceStays", a: now, face: k, b: part.body, other: was, between })));
  }

  /** The faces of `now` that are what is left of face `was` of `built`, the same body as an earlier step made it: those on
   *  its surface that have a part of it, also one a join merged with the face beside it. The centre does not tell a face: a
   *  ring's lies on the disc level with it. A KernelFailure when the kernel can't tell. */
  private piecesOf(now: Body, built: Body, was: number): readonly number[] {
    if (now === built) return [was];
    const surfaces = this.reads.take({ op: "faceSurfaces", body: now }), old = this.reads.take({ op: "faceSurfaces", body: built })[was];
    return surfaces.flatMap((s, k) => {
      if (!sameSurface(s, old)) return [];
      const shared = this.pairRead(now, built, `shared\u0000${k}\u0000${was}`, () => this.kernel.take({ op: "facesShare", a: now, face: k, b: built, other: was }));
      // A surface body can be turned over; a solid's face keeps its side.
      return shared === "same" || (shared && this.isSurface(now)) ? [k] : [];
    });
  }

  /** The faces of `body` at the point `at` (a pick: appearance.assign's face points). */
  facesAtPoint(body: Body, at: Vec3): readonly number[] {
    return this.reads.take({ op: "facesAt", body, at });
  }

  /** A point inside face `index` of `body`, where a pick of it lands. */
  pointInFace(body: Body, index: number): Vec3 | null {
    return this.reads.take({ op: "faceInside", body, face: index });
  }

  /** The outward normal of flat face `index` of `body`; null for a curved face. */
  faceNormal(body: Body, index: number): Vec3 | null {
    const f = this.reads.take({ op: "faceSurfaces", body })[index];
    return f?.kind === "plane" ? f.normal : null;
  }

  /** Whether `pairRead` would answer from its cache (inspect.clearance's pairs_reused). */
  pairKnown(a: Body, b: Body, key: string): boolean {
    return this.pairCache.get(a)?.get(b)?.has(key) ?? false;
  }

  /** One read of a pair of bodies, cached by the two bodies and `key`; a KernelFailure is cached too (the same bodies fail
   *  the same way) and thrown again. */
  pairRead<R>(a: Body, b: Body, key: string, f: () => R): R {
    let inner = this.pairCache.get(a);
    if (!inner) this.pairCache.set(a, (inner = new WeakMap()));
    let m = inner.get(b);
    if (!m) inner.set(b, (m = new Map()));
    if (!m.has(key)) {
      try {
        m.set(key, { value: f() });
      } catch (e) {
        if (!(e instanceof KernelFailure)) throw e;
        m.set(key, { failure: e });
      }
    }
    const got = m.get(key) as { value?: R; failure?: KernelFailure };
    if (got.failure) throw got.failure;
    return structuredClone(got.value) as R;
  }

  /** The faces of body `name` that hold `at`, named as a reference names them: the step that last built the body and the
   *  role its topology gives the face (as faceAtPoint names a pick). A face its step's topology does not name is left
   *  out. */
  facesNamedAt(state: ReplayState, name: string, at: Vec3): { step: string; role: string }[] {
    const b = state.bodies.get(name);
    if (!b) return [];
    const s = state.steps.find((x) => x.stepId === b.step);
    const topology = s?.bodies?.find((x) => x.name === (b.own?.name ?? name))?.topology ?? s?.topology;
    // `at` is on the body as it stands; the faces there are matched by index on the body its steps built.
    const faces = this.topologyOf(b.own?.body ?? b.body).faces;
    return this.reads.take({ op: "facesAt", body: b.body, at }).flatMap((index) => {
      const face = faces[index];
      const named = face && namedFace(topology?.faces, index, (f) => sameFace(f, face));
      return named ? [{ step: b.step, role: named.role }] : [];
    });
  }

  /** The faces of body `name` with these indices, in its face order, by {step, role}: only names that faceIndexOn takes
   *  back to the same face. It takes one of two faces that share centre and normal (a ring and the island in its middle)
   *  for the other, so one of them has no name here. */
  facesNamed(state: ReplayState, name: string, indices: readonly number[]): { step: string; role: string }[] {
    const b = state.bodies.get(name);
    if (!b || !indices.length || isMeshBody(b.body)) return [];
    const s = state.steps.find((x) => x.stepId === b.step);
    const topology = s?.bodies?.find((x) => x.name === (b.own?.name ?? name))?.topology ?? s?.topology;
    const faces = this.topologyOf(b.own?.body ?? b.body).faces;
    return indices.flatMap((index) => {
      const face = faces[index];
      const same = face && topology ? topology.faces.filter((f) => sameFace(f, face)) : [];
      // Of faces that look the same, the one at the same place of the same face order.
      const there = topology?.faces.length === faces.length ? topology.faces[index] : undefined;
      const named = same.length > 1 ? same.find((f) => f === there) : same[0];
      if (!named) return [];
      const ref = { step: b.step, role: named.role }, back = this.faceIndexOn(state, name, ref);
      return "index" in back && back.index === index ? [ref] : [];
    });
  }

  /** The kernel's topology of a body, cached: bodies are immutable once built. */
  private topologyOf(body: Body): Topology {
    let t = this.topologies.get(body);
    if (!t) {
      t = this.kernel.take({ op: "topology", body });
      this.topologies.set(body, t);
    }
    return t;
  }

  /** A body's measures where a placement puts it (world, step A1): exact, from the body moved by the kernel; the body's
   *  own when the placement is the identity. Kept per body and placement. */
  measurePlaced(body: Body, world: Mat34): Measures {
    if (isIdentityMat(world)) return this.measure(body);
    const key = world.join(",");
    let byPlace = this.placedMeasures.get(body);
    if (!byPlace) this.placedMeasures.set(body, (byPlace = new Map()));
    let m = byPlace.get(key);
    if (m) {
      // Least recently read first, so a read of every place (component.properties) keeps them all.
      byPlace.delete(key);
    } else {
      m = this.kernel.take({ op: "measure", body: this.kernel.take({ op: "transform", body, matrix: world }) });
      if (byPlace.size >= PLACED_MEASURES) byPlace.delete(byPlace.keys().next().value!);
    }
    byPlace.set(key, m);
    return m;
  }

  /** How far in mm the body's display mesh may lie from it: MESH_TOLERANCE, or MESH_SHARE of a large body's size. */
  displayTolerance(body: Body): number {
    const { min, max } = this.measure(body).bbox;
    return Math.max(MESH_TOLERANCE, Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) * MESH_SHARE);
  }

  /** The body's triangles as the viewport draws them (displayTolerance), for an outline
   *  (inspect.silhouette, inspect.compare_picture): cached per body, as bodies are immutable. */
  outlineMesh(body: Body): Pick<DisplayTessellation, "positions" | "indices"> {
    let m = this.outlines.get(body);
    if (!m) {
      const t = this.kernel.take({ op: "tessellate", body, purpose: "display", tolerance: this.displayTolerance(body) });
      m = { positions: t.positions, indices: t.indices };
      this.outlines.set(body, m);
    }
    return m;
  }

  /** Whether a mirror's new body touches or overlaps the body it was made from (upstream mirror_meets, at solidcraft
   *  b01cd951), which is when that body reaches the mirror plane: what lies on the plane stays where it is, and a body
   *  wholly to one side has its image on the other. False for a surface or a mesh, which cannot be joined; null when
   *  `body` is no mirror image. */
  meetsMirrorSource(body: Body): boolean | null {
    const made = this.mirrored.get(body);
    if (!made) return null;
    const { source, plane } = made;
    if (this.isSurface(source)) return false;
    const len = Math.hypot(...plane.normal);
    const n = plane.normal.map((x) => x / len) as unknown as Vec3;
    const level = n[0] * plane.origin[0] + n[1] * plane.origin[1] + n[2] * plane.origin[2];
    // How far the body reaches along the normal: read off its box when that is an axis, else off the body turned so that
    // the normal is Z.
    const axis = n.findIndex((x) => Math.abs(Math.abs(x) - 1) < 1e-12);
    let low: number, high: number;
    if (axis >= 0) {
      const { min, max } = this.measure(source).bbox;
      [low, high] = n[axis]! > 0 ? [min[axis]!, max[axis]!] : [-max[axis]!, -min[axis]!];
    } else {
      const k = Math.abs(n[0]) < 0.9 ? 1 / Math.hypot(n[1], n[2]) : 1 / Math.hypot(n[0], n[2]);
      const u: Vec3 = Math.abs(n[0]) < 0.9 ? [0, -n[2] * k, n[1] * k] : [n[2] * k, 0, -n[0] * k];
      const v: Vec3 = [n[1] * u[2] - n[2] * u[1], n[2] * u[0] - n[0] * u[2], n[0] * u[1] - n[1] * u[0]];
      const { min, max } = this.kernel.take({ op: "measure", body: this.kernel.take({ op: "transform", body: source, matrix: [...u, 0, ...v, 0, ...n, 0] }) }).bbox;
      [low, high] = [min[2], max[2]];
    }
    return low <= level + MIRROR_TOUCH && high >= level - MIRROR_TOUCH;
  }

  /** A point on a face of `body`, inside its outline; null when none is found. */
  pointOn(body: Body): Vec3 | null {
    for (let i = 0; i < 20; i++) {
      const at = this.reads.take({ op: "faceInside", body, face: i });
      if (at) return at;
    }
    return null;
  }

  measure(body: Body): Measures {
    let m = this.measures.get(body);
    if (!m) {
      m = this.kernel.take({ op: "measure", body });
      this.measures.set(body, m);
    }
    return m;
  }

  /** Entries are keyed by step and key together, so two steps with equal inputs never share an entry. */
  private memoGet(stepId: string, key: string): Memo | undefined {
    const k = `${stepId}\u0000${key}`;
    const m = this.memo.get(k);
    if (m) {
      m.gen = this.gen;
      this.memo.delete(k);
      this.memo.set(k, m); // the young end: eviction walks from the old end
    }
    return m;
  }

  private memoSet(stepId: string, key: string, m: Memo): void {
    // Made of what was left after a stop, it is no result of the step.
    if (limitsOf(this.kernel)?.stopped) return;
    const k = `${stepId}\u0000${key}`;
    this.memo.delete(k);
    this.memo.set(k, m);
  }

  /** Past `memoLimit`, drop the oldest entries the last replay did not use; a long path keeps all it needs. */
  private evictStale(): void {
    if (this.memo.size <= this.memoLimit) return;
    for (const [key, m] of this.memo) {
      if (this.memo.size <= this.memoLimit) break;
      if (m.gen < this.gen) this.memo.delete(key);
    }
  }

  /** `run`, whose replays are of another design than the open one (a copy with other parameter values), with the memo put
   *  back after it: theirs would push the open design's results out, and its next change would build them all again. So is
   *  where the assets are read (useAssets), which would hold on to the copy and every body in it. */
  aside<T>(run: () => T): T {
    const kept = new Map(this.memo), assetBytes = this.assetBytes;
    try {
      return run();
    } finally {
      this.memo = kept;
      this.assetBytes = assetBytes;
    }
  }

  /** What is kept beside `body` for as long as it is there, for heldBodies (held.ts): its placed copies, the tools made of
   *  its faces, and the body it is the mirror image of. */
  *keptBeside(body: Body): Iterable<unknown> {
    yield this.placedBodies.get(body);
    yield this.faceSets.get(body);
    yield this.mirrored.get(body);
  }

  /** For tests and diagnostics: how many entries the memo holds. */
  memoSize(): number {
    return this.memo.size;
  }
}

/** What holds a sketch: its constraints and what each is between, without the numbers they hold it to. */
function heldBy(m: SketchModel): string {
  return hash(m.constraints.flatMap(({ id, kind, driven }) => (driven ? [] : [[id, JSON.stringify(kind, (_, v: unknown) => (typeof v === "number" ? undefined : v))]])));
}

/** How near (mm) a body must come to a mirror plane to touch its image: twice the kernel's tolerance, as upstream. */
const MIRROR_TOUCH = 2e-7;
/** 3D constraints by id, each with the 3D curves it is on. */
function wireConflict(m: SketchModel, ids: readonly string[]): string {
  return ids.map((id) => {
    const c = wireConstraintsOf(m).find((x) => x.id === id);
    return c ? `${id} (${c.kind.type.replace("_", " ")} on ${[...new Set(wireConstraintWires(c.kind))].join(" and ")})` : id;
  }).join(", ");
}

/** Whether two readings of one reference give the sketch the same points and curves, in whatever order (1e-6 mm). */
function sameLinkGeom(a: readonly LinkGeom[] | Error | null, b: readonly LinkGeom[] | Error | null): boolean {
  const none = (x: readonly LinkGeom[] | Error | null) => x === null || x instanceof Error;
  if (none(a) || none(b)) return none(a) && none(b);
  return sameGeom(a as readonly LinkGeom[], b as readonly LinkGeom[]);
}

function sameGeom(a: readonly LinkGeom[], b: readonly LinkGeom[]): boolean {
  if (a.length !== b.length) return false;
  const near = (p: Vec2, q: Vec2) => Math.hypot(p[0] - q[0], p[1] - q[1]) <= 1e-6;
  const same = (x: LinkGeom, y: LinkGeom): boolean => {
    if (x.kind === "point") return y.kind === "point" && near(x.p, y.p);
    if (x.kind === "circle") return y.kind === "circle" && near(x.c, y.c) && Math.abs(x.r - y.r) <= 1e-6;
    if (x.kind === "line") return y.kind === "line" && ((near(x.a, y.a) && near(x.b, y.b)) || (near(x.a, y.b) && near(x.b, y.a)));
    if (x.kind === "arc") return y.kind === "arc" && near(x.c, y.c) && near(x.a, y.a) && near(x.b, y.b);
    return canonical(x) === canonical(y);
  };
  const left = [...b];
  return a.every((x, i) => {
    const at = left[i] && same(x, left[i]!) ? i : left.findIndex((y) => y !== undefined && same(x, y));
    if (at < 0) return false;
    delete left[at];
    return true;
  });
}

/** Per fold, what each sketch session's projections read (Replayer.sessionReads). */
const SESSION_READS = new WeakMap<Folded, Map<string, string[]>>();
/** Per fold, each owner's generated steps (ownedBy). */
const GENERATED = new WeakMap<Folded, ReturnType<typeof generatedBy>>();
/** Per fold, the bodies each step can hold, where that is known (bodiesHeldBy). */
const HELD_BODIES = new WeakMap<Folded, ReadonlyMap<string, ReadonlySet<string> | null>>();
/** The folds whose steps wait for a move that lists steps only where the wait is `certain` (waitKey). `left`, per step: the
 *  moves it does not wait for, with the makers of what it reads. */
const TOLD_WAITS = new WeakMap<Folded, { readonly certain: ReadonlySet<string>; readonly left: Map<string, readonly { readonly move: string; readonly reads: ReadonlySet<string> }[]> }>();
const waitKey = (step: string, move: string) => `${step}:${move}`;

/** Each step's session opener, worked out once per fold (one pass over the log): replay asks for every sketch step and
 *  again while steps wait for their producers. */
const OPENERS = new WeakMap<Folded, Map<string, FoldedStep>>();

/** The step that opened the session a sketch step belongs to: the last sketch.create or sketch.edit of its sketch before
 *  it in the log, retracted or not. */
export function sessionOpener(folded: Folded, step: FoldedStep): FoldedStep | undefined {
  let openers = OPENERS.get(folded);
  if (!openers) {
    openers = new Map();
    const last = new Map<string, FoldedStep>();
    for (const s of folded.steps) {
      const sketch = s.params["sketch"];
      if (typeof sketch === "string") {
        const opener = last.get(sketch);
        if (opener) openers.set(s.stepId, opener);
      }
      if (s.command === "sketch.create") last.set(s.stepId, s);
      if (s.command === "sketch.edit" && typeof sketch === "string") last.set(sketch, s);
    }
    OPENERS.set(folded, openers);
  }
  return openers.get(step.stepId);
}

/** One shape a step built under a body name (Ctx.bodyHistory): `body` null where the step removed the body. `by`: the
 *  step that logged the entry where that is not `step` (a move of the body to another component). */
interface BodyAt {
  readonly order: number;
  readonly body: Body | null;
  readonly step: string;
  readonly maker: string;
  readonly component: string;
  readonly by?: string;
}

/** Body `name` as it stood just before step `at` in the log: the last shape a step before it built (Ctx.bodyHistory). */
function bodyAt(ctx: Ctx, name: string, at: string): Body | undefined {
  // A body a boolean removed before `at` reads as none (its readers fall back to the shape their reference was built on).
  return bodyEntryAt(ctx, name, at)?.body ?? undefined;
}

/** The step that removed body `name` (made by `maker`) before `at`, or undefined while it stands there (or before it is
 *  built). */
function removedBefore(ctx: Ctx, name: string, maker: string, at: string): string | undefined {
  const e = bodyEntryAt(ctx, name, at);
  return e && e.body === null && e.maker === maker ? e.step : undefined;
}

/** bodyAt with the step that built the shape and the body's maker; `body` null where a step before `at` removed it,
 *  undefined where no step before `at` built it. */
function bodyEntryAt(ctx: Ctx, name: string, at: string): BodyAt | undefined {
  const order = ctx.order.get(at) ?? Infinity;
  // Replay may build a body's steps out of log order (a step waits for a session), so the latest by log order wins, and
  // of two at one place the one built later (built on the other).
  let best: BodyAt | undefined;
  for (const h of ctx.bodyHistory.get(name) ?? []) if (h.order < order && (!best || h.order >= best.order)) best = h;
  return best;
}

/** Why `step` cannot give its bodies the shapes in `outcome`; null when it can. Replay builds a later step first where this
 *  one waits for it (it names a face the later one made). Built on the body as it stood before that step, its result would
 *  take that step's change off the body while both report ok. A fillet or chamfer builds on the body as it is now. */
function overtaken(step: FoldedStep, ctx: Ctx, outcome: Outcome): string | null {
  if (EDGE_BLENDS.has(step.command) && !isFullRound(step.command, step.params)) return null;
  for (const c of outcome.changes) {
    const now = ctx.bodyHistory.get(c.name)?.at(-1), read = bodyEntryAt(ctx, c.name, step.stepId);
    if (!now || !read || now.maker !== c.maker || now.body === read.body) continue;
    return `step ${now.step} comes after this step but had to be built before it, and this step would undo its change to ${c.name}: use a face or an edge that a step before this one made`;
  }
  return null;
}

/** The kernel's face numbers' names: `faceRoles` of a topology whose names are whole. */
function rolesByIndex(t: Topology): string[] {
  const out: string[] = [];
  for (const f of t.faces) out[f.index] = f.role;
  return out;
}

/** The roles that `topology` names with `prefix`, a body's maker, before them, without it (StepResult.shelled). */
const rolesUnder = (prefix: string, topology: Topology): string[] => topology.faces.flatMap((f) => (f.role.startsWith(prefix) ? [f.role.slice(prefix.length)] : []));
/** The middle of a box. */
const middleOf = ({ min, max }: { readonly min: Vec3; readonly max: Vec3 }): Vec3 => scale(add(min, max), 0.5);

/** A path of one edge alone runs from its end of the lower x, then y, then z, whichever way the kernel draws it. */
function oneWay(curves: readonly PathCurve[]): readonly PathCurve[] {
  const [one, ...more] = curves;
  if (more.length || !one) return curves;
  const a = pieceStart(one.pieces[0]!), b = pieceEnd(one.pieces.at(-1)!), k = [0, 1, 2].find((i) => Math.abs(a[i]! - b[i]!) > 1e-6);
  return k === undefined || a[k]! < b[k]! ? curves : [{ ...one, pieces: [...one.pieces].reverse().map(reversePiece) }];
}

/** A pattern's copies without those that come to lie on the original, all the way round a closed path: joined to it or cut
 *  once more they would change nothing, or leave the kernel two solids in one place. */
function offOriginal(all: PatternSlot[]): { slots: PatternSlot[]; left: string | undefined } {
  const slots = all.filter((s) => !s.again), n = all.length - slots.length;
  return { slots, left: n === 0 ? undefined : n === 1 ? "the copies go all the way round the closed path, so the last one would lie on the original; it was left out" : `the copies go round the closed path more than once, so ${n} of them would lie on the original; they were left out` };
}
const warnedOf = (o: Outcome, more: string | undefined): Outcome => (more === undefined ? o : { ...o, warning: o.warning ? `${o.warning}; ${more}` : more });

/** Whether patternSlots found places, rather than what is wrong with the params. */
const isSlots = (x: PatternSlot[] | PatternProblem): x is PatternSlot[] => typeof x[0] !== "string";

/** Two directions that make a right-handed frame with the unit vector `z`. */
function frameAxes(z: Vec3): [Vec3, Vec3] {
  const by: Vec3 = Math.abs(z[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const x = unit(cross(by, z))!;
  return [x, cross(z, x)];
}

/** One body a step changed (Outcome.changes), built. */
type StepChange = { readonly name: string; readonly maker: string; readonly body: Body; readonly topology: Topology };

/** Two places nearer than this are one, whatever rounding left between them (mm). */
const LEVEL_MM = 1e-6;
/** Less than this (mm³) of a cut inside a copied boss is a touch, not material put back into the cut (upstream REFILL_MIN_VOLUME). */
const REFILL_MIN_VOLUME = 1e-6;
/** So many copies at the most are tried one after the other (withCopies). */
const MAX_ONE_BY_ONE = 100;

/** A face among others of its name: its centre, how far from it a point of the face lies (none of a ring's is near),
 *  which of the others lie in its holes, the names, without their numbers, of the faces it shares an edge with, and the
 *  directions of its surface (FaceAmong.axes). */
interface Mate {
  readonly center: Vec3;
  readonly area: number;
  readonly reach: number;
  readonly round: readonly number[];
  readonly beside: ReadonlySet<string>;
  readonly axes: readonly [Vec3, Vec3];
}

/** A step that numbered a face among others of its name: its id, the faces, which of them it is, and whether the step is a
 *  copy whose names come from a body that is not known. */
interface Numbered {
  readonly step: string;
  readonly faces: readonly Mate[];
  readonly at: number;
  readonly carried: boolean;
}

/** How much better than any other face the one meant has to fit: with two faces, a turn of the one seen from the other by
 *  less than 53 degrees. */
const CLEARLY = 0.5;

/** How face `at` lies among the others: the mean of the unit vectors from it to each of them. It says how many lie on which
 *  side, whatever the distances, so of faces in a row each has its own. A face round another (a ring and the disc in it) has
 *  its centre beside the other's on whichever side: a fourth number counts those round it against those in it, and of
 *  faces with one centre those further out against those further in. */
function lies({ faces }: Numbered, at: number): readonly number[] {
  const me = faces[at]!, sum = [0, 0, 0, 0];
  faces.forEach((f, k) => {
    if (k === at) return;
    const long = dist3(f.center, me.center), out = f.reach - me.reach;
    const round = Number(f.round.includes(at)) - Number(me.round.includes(k));
    if (round) sum[3]! += round;
    else if (long > LEVEL_MM) f.center.forEach((c, i) => (sum[i]! += (c - me.center[i]!) / long));
    else if (Math.abs(out) > LEVEL_MM) sum[3]! += Math.sign(out);
  });
  return sum.map((x) => Math.round((x / (faces.length - 1)) * 1e5) / 1e5 || 0);
}

/** How many names of the faces beside a face are recorded: enough to tell it apart, whatever the number of holes in it. */
const BESIDE_KEPT = 24;

/** What tells face `at` from the others by the faces beside it (PickedPlace). */
function besides({ faces, at }: Numbered): Pick<PickedPlace, "by" | "not" | "size"> {
  const me = faces[at]!.beside, others = faces.filter((_, k) => k !== at);
  const by = [...me].filter((x) => others.some((f) => !f.beside.has(x))), not = [...new Set(others.flatMap((f) => [...f.beside]))].filter((x) => !me.has(x));
  return { by: by.sort().slice(0, BESIDE_KEPT), not: not.sort().slice(0, BESIDE_KEPT), size: by.length || not.length ? 0 : larger(faces, at) };
}

/** How much larger one of two faces is before that tells them apart. */
const CLEARLY_LARGER = 1.05;
/** How many of the others are clearly smaller than face `at`, less how many are larger. */
const larger = (faces: readonly Mate[], at: number) => faces.reduce((n, f) => n + Number(faces[at]!.area > CLEARLY_LARGER * f.area) - Number(f.area > CLEARLY_LARGER * faces[at]!.area), 0);

/** How near the fourth numbers of `lies` are for two faces that lie alike in and round the others. */
const LIKE = 1e-3;
/** The cosine of how far a surface may be turned for the directions between its faces to be told by: 25 degrees. */
const UNTURNED = 0.9;

/** The least of `off`, where it is clearly less than every other; else null. */
function least(off: readonly number[], clearly: number): number | null {
  const best = off.indexOf(Math.min(...off));
  return off.every((x, k) => k === best || off[best]! < clearly * x) ? best : null;
}

/** Which of the faces is the one picked (PickedPlace), whichever comes first by a coordinate: the one that lies among the
 *  others as it did, and beside the same faces. Null when there are more or fewer, or when a face that told it apart is no
 *  longer beside it, or one that told the others apart is: a strip cut in two has one wall at each piece, with one strip of
 *  a plate gone and another there the one picked lies on the other side of its fellow, and turned about, a slot has its
 *  other wall beside it. Null too when the small one of two
 *  would be the large one now, and nothing else tells them apart: a groove moved across a ball. Where only the way it lies
 *  tells it from another, as the halves of a ball with a groove round its middle or the inner ones of a row, null too when
 *  its surface is turned. */
function placeOf({ of, way, by, not, size, axes }: PickedPlace, numbered: Numbered): number | null {
  const { faces } = numbered;
  if (of !== faces.length) return null;
  const ways = faces.map((_, at) => lies(numbered, at)), lying = least(ways.map((w) => Math.hypot(...w.map((x, i) => x - way[i]!))), CLEARLY);
  const changed = faces.map(({ beside }) => by.filter((x) => !beside.has(x)).length + not.filter((x) => beside.has(x)).length), beside = least(changed, 1);
  const at = lying ?? beside;
  if (at === null || changed[at]) return null;
  if (size * larger(faces, at) < 0) return null;
  const like = (k: number) => !changed[k] && Math.abs(ways[k]![3]! - way[3]!) < LIKE && (by.length > 0 || not.length > 0 || Math.sign(larger(faces, k)) === Math.sign(size));
  const told = faces.every((_, k) => like(k) === (k === at));
  return told || faces[at]!.axes.every((a, i) => a.reduce((sum, c, d) => sum + c * axes[i]![d]!, 0) > UNTURNED || (!Math.hypot(...a) && !Math.hypot(...axes[i]!))) ? at : null;
}

/** The part of step `step` that is on the body `maker` made, as the step left it. */
const partOn = (state: ReplayState, step: string, maker: string): StepPart | undefined => state.parts.get(step)?.find((x) => x.maker === maker);

/** A face's name without the numbers after it (`side#2` is one of the `side`s). */
const rootRole = (role: string) => role.replace(/(#\d+)+$/u, "");

/** The faces of a topology by name without its numbers, and by name: read again and again on the way back through a body's
 *  steps, whose topologies are kept. */
const roots = new WeakMap<Topology, ReadonlyMap<string, readonly FaceInfo[]>>(), names = new WeakMap<Topology, ReadonlySet<string>>();
function rootsOf(t: Topology): ReadonlyMap<string, readonly FaceInfo[]> {
  const known = roots.get(t);
  if (known) return known;
  const out = new Map<string, FaceInfo[]>();
  for (const f of t.faces) {
    const root = rootRole(f.role), of = out.get(root);
    if (of) of.push(f);
    else out.set(root, [f]);
  }
  roots.set(t, out);
  return out;
}
function namesOf(t: Topology): ReadonlySet<string> {
  const known = names.get(t) ?? new Set(t.faces.map((f) => f.role));
  names.set(t, known);
  return known;
}

/** The face that `role`, on the body of `maker` as step `at` of the path left it, was before that step: the step that last
 *  built the body it was on, that body's maker and its name there. Null where the step made the face. */
function earlierFace(state: ReplayState, at: number, maker: string, role: string): { readonly at: number; readonly maker: string; readonly role: string } | null {
  const step = state.steps[at]!.stepId, source = makerStep(maker) === step ? state.copied.get(maker) : undefined;
  // What the step numbered had another name before it, whether or not a face then had the name it has now. A piece a fillet
  // named after its neighbours (`bottom@side:l2+side:l3`) has one too, but counts as the fillet's own face here: the picks
  // that saved requirements hold (PickedPlaces) were recorded so.
  const part = partOn(state, step, maker), before = (part && rootsOf(part.topology).get(rootRole(role)))?.find((f) => f.role === role)?.of;
  const had = before !== undefined && rootRole(before) === rootRole(role) ? before : role;
  /** The face on the body of `m` as it stood last: by its name, or as the piece of a face that this step cut. */
  const on = (m: string, name: string) => {
    // A mirrored component's body follows its source, whose steps can come after it. A split's piece was the source until
    // the split, which left the rest of it.
    const of = m === source ? state.steps[at]!.command : null;
    for (let i = of === "component.mirror.body" ? state.steps.length - 1 : of === "solid.split_piece" ? (state.splitOf.get(step) ?? at) - 1 : at - 1; i >= 0; i--) {
      const part = i === at ? undefined : partOn(state, state.steps[i]!.stepId, m);
      if (!part) continue;
      const have = namesOf(part.topology), whole = name.replace(/#\d+$/u, "");
      return have.has(name) ? { at: i, maker: m, role: name } : have.has(whole) ? { at: i, maker: m, role: whole } : null;
    }
    return null;
  };
  // A boolean puts a body's maker before the names of its faces, and a copy or a mirror image its own step before those.
  const lead = (name: string) => { const id = name.slice(0, Math.max(0, name.indexOf(":"))); return id !== "" && state.parts.has(makerStep(id)) ? id : null; };
  const find = (name: string): ReturnType<typeof on> => {
    const own = on(maker, name) ?? (source !== undefined ? on(source, name) : null), id = lead(name);
    if (own || id === null) return own;
    const rest = name.slice(id.length + 1);
    if (makerStep(id) === step) {
      if (lead(rest) !== null) return find(rest);
      // A pattern's copies hold their own place before every name, one that was joined to its original too.
      const copied = id === step ? undefined : state.copied.get(id);
      return copied === undefined ? null : on(copied, rest);
    }
    return on(id, name) ?? on(id, rest);
  };
  return find(had);
}

/** One body a step changed, with its part of the step's topology: the step numbers the faces, edges and corners of every
 *  body it changed in one sequence, the primary body's first (so a step that changed one body keeps that body's own
 *  numbers). `faceOffset` takes a face's number back to the body's own (the kernel's face index). */
export interface StepPart {
  readonly body: Body;
  readonly name: string;
  readonly maker: string;
  readonly topology: Topology;
  readonly faceOffset: number;
  /** How many in-place moves of the body (Ctx.motions) this part already stands after. */
  readonly moves: number;
}

/** The topology a step's references name, and each body's part of it (StepPart), from the bodies it changed in order. */
const hasEdge = (parts: readonly StepPart[], ref: EntityRef): boolean => parts.some((x) => x.topology.edges.some((e) => (ref.role !== undefined ? e.role === ref.role : e.index === ref.index)));

function stepParts(changes: readonly StepChange[], moves: (maker: string) => number): { topology: Topology; parts: StepPart[] } {
  if (changes.length === 1) {
    const c = changes[0]!;
    return { topology: c.topology, parts: [{ body: c.body, name: c.name, maker: c.maker, topology: c.topology, faceOffset: 0, moves: moves(c.maker) }] };
  }
  let f = 0, e = 0, v = 0;
  const parts: StepPart[] = [];
  const withVertices = changes.some((c) => c.topology.vertices !== undefined);
  for (const c of changes) {
    const topology: Topology = {
      faces: c.topology.faces.map((x) => ({ ...x, index: x.index + f })),
      edges: c.topology.edges.map((x) => ({ ...x, index: x.index + e })),
      ...(withVertices ? { vertices: (c.topology.vertices ?? []).map((x) => ({ ...x, index: x.index + v })) } : {}),
    };
    parts.push({ body: c.body, name: c.name, maker: c.maker, topology, faceOffset: f, moves: moves(c.maker) });
    f += c.topology.faces.length;
    e += c.topology.edges.length;
    v += c.topology.vertices?.length ?? 0;
  }
  return { topology: joinedTopology(parts), parts };
}

/** The topology of a step that changed several bodies: each part's faces, edges and corners, in the parts' order. */
function joinedTopology(parts: readonly Pick<StepPart, "topology">[]): Topology {
  if (parts.length === 1) return parts[0]!.topology;
  return { faces: parts.flatMap((p) => p.topology.faces), edges: parts.flatMap((p) => p.topology.edges), ...(parts.some((p) => p.topology.vertices !== undefined) ? { vertices: parts.flatMap((p) => p.topology.vertices ?? []) } : {}) };
}

/** The body of a step a reference names: the one whose part holds the face, edge or corner (its role or number), else the
 *  primary body (whose items a conflict then lists). */
export function partOf(p: { readonly parts: readonly StepPart[] }, kind: "faces" | "edges" | "vertices", ref: { readonly role?: string; readonly index?: number }): StepPart {
  const holds = (x: StepPart) => (x.topology[kind] ?? []).some((i) => (ref.role !== undefined ? i.role === ref.role : i.index === ref.index));
  return p.parts.find(holds) ?? p.parts[0]!;
}

/** An outcome reused under the names its bodies have now: `from[i]` was `to[i]` (the same maker, renamed). */
function renamedOutcome(o: Outcome, from: readonly string[], to: readonly string[]): Outcome {
  const map = new Map<string, string>();
  from.forEach((n, i) => {
    if (to[i] !== undefined && to[i] !== n) map.set(n, to[i]!);
  });
  if (!map.size) return o;
  const r = (n: string) => map.get(n) ?? n;
  // Every warning and refusal names its bodies in backticks.
  const text = (s: string) => s.replace(/`([^`]*)`/g, (_m, n: string) => `\`${r(n)}\``);
  return {
    changes: o.changes.map((c) => ({ ...c, name: r(c.name) })),
    ...(o.primary !== undefined ? { primary: r(o.primary) } : {}),
    ...(o.warning !== undefined ? { warning: text(o.warning) } : {}),
    ...(o.landRefusal !== undefined ? { landRefusal: text(o.landRefusal) } : {}),
    ...(o.threads ? { threads: o.threads.map((t) => ({ ...t, body: r(t.body) })) } : {}),
    ...(o.absorbed ? { absorbed: o.absorbed } : {}),
    ...(o.radiusApplied !== undefined ? { radiusApplied: o.radiusApplied } : {}),
    ...(o.repaired ? { repaired: o.repaired } : {}),
    ...(o.paint ? { paint: o.paint } : {}),
    ...(o.split ? { split: o.split } : {}),
    ...(o.applied ? { applied: o.applied } : {}),
  };
}

/** Has step `stepId` do `apply` to the materials at its place in the log, whenever it is built. */
function materialsAt(ctx: Ctx, stepId: string, apply: (t: MaterialTable) => void): void {
  ctx.materialChanges.push({ at: ctx.order.get(stepId) ?? 0, apply });
}

/** Puts `made`, by the step that made each, in the order of those steps. */
function inLogOrder<T>(made: Map<string, T>, order: ReadonlyMap<string, number>): void {
  const sorted = [...made].sort(([a], [b]) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
  made.clear();
  for (const [id, x] of sorted) made.set(id, x);
}

/** Whether `s` builds, changes, moves or removes bodies. */
function changesBodies(s: FoldedStep): boolean {
  return BODY_STEPS.has(s.command) || BODY_MAKERS.has(s.command) || SURFACE_TOOLS.has(s.command) || EDGE_BLENDS.has(s.command) || s.command === "solid.combine" || s.command === "solid.remove" || s.command === "solid.emboss" || s.command === "solid.engrave" || s.command === "solid.hole" || s.command === "solid.thread" || s.command === "solid.shell" || s.command === "solid.split_body" || s.command === "mesh.convert" || MOTION_COMMANDS.has(s.command) || SOLID_PATTERNS.has(s.command) || s.command === "component.move_bodies" || s.command === "component.move_features" || s.command === "component.delete";
}

/** Whether `s` changes the bodies or where they are placed (a join reads how often a target's component is placed), so that
 *  a later step that reads bodies waits for it. Not a mirrored component's bodies: those wait for every step of the
 *  component they mirror, also the later ones, and would take the steps between out of order. */
const changesModel = (s: FoldedStep): boolean => changesBodies(s) || s.command === "occurrence.copy";

/** The bill of materials type a placing step gives its placement. */
const bomTypeIn = (p: Readonly<Record<string, unknown>>) => {
  const bomType = placedBomType(p);
  return bomType ? { bomType } : {};
};

/** Whether `step` moves sketches, planes, axes and points to another component, or takes them away with theirs. */
const regroups = (step: FoldedStep): boolean => step.command === "component.move_features" || step.command === "component.delete";

/** Whether `s`, logged before `step` and still waiting, holds up `step`, which reads or changes bodies: it changes the bodies,
 *  or it reads which component a sketch, plane, axis or point is in, which `step` changes. A body keeps the components it
 *  was in (bodyHistory), those do not: only the one they are in now is known. */
const holdsUp = (s: FoldedStep, step: FoldedStep): boolean => changesModel(s) || (regroups(step) && readsGroups(s));
const readsGroups = (s: FoldedStep): boolean => isConstructCommand(s.command) || s.command === "sketch.create" || s.command === "sketch.edit";

/** The steps before `step` in the log that build or change bodies: a boolean reads the bodies as they stand at its place. */
function bodyStepsBefore(step: FoldedStep, folded: Folded): string[] {
  const out: string[] = [];
  for (const s of folded.steps) {
    if (s === step) break;
    if (changesBodies(s)) out.push(s.stepId);
  }
  return out;
}

/** Whether `s` modifies or consumes existing bodies (as opposed to creating a fresh independent body). */
function isBodyModifier(s: FoldedStep): boolean {
  if (BODY_STEPS.has(s.command)) return !bodyStepMakes(s.command, s.params) || s.params["remove_tools"] === true;
  if (EDGE_BLENDS.has(s.command) || s.command === "solid.combine" || s.command === "solid.remove" || s.command === "solid.emboss" || s.command === "solid.engrave" || s.command === "solid.hole" || s.command === "solid.thread" || s.command === "solid.shell" || s.command === "solid.split_body" || SURFACE_MODIFIERS.has(s.command) || changesInPlace(s.command, s.params)) return true;
  // A pattern that joins its copies changes the bodies they are of, one of faces the body they are on, one of features what they do.
  if (SOLID_PATTERNS.has(s.command)) return s.params["join"] === true || s.params["bodies"] === undefined;
  // A blend stitched onto its two bodies takes them in.
  if (s.command === "surface.blend") return s.params["stitch"] === true;
  // A surface fillet or chamfer cuts its surfaces back unless it makes the round alone.
  if (s.command === "surface.fillet" || s.command === "surface.chamfer") return s.params["trim"] !== "none";
  if (s.command === "solid.revolve" || s.command === "solid.loft") return s.params["operation"] !== undefined && s.params["operation"] !== "new";
  if (s.command === "solid.extrude" || s.command === "solid.pipe" || s.command === "solid.sweep" || s.command === "solid.coil" || WALL_COMMANDS.has(s.command) || PRIMITIVES.has(s.command) || s.command === "surface.thicken") {
    return (s.params["operation"] !== undefined && s.params["operation"] !== "new") || throughAll(s.params) || s.params["through_all2"] === true;
  }
  return false;
}

/** Whether `s` has a resolution rebinding any of its references to a step at or after `limitIdx` (avoiding cyclic waits). */
function hasRebindAfter(s: FoldedStep, folded: Folded, stepOrder: ReadonlyMap<string, number>, limitIdx: number): boolean {
  for (const [key, res] of folded.resolutions) {
    if (!key.startsWith(`${s.stepId}:`) || !("rebind" in res)) continue;
    const idx = stepOrder.get(res.rebind.step);
    if (idx !== undefined && idx >= limitIdx) return true;
  }
  return false;
}

/** Earlier `component.delete` steps before `step` that deleted a body sharing `step.params.name` (for reused body names). */
function deletesForName(step: FoldedStep, folded: Folded): string[] {
  const name = step.params["name"];
  if (typeof name !== "string") return [];
  const out: string[] = [];
  let sawName = false;
  for (const s of folded.steps) {
    if (s === step) break;
    if (BODY_MAKERS.has(s.command) && s.params["name"] === name && !folded.retracted.has(s.stepId)) sawName = true;
    else if (s.command === "component.delete" && sawName) out.push(s.stepId);
  }
  return out;
}

/** Earlier `component.move_bodies`, `component.move_features` and in-place `solid.move` steps before `step` that move any
 *  of `refSteps` (or their underlying body makers). Scoped so unrelated sketch edits and resolution rebinds never cycle. */
function movesAffecting(step: FoldedStep, folded: Folded, refSteps: readonly string[]): string[] {
  if (!refSteps.length) return [];
  const byId = new Map(folded.steps.map((s) => [s.stepId, s]));
  const closure = stepsBehind(folded, byId, refSteps);
  // The body the step recorded is read where the step it names no longer changes it (Replayer.boundBody). Only for moves
  // that list steps: a move by name keeps its place before the step without this (replayPass heldBy).
  const maker = step.decided?.["maker"];
  const reads = typeof maker === "string" ? new Set([...closure, maker]) : closure;
  let may: Map<string, ReadonlySet<string> | null> | undefined;
  const out: string[] = [];
  for (const s of folded.steps) {
    if (s === step) break;
    if (s.command === "component.move_bodies" || (s.command === "solid.move" && changesInPlace(s.command, s.params))) {
      if (featureIds(s.command, s.params)) {
        // Which bodies it takes is known once the steps it lists have run; which it may take, before. Where either side
        // can't be told, it is waited for.
        may ??= new Map(HELD_BODIES.get(folded));
        const moved = bodiesHeldBy(s.stepId, folded, byId, may);
        const read = moved && unionOf(refSteps.map((id) => bodiesHeldBy(id, folded, byId, may!)));
        if (moved && read && ![...moved].some((m) => reads.has(makerStep(m)) || read.has(m))) continue;
        const told = TOLD_WAITS.get(folded);
        if (told && !told.certain.has(waitKey(step.stepId, s.stepId))) told.left.set(step.stepId, [...(told.left.get(step.stepId) ?? []).filter((x) => x.move !== s.stepId), { move: s.stepId, reads }]);
        else out.push(s.stepId);
        continue;
      }
      const makers = Array.isArray(s.decided?.["bodies"]) ? (s.decided["bodies"] as unknown[]).filter((x): x is string => typeof x === "string") : null;
      if (!makers || makers.some((m) => closure.has(makerStep(m)))) out.push(s.stepId);
    } else if (s.command === "component.move_features") {
      const feats = Array.isArray(s.params["features"]) ? (s.params["features"] as unknown[]).filter((x): x is string => typeof x === "string") : [];
      if (feats.some((f) => closure.has(f))) out.push(s.stepId);
    }
  }
  // An answer of null may be one of a step met again on the way, so only the others hold for every step that asks.
  if (may) HELD_BODIES.set(folded, new Map([...may].filter(([, held]) => held !== null)));
  return out;
}

/** The sets as one, or null where one of them is null. */
function unionOf(sets: readonly (ReadonlySet<string> | null)[]): ReadonlySet<string> | null {
  const out = new Set<string>();
  for (const set of sets) {
    if (!set) return null;
    for (const x of set) out.add(x);
  }
  return out;
}

/** The makers of the bodies step `id` can have made or changed (withFeatureBodies takes some of them), by what its entry
 *  says alone: none for a sketch or a plane, and null where it does not say, as for a cut of every body it meets. `known`
 *  holds the answers so far. */
function bodiesHeldBy(id: string, folded: Folded, byId: ReadonlyMap<string, FoldedStep>, known: Map<string, ReadonlySet<string> | null>): ReadonlySet<string> | null {
  const had = known.get(id);
  if (had !== undefined) return had;
  // A step met again on the way (a rebind to a later one) can't be told.
  known.set(id, null);
  const s = byId.get(id);
  const names = (v: unknown): ReadonlySet<string> | null => (Array.isArray(v) && v.every((x) => typeof x === "string") ? new Set(v as string[]) : null);
  const of = (ids: readonly string[]) => unionOf(ids.map((x) => bodiesHeldBy(x, folded, byId, known)));
  const held = (): ReadonlySet<string> | null => {
    if (!s) return new Set();
    const { command, params: p, decided } = s;
    const owned = ownedBy(folded, id);
    // The body it cut, and each further piece, a step of its own.
    if (command === "solid.split_body") return typeof decided?.["body"] === "string" ? new Set([decided["body"], ...owned]) : null;
    if (command === "solid.split_piece") return new Set([id]);
    if (BODY_STEPS.has(command)) {
      if (bodyStepMakes(command, p)) return new Set(bodyStepMade(id, command, p));
      if (BODY_STEPS.get(command)!.makes) return names(decided?.["targets"]);
      const named = bodyStepBodies(command, p).length;
      return bodyStepMakers(s).length < named ? null : unionOf([new Set(bodyStepMakers(s)), of(bodyStepRefs(command, p).map(({ ref }) => resolvedStep(s, folded, ref)))]);
    }
    if (owned.length) return of(owned);
    // A sketch, a plane, the components an import makes for its parts, or an extension step that generated none.
    if (!canHaveBodies(command) || command.includes("/")) return new Set();
    const listed = featureIds(command, p);
    // The bodies its entry records under `key`, and those of the steps it lists.
    const taken = (key: string) => (listed ? unionOf([names(decided?.[key] ?? []), of(listed)]) : names(decided?.[key]));
    if (MOTION_COMMANDS.has(command)) return changesInPlace(command, p) ? taken("bodies") : new Set([id]);
    if (command === "solid.combine") return typeof decided?.["target"] === "string" ? new Set([decided["target"]]) : null;
    if (EDGE_BLENDS.has(command)) {
      const refs = parseFilletEdges(p["edges"])?.refs;
      return refs ? of(refs.map((ref) => resolvedStep(s, folded, ref))) : null;
    }
    // An offset, a patch or another surface tool that leaves what it reads alone.
    if (SURFACE_TOOLS.has(command) && !isBodyModifier(s)) return new Set([id]);
    if (SURFACE_TOOLS.has(command) || command === "solid.shell" || command === "solid.thread") {
      // One it makes, one it names (told only where it recorded each) or one whose face or edge it names.
      const untold = (Array.isArray(p["bodies"]) && !Array.isArray(decided?.["bodies"])) || ["body", "with", "a", "b", "target"].some((k) => p[k] !== undefined && typeof decided?.[k] !== "string") || ["tool", "up_to"].some((k) => p[k] !== undefined && !parseFaceRef(p[k]) && typeof decided?.[k] !== "string");
      return untold ? null : unionOf([new Set([id, ...surfaceToolMakers(s)]), of(listed ?? []), of(surfaceRefList(s).map(({ ref }) => resolvedStep(s, folded, ref)))]);
    }
    if (command === "solid.hole" || command === "solid.engrave") return taken("targets");
    if (command === "component.mirror.body" || IMPORT_COMMANDS.has(command) || command === "surface.extrude" || command === "surface.revolve" || command === "surface.sweep" || command === "surface.loft") return new Set([id]);
    if (FEATURE_SELECTIONS[command]?.bodies === "targets" || PRIMITIVES.has(command)) return command !== "solid.emboss" && (p["operation"] === undefined || p["operation"] === "new") ? new Set([id]) : taken("targets");
    return null;
  };
  const answer = held();
  known.set(id, answer);
  return answer;
}

/** The steps `owner` generated, or the further pieces of the split `owner`. */
function ownedBy(folded: Folded, owner: string): string[] {
  let all = GENERATED.get(folded);
  if (!all) GENERATED.set(folded, (all = generatedBy(folded.steps)));
  return (all.get(owner) ?? []).map((s) => s.stepId);
}

/** `ids` and the steps whose bodies or geometry they build on, after resolutions. */
function stepsBehind(folded: Folded, byId: ReadonlyMap<string, FoldedStep>, ids: readonly string[]): Set<string> {
  const closure = new Set<string>();
  const queue = [...ids];
  while (queue.length) {
    const id = makerStep(queue.pop()!);
    if (closure.has(id)) continue;
    closure.add(id);
    const s = byId.get(id);
    if (!s) continue;
    if (EDGE_BLENDS.has(s.command) && !isFullRound(s.command, s.params)) {
      for (const r of parseFilletEdges(s.params["edges"])?.refs ?? []) {
        const res = folded.resolutions.get(conflictKey(s.stepId, r));
        queue.push(res && "rebind" in res ? res.rebind.step : r.step);
      }
    } else if (s.command === "surface.thicken") {
      const bound = thickenBinding(s) ?? thickenMaker(s, folded);
      if (bound) queue.push(bound);
    } else if (s.command === "solid.combine") {
      const t = s.decided?.["target"];
      if (typeof t === "string") queue.push(t);
    } else if (MOTION_COMMANDS.has(s.command) || SOLID_PATTERNS.has(s.command)) {
      if (Array.isArray(s.decided?.["bodies"])) for (const t of s.decided["bodies"] as unknown[]) if (typeof t === "string") queue.push(t);
      for (const { ref } of surfaceRefList(s)) queue.push(resolvedStep(s, folded, ref));
      if (SOLID_PATTERNS.has(s.command)) queue.push(...(patternFeatures(s.params) ?? []));
    } else if (namesFaces(s.command, s.params)) {
      for (const t of surfaceToolMakers(s)) queue.push(t);
      for (const { ref: r } of surfaceRefList(s)) {
        const res = folded.resolutions.get(conflictKey(s.stepId, r));
        queue.push(res && "rebind" in res ? res.rebind.step : r.step);
      }
    } else if ((s.command === "solid.extrude" || s.command === "solid.emboss" || s.command === "solid.engrave" || s.command === "solid.hole" || s.command === "solid.pipe" || s.command === "solid.sweep" || s.command === "solid.coil" || PRIMITIVES.has(s.command) || s.command === "solid.revolve" || s.command === "solid.loft") && Array.isArray(s.decided?.["targets"])) {
      for (const t of s.decided["targets"] as unknown[]) if (typeof t === "string") queue.push(t);
    }
    if (REVOLVES.has(s.command)) {
      for (const { ref: r } of revolveRefList(s.params)) {
        const res = folded.resolutions.get(conflictKey(s.stepId, r));
        queue.push(res && "rebind" in res ? res.rebind.step : r.step);
      }
    }
    if (BODY_STEPS.has(s.command)) queue.push(...bodyStepMakers(s), ...bodyStepRefs(s.command, s.params).map(({ ref }) => resolvedStep(s, folded, ref)));
    const datum = bodyDatum(s.command, s.params);
    if (datum) queue.push(resolvedStep(s, folded, datum.ref));
    if (isConstructCommand(s.command)) queue.push(...constructRefList(s.params).map(({ ref }) => resolvedStep(s, folded, ref)));
    if (s.command === "solid.split_body") queue.push(...splitMakers(s), ...splitRefList(s.params).map(({ ref }) => resolvedStep(s, folded, ref)));
    if (s.command === "solid.split_piece" && typeof s.params["split"] === "string") queue.push(s.params["split"]);
    // Every body of the steps it lists, and of the steps those generated. A combine's tools are not behind what it makes,
    // as those it names are not: a kept one goes on by itself.
    const listed = s.command === "solid.combine" ? null : featureIds(s.command, s.params);
    if (listed) queue.push(...listed, ...listed.flatMap((x) => ownedBy(folded, x)));
  }
  return closure;
}

/**
 * The components that suppressed steps before `before` make inside the components `within`, at every level: `gone`, and
 * `placed`, those of them with a placement outside, which stay as one that is built does (keptByOutsidePlacements).
 */
function suppressedWithin(folded: Folded, within: ReadonlySet<string>, componentOf: (s: FoldedStep) => string, before: FoldedStep): { readonly gone: Set<string>; readonly placed: Set<string> } {
  const gone = new Set<string>(), placed = new Set<string>();
  const steps = folded.suppressed ? folded.steps.slice(0, folded.steps.indexOf(before)).filter((s) => !folded.retracted.has(s.stepId) || folded.suppressed!.has(s.stepId)) : [];
  const parentOf = (s: FoldedStep) => (typeof s.params["parent"] === "string" ? s.params["parent"] : componentOf(s));
  const made = steps.filter((s) => s.command === "component.create" && folded.suppressed!.has(s.stepId));
  const copies = steps.filter((s) => s.command === "occurrence.copy"), moves = steps.filter((s) => s.command === "occurrence.reparent");
  const outside = (c: string): boolean => {
    const own = copies.filter((s) => s.params["component"] === c), ids = new Set([c, ...own.map((s) => s.stepId)]);
    return [...own, ...moves.filter((s) => ids.has(String(s.params["occurrence"])))].some((s) => !within.has(parentOf(s)) && !gone.has(parentOf(s)));
  };
  while (made.length) {
    gone.clear();
    for (let size = -1; size !== gone.size; ) {
      size = gone.size;
      for (const s of made) if (!placed.has(s.stepId) && (within.has(parentOf(s)) || gone.has(parentOf(s)))) gone.add(s.stepId);
    }
    const more = [...gone].filter(outside);
    if (!more.length) break;
    for (const c of more) placed.add(c);
  }
  return { gone, placed };
}

/** The step a reference of `step` names, after the step's resolution. */
export function resolvedStep(step: FoldedStep, folded: Folded, ref: EntityRef): string {
  const res = folded.resolutions.get(conflictKey(step.stepId, ref));
  return res && "rebind" in res ? res.rebind.step : ref.step;
}

/** Effective component of `stepId` after any non-retracted `component.move_bodies` / `component.move_features` in log order. */
function effectiveStepComponent(folded: Folded, stepId: string): { component: string; moveSteps: string[] } {
  const maker = stepId, moveSteps: string[] = [];
  stepId = makerStep(maker);
  const own = folded.steps.find((s) => s.stepId === stepId);
  let comp = own?.component ?? ROOT_COMPONENT;
  if (own && maker !== stepId) {
    // A pattern's copy is made in the component of the body it is of.
    const source = patternSource(own, maker);
    if (source !== undefined) {
      const from = effectiveStepComponent({ ...folded, steps: folded.steps.slice(0, folded.steps.indexOf(own)) }, source);
      comp = from.component;
      moveSteps.push(...from.moveSteps);
    }
  }
  for (const s of folded.steps) {
    if (folded.retracted.has(s.stepId)) continue;
    if (s.command === "component.move_bodies") {
      const makers = Array.isArray(s.decided?.["bodies"]) ? s.decided["bodies"] : [];
      if (makers.includes(maker)) {
        comp = typeof s.params["component"] === "string" ? s.params["component"] : (s.component ?? ROOT_COMPONENT);
        moveSteps.push(s.stepId);
      }
    } else if (s.command === "component.move_features") {
      const feats = Array.isArray(s.params["features"]) ? s.params["features"] : [];
      if (feats.includes(stepId)) {
        comp = typeof s.params["component"] === "string" ? s.params["component"] : (s.component ?? ROOT_COMPONENT);
        moveSteps.push(s.stepId);
      }
    }
  }
  return { component: comp, moveSteps };
}

/** The components body `maker` can have stood in: its step's, and each that a step moved it to. */
function placesOf(folded: Folded, maker: string): string[] {
  const id = makerStep(maker), out = [folded.steps.find((s) => s.stepId === id)?.component ?? ROOT_COMPONENT, effectiveStepComponent(folded, maker).component];
  for (const s of folded.steps) {
    const moved = s.command === "component.move_bodies" ? s.decided?.["bodies"] : s.command === "component.move_features" ? s.params["features"] : null;
    if (Array.isArray(moved) && !folded.retracted.has(s.stepId) && moved.some((m) => m === maker || m === id)) out.push(typeof s.params["component"] === "string" ? s.params["component"] : (s.component ?? ROOT_COMPONENT));
  }
  return out;
}

/**
 * The owner steps (an import's file.insert_step, an extension step) whose every live generated step lies in a deleted
 * tree (`inside`): a component delete takes such an owner along with what it generated, or keeps it with all of it
 * (usedFromOutside), so an import never stays half deleted.
 */
export function ownersWithin(folded: Folded, inside: (s: FoldedStep) => boolean, before: FoldedStep): Set<string> {
  const all = new Map<string, boolean>();
  for (const s of folded.steps) {
    if (s === before) break;
    if (s.owner === undefined || folded.retracted.has(s.stepId)) continue;
    all.set(s.owner, (all.get(s.owner) ?? true) && inside(s));
  }
  return new Set([...all].filter(([, within]) => within).map(([owner]) => owner));
}

/**
 * What a component delete keeps (decision 63 of docs/plans/2026-11-18-extensions-mesh-assemblies.md, reference counting):
 * the steps of the deleted tree (`gone`: its components, and steps in them or creating them) that a live step outside it
 * before the delete uses, and what those steps use in turn. A step outside uses what it names (namedReads: a sketch, a face,
 * edge, corner or body by its step, a body by its maker, after resolutions), each named body as it stood when the step ran
 * (every step of its history before it), and every body whose history it is part of (a write on another component's body,
 * a consumed tool, a moved body). A body that outlives the delete outside the tree keeps its history. A kept step keeps
 * its sketch's earlier steps, its owner and every step that owner generated (`owners`: the owners whose generated steps
 * all lie in the tree, deleted or kept with them), and the steps that created its components. `gone` also holds the
 * components earlier deletes removed, so what they kept counts again and leaves once its last user goes; an earlier delete
 * is no user. A suppressed step counts as if it were built, so that it can be again: one outside uses what it names, and one
 * of the tree stays where a step outside uses it, it changes a body outside, or its component is placed outside (`placed`,
 * which also holds the links of designs placed there). `users`: the components
 * outside that use a kept step.
 */
function usedFromOutside(del: FoldedStep, folded: Folded, ctx: Ctx, gone: ReadonlySet<string>, owners: ReadonlySet<string>, placed: readonly string[]): { readonly kept: Set<string>; readonly users: Set<string> } {
  const kept = new Set<string>();
  const users = new Set<string>();
  const delOrder = ctx.order.get(del.stepId) ?? Infinity;
  const byId = new Map(folded.steps.map((s) => [s.stepId, s]));
  const compOf = (id: string) => ctx.stepComponent.get(id) ?? byId.get(id)?.component ?? ROOT_COMPONENT;
  const inside = (id: string) => gone.has(id) || gone.has(compOf(id)) || owners.has(id);
  const generated = new Map<string, string[]>();
  const asleep = (id: string) => folded.suppressed?.has(id) === true && !ctx.deletedSteps.has(id);
  for (const s of folded.steps) if (s.owner !== undefined && (owners.has(s.owner) || asleep(s.owner))) generated.set(s.owner, [...(generated.get(s.owner) ?? []), s.stepId]);
  // What is drawn in a suppressed sketch is not on the path, and comes back with it.
  const built = (s: FoldedStep) => !folded.retracted.has(s.stepId) && !ctx.deletedSteps.has(s.stepId) && (ctx.order.get(s.stepId) ?? Infinity) < delOrder;
  const live = (s: FoldedStep) => !folded.retracted.has(s.stepId) && !ctx.deletedSteps.has(s.stepId) && ctx.onPath.has(s.stepId) && (ctx.order.get(s.stepId) ?? Infinity) < delOrder;
  // Each body's history entries by maker, whatever names the body had.
  const byMaker = new Map<string, BodyAt[]>();
  const byStep = new Map<string, BodyAt[]>();
  for (const history of ctx.bodyHistory.values()) {
    for (const h of history) {
      byMaker.set(h.maker, [...(byMaker.get(h.maker) ?? []), h]);
      byStep.set(h.step, [...(byStep.get(h.step) ?? []), h]);
    }
  }
  const sketchSteps = new Map<string, FoldedStep[]>();
  for (const s of folded.steps) {
    const sk = s.command === "sketch.create" ? s.stepId : (editsSketch(s.command) || s.command === "sketch.finish" || s.command === "sketch.edit") && typeof s.params["sketch"] === "string" ? s.params["sketch"] : null;
    if (sk !== null) sketchSteps.set(sk, [...(sketchSteps.get(sk) ?? []), s]);
  }
  const work: string[] = [];
  const keep = (id: string, user: string | null) => {
    if (!inside(id) || (folded.retracted.has(id) && !asleep(id)) || ctx.deletedSteps.has(id)) return;
    if (user !== null) users.add(user);
    if (kept.has(id)) return;
    kept.add(id);
    work.push(id);
  };
  // The steps a body made by `maker` had been through before `at` (an order).
  const historyOf = (maker: string, at: number): string[] => [makerStep(maker), ...(byMaker.get(maker) ?? []).filter((h) => h.order < at && h.step !== del.stepId).map((h) => h.step)];
  // What a step at order `at` uses through one name it reads: a sketch's live steps before the delete (producersOf waits
  // for a sketch's last finish, including later Edit Sketch sessions), or the bodies a step built up to `at`.
  const through = (id: string, at: number): string[] => {
    const out = [id];
    for (const s of sketchSteps.get(id) ?? []) if (live(s) || (asleep(id) && built(s))) out.push(s.stepId);
    for (const part of ctx.bodyOfStep.get(id)?.parts ?? []) out.push(...historyOf(part.maker, at));
    return out;
  };
  const usesOf = (s: FoldedStep): string[] => {
    const at = ctx.order.get(s.stepId) ?? Infinity;
    const reads = namedReads(s, folded, ctx);
    const out = [...reads.steps.flatMap((id) => through(id, at)), ...reads.makers.flatMap((m) => historyOf(m, at))];
    // The bodies the step itself built on: every earlier step of their history.
    for (const h of byStep.get(s.stepId) ?? []) out.push(...historyOf(h.maker, h.order));
    return out;
  };
  for (const s of folded.steps) {
    if (s === del) break;
    // An earlier delete recorded the bodies it removed, but uses none of them.
    if ((!live(s) && !asleep(s.stepId)) || inside(s.stepId) || s.command === "component.delete") continue;
    for (const id of usesOf(s)) keep(id, compOf(s.stepId));
  }
  for (const c of placed) keep(c, ROOT_COMPONENT);
  // A suppressed step of the tree that changes a body outside it, as its body history would show.
  const homes = new Map([...ctx.bodies.values()].map((b) => [b.maker, b.component])), before = { ...folded, steps: folded.steps.slice(0, folded.steps.indexOf(del)) };
  // The bodies the step changes: where it does not say, all it recorded and names, and what the features it repeats change.
  const bodiesChangedBy = (s: FoldedStep, seen: Set<string>): { bodies: string[]; sure: boolean } => {
    const held = bodiesHeldBy(s.stepId, folded, byId, new Map()), texts = (v: unknown): string[] => [v].flat().filter((m): m is string => typeof m === "string");
    // One that takes bodies out of the design holds none of them.
    const taken = s.command === "solid.remove" ? [...texts(s.decided?.["bodies"]), ...(featureIds(s.command, s.params) ?? []).flatMap((id) => [id, ...(bodiesHeldBy(id, folded, byId, new Map()) ?? [])])] : [];
    if (held) return { bodies: [...held, ...taken], sure: true };
    seen.add(s.stepId);
    const named = namedReads(s, folded, ctx);
    const own = ["targets", "target", "bodies"].flatMap((k) => texts(s.decided?.[k]));
    const steps = [...named.steps, ...(featureIds(s.command, s.params) ?? []), ...texts(s.params["features"])];
    return { bodies: [...own, ...named.makers, ...steps, ...steps.flatMap((id) => { const x = seen.has(id) ? undefined : byId.get(id); return x ? bodiesChangedBy(x, seen).bodies : []; })], sure: false };
  };
  for (const s of before.steps) {
    // A built one shows in the body's history below, but for a removal, which leaves no body to show it.
    if (!(asleep(s.stepId) || (s.command === "solid.remove" && live(s))) || !inside(s.stepId) || !FEATURE_COMMANDS.has(s.command)) continue;
    const { bodies, sure } = bodiesChangedBy(s, new Set());
    // Where a body stands that is not built can't be told for sure: each place it may have been moved to counts.
    const places = bodies.flatMap((m) => homes.get(m) ?? placesOf(before, m));
    // One that says nothing of the bodies it changes may have met one that was moved out since.
    if (!sure) for (const x of before.steps) if (!folded.retracted.has(x.stepId) && x.command.startsWith("component.move_") && typeof x.params["component"] === "string") places.push(x.params["component"]);
    const home = places.find((c) => !gone.has(c));
    if (home !== undefined) keep(s.stepId, home);
  }
  // A body that outlives the delete outside the tree.
  for (const b of ctx.bodies.values()) {
    if (gone.has(b.component)) continue;
    for (const id of historyOf(b.maker, delOrder)) keep(id, b.component);
  }
  while (work.length) {
    const id = work.pop()!;
    const s = byId.get(id);
    if (!s) continue;
    for (const x of usesOf(s)) keep(x, null);
    // An owner and what it generated stay together (an import is one unit).
    if (s.owner) keep(s.owner, null);
    for (const g of generated.get(id) ?? []) keep(g, null);
    const own = s.command === "sketch.create" ? null : typeof s.params["sketch"] === "string" ? s.params["sketch"] : null;
    if (own !== null) for (const x of through(own, ctx.order.get(id) ?? Infinity)) keep(x, null);
    for (let c: string | undefined = compOf(id); c !== undefined && gone.has(c); c = ctx.components.get(c)?.parent) keep(c, null);
  }
  return { kept, users };
}

/** The parts of a step's `params` that name the sketch `sketch`: each object one of whose own values it is, each text it
 *  stands in. */
function saidOf(sketch: string, params: unknown): unknown[] {
  if (typeof params === "string") return params.includes(sketch) ? [params] : [];
  if (params === null || typeof params !== "object") return [];
  const parts = Object.values(params);
  return !Array.isArray(params) && parts.includes(sketch) ? [params] : parts.flatMap((v) => saidOf(sketch, v));
}

/** What a step in the sketch `sketch` says without the references to curves and points of other sketches. */
function ownOf(sketch: string, said: unknown): unknown {
  if (said === null || typeof said !== "object") return said;
  if (Array.isArray(said)) return said.map((v) => ownOf(sketch, v));
  const other = (said as Record<string, unknown>)["sketch"];
  return typeof other === "string" && other !== sketch ? null : Object.fromEntries(Object.entries(said).map(([k, v]) => [k, ownOf(sketch, v)]));
}

/** The steps after which a link no longer follows its source, so that losing it is no conflict (detachedRefs). */
const LETS_GO: ReadonlySet<string> = new Set(["sketch.break_link", "sketch.freeze_link", "sketch.remove_link"]);

/** The links a Freeze Link step froze, as it answered. */
const frozenBy = (r: StepResult): string[] => (r.sketch?.reply?.["frozen"] as string[] | undefined) ?? [];

/** Whether a sketch.project step is frozen (`frozen: true`, upstream Link.frozen): its links keep the geometry the step
 *  recorded. A step that has recorded nothing yet reads its sources once. */
function isFrozenLink(step: FoldedStep): boolean {
  return step.command === "sketch.project" && step.params["frozen"] === true && isSketchDecision(step.decided?.["sketch"]);
}

/** The steps and body makers a step names in its params and recorded decisions, after resolutions (usedFromOutside). A
 *  join or cut that names no targets is left out: it takes its own component's bodies, which its body history shows. */
function namedReads(s: FoldedStep, folded: Folded, ctx: Ctx): { readonly steps: string[]; readonly makers: string[] } {
  const p = s.params;
  const steps: string[] = [];
  const makers: string[] = [];
  const resolved = (ref: EntityRef): string => {
    const res = folded.resolutions.get(conflictKey(s.stepId, ref));
    return res && "rebind" in res ? res.rebind.step : ref.step;
  };
  const sketchId = (key: unknown): string | null => {
    if (typeof key !== "string") return null;
    if (ctx.sketches.has(key) || folded.steps.some((x) => x.stepId === key && x.command === "sketch.create")) return key;
    return folded.steps.find((x) => x.command === "sketch.create" && x.params["name"] === key)?.stepId ?? null;
  };
  const bodyNamed = (name: unknown) => {
    if (typeof name !== "string") return;
    const e = bodyEntryAt(ctx, name, s.stepId);
    if (e) makers.push(e.maker);
  };
  const makerList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : typeof v === "string" ? [v] : []);
  if (s.command !== "sketch.create") {
    const sk = sketchId(p["sketch"]);
    if (sk !== null) steps.push(sk);
  }
  for (const key of ["plane", "face"]) {
    const face = key === "plane" ? parseFacePlane(p[key]) : parseFaceRef(p[key]);
    if (face) steps.push(resolved(face));
  }
  if (s.command === "sketch.create") {
    const plane = planeRefOf(p["plane"]);
    if (plane) steps.push(resolved(plane));
  }
  if (isConstructCommand(s.command)) steps.push(...constructRefList(p).map(({ ref }) => resolved(ref)), ...constructSketchList(p).map((x) => x.sketch));
  const to = parseToObject(p["to"]);
  if (to && "face" in to) steps.push(resolved(to.face));
  if (to && "vertex" in to) steps.push(resolved(to.vertex));
  for (const ref of parseFilletEdges(p["edges"])?.refs ?? []) steps.push(resolved(ref));
  // A frozen projection reads none of its sources.
  for (const raw of isFrozenLink(s) ? [] : (stepRefs(s.command, p) ?? [])) {
    const r = parseLinkRef(raw);
    if (typeof r === "string") continue;
    const named = refEntity(r);
    if (named) steps.push(resolved(named));
  }
  const anchor = p["anchor"];
  if (anchor !== null && typeof anchor === "object") {
    const sk = sketchId((anchor as Record<string, unknown>)["sketch"]);
    if (sk !== null) steps.push(sk);
  }
  // Bodies named: by their makers where the step recorded them, else by name.
  for (const key of ["targets", "tools", "target"]) {
    const recorded = makerList(s.decided?.[key]);
    if (recorded.length) makers.push(...recorded);
    else for (const n of Array.isArray(p[key]) ? (p[key] as unknown[]) : [p[key]]) bodyNamed(n);
  }
  if (s.command === "surface.thicken") {
    const bound = thickenBinding(s) ?? thickenMaker(s, folded);
    if (bound !== null) steps.push(bound);
  }
  for (const { ref } of motionRefs(s.command, p)) steps.push(resolved(ref));
  const datum = bodyDatum(s.command, p);
  if (datum) steps.push(resolved(datum.ref));
  if (BODY_STEPS.has(s.command)) {
    makers.push(...bodyStepMakers(s));
    steps.push(...bodyStepRefs(s.command, p).map(({ ref }) => resolved(ref)), ...bodyStepSketches(s.command, p).map(({ id }) => id));
  }
  if (s.command === "solid.split_body") {
    makers.push(...splitMakers(s));
    steps.push(...splitRefList(p).map(({ ref }) => resolved(ref)));
  }
  if (s.command === "solid.split_piece" && typeof p["split"] === "string") steps.push(p["split"]);
  if (SOLID_PATTERNS.has(s.command)) for (const { ref } of surfaceRefList(s)) steps.push(resolved(ref));
  const drawn = patternSketchId(s.command, p);
  if (drawn !== undefined) steps.push(drawn);
  if (SOLID_PATTERNS.has(s.command)) steps.push(...(patternFeatures(p) ?? []));
  // The steps it takes every body of, and the bodies it took.
  steps.push(...(featureIds(s.command, p) ?? []));
  makers.push(...(ctx.taken?.get(s.stepId) ?? []));
  if (s.command === "component.move_bodies" || s.command === "solid.remove" || MOTION_COMMANDS.has(s.command) || SOLID_PATTERNS.has(s.command)) {
    const recorded = makerList(s.decided?.["bodies"]);
    if (recorded.length || s.command === "component.move_bodies") makers.push(...recorded);
    else for (const n of Array.isArray(p["bodies"]) ? (p["bodies"] as unknown[]) : []) bodyNamed(n);
  }
  return { steps, makers };
}

/** Static component subtree of `target` from `component.create` entries before `before` (for `producersOf`),
 *  iterated to a fixed point so components created earlier and reparented into a later child of `target` are caught. */
function staticSubtree(folded: Folded, target: string, before: FoldedStep): Set<string> {
  const gone = new Set<string>(target ? [target] : []);
  if (!target) return gone;
  const creates: { id: string; parent: string }[] = [];
  for (const s of folded.steps) {
    if (s === before) break;
    if (s.command !== "component.create") continue;
    const parent = typeof s.params["parent"] === "string" ? s.params["parent"] : (s.component ?? ROOT_COMPONENT);
    creates.push({ id: s.stepId, parent });
  }
  for (;;) {
    const size = gone.size;
    for (const c of creates) if (gone.has(c.parent)) gone.add(c.id);
    if (gone.size === size) break;
  }
  return gone;
}

/** Why picked faces have nothing to copy (upstream eval_pattern_faces.rs, FaceSetRefusal). */
const FACE_SET_REFUSED: Readonly<Record<FaceSetRefusal, string>> = {
  open: "the picked faces do not close into a pocket or a boss (the neighbouring faces do not close the gap): pick every face of the pocket or boss, or pattern the feature that made it",
  empty: "the picked faces hold no volume to copy: pick the faces of a pocket, hole or boss",
  mixed: "the picked faces are partly a recess and partly a raised shape: pattern them in two patterns",
};

/** A body a step names, as it stands on this pass. */
type ResolvedBody = { readonly name: string; readonly body: Body; readonly step: string; readonly maker: string; readonly component: string };

/** What a join, cut or intersect works on (boolScope): the bodies, whether the step names them, and the mesh bodies an
 *  unnamed cut leaves alone. */
type BoolScope = { readonly targets: readonly ResolvedBody[]; readonly named: boolean; readonly left?: readonly ResolvedBody[] };

/** Whether a face role is one a boolean already qualified with its body's maker: it starts with a step id of the log and a
 *  colon (`<maker>:top`; a log written by hand may give its steps short ids). */
function qualified(ctx: Ctx, role: string): boolean {
  const colon = role.indexOf(":");
  return colon > 0 && ctx.order.has(role.slice(0, colon));
}

/** Where along `axis` from `axisPoint` a face lies on the round wall of `radius` about it (a bore's, or a shaft's), or null
 *  when it lies on no such wall. */
function wallSpan(s: FaceSurface, axisPoint: Vec3, axis: Vec3, radius: number, internal: boolean): readonly [number, number] | null {
  if (s.kind !== "cylinder" || s.convex === internal || Math.abs(s.radius - radius) > 1e-2) return null;
  const align = dot(s.axis, axis);
  if (Math.abs(align) < 1 - 1e-4) return null;
  const d = sub(axisPoint, s.origin), along = dot(d, s.axis);
  if (Math.hypot(d[0] - along * s.axis[0], d[1] - along * s.axis[1], d[2] - along * s.axis[2]) > 1e-2) return null;
  const base = -dot(d, axis), a = base + Math.sign(align) * s.along[0], b = base + Math.sign(align) * s.along[1];
  return [Math.min(a, b), Math.max(a, b)];
}

/** Upstream's refusal of a surface body as a boolean's target (apply_traced_with, #17587) or a join's operand (Combine).
 *  A join's names Stitch too, as upstream's; a cut's and an intersect's name Thicken alone while NuoCAD has no Surface ›
 *  Trim (slice T2 of docs/plans/2026-12-07-surfaces.md). */
function surfaceRefusal(b: { readonly name: string; readonly body: Body }, operation: BooleanOperation): string {
  // A mesh body (step M2 of the extensions plan) takes no boolean either: upstream's words (doc/src/eval.rs).
  if (isMeshBody(b.body)) return operation === "join" ? `${b.name} is a mesh body, and a join needs solids: use Convert Mesh to make it a solid first` : `${b.name} is a mesh body, and ${operation === "cut" ? "a cut" : "an intersect"} needs a solid: use Convert Mesh to make it a solid first`;
  return operation === "join" ? `${b.name} is a surface body, and a join needs solids: Thicken it first, or Stitch closed surfaces with Surface › Stitch` : `${b.name} is a surface body, and ${operation === "cut" ? "a cut" : "an intersect"} needs a solid: Thicken it first`;
}

/** Upstream empty_intersection: nothing of the target would remain; `check` names what should overlap it. */
function emptyIntersection(target: string, check: string): string {
  return `the intersection is empty: nothing of \`${target}\` would remain; ${check} the body`;
}

/** NuoCAD keeps a boolean's pieces in one body (upstream `touching: separate` splits them into bodies of their own). */
/** A wall rule's refusal as the step reports it: a wall NuoCAD cannot read yet is not ported. */
function wallError(e: unknown): unknown {
  return e instanceof WallNotPorted ? new NotPorted(e.message) : e;
}

/** A topology's face roles by face index. */
function rolesOf(t: Topology): string[] {
  const out: string[] = [];
  for (const f of t.faces) out[f.index] = f.role;
  return out;
}

/** A body with edges rounded or chamfered, and what the kernel says of one it built all the same. */
function blended(kernel: Kernel, request: RequestOf<"fillet" | "chamfer">): { readonly body: Body; readonly topology: Topology; readonly notices: readonly Notice[] } {
  const r = kernel.run(request);
  if (!r.ok) throw KernelFailure.of(r.failure, request);
  return { ...r.value, notices: r.notices };
}

/** Reads of one body, which Replayer.reads caches. */
const READS = ["edgeCurve", "faceInside", "facesAmong", "faceGeometry", "section", "silhouette", "faceSurfaces", "faceDescriptors", "edgeTopology", "facesAt", "faceNormal", "openEdges", "edgePieces", "sectionPieces", "edgesAt", "edgeEnds", "faceNearest", "smoothFaces", "edgeShapes", "faceForms", "holds"] as const;
type ReadRequest = RequestOf<(typeof READS)[number]>;
const isRead = (request: KernelRequest): request is ReadRequest => (READS as readonly string[]).includes(request.op);

/** The faces of several swept profiles, `twisted`, renamed as their join names them without the twist: it numbers faces of
 *  one name by where they lie, and a twist carries the far ends and the walls round the path, where they change places.
 *  `plain` are the same profiles without the twist. */
function keepNames(kernel: Kernel, twisted: readonly RoledBody[], plain: () => readonly RoledBody[]): RoledBody[] {
  const tag = (k: number, role: string) => `${k} ${role} `;
  const names = new Map<string, string>();
  try {
    // Joined twice, so that each face tells both whose it was and what it is called; touching profiles' ends become one.
    const parts = plain(), join = ([first, ...rest]: readonly RoledBody[]) => kernel.take({ op: "boolean", operation: "join", target: first!, tools: rest }).topology.faces;
    const called = new Map(join(parts).map((f) => [f.index, f.role]));
    for (const f of join(parts.map((p, k) => ({ ...p, faceRoles: p.faceRoles.map((r) => tag(k, r)) })))) names.set(f.role, called.get(f.index)!);
  } catch (e) {
    // The profiles sweep only with the twist: there are no names to keep.
    if (!(e instanceof KernelFailure)) throw e;
  }
  // A face the untwisted join has none for (touching profiles' flat walls are one there) gets a number of its own, by its
  // profile's place: the join would number it by where it lies.
  const used = new Set(names.values());
  const own = (role: string) => { let name = role; for (let n = 2; used.has(name); n++) name = `${role}#${n}`; used.add(name); return name; };
  return twisted.map((p, k) => ({ ...p, faceRoles: p.faceRoles.map((r) => names.get(tag(k, r)) ?? own(r)) }));
}

const LOFT_CROSSES = "loft walls cross between sections: widen the narrow section or add an intermediate section to keep the walls apart";
const STACKED_EMBOSS = "this sketch plane is square to the cylinder's axis, so the profiles would all land at one height; draw them on a plane along the axis";

/** What an extension that runs through the body it extends says (kernel `meets`): refused as it lands where it is sure to
 *  run back through its own face, else a warning. */
const EXTENSION_MEETS = {
  own: "the extension would run back through the face it extends: extend it a shorter distance, or in another mode",
  unread: "the extension could not be checked for running back through the face it extends, so it is built unchecked: look it over",
  other: "the extension runs through another face of the body: look it over",
} as const;

/** `made` as a step keeps it that an earlier step's edit brought there, with `why` as a warning, and refused as it lands. */
function refusedAsItLands(made: Outcome, why: string): Outcome {
  return { ...made, warning: [made.warning, why].filter(Boolean).join("; "), landRefusal: made.landRefusal ?? why };
}

/** A body a step made or a tool it applies: `refused` says why no new step may be this one, `warning` what to know of it. */
type SweptTool = { body: Body; topology: Topology; refused?: string; warning?: string };

/** An outcome with what its tool says of itself. */
function withFlaws(made: Outcome, { refused, warning }: Pick<SweptTool, "refused" | "warning">): Outcome {
  const noted = warning ? { ...made, warning: [made.warning, warning].filter(Boolean).join("; ") } : made;
  return refused ? refusedAsItLands(noted, refused) : noted;
}

function embossChangedNothing(what: "emboss" | "deboss"): string {
  return `the ${what} changed nothing; check where its profile lies, which side of the face the sketch is on, and the depth`;
}

/** Upstream join_adds_nothing_note (#34754): `check` says what to look at. */
function joinAddsNothing(name: string, check: string): string {
  return `the join adds no material: what it builds lies inside \`${name}\` already; ${check}`;
}

function backticked(bodies: readonly { readonly name: string }[]): string {
  return bodies.map((b) => `\`${b.name}\``).join(", ");
}

function piecesWarning(name: string, pieces: number): string {
  return `\`${name}\` is ${pieces} pieces that share no face, kept as one body (upstream makes each a body of its own)`;
}

/** The names the steps in the design give the bodies they make, a suppressed one's too: it comes back with its name. */
const namesGiven = (folded: Folded): Set<string> => new Set(folded.steps.filter((s) => namesBody(s.command) && (!folded.retracted.has(s.stepId) || folded.suppressed?.has(s.stepId))).flatMap((s) => [...(typeof s.params["name"] === "string" && extrudeMayName(s.params) ? [s.params["name"]] : []), ...givenBodyNames(s.params)]));

/** `BodyN` with the smallest N no body on this pass has (a log written by hand names no body). */
function freshName(ctx: Ctx, folded: Folded): string {
  // A join that landed while the design had bodies records no name; when they go, it makes a body here. Its name must
  // not take one a later extrude on the path holds, or that extrude would fail on a name it was given.
  const held = namesGiven(folded);
  for (let n = ctx.bodyOfStep.size + 1; ; n++) if (!ctx.bodies.has(`Body${n}`) && !ctx.consumed.has(`Body${n}`) && !held.has(`Body${n}`)) return `Body${n}`;
}

/** Why no step can make a body called `name`, or null: another body has the name. */
function nameTaken(ctx: Ctx, name: string): string | null {
  const holder = ctx.bodies.get(name);
  return holder ? `body name ${name} is already used by step ${holder.step}` : null;
}

/** What the body a step makes is called, its own `name` or a free one, and why it cannot be (nameTaken). */
function newBodyName(step: FoldedStep, ctx: Ctx, folded: Folded): { readonly name: string; readonly taken: string | null } {
  const given = step.params["name"], name = typeof given === "string" ? given : freshName(ctx, folded);
  return { name, taken: nameTaken(ctx, name) };
}

/** Whether an extrude's params may name a body: a new body, or a join with no targets (which makes one when the design has
 *  none). A cut, an intersect and a join with targets change bodies that have names. */
export function extrudeMayName(params: Record<string, unknown>): boolean {
  const operation = params["operation"] ?? "new";
  return operation === "new" || (operation === "join" && !namesTargets(params));
}

/** Whether a sketch step belongs to an Edit Sketch session whose opening was retracted. */
export function sessionRetracted(folded: Folded, step: FoldedStep): boolean {
  const opener = sessionOpener(folded, step);
  return opener?.command === "sketch.edit" && folded.retracted.has(opener.stepId);
}

/** The steps on the effective path that are not retracted by an entry. */
export function onPathOf(folded: Folded): Set<string> {
  return new Set(folded.steps.filter((s) => !folded.retracted.has(s.stepId)).map((s) => s.stepId));
}

/** Why a surface cannot be built from every profile of a sketch that has none, or null where it has one: the open curves
 *  it does have can be listed instead (upstream or_open_curves, #36838; a solid cannot use them). */
export function noSheetProfile(model: SketchModel, found: ProfileResult): string | null {
  if (found.profiles.length) return null;
  const why = found.error ?? "the sketch has no closed profile";
  return model.curves.some((c) => !c.construction) ? `${why}; to build the surface from the sketch's open curves, list their ids in \`curves\`` : why;
}

/** The profiles a surface is built from: selectProfiles, saying what noSheetProfile says where the step lists no curves. */
function sheetProfiles(model: SketchModel, found: ProfileResult, sel: unknown, listsCurves: boolean): Profile[] {
  const none = listsCurves ? null : noSheetProfile(model, found);
  if (none) throw new RangeError(none);
  return selectProfiles(model, found, sel);
}

/**
 * The profiles of `found` (findProfiles) that a step builds from (upstream ProfileSel): "all" of them, NESTED (upstream
 * default_extrude_profiles, #5172: every profile, except that a loop inside another is its hole and a loop inside that
 * hole is material again; profiles.ts nestedMaterial, whose regions the sketch view marks `material`), both over the
 * drawn geometry only (profiles.ts takenProfiles: a projected outline counts when nothing drawn closes), or `profiles` as indices into
 * the sketch's profile list, `{curves: [ids]}` picks (the profile whose outer loop is made of these curves or pieces of
 * them: profiles.ts profileByCurves) or `{point: [x, y]}` picks (the innermost profile whose material holds the point).
 * Throws when the sketch has none, a pick matches none or several, or two picks name the same profile. A recorded pick
 * whose outline is cut now takes the pieces of its region (sketch/profileFallback.ts), each once; `notes` gets what to say of it.
 */
export function selectProfiles(model: SketchModel, found: ProfileResult, sel: unknown, notes?: ((sketch: string) => string)[]): Profile[] {
  if (!found.profiles.length) throw new RangeError(found.error ?? "the sketch has no closed profile");
  // "All" means what was drawn (upstream select_profiles, default_extrude_profiles): projected reference geometry counts
  // only when the drawn curves alone make no profile.
  if (sel === "all") return [...takenProfiles(model, found)];
  if (sel === NESTED) {
    const taken = takenProfiles(model, found);
    return nestedMaterial(taken) ?? [...taken];
  }
  if (!Array.isArray(sel) || !sel.length) throw new RangeError("profiles must be \"all\", a list of indices, {curves: [ids]} or {point: [x, y]} picks");
  const outers = found.profiles.map(outerCurves);
  let shapes: RegionOutline[] | undefined;
  const inPieces: Profile[] = [];
  const picked = sel.flatMap((x) => {
    if (Number.isInteger(x)) {
      const p = found.profiles[x as number];
      if (!p) throw new RangeError(`profile ${x as number} of ${found.profiles.length}`);
      return p;
    }
    const point = pointPick(x);
    if (point) {
      shapes ??= found.profiles.map((p) => ({ outer: loopPolyline(p.outer), holes: p.holes.map(loopPolyline), area: p.area }));
      const i = profileAtPoint(shapes, point);
      if (i < 0) throw new RangeError(`no profile holds the point [${point.join(", ")}]`);
      return found.profiles[i]!;
    }
    const want = (x as { curves?: unknown })?.curves;
    if (!Array.isArray(want)) throw new RangeError("a profile pick is an index, {curves: [ids]} or {point: [x, y]}");
    const ids = want.map(String);
    const hit = profileByCurves(outers, ids);
    const key = [...new Set(ids)].sort().join(",");
    if ("several" in hit) throw new RangeError(`${hit.several} profiles are bounded by ${key}: pick one by a point inside it`);
    if ("missing" in hit) {
      const region = isKeptPick(x) ? regionPieces(model, found.profiles, x, pickedOutlines(sel)) : null;
      if (!region) throw new RangeError(`no profile is bounded by exactly ${key}`);
      inPieces.push(...region.pieces.map((i) => found.profiles[i]!));
      notes?.push(region.note);
      return [];
    }
    return found.profiles[hit.index]!;
  });
  const twice = picked.findIndex((p, i) => picked.indexOf(p) !== i);
  if (twice >= 0) throw new RangeError(`profiles[${twice}] picks profile ${found.profiles.indexOf(picked[twice]!)} again`);
  return inPieces.length ? [...new Set([...picked, ...inPieces])] : picked;
}

const FLAT_PROFILE_NOTE = "A profile of the sketch has next to no area (its sides lie almost on a line), so the extrude makes only a sliver of it. Check the sketch's dimensions: the two shorter sides of a triangle must add up to more than the longest side.";

/** Whether a profile's sides lie on a line but for what the solver's tolerance leaves (upstream is_flat_profile,
 *  FLAT_PROFILE_LIMIT): such a sliver's width goes with the square root of its length, so its area squared with the
 *  length cubed. A strip of 1000 by 0.01 mm is not flat. */
function isFlatProfile(p: Profile): boolean {
  const outline = loopPolyline(p.outer);
  const length = outline.reduce((sum, a, i) => sum + Math.hypot(a[0] - outline[(i + 1) % outline.length]![0], a[1] - outline[(i + 1) % outline.length]![1]), 0);
  return length > 0 && p.area * p.area <= 1.2e-10 * length ** 3;
}

/** Top-level feature commands (those that appear as items in the timeline, browser Features/Sketches folders, and
 *  `component.list` / `component.move_features`). */
export const FEATURE_KIND_NAMES: Readonly<Record<string, string>> = {
  "sketch.create": "Sketch",
  "solid.extrude": "Extrude",
  "solid.fillet": "Fillet",
  "solid.chamfer": "Chamfer",
  "solid.combine": "Combine",
  "solid.remove": "Remove",
  "solid.move": "Move",
  "solid.mirror": "Mirror",
  "solid.pattern.rectangular": "Pattern",
  "solid.pattern.circular": "Pattern",
  "solid.pattern.path": "Pattern",
  "solid.emboss": "Emboss",
  "solid.engrave": "Engrave",
  "solid.hole": "Hole",
  "solid.pipe": "Pipe",
  "solid.coil": "Coil",
  "solid.box": "Box",
  "solid.cylinder": "Cylinder",
  "solid.sphere": "Sphere",
  "solid.cone": "Cone",
  "solid.torus": "Torus",
  "solid.wedge": "Wedge",
  "solid.rib": "Rib",
  "solid.web": "Web",
  "solid.thread": "Thread",
  "solid.shell": "Shell",
  "solid.split_body": "Split",
  ...Object.fromEntries([...BODY_STEPS].map(([id, x]) => [id, x.label])),
  "solid.sweep": "Sweep",
  "surface.extrude": "SurfaceExtrude",
  "surface.thicken": "Thicken",
  "file.import_body": "Import",
  "file.import_design_body": "Linked Body",
  "file.import_mesh": "Mesh",
  "mesh.convert": "MeshConvert",
  "surface.stitch": "Stitch",
  "surface.unstitch": "Unstitch",
  "surface.reverse_normal": "ReverseNormal",
  "surface.fair": "SurfaceFair",
  "surface.match": "SurfaceMatch",
  "surface.offset": "SurfaceOffset",
  "surface.patch": "Patch",
  "surface.ruled": "RuledSurface",
  "surface.blend": "Blend",
  "surface.boundary": "Boundary",
  "surface.fillet": "SurfaceFillet",
  "surface.chamfer": "SurfaceChamfer",
  "surface.trim": "SurfaceTrim",
  "surface.untrim": "SurfaceUntrim",
  "surface.extend": "SurfaceExtend",
  "solid.revolve": "Revolve",
  "surface.revolve": "SurfaceRevolve",
  "surface.sweep": "SurfaceSweep",
  "solid.loft": "Loft",
  "surface.loft": "SurfaceLoft",
  "construct.plane.offset": "Plane",
  "construct.plane.at_angle": "Plane",
  ...Object.fromEntries(DATUM_COMMANDS.map((id) => [id, DATUM_LABEL[datumKind(id)!]])),
};
export const FEATURE_COMMANDS: ReadonlySet<string> = new Set(Object.keys(FEATURE_KIND_NAMES));

/** All live feature display names in one O(N) pass (`stepId -> displayName`). */
export function featureNamesOf(folded: Folded, deleted?: ReadonlySet<string>, retracted?: ReadonlySet<string>): Map<string, string> {
  const counts = new Map<string, number>();
  const out = new Map<string, string>();
  // A name one was given (timeline.rename) is not counted on to another; sketches and constructions go by their place alone, as
  // everywhere in the app.
  const steps = folded.steps.filter((s) => !(((folded.retracted.has(s.stepId) || retracted?.has(s.stepId)) && !folded.suppressed?.has(s.stepId)) || deleted?.has(s.stepId)));
  const given = new Set(steps.flatMap((s) => folded.labels?.get(s.stepId)?.toLowerCase() ?? []));
  for (const s of steps) {
    // A suppressed feature keeps its name and its number: it is still in the timeline.
    const kind = FEATURE_KIND_NAMES[s.namedAs ?? s.command];
    if (!kind) continue;
    const holds = s.command === "sketch.create" || isConstructCommand(s.command);
    let n = (counts.get(kind) ?? 0) + 1;
    while (!holds && !folded.labels?.has(s.stepId) && given.has(`${kind}${n}`.toLowerCase())) n++;
    counts.set(kind, n);
    out.set(s.stepId, holds && typeof s.params["name"] === "string" ? s.params["name"] : (folded.labels?.get(s.stepId) ?? `${kind}${n}`));
  }
  return out;
}

/** What a step does to the material of a body it changes: only takes some, only adds some, moves it as it is, or may do
 *  both (a fillet fills one edge and rounds another). */
export type MaterialChange = "less" | "more" | "none" | "both";

function materialChange(step: Pick<FoldedStep, "command" | "params">): MaterialChange {
  if (step.command === "solid.move") return "none";
  if (step.command === "solid.hole" || step.command === "solid.engrave") return "less";
  const operation = step.params["operation"];
  return operation === "cut" || operation === "intersect" ? "less" : operation === "join" ? "more" : "both";
}

/** What happened to a body (ReplayState.history): at `order` in the log, step `by` gave the body named `name` the shape
 *  `body` (null: removed) in `component`. */
export interface BodyEvent {
  readonly order: number;
  readonly by: string;
  readonly name: string;
  readonly body: Body | null;
  readonly component: string;
}

/** Ctx.bodyHistory by maker, each maker's events in log order. */
function historyByMaker(ctx: Ctx): Map<string, BodyEvent[]> {
  const out = new Map<string, BodyEvent[]>();
  for (const [name, history] of ctx.bodyHistory) {
    for (const h of history) {
      const list = out.get(h.maker) ?? [];
      list.push({ order: h.order, by: h.by ?? h.step, name, body: h.body, component: h.component });
      out.set(h.maker, list);
    }
  }
  for (const list of out.values()) list.sort((a, b) => a.order - b.order);
  return out;
}

/** Records a body state transition in `ctx.bodyHistory` while preserving monotonic order. */
function recordBodyHistory(ctx: Ctx, name: string, atOrder: number, entry: Omit<BodyAt, "order">): void {
  const history = ctx.bodyHistory.get(name) ?? [];
  const after = history.reduce((m, h) => Math.max(m, h.order), -Infinity);
  history.push({ order: Math.max(atOrder, after), ...entry });
  ctx.bodyHistory.set(name, history);
}

/** A sketch's name as the timeline shows it: the one its sketch.create step was given, else Sketch<n> by its place among
 *  the sketches on the path (cadops.ts inspectOf, src/ui/shell/features.ts sketchNames). */
function sketchNameOf(ctx: Ctx, folded: Folded, stepId: string): string {
  const name = folded.steps.find((s) => s.stepId === stepId)?.params["name"];
  return typeof name === "string" ? name : `Sketch${[...ctx.sketches.keys()].indexOf(stepId) + 1}`;
}

/** An extrude's name as the timeline shows it: Extrude<n>, numbered among the extrudes on the path (features.ts). */
function extrudeNameOf(folded: Folded, stepId: string): string {
  return `Extrude${folded.steps.filter((s) => s.command === "solid.extrude" && !folded.retracted.has(s.stepId)).findIndex((s) => s.stepId === stepId) + 1}`;
}

/** A `{point: [x, y]}` pick's point, when `x` is one (two finite numbers; cadops.ts refuses any other key with it). */
export function pointPick(x: unknown): Vec2 | null {
  const p = x !== null && typeof x === "object" ? (x as { point?: unknown }).point : undefined;
  return Array.isArray(p) && p.length === 2 && p.every((v) => typeof v === "number" && Number.isFinite(v)) ? [p[0] as number, p[1] as number] : null;
}

/** The commands that build from a sketch's profiles, by default or picked. */
const PROFILE_COMMANDS: ReadonlySet<string> = new Set(["solid.extrude", "solid.revolve", "solid.sweep", "solid.loft", "solid.coil", "solid.emboss", "surface.extrude", "surface.revolve", "surface.sweep", "surface.loft", "surface.patch"]);

/** The sketches whose profiles a step of these params builds from: its `sketch`, a loft's sections'. */
export function profileSketches(command: string, params: Readonly<Record<string, unknown>>): string[] {
  if (!PROFILE_COMMANDS.has(command)) return [];
  const sections = Array.isArray(params["sections"]) ? params["sections"].map((x) => (x as { sketch?: unknown } | null)?.sketch) : [];
  return [params["sketch"], ...sections].filter((x): x is string => typeof x === "string");
}

/** The profiles a step takes of its `i`th sketch (profileSketches): what it recorded, else what its call named, else a
 *  patch every one and any other step the default rule. (A surface that is extruded, revolved or swept takes curves too, and
 *  its default hangs on them.) */
export function givenProfiles(step: FoldedStep, i = 0): unknown {
  if (!step.command.endsWith(".loft")) return step.decided?.["profiles"] ?? step.params["profiles"] ?? (step.command === "surface.patch" ? "all" : NESTED);
  const sections = step.decided?.["section_profiles"];
  return (Array.isArray(sections) ? sections[i] : undefined) ?? (step.params["sections"] as { profiles?: unknown }[])[i]?.profiles ?? NESTED;
}

/** What an extrude that names no profiles records: the default rule, which replay runs again on the sketch as it then
 *  stands, so a loop Edit Sketch draws inside a region becomes its hole and an outline it rounds keeps its body. */
export const NESTED = "nested";

/**
 * The regions a step's picks name now, for it to record: the curves of each outline (upstream stores them by their curves
 * when that finds the same profile: profiles are numbered by area, so a replay after an earlier amend could hand an index
 * another region), with the holes it has and the closed outlines beside it, so that the region is found when a curve comes
 * to cut that outline (sketch/profileFallback.ts keptPicks). `was`: what the step recorded before an amend. Undefined when nothing is picked, or when the picks or their
 * curves do not name one region each (both halves of a disc cut by a line): the step then decides on every replay.
 */
export function profileDecision(model: SketchModel, sel: unknown, was?: unknown): KeptPick[] | undefined {
  if (!Array.isArray(sel) || !sel.length) return undefined;
  try {
    const found = findProfiles(model), outers = found.profiles.map(outerCurves);
    // A pick the step had already, sent back while its outline is cut (Edit Extrude's OK), stays what the step recorded.
    const held = sel.map((x) => {
      const curves = (x as { curves?: unknown } | null)?.curves;
      if (!Array.isArray(curves) || !Array.isArray(was) || !("missing" in profileByCurves(outers, curves.map(String)))) return undefined;
      return was.find((w): w is KeptPick => isKeptPick(w) && canonical(w.curves) === canonical(curves));
    });
    const anew = sel.filter((_, i) => !held[i]);
    const kept = keptPicks(model, found.profiles, anew.length ? selectProfiles(model, found, anew) : []);
    const picks = held.map((h) => h ?? kept.shift()!);
    selectProfiles(model, found, picks);
    return picks;
  } catch {
    return undefined;
  }
}

/**
 * The edges a fillet's index picks name now, as role references, for the step to record: an extrude's edges are indexed
 * by position, so a replay after an earlier amend could hand an index another edge. Undefined when every pick is by role
 * or an index names no edge (the step then fails or conflicts as it would).
 */
export function edgeDecision(refs: readonly EntityRef[], edgesOf: (step: string) => Topology["edges"] | undefined): EntityRef[] | undefined {
  if (!refs.some((r) => r.index !== undefined)) return undefined;
  const out: EntityRef[] = [];
  for (const r of refs) {
    if (r.index === undefined) out.push(r);
    else {
      const role = edgesOf(r.step)?.find((e) => e.index === r.index)?.role;
      if (role === undefined) return undefined;
      out.push({ step: r.step, role });
    }
  }
  return out;
}

/** The bodies a stitch, an unstitch or a reverse normal reads, by the makers its entry recorded when it landed (cadops
 *  surfaceBodiesDecision). */
export function surfaceToolMakers(step: Pick<FoldedStep, "command" | "decided">): string[] {
  const d = step.decided;
  if (step.command === "surface.stitch" && Array.isArray(d?.["bodies"])) return (d["bodies"] as unknown[]).filter((x): x is string => typeof x === "string");
  // A trim's body, the other surface of a mutual trim and its cutting sheet; an extension's body to go up to.
  return ["body", "with", "tool", "up_to", "a", "b", "target"].flatMap((k) => (typeof d?.[k] === "string" ? [d[k] as string] : []));
}

/** The bodies a split reads, by the makers it recorded: the body it cuts, then its whole-body tools. */
export function splitMakers(step: Pick<FoldedStep, "decided">): string[] {
  const d = step.decided;
  return [d?.["body"], d?.["tool"], ...(Array.isArray(d?.["tool_bodies"]) ? (d["tool_bodies"] as unknown[]) : [])].filter((x): x is string => typeof x === "string");
}

/** A body's topology with each role qualified by its maker unless it already is (qualified), token by token for an edge
 *  or corner between faces (`A|B`). */
function qualifiedTopology(ctx: Ctx, maker: string, t: Topology): Topology {
  return rolesThrough(t, (role) => role.split("|").map((r) => (qualified(ctx, r) ? r : `${maker}:${r}`)).join("|"));
}

/** The commands that make a new body and name it with their `name` param (a move or a mirror only when it copies:
 *  bodyMotion.ts copiesBody; one that changes its bodies in place has no `name`). */
export const BODY_MAKERS: ReadonlySet<string> = new Set([...[...BODY_STEPS].flatMap(([id, x]) => (x.makes ? [id] : [])), "solid.extrude", "solid.pipe", "solid.sweep", "solid.coil", ...WALL_COMMANDS, ...PRIMITIVES, "surface.extrude", "surface.thicken", "file.import_body", "file.import_mesh", DESIGN_BODY, "solid.revolve", "solid.loft", "surface.revolve", "surface.sweep", "surface.loft", "surface.stitch", "surface.unstitch", "surface.offset", "surface.patch", "surface.untrim", "surface.ruled", "surface.blend", "surface.boundary", "surface.fillet", "surface.chamfer", "solid.move", "solid.mirror", "solid.split_piece"]);

/** Whether a step of `command` gives a body its `name`: BODY_MAKERS and a mirrored component's bodies. Those wait for the
 *  steps of the component they mirror, wherever those stand, so they are not among the steps a boolean waits for. */
export function namesBody(command: string): boolean {
  return BODY_MAKERS.has(command) || command === "component.mirror.body";
}

/** The step whose body a thicken reads, as its entry recorded it when it landed (cadops thickenDecision), or null for an
 *  entry that records none. */
export function thickenBinding(step: FoldedStep): string | null {
  const b = step.decided?.["bodies"];
  return Array.isArray(b) && b.length === 1 && typeof b[0] === "string" ? b[0] : null;
}

/** For a thicken entry that records no binding (thickenBinding): the last step before it in the log, not retracted, that
 *  makes a body of the name it thickens, or null. A body made under that name after the thicken is never read. */
function thickenMaker(step: FoldedStep, folded: Folded): string | null {
  const source = thickenSource(step.params);
  if (source === null) return null;
  const at = folded.steps.indexOf(step);
  for (let i = at - 1; i >= 0; i--) {
    const s = folded.steps[i]!;
    if (BODY_MAKERS.has(s.command) && s.params["name"] === source && !folded.retracted.has(s.stepId)) return s.stepId;
  }
  return null;
}


/** The step whose mesh body a mesh.convert converts, as its entry recorded it when it landed (cadops convertDecision), or
 *  null for an entry that records none. */
export function convertBinding(step: FoldedStep): string | null {
  const b = step.decided?.["body"];
  return typeof b === "string" ? b : null;
}

/** For a mesh.convert entry that records no binding: the last step before it in the log, not retracted, that makes a
 *  body of the name it converts, or null. */
function convertMaker(step: FoldedStep, folded: Folded): string | null {
  const source = step.params["body"];
  if (typeof source !== "string") return null;
  const at = folded.steps.indexOf(step);
  for (let i = at - 1; i >= 0; i--) {
    const s = folded.steps[i]!;
    if (BODY_MAKERS.has(s.command) && s.params["name"] === source && !folded.retracted.has(s.stepId)) return s.stepId;
  }
  return null;
}

/** The surface body a thicken names (its one `bodies` entry), or null. */
export function thickenSource(p: Record<string, unknown>): string | null {
  const b = p["bodies"];
  return Array.isArray(b) && b.length === 1 && typeof b[0] === "string" ? b[0] : null;
}

/** A surface extrude's extent (a distance one way or symmetric; upstream's sheet extrude takes no other), or null when
 *  its keys don't read. */
function sheetExtent(p: Record<string, unknown>): Extent | null {
  const d = p["distance"], ext = p["extent"], dir = p["direction"];
  if (!(typeof d === "number" && Number.isFinite(d) && d >= MIN_LENGTH_MM)) return null;
  if (ext !== undefined && ext !== "distance" && ext !== "symmetric") return null;
  if (dir !== undefined && dir !== "positive" && dir !== "negative") return null;
  if (ext === "symmetric") return { type: "symmetric", distance: d };
  return { type: "distance", distance: d, direction: dir === "negative" ? "negative" : "positive" };
}

/** What an extrude's extent keys must hold for replay to read them (a log written by hand may carry anything; a live call
 *  and an opened file are checked in full by cadops paramsError): null when they read. */
function extentError(p: Record<string, unknown>): string | null {
  const d = p["distance"], ext = p["extent"], dir = p["direction"];
  const num = (k: string) => p[k] === undefined || (typeof p[k] === "number" && Number.isFinite(p[k]) && Math.abs(p[k] as number) <= MODEL_RANGE_MM);
  if (ext !== undefined && ext !== "distance" && ext !== "symmetric" && ext !== "through_all") return "extent must be distance, symmetric or through_all";
  if (dir !== undefined && dir !== "positive" && dir !== "negative") return "direction must be positive or negative";
  const reached = throughAll(p) || p["to"] !== undefined;
  if (!reached && !(typeof d === "number" && Number.isFinite(d) && d >= MIN_LENGTH_MM)) return "distance must be a positive finite number";
  if (!["distance2", "to_offset", "taper", "taper2"].every(num)) return "distance2, to_offset, taper and taper2 must be finite numbers";
  if (p["distance2"] !== undefined && Math.abs(p["distance2"] as number) < MIN_LENGTH_MM) return `distance2 must be at least ${MIN_LENGTH_MM} mm either way`;
  return null;
}

function serialiseSketch(m: SketchModel): unknown {
  // The pattern records too: a step can change a pattern's settings alone, and a cache keyed without them would restore
  // the old ones (absent for a sketch with none, so its key is as it always was). The splits likewise: a finish's memo
  // restores the model, and the surface extrudes after it read which cuts came after them from it.
  // The 3D curves, their constraints and the sketch's options likewise (absent while a sketch has none).
  return { points: m.points, curves: m.curves, constraints: m.constraints, ...(m.links?.length ? { links: m.links } : {}), ...(m.patterns?.length ? { patterns: m.patterns } : {}), ...(m.groups?.length ? { groups: m.groups } : {}), ...(m.splits?.length ? { splits: m.splits } : {}), ...(m.wires?.length ? { wires: m.wires } : {}), ...(m.wireConstraints?.length ? { wireConstraints: m.wireConstraints } : {}), ...(m.view ? { view: m.view } : {}) };
}

/** What a state's sketch holds, as a hash. Its model never changes once its step has run (SketchState.model), so each is
 *  read once: a finished sketch would otherwise be written out and hashed whole on every replay. Only for those: a model
 *  a caller hands in (an extension's copy, solved in place) may have changed since. */
function modelHash(m: SketchModel): string {
  let known = modelHashes.get(m);
  if (known === undefined) modelHashes.set(m, (known = hash(serialiseSketch(m))));
  return known;
}
const modelHashes = new WeakMap<SketchModel, string>();

/** Whether dimension `id`, which took no degree of freedom from the sketch, can have a slightly different value all the
 *  same: then the others do not determine it, though it reads so where it stands. The gap along x between two circles whose
 *  centres stand exactly above one another is one: moved to either side, it changes by the square of the move at first, and
 *  only ever one way, so a larger and a smaller value are both tried. */
function takesAnother(m: SketchModel, id: string, solve: Solve): boolean {
  return [1, -1].some((way) => {
    const t = structuredClone(m);
    t.constraints = t.constraints.map((c) => (c.id === id && isDimension(c.kind) ? { ...c, kind: { ...c.kind, value: c.kind.value + way * (isAngle(c.kind) ? 1e-3 : 1e-2) } } : c));
    try {
      return solve(t).status === "ok" && !collapsed(m, t);
    } catch {
      return false;
    }
  });
}

/** The error of a step that crashed the kernel twice. */
const CRASHES = "OpenCascade crashes on it, so NuoCAD no longer runs it with these inputs: change the step or what it builds on";

/** An exception's text as a step's error, cut short: it is repeated in every later result's warnings and in get_state,
 *  so a large input it names (a long {curves} pick) is never sent back in full. */
function describe(e: unknown): string {
  const text = e instanceof KernelFailure ? `${e.operation}: ${e.detail} (${e.inputSummary})` : errorText(e);
  return text.length > ERROR_CHARS ? `${text.slice(0, ERROR_CHARS)}… (${text.length} characters)` : text;
}

/** Content hash for memo keys: SHA-256 over canonical JSON with rounded numbers. A memo hit returns a stored body
 *  as the step's geometry, so the key must not collide: a 32-bit hash let an amend find a colliding value in under a
 *  second and get the previous body back with status ok (/ship adversarial review, 2026-10-19). */
export function hash(value: unknown): string {
  return sha256(canonical(value, true));
}

/** The curves a sketch.trim.path trimmed or deleted that were in the sketch before it (`before`), each once, in the order
 *  it reached them: what its step records (`decided.trimmed`), as the pieces it cut itself get ids only on that run. */
function trimmedBefore(t: TrimmedPath, before: SketchModel): string[] {
  const was = new Set(before.curves.map((c) => c.id));
  return [...new Set(t.trimmed.map((x) => ("trimmed" in x ? x.trimmed : x.deleted)))].filter((id) => was.has(id));
}

/** A surface extrude's or engrave's result with the curves it followed (StepResult.followed) when a cut changed its list. */
/** Where a segment starts and ends in its sketch (a circle at the point its wire starts, angle 0). */
function segmentEnds(s: ProfileSegment): [Vec2, Vec2] {
  if (s.kind === "circle") {
    const q: Vec2 = [s.center[0] + s.r, s.center[1]];
    return [q, q];
  }
  return [s.from, s.to];
}

/** A closed chain turned counter-clockwise, so a faced surface sweep's or loft's walls face out of the region it bounds
 *  (as a profile's outline runs); an open chain as it is. */
function counterClockwise(chain: SegmentChain): SegmentChain {
  const [a] = segmentEnds(chain[0]!), [, b] = segmentEnds(chain.at(-1)!);
  if (Math.hypot(a[0] - b[0], a[1] - b[1]) > 1e-6 || (chain.length === 1 && chain[0]!.kind === "circle")) return chain;
  return signedArea(loopPolyline({ segments: chain })) >= 0 ? chain : [...chain].reverse().map(reversedSegment);
}

/** The centre of a polygon's area (its vertices' mean when it has none). */
function polygonCentroid(poly: readonly Vec2[]): Vec2 {
  let a = 0, x = 0, y = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i]!, q = poly[(i + 1) % poly.length]!;
    const c = p[0] * q[1] - q[0] * p[1];
    a += c;
    x += (p[0] + q[0]) * c;
    y += (p[1] + q[1]) * c;
  }
  if (Math.abs(a) > 1e-12) return [x / (3 * a), y / (3 * a)];
  return chainCentreOf(poly);
}

function chainCentreOf(poly: readonly Vec2[]): Vec2 {
  const n = Math.max(poly.length, 1);
  return [poly.reduce((s, p) => s + p[0], 0) / n, poly.reduce((s, p) => s + p[1], 0) / n];
}

/** Where a chain of curves stands, for the end of a path nearest it: its area's centre when it closes, else its points'. */
function chainCentre(chain: SegmentChain): Vec2 {
  const poly = loopPolyline({ segments: chain });
  const [a] = segmentEnds(chain[0]!), [, b] = segmentEnds(chain.at(-1)!);
  return Math.hypot(a[0] - b[0], a[1] - b[1]) <= 1e-6 ? polygonCentroid(poly) : chainCentreOf(poly);
}

/** Refuses a sweep whose path bends tighter than the profile reaches from where the path starts: carried square to the
 *  path, the profile would cross itself on the inside of the bend (as an engrave's tool, tightBend). A parallel sweep
 *  does not turn with the path, so it is left to the kernel's check. */
function tooTight(path: PlanarPath, loops: readonly SegmentChain[], frame: Frame, orientation: unknown): void {
  if (orientation === "parallel" || !path.segments.length) return;
  const start = toWorld(path.frame, segmentEnds(path.segments[0]!)[0]);
  let reach = 0;
  for (const loop of loops) {
    for (const q of loopPolyline({ segments: loop })) {
      const w = toWorld(frame, q);
      reach = Math.max(reach, Math.hypot(w[0] - start[0], w[1] - start[1], w[2] - start[2]));
    }
  }
  const bend = tightBend(path.segments.map((segment) => ({ curveId: segment.curveId, segment })), reach);
  if (bend) throw new RangeError(`path curve ${bend.curveId} bends tighter (radius ${bend.radius.toFixed(3)} mm) than the profile reaches from the path (${reach.toFixed(3)} mm): the sweep would cross itself`);
}

/** What a surface sweep that failed says when a line of its profile runs along a path of straight pieces, or null
 *  (upstream's refusal of a wall with no width, #34115: there the kernel dropped such a wall without a word). */
function wallWithoutWidth(path: PlanarPath, chains: readonly SegmentChain[], frame: Frame): string | null {
  const direction = (f: Frame, s: ProfileSegment): Vec3 => {
    const [a, b] = segmentEnds(s).map((q) => toWorld(f, q)) as [Vec3, Vec3], length = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    return [(b[0] - a[0]) / length, (b[1] - a[1]) / length, (b[2] - a[2]) / length];
  };
  const straight = path.segments.filter((s) => s.kind === "line").map((s) => direction(path.frame, s));
  const along = chains.flat().some((s) => s.kind === "line" && straight.some((d) => 1 - Math.abs(dot(d, direction(frame, s))) < 1e-12));
  return along ? "a profile curve runs along the path: the wall it sweeps has no width" : null;
}

/** Why a sweep of `profiles` on `frame` along `pieces` is no solid, or null: a bend of the path tighter than a profile
 *  reaches towards its inside, or a path that comes back into the sweep (upstream folding_refusal, #39597, and
 *  RUNS_INTO_ITSELF, #34650). OCCT builds either as a body it calls valid, or fails a boolean with it. Between the corners
 *  of a path each stretch is looked at on its own: stretches that meet or cross are joined (the kernel's checkSweep). */
function sweepFlaw(kernel: Kernel, pieces: readonly SpacePiece[], orientation: SweepOrientation, frame: Frame, profiles: readonly Pick<Profile, "outer" | "holes">[]): string | null {
  for (const { outer, holes } of profiles) {
    const { bend, intoItself } = kernel.take({ op: "checkSweep", section: { frame, outer, holes }, path: { pieces }, orientation });
    if (bend) {
      const here = `the profile reaches too far into a bend in the path: at (${bend.at.map(mm).join(", ")}) the path's radius is ${mm(bend.radius)} mm`;
      if (Math.abs(bend.allowed - bend.radius) <= 1e-6 * bend.radius) return `${here} and the profile reaches ${mm(bend.reach)} mm towards the inside of the bend: keep it within the radius there, or widen the bend`;
      if (bend.reach > 1e-6 && bend.allowed > 0) return `${here} and the profile, tilted to the path as it is, reaches ${mm(bend.reach)} mm towards the inside of the bend, measured square to the path, where it may reach ${mm(bend.allowed)} mm: keep it within that, or widen the bend`;
      return `${here} and the profile, tilted to the path as it is, folds back through itself there: draw it square to the path, or widen the bend`;
    }
    if (intoItself) return "the sweep runs into itself: its walls cross where the path comes back past them";
  }
  return null;
}

/** What `make` makes; where it fails and `why` says what is wrong with its input, that is the error. */
function saying<T>(why: string | null | undefined, make: () => T): T {
  try {
    return make();
  } catch (e) {
    unlessStopped(e);
    throw why ? new RangeError(why) : e;
  }
}

/** A loft's section: its outlines in its sketch's plane, the outer one first, or the point it closes at. */
export type LoftOutline = { readonly sketch: string } & ({ readonly frame: Frame; readonly loops: readonly SegmentChain[] } | { readonly point: Vec3 });

/** A surface loft's section as one chain (upstream surface_loft sections): its curves chained, its picked profile's
 *  outline, or by default its one profile's; a profile with holes, or curves that make several chains, are refused. */
function loftChain(model: SketchModel, found: ProfileResult, param: LoftSectionParam, i: number, sketch: string): SegmentChain {
  const curves = "curves" in param ? param.curves : undefined;
  const profiles = "profiles" in param ? param.profiles : undefined;
  // Upstream in_loft_section (#36306): the section by its place in the list, from 1, and its sketch.
  const refused = (why: string) => new RangeError(`loft section ${i + 1} (sketch \`${sketch}\`): ${why}`);
  let picked: readonly Profile[] = [], chains: SegmentChain[];
  try {
    picked = curves ? [] : sheetProfiles(model, found, profiles ?? NESTED, false);
    chains = curves ? curveChains(model, curves).map(counterClockwise) : profileChains(picked);
  } catch (e) {
    throw e instanceof RangeError ? refused(e.message) : e;
  }
  if (chains.length === 1) return chains[0]!;
  if (picked.length === 1) throw refused("its profile has a hole: pick a profile without a hole, or use Loft, which makes a solid and takes profiles with holes");
  throw refused("its curves do not form one chain: pick one profile, or curves that meet end to end");
}

function followedIn(listed: readonly unknown[] | null, followed: StepResult["followed"] | null, r: { result: StepResult }): { result: StepResult } {
  if (!listed || !followed || canonical(listed) === canonical(followed)) return r;
  return { result: { ...r.result, followed } };
}

/** The cuts a surface extrude or engrave follows (followSplits): a Break or Trim that ran after the step, except one whose
 *  pieces an amend of the step already named (`decided.splits_seen`, CadOps.splitsSeen). */
function splitsAfter(step: FoldedStep, ctx: Ctx): (split: CurveSplit) => boolean {
  const at = ctx.order.get(step.stepId) ?? Infinity;
  const seen = new Set((splitsSeenOf(step.decided) ?? []).map(splitKey));
  return (x) => x.step !== undefined && (ctx.order.get(x.step) ?? -Infinity) > at && !seen.has(splitKey(x));
}

/** A cut as the step that made it, the curve it cut and how many pieces it gave: one that runs again and cuts another
 *  curve, or the same one into more pieces, is another cut. Not the pieces' ids: an edit with no decision before the cut
 *  renumbers them when it is retracted or amended (see Ctx.unstable), and the cut is still the one the amend saw. */
function splitKey(x: CurveSplit): string {
  return canonical([x.step ?? null, x.curve, x.pieces.length]);
}

/** The cuts an amend recorded as already in its curve list (`decided.splits_seen`, CadOps.splitsSeen), when they have
 *  that shape (a log written by hand may hold anything). */
export function splitsSeenOf(decided: Decided | undefined): readonly CurveSplit[] | undefined {
  const v = decided?.["splits_seen"];
  if (!Array.isArray(v)) return undefined;
  const ok = v.every((x) => typeof x === "object" && x !== null && typeof x.curve === "string" && Array.isArray(x.pieces) && x.pieces.every((q: unknown) => typeof q === "string") && (x.step === undefined || typeof x.step === "string"));
  return ok ? (v as CurveSplit[]) : undefined;
}

/** A recorded `decided.trimmed`, when it has that shape (a log written by hand may hold anything). */
function trimmedRecord(v: unknown): readonly string[] | undefined {
  return Array.isArray(v) && v.every((x) => typeof x === "string") ? v : undefined;
}

/** The circles and ellipses of a sketch: one radius probe each. */
function radiusCurves(model: SketchModel): number {
  return model.curves.filter((c) => c.type === "circle" || c.type === "ellipse").length;
}

/** A probe's answer by sketch content, from `cache` or by `probe`. A sketch the solver throws on has none (null, cached
 *  so it is not probed again), unless the solver is only restarting: a retry answers, so nothing is cached. */
function probeCached<T>(cache: Map<string, T | null>, key: string, probe: () => T): T | null {
  let found = cache.get(key);
  if (found !== undefined) return found;
  try {
    found = probe();
  } catch (e) {
    if (e instanceof SolverRestarting) return null;
    found = null;
  }
  cache.set(key, found);
  if (cache.size > DISPLAY_CACHE_LIMIT) cache.delete(cache.keys().next().value!);
  return found;
}

/** Parse a 3D vector parameter given as `[x, y, z]` or `{x, y, z}` (normalized when `unit` is true). */
export function parseVec3Param(v: unknown, unit = true): Vec3 | null {
  let x: unknown, y: unknown, z: unknown;
  if (Array.isArray(v) && v.length === 3) {
    [x, y, z] = v;
  } else if (v !== null && typeof v === "object" && !Array.isArray(v)) {
    const o = v as Record<string, unknown>;
    const ks = Object.keys(o);
    if (ks.length !== 3 || !("x" in o && "y" in o && "z" in o)) return null;
    x = o["x"];
    y = o["y"];
    z = o["z"];
  } else {
    return null;
  }
  if (
    typeof x !== "number" || typeof y !== "number" || typeof z !== "number" ||
    !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)
  ) {
    return null;
  }
  if (!unit) return [x, y, z];
  const len = Math.hypot(x, y, z);
  if (!(len > 1e-12)) return null;
  return [x / len, y / len, z / len];
}

/** Furthest extent of an axis-aligned bounding box from `origin` along `dir`. */
function bboxAhead(bbox: { readonly min: Vec3; readonly max: Vec3 }, origin: Vec3, dir: Vec3): number {
  const { min, max } = bbox;
  let best = -Infinity;
  for (let k = 0; k < 8; k++) {
    const c: Vec3 = [k & 1 ? max[0] : min[0], k & 2 ? max[1] : min[1], k & 4 ? max[2] : min[2]];
    best = Math.max(best, dot(sub(c, origin), dir));
  }
  return best;
}

/** When the infinite cylinder of radius `pad` around line `origin + t * dir` actually intersects `bbox` (using exact
 *  Euclidean distance to the box, not just box-in-box overlap), return its perpendicular-padded ray-AABB slab interval
 *  `[tMin, tMax]` along `dir`; otherwise null. */
function rayHitsBboxSpan(
  bbox: { readonly min: Vec3; readonly max: Vec3 },
  origin: Vec3,
  dir: Vec3,
  pad: number,
): readonly [number, number] | null {
  let tMin = -Infinity;
  let tMax = Infinity;
  for (let i = 0; i < 3; i++) {
    const d = dir[i]!;
    const padAxis = pad * Math.sqrt(Math.max(0, 1 - d * d));
    const lo = bbox.min[i]! - padAxis;
    const hi = bbox.max[i]! + padAxis;
    const o = origin[i]!;
    if (Math.abs(d) <= 1e-12) {
      if (o < lo || o > hi) return null;
    } else {
      let a = (lo - o) / d;
      let b = (hi - o) / d;
      if (a > b) [a, b] = [b, a];
      if (a > tMin) tMin = a;
      if (b < tMax) tMax = b;
      if (tMin > tMax) return null;
    }
  }
  // Reject diagonal corners whose box-in-box test passes (dx <= pad && dy <= pad) while true Euclidean distance > pad.
  const breaks: number[] = [tMin, tMax];
  for (let i = 0; i < 3; i++) {
    const d = dir[i]!;
    if (Math.abs(d) <= 1e-12) continue;
    for (const bound of [bbox.min[i]!, bbox.max[i]!]) {
      const t = (bound - origin[i]!) / d;
      if (t > tMin && t < tMax) breaks.push(t);
    }
  }
  breaks.sort((a, b) => a - b);
  let minSq = Infinity;
  const distSqAt = (t: number) => {
    let s = 0;
    for (let i = 0; i < 3; i++) {
      const p = origin[i]! + dir[i]! * t;
      const clamped = p < bbox.min[i]! ? bbox.min[i]! : p > bbox.max[i]! ? bbox.max[i]! : p;
      const diff = p - clamped;
      s += diff * diff;
    }
    return s;
  };
  for (let k = 0; k < breaks.length; k++) {
    const s = distSqAt(breaks[k]!);
    if (s < minSq) minSq = s;
    if (k + 1 < breaks.length) {
      const a = breaks[k]!;
      const b = breaks[k + 1]!;
      const mid = (a + b) * 0.5;
      let num = 0;
      let den = 0;
      for (let i = 0; i < 3; i++) {
        const p = origin[i]! + dir[i]! * mid;
        const bound = p < bbox.min[i]! ? bbox.min[i]! : p > bbox.max[i]! ? bbox.max[i]! : null;
        if (bound !== null) {
          num += (origin[i]! - bound) * dir[i]!;
          den += dir[i]! * dir[i]!;
        }
      }
      if (den > 1e-12) {
        const tStar = Math.max(a, Math.min(b, -num / den));
        const sStar = distSqAt(tStar);
        if (sStar < minSq) minSq = sStar;
      }
    }
  }
  if (minSq > (pad + 1e-6) * (pad + 1e-6)) return null;
  return [tMin, tMax];
}

/** Exact outward surface normal and signed distance magnitude at `at` for planar and cylindrical faces; null for other
 *  curved surfaces where a single midpoint normal would misrepresent the local tangent plane. */
function surfaceNormalAndDist(
  surf: FaceSurface,
  at: Vec3,
): { readonly normal: Vec3; readonly dist: number; readonly isCurved: boolean } | null {
  if (surf.kind === "plane") {
    const normal = normalize(surf.normal);
    return { normal, dist: Math.abs(dot(sub(at, surf.origin), normal)), isCurved: false };
  }
  if (surf.kind === "cylinder") {
    const v = sub(at, surf.origin);
    const along = dot(v, surf.axis);
    const radial: Vec3 = [v[0] - along * surf.axis[0], v[1] - along * surf.axis[1], v[2] - along * surf.axis[2]];
    const len = Math.hypot(radial[0], radial[1], radial[2]);
    if (len <= 1e-12) return null;
    const sign = surf.convex ? 1 : -1;
    const normal: Vec3 = [(radial[0] / len) * sign, (radial[1] / len) * sign, (radial[2] / len) * sign];
    return { normal, dist: Math.abs(len - surf.radius), isCurved: true };
  }
  return null;
}

/** A vector of length 1 along `v`. */
function unitVec(v: Vec3): Vec3 {
  const l = Math.hypot(v[0], v[1], v[2]);
  return l > 0 ? [v[0] / l, v[1] / l, v[2] / l] : [0, 0, 0];
}

/** The bounds of path pieces in sketch coordinates (their samples'). */
function boundsOf(pieces: readonly PathPiece[]): { min: Vec2; max: Vec2 } {
  let min: [number, number] = [Infinity, Infinity], max: [number, number] = [-Infinity, -Infinity];
  for (const { at } of pathSamples(pieces)) min = [Math.min(min[0], at[0]), Math.min(min[1], at[1])], max = [Math.max(max[0], at[0]), Math.max(max[1], at[1])];
  return { min, max };
}

/** Whether a file was damaged so that `step` records other target bodies than it names: a step for each name (one twice is
 *  a body named by its old and its new name, which an edit may do). Only a join may name none and record some, the bodies
 *  of its sketch's face and of the face it goes to (cadops.ts targetsDecision; a coil keeps them when an edit takes its
 *  sketch): any other step that names none means every body. A log written by hand may name some and record nothing; a basic solid
 *  has no sketch and always records what it names. */
export function targetsDamaged(step: Pick<FoldedStep, "command" | "params" | "decided">): boolean {
  const made = step.decided?.["targets"], names = step.params["targets"];
  if (made === undefined) return isPrimitive(step.command) && Array.isArray(names) && names.length > 0;
  if (!Array.isArray(made) || made.some((m) => typeof m !== "string")) return true;
  if (Array.isArray(names) && names.length) return made.length !== names.length;
  return isPrimitive(step.command) || step.params["operation"] !== "join" || step.params["all_bodies_touched"] === true;
}

/** The steps that made the target bodies `step` names, as it recorded them; undefined where it recorded none, or a damaged
 *  file records others than it names (the names are read afresh then). */
export function recordedTargets(step: Pick<FoldedStep, "command" | "params" | "decided">): unknown {
  return targetsDamaged(step) ? undefined : step.decided?.["targets"];
}

/** Display tolerance in mm: fine enough for a part on screen, coarse enough to mesh a fillet quickly. */
export const MESH_TOLERANCE = 0.01;
/** A body larger than 200 mm is meshed to this share of its size: a sphere of 2 m takes minutes to mesh to 0.01 mm,
 *  which nothing can stop, and `2 m` is on the way to `2 mm` being typed. */
const MESH_SHARE = 1 / 20000;

/** Of the faces a step named on a body, the one that is `same` as face `index` of it. Two can share a centre (the walls of
 *  a tube, a disc level with the ring around it): then it is the one in that place, as a step lists a body's faces in the
 *  body's order (their numbers run on over all the bodies it changed). */
export function namedFace<F>(faces: readonly F[] | undefined, index: number, same: (f: F) => boolean): F | undefined {
  const own = faces?.[index];
  return own && same(own) ? own : faces?.find(same);
}

/** Whether two faces are the same face of a body as a step's topology names it: at the same centre, with the same normal
 *  vector the kernel reads there. The centre alone is not enough: a tube's bore and its outer wall share theirs, on the
 *  axis. Their normals there can point the same way, but the kernel's are not unit vectors on a curved face (a cylinder's
 *  is as long as its radius), so the two still differ. */
function sameFace(f: { readonly center: Vec3; readonly normal: Vec3 }, g: { readonly center: Vec3; readonly normal: Vec3 }): boolean {
  const c = Math.hypot(f.center[0] - g.center[0], f.center[1] - g.center[1], f.center[2] - g.center[2]);
  const n = Math.hypot(f.normal[0] - g.normal[0], f.normal[1] - g.normal[1], f.normal[2] - g.normal[2]);
  return c <= 1e-6 && n <= 1e-6 * Math.max(1, Math.hypot(f.normal[0], f.normal[1], f.normal[2]));
}

/** Whether two faces can lie on one surface: a plane, a cylinder, or a surface of another kind by its marks and sizes
 *  (FaceSurface). The kernel's facesShare then says whether they do. */
function sameSurface(f: FaceSurface | undefined, g: FaceSurface | undefined): boolean {
  if (!f || !g) return false;
  if (f.kind === "plane" && g.kind === "plane") {
    // Parallel planes apart are never one: a plate of many pockets has a face at each floor, and each would cost a boolean.
    // The angle allowed takes two planes read far apart off each other by this share of the distance.
    const between = sub(f.origin, g.origin);
    return Math.abs(dot(f.normal, g.normal)) > 1 - 1e-9 && Math.abs(dot(between, g.normal)) <= 1e-3 + 5e-5 * Math.hypot(...between);
  }
  if (f.kind === "cylinder" && g.kind === "cylinder") {
    const between = sub(f.origin, g.origin);
    const offAxis = dist3(between, scale(g.axis, dot(between, g.axis)));
    return Math.abs(f.radius - g.radius) <= 1e-6 && Math.abs(dot(f.axis, g.axis)) > 1 - 1e-9 && offAxis <= 1e-6;
  }
  return f.kind === "other" && g.kind === "other" && f.type === g.type && f.marks.every((p, i) => dist3(p, g.marks[i]!) <= 1e-6) && f.sizes.every((s, i) => Math.abs(s - g.sizes[i]!) <= 1e-6);
}

/** Whether runStep answers `step` before it reads a value (Replayer.runStep's early returns): its component did not
 *  build or is gone, or it edits a sketch whose Edit Sketch session was taken back or which is missing. */
function outOfScope(step: FoldedStep, folded: Folded, ctx: Ctx): boolean {
  const ownComp = step.component ?? ROOT_COMPONENT;
  if (step.command !== "component.create" && ownComp !== ROOT_COMPONENT && !ctx.components.has(ownComp)) return true;
  if (!editsSketch(step.command)) return false;
  return sessionRetracted(folded, step) || !ctx.sketches.has(String(step.params["sketch"]));
}

/** What a named driven dimension measures now: its sketch's dimension, once the sketch has it. */
function drivenValue(sketches: ReadonlyMap<string, Readonly<SketchState>>, table: ParamTable): Lookup {
  return (name) => {
    const d = drivenOf(table, name);
    if (!d) return { error: `unknown parameter \`${name}\`` };
    const sk = sketches.get(d.sketch);
    const c = sk?.model.constraints.find((x) => x.id === d.constraint);
    if (!sk || !c || !isDimension(c.kind)) return { error: `\`${name}\` is a driven dimension of sketch ${d.sketch}, measured only after it` };
    const v = measureDimension(sk.model, c.kind);
    // measureDimension gives an angle in radians; a parameter's angle is in degrees (porting guide §5).
    return isAngle(c.kind) ? { value: (v * 180) / Math.PI, dims: [0, 1, 0] } : { value: v, dims: [1, 0, 0] };
  };
}

/** The parameters' values and errors at the end of a replay (reads and replies). */
export function parameterValues(state: Pick<ReplayState, "parameters" | "sketches">): Evaluated {
  return evaluateTable(state.parameters, drivenValue(state.sketches, state.parameters));
}

/** The lookup a step's expressions read through: the table's values, worked out again only when another named driven
 *  dimension has been measured since. */
function parameterLookup(ctx: Ctx): Lookup {
  const driven = drivenValue(ctx.sketches, ctx.parameters);
  const known = ctx.parameters.driven.map((d) => {
    const v = driven(d.name);
    return "error" in v ? "-" : String(v.value);
  }).join(",");
  if (!ctx.paramValues || ctx.paramValues.known !== known) ctx.paramValues = { known, ev: evaluateTable(ctx.parameters, driven) };
  const ev = ctx.paramValues.ev;
  return (name) => ev.values.get(name) ?? noValue(ev, name);
}

/** A dimension step's decision with its value as its expression comes to now: a value edit records the decided
 *  constraint with the number of its time, and the step's expression is what the design keeps ("parameters are never
 *  frozen"). The side it recorded (`flip`) stays; a distance holds the magnitude, an angle its sign, and a reference
 *  measures it. */
function dimensionValued(step: FoldedStep, params: Record<string, unknown>): Decided {
  const decided = step.decided!;
  const d = decided["sketch"] as { primary?: string; constraints?: readonly SketchConstraint[] } | undefined;
  const v = params["value"];
  if (step.command !== "sketch.dimension" || typeof step.params["value"] !== "string" || typeof v !== "number" || !d?.primary || !Array.isArray(d.constraints)) return decided;
  const constraints = d.constraints.map((c) => {
    if (c.id !== d.primary || !isDimension(c.kind) || !("value" in c.kind)) return c;
    const value = isAngle(c.kind) ? ((c.driven ? Math.abs(v) : v) * Math.PI) / 180 : Math.abs(v);
    return { ...c, kind: { ...c.kind, value } } as SketchConstraint;
  });
  return { ...decided, sketch: { ...d, constraints } };
}
/** The component a step builds in and reads for (`"root"` or a component's stepId), after component.move_features. */
function readerOf(ctx: Ctx, step: FoldedStep): string {
  return ctx.stepComponent.get(step.stepId) ?? step.component ?? ROOT_COMPONENT;
}

/** The component the body of `maker` was in as step `step` left it; undefined where that step did not change it. */
function componentAt(ctx: Ctx, maker: string, step: string): string | undefined {
  for (const history of ctx.bodyHistory.values()) for (const h of history) if (h.step === step && h.maker === maker) return h.component;
  return undefined;
}

/** The component body `name` belongs to as it stands just before step `at` (bodyEntryAt), else as it stands now; the
 *  root for a body replay does not know (the read that wants it fails on its own). */
function componentOfBody(ctx: Ctx, name: string, at: string): string {
  return bodyEntryAt(ctx, name, at)?.component ?? ctx.bodies.get(name)?.component ?? ROOT_COMPONENT;
}

/** Whether `move`, a component move that has not run yet, takes what step `id` made, or its body of `maker`: nothing where
 *  it is going to fail. Whether it does is certain only once it has run; replay then reads again (Ctx.countedMoves). */
function moveTakes(ctx: Ctx, move: FoldedStep, id: string, maker?: string): boolean {
  const dest = moveTarget(move);
  if (ctx.failingMoves.has(move.stepId) || (dest !== ROOT_COMPONENT && !ctx.components.has(dest))) return false;
  const lists = (v: unknown, x: string | undefined): boolean => x !== undefined && Array.isArray(v) && v.includes(x);
  const features = move.params["features"];
  const takes = move.command === "component.move_features" ? lists(features, id) && (features as unknown[]).every((f) => typeof f !== "string" || ctx.onPath.has(f)) : move.command === "component.move_bodies" && lists(move.decided?.["bodies"], maker);
  if (takes) ctx.countedMoves.add(move.stepId);
  return takes;
}
/** A sketch's component and its plane there, once the waiting steps `moves` have run. It keeps its numbers, so it goes where
 *  the component's own coordinates put it, but for one drawn on a face: the move says in `decided.sketch_frames` which
 *  placement carries the plane of that face, in its own component's coordinates, into the sketch's new component: "own", none,
 *  as it goes to the face's component; "live", the one that stands there now, as for every sketch of the design itself
 *  (frames.ts); or the one that stood there when it moved. */
function sketchAfter(ctx: Ctx, moves: readonly FoldedStep[], sk: Pick<SketchState, "stepId" | "component" | "frame" | "drawnOn">): Pick<SketchState, "component" | "frame" | "drawnOn"> {
  let { component, frame, drawnOn } = sk;
  for (const move of moves) {
    if (!moveTakes(ctx, move, sk.stepId)) continue;
    component = moveTarget(move);
    const how = move.command === "component.move_features" ? (move.decided?.["sketch_frames"] as Record<string, unknown> | undefined)?.[sk.stepId] : undefined;
    const told = how === "own" || how === "live", pinned = told ? null : recordedFrame(how);
    if (!drawnOn || (!told && !pinned)) continue;
    const by = how === "live" ? relativeFrame(ctx, component, drawnOn.component, drawnOn.path) : pinned;
    drawnOn = { ...drawnOn, by };
    frame = by ? placeFrame(by, drawnOn.frame) : drawnOn.frame;
  }
  return { component, frame, ...(drawnOn ? { drawnOn } : {}) };
}
const moveTarget = (move: FoldedStep): string => (typeof move.params["component"] === "string" ? move.params["component"] : (move.component ?? ROOT_COMPONENT));

/** The component of what step `id` made (its body of `maker`), in `component` now, once the waiting steps `moves` have run. */
function componentAfter(ctx: Ctx, moves: readonly FoldedStep[], component: string, id: string, maker?: string): string {
  return moves.reduce((at, s) => (moveTakes(ctx, s, id, maker) ? moveTarget(s) : at), component);
}

/** What a construction step is when a reference of it gives nothing (datumSource). */
class DatumStop extends Error {
  constructor(readonly stop: { retracted: true } | { result: StepResult }) {
    super("a reference of a construction step gives nothing");
  }
}

/**
 * The placement that carries geometry from `source`'s own coordinates into `reader`'s (step A2, upstream
 * `component_transform_in` read live, `profile_in_frame` and `state_in_frame` at b01cd951): inv(W(reader)) · W(source),
 * W(c) being c's world transform through its first placement and its parents' first placements (occurrences.ts
 * componentWorld, upstream component_transform; the root and a component placed nowhere stand at the identity). A
 * reference's `path` names the source's placement instead of its first (frames.ts sourceWorld, upstream
 * EmbossFace::component_frame): a path that names none throws upstream's reason, which fails the step. Taken again at
 * every replay, so a read follows both placements. Null when it is the identity (one component, or two at the same
 * place): such a read is not moved, and its memo key and result are what they were before placements were read.
 */
function relativeFrame(ctx: Ctx, reader: string, source: string, path?: readonly string[]): Mat34 | null {
  if (reader === source) {
    // Upstream's default (strict_occurrence_references off): a read of the reader's own component stays an ordinary
    // one, whatever placement it names; the placement must still be there.
    if (path) sourceWorld(ctx.occurrences, source, path);
    return null;
  }
  ctx.placementsRead = true;
  const m = mulMat(invertRigid(componentWorld(ctx.occurrences, reader)), sourceWorld(ctx.occurrences, source, path));
  return isIdentityMat(m) ? null : m;
}

/** A placement as a memo key holds it (upstream hash_placement): the translation on a 1e-6 mm grid, the rotation on a
 *  1e-9 one, -0 as 0, so a move rebuilds what reads across it and rounding noise does not. */
function placementKey(m: Mat34): number[] {
  return m.map((v, i) => {
    const r = Math.round(v / (i % 4 === 3 ? 1e-6 : 1e-9));
    return r === 0 ? 0 : r;
  });
}

/** The mesh bodies of `scope` a cut leaves alone (solidScope). */
function meshesLeft(scope: readonly ResolvedBody[], targets: readonly ResolvedBody[]): ResolvedBody[] {
  return scope.filter((b) => isMeshBody(b.body) && !targets.includes(b));
}

/** What a step's memo key adds for the mesh bodies its cut leaves alone: its warning names one it comes near. */
function leftKey(ctx: Ctx, scope: BoolScope): unknown[] {
  return scope.left?.length ? [["left", scope.left.map((b) => [b.maker, ctx.stepHash.get(b.step) ?? ""])]] : [];
}

/** The bodies a boolean's warnings may name, for the names its memo keeps (renamedOutcome). */
function scopeNames(scope: BoolScope): string[] {
  return [...scope.targets, ...(scope.left ?? [])].map((b) => b.name);
}

/** A feature a pattern copies, with what it did (Applied) and the body it made, as it made it. */
interface FeatureSource {
  readonly id: string;
  /** Its number in its copies' makers (sourceNumbers). */
  readonly number: number;
  readonly command: string;
  readonly params: Readonly<Record<string, unknown>>;
  readonly applied: readonly Applied[];
  readonly body: (ResolvedBody & { readonly topology: Topology }) | null;
  /** The first body it changed or made. */
  readonly on: string | null;
  /** How the body it changed was moved since, in that body's component. */
  readonly moved: { readonly m: Mat34; readonly component: string } | null;
}

const isMakers = (on: AppliedOn): on is readonly string[] => Array.isArray(on);

/** A hole's spot, and where it ends, carried by `m`. */
function movedSpot(s: HoleSpot, m: Mat34 | null): HoleSpot {
  if (!m) return s;
  const to = s.to && (s.to.kind === "point" ? { ...s.to, point: applyPoint(m, s.to.point) } : { ...s.to, origin: applyPoint(m, s.to.origin), normal: applyDir(m, s.to.normal) });
  return { ...s, at: applyPoint(m, s.at), dir: applyDir(m, s.dir), ...(to ? { to } : {}) };
}

/** What a step whose tool applies to `scope` works on wherever a pattern applies it again. */
function appliedOn(ctx: Ctx, step: FoldedStep, { named, targets }: BoolScope): AppliedOn {
  return named ? targets.map((t) => t.maker) : { component: ctx.stepComponent.get(step.stepId) ?? step.component ?? ROOT_COMPONENT };
}

/** Half as wide as a hole is at its widest, its recess included. */
function holeRadius({ diameter, form }: HoleSpec): number {
  return Math.max(diameter / 2, form.kind === "counterbore" ? form.cbDiameter / 2 : form.kind === "countersink" ? form.csDiameter / 2 : 0);
}

/** How far a hole's tool runs on past the face it comes out of into the free `gap` ahead, so the cut leaves no film. */
function holeRunOn(gap: number, size: number): number {
  const want = Math.min(0.5, Math.max(size * 0.01, 0.1));
  const run = Number.isFinite(gap) ? Math.min(want, gap * 0.5) : want;
  return run >= 1e-4 ? run : 0;
}

/** What a step's memo key adds for the bodies it works on in other components than `from` (the frame its tool is built
 *  in): each such body's maker with the placement between the two (placementKey), and where their components are placed
 *  more than once (placementChains: placing one again moves nothing, but changes which a join may merge); none when every
 *  body is in `from`'s frame, so the key of a step within one component is what it was. */
function crossKeys(ctx: Ctx, from: string, bodies: readonly ResolvedBody[]): unknown[] {
  const out: unknown[] = [];
  for (const b of bodies) {
    const m = relativeFrame(ctx, from, b.component);
    if (m) out.push([b.maker, placementKey(m)]);
  }
  const chains = placementChains(ctx.occurrences, bodies.map((b) => b.component));
  return [...(out.length ? [["frames", out]] : []), ...(chains ? [["placed", bodies.map((b) => [b.maker, b.component]), [...chains]]] : [])];
}

/** Whether two placements are the same, as upstream's follow_mirrors judges a mirrored placement unmoved (1e-12). */
function sameMat(a: Mat34, b: Mat34): boolean {
  return a.every((v, i) => Math.abs(v - b[i]!) < 1e-12);
}

/** A path's curves read in another frame (upstream path_with_frame): planar curves and component-space 3D wires moved by
 *  `rel` (the sketch's component seen from the reader's), world-space wires by `back` (the world seen from the reader's
 *  component, as upstream's `inverse`). Each null for the identity. */
function curvesInFrame(curves: readonly PathCurve[], model: SketchModel, rel: Mat34 | null, back: Mat34 | null): PathCurve[] {
  if (!rel && !back) return [...curves];
  return curves.map((c) => {
    const m = c.wire && wireById(model, c.id)?.space === "world" ? back : rel;
    return m ? { ...c, pieces: c.pieces.map((p) => placedPiece(p, m)) } : c;
  });
}

/** A path piece moved by a rigid placement. */
function placedPiece(p: SpacePiece, m: Mat34): SpacePiece {
  switch (p.kind) {
    case "line": return { ...p, from: applyPoint(m, p.from), to: applyPoint(m, p.to) };
    case "arc": return { ...p, center: applyPoint(m, p.center), x: applyDir(m, p.x), y: applyDir(m, p.y) };
    case "bezier": return { ...p, points: p.points.map((q) => applyPoint(m, q)) };
  }
}

/** Where the world stands in component `consumer`'s frame, for a path's world-space wires: inv(W(consumer)), or null at
 *  the identity. */
function worldWiresBack(ctx: Ctx, consumer: string): Mat34 | null {
  const m = invertRigid(componentWorld(ctx.occurrences, consumer));
  return isIdentityMat(m) ? null : m;
}

/** What a pipe's or a sweep's memo key adds for the frames it reads a sketch through: none for the identity. */
function framesKey(rel: Mat34 | null, back: Mat34 | null): unknown[] {
  return rel || back ? [["frames", rel ? placementKey(rel) : null, back ? placementKey(back) : null]] : [];
}
