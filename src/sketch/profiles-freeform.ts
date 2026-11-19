// Free-form curves in the profile finder (profiles.ts): a spline (or an ellipse) as exact Bézier pieces end to end, and
// where it meets lines, circles and other free-form curves. Upstream's crates/sketch/src/profiles.rs cuts free-form
// curves as polylines and puts the exact curve back up to each Newton-refined crossing (#18415); here the crossings are
// found on a sampled polyline and refined on the exact pieces, and a piece of the curve between two cuts is its exact
// Bézier sub-pieces (de Casteljau), so a profile keeps the curve the sketch has. Parameters run from 0 at the curve's
// start to `pieces.length` at its end: piece index plus the parameter inside the piece. Kept apart from profiles.ts,
// whose line and arc cases another port changes.

import type { Vec2 } from "../kernel/types.js";

/** Exact Bézier pieces end to end; `weights` per piece makes them rational (an ellipse's conics); `closed` when the last
 *  ends where the first starts (a periodic spline, an ellipse). */
export interface FreeCurve {
  readonly pieces: readonly (readonly Vec2[])[];
  readonly weights?: readonly (readonly number[])[];
  readonly closed: boolean;
}

/** Samples per piece for the crossing search. */
const SAMPLES = 32;

/** The point and the first two derivatives of piece `k` at `t` (homogeneous de Casteljau for a rational piece). */
function pieceAt(fc: FreeCurve, k: number, t: number): { p: Vec2; d1: Vec2; d2: Vec2 } {
  const pts = fc.pieces[k]!, w = fc.weights?.[k] ?? pts.map(() => 1);
  const n = pts.length - 1;
  // Bernstein derivatives of the homogeneous curve (x·w, y·w, w).
  const h = pts.map((q, i) => [q[0] * w[i]!, q[1] * w[i]!, w[i]!] as [number, number, number]);
  const evalB = (c: [number, number, number][], s: number): [number, number, number] => {
    let v = c.map((x) => [...x] as [number, number, number]);
    while (v.length > 1) v = v.slice(1).map((b, i) => [v[i]![0] * (1 - s) + b[0] * s, v[i]![1] * (1 - s) + b[1] * s, v[i]![2] * (1 - s) + b[2] * s]);
    return v[0] ?? [0, 0, 1];
  };
  const diff = (c: [number, number, number][]) => c.slice(1).map((b, i) => [(b[0] - c[i]![0]) * (c.length - 1), (b[1] - c[i]![1]) * (c.length - 1), (b[2] - c[i]![2]) * (c.length - 1)] as [number, number, number]);
  const c0 = evalB(h, t);
  const h1 = n >= 1 ? diff(h) : [], h2 = n >= 2 ? diff(h1) : [];
  const zero: [number, number, number] = [0, 0, 0];
  const c1 = h1.length ? evalB(h1, t) : zero, c2 = h2.length ? evalB(h2, t) : zero;
  const W = c0[2];
  const p: Vec2 = [c0[0] / W, c0[1] / W];
  const d1: Vec2 = [(c1[0] - p[0] * c1[2]) / W, (c1[1] - p[1] * c1[2]) / W];
  const d2: Vec2 = [(c2[0] - 2 * d1[0] * c1[2] - p[0] * c2[2]) / W, (c2[1] - 2 * d1[1] * c1[2] - p[1] * c2[2]) / W];
  return { p, d1, d2 };
}

/** The piece and its own parameter at curve parameter `u` (the last piece holds `u` at the curve's end). */
function locate(fc: FreeCurve, u: number): [number, number] {
  const n = fc.pieces.length;
  if (fc.closed) u = ((u % n) + n) % n;
  const k = Math.min(n - 1, Math.max(0, Math.floor(u)));
  return [k, Math.min(1, Math.max(0, u - k))];
}

export function freeAt(fc: FreeCurve, u: number): Vec2 {
  const [k, t] = locate(fc, u);
  return pieceAt(fc, k, t).p;
}

