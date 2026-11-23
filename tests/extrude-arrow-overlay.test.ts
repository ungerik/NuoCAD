// @vitest-environment happy-dom
// The Extrude arrow's overlay (src/ui/viewport/ExtrudeArrow.tsx) rendered and handled by pointer events as the canvas
// gets them: what the arrow keeps of a drag or a hover when the dialog closes under it. The drag's rules themselves are
// tested in tests/extrude-arrow.test.ts.

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { start } from "../src/ui/actions.js";
import { extrudeArrow, extrudeDialogSketch } from "../src/ui/dialogs/extrudeArrow.js";
import { parseLength } from "../src/ui/sketch/snap.js";
import { useStore } from "../src/ui/store.js";
import { add } from "../src/ui/viewport/camera.js";
import { ExtrudeArrow } from "../src/ui/viewport/ExtrudeArrow.js";
import { project } from "../src/ui/viewport/view.js";
import { connected, mutated } from "./ui-support.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

function distanceText(): string {
  const d = useStore.getState().dialog;
  if (d?.kind !== "extrude") throw new Error("no Extrude dialog open");
  return d.distance;
}

/** The screen point `mm` along the open dialog's arrow. */
function onArrow(mm: number): { clientX: number; clientY: number } {
  const s = useStore.getState();
  const d = s.dialog;
  if (d?.kind !== "extrude") throw new Error("no Extrude dialog open");
  const g = extrudeArrow(d, extrudeDialogSketch(d, s.snapshot!.sketches, s.snapshot!.steps), parseLength)!;
  const p = project(add(g.base, g.n, mm));
  return { clientX: p.x, clientY: p.y }; // the overlay's svg sits at the page's corner in happy-dom
}

describe("extrude arrow overlay", () => {
  // Value: protects=a drag or a hover ending with the dialog: Enter or Esc from the value box closes it mid-drag, and
  // the removed arrow never hears its pointerup or pointerleave; fails_when=the next Extrude dialog's arrow is drawn
  // highlighted before the pointer touches it, or a mouse moved over it with no button held changes the distance;
  // seam=ExtrudeArrow.tsx Grip, whose state goes with it.
  it("leaves an unfinished drag and its hover behind when the dialog closes", async () => {
    await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [10, 10] } }, "a square");
    await act(() => start("solid.extrude"));
    const host = document.createElement("div");
    host.className = "viewport";
    document.body.append(host);
    root = createRoot(host);
    act(() => root!.render(createElement(ExtrudeArrow)));

    const grip = () => host.querySelector(".extrude-grip rect")!;
    const ring = () => host.querySelector('circle[r="8"]');
    const pointer = (type: string, at: { clientX: number; clientY: number }) =>
      act(() => void grip().dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, button: 0, buttons: type === "pointerdown" ? 1 : 0, ...at })));

    const tip = onArrow(10);
    pointer("pointerover", tip);
    expect(ring()).not.toBeNull(); // the tip is highlighted under the pointer
    pointer("pointerdown", tip);
    pointer("pointermove", onArrow(14));
    expect(distanceText()).toBe("14.00 mm");

    // Esc from the value box, mid-drag: no pointerup, no pointerleave reaches the arrow.
    act(() => useStore.getState().openDialog(null));
    await act(() => start("solid.extrude"));
    const opened = distanceText();
    expect(ring()).toBeNull();
    // A mouse (pointerId 1) moved over the new arrow with no button held drags nothing.
    pointer("pointermove", onArrow(20));
    expect(distanceText()).toBe(opened);
  });
});
