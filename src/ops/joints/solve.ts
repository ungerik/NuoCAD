// The solver behind NuoCAD's joints (src/ops/joints/model.ts): where rigid bodies can go that joints hold to each other and to
// what stands still. Written for NuoCAD; upstream's (crates/doc/src/joints.rs) places parts along the tree of joints and
// closes loops after it. Here every joint is an equation between two bodies, so a loop is nothing special:
// - `settled` brings bodies that are a little off back to where all joints hold, by the shortest way, within their limits.
// - `dragged` takes one body toward where it is asked to go, along ways on which the joints hold all the time, and says how
//   near it came and what kept it from going on.
// - `freedoms` counts what is left free at the place the bodies are in.
// Lengths are mm. An angle counts as the way it makes at the distance `size`, so that both can be weighed together.

import type { Vec3 } from "../../geom/types.js";
import { IDENTITY_MAT, invertRigid, mulMat, type Mat34 } from "../../geom/placement.js";
import { angleOf, hyp, squared, turnBy } from "./exact.js";
import { basisOf, dotRow, freeOf, holding, least, symmetric, type Basis, type Row } from "./linalg.js";

export const JOINT_KINDS = ["rigid", "revolute", "slider", "cylindrical", "pin_slot", "planar", "ball"] as const;
export type JointKind = (typeof JOINT_KINDS)[number];
export type ValueKind = "angle" | "distance";
/** What of a joint moves, in the order its values and limits have: about or along its z axis, or as said. */
export const VALUES: Readonly<Record<JointKind, readonly { readonly name: string; readonly kind: ValueKind }[]>> = {
  rigid: [],
  revolute: [{ name: "turn", kind: "angle" }],
  slider: [{ name: "slide", kind: "distance" }],
  cylindrical: [{ name: "turn", kind: "angle" }, { name: "slide", kind: "distance" }],
  pin_slot: [{ name: "turn", kind: "angle" }, { name: "slide_x", kind: "distance" }],
  planar: [{ name: "slide_x", kind: "distance" }, { name: "slide_y", kind: "distance" }, { name: "turn", kind: "angle" }],
  ball: [],
};

/** From and to, mm or radians; null: no end that way. */
export type Limit = readonly [number | null, number | null];
export interface Link {
  /** The two bodies, by their place; -1: what all of them stand in. */
  readonly a: number;
  readonly b: number;
  /** The joint's frame in each body's own coordinates. */
  readonly fa: Mat34;
  readonly fb: Mat34;
  readonly kind: JointKind;
  readonly limits: readonly (Limit | null)[];
}
export interface Mechanism {
  readonly poses: readonly Mat34[];
  /** Bodies that stay where they are. */
  readonly held: readonly boolean[];
  readonly links: readonly Link[];
  /** The distance at which a turn counts as long as its way: about half the size of the whole. */
  readonly size: number;
}

/** How near a joint has to come to count as held: mm, and radians. */
export const HOLDS_MM = 1e-5, HOLDS_RAD = 1e-7;
const TIGHT = 1e-10;
/** The longest step at once: a share of the size, and about as many radians, so that a loop can't jump to its other way round. */
const STRIDE = 0.25;
/** To how many sides a body that is stuck is looked at from a little aside. */
const KICKS = 6;

/* ------------------------------------------------------- one joint ------------------------------------------------------- */

const poseOf = (poses: readonly Mat34[], k: number): Mat34 => (k < 0 ? IDENTITY_MAT : poses[k]!);
/** Where b's frame stands in a's. */
export const between = (l: Link, poses: readonly Mat34[]): Mat34 => mulMat(invertRigid(mulMat(poseOf(poses, l.a), l.fa)), mulMat(poseOf(poses, l.b), l.fb));

