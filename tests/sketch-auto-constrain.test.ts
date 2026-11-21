// sketch.auto_constrain, pinned to upstream's crates/engine/src/cmd/sketch_constraints_tests.rs at 578451de
// (auto_constrain_fully_constrains_a_rough_sketch, auto_constrain_dimensions_construction_curves_without_moving_them,
// auto_constrain_construction_circle_respects_options_and_existing_constraints), called as an agent would.

import { describe, expect, it } from "vitest";
import { PilotCadOps, type OpResult } from "../src/ops/cadops.js";
import { kernel, meta, must, refused, solver } from "./support.js";

function open(): PilotCadOps {
  const ops = new PilotCadOps(kernel, solver);
  must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
  return ops;
}
const added = (r: OpResult) => [...r.created!.constraints, ...r.created!.dimensions];

describe("sketch.auto_constrain", () => {
  // Value: protects=a crooked rectangle and a circle end fully constrained: lines straightened, sizes and positions
  // dimensioned; fails_when=any freedom is left, or no horizontal or diameter is inferred; why_new=the command is new;
  // seam=autoConstrain's order and try-add; no_claim=which exact constraints (the order decides among equivalents).
  it("fully constrains a rough sketch (auto_constrain_fully_constrains_a_rough_sketch)", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [40, 0.004], [40.003, 30], [0, 30.002]], closed: true }, meta(ops, "a crooked rectangle")));
    must(ops.sketch.circleCenter({ center: [20, 15], radius: 5 }, meta(ops, "a circle inside")));
    const r = must(ops.sketch.autoConstrain({}, meta(ops, "constrain it all")));
    expect(r.evaluation.sketch!.dof).toBe(0);
    const si = must(ops.sketch.inspect({}));
    expect(si.fully_constrained).toBe(true);
    expect(si.constraints.filter((c) => c.name === "Horizontal").length).toBeGreaterThanOrEqual(2);
    expect(si.constraints.some((c) => c.type === "diameter")).toBe(true);
    expect(added(r).length).toBeGreaterThan(0);
  });

  // Value: protects=construction circles, lines and arcs get their size and position dimensioned without moving;
  // fails_when=a point or radius moves, or freedom is left; why_new=the command is new; seam=the dims pass.
  it("dimensions construction curves without moving them (auto_constrain_dimensions_construction_curves_without_moving_them)", () => {
    const shapes = [
      ["circle", "diameter", (o: PilotCadOps) => o.sketch.circleCenter({ center: [20, 15], radius: 5 }, meta(o, "a circle"))],
      ["line", "length", (o: PilotCadOps) => o.sketch.line({ points: [[10, 20], [30, 35]] }, meta(o, "a line"))],
      ["arc", "radius", (o: PilotCadOps) => o.sketch.arcCenterPoint({ center: [20, 15], start: [25, 15], end: [20, 20] }, meta(o, "an arc"))],
    ] as const;
    for (const [what, dimension, create] of shapes) {
      const ops = open();
      const curves = must(create(ops)).created!.curves;
      must(ops.sketch.construction({ curves: [...curves], value: true }, meta(ops, "construction")));
      const before = ops.sketches().at(-1)!;
      const r = must(ops.sketch.autoConstrain({ datum: "origin" }, meta(ops, "constrain")));
      expect(r.evaluation.sketch!.dof, what).toBe(0);
      const si = must(ops.sketch.inspect({}));
      expect(si.fully_constrained, what).toBe(true);
      expect(si.constraints.some((c) => c.type === dimension), what).toBe(true);
      const after = ops.sketches().at(-1)!;
      expect(after.curves.map((c) => [c.id, c.construction])).toEqual(before.curves.map((c) => [c.id, true]));
      for (const p of before.points) {
        const q = after.points.find((x) => x.id === p.id)!.pos;
        expect(Math.hypot(q[0] - p.pos[0], q[1] - p.pos[1]), `${what} ${p.id}`).toBeLessThan(1e-6);
      }
    }
  });

  // Value: protects=dimensions: false adds no dimensions (a lone circle keeps its 3 degrees of freedom), a second run on
  // a fully constrained sketch adds nothing, undo and redo take the step back and forth, and the step replays as
  // recorded; fails_when=a run adds a constraint that removes no freedom, or a replay infers again; why_new=the
  // command is new; seam=try-add and the recorded decision.
  it("respects its options and existing constraints, and replays what it recorded", () => {
    const ops = open();
    must(ops.sketch.circleCenter({ center: [20, 15], radius: 5 }, meta(ops, "a circle")));
    const none = must(ops.sketch.autoConstrain({ dimensions: false }, meta(ops, "no dimensions")));
    expect(none.evaluation.sketch!.dof).toBe(3);
    expect(added(none)).toEqual([]);
    const all = must(ops.sketch.autoConstrain({}, meta(ops, "with dimensions")));
    expect(all.evaluation.sketch!.dof).toBe(0);
    const constrained = ops.sketches().at(-1)!;
    must(ops.undo(meta(ops, "undo")));
    expect(must(ops.sketch.inspect({})).dof).toBe(3);
    must(ops.redo(meta(ops, "redo")));
    expect(ops.sketches().at(-1)!.constraints).toEqual(constrained.constraints);
    const again = must(ops.sketch.autoConstrain({}, meta(ops, "again")));
    expect(added(again)).toEqual([]);
    const fresh = PilotCadOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry));
    expect(fresh.sketches().at(-1)!.constraints).toEqual(constrained.constraints);
  });

  // Value: protects=the two inference passes before the levels: a free point within `tolerance` of a line's end is tied
  // to it, and a line leaving an arc's end nearly along the arc becomes tangent there, the line then square to the
  // radius; fails_when=the coincident pass or the tangent-joint pass stops adding (or adds at a gap past the tolerance);
  // why_new=the other tests draw closed chains and circles, so neither pass runs in them; seam=none (sketch.auto_constrain
  // through PilotCadOps); no_claim=ends tied by a coincident constraint (the next test).
  it("ties points within the tolerance and makes a line tangent where it leaves an arc's end", () => {
    const ops = open();
    const s = Math.SQRT1_2 * 10;
    must(ops.sketch.arcCenterPoint({ center: [0, 0], start: [10, 0], end: [s, s] }, meta(ops, "an eighth of a circle")));
    // From the arc's end, 0.2° off its tangent there (within the 1° default).
    must(ops.sketch.line({ points: ["a1.end", [0.05, 2 * s]], infer: false }, meta(ops, "a line leaving it")));
    must(ops.sketch.line({ points: [[40, 0], [50, 10]], infer: false, connect: false }, meta(ops, "a slanted line")));
    const near = must(ops.sketch.point({ point: [50.006, 10.006], connect: false }, meta(ops, "a point 0.0085 from its end"))).created!.points[0]!;
    const far = must(ops.sketch.point({ point: [40.02, 0], connect: false }, meta(ops, "a point 0.02 from its start"))).created!.points[0]!;
    const r = must(ops.sketch.autoConstrain({ dimensions: false }, meta(ops, "infer")));
    const kinds = ops.sketches().at(-1)!.constraints.filter((c) => r.created!.constraints.includes(c.id)).map((c) => c.kind);
    expect(kinds).toContainEqual({ kind: "tangent", a: "a1", b: "l1" });
    expect(kinds).toContainEqual({ kind: "coincident", a: "l2.end", b: near });
    expect(kinds.some((k) => JSON.stringify(k).includes(far)), "a point 0.02 away is tied").toBe(false);
    const at = (id: string) => ops.sketches().at(-1)!.points.find((p) => p.id === id)!.pos;
    const e = at("a1.end"), c = at("a1.center"), f = at("l1.end");
    const d = [f[0] - e[0], f[1] - e[1]], rad = [e[0] - c[0], e[1] - c[1]];
    expect((d[0]! * rad[0]! + d[1]! * rad[1]!) / (Math.hypot(d[0]!, d[1]!) * Math.hypot(rad[0]!, rad[1]!))).toBeCloseTo(0, 9);
  });

  // Value: protects=a line drawn and then an arc drawn from its end (NuoCAD ties the two ends with a coincident, upstream
  // shares one point) are made tangent where they meet; fails_when=the tangent pass matches only shared point ids (the
  // /ship coverage audit's bug: horizontal was added, tangent never); why_new=the test above shares the point;
  // seam=none; no_claim=which way round the pair is recorded.
  it("makes ends tied by a coincident tangent too, as a drawn line and arc are", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [10, 0]], infer: false }, meta(ops, "a level line")));
    // An arc about (10, 5) from the line's end: its tangent there runs along +x, so it leaves the line tangentially.
    must(ops.sketch.arcCenterPoint({ center: [10, 5], start: [10, 0], sweep: 90 }, meta(ops, "an arc from its end, tied there")));
    const sk = ops.sketches().at(-1)!;
    expect(sk.constraints.some((c) => c.kind.kind === "coincident")).toBe(true); // tied, not shared
    const r = must(ops.sketch.autoConstrain({ dimensions: false }, meta(ops, "infer")));
    const kinds = ops.sketches().at(-1)!.constraints.filter((c) => r.created!.constraints.includes(c.id)).map((c) => c.kind.kind);
    expect(kinds).toContain("tangent");
  });

  // Generated by the /ship coverage audit (the merge of #21 splines and ellipses: the tangent and size passes keep to
  // lines, circles and arcs, as upstream's run_auto).
  // Value: protects=auto_constrain runs on a sketch with an ellipse and a spline: their points are positioned from the
  // datum, no length, radius or tangent names them, nothing moves, and only the ellipse's radius across stays free;
  // fails_when=the size pass reads an ellipse or a spline as a line (the run is refused), or dimensions them; why_new=the
  // tests above have lines, circles and arcs only; seam=none; no_claim=a fit point spline's shape between its points.
  it("positions an ellipse's and a spline's points and leaves their curves to the other commands", () => {
    const ops = open();
    must(ops.sketch.ellipse({ center: [-30, 0], major: [-20, 0], minor_radius: 4, axes: false }, meta(ops, "an ellipse")));
    must(ops.sketch.splineControlPoint({ points: [[20, 0], [25, 5], [30, 0]] }, meta(ops, "a control point spline")));
    must(ops.sketch.line({ points: [[0, 20], [10, 20.001]], infer: false, connect: false }, meta(ops, "a nearly level line")));
    const before = ops.sketches().at(-1)!.points;
    const r = must(ops.sketch.autoConstrain({}, meta(ops, "constrain it all")));
    expect(r.evaluation.sketch!.dof, "only the ellipse's radius across is left").toBe(1);
    const sk = ops.sketches().at(-1)!;
    const kinds = sk.constraints.filter((c) => added(r).includes(c.id)).map((c) => c.kind);
    expect(kinds.some((k) => k.kind === "horizontal" && k.curve === "l1")).toBe(true);
    for (const k of kinds) {
      expect(["tangent", "radius", "diameter"], JSON.stringify(k)).not.toContain(k.kind);
      if (k.kind === "length") expect(k.curve).toBe("l1");
    }
    for (const q of ["e1.center", "e1.major", "s1.start", "s1.p1", "s1.end"]) {
      expect(kinds.some((k) => k.kind === "distance_x" && k.b === q) && kinds.some((k) => k.kind === "distance_y" && k.b === q), q).toBe(true);
    }
    // The ellipse and the spline stay where they were drawn (the nearly level line turns level, so it moves a little).
    for (const p of before.filter((x) => x.id.startsWith("e1.") || x.id.startsWith("s1."))) {
      const q = sk.points.find((x) => x.id === p.id)!.pos;
      expect(Math.hypot(q[0] - p.pos[0], q[1] - p.pos[1]), p.id).toBeLessThan(1e-9);
    }
    must(ops.sketch.dimension({ entities: ["e1"], type: "radius", value: 4 }, meta(ops, "the ellipse's radius across")));
    expect(must(ops.sketch.inspect({})).fully_constrained).toBe(true);
  });

  // Value: protects=bad params are typed refusals that change nothing, and a tolerance of 0 or less reads as the
  // default as upstream; fails_when=one lands or throws; why_new=the command is new; seam=paramsError and autoConstrain.
  it("refuses bad params, and reads a non-positive tolerance as the default", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [10, 0.001]] }, meta(ops, "nearly level")));
    const rev = ops.getState().revision;
    refused(ops.sketch.autoConstrain({ tolerance: "1" as unknown as number }, meta(ops, "text")), "BadParams");
    refused(ops.sketch.autoConstrain({ dimensions: 1 as unknown as boolean }, meta(ops, "not a flag")), "BadParams");
    refused(ops.sketch.autoConstrain({ datum: "nowhere" }, meta(ops, "no such point")), "BadParams");
    refused(ops.sketch.autoConstrain({ extra: 1 } as never, meta(ops, "unknown key")), "BadParams");
    expect(ops.getState().revision).toBe(rev);
    const r = must(ops.sketch.autoConstrain({ tolerance: -1, angle_tolerance: 0, dimensions: false }, meta(ops, "defaults")));
    expect(ops.sketches().at(-1)!.constraints.some((c) => r.created!.constraints.includes(c.id) && c.kind.kind === "horizontal")).toBe(true);
  });
});
