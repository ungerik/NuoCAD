// A body's edges and corners picked in the 3D view by the constraint tools (upstream ui-egui tools.rs Kind::Pick `model`
// and seed_constraint_preselection, read at solidcraft b01cd951: #6348, #17976, #25898). The core's half is
// tests/sketch-model-operands.test.ts. Drives the store through an in-process CadRuntime, as tests/ui-sketch-axes.test.ts
// does.

import { beforeEach, describe, expect, it } from "vitest";
import { CadRuntime } from "../src/runtime/runtime.js";
import { start } from "../src/ui/actions.js";
import { pickedModel, useReference } from "../src/ui/sketch/reference.js";
import { activeSketch, endTool, preselectionCall, projector, startTool, toolClick, toolMove, useTool } from "../src/ui/sketch/tools.js";
import { camera, DEFAULT_CAMERA } from "../src/ui/viewport/camera.js";
import { project, syncCamera, view } from "../src/ui/viewport/view.js";
import { useStore, type Sel } from "../src/ui/store.js";
import type { OpResult } from "../src/ops/cadops.js";
import type { Transport } from "../src/runtime/client.js";
import type { Envelope, OpCall, Request } from "../src/runtime/protocol.js";
import { expectClose, kernel, solver } from "./support.js";

type P3 = [number, number, number];
type P2 = readonly [number, number];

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

let rt: CadRuntime;
let plate: string;

/** A 40 × 30 × 20 plate and a sketch open on its top face, seen from above at an angle. */
beforeEach(async () => {
  rt = new CadRuntime(kernel, solver);
  endTool();
  useStore.setState({ dialog: null, sketchReport: null, selection: [], hover: null, busy: false, messages: [], status: null, replay: null });
  await useStore.getState().connect(inProcess(rt));
  view.width = 800;
  view.height = 600;
  camera.set({ ...DEFAULT_CAMERA, target: [20, 15, 20], distance: 120 });
  syncCamera(camera.get());
  await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
  await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "outline");
  await mutated({ op: "sketch.finish", params: {} }, "done");
  plate = (await mutated({ op: "solid.extrude", params: { distance: 20, name: "Plate" } }, "plate")).feature;
  await mutated({ op: "sketch.create", params: { plane: { face: { step: plate, role: "top" } } } }, "on the top");
});

/** The top face's edge along x = 40, whose middle is (40, 15). */
const RIGHT = "side:l2|top";
const pos = (id: string) => activeSketch()!.points.find((p) => p.id === id)!.pos;
const lastParams = () => rt.ops.foldedSteps().at(-1)!.params;
const NO_MODS = { ctrl: false, alt: false, shift: false };

async function clickPx(at: { x: number; y: number }): Promise<void> {
  toolMove(at.x, at.y, NO_MODS);
  await toolClick(at.x, at.y, false);
  await useStore.getState().settled();
}
const clickWorld = (p: P3) => clickPx(project(p));
const clickSketch = (p: P2) => clickPx(projector(activeSketch()!)([p[0], p[1]])!);

/** Draws a slanted line well inside the face; its id, its ends and where to click it, clear of its middle. */
async function line(): Promise<{ id: string; start: string; end: string; on: P2 }> {
  const id = (await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[8, 6], [18, 24]], connect: false } }, "a line")).created!.curves[0]!;
  const c = activeSketch()!.curves.find((k) => k.id === id) as { start: string; end: string };
  return { id, start: c.start, end: c.end, on: [10.5, 10.5] };
}

function sel(kind: "edge" | "vertex", role: string): Sel {
  const b = useStore.getState().snapshot!.bodies[0]!;
  return { kind, body: b.name, index: (kind === "edge" ? b.edges : b.vertices!).findIndex((x) => x.ref?.role === role) } as Sel;
}

