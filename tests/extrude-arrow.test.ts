// The Extrude dialog's arrow on the canvas and its value box (src/ui/dialogs/extrudeArrow.ts, ported from ui-egui
// canvas.rs at solidcraft 578451de): the snap step and the lengths a drag writes, against upstream's own test values;
// where the value box goes; and the arrow dragged through the store as a person drags it in the app, each extrude it
// makes checked against the recorded session tests/sessions/extrude-arrow.calls.json, which replays them.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { start } from "../src/ui/actions.js";
import { extrudeCall } from "../src/ui/dialogs/calls.js";
import { dialogKeyAction } from "../src/ui/dialogs/Dialogs.js";
import { arrowOnScreen, clearOfDialog, draggedDistance, dragTo, extrudeArrow, extrudeDialogSketch, formatDragLength, formatModelLength, pressGap, reversedByDoubleClick, snapStep, valueBoxRect, type ArrowGeometry, type ExtrudeDialog } from "../src/ui/dialogs/extrudeArrow.js";
import { editFeature } from "../src/ui/shell/Browser.js";
import { parseLength } from "../src/ui/sketch/snap.js";
import { useStore } from "../src/ui/store.js";
import { add, camera, DEFAULT_CAMERA } from "../src/ui/viewport/camera.js";
import { project, syncCamera } from "../src/ui/viewport/view.js";
import type { OpResult, SketchView } from "../src/ops/cadops.js";
import type { OpCall } from "../src/runtime/protocol.js";
import type { CallsFile, RecordedCall } from "../src/runtime/record.js";
import { connected, mutated } from "./ui-support.js";

const SESSION = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, "sessions/extrude-arrow.calls.json"), "utf8")) as CallsFile & { calls: readonly RecordedCall[] }; // mutations only

function dialog(): ExtrudeDialog {
  const d = useStore.getState().dialog;
  if (d?.kind !== "extrude") throw new Error(`no Extrude dialog open (${d?.kind ?? "none"})`);
  return d;
}

/** The open Extrude dialog's arrow, as the canvas draws it. */
function arrow(): ArrowGeometry {
  const s = useStore.getState();
  const d = dialog();
  const g = extrudeArrow(d, extrudeDialogSketch(d, s.snapshot!.sketches, s.snapshot!.steps), parseLength);
  if (!g) throw new Error("the dialog shows no arrow");
  return g;
}

/** The screen point `mm` along the open dialog's arrow (extrude_edit_tests.rs on_arrow). */
function onArrow(mm: number): { x: number; y: number } {
  const g = arrow();
  return project(add(g.base, g.n, mm));
}

/** A drag of the arrow from one screen point to another, as the overlay runs it: the press keeps its gap, the move
 *  writes the Distance. */
function dragArrow(from: { x: number; y: number }, to: { x: number; y: number }, free = false): string {
  const g = arrow();
  const text = dragTo(g, pressGap(g, from), to, free);
  if (text === null) throw new Error("nothing to drag");
  useStore.getState().patchDialog({ distance: text });
  return text;
}

function distance(): number {
  return parseLength(dialog().distance)!;
}

function bodyTop(index: number): number {
  return useStore.getState().snapshot!.state.bodies[index]!.measures.bbox.max[2];
}