/** A turn as its axis times its angle. */
function turnOf(m: Mat34): readonly [number, number, number] {
  const w = [(m[9]! - m[6]!) / 2, (m[2]! - m[8]!) / 2, (m[4]! - m[1]!) / 2] as const, s = hyp(...w), c = (m[0]! + m[5]! + m[10]! - 1) / 2;
  if (s < 1e-9) {
    if (c > 0) return w;
    // Half a turn: its axis is the longest column of m + 1.
    const col = [0, 1, 2].map((j) => [0, 1, 2].map((i) => m[4 * i + j]! + (i === j ? 1 : 0))).reduce((a, b) => (hyp(...b) > hyp(...a) ? b : a)), by = Math.PI / hyp(...col);
    return [col[0]! * by, col[1]! * by, col[2]! * by];
  }
  const by = angleOf(s, c) / s;
  return [w[0] * by, w[1] * by, w[2] * by];
}
/** How b's z leans against a's: the turn that would bring it there. Also half a turn is one. */
function leanOf(m: Mat34): readonly [number, number] {
  const x = -m[6]!, y = m[2]!, s = hyp(x, y);
  if (s < 1e-12) return m[10]! < 0 ? [Math.PI, 0] : [x, y];
  const by = angleOf(s, m[10]!) / s;
  return [x * by, y * by];
}

/** What has to be nothing where the joint holds: lengths, then turns in radians. */
function off(kind: JointKind, m: Mat34): { readonly mm: readonly number[]; readonly rad: readonly number[] } {
  const t = [m[3]!, m[7]!, m[11]!] as const;
  switch (kind) {
    case "rigid": return { mm: t, rad: turnOf(m) };
    case "revolute": return { mm: t, rad: leanOf(m) };
    case "slider": return { mm: [t[0], t[1]], rad: turnOf(m) };
    case "cylindrical": return { mm: [t[0], t[1]], rad: leanOf(m) };
    case "pin_slot": return { mm: [t[1], t[2]], rad: leanOf(m) };
    case "planar": return { mm: [t[2]], rad: leanOf(m) };
    case "ball": return { mm: t, rad: [] };
  }
}

/** What a joint's moving parts stand at, as VALUES names them: mm, and radians above -π to π. */
export function valuesOf(kind: JointKind, m: Mat34): readonly number[] {
  const turn = angleOf(m[4]!, m[0]!);
  switch (kind) {
    case "revolute": return [turn];
    case "slider": return [m[11]!];
    case "cylindrical": return [turn, m[11]!];
    case "pin_slot": return [turn, m[3]!];
    case "planar": return [m[3]!, m[7]!, turn];
    default: return [];
  }
}

/** An angle is the same a full turn on: the one of these that lies within the limits, or nearest to them. */
export function within(value: number, limit: Limit | null | undefined, kind: ValueKind): number {
  if (kind === "distance" || !limit) return value;
  const [lo, hi] = limit, past = (x: number) => Math.max(lo === null ? 0 : lo - x, hi === null ? 0 : x - hi, 0);
  const from = Math.round(((lo ?? hi ?? 0) - value) / (2 * Math.PI)), all = [-1, 0, 1, 2].map((k) => value + (from + k) * 2 * Math.PI);
  return all.reduce((a, x) => (past(x) < past(a) - 1e-12 || (Math.abs(past(x) - past(a)) <= 1e-12 && Math.abs(x) < Math.abs(a)) ? x : a));
}
export const limitedValues = (l: Link, m: Mat34): readonly number[] => valuesOf(l.kind, m).map((v, i) => within(v, l.limits[i], VALUES[l.kind][i]!.kind));

export interface Gap { readonly mm: number; readonly rad: number }
/** How far a joint is from holding, its limits left out. */
export function gapOf(l: Link, poses: readonly Mat34[]): Gap {
  const o = off(l.kind, between(l, poses));
  return { mm: hyp(...o.mm), rad: hyp(...o.rad) };
}
export const holds = (g: Gap): boolean => g.mm <= HOLDS_MM && g.rad <= HOLDS_RAD;

/* ------------------------------------------------------ all together ------------------------------------------------------ */

/** A value that a joint has to have. */
export interface Fixed { readonly link: number; readonly value: number; readonly to: number }
/** What is asked of one body: a place of it at a place, or all of it. Its own coordinates, and where it should be. */
export type Goal = { readonly body: number; readonly point: readonly [number, number, number]; readonly to: readonly [number, number, number];
  /** Two directions, square to each other and of length 1, in which alone the place counts: it may be anywhere along the third. */
  readonly across?: readonly [Vec3, Vec3] } | { readonly body: number; readonly pose: Mat34 };

