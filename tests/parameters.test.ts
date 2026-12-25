// The design's parameters (step P1 of docs/plans/2026-11-18-extensions-mesh-assemblies.md; upstream
// crates/engine/src/cmd/parameters.rs and crates/doc/src/params.rs at b01cd9515700fedc2f2bc2051b472dc93859d65e):
// parameters.* called through PilotCadOps as an agent calls them, and expressions in the values of the tools that take
// them. Values are mm and degrees (porting guide §5).

import fs from "node:fs";
import path from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";
import { parseLog, serializeLog } from "../src/log/file.js";
import { loadableCommands, loadedParamsError, PilotCadOps, type OpResult } from "../src/ops/cadops.js";
import type { Result } from "../src/ops/errors.js";
import { cycleNames, EMPTY_TABLE, importOrder, MAX_IMPORT_BYTES, type ParamTable } from "../src/ops/parameters.js";
import { withExpressionsJson } from "../src/ops/exprFields.js";
import { box, expectClose, kernel, meta, must, refused, reopened, solver } from "./support.js";
import { PLATE, registerFixture } from "./extension-fixture.js";

registerFixture();

const call = (ops: PilotCadOps, id: string, params: Record<string, unknown>, intent = id): Result<OpResult> => ops.execute(id, params, meta(ops, intent));
const volume = (ops: PilotCadOps, body = "Box") => ops.getState().bodies.find((b) => b.name === body)!.measures.volume_mm3!;
const extrudeOf = (ops: PilotCadOps) => ops.foldedSteps().find((s) => s.command === "solid.extrude")!;
const reason = (r: Result<OpResult>) => refused(r, "BadParams").what;

describe("parameters.add and expressions in a step's values", () => {
  // Value: protects=the heart of P1: a step's value reads a parameter, the log keeps the text, and a change of the
  // parameter (appended at the end) re-evaluates the step before it; fails_when=the step freezes the number it landed with,
  // or the log stores the number; why_new=new commands; seam=replay.ts folds the parameter steps first.
  it("an extrude reads a parameter and follows its change", () => {
    const ops = new PilotCadOps(kernel, solver);
    const added = must(call(ops, "parameters.add", { name: "h", expression: "20 mm" }));
    expect(added).toMatchObject({ name: "h", unit: "mm", value: 20, display_value: 20 });
    box(ops, { distance: "h" as unknown as number });
    expect(extrudeOf(ops).params["distance"]).toBe("h");
    expectClose(volume(ops), 40 * 30 * 20);
    const changed = must(call(ops, "parameters.change", { name: "h", expression: "h_new = 2 * 5" }));
    expect(changed).toMatchObject({ name: "h_new", expression: "2 * 5", value: 10, renamed: { from: "h", to: "h_new", references_updated: 1 } });
    expect(extrudeOf(ops).params["distance"]).toBe("h_new");
    expectClose(volume(ops), 40 * 30 * 10);
    // One undo takes the change, its rename and the extrude's rewritten value back together.
    must(ops.undo(meta(ops, "undo the change")));
    expect(extrudeOf(ops).params["distance"]).toBe("h");
    expectClose(volume(ops), 40 * 30 * 20);
  });

  it("a definition typed as a value makes the parameter in the same undo step", () => {
    const ops = new PilotCadOps(kernel, solver);
    const start = ops.getState().revision;
    const { extrude } = box(ops, { distance: "depth = 15" as unknown as number });
    expect(extrude.defined).toEqual(["depth"]);
    expect(extrudeOf(ops).params["distance"]).toBe("depth");
    expectClose(volume(ops), 40 * 30 * 15);
    const list = must(ops.read("parameters.list")) as { parameters: { name: string; unit: string; value: number }[] };
    expect(list.parameters).toEqual([expect.objectContaining({ name: "depth", unit: "mm", value: 15 })]);
    must(ops.undo(meta(ops, "undo the extrude")));
    expect((must(ops.read("parameters.list")) as { parameters: unknown[] }).parameters).toEqual([]);
    expect(ops.getState().revision).toBeGreaterThan(start);
  });

  it("refuses an expression that does not evaluate, naming the value", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(ops, "the outline")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    expect(reason(ops.solid.extrude({ distance: "nope * 2" as unknown as number }, meta(ops, "extrude")))).toContain("/distance");
    expect(reason(ops.solid.extrude({ distance: "30 deg" as unknown as number }, meta(ops, "extrude")))).toContain("/distance");
  });

  it("a delete is refused while a step reads the parameter", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(call(ops, "parameters.add", { name: "h", value: 20 }));
    box(ops, { distance: "h" as unknown as number });
    expect(reason(call(ops, "parameters.delete", { name: "h" }))).toContain("is used by");
    must(call(ops, "parameters.add", { name: "spare", value: 3 }));
    expect(must(call(ops, "parameters.delete", { name: "spare" })).deleted).toBe("spare");
  });

  it("an amend takes an expression, and a parameter step is never amended", () => {
    const ops = new PilotCadOps(kernel, solver);
    const added = must(call(ops, "parameters.add", { name: "h", value: 12 }));
    const { extrude } = box(ops);
    must(ops.amend(extrude.feature, { distance: "h + 3" }, meta(ops, "deeper")));
    expect(extrudeOf(ops).params["distance"]).toBe("h + 3");
    expectClose(volume(ops), 40 * 30 * 15);
    expect(refused(ops.amend(added.feature, { value: 3 }, meta(ops, "amend")), "Disabled").what).toContain("parameters");
  });

  it("a change that takes a value out of range fails the step, and setting it back builds it again", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(call(ops, "parameters.add", { name: "h", value: 20 }));
    const { extrude } = box(ops, { distance: "h" as unknown as number });
    const r = must(call(ops, "parameters.change", { changes: { h: "0" } }));
    expect(r.errors).toEqual([expect.objectContaining({ feature: extrude.feature })]);
    expect(ops.getState().steps.find((s) => s.stepId === extrude.feature)?.status).toBe("failed");
    must(call(ops, "parameters.change", { changes: { h: 25 } }));
    expectClose(volume(ops), 40 * 30 * 25);
  });

  it("saves and opens a design whose values are expressions", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(call(ops, "parameters.add", { name: "h", value: 20 }));
    box(ops, { distance: "h / 2" as unknown as number });
    const text = serializeLog(ops.entries(), "2026-12-20T00:00:00.000Z");
    const parsed = parseLog(text, loadableCommands(), loadedParamsError);
    expect(parsed.ok).toBe(true);
  });

  it("previews other values without writing them", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(call(ops, "parameters.add", { name: "h", value: 20 }));
    box(ops, { distance: "h" as unknown as number });
    const rev = ops.getState().revision;
    const p = must(ops.parameters.preview({ h: 5 }));
    expect(p.bodies.length).toBe(1);
    expect(ops.getState().revision).toBe(rev);
    expectClose(volume(ops), 40 * 30 * 20);
  });

  // Value: protects=decision 49's other hand-written fields through PilotCadOps as an agent calls them: a fillet's radius, a
  // surface extrude's distance and a thicken's thickness record their texts and follow a parameter change; fails_when=one
  // tool loses its expressed() wrapper or its HAND_FIELDS row (the text is refused, or replay never evaluates it);
  // why_new=only the UI's call building covered these fields (parameters-ui.test.ts); seam=none; no_claim=solid.hole (oracle
  // case 86 changes a bore's diameter), the fillet's edge choice.
  it("a fillet's radius, a surface extrude's distance and a thicken's thickness read parameters", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(call(ops, "parameters.add", { name: "r", value: 3 }));
    const { extrude } = box(ops);
    const f = must(ops.solid.fillet({ edges: [{ step: extrude.feature, role: "side:l1|side:l2" }], radius: "r" }, meta(ops, "round a vertical corner")));
    expect(ops.foldedSteps().find((s) => s.stepId === f.feature)!.params["radius"]).toBe("r");
    // A vertical corner of the 20 mm high box rounded by r takes r²(1 − π/4)·20 away.
    const rounded = (r: number) => 40 * 30 * 20 - r * r * (1 - Math.PI / 4) * 20;
    expectClose(volume(ops), rounded(3), 1e-6);
    must(call(ops, "parameters.change", { name: "r", expression: "5" }));
    expectClose(volume(ops), rounded(5), 1e-6);

    must(call(ops, "parameters.add", { name: "d", value: 5 }));
    must(call(ops, "parameters.add", { name: "t", value: 1 }));
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "the wall's sketch")));
    must(ops.sketch.line({ points: [[100, 0], [110, 0]] }, meta(ops, "a 10 mm line")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const sheet = must(ops.surface.extrude({ curves: ["l1"], distance: "d" as unknown as number, name: "Sheet" }, meta(ops, "a wall d high")));
    const slab = must(ops.surface.thicken({ bodies: ["Sheet"], thickness: "t" as unknown as number, name: "Slab" }, meta(ops, "a slab t thick")));
    const params = (id: string) => ops.foldedSteps().find((s) => s.stepId === id)!.params;
    expect([params(sheet.feature)["distance"], params(slab.feature)["thickness"]]).toEqual(["d", "t"]);
    const area = () => must(ops.inspect.measure({ body: "Sheet" })).bodies[0]!.measures.area_mm2;
    expectClose(area(), 10 * 5, 1e-9);
    expectClose(volume(ops, "Slab"), 10 * 5 * 1, 1e-6);
    must(call(ops, "parameters.change", { changes: { d: 8, t: 2 } }));
    expectClose(area(), 10 * 8, 1e-9);
    expectClose(volume(ops, "Slab"), 10 * 8 * 2, 1e-6);
  });

  // Value: protects=an amend of another key of a step whose value is an expression: the call's checks read the step's
  // values as numbers (mutate's evaluated view), and the log keeps the text, which still follows a change;
  // fails_when=the amend is refused because the merged params hold `h` where a number is checked, or the amend writes the
  // number over the text; why_new=every amend tested sent the expression field itself; seam=none; no_claim=amends of
  // sketch edits (their decisions are re-run).
  it("an amend of another key keeps a value's expression, which still follows a change", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(call(ops, "parameters.add", { name: "h", value: 20 }));
    const { extrude } = box(ops, { distance: "h" as unknown as number });
    must(ops.amend(extrude.feature, { extent: "symmetric" }, meta(ops, "both ways")));
    expect(extrudeOf(ops).params).toMatchObject({ distance: "h", extent: "symmetric" });
    const bbox = () => ops.getState().bodies.find((b) => b.name === "Box")!.measures.bbox;
    expectClose([bbox().min[2], bbox().max[2]], [-10, 10], 1e-9);
    must(call(ops, "parameters.change", { name: "h", expression: "30" }));
    expectClose(volume(ops), 40 * 30 * 30);
    expectClose([bbox().min[2], bbox().max[2]], [-15, 15], 1e-9);
  });

  // Value: protects=a call refuses an expression longer than a saved design may hold (4096 bytes), in a hand-written field
  // and in an extension step, so every design that lands opens again (loadedParamsError refuses the same text);
  // fails_when=the call's length check goes and a design lands that its own file refuses to open, or the limit drifts from
  // the loader's; why_new=no test reached MAX_EXPRESSION_BYTES; seam=none (loadedParamsError is the loader's own export);
  // no_claim=a parameter's own expression (parameters.ts checks it, with upstream's words).
  it("refuses an expression longer than a saved design may hold, as opening the file would", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(call(ops, "parameters.add", { name: "h", value: 20 }));
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(ops, "the outline")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const tooLong = `h${" + 0".repeat(1024)}`; // 4097 bytes, comes to 20
    const fits = `h${" + 0".repeat(1023)}`; // 4093 bytes
    const rev = ops.getState().revision;
    expect(reason(ops.solid.extrude({ distance: tooLong, name: "Box" }, meta(ops, "too long")))).toContain("/distance");
    expect(reason(ops.execute(PLATE, { width: tooLong, depth: 20, thickness: 2 }, meta(ops, "too long a plate")))).toContain("/width");
    expect(ops.getState().revision).toBe(rev);
    expect(loadedParamsError("solid.extrude", { distance: tooLong })).toContain("4096");
    expect(loadedParamsError(PLATE, { width: tooLong, depth: 20, thickness: 2 })).toContain("4096");
    must(ops.solid.extrude({ distance: fits, name: "Box" }, meta(ops, "just short enough")));
    expect(loadedParamsError("solid.extrude", extrudeOf(ops).params)).toBeNull();
    expectClose(volume(ops), 40 * 30 * 20);
  });
});

