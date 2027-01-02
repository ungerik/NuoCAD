// The commands on placed components that upstream adds to moving and copying them: browser.reparent,
// component.copy_bodies, occurrence.align and occurrence.bom_type, and component.move_bodies between components that stand
// in different places. Expected values are upstream's tests' (ca999a7d: crates/engine/src/cmd/component_transfer_tests.rs,
// occurrence_tests.rs, bom.rs) where a test names one, else worked out by hand from the boxes.

import { describe, expect, it } from "vitest";
import { parseLog, serializeLog } from "../src/log/file.js";
import { DesignOps, loadableCommands, loadedParamsError, type OpResult } from "../src/ops/cadops.js";
import type { ErrorCode } from "../src/ops/errors.js";
import { kernel, meta, must, refused, solver } from "./support.js";

type P = Record<string, unknown>;
const run = (ops: DesignOps, id: string, params: P): OpResult => must(ops.execute(id, params, meta(ops, id)));
const no = (ops: DesignOps, id: string, params: P, code: ErrorCode = "BadParams") => {
  const before = JSON.stringify(ops.entries());
  const e = refused(ops.execute(id, params, meta(ops, id)), code);
  expect(JSON.stringify(ops.entries())).toBe(before);
  return e;
};
const read = (ops: DesignOps, id: string, params: P) => must(ops.read(id, params)) as unknown as Record<string, never>;

function reopen(ops: DesignOps): DesignOps {
  const parsed = parseLog(serializeLog(ops.entries(), "2027-01-01T00:00:00.000Z"), loadableCommands(), loadedParamsError);
  if (!parsed.ok) throw new Error(parsed.error.what);
  return DesignOps.fromEntries(kernel, solver, parsed.log.entries.map((r) => r.entry));
}

const box = (ops: DesignOps, name: string, corner: number[], size: number[]) => run(ops, "solid.box", { corner, length: size[0], width: size[1], height: size[2], name });

const bodyOf = (ops: DesignOps, name: string) => {
  const b = ops.getState().bodies.find((x) => x.name === name)!;
  return { component: b.component ?? "root", step: b.step };
};
const occurrenceOf = (ops: DesignOps, id: string) => ops.getState().occurrences!.find((o) => o.id === id)!;
const head = (ops: DesignOps) => ops.getState().head;

/** The box round each body where the world shows it, rounded to 1e-6 mm, by the body's own name and placement. */
function boxes(ops: DesignOps): Record<string, number[]> {
  const r = read(ops, "component.properties", { component: "root" }) as unknown as { bodies: { name: string; bbox: { min: number[]; max: number[] } }[] };
  const out: Record<string, number[]> = {};
  for (const b of r.bodies) {
    let key = b.name;
    for (let k = 2; key in out; k++) key = `${b.name}@${k}`;
    out[key] = [...b.bbox.min, ...b.bbox.max].map((x) => Math.round(x * 1e6) / 1e6 + 0);
  }
  return out;
}

/** A design with the box Block and a sketch on it, and an empty part 100 mm along x. */
function blockAndPart(at = 100) {
  const ops = new DesignOps(kernel, solver);
  const sketch = run(ops, "sketch.create", { plane: "XY", name: "S" }).feature;
  run(ops, "sketch.rectangle.two_point", { p0: [0, 0], p1: [10, 10] });
  run(ops, "sketch.finish", {});
  const ext = run(ops, "solid.extrude", { distance: 5, name: "Block" }).feature;
  const part = run(ops, "component.create", { name: "Part", activate: false, grounded: false }).component!;
  if (at) run(ops, "occurrence.move", { occurrence: part, translate: [at, 0, 0] });
  return { ops, part, sketch, ext };
}

