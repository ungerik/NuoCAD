// A face, edge or corner through the changes of its body. A reference `{step, role}` names an entity as one step left it,
// and a view shows the bodies as the last step left them: a chamfer makes a face `{chamfer, top}` of `{extrude, top}`, and
// a join `{join, <extrude>:top}`, on whichever body took it in. Commands find the entity of an older reference by its
// place on the body (replay.ts faceIndexOn); a view follows it through each step that changed the body since, or back
// through those that were undone. It compares names in full: the role with the step that made its body in front of each
// part, which is how a boolean writes it (replay.ts qualified). A step keeps the full name of what it keeps, except where
// it cuts something into pieces, which the kernel numbers (`top`, `top#2`) or, where a round runs over a pocket, names
// after the faces they end at (`bottom@side:l2+side:l3`): the runtime notes what those were before it (`was`, from
// FaceInfo.of), so a piece is told from the others whatever moves or is cut after. When an earlier step is edited or
// deleted, the steps after it may number the pieces another way: a view that kept what the steps built before (`before`)
// follows what it meant from the last step that is as it was.
// Shared by the app's marks, view.fit and view.highlight (refs.ts) and the live 3D view in the chat
// (src/mcp/app/scene.ts).

import type { EdgeInfo, Topology, Vec3 } from "../kernel/types.js";
import { makerStep, POSITIONAL_ROLE, roleParts } from "../ops/roles.js";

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
  /** What stands in front of its names (frontOf) and of none on a body it was built from, apart from its maker and the
   *  step: on a copy of a joined body, or beside the mirror image of one. */
  readonly fronts?: readonly string[];
  /** The full names (a corner's marked, cornerName) the step gave to what had another before it, each with that one, or
   *  with several that are one now: the pieces of what it cut apart, and what it joined. Those of a face that is new at the
   *  step, as of a slot's wall across an earlier slot, with the name of the whole. A name that more than one of the bodies
   *  may have had says whose it was (onBody). What kept its name, but not its middle, is given with that same name: a part
   *  of it may be gone. Of several, `part` says that the step did not leave each whole, as an intersect with a body that
   *  has a face in the same place. Null where nothing says what it was, and an empty list where two of its edges have the
   *  name (Told.twice). Every other name is as it was, or new. */
  readonly was?: Readonly<Record<string, string | readonly string[] | { readonly part: readonly string[] } | null>>;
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
/** The same behind the step a boolean or a stitch wrote before it. */
const ONE_FACE_IN = /(^|:)(?:open|seam):/;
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

/** The steps in front of a part of a full name as one: a body has names with a front only from the bodies that had it, so
 *  `f:top` is never a name of the copy whose face is `c:f:top`. */
const frontOf = (part: string, isStep: (id: string) => boolean): string => stepsOf(part, isStep).join(":");

/** What the names on a body tell of. */
export interface Told {
  /** What stands in front of its faces' names (frontOf). */
  readonly fronts: ReadonlySet<string>;
  /** The steps in the fronts. */
  readonly steps: ReadonlySet<string>;
  /** The full names that two of its edges have: one that was open already, and one that another Unstitch opened beside the
   *  same face, which the step names in two ways (`f:open:top`, `open:f:top`). Nothing tells them apart in full. */
  readonly twice: readonly string[];
}
export function toldBy(t: Topology, maker: string, isStep: (id: string) => boolean): Told {
  const fronts = new Set([maker]), steps = new Set([maker]);
  for (const f of t.faces) {
    const ids = stepsOf(fullPart(f.role, maker, isStep), isStep);
    fronts.add(ids.join(":"));
    for (const id of ids) steps.add(id);
  }
  const open = t.edges.flatMap((e) => (ONE_FACE_IN.test(e.role) ? [fullName(e.role, maker, isStep)] : []));
  const seen = new Set<string>();
  return { fronts, steps, twice: open.filter((n): n is string => n !== null && (seen.has(n) || !seen.add(n))) };
}
/** BuiltBody.was, `was` with the names that two edges have. */
export const withTwice = (was: BuiltBody["was"], told: Told): Pick<BuiltBody, "was"> => {
  const all = { ...was, ...Object.fromEntries(told.twice.map((n) => [n, []])) };
  return Object.keys(all).length ? { was: all } : {};
};

/** BuiltBody.beside and BuiltBody.fronts of the body that `at.step` left with names that tell of `told`. `read`: the bodies
 *  the step is known to have read and kept (cadops BodyMade.read). With those, of the `others` there were, each with what
 *  its names tell of, the ones that made a step in `told` which no body it was built `from` tells of; for a step that made
 *  no body (a round), the first whose names tell of it. */
