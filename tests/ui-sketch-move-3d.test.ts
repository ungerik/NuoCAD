// Move/Copy's 3D side in the app (step W2 of docs/plans/2026-12-18-3d-sketches.md; src/ui/dialogs/sketchMove3d.ts,
// sketchMove.ts and SketchMoveDialog.tsx, as upstream's sketch_move_ui.rs and sketch_modify_ui.rs at b01cd951): the 3D
// Manipulator's pose and call, its turns composed as upstream's rings compose them, its anchor, and Z Distance in a 3D
// sketch. The handles are driven in tests/sketch-move-triad-overlay.test.ts.

import { describe, expect, it } from "vitest";
import type { Vec3 } from "../src/geom/types.js";
import type { SketchView } from "../src/ops/cadops.js";
import { start } from "../src/ui/actions.js";
import { moveCall, pickIntoMove, type SketchMoveDialogState } from "../src/ui/dialogs/sketchMove.js";
import { anchorOnLine3, anglesOf, defaultCenter3, placed3, pose3At, pose3Of, raySegmentClosest, ringDrag3, rotatedAngles, shownSegments3, spatialCall, translateDrag3, turnOf, typeAnchor3, withAnchor3, type Pose3 } from "../src/ui/dialogs/sketchMove3d.js";
import { sketchMoveClick } from "../src/ui/sketch/moveDialog.js";
import { activeSketch } from "../src/ui/sketch/tools.js";
import { useStore } from "../src/ui/store.js";
import { toScreen } from "../src/ui/viewport/view.js";
import { connected, mutated, sketchOnXY } from "./ui-support.js";

function dialog(): SketchMoveDialogState {
  const d = useStore.getState().dialog;
  if (d?.kind !== "sketchMove") throw new Error(`no Move/Copy dialog open (${d?.kind ?? "none"})`);
  return d;
}

const patch = (p: Partial<SketchMoveDialogState>) => useStore.getState().patchDialog(p as never);
const close = (a: readonly number[], b: readonly number[], tol = 1e-9) => a.every((v, i) => Math.abs(v - b[i]!) <= tol);
const expectClose = (a: readonly number[], b: readonly number[], tol = 1e-9) => expect(close(a, b, tol), `${a} ≈ ${b}`).toBe(true);

/** The open sketch's 3D curve `id` (world points). */
const wire = (id: string) => activeSketch()!.wires?.find((w) => w.id === id);

/** A line from (0, 10) to (10, 10) in a sketch on XY, Move open on it with the 3D Manipulator on. */
async function lineMove(): Promise<SketchView> {
  await sketchOnXY();
  await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 10], [10, 10]] } }, "a line");
  useStore.setState({ selection: [{ kind: "skcurve", id: "l1" }] });
  await start("sketch.move");
  patch({ spatial: true });
  return activeSketch()!;
}

