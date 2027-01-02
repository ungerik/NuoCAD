// What a design's joints say of its placements. The log keeps each joint (document.ts StoredJoint) and where every part was
// put; whether a joint holds is worked out from the two when something asks, by the same steps on a trial and on the design.
// A placement never moves because a joint says so: it moves when a command moves it, and the command says which. A change of
// the geometry that takes a hole away from its pin therefore shows as an open joint, which joint.solve closes.
//
// A joint belongs to the deepest component that holds both its parts, and joins two of that component's own placements (or
// one and the component itself); its frame may stand on something deeper inside. It holds wherever that component is placed.

import { applyDir, applyPoint, IDENTITY_MAT, invertRigid, mulMat, type Mat34 } from "../../geom/placement.js";
import { cross, dot, scale, sub } from "../../geom/vec3.js";
import { hyp, unitOf } from "./exact.js";
import type { Vec3 } from "../../geom/types.js";
import { ROOT_COMPONENT, type JointSide, type StoredJoint } from "../../log/document.js";
import type { Scene, World } from "../entities.js";
import { componentInstances, componentNameOf, middlesOf, mirrorSpecOf, occurrenceName, resolveMirroredPlacements, samePath, type Instance } from "../occurrences.js";
import { faceFrame } from "../sketchplane.js";
import { makerStep } from "../roles.js";
import { lookAt, type Looked, type Target } from "../agent/looked.js";
import { gapOf, holds, HOLDS_MM, HOLDS_RAD, limitedValues, between, VALUES, type Gap, type JointKind, type Limit, type Link, type Mechanism } from "./solve.js";

export const DEG = Math.PI / 180;

/** The frame with the origin `at`, z along `z` and x nearest to `x`. */
export function frameMat(at: Vec3, z: Vec3, x?: Vec3): Mat34 {
  const n = unitOf(z), given = x && sub(x, scale(n, dot(x, n))), u = given && hyp(...given) > 1e-9 ? unitOf(given) : faceFrame(at, n).xDir, v = cross(n, u);
  return [u[0], v[0], n[0], at[0], u[1], v[1], n[1], at[1], u[2], v[2], n[2], at[2]];
}
export const zOf = (m: Mat34): Vec3 => [m[2]!, m[6]!, m[10]!];
export const xOf = (m: Mat34): Vec3 => [m[0]!, m[4]!, m[8]!];
export const atOf = (m: Mat34): Vec3 => [m[3]!, m[7]!, m[11]!];

/** The frame that stands on what a side names, in its component's coordinates: as `was` was turned the least way, so that an
 *  edit that leaves its direction leaves the frame's others too. Null: it has no direction, and `was` none to go by. */
export function seatOf(l: Looked, was?: Mat34): Mat34 | null {
  const back = invertRigid(l.world), at = applyPoint(back, l.at), given = l.way ?? l.axis;
  if (!given) return was ? frameMat(at, zOf(was), xOf(was)) : null;
  const way = applyDir(back, given), sided = l.way !== null && l.sided;
  const z = was && !sided && dot(way, zOf(was)) < 0 ? scale(way, -1) : way;
  const x = was ? xOf(was) : l.up ? applyDir(back, cross(l.up, given)) : undefined;
  return frameMat(at, z, x);
}

/** A joint's side with its frame as the design is now, in the coordinates of the part its path ends at; or why there is none. */
export type SideNow = { readonly frame: Mat34 } | { readonly lost: string };

/** Everything the joints are read against: the design, its bodies in the world, and where each component stands first. */
export interface JointScene {
  readonly doc: Scene;
  readonly world: World;
  readonly places: ReadonlyMap<string, readonly Instance[]>;
}
export const jointScene = (doc: Scene, world: World): JointScene => ({ doc, world, places: componentInstances(doc.state.occurrences) });

/** Where a path from a component leads: each id a placement in what the one before it placed. `moved`: transforms to read in
 *  place of the design's. */
