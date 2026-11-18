// Where a profile can fail, on the open sketch (upstream crates/ui-egui/src/viewport.rs loose_end_markers at 578451de):
// a ring round each open end (it touches no other curve) and a diamond round each untied one (it touches another curve
// only by position), told apart by shape. Both are warnings, not errors: an open sketch (a sweep path, an axis) is valid.

import type { SketchView } from "../../ops/cadops";
import { looseEnds, type EndReport } from "../../sketch/ends";
import { asModel, type Projector } from "./geom";

/** The report of a sketch view, computed once per view (a camera move redraws the overlay with the same view). */
const reports = new WeakMap<SketchView, EndReport>();

export function endsOf(sk: SketchView): EndReport {
  let r = reports.get(sk);
  if (!r) reports.set(sk, (r = looseEnds(asModel(sk))));
  return r;
}

export function LooseEndMarkers({ sk, project }: { readonly sk: SketchView; readonly project: Projector }) {
  const ends = endsOf(sk);
  const screen = (id: string) => {
    const pt = sk.points.find((q) => q.id === id);
    return pt ? project(pt.pos) : null;
  };
  const r = 7.5;
  return (
    <g className="loose-ends" fill="none" stroke="var(--warning)" strokeWidth={1.8}>
      {ends.open.map((e) => {
        const s = screen(e.point);
        return s ? <circle key={`o${e.point}`} cx={s.x} cy={s.y} r={7} /> : null;
      })}
      {ends.untied.map((u) => {
        const s = screen(u.point);
        return s ? <polygon key={`u${u.point}`} points={`${s.x},${s.y - r} ${s.x + r},${s.y} ${s.x},${s.y + r} ${s.x - r},${s.y}`} /> : null;
      })}
    </g>
  );
}
