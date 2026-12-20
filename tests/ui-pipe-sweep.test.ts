// The Pipe and Sweep dialogs (upstream ui-egui dialogs.rs:312 and :4806, dialogs_sweep.rs at b01cd951), step W9 of
// docs/plans/2026-12-18-3d-sketches.md, through the app's store over an in-process runtime: both sit in SOLID › CREATE,
// open as upstream opens them (nothing picked; a 5 mm solid pipe; a sweep that joins once there is a body), their fields
// go into the call as the commands take them, a bad field says why instead of sending, and Edit Feature opens the step
// with what it holds and OK amends it.

import { describe, expect, it } from "vitest";
import { disabledReason, start } from "../src/ui/actions.js";
import { pipeCall, sweepCall } from "../src/ui/dialogs/calls.js";
import { consumedSketches, pathCurveAt, pathDialogSketches, sweepRegionAt, sweepRegionPatch, togglePath } from "../src/ui/dialogs/pathPicks.js";
import { defaultRegions } from "../src/ui/actions.js";
import { toScreen } from "../src/ui/viewport/view.js";
import { dialogOf } from "../src/runtime/demo-track.js";
import { editFeature } from "../src/ui/shell/Browser.js";
import { featureList } from "../src/ui/shell/features.js";
import { COMMANDS, IMPLEMENTED } from "../src/ui/commands.js";
import { dialogFields } from "../src/ui/track.js";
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
    expect(amend.params).toEqual({ orientation: null, operation: null, targets: null, path_sketch: route, path: [wire], profiles: null });
    await mutated(amend, "turn with the path");
    expect(rel(volume("Body1"), Math.PI * 100 * 40)).toBeLessThan(1e-6);
    expect(dialogFields(dialog("sweep"))).toEqual([["Profiles", "1"], ["Path", wire], ["Orientation", "Turn with Path"]]);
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
