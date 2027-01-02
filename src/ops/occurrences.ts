// Occurrences (docs/plans/2026-11-18-extensions-mesh-assemblies.md, step A1 and "Assemblies"; upstream solidcraft
// crates/doc/src/assembly.rs `Occurrence` and `add_occurrence`, crates/engine/src/cmd/component.rs `occurrence.*`
// and `component.paste_new`, crates/engine/src/cmd/component_mirror.rs at b01cd9515700fedc2f2bc2051b472dc93859d65e,
// MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md).
//
// A component is a definition: its steps build its bodies and sketches in its own frame. An occurrence places it in a
// parent component by a rigid placement (Mat34, no mirror: owner decision of 2026-12-20, upstream's model). A component
// placed several times shows its bodies once per placement. An occurrence's id is the stepId of the entry that made it:
// `component.create` makes a component and its first occurrence under one id, `occurrence.copy`, `component.paste_new`
// and `component.mirror` make more. The placement lives in that entry's params (`transform`, `grounded`, `parent`), and
// `occurrence.move`, `.ground` and `.reparent` amend it (owner decision of 2026-12-20: a move is no step in the history).

import { columnMajorProblem, IDENTITY_MAT, invertRigid, MAX_PLACEMENT_DEPTH, MAX_PLACEMENT_MM, MAX_ROTATION_TOLERANCE, mulMat, orthonormalised, readMat, reflectionMat, rigidPlacement, tidyMat, type Mat34 } from "../geom/placement.js";
import type { Vec3 } from "../geom/types.js";
import { MAX_ID_CHARS, isRefPath, ROOT_COMPONENT } from "../log/document.js";
import { clip, preview, type ErrorBase } from "./errors.js";
import { BOM_TYPES, type BomType } from "./metadata.js";

/** The most occurrences a design holds (upstream `MAX_OCCURRENCES`). */
export const MAX_OCCURRENCES = 100_000;
/** The most placements of one body the world shows: a component placed in a component placed in … multiplies. */
export const MAX_INSTANCES = 10_000;

/** An occurrence on the path. `name` is `<component name>:<k>`, upstream's, `k` the lowest number not taken when it was
 *  made. */
export interface OccurrenceState {
  readonly id: string;
  readonly component: string;
  parent: string;
  transform: Mat34;
  grounded: boolean;
  readonly number: number;
  /** How this placement counts in a bill of materials, in place of its component's type (occurrence.bom_type). */
  bomType?: BomType;
}

/** An occurrence as State, snapshots and component.list show it. */
export interface OccurrenceView {
  readonly id: string;
  readonly component: string;
  readonly parent: string;
  readonly name: string;
  /** Placement in the parent component, row-major 3×4. */
  readonly transform: Mat34;
  readonly grounded: boolean;
  /** Its own bill of materials type, where it has one (occurrence.bom_type). */
  readonly bom_type?: BomType;
}

/** One place in the world where a component shows: the occurrence ids from the root down, and where that puts the
 *  component's own frame. */
export interface Instance {
  readonly path: readonly string[];
  readonly world: Mat34;
}

/** The occurrence commands A1 ports, with the keys each takes. `occurrence.move`, `.ground` and `.reparent` land as
 *  amends of the occurrence's placing entry; `occurrence.copy` lands as an op of its own. */
export const OCCURRENCE_KEYS = {
  "occurrence.copy": ["component", "occurrence", "path", "parent", "translate", "in_place", "parent_path"],
  "occurrence.move": ["occurrence", "path", "space", "translate", "axis", "angle", "origin", "to", "to_matrix", "matrix", "tolerance", "capture", "move_grounded", "keep_joints", "until_contact"],
  "occurrence.ground": ["occurrence", "path", "grounded"],
  "occurrence.reparent": ["occurrence", "path", "parent", "parent_path"],
  "component.paste_new": ["component", "occurrence", "path", "parent", "in_place", "parent_path", "translate"],
  "component.mirror": ["components", "plane", "as", "symmetry", "follow"],
} as const;
export type OccurrenceCommand = keyof typeof OCCURRENCE_KEYS;

export function isOccurrenceCommand(id: string): id is OccurrenceCommand {
  return Object.hasOwn(OCCURRENCE_KEYS, id);
}

/** The entries that place an occurrence: the ones occurrence.move, .ground and .reparent amend. */
export const PLACING_COMMANDS: ReadonlySet<string> = new Set(["component.create", "occurrence.copy"]);
/** The keys of a placing entry an occurrence command amends: an extension that generated the entry does not own them. */
export const PLACEMENT_KEYS: ReadonlySet<string> = new Set(["transform", "grounded", "parent", "bom_type"]);

