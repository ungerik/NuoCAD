// The Web dialog (upstream ui-egui tool_definitions.rs Kind::Rib with `web` at 0b976da3bc2406ccde5b057f049805e1a13a8ab6):
// the Rib dialog (tests/ui-rib.test.ts) sending solid.web, through the app's store over an in-process runtime.

import { describe, expect, it } from "vitest";
import { disabledReason, lastCommand, start } from "../src/ui/actions.js";
import { COMMAND_HELP, COMMANDS, IMPLEMENTED } from "../src/ui/commands.js";
import { consumedSketches, pathCurveAt, pathDialogSketches, togglePath } from "../src/ui/dialogs/pathPicks.js";
import { ribCall, type RibDialogState } from "../src/ui/dialogs/ribCalls.js";
import { editFeature } from "../src/ui/shell/Browser.js";
import { featureList } from "../src/ui/shell/features.js";
import { useStore } from "../src/ui/store.js";
import { dialogFields, dialogTitle } from "../src/ui/track.js";
import { toScreen } from "../src/ui/viewport/view.js";
import { dialogOf } from "../src/runtime/demo-track.js";
import type { OpCall } from "../src/runtime/protocol.js";
import { connected, mutated } from "./ui-support.js";

const dialog = () => {
  const d = useStore.getState().dialog;
  expect(d?.kind).toBe("rib");
  return d as RibDialogState;
};
const volume = (name: string) => useStore.getState().snapshot!.state.bodies.find((b) => b.name === name)!.measures.volume_mm3!;

/** A plate 40 x 30 x 3 and, 15 up, an open sketch with a cross of two lines, 30 and 20 long. */
async function plate(): Promise<string> {
  await connected();
  await mutated({ op: "execute", id: "solid.box", params: { length: 40, width: 30, height: 3, corner: [0, 0, 0], name: "Plate" } }, "a plate");
  const sketch = (await mutated({ op: "sketch.create", params: { plane: { origin: [0, 0, 15], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } } }, "above it")).feature;
  await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[5, 15], [35, 15]] } }, "a line");
  await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[20, 5], [20, 25]] } }, "a line across it");
  return sketch;
}

describe("the Web dialog", () => {
  it("opens with upstream's defaults, stands a wall along each picked line, and edits them", async () => {
    const sketch = await plate();
    await mutated({ op: "sketch.finish", params: {} }, "done");
    expect(IMPLEMENTED.has("solid.web")).toBe(true);
    expect(COMMAND_HELP["solid.web"]).toContain("along each open sketch curve");
    expect(COMMANDS.find((c) => c.id === "solid.web")).toMatchObject({ tab: "SOLID", panel: "CREATE", icon: "web", label: "Web" });
    expect(disabledReason("solid.web")).toBeNull();
    await start("solid.web");
    expect(lastCommand()).toBe("solid.web");
    expect(dialog()).toEqual({ kind: "rib", command: "solid.web", path: [], normal: false, thickness: "2 mm", depth: "", newBody: false, draft: "", pull: "", flip: false, symmetric: false, extend: false });

    const s = useStore.getState();
    const shown = pathDialogSketches(dialog(), s.snapshot!.sketches, consumedSketches(s.snapshot!.steps));
    for (const [at, curve] of [[[10, 15, 15], "l1"], [[20, 8, 15], "l2"]] as const) {
      const on = toScreen(at)!, pick = pathCurveAt(dialog(), shown, on.x, on.y)!;
      expect(pick).toEqual({ sketch, curve });
      useStore.getState().patchDialog({ path: togglePath(dialog().path, pick) });
    }
    useStore.getState().patchDialog({ normal: true });
    expect(ribCall(dialog())).toEqual({ op: "execute", id: "solid.web", params: { sketch, curves: ["l1", "l2"], thickness: 2, direction: "normal" } });
    const r = await mutated(ribCall(dialog()) as OpCall, "a web");
    expect(volume("Plate")).toBeCloseTo(4752, 6);
    expect(featureList(useStore.getState().snapshot!).at(-1)).toMatchObject({ icon: "web", name: "Web1" });

    s.openDialog(null);
    await editFeature(r.feature);
    expect(dialog()).toMatchObject({ command: "solid.web", editing: r.feature, path: [{ sketch, curve: "l1" }, { sketch, curve: "l2" }], normal: true, thickness: "2 mm" });
    useStore.getState().patchDialog({ path: dialog().path.slice(0, 1), thickness: "4" });
    await mutated(ribCall(dialog()) as OpCall, "one thicker wall");
    expect(volume("Plate")).toBeCloseTo(3600 + 30 * 4 * 12, 6);
  });

  it("is off, with the reason, while there is no sketch to take curves from", async () => {
    await connected();
    expect(disabledReason("solid.web")).toBe("there is no finished sketch with a curve for the web");
  });

  it("takes the curves selected in the open sketch", async () => {
    const sketch = await plate();
    useStore.getState().select({ kind: "skcurve", id: "l1" });
    await start("solid.web");
    expect(useStore.getState().snapshot!.state.activeSketch ?? null).toBeNull();
    expect(dialog()).toMatchObject({ command: "solid.web", path: [{ sketch, curve: "l1" }] });
  });

  it("shows its card in a demo's track", () => {
    const card = dialogOf({ op: "execute", id: "solid.web", params: { sketch: "S", curves: ["l1", "l2"], thickness: 2, direction: "normal" } })!;
    expect(dialogTitle(card)).toBe("Web");
    expect(dialogFields(card)).toEqual([["Curves", "l1, l2"], ["Direction", "Normal"], ["Thickness", "2 mm"], ["Depth", "to the next face"], ["Operation", "Join"]]);
  });
});
