// Offset Plane and Plane at Angle in the app (ui-egui dialogs.rs Kind::OffsetPlane and Kind::AnglePlane at b01cd951),
// through the store over an in-process runtime: the dialogs and the calls they send, what a pick becomes, how a plane is
// shown, picked, hidden, renamed and edited, and that a sketch on it moves with it. And the same planes as an agent sees
// them: the selection, a mark's reference, the picture drawn without a browser.

import * as THREE from "three";
import { describe, expect, it } from "vitest";
import type { OpCall } from "../src/runtime/protocol.js";
import { dialogOf } from "../src/runtime/demo-track.js";
import { disabledReason, lastCommand, start } from "../src/ui/actions.js";
import { selectionNow } from "../src/ui/agent/selection.js";
import { COMMANDS, IMPLEMENTED } from "../src/ui/commands.js";
import { planeDialogPatch } from "../src/ui/dialogs/planePicks.js";
import { anglePlaneCall, editPlaneDialog, offsetPlaneCall } from "../src/ui/dialogs/planes.js";
import { namedPlaneFrame } from "../src/ui/dialogs/insertSvg.js";
import { deleteDatum, datumMenuItems, renameDatum, selectedDatums, useDatumRename } from "../src/ui/planeActions.js";
import { editFeature } from "../src/ui/shell/Browser.js";
import { featureFolder, featureList } from "../src/ui/shell/features.js";
import { useStore, type Dialog, type Sel } from "../src/ui/store.js";
import { dialogFields, parseTrack } from "../src/ui/track.js";
import { camera, DEFAULT_CAMERA, originSize } from "../src/ui/viewport/camera.js";
import { pickAt } from "../src/ui/viewport/pick.js";
import { planeDialogClick } from "../src/ui/viewport/planePick.js";
import { cameraFor, syncCamera, toScreen, view } from "../src/ui/viewport/view.js";
import { planeQuad, planesInScene, rayPlane } from "../src/view/planes.js";
import { pointsOf, resolveRef } from "../src/view/refs.js";
import { renderScene } from "../src/view/render.js";
import { sceneBounds, sceneOfSnapshot } from "../src/view/scene.js";
import { expectClose } from "./support.js";
import { connected, mutated, standInKeys } from "./ui-support.js";

const state = () => useStore.getState();
const snap = () => state().snapshot!;
const plane = (id: string) => snap().planes!.find((p) => p.id === id)!;
const dialog = <K extends "offsetPlane" | "anglePlane">(kind: K) => {
  const d = state().dialog;
  expect(d?.kind).toBe(kind);
  return d as Extract<Dialog, { kind: K }>;
};
/** What the open dialog does with `sel` clicked in the view or a list. */
const click = (sel: Sel) => {
  const patch = planeDialogPatch(state().dialog as Parameters<typeof planeDialogPatch>[0], sel);
  if (patch && !("refused" in patch)) state().patchDialog(patch);
  return patch;
};
const sent = (c: OpCall | string) => {
  if (typeof c === "string") throw new Error(c);
  return c;
};

/** A 40 × 30 × 20 block and the runtime that holds it; its extrude's step, its top face and the edge along that face's front. */
async function block() {
  const rt = await connected();
  const sketch = (await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch")).feature;
  await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "a rectangle");
  await mutated({ op: "sketch.finish", params: {} }, "done");
  const step = (await mutated({ op: "solid.extrude", params: { sketch, distance: 20, name: "Block" } }, "a block")).feature;
  const b = snap().bodies.find((x) => x.name === "Block")!;
  const at = (list: readonly { ref: { role?: string } | null }[], role: string) => list.findIndex((x) => x.ref?.role === role);
  return {
    rt, sketch, step,
    top: { kind: "face", body: "Block", index: at(b.faces, "top") } as const,
    edge: { kind: "edge", body: "Block", index: at(b.edges, "side:l1|top") } as const,
  };
}

const offset = async (params: Record<string, unknown>) => (await mutated({ op: "execute", id: "construct.plane.offset", params }, "a plane")).feature;

