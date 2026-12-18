// component.properties (upstream crates/engine/src/cmd/component_properties.rs `component` and
// crates/engine/src/schema/component.rs PropertiesResult at b01cd9515700fedc2f2bc2051b472dc93859d65e, MIT OR
// Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md): geometric properties (volume, area, centre of mass,
// bounding box, face and edge counts) of a component and optionally its descendants. Material density, mass and inertia
// wait for material.* and kernel inertia support; multiple placements wait for A1.

import type { Vec3 } from "../../kernel/types.js";
import { ROOT_COMPONENT } from "../../log/document.js";
import { componentRefused, componentsWithin, resolveComponent } from "../components.js";
import { defineCommand } from "../registry.js";
import { array, flag, integer, literal, nullable, number, object, optional, point3, string, text, union, type Infer } from "../schema.js";

const bboxSchema = object({
  min: point3("minimum corner [x, y, z] in mm"),
  max: point3("maximum corner [x, y, z] in mm"),
});

const bodyPropsSchema = object({
  name: string("body name"),
  component: string("owning component id"),
  closed: flag("true for a closed solid, false for an open surface body"),
  volume_mm3: nullable(number(), "volume in mm³; null for open bodies"),
  area_mm2: number("surface area in mm²"),
  center_of_mass: nullable(point3(), "centre of mass [x, y, z] in mm; null for open bodies"),
  bbox: bboxSchema,
  faces: integer("face count"),
  edges: integer("edge count"),
});

const totalPropsSchema = object({
  open_bodies_skipped: integer("number of open bodies excluded from volume and centre-of-mass totals"),
  volume_mm3: number("total volume of closed bodies in mm³"),
  area_mm2: number("total surface area of all bodies in mm²"),
  center_of_mass: nullable(point3(), "volume-weighted centre of mass of closed bodies in mm; null when volume is zero"),
  bbox: nullable(bboxSchema, "bounding box of all bodies; null when empty"),
  faces: integer("total face count"),
  edges: integer("total edge count"),
});

export const componentPropertiesParams = object({
  component: optional(union([text(), literal(0)], "component id or name (`\"root\"` or `0` for the design); default the active component")),
  descendants: optional(flag("include child components and their descendants (default true)")),
  about: optional(point3("point [x, y, z] in mm for inertia calculation (not ported yet)")),
});

export const componentPropertiesResult = object({
  component: string("measured component id"),
  name: string("component name"),
  coordinate_frame: string("always `\"world\"`"),
  descendants: flag("whether descendant components were included"),
  body_count: integer("number of bodies measured"),
  bodies: array(bodyPropsSchema, {}, "per-body measurements"),
  total: totalPropsSchema,
});

export type ComponentPropertiesParams = Infer<typeof componentPropertiesParams>;
export type ComponentPropertiesResult = Infer<typeof componentPropertiesResult>;

export const componentProperties = defineCommand({
  id: "component.properties",
  effects: "read-only",
  summary: "Measures volume, area, centre of mass, bounding box and topology counts of a component (and optionally its descendants) in world coordinates.",
  params: componentPropertiesParams,
  result: componentPropertiesResult,
  supported: [
    "component: id, name or 0/\"root\" (default active component)",
    "descendants: include nested child components (default true)",
  ],
  rejected: [
    "about: inertia tensors wait for material.* and kernel inertia",
    "material density, mass_g and inertia_g_mm2 (material.* not ported)",
    "multiple placements and pending moves (occurrences wait for step A1)",
  ],
  check: (p) => {
    if (p.about !== undefined) {
      return componentRefused("component.properties", "/about", "`about` is not ported yet: inertia tensors wait for material.* and kernel inertia");
    }
    return null;
  },
  read: (p, doc) => {
    const { state } = doc;
    let id = doc.activeComponent;
    if (p.component !== undefined) {
      const resolved = resolveComponent(state.components, state.rootName, p.component, "component");
      if ("error" in resolved) return { ok: false, error: componentRefused("component.properties", "/component", resolved.error, p.component) };
      id = resolved.id;
    }
    const name = id === ROOT_COMPONENT ? state.rootName : state.components.get(id)?.name;
    if (name === undefined) return { ok: false, error: componentRefused("component.properties", "/component", `no component \`${id}\``, id) };

    const descendants = p.descendants !== false;
    const scope = descendants ? componentsWithin(state.components, id) : new Set([id]);

    const bodies: Infer<typeof bodyPropsSchema>[] = [];
    let openSkipped = 0;
    let totalVolume = 0;
    let totalArea = 0;
    let momentX = 0, momentY = 0, momentZ = 0;
    let totalFaces = 0, totalEdges = 0;
    let min: [number, number, number] | null = null;
    let max: [number, number, number] | null = null;

    for (const [bodyName, b] of state.bodies) {
      if (!scope.has(b.component)) continue;
      const m = doc.replayer.measure(b.body);
      bodies.push({
        name: bodyName,
        component: b.component,
        closed: m.closed,
        volume_mm3: m.volume_mm3,
        area_mm2: m.area_mm2,
        center_of_mass: m.center_of_mass ? [m.center_of_mass[0], m.center_of_mass[1], m.center_of_mass[2]] : null,
        bbox: { min: [...m.bbox.min] as Vec3, max: [...m.bbox.max] as Vec3 },
        faces: m.faces,
        edges: m.edges,
      });
      if (m.closed && m.volume_mm3 !== null && m.center_of_mass !== null) {
        totalVolume += m.volume_mm3;
        momentX += m.center_of_mass[0] * m.volume_mm3;
        momentY += m.center_of_mass[1] * m.volume_mm3;
        momentZ += m.center_of_mass[2] * m.volume_mm3;
      } else {
        openSkipped++;
      }
      totalArea += m.area_mm2;
      totalFaces += m.faces;
      totalEdges += m.edges;
      if (!min || !max) {
        min = [m.bbox.min[0], m.bbox.min[1], m.bbox.min[2]];
        max = [m.bbox.max[0], m.bbox.max[1], m.bbox.max[2]];
      } else {
        min[0] = Math.min(min[0], m.bbox.min[0]);
        min[1] = Math.min(min[1], m.bbox.min[1]);
        min[2] = Math.min(min[2], m.bbox.min[2]);
        max[0] = Math.max(max[0], m.bbox.max[0]);
        max[1] = Math.max(max[1], m.bbox.max[1]);
        max[2] = Math.max(max[2], m.bbox.max[2]);
      }
    }

    const center: Vec3 | null = totalVolume > 0 ? [momentX / totalVolume, momentY / totalVolume, momentZ / totalVolume] : null;
    return {
      ok: true,
      value: {
        component: id,
        name,
        coordinate_frame: "world",
        descendants,
        body_count: bodies.length,
        bodies,
        total: {
          open_bodies_skipped: openSkipped,
          volume_mm3: totalVolume,
          area_mm2: totalArea,
          center_of_mass: center,
          bbox: min && max ? { min, max } : null,
          faces: totalFaces,
          edges: totalEdges,
        },
      },
    };
  },
});