describe("extrude arrow: steps, lengths and the value box's place", () => {
  // Value: protects=upstream's round drag steps and the text a drag writes (#9035: a snapped value never shows its
  // floating-point residue, and keeps as many places as the step needs); fails_when=a drag writes 1.2000000000000002 or
  // a coarser text than the step; seam=none; no_claim=other design units (NuoCAD is mm only).
  it("snaps to 1, 2 or 5 times a power of ten and writes the snapped length (canvas.rs snapping_steps_and_formatting)", () => {
    expect(snapStep(40)).toBe(1);
    expect(snapStep(100)).toBe(2);
    expect(snapStep(4)).toBe(0.1);
    expect(snapStep(24)).toBe(0.5); // the default camera 60 mm out
    expect(formatModelLength(12)).toBe("12 mm");
    expect(formatModelLength(-2.5)).toBe("-2.5 mm");
    expect(formatModelLength(-0.0001)).toBe("-0.0001 mm");
    const noisy = Math.round(1.2 / 0.2) * 0.2;
    expect(String(noisy)).not.toBe("1.2");
    expect(formatDragLength(noisy, 0.2)).toBe("1.20 mm");
    expect(formatDragLength(noisy, 0.2, 1)).toBe("1.2 mm");
    expect(formatDragLength(0.35, 0.05)).toBe("0.35 mm"); // a fine step keeps its places
  });

  // Value: protects=a snapped drag exactly half a step past a round value going away from zero either way, as Rust's
  // f64::round in drag_arrow_to does; fails_when=a negative half step rounds toward zero (Math.round: -7.25 at 0.5 gives
  // -7.00); why_new=only positive and non-midpoint drags were tested; seam=none; no_claim=none beyond protects.
  it("rounds a drag's half step away from zero, through the profile plane too", () => {
    const one = { symmetric: false };
    expect(draggedDistance(one, 7.25, 0.5, false)).toBe("7.50 mm");
    expect(draggedDistance(one, -7.25, 0.5, false)).toBe("-7.50 mm");
    expect(draggedDistance(one, -7.2, 0.5, false)).toBe("-7.00 mm");
    expect(draggedDistance({ symmetric: true }, -3.25, 0.5, false)).toBe("-7.00 mm"); // the half -3.5, doubled
  });

  // Value: protects=points inside an edge two picked regions share staying out of the arrow's base, as they are off
  // upstream's merged outline (merge_regions); fails_when=a shared bent edge pulls the base towards it (10.25 instead of
  // 10 here); why_new=the store test picks regions that share no edge; seam=none; no_claim=the shared edge's ends (this
  // shape is symmetric, so dropping them gives 10 too), upstream's rejoining of collinear sides at those ends, an island
  // cancelled against its hole, and upstream's 0.01 mm resampling of the merged outline.
  it("stands the arrow on the merged outline of regions that share an edge", () => {
    const region = (outer: [number, number][], name: string) => ({ outer, holes: [], curves: [], pick: { curves: [name] }, material: true, area: 1 });
    // Two regions meeting along a bent edge (10,0) - (11,3) - (11,7) - (10,10); merged they are the rectangle 20 x 10.
    const left = region([[0, 0], [10, 0], [11, 3], [11, 7], [10, 10], [0, 10]], "a");
    const right = region([[10, 0], [20, 0], [20, 10], [10, 10], [11, 7], [11, 3]], "b");
    const sk = { stepId: "s", frame: { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] }, profiles: [left, right] } as unknown as SketchView;
    const dialog = (picks: string[]): ExtrudeDialog => ({ kind: "extrude", sketch: "s", distance: "10 mm", direction: "one", reverse: false, profiles: picks.map((c) => ({ curves: [c] })) });
    const base = (picks: string[]) => extrudeArrow(dialog(picks), sk, parseLength)!.base.map((v) => Math.round(v * 1e9) / 1e9);
    expect(base(["a", "b"])).toEqual([10, 5, 0]); // the bent edge's two inner points left out
    expect(base(["a"])).toEqual([42 / 6, 5, 0]); // one region alone keeps its whole outline
  });

  // Value: protects=#6608 and #18722, the value box never covering the command window and never leaving the drawing
  // area; fails_when=the box stays on the dialog, changes size or ends outside the view; seam=none.
  it("keeps the value box clear of the command window and inside the view (canvas.rs a_value_box_moves_out_of_the_command_window)", () => {
    const dlg = { left: 700, top: 200, width: 280, height: 300 };
    const view = { left: 0, top: 0, width: 1000, height: 700 };
    const onWindow = { left: 800, top: 350, width: 140, height: 24 };
    const kept = clearOfDialog(onWindow, dlg, view);
    expect(kept.left + kept.width <= dlg.left || kept.top + kept.height <= dlg.top || kept.top >= dlg.top + dlg.height).toBe(true);
    expect([kept.width, kept.height]).toEqual([140, 24]);
    const clear = { left: 100, top: 100, width: 140, height: 24 };
    expect(clearOfDialog(clear, dlg, view)).toEqual(clear);
    const inner = { left: 100, top: 40, width: 1000, height: 700 };
    for (const [left, top] of [[5000, 3000], [-900, -400], [1050, 300], [300, 735]] as const) {
      const r = clearOfDialog({ left, top, width: 140, height: 24 }, null, inner);
      expect(r.left >= 100 && r.top >= 40 && r.left + r.width <= 1100 && r.top + r.height <= 740, `${left},${top}`).toBe(true);
    }
    // Beside the tip at +(14, −12); with no arrow (the distance does not read) at +(16, −30) from the base.
    expect(valueBoxRect({ x: 300, y: 200 }, { x: 300, y: 300 }, { width: 120, height: 26 }, null, view)).toEqual({ left: 314, top: 188, width: 120, height: 26 });
    expect(valueBoxRect(null, { x: 300, y: 300 }, { width: 120, height: 26 }, null, view)).toEqual({ left: 316, top: 270, width: 120, height: 26 });
  });

  // Value: protects=Enter applying and Esc cancelling from the canvas box, as from the dialog's own Distance field;
  // fails_when=Enter typed in the canvas box is lost; seam=Dialogs.tsx dialogKeyAction.
  it("lets Enter apply and Esc cancel from the canvas value box", () => {
    const g = globalThis as { document?: unknown };
    const saved = g.document;
    g.document = { body: {} }; // stand-in elements: no DOM in the unit lane
    try {
      const dlg = { contains: () => false } as unknown as Element;
      const box = { tagName: "INPUT", closest: (sel: string) => (sel === ".canvas-value" ? {} : null) } as unknown as Element;
      const elsewhere = { tagName: "INPUT", closest: () => null } as unknown as Element;
      expect(dialogKeyAction("Enter", box, dlg, false)).toBe("apply");
      expect(dialogKeyAction("Escape", box, dlg, false)).toBe("cancel");
      expect(dialogKeyAction("Enter", elsewhere, dlg, false)).toBeNull();
    } finally {
      g.document = saved;
    }
  });
});

