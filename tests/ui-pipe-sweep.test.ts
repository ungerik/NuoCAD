// The Pipe and Sweep dialogs (upstream ui-egui dialogs.rs:312 and :4806, dialogs_sweep.rs at b01cd951), step W9 of
// docs/plans/2026-12-18-3d-sketches.md, through the app's store over an in-process runtime: both sit in SOLID › CREATE,
// open as upstream opens them (nothing picked; a 5 mm solid pipe; a sweep that joins once there is a body), their fields
// go into the call as the commands take them, a bad field says why instead of sending, and Edit Feature opens the step
// with what it holds and OK amends it.

import { describe, expect, it } from "vitest";
import { defaultProfileSketch, disabledReason, lastCommand, start } from "../src/ui/actions.js";
import { pickBody, pickedBodies, takesBodies } from "../src/ui/dialogs/bodyPicks.js";
import { pipeCall, sweepCall } from "../src/ui/dialogs/calls.js";
import { consumedSketches, pathCurveAt, pathDialogSketches, sweepRegionAt, sweepRegionPatch, togglePath } from "../src/ui/dialogs/pathPicks.js";
import { defaultRegions } from "../src/ui/actions.js";
import { toScreen } from "../src/ui/viewport/view.js";
import { dialogOf } from "../src/runtime/demo-track.js";
import { editFeature } from "../src/ui/shell/Browser.js";
import { featureList } from "../src/ui/shell/features.js";
import { COMMANDS, IMPLEMENTED } from "../src/ui/commands.js";
import { dialogFields, parseTrack } from "../src/ui/track.js";
import { labelledSketches } from "../src/view/labels.js";
import { useStore, type Dialog } from "../src/ui/store.js";
import type { OpCall } from "../src/runtime/protocol.js";
import { connected, mutated } from "./ui-support.js";

const dialog = <K extends "pipe" | "sweep">(kind: K) => {
  const d = useStore.getState().dialog;
  expect(d?.kind).toBe(kind);
  return d as Extract<Dialog, { kind: K }>;
};
const volume = (name: string) => useStore.getState().snapshot!.state.bodies.find((b) => b.name === name)!.measures.volume_mm3!;
const rel = (a: number, b: number) => Math.abs(a - b) / Math.abs(b);

/** A 3D sketch with a line 40 up the Z axis (its wire) and, on XY, a sketch with a circle of radius 10 around it. */
async function rodParts(): Promise<{ route: string; wire: string; circle: string }> {
  await connected();
  const route = (await mutated({ op: "execute", id: "sketch.create3d", params: {} }, "a 3D sketch")).feature;
  const wire = (await mutated({ op: "execute", id: "sketch.line3d", params: { points: [[0, 0, 0], [0, 0, 40]] } }, "up the Z axis")).created!.wires![0]!;
  await mutated({ op: "sketch.finish", params: {} }, "done");
  const circle = (await mutated({ op: "sketch.create", params: { plane: "XY" } }, "the section's sketch")).feature;
  await mutated({ op: "sketch.edit", command: "sketch.circle.center", params: { center: [0, 0], radius: 10 } }, "a circle");
  await mutated({ op: "sketch.finish", params: {} }, "done");
  return { route, wire, circle };
}