/** The equations at one place: each row's value, what it changes with, and the joint it belongs to (-1: none). */
interface Rows { readonly value: number[]; readonly row: Row[]; readonly of: { readonly link: number; readonly limit: number | null }[] }

class System {
  /** Per body its place among the unknowns, or -1. */
  readonly at: readonly number[];
  readonly length: number;
  constructor(readonly m: Mechanism) {
    let n = 0;
    this.at = m.held.map((h) => (h ? -1 : 6 * n++));
    this.length = 6 * n;
  }

  /** A body moved by a little: `d` its shift, then its turn about its own middle, in mm. */
  moved(poses: readonly Mat34[], centres: readonly (readonly number[])[], k: number, d: ArrayLike<number>, from = 0): Mat34 {
    const s = this.m.size, w = [d[from + 3]! / s, d[from + 4]! / s, d[from + 5]! / s] as const, a = hyp(...w), c = centres[k]!;
    const r = turnBy(a > 0 ? [w[0] / a, w[1] / a, w[2] / a] : [0, 0, 1], a);
    const t = [0, 1, 2].map((i) => c[i]! + d[from + i]! - (r[3 * i]! * c[0]! + r[3 * i + 1]! * c[1]! + r[3 * i + 2]! * c[2]!));
    return mulMat([r[0]!, r[1]!, r[2]!, t[0]!, r[3]!, r[4]!, r[5]!, t[1]!, r[6]!, r[7]!, r[8]!, t[2]!], poses[k]!);
  }
  stepped(poses: readonly Mat34[], d: Row): Mat34[] {
    const centres = this.centres(poses);
    return poses.map((p, k) => (this.at[k]! < 0 ? p : squared(this.moved(poses, centres, k, d, this.at[k]!))));
  }
  /** What each body turns about: the middle of its joints. */
  centres(poses: readonly Mat34[]): readonly (readonly number[])[] {
    const sum = poses.map(() => [0, 0, 0, 0]);
    for (const l of this.m.links) for (const [k, f] of [[l.a, l.fa], [l.b, l.fb]] as const) if (k >= 0) { const w = mulMat(poses[k]!, f), s = sum[k]!; s[0]! += w[3]!; s[1]! += w[7]!; s[2]! += w[11]!; s[3]!++; }
    return sum.map((s, k) => (s[3] ? [s[0]! / s[3]!, s[1]! / s[3]!, s[2]! / s[3]!] : [poses[k]![3]!, poses[k]![7]!, poses[k]![11]!]));
  }

  /** Values that depend on the poses of `bodies`, with what each changes with, taken from both sides. */
  private sloped(poses: readonly Mat34[], centres: readonly (readonly number[])[], bodies: readonly number[], f: (poses: readonly Mat34[]) => readonly number[]): { value: readonly number[]; row: Row[] } {
    const value = f(poses), row = value.map(() => new Float64Array(this.length)), h = 1e-5 * this.m.size, d = new Float64Array(6);
    for (const k of new Set(bodies)) {
      const at = k < 0 ? -1 : this.at[k]!;
      if (at < 0) continue;
      for (let i = 0; i < 6; i++) {
        const side = (by: number) => { d.fill(0); d[i] = by; const p = [...poses]; p[k] = this.moved(poses, centres, k, d); return f(p); };
        const up = side(h), down = side(-h);
        value.forEach((_, r) => { row[r]![at + i] = (up[r]! - down[r]!) / (2 * h); });
      }
    }
    return { value, row };
  }

