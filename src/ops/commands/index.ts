// The command definitions (docs/plans/2026-11-21-agent-interface.md, stage 1): an explicit list, no directory scan,
// so a bundler sees every one. Importing this module loads no WASM and touches no DOM (scripts/gen-catalogue.ts
// imports it). The map by id lives here rather than in registry.ts, which the definitions import.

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
import { fileSaveMesh } from "./file.save_mesh.js";
import { fileExportStep } from "./file.export_step.js";
import { fileInsertStep } from "./file.insert_step.js";
import { fileInsertMesh } from "./file.insert_mesh.js";
import { fileStlToStep } from "./file.stl_to_step.js";
import { inspectClearance } from "./inspect.clearance.js";
import { inspectDistanceToBody } from "./inspect.distance_to_body.js";
import { inspectEdges } from "./inspect.edges.js";
import { inspectGap } from "./inspect.gap.js";
import { inspectInterference } from "./inspect.interference.js";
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
import { sketchDrawingBounds } from "./sketch.drawing_bounds.js";
import { sketchExportDxf } from "./sketch.export_dxf.js";
import { sketchInspect } from "./sketch.inspect.js";
import { sketchSolve } from "./sketch.solve.js";
import { sketchSolverReport } from "./sketch.solver_report.js";
import { sketchPicture } from "./sketch.picture.js";
import { sketchSweep } from "./sketch.sweep.js";

export const DEFINITIONS: readonly AnyCommandDef[] = [
  sketchInspect,
  sketchSolve,
  sketchSolverReport,
  sketchSweep,
  inspectMeasure,
  sketchExportDxf,
  sketchDrawingBounds,
  fileSave,
  docOpen,
  docLink,
  docOpenLink,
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
];

const registry = new Map<string, AnyCommandDef>(DEFINITIONS.map((d) => [d.id, d]));

/** Every definition by its id: NuoCAD's own, then those extensions registered (registerExtension). */
export const REGISTRY: ReadonlyMap<string, AnyCommandDef> = registry;

/** The extensions registered, by id. */
const extensions = new Map<string, ExtensionDef>();
let registrations = DEFINITIONS.length;
const listeners = new Set<(count: number) => void>();

/** How many commands were registered, NuoCAD's own included: a client keeps the command list it got per count. */
export function registryCount(): number {
  return registrations;
}

/** Calls `listen` with the new count after each registration. Returns the call that stops it. */
export function onRegistered(listen: (count: number) => void): () => void {
  listeners.add(listen);
  return () => void listeners.delete(listen);
}

/**
 * Registers an extension's commands (steps, reads, external commands) in this process, where its runtime runs: an
 * embedding app calls it in its worker before serving the runtime, so the first document can use them. Every runtime of
 * the process sees them, and each pushes the new count to its clients, whose tool descriptions refresh. Throws on a
 * malformed extension or an id already registered: nothing of it is registered then.
 */
export function registerExtension(ext: ExtensionDef): void {
  const bad = extensionError(ext);
  if (bad) throw new Error(bad);
  if (extensions.has(ext.id)) throw new Error(`extension ${ext.id} is registered already (version ${extensions.get(ext.id)!.version})`);
  const taken = ext.commands.find((d) => registry.has(d.id));
  if (taken) throw new Error(`command ${taken.id} is registered already`);
  extensions.set(ext.id, ext);
  for (const def of ext.commands) registry.set(def.id, { ...def, extension: { id: ext.id, version: ext.version } });
  registrations += ext.commands.length;
  for (const listen of [...listeners]) listen(registrations);
}

/** The extensions registered in this process. */
export function registeredExtensions(): readonly { id: string; version: string }[] {
  return [...extensions.values()].map((e) => ({ id: e.id, version: e.version }));
}
