// Move/Copy Sketch Entities in the app (src/ui/dialogs/sketchMove.ts, SketchMoveDialog.tsx, sketch/moveDialog.ts,
// ported from ui-egui sketch_modify_ui.rs Mod::Move at solidcraft b01cd951): the dialog Move opens on the selection,
// clicks in the sketch filling its inputs, the call it sends, and the moves a person makes in it checked against the
// recorded session tests/sessions/sketch-move-copy.calls.json, which replays them.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { OpResult, SketchView } from "../src/ops/cadops.js";
import type { OpCall } from "../src/runtime/protocol.js";
import type { CallsFile, RecordedCall } from "../src/runtime/record.js";
import { start } from "../src/ui/actions.js";
import { anchorDragTarget, anchorOnGrid, anchorOnLine, anchorStep, clearCenter, dragStart, exactLength, moveCall, newMoveDialog, pickIntoMove, placeAnchor, placed, poseOf, shownLines, translateDrag, turnBetween, turnDrag, typeAnchor, withAnchor, type Pose, type SketchMoveDialogState } from "../src/ui/dialogs/sketchMove.js";
import { sketchMoveClick } from "../src/ui/sketch/moveDialog.js";
import { activeSketch } from "../src/ui/sketch/tools.js";
import { useStore } from "../src/ui/store.js";
import { connected, mutated, screenOf, sketchOnXY } from "./ui-support.js";

const SESSION = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, "sessions/sketch-move-copy.calls.json"), "utf8")) as CallsFile & { calls: readonly RecordedCall[] };

function dialog(): SketchMoveDialogState {
  const d = useStore.getState().dialog;
  if (d?.kind !== "sketchMove") throw new Error(`no Move/Copy dialog open (${d?.kind ?? "none"})`);
  return d;
}

/** A click on the sketch point at `p` (sketch coordinates), as the viewport sends it. */
function clickAt(p: readonly [number, number]): void {
  const s = screenOf(p);
  sketchMoveClick(activeSketch()!, s.x, s.y);
}

/** The id of the open sketch's point at `p`. */
function pointAt(p: readonly [number, number]): string {
  const q = activeSketch()!.points.find((x) => Math.hypot(x.pos[0] - p[0], x.pos[1] - p[1]) < 1e-6);
  if (!q) throw new Error(`no point at ${p}`);
  return q.id;
}

const posOf = (sk: SketchView, id: string) => sk.points.find((q) => q.id === id)!.pos;

