// End-to-end joins of profile curves, as upstream's crates/sketch/src/profiles.rs makes them at 578451de
// (merge_nearby_endpoints, ends_on_each_other, join_point): ends of lines and arcs that lie close together are one corner
// of a profile, whether or not a constraint ties them. Ends within JOIN_TOL join when each is the other's unique nearest
// end; ends up to TANGENT_JOIN_TOL apart join when each lies on the other curve's line or circle (a joint held by two
// point-on-curve constraints, which the solver fixes along the tangent only to about sqrt(2 r residual), #14256); a
// third end that every end it could join already forms one corner with joins that corner (#16566). The corner is where
// the joined curves are made to meet: an arc's end where an arc ends there (so its circle is kept), the middle of the ends
// otherwise.

import type { Vec2 } from "../kernel/types.js";

/** How far apart (mm) two curve ends may be and still join (upstream ENDPOINT_JOIN_TOL). */
export const JOIN_TOL = 1e-4;
/** How far apart (mm) the ends of a line and an arc, or of two arcs, may be and still join when each lies on the other
 *  curve (upstream TANGENT_JOIN_TOL). */
export const TANGENT_JOIN_TOL = 1e-3;
/** How near (mm) an end must lie to another curve's line or circle to count as on it (upstream ON_CARRIER_TOL). */
export const ON_CARRIER_TOL = 1e-7;
/** Circles this close in centre and radius are one circle (upstream MERGE_TOL). */
const SAME_CIRCLE = 1e-6;
/** Distances this close are a tie: neither end is the unique nearest (upstream's tie tolerance, MERGE_TOL * 1e-6). */
const TIE = 1e-12;

/** The line or circle a profile line or arc lies on. */
export type Carrier = { readonly kind: "line"; readonly a: Vec2; readonly b: Vec2 } | { readonly kind: "circle"; readonly c: Vec2; readonly r: number };

/** One end of a line or arc: the vertex it is at, its curve and the curve's carrier, and the vertex of its other end. */
export interface CurveEnd {
  readonly vertex: string;
  readonly curve: string;
  readonly carrier: Carrier | null;
  readonly other: string;
}

export interface Joins {
  /** The vertex a vertex was joined into (itself when it joined nothing). */
  readonly root: (v: string) => string;
  /** Where the curves of each joined corner meet, by its root. */
  readonly corners: ReadonlyMap<string, Vec2>;
}

const dist = (a: Vec2, b: Vec2) => Math.hypot(a[0] - b[0], a[1] - b[1]);

function carrierDistance(k: Carrier, p: Vec2): number {
  if (k.kind === "circle") return Math.abs(dist(p, k.c) - k.r);
  const d: Vec2 = [k.b[0] - k.a[0], k.b[1] - k.a[1]];
  return Math.abs(d[0] * (p[1] - k.a[1]) - d[1] * (p[0] - k.a[0])) / Math.max(Math.hypot(...d), 1e-12);
}

const sameCircle = (a: Carrier & { kind: "circle" }, b: Carrier & { kind: "circle" }) => dist(a.c, b.c) <= SAME_CIRCLE && Math.abs(a.r - b.r) <= SAME_CIRCLE;

/** Whether end `p` of a curve on `pc` and end `q` of another on `qc` meet where the curves touch: each end lies on the
 *  other's line or circle. Two lines never do (an end slides freely along a line it lies on), nor two arcs of one circle. */
export function endsOnEachOther(p: Vec2, pc: Carrier, q: Vec2, qc: Carrier): boolean {
  const distinct = pc.kind === "line" && qc.kind === "line" ? false : pc.kind === "circle" && qc.kind === "circle" ? !sameCircle(pc, qc) : true;
  return distinct && carrierDistance(qc, p) <= ON_CARRIER_TOL && carrierDistance(pc, q) <= ON_CARRIER_TOL;
}

/**
 * The joins of `ends` (positions by `pos`). Null when there are more than `maxChecks` pairs of ends close together to
 * look at (nothing is joined then, as upstream).
 */
