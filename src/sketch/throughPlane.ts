// Where a curve goes through a plane: every crossing in the order the curve runs, exactly, and which of them is the one
// chosen earlier once the curve has changed. sketch.constraint.pierce holds a point there; solidcraft's pierced_curve
// (crates/doc/src/project.rs at ca999a7d371d45aae4e5380d6d927442a1d949fd, MIT OR Apache-2.0, taken under MIT; see NOTICE
// and ATTRIBUTION.md) takes the first crossing of a polyline each time.
//
// A curve is a run of (rational) Bézier pieces. The height of such a piece above a plane is a Bézier polynomial too, whose
// coefficients bound it, so no crossing is missed between samples. Only square roots are taken, so that every engine works
// out the same digits: the crossings are kept in the log.

import type { Frame, Vec2, Vec3 } from "../kernel/types.js";
import { add, cross, dot, len3, scale, sub, unit3 } from "../geom/vec3.js";
import { heightAbove, toLocal } from "../geom/frame.js";

/** One Bézier piece in space; with weights, a rational one. */
export interface CoursePiece {
  readonly points: readonly Vec3[];
  readonly weights?: readonly number[];
}

/** A curve to cross: its pieces in order, whether it closes, and the ids of the points it runs through, where it has any. */
export interface Course {
  readonly pieces: readonly CoursePiece[];
  readonly closed: boolean;
  readonly through: readonly string[];
}

/** A crossing: where it is in the plane, how far along the curve (pieces, as a part of them all), and which way the curve
 *  goes there: 1 to the side the plane's normal points to, -1 to the other, 0 where it only touches. */
export interface Through {
  readonly at: Vec2;
  readonly along: number;
  readonly way: 1 | 0 | -1;
}

/** What a crossing chosen earlier is known again by: all of them as they were, and which one it was. */
export interface ThroughRecord {
  readonly index: number;
  readonly all: readonly Through[];
  readonly through: readonly string[];
}

/** Whether a recorded value has that shape. */
export function isThroughRecord(v: unknown): v is ThroughRecord {
  if (v === null || typeof v !== "object") return false;
  const { index, all, through } = v as Partial<Record<keyof ThroughRecord, unknown>>;
  return Array.isArray(all) && Number.isInteger(index) && (index as number) >= 0 && (index as number) < all.length && all.length <= MAX_THROUGH
    && all.every((x: Partial<Through> | null) => x !== null && typeof x === "object" && Array.isArray(x.at) && x.at.length === 2 && x.at.every((n) => Number.isFinite(n))
      && Number.isFinite(x.along) && (x.way === 1 || x.way === 0 || x.way === -1))
    && Array.isArray(through) && through.every((x) => typeof x === "string");
}

/** Most crossings of one curve. */
export const MAX_THROUGH = 256;
/** Nearer to the plane than this counts as on it, and nearer to each other as one place, in mm. */
const ON = 1e-7;
/** How near a crossing is to where it was to count as in the same place, in mm. */
const SAME_PLACE = 1e-6;

/** A straight piece. */
export const straight = (a: Vec3, b: Vec3): CoursePiece => ({ points: [a, b] });

/** The arc about `normal` from `a` counter-clockwise to `b` in quarters and a rest; with `b` left out, the whole circle. */
export function roundPieces(center: Vec3, normal: Vec3, a: Vec3, b?: Vec3): CoursePiece[] {
  const arm = sub(a, center), r = len3(arm), n = unit3(normal);
  const x = scale(arm, 1 / r), y = cross(n, x);
  const at = (c: number, s: number): Vec3 => add(center, add(scale(x, r * c), scale(y, r * s)));
  const quarter = (c: number, s: number): CoursePiece => ({ points: [at(c, s), at(c - s, s + c), at(-s, c)], weights: [1, Math.SQRT1_2, 1] });
  const turns: [number, number][] = [[1, 0], [0, 1], [-1, 0], [0, -1]];
  if (!b) return turns.map(([c, s]) => quarter(c, s));
  const to = sub(b, center), l = len3(to);
  const c = dot(to, x) / l, s = dot(to, y) / l, out: CoursePiece[] = [];
  for (const [tc, ts] of turns) {
    // What is left to go, seen from the start of this quarter.
    const rc = c * tc + s * ts, rs = s * tc - c * ts;
    const last = out.length === 3 || (rs > 1e-12 && rc >= 0);
    if (!last) {
      out.push(quarter(tc, ts));
      continue;
    }
    if (rs <= 1e-12 && rc > 0) break;
    // Half of it: the apex is where the ends' tangents meet.
    const half = Math.sqrt((1 + rc) / 2), tan = rs / (1 + rc);
    out.push({ points: [at(tc, ts), at(tc - ts * tan, ts + tc * tan), b], weights: [1, half, 1] });
    break;
  }
  return out;
}