describe("the Pipe dialog", () => {
  // Value: protects=Pipe is a toolbar command whose dialog opens as upstream's (no path, 5 mm, Solid, New Body), sends a
  // 3D wire's path and the diameter, refuses a hollow pipe without a wall and a path across sketches, and Edit Pipe
  // amends it; fails_when=the command stays agent-only, a field maps to the wrong key, Wall is sent for a solid pipe, or
  // an edit loses the path; why_new=the Pipe dialog is new; seam=none; no_claim=the canvas clicks (Viewport picks).
  it("opens on nothing picked, pipes along a 3D wire, and edits the pipe", async () => {
    const { route, wire, circle } = await rodParts();
    expect(IMPLEMENTED.has("solid.pipe")).toBe(true);
    expect(COMMANDS.find((c) => c.id === "solid.pipe")).toMatchObject({ tab: "SOLID", panel: "CREATE", icon: "pipe" });
    expect(disabledReason("solid.pipe")).toBeNull();
    await start("solid.pipe");
    expect(dialog("pipe")).toMatchObject({ path: [], diameter: "5 mm", hollow: false, wall: "" });
    expect(pipeCall(dialog("pipe"))).toMatch(/^select the path first/);
    const s = useStore.getState();
    s.patchDialog({ path: [{ sketch: route, curve: wire }, { sketch: circle, curve: "c1" }] });
    expect(pipeCall(dialog("pipe"))).toBe("the path curves must be in one sketch");
    s.patchDialog({ path: [{ sketch: route, curve: wire }], hollow: true });
    expect(pipeCall(dialog("pipe"))).toBe("type a wall thickness for a hollow pipe");
    s.patchDialog({ wall: "3 mm" });
    expect(pipeCall(dialog("pipe"))).toMatch(/Wall must be/);
    s.patchDialog({ hollow: false, diameter: "4" });
    const call = pipeCall(dialog("pipe"));
    // What Wall holds stays while Type is Solid (upstream dialogs_all_tests.rs:2134-2156), and is not sent.
    expect(call).toEqual({ op: "execute", id: "solid.pipe", params: { path_sketch: route, path: [wire], diameter: 4 } });
    const r = await mutated(call as OpCall, "a rod");
    expect(rel(volume("Body1"), Math.PI * 4 * 40)).toBeLessThan(1e-6);
    expect(featureList(useStore.getState().snapshot!).at(-1)).toMatchObject({ icon: "pipe" });
    s.openDialog(null);
    await editFeature(r.feature);
    expect(dialog("pipe")).toMatchObject({ editing: r.feature, path: [{ sketch: route, curve: wire }], diameter: "4 mm", hollow: false });
    useStore.getState().patchDialog({ hollow: true, wall: "1 mm" });
    const amend = pipeCall(dialog("pipe")) as Extract<OpCall, { op: "amend" }>;
    expect(amend.params).toEqual({ wall: 1, operation: null, targets: null, path_sketch: route, path: [wire], diameter: 4 });
    await mutated(amend, "hollow");
    expect(rel(volume("Body1"), Math.PI * (4 - 1) * 40)).toBeLessThan(1e-6);
    expect(dialogFields(dialog("pipe"))).toEqual([["Path", wire], ["Diameter", "4 mm"], ["Type", "Hollow"], ["Wall", "1 mm"]]);
  });

  // Value: protects=Pipe says why it cannot start with no finished sketch; fails_when=it opens a dialog that can only
  // fail; why_new=new command; seam=none; no_claim=none.
  it("needs a finished sketch", async () => {
    await connected();
    expect(disabledReason("solid.pipe")).toMatch(/no finished sketch/);
  });
});

