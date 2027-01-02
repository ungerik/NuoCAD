// sketch.replace: a sketch takes another's contents, the ids later features name go on, and a swap that would leave one of
// them without what it names, or with something else, is refused (docs/plans/2027-01-01-agent-command-interfaces.md).

import { describe, expect, it } from "vitest";
import { DesignOps, type OpResult } from "../src/ops/cadops.js";
import type { SketchCurve, SketchModel } from "../src/sketch/model.js";
import { expectClose, kernel, meta, must, refused, reopened, solver } from "./support.js";

type P = Record<string, any>;
type V2 = [number, number];
const ID = "sketch.replace";
const run = (ops: DesignOps, id: string, params: P = {}): OpResult & P => must(ops.execute(id, params, meta(ops, id))) as OpResult & P;
const read = (ops: DesignOps, id: string, params: P = {}) => must(ops.read(id, params)) as P;
const amend = (ops: DesignOps, step: string, params: P): OpResult & P => must(ops.amend(step, params, meta(ops, "amend"))) as OpResult & P;
const no = (ops: DesignOps, params: P) => refused(ops.execute(ID, params, meta(ops, "no")), "BadParams") as unknown as { what: string; context: P };
const sketchId = (ops: DesignOps, name: string) => (ops as any).folded.steps.find((s: P) => s["command"] === "sketch.create" && s["params"].name === name).stepId as string;
const model = (ops: DesignOps, name: string): SketchModel => (ops as any).state.sketches.get(sketchId(ops, name)).model;
const volume = (ops: DesignOps, name: string): number => (ops as any).replayer.measure((ops as any).state.bodies.get(name).body).volume_mm3;
const ends = (m: SketchModel, c: SketchCurve): V2[] => (c.type === "line" ? [c.start, c.end] : []).map((id) => [...m.points.find((p) => p.id === id)!.pos] as V2);
/** The line between two points, whichever way it is drawn. */
const lineOf = (ops: DesignOps, name: string, a: V2, b: V2): string | undefined => {
  const m = model(ops, name), on = (p: V2, q: V2) => Math.abs(p[0] - q[0]) < 1e-6 && Math.abs(p[1] - q[1]) < 1e-6;
  return m.curves.find((c) => { const [p, q] = ends(m, c); return p && q && ((on(p, a) && on(q, b)) || (on(p, b) && on(q, a))); })?.id;
};
const failing = (ops: DesignOps) => (ops as any).state.steps.filter((s: P) => s["status"] !== "ok").map((s: P) => s["error"]);

function draw(ops: DesignOps, name: string, points: V2[], more: () => void = () => {}) {
  run(ops, "sketch.create", { plane: "XY", name });
  run(ops, "sketch.line", { points, closed: true });
  more();
  run(ops, "sketch.finish");
}
/** A 20 × 10 × 5 plate built from "Plan", and a pin sketched on its side at x = 20. */
function plate(pin = true) {
  const ops = new DesignOps(kernel, solver);
  run(ops, "sketch.create", { plane: "XY", name: "Plan" });
  run(ops, "sketch.rectangle.two_point", { p0: [0, 0], p1: [20, 10] });
  run(ops, "sketch.finish");
  const ext = run(ops, "solid.extrude", { distance: 5, name: "Plate" }).feature!, right = lineOf(ops, "Plan", [20, 0], [20, 10])!;
  if (pin) {
    run(ops, "sketch.create", { plane: { face: { step: ext, role: `side:${right}` } }, name: "Pin" });
    run(ops, "sketch.circle.center", { center: [5, 2.5], radius: 1 });
    run(ops, "sketch.finish");
    run(ops, "solid.extrude", { distance: 4, name: "Pin" });
  }
  return { ops, ext, right };
}
const LONGER: V2[] = [[30, 10], [0, 10], [0, 0], [30, 0]];

