// sketch.fit_curves_to_section: the curves in which a sketch's plane cuts a body, joined into contours, and as few sketch
// curves as keep to them within a tolerance. Stands for solidcraft's fit_section (crates/engine/src/cmd/sketch_project.rs at
// ca999a7d371d45aae4e5380d6d927442a1d949fd, MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md), which
// links the section and breaks the link at once.
//
// Where NuoCAD differs: solidcraft guesses the smooth surface a mesh was made from and lays its crossings on that. Here the
// places where the plane cuts the mesh's edges are what the curves keep to, and how far they leave the flat facets between
// those places is told apart. How far a fit is from its section is measured, both ways, and can be measured again later.
//
// What is fitted is recorded with the step, so nothing here calls Math.sin, cos, atan2 or hypot, which JavaScript engines
// round differently.

import type { Vec2 } from "../kernel/types.js";
import { fitBeziersMode, len, MAX_SPLINE_POINTS } from "./curves.js";
import { fitWithinTolerance } from "./toleranceFit.js";

/** A Bézier piece, rational with `weights`. */
export interface BezierPiece {
  readonly points: readonly Vec2[];
  readonly weights?: readonly number[];
}

/** A piece of a section on the sketch's plane, from its start to its end. `facets`: where a mesh's edges are cut, one after
 *  another. */
export type SectionPiece =
  | { readonly kind: "line"; readonly a: Vec2; readonly b: Vec2 }
  | { readonly kind: "arc"; readonly c: Vec2; readonly a: Vec2; readonly b: Vec2; readonly ccw: boolean }
  | { readonly kind: "circle"; readonly c: Vec2; readonly r: number }
  | { readonly kind: "free"; readonly beziers: readonly BezierPiece[] }
  | { readonly kind: "facets"; readonly points: readonly Vec2[] };

/** A curve of a section between two places where it may meet others, each known by a name. */
export interface SectionEdge {
  readonly from: string;
  readonly to: string;
  readonly piece: SectionPiece;
}

/** Pieces that run end to end, from the place `from` to `to`, which are one place for a closed contour. */
export interface SectionContour {
  readonly closed: boolean;
  readonly from: string;
  readonly to: string;
  readonly pieces: readonly SectionPiece[];
}

/** A sketch curve to draw. An arc runs counter-clockwise from `a` to `b`. */
export type FittedCurve =
  | { readonly kind: "line"; readonly a: Vec2; readonly b: Vec2 }
  | { readonly kind: "arc"; readonly c: Vec2; readonly a: Vec2; readonly b: Vec2; readonly back: boolean }
  | { readonly kind: "circle"; readonly c: Vec2; readonly r: number }
  | { readonly kind: "ellipse"; readonly c: Vec2; readonly major: Vec2; readonly r: number }
  | { readonly kind: "spline"; readonly points: readonly Vec2[]; readonly periodic: boolean };

export const FIT_CURVES = ["auto", "arcs", "splines"] as const;
export type FitCurves = (typeof FIT_CURVES)[number];

/** The most curves one call draws, and the most arcs one contour joins: each adds four unknowns to a group that the solver
 *  takes as one, up to 4,000 (drawing.ts SOLVER_MAX_GROUP_UNKNOWNS). */
export const MAX_FITTED_CURVES = 2000;
const MAX_JOINED_ARCS = 900;
/** The most places a free curve is followed at. */
const MAX_OUTLINE = 10_000;
/** A chord longer than this part of the radius stands for a turn of more than 25 degrees: corners, not a round that was cut
 *  into facets (2·sin 12.5°). */
const LONGEST_FACET = 0.4328792278762058;
/** The cosine of that turn, and of the one (1 degree) under which two free curves run on into each other. */
const CORNER = 0.9063077870366499, SMOOTH = 0.9998476951563913;
/** Two pieces this close to one line or one circle are one (mm). */
const SAME = 1e-7;

const sub = (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]];
const dot = (a: Vec2, b: Vec2) => a[0] * b[0] + a[1] * b[1];
const cross = (a: Vec2, b: Vec2) => a[0] * b[1] - a[1] * b[0];
const apart = (a: Vec2, b: Vec2) => len(a[0] - b[0], a[1] - b[1]);
const mid = (a: Vec2, b: Vec2): Vec2 => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];

