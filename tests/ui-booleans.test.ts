// The Combine dialog and the Extrude dialog's Operation and Target Bodies (ui-egui dialogs.rs Kind::Combine, OPS,
// EXTRUDE_TARGETS; dialogs_dense.rs Combine at 54dafd856a4ca349dfce7ece7446447405a3a761), through the app's store over an
// in-process runtime: the dialog opens from the command, body picks fill its inputs, and OK lands what upstream's dialog
// sends.

import { describe, expect, it } from "vitest";
import { disabledReason, start } from "../src/ui/actions.js";
import { combineCall, extrudeCall } from "../src/ui/dialogs/calls.js";
import { pickBody, pickedBodies } from "../src/ui/dialogs/bodyPicks.js";
import { editFeature } from "../src/ui/shell/Browser.js";
import { bodiesMadeBy, featureFolder, featureList } from "../src/ui/shell/features.js";
import { useStore, type Dialog } from "../src/ui/store.js";
import type { OpCall } from "../src/runtime/protocol.js";
import { endRunningCommand } from "../src/ui/shell/Toolbar.js";
import { previewLooks } from "../src/ui/viewport/previewLook.js";
import { connected, mutated, standInKeys } from "./ui-support.js";

/** Two overlapping boxes, A and B, as the UI's calls build them. */
async function twoBoxes(): Promise<{ a: string; b: string }> {
  await connected();
  const box = async (p0: [number, number], p1: [number, number], name: string) => {
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, `${name}'s sketch`);
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0, p1 } }, `${name}'s outline`);
    await mutated({ op: "sketch.finish", params: {} }, "done");
    return (await mutated({ op: "solid.extrude", params: { distance: 10, name } }, name)).feature;
  };
  return { a: await box([0, 0], [20, 20], "A"), b: await box([10, 10], [30, 30], "B") };
}

const dialog = <K extends Dialog["kind"]>(kind: K) => {
  const d = useStore.getState().dialog;
  expect(d?.kind).toBe(kind);
  return d as Extract<Dialog, { kind: K }>;
};
const names = () => useStore.getState().snapshot!.state.bodies.map((b) => b.name);
const volume = (name: string) => useStore.getState().snapshot!.state.bodies.find((b) => b.name === name)!.measures.volume_mm3;

