// Every method of GeometryKernel by name, checked by the type against src/kernel/types.ts: a method added there without
// a line here fails the type check. The recorder and the harness that runs two adapters wrap exactly these.

import type { GeometryKernel } from "../../src/kernel/types.js";

export type Method = keyof GeometryKernel;

const EVERY = {
  primitive: 1, extrude: 1, boolean: 1, lumps: 1, transform: 1, faceSetTool: 1, faceSlab: 1, measure: 1, topology: 1, tessellate: 1, triangles: 1,
  edgeCurve: 1, edgePieces: 1, edgesAt: 1, edgeEnds: 1, edgeTopology: 1, faceGeometry: 1, faceSurfaces: 1, faceDescriptors: 1, facesAt: 1,
  facesAmong: 1, faceInside: 1, faceNormal: 1, faceNearest: 1, smoothFaces: 1, holds: 1, where: 1, meets: 1, distance: 1, signedDistances: 1,
  facesShare: 1, faceStays: 1, openEdges: 1,
  fillet: 1, fullRound: 1, chamfer: 1, shell: 1, draftFaces: 1, offsetFaces: 1, thicken: 1,
  sweep: 1, sweepPath: 1, screwSweep: 1, revolve: 1, revolveProfiles: 1, loftProfiles: 1, wrap: 1,
  extrudeSheet: 1, revolveSheet: 1, sweepSheet: 1, loftSheet: 1, stitch: 1, unstitch: 1, reverseFaces: 1, patchRegions: 1, patchEdges: 1,
  trim: 1, split: 1, joinLumps: 1, untrim: 1, extend: 1, ruled: 1, blend: 1, boundaryLoop: 1, boundaryNetwork: 1, surfaceCorner: 1, matchSurface: 1, fairFaces: 1,
  readStep: 1, writeStep: 1, writeStepAssembly: 1, meshToSolid: 1,
  section: 1, sectionRegions: 1, silhouette: 1,
  memoryBytes: 1,
} as const satisfies Record<Method, 1>;

export const METHODS = Object.keys(EVERY) as readonly Method[];

/** The slice the kernel gate (step KM0 of docs/plans/2026-12-27-occt-kernel-module.md) builds in the new module. The
 *  first seven are the plan's; faceSurfaces, meets and transform are what replay and the app call around them for the
 *  simplest recorded sessions to run; the last three are the plan's for measuring bodies as bytes and for one STEP file.
 *  docs/kernel-gate-km0-measuring.md says what each brings in. */
export const SLICE = ["primitive", "extrude", "boolean", "fillet", "tessellate", "measure", "topology", "faceSurfaces", "meets", "transform", "facesShare", "faceStays", "readStep"] as const satisfies readonly Method[];

export type SliceMethod = (typeof SLICE)[number];