describe("component.move_bodies between components that stand apart", () => {
  it("leaves the body where it is in the world, in one undo, and reads back from the file", () => {
    const { ops, part } = blockAndPart();
    run(ops, "occurrence.move", { occurrence: part, axis: [0, 0, 1], angle: 90 });
    const before = boxes(ops), entries = head(ops);
    const r = run(ops, "component.move_bodies", { bodies: ["Block"], component: part });
    expect(r.changed_bodies ?? []).toBeDefined();
    expect(bodyOf(ops, "Block").component).toBe(part);
    expect(boxes(ops)).toEqual(before);
    expect(boxes(reopen(ops))).toEqual(before);
    // The body now belongs to the part: it goes where the part goes.
    run(ops, "occurrence.move", { occurrence: part, translate: [0, 0, 7] });
    expect(boxes(ops)["Block"]).toEqual([0, 0, 7, 10, 10, 12]);
    must(ops.edit.undo(meta(ops, "back")));
    must(ops.edit.undo(meta(ops, "back")));
    expect(head(ops)).toBe(entries);
    expect(bodyOf(ops, "Block").component).toBe("root");
    expect(boxes(ops)).toEqual(before);
  });

  it("keeps the names of the body's faces for later steps, and moves a fillet's body on", () => {
    const { ops, part } = blockAndPart();
    const ext = bodyOf(ops, "Block").step;
    run(ops, "component.move_bodies", { bodies: ["Block"], component: part });
    run(ops, "component.activate", { component: part });
    run(ops, "solid.offset_face", { faces: [{ step: ext, role: "top" }], distance: 2 });
    expect(boxes(ops)["Block"]).toEqual([0, 0, 0, 10, 10, 7]);
    run(ops, "component.activate", { component: "root" });
    run(ops, "component.move_bodies", { bodies: ["Block"], component: "root" });
    expect(boxes(ops)["Block"]).toEqual([0, 0, 0, 10, 10, 7]);
  });

  // Upstream: move_bodies_takes_a_body_named_as_a_nested_placement_shows_it and
  // move_bodies_from_path_wins_over_the_placement_a_body_name_shows.
  it("takes a body from the placement it is named in, or the one from_path names", () => {
    const design = () => {
      const ops = new DesignOps(kernel, solver);
      const part = run(ops, "component.create", { name: "Part" }).component!;
      box(ops, "Block", [0, 0, 0], [10, 10, 10]);
      const copy = run(ops, "occurrence.copy", { component: part, translate: [100, 0, 0], parent: "root" }).occurrence!;
      run(ops, "component.activate", { component: "root" });
      return { ops, part, copy };
    };
    const a = design();
    const moved = run(a.ops, "component.move_bodies", { component: "root", bodies: ["Block (Part:2)"] });
    expect(boxes(a.ops)).toEqual({ Block: [100, 0, 0, 110, 10, 10] });
    expect(moved.warnings.join(" ")).toMatch(/leaves all 2 placements/);
    const b = design();
    run(b.ops, "component.move_bodies", { component: "root", bodies: ["Block (Part:2)"], from_path: [b.part] });
    expect(boxes(b.ops)).toEqual({ Block: [0, 0, 0, 10, 10, 10] });
    const c = design();
    expect(no(c.ops, "component.move_bodies", { component: "root", bodies: ["Block", "Block (Part:2)"] }).what).toMatch(/list it once/);
    box(c.ops, "Loose", [0, 50, 0], [5, 5, 5]);
    // Into a part placed twice: which of its placements the body is placed by has to be said.
    expect(no(c.ops, "component.move_bodies", { component: c.part, bodies: ["Loose"] }).what).toMatch(/placed 2 times/);
    run(c.ops, "component.move_bodies", { component: c.part, bodies: ["Loose"], component_path: [c.copy] });
    expect(boxes(c.ops)).toMatchObject({ Loose: [-100, 50, 0, -95, 55, 5], "Loose@2": [0, 50, 0, 5, 55, 5] });
  });
});