describe("the Move/Copy dialog", () => {
  // Value: protects=upstream's Move/Copy window (sketch_modify_ui.rs start, rows): Move opens a dialog on the
  // selection, with Center the next input to fill, and with nothing selected Entities; fails_when=Move starts the old
  // two-click tool, keeps the selection lit beside the dialog's own picks, opens on Center with no entities, or its
  // Cancel loses the selection it took; seam=actions.ts start.
  it("opens on the selection", async () => {
    await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.circle.center", params: { center: [10, 10], radius: 5 } }, "a circle");
    useStore.setState({ selection: [{ kind: "skcurve", id: "c1" }] });
    await start("sketch.move");
    expect(useStore.getState().tool).toBeNull();
    expect(dialog()).toMatchObject({ entities: ["c1"], input: 1, x: "0 mm", y: "0 mm", angle: "0 deg", copy: false, center: null });
    expect(useStore.getState().selection).toEqual([]);
    // Cancel puts back the selection the dialog took (dialogs.rs restore_preselection), as the other pick dialogs do.
    useStore.getState().cancelDialog();
    expect(useStore.getState().selection).toEqual([{ kind: "skcurve", id: "c1" }]);
    useStore.setState({ selection: [] });
    await start("sketch.move");
    expect(dialog()).toMatchObject({ entities: [], input: 0 });
  });

  // Value: protects=the call the dialog sends (sketch_modify_ui.rs commands, Mod::Move): the move always, the turn with
  // the pivot the handles show (the middle of the entities, or the Center point by its id), copy only when asked, and
  // the refusals while nothing is picked, a field does not read or nothing moves; fails_when=a turn goes about the
  // sketch origin, an empty field refuses, or a still move is sent; seam=sketchMove.ts moveCall.
  it("sends the move, the turn about the pivot and Create Copy", async () => {
    await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [20, 10] } }, "a rectangle");
    const sk = activeSketch()!;
    const d = newMoveDialog(["l1", "l2", "l3", "l4"]);
    expect(moveCall({ ...d, entities: [] }, sk)).toBe("Select the sketch curves or points to move first");
    expect(moveCall(d, sk)).toBe("Type a distance or an angle to move by");
    expect(moveCall({ ...d, x: "five" }, sk)).toMatch(/^X Distance must be a length/);
    expect(moveCall({ ...d, angle: "a lot" }, sk)).toMatch(/^Angle must be a number of degrees/);
    expect(moveCall({ ...d, x: "5", y: "" }, sk)).toEqual({ op: "sketch.edit", command: "sketch.move", params: { entities: ["l1", "l2", "l3", "l4"], translate: [5, 0] } });
    expect(moveCall({ ...d, angle: "90 deg", copy: true }, sk)).toEqual({ op: "sketch.edit", command: "sketch.move", params: { entities: ["l1", "l2", "l3", "l4"], translate: [0, 0], angle: 90, center: [10, 5], copy: true } });
    expect(moveCall({ ...d, angle: "-30", center: { point: "p1" } }, sk)).toMatchObject({ params: { angle: -30, center: "p1" } });
  });

  // Value: protects=the pose's anchor rule (sketch_move_ui.rs Pose::with_anchor, 7e99baf300): a new pivot changes the
  // move so that nothing staged moves, whatever the turn; fails_when=a Center picked after a turn swings the staged
  // geometry about the new point; seam=sketchMove.ts withAnchor.
  it("keeps the staged geometry when the pivot moves", () => {
    const p: Pose = { c: [3, -2], t: [7, 4], a: 37 };
    const q = withAnchor(p, [-5, 11]);
    expect(q.a).toBe(37);
    expect(q.c[0] + q.t[0]).toBeCloseTo(-5, 12);
    expect(q.c[1] + q.t[1]).toBeCloseTo(11, 12);
    for (const r of [[0, 0], [12, -3], [-8, 20]] as const) {
      const [a, b] = [placed(p, r), placed(q, r)];
      expect(b[0]).toBeCloseTo(a[0], 9);
      expect(b[1]).toBeCloseTo(a[1], 9);
    }
    // With no turn the pivot is free: the move stays.
    expect(withAnchor({ c: [1, 1], t: [2, 3], a: 0 }, [10, 10]).t).toEqual([2, 3]);
  });

  // Value: protects=a Center point picked after an Angle is typed: the point becomes the pivot `sketch.move` gets and
  // the distances change so that nothing staged moves; fails_when=the staged geometry jumps when the Center is
  // picked (the move was the one for withAnchor's pivot, not the picked point); seam=sketchMove.ts pickIntoMove,
  // aboutPivot.
  it("keeps the staged geometry when a Center is picked after a turn", async () => {
    await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [20, 10] } }, "a rectangle");
    const sk = activeSketch()!;
    const d: SketchMoveDialogState = { ...newMoveDialog(["l1", "l2", "l3", "l4"]), x: "1 mm", y: "2 mm", angle: "90 deg" };
    const before = poseOf(d, sk) as Pose;
    const corner = pointAt([20, 10]);
    const change = pickIntoMove({ ...d, input: 1 }, sk, { kind: "skpoint", id: corner });
    if (typeof change === "string") throw new Error(change);
    const next = { ...d, ...change };
    expect(next.center).toEqual({ point: corner });
    const after = poseOf(next, sk) as Pose;
    expect(after.c).toEqual([20, 10]);
    for (const q of sk.points.map((x) => x.pos)) {
      const [a, b] = [placed(before, q), placed(after, q)];
      expect(b[0]).toBeCloseTo(a[0], 9);
      expect(b[1]).toBeCloseTo(a[1], 9);
    }
    expect(moveCall(next, sk)).toMatchObject({ params: { angle: 90, center: corner } });
  });

  // Value: protects=a Center cleared after a turn is typed (its chip's × or a second click on its point): the pivot falls
  // back to the middle of the entities and the move is rewritten for it, so the staged geometry stays; fails_when=the
  // fields stay those of the picked point's pivot, so the line jumps 35 mm (adversarial review of the b01cd951 port);
  // seam=sketchMove.ts clearCenter, pickIntoMove.
  it("keeps the staged geometry when the Center is cleared after a turn", () => {
    const sk = { curves: [{ id: "l1", type: "line", start: "a", end: "b", construction: false }], points: [{ id: "a", pos: [0, 0] }, { id: "b", pos: [10, 0] }, { id: "p", pos: [20, 20] }] } as unknown as SketchView;
    const d: SketchMoveDialogState = { ...newMoveDialog(["l1"]), angle: "90 deg" };
    const picked = { ...d, ...(pickIntoMove(d, sk, { kind: "skpoint", id: "p" }) as Partial<SketchMoveDialogState>) };
    const before = poseOf(picked, sk) as Pose;
    for (const cleared of [clearCenter(picked, sk), pickIntoMove(picked, sk, { kind: "skpoint", id: "p" }) as Partial<SketchMoveDialogState>]) {
      expect(cleared.center).toBeNull();
      const after = poseOf({ ...picked, ...cleared }, sk) as Pose;
      expect(after.c).toEqual([5, 0]);
      for (const q of [[0, 0], [10, 0]] as const) {
        const [a, b] = [placed(before, q), placed(after, q)];
        expect(b[0]).toBeCloseTo(a[0], 6);
        expect(b[1]).toBeCloseTo(a[1], 6);
      }
    }
  });

  // Value: protects=what a handle's drag writes (canvas.rs sketch_move_drag): the value at the press plus the drag
  // snapped to the step, the other distance's text kept, an untouched distance's text kept as typed, a free drag at
  // every digit the field shows, the turn on 5° steps written to a hundredth, and the ring's unwrapping the short way
  // round; fails_when=the drag snaps the total rather than the drag, rewrites a field it did not move, or a turn past a
  // half turn jumps; seam=sketchMove.ts translateDrag, turnDrag, turnBetween.
  it("writes the fields a handle drags", () => {
    const start = { x: 0.3, y: 2, a: 10, text: ["0.3", "2 mm"] as const };
    expect(translateDrag(start, [true, false], [4.9, 7], 1, false)).toEqual({ x: "5.30 mm", y: "2 mm", field: 0 });
    expect(translateDrag(start, [false, true], [4.9, -0.4], 1, false)).toEqual({ x: "0.3", y: "2 mm", field: 1 });
    expect(translateDrag(start, [true, true], [-1.2, 2.6], 0.5, false)).toEqual({ x: "-0.70 mm", y: "4.50 mm" });
    expect(translateDrag(start, [true, true], [0.1234, 0], 0.5, true)).toEqual({ x: "0.423 mm", y: "2 mm" });
    expect(turnDrag(start, (12 * Math.PI) / 180, false)).toEqual({ angle: "20 deg", field: 2 });
    expect(turnDrag(start, (12.345 * Math.PI) / 180, true)).toEqual({ angle: "22.35 deg", field: 2 });
    expect(turnBetween(3, -3)).toBeCloseTo(2 * Math.PI - 6, 12);
    expect(turnBetween(-3, 3)).toBeCloseTo(6 - 2 * Math.PI, 12);
  });

  // Value: protects=upstream 7e99baf300's snapping pivot (sketch_move_ui.rs anchor_on_line, anchor_on_grid, grid_step):
  // a press within 10 px of a line takes the nearest line, an end or its middle within 10 px first, else the point
  // rounded along it to the step and kept on it; free of Snap the point as it lies; off the lines the grid; the step a
  // tenth of the sketch grid, none with Snap off or a modifier; fails_when=the anchor snaps to the farther line, past a
  // line's end, or to the grid with Snap off; seam=sketchMove.ts; no_claim=lines drawn edge-on.
  it("snaps the anchor to lines and the grid", () => {
    const screen = (q: readonly [number, number]) => ({ x: q[0] * 10, y: -q[1] * 10 }); // 10 px per mm, y up
    const lines: [readonly [number, number], readonly [number, number]][] = [[[0, 0], [20, 0]], [[0, 3], [20, 3]]];
    const px = (q: readonly [number, number]) => screen(q);
    expect(anchorOnLine(lines, px([0.5, 0.4]), [0.5, 0.4], screen, 0.1)).toEqual([0, 0]); // the end, 6.4 px off
    expect(anchorOnLine(lines, px([10.3, 0.2]), [10.3, 0.2], screen, 0.1)).toEqual([10, 0]); // the middle
    const along = anchorOnLine(lines, px([6.34, 0.2]), [6.34, 0.2], screen, 0.25)!;
    expect(along[0]).toBeCloseTo(6.25, 12);
    expect(along[1]).toBe(0);
    expect(anchorOnLine(lines, px([6.34, 2.2]), [6.34, 2.2], screen, 0.25)![1]).toBe(3); // the nearer line
    expect(anchorOnLine(lines, px([6.34, 0.2]), [6.34, 0.2], screen, 0)).toEqual([6.34, 0]);
    expect(anchorOnLine(lines, px([25, 0]), [25, 0], screen, 0.1)).toBeNull(); // past the end by 50 px
    expect(anchorOnLine(lines, px([6, 1.5]), [6, 1.5], screen, 0.1)).toBeNull(); // 15 px from both
    expect(anchorOnGrid([1.26, -0.74], 0.5)).toEqual([1.5, -0.5]);
    expect(anchorOnGrid([1.26, -0.74], 0)).toEqual([1.26, -0.74]);
    expect(anchorStep(2, true, false)).toBe(0.2);
    expect(anchorStep(2, false, false)).toBe(0);
    expect(anchorStep(2, true, true)).toBe(0);
    expect(anchorDragTarget([1, 1], [true, false], [2.37, 5], 0.5, false, [9, 9])).toEqual([3.5, 1]);
    expect(anchorDragTarget([1, 1], [true, true], [2.37, 5], 0.5, false, [9, 9])).toEqual([9, 9]);
    expect(anchorDragTarget([1, 1], [true, true], [2.37, 5], 0.5, false, null)).toEqual([3.5, 6]);
  });

  // Value: protects=the anchor placed and typed (sketch_move_ui.rs save_anchor, rows): the staged geometry stays where
  // it was whatever the turn, the typed text is kept while it does not read, and the lines it snaps to are those the
  // preview shows (a moved line where the move takes it, a copy beside its original); fails_when=placing the anchor
  // moves the preview, a half-typed value is replaced, or the anchor snaps to where a moved line was;
  // seam=sketchMove.ts placeAnchor, typeAnchor, shownLines.
  it("places the anchor without moving what is staged", async () => {
    await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [20, 10] } }, "a rectangle");
    const sk = activeSketch()!;
    const d: SketchMoveDialogState = { ...newMoveDialog(["l1"]), x: "3 mm", y: "-2 mm", angle: "30 deg", anchor: true };
    const before = poseOf(d, sk) as Pose;
    const next = { ...d, ...placeAnchor(d, sk, [-4, 7]) };
    const after = poseOf(next, sk) as Pose;
    expect(next.center).toEqual({ at: after.c });
    expect(after.c[0] + after.t[0]).toBeCloseTo(-4, 9);
    for (const q of [[0, 0], [20, 0]] as const) {
      expect(placed(after, q)[0]).toBeCloseTo(placed(before, q)[0], 9);
      expect(placed(after, q)[1]).toBeCloseTo(placed(before, q)[1], 9);
    }
    expect(typeAnchor(d, sk, ["-4", "7."])).toMatchObject({ anchorText: ["-4", "7."], center: { at: expect.any(Array) } });
    expect(typeAnchor(d, sk, ["-4", "seven"])).toEqual({ anchorText: ["-4", "seven"] });
    // The bottom line moved by (5, 0): the left side's lower end goes with it, its upper end stays.
    const moved = { ...newMoveDialog(["l1"]), x: "5" };
    const lines = shownLines(moved, sk, poseOf(moved, sk) as Pose);
    expect(lines).toHaveLength(4);
    expect(lines).toContainEqual([[5, 0], [25, 0]]);
    expect(lines).toContainEqual([[0, 10], [5, 0]]);
    expect(shownLines({ ...moved, copy: true }, sk, poseOf(moved, sk) as Pose)).toHaveLength(5);
  });

  // Value: protects=clicks into the active input (dialogs.rs selection inputs): Entities toggling a curve, Center, From
  // and To taking points only, From going on to To, and From and To filling X and Y Distance with their difference
  // (refresh_move, point_to_point); fails_when=a curve is taken as Center, From does not move on, or the distances are
  // To's position rather than the move; seam=sketchMove.ts pickIntoMove, moveDialog.ts sketchMoveClick.
  it("takes clicks into its active input", async () => {
    await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [20, 10] } }, "a rectangle");
    await mutated({ op: "sketch.edit", command: "sketch.circle.center", params: { center: [30, 5], radius: 3 } }, "a circle");
    await start("sketch.move");
    clickAt([33, 5]); // on the circle
    expect(dialog().entities).toEqual(["c1"]);
    clickAt([10, 0]); // the bottom line
    expect(dialog().entities).toEqual(["c1", "l1"]);
    clickAt([10, 0]);
    expect(dialog().entities).toEqual(["c1"]);
    const sk = activeSketch()!;
    expect(pickIntoMove({ ...dialog(), input: 1 }, sk, { kind: "skcurve", id: "l1" })).toBe("Center: pick a sketch point (an end, a centre, the origin or a point)");
    useStore.getState().patchDialog({ input: 2 });
    clickAt([30, 5]);
    expect(dialog()).toMatchObject({ from: "c1.center", input: 3 });
    clickAt([20, 10]);
    expect(dialog()).toMatchObject({ to: pointAt([20, 10]), x: "-10 mm", y: "5 mm" });
    expect(exactLength(0.1 + 0.2)).toBe("0.3 mm");
  });

  // Value: protects=the whole flow a person has with the dialog, each move it makes being what the recorded session
  // replays: From and To moving a circle onto a corner, and a copy turned a quarter about a Center picked first;
  // fails_when=the dialog sends another call than the session holds, or the geometry is not where the dialog staged it;
  // seam=sketchMove.ts moveCall.
  it("moves and copies as the recorded session sketch-move-copy replays", async () => {
    await connected();
    const results: OpResult[] = [];
    const resolve = (v: unknown): unknown => {
      if (typeof v === "string" && /^\$\d+/.test(v)) {
        const [head, ...rest] = v.slice(1).split(".");
        let x: unknown = results[Number(head)];
        for (const k of rest) x = (x as Record<string, unknown>)[k];
        return x;
      }
      if (Array.isArray(v)) return v.map(resolve);
      if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, resolve(x)]));
      return v;
    };
    const play = async (i: number) => (results[i] = await mutated(resolve(SESSION.calls[i]!.call) as OpCall, SESSION.calls[i]!.intent));
    /** OK on the open dialog: its call must be call `i` of the session. */
    const ok = async (i: number) => {
      const call = moveCall(dialog(), activeSketch()!);
      expect(call).toEqual(resolve(SESSION.calls[i]!.call));
      results[i] = await mutated(call as OpCall, SESSION.calls[i]!.intent);
      useStore.getState().openDialog(null);
    };

    for (const i of [0, 1, 2]) await play(i);
    useStore.setState({ selection: [{ kind: "skcurve", id: "c1" }] });
    await start("sketch.move");
    useStore.getState().patchDialog({ input: 2 });
    clickAt([30, 5]);
    clickAt([20, 10]);
    await ok(3);
    expect(posOf(activeSketch()!, "c1.center")).toEqual([20, 10]);

    await start("sketch.move");
    for (const p of [[10, 0], [20, 5], [10, 10], [0, 5]] as const) clickAt(p);
    expect(dialog().entities).toEqual(["l1", "l2", "l3", "l4"]);
    useStore.getState().patchDialog({ input: 1 });
    clickAt([20, 10]); // the rectangle's corner, under the circle's centre: the point nearer the pointer wins
    expect(dialog().center).toEqual({ point: pointAt([20, 10]) });
    useStore.getState().patchDialog({ angle: "90", copy: true });
    expect(poseOf(dialog(), activeSketch()!)).toEqual({ c: [20, 10], t: [0, 0], a: 90 });
    await ok(4);
    const sk = activeSketch()!;
    expect(sk.curves).toHaveLength(9);
    const copies = sk.points.filter((q) => ["p5", "p6", "p7", "p8"].includes(q.id)).map((q) => q.pos.map((v) => Math.round(v * 1e9) / 1e9 + 0));
    // A quarter turn counter-clockwise about (20, 10) takes the 20 × 10 rectangle to x 20…30, y -10…10.
    expect(copies.sort()).toEqual([[20, -10], [20, 10], [30, -10], [30, 10]].sort());

    // The handles (canvas.rs sketch_move_drag): the X arrow dragged 5.1 mm on a 0.5 mm step, then the ring a little past
    // 15°; the turn goes about the handles' centre, the rectangle's middle.
    useStore.setState({ selection: ["l1", "l2", "l3", "l4"].map((id) => ({ kind: "skcurve" as const, id })) });
    await start("sketch.move");
    useStore.getState().patchDialog(translateDrag(dragStart(dialog())!, [true, false], [5.1, 0.3], 0.5, false));
    expect(dialog()).toMatchObject({ x: "5.00 mm", y: "0 mm", field: 0 });
    useStore.getState().patchDialog(turnDrag(dragStart(dialog())!, (16 * Math.PI) / 180, false));
    expect(dialog()).toMatchObject({ angle: "15 deg", field: 2 });
    await ok(5);

    // Move Anchor (sketch_move_ui.rs, 7e99baf300): a click near the copy's corner puts the handles on it, the staged
    // circle staying where it is; turned off, the turn goes about the new place.
    useStore.setState({ selection: [{ kind: "skcurve", id: "c1" }] });
    await start("sketch.move");
    useStore.getState().patchDialog({ anchor: true });
    const near = screenOf([30, -10]);
    sketchMoveClick(activeSketch()!, near.x - 4, near.y + 3);
    expect(dialog()).toMatchObject({ center: { at: [30, -10] }, x: "0 mm", y: "0 mm", entities: ["c1"] });
    useStore.getState().patchDialog({ anchor: false, angle: "90 deg" });
    await ok(6);
    expect(posOf(activeSketch()!, "c1.center").map((v) => Math.round(v * 1e9) / 1e9 + 0)).toEqual([10, -20]);
    for (const i of [7, 8]) await play(i);
    expect(results.length).toBe(SESSION.calls.length);
  });
});
