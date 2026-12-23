// Whether a boolean's result is the solid the operation names. OCCT can answer a valid, closed solid that is a wrong one,
// with no error: two profiles twisted about one axis in opposite hands meet along edges that lie on each other, and the
// walls of a bar and of the same bar twisted by a fraction of a degree nearly do. There (measured 2026-12-23) an
// intersection came back empty and a cut left the target whole. The volume alone can't tell: a cut may leave anything from
// nothing to all of its target.
//
// So the bodies are looked through along lines spread evenly over them: on each line the result has to be solid just where
// the operands say. Pure arithmetic on triangles; a stretch shorter than the triangles are true to is not counted.

import { cross, dot, sub, unit } from "../geom/vec3.js";
import type { Vec3 } from "../geom/types.js";

/** A closed solid's triangles: points as x, y, z after each other, and three of their numbers a triangle. */
export interface Triangles {
  readonly points: ArrayLike<number>;
  readonly corners: ArrayLike<number>;
}

/** The lines the bodies are looked through along: many enough that a wrong stretch a hundredth as wide as the bodies is
 *  met by several. */
const LINES = 900;
/** The way the lines run: along no axis and in no plane a design is likely to have a wall in. */
const ALONG: Vec3 = unit([0.3713, 0.5897, 0.7172]);

/** Where line after line enters and leaves a solid (its crossings in order), or null for a line that met an edge so
 *  closely that its crossings don't pair up. */
function crossings(m: Triangles, u: Vec3, v: Vec3, lines: readonly (readonly [number, number])[], cell: number): (number[] | null)[] {
  const n = m.points.length / 3, a = new Float64Array(n), b = new Float64Array(n), h = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const p: Vec3 = [m.points[3 * i]!, m.points[3 * i + 1]!, m.points[3 * i + 2]!];
    a[i] = dot(p, u), b[i] = dot(p, v), h[i] = dot(p, ALONG);
  }
  const key = (x: number, y: number) => `${x},${y}`, grid = new Map<string, number[]>();
  let gx0 = Infinity, gx1 = -Infinity, gy0 = Infinity, gy1 = -Infinity;
  lines.forEach(([x, y], k) => {
    const gx = Math.floor(x / cell), gy = Math.floor(y / cell), at = key(gx, gy);
    gx0 = Math.min(gx0, gx), gx1 = Math.max(gx1, gx), gy0 = Math.min(gy0, gy), gy1 = Math.max(gy1, gy);
    grid.set(at, [...(grid.get(at) ?? []), k]);
  });
  const hits = lines.map((): number[] => []);
  for (let t = 0; t + 2 < m.corners.length; t += 3) {
    const i = m.corners[t]!, j = m.corners[t + 1]!, k = m.corners[t + 2]!;
    const area = (a[j]! - a[i]!) * (b[k]! - b[i]!) - (b[j]! - b[i]!) * (a[k]! - a[i]!);
    if (area === 0) continue;
    // Only the cells that hold lines: a wall of a large body reaches far past the lines over a small one.
    const x0 = Math.max(gx0, Math.floor(Math.min(a[i]!, a[j]!, a[k]!) / cell)), x1 = Math.min(gx1, Math.floor(Math.max(a[i]!, a[j]!, a[k]!) / cell));
    const y0 = Math.max(gy0, Math.floor(Math.min(b[i]!, b[j]!, b[k]!) / cell)), y1 = Math.min(gy1, Math.floor(Math.max(b[i]!, b[j]!, b[k]!) / cell));
    for (let gx = x0; gx <= x1; gx++) for (let gy = y0; gy <= y1; gy++) for (const l of grid.get(key(gx, gy)) ?? []) {
      const [x, y] = lines[l]!;
      const q = ((x - a[i]!) * (b[k]! - b[i]!) - (y - b[i]!) * (a[k]! - a[i]!)) / area;
      const r = ((a[j]! - a[i]!) * (y - b[i]!) - (b[j]! - b[i]!) * (x - a[i]!)) / area;
      if (q >= 0 && r >= 0 && q + r <= 1) hits[l]!.push(h[i]! + q * (h[j]! - h[i]!) + r * (h[k]! - h[i]!));
    }
  }
  return hits.map((c) => (c.length % 2 ? null : c.sort((p, q) => p - q)));
}

/** The volume a solid's triangles hold. */
export function heldVolume({ points: q, corners }: Triangles): number {
  const at = (t: number): Vec3 => { const i = 3 * corners[t]!; return [q[i]!, q[i + 1]!, q[i + 2]!]; };
  let six = 0;
  for (let t = 0; t + 2 < corners.length; t += 3) six += dot(at(t), cross(at(t + 1), at(t + 2)));
  return Math.abs(six) / 6;
}