function reversed(p: SectionPiece): SectionPiece {
  switch (p.kind) {
    case "circle": return p;
    case "line": return { kind: "line", a: p.b, b: p.a };
    case "arc": return { ...p, a: p.b, b: p.a, ccw: !p.ccw };
    case "facets": return { kind: "facets", points: [...p.points].reverse() };
    case "free": return { kind: "free", beziers: [...p.beziers].reverse().map((b) => ({ points: [...b.points].reverse(), ...(b.weights ? { weights: [...b.weights].reverse() } : {}) })) };
  }
}

/** The edges end to end as contours: a contour ends where its curve ends, or where more than two curves meet. */
export function contoursOf(edges: readonly SectionEdge[]): SectionContour[] {
  const at = new Map<string, number[]>();
  edges.forEach((e, i) => {
    for (const n of [e.from, e.to]) at.set(n, [...(at.get(n) ?? []), i]);
  });
  const used = new Uint8Array(edges.length), out: SectionContour[] = [];
  const walk = (i: number, from: string) => {
    const pieces: SectionPiece[] = [];
    let here = from, next: number | undefined = i;
    while (next !== undefined) {
      const e: SectionEdge = edges[next]!;
      used[next] = 1;
      pieces.push(e.from === here ? e.piece : reversed(e.piece));
      here = e.from === here ? e.to : e.from;
      const meet: number[] = at.get(here)!;
      next = meet.length === 2 && here !== from ? meet.find((k) => !used[k]) : undefined;
    }
    out.push({ closed: here === from, from, to: here, pieces });
  };
  for (const [n, meet] of at) if (meet.length !== 2) for (const i of meet) if (!used[i]) walk(i, n);
  edges.forEach((e, i) => { if (!used[i]) walk(i, e.from); });
  return out;
}

/** The direction a free piece starts or ends in. */
function heading(b: BezierPiece, end: boolean): Vec2 {
  const p = end ? [...b.points].reverse() : b.points;
  const k = p.findIndex((q) => apart(q, p[0]!) > 1e-9), q = p[k < 0 ? 0 : k]!, d = end ? sub(p[0]!, q) : sub(q, p[0]!), l = len(d[0], d[1]);
  return l > 0 ? [d[0] / l, d[1] / l] : [0, 0];
}

/** `p` and then `q` as one piece, where they are one line, one circle, one smooth curve or one run of facets. */
function joined(p: SectionPiece, q: SectionPiece): SectionPiece | null {
  if (p.kind === "line" && q.kind === "line") {
    const d = sub(q.b, p.a), l = len(d[0], d[1]);
    return l > SAME && Math.abs(cross(d, sub(p.b, p.a))) / l <= SAME && dot(sub(p.b, p.a), sub(q.b, q.a)) > 0 ? { kind: "line", a: p.a, b: q.b } : null;
  }
  if (p.kind === "arc" && q.kind === "arc") {
    const r = apart(p.a, p.c);
    if (p.ccw !== q.ccw || apart(p.c, q.c) > SAME || Math.abs(apart(q.b, p.c) - r) > SAME) return null;
    return apart(p.a, q.b) <= SAME ? { kind: "circle", c: p.c, r } : { ...p, b: q.b };
  }
  if (p.kind === "facets" && q.kind === "facets") return { kind: "facets", points: [...p.points, ...q.points.slice(1)] };
  if (p.kind === "free" && q.kind === "free") return dot(heading(p.beziers.at(-1)!, true), heading(q.beziers[0]!, false)) >= SMOOTH ? { kind: "free", beziers: [...p.beziers, ...q.beziers] } : null;
  return null;
}

/** A contour with each line, circle and smooth curve whole, and a closed one that starts between two of them. */
export function whole(c: SectionContour): SectionPiece[] {
  let facets: Vec2[] | null = null;
  const out: SectionPiece[] = [];
  for (const q of c.pieces) {
    // A mesh gives thousands of facets: they are put in one list, not in a new one each.
    if (q.kind === "facets" && facets) { for (const x of q.points.slice(1)) facets.push(x); continue; }
    if (q.kind === "facets") { out.push({ kind: "facets", points: (facets = [...q.points]) }); continue; }
    const one = out.length ? joined(out.at(-1)!, q) : null;
    if (one) out[out.length - 1] = one;
    else out.push(q);
  }
  if (c.closed && out.length > 1) {
    const one = joined(out.at(-1)!, out[0]!);
    if (one) out.pop(), (out[0] = one);
  }
  return out;
}