export function besides<T extends BodyStep & { readonly told: Told }>(at: BodyStep, told: Told, from: readonly T[], read: readonly T[], others: readonly T[]): Pick<BuiltBody, "beside" | "fronts"> {
  const ids = [...told.steps].filter((id) => id !== at.step && id !== at.maker && !from.some((b) => b.told.steps.has(id)));
  const out = others.filter((b) => read.includes(b) || (b.maker !== at.maker && ids.includes(b.maker)));
  for (const id of ids) {
    const b = out.some((x) => x.told.steps.has(id)) ? undefined : others.find((x) => x.maker !== at.maker && x.told.steps.has(id));
    if (b) out.push(b);
  }
  const fronts = [...told.fronts].filter((f) => f !== at.step && f !== at.maker && !from.some((b) => b.told.fronts.has(f)));
  return { ...(out.length ? { beside: out.map(({ step, maker }) => ({ step, maker })) } : {}), ...(fronts.length ? { fronts } : {}) };
}

type Line = readonly [Vec3, Vec3];
/** The ends of a straight edge of `t`: the corners on both its faces (on the one of an open edge) that its midpoint lies
 *  half way between, the nearest such. Null for any other edge. */
function endsOn(t: Topology): (e: EdgeInfo) => Line | null {
  const on = new Map<string, Vec3[]>();
  for (const v of t.vertices ?? []) {
    const parts = roleParts(v.of ?? v.role);
    for (const [i, a] of parts.entries()) {
      for (const b of parts.slice(i)) {
        const key = a === b ? a : joined([a, b]), points = on.get(key);
        if (points) points.push(v.point);
        else on.set(key, [v.point]);
      }
    }
  }
  return (e) => {
    const m = e.midpoint, corners = (on.get(joined(roleParts((e.of ?? e.role).replace(ONE_FACE_IN, "$1")))) ?? []).map((at) => ({ at, far: distance(at, m) })).sort((a, b) => a.far - b.far);
    for (const [i, { at, far }] of corners.entries()) {
      const across: Vec3 = [2 * m[0] - at[0], 2 * m[1] - at[1], 2 * m[2] - at[2]];
      // The other end is as far away, so it comes right after this one.
      for (let k = i + 1; k < corners.length && corners[k]!.far - far <= PLACE_MM; k++) if (samePlace(corners[k]!.at, across)) return [at, corners[k]!.at];
    }
    return null;
  };
}
/** How long a stretch two straight edges have in common. */
function overlap([a, b]: Line, other: Line): number {
  const l = distance(a, b), u = [(b[0] - a[0]) / l, (b[1] - a[1]) / l, (b[2] - a[2]) / l] as const;
  const along = other.map((p) => (p[0] - a[0]) * u[0] + (p[1] - a[1]) * u[1] + (p[2] - a[2]) * u[2]);
  const onLine = other.every((p, i) => samePlace(p, [a[0] + u[0] * along[i]!, a[1] + u[1] * along[i]!, a[2] + u[2] * along[i]!]));
  return onLine ? Math.max(0, Math.min(l, Math.max(...along)) - Math.max(0, Math.min(...along))) : 0;
}

/** Per face of `t`, by its role, what is known of its outline: its corners and the middles of its edges. */
function outlinesOf(t: Topology): Map<string, Vec3[]> {
  const out = new Map<string, Vec3[]>();
  const add = (role: string, at: Vec3) => {
    for (const face of new Set(roleParts(role.replace(ONE_FACE_IN, "$1")))) void (out.get(face)?.push(at) ?? out.set(face, [at]));
  };
  for (const e of t.edges) add(e.of ?? e.role, e.midpoint);
  for (const v of t.vertices ?? []) add(v.of ?? v.role, v.point);
  return out;
}
/** Whether the points `a` all lie in the box round the points `b`. */
const inBoxOf = (a: readonly Vec3[], b: readonly Vec3[]): boolean =>
  ([0, 1, 2] as const).every((i) => {
    const min = b.reduce((n, p) => Math.min(n, p[i]), Infinity), max = b.reduce((n, p) => Math.max(n, p[i]), -Infinity);
    return a.every((p) => p[i] >= min - PLACE_MM && p[i] <= max + PLACE_MM);
  });

/** An edge or a corner of a body: its role, and where it is. */
type Spot = { readonly role: string; readonly of?: string | undefined; readonly at: Vec3; readonly ends: Line | null };
const edgeSpots = (t: Topology): Spot[] => {
  const ends = endsOn(t);
  return t.edges.map((e) => ({ role: e.role, of: e.of, at: e.midpoint, ends: ends(e) }));
};
const cornerSpots = (t: Topology): Spot[] => (t.vertices ?? []).map((v) => ({ role: v.role, of: v.of, at: v.point, ends: null }));

/** Past so many ways to read an edge's or corner's name by what its faces were, none is tried. */
const MAX_KEYS = 64;

/** A name in BuiltBody.was, of the body that `maker` made, where another the step took in may have had the same. */
const onBody = (maker: string, name: string): string => `on ${maker} ${name}`;
const ON_BODY = /^on (\S+) (.*)$/;

