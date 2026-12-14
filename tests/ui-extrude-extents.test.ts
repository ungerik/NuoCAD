// The Extrude dialog's extents (ui-egui dialogs_dense.rs Extrude: Direction, Extent Type, To Object and To Offset,
// Extent Type 2 and Distance 2, Taper Angle and Taper Angle 2; dialogs.rs apply; canvas.rs's All, To Object and second
// arrows, at 0d753a903ace19a2d8c0ddee6f98d845df70b223), through the app's store over an in-process runtime: the fields
// fill the call upstream's dialog sends, OK lands it, Edit Extrude reads it back, and the arrows stand where the extents
// reach.

import { describe, expect, it } from "vitest";
import { start } from "../src/ui/actions.js";
import { extrudeCall } from "../src/ui/dialogs/calls.js";
import { draggedToOffset, extrudeArrow, extrudeDialogSketch, reversedByDoubleClick, secondArrow, type ExtrudeDialog } from "../src/ui/dialogs/extrudeArrow.js";
import { editFeature } from "../src/ui/shell/Browser.js";
import { parseLength } from "../src/ui/sketch/snap.js";
import { useStore } from "../src/ui/store.js";
import type { OpCall } from "../src/runtime/protocol.js";
import { connected, mutated } from "./ui-support.js";

/** A 40 × 30 box 20 high (step `box`), then a sketch with a circle of radius 5 at `center` on XY, finished. */
async function boxAndCircle(center: [number, number]): Promise<string> {
  await connected();
  await mutated({ op: "sketch.create", params: { plane: "XY" } }, "the box's sketch");
  await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "the outline");
  await mutated({ op: "sketch.finish", params: {} }, "done");
  const box = (await mutated({ op: "solid.extrude", params: { distance: 20, name: "Box" } }, "the box")).feature;
  await mutated({ op: "sketch.create", params: { plane: "XY" } }, "the circle's sketch");
  await mutated({ op: "sketch.edit", command: "sketch.circle.center", params: { center, radius: 5 } }, "a circle");
  await mutated({ op: "sketch.finish", params: {} }, "done");
  return box;
}

const dialog = (): ExtrudeDialog => {
  const d = useStore.getState().dialog;
  expect(d?.kind).toBe("extrude");
  return d as ExtrudeDialog;
};
const body = (name: string) => useStore.getState().snapshot!.state.bodies.find((b) => b.name === name)!.measures;
const HOLE = Math.PI * 25;
/** The body the last extrude made (the design's last body). */
const newest = () => useStore.getState().snapshot!.state.bodies.at(-1)!.measures;
const sketchOf = (d: ExtrudeDialog) => {
  const s = useStore.getState();
  return extrudeDialogSketch(d, s.snapshot!.sketches, s.snapshot!.steps);
};

