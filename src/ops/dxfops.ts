// sketch.export_dxf, a read (upstream crates/engine/src/cmd/sketch_import.rs export_dxf at 578451de; noundo there):
// a sketch as DXF text, with no log entry. NuoCAD's core writes no files, so `path` is refused and the app saves the
// text (right-click the sketch in the timeline › Export DXF…). The params are checked as upstream checks them; null
// is absent.

import type { SketchModel } from "../sketch/model.js";
import { DXF_UNITS, DxfProfileError, sketchDxf, type DxfExport, type DxfOptions, type DxfUnits } from "../sketch/dxf.js";
import { badParams, fail, ok, type Result } from "./errors.js";

export const EXPORT_DXF_KEYS = ["sketch", "units", "layer", "layers", "join", "path"] as const;

export interface ExportDxfParams {
  /** The sketch.create step id or the sketch's name; default the open sketch. */
  readonly sketch?: string | null;
  readonly units?: string | null;
  readonly layer?: string | null;
  readonly layers?: string | null;
  readonly join?: boolean | null;
  readonly path?: null;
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
  // The name is written (trimmed) as one DXF group value: a line break inside it would start records of its own.
  if (typeof layer === "string" && /[\u0000-\u001f\u007f]/.test(layer.trim())) return fail(badParams(ID, "/layer", "a layer name on one line, without control characters", layer));
  const layers = given("layers");
  if (layers !== undefined && (typeof layers !== "string" || !["single", "roles"].includes(layers.toLowerCase()))) return fail(badParams(ID, "/layers", '"single" or "roles"', layers));
  const join = given("join");
  if (join !== undefined && typeof join !== "boolean") return fail(badParams(ID, "/join", "true or false", join));
  const path = given("path");
  if (path !== undefined) return fail(badParams(ID, "/path", "absent: NuoCAD's core writes no files; the DXF text is returned, and the app saves it (right-click the sketch in the timeline › Export DXF…)", path));
  const sketch = given("sketch");
  if (sketch !== undefined && typeof sketch !== "string") return fail(badParams(ID, "/sketch", "a sketch's sketch.create step id or its name", sketch));
  return ok({
    ...(u !== undefined ? { units: u as DxfUnits } : {}),
    ...(typeof layer === "string" ? { layer } : {}),
    ...(typeof layers === "string" ? { layers: layers.toLowerCase() as "single" | "roles" } : {}),
    ...(join !== undefined ? { join } : {}),
  });
}

/** The DXF of sketch `model` with `opts`; a coordinate a DXF file cannot hold is refused, and so are layer roles or
 *  joined loops on a sketch whose profiles cannot be found (it is too large to trace). */
export function exportDxf(model: SketchModel, opts: DxfOptions): Result<DxfExport> {
  try {
    return ok(sketchDxf(model, opts));
  } catch (e) {
    if (e instanceof DxfProfileError) return fail(badParams(ID, opts.join ? "/join" : "/layers", `absent on this sketch: ${e.message}`, opts.join ?? opts.layers));
    if (e instanceof RangeError) return fail(badParams(ID, "/units", `a unit in which the sketch fits a DXF file (${e.message})`, opts.units ?? "mm"));
    throw e;
  }
}
