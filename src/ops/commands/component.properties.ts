// component.properties (upstream crates/engine/src/cmd/component_properties.rs `component` and
// crates/engine/src/schema/component.rs PropertiesResult at b01cd9515700fedc2f2bc2051b472dc93859d65e, MIT OR
// Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md): geometric properties (volume, area, centre of mass,
// bounding box, face and edge counts, material and mass) of a component and optionally its descendants, where its first placement puts it
// (every placement for the design; step A1). As upstream, a body left out of the mass (body.mass) and a placement that
// counts as a reference in the bill of materials add nothing here, except the placement asked for; NuoCAD names the bodies
// left out. Inertia waits for the kernel (occt-wasm's binding gives no inertia).

import type { Vec3 } from "../../kernel/types.js";
import { ROOT_COMPONENT } from "../../log/document.js";
import { bomTypeOf } from "../bom.js";
import { componentRefused, componentsWithin, resolveComponent } from "../components.js";
import { addsMass, bodyMaterial, weightOfBody } from "../materials.js";
import { componentInstances, instancesWithin, type Instance } from "../occurrences.js";
import { defineCommand, type ReadContext } from "../registry.js";
import { array, flag, integer, literal, nullable, number, object, optional, point3, string, text, union, type Infer } from "../schema.js";
import { centerOf } from "./inspect.center_of_mass.js";

const bboxSchema = object({
  min: point3("minimum corner [x, y, z] in mm"),
  max: point3("maximum corner [x, y, z] in mm"),
});

const bodyPropsSchema = object({
  name: string("body name"),
  component: string("owning component id"),
  path: optional(array(string(), {}, "the placement measured, occurrence ids from the design down; given when the body's component stands in more than one place")),
  closed: flag("true for a closed solid, false for an open surface body"),
  volume_mm3: nullable(number(), "volume in mm³; null for open bodies"),
  area_mm2: number("surface area in mm²"),
  center_of_mass: nullable(point3(), "centre of mass [x, y, z] in mm; null for open bodies"),
  bbox: bboxSchema,
  faces: integer("face count"),
  edges: integer("edge count"),
  material: string("its physical material (material.assign), else Default"),
  density_g_cm3: nullable(number(), "the material's density; null for open bodies"),
  mass_g: nullable(number(), "grams; null for open bodies"),
  mass_given: optional(flag("true when it weighs what body.mass gave it, not its volume times the density; else missing")),
});

export type BodyProps = Infer<typeof bodyPropsSchema>;

export const totalPropsSchema = object({
  open_bodies_skipped: integer("number of open bodies excluded from volume and centre-of-mass totals"),
  volume_mm3: number("total volume of closed bodies in mm³"),
  area_mm2: number("total surface area of all bodies in mm²"),
  center_of_mass: nullable(point3(), "centre of mass of closed bodies in mm, weighted by their materials' densities; null when nothing weighs"),
  bbox: nullable(bboxSchema, "bounding box of all bodies; null when empty"),
  mass_g: number("total mass of closed bodies in grams"),
  first_moment_g_mm: point3("mass times centre of mass, g·mm"),
  faces: integer("total face count"),
  edges: integer("total edge count"),
});

export { bodyPropsSchema, bboxSchema };

export const componentPropertiesParams = object({
  component: optional(union([text(), literal(0)], "component id or name (`\"root\"` or `0` for the design); default the active component", "component id or name (`\"root\"` or `0` for the design); default the active component")),
  descendants: optional(flag("include child components and their descendants (default true)")),
  about: optional(point3("point [x, y, z] in mm for inertia calculation (not ported: the kernel gives no inertia)")),
});

/** The bodies in scope that body.mass left out. */
export const leftOutSchema = array(string(), {}, "bodies left out of the mass (body.mass): not measured here");