/** The curve sampled with the parameter of each sample, from 0 to `pieces.length`. */
export function freeSamples(fc: FreeCurve, per = SAMPLES): { p: Vec2; u: number }[] {
  const out: { p: Vec2; u: number }[] = [];
  fc.pieces.forEach((_, k) => {
    for (let i = 0; i < per; i++) out.push({ p: pieceAt(fc, k, i / per).p, u: k + i / per });
  });
  out.push({ p: pieceAt(fc, fc.pieces.length - 1, 1).p, u: fc.pieces.length });
  return out;
}

/** The polyline of the curve from `u0` to `u1` (a closed curve's `u1` may run past its end and round again). */
export function freePolyline(fc: FreeCurve, u0: number, u1: number): Vec2[] {
  const span = u1 - u0;
  const n = Math.max(2, Math.ceil(Math.abs(span) * SAMPLES));
  const pts: Vec2[] = [];
  for (let i = 0; i <= n; i++) pts.push(freeAt(fc, u0 + (span * i) / n));
  return pts;
}

/** A box round the curve: its control points hold it (their convex hull does). */
export function freeBox(fc: FreeCurve): [number, number, number, number] {
  let b: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const pc of fc.pieces) for (const q of pc) b = [Math.min(b[0], q[0]), Math.min(b[1], q[1]), Math.max(b[2], q[0]), Math.max(b[3], q[1])];
  return b;
}

/** Piece `k` cut to its parameters `t0..t1` (homogeneous de Casteljau), as control points and weights. */
function subPiece(fc: FreeCurve, k: number, t0: number, t1: number): { points: Vec2[]; weights?: number[] } {
  const pts = fc.pieces[k]!, w = fc.weights?.[k];
  let h = pts.map((q, i) => [q[0] * (w?.[i] ?? 1), q[1] * (w?.[i] ?? 1), w?.[i] ?? 1] as [number, number, number]);
  const split = (c: [number, number, number][], s: number): [[number, number, number][], [number, number, number][]] => {
    const left: [number, number, number][] = [], right: [number, number, number][] = [];
    let v = c;
    for (;;) {
      left.push(v[0]!), right.unshift(v[v.length - 1]!);
      if (v.length === 1) break;
      v = v.slice(1).map((b, i) => [v[i]![0] * (1 - s) + b[0] * s, v[i]![1] * (1 - s) + b[1] * s, v[i]![2] * (1 - s) + b[2] * s]);
    }
    return [left, right];
  };
  if (t1 < 1) h = split(h, t1)[0];
  if (t0 > 0) h = split(h, t1 > 0 ? t0 / t1 : 0)[1];
  const points = h.map((x) => [x[0] / x[2], x[1] / x[2]] as Vec2);
  return w ? { points, weights: h.map((x) => x[2]) } : { points };
}

/** The exact sub-pieces of the curve from `u0` to `u1` (`u1 > u0`; a closed curve's may run round past its end), in
 *  order; reversed when `forward` is false. */
export function freeSub(fc: FreeCurve, u0: number, u1: number, forward: boolean): { pieces: Vec2[][]; weights?: number[][] } {
  const n = fc.pieces.length;
  const pieces: Vec2[][] = [], weights: number[][] = [];
  const eps = 1e-12;
  for (let a = u0; a < u1 - eps; ) {
    const base = Math.floor(a + eps);
    const b = Math.min(u1, base + 1);
    const k = fc.closed ? ((base % n) + n) % n : Math.min(n - 1, base);
    const s = subPiece(fc, k, Math.max(0, a - base), Math.min(1, b - base));
    pieces.push(s.points);
    weights.push(s.weights ?? s.points.map(() => 1));
    a = b;
  }
  if (!forward) {
    pieces.reverse().forEach((p) => p.reverse());
    weights.reverse().forEach((w) => w.reverse());
  }
  return fc.weights ? { pieces, weights } : { pieces };
}

/** The signed area between the curve from `u0` to `u1` and its chord, left of the curve run forward: ½∮(x dy − y dx)
 *  along the curve minus the chord's own term, exact by Gauss–Legendre for polynomial pieces. */