describe(ID, () => {
  it("refuses a swap that loses a face a later sketch stands on, and says what could stand for it", () => {
    const { ops, right } = plate();
    draw(ops, "Longer", LONGER);
    const before = ops.entries().length, e = no(ops, { sketch: "Plan", from: "Longer" });
    expect(ops.entries().length).toBe(before);
    expect(e.what).toContain(`Pin would lose face side:${right}`);
    const far = lineOf(ops, "Longer", [30, 0], [30, 10]);
    expect(e.context["unmatched"]).toMatchObject([{ id: right, type: "line", at: [20, 5] }]);
    expect(e.context["unmatched"][0].candidates.find((c: P) => c["from"] === far)).toEqual({ from: far, at: [30, 5], distance_mm: 10 });
    expect(e.context["references"].changed).toContainEqual(expect.objectContaining({ feature: "Pin", change: "lost" }));
    expectClose(volume(ops, "Plate"), 1000);
  });

  it("gives the mapped curve the id, and with it its neighbours theirs", () => {
    const { ops, right } = plate(), ids = model(ops, "Plan").curves.map((c) => c.id).sort(), pin = volume(ops, "Plate");
    draw(ops, "Longer", LONGER);
    const before = ops.entries().length, r = run(ops, ID, { sketch: "Plan", from: "Longer", map: [{ id: right, from: lineOf(ops, "Longer", [30, 0], [30, 10])! }] });
    expect(model(ops, "Plan").curves.map((c) => c.id).sort()).toEqual(ids);
    expect(r["removed"]).toEqual([]);
    expect(lineOf(ops, "Plan", [30, 0], [30, 10])).toBe(right);
    expect(r["references"]).toMatchObject({ changed: expect.arrayContaining([expect.objectContaining({ feature: "Pin", change: "moved", moved_mm: 10 })]) });
    expect(failing(ops)).toEqual([]);
    expectClose(volume(ops, "Plate") - pin, 500, 1e-6);
    // The source stays, and one undo takes it all back.
    expect(model(ops, "Longer").curves).toHaveLength(4);
    expect(ops.entries().length).toBeGreaterThan(before);
    must(ops.undo(meta(ops, "undo")));
    expectClose(volume(ops, "Plate"), pin);
    must(ops.redo(meta(ops, "redo")));
    const again = reopened(ops);
    expect(model(again, "Plan")).toEqual(model(ops, "Plan"));
    expectClose(volume(again, "Plate"), volume(ops, "Plate"));
  });

  it("turns a line drawn the other way, so that its start stays its start", () => {
    const { ops } = plate(false), m = model(ops, "Plan"), was = m.curves.map((c) => [c.id, ends(m, c)]);
    draw(ops, "Same", [[0, 0], [0, 10], [20, 10], [20, 0]]);
    run(ops, ID, { sketch: "Plan", from: "Same" });
    const now = model(ops, "Plan");
    expect(Object.fromEntries(now.curves.map((c) => [c.id, ends(now, c)]))).toEqual(Object.fromEntries(was));
  });

  it("tells a reference that names something else now, though everything builds", () => {
    const { ops, right } = plate();
    // The same ids in another order: the line that goes by the pin's is the one at x = 0.
    const order = model(ops, "Plan").curves.map((c) => c.id), at = order.indexOf(right);
    const corners: V2[] = [[0, 0], [20, 0], [20, 10], [0, 10]], sides = corners.map((c, i) => [c, corners[(i + 1) % 4]!] as const);
    const left = sides.findIndex(([a, b]) => a[0] === 0 && b[0] === 0), turned = corners.map((_, i) => corners[(i + left - at + 8) % 4]!);
    draw(ops, "Turned", turned);
    expect(lineOf(ops, "Turned", [0, 0], [0, 10])).toBe(right);
    const e = no(ops, { sketch: "Plan", from: "Turned", match: "id" });
    expect(e.what).toContain(`Pin would get something else for face side:${right}`);
    expect(e.context["impact"].features.breaking).toEqual([]);
    expect(e.context["references"].changed[0]).toMatchObject({ feature: "Pin", change: "rebound", instead: expect.stringMatching(/^side:/), moved_mm: 20 });
    // By place nothing moves; asked to keep it, it lands and says so.
    expect(read(ops, "edit.try", { id: ID, params: { sketch: "Plan", from: "Turned" } })).toMatchObject({ result: { references: { changed: [] } } });
    const kept = run(ops, ID, { sketch: "Plan", from: "Turned", match: "id", breaking: "keep" });
    expect(kept["references"].changed[0]).toMatchObject({ change: "rebound" });
    expect((ops as any).folded.steps.at(-2).params.breaking ?? (ops as any).folded.steps.at(-1).params.breaking).toBeUndefined();
  });

  it("tells it also where the other thing stands a little beside the old place", () => {
    const { ops, right } = plate();
    const order = model(ops, "Plan").curves.map((c) => c.id), at = order.indexOf(right);
    const corners: V2[] = [[0.02, 0], [20.02, 0], [20.02, 10], [0.02, 10]], left = 3;
    draw(ops, "Turned", corners.map((_, i) => corners[(i + left - at + 8) % 4]!));
    expect(lineOf(ops, "Turned", [0.02, 0], [0.02, 10])).toBe(right);
    const e = no(ops, { sketch: "Plan", from: "Turned", match: "id" });
    expect(e.what).toContain(`Pin would get something else for face side:${right}`);
    expect(e.context["references"].changed[0]).toMatchObject({ feature: "Pin", change: "rebound", instead: expect.stringMatching(/^side:/) });
  });

  it("what the call maps is no rebinding", () => {
    const { ops, right } = plate();
    draw(ops, "Same", [[0, 0], [20, 0], [20, 10], [0, 10]]);
    const r = run(ops, ID, { sketch: "Plan", from: "Same", map: [{ id: right, from: lineOf(ops, "Same", [0, 0], [0, 10])! }] });
    expect(r["references"].changed.filter((c: P) => c["feature"] === "Pin")).toMatchObject([{ change: "moved", moved_mm: 20 }]);
  });

  it("notices a fillet's edge and a picked region", () => {
    const { ops, ext, right } = plate(false), top = lineOf(ops, "Plan", [0, 10], [20, 10])!;
    run(ops, "solid.fillet", { edges: [{ step: ext, role: [`side:${right}`, `side:${top}`].sort().join("|") }], radius: 1 });
    draw(ops, "Shorter", [[0, 0], [12, 0], [12, 7], [0, 7]]);
    const e = no(ops, { sketch: "Plan", from: "Shorter" });
    expect(e.what).toMatch(/would lose edge/);
    expect(e.context["unmatched"].map((u: P) => u["id"]).sort()).toEqual([right, top].sort());
    const map = [{ id: right, from: lineOf(ops, "Shorter", [12, 0], [12, 7]) }, { id: top, from: lineOf(ops, "Shorter", [0, 7], [12, 7]) }];
    run(ops, ID, { sketch: "Plan", from: "Shorter", map });
    expectClose(volume(ops, "Plate"), (12 * 7 - (1 - Math.PI / 4)) * 5, 1e-6);
  });

  it("keeps a dimension on the expression it follows, and takes other values", () => {
    const { ops } = plate(false);
    run(ops, "parameters.add", { name: "width", expression: "24 mm" });
    let across = "", up = "", lean = "";
    draw(ops, "Driven", [[0, 0], [20, 0], [20, 10], [0, 10]], () => {
      const m = model(ops, "Driven");
      void m;
      const l = (a: V2, b: V2) => lineOf(ops, "Driven", a, b)!;
      run(ops, "sketch.constraint.fix", { entities: [`${l([0, 0], [20, 0])}.start`] });
      const bottom = l([0, 0], [20, 0]), side = l([20, 0], [20, 10]);
      run(ops, "sketch.constraint.horizontal_vertical", { line: bottom });
      across = run(ops, "sketch.dimension", { entities: [bottom], value: "width" }).created!.dimensions[0]!;
      up = run(ops, "sketch.dimension", { entities: [side], value: 10 }).created!.dimensions[0]!;
      lean = run(ops, "sketch.dimension", { entities: [bottom, side], value: 90 }).created!.dimensions[0]!;
    });
    const r = run(ops, ID, { sketch: "Plan", from: "Driven", values: [{ dimension: up, length: "width / 4" }, { dimension: lean, angle: 80 }] });
    const of = (from: string) => r["dimensions"].find((d: P) => d["from"] === from);
    expect(of(across)).toMatchObject({ value: expect.closeTo(24, 6), unit: "mm", driven: false });
    expect(of(up).value).toBeCloseTo(6, 6);
    expect(of(lean)).toMatchObject({ value: expect.closeTo(80, 6), unit: "deg" });
    run(ops, "parameters.change", { name: "width", expression: "32 mm" });
    const now = Object.fromEntries(model(ops, "Plan").constraints.flatMap((k) => ("value" in k.kind ? [[k.id, k.kind.value as number]] : [])));
    expectClose(now[of(across).dimension]!, 32);
    expectClose(now[of(up).dimension]!, 8);
    expect(model(reopened(ops), "Plan")).toEqual(model(ops, "Plan"));
  });

  it("carries patterns, offsets and groups along, and cuts what followed the design", () => {
    const { ops, ext } = plate(false), before = model(ops, "Plan").counters;
    void before;
    run(ops, "sketch.create", { plane: "XY", name: "Rich" });
    run(ops, "sketch.rectangle.two_point", { p0: [0, 0], p1: [40, 30] });
    const hole = run(ops, "sketch.circle.center", { center: [5, 5], radius: 2 }).created!.curves[0]!;
    const pat = run(ops, "sketch.pattern.rectangular", { entities: [hole], count: 3, spacing: 10 });
    run(ops, "sketch.offset", { curves: [lineOf(ops, "Rich", [0, 0], [40, 0])!], distance: -3, chain: false });
    run(ops, "sketch.project", { refs: [{ edge: { step: ext, role: read(ops, "sketch.inspect", { sketch: "Plan" })["curves"].map((c: P) => `side:${c["id"]}|top`)[0] } }] });
    run(ops, "sketch.finish");
    void pat;
    const source = model(ops, "Rich"), r = run(ops, ID, { sketch: "Plan", from: "Rich", breaking: "keep" }), now = model(ops, "Plan");
    expect(now.curves).toHaveLength(source.curves.length);
    expect(now.patterns).toHaveLength(1);
    expect(now.offsets).toHaveLength(source.offsets!.length);
    expect(now.links ?? []).toEqual([]);
    expect(r["unlinked"]).toHaveLength(1);
    const ids = new Set([...now.curves, ...now.points, ...now.constraints].map((x) => x.id));
    expect(now.patterns![0]!.instances.flatMap((i) => [...i.curves, ...i.constraints]).every((id) => ids.has(id))).toBe(true);
    expect(now.offsets!.flatMap((o) => [...o.outputs, ...o.sources.map((s) => s.curve)]).every((id) => ids.has(id))).toBe(true);
    expect(model(reopened(ops), "Plan")).toEqual(now);
  });

  it("copies the source again with an amend, under the same ids", () => {
    const { ops, right } = plate();
    let width = "";
    draw(ops, "Longer", LONGER, () => {
      run(ops, "sketch.circle.center", { center: [15, 5], radius: 2 });
      width = run(ops, "sketch.dimension", { entities: [lineOf(ops, "Longer", [0, 0], [30, 0])!], value: 30 }).created!.dimensions[0]!;
    });
    const r = run(ops, ID, { sketch: "Plan", from: "Longer", map: [{ id: right, from: lineOf(ops, "Longer", [30, 0], [30, 10])! }] });
    const step = r.feature!, ids = model(ops, "Plan").curves.map((c) => c.id), hole = model(ops, "Plan").curves.find((c) => c.type === "circle")!.id;
    // The source changes: the copy does not follow it, until the step is amended.
    run(ops, "sketch.edit", { sketch: sketchId(ops, "Longer") });
    run(ops, "sketch.circle.center", { center: [8, 5], radius: 1 });
    run(ops, "sketch.finish");
    expect(model(ops, "Plan").curves).toHaveLength(5);
    const a = amend(ops, step, {});
    expect(a["references"].checked).toBeGreaterThan(0);
    expect(model(ops, "Plan").curves.map((c) => c.id).slice(0, 5)).toEqual(ids);
    expect(model(ops, "Plan").curves).toHaveLength(6);
    expect(model(ops, "Plan").curves.find((c) => c.type === "circle" && c.r === 2)!.id).toBe(hole);
    amend(ops, step, { values: [{ dimension: width, length: 26 }] });
    const dim = model(ops, "Plan").constraints.find((k) => k.id === a["dimensions"][0].dimension)!;
    expectClose((dim.kind as { value: number }).value, 26);
    // Another source, which has none of it: the pin's face is lost, and the design stays.
    draw(ops, "Round", [[100, 100], [110, 100], [110, 120]]);
    const was = ops.entries().length, e = refused(ops.amend(step, { from: "Round" }, meta(ops, "other")), "BadParams");
    expect(e.what).toContain("/params/breaking");
    expect(ops.entries().length).toBe(was);
    amend(ops, step, { from: "Round", breaking: "keep" });
    expect(model(ops, "Plan").curves).toHaveLength(3);
    expect((ops as any).folded.steps.find((s: P) => s["stepId"] === step).params).toMatchObject({ from: sketchId(ops, "Round") });
    expect(model(reopened(ops), "Plan")).toEqual(model(ops, "Plan"));
  });

  it("works in the sketch being edited, and looks at what is built on it there too", () => {
    const { ops, right } = plate();
    draw(ops, "Longer", LONGER);
    run(ops, "sketch.edit", { sketch: sketchId(ops, "Plan") });
    expect(no(ops, { from: "Longer" }).what).toContain(`side:${right}`);
    run(ops, ID, { from: "Longer", map: [{ id: right, from: lineOf(ops, "Longer", [30, 0], [30, 10])! }] });
    expect((ops as any).state.openSketch).toBe(sketchId(ops, "Plan"));
    run(ops, "sketch.finish");
    expect(failing(ops)).toEqual([]);
  });

  it("says which features it could not compare, and outlives its source", () => {
    const { ops, right } = plate();
    run(ops, "timeline.suppress", { feature: "Pin", suppressed: true });
    draw(ops, "Longer", LONGER);
    const r = run(ops, ID, { sketch: "Plan", from: "Longer" });
    expect(r["references"].unchecked).toContainEqual(expect.objectContaining({ names: [right], why: "suppressed" }));
    const was = structuredClone(model(ops, "Plan"));
    run(ops, "timeline.delete", { features: ["Longer"] });
    expect(model(ops, "Plan")).toEqual(was);
    expect(refused(ops.amend(r.feature!, {}, meta(ops, "no source")), "BadParams").what).toMatch(/a sketch of the design/);
  });

  it("names a parameter that reads a dimension that goes", () => {
    const { ops } = plate(false);
    run(ops, "sketch.edit", { sketch: sketchId(ops, "Plan") });
    const k = run(ops, "sketch.dimension", { entities: [lineOf(ops, "Plan", [0, 0], [20, 0])!], value: 20, driven: true }).created!.dimensions[0]!;
    run(ops, "sketch.finish");
    run(ops, "parameters.name_driven", { sketch: sketchId(ops, "Plan"), constraint: k, name: "long" });
    draw(ops, "Bare", [[0, 0], [20, 0], [20, 10], [0, 10]]);
    expect(no(ops, { sketch: "Plan", from: "Bare" }).what).toContain(`long would lose dimension ${k}`);
  });

  it("refuses what it cannot copy or match", () => {
    const { ops, right } = plate();
    draw(ops, "Longer", LONGER);
    run(ops, "sketch.create", { plane: "XY", name: "Empty" });
    run(ops, "sketch.finish");
    const far = lineOf(ops, "Longer", [30, 0], [30, 10])!, at = { sketch: "Plan", from: "Longer" };
    expect(no(ops, { ...at, from: "Plan" }).what).toMatch(/another sketch/);
    expect(no(ops, { ...at, from: "Nothing" }).what).toMatch(/\/from must be a sketch of the design.*Longer/);
    expect(no(ops, { ...at, from: "Empty" }).what).toMatch(/Empty is empty/);
    expect(no(ops, { ...at, map: [{ id: "l99", from: far }] }).what).toMatch(/`l99` is no curve/);
    expect(no(ops, { ...at, map: [{ id: right, from: "l99" }] }).what).toMatch(/`l99` is no curve, point or constraint of Longer/);
    expect(no(ops, { ...at, map: [{ id: right, from: `${far}.start` }] }).what).toMatch(/is a curve and/);
    expect(no(ops, { ...at, map: [{ id: right, from: far }, { id: right, from: lineOf(ops, "Longer", [0, 0], [0, 10])! }] }).what).toMatch(/given twice/);
    expect(no(ops, { ...at, values: [{ dimension: "k99", length: 3 }] }).what).toMatch(/`k99` is no dimension of Longer/);
    expect(no(ops, { ...at, values: [{ dimension: "k1", length: 3, angle: 3 }] }).what).toMatch(/\/values\/0/);
    refused(ops.execute(ID, { ...at, map: [{ id: right, from: far }] }, { ...meta(ops, "stale"), expected_revision: 1 }), "Conflict");
  });
});