describe("the parameter table", () => {
  const list = (ops: PilotCadOps, params: Record<string, unknown> = {}) => must(ops.read("parameters.list", params)) as { parameters: Record<string, unknown>[]; user_groups?: Record<string, unknown>[]; count: number; cycles: string[] };

  it("keeps lengths in mm and angles in degrees, other units only inside an expression", () => {
    const ops = new PilotCadOps(kernel, solver);
    expect(must(call(ops, "parameters.add", { name: "w", expression: "1 in" }))).toMatchObject({ unit: "mm", value: 25.4 });
    expect(must(call(ops, "parameters.add", { name: "a", expression: "0.5 rad" }))).toMatchObject({ unit: "deg" });
    expect(reason(call(ops, "parameters.add", { name: "c", expression: "2", unit: "cm" }))).toContain("lengths are kept in mm");
    expect(reason(call(ops, "parameters.add", { name: "mm", expression: "2" }))).toContain("unit");
    expect(must(ops.read("expr.evaluate", { expression: "a * 2" }))).toMatchObject({ ok: true, kind: "angle", references: ["a"] });
    expect(must(ops.read("expr.evaluate", { expression: "90 deg" }))).toMatchObject({ ok: true, value: 90, kind: "angle" });
    expect(must(ops.read("expr.evaluate", { expression: "w / 2", unit: "in" }))).toMatchObject({ ok: true, value: 12.7, display_value: 0.5 });
    expect(must(ops.read("expr.evaluate", { expression: "x = w + 1" }))).toMatchObject({ ok: true, value: 26.4, defines: "x" });
    expect(must(ops.read("expr.evaluate", { expression: "nope" }))).toMatchObject({ ok: false });
  });

  it("refuses a cycle, and a change nothing changes appends nothing", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(call(ops, "parameters.add", { name: "a", value: 2 }));
    must(call(ops, "parameters.add", { name: "b", expression: "a * 2" }));
    expect(reason(call(ops, "parameters.change", { name: "a", expression: "b + 1" }))).toContain("a");
    const rev = ops.getState().revision;
    const same = must(call(ops, "parameters.favorite", { name: "a", favorite: false }));
    expect(same.feature).toBe("");
    expect(ops.getState().revision).toBe(rev);
    expect(list(ops).cycles).toEqual([]);
  });

  it("groups, namespaces, favourites, order and comments", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(call(ops, "parameters.add", { name: "a", value: 1 }));
    must(call(ops, "parameters.add", { name: "b", value: 2, favorite: true }));
    expect(must(call(ops, "parameters.move", { name: "b", before: "a" })).order).toEqual(["b", "a"]);
    const g = must(call(ops, "parameters.group.create", { name: "motor", namespace: true }));
    expect(g.group).toEqual({ id: 1, name: "motor", namespace: true });
    must(call(ops, "parameters.add", { name: "motor.kv", value: 900 }));
    expect(list(ops, { include_user_groups: true }).parameters.find((r) => r["name"] === "motor.kv")).toMatchObject({ user_group: 1 });
    expect(reason(call(ops, "parameters.group.create", { name: "x", id: 7 }))).toContain("`id`");
    // A namespace renamed renames its members, and the values that read them.
    must(call(ops, "parameters.add", { name: "speed", expression: "motor.kv * 2" }));
    must(call(ops, "parameters.group.rename", { group: 1, name: "drive" }));
    expect(list(ops).parameters.find((r) => r["name"] === "speed")).toMatchObject({ expression: "drive.kv * 2", value: 1800 });
    expect(reason(call(ops, "parameters.group.delete", { group: 1 }))).toContain("first");
    must(call(ops, "parameters.comment", { name: "a", comment: "the first" }));
    expect(list(ops, { favorites: true }).parameters.map((r) => r["name"])).toEqual(["b"]);
    expect(list(ops).parameters.find((r) => r["name"] === "a")).toMatchObject({ comment: "the first" });
  });

  it("text parameters, built from numbers", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(call(ops, "parameters.add", { name: "k", value: 12 }));
    const t = must(call(ops, "parameters.add", { name: "label", unit: "text", expression: "'STRIP-' + number(k, 0)" }));
    expect(t).toMatchObject({ unit: "text", text: "STRIP-12", value: null });
    must(call(ops, "parameters.change", { name: "k", expression: "13" }));
    expect(list(ops).parameters.find((r) => r["name"] === "label")).toMatchObject({ text: "STRIP-13" });
    expect(must(ops.read("expr.evaluate", { expression: "'A' + number(k, 1)", unit: "text" }))).toMatchObject({ ok: true, text: "A13.0" });
  });

  it("exports CSV and JSON that an import reads back", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(call(ops, "parameters.add", { name: "w", expression: "40 mm", comment: "width, overall" }));
    must(call(ops, "parameters.add", { name: "h", expression: "w / 2" }));
    for (const format of ["csv", "json"]) {
      const out = must(ops.read("parameters.export", { format })) as { text: string };
      const other = new PilotCadOps(kernel, solver);
      const r = must(call(other, "parameters.import", { text: out.text }));
      expect(r.imported).toEqual(["w", "h"]);
      expect(list(other).parameters.map((x) => [x["name"], x["value"], x["comment"]])).toEqual([["w", 40, "width, overall"], ["h", 20, ""]]);
    }
    expect(refused(ops.read("parameters.export", { path: "/tmp/p.csv" }), "BadParams").what).toContain("path");
    expect(reason(call(ops, "parameters.import", { path: "/tmp/p.csv" }))).toContain("path");
  });

  it("names a driven dimension, which follows the sketch and is read-only", () => {
    const ops = new PilotCadOps(kernel, solver);
    const sk = must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(ops, "outline")));
    const driving = must(ops.execute("sketch.dimension", { entities: ["l1"], value: 40 } as never, meta(ops, "width")));
    const ref = must(ops.execute("sketch.dimension", { entities: ["l3"], driven: true } as never, meta(ops, "a reference")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    expect(reason(call(ops, "parameters.name_driven", { sketch: sk.feature, constraint: driving.created!.dimensions[0], name: "x" }))).toContain("not a driven dimension");
    must(call(ops, "parameters.name_driven", { sketch: sk.feature, constraint: ref.created!.dimensions[0], name: "top" }));
    expect(list(ops).parameters).toEqual([expect.objectContaining({ name: "top", value: 40, source: "driven", read_only: true })]);
    must(ops.amend(driving.feature, { value: 55 }, meta(ops, "wider")));
    expect(list(ops).parameters[0]).toMatchObject({ value: 55 });
    expect(reason(call(ops, "parameters.change", { name: "top", expression: "3" }))).toContain("read-only");
  });

  it("a sketch dimension reads a parameter, and its change moves the sketch", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(call(ops, "parameters.add", { name: "w", value: 40 }));
    must(call(ops, "parameters.add", { name: "turn", expression: "30 deg" }));
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(ops, "outline")));
    must(ops.execute("sketch.dimension", { entities: ["l1"], value: "w" } as never, meta(ops, "width")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 10, name: "Box" }, meta(ops, "box")));
    expectClose(volume(ops), 40 * 30 * 10);
    must(call(ops, "parameters.change", { name: "w", expression: "60" }));
    expectClose(volume(ops), 60 * 30 * 10, 1e-4);
    // An angle field takes an angle; a definition there makes a parameter in degrees.
    const sk2 = must(ops.sketch.create({ plane: "XY" }, meta(ops, "another")));
    void sk2;
    must(ops.sketch.rectangleTwoPoint({ p0: [100, 0], p1: [120, 20] }, meta(ops, "outline")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const tapered = must(ops.solid.extrude({ distance: 10, taper: "lean = 5" as unknown as number, name: "Lean" }, meta(ops, "tapered")));
    expect(tapered.defined).toEqual(["lean"]);
    expect(list(ops).parameters.find((r) => r["name"] === "lean")).toMatchObject({ unit: "deg", value: 5 });
  });

  // Value: protects=an angle dimension reads an angle parameter in degrees, and replay sets the dimension's recorded
  // constraint (kept in radians) from what the expression comes to now; fails_when=replay's dimensionValued writes the
  // degrees as radians, or uses the number the step landed with; why_new=only length dimensions read a parameter in a test
  // (the `turn` above is never read); seam=none; no_claim=which of the two supplementary angles the solver lands on.
  it("an angle dimension reads an angle parameter, and follows its change", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(call(ops, "parameters.add", { name: "turn", expression: "30 deg" }));
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    must(ops.sketch.line({ points: [[20, 0], [0, 0], [10, 10]], infer: false }, meta(ops, "two sides meeting at the origin")));
    const dim = must(ops.sketch.dimension({ entities: ["l1", "l2"], type: "angle", value: "turn" }, meta(ops, "the angle between them")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    expect(ops.foldedSteps().find((s) => s.stepId === dim.feature)!.params["value"]).toBe("turn");
    const between = () => {
      const v = ops.sketches().at(-1)!;
      const dir = (id: string) => {
        const c = v.curves.find((x) => x.id === id) as unknown as { start: string; end: string };
        const [s, e] = [v.points.find((p) => p.id === c.start)!.pos, v.points.find((p) => p.id === c.end)!.pos];
        return Math.atan2(e[1] - s[1], e[0] - s[0]);
      };
      const a = ((Math.abs(dir("l1") - dir("l2")) * 180) / Math.PI) % 180;
      return Math.min(a, 180 - a);
    };
    expect(between()).toBeCloseTo(30, 6);
    must(call(ops, "parameters.change", { name: "turn", expression: "50 deg" }));
    expect(between()).toBeCloseTo(50, 6);
    expect(ops.getState().steps.filter((s) => s.status === "failed")).toEqual([]);
  });

  // Value: protects=a step after a sketch reads that sketch's named driven dimension, and follows when the sketch changes,
  // though a step before the sketch read the parameters first (replay works the values out again once the dimension is
  // measured); fails_when=replay keeps the values it worked out before the sketch ran and the later step fails with "measured
  // only after it", or reads the old width; why_new=driven names were only read at the end of the path (expr.evaluate) or
  // refused (an earlier step); seam=none; no_claim=an angle driven dimension.
  it("a later step reads a named driven dimension and follows its sketch", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(call(ops, "parameters.add", { name: "h", value: 10 }));
    box(ops, { distance: "h" as unknown as number });
    const sk = must(ops.sketch.create({ plane: "XY" }, meta(ops, "a later sketch")));
    must(ops.sketch.rectangleTwoPoint({ p0: [100, 0], p1: [140, 30] }, meta(ops, "outline")));
    const width = must(ops.execute("sketch.dimension", { entities: ["l1"], value: 40 }, meta(ops, "its width")));
    const ref = must(ops.execute("sketch.dimension", { entities: ["l3"], driven: true }, meta(ops, "a reference dimension")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(call(ops, "parameters.name_driven", { name: "top", sketch: sk.feature, constraint: ref.created!.dimensions![0] }));
    must(ops.solid.extrude({ distance: "top / 4", name: "Peg" }, meta(ops, "a quarter of the top as high")));
    expectClose(volume(ops, "Peg"), 40 * 30 * 10, 1e-6);
    must(ops.amend(width.feature, { value: 60 }, meta(ops, "wider")));
    expectClose(volume(ops, "Peg"), 60 * 30 * 15, 1e-4);
    expectClose(volume(ops, "Box"), 40 * 30 * 10);
    expect(ops.getState().steps.filter((s) => s.status === "failed")).toEqual([]);
  });

  it("rebuilds an extension step whose values read a changed parameter", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(call(ops, "parameters.add", { name: "t", value: 4 }));
    const step = must(ops.execute(PLATE, { width: "50 mm", depth: 20, thickness: "t" }, meta(ops, "a plate")));
    expect(ops.foldedSteps().find((s) => s.stepId === step.feature)?.params).toMatchObject({ width: "50 mm", thickness: "t" });
    expectClose(volume(ops, "Plate"), 50 * 20 * 4);
    const changed = must(call(ops, "parameters.change", { name: "t", expression: "6" }));
    expect(changed.regenerated).toEqual([step.feature]);
    expectClose(volume(ops, "Plate"), 50 * 20 * 6);
    // A rename rewrites the extension step's value and rebuilds nothing (the numbers are the same).
    const renamed = must(call(ops, "parameters.rename", { name: "t", new_name: "plate_t" }));
    expect(renamed).toMatchObject({ from: "t", to: "plate_t", references_updated: 1 });
    expect(renamed.regenerated).toBeUndefined();
    expect(ops.foldedSteps().find((s) => s.stepId === step.feature)?.params["thickness"]).toBe("plate_t");
    must(ops.undo(meta(ops, "undo the rename")));
    must(ops.undo(meta(ops, "undo the change")));
    expectClose(volume(ops, "Plate"), 50 * 20 * 4);
    expect(refused(ops.execute(PLATE, { width: "nope", depth: 20, thickness: 2 }, meta(ops, "bad")), "BadParams").what).toContain("/width");
  });
});

