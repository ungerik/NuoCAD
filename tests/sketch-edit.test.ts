// Edit Sketch on a finished sketch (upstream sketch.edit): the sketch opens again, its edits land after the step that
// opened it, and the next finish rebuilds the features built on it. Cancel Sketch takes the session back.

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import { expectClose, kernel, meta, must, refused, solver } from "./support.js";

/** A 40 × 30 plate extruded 10 mm, its sketch finished. */
function plate() {
  const ops = new PilotCadOps(kernel, solver);
  const sketch = must(ops.sketch.create({ plane: "XY", name: "PlateSketch" }, meta(ops, "a sketch")));
  must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(ops, "the outline")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  must(ops.solid.extrude({ distance: 10, name: "Plate" }, meta(ops, "10 mm")));
  return { ops, sketch: sketch.feature! };
}

const volume = (ops: PilotCadOps) => ops.getState().bodies.find((b) => b.name === "Plate")!.measures.volume_mm3;

describe("sketch.edit", () => {
  it("opens a finished sketch; the body rebuilds from the edited sketch at the next finish", () => {
    const { ops, sketch } = plate();
    expectClose(volume(ops), 12000, 1e-9);
    must(ops.sketch.edit({ sketch }, meta(ops, "change the plate")));
    expect(ops.getState().activeSketch).toBe(sketch);
    must(ops.sketch.circleCenter({ center: [20, 15], radius: 5 }, meta(ops, "a hole")));
    expectClose(volume(ops), 12000, 1e-9); // still the last build while the sketch is open
    must(ops.sketch.finish({}, meta(ops, "done again")));
    expect(ops.getState().activeSketch).toBeNull();
    expectClose(volume(ops), 12000 - Math.PI * 25 * 10, 1e-6);
  });

  it("rebuilds a fillet on the body too, and takes a sketch by name", () => {
    const { ops } = plate();
    const extrude = ops.getState().steps.find((s) => s.command === "solid.extrude")!.stepId;
    must(ops.solid.fillet({ edges: { all: extrude }, radius: 1 }, meta(ops, "soften it")));
    const before = volume(ops);
    must(ops.sketch.edit({ sketch: "PlateSketch" }, meta(ops, "by name")));
    must(ops.sketch.circleCenter({ center: [20, 15], radius: 5 }, meta(ops, "a hole")));
    must(ops.sketch.finish({}, meta(ops, "done again")));
    const after = volume(ops);
    expect(after).toBeLessThan(before - 700); // the hole went through the filleted body
    expect(ops.getState().steps.filter((s) => s.status !== "ok" && s.status !== "retracted")).toEqual([]);
  });

  it("Cancel Sketch takes the session back, and Undo brings it back", () => {
    const { ops, sketch } = plate();
    must(ops.sketch.edit({ sketch }, meta(ops, "change it")));
    must(ops.sketch.circleCenter({ center: [20, 15], radius: 5 }, meta(ops, "a hole")));
    must(ops.sketch.cancel({}, meta(ops, "never mind")));
    expect(ops.getState().activeSketch).toBeNull();
    expect(ops.sketches().find((k) => k.stepId === sketch)!.curves).toHaveLength(4);
    expectClose(volume(ops), 12000, 1e-9);
    must(ops.edit.undo(meta(ops, "back to editing")));
    expect(ops.getState().activeSketch).toBe(sketch);
    expect(ops.sketches().find((k) => k.stepId === sketch)!.curves).toHaveLength(5);
  });

  it("can open a sketch again after an edit, and refuses while a sketch is open or for an unknown one", () => {
    const { ops, sketch } = plate();
    must(ops.sketch.edit({ sketch }, meta(ops, "first edit")));
    must(ops.sketch.circleCenter({ center: [10, 10], radius: 2 }, meta(ops, "a hole")));
    expect(refused(ops.sketch.edit({ sketch }, meta(ops, "while open")), "Disabled").what).toContain("being edited");
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.sketch.edit({ sketch }, meta(ops, "second edit")));
    must(ops.sketch.circleCenter({ center: [30, 20], radius: 2 }, meta(ops, "another hole")));
    // A finish since this session opened: cancel would not lead back, but the first session's finish is before it.
    must(ops.sketch.cancel({}, meta(ops, "never mind the second")));
    expectClose(volume(ops), 12000 - Math.PI * 4 * 10, 1e-6);
    refused(ops.sketch.edit({ sketch: "NoSuchSketch" }, meta(ops, "unknown")), "BadParams");
    const step = ops.getState().steps.find((s) => s.command === "sketch.edit")!.stepId;
    refused(ops.amend(step, { sketch }, meta(ops, "amend the opening")), "BadParams");
  });

  it("refuses Cancel once the session was finished and opened by undoing that finish", () => {
    const { ops, sketch } = plate();
    must(ops.sketch.edit({ sketch }, meta(ops, "change it")));
    must(ops.sketch.circleCenter({ center: [20, 15], radius: 5 }, meta(ops, "a hole")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.edit.undo(meta(ops, "open again")));
    expect(refused(ops.sketch.cancel({}, meta(ops, "cancel now")), "Disabled").what).toContain("finished since Edit Sketch opened it");
  });
});
