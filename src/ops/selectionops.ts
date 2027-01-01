// Adapted from solidcraft crates/engine/src/cmd/delete.rs (selection.delete) and crates/ui-egui/src/delete.rs at
// 0d753a903ace19a2d8c0ddee6f98d845df70b223 (MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md).
//
// selection.delete, the part NuoCAD has ported: the canvases it names (`canvases`, ids or names), as upstream deletes
// them, each a canvas.delete inside the one change, a locked canvas left where it is with its reason in `skipped`
// (#12310), and the whole call refused when nothing is left to delete. The keys upstream's app sends with nothing in them
// (empty `items`, `occurrences`, `joints`, …, `all_bodies: false`) are taken; anything in them is refused, naming the
// command that does it in NuoCAD (retract for a feature, sketch.delete for sketch entities), until those parts are
// ported. cadops.ts runs it; this file checks its params.

import { MAX_ID_CHARS } from "../log/document.js";
import { badParams, type ErrorBase } from "./errors.js";

export const SELECTION_DELETE_KEYS = ["canvases", "items", "components", "occurrences", "point_clouds", "joints", "all_bodies", "preserve_projection_link", "dry_run"] as const;

/** Upstream's bound on a list `keys` reads (delete.rs keys: `take(10_000)`; NuoCAD refuses a longer one). */
export const MAX_DELETE_KEYS = 10_000;

/** The lists selection.delete takes only empty, with what deletes such things in NuoCAD. */
const NOT_PORTED: Readonly<Record<string, string>> = {
  items: "a feature is deleted with retract (the timeline's Delete), sketch entities with sketch.delete",
  components: "components are not ported",
  occurrences: "occurrences are not ported",
  point_clouds: "point clouds are not ported",
  joints: "a joint is deleted with joint.delete",
};

const given = (v: unknown) => v !== undefined && v !== null;

/** What is wrong with selection.delete's params beyond their keys (cadops.ts shapeError), or null. */
export function selectionDeleteError(p: Record<string, unknown>): ErrorBase | null {
  const id = "selection.delete";
  const canvases = p["canvases"];
  if (given(canvases)) {
    if (!Array.isArray(canvases) || canvases.length > MAX_DELETE_KEYS) return badParams(id, "/canvases", `a list of at most ${MAX_DELETE_KEYS} canvases, each its canvas.insert step id or its name`, Array.isArray(canvases) ? `${canvases.length} canvases` : canvases);
    const bad = canvases.findIndex((c) => !(typeof c === "string" && c.length > 0 && c.length <= MAX_ID_CHARS));
    if (bad >= 0) return badParams(id, `/canvases/${bad}`, "a canvas: its canvas.insert step id or its name", canvases[bad]);
  }
  for (const [k, why] of Object.entries(NOT_PORTED)) {
    const v = p[k];
    if (!given(v)) continue;
    if (!Array.isArray(v)) return badParams(id, `/${k}`, "a list", v);
    if (v.length) return badParams(id, `/${k}`, `an empty list: NuoCAD's selection.delete deletes canvases only so far (${why})`, `${v.length} entries`);
  }
  if (given(p["all_bodies"]) && p["all_bodies"] !== false) return badParams(id, "/all_bodies", "false or absent: NuoCAD's selection.delete deletes canvases only so far (a body goes with a retract of the step that made it)", p["all_bodies"]);
  for (const k of ["preserve_projection_link", "dry_run"]) if (given(p[k]) && typeof p[k] !== "boolean") return badParams(id, `/${k}`, "true or false", p[k]);
  return null;
}
