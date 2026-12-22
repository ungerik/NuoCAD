// @vitest-environment happy-dom
// The marks a constraint tool draws over the canvas for a body's corners and edge middles (src/ui/sketch/ReferenceOverlay.tsx):
// a ring and a name where a click would take one, and an accent ring on each one picked. What the tools pick is tested in
// tests/ui-sketch-model-picks.test.ts.

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it } from "vitest";
import { ReferenceOverlay } from "../src/ui/sketch/ReferenceOverlay.js";
import { endTool, startTool, toolClick, toolMove } from "../src/ui/sketch/tools.js";
import { useStore } from "../src/ui/store.js";
import { camera, DEFAULT_CAMERA } from "../src/ui/viewport/camera.js";
import { project, syncCamera } from "../src/ui/viewport/view.js";
import { connected, mutated } from "./ui-support.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

it("rings the corner under the pointer with its name, then the picked one, and nothing once the tool ends", async () => {
  await connected();
  camera.set({ ...DEFAULT_CAMERA, target: [20, 15, 20], distance: 120 });
  syncCamera(camera.get());
  await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
  await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "outline");
  await mutated({ op: "sketch.finish", params: {} }, "done");
  const plate = (await mutated({ op: "solid.extrude", params: { distance: 20, name: "Plate" } }, "plate")).feature;
  await mutated({ op: "sketch.create", params: { plane: { face: { step: plate, role: "top" } } } }, "on the top");
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(createElement(ReferenceOverlay)));
  const rings = () => [...host.querySelectorAll("circle")].map((c) => [Number(c.getAttribute("cx")), Number(c.getAttribute("cy")), c.getAttribute("stroke")]);
  const at = project([40, 30, 20]);

  act(() => startTool("sketch.constraint.coincident"));
  expect(rings()).toEqual([]);
  act(() => toolMove(at.x, at.y, { ctrl: false, alt: false, shift: false }));
  expect(rings()).toEqual([[at.x, at.y, "var(--sketch_projected)"]]);
  expect(host.querySelector(".snaplabel")!.textContent).not.toBe("");
  await act(async () => {
    await toolClick(at.x, at.y, false);
    toolMove(5, 5, { ctrl: false, alt: false, shift: false });
  });
  expect(rings()).toEqual([[at.x, at.y, "var(--accent)"]]);
  act(() => endTool());
  expect(rings()).toEqual([]);
  expect(useStore.getState().tool).toBeNull();
});
