// Loose ends of a sketch's profile curves, for the sketch to show where a profile can fail (upstream
// crates/sketch/src/ends.rs at 578451de). Profiles are read from the geometry: ends that lie together close a loop
// whether or not a constraint ties them (profiles.ts). Two kinds of end are worth showing:
// - an **open end** touches no other profile curve, so no profile runs through it;
// - an **untied end** touches another profile curve only by position: the loop closes now, but nothing keeps it closed
//   when a dimension changes or a point is dragged.
// An end is tied when it is shared with another curve's end, joined to one by coincident constraints, or held on a curve
// (point on curve, midpoint).

import type { Vec2 } from "../kernel/types.js";
import { arcAngles, coincidentGroups, endsOf, dist, type SketchCurve, type SketchModel, type SketchPoint } from "./model.js";
import { joinEnds, TANGENT_JOIN_TOL } from "./profile-joins.js";
import { curveEnds, MAX_PIECES, profileVertices } from "./profiles.js";
import { ellipseCurve, nearestOnEllipse } from "./ellipse.js";
import { nearestOnSpline, splineCurve } from "./spline.js";

/** How close (mm) an end has to be to another curve to touch it: the distance at which profile finding cuts curves.
 *  Ends farther apart touch only where profile finding joins them into one corner (profile-joins.ts: up to 1e-4 mm as
 *  each other's unique nearest end, up to 1e-3 mm on each other's curves), so the markers say what the profile does.
 *  Upstream's ends.rs uses END_TOL alone. */
export const END_TOL = 1e-5;

/** Ends looked at, at most: a larger sketch reports nothing rather than taking long. */
export const MAX_ENDS = 100_000;

/** What an untied end touches: another curve's end (a point id), or another curve between its ends. */
export type EndTouch = { readonly point: string } | { readonly curve: string };

/** An end that touches another curve without being tied to it. */
export interface UntiedEnd {
  readonly point: string;
  /** The curve it is an end of. */
  readonly curve: string;
  readonly touches: EndTouch;
}

export interface EndReport {
  /** Ends that touch no other profile curve, with their curves. */
  readonly open: readonly { readonly point: string; readonly curve: string }[];
  readonly untied: readonly UntiedEnd[];
}

const TAU = 2 * Math.PI;

/** A sketch's points by id, built once per points list: the checks below look points up many times per end, and
 *  model.ts's pointById scans the list (a sketch of 10,000 lines took seconds on the UI thread). Keyed on the list, so a
 *  model given a new one (an edit's immutable update) is looked up afresh; the size check catches points pushed onto it. */
const byId = new WeakMap<readonly SketchPoint[], Map<string, SketchPoint>>();
function pointById(m: SketchModel, id: string): SketchPoint {
  let map = byId.get(m.points);
  if (!map || map.size !== m.points.length) byId.set(m.points, (map = new Map(m.points.map((p) => [p.id, p]))));
  const p = map.get(id);
  if (!p) throw new RangeError(`no sketch point ${id}`);
  return p;
}

/** The distance from `p` to a curve between its ends. */
export function curveDistance(m: SketchModel, c: SketchCurve, p: Vec2): number {
  if (c.type === "line") {
    const a = pointById(m, c.start).pos, b = pointById(m, c.end).pos;
    const d: Vec2 = [b[0] - a[0], b[1] - a[1]], l2 = d[0] ** 2 + d[1] ** 2;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1]) / l2)) : 0;
    return dist(p, [a[0] + d[0] * t, a[1] + d[1] * t]);
  }
  if (c.type === "spline") return dist(p, nearestOnSpline(m, c, p));
  if (c.type === "ellipse") return dist(p, nearestOnEllipse(m, c, p));
  const ctr = pointById(m, c.center).pos;
  if (c.type === "circle") return Math.abs(dist(p, ctr) - c.r);
  const s = pointById(m, c.start).pos, r = dist(s, ctr);
  const [a0, a1] = arcAngles(m, c);
  const th = (((Math.atan2(p[1] - ctr[1], p[0] - ctr[0]) - a0) % TAU) + TAU) % TAU;
  if (th <= a1 - a0) return Math.abs(dist(p, ctr) - r);
  return Math.min(dist(p, s), dist(p, [ctr[0] + r * Math.cos(a1), ctr[1] + r * Math.sin(a1)]));
}

/** The open and untied ends of the drawn profile curves (lines and arcs that are not construction). Positions are the
 *  sketch's current ones. */