/** An entity of a body before the step: which body's, and its full name. */
type Had = { readonly maker: string; readonly name: string };
/** The name without the number of a piece. */
const whole = (name: string): string => name.replace(/(?:#\d+)+$/, "");

/** BuiltBody.was of a body that a step left as `now`, built from the bodies `before` it, among them the tools it kept.
 *  Undefined when every name is as it was, or new. */
export function namesBefore(now: Topology, maker: string, before: readonly { readonly maker: string; readonly topology: Topology }[], isStep: (id: string) => boolean): BuiltBody["was"] {
  // A body of the step's own, whose faces it took out of another (surface.unstitch), has the names of that one.
  const own = !before.some((b) => b.maker === maker);
  const renames = (t: Topology) => t.faces.some((f) => f.role.includes("#") || f.of !== undefined || f.also || f.mixed) || t.edges.some((e) => e.of !== undefined) || (t.vertices ?? []).some((v) => v.of !== undefined);
  type HadFace = Had & { readonly center: Vec3; readonly normal: Vec3; readonly role: string; readonly topology: Topology };
  const faces = new Map<string, HadFace[]>();
  /** By the name without its number, the faces of all the bodies: a tool's wall and the wall it cut before have one name. */
  const alike = new Map<string, HadFace[]>();
  const push = <T>(map: Map<string, T[]>, key: string, x: T) => void (map.get(key)?.push(x) ?? map.set(key, [x]));
  for (const b of before) {
    for (const f of b.topology.faces) {
      const had = { maker: b.maker, name: fullPart(f.role, b.maker, isStep), center: f.center, normal: f.normal, role: f.role, topology: b.topology };
      push(faces, had.name, had);
      push(alike, whole(had.name), had);
    }
  }
  const told = before.map((b) => toldBy(b.topology, b.maker, isStep).fronts);
  const again = told.some((x, i) => told.slice(i + 1).some((y) => [...x].some((f) => y.has(f))));
  /** Whether more than one of the bodies has names with what is in front of `name`: a tool, and what it cut before. */
  const shared = (name: string): boolean => {
    const fronts = again ? roleParts(name).map((p) => frontOf(p, isStep)) : [];
    return again && told.filter((x) => fronts.every((f) => x.has(f))).length > 1;
  };
  if (!before.length || (!own && !renames(now) && !again && !before.some((b) => renames(b.topology)))) return undefined;
  const was: Record<string, NonNullable<BuiltBody["was"]>[string]> = {};
  /** The names of what became one with others. */
  const merged = new Set<string>();
  /** `moved`: it has not the middle it had. `whole`: whether each of several is in it whole. */
  const note = (role: string, then: readonly Had[], mark = (name: string) => name, moved = false, whole = () => true) => {
    const name = fullName(role, maker, isStep);
    if (name === null) return;
    const names = [...new Set(then.map((t) => (shared(t.name) ? onBody(t.maker, mark(t.name)) : mark(t.name))))];
    if (names.length > 1) for (const n of names) merged.add(n);
    if (moved || !(names.length === 1 && names[0] === mark(name))) was[mark(name)] = names.length > 1 ? (whole() ? names : { part: names }) : (names[0] ?? null);
  };

  // A face: the kernel says what a piece was (`of`). A step that cuts more than once numbers pieces of pieces, whose
  // numbers go one by one until the body before the step had the name.
  /** By the role a face has now, what it was: itself first, and those merged into it. */
  const faceWas = new Map<string, readonly Had[]>();
  /** The faces that another became part of, one the step made too. */
  const grown = new Set<string>();
  const outlines = new Map<Topology, Map<string, Vec3[]>>();
  const outline = (t: Topology, role: string): readonly Vec3[] => {
    let of = outlines.get(t);
    if (!of) outlines.set(t, (of = outlinesOf(t)));
    return of.get(role) ?? [];
  };
  for (const f of now.faces) {
    const full = fullPart(f.role, maker, isStep), at = faces.get(full)?.find((x) => samePlace(x.center, f.center));
    const like = alike.get(whole(full)) ?? [];
    const along = (x: HadFace) => x.normal[0] * f.normal[0] + x.normal[1] * f.normal[1] + x.normal[2] * f.normal[2];
    // A tool that a cut only touched: its face there looks the other way, and what is left lies in the body's own.
    const touched = f.also !== undefined && like.some((x) => along(x) > 0 && inBoxOf(outline(now, f.role), outline(x.topology, x.role)));
    // One the step made counts too: of a piece, nothing says whether it was that one's.
    const also = (f.also ?? []).map((x) => fullPart(x, maker, isStep)).flatMap((x): readonly (Had | HadFace)[] => faces.get(x) ?? [{ maker, name: x }]).filter((x) => !(touched && "normal" in x && along(x) < 0));
    if (also.length) grown.add(f.role);
    let then: readonly (Had | HadFace)[];
    if (f.mixed) then = [];
    else if (like.some((x) => x.maker !== like[0]!.maker)) {
      // Two of the bodies have the name. It is the one that is where it was, or nothing says.
      const same = like.filter((x) => samePlace(x.center, f.center));
      then = same.length === 1 && !also.length ? same : [];
    } else {
      // One the step left as it was, `of` and all. With a face merged into it, it may have its centre still.
      if (at && !also.length && !shared(full)) {
        faceWas.set(f.role, [at]);
        continue;
      }
      let name = full;
      if (own && !faces.has(full)) name = before.map((b) => fullPart(f.role, b.maker, isStep)).find((n) => faces.has(n)) ?? full;
      else if (!at && (f.of !== undefined || f.role.includes("#"))) {
        if (f.of !== undefined) name = fullPart(f.of, maker, isStep);
        while (!faces.has(name) && /#\d+$/.test(name)) name = name.replace(/#\d+$/, "");
        // New at this step: a piece of what it made, or numbered from the start.
        if (!faces.has(name) && f.of === undefined) name = full;
      }
      const all = [...(faces.get(name) ?? [{ maker, name }]), ...also.filter((x) => x.name !== name)];
      then = all.some((x) => (alike.get(whole(x.name)) ?? []).some((y) => y.maker !== x.maker)) ? [] : all;
    }
    faceWas.set(f.role, then.filter((x, i) => !i || faces.has(x.name)));
    // A face that reached farther than this one is not in it whole.
    note(f.role, then, undefined, faces.has(then[0]?.name ?? "") && !at, () => then.every((x) => !("topology" in x) || inBoxOf(outline(x.topology, x.role), outline(now, f.role))));
  }

  // An edge or a corner: what lay between the same faces before, any of those that are one face now, and in the same place.
  // The kernel numbers those between the same faces by where they are, anew at each step, and a face that another became
  // part of may meet its neighbour anew beside the edge it had, so the name alone does not say which it was.
  const follow = (kind: "edge" | "vertex", spots: (t: Topology) => readonly Spot[]) => {
    const mark = kind === "vertex" ? cornerName : undefined;
    type Then = Spot & Had;
    const groups = new Map<string, Then[]>(), names = new Map<string, Then[]>();
    for (const o of before) {
      for (const x of spots(o.topology)) {
        const key = fullName(x.of ?? x.role, o.maker, isStep), name = fullName(x.role, o.maker, isStep);
        if (key === null || name === null) continue;
        const then = { ...x, name, maker: o.maker };
        push(names, name, then);
        push(groups, key, then);
      }
    }
    /** What lay between the same faces was called one of these; the first by the faces' own names. None when they are too many. */
    const keysOf = (role: string): string[] => {
      let keys: string[][] = [[]];
      for (const p of roleParts(role)) {
        const edge = ONE_FACE.exec(p)?.[0] ?? "", face = p.slice(edge.length);
        const then = [...new Set(faceWas.get(face)?.map((x) => x.name) ?? [fullPart(face, maker, isStep)])].map((n) => edge + n);
        if (keys.length * then.length > MAX_KEYS) return [];
        keys = then.flatMap((n) => keys.map((k) => [...k, n]));
      }
      return [...new Set(keys.map(joined))];
    };
    /** Whether `g` may be what the step left between the faces of `role`: each of them was on its body. A tool's wall in
     *  what it cut may have the name of a wall that the body had from it before. */
    const between = (g: Then, role: string) => roleParts(role).every((p) => faceWas.get(p.replace(ONE_FACE, ""))?.some((f) => f.maker === g.maker) ?? true);
    const taken = new Set<Then>();
    const left: { readonly x: Spot; readonly sure: boolean; readonly group: readonly Then[] }[] = [];
    for (const x of spots(now)) {
      const role = x.of ?? x.role;
      if (POSITIONAL_ROLE.test(role)) continue;
      const keys = keysOf(role), key = keys[0], group = keys.flatMap((k) => groups.get(k) ?? []).filter((g) => between(g, role));
      if (key === undefined) note(x.role, [], mark);
      else if (!group.length) {
        const name = fullName(x.role, maker, isStep)!, fresh = roleParts(key).filter((p) => !faces.has(p.replace(ONE_FACE, "")));
        // New at this step, and not what had its name or its number before: on a new face, a piece of what lies there (as a
        // new face's pieces are), else nothing says. Nor is one where two faces meet anew the one that an earlier step
        // took away between them (a chamfered edge).
        const piece = fresh.length > 0 && !names.has(key), kept = names.get(name)?.filter((n) => samePlace(n.at, x.at)) ?? [];
        // The step gave it the name with the number it had, and no more than that.
        for (const n of kept) taken.add(n);
        if (kept.length) note(x.role, kept, mark);
        else if (key !== name || names.has(name) || !fresh.length) note(x.role, piece ? [{ maker, name: key }] : [], mark);
      } else {
        const same = group.filter((g) => samePlace(g.at, x.at));
        const then = same.length ? same : group.filter((g) => x.ends && g.ends && overlap(x.ends, g.ends) > PLACE_MM);
        for (const g of then) taken.add(g);
        const whole = (g: Then) => !x.ends || !g.ends || overlap(x.ends, g.ends) >= distance(...g.ends) - PLACE_MM;
        if (then.length) note(x.role, then, mark, !same.length, () => then.every(whole));
        else left.push({ x, sure: !roleParts(role).some((p) => grown.has(p.replace(ONE_FACE, ""))), group });
      }
    }
    // What is left lies where none did. Its name says what it was where the step moved that or cut a curve into pieces: when
    // that is the one there was, or the nearest of those not found, and no face grew. A corner or a straight edge beside one
    // that is where it was is another.
    for (const { x, sure, group } of left) {
      const open = group.filter((g) => !taken.has(g)), one = group.length === 1 ? group[0]! : undefined;
      const beside = one !== undefined && !open.length && (kind === "vertex" || (x.ends !== null && one.ends !== null));
      const nearest = kind === "edge" && open.length === 1 && group.every((g) => g.maker === open[0]!.maker) && group.every((g) => distance(g.at, x.at) >= distance(open[0]!.at, x.at)) ? open[0] : undefined;
      const then = !sure || beside ? undefined : (one ?? nearest);
      note(x.role, then ? [then] : [], mark);
    }
  };
  follow("edge", edgeSpots);
  follow("vertex", cornerSpots);
  // A piece of what became one with others may have the name still: it is given too, so that the name says of a piece.
  for (const [mark, list] of [[(n: string) => n, [...now.faces, ...now.edges]], [cornerName, now.vertices ?? []]] as const) {
    for (const { role } of merged.size ? list : []) {
      const name = fullName(role, maker, isStep), as = name === null ? null : mark(name);
      if (as !== null && merged.has(as) && !Object.hasOwn(was, as)) was[as] = as;
    }
  }
  return Object.keys(was).length ? was : undefined;
}

const keyOf = (b: BodyStep): string => `${b.step} ${b.maker}`;
const partsOf = (built: Built, step: string): readonly BuiltBody[] => (Object.hasOwn(built, step) ? built[step]! : []);
const partOf = (built: Built, b: BodyStep): BuiltBody | undefined => partsOf(built, b.step).find((p) => p.maker === b.maker);

/** What a step made of a body, and which body it was before (`of`, by its maker). */
type Taken = { readonly part: BuiltBody; readonly of: string };

/** `since` by the two bodies, for each design's steps: every entity of a body asks for the same few. */
const walked = new WeakMap<Built, Map<string, Taken[] | null>>();

/** What the steps after `then` did to the body on its way to `now`, oldest first; null when `now` was not built from it. */
function since(then: BodyStep, now: BodyStep, built: Built): Taken[] | null {
  let of = walked.get(built);
  if (!of) walked.set(built, (of = new Map()));
  const key = `${keyOf(then)} ${keyOf(now)}`;
  let steps = of.get(key);
  if (steps === undefined) of.set(key, (steps = walk(then, now, built)));
  return steps;
}
function walk(then: BodyStep, now: BodyStep, built: Built): Taken[] | null {
  const end = keyOf(then), next = new Map<string, BodyStep | null>([[keyOf(now), null]]);
  for (const open: BodyStep[] = [now]; open.length; ) {
    const b = open.pop()!;
    if (keyOf(b) === end) {
      const out: Taken[] = [];
      let of = then.maker;
      for (let x = next.get(end) ?? null; x; x = next.get(keyOf(x)) ?? null) (out.push({ part: partOf(built, x)!, of }), (of = x.maker));
      return out;
    }
    for (const f of partOf(built, b)?.from ?? []) if (!next.has(keyOf(f))) (next.set(keyOf(f), b), open.push(f));
  }
  return null;
}

type Before = NonNullable<BuiltBody["was"]>[string];
const isPart = (then: Before | undefined): then is { readonly part: readonly string[] } => typeof then === "object" && then !== null && "part" in then;
/** The names that BuiltBody.was gives as one name's. */
const thenOf = (then: Before): readonly string[] => (then === null ? [] : typeof then === "string" ? [then] : isPart(then) ? then.part : then);

/** By what BuiltBody.was gives, each name an entity had before the step (or `on` a body it had it on) with those it has
 *  since: kept, as a body of some hundred cut edges is asked for every one of them. */
const namesSince = new WeakMap<NonNullable<BuiltBody["was"]>, ReadonlyMap<string, readonly string[]>>();
/** The names that have `then` as what they were, by `was`. */
function namesOf(was: NonNullable<BuiltBody["was"]>, then: string): readonly string[] {
  let since = namesSince.get(was);
  if (!since) {
    const of = new Map<string, string[]>();
    for (const [name, before] of Object.entries(was)) for (const t of thenOf(before)) void (of.get(t)?.push(name) ?? of.set(t, [name]));
    namesSince.set(was, (since = of));
  }
  return since.get(then) ?? [];
}

/** The full names that `names` have after `steps`: every piece of what one of them cut apart. Null when a step is unsure. */
function after(names: ReadonlySet<string>, steps: readonly Taken[]): ReadonlySet<string> | null {
  let now = names;
  for (const { part, of } of steps) {
    const { was, unsure } = part;
    if (unsure) return null;
    if (!was) continue;
    const next = new Set<string>();
    for (const n of now) {
      if (!Object.hasOwn(was, n)) next.add(n);
      for (const then of [n, onBody(of, n)]) for (const name of namesOf(was, then)) next.add(name);
    }
    now = next;
  }
  return now;
}

/** nameNow's answers, by the reference object: a view gives each entity one of its own, and every reference looked up asks
 *  for all of them. */
const namesNow = new WeakMap<Built, WeakMap<Ref, string | null>>();

/** The full name `now`, a reference the view gives an entity of `body`, has on the body as it stands. The view may name an
 *  edge or a corner by an earlier step, under the role it has now (runtime.ts edgeRefs). */
function nameNow(now: Ref, kind: EntityKind, body: BodyStep, built: Built): string | null {
  let known = namesNow.get(built);
  if (!known) namesNow.set(built, (known = new WeakMap()));
  let name = known.get(now);
  if (name === undefined) known.set(now, (name = findNameNow(now, kind, body, built)));
  return name;
}

function findNameNow(now: Ref, kind: EntityKind, body: BodyStep, built: Built): string | null {
  const nameOn = (maker: string) => {
    const name = now.role === undefined ? null : fullName(now.role, maker, (id) => Object.hasOwn(built, makerStep(id)));
    return name !== null && kind === "vertex" ? cornerName(name) : name;
  };
  const name = nameOn(body.maker), was = partOf(built, body)?.was;
  // The name of two edges (Told.twice).
  if (name === null || (was && Object.hasOwn(was, name) && was[name] !== null && !thenOf(was[name]!).length)) return null;
  if (now.step === body.step) return name;
  for (const p of partsOf(built, now.step)) {
    const steps = since({ step: now.step, maker: p.maker }, body, built);
    const then = steps && nameOn(p.maker);
    const names = steps && then !== null ? after(new Set([then]), steps) : null;
    if (names) return names.size === 1 ? [...names][0]! : names.has(name) ? name : null;
  }
  return null;
}

/** The reference `now` that the view gives an entity of `body`, by the body and its full name there. Null when no name says. */
export function fullRef(now: Ref, kind: EntityKind, body: BodyStep, built: Built): (BodyStep & { readonly role: string }) | null {
  const name = nameNow(now, kind, body, built);
  return name === null ? null : { step: body.step, maker: body.maker, role: name.replace(CORNER, "") };
}

/** Finds an entity on the bodies as they stand: whether `now`, the reference the view gives an entity of `body`, is one it
 *  was followed to. */
export type Followed = (body: BodyStep, now: Ref, kind: EntityKind) => boolean;

/** Whether the body `b` may have had something of the name `name`: it, or a body it was built from, had names with the
 *  steps that are in front of each of its parts. */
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
      for (const front of [x.step, x.maker, ...(part?.fronts ?? [])]) past.add(front);
      open.push(...(part?.from ?? []));
    }
  }
  const isStep = (id: string) => Object.hasOwn(built, makerStep(id));
  return roleParts(name.replace(CORNER, "")).every((p) => past!.has(frontOf(p, isStep)));
}
const pasts = new WeakMap<Built, Map<string, Set<string>>>();