// ---- Places along a curve -------------------------------------------------------------------------------------------

function halves(b: BezierPiece): [BezierPiece, BezierPiece] {
  // In homogeneous coordinates, which halve as any polynomial does.
  let row = b.points.map((p, i): [number, number, number] => { const w = b.weights?.[i] ?? 1; return [p[0] * w, p[1] * w, w]; });
  const left = [row[0]!], right = [row.at(-1)!];
  while (row.length > 1) {
    row = row.slice(1).map((q, i) => { const p = row[i]!; return [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, (p[2] + q[2]) / 2]; });
    left.push(row[0]!), right.unshift(row.at(-1)!);
  }
  const back = (r: [number, number, number][]): BezierPiece => ({ points: r.map(([x, y, w]): Vec2 => [x / w, y / w]), ...(b.weights ? { weights: r.map((x) => x[2]) } : {}) });
  return [back(left), back(right)];
}

/** Points along `b`, past its start, whose chords the curve leaves by at most `gap`: a curve lies within the hull of its
 *  control points. */
function along(b: BezierPiece, gap: number, most: number, out: Vec2[], depth = 0): void {
  const a = b.points[0]!, z = b.points.at(-1)!;
  const flat = b.points.every((p) => toSegment(p, a, z) <= gap);
  if (out.length > most) throw new RangeError(`the section needs more than ${most.toLocaleString("en-US")} places to be followed within the tolerance: give a larger \`tolerance\``);
  if (flat || depth >= 24) { out.push(z); return; }
  const [l, r] = halves(b);
  along(l, gap, most, out, depth + 1), along(r, gap, most, out, depth + 1);
}

/** The distance from `p` to the line from `a` to `b`. */
function toSegment(p: Vec2, a: Vec2, b: Vec2): number {
  const d = sub(b, a), l2 = dot(d, d), t = l2 > 0 ? Math.max(0, Math.min(1, dot(sub(p, a), d) / l2)) : 0;
  return len(p[0] - a[0] - t * d[0], p[1] - a[1] - t * d[1]);
}

/** Quarter turns or less of a circle about `c` from `a`, counter-clockwise, to `b` (all the way round when absent). */
function quarters(c: Vec2, a: Vec2, b?: Vec2): BezierPiece[] {
  const out: BezierPiece[] = [];
  let u = sub(a, c);
  const end = b && sub(b, c);
  for (let k = 0; k < 4; k++) {
    const v: Vec2 = [-u[1], u[0]], stop = end && dot(end, u) >= 0 && cross(u, end) > 0;
    const w = stop ? end : v, s = mid(u, w), m2 = dot(s, s), r2 = dot(u, u);
    // The tangents at both ends meet at this multiple of the chord's middle, and the middle weighs cos(half the turn).
    const apex: Vec2 = [(s[0] * r2) / m2, (s[1] * r2) / m2];
    out.push({ points: [[c[0] + u[0], c[1] + u[1]], [c[0] + apex[0], c[1] + apex[1]], stop ? b! : [c[0] + w[0], c[1] + w[1]]], weights: [1, Math.sqrt(m2 / r2), 1] });
    if (stop) break;
    u = v;
  }
  return out;
}

/** Points along a piece, its ends among them, whose chords it leaves by at most `gap`; a mesh's facets as they are. */
export function outline(p: SectionPiece, gap: number, most = MAX_OUTLINE): Vec2[] {
  switch (p.kind) {
    case "line": return [p.a, p.b];
    case "facets": return [...p.points];
    case "circle": case "arc": {
      const beziers = p.kind === "circle" ? quarters(p.c, [p.c[0] + p.r, p.c[1]]) : p.ccw ? quarters(p.c, p.a, p.b) : quarters(p.c, p.b, p.a);
      const out = outline({ kind: "free", beziers }, gap, most);
      return p.kind === "arc" && !p.ccw ? out.reverse() : out;
    }
    case "free": {
      const out: Vec2[] = [p.beziers[0]!.points[0]!];
      for (const b of p.beziers) along(b, gap, most, out);
      return out;
    }
  }
}

