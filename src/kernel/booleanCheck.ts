// Whether a boolean's result is the solid the operation names. OCCT can answer a valid, closed solid that is a wrong one,
// with no error: two profiles twisted about one axis in opposite hands meet along edges that lie on each other, and there
// (measured 2026-12-23) an intersection came back empty and a cut left the target whole. The volume alone can't tell: a cut
// may leave anything from nothing to all of its target.
//
// So the bodies are looked through along lines spread evenly over them: on each line the result has to be solid just where
// the operands say. Pure arithmetic on triangles; a stretch shorter than the triangles are true to is not counted.

import { cross, dot, unit } from "../geom/vec3.js";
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
 * there is a share of that body; the worst share counts. A stretch shorter than `blur` is left out: the triangles lie that
 * far off the surfaces, seen along a line.
 */
export function booleanMismatch(kind: "fuse" | "cut" | "common", targets: readonly Triangles[], tools: readonly Triangles[], made: Triangles, blur: number): number {
  const u = unit(cross(ALONG, [1, 0, 0])), v = cross(ALONG, u);
  const all = [...targets, ...tools], whole = boxOf(all, u, v), boxes = all.map((m) => boxOf([m], u, v)), few = SMALL * across(whole);
  const side = (from: number, to: number) => boxes.slice(from, to).reduce((sum, b) => sum + across(b), 0);
  const inside = (c: readonly number[], h: number) => { let n = 0; while (n < c.length && c[n]! < h) n++; return n % 2 === 1; };
  /** The share that is wrong within `box`: of the body `own`, or without one of the smaller side. */
  const share = ({ a: [a0, a1], b: [b0, b1], h: [h0, h1] }: Box, own: number | null): number => {
    const cell = Math.max(a1 - a0, b1 - b0) / 40;
    if (!(cell > 0)) return 0;
    // The plane-filling sequence of the plastic number: even over any part of the box, and in no row that meets a grid.
    const lines = Array.from({ length: LINES }, (_, i) => [a0 + (a1 - a0) * ((0.5 + i * 0.7548776662466927) % 1), b0 + (b1 - b0) * ((0.5 + i * 0.5698402909980532) % 1)] as const);
    const seen = all.map((m) => crossings(m, u, v, lines, cell)), last = crossings(made, u, v, lines, cell);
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
    return least > 0 ? wrong / least : 0;
  };
  // Over all of them only while enough of the lines meet the smaller side for its share to mean something.
  const shares = Math.min(side(0, targets.length), side(targets.length, all.length)) < few ? [] : [share(whole, null)];
  boxes.forEach((b, i) => { if (across(b) < few) shares.push(share(b, i)); });
  return Math.max(0, ...shares);
}
