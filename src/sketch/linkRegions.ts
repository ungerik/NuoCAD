// Picked regions across reference geometry, ported from solidcraft's crates/engine/src/cmd/features.rs
// (drawn_profile_regions, 16286249, #5302): a drawn profile cut by projected curves that cross it (the outline of the face
// a sketch is on) is several regions of the sketch, and picking one takes the whole drawn profile. Reference geometry
// that stays inside the drawn profile (the rim of a counterbore) bounds an inner region of it, a real boundary of the
// material, so the pick keeps its own region there; a drawn hole keeps filling only itself (#5176).

import type { Vec2 } from "../kernel/types.js";
import type { SketchModel } from "./model.js";
import { findProfiles, loopPolyline, outerCurves, type Profile } from "./profiles.js";

/** At most this many profiles take part (upstream MAX_PROFILES). */
const MAX_PROFILES = 10_000;

/** Even-odd containment of a point in a polygon. */
function inside(p: Vec2, poly: readonly Vec2[]): boolean {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!, b = poly[j]!;
    if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) hit = !hit;
  }
  return hit;
}

/** A point of a region's material: the middle of the widest stretch of a scanline through it (a few heights tried). */
function interiorPoint(outer: readonly Vec2[], holes: readonly (readonly Vec2[])[]): Vec2 | null {
  const ys = outer.map((p) => p[1]);
  const lo = Math.min(...ys), hi = Math.max(...ys);
  for (const f of [0.5, 0.37, 0.63, 0.21, 0.79, 0.09, 0.91]) {
    const y = lo + (hi - lo) * f;
    const xs: number[] = [];
    for (const poly of [outer, ...holes]) {
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const a = poly[i]!, b = poly[j]!;
        if (a[1] > y !== b[1] > y) xs.push(a[0] + ((y - a[1]) * (b[0] - a[0])) / (b[1] - a[1]));
      }
    }
    xs.sort((a, b) => a - b);
    let best: Vec2 | null = null, width = 0;
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const w = xs[k + 1]! - xs[k]!;
      if (w > width) (width = w), (best = [(xs[k]! + xs[k + 1]!) / 2, y]);
    }
    if (best) return best;
  }
  return null;
}

function contains(p: Profile, q: Vec2): boolean {
  return inside(q, loopPolyline(p.outer)) && !p.holes.some((h) => inside(q, loopPolyline(h)));
}

/** The curves bounding a profile, its holes' included. */
function boundary(p: Profile): string[] {
  return [...outerCurves(p), ...p.holes.flatMap((h) => h.segments.map((s) => s.curveId))];
}

/**
 * The regions of `profiles` (the sketch's, findProfiles) that picks `indices` stand for (upstream drawn_profile_regions):
 * each pick, and every other region of the drawn profile it lies in that shares a drawn curve with it. The drawn profiles
 * are the sketch's own non-construction curves without the linked ones. Indices as given when the sketch has no linked
 * curves or nothing changes.
 */
export function drawnProfileRegions(m: SketchModel, profiles: readonly Profile[], indices: readonly number[]): number[] {
  if (!indices.length || !m.curves.some((c) => c.link !== undefined) || indices.length > MAX_PROFILES || profiles.length > MAX_PROFILES) return [...indices];
  const drawnCurves = new Set(m.curves.filter((c) => !c.construction && c.link === undefined).map((c) => c.id));
  const drawnModel: SketchModel = { ...m, curves: m.curves.filter((c) => drawnCurves.has(c.id)), constraints: [] };
  let drawn: readonly Profile[];
  try {
    drawn = findProfiles(drawnModel).profiles;
  } catch {
    return [...indices];
  }
  if (!drawn.length || drawn.length >= profiles.length) return [...indices];
  const probe = profiles.map((p) => interiorPoint(loopPolyline(p.outer), p.holes.map(loopPolyline)));
  const out = new Set<number>();
  for (const i of indices) {
    const picked = profiles[i], q = probe[i];
    if (!picked || !q) {
      out.add(i);
      continue;
    }
    // The drawn profile the pick lies in: the smallest one whose material holds it.
    const owner = drawn.filter((d) => contains(d, q)).sort((a, b) => a.area - b.area)[0];
    const own = boundary(picked).filter((id) => drawnCurves.has(id));
    if (!owner || !own.length) {
      out.add(i);
      continue;
    }
    const shared = new Set(own);
    profiles.forEach((p, k) => {
      const at = probe[k];
      if (at && contains(owner, at) && boundary(p).some((id) => shared.has(id))) out.add(k);
    });
    out.add(i);
  }
  return [...out].sort((a, b) => a - b);
}
