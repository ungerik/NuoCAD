// sketch.export_dxf, a read (upstream crates/engine/src/cmd/sketch_import.rs export_dxf at 578451de; noundo there):
// a sketch as DXF text, with no log entry. NuoCAD's core writes no files, so `path` is refused and the app saves the
// text (right-click the sketch in the timeline › Export DXF…); a host that writes files takes `path` through its `file`
// tool (src/ops/exportPath.ts). The params are checked as upstream checks them; null
// is absent.

import type { SketchModel } from "../sketch/model.js";
import { DXF_UNITS, DxfProfileError, DxfRangeError, sketchDxf, type DxfExport, type DxfOptions, type DxfUnits } from "../sketch/dxf.js";
import { badParams, disabled, fail, ok, type ErrorBase, type Result } from "./errors.js";
import type { StepStatus } from "./replay.js";
import { pathRefused } from "./exportPath.js";

export const EXPORT_DXF_KEYS = ["sketch", "units", "layer", "layers", "join", "path", "proceed"] as const;

export interface ExportDxfParams {
  /** The sketch.create step id or the sketch's name; default the open sketch. */
  readonly sketch?: string | null;
  readonly units?: string | null;
  readonly layer?: string | null;
  readonly layers?: string | null;
  readonly join?: boolean | null;
  /** Refused by the read (exportPath.ts): a host's file tool writes the file. */
  readonly path?: string | null;
  /** true: export although a requirement is not met (after asking the user). */
  readonly proceed?: boolean | null;
}

const ID = "sketch.export_dxf";

/** The options `params` ask for, or the refusal (upstream's checks, in its order). */
export function exportDxfOptions(params: Record<string, unknown>): Result<DxfOptions> {
  const given = (k: string) => (params[k] === null ? undefined : params[k]);
  for (const k of Object.keys(params)) if (!(EXPORT_DXF_KEYS as readonly string[]).includes(k)) return fail(badParams(ID, `/${k}`, `absent: ${ID} takes ${EXPORT_DXF_KEYS.join(", ")}`, params[k]));
  const units = given("units");
  if (units !== undefined && typeof units !== "string") return fail(badParams(ID, "/units", `a string, one of ${DXF_UNITS.join(", ")}`, units));
  const u = typeof units === "string" ? units.toLowerCase() : undefined;
  if (u !== undefined && !(DXF_UNITS as readonly string[]).includes(u)) return fail(badParams(ID, "/units", `a supported unit: ${DXF_UNITS.join(", ")}`, units));
  const layer = given("layer");
  if (layer !== undefined && typeof layer !== "string") return fail(badParams(ID, "/layer", "a string, the layer's name", layer));
  if (typeof layer === "string" && layer.length > 255) return fail(badParams(ID, "/layer", "a layer name of at most 255 characters", layer));
  // The name is written (trimmed) as one DXF group value: a line break inside it would start records of its own, and
  // CAD programs refuse a layer named with < > / \ " ' : ; ? * | = , ` (upstream DxfLayer::name_refusal, #29868).
  const refused = typeof layer === "string" ? /[\u0000-\u001f\u007f-\u009f<>/\\"':;?*|=,`]/.exec(layer.trim())?.[0] : undefined;
  if (refused !== undefined) return fail(badParams(ID, "/layer", `a DXF layer name: it holds ${JSON.stringify(refused)}; use letters, digits, spaces and - _ . $ ( ) # +`, layer));
  const layers = given("layers");
  if (layers !== undefined && (typeof layers !== "string" || !["single", "roles"].includes(layers.toLowerCase()))) return fail(badParams(ID, "/layers", '"single" or "roles"', layers));
  const join = given("join");
  if (join !== undefined && typeof join !== "boolean") return fail(badParams(ID, "/join", "true or false", join));
  const path = given("path");
  if (path !== undefined) return fail(typeof path === "string" ? pathRefused(ID, path) : badParams(ID, "/path", "absent or null: a file to write goes to the host's `file` tool", path));
  const proceed = given("proceed");
  if (proceed !== undefined && typeof proceed !== "boolean") return fail(badParams(ID, "/proceed", "true or false: true exports although a requirement is not met", proceed));
  const sketch = given("sketch");
  if (sketch !== undefined && typeof sketch !== "string") return fail(badParams(ID, "/sketch", "a sketch's sketch.create step id or its name", sketch));
  return ok({
    ...(u !== undefined ? { units: u as DxfUnits } : {}),
    ...(typeof layer === "string" ? { layer } : {}),
    ...(typeof layers === "string" ? { layers: layers.toLowerCase() as "single" | "roles" } : {}),
    ...(join !== undefined ? { join } : {}),
  });
}

/** The steps that keep a design from exporting (docs/design.md, the failure table and open question 7: export is refused
 *  while any step is unbuildable, listing them): failed, in conflict, or skipped behind one that is. */
export function unbuildableSteps(steps: readonly { readonly stepId: string; readonly command: string; readonly status: StepStatus; readonly intent?: string }[]): string[] {
  return steps.filter((s) => s.status === "failed" || s.status === "conflict" || s.status === "skipped").map((s) => `${s.command} ${s.stepId}${s.intent ? ` ("${s.intent}")` : ""} ${s.status}`);
}

/** The refusal of export `id` (default sketch.export_dxf) while steps are unbuildable, naming them; null when every step
 *  builds. file.save_mesh answers with it too. */
export function exportGateError(steps: Parameters<typeof unbuildableSteps>[0], id = ID): ErrorBase | null {
  const broken = unbuildableSteps(steps);
  if (!broken.length) return null;
  const shown = broken.slice(0, 10).join("; ") + (broken.length > 10 ? `; and ${broken.length - 10} more` : "");
  return disabled(id, `export is refused while steps do not build: ${shown}`, "amend, resolve or delete the steps listed");
}

/** The DXF of sketch `model` with `opts`; a coordinate a DXF file cannot hold is refused, and so are layer roles or
 *  joined loops on a sketch whose profiles cannot be found (it is too large to trace). */
export function exportDxf(model: SketchModel, opts: DxfOptions): Result<DxfExport> {
  try {
    return ok(sketchDxf(model, opts));
  } catch (e) {
    if (e instanceof DxfProfileError) return fail(badParams(ID, opts.join ? "/join" : "/layers", `absent on this sketch: ${e.message}`, opts.join ?? opts.layers));
    if (e instanceof DxfRangeError) return fail(badParams(ID, "/units", `a unit in which the sketch fits a DXF file (${e.message})`, opts.units ?? "mm"));
    throw e;
  }
}
