// Where a profile can fail, on the open sketch (upstream crates/ui-egui/src/viewport.rs loose_end_markers at 578451de):
// a ring round each open end (it touches no other curve) and a diamond round each untied one (it touches another curve
// only by position), told apart by shape. Both are warnings, not errors: an open sketch (a sweep path, an axis) is valid.

import type { SketchView } from "../../ops/cadops";
import { looseEnds, type EndReport } from "../../sketch/ends";
import { asModel, type Projector } from "../../sketch/geom";

/** The report of a sketch view and where each marked point is, computed once per view (a camera move redraws the
 *  overlay with the same view). */
const reports = new WeakMap<SketchView, { readonly report: EndReport; readonly at: ReadonlyMap<string, SketchView["points"][number]["pos"]> }>();

function markedEnds(sk: SketchView) {
  let r = reports.get(sk);
  if (!r) {
    const report = looseEnds(asModel(sk));
    const marked = new Set([...report.open, ...report.untied].map((e) => e.point));
    reports.set(sk, (r = { report, at: new Map(sk.points.filter((q) => marked.has(q.id)).map((q) => [q.id, q.pos])) }));
  }
  return r;
}

export function endsOf(sk: SketchView): EndReport {
  return markedEnds(sk).report;
}

export function LooseEndMarkers({ sk, project }: { readonly sk: SketchView; readonly project: Projector }) {
  const { report: ends, at } = markedEnds(sk);
  const screen = (id: string) => {
    const pos = at.get(id);
    return pos ? project(pos) : null;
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
