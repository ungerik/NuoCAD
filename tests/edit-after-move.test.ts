// A sketch edited after a move to use an edge of the body the move takes, where the body also has a pocket drawn in that
// sketch: the move waits for the pocket, the pocket for the edit and the edit for the move. The edit was lost without a word
// (found 2026-12-25); now it reads the edge where it was before the move, and the pocket follows it.

import { describe, expect, it } from "vitest";
import { parseLog, serializeLog } from "../src/log/file.js";
import { loadableCommands, loadedParamsError, PilotCadOps, type OpResult } from "../src/ops/cadops.js";
import { expectClose, kernel, meta, must, solver } from "./support.js";

const fresh = () => new PilotCadOps(kernel, solver);
const run = (ops: PilotCadOps, id: string, params: object): OpResult => must(ops.execute(id, params as Record<string, unknown>, meta(ops, id)));
const block = (ops: PilotCadOps) => ops.getState().bodies.find((b) => b.name === "Block")!.measures;
/** The largest x in the sketch: the projected edge's. */
const right = (ops: PilotCadOps, sketch: string) => Math.max(...ops.sketches().find((s) => s.stepId === sketch)!.points.map((p) => p.pos[0]));

/** A 40 × 40 × 10 block, a 5 mm slot through it with the block named as target, and a sketch with a 5 mm square. */
function slotted() {
  const ops = fresh();
  run(ops, "solid.box", { length: 40, width: 40, height: 10, corner: [0, 0, 0], name: "Block" });
  const slot = run(ops, "solid.box", { length: 5, width: 5, height: 30, corner: [30, 30, -5], operation: "cut", targets: ["Block"] }).feature;
  const sketch = run(ops, "sketch.create", { plane: "XY" }).feature;
  run(ops, "sketch.rectangle.two_point", { p0: [0, 0], p1: [5, 5] });
  run(ops, "sketch.finish", {});
  return { ops, slot, sketch };
}

const pocket = (ops: PilotCadOps, sketch: string) => run(ops, "solid.extrude", { sketch, distance: 10, operation: "cut" }).feature;
const move = (ops: PilotCadOps, by: readonly number[], body = "Block") => run(ops, "solid.move", { bodies: [body], translate: by });

/** Edit Sketch: an edge of the slot projected and a further 5 mm square at `x`. */
function edit(ops: PilotCadOps, sketch: string, slot: string, x: number, path?: string[]) {
  must(ops.sketch.edit({ sketch }, meta(ops, "open it")));
  const role = ops.getState().steps.find((s) => s.stepId === slot)!.topology!.edges[0]!.role;
  must(ops.sketch.project({ refs: [{ edge: { step: slot, role }, ...(path ? { path } : {}) }] }, meta(ops, "an edge of the slot")));
  run(ops, "sketch.rectangle.two_point", { p0: [x, 0], p1: [x + 5, 5] });
  run(ops, "sketch.finish", {});
}

function expectReopens(ops: PilotCadOps) {
  const parsed = parseLog(serializeLog(ops.entries(), "2026-12-26T00:00:00.000Z"), loadableCommands(), loadedParamsError);
  if (!parsed.ok) throw new Error(parsed.error.what);
  const cold = PilotCadOps.fromEntries(kernel, solver, parsed.log.entries.map((r) => r.entry));
  expect(cold.getState().bodies).toEqual(ops.getState().bodies);
  expect(cold.getState().steps.map((s) => [s.stepId, s.status])).toEqual(ops.getState().steps.map((s) => [s.stepId, s.status]));
}

const allOk = (ops: PilotCadOps) => expect(ops.getState().steps.filter((s) => s.status !== "ok")).toEqual([]);

describe("a sketch edited to use a body that a later move takes with the sketch's own pocket", () => {
  it("gives the pocket the edit, once and again", () => {
    const { ops, slot, sketch } = slotted();
    pocket(ops, sketch);
    move(ops, [3, 0, 5]);
    edit(ops, sketch, slot, 10);
    expectClose(block(ops).volume_mm3!, 16_000 - 3 * 250);
    expect(block(ops).bbox).toEqual({ min: [3, 0, 5], max: [43, 40, 15] });
    edit(ops, sketch, slot, 20);
    expectClose(block(ops).volume_mm3!, 16_000 - 4 * 250);
    allOk(ops);
    expectReopens(ops);
  });

  it("reads the body after the moves before the pocket and before those after it", () => {
    const { ops, slot, sketch } = slotted();
    move(ops, [2, 0, 0]);
    pocket(ops, sketch);
    move(ops, [3, 0, 0]);
    move(ops, [4, 0, 0]);
    edit(ops, sketch, slot, 10);
    expect(block(ops).bbox).toEqual({ min: [9, 0, 0], max: [49, 40, 10] });
    // The first square is half off the block, which starts at 2 when the pocket is cut.
    expectClose(block(ops).volume_mm3!, 16_000 - 250 - 150 - 250);
    // The edge, the block's corner at 40, moved by the 2 mm before the pocket alone.
    expect(right(ops, sketch)).toBe(42);
    allOk(ops);
    expectReopens(ops);
  });

  it.each(["bodies", "features"] as const)("follows also where the %s went to another component", (how) => {
    const { ops, slot, sketch } = slotted();
    const cut = pocket(ops, sketch);
    const part = run(ops, "component.create", { name: "Part" }).feature;
    const base = ops.getState().steps[0]!.stepId;
    if (how === "bodies") run(ops, "component.move_bodies", { bodies: ["Block"], component: part });
    else run(ops, "component.move_features", { features: [base, slot, sketch, cut], component: part });
    edit(ops, sketch, slot, 10);
    expectClose(block(ops).volume_mm3!, 16_000 - 3 * 250);
    allOk(ops);
    expectReopens(ops);
  });

  it("reads an edge named by its placement in the component the block went to later", () => {
    const { ops, slot, sketch } = slotted();
    pocket(ops, sketch);
    const part = run(ops, "component.create", { name: "Part" }).feature;
    run(ops, "component.move_bodies", { bodies: ["Block"], component: part });
    edit(ops, sketch, slot, 10, [part]);
    expectClose(block(ops).volume_mm3!, 16_000 - 3 * 250);
    expect(right(ops, sketch)).toBe(40);
    allOk(ops);
    expectReopens(ops);
  });

  it("follows also where the edge comes through another edited sketch", () => {
    const { ops, slot, sketch: guide } = slotted();
    const sketch = run(ops, "sketch.create", { plane: "XY" }).feature;
    run(ops, "sketch.rectangle.two_point", { p0: [0, 0], p1: [5, 5] });
    run(ops, "sketch.finish", {});
    pocket(ops, sketch);
    move(ops, [3, 0, 0]);
    edit(ops, guide, slot, 20);
    const curve = ops.sketches().find((s) => s.stepId === guide)!.curves[0]!.id;
    must(ops.sketch.edit({ sketch }, meta(ops, "open it")));
    must(ops.sketch.project({ refs: [{ sketch: guide, curve }] }, meta(ops, "a line of the other sketch")));
    run(ops, "sketch.rectangle.two_point", { p0: [10, 0], p1: [15, 5] });
    run(ops, "sketch.finish", {});
    expectClose(block(ops).volume_mm3!, 16_000 - 3 * 250);
    allOk(ops);
    expectReopens(ops);
  });

  it("still waits for a move that nothing drawn in the sketch is behind", () => {
    const { ops, slot, sketch } = slotted();
    move(ops, [3, 0, 0]);
    edit(ops, sketch, slot, 10);
    expect(right(ops, sketch)).toBe(43);
    allOk(ops);
  });
});