describe("the ExpressionEvaluator seam", () => {
  it("evaluates over a map of lengths in mm and degrees, and names the references", async () => {
    const { expressionEvaluator } = await import("../src/ops/exprFields.js");
    expect(expressionEvaluator.evaluate("w / 2 + 1 in", { w: 40 })).toEqual({ ok: true, value: { value: 45.4, unit: "mm" } });
    expect(expressionEvaluator.evaluate("atan2(1, 1)", {})).toMatchObject({ ok: true, value: { unit: "deg" } });
    expect(expressionEvaluator.evaluate(3, {})).toEqual({ ok: true, value: { value: 3, unit: "" } });
    expect(expressionEvaluator.evaluate("q + 1", {}).ok).toBe(false);
    expect(expressionEvaluator.references("w * h + w")).toEqual(["w", "h"]);
  });
});

// The findings of the 2026-12-20 review of the port (`/code-review --fix`), one regression test each.
describe("review findings", () => {
  const list = (ops: PilotCadOps, params: Record<string, unknown> = {}) => must(ops.read("parameters.list", params)) as { parameters: Record<string, unknown>[] };
  const outline = (ops: PilotCadOps) => {
    const sk = must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(ops, "the outline")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    return sk.feature;
  };

  // Value: protects=a definition typed into an extrude box (`boss_h = 5`) lands the extrude under the step id its preview
  // built (T-4536's memo), not the parameters.add step; fails_when=the parameter step takes the ahead id the preview
  // promised to the extrude; why_new=review finding 1; seam=cadops expressed holds aheadMint back; no_claim=emboss and
  // hole, which share the same path.
  it("a definition in a previewed extrude keeps the preview's step id for the extrude", () => {
    const ops = new PilotCadOps(kernel, solver);
    outline(ops);
    const params = { distance: "boss_h = 5", name: "Boss" };
    const seen = must(ops.preview((m) => ops.solid.extrude(params, m))).result.feature;
    const r = must(ops.solid.extrude(params, meta(ops, "the boss")));
    expect(r.defined).toEqual(["boss_h"]);
    expect(r.feature).toBe(seen);
    expect(ops.foldedSteps().find((s) => s.stepId === seen)?.command).toBe("solid.extrude");
  });

  // Value: protects=a parameter change rebuilds an extension step against what the builder made with the old values, so
  // a key the builder now leaves out goes from the generated step; fails_when=the old output is rebuilt with the new
  // values and the generated extrude keeps its taper; why_new=review finding 2; seam=rebuildExtension's earlier values
  // and lookup; no_claim=generated steps that come and go (the PLATE fixture's lug covers those).
  it("a parameter change drops a key the extension's builder no longer sets", async () => {
    const { defineCommand, length, angle, object } = await import("../src/lib/sdk.js");
    const { registerExtension, registeredExtensions } = await import("../src/lib/index.js");
    const LEAN = "test.nuocad.lean/block";
    if (!registeredExtensions().some((e) => e.id === "test.nuocad.lean")) {
      registerExtension({
        id: "test.nuocad.lean",
        version: "1.0.0",
        commands: [defineCommand({
          id: LEAN,
          effects: "mutating",
          summary: "A block that leans by `lean` degrees, straight at 0.",
          params: object({ size: length("the block's side"), lean: angle("the taper, 0 for none") }),
          result: object({}),
          build: (v) => [
            { local: "sketch", command: "sketch.create", params: { plane: "XY" } },
            { local: "outline", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [v.size, v.size] } },
            { local: "finish", command: "sketch.finish", params: {} },
            { local: "body", command: "solid.extrude", params: { distance: v.size, name: "Lean", ...(v.lean > 0 ? { taper: v.lean } : {}) } },
          ],
        })],
      });
    }
    const ops = new PilotCadOps(kernel, solver);
    must(call(ops, "parameters.add", { name: "lean", expression: "5 deg" }));
    must(ops.execute(LEAN, { size: 20, lean: "lean" }, meta(ops, "a leaning block")));
    const extrude = () => ops.foldedSteps().find((s) => s.command === "solid.extrude")!;
    expect(extrude().params["taper"]).toBe(5);
    expect(Math.abs(volume(ops, "Lean") - 20 ** 3)).toBeGreaterThan(1);
    must(call(ops, "parameters.change", { name: "lean", expression: "0 deg" }));
    expect(extrude().params).not.toHaveProperty("taper");
    expectClose(volume(ops, "Lean"), 20 ** 3);
  });

  // Value: protects=a dimension placed in an Edit Sketch session that was cancelled reads nothing in the design: the
  // parameter may be deleted, parameters.users lists no user, and a change the dimension's check refuses leaves the
  // step retracted, not failed; fails_when=stepUsers or replay looks only at the log's own retracts; why_new=review
  // findings 3 and 4; seam=paramops retractedSteps, replay outOfScope; no_claim=a deleted component (same path).
  it("a cancelled sketch session's dimension is no user, and never fails", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(call(ops, "parameters.add", { name: "W", value: 40 }));
    const sketch = outline(ops);
    must(ops.sketch.edit({ sketch }, meta(ops, "change it")));
    const dim = must(ops.execute("sketch.dimension", { entities: ["l1"], value: "W" }, meta(ops, "width")));
    must(ops.sketch.cancel({}, meta(ops, "never mind")));
    expect(ops.getState().steps.find((s) => s.stepId === dim.feature)?.status).toBe("retracted");
    expect((must(ops.read("parameters.users", { name: "W" })) as { users: unknown[] }).users).toEqual([]);
    must(call(ops, "parameters.change", { name: "W", expression: "0" }));
    expect(ops.getState().steps.find((s) => s.stepId === dim.feature)?.status).toBe("retracted");
    expect(ops.getState().steps.filter((s) => s.status === "failed")).toEqual([]);
    expect(must(call(ops, "parameters.delete", { name: "W" })).deleted).toBe("W");
  });

  // Value: protects=a namespace renamed at the top level may not take a parameter's name (group.create refuses it too);
  // fails_when=`width` names both a namespace and a parameter; why_new=review finding 7; seam=parameters.ts groupRename;
  // no_claim=nested namespaces.
  it("a namespace rename may not take a parameter's name", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(call(ops, "parameters.add", { name: "width", value: 10 }));
    must(call(ops, "parameters.group.create", { name: "motor", namespace: true }));
    must(call(ops, "parameters.add", { name: "motor.kv", value: 900 }));
    expect(reason(call(ops, "parameters.group.rename", { group: 1, name: "width" }))).toContain("width");
    expect(list(ops).parameters.map((r) => r["name"]).sort()).toEqual(["motor.kv", "width"]);
  });

  // Value: protects=the include_model CSV export guards a field a spreadsheet would run as a formula, as the plain export
  // does; fails_when=a comment `=HYPERLINK(...)` goes out only quoted; why_new=review finding 8; seam=parameters.ts
  // csvField; no_claim=JSON, which a spreadsheet does not run.
  it("guards formula-like fields in the include_model CSV export", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(call(ops, "parameters.add", { name: "w", value: 10, comment: "=HYPERLINK(\"http://x\")" }));
    for (const include_model of [false, true]) {
      const { text } = must(ops.read("parameters.export", { format: "csv", include_model })) as { text: string };
      expect(text).toContain("'=HYPERLINK");
      expect(text).not.toMatch(/(^|,)"?=HYPERLINK/m);
    }
  });
});

