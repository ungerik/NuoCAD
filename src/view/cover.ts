// Whether the face a pick meets first hides a point behind it (upstream solidcore/crates/cad-geom/src/cover.rs, #38023;
// Apache-2.0, see NOTICE and ATTRIBUTION.md): the one rule of the viewport's picks (src/ui/viewport/pick.ts) and an agent's (pick.ts).

import type { Vec3 } from "../kernel/types.js";
import type { PickRef } from "../runtime/protocol.js";
import type { Ray } from "./project.js";

/** The part of the slack that is left behind a flat face: room for the rounding of an edge that lies on its plane, far
 *  under the thickness of any part. */
const FLAT_SHARE = 0.01;

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** Whether the face that `ray` (a unit direction) meets `depth` along it hides a point. A display mesh lies off its
 *  surface, so a point counts as on the face up to `slack` behind it. That slack is a share of the design's size, and in a
 *  long design it is deeper than a thin panel is thick; a flat face (`flat`, its plane facing either way) needs none: what
 *  is behind its plane is hidden, and its own edges and corners lie on it however steeply the ray meets it. */
export function hiddenBehind(ray: Ray, depth: number, flat: PickRef["flat"], slack: number): (p: Vec3) => boolean {
  const away = flat ? Math.sign(dot(flat.normal, ray.dir)) : 0;
  return (p) => {
    const behind = dot([p[0] - ray.origin[0], p[1] - ray.origin[1], p[2] - ray.origin[2]], ray.dir) - depth;
    if (behind <= 0) return false;
    if (behind > slack || !flat) return behind > slack;
    return dot([p[0] - flat.origin[0], p[1] - flat.origin[1], p[2] - flat.origin[2]], flat.normal) * away > slack * FLAT_SHARE;
  };
}