/** Whether two occurrence paths name the same placement. */
export function samePath(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((x, k) => x === b[k]);
}

/** Display name of a component (`rootName` for the design itself). */
export function componentNameOf(state: { readonly rootName: string; readonly components: ReadonlyMap<string, { readonly name: string }> }, component: string): string {
  return component === ROOT_COMPONENT ? state.rootName : (state.components.get(component)?.name ?? component);
}

/** Components inside `gone` that stay when `target` is deleted: any component (other than `target`) that has a
 *  placement outside the deleted subtree, together with everything defined inside it (upstream component_removal.rs
 *  `components_kept_by_outside_placements`). */
export function keptByOutsidePlacements(
  components: ReadonlyMap<string, Readonly<{ parent: string }>>,
  occurrences: ReadonlyMap<string, Readonly<OccurrenceState>>,
  target: string,
  gone: ReadonlySet<string>,
): Set<string> {
  const children = new Map<string, string[]>();
  for (const [id, c] of components) {
    const list = children.get(c.parent);
    if (list) list.push(id);
    else children.set(c.parent, [id]);
  }
  const addSubtree = (root: string, set: Set<string>) => {
    const stack = [root];
    while (stack.length) {
      const id = stack.pop()!;
      if (set.has(id)) continue;
      set.add(id);
      for (const ch of children.get(id) ?? []) stack.push(ch);
    }
  };
  const kept = new Set<string>();
  for (;;) {
    const before = kept.size;
    for (const o of occurrences.values()) {
      if (o.component !== target && gone.has(o.component) && !(gone.has(o.parent) && !kept.has(o.parent))) {
        addSubtree(o.component, kept);
      }
    }
    if (kept.size === before) break;
  }
  return kept;
}

/** The bill of materials type a placing entry's params give its placement, if one. */
export function placedBomType(params: Readonly<Record<string, unknown>>): BomType | undefined {
  return BOM_TYPES.find((t) => t === params["bom_type"]);
}

/** The placement a placing entry's params hold: identity when absent, null when not a placement. */
export function placementOf(params: Readonly<Record<string, unknown>>): Mat34 | null {
  const t = params["transform"];
  if (t === undefined) return IDENTITY_MAT;
  return rigidPlacement(t, 1e-6);
}

/** `<component name>:<k>`. */
export function occurrenceName(componentName: string, number: number): string {
  return `${componentName}:${number}`;
}

/** A placement's label: the names of the occurrences on its path from the design, joined by "/" ("Hinge:2/Pin:1"), as
 *  upstream names a further placement's body (assembly.rs placed_name). An id no occurrence has stays as it is. */
export function placementLabel(occurrences: ReadonlyMap<string, Readonly<OccurrenceState>>, nameOf: (component: string) => string, path: readonly string[]): string {
  return path.map((id) => { const o = occurrences.get(id); return o ? occurrenceName(nameOf(o.component), o.number) : id; }).join("/");
}

/** The lowest number from 1 no occurrence of `component` holds. */
export function nextOccurrenceNumber(occurrences: ReadonlyMap<string, Readonly<OccurrenceState>>, component: string): number {
  const taken = new Set<number>();
  for (const o of occurrences.values()) if (o.component === component) taken.add(o.number);
  let k = 1;
  while (taken.has(k)) k++;
  return k;
}

/** Each component's places in the world: the root once at the identity, every other component once per path of
 *  occurrences from the root down to it. A component placed nowhere (every occurrence gone) shows nowhere. At most
 *  MAX_INSTANCES per component. */
export function componentInstances(occurrences: ReadonlyMap<string, Readonly<OccurrenceState>>): Map<string, Instance[]> {
  const byParent = new Map<string, Readonly<OccurrenceState>[]>();
  for (const o of occurrences.values()) {
    const list = byParent.get(o.parent);
    if (list) list.push(o);
    else byParent.set(o.parent, [o]);
  }
  const out = new Map<string, Instance[]>([[ROOT_COMPONENT, [{ path: [], world: IDENTITY_MAT }]]]);
  // Breadth first from the root; a cycle (which the commands refuse) stops at the depth limit.
  let frontier: { component: string; inst: Instance }[] = [{ component: ROOT_COMPONENT, inst: { path: [], world: IDENTITY_MAT } }];
  for (let depth = 0; frontier.length && depth < MAX_PLACEMENT_DEPTH; depth++) {
    const next: { component: string; inst: Instance }[] = [];
    for (const { component, inst } of frontier) {
      for (const o of byParent.get(component) ?? []) {
        const list = out.get(o.component) ?? [];
        if (list.length >= MAX_INSTANCES) continue;
        const placed: Instance = { path: [...inst.path, o.id], world: mulMat(inst.world, o.transform) };
        list.push(placed);
        out.set(o.component, list);
        next.push({ component: o.component, inst: placed });
      }
    }
    frontier = next;
  }
  return out;
}

