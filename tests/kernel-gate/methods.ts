// The methods of GeometryKernel that the recorder and the harness that runs two adapters put their own in place of: those
// that are requests (src/kernel/requests.ts). `memoryBytes` is none.

import { METHODS, type Method } from "../../src/kernel/requests.js";

export { METHODS, type Method };

/** The slice the kernel gate (step KM0 of docs/plans/2026-12-27-occt-kernel-module.md) builds in the new module. The
 *  first seven are the plan's; faceSurfaces, meets and transform are what replay and the app call around them for the
 *  simplest recorded sessions to run; the last three are the plan's for measuring bodies as bytes and for one STEP file.
 *  docs/kernel-gate-km0-measuring.md says what each brings in. */
export const SLICE = ["primitive", "extrude", "boolean", "fillet", "tessellate", "measure", "topology", "faceSurfaces", "meets", "transform", "facesShare", "faceStays", "readStep"] as const satisfies readonly Method[];

export type SliceMethod = (typeof SLICE)[number];