/** What an entity was as the step before left it: `name` is the entity, or by a step that is gone or edited the whole of
 *  which it was one piece (`piece`), or of which it may have been a part alone (`part`, a piece too). */
type Was = { readonly at: BodyStep; readonly name: string; readonly piece: boolean; readonly part: boolean };

/** What `now`, an entity of the body as a step left it, was before the step: all of those that the step made one, none when
 *  the step or a body it kept brought it. Null when nothing says: a part of what was several may be of any one. */
function backFrom({ at, name, ...now }: Was, built: Built): readonly Was[] | null {
  const step = partOf(built, at), was = step?.was ?? {}, thens = Object.hasOwn(was, name) ? thenOf(was[name]!) : [name];
  if (!step || step.unsure || !thens.length || (now.part && thens.length > 1)) return null;
  return thens.flatMap((then) => {
    const on = ON_BODY.exec(then), before = on ? on[2]! : then;
    // One of several is there whole, unless another name was a piece of it too or the step left it a part.
    const piece = now.piece || (thens.length === 1 && before !== name) || namesOf(was, then).some((other) => other !== name);
    const part = now.part || piece || isPart(was[name]) || (thens.length === 1 && Object.hasOwn(was, name));
    return step.from.filter((f) => (on ? f.maker === on[1] : mayHave(f, before, built))).map((f) => ({ at: f, name: before, piece, part }));
  });
}

