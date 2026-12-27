// Section Analysis (upstream crates/engine/src/cmd/section.rs at 0b976da3bc2406ccde5b057f049805e1a13a8ab6), called through
// PilotCadOps as an agent calls it. The cases and values are upstream's own tests of it (crates/engine/src/tests.rs,
// `section_analysis` to `section_analysis_refuses_hostile_params`), on its 40 × 30 × 20 box from the origin.

import { describe, expect, it } from "vitest";
import { PilotCadOps, type OpResult } from "../src/ops/cadops.js";
import type { MadePlane, SectionPlane } from "../src/ops/section.js";
import { NO_SECTION, sectionCuts, sectionHatchLine, sectionKeeps } from "../src/ops/section.js";
import { SectionHistory } from "../src/ops/sectionHistory.js";
import type { SectionReply } from "../src/ops/sectionCalls.js";
import type { Vec3 } from "../src/kernel/types.js";
import { weldMesh } from "../src/mesh/trimesh.js";
import { stlBinary } from "../src/ops/stl.js";
import { box, expectClose, kernel, meta, must, refused, reopened, solver } from "./support.js";

type Params = Record<string, unknown>;
type Set = Extract<SectionReply, { folder: unknown }>;

function design(): PilotCadOps {
  const ops = new PilotCadOps(kernel, solver);
  box(ops, { name: "Box" });
  return ops;
}
const call = (ops: PilotCadOps, id: string, params: Params) => ops.execute(id, params, meta(ops, "Cut the part open"));
const run = (ops: PilotCadOps, id: string, params: Params): OpResult => must(call(ops, id, params));
const section = (ops: PilotCadOps, params: Params) => run(ops, "inspect.section", params).section_analysis as Set;
const state = (ops: PilotCadOps) => ops.sectionOnShow.state;
const planes = (ops: PilotCadOps) => state(ops).planes;
const shown = (ops: PilotCadOps) => planes(ops).filter((c) => !c.hidden).map((c) => c.id);
const hidden = (ops: PilotCadOps) => planes(ops).filter((c) => c.hidden).map((c) => c.id);
const only = (ops: PilotCadOps): SectionPlane => {
  expect(planes(ops)).toHaveLength(1);
  return planes(ops)[0]!;
};
const keeps = (ops: PilotCadOps, p: Vec3) => sectionKeeps(sectionCuts(state(ops)), p);
const undo = (ops: PilotCadOps) => must(ops.undo(meta(ops, "Undo")));
const redo = (ops: PilotCadOps) => must(ops.redo(meta(ops, "Redo")));
const list = (ops: PilotCadOps) => must(ops.inspect.sectionList());