  /** The equations of all joints; `at` the values that are to be met, and `limits` the ends that are to be stayed at. */
  rows(poses: readonly Mat34[], at: readonly Fixed[] = []): Rows {
    const out: Rows = { value: [], row: [], of: [] }, centres = this.centres(poses), s = this.m.size;
    const put = (x: { value: readonly number[]; row: Row[] }, link: number, limit: number | null) => x.value.forEach((v, i) => { out.value.push(v); out.row.push(x.row[i]!); out.of.push({ link, limit }); });
    this.m.links.forEach((l, k) => put(this.sloped(poses, centres, [l.a, l.b], (p) => { const o = off(l.kind, between(l, p)); return [...o.mm, ...o.rad.map((x) => x * s)]; }), k, null));
    for (const f of at) {
      const l = this.m.links[f.link]!, angle = VALUES[l.kind][f.value]!.kind === "angle";
      // An angle's way to go is the short one.
      put(this.sloped(poses, centres, [l.a, l.b], (p) => { const d = valuesOf(l.kind, between(l, p))[f.value]! - f.to; return [angle ? (d - 2 * Math.PI * Math.round(d / (2 * Math.PI))) * s : d]; }), f.link, f.value);
    }
    return out;
  }
  goal(poses: readonly Mat34[], g: Goal): { value: readonly number[]; row: Row[] } {
    const s = this.m.size;
    return this.sloped(poses, this.centres(poses), [g.body], (p) => {
      const m = p[g.body]!;
      if ("point" in g) {
        const off = [0, 1, 2].map((i) => m[4 * i]! * g.point[0] + m[4 * i + 1]! * g.point[1] + m[4 * i + 2]! * g.point[2] + m[4 * i + 3]! - g.to[i]!);
        return g.across ? g.across.map((d) => d[0] * off[0]! + d[1] * off[1]! + d[2] * off[2]!) : off;
      }
      const d = mulMat(m, invertRigid(g.pose)), turn = turnOf(d);
      return [m[3]! - g.pose[3]!, m[7]! - g.pose[7]!, m[11]! - g.pose[11]!, ...turn.map((x) => x * s)];
    });
  }

  /** The ends that the values are past, or (with `near`) at. */
  past(poses: readonly Mat34[], near = false): Fixed[] {
    const slack = near ? 1e-9 : -1e-12;
    return this.m.links.flatMap((l, link) => {
      if (!l.limits.some(Boolean)) return [];
      return limitedValues(l, between(l, poses)).flatMap((v, value) => {
        const [lo, hi] = l.limits[value] ?? [null, null];
        return lo !== null && v < lo + slack ? [{ link, value, to: lo }] : hi !== null && v > hi - slack ? [{ link, value, to: hi }] : [];
      });
    });
  }
}

const largest = (v: readonly number[]): number => v.reduce((a, x) => Math.max(a, Math.abs(x)), 0);
/** A step no longer than lets the joints be followed. */
function capped(d: Row, size: number): Row {
  const most = d.reduce((a, x) => Math.max(a, Math.abs(x)), 0), by = Math.min(1, (STRIDE * size) / (most || 1));
  return by === 1 ? d : d.map((x) => x * by);
}

/** Brings bodies to where all joints hold within their limits, or null where that does not come out. */
function closed(s: System, from: readonly Mat34[], at: readonly Fixed[] = [], most = 60): Mat34[] | null {
  let poses = [...from], before = Infinity, ends: Fixed[] = [];
  for (let k = 0; k < most; k++) {
    const fixed = [...at, ...ends.filter((e) => !at.some((f) => f.link === e.link && f.value === e.value))], r = s.rows(poses, fixed), worst = largest(r.value), past = s.past(poses).filter((e) => !fixed.some((f) => f.link === e.link && f.value === e.value));
    if (worst <= TIGHT * Math.max(1, s.m.size) && !past.length) return poses;
    if (past.length) { ends = [...ends, ...past]; continue; }
    if (k > 8 && worst > before * 0.999 && worst <= HOLDS_MM / 10) return poses;
    before = worst;
    const step = least(basisOf(r.row), r.value.map((v) => -v), s.length);
    if (!step.every(Number.isFinite)) return null;
    poses = s.stepped(poses, capped(step, s.m.size));
  }
  const r = s.rows(poses, at);
  return largest(r.value) <= HOLDS_MM / 10 && !s.past(poses).some((e) => { const l = s.m.links[e.link]!; return Math.abs(limitedValues(l, between(l, poses))[e.value]! - e.to) > HOLDS_RAD; }) ? poses : null;
}

export interface Settled {
  readonly poses: readonly Mat34[];
  readonly ok: boolean;
}
/** Where the bodies stand when all joints hold and the joints in `at` have the values asked for, from where they are by short
 *  steps. `ok` false: they can't all be met, and the poses are the last at which they still were. */
