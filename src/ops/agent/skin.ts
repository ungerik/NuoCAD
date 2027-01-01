// What the reads that look over faces share (inspect.curvature_map, inspect.draft, inspect.accessibility): which faces a call
// means, and what belongs together of the places found on one.

import { dist3 } from "../../geom/vec3.js";
import { isMeshBody } from "../../kernel/meshbody.js";
import type { Vec3 } from "../../kernel/types.js";
import { exactBody, faceRows, findEntity, type FaceRow, type Named, type World } from "../entities.js";
import { badParams, type ErrorBase } from "../errors.js";
import type { ReadContext } from "../registry.js";
import type { WorldBody } from "../worldBodies.js";

export interface SkinOf { readonly name: string; readonly body: WorldBody; readonly faces: readonly FaceRow[] }

/** The faces a call names, by body: those of `faces`, every face of `bodies`, or every face of the design. `left`: bodies
 *  without exact faces, which are looked past only where no one named them. */
export function skinsAsked(doc: ReadContext, world: World, id: string, p: { readonly bodies?: readonly string[]; readonly faces?: readonly Named[] }): { readonly skins: readonly SkinOf[]; readonly left: readonly { readonly body: string; readonly why: string }[] } | { readonly error: ErrorBase } {
  const left: { body: string; why: string }[] = [], skins: SkinOf[] = [];
  if (p.faces) {
    if (p.bodies && p.bodies.length !== 1) return { error: badParams(id, "/bodies", "with `faces`: the one body they are on, or none", p.bodies) };
    const picked = new Map<string, Set<number>>();
    for (const [k, f] of p.faces.entries()) {
      const at = findEntity(doc, world, id, "face", f, `/faces/${k}`, "index" in f ? undefined : p.bodies?.[0]);
      if ("error" in at) return at;
      (picked.get(at.body) ?? picked.set(at.body, new Set()).get(at.body)!).add(at.index);
    }
    for (const [name, which] of picked) skins.push({ name, body: world.bodies.get(name)!, faces: faceRows(doc, world, name).filter((f) => which.has(f.index)) });
    return { skins, left };
  }
  for (const [k, name] of (p.bodies ?? [...world.bodies.keys()]).entries()) {
    if (p.bodies) {
      const b = exactBody(id, world, name, `/bodies/${k}`);
      if ("error" in b) return b;
      if (skins.some((s) => s.name === name)) continue;
    } else if (isMeshBody(world.bodies.get(name)!.body)) {
      left.push({ body: name, why: "a mesh body has no exact faces" });
      continue;
    }
    skins.push({ name, body: world.bodies.get(name)!, faces: faceRows(doc, world, name) });
  }
  return { skins, left };
}

/** How far one has to step at most to walk over all places from one to the next: the longest link of the shortest web that
 *  joins them. Places are spread closer one way over a face than the other, so the nearest one alone tells too little. */
function stride(all: readonly { readonly at: Vec3 }[]): number {
  const far = all.map(() => Infinity), left = new Set(all.keys());
  let at = 0, longest = 0;
  while (left.delete(at) && left.size) {
    let next = -1;
    for (const k of left) {
      const d = dist3(all[at]!.at, all[k]!.at);
      if (d < far[k]!) far[k] = d;
      if (next < 0 || far[k]! < far[next]!) next = k;
    }
    longest = Math.max(longest, far[next]!);
    at = next;
  }
  return longest;
}

/** Places of one face in groups, the largest first: two belong together where one gets from one to the other over places of
 *  the group without a longer step than it takes to walk over the whole face. */
export function patches<T extends { readonly at: Vec3 }>(all: readonly { readonly at: Vec3 }[], some: readonly T[]): T[][] {
  if (!some.length) return [];
  if (some.length === all.length) return [[...some]];
  const reach = stride(all) * 1.05 + 1e-9, open = new Set(some), out: T[][] = [];
  for (const first of some) {
    if (!open.delete(first)) continue;
    const group = [first];
    for (let k = 0; k < group.length; k++) for (const x of [...open]) if (dist3(group[k]!.at, x.at) <= reach) { group.push(x); open.delete(x); }
    out.push(group);
  }
  return out.sort((a, b) => b.length - a.length);
}

/** The box round places. */
export function spanOf(places: readonly { readonly at: Vec3 }[]): { min: Vec3; max: Vec3 } {
  const end = (f: (...x: number[]) => number): Vec3 => [0, 1, 2].map((k) => f(...places.map((p) => p.at[k]!))) as unknown as Vec3;
  return { min: end(Math.min), max: end(Math.max) };
}