describe("browser.reparent", () => {
  // Upstream: reparent_items_moves_each_kind_all_or_nothing (its part stands 100 mm off; here it stands at the design's
  // origin for the features, which move only between parts that stand alike).
  it("moves each kind by its own command, all or nothing, in one undo", () => {
    const { ops, part, sketch, ext } = blockAndPart(0);
    const s2 = run(ops, "sketch.create", { plane: "XY", name: "S2" }).feature;
    run(ops, "sketch.rectangle.two_point", { p0: [5, 5], p1: [10, 10] });
    run(ops, "sketch.finish", {});
    const cut = run(ops, "solid.extrude", { distance: 4, operation: "cut" }).feature;
    box(ops, "Plate", [50, 0, 0], [10, 10, 10]);
    const sub = run(ops, "component.create", { name: "Sub", activate: false }).component!;
    const before = boxes(ops), entries = head(ops);
    const moves = (features: string[]) => ({ occurrences: [sub], features, bodies: ["Block", "Plate"], component: part });
    // The cut would be left without its body: nothing moves, the placement included.
    expect(no(ops, "browser.reparent", moves(["S", ext])).what).toMatch(/moving would/);
    const r = run(ops, "browser.reparent", moves(["S", ext, "S2", cut]));
    expect(r.occurrences).toEqual([sub]);
    expect(r.features).toEqual([sketch, ext, s2, cut]);
    expect(r.bodies).toEqual(["Plate"]);
    expect(r.component).toBe(part);
    expect(occurrenceOf(ops, sub)!.parent).toBe(part);
    expect(boxes(ops)).toEqual(before);
    must(ops.edit.undo(meta(ops, "back")));
    expect(head(ops)).toBe(entries);
  });

  it("moves placements and bodies into a part that stands elsewhere, where they are", () => {
    const { ops, part } = blockAndPart();
    const other = run(ops, "component.create", { name: "Other", grounded: false }).component!;
    box(ops, "Inner", [0, 20, 0], [5, 5, 5]);
    run(ops, "component.activate", { component: "root" });
    const before = boxes(ops);
    // Inner travels with Other, not on its own (upstream: reparent_items_leaves_the_contents_of_a_moved_component_alone).
    const r = run(ops, "browser.reparent", { occurrences: [other], bodies: ["Inner", "Block"], component: part });
    expect(r.bodies).toEqual(["Block"]);
    expect(bodyOf(ops, "Inner").component).toBe(other);
    expect(boxes(ops)).toEqual(before);
    expect(boxes(reopen(ops))).toEqual(before);
    expect([...occurrenceOf(ops, other)!.transform]).toEqual([1, 0, 0, -100, 0, 1, 0, 0, 0, 0, 1, 0]);
  });

  it("refuses what it can't move and changes nothing", () => {
    const { ops, part } = blockAndPart(0);
    expect(no(ops, "browser.reparent", { component: part }).context["expected"]).toMatch(/give `occurrences`/);
    expect(no(ops, "browser.reparent", { features: ["S"], component: "root" }).what).toMatch(/already in that component/);
    expect(no(ops, "browser.reparent", { bodies: ["Nope"], component: part }).what).toMatch(/no body/);
    expect(no(ops, "browser.reparent", { occurrences: ["9999"], component: part }).what).toMatch(/no occurrence/);
    expect(no(ops, "browser.reparent", { features: ["Nope"], component: part }).what).toMatch(/no feature/);
    no(ops, "browser.reparent", { occurrences: Array.from({ length: 1001 }, (_, k) => String(k)), component: part });
    no(ops, "browser.reparent", { occurrences: [part], component: part });
  });
});

describe("component.copy_bodies", () => {
  it("copies bodies where they stand into a part that stands elsewhere, numbered, and the copy follows its body", () => {
    const { ops, part } = blockAndPart();
    const entries = head(ops);
    const r = run(ops, "component.copy_bodies", { bodies: ["Block"], component: part });
    expect(r).toMatchObject({ bodies: ["Block (2)"], component: part });
    expect(bodyOf(ops, "Block (2)").component).toBe(part);
    expect(boxes(ops)).toEqual({ Block: [0, 0, 0, 10, 10, 5], "Block (2)": [0, 0, 0, 10, 10, 5] });
    const again = run(ops, "component.copy_bodies", { bodies: ["Block", "Block (2)"] });
    expect(again.bodies).toEqual(["Block (3)", "Block (2)(2)"]);
    expect(Object.values(boxes(ops))).toEqual(Array(4).fill([0, 0, 0, 10, 10, 5]));
    expect(boxes(reopen(ops))).toEqual(boxes(ops));
    must(ops.amend(bodyOf(ops, "Block").step, { distance: 8 }, meta(ops, "taller")));
    expect(Object.values(boxes(ops))).toEqual(Array(4).fill([0, 0, 0, 10, 10, 8]));
    for (let k = 0; k < 3; k++) must(ops.edit.undo(meta(ops, "back")));
    expect(head(ops)).toBe(entries);
  });

  it("copies a body from the placement that shows it, and by the placement the copies go to", () => {
    const ops = new DesignOps(kernel, solver);
    const part = run(ops, "component.create", { name: "Part" }).component!;
    box(ops, "Cube", [0, 0, 0], [10, 10, 10]);
    const copy = run(ops, "occurrence.copy", { component: part, translate: [100, 0, 0], parent: "root" }).occurrence!;
    run(ops, "component.activate", { component: "root" });
    run(ops, "component.copy_bodies", { bodies: ["Cube (Part:2)"] });
    expect(boxes(ops)["Cube (2)"]).toEqual([100, 0, 0, 110, 10, 10]);
    expect(no(ops, "component.copy_bodies", { bodies: ["Cube", "Cube"] }).what).toMatch(/more than once/);
    expect(no(ops, "component.copy_bodies", { bodies: ["Nope"] }).what).toMatch(/no body/);
    // The second placement's cube, seen from the first: 100 mm along x in the part's own coordinates.
    expect(no(ops, "component.copy_bodies", { bodies: ["Cube (Part:2)"], component: part }).what).toMatch(/placed 2 times/);
    run(ops, "component.copy_bodies", { bodies: ["Cube (Part:2)"], component: part, component_path: [part] });
    expect(boxes(ops)).toMatchObject({ "Cube (3)": [100, 0, 0, 110, 10, 10], "Cube (3)@2": [200, 0, 0, 210, 10, 10] });
    run(ops, "component.copy_bodies", { bodies: ["Cube (2)"], component: part, component_path: [copy] });
    expect(boxes(ops)).toMatchObject({ "Cube (2)(2)": [0, 0, 0, 10, 10, 10], "Cube (2)(2)@2": [100, 0, 0, 110, 10, 10] });
  });
});

