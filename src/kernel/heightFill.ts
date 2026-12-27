// A closed loop filled with one surface that is a height field over the loop's plane, and its crown: one smooth rise of
// the loop's own shape. Ported in method from solidcraft at 0b976da3 (solidcore-nurbs `fill.rs`, `loop_dome.rs`;
// Apache-2.0, see NOTICE and ATTRIBUTION.md).
//
// OCCT's filling builds its first surface from the loop's sides and needs three or four of them: on a rim of one edge (a
// round hole in a curved wall) it leaves the loop by millimetres. A height field `S(u, v) = o + u·a + v·b + h(u, v)·n`
// has no such start: `h` is a biquintic B-spline over the loop's box, the one that bends least (thin-plate energy inside
// the loop, a trace of it past the loop) while it passes through the loop's points, and along sides met at g1 has the
// slope of the faces beside them. All of it is one linear least-squares system, banded and symmetric positive definite.
//
// The crown: `H · (φ / max φ)²`, where `φ` solves `Δφ = −1` inside the loop and is nought on it. It is level along the
// loop, so the fill meets the loop and its neighbours as it did, and has no waves of its own; over a circle of radius R
// it is `H · (1 − r²/R²)²`.

import { add, cross, dot, sub, unit } from "../geom/vec3.js";
import type { Vec3 } from "../geom/types.js";

/** A point of the loop, in order round it: where, and the normal of the face beside it where the fill is to be tangent to
 *  that face. `side` counts the loop's edges, so that a corner is seen. */
export interface RimPoint {
  readonly at: Vec3;
  readonly normal: Vec3 | null;
  readonly side: number;
}

/** The fill as a biquintic B-spline surface, facing along `normal`. */
export interface HeightFill {
  readonly poles: Vec3[][];
  readonly degree: number;
  readonly knots: readonly [number[], number[]];
  readonly normal: Vec3;
  /** The furthest a point of the loop lies off it (mm), and the greatest angle to a face it is to be tangent to (rad),
   *  away from the corners. */
  readonly gap: number;
  readonly lean: number;
}

const DEGREE = 5;
/** Spans tried across the box's shorter side, coarse to fine, and the most along the longer. */
const LEVELS = [8, 16, 32, 48];
const MAX_SPANS = 96;
/** How close to the loop is close enough to stop refining, in parts of the loop's size, and how steep a face beside it a
 *  height field may still be tangent to (the cosine of its lean from the plane). */
const CLOSE = 1e-6;
const LEAN_CLOSE = 2e-4;
const STEEPEST = 0.1;
/** A step of the loop shorter than this seen along the normal runs along it (upstream MIN_STEP_SLOPE). */
const MIN_STEP_SLOPE = 0.05;
/** Weights against the bending energy, the loop's size being 1. */
const HOLD = 1e8, HOLD_SLOPE = 1e5, PAST = 1e-3;
const GAUSS4: readonly (readonly [number, number])[] = [
  [-0.8611363115940526, 0.3478548451374538],
  [-0.3399810435848563, 0.6521451548625462],
  [0.3399810435848563, 0.6521451548625462],
  [0.8611363115940526, 0.3478548451374538],
];

type P2 = readonly [number, number];
/** One equation: the terms' derivatives (order along u, order along v, factor) of the height at `at` are `value`. */
interface Row {
  readonly at: P2;
  readonly terms: readonly (readonly [number, number, number])[];
  readonly value: number;
  readonly weight: number;
}

/** The B-splines alive at `x` on `spans` equal spans of [0, length]: the first one's number, and their values, first and
 *  second derivatives. */
function basisAt(x: number, spans: number, length: number): { first: number; d: readonly number[][] } {
  const step = length / spans;
  const k = Math.min(Math.max(Math.floor(x / step), 0), spans - 1);
  const knot = (i: number) => Math.min(Math.max(i - DEGREE, 0), spans) * step;
  const s = k + DEGREE;
  // The triangle of values: `n[p][r]` is B-spline s - p + r of degree p (The NURBS Book, A2.2).
  const n: number[][] = [[1]];
  for (let p = 1; p <= DEGREE; p++) {
    const row = new Array<number>(p + 1).fill(0);
    for (let r = 0; r < p; r++) {
      const i = s - p + 1 + r, lo = knot(i), hi = knot(i + p), w = n[p - 1]![r]! / (hi - lo);
      row[r]! += (hi - x) * w;
      row[r + 1]! += (x - lo) * w;
    }
    n.push(row);
  }
  // A derivative of degree p from those of degree p - 1: p·(B(i)/(k(i+p) − k(i)) − B(i+1)/(k(i+p+1) − k(i+1))).
  const derive = (lower: readonly number[], p: number): number[] => {
    const out = new Array<number>(p + 1).fill(0);
    for (let r = 0; r < p; r++) {
      const i = s - p + 1 + r, w = (p * lower[r]!) / (knot(i + p) - knot(i));
      out[r]! -= w;
      out[r + 1]! += w;
    }
    return out;
  };
  return { first: k, d: [n[DEGREE]!, derive(n[DEGREE - 1]!, DEGREE), derive(derive(n[DEGREE - 2]!, DEGREE - 1), DEGREE)] };
}

