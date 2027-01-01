import { beforeEach, describe, expect, it } from "vitest";
import { DesignOps, type OpResult } from "../src/ops/cadops.js";
import type { ErrorCode } from "../src/ops/errors.js";
import { expectClose, kernel, meta, must, refused, reopened, solver } from "./support.js";

// solid.boundary_fill (src/ops/boundaryFill.ts) and solid.solid_sweep (src/ops/solidSweep.ts). Expected values are worked
// out by hand, or are those of upstream's own tests (crates/engine/src/cmd/features_more_tests.rs and
// crates/engine/tests/unit/cmd/solid_sweep_tests.rs at ca999a7d371d).

const pi = Math.PI;
let ops: DesignOps;
type Ran = OpResult & { feature: string };
const run = (id: string, params: Record<string, unknown>): Ran => must(ops.execute(id, params, meta(ops, id))) as Ran;
const no = (id: string, params: Record<string, unknown>, code: ErrorCode = "BadParams") => refused(ops.execute(id, params, meta(ops, id)), code);
const amend = (step: string, set: Record<string, unknown>) => must(ops.amend(step, set, meta(ops, "amend")));
interface Measures { volume_mm3: number | null; center_of_mass: number[]; bbox: { min: number[]; max: number[] } }
const measure = (body: string, of = ops) => (must(of.read("inspect.measure", { body })) as unknown as { bodies: { measures: Measures }[] }).bodies[0]!.measures;
const volume = (body: string, of = ops) => measure(body, of).volume_mm3;
const roles = (r: OpResult) => (r as unknown as { faces: { role: string }[] }).faces.map((f) => f.role).sort();
const names = (of = ops) => of.getState().bodies.map((b) => b.name).sort();
const status = (step: string, of = ops) => of.getState().steps.find((x) => x.stepId === step)!.status;
const box = (name: string, corner: number[], [length, width, height]: number[], more: Record<string, unknown> = {}) => run("solid.box", { corner, length, width, height, name, ...more }).feature;
const post = (name: string, base: number[], radius: number, height: number, more: Record<string, unknown> = {}) => run("solid.cylinder", { base, radius, height, name, ...more }).feature;
const ball = (name: string, center: number[], radius: number) => run("solid.sphere", { center, diameter: 2 * radius, name }).feature;

beforeEach(() => {
  ops = new DesignOps(kernel, solver);
});

