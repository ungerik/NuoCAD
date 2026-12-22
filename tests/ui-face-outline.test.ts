// Create Sketch on a face brings the face's outline in (Preferences › Sketch "Project face edges into new sketches",
// upstream's sketch.auto_project, on by default), so a drawing tool snaps to the face's edges, and the features built on
// the sketch still take what was drawn. The core's half is tests/sketch-face-outline.test.ts. Drives the store through an
// in-process CadRuntime, as tests/ui-sketch-model-picks.test.ts does.

import { beforeEach, describe, expect, it } from "vitest";
import { CadRuntime } from "../src/runtime/runtime.js";
import { createSketchOn, defaultRegions, start } from "../src/ui/actions.js";
import { drawnHolePoints, extrudeCall, holeCall, newHoleDialog } from "../src/ui/dialogs/calls.js";
import { DEFAULT_PREFS, setPref } from "../src/ui/prefs.js";
import { activeSketch, endTool, startTool, toolClick, toolMove } from "../src/ui/sketch/tools.js";
import { camera, DEFAULT_CAMERA } from "../src/ui/viewport/camera.js";
import { project, syncCamera, view } from "../src/ui/viewport/view.js";
import { useStore, type Dialog } from "../src/ui/store.js";
import type { OpResult } from "../src/ops/cadops.js";
import type { Transport } from "../src/runtime/client.js";
import type { Envelope, OpCall, Request } from "../src/runtime/protocol.js";
import { expectClose, kernel, solver } from "./support.js";

function inProcess(rt: CadRuntime): Transport {
  const t: Transport = {
    onmessage: null,
    postMessage(message) {
      const { id, body } = message as Envelope<Request>;
      setTimeout(() => t.onmessage?.({ data: { nuocad: 1, id, body: rt.handle(body) } }), 0);
    },
  };
  queueMicrotask(() => t.onmessage?.({ data: { nuocad: 1, kind: "ready" } }));
  return t;
}

async function mutated(call: OpCall, intent: string): Promise<OpResult> {
  const r = await useStore.getState().mutate(call, intent);
  if (!r.ok) throw new Error(r.error.what);
  return r.result;
}

let plate: string;
const onTop = () => createSketchOn({ face: { step: plate, role: "top" } }, "the top");
const linked = () => activeSketch()!.curves.filter((c) => c.link !== undefined);

/** A 40 × 30 × 20 plate with a 6 mm bore at (10, 10), seen from above at an angle. */
beforeEach(async () => {
  endTool();
  setPref("auto_project", DEFAULT_PREFS.auto_project);
  useStore.setState({ dialog: null, sketchReport: null, selection: [], hover: null, busy: false, messages: [], status: null, replay: null });
  await useStore.getState().connect(inProcess(new CadRuntime(kernel, solver)));
  view.width = 800;
  view.height = 600;
  camera.set({ ...DEFAULT_CAMERA, target: [20, 15, 20], distance: 120 });
  syncCamera(camera.get());
  await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
  await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "outline");
  await mutated({ op: "sketch.edit", command: "sketch.circle.center", params: { center: [10, 10], radius: 3 } }, "a bore");
  await mutated({ op: "sketch.finish", params: {} }, "done");
  plate = (await mutated({ op: "solid.extrude", params: { distance: 20, name: "Plate" } }, "plate")).feature;
});