export const componentPropertiesResult = object({
  component: string("measured component id"),
  name: string("component name"),
  coordinate_frame: string("always `\"world\"`"),
  descendants: flag("whether descendant components were included"),
  body_count: integer("number of bodies measured"),
  bodies: array(bodyPropsSchema, {}, "per-body measurements"),
  left_out: leftOutSchema,
  total: totalPropsSchema,
  physical_override: optional(object({
    mass: number("kg"),
    com: nullable(point3(), "centre of mass in the component's own frame, mm; null: the one worked out"),
    inertia: nullable(array(number(), { min: 6, max: 6 }), "[xx, yy, zz, xy, xz, yz] about the centre of mass, kg·m²; null: the one worked out"),
  }, "the mass a robot's file gives the component (component.physical_override); the masses here do not use it")),
});

export type ComponentPropertiesParams = Infer<typeof componentPropertiesParams>;
export type ComponentPropertiesResult = Infer<typeof componentPropertiesResult>;

export const componentProperties = defineCommand({
  id: "component.properties",
  effects: "read-only",
  summary: "Measures volume, area, mass, centre of mass, bounding box and topology counts of a component (and optionally its descendants) in world coordinates, where its first placement puts it (every placement for the design).",
  params: componentPropertiesParams,
  result: componentPropertiesResult,
  supported: [
    "component: id, name or 0/\"root\" (default active component)",
    "descendants: include nested child components (default true)",
    "mass by each body's physical material (material.assign), Default (1.29 g/cm³) for a body without one, or the mass it is given (body.mass)",
  ],
  rejected: [
    "about and inertia_g_mm2: the kernel gives no inertia",
    "about: {point} or {axis} (upstream #40227 at ca999a7d371d)",
    "pending moves (every move is captured: Capture Position is not ported)",
  ],
  check: (p) => {
    if (p.about !== undefined) {
      return componentRefused("component.properties", "/about", "`about` is not ported: the kernel gives no inertia");
    }
    return null;
  },
  read: (p, doc) => {
    const { state } = doc;
    let id = doc.activeComponent;
    if (p.component !== undefined) {
      const resolved = resolveComponent(state, p.component, "component");
      if ("error" in resolved) return { ok: false, error: componentRefused("component.properties", "/component", resolved.error, p.component) };
      id = resolved.id;
    }
    const name = id === ROOT_COMPONENT ? state.rootName : state.components.get(id)?.name;
    if (name === undefined) return { ok: false, error: componentRefused("component.properties", "/component", `no component \`${id}\``, id) };

    const descendants = p.descendants !== false;
    // Where it is measured (step A1): a component where its first placement puts it, the design with every placement.
    const instances = componentInstances(state.occurrences);
    const anchor = id === ROOT_COMPONENT ? [] : (instances.get(id)?.[0]?.path ?? null);
    const scope = scopeOf(doc, instances, id, anchor, descendants);
    const { bodies, total, leftOut } = measurePlaced(doc, scope, anchor, instances);
    const override = state.materials.overrides.get(id);
    return {
      ok: true,
      value: {
        component: id,
        name,
        coordinate_frame: "world",
        descendants,
        body_count: bodies.length,
        bodies,
        left_out: leftOut,
        total,
        ...(override ? { physical_override: { mass: override.mass, com: override.com ? [...override.com] as Vec3 : null, inertia: override.inertia ? [...override.inertia] : null } } : {}),
      },
    };
  },
});

/** The components measured with `component`: itself, and with `descendants` every component inside it: in its component
 *  tree, and placed inside its place `anchor` (an occurrence.copy may place a component in another parent). */
export function scopeOf(doc: ReadContext, instances: ReadonlyMap<string, readonly Instance[]>, component: string, anchor: readonly string[] | null, descendants: boolean): Set<string> {
  if (!descendants) return new Set([component]);
  const scope = componentsWithin(doc.state.components, component);
  if (anchor) for (const [c, list] of instances) if (list.some((i) => i.path.length > anchor.length && anchor.every((x, k) => i.path[k] === x))) scope.add(c);
  return scope;
}

