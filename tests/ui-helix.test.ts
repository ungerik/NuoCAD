// The Coil and Thread dialogs and the Hole dialog's modeled thread (upstream ui-egui dialogs.rs Kind::Primitive
// "solid.coil" and Kind::Thread, dialogs_thread.rs at b01cd951), through the app's store over an in-process runtime: the
// commands sit in SOLID › CREATE, their dialogs send what the commands take, a bad field says why instead, and Edit
// Feature opens the step with what it holds.

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { applyPoint } from "../src/geom/placement.js";
import { disabledReason, lastCommand, start } from "../src/ui/actions.js";
import { COMMANDS, IMPLEMENTED } from "../src/ui/commands.js";
import { pickBody, takesBodies } from "../src/ui/dialogs/bodyPicks.js";
import { holeCall, holeDialogFromParams, newHoleDialog } from "../src/ui/dialogs/calls.js";
import { dialogComponent, worldInto } from "../src/ui/dialogs/frames.js";
import { coilCall, coilFromWall, threadCall, threadDialogFromParams, threadPick } from "../src/ui/dialogs/helixCalls.js";
import { CoilDialog, ThreadDialog } from "../src/ui/dialogs/HelixDialogs.js";
import { dialogOf } from "../src/runtime/demo-track.js";
import { editFeature } from "../src/ui/shell/Browser.js";
import { featureList } from "../src/ui/shell/features.js";
import { useStore, type Dialog } from "../src/ui/store.js";
import { dialogFields, eventShapeOk } from "../src/ui/track.js";
import type { OpCall } from "../src/runtime/protocol.js";
import { connected, mutated } from "./ui-support.js";

const dialog = <K extends Dialog["kind"]>(kind: K) => {
  const d = useStore.getState().dialog;
  expect(d?.kind).toBe(kind);
  return d as Extract<Dialog, { kind: K }>;
};
const snapshot = () => useStore.getState().snapshot!;
const volume = (name: string) => snapshot().state.bodies.find((b) => b.name === name)!.measures.volume_mm3!;
const patch = (p: Partial<Dialog>) => useStore.getState().patchDialog(p);
/** A track event holds the dialog open now, as a recording of this session would. */
const recorded = () => eventShapeOk({ kind: "dialog", rev: 1, t: 0, dialog: JSON.parse(JSON.stringify(useStore.getState().dialog)) } as never);

/** A rod 10 across and 30 high on XY, named Rod, and its round face's place on the body. */
async function rod(): Promise<number> {
  await connected();
  await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
  await mutated({ op: "sketch.edit", command: "sketch.circle.center", params: { center: [0, 0], radius: 5 } }, "a circle");
  await mutated({ op: "sketch.finish", params: {} }, "done");
  await mutated({ op: "solid.extrude", params: { distance: 30, name: "Rod" } }, "a rod");
  return snapshot().bodies[0]!.faces.findIndex((f) => f.wall);
}