describe("extrude arrow: dragged in the app", () => {
  // Value: protects=the drag's snapping and the free drag with Ctrl/Cmd or Alt, and that looking straight down the arrow
  // drags nothing; fails_when=a drag writes the pointer's raw distance unsnapped, or a top view jumps the value;
  // seam=view.ts rayAt and project at the live camera.
  it("snaps a drag to the zoom's step, and not with Ctrl/Cmd or Alt", async () => {
    await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [10, 10] } }, "a square");
    await start("solid.extrude");
    const g = arrow();
    expect(g.base.map((v) => Math.round(v * 1e9) / 1e9)).toEqual([5, 5, 0]); // the middle of the square
    expect(g.n).toEqual([0, 0, 1]);
    expect(g.length).toBe(10);
    expect(dragArrow(onArrow(10), onArrow(12.3))).toBe("12.50 mm"); // the step at 60 mm out is 0.5 mm
    expect(distance()).toBe(12.5);
    dragArrow(onArrow(12.5), onArrow(12.3), true);
    expect(distance()).toBeCloseTo(12.3, 6);
    // A short distance still shows a 40 px arrow, and its tip still drags.
    useStore.getState().patchDialog({ distance: "0.5 mm" });
    const { bs, ts } = arrowOnScreen(arrow());
    expect(Math.hypot(ts!.x - bs.x, ts!.y - bs.y)).toBeGreaterThan(30);
    // Value: protects=a short negative distance's 40 px stub pointing the way the extrude goes (drag_arrow_to's tip keeps
    // the sign); fails_when=drawnLength drops the sign, so the stub points up and a press at its tip jumps the value
    // positive; seam=none; no_claim=none beyond protects.
    useStore.getState().patchDialog({ distance: "-0.5 mm" });
    const short = arrowOnScreen(arrow());
    const up = onArrow(1);
    expect(Math.hypot(short.ts!.x - short.bs.x, short.ts!.y - short.bs.y)).toBeGreaterThan(30);
    expect((short.ts!.x - short.bs.x) * (up.x - short.bs.x) + (short.ts!.y - short.bs.y) * (up.y - short.bs.y)).toBeLessThan(0);
    // Straight down the arrow (a top view) there is nothing to drag.
    camera.set({ ...DEFAULT_CAMERA, distance: 60, yaw: 0, pitch: Math.PI / 2 });
    syncCamera(camera.get());
    expect(dragTo(arrow(), 0, { x: 400, y: 300 }, false)).toBeNull();
  });

  // Value: protects=the arrow standing on the picked regions only, and no arrow before a pick (canvas.rs anchor);
  // fails_when=the pick filter goes, so the arrow stands between all the sketch's regions or shows with none picked;
  // seam=none; no_claim=regions sharing an edge (each corner once; upstream merges them first).
  it("stands the arrow on the middle of the picked regions only", async () => {
    await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [10, 10] } }, "a square");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [20, 0], p1: [30, 10] } }, "a second square");
    await start("solid.extrude");
    const s = useStore.getState();
    const sk = extrudeDialogSketch(dialog(), s.snapshot!.sketches, s.snapshot!.steps)!;
    expect(sk.profiles.length).toBe(2);
    // Two regions: none is picked by default, and there is no arrow until one is.
    expect(dialog().profiles).toEqual([]);
    expect(extrudeArrow(dialog(), sk, parseLength)).toBeNull();
    const right = sk.profiles.find((p) => p.outer.every(([x]) => x >= 20))!;
    const round = (v: readonly number[]) => v.map((x) => Math.round(x * 1e9) / 1e9);
    useStore.getState().patchDialog({ profiles: [right.pick] });
    expect(round(arrow().base)).toEqual([25, 5, 0]);
    useStore.getState().patchDialog({ profiles: sk.profiles.map((p) => p.pick) });
    expect(round(arrow().base)).toEqual([15, 5, 0]);
  });

  // Value: protects=the whole flow a person has with the arrow, each extrude it makes being what the recorded session
  // replays: a stem drag keeping its gap (#1740), a drag through the profile plane extruding the other way, Symmetric's
  // half arrow, the double-click reversal (#17402), and an edit by the arrow amending the step; fails_when=the dialog
  // sends another call than the session holds, or a body is not where the drag put it; seam=calls.ts extrudeCall.
  it("drags the arrow as the recorded session extrude-arrow replays", async () => {
    await connected();
    const results: OpResult[] = [];
    const resolve = (v: unknown): unknown => {
      if (typeof v === "string" && /^\$\d+$/.test(v)) return results[Number(v.slice(1))]!.feature;
      if (Array.isArray(v)) return v.map(resolve);
      if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, resolve(x)]));
      return v;
    };
    const play = async (i: number) => (results[i] = await mutated(resolve(SESSION.calls[i]!.call) as OpCall, SESSION.calls[i]!.intent));
    /** OK on the open dialog: its call must be call `i` of the session. */
    const ok = async (i: number) => {
      const call = extrudeCall(dialog());
      expect(call).toEqual(resolve(SESSION.calls[i]!.call));
      results[i] = await mutated(call as OpCall, SESSION.calls[i]!.intent);
      useStore.getState().openDialog(null);
    };

    for (const i of [0, 1, 2]) await play(i);
    await start("solid.extrude");
    expect(distance()).toBe(10);
    // Pressed 4 mm along the 10 mm arrow and moved to 9 mm: it grows by the 5 mm the pointer moved.
    dragArrow(onArrow(4), onArrow(9));
    expect(distance()).toBe(15);
    await ok(3);
    expect(bodyTop(0)).toBeCloseTo(15, 9);

    for (const i of [4, 5, 6]) await play(i);
    await start("solid.extrude");
    // Through the profile plane: the distance turns negative and the extrude goes the other way.
    expect(dragArrow(onArrow(10), onArrow(-7.4))).toBe("-7.50 mm");
    await ok(7);
    expect(useStore.getState().snapshot!.state.bodies[1]!.measures.bbox.min[2]).toBeCloseTo(-7.5, 9);

    for (const i of [8, 9, 10]) await play(i);
    await start("solid.extrude");
    useStore.getState().patchDialog({ direction: "symmetric" });
    // Symmetric: an arrow each way, each half the distance; the half dragged to 6 mm makes 12 mm in all.
    expect(arrow().length).toBe(5);
    const { bs, back } = arrowOnScreen(arrow());
    const below = onArrow(-5);
    expect(Math.hypot(back!.x - below.x, back!.y - below.y)).toBeLessThan(1e-6);
    expect(bs).toEqual(onArrow(0));
    expect(reversedByDoubleClick(dialog())).toBeNull(); // Symmetric has no direction to reverse
    // Value: protects=a free Symmetric drag writing its doubled half as a snapped-format length, as upstream's draw does
    // (format_len_drag either way); fails_when=the free path writes formatModelLength's every digit for Symmetric too;
    // seam=none; no_claim=the free value's own precision (the next drag overwrites it).
    expect(dragArrow(onArrow(5), onArrow(6.123), true)).toMatch(/^12\.2[45] mm$/);
    useStore.getState().patchDialog({ distance: "10 mm" });
    expect(dragArrow(onArrow(5), onArrow(6))).toBe("12.00 mm");
    await ok(11);

    for (const i of [12, 13, 14]) await play(i);
    await start("solid.extrude");
    // A double-click on the arrow reverses it, as Reverse Direction does, and keeps the distance.
    useStore.getState().patchDialog(reversedByDoubleClick(dialog())!);
    expect(dialog().reverse).toBe(true);
    expect(arrow().n).toEqual([-0, -0, -1]);
    expect(distance()).toBe(10);
    dragArrow(onArrow(10), onArrow(8));
    await ok(15);
    expect(useStore.getState().snapshot!.state.bodies[3]!.measures.bbox.min[2]).toBeCloseTo(-8, 9);

    // Editing the first extrude shows its arrow at its distance; dragged to 20 mm it amends the step.
    await editFeature(results[3]!.feature);
    expect(dialog().editing).toBe(results[3]!.feature);
    expect(arrow().length).toBe(15);
    dragArrow(onArrow(15), onArrow(20.2));
    await ok(16);
    expect(bodyTop(0)).toBeCloseTo(20, 9);
    expect(results.length).toBe(SESSION.calls.length);
  });
});
