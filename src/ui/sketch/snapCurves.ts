// The curves of a sketch as the pointer snaps to them (snap.ts SnapCurve).

import type { SketchView } from "../../ops/cadops";
import { ellipseCurve } from "../../sketch/ellipse";
import { asModel, pointAt } from "../../sketch/geom";
import { arcAngles } from "../../sketch/model";
import { splineCurve } from "../../sketch/spline";
import type { SnapCurve } from "./snap";

const known = new WeakMap<SketchView, readonly SnapCurve[]>();

/** Worked out once for each state of a sketch: the pointer asks at every move, and a long spline takes a while. */
export function snapCurves(sk: SketchView): readonly SnapCurve[] {
  const curves = known.get(sk) ?? read(sk);
  known.set(sk, curves);
  return curves;
}

function read(sk: SketchView): SnapCurve[] {
  const m = asModel(sk);
  return sk.curves.flatMap((c): SnapCurve[] => {
    const construction = c.construction;
    if (c.type === "line") {
      const a = pointAt(sk, c.start), b = pointAt(sk, c.end);
      return a && b ? [{ id: c.id, type: "line", a, b, construction }] : [];
    }
    // A spline or an ellipse snaps "On" its polyline; the command projects the click onto the exact ellipse or onto
    // the spline's polyline, and the solve then puts the point on the exact spline.
    if (c.type === "spline") return [{ id: c.id, type: "spline", poly: splineCurve(m, c) }];
    if (c.type === "ellipse") return [{ id: c.id, type: "ellipse", poly: ellipseCurve(m, c) }];
    const center = pointAt(sk, c.center);
    if (!center) return [];
    if (c.type === "circle") return [{ id: c.id, type: "circle", center, r: c.r, construction }];
    const s = pointAt(sk, c.start);
    if (!s) return [];
    const [a0, a1] = arcAngles(m, c);
    return [{ id: c.id, type: "arc", center, r: Math.hypot(s[0] - center[0], s[1] - center[1]), a0, a1, construction }];
  });
}