function pointOf(p: CoursePiece, t: number): Vec3 {
  let v = p.points.map((q, i): [number, number, number, number] => { const w = p.weights?.[i] ?? 1; return [q[0] * w, q[1] * w, q[2] * w, w]; });
  while (v.length > 1) v = v.slice(1).map((b, i) => { const a = v[i]!; return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, a[3] + (b[3] - a[3]) * t]; });
  const [x, y, z, w] = v[0]!;
  return [x / w, y / w, z / w];
}

/** The parts of a Bézier polynomial before and after `t`. */
function split(c: readonly number[], t: number): [number[], number[]] {
  const left = [c[0]!], right = [c[c.length - 1]!];
  let v = [...c];
  while (v.length > 1) {
    v = v.slice(1).map((b, i) => v[i]! + (b - v[i]!) * t);
    left.push(v[0]!), right.unshift(v[v.length - 1]!);
  }
  return [left, right];
}

/** Where the polynomial with these coefficients is 0, from 0 to 1, each place once. */
function zeros(c: readonly number[], lo = 0, hi = 1, depth = 0): number[] {
  const sides = c.filter((h) => Math.abs(h) > 1e-13).map((h) => h > 0);
  const turns = sides.filter((s, i) => i > 0 && s !== sides[i - 1]).length;
  const ends = [Math.abs(c[0]!) <= 1e-13 ? lo : null, Math.abs(c[c.length - 1]!) <= 1e-13 ? hi : null].filter((t): t is number => t !== null);
  if (!turns) return ends;
  if (turns === 1 && !ends.length) {
    // One crossing: halved down to the last digit.
    let a = 0, b = 1;
    const up = c[c.length - 1]! > 0;
    for (let i = 0; i < 60 && b - a > 1e-17; i++) {
      const mid = (a + b) / 2;
      if (split(c, mid)[0].at(-1)! > 0 === up) b = mid;
      else a = mid;
    }
    return [lo + ((a + b) / 2) * (hi - lo)];
  }
  // A place where it touches 0 without going through never comes down to one turn: it is as small as it is near.
  if (depth >= 40 || (turns > 1 && c.every((h) => Math.abs(h) <= 1e-12))) return [(lo + hi) / 2];
  const mid = (lo + hi) / 2, [a, b] = split(c, 0.5);
  return [...zeros(a, lo, mid, depth + 1), ...zeros(b, mid, hi, depth + 1)];
}

/** Where the polynomial, which has no zero, comes within ON of the plane: a curve that touches it and misses by rounding. */
function nearly(c: readonly number[]): number[] {
  const n = c.length - 1;
  if (n < 2) return [];
  const best = zeros(c.slice(1).map((h, i) => n * (h - c[i]!))).map((t) => ({ t, h: Math.abs(split(c, t)[0].at(-1)!) })).sort((x, y) => x.h - y.h)[0];
  return best && best.h <= ON ? [best.t] : [];
}

/** Every place where the curve goes through the plane of `f` or touches it, in the order it runs. Throws where a piece of it
 *  lies in the plane, which has no one place. */
