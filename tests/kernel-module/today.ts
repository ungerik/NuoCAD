// Today's adapter for the checks that hold the module to it or hand its bodies over. tests/support.ts has the module
// since step KM3 (the switch) of docs/plans/2026-12-27-occt-kernel-module.md. It goes with the adapter, at step KM4.

import { initReplicadKernel } from "../../src/kernel/replicad.js";

export const today = await initReplicadKernel();