/** `count` points spread evenly over a solid's walls, each a little way under one, at most `deep`. */
export function pointsUnder({ points: q, corners }: Triangles, count: number, deep: number): Vec3[] {
  const at = (i: number): Vec3 => [q[3 * i]!, q[3 * i + 1]!, q[3 * i + 2]!];
  const sums = [0];
  let volume = 0;
  for (let t = 0; t + 2 < corners.length; t += 3) {
    const a = at(corners[t]!), n = cross(sub(at(corners[t + 1]!), a), sub(at(corners[t + 2]!), a));
    volume += dot(a, n), sums.push(sums[sums.length - 1]! + Math.sqrt(dot(n, n)));
  }
  const total = sums[sums.length - 1]!;
  if (!(total > 0)) return [];
  let t = 0;
  return Array.from({ length: count }, (_, i): Vec3 => {
    const goal = ((i + 0.5) / count) * total;
    while (t + 2 < sums.length && sums[t + 1]! < goal) t++;
    const a = at(corners[3 * t]!), ab = sub(at(corners[3 * t + 1]!), a), ac = sub(at(corners[3 * t + 2]!), a), n = unit(cross(ab, ac));
    // Even sequences, folded into the triangle; the depth by a third one.
    const [u, v, w] = [0.8191725133961645, 0.6710436067037893, 0.5497004779019703].map((k) => (0.5 + i * k) % 1) as [number, number, number];
    const [x, y] = u + v > 1 ? [1 - u, 1 - v] : [u, v], down = (volume < 0 ? 1 : -1) * deep * (0.05 + 0.95 * w);
    return [0, 1, 2].map((k) => a[k]! + x * ab[k]! + y * ac[k]! + down * n[k]!) as unknown as Vec3;
  });
}

/** Lines spread evenly over what the bodies cover of the box, so that a long thin one that lies across it, or a ring, is
 *  met by as many as a stout one. */
function linesOver(bodies: readonly Triangles[], { a: [a0, a1], b: [b0, b1] }: Box, u: Vec3, v: Vec3): (readonly [number, number])[] {
  const n = 64, w = (a1 - a0) / n, d = (b1 - b0) / n, covered = new Uint8Array(n * n), margin = Math.hypot(w, d) / 2;
  const cell = (x: number) => Math.max(0, Math.min(n - 1, Math.floor(x)));
  for (const { points: q, corners } of bodies) for (let t = 0; t + 2 < corners.length; t += 3) {
    const p = [0, 1, 2].map((k): [number, number] => { const i = 3 * corners[t + k]!, c: Vec3 = [q[i]!, q[i + 1]!, q[i + 2]!]; return [dot(c, u), dot(c, v)]; }) as [[number, number], [number, number], [number, number]];
    const turn = (p[1][0] - p[0][0]) * (p[2][1] - p[0][1]) - (p[1][1] - p[0][1]) * (p[2][0] - p[0][0]) < 0 ? -1 : 1;
    const xs = p.map((c) => cell((c[0] - a0) / w)), ys = p.map((c) => cell((c[1] - b0) / d));
    for (let i = Math.min(...xs); i <= Math.max(...xs); i++) for (let j = Math.min(...ys); j <= Math.max(...ys); j++) {
      if (covered[i * n + j]) continue;
      const x = a0 + (i + 0.5) * w, y = b0 + (j + 0.5) * d;
      // A cell counts unless it lies wholly beyond one of the triangle's sides.
      const beyond = p.some((s, k) => { const e = p[(k + 1) % 3]!, l = Math.hypot(e[0] - s[0], e[1] - s[1]); return l > 0 && (turn * ((e[0] - s[0]) * (y - s[1]) - (e[1] - s[1]) * (x - s[0]))) / l < -margin; });
      if (!beyond) covered[i * n + j] = 1;
    }
  }
  const lines: (readonly [number, number])[] = [];
  // The plane-filling sequence of the plastic number: even over any part of the box, and in no row that meets a grid.
  for (let i = 0; i < n * n * LINES && lines.length < LINES; i++) {
    const x = (0.5 + i * 0.7548776662466927) % 1, y = (0.5 + i * 0.5698402909980532) % 1;
    if (covered[cell(x * n) * n + cell(y * n)]) lines.push([a0 + (a1 - a0) * x, b0 + (b1 - b0) * y]);
  }
  return lines;
}

/** The box round some bodies as the lines see them: across the lines by `u` and `v`, and along them. */
interface Box {
  readonly a: readonly [number, number];
  readonly b: readonly [number, number];
  readonly h: readonly [number, number];
}