export function along(doc: Pick<Scene, "state">, component: string, path: readonly string[], moved?: ReadonlyMap<string, Mat34>): Mat34 | null {
  let m = IDENTITY_MAT, parent = component;
  for (const id of path) {
    const o = doc.state.occurrences.get(id);
    if (!o || o.parent !== parent) return null;
    m = mulMat(m, moved?.get(id) ?? o.transform);
    parent = o.component;
  }
  return m;
}

function sideNow(s: JointScene, j: StoredJoint, side: JointSide): SideNow {
  if (along(s.doc, j.component, side.path) === null) return { lost: "its placement is gone or stands in another component" };
  if (!side.ref) return { frame: side.at };
  const first = j.component === ROOT_COMPONENT ? [] : s.places.get(j.component)?.[0]?.path;
  if (!first) return { lost: "its component is placed nowhere" };
  const path = [...first, ...side.path];
  const body = side.maker === undefined ? undefined : [...s.world.bodies.values()].find((b) => b.maker === side.maker && samePath(b.path, path));
  if (side.maker !== undefined && !body) return { lost: "the body it stands on is gone" };
  const ref = { ...side.ref, ...(body ? { body: body.name } : path.length ? { path } : {}) } as Target, at = lookAt(s.doc, s.world, "joint.list", ref, "");
  if ("error" in at) return { lost: `what it stands on is gone: ${at.error.what}` };
  const was = side.was ?? IDENTITY_MAT, seat = seatOf(at, was);
  return seat ? { frame: mulMat(seat, mulMat(invertRigid(was), side.at)) } : { lost: "what it stands on no longer faces or runs one way" };
}

export interface JointNow {
  readonly joint: StoredJoint;
  readonly kind: JointKind;
  readonly a: SideNow;
  readonly b: SideNow;
}
export const jointsNow = (s: JointScene, all: Iterable<StoredJoint> = s.doc.folded.joints?.values() ?? []): JointNow[] => [...all].map((joint) => ({ joint, kind: joint.kind as JointKind, a: sideNow(s, joint, joint.a), b: sideNow(s, joint, joint.b) }));

/** The joint as the solver has it, its two ends the placements themselves (0 and 1), or why it is broken. */
function linkOf(s: JointScene, n: JointNow, moved?: ReadonlyMap<string, Mat34>): { readonly link: Link; readonly poses: readonly Mat34[] } | { readonly lost: string } {
  const end = (k: "a" | "b", side: JointSide, now: SideNow): { readonly pose: Mat34; readonly frame: Mat34 } | { readonly lost: string } => {
    if ("lost" in now) return { lost: `side ${k}: ${now.lost}` };
    const pose = along(s.doc, n.joint.component, side.path.slice(0, 1), moved), all = along(s.doc, n.joint.component, side.path, moved);
    return pose && all ? { pose, frame: mulMat(mulMat(invertRigid(pose), all), now.frame) } : { lost: `side ${k}: its placement is gone or stands in another component` };
  };
  const a = end("a", n.joint.a, n.a), b = end("b", n.joint.b, n.b);
  if ("lost" in a) return a;
  if ("lost" in b) return b;
  return { link: { a: 0, b: 1, fa: a.frame, fb: b.frame, kind: n.kind, limits: limitsOf(n.joint) }, poses: [a.pose, b.pose] };
}

/** Its limits in the solver's units. */
export const limitsOf = (j: Pick<StoredJoint, "limits" | "kind">): (Limit | null)[] =>
  VALUES[j.kind as JointKind].map((v, i) => { const l = j.limits?.[i] ?? null, by = v.kind === "angle" ? DEG : 1; return l && [l[0] === null ? null : l[0] * by, l[1] === null ? null : l[1] * by]; });

export type JointStatus =
  | { readonly state: "holds"; readonly gap: Gap; readonly values: readonly number[] }
  | { readonly state: "open"; readonly gap: Gap; readonly values: readonly number[]; readonly why: string }
  | { readonly state: "broken"; readonly why: string }
  /** Something it stands on is behind the history marker (marker.ts): it is there again at the end. */
  | { readonly state: "rolled_back"; readonly why: string };

