// The sketch as it was last solved, which a replay gives a solver that cannot solve a changed sketch from where it was drawn
// (Replayer.lastSolved, SolveOptions.solved). The solver asks for it only where a sketch does not solve as it stands, so a stand-in asks here: it gives up on every solve
// whose dimensions are further than 10 mm from what is drawn, as the kernel's solver may, until it is told where to start.

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import { curveById, dist, lineEnds, type SketchModel } from "../src/sketch/model.js";
import { SolverCrashed, SolverRestarting, type SketchSolver, type SolveOptions } from "../src/sketch/solver.js";
import { kernel, meta, must, solver } from "./support.js";

/** What was asked for, as the length the given state has, or null for none. */
type Asked = (number | null)[];

const lengthOf = (m: SketchModel, line = "l1") => {
  return Math.round(dist(...lineEnds(m, curveById(m, line))) * 1e6) / 1e6;
};
const asked10 = (asked: Asked): SketchSolver => ({
  solve: (m, options: SolveOptions = {}) => {
    const far = m.constraints.some((c) => c.kind.kind === "length" && !c.driven && Math.abs(c.kind.value - lengthOf(m, c.kind.curve)) > 10);
    if (far && options.solved) {
      const from = options.solved();
      asked.push(from ? lengthOf(from) : null);
      if (!from) return { status: "failed", dof: -1, redundant: [], conflicting: [], solver: "stand-in" };
      for (const p of m.points) p.pos = from.points.find((q) => q.id === p.id)?.pos ?? p.pos;
    }
    const { solved: _solved, ...rest } = options;
    return solver.solve(m, rest);
  },
  determined: (m) => solver.determined(m),
  freedoms: (m, d) => solver.freedoms(m, d),
});

/** A line drawn 20 long, dimensioned at 20. */
function dimensioned(asked: Asked) {
  const ops = new PilotCadOps(kernel, asked10(asked));
  const sketch = must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch"))).feature!;
  must(ops.sketch.line({ points: [[5, 5], [25, 5]], infer: false, connect: false }, meta(ops, "a line")));
  const length = must(ops.sketch.dimension({ entities: ["l1"], type: "length", value: 20 }, meta(ops, "its length"))).feature!;
  asked.length = 0;
  return { ops, sketch, length };
}
/** The lengths of the states that were given. */
const given = (asked: Asked) => [...new Set(asked.filter((x) => x !== null))].sort((a, b) => a - b);
const now = (ops: PilotCadOps) => lengthOf(ops.sketches().at(-1)! as unknown as SketchModel);