function boxOf(bodies: readonly Triangles[], u: Vec3, v: Vec3): Box {
  let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity, h0 = Infinity, h1 = -Infinity;
  for (const { points: q } of bodies) for (let i = 0; i + 2 < q.length; i += 3) {
    const p: Vec3 = [q[i]!, q[i + 1]!, q[i + 2]!], a = dot(p, u), b = dot(p, v), h = dot(p, ALONG);
    a0 = Math.min(a0, a), a1 = Math.max(a1, a), b0 = Math.min(b0, b), b1 = Math.max(b1, b), h0 = Math.min(h0, h), h1 = Math.max(h1, h);
  }
  return { a: [a0, a1], b: [b0, b1], h: [h0, h1] };
}
const across = ({ a, b }: Box) => Math.max(0, a[1] - a[0]) * Math.max(0, b[1] - b[0]);

/** The share of the box over all bodies below which a body is met by too few of the lines over it (a screw hole in a
 *  plate, by none), so that it needs lines of its own. */
const SMALL = 0.1;

/**
 * How much of the bodies the result has wrong: the length along the lines where it is solid and should not be, or the other
 * way round, as a share of the length that lies in the smaller of the target and the tools together. A body much smaller
 * than all of them together is looked through along lines of its own as well, no further than it reaches, and what is wrong
 * there is a share of that body. Answers every share with the body it is of (its place among the targets and then the
 * tools), or null for the smaller side. A result is wholly wrong where the lines show nothing at all. A stretch shorter
 * than `blur` is left out: the triangles lie that far off the surfaces, seen along a line.
 */
export function booleanMismatch(kind: "fuse" | "cut" | "common", targets: readonly Triangles[], tools: readonly Triangles[], made: Triangles, blur: number): { of: number | null; share: number }[] {
  const u = unit(cross(ALONG, [1, 0, 0])), v = cross(ALONG, u);
  const all = [...targets, ...tools], whole = boxOf(all, u, v), boxes = all.map((m) => boxOf([m], u, v)), few = SMALL * across(whole);
  const side = (from: number, to: number) => boxes.slice(from, to).reduce((sum, b) => sum + across(b), 0);
  const inside = (c: readonly number[], h: number) => { let n = 0; while (n < c.length && c[n]! < h) n++; return n % 2 === 1; };
  /** The share that is wrong within `box`: of the body `own`, or without one of the smaller side. */
  const share = ({ a: [a0, a1], b: [b0, b1], h: [h0, h1] }: Box, own: number | null): number => {
    const cell = Math.max(a1 - a0, b1 - b0) / 40;
    if (!(cell > 0)) return 1;
    const lines = linesOver(own === null ? all : [all[own]!], { a: [a0, a1], b: [b0, b1], h: [h0, h1] }, u, v);
    const beside = (k: number) => { const o = boxes[k]!; return o.a[0] > a1 || o.a[1] < a0 || o.b[0] > b1 || o.b[1] < b0; };
    const seen = all.map((m, k) => (beside(k) ? lines.map((): number[] => []) : crossings(m, u, v, lines, cell))), last = crossings(made, u, v, lines, cell);
    let wrong = 0, target = 0, tool = 0, body = 0;
    lines.forEach((_, l) => {
      const at = seen.map((s) => s[l]!), z = last[l]!;
      if (z === null || at.includes(null as never)) return;
      const xs = at.slice(0, targets.length), ys = at.slice(targets.length);
      const stops = [h0, h1, ...[...at, z].flat().filter((h) => h > h0 && h < h1)].sort((p, q) => p - q);
      let run = 0;
      const end = () => { if (run > blur) wrong += run; run = 0; };
      for (let i = 0; i + 1 < stops.length; i++) {
        const lo = stops[i]!, hi = stops[i + 1]!, mid = (lo + hi) / 2;
        if (!(hi > lo)) continue;
        const a = xs.some((c) => inside(c, mid)), t = ys.some((c) => inside(c, mid));
        if (a) target += hi - lo;
        if (t) tool += hi - lo;
        if (own !== null && inside(at[own]!, mid)) body += hi - lo;
        if ((kind === "fuse" ? a || t : kind === "cut" ? a && !t : a && t) !== inside(z, mid)) run += hi - lo;
        else end();
      }
      end();
    });
    const least = own !== null ? body : Math.min(target, tool);
    // No line met the smaller side: nothing is known, so the result is not taken for right.
    return least > 0 ? wrong / least : 1;
  };
  // Over all of them only while enough of the lines meet the smaller side for its share to mean something.
  const shares: { of: number | null; share: number }[] = Math.min(side(0, targets.length), side(targets.length, all.length)) < few ? [] : [{ of: null, share: share(whole, null) }];
  boxes.forEach((b, i) => { if (across(b) < few) shares.push({ of: i, share: share(b, i) }); });
  return shares;
}