describe("the Sweep dialog", () => {
  // Value: protects=Sweep opens as upstream's (nothing picked, Turn with Path, Join once there is a body), sends the
  // profile's picks, a path of another sketch's wire, Keep as Drawn and the targets, and Edit Sweep amends it keeping
  // its path; fails_when=a field maps to the wrong key, the path's sketch or orientation is lost, or an edit drops the
  // profiles; why_new=the Sweep dialog is new; seam=none; no_claim=the canvas clicks (Viewport picks).
  it("sweeps a picked profile along a 3D wire, and edits the sweep", async () => {
    const { route, wire, circle } = await rodParts();
    expect(IMPLEMENTED.has("solid.sweep")).toBe(true);
    expect(disabledReason("solid.sweep")).toBeNull();
    await start("solid.sweep");
    expect(dialog("sweep")).toMatchObject({ sketch: null, profiles: [], path: [], orientation: "perpendicular" });
    expect(dialog("sweep").operation).toBeUndefined();
    expect(sweepCall(dialog("sweep"))).toMatch(/^select profiles first/);
    const s = useStore.getState();
    const region = s.snapshot!.sketches.find((k) => k.stepId === circle)!.profiles[0]!.pick;
    s.patchDialog({ sketch: circle, profiles: [region], defaults: [region] });
    expect(sweepCall(dialog("sweep"))).toMatch(/^select the path first/);
    s.patchDialog({ path: [{ sketch: route, curve: wire }], orientation: "parallel" });
    // The one region the default takes goes as the default (no profiles), so the step follows Edit Sketch.
    const call = sweepCall(dialog("sweep"));
    expect(call).toEqual({ op: "execute", id: "solid.sweep", params: { sketch: circle, path_sketch: route, path: [wire], orientation: "parallel" } });
    const r = await mutated(call as OpCall, "a rod");
    expect(rel(volume("Body1"), Math.PI * 100 * 40)).toBeLessThan(1e-6);
    s.openDialog(null);
    await editFeature(r.feature);
    expect(dialog("sweep")).toMatchObject({ editing: r.feature, sketch: circle, path: [{ sketch: route, curve: wire }], orientation: "parallel" });
    expect(dialog("sweep").profiles).toHaveLength(1);
    useStore.getState().patchDialog({ orientation: "perpendicular", operation: "new" });
    const amend = sweepCall(dialog("sweep")) as Extract<OpCall, { op: "amend" }>;
    expect(amend.params).toEqual({ orientation: null, twist: null, operation: null, targets: null, sketch: circle, path_sketch: route, path: [wire], profiles: null });
    await mutated(amend, "turn with the path");
    expect(rel(volume("Body1"), Math.PI * 100 * 40)).toBeLessThan(1e-6);
    expect(dialogFields(dialog("sweep"))).toEqual([["Profiles", "1"], ["Path", wire], ["Orientation", "Turn with Path"]]);
  });

  // The Twist field (upstream's Advanced section): sent as typed degrees or an expression, left out while empty or 0,
  // refused past four turns, shown again by Edit Sweep, and taken off the step when emptied there.
  it("sends Twist, shows it again, and takes it off when emptied", async () => {
    const { route, wire, circle } = await rodParts();
    await start("solid.sweep");
    const s = useStore.getState();
    const region = s.snapshot!.sketches.find((k) => k.stepId === circle)!.profiles[0]!.pick;
    s.patchDialog({ sketch: circle, profiles: [region], defaults: [region], path: [{ sketch: route, curve: wire }] });
    const sent = (twist: string) => {
      s.patchDialog({ twist });
      const call = sweepCall(dialog("sweep"));
      return typeof call === "string" ? call : (call as Extract<OpCall, { op: "execute" }>).params;
    };
    const plain = { sketch: circle, path_sketch: route, path: [wire] };
    for (const none of ["", " ", "0", "0 deg"]) expect(sent(none)).toEqual(plain);
    expect(sent("45")).toEqual({ ...plain, twist: 45 });
    expect(sent("turn * 2")).toEqual({ ...plain, twist: "turn * 2" });
    expect(sent("1441 deg")).toMatch(/within four turns/);
    sent("90 deg");
    const r = await mutated(sweepCall(dialog("sweep")) as OpCall, "a twisted rod");
    expect(dialogFields(dialog("sweep"))).toContainEqual(["Twist", "90 deg"]);
    s.openDialog(null);
    await editFeature(r.feature);
    expect(dialog("sweep").twist).toBe("90 deg");
    useStore.getState().patchDialog({ twist: "" });
    const amend = sweepCall(dialog("sweep")) as Extract<OpCall, { op: "amend" }>;
    expect(amend.params).toMatchObject({ twist: null });
    await mutated(amend, "no twist");
    expect(dialogOf({ op: "execute", id: "solid.sweep", params: { ...plain, twist: 30 } })).toMatchObject({ twist: "30 deg" });
  });

  // Value: protects=Sweep starts on Join once the active component has a body (upstream dialogs.rs:1809) and sends Cut
  // with picked targets; fails_when=the default operation or the targets are lost; why_new=new dialog; seam=none;
  // no_claim=upstream's automatic switching between New Body and Join while the dialog is open.
  it("starts on Join once there is a body, and cuts the picked target", async () => {
    const { route, wire, circle } = await rodParts();
    await mutated({ op: "execute", id: "solid.pipe", params: { path_sketch: route, path: [wire], diameter: 40, name: "Post" } }, "a thick post");
    await start("solid.sweep");
    expect(dialog("sweep").operation).toBe("join");
    const s = useStore.getState();
    const region = s.snapshot!.sketches.find((k) => k.stepId === circle)!.profiles[0]!.pick;
    s.patchDialog({ sketch: circle, profiles: [region], path: [{ sketch: route, curve: wire }], operation: "cut", targets: ["Post"] });
    const call = sweepCall(dialog("sweep")) as Extract<OpCall, { op: "execute" }>;
    expect(call.params).toEqual({ sketch: circle, profiles: [region], path_sketch: route, path: [wire], operation: "cut", targets: ["Post"] });
    await mutated(call, "bore the post");
    expect(rel(volume("Post"), Math.PI * (400 - 100) * 40)).toBeLessThan(1e-6);
  });
});

describe("picking a path and a profile in the view", () => {
  // Value: protects=a click on a 3D wire or a planar curve picks it into the path in click order and a second click takes
  // it out, the sweep's profile sketch's own curves are not path curves, and a region click picks the profile (another
  // sketch's starting over there); fails_when=wires are not pickable, the toggle or the order breaks, or the profile
  // sketch's circle lands on the path; why_new=pathPicks.ts is new; seam=pathPicks.ts (the Viewport's own click calls
  // it); no_claim=the pointer events and the lit drawing (React, no DOM in the unit lane).
  it("toggles curves and 3D wires into the path and picks the sweep's region", async () => {
    const { route, wire, circle } = await rodParts();
    await start("solid.sweep");
    const s = useStore.getState();
    const shown = () => pathDialogSketches(dialog("sweep"), s.snapshot!.sketches, consumedSketches(s.snapshot!.steps));
    const at = (p: [number, number, number]) => toScreen(p)!;
    const onWire = at([0, 0, 30]), onCircle = at([10, 0, 0]), inRegion = at([5, 5, 0]);
    // A region click picks the circle's region and the sketch; a click on the circle is a path curve of that sketch
    // until it is the profile's sketch.
    expect(pathCurveAt(dialog("sweep"), shown(), onCircle.x, onCircle.y)).toEqual({ sketch: circle, curve: "c1" });
    const r = sweepRegionAt(shown(), inRegion.x, inRegion.y)!;
    expect(r.sketch.stepId).toBe(circle);
    s.patchDialog(sweepRegionPatch(dialog("sweep"), r.sketch, r.index, defaultRegions(s.snapshot!, circle)));
    expect(dialog("sweep")).toMatchObject({ sketch: circle, profiles: [r.sketch.profiles[r.index]!.pick] });
    expect(pathCurveAt(dialog("sweep"), shown(), onCircle.x, onCircle.y)).toBeNull();
    // Picked again, the region comes out.
    expect(sweepRegionPatch(dialog("sweep"), r.sketch, r.index, [])).toEqual({ profiles: [] });
    const w = pathCurveAt(dialog("sweep"), shown(), onWire.x, onWire.y);
    expect(w).toEqual({ sketch: route, curve: wire });
    const once = togglePath([], w!);
    expect(togglePath(once, w!)).toEqual([]);
    s.patchDialog({ path: once });
    await useStore.getState().mutate(sweepCall(dialog("sweep")) as OpCall, "a rod");
    expect(rel(volume("Body1"), Math.PI * 100 * 40)).toBeLessThan(1e-6);
  });
});

