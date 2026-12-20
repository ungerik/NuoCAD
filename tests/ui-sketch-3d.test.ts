// 3D sketches in the UI (step W1 of docs/plans/2026-12-18-3d-sketches.md, as upstream's sketch3d.rs, sketch_palette.rs
// and lib.rs at b01cd951): 3D Sketch on the toolbar, the 3D curves picked, selected and deleted as the sketch's own,
// their drawn points and control polygons, and the Sketch Grid honouring the sketch's own option.

import { describe, expect, it } from "vitest";
import { start } from "../src/ui/actions.js";
import { BY_ID, IMPLEMENTED, panelCommands } from "../src/ui/commands.js";
import { useStore } from "../src/ui/store.js";
import { dragPress } from "../src/ui/sketch/drag.js";
import { sketchSelAt } from "../src/ui/sketch/SketchOverlay.js";
import { activeSketch } from "../src/ui/sketch/tools.js";
import { chooseSketchGrid, sketchGridShown } from "../src/ui/sketch/grid.js";
import { controlPolygons, drawnPoints, isWireId, wireBounds } from "../src/ui/sketch/wires.js";
import { toScreen } from "../src/ui/viewport/view.js";
import { connected, mutated, sketchOnXY } from "./ui-support.js";

type Vec3 = [number, number, number];

const at = (p: Vec3) => toScreen(p)!;
const mid = (a: Vec3, b: Vec3): Vec3 => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];

/** A 3D sketch open, made through the toolbar's 3D Sketch. */
async function sketch3d(): Promise<void> {
  await connected();
  await start("sketch.create3d");
  await useStore.getState().settled();
}

describe("3D Sketch on the toolbar", () => {
  // Value: protects=upstream lib.rs start (#19426): 3D Sketch opens a sketch at once, with 3D on and no plane to pick;
  // fails_when=it opens the Create Sketch dialog, the sketch is flat, or a second one opens inside the first;
  // why_new=step W1 of the 3D sketches plan; seam=start() as the toolbar button calls it.
  it("opens a 3D sketch at once, and none inside an open one", async () => {
    expect(IMPLEMENTED.has("sketch.create3d")).toBe(true);
    expect(panelCommands("SOLID", "CREATE").map((c) => c.id)).toContain("sketch.create3d");
    expect(BY_ID.get("sketch.create3d")?.label).toBe("3D Sketch");
    await sketch3d();
    const s = useStore.getState();
    expect(s.dialog).toBeNull();
    const sk = activeSketch()!;
    expect(sk.options?.three_d).toBe(true);
    const sketches = s.snapshot!.sketches.length;
    await start("sketch.create3d");
    expect(useStore.getState().snapshot!.sketches.length).toBe(sketches);
    expect(useStore.getState().status?.text ?? "").toMatch(/finish the open sketch first/);
  });
});

describe("3D curves in the view", () => {
  // Value: protects=upstream sketch3d.rs show and view.rs sketch_lines: a 3D curve is picked by its id, a 3D point as a
  // point, Delete removes what is selected, and neither is dragged on the plane; fails_when=a click on a 3D curve picks
  // nothing or a planar entity, Delete leaves it, or a press starts a planar drag the engine refuses; why_new=step W1;
  // seam=sketchSelAt, the selection, start("sketch.delete") and dragPress, as the viewport calls them.
  it("are picked, selected and deleted as the sketch's own", async () => {
    await sketch3d();
    const a: Vec3 = [0, 0, 0], b: Vec3 = [20, 0, 10], c: Vec3 = [20, 15, 10], q: Vec3 = [-10, 5, 8];
    await mutated({ op: "sketch.edit", command: "sketch.line3d", params: { points: [a, b, c] } }, "a bent rail");
    await mutated({ op: "sketch.edit", command: "sketch.point3d", params: { point: q } }, "a 3D point");
    const sk = activeSketch()!;
    const [w1, w2] = sk.wires!.filter((w) => w.fit.length === 2);
    const point = sk.wires!.find((w) => w.fit.length === 1)!;
    expect(isWireId(sk, w1!.id)).toBe(true);
    const m = at(mid(a, b));
    expect(sketchSelAt(sk, m.x, m.y)).toEqual({ kind: "skcurve", id: w1!.id });
    const p = at(q);
    expect(sketchSelAt(sk, p.x + 3, p.y)).toEqual({ kind: "skpoint", id: point.id });
    // Moving one is sketch.move3d (step W3): no planar drag starts.
    expect(dragPress(m.x, m.y)).toBe(false);
    expect(dragPress(p.x, p.y)).toBe(false);
    // The drawn points: two ends a leg, and the 3D point.
    expect(drawnPoints(sk)).toHaveLength(5);
    expect(wireBounds(sk)).toContainEqual(c);

    useStore.setState({ selection: [{ kind: "skcurve", id: w1!.id }, { kind: "skpoint", id: point.id }] });
    await start("sketch.delete");
    await useStore.getState().settled();
    const left = activeSketch()!.wires ?? [];
    expect(left.map((w) => w.id)).toEqual([w2!.id]);
  });

  // Value: protects=upstream sketch3d.rs control_polygons: a control point spline shows the polygon through its control
  // points, which lie off the curve; fails_when=the polygon is missing or runs through the sampled curve instead;
  // why_new=step W1; seam=controlPolygons, as the overlay draws it.
  it("show a control point spline's control polygon", async () => {
    await sketch3d();
    const pts: Vec3[] = [[0, 0, 0], [10, 10, 5], [20, -10, 5], [30, 0, 0]];
    await mutated({ op: "sketch.edit", command: "sketch.spline3d.control_point", params: { points: pts } }, "a control spline");
    const sk = activeSketch()!;
    expect(controlPolygons(sk)).toEqual([pts]);
    // The curve itself passes the ends, not the inner control points.
    const curve = sk.wires![0]!.pts;
    expect(curve[0]).toEqual(pts[0]);
    expect(curve[curve.length - 1]).toEqual(pts[3]);
    expect(curve.some((p) => p[0] === 10 && p[1] === 10)).toBe(false);
  });
});

describe("the Sketch Grid and the sketch's own option", () => {
  // Value: protects=upstream sketch_palette.rs (the grid is the sketch's option, `sketch.options grid`): a step that hides
  // the grid hides it in the view and the palette, and turning it on again turns the option on too; fails_when=the grid
  // still shows after sketch.options {grid: false}, or the box turns it on in the session while the option keeps it off;
  // why_new=step W1 (D9: sketch.options takes grid); seam=sketchGridShown and chooseSketchGrid.
  it("hides with the option and shows again from the palette", async () => {
    await sketchOnXY();
    const id = activeSketch()!.stepId;
    expect(sketchGridShown(id)).toBe(true);
    await mutated({ op: "sketch.edit", command: "sketch.options", params: { grid: false } }, "hide the grid");
    expect(sketchGridShown(id)).toBe(false);
    chooseSketchGrid(true);
    await useStore.getState().settled();
    expect(activeSketch()!.options?.hide_grid).toBeUndefined();
    expect(sketchGridShown(id)).toBe(true);
    // Turning the grid off in the UI persists `sketch.options { grid: false }` on the sketch too (plan D9).
    chooseSketchGrid(false);
    await useStore.getState().settled();
    expect(activeSketch()!.options?.hide_grid).toBe(true);
    expect(sketchGridShown(id)).toBe(false);
    chooseSketchGrid(true);
    await useStore.getState().settled();
  });
});