/** A component's first occurrence (upstream occurrence_of, assembly.rs): the first in the design's order (the log's,
 *  which State keeps) that places it, whatever its parent. Undefined for the root and a component placed nowhere. */
export function firstOccurrence(occurrences: ReadonlyMap<string, Readonly<OccurrenceState>>, component: string): Readonly<OccurrenceState> | undefined {
  if (component === ROOT_COMPONENT) return undefined;
  for (const o of occurrences.values()) if (o.component === component) return o;
  return undefined;
}

/** W(c), where component `c`'s frame stands in the world (upstream component_transform and transform_through): through
 *  its first occurrence, then that occurrence's parent's first occurrence, up to the root. The root, and a component
 *  placed nowhere, stand at the identity. Not componentInstances' first instance, which goes breadth first: a later copy
 *  into a shallower parent is no component's first placement. */
export function componentWorld(occurrences: ReadonlyMap<string, Readonly<OccurrenceState>>, component: string): Mat34 {
  let m = IDENTITY_MAT;
  let c = component;
  for (let k = 0; k <= MAX_PLACEMENT_DEPTH && c !== ROOT_COMPONENT; k++) {
    const o = firstOccurrence(occurrences, c);
    if (!o) break;
    m = mulMat(o.transform, m);
    c = o.parent;
  }
  return m;
}

/** The world transform of the one placement of `component` that `path` names (upstream EmbossFace::component_frame over
 *  placement_frame, document.rs): occurrence ids from the design down, each placing its component in the one the id
 *  before it placed, the last an occurrence of `component`. Upstream's refusals: a path that repeats an id or names an
 *  occurrence that is not there ("the placement no longer exists"), or ends at another component's. */
export function pathWorld(occurrences: ReadonlyMap<string, Readonly<OccurrenceState>>, component: string, path: readonly string[]): { readonly world: Mat34 } | { readonly error: string } {
  if (path.length === 0 || path.length > MAX_PLACEMENT_DEPTH) return { error: `the placement path must list 1 to ${MAX_PLACEMENT_DEPTH} occurrence ids from the design down` };
  let m = IDENTITY_MAT;
  let parent: string = ROOT_COMPONENT;
  const seen = new Set<string>();
  for (const id of path) {
    if (seen.has(id)) return { error: `invalid placement path ${clip(JSON.stringify(path))}: it names ${clip(id)} twice` };
    seen.add(id);
    const o = occurrences.get(id);
    if (!o || o.parent !== parent) return { error: `the placement ${clip(JSON.stringify(path))} no longer exists: ${o ? `${clip(id)} is not placed in the component the path reaches before it` : `no occurrence ${clip(id)}`}` };
    m = mulMat(m, o.transform);
    parent = o.component;
  }
  if (parent !== component) return { error: `the placement path ${clip(JSON.stringify(path))} belongs to another component: it ends at an occurrence of ${clip(parent)}, not of the reference's ${clip(component)}` };
  return { world: m };
}

/** `v` (a step's params) with every reference's placement path through occurrence `moved` running through its new place,
 *  `to` (occurrence ids from the design down to `moved`); `v` itself when no path goes through it. A path through it by
 *  way of any placement of its old parent now runs through its one new place (upstream component_reparent.rs `rebase`).
 *  Null when a path would grow past the placements a design keeps. */
export function rebasePaths<T>(v: T, moved: string, to: readonly string[]): T | null {
  let deep = false;
  const walk = (x: unknown, top: boolean): unknown => {
    if (x === null || typeof x !== "object") return x;
    if (Array.isArray(x)) {
      const out = x.map((y) => walk(y, false));
      return out.some((y, i) => y !== x[i]) ? out : x;
    }
    const o = x as Record<string, unknown>;
    // A pipe's or a sweep's own `path` lists curves; a reference's names occurrences, beside what it reads.
    const names = !top && isRefPath(o["path"]) && ["face", "edge", "vertex", "body", "sketch"].some((k) => k in o);
    let changed = false;
    const out = Object.fromEntries(Object.entries(o).map(([k, y]) => {
      let next = y;
      if (k !== "path") next = walk(y, false);
      else if (names) {
        const path = y as readonly string[], at = path.indexOf(moved);
        if (at >= 0 && !samePath(path.slice(0, at + 1), to)) next = [...to, ...path.slice(at + 1)];
        if ((next as readonly string[]).length > MAX_PLACEMENT_DEPTH) deep = true;
      }
      if (next !== y) changed = true;
      return [k, next];
    }));
    return changed ? out : x;
  };
  const out = walk(v, true) as T;
  return deep ? null : out;
}