// The plan's rules for parameters in the log (docs/plans/2026-11-18-extensions-mesh-assemblies.md, "How parameters live
// in the log", and decision 49), checked by the 2026-12-20 plan-completion audit.
describe("the plan's log rules", () => {
  // Value: protects=a definition the design already has with that expression adds nothing, so `depth = 15` typed into a
  // second box reads the parameter; fails_when=the second definition is refused as a name in use; why_new=audit item
  // (log rule 6); seam=cadops expressed; no_claim=a definition with another expression (refused: the name is in use).
  it("a definition the design already holds is only read", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { extrude } = box(ops, { distance: "depth = 15" as unknown as number });
    expect(extrude.defined).toEqual(["depth"]);
    const second = box(ops, { p0: [50, 0], p1: [60, 10], distance: "depth = 15" as unknown as number, name: "Peg" }).extrude;
    expect(second.defined).toBeUndefined();
    expect(ops.foldedSteps().filter((s) => s.command === "parameters.add")).toHaveLength(1);
    expectClose(volume(ops, "Peg"), 10 * 10 * 15);
    expect(reason(ops.solid.extrude({ distance: "depth = 20" }, meta(ops, "another depth")))).toContain("depth");
  });

  // Value: protects=a step before a sketch may not read that sketch's driven dimension (upstream check_driven_timeline);
  // fails_when=the amend lands and leaves the step failed; why_new=audit item (log rule 7); seam=cadops drivenAfter;
  // no_claim=a new step, which lands after every sketch.
  it("an amend may not read a driven dimension of a later sketch", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { extrude } = box(ops);
    const sk = must(ops.sketch.create({ plane: "XY" }, meta(ops, "a later sketch")));
    must(ops.sketch.rectangleTwoPoint({ p0: [100, 0], p1: [140, 30] }, meta(ops, "outline")));
    const dim = must(ops.execute("sketch.dimension", { entities: ["l1"], driven: true }, meta(ops, "a reference dimension")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(call(ops, "parameters.name_driven", { name: "top", sketch: sk.feature, constraint: dim.created!.dimensions![0] }));
    expect(reason(ops.amend(extrude.feature, { distance: "top / 4" }, meta(ops, "read the later sketch")))).toContain("comes after this step");
    expect(ops.getState().steps.filter((s) => s.status === "failed")).toEqual([]);
  });

  // Value: protects=a parameter change tells which extension steps keep their values because their extension is not
  // installed; fails_when=the change passes them over in silence; why_new=audit item (log rule 8); seam=cadops
  // changeParameters; no_claim=what the extension would have built.
  it("names the extension steps a change cannot rebuild because their extension is missing", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(call(ops, "parameters.add", { name: "t", value: 4 }));
    must(ops.execute(PLATE, { width: 50, depth: 20, thickness: "t" }, meta(ops, "a plate")));
    const gone = "test.nuocad.gone/plate";
    // The design opened where the extension is not installed: its step's command is one no extension registered.
    const entries = ops.entries().map((e) => e.entry).map((e) => (e.kind === "op" && e.command === PLATE ? { ...e, command: gone } : e));
    const opened = PilotCadOps.fromEntries(kernel, solver, entries);
    const r = must(call(opened, "parameters.change", { name: "t", expression: "6" }));
    expect(r.warnings.join("\n")).toMatch(/test\.nuocad\.gone\/plate\) reads `t`, which changed, but its extension is not installed/);
    expectClose(volume(opened, "Plate"), 50 * 20 * 4);
  });

  // Value: protects=decision 49's "the registry's reads": a read's number takes an expression, read as the number it
  // comes to now; fails_when=the read refuses the text, or reads a stale value; why_new=audit item (decision 49);
  // seam=cadops read; no_claim=the parameters' own reads, which take expressions as text.
  it("a registry read takes an expression for a number", () => {
    const ops = new PilotCadOps(kernel, solver);
    box(ops, { name: "A" });
    box(ops, { p0: [42, 0], p1: [60, 30], name: "B" });
    must(call(ops, "parameters.add", { name: "gap", value: 2.5 }));
    const near = (clearance: unknown) => (must(ops.read("inspect.clearance", { clearance })) as { near: unknown[] }).near.length;
    expect(near("gap")).toBe(1);
    expect(near("gap - 1")).toBe(0);
    expect(refused(ops.read("inspect.clearance", { clearance: "nope" }), "BadParams").what).toContain("/clearance");
  });
});

