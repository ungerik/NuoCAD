// The sketch solver's file as scripts/kernel/lane-sketch.sh built it, for the scripts beside this one.

import { readFileSync } from "node:fs";
import path from "node:path";
import { SketchKernel } from "../../../src/kernel/client/sketch.js";
import { KernelSolver } from "../../../src/sketch/kernel-solver.js";

/** Without upstream's geometry kernel, which is the file NuoCAD uses: the solver asks NuoCAD's own functions for points and
 *  directions on free-form curves (kernel/sketch-curves). Or with it, to compare. */
export type Build = "solidcore" | "plain";

/** The built file; NUOCAD_SKETCH_WASM names another one. */
export function moduleFile(build: Build = "plain"): string {
  return process.env["NUOCAD_SKETCH_WASM"] ?? path.resolve(import.meta.dirname, "../../../kernel/wasm-sketch/target", build, "wasm32-unknown-unknown/release/nuocad_kernel_wasm_sketch.wasm");
}

export const loadKernel = (build?: Build): Promise<SketchKernel> => SketchKernel.load(new WebAssembly.Module(readFileSync(moduleFile(build))));

export const loadSolver = async (build?: Build): Promise<KernelSolver> => new KernelSolver(await loadKernel(build));

/** The build named `name`, the value of `--build`. */
export function buildNamed(name = "plain"): Build {
  if (name !== "solidcore" && name !== "plain") throw new Error("--build is solidcore or plain");
  return name;
}

/** The value of `--build` in `args`. */
export const buildOf = (args: readonly string[]): Build => buildNamed(args.includes("--build") ? args[args.indexOf("--build") + 1] ?? "" : undefined);