describe("the Combine dialog", () => {
  // Value: protects=Combine opens from SOLID › MODIFY with the selected body as its target, takes tool bodies from
  // clicks (a second click takes one out, the target is never a tool), and OK sends upstream's call (target, tools,
  // operation, keep_tools); fails_when=a pick lands in the wrong input, the target becomes a tool, or OK sends other keys;
  // why_new=no dialog combined bodies; seam=actions start, bodyPicks pickBody, calls combineCall; no_claim=the canvas
  // clicks themselves (pickAt is covered for bodies by Intersect's Bodies tests).
  it("picks a target and tools and joins them", async () => {
    await twoBoxes();
    expect(disabledReason("solid.combine")).toBeNull();
    useStore.getState().select({ kind: "body", body: "A" });
    await start("solid.combine");
    expect(dialog("combine")).toMatchObject({ target: "A", tools: [], operation: "join", keepTools: false, active: "tools" });
    expect(pickBody("A")).toBe(true); // the target: refused as a tool, said in the status line
    expect(dialog("combine").tools).toEqual([]);
    pickBody("B");
    pickBody("B");
    expect(dialog("combine").tools).toEqual([]);
    pickBody("B");
    expect(pickedBodies(dialog("combine"))).toEqual([{ kind: "body", body: "A" }, { kind: "body", body: "B" }]);
    const call = combineCall(dialog("combine"));
    expect(call).toEqual({ op: "solid.combine", params: { target: "A", tools: ["B"], operation: "join", keep_tools: false } });
    const r = await mutated(call as OpCall, "join");
    expect(r.removed_bodies).toEqual(["B"]);
    expect(names()).toEqual(["A"]);
    expect(volume("A")).toBeCloseTo(2 * 400 * 10 - 100 * 10, 6);
    // The timeline and the Browser's Features folder list the step (timeline.rs Combine); it was missing until 2026-12-13.
    const snap = useStore.getState().snapshot!;
    expect(featureList(snap).map((f) => [f.name, f.icon])).toEqual([["Sketch1", "sketch"], ["Extrude1", "extrude"], ["Sketch2", "sketch"], ["Extrude2", "extrude"], ["Combine1", "combine"]]);
    expect(featureFolder(snap).map((f) => f.name)).toEqual(["Extrude1", "Extrude2", "Combine1"]);
  });

  // Value: protects=Edit Feature on a combine opens its dialog with what the step holds and OK amends it (upstream
  // dialogs.rs recall of FeatureKind::Combine); a combine needs two bodies to start; fails_when=Edit opens nothing or
  // loses keep_tools, or Combine starts on one body; why_new=new dialog; seam=Browser editFeature, actions
  // disabledReason; no_claim=the stale tool names after a rename (the dialog shows what the step's params say).
  it("edits a combine, and needs two bodies", async () => {
    await twoBoxes();
    const c = await mutated({ op: "solid.combine", params: { target: "A", tools: ["B"], operation: "cut", keep_tools: true } }, "cut, keeping B");
    await editFeature(c.feature);
    expect(dialog("combine")).toMatchObject({ target: "A", tools: ["B"], operation: "cut", keepTools: true, editing: c.feature });
    useStore.getState().patchDialog({ operation: "intersect" });
    await mutated(combineCall(dialog("combine")) as OpCall, "intersect instead");
    expect(volume("A")).toBeCloseTo(100 * 10, 6);
    useStore.getState().openDialog(null);
    await mutated({ op: "solid.combine", params: { target: "A", tools: ["B"] } }, "join B in");
    expect(disabledReason("solid.combine")).toBe("combine needs two bodies");
  });

  // Value: protects=Edit Combine shows current body names after a rename so highlighting, the self-tool guard and adding a
  // tool all work against the renamed target; fails_when=editFeature loads the stale pre-rename param string;
  // why_new=pre-landing review; seam=cadops foldedSteps bodyNames, Browser editFeature; no_claim=none.
  it("shows renamed bodies in Edit Combine and amends cleanly", async () => {
    const { a } = await twoBoxes();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "C's sketch");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 15], p1: [15, 30] } }, "C's outline");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    await mutated({ op: "solid.extrude", params: { distance: 10, name: "C" } }, "C");
    const c = await mutated({ op: "solid.combine", params: { target: "A", tools: ["B"], operation: "join" } }, "join B");
    await mutated({ op: "amend", stepId: a, params: { name: "Base" } }, "rename A");
    await editFeature(c.feature);
    expect(dialog("combine")).toMatchObject({ target: "Base", tools: ["B"], editing: c.feature });
    pickBody("Base"); // self-tool guard recognizes the renamed target
    expect(dialog("combine").tools).toEqual(["B"]);
    pickBody("C");
    await mutated(combineCall(dialog("combine")) as OpCall, "add C");
    expect(names()).toEqual(["Base"]);
  });

  it("keeps its tool while an agent has the combine take another, which gives the first one back", async () => {
    await twoBoxes();
    const other = (await mutated({ op: "execute", id: "solid.box", params: { length: 5, width: 5, height: 5, corner: [-2, -2, 0], name: "U" } }, "U")).feature;
    const cut = (await mutated({ op: "solid.combine", params: { target: "A", tools: ["B"], operation: "cut" } }, "cut")).feature;
    expect(other).toBeTruthy();
    await editFeature(cut);
    await mutated({ op: "amend", stepId: cut, params: { tools: ["U"] } }, "the agent takes U");
    expect(useStore.getState().dialog).toMatchObject({ target: "A", tools: ["B"] });
  });

  it("follows its target and tools when they are renamed while it is open", async () => {
    const { a, b } = await twoBoxes();
    const c = await mutated({ op: "solid.combine", params: { target: "A", tools: ["B"], operation: "cut", keep_tools: true } }, "cut, keeping B");
    await editFeature(c.feature);
    await mutated({ op: "amend", stepId: a, params: { name: "Base" } }, "rename A");
    await mutated({ op: "amend", stepId: b, params: { name: "A" } }, "rename B");
    expect(dialog("combine")).toMatchObject({ target: "Base", tools: ["A"], editing: c.feature });
    expect(pickedBodies(dialog("combine"))).toEqual([{ kind: "body", body: "Base" }, { kind: "body", body: "A" }]);
  });

  it("follows a tool the combine used up, whose name another body takes", async () => {
    await connected();
    const box = async (x: number, name: string) => (await mutated({ op: "execute", id: "solid.box", params: { length: 10, width: 10, height: 10, corner: [x, 0, 0], name } }, name)).feature;
    await box(0, "A");
    const b = await box(5, "B"), e = await box(8, "E");
    const c = await mutated({ op: "solid.combine", params: { target: "A", tools: ["B"], operation: "cut" } }, "cut");
    await editFeature(c.feature);
    await mutated({ op: "amend", stepId: b, params: { name: "X" } }, "the tool is X");
    await mutated({ op: "amend", stepId: e, params: { name: "B" } }, "another B");
    expect(dialog("combine").tools).toEqual(["X"]);
    useStore.getState().patchDialog({ keepTools: true });
    await mutated(combineCall(dialog("combine")) as OpCall, "keep the tool");
    expect(volume("A")).toBeCloseTo(500, 6);
    expect(names().sort()).toEqual(["A", "B", "X"]);
  });
});

