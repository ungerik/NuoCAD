// solid.vertex_chamfer: which corners of a body can be cut off, and the tool that cuts each.
//
// Ported from solidcraft at ca999a7d371d45aae4e5380d6d927442a1d949fd (see NOTICE and ATTRIBUTION.md):
// solidcore/crates/solidcore-ops/src/vertex_chamfer.rs (Apache-2.0: the plan: which distance goes along which edge, the tool,
// what is refused) and crates/kernel-solidcore/src/vertex_chamfer.rs (MIT OR Apache-2.0, taken under MIT: the cut kept only
// where it takes the corner's own tetrahedron away, which refuses an inner corner and curved faces).
//
// A corner of three straight edges is cut off by the plane through one point on each. The distances go to the edges by the
// way they run, never by the order the kernel lists them in, so an amend or a replay cuts the same corner.

import { add, cross, dot, len3, scale, sub, unit3 } from "../geom/vec3.js";
import type { Vec3 } from "../kernel/types.js";

/** An edge of the body, as far as a corner asks. */
export interface CornerEdge {
  readonly kind: string;
  readonly closed: boolean;
  readonly start: Vec3;
  readonly end: Vec3;
}

/** One corner's cut: the points its plane goes through, the volume it takes away, and the tool, a closed mesh whose first
 *  triangle lies on the plane. */
export interface CornerCut {
  readonly at: Vec3;
  readonly points: readonly [Vec3, Vec3, Vec3];
  readonly normal: Vec3;
  readonly volume: number;
  readonly tool: { readonly positions: Float64Array; readonly indices: Uint32Array };
}

/** Two directions along one axis this close are as much along it as each other (upstream AXIS_TIE). */
const AXIS_TIE = 1e-9;
const AT = 1e-6;
const near = (a: Vec3, b: Vec3) => len3(sub(a, b)) <= AT;
const place = (p: Vec3) => `(${p.map((x) => +x.toFixed(6) + 0).join(", ")})`;
const grid = (v: number) => Math.round(v / AXIS_TIE) + 0;

/** The edges in the order the distances go to them: most along X, of the others most along Y, the last. Edges as much along
 *  an axis as each other go by their other components, then by where they end. */
function ordered(at: Vec3, far: readonly Vec3[]): Vec3[] {
  const left = far.map((end) => ({ end, u: unit3(sub(end, at)) })), out: Vec3[] = [];
  const key = ({ end, u }: { end: Vec3; u: Vec3 }) => [...u.map((v) => grid(Math.abs(v))), ...u.map(grid), ...end];
  for (const axis of [0, 1, 2]) {
    const most = Math.max(...left.map((e) => Math.abs(e.u[axis]!)));
    const best = left.filter((e) => Math.abs(e.u[axis]!) >= most - AXIS_TIE).sort((a, b) => {
      const ka = key(a), kb = key(b), i = ka.findIndex((v, k) => v !== kb[k]);
      return i < 0 ? 0 : kb[i]! - ka[i]!;
    })[0]!;
    left.splice(left.indexOf(best), 1);
    out.push(best.end);
  }
  return out;
}

/** The cuts of `corners`, each with its name for a refusal, at `distances` along its edges; or why one can't be made. */
export function cornerCuts(corners: readonly { readonly at: Vec3; readonly name: string }[], edges: readonly CornerEdge[], distances: readonly [number, number, number]): CornerCut[] | string {
  const cuts: (CornerCut & { ends: readonly Vec3[] })[] = [];
  for (const [n, { at, name }] of corners.entries()) {
    const twice = corners.findIndex((c, i) => i < n && near(c.at, at));
    if (twice >= 0) return `corner ${name} is the corner ${corners[twice]!.name}: name each once`;
    const here = edges.filter((e) => near(e.start, at) || near(e.end, at));
    if (here.length !== 3) return `corner ${name} at ${place(at)} has ${here.length} edges: a corner is cut off where exactly three straight edges meet`;
    if (here.some((e) => e.kind !== "line" || e.closed)) return `corner ${name} at ${place(at)} has a curved edge: a corner is cut off where three straight edges meet`;
    const ends = ordered(at, here.map((e) => (near(e.start, at) ? e.end : e.start)));
    for (const [i, end] of ends.entries()) {
      const length = len3(sub(end, at)), d = distances[i]!;
      if (d > length * (1 + 1e-7)) return `corner ${name} at ${place(at)}: ${d} mm is longer than the edge it goes along (${+length.toFixed(6)} mm)`;
    }
    const points = ends.map((end, i) => add(at, scale(unit3(sub(end, at)), distances[i]!))) as [Vec3, Vec3, Vec3];
    const [p, q, r] = points, n6 = dot(sub(p, at), cross(sub(q, at), sub(r, at))), volume = Math.abs(n6) / 6;
    if (volume <= 1e-9 * distances[0] * distances[1] * distances[2]) return `corner ${name} at ${place(at)}: its three edges lie in one plane`;
    for (const c of cuts) {
      const i = ends.findIndex((end) => near(end, c.at)), k = c.ends.findIndex((end) => near(end, at));
      if (i < 0 || k < 0) continue;
      const length = len3(sub(c.at, at));
      if (distances[i]! + distances[k]! > length * (1 + 1e-7)) return `the cuts at ${place(c.at)} and ${place(at)} overlap: ${distances[k]} mm and ${distances[i]} mm along the edge of ${+length.toFixed(6)} mm between them`;
    }
    // The tool: its base twice the cut's triangle about its centre, its tip past the corner, so that only the base meets
    // the faces of a corner that points outward.
    const middle = scale(add(add(p, q), r), 1 / 3), out = (v: Vec3, by: number) => add(middle, scale(sub(v, middle), by));
    const way = unit3(cross(sub(q, p), sub(r, p))), toward = dot(way, sub(at, middle)) > 0 ? 1 : -1;
    // Outward of the tool, the base looks away from the corner.
    const [a, b, c] = (toward > 0 ? [p, r, q] : [p, q, r]).map((v) => out(v, 2)) as [Vec3, Vec3, Vec3], tip = out(at, 1.5);
    cuts.push({ at, points, normal: scale(way, toward), volume, ends, tool: { positions: Float64Array.from([...a, ...b, ...c, ...tip]), indices: Uint32Array.from([0, 1, 2, 1, 0, 3, 2, 1, 3, 0, 2, 3]) } });
  }
  return cuts;
}

/** Whether what a tool met of the body is the corner's own tetrahedron (upstream: against that volume, not the body's). */
export const takesCorner = (taken: number, cut: CornerCut): boolean => Math.abs(taken - cut.volume) <= 1e-6 * cut.volume + 1e-12;
