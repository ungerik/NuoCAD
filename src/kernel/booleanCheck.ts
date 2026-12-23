// Whether a boolean's result is the solid the operation names. OCCT can answer a valid, closed solid that is a wrong one,
// with no error: two profiles twisted about one axis in opposite hands meet along edges that lie on each other, and the
// walls of a bar and of the same bar twisted by a fraction of a degree nearly do. There (measured 2026-12-23) an
// intersection came back empty and a cut left the target whole. The volume alone can't tell: a cut may leave anything from
// nothing to all of its target.
//
// So the bodies are looked through along lines spread evenly over them: on each line the result has to be solid just where
// the operands say. Pure arithmetic on triangles, which lie a little off the bodies and now and then have a fault: a stretch
// where they disagree is a doubt, for the caller to settle on the bodies themselves.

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

/** Where a line goes through a solid's wall, and whether into it or out of it. */
interface Crossing {
  readonly h: number;
  readonly into: boolean;
}

/** Where line after line goes through a solid's walls, in order, or null for a line that met an edge so closely that its
 *  crossings don't pair up. */
function crossings(m: Triangles, u: Vec3, v: Vec3, lines: readonly (readonly [number, number])[], cell: number): (Crossing[] | null)[] {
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
  const hits = lines.map((): Crossing[] => []);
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
      if (q >= 0 && r >= 0 && q + r <= 1) hits[l]!.push({ h: h[i]! + q * (h[j]! - h[i]!) + r * (h[k]! - h[i]!), into: area < 0 });
    }
  }
  return hits.map((c) => (2 * c.filter((x) => x.into).length === c.length ? c.sort((p, q) => p.h - q.h) : null));
}

/** The volume a solid's triangles hold; what is inside out counts against the rest. */
export function heldVolume({ points: q, corners }: Triangles): number {
  const at = (t: number): Vec3 => { const i = 3 * corners[t]!; return [q[i]!, q[i + 1]!, q[i + 2]!]; };
  let six = 0;
  for (let t = 0; t + 2 < corners.length; t += 3) six += dot(at(t), cross(at(t + 1), at(t + 2)));
  return six / 6;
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

/** A stretch of a line on which the result looks solid and should not be, or the other way round: its middle and length, and
 *  whether the result's own walls cross there, so that it is inside out or lies there twice. */
export interface Doubt {
  readonly at: Vec3;
  readonly length: number;
  readonly crossed: boolean;
}
/** The doubts of some lines, and the length of the lines that lies in what they are to be seen as a share of: a body (its
 *  place among the targets and then the tools), or without one the smaller of the target and the tools together. */
export interface Look {
  readonly of: number | null;
  readonly doubts: readonly Doubt[];
  readonly within: number;
}

/**
 * Where the result looks wrong, along lines over all the bodies: to be seen as a share of the smaller of the target and the
 * tools together. A body much smaller than all of them together is looked through along lines of its own as well, no further
 * than it reaches, and what is wrong there is a share of that body. `within` is 0 where no line met them: nothing is known.
 * Stretches no longer than `least` are left out.
 */
export function booleanDoubts(kind: "fuse" | "cut" | "common", targets: readonly Triangles[], tools: readonly Triangles[], made: Triangles, least: number): Look[] {
  const u = unit(cross(ALONG, [1, 0, 0])), v = cross(ALONG, u);
  const all = [...targets, ...tools], whole = boxOf(all, u, v), boxes = all.map((m) => boxOf([m], u, v)), few = SMALL * across(whole);
  const side = (from: number, to: number) => boxes.slice(from, to).reduce((sum, b) => sum + across(b), 0);
  /** How often a place on a line is inside: once or not at all in a sound solid, less than that where it is inside out. */
  const times = (c: readonly Crossing[], h: number) => { let n = 0; for (const x of c) { if (x.h >= h) break; n += x.into ? 1 : -1; } return n; };
  /** The lines over `box`, for the body `own` or without one for the smaller side. */
  const look = ({ a: [a0, a1], b: [b0, b1], h: [h0, h1] }: Box, own: number | null): Look => {
    const cell = Math.max(a1 - a0, b1 - b0) / 40;
    if (!(cell > 0)) return { of: own, doubts: [], within: 0 };
    const lines = linesOver(own === null ? all : [all[own]!], { a: [a0, a1], b: [b0, b1], h: [h0, h1] }, u, v);
    const beside = (k: number) => { const o = boxes[k]!; return o.a[0] > a1 || o.a[1] < a0 || o.b[0] > b1 || o.b[1] < b0; };
    const seen = all.map((m, k) => (beside(k) ? lines.map((): Crossing[] => []) : crossings(m, u, v, lines, cell))), last = crossings(made, u, v, lines, cell);
    const doubts: Doubt[] = [];
    let target = 0, tool = 0, body = 0;
    lines.forEach(([x, y], l) => {
      const at = seen.map((s) => s[l]!), z = last[l]!;
      if (z === null || at.includes(null as never)) return;
      const xs = at.slice(0, targets.length), ys = at.slice(targets.length);
      const stops = [h0, h1, ...[...at, z].flat().map((x) => x.h).filter((h) => h > h0 && h < h1)].sort((p, q) => p - q);
      let run = 0, crossed = false;
      const end = (h: number) => { if (run > least) doubts.push({ crossed, at: [0, 1, 2].map((k) => x * u[k]! + y * v[k]! + (h - run / 2) * ALONG[k]!) as unknown as Vec3, length: run }); run = 0; };
      for (let i = 0; i + 1 < stops.length; i++) {
        const lo = stops[i]!, hi = stops[i + 1]!, mid = (lo + hi) / 2;
        if (!(hi > lo)) continue;
        const a = xs.some((c) => times(c, mid) > 0), t = ys.some((c) => times(c, mid) > 0), there = times(z, mid);
        if (a) target += hi - lo;
        if (t) tool += hi - lo;
        if (own !== null && times(at[own]!, mid) > 0) body += hi - lo;
        if (there === Number(kind === "fuse" ? a || t : kind === "cut" ? a && !t : a && t)) { end(lo); continue; }
        if (run && crossed !== (there < 0 || there > 1)) end(lo);
        crossed = there < 0 || there > 1, run += hi - lo;
      }
      end(h1);
    });
    return { of: own, doubts, within: own !== null ? body : Math.min(target, tool) };
  };
  // Over all of them only while enough of the lines meet the smaller side for what they see to mean something.
  const looks = Math.min(side(0, targets.length), side(targets.length, all.length)) < few ? [] : [look(whole, null)];
  boxes.forEach((b, i) => { if (across(b) < few) looks.push(look(b, i)); });
  return looks;
}
