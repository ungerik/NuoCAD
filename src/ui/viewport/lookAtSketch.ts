import { toWorld } from "../../geom/frame.js";
import type { SketchView } from "../../ops/cadops.js";
import { curvePolyline } from "../../sketch/geom.js";
import { lookFrom, ontoSketch, type OrbitCamera } from "../../view/orbit.js";

/** Look along the open sketch's normal, centred on its geometry and keeping X right in top and bottom views. */
export function lookAtSketch(cur: OrbitCamera, sk: SketchView, aspect: number): OrbitCamera {
  const activeFrame = sk.frame;
  const n = activeFrame.normal;
  const o = lookFrom(n, cur.yaw);
  if (Math.abs(n[2]) > 0.999) o.yaw = Math.atan2(-activeFrame.xDir[1], activeFrame.xDir[0]);
  // The bounds in one pass: a sketch of many circles has more polyline points than a spread call may take.
  const lo: [number, number] = [Infinity, Infinity], hi: [number, number] = [-Infinity, -Infinity];
  for (const c of sk.curves) for (const p of curvePolyline(sk, c)) {
    lo[0] = Math.min(lo[0], p[0]), lo[1] = Math.min(lo[1], p[1]), hi[0] = Math.max(hi[0], p[0]), hi[1] = Math.max(hi[1], p[1]);
  }
  // No point traced (no curves, or none that resolves): the view turns onto the plane without fitting.
  const corners = lo[0] <= hi[0] ? ([lo, hi, [lo[0], hi[1]], [hi[0], lo[1]]] as const).map((p) => toWorld(activeFrame, p)) : [];
  return ontoSketch({ ...cur, ...o, target: activeFrame.origin }, corners, aspect);
}
