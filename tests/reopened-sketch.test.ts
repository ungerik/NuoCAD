// A finished sketch opened again (Edit Sketch) stands later in the log than the steps built on it, which wait for it. The
// steps that read those bodies kept no place of their own: a fillet named by an edge of the first extrude was built before
// the joins and cuts between them, and the next step took the body as it stood before those: material gone, every step ok
// (found 2026-12-14 and 2026-12-27). Every step that reads or changes bodies now keeps its place among the steps that change
// them. tests/sessions-reopen.test.ts opens every sketch of every recording again; here are edits, and what replay does
// where no order suits every step.

import { describe, expect, it } from "vitest";
import { PilotCadOps, replaySteps, type OpResult } from "../src/ops/cadops.js";
import type { FoldedStep } from "../src/log/document.js";
import { Replayer } from "../src/ops/replay.js";
import { OUTLINE_BEFORE } from "../src/sketch/link.js";
import type { SketchLine } from "../src/sketch/model.js";
import { expectClose, kernel, meta, must, solver } from "./support.js";

const run = (ops: PilotCadOps, id: string, params: object): OpResult => must(ops.execute(id, params as Record<string, unknown>, meta(ops, id)));
const fresh = () => new PilotCadOps(kernel, solver);
const body = (ops: PilotCadOps, name: string) => ops.getState().bodies.find((b) => b.name === name)!.measures;
const allOk = (ops: PilotCadOps) => expect(ops.getState().steps.filter((s) => s.status !== "ok")).toEqual([]);
const names = (ops: PilotCadOps) => ops.getState().bodies.map((b) => b.name);
const corner = (step: string, a: number, b: number) => ({ step, role: `side:l${a}|side:l${b}` });

/** A sketch on `plane` with one rectangle. */
function rectangle(ops: PilotCadOps, plane: unknown, p0: readonly number[], p1: readonly number[]): string {
  const sketch = run(ops, "sketch.create", { plane }).feature;
  run(ops, "sketch.rectangle.two_point", { p0, p1 });
  run(ops, "sketch.finish", {});
  return sketch;
}

/** Edit Sketch, with `draw` between it and Finish Sketch. */
function reopen(ops: PilotCadOps, sketch: string, draw: () => void = () => undefined): void {
  run(ops, "sketch.edit", { sketch });
  draw();
  run(ops, "sketch.finish", {});
}

/** The to-do's recipe (2026-12-14): a 100 × 40 × 14 base, two bolt pads joined and their holes cut from a sketch on its top,
 *  optionally a housing combined into it, and optionally its four corners rounded. */
function pillowBlock({ combine, fillet }: { combine: boolean; fillet: boolean }) {
  const ops = fresh();
  const outline = rectangle(ops, "XY", [-50, -20], [50, 20]);
  const base = run(ops, "solid.extrude", { sketch: outline, distance: 14, name: "Base" }).feature;
  const bolts = run(ops, "sketch.create", { plane: { face: { step: base, role: "top" } } }).feature;
  for (const x of [-40, 40]) for (const radius of [9, 5]) run(ops, "sketch.circle.center", { center: [x, 0], radius });
  run(ops, "sketch.finish", {});
  run(ops, "solid.extrude", { sketch: bolts, distance: 3, operation: "join", profiles: [{ point: [-47, 0] }, { point: [47, 0] }] });
  run(ops, "solid.extrude", { sketch: bolts, distance: 20, direction: "negative", operation: "cut", profiles: [{ point: [-40, 0] }, { point: [40, 0] }] });
  if (combine) {
    run(ops, "solid.box", { length: 30, width: 20, height: 40, corner: [-15, -10, 0], name: "Housing" });
    run(ops, "solid.combine", { target: "Base", tools: ["Housing"], operation: "join" });
  }
  if (fillet) run(ops, "solid.fillet", { edges: [corner(base, 1, 2), corner(base, 2, 3), corner(base, 3, 4), corner(base, 1, 4)], radius: 5 });
  return { ops, outline, bolts };
}