describe("the Offset Plane dialog", () => {
  it("is on SOLID › CONSTRUCT, takes the selected face, and makes the plane its fields say", async () => {
    const { step, top } = await block();
    for (const id of ["construct.plane.offset", "construct.plane.at_angle"]) {
      expect(IMPLEMENTED.has(id)).toBe(true);
      expect(COMMANDS.find((c) => c.id === id)).toMatchObject({ tab: "SOLID", panel: "CONSTRUCT" });
      expect(disabledReason(id)).toBeNull();
    }
    state().select(top);
    await start("construct.plane.offset");
    expect(lastCommand()).toBe("construct.plane.offset");
    expect(dialog("offsetPlane")).toMatchObject({ base: { ref: { face: { step, role: "top" } } }, through: null, distance: "0 mm" });
    state().patchDialog({ distance: " " });
    expect(offsetPlaneCall(dialog("offsetPlane"))).toMatch(/^Distance must be a length/);
    state().patchDialog({ distance: "5" });
    const call = sent(offsetPlaneCall(dialog("offsetPlane")));
    expect(call).toEqual({ op: "execute", id: "construct.plane.offset", params: { base: { face: { step, role: "top" } }, offset: 5 } });
    const made = await mutated(call, "a plane");
    expect(plane(made.feature)).toMatchObject({ name: "Plane1", frame: { origin: [20, 15, 25] } });
  });

  it("asks for a plane first, and sends no distance while it goes through a point", async () => {
    const { sketch } = await block();
    await start("construct.plane.offset");
    expect(offsetPlaneCall(dialog("offsetPlane"))).toMatch(/^pick a plane/);
    click({ kind: "plane", name: "XY" });
    state().patchDialog({ active: "through" });
    const corner = snap().bodies[0]!.vertices!.findIndex((v) => v.point[2] > 19 && v.point[0] > 39);
    click({ kind: "vertex", body: "Block", index: corner });
    const call = sent(offsetPlaneCall(dialog("offsetPlane"))) as Extract<OpCall, { op: "execute" }>;
    expect(Object.keys(call.params!).sort()).toEqual(["base", "through"]);
    expectClose(plane((await mutated(call, "through a corner")).feature).frame.origin, [0, 0, 20]);
    // A finished sketch's row is the plane it is on.
    await start("construct.plane.offset");
    click({ kind: "sketch", step: sketch });
    expect(dialog("offsetPlane").base).toEqual({ ref: { sketch }, label: "Sketch1" });
  });
});

describe("the Plane at Angle dialog", () => {
  it("goes from its plane to its axis, and sends only the modes that apply", async () => {
    const { step, top, edge } = await block();
    await start("construct.plane.at_angle");
    expect(dialog("anglePlane")).toMatchObject({ base: null, axis: null, angle: "45 deg", throughAxis: true, active: "base" });
    expect(anglePlaneCall(dialog("anglePlane"))).toMatch(/^pick an axis/);
    click(top);
    expect(dialog("anglePlane").active).toBe("axis");
    click(edge);
    const axis = { edge: { step, role: "side:l1|top" } }, base = { face: { step, role: "top" } };
    expect(anglePlaneCall(dialog("anglePlane"))).toEqual({ op: "execute", id: "construct.plane.at_angle", params: { base, axis, angle: 45, through_axis: true } });
    state().patchDialog({ directionOnly: true });
    expect(anglePlaneCall(dialog("anglePlane"))).toEqual({ op: "execute", id: "construct.plane.at_angle", params: { base, axis, angle: 45, direction_only: true } });
    state().patchDialog({ reverse: true });
    expect(anglePlaneCall(dialog("anglePlane"))).toEqual({ op: "execute", id: "construct.plane.at_angle", params: { base, axis, angle: 45, direction_only: true, reverse: true } });
    state().patchDialog({ base: null });
    expect(anglePlaneCall(dialog("anglePlane"))).toMatch(/^pick a plane/);
    state().patchDialog({ directionOnly: false, angle: "tilt" });
    expect(sent(anglePlaneCall(dialog("anglePlane")))).toMatchObject({ params: { axis, angle: "tilt" } });
  });

  it("reverses the normal of a plane, and turns it back in an edit", async () => {
    await block();
    const p = await offset({ base: "XY", offset: 5, reverse: true });
    await editFeature(p);
    expect(dialog("offsetPlane").reverse).toBe(true);
    state().patchDialog({ reverse: false });
    expect(offsetPlaneCall(dialog("offsetPlane"))).toEqual({ op: "amend", stepId: p, params: { base: "XY", offset: 5, through: null, reverse: null } });
    await mutated(sent(offsetPlaneCall(dialog("offsetPlane"))), "turned back");
    expect(plane(p).frame.normal).toEqual([0, 0, 1]);
  });

  it("starts with the selected face as the plane, or the selected edge as the axis", async () => {
    const { step, top, edge } = await block();
    state().select(edge);
    await start("construct.plane.at_angle");
    expect(dialog("anglePlane")).toMatchObject({ base: null, active: "axis" });
    expect(dialog("anglePlane").axis).not.toBeNull();
    state().openDialog(null);
    state().select(top);
    await start("construct.plane.at_angle");
    expect(dialog("anglePlane")).toMatchObject({ axis: null, active: "axis" });
    expect(dialog("anglePlane").base).not.toBeNull();
    // Both, the face first: a face may be an axis too, but this one is the plane.
    state().openDialog(null);
    state().select(top);
    state().select(edge, "toggle");
    await start("construct.plane.at_angle");
    expect(dialog("anglePlane")).toMatchObject({ base: { ref: { face: { step, role: "top" } } }, axis: { ref: { edge: { step, role: "side:l1|top" } } } });
  });
});

