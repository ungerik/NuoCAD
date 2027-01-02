// A solidcraft design as a NuoCAD design (src/solidcraftImport/convert.ts): each feature becomes a step that can be edited, the
// solids come out as solidcraft has them, and what NuoCAD cannot build is told rather than dropped. bracket.sc is a file
// solidcraft wrote (tests/fixtures/solidcraft/README.md); the other designs are documents written here in its format.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { strToU8, zipSync } from "fflate";
import { afterEach, describe, expect, it } from "vitest";
import { callTool, nuocadTools, toolContext } from "../src/lib/mcp.js";
import { nodeFileHandlers } from "../src/mcp/files.js";
import { DesignOps } from "../src/ops/cadops.js";
import { loadCadRuntime } from "../src/runtime/load.js";
import { SOLVER_MAX_GROUP_UNKNOWNS } from "../src/sketch/drawing.js";
import { convertSolidcraft } from "../src/solidcraftImport/convert.js";
import { readSolidcraftFile } from "../src/solidcraftImport/file.js";
import { summaryOf, toldOf } from "../src/solidcraftImport/report.js";
import { sha256Bytes } from "../src/util/sha256.js";
import { box, converted, documentOf, type Json } from "./solidcraft-support.js";
import { kernel, solver } from "./support.js";

const BRACKET = path.resolve(import.meta.dirname, "fixtures/solidcraft/bracket.sc");
const bracket = () => new Uint8Array(fs.readFileSync(BRACKET));

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
});

describe("a design solidcraft saved", () => {
  it("comes out whole, with solidcraft's volumes", async () => {
    const { report, volumes } = await converted(bracket());
    expect(report).toEqual({ format: 102, name: "bracket", features: 7, converted: 7, left_out: [], changed: [] });
    expect(Object.keys(volumes)).toEqual(["Bracket", "Block"]);
    expect(volumes["Bracket"]).toBeCloseTo(22994.690350851266, 6);
    expect(volumes["Block"]).toBeCloseTo(495, 9);
  });

  it("keeps its parameters: changing one rebuilds the solid", async () => {
    const { ops } = await converted(bracket());
    const r = ops.execute("parameters.change", { name: "width", expression: "80 mm" }, { intent: "wider", expected_revision: ops.revision, operationId: "wider" });
    expect(r.ok).toBe(true);
    const at = kernel.take({ op: "measure", body: ops.displayBodies().find((b) => b.name === "Bracket")!.body }).bbox;
    // The extrude is the width, the flange's thickness a tenth of it.
    expect(at.min[1]).toBeCloseTo(-80, 6);
    expect(ops.displayBodies()).toHaveLength(2);
  });
});

describe("what bodies weigh", () => {
  it("takes over the mass a body is given and the bodies left out of the mass", async () => {
    const { ops, report } = await converted(documentOf([box(1, "Motor", [0, 0, 0], [10, 10, 10]), box(2, "Cable", [20, 0, 0], [10, 10, 10]), box(3, "Plate", [40, 0, 0], [10, 10, 10])], { massless_bodies: ["Cable"], body_masses: { Motor: 0.35, Cable: 2, Gone: 1 }, materials: { Plate: "Steel" } }));
    expect(report.left_out).toEqual([]);
    const r = ops.inspect.measure({});
    expect(r.ok && (r.value as unknown as { bodies: { name: string; mass_g: number }[] }).bodies.map((b) => [b.name, Number(b.mass_g.toFixed(6))])).toEqual([["Motor", 350], ["Cable", 0], ["Plate", 7.85]]);
  });
});

