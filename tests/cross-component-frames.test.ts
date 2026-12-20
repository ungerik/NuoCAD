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