describe("editing a construction plane", () => {
  it("opens with what the step holds, and OK moves the sketch on it", async () => {
    const { step } = await block();
    const p = await offset({ base: { face: { step, role: "top" } }, offset: 5 });
    state().select({ kind: "cplane", step: p });
    await start("sketch.create");
    const on = snap().sketches.at(-1)!;
    expect(snap().steps.find((s) => s.stepId === on.stepId)!.params["plane"]).toBe(p);
    await mutated({ op: "sketch.edit", command: "sketch.circle.center", params: { center: [0, 0], radius: 3 } }, "a circle");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    await editFeature(p);
    expect(dialog("offsetPlane")).toMatchObject({ editing: p, distance: "5 mm", base: { ref: { face: { step, role: "top" } } } });
    state().patchDialog({ distance: "11 mm" });
    await mutated(sent(offsetPlaneCall(dialog("offsetPlane"))), "higher");
    expectClose(snap().sketches.find((k) => k.stepId === on.stepId)!.frame.origin, [20, 15, 31]);
  });

  it("takes out what the dialog cleared", async () => {
    const { sketch } = await block();
    const p = await offset({ base: "YZ", through: { sketch, point: "l2.start" } });
    await editFeature(p);
    expect(dialog("offsetPlane")).toMatchObject({ through: { ref: { sketch, point: "l2.start" } }, active: "through" });
    state().patchDialog({ through: null, distance: "7" });
    expect(offsetPlaneCall(dialog("offsetPlane"))).toEqual({ op: "amend", stepId: p, params: { base: "YZ", offset: 7, through: null, reverse: null } });
    await mutated(sent(offsetPlaneCall(dialog("offsetPlane"))), "at a distance");
    expectClose(plane(p).frame.origin, [7, 0, 0]);
    // An angle's edit keeps its modes.
    const t = (await mutated({ op: "execute", id: "construct.plane.at_angle", params: { base: p, axis: { origin: [0, 0, 5], dir: [0, 1, 0] }, angle: 30, through_axis: true } }, "a leaning plane")).feature;
    await editFeature(t);
    const d = dialog("anglePlane");
    expect(d).toMatchObject({ base: { ref: p, label: "Plane1" }, angle: "30 deg", throughAxis: true, directionOnly: false });
    const was = plane(t).frame;
    await mutated(sent(anglePlaneCall(d)), "OK unchanged");
    expect(plane(t).frame).toEqual(was);
  });
});

describe("editing a construction plane whose base changes", () => {
  it("drops `centred` with the face it was given for", async () => {
    const { step } = await block();
    const p = await offset({ base: { face: { step, role: "top" } }, offset: 5, centred: false });
    await editFeature(p);
    // The same face keeps its origin where it was.
    await mutated(sent(offsetPlaneCall(dialog("offsetPlane"))), "OK unchanged");
    expectClose(plane(p).frame.origin, [0, 0, 25]);
    click({ kind: "plane", name: "XY" });
    await mutated(sent(offsetPlaneCall(dialog("offsetPlane"))), "from XY");
    expectClose(plane(p).frame.origin, [0, 0, 5]);
    expect(snap().steps.find((s) => s.stepId === p)!.params).not.toHaveProperty("centred");
  });

  it("takes a new distance while its base is one a rebind answers", async () => {
    const { step } = await block();
    const gone = await offset({ base: "XY", offset: 50 });
    const p = await offset({ base: gone, offset: 1 });
    await mutated({ op: "retract", stepId: gone }, "delete the plane it is measured from");
    await mutated({ op: "resolve", conflictKey: snap().state.conflicts[0]!.conflictKey, choice: { rebind: { step, role: "top" } } }, "from the block's top");
    await editFeature(p);
    state().patchDialog({ distance: "9" });
    await mutated(sent(offsetPlaneCall(dialog("offsetPlane"))), "higher");
    // Above the middle of the block's top, 40 × 30 mm.
    expectClose(plane(p).frame.origin, [20, 15, 29]);
  });
});