/** What outline gives for what is drawn, as a piece of a section. */
export function pieceOf(f: FittedCurve): SectionPiece {
  switch (f.kind) {
    case "line": case "circle": return f;
    case "arc": return { kind: "arc", c: f.c, a: f.a, b: f.b, ccw: true };
    case "ellipse": {
      const u = sub(f.major, f.c), a = len(u[0], u[1]), v: Vec2 = [(-u[1] / a) * f.r, (u[0] / a) * f.r];
      const turned = quarters([0, 0], [1, 0]).map((b) => ({ weights: b.weights!, points: b.points.map(([x, y]): Vec2 => [f.c[0] + x * u[0] + y * v[0], f.c[1] + x * u[1] + y * v[1]]) }));
      return { kind: "free", beziers: turned };
    }
    case "spline": return { kind: "free", beziers: fitBeziersMode(f.periodic ? [...f.points, f.points[0]!] : f.points, f.periodic).map((points) => ({ points })) };
  }
}

/** The lengths of runs of points, added. */
export const lengthOf = (runs: readonly (readonly Vec2[])[]): number => runs.reduce((s, r) => s + r.reduce((l, p, i) => (i ? l + apart(p, r[i - 1]!) : l), 0), 0);

// ---- Distances ------------------------------------------------------------------------------------------------------

/** Runs of points joined by lines, kept in cells so that the one nearest to a place is found without reading them all. */
export class Nearest {
  private readonly segments: (readonly [Vec2, Vec2])[] = [];
  private readonly cells = new Map<string, number[]>();
  private readonly size: number;
  private readonly low: Vec2;
  private readonly high: Vec2;
  constructor(runs: readonly (readonly Vec2[])[]) {
    for (const r of runs) for (let i = 1; i < r.length; i++) this.segments.push([r[i - 1]!, r[i]!]);
    let low: Vec2 = [Infinity, Infinity], high: Vec2 = [-Infinity, -Infinity];
    for (const [a, b] of this.segments) for (const p of [a, b]) low = [Math.min(low[0], p[0]), Math.min(low[1], p[1])], high = [Math.max(high[0], p[0]), Math.max(high[1], p[1])];
    this.low = low, this.high = high;
    this.size = Math.max(high[0] - low[0], high[1] - low[1], 1e-9) / Math.max(1, Math.min(256, Math.ceil(Math.sqrt(this.segments.length))));
    this.segments.forEach(([a, b], k) => {
      const [x0, x1] = [this.cell(Math.min(a[0], b[0]), 0), this.cell(Math.max(a[0], b[0]), 0)], [y0, y1] = [this.cell(Math.min(a[1], b[1]), 1), this.cell(Math.max(a[1], b[1]), 1)];
      for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
        const key = `${x},${y}`, list = this.cells.get(key);
        if (list) list.push(k);
        else this.cells.set(key, [k]);
      }
    });
  }
  private cell(v: number, axis: 0 | 1): number {
    return Math.floor((v - this.low[axis]) / this.size);
  }
  /** The distance from `p` to the nearest of them; Infinity when there are none. */
  to(p: Vec2): number {
    if (!this.segments.length) return Infinity;
    // From outside, the search starts at the nearest place of the box, and adds what that is away.
    const q: Vec2 = [Math.max(this.low[0], Math.min(this.high[0], p[0])), Math.max(this.low[1], Math.min(this.high[1], p[1]))];
    const out = apart(p, q), cx = this.cell(q[0], 0), cy = this.cell(q[1], 1);
    let best = Infinity;
    for (let ring = 0; ring <= 258; ring++) {
      // What lies in this ring or past it is at least so far from `q`, and `p` is `out` from there.
      if (best <= (ring - 1) * this.size - out) break;
      for (let x = cx - ring; x <= cx + ring; x++) for (let y = cy - ring; y <= cy + ring; y += Math.abs(x - cx) === ring ? 1 : Math.max(1, 2 * ring)) {
        for (const k of this.cells.get(`${x},${y}`) ?? []) best = Math.min(best, toSegment(p, ...this.segments[k]!));
      }
    }
    return best;
  }
}

export interface Farthest { readonly mm: number; readonly at: Vec2 }

