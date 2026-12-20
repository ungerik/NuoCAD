// Step A2 of docs/plans/2026-11-18-extensions-mesh-assemblies.md, "Frames, as upstream at `b01cd951`", stage 1: what a
// step reads from another component is read where the placements put it, live (inv(W(reader)) · W(source), at every
// replay), and the tool a step makes for a body of another component is moved into that body's component before the
// boolean (upstream ToolFrames::install). Bodies stay in their own component's coordinates; world positions are read
// through component.properties of the root, whose bodies' boxes are in the world.

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import type { ComponentPropertiesResult } from "../src/ops/commands/component.properties.js";
import { expectClose, kernel, meta, must, solver } from "./support.js";

function box(ops: PilotCadOps, x0: number, y0: number, w: number, d: number, h: number, name: string): { sketch: string; extrude: string } {
  const sk = must(ops.sketch.create({ plane: "XY" }, meta(ops, `${name} sketch`))).feature;
  must(ops.sketch.rectangleTwoPoint({ p0: [x0, y0], p1: [x0 + w, y0 + d] }, meta(ops, `${name} rect`)));
  must(ops.sketch.finish({}, meta(ops, `${name} finish`)));
  const ex = must(ops.solid.extrude({ sketch: sk, distance: h, name }, meta(ops, `${name} extrude`)));
  return { sketch: sk, extrude: ex.feature };
}

/** A body as the world shows it: its first place's measures from component.properties of the root. */
function world(ops: PilotCadOps, name: string): ComponentPropertiesResult["bodies"][number] {
  const all = must(ops.read("component.properties", { component: "root" })) as ComponentPropertiesResult;
  const b = all.bodies.find((x) => x.name === name);
  if (!b) throw new Error(`no body ${name} in the world: ${all.bodies.map((x) => x.name).join(", ")}`);
  return b;
}

function expectBox(ops: PilotCadOps, name: string, min: readonly number[], max: readonly number[], tol = 1e-6) {
  const b = world(ops, name);
  expectClose(b.bbox.min, min, tol);
  expectClose(b.bbox.max, max, tol);
}

/** A cold replay of the log: what a reopened file shows. */
const cold = (ops: PilotCadOps) => PilotCadOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry));

/** The motor: a component with a 20 × 20 × 10 housing at its origin, placed 100 mm along x; the root active again. */
function movedMotor(translate: [number, number, number] = [100, 0, 0]) {
  const ops = new PilotCadOps(kernel, solver);
  const motor = must(ops.component.create({ name: "Motor" }, meta(ops, "motor component"))).component!;
  const housing = box(ops, 0, 0, 20, 20, 10, "Housing");
  must(ops.occurrence.move({ occurrence: "Motor:1", translate, move_grounded: true }, meta(ops, "move the motor")));
  must(ops.component.activate({ component: "root" }, meta(ops, "back to root")));
  return { ops, motor, housing };
}

