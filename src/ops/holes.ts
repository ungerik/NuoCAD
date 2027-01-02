// The round holes and slots of finished bodies, read from their exact faces whatever made them (inspect.holes and
// inspect.hole_stacks; upstream crates/feature-holes/src/hole_stacks.rs and crates/engine/src/cmd/holes.rs at
// ca999a7d371d45aae4e5380d6d927442a1d949fd, MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md).
//
// Where NuoCAD differs: what upstream finds by probing a body with points (which cone a countersink is, where a wall ends)
// is read from the faces' own ranges and borders, and the face a hole starts on is the flat one that shares a border with it.

import { add, cross, dot, len3, scale, sub, unit3 } from "../geom/vec3.js";
import type { EdgeShape, FaceForm } from "../kernel/generated/api.js";
import type { Vec3 } from "../kernel/types.js";
import type { ThreadInfo } from "./hole.js";

/** Two axes are parallel when their unit directions' product is this close to 1 (upstream's two limits). */
const PARALLEL = 1 - 1e-7;
const PARALLEL_BORES = 1 - 1e-5;
/** Two bores share an axis, and meet end to end, when they are this near (mm). */
export const COAXIAL = 1e-3;
const NEAR = 1e-6;
/** How far the two sides of a slot's end may be from one diameter, and how much more than half a turn a hole keeps (rad). */
const SLOT_END = 0.6;
const KEYWAY_OVER = 0.1;
/** A diameter is wider than another by more than this share of it. */
const WIDER = 1e-3;
const TAU = 2 * Math.PI;

export interface Slot { readonly length: number; readonly along: Vec3 }
/** One round or slotted bore: a point on its axis, its direction, and where it runs along it from that point. */
export interface Bore { readonly point: Vec3; readonly axis: Vec3; readonly d: number; t: [number, number]; readonly slot: Slot | null; readonly faces: readonly number[] }

/** A coaxial-capable cone: its tip, the way it widens, and how far from the tip it runs. */
interface ConeFace { readonly face: number; readonly apex: Vec3; readonly axis: Vec3; readonly slope: number; readonly half: number; readonly t: readonly [number, number] }
interface Wall { point: Vec3; axis: Vec3; radius: number; t: [number, number]; opening: Vec3 | null; faces: number[]; covered: number; piece: boolean }

/** What a body's holes are read from: its faces' forms and its edges, where the world shows it. */
export interface RoundFaces { readonly forms: readonly FaceForm[]; readonly edges: readonly EdgeShape[]; readonly cones: readonly ConeFace[] }