/** The B-spline heights over a box `[0, size[0]] × [0, size[1]]`, and the least-squares system on their control values. */
class Grid {
  readonly count: P2;
  private readonly along: 0 | 1;
  constructor(readonly size: P2, readonly spans: P2) {
    this.count = [spans[0] + DEGREE, spans[1] + DEGREE];
    // Numbered along the shorter count first, for the narrower band.
    this.along = this.count[0] <= this.count[1] ? 0 : 1;
  }

  private id(i: number, j: number): number {
    return this.along === 0 ? j * this.count[0] + i : i * this.count[1] + j;
  }

  /** The control values that meet `rows` best, or null where the system does not tell them. */
  solve(rows: Iterable<Row>): Float64Array | null {
    const total = this.count[0] * this.count[1];
    const band = DEGREE * Math.min(...this.count) + DEGREE + 1;
    const m = new Float64Array(total * band), rhs = new Float64Array(total);
    for (const row of rows) {
      const u = basisAt(row.at[0], this.spans[0], this.size[0]), v = basisAt(row.at[1], this.spans[1], this.size[1]);
      const ids: number[] = [], cs: number[] = [];
      for (let i = 0; i <= DEGREE; i++) {
        for (let j = 0; j <= DEGREE; j++) {
          let c = 0;
          for (const [du, dv, f] of row.terms) c += f * u.d[du]![i]! * v.d[dv]![j]!;
          ids.push(this.id(u.first + i, v.first + j)), cs.push(c);
        }
      }
      for (let a = 0; a < ids.length; a++) {
        const ca = cs[a]! * row.weight;
        if (ca === 0) continue;
        rhs[ids[a]!]! += ca * row.value;
        for (let b = 0; b < ids.length; b++) {
          const back = ids[a]! - ids[b]!;
          if (back >= 0) m[ids[a]! * band + back]! += ca * cs[b]!;
        }
      }
    }
    // Banded Cholesky, `m[i, back]` the factor's entry (i, i - back).
    for (let i = 0; i < total; i++) {
      for (let back = Math.min(band - 1, i); back >= 0; back--) {
        const j = i - back;
        let sum = m[i * band + back]!;
        for (let k = Math.max(0, i - band + 1); k < j; k++) {
          if (j - k >= band) continue;
          sum -= m[i * band + i - k]! * m[j * band + j - k]!;
        }
        if (back > 0) m[i * band + back] = sum / m[j * band]!;
        else if (!(sum > 0)) return null;
        else m[i * band] = Math.sqrt(sum);
      }
    }
    for (let i = 0; i < total; i++) {
      let sum = rhs[i]!;
      for (let k = Math.max(0, i - band + 1); k < i; k++) sum -= m[i * band + i - k]! * rhs[k]!;
      rhs[i] = sum / m[i * band]!;
    }
    for (let i = total - 1; i >= 0; i--) {
      let sum = rhs[i]!;
      for (let k = i + 1; k < Math.min(total, i + band); k++) sum -= m[k * band + k - i]! * rhs[k]!;
      rhs[i] = sum / m[i * band]!;
    }
    return rhs.every(Number.isFinite) ? rhs : null;
  }

  at(net: Float64Array, q: P2, du = 0, dv = 0): number {
    const u = basisAt(q[0], this.spans[0], this.size[0]), v = basisAt(q[1], this.spans[1], this.size[1]);
    let sum = 0;
    for (let i = 0; i <= DEGREE; i++) for (let j = 0; j <= DEGREE; j++) sum += u.d[du]![i]! * v.d[dv]![j]! * net[this.id(u.first + i, v.first + j)]!;
    return sum;
  }

  /** The knot average of control value `i` along direction `way`: control points there make the plane itself. */
  greville(way: 0 | 1, i: number): number {
    const step = this.size[way] / this.spans[way];
    let sum = 0;
    for (let k = 1; k <= DEGREE; k++) sum += Math.min(Math.max(i + k - DEGREE, 0), this.spans[way]) * step;
    return sum / DEGREE;
  }