// Found by the pre-landing review of 2026-12-20 (the gstack ship run), each checked against upstream at the ledger pin.
describe("pre-landing review findings", () => {
  const list = (ops: PilotCadOps) => must(ops.read("parameters.list")) as { parameters: Record<string, unknown>[] };
  const row = (ops: PilotCadOps, name: string) => list(ops).parameters.find((r) => r["name"] === name);

  // Value: protects=a sketch dimension of type auto, and a toggle_driven value, refuse a parameter of the other kind (an
  // angle on a length, a length on an angle), and replay fails the step when a change makes it so (upstream evaluates a
  // dimension in its own unit); fails_when=`turn` (30 deg) sets a side to 30 mm with an ok result; why_new=every other
  // field's kind is known before the call runs, a dimension's only once the sketch decides it; seam=none.
  it("a dimension refuses a value of the other kind, at the call and on replay", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(call(ops, "parameters.add", { name: "turn", expression: "30 deg" }));
    must(call(ops, "parameters.add", { name: "w", expression: "40 mm" }));
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(ops, "outline")));
    const steps = () => ops.foldedSteps().length;
    const before = steps();
    expect(reason(ops.execute("sketch.dimension", { entities: ["l1"], value: "turn" }, meta(ops, "a side to an angle")))).toContain("expected a length, got an angle");
    expect(steps()).toBe(before);
    const side = must(ops.execute("sketch.dimension", { entities: ["l1"], value: "w" }, meta(ops, "a side to the width")));
    must(ops.sketch.line({ points: [[60, 0], [80, 0], [70, 10]], infer: false }, meta(ops, "two more sides")));
    expect(reason(ops.execute("sketch.dimension", { entities: ["l5", "l6"], value: "w" }, meta(ops, "an angle to a length")))).toContain("expected an angle, got a length");
    must(ops.execute("sketch.dimension", { entities: ["l5", "l6"], value: "turn" }, meta(ops, "an angle to the angle")));
    const ref = must(ops.execute("sketch.dimension", { entities: ["l2"], driven: true }, meta(ops, "a reference")));
    expect(reason(ops.execute("sketch.toggle_driven", { constraint: ref.created!.dimensions![0], driven: false, value: "turn" }, meta(ops, "drive it at an angle")))).toContain("expected a length, got an angle");
    must(ops.sketch.finish({}, meta(ops, "done")));
    expect(ops.getState().steps.filter((s) => s.status === "failed")).toEqual([]);
    // A change that makes `w` an angle is refused (tests/parameters-refused.test.ts); a log that holds one fails the side's
    // step on replay instead of setting 30 mm.
    expect(reason(call(ops, "parameters.change", { name: "w", expression: "30 deg", unit: "deg" }))).toContain("value: `w`: expected a length, got an angle; the values were not changed");
    const angled = ops.entries().map((e) => (e.entry.kind === "op" && e.entry.command === "parameters.add" && e.entry.params["name"] === "w" ? ({ ...e, entry: { ...e.entry, params: { name: "w", expression: "30 deg", unit: "deg" } } } as typeof e) : e));
    const saved = reopened(ops, { entries: angled });
    expect(saved.getState().steps.find((s) => s.stepId === side.feature)).toMatchObject({ status: "failed", error: "value: `w`: expected a length, got an angle" });
  });

  // Value: protects=an amend that makes a length dimension an angle one, or back, is judged by the kind it measures now;
  // fails_when=the amend is checked against the step's old decision and `turn` on two lines is refused as "expected a
  // length"; why_new=the kind test above amends nothing; seam=none.
  it("judges an amended dimension by what it measures now", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(call(ops, "parameters.add", { name: "turn", expression: "30 deg" }));
    must(call(ops, "parameters.add", { name: "w", expression: "40 mm" }));
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    must(ops.sketch.line({ points: [[0, 0], [40, 0], [30, 20]], infer: false }, meta(ops, "two sides")));
    const dim = must(ops.execute("sketch.dimension", { entities: ["l1"], value: "w" }, meta(ops, "a side")));
    must(ops.amend(dim.feature, { entities: ["l1", "l2"], value: "turn" }, meta(ops, "the angle instead")));
    must(ops.amend(dim.feature, { entities: ["l1"], value: "w" }, meta(ops, "back to the side")));
    expect(reason(ops.amend(dim.feature, { entities: ["l1", "l2"], value: "w" }, meta(ops, "an angle to a length")))).toContain("expected an angle, got a length");
    expect(reason(ops.amend(dim.feature, { value: "turn" }, meta(ops, "a length to an angle")))).toContain("expected a length, got an angle");
    expect(ops.getState().steps.filter((x) => x.status === "failed")).toEqual([]);
  });

  // Value: protects=a parameter step can't be retracted around the parameters.* checks (as it can't be amended);
  // fails_when=retracting the add of a parameter an extrude reads, or a rename step, returns ok and fails the steps that
  // read it; why_new=only amend was refused; seam=none.
  it("refuses a retract of a parameter step", () => {
    const ops = new PilotCadOps(kernel, solver);
    const add = must(call(ops, "parameters.add", { name: "h", expression: "20 mm" }));
    box(ops, { distance: "h" as unknown as number });
    const rename = must(call(ops, "parameters.rename", { name: "h", new_name: "hh" }));
    for (const step of [add.feature, rename.feature]) refused(ops.retract(step, meta(ops, "take it back")), "Disabled");
    expect(ops.getState().steps.filter((s) => s.status === "failed")).toEqual([]);
    expect(ops.getState().bodies).toHaveLength(1);
  });

  // Value: protects=a number parameter a step reads can't become a text parameter (upstream set_text_param: "is a
  // number parameter"); fails_when=the change lands and the extrude fails with "unknown parameter"; why_new=only the
  // text-to-number direction was refused; seam=none.
  it("refuses turning a number parameter into a text parameter", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(call(ops, "parameters.add", { name: "h", expression: "20 mm" }));
    box(ops, { distance: "h" as unknown as number });
    expect(reason(call(ops, "parameters.change", { name: "h", expression: "hello", unit: "text" }))).toContain("`h` is a number parameter");
    expect(reason(call(ops, "parameters.import", { text: "name,unit,expression\nh,text,hello\n" }))).toContain("`h` is a number parameter");
    expect(ops.getState().steps.filter((s) => s.status === "failed")).toEqual([]);
  });

  // Value: protects=a parameter whose unit is worked out from a named driven angle keeps that unit through replay, which
  // folds the parameter steps before any sketch is measured; fails_when=the log keeps the call without the unit and
  // replay guesses mm, so the parameter errors right after the add, and again after a save and load; why_new=driven
  // names were only read by steps, never by a unit-less parameter; seam=none; no_claim=the import path, covered below.
  it("a parameter worked out from a named driven angle keeps its unit through replay", () => {
    const ops = new PilotCadOps(kernel, solver);
    const sk = must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    must(ops.sketch.line({ points: [[20, 0], [0, 0], [10, 10]], infer: false }, meta(ops, "two sides meeting at the origin")));
    const ref = must(ops.sketch.dimension({ entities: ["l1", "l2"], type: "angle", driven: true }, meta(ops, "a reference angle")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(call(ops, "parameters.name_driven", { name: "top_angle", sketch: sk.feature, constraint: ref.created!.dimensions![0] }));
    must(call(ops, "parameters.add", { name: "half", expression: "top_angle / 2" }));
    expect(row(ops, "half")).toMatchObject({ unit: "deg", error: null });
    expect(row(ops, "half")!["value"]).toBeCloseTo(22.5, 6);
    expect(ops.foldedSteps().find((s) => s.command === "parameters.add")!.params["unit"]).toBe("deg");
    const parsed = parseLog(serializeLog(ops.entries(), "2026-12-20T00:00:00.000Z"), loadableCommands(), loadedParamsError);
    if (!parsed.ok) throw new Error(parsed.error.what);
    const again = PilotCadOps.fromEntries(kernel, solver, parsed.log.entries.map((e) => e.entry));
    expect(row(again, "half")).toMatchObject({ unit: "deg", error: null });
    // `unit: null` (as expr.evaluate's schema takes it) is no unit given: the worked-out unit is recorded over it.
    must(call(ops, "parameters.add", { name: "third", expression: "top_angle / 3", unit: null }));
    expect(ops.foldedSteps().filter((s) => s.command === "parameters.add").at(-1)!.params["unit"]).toBe("deg");
    expect(row(ops, "third")).toMatchObject({ unit: "deg", error: null });
  });

  // Value: protects=an import records the units it worked out, as an add does; fails_when=a unit-less import row
  // reading a driven angle comes back from replay as mm; why_new=the add test above covers only parameters.add;
  // seam=none.
  it("an import records the units it worked out", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(call(ops, "parameters.import", { text: "name,expression\nw,40 mm\nturn,15 deg\n" }));
    const text = ops.foldedSteps().find((s) => s.command === "parameters.import")!.params["text"] as string;
    expect(JSON.parse(text)).toEqual([{ name: "w", expression: "40 mm", unit: "mm" }, { name: "turn", expression: "15 deg", unit: "deg" }]);
    expect(row(ops, "turn")).toMatchObject({ unit: "deg", value: 15 });
  });

  // Value: protects=a unit-less parameter survives a CSV export and import (upstream passes an empty unit field
  // through); fails_when=the empty field is read as no unit and the import guesses mm; why_new=the round-trip test
  // imports only lengths; seam=none.
  it("a unit-less parameter survives a CSV round trip", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(call(ops, "parameters.add", { name: "n", expression: "4", unit: "" }));
    const { text } = must(ops.read("parameters.export", { format: "csv" })) as { text: string };
    const other = new PilotCadOps(kernel, solver);
    must(call(other, "parameters.import", { text }));
    expect(row(other, "n")).toMatchObject({ unit: "", value: 4 });
  });

  // Value: protects=the CSV guard skips only a whole plain number, as upstream's plain_number does, and a formula behind
  // spaces or a full-width sign is guarded too; fails_when=a comment `-1+HYPERLINK(…)` goes out unguarded because it
  // starts with a minus and a digit; why_new=the guard test above starts with `=`; seam=csvField (the export's own
  // writer, which every CSV export calls).
  it("guards a formula that starts like a negative number", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(call(ops, "parameters.add", { name: "w", value: -5, comment: "-1+HYPERLINK(\"http://x\")" }));
    must(call(ops, "parameters.add", { name: "v", value: 1, comment: " ＝1+1" }));
    const { text } = must(ops.read("parameters.export", { format: "csv" })) as { text: string };
    expect(text).toContain("'-1+HYPERLINK");
    expect(text).toContain(",' ＝1+1,");
    expect(text).toMatch(/^w,.*,-5,/m);
    const other = new PilotCadOps(kernel, solver);
    must(call(other, "parameters.import", { text }));
    expect(row(other, "w")).toMatchObject({ value: -5, comment: "-1+HYPERLINK(\"http://x\")" });
    expect(row(other, "v")).toMatchObject({ comment: " ＝1+1" });
  });

  // Value: protects=a unit-less import row takes its unit from a row imported before it, as upstream import_row's
  // `vals` does; fails_when=the values the import infers units from leave out the rows already imported, and `b`
  // (twice an angle) comes in as mm; why_new=the import tests above give every row a unit or read only the design's
  // own parameters; seam=none.
  it("an import infers a row's unit from the rows before it", () => {
    const ops = new PilotCadOps(kernel, solver);
    const text = JSON.stringify([{ name: "a", expression: "30", unit: "deg" }, { name: "b", expression: "a * 2" }, { name: "c", expression: "b / 4" }]);
    must(call(ops, "parameters.import", { text }));
    expect(row(ops, "b")).toMatchObject({ unit: "deg", value: 60 });
    expect(row(ops, "c")).toMatchObject({ unit: "deg", value: 15 });
  });

  // Value: protects=a large import is worked out once, not once per row, and the list read is one pass over the table;
  // fails_when=each row works out the whole table again (5,000 rows took about 50 s that way, and the 100,000-row limit
  // hours), or each listed row searches every reference for its uses (two reads of 5,000 rows took about 10 s);
  // why_new=no test imported or listed more than a few rows; seam=none.
  it("imports thousands of rows in one pass", () => {
    const ops = new PilotCadOps(kernel, solver);
    const n = 5000;
    const lines = ["name,expression"];
    for (let i = 0; i < n; i++) lines.push(i === 0 ? "p0,1 mm" : `p${i},p${i - 1} + 1 mm`);
    const start = performance.now();
    must(call(ops, "parameters.import", { text: lines.join("\n") }));
    expect(performance.now() - start).toBeLessThan(4000);
    const read = performance.now();
    expect(row(ops, `p${n - 1}`)).toMatchObject({ unit: "mm", value: n, uses: [`p${n - 2}`], used_by: [] });
    expect(row(ops, "p0")).toMatchObject({ uses: [], used_by: ["p1"] });
    expect(performance.now() - read).toBeLessThan(1000);
  });

  // Value: protects=the import refuses a text over its byte limit before reading a row; fails_when=a huge text is parsed
  // row by row first; why_new=the row limit alone let any size of text through to the parser; seam=MAX_IMPORT_BYTES.
  it("refuses an import text over its byte limit", () => {
    const ops = new PilotCadOps(kernel, solver);
    expect(reason(call(ops, "parameters.import", { text: "x".repeat(MAX_IMPORT_BYTES + 1) }))).toContain("at most");
  });

  // Value: protects=a parameter may be named like an Object.prototype member and is no namespace's member for it;
  // fails_when=the member lookup reads the inherited `constructor` and lists the parameter with a function as its group;
  // why_new=the group tests use ordinary names; seam=groupOf.
  it("a parameter named like an Object.prototype member has no group", () => {
    const ops = new PilotCadOps(kernel, solver);
    const grouped = (name: string) => (must(ops.read("parameters.list", { include_user_groups: true })) as { parameters: Record<string, unknown>[] }).parameters.find((r) => r["name"] === name);
    for (const name of ["constructor", "toString", "hasOwnProperty"]) {
      must(call(ops, "parameters.add", { name, expression: "2 mm" }));
      expect(grouped(name)).toMatchObject({ value: 2 });
      expect(grouped(name)).not.toHaveProperty("user_group");
    }
    must(call(ops, "parameters.rename", { name: "constructor", new_name: "valueOf" }));
    expect(grouped("valueOf")).not.toHaveProperty("user_group");
  });

  // Value: protects=the cycle report names every name on a cycle and nothing else, in time linear in the table;
  // fails_when=a name on a path into a cycle is reported, a self-reading name is missed, or a long chain takes a search
  // from every name (the list read over 4,000 rows took seconds); why_new=the list tests see only an empty cycle list;
  // seam=cycleNames.
  it("names exactly the parameters on a cycle", () => {
    const table = (defs: [string, string][]): ParamTable => ({ ...EMPTY_TABLE, params: defs.map(([name, expression]) => ({ name, expression, unit: "mm", comment: "" })) });
    expect(cycleNames(table([["a", "b"], ["b", "a"], ["c", "c + 1"], ["d", "a"], ["q1", "q2"], ["q2", "q3"], ["q3", "q1 * 2"], ["q4", "q1"], ["k", "1"]]))).toEqual(["a", "b", "c", "q1", "q2", "q3"]);
    const chain: [string, string][] = Array.from({ length: 20000 }, (_, i) => [`p${i}`, i === 0 ? "1" : `p${i - 1} + 1`]);
    const start = performance.now();
    expect(cycleNames(table(chain))).toEqual([]);
    expect(cycleNames(table([["p0", "p19999"], ...chain.slice(1)]))).toHaveLength(20000);
    expect(performance.now() - start).toBeLessThan(3000);
  });

  // Value: protects=a published schema says a number takes an expression only where a call can send one; fails_when=a
  // component given by name or index (`assembly.bom`, `component.metadata`) advertises an expression that the call reads
  // as a component name; why_new=the bill of materials added the first text-or-integer union to a read; seam=withExpressionsJson.
  it("publishes no expression beside a text alternative", () => {
    const text = { type: "string", "x-kind": "text" };
    const integer = { type: "integer", "x-kind": "integer" };
    const json = withExpressionsJson({ type: "object", properties: { component: { anyOf: [text, integer] }, limit: integer } }) as { properties: Record<string, { anyOf: Record<string, unknown>[] }> };
    expect(json.properties["component"]).toEqual({ anyOf: [text, integer] });
    expect(json.properties["limit"]!.anyOf[1]).toMatchObject({ type: "string", "x-kind": "expression" });
  });

  // Value: protects=import rows apply in upstream's dependency order (params_import_order.rs, its six tests ported);
  // fails_when=a duplicate row overwrites the final value, an overwritten expression counts as a cycle, or a text is
  // scanned for names; why_new=the import applied rows in input order; seam=importOrder.
  it("orders import rows as upstream does", () => {
    const refs = (text: string) => text.split(/\s+/).filter((w) => /^[a-z]+$/i.test(w));
    const rows = (...r: [string, string, boolean?][]) => r.map(([name, expression, text]) => ({ name, expression, text: text ?? false }));
    expect(importOrder(rows(["a", "b"], ["b", "1"]), refs)).toEqual([1, 0]);
    expect(importOrder(rows(["a", "b"], ["b", "a"], ["a", "1"]), refs)).toEqual([0, 2, 1]);
    const dup = rows(["a", "c"], ["a", "5"], ["c", "7"]);
    expect(importOrder(dup, refs)!.filter((i) => dup[i]!.name === "a").map((i) => dup[i]!.expression).at(-1)).toBe("5");
    expect(importOrder(rows(["label", "label", true], ["n", "label", true]), () => { throw new Error("text must not be scanned"); })).toEqual([0, 1]);
    expect(importOrder(rows(["a", "b"], ["b", "a"]), refs)).toBeNull();
    expect(importOrder(rows(["a", "a"]), refs)).toBeNull();
    expect(importOrder(rows(["a", "1"], ["a", "2"], ["a", "3"]), refs)).toEqual([0, 1, 2]);
  });

  // Value: protects=a unit-less import row reading a row further down takes that row's unit, and the rows keep their
  // input order in the table; fails_when=the rows apply in input order, `c` (twice an angle defined later) comes in as mm
  // and the import is refused; why_new=the inference test above reads only rows before it; seam=none.
  it("an import reads a row further down", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(call(ops, "parameters.add", { name: "keep", expression: "2 mm" }));
    const text = JSON.stringify([{ name: "first", expression: "1 mm" }, { name: "x", expression: "5" }, { name: "ang", expression: "later", unit: "deg" }, { name: "later", expression: "30 deg" }, { name: "c", expression: "ang * 2" }]);
    must(call(ops, "parameters.import", { text }));
    expect(row(ops, "c")).toMatchObject({ unit: "deg", value: 60 });
    expect(list(ops).parameters.map((r) => r["name"])).toEqual(["keep", "first", "x", "ang", "later", "c"]);
    expect(reason(call(ops, "parameters.import", { text: JSON.stringify([{ name: "p", expression: "q" }, { name: "q", expression: "p" }]) }))).toContain("circular parameter references in import");
  });
});

