// sketch.export_dxf (upstream crates/engine/src/cmd/sketch_import.rs export_dxf at 578451de; dxfops.ts): a sketch as
// DXF text. NuoCAD's core writes no files, so it returns the text and is a read (`path` is refused). Defined here for its
// schemas and effects; PilotCadOps answers it with the checks it had before the registry (ownChecks: null is absent,
// `units` is read in any case, and the export gate answers before the sketch is looked up).

import { DXF_UNITS } from "../../sketch/dxf.js";
import { defineCommand } from "../registry.js";
import { flag, integer, literal, object, oneOf, optional, sketchRef, string, text } from "../schema.js";

export const sketchExportDxf = defineCommand({
  id: "sketch.export_dxf",
  effects: "read-only",
  summary: "A sketch as DXF text: its curves on one layer, or outlines and holes on their own layers, in a unit you choose.",
  params: object({
    sketch: optional(sketchRef()),
    units: optional(oneOf(DXF_UNITS, "default mm: scales the geometry and names the unit ($INSUNITS); \"design\" is mm (no document units yet); ASCII case ignored")),
    layer: optional(text(255, "the one layer's name (default \"0\"), on one line, without control characters or < > / \\ \" ' : ; ? * | = , `")),
    layers: optional(oneOf(["single", "roles"], "default single (every curve on `layer`); roles puts outer outlines on OUTLINE and holes on CUT")),
    join: optional(flag("write each profile's closed loops as one LWPOLYLINE with arc bulges instead of separate curves")),
    path: optional(literal(null, "refused unless null: NuoCAD's core writes no files; the DXF text is returned, and the app saves it")),
  }),
  result: object({ dxf: string("the DXF file's text"), entities: integer("how many entities the file holds") }),
  supported: ["sketch, units, layer, layers, join"],
  rejected: ["path (NuoCAD's core writes no files: the DXF text is returned, and the app saves it)", "curves: exact|arcs (ellipses and splines as ELLIPSE/SPLINE entities or as arcs, upstream #28258)"],
  ownChecks: "exportDxfRead",
});