describe("a sketch opened again", () => {
  it.each([
    { combine: true, fillet: true },
    { combine: false, fillet: true },
    { combine: true, fillet: false },
  ])("takes two more circles and keeps every later feature (combine $combine, fillet $fillet)", (with_) => {
    const { ops, outline, bolts } = pillowBlock(with_);
    const before = body(ops, "Base");
    reopen(ops, bolts);
    reopen(ops, outline);
    expectClose(body(ops, "Base").volume_mm3!, before.volume_mm3!);
    expect(body(ops, "Base").faces).toBe(before.faces);
    reopen(ops, outline, () => { for (const center of [[-32, -14], [32, 14]]) run(ops, "sketch.circle.center", { center, radius: 3 }); });
    expectClose(body(ops, "Base").volume_mm3!, before.volume_mm3! - 2 * Math.PI * 9 * 14);
    expect(body(ops, "Base").faces).toBe(before.faces + 2);
    allOk(ops);
  });

  it("leaves a sketch that cuts a body with its plane the body as it stands there", () => {
    const ops = fresh();
    const outline = rectangle(ops, "XY", [0, 0], [40, 40]);
    const base = run(ops, "solid.extrude", { sketch: outline, distance: 10, name: "Block" }).feature;
    const wall = rectangle(ops, { face: { step: base, role: "top" } }, [0, 30], [40, 40]);
    run(ops, "solid.extrude", { sketch: wall, distance: 20, operation: "join", targets: ["Block"] });
    const section = run(ops, "sketch.create", { plane: { origin: [20, 0, 0], x_dir: [0, 1, 0], y_dir: [0, 0, 1] } }).feature;
    run(ops, "sketch.intersect", { refs: [{ body: { step: base } }] });
    run(ops, "sketch.finish", {});
    const top = () => Math.max(...ops.sketches().find((s) => s.stepId === section)!.points.map((p) => p.pos[1]));
    expect(top()).toBe(30);
    reopen(ops, outline);
    expect(top()).toBe(30);
    allOk(ops);
  });

  it("leaves construction geometry on the body as it stands there, after a cut whose sketch is opened later", () => {
    const ops = fresh();
    const outline = rectangle(ops, "XY", [0, 0], [40, 40]);
    const base = run(ops, "solid.extrude", { sketch: outline, distance: 10, name: "Block" }).feature;
    const notch = rectangle(ops, "XY", [30, -5], [45, 45]);
    run(ops, "solid.extrude", { sketch: notch, distance: 20, operation: "cut", targets: ["Block"] });
    const edges = ops.getState().steps.find((s) => s.stepId === base)!.topology!.edges;
    const front = { edge: { step: base, role: edges.find((e) => Math.hypot(e.midpoint[0] - 20, e.midpoint[1], e.midpoint[2] - 10) < 1e-6)!.role } };
    run(ops, "construct.point.along_path", { path: front, t: 1, name: "End" });
    run(ops, "construct.plane.along_path", { path: front, t: 0.5, name: "Middle" });
    const built = () => { const { points, planes } = ops.getState(); return { end: points![0]!.at, middle: planes![0]!.frame.origin }; };
    const before = built();
    expectClose(before.end[0], 30);
    expectClose(before.middle[0], 15);
    reopen(ops, outline);
    reopen(ops, notch);
    allOk(ops);
    expect(built()).toEqual(before);
  });

  it("keeps the bodies in the order the design makes them", () => {
    const ops = fresh();
    const first = rectangle(ops, "XY", [0, 0], [10, 10]);
    run(ops, "solid.extrude", { sketch: first, distance: 10, name: "First" });
    run(ops, "solid.box", { length: 5, width: 5, height: 5, corner: [30, 0, 0], name: "Second" });
    reopen(ops, first);
    expect(names(ops)).toEqual(["First", "Second"]);
  });

  it("joins a component's body before its component is placed a second time", () => {
    const ops = fresh();
    const part = run(ops, "component.create", { name: "Pegs" }).feature;
    run(ops, "component.activate", { component: part });
    run(ops, "solid.box", { length: 5, width: 5, height: 20, corner: [0, 0, 0], name: "Peg" });
    run(ops, "component.activate", { component: "root" });
    expect(ops.getState().bodies[0]!.component).toBe(part);
    run(ops, "solid.box", { length: 30, width: 30, height: 2, corner: [10, 0, 0], name: "Plate" });
    const foot = rectangle(ops, "XY", [0, 0], [15, 5]);
    // A join across components is refused where a part it takes is placed more than once.
    run(ops, "solid.extrude", { sketch: foot, distance: 5, operation: "join", targets: ["Plate", "Peg"] });
    const before = body(ops, "Plate");
    run(ops, "occurrence.copy", { component: part, transform: [1, 0, 0, 50, 0, 1, 0, 0, 0, 0, 1, 0] });
    reopen(ops, foot);
    expectClose(body(ops, "Plate").volume_mm3!, before.volume_mm3!);
    allOk(ops);
  });

  it("mirrors a component's part as it is once every step of the component has run, also one after a cut from outside", () => {
    const ops = fresh();
    const part = run(ops, "component.create", { name: "Part" }).feature;
    run(ops, "component.activate", { component: part });
    const outline = rectangle(ops, "XY", [10, 0], [30, 20]);
    run(ops, "solid.extrude", { sketch: outline, distance: 20, name: "Block" });
    run(ops, "component.activate", { component: "root" });
    must(ops.component.mirror({ components: ["Part:1"], plane: "YZ", as: "opposite_hand" }, meta(ops, "the other hand")));
    run(ops, "component.activate", { component: "root" });
    run(ops, "solid.box", { length: 5, width: 5, height: 30, corner: [15, 5, -5], operation: "cut", targets: ["Block"] });
    run(ops, "component.activate", { component: part });
    // The mirror waits for this step, the last of the component. The cut before it does not wait for the mirror.
    run(ops, "solid.box", { length: 5, width: 5, height: 5, corner: [100, 0, 0], name: "Pin" });
    const cut = () => ["Block", "Block (mirror)"].map((n) => Math.round(body(ops, n).volume_mm3!));
    expect(cut()).toEqual([7500, 7500]);
    reopen(ops, outline);
    expect(cut()).toEqual([7500, 7500]);
    allOk(ops);
  });

  it("leaves a thickened wall on its surface, which a later move took along", () => {
    const ops = fresh();
    const sheet = (name: string, y: number) => {
      const sketch = run(ops, "sketch.create", { plane: "XY" }).feature;
      run(ops, "sketch.line", { points: [[0, y], [10, y]] });
      run(ops, "sketch.finish", {});
      run(ops, "surface.extrude", { sketch, distance: 10, curves: ["l1"], name });
      return sketch;
    };
    sheet("A", 0), sheet("B", 50);
    const one = run(ops, "solid.move", { bodies: ["A"], translate: [100, 0, 0] }).feature;
    const other = sheet("C", 90);
    const two = run(ops, "solid.move", { bodies: ["B"], translate: [0, 0, 200] }).feature;
    run(ops, "surface.thicken", { bodies: ["A"], thickness: 2, name: "Wall" });
    must(ops.amend(one, { bodies: ["B"] }, meta(ops, "the first move takes B")));
    must(ops.amend(two, { bodies: ["A"] }, meta(ops, "the second takes A")));
    expect(body(ops, "Wall").bbox.min[2]).toBeCloseTo(200, 6);
    reopen(ops, other);
    expect(body(ops, "Wall").bbox.min[2]).toBeCloseTo(200, 6);
    allOk(ops);
  });

  it("leaves a converted mesh where a later move took it", () => {
    const ops = fresh();
    const at = [[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0], [0, 0, 10], [10, 0, 10], [10, 10, 10], [0, 10, 10]];
    const sides = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
    const stl = `solid c\n${sides.map((t) => `facet normal 0 0 0\nouter loop\n${t.map((i) => `vertex ${at[i]!.join(" ")}`).join("\n")}\nendloop\nendfacet`).join("\n")}\nendsolid c\n`;
    const asset = must(ops.addAsset(new TextEncoder().encode(stl))).asset;
    const scan = run(ops, "file.insert_mesh", { path: asset, name: "Scan", units: "mm", gap: 0 }).component!;
    const mesh = names(ops)[0]!;
    run(ops, "component.activate", { component: "root" });
    run(ops, "solid.box", { length: 5, width: 5, height: 5, corner: [0, 50, 0], name: "Other" });
    const one = run(ops, "solid.move", { bodies: [mesh], translate: [100, 0, 0] }).feature;
    const foot = rectangle(ops, "XY", [0, 90], [10, 100]);
    run(ops, "solid.extrude", { sketch: foot, distance: 5, name: "Foot" });
    const two = run(ops, "solid.move", { bodies: ["Other"], translate: [0, 0, 200] }).feature;
    run(ops, "component.activate", { component: scan });
    run(ops, "mesh.convert", { body: mesh });
    run(ops, "component.activate", { component: "root" });
    must(ops.amend(one, { bodies: ["Other"] }, meta(ops, "the first move takes the other")));
    must(ops.amend(two, { bodies: [mesh] }, meta(ops, "the second takes the mesh")));
    const placed = () => [body(ops, mesh).faces, Math.round(body(ops, mesh).bbox.min[2])];
    expect(placed()).toEqual([6, 200]);
    reopen(ops, foot);
    expect(placed()).toEqual([6, 200]);
    allOk(ops);
  });
});