export function freeBulge(fc: FreeCurve, u0: number, u1: number): number {
  const { pieces, weights } = freeSub(fc, u0, u1, true);
  let sum = 0;
  pieces.forEach((pts, i) => {
    const sub: FreeCurve = { pieces: [pts], ...(weights ? { weights: [weights[i]!] } : {}), closed: false };
    // A rational piece is not a polynomial: more nodes, still far below any sketch tolerance.
    const nodes = weights ? GAUSS20 : GAUSS10;
    for (const [x, wt] of nodes) {
      const { p, d1 } = pieceAt(sub, 0, (x + 1) / 2);
      sum += (wt / 2) * ((p[0] * d1[1] - p[1] * d1[0]) / 2);
    }
  });
  const a = freeAt(fc, u0), b = freeAt(fc, u1);
  return sum - (a[0] * b[1] - b[0] * a[1]) / 2;
}

/** The direction (angle) the curve leaves `u` in, forward or backward, and its signed curvature that way (positive
 *  turning left). */
export function freeLeaving(fc: FreeCurve, u: number, forward: boolean): { angle: number; bend: number } {
  let [k, t] = locate(fc, u);
  // At a piece boundary, the piece the way leads into.
  if (forward && t === 1 && (k + 1 < fc.pieces.length || fc.closed)) (k = (k + 1) % fc.pieces.length), (t = 0);
  if (!forward && t === 0 && (k > 0 || fc.closed)) (k = (k - 1 + fc.pieces.length) % fc.pieces.length), (t = 1);
  const { d1, d2 } = pieceAt(fc, k, t);
  const s = forward ? 1 : -1;
  const v: Vec2 = [d1[0] * s, d1[1] * s];
  const speed = Math.hypot(v[0], v[1]);
  const bend = speed > 1e-300 ? (v[0] * d2[1] - v[1] * d2[0]) / speed ** 3 : 0;
  return { angle: Math.atan2(v[1], v[0]), bend };
}

/** A curve's samples (SAMPLES per piece, segment `i` in piece `floor(i / SAMPLES)`) and each piece's box, the box of
 *  its control points (the hull holds the piece, its weights positive). Cached per curve object: the profile finder and
 *  Trim ask one curve many times, and resampling a 500-piece spline on every call took tens of seconds. */
interface Indexed {
  readonly s: readonly { p: Vec2; u: number }[];
  readonly boxes: readonly (readonly [number, number, number, number])[];
}
const indexes = new WeakMap<FreeCurve, Indexed>();

function indexed(fc: FreeCurve): Indexed {
  let x = indexes.get(fc);
  if (!x) {
    const boxes = fc.pieces.map((pc) => pc.reduce<[number, number, number, number]>((b, q) => [Math.min(b[0], q[0]), Math.min(b[1], q[1]), Math.max(b[2], q[0]), Math.max(b[3], q[1])], [Infinity, Infinity, -Infinity, -Infinity]));
    indexes.set(fc, (x = { s: freeSamples(fc), boxes }));
  }
  return x;
}

const boxDist = (b: readonly [number, number, number, number], p: Vec2) => Math.hypot(Math.max(b[0] - p[0], 0, p[0] - b[2]), Math.max(b[1] - p[1], 0, p[1] - b[3]));
const boxesMeet = (a: readonly number[], b: readonly number[], pad: number) => !(a[0]! > b[2]! + pad || b[0]! > a[2]! + pad || a[1]! > b[3]! + pad || b[1]! > a[3]! + pad);

/** The curve parameter nearest `p` and its distance: the nearest sample, searched piece by piece nearest box first, then
 *  Newton on the exact piece. */
