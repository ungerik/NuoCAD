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

import type { EdgeInfo, Topology, Vec3 } from "../kernel/types.js";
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
  /** The bodies it has names from and did not use up: the one it is a copy of, a tool that a cut kept. What they were built
   *  from says what those names mean, but nothing on them is followed to this body. */
  readonly beside?: readonly BodyStep[];
  /** The full names (a corner's marked, cornerName) the step gave to what had another before it, each with that one, or
   *  with several that are one now: the pieces of what it cut apart, and what it joined. Those of a face that is new at the
   *  step, as of a slot's wall across an earlier slot, with the name of the whole. Null where nothing says what it was.
   *  Every other name is as it was, or new. */
  readonly was?: Readonly<Record<string, string | readonly string[] | null>>;
  /** Of an import's step: the file it reads and the body in it (sources.ts importSource). The names of its faces are their
   *  numbers in that file, so another file's (a link that was updated) are other faces. */
  readonly source?: string;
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

/** The steps in front of a part of a full name: `f` of `f:top` and of `open:f:top`, `m` and `f` of `m:f:top`, a copy's. */
function stepsOf(part: string, isStep: (id: string) => boolean): string[] {
  const words = part.replace(ONE_FACE, "").split(":"), end = words.findIndex((w) => !isStep(w));
  return end < 0 ? words : words.slice(0, end);
}

/** The steps that the names of a body's faces tell of, its maker too. */
export function toldBy(t: Topology, maker: string, isStep: (id: string) => boolean): ReadonlySet<string> {
  return new Set([maker, ...t.faces.flatMap((f) => stepsOf(fullPart(f.role, maker, isStep), isStep))]);
}

/** BuiltBody.beside of the body that `at.step` left with names that tell of the steps `told`: of the `others` there were,
 *  each with what its names tell of, those that made a step in `told` which no body it was built `from` tells of. For a step
 *  that made no body (a round), the first whose names tell of it. */
export function besides<T extends BodyStep & { readonly told: ReadonlySet<string> }>(at: BodyStep, told: ReadonlySet<string>, from: readonly T[], others: readonly T[]): T[] {
  const ids = [...told].filter((id) => id !== at.step && id !== at.maker && !from.some((b) => b.told.has(id)));
  const out = ids.length ? others.filter((b) => b.maker !== at.maker && ids.includes(b.maker)) : [];
  for (const id of ids) {
    const b = out.some((x) => x.told.has(id)) ? undefined : others.find((x) => x.maker !== at.maker && x.told.has(id));
    if (b) out.push(b);
  }
  return out;
}

type Line = readonly [Vec3, Vec3];
/** The ends of a straight edge of `t`: the corners on both its faces that its midpoint lies half way between, the nearest
 *  such. Null for any other edge. */
function endsOn(t: Topology): (e: EdgeInfo) => Line | null {
  const on = new Map<string, Vec3[]>();
  for (const v of t.vertices ?? []) {
    const parts = roleParts(v.of ?? v.role);
    for (const [i, a] of parts.entries()) {
      for (const b of parts.slice(i + 1)) {
        const key = joined([a, b]), points = on.get(key);
        if (points) points.push(v.point);
        else on.set(key, [v.point]);
      }
    }
  }
  return (e) => {
    const m = e.midpoint, corners = (on.get(joined(roleParts(e.of ?? e.role))) ?? []).map((at) => ({ at, far: distance(at, m) })).sort((a, b) => a.far - b.far);
    for (const [i, { at, far }] of corners.entries()) {
      const across: Vec3 = [2 * m[0] - at[0], 2 * m[1] - at[1], 2 * m[2] - at[2]];
      // The other end is as far away, so it comes right after this one.
      for (let k = i + 1; k < corners.length && corners[k]!.far - far <= PLACE_MM; k++) if (samePlace(corners[k]!.at, across)) return [at, corners[k]!.at];
    }
    return null;
  };
}
/** Whether two straight edges have a stretch in common. */
function overlap([a, b]: Line, other: Line): boolean {
  const l = distance(a, b), u = [(b[0] - a[0]) / l, (b[1] - a[1]) / l, (b[2] - a[2]) / l] as const;
  const along = other.map((p) => (p[0] - a[0]) * u[0] + (p[1] - a[1]) * u[1] + (p[2] - a[2]) * u[2]);
  const onLine = other.every((p, i) => samePlace(p, [a[0] + u[0] * along[i]!, a[1] + u[1] * along[i]!, a[2] + u[2] * along[i]!]));
  return onLine && Math.min(l, Math.max(...along)) - Math.max(0, Math.min(...along)) > PLACE_MM;
}

