// The package's kernel entry (`nuocad/kernel`): OpenCascade through NuoCAD's own kernel module, for a host that models shapes
// of its own beside NuoCAD's designs. It is the instance the CAD runtime of the same process or worker runs on, so the file
// loads once, and a session apart, so nothing a host builds or frees touches a design:
//
//   const session = (await loadKernel()).open();
//   const box = session.run({ op: "primitive", solid: { kind: "box", size: [10, 20, 30] }, frame });
//   if (box.ok) session.run({ op: "measure", body: box.value.body });
//   session.close(); // frees its bodies
//
// docs/kernel-api.md describes the requests, who frees a body, and what a failure says.

export { loadKernel, type KernelSource } from "../kernel/load-module.js";
export type { AnswerTo, Crash, KernelInstance, KernelResult, KernelSession } from "../kernel/client/instance.js";
export type * from "../kernel/generated/api.js";
