// The construction axes and planes that body commands take, as solidcraft does at 0b976da3: a revolve and a circular
// pattern about a construction axis (crates/engine/tests/unit/cmd/revolve_convention_tests.rs,
// crates/engine/src/cmd/patterns_tests.rs, whose parts and values these are) and a mirror in a construction plane.

import { describe, expect, it } from "vitest";
import { PilotCadOps, type OpResult } from "../src/ops/cadops.js";
import { expectClose, kernel, meta, must, reopened, solver } from "./support.js";

type P3 = readonly [number, number, number];
type Params = Record<string, unknown>;

const run = (ops: PilotCadOps, id: string, params: Params): OpResult => must(ops.execute(id, params, meta(ops, id)));
const amend = (ops: PilotCadOps, step: string, params: Params) => must(ops.amend(step, params, meta(ops, "amend")));
const status = (ops: PilotCadOps, step: string) => ops.getState().steps.find((s) => s.stepId === step)!;
const recorded = (ops: PilotCadOps, step: string) => ops.foldedSteps().find((s) => s.stepId === step)!.params;
const why = (r: ReturnType<PilotCadOps["execute"]>): string => (r.ok ? "accepted" : `${r.error.what} ${JSON.stringify(r.error.context)}`);
const volume = (ops: PilotCadOps) => ops.getState().bodies.reduce((v, b) => v + b.measures.volume_mm3!, 0);
/** The least and greatest x, y and z of all bodies. */
const span = (ops: PilotCadOps) => [0, 1, 2].flatMap((k) => [Math.min(...ops.getState().bodies.map((b) => b.measures.bbox.min[k]!)), Math.max(...ops.getState().bodies.map((b) => b.measures.bbox.max[k]!))]);

const through = (a: P3, b: P3, name: string) => ({ a: { point: a }, b: { point: b }, name });
/** A rectangle from 2 to 4 mm beside the y axis, 10 mm tall (upstream's `profile`). */
function profile(ops: PilotCadOps, on: unknown = "XY"): string {
  const { feature } = run(ops, "sketch.create", { plane: on });
  run(ops, "sketch.rectangle.two_point", { p0: [2, 0], p1: [4, 10] });
  run(ops, "sketch.finish", {});
  return feature;
}