export function freeNearest(fc: FreeCurve, p: Vec2): { u: number; d: number } {
  const { s, boxes } = indexed(fc);
  let best = 0, bd = Infinity;
  const order = boxes.map((b, k) => [boxDist(b, p), k] as const).sort((x, y) => x[0] - y[0]);
  for (const [dist, k] of order) {
    if (dist > bd) break;
    for (let i = k * SAMPLES; i < (k + 1) * SAMPLES && i + 1 < s.length; i++) {
      const a = s[i]!.p, b = s[i + 1]!.p, d: Vec2 = [b[0] - a[0], b[1] - a[1]], l2 = d[0] ** 2 + d[1] ** 2;
      const t = l2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1]) / l2)) : 0;
      const q: Vec2 = [a[0] + d[0] * t, a[1] + d[1] * t], dd = Math.hypot(p[0] - q[0], p[1] - q[1]);
      if (dd < bd) (bd = dd), (best = s[i]!.u + (s[i + 1]!.u - s[i]!.u) * t);
    }
  }
  let u = best;
  const n = fc.pieces.length;
  for (let it = 0; it < 20; it++) {
    const [k, t] = locate(fc, u);
    const { p: c, d1, d2 } = pieceAt(fc, k, t);
    const r: Vec2 = [c[0] - p[0], c[1] - p[1]];
    const g = r[0] * d1[0] + r[1] * d1[1], hh = d1[0] ** 2 + d1[1] ** 2 + r[0] * d2[0] + r[1] * d2[1];
    if (!(Math.abs(hh) > 1e-300)) break;
    let next = k + Math.min(1, Math.max(0, t - g / hh));
    if (!fc.closed) next = Math.min(n, Math.max(0, next));
    if (Math.abs(next - u) < 1e-15) break;
    u = next;
  }
  const c = freeAt(fc, u);
  const d = Math.hypot(c[0] - p[0], c[1] - p[1]);
  return d <= bd ? { u: fc.closed ? ((u % n) + n) % n : u, d } : { u: best, d: bd };
}

/** Where the curve meets the scalar field `f` (a signed distance to a line or a circle) at zero: crossings by a sign
 *  change between samples, and touches (`tol` of zero at a sample's extremum), each refined on the exact curve. */
function zerosOf(fc: FreeCurve, f: (p: Vec2) => number, tol: number): Vec2[] {
  const s = indexed(fc).s.map((x) => ({ ...x, f: f(x.p) }));
  const out: Vec2[] = [];
  const refine = (a: number, b: number, fa: number): Vec2 => {
    // Bisection with a secant step: f changes sign between a and b.
    let lo = a, hi = b, flo = fa;
    for (let it = 0; it < 80 && hi - lo > 1e-15; it++) {
      const mid = (lo + hi) / 2, fm = f(freeAt(fc, mid));
      if (fm === 0) return freeAt(fc, mid);
      if (Math.sign(fm) === Math.sign(flo)) (lo = mid), (flo = fm);
      else hi = mid;
    }
    return freeAt(fc, (lo + hi) / 2);
  };
  for (let i = 0; i + 1 < s.length; i++) {
    const a = s[i]!, b = s[i + 1]!;
    if (a.f === 0) out.push(a.p);
    else if (Math.sign(a.f) !== Math.sign(b.f) && b.f !== 0) out.push(refine(a.u, b.u, a.f));
  }
  const last = s.at(-1)!;
  if (last.f === 0 && !fc.closed) out.push(last.p);
  // Touches: |f| at a local minimum within tol without a sign change around it (golden-section on the exact curve). A
  // closed curve's first sample is also its last: its neighbours are the samples either side of where it wraps round.
  const n = fc.pieces.length;
  for (let i = fc.closed ? 0 : 1; i + 1 < s.length; i++) {
    const a = i > 0 ? s[i - 1]! : { ...s[s.length - 2]!, u: s[s.length - 2]!.u - n }, b = s[i]!, c = s[i + 1]!;
    if (!(Math.abs(b.f) <= Math.abs(a.f) && Math.abs(b.f) <= Math.abs(c.f)) || Math.sign(a.f) !== Math.sign(c.f) || Math.sign(a.f) !== Math.sign(b.f)) continue;
    let lo = a.u, hi = c.u;
    const g = (u: number) => Math.abs(f(freeAt(fc, u)));
    for (let it = 0; it < 100 && hi - lo > 1e-14; it++) {
      const m1 = lo + (hi - lo) * 0.381966, m2 = hi - (hi - lo) * 0.381966;
      if (g(m1) < g(m2)) hi = m2;
      else lo = m1;
    }
    const u = (lo + hi) / 2;
    if (g(u) <= tol) out.push(freeAt(fc, u));
  }
  return out;
}

