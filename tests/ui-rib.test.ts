// The Rib dialog (upstream ui-egui dialogs.rs Kind::Rib and tool_definitions.rs Kind::Rib at
// 0b976da3bc2406ccde5b057f049805e1a13a8ab6), through the app's store over an in-process runtime: it sits in SOLID ›
// CREATE, opens on nothing picked with upstream's defaults, its fields go into the call as solid.rib takes them, a bad
// field says why instead of sending, and Edit Feature opens the step with what it holds and OK amends it.

import { describe, expect, it } from "vitest";
import { disabledReason, start } from "../src/ui/actions.js";
import { COMMANDS, IMPLEMENTED } from "../src/ui/commands.js";
import { pathCurveAt, pathDialogSketches, togglePath, usedUpSketches } from "../src/ui/dialogs/pathPicks.js";
import { newRibDialog, ribCall, ribDialogFromParams, type RibDialogState } from "../src/ui/dialogs/ribCalls.js";
import { editFeature } from "../src/ui/shell/Browser.js";
import { featureList } from "../src/ui/shell/features.js";
import { useStore } from "../src/ui/store.js";
import { dialogFields, dialogTitle, parseTrack } from "../src/ui/track.js";
import { toScreen } from "../src/ui/viewport/view.js";
import { dialogOf } from "../src/runtime/demo-track.js";
import type { OpCall } from "../src/runtime/protocol.js";
import { connected, mutated } from "./ui-support.js";

const dialog = () => {
  const d = useStore.getState().dialog;
  expect(d?.kind).toBe("rib");
  return d as RibDialogState;
};
const volume = (name: string) => useStore.getState().snapshot!.state.bodies.find((b) => b.name === name)!.measures.volume_mm3!;
const amendOf = (d: RibDialogState) => ribCall(d) as Extract<OpCall, { op: "amend" }>;

/** An L bracket (a 40 x 20 x 5 plate and a wall 5 thick and 40 high) and, halfway across, an open sketch with a line from
 *  the wall to the plate: 5 mm from the corner on both, the legs of a 20 x 20 triangle. */
async function bracket(): Promise<string> {
  await connected();
  await mutated({ op: "execute", id: "solid.box", params: { length: 40, width: 20, height: 5, corner: [0, 0, 0], name: "Bracket" } }, "the plate");
  await mutated({ op: "execute", id: "solid.box", params: { length: 5, width: 20, height: 40, corner: [0, 0, 0], operation: "join", targets: ["Bracket"] } }, "the wall");
  const sketch = (await mutated({ op: "sketch.create", params: { plane: { origin: [0, 10, 0], x_dir: [1, 0, 0], y_dir: [0, 0, 1] } } }, "the rib's sketch")).feature;
  await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[5, 25], [25, 5]] } }, "the rib's edge");
  return sketch;
}
const L = 40 * 20 * 5 + 5 * 20 * 35;

