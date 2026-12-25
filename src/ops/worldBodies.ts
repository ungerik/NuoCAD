// Every body as the world shows it (step A1; upstream crates/doc/src/eval.rs world_state and assembly.rs body_frames at
// b01cd9515700): a component's body once per place the component stands in, moved there. The first place keeps the
// body's name; each further one is named after its occurrence, "Block (Bracket:2)", as upstream names "Body1 (Occ:2)".
// The checks that compare bodies with each other (inspect.interference, .clearance, .gap, the requirements) read the
// design through this, so a moved part is checked where it stands and every placed copy is checked.

import type { Body } from "../kernel/types.js";
import { IDENTITY_MAT, type Mat34 } from "../geom/placement.js";
import { componentInstances, occurrenceName, placementLabel, samePath, type OccurrenceState } from "./occurrences.js";
import { ROOT_COMPONENT } from "../log/document.js";
import type { Replayer, ReplayState } from "./replay.js";

export interface WorldBody {
  /** The world name: the body's own for its first place, `<body> (<occurrence>)` for a further one. */
  readonly name: string;
  /** The body's own name, as the design (and its steps) name it. */
  readonly source: string;
  /** The body where this place puts it. */
  readonly body: Body;
  /** The body as its steps built it, in its component's own frame: faces are named on it, and the kernel's transform
   *  keeps their order, so a face's index is the same on `body`. */
  readonly own: Body;
  readonly world: Mat34;
  readonly step: string;
  readonly maker: string;
  readonly component: string;
  /** The occurrences from the design down to this place ([] for a body of the design itself). */
  readonly path: readonly string[];
}

/** Where a body stands, as upstream's replies give it (motion_analysis.rs PartPlace): its component's name ("" for the
 *  design) and the occurrences from the design down, by name. `path_ids` stays empty: NuoCAD's occurrence ids are text,
 *  not upstream's numbers, and `path` names them. */
export interface PartPlace {
  readonly component: string;
  readonly path: string[];
  readonly path_ids: number[];
}

interface WorldState {
  readonly bodies: ReadonlyMap<string, { readonly body: Body; readonly step: string; readonly maker: string; readonly component: string }>;
  readonly occurrences: ReadonlyMap<string, Readonly<OccurrenceState>>;
  readonly components: ReadonlyMap<string, { readonly name: string }>;
}

/** The names of the bodies' further places, "Block (Bracket:2)", by body: one for each place after its first, in order.
 *  `bodies` gives each body's places by their labels (placementLabel), in the design's order. A name the design already
 *  has gets a number, so each names one place. */
export function furtherNames(bodies: Iterable<readonly [string, readonly string[]]>): Map<string, string[]> {
  const list = [...bodies];
  const taken = new Set(list.map(([source]) => source));
  return new Map(
    list.map(([source, labels]) => [
      source,
      labels.slice(1).map((label) => {
        const base = `${source} (${label})`;
        let name = base;
        for (let k = 2; taken.has(name); k++) name = `${base} ${k}`;
        taken.add(name);
        return name;
      }),
    ]),
  );
}

/** The design's bodies in the world, by world name: each body at its first place under its own name, in the design's
 *  order, then each further place. A further place's name that a body of the design already has gets a number, so no
 *  place is left out. */
export function worldBodies(state: WorldState, replayer: Pick<Replayer, "placedBody">): Map<string, WorldBody> {
  const instances = componentInstances(state.occurrences);
  const out = new Map<string, WorldBody>();
  const further: WorldBody[] = [];
  // A body of a component placed nowhere is drawn where it is built, as the app draws it.
  const placesOf = (component: string) => (component === ROOT_COMPONENT ? [] : (instances.get(component) ?? []));
  const nameOf = (c: string) => state.components.get(c)?.name ?? c;
  const names = furtherNames([...state.bodies].map(([source, b]) => [source, placesOf(b.component).map((x) => placementLabel(state.occurrences, nameOf, x.path))]));
  for (const [source, b] of state.bodies) {
    const places = placesOf(b.component);
    const at = (name: string, place: { readonly path: readonly string[]; readonly world: Mat34 } | undefined): WorldBody =>
      place
        ? { name, source, body: replayer.placedBody(b.body, place.world, places.length), own: b.body, world: place.world, step: b.step, maker: b.maker, component: b.component, path: place.path }
        : { name, source, body: b.body, own: b.body, world: IDENTITY_MAT, step: b.step, maker: b.maker, component: b.component, path: [] };
    out.set(source, at(source, places[0]));
    names.get(source)!.forEach((name, k) => further.push(at(name, places[k + 1])));
  }
  for (const w of further) out.set(w.name, w);
  return out;
}

/** Where a world body stands, for a reply (upstream part_place). */
export function partPlace(state: Pick<WorldState, "occurrences" | "components">, w: WorldBody | undefined): PartPlace {
  if (!w || w.path.length === 0) return { component: "", path: [], path_ids: [] };
  const nameOf = (id: string) => {
    const o = state.occurrences.get(id);
    return o ? occurrenceName(state.components.get(o.component)?.name ?? o.component, o.number) : id;
  };
  return { component: state.components.get(w.component)?.name ?? w.component, path: w.path.map(nameOf), path_ids: [] };
}

/** Whether two places stand in one copy of each component that holds both: a requirement between a hinge's pin and its
 *  bushing is measured in each placed hinge, never between the pin of one and the bushing of another. Two places of
 *  bodies with no such component between them (two parts each placed in the design) always belong together. */
export function sameCopy(occurrences: ReadonlyMap<string, Readonly<OccurrenceState>>, a: readonly string[], b: readonly string[]): boolean {
  for (let k = 0; k < Math.min(a.length, b.length); k++) {
    if (a[k] === b[k]) continue;
    // The first placements that differ: two copies of one component, or the places of two different ones.
    return occurrences.get(a[k]!)?.component !== occurrences.get(b[k]!)?.component;
  }
  return true;
}

/** upstream clearance.rs skip_keeps_pair: `occurrence` drops a pair inside one placement, `component` a pair inside one
 *  placed component of the design (the same first occurrence); a body of the design itself is always kept. */
export function skipKeepsPair(skip: "occurrence" | "component" | null | undefined, a: readonly string[], b: readonly string[]): boolean {
  if (!skip || a.length === 0) return true;
  if (skip === "occurrence") return !samePath(a, b);
  return a[0] !== b[0];
}

/** `state` with its bodies as the world shows them (worldBodies), for the reads that take a state and look bodies up by
 *  name (measureGap, sideOf, the requirements): each placed body carries its own name and body (`own`), on which its
 *  faces are named. */
export function worldState<S extends Pick<ReplayState, "bodies" | "occurrences" | "components">>(state: S, replayer: Pick<Replayer, "placedBody">, world: ReadonlyMap<string, WorldBody> = worldBodies(state, replayer)): S {
  if ([...world.values()].every((w) => w.body === w.own && w.name === w.source)) return state;
  const bodies = new Map([...world].map(([n, w]) => [n, { body: w.body, step: w.step, maker: w.maker, component: w.component, ...(w.body !== w.own || n !== w.source ? { own: { name: w.source, body: w.own } } : {}) }]));
  return { ...state, bodies };
}