describe("occurrence.align", () => {
  /** A base plate, and a part with a 10 mm cube of its own that stands off it. */
  function plateAndPart() {
    const ops = new DesignOps(kernel, solver);
    const plate = box(ops, "Plate", [0, 0, 0], [60, 40, 10]).feature;
    const part = run(ops, "component.create", { name: "Part", grounded: false }).component!;
    const cube = box(ops, "Cube", [0, 0, 0], [10, 10, 10]).feature;
    run(ops, "component.activate", { component: "root" });
    run(ops, "occurrence.move", { occurrence: part, translate: [20, 15, 80] });
    return { ops, plate, part, cube };
  }

  it("brings a face onto a face along its normal alone, and changes the placement, not the part", () => {
    const { ops, plate, part, cube } = plateAndPart(), steps = ops.getState().steps.length;
    const r = run(ops, "occurrence.align", { occurrence: part, from: { face: { step: cube, role: "-z" } }, to: { face: { step: plate, role: "+z" } } });
    expect(r).toMatchObject({ occurrences: [part], paths: [[part]], pending: false, world_transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, -70] });
    expect(boxes(ops)["Cube"]).toEqual([20, 15, 10, 30, 25, 20]);
    expect(ops.getState().steps.length).toBe(steps);
    // Once more: nothing to move, nothing to undo.
    const entries = head(ops);
    expect(run(ops, "occurrence.align", { occurrence: "Part:1", from: { face: { step: cube, role: "-z" } }, to: { face: { step: plate, role: "+z" } } }).world_transform).toEqual([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]);
    expect(head(ops)).toBe(entries);
    must(ops.edit.undo(meta(ops, "back")));
    expect(boxes(ops)["Cube"]).toEqual([20, 15, 80, 30, 25, 90]);
  });

  it("turns a side face down onto the plate, sets round edges on one axis, and takes points, corners, planes and sketches", () => {
    const { ops, plate, part, cube } = plateAndPart();
    run(ops, "occurrence.align", { occurrence: part, from: { face: { step: cube, role: "+x" }, middle: true }, to: { face: { step: plate, role: "+z" }, middle: true } });
    expect(boxes(ops)["Cube"]).toEqual([25, 15, 10, 35, 25, 20]);
    run(ops, "occurrence.align", { occurrence: part, from: { vertex: { step: cube, role: "+x|+y|+z" } }, to: [0, 0, 0], axes: [true, true, false] });
    const hole = run(ops, "solid.hole", { position: [50, 30, 10], direction: [0, 0, -1], diameter: 6, depth: 10, targets: ["Plate"] }).feature;
    void hole;
    run(ops, "component.create", { name: "Pin", grounded: false });
    const pin = run(ops, "solid.cylinder", { diameter: 6, height: 20, name: "Shaft" }).feature;
    run(ops, "component.activate", { component: "root" });
    run(ops, "occurrence.move", { occurrence: "Pin:1", axis: [1, 0, 0], angle: 90 });
    const wall = (read(ops, "model.faces", { body: "Plate" }) as unknown as { faces: { face: P; surface_type: string }[] }).faces.find((f) => f.surface_type === "cylinder")!.face;
    run(ops, "occurrence.align", { occurrence: "Pin:1", from: { face: { step: pin, role: "side" } }, to: { face: wall }, coaxial: true });
    const b = boxes(ops)["Shaft"]!;
    expect([b[0], b[1], b[3], b[4]]).toEqual([47, 27, 53, 33]);
    run(ops, "occurrence.align", { occurrence: "Pin:1", from: { edge: { step: pin, role: "bottom|side" } }, to: { plane: "XY" } });
    expect(boxes(ops)["Shaft"]!.filter((_, k) => k % 3 === 2).some((z) => z === 0)).toBe(true);
    run(ops, "sketch.create", { plane: "XY", name: "Marks" });
    run(ops, "sketch.circle.center", { center: [-40, 5], radius: 3 });
    run(ops, "sketch.finish", {});
    run(ops, "occurrence.align", { occurrence: part, from: "origin", to: { sketch: "Marks", curve: "c1" } });
    expect(no(ops, "occurrence.align", { occurrence: part, from: [0, 0, 0], to: { sketch: "Marks", curve: "c9" } }).context["pointer"]).toBe("/to/curve");
    for (const [from, pointer] of [[{ frame: { z: [0, 0, 0] } }, "/from/frame/z"], [{ frame: { z: [0, 0, 1], x: [0, 0, 0] } }, "/from/frame/x"], [{ plane: "XY", x: [0, 0, 0] }, "/from/x"]] as const) expect(no(ops, "occurrence.align", { occurrence: part, from, to: [0, 0, 0] }).context["pointer"]).toBe(pointer);
  });

  // Upstream occurrence_align_frame_match_turns_only_the_requested_copy and its values.
  it("matches whole frames for the chosen copy alone", () => {
    const ops = new DesignOps(kernel, solver);
    const c = run(ops, "component.create", { name: "Insert" }).component!;
    box(ops, "Tab", [0, 0, 0], [10, 4, 2]);
    run(ops, "component.activate", { component: "root" });
    const copy = run(ops, "occurrence.copy", { component: c, translate: [40, 0, 0], parent: "root" }).occurrence!;
    const params = { path: [copy], flip: true, from: { frame: { origin: [40, 0, 0], x: [1, 0, 0], z: [0, 0, 1] } }, to: { frame: { origin: [30, 10, 5], x: [0, 1, 0], z: [0, 0, 1] } }, match_axes: [true, true, true, true, true, true] };
    run(ops, "occurrence.align", params);
    expect(boxes(ops)).toEqual({ Tab: [0, 0, 0, 10, 4, 2], "Tab@2": [26, 10, 5, 30, 20, 7] });
    must(ops.edit.undo(meta(ops, "back")));
    // The same from the copy's own coordinates.
    run(ops, "occurrence.align", { ...params, from: { frame: { x: [1, 0, 0], z: [0, 0, 1] }, path: [copy] } });
    expect(boxes(ops)["Tab@2"]).toEqual([26, 10, 5, 30, 20, 7]);
  });

  // Upstream occurrence_align_frame_match_keeps_the_parent_rotation_and_child_standoff.
  it("moves a placement inside a turned parent along the world's directions", () => {
    const ops = new DesignOps(kernel, solver);
    const frame = run(ops, "component.create", { name: "Frame", activate: false, grounded: false }).component!;
    run(ops, "occurrence.move", { occurrence: frame, axis: [0, 0, 1], angle: 90 });
    const child = run(ops, "component.create", { name: "Insert", parent: frame }).component!;
    box(ops, "Tab", [0, 0, 0], [10, 4, 2]);
    run(ops, "component.activate", { component: "root" });
    const p = { path: [frame, child], flip: true, from: { frame: { x: [0, 1, 0], z: [0, 0, 1] } }, to: { frame: { origin: [30, 10, 5], x: [-1, 0, 0], z: [0, 0, 1] } } };
    run(ops, "occurrence.align", { ...p, match_axes: [true, false, false, false, false, false] });
    const t = [...occurrenceOf(ops, child)!.transform];
    expect(t[3]).toBeCloseTo(10, 8);
    expect(t[7]).toBeCloseTo(0, 8);
  });

  it("moves several as one, leaves out what one of them holds, and refuses what it can't move", () => {
    const { ops, plate, part, cube } = plateAndPart();
    const inner = run(ops, "component.create", { name: "Inner", parent: part, grounded: false }).component!;
    box(ops, "Bolt", [3, 3, 10], [4, 4, 4]);
    run(ops, "component.activate", { component: "root" });
    const other = run(ops, "component.create", { name: "Other", grounded: false }).component!;
    box(ops, "Lid", [100, 0, 100], [5, 5, 5]);
    run(ops, "component.activate", { component: "root" });
    const r = run(ops, "occurrence.align", { paths: [[part], [part, inner], [other]], from: { face: { step: cube, role: "-z" } }, to: { face: { step: plate, role: "+z" } } });
    expect(r.occurrences).toEqual([part, other]);
    expect(boxes(ops)).toMatchObject({ Cube: [20, 15, 10, 30, 25, 20], Bolt: [23, 18, 20, 27, 22, 24], Lid: [100, 0, 30, 105, 5, 35] });
    must(ops.edit.undo(meta(ops, "back, in one")));
    expect(boxes(ops)).toMatchObject({ Cube: [20, 15, 80, 30, 25, 90], Lid: [100, 0, 100, 105, 5, 105] });
    expect(no(ops, "occurrence.align", { occurrence: part, from: [0, 0, 0], to: { frame: { z: [0, 0, 1] }, path: [part, inner] } }).context["expected"]).toMatch(/what stays/);
    expect(no(ops, "occurrence.align", { occurrence: part, path: [part], occurrences: [part], from: "origin", to: [1, 0, 0] }).context["expected"]).toMatch(/one way/);
    expect(no(ops, "occurrence.align", { occurrence: part, from: "origin", to: [1, 0, 0], flip: true }).context["expected"]).toMatch(/flip/);
    run(ops, "occurrence.ground", { occurrence: part, grounded: true });
    no(ops, "occurrence.align", { occurrence: part, from: "origin", to: [1, 0, 0] }, "Disabled");
    run(ops, "occurrence.align", { occurrence: part, from: "origin", to: [1, 0, 0], move_grounded: true });
    expect(boxes(ops)["Cube"]).toEqual([21, 15, 80, 31, 25, 90]);
    // A second placement of Part: its Inner moves in both, and the reply says so.
    run(ops, "occurrence.copy", { component: part, translate: [0, 100, 0], parent: "root" });
    const s = run(ops, "occurrence.align", { path: [part, inner], from: "origin", to: [0, 0, 2] });
    expect(s.shared).toEqual([[part, inner]]);
    const second = ops.getState().occurrences!.at(-1)!.id;
    expect(no(ops, "occurrence.align", { paths: [[part, inner], [second, inner]], from: "origin", to: [0, 0, 2] }).what).toMatch(/shared child/);
  });
});