describe("inspect.section", () => {
  it("cuts the view without touching the design", () => {
    const ops = design();
    const before = ops.revision;
    let r = section(ops, { plane: "XZ", offset: 15 });
    expectClose(only(ops).origin, [0, -15, 0]);
    expect(only(ops).normal).toEqual([0, 1, 0]);
    expect(r.section).toEqual({ id: 1, origin: [0, -15, 0], normal: [0, 1, 0], hatch: true, axis: "Y", at: -15 } satisfies MadePlane);
    r = section(ops, { plane: "XZ", offset: 15, hatch: false });
    expect([state(ops).hatch, r.section!.hatch]).toEqual([false, false]);
    section(ops, { plane: "XZ", offset: 15 });
    expect(state(ops).hatch).toBe(true);
    section(ops, { plane: { origin: [0, 0, 5], normal: [0, 0, 2] }, flip: true });
    expect([only(ops).origin, only(ops).normal]).toEqual([[0, 0, 5], [0, 0, -1]]);
    expect(refused(call(ops, "inspect.section", { plane: { normal: [0, 0, 0] } }), "BadParams").what).toContain("non-zero `normal`");
    section(ops, { clear: true });
    expect(planes(ops)).toEqual([]);
    for (const [plane, at, flip] of [["XZ", -282.5, false], ["XZ", 7, true], ["XY", 3, false], ["YZ", -4, true]] as const) {
      r = section(ops, { plane, at, flip });
      expect(r.section!.at, plane).toBe(at);
      expectClose(only(ops).origin.reduce((a, b) => a + b, 0), at, 1e-12);
    }
    expect(refused(call(ops, "inspect.section", { plane: "XZ", at: 1, offset: 1 }), "BadParams").what).toContain("not both");
    expect(refused(call(ops, "inspect.section", { plane: { normal: [0, 1, 0] }, at: 1 }), "BadParams").what).toContain("`at` needs a named plane");
    section(ops, { clear: true });
    expect(ops.revision).toBe(before);
    expect(ops.getState().section).toBeUndefined();
  });

  it("moves the cut into the part for a positive distance, and Flip keeps the plane in place", () => {
    const ops = design();
    const top = { origin: [20, 15, 20], normal: [0, 0, 1] };
    section(ops, { plane: top, offset: 5 });
    expect([only(ops).origin[2], only(ops).normal]).toEqual([15, [0, 0, 1]]);
    expect([keeps(ops, [20, 15, 17]), keeps(ops, [20, 15, 13])]).toEqual([false, true]);
    section(ops, { plane: top, offset: 12 });
    expect(keeps(ops, [20, 15, 10])).toBe(false);
    section(ops, { plane: top, offset: -3 });
    expect([only(ops).origin[2], keeps(ops, [20, 15, 19])]).toEqual([23, true]);
    section(ops, { plane: top, offset: 5, flip: true });
    expect([only(ops).origin[2], only(ops).normal]).toEqual([15, [0, 0, -1]]);
    section(ops, { plane: "XY", offset: 4 });
    expect([only(ops).origin[2], keeps(ops, [1, 1, -2])]).toEqual([-4, false]);
  });

  it("reads a length as an expression over the design's parameters", () => {
    const ops = design();
    must(ops.parameters.add({ name: "wall", expression: "4 mm" }, meta(ops, "A wall")));
    expect(section(ops, { plane: "XY", at: "wall * 2", slice: "1 in" }).section).toMatchObject({ at: 8, slice: 25.4 });
    expect(refused(call(ops, "inspect.section", { plane: "XY", at: "nothing * 2" }), "BadParams").context).toMatchObject({ pointer: "/at" });
  });

  it("flips each plane on its own", () => {
    const ops = design();
    const front = { origin: [20, 0, 10], normal: [0, -1, 0] }, end = { origin: [40, 15, 10], normal: [1, 0, 0] };
    section(ops, { plane: front, offset: 10 });
    const { id } = section(ops, { plane: end, add: true }).section!;
    expect(keeps(ops, [39, 5, 10])).toBe(false);
    expect(keeps(ops, [39, 15, 10])).toBe(true);
    section(ops, { plane: end, offset: 18, replace: id });
    expect([keeps(ops, [30, 5, 10]), keeps(ops, [10, 15, 10]), keeps(ops, [30, 20, 10])]).toEqual([false, true, false]);
    const first = planes(ops)[0];
    section(ops, { plane: end, offset: 18, flip: true, replace: id });
    expect(planes(ops)[0]).toEqual(first);
    expect([planes(ops)[1]!.normal, planes(ops)[1]!.origin[0]]).toEqual([[-1, 0, 0], 22]);
  });

  it("cuts with several planes, each with its lowest free id", () => {
    const ops = design();
    expect(section(ops, { plane: { origin: [0, 15, 0], normal: [0, -1, 0] }, add: true })).toMatchObject({ section: { id: 1 }, planes: [{ id: 1 }] });
    const r = section(ops, { plane: "YZ", at: 20, flip: true, add: true, hatch: false });
    expect(r).toMatchObject({ section: { id: 2, axis: "X", at: 20 }, planes: [{ normal: [0, -1, 0] }, { normal: [-1, 0, 0] }] });
    expect(state(ops).hatch).toBe(false);
    expect(([[30, 20, 10], [10, 5, 10], [10, 20, 10], [30, 5, 10]] as Vec3[]).map((p) => keeps(ops, p))).toEqual([true, false, false, false]);
    section(ops, { plane: "XY", at: 18, add: true });
    expect([state(ops).hatch, planes(ops).length]).toEqual([false, 3]);
    expect(refused(call(ops, "inspect.section", { plane: "XY", at: 18, add: true }), "BadParams").what).toContain("already cuts with this plane");
    for (const z of [1, 2, 3]) section(ops, { plane: { origin: [0, 0, z], normal: [0, 0, -1] }, add: true });
    expect(refused(call(ops, "inspect.section", { plane: "XY", at: 4, add: true }), "BadParams").what).toContain("at most 6 planes");
    expect(section(ops, { remove: 2 }).planes.map((c) => c.id)).toEqual([1, 3, 4, 5, 6]);
    expect(section(ops, { plane: "XZ", at: 9, add: true }).section!.id).toBe(2);
    expect(new Set(planes(ops).map((c) => sectionHatchLine([0, 0, 1], c.id).map((v) => v.toFixed(6)).join())).size).toBe(6);
    expect(section(ops, { plane: "XZ", at: 12, replace: 3 })).toMatchObject({ section: { id: 3, at: 12, hatch: false }, planes: [{ id: 1 }, { id: 2 }, { id: 3, origin: [0, 12, 0] }, { id: 4 }, { id: 5 }, { id: 6 }] });
    expect(refused(call(ops, "inspect.section", { plane: "XZ", at: 9, replace: 3 }), "BadParams").what).toContain("already cuts with this plane");
    expect(section(ops, { plane: "XZ", offset: 15 })).toMatchObject({ section: { id: 1, hatch: true }, planes: [{ id: 1 }] });
    expect(section(ops, { remove: 1 })).toEqual({ section: null, planes: [], folder: null });
  });

  it("hides and shows planes with their eyes", () => {
    const ops = design();
    section(ops, { plane: "XZ", at: 15 });
    section(ops, { plane: "YZ", at: 20, add: true });
    const both = planes(ops);
    expect(section(ops, { hide: 1 }).planes.map((c) => c.hidden)).toEqual([true, false]);
    expect(section(ops, { plane: "XY", add: true }).section!.id).toBe(3);
    expect(refused(call(ops, "inspect.section", { plane: "XZ", at: 15, add: true }), "BadParams").what).toContain("already cuts");
    section(ops, { remove: 3 });
    section(ops, { show: 1 });
    expect(planes(ops)).toEqual(both);
    section(ops, { hide: [1, 2] });
    expect(shown(ops)).toEqual([]);
    expect(section(ops, { plane: "XZ", at: 10, replace: 1 }).section!.id).toBe(1);
    expect([shown(ops), hidden(ops)]).toEqual([[1], [2]]);
    for (const z of [1, 2, 3, 4]) section(ops, { plane: "XY", at: z, add: true });
    refused(call(ops, "inspect.section", { plane: "XY", at: 5, add: true }), "BadParams");
    section(ops, { hide: 1 });
    section(ops, { plane: "XZ" });
    expect([shown(ops), hidden(ops)]).toEqual([[1], []]);
  });

  it("hides the Analysis folder and brings its planes back", () => {
    const ops = design();
    for (const p of [{ plane: "XZ", at: 15 }, { plane: "YZ", at: 20, add: true }, { plane: "XY", at: 5, add: true }]) section(ops, p);
    section(ops, { hide: 3 });
    expect(section(ops, { folder: false }).folder).toEqual([1, 2]);
    expect(shown(ops)).toEqual([]);
    section(ops, { hide: 1 });
    section(ops, { show: 3 });
    expect([shown(ops), state(ops).folder]).toEqual([[], [2, 3]]);
    section(ops, { folder: true });
    expect([shown(ops), hidden(ops), state(ops).folder]).toEqual([[2, 3], [1], null]);
    section(ops, { folder: false });
    section(ops, { plane: "XY", at: 2, add: true });
    expect([shown(ops), hidden(ops), state(ops).folder]).toEqual([[2, 3, 4], [1], null]);
    undo(ops);
    expect([shown(ops), state(ops).folder]).toEqual([[], [2, 3]]);
    redo(ops);
    expect(state(ops).folder).toBeNull();
    section(ops, { folder: false });
    section(ops, { remove: 2 });
    expect(state(ops).folder).toEqual([3, 4]);
    section(ops, { clear: true });
    expect(state(ops).folder).toBeNull();
    refused(call(ops, "inspect.section", { folder: false, hide: 1 }), "BadParams");
    refused(call(ops, "inspect.section", { folder: "no" }), "BadParams");
    // Upstream #29123: a plane the hidden folder would bring back shows the folder again and is not added twice.
    section(ops, { plane: "YZ", offset: "0 mm" });
    section(ops, { plane: "XY", at: 7, add: true });
    section(ops, { plane: "XZ", at: 9, add: true });
    section(ops, { hide: 3 });
    section(ops, { folder: false });
    expect([hidden(ops), state(ops).folder]).toEqual([[1, 2, 3], [1, 2]]);
    expect(refused(call(ops, "inspect.section", { plane: "XZ", at: 9, add: true }), "BadParams").what).toContain("already cuts");
    expect(section(ops, { plane: "YZ", offset: "0 mm", add: true, hatch: false })).toMatchObject({ section: { id: 1, axis: "X", hatch: false }, folder: null, planes: [{ id: 1 }, { id: 2 }, { id: 3 }] });
    expect([shown(ops), hidden(ops)]).toEqual([[1, 2], [3]]);
    expect(refused(call(ops, "inspect.section", { plane: "YZ", offset: "0 mm", add: true }), "BadParams").what).toContain("already cuts");
  });

  it("keeps a slab for a slice, which counts as two planes", () => {
    const ops = design();
    expect(section(ops, { plane: "XY", at: 10, slice: 4 }).section).toMatchObject({ id: 1, slice: 4 });
    expect([9, 11.9, 12.1, 7.9].map((z) => keeps(ops, [1, 1, z]))).toEqual([true, true, false, false]);
    section(ops, { plane: "XZ", slice: 0, add: true });
    section(ops, { plane: "YZ", slice: 1, add: true });
    expect(refused(call(ops, "inspect.section", { plane: "XY", at: 1, add: true }), "BadParams").what).toContain("a slice counting as two");
    // Moved without `slice`, a plane hides one side again.
    expect(section(ops, { plane: "XY", at: 10, replace: 1 }).section).not.toHaveProperty("slice");
    expect(refused(call(ops, "inspect.section", { plane: "XY", slice: -1 }), "BadParams").context).toMatchObject({ pointer: "/slice", expected: "`slice` must be a thickness of 0 or more" });
  });

  it("cuts on a construction plane where its component stands", () => {
    const ops = design();
    const plane = run(ops, "construct.plane.offset", { base: "XY", offset: 12, name: "Mid" }).feature;
    expect(section(ops, { plane: "Mid", offset: 2 }).section).toMatchObject({ origin: [0, 0, 10], normal: [0, 0, 1] });
    expect(section(ops, { plane }).section).not.toHaveProperty("axis");
    expect(refused(call(ops, "inspect.section", { plane: "Mid", at: 2 }), "BadParams").what).toContain("`at` needs a named plane");
    expect(refused(call(ops, "inspect.section", { plane: "Nowhere" }), "BadParams").what).toContain("`plane` must be XY, XZ, YZ");
  });

  it("cuts on every kind of construction plane, and names one that is not built", () => {
    const ops = design();
    const extrude = ops.getState().steps.find((x) => x.command === "solid.extrude")!.stepId;
    const top = { face: { step: extrude, role: "top" } };
    const middle = run(ops, "construct.plane.midplane", { a: { plane: "XY" }, b: top, name: "Middle" }).feature;
    expectClose(section(ops, { plane: "Middle" }).section!.origin[2], 10);
    const found = run(ops, "construct.plane", { refs: [{ plane: "XY" }, top] }).feature;
    expectClose(section(ops, { plane: found }).section!.origin[2], 10);
    // Without the box the planes on its top are in conflict: known, but standing nowhere.
    must(ops.retract(extrude, meta(ops, "take the box away")));
    expect(ops.getState().steps.find((x) => x.stepId === middle)!.status).toBe("conflict");
    expect(refused(call(ops, "inspect.section", { plane: "Middle" }), "BadParams").what).toContain("construction plane `Middle` is not built");
    // An axis is no plane.
    run(ops, "construct.axis.two_planes", { a: { plane: "XY" }, b: { plane: "XZ" }, name: "Line" });
    expect(refused(call(ops, "inspect.section", { plane: "Line" }), "BadParams").what).toContain("`plane` must be XY, XZ, YZ");
  });

  it("takes a construction plane's name in the active component first, and refuses one several others have", () => {
    const ops = design();
    const at = (offset: number) => run(ops, "construct.plane.offset", { base: "XY", offset, name: "Mid" }).feature;
    const part = (name: string) => {
      const id = run(ops, "component.create", { name }).feature;
      run(ops, "component.activate", { component: id });
      return id;
    };
    const cut = (plane: string) => section(ops, { plane }).section!.origin[2];
    const first = part("First"), low = at(3);
    const second = part("Second"), high = at(7);
    expect(cut("Mid")).toBe(7);
    run(ops, "component.activate", { component: first });
    expect(cut("Mid")).toBe(3);
    run(ops, "component.activate", { component: "root" });
    const no = refused(call(ops, "inspect.section", { plane: "Mid" }), "BadParams");
    expect(no.what).toContain(`several construction planes are called \`Mid\` (ids ${low}, ${high})`);
    refused(ops.read("inspect.section.measure", { plane: "Mid" }), "BadParams");
    expect([cut(low), cut(high)]).toEqual([3, 7]);
    // A deleted plane has no name, in the active component or another.
    must(ops.retract(high, meta(ops, "Only one is left")));
    expect(cut("Mid")).toBe(3);
    run(ops, "component.activate", { component: second });
    expect(cut("Mid")).toBe(3);
  });

  it("forgets a construction plane's name when its component is deleted", () => {
    const ops = design();
    const part = (name: string) => run(ops, "component.create", { name, activate: false }).feature;
    const own = run(ops, "construct.plane.offset", { base: "XY", offset: 3, name: "Mid" }).feature;
    const gone = part("Gone"), left = part("Left");
    run(ops, "component.move_features", { features: [own], component: gone });
    run(ops, "component.activate", { component: left });
    run(ops, "construct.plane.offset", { base: "XY", offset: 7, name: "Mid" });
    run(ops, "component.activate", { component: "root" });
    run(ops, "component.delete", { component: gone });
    expect(section(ops, { plane: "Mid" }).section!.origin[2]).toBe(7);
    run(ops, "component.delete", { component: left });
    expect(refused(call(ops, "inspect.section", { plane: "Mid" }), "BadParams").what).toContain("`plane` must be XY, XZ, YZ");
  });

  it("refuses hostile params and leaves the section as it was", () => {
    const ops = design();
    section(ops, { plane: "XZ", offset: 5 });
    const before = state(ops);
    const n = [1e308, 1e308, 1e308];
    for (const p of [
      { remove: 9 }, { remove: -1 }, { remove: 1.5 }, { remove: 1, plane: "XY" }, { remove: 1, add: true }, { plane: "XY", replace: 9 }, { plane: "XY", replace: -1 },
      { plane: "XY", replace: 1, add: true }, { plane: "XY", replace: 1, remove: 1 }, { replace: 1 }, { plane: { origin: [0, 0], normal: [0, 0, 1] } }, { plane: { origin: [1e12, 0, 0], normal: [0, 0, 1] } },
      { plane: "XY", add: "yes" }, { plane: "XY", add: 1 }, { plane: "XY", flip: "yes" }, { plane: "XY", hatch: 1 }, { plane: "XY", clear: true, flip: "yes" }, { plane: "XY", clear: [true] },
      { plane: { origin: "here", normal: [1, 0, 0] }, add: true }, { plane: { origin: [0, 0, 0], normal: [0, 0, 0] }, add: true }, { plane: null, add: true }, { add: true }, {}, { plane: [1, 2, 3], add: true },
      { hide: 9 }, { hide: [1, 9] }, { hide: -1 }, { hide: [1.5] }, { show: { id: 1 } }, { hide: 1, show: 1 }, { hide: 1, plane: "XY" }, { hide: 1, add: true }, { show: 1, remove: 1 }, { show: 1, replace: 1 },
      { plane: "XY", offset: NaN }, { plane: "XY", sideways: true }, { hide: 1, save: "x" }, { plane: "XY", save: "  " }, { plane: "XY", save: "n".repeat(129) },
    ]) {
      refused(call(ops, "inspect.section", p), "BadParams");
      expect(state(ops), JSON.stringify(p)).toBe(before);
    }
    // A direction of any length is taken.
    expectClose(section(ops, { plane: { normal: n } }).section!.normal, [3 ** -0.5, 3 ** -0.5, 3 ** -0.5], 1e-12);
  });
});

