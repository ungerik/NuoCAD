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
  const key = (poly: readonly P2[]) => {
    const n = poly.length || 1;
    return [poly.reduce((s, q) => s + q[0], 0) / n, poly.reduce((s, q) => s + q[1], 0) / n];
  };
  const out = new Set(pr.curves);
  for (const h of pr.holes) {
    const [hx, hy] = key(h);
    const inner = sk.profiles.find((q, j) => j !== i && Math.hypot(key(q.outer)[0]! - hx!, key(q.outer)[1]! - hy!) < 1e-6 && Math.abs(q.outer.length - h.length) <= 1);
    for (const c of inner?.curves ?? []) out.add(c);
  }
  return [...out];
}
