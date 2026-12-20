// Picking a whole chain or profile at once (ui-egui sketch_modify_ui.rs, upstream 6c764dce0 #8390): a curve's chain is
// every curve joined to it end to end (a circle is its own); a profile's curves are its outer loop's and its holes'.
// With Projected Geometries off, a region whose outline runs along hidden linked geometry is not on screen, so a click in
// it takes nothing, and a hidden hole's curves are left out (upstream view.rs sketch_curve_visible: geometry that is not
// on screen is never clickable).
// Upstream read at solidcraft 578451de (ATTRIBUTION.md).

import type { SketchView } from "../../ops/cadops";
import { curveEnds } from "../../sketch/model";
import { profileAt, type P2 } from "../../sketch/geom";

/** The ends of a curve that join it to others (a line's, an arc's or an open spline's; a closed curve has none). */
function ends(c: SketchView["curves"][number]): string[] {
  return curveEnds(c) ?? [];
}

/** The curves joined to `id` end to end, `id` first. */
export function curveChain(sk: SketchView, id: string): string[] {
  const at = new Map<string, string[]>();
  for (const c of sk.curves) for (const p of ends(c)) at.set(p, [...(at.get(p) ?? []), c.id]);
  const seen = new Set([id]);
  const queue = [id];
  while (queue.length) {
    const c = sk.curves.find((k) => k.id === queue.shift());
    for (const p of c ? ends(c) : []) for (const n of at.get(p) ?? []) if (!seen.has(n)) seen.add(n), queue.push(n);
  }
  return [...seen];
}

/** The curves of the closed region at `p`: its outer loop and its holes (a hole is the outer loop of the region inside
 *  it), or null outside every region. `skipLinked` (Projected Geometries off, tools.ts hidesLinked): null for a region
 *  whose outer loop has a linked curve, and a hole's linked curves left out. */
export function profileCurves(sk: SketchView, p: P2, skipLinked = false): string[] | null {
  const i = profileAt(sk, p);
  if (i === null) return null;
  const pr = sk.profiles[i]!;
  const linked = new Set(skipLinked ? sk.curves.filter((c) => c.link !== undefined).map((c) => c.id) : []);
  if (pr.curves.some((c) => linked.has(c))) return null;
  // A hole is the region whose outer loop has the same area, perimeter and centroid: nested loops that share a
  // centroid (concentric circles, a frame inside a frame) differ in size, so the hole's own loop is the one taken.
  const shape = (poly: readonly P2[]) => {
    let a = 0, len = 0, cx = 0, cy = 0;
    poly.forEach((q, k) => {
      const r = poly[(k + 1) % poly.length]!, cross = q[0] * r[1] - r[0] * q[1];
      a += cross, cx += (q[0] + r[0]) * cross, cy += (q[1] + r[1]) * cross, len += Math.hypot(r[0] - q[0], r[1] - q[1]);
    });
    return { area: Math.abs(a / 2), len, c: a ? ([cx / (3 * a), cy / (3 * a)] as P2) : (poly[0] ?? ([0, 0] as P2)) };
  };
  const same = (u: ReturnType<typeof shape>, v: ReturnType<typeof shape>) => {
    const tol = 1e-6 * Math.max(1, u.len);
    return Math.abs(u.area - v.area) <= 1e-6 * Math.max(1, u.area) && Math.abs(u.len - v.len) <= tol && Math.hypot(u.c[0] - v.c[0], u.c[1] - v.c[1]) <= tol;
  };
  const out = new Set(pr.curves);
  for (const h of pr.holes) {
    const hs = shape(h);
    const inner = sk.profiles.find((q, j) => j !== i && same(shape(q.outer), hs));
    for (const c of inner?.curves ?? []) if (!linked.has(c)) out.add(c);
  }
  return [...out];
}