describe("a param whose value is of another type", () => {
  const list = (ops: PilotCadOps) => (must(ops.read("parameters.list")) as { parameters: Record<string, unknown>[] }).parameters;
  const row = (ops: PilotCadOps, name: string) => list(ops).find((r) => r["name"] === name);
  /** `w` (a favourite) and `h`, both 10 mm. */
  const two = (): PilotCadOps => {
    const ops = new PilotCadOps(kernel, solver);
    must(call(ops, "parameters.add", { name: "w", expression: "10 mm", favorite: true }));
    must(call(ops, "parameters.add", { name: "h", expression: "10 mm" }));
    return ops;
  };

  // A call that sends a value the command can't read is refused with the key's name, where it used to land without it
  // (`delete: true` beside an expression deleted nothing and reported success).
  it("is refused by its key, and nothing changes", () => {
    const ops = two();
    const before = ops.getState().revision;
    const cases: [string, Record<string, unknown>, string][] = [
      ["parameters.add", { name: "n", expression: 5, value: { v: 5 } }, "`value` must be a number or text"],
      ["parameters.add", { name: "n", expression: true, value: 5 }, "`expression` must be a number or text"],
      ["parameters.add", { name: "n", value: 5, unit: 1 }, "`unit` must be text"],
      ["parameters.add", { name: "n", value: 5, comment: ["a"] }, "`comment` must be text"],
      ["parameters.add", { name: "n", value: 5, favorite: "yes" }, "`favorite` must be true or false"],
      ["parameters.change", { name: "w", expression: "20 mm", delete: true }, "`delete` must be text"],
      ["parameters.change", { name: "w", expression: "20 mm", new_name: 5 }, "`new_name` must be text"],
      ["parameters.change", { name: "w", expression: "20 mm", unit: true }, "`unit` must be text"],
      ["parameters.change", { name: "w", comment: 5 }, "`comment` must be text"],
      ["parameters.change", { name: "w", comment: "the width", unit: "deg" }, "`unit` is read only with `expression` or `value`"],
      ["parameters.change", { name: "w", new_name: "width", expression: null, unit: "mm" }, "`unit` is read only with `expression` or `value`"],
      ["parameters.change", { name: "w", favorite: "false" }, "`favorite` must be true or false"],
      ["parameters.change", { changes: { w: 20 }, favorite: 1 }, "`favorite` must be true or false"],
      ["parameters.change", { changes: { w: 20 }, name: false }, "`name` must be text"],
      ["parameters.change", { name: ["w"], delete: "h" }, "`name` must be text"],
      ["parameters.change", { name: "", delete: "h" }, "`name` must be text"],
      ["parameters.change", { new_name: " ", delete: "h" }, "`new_name` must be text of 1 to 64 bytes"],
      ["parameters.change", { new_name: "n".repeat(65), delete: "h" }, "`new_name` must be text of 1 to 64 bytes"],
      ["parameters.change", { new_name: "ä".repeat(33), delete: "h" }, "`new_name` must be text of 1 to 64 bytes"],
      ["parameters.change", { changes: { w: 20 }, delete: "" }, "`delete` must be text"],
      ["parameters.change", { delete: "h", unit: "mm" }, "`unit` is read only with `expression` or `value`"],
      ["parameters.change", { changes: { w: 20 }, unit: "mm" }, "`unit` is read only with `expression` or `value`"],
      ["parameters.change", { delete: "h", comment: "c".repeat(4097) }, "comment too long"],
      ["parameters.change", { changes: { w: 20 }, value: "1".repeat(4097) }, "expression too long"],
      ["parameters.favorite", { name: "h", favorite: "true" }, "`favorite` must be true or false"],
      ["parameters.move", { name: "h", before: "w", after: 5 }, "`after` must be text"],
      ["parameters.group.create", { name: "motor", namespace: "yes" }, "`namespace` must be true or false"],
      ["parameters.import", { text: "name,expression\nx,5 mm\n", path: "/tmp/table.csv" }, "`path` is not read by the design"],
    ];
    for (const [id, params, words] of cases) expect(reason(call(ops, id, params)), JSON.stringify(params)).toContain(words);
    expect(ops.getState().revision).toBe(before);
  });

  // The schema an agent reads never refuses what the command takes: each key of every parameters command is set to
  // values that do not belong there, one key and then two at once beside a call that lands, and a call the schema
  // excludes is refused.
  it("is excluded by the schema only where the command refuses it", () => {
    const overlay = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, "../docs/cad-catalogue.overlay.json"), "utf8")) as { entries: Record<string, { paramsSchema: { properties: object } }> };
    const ajv = new Ajv2020({ strict: false });
    const values: unknown[] = [null, true, 5, "", "zz", "w", "mm", "n".repeat(65), "v".padEnd(130), "1".repeat(4097), ["w"], { w: 5 }];
    const bases: [string, Record<string, unknown>][] = [
      ["parameters.add", { name: "n", value: 5 }],
      ["parameters.change", { name: "w", expression: "20 mm" }],
      ["parameters.change", { name: "w", comment: "the width" }],
      ["parameters.change", { delete: "h" }],
      ["parameters.change", { changes: { w: 20 } }],
      ["parameters.comment", { name: "w", comment: "the width" }],
      ["parameters.delete", { name: "h" }],
      ["parameters.favorite", { name: "h" }],
      ["parameters.move", { name: "h", before: "w" }],
      ["parameters.rename", { name: "w", new_name: "width" }],
      ["parameters.group.create", { name: "motor" }],
    ];
    const taken: string[] = [];
    let excluded = 0;
    for (const [id, base] of bases) {
      const schema = overlay.entries[id]!.paramsSchema;
      const fits = ajv.compile(schema);
      expect(fits(base), id).toBe(true);
      must(call(two(), id, base));
      let ops = two();
      const send = (params: Record<string, unknown>): void => {
        if (fits(params)) return;
        excluded++;
        if (!call(ops, id, params).ok) return;
        taken.push(`${id} ${JSON.stringify(params).slice(0, 200)}: ${ajv.errorsText(fits.errors)}`);
        ops = two();
      };
      const sets = Object.keys(schema.properties).flatMap((key) => values.map((v) => ({ [key]: v })));
      for (const one of sets) {
        send({ ...base, ...one });
        for (const other of sets) if (Object.keys(one)[0]! < Object.keys(other)[0]!) send({ ...base, ...one, ...other });
      }
    }
    expect(taken).toEqual([]);
    expect(excluded).toBeGreaterThan(10_000);
    // The one rule across params that the refusals above do not show in the schema when it is missing there.
    const change = ajv.compile(overlay.entries["parameters.change"]!.paramsSchema);
    for (const rest of [{ name: "w", comment: "the width" }, { delete: "h" }, { changes: { w: 20 } }]) expect(change({ ...rest, unit: "mm" }), JSON.stringify(rest)).toBe(false);
  });

  // A parameter stays editable when renaming its namespace has made its name longer than a new name may be (the name is
  // looked up, not made).
  it("takes the name of a parameter that a longer namespace made longer than 64 characters", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(call(ops, "parameters.group.create", { name: "shaft", namespace: true }));
    const leaf = "a".repeat(56);
    must(call(ops, "parameters.add", { name: `shaft.${leaf}`, expression: "10 mm" }));
    must(call(ops, "parameters.group.rename", { group: 1, name: "drive_shaft" }));
    const name = `drive_shaft.${leaf}`;
    expect(name.length).toBeGreaterThan(64);
    must(call(ops, "parameters.change", { name, comment: "its length" }));
    must(call(ops, "parameters.change", { name, expression: "11 mm" }));
    expect(row(ops, name)).toMatchObject({ value: 11, comment: "its length" });
    must(call(ops, "parameters.change", { changes: { [name]: "12 mm" }, name }));
    expect(row(ops, name)).toMatchObject({ value: 12, comment: "its length" });
    must(call(ops, "parameters.change", { delete: name }));
    expect(row(ops, name)).toBeUndefined();
  });

  // A call read back from the log can be sent again: a rename records no unit, which a call without a value is refused
  // for, and a new parameter's value still records the unit it was given.
  it("a rename records only what was sent, so it can be sent again", () => {
    const ops = two();
    must(call(ops, "parameters.change", { name: "w", new_name: "width" }));
    const recorded = ops.foldedSteps().at(-1)!.params;
    expect(recorded).toEqual({ name: "w", new_name: "width" });
    must(call(two(), "parameters.change", recorded));
    expect(row(ops, "width")).toMatchObject({ unit: "mm", value: 10 });
    must(call(ops, "parameters.add", { name: "turn", expression: "15 deg" }));
    expect(ops.foldedSteps().at(-1)!.params).toMatchObject({ unit: "deg" });
  });

  // A design opens again after a rename: a step's expression that the new name makes too long refuses the rename, as a
  // parameter's own does, and one that only just fits is rewritten whole.
  it("refuses a rename that makes a step's expression too long", () => {
    const long = (names: number, name: string) => `(${Array(names).fill(name).join("+")}) / ${names}`;
    const ops = two();
    must(call(ops, "parameters.add", { name: "k", expression: "10 mm" }));
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    must(ops.sketch.line({ points: [[0, 0], [20, 0]], infer: false }, meta(ops, "a line")));
    must(ops.sketch.dimension({ entities: ["l1"], value: long(500, "k") }, meta(ops, "its length")));
    const step = () => ops.foldedSteps().find((x) => x.command === "sketch.dimension")!.params["value"];
    const before = ops.getState().revision;
    expect(reason(call(ops, "parameters.rename", { name: "k", new_name: "a_longer_name" }))).toMatch(/renaming makes value of step \S+ \(sketch\.dimension\) longer than 4096 bytes/);
    expect(ops.getState().revision).toBe(before);
    expect(step()).toBe(long(500, "k"));
    must(call(ops, "parameters.rename", { name: "k", new_name: "height" })); // 3,507 bytes
    expect(step()).toBe(long(500, "height"));
    const saved = parseLog(serializeLog(ops.entries(), "2026-12-24T00:00:00.000Z"), loadableCommands(), loadedParamsError);
    expect(saved.ok).toBe(true);
  });

  // Renaming swaps the names in one pass, so a text that only just fits after it is not refused for what it is meanwhile.
  it("renames a parameter that a long expression reads many times", () => {
    const long = (name: string) => `(${Array(250).fill(`${name} * 1.0`).join(" + ")}) / 250`;
    const ops = two();
    must(call(ops, "parameters.add", { name: "k", expression: "10 mm" }));
    must(call(ops, "parameters.add", { name: "total", expression: long("k") }));
    must(call(ops, "parameters.rename", { name: "k", new_name: "c" }));
    expect(row(ops, "total")).toMatchObject({ expression: long("c") });
  });

  // Null is the key left out (upstream's readers), so a favourite asked for with null is marked, a change of nothing is
  // refused, and no step records a null.
  it("null leaves a key out", () => {
    const ops = two();
    must(call(ops, "parameters.favorite", { name: "h", favorite: null }));
    expect(ops.foldedSteps().at(-1)!.params).toEqual({ name: "h" });
    expect(row(ops, "h")).toMatchObject({ favorite: true });
    must(call(ops, "parameters.move", { name: "h", before: "w", after: null }));
    expect(ops.foldedSteps().at(-1)!.params).toEqual({ name: "h", before: "w" });
    must(call(ops, "parameters.import", { text: "name,expression\nx,5 mm\n", path: null }));
    expect(row(ops, "x")).toMatchObject({ value: 5 });
    expect(reason(call(ops, "parameters.change", { name: "w", comment: null }))).toContain("`expression` must be a number or text");
  });

  // A design saved while such calls still landed opens and comes to the same table.
  it("in a saved design still opens as it was", () => {
    const ops = two();
    must(call(ops, "parameters.change", { name: "w", expression: "20 mm" }));
    must(call(ops, "parameters.change", { name: "h", comment: "the height" }));
    must(call(ops, "parameters.favorite", { name: "w", favorite: false }));
    must(call(ops, "parameters.import", { text: "name,expression\nx,5 mm\n" }));
    const old: Record<string, object> = { "parameters.change": { delete: true, unit: 1 }, "parameters.favorite": { favorite: "no" }, "parameters.import": { path: "/tmp/table.csv" } };
    const added = (e: { command: string; params: Record<string, unknown> }) => (e.params["comment"] === "the height" ? { unit: "deg" } : old[e.command]);
    const entries = ops.entries().map((e) => (e.entry.kind === "op" && added(e.entry) ? { ...e, entry: { ...e.entry, params: { ...e.entry.params, ...added(e.entry) } } } : e)) as ReturnType<PilotCadOps["entries"]>;
    const again = reopened(ops, {
      entries,
      edit: (saved) => {
        expect(saved).toContain('"delete":true');
        expect(saved).toContain('"unit":"deg"');
        return saved;
      },
    });
    expect(list(again)).toEqual(list(ops));
    expect(row(again, "w")).toMatchObject({ value: 20, favorite: false });
    expect(row(again, "h")).toMatchObject({ unit: "mm", comment: "the height" });
  });
});

