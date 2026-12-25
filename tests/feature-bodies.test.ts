// "Every body this step makes" where a command takes bodies (upstream solidcraft 0b976da3bc24, #23780 and #35016;
// crates/engine/tests/unit/boolean_regression_tests.rs, whose sizes and volumes these are). Upstream changes the number of
// bodies with a pattern's count; here a test extension's step does, whose copies are steps it owns, and an edit that
// adds one lands it at the end of the log, after the step that takes them all.

import { describe, expect, it } from "vitest";
import { defineCommand, length, object, number, text, type GeneratedStep } from "../src/lib/sdk.js";
import { registerExtension } from "../src/lib/index.js";
import { parseLog, serializeLog } from "../src/log/file.js";
import { bodySteps, loadableCommands, loadedParamsError, PilotCadOps, type OpResult } from "../src/ops/cadops.js";
import { AssetStore } from "../src/ops/assets.js";
import type { Vec3 } from "../src/kernel/types.js";
import type { FoldedStep } from "../src/log/document.js";
import { placeGeneratedSteps } from "../src/log/stepOrder.js";
import { expectClose, kernel, meta, must, refused, solver } from "./support.js";

/** As upstream's pattern: `count` bodies in a row with the seed, so it makes `count` − 1 of its own beside it. */
const ROW = "test.row/row";
registerExtension({ id: "test.row", version: "1.0.0", commands: [defineCommand({
  id: ROW,
  effects: "mutating",
  summary: "Copies of a 10 mm cube in a row along X.",
  params: object({ count: number(), spacing: length(), x: number(), y: number(), z: number(), name: text(50) }),
  result: object({}),
  build: (v): GeneratedStep[] => Array.from({ length: v.count - 1 }, (_, i) => ({ local: `c${i + 1}`, command: "solid.box", params: { length: 10, width: 10, height: 10, corner: [v.x + (i + 1) * v.spacing, v.y, v.z], name: `${v.name} ${i + 2}` } })),
})] });

/** `count` moves up by 5 mm of every body the step `of` has. */
const LIFTS = "test.lifts/lifts";
registerExtension({ id: "test.lifts", version: "1.0.0", commands: [defineCommand({
  id: LIFTS,
  effects: "mutating",
  summary: "Moves of a step's bodies.",
  params: object({ count: number(), of: text(50) }),
  result: object({}),
  build: (v): GeneratedStep[] => Array.from({ length: v.count }, (_, i) => ({ local: `m${i + 1}`, command: "solid.move", params: { body_features: [v.of], translate: [0, 0, 5] } })),
})] });

const fresh = () => new PilotCadOps(kernel, solver);
const run = (ops: PilotCadOps, id: string, params: object, intent = id): OpResult => must(ops.execute(id, params as Record<string, unknown>, meta(ops, intent)));
const cube = (ops: PilotCadOps, size: Vec3, corner: Vec3, name: string) => run(ops, "solid.box", { length: size[0], width: size[1], height: size[2], corner, name });
const row = (ops: PilotCadOps, count: number, spacing: number, at: Vec3, name: string) => run(ops, ROW, { count, spacing, x: at[0], y: at[1], z: at[2], name });
const amend = (ops: PilotCadOps, step: string, params: Record<string, unknown>) => must(ops.amend(step, params, meta(ops, "change it")));
const body = (ops: PilotCadOps, name: string) => ops.getState().bodies.find((b) => b.name === name)!.measures;
const volume = (ops: PilotCadOps, name: string) => body(ops, name).volume_mm3!;
const names = (ops: PilotCadOps) => ops.getState().bodies.map((b) => b.name).sort();
const stepOf = (ops: PilotCadOps, id: string) => ops.getState().steps.find((s) => s.stepId === id)!;

/** A cold replay of the log as a file would hold it, which must build what the live design holds. */
function expectReopens(ops: PilotCadOps): PilotCadOps {
  const parsed = parseLog(serializeLog(ops.entries(), "2026-12-25T00:00:00.000Z"), loadableCommands(), loadedParamsError);
  if (!parsed.ok) throw new Error(parsed.error.what);
  const assets = new AssetStore();
  expect(assets.load(ops.assets.pick(ops.assetNames()))).toEqual([]);
  const cold = PilotCadOps.fromEntries(kernel, solver, parsed.log.entries.map((r) => r.entry), { assets });
  expect(cold.getState().steps.map((s) => [s.stepId, s.status, s.warning])).toEqual(ops.getState().steps.map((s) => [s.stepId, s.status, s.warning]));
  expect(cold.getState().bodies).toEqual(ops.getState().bodies);
  return cold;
}

/** Upstream's 120 × 20 × 10 base with a row of 10 mm cubes on it, joined. */
function bosses(count = 3) {
  const ops = fresh();
  cube(ops, [120, 20, 10], [0, 0, 0], "Base");
  cube(ops, [10, 10, 10], [5, 5, 10], "Boss");
  const pattern = row(ops, count, 20, [5, 5, 10], "Boss");
  const combine = run(ops, "solid.combine", { target: "Base", tools: ["Boss"], tool_features: [pattern.feature] });
  return { ops, pattern, combine };
}

describe("solid.combine with tool_features", () => {
  it("joins every body of the step, whatever their number is after an edit", () => {
    const { ops, pattern, combine } = bosses();
    expect(names(ops)).toEqual(["Base"]);
    expectClose(volume(ops, "Base"), 27_000);
    expect(combine.taken).toEqual([{ feature: pattern.feature, bodies: ["Boss 2", "Boss 3"] }]);
    expect([...combine.removed_bodies].sort()).toEqual(["Boss", "Boss 2", "Boss 3"]);

    amend(ops, pattern.feature, { count: 5 });
    expect(names(ops)).toEqual(["Base"]);
    expectClose(volume(ops, "Base"), 29_000);
    expectReopens(ops);

    // None left of the step's: the seed alone is joined, and the step says what it left out.
    amend(ops, pattern.feature, { count: 1 });
    expect(names(ops)).toEqual(["Base"]);
    expectClose(volume(ops, "Base"), 25_000);
    expect(stepOf(ops, combine.feature).warning).toMatch(/currently has no bodies/);

    amend(ops, pattern.feature, { count: 4 });
    expectClose(volume(ops, "Base"), 28_000);
    expect(stepOf(ops, combine.feature).warning).toBeUndefined();
    must(ops.undo(meta(ops, "back to one")));
    expectClose(volume(ops, "Base"), 25_000);
    must(ops.redo(meta(ops, "four again")));
    expectClose(volume(ops, "Base"), 28_000);

    // Deleted: only the seed. Undo brings the copies back.
    must(ops.retract(pattern.feature, meta(ops, "without the row")));
    expectClose(volume(ops, "Base"), 25_000);
    expect(stepOf(ops, combine.feature).warning).toMatch(/was deleted/);
    must(ops.undo(meta(ops, "with it")));
    expectClose(volume(ops, "Base"), 28_000);
    expectReopens(ops);
  });

  it("puts the steps an edit adds before the combine that takes them", () => {
    const { ops, pattern, combine } = bosses();
    const order = () => ops.foldedSteps().filter((s) => !s.retracted).map((s) => s.stepId);
    amend(ops, pattern.feature, { count: 5 });
    const steps = order();
    const owned = ops.foldedSteps().filter((s) => s.owner === pattern.feature).map((s) => steps.indexOf(s.stepId));
    expect(owned).toHaveLength(4);
    expect(Math.max(...owned)).toBeLessThan(steps.indexOf(combine.feature));
    // The log itself is only ever added to.
    expect(ops.entries().at(-1)!.entry.kind).toBe("amend");
  });

  it("refuses the target among the tools, and takes no name of a step", () => {
    const { ops, pattern, combine } = bosses();
    refused(ops.execute("solid.combine", { target: "Base", tool_features: [combine.feature] }, meta(ops, "itself")), "BadParams");
    refused(ops.execute("solid.combine", { target: "Base", tool_features: ["Row"] }, meta(ops, "by a name")), "BadParams");
    refused(ops.execute("solid.combine", { target: "Base", tool_features: [] }, meta(ops, "nothing")), "BadParams");
    refused(ops.execute("solid.combine", { target: "Base" }, meta(ops, "no tools")), "BadParams");
    // Used up by the first combine: nothing is left to join.
    expect(refused(ops.execute("solid.combine", { target: "Base", tool_features: [pattern.feature] }, meta(ops, "again")), "BadParams").what).toMatch(/no input bodies remain/);
  });

  it("is changed by an amend: the names dropped for the step, and the step for the names", () => {
    const { ops, pattern, combine } = bosses();
    amend(ops, combine.feature, { tools: null });
    expectClose(volume(ops, "Base"), 26_000);
    expect(names(ops)).toEqual(["Base", "Boss"]);
    amend(ops, combine.feature, { tools: ["Boss 2"], tool_features: null });
    expectClose(volume(ops, "Base"), 25_000);
    refused(ops.amend(combine.feature, { tools: null }, meta(ops, "neither")), "BadParams");
    amend(ops, combine.feature, { tool_features: [pattern.feature] });
    expectClose(volume(ops, "Base"), 26_000);
    const late = cube(ops, [1, 1, 1], [0, 0, 50], "Late");
    refused(ops.amend(combine.feature, { tool_features: [late.feature] }, meta(ops, "a later step")), "BadParams");
    expectReopens(ops);
  });
});

describe("the place of generated steps", () => {
  it("is kept when the step that took them is deleted, or takes them no longer", () => {
    for (const taken of [true, false]) {
      const ops = fresh();
      cube(ops, [10, 10, 10], [0, 0, 0], "Seed");
      const pattern = row(ops, 2, 20, [0, 0, 0], "Seed");
      const lift = run(ops, "solid.move", { body_features: [pattern.feature], translate: [0, 0, 1] });
      const cut = run(ops, "solid.box", { length: 100, width: 10, height: 3, corner: [0, 0, 0], operation: "cut" });
      amend(ops, pattern.feature, { count: 3 });
      amend(ops, cut.feature, { targets: ["Seed 3"] });
      expectClose(volume(ops, "Seed 3"), 800);
      if (taken) amend(ops, lift.feature, { bodies: ["Seed"], body_features: null });
      else must(ops.retract(lift.feature, meta(ops, "no lift")));
      expect(stepOf(ops, cut.feature).status).toBe("ok");
      expectClose(volume(ops, "Seed 3"), 700);
      expectReopens(ops);
    }
  });

  it("follows a generated step that takes another step's bodies itself", () => {
    const ops = fresh();
    cube(ops, [10, 10, 10], [0, 200, 0], "Plate");
    const pattern = row(ops, 2, 20, [0, 0, 0], "Seed");
    const lifts = run(ops, LIFTS, { count: 0, of: pattern.feature });
    run(ops, "solid.move", { bodies: ["Plate"], body_features: [lifts.feature], translate: [0, 50, 0] });
    amend(ops, lifts.feature, { count: 1 });
    amend(ops, pattern.feature, { count: 3 });
    expectClose(body(ops, "Seed 2").bbox.min, [20, 50, 5], 1e-6);
    expectClose(body(ops, "Seed 3").bbox.min, [40, 50, 5], 1e-6);
    expectReopens(ops);
  });
});

