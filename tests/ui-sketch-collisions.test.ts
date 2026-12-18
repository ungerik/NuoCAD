// Where the sketch packages' UIs met (TODOS.md "Sketch packages: where the merged features collide" and "what the
// parallel merges left"): the inline dimension editor on dimensions other steps placed, the construction drawing mode
// on reference geometry, the S box, replays and a Dimension draft left drawn. Driven through the store over an
// in-process CadRuntime, as tests/sketcher-ui.test.ts drives the sketch tools.

import { describe, expect, it } from "vitest";
import { createSketchOn, disabledReason, openRedefine, pendingToolAfterSketch, start } from "../src/ui/actions.js";
import { editPatternOf } from "../src/ui/sketch/patterns.js";
import { IMPLEMENTED, label, searchCommands } from "../src/ui/commands.js";
import { intersectCall } from "../src/ui/dialogs/Dialogs.js";
import { useStore, type Dialog } from "../src/ui/store.js";
import { chooseLineType, setDrawingLineType } from "../src/ui/sketch/lineType.js";
import { eventShapeOk, TrackRecorder, type TrackEvent } from "../src/ui/track.js";
import { outLabel } from "../src/ui/shell/ReplayBar.js";
import { referencePreselection } from "../src/ui/sketch/reference.js";
import { applyDimensionEdit, startDimensionEdit, useDimEdit } from "../src/ui/sketch/SketchOverlay.js";
import { activeSketch, startTool, toolClick, useTool } from "../src/ui/sketch/tools.js";
import type { SketchView } from "../src/ops/cadops.js";
import type { OpCall } from "../src/runtime/protocol.js";
import { connected, mutated, screenOf, sketchOnXY } from "./ui-support.js";

/** The params of a call, or undefined for none. */
function paramsOf(call: unknown): unknown {
  return (call as { params?: unknown } | null)?.params;
}

/** The value of dimension `id` of the open sketch (mm, or radians for an angle). */
function valueOf(id: string): number {
  return (activeSketch()!.constraints.find((c) => c.id === id)!.kind as { value: number }).value;
}

/** Opens the inline editor on dimension `id`, types `text` and presses Enter, as a double-click and the keys do. */
async function typeInto(id: string, text: string): Promise<void> {
  startDimensionEdit(id);
  expect(useDimEdit.getState().id).toBe(id);
  useDimEdit.setState({ text });
  await applyDimensionEdit();
  await useStore.getState().settled();
}

/** A point's position in the open sketch. */
function at(sk: SketchView, id: string): readonly [number, number] {
  const p = sk.points.find((q) => q.id === id)!.pos;
  return [p[0], p[1]];
}

