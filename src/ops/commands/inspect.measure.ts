// inspect.measure: the bodies' volumes, areas, centres of mass, bounding boxes and face and edge counts (upstream
// crates/engine/src/cmd/inspect.rs at 578451de). Defined here for its schemas and effects; PilotCadOps answers it with
// the checks it had before the registry (ownChecks: an unknown body is BadParams at /body listing the bodies).

import { defineCommand } from "../registry.js";
import { array, bodyRef, integer, number, object, optional, point3, text } from "../schema.js";

export const inspectMeasure = defineCommand({
  id: "inspect.measure",
  effects: "read-only",
  summary: "The bodies' measures: volume, surface area, centre of mass, bounding box, and face and edge counts.",
  params: object({ body: optional(bodyRef("one body by name; default all")) }),
  result: object({
    bodies: array(
      object({
        name: text(),
        measures: object({
          volume_mm3: number(),
          area_mm2: number(),
          center_of_mass: point3(),
          bbox: object({ min: point3(), max: point3() }),
          faces: integer(),
          edges: integer(),
        }),
      }),
    ),
  }),
  supported: ["body (one body by name; default all)"],
  rejected: [
    "items (one or two selections, a face or edge by body and point or index: length, diameter, min/max distance, angle; a later unit)",
    "names_only (list the bodies unmeasured; upstream #10402 at 22aa00d00726)",
  ],
  ownChecks: "measureRead",
});
