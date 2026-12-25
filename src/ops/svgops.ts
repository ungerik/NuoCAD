// sketch.insert_svg's and sketch.insert_dxf's params and reply (upstream crates/engine/src/cmd/sketch_import.rs insert
// and DrawingInserted, crates/engine/src/schema/sketch_import.rs InsertDrawingKeys, at 54dafd856a4ca349dfce7ece7446447405a3a761,
// the DXF half at 0d753a903ace19a2d8c0ddee6f98d845df70b223). The insert itself is a sketch edit (sketchops.ts applies it,
// src/sketch/drawing.ts plans it); this module checks its params as cadops.ts paramsError does for every sketch edit,
// and words its reply.
//
// Where NuoCAD differs from upstream: the core reads no files, so `path` is refused and the file's text comes as `text`
// (the app reads the file; a binary DXF comes as its bytes in base64); every key given is checked, where upstream leaves `height` next to a `width` and `scale` next
// to either unread. `plane` and `name` (the new sketch made when none is open) are checked by cadops.ts newSketchError,
// as sketch.create checks them, and insertDrawing makes the sketch.

import { emptySketch, MODEL_RANGE_MM, type Created, type SketchModel } from "../sketch/model.js";
import { MAX_DPI, MIN_DPI, planForSketch, type DrawingFormat, type SvgInsertParams } from "../sketch/drawing.js";
import { MAX_DRAWING_CHARS } from "../sketch/svg.js";
import type { SolveReport } from "../sketch/solver.js";
import { badParams, type ErrorBase } from "./errors.js";

export const INSERT_SVG_KEYS = ["text", "path", "at", "scale", "width", "height", "dpi", "size_from", "angle", "align", "tolerance", "simplify", "fixed", "plane", "name", "sketch"] as const;
/** sketch.insert_dxf's keys: sketch.insert_svg's (upstream InsertDrawingKeys, one set for both), `dpi` and `size_from:
 *  "viewbox"` refused for a DXF as upstream refuses them. */
export const INSERT_DXF_KEYS = INSERT_SVG_KEYS;

/** The two drawing inserts. */
export type InsertDrawingCommand = "sketch.insert_svg" | "sketch.insert_dxf";
export const formatOf = (command: string): DrawingFormat => (command === "sketch.insert_dxf" ? "dxf" : "svg");

/** What a refusal shows of a long text: its length. */
const brief = (v: unknown) => (typeof v === "string" && v.length > 200 ? `${v.length} characters` : v);
const given = (v: unknown) => v !== undefined && v !== null;
const finiteIn = (v: unknown, lo: number, hi: number) => typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi;

/** What is wrong with sketch.insert_svg's or sketch.insert_dxf's params (by `id`) beyond their keys (cadops.ts
 *  shapeError) and `sketch`, or null. A key set to null is the key left out. */