/** The places of `components` inside one place of their ancestor (`anchor`, its occurrence path; `[]` for the design):
 *  each instance whose path runs through the anchor's. */
export function instancesWithin(instances: ReadonlyMap<string, readonly Instance[]>, components: Iterable<string>, anchor: readonly string[]): Map<string, Instance[]> {
  const out = new Map<string, Instance[]>();
  for (const c of components) {
    const list = (instances.get(c) ?? []).filter((i) => i.path.length >= anchor.length && anchor.every((x, k) => i.path[k] === x));
    if (list.length) out.set(c, list);
  }
  return out;
}

/** Whether placing `component` in `parent` would put a component inside itself: `parent` is `component` or is placed,
 *  through occurrences, somewhere inside it. */
export function wouldContainItself(occurrences: ReadonlyMap<string, Readonly<OccurrenceState>>, component: string, parent: string): boolean {
  if (parent === component) return true;
  const inside = new Set<string>([component]);
  // Every component placed inside `component`, transitively.
  let grew = true;
  while (grew) {
    grew = false;
    for (const o of occurrences.values()) {
      if (inside.has(o.parent) && !inside.has(o.component)) {
        inside.add(o.component);
        grew = true;
      }
    }
  }
  return inside.has(parent);
}

/** The views State carries, in creation order. */
export function occurrenceViews(occurrences: ReadonlyMap<string, Readonly<OccurrenceState>>, nameOf: (component: string) => string): OccurrenceView[] {
  return [...occurrences.values()].map((o) => ({ id: o.id, component: o.component, parent: o.parent, name: occurrenceName(nameOf(o.component), o.number), transform: [...o.transform], grounded: o.grounded, ...(o.bomType ? { bom_type: o.bomType } : {}) }));
}

/** An occurrence by id or by name (`Bracket:2`), or why not. */
export function resolveOccurrence(
  occurrences: ReadonlyMap<string, Readonly<OccurrenceState>>,
  nameOf: (component: string) => string,
  value: unknown,
): { readonly id: string } | { readonly error: string } {
  if (typeof value !== "string" || !value) return { error: "`occurrence` must be an occurrence id or name" };
  if (occurrences.has(value)) return { id: value };
  const hits = [...occurrences.values()].filter((o) => occurrenceName(nameOf(o.component), o.number) === value);
  if (hits.length === 1) return { id: hits[0]!.id };
  if (hits.length > 1) return { error: `ambiguous occurrence \`${clip(value)}\`; matching IDs: ${hits.map((h) => h.id).join(", ")}; use an occurrence ID` };
  return { error: `no occurrence \`${clip(value)}\`` };
}

/** The instance a `path` names (occurrence ids from the root down, ending at an occurrence of the component), or why
 *  not. */
export function instanceAt(instances: ReadonlyMap<string, readonly Instance[]>, component: string, path: unknown): { readonly instance: Instance } | { readonly error: string } {
  if (!Array.isArray(path) || path.length === 0 || path.some((x) => typeof x !== "string" || !x)) return { error: "`path` must list occurrence ids from the design down" };
  const hit = (instances.get(component) ?? []).find((i) => samePath(i.path, path));
  return hit ? { instance: hit } : { error: `no placement of this component at path ${clip(JSON.stringify(path))}` };
}

/** A placement a mirror derives from its source (upstream `OccurrenceMirror`, component_mirror.rs), stored as the placing
 *  entry's `mirror` param: the source occurrence, the mirror plane in world coordinates, and the reflection in the part's
 *  own frame that follows it so the placement stays rigid: across its own plane square to `axis` (0, 1, 2: X, Y, Z),
 *  through its own origin, or through the middle of its box when `mid` (`as: instance`, a part symmetric there). */
export interface MirrorSpec {
  readonly of: string;
  readonly plane: { readonly origin: Vec3; readonly normal: Vec3 };
  readonly axis: 0 | 1 | 2;
  readonly mid?: true;
}

function vec3(v: unknown): Vec3 | null {
  return Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === "number" && Number.isFinite(x)) ? [v[0], v[1], v[2]] : null;
}