describe("a sketch opened again to use an edge of a body that a later step changed", () => {
  const WHOLE = [[0, 0], [60, 0]], start = "this sketch uses the body as it was before step ";
  /** A 60 × 30 × 10 plate with a pocket, `change` after it, and the pocket's sketch opened again to project the plate's
   *  front edge: what the sketch has while it is open and once it is finished. */
  function pocketed(change: (ops: PilotCadOps, plate: string) => string) {
    const ops = fresh();
    const plate = run(ops, "solid.box", { length: 60, width: 30, height: 10, corner: [0, 0, 0], name: "Plate" }).feature;
    const sketch = rectangle(ops, "XY", [20, 10], [40, 20]);
    run(ops, "solid.extrude", { sketch, distance: 5, operation: "cut", targets: ["Plate"], profiles: [{ point: [30, 15] }] });
    const later = change(ops, plate);
    const projected = () => {
      const { curves, points } = ops.sketches().find((s) => s.stepId === sketch)!;
      const line = curves.find((c): c is SketchLine => c.type === "line" && c.link !== undefined)!;
      return [line.start, line.end].map((id) => points.find((p) => p.id === id)!.pos.map((v) => Math.round(v * 1e6) / 1e6)).sort((p, q) => p[0]! - q[0]!);
    };
    run(ops, "sketch.edit", { sketch });
    const drawn = run(ops, "sketch.project", { refs: [{ edge: { step: plate, role: "+z|-y" } }] });
    expect(drawn.warnings).toEqual([]);
    const open = projected();
    const { warnings } = run(ops, "sketch.finish", {});
    allOk(ops);
    return { ops, sketch, later, open, done: projected(), warnings };
  }

  it("says at Finish Sketch that it takes the edge as it was before a fillet, until the fillet is gone", () => {
    const { ops, sketch, later, open, done, warnings } = pocketed((o, plate) => run(o, "solid.fillet", { edges: [{ step: plate, role: "+x|-y" }], radius: 5 }).feature);
    expect(open).toEqual([[0, 0], [55, 0]]);
    expect(done).toEqual(WHOLE);
    expect(warnings).toEqual([`${start}${later} (solid.fillet): a shape drawn from this sketch comes before it, so what the sketch projects from the body is not what it shows while it is open; use a new sketch to follow the body as it is now`]);
    expect(warnings[0]!.startsWith(OUTLINE_BEFORE)).toBe(true);
    // Said once: opened again, the sketch shows the edge it has.
    run(ops, "sketch.edit", { sketch });
    expect(run(ops, "sketch.finish", {}).warnings).toEqual([]);
    const warned = () => replaySteps(ops).filter((s) => s.warning).map((s) => s.command);
    expect(warned()).toEqual(["sketch.finish"]);
    must(ops.retract(later, meta(ops, "no fillet")));
    expect(warned()).toEqual([]);
  });

  it("says so for a cut and for a move, with each step that changed the body", () => {
    const cut = pocketed((o) => run(o, "solid.box", { length: 10, width: 10, height: 30, corner: [50, 0, -10], operation: "cut", targets: ["Plate"] }).feature);
    expect([cut.open, cut.done]).toEqual([[[0, 0], [50, 0]], WHOLE]);
    expect(cut.warnings).toEqual([expect.stringContaining(`${start}${cut.later} (solid.box)`)]);
    const move = pocketed((o) => run(o, "solid.move", { bodies: ["Plate"], translate: [3, 0, 0] }).feature);
    expect([move.open, move.done]).toEqual([[[3, 0], [63, 0]], WHOLE]);
    expect(move.warnings).toEqual([expect.stringContaining(`${start}${move.later} (solid.move)`)]);
  });

  it("says so where the pocket itself cut the edge", () => {
    const ops = fresh();
    const plate = run(ops, "solid.box", { length: 60, width: 30, height: 10, corner: [0, 0, 0], name: "Plate" }).feature;
    const sketch = rectangle(ops, "XY", [50, -5], [70, 5]);
    const notch = run(ops, "solid.extrude", { sketch, distance: 20, operation: "cut", targets: ["Plate"], profiles: [{ point: [65, -2] }] }).feature;
    run(ops, "sketch.edit", { sketch });
    run(ops, "sketch.project", { refs: [{ edge: { step: plate, role: "+z|-y" } }] });
    expect(run(ops, "sketch.finish", {}).warnings[0]).toContain(`${start}${notch} (solid.extrude): it is drawn from this sketch, so`);
  });

  it("says nothing of a projection the sketch no longer follows", () => {
    for (const how of ["unlinked", "broken", "deleted"]) {
      const ops = fresh();
      const plate = run(ops, "solid.box", { length: 60, width: 30, height: 10, corner: [0, 0, 0], name: "Plate" }).feature;
      const sketch = rectangle(ops, "XY", [20, 10], [40, 20]);
      run(ops, "solid.extrude", { sketch, distance: 5, operation: "cut", targets: ["Plate"], profiles: [{ point: [30, 15] }] });
      run(ops, "solid.fillet", { edges: [{ step: plate, role: "+x|-y" }], radius: 5 });
      run(ops, "sketch.edit", { sketch });
      const drawn = run(ops, "sketch.project", { refs: [{ edge: { step: plate, role: "+z|-y" } }], ...(how === "unlinked" ? { projection_link: false } : {}) });
      const curve = drawn.created!.curves[0]!;
      if (how === "broken") run(ops, "sketch.break_link", { entities: [curve] });
      if (how === "deleted") run(ops, "sketch.delete", { entities: [curve] });
      expect([how, run(ops, "sketch.finish", {}).warnings]).toEqual([how, []]);
    }
  });

  it("says in the reply that another sketch follows the edge as it was, where that one is projected", () => {
    const ops = fresh();
    const plate = run(ops, "solid.box", { length: 60, width: 30, height: 10, corner: [0, 0, 0], name: "Plate" }).feature;
    const edge = rectangle(ops, "XY", [100, 0], [110, 10]);
    const sketch = rectangle(ops, "XY", [20, 10], [40, 20]);
    run(ops, "solid.extrude", { sketch, distance: 5, operation: "cut", targets: ["Plate"], profiles: [{ point: [30, 15] }] });
    const fillet = run(ops, "solid.fillet", { edges: [{ step: plate, role: "+x|-y" }], radius: 5 }).feature;
    run(ops, "sketch.edit", { sketch: edge });
    const line = run(ops, "sketch.project", { refs: [{ edge: { step: plate, role: "+z|-y" } }] }).created!.curves[0]!;
    const finish = run(ops, "sketch.finish", {});
    expect(finish.warnings).toEqual([]);
    run(ops, "sketch.edit", { sketch });
    run(ops, "sketch.project", { refs: [{ sketch: edge, curve: line }] });
    expect(run(ops, "sketch.finish", {}).warnings).toEqual([expect.stringContaining(`step ${finish.feature} (sketch.finish): ${start}${fillet} (solid.fillet)`)]);
  });

  it("keeps the design where the edge is named by a placement that is gone or that the body came to later", () => {
    const ops = fresh();
    const plate = run(ops, "solid.box", { length: 60, width: 30, height: 10, corner: [0, 0, 0], name: "Plate" }).feature;
    const sketch = rectangle(ops, "XY", [20, 10], [40, 20]);
    run(ops, "solid.extrude", { sketch, distance: 5, operation: "cut", targets: ["Plate"], profiles: [{ point: [30, 15] }] });
    const holder = run(ops, "component.create", { name: "Holder" }).feature;
    run(ops, "component.activate", { component: "root" });
    run(ops, "component.move_bodies", { bodies: ["Plate"], component: holder });
    run(ops, "solid.fillet", { edges: [{ step: plate, role: "+x|-y" }], radius: 5 });
    run(ops, "sketch.edit", { sketch });
    run(ops, "sketch.project", { refs: [{ edge: { step: plate, role: "+z|-y" }, path: [holder] }] });
    run(ops, "sketch.finish", {});
    allOk(ops);
    must(ops.undo(meta(ops, "the finish taken back")));
  });

  it("says nothing where the later step leaves the edge as it was", () => {
    const { open, done, warnings } = pocketed((o, plate) => run(o, "solid.fillet", { edges: [{ step: plate, role: "+x|+y" }], radius: 5 }).feature);
    expect([open, done, warnings]).toEqual([WHOLE, WHOLE, []]);
  });
});

