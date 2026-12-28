// Asks the request of a reproduction file again (SketchKernel.reproduction), on the sketch solver's file as
// scripts/kernel/lane-sketch.sh built it:
//
//   node --import tsx scripts/kernel/sketch/reproduce.ts <file> [--build solidcore|plain]
//
// It prints the failure the file was saved with and what comes of the request now, and exits with 1 when the request
// succeeds or fails in another way.

import { readFileSync } from "node:fs";
import { readReproduction, SketchKernel } from "../../../src/kernel/client/sketch.js";
import { buildOf, moduleFile } from "./built.js";

const args = process.argv.slice(2), file = args.find((a, i) => !a.startsWith("--") && args[i - 1] !== "--build");
if (!file) throw new Error("usage: reproduce.ts <file> [--build solidcore|plain]");
const { build, request, failure } = readReproduction(readFileSync(file, "utf8"));
const kernel = await SketchKernel.load(new WebAssembly.Module(readFileSync(moduleFile(buildOf(args)))));
if (kernel.build.id !== build.id) console.log(`saved by build ${build.id} (solver ${build.solver}), asked of build ${kernel.build.id} (solver ${kernel.build.solver})\n`);
const now = kernel.run(request);
console.log("saved:", JSON.stringify(failure, null, 2));
console.log("now:", JSON.stringify(now.ok ? now.value : now.failure, null, 2));
const same = !now.ok && JSON.stringify([now.failure.kind, now.failure.detail]) === JSON.stringify([failure.kind, failure.detail]);
console.log(same ? "\nIt fails the same way." : now.ok ? "\nIt succeeds." : "\nIt fails in another way.");
process.exitCode = same ? 0 : 1;
