// Box selection (src/view/boxSel.ts, src/ui/viewport/boxSelect.ts, take.ts): what a rectangle or a lasso takes, in an
// open sketch, on the model and for an open dialog's input, with the cases of upstream's tests (ui-egui selection.rs and
// viewport.rs, the marquee's, read at solidcraft 0b976da3).

import { beforeEach, describe, expect, it } from "vitest";
import type { CadRuntime } from "../src/runtime/runtime.js";
import { boxFromDrag, boxTakes, lassoThrough } from "../src/view/boxSel.js";
import { useStore, type Sel } from "../src/ui/store.js";
import { startTool } from "../src/ui/sketch/tools.js";
import { boxCancel, boxMove, boxPress, boxRelease, useBox } from "../src/ui/viewport/boxSelect.js";
import { toggleFilter, useSelectMode } from "../src/ui/viewport/selectMode.js";
import { camera } from "../src/ui/viewport/camera.js";
import { project, syncCamera } from "../src/ui/viewport/view.js";
import { connected, mutated, screenOf, sketchOnXY } from "./ui-support.js";

type At = { x: number; y: number };

/** A drag with the left button from `a` through `via` to the last point. */
function drag(points: readonly At[], add = false): void {
  boxPress(points[0]!.x, points[0]!.y);
  for (const p of points.slice(1)) boxMove(p.x, p.y);
  boxRelease(add);
}
const sels = () => useStore.getState().selection;
const ids = (kind: Sel["kind"]) => sels().flatMap((x) => (x.kind === kind && "id" in x ? [x.id] : [])).sort();
const bodies = () => sels().flatMap((x) => (x.kind === "body" ? [x.body] : [])).sort();

beforeEach(() => {
  boxCancel();
  useSelectMode.setState({ mode: "faces", off: new Set(), lasso: false });
});

describe("the shape", () => {
  const line = [{ x: 10, y: 10 }, { x: 60, y: 10 }];
  it("is a window dragged to the right, a crossing dragged to the left", () => {
    const window = boxFromDrag({ x: 0, y: 0 }, { x: 40, y: 20 }), crossing = boxFromDrag({ x: 40, y: 20 }, { x: 0, y: 0 });
    expect([window.crossing, crossing.crossing]).toEqual([false, true]);
    expect([boxTakes(window, line), boxTakes(crossing, line)]).toEqual([false, true]);
    expect(boxTakes(boxFromDrag({ x: 0, y: 20 }, { x: 70, y: 0 }), line)).toBe(true); // to the right, upward too
  });

  it("crosses a line that has no end inside", () => {
    expect(boxTakes(boxFromDrag({ x: 40, y: 20 }, { x: 30, y: 0 }), line)).toBe(true);
    expect(boxTakes(boxFromDrag({ x: 40, y: 40 }, { x: 30, y: 20 }), line)).toBe(false);
  });

  it("is a lasso that takes what lies wholly inside, whichever way it is drawn", () => {
    const around = [{ x: 0, y: 0 }, { x: 80, y: 0 }, { x: 80, y: 30 }, { x: 0, y: 30 }], half = [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 30 }, { x: 0, y: 30 }];
    expect([boxTakes(lassoThrough(around), line), boxTakes(lassoThrough([...around].reverse()), line)]).toEqual([true, true]);
    expect([boxTakes(lassoThrough(half), line), boxTakes(lassoThrough([...half].reverse()), line)]).toEqual([false, false]);
  });
});