/** The bodies of the `scope` components where they stand in the world inside one place of their ancestor (`anchor`,
 *  its occurrence path, `[]` for the design; null: a component placed nowhere, measured in its own frame), one row
 *  per body and place, and their totals. Shared by component.properties and occurrence.properties. */
export function measurePlaced(doc: ReadContext, scope: ReadonlySet<string>, anchor: readonly string[] | null, instances: ReadonlyMap<string, readonly Instance[]>): { bodies: BodyProps[]; leftOut: string[]; total: Infer<typeof totalPropsSchema> } {
  const placed = anchor ? instancesWithin(instances, scope, anchor) : new Map<string, Instance[]>();
  // A placement counting as a reference adds nothing, nor what is inside it; the one asked for counts whatever its type.
  const reference = new Set([...doc.state.occurrences.values()].filter((o) => (o.bomType ?? bomTypeOf(doc.state.components.get(o.component)?.metadata)) === "reference").map((o) => o.id));
  const { materials } = doc.state;
  const bodies: BodyProps[] = [];
  const leftOut: string[] = [];
  const weighed: { volume: number; density: number; center: Vec3 }[] = [];
  let openSkipped = 0;
  let totalVolume = 0;
  let totalArea = 0;
  let totalMass = 0;
  let totalFaces = 0, totalEdges = 0;
  let min: [number, number, number] | null = null;
  let max: [number, number, number] | null = null;

  for (const [bodyName, b] of doc.state.bodies) {
    if (!scope.has(b.component)) continue;
    // The design's own bodies, and a component placed nowhere, stand where they were built.
    const places: readonly (Instance | null)[] = b.component === ROOT_COMPONENT || !anchor ? [null] : (placed.get(b.component) ?? []).filter((i) => !i.path.slice(anchor.length).some((o) => reference.has(o)));
    if (!addsMass(materials, b.maker)) {
      if (places.length) leftOut.push(bodyName);
      continue;
    }
    const { name: material, density } = bodyMaterial(materials, b.maker);
    for (const place of places) {
      const m = place ? doc.replayer.measurePlaced(b.body, place.world) : doc.replayer.measure(b.body);
      const weight = m.closed && m.volume_mm3 !== null ? weightOfBody(materials, b.maker, m.volume_mm3) : null;
      bodies.push({
        name: bodyName,
        component: b.component,
        ...(place && places.length > 1 ? { path: [...place.path] } : {}),
        closed: m.closed,
        volume_mm3: m.volume_mm3,
        area_mm2: m.area_mm2,
        center_of_mass: m.center_of_mass ? [m.center_of_mass[0], m.center_of_mass[1], m.center_of_mass[2]] : null,
        bbox: { min: [...m.bbox.min] as Vec3, max: [...m.bbox.max] as Vec3 },
        faces: m.faces,
        edges: m.edges,
        material,
        density_g_cm3: m.closed ? density : null,
        mass_g: weight && weight.grams,
        ...(weight?.given ? { mass_given: true } : {}),
      });
      if (weight && m.volume_mm3 !== null && m.center_of_mass !== null) {
        totalVolume += m.volume_mm3;
        totalMass += weight.grams;
        weighed.push({ volume: m.volume_mm3, density: weight.density, center: m.center_of_mass });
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
  }

  const center: Vec3 | null = totalMass > 0 ? centerOf(weighed) : null;
  return {
    bodies,
    leftOut,
    total: {
      open_bodies_skipped: openSkipped,
      volume_mm3: totalVolume,
      area_mm2: totalArea,
      mass_g: totalMass,
      center_of_mass: center,
      first_moment_g_mm: center ? [center[0] * totalMass, center[1] * totalMass, center[2] * totalMass] : [0, 0, 0],
      bbox: min && max ? { min, max } : null,
      faces: totalFaces,
      edges: totalEdges,
    },
  };
}
