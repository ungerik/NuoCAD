import { beforeEach, describe, expect, it } from "vitest";
import { DesignOps, type OpResult } from "../src/ops/cadops.js";
import type { ErrorCode } from "../src/ops/errors.js";
import { expectClose, kernel, meta, must, refused, reopened, solver } from "./support.js";

// solid.pattern.path (src/ops/pathPattern.ts) against the values of upstream's own tests
// (crates/engine/src/cmd/patterns_tests.rs at ca999a7d371d).

const pi = Math.PI, PATH = "solid.pattern.path";
type Ran = OpResult & { feature: string };
type Vec = [number, number, number];
let ops: DesignOps;
const run = (id: string, params: Record<string, unknown>): Ran => must(ops.execute(id, params, meta(ops, id))) as Ran;
const no = (params: Record<string, unknown>, code: ErrorCode = "BadParams") => refused(ops.execute(PATH, params, meta(ops, "refused")), code);
const amend = (step: string, set: Record<string, unknown>) => must(ops.amend(step, set, meta(ops, "amend")));
interface Measures { volume_mm3: number; center_of_mass: Vec; bbox: { min: Vec; max: Vec } }
const measure = (body: string, of = ops) => (must(of.read("inspect.measure", { body })) as unknown as { bodies: { measures: Measures }[] }).bodies[0]!.measures;
const names = (of = ops) => of.getState().bodies.map((b) => b.name);
const centres = (but: string, of = ops) => names(of).filter((n) => n !== but).map((n) => measure(n, of).center_of_mass);
const near = (got: readonly (readonly number[])[], want: readonly (readonly number[])[], tol = 1e-5) => {
  expect(got).toHaveLength(want.length);
  got.forEach((g, i) => expectClose(g, want[i]!, tol));
};
const onCircle = (r: number, deg: number): Vec => [r * Math.cos((deg * pi) / 180), r * Math.sin((deg * pi) / 180), 0];
const draw = (name: string, curves: readonly (readonly [string, Record<string, unknown>])[]): string[] => {
  run("sketch.create", { plane: "XY", name });
  const made = curves.flatMap(([id, p]) => (run(id, p) as unknown as { created: { curves: string[] } }).created.curves);
  run("sketch.finish", {});
  return made;
};
const line = (a: number[], b: number[]) => ["sketch.line", { points: [a, b] }] as const;
const halfCircle = () => draw("Arc", [["sketch.arc.center_point", { center: [0, 0], start: [20, 0], end: [-20, 0] }]]);
/** A ball on the half circle of radius 20 at 45°, 5π mm along it. */
const ballOnArc = () => {
  run("solid.sphere", { diameter: 2, center: onCircle(20, 45), name: "Ball" });
  return halfCircle();
};
const along = (path: string[], more: Record<string, unknown>) => run(PATH, { bodies: ["Ball"], path_sketch: "Arc", path, count: 3, ...more }).feature;

beforeEach(() => {
  ops = new DesignOps(kernel, solver);
});

