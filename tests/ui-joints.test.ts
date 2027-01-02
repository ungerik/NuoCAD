// Joints in the app ("Joints in the app" of docs/plans/2027-01-01-agent-command-interfaces.md), through the app's store
// over an in-process runtime: the dialogs and what a click puts into them, the browser's reading of the joints, the
// notice after an edit, a part dragged in the view, kept positions, and what the keys do to a selected joint.

import { describe, expect, it } from "vitest";
import { selectionItem } from "../src/view/selection.js";
import { disabledReason, start } from "../src/ui/actions.js";
import { IMPLEMENTED, panelCommands } from "../src/ui/commands.js";
import { captureCall, driveCall, editJointDialog, freeJointName, jointCall, newDriveJoint, rigidGroupCall, withMoves, withType, type JointDialogState } from "../src/ui/dialogs/joint.js";
import { applyPosition, editJoint, hasRigid, jointMenuItems, jointRow, openedSince, openNotice, positionMenuItems, refreshJoints, renameJoint, solveJoints, toggleJoints, unlock, useJoints } from "../src/ui/joints.js";
import { useStore, type Dialog, type Sel } from "../src/ui/store.js";
import { takeJointPick } from "../src/ui/viewport/jointPicks.js";
import { symbolsOf } from "../src/ui/viewport/JointSymbols.js";
import { draggedPart, partDragCancel, partDragging, partDragMove, partDragPress, partDragRelease, usePartDrag } from "../src/ui/viewport/partDrag.js";
import { toScreen } from "../src/ui/viewport/view.js";
import { connected, mutated, standInKeys } from "./ui-support.js";

const run = async (id: string, params: Record<string, unknown>) => (await mutated({ op: "execute", id, params }, id)) as any;
const store = () => useStore.getState();
const snap = () => store().snapshot!;
const place = (name: string) => snap().state.occurrences!.find((o) => o.name === name)!;
const at = (name: string) => { const m = place(name).transform; return [m[3]!, m[7]!, m[11]!]; };
const turned = (name: string) => { const m = place(name).transform; return (Math.atan2(m[4]!, m[0]!) * 180) / Math.PI; };
const near = (got: readonly number[], want: readonly number[], digits = 6) => want.forEach((v, i) => expect(got[i]).toBeCloseTo(v, digits));
const dialog = <K extends Dialog["kind"]>(kind: K) => {
  const d = store().dialog;
  expect(d?.kind).toBe(kind);
  return d as Extract<Dialog, { kind: K }>;
};

/** Parts 30 × 10 × 5 with a hole of Ø6 at their own origin, each standing at its place; the first is grounded. */
async function parts(...all: readonly (readonly [string, readonly number[]])[]): Promise<void> {
  await connected();
  for (const [name, to] of all) {
    await run("component.create", { name, parent: "root" });
    await run("solid.box", { corner: [-5, -5, 0], length: 30, width: 10, height: 5, name });
    await run("solid.cylinder", { diameter: 6, height: 5, base: [0, 0, 0], operation: "cut", targets: [name] });
    if (to.some((v) => v)) await run("occurrence.move", { occurrence: `${name}:1`, translate: to, move_grounded: true });
  }
  await run("component.activate", { component: "root" });
}
/** The upper rim of a part's hole, as the view picks it. */
async function rim(body: string): Promise<Sel> {
  const r = await store().read("model.edges", { body }), top = at(`${body}:1`)[2]! + 5;
  if (!r.ok) throw new Error(r.error.what);
  const { edge } = (r.value as any).edges.find((e: any) => e.curve === "circle" && Math.abs(e.mid[2] - top) < 1e-6);
  return { kind: "edge", body, index: snap().bodies.find((b) => b.name === body)!.edges.findIndex((e) => e.ref?.step === edge.step && e.ref?.role === edge.role) };
}
const hinge = (more: Record<string, unknown> = {}) => run("joint.create", { kind: "revolute", a: { occurrence: "Frame:1", frame: { origin: [0, 0, 5], z: [0, 0, 1] } }, b: { occurrence: "Arm:1" }, name: "Hinge", ...more });