/** The place along `runs`, at their points and between them where those are far apart, that is farthest from `others`. */
export function farthestFrom(runs: readonly (readonly Vec2[])[], others: Nearest, points = false): Farthest {
  const step = points ? Infinity : lengthOf(runs) / 512;
  let best: Farthest = { mm: 0, at: runs[0]?.[0] ?? [0, 0] };
  const see = (at: Vec2) => { const mm = others.to(at); if (mm > best.mm) best = { mm, at }; };
  for (const r of runs) r.forEach((p, i) => {
    see(p);
    const q = r[i + 1], n = q ? Math.min(512, Math.ceil(apart(p, q) / step)) : 0;
    for (let k = 1; k < n; k++) see([p[0] + ((q![0] - p[0]) * k) / n, p[1] + ((q![1] - p[1]) * k) / n]);
  });
  return best;
}

// ---- Fitting --------------------------------------------------------------------------------------------------------

/** The circle that is nearest to points in the sense of least squares; null when they lie on a line. */
function circleThrough(points: readonly Vec2[]): { c: Vec2; r: number } | null {
  const n = points.length, o: Vec2 = [points.reduce((s, p) => s + p[0], 0) / n, points.reduce((s, p) => s + p[1], 0) / n];
  let xx = 0, xy = 0, yy = 0, xz = 0, yz = 0, zz = 0;
  for (const p of points) {
    const x = p[0] - o[0], y = p[1] - o[1], z = x * x + y * y;
    xx += x * x, xy += x * y, yy += y * y, xz += x * z, yz += y * z, zz += z;
  }
  const d = 2 * (xx * yy - xy * xy);
  if (!(d > 1e-12 * zz * zz)) return null;
  const x = (xz * yy - yz * xy) / d, y = (yz * xx - xz * xy) / d;
  return { c: [o[0] + x, o[1] + y], r: Math.sqrt(x * x + y * y + zz / n) };
}

/** The ellipse whose equation five places spread over `points` give; null when they give none. */
function ellipseThrough(points: readonly Vec2[]): { c: Vec2; major: Vec2; r: number } | null {
  const n = points.length, size = points.reduce((s, p) => Math.max(s, apart(p, points[0]!)), 0);
  if (n < 12 || !(size > 0)) return null;
  const o = points[0]!, rows = [0, 1, 2, 3, 4].map((k) => points[Math.floor((k * n) / 5)]!).map((p) => { const x = (p[0] - o[0]) / size, y = (p[1] - o[1]) / size; return [x * x, 2 * x * y, y * y, 2 * x, 2 * y, 1]; });
  // The first place is the origin, so the equation has no constant: A = 1 - C leaves four unknowns for the other four.
  const a = rows.slice(1).map((r) => [r[1]!, r[2]! - r[0]!, r[3]!, r[4]!, -r[0]!]);
  for (let i = 0; i < 4; i++) {
    const p = a.slice(i).reduce((best, r, k) => (Math.abs(r[i]!) > Math.abs(a[best]![i]!) ? i + k : best), i);
    [a[i], a[p]] = [a[p]!, a[i]!];
    if (!(Math.abs(a[i]![i]!) > 1e-12)) return null;
    for (let j = 0; j < 4; j++) if (j !== i) { const f = a[j]![i]! / a[i]![i]!; for (let k = i; k < 5; k++) a[j]![k]! -= f * a[i]![k]!; }
  }
  const [B, C, D, E] = a.map((r, i) => r[4]! / r[i]!) as [number, number, number, number], A = 1 - C, det = A * C - B * B;
  if (!(det > 1e-9)) return null;
  const x = (B * E - C * D) / det, y = (B * D - A * E) / det, f = -(D * x + E * y);
  const h = (A + C) / 2, g = len((A - C) / 2, B), least = h - g;
  if (!(f > 0 && least > 0)) return null;
  // Along the long axis the form is least.
  const u: Vec2 = Math.abs(least - A) > Math.abs(least - C) ? [B, least - A] : [least - C, B], l = len(u[0], u[1]), way: Vec2 = l > 1e-15 ? [u[0] / l, u[1] / l] : [1, 0];
  const long = Math.sqrt(f / least) * size, c: Vec2 = [o[0] + x * size, o[1] + y * size];
  return { c, major: [c[0] + way[0] * long, c[1] + way[1] * long], r: Math.sqrt(f / (h + g)) * size };
}