export function settled(m: Mechanism, asked: readonly Fixed[] = []): Settled {
  const short = turnedTo(m, asked, () => false);
  if (short.ok || !short.round.length) return short;
  // Something else may bar the shorter way of some of them. What no joint connects goes one after the other, each from where the
  // ones before it left the rest: of its angles the longer way is tried for one, then for two together and so on.
  const { bodies, links } = chainsOf(m), first = closed(new System(m), m.poses);
  if (!first) return short;
  let poses: readonly Mat34[] = first;
  for (const chain of new Set(asked.map((f) => links[f.link]!))) {
    // The chain alone, with all else as it stands: what an assembly of many parts would take long for otherwise.
    const own = m.links.flatMap((_, k) => (links[k] === chain ? [k] : [])), from: Mechanism = chain < 0 ? { ...m, poses } : { ...m, poses, held: bodies.map((b) => b !== chain), links: own.map((k) => m.links[k]!) };
    const only = asked.filter((f) => links[f.link] === chain).map((f) => (chain < 0 ? f : { ...f, link: own.indexOf(f.link) })), { round } = turnedTo(from, only, () => false);
    let done: Settled | undefined;
    for (const way of waysOf(round)) if ((done = turnedTo(from, only, (k) => way.includes(k))).ok) break;
    if (!done?.ok) return short;
    poses = done.poses;
  }
  return { poses, ok: true };
}
/** Angles of one chain whose longer way is tried in every combination; of more, each alone and all of them together as well. */
const MOST_WAYS = 4;

/** Which of `angles` go the longer way, in the order to try: none, one, two together and so on. */
function waysOf(angles: readonly number[]): readonly (readonly number[])[] {
  const few = angles.slice(0, MOST_WAYS), rest = angles.slice(MOST_WAYS);
  const all = Array.from({ length: 2 ** few.length }, (_, mask) => few.filter((_, k) => (mask >> k) & 1)).sort((a, b) => a.length - b.length);
  return [...all, ...rest.map((k) => [k]), ...(rest.length ? [angles] : [])];
}

/** Per body and per joint, a number for the chain it is in: what joints connect over bodies that can move. Of a body that stays -1, and
 *  of a joint between two of those less than 0. */
function chainsOf(m: Mechanism): { readonly bodies: readonly number[]; readonly links: readonly number[] } {
  const root = m.held.map((_, k) => k), top = (k: number): number => (root[k] === k ? k : top(root[k]!)), free = (l: Link) => [l.a, l.b].filter((k) => k >= 0 && !m.held[k]);
  for (const l of m.links) { const [a, b] = free(l); if (a !== undefined && b !== undefined) root[top(a)] = top(b); }
  return { bodies: m.held.map((h, k) => (h ? -1 : top(k))), links: m.links.map((l, k) => { const [a] = free(l); return a === undefined ? -1 - k : top(a); }) };
}

/** `settled` with the angles that nothing limits turned the shorter way, or the longer one where `long` says so of their place in
 *  `asked`. `round`: the places of those that have two ways. */
function turnedTo(m: Mechanism, asked: readonly Fixed[], long: (k: number) => boolean): Settled & { readonly round: readonly number[] } {
  const s = new System(m), first = closed(s, m.poses);
  if (!first) return { poses: m.poses, ok: false, round: [] };
  if (!asked.length) return { poses: first, ok: true, round: [] };
  // All values go their way together, each the whole of it at the end: an angle that nothing limits the shorter way round.
  const from = asked.map((f) => { const l = m.links[f.link]!; return limitedValues(l, between(l, first))[f.value]!; });
  const round: number[] = [];
  const at = asked.map((f, k): Fixed => {
    const l = m.links[f.link]!, [lo, hi] = l.limits[f.value] ?? [null, null], free = VALUES[l.kind][f.value]!.kind === "angle" && lo === null && hi === null;
    if (!free) return f;
    const to = f.to - 2 * Math.PI * Math.round((f.to - from[k]!) / (2 * Math.PI)), way = to - from[k]!;
    // One that stands where it should has no way to go.
    if (Math.abs(way) < HOLDS_RAD) return { ...f, to };
    round.push(k);
    return { ...f, to: long(k) ? to - 2 * Math.PI * Math.sign(way) : to };
  });
  const way = Math.max(...at.map((f, k) => Math.abs(f.to - from[k]!) * (VALUES[m.links[f.link]!.kind][f.value]!.kind === "angle" ? m.size : 1))) / m.size;
  let poses = first, done = 0, step = 1 / Math.max(1, Math.ceil(way / (STRIDE / 2)));
  for (let k = 0; done < 1; k++) {
    const next = Math.min(1, done + step), p = k > 2000 ? null : closed(s, poses, at.map((f, i) => ({ ...f, to: from[i]! + (f.to - from[i]!) * next })));
    if (p && !jumped(m, poses, p)) (poses = p), (done = next > 1 - 1e-12 ? 1 : next);
    else if ((step /= 2) < 1e-4 || k > 2000) return { poses, ok: false, round };
  }
  return { poses, ok: true, round };
}

