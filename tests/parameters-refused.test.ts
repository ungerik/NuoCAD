// A parameter change a sketch cannot take is refused and nothing changes (src/ops/sketchTakes.ts; owner, 2026-12-25). The
// cases and words are upstream's: crates/engine/src/cmd/parameters_tests.rs at 0b976da3bc2406ccde5b057f049805e1a13a8ab6
// (#28499, #33947, #36177, #9729), and what its command line answers for the negative, zero and turned-over distances.

import { describe, expect, it } from "vitest";
import { PilotCadOps, type OpResult } from "../src/ops/cadops.js";
import type { Result } from "../src/ops/errors.js";
import type { ReplayState } from "../src/ops/replay.js";
import { sketchRefuses } from "../src/ops/sketchTakes.js";
import { expectClose, kernel, meta, must, refused, reopened, solver } from "./support.js";

const call = (ops: PilotCadOps, id: string, params: Record<string, unknown>): Result<OpResult> => ops.execute(id, params, meta(ops, id));
const run = (ops: PilotCadOps, ...calls: readonly (readonly [string, Record<string, unknown>])[]) => calls.map(([id, params]) => must(call(ops, id, params)));
const volume = (ops: PilotCadOps, body = "Block") => ops.getState().bodies.find((b) => b.name === body)!.measures.volume_mm3!;
const change = (ops: PilotCadOps, name: string, expression: string) => call(ops, "parameters.change", { name, expression });
const failing = (ops: PilotCadOps) => ops.getState().steps.filter((s) => s.status !== "ok" && s.status !== "retracted").map((s) => s.stepId);

/** Refuses the call, says why, and leaves the log, the values and the shapes as they were. */
function refuses(ops: PilotCadOps, id: string, params: Record<string, unknown>): string {
  const log = JSON.stringify(ops.entries()), volumes = ops.getState().bodies.map((b) => b.measures.volume_mm3);
  const what = refused(call(ops, id, params), "BadParams").what;
  expect(what).toContain("; the values were not changed");
  expect(JSON.stringify(ops.entries())).toBe(log);
  expect(ops.getState().bodies.map((b) => b.measures.volume_mm3)).toEqual(volumes);
  return what;
}

/** Upstream's part_with_conflicting_base_sketch: a 40 × 20 block whose length `w` two 25 mm legs cap at 50. */
function capped(): PilotCadOps {
  const ops = new PilotCadOps(kernel, solver);
  run(
    ops,
    ["parameters.add", { name: "w", expression: "40 mm" }],
    ["parameters.add", { name: "h", expression: "10 mm" }],
    ["sketch.create", { plane: "XY", name: "Base" }],
    ["sketch.rectangle.two_point", { p0: [0, 0], p1: [40, 20] }],
    ["sketch.dimension", { entities: ["l1"], value: "w" }],
    ["sketch.dimension", { entities: ["l2"], value: 20 }],
    ["sketch.line", { points: [[0, 0], [20, 15]], construction: true, infer: false }],
    ["sketch.line", { points: [[20, 15], [40, 0]], construction: true, infer: false }],
  );
  const legs = ops.sketches().at(-1)!.curves.slice(-2).map((c) => c.id);
  run(
    ops,
    ["sketch.dimension", { entities: [legs[0]], value: 25 }],
    ["sketch.dimension", { entities: [legs[1]], value: 25 }],
    ["sketch.finish", {}],
    ["solid.extrude", { distance: "h", name: "Block" }],
  );
  return ops;
}

/** Two lines 20 mm apart, the horizontal distance between them read from `w` as `value`. */
function apart(value = "w"): PilotCadOps {
  const ops = new PilotCadOps(kernel, solver);
  run(
    ops,
    ["parameters.add", { name: "w", expression: "20 mm" }],
    ["sketch.create", { plane: "XY", name: "S" }],
    ["sketch.line", { points: [[0, 0], [0, 30]], infer: false }],
    ["sketch.line", { points: [[20, 0], [20, 30]], infer: false }],
    ["sketch.dimension", { entities: ["l1.start", "l2.start"], type: "horizontal", value }],
    ["sketch.finish", {}],
  );
  return ops;
}
/** How far the second line stands to the right of the first. */
const gap = (ops: PilotCadOps) => {
  const s = ops.sketches().at(-1)!;
  const at = (id: string) => s.points.find((p) => p.id === (s.curves.find((c) => c.id === id) as unknown as { start: string }).start)!.pos[0];
  return at("l2") - at("l1");
};