describe("the Extrude dialog's Operation and Target Bodies", () => {
  // Value: protects=Operation sends join, cut or intersect, Target Bodies takes body picks while it is the active input
  // (profiles otherwise), an edit of a join keeps its operation and targets, and New Body drops them (upstream
  // set_extrude_targets, apply_commands :7874); fails_when=the operation is not sent, targets go with a new body
  // (refused), or a plain edit of a new body's extrude amends keys it never had; why_new=the Operation select was disabled;
  // seam=calls extrudeCall, bodyPicks pickBody; no_claim=the extrude arrow (extrude-arrow.test.ts).
  it("sends the operation and the picked targets, and edits them", async () => {
    await twoBoxes();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a slot");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [5, -5], p1: [8, 40] } }, "across both");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    await start("solid.extrude");
    const d0 = dialog("extrude");
    expect(pickBody("A")).toBe(false); // Target Bodies is not active: the click goes to profiles
    useStore.getState().patchDialog({ operation: "cut", pickTargets: true, distance: "10 mm" });
    expect(pickBody("A")).toBe(true);
    const call = extrudeCall(dialog("extrude")) as Extract<OpCall, { op: "solid.extrude" }>;
    expect(call.params).toMatchObject({ sketch: d0.sketch, distance: 10, operation: "cut", targets: ["A"] });
    const cut = await mutated(call, "cut A only");
    expect(cut.changed_bodies).toEqual(["A"]);
    expect(volume("B")).toBeCloseTo(400 * 10, 6);
    useStore.getState().openDialog(null);
    await editFeature(cut.feature);
    expect(dialog("extrude")).toMatchObject({ operation: "cut", targets: ["A"], editing: cut.feature });
    useStore.getState().patchDialog({ operation: "new" });
    expect(extrudeCall(dialog("extrude"))).toMatchObject({ op: "amend", params: { operation: null, targets: null } });
    useStore.getState().openDialog(null);
    // A new body's extrude edited without touching Operation amends only its shape keys, as before.
    const first = useStore.getState().snapshot!.steps.find((s) => s.command === "solid.extrude")!.stepId;
    await editFeature(first);
    expect(Object.keys((extrudeCall(dialog("extrude")) as Extract<OpCall, { op: "amend" }>).params).sort()).toEqual(["direction", "distance", "extent", "profiles"]);
  });
});

