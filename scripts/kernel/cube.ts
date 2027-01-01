// Measures a cube of 10 mm with the kernel module in the folder NUOCAD_KERNEL_MODULE names, and fails when its volume is not
// the one given: how scripts/kernel/source-archive.sh sees that a changed line of OCCT is in the module it built.
//
//   NUOCAD_KERNEL_MODULE=<folder> node --import tsx scripts/kernel/cube.ts <mm³>

import { openModule } from "../../tests/kernel-gate/module.js";

const kernel = await openModule();
const cube = kernel.take({ op: "primitive", solid: { kind: "box", size: [10, 10, 10] }, frame: { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] } });
const { volume_mm3 } = kernel.take({ op: "measure", body: cube.body }), wanted = Number(process.argv[2]);
console.log(`module ${kernel.instance.build.id}: a cube of 10 mm has ${volume_mm3} mm³`);
if (!(Math.abs((volume_mm3 ?? NaN) - wanted) < 1e-6)) {
  console.error(`expected ${wanted}`);
  process.exitCode = 1;
}
