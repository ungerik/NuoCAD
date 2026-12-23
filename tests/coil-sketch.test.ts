// solid.coil of a sketch's profile (upstream crates/engine/src/cmd/features_more_tests.rs and crates/doc/src/tests.rs
// a_coil_follows_its_sketch at b01cd9515700fedc2f2bc2051b472dc93859d65e): the profile is wound from where it lies, so its
// volume is its area times the way its centroid runs round the axis (Pappus) for a plane that holds the axis.

import { describe, expect, it } from "vitest";
import { parseLog, serializeLog } from "../src/log/file.js";
import { loadableCommands, loadedParamsError, PilotCadOps } from "../src/ops/cadops.js";
import type { CoilParams } from "../src/ops/coil.js";
import { expectClose, kernel, meta, must, refused, solver } from "./support.js";

type P2 = [number, number];
const PI = Math.PI;
const coil = (ops: PilotCadOps, params: CoilParams) => ops.solid.coil(params, meta(ops, "a coil"));
const measured = (ops: PilotCadOps, body: string) => must(ops.inspect.measure({ body })).bodies[0]!.measures;
const volume = (ops: PilotCadOps, body = "Body1") => measured(ops, body).volume_mm3!;
const why = (r: { ok: boolean; error?: { what: string; recovery: string } }) => (r.ok ? "built" : JSON.stringify(r.error));

/** XZ `y` mm along Y: its x is X and its y is Z. */
const xz = (y: number) => ({ origin: [0, y, 0], x_dir: [1, 0, 0], y_dir: [0, 0, 1] });
/** YZ, through the Z axis: its x is Y and its y is Z. */
const YZ = { origin: [0, 0, 0], x_dir: [0, 1, 0], y_dir: [0, 0, 1] };