export function throughPlane(c: Course, f: Frame): Through[] {
  const count = c.pieces.length, found: { at: Vec2; p: Vec3; along: number }[] = [];
  const heights = c.pieces.map((p) => p.points.map((q, i) => heightAbove(f, q) * (p.weights?.[i] ?? 1)));
  c.pieces.forEach((p, i) => {
    const h = heights[i]!;
    if (h.every((v) => Math.abs(v) <= ON)) throw new RangeError("the curve lies in the sketch's plane, or a part of it does, so it crosses it at no one place: project it instead (sketch.project)");
    const places = zeros(h);
    // With the ends that lie on the plane but for rounding.
    const all = [...(places.length ? places : nearly(h)), ...(Math.abs(h[0]!) <= ON ? [0] : []), ...(Math.abs(h[h.length - 1]!) <= ON ? [1] : [])].sort((a, b) => a - b);
    for (const t of all) {
      const at = pointOf(p, t);
      found.push({ at: toLocal(f, at), p: at, along: (i + t) / count });
    }
  });
  const together = (a: { p: Vec3 }, b: { p: Vec3 }) => len3(sub(a.p, b.p)) <= 2 * ON;
  const step = 1 / count, own: typeof found = [];
  // Two pieces share the point where they join, and a touching place may come twice.
  for (const x of found) if (!own.length || !(together(own[own.length - 1]!, x) && x.along - own[own.length - 1]!.along < step)) own.push(x);
  if (c.closed && own.length > 1 && together(own[0]!, own[own.length - 1]!) && own[0]!.along + 1 - own[own.length - 1]!.along < step) own.pop();
  const height = (along: number): number => {
    const s = Math.min(Math.max(along, 0), 1) * count, i = Math.min(Math.floor(s), count - 1);
    return split(heights[i]!, s - i)[0].at(-1)!;
  };
  // A curve that touches the plane and goes through it by rounding has crossed it at no two places.
  for (let i = 0; i + 1 < own.length; ) {
    const a = own[i]!, b = own[i + 1]!, along = (a.along + b.along) / 2, piece = Math.min(Math.floor(along * count), count - 1);
    if (b.along - a.along >= step || Math.abs(height(along)) > ON) {
      i++;
      continue;
    }
    const p = pointOf(c.pieces[piece]!, along * count - piece);
    own.splice(i, 2, { at: toLocal(f, p), p, along });
  }
  if (own.length > MAX_THROUGH) throw new RangeError(`the curve crosses the sketch's plane ${own.length} times, more than the ${MAX_THROUGH} that can be told apart`);
  const sideAfter = own.map((x, i) => {
    const next = own[i + 1]?.along ?? (c.closed ? own[0]!.along + 1 : 1), mid = (x.along + next) / 2;
    return Math.sign(x.along >= 1 - 1e-12 && !c.closed ? 0 : height(mid > 1 ? mid - 1 : mid));
  });
  const first = own[0]?.along ?? 0, before = c.closed ? sideAfter[own.length - 1]! : first <= 1e-12 ? 0 : Math.sign(height(first / 2));
  return own.map((x, i) => ({ at: x.at, along: x.along, way: Math.sign(sideAfter[i]! - (i ? sideAfter[i - 1]! : before)) as 1 | 0 | -1 }));
}

const apart = (a: Vec2, b: Vec2): number => Math.sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2);

/** Whether the curve runs the other way through its points than it did. */
function turned(was: readonly string[], now: readonly string[], closed: boolean): boolean {
  const at = was.map((id) => now.indexOf(id)).filter((i) => i >= 0);
  if (!closed) return at.length > 1 && at[1]! < at[0]!;
  // Round a closed curve, which has no first point, three of them tell.
  const [a, b, c] = at;
  return a !== undefined && b !== undefined && c !== undefined && (b - a) * (c - b) * (a - c) > 0;
}

/** The record of a curve as it is when it runs the other way. */
function backwards(was: ThroughRecord): ThroughRecord {
  const n = was.all.length;
  return { index: n - 1 - was.index, all: was.all.map((x) => ({ at: x.at, along: 1 - x.along, way: -x.way as 1 | 0 | -1 })).reverse(), through: [...was.through].reverse() };
}

const numbered = (all: readonly Through[]): string => all.slice(0, 8).map((x, i) => `${i + 1} at [${x.at.map((v) => Number(v.toFixed(3))).join(", ")}]`).join(", ") + (all.length > 8 ? ` and ${all.length - 8} more` : "");

/**
 * Which of the crossings `now` is the one that was chosen: the same in number along the curve, also when the curve runs the
 * other way or a closed one starts elsewhere; with more or fewer of them than there were, only one that is still where it
 * was. As many as before can be others too, one lost at one end and one come at the other: unless all moved together, the
 * ones that stayed say how the numbers go. Throws where none can be told to be it, naming what there is to choose from.
 */