describe("a step that lists steps, elsewhere", () => {
  it("is a combine whose kept tools overlap on purpose", () => {
    const ops = fresh();
    cube(ops, [10, 10, 10], [0, 0, 0], "Block");
    const peg = cube(ops, [10, 10, 10], [5, 0, 0], "Peg");
    run(ops, "solid.combine", { target: "Block", tool_features: [peg.feature], keep_tools: true });
    expect(must(ops.inspect.interference()).interferences.map((x) => x.intent)).toEqual([expect.stringMatching(/^intended: combined by/)]);
  });

  it("tells a view which bodies it read and kept, as a combine of tools by name does", () => {
    const readBy = (tools: (peg: string) => object) => {
      const ops = fresh();
      cube(ops, [10, 10, 10], [0, 0, 0], "Block");
      const peg = cube(ops, [10, 10, 10], [5, 0, 0], "Peg").feature;
      const joined = run(ops, "solid.combine", { target: "Block", ...tools(peg), keep_tools: true }).feature;
      return { peg, read: bodySteps(ops).get(joined)!.flatMap((b) => b.read) };
    };
    for (const { peg, read } of [readBy(() => ({ tools: ["Peg"] })), readBy((p) => ({ tool_features: [p] }))]) expect(read).toEqual([peg]);
  });

  it("is refused by an amend that leaves nothing to work on, as by the call", () => {
    const ops = fresh();
    cube(ops, [10, 10, 10], [0, 0, 0], "Block");
    const gone = cube(ops, [10, 10, 10], [50, 0, 0], "Gone");
    cube(ops, [10, 10, 10], [5, 0, 0], "Peg");
    run(ops, "solid.remove", { bodies: ["Gone"] });
    const sketch = drawn(ops, "XY", { p0: [2, 2], p1: [4, 4] });
    const cut = run(ops, "solid.extrude", { sketch, distance: 20, operation: "cut", targets: ["Block"] });
    const combine = run(ops, "solid.combine", { target: "Block", tools: ["Peg"] });
    for (const [step, params] of [[cut, { targets: null, target_features: [gone.feature] }], [combine, { tools: null, tool_features: [gone.feature] }]] as const) {
      expect(refused(ops.amend(step.feature, params, meta(ops, "of nothing")), "BadParams").what).toMatch(/no input bodies remain/);
    }
  });
});

describe("a cut with target_features", () => {
  const slot = (params: object = {}) => {
    const ops = fresh();
    cube(ops, [10, 10, 10], [0, 0, 0], "Seed");
    const pattern = row(ops, 3, 20, [0, 0, 0], "Seed");
    cube(ops, [100, 4, 10], [0, 3, 0], "KeepMe");
    run(ops, "sketch.create", { plane: "XY" });
    run(ops, "sketch.rectangle.two_point", { p0: [0, 3], p1: [100, 7] });
    run(ops, "sketch.finish", {});
    const cut = run(ops, "solid.extrude", { distance: 5, operation: "cut", target_features: [pattern.feature], ...params });
    return { ops, pattern, cut };
  };

  it("cuts the step's bodies and no other, and never falls back to every body", () => {
    const { ops, pattern, cut } = slot();
    expect([...cut.changed_bodies].sort()).toEqual(["Seed 2", "Seed 3"]);
    const copies = () => names(ops).filter((n) => /^Seed \d/.test(n)).map((n) => volume(ops, n));
    expectClose(copies(), [800, 800]);
    amend(ops, pattern.feature, { count: 4 });
    expectClose(copies(), [800, 800, 800]);
    amend(ops, pattern.feature, { count: 1 });
    expect(stepOf(ops, cut.feature)).toMatchObject({ status: "failed" });
    expect(stepOf(ops, cut.feature).error).toMatch(/no input bodies remain/);
    expectClose([volume(ops, "Seed"), volume(ops, "KeepMe")], [1_000, 4_000]);
    expectReopens(ops);
  });

  it("is refused for a new body, and drops with the operation it belongs to", () => {
    const { ops, pattern, cut } = slot();
    refused(ops.execute("solid.extrude", { distance: 5, target_features: [pattern.feature] }, meta(ops, "a new body")), "BadParams");
    amend(ops, cut.feature, { target_features: null });
    expectClose([volume(ops, "Seed"), volume(ops, "Seed 2")], [800, 800]);
  });
});

describe("solid.move and solid.remove with body_features", () => {
  it("moves what a combine made, and follows the step the combine takes from", () => {
    const ops = fresh();
    cube(ops, [10, 10, 10], [0, 0, 0], "Base");
    cube(ops, [10, 10, 10], [8, 0, 0], "Tab");
    const tabs = row(ops, 3, 8, [8, 0, 0], "Tab");
    const combine = run(ops, "solid.combine", { target: "Base", tools: ["Tab"], tool_features: [tabs.feature] });
    const move = run(ops, "solid.move", { body_features: [combine.feature], translate: [0, 20, 0] });
    expect(stepOf(ops, move.feature).warning).toBeUndefined();
    expectClose([body(ops, "Base").bbox.min[1], body(ops, "Base").bbox.max[0]], [20, 34], 1e-6);
    amend(ops, tabs.feature, { count: 5 });
    expectClose([body(ops, "Base").bbox.min[1], body(ops, "Base").bbox.max[0]], [20, 50], 1e-6);
    expectReopens(ops);
  });

  it("warns of a step with no bodies and moves the rest; with none left it fails", () => {
    const ops = fresh();
    const keep = cube(ops, [10, 10, 10], [0, 0, 0], "Keep");
    const pattern = row(ops, 2, 25, [0, 0, 0], "Keep");
    const partial = run(ops, "solid.move", { body_features: [pattern.feature, keep.feature], translate: [0, 15, 0] });
    const only = run(ops, "solid.move", { body_features: [pattern.feature], translate: [0, 0, 10] });
    expectClose(body(ops, "Keep 2").bbox.min, [25, 15, 10], 1e-6);
    amend(ops, pattern.feature, { count: 1 });
    expect(stepOf(ops, partial.feature)).toMatchObject({ status: "ok" });
    expect(stepOf(ops, partial.feature).warning).toMatch(/currently has no bodies/);
    expectClose(body(ops, "Keep").bbox.min[1], 15, 1e-6);
    expect(stepOf(ops, only.feature)).toMatchObject({ status: "failed" });
  });

  it("keeps the names of the moved faces when the number of bodies changes", () => {
    const ops = fresh();
    cube(ops, [10, 10, 10], [0, 0, 0], "Seed");
    const pattern = row(ops, 2, 25, [0, 0, 0], "Seed");
    const move = run(ops, "solid.move", { body_features: [pattern.feature], translate: [0, 15, 0] });
    const top = stepOf(ops, move.feature).topology!.faces.reduce((a, b) => (b.center[2] > a.center[2] ? b : a));
    run(ops, "sketch.create", { plane: { face: { step: move.feature, role: top.role } } });
    run(ops, "sketch.finish", {});
    amend(ops, pattern.feature, { count: 3 });
    expect(ops.getState().steps.filter((s) => s.status !== "ok")).toEqual([]);
    amend(ops, pattern.feature, { count: 2 });
    expect(ops.getState().steps.filter((s) => s.status !== "ok" && s.status !== "retracted")).toEqual([]);
  });

  it("removes them all, and refuses a copy", () => {
    const ops = fresh();
    cube(ops, [10, 10, 10], [0, 0, 0], "Seed");
    const pattern = row(ops, 3, 25, [0, 0, 0], "Seed");
    expect(refused(ops.execute("solid.move", { body_features: [pattern.feature], translate: [0, 1, 0], copy: true }, meta(ops, "copies")), "BadParams").context).toMatchObject({ pointer: "/body_features" });
    run(ops, "solid.remove", { body_features: [pattern.feature] });
    expect(names(ops)).toEqual(["Seed"]);
    amend(ops, pattern.feature, { count: 5 });
    expect(names(ops)).toEqual(["Seed"]);
  });

  it("keeps the step when bodies and steps are renamed", () => {
    const ops = fresh();
    cube(ops, [10, 10, 10], [0, 0, 0], "Seed");
    const pattern = row(ops, 3, 25, [0, 0, 0], "Seed");
    run(ops, "solid.move", { body_features: [pattern.feature], translate: [0, 15, 0] });
    amend(ops, pattern.feature, { name: "Peg" });
    expect(names(ops)).toEqual(["Peg 2", "Peg 3", "Seed"]);
    expectClose(body(ops, "Peg 3").bbox.min, [50, 15, 0], 1e-6);
  });

  it("moves by the world's axes in a component placed turned", () => {
    const ops = fresh();
    const comp = run(ops, "component.create", { name: "RotPart", grounded: false });
    const peg = cube(ops, [10, 6, 4], [0, 0, 0], "Peg");
    run(ops, "component.activate", { component: "root" });
    run(ops, "occurrence.move", { occurrence: comp.feature, axis: [0, 0, 1], angle: 90 });
    run(ops, "occurrence.move", { occurrence: comp.feature, translate: [100, 20, 0] });
    run(ops, "solid.move", { body_features: [peg.feature], translate: [10, 0, 0] });
    // World +X is the component's −Y: [94, 100] goes to [104, 110] in the world.
    expectClose(body(ops, "Peg").bbox.min, [0, -10, 0], 1e-6);
    // Placed elsewhere later, the part keeps the shape the move gave it.
    run(ops, "occurrence.move", { occurrence: comp.feature, axis: [0, 0, 1], angle: 90 });
    expectClose(body(ops, "Peg").bbox.min, [0, -10, 0], 1e-6);
    expectReopens(ops);
  });
});

describe("solid.emboss with target_features", () => {
  it("embosses the step's bodies, and refuses a face beside them", () => {
    const ops = fresh();
    cube(ops, [20, 20, 10], [0, 0, 0], "Other");
    const pattern = row(ops, 2, 30, [0, 0, 0], "Other");
    run(ops, "sketch.create", { plane: { origin: [0, 0, 10], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } });
    run(ops, "sketch.circle.center", { center: [35, 5], radius: 2 });
    run(ops, "sketch.finish", {});
    refused(ops.execute("solid.emboss", { depth: 1, target_features: [pattern.feature], face: { step: pattern.generated!["c1"]!, role: "z1" } }, meta(ops, "both")), "BadParams");
    const r = run(ops, "solid.emboss", { depth: 1, target_features: [pattern.feature] });
    expect(r.changed_bodies).toEqual(["Other 2"]);
    amend(ops, pattern.feature, { count: 1 });
    expect(stepOf(ops, r.feature).error).toMatch(/no bodies/);
    expectClose(volume(ops, "Other"), 4_000);
  });
});

/** A circle (or a square) on `plane`; the sketch's step id. */
function drawn(ops: PilotCadOps, plane: unknown, shape: { center: [number, number]; radius: number } | { p0: [number, number]; p1: [number, number] }): string {
  const s = run(ops, "sketch.create", { plane });
  run(ops, "center" in shape ? "sketch.circle.center" : "sketch.rectangle.two_point", shape);
  run(ops, "sketch.finish", {});
  return s.feature;
}