  value(net: Float64Array, i: number, j: number): number {
    return net[this.id(i, j)]!;
  }

  /** Four Gauss points a span each way, with their weight. */
  *lattice(): Generator<{ at: P2; share: number }> {
    const [hu, hv] = [this.size[0] / this.spans[0], this.size[1] / this.spans[1]];
    for (let i = 0; i < this.spans[0]; i++) {
      for (let j = 0; j < this.spans[1]; j++) {
        for (const [x, wx] of GAUSS4) for (const [y, wy] of GAUSS4) yield { at: [(i + 0.5 + x / 2) * hu, (j + 0.5 + y / 2) * hv], share: (wx * wy * hu * hv) / 4 };
      }
    }
  }
}

function inside(q: P2, loop: readonly P2[]): boolean {
  let odd = false;
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    const [a, b] = [loop[i]!, loop[j]!];
    if (a[1] > q[1] !== b[1] > q[1] && q[0] < ((b[0] - a[0]) * (q[1] - a[1])) / (b[1] - a[1]) + a[0]) odd = !odd;
  }
  return odd;
}

/** Whether two steps of the loop that are not neighbours cross. */
function crossesItself(loop: readonly P2[]): boolean {
  const side = (a: P2, b: P2, c: P2) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const n = loop.length;
  for (let i = 0; i < n; i++) {
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const [a, b, c, d] = [loop[i]!, loop[i + 1]!, loop[j]!, loop[(j + 1) % n]!];
      if (side(a, b, c) > 0 !== side(a, b, d) > 0 && side(c, d, a) > 0 !== side(c, d, b) > 0) return true;
    }
  }
  return false;
}

/** How many corners the loop has: places between two of its sides where it turns by more than 20 degrees. */
export function rimCorners(rim: readonly RimPoint[]): number {
  return rim.filter((r, i) => {
    const before = rim[(i + rim.length - 1) % rim.length]!, after = rim[(i + 1) % rim.length]!;
    return before.side !== r.side && dot(unit(sub(r.at, before.at)), unit(sub(after.at, r.at))) < Math.cos(Math.PI / 9);
  }).length;
}

/** The plane of a loop: its middle, its normal (turned so that its largest component is positive, upstream loop_frame) and
 *  two directions in it. */