/** By the maker of a body there is now, the full names on it that an entity was followed to. */
type Names = Map<string, Set<string>>;

/** Follows the entity `was` to the `bodies` there are now: every piece a later step left of it, on whichever body took it
 *  in. Where the step is no longer in the design (undone), back to what the entity was before it, and on from there. Never
 *  to a neighbour, a copy or another body's. The whole of a piece is it only on the body as `at` left it: a later step may
 *  have cut the piece away, and no name says what is left of which. False when that or anything else leaves a part of it
 *  untold: what is found of the rest may be what it never was. */
function followOn(was: Was, bodies: readonly BodyStep[], built: Built, found: Names, seen = new Set<string>()): boolean {
  const { at, name, piece, part } = was, k = `${keyOf(at)} ${piece} ${part} ${name}`;
  if (!partOf(built, at)) return false;
  if (seen.has(k)) return true;
  seen.add(k);
  let on = false;
  for (const x of bodies) {
    const steps = since(at, x, built);
    if (!steps) continue;
    on = true;
    const names = piece && steps.length ? null : after(new Set([name]), steps);
    if (!names) return false;
    found.set(x.maker, new Set([...(found.get(x.maker) ?? []), ...names]));
  }
  return on || (backFrom(was, built)?.every((w) => followOn(w, bodies, built, found, seen)) ?? false);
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
  if (!a || !b || a.source !== b.source || !same(a.from, b.from) || !same(a.beside, b.beside) || a.fronts?.join() !== b.fronts?.join()) return false;
  if (a.unsure !== undefined || b.unsure !== undefined) return (a.unsure ?? namesDigest(a.was)) === (b.unsure ?? namesDigest(b.was));
  const x = Object.entries(a.was ?? {}), y = b.was ?? {};
  return x.length === Object.keys(y).length && x.every(([name, then]) => Object.hasOwn(y, name) && JSON.stringify(y[name]) === JSON.stringify(then));
}