describe("solid.pattern.path of bodies", () => {
  it("measures its copies from where the original sits, or from the start it is given (upstream)", () => {
    const path = ballOnArc(), want = [onCircle(20, 90), onCircle(20, 135)];
    const s = along(path, { spacing: "5 mm * pi" });
    near(centres("Ball"), want);
    for (const more of [{ start: 5 * pi }, { start: null, start_fraction: 0.25 }, { start_fraction: null, spacing: null, distance: 10 * pi }]) {
      amend(s, more);
      near(centres("Ball"), want);
    }
    near(centres("Ball", reopened(ops)), want);
    // Read as standing at 90°, the ball's copy moves as the path does from there to 135°.
    amend(s, { distance: null, spacing: 5 * pi, count: 2, start: 10 * pi });
    const [a, b, c] = [onCircle(20, 135), onCircle(20, 90), onCircle(20, 45)];
    near(centres("Ball"), [[c[0] + a[0] - b[0], c[1] + a[1] - b[1], 0]]);
    // Backwards from a place on it.
    amend(s, { spacing: -5 * pi });
    near(centres("Ball"), [[2 * c[0] - b[0], 2 * c[1] - b[1], 0]]);
  });

  it("runs from the other end with flip, and spreads over what is left of the path", () => {
    const path = ballOnArc();
    const s = along(path, { spacing: 5 * pi, count: 2, start_fraction: 0.75, flip: true });
    near(centres("Ball"), [onCircle(20, 0)]);
    // 45° to 180° in three steps of 45°.
    amend(s, { flip: null, start_fraction: null, spacing: null, even_spacing: true, count: 4 });
    near(centres("Ball"), [90, 135, 180].map((d) => onCircle(20, d)));
    amend(s, { skip: [3] });
    near(centres("Ball"), [90, 180].map((d) => onCircle(20, d)));
  });

  it("turns the copies with the path, or leaves them as they are (upstream)", () => {
    run("solid.box", { corner: [19, -2, 0], length: 2, width: 4, height: 2, name: "Tab" });
    const path = draw("Arc", [["sketch.arc.center_point", { center: [0, 0], start: [20, 0], end: [0, 20] }]]);
    const s = run(PATH, { bodies: ["Tab"], path_sketch: "Arc", path, count: 2, distance: "pi * 10 mm", orientation: "path" }).feature;
    const copy = names().find((n) => n !== "Tab")!;
    const wide = () => measure(copy).bbox.max[0] - measure(copy).bbox.min[0];
    expectClose(wide(), 4, 1e-5);
    expectClose(measure(copy).center_of_mass, [0, 20, 1], 1e-5);
    amend(s, { orientation: "identical" });
    expectClose(wide(), 2, 1e-5);
    expectClose(measure(copy).center_of_mass, [0, 20, 1], 1e-5);
  });

  it("goes round a closed path, and straight on past an open one (upstream's bar on a square)", () => {
    run("solid.box", { corner: [37, -1, 0], length: 6, width: 2, height: 2, name: "Bar" });
    const loop = draw("Loop", [line([0, 0], [90, 0]), line([90, 0], [90, 90]), line([90, 90], [0, 90]), line([0, 90], [0, 0])]);
    const s = run(PATH, { bodies: ["Bar"], path_sketch: "Loop", path: loop, count: 5, spacing: 100, orientation: "path", body_names: ["B2", "B3", "B4", "B5"] }).feature;
    const stands = (name: string, at: Vec, axis: 0 | 1) => {
      const { bbox: { min, max } } = measure(name);
      expectClose(min.map((x, i) => (x + max[i]!) / 2), at, 1e-5);
      expectClose(max[axis] - min[axis], 6, 1e-5);
    };
    stands("B2", [90, 50, 1], 1);
    stands("B3", [30, 90, 1], 0);
    stands("B4", [0, 20, 1], 1);
    stands("B5", [80, 0, 1], 0);
    amend(s, { skip: [3] });
    expect(names().sort()).toEqual(["B2", "B4", "B5", "Bar"]);
    amend(s, { skip: null });
    expect(names().sort()).toEqual(["B2", "B3", "B4", "B5", "Bar"]);
    must(ops.retract(s, meta(ops, "the open one")));
    const ell = draw("Ell", [line([0, 0], [100, 0]), line([100, 0], [100, 50])]);
    run(PATH, { bodies: ["Bar"], path_sketch: "Ell", path: ell, count: 4, spacing: 50, orientation: "path", body_names: ["C2", "C3", "C4"] });
    stands("C2", [90, 0, 1], 0);
    stands("C3", [100, 40, 1], 1);
    stands("C4", [100, 90, 1], 1);
  });

  it("spaces by a straight line, as a chain's links sit on their pins (upstream)", () => {
    const path = ballOnArc(), turn = (2 * Math.asin(10 / 40) * 180) / pi;
    const s = along(path, { spacing: 10, start: "5 mm * pi", spacing_measured: "straight" });
    near(centres("Ball"), [onCircle(20, 45 + turn), onCircle(20, 45 + 2 * turn)]);
    amend(s, { orientation: "path" });
    near(centres("Ball"), [onCircle(20, 45 + turn), onCircle(20, 45 + 2 * turn)]);
    // Six steps of 10 along the arc end at 62.5 mm of its 62.832; six straight ones take 60.643 mm and end past it.
    amend(s, { start: 2.5, count: 7, spacing_measured: "along_path", orientation: null });
    const past = no({ bodies: ["Ball"], path_sketch: "Arc", path, count: 7, spacing: 10, start: 2.5, spacing_measured: "straight" });
    expect(JSON.stringify(past)).toContain("past the end of the path (62.832 mm long)");
  });

  it("follows a path in space and turns in its plane (upstream)", () => {
    run("solid.sphere", { diameter: 2, center: [0, 0, 5], name: "Ball" });
    run("sketch.create3d", { name: "Bend" });
    const path = (run("sketch.line3d", { points: [[0, 0, 0], [10, 0, 0], [10, 0, 10]] }) as unknown as { created: { wires: string[] } }).created.wires;
    run("sketch.finish", {});
    const s = run(PATH, { bodies: ["Ball"], path_sketch: "Bend", path, count: 2, spacing: 15, orientation: "path" }).feature;
    near(centres("Ball"), [[5, 0, 5]]);
    amend(s, { spacing: 12, spacing_measured: "straight" });
    const z = Math.sqrt(44), turn = pi / 2 - Math.atan2(z, 10);
    near(centres("Ball"), [[10 - 5 * Math.sin(turn), 0, z + 5 * Math.cos(turn)]]);
  });

  it("measures a free-form curve along itself", () => {
    run("solid.sphere", { diameter: 2, center: [0, 0, 0], name: "Ball" });
    const path = draw("Free", [["sketch.spline.fit_point", { points: [[0, 0], [10, 8], [20, 0], [30, 5]] }]]);
    const s = run(PATH, { bodies: ["Ball"], path_sketch: "Free", path, count: 2, even_spacing: true }).feature;
    near(centres("Ball"), [[30, 5, 0]]);
    // Halfway and halfway again: both halves are as long as each other, seen from either end.
    amend(s, { count: 3, skip: [3] });
    const half = centres("Ball")[0]!;
    must(ops.retract(s, meta(ops, "from the other end")));
    run("solid.sphere", { diameter: 2, center: [30, 5, 0], name: "Other" });
    run(PATH, { bodies: ["Other"], path_sketch: "Free", path, count: 3, skip: [3], even_spacing: true, flip: true, body_names: ["Mid"] });
    near([measure("Mid").center_of_mass], [half], 1e-6);
  });

  it("runs along a body's edges, and follows them as the body changes", () => {
    const plate = run("solid.box", { corner: [0, 0, 0], length: 60, width: 30, height: 5, name: "Plate" }).feature;
    run("solid.sphere", { diameter: 2, center: [0, 0, 5], name: "Ball" });
    const edges = [{ step: plate, role: "+z|-y" }, { step: plate, role: "+x|+z" }];
    const s = run(PATH, { bodies: ["Ball"], path_edges: edges, count: 4, spacing: 30 }).feature;
    const copies = (of = ops) => names(of).filter((n) => n !== "Ball" && n !== "Plate").map((n) => measure(n, of).center_of_mass);
    near(copies(), [[30, 0, 5], [60, 0, 5], [60, 30, 5]]);
    amend(plate, { length: 40 });
    near(copies(), [[30, 0, 5], [40, 20, 5], [40, 50, 5]]);
    near(copies(reopened(ops)), [[30, 0, 5], [40, 20, 5], [40, 50, 5]]);
    // One edge alone runs from its lower end.
    amend(s, { path_edges: [edges[1]], start: 0, spacing: 10, count: 2 });
    near(copies(), [[0, 10, 5]]);
  });

  it("joins the copies, and leaves out one that comes back to the original (upstream's bosses on a plate)", () => {
    run("solid.box", { corner: [42, -3, 0], length: 6, width: 6, height: 4, name: "Boss" });
    run("solid.box", { corner: [-15, -15, -5], length: 120, width: 120, height: 5, name: "Plate" });
    const loop = draw("Loop", [line([0, 0], [90, 0]), line([90, 0], [90, 90]), line([90, 90], [0, 90]), line([0, 90], [0, 0])]);
    const s = run(PATH, { bodies: ["Boss"], path_sketch: "Loop", path: loop, count: 5, distance: 360, join: true });
    expect(s.warnings.join()).toContain("the last one would lie on the original; it was left out");
    expect(names()).toHaveLength(5);
    amend(s.feature, { distance: 324 });
    expect(names()).toHaveLength(6);
  });
});