describe("target_features on the other solid tools", () => {
  // Two rows of cubes one above the other: each tool reaches both, and cuts only the row it names.
  const tools: Record<string, (ops: PilotCadOps) => [string, object]> = {
    "solid.revolve": (ops) => ["solid.revolve", { sketch: drawn(ops, "XZ", { p0: [0, 2], p1: [60, 8] }), axis: "X", angle: 360 }],
    "solid.loft": (ops) => {
      const a = drawn(ops, { origin: [-5, 5, 5], x_dir: [0, 1, 0], y_dir: [0, 0, 1] }, { center: [0, 0], radius: 2 });
      const b = drawn(ops, { origin: [95, 5, 5], x_dir: [0, 1, 0], y_dir: [0, 0, 1] }, { center: [0, 0], radius: 2 });
      return ["solid.loft", { sections: [{ sketch: a }, { sketch: b }] }];
    },
    "solid.pipe": (ops) => {
      const s = run(ops, "sketch.create", { plane: { origin: [0, 0, 5], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } });
      const line = run(ops, "sketch.line", { points: [[-5, 5], [95, 5]] });
      run(ops, "sketch.finish", {});
      return ["solid.pipe", { path_sketch: s.feature, path: [line.created!.curves[0]!], diameter: 4 }];
    },
    "solid.sweep": (ops) => {
      const s = run(ops, "sketch.create", { plane: { origin: [0, 0, 5], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } });
      const line = run(ops, "sketch.line", { points: [[-5, 5], [95, 5]] });
      run(ops, "sketch.finish", {});
      const profile = drawn(ops, { origin: [-5, 5, 5], x_dir: [0, 1, 0], y_dir: [0, 0, 1] }, { center: [0, 0], radius: 2 });
      return ["solid.sweep", { sketch: profile, path_sketch: s.feature, path: [line.created!.curves[0]!] }];
    },
    "solid.coil": () => ["solid.coil", { base: [-5, 5, 5], axis: "X", diameter: 4, revolutions: 1, height: 60, section_size: 1 }],
  };
  for (const [name, tool] of Object.entries(tools)) {
    it(`${name} cuts the bodies of the step it names, and no other`, () => {
      const ops = fresh();
      cube(ops, [10, 10, 10], [0, 0, 0], "Seed");
      const pattern = row(ops, 3, 20, [0, 0, 0], "Seed");
      const [id, params] = tool(ops);
      const cut = run(ops, id, { ...params, operation: "cut", target_features: [pattern.feature] });
      expect([...cut.changed_bodies].sort()).toEqual(["Seed 2", "Seed 3"]);
      expect(cut.taken).toEqual([{ feature: pattern.feature, bodies: ["Seed 2", "Seed 3"] }]);
      expectClose(volume(ops, "Seed"), 1_000);
      const left = volume(ops, "Seed 2");
      expect(left).toBeLessThan(999);
      refused(ops.execute(id, { ...params, target_features: [pattern.feature] }, meta(ops, "a new body")), "BadParams");
      // A coil's cut takes seconds a run: once is enough.
      if (id === "solid.coil") return;
      amend(ops, pattern.feature, { count: 2 });
      expect(names(ops)).toEqual(["Seed", "Seed 2"]);
      expectClose(volume(ops, "Seed 2"), left, 1e-3);
      expectReopens(ops);
    });
  }

  it("surface.thicken joins its wall to them, and takes one surface by name", () => {
    const ops = fresh();
    cube(ops, [10, 10, 10], [0, 0, 0], "Seed");
    const pattern = row(ops, 3, 20, [0, 0, 0], "Seed");
    const line = drawn(ops, { origin: [0, 0, 10], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }, { p0: [0, 0], p1: [50, 10] });
    run(ops, "surface.extrude", { sketch: line, distance: 5, name: "Fence" });
    const r = run(ops, "surface.thicken", { bodies: ["Fence"], thickness: -1, operation: "join", target_features: [pattern.feature] });
    expect(r.taken).toEqual([{ feature: pattern.feature, bodies: ["Seed 2", "Seed 3"] }]);
    // The fence stands on the seed too, which is not joined.
    expectClose(volume(ops, "Seed"), 1_000);
    refused(ops.execute("surface.thicken", { body_features: [pattern.feature], thickness: 1 }, meta(ops, "every surface")), "BadParams");
  });
});

describe("surface.stitch with body_features", () => {
  it("sews every surface the step has into the first", () => {
    const ops = fresh();
    const wall = (p0: [number, number], p1: [number, number], name: string) => {
      const s = run(ops, "sketch.create", { plane: "XY" });
      const line = run(ops, "sketch.line", { points: [p0, p1] });
      run(ops, "sketch.finish", {});
      return run(ops, "surface.extrude", { sketch: s.feature, curves: line.created!.curves, distance: 10, name });
    };
    wall([0, 0], [10, 0], "South");
    wall([10, 0], [10, 10], "East");
    const move = run(ops, "solid.move", { bodies: ["South", "East"], translate: [5, 0, 0] });
    refused(ops.execute("surface.stitch", {}, meta(ops, "nothing")), "BadParams");
    const r = run(ops, "surface.stitch", { body_features: [move.feature], allow_open: true });
    expect(r.taken).toEqual([{ feature: move.feature, bodies: ["South", "East"] }]);
    expect(names(ops)).toEqual(["South"]);
    expectClose(body(ops, "South").area_mm2!, 200);
    expectReopens(ops);
  });
});

describe("the step taken in the rest of the design", () => {
  /** A STEP file of `n` 10 mm cubes, 20 mm apart along X. */
  const file = (n: number): string => {
    const src = new PilotCadOps(kernel, solver, { now: () => Date.UTC(2026, 11, 25) });
    for (let i = 0; i < n; i++) cube(src, [10, 10, 10], [20 * i, 0, 0], `Peg${i + 1}`);
    return must(src.file.exportStep({ name: "Pegs" })).data;
  };

  it("is an import: a new file with more bodies has them all moved", () => {
    const ops = fresh();
    const asset = (n: number) => must(ops.addAsset(new TextEncoder().encode(file(n)))).asset;
    const pegs = run(ops, "file.insert_step", { path: asset(2), name: "Pegs", link: { file: "/parts/pegs.step" } });
    run(ops, "component.activate", { component: "root" });
    const move = run(ops, "solid.move", { body_features: [pegs.feature], translate: [0, 0, 5] });
    expect(move.taken).toEqual([{ feature: pegs.feature, bodies: ["Peg1", "Peg2"] }]);
    run(ops, "component.apply_link_update", { updates: [{ step: pegs.feature, path: asset(3), link: { file: "/parts/pegs.step" } }] });
    expect(names(ops)).toEqual(["Peg1", "Peg2", "Peg3"]);
    for (const n of names(ops)) expectClose(body(ops, n).bbox.min[2], 5, 1e-6);
    expect(ops.getState().steps.filter((s) => s.status === "failed" || s.status === "conflict")).toEqual([]);
    run(ops, "component.delete", { component: pegs.component! });
    expect(names(ops)).toEqual([]);
    must(ops.undo(meta(ops, "the import back")));
    expectReopens(ops);
  });

  it("follows a count that a parameter sets", () => {
    const { ops, pattern } = bosses();
    run(ops, "parameters.add", { name: "n", expression: "4", unit: "" });
    amend(ops, pattern.feature, { count: "n" });
    expectClose(volume(ops, "Base"), 28_000);
  });

  it("is copied by Paste New: a copied step takes the copy's bodies", () => {
    const ops = fresh();
    const part = run(ops, "component.create", { name: "Part" });
    cube(ops, [120, 20, 10], [0, 0, 0], "Base");
    const pegs = [cube(ops, [10, 10, 10], [5, 5, 10], "Peg1"), cube(ops, [10, 10, 10], [25, 5, 10], "Peg2")];
    const lift = run(ops, "solid.move", { bodies: ["Peg1", "Peg2"], translate: [0, 0, -5] });
    const combine = run(ops, "solid.combine", { target: "Base", tool_features: [lift.feature] });
    expectClose(volume(ops, "Base"), 25_000);
    const before = ops.foldedSteps().length;
    const copy = run(ops, "component.paste_new", { component: "Part", translate: [0, 50, 0] });
    expect(copy.frozen_bodies).toEqual([]);
    expectClose(volume(ops, "Base (2)"), 25_000);
    const copied = ops.foldedSteps().slice(before);
    const its = copied.find((s) => s.command === "solid.combine")!;
    expect(its.params["tool_features"]).toEqual([copied.find((s) => s.command === "solid.move")!.stepId]);
    // The original's peg changed: the copy stays.
    amend(ops, pegs[0]!.feature, { height: 20 });
    expectClose([volume(ops, "Base"), volume(ops, "Base (2)")], [26_000, 25_000]);
    expect(stepOf(ops, combine.feature).status).toBe("ok");
    expect(part.component).toBeTruthy();
    expectReopens(ops);
  });

  it("stays outside a Paste New of a component whose body an outside step took by its step", () => {
    const ops = fresh();
    run(ops, "component.create", { name: "Part" });
    const peg = cube(ops, [10, 10, 10], [0, 0, 0], "Peg");
    run(ops, "component.activate", { component: "root" });
    const other = cube(ops, [10, 10, 10], [50, 0, 0], "Other");
    run(ops, "solid.move", { body_features: [peg.feature, other.feature], translate: [0, 0, 5] });
    run(ops, "component.paste_new", { component: "Part", translate: [0, 50, 0] });
    const copy = ops.getState().bodies.find((b) => b.name.startsWith("Peg ("))!;
    // As the original stands: lifted by the outside move, once.
    expectClose(copy.measures.bbox.min, [0, 0, 5], 1e-6);
    expectClose(body(ops, "Other").bbox.min, [50, 0, 5], 1e-6);
    expectReopens(ops);
  });

  it("goes on when the steps move to another component", () => {
    const ops = fresh();
    cube(ops, [20, 20, 10], [0, 0, 0], "Base");
    const peg = cube(ops, [10, 10, 10], [5, 5, 5], "Peg");
    const base = ops.foldedSteps()[0]!.stepId;
    const combine = run(ops, "solid.combine", { target: "Base", tool_features: [peg.feature] });
    const part = run(ops, "component.create", { name: "Part" });
    run(ops, "component.move_features", { features: [base, peg.feature, combine.feature], component: part.component! });
    expect(ops.getState().bodies.map((b) => [b.name, b.component])).toEqual([["Base", part.component]]);
    expectClose(volume(ops, "Base"), 4_500);
    expectReopens(ops);
  });

  it("is not recorded in designs that take bodies by name: their steps and order are as they were", () => {
    const ops = fresh();
    cube(ops, [20, 20, 10], [0, 0, 0], "Base");
    cube(ops, [10, 10, 10], [5, 5, 5], "Peg");
    const r = run(ops, "solid.combine", { target: "Base", tools: ["Peg"] });
    expect(r).not.toHaveProperty("taken");
    expect(Object.keys((ops.entries().at(-1)!.entry as unknown as { params: object }).params)).toEqual(["target", "tools"]);
  });
});

