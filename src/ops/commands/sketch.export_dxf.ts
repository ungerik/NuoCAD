// sketch.export_dxf (upstream crates/engine/src/cmd/sketch_import.rs export_dxf at 578451de; dxfops.ts): a sketch as
// DXF text. NuoCAD's core writes no files, so it returns the text and is a read (`path` is refused; a host's `file` tool
// takes it, src/ops/exportPath.ts). Defined here for its
// schemas and effects; DesignOps answers it with the checks it had before the registry (ownChecks: null is absent,
// `units` is read in any case, and the export gate answers before the sketch is looked up).

import { DXF_UNITS } from "../../sketch/dxf.js";
import { defineCommand } from "../registry.js";
import { unmetRow } from "../requirement-params.js";
import { EXPORT_PATH } from "../exportPath.js";
import { array, flag, integer, nullable, object, oneOf, optional, sketchRef, string, text } from "../schema.js";

export const sketchExportDxf = defineCommand({
  id: "sketch.export_dxf",
  effects: "read-only",
  summary: "A sketch as DXF text: its curves on one layer, or outlines and holes on their own layers, in a unit you choose.",
  params: object({
    sketch: optional(sketchRef()),
    units: optional(oneOf(DXF_UNITS, "default mm: scales the geometry and names the unit ($INSUNITS); \"design\" is the unit the design is shown in (document.units); ASCII case ignored")),
    layer: optional(text(255, "the one layer's name (default \"0\"), on one line, without control characters or < > / \\ \" ' : ; ? * | = , `")),
    layers: optional(oneOf(["single", "roles"], "default single (every curve on `layer`); roles puts outer outlines on OUTLINE and holes on CUT")),
    join: optional(flag("write each profile's closed loops as one LWPOLYLINE with arc bulges instead of separate curves, the ends that run on past a loop beside it")),
    path: optional(nullable(text(1000, EXPORT_PATH))),
    proceed: optional(nullable(flag("true: export although a requirement fails, conflicts or is unknown (ask the user first); without it such an export returns nothing and lists them (requirements_not_met)"))),
  }),
  result: object({ dxf: string("the DXF file's text"), entities: integer("how many entities the file holds"), requirements_unmet: optional(array(unmetRow, {}, "with proceed: the requirements the file went out with unmet")) }),
  supported: ["sketch, units, layer, layers, join", "proceed (NuoCAD's: the export warning for requirements not met)", "path through the `file` tool of a host that writes files (nuocad-mcp): a .dxf file inside its directory"],
  rejected: ["curves: exact|arcs (ellipses and splines as ELLIPSE/SPLINE entities or as arcs, upstream #28258)"],
  ownChecks: "exportDxfRead",
});