describe("the 3D Manipulator's turns", () => {
  // Value: protects=gizmo.rs turn_of and dialogs_move.rs euler_from_axis_angle as the dialog's rotation fields read
  // them: X first, then Y, then Z, the order `sketch.move` `spatial` turns in, and angles read back from any turn;
  // fails_when=the fields compose in the other order (a ring drag writes angles the command turns differently), or a
  // half turn reads back as NaN; why_new=step W2's dialog; seam=sketchMove3d.ts turnOf, anglesOf.
  it("reads back the angles that make a turn", () => {
    for (const r of [[30, 0, 0], [0, 45, 0], [10, 20, 30], [-60, 15, 170], [180, 0, 0], [0, 0, -90]] as Vec3[]) {
      const back = anglesOf(turnOf(r));
      expect(turnOf(back).flat().every((v, i) => Math.abs(v - turnOf(r).flat()[i]!) < 1e-12)).toBe(true);
    }
    // X then Y: (0, 1, 0) about X by 90° goes to (0, 0, 1), then about Y by 90° to (1, 0, 0).
    const p: Pose3 = { c: [0, 0, 0], t: [0, 0, 0], r: [90, 90, 0] };
    expectClose(placed3(p, [0, 1, 0]), [1, 0, 0], 1e-12);
  });

  // Value: protects=upstream's rotated_angles: a ring turns about its world axis on top of the turn so far, whatever
  // order the angles hold; fails_when=a second ring's turn is added to its own angle (correct only when it is the last
  // in the product) or applied before the turn so far; seam=sketchMove3d.ts rotatedAngles, ringDrag3.
  it("puts a ring's turn on top of the turn so far", () => {
    expectClose(rotatedAngles([0, 0, 0], 0, 45), [45, 0, 0]);
    // Z after X: the angles keep X and add Z.
    expectClose(rotatedAngles([90, 0, 0], 2, 90), [90, 0, 90]);
    // X after Z: about world X on top of a quarter turn about Z.
    const r = rotatedAngles([0, 0, 90], 0, 90);
    const want = [[1, 0, 0], [0, 0, -1], [0, 1, 0]].map((row) => [0, 1, 2].map((j) => row[0]! * turnOf([0, 0, 90])[0][j]! + row[1]! * turnOf([0, 0, 90])[1][j]! + row[2]! * turnOf([0, 0, 90])[2][j]!));
    expect(turnOf(r).flat().every((v, i) => Math.abs(v - want.flat()[i]!) < 1e-12)).toBe(true);
    const start = { pose: { c: [1, 2, 3] as Vec3, t: [0, 0, 0] as Vec3, r: [0, 0, 0] as Vec3 }, text: ["0 mm", "0 mm", "0 mm"] as const };
    expect(ringDrag3(start, 1, 30)).toEqual({ pivot3: [1, 2, 3], turn3: ["0 deg", "30 deg", "0 deg"], field3: 4 });
  });

  // Value: protects=Pose::with_anchor: the handles go anywhere while the staged geometry stays where it is, a turn
  // included; fails_when=moving the anchor moves the preview (the pivot changed without the move); seam=withAnchor3.
  it("moves the anchor without moving what is staged", () => {
    const p: Pose3 = { c: [5, 10, 0], t: [1, -2, 3], r: [30, -20, 75] };
    const q = withAnchor3(p, [-4, 7, 12]);
    expectClose(pose3At(q), [-4, 7, 12]);
    for (const x of [[0, 10, 0], [10, 10, 0], [3, -8, 5]] as Vec3[]) expectClose(placed3(q, x), placed3(p, x), 1e-9);
  });
});