/** Whether a step went across what the limits of an angle leave out, from the one end to the other: both places are within them, and
 *  the way between is not. */
const jumped = (m: Mechanism, from: readonly Mat34[], to: readonly Mat34[]): boolean => m.links.some((l) => l.limits.some(Boolean) && limitedValues(l, between(l, from)).some((v, i) => {
  const [lo, hi] = l.limits[i] ?? [null, null];
  return VALUES[l.kind][i]!.kind === "angle" && lo !== null && hi !== null && hi - lo < 2 * Math.PI - 1e-9 && Math.abs(limitedValues(l, between(l, to))[i]! - v) > Math.PI;
}));

export interface Dragged {
  readonly poses: readonly Mat34[];
  /** How far the body is from where it was asked to go. */
  readonly left: Gap;
  /** The joints that keep it from going on, with the value whose end it stands at where that is why; the strongest first. */
  readonly held: readonly { readonly link: number; readonly limit: number | null }[];
  /** False: the joints did not hold to begin with and can't be brought to. */
  readonly ok: boolean;
}

/** Takes one body as near to where it is asked to go as the joints let it, each step on the way a place where they hold. Parts
 *  slide where that is enough, and turn only where it is not. */
export function dragged(m: Mechanism, goal: Goal): Dragged {
  const s = new System(m), first = closed(s, m.poses);
  const leftAt = (p: readonly Mat34[]): Gap => { const v = s.goal(p, goal).value; return { mm: hyp(...v.slice(0, 3)), rad: hyp(...v.slice(3)) / m.size }; };
  if (!first) return { poses: m.poses, left: leftAt(m.poses), held: [], ok: false };
  const merit = (p: readonly Mat34[]) => hyp(...s.goal(p, goal).value), done = TIGHT * Math.max(1, m.size);
  /** What the joints, and the ends that the step would push past, leave of a step. */
  const open = (poses: readonly Mat34[], still: boolean, push: (b: Basis) => Row): { basis: Basis; step: Row; rows: Rows } => {
    const near = s.past(poses, true), ends: Fixed[] = [];
    for (;;) {
      const rows = s.rows(poses, ends);
      if (still) for (const at of s.at) if (at >= 0) for (let i = 3; i < 6; i++) { const r = new Float64Array(s.length); r[at + i] = 1; rows.row.push(r); rows.value.push(0); rows.of.push({ link: -1, limit: null }); }
      const basis = basisOf(rows.row), step = push(basis), all = s.rows(poses, near), from = all.row.length - near.length;
      const more = near.filter((e, k) => { const l = m.links[e.link]!, up = l.limits[e.value]![1] === e.to, go = dotRow(all.row[from + k]!, step); return !ends.some((x) => x === e) && (up ? go > 1e-12 : go < -1e-12); });
      if (!more.length) return { basis, step, rows };
      ends.push(...more);
    }
  };
  const go = (from: readonly Mat34[], ways: readonly boolean[]): readonly Mat34[] => {
    let poses = from;
    for (const still of ways) {
      let damp = 1e-9;
      for (let k = 0; k < 400 && merit(poses) > done && damp < 1e9; k++) {
        const g = s.goal(poses, goal);
        const { step } = open(poses, still, (b) => {
          const a = g.row.map((r) => freeOf(b, r)), scale = a.reduce((n, r) => Math.max(n, dotRow(r, r)), 0);
          if (scale < 1e-18) return new Float64Array(s.length);
          const u = symmetric(a.map((r, i) => Float64Array.from(a.map((q, j) => dotRow(r, q) + (i === j ? scale * damp : 0)))), g.value.map((v) => -v)), out = new Float64Array(s.length);
          a.forEach((r, i) => r.forEach((x, j) => { out[j]! += x * u[i]!; }));
          return out;
        });
        if (step.reduce((n, x) => Math.max(n, Math.abs(x)), 0) <= done) break;
        const next = closed(s, s.stepped(poses, capped(step, m.size)), [], 25), was = merit(poses);
        // The new place has to be on the same way, and nearer.
        if (next && !jumped(m, poses, next) && merit(next) < was * (1 - 1e-12)) { poses = next; damp = Math.max(1e-12, damp / 10); if (was - merit(next) < 1e-9 * was) break; }
        else damp = Math.max(damp * 10, 1e-6);
      }
    }
    return poses;
  };
  const missed = (p: readonly Mat34[]) => merit(p) > 1e-6 * Math.max(1, m.size * 1e-3);
  let poses = go(first, [true, false]);
  // An arm stretched out straight can't be pushed back along itself: every joint is square to that. A little to one side it can.
  if (missed(poses)) {
    const { basis } = open(poses, false, () => new Float64Array(s.length)), tried: Row[] = [];
    for (let i = 0; i < s.length && tried.length < KICKS; i++) {
      const e = new Float64Array(s.length);
      e[i] = 1;
      const way = freeOf(basis, e), n = Math.sqrt(dotRow(way, way));
      if (n < 1e-3 || tried.some((t) => Math.abs(dotRow(t, way)) > 0.99 * n)) continue;
      const unit = way.map((x) => x / n);
      tried.push(unit);
      const aside = closed(s, s.stepped(poses, unit.map((x) => x * 0.02 * m.size)), [], 25);
      if (!aside || jumped(m, poses, aside)) continue;
      const other = go(aside, [false]);
      if (merit(other) < merit(poses) * (1 - 1e-6) - done) { poses = other; if (!missed(poses)) break; }
    }
  }
  const left = leftAt(poses), held: { link: number; limit: number | null }[] = [];
  if (missed(poses)) {
    const g = s.goal(poses, goal), pull = new Float64Array(s.length);
    g.row.forEach((r, i) => r.forEach((x, j) => { pull[j]! -= x * g.value[i]!; }));
    const last = open(poses, false, (b) => freeOf(b, pull)), push = holding(last.basis, pull), by = new Map<string, { link: number; limit: number | null; push: number }>();
    push.forEach((x, i) => { const o = last.rows.of[last.basis.from[i]!]!, key = `${o.link}:${o.limit}`, e = by.get(key) ?? { ...o, push: 0 }; e.push = hyp(e.push, x); by.set(key, e); });
    const most = Math.max(0, ...[...by.values()].map((e) => e.push));
    held.push(...[...by.values()].filter((e) => e.push > most * 1e-3).sort((a, b) => b.push - a.push).map(({ link, limit }) => ({ link, limit })));
  }
  return { poses, left, held, ok: true };
}

/** What the joints leave free where the bodies stand: of all of them together, of each alone, and how many of the joints'
 *  equations say what others say already. A limit takes no freedom away. */
export function freedoms(m: Mechanism): { readonly all: number; readonly each: readonly number[]; readonly repeated: number } {
  const s = new System(m), { row } = s.rows(m.poses), b = basisOf(row);
  const each = s.at.map((at) => {
    if (at < 0) return 0;
    // What is left of each of the body's own six moves, and how many of these differ.
    return basisOf([0, 1, 2, 3, 4, 5].map((i) => { const e = new Float64Array(s.length); e[at + i] = 1; return freeOf(b, e).slice(at, at + 6); }).filter((r) => Math.sqrt(dotRow(r, r)) > 1e-5)).q.length;
  });
  return { all: s.length - b.q.length, each, repeated: row.length - b.q.length };
}