describe("the Joint dialog", () => {
  it("is in the ASSEMBLE panel under J, and says what it needs while there is nothing to join", async () => {
    await standInKeys();
    const { commandForKey } = await import("../src/ui/keys.js");
    const shown = panelCommands("SOLID", "ASSEMBLE").map((c) => c.id);
    for (const id of ["joint.create", "joint.rigid_group", "joint.solve", "component.capture_position"]) {
      expect(IMPLEMENTED.has(id)).toBe(true);
      expect(shown).toContain(id);
    }
    expect(commandForKey("j", false)?.id).toBe("joint.create");
    await connected();
    expect(disabledReason("joint.create")).toMatch(/placed components/);
    expect(disabledReason("joint.solve")).toMatch(/no joints/);
  });

  it("takes a rim on each of two parts and lands the joint with its value and limits as one step", async () => {
    await parts(["Frame", [0, 0, 0]], ["Arm", [40, 20, 10]]);
    await start("joint.create");
    expect(dialog("joint")).toMatchObject({ a: null, b: null, active: "a", type: "revolute" });
    takeJointPick({ kind: "body", body: "Arm" });
    expect(dialog("joint").a).toBeNull();
    takeJointPick(await rim("Arm"));
    expect(dialog("joint")).toMatchObject({ active: "b", a: { path: [place("Arm:1").id] } });
    expect(jointCall(dialog("joint"), snap())).toMatch(/other part/);
    // The same part again is refused, and the dialog stays as it was.
    takeJointPick(await rim("Arm"));
    expect(dialog("joint").b).toBeNull();
    takeJointPick(await rim("Frame"));
    const d = dialog("joint");
    expect(d.active).toBeNull();
    const plain = jointCall(d, snap()) as any;
    expect(plain).toMatchObject({ op: "execute", id: "joint.create", params: { kind: "revolute", bring: "a", name: "Revolute 1" } });
    expect(jointCall({ ...d, limits: [["10", "5"]] }, snap())).toMatch(/must not be above/);
    expect(jointCall({ ...d, values: ["x"] }, snap())).toMatch(/must be a number of degrees/);
    expect(jointCall({ ...d, values: ["5"], limits: [["10", "90"]] }, snap())).toMatch(/within its limits/);
    const call = jointCall({ ...d, values: ["30°"], limits: [["10", "90"]], name: "Hinge" }, snap()) as any;
    expect(call.op).toBe("batch");
    await mutated(call, "a hinge");
    near(at("Arm:1"), [0, 0, 0]);
    expect(Math.abs(turned("Arm:1"))).toBeCloseTo(30, 6);
    await refreshJoints();
    const j = useJoints.getState().joints[0]!;
    expect(j).toMatchObject({ name: "Hinge", kind: "revolute", state: "holds", values: [{ name: "turn", limits: [10, 90] }] });
    expect(j.values[0]!.value).toBeCloseTo(30, 6);
    await mutated({ op: "undo" }, "undo");
    expect(snap().state.joints).toBeUndefined();
    near(at("Arm:1"), [40, 20, 10]);
  });

  it("opens again on a joint, changes only what was changed, and keeps fields over a change of type that has them", async () => {
    await parts(["Frame", [0, 0, 0]], ["Arm", [0, 0, 5]]);
    await hinge({ limits: [[-45, 90]] });
    await refreshJoints();
    const d = editJointDialog(useJoints.getState().joints[0]!, snap());
    expect(d).toMatchObject({ type: "revolute", values: ["0"], limits: [["-45", "90"]], name: "Hinge", active: null });
    expect(jointCall(d, snap())).toBe("change something first");
    expect(jointCall({ ...d, name: "Pivot" }, snap())).toMatchObject({ op: "execute", id: "joint.create", params: { joint: d.editing, name: "Pivot" } });
    await mutated(jointCall({ ...d, values: ["120"], limits: [["100", "150"]] }, snap()) as any, "another range");
    await refreshJoints();
    expect(jointRow(d.editing!)).toMatchObject({ state: "holds", values: [{ value: expect.closeTo(120, 6), limits: [100, 150] }] });
    expect(withType(d as JointDialogState, "cylindrical")).toMatchObject({ values: ["0", "0"], limits: [["-45", "90"], ["", ""]] });
    expect(freeJointName("pin_slot", snap())).toBe("Pin slot 1");
  });
});

