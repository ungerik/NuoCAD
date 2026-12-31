// A STEP file's units read by their conversion factors (src/ops/stepUnits.ts, `complex_unit_factors` and `keep_units`;
// upstream #40672, merge 9db86e6cfd in ca999a7d371d: crates/kernel-solidcore/src/step_in/tests.rs and
// crates/engine/tests/step_merge_regressions.rs, whose cube, block and numbers these cases use). An inch whose factor is
// a complex instance was read as 1 mm; a design saved then keeps that size until Update Links.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadCadRuntime } from "../src/lib/index.js";
import { callTool, nuocadTools, toolContext } from "../src/lib/mcp.js";
import { linkHandlers, nodeLinkFiles, nodeStepReader } from "../src/lib/mcp-server.js";
import { PilotCadOps } from "../src/ops/cadops.js";
import { stepUnits } from "../src/ops/stepUnits.js";
import { box, kernel, meta, must, refused, solver } from "./support.js";

const bytes = (text: string) => new TextEncoder().encode(text);
const INCH3 = 25.4 ** 3;

function swap(text: string, what: RegExp | string, by: string): string {
  const out = text.replace(what, by);
  expect(out).not.toBe(text);
  return out;
}
const LENGTH = /\( ?LENGTH_UNIT\(\) NAMED_UNIT\(\*\) SI_UNIT\(\.MILLI\.,\.METRE\.\) ?\)/gu;
const ANGLE = /\( ?NAMED_UNIT\(\*\) PLANE_ANGLE_UNIT\(\) SI_UNIT\(\$,\.RADIAN\.\) ?\)/gu;
const added = (text: string, entities: string) => swap(text, /ENDSEC;\s*END-ISO-10303-21;/u, `${entities}ENDSEC;\nEND-ISO-10303-21;`);

/** A design exported as STEP text at a fixed time. */
function stepOf(build: (ops: PilotCadOps) => void): string {
  const ops = new PilotCadOps(kernel, solver, { now: () => Date.UTC(2026, 11, 20, 9, 48, 18) });
  build(ops);
  return must(ops.file.exportStep({ name: "Fixture" })).data;
}
/** A block `size` units long, wide and high. */
const block = (size: [number, number, number]) => stepOf((ops) => void box(ops, { p1: [size[0], size[1]], distance: size[2], name: "Block" }));

const PLAIN = "LENGTH_MEASURE_WITH_UNIT(LENGTH_MEASURE(25.4),#9401)";
const COMPLEX = "(LENGTH_MEASURE_WITH_UNIT()MEASURE_WITH_UNIT(LENGTH_MEASURE(25.4),#9401))";
/** `text` in inches, the inch's conversion factor written as `factor`. */
const inches = (text: string, factor = COMPLEX, name = "INCH", more = "") =>
  added(swap(text, LENGTH, `( CONVERSION_BASED_UNIT('${name}',#9400) LENGTH_UNIT() NAMED_UNIT(*) )`), `#9400=${factor};\n#9401=( LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.) );\n${more}`);

/** `text` inserted into a new design; `old`: as a version before #40672 did, whose step carries no mark. */
function inserted(text: string, old = false, params: Record<string, unknown> = {}) {
  const ops = new PilotCadOps(kernel, solver);
  const asset = must(ops.addAsset(bytes(text))).asset;
  const r = must(ops.execute("file.insert_step", { path: asset, name: "Part", ...(old ? { complex_unit_factors: false } : {}), ...params }, meta(ops, "bring it in")));
  return { ops, asset, r };
}
const volumes = (ops: PilotCadOps) => ops.getState().bodies.map((b) => b.measures.volume_mm3!);
/** The steps of `command` in the log, as they landed. */
const landed = (ops: PilotCadOps, command: string) => ops.entries().flatMap(({ entry: e }) => (e.kind === "op" && e.command === command ? [e] : []));
const marks = (ops: PilotCadOps) => [...landed(ops, "file.import_body"), ...landed(ops, "file.insert_step")].map((e) => (e.params as Record<string, unknown>)["complex_unit_factors"]);
const importOf = (ops: PilotCadOps) => ops.foldedSteps().find((s) => s.command === "file.insert_step")!.params;

