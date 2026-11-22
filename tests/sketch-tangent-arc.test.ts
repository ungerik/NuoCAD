// sketch.arc.tangent from a spline's end (upstream crates/engine/src/cmd/sketch_create.rs leaving_dir at 578451de: a
// spline leaves its last point along its end tangent, its first point against its start tangent; an ellipse has no ends
// to leave), called through PilotCadOps as an agent would. Upstream has no test of a spline start; the expectations are
// its geometry: the arc starts on the spline's end, leaves along the spline's direction there, and stays tangent.

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import type { Vec2 } from "../src/kernel/types.js";
import { kernel, meta, must, refused, solver } from "./support.js";

function open(): PilotCadOps {
  const ops = new PilotCadOps(kernel, solver);
  must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
  return ops;
}

const view = (ops: PilotCadOps) => ops.sketches().at(-1)!;
const at = (ops: PilotCadOps, id: string): Vec2 => view(ops).points.find((p) => p.id === id)!.pos as Vec2;
const unit = (v: Vec2): Vec2 => [v[0] / Math.hypot(...v), v[1] / Math.hypot(...v)];

/** The arc's direction of travel at `p` as drawn (counter-clockwise unless reversed): it leaves its start that way. */
function arcLeaving(ops: PilotCadOps, arc: string): { start: Vec2; dir: Vec2; r: number } {
  const c = view(ops).curves.find((x) => x.id === arc)!;
  if (c.type !== "arc") throw new Error(`${arc} is no arc`);
  const ctr = at(ops, c.center), s = at(ops, c.reversed ? c.end : c.start);
  const v: Vec2 = [s[0] - ctr[0], s[1] - ctr[1]];
  const ccw: Vec2 = unit([-v[1], v[0]]);
  return { start: s, dir: c.reversed ? [-ccw[0], -ccw[1]] : ccw, r: Math.hypot(...v) };
}

describe("a tangent arc from a spline's end (leaving_dir's Spline arm)", () => {
  /** A control point spline through (0,0), (10,10), (20,0), (30,10): it leaves (30,10) along (1,1) and (0,0) along
   *  (−1,−1), its end legs. */
  const spline = (ops: PilotCadOps) => {
    const r = must(ops.sketch.splineControlPoint({ points: [[0, 0], [10, 10], [20, 0], [30, 10]] }, meta(ops, "a control spline")));
    const s = view(ops).curves.find((c) => c.id === r.created!.curves[0])!;
    if (s.type !== "spline") throw new Error("no spline");
    return s;
  };

  // Value: protects=an arc leaves a control point spline's last point along its last leg and its first point against
  // its first leg, starts on that point, ends where asked, and is held tangent (a later move of the leg turns the arc
  // with it); fails_when=the command refuses a spline's end ("no line or arc ends at start"), leaves the wrong way, or
  // draws without the tangency; why_new=#21 landed splines after Tangent Arc took lines and arcs; seam=sketchops
  // leavingDir and planegcs-freeform splineTangentPrims; no_claim=fit point splines (next test).
  it("leaves a control point spline's end along its end leg, held tangent", () => {
    for (const [which, end, want] of [["end", [40, 30], [1, 1]], ["start", [-20, 5], [-1, -1]]] as const) {
      const ops = open();
      const s = spline(ops);
      const q = which === "end" ? s.points.at(-1)! : s.points[0]!;
      const r = must(ops.sketch.arcTangent({ start: q, end: [...end] }, meta(ops, `an arc from the spline's ${which}`)));
      const arc = r.created!.curves[0]!;
      const a = arcLeaving(ops, arc);
      expect(Math.hypot(a.start[0] - at(ops, q)[0], a.start[1] - at(ops, q)[1])).toBeLessThan(1e-9);
      const w = unit([...want]);
      expect(Math.hypot(a.dir[0] - w[0], a.dir[1] - w[1]), which).toBeLessThan(1e-9);
      const c = view(ops).curves.find((x) => x.id === arc)!;
      if (c.type !== "arc") throw new Error("no arc");
      const other = at(ops, c.reversed ? c.start : c.end), ctr = at(ops, c.center);
      expect(Math.abs(Math.hypot(other[0] - ctr[0], other[1] - ctr[1]) - a.r)).toBeLessThan(1e-9);
      expect(view(ops).constraints.some((k) => k.kind.kind === "tangent" && [k.kind.a, k.kind.b].sort().join() === [s.id, arc].sort().join())).toBe(true);
      expect(view(ops).report.status).toBe("ok");
      // The leg's inner point moved: the arc turns with the spline's end direction.
      const inner = which === "end" ? s.points.at(-2)! : s.points[1]!;
      must(ops.sketch.drag({ entity: inner, to: which === "end" ? [24, -4] : [6, 14] }, meta(ops, "bend the end")));
      const leg = unit([at(ops, q)[0] - at(ops, inner)[0], at(ops, q)[1] - at(ops, inner)[1]]);
      const moved = arcLeaving(ops, arc);
      expect(Math.abs(moved.dir[0] * leg[1] - moved.dir[1] * leg[0]), `${which} after the drag`).toBeLessThan(1e-6);
    }
  });

  // Value: protects=a fit point spline's end is refused by what keeps it out (NuoCAD holds no tangency to a fit point
  // spline: its end direction depends on all its points), not as "no line or arc ends at start"; fails_when=the arc lands
  // untied, or the message hides the spline; why_new=same; seam=same; no_claim=upstream, which draws it (a deviation
  // until fit point splines take Tangent).
  it("refuses a fit point spline's end, naming why", () => {
    const ops = open();
    const r = must(ops.sketch.splineFitPoint({ points: [[0, 0], [10, 10], [20, 0], [30, 10]] }, meta(ops, "a fit spline")));
    const s = view(ops).curves.find((c) => c.id === r.created!.curves[0])!;
    if (s.type !== "spline") throw new Error("no spline");
    for (const params of [{ start: s.points.at(-1)!, end: [40, 30] }, { start: s.points.at(-1)!, end: [40, 30], curve: s.id }]) {
      const e = refused(ops.sketch.arcTangent(params as never, meta(ops, "from the fit spline")), "BadParams");
      expect(e.what).toContain(`${s.id} is a fit point spline`);
    }
  });
});
