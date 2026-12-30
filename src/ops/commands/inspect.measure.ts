// inspect.measure: the bodies' volumes, areas, centres of mass, bounding boxes and face and edge counts (upstream
// crates/engine/src/cmd/inspect.rs at 578451de). Defined here for its schemas and effects; PilotCadOps answers it with
// the checks it had before the registry (ownChecks: an unknown body is BadParams at /body listing the bodies).
// count_only, limit and offset (upstream 711a833fe1 at b01cd9515700) count or page the matching bodies; body_count is in
// every reply, as upstream's.

import type { Measures } from "../../kernel/types.js";
import { defineCommand } from "../registry.js";
import { array, bodyRef, count, flag, integer, nullable, number, object, optional, point3, string, text } from "../schema.js";

export const inspectMeasure = defineCommand({
  id: "inspect.measure",
  effects: "read-only",
  summary: "The bodies' measures: whether each is closed, volume, surface area, centre of mass, bounding box, face and edge counts, material and mass (a surface body has no volume, centre of mass or mass).",
  params: object({
    body: optional(bodyRef("one body by name; default all")),
    count_only: optional(flag("only body_count of the matching bodies, nothing listed or measured; default false")),
    limit: optional(count(1, Number.MAX_SAFE_INTEGER, "at most this many bodies; the reply adds offset and truncated, body_count staying the number matching; default all; not read with count_only")),
    offset: optional(count(0, Number.MAX_SAFE_INTEGER, "skip this many matching bodies first; the reply adds offset and truncated; default 0; not read with count_only")),
  }),
  result: object({
    body_count: integer("how many bodies match: all of them, or the one named"),
    offset: optional(integer("the first body's index among the matching; with limit or offset")),
    truncated: optional(flag("more matching bodies follow this page; with limit or offset")),
    bodies: optional(array(
      object({
        name: text(),
        measures: object({
          closed: flag("false for a surface body (open edges): it encloses no volume"),
          volume_mm3: nullable(number(), "null for a surface body"),
          area_mm2: number(),
          center_of_mass: nullable(point3(), "null for a surface body"),
          bbox: object({ min: point3(), max: point3() }),
          faces: integer(),
          edges: integer(),
        }),
        material: string("what it is made of: its physical material (material.assign), else Default"),
        density_g_cm3: nullable(number(), "the material's density; null for a surface body"),
        mass_g: nullable(number(), "its volume times the density, or the mass body.mass gave it, in grams; 0 when body.mass left it out, null for a surface body"),
        left_out: optional(flag("true when body.mass left it out of the mass; else missing")),
        mass_given: optional(flag("true when it weighs what body.mass gave it; else missing")),
      }),
      {},
      "each matching body measured; left out with count_only",
    )),
  }),
  supported: ["body (one body by name; default all)", "count_only (only body_count; upstream 711a833fe1)", "limit, offset (page the bodies, adding offset and truncated; upstream 711a833fe1)"],
  rejected: [
    "items (one or two selections, a face or edge by body and point or index: length, diameter, min/max distance, angle; a later unit)",
    "names_only (list the bodies unmeasured; upstream #10402 at 22aa00d00726)",
    "summary (upstream #41471 at ca999a7d371d)",
  ],
  ownChecks: "measureRead",
});

/** inspect.measure's params as the typed method takes them. */
export interface MeasureParams {
  readonly body?: string;
  readonly count_only?: boolean;
  readonly limit?: number;
  readonly offset?: number;
}

/** The reply with count_only: how many bodies match, nothing measured. */
export interface MeasuredCount {
  body_count: number;
}

/** What a body is made of and weighs. */
export interface BodyWeight {
  material: string;
  density_g_cm3: number | null;
  mass_g: number | null;
  left_out?: true;
  mass_given?: true;
}

/** The reply without count_only; offset and truncated only with limit or offset. */
export interface MeasuredBodies {
  /** How many bodies match (all of them with no body named), whatever the page. */
  body_count: number;
  bodies: ({ name: string; measures: Measures } & BodyWeight)[];
  offset?: number;
  truncated?: boolean;
}