describe("the last solved state of a sketch", () => {
  it("is the one before the change, however far that is from the drawing", () => {
    const asked: Asked = [], { ops, length } = dimensioned(asked);
    for (const value of [28, 36, 60]) {
      must(ops.amend(length, { value }, meta(ops, "longer")));
      expect(now(ops)).toBeCloseTo(value, 6);
    }
    // 28 solves from the drawing; 36 starts from 28, 60 from 36.
    expect(given(asked)).toEqual([28, 36]);
  });

  it("is the same when the design is opened again, and when the change is taken back and made again", () => {
    const asked: Asked = [], { ops, length } = dimensioned(asked);
    for (const value of [28, 36, 60]) must(ops.amend(length, { value }, meta(ops, "longer")));
    // A long way back does not nest.
    for (let i = 0; i < 40; i++) must(ops.amend(length, { value: 70 + i }, meta(ops, "a little longer")));
    for (let i = 0; i < 40; i++) must(ops.undo(meta(ops, "back")));
    const points = ops.sketches().at(-1)!.points;
    asked.length = 0;
    const again = PilotCadOps.fromEntries(kernel, asked10(asked), ops.entries().map((e) => e.entry));
    expect(again.sketches().at(-1)!.points).toEqual(points);
    expect(given(asked)).toEqual([28, 36]);
    must(ops.undo(meta(ops, "back")));
    expect(now(ops)).toBeCloseTo(36, 6);
    must(ops.redo(meta(ops, "forth")));
    expect(ops.sketches().at(-1)!.points).toEqual(points);
  });

  it("follows a parameter that is changed, wherever it was made", () => {
    for (const after of [false, true]) {
      const asked: Asked = [], { ops, length } = dimensioned(asked);
      if (after) must(ops.sketch.point({ point: [0, 40], connect: false }, meta(ops, "a point beside it")));
      must(ops.parameters.add({ name: "w", expression: "20 mm" }, meta(ops, "a parameter")));
      must(ops.amend(length, { value: "w" }, meta(ops, "driven by it")));
      asked.length = 0;
      for (const value of [28, 36, 44]) must(ops.parameters.change({ name: "w", expression: `${value} mm` }, meta(ops, "longer")));
      expect(now(ops)).toBeCloseTo(44, 6);
      expect(given(asked)).toEqual([28, 36]);
    }
  });

  it("is looked up again after the solver started again, and does without a design that crashes it", () => {
    const asked: Asked = [], works = asked10(asked);
    let fails: Error | null = null;
    // Solves of the length 28 throw while `fails` is set: that is the design before the last change.
    const flaky: SketchSolver = { ...works, solve: (m, options) => {
      if (fails && m.constraints.some((c) => c.kind.kind === "length" && c.kind.value === 28)) throw fails;
      return works.solve(m, options);
    } };
    const drawn = dimensioned(asked);
    must(drawn.ops.amend(drawn.length, { value: 28 }, meta(drawn.ops, "longer")));
    const open = () => PilotCadOps.fromEntries(kernel, flaky, drawn.ops.entries().map((e) => e.entry));
    fails = new SolverRestarting("starting again");
    const ops = open();
    expect(ops.amend(drawn.length, { value: 36 }, meta(ops, "longer")).ok).toBe(false);
    fails = null;
    must(ops.amend(drawn.length, { value: 36 }, meta(ops, "longer")));
    expect(now(ops)).toBeCloseTo(36, 6);
    // The design at 20 is the last one solved then, and 36 is too far from it: 20 starts nothing but what is given.
    fails = new SolverCrashed("crashed");
    const crashing = open();
    asked.length = 0;
    must(crashing.amend(drawn.length, { value: 36 }, meta(crashing, "longer")));
    expect(given(asked)).toEqual([20]);
  });

  it("is that after the step, not of the sketch as later steps left it", () => {
    const asked: Asked = [], { ops, length } = dimensioned(asked);
    must(ops.amend(length, { value: 28 }, meta(ops, "longer")));
    must(ops.sketch.point({ point: [0, 40], connect: false }, meta(ops, "a point beside it")));
    must(ops.amend(length, { value: 50 }, meta(ops, "longer still")));
    expect(given(asked)).toEqual([28]);
    expect(ops.sketches().at(-1)!.points).toHaveLength(4);
  });

  it("has a projection where the sketch it is from was edited to since", () => {
    const states: SketchModel[] = [], asked: Asked = [], works = asked10(asked);
    const ops = new PilotCadOps(kernel, { ...works, solve: (m, { solved, ...options } = {}) =>
      works.solve(m, { ...options, ...(solved ? { solved: () => { const from = solved(); if (from) states.push(from); return from; } } : {}) }) });
    const from = must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch"))).feature!;
    const circle = must(ops.sketch.circleCenter({ center: [0, 40], radius: 3 }, meta(ops, "a circle"))).created!.curves[0]!;
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "another sketch")));
    must(ops.sketch.project({ refs: [{ sketch: from, curve: circle }] }, meta(ops, "the circle")));
    const line = must(ops.sketch.line({ points: [[5, 5], [25, 5]], infer: false, connect: false }, meta(ops, "a line"))).created!.curves[0]!;
    const length = must(ops.sketch.dimension({ entities: [line], type: "length", value: 20 }, meta(ops, "its length"))).feature!;
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.sketch.edit({ sketch: from }, meta(ops, "the first again")));
    must(ops.sketch.move({ entities: [circle], translate: [0, 30] }, meta(ops, "further up")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    states.length = 0;
    must(ops.amend(length, { value: 36 }, meta(ops, "longer")));
    const centre = (m: Pick<SketchModel, "points" | "curves">) => m.points.find((p) => p.id === (m.curves.find((c) => c.type === "circle") as { center: string }).center)!.pos;
    expect(centre(ops.sketches().at(-1)! as unknown as SketchModel)).toEqual([0, 70]);
    expect(states.length).toBeGreaterThan(0);
    for (const s of states) expect(centre(s)).toEqual([0, 70]);
  });

  it("is the one before the sketch a projection is from was edited, not one further back", () => {
    const asked: Asked = [], ops = new PilotCadOps(kernel, asked10(asked));
    const from = must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch"))).feature!;
    const circle = must(ops.sketch.circleCenter({ center: [0, 40], radius: 3 }, meta(ops, "a circle"))).created!.curves[0]!;
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "another sketch")));
    must(ops.sketch.project({ refs: [{ sketch: from, curve: circle }] }, meta(ops, "the circle")));
    const line = must(ops.sketch.line({ points: [[5, 5], [25, 5]], infer: false, connect: false }, meta(ops, "a line"))).created!.curves[0]!;
    const length = must(ops.sketch.dimension({ entities: [line], type: "length", value: 20 }, meta(ops, "its length"))).feature!;
    must(ops.sketch.finish({}, meta(ops, "done")));
    for (const value of [28, 36]) must(ops.amend(length, { value }, meta(ops, "longer")));
    must(ops.sketch.edit({ sketch: from }, meta(ops, "the first again")));
    asked.length = 0;
    must(ops.sketch.move({ entities: [circle], translate: [0, 30] }, meta(ops, "further up")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    // The length is 36 just before the edit; 28 is the state two changes back.
    expect(asked.at(-1)).toBe(36);
  });

  it("is none for a new dimension, and none that other constraints held", () => {
    const asked: Asked = [], { ops } = dimensioned(asked);
    must(ops.sketch.line({ points: [[5, 50], [25, 50]], infer: false, connect: false }, meta(ops, "another line")));
    const d = must(ops.sketch.dimension({ entities: ["l1.start", "l2.start"], type: "vertical", value: 45 }, meta(ops, "between them"))).feature!;
    asked.length = 0;
    // It measures the second line from now on: where the vertical distance had put the lines says nothing of that.
    expect(ops.amend(d, { entities: ["l2"], type: "length", value: 45 }, meta(ops, "the other line's length")).ok).toBe(false);
    expect(asked.length).toBeGreaterThan(0);
    expect(given(asked)).toEqual([]);
    // Nor has a new one been solved before.
    asked.length = 0;
    expect(ops.sketch.dimension({ entities: ["l2"], type: "length", value: 45 }, meta(ops, "its own")).ok).toBe(false);
    expect(asked.length).toBeGreaterThan(0);
    expect(given(asked)).toEqual([]);
  });
});