describe("solid.pattern.path of features", () => {
  it("drills a hole again along a line, by spacing, by length and from the other end (upstream)", () => {
    run("solid.box", { corner: [0, 0, 0], length: 100, width: 50, height: 5, name: "Plate" });
    const hole = run("solid.hole", { position: [10, 10, 5], direction: [0, 0, -1], diameter: 6 }).feature;
    const path = draw("Path", [line([10, 10], [90, 10])]), one = 45 * pi, v = () => (25000 - measure("Plate").volume_mm3) / one;
    expectClose(v(), 1, 1e-6);
    const s = run(PATH, { features: [hole], path_sketch: "Path", path, count: 5, spacing: 20 }).feature;
    expectClose(v(), 5, 1e-6);
    amend(s, { count: 3 });
    expectClose(v(), 3, 1e-6);
    // The sixth runs off the plate, past the path's end.
    amend(s, { count: 6 });
    expectClose(v(), 5, 1e-6);
    amend(s, { count: 3, spacing: null, distance: 80 });
    expectClose(v(), 3, 1e-6);
    amend(s, { count: 2, distance: null, spacing: 30, flip: true });
    expectClose(v(), 1, 1e-6);
    expectClose((25000 - measure("Plate", reopened(ops)).volume_mm3) / one, 1, 1e-6);
  });
});

