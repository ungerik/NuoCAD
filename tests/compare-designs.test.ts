// inspect.compare_designs, called through PilotCadOps as an agent calls it: the cases of upstream's
// crates/engine/src/version_compare_tests.rs at 5961549b18a79fff4998c2c76256fa1725186794 with their oracle values, then
// what NuoCAD's log adds: bodies known by the step that made them, joined and copied ones, the steps that differ, and
// design files given as assets.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { nodeDesignReader, nodeImageReader } from "../src/lib/mcp-server.js";
import { callTool } from "../src/mcp/tool.js";
import { toolContext } from "../src/mcp/context.js";
import { nuocadTools } from "../src/mcp/tools.js";
import { loadCadRuntime } from "../src/runtime/load.js";
import { serializeLog } from "../src/log/file.js";
import { newProject, writeProject } from "../src/project/container.js";
import { KernelFailure } from "../src/kernel/types.js";
import { PilotCadOps } from "../src/ops/cadops.js";
import { Replayer } from "../src/ops/replay.js";
import { inspectCompareDesigns, TIME_LIMIT, type CompareDesignsResult } from "../src/ops/commands/inspect.compare_designs.js";
import { validate } from "../src/ops/schema.js";
import { PLATE, registerFixture } from "./extension-fixture.js";
import { box, expectClose, kernel, meta, must, refused, solver } from "./support.js";

type P3 = [number, number, number];
const SAVED = "2026-12-25T00:00:00.000Z";

const design = (build: (ops: PilotCadOps) => void = () => {}): PilotCadOps => {
  const ops = new PilotCadOps(kernel, solver);
  build(ops);
  return ops;
};
const run = (ops: PilotCadOps, id: string, params: Record<string, unknown>) => must(ops.execute(id, params, meta(ops, id)));
const block = (ops: PilotCadOps, name: string, corner: P3, [length, width, height]: P3) => run(ops, "solid.box", { corner, length, width, height, name }).feature!;
const boxes = (...list: [string, P3, P3][]) => design((ops) => list.forEach(([name, corner, size]) => block(ops, name, corner, size)));
const cube = (name: string) => boxes([name, [0, 0, 0], [10, 10, 10]]);

const logOf = (ops: PilotCadOps) => serializeLog(ops.entries(), SAVED);
/** The design file a save writes. */
const file = (ops: PilotCadOps) => writeProject(newProject(logOf(ops)));
const given = (into: PilotCadOps, bytes: Uint8Array) => must(into.addAsset(bytes)).asset;

const read = (ops: PilotCadOps, params: Record<string, unknown>): CompareDesignsResult => {
  const r = must(ops.read("inspect.compare_designs", params)) as CompareDesignsResult;
  // Every reply fits the result schema agents are given.
  expect(validate("inspect.compare_designs", inspectCompareDesigns.result!, r)).toBeNull();
  return r;
};
/** The files of two designs compared, from a third one that is open. */
const compare = (a: PilotCadOps, b: PilotCadOps, params: Record<string, unknown> = {}) => {
  const open = design();
  return read(open, { a: { file: given(open, file(a)) }, b: { file: given(open, file(b)) }, ...params });
};
const changes = (r: CompareDesignsResult) => r.bodies.map((b) => [b.body, b.change]);
const area = (m: { positions: number[]; indices: number[] }) => {
  const p = (i: number) => m.positions.slice(3 * i, 3 * i + 3) as P3;
  let sum = 0;
  for (let t = 0; t < m.indices.length; t += 3) {
    const [a, b, c] = [p(m.indices[t]!), p(m.indices[t + 1]!), p(m.indices[t + 2]!)];
    const [u, v] = [b.map((x, k) => x - a[k]!), c.map((x, k) => x - a[k]!)] as [number[], number[]];
    sum += Math.hypot(u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!) / 2;
  }
  return sum;
};