/** Where the curve meets the infinite line through `a` and `b`. */
export function freeMeetsLine(fc: FreeCurve, a: Vec2, b: Vec2, tol: number): Vec2[] {
  const d: Vec2 = [b[0] - a[0], b[1] - a[1]], len = Math.hypot(d[0], d[1]);
  return zerosOf(fc, (p) => (d[0] * (p[1] - a[1]) - d[1] * (p[0] - a[0])) / len, tol);
}

/** Where the curve meets the circle about `c` of radius `r`. */
export function freeMeetsCircle(fc: FreeCurve, c: Vec2, r: number, tol: number): Vec2[] {
  return zerosOf(fc, (p) => Math.hypot(p[0] - c[0], p[1] - c[1]) - r, tol);
}

/** Where two free-form curves cross: their sampled polylines' crossings (only in pieces whose boxes meet), refined by
 *  Newton on both exact curves. */
export function freeMeetsFree(a: FreeCurve, b: FreeCurve): Vec2[] {
  return segmentCrossings(a, b, false)!.map((x) => x.p);
}

/** Where a free-form curve crosses itself: each crossing's point and its two parameters (`u < v`, each in `[0, n)` on a
 *  closed curve of `n` pieces). The profile finder cuts the curve there, so a figure-eight is two regions and a bow tie
 *  no self-intersecting face. The search spends `budget` (SAMPLES per pair of pieces whose boxes meet) and stops at `max`
 *  crossings: null when either runs out. */
export function freeSelfCrossings(fc: FreeCurve, budget: { left: number }, max: number): { p: Vec2; u: number; v: number }[] | null {
  const found = segmentCrossings(fc, fc, true, budget, max);
  if (!found) return null;
  // One crossing is one parameter pair: a point the curve passes three times is three pairs, each kept. On a closed
  // curve a parameter just short of its end is one just past its start.
  const turn = Math.round(fc.pieces.length * 1e7);
  const step = (u: number) => (fc.closed ? Math.round(u * 1e7) % turn : Math.round(u * 1e7));
  const seen = new Set<string>(), out: { p: Vec2; u: number; v: number }[] = [];
  for (const x of found) {
    const [u, v] = x.u < x.v ? [x.u, x.v] : [x.v, x.u];
    const [ku, kv] = [step(u), step(v)].sort((a, b) => a - b);
    const key = `${ku},${kv}`;
    if (!seen.has(key)) seen.add(key), out.push({ p: x.p, u, v });
  }
  return out;
}

/** The crossings of two curves' sampled polylines, refined by Newton on both; `self`: one curve with itself, so a pair
 *  of segments is taken once and neighbours (which share a sample) never. */