describe("Create Sketch on a face", () => {
  it("starts with the face's outline, whose edge middles a line snaps to", async () => {
    await onTop();
    expect(linked()).toHaveLength(5);
    startTool("sketch.line");
    // Beside the middle of the edge along x = 40, not on it.
    for (const world of [[39.7, 15.2, 20], [25, 15, 20]] as [number, number, number][]) {
      const at = project(world);
      toolMove(at.x, at.y, { ctrl: false, alt: false, shift: false });
      await toolClick(at.x, at.y, false);
      await useStore.getState().settled();
    }
    const sk = activeSketch()!;
    const line = sk.curves.find((c) => c.link === undefined)!;
    if (line.type !== "line") throw new Error(`a ${line.type}`);
    expectClose([...sk.points.find((p) => p.id === line.start)!.pos], [40, 15], 1e-6);
  });

  it("starts empty with the preference off, and on an origin plane", async () => {
    await createSketchOn("XY");
    expect(activeSketch()!.curves).toEqual([]);
    await mutated({ op: "sketch.cancel", params: {} }, "no");
    setPref("auto_project", false);
    await onTop();
    expect(activeSketch()!.curves).toEqual([]);
  });

  it("drills a drawn circle that shares a bore's centre", async () => {
    await onTop();
    const bore = activeSketch()!.curves.find((c) => c.type === "circle")!;
    if (bore.type !== "circle") throw new Error("no bore");
    await mutated({ op: "sketch.edit", command: "sketch.circle.center", params: { center: bore.center, radius: 5 } }, "round the bore");
    await mutated({ op: "sketch.edit", command: "sketch.circle.center", params: { center: [28, 18], radius: 2 } }, "another");
    expect(drawnHolePoints(activeSketch()!)).toEqual([]); // every site is drawn: the core's default
  });

  it("drills a corner projected on its own, beside what is drawn, but not a bore of the outline", async () => {
    // The corner first: projected after the outline it would be there already.
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "below the plate");
    const corner = (await mutated({ op: "sketch.edit", command: "sketch.project", params: { refs: [{ vertex: { step: plate, role: "side:l1|side:l2|top" } }] } }, "a corner")).created!.points[0]!;
    await mutated({ op: "sketch.edit", command: "sketch.project", params: { refs: [{ face: { step: plate, role: "top" } }] } }, "the top's outline");
    const own = (await mutated({ op: "sketch.edit", command: "sketch.point", params: { point: [20, 20] } }, "a hole site")).created!.points[0]!;
    expect(drawnHolePoints(activeSketch()!)).toEqual([corner, own]);
  });

  it("names the drawn hole sites in the Hole dialog's call until points are picked", async () => {
    await onTop();
    const sketch = activeSketch()!.stepId;
    const site = (await mutated({ op: "sketch.edit", command: "sketch.point", params: { point: [28, 18] } }, "a hole site")).created!.points[0]!;
    const drawn = drawnHolePoints(activeSketch()!);
    await mutated({ op: "sketch.finish", params: {} }, "done");
    const d = { ...newHoleDialog({ placement: "sketch", sketch, extent: "all", diameter: "4 mm" }) };
    expect(holeCall(d, null, null, drawn)).toMatchObject({ params: { sketch, points: [site] } });
    expect(holeCall({ ...d, points: ["p9"] }, null, null, drawn)).toMatchObject({ params: { points: ["p9"] } });
    const before = useStore.getState().snapshot!.state.bodies[0]!.measures.volume_mm3!;
    await mutated(holeCall(d, null, null, drawn) as OpCall, "one hole");
    expectClose(before - useStore.getState().snapshot!.state.bodies[0]!.measures.volume_mm3!, Math.PI * 4 * 20, 1e-3);
  });

  it("says that an outline was left out also when a tool was waiting for the sketch", async () => {
    await mutated({ op: "sketch.create", params: { plane: { origin: [0, 0, 40], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } } }, "an ellipse");
    await mutated({ op: "sketch.edit", command: "sketch.ellipse", params: { center: [0, 0], major: [20, 0], minor: [0, 10] } } as unknown as OpCall, "outline");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    const oval = (await mutated({ op: "solid.extrude", params: { distance: 10, name: "Oval" } }, "oval")).feature;
    await start("sketch.line");
    expect(useStore.getState().dialog?.kind).toBe("createSketch");
    await createSketchOn({ face: { step: oval, role: "top" } }, "the oval");
    expect(useStore.getState().tool).toBe("sketch.line");
    expect(useStore.getState().status).toMatchObject({ error: true });
    expect(useStore.getState().status!.text).toContain("outline is not in the sketch");
  });

  it("leaves Extrude and Hole the drawn shapes, not the outline or the bores in it", async () => {
    await onTop();
    const sketch = activeSketch()!.stepId;
    expect(drawnHolePoints(activeSketch()!)).toEqual([]); // the bore's centre alone: the core's default
    const c = await mutated({ op: "sketch.edit", command: "sketch.circle.center", params: { center: [28, 18], radius: 4 } }, "a boss");
    expect(drawnHolePoints(activeSketch()!)).toEqual([c.created!.points[0]]);
    await mutated({ op: "sketch.finish", params: {} }, "done");
    await start("solid.extrude");
    const d = useStore.getState().dialog as Extract<Dialog, { kind: "extrude" }>;
    expect(d.sketch).toBe(sketch);
    // Several regions: none is taken until one is picked (upstream default_profiles); the drawn one is the whole circle.
    expect(d.profiles).toEqual([]);
    const regions = defaultRegions(useStore.getState().snapshot!, sketch);
    expect(regions).toHaveLength(1);
    useStore.getState().patchDialog({ distance: "5 mm", operation: "new", profiles: regions });
    const call = extrudeCall(useStore.getState().dialog as typeof d);
    expect(typeof call).toBe("object");
    const boss = await mutated(call as OpCall, "the boss");
    const made = useStore.getState().snapshot!.state.bodies.find((b) => b.step === boss.feature)!;
    expectClose(made.measures.volume_mm3!, Math.PI * 16 * 5, 1e-3);
  });
});