describe("what differs is told", () => {
  it("names a feature NuoCAD does not have, and what depends on it", async () => {
    const { report, volumes } = await converted(
      documentOf([
        box(1, "A", [0, 0, 0], [10, 10, 10]),
        { id: 2, type: "pyramid", name: "Tip", body_names: ["Tip"], operation: "new_body" },
        { id: 3, type: "combine", name: "Join", target: "A", tools: ["Tip"], operation: "join" },
        box(4, "Off", [50, 0, 0], [1, 1, 1], { suppressed: true }),
        box(5, "B", [30, 0, 0], [2, 3, 4]),
      ]),
    );
    expect(volumes).toEqual({ A: expect.closeTo(1000, 6), B: expect.closeTo(24, 6) });
    expect(report.converted).toBe(2);
    expect(report.left_out.map((x) => [x.feature, x.why])).toEqual([
      ["Tip", "NuoCAD has no pyramid yet"],
      ["Join", expect.stringContaining('"Tip", which is not in the design')],
      ["Box4", expect.stringContaining("suppressed")],
    ]);
    expect(summaryOf(report)).toBe("converted from solidcraft: 2 of its 5 features");
  });

  it("builds a cone, upside down too", async () => {
    const cone = (id: number, name: string, over: object) => ({ id, type: "cone", name, body_names: [name], operation: "new_body", base: ["0", "0", "0"], axis: [0, 0, 1], radius: "6", top_radius: "0", height: "10", ...over });
    const { report, volumes } = await converted(documentOf([cone(1, "Tip", {}), cone(2, "Blunt", { top_radius: "3", height: "-4", base: ["40", "0", "0"] })]));
    expect(report.left_out).toEqual([]);
    expect(volumes).toEqual({ Tip: expect.closeTo(120 * Math.PI, 6), Blunt: expect.closeTo(84 * Math.PI, 6) });
  });

  it("builds a wedge with its far face, and one turned about its corner", async () => {
    const turn = [[0, -1, 0, 0], [1, 0, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]];
    const wedge = (id: number, name: string, over: object) => ({ id, type: "wedge", name, body_names: [name], operation: "new_body", corner: ["0", "0", "0"], length: "40", width: "20", height: "15", top_x_min: "0", top_x_max: "0", top_z_min: "0", top_z_max: "15", ...over });
    const { report, volumes } = await converted(documentOf([wedge(1, "Prism", {}), wedge(2, "Turned", { corner: ["100", "0", "0"], turn })]));
    expect(report.left_out).toEqual([]);
    expect(volumes).toEqual({ Prism: expect.closeTo(6000, 6), Turned: expect.closeTo(6000, 6) });
  });

  it("survives a document of nonsense: every part is refused with a reason, none throws", async () => {
    const junk = [null, 7, "x", [], {}, { type: "__proto__" }, { type: "constructor", id: 1 }, { type: "extrude", id: 2, sketch: 99 }, { type: "sketch", id: 3, plane: { type: "custom" }, sketch: { points: "?", curves: [{ type: "line", a: -1, b: 1e9 }] } }, { type: "box", id: 4, corner: ["a", null, {}], length: "1/0", width: "(((", height: "w" }, { type: "fillet", id: 5, edges: [[Number.MAX_VALUE, 0, 0]], radius: "-1" }, { type: "pattern", id: 6, features: [4], pattern: { type: "rectangular", dir1: [0, 0, 0], count1: "1e99" } }] as Json[];
    const { report, volumes } = await converted(documentOf(junk, { params: [{ name: "a", expr: "b" }, { name: "b", expr: "a" }], components: [{ id: 1, parent: 1 }], occurrences: "none", appearances: { bodies: { x: 1 } }, canvases: [{}] }));
    expect(volumes).toEqual({});
    expect(report.converted).toBeLessThanOrEqual(1);
    for (const x of report.left_out) expect(x.why.length, x.feature).toBeGreaterThan(5);
  });

  it("tells an agent at most a hundred entries of each list, and how many more there are", () => {
    const entry = { feature: "F".repeat(1000), type: "pyramid", why: "NuoCAD has no pyramid yet" };
    const told = toldOf({ format: 102, name: "n", features: 250, converted: 0, left_out: Array.from({ length: 250 }, () => entry), changed: [] });
    expect(told.left_out).toHaveLength(100);
    expect(told.not_shown).toBe(150);
    expect(told.left_out[0]!.feature.length).toBe(400);
  });
});