describe("the inline editor on a dimension another step placed", () => {
  // Value: protects=every driving dimension's value can be edited in the viewport (dim_view.rs open_editor and
  // change_value: upstream gives each one a parameter, parameters.change sets it): AutoConstrain's, a Fillet's and a
  // rounded rectangle's radius go through sketch.toggle_driven's `value` (the dimension stays driving at the typed value),
  // and a second edit amends that same step rather than adding another; fails_when=the editor answers "this dimension has
  // no value to change" (TODOS.md P1, #23 × the click-to-edit box), or every edit adds a step; why_new=the collision
  // review of 2026-11-21; seam=startDimensionEdit, applyDimensionEdit.
  it("changes AutoConstrain's, a fillet's and a rounded rectangle's dimensions", async () => {
    const rt = await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.circle.center", params: { center: [20, 15], radius: 5 } }, "a circle");
    const auto = await mutated({ op: "sketch.edit", command: "sketch.auto_constrain", params: {} }, "constrain it");
    const diameter = auto.created!.dimensions.find((id) => activeSketch()!.constraints.find((c) => c.id === id)!.kind.kind === "diameter")!;
    expect(diameter).toBeDefined();
    const steps = rt.ops.foldedSteps().length;
    await typeInto(diameter, "14");
    expect(useDimEdit.getState().id).toBeNull();
    expect(valueOf(diameter)).toBeCloseTo(14, 9);
    expect(rt.ops.foldedSteps().length).toBe(steps + 1);
    await typeInto(diameter, "16");
    expect(valueOf(diameter)).toBeCloseTo(16, 9);
    expect(rt.ops.foldedSteps().length).toBe(steps + 1); // the same step, amended

    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [40, 0], p1: [60, 20] } }, "a square");
    const corner = activeSketch()!.curves.find((c) => c.type === "line")!;
    const fillet = await mutated({ op: "sketch.edit", command: "sketch.fillet", params: { point: (corner as { end: string }).end, radius: 2 } }, "round a corner");
    const r = fillet.created!.dimensions[0]!;
    await typeInto(r, "3");
    expect(valueOf(r)).toBeCloseTo(3, 9);
    expect(activeSketch()!.report.status).toBe("ok");

    const rounded = await mutated({ op: "sketch.edit", command: "sketch.rectangle.rounded", params: { p0: [0, 40], p1: [20, 60], radius: 2 } }, "a rounded square");
    const rr = rounded.created!.dimensions[0]!;
    await typeInto(rr, "4");
    expect(valueOf(rr)).toBeCloseTo(4, 9);
    // The other three corners are Equal to the first: they follow.
    const arcs = activeSketch()!.curves.filter((c) => c.type === "arc" && rounded.created!.curves.includes(c.id)) as { center: string; start: string }[];
    expect(arcs).toHaveLength(4);
    for (const a of arcs) expect(Math.hypot(at(activeSketch()!, a.start)[0] - at(activeSketch()!, a.center)[0], at(activeSketch()!, a.start)[1] - at(activeSketch()!, a.center)[1])).toBeCloseTo(4, 7);
  });

  // Value: protects=the dimensions Trim leaves when it releases an offset keep the offset's one distance (upstream
  // release_offsets: "the dimensions keep the offset's driving parameter"), so editing any of them amends the offset's
  // `distance` and every copy follows; fails_when=the ones Trim minted answer "no value to change", or an edit moves one
  // copy alone; why_new=TODOS.md P1 (#23 × #20); seam=applyDimensionEdit, dimensionAmend.
  it("edits the dimensions a Trim leaves when it releases an offset", async () => {
    await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "a rectangle");
    await mutated({ op: "sketch.edit", command: "sketch.dimension", params: { entities: ["l1"], value: 40 } }, "40 wide");
    await mutated({ op: "sketch.edit", command: "sketch.dimension", params: { entities: ["l2"], value: 30 } }, "30 high");
    const o = await mutated({ op: "sketch.edit", command: "sketch.offset", params: { curves: ["l1", "l2", "l3", "l4"], distance: 2, side: [-5, -5] } }, "2 mm out");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[20, -10], [20, 10]], infer: false } }, "a cutter");
    const trim = await mutated({ op: "sketch.edit", command: "sketch.trim", params: { curve: "l1", at: [30, 0] } }, "cut the source");
    const left = trim.created!.dimensions.filter((id) => activeSketch()!.constraints.find((c) => c.id === id)?.kind.kind === "point_line_distance");
    expect(left.length).toBeGreaterThan(0);
    await typeInto(left[0]!, "5");
    expect(useDimEdit.getState().id).toBeNull();
    const sk = activeSketch()!;
    const pts = o.created!.curves.flatMap((id) => {
      const c = sk.curves.find((x) => x.id === id) as { start: string; end: string } | undefined;
      return c ? [at(sk, c.start), at(sk, c.end)] : [];
    });
    const box = [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))];
    box.forEach((v, i) => expect(v).toBeCloseTo([-5, -5, 45, 35][i]!, 6));
  });

  // Value: protects=a dimension a Fillet leaves at a copy's rounded corner (its point no copy ends at any more) still
  // amends the offset's distance, so every copy follows; fails_when=the side is found only through copies joined end to
  // end, which the fillet arc broke, and the edit falls back to moving one copy; why_new=the 2026-11-22 /ship fix-check
  // of the two-sided fix; seam=none; no_claim=chamfers (the same keepCorner path).
  it("edits the offset through a dimension a Fillet left at a copy's corner", async () => {
    await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "a rectangle");
    await mutated({ op: "sketch.edit", command: "sketch.dimension", params: { entities: ["l1"], value: 40 } }, "40 wide");
    await mutated({ op: "sketch.edit", command: "sketch.dimension", params: { entities: ["l2"], value: 30 } }, "30 high");
    const o = await mutated({ op: "sketch.edit", command: "sketch.offset", params: { curves: ["l1", "l2", "l3", "l4"], distance: 2, side: [-5, -5] } }, "2 mm out");
    const [c1, c2] = o.created!.curves.map((id) => activeSketch()!.curves.find((c) => c.id === id) as { id: string; start: string; end: string });
    const shared = [c1!.start, c1!.end].find((q) => q === c2!.start || q === c2!.end)!;
    const fillet = await mutated({ op: "sketch.edit", command: "sketch.fillet", params: { point: shared, radius: 1 } }, "round a copy's corner");
    const dims = fillet.created!.dimensions.filter((id) => activeSketch()!.constraints.find((c) => c.id === id)?.kind.kind === "point_line_distance");
    expect(dims.length).toBeGreaterThan(0);
    await typeInto(dims[0]!, "5");
    expect(useDimEdit.getState().id).toBeNull();
    const sk = activeSketch()!;
    const lines = o.created!.curves.map((id) => sk.curves.find((x) => x.id === id)).filter((c): c is Extract<SketchView["curves"][number], { type: "line" }> => c?.type === "line");
    const pts = lines.flatMap((c) => [at(sk, c.start), at(sk, c.end)]);
    // Every copy moved to 5 mm out: the outline's box grows to [-5, -5, 45, 35] (the rounded corner's lines end short of it).
    expect(Math.min(...pts.map((p) => p[0]))).toBeCloseTo(-5, 6);
    expect(Math.min(...pts.map((p) => p[1]))).toBeCloseTo(-5, 6);
    expect(Math.max(...pts.map((p) => p[0]))).toBeCloseTo(45, 6);
    expect(Math.max(...pts.map((p) => p[1]))).toBeCloseTo(35, 6);
  });

  // Value: protects=a Trim-left dimension of a two-sided offset amends its own side's distance (distance2 for the second
  // side) when both sides are the same size; fails_when=the side is picked by the value the dimension reads, so an edit
  // of the inner copy's dimension moves the outer copy; why_new=the red team of 2026-11-22's /ship found the value match
  // picks the first side; seam=none; no_claim=offsets of three or more groups (one per group is the same rule).
  it("edits the side a Trim-left dimension holds when both sides of an offset are equal", async () => {
    await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "a rectangle");
    await mutated({ op: "sketch.edit", command: "sketch.dimension", params: { entities: ["l1"], value: 40 } }, "40 wide");
    await mutated({ op: "sketch.edit", command: "sketch.dimension", params: { entities: ["l2"], value: 30 } }, "30 high");
    const o = await mutated({ op: "sketch.edit", command: "sketch.offset", params: { curves: ["l1", "l2", "l3", "l4"], distance: 2, distance2: 2, side: [-5, -5] } }, "2 mm out and 2 in");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[20, -10], [20, 10]], infer: false } }, "a cutter");
    const trim = await mutated({ op: "sketch.edit", command: "sketch.trim", params: { curve: "l1", at: [30, 0] } }, "cut the source");
    const inside = (p: readonly number[]) => p[0]! > 0 && p[0]! < 40 && p[1]! > 0 && p[1]! < 30;
    const inner = trim.created!.dimensions.filter((id) => {
      const k = activeSketch()!.constraints.find((c) => c.id === id)?.kind;
      return k?.kind === "point_line_distance" && inside(at(activeSketch()!, k.point));
    });
    expect(inner.length).toBeGreaterThan(0);
    await typeInto(inner[0]!, "5");
    expect(useDimEdit.getState().id).toBeNull();
    const sk = activeSketch()!;
    const boxOf = (want: boolean) => {
      const pts = o.created!.curves.flatMap((id) => {
        const c = sk.curves.find((x) => x.id === id) as { start: string; end: string } | undefined;
        return c ? [at(sk, c.start), at(sk, c.end)] : [];
      }).filter((p) => inside(p) === want);
      return [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))];
    };
    boxOf(true).forEach((v, i) => expect(v).toBeCloseTo([5, 5, 35, 25][i]!, 6));
    boxOf(false).forEach((v, i) => expect(v).toBeCloseTo([-2, -2, 42, 32][i]!, 6));
  });
});