describe("a construction plane in the view and the lists", () => {
  /** What a click at the middle of the 800 × 600 view picks, looking down from above onto (x, y, z). */
  const down = (target: [number, number, number], accept: readonly Sel["kind"][], planesXray = false) => {
    camera.set({ ...DEFAULT_CAMERA, target, distance: 300 });
    syncCamera(camera.get());
    const at = toScreen(target)!;
    const s = state();
    const planes = planesInScene((snap().planes ?? []).filter((q) => !s.hiddenPlanes.has(q.id)), originSize(camera.get()), s);
    return pickAt(at.x, at.y, { bodies: snap().bodies, meshes: s.meshes, hidden: s.hiddenBodies, planes, planeSize: 0, accept: new Set(accept), planesXray })?.sel ?? null;
  };

  it("is picked where it is seen: before the body behind it, not through one in front", async () => {
    const { step } = await block();
    const above = await offset({ base: { face: { step, role: "top" } }, offset: 5 });
    const inside = await offset({ base: "XY", offset: 10 });
    expect(down([20, 15, 25], ["face", "cplane"])).toEqual({ kind: "cplane", step: above });
    // Hidden, the block's top is under the pointer, and the plane inside the block is behind it.
    state().togglePlane(above);
    expect(down([20, 15, 20], ["face", "cplane"])).toMatchObject({ kind: "face", body: "Block" });
    state().togglePlane(inside);
    expect(state().hiddenPlanes).toEqual(new Set([above, inside]));
  });

  // Upstream's rule (viewport.rs #5431): the nearest plane is picked through the face that hides it, and a face at the
  // plane's own depth still wins.
  it("is picked through a body while a dialog waits for a plane, but not over a face it lies on", async () => {
    await block();
    const inside = await offset({ base: "XY", offset: 10 });
    expect(down([20, 15, 20], ["face", "cplane"])).toMatchObject({ kind: "face", body: "Block" });
    expect(down([20, 15, 20], ["face", "cplane"], true)).toEqual({ kind: "cplane", step: inside });
    state().togglePlane(inside);
    await offset({ base: "XY", offset: 20 });
    expect(down([20, 15, 20], ["face", "cplane"], true)).toMatchObject({ kind: "face", body: "Block" });
  });

  it("goes into an open dialog by a click in the view", async () => {
    const { step } = await block();
    const above = await offset({ base: { face: { step, role: "top" } }, offset: 5 });
    await start("construct.plane.offset");
    camera.set({ ...DEFAULT_CAMERA, target: [20, 15, 25], distance: 300 });
    syncCamera(camera.get());
    const at = toScreen([20, 15, 25])!;
    expect(planeDialogClick(at.x, at.y, () => ({ sel: { kind: "cplane", step: above }, point: new THREE.Vector3(20, 15, 25) }))).toBe(true);
    expect(dialog("offsetPlane").base).toEqual({ ref: above, label: "Plane1" });
  });

  it("has its own name in the timeline, stays out of the Features folder, and is renamed, hidden and deleted", async () => {
    await block();
    const p = await offset({ base: "XY", offset: 30, name: "Lid" });
    expect(featureList(snap()).at(-1)).toMatchObject({ step: p, name: "Lid", icon: "plane" });
    expect(featureFolder(snap()).map((f) => f.step)).not.toContain(p);
    state().select({ kind: "cplane", step: p });
    expect(selectedDatums().map((x) => x.id)).toEqual([p]);
    expect(datumMenuItems(p).flatMap((x) => (x === "sep" ? [] : [(x as { label: string }).label]))).toEqual(["Create Sketch", "Offset Plane", "Plane at Angle", "Section View", "Edit Feature", "Rename", "Show/Hide", "Delete"]);
    const key = await standInKeys();
    key("F2");
    expect(useDatumRename.getState().id).toBe(p);
    useDatumRename.setState({ id: null });
    await renameDatum(p, "  Cover ");
    expect(plane(p).name).toBe("Cover");
    key("v");
    expect(state().hiddenPlanes.has(p)).toBe(true);
    key("v");
    expect(state().hiddenPlanes.has(p)).toBe(false);
    key("Delete");
    await expect.poll(() => snap().planes ?? []).toEqual([]);
    // What is gone is no longer selected.
    await expect.poll(() => state().selection).toEqual([]);
  });

  it("of a component is drawn where the component stands", async () => {
    await connected();
    await mutated({ op: "execute", id: "component.create", params: { name: "Part", transform: [1, 0, 0, 50, 0, 1, 0, 0, 0, 0, 1, 100] } }, "a part");
    const p = await offset({ base: "XY", offset: 7 });
    expectClose(plane(p).frame.origin, [50, 0, 107]);
    expectClose(snap().state.planes!.find((x) => x.id === p)!.frame.origin, [0, 0, 7]);
  });

  it("is not deleted from under a sketch that was rebound to it, or that lies on a plane measured from a sketch on it", async () => {
    await connected();
    const lost = await offset({ base: "XY", offset: 5, name: "Lost" });
    const low = await offset({ base: "XY", offset: 10, name: "Low" });
    const on = (await mutated({ op: "sketch.create", params: { plane: lost } }, "a sketch")).feature;
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [4, 4] } }, "a rectangle");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    await mutated({ op: "retract", stepId: lost }, "drop the plane");
    await mutated({ op: "resolve", conflictKey: snap().state.conflicts[0]!.conflictKey, choice: { rebind: { step: low, role: "plane" } } }, "the other plane");
    const high = await offset({ base: { sketch: on }, offset: 10, name: "High" });
    await mutated({ op: "sketch.create", params: { plane: high } }, "a sketch above");
    expect([...snap().state.sketchPlanes!].sort()).toEqual([low, high].sort());
    await deleteDatum(low);
    expect(state().status).toMatchObject({ text: "Delete: the open sketch lies on Low. Finish the sketch first" });
    expect(snap().planes!.map((x) => x.name)).toEqual(["Low", "High"]);
    await mutated({ op: "sketch.finish", params: {} }, "done");
    expect(snap().state.sketchPlanes).toBeUndefined();
  });

  it("takes a sketch's line as the axis and its point to turn about, clicked in the view", async () => {
    await connected();
    const sketch = (await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch")).feature;
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [40, 0]] } }, "a line");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    camera.set({ ...DEFAULT_CAMERA, target: [20, 0, 0], distance: 200 });
    syncCamera(camera.get());
    const press = (p: [number, number, number]) => {
      const at = toScreen(p)!;
      return planeDialogClick(at.x, at.y, () => null);
    };
    await start("construct.plane.at_angle");
    state().patchDialog({ active: "axis" });
    expect(press([20, 0, 0])).toBe(true);
    const line = snap().sketches[0]!.curves.find((c) => c.type === "line")!.id;
    expect(dialog("anglePlane").axis!.ref).toEqual({ sketch, curve: line });
    state().openDialog(null);
    await start("construct.plane.offset");
    state().patchDialog({ active: "through" });
    press([40, 0, 0]);
    const end = snap().sketches[0]!.points.find((x) => x.pos[0] === 40)!.id;
    expect(dialog("offsetPlane").through!.ref).toEqual({ sketch, point: end });
  });

  it("refuses a sketch as the plane an angle is measured from, and says so", async () => {
    const { sketch } = await block();
    await start("construct.plane.at_angle");
    expect(click({ kind: "sketch", step: sketch })).toMatchObject({ refused: expect.stringMatching(/^Plane at Angle: pick a plane/) as string });
    expect(dialog("anglePlane").base).toBeNull();
  });

  it("is not deleted from under the open sketch, on it or on a plane measured from it", async () => {
    await connected();
    const low = await offset({ base: "XY", offset: 10, name: "Low" });
    const high = await offset({ base: low, offset: 10, name: "High" });
    const beside = await offset({ base: "XY", offset: -5, name: "Beside" });
    await mutated({ op: "sketch.create", params: { plane: high } }, "a sketch");
    const key = await standInKeys();
    for (const [step, name] of [[low, "Low"], [high, "High"]] as const) {
      state().select({ kind: "cplane", step });
      key("Delete");
      expect(state().status).toMatchObject({ text: `Delete: the open sketch lies on ${name}. Finish the sketch first` });
    }
    state().select({ kind: "cplane", step: beside });
    key("Delete");
    await expect.poll(() => snap().planes!.map((x) => x.name)).toEqual(["Low", "High"]);
    // Finished, it goes as any step does, and the sketch asks for another plane.
    await mutated({ op: "sketch.finish", params: {} }, "done");
    state().select({ kind: "cplane", step: high });
    key("Delete");
    await expect.poll(() => snap().planes!.map((x) => x.name)).toEqual(["Low"]);
    expect(snap().state.conflicts).toHaveLength(1);
  });

  it("is where Insert SVG draws its ghost once picked, as an origin plane is", async () => {
    await block();
    const p = await offset({ base: "XY", offset: 30 });
    expect(namedPlaneFrame(p, snap().planes)).toEqual(plane(p).frame);
    expect(namedPlaneFrame("XZ", snap().planes)!.normal).toEqual([0, 1, 0]);
    expect(namedPlaneFrame("gone", snap().planes)).toBeNull();
  });

  it("follows a preview of its distance", async () => {
    const { rt } = await block();
    const p = await offset({ base: "XY", offset: 30 });
    const r = rt.handle({ kind: "preview", call: { op: "amend", stepId: p, params: { offset: 44 } } });
    if (r.kind !== "preview" || !r.ok) throw new Error("no preview");
    expectClose(r.preview.planes!.find((q) => q.id === p)!.frame.origin, [0, 0, 44]);
    expectClose(plane(p).frame.origin, [0, 0, 30]);
  });
});