describe("the 3D Manipulator in the dialog", () => {
  // Value: protects=sketch_move_ui.rs parameters and default_center: the call carries the entities, Create Copy and
  // `spatial` with all three keys, the pivot the middle of the entities' world points; the plan's done-when (a line from
  // (0, 10) to (10, 10) turned 90° about X through the origin becomes a 3D curve from (0, 0, 10) to (10, 0, 10)), with
  // the origin picked as Center; a still pose refused before it is sent; fails_when=the toggle sends the plane form, a
  // key is left out, the Center pick moves the staged geometry, or OK does not make the wire; why_new=step W2;
  // seam=moveCall, pickIntoMove, mutate.
  it("sends the world move and makes the 3D curve", async () => {
    const sk = await lineMove();
    expect(defaultCenter3(sk, ["l1"])).toEqual([5, 10, 0]);
    expect(moveCall(dialog(), sk)).toBe("Type a distance or an angle to move by");
    patch({ move3: ["0", "0", "1"] });
    expect(moveCall(dialog(), sk)).toEqual({ op: "sketch.edit", command: "sketch.move", params: { entities: ["l1"], copy: false, spatial: { center: [5, 10, 0], translate: [0, 0, 1], rotation: [0, 0, 0] } } });
    patch({ move3: ["0", "0", "0"] });
    // Center: the origin. The handles go there and nothing staged moves (the move is zero, so the pivot is the origin).
    patch(pickIntoMove(dialog(), sk, { kind: "skpoint", id: "origin" }) as Partial<SketchMoveDialogState>);
    expect(dialog()).toMatchObject({ center: { point: "origin" }, pivot3: [0, 0, 0], move3: ["0 mm", "0 mm", "0 mm"] });
    patch({ turn3: ["90", "0 deg", "0 deg"] });
    const call = moveCall(dialog(), sk);
    expect(call).toEqual({ op: "sketch.edit", command: "sketch.move", params: { entities: ["l1"], copy: false, spatial: { center: [0, 0, 0], translate: [0, 0, 0], rotation: [90, 0, 0] } } });
    if (typeof call === "string") throw new Error(call);
    const r = await mutated(call, "turn the line about X");
    expect(r.promoted).toEqual(["l1"]);
    const w = wire("l1")!;
    expectClose(w.fit[0]!, [0, 0, 10], 1e-9);
    expectClose(w.fit[1]!, [10, 0, 10], 1e-9);
    expect(activeSketch()!.options?.three_d).toBe(true);
  });

  // Value: protects=the dialog's refusals (sketch_move_ui.rs vector): a field that does not read names itself, and
  // Anchor fields that do not read refuse rather than send the pivot they hide; fails_when=a typo is read as 0 and
  // the move is sent; seam=pose3Of.
  it("names a field that does not read", async () => {
    const sk = await lineMove();
    patch({ move3: ["0 mm", "abc", "0 mm"] });
    expect(moveCall(dialog(), sk)).toMatch(/^Y Distance must be a length/);
    patch({ move3: ["0 mm", "0 mm", "0 mm"], turn3: ["0", "0", "x"] });
    expect(moveCall(dialog(), sk)).toMatch(/^Z Rotation must be a number of degrees/);
    patch({ turn3: ["0", "0", "0"], anchor: true });
    patch(typeAnchor3(dialog(), sk, ["1", "2", "nope"]));
    expect(moveCall(dialog(), sk)).toMatch(/^Anchor Z must be a length/);
    patch(typeAnchor3(dialog(), sk, ["1", "2", "3"]));
    expect(dialog().pivot3).toEqual([1, 2, 3]);
    expect(dialog().anchorText3).toEqual(["1", "2", "3"]);
  });

  // Value: protects=sketch_move_ui.rs drag (Change::Translate): a drag adds to the distances at the press and keeps the
  // pivot then; an arrow shows its distance in the canvas box; fails_when=a drag writes the pointer's place, a still
  // distance loses its typed text, or adding entities after a drag moves the staged geometry; seam=translateDrag3.
  it("adds a drag to the distances at the press", () => {
    const start = { pose: { c: [5, 10, 0] as Vec3, t: [1, 2, 3] as Vec3, r: [0, 0, 0] as Vec3 }, text: ["1 mm", "2 mm", "3 mm"] as const };
    expect(translateDrag3(start, [0, 0, 0.5], 0.1, false, 2)).toEqual({ pivot3: [5, 10, 0], move3: ["1 mm", "2 mm", "3.50 mm"], field3: 2 });
    expect(translateDrag3(start, [0.25, -1, 0], 0, true, null)).toMatchObject({ move3: ["1.25 mm", "1 mm", "3 mm"] });
  });

  // Value: protects=anchor_on_line in space: a press near a line the sketch shows puts the anchor on it (its end or
  // middle first, else rounded along it to the step), a picked line where the move takes it; fails_when=the anchor
  // snaps to the line where it was before the move, or misses a line whose end is behind the press; seam=shownSegments3,
  // anchorOnLine3, raySegmentClosest.
  it("puts the anchor on a line the sketch shows", async () => {
    const sk = await lineMove();
    const p: Pose3 = { c: [0, 0, 0], t: [0, 0, 5], r: [0, 0, 0] };
    const lines = shownSegments3(dialog(), sk, p);
    expect(lines).toEqual([[[0, 10, 5], [10, 10, 5]]]);
    const screen = (q: Vec3) => toScreen(q);
    const ray = (x: number, y: number) => {
      // The view ray through a pixel, from the module the click uses.
      return import("../src/ui/sketch/moveDialog.js").then((m) => m.viewRay(x, y));
    };
    const end = screen([10, 10, 5])!;
    expect(anchorOnLine3(lines, { x: end.x + 3, y: end.y }, await ray(end.x + 3, end.y), screen, 0.1)).toEqual([10, 10, 5]);
    const at = screen([3.33, 10, 5])!;
    expectClose(anchorOnLine3(lines, at, await ray(at.x, at.y), screen, 0.1)!, [3.3, 10, 5], 1e-9);
    expectClose(raySegmentClosest({ origin: [2, 0, 9], direction: [0, 0, -1] }, [0, 0, 0], [10, 0, 0]), [2, 0, 0], 1e-12);
    // With Move Anchor on, a click there takes the handles to the line's end without moving the staged geometry.
    patch({ anchor: true, pivot3: [0, 0, 0], move3: ["0 mm", "0 mm", "5 mm"] });
    sketchMoveClick(sk, end.x + 3, end.y);
    const q = pose3Of(dialog(), sk);
    if (typeof q === "string") throw new Error(q);
    expectClose(pose3At(q), [10, 10, 5], 1e-9);
    expectClose(placed3(q, [0, 10, 0]), [0, 10, 5], 1e-9);
  });

  // Value: protects=the dialog keeps its picks on 3D curves: a click on a wire adds it to the entities, the middle
  // reads its drawn points; fails_when=a 3D curve cannot be picked into Move (upstream's entity_ids take wires);
  // seam=moveDialog.ts hitAt, entityWorldPoints.
  it("takes 3D curves as entities", async () => {
    await connected();
    await start("sketch.create3d");
    await useStore.getState().settled();
    await mutated({ op: "execute", id: "sketch.line3d", params: { points: [[0, 0, 0], [10, 0, 5]] } }, "a 3D line");
    const sk = activeSketch()!;
    const id = sk.wires![0]!.id;
    await start("sketch.move");
    expect(dialog().threeD).toBe(true);
    const at = toScreen([5, 0, 2.5])!;
    sketchMoveClick(sk, at.x, at.y);
    expect(dialog().entities).toEqual([id]);
    patch({ spatial: true, move3: ["0", "0", "1"] });
    const call = spatialCall(dialog(), sk);
    expect(call).toMatchObject({ params: { entities: [id], spatial: { center: [5, 0, 2.5], translate: [0, 0, 1] } } });
  });
});

