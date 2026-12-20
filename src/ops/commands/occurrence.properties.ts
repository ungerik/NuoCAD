// occurrence.properties (upstream crates/engine/src/cmd/component_properties.rs `occurrence` and
// crates/engine/src/schema/component.rs OccurrencePropertiesResult at b01cd9515700fedc2f2bc2051b472dc93859d65e, MIT OR
// Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md): the geometric properties of one placement of a component
// (step A1 of docs/plans/2026-11-18-extensions-mesh-assemblies.md) in world coordinates, and where it sits: in its
// parent and in the world. Material density, mass and inertia wait for material.* and kernel inertia support, as in
// component.properties; `with` (other placements measured together) waits too.

import type { Vec3 } from "../../kernel/types.js";
import { ROOT_COMPONENT } from "../../log/document.js";
import { axisAngleOf, type Mat34 } from "../../geom/placement.js";
import { componentInstances, instanceAt, occurrenceName, occurrenceRefused, resolveOccurrence } from "../occurrences.js";
import { defineCommand } from "../registry.js";
import { array, flag, integer, number, object, optional, point3, string, text, type Infer } from "../schema.js";
import { bodyPropsSchema, measurePlaced, scopeOf, totalPropsSchema } from "./component.properties.js";

const poseSchema = object({
  position: point3("where the component's origin stands, mm"),
  axis: point3("the rotation's axis (unit; [0, 0, 1] when it does not turn)"),
  angle_deg: number("the rotation about axis, degrees"),
  matrix: array(number(), { min: 12, max: 12 }, "the placement as occurrence.move's to_matrix takes it: row-major 3×4"),
});

export const occurrencePropertiesParams = object({
  occurrence: text(200, "the occurrence, by id or name (`Bracket:2`)"),
  path: optional(array(text(), { min: 1, max: 64 }, "the exact placement, occurrence ids from the design down (needed when its parent stands in more than one place)")),
  descendants: optional(flag("include the placements inside it (default true)")),
  about: optional(point3("point [x, y, z] in mm for inertia calculation (not ported yet)")),
  with: optional(array(array(text(), { min: 1, max: 64 }), { min: 1, max: 64 }, "other placements measured together with this one (not ported yet)")),
});

export const occurrencePropertiesResult = object({
  occurrence: string("the occurrence id"),
  name: string("the occurrence name (`<component>:<n>`)"),
  component: string("the component it places"),
  path: array(string(), {}, "the placement measured, occurrence ids from the design down"),
  coordinate_frame: string("always `\"world\"`"),
  descendants: flag("whether the placements inside it were included"),
  grounded: flag("whether it is grounded"),
  placement: object({
    in_parent: poseSchema,
    world: poseSchema,
  }),
  body_count: integer("number of bodies measured"),
  bodies: array(bodyPropsSchema, {}, "per-body measurements"),
  total: totalPropsSchema,
});

export type OccurrencePropertiesParams = Infer<typeof occurrencePropertiesParams>;
export type OccurrencePropertiesResult = Infer<typeof occurrencePropertiesResult>;

function pose(m: Mat34): Infer<typeof poseSchema> {
  const { axis, angle, position } = axisAngleOf(m);
  return { position: [...position] as Vec3, axis: [...axis] as Vec3, angle_deg: (angle * 180) / Math.PI, matrix: [...m] };
}

export const occurrenceProperties = defineCommand({
  id: "occurrence.properties",
  effects: "read-only",
  summary: "Measures volume, area, centre of mass, bounding box and topology counts of one placement of a component in world coordinates, and says where it sits in its parent and in the world.",
  params: occurrencePropertiesParams,
  result: occurrencePropertiesResult,
  supported: [
    "occurrence: id or name (`Bracket:2`)",
    "path: the exact placement when its parent stands in more than one place",
    "descendants: include the placements inside it (default true)",
    "placement: in_parent and world, each {position, axis, angle_deg, matrix}",
  ],
  rejected: [
    "about: inertia tensors wait for material.* and kernel inertia",
    "with: other placements measured together (not ported yet)",
    "material density, mass_g and inertia_g_mm2 (material.* not ported)",
  ],
  check: (p) => {
    if (p.about !== undefined) return occurrenceRefused("occurrence.properties", "/about", "`about` is not ported yet: inertia tensors wait for material.* and kernel inertia");
    if (p.with !== undefined) return occurrenceRefused("occurrence.properties", "/with", "`with` is not ported yet: measure each placement on its own");
    return null;
  },
  read: (p, doc) => {
    const { state } = doc;
    const nameOf = (c: string) => (c === ROOT_COMPONENT ? state.rootName : (state.components.get(c)?.name ?? c));
    const r = resolveOccurrence(state.occurrences, nameOf, p.occurrence);
    if ("error" in r) return { ok: false, error: occurrenceRefused("occurrence.properties", "/occurrence", r.error, p.occurrence) };
    const occ = state.occurrences.get(r.id)!;
    const instances = componentInstances(state.occurrences);
    const places = (instances.get(occ.component) ?? []).filter((i) => i.path.at(-1) === occ.id);
    let place = places[0];
    if (p.path !== undefined) {
      const at = instanceAt(instances, occ.component, p.path);
      if ("error" in at || at.instance.path.at(-1) !== occ.id) return { ok: false, error: occurrenceRefused("occurrence.properties", "/path", "error" in at ? at.error : "`path` must end at the occurrence", p.path) };
      place = at.instance;
    } else if (places.length > 1) {
      return { ok: false, error: occurrenceRefused("occurrence.properties", "/path", `${occurrenceName(nameOf(occ.component), occ.number)} stands in ${places.length} places (its parent is placed more than once): give \`path\``) };
    }
    if (!place) return { ok: false, error: occurrenceRefused("occurrence.properties", "/occurrence", `${occurrenceName(nameOf(occ.component), occ.number)} is placed nowhere: its parent is not placed`, p.occurrence) };
    const descendants = p.descendants !== false;
    const scope = scopeOf(doc, instances, occ.component, place.path, descendants);
    const { bodies, total } = measurePlaced(doc, scope, place.path, instances);
    return {
      ok: true,
      value: {
        occurrence: occ.id,
        name: occurrenceName(nameOf(occ.component), occ.number),
        component: occ.component,
        path: [...place.path],
        coordinate_frame: "world",
        descendants,
        grounded: occ.grounded,
        placement: { in_parent: pose(occ.transform), world: pose(place.world) },
        body_count: bodies.length,
        bodies,
        total,
      },
    };
  },
});