export function insertDrawingParamsError(id: string, p: Record<string, unknown>): ErrorBase | null {
  const dxf = formatOf(id) === "dxf";
  const text = p["text"];
  const what = dxf ? "the DXF file's text (a binary DXF: its bytes in base64)" : "the SVG file's text";
  if (typeof text !== "string" || !text || text.length > MAX_DRAWING_CHARS) return badParams(id, "/text", `${what}: a non-empty string of at most ${MAX_DRAWING_CHARS} characters`, brief(text));
  if (dxf && given(p["dpi"])) return badParams(id, "/dpi", "absent or null: `dpi` is for SVG drawings; a DXF has no pixels", p["dpi"]);
  if (dxf && p["size_from"] === "viewbox") return badParams(id, "/size_from", "\"geometry\" or absent: `size_from: viewbox` is for SVG drawings; a DXF has no sheet", p["size_from"]);
  if (given(p["path"])) return badParams(id, "/path", "absent or null: NuoCAD's core reads no files, so the app sends the file's text as `text`", brief(p["path"]));
  const at = p["at"];
  if (given(at) && !(Array.isArray(at) && at.length === 2 && at.every((x) => finiteIn(x, -MODEL_RANGE_MM, MODEL_RANGE_MM)))) return badParams(id, "/at", `[x, y] in mm within ±${MODEL_RANGE_MM}`, at);
  for (const k of ["width", "height"]) {
    const v = p[k];
    if (given(v) && !(finiteIn(v, 0, MODEL_RANGE_MM) && (v as number) > 0)) return badParams(id, `/${k}`, `a positive number (mm) of at most ${MODEL_RANGE_MM}`, v);
  }
  if (given(p["dpi"]) && !finiteIn(p["dpi"], MIN_DPI, MAX_DPI)) return badParams(id, "/dpi", `a number from ${MIN_DPI} to ${MAX_DPI} (dots per inch)`, p["dpi"]);
  if (given(p["size_from"]) && p["size_from"] !== "geometry" && p["size_from"] !== "viewbox") return badParams(id, "/size_from", "\"geometry\" or \"viewbox\"", brief(p["size_from"]));
  if (given(p["align"]) && p["align"] !== "origin" && p["align"] !== "center") return badParams(id, "/align", "\"origin\" or \"center\"", brief(p["align"]));
  const numbers: [string, string][] = [
    ["angle", "a number (degrees)"],
    ["scale", "a number (a size factor; outside 1e-9 to 1e6 it reads as 1)"],
    ["tolerance", "a number (mm within which ends join; brought inside 1e-9 to 10, and one not above 0 reads as 0.0001)"],
    ["simplify", "a number (mm on the drawing as drawn; brought inside 0 to 100)"],
  ];
  for (const [k, what] of numbers) {
    if (given(p[k]) && !finiteIn(p[k], -MODEL_RANGE_MM, MODEL_RANGE_MM)) return badParams(id, `/${k}`, `${what} within ±${MODEL_RANGE_MM}`, p[k]);
  }
  if (given(p["fixed"]) && typeof p["fixed"] !== "boolean") return badParams(id, "/fixed", "true or false", p["fixed"]);
  return null;
}

/** The params as the planner reads them (checked by insertDrawingParamsError; null is left out). */
export function drawingInsertParams(p: Record<string, unknown>): SvgInsertParams {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(p)) if (v !== null && v !== undefined) out[k] = v;
  return out as unknown as SvgInsertParams;
}

/** The reply's fields (upstream DrawingInserted) of an insert that landed: `sketch` the sketch's step id, `created_sketch`
 *  null (cadops.ts insertDrawing sets it when it made the sketch), the curves added, the texts added (none: sketch text is not ported), the
 *  points fixed (with `fixed: true`), and the sketch's solve afterwards (null when the solver did not run). */
export function insertDrawingReply(params: Record<string, unknown>, created: Created, report: SolveReport | undefined): {
  sketch: string;
  created_sketch: null;
  curves: number;
  texts: number;
  fixed?: number;
  info: { solved: boolean; dof: number } | null;
} {
  return {
    sketch: String(params["sketch"]),
    created_sketch: null,
    curves: created.curves.length,
    texts: 0,
    ...(params["fixed"] === true ? { fixed: created.constraints.length } : {}),
    info: report && report.solver !== "error" && report.dof >= 0 ? { solved: report.status === "ok", dof: report.dof } : null,
  };
}

/** What the reply warns about an insert that landed: what it left out, and a simplify cut short. `after` is the sketch
 *  with the insert's `created` in it: a long SPLINE is whole or thinned by what the sketch had room for before. */
export function insertDrawingWarnings(command: string, params: Record<string, unknown>, after: SketchModel | undefined, created: Created | undefined): readonly string[] {
  try {
    const made = new Set([...(created?.points ?? []), ...(created?.curves ?? []), ...(created?.constraints ?? [])]);
    const rest = <T extends { readonly id: string }>(xs: readonly T[]) => xs.filter((x) => !made.has(x.id));
    const before = after ? { ...after, points: rest(after.points), curves: rest(after.curves), constraints: rest(after.constraints) } : emptySketch();
    return planForSketch(before, drawingInsertParams(params), formatOf(command)).warnings;
  } catch {
    return [];
  }
}
