// Where the merged sketch packages met in the sketcher UI (TODOS.md "Sketch packages: where the merged features collide"
// and "what the parallel merges left"): Select All and the Projected Geometries switch against linked reference geometry,
// the snap onto two curves' crossing, the Centre Point Arc running either way, and Coincident with a selected midpoint.
// Driven through the store over an in-process CadRuntime, as the viewport drives the tools.

import { describe, expect, it } from "vitest";
import { selectAllItems } from "../src/ui/selectAll.js";
import { useStore } from "../src/ui/store.js";
import { activeSketch } from "../src/ui/sketch/tools.js";
import { connected, mutated } from "./ui-support.js";

/** A 40 × 30 × 20 plate drawn on XY; the extrude's step. */
async function plate(): Promise<string> {
  await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
  await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "outline");
  await mutated({ op: "sketch.finish", params: {} }, "done");
  return (await mutated({ op: "solid.extrude", params: { distance: 20, name: "Plate" } }, "plate")).feature;
}

describe("linked reference geometry in the sketcher UI", () => {
  // Value: protects=upstream select_all (crates/engine/src/cmd/edit.rs): in an open sketch Select All takes the sketch's
  // own curves and lone points, never a curve or point with a link, so Delete or X after it cannot remove a projection
  // or make it construction; fails_when=selectAllItems takes linked curves or a projected vertex; why_new=#28 × #27
  // collision; seam=selectAllItems.
  it("Select All leaves out projected curves and points", async () => {
    await connected();
    const extrude = await plate();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.project", params: { refs: [{ edge: { step: extrude, role: "side:l3|top" } }, { vertex: { step: extrude, role: "side:l1|side:l2|top" } }] } }, "an edge and a corner");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[5, 5], [15, 5]], infer: false, connect: false } }, "a line");
    await mutated({ op: "sketch.edit", command: "sketch.point", params: { point: [20, 20] } }, "a point");
    const snap = useStore.getState().snapshot!;
    const sk = activeSketch()!;
    const own = sk.curves.filter((c) => c.link === undefined).map((c) => c.id);
    const lone = sk.points.filter((p) => p.link === undefined && p.id !== "origin" && !sk.curves.some((c) => c.type === "line" && (c.start === p.id || c.end === p.id))).map((p) => p.id);
    expect(sk.curves.some((c) => c.link !== undefined) && sk.points.some((p) => p.link !== undefined && !sk.curves.some((c) => c.type === "line" && (c.start === p.id || c.end === p.id)))).toBe(true);
    expect(selectAllItems(snap, new Set())).toEqual([...own.map((id) => ({ kind: "skcurve", id })), ...lone.map((id) => ({ kind: "skpoint", id }))]);
  });
});