/** Whether points run along the line from the first to the last, within `tol` of it. */
function onLine(p: readonly Vec2[], i: number, j: number, tol: number): boolean {
  const a = p[i]!, d = sub(p[j]!, a), l = len(d[0], d[1]);
  if (!(l > tol)) return j === i + 1;
  let before = 0;
  for (let k = i + 1; k < j; k++) {
    const q = sub(p[k]!, a), t = dot(q, d) / l;
    if (Math.abs(cross(d, q)) / l > tol || t < before - tol || t > l + tol) return false;
    before = Math.max(before, t);
  }
  return true;
}

/** The arc from the `i`th point to the `j`th that keeps the points between within `tol`, each past the one before. */
function arcOver(p: readonly Vec2[], i: number, j: number, tol: number, facets: boolean): FittedCurve | null {
  const a = p[i]!, b = p[j]!, d = sub(b, a), l = len(d[0], d[1]);
  if (!(l > 1e-9) || j - i < 3) return null;
  const m = mid(a, b), n: Vec2 = [-d[1] / l, d[0] / l];
  // Its centre is on the line square to the chord's middle, as far up as the points ask for on average.
  let vv = 0, hv = 0;
  for (let k = i + 1; k < j; k++) {
    const q = sub(p[k]!, m), v = dot(q, n);
    vv += v * v, hv += (v * (dot(q, q) - (l * l) / 4)) / 2;
  }
  if (!(vv > 1e-18)) return null;
  const h = hv / vv, c: Vec2 = [m[0] + n[0] * h, m[1] + n[1] * h], r = apart(a, c);
  if (!(r < 1e6)) return null;
  const turn = Math.sign(cross(sub(p[i + 1]!, c), sub(p[i]!, c))) * -1;
  let side = 0;
  for (let k = i; k < j; k++) {
    const u = sub(p[k]!, c), v = sub(p[k + 1]!, c);
    if (k > i && Math.abs(len(u[0], u[1]) - r) > tol) return null;
    if (cross(u, v) * turn <= 0 || (facets && apart(p[k]!, p[k + 1]!) > LONGEST_FACET * r)) return null;
    // An arc lies on one side of its chord.
    const s = dot(sub(p[k]!, m), n);
    if (k > i && Math.abs(s) > tol) {
      if (side && Math.sign(s) !== side) return null;
      side = Math.sign(s);
    }
  }
  return turn > 0 ? { kind: "arc", c, a, b, back: false } : { kind: "arc", c, a: b, b: a, back: true };
}

/** The farthest `j` up to `end` for which `ok` holds, looked for in doubling steps from `least` and then between them. */
function reach(i: number, least: number, end: number, ok: (j: number) => boolean): number {
  let good = -1, bad = end + 1;
  for (let step = least; ; step *= 2) {
    const j = Math.min(i + step, end);
    if (ok(j)) good = j;
    else if (good >= 0 || step > 64) { bad = j; break; }
    if (j === end) { if (good !== end) bad = end; break; }
  }
  while (good >= 0 && bad - good > 1) { const k = (good + bad) >> 1; if (ok(k)) good = k; else bad = k; }
  return good;
}

/** Lines and arcs over a run of points, each as long as the tolerance lets it be. */
function linesAndArcs(p: readonly Vec2[], tol: number, facets: boolean): FittedCurve[] {
  const out: FittedCurve[] = [], end = p.length - 1;
  for (let i = 0; i < end; ) {
    const line = reach(i, 1, end, (j) => onLine(p, i, j, tol)), arc = end - i >= 3 ? reach(i, 3, end, (j) => arcOver(p, i, j, tol, facets) !== null) : -1;
    // An arc that only takes one point more than a line is that line, seen through the tolerance.
    const j = arc > line + 1 ? arc : Math.max(line, i + 1);
    out.push(j === arc && arc > line + 1 ? arcOver(p, i, j, tol, facets)! : { kind: "line", a: p[i]!, b: p[j]! });
    i = j;
  }
  return out;
}

/** linesAndArcs with the smallest tolerance that needs no more curves than the one allowed: as few curves as it lets, and of
 *  those the nearest. */