describe("the Extrude dialog's extents", () => {
  // Value: protects=Extent Type All sends upstream's through_all: true and lands a hole through the box; the arrow stands
  // at Through All's reach (20 × 1.02 + 1 over a 20 mm box) and a drag of it turns the extent into a Distance; Edit
  // Extrude reads All back; fails_when=All sends a distance, the arrow shows the stale Distance, or the edit opens as a
  // Distance; why_new=Extent Type was a disabled select; seam=calls extrudeCall and extrudeExtentFields, extrudeArrow;
  // no_claim=the drag's pixels (extrude-arrow.test.ts covers dragTo).
  it("sends All, draws its arrow at the reach, and reads it back", async () => {
    await boxAndCircle([20, 15]);
    await start("solid.extrude");
    useStore.getState().patchDialog({ extent: "all", operation: "cut" });
    const call = extrudeCall(dialog()) as Extract<OpCall, { op: "solid.extrude" }>;
    expect(call.params).toMatchObject({ through_all: true, operation: "cut" });
    expect(call.params.distance).toBeUndefined();
    const geom = extrudeArrow(dialog(), sketchOf(dialog()), parseLength, { bodies: useStore.getState().snapshot!.state.bodies.map((b) => b.measures.bbox) })!;
    expect(geom.kind).toBe("all");
    expect(geom.length).toBeCloseTo(20 * 1.02 + 1, 9);
    const cut = await mutated(call, "a hole through");
    expect(body("Box").volume_mm3).toBeCloseTo(40 * 30 * 20 - HOLE * 20, 6);
    useStore.getState().openDialog(null);
    await editFeature(cut.feature);
    expect(dialog()).toMatchObject({ extent: "all", held: ["through_all"], editing: cut.feature });
    useStore.getState().patchDialog({ extent: "distance", distance: "5 mm" });
    expect(extrudeCall(dialog())).toMatchObject({ op: "amend", params: { distance: 5, through_all: null } });
  });

  // Value: protects=To Object sends the picked face by its step and role plus To Offset, the arrow reaches the face's
  // level plus the offset and a drag of it writes To Offset (the face stays), and the edit reads the face back;
  // fails_when=To Object sends a point, the arrow ignores the offset, or a drag moves the distance; why_new=To Object was
  // not offered; seam=calls extrudeCall, extrudeArrow's "to" kind, draggedToOffset; no_claim=the canvas click itself
  // (Viewport's pickTo branch uses faceRef as Emboss's Target Face does).
  it("sends To Object and To Offset, and drags To Offset", async () => {
    const box = await boxAndCircle([60, 15]);
    await start("solid.extrude");
    // As the Extent Type select sets it: To Object becomes the active input until an object is picked.
    useStore.getState().patchDialog({ extent: "to", pickTo: true });
    expect(extrudeCall(dialog())).toMatch(/select the To object/);
    useStore.getState().patchDialog({ to: { ref: { face: { step: box, role: "top" } }, label: "Face top" }, pickTo: false, toOffset: "5 mm" });
    const call = extrudeCall(dialog()) as Extract<OpCall, { op: "solid.extrude" }>;
    expect(call.params).toMatchObject({ to: { face: { step: box, role: "top" } }, to_offset: 5 });
    expect(call.params.direction).toBeUndefined();
    const geom = extrudeArrow(dialog(), sketchOf(dialog()), parseLength, { bodies: [], toPoint: [20, 15, 20] })!;
    expect(geom).toMatchObject({ kind: "to", level: 20, length: 25 });
    expect(draggedToOffset(geom, "32 mm")).toBe("12 mm");
    expect(reversedByDoubleClick(dialog())).toBeNull(); // To Object runs toward its object
    const post = await mutated(call, "a post past the box's top");
    expect(newest().bbox.max[2]).toBeCloseTo(25, 9);
    useStore.getState().openDialog(null);
    await editFeature(post.feature);
    expect(dialog()).toMatchObject({ extent: "to", to: { ref: { face: { step: box, role: "top" } } }, toOffset: "5 mm" });
  });

  // Value: protects=Two Sides sends distance2 (and through_all2 for Extent Type 2 All), Taper Angle and Taper Angle 2
  // go as taper and taper2, the second arrow stands the other way from the first (turned with Reverse Direction), and
  // Symmetric refuses To Object in the dialog; fails_when=the second side goes the first side's way, taper2 goes without
  // a Distance second side, or an empty taper is sent as 0; why_new=Two Sides and the tapers were not offered;
  // seam=calls extrudeCall, secondArrow; no_claim=upstream's taper handle on the canvas (not ported).
  it("sends Two Sides and the tapers, and draws the second arrow the other way", async () => {
    await boxAndCircle([60, 15]);
    await start("solid.extrude");
    useStore.getState().patchDialog({ direction: "two", distance: "20 mm", distance2: "10 mm", taper: "5 deg", taper2: "" });
    let call = extrudeCall(dialog()) as Extract<OpCall, { op: "solid.extrude" }>;
    expect(call.params).toMatchObject({ distance: 20, distance2: 10, taper: 5 });
    expect(call.params.taper2).toBeUndefined();
    useStore.getState().patchDialog({ taper2: "-3" });
    expect((extrudeCall(dialog()) as Extract<OpCall, { op: "solid.extrude" }>).params.taper2).toBe(-3);
    const first = extrudeArrow(dialog(), sketchOf(dialog()), parseLength)!;
    const second = secondArrow(dialog(), first, sketchOf(dialog()), parseLength)!;
    expect(second.n).toEqual([-0, -0, -1]);
    expect(second.length).toBe(10);
    useStore.getState().patchDialog({ reverse: true });
    const turned = secondArrow(dialog(), extrudeArrow(dialog(), sketchOf(dialog()), parseLength)!, sketchOf(dialog()), parseLength)!;
    expect(turned.n).toEqual([0, 0, 1]);
    useStore.getState().patchDialog({ reverse: false, extent2: "all", taper: "", taper2: "" });
    call = extrudeCall(dialog()) as Extract<OpCall, { op: "solid.extrude" }>;
    expect(call.params).toMatchObject({ distance: 20, through_all2: true });
    expect(call.params.distance2).toBeUndefined();
    useStore.getState().patchDialog({ extent2: "distance", taper: "4 deg" });
    const two = await mutated(extrudeCall(dialog()) as OpCall, "two sides");
    expect(newest().bbox.min[2]).toBeCloseTo(-10, 9);
    useStore.getState().openDialog(null);
    await editFeature(two.feature);
    expect(dialog()).toMatchObject({ direction: "two", distance2: "10 mm", taper: "4 deg", held: ["distance2", "taper"] });
    useStore.getState().patchDialog({ direction: "symmetric", extent: "to" });
    expect(extrudeCall(dialog())).toMatch(/To Object runs one way/);
  });
});