/** Whether what a joint or a kept pose names is behind the history marker. */
function behindMarker(doc: Pick<Scene, "folded">, v: unknown): boolean {
  const back = doc.folded.rolledBack;
  if (!back?.size) return false;
  if (typeof v === "string") return back.has(v) || back.has(makerStep(v));
  return typeof v === "object" && v !== null && Object.values(v).some((x) => behindMarker(doc, x));
}
export const ROLLED_BACK = "the history is rolled back to before it (timeline.roll_to_end goes to the end)";

const places = (mm: number): string => `${Number(mm.toPrecision(4))}`;
/** Whether a joint holds where the placements are, or, with `moved`, where they would be. */
export function statusOf(s: JointScene, n: JointNow, moved?: ReadonlyMap<string, Mat34>): JointStatus {
  const l = linkOf(s, n, moved);
  if ("lost" in l) return [n.joint.component, n.joint.a, n.joint.b].some((x) => behindMarker(s.doc, x)) ? { state: "rolled_back", why: ROLLED_BACK } : { state: "broken", why: l.lost };
  const gap = gapOf(l.link, l.poses), values = limitedValues(l.link, between(l.link, l.poses));
  if (!holds(gap)) return { state: "open", gap, values, why: `its two frames are ${[...(gap.mm > HOLDS_MM ? [`${places(gap.mm)} mm`] : []), ...(gap.rad > HOLDS_RAD ? [`${places(gap.rad / DEG)}°`] : [])].join(" and ")} apart` };
  for (const [i, v] of VALUES[n.kind].entries()) {
    const [lo, hi] = l.link.limits[i] ?? [null, null], slack = v.kind === "angle" ? HOLDS_RAD : HOLDS_MM, unit = v.kind === "angle" ? 1 / DEG : 1, sign = v.kind === "angle" ? "°" : " mm";
    if ((lo !== null && values[i]! < lo - slack) || (hi !== null && values[i]! > hi + slack)) return { state: "open", gap, values, why: `its ${v.name} is ${places(values[i]! * unit)}${sign}, past its limits ${lo === null ? "…" : places(lo * unit)} to ${hi === null ? "…" : places(hi * unit)}` };
  }
  return { state: "holds", gap, values };
}

/** A joint's values as a call gives and reads them: degrees and mm. */
export const shown = (kind: JointKind, values: readonly number[]): number[] => values.map((v, i) => { const x = VALUES[kind][i]!.kind === "angle" ? v / DEG : v; return Math.abs(x) < 1e-9 ? 0 : Number(x.toPrecision(12)); });

/** The placements `moved` with the mirrors that go along with them, where they would stand. `least`: how far one has to go to count
 *  (mm, and what its directions change by). */
export function withMirrors(s: JointScene, moved: ReadonlyMap<string, Mat34>, least: readonly [number, number] = [1e-7, 1e-10]): ReadonlyMap<string, Mat34> {
  const { state, folded } = s.doc, mirrors = new Map(moved.size ? folded.steps.flatMap((x) => { const m = state.occurrences.has(x.stepId) ? mirrorSpecOf(x.params) : null; return m ? [[x.stepId, m] as const] : []; }) : []);
  if (!mirrors.size) return moved;
  const then = new Map([...state.occurrences].map(([id, o]) => [id, { ...o, transform: moved.get(id) ?? o.transform }])), lost = resolveMirroredPlacements(then, mirrors, middlesOf(state.bodies, (b) => s.doc.replayer.measure(b).bbox)), out = new Map(moved);
  for (const id of mirrors.keys()) {
    const now = then.get(id)!.transform, was = state.occurrences.get(id)!.transform;
    if (!lost.has(id) && now.some((v, i) => Math.abs(v - was[i]!) > least[i % 4 === 3 ? 0 : 1])) out.set(id, now);
  }
  return out;
}