/** The mirror a placing entry's params hold, or null. */
export function mirrorSpecOf(params: Readonly<Record<string, unknown>>): MirrorSpec | null {
  const m = params["mirror"];
  if (m === null || typeof m !== "object" || Array.isArray(m)) return null;
  const r = m as Record<string, unknown>;
  const plane = r["plane"] as Record<string, unknown> | undefined;
  const origin = vec3(plane?.["origin"]), normal = vec3(plane?.["normal"]);
  if (typeof r["of"] !== "string" || !origin || !normal || !(Math.hypot(...normal) > 0) || (r["axis"] !== 0 && r["axis"] !== 1 && r["axis"] !== 2)) return null;
  return { of: r["of"], plane: { origin, normal }, axis: r["axis"], ...(r["mid"] === true ? { mid: true as const } : {}) };
}

/** The reflection in a part's own plane square to `axis`, through `at` along that axis. */
export function ownReflection(axis: 0 | 1 | 2, at = 0): Mat34 {
  const n: Vec3 = [axis === 0 ? 1 : 0, axis === 1 ? 1 : 0, axis === 2 ? 1 : 0];
  const o: Vec3 = [n[0] * at, n[1] * at, n[2] * at];
  return reflectionMat(o, n)!;
}

/** Where a mirror places its occurrence within `parentWorld` (its parent's place in the world): the source's place in
 *  the world reflected across the plane, then reflected in the part's own plane (`own`), so the result is rigid. */
export function mirroredTransform(parentWorld: Mat34, sourceWorld: Mat34, spec: MirrorSpec, own: Mat34): Mat34 {
  const world = mulMat(reflectionMat(spec.plane.origin, spec.plane.normal)!, mulMat(sourceWorld, own));
  return tidyMat(orthonormalised(mulMat(invertRigid(parentWorld), world)));
}

/** The own-frame axis a mirror reflects in: the part's own axis nearest the mirror plane's normal as the source's place
 *  in the world turns it, so the mirrored part keeps the source's orientation as far as it can. */
export function nearestOwnAxis(sourceWorld: Mat34, normal: Vec3): 0 | 1 | 2 {
  let best: 0 | 1 | 2 = 0, score = -1;
  for (const k of [0, 1, 2] as const) {
    const col: Vec3 = [sourceWorld[k]!, sourceWorld[4 + k]!, sourceWorld[8 + k]!];
    const d = Math.abs(col[0] * normal[0] + col[1] * normal[1] + col[2] * normal[2]) / (Math.hypot(...normal) || 1);
    if (d > score + 1e-12) (best = k), (score = d);
  }
  return best;
}

/** What `resolveMirroredPlacements` asks for the middle of a part: of the box round the bodies of a component. */
export const middlesOf = <B>(bodies: ReadonlyMap<string, { readonly component: string; readonly body: B }>, boxOf: (body: B) => { readonly min: Vec3; readonly max: Vec3 }) => (component: string, axis: 0 | 1 | 2): number | null => {
  let lo = Infinity, hi = -Infinity;
  for (const b of bodies.values()) {
    if (b.component !== component) continue;
    const box = boxOf(b.body);
    lo = Math.min(lo, box.min[axis]);
    hi = Math.max(hi, box.max[axis]);
  }
  return lo <= hi ? (lo + hi) / 2 : null;
};

/** Resolves every mirrored placement in creation order (one may mirror another): each gets its transform from its
 *  source's place in the world as it stands now. Returns the ones that could not be placed, with why (their source is
 *  gone, or it or their parent is placed nowhere); those keep the identity. `midOf` answers the middle of a component's
 *  box along its own axis, in its own frame (null: it shows nothing). */