export function looseEnds(m: SketchModel): EndReport {
  const groups = coincidentGroups(m), group = (p: string) => groups.get(p) ?? p;
  const order = new Map(m.points.map((q, i) => [q.id, i]));
  const profile = m.curves.filter((c) => !c.construction);
  // Per place: how many profile curve ends meet there, and whether a point there is held on a profile curve.
  const endsAt = new Map<string, number>();
  const ends: { point: string; curve: string }[] = [];
  for (const c of profile) {
    // A circle, an ellipse and a periodic spline have no ends; an open spline's are its first and last points.
    const ce = endsOf(c);
    if (ce.length < 2) continue;
    const [start, end] = ce as [string, string];
    for (const p of [start, end]) endsAt.set(group(p), (endsAt.get(group(p)) ?? 0) + 1);
    // Lines shorter than profile finding keeps are left out of profiles too.
    const degenerate = c.type === "line" && dist(pointById(m, start).pos, pointById(m, end).pos) <= END_TOL;
    if (!degenerate) ends.push({ point: start, curve: c.id }, ...(end !== start ? [{ point: end, curve: c.id }] : []));
  }
  const profileIds = new Set(profile.map((c) => c.id));
  const held = new Set<string>();
  for (const k of m.constraints) if ((k.kind.kind === "point_on_curve" || k.kind.kind === "point_along" || k.kind.kind === "midpoint") && profileIds.has(k.kind.curve)) held.add(group(k.kind.point));
  if (ends.length > MAX_ENDS) return { open: [], untied: [] };
  // Ends tied to nothing: the ones to look at by position.
  const free = ends.filter((e) => (endsAt.get(group(e.point)) ?? 0) < 2 && !held.has(group(e.point))).map((e) => ({ ...e, at: pointById(m, e.point).pos }));
  if (!free.length) return { open: [], untied: [] };
  free.sort((a, b) => a.at[0] - b.at[0]);
  const corner = joinedCorners(m, profile);
  // What each free end touches: another curve's end first, else another curve's span.
  const touch: (EndTouch | null)[] = free.map(() => null);
  for (const c of profile) {
    const ce = endsOf(c);
    const box = curveBox(m, c);
    let k = lowerBound(free, box[0] - TANGENT_JOIN_TOL);
    for (; k < free.length && free[k]!.at[0] <= box[2] + TANGENT_JOIN_TOL; k++) {
      const f = free[k]!;
      if (f.at[1] < box[1] - TANGENT_JOIN_TOL || f.at[1] > box[3] + TANGENT_JOIN_TOL || (touch[k] && "point" in touch[k]!)) continue;
      // Another end of a curve (its own other end too: a loop drawn as one curve), at one place or joined into one
      // corner with it (a curve's own two ends never join each other).
      const atEnd = ce.find((q) => q !== f.point && (dist(pointById(m, q).pos, f.at) <= END_TOL || (c.id !== f.curve && corner(q) === corner(f.point))));
      const found: EndTouch | null = atEnd !== undefined ? { point: atEnd } : c.id !== f.curve && curveDistance(m, c, f.at) <= END_TOL ? { curve: c.id } : null;
      if (found && (!touch[k] || "point" in found)) touch[k] = found;
    }
  }
  // Free ends that touch each other are one place, however many meet there: each is tied to the place's first end,
  // which is tied to what it touches outside the place (if anything).
  const index = new Map(free.map((f, k) => [f.point, k]));
  const place = free.map((_, k) => k);
  const find = (k: number): number => (place[k] === k ? k : (place[k] = find(place[k]!)));
  touch.forEach((t, k) => {
    const j = t && "point" in t ? index.get(t.point) : undefined;
    if (j !== undefined) place[find(k)] = find(j);
  });
  const first = new Map<number, string>();
  free.forEach((f, k) => {
    const r = find(k), cur = first.get(r);
    if (cur === undefined || order.get(f.point)! < order.get(cur)!) first.set(r, f.point);
  });
  const open: { point: string; curve: string }[] = [];
  const untied: UntiedEnd[] = [];
  free.forEach((f, k) => {
    const t = touch[k];
    if (!t) return void open.push({ point: f.point, curve: f.curve });
    const anchor = first.get(find(k))!;
    if (anchor !== f.point) return void untied.push({ point: f.point, curve: f.curve, touches: { point: anchor } });
    // The place's first end: tied to what it touches outside the place.
    if ("point" in t && index.has(t.point)) return;
    untied.push({ point: f.point, curve: f.curve, touches: t });
  });
  const byOrder = (a: { point: string }, b: { point: string }) => order.get(a.point)! - order.get(b.point)!;
  const once = <T extends { point: string }>(xs: T[]) => xs.sort(byOrder).filter((x, i) => !i || xs[i - 1]!.point !== x.point);
  return { open: once(open), untied: once(untied) };
}

/** The corner each curve end is joined into by profile finding: its vertices (points of one coincidence group, or at
 *  one place) and joinEnds over the same curve ends (profiles.ts profileVertices and curveEnds), so ends with the same
 *  corner are one corner of a profile. Each vertex is its own corner when the joiner gives up (too many ends close
 *  together), as profile finding then joins none. */
function joinedCorners(m: SketchModel, profile: readonly SketchCurve[]): (p: string) => string {
  const pos = (p: string) => pointById(m, p).pos;
  const { vertex, at } = profileVertices(m, pos);
  const joins = joinEnds(curveEnds(profile, vertex, pos), (v) => at.get(v)!, 16 * MAX_PIECES);
  return joins ? (p) => joins.root(vertex(p)) : vertex;
}

function curveBox(m: SketchModel, c: SketchCurve): [number, number, number, number] {
  if (c.type === "line") {
    const a = pointById(m, c.start).pos, b = pointById(m, c.end).pos;
    return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
  }
  if (c.type === "spline" || c.type === "ellipse") {
    const poly = c.type === "spline" ? splineCurve(m, c) : ellipseCurve(m, c);
    const xs = poly.map((q) => q[0]), ys = poly.map((q) => q[1]);
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  }
  const ctr = pointById(m, c.center).pos;
  const r = c.type === "circle" ? c.r : dist(pointById(m, c.start).pos, ctr);
  return [ctr[0] - r, ctr[1] - r, ctr[0] + r, ctr[1] + r];
}

function lowerBound(free: readonly { at: Vec2 }[], x: number): number {
  let lo = 0, hi = free.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (free[mid]!.at[0] < x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
