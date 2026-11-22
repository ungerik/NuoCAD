// Where the merged sketch packages met in the sketcher UI (TODOS.md "Sketch packages: where the merged features collide"
// and "what the parallel merges left"): Select All and the Projected Geometries switch against linked reference geometry,
// the snap onto two curves' crossing, the Centre Point Arc running either way, and Coincident with a selected midpoint.
// Driven through the store over an in-process CadRuntime, as the viewport drives the tools.

import { describe, expect, it } from "vitest";
import { selectAllItems } from "../src/ui/selectAll.js";
import { useStore } from "../src/ui/store.js";
import { profileCurves } from "../src/ui/sketch/chains.js";
import { dragSnapAt } from "../src/ui/sketch/drag.js";
import { idlePoint } from "../src/ui/sketch/readout.js";
import { activeSketch, projector, startTool, toolClick, toSketch } from "../src/ui/sketch/tools.js";
import { trackPointer } from "../src/ui/sketch/TrackingOverlay.js";
import { EMPTY_TRACKING, useTracking } from "../src/ui/sketch/tracking.js";
import { pixelSize } from "../src/ui/viewport/view.js";
import { camera } from "../src/ui/viewport/camera.js";
import { connected, mutated, screenOf } from "./ui-support.js";

/** A 40 × 30 × 20 plate drawn on XY; the extrude's step. */
async function plate(): Promise<string> {
  await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
  await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "outline");
  await mutated({ op: "sketch.finish", params: {} }, "done");
  return (await mutated({ op: "solid.extrude", params: { distance: 20, name: "Plate" } }, "plate")).feature;
}

const NO_MODS = { ctrl: false, alt: false, shift: false };

describe("linked reference geometry in the sketcher UI", () => {
  // Value: protects=upstream select_all (crates/engine/src/cmd/edit.rs): in an open sketch Select All takes the sketch's
  // own curves and lone points, never a curve or point with a link, so Delete or X after it cannot remove a projection
  // or make it construction; fails_when=selectAllItems takes linked curves or a projected vertex; why_new=#28 × #27
  // collision; seam=selectAllItems.
  it("Select All leaves out projected curves and points", async () => {
    await connected();
    const extrude = await plate();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.project", params: { refs: [{ edge: { step: extrude, role: "side:l3|top" } }, { vertex: { step: extrude, role: "side:l1|side:l2|top" } }] } }, "an edge and a corner");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[5, 5], [15, 5]], infer: false, connect: false } }, "a line");
    await mutated({ op: "sketch.edit", command: "sketch.point", params: { point: [20, 20] } }, "a point");
    const snap = useStore.getState().snapshot!;
    const sk = activeSketch()!;
    const own = sk.curves.filter((c) => c.link === undefined).map((c) => c.id);
    const lone = sk.points.filter((p) => p.link === undefined && p.id !== "origin" && !sk.curves.some((c) => c.type === "line" && (c.start === p.id || c.end === p.id))).map((p) => p.id);
    expect(sk.curves.some((c) => c.link !== undefined) && sk.points.some((p) => p.link !== undefined && !sk.curves.some((c) => c.type === "line" && (c.start === p.id || c.end === p.id)))).toBe(true);
    expect(selectAllItems(snap, new Set())).toEqual([...own.map((id) => ({ kind: "skcurve", id })), ...lone.map((id) => ({ kind: "skpoint", id }))]);
  });

  // Value: protects=with Projected Geometries off, nothing in the sketcher takes hidden linked geometry: Mirror's click
  // inside a region it bounds adds nothing, a drag does not snap to (and so tie a point to) a hidden point, the alignment
  // guides do not wake on it, and the idle readout does not read its place (upstream view.rs sketch_curve_visible:
  // "geometry that is not on screen is never clickable"; sketch_cursor_readout.rs skips hidden linked points); switched
  // on, each takes it as before; fails_when=profileCurves, the drag's snap, track or idlePoint still read linked geometry
  // the switch hides; why_new=#27 × #28 collision; seam=toolClick (Mirror), dragSnapAt, trackPointer, idlePoint.
  it("takes no hidden projected geometry in Mirror's region click, the drag's snap, the guides or the readout", async () => {
    await connected();
    const extrude = await plate();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.project", params: { refs: [{ face: { step: extrude, role: "top" } }] } }, "the top face");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[50, 10], [60, 12]], infer: false, connect: false } }, "a line");
    const sk = activeSketch()!;
    const linked = sk.curves.filter((c) => c.link !== undefined).map((c) => c.id).sort();
    const corner = sk.points.find((p) => p.link !== undefined && Math.hypot(p.pos[0] - 40, p.pos[1] - 30) < 1e-6)!;
    const own = sk.curves.find((c) => c.link === undefined)! as { id: string; start: string };
    const px = pixelSize(camera.get());
    const hide = () => useStore.getState().toggleProjected(sk.stepId);
    const inside = screenOf([5, 5]);
    // A grabbed end of the own line, dragged to 2 px off the projected corner.
    const grab = { entity: own.start, from: [50, 10] as [number, number], with: [] };
    const nearCorner: [number, number] = [40 + 2 * px, 30];
    // The top edge's midpoint (20, 30) wakes a guide reference when the pointer is over it.
    const mid = screenOf([20, 30]);
    const readAt = screenOf([40 + 3 * px, 30]);
    const idle = () => idlePoint(sk, projector(sk), readAt.x, readAt.y, toSketch(sk, readAt.x, readAt.y), useStore.getState().hiddenProjected.has(sk.stepId));

    // Shown: the region click takes the projected outline, the drag snaps to the corner, the midpoint wakes, the
    // readout reads the corner.
    expect(profileCurves(sk, [5, 5])!.sort()).toEqual(linked);
    startTool("sketch.mirror");
    await toolClick(inside.x, inside.y, false);
    expect(useStore.getState().selection.map((q) => (q as { id: string }).id).sort()).toEqual(linked);
    useStore.setState({ selection: [] });
    expect(dragSnapAt(grab, nearCorner, px, NO_MODS)?.target).toEqual({ kind: "point", id: corner.id });
    useStore.getState().setTool(null);
    useTracking.setState({ tracking: EMPTY_TRACKING, guides: [] });
    trackPointer(mid.x, mid.y, NO_MODS, false);
    expect(useTracking.getState().tracking.anchor?.kind).toBe("curve");
    expect(idle()).toEqual(corner.pos);

    hide();
    try {
      expect(profileCurves(sk, [5, 5], true)).toBeNull();
      startTool("sketch.mirror");
      await toolClick(inside.x, inside.y, false);
      expect(useStore.getState().selection).toEqual([]);
      useStore.getState().setTool(null);
      expect(dragSnapAt(grab, nearCorner, px, NO_MODS)?.target).not.toEqual({ kind: "point", id: corner.id });
      useTracking.setState({ tracking: EMPTY_TRACKING, guides: [] });
      trackPointer(mid.x, mid.y, NO_MODS, false);
      expect(useTracking.getState().tracking.anchor).toBeNull();
      expect(idle()).not.toEqual(corner.pos);
    } finally {
      hide();
    }
  });
});
