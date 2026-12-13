// @vitest-environment happy-dom
// The Emboss dialog's handles rendered (src/ui/viewport/EmbossHandles.tsx) and driven by pointer events as the canvas
// gets them: the depth arrow, the move marker and the turn ring each writing the dialog's fields, the box outlined while
// the marker or the ring drags, and their presses kept from the viewport around them. The rules themselves are tested in
// tests/emboss-handles.test.ts.

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { start } from "../src/ui/actions.js";
import { embossArrow, embossOnto, embossPicked, gripAngle, markerPlace, ringPoint, ringRadius, type EmbossDialog, type EmbossPicked } from "../src/ui/dialogs/embossHandles.js";
import { extrudeDialogSketch } from "../src/ui/dialogs/extrudeArrow.js";
import { useStore } from "../src/ui/store.js";
import { add, type V3 } from "../src/ui/viewport/camera.js";
import { EmbossHandles } from "../src/ui/viewport/EmbossHandles.js";
import { project } from "../src/ui/viewport/view.js";
import { connected, mutated } from "./ui-support.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

function dialog(): EmbossDialog {
  const d = useStore.getState().dialog;
  if (d?.kind !== "emboss") throw new Error("no Emboss dialog open");
  return d;
}

function handles(): EmbossPicked {
  const s = useStore.getState();
  const d = dialog();
  return embossPicked(d, extrudeDialogSketch(d, s.snapshot!.sketches, s.snapshot!.steps), embossOnto(d, s.snapshot!.bodies, s.meshes))!;
}

const client = (p: { x: number; y: number }) => ({ clientX: p.x, clientY: p.y }); // the overlay's svg sits at the page's corner

/** Block 40 × 30 × 10 with a 10 × 10 logo on its top, Emboss open with the top as Target Face, the handles rendered in
 *  a viewport host whose own pointer handlers record what reaches them. */
async function overlay(): Promise<{ host: HTMLElement; reached: string[] }> {
  await connected();
  await mutated({ op: "sketch.create", params: { plane: "XY" } }, "the block's sketch");
  await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "the outline");
  await mutated({ op: "sketch.finish", params: {} }, "done");
  const block = (await mutated({ op: "solid.extrude", params: { distance: 10, name: "Block" } }, "Block")).feature;
  await mutated({ op: "sketch.create", params: { plane: { face: { step: block, role: "top" } } } }, "the logo's sketch");
  await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [5, 5], p1: [15, 15] } }, "the logo");
  await mutated({ op: "sketch.finish", params: {} }, "done");
  await act(() => start("solid.emboss"));
  act(() => useStore.getState().patchDialog({ face: { ref: { step: block, role: "top" }, label: "top" } }));
  const reached: string[] = [];
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const viewport = createElement("div", { className: "viewport", onPointerDown: () => reached.push("pointerdown"), onPointerUp: () => reached.push("pointerup") }, createElement(EmbossHandles));
  act(() => root!.render(viewport));
  return { host, reached };
}

/** A press at `from`, a move to each of `path` and, unless `hold`, a release at the last. */
function drag(target: Element, from: { x: number; y: number }, path: { x: number; y: number }[], hold = false): void {
  const fire = (type: string, at: { x: number; y: number }, buttons: number) => act(() => void target.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, button: 0, buttons, ...client(at) })));
  fire("pointerdown", from, 1);
  for (const p of path) fire("pointermove", p, 1);
  if (!hold) fire("pointerup", path.at(-1) ?? from, 0);
}

describe("emboss handles overlay", () => {
  // Value: protects=the depth arrow as a person drags it: 10 mm of pointer along it is 1 mm of depth, the value box
  // holding the Depth selected whole after the drag, and the press kept from the viewport; fails_when=the arrow drags
  // 1:1, the box shows another field, or a press on the arrow picks the region under it; seam=ExtrudeArrow.tsx ArrowGrip,
  // useCanvasValueBox; no_claim=a real browser's focus and hit testing.
  it("drags the depth with the arrow and shows it in the value box", async () => {
    const { host, reached } = await overlay();
    const g = embossArrow(handles(), dialog())!;
    const at = (mm: number) => project(add(g.base, g.n, mm));
    const input = host.querySelector<HTMLInputElement>(".canvas-value input")!;
    expect(input.value).toBe("1 mm");
    expect(document.activeElement).toBe(input);
    drag(host.querySelector(".extrude-grip rect")!, at(10), [at(15), at(20)]);
    expect(dialog()).toMatchObject({ depth: "2.00 mm", mode: "emboss" });
    expect(input.value).toBe("2.00 mm");
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, input.value.length]);
    expect(reached).toEqual([]);
  });

  // Value: protects=the marker dragging the profiles across the face with the box outlined only while it drags, and the
  // ring turning them with the Angle shown beside its grip while it turns; fails_when=a handle does not take its press,
  // the outline stays after the release, or the readout shows the grip's own angle; seam=Grab.tsx onDragging;
  // no_claim=the look's exact shapes.
  it("moves the profiles with the marker and turns them with the ring, outlining the box meanwhile", async () => {
    const { host, reached } = await overlay();
    const place = markerPlace(handles())!;
    const marker = host.querySelector(".emboss-marker rect")!;
    const to: V3 = [25, 20, 10];
    drag(marker, project(place.at), [project([20, 15, 10]), project(to)], true);
    expect(host.querySelector(".emboss-footprint")).not.toBeNull();
    act(() => void marker.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 1, button: 0, buttons: 0, ...client(project(to)) })));
    expect(host.querySelector(".emboss-footprint")).toBeNull();
    expect(markerPlace(handles())!.at.map((v) => Math.round(v * 1e6) / 1e6)).toEqual([25, 20, 10]);
    expect(dialog().angle).toBe("");

    const p = handles();
    const { at, n } = markerPlace(p)!;
    const r = ringRadius(at, n)!, grip = gripAngle(p, n);
    const ring = (deg: number) => ringPoint(at, n, r, grip + (deg * Math.PI) / 180);
    drag(host.querySelector(".emboss-ring rect")!, ring(0), [ring(45), ring(90)], true);
    expect(dialog().angle).toBe("90 deg");
    expect(host.querySelector(".canvas-readout")?.textContent).toBe("90°");
    expect(host.querySelector(".emboss-footprint")).not.toBeNull();
    act(() => void host.querySelector(".emboss-ring rect")!.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 1, button: 0, buttons: 0, ...client(ring(90)) })));
    expect(host.querySelector(".canvas-readout")).toBeNull();
    expect(reached).toEqual([]);
  });

  // Value: protects=a press on the marker or the ring that does not move changing nothing (emboss_tests.rs
  // a_press_on_a_handle_changes_nothing), however the fields are typed; fails_when=a click on a handle rewrites a typed
  // offset or angle; seam=Grab.tsx's drag threshold; no_claim=none beyond protects.
  it("leaves the fields alone on a press without a move", async () => {
    const { host } = await overlay();
    act(() => useStore.getState().patchDialog({ offsetX: "3.30 mm", offsetY: "2.50 mm", angle: "12.0 deg" }));
    const p = handles();
    const { at, n } = markerPlace(p)!;
    drag(host.querySelector(".emboss-marker rect")!, project(at), [project(at)]);
    const gs = ringPoint(at, n, ringRadius(at, n)!, gripAngle(p, n));
    drag(host.querySelector(".emboss-ring rect")!, gs, [gs]);
    expect(dialog()).toMatchObject({ offsetX: "3.30 mm", offsetY: "2.50 mm", angle: "12.0 deg" });
  });
});
