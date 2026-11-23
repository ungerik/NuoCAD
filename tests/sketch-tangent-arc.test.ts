// sketch.arc.tangent from a spline's end (upstream crates/engine/src/cmd/sketch_create.rs leaving_dir at 578451de: a
// spline leaves its last point along its end tangent, its first point against its start tangent; an ellipse has no ends
// to leave), called through PilotCadOps as an agent would. Upstream has no test of a spline start; the expectations are
// its geometry: the arc starts on the spline's end, leaves along the spline's direction there, and stays tangent.

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import type { Vec2 } from "../src/kernel/types.js";
import { expectClose, kernel, meta, must, refused, solver } from "./support.js";
import { splinePolyline } from "../src/sketch/curves.js";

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

  // Value: protects=an arc leaves a fit point spline's end along its natural cubic's end tangent (upstream leaving_dir's
  // Spline arm, spline_end_tangent_mode), starts on that end, and stays tangent when a fit point is dragged and the
  // spline's end direction turns (planegcs-freeform.ts solves again while it moves); fails_when=the command refuses the
  // fit spline (TODOS "Sketch: what the 2026-11-22 round left"), leaves the wrong way, or the arc keeps its old direction
  // after the drag; why_new=Tangent to a fit point spline held; seam=sketchops leavingDir, spline.ts fitEndDirection,
  // planegcs-freeform solveFollowingFitEnds; no_claim=two fit point splines tangent (refused).
  it("leaves a fit point spline's end along its end tangent, held tangent as the spline bends", () => {
    for (const which of ["end", "start"] as const) {
      const ops = open();
      const r = must(ops.sketch.splineFitPoint({ points: [[0, 0], [10, 10], [20, 0], [30, 10]] }, meta(ops, "a fit spline")));
      const s = view(ops).curves.find((c) => c.id === r.created!.curves[0])!;
      if (s.type !== "spline") throw new Error("no spline");
      const q = which === "end" ? s.points.at(-1)! : s.points[0]!;
      const leaving = (): Vec2 => {
        // The natural cubic's direction at the end, from the curve itself: its last (first) piece's end tangent.
        const sp = view(ops).curves.find((c) => c.id === s.id)!;
        if (sp.type !== "spline") throw new Error("no spline");
        const pts = sp.points.map((id) => at(ops, id));
        const near = which === "end" ? pts.at(-1)! : pts[0]!;
        // Sampled along the curve a hair from the end (the curve's own evaluation, curves.ts).
        const poly = splinePolyline(pts, false, 3, false);
        const inner = which === "end" ? poly.at(-2)! : poly[1]!;
        return unit([near[0] - inner[0], near[1] - inner[1]]);
      };
      const arc = must(ops.sketch.arcTangent({ start: q, end: which === "end" ? [45, 25] : [-15, 10] }, meta(ops, `an arc from the spline's ${which}`))).created!.curves[0]!;
      const a = arcLeaving(ops, arc);
      expect(Math.hypot(a.start[0] - at(ops, q)[0], a.start[1] - at(ops, q)[1])).toBeLessThan(1e-9);
      const w = leaving();
      expect(Math.abs(a.dir[0] * w[1] - a.dir[1] * w[0]), which).toBeLessThan(1e-2); // sampled: one span's 1/24th
      expect(a.dir[0] * w[0] + a.dir[1] * w[1], which).toBeGreaterThan(0); // onward, not back
      expect(view(ops).constraints.some((k) => k.kind.kind === "tangent" && [k.kind.a, k.kind.b].sort().join() === [s.id, arc].sort().join())).toBe(true);
      expect(view(ops).report).toMatchObject({ status: "ok", redundant: [] });
      // A fit point dragged: the end direction turns, and the arc with it.
      const inner = which === "end" ? s.points.at(-2)! : s.points[1]!;
      must(ops.sketch.drag({ entity: inner, to: which === "end" ? [22, 8] : [8, 2] }, meta(ops, "bend the spline")));
      expect(view(ops).report.status).toBe("ok");
      const moved = arcLeaving(ops, arc), now = leaving();
      expect(Math.abs(moved.dir[0] * now[1] - moved.dir[1] * now[0]), `${which} after the drag`).toBeLessThan(1e-2);
      expect(Math.abs(moved.dir[0] * w[1] - moved.dir[1] * w[0]), `${which}: the direction did turn`).toBeGreaterThan(1e-2);
      // A bend the other way, far enough that a pass which let the spline's end move turned its direction back and forth
      // without settling (found in the app: the drag was refused as held).
      must(ops.sketch.drag({ entity: inner, to: which === "end" ? [22, -6] : [8, 16] }, meta(ops, "bend it back")));
      const back = arcLeaving(ops, arc), there = leaving();
      expect(Math.abs(back.dir[0] * there[1] - back.dir[1] * there[0]), `${which} after the second drag`).toBeLessThan(1e-2);
      expectClose(at(ops, inner), which === "end" ? [22, -6] : [8, 16], 1e-6);
      // Undo and redo replay both steps: the arc lands tangent again.
      must(ops.edit.undo(meta(ops, "back")));
      must(ops.edit.redo(meta(ops, "forward")));
      expect(view(ops).report.status).toBe("ok");
    }
  });

  // Value: protects=a periodic fit spline has no end to leave, said as for any point no curve ends at; fails_when=a
  // periodic spline's seam is taken for an end; why_new=the fit spline arm above; seam=leavingDir; no_claim=none.
  it("refuses a periodic spline's seam: no end to leave", () => {
    const ops = open();
    const r = must(ops.sketch.splineFitPoint({ points: [[0, 0], [10, 10], [20, 0], [10, -10], [0, 0]], periodic: true }, meta(ops, "a closed spline")));
    const s = view(ops).curves.find((c) => c.id === r.created!.curves[0])!;
    if (s.type !== "spline") throw new Error("no spline");
    expect(refused(ops.sketch.arcTangent({ start: s.points[0]!, end: [-10, 10] }, meta(ops, "from its seam")), "BadParams").what).toContain("ends at `start`");
  });
});