/** A 40 × 30 × 20 plate on XY; the extrude's step. */
async function plate(): Promise<string> {
  await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
  await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "outline");
  await mutated({ op: "sketch.finish", params: {} }, "done");
  return (await mutated({ op: "solid.extrude", params: { distance: 20, name: "Plate" } }, "plate")).feature;
}

describe("the construction drawing mode on reference geometry", () => {
  // Value: protects=upstream 07fa5e4f1 (#9945, sketch_palette.rs apply_mode): in Construction mode, Project, Intersect and
  // Include 3D Geometry (SKETCH › CREATE commands) give the curves they make the drawing line type, in their own step
  // (the core's `construction`); in Normal mode they send none; fails_when=a call is built without `construction`, so
  // projected curves come in as profile geometry; why_new=TODOS.md P1 (#28 × #27); seam=reference.ts call,
  // Dialogs.tsx intersectCall, actions.start's preselection.
  it("makes projected, intersected and included curves construction geometry", async () => {
    const rt = await connected();
    const extrude = await plate();
    await mutated({ op: "sketch.create", params: { plane: { origin: [0, 0, 10], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } } }, "10 up");
    const face = { kind: "face", body: "Plate", index: 0 } as const;
    expect(paramsOf(referencePreselection("sketch.project", [face]))).not.toHaveProperty("construction");
    await chooseLineType(1);
    expect(paramsOf(referencePreselection("sketch.project", [face]))).toMatchObject({ construction: true });
    expect(paramsOf(referencePreselection("sketch.include_3d", [{ kind: "edge", body: "Plate", index: 0 }]))).toMatchObject({ construction: true });
    // A face selected before Project starts is projected at once, in one step, its curves construction.
    useStore.getState().select(face);
    const steps = rt.ops.foldedSteps().length;
    await start("sketch.project");
    await useStore.getState().settled();
    expect(rt.ops.foldedSteps().length).toBe(steps + 1);
    const projected = activeSketch()!.curves;
    expect(projected.length).toBeGreaterThan(0);
    expect(projected.every((c) => c.construction)).toBe(true);
    const d: Extract<Dialog, { kind: "intersect" }> = { kind: "intersect", items: [{ ref: { body: { step: extrude } }, label: "Plate" }], bodies: true, projectionLink: true };
    const call = intersectCall(d);
    expect(paramsOf(call)).toMatchObject({ construction: true });
    const r = await mutated(call as OpCall, "the section");
    expect(r.created!.curves.length).toBeGreaterThan(0);
    expect(activeSketch()!.curves.filter((c) => r.created!.curves.includes(c.id)).every((c) => c.construction)).toBe(true);
    await chooseLineType(0);
    expect(paramsOf(intersectCall(d))).not.toHaveProperty("construction");
  });
});

