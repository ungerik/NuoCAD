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
