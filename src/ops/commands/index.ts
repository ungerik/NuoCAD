// The command definitions (docs/plans/2026-11-21-agent-interface.md, stage 1): an explicit list, no directory scan,
// so a bundler sees every one. Importing this module loads no WASM and touches no DOM (scripts/gen-catalogue.ts
// imports it). The map by id lives here rather than in registry.ts, which the definitions import.

import { documentInspect, documentRevision, documentUnits } from "./document.inspect.js";
import { editCheckpoint, editRestoreCheckpoint } from "./edit.checkpoint.js";
import { BODY_STEP_COMMANDS } from "./bodySteps.js";
import { browserReparent, componentCopyBodies, occurrenceAlign, occurrenceBomType } from "./placing.js";
import { browserFind, browserShowHiddenAt } from "./browser.js";
import { componentApplyPosition, componentCapturePosition, componentDeletePosition, componentPositions, componentUnlock, jointCreate, jointDelete, jointList, jointRigidGroup, jointSolve, occurrenceDrag } from "./joints.js";
import { viewDelete, viewFrame, viewList, viewNormalTo, viewSave, viewStatusDetails } from "./view.js";
import { inspectColoredComponents, inspectControlNet, inspectCurvatureComb, inspectOverhang, inspectSurfaceTypes } from "./inspect.surfaces.js";
import { bodyRename, timelineEdit, timelineExportScript, timelineInspect, timelinePaste, timelineRename } from "./recipe.js";
import { sketchCopy, sketchPaste } from "./sketchCopy.js";
import { solidConvertBlend } from "./solid.convert_blend.js";
import { viewNavigate } from "./view.navigate.js";
import { bodyRemoveHistory, editTry, fileRevertSaved, timelineCompareSaved, timelineDelete, timelineMoveToGroup, timelineResults, timelineRollTo, timelineUseRebuilt } from "./history.js";
import { timelineRollback, timelineRollToEnd, timelineRollToStart, timelineStepBack, timelineStepForward } from "./marker.js";
import { timelineComputeAll, timelineDependents, timelineReorderMany, timelineSuppress } from "./timeline.js";
import type { RegisteredImporter } from "../../formats/convert.js";
import { extensionError, type AnyCommandDef, type ExtensionDef } from "../registry.js";
import { inspectCenterOfMass } from "./inspect.center_of_mass.js";
import { materialDirectional, materialInspect, materialList, materialValidate } from "./material.js";
import { appearanceChain, appearanceCopy, appearanceFavorite, appearanceLibrary, appearanceList, appearancePaint, appearancePickUp } from "./appearance.js";
import { componentList } from "./component.list.js";
import { componentApplyLinkUpdate, componentBreakLink, componentLinks, componentRelink, componentUpdateLinks } from "./component.links.js";
import { componentProperties } from "./component.properties.js";
import { componentMetadata } from "./component.metadata.js";
import { assemblyBom } from "./assembly.bom.js";
import { occurrenceProperties } from "./occurrence.properties.js";
import { documentMetadata } from "./document.metadata.js";
import { docOpen, fileSave } from "./file.js";
import { docLink, docOpenLink } from "./link.js";
import { docRecover, docRecoveryDiscard, docRecoveryList } from "./recovery.js";
import { fileSaveMesh } from "./file.save_mesh.js";
import { fileExportStep } from "./file.export_step.js";
import { fileInsertStep } from "./file.insert_step.js";
import { fileInsertMesh } from "./file.insert_mesh.js";
import { fileExportFaceDxf } from "./file.export_face_dxf.js";
import { fileStlToStep } from "./file.stl_to_step.js";
import { fileVerifyExport } from "./file.verify_export.js";
import { componentEditInPlace, componentPasteFromDesign, inspectWhereUsed } from "./otherDesigns.js";
import { componentCopies, componentExtract, componentInsertDesign, componentLinkMode, componentReplaceWithLink, componentSetLinkParameters, filePackage } from "./linked.js";
import { inspectClearance } from "./inspect.clearance.js";
import { inspectDistanceToBody } from "./inspect.distance_to_body.js";
import { inspectEdges } from "./inspect.edges.js";
import { inspectGap } from "./inspect.gap.js";
import { inspectInterference } from "./inspect.interference.js";
import { modelBodyFeatures, modelEdges, modelFaces, modelMesh, modelSelect, modelThreads } from "./model.js";
import { inspectHoles, inspectHoleStacks } from "./inspect.holes.js";
import { solidLoftHandles } from "./solid.loft.handles.js";
import { documentCertifyGeometry } from "./document.certify_geometry.js";
import { inspectAccessibility, inspectCurvatureMap, inspectDraft } from "./inspect.analysis.js";
import { inspectClassifyPoints, inspectContinuity, inspectFaceKernelInfo, inspectMinimumRadius, inspectThickness } from "./inspect.faces.js";
import { inspectFreeOccurrences, inspectSweepClearance } from "./inspect.placed.js";
import { inspectToleranceStack } from "./inspect.tolerance_stack.js";
import { requirementList } from "./requirement.list.js";
import { exprEvaluate, parametersComplete, parametersExport, parametersGraph, parametersList, parametersUsers } from "./parameters.js";
import { intendedContactList } from "./assembly.intended_contact.list.js";
import { inspectCompare } from "./inspect.compare.js";
import { inspectCompareDesigns } from "./inspect.compare_designs.js";
import { inspectComparePicture } from "./inspect.compare_picture.js";
import { inspectMeasure } from "./inspect.measure.js";
import { inspectParameterSweep, inspectParameterVariants } from "./inspect.parameter_sweep.js";
import { inspectSectionList, inspectSectionMeasure } from "./inspect.section.js";
import { inspectSilhouette } from "./inspect.silhouette.js";
import { sketchCircleTangent, sketchGroupEdit, sketchLineType, sketchOffsetBreak, sketchRectangleEdgeCenter, sketchSlotArc, sketchSplineEdit, sketchText } from "./sketchShapes.js";
import { sketchAlongAxis, sketchBlendCurve, sketchConic, sketchConstructionLine, sketchDetachPoint, sketchDimensionTolerance, sketchEquationCurve, sketchFreezeLink, sketchGroupMake, sketchGroupUngroup, sketchHelix, sketchIntersectionCurve, sketchMergeLines, sketchMovePoints, sketchOnPlane, sketchPointDivide, sketchProjectToSurface, sketchRemoveLink, sketchRepairLink, sketchSplineFitTolerance, sketchSplineReverse, sketchTransform, sketchUnlinkCurveGroup, sketchUpdateReferences } from "./sketchEdits.js";
import { sketchAutoConstrainFromDatum, sketchFitCurvesToSection, sketchGroupOpen, sketchLooseEndsTie, sketchPierce, sketchReplace, sketchSplineHandles, sketchToggleDiameter } from "./sketchAgentEdits.js";
import { sketchConstrainer, sketchSectionDeviation } from "./sketchAgentReads.js";
import { sketchChain, sketchLooseEnds, sketchReferences } from "./sketchReads.js";
import { sketchDrawingBounds } from "./sketch.drawing_bounds.js";
import { sketchExportDxf } from "./sketch.export_dxf.js";
import { sketchInspect } from "./sketch.inspect.js";
import { sketchSolve } from "./sketch.solve.js";
import { inspectFailureReport } from "./inspect.failure_report.js";
import { sketchSolverReport } from "./sketch.solver_report.js";
import { sketchPicture } from "./sketch.picture.js";
import { sketchSweep } from "./sketch.sweep.js";