describe("the S box's sketch commands", () => {
  // Value: protects=the commands the core and the menus have are offered in the S box (upstream lib.rs start: Toggle
  // Driven Dimension acts on the selected dimensions, #17189, and says what to pick with none); Break Link has an entry;
  // Delete Sketch Entities deletes the selection; Save As DXF saves the selected or open sketch; fails_when=one of them
  // answers "not ported", or runs with no entity; why_new=TODOS.md P2 (the S box calls three ported commands not
  // ported); seam=commands.ts IMPLEMENTED and COMMANDS, actions.start.
  it("runs Toggle Driven, Delete, Break Link and Save As DXF on the selection", async () => {
    for (const id of ["sketch.export_dxf", "sketch.toggle_driven", "sketch.delete", "sketch.break_link"]) {
      expect(IMPLEMENTED.has(id), id).toBe(true);
      expect(searchCommands(label(id), () => true, []).map((c) => c.id), id).toContain(id);
    }
    expect(label("sketch.break_link")).toBe("Break Link");
    await connected();
    expect(disabledReason("sketch.toggle_driven")).toBe("no sketch is being edited");
    expect(disabledReason("sketch.export_dxf")).toBe("there is no sketch to export");
    await plate();
    await mutated({ op: "sketch.create", params: { plane: { origin: [0, 0, 10], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } } }, "10 up");
    expect(disabledReason("sketch.toggle_driven")).toBeNull();
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [50, 0], p1: [70, 10] } }, "a rectangle");
    const dim = (await mutated({ op: "sketch.edit", command: "sketch.dimension", params: { entities: ["l1"], value: 20 } }, "20 wide")).created!.dimensions[0]!;
    const s = useStore.getState();
    // Toggle Driven Dimension: nothing selected says what to pick; the selected dimension becomes a reference.
    await start("sketch.toggle_driven");
    expect(useStore.getState().messages.at(-1)!.text).toBe("Select a dimension first: click one in the sketch.");
    s.select({ kind: "skcons", id: dim });
    await start("sketch.toggle_driven");
    await useStore.getState().settled();
    expect(activeSketch()!.constraints.find((c) => c.id === dim)!.driven).toBe(true);
    // Delete Sketch Entities: the selected curve goes.
    s.select({ kind: "skcurve", id: "l3" });
    await start("sketch.delete");
    await useStore.getState().settled();
    expect(activeSketch()!.curves.map((c) => c.id)).not.toContain("l3");
    // Break Link: the selected projected curves become normal geometry.
    const projected = (await mutated(referencePreselection("sketch.project", [{ kind: "face", body: "Plate", index: 0 }])!, "the plate's outline")).created!.curves;
    await start("sketch.break_link");
    expect(useStore.getState().messages.at(-1)!.text).toMatch(/^Select projected geometry first/);
    s.select({ kind: "skcurve", id: projected[0]! });
    await start("sketch.break_link");
    await useStore.getState().settled();
    expect(activeSketch()!.curves.find((c) => c.id === projected[0])!.link).toBeUndefined();
    // Save As DXF: the open sketch, under its name.
    const w = globalThis as unknown as { showSaveFilePicker?: unknown };
    const saved: { name?: string } = {};
    w.showSaveFilePicker = async (o: { suggestedName: string }) => ((saved.name = o.suggestedName), { name: o.suggestedName, createWritable: async () => ({ write: async () => {}, close: async () => {} }) });
    try {
      await start("sketch.export_dxf");
      expect(saved.name).toBe("Sketch2.dxf");
    } finally {
      delete w.showSaveFilePicker;
    }
  });

  // Value: protects=upstream keymap.rs sketch_tool_for: a SKETCH command's key outside a sketch starts Create Sketch and
  // then the command, so O opens Offset once the sketch is made, as L, R, C, D, T and P start their tools; fails_when=O
  // answers "no sketch is being edited"; why_new=TODOS.md P2; seam=actions.start, createSketchOn.
  it("opens Create Sketch first for Offset outside a sketch", async () => {
    await connected();
    expect(disabledReason("sketch.offset")).toBeNull();
    await start("sketch.offset");
    expect(useStore.getState().dialog?.kind).toBe("createSketch");
    expect(pendingToolAfterSketch()).toBe("sketch.offset");
    await createSketchOn("XY");
    expect(useStore.getState().dialog?.kind).toBe("offset");
  });
});