describe("a step that lists steps, as the review of 2026-12-25 found it", () => {
  /** A 90° turn of a component's placement about the world's X axis. */
  const turn = (ops: PilotCadOps, occurrence: string) => run(ops, "occurrence.move", { occurrence, axis: [1, 0, 0], angle: 90, move_grounded: true });
  const at = (ops: PilotCadOps, name: string) => body(ops, name).bbox.min;

  it("moves a part a new file adds as its siblings, also when the assembly is turned before or after", () => {
    const ops = fresh();
    const file = (n: number) => pegFile(ops, n);
    const pegs = run(ops, "file.insert_step", { path: file(2), name: "Pegs", link: { file: "/parts/pegs.step" } });
    run(ops, "component.activate", { component: "root" });
    run(ops, "solid.move", { body_features: [pegs.feature], translate: [0, 0, 5] });
    const zs = () => ops.getState().bodies.map((b) => b.measures.bbox.min.slice(1).map((v) => Math.round(v * 1e6) / 1e6 + 0));
    turn(ops, pegs.component!);
    expect(zs()).toEqual([[0, 5], [0, 5]]);
    run(ops, "component.apply_link_update", { updates: [{ step: pegs.feature, path: file(3), link: { file: "/parts/pegs.step" } }] });
    expect(zs()).toEqual([[0, 5], [0, 5], [0, 5]]);
    turn(ops, pegs.component!);
    expect(zs()).toEqual([[0, 5], [0, 5], [0, 5]]);
    expectReopens(ops);
  });

  it("moves bodies a step had none of when it landed as they would have been moved then", () => {
    const ops = fresh();
    const part = run(ops, "component.create", { name: "Part", parent: "root" });
    const pattern = row(ops, 1, 20, [0, 0, 0], "Peg");
    run(ops, "component.activate", { component: "root" });
    cube(ops, [10, 10, 10], [0, 50, 0], "Other");
    run(ops, "solid.move", { bodies: ["Other"], body_features: [pattern.feature], translate: [0, 0, 5] });
    amend(ops, pattern.feature, { count: 2 });
    expectClose(at(ops, "Peg 2"), [20, 0, 5], 1e-6);
    turn(ops, part.component!);
    expectClose(at(ops, "Peg 2"), [20, 0, 5], 1e-6);
  });

  it("keeps where a body stood when an edit names the body's step instead, and back", () => {
    const ops = fresh();
    const part = run(ops, "component.create", { name: "Part", parent: "root" });
    const a = cube(ops, [10, 10, 10], [0, 0, 0], "A");
    run(ops, "component.activate", { component: "root" });
    const move = run(ops, "solid.move", { bodies: ["A"], translate: [0, 0, 5] });
    turn(ops, part.component!);
    expectClose(at(ops, "A"), [0, 0, 5], 1e-6);
    amend(ops, move.feature, { bodies: null, body_features: [a.feature] });
    expectClose(at(ops, "A"), [0, 0, 5], 1e-6);
    amend(ops, move.feature, { bodies: ["A"], body_features: null });
    expectClose(at(ops, "A"), [0, 0, 5], 1e-6);
  });

  it.each([["by name", false], ["by its step", true]] as const)("a move of another body %s does not hold back a sketch edited after it", (_, byStep) => {
    const ops = fresh();
    const edge = cube(ops, [40, 40, 10], [100, 0, 0], "Fixed");
    const sk = run(ops, "sketch.create", { plane: "XY" }).feature;
    run(ops, "sketch.rectangle.two_point", { p0: [0, 0], p1: [10, 10] });
    run(ops, "sketch.finish", {});
    const boss = run(ops, "solid.extrude", { sketch: sk, distance: 10, name: "Boss" });
    const loose = cube(ops, [10, 10, 10], [0, 100, 0], "Loose");
    run(ops, "solid.move", { ...(byStep ? { body_features: [loose.feature] } : { bodies: ["Loose"] }), translate: [0, 0, 5] });
    must(ops.sketch.edit({ sketch: sk }, meta(ops, "open it")));
    const rim = stepOf(ops, edge.feature).topology!.edges[0]!.role;
    must(ops.sketch.project({ refs: [{ edge: { step: edge.feature, role: rim } }] }, meta(ops, "an edge of the fixed body")));
    run(ops, "sketch.rectangle.two_point", { p0: [20, 0], p1: [30, 10] });
    run(ops, "sketch.finish", {});
    expect(stepOf(ops, boss.feature).status).toBe("ok");
    expectClose(volume(ops, "Boss"), 2_000);
  });

  it("waits for a move of the very body a sketch reads, though the cut it lists names no body", () => {
    const built = (byStep: boolean) => {
      const ops = fresh();
      const fixed = cube(ops, [40, 40, 10], [100, 0, 0], "Fixed");
      const sk = run(ops, "sketch.create", { plane: "XZ" }).feature;
      run(ops, "sketch.rectangle.two_point", { p0: [0, 0], p1: [10, 10] });
      run(ops, "sketch.finish", {});
      run(ops, "solid.extrude", { sketch: sk, distance: 10, name: "Boss" });
      const cut = run(ops, "solid.box", { length: 5, width: 5, height: 30, corner: [110, 10, -5], operation: "cut" });
      run(ops, "solid.move", { ...(byStep ? { body_features: [cut.feature] } : { bodies: ["Fixed"] }), translate: [0, 0, 5] });
      must(ops.sketch.edit({ sketch: sk }, meta(ops, "open it")));
      const top = stepOf(ops, fixed.feature).topology!.edges.map((e) => e.role).find((r) => r.includes("+z") && r.includes("-y"))!;
      must(ops.sketch.project({ refs: [{ edge: { step: fixed.feature, role: top } }] }, meta(ops, "an edge of the moved body")));
      run(ops, "sketch.finish", {});
      const again = expectReopens(ops);
      const heights = (o: PilotCadOps) => o.sketches().find((x) => x.stepId === sk)!.points.map((q) => q.pos[1]).sort((a, b) => a - b);
      return [heights(ops), heights(again), names(ops), ops.getState().steps.map((s) => s.status)];
    };
    expect(built(true)).toEqual(built(false));
  });

  it.each([["the block", "block"], ["a cut drawn in that sketch", "pocket"]] as const)("a sketch edited to use an edge of a slot follows its edit after a move of %s by its step, as by name", (_, kind) => {
    const built = (byStep: boolean) => {
      const ops = fresh();
      const block = cube(ops, [40, 40, 10], [0, 0, 0], "Block");
      const slot = run(ops, "solid.box", { length: 5, width: 5, height: 30, corner: [30, 30, -5], operation: "cut" });
      const sk = run(ops, "sketch.create", { plane: "XY" }).feature;
      const x = kind === "block" ? 100 : 0;
      run(ops, "sketch.rectangle.two_point", { p0: [x, 0], p1: [x + 5, 5] });
      run(ops, "sketch.finish", {});
      const drawn = run(ops, "solid.extrude", { sketch: sk, distance: 10, ...(kind === "block" ? { name: "Boss" } : { operation: "cut" }) });
      const step = kind === "block" ? block : drawn;
      run(ops, "solid.move", { ...(byStep ? { body_features: [step.feature] } : { bodies: ["Block"] }), translate: [0, 0, 5] });
      must(ops.sketch.edit({ sketch: sk }, meta(ops, "open it")));
      must(ops.sketch.project({ refs: [{ edge: { step: slot.feature, role: stepOf(ops, slot.feature).topology!.edges[0]!.role } }] }, meta(ops, "an edge of the slot")));
      run(ops, "sketch.rectangle.two_point", { p0: [x + 10, 0], p1: [x + 15, 5] });
      run(ops, "sketch.finish", {});
      expectReopens(ops);
      return ops.getState().bodies.map((b) => [b.name, Math.round(b.measures.volume_mm3!), b.measures.bbox]);
    };
    const byStep = built(true);
    expect(byStep).toEqual(built(false));
    expect(byStep.at(-1)!.slice(0, 2)).toEqual(kind === "block" ? ["Boss", 500] : ["Block", 15_250]);
  });

  it("is frozen by Paste New also where it is an outside combine", () => {
    const ops = fresh();
    run(ops, "component.create", { name: "Part" });
    cube(ops, [20, 20, 10], [0, 0, 0], "Base");
    const peg = cube(ops, [10, 10, 10], [5, 5, 5], "Peg");
    run(ops, "component.activate", { component: "root" });
    run(ops, "solid.combine", { target: "Base", tool_features: [peg.feature] });
    const before = ops.foldedSteps().length;
    run(ops, "component.paste_new", { component: "Part", translate: [0, 50, 0] });
    expect(ops.foldedSteps().slice(before).map((s) => s.command)).not.toContain("solid.combine");
    expect(ops.getState().bodies.map((b) => [b.name, b.measures.volume_mm3])).toEqual([["Base", expect.closeTo(4500, 5)], ["Base (2)", expect.closeTo(4500, 5)]]);
    expectReopens(ops);
  });

  it("refuses an amend of a thicken to a step with no bodies left, as the call is refused", () => {
    const ops = fresh();
    cube(ops, [10, 10, 10], [0, 0, 0], "Block");
    const gone = cube(ops, [10, 10, 10], [50, 0, 0], "Gone");
    run(ops, "solid.remove", { bodies: ["Gone"] });
    const s = run(ops, "sketch.create", { plane: "XY" });
    const line = run(ops, "sketch.line", { points: [[0, 0], [10, 0]] });
    run(ops, "sketch.finish", {});
    run(ops, "surface.extrude", { sketch: s.feature, curves: line.created!.curves, distance: 10, name: "Sheet" });
    refused(ops.execute("surface.thicken", { bodies: ["Sheet"], thickness: 1, operation: "join", target_features: [gone.feature] }, meta(ops, "onto nothing")), "BadParams");
    const wall = run(ops, "surface.thicken", { bodies: ["Sheet"], thickness: 1, operation: "join", targets: ["Block"] });
    expect(ops.amend(wall.feature, { targets: null, target_features: [gone.feature] }, meta(ops, "onto nothing")).ok).toBe(false);
    expect(stepOf(ops, wall.feature).status).toBe("ok");
  });

  it("refuses an amend that would lose a body made under a name a deleted component held", () => {
    const ops = fresh();
    cube(ops, [10, 10, 10], [0, 0, 0], "Peg");
    const pattern = row(ops, 2, 20, [0, 0, 0], "Peg");
    const part = run(ops, "component.create", { name: "Part", parent: "root" });
    cube(ops, [10, 10, 10], [0, 80, 0], "Peg 3");
    run(ops, "component.activate", { component: "root" });
    const move = run(ops, "solid.move", { bodies: ["Peg 2"], translate: [0, 0, 5] });
    run(ops, "component.delete", { component: part.component! });
    amend(ops, pattern.feature, { count: 3 });
    expect(names(ops)).toEqual(["Peg", "Peg 2", "Peg 3"]);
    expect(ops.amend(move.feature, { bodies: null, body_features: [pattern.feature] }, meta(ops, "the whole row")).ok).toBe(false);
    expect(names(ops)).toEqual(["Peg", "Peg 2", "Peg 3"]);
  });

  /** A sketch of its own to edit, an extrude of it, then `after`, then the sketch edited: the steps wait anew. */
  const editedBehind = (ops: PilotCadOps, after: () => void) => {
    const sk = run(ops, "sketch.create", { plane: "XY" }).feature;
    run(ops, "sketch.rectangle.two_point", { p0: [200, 0], p1: [210, 10] });
    run(ops, "sketch.finish", {});
    run(ops, "solid.extrude", { sketch: sk, distance: 10, name: "Boss" });
    after();
    must(ops.sketch.edit({ sketch: sk }, meta(ops, "open it")));
    run(ops, "sketch.rectangle.two_point", { p0: [220, 0], p1: [230, 10] });
    run(ops, "sketch.finish", {});
  };
  /** A pad on the top face `step` names, 10 mm high. */
  const padOn = (ops: PilotCadOps, step: string, role: string) => {
    const sk = run(ops, "sketch.create", { plane: { face: { step, role } } }).feature;
    run(ops, "sketch.rectangle.two_point", { p0: [1, 1], p1: [3, 3] });
    run(ops, "sketch.finish", {});
    run(ops, "solid.extrude", { sketch: sk, distance: 10, name: "Pad" });
  };
  const topOf = (ops: PilotCadOps, step: string) => stepOf(ops, step).topology!.faces.map((f) => f.role).find((r) => r.endsWith("+z"))!;

  it("is waited for by a sketch on a body a thicken it lists joined", () => {
    const ops = fresh();
    const block = cube(ops, [40, 40, 10], [0, 0, 0], "Block");
    const s = run(ops, "sketch.create", { plane: "XY" });
    const line = run(ops, "sketch.line", { points: [[0, 0], [40, 0]] });
    run(ops, "sketch.finish", {});
    run(ops, "surface.extrude", { sketch: s.feature, curves: line.created!.curves, distance: 10, name: "Sheet" });
    const wall = run(ops, "surface.thicken", { bodies: ["Sheet"], thickness: 1, operation: "join", targets: ["Block"] });
    editedBehind(ops, () => {
      run(ops, "solid.move", { body_features: [wall.feature], translate: [0, 0, 5] });
      padOn(ops, block.feature, topOf(ops, block.feature));
    });
    expectClose(at(ops, "Pad")[2], 15, 1e-6);
  });

  it("is waited for by a sketch on a face named by a cut that says no body", () => {
    const ops = fresh();
    const block = cube(ops, [40, 40, 10], [0, 0, 0], "Block");
    const cut = run(ops, "solid.box", { length: 5, width: 5, height: 30, corner: [30, 30, -5], operation: "cut" });
    editedBehind(ops, () => {
      run(ops, "solid.move", { body_features: [block.feature], translate: [0, 0, 5] });
      padOn(ops, cut.feature, topOf(ops, cut.feature));
    });
    expectClose(at(ops, "Pad")[2], 15, 1e-6);
  });

  it("does not hold back a sketch that reads the body its listed copy was made from", () => {
    const ops = fresh();
    const fixed = cube(ops, [40, 40, 10], [100, 0, 0], "Fixed");
    const sk = run(ops, "sketch.create", { plane: "XY" }).feature;
    run(ops, "sketch.rectangle.two_point", { p0: [0, 0], p1: [10, 10] });
    run(ops, "sketch.finish", {});
    run(ops, "solid.extrude", { sketch: sk, distance: 10, name: "Boss" });
    const copy = run(ops, "solid.move", { bodies: ["Fixed"], translate: [0, 100, 0], copy: true, name: "Loose" });
    run(ops, "solid.move", { body_features: [copy.feature], translate: [0, 0, 5] });
    must(ops.sketch.edit({ sketch: sk }, meta(ops, "open it")));
    must(ops.sketch.project({ refs: [{ edge: { step: fixed.feature, role: stepOf(ops, fixed.feature).topology!.edges[0]!.role } }] }, meta(ops, "an edge of the fixed body")));
    run(ops, "sketch.rectangle.two_point", { p0: [20, 0], p1: [30, 10] });
    run(ops, "sketch.finish", {});
    expectClose(volume(ops, "Boss"), 2_000);
  });

  it("takes an amend whose only cost is a later step with nothing left, and refuses one that puts a step before what it reads", () => {
    const later = fresh();
    cube(later, [120, 20, 10], [0, 0, 0], "Base");
    const pattern = row(later, 3, 20, [5, 5, 5], "Peg");
    const join = run(later, "solid.combine", { target: "Base", tools: ["Peg 2"] });
    run(later, LIFTS, { count: 1, of: pattern.feature });
    amend(later, join.feature, { tools: null, tool_features: [pattern.feature] });
    expect(names(later)).toEqual(["Base"]);

    const ops = fresh();
    const a = cube(ops, [10, 10, 10], [0, 0, 0], "A");
    const lifts = run(ops, LIFTS, { count: 0, of: a.feature });
    const move = run(ops, "solid.move", { bodies: ["A"], translate: [0, 0, 5] });
    const b = cube(ops, [10, 10, 10], [50, 0, 0], "B");
    amend(ops, lifts.feature, { count: 1, of: b.feature });
    expectClose(at(ops, "B")[2], 5, 1e-6);
    expect(ops.amend(move.feature, { body_features: [lifts.feature] }, meta(ops, "the lifts too")).ok).toBe(false);
    expectClose([at(ops, "A")[2], at(ops, "B")[2]], [5, 5], 1e-6);
  });

  it("refuses an amend that takes the last named target from beside a step with no bodies left", () => {
    const ops = fresh();
    cube(ops, [10, 10, 10], [0, 0, 0], "Block");
    const gone = cube(ops, [10, 10, 10], [50, 0, 0], "Gone");
    run(ops, "solid.remove", { bodies: ["Gone"] });
    const s = run(ops, "sketch.create", { plane: "XY" });
    const line = run(ops, "sketch.line", { points: [[0, 0], [10, 0]] });
    run(ops, "sketch.finish", {});
    run(ops, "surface.extrude", { sketch: s.feature, curves: line.created!.curves, distance: 10, name: "Sheet" });
    const wall = run(ops, "surface.thicken", { bodies: ["Sheet"], thickness: 1, operation: "join", targets: ["Block"], target_features: [gone.feature] });
    expect(ops.amend(wall.feature, { targets: null }, meta(ops, "only the step")).ok).toBe(false);
    expect(stepOf(ops, wall.feature).status).toBe("ok");
  });

  it("keeps where each body stood when an edit names their steps instead, also where they stood apart", () => {
    const ops = fresh();
    const part = run(ops, "component.create", { name: "Part", parent: "root" });
    const a = cube(ops, [10, 10, 10], [0, 0, 0], "A");
    const b = cube(ops, [10, 10, 10], [0, 50, 0], "B");
    run(ops, "component.activate", { component: "root" });
    const move = run(ops, "solid.move", { bodies: ["A"], translate: [0, 0, 5] });
    turn(ops, part.component!);
    amend(ops, move.feature, { bodies: ["A", "B"] });
    const stood = [at(ops, "A"), at(ops, "B")];
    expectClose(stood[0]!, [0, 0, 5], 1e-6);
    amend(ops, move.feature, { bodies: null, body_features: [a.feature, b.feature] });
    [at(ops, "A"), at(ops, "B")].forEach((v, i) => expectClose(v, stood[i]!, 1e-6));
    amend(ops, move.feature, { bodies: ["B", "A"], body_features: null });
    [at(ops, "A"), at(ops, "B")].forEach((v, i) => expectClose(v, stood[i]!, 1e-6));
    expectReopens(ops);
  });

  /** A linked STEP file of `n` parts of one cube each, 20 mm apart, as an asset. */
  const pegFile = (ops: PilotCadOps, n: number) => {
    const src = new PilotCadOps(kernel, solver, { now: () => Date.UTC(2026, 11, 25) });
    for (let i = 0; i < n; i++) {
      run(src, "component.create", { name: `Part${i + 1}`, parent: "root" });
      cube(src, [10, 10, 10], [20 * i, 0, 0], `Peg${i + 1}`);
    }
    return must(ops.addAsset(new TextEncoder().encode(must(src.file.exportStep({ name: "Pegs" })).data))).asset;
  };

  it.each([["by name", false], ["by its step", true]] as const)("keeps where a body listed %s stood when it is another component's by the time of an edit", (_, byStep) => {
    const ops = fresh();
    const a = cube(ops, [10, 10, 10], [0, 0, 0], "A");
    const move = run(ops, "solid.move", { ...(byStep ? { body_features: [a.feature] } : { bodies: ["A"] }), translate: [0, 0, 5] });
    const part = run(ops, "component.create", { name: "Part", parent: "root" });
    run(ops, "component.activate", { component: "root" });
    run(ops, "component.move_bodies", { bodies: ["A"], component: part.component! });
    turn(ops, part.component!);
    const stood = at(ops, "A");
    const named = { bodies: ["A"], body_features: null }, listed = { bodies: null, body_features: [a.feature] };
    for (const params of byStep ? [named, listed, named] : [listed, named, listed]) {
      amend(ops, move.feature, params);
      expectClose(at(ops, "A"), stood, 1e-6);
    }
    expectReopens(ops);
  });

  it("moves a part a new file adds as those a move named before the assembly was turned and it listed the file", () => {
    const ops = fresh();
    const pegs = run(ops, "file.insert_step", { path: pegFile(ops, 2), name: "Pegs", link: { file: "/parts/pegs.step" } });
    run(ops, "component.activate", { component: "root" });
    const move = run(ops, "solid.move", { bodies: names(ops), translate: [0, 0, 5] });
    turn(ops, pegs.component!);
    amend(ops, move.feature, { bodies: null, body_features: [pegs.feature] });
    run(ops, "component.apply_link_update", { updates: [{ step: pegs.feature, path: pegFile(ops, 3), link: { file: "/parts/pegs.step" } }] });
    const ends = ops.getState().bodies.map((b) => b.measures.bbox.min.slice(1));
    expect(ends).toHaveLength(3);
    for (const e of ends) expectClose(e, ends[0]!, 1e-6);
  });

  it("moves a body an edit names beside its steps as one a move by name gets", () => {
    const moved = (byStep: boolean) => {
      const ops = fresh();
      const part = run(ops, "component.create", { name: "Part", parent: "root" });
      const a = cube(ops, [10, 10, 10], [0, 0, 0], "A");
      cube(ops, [10, 10, 10], [0, 50, 0], "B");
      run(ops, "component.activate", { component: "root" });
      const move = run(ops, "solid.move", { ...(byStep ? { body_features: [a.feature] } : { bodies: ["A"] }), translate: [0, 0, 5] });
      turn(ops, part.component!);
      amend(ops, move.feature, { bodies: byStep ? ["B"] : ["A", "B"] });
      return [at(ops, "A"), at(ops, "B")];
    };
    const byName = moved(false);
    moved(true).forEach((v, i) => expectClose(v, byName[i]!, 1e-6));
  });

  it("is waited for by a thicken of a sheet the step it named no longer moves", () => {
    const ops = fresh();
    const sheet = (x: number, name: string) => {
      const s = run(ops, "sketch.create", { plane: "XY" });
      const line = run(ops, "sketch.line", { points: [[x, 0], [x + 10, 0]] });
      run(ops, "sketch.finish", {});
      return run(ops, "surface.extrude", { sketch: s.feature, curves: line.created!.curves, distance: 10, name }).feature;
    };
    const a = sheet(0, "SheetA"), b = sheet(50, "SheetB");
    const first = run(ops, "solid.move", { body_features: [a], translate: [0, 0, 5] });
    let second!: OpResult;
    editedBehind(ops, () => {
      second = run(ops, "solid.move", { body_features: [b], translate: [0, 0, 30] });
      run(ops, "surface.thicken", { bodies: ["SheetA"], thickness: 1, name: "Wall" });
      amend(ops, first.feature, { body_features: [b] });
      amend(ops, second.feature, { body_features: [a] });
    });
    expectClose(at(ops, "Wall")[2], 30, 1e-6);
  });

  it("copies a part of an assembly with a move that lists its step, and no word of the assembly", () => {
    const ops = fresh();
    const asm = run(ops, "component.create", { name: "Asm", parent: "root" });
    const part = run(ops, "component.create", { name: "Part", parent: asm.component! });
    const peg = cube(ops, [10, 10, 10], [0, 0, 0], "Peg");
    run(ops, "solid.move", { body_features: [peg.feature], translate: [0, 0, 5] });
    run(ops, "component.activate", { component: "root" });
    const copy = run(ops, "component.paste_new", { component: part.component!, translate: [0, 50, 0] });
    expect(JSON.stringify(copy)).not.toContain("retains external");
    expect(ops.getState().bodies.map((b) => b.measures.bbox.min[2])).toEqual([expect.closeTo(5, 6), expect.closeTo(5, 6)]);
  });

  it.each([["an import", "import"], ["a hole", "hole"], ["a shell", "shell"], ["a closed shell", "closed"], ["a stitch", "stitch"], ["an offset of the fixed body", "offset"], ["a cut", "cut"], ["a cut that names no body", "all"], ["a converted mesh", "mesh"]] as const)("a move of what %s holds does not hold back a sketch edited after it", (_, kind) => {
    const ops = fresh();
    const edge = cube(ops, [40, 40, 10], [100, 0, 0], "Fixed");
    const sk = run(ops, "sketch.create", { plane: "XY" }).feature;
    run(ops, "sketch.rectangle.two_point", { p0: [0, 0], p1: [10, 10] });
    run(ops, "sketch.finish", {});
    run(ops, "solid.extrude", { sketch: sk, distance: 10, name: "Boss" });
    let step: string;
    if (kind === "stitch") {
      const s = run(ops, "sketch.create", { plane: "XY" });
      const lines = [[[0, 100], [10, 100]], [[10, 100], [10, 110]]].map((points) => run(ops, "sketch.line", { points }).created!.curves);
      run(ops, "sketch.finish", {});
      lines.forEach((curves, i) => run(ops, "surface.extrude", { sketch: s.feature, curves, distance: 10, name: `Wall ${i + 1}` }));
      step = run(ops, "surface.stitch", { bodies: ["Wall 1", "Wall 2"], allow_open: true }).feature;
    } else if (kind === "offset") step = run(ops, "surface.offset", { faces: [{ step: edge.feature, role: topOf(ops, edge.feature) }], distance: 5 }).feature;
    else if (kind === "mesh") {
      const at = [[0, 200, 0], [10, 200, 0], [10, 210, 0], [0, 210, 0], [0, 200, 10], [10, 200, 10], [10, 210, 10], [0, 210, 10]];
      const sides = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
      const stl = `solid c\n${sides.map((t) => `facet normal 0 0 0\nouter loop\n${t.map((i) => `vertex ${at[i]!.join(" ")}`).join("\n")}\nendloop\nendfacet`).join("\n")}\nendsolid c\n`;
      const asset = must(ops.addAsset(new TextEncoder().encode(stl))).asset;
      const scan = run(ops, "file.insert_mesh", { path: asset, name: "Scan", units: "mm", gap: 0 });
      run(ops, "component.activate", { component: scan.component! });
      step = run(ops, "mesh.convert", { body: names(ops).find((n) => n !== "Boss" && n !== "Fixed")! }).feature;
    } else if (kind === "import") step = run(ops, "file.insert_step", { path: pegFile(ops, 2), name: "Pegs" }).feature;
    else {
      const loose = cube(ops, [20, 20, 10], [0, 100, 0], "Loose");
      step = kind === "hole" ? run(ops, "solid.hole", { position: [10, 110, 10], direction: [0, 0, -1], diameter: 4, targets: ["Loose"] }).feature
        : kind === "closed" ? run(ops, "solid.shell", { body: "Loose", thickness: 1 }).feature
        : kind === "shell" ? run(ops, "solid.shell", { faces: [{ step: loose.feature, role: topOf(ops, loose.feature) }], thickness: 1 }).feature
        : run(ops, "solid.box", { length: 5, width: 5, height: 30, corner: [5, 105, -5], operation: "cut", ...(kind === "all" ? {} : { targets: ["Loose"] }) }).feature;
    }
    run(ops, "component.activate", { component: "root" });
    run(ops, "solid.move", { body_features: [step], translate: [0, 0, 5] });
    must(ops.sketch.edit({ sketch: sk }, meta(ops, "open it")));
    must(ops.sketch.project({ refs: [{ edge: { step: edge.feature, role: stepOf(ops, edge.feature).topology!.edges[0]!.role } }] }, meta(ops, "an edge of the fixed body")));
    run(ops, "sketch.rectangle.two_point", { p0: [20, 0], p1: [30, 10] });
    run(ops, "sketch.finish", {});
    expectClose(volume(ops, "Boss"), 2_000);
  });

  it.each([["instead of", false], ["beside", true]] as const)("moves another body's step an edit lists %s a named one as that body by name", (_, beside) => {
    const moved = (byStep: boolean) => {
      const ops = fresh();
      const part = run(ops, "component.create", { name: "Part", parent: "root" });
      cube(ops, [10, 10, 10], [0, 0, 0], "A");
      const b = cube(ops, [10, 10, 10], [0, 50, 0], "B");
      run(ops, "component.activate", { component: "root" });
      const move = run(ops, "solid.move", { bodies: ["A"], translate: [0, 0, 5] });
      turn(ops, part.component!);
      amend(ops, move.feature, byStep ? { bodies: beside ? ["A"] : null, body_features: [b.feature] } : { bodies: beside ? ["A", "B"] : ["B"] });
      return [at(ops, "A"), at(ops, "B")];
    };
    const byName = moved(false);
    moved(true).forEach((v, i) => expectClose(v, byName[i]!, 1e-6));
  });

  it("leaves an outside step out of the copy of a move that lists it, so what the step makes later moves once", () => {
    const ops = fresh();
    const outside = row(ops, 1, 20, [0, 0, 0], "Peg");
    const part = run(ops, "component.create", { name: "Part", parent: "root" });
    cube(ops, [10, 10, 10], [0, 50, 0], "Own");
    run(ops, "solid.move", { bodies: ["Own"], body_features: [outside.feature], translate: [0, 0, 5] });
    run(ops, "component.activate", { component: "root" });
    run(ops, "component.paste_new", { component: part.component!, translate: [0, 50, 0] });
    amend(ops, outside.feature, { count: 2 });
    expectClose(at(ops, "Peg 2")[2], 5, 1e-6);
  });

  it("gives the copy of a move that lists an outside combine the frozen body", () => {
    const ops = fresh();
    const part = run(ops, "component.create", { name: "Part", parent: "root" });
    cube(ops, [20, 20, 10], [0, 0, 0], "Base");
    const peg = cube(ops, [10, 10, 10], [5, 5, 5], "Peg");
    run(ops, "component.activate", { component: "root" });
    const join = run(ops, "solid.combine", { target: "Base", tool_features: [peg.feature] });
    run(ops, "component.activate", { component: part.component! });
    run(ops, "solid.move", { body_features: [join.feature], translate: [0, 0, 5] });
    run(ops, "component.activate", { component: "root" });
    run(ops, "component.paste_new", { component: part.component!, translate: [0, 50, 0] });
    expect(ops.getState().bodies.map((b) => [b.measures.volume_mm3, b.measures.bbox.min[2]])).toEqual([[expect.closeTo(4500, 5), expect.closeTo(5, 6)], [expect.closeTo(4500, 5), expect.closeTo(5, 6)]]);
    expectReopens(ops);
  });

  it("refuses an amend that makes a combine's target a body of the step it lists", () => {
    const ops = fresh();
    cube(ops, [10, 10, 10], [0, 0, 0], "A");
    const b = cube(ops, [10, 10, 10], [5, 0, 0], "B");
    const join = run(ops, "solid.combine", { target: "A", tool_features: [b.feature], keep_tools: true });
    expect(ops.amend(join.feature, { target: "B" }, meta(ops, "the other way")).ok).toBe(false);
    expect(stepOf(ops, join.feature).status).toBe("ok");
  });

  it("forgets where a body stood once an edit takes it out of the move", () => {
    const moved = (byStep: boolean) => {
      const ops = fresh();
      const part = run(ops, "component.create", { name: "Part", parent: "root" });
      cube(ops, [10, 10, 10], [0, 0, 0], "A");
      const b = cube(ops, [10, 10, 10], [0, 50, 0], "B");
      run(ops, "component.activate", { component: "root" });
      const move = run(ops, "solid.move", { bodies: ["A"], translate: [0, 0, 5] });
      turn(ops, part.component!);
      amend(ops, move.feature, byStep ? { bodies: null, body_features: [b.feature] } : { bodies: ["B"] });
      amend(ops, move.feature, byStep ? { bodies: ["A"] } : { bodies: ["A", "B"] });
      return [at(ops, "A"), at(ops, "B")];
    };
    const byName = moved(false);
    moved(true).forEach((v, i) => expectClose(v, byName[i]!, 1e-6));
  });

  it("never copies a cut of an outside step's body as a cut of every body", () => {
    const ops = fresh();
    const far = cube(ops, [10, 10, 10], [100, 0, 0], "Far");
    const part = run(ops, "component.create", { name: "Part", parent: "root" });
    cube(ops, [10, 10, 10], [0, 0, 10], "Block");
    const sk = run(ops, "sketch.create", { plane: "XY" }).feature;
    run(ops, "sketch.rectangle.two_point", { p0: [2, 2], p1: [8, 8] });
    run(ops, "sketch.finish", {});
    run(ops, "solid.extrude", { sketch: sk, distance: 5, operation: "cut", target_features: [far.feature] });
    run(ops, "component.activate", { component: "root" });
    run(ops, "component.paste_new", { component: part.component!, translate: [0, 50, 0] });
    const copy = ops.foldedSteps().filter((s) => s.command === "solid.extrude").at(-1)!;
    expect(copy.params["target_features"]).toEqual([far.feature]);
    amend(ops, copy.stepId, { distance: 25 });
    for (const b of ops.getState().bodies) expectClose(b.measures.volume_mm3!, 1000);
  });

  it("copies a move that lists a copied one, so that it follows what that one takes later", () => {
    const ops = fresh();
    const part = run(ops, "component.create", { name: "Part", parent: "root" });
    const a = cube(ops, [10, 10, 10], [0, 0, 0], "A");
    cube(ops, [10, 10, 10], [0, 50, 0], "B");
    const along = run(ops, "solid.move", { bodies: ["A"], translate: [3, 0, 0] });
    run(ops, "component.activate", { component: "root" });
    run(ops, "solid.move", { body_features: [a.feature], translate: [3, 0, 0] });
    run(ops, "component.activate", { component: part.component! });
    run(ops, "solid.move", { body_features: [along.feature], translate: [0, 0, 5] });
    run(ops, "component.activate", { component: "root" });
    const before = ops.foldedSteps().length;
    run(ops, "component.paste_new", { component: part.component!, translate: [0, 50, 0] });
    const copied = ops.foldedSteps().slice(before).filter((s) => s.command === "solid.move");
    expect(copied).toHaveLength(2);
    expectClose(at(ops, "A (2)"), [6, 0, 5], 1e-6);
    amend(ops, copied[0]!.stepId, { bodies: ["B (2)"] });
    expectClose(at(ops, "B (2)"), [3, 50, 5], 1e-6);
  });

  it("copies a combine whose kept tools an outside step made partly in the copied component", () => {
    const ops = fresh();
    const pattern = row(ops, 3, 20, [0, 5, 5], "Peg");
    const part = run(ops, "component.create", { name: "Part", parent: "root" });
    run(ops, "component.activate", { component: "root" });
    run(ops, "component.move_bodies", { bodies: ["Peg 2"], component: part.component! });
    run(ops, "component.activate", { component: part.component! });
    cube(ops, [60, 20, 10], [0, 0, 0], "Base");
    run(ops, "solid.combine", { target: "Base", tool_features: [pattern.feature], keep_tools: true });
    run(ops, "component.activate", { component: "root" });
    run(ops, "component.paste_new", { component: part.component! });
    expectClose(volume(ops, "Base (2)"), volume(ops, "Base"));
    expectReopens(ops);
  });

  it("names a body outside that a copied step uses, also where another copied step leaves its step out", () => {
    const ops = fresh();
    const empty = row(ops, 1, 20, [0, 0, 0], "Peg");
    const housing = cube(ops, [40, 40, 10], [0, 0, 0], "Housing");
    const part = run(ops, "component.create", { name: "Part", parent: "root" });
    run(ops, "sketch.create", { plane: { face: { step: housing.feature, role: topOf(ops, housing.feature) } } });
    run(ops, "sketch.rectangle.two_point", { p0: [2, 2], p1: [8, 8] });
    run(ops, "sketch.finish", {});
    cube(ops, [10, 10, 10], [0, 100, 0], "Own");
    run(ops, "solid.box", { length: 5, width: 5, height: 30, corner: [2, 102, -5], operation: "cut", targets: ["Own"] });
    run(ops, "solid.move", { bodies: ["Own"], body_features: [empty.feature], translate: [0, 0, 5] });
    run(ops, "component.activate", { component: "root" });
    const copy = run(ops, "component.paste_new", { component: part.component!, translate: [0, 50, 0] }) as OpResult & { notices?: { what: string }[] };
    const said = (copy.notices ?? []).map((n) => n.what).join("; ");
    expect(said).toContain("Housing");
    expect(said).not.toContain("feature reference");
  });

  it("moves a body of the assembly an edit adds to a part's as that body by name", () => {
    const moved = (byStep: boolean) => {
      const ops = fresh();
      const asm = run(ops, "component.create", { name: "Asm", parent: "root" });
      const a = cube(ops, [10, 10, 10], [0, 0, 0], "A");
      run(ops, "component.create", { name: "Part", parent: asm.component! });
      const b = cube(ops, [10, 10, 10], [0, 50, 0], "B");
      run(ops, "component.activate", { component: "root" });
      const move = run(ops, "solid.move", { ...(byStep ? { body_features: [b.feature] } : { bodies: ["B"] }), translate: [0, 0, 5] });
      turn(ops, asm.component!);
      amend(ops, move.feature, byStep ? { body_features: [a.feature, b.feature] } : { bodies: ["A", "B"] });
      return [at(ops, "A"), at(ops, "B")];
    };
    const byName = moved(false);
    moved(true).forEach((v, i) => expectClose(v, byName[i]!, 1e-6));
  });

  it("forgets where a body stood once the step it lists takes another", () => {
    const ops = fresh();
    const part = run(ops, "component.create", { name: "Part", parent: "root" });
    cube(ops, [10, 10, 10], [0, 0, 0], "A");
    const b = cube(ops, [10, 10, 10], [0, 50, 0], "B");
    run(ops, "component.activate", { component: "root" });
    const first = run(ops, "solid.move", { bodies: ["A"], translate: [3, 0, 0] });
    const second = run(ops, "solid.move", { bodies: ["A"], translate: [0, 0, 5] });
    turn(ops, part.component!);
    amend(ops, second.feature, { bodies: null, body_features: [first.feature, b.feature] });
    expectClose(at(ops, "A"), [3, 0, 5], 1e-6);
    amend(ops, first.feature, { bodies: ["B"] });
    amend(ops, second.feature, { bodies: ["A"] });
    expectClose(at(ops, "A"), [0, 5, 0], 1e-6);
  });

  it("copies a body between two outside changes for a combine that lists its step", () => {
    const ops = fresh();
    const part = run(ops, "component.create", { name: "Part", parent: "root" });
    cube(ops, [60, 20, 10], [0, 0, 0], "Plate");
    cube(ops, [5, 5, 50], [5, 5, -20], "Tool");
    const outside = (translate: Vec3) => {
      run(ops, "component.activate", { component: "root" });
      const r = run(ops, "solid.move", { bodies: ["Tool"], translate });
      run(ops, "component.activate", { component: part.component! });
      return r.feature;
    };
    const first = outside([10, 0, 0]);
    run(ops, "solid.combine", { target: "Plate", operation: "cut", tool_features: [first], keep_tools: true });
    const second = outside([0, 0, 1]);
    run(ops, "component.activate", { component: "root" });
    run(ops, "component.paste_new", { component: part.component! });
    const copied = ops.foldedSteps().filter((s) => s.command === "solid.combine").at(-1)!;
    expect(copied.params["tool_features"]).not.toContain(first);
    amend(ops, first, { translate: [200, 0, 0] });
    amend(ops, second, { translate: [0, 0, 100] });
    expectClose(volume(ops, "Plate"), 12_000);
    expectClose(volume(ops, "Plate (2)"), 11_750);
  });

  it("copies a join that keeps the first of the bodies a step gives, also where that one is frozen", () => {
    const ops = fresh();
    const part = run(ops, "component.create", { name: "Part", parent: "root" });
    cube(ops, [10, 10, 10], [0, 0, 0], "A");
    cube(ops, [10, 10, 10], [20, 0, 0], "B");
    const both = run(ops, "solid.move", { bodies: ["A", "B"], translate: [0, 0, 5] });
    run(ops, "component.activate", { component: "root" });
    run(ops, "solid.move", { bodies: ["A"], translate: [1, 0, 0] });
    run(ops, "component.activate", { component: part.component! });
    const sk = run(ops, "sketch.create", { plane: "XY" }).feature;
    run(ops, "sketch.rectangle.two_point", { p0: [0, 2], p1: [30, 7] });
    run(ops, "sketch.finish", {});
    run(ops, "solid.extrude", { sketch: sk, distance: 12, operation: "join", target_features: [both.feature] });
    run(ops, "component.activate", { component: "root" });
    run(ops, "component.paste_new", { component: part.component!, translate: [0, 50, 0] });
    expect(names(ops)).toEqual(["A", "A (2)"]);
    expectClose(volume(ops, "A (2)"), volume(ops, "A"));
  });

  it("copies a join that keeps the first of the bodies a step gives, where one between two others is frozen", () => {
    const ops = fresh();
    const part = run(ops, "component.create", { name: "Part", parent: "root" });
    ["A", "B", "C"].forEach((n, i) => cube(ops, [10, 10, 10], [20 * i, 0, 0], n));
    const all = run(ops, "solid.move", { bodies: ["A", "B", "C"], translate: [0, 0, 5] });
    run(ops, "component.activate", { component: "root" });
    run(ops, "solid.move", { bodies: ["B"], translate: [1, 0, 0] });
    run(ops, "component.activate", { component: part.component! });
    const sk = run(ops, "sketch.create", { plane: "XY" }).feature;
    run(ops, "sketch.rectangle.two_point", { p0: [22, 2], p1: [48, 7] });
    run(ops, "sketch.finish", {});
    run(ops, "solid.extrude", { sketch: sk, distance: 12, operation: "join", target_features: [all.feature] });
    run(ops, "component.activate", { component: "root" });
    run(ops, "component.paste_new", { component: part.component!, translate: [0, 50, 0] });
    expect(names(ops)).toEqual(["A", "A (2)", "B", "B (2)"]);
    expectClose(volume(ops, "B (2)"), volume(ops, "B"));
    // An edit of the copy keeps the order, and the copied move still says which bodies there are.
    const last = (command: string) => ops.foldedSteps().filter((s) => s.command === command).at(-1)!.stepId;
    amend(ops, last("solid.extrude"), { distance: 11 });
    expect(names(ops)).toEqual(["A", "A (2)", "B", "B (2)"]);
    const reopened = expectReopens(ops);
    expect(names(reopened)).toEqual(["A", "A (2)", "B", "B (2)"]);
  });

  it("takes the bodies of a copied join in the order an edit lists its steps", () => {
    const ops = fresh();
    const part = run(ops, "component.create", { name: "Part", parent: "root" });
    const [a, b, c] = ["A", "B", "C"].map((n, i) => cube(ops, [10, 10, 10], [20 * i, 0, 0], n).feature);
    run(ops, "component.activate", { component: "root" });
    run(ops, "solid.move", { bodies: ["A"], translate: [1, 0, 0] });
    run(ops, "component.activate", { component: part.component! });
    const sk = run(ops, "sketch.create", { plane: "XY" }).feature;
    run(ops, "sketch.rectangle.two_point", { p0: [2, 2], p1: [48, 7] });
    run(ops, "sketch.finish", {});
    const join = run(ops, "solid.extrude", { sketch: sk, distance: 12, operation: "join", target_features: [a!, b!, c!] });
    run(ops, "component.activate", { component: "root" });
    run(ops, "component.paste_new", { component: part.component!, translate: [0, 50, 0] });
    expect(names(ops)).toEqual(["A", "A (2)"]);
    const copy = ops.foldedSteps().filter((s) => s.command === "solid.extrude").at(-1)!;
    const reversed = [...(copy.params["target_features"] as string[])].reverse();
    amend(ops, copy.stepId, { distance: 11 });
    expect(names(ops)).toEqual(["A", "A (2)"]);
    amend(ops, copy.stepId, { target_features: reversed });
    amend(ops, join.feature, { target_features: [c!, b!, a!] });
    expect(names(ops)).toEqual(["C", "C (2)"]);
    expectReopens(ops);
  });

  it("copies a move that lists a copied one, so that a body that one lets go stays", () => {
    const ops = fresh();
    const part = run(ops, "component.create", { name: "Part", parent: "root" });
    ["A", "B", "C"].forEach((n, i) => cube(ops, [10, 10, 10], [20 * i, 0, 0], n));
    const all = run(ops, "solid.move", { bodies: ["A", "B", "C"], translate: [3, 0, 0] });
    run(ops, "component.activate", { component: "root" });
    run(ops, "solid.move", { bodies: ["B"], translate: [1, 0, 0] });
    run(ops, "component.activate", { component: part.component! });
    run(ops, "solid.move", { body_features: [all.feature], translate: [0, 0, 5] });
    run(ops, "component.activate", { component: "root" });
    const before = ops.foldedSteps().length;
    run(ops, "component.paste_new", { component: part.component!, translate: [0, 50, 0] });
    const copied = ops.foldedSteps().slice(before).filter((s) => s.command === "solid.move");
    amend(ops, copied[0]!.stepId, { bodies: ["A (2)"] });
    expectClose(body(ops, "A (2)").bbox.min, [3, 0, 5], 1e-6);
    expectClose(body(ops, "C (2)").bbox.min, [40, 0, 0], 1e-6);
  });

  it("is a combine whose kept tool, moved after it, does not hold back a sketch on what it made", () => {
    const ops = fresh();
    cube(ops, [40, 40, 10], [100, 0, 0], "Base");
    const peg = cube(ops, [10, 10, 30], [110, 10, -5], "Peg");
    const join = run(ops, "solid.combine", { target: "Base", tool_features: [peg.feature], keep_tools: true });
    const sk = run(ops, "sketch.create", { plane: "XY" }).feature;
    run(ops, "sketch.rectangle.two_point", { p0: [0, 0], p1: [10, 10] });
    run(ops, "sketch.finish", {});
    run(ops, "solid.extrude", { sketch: sk, distance: 10, name: "Boss" });
    run(ops, "solid.move", { bodies: ["Peg"], translate: [0, 0, 5] });
    must(ops.sketch.edit({ sketch: sk }, meta(ops, "open it")));
    must(ops.sketch.project({ refs: [{ edge: { step: join.feature, role: stepOf(ops, join.feature).topology!.edges[0]!.role } }] }, meta(ops, "an edge of the joined body")));
    run(ops, "sketch.rectangle.two_point", { p0: [20, 0], p1: [30, 10] });
    run(ops, "sketch.finish", {});
    expectClose(volume(ops, "Boss"), 2_000);
  });

  it("copies where a listed outside step's bodies stood along with their snapshots", () => {
    const ops = fresh();
    const part = run(ops, "component.create", { name: "Part", parent: "root" });
    cube(ops, [10, 10, 10], [0, 0, 0], "A");
    const b = cube(ops, [10, 10, 10], [0, 50, 0], "B");
    cube(ops, [10, 10, 10], [0, 100, 0], "C");
    run(ops, "component.activate", { component: "root" });
    const outside = run(ops, "solid.move", { bodies: ["A"], translate: [3, 0, 0] });
    run(ops, "component.activate", { component: part.component! });
    const move = run(ops, "solid.move", { body_features: [b.feature], translate: [0, 0, 5] });
    run(ops, "component.activate", { component: "root" });
    run(ops, "occurrence.move", { occurrence: part.component!, axis: [1, 0, 0], angle: 90, move_grounded: true });
    amend(ops, move.feature, { body_features: [b.feature, outside.feature] });
    amend(ops, outside.feature, { bodies: ["A", "C"] });
    run(ops, "component.paste_new", { component: part.component! });
    for (const n of ["A", "B", "C"]) expectClose(body(ops, `${n} (2)`).bbox.min, body(ops, n).bbox.min, 1e-6);
  });

  it("refuses an amend that takes the steps from a remove one of whose named bodies is gone", () => {
    const ops = fresh();
    const a = cube(ops, [10, 10, 10], [0, 0, 0], "A");
    cube(ops, [10, 10, 10], [20, 0, 0], "B");
    const c = cube(ops, [10, 10, 10], [40, 0, 0], "C");
    const gone = run(ops, "solid.remove", { bodies: ["A", "B"], body_features: [c.feature] });
    must(ops.retract(a.feature, meta(ops, "take it back")));
    expect(names(ops)).toEqual([]);
    expect(ops.amend(gone.feature, { body_features: null }, meta(ops, "only the named")).ok).toBe(false);
    expect(names(ops)).toEqual([]);
  });

  it("copies a step whose named body is gone without it, also where the step it lists is left out", () => {
    const ops = fresh();
    const pattern = row(ops, 1, 20, [200, 0, 0], "Peg");
    const part = run(ops, "component.create", { name: "Part", parent: "root" });
    const gone = cube(ops, [10, 10, 10], [0, 0, 0], "Gone");
    cube(ops, [10, 10, 10], [0, 50, 0], "Kept");
    const move = run(ops, "solid.move", { bodies: ["Gone", "Kept"], body_features: [pattern.feature], translate: [0, 0, 5] });
    must(ops.retract(gone.feature, meta(ops, "take it back")));
    expect(stepOf(ops, move.feature).status).toBe("ok");
    run(ops, "component.activate", { component: "root" });
    run(ops, "component.paste_new", { component: part.component!, translate: [0, 50, 0] });
    expectClose(at(ops, "Kept (2)"), [0, 50, 5], 1e-6);
  });
});