describe("undo of a section", () => {
  it("takes each change back in its turn and never touches the design", () => {
    const ops = design();
    const revision = ops.revision;
    const states = [state(ops)];
    for (const p of [
      { plane: "XZ", offset: -15 }, { plane: "YZ", at: 20, add: true }, { plane: "YZ", at: 25, replace: 2 }, { plane: "YZ", at: 25, flip: true, replace: 2 }, { hide: 1 }, { show: [1] }, { folder: false },
      { hide: 2 }, { folder: true }, { plane: "XZ", offset: -15, hatch: false, replace: 1 }, { remove: 2 }, { plane: "XY", add: true }, { clear: true },
    ]) {
      section(ops, p);
      expect(ops.nextUndoRedo().undo).toMatchObject({ command: "inspect.section" });
      states.push(state(ops));
    }
    for (const want of [...states].reverse().slice(1)) {
      undo(ops);
      expect(state(ops)).toEqual(want);
    }
    expect(ops.nextUndoRedo()).toMatchObject({ undo: { command: "solid.extrude" }, redo: { command: "inspect.section" } });
    for (const want of states.slice(1)) {
      redo(ops);
      expect(state(ops)).toEqual(want);
    }
    expect(ops.revision).toBe(revision);
    // A refused change and one that changes nothing take no step.
    refused(call(ops, "inspect.section", { remove: 7 }), "BadParams");
    section(ops, { clear: true });
    undo(ops);
    expect(state(ops)).toEqual(states.at(-2));
  });

  it("undoes the design's changes and the section's in the order they were made", () => {
    const ops = design();
    section(ops, { plane: "XZ", offset: -15 });
    const cut = state(ops);
    box(ops, { p0: [50, 0], p1: [55, 5], name: "Small" });
    section(ops, { hide: 1 });
    undo(ops);
    expect(state(ops)).toEqual(cut);
    expect(ops.getState().bodies.map((b) => b.name)).toEqual(["Box", "Small"]);
    undo(ops);
    expect(ops.getState().bodies.map((b) => b.name)).toEqual(["Box"]);
    expect(state(ops)).toEqual(cut);
    redo(ops);
    redo(ops);
    expect([hidden(ops), ops.getState().bodies.length]).toEqual([[1], 2]);
    // A new change of the section ends the redo of what was undone, as any change does.
    undo(ops);
    undo(ops);
    section(ops, { plane: "XY", at: 3 });
    expect(ops.nextUndoRedo().redo).toBeNull();
    refused(ops.redo(meta(ops, "Redo")), "Disabled");
  });

  it("forgets a batch whole when there are more changes than it keeps", () => {
    const history = new SectionHistory(), log = { head: 0, undoneCount: 0, unitAt: () => undefined };
    const cut = (z: number, unit?: string) => history.change({ ...NO_SECTION, planes: [{ id: 1, origin: [0, 0, z], normal: [0, 0, 1], hidden: false }] }, log, { command: "inspect.section", intent: "Cut", tied: false, ...(unit ? { unit } : {}) });
    for (let z = 1; z <= 100; z++) cut(z, "batch");
    for (let z = 101; z <= 5050; z++) cut(z);
    while (history.undo(log));
    // The section the batch ended on, and no state from the middle of it.
    expect(history.state.planes[0]!.origin[2]).toBe(100);
  });

  it("takes a refused batch's section back and undoes a landed one whole", () => {
    const ops = design();
    section(ops, { plane: "XZ" });
    const before = state(ops);
    const cut = { command: "inspect.section", params: { plane: "XY", at: 5 } }, saved = { command: "inspect.section.save", params: { name: "Mid" } };
    expect(ops.batch([cut, saved, { command: "inspect.section.show", params: { section: "Nobody" } }], meta(ops, "Cut and save")).ok).toBe(false);
    expect([state(ops), ops.getState().savedSections]).toEqual([before, undefined]);
    must(ops.batch([cut, saved], meta(ops, "Cut and save")));
    expect([only(ops).origin[2], list(ops).shown]).toEqual([5, "Mid"]);
    undo(ops);
    expect([state(ops), list(ops).sections]).toEqual([before, []]);
    redo(ops);
    expect([only(ops).origin[2], list(ops).shown]).toEqual([5, "Mid"]);
  });
});