describe("a replay of the sketch packages' view state", () => {
  // Value: protects=the session track's display event carries the Projected Geometries switch (the sketches whose linked
  // geometry is hidden), the Sketch Grid switch (the sketches whose grid is hidden), the construction drawing mode and
  // the sketch the Sketch Report window shows, each recorded when it changes; a track without them (recorded before)
  // still reads, one with them malformed is skipped; the replay bar names a dialog by its title; fails_when=switching
  // one of the four leaves no event (a hidden grid did: a replay showed it again), or the bar prints "sketchPattern
  // dialog"; why_new=TODOS.md P2 (Replays); seam=TrackRecorder, eventShapeOk, ReplayBar's outLabel.
  it("records the Projected Geometries and Sketch Grid switches, the drawing mode and the Sketch Report window", async () => {
    await sketchOnXY();
    const sketch = activeSketch()!.stepId;
    const rec = new TrackRecorder();
    rec.start();
    try {
      const display = () => rec.recorded().filter((e): e is Extract<TrackEvent, { kind: "display" }> => e.kind === "display").at(-1)!;
      expect(display()).toMatchObject({ projected: [], grid: [], construction: false, report: null });
      const n = rec.recorded().length;
      useStore.getState().toggleProjected(sketch);
      expect(rec.recorded().length).toBe(n + 1);
      expect(display().projected).toEqual([sketch]);
      setDrawingLineType(1);
      expect(rec.recorded().length).toBe(n + 2);
      expect(display().construction).toBe(true);
      useStore.setState({ sketchReport: sketch });
      expect(rec.recorded().length).toBe(n + 3);
      expect(display().report).toBe(sketch);
      useStore.getState().setSketchGrid(sketch, false);
      expect(rec.recorded().length).toBe(n + 4);
      expect(display().grid).toEqual([sketch]);
      expect(eventShapeOk(display())).toBe(true);
    } finally {
      rec.dispose();
      setDrawingLineType(0);
      useStore.setState({ sketchReport: null, hiddenGrid: new Set() });
    }
    const base = { rev: 0, t: 0, kind: "display", hidden: [], origin: true, theme: "dark", snap: true } as const;
    expect(eventShapeOk(base)).toBe(true);
    expect(eventShapeOk({ ...base, projected: [5] } as never)).toBe(false);
    expect(eventShapeOk({ ...base, construction: "yes" } as never)).toBe(false);
    expect(eventShapeOk({ ...base, report: 7 } as never)).toBe(false);
    expect(eventShapeOk({ ...base, grid: [5] } as never)).toBe(false);
    expect(outLabel({ dialog: { rev: 0, t: 0, kind: "dialog", dialog: { kind: "offset", curves: [], mode: "one", distance: "2 mm", distance2: "2 mm", flip: false, chain: true } } })).toBe("the Offset dialog");
    expect(outLabel({ tool: { rev: 0, t: 0, kind: "tool", tool: "sketch.line" } })).toBe("Line");
    expect(outLabel({})).toBeNull();
  });
});

