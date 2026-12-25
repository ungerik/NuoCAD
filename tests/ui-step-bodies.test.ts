// A whole step in a dialog's body field (ui-egui selection.rs BODY_OR_FEATURE, dialogs.rs pick, preselect_tests.rs
// #23780 at 0b976da3bc24), through the app's store: a step clicked in the timeline or on its browser row goes in as every
// body it has, OK sends its step id, and the edit dialog shows it again by its name.

import { describe, expect, it } from "vitest";
import { start } from "../src/ui/actions.js";
import { moveBodiesCall } from "../src/ui/dialogs/bodyMotion.js";
import { combineCall, extrudeCall, pipeCall, sweepCall } from "../src/ui/dialogs/calls.js";
import { coilCall } from "../src/ui/dialogs/helixCalls.js";
import { pickBody, pickedBodies, pickedSteps, pickStep } from "../src/ui/dialogs/bodyPicks.js";
import { fieldBodies } from "../src/ui/dialogs/stepPicks.js";
import { dialogFields, eventShapeOk } from "../src/ui/track.js";
import { editFeature } from "../src/ui/shell/Browser.js";
import { useStore, type Dialog } from "../src/ui/store.js";
import type { OpCall } from "../src/runtime/protocol.js";
import { connected, mutated } from "./ui-support.js";

const box = async (name: string, corner: [number, number, number], size: [number, number, number] = [10, 10, 10]) =>
  (await mutated({ op: "execute", id: "solid.box", params: { length: size[0], width: size[1], height: size[2], corner, name } }, name)).feature;
const dialog = <K extends Dialog["kind"]>(kind: K) => {
  const d = useStore.getState().dialog;
  expect(d?.kind).toBe(kind);
  return d as Extract<Dialog, { kind: K }>;
};
const names = () => useStore.getState().snapshot!.state.bodies.map((b) => b.name);
const volume = (name: string) => useStore.getState().snapshot!.state.bodies.find((b) => b.name === name)!.measures.volume_mm3;

/** A 60 × 20 × 10 plate and two pegs one step moved onto it: that step has both pegs. */
async function plateAndPegs() {
  await connected();
  const plate = await box("Plate", [0, 0, 0], [60, 20, 10]);
  const pegs = [await box("Peg1", [5, 5, 50]), await box("Peg2", [35, 5, 50])];
  const move = (await mutated({ op: "execute", id: "solid.move", params: { bodies: ["Peg1", "Peg2"], translate: [0, 0, -45] } }, "pegs down")).feature;
  return { plate, pegs, move };
}

