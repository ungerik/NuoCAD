// The curves of a sketch as the pointer snaps to them (snap.ts SnapCurve).

import type { SketchView } from "../../ops/cadops";
import { ellipseCurve } from "../../sketch/ellipse";
import { asModel, pointAt } from "../../sketch/geom";
import { arcAngles } from "../../sketch/model";
import type { SnapCurve } from "./snap";

export function snapCurves(sk: SketchView): SnapCurve[] {
  const m = asModel(sk);
  return sk.curves.flatMap((c): SnapCurve[] => {
    const construction = c.construction;
    if (c.type === "line") {
      const a = pointAt(sk, c.start), b = pointAt(sk, c.end);
      return a && b ? [{ id: c.id, type: "line", a, b, construction }] : [];
    }
    // A spline's points snap as points; its curve takes no point (model.ts splineRefusal), so no "On" snap.
    if (c.type === "spline") return [];
    // An ellipse snaps "On" its polyline; the command projects the click onto the exact curve.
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