describe("a step an edit adds to a move", () => {
  const turn = (ops: PilotCadOps, occurrence: string) => run(ops, "occurrence.move", { occurrence, axis: [1, 0, 0], angle: 90, move_grounded: true });
  const at = (ops: PilotCadOps, name: string) => body(ops, name).bbox.min;

  it.each([["the assembly of the part it moves", false], ["the component it moves a body of", true]] as const)("moves what it makes later as what it had, in %s", (_, together) => {
    const ops = fresh();
    const asm = run(ops, "component.create", { name: "Asm", parent: "root" });
    const pattern = row(ops, 3, 20, [100, 0, 0], "Peg");
    if (!together) run(ops, "component.create", { name: "Part", parent: asm.component! });
    const a = cube(ops, [10, 10, 10], [0, 0, 0], "A");
    run(ops, "component.activate", { component: "root" });
    const move = run(ops, "solid.move", { body_features: [a.feature], translate: [0, 0, 5] });
    turn(ops, asm.component!);
    amend(ops, move.feature, { body_features: [a.feature, pattern.feature] });
    amend(ops, pattern.feature, { count: 4 });
    expectClose(at(ops, "A"), [0, 0, 5], 1e-6);
    ["Peg 2", "Peg 3", "Peg 4"].forEach((n, i) => expectClose(at(ops, n), [120 + 20 * i, 5, 0], 1e-6));
    turn(ops, asm.component!);
    amend(ops, move.feature, { bodies: ["A"], body_features: [pattern.feature] });
    expectClose(at(ops, "A"), [0, 0, 5], 1e-6);
    ["Peg 2", "Peg 3", "Peg 4"].forEach((n, i) => expectClose(at(ops, n), [120 + 20 * i, 5, 0], 1e-6));
    expectReopens(ops);
  });

  it.each([["one of its parts", false], ["another body of its assembly", true]] as const)("moves a part a new file adds as the import's others, where the move held %s", (_, beside) => {
    const ops = fresh();
    const file = (n: number) => {
      const src = new PilotCadOps(kernel, solver, { now: () => Date.UTC(2026, 11, 25) });
      for (let i = 0; i < n; i++) {
        run(src, "component.create", { name: `Part${i + 1}`, parent: "root" });
        cube(src, [10, 10, 10], [20 * i, 0, 0], `Peg${i + 1}`);
      }
      return must(ops.addAsset(new TextEncoder().encode(must(src.file.exportStep({ name: "Pegs" })).data))).asset;
    };
    const pegs = run(ops, "file.insert_step", { path: file(2), name: "Pegs", link: { file: "/parts/pegs.step" } });
    const [one] = names(ops);
    run(ops, "component.activate", { component: pegs.component! });
    const a = beside ? cube(ops, [10, 10, 10], [0, 80, 0], "A").feature : null;
    run(ops, "component.activate", { component: "root" });
    const move = run(ops, "solid.move", { ...(a ? { body_features: [a] } : { bodies: [one] }), translate: [0, 0, 5] });
    turn(ops, pegs.component!);
    amend(ops, move.feature, { bodies: null, body_features: [...(a ? [a] : []), pegs.feature] });
    run(ops, "component.apply_link_update", { updates: [{ step: pegs.feature, path: file(3), link: { file: "/parts/pegs.step" } }] });
    const spots = () => ops.getState().bodies.map((b) => b.measures.bbox.min.map((v) => Math.round(v * 1e6) / 1e6 + 0));
    const before = spots();
    expect(before.filter((v) => v[0]! >= 20)).toEqual([[20, 5, 0], [40, 5, 0]]);
    turn(ops, pegs.component!);
    expect(spots()).toEqual(before);
    expectReopens(ops);
  });

  it("keeps the axis of a body two listed steps give once one of them lets it go", () => {
    const ops = fresh();
    const part = run(ops, "component.create", { name: "Part", parent: "root" });
    cube(ops, [10, 10, 10], [0, 0, 0], "A");
    cube(ops, [10, 10, 10], [0, 50, 0], "B");
    run(ops, "component.activate", { component: "root" });
    const one = run(ops, "solid.move", { bodies: ["A"], translate: [1, 0, 0] });
    const both = run(ops, "solid.move", { bodies: ["A", "B"], translate: [2, 0, 0] });
    const move = run(ops, "solid.move", { body_features: [one.feature], translate: [0, 0, 5] });
    turn(ops, part.component!);
    amend(ops, move.feature, { body_features: [one.feature, both.feature] });
    amend(ops, one.feature, { bodies: ["B"] });
    expectClose(at(ops, "A"), [2, 0, 5], 1e-6);
  });

  it("moves a body another component got since as that body by name", () => {
    const moved = (byStep: boolean) => {
      const ops = fresh();
      cube(ops, [10, 10, 10], [0, 0, 0], "A");
      const b = cube(ops, [10, 10, 10], [0, 50, 0], "B");
      const move = run(ops, "solid.move", { bodies: ["A"], translate: [0, 0, 5] });
      const part = run(ops, "component.create", { name: "Part", parent: "root" });
      run(ops, "component.activate", { component: "root" });
      run(ops, "component.move_bodies", { bodies: ["B"], component: part.component! });
      turn(ops, part.component!);
      amend(ops, move.feature, byStep ? { body_features: [b.feature] } : { bodies: ["A", "B"] });
      return at(ops, "B");
    };
    expectClose(moved(true), moved(false), 1e-6);
  });

  it("leaves where a body stood that a listed step gives again once a later step frees it", () => {
    const ops = fresh();
    const one = run(ops, "component.create", { name: "One", parent: "root" });
    const a = cube(ops, [10, 10, 10], [0, 0, 0], "A");
    const two = run(ops, "component.create", { name: "Two", parent: "root" });
    const b = cube(ops, [10, 10, 10], [5, 0, 0], "B");
    const c = cube(ops, [10, 10, 10], [0, 80, 0], "C");
    run(ops, "component.activate", { component: "root" });
    const join = run(ops, "solid.combine", { target: "A", tools: ["B"] });
    const move = run(ops, "solid.move", { body_features: [a.feature, b.feature], translate: [0, 0, 5] });
    turn(ops, one.component!);
    turn(ops, two.component!);
    amend(ops, move.feature, { body_features: [a.feature, b.feature, c.feature] });
    must(ops.retract(join.feature, meta(ops, "apart again")));
    expectClose(at(ops, "A"), [0, 0, 5], 1e-6);
    expectClose(at(ops, "B"), [5, 0, 5], 1e-6);
  });
});