function fewest(p: readonly Vec2[], tol: number, facets: boolean): FittedCurve[] {
  const most = linesAndArcs(p, tol, facets);
  for (const part of [1 / 256, 1 / 64, 1 / 16, 1 / 4]) {
    const nearer = linesAndArcs(p, tol * part, facets);
    if (nearer.length <= most.length) return nearer;
  }
  return most;
}

/** One closed curve for a whole closed run (its first point again at its end), or null. */
function closedCurve(p: readonly Vec2[], tol: number, facets: boolean, ellipses: boolean): FittedCurve | null {
  const open = p.slice(0, -1), circle = open.length >= 6 ? circleThrough(open) : null;
  const facetsFit = (r: number) => !facets || p.every((q, i) => i === 0 || apart(q, p[i - 1]!) <= LONGEST_FACET * r);
  const once = (c: Vec2) => { const turn = Math.sign(cross(sub(p[0]!, c), sub(p[1]!, c))); return turn !== 0 && p.every((q, i) => i === 0 || cross(sub(p[i - 1]!, c), sub(q, c)) * turn > 0); };
  if (circle && open.every((q) => Math.abs(apart(q, circle.c) - circle.r) <= tol) && facetsFit(circle.r) && once(circle.c)) return { kind: "circle", ...circle };
  const e = ellipses ? ellipseThrough(open) : null;
  if (!e || !once(e.c)) return null;
  const near = new Nearest([outline(pieceOf({ kind: "ellipse", ...e }), tol / 16)]), long = apart(e.c, e.major);
  // A facet may be as long as the ellipse's flattest place lets it be, and turns no more than 25 degrees.
  return facetsFit((long * long) / e.r) && (!facets || !corners(p, true).length) && open.every((q) => near.to(q) <= (tol * 15) / 16) ? { kind: "ellipse", ...e } : null;
}

/** The places of a run of facets where it turns by more than 25 degrees; of a closed one its first as well. */
function corners(p: readonly Vec2[], closed: boolean): number[] {
  const out: number[] = [], n = p.length - 1;
  for (let i = closed ? 0 : 1; i < n; i++) {
    const u = sub(p[i]!, i ? p[i - 1]! : p[n - 1]!), v = sub(p[i + 1]!, p[i]!);
    if (dot(u, v) < CORNER * len(u[0], u[1]) * len(v[0], v[1])) out.push(i);
  }
  return out;
}

const turned = (p: readonly Vec2[], i: number): Vec2[] => [...p.slice(i, -1), ...p.slice(0, i + 1)];

/** A run of facets without the places between its corners on one flat face, where the mesh's own diagonals were cut. A
 *  closed one starts at a corner then: the place farthest to the left is one. */
export function cornersOf(p: readonly Vec2[], tolerance: number): Vec2[] {
  const n = p.length - 1, closed = n > 2 && apart(p[0]!, p[n]!) <= 1e-9;
  const run = closed ? turned(p, p.reduce((b, q, i) => (i < n && (q[0] < p[b]![0] || (q[0] === p[b]![0] && q[1] < p[b]![1])) ? i : b), 0)) : p;
  // A mesh file's numbers have about seven digits.
  const size = p.reduce((s, q) => Math.max(s, Math.abs(q[0]), Math.abs(q[1])), 0), eps = Math.min(Math.max(size * 1e-6, 1e-9), tolerance / 8);
  const out = [run[0]!];
  for (let i = 0; i < n; ) {
    const j = Math.max(i + 1, reach(i, 1, n, (k) => onLine(run, i, k, eps)));
    out.push(run[j]!), (i = j);
  }
  return out;
}

function spline(p: readonly Vec2[], tol: number, periodic: boolean): FittedCurve[] {
  try {
    return [{ kind: "spline", points: fitWithinTolerance(p, tol, periodic).chosen, periodic }];
  } catch (e) {
    // One that is too long for a spline of 500 points is two.
    if (!(e instanceof RangeError) || p.length < MAX_SPLINE_POINTS) throw e;
    const half = p.length >> 1;
    return [...spline(p.slice(0, half + 1), tol, false), ...spline(p.slice(half), tol, false)];
  }
}