describe("bodies are solidcraft's", () => {
  it("makes each piece of a body cut apart a body, named in solidcraft's order", async () => {
    // Read off solidcraft-cli at 0b976da3: a bar of 70 mm cut at 10, 30 and 50 mm.
    const slots = [10, 30, 50].map((x, i) => box(2 + i, `T${i}`, [x, -1, -1], [10, 12, 12]));
    const { ops, report } = await converted(documentOf([box(1, "Bar", [0, 0, 0], [70, 10, 10]), ...slots, { id: 5, type: "combine", name: "Cut", target: "Bar", tools: ["T0", "T1", "T2"], operation: "cut" }]));
    expect(ops.displayBodies().map((b) => [b.name, Math.round(kernel.take({ op: "measure", body: b.body }).bbox.min[0])])).toEqual([["Bar", 20], ["Bar (1)", 0], ["Bar (2)", 40], ["Bar (3)", 60]]);
    expect(report).toMatchObject({ left_out: [], changed: [] });
  });

  it("says which bodies solidcraft shows that are not here", async () => {
    const read = readSolidcraftFile(bracket());
    if (!read.ok) throw new Error(read.what);
    const report = await convertSolidcraft({ ...read.file, cache: { ...read.file.cache!, bodies: ["Bracket", "Block", "Lid"] } }, new DesignOps(kernel, solver), kernel);
    expect(report.changed).toEqual([{ feature: "The design", what: 'one of the 3 bodies solidcraft shows is not here: "Lid"' }]);
  });

  it("puts a component's bodies where its placement has them", async () => {
    const { ops, report } = await converted(
      documentOf([box(1, "Part", [0, 0, 0], [10, 10, 10], { component: 1 })], {
        components: [{ id: 1, name: "Arm", parent: 0 }],
        occurrences: [{ id: 1, component: 1, parent: 0, transform: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [100, 0, 0, 1]] }],
      }),
    );
    expect(report).toMatchObject({ left_out: [], changed: [] });
    const body = ops.displayBodies()[0]!;
    expect(ops.displayPlacements().first.get(body.component!)).toEqual([1, 0, 0, 100, 0, 1, 0, 0, 0, 0, 1, 0]);
  });
});

describe("a feature that cannot be read", () => {
  it("costs itself only, whatever stands for its number", async () => {
    const { report, volumes } = await converted(documentOf([{ id: { toString: null }, type: "sketch", name: "Odd", plane: { type: "origin", name: "XY" }, sketch: {} }, box(2, "B", [0, 0, 0], [1, 1, 1])]));
    expect(volumes).toEqual({ B: expect.closeTo(1, 9) });
    expect(report.left_out.map((l) => l.feature)).toEqual(["Odd"]);
  });

  it("leaves the bodies it would have changed as they are, with a name or without", async () => {
    const cut = { ...box(0, "C", [0, 0, 0], [1, 1, 1]), id: { toString: null }, operation: "cut", participants: ["A"] };
    const { report, volumes } = await converted(documentOf([box(1, "A", [0, 0, 0], [2, 2, 2]), { ...cut, name: "Cut" }, { ...cut, name: undefined }, box(3, "B", [9, 0, 0], [1, 1, 1])]));
    expect(volumes).toEqual({ A: expect.closeTo(8, 9), B: expect.closeTo(1, 9) });
    expect(report.left_out).toEqual(["Cut", "box"].map((feature) => ({ feature, type: "box", why: "the file is damaged there" })));
  });
});