describe("the Coil dialog", () => {
  it("opens on upstream's spring, sends the two sizes chosen, and Edit Coil changes them", async () => {
    await connected();
    expect(IMPLEMENTED.has("solid.coil")).toBe(true);
    expect(COMMANDS.find((c) => c.id === "solid.coil")).toMatchObject({ tab: "SOLID", panel: "CREATE", icon: "coil" });
    expect(disabledReason("solid.coil")).toBeNull();
    await start("solid.coil");
    expect(lastCommand()).toBe("solid.coil");
    expect(coilCall(dialog("coil"))).toEqual({ op: "execute", id: "solid.coil", params: { base: [0, 0, 0], axis: "Z", diameter: 40, section_size: 3, revolutions: 4, pitch: 8 } });
    patch({ sizeBy: "height" });
    expect((coilCall(dialog("coil")) as { params: object }).params).toMatchObject({ revolutions: 4, height: 32 });
    patch({ pitch: "0", sizeBy: "pitch" });
    expect(coilCall(dialog("coil"))).toMatch(/Pitch must be a length other than 0/);
    patch({ pitch: "4", diameter: "20", revolutions: "2", section: "square", clockwise: true, startAngle: "90 deg" });
    expect(recorded()).toBe(true);
    const step = (await mutated(coilCall(dialog("coil")) as OpCall, "a spring")).feature;
    expect(featureList(snapshot()).at(-1)).toMatchObject({ icon: "coil" });
    const before = volume("Body1");
    await editFeature(step);
    expect(dialog("coil")).toMatchObject({ sizeBy: "pitch", pitch: "4 mm", diameter: "20 mm", revolutions: "2", section: "square", clockwise: true, startAngle: "90 deg", editing: step });
    expect(renderToStaticMarkup(createElement(CoilDialog, { d: dialog("coil") }))).toContain("EDIT COIL");
    patch({ revolutions: "4", clockwise: false });
    await mutated(coilCall(dialog("coil")) as OpCall, "twice as long");
    expect(volume("Body1") / before).toBeCloseTo(2, 6);
    expect(snapshot().steps.find((x) => x.stepId === step)!.params).not.toHaveProperty("clockwise");
  });

  it("winds a triangular wire, down the axis too, and Edit Coil keeps both", async () => {
    await connected();
    await start("solid.coil");
    patch({ section: "triangle", sizeBy: "height", height: "-32" });
    expect(recorded()).toBe(true);
    const step = (await mutated(coilCall(dialog("coil")) as OpCall, "a triangular spring")).feature;
    expect(snapshot().state.bodies[0]!.measures.bbox.min[2]).toBeLessThan(-32);
    await editFeature(step);
    expect(dialog("coil")).toMatchObject({ section: "triangle", height: "-32 mm" });
    expect(coilCall(dialog("coil"))).toMatchObject({ op: "amend", params: { section: "triangle", height: -32 } });
    patch({ height: "0" });
    expect(coilCall(dialog("coil"))).toMatch(/Height must be a length other than 0/);
  });

  it("winds about a round face picked, and cuts the bodies picked", async () => {
    const face = await rod();
    useStore.setState({ selection: [{ kind: "face", body: "Rod", index: face }] });
    await start("solid.coil");
    expect(dialog("coil")).toMatchObject({ axis: "Z", diameter: "10 mm" });
    expect(coilFromWall({ origin: [1, 2, 3], axis: [0, 0.6, 0.8], radius: 2 })).toMatchObject({ axis: [0, 0.6, 0.8], base: ["1 mm", "2 mm", "3 mm"] });
    patch({ base: ["0", "0", "10 mm"], revolutions: "2", pitch: "4 mm", sectionSize: "2 mm", operation: "cut", pickTargets: true });
    expect(takesBodies(dialog("coil"))).toBe(true);
    pickBody("Rod");
    const call = coilCall(dialog("coil")) as OpCall;
    expect((call as { params: object }).params).toMatchObject({ operation: "cut", targets: ["Rod"] });
    const before = volume("Rod");
    const step = (await mutated(call, "a groove")).feature;
    expect(volume("Rod")).toBeLessThan(before - 30);
    // A demo shows the same dialog from the call.
    expect(dialogFields(dialogOf(call)!)).toContainEqual(["Operation", "Cut"]);

    // Edit Coil keeps the cut and shows its target by the name it has now. Height and Pitch give the turns: 8 mm at 4 mm a
    // turn are the same two, and the revolutions it was made with go.
    await mutated({ op: "amend", stepId: snapshot().steps.find((x) => x.command === "solid.extrude")!.stepId, params: { name: "Bar" } }, "another name");
    const grooved = volume("Bar");
    await editFeature(step);
    expect(dialog("coil")).toMatchObject({ sizeBy: "pitch", operation: "cut", targets: ["Bar"], editing: step });
    patch({ sizeBy: "height_pitch", height: "4 mm * 2" });
    const edit = coilCall(dialog("coil")) as OpCall;
    expect(edit).toMatchObject({ op: "amend", stepId: step, params: { revolutions: null, height: "4 mm * 2", pitch: 4, operation: "cut", targets: ["Bar"] } });
    await mutated(edit, "the same groove by its height");
    expect(volume("Bar")).toBeCloseTo(grooved, 6);
    await editFeature(step);
    expect(dialog("coil")).toMatchObject({ sizeBy: "height_pitch", height: "4 mm * 2", pitch: "4 mm" });
    patch({ base: ["0", "width", "0"] });
    expect(coilCall(dialog("coil"))).toMatch(/Base X, Y and Z must be lengths/);
  });
});