function segmentCrossings(a: FreeCurve, b: FreeCurve, self: boolean, budget?: { left: number }, max = Infinity): { p: Vec2; u: number; v: number }[] | null {
  const ia = indexed(a), ib = indexed(b);
  const sa = ia.s, sb = ib.s;
  const out: { p: Vec2; u: number; v: number }[] = [];
  const last = sa.length - 2;
  for (let ka = 0; ka < ia.boxes.length; ka++) {
    for (let kb = self ? ka : 0; kb < ib.boxes.length; kb++) {
      if (!boxesMeet(ia.boxes[ka]!, ib.boxes[kb]!, 1e-9)) continue;
      if (budget && (budget.left -= SAMPLES) < 0) return null;
      for (let i = ka * SAMPLES; i < (ka + 1) * SAMPLES && i + 1 < sa.length; i++) {
        const p = sa[i]!.p, p2 = sa[i + 1]!.p;
        const minx = Math.min(p[0], p2[0]), maxx = Math.max(p[0], p2[0]), miny = Math.min(p[1], p2[1]), maxy = Math.max(p[1], p2[1]);
        for (let j = kb * SAMPLES; j < (kb + 1) * SAMPLES && j + 1 < sb.length; j++) {
          if (self && (j <= i + 1 || (a.closed && i === 0 && j === last))) continue;
          const q = sb[j]!.p, q2 = sb[j + 1]!.p;
          if (Math.max(q[0], q2[0]) < minx || Math.min(q[0], q2[0]) > maxx || Math.max(q[1], q2[1]) < miny || Math.min(q[1], q2[1]) > maxy) continue;
          const r: Vec2 = [p2[0] - p[0], p2[1] - p[1]], sv: Vec2 = [q2[0] - q[0], q2[1] - q[1]];
          const den = r[0] * sv[1] - r[1] * sv[0];
          if (Math.abs(den) < 1e-300) continue;
          const t = ((q[0] - p[0]) * sv[1] - (q[1] - p[1]) * sv[0]) / den, w = ((q[0] - p[0]) * r[1] - (q[1] - p[1]) * r[0]) / den;
          // Half-open on the far end, so a crossing at a shared sample is found once.
          if (t < 0 || t >= 1 || w < 0 || w >= 1) continue;
          let u = sa[i]!.u + (sa[i + 1]!.u - sa[i]!.u) * t, v = sb[j]!.u + (sb[j + 1]!.u - sb[j]!.u) * w;
          for (let it = 0; it < 30; it++) {
            const [ka2, ta] = locate(a, u), [kb2, tb] = locate(b, v);
            const A = pieceAt(a, ka2, ta), B = pieceAt(b, kb2, tb);
            const F: Vec2 = [A.p[0] - B.p[0], A.p[1] - B.p[1]];
            const det = -A.d1[0] * B.d1[1] + A.d1[1] * B.d1[0];
            if (!(Math.abs(det) > 1e-300)) break;
            const du = (-F[0] * B.d1[1] + F[1] * B.d1[0]) / det, dv = (A.d1[0] * F[1] - A.d1[1] * F[0]) / det;
            (u -= du), (v -= dv);
            if (Math.abs(du) + Math.abs(dv) < 1e-15) break;
          }
          // Newton may step a closed curve's parameter past its end or before its start: back into [0, n).
          if (a.closed) u = wrap(u, a.pieces.length);
          if (b.closed) v = wrap(v, b.pieces.length);
          const pa = freeAt(a, u), pb = freeAt(b, v);
          const apart = Math.abs(u - v), n = a.pieces.length;
          const ok = Math.hypot(pa[0] - pb[0], pa[1] - pb[1]) < 1e-9 && (!self || (a.closed ? Math.min(apart, n - apart) : apart) > 1e-6);
          // A self-crossing Newton leaves at one point (u = v) was no crossing; another keeps its sampled place.
          if (ok) {
            out.push({ p: pa, u, v });
            if (out.length > max) return null;
          } else if (!self) out.push({ p: [p[0] + r[0] * t, p[1] + r[1] * t], u: sa[i]!.u + (sa[i + 1]!.u - sa[i]!.u) * t, v: sb[j]!.u + (sb[j + 1]!.u - sb[j]!.u) * w });
        }
      }
    }
  }
  return out;
}

/** `u` taken round into `[0, n)`. */
function wrap(u: number, n: number): number {
  const w = ((u % n) + n) % n;
  return w < n ? w : 0;
}

/** Gauss–Legendre nodes and weights on [-1, 1]: ten nodes are exact for polynomials up to degree 19. */
const GAUSS10: readonly (readonly [number, number])[] = gauss(10);
const GAUSS20: readonly (readonly [number, number])[] = gauss(20);

function gauss(n: number): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 1; i <= n; i++) {
    let x = Math.cos((Math.PI * (i - 0.25)) / (n + 0.5));
    let dp = 0;
    for (let it = 0; it < 100; it++) {
      let p0 = 1, p1 = x;
      for (let k = 2; k <= n; k++) [p0, p1] = [p1, ((2 * k - 1) * x * p1 - (k - 1) * p0) / k];
      dp = (n * (x * p1 - p0)) / (x * x - 1);
      const dx = p1 / dp;
      x -= dx;
      if (Math.abs(dx) < 1e-16) break;
    }
    out.push([x, 2 / ((1 - x * x) * dp * dp)]);
  }
  return out;
}
