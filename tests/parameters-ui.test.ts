// Parameters in the UI (step P1 of docs/plans/2026-11-18-extensions-mesh-assemblies.md, decision 50: "Parameters dialog
// + value boxes + `w = 80`"; upstream crates/ui-egui/src/params_dialog.rs and its value boxes at b01cd9515700), through
// the app's store over an in-process runtime: a dialog's value box sends an expression or a definition as typed, an Edit
// dialog shows a stored expression as typed, the inline dimension editor takes one too, and the Change Parameters window
// adds, changes, renames, favours and deletes parameters, keeping a refusal until a field changes.

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { start } from "../src/ui/actions.js";
import { extrudeCall, filletCall, holeCall, holeDialogFromParams, newHoleDialog } from "../src/ui/dialogs/calls.js";
import { ParametersDialog } from "../src/ui/dialogs/ParametersDialog.js";
import { addParameter, applyRow, deleteParameter, editNew, editOf, editRow, editTransfer, exportParameters, importParameters, PARAMETERS_HINT, shownValue, toggleFavorite, type ParametersState } from "../src/ui/parameters.js";
import { editFeature } from "../src/ui/shell/Browser.js";
import { endRunningCommand } from "../src/ui/shell/Toolbar.js";
import { applyDimensionEdit, dimensionExpression, startDimensionEdit, useDimEdit } from "../src/ui/sketch/SketchOverlay.js";
import { activeSketch } from "../src/ui/sketch/tools.js";
import { useStore, type Dialog } from "../src/ui/store.js";
import type { OpCall } from "../src/runtime/protocol.js";
import { connected, mutated, sketchOnXY } from "./ui-support.js";

type ExtrudeDialog = Extract<Dialog, { kind: "extrude" }>;
const AREA = 40 * 30;
const dialog = (): ExtrudeDialog => useStore.getState().dialog as ExtrudeDialog;
const win = (): ParametersState => useStore.getState().parameters!;
const row = (name: string) => win().rows.find((r) => r.name === name);
const revision = () => useStore.getState().snapshot!.state.revision;
const step = (id: string) => useStore.getState().snapshot!.steps.find((s) => s.stepId === id)!;
const volume = () => useStore.getState().snapshot!.state.bodies.at(-1)!.measures.volume_mm3;
const add = (name: string, expression: string) => mutated({ op: "execute", id: "parameters.add", params: { name, expression } }, `add ${name}`);
const list = async () => ((await useStore.getState().read("parameters.list", {})) as { ok: true; value: { parameters: { name: string; value: number }[] } }).value.parameters;

/** A finished 40 × 30 rectangle on XY, ready to extrude. */
async function outline(): Promise<void> {
  await connected();
  await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
  await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "the outline");
  await mutated({ op: "sketch.finish", params: {} }, "done");
}