/** `stands` by the body, for each two records compared. */
const compared = new WeakMap<Built, WeakMap<Built, Map<string, boolean>>>();

/** Whether the body `b`, and every one it was built from or has names from, has in `built` the names it had in `before`. It
 *  has not when an earlier step was edited or deleted so that it cuts something else: the steps after it then number the
 *  pieces anew. */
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

/** Follows the entity `name` that `at` had by the record `before` (followOn). Where a step has other names since, what the
 *  entity was before that step is followed, through the steps as they are now. */
function followSince(at: BodyStep, name: string, before: Built, bodies: readonly BodyStep[], built: Built): Followed {
  const found: Names = new Map();
  const go = (was: Was): boolean => {
    if (stands(was.at, before, built)) return followOn(was, bodies, built, found);
    return backFrom(was, before)?.every(go) ?? false;
  };
  if (!go({ at, name, piece: false, part: false })) return () => false;
  return (body, now, kind) => {
    const names = found.get(body.maker);
    if (!names?.size) return false;
    const n = nameNow(now, kind, body, built);
    return n !== null && names.has(n);
  };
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
 *  that changed several bodies may have named one on each; `maker` says whose is meant. Null when no name says: a place in
 *  a list, or a step the design does not know. */
export function followRef(ref: Ref & { readonly maker?: string | undefined }, bodies: readonly BodyStep[], built: Built, before: Built = built): Followed | null {
  if (ref.role === undefined) return null;
  const all = partsOf(before, ref.step).filter((p) => ref.maker === undefined || p.maker === ref.maker).flatMap((p) => {
    const name = fullName(ref.role!, p.maker, (id) => Object.hasOwn(before, makerStep(id)));
    const at = { step: ref.step, maker: p.maker };
    // The reference does not say whether it is of a corner.
    return name === null || !mayHave(at, name, before) ? [] : [name, cornerName(name)].map((n) => followSince(at, n, before, bodies, built));
  });
  return all.length ? either(all) : null;
}

/** Follows an entity of `body`, which a view named `ref` when it stood so, to the `bodies` there are now (followSince).
 *  `before`: what the steps built as that view had it. Null when no name says. */
export function followFrom(body: BodyStep, ref: Ref, kind: EntityKind, before: Built, bodies: readonly BodyStep[], built: Built): Followed | null {
  const name = nameNow(ref, kind, body, before);
  return name === null ? null : followSince(body, name, before, bodies, built);
}

/** An entity a reference names: as the viewport selects it (the store's `Sel` of these kinds). */
export type Found =
  | { readonly kind: "body"; readonly body: string }
  | { readonly kind: EntityKind; readonly body: string; readonly index: number }
  | { readonly kind: "sketch"; readonly step: string }
  /** Construction geometry: a plane, an axis or a point. */
  | { readonly kind: "cplane"; readonly step: string }
  | { readonly kind: "caxis"; readonly step: string }
  | { readonly kind: "cpoint"; readonly step: string };

type Entities = readonly { readonly ref: (Ref & { readonly index?: number | undefined }) | null }[];
/** A design a reference is looked up in: the app's snapshot (refs.ts), or the scene the chat's view was sent
 *  (mcp/app/scene.ts), which has only what it draws. `sketches`: their step ids. */
export interface Named {
  readonly bodies: readonly (BodyStep & { readonly name: string; readonly placement?: number; readonly faces: Entities; readonly edges: Entities; readonly vertices?: Entities })[];
  readonly sketches: readonly string[];
  readonly planes: readonly { readonly id: string; readonly name: string }[];
  readonly axes?: readonly { readonly id: string; readonly name: string }[] | undefined;
  readonly points?: readonly { readonly id: string; readonly name: string }[] | undefined;
  readonly built?: Built | undefined;
  readonly steps: Parameters<typeof roleGiven>[2];
}

export const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** What `ref` names in `d` (refs.ts resolveRef says what of an older reference, and what `before` and `only` are). */
export function resolveIn(ref: unknown, d: Named, before?: Built, only?: EntityKind): Found[] {
  const { bodies, built } = d;
  /** The construction planes, axes or points `name` is the step id of, else those called it (each component names its own). */
  const datumsNamed = (kind: "cplane" | "caxis" | "cpoint", name: string): Found[] => {
    const all = (kind === "cplane" ? d.planes : kind === "caxis" ? d.axes : d.points) ?? [], own = all.filter((p) => p.id === name);
    return (own.length ? own : all.filter((p) => p.name === name)).map((p) => ({ kind, step: p.id }));
  };
  if (typeof ref === "string") {
    if (bodies.some((b) => b.name === ref)) return [{ kind: "body", body: ref }];
    return d.sketches.includes(ref) ? [{ kind: "sketch", step: ref }] : (["cplane", "caxis", "cpoint"] as const).flatMap((kind) => datumsNamed(kind, ref));
  }
  if (!isObj(ref)) return [];
  if (typeof ref["body"] === "string" && typeof ref["maker"] === "string") return bodies.filter((b) => b.maker === ref["maker"] && b.placement === undefined).map((b) => ({ kind: "body", body: b.name }));
  if (typeof ref["body"] === "string" && Object.keys(ref).length === 1) return resolveIn(ref["body"], d).filter((f) => f.kind === "body");
  // A curve or a point of a sketch is none of these kinds: naming the whole sketch for it would say it was found.
  if (typeof ref["sketch"] === "string" && (ref["curve"] !== undefined || ref["point"] !== undefined)) return [];
  if (typeof ref["sketch"] === "string") return d.sketches.includes(ref["sketch"]) ? [{ kind: "sketch", step: ref["sketch"] }] : [];
  for (const [key, kind] of [["plane", "cplane"], ["axis", "caxis"], ["construct_point", "cpoint"]] as const) if (typeof ref[key] === "string" && Object.keys(ref).length === 1) return datumsNamed(kind, ref[key]);
  for (const kind of ["face", "edge", "vertex"] as const) if (isObj(ref[kind])) return resolveIn(ref[kind], d, before, kind).filter((f) => f.kind === kind);
  const { step, role, index } = ref;
  if (typeof step !== "string") return [];
  // The ref of a construction plane, axis or point (src/log/document.ts PLANE_ROLE and the two beside it), as the app's
  // selection gives it.
  if (role === "plane" || role === "axis" || role === "point") {
    const kind = `c${role}` as const, all = (kind === "cplane" ? d.planes : kind === "caxis" ? d.axes : d.points) ?? [];
    return all.some((p) => p.id === step) ? [{ kind, step }] : [];
  }
  type Body = Named["bodies"][number];
  type NamedRef = NonNullable<Entities[number]["ref"]>;
  // A component placed more than once lists its bodies once per place (step A1), each copy naming the same faces and
  // edges: a reference names them once, from the first place.
  const scan = (is: (r: NamedRef, b: Body, kind: EntityKind) => boolean): Found[] =>
    bodies.filter((b) => b.placement === undefined).flatMap((b) => ([["face", b.faces], ["edge", b.edges], ["vertex", b.vertices ?? []]] as const).flatMap(([kind, list]) => list.flatMap(({ ref: r }, i) => ((only === undefined || kind === only) && r && is(r, b, kind) ? [{ kind, body: b.name, index: i }] : []))));
  // Of a step that changed several bodies, the one meant (refs.ts heldRefs), by the step that made it.
  const maker = typeof ref["maker"] === "string" ? ref["maker"] : undefined;
  const then = before ?? built;
  const makers = (then ? makersAt(step, then) : []).filter((m) => maker === undefined || m === maker);
  // Named by the last step of its body, or by the first that made it so: found as it is, by its role or, without one, its
  // number. Not where the names of that step have come to mean something else, nor on a body it did not change then.
  const same = !before || !built || refStands(step, before, built);
  const as = (r: NamedRef, b: Body) => r.step === step && (role !== undefined ? r.role === role : index !== undefined && r.index === index) && (maker === undefined || b.maker === maker) && (!before || !makers.length || makers.includes(b.maker));
  const exact = same ? scan(as) : [];
  // Of a step that changed several bodies, the reference may be of any: each is looked for.
  if ((exact.length && makers.length <= 1) || !built || typeof role !== "string") return exact;
  // A role its step never gave names nothing. (What an undone step gave is not known any more.)
  if (same && maker === undefined && !roleGiven(step, role, d.steps)) return [];
  const is = followRef({ step, role, maker }, bodies, built, then);
  return is ? scan((r, b, kind) => (same && as(r, b)) || is(b, r, kind)) : exact;
}