describe("the demo track's cards", () => {
  // Value: protects=a demo's Pipe and Sweep steps show their dialog card with the values the call sends; fails_when=the
  // generated track shows no card for them, or the wrong fields; why_new=the cards are new; seam=none; no_claim=the
  // pointer clicks at the path curves (the demo's own re-record check covers the whole track).
  it("shows the Pipe's and the Sweep's dialog as the call sends them", () => {
    const pipe = dialogOf({ op: "execute", id: "solid.pipe", params: { path_sketch: "S", path: ["w1", "w2"], diameter: 8, wall: 1.5, operation: "join" } });
    expect(pipe && dialogFields(pipe)).toEqual([["Path", "w1, w2"], ["Diameter", "8 mm"], ["Type", "Hollow"], ["Wall", "1.5 mm"], ["Operation", "Join"]]);
    const sweep = dialogOf({ op: "execute", id: "solid.sweep", params: { sketch: "P", path_sketch: "S", path: ["w5", { sketch: "T", curve: "l1" }], orientation: "parallel" } });
    expect(sweep).toMatchObject({ kind: "sweep", all: true, path: [{ sketch: "S", curve: "w5" }, { sketch: "T", curve: "l1" }] });
    expect(sweep && dialogFields(sweep)).toEqual([["Profiles", "All profiles"], ["Path", "w5, l1"], ["Orientation", "Keep as Drawn"]]);
  });
});

describe("the Pipe's and the Sweep's calls on the other choices", () => {
  // Value: protects=a Diameter that does not read says why instead of sending, a pipe that joins without picked targets
  // sends the operation alone (All), a Sweep path across sketches sends the other sketch's curves as {sketch, curve}, and
  // Follow Direction without a vector says why; fails_when=a zero or word diameter reaches the command, an empty targets
  // list goes out, or the path's other-sketch curve loses its sketch; why_new=the first pass sent only the happy fields;
  // seam=none; no_claim=what the commands make of these params (tests/pipe.test.ts, tests/sweep.test.ts).
  it("refuses a diameter that does not read, joins all, and names another sketch's path curve", () => {
    const pipe: Extract<Dialog, { kind: "pipe" }> = { kind: "pipe", path: [{ sketch: "S", curve: "w1" }], diameter: "0", hollow: false, wall: "" };
    expect(pipeCall(pipe)).toMatch(/^Diameter must be a positive length/);
    expect(pipeCall({ ...pipe, diameter: "thick" })).toMatch(/^Diameter must be a positive length/);
    expect(pipeCall({ ...pipe, diameter: "6", operation: "join", targets: [] })).toEqual({ op: "execute", id: "solid.pipe", params: { path_sketch: "S", path: ["w1"], diameter: 6, operation: "join" } });
    expect(pipeCall({ ...pipe, diameter: "6", operation: "new", targets: ["Body1"] })).toEqual({ op: "execute", id: "solid.pipe", params: { path_sketch: "S", path: ["w1"], diameter: 6 } });
    const region = { curves: ["c1"] };
    const sweep: Extract<Dialog, { kind: "sweep" }> = { kind: "sweep", sketch: "P", profiles: [region], path: [{ sketch: "S", curve: "w1" }, { sketch: "T", curve: "l1" }], orientation: "perpendicular" };
    expect(sweepCall(sweep)).toEqual({ op: "execute", id: "solid.sweep", params: { sketch: "P", path_sketch: "S", path: ["w1", { sketch: "T", curve: "l1" }], profiles: [region] } });
    expect(sweepCall({ ...sweep, orientation: "direction" })).toMatch(/^Follow Direction needs a direction/);
    expect(sweepCall({ ...sweep, orientation: "direction", direction: [0, 0, 1] })).toMatchObject({ params: { orientation: [0, 0, 1] } });
  });
});

