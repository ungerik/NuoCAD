// Asks the request of a reproduction file again (SketchKernel.reproduction), on the sketch solver's file as
// scripts/kernel/lane-sketch.sh built it:
//
//   node --import tsx scripts/kernel/sketch/reproduce.ts <file> [--build solidcore|plain]
//
// It prints the failure the file was saved with and what comes of the request now, and exits with 1 when the request
// succeeds or fails in another way.

import { readFileSync } from "node:fs";
import { readReproduction } from "../../../src/kernel/client/sketch.js";
import { readFlags } from "../args.js";
import { buildNamed, loadKernel } from "./built.js";

const usage = "usage: node --import tsx scripts/kernel/sketch/reproduce.ts <file> [--build solidcore|plain]";
const { given, rest } = readFlags(usage, { "--build": true }, true);
if (rest.length !== 1) {
  console.error(usage);
  process.exit(2);
}
const { build, request, failure } = readReproduction(readFileSync(rest[0]!, "utf8"));
const kernel = await loadKernel(buildNamed(given.get("--build")?.at(-1)));
if (kernel.build.id !== build.id) console.log(`saved by build ${build.id} (solver ${build.solver}), asked of build ${kernel.build.id} (solver ${kernel.build.solver})\n`);
const now = kernel.run(request);
console.log("saved:", JSON.stringify(failure, null, 2));
console.log("now:", JSON.stringify(now.ok ? now.value : now.failure, null, 2));
const same = !now.ok && JSON.stringify([now.failure.kind, now.failure.detail]) === JSON.stringify([failure.kind, failure.detail]);
console.log(same ? "\nIt fails the same way." : now.ok ? "\nIt succeeds." : "\nIt fails in another way.");
process.exitCode = same ? 0 : 1;