/** The design's parameter rows, and the one of a name. */
const parameterRows = (ops: PilotCadOps) => (must(ops.read("parameters.list")) as { parameters: Record<string, unknown>[] }).parameters;
const parameterRow = (ops: PilotCadOps, name: string) => parameterRows(ops).find((r) => r["name"] === name);

// Upstream #35009, #38676 and #38784: a number typed with a thousands separator is refused where it is given, and a value
// saved with one (it was built as the product it reads as) stays as it is.
describe("a number typed with a thousands separator", () => {
  const sizes = { type: "counterbore", cb_diameter: "9 mm", cb_depth: "3 mm" };
  /** A block whose extrude was saved with `distance` as its text. */
  const savedWith = (distance: string) => {
    const ops = new PilotCadOps(kernel, solver);
    must(call(ops, "parameters.add", { name: "tall", expression: "20 mm" }));
    box(ops, { distance: "15 mm" as unknown as number });
    return reopened(ops, { edit: (text) => text.replaceAll('"15 mm"', JSON.stringify(distance)) });
  };

  it("is refused at every place a value is given, and changes nothing", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(call(ops, "parameters.add", { name: "w", expression: "20 mm" }));
    box(ops);
    const revision = ops.getState().revision;
    for (const typed of ["1 000", "2 500 mm", "1,000.5 mm"]) {
      const words = /write the digits without a space|one decimal mark/;
      expect(reason(call(ops, "parameters.add", { name: "q", expression: typed }))).toMatch(words);
      expect(reason(call(ops, "parameters.change", { name: "w", expression: typed }))).toMatch(words);
      expect(reason(call(ops, "parameters.change", { changes: { w: typed } }))).toMatch(words);
      expect(reason(call(ops, "solid.box", { length: typed, width: 10, height: 10 }))).toMatch(words);
      expect(reason(call(ops, "solid.box", { length: `long = ${typed}`, width: 10, height: 10 }))).toMatch(words);
      expect(reason(ops.amend(extrudeOf(ops).stepId, { distance: typed } as never, meta(ops, "typed")))).toMatch(words);
    }
    for (const [key, typed] of [["cb_depth", "1 003 mm"], ["cb_diameter", "1 009 mm"]] as const) {
      const r = refused(call(ops, "solid.hole", { position: [20, 15, 20], body: "Box", diameter: 5, depth: 10, ...sizes, [key]: typed }), "BadParams");
      expect(r.what).toContain("write the digits without a space");
      expect(r.what).toContain(key);
    }
    expect(must(ops.read("expr.evaluate", { expression: "1 000" }))).toMatchObject({ ok: false, error: expect.stringContaining("write the digits without a space") });
    expect(must(ops.read("expr.evaluate", { expression: "1000" }))).toMatchObject({ ok: true, value: 1000 });
    expect(ops.getState().revision).toBe(revision);
    // A text parameter's text is only text.
    must(call(ops, "parameters.add", { name: "label", expression: "2 500 mm", unit: "text" }));
    must(call(ops, "parameters.change", { name: "label", expression: "3 500 mm" }));
  });

  it("in a saved value stays as built, and the step's other values can be edited", () => {
    // `1 015 mm` was built as 1 × 15 mm.
    const ops = savedWith("1 015 mm");
    expectClose(volume(ops), 40 * 30 * 15);
    const { stepId } = extrudeOf(ops);
    must(ops.amend(stepId, { distance: "1 015 mm", taper: 0 } as never, meta(ops, "OK without a change")));
    expect(extrudeOf(ops).params["distance"]).toBe("1 015 mm");
    must(ops.amend(stepId, { distance: "1 015 mm", distance2: 5 } as never, meta(ops, "the other side too")));
    expectClose(volume(ops), 40 * 30 * 20);
    for (const p of [{ distance: "1 016 mm" }, { distance2: "1 015 mm" }]) expect(reason(ops.amend(stepId, p as never, meta(ops, "typed")))).toContain("write the digits without a space");
    // A parameter saved with one is followed as before, and given again unchanged.
    const params = new PilotCadOps(kernel, solver);
    must(call(params, "parameters.add", { name: "h", expression: "15 mm" }));
    const old = reopened(params, { edit: (text) => text.replaceAll('"15 mm"', '"1 015 mm"') });
    must(call(old, "parameters.add", { name: "twice", expression: "h * 2" }));
    expect(parameterRow(old, "twice")).toMatchObject({ value: 30 });
    must(call(old, "parameters.change", { name: "h", expression: "1 015 mm", comment: "as saved" }));
    expect(reason(call(old, "parameters.change", { name: "h", expression: "1 016 mm" }))).toContain("for 1016");
  });

  // Upstream an_imported_table_with_thousands_separators_is_refused_naming_its_rows, a_long_refused_table_names_its_first_rows
  // and a_table_exported_with_such_a_product_still_imports.
  it("in an imported table names each such row", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(call(ops, "parameters.add", { name: "r", expression: "7 mm" }));
    for (const space of [" ", "\u00a0", "\u2009", "\u202f"]) {
      const csv = `name,unit,expression\nq,mm,1${space}000 mm\nok,mm,5 mm\nr,mm,2${space}500 mm\ns,mm,"1,000.5 mm"\n`;
      const rows = JSON.stringify([{ name: "q", expression: `1${space}000 mm` }, { name: "r", expression: `2${space}500` }]);
      for (const text of [csv, rows]) {
        const why = reason(call(ops, "parameters.import", { text }));
        expect(why).toContain("`q`: `1");
        expect(why).toContain("for 1");
        expect(why).toContain("`r`: `2");
        expect(why).toContain("Nothing was imported");
        expect(why).not.toContain("`ok`");
      }
    }
    expect(parameterRows(ops).map((x) => [x["name"], x["value"]])).toEqual([["r", 7]]);
    const long = Array.from({ length: 13 }, (_, i) => `p${i + 1},mm,${i + 1} 500 mm`).join("\n");
    const why = reason(call(ops, "parameters.import", { text: `name,unit,expression\n${long}\n` }));
    expect(why).toContain("`p10`: ");
    expect(why).not.toContain("`p11`: ");
    expect(why).toContain("; and 3 more. Nothing was imported");
    // The `value` column of an export says the row is the product it reads as.
    const table = (value: string) => ({ text: `name,unit,expression,value\nq,mm,2 500 mm,${value}\n` });
    must(call(new PilotCadOps(kernel, solver), "parameters.import", table("1000")));
    for (const value of ["2500", "2 500", ""]) expect(reason(call(new PilotCadOps(kernel, solver), "parameters.import", table(value)))).toContain("`q`: ");
  });
});

