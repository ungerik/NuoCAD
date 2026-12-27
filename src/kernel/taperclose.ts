// Where a taper closes a profile, ported from solidcraft (docs/solidcraft-porting-guide.md; the closings of
// solidcore-kernel primitive_creation/p2/taper_walls.rs, Apache-2.0, see NOTICE and ATTRIBUTION.md, and the wording of crates/kernel-solidcore/src/smlib_sweeps.rs
// WallClosing) at 0b976da3bc2406ccde5b057f049805e1a13a8ab6 (#37645). Upstream reads the closing off the walls it builds;
// OCCT's draft fails without saying where, so NuoCAD reads it off the profile, and the kernel tries what it then says
// builds. (Upstream also builds the apex of a profile that closes whole; NuoCAD refuses it.)

import type { Extent, Profile, ProfileLoop, ProfileSegment, Vec2 } from "./types.js";

/** What a taper that the kernel cannot build says (upstream's words). */
export const TAPER_CLOSES = "the taper closes the profile before the far end";
/** What to do about it, where nothing was tried that builds. */
export const TAPER_HINT = "; use a smaller taper or a shorter distance";

/** The part of a profile that a taper closes: `strip` between two parallel lines `size` mm apart (`gap`: a slot or a
 *  hole of the profile, not the profile itself), an `arc` of radius `size` mm, or a side between two others (`side`). */
export interface TaperClosing {
  readonly part: "strip" | "gap" | "arc" | "side";
  readonly size: number;
  /** How far across the profile the walls have moved where it closes, in mm. */
  readonly offset: number;
}

const rad = (deg: number) => (deg * Math.PI) / 180;
/** At most four decimals, rounded down: what is said to build must not lie past what was tried. */
const down = (x: number) => Math.floor(x * 1e4) / 1e4;
const short = (x: number) => String(+x.toFixed(4));
/** How far below the closing to try what is said to build: upstream's share, then lower ones, because OCCT leaves out the
 *  tip of a cone well before it closes. */
export const BELOW = [0.998, 0.97, 0.94, 0.9] as const;

/** How deep the walls that lean `deg` degrees have moved `offset` mm across. */
export const closingDepth = (offset: number, deg: number): number => offset / Math.tan(rad(Math.abs(deg)));

/** The distance `share` of the way to where a taper of `deg` closes at `offset`; 0 when it is too short to say. */
export const distanceBelow = (offset: number, deg: number, share: number): number => down(closingDepth(offset, deg) * share);

/** `share` of the taper that closes the profile at `offset` just at `reach` mm; 0 when it is too small to say. */
export const taperBelow = (offset: number, reach: number, share: number): number => down(((Math.atan(offset / Math.abs(reach)) * 180) / Math.PI) * share);

/** What is wrong with a tapered extrude that built past where its profile closes, or null: OCCT runs the cone of a circle on
 *  through its tip and lets it widen again. */
export function builtPastClosing(profiles: readonly Profile[], extent: Extent): string | null {
  if (extent.type !== "span" || !extent.taper) return null;
  for (const [reach, deg] of [[extent.high, extent.taper[1]], [extent.low, extent.taper[0]]] as const) {
    const c = deg === 0 ? null : firstClosing(profiles, deg < 0);
    if (c && closingDepth(c.offset, deg) < Math.abs(reach) * (1 - 1e-9)) return `${TAPER_CLOSES}: ${closingWords(c, deg, null, null)}${TAPER_HINT}`;
  }
  return null;
}

/** What the refusal of a closing adds (upstream's WallClosing Display), with the distance and the taper that were built. */
export function closingWords(c: TaperClosing, deg: number, distance: number | null, taper: number | null): string {
  const depth = short(closingDepth(c.offset, deg));
  const where =
    c.part === "strip" ? `the profile is ${short(c.size)} mm wide there, which closes ${depth} mm from the start`
    : c.part === "gap" ? `the gap in the profile is ${short(c.size)} mm wide there, which closes ${depth} mm from the start`
    : c.part === "arc" ? `the arc there has a radius of ${short(c.size)} mm, which closes ${depth} mm from the start`
    : `it closes ${depth} mm from the start`;
  const builds =
    distance !== null && taper !== null ? `; a distance of ${short(distance)} mm builds, and so does a taper within ${short(taper)}° of straight`
    : distance !== null ? `; a distance of ${short(distance)} mm builds`
    : taper !== null ? `; a taper within ${short(taper)}° of straight builds`
    : "";
  return `${where}${builds}`;
}

/**
 * The closing a taper reaches first in `profiles` (lines, arcs and circles), or null where it can't be read off them:
 * `inward` (a negative taper) the profile narrows, else its holes and slots do. Each profile is drafted on its own.
 */