describe("a body's edges and corners picked by the constraint tools", () => {
  // The tester's report: MidPoint in a sketch on a face ignored the face's own edges.
  it("puts a line's middle, or a point, on the middle of a face's edge with MidPoint, either pick order", async () => {
    const l = await line();
    for (const edgeFirst of [false, true]) {
      startTool("sketch.constraint.midpoint");
      if (edgeFirst) {
        await clickWorld([40, 8, 20]);
        expect(useTool.getState().picks).toEqual([JSON.stringify({ edge: { step: plate, role: RIGHT } })]);
        await clickSketch(l.on);
      } else {
        await clickSketch(l.on);
        await clickWorld([40, 8, 20]);
      }
      expect(useStore.getState().status?.error ?? false).toBe(false);
      const [a, b] = [pos(l.start), pos(l.end)];
      expectClose([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], [40, 15], 1e-6);
      expect(useTool.getState().picks).toEqual([]);
      await mutated({ op: "undo" } as OpCall, "undo");
      expectClose([...pos(l.start)], [8, 6], 1e-9); // the projected edge and the constraint are one step
      expect(activeSketch()!.curves.filter((c) => c.link !== undefined)).toEqual([]);
    }
    await clickSketch([8, 6]);
    await clickWorld([40, 8, 20]);
    expectClose([...pos(l.start)], [40, 15], 1e-6);
  });

  // Upstream coincident_with_a_body_edge_at_its_middle_takes_the_middle (#17920).
  it("takes the edge's middle for Coincident near it, and the edge elsewhere", async () => {
    const l = await line();
    startTool("sketch.constraint.coincident");
    await clickSketch([8, 6]);
    await clickWorld([40, 8, 20]);
    expect(lastParams()).toMatchObject({ a: l.start, b: { edge: { step: plate, role: RIGHT } } });
    expectClose(pos(l.start)[0], 40, 1e-6);
    expect(Math.abs(pos(l.start)[1] - 15)).toBeGreaterThan(1);
    await mutated({ op: "undo" } as OpCall, "undo");
    await clickSketch([8, 6]);
    const mid = project([40, 15, 20]);
    toolMove(mid.x + 4, mid.y, NO_MODS);
    expect(useReference.getState().hover).toMatchObject({ label: "Midpoint" });
    await clickWorld([40, 15, 20]);
    expect(lastParams()).toMatchObject({ b: { midpoint: { edge: { step: plate, role: RIGHT } } } });
    expectClose([...pos(l.start)], [40, 15], 1e-6);
  });

  it("takes a corner for Coincident and only the edge there for Collinear", async () => {
    const l = await line();
    startTool("sketch.constraint.coincident");
    await clickSketch([18, 24]);
    await clickWorld([40, 30, 20]);
    expectClose([...pos(l.end)], [40, 30], 1e-6);
    await mutated({ op: "undo" } as OpCall, "undo");
    startTool("sketch.constraint.collinear");
    await clickSketch(l.on);
    const at = project([40, 29.9, 20]);
    toolMove(at.x, at.y, NO_MODS);
    expect(useStore.getState().hover?.kind).toBe("edge");
  });

  it("lights the edge a click would take, and leaves the sketch's own geometry and Fix alone", async () => {
    const l = await line();
    startTool("sketch.constraint.midpoint");
    const at = project([40, 8, 20]);
    toolMove(at.x, at.y, NO_MODS);
    expect(useStore.getState().hover).toEqual(sel("edge", RIGHT));
    await toolClick(at.x, at.y, false);
    const { bodies } = useStore.getState().snapshot!;
    expect(pickedModel(useTool.getState().picks, bodies)).toEqual({ edges: [sel("edge", RIGHT)], points: [] });
    // What the overlay rings: a corner, and the middle of an edge taken for its middle.
    const corner = bodies[0]!.vertices!.find((v) => v.ref?.role === "side:l2|side:l3|top")!;
    const picks = [{ vertex: corner.ref }, { midpoint: { edge: { step: plate, role: RIGHT } } }].map((x) => JSON.stringify(x));
    expect(pickedModel(["l1", ...picks], bodies)).toEqual({ edges: [sel("edge", RIGHT)], points: [[40, 30, 20], [40, 15, 20]] });
    // A log may hold any text as an entity's id: one that starts like JSON is still an id.
    expect(pickedModel(["{A"], bodies)).toEqual({ edges: [], points: [] });
    const own = projector(activeSketch()!)([l.on[0], l.on[1]])!;
    toolMove(own.x, own.y, NO_MODS);
    expect(useStore.getState().hover).toBeNull();
    const steps = useStore.getState().snapshot!.state.revision;
    startTool("sketch.constraint.fix");
    await clickWorld([40, 8, 20]);
    expect(useStore.getState().snapshot!.state.revision).toBe(steps);
  });

  it("applies MidPoint to a selected point and edge, and starts with a selected edge as its first pick", async () => {
    const l = await line();
    const edge = sel("edge", RIGHT), point: Sel = { kind: "skpoint", id: l.start };
    expect(preselectionCall("sketch.constraint.midpoint", [edge, { ...edge, index: edge.kind === "edge" ? edge.index + 1 : 0 } as Sel])).toBeNull();
    useStore.setState({ selection: [edge, point] });
    await start("sketch.constraint.midpoint");
    await useStore.getState().settled();
    expectClose([...pos(l.start)], [40, 15], 1e-6);
    expect(useStore.getState().tool).toBeNull();
    await mutated({ op: "undo" } as OpCall, "undo");
    useStore.setState({ selection: [edge] });
    await start("sketch.constraint.midpoint");
    expect(useStore.getState().selection).toEqual([]);
    expect(useTool.getState().picks).toHaveLength(1);
    await clickSketch([8, 6]);
    expectClose([...pos(l.start)], [40, 15], 1e-6);
  });

  // Upstream symmetry_args_with: a body's edge counts as a line, so the only one among two points is the line.
  it("mirrors two points about a body's edge with Symmetry, whichever is picked first", async () => {
    const edge = sel("edge", RIGHT);
    const p = (await mutated({ op: "sketch.edit", command: "sketch.point", params: { point: [30, 10] } }, "a point")).created!.points[0]!;
    const q = (await mutated({ op: "sketch.edit", command: "sketch.point", params: { point: [47, 12] } }, "a point")).created!.points[0]!;
    useStore.setState({ selection: [edge] });
    await start("sketch.constraint.symmetry");
    expect(useTool.getState().picks).toHaveLength(1);
    await clickSketch([30, 10]);
    await clickSketch([47, 12]);
    expect(lastParams()).toMatchObject({ a: p, b: q, line: { edge: { step: plate, role: RIGHT } } });
    expectClose((pos(p)[0] + pos(q)[0]) / 2, 40, 1e-6);
  });

  // A constraint's operand reads a component's first placement (projectedGeometry.ts parseOperand), so a pick on another would hold
  // the point somewhere else than under the pointer.
  it("refuses an edge or a corner in a further placement of its component, and takes the first", async () => {
    await mutated({ op: "sketch.finish", params: {} }, "done");
    const part = (await mutated({ op: "execute", id: "component.create", params: { name: "Part" } }, "a part")).component!;
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "its sketch");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 40], p1: [10, 50] } }, "its outline");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    const block = (await mutated({ op: "solid.extrude", params: { distance: 20, name: "Block" } }, "a block")).feature;
    await mutated({ op: "execute", id: "occurrence.copy", params: { component: part, translate: [25, 0, 0] } }, "again beside it");
    await mutated({ op: "execute", id: "component.activate", params: { component: "root" } }, "back to the design");
    await mutated({ op: "sketch.create", params: { plane: { face: { step: plate, role: "top" } } } }, "on the plate again");
    const p = (await mutated({ op: "sketch.edit", command: "sketch.point", params: { point: [20, 35] } }, "a point")).created!.points[0]!;
    const revision = () => useStore.getState().snapshot!.state.revision;
    const steps = revision();
    startTool("sketch.constraint.coincident");
    await clickSketch([20, 35]);
    for (const at of [[35, 43, 20], [35, 50, 20]] as P3[]) {
      const px = project(at);
      toolMove(px.x, px.y, NO_MODS);
      expect(useStore.getState().hover).toBeNull();
      await toolClick(px.x, px.y, false);
      expect(useStore.getState().status).toMatchObject({ error: true });
      expect(useStore.getState().status!.text).toContain("first placement");
      expect(useTool.getState().picks).toEqual([p]);
    }
    expect(revision()).toBe(steps);
    await clickWorld([10, 43, 20]);
    expect(lastParams()).toMatchObject({ a: p, b: { edge: { step: block } } });
    expectClose(pos(p)[0], 10, 1e-6);
    // A selected edge does not say in which place it was selected: the tool starts without it.
    const b = useStore.getState().snapshot!.bodies.find((x) => x.name === "Block")!;
    useStore.setState({ selection: [{ kind: "edge", body: "Block", index: b.edges.findIndex((e) => e.ref !== undefined) }] });
    await start("sketch.constraint.midpoint");
    expect(useTool.getState().picks).toEqual([]);
  });

  it("starts with none of a selection a tool cannot take", async () => {
    const l = await line();
    const edge = sel("edge", RIGHT), corner = sel("vertex", "side:l2|side:l3|top");
    for (const [cmd, selection] of [
      ["sketch.constraint.parallel", [corner]],
      ["sketch.constraint.parallel", [{ kind: "skpoint", id: l.start }]],
      ["sketch.constraint.midpoint", [edge, { kind: "face", body: edge.kind === "edge" ? edge.body : "", index: 0 }]],
    ] as [string, Sel[]][]) {
      useStore.setState({ selection });
      await start(cmd);
      expect(useTool.getState().picks).toEqual([]);
      endTool();
    }
  });

  it("leaves nothing lit for the tool that follows, or when it ends", async () => {
    for (const next of [() => startTool("sketch.line"), endTool]) {
      startTool("sketch.constraint.midpoint");
      const at = project([40, 8, 20]);
      toolMove(at.x, at.y, NO_MODS);
      expect(useStore.getState().hover).toEqual(sel("edge", RIGHT));
      next();
      expect(useStore.getState().hover).toBeNull();
    }
  });
});