export function resolveMirroredPlacements(
  occurrences: Map<string, OccurrenceState>,
  mirrored: ReadonlyMap<string, MirrorSpec>,
  midOf: (component: string, axis: 0 | 1 | 2) => number | null,
): Map<string, string> {
  // Resolve in dependency order (if mirror B mirrors mirror A, or sits inside a mirrored parent, resolve the dependency
  // first regardless of map insertion / execution order).
  const ordered: [string, MirrorSpec][] = [];
  const mark = new Map<string, 1 | 2>();
  const visit = (id: string) => {
    if (mark.has(id)) return;
    const spec = mirrored.get(id);
    if (!spec) return;
    mark.set(id, 1);
    if (mirrored.has(spec.of)) visit(spec.of);
    const o = occurrences.get(id);
    if (o && mirrored.has(o.parent)) visit(o.parent);
    const src = occurrences.get(spec.of);
    if (src && mirrored.has(src.parent)) visit(src.parent);
    mark.set(id, 2);
    ordered.push([id, spec]);
  };
  for (const id of mirrored.keys()) visit(id);
  const failed = new Map<string, string>();
  for (const [id, spec] of ordered) {
    const o = occurrences.get(id);
    if (!o) continue;
    const source = occurrences.get(spec.of);
    if (!source) {
      failed.set(id, `the occurrence it mirrors (${spec.of}) is not in the design`);
      continue;
    }
    // Upstream placed_by: the source's world placement (occurrence_world, through its parent's first placement) and
    // the mirrored occurrence's parent's frame (component_transform).
    const placed = (c: string) => c === ROOT_COMPONENT || firstOccurrence(occurrences, c) !== undefined;
    const parentWorld = placed(o.parent) ? componentWorld(occurrences, o.parent) : undefined;
    const sourceParent = placed(source.parent) ? componentWorld(occurrences, source.parent) : undefined;
    if (!parentWorld || !sourceParent) {
      failed.set(id, "its parent or its source's parent is placed nowhere");
      continue;
    }
    let at = 0;
    if (spec.mid) {
      const mid = midOf(source.component, spec.axis);
      if (mid === null) {
        failed.set(id, "the part it mirrors shows nothing, so it has no middle to mirror in");
        continue;
      }
      at = mid;
    }
    o.transform = mirroredTransform(parentWorld, mulMat(sourceParent, source.transform), spec, ownReflection(spec.axis, at));
  }
  return failed;
}

/** What an occurrence command, as called or as its entry records it, may hold beyond the keys a call sends: the
 *  placement its entry stores (`transform`, `grounded`, `mirror`, `bom_type`). */
export const OCCURRENCE_LOGGED_KEYS: Readonly<Record<"occurrence.copy", readonly string[]>> = {
  "occurrence.copy": ["transform", "grounded", "mirror", "bom_type"],
};

/** `component.mirror.body` (NuoCAD's own; what component.mirror as opposite_hand records per body). */
export const MIRROR_BODY_KEYS = ["source", "axis", "name"] as const;

/** An occurrence command's refusal, with the reason (inputs clipped per docs/cad-api.md §3). */
export function occurrenceRefused(id: string, pointer: string, reason: string, got?: unknown): ErrorBase {
  const safe = clip(reason);
  return {
    code: "BadParams",
    what: `${id}: ${safe}`,
    fix: "change the arguments (component.list lists the components and their occurrences)",
    recovery: "fix the arguments and retry; nothing was changed",
    sideEffects: "none",
    context: { id, pointer, reason: safe, ...(got !== undefined ? { got: preview(got) } : {}) },
  };
}

const isId = (v: unknown) => typeof v === "string" && v.length > 0 && v.length <= MAX_ID_CHARS;
const isRef = (v: unknown) => isId(v) || v === 0;
const isPath = (v: unknown) => Array.isArray(v) && v.length > 0 && v.length <= MAX_PLACEMENT_DEPTH && v.every(isId);
const isVec = (v: unknown) => Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === "number" && Number.isFinite(x) && Math.abs(x) <= MAX_PLACEMENT_MM);

/** An angle in radians: reads a plain number of degrees, or a string such as "30 deg", "30°" or "0.5 rad". Upstream
 *  reads a plain number as radians; NuoCAD's angles are degrees everywhere (design.md decision 8, porting guide §5;
 *  owner's choice 2026-12-20). */
