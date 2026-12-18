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
import { activeSketch, endTool, preselectionCall, projector, shiftChanged, sketchPointAt, startTool, toolClick, toolMove, toSketch, useTool } from "../src/ui/sketch/tools.js";
import { midpointRings, previewPolylines } from "../src/ui/sketch/ToolOverlay.js";
import { start } from "../src/ui/actions.js";
import { curvePolyline } from "../src/ui/sketch/geom.js";
import { snapPoint, type SnapCurve, type SnapInput } from "../src/ui/sketch/snap.js";
import { trackPointer } from "../src/ui/sketch/TrackingOverlay.js";
import { EMPTY_TRACKING, useTracking } from "../src/ui/sketch/tracking.js";
import { pixelSize } from "../src/ui/viewport/view.js";
import { camera } from "../src/ui/viewport/camera.js";
import { connected, mutated, screenOf, sketchOnXY } from "./ui-support.js";

/** A 40 × 30 × 20 plate drawn on XY; the extrude's step. */
async function plate(): Promise<string> {
  await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
  await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "outline");
  await mutated({ op: "sketch.finish", params: {} }, "done");
  return (await mutated({ op: "solid.extrude", params: { distance: 20, name: "Plate" } }, "plate")).feature;
}

const NO_MODS = { ctrl: false, alt: false, shift: false };

/** The params of a call, or undefined for none. */
function paramsOf(call: unknown): unknown {
  return (call as { params?: unknown } | null)?.params;
}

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

describe("the snap onto where two curves cross (upstream 43565cd33, #4967; 53941c82e, #15387)", () => {
  // Value: protects=refine_snap's crossing snap: within 7 px of where two lines, circles or arcs cross, the pointer
  // snaps there ("X"), ahead of a line's midpoint and a point on one curve, and the point goes as "x:<a>+<b>:x,y"; Shift
  // (midpoints only) and Ctrl/Alt skip it, and a crossing that already has a point is the point's; fails_when=snapPoint
  // has no crossing case, puts it after the midpoint or "On", or takes a crossing off an arc's span; why_new=#23 × #28
  // (each named the other); seam=snapPoint.
  it("snaps to the crossing of two curves and names both", () => {
    const a: SnapCurve = { id: "l1", type: "line", a: [0, 0], b: [20, 20] };
    const b: SnapCurve = { id: "l2", type: "line", a: [0, 20], b: [20, 0] };
    const base: SnapInput = { cursor: [10.3, 10.2], px: 0.1, points: [], curves: [a, b], minor: 1, snapOn: true, suppress: false, midpointsOnly: false };
    expect(snapPoint(base)).toMatchObject({ label: "X", pos: [10, 10], ref: "x:l1+l2:10,10" });
    // Ahead of a line's midpoint as near: the crossing is l3's middle too.
    const c: SnapCurve = { id: "l3", type: "line", a: [10, 0], b: [10, 20] };
    expect(snapPoint({ ...base, cursor: [10.3, 10.4], curves: [c, a] })).toMatchObject({ label: "X", ref: "x:l3+l1:10,10" });
    // A line and a circle, and an arc whose span misses the crossing.
    const circle: SnapCurve = { id: "c1", type: "circle", center: [0, 0], r: 10 };
    const across: SnapCurve = { id: "l4", type: "line", a: [6, -20], b: [6, 20] };
    const hit = snapPoint({ ...base, cursor: [6.2, 8.1], curves: [circle, across] });
    expect(hit).toMatchObject({ label: "X", ref: "x:c1+l4:" + hit.pos[0] + "," + hit.pos[1] });
    expect(hit.pos[0]).toBeCloseTo(6, 9);
    expect(hit.pos[1]).toBeCloseTo(8, 9);
    const lowArc: SnapCurve = { id: "a1", type: "arc", center: [0, 0], r: 10, a0: Math.PI, a1: 2 * Math.PI };
    expect(snapPoint({ ...base, cursor: [6.2, 8.1], curves: [lowArc, across] }).label).not.toBe("X");
    // Out of reach (7 px), with Shift, with Ctrl/Alt, or on a point already there: no crossing.
    expect(snapPoint({ ...base, cursor: [10.8, 10] }).label).not.toBe("X");
    expect(snapPoint({ ...base, midpointsOnly: true }).label).not.toBe("X");
    expect(snapPoint({ ...base, suppress: true }).label).toBeNull();
    expect(snapPoint({ ...base, points: [{ id: "p1", pos: [10, 10] }] })).toMatchObject({ label: "Pt", ref: "p1" });
  });

  // Value: protects=upstream 53941c82e (#15387): the Point tool clicked on the crossing of two lines makes a point held on
  // both (a point-on-curve constraint on each), not a free point at their intersection; a Line drawn from a crossing
  // starts there held on both; fails_when=the tool sends [x, y] for an "x:" snap, or the snap never offers it; why_new=the
  // core took "x:" with #23 and nothing in src/ui sent it; seam=sketchPointAt, toolClick (runShape, arg).
  it("holds a point and a line's start clicked on a crossing on both curves", async () => {
    await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [20, 20]], infer: false, connect: false } }, "a");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 20], [20, 0]], infer: false, connect: false } }, "b");
    const at = screenOf([10, 10]);
    expect(sketchPointAt(activeSketch()!, at.x + 2, at.y, NO_MODS, null)).toMatchObject({ label: "X", ref: "x:l1+l2:10,10" });
    const heldOn = (point: string) => activeSketch()!.constraints.filter((k) => k.kind.kind === "point_on_curve" && k.kind.point === point).map((k) => (k.kind as { curve: string }).curve).sort();
    startTool("sketch.point");
    toolMove(at.x + 2, at.y, NO_MODS);
    await toolClick(at.x + 2, at.y, false, NO_MODS);
    const p = activeSketch()!.points.at(-1)!;
    expect(p.pos[0]).toBeCloseTo(10, 9);
    expect(p.pos[1]).toBeCloseTo(10, 9);
    expect(heldOn(p.id)).toEqual(["l1", "l2"]);
    await mutated({ op: "undo" }, "not the point");
    startTool("sketch.line");
    toolMove(at.x + 2, at.y, NO_MODS);
    await toolClick(at.x + 2, at.y, false, NO_MODS);
    const end = screenOf([30, 5]);
    toolMove(end.x, end.y, NO_MODS);
    await toolClick(end.x, end.y, false, NO_MODS);
    const line = activeSketch()!.curves.at(-1)! as { start: string };
    expect(heldOn(line.start)).toEqual(["l1", "l2"]);
  });
});

