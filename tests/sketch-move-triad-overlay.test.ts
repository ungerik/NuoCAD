// @vitest-environment happy-dom
// Move/Copy's 3D handles rendered (src/ui/viewport/Triad.tsx through SketchMoveHandles.tsx) and driven by pointer
// events as the canvas gets them (step W2 of docs/plans/2026-12-18-3d-sketches.md): the 3D Manipulator's world triad,
// its X ring turning in 5° steps and writing the rotation fields, its Z arrow writing Z Distance, OK sending one
// `sketch.move`; and in a 3D sketch's plane form the Z arrow writing Z Distance. The rules are tested in
// tests/ui-sketch-move-3d.test.ts.

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import type { Vec3 } from "../src/geom/types.js";
import { start } from "../src/ui/actions.js";
import { moveCall, type SketchMoveDialogState } from "../src/ui/dialogs/sketchMove.js";
import { pose3At, pose3Of } from "../src/ui/dialogs/sketchMove3d.js";
import { activeSketch } from "../src/ui/sketch/tools.js";
import { useStore } from "../src/ui/store.js";
import { SketchMoveHandles } from "../src/ui/viewport/SketchMoveHandles.js";
import { LEN_PX, mmPerPx, RING_SHARE } from "../src/ui/viewport/Triad.js";
import { project } from "../src/ui/viewport/view.js";
import { mutated, sketchOnXY } from "./ui-support.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

function dialog(): SketchMoveDialogState {
  const d = useStore.getState().dialog;
  if (d?.kind !== "sketchMove") throw new Error("no Move/Copy dialog open");
  return d;
}

const add = (a: Vec3, b: Vec3, s: number): Vec3 => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];

/** A line from (0, 10) to (10, 10) in a sketch on XY, Move open on it with `patch`, the handles rendered. */
async function overlay(patch: Partial<SketchMoveDialogState>): Promise<HTMLElement> {
  await sketchOnXY();
  await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 10], [10, 10]] } }, "a line");
  useStore.setState({ selection: [{ kind: "skcurve", id: "l1" }], snap: true });
  await act(() => start("sketch.move"));
  act(() => useStore.getState().patchDialog(patch as never));
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(createElement("div", { className: "viewport" }, createElement(SketchMoveHandles))));
  return host;
}

/** A press at `from`, a move to each of `path` and a release at the last. */
function drag(target: Element, from: { x: number; y: number }, path: { x: number; y: number }[], free = false): void {
  const fire = (type: string, at: { x: number; y: number }, buttons: number) => act(() => void target.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, button: 0, buttons, ctrlKey: free, clientX: at.x, clientY: at.y })));
  fire("pointerdown", from, 1);
  for (const p of path) fire("pointermove", p, 1);
  fire("pointerup", path.at(-1) ?? from, 0);
}

const handle = (host: HTMLElement, name: string) => host.querySelector(`[data-handle="${name}"]`)!;