function rect(ops: PilotCadOps, plane: unknown, p0: P2, p1: P2): string {
  const sketch = must(ops.sketch.create({ plane }, meta(ops, "a sketch"))).feature!;
  must(ops.sketch.rectangleTwoPoint({ p0, p1 }, meta(ops, "a rectangle")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  return sketch;
}
function circles(ops: PilotCadOps, plane: unknown, ...list: [P2, number][]): string {
  const sketch = must(ops.sketch.create({ plane }, meta(ops, "a sketch"))).feature!;
  for (const [center, radius] of list) must(ops.sketch.circleCenter({ center, radius }, meta(ops, "a circle")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  return sketch;
}
function shaft(ops: PilotCadOps, r: number, h: number, name: string) {
  const sketch = circles(ops, "XY", [[0, 0], r]);
  must(ops.solid.extrude({ sketch, distance: h, name }, meta(ops, "a shaft")));
}

describe("solid.coil of a sketch's profile", () => {
  it("winds a profile beside the axis from where it lies: volume, box and a wall a curve and turn", () => {
    const ops = new PilotCadOps(kernel, solver);
    const sketch = rect(ops, YZ, [10, -0.5], [11, 0.5]);
    const r = must(coil(ops, { sketch, revolutions: 3, pitch: 8 }));
    const m = measured(ops, "Body1");
    expectClose(m.volume_mm3, 2 * PI * 3 * 10.5, 1e-6);
    expectClose([m.bbox.min[2], m.bbox.max[2]], [-0.5, 24.5], 1e-5);
    // Start, end, and the rectangle's four lines over three turns.
    const roles = r.faces!.map((f) => f.role);
    expect(roles).toHaveLength(14);
    for (const x of ["start", "end"]) expect(roles).toContain(x);
    expect(new Set(roles.filter((x) => x.startsWith("side:")).map((x) => x.split("#")[0]!)).size).toBe(4);
    expect(ops.getState().steps.at(-1)!.status).toBe("ok");
    // Recorded by its step id, and used up as an extrude's sketch is.
    expect(ops.foldedSteps().at(-1)!.params["sketch"]).toBe(sketch);
  });

  it("cuts a square groove in a shaft: one body, the groove's own volume gone", () => {
    const ops = new PilotCadOps(kernel, solver);
    shaft(ops, 20, 40, "Shaft");
    const sketch = rect(ops, YZ, [18, 1], [19, 2]);
    must(coil(ops, { sketch, revolutions: 3, pitch: 8, operation: "cut" }));
    expectClose(volume(ops, "Shaft"), PI * 400 * 40 - 2 * PI * 3 * 18.5, 1e-7);
    expect(ops.getState().bodies).toHaveLength(1);
  });

  it("joins a worm's trapezoid whose root lies on the shaft's surface, and leaves one body", () => {
    // BenchCAD's worm screw: a 7 mm shaft, the thread's profile standing on it.
    const ops = new PilotCadOps(kernel, solver);
    shaft(ops, 7, 53.7, "Worm");
    const plane = { origin: [0, 0, 11.6], x_dir: [1, 0, 0], y_dir: [0, 0, 1] };
    const sketch = must(ops.sketch.create({ plane }, meta(ops, "the thread's profile"))).feature!;
    must(ops.sketch.line({ points: [[7, -3.055], [12.5, -1.054], [12.5, 1.054], [7, 3.055]], closed: true }, meta(ops, "a trapezoid")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(coil(ops, { sketch, base: [0, 0, 11.6], pitch: 7.854, height: 30.5, operation: "join" }));
    // The trapezoid's area times its centroid's way round.
    const a = 6.11, b = 2.108, h = 5.5, area = ((a + b) / 2) * h, r = 7 + (h * (a + 2 * b)) / (3 * (a + b));
    expectClose(volume(ops, "Worm"), PI * 49 * 53.7 + area * 2 * PI * r * (30.5 / 7.854), 1e-5);
    expect(ops.getState().bodies).toHaveLength(1);
  });

  it("the hand mirrors it, and reversed winds it down with the hand kept", () => {
    const box = (over: Partial<CoilParams>) => {
      const ops = new PilotCadOps(kernel, solver);
      must(coil(ops, { sketch: rect(ops, YZ, [10, -0.5], [11, 0.5]), revolutions: 0.25, pitch: 8, ...over }));
      const { min, max } = measured(ops, "Body1").bbox;
      return [...min, ...max];
    };
    const [x0, y0, z0, x1, y1, z1] = box({}) as [number, number, number, number, number, number];
    // From +Y a right-handed quarter turn about Z runs to −X, and climbs a quarter of the pitch.
    expectClose([x0, z0, z1], [-11, -0.5, 2.5], 1e-5);
    expectClose(box({ clockwise: true }), [-x1, y0, z0, -x0, y1, z1], 1e-5);
    expectClose(box({ reversed: true }), [-x1, y0, -z1, -x0, y1, -z0], 1e-5);
  });

  it("takes a plane square to the axis: a twisted extrusion", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(coil(ops, { sketch: circles(ops, "XY", [[20, 0], 2]), revolutions: 3, pitch: 8 }));
    // Its area times the height it climbs.
    expectClose(volume(ops), 96 * PI, 1e-6);
  });

  it("takes a plane beside the axis while the profile stays on one side of the motion", () => {
    for (const [y, center, r, revolutions, pitch, expected] of [
      [0, [20, 0], 2, 3, 8, 480 * PI * PI],
      [5, [20, 0], 2, 3, 8, 480 * PI * PI],
      [3, [10, 0], 1, 5, 4, 100 * PI * PI],
    ] as const) {
      const ops = new PilotCadOps(kernel, solver);
      must(coil(ops, { sketch: circles(ops, xz(y), [[center[0], center[1]], r]), revolutions, pitch }));
      expectClose(volume(ops), expected, 1e-6);
    }
    const ops = new PilotCadOps(kernel, solver);
    expect(why(coil(ops, { sketch: circles(ops, xz(5), [[0, 0], 2]), revolutions: 3, pitch: 8 }))).toMatch(/folds over itself/);
  });

  it("winds about X, and a plane square to it twists a groove along a shaft", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(coil(ops, { sketch: rect(ops, "XY", [-0.5, 10], [0.5, 11]), axis: "X", revolutions: 3, pitch: 8 }));
    expectClose(volume(ops), 2 * PI * 3 * 10.5, 1e-6);
    const cut = new PilotCadOps(kernel, solver);
    shaft(cut, 20, 40, "Shaft");
    must(coil(cut, { sketch: rect(cut, "XY", [18, 1], [19, 2]), revolutions: 3, pitch: 8, operation: "cut" }));
    expectClose(PI * 400 * 40 - volume(cut, "Shaft"), 24, 1e-4);
  });

  it("winds arcs and a spline: an obround by its area and centroid, a drop as a revolve of it", () => {
    const ops = new PilotCadOps(kernel, solver);
    const slot = must(ops.sketch.create({ plane: YZ }, meta(ops, "an obround"))).feature!;
    must(ops.sketch.slotCenterToCenter({ p0: [12, 0], p1: [16, 0], width: 2 }, meta(ops, "a slot")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(coil(ops, { sketch: slot, revolutions: 2, pitch: 5 }));
    expectClose(volume(ops), (8 + PI) * 2 * PI * 14 * 2, 1e-6);
    const drop = must(ops.sketch.create({ plane: YZ }, meta(ops, "a drop"))).feature!;
    must(ops.sketch.splineFitPoint({ points: [[30, -1], [33, 0], [30, 1]] }, meta(ops, "its round side")));
    must(ops.sketch.line({ points: [[30, 1], [30, -1]] }, meta(ops, "its flat side")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(coil(ops, { sketch: drop, revolutions: 2, pitch: 5, name: "Drop" }));
    must(ops.solid.revolve({ sketch: drop, axis: "Z", name: "Ring" }, meta(ops, "once round")));
    expectClose(volume(ops, "Drop"), 2 * volume(ops, "Ring"), 1e-6);
  });

  it("picks one profile of several, and keeps it by its curves", () => {
    const ops = new PilotCadOps(kernel, solver);
    const sketch = circles(ops, YZ, [[10, 0], 1], [[20, 0], 2]);
    expect(why(coil(ops, { sketch, revolutions: 2, pitch: 6 }))).toMatch(/takes one closed profile, and this names 2/);
    must(coil(ops, { sketch, profiles: [{ point: [20, 0] }], revolutions: 2, pitch: 6 }));
    expectClose(volume(ops), 4 * PI * 2 * PI * 20 * 2, 1e-6);
  });
});

/** The design read back from its file, with nothing cached. */
function reopened(ops: PilotCadOps): PilotCadOps {
  const parsed = parseLog(serializeLog(ops.entries(), "2026-12-22T00:00:00.000Z"), loadableCommands(), loadedParamsError);
  if (!parsed.ok) throw new Error(parsed.error.what);
  return PilotCadOps.fromEntries(kernel, solver, parsed.log.entries.map((r) => r.entry));
}
/** A star of `n` lines 20 mm from the axis, 2 mm to its points. */
function star(ops: PilotCadOps, n: number): string {
  const sketch = must(ops.sketch.create({ plane: YZ }, meta(ops, "a star"))).feature!;
  const points = Array.from({ length: n }, (_, i): P2 => [20 + (i % 2 ? 1 : 2) * Math.cos((2 * i * PI) / n), (i % 2 ? 1 : 2) * Math.sin((2 * i * PI) / n)]);
  must(ops.sketch.line({ points, closed: true }, meta(ops, "a star")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  return sketch;
}

describe("a coil of a sketch follows it", () => {
  it("when the sketch changes, and is the same after undo and read back", () => {
    const ops = new PilotCadOps(kernel, solver);
    const sketch = must(ops.sketch.create({ plane: YZ }, meta(ops, "a sketch"))).feature!;
    const drawn = must(ops.sketch.rectangleTwoPoint({ p0: [10, -0.5], p1: [11, 0.5] }, meta(ops, "a rectangle"))).feature!;
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(coil(ops, { sketch, revolutions: 3, pitch: 8 }));
    must(ops.amend(drawn, { p1: [12, 0.5] }, meta(ops, "wider")));
    expectClose(volume(ops), 2 * PI * 3 * 11 * 2, 1e-6);
    expectClose(volume(reopened(ops)), 2 * PI * 3 * 11 * 2, 1e-6);
    must(ops.undo(meta(ops, "back")));
    expectClose(volume(ops), 2 * PI * 3 * 10.5, 1e-6);
  });

  it("is amended to a section given by numbers, and to a sketch by its name", () => {
    const ops = new PilotCadOps(kernel, solver);
    const sketch = rect(ops, YZ, [10, -0.5], [11, 0.5]);
    const step = must(coil(ops, { sketch, revolutions: 3, pitch: 8 })).feature!;
    must(ops.amend(step, { sketch: null, diameter: 20, section_size: 2 }, meta(ops, "a wire")));
    expectClose(volume(ops), PI * 2 * PI * 10 * 3, 1e-6);
    expect(ops.foldedSteps().find((s) => s.stepId === step)!.nested).toBeUndefined();
    expect(refused(ops.amend(step, { sketch }, meta(ops, "both")), "BadParams").what).toMatch(/\/diameter must be absent with `sketch`/);
    const name = ops.foldedSteps().find((s) => s.stepId === sketch)!.params["name"] as string | undefined;
    must(ops.amend(step, { sketch: name ?? sketch, diameter: null, section_size: null, clockwise: true }, meta(ops, "the profile again")));
    expect(ops.foldedSteps().find((s) => s.stepId === step)!.params["sketch"]).toBe(sketch);
    expectClose(volume(ops), 2 * PI * 3 * 10.5, 1e-6);
  });
});

describe("a coil of a sketch, amended and read back", () => {
  it("winds a sketch drawn after the coil, named by its name, and builds after it when reopened", () => {
    const ops = new PilotCadOps(kernel, solver);
    const step = must(coil(ops, { diameter: 20, section_size: 2, revolutions: 3, pitch: 8 })).feature!;
    const sketch = must(ops.sketch.create({ plane: YZ, name: "Wire" }, meta(ops, "a sketch"))).feature!;
    must(ops.sketch.rectangleTwoPoint({ p0: [10, -0.5], p1: [11, 0.5] }, meta(ops, "a rectangle")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.amend(step, { sketch: "Wire", diameter: null, section_size: null }, meta(ops, "the sketch")));
    expect(ops.foldedSteps().find((s) => s.stepId === step)!.params["sketch"]).toBe(sketch);
    for (const x of [ops, reopened(ops)]) expectClose(volume(x), 2 * PI * 3 * 10.5, 1e-6);
  });

  it("keeps the profile it was given when the sketch's profiles change places by size", () => {
    const ops = new PilotCadOps(kernel, solver);
    const sketch = must(ops.sketch.create({ plane: YZ }, meta(ops, "a sketch"))).feature!;
    const near = must(ops.sketch.circleCenter({ center: [10, 0], radius: 1 }, meta(ops, "the near one"))).feature!;
    must(ops.sketch.circleCenter({ center: [20, 0], radius: 2 }, meta(ops, "the far one")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(coil(ops, { sketch, profiles: [{ point: [20, 0] }], revolutions: 2, pitch: 8 }));
    must(ops.amend(near, { radius: 2.5 }, meta(ops, "the near one larger")));
    for (const x of [ops, reopened(ops)]) expectClose(volume(x), 4 * PI * 2 * PI * 20 * 2, 1e-6);
  });

  it("fails without its sketch, saying so, and is there again when the sketch is", () => {
    const ops = new PilotCadOps(kernel, solver);
    const sketch = rect(ops, YZ, [10, -0.5], [11, 0.5]);
    const step = must(coil(ops, { sketch, revolutions: 3, pitch: 8 })).feature!;
    must(ops.retract(sketch, meta(ops, "no sketch")));
    expect(ops.getState().bodies).toEqual([]);
    expect(ops.getState().steps.find((s) => s.stepId === step)?.status).not.toBe("ok");
    must(ops.undo(meta(ops, "back")));
    expectClose(volume(ops), 2 * PI * 3 * 10.5, 1e-6);
  });

  // A join from a sketch on a face records the face's body without a name, and keeps it when an edit takes the sketch. Files
  // of v0.4.0 hold such a coil: a stricter check for damaged files called it one, and the coil was gone.
  it("keeps the body it joined when it becomes a round coil, also reopened", () => {
    const ops = new PilotCadOps(kernel, solver);
    const plate = must(ops.execute("solid.box", { length: 30, width: 30, height: 20, name: "Plate" }, meta(ops, "a plate"))).feature;
    must(ops.execute("solid.box", { length: 30, width: 30, height: 20, corner: [31, 0, 0], name: "Other" }, meta(ops, "a plate beside it")));
    const sketch = rect(ops, { face: { step: plate, role: "+z" } }, [5, 5], [9, 9]);
    const step = must(coil(ops, { sketch, base: [15, 15, 20], revolutions: 0.5, pitch: 8, operation: "join" })).feature!;
    must(ops.amend(step, { sketch: null, targets: null, diameter: 12, section_size: 3, revolutions: 2 }, meta(ops, "a round one")));
    for (const x of [ops, reopened(ops)]) {
      expect(x.getState().steps.at(-1)).toMatchObject({ stepId: step, status: "ok" });
      expect(volume(x, "Plate")).toBeGreaterThan(18_100);
      expectClose(volume(x, "Other"), 18_000, 1e-6);
    }
  });

  it("limits the walls by what the coil becomes, the same live and reopened", () => {
    // 10 lines over 50 turns: 500 walls, more than a boolean may have and fewer than a body of its own.
    const ops = new PilotCadOps(kernel, solver);
    const step = must(coil(ops, { sketch: star(ops, 10), revolutions: 50, pitch: 6 })).feature!;
    const own = volume(ops);
    // Nothing to join: it stays a body of its own.
    must(ops.amend(step, { operation: "join" }, meta(ops, "joined to nothing")));
    for (const x of [ops, reopened(ops)]) expectClose(volume(x), own, 1e-6);
    shaft(ops, 30, 10, "Drum");
    expect(why(ops.amend(step, { operation: "cut", targets: ["Drum"] }, meta(ops, "a groove")))).not.toBe("built");
    const cut = star(ops, 10);
    expect(why(coil(ops, { sketch: cut, revolutions: 50, pitch: 6, operation: "cut", targets: ["Drum"] }))).toMatch(/500 walls, more than the 400 allowed for one joined to, cut from or intersected with a body/);
  });
});

describe("solid.coil refuses with a sketch", () => {
  it.each([
    ["a diameter", { diameter: 20 }, /\/diameter must be absent with `sketch`/],
    ["a section size", { section_size: 2 }, /\/section_size must be absent with `sketch`/],
    ["a section", { section: "square" }, /\/section must be absent with `sketch`/],
    ["a section position", { section_position: "inside" }, /\/section_position must be absent with `sketch`/],
    ["a start angle", { start_angle: 30 }, /\/start_angle must be absent with `sketch`/],
    ["an end cut", { end_cut: "square" }, /\/end_cut must be absent with `sketch`/],
    ["an overall height", { pitch: undefined, height: 24, height_measure: "overall" }, /center_line with `sketch`/],
    ["profiles without a sketch", { sketch: undefined, profiles: [0] }, /\/profiles must be absent without `sketch`/],
    ["an empty pick", { profiles: [] }, /non-empty list of profile indices/],
    ["a profile it has not", { profiles: [1] }, /a profile index below 1/],
    ["a sketch there is not", { sketch: "Nope" }, /Nope/],
  ])("%s", (_, change, text) => {
    const ops = new PilotCadOps(kernel, solver);
    const sketch = rect(ops, YZ, [10, -0.5], [11, 0.5]);
    const before = ops.entries().length;
    expect(why(ops.execute("solid.coil", { sketch, revolutions: 3, pitch: 8, ...change } as Record<string, unknown>, meta(ops, "a wrong coil")))).toMatch(text);
    expect(ops.entries()).toHaveLength(before);
  });

  it("a profile with a hole, turns that overlap, a sketch without a profile, and more walls than the kernel should take", () => {
    const ops = new PilotCadOps(kernel, solver);
    const ring = circles(ops, YZ, [[10, 0], 2], [[10, 0], 1]);
    expect(why(coil(ops, { sketch: ring, revolutions: 2, pitch: 8 }))).toMatch(/takes a profile without holes/);
    const square = rect(ops, YZ, [10, -0.5], [11, 0.5]);
    expect(why(coil(ops, { sketch: square, revolutions: 2, pitch: 0.5 }))).toMatch(/runs into itself/);
    const open = must(ops.sketch.create({ plane: YZ }, meta(ops, "a line"))).feature!;
    must(ops.sketch.line({ points: [[10, 0], [12, 0]] }, meta(ops, "a line")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    expect(why(coil(ops, { sketch: open, revolutions: 2, pitch: 8 }))).toMatch(/the sketch has no closed profile/);
    const many = star(ops, 30);
    expect(why(coil(ops, { sketch: many, revolutions: 27, pitch: 6 }))).toMatch(/30 curves over 27 turns has 810 walls, more than the 800 allowed/);
  });
});