describe("solid.pattern.path, what it refuses", () => {
  it("names what does not fit, and changes nothing", () => {
    const path = ballOnArc(), base = { bodies: ["Ball"], path_sketch: "Arc", path, count: 3, spacing: 5 * pi };
    const before = ops.getState().revision, said = (more: Record<string, unknown>) => {
      const p = Object.fromEntries(Object.entries({ ...base, ...more }).filter(([, v]) => v !== null));
      return JSON.stringify(no(p));
    };
    expect(said({ start: 21 * pi })).toContain("on the path");
    expect(said({ start: -1 })).toContain("on the path");
    expect(said({ start_fraction: 1.5 })).toContain("from 0 to 1");
    expect(said({ start: 15 * pi })).toContain("past the end of the path");
    expect(said({ start: 5 * pi, spacing: -5 * pi })).toContain("past the start of the path");
    expect(said({ start: 5, start_fraction: 0.5 })).toContain("not both");
    expect(said({ spacing: null })).toContain("even_spacing");
    expect(said({ even_spacing: true })).toContain("replaces spacing");
    expect(said({ spacing: null, even_spacing: true, spacing_measured: "straight" })).toContain("even spacing measures along the path");
    expect(said({ spacing: null, even_spacing: true, start_fraction: 1 })).toContain("no path remains after the start point");
    expect(said({ spacing: -10, start: 15 * pi, spacing_measured: "straight" })).toContain("flip");
    expect(said({ spacing: 0 })).toContain("not zero");
    expect(said({ path: ["nothing"] })).toContain("unknown path curve");
    expect(said({ path: null, path_sketch: null })).toContain("path_edges");
    no({ ...base, path_sketch: "Nowhere" }, "UnresolvedReference");
    expect(said({ orientation: "round" })).toContain("identical or path");
    expect(said({ faces: [] })).toContain("features or bodies");
    expect(ops.getState().revision).toEqual(before);
  });
});
