// A face, edge or corner through the changes of its body. A reference `{step, role}` names an entity as one step left it,
// and a view shows the bodies as the last step left them: a chamfer makes a face `{chamfer, top}` of `{extrude, top}`, and
// a join `{join, <extrude>:top}`, on whichever body took it in. Commands find the entity of an older reference by its
// place on the body (replay.ts faceIndexOn); a view follows it through each step that changed the body since, or back
// through those that were undone. It compares names in full: the role with the step that made its body in front of each
// part, which is how a boolean writes it (replay.ts qualified). A step keeps the full name of what it keeps, except where
// it cuts something into pieces, which the kernel numbers (`top`, `top#2`): the runtime notes what those were before it
// (`was`, from FaceInfo.of), so a piece is told from the others whatever moves or is cut after. When an earlier step is
// edited or deleted, the steps after it may number the pieces another way: a view that kept what the steps built before
// (`before`) follows what it meant from the last step that is as it was.
// Shared by the app's marks, view.fit and view.highlight (refs.ts) and the live 3D view in the chat
// (src/mcp/app/scene.ts).

import type { Topology, Vec3 } from "../kernel/types.js";
import { POSITIONAL_ROLE, roleParts } from "../ops/roles.js";

/** A body as a step left it: the step that made the body (`maker`: which body it is, whatever its name). */
export interface BodyStep {
  readonly step: string;
  readonly maker: string;
}

/** What a step made of one body. */
export interface BuiltBody {
  readonly maker: string;
  /** What it was built from: the body before the step, and each body the step took in (a tool that a join or a cut used
   *  up; one it kept goes on by itself). Empty for a new body. */
  readonly from: readonly BodyStep[];
  /** The full names (a corner's marked, cornerName) the step gave to what had another before it, each with that one: the pieces of what it cut apart. Those
   *  of a face that is new at the step, as of a slot's wall across an earlier slot, with the name of the whole. Null where
   *  nothing says what it was. Every other name is as it was, or new. */
  readonly was?: Readonly<Record<string, string | null>>;
  /** `was` was left out (scenePayload.ts builtWithin), so nothing is followed through the step. Its digest (namesDigest)
   *  still says whether the step gives the same names after an earlier one was edited. */
  readonly unsure?: string;
}

/** By step id, for every step that built a body, each body it changed. */
export type Built = Readonly<Record<string, readonly BuiltBody[]>>;

export type Ref = { readonly step: string; readonly role?: string | undefined };

/** `role`, on the body `maker` made, as a full name: the same after every step that kept it. Null for a place in a list
 *  (POSITIONAL_ROLE), which any change of the body moves. `isStep`: whether an id is one of a step, by which a part that a
 *  boolean named in full is known. */
export function fullName(role: string, maker: string, isStep: (id: string) => boolean): string | null {
  return POSITIONAL_ROLE.test(role) ? null : joined(roleParts(role).map((p) => fullPart(p, maker, isStep)));
}
const joined = (parts: readonly string[]): string => [...parts].sort().join("|");
/** An edge of one face: an open one (`open:<face>`), or where the face meets itself (`seam:<face>`). */
const ONE_FACE = /^(?:open|seam):/;
/** The step comes before the face's own name: `open:<maker>:top`, however the boolean or the stitch wrote it. */
const fullPart = (part: string, maker: string, isStep: (id: string) => boolean): string => {
  const colon = part.indexOf(":"), named = colon > 0 && isStep(part.slice(0, colon));
  const by = named ? part.slice(0, colon) : maker, own = named ? part.slice(colon + 1) : part;
  const edge = ONE_FACE.exec(own)?.[0];
  return edge ? edge + fullPart(own.slice(edge.length), by, isStep) : `${by}:${own}`;
};

/** What a reference names. A corner may have the role of an edge or a face: where a hole's rim closes (`side:c1|top`), or
 *  where an open sheet's one face ends (`top`). So its full name is marked, and never taken for theirs. */
export type EntityKind = "face" | "edge" | "vertex";
const CORNER = "corner ";
const cornerName = (name: string): string => CORNER + name;

const PLACE_MM = 1e-5;
const samePlace = (a: Vec3, b: Vec3): boolean => distance(a, b) <= PLACE_MM;
const distance = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