describe("a length unit by its conversion factor", () => {
  it("reads upstream's cube of one inch at its size, whatever way the factor is written", () => {
    const cube = block([1, 1, 1]);
    for (const [factor, old] of [
      [PLAIN, 25.4],
      [COMPLEX, 1],
      ["(LMWU()MSWTUN(LENGTH_MEASURE(25.4),#9401))", 1],
      ["(length_measure_with_unit()measure_with_unit(length_measure(25.4),#9401))", 1],
      ["(MEASURE_WITH_UNIT(LENGTH_MEASURE(25.4),#9401)LENGTH_MEASURE_WITH_UNIT())", 1],
      ["length_measure_with_unit(length_measure(25.4),#9401)", 1],
    ] as const) {
      const text = inches(cube, factor);
      const { ops, r } = inserted(text);
      const m = ops.getState().bodies[0]!.measures;
      expect(m.volume_mm3, factor).toBeCloseTo(INCH3, 6);
      expect(m.area_mm2, factor).toBeCloseTo(6 * 25.4 ** 2, 6);
      for (const x of m.bbox.max) expect(x, factor).toBeCloseTo(25.4, 9);
      expect(r.warnings, factor).toEqual([]);
      // Only a file that needs it records how it was read, on the import and on its body.
      expect(marks(ops), factor).toEqual(old === 1 ? [true, true] : [undefined, undefined]);
      const before = inserted(text, true).ops;
      expect(volumes(before)[0], factor).toBeCloseTo(old ** 3, 6);
      expect(marks(before), factor).toEqual([undefined, undefined]);
    }
  });

  it("reads past comments: small letters in one say nothing, and one before the type hides nothing", () => {
    const cube = block([1, 1, 1]);
    // OCCT reads this factor as it is, so the import needs no mark, and Update Links finds nothing to change.
    expect(stepUnits(bytes(inches(cube, PLAIN.replace("(LENGTH_MEASURE(", "(/* inch in mm */LENGTH_MEASURE("))))).toBeNull();
    for (const factor of [`/* inch to mm */ ${COMPLEX}`, COMPLEX.replace("()", "(/* 'none */)")]) {
      const { ops } = inserted(inches(cube, factor));
      expect(volumes(ops)[0], factor).toBeCloseTo(INCH3, 6);
    }
    for (const head of ["#9400 /* a */ = /* b */ ", `#9400=/* ${"the inch * ".repeat(100)}*/`]) expect(volumes(inserted(swap(inches(cube), "#9400=", head)).ops)[0]).toBeCloseTo(INCH3, 6);
    // Many comments in a row are read once, not in every way they could be put together.
    const from = performance.now();
    stepUnits(bytes(swap(inches(cube), "#9400=", `#9401${"/**/".repeat(90)}!;\n#9400=`)));
    expect(performance.now() - from).toBeLessThan(5000);
  });

  it("follows a unit converted from a converted one, a foot from an inch", () => {
    const text = inches(block([1, 1, 1]), "LENGTH_MEASURE_WITH_UNIT(LENGTH_MEASURE(12.),#9402)", "FOOT", `#9402=( CONVERSION_BASED_UNIT('INCH',#9403) LENGTH_UNIT() NAMED_UNIT(*) );\n#9403=${COMPLEX};\n`);
    expect(volumes(inserted(text).ops)[0]).toBeCloseTo(304.8 ** 3, 3);
    // A cycle has no size: it reads as it did, whatever that is, and does not hang.
    expect(stepUnits(bytes(inches(block([1, 1, 1]), "(LENGTH_MEASURE_WITH_UNIT()MEASURE_WITH_UNIT(LENGTH_MEASURE(12.),#9402))", "FOOT", "#9402=( CONVERSION_BASED_UNIT('INCH',#9400) LENGTH_UNIT() NAMED_UNIT(*) );\n")))).toBeNull();
  });

  it("reads each of a file's contexts in its own unit", () => {
    // Two contexts: the first LENGTH unit's inch is complex, another assigned one plain in millimetres.
    const text = inches(block([2, 3, 4]));
    const two = added(text, "#9500=( GEOMETRIC_REPRESENTATION_CONTEXT(3) GLOBAL_UNIT_ASSIGNED_CONTEXT((#9401)) REPRESENTATION_CONTEXT('','') );\n#9501=( GEOMETRIC_REPRESENTATION_CONTEXT(3) GLOBAL_UNIT_ASSIGNED_CONTEXT((#9502)) REPRESENTATION_CONTEXT('','') );\n#9502=( CONVERSION_BASED_UNIT('FOOT',#9503) LENGTH_UNIT() NAMED_UNIT(*) );\n#9503=(LENGTH_MEASURE_WITH_UNIT()MEASURE_WITH_UNIT(LENGTH_MEASURE(304.8),#9401));\n");
    const units = stepUnits(bytes(two))!;
    expect([...units.lengths.values()].sort((a, b) => a - b)).toEqual([25.4, 304.8]);
    const out = new TextDecoder().decode(units.bytes);
    expect(out).toContain("#9400=LENGTH_MEASURE_WITH_UNIT(LENGTH_MEASURE(25.4),#9401);");
    expect(out).toContain("#9503=LENGTH_MEASURE_WITH_UNIT(LENGTH_MEASURE(304.8),#9401);");
    expect(volumes(inserted(two).ops)[0]).toBeCloseTo(24 * INCH3, 5);
  });

  it("leaves the bytes around a factor as they are, whatever they are encoded in", () => {
    const text = inches(swap(block([1, 1, 1]), /'Block'/u, "'Bl\u00f6ck'"));
    const latin = Uint8Array.from(text, (c) => c.charCodeAt(0));
    const out = Array.from(stepUnits(latin)!.bytes, (b) => String.fromCharCode(b)).join("");
    expect(out).toBe(text.replace(COMPLEX, PLAIN));
  });

  it("reads an angle unit whose factor is complex", () => {
    const cone = stepOf((ops) => {
      must(ops.sketch.create({ plane: "XY" }, meta(ops, "the base")));
      must(ops.sketch.circleCenter({ center: [0, 0], radius: 10 }, meta(ops, "a circle")));
      must(ops.sketch.finish({}, meta(ops, "done")));
      must(ops.solid.extrude({ distance: 10, taper: -20, name: "Cone" }, meta(ops, "a frustum")));
    });
    const radians = volumes(inserted(cone).ops)[0]!;
    // The cone's half angle of 20° in gradians, which a factor taken for a degree's would make 22.2°.
    const gradian = String(Math.PI / 200);
    const gon = (factor: string) => added(swap(swap(cone, ANGLE, "( CONVERSION_BASED_UNIT('GRADIAN',#9400) NAMED_UNIT(*) PLANE_ANGLE_UNIT() )"), /(CONICAL_SURFACE\('',#\d+,10\.,)0\.349065850399/u, "$122.2222222222"), `#9400=${factor};\n#9401=( NAMED_UNIT(*) PLANE_ANGLE_UNIT() SI_UNIT($,.RADIAN.) );\n`);
    const complex = gon(`(MEASURE_WITH_UNIT(PLANE_ANGLE_MEASURE(${gradian}),#9401)PLANE_ANGLE_MEASURE_WITH_UNIT())`);
    const { ops, r } = inserted(complex);
    expect(volumes(ops)[0]).toBeCloseTo(radians, 4);
    expect(r.warnings).toEqual([]);
    expect(importOf(ops)["complex_unit_factors"]).toBe(true);
    expect(volumes(inserted(gon(`PLANE_ANGLE_MEASURE_WITH_UNIT(PLANE_ANGLE_MEASURE(${gradian}),#9401)`)).ops)[0]).toBeCloseTo(radians, 4);
  });

  it("says what complex_unit_factors must be", () => {
    const { ops, asset, r } = inserted(inches(block([1, 1, 1])));
    expect(refused(ops.execute("file.insert_step", { path: asset, complex_unit_factors: "yes" }, meta(ops, "no flag")), "BadParams").what).toContain("/complex_unit_factors");
    expect(refused(ops.execute("file.import_body", { path: asset, solid: 1, complex_unit_factors: 1 }, meta(ops, "no flag")), "BadParams").what).toContain("complex_unit_factors");
    refused(ops.amend(r.feature, { complex_unit_factors: "yes" }, meta(ops, "no flag")), "BadParams");
    refused(ops.amend(r.feature, { path: asset, complex_unit_factors: "yes", up: "y" }, meta(ops, "no flag")), "BadParams");
  });
});

describe("an import made before its file's units were read so", () => {
  const BLOCK = () => inches(block([2, 3, 4]));

  it("keeps its size when its log is replayed", () => {
    const { ops, asset } = inserted(BLOCK());
    expect(volumes(ops)[0]).toBeCloseTo(24 * INCH3, 5);
    // The log as a version before wrote it: the same steps without the mark.
    const log = structuredClone(ops.entries().map((e) => e.entry));
    for (const e of log) if (e.kind === "op") delete (e.params as Record<string, unknown>)["complex_unit_factors"];
    const fresh = PilotCadOps.fromEntries(kernel, solver, log, { assets: ops.assets });
    expect(fresh.getState().steps.every((s) => s.status === "ok")).toBe(true);
    expect(volumes(fresh)[0]).toBeCloseTo(24, 9);
    // Amended, it still does; and beside it the same file comes in at its real size.
    const step = landed(fresh, "file.insert_step")[0]!.stepId;
    must(fresh.amend(step, { up: "y" }, meta(fresh, "Y up")));
    must(fresh.amend(step, { name: "Older" }, meta(fresh, "its name")));
    must(fresh.execute("file.insert_step", { path: asset, name: "New" }, meta(fresh, "again")));
    expect(volumes(fresh).map((v) => Number(v.toFixed(5)))).toEqual([24, Number((24 * INCH3).toFixed(5))]);
  });

  it("gets its real size by an amend of the mark, and another file at its own", () => {
    const { ops, r } = inserted(BLOCK(), true);
    expect(volumes(ops)[0]).toBeCloseTo(24, 9);
    must(ops.amend(r.feature, { complex_unit_factors: true }, meta(ops, "its real size")));
    expect(volumes(ops)[0]).toBeCloseTo(24 * INCH3, 5);
    must(ops.amend(r.feature, { complex_unit_factors: false }, meta(ops, "back")));
    expect(volumes(ops)[0]).toBeCloseTo(24, 9);
    expect("complex_unit_factors" in importOf(ops)).toBe(false);
    const other = must(ops.addAsset(bytes(inches(block([2, 3, 5]))))).asset;
    const u = must(ops.amend(r.feature, { path: other }, meta(ops, "the next revision")));
    expect(volumes(ops)[0]).toBeCloseTo(30 * INCH3, 5);
    expect(u.link_update!.report[0]!.bodies).toEqual({ kept: ["Block"], new: [], gone: [] });
    const mm = must(ops.addAsset(bytes(block([2, 3, 5])))).asset;
    must(ops.amend(r.feature, { path: mm }, meta(ops, "in millimetres")));
    expect(volumes(ops)[0]).toBeCloseTo(30, 9);
    expect("complex_unit_factors" in importOf(ops)).toBe(false);
  });

  it("keeps its size in a copy, and as a body brought in by itself", () => {
    const ops = new PilotCadOps(kernel, solver), asset = must(ops.addAsset(bytes(BLOCK()))).asset;
    const holder = must(ops.component.create({ name: "Holder" }, meta(ops, "what is copied")));
    must(ops.execute("file.insert_step", { path: asset, complex_unit_factors: false }, meta(ops, "as an older version did")));
    must(ops.component.activateParent({}, meta(ops, "back")));
    must(ops.execute("component.paste_new", { component: holder.feature }, meta(ops, "a copy of its own")));
    expect(volumes(ops)).toEqual([expect.closeTo(24, 9), expect.closeTo(24, 9)]);
    const one = new PilotCadOps(kernel, solver);
    const [mm, inch] = [block([2, 3, 4]), BLOCK()].map((t) => must(one.addAsset(bytes(t))).asset);
    expect(inch).toBe(asset);
    const b = must(one.execute("file.import_body", { path: mm, solid: 1 }, meta(one, "one body")));
    expect(volumes(one)[0]).toBeCloseTo(24, 9);
    must(one.amend(b.feature, { path: inch }, meta(one, "in inches")));
    expect(volumes(one)[0]).toBeCloseTo(24 * INCH3, 5);
    must(one.amend(b.feature, { complex_unit_factors: false }, meta(one, "as it was read")));
    expect(volumes(one)[0]).toBeCloseTo(24, 9);
    must(one.amend(b.feature, { name: "Older" }, meta(one, "its name")));
    expect(volumes(one)[0]).toBeCloseTo(24, 9);
  });

  // Upstream's a_part_of_an_older_design_keeps_its_size_until_update_links: the same steps through the MCP server.
  it("is given its real size by component.update_links, unless keep_units", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nuocad-units-"));
    try {
      const file = path.join(dir, "block.step");
      fs.writeFileSync(file, BLOCK());
      const rt = await loadCadRuntime(), ctx = toolContext(rt);
      const stepFiles = nodeStepReader({ root: dir }), linkFiles = nodeLinkFiles({ root: dir, projectDir: dir });
      const tools = nuocadTools({ stepFiles, linkFiles, files: linkHandlers(linkFiles, stepFiles) });
      type Snap = { revision: number; bodies: { measures: { volume_mm3: number } }[] };
      const state = async () => (await callTool(tools, "get_state", {}, ctx)).structured as Snap;
      const size = async () => (await state()).bodies.map((b) => Number(b.measures.volume_mm3.toFixed(5)));
      const link = async () => ((await callTool(tools, "read", { id: "component.links" }, ctx)).structured as { value: { links: Record<string, unknown>[] } }).value.links[0]!;
      const update = async (params: Record<string, unknown> = {}) => await callTool(tools, "file", { id: "component.update_links", params }, ctx);
      const done = async (params: Record<string, unknown> = {}) => (await update(params)).structured as { updated: unknown[]; unchanged: unknown[]; failed: unknown[]; warnings: string[] };
      const REAL = Number((24 * INCH3).toFixed(5));
      expect((await callTool(tools, "execute", { id: "file.insert_step", params: { path: "block.step", complex_unit_factors: false }, intent: "as an older version did", expected_revision: (await state()).revision }, ctx)).isError).toBeFalsy();
      expect(await size()).toEqual([24]);
      expect(await link()).toMatchObject({ changed: false, older_units: true });
      const bad = await update({ keep_units: "yes" });
      expect(bad.isError).toBe(true);
      expect(JSON.stringify(bad.structured)).toContain("/keep_units");

      expect(await done({ keep_units: true })).toMatchObject({ updated: [], unchanged: [{ name: "block" }] });
      expect(await size()).toEqual([24]);
      const u = await done();
      expect(u).toMatchObject({ updated: [{ name: "block" }], unchanged: [], failed: [] });
      expect(u.warnings).toEqual([expect.stringMatching(/^block: its file's units are read .* take out a scale made to correct it$/u)]);
      expect(await size()).toEqual([REAL]);
      expect(await link()).not.toHaveProperty("older_units");
      expect(await done()).toMatchObject({ updated: [], unchanged: [{ name: "block" }], warnings: [] });
      must(rt.ops.undo(meta(rt.ops, "one step back")));
      expect(await size()).toEqual([24]);

      // Its file changed: with keep_units the change comes in at the size it was saved with, without at the real one.
      fs.writeFileSync(file, inches(block([2, 3, 5])));
      expect(await done({ keep_units: true })).toMatchObject({ updated: [{ name: "block" }], warnings: [] });
      expect(await size()).toEqual([30]);
      expect(await link()).toMatchObject({ older_units: true });
      // Relink reads another place, not another size.
      fs.renameSync(file, path.join(dir, "moved.step"));
      expect((await callTool(tools, "file", { id: "component.relink", params: { component: "block", path: "moved.step" } }, ctx)).isError).toBeFalsy();
      expect(await size()).toEqual([30]);
      fs.writeFileSync(path.join(dir, "moved.step"), inches(block([2, 3, 6])));
      expect((await done()).warnings).toHaveLength(1);
      expect(await size()).toEqual([Number((36 * INCH3).toFixed(5))]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps the steps built on it when its size changes, in one undo step", () => {
    const { ops, asset, r } = inserted(inches(block([40, 30, 20])), true, { link: { file: "/parts/block.step" } });
    const body = landed(ops, "file.import_body")[0]!.stepId;
    const face = ops.getState().steps.find((s) => s.stepId === body)!.topology!.faces.find((f) => f.normal?.[2] === 1)!.role;
    must(ops.execute("component.activate", { component: r.component }, meta(ops, "work in the import")));
    must(ops.sketch.create({ plane: { face: { step: body, role: face } } } as never, meta(ops, "on its top")));
    must(ops.sketch.circleCenter({ center: [10, 8], radius: 2 } as never, meta(ops, "a pocket")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 5, direction: "negative", operation: "cut", targets: ["Block"] } as never, meta(ops, "cut it")));
    const pocket = Math.PI * 4 * 5, was = volumes(ops)[0]!;
    expect(was).toBeCloseTo(24000 - pocket, 5);
    const next = must(ops.addAsset(bytes(inches(block([40, 30, 20.5]))))).asset;
    const u = must(ops.execute("component.apply_link_update", { updates: [{ step: r.feature, path: next }] }, meta(ops, "update")));
    expect(ops.getState().steps.filter((s) => s.status !== "ok")).toEqual([]);
    expect(volumes(ops)[0]).toBeCloseTo(24600 * INCH3 - pocket, 2);
    // The matching compares the real sizes: the block is kept, its top a little higher.
    expect(u.link_update!.report[0]).toMatchObject({ bodies: { kept: ["Block"], new: [], gone: [] }, conflicts: [] });
    must(ops.undo(meta(ops, "back")));
    expect(volumes(ops)[0]).toBeCloseTo(was, 9);
    expect(importOf(ops)["path"]).toBe(asset);
  });
});

describe("an assembly by its units' factors", () => {
  const assembly = (block: [number, number, number] = [2, 1, 1]) => stepOf((ops) => {
    box(ops, { p1: [4, 4], distance: 1, name: "Base" });
    must(ops.component.create({ name: "Bracket", transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 1] }, meta(ops, "the part")));
    box(ops, { p1: [block[0], block[1]], distance: block[2], name: "Block" });
    must(ops.component.activateParent({}, meta(ops, "back")));
    must(ops.occurrence.copy({ component: "Bracket", transform: [0, -1, 0, 10, 1, 0, 0, 0, 0, 0, 1, 1] }, meta(ops, "a second one")));
  });
  const placed = (ops: PilotCadOps) => ops.getState().occurrences!.map((o) => [o.transform[3], o.transform[11]].map((x) => Number(x!.toFixed(6))));
  const parts = (ops: PilotCadOps) => ops.getState().components!.map((c) => c.name).sort();

  it("scales shapes and placements alike", () => {
    const { ops, r } = inserted(inches(assembly()));
    expect(r.warnings).toEqual([]);
    expect(volumes(ops).map((v) => v / INCH3)).toEqual([expect.closeTo(16, 6), expect.closeTo(2, 6)]);
    expect(parts(ops)).toContain("Bracket");
    expect(placed(ops)).toEqual(expect.arrayContaining([[0, 25.4], [254, 25.4]]));
    // A unit under another name goes by its factor too.
    const named = inserted(inches(assembly(), PLAIN, "ZOLL")).ops;
    expect(placed(named)).toEqual(expect.arrayContaining([[0, 25.4], [254, 25.4]]));
  });

  it("keeps an older flat one flat, its bodies' steps kept", () => {
    const { ops, r } = inserted(inches(assembly()), true);
    const flat = parts(ops), steps = ops.getState().bodies.map((b) => b.step), count = steps.length;
    expect(flat).not.toContain("Bracket");
    const u = must(ops.execute("component.apply_link_update", { updates: [{ step: r.feature, path: must(ops.addAsset(bytes(inches(assembly([2, 1, 1.1]))))).asset }] }, meta(ops, "update")));
    expect(u.link_update!.warnings).toEqual([expect.stringContaining("take out a scale"), expect.stringContaining("insert the file again")]);
    expect(parts(ops)).toEqual(flat);
    expect(ops.getState().bodies.map((b) => b.step)).toEqual(steps);
    expect(volumes(ops).map((v) => v / INCH3)).toEqual([expect.closeTo(16, 5), ...Array.from({ length: count - 1 }, () => expect.closeTo(2.2, 5))]);
    expect(ops.getState().steps.every((s) => s.status === "ok")).toBe(true);
  });
});
