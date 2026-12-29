// solid.revolve and surface.revolve (docs/plans/2026-12-07-surfaces.md, slice T3), ported from solidcraft at b01cd951
// (crates/engine/src/cmd/features.rs revolve, crates/engine/src/cmd/surface.rs surface_revolve, crates/doc/src/eval.rs
// revolve_axis and revolve_extent_for_handle). The values are Pappus's: a region of area A whose centroid is r from the
// axis turned by θ sweeps A·r·θ; a curve of length L sweeps L·r·θ.

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import { replayLog } from "../src/ops/player.js";
import type { Result } from "../src/ops/errors.js";
import { expectClose, kernel, meta, must, solver } from "./support.js";

type P2 = [number, number];

const measures = (ops: PilotCadOps, name: string) => must(ops.inspect.measure({ body: name })).bodies[0]!.measures;
const volume = (ops: PilotCadOps, name: string) => measures(ops, name).volume_mm3!;
const area = (ops: PilotCadOps, name: string) => measures(ops, name).area_mm2;
const topology = (ops: PilotCadOps, id: string) => ops.getState().steps.find((s) => s.stepId === id)!.topology!;
const π = Math.PI;

/** What a refused call says. */
function refusal(r: Result<unknown>): string {
  if (r.ok) throw new Error("expected a refusal, got a committed result");
  expect(r.error.sideEffects).toBe("none");
  return r.error.what;
}

/** A sketch on XY with the rectangle `p0`–`p1` (its sides l1…l4 as the rectangle draws them) and, with `axis`, a
 *  construction line along y through x = `axis`. Returns the sketch's step id and the axis line's id. */
function profile(ops: PilotCadOps, name: string, p0: P2, p1: P2, axis?: number): { sketch: string; line?: string } {
  const sketch = must(ops.sketch.create({ plane: "XY", name }, meta(ops, `${name}`))).feature;
  must(ops.sketch.rectangleTwoPoint({ p0, p1 }, meta(ops, "the profile")));
  const line = axis === undefined ? undefined : must(ops.sketch.line({ points: [[axis, -5], [axis, 15]], construction: true }, meta(ops, "the axis"))).created!.curves![0]!;
  must(ops.sketch.finish({}, meta(ops, "done")));
  return { sketch, ...(line ? { line } : {}) };
}

/** The ring x 5…10, y 0…10 on XY (area 50, centroid 7.5 from the y axis): 750π a full turn. */
function ring(): { ops: PilotCadOps; sketch: string; line: string } {
  const ops = new PilotCadOps(kernel, solver);
  const { sketch, line } = profile(ops, "Ring", [5, 0], [10, 10], 0);
  return { ops, sketch, line: line! };
}