/** An edge or a corner of a body: its role, and where it is. */
type Spot = { readonly role: string; readonly of?: string | undefined; readonly at: Vec3; readonly ends: Line | null };
const edgeSpots = (t: Topology): Spot[] => {
  const ends = endsOn(t);
  return t.edges.map((e) => ({ role: e.role, of: e.of, at: e.midpoint, ends: ends(e) }));
};
const cornerSpots = (t: Topology): Spot[] => (t.vertices ?? []).map((v) => ({ role: v.role, of: v.of, at: v.point, ends: null }));

/** Past so many ways to read an edge's or corner's name by what its faces were, none is tried. */
const MAX_KEYS = 64;

/** BuiltBody.was of a body that a step left as `now`, built from the bodies `before` it. Undefined when every name is as
 *  it was, or new. */
export function namesBefore(now: Topology, maker: string, before: readonly { readonly maker: string; readonly topology: Topology }[], isStep: (id: string) => boolean): BuiltBody["was"] {
  // A body of the step's own, whose faces it took out of another (surface.unstitch), has the names of that one.
  const own = !before.some((b) => b.maker === maker);
  const renames = (t: Topology) => t.faces.some((f) => f.role.includes("#") || f.also) || t.edges.some((e) => e.of !== undefined) || (t.vertices ?? []).some((v) => v.of !== undefined);
  const faces = new Map<string, Vec3>();
  /** The names that faces of two of the bodies have, as a tool's wall and the wall it cut have: which of them one is now,
   *  no name says. */
  const twice = new Set<string>();
  for (const b of before) {
    const own = b.topology.faces.map((f) => [fullPart(f.role, b.maker, isStep), f.center] as const);
    for (const [name] of own) if (faces.has(name)) twice.add(name);
    for (const [name, center] of own) faces.set(name, center);
  }
  if (!before.length || (!own && !renames(now) && !twice.size && !before.some((b) => renames(b.topology)))) return undefined;
  const was: Record<string, string | readonly string[] | null> = {};
  const note = (role: string, then: readonly string[], mark = (name: string) => name) => {
    const name = fullName(role, maker, isStep);
    if (name !== null && !(then.length === 1 && then[0] === name)) was[mark(name)] = then.length > 1 ? then.map(mark) : then.length ? mark(then[0]!) : null;
  };

  // A face: the kernel says what a piece was (`of`). A step that cuts more than once numbers pieces of pieces, whose
  // numbers go one by one until the body before the step had the name.
  /** By the role a face has now, what it was: its own name then first, and the names of those merged into it. */
  const faceWas = new Map<string, readonly string[]>();
  /** The faces that another became part of, one the step made too. */
  const grown = new Set<string>();
  for (const f of now.faces) {
    const full = fullPart(f.role, maker, isStep), at = faces.get(full);
    const also = (f.also ?? []).map((x) => fullPart(x, maker, isStep)).filter((x) => faces.has(x));
    if (f.also?.length) grown.add(f.role);
    // One the step left as it was, `of` and all. With a face merged into it, it may have its centre still.
    const kept = at !== undefined && samePlace(at, f.center);
    if (kept && !also.length && !twice.has(full)) continue;
    let name = full;
    if (own && !at) name = before.map((b) => fullPart(f.role, b.maker, isStep)).find((n) => faces.has(n)) ?? full;
    else if (!kept && f.role.includes("#")) {
      if (f.of !== undefined) name = fullPart(f.of, maker, isStep);
      while (!faces.has(name) && /#\d+$/.test(name)) name = name.replace(/#\d+$/, "");
      // New at this step: a piece of what it made, or numbered from the start.
      if (!faces.has(name) && f.of === undefined) name = full;
    }
    const all = [name, ...also.filter((x) => x !== name)], then = all.some((x) => twice.has(x)) ? [] : all;
    faceWas.set(f.role, then);
    note(f.role, then);
  }

  // An edge or a corner: what lay between the same faces before, any of those that are one face now, and in the same place.
  // The kernel numbers those between the same faces by where they are, anew at each step, and a face that another became
  // part of may meet its neighbour anew beside the edge it had, so the name alone does not say which it was.
  const follow = (kind: "edge" | "vertex", spots: (t: Topology) => readonly Spot[]) => {
    const mark = kind === "vertex" ? cornerName : undefined;
    type Then = Spot & { readonly name: string };
    const groups = new Map<string, Then[]>(), names = new Set<string>();
    for (const o of before) {
      for (const x of spots(o.topology)) {
        const key = fullName(x.of ?? x.role, o.maker, isStep), name = fullName(x.role, o.maker, isStep);
        if (key === null || name === null) continue;
        names.add(name);
        const group = groups.get(key);
        if (group) group.push({ ...x, name });
        else groups.set(key, [{ ...x, name }]);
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
    const left: { readonly x: Spot; readonly sure: boolean; readonly group: readonly Then[] }[] = [];
    for (const x of spots(now)) {
      const role = x.of ?? x.role;
      if (POSITIONAL_ROLE.test(role)) continue;
      const keys = keysOf(role), key = keys[0], group = keys.flatMap((k) => groups.get(k) ?? []);
      if (key === undefined) note(x.role, [], mark);
      else if (!group.length) {
        const name = fullName(x.role, maker, isStep)!, fresh = roleParts(key).filter((p) => !faces.has(p.replace(ONE_FACE, "")));
        // New at this step, and not what had its name or its number before: on a new face, a piece of what lies there (as a
        // new face's pieces are), else nothing says. Nor is one where two faces meet anew the one that an earlier step
        // took away between them (a chamfered edge).
        const whole = fresh.length > 0 && !names.has(key);
        if (key !== name || names.has(name) || !fresh.length) note(x.role, whole ? [key] : [], mark);
      } else {
        const same = group.filter((g) => samePlace(g.at, x.at));
        const then = same.length ? same : group.filter((g) => x.ends && g.ends && overlap(x.ends, g.ends));
        for (const g of then) taken.add(g.name);
        if (then.length) note(x.role, [...new Set(then.map((g) => g.name))], mark);
        else left.push({ x, sure: !roleParts(role).some((p) => grown.has(p.replace(ONE_FACE, ""))), group });
      }
    }
    // What is left lies where none did. Its name says what it was where the step moved that or cut a curve into pieces: when
    // that is the one there was, or the nearest of those not found, and no face grew. A corner or a straight edge beside one
    // that is where it was is another.
    for (const { x, sure, group } of left) {
      const open = group.filter((g) => !taken.has(g.name)), one = group.length === 1 ? group[0]! : undefined;
      const beside = one !== undefined && !open.length && (kind === "vertex" || (x.ends !== null && one.ends !== null));
      const nearest = kind === "edge" && open.length === 1 && group.every((g) => distance(g.at, x.at) >= distance(open[0]!.at, x.at)) ? open[0] : undefined;
      const then = !sure || beside ? undefined : (one ?? nearest);
      note(x.role, then ? [then.name] : [], mark);
    }
  };
  follow("edge", edgeSpots);
  follow("vertex", cornerSpots);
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

/** The names that BuiltBody.was gives as one name's. */
const thenOf = (then: string | readonly string[] | null): readonly string[] => (then === null ? [] : typeof then === "string" ? [then] : then);

/** The full names that `names` have after `steps`: every piece of what one of them cut apart. Null when a step is unsure. */
function after(names: ReadonlySet<string>, steps: readonly BuiltBody[]): ReadonlySet<string> | null {
  let now = names;
  for (const { was, unsure } of steps) {
    if (unsure) return null;
    if (!was) continue;
    const next = new Set([...now].filter((n) => !Object.hasOwn(was, n)));
    for (const [name, then] of Object.entries(was)) if (thenOf(then).some((n) => now.has(n))) next.add(name);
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

/** Whether the body `b` may have had something of the name `name`: every step the name tells of had a part in it, or in a
 *  body it has names from. */
function mayHave(b: BodyStep, name: string, built: Built): boolean {
  let of = pasts.get(built);
  if (!of) pasts.set(built, (of = new Map()));
  let past = of.get(keyOf(b));
  if (!past) {
    of.set(keyOf(b), (past = new Set()));
    const seen = new Set<string>();
    for (const open: BodyStep[] = [b]; open.length; ) {
      const x = open.pop()!, part = partOf(built, x);
      if (seen.has(keyOf(x))) continue;
      seen.add(keyOf(x));
      past.add(x.step).add(x.maker);
      open.push(...(part?.from ?? []), ...(part?.beside ?? []));
    }
  }
  const isStep = (id: string) => Object.hasOwn(built, id);
  return roleParts(name.replace(CORNER, "")).every((p) => stepsOf(p, isStep).every((id) => past!.has(id)));
}
const pasts = new WeakMap<Built, Map<string, Set<string>>>();

/** The bodies `part` was built from that may have had `name`: none before the step that gave it. */
const holding = (part: BuiltBody, name: string, built: Built): readonly BodyStep[] => part.from.filter((f) => mayHave(f, name, built));

/** What `name` was before `step`, all of those that the step made one: none when nothing says. `piece`: `name` may be only a
 *  piece of that one. */
function beforeStep(step: BuiltBody, name: string): readonly { readonly name: string; readonly piece: boolean }[] {
  const was = step.was ?? {};
  return (Object.hasOwn(was, name) ? thenOf(was[name]!) : [name]).map((then) => ({
    name: then,
    piece: then !== name || Object.entries(was).some(([other, of]) => other !== name && thenOf(of).includes(name)),
  }));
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
    for (const then of beforeStep(part, n)) for (const f of holding(part, then.name, built)) go(f, then.name, piece || then.piece);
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

/** Whether a step made the same of a body in both records: from the same bodies or the same file, with the same names. */
function sameStep(a: BuiltBody | undefined, b: BuiltBody | undefined): boolean {
  const same = (x: readonly BodyStep[] = [], y: readonly BodyStep[] = []) => x.length === y.length && x.every((f, i) => keyOf(f) === keyOf(y[i]!));
  if (!a || !b || a.source !== b.source || !same(a.from, b.from) || !same(a.beside, b.beside)) return false;
  if (a.unsure !== undefined || b.unsure !== undefined) return (a.unsure ?? namesDigest(a.was)) === (b.unsure ?? namesDigest(b.was));
  const x = Object.entries(a.was ?? {}), y = b.was ?? {};
  return x.length === Object.keys(y).length && x.every(([name, then]) => Object.hasOwn(y, name) && JSON.stringify(y[name]) === JSON.stringify(then));
}

/** `stands` by the body, for each two records compared. */
const compared = new WeakMap<Built, WeakMap<Built, Map<string, boolean>>>();

/** Whether the body `b`, and every one it was built from or has names from, has in `built` the names it had in `before`. It has not when an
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
    known.set(key, (is = sameStep(part, partOf(built, b)) && [...part!.from, ...(part!.beside ?? [])].every((f) => stands(f, before, built))));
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
    for (const then of beforeStep(part, n)) for (const f of holding(part, then.name, before)) go(f, then.name, piece || then.piece);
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
    const at = { step: ref.step, maker: p.maker };
    // The reference does not say whether it is of a corner.
    return name === null || !mayHave(at, name, before) ? [] : [name, cornerName(name)].map((n) => followSince(at, n, before, bodies, built));
  });
  return all.length ? either(all) : null;
}

/** Follows an entity of `body`, which a view named `ref` when it stood so, to the `bodies` there are now (followSince).
 *  `before`: what the steps built as that view had it. Null when no name says. */
export function followFrom(body: LiveBody, ref: Ref, kind: EntityKind, before: Built, bodies: readonly LiveBody[], built: Built): Followed | null {
  const name = nameNow(ref, kind, body, before);
  return name === null ? null : followSince(body, name, before, bodies, built);
}
