// The joints and poses that go along when a design's history, or a component's, is written again for another place
// (../historyCopy.ts): component.extract, component.break_link, file.package and component.paste_from_design. A joint goes
// where everything it names goes; what it says is the same there, by the ids things have there.

import { ROOT_COMPONENT, type Folded, type StoredJoint, type StoredPosition } from "../../log/document.js";
import { mappedIds } from "../historyCopy.js";

export interface Carried {
  readonly joints: readonly StoredJoint[];
  readonly positions: readonly Omit<StoredPosition, "revision" | "intent">[];
  /** The joints that stay, with what they name that does not come along. */
  readonly left: readonly { readonly name: string; readonly why: string }[];
}

/** The ids a side names: the placements of its path, and the step of what it stands on. */
const namedBy = (j: StoredJoint): string[] => [j.a, j.b].flatMap((s) => [
  ...s.path,
  ...Object.entries(s.ref ?? {}).flatMap(([k, v]) => (typeof v === "string" && k !== "role" ? [v] : [])),
  ...(s.maker !== undefined ? [s.maker.split("~")[0]!] : []),
]);

/** The joints and poses of `f` as they are where `ids` leads (`root`: the component that stands for the design there).
 *  `inside`: the components that go; `free`: a name nobody has there, and `mint` an id for a joint. */
export function carriedJoints(f: Pick<Folded, "joints" | "positions">, inside: ReadonlySet<string>, ids: ReadonlyMap<string, string>, root: string, mint: (id: string) => string, free: (name: string) => string): Carried {
  const component = (c: string): string | undefined => (c === ROOT_COMPONENT ? root : ids.get(c));
  const at = (v: unknown): unknown => (typeof v === "string" ? mappedIds(v, ids) : Array.isArray(v) ? v.map(at) : v !== null && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, at(x)])) : v);
  const joints: StoredJoint[] = [], left: { name: string; why: string }[] = [], known = new Map<string, string>();
  for (const j of f.joints?.values() ?? []) {
    if (!inside.has(j.component)) continue;
    const c = component(j.component), lost = namedBy(j).find((id) => !ids.has(id));
    if (c === undefined || lost !== undefined) {
      left.push({ name: j.name, why: `it names ${lost ?? j.component}, which does not come along` });
      continue;
    }
    const id = mint(j.id);
    known.set(j.id, id);
    joints.push({ ...j, id, name: free(j.name), component: c, a: at(j.a) as StoredJoint["a"], b: at(j.b) as StoredJoint["b"] });
  }
  const positions = [...(f.positions?.values() ?? [])].flatMap((p) => {
    const c = inside.has(p.component) ? component(p.component) : undefined;
    if (c === undefined) return [];
    const placements = Object.entries(p.placements).flatMap(([o, m]) => (ids.has(o) ? [[ids.get(o)!, m] as const] : []));
    return placements.length ? [{ name: p.name, component: c, placements: Object.fromEntries(placements), joints: Object.fromEntries(Object.entries(p.joints).flatMap(([j, v]) => (known.has(j) ? [[known.get(j)!, v] as const] : []))), ...(p.kinds ? { kinds: Object.fromEntries(Object.entries(p.kinds).flatMap(([j, k]) => (known.has(j) ? [[known.get(j)!, k] as const] : []))) } : {}) }] : [];
  });
  return { joints, positions, left };
}

/** The joint with what its sides name given by `ref` and `id`: what changes when a body gets another maker. */
export const renamedSides = (j: StoredJoint, ref: (r: Record<string, unknown>) => Record<string, unknown>, id: (x: string) => string): StoredJoint => {
  const side = (s: StoredJoint["a"]): StoredJoint["a"] => ({ ...s, path: s.path.map(id), ...(s.ref ? { ref: ref(s.ref) } : {}), ...(s.maker !== undefined ? { maker: id(s.maker) } : {}) });
  return { ...j, component: j.component === ROOT_COMPONENT ? j.component : id(j.component), a: side(j.a), b: side(j.b) };
};