export const DEFINITIONS: readonly AnyCommandDef[] = [
  sketchInspect,
  sketchSolve,
  inspectFailureReport,
  sketchSolverReport,
  sketchSweep,
  inspectMeasure,
  sketchExportDxf,
  sketchDrawingBounds,
  fileSave,
  docOpen,
  docLink,
  docOpenLink,
  docRecoveryList,
  docRecover,
  docRecoveryDiscard,
  fileSaveMesh,
  fileExportStep,
  fileInsertStep,
  fileInsertMesh,
  fileStlToStep,
  documentMetadata,
  inspectClearance,
  inspectGap,
  inspectEdges,
  inspectDistanceToBody,
  inspectInterference,
  requirementList,
  intendedContactList,
  componentList,
  componentLinks,
  componentUpdateLinks,
  componentRelink,
  componentApplyLinkUpdate,
  componentBreakLink,
  componentProperties,
  componentMetadata,
  assemblyBom,
  occurrenceProperties,
  parametersList,
  parametersUsers,
  parametersGraph,
  parametersExport,
  parametersComplete,
  exprEvaluate,
  appearanceLibrary,
  appearanceList,
  appearanceChain,
  appearanceCopy,
  appearancePickUp,
  appearancePaint,
  appearanceFavorite,
  materialList,
  materialInspect,
  materialValidate,
  materialDirectional,
  inspectCenterOfMass,
  inspectSilhouette,
  inspectSectionList,
  inspectSectionMeasure,
  inspectComparePicture,
  inspectCompare,
  inspectCompareDesigns,
  inspectParameterSweep,
  inspectParameterVariants,
  sketchPicture,
  documentInspect,
  documentRevision,
  documentUnits,
  editCheckpoint,
  editRestoreCheckpoint,
  timelineSuppress,
  timelineReorderMany,
  timelineDependents,
  timelineComputeAll,
  timelineRollback,
  timelineStepBack,
  timelineStepForward,
  timelineRollToStart,
  timelineRollToEnd,
  editTry,
  timelineDelete,
  timelineRollTo,
  timelineMoveToGroup,
  timelineResults,
  timelineCompareSaved,
  timelineUseRebuilt,
  fileRevertSaved,
  bodyRemoveHistory,
  browserFind,
  browserShowHiddenAt,
  viewFrame,
  viewNormalTo,
  viewSave,
  viewList,
  viewDelete,
  viewStatusDetails,
  inspectCurvatureMap,
  inspectDraft,
  inspectAccessibility,
  documentCertifyGeometry,
  solidLoftHandles,
  modelFaces,
  modelEdges,
  modelSelect,
  modelThreads,
  modelBodyFeatures,
  modelMesh,
  inspectHoles,
  inspectHoleStacks,
  inspectToleranceStack,
  inspectClassifyPoints,
  inspectFaceKernelInfo,
  inspectContinuity,
  inspectMinimumRadius,
  inspectThickness,
  inspectFreeOccurrences,
  inspectSweepClearance,
  ...BODY_STEP_COMMANDS,
  browserReparent,
  componentCopyBodies,
  occurrenceAlign,
  occurrenceBomType,
  fileExportFaceDxf,
  fileVerifyExport,
  componentInsertDesign,
  componentSetLinkParameters,
  componentLinkMode,
  componentCopies,
  componentReplaceWithLink,
  componentExtract,
  filePackage,
  sketchChain,
  sketchLooseEnds,
  sketchReferences,
  sketchMergeLines,
  sketchMovePoints,
  sketchDetachPoint,
  sketchUnlinkCurveGroup,
  sketchSplineReverse,
  sketchSplineFitTolerance,
  sketchBlendCurve,
  sketchConstructionLine,
  sketchDimensionTolerance,
  sketchConic,
  sketchEquationCurve,
  sketchPointDivide,
  sketchGroupMake,
  sketchGroupUngroup,
  sketchTransform,
  sketchAlongAxis,
  sketchOnPlane,
  sketchHelix,
  sketchIntersectionCurve,
  sketchProjectToSurface,
  sketchFreezeLink,
  sketchRemoveLink,
  sketchRepairLink,
  sketchUpdateReferences,
  jointCreate,
  jointRigidGroup,
  jointDelete,
  jointList,
  jointSolve,
  occurrenceDrag,
  componentUnlock,
  componentCapturePosition,
  componentApplyPosition,
  componentDeletePosition,
  componentPositions,
  componentEditInPlace,
  componentPasteFromDesign,
  inspectWhereUsed,
  sketchToggleDiameter,
  sketchLooseEndsTie,
  sketchAutoConstrainFromDatum,
  sketchPierce,
  sketchSplineHandles,
  sketchGroupOpen,
  sketchFitCurvesToSection,
  sketchReplace,
  sketchConstrainer,
  sketchSectionDeviation,
  viewNavigate,
  inspectSurfaceTypes,
  inspectColoredComponents,
  inspectOverhang,
  inspectControlNet,
  inspectCurvatureComb,
  timelineInspect,
  timelineEdit,
  timelineRename,
  timelineExportScript,
  timelinePaste,
  bodyRename,
  solidConvertBlend,
  sketchLineType,
  sketchCircleTangent,
  sketchSlotArc,
  sketchRectangleEdgeCenter,
  sketchOffsetBreak,
  sketchGroupEdit,
  sketchSplineEdit,
  sketchText,
  sketchCopy,
  sketchPaste,
];