export function readAngleRad(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? (v * Math.PI) / 180 : null;
  if (typeof v !== "string") return null;
  const m = /^\s*([-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)\s*(deg|degrees?|°|rad|radians?)?\s*$/i.exec(v);
  if (!m) return null;
  const n = Number(m[1]);
  const unit = (m[2] ?? "deg").toLowerCase();
  return unit.startsWith("rad") ? n : (n * Math.PI) / 180;
}

/** Stateless checks of an occurrence command's params, as called and as logged (loadedParamsError). */
export function occurrenceParamsError(id: OccurrenceCommand | "component.mirror.body", p: Readonly<Record<string, unknown>>): ErrorBase | null {
  const r = (pointer: string, reason: string, got?: unknown) => occurrenceRefused(id, pointer, reason, got);
  const ref = (k: string, required = false) => (p[k] === undefined ? (required ? r(`/${k}`, `\`${k}\` is required`) : null) : isRef(p[k]) ? null : r(`/${k}`, `\`${k}\` must be an id or a name`, p[k]));
  const path = (k: string) => (p[k] === undefined || isPath(p[k]) ? null : r(`/${k}`, `\`${k}\` must list occurrence ids from the design down`, p[k]));
  const vec = (k: string) => (p[k] === undefined || isVec(p[k]) ? null : r(`/${k}`, `\`${k}\` must be [x, y, z] in mm (numbers; expressions wait for parameters, step P1)`, p[k]));
  const bool = (k: string) => (p[k] === undefined || typeof p[k] === "boolean" ? null : r(`/${k}`, `\`${k}\` must be true or false`, p[k]));
  const columnMajor = (k: string, tol?: number) => {
    const problem = columnMajorProblem(p[k], tol);
    return problem ? r(`/${k}`, `\`${k}\` ${problem}`, p[k]) : null;
  };
  const placement = (k: string) => (p[k] === undefined || rigidPlacement(p[k], 1e-6) !== null ? null : columnMajor(k, 1e-6) ?? r(`/${k}`, `\`${k}\` must be a rigid placement: 12 numbers (row-major 3×4, flat or as three rows) or 16 (4×4 ending [0, 0, 0, 1]), a rotation (no scale or mirror) and a translation within 1e9 mm`, p[k]));
  const mirror = () => (p["mirror"] === undefined || mirrorSpecOf(p) ? null : r("/mirror", "`mirror` must be {of, plane: {origin, normal}, axis: 0|1|2, mid?: true}", p["mirror"]));
  const bomType = () => (p["bom_type"] === undefined || placedBomType(p) ? null : r("/bom_type", `\`bom_type\` is one of ${BOM_TYPES.join(", ")}`, p["bom_type"]));
  const first = (...checks: (ErrorBase | null)[]) => checks.find((c) => c !== null) ?? null;
  switch (id) {
    case "occurrence.copy": {
      if (p["component"] === undefined && p["occurrence"] === undefined) return r("/component", "`component` or `occurrence` is required: what to place again");
      if (p["transform"] !== undefined && (p["translate"] !== undefined || p["in_place"] !== undefined)) return r("/transform", "`transform` places the copy outright: not with `translate` or `in_place`");
      return first(ref("component"), ref("occurrence"), path("path"), ref("parent"), vec("translate"), bool("in_place"), path("parent_path"), placement("transform"), bool("grounded"), mirror(), bomType());
    }
    case "occurrence.move": {
      const absolute = ["to", "to_matrix"].filter((k) => p[k] !== undefined);
      const relative = ["translate", "axis", "angle", "origin", "matrix"].filter((k) => p[k] !== undefined);
      if (absolute.length > 1) return r("/to_matrix", "`to` and `to_matrix` are two ways to say where it goes: give one");
      if (absolute.length && relative.length) return r(`/${relative[0]}`, `\`${absolute[0]}\` places it outright: not with ${relative.map((k) => `\`${k}\``).join(", ")}`);
      if (p["matrix"] !== undefined && relative.length > 1) return r("/matrix", "`matrix` is the whole move: not with translate, axis, angle or origin");
      if (!absolute.length && !relative.length) return r("/translate", "a move needs translate, axis and angle, matrix, to or to_matrix");
      if ((p["axis"] === undefined) !== (p["angle"] === undefined)) return r(p["axis"] === undefined ? "/axis" : "/angle", "`axis` and `angle` go together");
      if (p["origin"] !== undefined && p["axis"] === undefined) return r("/origin", "`origin` is the point a turn is about: give `axis` and `angle` too");
      if (p["angle"] !== undefined && readAngleRad(p["angle"]) === null) return r("/angle", "`angle` must be degrees (a number) or a string such as \"30 deg\" or \"0.5 rad\"", p["angle"]);
      if (p["space"] !== undefined && p["space"] !== "local" && p["space"] !== "world") return r("/space", "space must be local or world", p["space"]);
      if (p["tolerance"] !== undefined && !(typeof p["tolerance"] === "number" && p["tolerance"] > 0 && p["tolerance"] <= MAX_ROTATION_TOLERANCE)) return r("/tolerance", `\`tolerance\` must be above 0 and at most ${MAX_ROTATION_TOLERANCE}`, p["tolerance"]);
      for (const k of ["matrix", "to_matrix"]) if (p[k] !== undefined && readMat(p[k]) === null) return columnMajor(k, typeof p["tolerance"] === "number" ? p["tolerance"] : undefined) ?? r(`/${k}`, `\`${k}\` must be 12 numbers (row-major 3×4, flat or as three rows) or 16 (a 4×4 ending [0, 0, 0, 1])`, p[k]);
      if (p["to"] !== undefined) {
        const to = p["to"];
        if (to === null || typeof to !== "object" || Array.isArray(to) || Object.keys(to).some((k) => k !== "position" && k !== "axis" && k !== "angle")) return r("/to", "`to` must be {position: [x, y, z], axis?: [x, y, z], angle?}", to);
        const t = to as Record<string, unknown>;
        if (!isVec(t["position"])) return r("/to/position", "`to.position` must be [x, y, z] in mm", t["position"]);
        if ((t["axis"] === undefined) !== (t["angle"] === undefined)) return r("/to/axis", "`to.axis` and `to.angle` go together");
        if (t["axis"] !== undefined && !isVec(t["axis"])) return r("/to/axis", "`to.axis` must be [x, y, z]", t["axis"]);
        if (t["angle"] !== undefined && readAngleRad(t["angle"]) === null) return r("/to/angle", "`to.angle` must be degrees (a number) or a string such as \"30 deg\" or \"0.5 rad\"", t["angle"]);
      }
      if (p["capture"] === false) return r("/capture", "`capture: false` keeps a move pending until Capture Position, which is not ported: every move is captured (placements in the log, step A1)");
      if (p["until_contact"] !== undefined) return r("/until_contact", "`until_contact` is not ported yet: a move that stops at the first contact waits for a swept-volume check");
      return first(ref("occurrence", true), path("path"), vec("translate"), vec("axis"), vec("origin"), bool("capture"), bool("move_grounded"), bool("keep_joints"));
    }
    case "occurrence.ground":
      return first(ref("occurrence", true), path("path"), bool("grounded"));
    case "occurrence.reparent":
      if (p["parent"] === undefined) return r("/parent", "`parent` is required: the component it goes into (0 or \"root\" for the design)");
      return first(ref("occurrence", true), path("path"), ref("parent"), path("parent_path"));
    case "component.paste_new":
      if (p["component"] === undefined && p["occurrence"] === undefined) return r("/component", "`component` or `occurrence` is required: what to copy");
      return first(ref("component"), ref("occurrence"), path("path"), ref("parent"), bool("in_place"), path("parent_path"), vec("translate"));
    case "component.mirror": {
      const list = p["components"];
      if (!Array.isArray(list) || list.length === 0 || list.length > 1000 || !list.every(isId)) return r("/components", "`components` must list 1…1000 component or occurrence names", list);
      const plane = p["plane"];
      const named = typeof plane === "string" && ["XY", "XZ", "YZ"].includes(plane.toUpperCase());
      const custom = plane !== null && typeof plane === "object" && !Array.isArray(plane) && isVec((plane as Record<string, unknown>)["origin"]) && isVec((plane as Record<string, unknown>)["normal"]) && Object.keys(plane).every((k) => k === "origin" || k === "normal");
      if (!named && !custom) return r("/plane", "`plane` must be XY, XZ, YZ or {origin: [x, y, z], normal: [x, y, z]} in world coordinates (a construction plane is not taken here yet)", plane);
      if (custom && !(Math.hypot(...((plane as { normal: number[] }).normal as [number, number, number])) > 1e-12)) return r("/plane/normal", "the plane's normal must not be zero", plane);
      const as = typeof p["as"] === "string" ? p["as"].trim().toLowerCase() : p["as"];
      if (as !== undefined && as !== "instance" && as !== "opposite_hand" && as !== "opposite") return r("/as", `\`as\` must be instance or opposite_hand, not ${JSON.stringify(p["as"])}`, p["as"]);
      const sym = typeof p["symmetry"] === "string" ? p["symmetry"].trim().toUpperCase() : p["symmetry"];
      if (sym !== undefined && !["AUTO", "X", "Y", "Z"].includes(sym as string)) return r("/symmetry", `\`symmetry\` must be auto, X, Y or Z, not ${JSON.stringify(p["symmetry"])}`, p["symmetry"]);
      return bool("follow");
    }
    case "component.mirror.body": {
      if (!isId(p["source"])) return r("/source", "`source` must be the step id that made the body it mirrors", p["source"]);
      if (p["axis"] !== 0 && p["axis"] !== 1 && p["axis"] !== 2) return r("/axis", "`axis` must be 0, 1 or 2 (the part's own X, Y or Z)", p["axis"]);
      if (!isId(p["name"]) || !(p["name"] as string).trim()) return r("/name", "`name` must name the mirrored body", p["name"]);
      return null;
    }
  }
}