/** The joints that hold now and would not with the placements `moves` and the mirrors of them, or whose placement would be gone. */
export function opened(s: JointScene, all: readonly JointNow[], moves: ReadonlyMap<string, Mat34>): { readonly joint: StoredJoint; readonly why: string }[] {
  const moved = withMirrors(s, moves);
  return all.flatMap((n) => {
    const over = [...n.joint.a.path, ...n.joint.b.path].some((id) => moved.has(id));
    if (!over || statusOf(s, n).state !== "holds") return [];
    const then = statusOf(s, n, moved);
    return then.state === "holds" ? [] : [{ joint: n.joint, why: then.why }];
  });
}

/* ------------------------------------------------- the parts as one mechanism ------------------------------------------------- */

/** The most rigid groups of parts that move together at once. */
export const MAX_MOVING = 64;

export interface Assembly {
  readonly component: string;
  readonly m: Mechanism;
  /** The joints by their place among the mechanism's links. */
  readonly joints: readonly JointNow[];
  /** The rigid group each placement is in, and where the placement stands in it. */
  readonly group: ReadonlyMap<string, { readonly body: number; readonly in: Mat34 }>;
  /** The placements by rigid group. */
  readonly members: readonly (readonly string[])[];
  /** Why a group stays: the placement that is grounded, a mirror or held by the call; null where it is joined to its component. */
  readonly heldBy: readonly { readonly occurrence: string | null; readonly why: "grounded" | "mirrored" | "held" | "component" }[];
}

const nameOfOccurrence = (doc: Pick<Scene, "state">, id: string): string => { const o = doc.state.occurrences.get(id); return o ? occurrenceName(componentNameOf(doc.state, o.component), o.number) : id; };
export const occurrenceLabel = nameOfOccurrence;

/** Whether a placement stays where it is, and why. */
export function heldWhy(doc: Scene, id: string, hold: ReadonlySet<string>): "grounded" | "mirrored" | "held" | null {
  if (hold.has(id)) return "held";
  const step = doc.folded.steps.find((s) => s.stepId === id);
  return step && mirrorSpecOf(step.params) ? "mirrored" : doc.state.occurrences.get(id)?.grounded ? "grounded" : null;
}

/** The placements of `component` that its joints join, as bodies for the solver. Parts that a rigid joint holds together are
 *  one body. `only`: the part whose chain is looked at, up to where it is held; the rest is left out. `moved`: places to
 *  start from in place of the design's. */
