// One name for a face, edge or corner through the changes of its body. A reference `{step, role}` names an entity as one
// step left it, and a view shows the bodies as the last step left them: a chamfer makes a face `{chamfer, top}` of
// `{extrude, top}`, and a join `{join, <extrude>:top}`, on whichever body took it in. Commands find the entity of an older
// reference by its place on the body (replay.ts faceIndexOn); a view compares names in full: the role with the step that
// made its body in front of each part, which is how a boolean writes it (replay.ts qualified). Where several entities share
// a name (a slot leaves two pieces of a side, `side:l1` and `side:l1#2`, numbered by where they are), their places tell
// them apart. Shared by the app's marks, view.fit and view.highlight (refs.ts) and the live 3D view in the chat
// (src/mcp/app/scene.ts).

import type { Topology, Vec3 } from "../kernel/types.js";
import { POSITIONAL_ROLE, roleParts } from "../ops/roles.js";

/** What a step built: the step that made its body (`maker`; absent for a step that changed several bodies, whose names
 *  hold theirs), and the body now that is it or took it in (`body`, a name; absent when none is left). `places`: the
 *  roles that share a name at that step, each with the centre (an edge's midpoint) of every entity of the role. */
export interface BuiltBody {
  readonly maker?: string;
  readonly body?: string;
  readonly places?: Readonly<Record<string, readonly Vec3[]>>;
  /** The places were left out (scenePayload.ts builtWithin), so nothing says which roles share a name. */
  readonly unplaced?: true;
}

/** By step id, for every step that built a body (the runtime's builtOf). */
export type Built = Readonly<Record<string, BuiltBody>>;

type Ref = { readonly step: string; readonly role?: string | undefined };

const at = (built: Built, step: string): BuiltBody | undefined => (Object.hasOwn(built, step) ? built[step] : undefined);
const placesOf = (built: Built, r: Ref): readonly Vec3[] | undefined => {
  const p = at(built, r.step)?.places;
  return p && r.role !== undefined && Object.hasOwn(p, r.role) ? p[r.role] : undefined;
};

/** A role's parts, each without the number that tells it from others of its name. */
const unnumbered = (role: string): string[] => roleParts(role).map((p) => p.replace(/#\d+$/, ""));

/** BuiltBody.places of a step's topology: of the names several entities share, and of a numbered one left alone (the
 *  others of its name are gone, and its place still tells it from them). Undefined when there are none. */
export function sharedPlaces(t: Topology): BuiltBody["places"] {
  const places: Record<string, Vec3[]> = {};
  const add = <T extends { readonly role: string }>(list: readonly T[], place: (x: T) => Vec3) => {
    const named = new Map<string, T[]>();
    for (const x of list) {
      const name = unnumbered(x.role).join("|");
      const of = named.get(name);
      if (of) of.push(x);
      else named.set(name, [x]);
    }
    for (const of of named.values()) if (of.length > 1 || unnumbered(of[0]!.role).join("|") !== of[0]!.role) for (const x of of) (places[x.role] ??= []).push([...place(x)]);
  };
  add(t.faces, (f) => f.center);
  add(t.edges, (e) => e.midpoint);
  add(t.vertices ?? [], (v) => v.point);
  return Object.keys(places).length ? places : undefined;
}

/** The full name of what `ref` names, the same after every step that kept it, and the body it is on now. Null for one
 *  named by a place in a list, which a change of the body moves, or by a step the design does not know. */
export function fullName(ref: Ref, built: Built): { readonly name: string; readonly body: string } | null {
  if (ref.role === undefined || POSITIONAL_ROLE.test(ref.role)) return null;
  const maker = at(built, ref.step)?.maker;
  const parts: string[] = [];
  const bodies = new Set<string | undefined>();
  for (const part of unnumbered(ref.role)) {
    if (part.includes("#")) return null; // a round named after a numbered edge
    const step = part.slice(0, Math.max(0, part.indexOf(":")));
    const own = step !== "" && at(built, step) !== undefined;
    if (!own && maker === undefined) return null;
    parts.push(own ? part : `${maker}:${part}`);
    bodies.add(at(built, own ? step : maker!)?.body);
  }
  const [body] = bodies;
  return bodies.size === 1 && body !== undefined ? { name: parts.sort().join("|"), body } : null;
}

const PLACE_MM = 1e-5;
const samePlace = (a: Vec3, b: Vec3): boolean => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) <= PLACE_MM;

/** Which entities now are what the older reference `ref` named: the body to look on, and whether one is it by the ref it
 *  has now. An entity that was the only one of its name is every piece a later step left of it; one of several is what
 *  is still where it was, so a neighbour of the same name is never taken for it. Null when no name says. */
export function follower(ref: Ref, built: Built): { readonly body: string; readonly is: (now: Ref) => boolean } | null {
  const was = fullName(ref, built);
  if (!was || at(built, ref.step)?.unplaced) return null;
  const places = placesOf(built, ref);
  if (!places && unnumbered(ref.role!).join("|") !== ref.role) return null; // a number the step does not know
  return {
    body: was.body,
    is: (now) => fullName(now, built)?.name === was.name && (!places || (placesOf(built, now) ?? []).some((p) => places.some((q) => samePlace(p, q)))),
  };
}