describe("editing a joint that stands somewhere", () => {
  /** A hinge on two rims, driven to 30°, as the dialog has it. */
  const at30 = async (limits?: [number, number]) => {
    await parts(["Frame", [0, 0, 0]], ["Arm", [0, 0, 5]]);
    const on = async (body: string) => { const e = (await rim(body)) as { index: number }; return { occurrence: `${body}:1`, on: snap().bodies.find((b) => b.name === body)!.edges[e.index]!.ref }; };
    const { joint } = await run("joint.create", { kind: "revolute", a: await on("Frame"), b: await on("Arm"), bring: "b", name: "Hinge", ...(limits ? { limits: [limits] } : {}) });
    await run("joint.solve", { values: [{ joint, values: [30] }] });
    await refreshJoints();
    return { joint, edit: () => editJointDialog(jointRow(joint)!, snap()) };
  };

  it("joins the parts where they are with Neither, and turns nothing a second time", async () => {
    const { joint, edit } = await at30([-45, 90]), was = turned("Arm:1"), d = edit();
    await mutated(jointCall({ ...d, ...withMoves(d, "none") }, snap()) as any, "here");
    await refreshJoints();
    expect(turned("Arm:1")).toBeCloseTo(was, 9);
    expect(jointRow(joint)).toMatchObject({ state: "holds", values: [{ value: expect.closeTo(0, 9), limits: null }] });
  });

  it("keeps the angle over a change of type, and sets another one when asked", async () => {
    const { joint, edit } = await at30(), d = edit(), next = { ...d, ...withType(d, "cylindrical") };
    expect(next.values).toEqual(["30", "0"]);
    await mutated(jointCall(next, snap()) as any, "also along");
    await refreshJoints();
    expect(jointRow(joint)).toMatchObject({ kind: "cylindrical", state: "holds", values: [{ value: expect.closeTo(30, 6) }, { value: expect.closeTo(0, 6) }] });
    const e = edit();
    await mutated(jointCall({ ...e, ...withType(e, "revolute"), values: ["0"] }, snap()) as any, "straight");
    await refreshJoints();
    expect(jointRow(joint)).toMatchObject({ kind: "revolute", values: [{ value: expect.closeTo(0, 6) }] });
  });

  it("shows a broken joint's limits, and renames it", async () => {
    const { joint, edit } = await at30([-45, 90]);
    await run("timeline.delete", { features: [snap().state.steps.filter((s) => s.command === "solid.cylinder")[1]!.stepId], dependents: "keep_failing" });
    await refreshJoints();
    expect(jointRow(joint)).toMatchObject({ state: "broken", values: [], limits: [[-45, 90]] });
    expect(edit()).toMatchObject({ values: ["0"], limits: [["-45", "90"]] });
    await renameJoint(joint, "Old hinge");
    await refreshJoints();
    expect(jointRow(joint)).toMatchObject({ name: "Old hinge", state: "broken", limits: [[-45, 90]] });
  });

  it("joins two grounded parts where they are, and waits for an open sketch", async () => {
    await parts(["Frame", [0, 0, 0]], ["Arm", [0, 0, 5]]);
    await run("occurrence.ground", { occurrence: "Arm:1", grounded: true });
    await start("joint.create");
    takeJointPick(await rim("Arm"));
    takeJointPick(await rim("Frame"));
    const call = jointCall(dialog("joint"), snap()) as any;
    expect(call.params.bring).toBeUndefined();
    const { joint } = (await mutated(call, "as built")) as any;
    store().openDialog(null);
    await refreshJoints();
    expect(jointRow(joint)).toMatchObject({ state: "holds" });
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await editJoint(joint);
    expect(store().dialog).toBeNull();
  });
});