describe("the 3D Manipulator's handles", () => {
  // Value: protects=the plan's done-when by hand: the toggle shows the world triad (three arrows, three squares, three
  // rings, the ball), a drag on the X ring snaps to 5° and writes the three rotation fields, the value box follows it,
  // and OK's call is one `sketch.move` with that turn; fails_when=the triad stays the plane's, the ring writes Angle or
  // an unsnapped turn, or the turn is about another axis; why_new=step W2; seam=Triad.tsx, SketchMoveHandles.tsx,
  // sketchMove3d.ts ringDrag3; no_claim=a real browser's hit testing.
  it("turns about world X in 5° steps", async () => {
    const host = await overlay({ spatial: true });
    for (const name of ["axis0", "axis1", "axis2", "plane0", "plane1", "plane2", "ring0", "ring1", "ring2", "ball"]) expect(handle(host, name), name).toBeTruthy();
    const sk = activeSketch()!;
    const pose = pose3Of(dialog(), sk);
    if (typeof pose === "string") throw new Error(pose);
    const c = pose3At(pose);
    expect(c).toEqual([5, 10, 0]);
    const r = RING_SHARE * LEN_PX * mmPerPx(c)!;
    // The X ring spans world Y and Z.
    const onRing = (deg: number) => project(add(add(c, [0, 1, 0], r * Math.cos((deg * Math.PI) / 180)), [0, 0, 1], r * Math.sin((deg * Math.PI) / 180)));
    drag(handle(host, "ring0"), onRing(60), [onRing(80), onRing(100), onRing(107)]);
    expect(dialog()).toMatchObject({ turn3: ["45 deg", "0 deg", "0 deg"], field3: 3, pivot3: [5, 10, 0] });
    expect(host.querySelector(".canvas-value .lbl")!.textContent).toBe("X Rotation");
    expect(host.querySelector<HTMLInputElement>(".canvas-value input")!.value).toBe("45 deg");
    const call = moveCall(dialog(), sk);
    expect(call).toEqual({ op: "sketch.edit", command: "sketch.move", params: { entities: ["l1"], copy: false, spatial: { center: [5, 10, 0], translate: [0, 0, 0], rotation: [45, 0, 0] } } });
  });

  // Value: protects=the Z arrow moving along world Z on a tenth of the grid and showing Z Distance, and Move Anchor
  // taking the rings away; fails_when=the arrow writes X or Y, the drag is not snapped, or the rings stay with the
  // anchor on; seam=Triad.tsx drag, sketchMove3d.ts translateDrag3.
  it("moves along world Z", async () => {
    const host = await overlay({ spatial: true });
    const c: Vec3 = [5, 10, 0];
    const l = LEN_PX * mmPerPx(c)!;
    const at = (s: number) => project(add(c, [0, 0, 1], s));
    drag(handle(host, "axis2"), at(0.75 * l), [at(0.75 * l + 1), at(0.75 * l + 2.04)]);
    const d = dialog();
    expect(d.move3[0]).toBe("0 mm");
    expect(d.move3[1]).toBe("0 mm");
    expect(parseFloat(d.move3[2])).toBeCloseTo(2, 9);
    expect(d.field3).toBe(2);
    expect(host.querySelector(".canvas-value .lbl")!.textContent).toBe("Z Distance");
    act(() => useStore.getState().patchDialog({ anchor: true }));
    expect(host.querySelector('[data-handle="ring0"]')).toBeNull();
  });
});

describe("the plane form's handles in a 3D sketch", () => {
  // Value: protects=canvas.rs sketch_move_triad with three_d: the Z arrow along the sketch's normal and the XZ and YZ
  // squares show, the ring about the normal only, and the Z arrow writes Z Distance; fails_when=a 3D sketch gets the
  // flat handles, or the Z arrow writes X Distance; why_new=step W2; seam=SketchMoveHandles.tsx; no_claim=hit testing.
  it("moves along the sketch's normal", async () => {
    await sketchOnXY();
    await mutated({ op: "execute", id: "sketch.options", params: { sketch_3d: true } }, "3D on");
    const host = await (async () => {
      await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 10], [10, 10]] } }, "a line");
      useStore.setState({ selection: [{ kind: "skcurve", id: "l1" }], snap: true });
      await act(() => start("sketch.move"));
      const h = document.createElement("div");
      document.body.append(h);
      root = createRoot(h);
      act(() => root!.render(createElement("div", { className: "viewport" }, createElement(SketchMoveHandles))));
      return h;
    })();
    expect(dialog().threeD).toBe(true);
    for (const name of ["axis0", "axis1", "axis2", "plane0", "plane1", "plane2", "ring2", "ball"]) expect(handle(host, name), name).toBeTruthy();
    expect(host.querySelector('[data-handle="ring0"]')).toBeNull();
    const c: Vec3 = [5, 10, 0];
    const l = LEN_PX * mmPerPx(c)!;
    const at = (s: number) => project(add(c, [0, 0, 1], s));
    drag(handle(host, "axis2"), at(0.75 * l), [at(0.75 * l + 1), at(0.75 * l + 3.01)]);
    expect(dialog()).toMatchObject({ x: "0 mm", y: "0 mm", field: 3 });
    expect(parseFloat(dialog().z)).toBeCloseTo(3, 9);
    expect(host.querySelector(".canvas-value .lbl")!.textContent).toBe("Z Distance");
    expect(moveCall(dialog(), activeSketch()!)).toMatchObject({ params: { entities: ["l1"], translate: [0, 0], z: 3 } });
  });
});