describe("a revolve about a construction axis", () => {
  it.each(["solid.revolve", "surface.revolve"])("%s follows the axis, by its name or its step", (command) => {
    const ops = new PilotCadOps(kernel, solver);
    const axis = run(ops, "construct.axis.two_points", through([0, 0, 0], [0, 30, 0], "Axis1")).feature;
    const sketch = profile(ops);
    const turn = run(ops, command, { sketch, axis: "Axis1", angle: 180, ...(command === "solid.revolve" ? { operation: "new" } : {}) }).feature;
    expect(recorded(ops, turn)["axis"]).toEqual({ axis });
    const size = () => (command === "solid.revolve" ? volume(ops) : ops.getState().bodies[0]!.measures.bbox.max[0]!);
    expectClose(size(), command === "solid.revolve" ? 60 * Math.PI : 4);
    // Upstream's values: the axis 1 mm farther from the profile gives radii 3 to 5 instead of 2 to 4.
    amend(ops, axis, { a: { point: [-1, 0, 0] }, b: { point: [-1, 30, 0] }, name: "Spindle" });
    expectClose(size(), command === "solid.revolve" ? 80 * Math.PI : 4);
    if (command === "solid.revolve") expectClose(volume(reopened(ops)), 80 * Math.PI);
    amend(ops, turn, { axis: { axis: "Spindle" }, angle: 90 });
    expect(recorded(ops, turn)["axis"]).toEqual({ axis });
    if (command === "solid.revolve") expectClose(size(), 40 * Math.PI);
  });

  it("keeps its way round when the axis is reversed", () => {
    const ops = new PilotCadOps(kernel, solver);
    const axis = run(ops, "construct.axis.two_points", through([0, 0, 0], [0, 30, 0], "Axis1")).feature;
    run(ops, "solid.revolve", { sketch: profile(ops), axis: "Axis1", angle: 90, operation: "new" });
    const before = span(ops);
    amend(ops, axis, { reverse: true });
    expectClose(ops.getState().axes![0]!.dir, [0, -1, 0]);
    expectClose(span(ops), before);
  });

  it("reads a text that is a line of its sketch as that line, and refuses an axis out of the sketch's plane", () => {
    const ops = new PilotCadOps(kernel, solver);
    run(ops, "construct.axis.two_points", through([0, 0, 0], [0, 0, 10], "Up"));
    const sketch = profile(ops);
    const line = ops.sketches().find((s) => s.stepId === sketch)!.curves.find((c) => c.type === "line")!.id;
    run(ops, "construct.axis.two_points", through([0, 0, 0], [0, 30, 0], line));
    const own = run(ops, "solid.revolve", { sketch, axis: line, operation: "new" }).feature;
    expect(recorded(ops, own)["axis"]).toBe(line);
    // One edit to that sketch and its line: the new sketch says what the text is.
    const other = run(ops, "sketch.create", { plane: "XY" }).feature;
    run(ops, "sketch.circle.center", { center: [20, 0], radius: 2 });
    run(ops, "sketch.finish", {});
    const moved = run(ops, "solid.revolve", { sketch: other, axis: "y", operation: "new" }).feature;
    amend(ops, moved, { sketch, axis: line });
    expect(recorded(ops, moved)["axis"]).toBe(line);
    expect(why(ops.execute("solid.revolve", { sketch, axis: "Up", operation: "new" }, meta(ops, "out of plane")))).toContain("the revolve axis does not lie in the sketch plane");
    expect(why(ops.execute("solid.revolve", { sketch, axis: { axis: "Nowhere" }, operation: "new" }, meta(ops, "unknown")))).toContain("a construction axis by its step id or name (Up");
  });
});

describe("a circular pattern about a construction axis", () => {
  const cubes = () => {
    const ops = new PilotCadOps(kernel, solver);
    run(ops, "solid.box", { length: 2, width: 2, height: 2, corner: [40, 0, 0], name: "Cube" });
    const axis = run(ops, "construct.axis.two_points", through([30, 0, 0], [30, 0, 10], "Axis1")).feature;
    return { ops, axis };
  };

  it("turns about it and follows it (upstream's circular_pattern_about_a_construction_axis_follows_it)", () => {
    const { ops, axis } = cubes();
    const ring = run(ops, "solid.pattern.circular", { bodies: ["Cube"], axis: "Axis1", count: 4 }).feature;
    expect(recorded(ops, ring)["axis"]).toEqual({ axis });
    expect(ops.getState().bodies).toHaveLength(4);
    expectClose(span(ops).slice(0, 4), [18, 42, -12, 12]);
    amend(ops, axis, { a: { point: [35, 0, 0] }, b: { point: [35, 0, 10] }, name: "Hub" });
    expectClose(span(ops).slice(0, 4), [28, 42, -7, 7]);
    expectClose(span(reopened(ops)).slice(0, 4), [28, 42, -7, 7]);
    amend(ops, ring, { axis: "Hub", count: 2 });
    expect(recorded(ops, ring)["axis"]).toEqual({ axis });
    expectClose(span(ops).slice(0, 4), [28, 42, -2, 2]);
  });

  it("turns the other way about a reversed axis", () => {
    const { ops, axis } = cubes();
    must(ops.solid.patternCircular({ bodies: ["Cube"], axis: { axis: "Axis1" }, count: 2, angle: 90 }, meta(ops, "a quarter")));
    expectClose(span(ops).slice(2, 4), [0, 12]);
    amend(ops, axis, { reverse: true });
    expectClose(span(ops).slice(2, 4), [-12, 2]);
  });

  it("is a conflict when the axis is gone, answered by another made before it", () => {
    const { ops, axis } = cubes();
    const other = run(ops, "construct.axis.two_points", through([35, 0, 0], [35, 0, 10], "Other")).feature;
    const ring = run(ops, "solid.pattern.circular", { bodies: ["Cube"], axis: "Axis1", count: 4 }).feature;
    const late = run(ops, "construct.axis.edge", { edge: { axis: "Z" }, name: "Late" }).feature;
    expect(why(ops.amend(ring, { axis: "Late" }, meta(ops, "later")) as never)).toContain(`made before step ${ring}`);
    must(ops.retract(axis, meta(ops, "retract")));
    const { status: state, conflict } = status(ops, ring);
    expect([state, conflict?.ref]).toEqual(["conflict", { step: axis, role: "axis" }]);
    expect(ops.resolve(conflict!.conflictKey, { rebind: { step: late, role: "axis" } }, meta(ops, "resolve")).ok).toBe(false);
    must(ops.resolve(conflict!.conflictKey, { rebind: { step: other, role: "axis" } }, meta(ops, "resolve")));
    expectClose(span(ops).slice(0, 4), [28, 42, -7, 7]);
    expectClose(span(reopened(ops)).slice(0, 4), [28, 42, -7, 7]);
  });

  it("refuses a name no axis has, and an axis of another component", () => {
    const { ops } = cubes();
    expect(why(ops.execute("solid.pattern.circular", { bodies: ["Cube"], axis: "Nowhere", count: 4 }, meta(ops, "unknown")))).toContain("a construction axis by its step id or name (Axis1");
    const comp = run(ops, "component.create", { name: "Part" }).component!;
    const theirs = run(ops, "construct.axis.edge", { edge: { axis: "Z" }, name: "Theirs" }).feature;
    run(ops, "component.activate", { component: "root" });
    expect(comp).toBeTruthy();
    expect(why(ops.execute("solid.pattern.circular", { bodies: ["Cube"], axis: theirs, count: 4 }, meta(ops, "theirs")))).toContain("the step's own component");
  });
});