describe("a parameter change its sketch cannot take", () => {
  // Value: protects=a change that makes the sketch's own dimensions conflict is refused, alone, in a batch and in an
  // import, and names the constraints; fails_when=it lands, drops a dimension and rebuilds the solid to a wrong shape, as
  // NuoCAD did until 2026-12-25; why_new=the rule is new.
  it("is refused when the sketch's constraints would conflict, and names them", () => {
    const ops = capped();
    const what = refuses(ops, "parameters.change", { name: "w", expression: "60 mm" });
    expect(what).toMatch(/sketch `Base`: its constraints would conflict \(k\d+(, k\d+)+\)/);
    // One value in a batch refuses the whole batch: the height stays too (upstream a_batch_with_one_change_…).
    refuses(ops, "parameters.change", { changes: { w: "60 mm", h: "15 mm" } });
    refuses(ops, "parameters.import", { text: "name,unit,expression\nw,mm,60 mm\nh,mm,15 mm\n" });
    // Tried without writing it, the refusal is the same.
    expect(refused(ops.parameters.preview({ w: "60 mm" }), "BadParams").what).toBe(what);
    // A value the legs reach is taken, and undone like any other.
    must(change(ops, "w", "45 mm"));
    expectClose(volume(ops), 45 * 20 * 10, 1e-4);
    must(ops.undo(meta(ops, "undo")));
    expectClose(volume(ops), 40 * 20 * 10, 1e-4);
    expect(failing(ops)).toEqual([]);
  });

  // Upstream #33947's test and `a_value_that_over_constrains_a_sketch_names_what_it_conflicts_with`: two angles from one
  // line to two parallel lines.
  it("names the two angles and the Parallel between them, and nothing else", () => {
    const ops = new PilotCadOps(kernel, solver);
    run(
      ops,
      ["parameters.add", { name: "A", expression: "30 deg" }],
      ["sketch.create", { plane: "XY", name: "Angles" }],
      ["sketch.line", { points: [[0, 0], [30, 0]], infer: false }],
      ["sketch.line", { points: [[0, 10], [30, 11]], infer: false }],
      ["sketch.line", { points: [[40, 0], [60, 15]], infer: false }],
      ["sketch.dimension", { entities: ["l3", "l1"], type: "angle", value: "A" }],
      ["sketch.dimension", { entities: ["l3", "l2"], type: "angle", value: 30 }],
      ["sketch.constraint.parallel", { a: "l1", b: "l2" }],
      ["sketch.finish", {}],
    );
    const want = ops.sketches().at(-1)!.constraints.filter((c) => c.kind.kind === "angle" || c.kind.kind === "parallel").map((c) => c.id).sort();
    expect(want).toHaveLength(3);
    const what = refuses(ops, "parameters.change", { name: "A", expression: "40 deg" });
    expect(/would conflict \(([^)]*)\)/.exec(what)![1]!.split(", ").sort()).toEqual(want);
  });

  // Upstream `a_dimension_change_a_fixed_line_blocks_names_the_line` (#36177). The Fix comes before the join: one placed
  // after everything it would block pins the line where the new value puts it (docs/cad-api.md, sketch.constraint.fix).
  it("names a fixed line that is in the way, and only that one", () => {
    const ops = new PilotCadOps(kernel, solver);
    run(
      ops,
      ["parameters.add", { name: "d", expression: "36 mm" }],
      ["sketch.create", { plane: "XY", name: "Plate" }],
      ["sketch.circle.center", { center: [0, 0], radius: 18 }],
      ["sketch.dimension", { entities: ["c1"], type: "diameter", value: "d" }],
      ["sketch.line", { points: [[18, 0], [40, 10]], infer: false }],
      ["sketch.line", { points: [[60, 0], [80, 10]], infer: false }],
      ["sketch.constraint.fix", { entities: ["l1", "l2"] }],
      ["sketch.constraint.coincident", { a: "l1.start", b: "c1" }],
      ["sketch.finish", {}],
    );
    const what = refuses(ops, "parameters.change", { name: "d", expression: "26 mm" });
    expect(what).toContain("`l1` (a line) is fixed, so it cannot move: Fix/Unfix releases it; the values were not changed");
    expect(what).not.toContain("`l2`");
  });

  // Value: protects=a size that turned negative is refused (it was drawn at its magnitude), for a length, a distance and a
  // radius alike; fails_when=dimensionValued's magnitude is all that looks at it; no_claim=a distance typed negative, which
  // turns it over (tests/sketch-create.test.ts).
  it("is refused for a size that turns negative", () => {
    const ops = capped();
    expect(refuses(ops, "parameters.change", { name: "w", expression: "-10 mm" })).toContain("sketch `Base`: invalid value: dimension value -10");
    expect(refuses(apart(), "parameters.change", { name: "w", expression: "-10 mm" })).toContain("sketch `S`: invalid value: dimension value -10");
  });

  it("is refused for a size of zero that leaves nothing of a line or a circle, not for two lines that meet", () => {
    expect(refuses(capped(), "parameters.change", { name: "w", expression: "0 mm" })).toContain("sketch `Base`: that would shrink l1 to a point: its constraints can only be met without it");
    const ops = new PilotCadOps(kernel, solver);
    run(
      ops,
      ["parameters.add", { name: "r", expression: "10 mm" }],
      ["sketch.create", { plane: "XY", name: "S" }],
      ["sketch.circle.center", { center: [0, 0], radius: 10 }],
      ["sketch.dimension", { entities: ["c1"], type: "radius", value: "r" }],
      ["sketch.finish", {}],
    );
    expect(refuses(ops, "parameters.change", { name: "r", expression: "0 mm" })).toContain("that would shrink c1 to a point");
    refuses(ops, "parameters.change", { name: "r", expression: "-5 mm" });
    const two = apart();
    must(change(two, "w", "0 mm"));
    expect(gap(two)).toBeCloseTo(0, 9);
    expect(failing(two)).toEqual([]);
  });

  it("a distance that was turned over still follows its parameter", () => {
    const ops = apart("-w");
    expect(gap(ops)).toBeCloseTo(-20, 6);
    must(change(ops, "w", "25 mm"));
    expect(gap(ops)).toBeCloseTo(-25, 6);
    expect(failing(ops)).toEqual([]);
  });

  // Value: protects=a distance turned over passes through zero and opens again on its side, and its size turning negative
  // is refused as any other's; fails_when=the sign of the recorded `-(w)` is read as the size's, so every width after
  // zero is refused and only a negative one lands; why_new=review fix; seam=sketchTakes.ts negative, negates.
  it("a distance that was turned over opens again after zero, and is refused when its size turns negative", () => {
    const amended = apart("-20 mm");
    must(amended.amend(amended.foldedSteps().find((s) => s.command === "sketch.dimension")!.stepId, { value: "w" }, meta(amended, "as wide as w")));
    expect(amended.foldedSteps().find((s) => s.command === "sketch.dimension")!.params["value"]).toBe("-(w)");
    for (const ops of [apart("-w"), apart("-w / 2 * 2"), amended]) {
      expect(gap(ops)).toBeCloseTo(-20, 6);
      expect(refuses(ops, "parameters.change", { name: "w", expression: "-10 mm" })).toContain("invalid value: dimension value -10");
      must(change(ops, "w", "0 mm"));
      expect(gap(ops)).toBeCloseTo(0, 9);
      refuses(ops, "parameters.change", { name: "w", expression: "-10 mm" });
      must(change(ops, "w", "25 mm"));
      expect(gap(ops)).toBeCloseTo(-25, 6);
    }
    // A sum that starts with a minus is not turned over: 30 mm, then 10, then -10.
    const sum = apart("-w + 50 mm");
    must(change(sum, "w", "40 mm"));
    expect(gap(sum)).toBeCloseTo(10, 6);
    refuses(sum, "parameters.change", { name: "w", expression: "60 mm" });
  });

  // Value: protects=a value given when a reference is made driving (sketch.toggle_driven) follows the same refusals as one
  // sketch.dimension set; fails_when=dimensionOf no longer finds the dimension of a toggle step, so a negative size lands and
  // a conflict is not named; why_new=every other case sets its value with sketch.dimension; seam=sketchTakes.ts dimensionOf;
  // no_claim=angles.
  it("is refused for a dimension that was made driving with a parameter", () => {
    const ops = new PilotCadOps(kernel, solver);
    run(
      ops,
      ["parameters.add", { name: "w", expression: "20 mm" }],
      ["sketch.create", { plane: "XY", name: "S" }],
      ["sketch.line", { points: [[0, 0], [0, 30]], infer: false }],
      ["sketch.line", { points: [[20, 0], [20, 30]], infer: false }],
      ["sketch.dimension", { entities: ["l1.start", "l2.start"], type: "horizontal", driven: true }],
    );
    const width = ops.sketches().at(-1)!.constraints.find((c) => c.kind.kind === "distance_x")!.id;
    run(ops, ["sketch.toggle_driven", { constraint: width, driven: false, value: "w" }], ["sketch.finish", {}]);
    expect(refuses(ops, "parameters.change", { name: "w", expression: "-5 mm" })).toContain("sketch `S`: invalid value: dimension value -5");
    must(change(ops, "w", "35 mm"));
    expect(gap(ops)).toBeCloseTo(35, 6);
    expect(failing(ops)).toEqual([]);
  });

  // Value: protects=upstream collapse_reason's second half: a sketch that solves only with a point thrown far off is refused;
  // fails_when=the check is dropped or measures against nothing, so the change lands and wrecks what stands on the sketch;
  // why_new=only shrinking to a point is tested through the commands, and no small sketch makes the real solver do this;
  // seam=sketchRefuses, exported for cadops.ts; no_claim=which sketches the solver throws.
  it("is refused when the sketch solves only with a point thrown far away", () => {
    const ops = apart();
    const before = (ops as unknown as { state: ReplayState }).state;
    const step = ops.foldedSteps().find((s) => s.command === "sketch.dimension")!;
    const id = step.params["sketch"] as string;
    const why = (x: number) => {
      const s = before.sketches.get(id)!;
      const model = { ...s.model, points: s.model.points.map((p, i, all) => (i === all.length - 1 ? { ...p, pos: [x, p.pos[1]] as const } : p)) };
      return sketchRefuses(before, { ...before, sketches: new Map(before.sketches).set(id, { ...s, model } as typeof s) }, ops.foldedSteps(), [{ step, was: 20, is: 21 }], () => "S", (m, o) => solver.solve(m, o));
    };
    expect(why(1e7)).toBe("sketch `S`: that would throw points of the sketch far away: its constraints have no solution near the sketch as it is; the values were not changed");
    expect(why(21)).toBeNull();
  });

  // Value: protects=only the sketch whose own value moved refuses: a solid step whose value no longer builds, and a sketch
  // that follows other geometry, land with their failure said, as upstream (its precheck test's `Reach`).
  it("lands a change that breaks a solid, or a sketch by the geometry it follows", () => {
    const ops = capped();
    const r = must(change(ops, "h", "0 mm")) as OpResult & { errors: { feature: string }[] };
    expect(r.errors).toHaveLength(1);
    const pre = new PilotCadOps(kernel, solver);
    run(
      pre,
      ["parameters.add", { name: "w", expression: "10 mm" }],
      ["sketch.create", { plane: "XY", name: "Guide" }],
      ["sketch.line", { points: [[10, -30], [10, 30]], infer: false }],
      ["sketch.constraint.horizontal_vertical", { line: "l1", mode: "vertical" }],
      ["sketch.dimension", { entities: ["origin", "l1.start"], type: "horizontal", value: "w" }],
      ["sketch.finish", {}],
      ["sketch.create", { plane: "XY", name: "Reach" }],
    );
    const guide = pre.foldedSteps().find((s) => s.params["name"] === "Guide")!.stepId;
    run(pre, ["sketch.project", { refs: [{ sketch: guide, curve: "l1" }] }]);
    const link = pre.sketches().at(-1)!.curves.at(-1)!.id;
    run(pre, ["sketch.line", { points: [[0, 0], [10, -6.6332495807108]], infer: false }]);
    const line = pre.sketches().at(-1)!.curves.at(-1)!.id;
    run(pre, ["sketch.dimension", { entities: [line], value: 12 }], ["sketch.constraint.coincident", { a: `${line}.end`, b: link }], ["sketch.finish", {}]);
    const landed = must(change(pre, "w", "20 mm")) as OpResult & { errors: { feature: string }[] };
    expect(landed.errors.length).toBeGreaterThan(0);
  });

  // Value: protects=a design saved while NuoCAD still landed such a change opens as it was, and its values can be changed,
  // back to one that works or to another that does not; fails_when=the refusal reads the sketch's state alone and locks it.
  it("leaves a design saved with a broken sketch open to edits", () => {
    const ops = capped();
    must(change(ops, "w", "45 mm"));
    const saved = reopened(ops, { edit: (text) => text.replaceAll("45 mm", "60 mm") });
    expect(failing(saved)).not.toEqual([]);
    must(change(saved, "h", "12 mm"));
    must(change(saved, "w", "70 mm"));
    must(change(saved, "w", "42 mm"));
    expect(failing(saved)).toEqual([]);
    expectClose(volume(saved), 42 * 20 * 12, 1e-4);
    refuses(saved, "parameters.change", { name: "w", expression: "60 mm" });
  });
});