describe("the Join preview", () => {
  // Value: protects=upstream 0bec5dbbc6: an extrude's Join preview draws its target in its own colour with only the faces
  // the extrude adds tinted (preview.rs tint_new), and Target Bodies are lit only while that input is being picked; a
  // Combine's target is still drawn whole in the added colour; fails_when=the joined body is painted whole, its own faces
  // are tinted, nothing is tinted, or the target stays lit while profiles are picked; why_new=solidcraft port at
  // b01cd951; seam=the store's preview over an in-process runtime, previewLooks, bodyPicks pickedBodies.
  it("tints only the added faces and lights the targets only while they are picked", async () => {
    const { a: boxA, b: boxB } = await twoBoxes();
    await mutated({ op: "sketch.create", params: { plane: { face: { step: boxA, role: "top" } } } }, "on A's top");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [2, 2], p1: [6, 6] } }, "a boss");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    await start("solid.extrude");
    useStore.getState().patchDialog({ operation: "join", targets: ["A"], distance: "5 mm" });
    expect(pickedBodies(dialog("extrude"))).toEqual([]); // the profiles are being picked: the target is not lit
    useStore.getState().patchDialog({ pickTargets: true });
    expect(pickedBodies(dialog("extrude"))).toEqual([{ kind: "body", body: "A" }]);
    useStore.getState().patchDialog({ pickTargets: false });

    const call = extrudeCall(dialog("extrude")) as OpCall;
    useStore.getState().requestPreview(call);
    for (let i = 0; i < 200 && !useStore.getState().preview; i++) await new Promise((r) => setTimeout(r, 2));
    const preview = useStore.getState().preview!.snapshot;
    const looks = previewLooks(useStore.getState().snapshot!.bodies, { bodies: preview.bodies, feature: preview.result.feature });
    const a = looks.find((l) => l.view.name === "A")!;
    expect(a.tint).toBe("normal");
    // The boss's four walls and its top; A's own faces (its top now has a hole the boss fills) keep the body's colour.
    expect(a.added!.map((k) => a.view.faces[k]!.ref?.role)).toEqual(["side:l1", "side:l2", "side:l3", "side:l4", "top"].map((r) => `${boxA}:${preview.result.feature}:${r}`));
    expect(a.view.faces.length).toBe(11);
    expect(looks.find((l) => l.view.name === "B")).toMatchObject({ tint: "normal" });
    expect(looks.find((l) => l.view.name === "B")!.added).toBeUndefined(); // unchanged: the same mesh
    // A Combine's target stays drawn whole in the added colour.
    expect(previewLooks(useStore.getState().snapshot!.bodies, { bodies: preview.bodies, feature: preview.result.feature }, true).find((l) => l.view.name === "A")!.tint).toBe("preview_add");
    useStore.getState().openDialog(null);

    // A fillet's rounds are what it adds: B's other faces keep its colour.
    useStore.getState().openDialog({ kind: "fillet", edges: [], radius: "1 mm" });
    useStore.getState().requestPreview({ op: "solid.fillet", params: { edges: { all: boxB }, radius: 1 } });
    for (let i = 0; i < 200 && !useStore.getState().preview; i++) await new Promise((r) => setTimeout(r, 2));
    const rounded = useStore.getState().preview!.snapshot;
    const b = previewLooks(useStore.getState().snapshot!.bodies, { bodies: rounded.bodies, feature: rounded.result.feature }).find((l) => l.view.name === "B")!;
    expect(b.tint).toBe("normal");
    expect([b.added!.length, b.view.faces.length]).toEqual([20, 26]); // a round per edge and a patch per corner; the 6 sides stay
    expect(b.added!.every((k) => b.view.faces[k]!.ref!.role!.startsWith(`${rounded.result.feature}:blend(`))).toBe(true);
    useStore.getState().openDialog(null);
  });
});