describe("Edit Pipe and Edit Sweep on what a step holds", () => {
  // Value: protects=Edit Pipe leaves out a path curve its sketch no longer has (to be picked again, upstream
  // dialogs.rs:14845-14849), and Edit Sweep opens a step's Follow Direction vector, "all" profiles, Intersect and target
  // as they are and OK sends them back unchanged; fails_when=a deleted curve stays on the path (OK would send an unknown
  // curve), the direction or "all" is dropped (OK would turn the step into Turn with Path or a picked profile), or the
  // operation or targets are lost; why_new=the first pass edited only a new-body step with picked profiles; seam=none;
  // no_claim=the Follow Direction pick (not ported).
  it("drops a deleted path curve, and keeps a sweep's direction, all profiles and targets", async () => {
    const { route, wire, circle } = await rodParts();
    await mutated({ op: "execute", id: "sketch.edit", params: { sketch: route } }, "back into the route");
    const more = (await mutated({ op: "sketch.edit", command: "sketch.line3d", params: { points: [[0, 0, 40], [0, 20, 40]] } }, "a leg across")).created!.wires![0]!;
    await mutated({ op: "sketch.finish", params: {} }, "done");
    const pipe = await mutated({ op: "execute", id: "solid.pipe", params: { path_sketch: route, path: [wire, more], diameter: 4, name: "Post" } }, "a bent post");
    await mutated({ op: "execute", id: "sketch.edit", params: { sketch: route } }, "back into the route again");
    await mutated({ op: "sketch.edit", command: "sketch.delete", params: { entities: [more] } }, "the leg goes");
    await useStore.getState().mutate({ op: "sketch.finish", params: {} }, "done again");
    await editFeature(pipe.feature);
    expect(dialog("pipe")).toMatchObject({ editing: pipe.feature, path: [{ sketch: route, curve: wire }], diameter: "4 mm" });
    useStore.getState().openDialog(null);
    await useStore.getState().mutate({ op: "amend", stepId: pipe.feature, params: { path: [wire] } }, "the post straight again");
    const sweep = await mutated({ op: "execute", id: "solid.sweep", params: { sketch: circle, profiles: "all", path_sketch: route, path: [wire], orientation: [1, 0, 0], operation: "intersect", targets: ["Post"] } }, "the post's core");
    await editFeature(sweep.feature);
    expect(dialog("sweep")).toMatchObject({ editing: sweep.feature, sketch: circle, all: true, orientation: "direction", direction: [1, 0, 0], operation: "intersect", targets: ["Post"], path: [{ sketch: route, curve: wire }] });
    expect(dialogFields(dialog("sweep"))).toEqual([["Profiles", "All profiles"], ["Path", wire], ["Orientation", "Follow Direction"], ["Operation", "Intersect"], ["Targets", "Post"]]);
    const amend = sweepCall(dialog("sweep")) as Extract<OpCall, { op: "amend" }>;
    expect(amend).toMatchObject({ op: "amend", stepId: sweep.feature });
    expect(amend.params).toEqual({ orientation: [1, 0, 0], twist: null, operation: "intersect", targets: ["Post"], sketch: circle, path_sketch: route, path: [wire], profiles: "all" });
  });
});

