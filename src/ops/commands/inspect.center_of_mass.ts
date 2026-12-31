// inspect.center_of_mass (upstream `center_of_mass` of crates/engine/src/cmd/sketch_inspect.rs at
// 0b976da3bc2406ccde5b057f049805e1a13a8ab6, MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md): the
// centre of mass of the design's bodies, or of those named, each at every place its component stands in the world and
// weighted by its material's density.
//
// NuoCAD adds the masses, and the names of the bodies weighed as Default because they have no material: a total
// that rests on a guess says so.
//
// Where NuoCAD differs: a body keeps its one name in every place, so a body of a component placed more than once gives
// one row per place, each with its `path` (as component.properties does), and naming it takes them all.

import type { Vec3 } from "../../kernel/types.js";
import { ROOT_COMPONENT } from "../../log/document.js";
import { fail, ok, unresolvedReference } from "../errors.js";
import { materialRefused } from "../materialops.js";
import { MAX_MATERIAL_BODIES, addsMass, bodyMaterial, weightOfBody } from "../materials.js";
import { componentInstances, type Instance } from "../occurrences.js";
import { defineCommand } from "../registry.js";
import { array, bodyRef, nullable, number, object, optional, point3, string, union, type Infer } from "../schema.js";

const path = optional(array(string(), {}, "the placement, occurrence ids from the design down; given when the body's component stands in more than one place"));

const params = object({ bodies: optional(nullable(union([array(bodyRef(), { max: MAX_MATERIAL_BODIES }), bodyRef()], "body names, or one body's name", "only these bodies, or this one (default: all of them)"))) });

const result = object({
  center: point3("the centre of mass in mm, in world coordinates"),
  volume: number("the volume of the bodies counted, mm³"),
  mass_g: number("what the bodies counted weigh together, grams"),
  bodies: array(object({ body: string(), path, center: point3("its own centre of mass, mm"), volume: number("mm³"), material: string("its physical material"), mass_g: number("grams") })),
  without_material: array(string(), {}, "the bodies that have no material: they count as Default (1.29 g/cm³), so the mass and the centre are a guess"),
  skipped: array(object({ body: string(), path, reason: string("why it does not count") })),
});

export const inspectCenterOfMass = defineCommand({
  id: "inspect.center_of_mass",
  effects: "read-only",
  summary: "The centre of mass of the design, or of some bodies, weighted by their materials' densities, every placement of a component counted.",
  params,
  result,
  supported: ["bodies: a list or one name (default: all)", "a body without a material counts as Default (1.29 g/cm³)", "a body given a mass (body.mass) weighs that", "a part that counts as a reference in the bill of materials is weighed too, as upstream (component.properties and assembly.bom leave it out of their totals)"],
  read: (p, doc) => {
    const id = "inspect.center_of_mass";
    const { state, replayer } = doc;
    const names = typeof p.bodies === "string" ? [p.bodies] : (p.bodies ?? []);
    const unknown = names.findIndex((n) => !state.bodies.has(n));
    if (unknown >= 0) {
      const candidates = [...state.bodies.keys()], ref = names[unknown]!;
      return fail({ ...unresolvedReference(ref, ref, candidates, "bodies"), context: { pointer: typeof p.bodies === "string" ? "/bodies" : `/bodies/${unknown}`, ref, candidates } });
    }
    const instances = componentInstances(state.occurrences);
    const bodies: { body: string; path?: string[]; center: Vec3; volume: number; material: string; mass_g: number }[] = [];
    const skipped: { body: string; path?: string[]; reason: string }[] = [];
    const weighed: { volume: number; density: number; center: Vec3 }[] = [];
    const guessed = new Set<string>();
    for (const [name, b] of state.bodies) {
      if (names.length && !names.includes(name)) continue;
      const places: readonly (Instance | null)[] = b.component === ROOT_COMPONENT ? [null] : (instances.get(b.component) ?? []);
      for (const place of places) {
        const row = { body: name, ...(place && places.length > 1 ? { path: [...place.path] } : {}) };
        const m = place ? replayer.measurePlaced(b.body, place.world) : replayer.measure(b.body);
        const { volume_mm3: volume, center_of_mass: center } = m;
        if (!m.closed || volume === null || !center) skipped.push({ ...row, reason: "it encloses no volume" });
        else if (!addsMass(state.materials, b.maker)) skipped.push({ ...row, reason: "it is left out of the mass (body.mass)" });
        else if (![volume, ...center].every(Number.isFinite)) skipped.push({ ...row, reason: "its measure is not finite" });
        else {
          const { name: material, assigned } = bodyMaterial(state.materials, b.maker);
          const { grams, density, given } = weightOfBody(state.materials, b.maker, volume);
          if (!assigned && !given) guessed.add(name);
          weighed.push({ volume, density, center });
          bodies.push({ ...row, center: [center[0], center[1], center[2]], volume, material, mass_g: grams });
        }
      }
    }
    if (!bodies.length) return fail(materialRefused(id, "/bodies", skipped[0] ? `no body to measure: \`${skipped[0].body}\`: ${skipped[0].reason}` : "there are no bodies"));
    return ok({ center: centerOf(weighed), volume: weighed.reduce((s, w) => s + w.volume, 0), mass_g: bodies.reduce((s, b) => s + b.mass_g, 0), bodies, without_material: [...guessed], skipped });
  },
});

/** The centre of mass of parts of these volumes and densities. Weighted by volume times density over the greatest
 *  density, so that the smallest densities a material may have do not vanish to 0 and put the centre at the origin. */
export function centerOf(parts: readonly { readonly volume: number; readonly density: number; readonly center: Vec3 }[]): Vec3 {
  const top = parts.reduce((a, p) => Math.max(a, p.density), 0);
  let mass = 0;
  const moment: [number, number, number] = [0, 0, 0];
  for (const { volume, density, center } of parts) {
    const w = top > 0 ? volume * (density / top) : volume;
    mass += w;
    for (const i of [0, 1, 2] as const) moment[i] += center[i] * w;
  }
  return Math.abs(mass) > 1e-300 ? [moment[0] / mass, moment[1] / mass, moment[2] / mass] : [0, 0, 0];
}

export type CenterOfMassParams = Infer<typeof params>;
export type CenterOfMassResult = Infer<typeof result>;
