// @vitest-environment happy-dom
// Move/Copy's handles rendered (src/ui/viewport/SketchMoveHandles.tsx) and driven by pointer events as the canvas gets
// them: the arrows, the square and the ring each writing the dialog's fields, the value box following the handle last
// dragged, and their presses kept from the viewport around them. The rules are tested in tests/ui-sketch-move.test.ts.

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { start } from "../src/ui/actions.js";
import { placed, poseAt, poseOf, RING, TRIAD_LEN_PX, type SketchMoveDialogState } from "../src/ui/dialogs/sketchMove.js";
import { activeSketch } from "../src/ui/sketch/tools.js";
import { useStore } from "../src/ui/store.js";
import { mmPerPx, SketchMoveHandles, world } from "../src/ui/viewport/SketchMoveHandles.js";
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

const client = (p: { x: number; y: number }) => ({ clientX: p.x, clientY: p.y }); // the overlay's svg sits at the page's corner

/** Where the handles stand (a sketch point) and their length in mm. */
function triad(): { at: readonly [number, number]; l: number } {
  const sk = activeSketch()!;
  const pose = poseOf(dialog(), sk);
  if (typeof pose === "string") throw new Error(pose);
  const at = poseAt(pose);
  return { at, l: TRIAD_LEN_PX * mmPerPx(world(sk, at))! };
}

/** The screen point of the sketch point `at` + (u, v) mm. */
const screen = (at: readonly [number, number], u: number, v: number) => project(world(activeSketch()!, [at[0] + u, at[1] + v]));

/** A 20 × 10 rectangle in a sketch on XY, Move open on it, the handles rendered in a viewport host whose own pointer
 *  handlers record what reaches them. */
async function overlay(): Promise<{ host: HTMLElement; reached: string[] }> {
  await sketchOnXY();
  await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [20, 10] } }, "a rectangle");
  useStore.setState({ selection: ["l1", "l2", "l3", "l4"].map((id) => ({ kind: "skcurve" as const, id })) });
  await act(() => start("sketch.move"));
  const reached: string[] = [];
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const viewport = createElement("div", { className: "viewport", onPointerDown: () => reached.push("pointerdown"), onPointerUp: () => reached.push("pointerup") }, createElement(SketchMoveHandles));
  act(() => root!.render(viewport));
  return { host, reached };
}

/** A press at `from`, a move to each of `path` and a release at the last, with Ctrl held when `free`. */
function drag(target: Element, from: { x: number; y: number }, path: { x: number; y: number }[], free = false): void {
  const fire = (type: string, at: { x: number; y: number }, buttons: number) => act(() => void target.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, button: 0, buttons, ctrlKey: free, ...client(at) })));
  fire("pointerdown", from, 1);
  for (const p of path) fire("pointermove", p, 1);
  fire("pointerup", path.at(-1) ?? from, 0);
}

const grips = (host: HTMLElement) => [...host.querySelectorAll(".move-grip")];