export function joinEnds(ends: readonly CurveEnd[], pos: (v: string) => Vec2, maxChecks: number): Joins | null {
  const at = new Map<string, CurveEnd[]>();
  for (const e of ends) at.set(e.vertex, [...(at.get(e.vertex) ?? []), e]);
  const key = (a: string, b: string) => (a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`);
  // The two ends of one curve never join each other.
  const connected = new Set(ends.map((e) => key(e.vertex, e.other)));
  const touching = (v: string, w: string) =>
    at.get(v)!.some((e) => at.get(w)!.some((f) => e.curve !== f.curve && !!e.carrier && !!f.carrier && endsOnEachOther(pos(v), e.carrier, pos(w), f.carrier)));

  const cell = (x: number) => Math.floor(x / TANGENT_JOIN_TOL);
  const grid = new Map<string, string[]>();
  const joins: { a: string; b: string; d: number }[] = [];
  let checks = 0;
  for (const v of at.keys()) {
    const p = pos(v), cx = cell(p[0]), cy = cell(p[1]);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (const w of grid.get(`${cx + dx},${cy + dy}`) ?? []) {
          if (++checks > maxChecks) return null;
          const d = dist(p, pos(w));
          if (d <= JOIN_TOL || (d <= TANGENT_JOIN_TOL && touching(v, w))) joins.push({ a: w, b: v, d });
        }
      }
    }
    const k = `${cx},${cy}`;
    grid.set(k, [...(grid.get(k) ?? []), v]);
  }

  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let r = x;
    while (parent.has(r)) r = parent.get(r)!;
    for (let y = x; y !== r; ) {
      const next = parent.get(y)!;
      parent.set(y, r);
      y = next;
    }
    return r;
  };
  const union = (a: string, b: string) => {
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent.set(rb, ra);
  };
  // Each end's unique nearest end: a tie leaves it none.
  const nearest = new Map<string, { d: number; w: string | null }>();
  for (const { a, b, d } of joins) {
    for (const [p, o] of [[a, b], [b, a]] as const) {
      const n = nearest.get(p);
      if (!n || d < n.d - TIE) nearest.set(p, { d, w: o });
      else if (Math.abs(d - n.d) <= TIE) n.w = null;
    }
  }
  for (const { a, b } of joins) if (!connected.has(key(a, b)) && nearest.get(a)?.w === b && nearest.get(b)?.w === a) union(a, b);
  // A third end at a corner is nobody's unique nearest end; when every end it could join is already one corner, it joins
  // that corner. An end near two separate corners stays open.
  const candidates = new Map<string, string[]>();
  for (const { a, b } of joins) {
    if (connected.has(key(a, b))) continue;
    candidates.set(a, [...(candidates.get(a) ?? []), b]);
    candidates.set(b, [...(candidates.get(b) ?? []), a]);
  }
  for (let pass = 0; pass < 4; pass++) {
    let joined = false;
    for (const [p, others] of candidates) {
      if (others.length < 2) continue;
      const roots = others.map(find);
      if (roots[0] !== find(p) && roots.every((r) => r === roots[0])) union(p, roots[0]!), (joined = true);
    }
    if (!joined) break;
  }

  const members = new Map<string, string[]>();
  for (const v of at.keys()) {
    const r = find(v);
    members.set(r, [...(members.get(r) ?? []), v]);
  }
  const corners = new Map<string, Vec2>();
  for (const [r, vs] of members) if (vs.length > 1) corners.set(r, cornerOf(vs.map((v) => ({ p: pos(v), ends: at.get(v)! }))));
  return { root: find, corners };
}

/** Where the curves of one joined corner meet (upstream join_point): on the arcs' circle where arcs end there (an arc
 *  keeps its circle, a line moves to it), where two arcs' ends both lie on both circles, else at their circles' crossing
 *  nearest the ends; the middle of the ends where only lines end there. */
function cornerOf(vs: readonly { p: Vec2; ends: readonly CurveEnd[] }[]): Vec2 {
  const mean = (ps: readonly Vec2[]): Vec2 => [ps.reduce((s, p) => s + p[0], 0) / ps.length, ps.reduce((s, p) => s + p[1], 0) / ps.length];
  const circles: (Carrier & { kind: "circle" })[] = [];
  const arcEnds: Vec2[] = [];
  for (const v of vs) {
    let round = false;
    for (const e of v.ends) {
      if (e.carrier?.kind !== "circle") continue;
      round = true;
      const k = e.carrier;
      if (!circles.some((c) => sameCircle(c, k))) circles.push(k);
    }
    if (round) arcEnds.push(v.p);
  }
  if (!circles.length) return mean(vs.map((v) => v.p));
  const mid = mean(arcEnds);
  const onto = (k: Carrier & { kind: "circle" }, p: Vec2): Vec2 => {
    const d = dist(p, k.c);
    return d > 0 ? [k.c[0] + ((p[0] - k.c[0]) / d) * k.r, k.c[1] + ((p[1] - k.c[1]) / d) * k.r] : p;
  };
  const a = circles[0]!, onA = onto(a, mid);
  if (circles.length === 1) return onA;
  // Where the circles touch tangentially their crossing moves along the tangent by about sqrt(2 r gap): a point already
  // on both is the corner (#16607).
  const b = circles[1]!;
  if (Math.abs(dist(onA, b.c) - b.r) <= ON_CARRIER_TOL && dist(onA, mid) <= ON_CARRIER_TOL) return onA;
  const near = circleCrossings(a, b).filter((p) => dist(p, mid) <= 2 * TANGENT_JOIN_TOL).sort((p, q) => dist(p, mid) - dist(q, mid))[0];
  return near ?? onA;
}

/** Where two circles cross, or touch within TANGENT_JOIN_TOL. */
function circleCrossings(a: { c: Vec2; r: number }, b: { c: Vec2; r: number }): Vec2[] {
  const d = dist(a.c, b.c);
  if (d < 1e-12) return [];
  const u: Vec2 = [(b.c[0] - a.c[0]) / d, (b.c[1] - a.c[1]) / d];
  const along = (d * d + a.r * a.r - b.r * b.r) / (2 * d);
  const h2 = a.r * a.r - along * along;
  if (h2 < -2 * a.r * TANGENT_JOIN_TOL) return [];
  const h = Math.sqrt(Math.max(0, h2));
  const foot: Vec2 = [a.c[0] + u[0] * along, a.c[1] + u[1] * along];
  return [[foot[0] - u[1] * h, foot[1] + u[0] * h], [foot[0] + u[1] * h, foot[1] - u[0] * h]];
}