describe("the Centre Point Arc follows the cursor either way (upstream a95f30f18, #6645)", () => {
  // Value: protects=tools.rs follow_arc_turn and center_arc_sweep: after the start is placed, the way the cursor goes
  // round the centre sets the arc's direction: its preview, its live Sweep box and the arc it draws (`clockwise: true`,
  // stored reversed with `<id>.start` still at the start); round counter-clockwise it is as before; fails_when=the tool
  // previews or draws counter-clockwise whichever way the cursor went, or the turn is read from the last move alone;
  // why_new=the core took `clockwise` with #23, the tool never sent it; seam=toolMove, previewPolylines, toolClick;
  // no_claim=upstream's preference to turn it off (NuoCAD has no Preferences window; upstream's default is on).
  it("runs the way the cursor went round the centre", async () => {
    const clockwise: [number, number][] = [[7, -7], [0, -10], [-10, 0], [-7, 7]];
    for (const [path, reversed, through, sweep] of [[clockwise, true, [0, -10], -270], [[[7, 7]], false, [7.0710678118654755, 7.0710678118654755], 90]] as const) {
      await sketchOnXY();
      startTool("sketch.arc.center_point");
      const click = async (q: readonly [number, number]) => {
        const s = screenOf(q);
        toolMove(s.x, s.y, NO_MODS);
        await toolClick(s.x, s.y, false, NO_MODS);
      };
      await click([0, 0]);
      await click([10, 0]);
      for (const q of path) {
        const s = screenOf(q);
        toolMove(s.x, s.y, NO_MODS);
      }
      const top = screenOf([0, 10]);
      toolMove(top.x, top.y, NO_MODS);
      const st = useTool.getState();
      expect(Number.parseFloat(st.boxes[0]!.text)).toBeCloseTo(sweep, 6);
      const shown = previewPolylines("sketch.arc.center_point", st.pts.map((p) => p.pos), st.hover!.pos, { sides: 6, width: null, sketch: null, arcTurn: st.arcTurn })[0]!;
      expect(shown.some((q) => Math.hypot(q[0] - through[0], q[1] - through[1]) < 0.05)).toBe(true);
      await toolClick(top.x, top.y, false, NO_MODS);
      const sk = activeSketch()!;
      const arc = sk.curves.find((c) => c.type === "arc")! as { id: string; reversed: boolean; center: string };
      expect(arc.reversed).toBe(reversed);
      const startAt = sk.points.find((p) => p.id === (arc.reversed ? (arc as unknown as { end: string }).end : (arc as unknown as { start: string }).start))!.pos;
      expect(Math.hypot(startAt[0] - 10, startAt[1])).toBeLessThan(1e-6);
      const poly = curvePolyline(sk, sk.curves.find((c) => c.type === "arc")!);
      expect(poly.some((q) => Math.hypot(q[0] - through[0], q[1] - through[1]) < 0.05)).toBe(true);
      endTool();
    }
  });

  // Value: protects=an arc whose start or end point the view lacks draws nothing, as a line with a missing end does,
  // instead of throwing out of the overlay's render; fails_when=curvePolyline's missing-point guard for arcs is dropped
  // (it threw RangeError through pointById before 2026-12-18); why_new=the arc test above draws a whole arc only;
  // seam=none; no_claim=how a view comes to lack the point (a hand-trimmed view stands in for a malformed one).
  it("draws nothing for an arc whose start or end point the view lacks", async () => {
    await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.arc.center_point", params: { center: [0, 0], start: [10, 0], end: [0, 10] } }, "an arc");
    const sk = activeSketch()!;
    const arc = sk.curves.find((c) => c.type === "arc");
    if (arc?.type !== "arc") throw new Error("no arc drawn");
    expect(curvePolyline(sk, arc).length).toBeGreaterThan(2);
    for (const gone of [arc.start, arc.end]) {
      const view = { ...sk, points: sk.points.filter((p) => p.id !== gone) };
      expect(curvePolyline(view, arc)).toEqual([]);
    }
  });
});