describe("saved sections", () => {
  it("are kept, switched, renamed and saved with the design", () => {
    const ops = design();
    expect(refused(call(ops, "inspect.section.save", { name: "Nothing yet" }), "Disabled")).toMatchObject({ what: expect.stringContaining("there is no Section Analysis to save"), context: { satisfiedBy: "inspect.section" } });
    section(ops, { plane: "XZ", at: 15 });
    expect(run(ops, "inspect.section.save", { name: " Wall " }).section_analysis).toEqual({ section: "Wall", planes: 1 });
    section(ops, { plane: "YZ", at: 20, hatch: false });
    run(ops, "inspect.section.save", { name: "End" });
    expect(list(ops)).toMatchObject({ sections: [{ name: "Wall", hatch: true }, { name: "End", hatch: false, planes: [{ id: 1, origin: [20, 0, 0], normal: [1, 0, 0], hidden: false }] }], shown: "End" });
    expect(run(ops, "inspect.section.show", { section: "Wall" }).section_analysis).toMatchObject({ section: "Wall", hatch: true, planes: [{ origin: [0, 15, 0] }] });
    expect([only(ops).origin[1], state(ops).hatch, list(ops).shown]).toEqual([15, true, "Wall"]);
    run(ops, "inspect.section.show", { section: "End" });
    undo(ops);
    expect(only(ops).origin[1]).toBe(15);
    refused(call(ops, "inspect.section.show", { section: "Missing" }), "BadParams");
    refused(call(ops, "inspect.section.save", { name: "  " }), "BadParams");
    expect(refused(call(ops, "inspect.section.rename", { section: "Wall", name: "End" }), "BadParams").what).toContain("another saved section is called `End`");
    run(ops, "inspect.section.rename", { section: "Wall", name: "Inner wall" });

    // Saved and opened again, both are there; the section on show is not.
    const again = reopened(ops);
    expect(list(again)).toMatchObject({ sections: [{ name: "Inner wall" }, { name: "End" }], shown: null });
    expect(planes(again)).toEqual([]);
    run(again, "inspect.section.show", { section: "End" });
    // Upstream #32599: a deleted section's plane leaves the section on show with it, and undo brings both back.
    run(again, "inspect.section.delete", { section: "End" });
    expect(planes(again)).toEqual([]);
    undo(again);
    expect([only(again).origin[0], list(again).sections.length]).toEqual([20, 2]);
    // So does a plane that is the saved one but for a rounding.
    section(again, { plane: { origin: [20 + 1e-12, 0, 0], normal: [1, 0, 0] } });
    run(again, "inspect.section.delete", { section: "End" });
    expect(planes(again)).toEqual([]);
    section(again, { plane: "XY", at: 5 });
    run(again, "inspect.section.delete", { section: "Inner wall" });
    expect([only(again).origin[2], again.getState().savedSections]).toEqual([5, undefined]);
  });

  it("are one undo step each, with the plane that `save` keeps", () => {
    const ops = design();
    const saved = run(ops, "inspect.section", { plane: "XY", at: "2 * 5", save: "Mid" });
    expect(saved.revision).toBe(ops.revision);
    expect(ops.getState().savedSections).toEqual([{ name: "Mid", hatch: true, step: expect.any(String), planes: [{ id: 1, origin: [0, 0, 10], normal: [0, 0, 1], hidden: false }] }]);
    undo(ops);
    expect([planes(ops), ops.getState().savedSections]).toEqual([[], undefined]);
    redo(ops);
    expect(list(ops).shown).toBe("Mid");
    // Saving the same again changes nothing: no step.
    const at = ops.revision;
    run(ops, "inspect.section.save", { name: "Mid" });
    run(ops, "inspect.section.rename", { section: "Mid", name: "Mid" });
    expect(ops.revision).toBe(at);
    expect(refused(ops.amend(saved.feature, { save: "Other" }, meta(ops, "Rename it")), "Disabled").what).toContain("changed the saved Section Analyses");
    // The file opens, though the call held an expression.
    expect(list(reopened(ops)).sections).toEqual(list(ops).sections);
  });

  it("show beside the section with `add`, one plane saved alone", () => {
    const ops = design();
    section(ops, { plane: "XZ", at: 15 });
    section(ops, { plane: "YZ", at: 20, add: true });
    section(ops, { hide: 2 });
    run(ops, "inspect.section.save", { name: "End", plane: 2 });
    expect(list(ops).sections[0]).toMatchObject({ planes: [{ id: 2, hidden: false }] });
    refused(call(ops, "inspect.section.save", { name: "End", plane: 5 }), "BadParams");
    section(ops, { plane: "XY", at: 5 });
    run(ops, "inspect.section.show", { section: "End", add: true });
    expect(planes(ops).map((c) => [c.id, c.origin])).toEqual([[1, [0, 0, 5]], [2, [20, 0, 0]]]);
    run(ops, "inspect.section.show", { section: "End", add: true });
    expect(planes(ops)).toHaveLength(2);
    // The same plane named by another point of it is not added twice either.
    section(ops, { plane: { origin: [20, 7, 3], normal: [1, 0, 0] }, replace: 2 });
    run(ops, "inspect.section.show", { section: "End", add: true });
    expect(planes(ops)).toHaveLength(2);
  });

  // Upstream keeps the plane moved alone, and so loses the others.
  it("keep their other planes when one of them is moved", () => {
    const ops = design();
    section(ops, { plane: "XZ", at: 15 });
    section(ops, { plane: "YZ", at: 20, add: true });
    run(ops, "inspect.section.save", { name: "Quarter" });
    section(ops, { plane: "YZ", at: 30, replace: 2, save: "Quarter" });
    const at = () => list(ops).sections[0]!.planes.map((c) => [c.id, ...c.origin]);
    expect(at()).toEqual([[1, 0, 15, 0], [2, 30, 0, 0]]);
    expect(list(ops).shown).toBe("Quarter");
    undo(ops);
    expect(at()).toEqual([[1, 0, 15, 0], [2, 20, 0, 0]]);
    // Shown beside another plane its planes have other ids; the saved ones keep theirs.
    section(ops, { plane: "XY", at: 5 });
    run(ops, "inspect.section.show", { section: "Quarter", add: true });
    const moved = planes(ops).find((c) => c.origin[1] === 15)!.id;
    expect(moved).not.toBe(1);
    section(ops, { plane: "XZ", at: 12, replace: moved, save: "Quarter" });
    expect(at()).toEqual([[1, 0, 12, 0], [2, 20, 0, 0]]);
    // A plane the saved section does not have replaces it whole, as a new plane does.
    section(ops, { plane: "XY", at: 6, replace: planes(ops).find((c) => c.origin[2] === 5)!.id, save: "Quarter" });
    expect(list(ops).sections[0]!.planes.map((c) => c.origin)).toEqual([[0, 0, 6]]);
  });

  it("keep their other planes when a hidden one is moved, one alike with it dropped, and refuse a slice without room", () => {
    const ops = design();
    const at = (name: string) => list(ops).sections.find((x) => x.name === name)!.planes.map((c) => [c.id, ...c.origin, c.hidden]);
    section(ops, { plane: "XZ", at: 15 });
    section(ops, { plane: "XZ", at: 20, add: true });
    section(ops, { hide: 2 });
    run(ops, "inspect.section.save", { name: "Q" });
    section(ops, { plane: "XZ", at: 25, replace: 2, save: "Q" });
    expect(at("Q")).toEqual([[1, 0, 15, 0, false], [2, 0, 25, 0, false]]);
    section(ops, { remove: 2 });
    section(ops, { plane: "XZ", at: 25, replace: 1, save: "Q" });
    expect(at("Q")).toEqual([[1, 0, 25, 0, false]]);
    section(ops, { clear: true });
    for (let k = 0; k < 6; k++) section(ops, { plane: "XY", at: k + 1, add: true });
    run(ops, "inspect.section.save", { name: "Six" });
    section(ops, { plane: "XY", at: 1 });
    expect(refused(call(ops, "inspect.section", { plane: "XY", at: 1, replace: 1, slice: 2, save: "Six" }), "BadParams").what).toContain("the saved section `Six` has no room for the slice beside its other planes");
    expect(at("Six")).toHaveLength(6);
  });

  it("are told apart far from the origin", () => {
    const ops = design();
    for (const [name, z] of [["A", 0], ["B", 0.05]] as const) section(ops, { plane: { origin: [1e6, 0, z], normal: [0, 0, 1] }, save: name });
    expect(list(ops).shown).toBe("B");
    run(ops, "inspect.section.show", { section: "A" });
    expect(list(ops).shown).toBe("A");
  });

  // An edited sketch makes the steps that build on it wait for its later Finish Sketch (replay.ts, replayPass), so they run
  // after steps logged later. A save must not wait with them: a rename or delete after it would find nothing to change.
  it("keep their order and their planes when a sketch below them is opened again", () => {
    const ops = design();
    const { sketch, extrude } = (() => {
      const steps = ops.getState().steps;
      return { sketch: steps.find((s) => s.command === "sketch.create")!.stepId, extrude: steps.find((s) => s.command === "solid.extrude")!.stepId };
    })();
    const base = { face: { step: extrude, role: "top" } };
    const plane = run(ops, "construct.plane.offset", { base, offset: -8, name: "Mid" }).feature;
    section(ops, { plane, save: "A" });
    run(ops, "inspect.section.rename", { section: "A", name: "At the plane" });
    section(ops, { plane: "XZ", at: 15, save: "A" });
    section(ops, { plane: "YZ", at: 20, save: "B" });
    run(ops, "inspect.section.delete", { section: "B" });
    section(ops, { plane: "YZ", at: 30, hatch: false, save: "A" });
    const saved = ops.getState().savedSections, on = state(ops);
    expect(saved).toMatchObject([{ name: "At the plane", planes: [{ origin: [20, 15, 12], normal: [0, 0, 1] }] }, { name: "A", hatch: false, planes: [{ origin: [30, 0, 0], normal: [1, 0, 0] }] }]);
    must(ops.sketch.edit({ sketch }, meta(ops, "open it again")));
    must(ops.sketch.finish({}, meta(ops, "unchanged")));
    for (const o of [ops, reopened(ops)]) {
      expect(o.getState().steps.map((s) => s.status)).not.toContain("failed");
      expect(o.getState().savedSections).toEqual(saved);
    }
    expect(state(ops)).toEqual(on);
    // A new section on the plane cuts where the saved one does.
    expectClose(section(ops, { plane }).section!.origin, saved![0]!.planes[0]!.origin);
  });

  it("stay where they were saved when their component moves and its sketch is opened again; a new one follows the plane", () => {
    const ops = new PilotCadOps(kernel, solver);
    const part = run(ops, "component.create", { name: "Motor" }).feature;
    box(ops, { name: "Housing" });
    const steps = ops.getState().steps, sketch = steps.find((s) => s.command === "sketch.create")!.stepId, extrude = steps.find((s) => s.command === "solid.extrude")!.stepId;
    const plane = run(ops, "construct.plane.midplane", { a: { plane: "XY" }, b: { face: { step: extrude, role: "top" } }, name: "Mid" }).feature;
    section(ops, { plane, save: "A" });
    const saved = ops.getState().savedSections, on = state(ops);
    expectClose(saved![0]!.planes[0]!.origin[2], 10);
    run(ops, "component.activate", { component: "root" });
    must(ops.occurrence.move({ occurrence: "Motor:1", translate: [100, 0, 30], move_grounded: true }, meta(ops, "lift the motor")));
    run(ops, "component.activate", { component: part });
    must(ops.sketch.edit({ sketch }, meta(ops, "open it again")));
    must(ops.sketch.finish({}, meta(ops, "unchanged")));
    expect(state(ops)).toEqual(on);
    for (const o of [ops, reopened(ops)]) {
      expect(o.getState().steps.map((s) => s.status)).not.toContain("failed");
      expect(o.getState().savedSections).toEqual(saved);
      expectClose(section(o, { plane }).section!.origin[2], 40);
    }
  });

  it("fail their own step when a file's record of one is damaged", () => {
    const ops = design();
    const { feature } = run(ops, "inspect.section", { plane: "XY", at: 5, save: "Mid" });
    for (const edit of [
      (x: { planes: Params[] }) => (x.planes[0]!["normal"] = [0, 0, 0]),
      (x: { planes: Params[] }) => (x.planes[0]!["id"] = 0),
      (x: { planes: Params[] }) => x.planes.push({ ...x.planes[0]! }),
      (x: { planes: Params[] }) => (x.planes = Array.from({ length: 9 }, (_, i) => ({ ...x.planes[0]!, id: i + 1 }))),
    ]) {
      const entries = structuredClone(ops.entries()) as unknown as { entry: { decided?: { saved: { planes: Params[] } } } }[];
      edit(entries.at(-1)!.entry.decided!.saved);
      const again = reopened(ops, { entries: entries as never });
      expect(again.getState().steps.find((s) => s.stepId === feature)).toMatchObject({ status: "failed", error: "the step records no saved section that can be shown" });
      expect([list(again).sections, again.getState().bodies.length]).toEqual([[], 1]);
    }
  });
});