describe("a part mirrored for the other hand", () => {
  /** A part with a block, mirrored. */
  function mirrored() {
    const ops = fresh();
    const part = run(ops, "component.create", { name: "Part" }).feature;
    run(ops, "component.activate", { component: part });
    const sketch = rectangle(ops, "XY", [10, 0], [30, 20]);
    run(ops, "solid.extrude", { sketch, distance: 20, name: "Block" });
    run(ops, "component.activate", { component: "root" });
    run(ops, "component.mirror", { components: ["Part:1"], plane: "YZ", as: "opposite_hand" });
    return { ops, part, sketch };
  }
  const slot = (ops: PilotCadOps, x: number, target: string) => run(ops, "solid.box", { length: 5, width: 5, height: 30, corner: [x, 5, -5], operation: "cut", targets: [target] });
  const volumes = (ops: PilotCadOps) => ["Block", "Block (mirror)"].map((n) => Math.round(body(ops, n).volume_mm3!));

  it("keeps its cuts when a sketch of the part that nothing is built on is opened again", () => {
    for (const [target, x, want] of [["Block", 15, [7500, 8000]], ["Block (mirror)", -20, [8000, 7500]]] as const) {
      const { ops, part } = mirrored();
      run(ops, "component.activate", { component: part });
      const spare = rectangle(ops, "XY", [100, 0], [110, 10]);
      run(ops, "component.activate", { component: "root" });
      slot(ops, x, target);
      expect(volumes(ops)).toEqual(want);
      reopen(ops, spare, () => run(ops, "sketch.rectangle.two_point", { p0: [130, 0], p1: [140, 10] }));
      expect(volumes(ops)).toEqual(want);
      allOk(ops);
    }
  });

  it("keeps its cuts when a sketch deleted from the part stands after them", () => {
    const { ops, part, sketch } = mirrored();
    slot(ops, 15, "Block");
    run(ops, "component.activate", { component: part });
    const spare = rectangle(ops, "XY", [100, 0], [110, 10]);
    must(ops.retract(spare, meta(ops, "no spare sketch")));
    const before = volumes(ops);
    reopen(ops, sketch);
    expect(volumes(ops)).toEqual(before);
  });

  it("keeps its cuts when a step deleted from the part stands after them", () => {
    for (const [target, x, want] of [["Block", 15, [7500, 8000]], ["Block (mirror)", -20, [8000, 7500]]] as const) {
      const { ops, part, sketch } = mirrored();
      slot(ops, x, target);
      run(ops, "component.activate", { component: part });
      const pin = run(ops, "solid.box", { length: 3, width: 3, height: 3, corner: [100, 0, 0], name: "Pin" }).feature;
      must(ops.retract(pin, meta(ops, "no pin")));
      expect(volumes(ops)).toEqual(want);
      reopen(ops, sketch);
      expect(volumes(ops)).toEqual(want);
    }
  });

  it("keeps a cut and a move that stand before a later sketch of the part when the block's own sketch is opened again", () => {
    const { ops, part, sketch } = mirrored();
    slot(ops, 15, "Block");
    run(ops, "solid.move", { bodies: ["Block"], translate: [0, 4, 0] });
    run(ops, "component.activate", { component: part });
    rectangle(ops, "XY", [50, 50], [52, 52]);
    const now = () => [...volumes(ops), body(ops, "Block (mirror)").bbox.min[1]];
    expect(now()).toEqual([7500, 7500, 4]);
    reopen(ops, sketch);
    expect(now()).toEqual([7500, 7500, 4]);
    allOk(ops);
  });
});