describe("value boxes take expressions", () => {
  // Value: protects=decision 50's value boxes: an expression in Extrude's Distance goes to the core as typed, the step
  // records the text and builds with what it comes to, Reverse alone sets the side of an expression, and a parameter
  // change moves the body; fails_when=the dialog refuses the text ("expressions are not ported"), sends a number, or
  // flips the side by a sign it cannot see; why_new=the UI refused every expression; seam=calls extrudeCall,
  // valueOrExpr; no_claim=the arrow's drag (an expression has no length for it to show).
  it("sends an extrude's expression distance as typed and records it", async () => {
    await outline();
    await add("w", "12 mm");
    await start("solid.extrude");
    useStore.getState().patchDialog({ distance: "w / 2" });
    const call = extrudeCall(dialog()) as Extract<OpCall, { op: "solid.extrude" }>;
    expect(call.params.distance).toBe("w / 2");
    expect(call.params.direction).toBeUndefined();
    useStore.getState().patchDialog({ reverse: true });
    expect((extrudeCall(dialog()) as Extract<OpCall, { op: "solid.extrude" }>).params).toMatchObject({ distance: "w / 2", direction: "negative" });
    // A plain number keeps today's call: its sign is the side.
    useStore.getState().patchDialog({ distance: "-5", reverse: false });
    expect((extrudeCall(dialog()) as Extract<OpCall, { op: "solid.extrude" }>).params).toMatchObject({ distance: 5, direction: "negative" });
    // Text the core cannot evaluate goes too, and comes back refused with the field named.
    useStore.getState().patchDialog({ distance: "w +" });
    const bad = await useStore.getState().mutate(extrudeCall(dialog()) as OpCall, "a broken expression");
    expect(bad.ok).toBe(false);
    expect(!bad.ok && bad.error.what).toContain("/distance");
    useStore.getState().patchDialog({ distance: "w / 2" });
    const r = await mutated(extrudeCall(dialog()) as OpCall, "a block half as high as w");
    expect(step(r.feature).params["distance"]).toBe("w / 2");
    expect(volume()).toBeCloseTo(AREA * 6, 6);
    await mutated({ op: "execute", id: "parameters.change", params: { name: "w", expression: "20 mm" } }, "w is 20");
    expect(volume()).toBeCloseTo(AREA * 10, 6);
  });

  // Value: protects=decision 50's `w = 80`: a definition typed into a value box lands parameters.add and the extrude in one
  // undo step, the step reading the new name; Edit Extrude then shows `d`, the expression as stored, not a number;
  // fails_when=the definition is refused, lands as two undo steps, or the edit dialog shows 12 mm; why_new=the brief's
  // "a definition `d = 12` in the extrude dialog landing parameters.add + the extrude" and "an edit dialog showing the
  // stored expression"; seam=extrudeCall, Browser editFeature, fieldText; no_claim=the core's evaluation (parameters.test.ts).
  it("lands a definition as a parameter and the extrude, and Edit shows the expression", async () => {
    await outline();
    await start("solid.extrude");
    useStore.getState().patchDialog({ distance: "d = 12" });
    const r = await mutated(extrudeCall(dialog()) as OpCall, "a block d high");
    expect(r.defined).toEqual(["d"]);
    expect(step(r.feature).params["distance"]).toBe("d");
    expect(volume()).toBeCloseTo(AREA * 12, 6);
    expect((await list()).map((p) => [p.name, p.value])).toEqual([["d", 12]]);
    useStore.getState().openDialog(null);
    await editFeature(r.feature);
    expect(dialog()).toMatchObject({ kind: "extrude", distance: "d", editing: r.feature });
    // OK with the text left as it is sends it back as it is.
    expect(extrudeCall(dialog())).toMatchObject({ op: "amend", params: { distance: "d" } });
    useStore.getState().openDialog(null);
    await mutated({ op: "undo" }, "undo");
    expect(await list()).toEqual([]);
    // One undo takes back the extrude and its definition together.
    expect(useStore.getState().snapshot!.state.bodies).toHaveLength(0);
    expect(useStore.getState().snapshot!.sketches.at(-1)!.finished).toBe(true); // the sketch before them stays
  });

  // Value: protects=Fillet's Radius and the Hole dialog's lengths and angles take an expression, a number keeps its
  // checks and its "left at what the size makes" rule, and Edit Hole shows stored expressions as typed; fails_when=an
  // expression is refused or dropped, or a stored one opens as a number or flips the extent to All; why_new=decision 49's
  // field list; seam=filletCall, holeCall, holeDialogFromParams; no_claim=the hole's geometry (hole.test.ts).
  it("takes expressions in Fillet and Hole, and Edit Hole shows them", () => {
    const fd = { kind: "fillet" as const, edges: [{ body: "Body1", index: 0, ref: { step: "s1", role: "top" } as never, label: "top" }], radius: "r * 2" };
    expect(filletCall(fd)).toMatchObject({ params: { radius: "r * 2" } });
    expect(filletCall({ ...fd, radius: "0" })).toMatch(/^Radius must be a positive length/);
    const hd = newHoleDialog({ position: [1, 2, 3], diameter: "bolt + 0.5", depth: "depth = 15", angled: true, tipAngle: "tip" });
    expect((holeCall(hd) as Extract<OpCall, { op: "execute" }>).params).toMatchObject({ diameter: "bolt + 0.5", depth: "depth = 15", tip_angle: "tip" });
    expect(holeCall({ ...hd, depth: "-1" })).toMatch(/^Depth must be a positive length/);
    const cb = newHoleDialog({ position: [1, 2, 3], holeType: "counterbore", cbDiameter: "cb", cbDepth: "4 mm" });
    expect((holeCall(cb) as Extract<OpCall, { op: "execute" }>).params).toMatchObject({ cb_diameter: "cb", cb_depth: 4 });
    const edited = holeDialogFromParams("h1", { position: [1, 2, 3], diameter: "bolt + 0.5", depth: "depth", tip_angle: "tip", type: "simple", thread: "M8", thread_depth: "td" });
    expect(edited).toMatchObject({ extent: "distance", diameter: "bolt + 0.5", depth: "depth", angled: true, tipAngle: "tip", threadFullDepth: false, threadDepth: "td" });
  });

  // Value: protects=the inline dimension editor takes an expression (the amend records it), opens again on the text as
  // typed, and a definition there makes the parameter; fails_when=Enter says "expressions are not ported", or the editor
  // reopens on the number; why_new=decision 50 (dim_view.rs's value box); seam=applyDimensionEdit, dimensionEditCall,
  // dimensionExpression, startDimensionEdit; no_claim=an offset's or a typed shape's sizes (they take numbers).
  it("edits a sketch dimension with an expression and a definition", async () => {
    await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [20, 0]], infer: false } }, "a line");
    const placed = await mutated({ op: "sketch.edit", command: "sketch.dimension", params: { entities: ["l1"], value: 20 } }, "its length");
    const dim = placed.created!.dimensions[0]!;
    const length = () => (activeSketch()!.constraints.find((c) => c.id === dim)!.kind as { value: number }).value;
    startDimensionEdit(dim);
    useDimEdit.setState({ text: "len = 25" });
    await applyDimensionEdit();
    await useStore.getState().settled();
    expect(useDimEdit.getState().id).toBeNull();
    expect(length()).toBeCloseTo(25, 9);
    expect((await list()).map((p) => [p.name, p.value])).toEqual([["len", 25]]);
    expect(dimensionExpression(dim)).toBe("len");
    startDimensionEdit(dim);
    expect(useDimEdit.getState().text).toBe("len");
    useDimEdit.setState({ text: "len * 2" });
    await applyDimensionEdit();
    expect(length()).toBeCloseTo(50, 9);
    // One that does not evaluate keeps the editor open with the text, and says why.
    startDimensionEdit(dim);
    useDimEdit.setState({ text: "nope + 1" });
    await applyDimensionEdit();
    expect(useDimEdit.getState()).toMatchObject({ id: dim, text: "nope + 1" });
    expect(useStore.getState().status?.error).toBe(true);
    expect(length()).toBeCloseTo(50, 9);
  });
});

