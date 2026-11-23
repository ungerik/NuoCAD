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
    // `buttons`: the primary button held (1) during the press and the drag, none (0) for a hover.
    const pointer = (type: string, at: { clientX: number; clientY: number }, buttons = 0) =>
      act(() => void grip().dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, button: 0, buttons, ...at })));

    const tip = onArrow(10);
    pointer("pointerover", tip);
    expect(ring()).not.toBeNull(); // the tip is highlighted under the pointer
    pointer("pointerdown", tip, 1);
    pointer("pointermove", onArrow(14), 1);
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

  /** A square on XY, the Extrude dialog open on it and the overlay rendered in a viewport host. */
  async function overlayOnASquare(): Promise<HTMLElement> {
    await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [10, 10] } }, "a square");
    await act(() => start("solid.extrude"));
    const host = document.createElement("div");
    host.className = "viewport";
    document.body.append(host);
    root = createRoot(host);
    act(() => root!.render(createElement(ExtrudeArrow)));
    return host;
  }

  // Value: protects=the value box taking the keyboard as the dialog opens (canvas.rs take_focus), its text selected whole
  // after a drag so typing replaces it (value_box's select_all), and a release ending the drag; fails_when=typing after
  // opening goes nowhere, typing after a drag appends to the dragged text, or a move after the release still drags;
  // seam=none; no_claim=a real browser's focus rules (happy-dom stands in).
  it("gives the value box the keyboard, selects it whole after a drag and ends the drag at the release", async () => {
    const host = await overlayOnASquare();
    const input = host.querySelector<HTMLInputElement>(".canvas-value input")!;
    expect(document.activeElement).toBe(input);
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, input.value.length]);

    input.setSelectionRange(2, 2); // the caret put inside the text, as a click there does
    const grip = host.querySelector(".extrude-grip rect")!;
    const pointer = (type: string, at: { clientX: number; clientY: number }) =>
      act(() => void grip.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, button: 0, buttons: type === "pointerup" ? 0 : 1, ...at })));
    pointer("pointerdown", onArrow(10));
    pointer("pointermove", onArrow(14));
    expect(input.value).toBe("14.00 mm");
    expect(document.activeElement).toBe(input);
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, input.value.length]);

    pointer("pointerup", onArrow(14));
    pointer("pointermove", onArrow(18));
    expect(distanceText()).toBe("14.00 mm");
  });

  // Value: protects=the value box staying while the typed distance does not read (cleared, or a lone "-"), with only the
  // arrow gone, and neither shown while OK computes (canvas.rs show); fails_when=the box unmounts mid-typing and takes
  // the keyboard with it, or the arrow stays draggable while busy; seam=none; no_claim=none beyond protects.
  it("keeps the value box while the distance does not read, and shows nothing while OK computes", async () => {
    const host = await overlayOnASquare();
    const input = host.querySelector<HTMLInputElement>(".canvas-value input")!;
    for (const text of ["", "-"]) {
      act(() => useStore.getState().patchDialog({ distance: text }));
      expect(host.querySelector(".canvas-value input"), JSON.stringify(text)).toBe(input);
      expect(document.activeElement).toBe(input);
      expect(host.querySelector(".extrude-grip")).toBeNull();
    }
    act(() => useStore.getState().patchDialog({ distance: "8 mm" }));
    expect(host.querySelector(".extrude-grip")).not.toBeNull();

    act(() => useStore.setState({ busy: true }));
    expect(host.querySelector(".canvas-value")).toBeNull();
    expect(host.querySelector(".extrude-grip")).toBeNull();
    act(() => useStore.setState({ busy: false }));
    expect(host.querySelector(".canvas-value input")).not.toBeNull();
  });

  // Value: protects=a drag ending when its release never reaches the arrow: the browser took the pointer away
  // (lostpointercapture, as the window losing focus mid-drag does), or the button went up outside the window; fails_when=a
  // later move over the arrow keeps writing the Distance with no drag the user started; seam=none; no_claim=a real
  // browser's capture rules (happy-dom dispatches the events by hand).
  it("ends a drag whose release never reaches the arrow", async () => {
    const host = await overlayOnASquare();
    const grip = host.querySelector(".extrude-grip rect")!;
    const pointer = (type: string, at: { clientX: number; clientY: number }, buttons: number) =>
      act(() => void grip.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, button: 0, buttons, ...at })));

    pointer("pointerdown", onArrow(10), 1);
    pointer("pointermove", onArrow(12), 1);
    expect(distanceText()).toBe("12.00 mm");
    pointer("lostpointercapture", onArrow(12), 1);
    pointer("pointermove", onArrow(16), 1); // a press that started elsewhere, moved over the arrow
    expect(distanceText()).toBe("12.00 mm");

    // The button went up outside the window: the drag ends, and the capture the press took goes with it (the browser
    // releases it only on a release or a cancel), so the next press elsewhere is not the arrow's.
    const g = host.querySelector(".extrude-grip") as Element & { hasPointerCapture(id: number): boolean; releasePointerCapture(id: number): void };
    const released: number[] = [];
    g.hasPointerCapture = () => released.length === 0;
    g.releasePointerCapture = (id: number) => void released.push(id);
    pointer("pointerdown", onArrow(12), 1);
    pointer("pointermove", onArrow(14), 0);
    expect(released).toEqual([1]);
    pointer("pointermove", onArrow(18), 1);
    expect(distanceText()).toBe("12.00 mm");
  });

  // Value: protects=presses on the arrow staying the arrow's (#1740): the arrow stands on the picked region, and the
  // viewport around it toggles a region on a click and edits sketch entities on a double-click; fails_when=a press, a
  // click or a double-click on the arrow reaches the viewport's handlers; seam=none; no_claim=the viewport's own
  // handlers (a host div stands in for them) and the base's round grab, which needs a browser's hit testing.
  it("keeps its presses, clicks and double-clicks from the viewport around it", async () => {
    await overlayOnASquare();
    // The viewport's own handlers are React props on its div: a parent that records what reaches it stands in for them.
    const reached: string[] = [];
    const host = document.createElement("div");
    document.body.append(host);
    act(() => root!.unmount());
    root = createRoot(host);
    const viewport = createElement("div", { className: "viewport", onPointerDown: () => reached.push("pointerdown"), onPointerUp: () => reached.push("pointerup"), onDoubleClick: () => reached.push("dblclick") }, createElement(ExtrudeArrow));
    act(() => root!.render(viewport));
    const grip = host.querySelector(".extrude-grip rect")!;
    const fire = (e: Event) => act(() => void grip.dispatchEvent(e));
    const at = onArrow(5);
    fire(new PointerEvent("pointerdown", { bubbles: true, pointerId: 1, button: 0, buttons: 1, ...at }));
    fire(new PointerEvent("pointerup", { bubbles: true, pointerId: 1, button: 0, buttons: 0, ...at }));
    fire(new MouseEvent("dblclick", { bubbles: true, button: 0, ...at }));
    expect(reached).toEqual([]);
    expect(useStore.getState().dialog).toMatchObject({ kind: "extrude", reverse: true });
    expect(useStore.getState().dialog).toMatchObject({ profiles: [expect.anything()] });
  });
});