export function sameThrough(was: ThroughRecord, c: Course, now: readonly Through[]): number {
  const n = now.length, choose = "choose again with `crossing` or `near`";
  if (!n) throw new RangeError("the curve no longer crosses this sketch's plane");
  const placed = (r: ThroughRecord) => r.all.every((x, i) => apart(x.at, now[i]!.at) <= SAME_PLACE);
  let r = was;
  if (turned(was.through, c.through, c.closed)) r = backwards(was);
  else if (n === was.all.length && n > 1 && !placed(was) && placed(backwards(was))) r = backwards(was);
  const there = now.flatMap((x, i) => (apart(x.at, r.all[r.index]!.at) <= SAME_PLACE ? [i] : []));
  if (n !== r.all.length) {
    if (there.length === 1) return there[0]!;
    throw new RangeError(`the curve crosses this sketch's plane ${n === 1 ? "once" : `${n} times`} now and did ${r.all.length === 1 ? "once" : `${r.all.length} times`} when the crossing was chosen, and none is where that was: ${choose} (${numbered(now)})`);
  }
  if (n === 1 || placed(r)) return r.index;
  const by: Vec2 = [now[0]!.at[0] - r.all[0]!.at[0], now[0]!.at[1] - r.all[0]!.at[1]];
  if (!r.all.every((x, i) => apart([x.at[0] + by[0], x.at[1] + by[1]], now[i]!.at) <= SAME_PLACE)) {
    const chosen = there.filter((i) => now[i]!.way === r.all[r.index]!.way);
    if (chosen.length === 1) return chosen[0]!;
    const shifts = new Set(r.all.flatMap((x, i) => {
      const stays = now.flatMap((y, j) => (y.way === x.way && apart(x.at, y.at) <= SAME_PLACE ? [j] : []));
      return stays.length === 1 ? [c.closed ? (stays[0]! - i + n) % n : stays[0]! - i] : [];
    }));
    const [shift] = shifts, to = r.index + (shift ?? 0), at = c.closed ? to % n : to;
    if (shifts.size > 1 || (shift && now[at]?.way !== r.all[r.index]!.way)) throw new RangeError(`the crossing that was chosen is not where it was, and others of the curve's crossings of this sketch's plane came or went: ${choose} (${numbered(now)})`);
    if (shift) return at;
  }
  if (!c.closed) {
    if (now[r.index]!.way === r.all[r.index]!.way) return r.index;
    // Drawn the other way and moved, or mirrored: nothing tells which, but the middle one is the same either way.
    const b = backwards(r);
    if (b.index === r.index && b.all.every((x, i) => x.way === now[i]!.way)) return r.index;
    throw new RangeError(`the curve goes the other way through this sketch's plane at its crossing ${r.index + 1} than when that was chosen: ${choose} (${numbered(now)})`);
  }
  // A closed curve may start between two others of its crossings now: they are matched by where they lie round it, each to
  // one that goes the same way through the plane.
  const round = (a: number, b: number) => { const d = Math.abs(a - b) % 1; return Math.min(d, 1 - d); };
  const shifts = now.map((_, s) => s)
    .filter((s) => r.all.every((x, i) => x.way === now[(i + s) % n]!.way))
    .map((s) => ({ s, off: r.all.reduce((sum, x, i) => sum + round(x.along, now[(i + s) % n]!.along), 0) }))
    .sort((a, b) => a.off - b.off);
  if (!shifts.length || (shifts[1] && shifts[1].off - shifts[0]!.off < 1e-9)) throw new RangeError(`the crossing that was chosen can't be told from the others any more: ${choose} (${numbered(now)})`);
  return (r.index + shifts[0]!.s) % n;
}

/** The crossing that `crossing` (counted from 1 along the curve) or `near` (a place in the plane) names; with neither, the
 *  only one there is. Throws, naming them all, where that leaves a choice. */
export function chosenThrough(all: readonly Through[], crossing: number | undefined, near: Vec2 | undefined): number {
  if (!all.length) throw new RangeError("the curve does not cross this sketch's plane");
  if (crossing !== undefined) {
    if (crossing < 1 || crossing > all.length) throw new RangeError(`the curve crosses this sketch's plane ${all.length === 1 ? "once" : `${all.length} times`}, so there is no crossing ${crossing}: ${numbered(all)}`);
    return crossing - 1;
  }
  if (near) {
    const by = all.map((x, i) => ({ i, d: apart(x.at, near) })).sort((a, b) => a.d - b.d);
    if (by[1] && by[1].d - by[0]!.d <= SAME_PLACE) throw new RangeError(`two crossings are as near to [${near.join(", ")}]: take one by its number with \`crossing\` (${numbered(all)})`);
    return by[0]!.i;
  }
  if (all.length > 1) throw new RangeError(`the curve crosses this sketch's plane ${all.length} times: choose one with \`crossing\` or \`near\` (${numbered(all)})`);
  return 0;
}