describe("a step that a later one has to be built before", () => {
  // `middle` waits for `other` (it uses its edge) and `top`'s edit for the cut drawn from `middle`: no circle, though the
  // loft drawn from both stands between them.
  it("keeps what one sketch projects when another that a third one uses is opened again", () => {
    const ops = fresh();
    const bar = run(ops, "solid.box", { length: 100, width: 20, height: 10, corner: [0, 0, 0], name: "Bar" }).feature;
    const other = rectangle(ops, "XY", [200, 0], [210, 10]);
    const middle = rectangle(ops, "XY", [90, -5], [110, 5]);
    const inside = [{ point: [100, 0] }];
    run(ops, "solid.extrude", { sketch: middle, distance: 20, operation: "cut", targets: ["Bar"], profiles: inside });
    const top = rectangle(ops, { origin: [0, 0, 40], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }, [92, -3], [108, 3]);
    run(ops, "solid.loft", { sections: [{ sketch: middle, profiles: inside }, { sketch: top, profiles: inside }], name: "Loft" });
    reopen(ops, middle, () => run(ops, "sketch.project", { refs: [{ sketch: other, curve: "l1" }] }));
    reopen(ops, top, () => run(ops, "sketch.project", { refs: [{ edge: { step: bar, role: "+z|-y" } }] }));
    const right = () => Math.max(...ops.sketches().find((s) => s.stepId === top)!.points.filter((p) => Math.abs(p.pos[1]) < 1e-9).map((p) => p.pos[0]));
    expect(right()).toBeCloseTo(90, 6);
    reopen(ops, other);
    expect(right()).toBeCloseTo(90, 6);
    allOk(ops);
  });

  it("leaves the steps after two that wait for each other built from their last edit", () => {
    const step = (stepId: string, command: string, params: Record<string, unknown>): FoldedStep => ({ stepId, command, params, intent: stepId });
    const plate = (id: string, x: number, name: string) => [
      step(`${id}s`, "sketch.create", { plane: { origin: [x, 0, 0], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }),
      step(`${id}r`, "sketch.rectangle.two_point", { sketch: `${id}s`, p0: [0, 0], p1: [40, 30] }),
      step(`${id}f`, "sketch.finish", { sketch: `${id}s` }),
      step(`${id}e`, "solid.extrude", { sketch: `${id}s`, distance: 20, name }),
    ];
    const steps = [
      ...plate("a", 0, "A"),
      // The fillet waits for the join it names, and the join for every solid step before it.
      step("fillet", "solid.fillet", { edges: [{ step: "join", role: "-x|-y" }], radius: 2 }),
      step("join", "solid.box", { length: 5, width: 5, height: 30, corner: [0, 0, 0], operation: "join" }),
      ...plate("d", 100, "D"),
      step("edit", "sketch.edit", { sketch: "ds" }),
      step("project", "sketch.project", { sketch: "ds", refs: [{ edge: { step: "ae", role: "side:l1|side:l2" } }] }),
      step("second", "sketch.rectangle.two_point", { sketch: "ds", p0: [60, 0], p1: [70, 10] }),
      step("finish", "sketch.finish", { sketch: "ds" }),
    ];
    const state = new Replayer(kernel, solver).replay({ steps, retracted: new Set(), resolutions: new Map() });
    expect(state.steps.filter((s) => s.status !== "ok").map((s) => s.stepId)).toEqual(["fillet"]);
    expectClose(kernel.measure(state.bodies.get("D")!.body).volume_mm3!, 40 * 30 * 20 + 10 * 10 * 20);
  });

  it("fails where it would undo the later step's change, and says so", () => {
    const ops = fresh();
    const box = run(ops, "solid.box", { length: 40, width: 30, height: 20, corner: [0, 0, 0], name: "Box" }).feature;
    const shell = run(ops, "solid.shell", { faces: [{ step: box, role: "+z" }], thickness: 2 }).feature;
    const fillet = run(ops, "solid.fillet", { edges: [{ step: box, role: "-x|-y" }], radius: 1 }).feature;
    // The app refuses a face of a later step; a file edited by hand may name one.
    const entries = ops.entries().map(({ entry: e }) => (e.kind === "op" && e.stepId === shell ? { ...e, params: { ...e.params, faces: [{ step: fillet, role: "+z" }] } } : e));
    const read = PilotCadOps.fromEntries(kernel, solver, entries);
    const step = (id: string) => read.getState().steps.find((s) => s.stepId === id)!;
    expect(step(shell)).toMatchObject({ status: "failed", error: `step ${fillet} comes after this step but had to be built before it, and this step would undo its change to Box: use a face or an edge that a step before this one made` });
    expect(step(fillet).status).toBe("ok");
    expect(body(read, "Box").faces).toBe(7);
  });

  // Which component a sketch, plane, axis or point is in has no history, as bodies have: what reads it runs before the step
  // that changes it.
  describe("after its construction geometry's sources went to another component", () => {
    /** A sketch in the root with one line from (5, 5) to (5, 30), beside a component `Part` that stands free. */
    function lineBesidePart(before: (ops: PilotCadOps) => void = () => undefined) {
      const ops = fresh();
      const part = run(ops, "component.create", { name: "Part", grounded: false }).feature;
      run(ops, "component.activate", { component: "root" });
      before(ops);
      const sketch = run(ops, "sketch.create", { plane: "XY" }).feature;
      const curve = run(ops, "sketch.line", { points: [[5, 5], [5, 30]] }).created!.curves[0]!;
      run(ops, "sketch.finish", {});
      const away = () => run(ops, "occurrence.move", { occurrence: ops.getState().occurrences![0]!.id, translate: [100, 50, 0] });
      return { ops, part, line: { sketch, curve }, away };
    }

    it("leaves an axis where it was made", () => {
      const { ops, part, line, away } = lineBesidePart();
      const axis = run(ops, "construct.axis.edge", { edge: line }).feature;
      run(ops, "component.move_features", { features: [line.sketch], component: part });
      away();
      const profile = rectangle(ops, "XY", [8, 5], [10, 15]);
      run(ops, "solid.revolve", { sketch: profile, axis: { axis }, angle: 360, operation: "new", name: "Ring" });
      const ring = Math.PI * (5 ** 2 - 3 ** 2) * 10;
      expectClose(body(ops, "Ring").volume_mm3!, ring);
      reopen(ops, line.sketch);
      expectClose([...ops.getState().axes![0]!.origin], [5, 5, 0]);
      expectClose(body(ops, "Ring").volume_mm3!, ring);
      allOk(ops);
    });

    it("leaves a sketch on a plane where it was drawn, one that projects the line", () => {
      const { ops, part, line, away } = lineBesidePart();
      const plane = run(ops, "construct.plane.offset", { base: "XY", offset: 5 }).feature;
      const profile = run(ops, "sketch.create", { plane }).feature;
      run(ops, "sketch.project", { refs: [line], construction: true });
      run(ops, "sketch.rectangle.two_point", { p0: [0, 0], p1: [10, 10] });
      run(ops, "sketch.finish", {});
      run(ops, "component.move_features", { features: [plane], component: part });
      away();
      run(ops, "solid.extrude", { sketch: profile, distance: 4, name: "Block" });
      expectClose([...body(ops, "Block").bbox.min], [0, 0, 5]);
      reopen(ops, line.sketch);
      expectClose([...body(ops, "Block").bbox.min], [0, 0, 5]);
      allOk(ops);
    });

    // The move waits for the axis, the axis for the sketch's new finish: the session is read before the move.
    it.each([false, true])("projects into the sketch from where it is now (the axis moved along: %s)", (along) => {
      let box = "";
      const { ops, part, line, away } = lineBesidePart((o) => void (box = run(o, "solid.box", { corner: [0, 0, 0], length: 20, width: 10, height: 5, name: "Box" }).feature));
      const axis = run(ops, "construct.axis.edge", { edge: line }).feature;
      run(ops, "component.move_features", { features: [line.sketch, ...(along ? [axis] : [])], component: part });
      away();
      const linked = () => ops.sketches().find((s) => s.stepId === line.sketch)!.points.filter((p) => p.link).map((p) => p.pos);
      run(ops, "sketch.edit", { sketch: line.sketch });
      run(ops, "sketch.project", { refs: [{ edge: { step: box, role: "+x|+y" } }] });
      expectClose(linked().flat(), [-80, -40]);
      run(ops, "sketch.finish", {});
      expectClose(linked().flat(), [-80, -40]);
      allOk(ops);
    });

    // The move waits for what is built from the sketch, and takes the source along.
    it.each(["one move", "a move each", "a move each, the source first", "a dimension", "a sketch's line"])("reads a source that moved with the sketch from the same component (%s)", (how) => {
      let box = "", other = { sketch: "", curve: "" };
      const { ops, part, line, away } = lineBesidePart((o) => {
        box = run(o, "solid.box", { corner: [0, 0, 0], length: 20, width: 10, height: 5, name: "Box" }).feature;
        other = { sketch: run(o, "sketch.create", { plane: "XY" }).feature, curve: "" };
        other.curve = run(o, "sketch.line", { points: [[20, 10], [30, 10]] }).created!.curves[0]!;
        run(o, "sketch.finish", {});
      });
      const axis = run(ops, "construct.axis.edge", { edge: line }).feature;
      const source = how === "a sketch's line" ? other.sketch : box;
      const move = (features: string[]) => run(ops, "component.move_features", { features, component: part });
      if (how === "a move each") move([line.sketch, axis]), move([source]);
      else if (how === "a move each, the source first") move([source]), move([line.sketch, axis]);
      else move([line.sketch, axis, source]);
      away();
      run(ops, "sketch.edit", { sketch: line.sketch });
      const corner = { edge: { step: box, role: "+x|+y" } };
      if (how === "a dimension") run(ops, "sketch.dimension", { entities: [`${line.curve}.start`, corner], type: "distance", orientation: "horizontal", value: 12 });
      else run(ops, "sketch.project", { refs: [how === "a sketch's line" ? other : corner] });
      const sketch = () => ops.sketches().find((s) => s.stepId === line.sketch)!;
      const places = () => (how === "a dimension" ? sketch().points.map((p) => p.pos).flat() : sketch().points.filter((p) => p.link).map((p) => p.pos).flat());
      const open = places();
      if (how === "a dimension") expect(sketch().points.some((p) => Math.abs(p.pos[0] - 8) < 1e-6)).toBe(true);
      else expectClose(open.slice(0, 2), [20, 10]);
      run(ops, "sketch.finish", {});
      expectClose(places(), open);
      allOk(ops);
    });

    // The move takes the source and the extrude of the edited sketch, or the axis made from it, so it waits for that sketch.
    it.each(["solid.extrude", "construct.axis.edge"])("projects a line of a sketch that moved alone from where it is now (after %s)", (command) => {
      let other = { sketch: "", curve: "" };
      const { ops, part, away } = lineBesidePart((o) => {
        other = { sketch: run(o, "sketch.create", { plane: "XY" }).feature, curve: "" };
        other.curve = run(o, "sketch.line", { points: [[20, 10], [30, 10]] }).created!.curves[0]!;
        run(o, "sketch.finish", {});
      });
      const target = run(ops, "sketch.create", { plane: "XY" }).feature;
      run(ops, "sketch.rectangle.two_point", { p0: [30, 0], p1: [40, 10] });
      const curve = run(ops, "sketch.line", { points: [[5, 35], [5, 60]], construction: true }).created!.curves[0]!;
      run(ops, "sketch.finish", {});
      const made = run(ops, command, command === "solid.extrude" ? { sketch: target, distance: 4 } : { edge: { sketch: target, curve } }).feature;
      run(ops, "component.move_features", { features: [other.sketch, made], component: part });
      away();
      const linked = () => ops.sketches().find((s) => s.stepId === target)!.points.filter((p) => p.link).map((p) => p.pos).flat();
      run(ops, "sketch.edit", { sketch: target });
      run(ops, "sketch.project", { refs: [other] });
      expectClose(linked(), [120, 60, 130, 60]);
      run(ops, "sketch.finish", {});
      expectClose(linked(), [120, 60, 130, 60]);
      allOk(ops);
    });

    it("projects into the sketch from where it stayed when the move of it fails", () => {
      let box = "";
      const { ops, part, line, away } = lineBesidePart((o) => void (box = run(o, "solid.box", { corner: [0, 0, 0], length: 20, width: 10, height: 5, name: "Box" }).feature));
      run(ops, "construct.axis.edge", { edge: line });
      const plane = run(ops, "construct.plane.offset", { base: "XY", offset: 5 }).feature;
      run(ops, "component.move_features", { features: [line.sketch, plane], component: part });
      away();
      must(ops.retract(plane, meta(ops, "no plane")));
      const linked = () => ops.sketches().find((s) => s.stepId === line.sketch)!.points.filter((p) => p.link).map((p) => p.pos).flat();
      run(ops, "sketch.edit", { sketch: line.sketch });
      run(ops, "sketch.project", { refs: [{ edge: { step: box, role: "+x|+y" } }] });
      expectClose(linked(), [20, 10]);
      run(ops, "sketch.finish", {});
      expectClose(linked(), [20, 10]);
      expect(ops.getState().steps.filter((s) => s.status !== "ok" && s.status !== "retracted").map((s) => s.command)).toEqual(["component.move_features"]);
    });

    // The move fails only once the steps before it have run, after the session was read as if it had worked.
    it.each(["its component retracted", "its component retracted, the source listed", "answered with retract", "a body retracted"])("projects from where things stayed when the move turns out to fail (%s)", (how) => {
      const ops = fresh();
      const part = run(ops, "component.create", { name: "Part", grounded: false }).feature;
      const other = run(ops, "component.create", { name: "Other", grounded: false }).feature;
      run(ops, "component.activate", { component: "root" });
      const box = run(ops, "solid.box", { corner: [0, 0, 0], length: 20, width: 10, height: 5, name: "Box" }).feature;
      const second = run(ops, "solid.box", { corner: [0, 60, 0], length: 5, width: 5, height: 5, name: "Second" }).feature;
      const source = run(ops, "sketch.create", { plane: "XY" }).feature;
      const curve = run(ops, "sketch.line", { points: [[20, 10], [30, 14]] }).created!.curves[0]!;
      run(ops, "sketch.finish", {});
      const sketch = rectangle(ops, "XY", [30, 0], [40, 10]);
      const inOther = how.startsWith("its component");
      if (inOther) run(ops, "component.activate", { component: other });
      const pad = run(ops, "solid.extrude", { sketch, distance: 4, name: "Pad", operation: "new" }).feature;
      if (inOther) run(ops, "component.activate", { component: "root" });
      const listed = how.endsWith("the source listed");
      const move = (features: string[]) => run(ops, "component.move_features", { features, component: part });
      if (how === "answered with retract") {
        // A fillet on the edge of the second box that an edit takes away.
        const fillet = run(ops, "solid.fillet", { edges: [{ step: second, role: "+x|+y" }], radius: 1 }).feature;
        move([sketch, pad, fillet]);
      } else {
        move(listed ? [source, pad] : [sketch, pad]);
        if (how === "a body retracted") run(ops, "component.move_bodies", { bodies: ["Box", "Second"], component: part });
      }
      run(ops, "occurrence.move", { occurrence: ops.getState().occurrences![0]!.id, translate: [100, 50, 0] });
      if (inOther) must(ops.retract(other, meta(ops, "no other component")));
      else must(ops.retract(second, meta(ops, "no second box")));
      if (how === "answered with retract") must(ops.resolve(ops.getState().conflicts[0]!.conflictKey, { retract: true }, meta(ops, "no fillet")));
      run(ops, "sketch.edit", { sketch });
      run(ops, "sketch.project", { refs: [listed ? { sketch: source, curve } : { edge: { step: box, role: "+x|+y" } }] });
      const linked = () => ops.sketches().find((s) => s.stepId === sketch)!.points.filter((p) => p.link).map((p) => p.pos).flat();
      const at = listed ? [20, 10, 30, 14] : how === "a body retracted" ? [-80, -40] : [20, 10];
      expectClose(linked(), at);
      run(ops, "sketch.finish", {});
      expectClose(linked(), at);
      expect(ops.getState().steps.filter((s) => s.status === "failed").map((s) => s.command)).toEqual([how === "a body retracted" ? "component.move_bodies" : "component.move_features"]);
    });

    // One move fails for what was retracted (an extrude with its component, or a body). Counted on, it puts the sketch or the
    // box where the revolve's profile crosses its axis: the other fails too, for want of that body, and only for that.
    it.each([
      ["component.move_features", false],
      ["component.move_features", true],
      ["component.move_bodies", false],
      ["component.move_bodies", true],
    ] as const)("keeps a move that failed only because another one was counted on (%s, the moves swapped: %s)", (failing, swapped) => {
      const ops = fresh();
      const create = (name: string) => run(ops, "component.create", { name, parent: "root", grounded: false }).feature;
      const part = create("Part"), other = create("Other"), third = create("Third");
      run(ops, "component.activate", { component: "root" });
      const box = run(ops, "solid.box", { corner: [60, 0, 0], length: 20, width: 10, height: 5, name: "Box" }).feature;
      const second = run(ops, "solid.box", { corner: [0, 60, 0], length: 5, width: 5, height: 5, name: "Second" }).feature;
      const sketch = rectangle(ops, "XY", [30, 0], [40, 10]);
      const pad = run(ops, "solid.extrude", { sketch, distance: 4, name: "Pad", operation: "new" }).feature;
      run(ops, "component.activate", { component: other });
      const lost = run(ops, "solid.extrude", { sketch, distance: 4, name: "Lost", operation: "new" }).feature;
      run(ops, "component.activate", { component: "root" });
      run(ops, "solid.revolve", { sketch, axis: "Y", angle: 90, operation: "new", name: "Turned" });
      run(ops, "component.move_features", { features: [sketch, pad], component: part });
      const features = failing === "component.move_features";
      const moves = [
        () => run(ops, "component.move_bodies", { bodies: ["Box", "Turned"], component: part }),
        () => (features ? run(ops, failing, { features: [sketch, lost], component: third }) : run(ops, failing, { bodies: ["Box", "Second"], component: third })),
      ];
      for (const move of swapped ? moves.reverse() : moves) move();
      const placed = (component: string) => ops.getState().occurrences!.find((o) => o.component === component)!.id;
      run(ops, "occurrence.move", { occurrence: placed(part), translate: [100, 50, 0] });
      run(ops, "occurrence.move", { occurrence: placed(third), translate: features ? [200, 50, 0] : [0, 50, 0] });
      must(ops.retract(features ? other : second, meta(ops, "gone")));
      const corners = () => ops.sketches().find((s) => s.stepId === sketch)!.points.map((p) => p.pos);
      run(ops, "sketch.edit", { sketch });
      run(ops, "sketch.constraint.fix", { entities: ["l1.start"] });
      run(ops, "sketch.constraint.coincident", { a: "l2.end", b: { edge: { step: box, role: "+x|+y" } } });
      const open = corners();
      expect(open.some((p) => Math.hypot(p[0] - 80, p[1] - 10) < 1e-6)).toBe(true);
      run(ops, "sketch.finish", {});
      expectClose(corners().flat(), open.flat());
      expect(names(ops)).toContain("Turned");
      expect(ops.getState().steps.filter((s) => s.status === "failed").map((s) => s.command)).toEqual([failing]);
    });

    it("keeps a plane made through an axis that was deleted with the component", () => {
      const { ops, part, line } = lineBesidePart();
      const axis = run(ops, "construct.axis.two_points", { a: { point: [0, 0, 5] }, b: { point: [10, 0, 5] } }).feature;
      const plane = run(ops, "construct.plane.axis_point", { axis: { axis }, point: { sketch: line.sketch, point: `${line.curve}.end` } }).feature;
      run(ops, "component.move_features", { features: [axis], component: part });
      run(ops, "component.delete", { component: part });
      run(ops, "solid.extrude", { sketch: rectangle(ops, plane, [0, 0], [10, 15]), distance: 4, name: "Block" });
      const statuses = () => ops.getState().steps.filter((s) => s.status !== "ok").map((s) => [s.command, s.status]);
      const before = { frame: ops.getState().planes!.find((p) => p.id === plane)!.frame, statuses: statuses() };
      reopen(ops, line.sketch);
      expect({ frame: ops.getState().planes!.find((p) => p.id === plane)?.frame, statuses: statuses() }).toEqual(before);
      expectClose(body(ops, "Block").volume_mm3!, 600);
    });
  });
});
