// The origin axes picked in the browser by the constraint tools (upstream ui-egui tools.rs axis_pick and axis_operand at
// solidcraft 578451de: #10669 Coincident, #15461 Collinear and Tangent, #1075 Symmetry's third pick): the sketch's own
// x / y when the axis lies along it, else the axis reference the command projects. Drives the store through an
// in-process CadRuntime, as tests/ui-sketch-constraints.test.ts does.

import { describe, expect, it } from "vitest";
import { CadRuntime } from "../src/runtime/runtime.js";
import { activeSketch, axisBrowserPick, endTool, projector, startTool, toolClick, useTool } from "../src/ui/sketch/tools.js";
import { camera, DEFAULT_CAMERA } from "../src/ui/viewport/camera.js";
import { syncCamera, view } from "../src/ui/viewport/view.js";
import { useStore } from "../src/ui/store.js";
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

async function connected(): Promise<CadRuntime> {
  const rt = new CadRuntime(kernel, solver);
  endTool();
  useStore.setState({ dialog: null, sketchReport: null, selection: [], busy: false, messages: [], status: null, replay: null });
  await useStore.getState().connect(inProcess(rt));
  view.width = 800;
  view.height = 600;
  camera.set({ ...DEFAULT_CAMERA, distance: 60 });
  syncCamera(camera.get());
  return rt;
}

async function mutated(call: OpCall, intent: string): Promise<void> {
  const r = await useStore.getState().mutate(call, intent);
  if (!r.ok) throw new Error(r.error.what);
}

const pos = (id: string) => activeSketch()!.points.find((q) => q.id === id)!.pos;
const lastParams = (rt: CadRuntime) => rt.ops.foldedSteps().at(-1)!.params;

describe("origin axes picked in the browser by the constraint tools", () => {
  // Value: protects=a person puts a point on the X axis with Coincident by clicking the point, then X in the browser:
  // on XY the axis lies along the sketch's own x, so the command gets "x"; fails_when=the browser click selects the axis
  // instead, or sends {axis} for the sketch's own axis; why_new=the sketch axes as operands landed with this branch;
  // seam=Browser take → axisBrowserPick → runPick; no_claim=axes picked in the 3D view (NuoCAD draws none to pick).
  it("takes the sketch's own axis for Coincident", async () => {
    const rt = await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.point", params: { point: [7, 9], connect: false } }, "a point");
    startTool("sketch.constraint.coincident");
    const sk = activeSketch()!;
    const p = sk.points.find((q) => q.pos[0] === 7)!;
    const at = projector(sk)(p.pos)!;
    await toolClick(at.x, at.y, false);
    expect(useTool.getState().picks).toEqual([p.id]);
    expect(await axisBrowserPick("X")).toBe(true);
    expect(lastParams(rt)).toMatchObject({ a: p.id, b: "x" });
    expectClose(pos(p.id)[1], 0, 1e-7);
    expect(useTool.getState().picks).toEqual([]);
  });

  // Value: protects=on a plane the world axis does not run through, Tangent sends the axis reference, which the command
  // projects, and the circle touches the projected axis; Equal takes no axis and leaves the click to the browser;
  // fails_when=the axis is sent as the sketch's own, or Equal swallows it; why_new=as above; seam=ownAxis; no_claim=none.
  it("sends the axis reference off the sketch's own axes, and only to the tools that take one", async () => {
    const rt = await connected();
    await mutated({ op: "sketch.create", params: { plane: { origin: [0, 0, 5], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } } }, "a raised sketch");
    await mutated({ op: "sketch.edit", command: "sketch.circle.center", params: { center: [6, 4], radius: 2, connect: false } }, "a circle");
    const sk = activeSketch()!;
    const c = sk.curves.find((k) => k.type === "circle")!;
    startTool("sketch.constraint.equal");
    expect(await axisBrowserPick("Y")).toBe(false);
    startTool("sketch.constraint.tangent");
    expect(await axisBrowserPick("Y")).toBe(true);
    expect(useTool.getState().picks).toEqual(["axis:Y"]);
    const rim = projector(sk)([8, 4])!; // on the circle, right of its centre
    await toolClick(rim.x, rim.y, false);
    expect(lastParams(rt)).toMatchObject({ a: { axis: "Y" }, b: c.id });
    expectClose(Math.abs(pos((c as { center: string }).center)[0]), 2, 1e-7);
  });

  // Value: protects=Symmetry takes the sketch's own axis as its third pick only (upstream #1075): two points then Y on XY
  // mirror across the sketch's y; fails_when=the first pick takes an axis, or the third sends {axis}; why_new=as above;
  // seam=axisBrowserPick's Symmetry rule and symmetryOperands; no_claim=none.
  it("takes the sketch's own axis as Symmetry's third pick", async () => {
    const rt = await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.point", params: { point: [4, 2], connect: false } }, "a");
    await mutated({ op: "sketch.edit", command: "sketch.point", params: { point: [-3, 3], connect: false } }, "b");
    startTool("sketch.constraint.symmetry");
    expect(await axisBrowserPick("Y")).toBe(false);
    const sk = activeSketch()!;
    const [a, b] = [sk.points.find((q) => q.pos[0] === 4)!, sk.points.find((q) => q.pos[0] === -3)!];
    for (const q of [a, b]) {
      const at = projector(sk)(q.pos)!;
      await toolClick(at.x, at.y, false);
    }
    expect(await axisBrowserPick("Y")).toBe(true);
    expect(lastParams(rt)).toMatchObject({ a: a.id, b: b.id, line: "y" });
    expectClose(pos(b.id), [-4, 2], 1e-6);
  });
});