describe("V on a Features row", () => {
  // Value: protects=upstream #32615, #34155 (`a_new_body_does_not_take_a_deleted_bodys_hide_or_opacity`): a new body that
  // takes a deleted body's name starts shown, Undo brings the deleted one back hidden, and a rename keeps the eye closed;
  // fails_when=the eye is kept by body name; why_new=solidcraft port at 0b976da3; seam=store toggleBody, adopt.
  it("does not hand a deleted body's hidden eye to a new body of its name", async () => {
    await connected();
    const s = () => useStore.getState();
    const box = (center: number[]) => mutated({ op: "execute", id: "solid.box", params: { length: 5, width: 5, height: 5, center, name: "Case" } }, "a box");
    const old = await box([0, 0, 0]);
    const name = "Case";
    s().toggleBody(name);
    expect([...s().hiddenBodies]).toEqual([name]);
    await mutated({ op: "retract", stepId: old.feature }, "delete it");
    expect([...s().hiddenBodies]).toEqual([]);
    await box([20, 0, 0]);
    expect(names()).toEqual([name]);
    expect([...s().hiddenBodies]).toEqual([]);
    await mutated({ op: "undo" }, "undo the new box");
    await mutated({ op: "undo" }, "undo the delete");
    expect([...s().hiddenBodies]).toEqual([name]);
    await mutated({ op: "amend", stepId: old.feature, params: { name: "Lid" } }, "rename it");
    expect([...s().hiddenBodies]).toEqual(["Lid"]);
    s().toggleBody("Lid");
    expect([...s().hiddenBodies]).toEqual([]);
  });

  // Value: protects=upstream dd4a40b25c (#31675, context_menu.rs toggle_visibility): V on a selected feature row hides
  // the bodies that feature made and shows them again, all hidden when any shows; a body a later feature rebuilt stands
  // for that feature, as upstream's; a sketch row is not a feature row here; fails_when=V on a feature row does nothing,
  // hides a body another feature made, or toggles each body apart; why_new=solidcraft port at b01cd951; seam=the keydown
  // listener with stand-in events, features bodiesMadeBy.
  it("hides and shows the bodies the selected features made", async () => {
    const { a, b } = await twoBoxes();
    const key = await standInKeys();
    const s = () => useStore.getState();
    const hidden = () => [...s().hiddenBodies].sort();
    s().select({ kind: "feature", step: a });
    key("v");
    expect(hidden()).toEqual(["A"]);
    key("v");
    expect(hidden()).toEqual([]);
    // Two rows, one body hidden: V hides both; again, shows both.
    s().toggleBody("B");
    s().select({ kind: "feature", step: b }, "toggle");
    expect(bodiesMadeBy(s().snapshot!, [a, b])).toEqual(["A", "B"]);
    key("v");
    expect(hidden()).toEqual(["A", "B"]);
    key("v");
    expect(hidden()).toEqual([]);
    // A body a later feature rebuilt (a fillet) is that feature's: V on the extrude's row leaves it.
    const fillet = await mutated({ op: "solid.fillet", params: { edges: { all: b }, radius: 1 } }, "round B");
    s().select({ kind: "feature", step: b });
    key("v");
    expect(hidden()).toEqual([]);
    s().select({ kind: "feature", step: fillet.feature });
    key("v");
    expect(hidden()).toEqual(["B"]);
    key("v");
    // A sketch's step makes no body.
    const sketch = s().snapshot!.steps.find((x) => x.command === "sketch.create")!.stepId;
    expect(bodiesMadeBy(s().snapshot!, [sketch])).toEqual([]);
    s().select(null);
  });
});