describe("upstream's cases", () => {
  it("calls identical designs unchanged", () => {
    const a = boxes(["Body 1", [0, 0, 0], [10, 10, 10]], ["Body 2", [20, 0, 0], [5, 6, 7]]);
    const r = compare(a, a, { evidence: true });
    expect(r.limited).toBe(false);
    expect(changes(r)).toEqual([["Body 1", "unchanged"], ["Body 2", "unchanged"]]);
    expect(r.pieces).toEqual([]);
    expectClose(r.bodies.map((b) => b.volume_a!), [1000, 210]);
    expect(r.tolerance_mm).toBeGreaterThanOrEqual(0.001);
    expect(r.tolerance_mm).toBeLessThanOrEqual(1);
    expect(r.verdict).toBe("no change: 2 bodies are the same (tolerance 0.0100 mm)");
    expect(r.warnings).toEqual([]);
  });

  it("shows a chamfer as a thin change", () => {
    const chamfered = cube("Body 1");
    const made = chamfered.getState().steps[0]!;
    must(chamfered.solid.chamfer({ edges: [{ step: made.stepId, role: made.topology!.edges.find((e) => e.midpoint[1] === 0 && e.midpoint[2] === 10)!.role! }], distance: 1 }, meta(chamfered, "break the edge")));
    const r = compare(cube("Body 1"), chamfered, { evidence: true });
    expect(changes(r)).toEqual([["Body 1", "changed"]]);
    expect(r.bodies[0]!.matched_by).toBe("name");
    expectClose(r.bodies[0]!.volume_b, 995);
    for (const side of ["a", "b"]) {
      const changed = r.pieces!.filter((p) => p.side === side).reduce((sum, p) => sum + area(p.mesh), 0);
      // A loses a 1 mm strip on two faces (20 mm²); B gains the 14 mm² chamfer: not the 600 mm² box.
      expect(changed).toBeGreaterThan(5);
      expect(changed).toBeLessThan(40);
    }
  });

  it("finds added and removed bodies", () => {
    const one = cube("Body 1"), two = boxes(["Body 1", [0, 0, 0], [10, 10, 10]], ["Body 2", [50, 0, 0], [2, 30, 1]]);
    const added = compare(one, two, { evidence: true });
    expect(changes(added)).toEqual([["Body 2", "added"], ["Body 1", "unchanged"]]);
    expect(added.bodies[0]!.volume_a).toBeNull();
    expect(added.pieces!.map((p) => [p.side, p.body, p.change])).toEqual([["b", "Body 2", "added"]]);
    expectClose(area(added.pieces![0]!.mesh), 2 * (2 * 30 + 2 * 1 + 30 * 1), 1e-5);
    const removed = compare(two, one, { evidence: true });
    expect(changes(removed)).toEqual([["Body 2", "removed"], ["Body 1", "unchanged"]]);
    expect(removed.pieces!.map((p) => [p.side, p.body, p.change])).toEqual([["a", "Body 2", "removed"]]);
    expect(added.verdict).toBe("1 added; 1 unchanged (tolerance 0.0100 mm)");
  });

  it("matches a renamed body by its shape", () => {
    const r = compare(cube("Bracket"), cube("Body 7"));
    expect(changes(r)).toEqual([["Bracket → Body 7", "unchanged"]]);
    expect(r.bodies[0]).toMatchObject({ matched_by: "shape", name_a: "Bracket", name_b: "Body 7" });
    // Two designs made apart have no steps to compare.
    expect(r.steps).toBeNull();
  });

  it("compares a mesh body by its own triangles", () => {
    const tetra = design((ops) => {
      const asset = given(ops, new TextEncoder().encode("v 0 0 0\nv 10 0 0\nv 0 10 0\nv 0 0 10\nf 1 3 2\nf 1 2 4\nf 1 4 3\nf 2 3 4\n"));
      run(ops, "file.insert_mesh", { path: asset, name: "Body 1", units: "mm", gap: 0 });
    });
    // The mesh file goes with the design's: a file keeps what it imported.
    const bytes = writeProject({ ...newProject(logOf(tetra)), files: tetra.assets.pick(tetra.assetNames()) });
    const open = design();
    const saved = given(open, bytes);
    expect(changes(read(open, { a: { file: saved }, b: { file: saved } }))).toEqual([["Body 1", "unchanged"]]);
    expect(changes(read(open, { a: { file: saved }, b: { file: given(open, file(cube("Body 1"))) } }))).toEqual([["Body 1", "changed"]]);
  });

  it("refuses a tolerance that is none, and compares empty designs", () => {
    const good = cube("Body 1");
    for (const tolerance of [NaN, Infinity, 0, -1]) refused(good.read("inspect.compare_designs", { a: {}, tolerance }), "BadParams");
    const r = compare(design(), design(), { evidence: true });
    expect(r.bodies).toEqual([]);
    expect(r.pieces).toEqual([]);
    expect(r.verdict).toBe("no change: neither design has a body");
  });

  it("reads two saved designs, and says which side is no design", () => {
    const of = (height: number) => boxes(["Block", [0, 0, 0], [10, 20, height]]);
    const [low, tall] = [of(5), of(8)];
    expect(changes(compare(low, low))).toEqual([["Block", "unchanged"]]);
    const grew = compare(low, tall).bodies[0]!;
    expect(grew.change).toBe("changed");
    expectClose([grew.volume_a!, grew.volume_b!, grew.deviation_mm!], [1000, 1600, 3], 1e-4);
    // A bare log compares with a project file of the same design.
    const open = design();
    const bare = given(open, new TextEncoder().encode(logOf(low)));
    expect(changes(read(open, { a: { file: bare }, b: { file: given(open, file(low)) } }))).toEqual([["Block", "unchanged"]]);
    // A project whose log is damaged.
    const broken = given(open, writeProject(newProject(logOf(low).replace('"command":"solid.box"', '"command":"solid.nothing"'))));
    const error = refused(open.read("inspect.compare_designs", { a: { file: bare }, b: { file: broken } }), "BadParams");
    expect(error.what).toContain("version B: ");
    expect(error.context["pointer"]).toBe("/b/file");
  });

  it("compares a design of more than a hundred bodies", () => {
    const grid = design((ops) => {
      for (let i = 0; i < 121; i++) block(ops, `Block ${i}`, [30 * (i % 11), 30 * Math.floor(i / 11), 0], [10, 20, 5]);
    });
    const before = file(grid);
    block(grid, "Extra", [500, 0, 0], [5, 5, 5]);
    const open = design();
    const r = read(open, { a: { file: given(open, before) }, b: { file: given(open, file(grid)) } });
    expect(r.limited).toBe(false);
    expect(r.bodies).toHaveLength(122);
    expect(changes(r)[0]).toEqual(["Extra", "added"]);
    expect(r.counts).toEqual({ added: 1, removed: 0, changed: 0, not_compared: 0, unchanged: 121 });
  });

  it("matches round bodies with themselves at any tolerance", () => {
    for (const [id, params, tolerance] of [
      ["solid.cylinder", { radius: 10, height: 20 }, 0.005],
      ["solid.cylinder", { radius: 3000, height: 500 }, 1],
      ["solid.sphere", { radius: 10 }, 0.005],
      ["solid.sphere", { radius: 1000 }, 1],
    ] as const) {
      const round = () => design((ops) => run(ops, id, { ...params, name: "Round" }));
      expect(changes(compare(round(), round(), { tolerance }))).toEqual([["Round", "unchanged"]]);
    }
  });

  it("finds a slightly bigger ball, and a tiny hole in a large plate", () => {
    const ball = (radius: number) => design((ops) => run(ops, "solid.sphere", { radius, name: "Ball" }));
    expect(changes(compare(ball(10), ball(10.02), { tolerance: 0.01 }))).toEqual([["Ball", "changed"]]);
    expect(changes(compare(ball(10), ball(10.02), { tolerance: 0.03 }))).toEqual([["Ball", "unchanged"]]);
    const plate = (hole: boolean) => design((ops) => {
      block(ops, "Plate", [0, 0, 0], [400, 300, 10]);
      if (hole) run(ops, "solid.cylinder", { diameter: 0.4, height: 10, base: [101.3, 77.7, 0], operation: "cut", targets: ["Plate"] });
    });
    expect(changes(compare(plate(false), plate(true), { tolerance: 0.01 }))).toEqual([["Plate", "changed"]]);
  });

  it("gives no answer past its time limit", () => {
    const a = cube("Body 1");
    let t = 1_000_000;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => (t += TIME_LIMIT + 1));
    try {
      expect(refused(a.read("inspect.compare_designs", { a: { revision: 0 } }), "KernelFailed").what).toContain("ran past its time limit of 300 s");
    } finally {
      clock.mockRestore();
    }
  });
});