describe("sketch move handles overlay", () => {
  // Value: protects=the X arrow as a person drags it (canvas.rs sketch_move_drag): the distance it moves along the
  // sketch's x, snapped to the view's step, Y Distance left as typed, the value box showing X Distance after the drag;
  // then the Y arrow, the box following it; the presses kept from the viewport; fails_when=an arrow moves the other
  // distance too, writes the pointer's position rather than the drag, or the box keeps the first field;
  // seam=SketchMoveHandles.tsx, sketchMove.ts translateDrag; no_claim=a real browser's hit testing.
  it("moves along an arrow and shows its distance in the value box", async () => {
    const { host, reached } = await overlay();
    const { at, l } = triad();
    expect(at).toEqual([10, 5]); // the middle of the rectangle
    const input = host.querySelector<HTMLInputElement>(".canvas-value input")!;
    expect(input.value).toBe("0 mm");
    act(() => useStore.getState().patchDialog({ y: "1.5 mm" }));
    const [, , x, y] = grips(host); // ring, square, x, y, ball
    drag(x!.querySelector("line")!, screen(at, 0.75 * l, 0), [screen(at, 0.75 * l + 3, 0.4), screen(at, 0.75 * l + 6.02, 0.4)]);
    expect(dialog()).toMatchObject({ x: "6.00 mm", y: "1.5 mm", field: 0 });
    expect(host.querySelector(".canvas-value .lbl")!.textContent).toBe("X Distance");
    expect(input.value).toBe("6.00 mm");
    const moved = triad().at;
    drag(y!.querySelector("line")!, screen(moved, 0, 0.75 * l), [screen(moved, 0, 0.75 * l - 4)]);
    expect(dialog()).toMatchObject({ x: "6.00 mm", y: "-2.50 mm", field: 1 });
    expect(host.querySelector(".canvas-value .lbl")!.textContent).toBe("Y Distance");
    expect(reached).toEqual([]);
  });

  // Value: protects=the square moving in the sketch plane, both distances, and the ring turning in 5° steps about the
  // handles' centre with Ctrl freeing it; fails_when=the square moves one distance only, the ring's turn is measured
  // about the sketch origin, or Ctrl still snaps; seam=sketchMove.ts translateDrag, turnDrag, turnBetween;
  // no_claim=the look's exact shapes.
  it("moves with the square and turns with the ring", async () => {
    const { host } = await overlay();
    const { at, l } = triad();
    const [ring, square] = grips(host);
    drag(square!.querySelector("polygon")!, screen(at, 0.35 * l, 0.35 * l), [screen(at, 0.35 * l + 2, 0.35 * l + 3)]);
    expect(dialog()).toMatchObject({ x: "2.00 mm", y: "3.00 mm", field: 0 });
    const c = triad().at;
    const r = RING * l;
    const onRing = (deg: number) => screen(c, r * Math.cos((deg * Math.PI) / 180), r * Math.sin((deg * Math.PI) / 180));
    // Round past a half turn the other way: the turn is unwrapped, not read off the pointer's angle.
    drag(ring!.querySelector("polyline")!, onRing(0), [onRing(-60), onRing(-120), onRing(-182)]);
    expect(dialog()).toMatchObject({ angle: "-180 deg", field: 2 });
    expect(host.querySelector(".canvas-value .lbl")!.textContent).toBe("Angle");
    drag(ring!.querySelector("polyline")!, onRing(0), [onRing(10), onRing(12.34)], true);
    expect(parseFloat(dialog().angle)).toBeCloseTo(-180 + 12.34, 1);
  });

  // Value: protects=Move Anchor's handles (sketch_move_ui.rs triad and drag in anchor mode, 7e99baf300): no ring and no
  // value box, an arrow moving the handles alone along its axis on a tenth of the grid, the square taking them onto a
  // line under the pointer, its end first, and the staged geometry staying put; fails_when=an arrow moves the entities
  // with the anchor on, the ring still turns, or the square ignores the line; seam=SketchMoveHandles.tsx,
  // sketchMove.ts placeAnchor, anchorDragTarget; no_claim=a real browser's hit testing.
  it("moves the anchor alone with Move Anchor on", async () => {
    const { host, reached } = await overlay();
    act(() => useStore.getState().patchDialog({ x: "2 mm", angle: "30 deg" }));
    const before = poseOf(dialog(), activeSketch()!) as Exclude<ReturnType<typeof poseOf>, string>;
    act(() => useStore.getState().patchDialog({ anchor: true }));
    expect(grips(host)).toHaveLength(4); // square, x, y, ball: no ring
    expect(host.querySelector<HTMLElement>(".canvas-value")!.style.display).toBe("none");
    const { at, l } = triad();
    const [, x] = grips(host);
    drag(x!.querySelector("line")!, screen(at, 0.75 * l, 0), [screen(at, 0.75 * l + 4.04, 0)]);
    const moved = triad().at;
    expect(moved[0]).toBeCloseTo(at[0] + 4, 9);
    expect(moved[1]).toBeCloseTo(at[1], 9);
    const after = poseOf(dialog(), activeSketch()!) as typeof before;
    for (const q of [[0, 0], [20, 10]] as const) {
      expect(placed(after, q)[0]).toBeCloseTo(placed(before, q)[0], 9);
      expect(placed(after, q)[1]).toBeCloseTo(placed(before, q)[1], 9);
    }
    // The square dragged onto the rectangle's right side near its staged lower end: the handles go to that end.
    const [square] = grips(host);
    const end = placed(after, [20, 0]);
    const target = project(world(activeSketch()!, end));
    drag(square!.querySelector("polygon")!, screen(moved, 0.35 * l, 0.35 * l), [{ x: target.x + 3, y: target.y - 2 }]);
    expect(triad().at[0]).toBeCloseTo(end[0], 9);
    expect(triad().at[1]).toBeCloseTo(end[1], 9);
    expect(reached).toEqual([]);
  });

  // Value: protects=a press on a handle that does not move changing nothing, however the fields are typed;
  // fails_when=a click on the ball rewrites a typed distance; seam=Grab.tsx's drag threshold.
  it("leaves the fields alone on a press without a move", async () => {
    const { host } = await overlay();
    act(() => useStore.getState().patchDialog({ x: "1.234 mm", y: "", angle: "7 deg" }));
    const ball = grips(host).at(-1)!.querySelector("circle")!;
    const c = project(world(activeSketch()!, triad().at));
    drag(ball, c, [c]);
    expect(dialog()).toMatchObject({ x: "1.234 mm", y: "", angle: "7 deg" });
  });
});