describe("the Rib dialog", () => {
  it("opens with upstream's defaults, braces the bracket's corner, and edits the rib", async () => {
    const sketch = await bracket();
    await mutated({ op: "sketch.finish", params: {} }, "done");
    expect(IMPLEMENTED.has("solid.rib")).toBe(true);
    expect(COMMANDS.find((c) => c.id === "solid.rib")).toMatchObject({ tab: "SOLID", panel: "CREATE", icon: "rib", label: "Rib" });
    expect(disabledReason("solid.rib")).toBeNull();
    await start("solid.rib");
    expect(dialog()).toEqual({ kind: "rib", command: "solid.rib", path: [], normal: false, thickness: "2 mm", depth: "", newBody: false, draft: "", pull: "", flip: false, symmetric: false, extend: false });
    expect(ribCall(dialog())).toMatch(/^select the curves first/);

    // A click on the line picks it, a second one takes it out; its sketch is shown while no feature used it.
    const s = useStore.getState();
    const shown = () => pathDialogSketches(dialog(), s.snapshot!.sketches, usedUpSketches(useStore.getState().snapshot!.steps, dialog()));
    const on = toScreen([15, 10, 15])!;
    const pick = pathCurveAt(dialog(), shown(), on.x, on.y)!;
    expect(pick).toEqual({ sketch, curve: "l1" });
    expect(togglePath([pick], pick)).toEqual([]);
    s.patchDialog({ path: togglePath([], pick), thickness: "4" });
    expect(ribCall(dialog())).toEqual({ op: "execute", id: "solid.rib", params: { sketch, curves: ["l1"], thickness: 4 } });
    const r = await mutated(ribCall(dialog()) as OpCall, "a rib");
    expect(volume("Bracket")).toBeCloseTo(L + (20 * 20) / 2 * 4, 6);
    expect(featureList(useStore.getState().snapshot!).at(-1)).toMatchObject({ icon: "rib", name: "Rib1" });

    s.openDialog(null);
    await editFeature(r.feature);
    expect(dialog()).toMatchObject({ editing: r.feature, path: [{ sketch, curve: "l1" }], thickness: "4 mm", depth: "", draft: "" });
    // The rib's own sketch stays in the view of its Edit dialog, though the rib uses it up.
    expect(shown().map((k) => k.stepId)).toEqual([sketch]);
    // With its Curves cleared too, so they can be picked again.
    useStore.getState().patchDialog({ path: [] });
    expect(pathCurveAt(dialog(), shown(), on.x, on.y)).toEqual(pick);
    useStore.getState().patchDialog({ path: [pick] });
    useStore.getState().patchDialog({ thickness: "3 mm" });
    expect(amendOf(dialog())).toEqual({ op: "amend", stepId: r.feature, params: { sketch, curves: ["l1"], thickness: 3, depth: null, direction: null, operation: null, draft: null, pull: null, flip: null, symmetric: null, extend: null } });
    await mutated(amendOf(dialog()), "a thinner rib");
    expect(volume("Bracket")).toBeCloseTo(L + (20 * 20) / 2 * 3, 6);
  });

  it("picks the next rib's curve from a sketch a rib uses already", async () => {
    const sketch = await bracket();
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[5, 15], [15, 5]] } }, "a second edge");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    await mutated({ op: "execute", id: "solid.rib", params: { sketch, curves: ["l1"], thickness: 2, operation: "new", name: "First" } }, "the first rib");
    await start("solid.rib");
    const snap = useStore.getState().snapshot!, on = toScreen([10, 10, 10])!;
    expect(pathCurveAt(dialog(), pathDialogSketches(dialog(), snap.sketches, usedUpSketches(snap.steps, dialog())), on.x, on.y)).toEqual({ sketch, curve: "l2" });
    // Beside any other dialog the sketch is used up, as before.
    expect(usedUpSketches(snap.steps)).toEqual(new Set([sketch]));
    // One an extrude uses too is, but not to the edit of the rib that stands on it.
    const steps = [...snap.steps, { ...snap.steps.at(-1)!, stepId: "x", command: "solid.extrude", params: { sketch } }];
    expect(usedUpSketches(steps, {})).toEqual(new Set([sketch]));
    expect(usedUpSketches(steps, { editing: snap.steps.at(-1)!.stepId })).toEqual(new Set());
  });

  it("is off, with the reason, while there is no sketch to take a curve from", async () => {
    await connected();
    expect(disabledReason("solid.rib")).toBe("there is no finished sketch with a curve for the rib");
  });

  it("takes the curves selected in the open sketch", async () => {
    const sketch = await bracket();
    useStore.getState().select({ kind: "skcurve", id: "l1" });
    await start("solid.rib");
    expect(useStore.getState().snapshot!.state.activeSketch ?? null).toBeNull();
    expect(dialog().path).toEqual([{ sketch, curve: "l1" }]);
  });

  it("leaves out a 3D curve selected with them, which a click could not take out", async () => {
    const sketch = await bracket();
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[5, 15], [15, 5]], construction: true } }, "a construction line");
    await mutated({ op: "sketch.edit", command: "sketch.options", params: { sketch_3d: true } }, "3D drawing");
    await mutated({ op: "sketch.edit", command: "sketch.line3d", params: { points: [[0, 0, 0], [10, 10, 10]] } }, "a 3D line");
    const wire = useStore.getState().snapshot!.sketches.find((k) => k.stepId === sketch)!.wires![0]!.id;
    useStore.setState({ selection: [{ kind: "skcurve", id: "l1" }, { kind: "skcurve", id: wire }] });
    await start("solid.rib");
    expect(dialog().path).toEqual([{ sketch, curve: "l1" }]);
    // Nor does a click take the 3D line in, which a pipe's path may have; a construction line, which a pipe's path may
    // not have, carries a rib.
    const click = (d: Parameters<typeof pathCurveAt>[0], p: [number, number, number]) => {
      const on = toScreen(p)!;
      return pathCurveAt(d, useStore.getState().snapshot!.sketches, on.x, on.y);
    };
    const pipe = { kind: "pipe", path: [] } as unknown as Parameters<typeof pathCurveAt>[0];
    expect([click(pipe, [5, 5, 5]), click(dialog(), [5, 5, 5])]).toEqual([{ sketch, curve: wire }, null]);
    expect([click(pipe, [7, 10, 13]), click(dialog(), [7, 10, 13])]).toEqual([null, { sketch, curve: "l2" }]);
  });

  // Upstream's rib_draft_and_pull_survive_opening_the_feature_editor (extrude_edit_tests.rs).
  it("keeps the draft and the pull when the step is opened, and drops them when cleared", async () => {
    await connected();
    await mutated({ op: "execute", id: "solid.box", params: { length: 40, width: 40, height: 5, corner: [0, 0, 0] } }, "a block");
    const sketch = (await mutated({ op: "sketch.create", params: { plane: { origin: [0, 0, 15], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }, name: "R" } }, "above it")).feature;
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[10, 20], [30, 20]] } }, "a line");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    const r = await mutated(ribCall(newRibDialog("solid.rib", { path: [{ sketch, curve: "l1" }], normal: true, draft: "2 deg", pull: "z", extend: true })) as OpCall, "a fin");
    const before = volume("Body1");
    await editFeature(r.feature);
    expect(dialog()).toMatchObject({ normal: true, draft: "2 deg", pull: "Z", extend: true });
    useStore.getState().patchDialog({ pull: "[0, 0, 1]" });
    await mutated(amendOf(dialog()), "the same pull as a vector");
    expect(volume("Body1")).toBeCloseTo(before, 6);
    await editFeature(r.feature);
    expect(dialog().pull).toBe("[0, 0, 1]");
    useStore.getState().patchDialog({ draft: "" });
    expect(amendOf(dialog()).params).toMatchObject({ draft: null, pull: null });
    await mutated(amendOf(dialog()), "upright sides");
    expect(volume("Body1")).toBeCloseTo(40 * 40 * 5 + 20 * 2 * 10, 6);
  });

  it("says why a field does not read, and sends expressions as typed", () => {
    const d = newRibDialog("solid.rib", { path: [{ sketch: "S", curve: "l1" }] });
    expect(ribCall({ ...d, path: [...d.path, { sketch: "T", curve: "l1" }] })).toBe("the curves must be in one sketch");
    for (const thickness of ["", "0", "-2 mm"]) expect(ribCall({ ...d, thickness })).toMatch(/^Thickness must be a positive length/);
    expect(ribCall({ ...d, depth: "0" })).toMatch(/^Depth must be a positive length/);
    expect(ribCall({ ...d, draft: "90" })).toMatch(/^Draft angle must be between/);
    for (const pull of ["up", "[0, 0, 0]", "[1, 2]"]) expect(ribCall({ ...d, draft: "2", pull })).toMatch(/^Pull direction must be/);
    // A pull direction without a draft angle is not sent (its box is off).
    expect(ribCall({ ...d, pull: "up" })).toEqual({ op: "execute", id: "solid.rib", params: { sketch: "S", curves: ["l1"], thickness: 2 } });
    expect(ribCall({ ...d, thickness: "wall / 2", depth: "wall", draft: "lean", pull: "[0, 0, -1]", newBody: true, flip: true, symmetric: true }))
      .toEqual({ op: "execute", id: "solid.rib", params: { sketch: "S", curves: ["l1"], thickness: "wall / 2", depth: "wall", draft: "lean", pull: [0, 0, -1], operation: "new", flip: true, symmetric: true } });
    // The same dialog for solid.web.
    expect(ribCall({ ...d, command: "solid.web" })).toMatchObject({ id: "solid.web" });
    expect(dialogTitle({ ...d, command: "solid.web" })).toBe("Web");
    // A curve the sketch no longer has is left out, to be picked again.
    expect(ribDialogFromParams("solid.rib", "s1", { sketch: "S", curves: ["l1", "l2"], thickness: 2 }, (x) => x.curve !== "l1").path).toEqual([{ sketch: "S", curve: "l2" }]);
  });

  it("shows its card in a demo's track", () => {
    const card = dialogOf({ op: "execute", id: "solid.rib", params: { sketch: "S", curves: ["l1", "a2"], thickness: 3, draft: 1.5, pull: "Z", symmetric: true } })!;
    expect(dialogTitle(card)).toBe("Rib");
    expect(dialogFields(card)).toEqual([["Curves", "l1, a2"], ["Direction", "In plane"], ["Thickness", "3 mm"], ["Depth", "to the next face"], ["Operation", "Join"], ["Draft angle", "1.5 deg"], ["Pull direction", "Z"], ["Symmetric", "yes"]]);
    const track = (dialog: unknown) => [{ kind: "track", schema: 1, id: "t", started: "2026-01-01T00:00:00.000Z", log: { first: "", from: 0, to: 1 } }, { rev: 0, t: 0, kind: "dialog", dialog }].map((x) => JSON.stringify(x)).join("\n") + "\n";
    const read = (d: unknown) => {
      const r = parseTrack(track(d), { first: "", revision: 1 });
      return r.ok ? r.events : r;
    };
    expect(read(card)).toMatchObject([{ dialog: card }]);
    expect(read({ ...card, thickness: 3 })).toEqual([]);
  });
});