const registry = new Map<string, AnyCommandDef>(DEFINITIONS.map((d) => [d.id, d]));

/** Every definition by its id: NuoCAD's own, then those extensions registered (registerExtension). */
export const REGISTRY: ReadonlyMap<string, AnyCommandDef> = registry;

/** The extensions registered, by id. */
const extensions = new Map<string, ExtensionDef>();
let registrations = DEFINITIONS.length;
const listeners = new Set<(count: number) => void>();

/** How many commands and file importers were registered, NuoCAD's own included: a client keeps the lists it got per
 *  count. */
export function registryCount(): number {
  return registrations;
}

/** Calls `listen` with the new count after each registration. Returns the call that stops it. */
export function onRegistered(listen: (count: number) => void): () => void {
  listeners.add(listen);
  return () => void listeners.delete(listen);
}

/**
 * Registers an extension's commands (steps, reads, external commands) and file importers in this process, where its runtime runs: an
 * embedding app calls it in its worker before serving the runtime, so the first document can use them. Every runtime of
 * the process sees them, and each pushes the new count to its clients, whose tool descriptions refresh. Throws on a
 * malformed extension or an id already registered: nothing of it is registered then.
 */
export function registerExtension(ext: ExtensionDef): void {
  const bad = extensionError(ext);
  if (bad) throw new Error(bad);
  if (extensions.has(ext.id)) throw new Error(`extension ${ext.id} is registered already (version ${extensions.get(ext.id)!.version})`);
  const commands = ext.commands ?? [];
  const taken = commands.find((d) => registry.has(d.id));
  if (taken) throw new Error(`command ${taken.id} is registered already`);
  const known = registeredImporters();
  const read = ext.importers?.find((x) => known.some((k) => k.importer.format === x.format));
  if (read) throw new Error(`file format ${read.format} is read already, by ${known.find((k) => k.importer.format === read.format)!.by.id}`);
  extensions.set(ext.id, ext);
  for (const def of commands) registry.set(def.id, { ...def, extension: { id: ext.id, version: ext.version } });
  registrations += commands.length + (ext.importers?.length ?? 0);
  for (const listen of [...listeners]) listen(registrations);
}

/** The extensions registered in this process. */
export function registeredExtensions(): readonly { id: string; version: string }[] {
  return [...extensions.values()].map((e) => ({ id: e.id, version: e.version }));
}

/** The file importers of the extensions registered in this process, with the extension each came with. */
export function registeredImporters(): readonly RegisteredImporter[] {
  return [...extensions.values()].flatMap((e) => (e.importers ?? []).map((importer) => ({ importer, by: { id: e.id, version: e.version } })));
}
