// The package's entry for the kernel before NuoCAD's own (`nuocad/replicad`), which a host may still choose. It needs the peer
// packages replicad and replicad-opencascadejs, and goes with them at step KM4 of
// docs/plans/2026-12-27-occt-kernel-module.md (removing replicad):
//
//   import occt from "replicad-opencascadejs/wasm?url"; // as the host's bundler has it; not needed under Node
//   void serveRuntime({}, { kernel: initReplicadKernel({ locateFile: () => occt }) });

export { initReplicadKernel, type OcctSource } from "../kernel/replicad.js";