describe("in an open sketch", () => {
  /** Two lines apart: l1 from (0, 5) to (10, 5), l2 from (0, 12) to (10, 12). */
  beforeEach(async () => {
    await sketchOnXY();
    camera.set({ ...camera.get(), yaw: 0, pitch: Math.PI / 2 - 1e-3 }); // from above, where the pixels run as x and y do
    syncCamera(camera.get());
    for (const y of [5, 12]) await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, y], [10, y]], connect: false } }, "a line");
  });

  it("takes the curves and points inside a window, and what a crossing touches", () => {
    drag([screenOf([-2, 8]), screenOf([12, 2])]);
    expect(ids("skcurve")).toEqual(["l1"]);
    expect(ids("skpoint")).toHaveLength(2);
    drag([screenOf([5, 14]), screenOf([4, 2])]);
    expect(ids("skcurve")).toEqual(["l1", "l2"]);
    expect(ids("skpoint")).toEqual([]);
  });

  // Upstream #33163: Delete takes a point's curves with it, so a window over one end of a line selects nothing.
  it("leaves out a point whose curve the window leaves out", () => {
    drag([screenOf([-2, 8]), screenOf([5, 2])]);
    expect(sels()).toEqual([]);
  });

  it("replaces the selection, and adds to it with Shift or Ctrl", () => {
    drag([screenOf([-2, 8]), screenOf([12, 2])]);
    drag([screenOf([-2, 14]), screenOf([12, 10])], true);
    expect(ids("skcurve")).toEqual(["l1", "l2"]);
    drag([screenOf([-2, 14]), screenOf([12, 10])]);
    expect(ids("skcurve")).toEqual(["l2"]);
    drag([screenOf([20, 30]), screenOf([22, 28])]);
    expect(sels()).toEqual([]);
  });

  it("follows the pick filters", () => {
    toggleFilter("sketch_points");
    drag([screenOf([-2, 8]), screenOf([12, 2])]);
    expect([ids("skcurve"), ids("skpoint")]).toEqual([["l1"], []]);
    toggleFilter("sketch_points");
    toggleFilter("sketch_curves");
    drag([screenOf([-2, 14]), screenOf([12, 2])]);
    expect(ids("skcurve")).toEqual([]);
    expect(ids("skpoint").length).toBeGreaterThan(0);
  });

  it("fills a dialog's input whatever the pick filters leave out of a selection, as a click does", () => {
    toggleFilter("sketch_curves");
    useStore.getState().openDialog({ kind: "offset", curves: [] } as never);
    drag([screenOf([-2, 14]), screenOf([12, 2])]);
    expect((useStore.getState().dialog as unknown as { curves: readonly string[] }).curves).toEqual(["l1", "l2"]);
    useStore.getState().cancelDialog();
  });

  it("draws a lasso when the drag's shape is one", () => {
    useSelectMode.setState({ lasso: true });
    drag([[-2, 8], [12, 8], [12, 2], [-2, 2]].map((p) => screenOf(p as [number, number])));
    expect(ids("skcurve")).toEqual(["l1"]);
  });

  it("draws none while a tool is out, and drops the one being drawn when a tool starts or Esc cancels it", () => {
    const [a, b] = [screenOf([-2, 14]), screenOf([12, 2])];
    boxPress(a.x, a.y);
    boxMove(b.x, b.y);
    expect(useBox.getState()).toMatchObject({ inSketch: true, box: { crossing: false } });
    startTool("sketch.line");
    expect(useBox.getState().box).toBeNull();
    drag([a, b]);
    expect(sels()).toEqual([]);
    useStore.setState({ tool: null });
    boxPress(a.x, a.y);
    boxMove(b.x, b.y);
    expect(boxCancel()).toBe(true);
    boxRelease(false);
    expect(sels()).toEqual([]);
  });
});