describe("solid.boundary_fill", () => {
  const two = () => {
    box("B", [0, 0, 0], [40, 30, 20]);
    return box("T", [30, 0, 0], [20, 30, 20]);
  };
  const CELLS = [[10, 5, 5], [35, 5, 5], [45, 5, 5]];

  it("fills one body's inside, and takes the tool away when asked (upstream's post)", () => {
    post("Post", [0, 0, 0], 5, 10);
    const r = run("solid.boundary_fill", { tools: ["Post"], cells: [[0, 0, 5]], remove_tools: true, name: "Fill" });
    expectClose(volume("Fill"), 250 * pi);
    expect(names()).toEqual(["Fill"]);
    expect(roles(r)).toHaveLength(3);
    must(ops.undo(meta(ops, "undo")));
    expect(names()).toEqual(["Post"]);
  });

  it("makes one body for each cell of two that overlap, named in their order, and follows amends, renames and a reopening", () => {
    two();
    const s = run("solid.boundary_fill", { tools: ["B", "T"], cells: CELLS, body_names: ["Left", "Both", "Right"] }).feature;
    expect(names()).toEqual(["B", "Both", "Left", "Right", "T"]);
    expect([volume("Left"), volume("Both"), volume("Right")].map((v) => Math.round(v! * 1e4) / 1e4)).toEqual([18000, 6000, 6000]);
    amend(s, { cells: CELLS.slice(0, 2), body_names: ["Left", "Both"] });
    expect(names()).toEqual(["B", "Both", "Left", "T"]);
    amend(s, { body_names: ["Left", "Core"] });
    expectClose(volume("Core"), 6000);
    const again = reopened(ops);
    expect(names(again)).toEqual(["B", "Core", "Left", "T"]);
    expectClose(volume("Core", again), 6000);
  });

  it("follows its tools, and fails by name when a cell's point comes to lie outside them", () => {
    const t = two();
    const s = run("solid.boundary_fill", { tools: ["B", "T"], cells: [[35, 5, 5]], name: "Both" }).feature;
    amend(t, { corner: [20, 0, 0] });
    expectClose(volume("Both"), 12000);
    amend(t, { name: "Tool" });
    expectClose(volume("Both"), 12000);
    amend(t, { corner: [60, 0, 0] });
    // The point lies in the other tool alone now: the cell is that tool, whole.
    expectClose(volume("Both"), 24000);
    amend(ops.getState().steps[0]!.stepId, { corner: [-50, 0, 0] });
    expect(status(s)).toBe("failed");
  });

  it("gives the faces of a cell to the steps after it", () => {
    two();
    const fill = run("solid.boundary_fill", { tools: ["B", "T"], cells: [[35, 5, 5]], name: "Both" });
    const top = roles(fill).find((r) => r.endsWith("+z"))!;
    expect(top).toContain("cell1:");
    run("solid.offset_face", { faces: [{ step: fill.feature, role: top }], distance: 2 });
    expectClose(volume("Both"), 10 * 30 * 22);
  });

  it("is bounded by planes too, also where there is no material", () => {
    two();
    run("solid.boundary_fill", { tools: ["B", "T"], planes: [{ origin: [0, 0, 10], normal: [0, 0, 1] }], cells: [[35, 5, 5]], name: "Low" });
    expectClose(volume("Low"), 3000);
    // The bore of a tube, which two planes close.
    post("Tube", [200, 0, 0], 10, 50);
    post("Bore", [200, 0, 0], 6, 50, { operation: "cut", targets: ["Tube"], name: undefined });
    const s = run("solid.boundary_fill", { tools: ["Tube"], planes: [{ origin: [0, 0, 10], normal: [0, 0, 1] }, { origin: [0, 0, 30], normal: [0, 0, 1] }], cells: [[200, 0, 20]], name: "Water" }).feature;
    expectClose(volume("Water"), 36 * pi * 20);
    amend(s, { planes: ["XY", { origin: [0, 0, 30], normal: [0, 0, 1] }] });
    expectClose(volume("Water"), 36 * pi * 30);
    no("solid.boundary_fill", { tools: ["Tube"], planes: ["XY"], cells: [[200, 0, 20]] });
  });

  it("joins, cuts and intersects with its cells, whichever tool comes first (upstream)", () => {
    for (const tools of [["B", "T"], ["T", "B"]]) {
      ops = new DesignOps(kernel, solver);
      two();
      box("Block", [0, 0, 0], [200, 30, 20]);
      const s = run("solid.boundary_fill", { tools, cells: [[35, 5, 5]], operation: "cut", targets: ["Block"] }).feature;
      expectClose(volume("Block"), 114000);
      expect(names()).toEqual(["B", "Block", "T"]);
      amend(s, { operation: "intersect" });
      expectClose(volume("Block"), 6000);
      amend(s, { operation: "join" });
      expectClose(volume("Block"), 120000);
      expectClose(volume("Block", reopened(ops)), 120000);
    }
  });

  it("cuts every body of the component where no target is named, but not the tools it removes", () => {
    two();
    box("Block", [0, 0, 0], [200, 30, 20]);
    run("solid.boundary_fill", { tools: ["B", "T"], cells: [[35, 5, 5]], operation: "cut", remove_tools: true });
    expect(names()).toEqual(["Block"]);
    expectClose(volume("Block"), 114000);
  });

  it("refuses a point on a wall, outside, or in a cell another names, and changes nothing", () => {
    post("Post", [0, 0, 0], 5, 10);
    const before = ops.getState().revision;
    expect(no("solid.boundary_fill", { tools: ["Post"], cells: [[3, 4, 5]] }).what).toMatch(/away from tool boundaries/);
    expect(no("solid.boundary_fill", { tools: ["Post"], cells: [[30, 4, 5]] }).what).toMatch(/outside every tool/);
    no("solid.boundary_fill", { tools: ["Post"], cells: [[0, 0, 5], [1, 0, 5]] });
    no("solid.boundary_fill", { tools: ["Nobody"], cells: [[0, 0, 5]] });
    no("solid.boundary_fill", { tools: ["Post"], cells: [] });
    no("solid.boundary_fill", { tools: ["Post"], cells: [[0, 0, 5]], targets: ["Post"] });
    no("solid.boundary_fill", { tools: ["Post"], cells: [[0, 0, 5]], body_names: ["One", "Two"] });
    expect(ops.getState().revision).toEqual(before);
    expect(names()).toEqual(["Post"]);
  });
});