export function assemblyOf(s: JointScene, component: string, all: readonly JointNow[], hold: ReadonlySet<string> = new Set(), only?: string, moved?: ReadonlyMap<string, Mat34>): Assembly {
  const { doc } = s, here = all.filter((n) => n.joint.component === component && !["broken", "rolled_back"].includes(statusOf(s, n, moved).state));
  const rigid = here.filter((n) => n.kind === "rigid" && statusOf(s, n, moved).state === "holds"), rest = here.filter((n) => !rigid.includes(n));
  const head = new Map<string, string>(), COMPONENT = "";
  const top = (id: string): string => { let k = id; while (head.get(k) !== undefined && head.get(k) !== k) k = head.get(k)!; return k; };
  const end = (side: JointSide): string => side.path[0] ?? COMPONENT;
  for (const n of here) for (const id of [end(n.joint.a), end(n.joint.b)]) if (!head.has(id)) head.set(id, id);
  if (only !== undefined && !head.has(only)) head.set(only, only);
  for (const n of rigid) { const a = top(end(n.joint.a)), b = top(end(n.joint.b)); if (a !== b) head.set(a === COMPONENT ? b : a, a === COMPONENT ? a : b); }
  const why = new Map<string, Assembly["heldBy"][number]>([[COMPONENT, { occurrence: null, why: "component" }]]);
  for (const id of head.keys()) { const w = id !== COMPONENT && heldWhy(doc, id, hold); if (w && !why.has(top(id))) why.set(top(id), { occurrence: id, why: w }); }
  // From the part asked for along its joints, to where a group is held.
  let wanted = new Set([...head.keys()].map(top));
  if (only !== undefined) {
    wanted = new Set([top(only)]);
    for (const from of wanted) if (!why.has(from)) for (const n of rest) for (const [x, y] of [[n.joint.a, n.joint.b], [n.joint.b, n.joint.a]] as const) if (top(end(x)) === from) wanted.add(top(end(y)));
  }
  // In the design's order, so that the same design gives the same system.
  const order = [COMPONENT, ...doc.state.occurrences.keys()].filter((id) => head.has(id) && wanted.has(top(id))), tops = [...new Set(order.map(top))].filter((t) => t !== COMPONENT);
  const poseOf = (id: string): Mat34 => (id === COMPONENT ? IDENTITY_MAT : (moved?.get(id) ?? doc.state.occurrences.get(id)!.transform));
  const body = new Map(tops.map((t, k) => [t, k]));
  const group = new Map(order.filter((id) => id !== COMPONENT).map((id) => { const t = top(id); return [id, { body: body.get(t) ?? -1, in: mulMat(invertRigid(poseOf(t)), poseOf(id)) }] as const; }));
  const used = rest.filter((n) => wanted.has(top(end(n.joint.a))) && wanted.has(top(end(n.joint.b))) && top(end(n.joint.a)) !== top(end(n.joint.b)));
  const links = used.map((n): Link => {
    const l = linkOf(s, n, moved) as { link: Link };
    const at = (side: JointSide, f: Mat34): { readonly body: number; readonly frame: Mat34 } => { const g = side.path.length ? group.get(side.path[0]!)! : { body: -1, in: IDENTITY_MAT }; return { body: g.body, frame: mulMat(g.in, f) }; };
    const a = at(n.joint.a, l.link.fa), b = at(n.joint.b, l.link.fb);
    return { a: a.body, b: b.body, fa: a.frame, fb: b.frame, kind: n.kind, limits: l.link.limits };
  });
  return {
    component,
    m: { poses: tops.map(poseOf), held: tops.map((t) => why.has(t)), links, size: sizeOf(s, component, [...group.keys()]) },
    joints: used,
    group,
    members: tops.map((t) => [...group].filter(([id]) => top(id) === t).map(([id]) => id)),
    heldBy: tops.map((t) => why.get(t) ?? { occurrence: null, why: "component" }),
  };
}

/** About half the size of the parts a component places: the way a full turn counts by. */
function sizeOf(s: JointScene, component: string, ids: readonly string[]): number {
  let far = 0;
  const first = component === ROOT_COMPONENT ? [] : (s.places.get(component)?.[0]?.path ?? []), named = new Set(ids);
  for (const b of s.world.bodies.values()) {
    if (!named.has(b.path[first.length] ?? "") || !first.every((x, k) => b.path[k] === x)) continue;
    const { min, max } = s.doc.replayer.measure(b.own).bbox;
    far = Math.max(far, hyp(...min.map((v, i) => max[i]! - v)) / 2);
  }
  return far > 1e-3 ? far : 10;
}

/** Where the placements stand when the groups have these poses: those alone that stand elsewhere in the design. */
export function movedBy(doc: Pick<Scene, "state">, a: Assembly, poses: readonly Mat34[]): Map<string, Mat34> {
  const out = new Map<string, Mat34>();
  for (const [id, g] of a.group) {
    if (g.body < 0) continue;
    const next = mulMat(poses[g.body]!, g.in), was = doc.state.occurrences.get(id)!.transform;
    if (next.some((v, i) => Math.abs(v - was[i]!) > (i % 4 === 3 ? 1e-7 : 1e-10))) out.set(id, next);
  }
  return out;
}

/** The groups that a chain of joints joins to nothing that stays, by chain: each can go anywhere as one. */
export function floating(a: Assembly): readonly (readonly number[])[] {
  const left = new Set(a.m.poses.keys()), out: number[][] = [];
  for (const from of a.m.poses.keys()) {
    if (!left.delete(from)) continue;
    const chain = [from];
    let fixed = a.m.held[from]!;
    for (const k of chain) for (const l of a.m.links) for (const [x, y] of [[l.a, l.b], [l.b, l.a]] as const) if (x === k && !a.m.held[k]) { if (y < 0 || a.m.held[y]) fixed = true; else if (left.delete(y)) chain.push(y); }
    if (!fixed) out.push(chain);
  }
  return out;
}
