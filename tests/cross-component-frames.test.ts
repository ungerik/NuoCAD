// Step A2 of docs/plans/2026-11-18-extensions-mesh-assemblies.md, "Frames, as upstream at `b01cd951`", stage 1: what a
// step reads from another component is read where the placements put it, live (inv(W(reader)) · W(source), at every
// replay), and the tool a step makes for a body of another component is moved into that body's component before the
// boolean (upstream ToolFrames::install). Bodies stay in their own component's coordinates; world positions are read
// through component.properties of the root, whose bodies' boxes are in the world.

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import type { ComponentPropertiesResult } from "../src/ops/commands/component.properties.js";
import { expectClose, kernel, meta, must, refused, solver } from "./support.js";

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

  it("gives a joined tool's thread to the target where the tool's placement puts it, and follows a later move", () => {
    const { ops } = movedMotor();
    must(ops.component.activate({ component: "Motor" }, meta(ops, "into the motor")));
    must(ops.execute("solid.hole", { position: [10, 10, 10], direction: [0, 0, -1], thread: "M6x1", targets: ["Housing"] }, meta(ops, "a tapped hole in it")));
    must(ops.component.activate({ component: "root" }, meta(ops, "back to root")));
    box(ops, 0, 0, 100, 20, 10, "Plate");
    must(ops.solid.combine({ target: "Plate", tools: ["Housing"], operation: "join" }, meta(ops, "join the motor into the plate")));
    const threads = (o: PilotCadOps) => o.getState().threads!.map((t) => [t.body, t.axis_point.map((x) => Math.round(x))]);
    expect(threads(ops)).toEqual([["Plate", [110, 10, 10]]]);
    must(ops.occurrence.move({ occurrence: "Motor:1", translate: [0, 5, 0], move_grounded: true }, meta(ops, "the motor along the plate's end")));
    expect(threads(ops)).toEqual([["Plate", [110, 15, 10]]]);
    expect(threads(cold(ops))).toEqual(threads(ops));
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

  it("cuts a modeled thread from the root into a turned component's body, along the body's own axis", () => {
    // The motor is turned a quarter about X, so its top faces −y in the root: the hole goes in along +y there, and down
    // the housing's own z. By ISO 68-1 an M8 is drilled at its minor diameter, 6.646835 mm, and its groove takes 8.32555
    // mm³ a turn (as in tests/thread.test.ts): eight turns through 10 mm.
    const { ops } = movedMotor();
    must(ops.occurrence.move({ occurrence: "Motor:1", axis: [1, 0, 0], angle: 90, move_grounded: true }, meta(ops, "turn the motor")));
    expectBox(ops, "Housing", [100, -10, 0], [120, 0, 20]);
    must(ops.solid.hole({ position: [110, -10, 10], direction: [0, 1, 0], thread: "M8", modeled: true, targets: ["Housing"] }, meta(ops, "a tapped hole through the motor")));
    expectClose(world(ops, "Housing").volume_mm3!, 20 * 20 * 10 - Math.PI * (6.646835 / 2) ** 2 * 10 - 8 * 8.32555, 1e-6);
    const t = ops.getState().threads!;
    expect(t).toMatchObject([{ body: "Housing", designation: "M8", modeled: true, start: 0 }]);
    expectClose(t[0]!.axis_point, [10, 10, 10], 1e-9);
    expectClose(t[0]!.axis, [0, 0, -1], 1e-9);
    expectClose(t[0]!.end, 10, 1e-9);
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

/** The motor (movedMotor) and a holder, a sibling component of the root placed 50 mm along y, active. A step of the
 *  holder reads the motor below their lowest common component (the root), so it records its frame when made. */
function motorAndHolder() {
  const { ops, motor, housing } = movedMotor();
  const holder = must(ops.component.create({ name: "Holder" }, meta(ops, "holder component"))).component!;
  must(ops.occurrence.move({ occurrence: "Holder:1", translate: [0, 50, 0], move_grounded: true }, meta(ops, "the holder beside the motor")));
  must(ops.component.activate({ component: holder }, meta(ops, "into the holder")));
  return { ops, motor, holder, housing };
}

/** What the log records for a step: the `decided` of its last op or amend entry (an amend's replaces the step's). */
const decidedOf = (ops: PilotCadOps, stepId: string) =>
  (ops.entries().filter((e) => (e.entry as { stepId?: string }).stepId === stepId).at(-1)?.entry as { decided?: Record<string, unknown> } | undefined)?.decided;
const ownBox = (ops: PilotCadOps, name: string) => ops.getState().bodies.find((b) => b.name === name)!.measures.bbox;

describe("frames across components (A2 stage 2, frozen and captured)", () => {
  it("keeps a holder's sketch on the motor's face where it was in the holder when either part moves later", () => {
    // Value: a part built against another part below their common component keeps the placement it was made with
    // (upstream FaceAnchor.placement): moving the motor leaves the clip in the holder, the face's own shape stays live,
    // moving the holder carries the clip with it, and picking the face again takes the placements as they stand then.
    const { ops, housing } = motorAndHolder();
    const sk = must(ops.sketch.create({ plane: { face: { step: housing.extrude, role: "top" } } }, meta(ops, "clip on the motor"))).feature;
    expect(decidedOf(ops, sk)?.["placement"]).toEqual([1, 0, 0, 100, 0, 1, 0, -50, 0, 0, 1, 0]);
    must(ops.sketch.rectangleTwoPoint({ p0: [2, 2], p1: [8, 8] }, meta(ops, "clip outline")));
    must(ops.sketch.finish({}, meta(ops, "clip finish")));
    must(ops.solid.extrude({ sketch: sk, distance: 4, name: "Clip" }, meta(ops, "clip")));
    expectBox(ops, "Clip", [102, 2, 10], [108, 8, 14]);
    expectClose(ownBox(ops, "Clip").min, [102, -48, 10], 1e-6);

    // The motor rises 30 mm: the clip stays where it was in the holder (live, it would rise to z 40).
    must(ops.occurrence.move({ occurrence: "Motor:1", translate: [0, 0, 30], move_grounded: true }, meta(ops, "lift the motor")));
    expectBox(ops, "Housing", [100, 0, 30], [120, 20, 40]);
    expectBox(ops, "Clip", [102, 2, 10], [108, 8, 14]);
    // The face itself stays live: a taller housing raises its top face, and the clip with it, by 5 mm in the holder.
    must(ops.amend(housing.extrude, { distance: 15 }, meta(ops, "taller housing")));
    expectBox(ops, "Clip", [102, 2, 15], [108, 8, 19]);
    // The holder moves: the clip goes with it.
    must(ops.occurrence.move({ occurrence: "Holder:1", translate: [0, 0, 5], move_grounded: true }, meta(ops, "lift the holder")));
    expectBox(ops, "Clip", [102, 2, 20], [108, 8, 24]);
    expectClose(ownBox(ops, "Clip").min, [102, -48, 15], 1e-6);
    expectBox(cold(ops), "Clip", [102, 2, 20], [108, 8, 24]);

    // Picking the face again records the placements as they stand now: the clip sits on the housing's top (z 45) again.
    must(ops.amend(sk, { plane: { face: { step: housing.extrude, role: "top" } } }, meta(ops, "pick the top face again")));
    expect(decidedOf(ops, sk)?.["placement"]).toEqual([1, 0, 0, 100, 0, 1, 0, -50, 0, 0, 1, 25]);
    expectBox(ops, "Clip", [102, 2, 45], [108, 8, 49]);
    expectBox(cold(ops), "Clip", [102, 2, 45], [108, 8, 49]);
  });

  it("extrudes the motor's sketch in the holder through the holder's captured frame: the body follows the motor", () => {
    // Value: upstream Feature::profile_frame: the extrude records the holder's transform in the root when made and reads
    // the sketch through inv(captured) · (the motor in the root, live), so moving the motor moves the body and moving
    // the holder carries it rigidly with the holder.
    const { ops, housing } = motorAndHolder();
    const pad = must(ops.solid.extrude({ sketch: housing.sketch, distance: 3, name: "Pad" }, meta(ops, "a pad under the motor"))).feature;
    expect(decidedOf(ops, pad)?.["profile_frame"]).toEqual([1, 0, 0, 0, 0, 1, 0, 50, 0, 0, 1, 0]);
    expectBox(ops, "Pad", [100, 0, 0], [120, 20, 3]);
    expectClose(ownBox(ops, "Pad").min, [100, -50, 0], 1e-6);

    // inv(T(0, 50, 0)) · T(100, 0, 30) = T(100, -50, 30): the pad rises with the motor.
    must(ops.occurrence.move({ occurrence: "Motor:1", translate: [0, 0, 30], move_grounded: true }, meta(ops, "lift the motor")));
    expectBox(ops, "Pad", [100, 0, 30], [120, 20, 33]);
    // The holder rises 5 mm: the captured frame keeps the pad's place in the holder, so the world sees it 5 mm higher.
    must(ops.occurrence.move({ occurrence: "Holder:1", translate: [0, 0, 5], move_grounded: true }, meta(ops, "lift the holder")));
    expectClose(ownBox(ops, "Pad").min, [100, -50, 30], 1e-6);
    expectBox(ops, "Pad", [100, 0, 35], [120, 20, 38]);
    expectBox(cold(ops), "Pad", [100, 0, 35], [120, 20, 38]);
  });

  it("reads a holder's projection of the motor's body live and keeps its extrude To the motor's face as picked", () => {
    // Value: as upstream: a projection of another component's body geometry is read between the placements at every
    // rebuild (LinkPlacement; it records nothing), while an extrude To another component's face pins that component
    // where it stood at the pick (PickedPlacement).
    const { ops, housing } = motorAndHolder();
    const sk = must(ops.sketch.create({ plane: "XY" }, meta(ops, "holder sketch"))).feature;
    const projected = must(ops.sketch.project({ refs: [{ face: { step: housing.extrude, role: "bottom" } }] }, meta(ops, "project the motor's footprint")));
    expect(decidedOf(ops, projected.feature)?.["placements"]).toBeUndefined();
    must(ops.sketch.finish({}, meta(ops, "finish")));
    const shadow = must(ops.solid.extrude({ sketch: sk, to: { face: { step: housing.extrude, role: "top" } }, name: "Shadow" }, meta(ops, "up to the motor's top"))).feature;
    expect(decidedOf(ops, shadow)?.["to_placement"]).toEqual([1, 0, 0, 100, 0, 1, 0, -50, 0, 0, 1, 0]);
    expectBox(ops, "Shadow", [100, 0, 0], [120, 20, 10]);

    // The footprint follows the motor 10 mm along x; the To face stays where it was picked (live, it would reach z 40).
    must(ops.occurrence.move({ occurrence: "Motor:1", translate: [10, 0, 30], move_grounded: true }, meta(ops, "move the motor")));
    expectBox(ops, "Shadow", [110, 0, 0], [130, 20, 10]);
    expectBox(cold(ops), "Shadow", [110, 0, 0], [130, 20, 10]);
  });

  it("keeps a holder's projection of the motor's sketch where it was picked", () => {
    // Value: upstream Link.sketch_placements: a reference to another component's sketch, projected into a sketch outside
    // the root, keeps the placement it was picked at, so a later move of the motor leaves the projected line alone.
    const { ops, housing } = motorAndHolder();
    const line = ops.sketches().find((k) => k.stepId === housing.sketch)!.curves[0]!.id;
    const sk = must(ops.sketch.create({ plane: "XY" }, meta(ops, "holder sketch"))).feature;
    const projected = must(ops.sketch.project({ refs: [{ sketch: housing.sketch, curve: line }] }, meta(ops, "project a line of the motor's sketch")));
    expect(decidedOf(ops, projected.feature)?.["placements"]).toEqual([[1, 0, 0, 100, 0, 1, 0, -50, 0, 0, 1, 0]]);
    const ends = () => ops.sketches().find((k) => k.stepId === sk)!.points.filter((q) => q.link !== undefined).map((q) => q.pos);
    const before = ends();
    expect(before).toHaveLength(2);
    for (const q of before) expect(q[0]).toBeGreaterThanOrEqual(100 - 1e-9);
    must(ops.sketch.finish({}, meta(ops, "finish")));
    must(ops.occurrence.move({ occurrence: "Motor:1", translate: [10, 0, 0], move_grounded: true }, meta(ops, "move the motor")));
    expectClose(ends().flat(), before.flat(), 1e-9);
    expectClose(cold(ops).sketches().find((k) => k.stepId === sk)!.points.filter((q) => q.link !== undefined).flatMap((q) => q.pos), before.flat(), 1e-9);
  });

  it("freezes a parent's sketch on its child's face: only the root reads live", () => {
    // Value: upstream captures a face anchor for every author but the root (`author != 0`), a parent reading its child
    // included, so moving the child within the parent later leaves the parent's clip where it was.
    const ops = new PilotCadOps(kernel, solver);
    const frame = must(ops.component.create({ name: "Frame" }, meta(ops, "frame component"))).component!;
    must(ops.component.create({ name: "Motor", parent: frame }, meta(ops, "a motor in the frame")));
    const housing = box(ops, 0, 0, 20, 20, 10, "Housing");
    must(ops.occurrence.move({ occurrence: "Motor:1", translate: [100, 0, 0], move_grounded: true }, meta(ops, "place the motor in the frame")));
    must(ops.component.activate({ component: frame }, meta(ops, "into the frame")));
    const sk = must(ops.sketch.create({ plane: { face: { step: housing.extrude, role: "top" } } }, meta(ops, "clip on the motor"))).feature;
    expect(decidedOf(ops, sk)?.["placement"]).toEqual([1, 0, 0, 100, 0, 1, 0, 0, 0, 0, 1, 0]);
    must(ops.sketch.rectangleTwoPoint({ p0: [2, 2], p1: [8, 8] }, meta(ops, "clip outline")));
    must(ops.sketch.finish({}, meta(ops, "clip finish")));
    must(ops.solid.extrude({ sketch: sk, distance: 4, name: "Clip" }, meta(ops, "clip")));
    expectBox(ops, "Clip", [102, 2, 10], [108, 8, 14]);
    must(ops.occurrence.move({ occurrence: "Motor:1", translate: [0, 0, 30], move_grounded: true }, meta(ops, "lift the motor in the frame")));
    expectBox(ops, "Housing", [100, 0, 30], [120, 20, 40]);
    expectBox(ops, "Clip", [102, 2, 10], [108, 8, 14]);
    expectBox(cold(ops), "Clip", [102, 2, 10], [108, 8, 14]);
  });

  it("reads live from the root, except an extrude's To pick, which pins the other component as upstream", () => {
    // Value: the root's sketch on a face and its extrude of another component's sketch record nothing and follow the
    // placements (stage 1); its To pick records the motor's placement (upstream pin_picked_placements_in has no root
    // exception), so a later move of the motor does not stretch the root's body.
    const { ops, housing } = movedMotor();
    const sk = must(ops.sketch.create({ plane: { face: { step: housing.extrude, role: "top" } } }, meta(ops, "root bracket"))).feature;
    expect(decidedOf(ops, sk)?.["placement"]).toBeUndefined();
    must(ops.sketch.rectangleTwoPoint({ p0: [2, 2], p1: [8, 8] }, meta(ops, "bracket outline")));
    must(ops.sketch.finish({}, meta(ops, "bracket finish")));
    const copy = must(ops.solid.extrude({ sketch: housing.sketch, distance: 3, name: "Copy" }, meta(ops, "root copy"))).feature;
    expect(decidedOf(ops, copy)?.["profile_frame"]).toBeUndefined();

    const base = must(ops.sketch.create({ plane: "XY" }, meta(ops, "root base"))).feature;
    must(ops.sketch.rectangleTwoPoint({ p0: [130, 0], p1: [140, 10] }, meta(ops, "post outline")));
    must(ops.sketch.finish({}, meta(ops, "base finish")));
    const post = must(ops.solid.extrude({ sketch: base, to: { face: { step: housing.extrude, role: "top" } }, name: "Post" }, meta(ops, "a post as tall as the motor"))).feature;
    expect(decidedOf(ops, post)?.["to_placement"]).toEqual([1, 0, 0, 100, 0, 1, 0, 0, 0, 0, 1, 0]);
    expectBox(ops, "Post", [130, 0, 0], [140, 10, 10]);
    must(ops.occurrence.move({ occurrence: "Motor:1", translate: [0, 0, 30], move_grounded: true }, meta(ops, "lift the motor")));
    expectBox(ops, "Copy", [100, 0, 30], [120, 20, 33]);
    expectBox(ops, "Post", [130, 0, 0], [140, 10, 10]);
    expectBox(cold(ops), "Post", [130, 0, 0], [140, 10, 10]);
  });
});

/** The motor of movedMotor placed a second time, by occurrence.copy 50 mm along y from the first: Motor:2 at
 *  [100, 50, 0]. */
function twoMotors() {
  const { ops, motor, housing } = movedMotor();
  const copy = must(ops.occurrence.copy({ component: "Motor", translate: [0, 50, 0] }, meta(ops, "a second motor"))).occurrence!;
  return { ops, motor, housing, copy };
}

/** A root sketch on the housing's top face (`path`: which motor), a 6 × 6 bracket on it, extruded 4. */
function bracketOn(ops: PilotCadOps, housing: { extrude: string }, path?: string[]) {
  const sk = must(ops.sketch.create({ plane: { face: { step: housing.extrude, role: "top" }, ...(path ? { path } : {}) } }, meta(ops, "bracket on a motor"))).feature;
  must(ops.sketch.rectangleTwoPoint({ p0: [2, 2], p1: [8, 8] }, meta(ops, "bracket outline")));
  must(ops.sketch.finish({}, meta(ops, "bracket finish")));
  must(ops.solid.extrude({ sketch: sk, distance: 4, name: "Bracket" }, meta(ops, "bracket")));
  return sk;
}

describe("frames across components (A2 stage 3: placements, paths, picks)", () => {
  it("sketches on the placement a face plane's path names, and on the first placement without one", () => {
    // Value: upstream FaceAnchor.path: a face of a part placed twice is read at the placement the path names, so a
    // bracket on the second motor lands on that motor (y 52..58), and one without a path on the first (y 2..8).
    const { ops, housing, copy } = twoMotors();
    bracketOn(ops, housing, [copy]);
    expectBox(ops, "Bracket", [102, 52, 10], [108, 58, 14]);
    // The second motor moves: the root's bracket follows it, live, and on reopening.
    must(ops.occurrence.move({ occurrence: "Motor:2", translate: [0, 0, 5] }, meta(ops, "lift the second motor")));
    expectBox(ops, "Bracket", [102, 52, 15], [108, 58, 19]);
    expectBox(cold(ops), "Bracket", [102, 52, 15], [108, 58, 19]);

    const first = twoMotors();
    bracketOn(first.ops, first.housing);
    expectBox(first.ops, "Bracket", [102, 2, 10], [108, 8, 14]);
  });

  it("projects the placement a reference's path names", () => {
    // Value: upstream's `path` beside a Project reference (LinkPlacement.source): the footprint of the second motor.
    const { ops, housing, copy } = twoMotors();
    const sk = must(ops.sketch.create({ plane: "XY" }, meta(ops, "root sketch"))).feature;
    must(ops.sketch.project({ refs: [{ face: { step: housing.extrude, role: "bottom" }, path: [copy] }] }, meta(ops, "the second motor's footprint")));
    must(ops.sketch.finish({}, meta(ops, "finish")));
    must(ops.solid.extrude({ sketch: sk, distance: 3, name: "Footprint" }, meta(ops, "footprint")));
    expectBox(ops, "Footprint", [100, 50, 0], [120, 70, 3]);
  });

  it("carries a sketch and a projection along when the placement they read moves into another component", () => {
    // Value: upstream reparent_carries_a_projection_link_to_the_moved_placement (#34963) and its face anchors: the paths
    // of a sketch on the second motor's face and of a projection of it run through its new place, so nothing moves and
    // both keep following it. Before, the sketch failed ("the placement no longer exists") and its body was gone.
    const { ops, housing, copy } = twoMotors();
    const onTop = bracketOn(ops, housing, [copy]);
    const sk = must(ops.sketch.create({ plane: "XY" }, meta(ops, "root sketch"))).feature;
    must(ops.sketch.project({ refs: [{ face: { step: housing.extrude, role: "bottom" }, path: [copy] }] }, meta(ops, "the second motor's footprint")));
    must(ops.sketch.finish({}, meta(ops, "finish")));
    must(ops.solid.extrude({ sketch: sk, distance: 3, name: "Footprint" }, meta(ops, "footprint")));
    const rig = must(ops.component.create({ name: "Rig", transform: [0, -1, 0, 7, 1, 0, 0, -3, 0, 0, 1, 2] }, meta(ops, "a rig, turned"))).component!;
    must(ops.component.activate({ component: "root" }, meta(ops, "back to root")));
    const steps = ops.getState().steps.length;

    const moved = must(ops.occurrence.reparent({ occurrence: "Motor:2", parent: "Rig" }, meta(ops, "the second motor into the rig")));
    expect([moved.feature, moved.occurrence, moved.warnings, moved.removed_bodies]).toEqual([copy, copy, [], []]);
    const stands = (o: PilotCadOps, z: number) => {
      expect(o.getState().steps.filter((s) => s.status !== "ok")).toEqual([]);
      expect(o.foldedSteps().find((s) => s.stepId === onTop)!.params["plane"]).toEqual({ face: { step: housing.extrude, role: "top" }, path: [rig, copy] });
      expectBox(o, "Bracket", [102, 52, 10 + z], [108, 58, 14 + z]);
      expectBox(o, "Footprint", [100, 50, 0], [120, 70, 3]);
    };
    stands(ops, 0);
    stands(cold(ops), 0);
    must(ops.occurrence.move({ occurrence: "Rig:1", translate: [0, 0, 5], move_grounded: true }, meta(ops, "lift the rig")));
    stands(ops, 5);
    must(ops.edit.undo(meta(ops, "the rig down again")));

    // One undo takes the move and the paths back.
    must(ops.edit.undo(meta(ops, "undo the move")));
    expect(ops.getState().steps.length).toBe(steps);
    expect(ops.foldedSteps().find((s) => s.stepId === onTop)!.params["plane"]).toEqual({ face: { step: housing.extrude, role: "top" }, path: [copy] });
    expectBox(ops, "Bracket", [102, 52, 10], [108, 58, 14]);
    must(ops.edit.redo(meta(ops, "redo it")));
    stands(ops, 0);
    // And out again, to the design.
    must(ops.occurrence.reparent({ occurrence: "Motor:2", parent: "root" }, meta(ops, "back into the design")));
    expect(ops.foldedSteps().find((s) => s.stepId === onTop)!.params["plane"]).toEqual({ face: { step: housing.extrude, role: "top" }, path: [copy] });
    expectBox(ops, "Bracket", [102, 52, 10], [108, 58, 14]);
  });

  it("keeps the frame a component's pick froze when the placement it names moves into another component", () => {
    // Value: a frozen pick stays where it was made (stage 2's `placement`) though the motor was moved since: the reparent
    // rewrites its path and does not pick it again.
    const { ops, housing, copy } = twoMotors();
    const holder = must(ops.component.create({ name: "Holder" }, meta(ops, "holder component"))).component!;
    must(ops.component.activate({ component: holder }, meta(ops, "into the holder")));
    const clip = bracketOn(ops, housing, [copy]);
    const was = decidedOf(ops, clip);
    expect(was?.["placement"]).toEqual([1, 0, 0, 100, 0, 1, 0, 50, 0, 0, 1, 0]);
    must(ops.component.activate({ component: "root" }, meta(ops, "back to root")));
    must(ops.occurrence.move({ occurrence: "Motor:2", translate: [0, 0, 40] }, meta(ops, "lift the second motor")));
    expectBox(ops, "Bracket", [102, 52, 10], [108, 58, 14]);
    must(ops.component.create({ name: "Rig" }, meta(ops, "a rig")));
    must(ops.component.activate({ component: "root" }, meta(ops, "back to root again")));
    must(ops.occurrence.reparent({ occurrence: "Motor:2", parent: "Rig" }, meta(ops, "the second motor into the rig")));
    expect(decidedOf(ops, clip)).toEqual(was);
    expectBox(ops, "Bracket", [102, 52, 10], [108, 58, 14]);
    expectBox(cold(ops), "Bracket", [102, 52, 10], [108, 58, 14]);
  });

  it("keeps a body made from another component's sketch in place when the common component changes", () => {
    // Value: upstream component_reparent.rs `rebased_frames`: the frame an extrude recorded is the one in the lowest
    // component holding it and its sketch; a move into a turned rig changes that component, and the body stands still.
    const { ops, housing } = movedMotor();
    const holder = must(ops.component.create({ name: "Holder", transform: [1, 0, 0, 0, 0, 1, 0, 40, 0, 0, 1, 0] }, meta(ops, "holder component"))).component!;
    must(ops.component.activate({ component: holder }, meta(ops, "into the holder")));
    const copy = must(ops.solid.extrude({ sketch: housing.sketch, distance: 3, name: "Copy" }, meta(ops, "the motor's outline again"))).feature;
    expect(decidedOf(ops, copy)?.["profile_frame"]).toBeDefined();
    must(ops.component.activate({ component: "root" }, meta(ops, "back to root")));
    must(ops.component.create({ name: "Rig", transform: [0, -1, 0, 7, 1, 0, 0, -3, 0, 0, 1, 2] }, meta(ops, "a rig, turned")));
    must(ops.component.activate({ component: "root" }, meta(ops, "back to root again")));
    const at = world(ops, "Copy").bbox;
    must(ops.occurrence.reparent({ occurrence: "Motor:1", parent: "Rig" }, meta(ops, "the motor into the rig")));
    must(ops.occurrence.reparent({ occurrence: "Holder:1", parent: "Rig" }, meta(ops, "the holder into the rig")));
    for (const o of [ops, cold(ops)]) expectBox(o, "Copy", at.min, at.max);
  });

  it("refuses to move a placement into another component where a step would no longer build, and changes nothing", () => {
    // Value: upstream "moving {} would break {}": a part joined into the plate, moved into a frame placed twice, would
    // take all of its placements away; the refusal names the step and the log stays as it was.
    const { ops } = movedMotor();
    const frame = must(ops.component.create({ name: "Frame" }, meta(ops, "a frame"))).component!;
    must(ops.component.activate({ component: "root" }, meta(ops, "back to root")));
    must(ops.occurrence.copy({ component: "Frame", translate: [0, 200, 0] }, meta(ops, "a second frame")));
    box(ops, 90, -10, 40, 40, 5, "Plate");
    const join = must(ops.solid.combine({ target: "Plate", tools: ["Housing"], operation: "join" }, meta(ops, "join the motor into the plate")));
    expect(join.evaluation?.status).toBe("ok");
    const [entries, at] = [ops.entries().length, world(ops, "Plate").bbox];
    const no = refused(ops.occurrence.reparent({ occurrence: "Motor:1", parent: "Frame", parent_path: [frame] }, meta(ops, "the motor into the frame")), "BadParams");
    expect(no.what).toMatch(new RegExp(`moving Motor:1 would break step ${join.feature} \\(solid\\.combine\\)`));
    expect(ops.entries().length).toBe(entries);
    expectBox(ops, "Plate", at.min, at.max);
  });

  it("freezes a component's pick at the placement its path names", () => {
    // Value: the frame a sketch outside the root records (stage 2's `placement`) is taken from the placement the path
    // names: the holder (at [0, 50, 0]) on the second motor (at [100, 50, 0]) records [100, 0, 0], on the first
    // [100, -50, 0].
    const { ops, housing, copy } = twoMotors();
    const holder = must(ops.component.create({ name: "Holder" }, meta(ops, "holder component"))).component!;
    must(ops.occurrence.move({ occurrence: "Holder:1", translate: [0, 50, 0], move_grounded: true }, meta(ops, "the holder beside the motors")));
    must(ops.component.activate({ component: holder }, meta(ops, "into the holder")));
    const second = must(ops.sketch.create({ plane: { face: { step: housing.extrude, role: "top" }, path: [copy] } }, meta(ops, "clip on the second motor"))).feature;
    expect(decidedOf(ops, second)?.["placement"]).toEqual([1, 0, 0, 100, 0, 1, 0, 0, 0, 0, 1, 0]);
    must(ops.sketch.finish({}, meta(ops, "finish")));
    const first = must(ops.sketch.create({ plane: { face: { step: housing.extrude, role: "top" } } }, meta(ops, "clip on the first motor"))).feature;
    expect(decidedOf(ops, first)?.["placement"]).toEqual([1, 0, 0, 100, 0, 1, 0, -50, 0, 0, 1, 0]);
  });

  it("refuses a path that names no placement of the face's part, with BadParams naming it", () => {
    // Value: upstream placement_frame and component_frame refuse a placement that is not there and one of another
    // component; nothing lands.
    const { ops, housing } = twoMotors();
    const holder = must(ops.component.create({ name: "Holder" }, meta(ops, "holder component"))).component!;
    must(ops.component.activate({ component: "root" }, meta(ops, "back to root")));
    const rev = ops.getState().revision;
    const plane = (path: string[]) => ({ plane: { face: { step: housing.extrude, role: "top" }, path } });
    const gone = refused(ops.sketch.create(plane(["nowhere"]), meta(ops, "an unknown placement")), "BadParams");
    expect(gone.what).toMatch(/\/plane\/path/);
    expect(gone.what).toMatch(/no longer exists/);
    expect(refused(ops.sketch.create(plane([holder]), meta(ops, "the holder's placement")), "BadParams").what).toMatch(/belongs to another component/);
    expect(refused(ops.sketch.create({ plane: { face: { step: housing.extrude, role: "top" }, path: [] } }, meta(ops, "an empty path")), "BadParams").what).toMatch(/\/plane\/face/);
    expect(ops.getState().revision).toBe(rev);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "root sketch")));
    expect(refused(ops.sketch.project({ refs: [{ face: { step: housing.extrude, role: "bottom" }, path: [holder] }] }, meta(ops, "the holder's footprint")), "BadParams").what).toMatch(/\/refs\/0\/path/);
  });

  it("refuses a combine that would consume a part placed more than once, as upstream", () => {
    // Value: upstream Combine: consuming the first placement's body deletes every other placement silently, so it is
    // refused with upstream's reason; keeping the tools is fine.
    const { ops } = twoMotors();
    box(ops, 90, -10, 40, 40, 5, "Plate");
    // As other combines NuoCAD cannot build, the step lands unbuildable, with upstream's evaluation error.
    const r = must(ops.solid.combine({ target: "Plate", tools: ["Housing"], operation: "join" }, meta(ops, "join the motor into the plate")));
    expect(r.evaluation?.status).toBe("failed");
    expect(ops.getState().steps.find((s) => s.stepId === r.feature)?.error).toMatch(/`Housing` is placed more than once, and combining it would remove all of its placements: keep the tools/);
    const kept = must(ops.solid.combine({ target: "Plate", tools: ["Housing"], operation: "join", keep_tools: true }, meta(ops, "join a copy of the motor")));
    expect(kept.evaluation?.status).toBe("ok");
  });

  it("reads a mirrored placement where the mirror puts it", () => {
    // Value: upstream re-places a mirrored occurrence after an evaluation and evaluates again (follow_mirrors), so a
    // bracket on the mirrored motor's face lands on the mirror image (x -118..-112), not where the mirror stood
    // before it was resolved (the identity: x 2..8).
    const { ops, housing } = movedMotor();
    const mirror = must(ops.component.mirror({ components: ["Motor:1"], plane: "YZ" }, meta(ops, "a mirrored motor"))).placements![0]!.occurrence;
    const placed = (must(ops.read("component.properties", { component: "root" })) as ComponentPropertiesResult).bodies.filter((b) => b.name.startsWith("Housing"));
    expect(placed.map((b) => b.bbox.min[0])).toEqual([100, -120]);
    bracketOn(ops, housing, [mirror]);
    expectBox(ops, "Bracket", [-118, 2, 10], [-112, 8, 14]);
    expectBox(cold(ops), "Bracket", [-118, 2, 10], [-112, 8, 14]);
    // The source moves: the mirror follows it, and the bracket follows the mirror.
    must(ops.occurrence.move({ occurrence: "Motor:1", translate: [0, 30, 0], move_grounded: true }, meta(ops, "move the source motor")));
    expectBox(ops, "Bracket", [-118, 32, 10], [-112, 38, 14]);
  });

  it("takes a component's first placement in the log, not the shallowest", () => {
    // Value: upstream component_transform goes through the component's first occurrence in the design's order: a later
    // copy into the root does not become the motor's frame, so a root bracket on the motor stays on the one in the frame.
    const ops = new PilotCadOps(kernel, solver);
    const frame = must(ops.component.create({ name: "Frame" }, meta(ops, "frame component"))).component!;
    must(ops.occurrence.move({ occurrence: "Frame:1", translate: [0, 0, 50], move_grounded: true }, meta(ops, "lift the frame")));
    must(ops.component.create({ name: "Motor", parent: frame }, meta(ops, "a motor in the frame")));
    const housing = box(ops, 0, 0, 20, 20, 10, "Housing");
    must(ops.component.activate({ component: "root" }, meta(ops, "back to root")));
    must(ops.occurrence.copy({ component: "Motor", parent: "root", translate: [200, 0, 0] }, meta(ops, "a motor in the root")));
    bracketOn(ops, housing);
    expectBox(ops, "Bracket", [2, 2, 60], [8, 8, 64]);
  });

  it("picks a To point on a moved component's body where its placement puts it", () => {
    // Value: an extrude's To point on another component's body is found on that body where it stands in the world,
    // and recorded as its face (upstream's pickers look at the world), not as a bare point beside the part.
    const { ops, housing } = movedMotor();
    const base = must(ops.sketch.create({ plane: "XY" }, meta(ops, "root base"))).feature;
    must(ops.sketch.rectangleTwoPoint({ p0: [130, 0], p1: [140, 10] }, meta(ops, "post outline")));
    must(ops.sketch.finish({}, meta(ops, "base finish")));
    const post = must(ops.solid.extrude({ sketch: base, to: [110, 10, 10], name: "Post" }, meta(ops, "a post up to the motor's top"))).feature;
    const made = ops.entries().map((e) => e.entry as { stepId?: string; params?: Record<string, unknown> }).find((e) => e.stepId === post)!;
    expect(made.params?.["to"]).toEqual({ face: { step: housing.extrude, role: "top" } });
    expectBox(ops, "Post", [130, 0, 0], [140, 10, 10]);
  });
});

/** The XZ plane with its y up world Z, as sweep.test.ts draws its paths. */
const XZ_UP = { origin: [0, 0, 0], x_dir: [1, 0, 0], y_dir: [0, 0, 1] };

/** The motor of movedMotor with what `draw` adds in it (a path, a profile) before it is moved 100 mm along x; the root
 *  active again. */
function motorWith<T>(draw: (ops: PilotCadOps) => T) {
  const ops = new PilotCadOps(kernel, solver);
  must(ops.component.create({ name: "Motor" }, meta(ops, "motor component")));
  const made = draw(ops);
  must(ops.occurrence.move({ occurrence: "Motor:1", translate: [100, 0, 0], move_grounded: true }, meta(ops, "move the motor")));
  must(ops.component.activate({ component: "root" }, meta(ops, "back to root")));
  return { ops, ...made };
}

/** A finished sketch on `plane` with one polyline through `points`: its step id and its curves. */
function polyline(ops: PilotCadOps, plane: unknown, points: [number, number][], closed = false): { sketch: string; curves: string[] } {
  const sketch = must(ops.sketch.create({ plane: plane as "XY" }, meta(ops, "a sketch"))).feature;
  const l = must(ops.sketch.line({ points, ...(closed ? { closed } : {}) }, meta(ops, "a polyline")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  return { sketch, curves: l.created!.curves! };
}

/** The motor carrying a cable route: a line 40 mm along its x axis. */
const routedMotor = () => motorWith((ops) => ({ route: polyline(ops, "XY", [[0, 0], [40, 0]]) }));

describe("frames across components (A2 stage 5: pipes and sweeps)", () => {
  it("pipes along a moved component's path sketch from the root, and follows the component when it moves", () => {
    // Value: a root pipe reads another component's path where the placement puts it (upstream path_in_frame), so the
    // cable runs along the motor (x 100..140) and follows every later move, live and on reopening.
    const { ops, route } = routedMotor();
    must(ops.solid.pipe({ path_sketch: route.sketch, path: route.curves, diameter: 4, name: "Cable" }, meta(ops, "a cable along the motor")));
    expectBox(ops, "Cable", [100, -2, -2], [140, 2, 2]);
    must(ops.occurrence.move({ occurrence: "Motor:1", translate: [0, 50, 0], move_grounded: true }, meta(ops, "move the motor again")));
    expectBox(ops, "Cable", [100, 48, -2], [140, 52, 2]);
    expect(ops.getState().conflicts).toEqual([]);
    expectBox(cold(ops), "Cable", [100, 48, -2], [140, 52, 2]);
  });

  it("pipes along the motor's path from a placed holder through the frame it records", () => {
    // Value: upstream Feature::profile_frame for a pipe's path sketch (constructor_profile_sketch): the holder's
    // transform in the root is recorded when the pipe is made, so the cable follows the motor and keeps its place in
    // the holder when the holder moves (read live, the move would leave it on the motor).
    const { ops, route } = routedMotor();
    const holder = must(ops.component.create({ name: "Holder" }, meta(ops, "holder component"))).component!;
    must(ops.occurrence.move({ occurrence: "Holder:1", translate: [0, 50, 0], move_grounded: true }, meta(ops, "the holder beside the motor")));
    must(ops.component.activate({ component: holder }, meta(ops, "into the holder")));
    const cable = must(ops.solid.pipe({ path_sketch: route.sketch, path: route.curves, diameter: 4, name: "Cable" }, meta(ops, "a cable in the holder"))).feature;
    expect(decidedOf(ops, cable)?.["profile_frame"]).toEqual([1, 0, 0, 0, 0, 1, 0, 50, 0, 0, 1, 0]);
    expect(ops.getState().bodies.find((b) => b.name === "Cable")!.component).toBe(holder);
    expectBox(ops, "Cable", [100, -2, -2], [140, 2, 2]);

    must(ops.occurrence.move({ occurrence: "Motor:1", translate: [0, 0, 30], move_grounded: true }, meta(ops, "lift the motor")));
    expectBox(ops, "Cable", [100, -2, 28], [140, 2, 32]);
    must(ops.occurrence.move({ occurrence: "Holder:1", translate: [0, 0, 5], move_grounded: true }, meta(ops, "lift the holder")));
    expectClose(ownBox(ops, "Cable").min, [100, -52, 28], 1e-6);
    expectBox(ops, "Cable", [100, -2, 33], [140, 2, 37]);
    expectBox(cold(ops), "Cable", [100, -2, 33], [140, 2, 37]);
  });

  it("cuts a moved component's body with a root pipe that names it, though the root has no body", () => {
    // Value: a pipe's named target may be another component's body (upstream reads targets across components), so
    // the root needs no body of its own for the cut, and the tool is moved into the motor before the boolean.
    const { ops } = movedMotor();
    const bore = polyline(ops, { origin: [0, 0, 5], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }, [[95, 10], [125, 10]]);
    must(ops.solid.pipe({ path_sketch: bore.sketch, path: bore.curves, diameter: 4, operation: "cut", targets: ["Housing"] }, meta(ops, "a bore through the motor")));
    expectClose(world(ops, "Housing").volume_mm3!, 20 * 20 * 10 - Math.PI * 4 * 20, 1e-4);
    expectBox(ops, "Housing", [100, 0, 0], [120, 20, 10]);
  });

  it("cuts a component's body again when the component moves under a root coil, pipe, sweep, revolve or loft", () => {
    // Value: these steps kept what they had built when the body they cut moved: their memo keys left the placement out.
    const tools: Record<string, (ops: PilotCadOps) => unknown> = {
      coil: (ops) => must(ops.solid.coil({ base: [110, 10, 2], diameter: 8, section_size: 2, revolutions: 2, pitch: 3, operation: "cut", targets: ["Housing"] }, meta(ops, "a coil"))),
      pipe: (ops) => {
        const at = polyline(ops, { origin: [0, 0, 5], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }, [[95, 10], [125, 10]]);
        return must(ops.solid.pipe({ path_sketch: at.sketch, path: at.curves, diameter: 4, operation: "cut", targets: ["Housing"] }, meta(ops, "a bore")));
      },
      sweep: (ops) => {
        const square = polyline(ops, "XY", [[105, 5], [115, 5], [115, 15], [105, 15]], true), up = polyline(ops, XZ_UP, [[110, 0], [110, 6]]);
        return must(ops.solid.sweep({ sketch: square.sketch, path_sketch: up.sketch, path: up.curves, operation: "cut", targets: ["Housing"] }, meta(ops, "a pocket")));
      },
      revolve: (ops) => {
        const half = polyline(ops, XZ_UP, [[0, 0], [110, 0], [110, 4], [0, 4]], true);
        return must(ops.solid.revolve({ sketch: half.sketch, axis: "Z", operation: "cut", targets: ["Housing"] }, meta(ops, "a round step")));
      },
      loft: (ops) => {
        const [a, b] = [0, 6].map((z) => polyline(ops, { origin: [0, 0, z], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }, [[105, 5], [115, 5], [115, 15], [105, 15]], true));
        return must(ops.solid.loft({ sections: [{ sketch: a!.sketch }, { sketch: b!.sketch }], operation: "cut", targets: ["Housing"] } as never, meta(ops, "a lofted pocket")));
      },
    };
    for (const [name, tool] of Object.entries(tools)) {
      const { ops } = movedMotor();
      box(ops, -50, -50, 5, 5, 5, "Base"); // a revolve or a loft cuts only while the root has a body too
      tool(ops);
      const before = world(ops, "Housing").volume_mm3!;
      expect(before, name).toBeLessThan(3990);
      must(ops.occurrence.move({ occurrence: "Motor:1", translate: [12, 0, 0], move_grounded: true }, meta(ops, "move the motor")));
      const after = world(ops, "Housing").volume_mm3!;
      expect(after, name).toBeGreaterThan(before + 1);
      expect(after, name).toBeCloseTo(world(cold(ops), "Housing").volume_mm3!, 6);
    }
  });

  it("sweeps a moved component's profile along a root path where the placement puts the profile", () => {
    // Value: a root sweep reads another component's profile sketch through the placement (upstream
    // profile_with_transform), so a 10 × 10 square of the motor swept up a root line at x 100 makes a bar on the line.
    const { ops, square } = motorWith((o) => ({ square: polyline(o, "XY", [[-5, -5], [5, -5], [5, 5], [-5, 5]], true) }));
    const up = polyline(ops, XZ_UP, [[100, 0], [100, 40]]);
    must(ops.solid.sweep({ sketch: square.sketch, path_sketch: up.sketch, path: up.curves, name: "Bar" }, meta(ops, "a bar up from the motor")));
    expectClose(world(ops, "Bar").volume_mm3!, 4000, 1e-6);
    expectBox(ops, "Bar", [95, -5, 0], [105, 5, 40]);
    expectBox(cold(ops), "Bar", [95, -5, 0], [105, 5, 40]);
  });

  it("sweeps the motor's profile along the motor's path from a placed holder through the frame it records", () => {
    // Value: upstream ReadFrames for a sweep reads the profile and every path sketch through the one captured frame
    // while all of them share the common component it was captured in (the root): the bar follows the motor and keeps
    // its place in the holder when the holder moves.
    const { ops, square, up } = motorWith((o) => ({
      square: polyline(o, "XY", [[-5, -5], [5, -5], [5, 5], [-5, 5]], true),
      up: polyline(o, XZ_UP, [[0, 0], [0, 40]]),
    }));
    const holder = must(ops.component.create({ name: "Holder" }, meta(ops, "holder component"))).component!;
    must(ops.occurrence.move({ occurrence: "Holder:1", translate: [0, 50, 0], move_grounded: true }, meta(ops, "the holder beside the motor")));
    must(ops.component.activate({ component: holder }, meta(ops, "into the holder")));
    const bar = must(ops.solid.sweep({ sketch: square.sketch, path_sketch: up.sketch, path: up.curves, name: "Bar" }, meta(ops, "a bar in the holder"))).feature;
    expect(decidedOf(ops, bar)?.["profile_frame"]).toEqual([1, 0, 0, 0, 0, 1, 0, 50, 0, 0, 1, 0]);
    expectBox(ops, "Bar", [95, -5, 0], [105, 5, 40]);

    must(ops.occurrence.move({ occurrence: "Motor:1", translate: [0, 0, 30], move_grounded: true }, meta(ops, "lift the motor")));
    expectBox(ops, "Bar", [95, -5, 30], [105, 5, 70]);
    must(ops.occurrence.move({ occurrence: "Holder:1", translate: [0, 0, 5], move_grounded: true }, meta(ops, "lift the holder")));
    expectBox(ops, "Bar", [95, -5, 35], [105, 5, 75]);
    expectBox(cold(ops), "Bar", [95, -5, 35], [105, 5, 75]);
  });

  it("winds the motor's profile from the root, and from a placed holder through the frame it records", () => {
    // Value: a coil reads another component's profile sketch as a sweep does (upstream constructor_profile_sketch): the
    // root's follows the motor, the holder's also keeps its place in the holder when the holder moves.
    const profile = () => motorWith((o) => ({ square: polyline(o, XZ_UP, [[10, -0.5], [11, -0.5], [11, 0.5], [10, 0.5]], true) }));
    const zs = (o: PilotCadOps) => [world(o, "Coil").bbox.min[2], world(o, "Coil").bbox.max[2]];
    const wound = 2 * 2 * Math.PI * 10.5;
    const { ops, square } = profile();
    must(ops.solid.coil({ sketch: square.sketch, base: [100, 0, 0], revolutions: 2, pitch: 3, name: "Coil" }, meta(ops, "a coil from the root")));
    expectClose(world(ops, "Coil").volume_mm3!, wound, 1e-6);
    expectClose(zs(ops), [-0.5, 6.5], 1e-5);
    must(ops.occurrence.move({ occurrence: "Motor:1", translate: [0, 0, 30], move_grounded: true }, meta(ops, "lift the motor")));
    expectClose(zs(ops), [29.5, 36.5], 1e-5);
    expectClose(zs(cold(ops)), [29.5, 36.5], 1e-5);

    const held = profile(), h = held.ops;
    const holder = must(h.component.create({ name: "Holder" }, meta(h, "holder component"))).component!;
    must(h.occurrence.move({ occurrence: "Holder:1", translate: [0, 50, 0], move_grounded: true }, meta(h, "the holder beside the motor")));
    must(h.component.activate({ component: holder }, meta(h, "into the holder")));
    const coil = must(h.solid.coil({ sketch: held.square.sketch, base: [100, -50, 0], revolutions: 2, pitch: 3, name: "Coil" }, meta(h, "a coil in the holder"))).feature;
    expect(decidedOf(h, coil)?.["profile_frame"]).toEqual([1, 0, 0, 0, 0, 1, 0, 50, 0, 0, 1, 0]);
    expectClose(world(h, "Coil").volume_mm3!, wound, 1e-6);
    must(h.occurrence.move({ occurrence: "Motor:1", translate: [0, 0, 30], move_grounded: true }, meta(h, "lift the motor")));
    expectClose(zs(h), [29.5, 36.5], 1e-5);
    must(h.occurrence.move({ occurrence: "Holder:1", translate: [0, 0, 5], move_grounded: true }, meta(h, "lift the holder")));
    expectClose(zs(h), [34.5, 41.5], 1e-5);
    expectClose(zs(cold(h)), [34.5, 41.5], 1e-5);
    // A section given by numbers reads no other component: the frame goes with the sketch.
    must(h.amend(coil!, { sketch: null, diameter: 20, section_size: 1 }, meta(h, "a wire")));
    expect(decidedOf(h, coil)?.["profile_frame"]).toBeUndefined();
  });
});

describe("a rebind to a face of a third component", () => {
  it("raises an extrude to that face where its component stands, and keeps it there when the component moves", () => {
    const ops = new PilotCadOps(kernel, solver);
    // A component standing at height z, with a 40 x 30 x 20 box in it unless it is the one that holds the post.
    const part = (name: string, z: number) => {
      must(ops.component.create({ name, transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, z] }, meta(ops, name)));
      if (name === "Posts") return "";
      const { extrude } = box(ops, 0, 0, 40, 30, 20, `${name} box`);
      must(ops.component.activate({ component: "root" }, meta(ops, "back to root")));
      return extrude;
    };
    const a = part("A", 100), b = part("B", 50);
    part("Posts", 10);
    const sketch = must(ops.sketch.create({ plane: "XY" }, meta(ops, "the post's outline"))).feature;
    must(ops.sketch.rectangleTwoPoint({ p0: [200, 0], p1: [210, 10] }, meta(ops, "10 square")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const post = must(ops.solid.extrude({ sketch, to: { face: { step: a, role: "bottom" } }, name: "Post" }, meta(ops, "up to A"))).feature;
    expectBox(ops, "Post", [200, 0, 10], [210, 10, 100]);
    must(ops.retract(a, meta(ops, "A's box is gone")));
    const conflict = ops.getState().conflicts.find((c) => c.ownerStep === post)!;
    must(ops.resolve(conflict.conflictKey, { rebind: { step: b, role: "bottom" } }, meta(ops, "up to B")));
    expectBox(ops, "Post", [200, 0, 10], [210, 10, 50]);
    must(ops.occurrence.move({ occurrence: "B:1", translate: [0, 0, 5], move_grounded: true }, meta(ops, "lift B")));
    expectBox(ops, "Post", [200, 0, 10], [210, 10, 50]);
    expectBox(cold(ops), "Post", [200, 0, 10], [210, 10, 50]);
  });

  it("is copied by Paste New with where that component stood, for an extrude's To face and a mirror's plane", () => {
    const ops = new PilotCadOps(kernel, solver);
    const wall = (name: string, x: number) => {
      must(ops.component.create({ name, transform: [1, 0, 0, x, 0, 1, 0, 0, 0, 0, 1, 50] }, meta(ops, name)));
      const { extrude } = box(ops, 0, 0, 10, 10, 10, `${name} box`);
      must(ops.component.activate({ component: "root" }, meta(ops, "back to root")));
      return { extrude, left: ops.getState().steps.find((s) => s.stepId === extrude)!.topology!.faces.find((f) => f.normal[0] < -0.9)!.role };
    };
    const a = wall("A", 100), b = wall("B", 200);
    const part = must(ops.component.create({ name: "Part" }, meta(ops, "the part"))).component!;
    const { sketch } = box(ops, 0, 0, 10, 10, 5, "Block");
    must(ops.solid.extrude({ sketch, to: { face: { step: a.extrude, role: "bottom" } }, operation: "new", name: "Post" }, meta(ops, "up to A")));
    must(ops.solid.mirror({ bodies: ["Block"], plane: { face: { step: a.extrude, role: a.left } }, name: "Image" }, meta(ops, "across A's side")));
    must(ops.retract(a.extrude, meta(ops, "A's box is gone")));
    for (const role of ["bottom", b.left]) {
      const conflict = ops.getState().conflicts.find((c) => c.ref.role === (role === "bottom" ? role : a.left))!;
      must(ops.resolve(conflict.conflictKey, { rebind: { step: b.extrude, role } }, meta(ops, "B's instead")));
    }
    must(ops.occurrence.move({ occurrence: "B:1", translate: [7, 0, 5], move_grounded: true }, meta(ops, "B moves on")));
    must(ops.component.activate({ component: "root" }, meta(ops, "back to root")));
    must(ops.execute("component.paste_new", { component: part }, meta(ops, "a copy of the part")));
    expect(ops.getState().conflicts).toEqual([]);
    const all = (must(ops.read("component.properties", { component: "root" })) as ComponentPropertiesResult).bodies;
    const posts = all.filter((x) => x.name.startsWith("Post")), images = all.filter((x) => x.name.startsWith("Image"));
    expect([posts.length, images.length]).toEqual([2, 2]);
    for (const x of posts) expectClose(x.bbox.max, [10, 10, 50], 1e-6);
    for (const x of images) expectClose(x.bbox.min, [390, 0, 0], 1e-6);
  });
});