describe("two states of one design", () => {
  it("knows a body by its step, whatever its name and shape", () => {
    const ops = new PilotCadOps(kernel, solver);
    const plate = box(ops, { name: "Plate" });
    block(ops, "Lid", [100, 0, 0], [10, 10, 10]);
    const before = ops.getState().revision;
    // The names change places, and the plate is a third as thick: by name or by shape each would be taken for the other.
    must(ops.amend(plate.extrude.feature!, { name: "Base", distance: 7 }, meta(ops, "thinner")));
    const r = read(ops, { a: { revision: before } });
    expect(changes(r)).toEqual([["Plate → Base", "changed"], ["Lid", "unchanged"]]);
    const [changed, lid] = r.bodies;
    expect(changed).toMatchObject({ matched_by: "step", steps: [plate.extrude.feature] });
    expectClose([changed!.volume_a!, changed!.volume_b!, changed!.deviation_mm!], [24000, 8400, 13], 1e-4);
    // The lid's steps are the same in both: the same kernel body, not measured.
    expect(lid!.deviation_mm).toBe(0);
    expect(r.steps).toMatchObject({ added: [], removed: [], unlisted: 0 });
    expect(r.steps!.changed).toMatchObject([{ step: plate.extrude.feature, command: "solid.extrude", rebound: false, params: [{ key: "distance", a: "20", b: "7" }, { key: "name", a: '"Plate"', b: '"Base"' }] }]);
    expect(r).toMatchObject({ a: { revision: before, bodies: 2 }, b: { revision: ops.getState().revision, bodies: 2 } });
  });

  it("names the sketch edit and the parameter a body changed with, and not those of another body", () => {
    const ops = new PilotCadOps(kernel, solver);
    run(ops, "parameters.add", { name: "thick", expression: "5 mm" });
    const a = box(ops, { name: "A" });
    must(ops.amend(a.extrude.feature!, { distance: "thick" }, meta(ops, "as thick as the parameter")));
    const b = box(ops, { name: "B", p0: [100, 0], p1: [120, 20] });
    const before = ops.getState().revision;
    const changed = run(ops, "parameters.change", { name: "thick", expression: "6 mm" }).feature;
    must(ops.amend(b.rect.feature!, { p1: [130, 20] }, meta(ops, "longer")));
    const r = read(ops, { a: { revision: before } });
    const of = (name: string) => r.bodies.find((x) => x.body === name)!.steps;
    expect(of("A")).toEqual([r.steps!.added[0]!.step]);
    expect(r.steps!.added.map((s) => s.command)).toEqual(["parameters.change"]);
    if (changed) expect(of("A")).toEqual([changed]);
    expect(of("B")).toEqual([b.rect.feature]);
  });

  it("follows a parameter changed in a batch, imported, renamed or read by another, and not a word that is a body's name", () => {
    const ops = design();
    run(ops, "parameters.add", { name: "thick", expression: "5 mm" });
    run(ops, "parameters.add", { name: "twice", expression: "thick * 2" });
    run(ops, "parameters.add", { name: "Lid", expression: "5 mm" });
    run(ops, "solid.box", { corner: [0, 0, 0], length: "twice", width: 10, height: 10, name: "Lid" });
    const since = (id: string, params: Record<string, unknown>) => {
      const before = ops.getState().revision;
      run(ops, id, params);
      run(ops, "parameters.change", { name: "Lid", expression: `${before} mm` });
      const r = read(ops, { a: { revision: before } });
      expect(r.steps!.added.map((s) => s.command)).toEqual([id, "parameters.change"]);
      return { row: r.bodies[0]!, step: r.steps!.added[0]!.step };
    };
    for (const [id, params] of [
      ["parameters.change", { changes: { thick: "7 mm" } }],
      ["parameters.import", { text: "name,expression\nthick,8 mm\n" }],
      ["parameters.change", { name: "thick", new_name: "wall", expression: "9 mm" }],
    ] as const) {
      const { row, step } = since(id, params);
      expect(row).toMatchObject({ body: "Lid", change: "changed" });
      expect(row.steps).toContain(step);
      expect(row.steps.filter((s) => ops.getState().steps.find((x) => x.stepId === s)!.command.startsWith("parameters."))).toEqual([step]);
    }
  });

  it("names the extension step that generated what a body is built from", () => {
    registerFixture();
    const ops = design();
    const plate = run(ops, PLATE, { width: 40, depth: 30, thickness: 5 }).feature!;
    const before = ops.getState().revision;
    must(ops.amend(plate, { thickness: 8 }, meta(ops, "thicker")));
    const [row] = read(ops, { a: { revision: before } }).bodies;
    expect(row).toMatchObject({ body: "Plate", change: "changed" });
    expect(row!.steps).toContain(plate);
  });

  it("follows a body through one join after another", () => {
    const ops = boxes(["Base", [0, 0, 0], [40, 40, 5]], ["Plate", [0, 0, 5], [20, 20, 5]], ["Boss", [0, 0, 10], [10, 10, 10]]);
    const before = ops.getState().revision;
    const join = (target: string, tool: string) => run(ops, "solid.combine", { target, tools: [tool], operation: "join" }).feature!;
    const [first, second] = [join("Plate", "Boss"), join("Base", "Plate")];
    const forth = read(ops, { a: { revision: before } });
    expect(changes(forth)).toEqual([["Boss", "removed"], ["Plate", "removed"], ["Base", "changed"]]);
    expect(forth.bodies).toMatchObject([{ removed_by: { step: first }, into: ["Base"] }, { removed_by: { step: second }, into: ["Base"] }, {}]);
    expect(read(ops, { a: {}, b: { revision: before } }).bodies).toMatchObject([{ body: "Boss", from: ["Base"] }, { body: "Plate", from: ["Base"] }, {}]);
  });

  it("says where a joined body went, and what a copy was made from", () => {
    const ops = boxes(["Plate", [0, 0, 0], [40, 40, 5]], ["Boss", [10, 10, 5], [10, 10, 10]]);
    const before = ops.getState().revision;
    const join = must(ops.solid.combine({ target: "Plate", tools: ["Boss"], operation: "join" }, meta(ops, "one part"))).feature!;
    // A new body of the joined one's size, where it was, is not taken for it.
    block(ops, "Boss 2", [10, 10, 5], [10, 10, 10]);
    run(ops, "solid.mirror", { bodies: ["Plate"], plane: "XY", name: "Image" });
    const forth = read(ops, { a: { revision: before } });
    expect(changes(forth)).toEqual([["Boss 2", "added"], ["Image", "added"], ["Boss", "removed"], ["Plate", "changed"]]);
    const [boss, image, gone, plate] = forth.bodies;
    expect(boss).toMatchObject({ from: [], removed_by: null });
    expect(image!.from).toEqual(["Plate"]);
    expect(gone).toMatchObject({ removed_by: { step: join, command: "solid.combine" }, into: ["Plate"] });
    expect(plate!.steps).toEqual([join]);
    // A copy changes with what it was made from.
    const copied = ops.getState().revision, plateStep = ops.getState().steps[0]!.stepId;
    must(ops.amend(plateStep, { length: 50 }, meta(ops, "longer")));
    expect(read(ops, { a: { revision: copied } }).bodies.find((b) => b.body === "Image")).toMatchObject({ change: "changed", steps: [plateStep] });
    // The other way round, the boss comes out of the plate.
    const back = read(ops, { a: {}, b: { revision: before } });
    expect(back.bodies.filter((b) => b.change === "added")).toMatchObject([{ body: "Boss", from: ["Plate"] }]);
  });

  it("knows a pattern's copies by their step and place", () => {
    const ops = boxes(["Cube", [0, 0, 0], [10, 10, 10]]);
    const cubeStep = ops.getState().steps[0]!.stepId;
    const pattern = run(ops, "solid.pattern.rectangular", { bodies: ["Cube"], dir1: [1, 0, 0], count1: 3, spacing1: 20 }).feature!;
    run(ops, "solid.move", { bodies: ["Cube (3)"], translate: [0, 50, 0], copy: true, name: "Far" });
    const before = ops.getState().revision;
    // The copies' names change places: by name each would be taken for the other.
    must(ops.amend(pattern, { body_names: ["Cube (3)", "Cube (2)"] }, meta(ops, "swap the names")));
    const renamed = read(ops, { a: { revision: before } });
    expect(changes(renamed)).toEqual([["Cube", "unchanged"], ["Cube (2) → Cube (3)", "unchanged"], ["Cube (3) → Cube (2)", "unchanged"], ["Far", "unchanged"]]);
    expect(renamed.bodies.map((b) => b.matched_by)).toEqual(["step", "step", "step", "step"]);

    // A copy, and a copy of a copy, change with the body the pattern copies.
    const named = ops.getState().revision;
    must(ops.amend(cubeStep, { length: 12 }, meta(ops, "longer")));
    const longer = read(ops, { a: { revision: named } });
    expect(longer.bodies.map((b) => [b.change, b.steps])).toEqual(Array(4).fill(["changed", [cubeStep]]));

    // A copy that a smaller count left out is gone by the pattern, and is not the new body of its shape in its place.
    const three = ops.getState().revision;
    must(ops.retract(ops.getState().steps.find((s) => s.bodyName === "Far")!.stepId, meta(ops, "without the far one")));
    must(ops.amend(pattern, { count1: 2, body_names: ["Second"] }, meta(ops, "two are enough")));
    block(ops, "Own", [40, 0, 0], [12, 10, 10]);
    const fewer = read(ops, { a: { revision: three } });
    expect(changes(fewer).slice(0, 3)).toEqual([["Own", "added"], ["Cube (2)", "removed"], ["Far", "removed"]]);
    expect(fewer.bodies[1]!.steps).toEqual([pattern]);
    const back = read(ops, { a: {}, b: { revision: three } });
    expect(back.bodies.find((b) => b.body === "Cube (2)")).toMatchObject({ change: "added", from: ["Cube"], steps: [pattern] });
  });

  it("knows the pieces of a split body, there and back", () => {
    const ops = boxes(["Bar", [0, 0, 0], [30, 10, 10]]);
    const whole = ops.getState().revision;
    const at = (x: number) => ({ origin: [x, 0, 0], normal: [1, 0, 0] });
    const split = run(ops, "solid.split_body", { body: "Bar", trim_planes: [at(10), at(20)] }).feature!;
    const piece = (name: string) => ops.getState().steps.find((s) => s.bodyName === name && s.command === "solid.split_piece")!.stepId;
    const [one, two] = [piece("Bar (1)"), piece("Bar (2)")];
    const forth = read(ops, { a: { revision: whole }, evidence: true });
    expect(changes(forth)).toEqual([["Bar (1)", "added"], ["Bar (2)", "added"], ["Bar", "changed"]]);
    // Each piece came with the split and its own step, not with the step of another piece.
    expect(forth.bodies).toMatchObject([
      { from: ["Bar"], steps: [split, one] },
      { from: ["Bar"], steps: [split, two] },
      { matched_by: "step", from: [], steps: [split] },
    ]);
    expectClose(forth.bodies.map((b) => b.volume_b!), [1000, 1000, 1000]);
    expectClose(forth.bodies[2]!.volume_a, 3000);
    // The other way round the pieces are part of the bar, which no step used them up for.
    const back = read(ops, { a: {}, b: { revision: whole } });
    expect(changes(back)).toEqual([["Bar (1)", "removed"], ["Bar (2)", "removed"], ["Bar", "changed"]]);
    expect(back.bodies).toMatchObject([{ into: ["Bar"], removed_by: null }, { into: ["Bar"], removed_by: null }, { into: [] }]);

    // A piece split again: its piece is part of the bar too, where neither split is.
    run(ops, "solid.split_body", { body: "Bar (2)", plane: { origin: [0, 5, 0], normal: [0, 1, 0] }, body_name: "Tip" });
    const tip = (r: CompareDesignsResult) => r.bodies.find((b) => b.body === "Tip")!;
    expect(tip(read(ops, { a: {}, b: { revision: whole } })).into).toEqual(["Bar"]);
    expect(tip(read(ops, { a: {}, b: { revision: forth.b.revision! } })).into).toEqual(["Bar (2)"]);
  });

  it("follows the pieces of a split whose cuts, shape and names change", () => {
    const ops = design();
    const bar = block(ops, "Bar", [0, 0, 0], [30, 10, 10]);
    const at = (x: number) => ({ origin: [x, 0, 0], normal: [1, 0, 0] });
    const split = run(ops, "solid.split_body", { body: "Bar", trim_planes: [at(10), at(20)] }).feature!;
    const since = (change: () => void) => {
      const before = ops.getState().revision;
      change();
      return read(ops, { a: { revision: before }, evidence: true });
    };
    const amend = (step: string, params: Record<string, unknown>) => must(ops.amend(step, params, meta(ops, "edit")));
    const volumes = (r: CompareDesignsResult) => r.bodies.flatMap((b) => [b.volume_a ?? 0, b.volume_b ?? 0]);

    // One cut moved: the pieces beside it changed, and the third did not.
    const moved = since(() => amend(split, { trim_planes: [at(12), at(20)] }));
    expect(moved.counts).toMatchObject({ added: 0, removed: 0, changed: 2, unchanged: 1 });
    for (const b of moved.bodies) expect(b).toMatchObject({ matched_by: "step", steps: b.change === "changed" ? [split] : [] });
    expect(moved.pieces!.map((p) => p.side).sort()).toEqual(["a", "a", "b", "b"]);

    // Renamed and taller: known by its step still.
    const lid = ops.getState().steps.find((s) => s.bodyName === "Bar (2)")!.stepId;
    const taller = since(() => (amend(bar, { height: 15 }), amend(lid, { name: "Lid" })));
    expect(changes(taller)).toEqual([["Bar", "changed"], ["Bar (1)", "changed"], ["Bar (2) → Lid", "changed"]]);
    expect(taller.bodies.map((b) => [b.matched_by, b.steps])).toEqual([["step", [bar]], ["step", [bar]], ["step", [bar, lid]]]);
    for (const [k, v] of volumes(taller).entries()) if (k % 2) expectClose(v, volumes(taller)[k - 1]! * 1.5);

    // What is done to the bar after the split is no reason for its pieces.
    const drilled = since(() => (run(ops, "solid.cylinder", { diameter: 2, height: 40, base: [25, 5, -1], operation: "cut", targets: ["Bar"] }), amend(bar, { height: 10 })));
    expect(drilled.bodies.find((b) => b.body === "Bar")!.steps).toHaveLength(2);
    expect(drilled.bodies.filter((b) => b.body !== "Bar").map((b) => b.steps)).toEqual([[bar], [bar]]);
    amend(bar, { height: 15 });

    // One cut less: a piece went, but the split is still there, so nothing is said about where it went.
    const fewer = since(() => amend(split, { trim_planes: [at(12)] }));
    expect(fewer.counts).toMatchObject({ added: 0, removed: 1, changed: 1, unchanged: 1 });
    expect(fewer.bodies[0]).toMatchObject({ change: "removed", removed_by: null, into: [] });

    // A piece joined back on is used up by that step.
    const join = since(() => run(ops, "solid.combine", { target: "Bar", tools: ["Lid"], operation: "join" }));
    expect(changes(join)).toEqual([["Lid", "removed"], ["Bar", "changed"]]);
    expect(join.bodies[0]).toMatchObject({ removed_by: { command: "solid.combine" }, into: ["Bar"] });
    expectClose(join.bodies[1]!.volume_b, 4500 - 15 * Math.PI, 1e-4);
  });

  it("tells a deleted body from a new one with its name", () => {
    const ops = cube("Body 1");
    const first = ops.getState().steps[0]!.stepId, before = ops.getState().revision;
    must(ops.retract(first, meta(ops, "not needed")));
    block(ops, "Body 1", [0, 0, 0], [10, 10, 30]);
    // The step of the first one is gone, so nothing says that the second is another body: its name pairs them.
    const r = read(ops, { a: { revision: before } });
    expect(changes(r)).toEqual([["Body 1", "changed"]]);
    expect(r.bodies[0]!.matched_by).toBe("name");
    expect(r.steps!.removed.map((s) => s.step)).toEqual([first]);
  });

  it("says a body moved when its component stands elsewhere", () => {
    const ops = new PilotCadOps(kernel, solver);
    run(ops, "component.create", { name: "Part" });
    block(ops, "Block", [0, 0, 0], [10, 10, 10]);
    const before = ops.getState().revision;
    run(ops, "occurrence.move", { occurrence: "Part:1", translate: [0, 0, 7], move_grounded: true });
    const r = read(ops, { a: { revision: before } }), [moved] = r.bodies;
    // A move changes the step that placed the component: that is why the body changed.
    expect(moved).toMatchObject({ body: "Block", change: "changed", moved: true, matched_by: "step", steps: [r.steps!.changed[0]!.step] });
    expectClose(moved!.deviation_mm, 7, 1e-4);
  });

  it("lists each place of a component by itself, with the step that placed it", () => {
    const ops = new PilotCadOps(kernel, solver);
    run(ops, "component.create", { name: "Part" });
    block(ops, "Block", [0, 0, 0], [10, 10, 10]);
    const before = ops.getState().revision;
    const copy = run(ops, "occurrence.copy", { occurrence: "Part:1", translate: [40, 0, 0] }).feature!;
    const forth = read(ops, { a: { revision: before }, evidence: true });
    expect(forth.counts).toMatchObject({ added: 1, removed: 0, changed: 0, unchanged: 1 });
    expect(forth.bodies[0]).toMatchObject({ change: "added", steps: [copy] });
    expect(forth.pieces).toHaveLength(1);
    // The second place, not the first: from x = 40 on.
    expectClose(Math.min(...forth.pieces![0]!.mesh.positions.filter((_, k) => k % 3 === 0)), 40, 1e-6);
    const back = read(ops, { a: {}, b: { revision: before } });
    expect(back.counts).toMatchObject({ added: 0, removed: 1, changed: 0, unchanged: 1 });
    expect(back.bodies[0]).toMatchObject({ change: "removed", steps: [copy], removed_by: null });
  });

  it("says that a body could not be compared, and compares the others", () => {
    const ops = boxes(["A", [0, 0, 0], [10, 10, 10]], ["B", [50, 0, 0], [10, 10, 10]]);
    const before = ops.getState().revision, [a, b] = ops.getState().steps.map((s) => s.stepId);
    must(ops.amend(a!, { height: 12 }, meta(ops, "taller")));
    must(ops.amend(b!, { height: 14 }, meta(ops, "taller")));
    // The kernel gives up on the first pair.
    const fails = vi.spyOn(Replayer.prototype, "compareBodies").mockImplementationOnce(() => {
      throw new KernelFailure("compare", "a shape it cannot sample", "give a larger `spacing`");
    });
    try {
      const r = read(ops, { a: { revision: before } });
      expect(r.counts).toEqual({ added: 0, removed: 0, changed: 1, not_compared: 1, unchanged: 0 });
      const [changed, failed] = [r.bodies.find((x) => x.change === "changed")!, r.bodies.find((x) => x.change === "not_compared")!];
      expect(failed).toMatchObject({ deviation_mm: null, steps: [failed.body === "A" ? a : b] });
      expectClose(changed.volume_b, changed.body === "A" ? 1200 : 1400);
      expect(r.warnings).toHaveLength(1);
      expect(r.warnings[0]).toContain(`body "${failed.body}" can't be compared: `);
      expect(r.verdict).not.toContain("no change");
    } finally {
      fails.mockRestore();
    }
  });

  it("compares a saved file with the design it was saved from, which it leaves as it was", () => {
    const ops = cube("Body 1");
    const asset = given(ops, file(ops));
    block(ops, "Body 2", [50, 0, 0], [2, 30, 1]);
    const state = JSON.stringify(ops.getState());
    const r = read(ops, { a: { file: asset } });
    expect(changes(r)).toEqual([["Body 2", "added"], ["Body 1", "unchanged"]]);
    expect(r.bodies[1]).toMatchObject({ matched_by: "step", deviation_mm: 0 });
    // A file holds its whole history: before its first step it is empty.
    expect(changes(read(ops, { a: { file: asset, revision: 0 }, b: { file: asset } }))).toEqual([["Body 1", "added"]]);
    expect(JSON.stringify(ops.getState())).toBe(state);
    // The file is no part of the design, and goes when it is let go.
    expect(ops.assetNames()).toEqual([]);
    expect(ops.dropAsset(asset, true)).toBe(true);
    refused(ops.read("inspect.compare_designs", { a: { file: asset } }), "BadParams");
  });

  it("lists a changed surface body once and draws surface bodies", () => {
    const ops = new PilotCadOps(kernel, solver);
    box(ops, { name: "Solid" });
    const sheet = run(ops, "surface.extrude", { sketch: ops.getState().steps[0]!.stepId, distance: 5, name: "Sheet" }).feature!;
    const before = ops.getState().revision;
    must(ops.amend(sheet, { distance: 9 }, meta(ops, "taller")));
    const r = read(ops, { a: { revision: before }, evidence: true });
    expect(changes(r)).toEqual([["Sheet", "changed"], ["Solid", "unchanged"]]);
    expect(r.a.bodies).toBe(2);
    // The walls grew by 4 mm: only the taller design has that surface.
    expect(r.pieces!.map((p) => [p.side, p.body, p.change])).toEqual([["b", "Sheet", "changed"]]);
    // No advice to give a param this command does not take.
    expect(r.warnings.join()).not.toContain("max_points");
    const whole = read(ops, { a: { revision: 0 }, evidence: true });
    expect(whole.pieces!.map((p) => [p.side, p.body, p.change]).sort()).toEqual([["b", "Sheet", "added"], ["b", "Solid", "added"]]);
    expect(whole.warnings).toEqual([]);
  });

  it("warns about a step that does not rebuild, and refuses a revision there is none of", () => {
    const ops = new PilotCadOps(kernel, solver);
    const plate = box(ops, { name: "Plate" });
    const before = ops.getState().revision;
    must(ops.retract(plate.rect.feature!, meta(ops, "the outline goes")));
    const r = read(ops, { a: { revision: before } });
    expect(changes(r)).toEqual([["Plate", "removed"]]);
    expect(r.warnings).toEqual([expect.stringMatching(/^version B: features that don't rebuild here, so their bodies are left out: /)]);
    // A new body like the one that does not build is not taken for it.
    block(ops, "Other", [0, 0, 0], [40, 30, 20]);
    expect(changes(read(ops, { a: { revision: before } }))).toEqual([["Other", "added"], ["Plate", "removed"]]);
    for (const revision of [-1, 999]) expect(refused(ops.read("inspect.compare_designs", { a: { revision } }), "BadParams").context["pointer"]).toBe("/a/revision");
  });
});

describe("nuocad-mcp", () => {
  it("reads design files by their paths below its folder, and keeps none of them", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nuocad-compare-"));
    try {
      fs.writeFileSync(path.join(dir, "old.nuocad"), file(cube("Bracket")));
      fs.writeFileSync(path.join(dir, "new.nuocad"), file(boxes(["Bracket", [0, 0, 0], [10, 10, 12]], ["Pin", [50, 0, 0], [2, 2, 9]])));
      // A design is no picture for a canvas, and does not stay in the design that refused it.
      const images = nuocadTools({ images: nodeImageReader({ root: dir }) });
      const canvas = (await callTool(images, "execute", { id: "canvas.insert", params: { path: "old.nuocad" }, intent: "a picture", expected_revision: 0 }, toolContext(await loadCadRuntime()))).structured as { error: { what: string } };
      expect(canvas.error.what).toContain("a PNG or JPEG image");
      fs.writeFileSync(path.join(dir, "note.obj"), "v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n");
      const ctx = toolContext(await loadCadRuntime());
      const drops: string[] = [], request = ctx.request.bind(ctx);
      const watched = Object.assign(Object.create(ctx) as typeof ctx, { request: (r: Parameters<typeof request>[0]) => (r.kind === "asset.drop" && drops.push(r.name), request(r)) });
      const ask = async (params: Record<string, unknown>, tools = nuocadTools({ designFiles: nodeDesignReader({ root: dir }) })) => (await callTool(tools, "read", { id: "inspect.compare_designs", params }, watched)).structured as { value: CompareDesignsResult; error: { what: string; context: { pointer: string } } };
      const r = await ask({ a: { file: "old.nuocad" }, b: { file: "new.nuocad" } });
      expect(changes(r.value)).toEqual([["Pin", "added"], ["Bracket", "changed"]]);
      expect(r.value.verdict).toBe("1 added, 1 changed; 0 unchanged (tolerance 0.0100 mm)");
      expect(drops).toHaveLength(2);
      for (const name of drops) expect(await ctx.request({ kind: "asset", name })).toMatchObject({ ok: false });
      // Against the open design, which is empty.
      expect(changes((await ask({ a: { file: "old.nuocad" } })).value)).toEqual([["Bracket", "removed"]]);
      // Outside the folder, no design, or a server that reads no files: refused at the side it names.
      for (const [name, pointer] of [["../old.nuocad", "a"], ["missing.nuocad", "a"], ["note.obj", "b"]] as const) {
        expect((await ask({ a: {}, b: {}, [pointer]: { file: name } })).error.context.pointer).toBe(`/params/${pointer}/file`);
      }
      expect((await ask({ a: { file: "old.nuocad" } }, nuocadTools())).error.what).toContain("`revision`");
      // The second file is refused: the first, read already, goes again.
      drops.length = 0;
      expect((await ask({ a: { file: "old.nuocad" }, b: { file: "missing.nuocad" } })).error.context.pointer).toBe("/params/b/file");
      expect(drops).toHaveLength(1);
      expect(await ctx.request({ kind: "asset", name: drops[0]! })).toMatchObject({ ok: false });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