describe("construction planes as an agent sees them", () => {
  it("reads the selected plane with the reference commands take, and marks it by name or step", async () => {
    await block();
    const p = await offset({ base: "XY", offset: 30, name: "Lid" });
    state().select({ kind: "cplane", step: p });
    expect(JSON.stringify(selectionNow())).toContain(JSON.stringify({ step: p, role: "plane" }));
    const scene = sceneOfSnapshot({ ...snap(), meshes: Object.fromEntries(state().meshes) });
    const found = [{ kind: "cplane", step: p }];
    for (const ref of [p, "Lid", { plane: "Lid" }, { plane: p }, { step: p, role: "plane" }]) expect(resolveRef(ref, scene)).toEqual(found);
    expect(resolveRef({ plane: "Block" }, scene)).toEqual([]);
    const look = { ...DEFAULT_CAMERA, distance: 200 };
    expect(pointsOf(found[0] as never, scene, look)).toEqual(planeQuad(planesInScene([plane(p)], originSize(look), scene)[0]!));
    // The camera sizes a plane, so what the view frames is the design without it.
    expect(sceneBounds(scene)!.max[2]).toBeCloseTo(20, 9);
  });

  it("is not cut off by the near and far planes, however far from the design", () => {
    view.bounds = { min: [0, 0, 0], max: [40, 30, 20] };
    view.guides = [[0, 0, 5000]];
    try {
      const c = { ...DEFAULT_CAMERA, target: [20, 15, 10] as [number, number, number], pitch: Math.PI / 2 - 0.01, distance: 100 };
      const { near, far, position } = cameraFor(c, 640, 400);
      const depth = position.z - 5000;
      expect(depth).toBeGreaterThan(near);
      expect(depth).toBeLessThan(far);
    } finally {
      view.bounds = null;
      view.guides = [];
    }
  });

  // Upstream's sizes (viewport_plane_target_tests.rs a_midplane_shows_round_the_part_when_zoomed_in,
  // a_plane_offset_from_a_face_is_drawn_over_the_face), worked out by hand for the 40 x 30 x 20 block.
  it("is sized by the zoom, and covers its face and the bodies it passes through", async () => {
    const { step } = await block();
    const over = await offset({ base: "XY", offset: 30 });
    const inside = await offset({ base: "XY", offset: 10 });
    const lid = await offset({ base: { face: { step, role: "top" } }, offset: 5 });
    const scene = sceneOfSnapshot({ ...snap(), meshes: Object.fromEntries(state().meshes) });
    const at = (id: string, size: number) => planesInScene([plane(id)], size, scene)[0]!.extent;
    // A square of 1.2 origin squares either way.
    expectClose(at(over, 5), [-6, -6, 6, 6]);
    expectClose(at(over, 50), [-60, -60, 60, 60]);
    // The block's 40 x 30 with a tenth of 40 round it, until the square is larger.
    expectClose(at(inside, 1), [-4, -4, 44, 34]);
    expectClose(at(inside, 50), [-60, -60, 60, 60]);
    // The top face with the same tenth, about its centre; zoomed out, a quarter of the square.
    expectClose(at(lid, 5), [-24, -19, 24, 19]);
    expectClose(at(lid, 1000), [-300, -300, 300, 300]);
  });

  it("draws the plane in a picture made without a browser, unless it is hidden", async () => {
    await block();
    const p = await offset({ base: "XY", offset: 30 });
    const scene = sceneOfSnapshot({ ...snap(), meshes: Object.fromEntries(state().meshes) });
    const look = { ...DEFAULT_CAMERA, target: [20, 15, 15] as [number, number, number], distance: 200 };
    const shown = renderScene(scene, look, 320, 240).img.data;
    const hidden = renderScene({ ...scene, hiddenPlanes: new Set([p]) }, look, 320, 240).img.data;
    const bare = renderScene({ ...scene, snapshot: { ...snap(), planes: [] } }, look, 320, 240).img.data;
    let moved = 0;
    for (let i = 0; i < shown.length; i += 4) if (shown[i] !== hidden[i] || shown[i + 1] !== hidden[i + 1] || shown[i + 2] !== hidden[i + 2]) moved++;
    expect(moved).toBeGreaterThan(200);
    expect(Buffer.from(hidden).equals(Buffer.from(bare))).toBe(true);
  });

  it("meets a ray only inside the rectangle it shows", () => {
    const p = { frame: { origin: [0, 0, 10], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] }, extent: [-5, -5, 5, 5] } as const;
    expect(rayPlane({ origin: [1, 2, 30], dir: [0, 0, -1] }, p)).toBe(20);
    expect(rayPlane({ origin: [6, 2, 30], dir: [0, 0, -1] }, p)).toBeNull();
    expect(rayPlane({ origin: [1, 2, 30], dir: [0, 0, 1] }, p)).toBeNull();
    expect(rayPlane({ origin: [1, 2, 10], dir: [1, 0, 0] }, p)).toBeNull();
  });
});