export function firstClosing(profiles: readonly Profile[], inward: boolean): TaperClosing | null {
  let first: TaperClosing | null = null;
  const take = (part: TaperClosing["part"], size: number, offset: number) => {
    if (offset > 0 && Number.isFinite(offset) && (!first || offset < first.offset * (1 - 1e-9))) first = { part, size, offset };
  };
  for (const p of profiles) {
    const loops = [p.outer, ...p.holes];
    const outlines = loops.map(outline);
    // Whether a point lies in what the taper narrows.
    const narrows = (q: Vec2) => within(outlines, q) === inward;
    const lines = loops.flatMap((l) => l.segments).filter((s) => s.kind === "line");
    // Strips first: where a side closes with them, their width says more.
    lines.forEach((a, i) => {
      const d = unit(sub(a.to, a.from));
      for (const b of lines.slice(i + 1)) {
        const e = unit(sub(b.to, b.from));
        if (Math.abs(cross(d, e)) > 1e-9) continue;
        const gap = cross(d, sub(b.from, a.from));
        const at = (q: Vec2) => dot(sub(q, a.from), d);
        const lo = Math.max(0, Math.min(at(b.from), at(b.to))), hi = Math.min(at(a.to), Math.max(at(b.from), at(b.to)));
        if (hi - lo < 1e-9 || Math.abs(gap) < 1e-9) continue;
        // Both lines must move into the strip: beside each of them, and halfway, it is what narrows.
        const mid = (lo + hi) / 2;
        const across = (k: number): Vec2 => [a.from[0] + d[0] * mid - d[1] * gap * k, a.from[1] + d[1] * mid + d[0] * gap * k];
        if ([1e-3, 0.5, 1 - 1e-3].every((k) => narrows(across(k)))) take(inward ? "strip" : "gap", Math.abs(gap), Math.abs(gap) / 2);
      }
    });
    for (const loop of loops) {
      const segs = loop.segments;
      segs.forEach((s, i) => {
        if (s.kind === "circle") {
          if (narrows(s.center)) take("arc", s.r, s.r);
        } else if (s.kind === "arc") {
          const r = Math.hypot(...sub(s.mid, s.center));
          // A hair from the arc toward its centre: the arc shrinks when that is what narrows.
          const k = Math.min(1e-3, 1e-3 * r) / r;
          if (narrows([s.mid[0] + (s.center[0] - s.mid[0]) * k, s.mid[1] + (s.center[1] - s.mid[1]) * k])) take("arc", r, r);
        } else if (s.kind === "line" && segs.length > 1) {
          const before = segs[(i + segs.length - 1) % segs.length]!, after = segs[(i + 1) % segs.length]!;
          const d = sub(s.to, s.from), l = Math.hypot(...d), u = unit(d);
          const k = Math.min(1e-3, 1e-3 * l);
          // Which side of the line narrows: left (1) or right (-1).
          const mid: Vec2 = [(s.from[0] + s.to[0]) / 2, (s.from[1] + s.to[1]) / 2];
          const side = narrows([mid[0] - u[1] * k, mid[1] + u[0] * k]) ? 1 : -1;
          const a = shortens(before, "end", u, side), b = shortens(after, "start", u, side);
          if (a !== null && b !== null && a + b > 1e-9) take("side", l, l / (a + b));
        }
      });
    }
  }
  return first;
}

/** How much a line running along `u` loses at its corner with `next` per mm its wall moves to `side`: the tangent of half
 *  the turn there; null at a corner with an arc that does not run on smoothly (the loss is not even). */
function shortens(next: ProfileSegment, at: "start" | "end", u: Vec2, side: 1 | -1): number | null {
  const t = direction(next, at);
  if (!t) return null;
  const [from, to] = at === "end" ? [t, u] : [u, t];
  const turn = Math.atan2(cross(from, to), dot(from, to));
  if (next.kind !== "line" && Math.abs(turn) > 1e-6) return null;
  return Math.tan((turn * side) / 2);
}

/** The way a segment runs at its start or its end. */
function direction(s: ProfileSegment, at: "start" | "end"): Vec2 | null {
  if (s.kind === "line") return unit(sub(s.to, s.from));
  if (s.kind !== "arc") return null;
  const r = unit(sub(at === "start" ? s.from : s.to, s.center));
  return s.ccw ? [-r[1], r[0]] : [r[1], -r[0]];
}

/** A loop as a polygon, its arcs in steps of at most 3 degrees. */
function outline(loop: ProfileLoop): Vec2[] {
  return loop.segments.flatMap((s): Vec2[] => {
    if (s.kind === "line" || s.kind === "bezier") return [s.from];
    const start = s.kind === "circle" ? 0 : Math.atan2(s.from[1] - s.center[1], s.from[0] - s.center[0]);
    let sweep = 2 * Math.PI, r: number;
    if (s.kind === "circle") r = s.r;
    else {
      r = Math.hypot(...sub(s.from, s.center));
      const end = Math.atan2(s.to[1] - s.center[1], s.to[0] - s.center[0]);
      sweep = (s.ccw ? end - start : start - end) % (2 * Math.PI);
      if (sweep <= 0) sweep += 2 * Math.PI;
      if (!s.ccw) sweep = -sweep;
    }
    const n = Math.ceil(Math.abs(sweep) / rad(3));
    return Array.from({ length: n }, (_, i): Vec2 => [s.center[0] + r * Math.cos(start + (sweep * i) / n), s.center[1] + r * Math.sin(start + (sweep * i) / n)]);
  });
}

/** Whether a point lies in the first polygon and in none of the others (even-odd). */
function within(polygons: readonly (readonly Vec2[])[], q: Vec2): boolean {
  let inside = false;
  for (const poly of polygons)
    poly.forEach((a, i) => {
      const b = poly[(i + 1) % poly.length]!;
      if (a[1] > q[1] !== b[1] > q[1] && q[0] < a[0] + ((q[1] - a[1]) * (b[0] - a[0])) / (b[1] - a[1])) inside = !inside;
    });
  return inside;
}

const sub = (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]];
const dot = (a: Vec2, b: Vec2): number => a[0] * b[0] + a[1] * b[1];
const cross = (a: Vec2, b: Vec2): number => a[0] * b[1] - a[1] * b[0];
const unit = (a: Vec2): Vec2 => {
  const l = Math.hypot(a[0], a[1]);
  return [a[0] / l, a[1] / l];
};