describe("Cancel of a pick dialog", () => {
  // Value: protects=upstream 787e78ab39, aff37b258d, e82b91ef5b (dialogs.rs take_preselection, restore_preselection):
  // a pick dialog takes the selection into its inputs, and Cancel (its button, Esc, its ribbon button again) puts the
  // picks back only while nothing changed: no newer selection, no step landed, no Undo or Redo (also when Redo returns
  // to the same design), the same open sketch; OK keeps nothing back; fails_when=Cancel leaves the selection empty,
  // restores picks over a newer selection or after an Undo, or OK puts the picks back; why_new=solidcraft port at
  // b01cd951; seam=actions start, store cancelDialog, Toolbar endRunningCommand, an in-process runtime;
  // no_claim=upstream's construction-window half of e82b91ef5b (NuoCAD has no construction planes).
  it("restores the picks it took only when nothing changed meanwhile", async () => {
    await twoBoxes();
    const s = () => useStore.getState();
    const a = { kind: "body", body: "A" } as const;
    s().select(a);
    await start("solid.combine");
    expect([dialog("combine").target, s().selection]).toEqual(["A", []]);
    s().cancelDialog();
    expect([s().dialog, s().selection]).toEqual([null, [a]]);

    // The ribbon button again cancels too.
    await start("solid.combine");
    expect(endRunningCommand("solid.combine", "button")).toBe(true);
    expect([s().dialog, s().selection]).toEqual([null, [a]]);

    // A newer selection wins.
    await start("solid.combine");
    s().select({ kind: "body", body: "B" });
    s().cancelDialog();
    expect(s().selection).toEqual([{ kind: "body", body: "B" }]);

    // Undo meanwhile, or Undo and Redo back to the same design: the picks are not put back.
    s().select(a);
    await start("solid.combine");
    await mutated({ op: "undo" }, "undo");
    s().cancelDialog();
    expect(s().selection).toEqual([]);
    await mutated({ op: "redo" }, "redo");
    s().select(a);
    await start("solid.combine");
    await mutated({ op: "undo" }, "undo");
    await mutated({ op: "redo" }, "redo");
    s().cancelDialog();
    expect(s().selection).toEqual([]);

    // OK: the dialog closes with what it took, nothing comes back.
    s().select(a);
    await start("solid.combine");
    pickBody("B");
    await mutated(combineCall(dialog("combine")) as OpCall, "join");
    s().openDialog(null);
    expect(s().selection).toEqual([]);
    // Opened with nothing selected, Cancel leaves nothing selected.
    await start("solid.combine");
    s().cancelDialog();
    expect(s().selection).toEqual([]);
  });

  // Value: protects=the sketch pick dialogs (Offset here) keep and restore sketch curves the same way;
  // fails_when=Offset clears its picks for good on Cancel; why_new=solidcraft port at b01cd951; seam=actions start,
  // store cancelDialog.
  it("restores the sketch curves Offset took", async () => {
    await connected();
    const s = () => useStore.getState();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.circle.center", params: { center: [0, 0], radius: 5 } }, "a circle");
    const circle = s().snapshot!.sketches.at(-1)!.curves[0]!.id;
    s().select({ kind: "skcurve", id: circle });
    await start("sketch.offset");
    expect([dialog("offset").curves, s().selection]).toEqual([[circle], []]);
    s().cancelDialog();
    expect(s().selection).toEqual([{ kind: "skcurve", id: circle }]);
  });

  // Value: protects=Move/Copy is a pick dialog too (upstream dialogs.rs wants_picks: Mod::Move has inputs, so
  // take_preselection runs for it): Cancel puts back the curves it took; fails_when=Move clears the selection itself and
  // opens without keeping it, so Cancel loses the picks; why_new=pre-landing review of the b01cd951 port; seam=actions
  // start, store cancelDialog.
  it("restores the sketch curves Move/Copy took", async () => {
    await connected();
    const s = () => useStore.getState();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.circle.center", params: { center: [0, 0], radius: 5 } }, "a circle");
    const circle = s().snapshot!.sketches.at(-1)!.curves[0]!.id;
    s().select({ kind: "skcurve", id: circle });
    await start("sketch.move");
    expect([dialog("sketchMove").entities, s().selection]).toEqual([[circle], []]);
    s().cancelDialog();
    expect(s().selection).toEqual([{ kind: "skcurve", id: circle }]);
  });

  // Value: protects=a dialog whose command works only in a sketch closes when its sketch does (upstream lib.rs
  // sketch_closed_in, #7424); fails_when=Move/Copy stays open after Finish Sketch, and its OK in the next sketch moves
  // that sketch's curve of the same id (adversarial review of the b01cd951 port); seam=store adopt, SKETCH_ONLY_DIALOGS.
  it("closes Move/Copy when its sketch is finished", async () => {
    await connected();
    const s = () => useStore.getState();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.circle.center", params: { center: [0, 0], radius: 5 } }, "a circle");
    s().select({ kind: "skcurve", id: s().snapshot!.sketches.at(-1)!.curves[0]!.id });
    await start("sketch.move");
    expect(s().dialog?.kind).toBe("sketchMove");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    expect(s().dialog).toBeNull();
    // A dialog that is not sketch-only stays when a sketch closes.
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "another sketch");
    s().openDialog({ kind: "measure", items: [] });
    await mutated({ op: "sketch.finish", params: {} }, "done again");
    expect(s().dialog?.kind).toBe("measure");
  });
});
