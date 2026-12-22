// The Coil and Thread dialogs and the Hole dialog's modeled thread (upstream ui-egui dialogs.rs Kind::Primitive
// "solid.coil" and Kind::Thread, dialogs_thread.rs at b01cd951), through the app's store over an in-process runtime: the
// commands sit in SOLID › CREATE, their dialogs send what the commands take, a bad field says why instead, and Edit
// Feature opens the step with what it holds.

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { applyPoint } from "../src/geom/placement.js";
import { defaultRegions, disabledReason, lastCommand, start } from "../src/ui/actions.js";
import { COMMANDS, IMPLEMENTED } from "../src/ui/commands.js";
import { pickBody, takesBodies } from "../src/ui/dialogs/bodyPicks.js";
import { holeCall, holeDialogFromParams, newHoleDialog } from "../src/ui/dialogs/calls.js";
import { dialogComponent, pickFrames } from "../src/ui/dialogs/frames.js";
import { coilCall, coilFromWall, threadCall, threadClick, threadDialogFromParams } from "../src/ui/dialogs/helixCalls.js";
import { coilRegionPatch, consumedSketches, pathDialogSketches, sweepRegionAt } from "../src/ui/dialogs/pathPicks.js";
import { CoilDialog, ThreadDialog } from "../src/ui/dialogs/HelixDialogs.js";
import { dialogOf } from "../src/runtime/demo-track.js";
import { editFeature } from "../src/ui/shell/Browser.js";
import { featureList } from "../src/ui/shell/features.js";
import { useStore, type Dialog } from "../src/ui/store.js";
import { dialogFields, eventShapeOk } from "../src/ui/track.js";
import type { OpCall } from "../src/runtime/protocol.js";
import { camera, DEFAULT_CAMERA } from "../src/ui/viewport/camera.js";
import { pickAt } from "../src/ui/viewport/pick.js";
import { project, syncCamera, toScreen, view as viewport } from "../src/ui/viewport/view.js";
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
  it("winds a sketch's profile picked in the view, without the section's own fields, and Edit Coil opens on it", async () => {
    await connected();
    // Two squares through the axis: one 10 to 11 mm from it, one 20 to 22 mm.
    const sketch = (await mutated({ op: "sketch.create", params: { plane: "XZ" } }, "a sketch")).feature;
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [10, 0], p1: [11, 1] } }, "a square");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [20, 0], p1: [22, 2] } }, "a larger one");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    await start("solid.coil");
    expect(dialog("coil").pickProfile).toBe(true); // a sketch is there to pick from
    patch({ section: "square", startAngle: "30 deg", revolutions: "2", pitch: "6", diameter: "50" });
    const shown = pathDialogSketches(dialog("coil"), snapshot().sketches, consumedSketches(snapshot().steps));
    const pick = (x: number, z: number) => {
      const frame = snapshot().sketches[0]!.frame;
      // XZ's own y may point either way along Z: the squares lie where the frame puts them.
      const at = toScreen([0, 1, 2].map((i) => frame.origin[i]! + frame.xDir[i]! * x + frame.yDir[i]! * z) as [number, number, number])!;
      const r = sweepRegionAt(shown, at.x, at.y)!;
      patch(coilRegionPatch(r.sketch, r.index, defaultRegions(snapshot(), r.sketch.stepId)));
      return r.sketch.profiles[r.index]!.pick;
    };
    pick(10.5, 0.5);
    const second = pick(21, 1); // one profile: the next click takes its place
    expect(dialog("coil").profiles).toEqual([second]);
    expect(coilCall(dialog("coil"))).toEqual({ op: "execute", id: "solid.coil", params: { base: [0, 0, 0], axis: "Z", sketch, profiles: [second], revolutions: 2, pitch: 6 } });
    const html = renderToStaticMarkup(createElement(CoilDialog, { d: dialog("coil") }));
    for (const label of ["Diameter", "Section Size", "Section Position", "Start Angle"]) expect(html, label).not.toContain(`aria-label="${label}"`);
    expect(dialogFields(dialog("coil"))).toEqual([["Profile", "1"], ["Axis", "Z"], ["Revolutions", "2"], ["Pitch", "6"]]);
    expect(recorded()).toBe(true);
    const step = (await mutated(coilCall(dialog("coil")) as OpCall, "a square spring")).feature;
    expect(volume("Body1") / (2 * 2 * 2 * Math.PI * 21 * 2)).toBeCloseTo(1, 6);
    expect(consumedSketches(snapshot().steps).has(sketch)).toBe(true);

    await editFeature(step);
    expect(dialog("coil")).toMatchObject({ editing: step, sketch, profiles: [second], revolutions: "2" });
    expect(pathDialogSketches(dialog("coil"), snapshot().sketches, consumedSketches(snapshot().steps)).map((k) => k.stepId)).toEqual([sketch]);
    patch({ clockwise: true });
    await mutated(coilCall(dialog("coil")) as OpCall, "left-handed");
    expect(snapshot().steps.find((x) => x.stepId === step)!.params).toMatchObject({ sketch, clockwise: true });

    // Cleared, the coil has its own section again.
    await editFeature(step);
    patch({ sketch: null, profiles: [], defaults: [], diameter: "20", sectionSize: "2" });
    expect(renderToStaticMarkup(createElement(CoilDialog, { d: dialog("coil") }))).toContain('aria-label="Section Size"');
    await mutated(coilCall(dialog("coil")) as OpCall, "a round wire");
    expect(volume("Body1") / (Math.PI * 2 * Math.PI * 10 * 2)).toBeCloseTo(1, 6);
    expect(snapshot().steps.find((x) => x.stepId === step)!.params).not.toHaveProperty("sketch");
  });

  it("Edit Coil takes a sketch's profile in place of a square-ended wire of an overall height", async () => {
    await connected();
    await start("solid.coil");
    expect(dialog("coil").pickProfile).toBeUndefined(); // no sketch to pick from
    const step = (await mutated({ op: "execute", id: "solid.coil", params: { diameter: 40, section_size: 3, section: "square", height: 32, height_measure: "overall", pitch: 8, end_cut: "square" } }, "a spring")).feature;
    const sketch = (await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch")).feature;
    await mutated({ op: "sketch.edit", command: "sketch.circle.center", params: { center: [12, 0], radius: 1 } }, "a circle");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    await editFeature(step);
    patch({ sketch, profiles: [] });
    expect(coilCall(dialog("coil"))).toMatch(/^select the profile first/);
    const shown = snapshot().sketches.find((k) => k.stepId === sketch)!;
    patch(coilRegionPatch(shown, 0, defaultRegions(snapshot(), sketch)));
    patch({ axis: "Y", sizeBy: "pitch", revolutions: "4" });
    await mutated(coilCall(dialog("coil")) as OpCall, "the circle wound");
    expect(volume("Body1") / (Math.PI * 2 * Math.PI * 12 * 4)).toBeCloseTo(1, 6);
  });

  it("keeps a step's \"all\", and shows a demo's coil of a sketch with its values", async () => {
    await connected();
    const sketch = (await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch")).feature;
    await mutated({ op: "sketch.edit", command: "sketch.circle.center", params: { center: [12, 0], radius: 1 } }, "a circle");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    const call: OpCall = { op: "execute", id: "solid.coil", params: { sketch, profiles: "all", axis: "Y", revolutions: 2, pitch: 5 } };
    const step = (await mutated(call, "a spring")).feature;
    await editFeature(step);
    expect(dialog("coil").all).toBe(true);
    expect((coilCall(dialog("coil")) as { params: object }).params).toMatchObject({ sketch, profiles: "all", diameter: null, section_size: null });
    const card = dialogOf(call);
    expect(card && dialogFields(card)).toEqual([["Profile", "All profiles"], ["Axis", "Y"], ["Revolutions", "2"], ["Pitch", "5 mm"]]);
    const named = dialogOf({ op: "execute", id: "solid.coil", params: { sketch, profiles: [{ curves: ["c1"] }], revolutions: 2, pitch: 5 } });
    expect(named && dialogFields(named)[0]).toEqual(["Profile", "1"]);
  });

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
    // The kernel's axis of this rod's wall points down; the coil goes up it.
    expect(snapshot().bodies[0]!.faces[face]!.wall!.axis[2]).toBeCloseTo(-1, 9);
    expect(coilFromWall("Rod", { origin: [1, 2, 3], axis: [0, 0.6, 0.8], radius: 2 })).toMatchObject({ axis: [0, 0.6, 0.8], base: ["1 mm", "2 mm", "3 mm"] });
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

  /** A component of this name under `parent` with a rod 10 across and 30 high in it. */
  const part = async (name: string, parent?: string) => {
    const made = (await mutated({ op: "execute", id: "component.create", params: { name, ...(parent !== undefined ? { parent } : {}) } }, "a part")).component!;
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.circle.center", params: { center: [0, 0], radius: 5 } }, "a circle");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    await mutated({ op: "solid.extrude", params: { distance: 30, name: "Rod" } }, "a rod");
    return made;
  };
  /** The coil dialog with the rod's wall clicked at its place `k`, over two turns. */
  const about = async (k: number) => {
    const snap = snapshot(), view = snap.bodies.filter((b) => b.name === "Rod")[k]!, wall = view.faces.find((f) => f.wall)!.wall!;
    useStore.setState({ dialog: null, selection: [] });
    await start("solid.coil");
    patch({ revolutions: "2", pitch: "4 mm", sectionSize: "2 mm", ...coilFromWall("Rod", wall, pickFrames(snap, view, dialogComponent(snap, undefined))) });
    expect(recorded()).toBe(true);
    return wall;
  };

  it("stands where a further placement of a part was clicked, and cuts the part itself", async () => {
    await connected();
    const made = await part("Motor");
    await mutated({ op: "execute", id: "occurrence.copy", params: { component: made, translate: [200, 0, 0] } }, "again beside it");
    await mutated({ op: "execute", id: "component.activate", params: { component: "root" } }, "work in the design");
    await about(1);
    expect(dialog("coil").base[0]).toBe("200 mm");
    await mutated(coilCall(dialog("coil")) as OpCall, "a coil there");
    const coil = snapshot().state.bodies.find((b) => b.name !== "Rod")!.measures.bbox;
    expect((coil.min[0] + coil.max[0]) / 2).toBeCloseTo(200, 0);
    // A cut of the part shows at each of its places; a base changed by hand goes along.
    await about(1);
    patch({ base: ["200", "0", "10"], operation: "cut", targets: ["Rod"] });
    const before = volume("Rod");
    await mutated(coilCall(dialog("coil")) as OpCall, "a groove in the part");
    expect(volume("Rod")).toBeLessThan(before - 30);
  });

  it("reaches a part by its first placement in the design's order, not by the one nearest the design", async () => {
    await connected();
    const frame = (await mutated({ op: "execute", id: "component.create", params: { name: "Frame" } }, "a frame")).component!;
    await mutated({ op: "execute", id: "occurrence.move", params: { occurrence: snapshot().state.occurrences![0]!.id, move_grounded: true, translate: [0, 0, 50] } }, "lifted");
    const made = await part("Motor", frame);
    await mutated({ op: "execute", id: "component.activate", params: { component: "root" } }, "work in the design");
    await mutated({ op: "execute", id: "occurrence.copy", params: { component: made, translate: [200, 0, 0], parent: "root" } }, "one in the design itself");
    // Drawn first: the copy, a level up from the one in the frame.
    const places = snapshot().bodies.filter((b) => b.name === "Rod").map((b) => b.faces.find((f) => f.wall)!.wall!.origin);
    expect(places.map((o) => Math.round(o[0]))).toEqual([200, 0]);
    for (const k of [0, 1]) {
      await about(k);
      const [x, y, z] = dialog("coil").base.map(parseFloat);
      patch({ base: [`${x}`, `${y}`, `${z! + 10}`], operation: "cut", targets: ["Rod"] });
      expect(coilCall(dialog("coil"))).toMatchObject({ params: { base: [0, 0, 60] } });
    }
    const before = volume("Rod");
    await mutated(coilCall(dialog("coil")) as OpCall, "a groove in the part");
    expect(volume("Rod")).toBeLessThan(before - 30);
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
    const snap = snapshot(), view = snap.bodies.find((b) => b.name === body)!, { ref } = view.faces[face]!;
    return threadClick(dialog("thread"), snap, view, face, { ref: { step: ref!.step, role: ref!.role! }, label: "a face" }, useStore.getState().meshes.get(view.meshId), at);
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

  it("Edit Thread on a rod turned over since takes the end clicked, where it was before the move", async () => {
    const face = await rod();
    useStore.setState({ selection: [{ kind: "face", body: "Rod", index: face }] });
    await start("solid.thread");
    patch({ extent: "length", length: "6", from: [5, 0, 28] });
    const step = (await mutated(threadCall(dialog("thread")) as OpCall, "six millimetres from the top")).feature;
    // The rod's old top is now at z = 70 and its old foot at z = 100.
    await mutated({ op: "execute", id: "solid.move", params: { bodies: ["Rod"], axis: [1, 0, 0], angle: 180, translate: [0, 0, 100] } }, "upside down, higher up");
    expect(threadedZ()).toEqual([70, 76]);
    await editFeature(step);
    const wall = snapshot().bodies[0]!.faces.findIndex((f) => f.wall);
    const picked = clicked("Rod", wall, [5, 0, 99]) as Partial<Dialog> & { from: readonly number[] };
    expect(picked).toMatchObject({ face: dialog("thread").face });
    expect(picked.from[2]).toBeCloseTo(1, 9);
    patch(picked);
    await mutated(threadCall(dialog("thread")) as OpCall, "from the end that is on top now");
    expect(threadedZ()).toEqual([94, 100]);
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
    // A click over each place's top side says which one it is on.
    camera.set({ ...DEFAULT_CAMERA, target: [15, 25, 100], distance: 200 });
    Object.assign(viewport, { width: 800, height: 600, bounds: null });
    syncCamera(camera.get());
    const { meshes } = useStore.getState();
    for (const [y, placement] of [[0, undefined], [50, 1]] as const) {
      const at = project([15, y, 105]);
      const hit = pickAt(at.x, at.y, { bodies: snap.bodies, meshes, hidden: new Set(), planeSize: 0, accept: new Set(["face"]), planesXray: false });
      expect(hit?.sel).toMatchObject({ kind: "face", body: "Rod" });
      expect(hit?.placement).toBe(placement);
    }
    const face = places[0]!.faces.findIndex((f) => f.wall);
    expect(places[0]!.faces[face]!.wall!.axis[0]).not.toBeCloseTo(0, 6);
    for (const [k, y] of [[0, 0], [1, 50]] as const) {
      const own = applyPoint(pickFrames(snap, places[k]!, part).seen, [28, y + 5, 100]);
      [0, 5, 28].forEach((x, i) => expect(own[i]).toBeCloseTo(x, 9));
    }
    // From the design itself, what is made there stays where it was clicked, and what changes the body goes to the same
    // point of its first place, which replay reads a body of another component at.
    const far = pickFrames(snap, places[1]!, "root");
    applyPoint(far.seen, [28, 55, 100]).forEach((x, i) => expect(x).toBeCloseTo([28, 55, 100][i]!, 9));
    applyPoint(far.read, [28, 55, 100]).forEach((x, i) => expect(x).toBeCloseTo([28, 5, 100][i]!, 9));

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

  it("keeps to the wall the thread is on: not another part of the shaft, and back again from another wall", async () => {
    // A shaft 10 across with a wider collar from 12 to 18, and a rod beside it, made before the thread.
    await rod();
    const cylinder = async (x: number, r: number, z: number, height: number, rest: object) => {
      await mutated({ op: "sketch.create", params: { plane: { origin: [0, 0, z], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } } }, "a sketch");
      await mutated({ op: "sketch.edit", command: "sketch.circle.center", params: { center: [x, 0], radius: r } }, "a circle");
      await mutated({ op: "sketch.finish", params: {} }, "done");
      await mutated({ op: "solid.extrude", params: { distance: height, ...rest } }, "a cylinder");
    };
    await cylinder(0, 6, 12, 6, { operation: "join", targets: ["Rod"] });
    await cylinder(40, 5, 0, 30, { name: "Other" });
    /** The body's 10 mm wall that holds this height. */
    const wallAt = (body: string, z: number) => {
      const view = snapshot().bodies.find((b) => b.name === body)!, mesh = useStore.getState().meshes.get(view.meshId)!;
      return view.faces.findIndex((f, k) => {
        if (!f.wall || Math.abs(f.wall.radius - 5) > 0.1) return false;
        const range = mesh.faces[k]!, zs = Array.from({ length: range.count }, (_, i) => mesh.positions[3 * mesh.indices[range.start + i]! + 2]!);
        return Math.min(...zs) < z && z < Math.max(...zs);
      });
    };
    useStore.setState({ selection: [{ kind: "face", body: "Rod", index: wallAt("Rod", 5) }] });
    await start("solid.thread");
    patch({ modeled: true, extent: "length", length: "6", from: [5, 0, 1] });
    const step = (await mutated(threadCall(dialog("thread")) as OpCall, "a thread on the lower end")).feature;
    expect(threadedZ()).toEqual([0, 6]);
    const recorded = snapshot().steps.find((x) => x.stepId === step)!.params["face"];

    await editFeature(step);
    expect(clicked("Rod", wallAt("Rod", 28), [5, 0, 28])).toMatch(/click the wall the thread runs on/);
    patch(clicked("Other", wallAt("Other", 28), [45, 0, 28]) as Partial<Dialog>);
    expect(dialog("thread").face!.ref).not.toEqual(recorded);
    patch(clicked("Rod", wallAt("Rod", 8), [5, 0, 11]) as Partial<Dialog>);
    expect(dialog("thread")).toMatchObject({ face: { ref: recorded }, from: [5, 0, 11] });
    await mutated(threadCall(dialog("thread")) as OpCall, "from the collar down");
    expect(threadedZ()).toEqual([6, 12]);
  });

  it("takes a click on the wall a rebind put the thread on", async () => {
    await rod();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.circle.center", params: { center: [40, 0], radius: 5 } }, "a circle");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    const second = (await mutated({ op: "solid.extrude", params: { distance: 30, name: "Other" } }, "another rod")).feature;
    const round = (body: string) => snapshot().bodies.find((b) => b.name === body)!.faces.findIndex((f) => f.wall);
    useStore.setState({ selection: [{ kind: "face", body: "Other", index: round("Other") }] });
    await start("solid.thread");
    patch({ modeled: true, extent: "length", length: "6", from: [45, 0, 1] });
    const step = (await mutated(threadCall(dialog("thread")) as OpCall, "a thread on it")).feature;
    const first = snapshot().bodies.find((b) => b.name === "Rod")!.faces[round("Rod")]!.ref!;
    await mutated({ op: "retract", stepId: second }, "without it");
    await mutated({ op: "resolve", conflictKey: snapshot().state.conflicts[0]!.conflictKey, choice: { rebind: { step: first.step, role: first.role! } } }, "on the first rod");
    expect(threadedZ()).toEqual([0, 6]);
    await editFeature(step);
    patch(clicked("Rod", snapshot().bodies[0]!.faces.findIndex((f) => f.wall && f.ref!.role!.includes("side:")), [5, 0, 28]) as Partial<Dialog>);
    await mutated(threadCall(dialog("thread")) as OpCall, "from its other end");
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