describe("a Dimension draft when a dialog opens", () => {
  // Value: protects=a dialog opened without start() (Redefine Sketch Plane from the timeline, a sketch pattern's Edit)
  // ends the tool's pending state as start() does (resetToolPending), so the Dimension tool's draft is not left drawn
  // over the dialog; fails_when=useTool's dim survives the dialog opening; why_new=TODOS.md P2 (A Dimension draft stays
  // drawn); seam=actions.openRedefine, patterns.editPatternOf, the store's dialogGen.
  it("is dropped by Redefine Sketch Plane and a pattern's Edit", async () => {
    await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [20, 0]], infer: false } }, "a line");
    const pattern = await mutated({ op: "sketch.edit", command: "sketch.pattern.rectangular", params: { entities: ["l1"], count: 2, spacing: 30 } }, "a copy beside");
    const draft = async () => {
      startTool("sketch.dimension");
      const on = screenOf([10, 0]);
      await toolClick(on.x, on.y, false);
      for (let i = 0; i < 50 && !useTool.getState().dim; i++) await new Promise((r) => setTimeout(r, 2));
      expect(useTool.getState().dim).not.toBeNull();
    };
    await draft();
    openRedefine(activeSketch()!.stepId);
    expect(useStore.getState().dialog?.kind).toBe("redefine");
    expect(useTool.getState().dim).toBeNull();
    useStore.getState().openDialog(null);
    await draft();
    expect(editPatternOf(activeSketch()!, pattern.created!.curves[0]!)).toBe(true);
    expect(useStore.getState().dialog?.kind).toBe("sketchPattern");
    expect(useTool.getState().dim).toBeNull();
  });
});