describe("a step picked into a body field", () => {
  it("stands for every piece of a split", async () => {
    await connected();
    await box("Plate", [0, 0, 0], [60, 20, 10]);
    await box("Bar", [0, 0, 20], [40, 20, 10]);
    const split = (await mutated({ op: "execute", id: "solid.split_body", params: { body: "Bar", plane: { origin: [20, 0, 0], normal: [1, 0, 0] } } }, "in two")).feature;
    await start("solid.move");
    expect(pickStep(split)).toBe(true);
    expect(dialog("moveBodies").features).toEqual([{ step: split, label: "Split1" }]);
    expect(pickedBodies(dialog("moveBodies")).map((x) => (x as { body: string }).body)).toEqual(["Bar", "Bar (1)"]);
  });

  it("goes into Combine's Tool Bodies as every body it has, and out again", async () => {
    const { plate, move } = await plateAndPegs();
    expect(pickStep(move)).toBe(false); // no dialog: the click selects the step
    useStore.getState().select({ kind: "body", body: "Plate" });
    await start("solid.combine");
    expect(pickStep(move)).toBe(true);
    expect(dialog("combine")).toMatchObject({ target: "Plate", tools: [], features: [{ step: move, label: "Move1" }] });
    expect(pickedSteps(dialog("combine"))).toEqual([move]);
    expect(pickedBodies(dialog("combine")).map((x) => (x as { body: string }).body)).toEqual(["Plate", "Peg1", "Peg2"]);
    pickStep(move);
    expect(dialog("combine").features).toEqual([]);
    expect(combineCall(dialog("combine"))).toBe("select tool bodies");
    pickStep(move);
    expect(fieldBodies(dialog("combine").tools, dialog("combine").features)).toBe("all of Move1");
    const call = combineCall(dialog("combine"));
    expect(call).toEqual({ op: "solid.combine", params: { target: "Plate", tool_features: [move], operation: "join", keep_tools: false } });
    const r = await mutated(call as OpCall, "join");
    expect(r.taken).toEqual([{ feature: move, bodies: ["Peg1", "Peg2"] }]);
    expect(names()).toEqual(["Plate"]);
    expect(volume("Plate")).toBeCloseTo(12_000 + 2 * 500, 6);

    // The edit shows the step, takes a body beside it, and gives the bodies back when the step is taken out.
    useStore.getState().openDialog(null);
    await box("Post", [20, 5, 5], [5, 5, 20]);
    await editFeature(r.feature);
    expect(dialog("combine")).toMatchObject({ target: "Plate", tools: [], features: [{ step: move, label: "Move1" }], editing: r.feature });
    expect(pickStep(r.feature)).toBe(true);
    expect(useStore.getState().status).toMatchObject({ text: "Combine1 must come before Combine1 in the timeline" });
    pickStep(plate);
    pickStep(move);
    expect(combineCall(dialog("combine"))).toMatchObject({ op: "amend", params: { tools: null, tool_features: [plate] } });
    useStore.getState().patchDialog({ features: [] });
    pickBody("Peg1");
    const edit = combineCall(dialog("combine"));
    expect(edit).toEqual({ op: "amend", stepId: r.feature, params: { target: "Plate", tools: ["Peg1"], tool_features: null, operation: "join", keep_tools: false } });
    await mutated(edit as OpCall, "only the first");
    expect(names().sort()).toEqual(["Peg2", "Plate", "Post"]);
  });

  it("lights every body the command will take, also one a later step changed", async () => {
    const { move } = await plateAndPegs();
    const notch = (await mutated({ op: "execute", id: "solid.box", params: { length: 2, width: 2, height: 30, corner: [5, 5, 0], operation: "cut", targets: ["Peg1"] } }, "a notch in one peg")).feature;
    await start("solid.move");
    useStore.getState().patchDialog({ bodies: [], features: [], active: "bodies", z: "20 mm" });
    pickStep(move);
    expect(pickedBodies(dialog("moveBodies")).map((x) => (x as { body: string }).body)).toEqual(["Peg1", "Peg2"]);
    const r = await mutated(moveBodiesCall(dialog("moveBodies")) as OpCall, "up");
    expect(r.taken).toEqual([{ feature: move, bodies: ["Peg1", "Peg2"] }]);

    // A cut that removes nothing any more gives no body.
    await mutated({ op: "amend", stepId: notch, params: { corner: [500, 5, 0] } }, "off the peg");
    useStore.getState().patchDialog({ features: [] });
    pickStep(notch);
    expect(pickedBodies(dialog("moveBodies"))).toEqual([]);
  });

  it("goes into Move/Copy's Bodies, also when selected before; a copy takes bodies only", async () => {
    const { move } = await plateAndPegs();
    useStore.getState().select({ kind: "feature", step: move });
    await start("solid.move");
    expect(dialog("moveBodies")).toMatchObject({ bodies: [], features: [{ step: move, label: "Move1" }], active: "bodies" });
    useStore.getState().patchDialog({ z: "20 mm" });
    const call = moveBodiesCall(dialog("moveBodies"));
    expect(call).toEqual({ op: "execute", id: "solid.move", params: { body_features: [move], translate: [0, 0, 20] } });
    const r = await mutated(call as OpCall, "up");
    expect(r.taken).toEqual([{ feature: move, bodies: ["Peg1", "Peg2"] }]);
    useStore.getState().patchDialog({ copy: true });
    expect(moveBodiesCall(dialog("moveBodies"))).toMatch(/^Create Copy takes bodies, not whole steps/);
    await editFeature(r.feature);
    expect(dialog("moveBodies")).toMatchObject({ bodies: [], features: [{ step: move, label: "Move1" }], z: "20 mm" });
    expect(moveBodiesCall(dialog("moveBodies"))).toMatchObject({ op: "amend", params: { bodies: null, body_features: [move] } });
  });

  it("goes into Extrude's Target Bodies; a sketch, which has no bodies, is refused", async () => {
    const { move } = await plateAndPegs();
    const sketch = (await mutated({ op: "sketch.create", params: { plane: "XY" } }, "sketch")).feature;
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [60, 10] } }, "slot");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    await start("solid.extrude");
    expect(pickStep(move)).toBe(false); // Profiles is the active field
    useStore.getState().patchDialog({ operation: "cut", distance: "20 mm", pickTargets: true });
    expect(pickStep(sketch)).toBe(true);
    expect(useStore.getState().status).toMatchObject({ text: "Sketch1 makes no bodies" });
    pickStep(move);
    const d = dialog("extrude"), call = extrudeCall(d);
    expect(call).toMatchObject({ op: "solid.extrude", params: { operation: "cut", target_features: [move] } });
    expect((call as { params: object }).params).not.toHaveProperty("targets");
    const r = await mutated(call as OpCall, "cut the pegs");
    // The plate stays whole; each peg loses the half the slot covers.
    expect([volume("Plate"), volume("Peg1"), volume("Peg2")].map((v) => Math.round(v!))).toEqual([12_000, 500, 500]);
    await editFeature(r.feature);
    expect(dialog("extrude").features).toEqual([{ step: move, label: "Move1" }]);
    expect(extrudeCall({ ...dialog("extrude"), operation: "new" })).toMatchObject({ params: { operation: null, targets: null, target_features: null } });
  });

  it("is sent by Pipe, Sweep and Coil as their Target Bodies", () => {
    const with_ = { operation: "cut" as const, features: [{ step: "m", label: "Move1" }] };
    const pipe: Extract<Dialog, { kind: "pipe" }> = { kind: "pipe", path: [{ sketch: "s", curve: "c1" }], diameter: "5 mm", hollow: false, wall: "" };
    expect(pipeCall({ ...pipe, ...with_ })).toMatchObject({ params: { operation: "cut", target_features: ["m"] } });
    expect(pipeCall({ ...pipe, editing: "p", operation: "cut", features: [] })).toMatchObject({ params: { targets: null, target_features: null } });
    expect((pipeCall({ ...pipe, editing: "p", operation: "cut" }) as { params: object }).params).not.toHaveProperty("target_features");
    expect(sweepCall({ kind: "sweep", sketch: "s", profiles: [{ curves: ["c2"] }], path: [{ sketch: "t", curve: "c1" }], orientation: "perpendicular", ...with_ })).toMatchObject({ params: { target_features: ["m"] } });
    useStore.getState().openDialog(null);
    expect(coilCall({ kind: "coil", axis: "Z", base: ["0", "0", "0"], reversed: false, sizeBy: "pitch", diameter: "20 mm", revolutions: "4", height: "", pitch: "8 mm", section: "circular", sectionSize: "3 mm", position: "on_center", startAngle: "", clockwise: false, ...with_ })).toMatchObject({ params: { target_features: ["m"] } });
  });

  it("is kept in a recorded session track by its name", () => {
    const d: Dialog = { kind: "combine", target: "Plate", tools: ["Peg1"], features: [{ step: "m", label: "Move1" }], operation: "join", keepTools: false, active: "tools" };
    expect(dialogFields(d)).toContainEqual(["Tools", "Peg1, all of Move1"]);
    expect(eventShapeOk({ rev: 1, t: 0, kind: "dialog", dialog: d })).toBe(true);
    expect(eventShapeOk({ rev: 1, t: 0, kind: "dialog", dialog: { ...d, features: ["m"] } as unknown as Dialog })).toBe(false);
  });
});