type Named = { readonly role: string; readonly of?: string };

/** Past so many ways to read an edge's or corner's name by what its faces were, none is tried. */
const MAX_KEYS = 64;

/** BuiltBody.was of a body that a step left as `now`, built from the bodies `before` it. Undefined when every name is as it
 *  was, or new. */
export function namesBefore(now: Topology, maker: string, before: readonly { readonly maker: string; readonly topology: Topology }[], isStep: (id: string) => boolean): BuiltBody["was"] {
  // A body of the step's own, whose faces it took out of another (surface.unstitch), has the names of that one.
  const own = !before.some((b) => b.maker === maker);
  const renames = (t: Topology) => t.faces.some((f) => f.role.includes("#") || f.also) || t.edges.some((e) => e.of !== undefined) || (t.vertices ?? []).some((v) => v.of !== undefined);
  if (!before.length || (!own && !renames(now) && !before.some((b) => renames(b.topology)))) return undefined;
  const was: Record<string, string | null> = {};
  const note = (role: string, then: string | null, mark = (name: string) => name) => {
    const name = fullName(role, maker, isStep);
    if (name !== null && name !== then) was[mark(name)] = then === null ? null : mark(then);
  };

  // A face: the kernel says what a piece was (`of`). A step that cuts more than once numbers pieces of pieces, whose
  // numbers go one by one until the body before the step had the name.
  const faces = new Map<string, Vec3>();
  for (const b of before) for (const f of b.topology.faces) faces.set(fullPart(f.role, b.maker, isStep), f.center);
  /** By the role a face has now, what it was: its own name then first, and the names of those merged into it. */
  const faceWas = new Map<string, readonly string[]>();
  for (const f of now.faces) {
    const full = fullPart(f.role, maker, isStep), at = faces.get(full);
    const also = (f.also ?? []).map((x) => fullPart(x, maker, isStep)).filter((x) => faces.has(x));
    // One the step left as it was, `of` and all. With a face merged into it, it may have its centre still.
    const kept = at !== undefined && samePlace(at, f.center);
    if (kept && !also.length) continue;
    let name = full;
    if (own && !at) name = before.map((b) => fullPart(f.role, b.maker, isStep)).find((n) => faces.has(n)) ?? full;
    else if (!kept && f.role.includes("#")) {
      if (f.of !== undefined) name = fullPart(f.of, maker, isStep);
      while (!faces.has(name) && /#\d+$/.test(name)) name = name.replace(/#\d+$/, "");
      // New at this step: a piece of what it made, or numbered from the start.
      if (!faces.has(name) && f.of === undefined) name = full;
    }
    faceWas.set(f.role, [name, ...also.filter((x) => x !== name)]);
    note(f.role, name);
  }

  // An edge or a corner: what lay between the same faces before, any of those that are one face now. The kernel numbers
  // those between the same faces by where they are, anew at each step, so of several their places tell which it was.
  const follow = <T extends Named>(list: readonly T[], olds: readonly { readonly maker: string; readonly list: readonly T[] }[], place: (x: T) => Vec3, corner: boolean) => {
    const noteOne = (role: string, then: string | null) => note(role, then, corner ? cornerName : undefined);
    const groups = new Map<string, { name: string; at: Vec3 }[]>(), names = new Set<string>();
    for (const o of olds) {
      for (const x of o.list) {
        const key = fullName(x.of ?? x.role, o.maker, isStep), name = fullName(x.role, o.maker, isStep);
        if (key === null || name === null) continue;
        names.add(name);
        const group = groups.get(key);
        if (group) group.push({ name, at: place(x) });
        else groups.set(key, [{ name, at: place(x) }]);
      }
    }
    /** What lay between the same faces was called one of these; the first by the faces' own names. None when they are too many. */
    const keysOf = (role: string): string[] => {
      let keys: string[][] = [[]];
      for (const p of roleParts(role)) {
        const edge = ONE_FACE.exec(p)?.[0] ?? "", face = p.slice(edge.length);
        const then = (faceWas.get(face) ?? [fullPart(face, maker, isStep)]).map((n) => edge + n);
        if (keys.length * then.length > MAX_KEYS) return [];
        keys = then.flatMap((n) => keys.map((k) => [...k, n]));
      }
      return [...new Set(keys.map(joined))];
    };
    const taken = new Set<string>();
    const left: { role: string; at: Vec3; group: { name: string; at: Vec3 }[] }[] = [];
    for (const x of list) {
      const role = x.of ?? x.role;
      if (POSITIONAL_ROLE.test(role)) continue;
      const keys = keysOf(role), key = keys[0], group = keys.flatMap((k) => groups.get(k) ?? []);
      if (key === undefined) noteOne(x.role, null);
      else if (!group.length) {
        // New at this step, and not what had its name or its number before: on a new face, a piece of what lies there (as a
        // new face's pieces are), else nothing says.
        const name = fullName(x.role, maker, isStep)!, onNew = roleParts(key).some((p) => !faces.has(p.replace(ONE_FACE, "")));
        if (key !== name || names.has(name)) noteOne(x.role, onNew && !names.has(key) ? key : null);
      } else if (group.length === 1) noteOne(x.role, group[0]!.name);
      else {
        const same = group.filter((g) => samePlace(g.at, place(x)));
        if (same.length === 1) (taken.add(same[0]!.name), noteOne(x.role, same[0]!.name));
        else left.push({ role: x.role, at: place(x), group });
      }
    }
    // What is left came of the one that is no longer where it was, when there is one such and it is the nearest. A corner that
    // is not where one was is another corner.
    for (const { role, at, group } of left) {
      const open = group.filter((g) => !taken.has(g.name));
      noteOne(role, !corner && open.length === 1 && group.every((g) => distance(g.at, at) >= distance(open[0]!.at, at)) ? open[0]!.name : null);
    }
  };
  follow(now.edges, before.map((b) => ({ maker: b.maker, list: b.topology.edges })), (e) => e.midpoint, false);
  follow(now.vertices ?? [], before.map((b) => ({ maker: b.maker, list: b.topology.vertices ?? [] })), (v) => v.point, true);
  return Object.keys(was).length ? was : undefined;
}

/** A body as a view shows it (BodyView, SceneBody): its name, the step that changed it last and the one that made it. */
export type LiveBody = BodyStep & { readonly name: string };

const keyOf = (b: BodyStep): string => `${b.step} ${b.maker}`;
const partsOf = (built: Built, step: string): readonly BuiltBody[] => (Object.hasOwn(built, step) ? built[step]! : []);
const partOf = (built: Built, b: BodyStep): BuiltBody | undefined => partsOf(built, b.step).find((p) => p.maker === b.maker);

/** `since` by the two bodies, for each design's steps: every entity of a body asks for the same few. */
const walked = new WeakMap<Built, Map<string, BuiltBody[] | null>>();

/** What the steps after `then` did to the body on its way to `now`, oldest first; null when `now` was not built from it. */
function since(then: BodyStep, now: BodyStep, built: Built): BuiltBody[] | null {
  let of = walked.get(built);
  if (!of) walked.set(built, (of = new Map()));
  const key = `${keyOf(then)} ${keyOf(now)}`;
  let steps = of.get(key);
  if (steps === undefined) of.set(key, (steps = walk(then, now, built)));
  return steps;
}
function walk(then: BodyStep, now: BodyStep, built: Built): BuiltBody[] | null {
  const end = keyOf(then), next = new Map<string, BodyStep | null>([[keyOf(now), null]]);
  for (const open: BodyStep[] = [now]; open.length; ) {
    const b = open.pop()!;
    if (keyOf(b) === end) {
      const out: BuiltBody[] = [];
      for (let x = next.get(end) ?? null; x; x = next.get(keyOf(x)) ?? null) out.push(partOf(built, x)!);
      return out;
    }
    for (const f of partOf(built, b)?.from ?? []) if (!next.has(keyOf(f))) (next.set(keyOf(f), b), open.push(f));
  }
  return null;
}

/** The full names that `names` have after `steps`: every piece of what one of them cut apart. Null when a step is unsure. */
function after(names: ReadonlySet<string>, steps: readonly BuiltBody[]): ReadonlySet<string> | null {
  let now = names;
  for (const { was, unsure } of steps) {
    if (unsure) return null;
    if (!was) continue;
    const next = new Set([...now].filter((n) => !Object.hasOwn(was, n)));
    for (const [name, then] of Object.entries(was)) if (then !== null && now.has(then)) next.add(name);
    now = next;
  }
  return now;
}

/** The full name `now`, a reference the view gives an entity of `body`, has on the body as it stands. The view may name an
 *  edge or a corner by an earlier step, under the role it has now (runtime.ts edgeRefs). */
function nameNow(now: Ref, kind: EntityKind, body: LiveBody, built: Built): string | null {
  const nameOn = (maker: string) => {
    const name = now.role === undefined ? null : fullName(now.role, maker, (id) => Object.hasOwn(built, id));
    return name !== null && kind === "vertex" ? cornerName(name) : name;
  };
  const name = nameOn(body.maker);
  if (name === null || now.step === body.step) return name;
  for (const p of partsOf(built, now.step)) {
    const steps = since({ step: now.step, maker: p.maker }, body, built);
    const then = steps && nameOn(p.maker);
    const names = steps && then !== null ? after(new Set([then]), steps) : null;
    if (names) return names.size === 1 ? [...names][0]! : names.has(name) ? name : null;
  }
  return null;
}

/** Finds an entity on the bodies as they stand: whether `now`, the reference the view gives an entity of `body`, is one it
 *  was followed to. */
export type Followed = (body: LiveBody, now: Ref, kind: EntityKind) => boolean;

/** What `name` was before `step`: null when nothing says. And whether it is one of several pieces the step made of that. */
function beforeStep(step: BuiltBody, name: string): { readonly then: string | null; readonly piece: boolean } {
  const was = step.was ?? {};
  return Object.hasOwn(was, name) ? { then: was[name]!, piece: true } : { then: name, piece: Object.values(was).includes(name) };
}

/** Follows the entity `name` (a full name) that `at` had to the `bodies` there are now: every piece a later step left of
 *  it, on whichever body took it in. Where the step is no longer in the design (undone), back to what the entity was before
 *  it, and on from there. Never to a neighbour, a copy or another body's. `piece`: `name` is the whole of which the entity
 *  was one piece, by a step that is gone or edited. That whole is it only on the body as `at` left it: a later step may
 *  have cut the piece away, and no name says what is left of which. */
function followName(at: BodyStep, name: string, piece: boolean, bodies: readonly LiveBody[], built: Built): Followed {
  const found = new Map<string, ReadonlySet<string>>();
  const seen = new Set<string>();
  const go = (b: BodyStep, n: string, piece: boolean): void => {
    const part = partOf(built, b), k = `${keyOf(b)} ${piece} ${n}`;
    if (!part || seen.has(k)) return;
    seen.add(k);
    let on = false;
    for (const x of bodies) {
      const steps = since(b, x, built);
      if (!steps) continue;
      on = true;
      const names = piece && steps.length ? null : after(new Set([n]), steps);
      if (names) found.set(x.maker, new Set([...(found.get(x.maker) ?? []), ...names]));
    }
    if (on || part.unsure) return;
    const back = beforeStep(part, n);
    if (back.then !== null) for (const f of part.from) go(f, back.then, piece || back.piece);
  };
  go(at, name, piece);
  return (body, now, kind) => {
    const names = found.get(body.maker);
    if (!names?.size) return false;
    const n = nameNow(now, kind, body, built);
    return n !== null && names.has(n);
  };
}

const either = (all: readonly Followed[]): Followed => (body, now, kind) => all.some((is) => is(body, now, kind));

/** A short digest of `text` (32-bit FNV-1a). */
export function digest(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(36);
}
/** What stands for the names a step gave (BuiltBody.was) where they are left out. */
export const namesDigest = (was: BuiltBody["was"]): string => digest(JSON.stringify(was ?? {}));

/** Whether a step made the same of a body in both records: from the same bodies, with the same names. */
function sameStep(a: BuiltBody | undefined, b: BuiltBody | undefined): boolean {
  if (!a || !b || a.from.length !== b.from.length || !a.from.every((f, i) => keyOf(f) === keyOf(b.from[i]!))) return false;
  if (a.unsure !== undefined || b.unsure !== undefined) return (a.unsure ?? namesDigest(a.was)) === (b.unsure ?? namesDigest(b.was));
  const x = Object.entries(a.was ?? {}), y = b.was ?? {};
  return x.length === Object.keys(y).length && x.every(([name, then]) => Object.hasOwn(y, name) && y[name] === then);
}

/** `stands` by the body, for each two records compared. */
const compared = new WeakMap<Built, WeakMap<Built, Map<string, boolean>>>();

/** Whether the body `b`, and every one it was built from, has in `built` the names it had in `before`. It has not when an
 *  earlier step was edited or deleted so that it cuts something else: the steps after it then number the pieces anew. */
function stands(b: BodyStep, before: Built, built: Built): boolean {
  if (before === built) return true;
  let of = compared.get(before);
  if (!of) compared.set(before, (of = new WeakMap()));
  let known = of.get(built);
  if (!known) of.set(built, (known = new Map()));
  const key = keyOf(b);
  let is = known.get(key);
  if (is === undefined) {
    const part = partOf(before, b);
    known.set(key, (is = sameStep(part, partOf(built, b)) && part!.from.every((f) => stands(f, before, built))));
  }
  return is;
}

/** Follows the entity `name` that `at` had by the record `before` (followName). Where a step has other names since, what
 *  the entity was before that step is followed, through the steps as they are now. */
function followSince(at: BodyStep, name: string, before: Built, bodies: readonly LiveBody[], built: Built): Followed {
  const all: Followed[] = [];
  const go = (b: BodyStep, n: string, piece: boolean): void => {
    if (stands(b, before, built)) return void all.push(followName(b, n, piece, bodies, built));
    const part = partOf(before, b);
    if (!part || part.unsure) return;
    const back = beforeStep(part, n);
    if (back.then !== null) for (const f of part.from) go(f, back.then, piece || back.piece);
  };
  go(at, name, false);
  return either(all);
}

/** Whether what the step `step` named has the same names still (`stands`), so a reference of that time means what it did. */
export const refStands = (step: string, before: Built, built: Built): boolean => partsOf(before, step).every((p) => stands({ step, maker: p.maker }, before, built));

/** Whether `step` gave an entity the role `role`, by the topology it left; true when that is not known (an undone step's). A
 *  role its step never gave names nothing, though a body the step's joined later may have it. */
export function roleGiven(step: string, role: string, steps: readonly { readonly stepId: string; readonly topology?: Topology | undefined }[]): boolean {
  const made = steps.find((x) => x.stepId === step)?.topology;
  return !made || [made.faces, made.edges, made.vertices ?? []].some((list) => list.some((x) => x.role === role));
}

/** The bodies the step `step` changed, each by the step that made it. */
export const makersAt = (step: string, built: Built): readonly string[] => partsOf(built, step).map((p) => p.maker);

/** Follows the entity the reference `ref` named in the record `before` to the `bodies` there are now (followSince). A step
 *  that changed several bodies may have named one on each. Null when no name says: a place in a list, or a step the design
 *  does not know. */
export function followRef(ref: Ref, bodies: readonly LiveBody[], built: Built, before: Built = built): Followed | null {
  if (ref.role === undefined) return null;
  const all = partsOf(before, ref.step).flatMap((p) => {
    const name = fullName(ref.role!, p.maker, (id) => Object.hasOwn(before, id));
    // The reference does not say whether it is of a corner.
    return name === null ? [] : [name, cornerName(name)].map((n) => followSince({ step: ref.step, maker: p.maker }, n, before, bodies, built));
  });
  return all.length ? either(all) : null;
}

/** Follows an entity of `body`, which a view named `ref` when it stood so, to the `bodies` there are now (followSince).
 *  `before`: what the steps built as that view had it. Null when no name says. */
export function followFrom(body: LiveBody, ref: Ref, kind: EntityKind, before: Built, bodies: readonly LiveBody[], built: Built): Followed | null {
  const name = nameNow(ref, kind, body, before);
  return name === null ? null : followSince(body, name, before, bodies, built);
}