describe("joints in the browser and the view", () => {
  it("names the joints an edit opened until Solve Joints has closed them, and moves nothing by itself", async () => {
    await parts(["Frame", [0, 0, 0]], ["Arm", [0, 0, 5]]);
    const on = async (body: string) => { const e = (await rim(body)) as { index: number }; return { on: snap().bodies.find((b) => b.name === body)!.edges[e.index]!.ref }; };
    await run("joint.create", { kind: "revolute", a: { occurrence: "Frame:1", ...(await on("Frame")) }, b: { occurrence: "Arm:1", ...(await on("Arm")) }, bring: "b", name: "Hinge" });
    await refreshJoints();
    expect(openNotice(useJoints.getState())).toBeNull();
    near(at("Arm:1"), [0, 0, 0]);
    const hole = snap().state.steps.find((s) => s.command === "solid.cylinder")!;
    await mutated({ op: "amend", stepId: hole.stepId, params: { base: [7, 0, 0] } }, "the frame's hole elsewhere");
    await refreshJoints();
    near(at("Arm:1"), [0, 0, 0]);
    expect(openNotice(useJoints.getState())).toMatch(/^An edit left 1 joint not holding: Hinge \(/);
    await solveJoints();
    await refreshJoints();
    near(at("Arm:1"), [7, 0, 0]);
    expect(openNotice(useJoints.getState())).toBeNull();
    const row = (joint: string, state: string) => ({ joint, state }) as any;
    expect([...openedSince([row("a", "holds"), row("b", "open")], [row("a", "open"), row("b", "open"), row("c", "open")], new Set())]).toEqual(["a"]);
  });

  it("draws a symbol where the joint is, which hides, and selects it for agents to read", async () => {
    await parts(["Frame", [0, 0, 0]], ["Arm", [0, 0, 5]]);
    const { joint } = await hinge();
    await refreshJoints();
    const { joints } = useJoints.getState(), [s, ...rest] = symbolsOf(snap(), joints, new Set(), null), want = toScreen([0, 0, 5])!;
    expect(rest).toEqual([]);
    near([s!.at.x, s!.at.y], [want.x, want.y], 3);
    expect(symbolsOf(snap(), joints, new Set([joint]), null)).toEqual([]);
    store().select({ kind: "joint", id: joint });
    expect(selectionItem(store().selection[0]!, store())).toMatchObject({ kind: "joint", label: "Hinge", id: joint, joint_kind: "revolute", component: "root" });
    const key = await standInKeys();
    key("v");
    expect(useJoints.getState().hidden.has(joint)).toBe(true);
    toggleJoints([joint]);
    key("F2");
    expect(useJoints.getState().renaming).toBe(joint);
    useJoints.setState({ renaming: null });
    await renameJoint(joint, " Pivot ");
    expect(snap().state.joints).toMatchObject([{ name: "Pivot" }]);
    expect(store().selection).toEqual([{ kind: "joint", id: joint }]);
    await refreshJoints();
    expect(jointMenuItems(jointRow(joint)!).map((i: any) => i.label ?? i)).toEqual(["Edit Joint", "Drive Joint…", "Rename", "Hide", "sep", "Delete"]);
    key("Delete");
    await expect.poll(() => snap().state.joints).toBeUndefined();
    expect(store().selection).toEqual([]);
  });

  it("holds parts together by a rigid group picked in the browser and the view, and releases them", async () => {
    await parts(["Frame", [0, 0, 0]], ["Arm", [0, 0, 5]], ["Lid", [0, 0, 10]]);
    await start("joint.rigid_group");
    takeJointPick({ kind: "occurrence", occurrence: place("Arm:1").id, path: [place("Arm:1").id] } as unknown as Sel);
    expect(rigidGroupCall(dialog("rigidGroup"))).toMatch(/two parts/);
    takeJointPick({ kind: "body", body: "Lid" });
    takeJointPick({ kind: "body", body: "Frame" });
    takeJointPick({ kind: "body", body: "Frame" }); // once more leaves it out
    await mutated(rigidGroupCall(dialog("rigidGroup")) as any, "together");
    store().openDialog(null);
    await refreshJoints();
    expect(hasRigid("root", place("Arm:1").id)).toBe(true);
    expect(hasRigid("root", place("Frame:1").id)).toBe(false);
    await unlock("root", { occurrences: [place("Lid:1").id] });
    expect(snap().state.joints).toBeUndefined();
  });
});

describe("moving parts within their joints", () => {
  const along = (deg: number) => toScreen([15 * Math.cos((deg * Math.PI) / 180), 15 * Math.sin((deg * Math.PI) / 180), 10])!;

  it("drags a part round its hinge to the limit as one step, and leaves it when cancelled", async () => {
    await parts(["Frame", [0, 0, 0]], ["Arm", [0, 0, 5]]);
    await hinge({ limits: [[0, 40]] });
    await refreshJoints();
    const from = along(0), steps = snap().state.revision;
    expect(partDragPress(5, 5)).toBe(false); // nothing there
    expect(partDragPress(from.x, from.y)).toBe(true);
    for (const deg of [10, 20]) partDragMove(along(deg).x, along(deg).y);
    await expect.poll(() => usePartDrag.getState().carry?.moves.size ?? 0).toBe(1);
    expect(snap().state.revision).toBe(steps); // the design stands until the release
    expect(partDragCancel()).toBe(true);
    expect([partDragging(), usePartDrag.getState().carry]).toEqual([false, null]);

    partDragPress(from.x, from.y);
    for (const deg of [10, 20, 30, 60]) { partDragMove(along(deg).x, along(deg).y); await new Promise((r) => setTimeout(r, 15)); }
    await expect.poll(() => usePartDrag.getState().carry?.note).toBe("Hinge: turned to its limit, 40°");
    const end = along(60);
    await partDragRelease(end.x, end.y);
    expect(Math.abs(turned("Arm:1"))).toBeCloseTo(40, 4);
    near(at("Arm:1"), [0, 0, 5]);
    expect(usePartDrag.getState().carry).toBeNull();
    await mutated({ op: "undo" }, "undo");
    expect(turned("Arm:1")).toBeCloseTo(0, 9);
  });

  it("lands a drag that was let go with a step still asked for, whatever is pressed meanwhile", async () => {
    await parts(["Frame", [0, 0, 0]], ["Arm", [0, 0, 5]]);
    await hinge();
    await refreshJoints();
    const from = along(0), to = along(50);
    partDragPress(from.x, from.y);
    partDragMove(to.x, to.y);
    const landed = partDragRelease(to.x, to.y);
    expect([partDragPress(from.x, from.y), partDragCancel(), partDragging()]).toEqual([false, false, false]);
    await landed;
    expect(Math.abs(turned("Arm:1"))).toBeCloseTo(50, 3);
    expect(usePartDrag.getState().carry).toBeNull();
  });

  it("leaves the part where it is when the design changed during the drag", async () => {
    await parts(["Frame", [0, 0, 0]], ["Arm", [0, 0, 5]]);
    await hinge();
    await refreshJoints();
    const from = along(0), to = along(50);
    partDragPress(from.x, from.y);
    partDragMove(to.x, to.y);
    await run("component.create", { name: "Other", parent: "root" });
    await partDragRelease(to.x, to.y);
    expect(turned("Arm:1")).toBeCloseTo(0, 9);
    expect([partDragging(), usePartDrag.getState().carry]).toEqual([false, null]);
  });

  it("leaves a grounded part, and one without joints, to the other gestures", async () => {
    await parts(["Frame", [0, 0, 0]], ["Arm", [0, 0, 5]], ["Loose", [0, 30, 0]]);
    await hinge();
    await refreshJoints();
    const grounded = toScreen([-4, -4.99, 2])!, loose = toScreen([15, 30, 5])!;
    expect(partDragPress(grounded.x, grounded.y)).toBe(false);
    expect(partDragPress(loose.x, loose.y)).toBe(false);
  });

  it("takes hold of a slide at the dead point of its crank, and not of a part that is held all round", () => {
    const part = (occurrence: string, free: number, held: string | null = null) => ({ component: "root", occurrence, name: occurrence, free, held }) as any, joint = (a: string, b: string) => ({ component: "root", a: { occurrence: a }, b: { occurrence: b } }) as any;
    const all = [part("frame", 0, "grounded"), part("crank", 1), part("block", 0), part("plate", 0)], joints = [joint("frame", "crank"), joint("crank", "block"), joint("block", "frame"), joint("frame", "plate")];
    expect(draggedPart(["block"], all, joints)).toEqual({ path: ["block"], name: "block" });
    expect(draggedPart(["plate"], all, joints)).toBeNull();
    expect(draggedPart(["frame"], all, joints)).toBeNull();
  });

  it("drives a joint to a number, and comes back to a kept position", async () => {
    await parts(["Frame", [0, 0, 0]], ["Arm", [0, 0, 5]]);
    const { joint } = await hinge({ limits: [[-10, 120]] });
    await start("component.capture_position");
    await mutated(captureCall(dialog("capturePosition"), snap()) as any, "closed");
    store().openDialog(null);
    await refreshJoints();
    const drive = newDriveJoint(jointRow(joint)!);
    expect(driveCall({ ...drive, values: ["130"] })).toMatch(/120/);
    await mutated(driveCall({ ...drive, values: ["75"] }) as any, "open");
    expect(Math.abs(turned("Arm:1"))).toBeCloseTo(75, 6);
    await refreshJoints();
    const [kept] = useJoints.getState().positions;
    expect(kept).toMatchObject({ name: "Position 1", status: "valid", stands: false });
    await applyPosition(kept!);
    expect(turned("Arm:1")).toBeCloseTo(0, 6);
    await refreshJoints();
    expect(useJoints.getState().positions[0]!.stands).toBe(true);
    (positionMenuItems(kept!).find((i: any) => i.label === "Delete") as any).run();
    await expect.poll(() => snap().state.positions).toBeUndefined();
  });
});