describe("the plane dialogs in a recording", () => {
  it("show what the call sends, and are read back from a track", () => {
    const step = "01KDVDP6A8KJ9N3V3Z482PDN11";
    const cards = [
      dialogOf({ op: "execute", id: "construct.plane.offset", params: { base: { face: { step, role: "top" } }, offset: 5 } })!,
      dialogOf({ op: "execute", id: "construct.plane.offset", params: { base: step, through: { sketch: step, point: "l2.start" } } })!,
      dialogOf({ op: "execute", id: "construct.plane.at_angle", params: { base: "XY", axis: { edge: { step, role: "side:l1|top" } }, angle: 70 } })!,
      editPlaneDialog(step, "construct.plane.at_angle", { axis: "X", angle: "tilt" }, null),
    ];
    expect(cards.map(dialogFields)).toEqual([
      [["Plane", "face top"], ["Distance", "5 mm"]],
      [["Plane", "a construction plane"], ["Through point", "point l2.start of a sketch"]],
      [["Plane", "XY plane"], ["Axis", "edge side:l1|top"], ["Angle", "70 deg"]],
      [["Axis", "X axis"], ["Angle", "tilt"]],
    ]);
    const header = JSON.stringify({ kind: "track", schema: 1, id: "t1", started: "2026-12-20T00:00:00Z", log: { first: "op-1", from: 0, to: 2 } });
    const lines = [...cards, { ...cards[0], active: "axis" }].map((d, i) => JSON.stringify({ rev: Math.min(i + 1, 2), t: 100 * i, kind: "dialog", dialog: d }));
    const parsed = parseTrack(`${header}\n${lines.join("\n")}\n`, { first: "op-1", revision: 2 });
    if (!parsed.ok) throw new Error("the track did not read");
    // The last has an input Offset Plane does not have: skipped.
    expect(parsed.events.map((e) => (e as { dialog: Dialog }).dialog.kind)).toEqual(["offsetPlane", "offsetPlane", "anglePlane", "anglePlane"]);
  });
});