const along = (origin: Vec3, dir: Vec3, p: Vec3): number => dot(sub(p, origin), dir);
const offLine = (origin: Vec3, dir: Vec3, p: Vec3): number => { const d = sub(p, origin); return len3(sub(d, scale(dir, dot(d, dir)))); };
const union = (a: readonly number[], b: readonly number[]): number[] => [...new Set([...a, ...b])].sort((x, y) => x - y);
const perpendicular = (v: Vec3): Vec3 => unit3(cross(v, Math.abs(v[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
const mod = (x: number): number => ((x % TAU) + TAU) % TAU;

export function roundFaces(forms: readonly FaceForm[], edges: readonly EdgeShape[]): RoundFaces {
  const cones = forms.flatMap((f, face): ConeFace[] => {
    if (f.kind !== "cone") return [];
    const { origin: apex, direction: axis } = f.axis!, half = f.halfAngle!, slope = Math.tan((half * Math.PI) / 180);
    const height = (f.domain[1][1] - f.domain[1][0]) * Math.cos((half * Math.PI) / 180), middle = along(apex, axis, f.at);
    // Where it runs: from its round borders; one border alone is the end the face's own point lies beyond.
    const rims = edges.filter((e) => e.faces.includes(face) && e.kind === "circle" && offLine(apex, axis, e.axis!.origin) <= COAXIAL && Math.abs(dot(e.axis!.direction, axis)) >= PARALLEL).map((e) => along(apex, axis, e.axis!.origin));
    const lo = Math.min(...rims), hi = Math.max(...rims);
    const t: [number, number] = rims.length && hi - lo >= height - 1e-6 ? [lo, hi] : rims.length ? (lo < middle ? [lo, lo + height] : [hi - height, hi]) : [middle - height / 2, middle + height / 2];
    return [{ face, apex, axis, slope, half, t }];
  });
  return { forms, edges, cones };
}

/** The round wall a face is, when it is one with material outside it: a hole's, not a shaft's. */
function wallOf(faces: RoundFaces, k: number): Wall | null {
  const f = faces.forms[k]!;
  if (f.kind !== "cylinder" || !(f.radius! > 0)) return null;
  const { origin: point, direction: axis } = f.axis!, out = sub(f.at, add(point, axis, along(point, axis, f.at)));
  if (dot(f.normal, out) >= 0) return null;
  const t: [number, number] = [f.domain[1][0], f.domain[1][1]], own = faces.edges.filter((e) => e.faces.includes(k));
  const wall = (covered: number, piece: boolean, opening: Vec3 | null): Wall => ({ point, axis, radius: f.radius!, t, opening, faces: [k], covered, piece });
  if (f.seams > 0) return wall(TAU, false, null);
  const x = perpendicular(axis), y = cross(axis, x), angle = (p: Vec3) => Math.atan2(dot(sub(p, point), y), dot(sub(p, point), x));
  const sides: number[] = [];
  for (const e of own) {
    const d = sub(e.end, e.start), run = dot(d, axis);
    if (len3(sub(d, scale(axis, run))) > NEAR || Math.abs(run) <= NEAR) continue;
    const at = angle(e.start);
    if (!sides.some((b) => Math.min(mod(at - b), mod(b - at)) * f.radius! <= NEAR)) sides.push(at);
  }
  if (sides.length !== 2) return null;
  const [a, b] = sides as [number, number], ccw = mod(b - a), inCcw = mod(angle(f.at) - a) <= ccw;
  const covered = inCcw ? ccw : TAU - ccw, middle = inCcw ? a + ccw / 2 : b + (TAU - ccw) / 2;
  if (Math.abs(Math.min(ccw, TAU - ccw) - Math.PI) > SLOT_END || covered > Math.PI + KEYWAY_OVER) return wall(covered, true, null);
  return wall(covered, false, scale(add(scale(x, Math.cos(middle)), y, Math.sin(middle)), -1));
}

/** Where `b` runs along `a`'s axis from `a`'s point. */
function runOn(a: { readonly point: Vec3; readonly axis: Vec3 }, b: { readonly point: Vec3; readonly axis: Vec3; readonly t: readonly [number, number] }): [number, number] {
  const base = along(a.point, a.axis, b.point), d = dot(a.axis, b.axis);
  return d >= 0 ? [base + b.t[0] * Math.abs(d), base + b.t[1] * Math.abs(d)] : [base - b.t[1] * Math.abs(d), base - b.t[0] * Math.abs(d)];
}

const sameRun = (a: Wall, b: Wall): boolean => { const [lo, hi] = runOn(a, b); return Math.abs(a.t[0] - lo) <= COAXIAL && Math.abs(a.t[1] - hi) <= COAXIAL; };
const oneCylinder = (a: Wall, b: Wall): boolean => Math.abs(dot(a.axis, b.axis)) >= PARALLEL_BORES && Math.abs(a.radius - b.radius) <= NEAR && offLine(a.point, a.axis, b.point) <= COAXIAL && sameRun(a, b);

/** The slot that two half walls facing each other make. */
function slotOf(a: Wall, b: Wall): Pick<Bore, "point" | "slot"> | null {
  if (Math.abs(dot(a.axis, b.axis)) < PARALLEL_BORES || Math.abs(a.radius - b.radius) > NEAR) return null;
  const gap = sub(b.point, a.point), across = sub(gap, scale(a.axis, dot(gap, a.axis))), l = len3(across);
  if (!(l > 0) || !sameRun(a, b)) return null;
  const dir = scale(across, 1 / l);
  if (dot(a.opening!, dir) < 0.9 || dot(b.opening!, dir) > -0.9) return null;
  return { point: add(a.point, across, 0.5), slot: { length: l + 2 * a.radius, along: dir } };
}

/** A wall runs on through a countersink or chamfer that opens out of its end. */
function throughCones(walls: readonly Wall[], cones: readonly ConeFace[]): void {
  for (const w of walls) {
    for (const c of cones) {
      if (Math.abs(dot(w.axis, c.axis)) < PARALLEL_BORES || offLine(w.point, w.axis, c.apex) > COAXIAL) continue;
      const tip = along(w.point, w.axis, c.apex), way = Math.sign(dot(w.axis, c.axis)), rim = Math.max(NEAR, w.radius * 2e-3);
      const narrow = tip + way * c.t[0], wide = tip + way * c.t[1], end = way > 0 ? 1 : 0;
      if (Math.abs(c.t[0] * c.slope - w.radius) > rim || Math.abs(narrow - w.t[end]) > COAXIAL || way * (wide - w.t[end]) <= 0) continue;
      w.t[end] = wide;
      w.faces = union(w.faces, [c.face]);
    }
  }
}

/** The whole bore of each modelled internal thread: its groove leaves the wall in strips, which are joined here. */
function threadedWalls(walls: readonly Wall[], threads: readonly ThreadInfo[]): { readonly whole: Wall[]; readonly left: Wall[] } {
  const whole: Wall[] = [], used = new Set<Wall>();
  for (const t of threads) {
    if (!t.internal || !t.modeled) continue;
    const about = { point: t.axis_point, axis: t.axis }, on = walls.filter((w) => !used.has(w) && Math.abs(dot(w.axis, t.axis)) >= PARALLEL && offLine(t.axis_point, t.axis, w.point) <= COAXIAL);
    const radius = Math.min(...on.map((w) => w.radius)), strips = on.filter((w) => w.radius - radius <= 1e-6).map((w) => ({ w, run: runOn(about, w) })).sort((a, b) => a.run[0] - b.run[0]);
    // The strips that the thread runs over, and what goes on from them.
    let run: [number, number] | null = null, members: typeof strips = [];
    const close = () => {
      if (!run || run[1] <= t.start || run[0] >= t.end) return;
      whole.push({ point: t.axis_point, axis: t.axis, radius, t: run, opening: null, covered: TAU, piece: false, faces: members.flatMap((m) => m.w.faces) });
      for (const m of members) used.add(m.w);
    };
    for (const s of strips) {
      // A groove as wide as the wall left beside it may keep two strips apart by less than the pitch.
      if (run && s.run[0] <= run[1] + t.pitch) { run = [run[0], Math.max(run[1], s.run[1])]; members.push(s); continue; }
      close();
      [run, members] = [[...s.run], [s]];
    }
    close();
  }
  return { whole, left: walls.filter((w) => !used.has(w)) };
}

/** Every strip of a round wall, for a thread's: also those with no two straight sides. */
function stripOf(f: FaceForm, k: number): Wall | null {
  if (f.kind !== "cylinder") return null;
  const { origin: point, direction: axis } = f.axis!;
  return dot(f.normal, sub(f.at, add(point, axis, along(point, axis, f.at)))) >= 0 ? null : { point, axis, radius: f.radius!, t: [f.domain[1][0], f.domain[1][1]], opening: null, covered: 0, piece: true, faces: [k] };
}

/** The bores of a body: round holes, and slots whose ends are half rounds. */
export function boresOf(faces: RoundFaces, threads: readonly ThreadInfo[] = []): Bore[] {
  const { whole } = threads.some((t) => t.internal && t.modeled) ? threadedWalls(faces.forms.flatMap((f, k) => stripOf(f, k) ?? []), threads) : { whole: [] };
  const taken = new Set(whole.flatMap((w) => w.faces));
  const walls = [...whole, ...faces.forms.flatMap((_, k) => (taken.has(k) ? [] : (wallOf(faces, k) ?? [])))];
  throughCones(walls, faces.cones);
  const used = new Set<Wall>(), out: Bore[] = [];
  const bore = (members: readonly Wall[], over: Partial<Bore> = {}) => {
    for (const w of members) used.add(w);
    const a = members[0]!;
    out.push({ point: a.point, axis: a.axis, d: 2 * a.radius, t: a.t, slot: null, faces: members.reduce<number[]>((all, w) => union(all, w.faces), []), ...over });
  };
  const rest = (k: number) => walls.slice(k + 1).filter((w) => !used.has(w));
  for (const [k, a] of walls.entries()) {
    if (!a.opening || used.has(a)) continue;
    const b = rest(k).find((w) => w.opening && oneCylinder(a, w) && dot(a.opening!, w.opening) <= -0.9);
    if (b) bore([a, b]);
  }
  for (const [k, a] of walls.entries()) {
    if (!a.opening || used.has(a)) continue;
    for (const b of rest(k)) {
      const slot = b.opening && slotOf(a, b);
      if (slot) { bore([a, b], slot); break; }
    }
  }
  const loose = (w: Wall) => w.piece || w.opening !== null;
  for (const [k, a] of walls.entries()) {
    if (!loose(a) || used.has(a)) continue;
    const members = [a, ...rest(k).filter((w) => loose(w) && oneCylinder(a, w))];
    if (members.reduce((sum, w) => sum + w.covered, 0) > Math.PI + KEYWAY_OVER) bore(members);
  }
  for (const w of walls) if (!loose(w) && !used.has(w)) bore([w]);
  return out;
}

/** The way a stack or a hole runs when nothing else says: its largest component negative, so a plate is entered from its top. */
export function canonical(a: Vec3): Vec3 {
  const [x, y, z] = a.map(Math.abs) as [number, number, number], big = x >= y && x >= z ? a[0] : y >= z ? a[1] : a[2];
  return big > 0 ? [-a[0] + 0, -a[1] + 0, -a[2] + 0] : a;
}

/* ------------------------------------------------- one body's holes ------------------------------------------------- */

interface Step { from: number; to: number; readonly d: number }
interface Taper { readonly wideAt: number; readonly narrowAt: number; readonly wide: number; readonly narrow: number; readonly angle: number }
export interface Stage { kind: "cylinder" | "cone"; from: number; to: number; diameter: number; end_diameter?: number; angle_deg?: number }

export interface HoleFound {
  /** The mark of the hole command that drilled it (ReplayState.drilled), when it still has that diameter. */
  readonly drilled?: ThreadInfo;
  /** Where it starts, and the way into the material. */
  readonly center: Vec3;
  readonly axis: Vec3;
  readonly diameter: number;
  readonly depth: number;
  readonly through: boolean;
  readonly counterbore?: { diameter: number; depth: number };
  readonly countersink?: { diameter: number; angle_deg: number };
  readonly stages: Stage[];
  readonly thread?: { designation: string; hand: "right" | "left"; class?: string; modeled: boolean };
  readonly threadDepth?: number;
  readonly deviation: number | null;
  /** A face of its narrowest wall. */
  readonly wall: number;
  /** What two holes of one specification have in common. */
  readonly key: string;
}

/** Millimetres to a nanometre, without a negative zero. */
export const tidy = (x: number): number => Math.round(x * 1e6) / 1e6 + 0;
export const tidy3 = (v: Vec3): [number, number, number] => [tidy(v[0]), tidy(v[1]), tidy(v[2])];
const um = (x: number): number => Math.round(x * 1e3) + 0;
const sameWidth = (a: number, b: number): boolean => Math.abs(a - b) <= Math.min(a, b) * WIDER + 1e-6;

/** The countersink a hole entered at `entry` opens out of: its diameter there and its included angle. `fromRim`: it starts
 *  right at `entry`, not past another step of the hole that its surface, carried on, would reach too. */
function countersinkAt(cones: readonly ConeFace[], entry: Vec3, into: Vec3, radius: number, fromRim: boolean): [number, number] | null {
  for (const c of cones) {
    if (dot(c.axis, into) > -PARALLEL || offLine(entry, into, c.apex) > COAXIAL) continue;
    const tip = along(entry, into, c.apex), wide = tip * c.slope;
    if (tip <= 0 || c.slope <= 1e-6 || wide <= radius * (1 + WIDER)) continue;
    const length = (wide - radius) / c.slope, on = (share: number) => tip - length * share >= c.t[0] - COAXIAL && tip - length * share <= c.t[1] + COAXIAL;
    if (on(0.5) && (!fromRim || on(0.02))) return [wide * 2, c.half * 2];
  }
  return null;
}

/** The bores that share an axis and meet end to end, by index: a counterbore and the hole under it are one hole. */
function coaxialGroups(bores: readonly Bore[]): number[][] {
  const parent = bores.map((_, k) => k);
  const find = (k: number): number => { while (parent[k] !== k) k = parent[k] = parent[parent[k]!]!; return k; };
  for (const [i, a] of bores.entries()) {
    for (let j = i + 1; j < bores.length; j++) {
      const b = bores[j]!;
      if (Math.abs(dot(a.axis, b.axis)) < PARALLEL || offLine(a.point, a.axis, b.point) > COAXIAL) continue;
      const [lo, hi] = runOn(a, b);
      if (lo > a.t[1] + COAXIAL || hi < a.t[0] - COAXIAL) continue;
      const [ri, rj] = [find(i), find(j)];
      parent[Math.max(ri, rj)] = Math.min(ri, rj);
    }
  }
  const groups = new Map<number, number[]>();
  bores.forEach((_, k) => { const r = find(k); (groups.get(r) ?? groups.set(r, []).get(r)!).push(k); });
  return [...groups.values()];
}

interface Run { readonly point: Vec3; readonly axis: Vec3; readonly segments: readonly { lo: number; hi: number; d: number; bore: Bore }[]; readonly lo: number; readonly hi: number; readonly rLo: number; readonly rHi: number; readonly narrowest: Bore }

function profileOf(cones: readonly ConeFace[], entry: Vec3, into: Vec3, runs: readonly (readonly [number, number, number])[]): { steps: Step[]; tapers: Taper[] } {
  const steps: Step[] = [], tapers: Taper[] = [];
  for (const [from, to, d] of [...runs].sort((a, b) => a[0] - b[0] || a[2] - b[2] || a[1] - b[1])) {
    const s = steps.find((x) => Math.abs(x.d - d) <= COAXIAL && from <= x.to + COAXIAL && to >= x.from - COAXIAL);
    if (s) s.to = Math.max(s.to, to);
    else steps.push({ from, to, d });
  }
  for (const s of steps) {
    const end = (at: number, way: Vec3, sign: 1 | -1): number => {
      const sunk = countersinkAt(cones, add(entry, into, at), way, s.d / 2, true);
      if (!sunk) return at;
      const [wide, angle] = sunk, narrowAt = at + (sign * (wide - s.d) * 0.5) / Math.tan((angle * Math.PI) / 360);
      if (!tapers.some((t) => Math.abs(t.wideAt - at) <= COAXIAL && Math.abs(t.narrowAt - narrowAt) <= COAXIAL)) tapers.push({ wideAt: at, narrowAt, wide, narrow: s.d, angle });
      return narrowAt;
    };
    [s.from, s.to] = [end(s.from, into, 1), end(s.to, scale(into, -1), -1)];
  }
  return { steps: steps.filter((s) => s.to - s.from > COAXIAL), tapers };
}

/** Of the world's internal threads, the one that covers most of a hole's axis; `size` only one of that size. */
function threadOn(threads: readonly ThreadInfo[], entry: Vec3, into: Vec3, depth: number, diameter: number): { t: ThreadInfo; runs: [number, number][] } | null {
  const on = threads.flatMap((t) => {
    // A wider drill takes a modelled thread away while its step stays.
    if (!t.internal || (t.modeled && diameter >= t.major_diameter) || Math.abs(dot(t.axis, into)) < PARALLEL || offLine(entry, into, t.axis_point) > COAXIAL) return [];
    const [lo, hi] = runOn({ point: entry, axis: into }, { point: t.axis_point, axis: t.axis, t: [t.start, t.end] }), overlap = Math.min(hi, depth) - Math.max(lo, 0);
    // Of two threads on one axis, a hole's own is the one its wall was drilled for.
    return overlap > 1e-6 ? [{ t, run: [lo, hi] as [number, number], overlap, own: Math.abs(t.drill_diameter - diameter) <= Math.max(1e-3, diameter * WIDER) }] : [];
  });
  const best = on.sort((a, b) => Number(b.own) - Number(a.own) || b.overlap - a.overlap)[0];
  return best ? { t: best.t, runs: on.filter((x) => x.t.major_diameter === best.t.major_diameter && x.t.pitch === best.t.pitch).map((x) => x.run) } : null;
}

/** Which hole command drilled a run: of the marks on its axis, one for its narrowest wall before others, then the one that
 *  starts nearest to it, then the last. */
function markOf(marks: readonly ThreadInfo[], r: Run): ThreadInfo | undefined {
  const on = marks.filter((t) => t.internal && Math.abs(dot(t.axis, r.axis)) >= PARALLEL && offLine(r.point, r.axis, t.axis_point) <= COAXIAL);
  const rank = (t: ThreadInfo) => { const at = along(r.point, r.axis, t.axis_point); return [Number(!sameWidth(t.drill_diameter, r.narrowest.d)), Math.max(0, r.lo - at, at - r.hi)] as const; };
  return on.reduce<ThreadInfo | undefined>((best, t) => { if (!best) return t; const [a, b] = [rank(best), rank(t)]; return b[0] < a[0] || (b[0] === a[0] && b[1] <= a[1] + COAXIAL) ? t : best; }, undefined);
}

/**
 * The holes of one body. `inside`: whether each of some points lies in the material. `drilled`: where the body's plain
 * holes were drilled from (ReplayState.drilled), as `threads` say it of its tapped ones; both where the body stands.
 */
export function holesOf(faces: RoundFaces, threads: readonly ThreadInfo[], drilled: readonly ThreadInfo[], inside: (points: readonly Vec3[]) => boolean[]): HoleFound[] {
  const bores = boresOf(faces, threads).filter((b) => b.slot === null), cones = faces.cones;
  const runs = coaxialGroups(bores).map((members): Run => {
    const first = bores[members[0]!]!;
    const segments = members.map((m) => { const bore = bores[m]!, [lo, hi] = runOn(first, bore); return { lo, hi, d: bore.d, bore }; });
    const lo = Math.min(...segments.map((s) => s.lo)), hi = Math.max(...segments.map((s) => s.hi));
    const at = (v: number, key: "lo" | "hi") => Math.max(...segments.filter((s) => Math.abs(s[key] - v) <= COAXIAL).map((s) => s.d / 2));
    return { point: first.point, axis: first.axis, segments, lo, hi, rLo: at(lo, "lo"), rHi: at(hi, "hi"), narrowest: segments.reduce((a, b) => (b.d < a.d ? b : a)).bore };
  });
  const ends = (r: Run): [Vec3, Vec3, number][] => [[add(r.point, r.axis, r.lo), scale(r.axis, -1), r.rLo], [add(r.point, r.axis, r.hi), r.axis, r.rHi]];
  // An end is closed by a drill's point, or by material just past it, on the axis or beside the wall.
  const probes = runs.flatMap(ends).map(([end, out, r]): Vec3[] | null => {
    const pointed = cones.some((c) => { const tip = along(end, out, c.apex); return Math.abs(dot(c.axis, out)) >= PARALLEL && offLine(end, out, c.apex) <= COAXIAL && tip > 0 && Math.abs(tip * c.slope - r) <= 0.02 * r + 1e-6; });
    const past = add(end, out, Math.min(0.5, Math.max(1e-3, r * 0.05)));
    return pointed ? null : [past, add(past, perpendicular(out), r * 0.98)];
  });
  const all = probes.flatMap((p) => p ?? []), held = all.length ? inside(all) : [];
  let at = 0;
  const closed = probes.map((p) => p === null || p.map(() => held[at++]!).some(Boolean));
  const found: HoleFound[] = [];
  for (const [k, r] of runs.entries()) {
    const [closedLo, closedHi] = [closed[2 * k]!, closed[2 * k + 1]!];
    if (closedLo && closedHi) continue;
    const [lo, hi] = ends(r) as [[Vec3, Vec3, number], [Vec3, Vec3, number]], dmin = r.narrowest.d, through = !closedLo && !closedHi, wall = r.narrowest.faces.find((f) => faces.forms[f]!.kind === "cylinder")!;
    const wider = (d: number) => d > dmin * (1 + WIDER) + 1e-6;
    const dressed = ([end, out, radius]: readonly [Vec3, Vec3, number]) => wider(radius * 2) || countersinkAt(cones, end, scale(out, -1), radius, false) !== null;
    let fromHi = closedLo;
    if (through) {
      const [a, b] = [dressed(lo), dressed(hi)], mark = markOf([...drilled, ...threads], r);
      fromHi = a !== b ? b : dot(mark?.axis ?? canonical(r.axis), r.axis) < 0;
    }
    const [entry, outward, entryR] = fromHi ? hi : lo, into = scale(outward, -1), depth = r.hi - r.lo;
    const run = (s: Run["segments"][number]): [number, number] => (fromHi ? [r.hi - s.hi, r.hi - s.lo] : [s.lo - r.lo, s.hi - r.lo]);
    const wide = r.segments.filter((s) => wider(s.d)), bored = wide.filter((s) => Math.abs(run(s)[0]) <= COAXIAL).sort((a, b) => b.d - a.d)[0];
    const floors = wide.map((s) => run(s)[1]).sort((a, b) => a - b);
    const sunk = countersinkAt(cones, entry, into, entryR, false) ?? floors.reduce<[number, number] | null>((f, x) => f ?? countersinkAt(cones, add(entry, into, x), into, dmin / 2, true), null);
    const counterbore = bored && { diameter: tidy(bored.d), depth: tidy(run(bored)[1]) }, countersink = sunk ? { diameter: tidy(sunk[0]), angle_deg: tidy(sunk[1]) } : undefined;
    const { steps, tapers } = profileOf(cones, entry, into, r.segments.map((s) => [...run(s), s.d] as const));
    const [head, tail] = steps, [only] = tapers;
    const walls = steps.length === 0 || (steps.length === 1 && sameWidth(head!.d, dmin)) || (steps.length === 2 && !!counterbore && Math.abs(head!.from) <= COAXIAL && Math.abs(head!.to - counterbore.depth) <= COAXIAL && sameWidth(head!.d, counterbore.diameter) && sameWidth(tail!.d, dmin));
    const told = walls && (tapers.length === 0 || (tapers.length === 1 && !!countersink && Math.abs(only!.wide - countersink.diameter) <= COAXIAL && Math.abs(only!.angle - countersink.angle_deg) <= 1e-3));
    const stages = told ? [] : [
      ...steps.map((s): Stage => ({ kind: "cylinder", from: tidy(s.from), to: tidy(s.to), diameter: tidy(s.d) })),
      ...tapers.map((t): Stage => { const ends = [[t.wideAt, t.wide], [t.narrowAt, t.narrow]].sort((a, b) => a[0]! - b[0]!) as [[number, number], [number, number]]; return { kind: "cone", from: tidy(ends[0][0]), to: tidy(ends[1][0]), diameter: tidy(ends[0][1]), end_diameter: tidy(ends[1][1]), angle_deg: tidy(t.angle) }; }),
    ].sort((a, b) => a.from - b.from || a.to - b.to);
    const on = threadOn(threads, entry, into, depth, dmin), thread = on && { designation: on.t.designation, hand: on.t.hand, ...(on.t.class === undefined ? {} : { class: on.t.class }), modeled: on.t.modeled ?? false };
    let threadDepth: number | undefined;
    if (on) {
      const covered = on.runs.flatMap(([a, b]) => steps.filter((s) => sameWidth(s.d, dmin)).map((s) => [Math.max(a, s.from), Math.min(b, s.to)] as const)).filter(([a, b]) => b > a).sort((a, b) => a[0] - b[0]);
      let reached = 0, total = 0;
      for (const [a, b] of covered) [total, reached] = [total + Math.max(0, b - Math.max(a, reached)), Math.max(reached, b)];
      if (covered.length) threadDepth = tidy(total);
    }
    const own = markOf(drilled, r);
    const mine = new Set(r.segments.flatMap((s) => s.bore.faces));
    for (const c of cones) if (Math.abs(dot(c.axis, into)) >= PARALLEL && offLine(entry, into, c.apex) <= COAXIAL && Math.abs(along(entry, into, c.apex) + Math.sign(dot(c.axis, into)) * c.t[1]) <= COAXIAL) mine.add(c.face);
    const deviation = hostDeviation(faces, mine, entry, into, Math.max(entryR, (countersink?.diameter ?? 0) / 2, (counterbore?.diameter ?? 0) / 2));
    const hole = { center: tidy3(entry), axis: tidy3(into), diameter: tidy(dmin), depth: tidy(depth), through, ...(counterbore ? { counterbore } : {}), ...(countersink ? { countersink } : {}), stages, ...(thread ? { thread } : {}), ...(threadDepth === undefined ? {} : { threadDepth }), deviation: deviation === null ? null : Math.round(deviation * 1e4) / 1e4 + 0, wall, ...(own && Math.abs(own.drill_diameter - dmin) <= COAXIAL ? { drilled: own } : {}) };
    const profile = [...steps.map((s) => [0, um(s.from), um(s.to), um(s.d), 0]), ...tapers.map((t) => [1, um(t.wideAt), um(t.narrowAt), um(t.wide), um(t.angle)])].map(String).sort();
    found.push({ ...hole, key: JSON.stringify([um(hole.diameter), um(hole.depth), through, thread && [thread.designation, thread.hand, thread.class], threadDepth === undefined ? null : um(threadDepth), counterbore && [um(counterbore.diameter), um(counterbore.depth)], countersink && [um(countersink.diameter), um(countersink.angle_deg)], profile]) });
  }
  return found.sort((a, b) => a.center[0] - b.center[0] || a.center[1] - b.center[1] || a.center[2] - b.center[2]);
}

/** The angle between a hole and the inward normal of the flat face it starts on: one that borders the hole's own faces `mine`
 *  at its entry, else the nearest that looks back at it with a border close by (a rounded rim). Null for a curved face. */
function hostDeviation(faces: RoundFaces, mine: ReadonlySet<number>, entry: Vec3, into: Vec3, radius: number): number | null {
  const reach = radius * 1.001 + 1e-6, near = new Map<number, number>();
  for (const e of faces.edges) {
    const touches = e.faces.some((f) => mine.has(f)), d = Math.min(...[e.start, e.mid, e.end].map((p) => len3(sub(p, entry))));
    for (const f of e.faces) {
      const form = faces.forms[f]!;
      if (form.kind !== "plane" || dot(into, form.normal) >= -1e-9 || Math.abs(along(form.at, form.normal, entry)) > reach) continue;
      if (!touches && d > reach * 2) continue;
      near.set(f, Math.min(near.get(f) ?? Infinity, touches ? 0 : d));
    }
  }
  const best = [...near].sort((a, b) => a[1] - b[1] || Math.abs(along(faces.forms[a[0]]!.at, faces.forms[a[0]]!.normal, entry)) - Math.abs(along(faces.forms[b[0]]!.at, faces.forms[b[0]]!.normal, entry)))[0];
  if (!best) return null;
  const inward = scale(faces.forms[best[0]]!.normal, -1);
  return (Math.atan2(len3(cross(into, inward)), dot(into, inward)) * 180) / Math.PI;
}

/* ------------------------------------------- holes that line up through bodies ------------------------------------------- */

export interface StackOptions { readonly touching: number; readonly axisTolerance: number; readonly slots: boolean; readonly diameters: readonly (readonly [number, number])[] }
export interface Layer { body: number; d: number; t: [number, number]; slot: Slot | null }
export interface Stack { readonly axis: Vec3; readonly start: Vec3; readonly end: Vec3; readonly grip: number; readonly layers: Layer[] }
export interface Lone { readonly body: number; readonly at: Vec3; readonly axis: Vec3; readonly d: number; readonly depth: number; readonly slot: Slot | null }
/** The most comparisons one answer makes (upstream's MAX_CROSSES). */
const MAX_CROSSES = 4_000_000;

const half = (b: Bore): number => Math.max(0, (b.slot!.length - b.d) / 2);
const flat = (v: Vec3, axis: Vec3): Vec3 => sub(v, scale(axis, dot(v, axis)));

/** How far two round bores' lines lie apart over the stretch they reach. */
function apart(a: Bore, b: Bore): number {
  const at = (s: number) => offLine(b.point, b.axis, add(a.point, a.axis, s));
  return Math.max(...a.t.map(at), ...runOn(a, b).map(at));
}

/** Whether a slot lies along the line of the round hole `b`: parallel, and no further than `tol` from its centre line. */
function takesSlot(s: Bore, b: Bore, tol: number): boolean {
  if (Math.abs(dot(s.axis, b.axis)) <= PARALLEL_BORES) return false;
  const axis = canonical(b.axis), w = flat(sub(s.point, b.point), axis), l = Math.max(-half(s), Math.min(half(s), dot(w, s.slot!.along)));
  return len3(sub(w, scale(s.slot!.along, l))) <= tol;
}

function sameSlotLine(a: Bore, b: Bore, tol: number): boolean {
  if (Math.abs(dot(a.axis, b.axis)) <= PARALLEL_BORES || Math.abs(dot(a.slot!.along, b.slot!.along)) < 1 - 1e-4) return false;
  const w = flat(sub(b.point, a.point), a.axis), l = dot(w, a.slot!.along);
  return len3(sub(w, scale(a.slot!.along, l))) <= tol && Math.abs(l) <= half(a) + half(b) + tol;
}

/** Holes that line up through two or more touching bodies, and the holes in no such stack; null when there are too many
 *  nearly coaxial holes for one answer. */
export function stacksOf(bodies: readonly (readonly Bore[])[], o: StackOptions): { readonly stacks: Stack[]; readonly lone: Lone[] } | null {
  const wanted = (b: Bore) => (o.slots || !b.slot) && (!o.diameters.length || o.diameters.some(([lo, hi]) => b.d >= lo - 1e-9 && b.d <= hi + 1e-9));
  const refs = bodies.flatMap((bores, body) => bores.filter(wanted).map((bore) => ({ body, bore })));
  const parent = refs.map((_, k) => k), find = (k: number): number => { while (parent[k] !== k) k = parent[k] = parent[parent[k]!]!; return k; };
  const join = (i: number, j: number) => { const [a, b] = [find(i), find(j)]; parent[Math.max(a, b)] = Math.min(a, b); };
  const groups = (ids: readonly number[]) => { const g = new Map<number, number[]>(); for (const i of ids) { const r = find(i); (g.get(r) ?? g.set(r, []).get(r)!).push(i); } return [...g].sort((a, b) => a[0] - b[0]).map((x) => x[1]); };
  const rounds = refs.flatMap((r, k) => (r.bore.slot ? [] : [k])), slots = refs.flatMap((r, k) => (r.bore.slot ? [k] : []));
  // Lines within the tolerance have their feet (their nearest points to the origin) in one cell or its neighbour.
  const cell = Math.max(o.axisTolerance, 1e-9), cells = new Map<string, number[]>(), feet = new Map<number, [number, number, number]>();
  for (const r of rounds) {
    const { point, axis } = refs[r]!.bore, f = flat(point, axis).map((x) => Math.floor(x / cell)) as [number, number, number];
    feet.set(r, f);
    (cells.get(f.join()) ?? cells.set(f.join(), []).get(f.join())!).push(r);
  }
  let crosses = 0;
  for (const i of rounds) {
    const [x, y, z] = feet.get(i)!;
    for (let d = 0; d < 27; d++) {
      for (const j of cells.get([x + (d % 3) - 1, y + (Math.floor(d / 3) % 3) - 1, z + Math.floor(d / 9) - 1].join()) ?? []) {
        if (i >= j) continue;
        if (++crosses > MAX_CROSSES) return null;
        const a = refs[i]!.bore, b = refs[j]!.bore;
        if (Math.abs(dot(a.axis, b.axis)) > PARALLEL_BORES && apart(a, b) <= o.axisTolerance) join(i, j);
      }
    }
  }
  const threaded = new Set<number>(), lines: { point: Vec3; axis: Vec3; members: number[] }[] = [];
  for (const members of groups(rounds)) {
    const first = refs[members[0]!]!.bore, line = { point: first.point, axis: canonical(first.axis) };
    crosses += slots.length * members.length;
    if (crosses > MAX_CROSSES) return null;
    // A slot joins the line of a round hole that runs through it, when its stretch touches a member's or a slot's that joins.
    const stretch = (k: number) => runOn(line, refs[k]!.bore);
    const pieces = [...members.map((k) => ({ t: stretch(k), k, slot: false })), ...slots.filter((s) => members.some((k) => takesSlot(refs[s]!.bore, refs[k]!.bore, o.axisTolerance))).map((s) => ({ t: stretch(s), k: s, slot: true }))].sort((a, b) => a.t[0] - b.t[0] || a.t[1] - b.t[1]);
    for (const run of cut(pieces, (p) => p.t, o.touching)) {
      const round = run.filter((p) => !p.slot).map((p) => p.k);
      if (!round.length) continue;
      // Holes that only line up by way of one elsewhere on the line, outside this run, do not line up here.
      for (const k of round) parent[k] = k;
      crosses += (round.length * (round.length - 1)) / 2;
      if (crosses > MAX_CROSSES) return null;
      for (const [n, i] of round.entries()) for (const j of round.slice(n + 1)) if (find(i) !== find(j) && apart(refs[i]!.bore, refs[j]!.bore) <= o.axisTolerance) join(i, j);
      const together = groups(round), own = together.map((ks): typeof lines[number] => (together.length === 1 ? { ...line, members: [...ks] } : { point: refs[ks[0]!]!.bore.point, axis: canonical(refs[ks[0]!]!.bore.axis), members: [...ks] }));
      for (const { k, slot } of run) {
        if (!slot) continue;
        // With every line of this run that it lies along; with none, it is free for another.
        for (const [n, ks] of together.entries()) if (ks.some((j) => takesSlot(refs[k]!.bore, refs[j]!.bore, o.axisTolerance))) threaded.add(k), own[n]!.members.push(k);
      }
      lines.push(...own);
    }
  }
  const free = slots.filter((s) => !threaded.has(s));
  crosses += (free.length * (free.length - 1)) / 2;
  if (crosses > MAX_CROSSES) return null;
  for (const [k, i] of free.entries()) for (const j of free.slice(k + 1)) if (sameSlotLine(refs[i]!.bore, refs[j]!.bore, o.axisTolerance)) join(i, j);
  for (const members of groups(free)) {
    // A chain of slots may run past the end of where it began: it is cut into runs that share a middle.
    const first = refs[members[0]!]!.bore, way = first.slot!.along;
    const spans = members.map((i) => { const b = refs[i]!.bore; return { c: dot(sub(b.point, first.point), way), h: half(b), i }; }).sort((a, b) => a.c - b.c || a.i - b.i);
    let run: number[] = [], lo = -Infinity, hi = Infinity;
    const close = () => { if (run.length) lines.push({ point: add(first.point, way, lo / 2 + hi / 2), axis: canonical(first.axis), members: run }); };
    for (const { c, h, i } of spans) {
      if (Math.max(lo, c - h) > Math.min(hi, c + h) && run.length) { close(); [run, lo, hi] = [[], -Infinity, Infinity]; }
      run.push(i);
      [lo, hi] = [Math.max(lo, c - h), Math.min(hi, c + h)];
    }
    close();
  }
  const stacked = new Set<number>(), stacks: Stack[] = [];
  for (const line of lines) {
    const pieces = line.members.map((m) => ({ m, t: runOn(line, refs[m]!.bore) })).sort((a, b) => a.t[0] - b.t[0] || a.t[1] - b.t[1]);
    for (const run of cut(pieces, (p) => p.t, o.touching)) {
      const layers: Layer[] = [];
      for (const { m, t } of run) {
        const { body, bore } = refs[m]!, last = layers.at(-1);
        if (last?.body !== body) { layers.push({ body, d: bore.d, t: [...t], slot: bore.slot }); continue; }
        last.t = [Math.min(last.t[0], t[0]), Math.max(last.t[1], t[1])];
        if (bore.d < last.d) [last.d, last.slot] = [bore.d, bore.slot];
      }
      if (new Set(layers.map((l) => l.body)).size < 2) continue;
      for (const p of run) stacked.add(p.m);
      const from = Math.min(...layers.map((l) => l.t[0])), to = Math.max(...layers.map((l) => l.t[1]));
      for (const l of layers) l.t = [l.t[0] - from, l.t[1] - from];
      stacks.push({ axis: line.axis, start: add(line.point, line.axis, from), end: add(line.point, line.axis, to), grip: to - from, layers });
    }
  }
  stacks.sort((a, b) => a.start[0] - b.start[0] || a.start[1] - b.start[1] || a.start[2] - b.start[2]);
  const lone = refs.flatMap(({ body, bore }, k): Lone[] => {
    if (stacked.has(k)) return [];
    const axis = canonical(bore.axis), t = runOn({ point: bore.point, axis }, bore);
    return [{ body, at: add(bore.point, axis, t[0]), axis, d: bore.d, depth: t[1] - t[0], slot: bore.slot }];
  });
  return { stacks, lone };
}

/** `pieces`, in order of where they begin, cut into runs whose stretches lie within `touching` of each other. */
function cut<T>(pieces: readonly T[], stretch: (p: T) => readonly [number, number], touching: number): T[][] {
  const runs: T[][] = [];
  let reach = -Infinity;
  for (const p of pieces) {
    const [from, to] = stretch(p);
    if (runs.length && from <= reach + touching) { runs.at(-1)!.push(p); reach = Math.max(reach, to); }
    else { runs.push([p]); reach = to; }
  }
  return runs;
}