describe("what the Pipe and Sweep dialogs pick from", () => {
  // Value: protects=a profile region of another sketch takes that sketch's curves off the path, a sketch a sweep used up
  // is hidden from a new dialog but shown first in its own Edit Sweep, a retracted sweep uses nothing up, and a
  // construction line is no path curve, and a click inside the profile's region is the profile sketch's even where a
  // path sketch's region lies under it; fails_when=the profile's own circle stays on the path (the sweep would run along
  // its own section), Edit Sweep cannot show its profile sketch, a construction line is picked, or a profile click
  // starts over on the path's sketch; why_new=the first pass picked from one fresh dialog only; seam=none (pathPicks.ts
  // is what the Viewport's own click calls); no_claim=the pointer events and which of two non-coplanar regions is nearer.
  it("starts the profile over in another sketch, shows used-up sketches only to their own dialog, and skips construction", async () => {
    const { route, wire, circle } = await rodParts();
    const s = useStore.getState();
    const circleView = () => useStore.getState().snapshot!.sketches.find((k) => k.stepId === circle)!;
    const d: Extract<Dialog, { kind: "sweep" }> = { kind: "sweep", sketch: "elsewhere", profiles: [{ curves: ["x"] }], path: [{ sketch: circle, curve: "c1" }, { sketch: route, curve: wire }], orientation: "perpendicular" };
    expect(sweepRegionPatch(d, circleView(), 0, [])).toEqual({ sketch: circle, profiles: [circleView().profiles[0]!.pick], defaults: [], path: [{ sketch: route, curve: wire }] });
    const sweep = await mutated({ op: "execute", id: "solid.sweep", params: { sketch: circle, path_sketch: route, path: [wire] } }, "a rod");
    const steps = useStore.getState().snapshot!.steps;
    expect(consumedSketches(steps).has(circle)).toBe(true);
    expect(consumedSketches(steps.map((x) => (x.stepId === sweep.feature ? { ...x, retracted: true } : x))).has(circle)).toBe(false);
    const sketches = useStore.getState().snapshot!.sketches;
    const fresh: Extract<Dialog, { kind: "sweep" }> = { kind: "sweep", sketch: null, profiles: [], path: [], orientation: "perpendicular" };
    expect(pathDialogSketches(fresh, sketches, consumedSketches(steps)).map((k) => k.stepId)).toEqual([route]);
    expect(pathDialogSketches({ ...fresh, sketch: circle, path: [{ sketch: route, curve: wire }] }, sketches, consumedSketches(steps)).map((k) => k.stepId).sort()).toEqual([circle, route].sort());
    // A construction line and a drawn one on XY: only the drawn one goes on the path.
    const flat = (await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a flat sketch")).feature;
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[-25, 15], [25, 15]], construction: true } }, "a construction line");
    const drawn = (await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[-25, -15], [25, -15]] } }, "a drawn line")).created!.curves![0]!;
    await mutated({ op: "sketch.finish", params: {} }, "done");
    s.openDialog({ kind: "pipe", path: [], diameter: "5 mm", hollow: false, wall: "" });
    const shown = pathDialogSketches(dialog("pipe"), useStore.getState().snapshot!.sketches, consumedSketches(useStore.getState().snapshot!.steps));
    const onConstruction = toScreen([0, 15, 0])!, onDrawn = toScreen([0, -15, 0])!;
    expect(pathCurveAt(dialog("pipe"), shown, onConstruction.x, onConstruction.y)).toBeNull();
    expect(pathCurveAt(dialog("pipe"), shown, onDrawn.x, onDrawn.y)).toEqual({ sketch: flat, curve: drawn });
    // A small circle drawn later on XY, swept round the first circle: a click inside both regions is the profile
    // sketch's (sweepRegionAt: "the profile sketch's first"), so picking the profile again takes it out instead of
    // starting over on the path's circle and emptying the path. Red at b45b7652: pathDialogSketches keeps the dialog's
    // own sketches in snapshot order, so the path's earlier circle sketch is tried before the profile's.
    const small = (await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a small section")).feature;
    await mutated({ op: "sketch.edit", command: "sketch.circle.center", params: { center: [0, 0], radius: 4 } }, "a small circle");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    const smallRegion = useStore.getState().snapshot!.sketches.find((k) => k.stepId === small)!.profiles[0]!.pick;
    const ring: Extract<Dialog, { kind: "sweep" }> = { kind: "sweep", sketch: small, profiles: [smallRegion], path: [{ sketch: circle, curve: "c1" }], orientation: "perpendicular" };
    const inBoth = toScreen([1, 1, 0])!;
    const ringShown = pathDialogSketches(ring, useStore.getState().snapshot!.sketches, consumedSketches(useStore.getState().snapshot!.steps));
    expect(sweepRegionAt(ringShown, inBoth.x, inBoth.y)?.sketch.stepId).toBe(small);
  });
});

