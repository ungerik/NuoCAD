// Picking a whole chain or profile at once (ui-egui sketch_modify_ui.rs, upstream 6c764dce0 #8390): a curve's chain is
// every curve joined to it end to end (a circle is its own); a profile's curves are its outer loop's and its holes'.

import type { SketchView } from "../../ops/cadops";
import { curveEnds } from "../../sketch/model";
import { profileAt, type P2 } from "./geom";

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
 *  it), or null outside every region. */
export function profileCurves(sk: SketchView, p: P2): string[] | null {
  const i = profileAt(sk, p);
  if (i === null) return null;
  const pr = sk.profiles[i]!;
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
    for (const c of inner?.curves ?? []) out.add(c);
  }
  return [...out];
}