describe("the names of an extension's own params", () => {
  it("are its own: a list called body_features moves no step", () => {
    const step = (stepId: string, command: string, params: Record<string, unknown> = {}, owner?: string) => ({ stepId, command, params, ...(owner ? { owner } : {}) }) as unknown as FoldedStep;
    const own = [step("a", "x.row/row"), step("b", "x.mark/mark", { body_features: ["a"] }), step("c", "solid.box", {}, "a")];
    expect(placeGeneratedSteps(own, new Set()).map((s) => s.stepId)).toEqual(["a", "b", "c"]);
    expect(placeGeneratedSteps([own[0]!, step("b", "solid.move", { body_features: ["a"] }), own[2]!], new Set()).map((s) => s.stepId)).toEqual(["a", "c", "b"]);
  });
});

describe("a step that lists a split", () => {
  const X20 = { origin: [20, 0, 0], normal: [1, 0, 0] }, Y10 = { origin: [0, 10, 0], normal: [0, 1, 0] };
  /** Bar, 40 × 20 × 10, cut at x = 20 into Bar and Bar (1). */
  const halved = () => {
    const ops = fresh();
    const bar = cube(ops, [40, 20, 10], [0, 0, 0], "Bar").feature;
    const split = run(ops, "solid.split_body", { body: "Bar", trim_planes: [X20] }).feature;
    return { ops, bar, split };
  };
  const heights = (ops: PilotCadOps) => ops.getState().bodies.map((b) => [b.name, Math.round(b.measures.volume_mm3!), Math.round(b.measures.bbox.min[2] * 1e6) / 1e6]);

  it("takes every piece, also one an edit of the split adds", () => {
    const { ops, split } = halved();
    const move = run(ops, "solid.move", { body_features: [split], translate: [0, 0, 5] });
    expect(move.taken).toEqual([{ feature: split, bodies: ["Bar", "Bar (1)"] }]);
    expect(heights(ops)).toEqual([["Bar", 4000, 5], ["Bar (1)", 4000, 5]]);
    amend(ops, split, { trim_planes: [X20, Y10] });
    expect(heights(ops).map(([, ...x]) => x)).toEqual([[2000, 5], [2000, 5], [2000, 5], [2000, 5]]);
    expectReopens(ops);
    must(ops.undo(meta(ops, "back")));
    expect(heights(ops)).toEqual([["Bar", 4000, 5], ["Bar (1)", 4000, 5]]);
    must(ops.redo(meta(ops, "again")));
    expect(heights(ops)).toHaveLength(4);
  });

  it("joins the pieces to another body, and takes what is left when one piece is removed", () => {
    const { ops, split } = halved();
    cube(ops, [40, 20, 10], [0, 0, 10], "Lid");
    run(ops, "solid.remove", { bodies: ["Bar (1)"] });
    run(ops, "solid.combine", { target: "Lid", tool_features: [split] });
    expect(heights(ops)).toEqual([["Lid", 12_000, 0]]);
    expectReopens(ops);
  });

  it("takes the piece that kept the body from a step before the split, as the body by name (upstream feature_body_names)", () => {
    const moved = (byStep: boolean) => {
      const { ops, bar } = halved();
      run(ops, "solid.move", { ...(byStep ? { body_features: [bar] } : { bodies: ["Bar"] }), translate: [0, 0, 5] });
      expectReopens(ops);
      return heights(ops);
    };
    expect(moved(true)).toEqual([["Bar", 4000, 5], ["Bar (1)", 4000, 0]]);
    expect(moved(true)).toEqual(moved(false));
  });

  it("cuts pieces that a split added later between a listed step and the step taking it", () => {
    const { ops, split } = halved();
    const move = run(ops, "solid.move", { body_features: [split], translate: [0, 0, 5] });
    run(ops, "solid.box", { length: 40, width: 20, height: 1, corner: [0, 0, 5], operation: "cut", targets: ["Bar", "Bar (1)"] });
    const again = run(ops, "solid.split_body", { body: "Bar (1)", trim_planes: [Y10] });
    run(ops, "solid.move", { body_features: [move.feature, again.feature], translate: [0, 0, 1] });
    expect(heights(ops)).toEqual([["Bar", 3600, 7], ["Bar (1)", 1800, 7], ["Bar (1) (1)", 1800, 7]]);
    amend(ops, split, { trim_planes: [X20] });
    expectReopens(ops);
  });

  it("is copied by Paste New with the pieces of the copy, and says so when the split is gone", () => {
    const ops = fresh();
    const part = run(ops, "component.create", { name: "Part", parent: "root" });
    cube(ops, [40, 20, 10], [0, 0, 0], "Bar");
    const split = run(ops, "solid.split_body", { body: "Bar", trim_planes: [X20] }).feature;
    const move = run(ops, "solid.move", { body_features: [split], translate: [0, 0, 5] });
    run(ops, "component.activate", { component: "root" });
    run(ops, "component.paste_new", { component: part.component!, translate: [0, 50, 0] });
    expect(heights(ops).map(([, ...x]) => x)).toEqual([[4000, 5], [4000, 5], [4000, 5], [4000, 5]]);
    expectReopens(ops);
    must(ops.retract(split, meta(ops, "no split")));
    expect(stepOf(ops, move.feature).status).toBe("failed");
    expect(heights(ops).map(([, ...x]) => x)).toEqual([[8000, 0], [4000, 5], [4000, 5]]);
  });

  it("does not hold back a sketch edited after a move of its pieces", () => {
    const { ops, split } = halved();
    const edge = cube(ops, [40, 40, 10], [100, 0, 0], "Fixed");
    const sk = run(ops, "sketch.create", { plane: "XY" }).feature;
    run(ops, "sketch.rectangle.two_point", { p0: [0, 100], p1: [10, 110] });
    run(ops, "sketch.finish", {});
    run(ops, "solid.extrude", { sketch: sk, distance: 10, name: "Boss" });
    run(ops, "solid.move", { body_features: [split], translate: [0, 0, 5] });
    must(ops.sketch.edit({ sketch: sk }, meta(ops, "open it")));
    must(ops.sketch.project({ refs: [{ edge: { step: edge.feature, role: stepOf(ops, edge.feature).topology!.edges[0]!.role } }] }, meta(ops, "an edge")));
    run(ops, "sketch.rectangle.two_point", { p0: [20, 100], p1: [30, 110] });
    run(ops, "sketch.finish", {});
    expectClose(volume(ops, "Boss"), 2_000);
  });
});