describe("inspect.section.measure", () => {
  const measure = (ops: PilotCadOps, params: Params) => must(ops.inspect.sectionMeasure(params as never));

  // Upstream #34014: a 60 × 40 × 25 block with a hole of radius 8 along Z at (30, 20), and a cube of 10 beside it.
  it("measures the regions from the exact faces and shows nothing", () => {
    const ops = new PilotCadOps(kernel, solver);
    run(ops, "solid.box", { length: 60, width: 40, height: 25, corner: [0, 0, 0], name: "Block" });
    run(ops, "solid.cylinder", { base: [30, 20, 0], radius: 8, height: 25, operation: "cut", targets: ["Block"] });
    run(ops, "solid.box", { length: 10, width: 10, height: 10, corner: [100, 0, 0], name: "Cube" });
    section(ops, { plane: "XZ" });
    const before = [state(ops), ops.revision];
    const hole = 64 * Math.PI;
    const block = measure(ops, { plane: "XY", at: 10, bodies: ["Block"] }).bodies[0]!;
    expectClose([block.area_mm2, block.perimeter_mm], [2400 - hole, 200 + 16 * Math.PI]);
    expect([block.region_count, block.regions[0]!.holes]).toEqual([1, 1]);
    expectClose(block.regions[0]!.centroid, [30, 20, 10]);
    expectClose(measure(ops, { plane: { origin: [7, 3, 10], normal: [0, 0, -4] }, bodies: ["Block"] }).area_mm2, 2400 - hole);
    const r = measure(ops, { plane: "XZ", at: 20 });
    expect(r.bodies.map((b) => [b.body, b.region_count])).toEqual([["Block", 2]]);
    for (const x of r.bodies[0]!.regions) expectClose([x.area_mm2, x.perimeter_mm], [550, 94]);
    expectClose(r.bodies[0]!.regions.map((x) => x.centroid[0]!).sort((a, b) => a - b), [11, 49]);
    expect(measure(ops, { plane: "XZ", at: 20, bodies: ["Cube"] })).toMatchObject({ area_mm2: 0, bodies: [{ body: "Cube", region_count: 0, area_mm2: 0 }] });
    expectClose(measure(ops, { plane: "XY", at: 5 }).area_mm2, 2500 - hole);
    // On a flat face, on either side of it, the plane measures that face.
    for (const at of [0, 25, 25 + 5e-7, 25 - 5e-7]) expectClose(measure(ops, { plane: "XY", at, bodies: ["Block"] }).area_mm2, 2400 - hole);
    expectClose(measure(ops, { plane: "XY", at: 25.001, bodies: ["Block"] }).area_mm2, 0);
    for (const wrong of [{}, { plane: "XY", at: 1, offset: 1 }, { plane: "XY", at: [5] }, { plane: "XY", offset: Number.MAX_VALUE }, { plane: { normal: [0, 0, 0] } }, { plane: { origin: [0, 0, 0], normal: [0, 0, 1] }, at: 1 }]) {
      refused(ops.read("inspect.section.measure", wrong), "BadParams");
    }
    expect(refused(ops.read("inspect.section.measure", { plane: "XY", bodies: ["Nobody"] }), "UnresolvedReference").context).toEqual({ pointer: "/bodies", ref: "Nobody", candidates: ["Block", "Cube"] });
    expect([state(ops), ops.revision]).toEqual(before);
  });

  it("names an open body as not measured", () => {
    const ops = design();
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "A line")));
    run(ops, "sketch.line", { points: [[50, 0], [60, 0]] });
    must(ops.sketch.finish({}, meta(ops, "Done")));
    const line = ops.sketches().at(-1)!.curves[0]!.id;
    run(ops, "surface.extrude", { distance: 10, name: "Sheet", curves: [line] });
    const r = measure(ops, { plane: "XY", at: 2 });
    expectClose(r.area_mm2, 1200);
    expect(r).toMatchObject({ bodies: [{ body: "Box" }], unmeasured: [{ body: "Sheet", reason: "open body: its section encloses no area" }] });
  });

  it("names a mesh body as not measured", () => {
    const ops = design();
    const at = (i: number) => [i & 1 ? 10 : 0, i & 2 ? 10 : 0, i & 4 ? 10 : 0];
    const positions = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]].flatMap(([a, b, c, d]) => [a!, b!, c!, a!, c!, d!].flatMap(at));
    const stl = stlBinary([weldMesh(positions, positions.slice(0, positions.length / 3).map((_, i) => i), 0)], "Scan").bytes;
    run(ops, "file.insert_mesh", { path: must(ops.addAsset(stl)).asset, name: "Scan", units: "mm", gap: 0 });
    const r = measure(ops, { plane: "XY", at: 2 });
    expectClose(r.area_mm2, 1200);
    expect(r).toMatchObject({ bodies: [{ body: "Box" }], unmeasured: [{ body: "Scan", reason: "mesh body: it has no exact faces to section" }] });
  });
});
