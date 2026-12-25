// @vitest-environment happy-dom
// The Offset dialog in Construction mode (upstream dialogs_sketch_tests.rs ok_in_the_offset_dialog_follows_construction_mode
// at solidcraft 0b976da3, #37265, and ff0fabc675 #29333): OK makes what its preview showed, construction curves.

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { start } from "../src/ui/actions.js";
import { DialogDock } from "../src/ui/dialogs/Dialogs.js";
import { setDrawingLineType, type LineType } from "../src/ui/sketch/lineType.js";
import { activeSketch } from "../src/ui/sketch/tools.js";
import { useStore } from "../src/ui/store.js";
import { mutated, sketchOnXY } from "./ui-support.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  setDrawingLineType(0);
});

describe("OK in the Offset dialog", () => {
  // Value: protects=the drawing line type as the command takes it: construction curves in Construction mode, normal ones
  // in Normal mode, in OK as in the preview; fails_when=OK drops what the preview showed; why_new=solidcraft port at
  // 0b976da3; seam=the rendered dialog over an in-process runtime.
  it("follows Construction mode", async () => {
    for (const [mode, construction] of [[1, true], [0, false]] as const satisfies readonly (readonly [LineType, boolean])[]) {
      await sketchOnXY();
      await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [60, 0]] } }, "a line");
      setDrawingLineType(mode);
      useStore.getState().select({ kind: "skcurve", id: activeSketch()!.curves[0]!.id });
      await act(() => start("sketch.offset"));
      const host = document.body.appendChild(document.createElement("div"));
      root = createRoot(host);
      act(() => root!.render(createElement(DialogDock)));
      act(() => host.querySelector<HTMLButtonElement>("button.ok")!.click());
      for (let i = 0; i < 200 && (useStore.getState().dialog || useStore.getState().busy); i++) await act(() => new Promise<void>((r) => setTimeout(r, 5)));
      expect(useStore.getState().dialog, useStore.getState().previewError ?? "").toBeNull();
      expect(activeSketch()!.curves.map((c) => c.construction), `mode ${mode}`).toEqual([false, construction]);
      act(() => root!.unmount());
      root = null;
    }
  });
});