describe("the Pipe's and the Sweep's Target Bodies and defaults", () => {
  // Value: protects=a body click goes to Target Bodies only while that input is active (else the click picks a path
  // curve), a second click takes it out, the targets are lit only for Join, Cut or Intersect, Shift+R repeats Pipe, a
  // sketch a sweep used is no longer an Extrude's default profile sketch, and Sweep says why it cannot start;
  // fails_when=a body click is swallowed while picking the path, a New Body pipe lights stale targets, or Extrude offers the
  // swept sketch again; why_new=the first pass set targets by patchDialog only; seam=none; no_claim=the pointer events.
  it("picks and lights targets only while that input is active, and leaves a swept sketch out of Extrude's default", async () => {
    await connected();
    expect(disabledReason("solid.sweep")).toMatch(/no finished sketch with a profile and a path/);
    const { route, wire, circle } = await rodParts();
    await start("solid.pipe");
    expect(lastCommand()).toBe("solid.pipe");
    expect(takesBodies(dialog("pipe"))).toBe(false);
    expect(pickBody("Post")).toBe(false);
    const s = useStore.getState();
    s.patchDialog({ operation: "join", pickTargets: true });
    expect(takesBodies(dialog("pipe"))).toBe(true);
    expect(pickBody("Post")).toBe(true);
    expect(pickBody("Rail")).toBe(true);
    expect(dialog("pipe").targets).toEqual(["Post", "Rail"]);
    expect(pickedBodies(dialog("pipe"))).toEqual([{ kind: "body", body: "Post" }, { kind: "body", body: "Rail" }]);
    expect(pickBody("Post")).toBe(true);
    expect(dialog("pipe").targets).toEqual(["Rail"]);
    s.patchDialog({ operation: "new" });
    expect(pickedBodies(dialog("pipe"))).toEqual([]);
    s.openDialog(null);
    expect(defaultProfileSketch(useStore.getState().snapshot!)).toBe(circle);
    await mutated({ op: "execute", id: "solid.sweep", params: { sketch: circle, path_sketch: route, path: [wire] } }, "a rod");
    expect(defaultProfileSketch(useStore.getState().snapshot!)).toBe(route);
  });

  // Protects Edit Pipe's and Edit Sweep's Target Bodies after the target is renamed: the dialog lists the name the body
  // holds now (the step's bodyNames), as Edit Extrude does. Without it the dialog shows the recorded old name, which no
  // body holds, so the target is not lit and OK sends a name the amend refuses.
  it("lists a renamed target by its new name in Edit Pipe and Edit Sweep", async () => {
    const { route, wire, circle } = await rodParts();
    const post = await mutated({ op: "execute", id: "solid.pipe", params: { path_sketch: route, path: [wire], diameter: 40, name: "Post" } }, "a thick post");
    const pipe = await mutated({ op: "execute", id: "solid.pipe", params: { path_sketch: route, path: [wire], diameter: 4, operation: "cut", targets: ["Post"] } }, "a bore");
    const sweep = await mutated({ op: "execute", id: "solid.sweep", params: { sketch: circle, path_sketch: route, path: [wire], operation: "intersect", targets: ["Post"] } }, "the post's core");
    await mutated({ op: "amend", stepId: post.feature, params: { name: "Pillar" } }, "rename the post");
    await editFeature(pipe.feature);
    expect(dialog("pipe")).toMatchObject({ editing: pipe.feature, operation: "cut", targets: ["Pillar"] });
    useStore.getState().openDialog(null);
    await editFeature(sweep.feature);
    expect(dialog("sweep")).toMatchObject({ editing: sweep.feature, operation: "intersect", targets: ["Pillar"] });
  });
});

describe("a pipe's faces by their roles", () => {
  // Value: protects=a pipe's faces reach the view by role and its edges by the pipe step (runtime NAMING_COMMANDS) and a sketch goes
  // on its end face by role (cadops NAMED_STEPS), the name lists the rebase onto main merged with file.import_body;
  // fails_when=solid.pipe drops out of either list, so the view's edges carry no reference and sketch.create refuses the
  // face as numbered by position; why_new=no test referenced a pipe's face; seam=none; no_claim=the sweep's faces (same
  // lists, same code path) and fillets of a pipe's edges.
  it("names its faces in the view and takes a sketch on its end", async () => {
    const { route, wire } = await rodParts();
    const pipe = await mutated({ op: "execute", id: "solid.pipe", params: { path_sketch: route, path: [wire], diameter: 8 } }, "a rod");
    const body = useStore.getState().snapshot!.bodies.find((b) => b.name === "Body1")!;
    const roles = body.faces.map((f) => (f.ref && "role" in f.ref ? f.ref.role : null));
    expect(roles).toEqual(expect.arrayContaining(["start", "end", "side"]));
    // Its edges (where a fillet or a projection points) are named by the pipe step, as an extrude's are.
    expect(body.edges.length).toBeGreaterThan(0);
    expect(body.edges.every((e) => e.ref !== null && "step" in e.ref && e.ref.step === pipe.feature)).toBe(true);
    await mutated({ op: "sketch.create", params: { plane: { face: { step: pipe.feature, role: "end" } } } }, "a sketch on the rod's end");
    const top = useStore.getState().snapshot!.sketches.at(-1)!;
    expect(top.frame.origin[2]).toBeCloseTo(40, 6);
  });
});

describe("Edit Sweep onto another sketch's region", () => {
  // Value: protects=Edit Sweep sends the profile sketch, so a region picked in another sketch moves the step there;
  // fails_when=the amend leaves `sketch` out, so the step keeps sweeping its old section while the dialog lights the new
  // one (or names curves of a sketch it does not read); why_new=the Edit Sweep tests changed orientation or kept "all";
  // seam=none; no_claim=the canvas click (sweepRegionAt finds the region in the pick tests).
  it("amends the step onto the new sketch's default region", async () => {
    const { route, wire, circle } = await rodParts();
    const sweep = await mutated({ op: "execute", id: "solid.sweep", params: { sketch: circle, path_sketch: route, path: [wire] } }, "a rod");
    const other = (await mutated({ op: "sketch.create", params: { plane: "XY" } }, "another section")).feature;
    await mutated({ op: "sketch.edit", command: "sketch.circle.center", params: { center: [0, 0], radius: 5 } }, "a smaller circle");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    await editFeature(sweep.feature);
    const k = useStore.getState().snapshot!.sketches.find((x) => x.stepId === other)!;
    useStore.getState().patchDialog(sweepRegionPatch(dialog("sweep"), k, 0, defaultRegions(useStore.getState().snapshot!, other)));
    const amend = sweepCall(dialog("sweep")) as Extract<OpCall, { op: "amend" }>;
    expect(amend.params["sketch"]).toBe(other);
    await mutated(amend, "the smaller section");
    expect(rel(volume("Body1"), Math.PI * 25 * 40)).toBeLessThan(1e-6);
  });
});