describe("a mirror in a construction plane", () => {
  const boxed = () => {
    const ops = new PilotCadOps(kernel, solver);
    run(ops, "solid.box", { length: 6, width: 5, height: 5, corner: [20, 5, 0], name: "Boss" });
    const plane = run(ops, "construct.plane.offset", { base: "YZ", offset: -10, name: "MirrorPlane" }).feature;
    return { ops, plane };
  };

  it("reflects in it and follows it", () => {
    const { ops, plane } = boxed();
    const mirror = run(ops, "solid.mirror", { bodies: ["Boss"], plane: "MirrorPlane" }).feature;
    expect(recorded(ops, mirror)["plane"]).toBe(plane);
    // Upstream's part_and_mirror_plane: about x = -10, x 20 to 26 lands at -46 to -40.
    expectClose(span(ops).slice(0, 4), [-46, 26, 5, 10]);
    amend(ops, plane, { offset: 5, name: "Middle" });
    expectClose(span(ops).slice(0, 2), [-16, 26]);
    expectClose(span(reopened(ops)).slice(0, 2), [-16, 26]);
    amend(ops, mirror, { plane: "XZ" });
    expectClose(span(ops).slice(0, 4), [20, 26, -10, 10]);
    amend(ops, mirror, { plane: "Middle" });
    expect(recorded(ops, mirror)["plane"]).toBe(plane);
    expectClose(span(ops).slice(0, 2), [-16, 26]);
  });

  it("is a conflict when the plane is gone, answered by a plane or a flat face", () => {
    for (const by of ["plane", "face"]) {
      const { ops, plane } = boxed();
      const other = run(ops, "construct.plane.offset", { base: "YZ", offset: 5, name: "Other" }).feature;
      const wall = run(ops, "solid.box", { length: 1, width: 1, height: 1, corner: [5, 0, 0], name: "Wall", operation: "new" }).feature;
      const mirror = run(ops, "solid.mirror", { bodies: ["Boss"], plane: "MirrorPlane" }).feature;
      must(ops.retract(plane, meta(ops, "retract")));
      const { conflict } = status(ops, mirror);
      expect(conflict?.ref).toEqual({ step: plane, role: "plane" });
      const face = ops.getState().steps.find((s) => s.stepId === wall)!.topology!.faces.find((f) => Math.abs(f.center[0] - 5) < 1e-9)!.role;
      must(ops.resolve(conflict!.conflictKey, { rebind: by === "plane" ? { step: other, role: "plane" } : { step: wall, role: face } }, meta(ops, "resolve")));
      expectClose(span(ops).slice(0, 2), [-16, 26]);
    }
  });
});