describe("parameters.import reads what other tools and its own export write", () => {
  // Upstream a_semicolon_separated_csv_is_imported_with_its_decimal_commas (#34247).
  it("a CSV with semicolons and decimal commas", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(call(ops, "parameters.import", { text: 'name;expression;comment\nlen;2,5 mm;"a; b, c"\nwide;len * 2;\n' }));
    expect(parameterRow(ops, "len")).toMatchObject({ expression: "2,5 mm", value: 2.5, comment: "a; b, c" });
    expect(parameterRow(ops, "wide")).toMatchObject({ expression: "len * 2", value: 5 });
  });

  // Upstream favorites_survive_export_and_import (#34572).
  it("the favourite marks", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(call(ops, "parameters.add", { name: "len", expression: "25 mm" }));
    must(call(ops, "parameters.add", { name: "note", expression: "len / 4", favorite: true }));
    const marked = (o: PilotCadOps) => parameterRows(o).filter((x) => x["favorite"]).map((x) => x["name"]);
    for (const format of ["csv", "json"]) {
      const { text } = must(ops.read("parameters.export", { format })) as { text: string };
      const other = new PilotCadOps(kernel, solver);
      must(call(other, "parameters.import", { text }));
      expect(marked(other), format).toEqual(["note"]);
      expect(marked(reopened(other)), format).toEqual(["note"]);
    }
    must(call(ops, "parameters.import", { text: "name,expression,favorite\nnote,len / 4,false\n" }));
    expect(marked(ops)).toEqual([]);
    must(call(ops, "parameters.favorite", { name: "note" }));
    must(call(ops, "parameters.import", { text: "name,expression\nnote,len / 5\n" }));
    expect(marked(ops)).toEqual(["note"]);
    expect(reason(call(ops, "parameters.import", { text: "name,expression,favorite\nnote,len / 6,maybe\n" }))).toContain("`favorite` must be true or false, not `maybe`");
    expect(parameterRow(ops, "note")).toMatchObject({ expression: "len / 5" });
  });
});

describe("a parameters.change of several", () => {
  // Upstream a_refused_change_of_several_names_the_wrong_one (#37615).
  it("names the wrong one when it is refused", () => {
    const ops = new PilotCadOps(kernel, solver);
    for (const [name, expression, unit] of [["len", "25", "mm"], ["n", "2", ""], ["area", "len * n", "mm"], ["b", "1", "mm"], ["quotient", "10 mm / n", "mm"], ["c", "quotient * 2", "mm"]]) must(call(ops, "parameters.add", { name, expression, unit }));
    const change = (changes: Record<string, string>) => reason(call(ops, "parameters.change", { changes }));
    expect(change({ len: "len * n", n: "3" })).toContain("parameter `len`: circular reference: len → len (a parameter can't use itself)");
    expect(change({ b: "len + 1 mm", len: "nosuch" })).toContain("parameter `len`: unknown parameter `nosuch`");
    expect(change({ n: "0" })).toContain("parameter `quotient`: ");
    const loop = change({ len: "b", b: "len" });
    expect(loop).toContain("parameter `b`: circular reference: ");
    expect(loop).not.toContain("itself");
  });
});