describe("solid.revolve", () => {
  // Value: protects=the angle forms (default full turn, angle, Two Sides, symmetric, negative) and the side a positive
  // angle turns to (toward the sketch's normal, upstream sketch_normal); fails_when=a span starts on the wrong side or
  // turns the wrong way; why_new=T3 of the surfaces plan; seam=revolveSpan, revolveTurn.
  it("turns a profile by its angles", () => {
    const { ops, sketch } = ring();
    const full = must(ops.solid.revolve({ sketch, axis: "y", name: "Full" }, meta(ops, "a full turn")));
    expectClose(volume(ops, "Full"), 750 * π, 1e-6);
    expect(topology(ops, full.feature).faces.map((f) => f.role).sort()).toEqual(["side:l1", "side:l2", "side:l3", "side:l4"].sort());
    const cases: [Record<string, unknown>, number, [number, number]][] = [
      [{ angle: 90 }, 187.5, [0, 10]],
      [{ angle: -90 }, 187.5, [-10, 0]],
      [{ angle: 90, direction: "symmetric" }, 187.5, [-10 * Math.SQRT1_2, 10 * Math.SQRT1_2]],
      [{ angle: 90, angle2: 90 }, 375, [-10, 10]],
    ];
    for (const [i, [params, v, z]] of cases.entries()) {
      const name = `Part${i}`;
      const made = must(ops.solid.revolve({ sketch, axis: "y", name, ...params }, meta(ops, name)));
      expectClose(volume(ops, name), v * π, 1e-6);
      const { min, max } = measures(ops, name).bbox;
      expectClose([min[2], max[2]], z, 1e-6);
      expect(topology(ops, made.feature).faces.map((f) => f.role)).toEqual(expect.arrayContaining(["start", "end"]));
    }
  });

  // Each profile is turned on its own and the rings are joined into one body: 750π and, x 20…25 on the same height, 2,250π.
  it("turns two profiles that do not touch into one body", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { feature } = must(ops.sketch.create({ plane: "XY", name: "Rings" }, meta(ops, "two profiles")));
    for (const x of [5, 20]) must(ops.sketch.rectangleTwoPoint({ p0: [x, 0], p1: [x + 5, 10] }, meta(ops, "a profile")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const made = must(ops.solid.revolve({ sketch: feature, axis: "y", name: "Rings" }, meta(ops, "both")));
    expectClose(volume(ops, "Rings"), 3000 * π, 1e-6);
    expect(topology(ops, made.feature).faces).toHaveLength(8);
  });

  // Value: protects=every axis form NuoCAD takes resolves to the same line, and an axis out of the sketch's plane or
  // through the profile is refused with upstream's words; fails_when=an axis is read in the wrong frame or a crossing
  // axis builds a self-intersecting solid; why_new=T3; seam=Replayer.revolveAxisIn.
  it("turns about each form of axis", () => {
    const { ops, sketch, line } = ring();
    // A box x −20…−10, y 0…10, z 0…10 whose edge along y at x = −10, z = 0 is parallel to the axis: a line 10 off it.
    const boxSketch = must(ops.sketch.create({ plane: "XY", name: "Box sketch" }, meta(ops, "the box's sketch"))).feature;
    must(ops.sketch.rectangleTwoPoint({ p0: [-20, 0], p1: [-10, 10] }, meta(ops, "the box")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const box = must(ops.solid.extrude({ sketch: boxSketch, distance: 10, name: "Box" }, meta(ops, "the box"))).feature;
    const edge = topology(ops, box).edges.find((e) => Math.abs(e.midpoint[0] + 10) < 1e-9 && Math.abs(e.midpoint[2]) < 1e-9)!;
    // A cylinder about the y axis (radius 2, y 20…30), its wall's axis the y axis.
    const rod = must(ops.sketch.create({ plane: "XY", name: "Rod sketch" }, meta(ops, "the rod's sketch"))).feature;
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 20], p1: [2, 30] }, meta(ops, "the rod's half section")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const rodStep = must(ops.solid.revolve({ sketch: rod, axis: "y", name: "Rod" }, meta(ops, "the rod"))).feature;
    // The rod's wall is the turn of its side l2 (x = 2); its side l4 lies on the axis and turns into no face.
    const wall = topology(ops, rodStep).faces.find((f) => f.role === "side:l2");
    const forms: [unknown, number][] = [
      [line, 750],
      ["Y", 750],
      [{ type: "world", axis: "Y" }, 750],
      [{ type: "sketch_axis", axis: "y" }, 750],
      [{ origin: [0, 0, 0], dir: [0, 1, 0] }, 750],
      [{ origin: [20, 0, 0], dir: [0, -1, 0] }, 50 * 12.5 * 2],
      [{ sketch: rod, curve: "l4" }, 750],
      [{ edge: { step: box, role: edge.role } }, 50 * 17.5 * 2],
      ...(wall ? [[{ face: { step: rodStep, role: wall.role } }, 750] as [unknown, number]] : []),
    ];
    expect(wall).toBeDefined();
    for (const [i, [axis, v]] of forms.entries()) {
      must(ops.solid.revolve({ sketch, axis, name: `Axis${i}` }, meta(ops, `axis ${i}`)));
      expectClose(volume(ops, `Axis${i}`), v * π, 1e-6);
    }
    expect(refusal(ops.solid.revolve({ sketch, axis: "Z", name: "Off" }, meta(ops, "z")))).toMatch(/the Z axis does not lie in the sketch plane/);
    expect(refusal(ops.solid.revolve({ sketch, axis: { origin: [0, 0, 1], dir: [0, 1, 0] }, name: "Off" }, meta(ops, "lifted")))).toMatch(/does not lie in the sketch plane/);
    expect(refusal(ops.solid.revolve({ sketch, axis: { origin: [7, 0, 0], dir: [0, 1, 0] }, name: "Off" }, meta(ops, "through")))).toMatch(/cross/);
    expect(refusal(ops.solid.revolve({ sketch, axis: "l9", name: "Off" }, meta(ops, "no line")))).toMatch(/l9/);
  });

  // Value: protects=To Object: a point's angle from the profile, a plane through the axis turned to the first half met, a
  // flat face's plane; fails_when=the angle is read from the wrong side or a plane not holding the axis builds;
  // why_new=T3; seam=sweepTo.
  it("turns to a point, a plane or a face", () => {
    const { ops, sketch } = ring();
    must(ops.solid.revolve({ sketch, axis: "y", to: [0, 5, 10], name: "ToPoint" }, meta(ops, "to a point")));
    expectClose(volume(ops, "ToPoint"), 187.5 * π, 1e-6);
    must(ops.solid.revolve({ sketch, axis: "y", to: [0, 5, -10], name: "ToBelow" }, meta(ops, "to a point below")));
    expectClose(volume(ops, "ToBelow"), 562.5 * π, 1e-6);
    // A plane through the axis: the first half of it met, a quarter turn for YZ, a half turn for the sketch's own plane.
    must(ops.solid.revolve({ sketch, axis: "y", to: "YZ", name: "ToPlane" }, meta(ops, "to a plane")));
    expectClose(volume(ops, "ToPlane"), 187.5 * π, 1e-6);
    must(ops.solid.revolve({ sketch, axis: "y", to: { plane: "XY" }, name: "ToSketchPlane" }, meta(ops, "to the sketch's plane")));
    expectClose(volume(ops, "ToSketchPlane"), 375 * π, 1e-6);
    // A box x −20…0 whose face x = 0 holds the axis: its plane, met a quarter turn on.
    const boxSketch = must(ops.sketch.create({ plane: "XY", name: "Stop sketch" }, meta(ops, "the stop's sketch"))).feature;
    must(ops.sketch.rectangleTwoPoint({ p0: [-20, 20], p1: [0, 30] }, meta(ops, "the stop")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const stop = must(ops.solid.extrude({ sketch: boxSketch, distance: 10, extent: "symmetric", name: "Stop" }, meta(ops, "the stop"))).feature;
    const face = topology(ops, stop).faces.find((f) => Math.abs(f.center[0]) < 1e-9)!;
    must(ops.solid.revolve({ sketch, axis: "y", to: { face: { step: stop, role: face.role } }, name: "ToFace" }, meta(ops, "to a face")));
    expectClose(volume(ops, "ToFace"), 187.5 * π, 1e-6);
    expect(refusal(ops.solid.revolve({ sketch, axis: "y", to: { origin: [0, 0, 5], normal: [0, 0, 1] }, name: "Off" }, meta(ops, "a plane off the axis")))).toMatch(/not supported yet/);
    expect(refusal(ops.solid.revolve({ sketch, axis: "y", to: [0, 5, 0], name: "Off" }, meta(ops, "on the axis")))).toMatch(/axis/);
  });

  // Value: protects=a cut and a join apply the turned tool as an extrude's do; fails_when=the operation is dropped or
  // makes a body of its own; why_new=T3; seam=applyTool.
  it("cuts and joins", () => {
    const { ops, sketch } = ring();
    must(ops.solid.revolve({ sketch, axis: "y", name: "Tube" }, meta(ops, "the tube")));
    const { sketch: groove } = profile(ops, "Groove", [5, 4], [7, 6]);
    must(ops.solid.revolve({ sketch: groove, axis: "y", operation: "cut" }, meta(ops, "a groove")));
    expectClose(volume(ops, "Tube"), 750 * π - π * (49 - 25) * 2, 1e-6);
    const { sketch: lip } = profile(ops, "Lip", [10, 0], [12, 2]);
    must(ops.solid.revolve({ sketch: lip, axis: "y", operation: "join" }, meta(ops, "a lip")));
    expectClose(volume(ops, "Tube"), 750 * π - 48 * π + π * (144 - 100) * 2, 1e-6);
    expect(must(ops.inspect.measure({})).bodies.map((b) => b.name)).toEqual(["Tube"]);
  });

  // Value: protects=params NuoCAD does not build are refused by name; fails_when=a not-ported key is accepted and
  // ignored; why_new=owner decision 2026-12-20 (full upstream params, refusals named); seam=NOT_PORTED_KEYS.
  it("refuses params it does not port, by name", () => {
    const { ops, sketch } = ring();
    expect(refusal(ops.solid.revolve({ sketch, axis: "y", convention: "legacy_axis_start" } as never, meta(ops, "legacy")))).toMatch(/convention/);
    expect(refusal(ops.solid.revolve({ sketch, axis: "y", face: [0, 0, 0] } as never, meta(ops, "a face")))).toMatch(/flat face as the profile is not ported/);
    expect(refusal(ops.solid.revolve({ sketch, axis: "y", operation: "new_component" } as never, meta(ops, "a component")))).toMatch(/new_component/);
    expect(refusal(ops.solid.revolve({ sketch, axis: "y", angle: 0 }, meta(ops, "no angle")))).toMatch(/more than 0/);
    expect(refusal(ops.solid.revolve({ sketch, axis: "y", angle: 400 }, meta(ops, "too far")))).toMatch(/at most 360/);
    expect(refusal(ops.solid.revolve({ sketch, axis: "y", to: [0, 5, 10], angle: 90 }, meta(ops, "both")))).toMatch(/absent with `to`/);
    expect(refusal(ops.solid.revolve({ sketch, axis: "y", body_name: "B" } as never, meta(ops, "body name")))).toMatch(/`name` names the body/);
  });

  // Value: protects=an amend of the angle rebuilds, undo restores, and a fresh replay of the log gives the same body;
  // fails_when=the memo keeps the old span or the replay reads the axis differently; why_new=T3; seam=revolveStep memo.
  it("amends, undoes and replays", () => {
    const { ops, sketch } = ring();
    const made = must(ops.solid.revolve({ sketch, axis: "y", angle: 90, name: "Part" }, meta(ops, "a quarter")));
    must(ops.amend(made.feature, { angle: 180 }, meta(ops, "a half")));
    expectClose(volume(ops, "Part"), 375 * π, 1e-6);
    must(ops.undo(meta(ops, "back")));
    expectClose(volume(ops, "Part"), 187.5 * π, 1e-6);
    must(ops.amend(made.feature, { angle: null, to: { plane: "XY" } }, meta(ops, "to the sketch's plane")));
    expectClose(volume(ops, "Part"), 375 * π, 1e-6);
    const fresh = replayLog(kernel, solver, ops.entries().map((e) => e.entry));
    expect(fresh.getState().steps.map((s) => s.status)).toEqual(ops.getState().steps.map((s) => s.status));
    expectClose(volume(fresh, "Part"), 375 * π, 1e-6);
  });
});

describe("a revolve's direction (upstream #35044)", () => {
  it("is symmetric or positive, in any case; positive turns one way, as none does", () => {
    const { ops, sketch } = ring();
    const z = (id: "solid.revolve" | "surface.revolve", direction?: string) => {
      const name = `${id === "solid.revolve" ? "Solid" : "Sheet"} ${direction ?? "none"}`;
      const p = { sketch, axis: "y", angle: 90, name, ...(id === "surface.revolve" ? { profiles: [0] } : {}), ...(direction ? { direction } : {}) };
      must(ops.execute(id, p, meta(ops, name)));
      const { min, max } = measures(ops, name).bbox;
      return [min[2], max[2]];
    };
    for (const id of ["solid.revolve", "surface.revolve"] as const) {
      for (const d of [undefined, "positive", "Positive"]) expectClose(z(id, d), [0, 10], 1e-6);
      for (const d of ["symmetric", "SYMMETRIC"]) expectClose(z(id, d), [-10 * Math.SQRT1_2, 10 * Math.SQRT1_2], 1e-6);
      const no = (direction: unknown) => refusal(ops.execute(id, { sketch, axis: "y", angle: 90, direction }, meta(ops, "no")));
      for (const d of ["negative", 1]) expect(no(d)).toMatch(/\/direction must be symmetric .* or positive/);
    }
  });
});

describe("a profile past the revolve axis (upstream #36303)", () => {
  const says = (draw: (ops: PilotCadOps) => void, axis: unknown = "y") => {
    const ops = new PilotCadOps(kernel, solver);
    const sketch = must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch"))).feature;
    draw(ops);
    must(ops.sketch.finish({}, meta(ops, "done")));
    const r = ops.solid.revolve({ sketch, axis }, meta(ops, "about y"));
    return r.ok ? "built" : `${r.error.what} ${JSON.stringify(r.error.context)}`;
  };
  const rect = (left: number, right: number) => (ops: PilotCadOps) => void must(ops.sketch.rectangleTwoPoint({ p0: [left, 0], p1: [right, 20] }, meta(ops, "a rectangle")));
  const circle = (x: number) => (ops: PilotCadOps) => void must(ops.sketch.circleCenter({ center: [x, 5], radius: 5 }, meta(ops, "a circle")));

  it("is refused with how far past it reaches and where, on the side it reaches less far", () => {
    expect(says(rect(-3, 10))).toMatch(/the profile crosses the revolve axis: it reaches 3 mm past it, near \(-3, (0|20)\)/);
    expect(says(rect(-0.0002, 10))).toMatch(/it reaches 0\.0002 mm past it, near \(-0\.0002, (0|20)\)/);
    expect(says(rect(-10, 3))).toMatch(/it reaches 3 mm past it, near \(3, (0|20)\)/);
    expect(says(rect(-3, 10), { origin: [0, 0, 0], dir: [0, -1, 0] })).toMatch(/it reaches 3 mm past it, near \(-3, (0|20)\)/);
    // A curve's own reach, not that of points along it.
    expect(says(circle(2))).toMatch(/it reaches 3 mm past it, near \(-3, 5\)/);
    // Its poles at x -4, -4: the piece's middle is 3/4 of the way there.
    expect(says((ops) => {
      must(ops.execute("sketch.spline.control_point", { points: [[2, 0], [-6, 0], [-6, 10], [2, 10]] }, meta(ops, "a bulge")));
      must(ops.sketch.line({ points: [[2, 10], [9, 10], [9, 0], [2, 0]] }, meta(ops, "the rest")));
    })).toMatch(/it reaches 4 mm past it, near \(-4, 5\)/);
  });

  it("says a reach too small to show is under the least shown", () => {
    expect(() => kernel.revolveProfiles(
      [{ outer: { segments: [[-3e-7, 0], [1, 0], [1, 1], [-3e-7, 1]].map((p, i, all) => ({ kind: "line" as const, from: p as P2, to: all[(i + 1) % 4] as P2, curveId: `l${i}` })) }, holes: [], area: 1 } as never],
      { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] }, { origin: [0, 0], direction: [0, 1] }, { start: 0, sweep: 360 },
    )).toThrow(/it reaches under 0\.000001 mm past it, near \(0, (0|1)\)/);
  });
});

describe("surface.revolve", () => {
  // Value: protects=a chain of curves turns into a capless surface, a face per curve, by the angle forms of the solid;
  // a closed full turn stays a surface body unless stays_surface is false (upstream's default); fails_when=caps are
  // added, the faces lose their curve roles, or a closed turn becomes a solid unasked; why_new=T3; seam=revolveSheet.
  it("turns curves into a surface", () => {
    const ops = new PilotCadOps(kernel, solver);
    const sketch = must(ops.sketch.create({ plane: "XY", name: "Profile" }, meta(ops, "the profile"))).feature;
    const l = must(ops.sketch.line({ points: [[5, 0], [10, 0], [10, 10]] }, meta(ops, "an L"))).created!.curves!;
    must(ops.sketch.rectangleTwoPoint({ p0: [20, 0], p1: [25, 10] }, meta(ops, "a box section")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    // The L: a ring of radius 5…10 and a cylinder of radius 10 and height 10.
    const full = must(ops.surface.revolve({ sketch, curves: [...l], axis: "y", name: "Cup" }, meta(ops, "a cup")));
    expectClose(area(ops, "Cup"), 75 * π + 200 * π, 1e-6);
    expect(measures(ops, "Cup").closed).toBe(false);
    expect(topology(ops, full.feature).faces.map((f) => f.role).sort()).toEqual(l.map((c) => `side:${c}`).sort());
    must(ops.surface.revolve({ sketch, curves: [...l], axis: "y", angle: 90, name: "Quarter" }, meta(ops, "a quarter")));
    expectClose(area(ops, "Quarter"), 275 * π / 4, 1e-6);
    must(ops.surface.revolve({ sketch, curves: [...l], axis: "y", angle: 45, symmetric: true, name: "Sym" }, meta(ops, "symmetric")));
    expectClose(measures(ops, "Sym").bbox.max[2], 10 * Math.sin(π / 8), 1e-6);
    // The box section (x 20…25): a closed shell, a surface body by default, a solid with stays_surface false.
    must(ops.surface.revolve({ sketch, profiles: [0], axis: "y", name: "Shell" }, meta(ops, "a shell")));
    expect(measures(ops, "Shell").closed).toBe(false);
    expectClose(area(ops, "Shell"), 2 * π * (25 * 25 - 20 * 20) + 2 * π * 10 * (25 + 20), 1e-6);
    must(ops.surface.revolve({ sketch, profiles: [0], axis: "y", stays_surface: false, name: "Solid" }, meta(ops, "a solid")));
    expectClose(volume(ops, "Solid"), 50 * 22.5 * 2 * π, 1e-6);
    expect(refusal(ops.surface.revolve({ sketch, curves: [...l], axis: "y", to: [0, 5, 10] } as never, meta(ops, "to")))).toMatch(/\/to must be absent/);
    expect(refusal(ops.surface.revolve({ sketch, curves: [...l], axis: "y", whole_curves: false }, meta(ops, "spans")))).toMatch(/whole_curves|face per span/);
    expect(refusal(ops.surface.revolve({ sketch, curves: [...l], axis: { origin: [7, 0, 0], dir: [0, 1, 0] } }, meta(ops, "crossing")))).toMatch(/cross/);
  });
});