describe("the Change Parameters window", () => {
  // Value: protects=SOLID › CONFIGURE's Change Parameters opens the window on parameters.list; the add row lands
  // parameters.add; an expression edit applies as one parameters.change, a refusal staying with the text typed until a
  // field changes; a rename goes as new_name and the step reading it follows; the star favours; a delete of a parameter in
  // use is refused naming its user, and goes once nothing uses it; the button again closes the window; fails_when=any of
  // those lands the wrong call, loses the typing, or keeps a stale reason; why_new=decision 50's Parameters dialog;
  // seam=src/ui/parameters.ts; no_claim=the browser's focus and blur handling.
  it("adds, changes, renames, favours and deletes parameters", async () => {
    await outline();
    await start("parameters.change");
    expect(win().rows).toEqual([]);
    editNew({ name: "w", expression: "30 mm", comment: "width" });
    expect(await addParameter()).toBe(true);
    expect(row("w")).toMatchObject({ expression: "30 mm", unit: "mm", value: 30, comment: "width" });
    expect(win().add.name).toBe("");
    // A missing name is refused in upstream's words, before any call.
    expect(await addParameter()).toBe(false);
    expect(useStore.getState().parametersError).toBe("A parameter needs a name");
    editNew({ name: "h", expression: "w / 2" });
    expect(useStore.getState().parametersError).toBeNull();
    await addParameter();
    expect(row("h")).toMatchObject({ unit: "mm", value: 15 });

    // An extrude reads h.
    const ext = await mutated({ op: "solid.extrude", params: { distance: "h" as never } }, "a block h high");
    expect(volume()).toBeCloseTo(AREA * 15, 6);

    // A change that does not evaluate is refused and kept; typing clears the reason; the fix lands as one step.
    editRow("w", "expression", "w0 +");
    const before = revision();
    expect(await applyRow("w")).toBe(false);
    expect(useStore.getState().parametersError).toBeTruthy();
    expect(win().edits["w"]?.expression).toBe("w0 +");
    expect(revision()).toBe(before);
    editRow("w", "expression", "40 mm");
    expect(useStore.getState().parametersError).toBeNull();
    expect(await applyRow("w")).toBe(true);
    expect(revision()).toBe(before + 1);
    expect(win().edits["w"]).toBeUndefined();
    expect(row("h")!.value).toBe(20);
    expect(volume()).toBeCloseTo(AREA * 20, 6);

    // A rename goes as new_name; the extrude reading h now reads height.
    editRow("h", "name", "height");
    expect(await applyRow("h")).toBe(true);
    expect(row("h")).toBeUndefined();
    expect(row("height")).toMatchObject({ expression: "w / 2" });
    expect(step(ext.feature).params["distance"]).toBe("height");

    // The star.
    await toggleFavorite("height");
    expect(row("height")!.favorite).toBe(true);
    expect(win().rows[0]!.name).toBe("height"); // favourites first

    // A delete of one in use is refused, naming what uses it; the window keeps the reason.
    expect(await deleteParameter("w")).toBe(false);
    expect(useStore.getState().parametersError).toContain("height");
    expect(row("w")).toBeDefined();
    editRow("height", "expression", "25 mm");
    await applyRow("height");
    expect(await deleteParameter("w")).toBe(true);
    expect(row("w")).toBeUndefined();

    // An undo reads the list again.
    await mutated({ op: "undo" }, "undo the delete");
    await useStore.getState().settled();
    await new Promise((r) => setTimeout(r, 10));
    expect(row("w")).toBeDefined();

    // Export into the box, Import from it (all or none).
    await exportParameters("csv");
    expect(win().transfer).toMatch(/^name,unit,expression/);
    editTransfer("name,unit,expression,value,comment,favorite\nt,mm,7 mm,7,,false\n");
    expect(await importParameters()).toBe(true);
    expect(row("t")).toMatchObject({ value: 7 });

    // The button again closes it, as a running command's.
    expect(endRunningCommand("parameters.change", "button")).toBe(true);
    expect(useStore.getState().parameters).toBeNull();
  });

  // Value: protects=the window's rows: name, expression, unit, value, comment and the star, the add row and upstream's
  // hint; a driven dimension's row read only and without a delete; fails_when=a column is missing or a driven row can be
  // edited; why_new=decision 50's dialog; seam=ParametersDialog; no_claim=CSS.
  it("shows each row's fields, and a driven dimension's read only", async () => {
    await sketchOnXY();
    const sk = useStore.getState().snapshot!.state.activeSketch!;
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "outline");
    const ref = await mutated({ op: "sketch.edit", command: "sketch.dimension", params: { entities: ["l3"], driven: true } as never }, "a reference");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    await mutated({ op: "execute", id: "parameters.name_driven", params: { sketch: sk, constraint: ref.created!.dimensions[0], name: "top" } }, "name it");
    await add("w", "30 mm");
    await start("parameters.change");
    expect(row("top")).toMatchObject({ source: "driven", read_only: true, value: 40 });
    expect(shownValue(row("w")!)).toBe("30 mm");
    const html = renderToStaticMarkup(createElement(ParametersDialog, { d: win() }));
    for (const text of ["CHANGE PARAMETERS", PARAMETERS_HINT, "Name", "Expression", "Unit", "Value", "Comment", "Close", "2 parameters", 'aria-label="New parameter name"']) expect(html).toContain(text);
    const driven = /<tr class="driven">.*?<\/tr>/.exec(html)![0];
    expect(driven.match(/readonly=""/gi)).toHaveLength(3); // name, expression, comment
    expect(driven).not.toContain("Delete top");
    useStore.getState().openParameters(null);
  });

  // Value: protects=the Parameters window reads only what was typed in a row; fails_when=a row named `constructor`
  // reads Object.prototype's constructor as its edit and shows or sends changes nobody typed; why_new=the window tests
  // use ordinary names; seam=editOf.
  it("reads no edit for a row named like an Object.prototype member", () => {
    expect(editOf({}, "constructor")).toBeUndefined();
    expect(editOf({}, "toString")).toBeUndefined();
    expect(editOf({ constructor: { expression: "3 mm" } }, "constructor")).toEqual({ expression: "3 mm" });
  });
});