/** A run of points as curves. `free`: it is followed by a spline where it is no line, arc, circle or ellipse. */
function curvesOver(p: readonly Vec2[], closed: boolean, tol: number, how: { facets: boolean; free: boolean; ellipses: boolean }): FittedCurve[] {
  const one = closed ? closedCurve(p, tol, how.facets, how.ellipses) : null;
  if (one) return [one];
  if (!how.free) {
    if (!closed) return fewest(p, tol, how.facets);
    // A closed run starts where its longest straight part ends, which no curve runs across.
    let at = 1;
    for (let i = 1; i < p.length; i++) if (apart(p[i]!, p[i - 1]!) > apart(p[at]!, p[at - 1]!) + 1e-9) at = i;
    return fewest(turned(p, at % (p.length - 1)), tol, how.facets);
  }
  const at = how.facets ? corners(p, closed) : [];
  if (at.length) {
    const run = closed ? turned(p, at[0]!) : p, ends = closed ? [...at.map((i) => i - at[0]!), p.length - 1] : [0, ...at, p.length - 1];
    return ends.slice(1).flatMap((j, k) => curvesOver(run.slice(ends[k]!, j + 1), false, tol, how));
  }
  if (!closed) {
    const few = fewest(p, tol, how.facets);
    if (few.length === 1) return few;
  }
  return spline(p, tol, closed);
}

export interface FittedContour {
  readonly contour: SectionContour;
  readonly curves: readonly FittedCurve[];
  /** Whether every curve of it is the section's own line, arc or circle. */
  readonly exact: boolean;
}

/** As few curves as keep to a contour within `tolerance`. */
export function fitContour(contour: SectionContour, tolerance: number, curves: FitCurves): FittedContour {
  const pieces = whole(contour), gap = tolerance / 8;
  let exact = true;
  const made = pieces.flatMap((p): FittedCurve[] => {
    switch (p.kind) {
      case "line": case "circle": return [p];
      case "arc": return [p.ccw ? { kind: "arc", c: p.c, a: p.a, b: p.b, back: false } : { kind: "arc", c: p.c, a: p.b, b: p.a, back: true }];
      case "free": {
        exact = false;
        const closed = contour.closed && pieces.length === 1;
        return curvesOver(outline(p, gap), closed, tolerance - gap, { facets: false, free: curves !== "arcs", ellipses: curves !== "arcs" });
      }
      case "facets": {
        exact = false;
        return curvesOver(cornersOf(p.points, tolerance), contour.closed && pieces.length === 1, tolerance, { facets: true, free: curves === "splines", ellipses: curves !== "arcs" });
      }
    }
  });
  if (made.filter((c) => c.kind === "arc").length > MAX_JOINED_ARCS) throw new RangeError(`one contour takes ${made.length} lines and arcs at this tolerance, more than the solver takes at once: give a larger \`tolerance\`, or \`curves\`: "splines"`);
  return { contour, curves: made, exact };
}

/** A section's contours from the largest to the smallest, without those smaller than `least`; `near`: only the ones nearest
 *  to these places. */
export function chosenContours(all: readonly SectionContour[], gap: number, least: number, near?: readonly Vec2[]): { readonly taken: readonly SectionContour[]; readonly small: number } {
  const rows = all.map((contour) => { const runs = contour.pieces.map((p) => outline(p, gap)); return { contour, runs, length: lengthOf(runs) }; });
  const large = rows.filter((x) => x.length > least);
  // Two of one length stand in the order of where they begin: the kernel's own order is no promise.
  const start = (x: (typeof rows)[number]): Vec2 => x.runs.flat().reduce((a, b) => (b[0] < a[0] - 1e-6 || (b[0] <= a[0] + 1e-6 && b[1] < a[1]) ? b : a));
  const starts = new Map(large.map((x) => [x, start(x)]));
  large.sort((a, b) => { const d = b.length - a.length, p = starts.get(a)!, q = starts.get(b)!; return Math.abs(d) > 1e-6 ? d : Math.abs(p[0] - q[0]) > 1e-6 ? p[0] - q[0] : p[1] - q[1]; });
  const small = rows.length - large.length;
  if (!near) return { taken: large.map((x) => x.contour), small };
  const places = large.map((x) => new Nearest(x.runs)), picked = new Set<number>();
  for (const q of near) {
    const by = places.map((x) => x.to(q)), best = by.indexOf(Math.min(...by));
    if (best >= 0) picked.add(best);
  }
  return { taken: large.filter((_, i) => picked.has(i)).map((x) => x.contour), small };
}