it("a pasted copy turns and mirrors about its own axis and plane", () => {
  const ops = new PilotCadOps(kernel, solver);
  const part = run(ops, "component.create", { name: "Part" }).component!;
  run(ops, "solid.box", { length: 2, width: 2, height: 2, corner: [40, 0, 0], name: "Cube" });
  const axis = run(ops, "construct.axis.two_points", through([30, 0, 0], [30, 0, 10], "Axis1")).feature;
  const plane = run(ops, "construct.plane.offset", { base: "XY", offset: 10, name: "Half" }).feature;
  run(ops, "solid.pattern.circular", { bodies: ["Cube"], axis: "Axis1", count: 2 });
  run(ops, "solid.mirror", { bodies: ["Cube"], plane: "Half" });
  run(ops, "solid.revolve", { sketch: (() => { const s = run(ops, "sketch.create", { plane: "XZ" }).feature; run(ops, "sketch.rectangle.two_point", { p0: [32, 30], p1: [34, 40] }); run(ops, "sketch.finish", {}); return s; })(), axis: "Axis1", operation: "new" });
  run(ops, "component.activate", { component: "root" });
  run(ops, "component.paste_new", { component: part });
  const all = ops.foldedSteps(), copied = (id: string, of: string) => all.filter((s) => s.command === id && s.stepId !== of).at(-1)!;
  const newAxis = copied("construct.axis.two_points", axis).stepId, newPlane = copied("construct.plane.offset", plane).stepId;
  expect(copied("solid.pattern.circular", "").params["axis"]).toEqual({ axis: newAxis });
  expect(copied("solid.revolve", "").params["axis"]).toEqual({ axis: newAxis });
  expect(copied("solid.mirror", "").params["plane"]).toBe(newPlane);
  expect([newAxis, newPlane]).not.toContain(axis);
  expect(ops.getState().steps.filter((s) => s.status !== "ok")).toEqual([]);
});

it("puts the bodies where upstream's command line puts them (solidcraft-cli at 0b976da3, inspect.center_of_mass)", () => {
  const ops = new PilotCadOps(kernel, solver);
  run(ops, "construct.axis.two_points", through([0, 0, 0], [0, 30, 0], "Axis1"));
  run(ops, "solid.revolve", { sketch: profile(ops), axis: "Axis1", angle: 90, operation: "new", name: "R" });
  run(ops, "construct.axis.two_points", { ...through([30, 0, 0], [30, 0, 10], "Hub"), reverse: true });
  run(ops, "solid.box", { length: 2, width: 2, height: 2, corner: [40, 0, 0], name: "Cube", operation: "new" });
  run(ops, "solid.pattern.circular", { bodies: ["Cube"], axis: "Hub", count: 2, angle: 90 });
  run(ops, "construct.plane.offset", { base: "YZ", offset: -10, name: "MirrorPlane" });
  run(ops, "solid.mirror", { bodies: ["R"], plane: "MirrorPlane" });
  const at = (name: string) => ops.getState().bodies.find((b) => b.name === name)!.measures;
  expectClose(at("R").volume_mm3!, 94.2477796076938);
  expectClose(at("R").center_of_mass!, [1.9805948473658088, 5, 1.9805948473658086]);
  expectClose(at("Cube (2)").center_of_mass!, [31, -11, 1]);
  expectClose(at("R (2)").center_of_mass!, [-21.980594847365808, 5, 1.9805948473658084]);
});