describe("occurrence.bom_type", () => {
  it("counts one placement as another type in bills and masses, as its component again with null, and survives a file", () => {
    const ops = new DesignOps(kernel, solver);
    const bolt = run(ops, "component.create", { name: "Bolt" }).component!;
    box(ops, "Shank", [0, 0, 0], [5, 5, 20]);
    run(ops, "component.activate", { component: "root" });
    const second = run(ops, "occurrence.copy", { component: bolt, translate: [20, 0, 0], parent: "root" }).occurrence!;
    const rows = (d: DesignOps) => (read(d, "assembly.bom", {}) as unknown as { rows: { count: number; bom_type?: string }[] }).rows;
    const counted = (d: DesignOps) => rows(d).reduce((n, r) => n + r.count, 0);
    const bodies = (d: DesignOps) => (read(d, "component.properties", { component: "root" }) as unknown as { body_count: number }).body_count;
    expect(counted(ops)).toBe(2);
    const r = run(ops, "occurrence.bom_type", { occurrence: "Bolt:2", bom_type: "reference" });
    expect(r).toMatchObject({ occurrence: second, bom_type: "reference", effective: "reference" });
    expect([counted(ops), bodies(ops)]).toEqual([1, 1]);
    expect([counted(reopen(ops)), bodies(reopen(ops))]).toEqual([1, 1]);
    const entries = head(ops);
    run(ops, "occurrence.bom_type", { occurrence: second, bom_type: "reference" });
    expect(head(ops)).toBe(entries);
    // The component's own type, and a placement that stays normal in spite of it.
    run(ops, "component.metadata.set", { component: bolt, bom_type: "reference" });
    run(ops, "occurrence.bom_type", { occurrence: bolt, path: [bolt], bom_type: "normal" });
    expect(counted(ops)).toBe(1);
    expect(run(ops, "occurrence.bom_type", { occurrence: second, bom_type: null })).toMatchObject({ bom_type: "same_as_component", effective: "reference" });
    expect(run(ops, "occurrence.bom_type", { occurrence: bolt, bom_type: "same_as_component" })).toMatchObject({ effective: "reference" });
    expect(counted(ops)).toBe(0);
    no(ops, "occurrence.bom_type", { occurrence: second, bom_type: "spare" });
    no(ops, "occurrence.bom_type", { occurrence: "Nut:1", bom_type: "normal" });
  });
});