describe("Z Distance in a 3D sketch", () => {
  // Value: protects=sketch_modify_ui.rs Move with three_d: the field shows in a 3D sketch only, and the plane form
  // sends `z` with the move, which lifts the line off the plane; fails_when=Z Distance shows in a flat sketch, `z` is
  // sent as 0, or a Z alone is refused as no move; why_new=step W2; seam=newMoveDialog, moveCall.
  it("lifts the entities off the plane", async () => {
    await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [10, 0]] } }, "a line");
    useStore.setState({ selection: [{ kind: "skcurve", id: "l1" }] });
    await start("sketch.move");
    expect(dialog().threeD).toBe(false);
    useStore.getState().cancelDialog();
    await mutated({ op: "execute", id: "sketch.options", params: { sketch_3d: true } }, "3D on");
    useStore.setState({ selection: [{ kind: "skcurve", id: "l1" }] });
    await start("sketch.move");
    expect(dialog().threeD).toBe(true);
    patch({ z: "4" });
    const sk = activeSketch()!;
    const call = moveCall(dialog(), sk);
    expect(call).toEqual({ op: "sketch.edit", command: "sketch.move", params: { entities: ["l1"], translate: [0, 0], z: 4 } });
    if (typeof call === "string") throw new Error(call);
    await mutated(call, "lift the line");
    const w = activeSketch()!.wires?.find((x) => x.fit.length === 2)!;
    expectClose(w.fit[0]!, [0, 0, 4]);
    expectClose(w.fit[1]!, [10, 0, 4]);
    patch({ z: "four" });
    expect(moveCall(dialog(), sk)).toMatch(/^Z Distance must be a length/);
  });

  // Regression: picking only 3D curves/points in planar mode of a 3D sketch still produces a pivot and valid call,
  // and picking a 3D point (`q1`) as Center moves pivot3 in 3D mode and emits [x, y] in planar mode.
  it("handles 3D-only picks in planar mode and 3D point Center picks", async () => {
    await sketchOnXY();
    await mutated({ op: "execute", id: "sketch.options", params: { sketch_3d: true } }, "3D on");
    const wId = (await mutated({ op: "sketch.edit", command: "sketch.line3d", params: { points: [[0, 10, 5], [10, 10, 5]] } }, "3D line")).created!.wires![0]!;
    const qId = (await mutated({ op: "sketch.edit", command: "sketch.point3d", params: { point: [2, 4, 6] } }, "3D point")).created!.wires![0]!;
    useStore.setState({ selection: [{ kind: "skcurve", id: wId }] });
    await start("sketch.move");
    const sk = activeSketch()!;
    // Planar mode with only a 3D wire picked: pivot comes from wire points projected onto plane.
    patch({ x: "5 mm" });
    const call = moveCall(dialog(), sk);
    expect(call).toEqual({ op: "sketch.edit", command: "sketch.move", params: { entities: [wId], translate: [5, 0] } });
    if (typeof call === "string") throw new Error(call);
    await mutated(call, "move 3D line in plane");
    expectClose(wire(wId)!.fit[0]!, [5, 10, 5], 1e-9);

    // Center picked as 3D point q1: planar mode sends projected [2, 4] (not invalid id q1); 3D mode moves pivot3 to [2, 4, 6].
    patch({ x: "0 mm", angle: "90 deg", input: 1 });
    const sk2 = activeSketch()!;
    patch(pickIntoMove(dialog(), sk2, { kind: "skpoint", id: qId }) as Partial<SketchMoveDialogState>);
    const planarRot = moveCall(dialog(), sk2);
    expect(planarRot).toMatchObject({ params: { entities: [wId], angle: 90, center: [2, 4] } });
    patch({ spatial: true, center: null, pivot3: null, move3: ["0 mm", "0 mm", "0 mm"], turn3: ["0 deg", "0 deg", "0 deg"], input: 1 });
    patch(pickIntoMove(dialog(), sk2, { kind: "skpoint", id: qId }) as Partial<SketchMoveDialogState>);
    expect(dialog().pivot3).toEqual([2, 4, 6]);
  });
});