describe("frames across components (A2 stage 1, live)", () => {
  it("builds a root bracket on a moved component's face where that face is in the world, and follows a later move", () => {
    // Value: the reproduction of the bug the frames fix: a bracket sketched on a moved motor's top face used to land at
    // the motor's own origin (x 2..8) instead of on the motor (x 102..108).
    const { ops, housing } = movedMotor();
    expectBox(ops, "Housing", [100, 0, 0], [120, 20, 10]);
    const sk = must(ops.sketch.create({ plane: { face: { step: housing.extrude, role: "top" } } }, meta(ops, "bracket on the motor"))).feature;
    must(ops.sketch.rectangleTwoPoint({ p0: [2, 2], p1: [8, 8] }, meta(ops, "bracket outline")));
    must(ops.sketch.finish({}, meta(ops, "bracket finish")));
    must(ops.solid.extrude({ sketch: sk, distance: 4, name: "Bracket" }, meta(ops, "bracket")));
    expectBox(ops, "Bracket", [102, 2, 10], [108, 8, 14]);

    // The motor moves on: the bracket follows on replay (the move rebuilds the sketch and its extrude) and on reopening.
    must(ops.occurrence.move({ occurrence: "Motor:1", translate: [0, 50, 0], move_grounded: true }, meta(ops, "move the motor again")));
    expectBox(ops, "Housing", [100, 50, 0], [120, 70, 10]);
    expectBox(ops, "Bracket", [102, 52, 10], [108, 58, 14]);
    expect(ops.getState().conflicts).toEqual([]);
    expectBox(cold(ops), "Bracket", [102, 52, 10], [108, 58, 14]);
  });

  it("projects a moved component's face and edge into a root sketch where they are in the world", () => {
    // Value: a projection reads another component's geometry through its placement, so a footprint traced from it sits
    // under the part and not at the part's own origin.
    const { ops, housing } = movedMotor();
    const sk = must(ops.sketch.create({ plane: "XY" }, meta(ops, "root sketch"))).feature;
    must(ops.sketch.project({ refs: [{ face: { step: housing.extrude, role: "bottom" } }] }, meta(ops, "project the motor's footprint")));
    must(ops.sketch.finish({}, meta(ops, "finish")));
    must(ops.solid.extrude({ sketch: sk, distance: 3, name: "Footprint" }, meta(ops, "footprint")));
    expectBox(ops, "Footprint", [100, 0, 0], [120, 20, 3]);

    // One edge on its own (the housing's first, along y = 0 from x 0 to 20 in the motor): its ends land where that edge
    // is in the world.
    const edge = ops.getState().steps.find((s) => s.stepId === housing.extrude)!.topology!.edges[0]!;
    expectClose(edge.midpoint, [10, 0, 0], 1e-9);
    const sk2 = must(ops.sketch.create({ plane: "XY" }, meta(ops, "edge sketch"))).feature;
    const made = must(ops.sketch.project({ refs: [{ edge: { step: housing.extrude, role: edge.role } }] }, meta(ops, "project one edge")));
    expect(made.created?.curves.length).toBe(1);
    const ends = ops.sketches().find((s) => s.stepId === sk2)!.points.filter((q) => q.link !== undefined).map((q) => q.pos).sort((a, b) => a[0] - b[0]);
    expect(ends).toHaveLength(2);
    expectClose(ends.flat(), [100, 0, 120, 0], 1e-9);
  });

  it("extrudes a moved component's sketch in the root where that sketch is in the world", () => {
    // Value: a root extrude of another component's sketch builds from the sketch as the placement puts it.
    const { ops, housing } = movedMotor();
    must(ops.solid.extrude({ sketch: housing.sketch, distance: 3, name: "Copy" }, meta(ops, "a root copy of the housing's outline")));
    expectBox(ops, "Copy", [100, 0, 0], [120, 20, 3]);
    must(ops.occurrence.move({ occurrence: "Motor:1", translate: [0, 0, 5], move_grounded: true }, meta(ops, "lift the motor")));
    expectBox(ops, "Copy", [100, 0, 5], [120, 20, 8]);
    expectBox(cold(ops), "Copy", [100, 0, 5], [120, 20, 8]);
  });

  it("cuts and joins a body of a moved component from the root where the root's tool is in the world", () => {
    // Value: a root cut or join that names a body of a moved component works on that body where it stands; the tool is
    // moved into the body's component, so the body keeps its own coordinates and its place in the world.
    const { ops } = movedMotor();
    const slot = must(ops.sketch.create({ plane: "XY" }, meta(ops, "slot sketch"))).feature;
    must(ops.sketch.rectangleTwoPoint({ p0: [104, 4], p1: [108, 8] }, meta(ops, "slot rect")));
    must(ops.sketch.finish({}, meta(ops, "slot finish")));
    must(ops.solid.extrude({ sketch: slot, distance: 10, operation: "cut", targets: ["Housing"] }, meta(ops, "cut the motor from the root")));
    expectClose(world(ops, "Housing").volume_mm3!, 20 * 20 * 10 - 4 * 4 * 10, 1e-6);
    expectBox(ops, "Housing", [100, 0, 0], [120, 20, 10]);

    const tab = must(ops.sketch.create({ plane: "XY" }, meta(ops, "tab sketch"))).feature;
    must(ops.sketch.rectangleTwoPoint({ p0: [120, 0], p1: [125, 5] }, meta(ops, "tab rect")));
    must(ops.sketch.finish({}, meta(ops, "tab finish")));
    must(ops.solid.extrude({ sketch: tab, distance: 10, operation: "join", targets: ["Housing"] }, meta(ops, "join a tab to the motor")));
    expectClose(world(ops, "Housing").volume_mm3!, 20 * 20 * 10 - 4 * 4 * 10 + 5 * 5 * 10, 1e-6);
    expectBox(ops, "Housing", [100, 0, 0], [125, 20, 10]);
    const own = ops.getState().bodies.find((b) => b.name === "Housing")!;
    // In the motor's own coordinates the housing is where its steps built it, with the tab at its side.
    expectClose(own.measures.bbox.min, [0, 0, 0], 1e-6);
    expectClose(own.measures.bbox.max, [25, 20, 10], 1e-6);
    expectClose(world(cold(ops), "Housing").volume_mm3!, 20 * 20 * 10 - 4 * 4 * 10 + 5 * 5 * 10, 1e-6);
  });

  it("combines a root body with a tool body of a moved component where the tool is in the world", () => {
    // Value: solid.combine moves each tool of another component into the target's before the boolean.
    const { ops } = movedMotor();
    box(ops, 110, 0, 20, 20, 10, "Plate");
    must(ops.solid.combine({ target: "Plate", tools: ["Housing"], operation: "cut", keep_tools: true }, meta(ops, "cut the motor out of the plate")));
    expectClose(world(ops, "Plate").volume_mm3!, 10 * 20 * 10, 1e-6);
    expectBox(ops, "Plate", [120, 0, 0], [130, 20, 10]);
    expectBox(ops, "Housing", [100, 0, 0], [120, 20, 10]);
  });

  it("drills a hole from the root into a moved component's body at a world position", () => {
    // Value: a hole's tools and its search for the entry face read the target where its placement puts it.
    const { ops } = movedMotor();
    must(ops.solid.hole({ position: [105, 5, 10], diameter: 6, targets: ["Housing"] }, meta(ops, "a hole through the motor")));
    expectClose(world(ops, "Housing").volume_mm3!, 20 * 20 * 10 - Math.PI * 9 * 10, 1e-4);
    expectBox(ops, "Housing", [100, 0, 0], [120, 20, 10]);
  });

  it("fillets a moved component's body from the root: its edges are its own", () => {
    // Value: a fillet names edges of the body itself, so it needs no move and still rounds the body where it stands.
    const { ops, housing } = movedMotor();
    const before = world(ops, "Housing").volume_mm3!;
    const r = must(ops.solid.fillet({ edges: { all: housing.extrude }, radius: 1 }, meta(ops, "round the motor from the root")));
    expect(ops.getState().steps.find((s) => s.stepId === r.feature)?.status).toBe("ok");
    expect(world(ops, "Housing").volume_mm3!).toBeLessThan(before);
    expectBox(ops, "Housing", [100, 0, 0], [120, 20, 10]);
  });

  it("reads from a component that is placed itself: inv(W(reader)) · W(source)", () => {
    // Value: a reader below the root takes its own placement out too, so its part lands on the other part's face in the
    // world and is kept in its own component's coordinates.
    const { ops, housing } = movedMotor();
    const holder = must(ops.component.create({ name: "Holder" }, meta(ops, "holder component"))).component!;
    must(ops.occurrence.move({ occurrence: "Holder:1", translate: [0, 0, -20], move_grounded: true }, meta(ops, "lower the holder")));
    must(ops.component.activate({ component: holder }, meta(ops, "into the holder")));
    const sk = must(ops.sketch.create({ plane: { face: { step: housing.extrude, role: "top" } } }, meta(ops, "clip on the motor"))).feature;
    must(ops.sketch.rectangleTwoPoint({ p0: [2, 2], p1: [8, 8] }, meta(ops, "clip outline")));
    must(ops.sketch.finish({}, meta(ops, "clip finish")));
    must(ops.solid.extrude({ sketch: sk, distance: 4, name: "Clip" }, meta(ops, "clip")));
    expectBox(ops, "Clip", [102, 2, 10], [108, 8, 14]);
    const own = ops.getState().bodies.find((b) => b.name === "Clip")!;
    expect(own.component).toBe(holder);
    expectClose(own.measures.bbox.min, [102, 2, 30], 1e-6);
    expectBox(cold(ops), "Clip", [102, 2, 10], [108, 8, 14]);
  });

  it("builds what it built before once the placement is back at the origin", () => {
    // Value: with no placement moved the frames change nothing: a motor moved away and back gives the bracket of a motor
    // never moved.
    const { ops, housing } = movedMotor();
    const sk = must(ops.sketch.create({ plane: { face: { step: housing.extrude, role: "top" } } }, meta(ops, "bracket on the motor"))).feature;
    must(ops.sketch.rectangleTwoPoint({ p0: [2, 2], p1: [8, 8] }, meta(ops, "bracket outline")));
    must(ops.sketch.finish({}, meta(ops, "bracket finish")));
    must(ops.solid.extrude({ sketch: sk, distance: 4, name: "Bracket" }, meta(ops, "bracket")));
    must(ops.occurrence.move({ occurrence: "Motor:1", translate: [-100, 0, 0], move_grounded: true }, meta(ops, "the motor back home")));
    expectBox(ops, "Housing", [0, 0, 0], [20, 20, 10]);
    expectBox(ops, "Bracket", [2, 2, 10], [8, 8, 14]);
    expectClose(world(ops, "Bracket").volume_mm3!, 6 * 6 * 4, 1e-6);
  });
});