describe("Coincident with a line's midpoint", () => {
  // Value: protects=upstream sketch_selection.rs coincident_operands (#10311): a selected line midpoint (selected with no
  // tool out) and a point or another curve, either way round, go to Coincident at once as `{midpoint: <line>}`, and the
  // line's middle lands on the other line; fails_when=preselectionCall maps a selected midpoint to nothing for Coincident
  // (the tool then waits for picks); why_new=#28 ported the selection and #23 the operand, neither joined them;
  // seam=preselectionCall, start.
  it("applies at once to a selected midpoint and a line, either way round", async () => {
    for (const reverse of [false, true]) {
      await sketchOnXY();
      await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[10, 10], [30, 20]], infer: false, connect: false } }, "l1");
      await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 40], [60, 40]], infer: false, connect: false } }, "l2");
      await mutated({ op: "sketch.edit", command: "sketch.constraint.fix", params: { entities: ["l2"] } }, "hold l2");
      const middle = { kind: "skmid" as const, id: "l1" }, line = { kind: "skcurve" as const, id: "l2" };
      const sel = reverse ? [line, middle] : [middle, line];
      expect(paramsOf(preselectionCall("sketch.constraint.coincident", sel))).toEqual(reverse ? { a: "l2", b: { midpoint: "l1" } } : { a: { midpoint: "l1" }, b: "l2" });
      useStore.setState({ selection: sel });
      await start("sketch.constraint.coincident");
      const sk = activeSketch()!;
      const l1 = sk.curves.find((c) => c.id === "l1")! as { start: string; end: string };
      const y = (id: string) => sk.points.find((p) => p.id === id)!.pos[1];
      expect((y(l1.start) + y(l1.end)) / 2).toBeCloseTo(40, 6);
      expect(useStore.getState().tool).toBeNull();
    }
    // A midpoint and a point too; the same midpoint twice is no pair.
    expect(paramsOf(preselectionCall("sketch.constraint.coincident", [{ kind: "skpoint", id: "p1" }, { kind: "skmid", id: "l1" }]))).toEqual({ a: "p1", b: { midpoint: "l1" } });
    expect(preselectionCall("sketch.constraint.coincident", [{ kind: "skmid", id: "l1" }, { kind: "skmid", id: "l1" }])).toBeNull();
  });

  // Value: protects=the Coincident tool's Shift midpoint behaves as Horizontal/Vertical's: Shift pressed with the pointer
  // still offers the midpoint under it at once (keys.ts calls shiftChanged), and the overlay rings the offered midpoint
  // and a midpoint already picked; fails_when=shiftChanged answers only Horizontal/Vertical, or midpointRings leaves
  // Coincident out (no ring on the first pick); why_new=TODOS.md P2 "Coincident with a midpoint selected without a tool";
  // seam=shiftChanged, midpointRings; no_claim=the SVG drawing itself (no DOM lane).
  it("offers a midpoint when Shift goes down and rings the one picked", async () => {
    await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [20, 0]], infer: false, connect: false } }, "l1");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 10], [20, 10]], infer: false, connect: false } }, "l2");
    startTool("sketch.constraint.coincident");
    const near = screenOf([10.2, 0]);
    toolMove(near.x, near.y, NO_MODS);
    expect(useTool.getState().hoverMid).toBeNull();
    shiftChanged(true);
    expect(useTool.getState().hoverMid).toMatchObject({ line: "l1", at: [10, 0] });
    expect(useTool.getState().hover?.label).toBe("Midpoint");
    expect(midpointRings("sketch.constraint.coincident", useTool.getState(), activeSketch()!).offered).toEqual([10, 0]);
    await toolClick(near.x, near.y, false, { ...NO_MODS, shift: true });
    expect(useTool.getState().picks).toEqual(["mid:l1"]);
    expect(midpointRings("sketch.constraint.coincident", useTool.getState(), activeSketch()!).picked).toEqual([[10, 0]]);
    shiftChanged(false);
    expect(useTool.getState().hoverMid).toBeNull();
    endTool();
  });
});