describe("what a sweep's own records keep (pre-landing review findings)", () => {
  // Value: protects=Edit Sweep of a sweep that took its sketch's default profile opens with that default (a ring, not
  // the ring and its hole), so a plain OK keeps the tube a tube; fails_when=solid.sweep drops out of the steps' `nested`
  // flag or recordedPicks, so the dialog shows every region and OK sweeps the hole too; why_new=the Edit Sweep tests had a
  // one-circle profile, where every region is the default; seam=none; no_claim=a sketch edit that reorders the regions.
  it("keeps a ring's default profile through Edit Sweep and OK", async () => {
    const { route, wire } = await rodParts();
    const ring = (await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a ring's sketch")).feature;
    await mutated({ op: "sketch.edit", command: "sketch.circle.center", params: { center: [0, 0], radius: 5 } }, "the outside");
    await mutated({ op: "sketch.edit", command: "sketch.circle.center", params: { center: [0, 0], radius: 3 } }, "the hole");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    const sweep = await mutated({ op: "execute", id: "solid.sweep", params: { sketch: ring, path_sketch: route, path: [wire] } }, "a tube");
    const tube = Math.PI * (25 - 9) * 40;
    expect(rel(volume("Body1"), tube)).toBeLessThan(1e-6);
    await editFeature(sweep.feature);
    expect(dialog("sweep").profiles).toHaveLength(1);
    const amend = sweepCall(dialog("sweep")) as Extract<OpCall, { op: "amend" }>;
    expect(amend.params["profiles"]).toBeNull();
    await mutated(amend, "OK unchanged");
    expect(rel(volume("Body1"), tube)).toBeLessThan(1e-6);
  });

  // Value: protects=a session track keeps the Pipe's and the Sweep's dialog events, so Watch Recording shows their cards
  // (the pipes-and-sweeps demo's included); fails_when=the track's shape check knows no pipe or sweep dialog and skips
  // them as malformed; why_new=the card tests built the dialog without reading it back from a track; seam=none (parseTrack
  // is what the player reads a file with); no_claim=the card's pacing in the player.
  it("reads the Pipe's and the Sweep's dialog events back from a track", () => {
    const pipe = dialogOf({ op: "execute", id: "solid.pipe", params: { path_sketch: "S", path: ["w1"], diameter: 8, wall: 1.5, operation: "join" } });
    const sweep = dialogOf({ op: "execute", id: "solid.sweep", params: { sketch: "P", path_sketch: "S", path: ["w5", { sketch: "T", curve: "l1" }], orientation: [0, 0, 1], twist: "turn * 2" } });
    const header = JSON.stringify({ kind: "track", schema: 1, id: "t1", started: "2026-12-20T00:00:00Z", log: { first: "op-1", from: 0, to: 2 } });
    const lines = [pipe, sweep, { ...sweep, orientation: "sideways" }].map((dialog, i) => JSON.stringify({ rev: Math.min(i + 1, 2), t: 100 * i, kind: "dialog", dialog }));
    const parsed = parseTrack(`${header}\n${lines.join("\n")}\n`, { first: "op-1", revision: 2 });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    // The third has an orientation no Sweep dialog has: still skipped.
    expect(parsed.events.map((e) => (e as { dialog: Dialog }).dialog.kind)).toEqual(["pipe", "sweep"]);
    expect((parsed.events[1] as { dialog: Dialog }).dialog).toMatchObject({ twist: "turn * 2" });
  });

  // Value: protects=an agent's picture labels the sketches the app shows, so a sketch a sweep used up is no label
  // candidate (as Extrude's is not); fails_when=labelledSketches' used-up list leaves solid.sweep out and a picture tags
  // the swept section the user no longer sees; why_new=no test swept a sketch before a picture; seam=none; no_claim=the
  // picture's pixels (tests/agent-view.test.ts).
  it("leaves a swept sketch out of an agent's picture labels", async () => {
    const { route, wire, circle } = await rodParts();
    const scene = () => ({ snapshot: useStore.getState().snapshot!, meshes: new Map(), hiddenBodies: new Set<string>() });
    expect(labelledSketches(scene()).map((k) => k.stepId)).toContain(circle);
    await mutated({ op: "execute", id: "solid.sweep", params: { sketch: circle, path_sketch: route, path: [wire] } }, "a rod");
    expect(labelledSketches(scene()).map((k) => k.stepId)).not.toContain(circle);
  });
});
