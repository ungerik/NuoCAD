// Solidcraft design documents written by hand, and what NuoCAD makes of them (tests/solidcraft-import.test.ts,
// tests/solidcraft-features.test.ts).

import { strToU8 } from "fflate";
import { DesignOps } from "../src/ops/cadops.js";
import type { SketchSolver } from "../src/sketch/solver.js";
import { convertSolidcraft } from "../src/solidcraftImport/convert.js";
import { readSolidcraftFile } from "../src/solidcraftImport/file.js";
import { kernel, solver } from "./support.js";

export type Json = Record<string, unknown>;

export const box = (id: number, name: string, corner: number[], size: number[], over: Json = {}): Json => ({ id, type: "box", name: `Box${id}`, corner, length: String(size[0]), width: String(size[1]), height: String(size[2]), operation: "new_body", body_names: [name], suppressed: false, ...over });

/** A sketch of closed outlines, each through its points: the curves are `l0`, `l1`… in order. */
export function outlines(id: number, plane: Json, ...loops: number[][][]): Json {
  const points: Json[] = [{ id: "origin", pos: [0, 0], fixed: true }], curves: Json[] = [];
  for (const loop of loops) {
    const first = points.length;
    loop.forEach((pos, i) => {
      points.push({ id: `p${points.length - 1}`, pos, fixed: false });
      curves.push({ id: `l${curves.length}`, type: "line", a: first + i, b: first + ((i + 1) % loop.length), construction: false });
    });
  }
  return { id, type: "sketch", name: `Sketch${id}`, plane, sketch: { points, curves, constraints: [] } };
}
export const square = (x: number, y: number, side: number): number[][] => [[x, y], [x + side, y], [x + side, y + side], [x, y + side]];
export const XY = { type: "origin", name: "XY" };

export const extrude = (id: number, sketch: number, extent: Json, name: string, over: Json = {}): Json => ({ id, type: "extrude", name: `Extrude${id}`, sketch, profiles: { type: "all" }, extent: { distance: "0", direction: "positive", ...extent }, operation: "new_body", body_names: [name], suppressed: false, ...over });

export const documentOf = (features: Json[], over: Json = {}): Uint8Array => strToU8(JSON.stringify({ format: "solidcraft/102", name: "made", units: "mm", params: [], features, ...over }));

export async function converted(bytes: Uint8Array, by: SketchSolver = solver) {
  const read = readSolidcraftFile(bytes);
  if (!read.ok) throw new Error(read.what);
  const ops = new DesignOps(kernel, by);
  const report = await convertSolidcraft(read.file, ops, kernel);
  const measures = Object.fromEntries(ops.displayBodies().map((b) => [b.name, kernel.take({ op: "measure", body: b.body })]));
  const volumes = Object.fromEntries(Object.entries(measures).map(([name, m]) => [name, m.volume_mm3]));
  /** The steps by command, in order. */
  const steps = (command: string) => ops.getState().steps.filter((s) => s.command === command);
  return { ops, report, measures, volumes, steps };
}