function loopPlane(points: readonly Vec3[]): { c: Vec3; a: Vec3; b: Vec3; n: Vec3 } | null {
  const c = points.reduce<Vec3>((s, p) => add(s, p, 1 / points.length), [0, 0, 0]);
  let area: Vec3 = [0, 0, 0];
  points.forEach((p, i) => (area = add(area, cross(sub(p, c), sub(points[(i + 1) % points.length]!, c)))));
  if (!(Math.hypot(...area) > 1e-12 * Math.max(...points.map((p) => dot(sub(p, c), sub(p, c)))))) return null;
  const m = unit(area);
  const largest = m.reduce((x, y) => (Math.abs(y) > Math.abs(x) ? y : x), 0);
  const n: Vec3 = largest < 0 ? [-m[0], -m[1], -m[2]] : m;
  const a = unit(cross(n, Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
  return { c, a, b: cross(n, a), n };
}

/** A loop laid on its plane, in units of its own size (its box's diagonal there), over its box with a margin round it.
 *  Null where the loop crosses itself seen along the plane's normal, or runs along the normal. */
interface Laid {
  readonly plane: { readonly c: Vec3; readonly a: Vec3; readonly b: Vec3; readonly n: Vec3 };
  readonly size: number;
  readonly box: P2;
  /** The box's first corner in the plane (mm). */
  readonly from: P2;
  readonly place: (p: Vec3) => { q: P2; z: number };
  readonly loop: readonly { q: P2; z: number }[];
  readonly outline: readonly P2[];
  /** The length of the loop's step that starts at point `i`. */
  readonly share: (i: number) => number;
}

function laid(points: readonly Vec3[]): Laid | null {
  const plane = points.length >= 8 ? loopPlane(points) : null;
  if (!plane) return null;
  const { c, a, b, n } = plane;
  const flat = points.map((p): P2 => [dot(sub(p, c), a), dot(sub(p, c), b)]);
  const [lo0, lo1] = [0, 1].map((k) => Math.min(...flat.map((q) => q[k]!))) as [number, number];
  const [hi0, hi1] = [0, 1].map((k) => Math.max(...flat.map((q) => q[k]!))) as [number, number];
  const size = Math.hypot(hi0 - lo0, hi1 - lo1);
  for (let i = 0; i < points.length; i++) {
    const [p, q] = [flat[i]!, flat[(i + 1) % points.length]!];
    const step = sub(points[(i + 1) % points.length]!, points[i]!);
    if (Math.hypot(q[0] - p[0], q[1] - p[1]) < MIN_STEP_SLOPE * Math.hypot(...step)) return null;
  }
  if (crossesItself(flat)) return null;
  const margin = 0.02 * size;
  const [o0, o1] = [lo0 - margin, lo1 - margin];
  const place = (p: Vec3): { q: P2; z: number } => {
    const d = sub(p, c);
    return { q: [(dot(d, a) - o0) / size, (dot(d, b) - o1) / size], z: dot(d, n) / size };
  };
  const box: P2 = [(hi0 - lo0 + 2 * margin) / size, (hi1 - lo1 + 2 * margin) / size];
  const loop = points.map(place);
  const outline = loop.map((x) => x.q);
  const share = (i: number) => {
    const [p, q] = [outline[i]!, outline[(i + 1) % outline.length]!];
    return Math.hypot(q[0] - p[0], q[1] - p[1]);
  };
  return { plane, size, box, from: [o0, o1], place, loop, outline, share };
}

const gridOver = (box: P2, level: number) => new Grid(box, box.map((x) => Math.min(MAX_SPANS, Math.max(4, Math.round((level * x) / Math.min(...box))))) as unknown as P2);

/** How far a crown lifts the point of a loop's fill at `p`, of 1 at the top: the loop's own rise, nought outside it. Null
 *  where the loop can't be laid on its plane. */
export function loopRise(points: readonly Vec3[]): ((p: Vec3) => number) | null {
  const on = laid(points);
  if (!on) return null;
  const grid = gridOver(on.box, 16);
  const dome = raised(grid, latticeOf(grid, on.outline), on.outline, on.share);
  return dome && ((p) => {
    const { q } = on.place(p);
    return inside(q, on.outline) ? Math.max(0, grid.at(dome, q)) : 0;
  });
}

const latticeOf = (grid: Grid, outline: readonly P2[]) => [...grid.lattice()].map((x) => ({ ...x, within: inside(x.at, outline) }));

/** The loop `rim` filled by a height field over its plane that passes through the points `through`, its middle raised by
 *  `crown` times the loop's size (its box's diagonal in that plane) along the plane's normal. Null where no height field
 *  can: seen along the normal the loop crosses itself or runs along it, a face to be tangent to stands square to the
 *  plane, or a point lies outside the loop. */
export function heightFill(rim: readonly RimPoint[], through: readonly Vec3[], crown: number): HeightFill | null {
  const on = laid(rim.map((r) => r.at));
  if (!on) return null;
  const { plane: { c, a, b, n }, size, box, from: [o0, o1], place, loop, outline, share } = on;
  const slopes: ({ u: number; v: number } | null)[] = [];
  for (const [i, r] of rim.entries()) {
    if (!r.normal) {
      slopes.push(null);
      continue;
    }
    const up = dot(r.normal, n);
    if (Math.abs(up) < STEEPEST) return null;
    // Beside a corner between two sides the faces disagree: neither slope is asked there.
    const near = [-2, -1, 1, 2].some((k) => rim[(i + k + rim.length) % rim.length]!.side !== r.side);
    slopes.push(near ? null : { u: -dot(r.normal, a) / up, v: -dot(r.normal, b) / up });
  }
  const pass = through.map(place);
  if (pass.some((x) => !inside(x.q, outline))) return null;

  let best: { grid: Grid; net: Float64Array; gap: number; lean: number; off: number } | null = null;
  for (const level of LEVELS) {
    const grid = gridOver(box, level);
    const lattice = latticeOf(grid, outline);
    const plain = grid.solve((function* (): Generator<Row> {
      for (const { at, share: w, within } of lattice) {
        const weight = within ? w : PAST * w;
        yield { at, terms: [[2, 0, 1]], value: 0, weight };
        yield { at, terms: [[1, 1, 1]], value: 0, weight: 2 * weight };
        yield { at, terms: [[0, 2, 1]], value: 0, weight };
      }
      for (const [i, { q, z }] of loop.entries()) {
        yield { at: q, terms: [[0, 0, 1]], value: z, weight: HOLD * share(i) };
        const s = slopes[i];
        if (!s) continue;
        yield { at: q, terms: [[1, 0, 1]], value: s.u, weight: HOLD_SLOPE * share(i) };
        yield { at: q, terms: [[0, 1, 1]], value: s.v, weight: HOLD_SLOPE * share(i) };
      }
      for (const { q, z } of pass) yield { at: q, terms: [[0, 0, 1]], value: z, weight: HOLD };
    })());
    if (!plain) continue;
    let net = plain;
    if (crown !== 0) {
      const dome = raised(grid, lattice, outline, share);
      if (!dome) continue;
      net = plain.map((x, i) => x + crown * dome[i]!);
    }
    let gap = 0, lean = 0;
    loop.forEach(({ q, z }, i) => {
      gap = Math.max(gap, Math.abs(grid.at(net, q) - z));
      const s = slopes[i];
      if (!s) return;
      const [x, y] = [grid.at(net, q, 1, 0), grid.at(net, q, 0, 1)];
      const cos = (1 + x * s.u + y * s.v) / Math.sqrt((1 + x * x + y * y) * (1 + s.u * s.u + s.v * s.v));
      lean = Math.max(lean, Math.acos(Math.min(1, cos)));
    });
    // Finer only while that brings it closer: at least twice.
    const off = Math.max(gap / CLOSE, lean / LEAN_CLOSE), was = best ? best.off : Infinity;
    if (off < was) best = { grid, net, gap, lean, off };
    if (off <= 1 || off > was / 2) break;
  }
  if (!best) return null;
  const { grid, net } = best;
  const at = (u: number, v: number, h: number): Vec3 => add(add(add(c, a, o0 + u * size), b, o1 + v * size), n, h * size);
  return {
    poles: Array.from({ length: grid.count[0] }, (_, i) => Array.from({ length: grid.count[1] }, (_, j) => at(grid.greville(0, i), grid.greville(1, j), grid.value(net, i, j)))),
    degree: DEGREE,
    knots: [0, 1].map((k) => Array.from({ length: grid.spans[k]! + 1 }, (_, i) => (i * grid.size[k]! * size) / grid.spans[k]!)) as [number[], number[]],
    normal: n,
    gap: best.gap * size,
    lean: best.lean,
  };
}

/** The control values of the rise `(φ / max φ)²` on `grid`: `φ` solves `Δφ = −1` inside the outline and is nought along
 *  it. The rise and its slope are held at nought along the outline; past it, lightly, so is the rise. */
function raised(grid: Grid, lattice: readonly { at: P2; share: number; within: boolean }[], outline: readonly P2[], share: (i: number) => number): Float64Array | null {
  const bend = function* (at: P2, weight: number): Generator<Row> {
    yield { at, terms: [[2, 0, 1]], value: 0, weight };
    yield { at, terms: [[1, 1, 1]], value: 0, weight: 2 * weight };
    yield { at, terms: [[0, 2, 1]], value: 0, weight };
  };
  const phi = grid.solve((function* (): Generator<Row> {
    for (const { at, share: w, within } of lattice) {
      if (within) yield { at, terms: [[2, 0, 1], [0, 2, 1]], value: -1, weight: w };
      yield* bend(at, 1e-6 * w);
    }
    for (const [i, q] of outline.entries()) yield { at: q, terms: [[0, 0, 1]], value: 0, weight: 1e4 * share(i) };
  })());
  if (!phi) return null;
  // The top: from the highest lattice point, closing in.
  let top = -Infinity, where: P2 = [0, 0];
  for (const { at, within } of lattice) {
    const h = within ? grid.at(phi, at) : -Infinity;
    if (h > top) (top = h), (where = at);
  }
  for (let reach = 1 / 32; reach > 1e-6; ) {
    const next = ([[reach, 0], [-reach, 0], [0, reach], [0, -reach]] as const).map(([x, y]): P2 => [where[0] + x, where[1] + y]).filter((q) => inside(q, outline));
    const better = next.map((q) => [grid.at(phi, q), q] as const).reduce((m, x) => (x[0] > m[0] ? x : m), [top, where] as const);
    if (better[0] > top) [top, where] = better;
    else reach /= 2;
  }
  if (!(top > 0)) return null;
  return grid.solve((function* (): Generator<Row> {
    for (const { at, share: w, within } of lattice) {
      if (within) yield { at, terms: [[0, 0, 1]], value: Math.max(0, grid.at(phi, at) / top) ** 2, weight: 1e4 * w };
      else yield { at, terms: [[0, 0, 1]], value: 0, weight: w };
      yield* bend(at, within ? 1e-8 * w : 1e-5 * w);
    }
    for (const [i, q] of outline.entries()) {
      yield { at: q, terms: [[0, 0, 1]], value: 0, weight: HOLD * share(i) };
      yield { at: q, terms: [[1, 0, 1]], value: 0, weight: HOLD_SLOPE * share(i) };
      yield { at: q, terms: [[0, 1, 1]], value: 0, weight: HOLD_SLOPE * share(i) };
    }
  })());
}