describe("the Thread dialog", () => {
  it("threads the round face selected, cosmetic or modeled, and Edit Thread opens what it holds", async () => {
    await connected();
    expect(disabledReason("solid.thread")).toBe("no body to thread yet");
    const face = await rod();
    expect(COMMANDS.find((c) => c.id === "solid.thread")).toMatchObject({ tab: "SOLID", panel: "CREATE", icon: "thread" });
    await start("solid.thread");
    expect(threadCall(dialog("thread"))).toMatch(/^select the round wall/);
    useStore.setState({ dialog: null, selection: [{ kind: "face", body: "Rod", index: face }] });
    await start("solid.thread");
    const ref = snapshot().bodies[0]!.faces[face]!.ref!;
    expect(threadCall(dialog("thread"))).toEqual({ op: "execute", id: "solid.thread", params: { face: { step: ref.step, role: ref.role } } });
    patch({ from: [5, 0, 28], size: "M10", threadClass: "6g", hand: "left", extent: "length", length: "6" });
    expect(recorded()).toBe(true);
    const step = (await mutated(threadCall(dialog("thread")) as OpCall, "a thread")).feature;
    expect(snapshot().state.threads).toMatchObject([{ designation: "M10-6g-LH" }]);
    expect(featureList(snapshot()).at(-1)).toMatchObject({ icon: "thread" });
    await editFeature(step);
    expect(dialog("thread")).toMatchObject({ size: "M10", threadClass: "6g", hand: "left", extent: "length", length: "6 mm", from: [5, 0, 28], modeled: false });
    expect(renderToStaticMarkup(createElement(ThreadDialog, { d: dialog("thread") }))).toContain("EDIT THREAD");
    // Modeled drops the class, which it has none of.
    patch({ modeled: true });
    const call = threadCall(dialog("thread")) as OpCall;
    expect((call as { params: object }).params).toMatchObject({ modeled: true, class: null });
    const before = volume("Rod");
    await mutated(call, "cut it");
    // Four turns of 20.097 mm³ (M10 × 1.5) less the runout at the free end.
    expect(before - volume("Rod")).toBeGreaterThan(75);
    expect(snapshot().state.threads).toMatchObject([{ modeled: true, designation: "M10-LH" }]);
  });

  /** A click on a body's face in the Thread dialog, at a world point: what the viewport patches in, or says. */
  const clicked = (body: string, face: number, at: readonly [number, number, number]) => {
    const snap = snapshot(), view = snap.bodies.find((b) => b.name === body)!, ref = view.faces[face]!.ref!, d = dialog("thread");
    return threadPick(d, { ref: { step: ref.step, role: ref.role! }, label: "a face" }, applyPoint(worldInto(snap, view, dialogComponent(snap, d.editing)), at), snap.steps);
  };

  /** From which height to which the one thread runs, in its body's own coordinates. */
  const threadedZ = () => {
    const [t] = snapshot().state.threads!;
    return [t!.start, t!.end].map((x) => Math.round(1e6 * (t!.axis_point[2] + x * t!.axis[2])) / 1e6).sort((a, b) => a - b);
  };

  it("Edit Thread keeps the face it has when the threaded wall is clicked, and takes the point as the end", async () => {
    const face = await rod();
    useStore.setState({ selection: [{ kind: "face", body: "Rod", index: face }] });
    await start("solid.thread");
    patch({ modeled: true });
    const step = (await mutated(threadCall(dialog("thread")) as OpCall, "a thread over the whole rod")).feature;
    const recorded = snapshot().steps.find((x) => x.stepId === step)!.params["face"];
    await editFeature(step);
    patch({ extent: "length", length: "6" });
    // Without a point both free ends would do; the wall's faces carry the thread's own step now.
    const wall = snapshot().bodies[0]!.faces.findIndex((f) => f.wall && f.ref!.role!.includes("side:"));
    expect(snapshot().bodies[0]!.faces[wall]!.ref!.step).toBe(step);
    const picked = clicked("Rod", wall, [5, 0, 28]);
    expect(picked).toEqual({ face: dialog("thread").face, from: [5, 0, 28] });
    // The same after the field was cleared.
    patch({ face: null, from: null });
    expect(clicked("Rod", wall, [5, 0, 28])).toEqual(picked);
    patch(picked as Partial<Dialog>);
    const call = threadCall(dialog("thread")) as OpCall;
    expect(call).toMatchObject({ op: "amend", params: { face: recorded, from: [5, 0, 28], length: 6 } });
    await mutated(call, "six millimetres from the top");
    expect(threadedZ()).toEqual([24, 30]);

    await editFeature(step);
    const root = snapshot().bodies[0]!.faces.findIndex((f) => f.ref?.role?.includes("root"));
    expect(clicked("Rod", root, [4, 0, 28])).toMatch(/named by the thread being edited or by a later step/);
  });

  it("a wall picked on a part that stands elsewhere is read in the part's own frame", async () => {
    await connected();
    const part = (await mutated({ op: "execute", id: "component.create", params: { name: "Part" } }, "a part")).component!;
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.circle.center", params: { center: [0, 0], radius: 5 } }, "a circle");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    await mutated({ op: "solid.extrude", params: { distance: 30, name: "Rod" } }, "a rod");
    // Laid along the world's x axis, 100 mm up; its second place is 50 mm further along y.
    const occ = snapshot().state.occurrences!.find((o) => o.component === part)!.id;
    await mutated({ op: "execute", id: "occurrence.move", params: { occurrence: occ, move_grounded: true, to_matrix: [0, 0, 1, 0, 0, 1, 0, 0, -1, 0, 0, 100] } }, "laid down");
    await mutated({ op: "execute", id: "occurrence.copy", params: { component: part, translate: [0, 50, 0] } }, "again beside it");
    await mutated({ op: "execute", id: "component.activate", params: { component: part } }, "work in the part");
    const snap = snapshot(), places = snap.bodies.filter((b) => b.name === "Rod");
    expect(places.map((b) => b.placement)).toEqual([undefined, 1]);
    const face = places[0]!.faces.findIndex((f) => f.wall);
    expect(places[0]!.faces[face]!.wall!.axis[0]).not.toBeCloseTo(0, 6);
    for (const [k, y] of [[0, 0], [1, 50]] as const) {
      const own = applyPoint(worldInto(snap, places[k]!, part), [28, y + 5, 100]);
      [0, 5, 28].forEach((x, i) => expect(own[i]).toBeCloseTo(x, 9));
    }
    // Read from the design itself, the point stays where it was clicked; from there onto the second place's own it is
    // the point of the first, which replay reads a body of another component at.
    applyPoint(worldInto(snap, places[1]!, "root"), [28, 55, 100]).forEach((x, i) => expect(x).toBeCloseTo([28, 5, 100][i]!, 9));

    useStore.setState({ selection: [{ kind: "face", body: "Rod", index: face }] });
    await start("solid.coil");
    expect(dialog("coil")).toMatchObject({ axis: "Z", diameter: "10 mm" });
    expect(dialog("coil").base.slice(0, 2).map(parseFloat).map(Math.abs)).toEqual([0, 0]);

    // The Thread dialog's end is the one clicked: 6 mm from the rod's top.
    useStore.setState({ dialog: null, selection: [{ kind: "face", body: "Rod", index: face }] });
    await start("solid.thread");
    patch({ extent: "length", length: "6" });
    patch(clicked("Rod", face, [28, 5, 100]) as Partial<Dialog>);
    await mutated(threadCall(dialog("thread")) as OpCall, "a thread at the top");
    expect(threadedZ()).toEqual([24, 30]);
  });

  it("splits a designation an agent wrote into its fields, and sends what the fields hold", () => {
    // solid.thread takes the class and the hand after the size; the dialog has a field for each, and OK without a change
    // sends the same thread by them.
    const face = { step: "e1", role: "side:c1" };
    const d = threadDialogFromParams("t1", { face, designation: "M10x1-6g-LH", length: 6, offset: 2, from: { x: 5, y: 0, z: 28 } });
    expect(d).toMatchObject({ series: "iso_metric_fine", size: "M10x1", threadClass: "6g", hand: "left", extent: "length", length: "6 mm", offset: "2 mm", from: [5, 0, 28], editing: "t1" });
    expect(threadCall(d)).toMatchObject({ op: "amend", stepId: "t1", params: { face, designation: "M10x1", class: "6g", hand: "left", length: 6, offset: 2, from: [5, 0, 28], series: null, modeled: null } });
    expect(threadCall({ ...d, offset: "-1" })).toMatch(/Offset must be a length of 0 or more/);
    expect(threadCall({ ...d, length: "0" })).toMatch(/Length must be a positive length/);
    // The size that fits, in a series that is not the default one: the series goes with the call, a class of no size does
    // not, nor the point clicked, as a thread over the whole face starts from neither end.
    const { editing: _, ...made } = d;
    expect(threadCall({ ...made, series: "unc", size: "", hand: "right", extent: "full", offset: "" })).toEqual({ op: "execute", id: "solid.thread", params: { face, series: "unc" } });
  });

  it("the Hole dialog models a tapped hole's thread, without a class", () => {
    const d = newHoleDialog({ position: [0, 0, 0], tapType: "tapped", modeled: true });
    expect((holeCall(d) as { params: object }).params).toMatchObject({ thread: "M8", modeled: true });
    expect((holeCall(d) as { params: object }).params).not.toHaveProperty("thread_class");
    expect((holeCall({ ...d, modeled: false, editing: "s1" }) as { params: object }).params).toMatchObject({ modeled: null, thread_class: "6H" });
    // Edit Hole on a modeled one shows it modeled and sends it so again: OK without a change keeps the groove.
    const edited = holeDialogFromParams("s1", { position: [0, 0, 0], thread: "M8", modeled: true });
    expect(edited).toMatchObject({ tapType: "tapped", thread: "M8", modeled: true });
    expect(holeCall(edited)).toMatchObject({ op: "amend", stepId: "s1", params: { thread: "M8", modeled: true, thread_class: null } });
    expect(holeDialogFromParams("s1", { position: [0, 0, 0], thread: "M8" }).modeled).toBe(false);
  });
});