describe("solid.solid_sweep", () => {
  const sketch = (z: number, curves: readonly (readonly [string, Record<string, unknown>])[], name = "Way") => {
    const plane = z ? run("construct.plane.offset", { base: "XY", offset: z }).feature : "XY";
    run("sketch.create", { plane, name });
    const made = curves.flatMap(([id, p]) => (run(id, p) as unknown as { created: { curves: string[] } }).created.curves);
    run("sketch.finish", {});
    return made;
  };

  it("slides a cutter through a plate: a slot with round ends, and the cutter stays (upstream)", () => {
    box("Plate", [0, 0, 0], [60, 40, 10]);
    post("Mill", [15, 20, 4], 3, 20);
    const s = run("solid.solid_sweep", { tool: "Mill", motion: "slide", direction: [2, 0, 0], distance: 30, operation: "cut", targets: ["Plate"] }).feature;
    const slot = (long: number) => 24000 - 6 * (6 * long + 9 * pi);
    expectClose(volume("Plate"), slot(30));
    expectClose(volume("Mill"), 180 * pi);
    amend(s, { distance: -10 });
    expectClose(volume("Plate"), slot(10));
    expect(measure("Plate").center_of_mass[0]).toBeGreaterThan(30);
    expectClose(volume("Plate", reopened(ops)), slot(10));
  });

  it("carries a ball along a line, an arc and a line: a groove (upstream)", () => {
    box("Plate", [0, 0, 0], [60, 40, 10]);
    ball("Ball", [10, 10, 10], 2);
    const path = sketch(10, [["sketch.line", { points: [[10, 10], [30, 10]] }], ["sketch.arc.center_point", { center: [30, 20], start: [30, 10], end: [40, 20] }], ["sketch.line", { points: [[40, 20], [40, 30]] }]]);
    const s = run("solid.solid_sweep", { tool: "Ball", path_sketch: "Way", path, operation: "cut", targets: ["Plate"] }).feature;
    expectClose(volume("Plate"), 24000 - 0.5 * (4 * pi * (30 + 5 * pi) + (32 * pi) / 3), 1e-3);
    amend(s, { path: path.slice(0, 1) });
    expectClose(volume("Plate"), 24000 - 0.5 * (4 * pi * 20 + (32 * pi) / 3), 1e-3);
  });

  it("carries a ball across its own way, round a corner and round a bend tighter than itself", () => {
    ball("Ball", [10, 10, 0], 1);
    const cross = sketch(0, [["sketch.line", { points: [[10, 10], [30, 10]] }], ["sketch.arc.center_point", { center: [30, 15], start: [30, 10], end: [25, 15] }], ["sketch.line", { points: [[25, 15], [25, 2]] }]]);
    run("solid.solid_sweep", { tool: "Ball", path_sketch: "Way", path: cross, name: "Cross" });
    expectClose(volume("Cross"), pi * (33 + 7.5 * pi) + (4 * pi) / 3 - 16 / 3, 1e-3);
    // Two round bars that meet at a corner share what each has in the other, 4/3, and a quarter ball closes it outside.
    const corner = sketch(0, [["sketch.line", { points: [[10, 10], [19, 10]] }], ["sketch.line", { points: [[19, 10], [19, 19]] }]], "Corner");
    run("solid.solid_sweep", { tool: "Ball", path_sketch: "Corner", path: corner, name: "Bent" });
    expectClose(volume("Bent"), 18 * pi - 4 / 3 + (5 * pi) / 3, 1e-3);
    // Integrated over the distance from the path: 36.947.
    const tight = sketch(0, [["sketch.arc.center_point", { center: [10.5, 10], start: [10, 10], end: [11, 10] }], ["sketch.line", { points: [[11, 10], [11, 19]] }]], "Tight");
    run("solid.solid_sweep", { tool: "Ball", path_sketch: "Tight", path: tight, name: "Hook" });
    expectClose(volume("Hook"), 36.947, 2e-3);
  });

  it("carries a cutter with a rounded rim along a line and an arc", () => {
    const c = post("Mill", [0, 0, 0], 3, 6);
    run("solid.fillet", { type: "constant", edges: [{ step: c, role: "bottom|side" }], radius: 1 });
    const path = sketch(0, [["sketch.line", { points: [[0, 0], [9, 0]] }], ["sketch.arc.center_point", { center: [9, 12], start: [9, 0], end: [21, 12] }]]);
    const r = run("solid.solid_sweep", { tool: "Mill", path_sketch: "Way", path, name: "Way out" });
    const corner = 2.5 - (pi / 4) * (2 + 4 / (3 * pi));
    expectClose(volume("Way out"), 54 * pi - 2 * pi * corner + (9 + 6 * pi) * (36 - 2 * (1 - pi / 4)), 1e-3);
    // The faces along a path of several curves are named by the curve.
    expect(roles(r).some((x) => x.includes(`${path[1]}.swept:`))).toBe(true);
  });

  it("turns a ball all the way round, and a post either way (upstream)", () => {
    ball("Ball", [20, 0, 0], 5);
    run("solid.solid_sweep", { tool: "Ball", motion: "turn", angle: 360, name: "Ring" });
    expectClose(volume("Ring"), 2 * pi * pi * 20 * 25, 1e-3);
    post("Post", [10, 0, 0], 2, 5);
    for (const [angle, way] of [[90, 1], [-90, -1]] as const) {
      const name = `Turn ${way}`;
      run("solid.solid_sweep", { tool: "Post", motion: "turn", angle, name });
      expectClose(volume(name), 120 * pi, 1e-3);
      const [x, y] = measure(name).center_of_mass;
      expectClose(y!, way * x!, 1e-5);
    }
  });

  it("screws a ball and a bar about an axis", () => {
    ball("Ball", [5, 0, 0], 1);
    run("solid.solid_sweep", { tool: "Ball", motion: "screw", angle: 180, pitch: 4, name: "Worm" });
    expectClose(volume("Worm"), (pi * Math.hypot(2 * pi * 5, 4)) / 2 + (4 * pi) / 3, 1e-3);
    box("Bar", [4, -0.5, 0], [2, 1, 1]);
    run("solid.solid_sweep", { tool: "Bar", motion: "screw", angle: 30, pitch: 4, name: "Thread" });
    // Integrated over the heights each place of the plan passes through.
    expectClose(volume("Thread"), 7.985493, 1e-4);
  }, 60_000);

  it("keeps its tool through a rename, and takes parameters", () => {
    must(ops.execute("parameters.add", { name: "way", expression: "12 mm" }, meta(ops, "way")));
    const b = box("Tool", [0, 0, 0], [2, 3, 4]);
    run("solid.solid_sweep", { tool: "Tool", motion: "slide", direction: [1, 0, 0], distance: "way / 2", name: "Swept" });
    expectClose(volume("Swept"), 8 * 12);
    amend(b, { name: "Cutter" });
    must(ops.execute("parameters.change", { name: "way", expression: "20 mm" }, meta(ops, "way")));
    expectClose(volume("Swept"), 12 * 12);
    expectClose(volume("Swept", reopened(ops)), 12 * 12);
  });

  it("leaves the tool whole when a cut names no target", () => {
    box("Plate", [0, 0, 0], [60, 40, 10]);
    post("Mill", [15, 20, 4], 3, 20);
    run("solid.solid_sweep", { tool: "Mill", motion: "slide", direction: [1, 0, 0], distance: 30, operation: "cut" });
    expectClose(volume("Mill"), 180 * pi);
    expectClose(volume("Plate"), 24000 - 6 * (180 + 9 * pi));
  });

  it("refuses a motion that says too little or too much, and a ring carried across its axis", () => {
    box("Plate", [0, 0, 0], [60, 40, 10]);
    post("Mill", [15, 20, 4], 3, 20);
    const before = ops.getState().revision;
    no("solid.solid_sweep", { tool: "Nobody", motion: "slide", direction: [1, 0, 0], distance: 3 });
    no("solid.solid_sweep", { tool: "Mill", motion: "slide", direction: [1, 0, 0] });
    no("solid.solid_sweep", { tool: "Mill", motion: "slide", direction: [0, 0, 0], distance: 3 });
    no("solid.solid_sweep", { tool: "Mill", motion: "turn", angle: 361 });
    no("solid.solid_sweep", { tool: "Mill", motion: "turn", angle: 30, distance: 2 });
    no("solid.solid_sweep", { tool: "Mill", motion: "slide", direction: [1, 0, 0], distance: 30, operation: "cut", targets: ["Mill"] });
    no("solid.solid_sweep", { tool: "Mill" });
    expect(ops.getState().revision).toEqual(before);
    run("solid.torus", { major: 6, minor: 2, center: [0, 0, 50], name: "Ring" });
    no("solid.solid_sweep", { tool: "Ring", motion: "slide", direction: [1, 0, 0], distance: 30 });
  });
});