describe("on the model", () => {
  let rt: CadRuntime;
  /** Two 10 mm boxes, Left at x -20…-10 and Right at 10…20. */
  beforeEach(async () => {
    rt = await connected();
    for (const [name, x] of [["Left", -15], ["Right", 15]] as const) await mutated({ op: "execute", id: "solid.box", params: { length: 10, width: 10, height: 10, center: [x, 0, 5], name } } as never, name);
  });
  const px = (p: [number, number, number]) => project(p);
  /** The pixel rectangle around a body, `pad` px beyond it. */
  const around = (name: string, pad = 6): [At, At] => {
    const s = useStore.getState(), mesh = s.meshes.get(s.snapshot!.bodies.find((b) => b.name === name)!.meshId)!;
    const at = Array.from({ length: mesh.positions.length / 3 }, (_, i) => px([...mesh.positions.subarray(3 * i, 3 * i + 3)] as [number, number, number]));
    const [xs, ys] = [at.map((p) => p.x), at.map((p) => p.y)];
    return [{ x: Math.min(...xs) - pad, y: Math.min(...ys) - pad }, { x: Math.max(...xs) + pad, y: Math.max(...ys) + pad }];
  };

  it("takes whole bodies: a window those inside it, a crossing those it touches", () => {
    const [a, b] = around("Left"), half = { x: (a.x + b.x) / 2, y: b.y };
    drag([a, b]);
    expect(sels()).toEqual([{ kind: "body", body: "Left" }]);
    drag([a, half]);
    expect(sels()).toEqual([]);
    drag([half, a]);
    expect(bodies()).toEqual(["Left"]);
    drag(around("Right"), true);
    expect(bodies()).toEqual(["Left", "Right"]);
  });

  it("takes bodies whatever the mode, and no hidden one", () => {
    useSelectMode.setState({ mode: "features", off: new Set(["faces", "edges"]) });
    drag(around("Left"));
    expect(bodies()).toEqual(["Left"]);
    useStore.setState({ hiddenBodies: new Set(["Left"]) });
    drag(around("Left"));
    expect(sels()).toEqual([]);
    useStore.setState({ hiddenBodies: new Set() });
  });

  // Upstream a_marquee_in_a_dialog_that_asks_for_edges_takes_no_region: the input's own kind, and nothing else.
  it("fills the open dialog's input, as clicks do", () => {
    useStore.getState().openDialog({ kind: "fillet", edges: [], radius: "2 mm" });
    const edges = () => (useStore.getState().dialog as { edges: readonly unknown[] }).edges;
    drag(around("Left"));
    expect(edges()).toHaveLength(12);
    drag(around("Right"), true);
    expect(edges()).toHaveLength(24);
    drag(around("Right"));
    expect(edges()).toHaveLength(12);
    drag([{ x: 2, y: 2 }, { x: 8, y: 8 }]); // nothing in it: the picks stay
    expect(edges()).toHaveLength(12);
    expect(sels()).toEqual([]);
    expect(rt.ops.foldedSteps()).toHaveLength(2);
  });

  it("takes an imported mesh by its triangles when no line is drawn on it", () => {
    const s = useStore.getState(), id = s.snapshot!.bodies.find((b) => b.name === "Left")!.meshId, mesh = s.meshes.get(id)!;
    const [a, b] = around("Left"), half = { x: (a.x + b.x) / 2, y: b.y };
    useStore.setState({ meshes: new Map([...s.meshes, [id, { ...mesh, lines: new Float32Array(0), edges: [] }]]) });
    drag([a, b]);
    expect(bodies()).toEqual(["Left"]);
    drag([a, half]);
    expect(sels()).toEqual([]);
    drag([half, a]);
    expect(bodies()).toEqual(["Left"]);
  });

  it("moves only bodies of the active component", async () => {
    await mutated({ op: "execute", id: "component.create", params: { name: "Part", activate: true } } as never, "a component");
    useStore.getState().openDialog({ kind: "moveBodies", bodies: [], features: [], active: "bodies" } as never);
    drag([...around("Left")]);
    expect((useStore.getState().dialog as { bodies: readonly unknown[] }).bodies).toEqual([]);
    await mutated({ op: "execute", id: "component.activate", params: { component: "root" } } as never, "the design");
    drag([...around("Left")]);
    expect((useStore.getState().dialog as { bodies: readonly unknown[] }).bodies).toHaveLength(1);
    useStore.getState().cancelDialog();
  });
});