describe("a sketch too large for the solver", () => {
  it("is drawn without its constraints, and what follows it is built", async () => {
    // A closed chain of short lines, more unknowns (two for each point) in one group than the solver takes.
    const n = SOLVER_MAX_GROUP_UNKNOWNS / 2 + 1, at = (i: number) => [50 * Math.cos((2 * Math.PI * i) / n), 50 * Math.sin((2 * Math.PI * i) / n)];
    const sketch = {
      points: [{ id: "origin", pos: [0, 0], fixed: true }, ...Array.from({ length: n }, (_, i) => ({ id: `p${i}`, pos: at(i), fixed: false }))],
      curves: Array.from({ length: n }, (_, i) => ({ id: `l${i}`, type: "line", a: i + 1, b: ((i + 1) % n) + 1, construction: false })),
      constraints: Array.from({ length: n - 1 }, (_, i) => ({ id: `k${i}`, type: "equal", a: i, b: i + 1 })),
    };
    const { report, volumes } = await converted(
      documentOf([
        { id: 1, type: "sketch", name: "Chain", plane: { type: "origin", name: "XY" }, sketch },
        { id: 2, type: "extrude", name: "Disc", sketch: 1, profiles: { type: "all" }, extent: { distance: "2", direction: "positive" }, operation: "new_body", body_names: ["Disc"] },
        box(3, "B", [200, 0, 0], [1, 1, 1]),
      ]),
    );
    expect(report.left_out).toEqual([]);
    expect(Object.keys(volumes)).toEqual(["Disc", "B"]);
    expect(volumes["Disc"]).toBeCloseTo((n / 2) * 2500 * Math.sin((2 * Math.PI) / n) * 2, 3);
    expect(report.changed).toEqual([{ feature: "Chain", what: expect.stringMatching(/^it is too large for NuoCAD's sketch solver: its 2000 constraints/) }]);
  });
});

describe("the runtime and the agents' file tool", () => {
  it("converts beside the open design, and opens what it converted as it replays", async () => {
    const rt = await loadCadRuntime();
    const before = rt.changeKey;
    const c = await rt.aside({ kind: "design.convert", bytes: bracket() })!;
    if (c.kind !== "design.converted" || !c.ok) throw new Error(JSON.stringify(c));
    expect(rt.changeKey, "the open design stands").toEqual(before);
    const steps = () => rt.ops.getState().steps.map(({ memoHit: _, ...s }) => s);
    expect(rt.handle({ kind: "open", log: c.log, assets: c.assets })).toMatchObject({ kind: "opened", ok: true, warnings: [] });
    const built = steps();
    expect(built.length).toBeGreaterThan(7);
    // Opened again it is replayed from the log.
    expect(rt.handle({ kind: "open", log: c.log, assets: c.assets })).toMatchObject({ kind: "opened", ok: true });
    expect(steps()).toEqual(built);
    expect(await rt.aside({ kind: "design.convert", bytes: strToU8("no design") })).toMatchObject({ kind: "design.converted", ok: false, error: { code: "BadParams" } });
  });

  it("leaves a design alone that was changed or opened while the file was converted", async () => {
    const rt = await loadCadRuntime();
    const convert = async () => {
      const c = await rt.aside({ kind: "design.convert", bytes: bracket() })!;
      if (c.kind !== "design.converted" || !c.ok) throw new Error(JSON.stringify(c));
      return c;
    };
    const conflict = { kind: "opened", ok: false, error: { code: "Conflict", sideEffects: "none" } };
    const first = await convert();
    expect(rt.ops.execute("component.create", { name: "Mine" }, { intent: "work", expected_revision: rt.ops.revision, operationId: "work" }).ok).toBe(true);
    expect(rt.handle({ kind: "open", log: first.log, assets: first.assets, over: first.over })).toMatchObject(conflict);
    expect(rt.ops.getState().components!.map((c) => c.name)).toContain("Mine");
    const second = await convert();
    // Another design, at the revision the first one had.
    rt.handle({ kind: "new" });
    expect(rt.handle({ kind: "open", log: second.log, assets: second.assets, over: second.over })).toMatchObject(conflict);
    const third = await convert();
    expect(rt.handle({ kind: "open", log: third.log, assets: third.assets, over: third.over })).toMatchObject({ kind: "opened", ok: true });
  });

  it("opens the design it built only with the files it was built from", async () => {
    const png = new Uint8Array(fs.readFileSync(path.resolve(import.meta.dirname, "fixtures/images/palette.png"))), name = `blobs/${sha256Bytes(png)}.png`;
    const rt = await loadCadRuntime();
    const c = await rt.aside({ kind: "design.convert", bytes: zipSync({ "document.json": documentOf([], { canvases: [{ name: "Plan", image_blob: name, plane: { type: "origin", name: "XY" } }] }), [name]: png }) })!;
    if (c.kind !== "design.converted" || !c.ok) throw new Error(JSON.stringify(c));
    expect(Object.keys(c.assets)).toHaveLength(1);
    // Without the picture the log is read as any other, which says that it is missing.
    expect(rt.handle({ kind: "open", log: c.log, assets: {} })).toMatchObject({ kind: "opened", ok: true, warnings: [expect.stringContaining("asset")] });
  });

  it("opens a .sc for an agent with the report, and never saves over it", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nuocad-solidcraft-"));
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    fs.writeFileSync(path.join(dir, "bracket.sc"), bracket());
    const ctx = toolContext(await loadCadRuntime());
    const files: (string | null)[] = [];
    const tools = nuocadTools({ files: nodeFileHandlers({ root: dir, file: null, project: null, onFile: (f) => files.push(f) }) });
    const call = async (id: string, params: Json) => (await callTool(tools, "file", { id, params }, ctx)).structured as Json;
    expect(await call("doc.open", { path: "bracket.sc" })).toEqual({ path: "bracket.sc", revision: expect.any(Number), warnings: [], converted: { from: "solidcraft/102", features: 7, converted: 7, left_out: [], changed: [] } });
    expect(files).toEqual([null]);
    expect(await call("file.save", {})).toMatchObject({ error: { what: expect.stringContaining("no file yet") } });
    expect(await call("file.save", { path: "bracket.nuocad" })).toMatchObject({ path: "bracket.nuocad" });
    expect(new Uint8Array(fs.readFileSync(path.join(dir, "bracket.sc"))), "the solidcraft file is as it was").toEqual(bracket());
    fs.writeFileSync(path.join(dir, "bad.sc"), bracket().subarray(0, 20_000));
    expect(await call("doc.open", { path: "bad.sc" })).toMatchObject({ error: { code: "BadParams" } });
  });
});
