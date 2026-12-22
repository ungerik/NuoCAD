// The bill of materials (step L5 of docs/plans/2026-11-18-extensions-mesh-assemblies.md): a component's part properties
// (component.metadata, component.metadata.set, component.create's bom_quantity and virtual) and assembly.bom, against
// upstream's oracle values (solidcraft crates/doc/src/bom_tests.rs and crates/engine/src/cmd/bom_tests.rs at b01cd951),
// each placement there a component of its own here: every component sits once in its parent until occurrences (A1).

import { describe, expect, it } from "vitest";
import { parseLog, serializeLog } from "../src/log/file.js";
import { bomCsv, bomList, csvQuoted, rowsJson, type BomDesign, type BomRequest } from "../src/ops/bom.js";
import { loadableCommands, loadedParamsError, PilotCadOps } from "../src/ops/cadops.js";
import type { ComponentState } from "../src/ops/components.js";
import { amount } from "../src/ops/partprops.js";
import { IDENTITY_FRAME } from "../src/geom/frame.js";
import { kernel, meta, must, refused, solver } from "./support.js";

function box(ops: PilotCadOps, name: string, x = 0): void {
  const sk = must(ops.sketch.create({ plane: "XY" }, meta(ops, "sketch"))).feature;
  must(ops.sketch.rectangleTwoPoint({ p0: [x, 0], p1: [x + 10, 10] }, meta(ops, "rect")));
  must(ops.sketch.finish({}, meta(ops, "finish")));
  must(ops.solid.extrude({ sketch: sk, distance: 3, name }, meta(ops, "extrude")));
}

function read<T = Record<string, unknown>>(ops: PilotCadOps, id: string, params: Record<string, unknown>): T {
  const r = ops.read(id, params);
  if (!r.ok) throw new Error(`${id}: ${r.error.what}`);
  return r.value as T;
}

type Row = { item: number | string; part_number: string; definition: string; count: number; bom_type: string; [k: string]: unknown };
const summary = (r: { rows: Row[] }) => r.rows.map((x) => [x.part_number, x.definition, x.count]);

// ---- a design built in memory, for the list's rules -------------------------------------------------------------------

/** Components placed once each: [name, parent name ("" = the design), bom_type?, part_number?, bom_quantity?]. */
function design(parts: readonly (readonly [string, string, string?, string?, string?])[], bodies: readonly string[] = []): BomDesign {
  const components = new Map<string, ComponentState>();
  for (const [name, parent, bomType, pn, qty] of parts) {
    const metadata: Record<string, unknown> = {};
    if (bomType) metadata["bom_type"] = bomType;
    if (pn) metadata["part_number"] = pn;
    if (qty) metadata["bom_quantity"] = qty;
    components.set(name, { id: name, name, parent: parent || "root", frame: IDENTITY_FRAME, metadata, properties: {} });
  }
  return { components, bodies: new Map(bodies.map((c, i) => [`B${i}`, { component: c }])), metadata: {}, rootName: "Untitled" };
}

const request = (r: Partial<BomRequest> = {}): BomRequest => ({ source: "root", view: "flat", group: "part_number", fold: false, purchasedContents: false, ...r });
/** Each row, followed by the rows under it: item, names, type, count and each (upstream bom_tests `rows`). */
const rows = (d: BomDesign, r: Partial<BomRequest> = {}) => {
  const out: [string, string, string, number, number][] = [];
  const walk = (list: ReturnType<typeof bomList>["rows"], at: number[]) => {
    for (const x of list) {
      out.push([[...at, x.item].join("."), x.names.join("; "), x.bomType, x.count, x.each]);
      walk(x.children, [...at, x.item]);
    }
  };
  walk(bomList(d, request(r)).rows, []);
  return out;
};

describe("assembly.bom's rules (upstream bom_tests at b01cd951)", () => {
  // Value: protects=upstream's row rules (grouping, types, views, folding) on a component tree; fails_when=a rule of
  // classify, the grouping by part number or the kits drifts from upstream's; why_new=L5 ports assembly.bom;
  // seam=src/ops/bom.ts bomList; no_claim=several placements of one component (A1).
  it("lists one part as one row, and nothing for an empty assembly", () => {
    expect(bomList(design([]), request()).rows).toEqual([]);
    for (const view of ["flat", "top", "all"] as const) {
      expect(rows(design([["Part", ""]]), { view })).toEqual([["1", "Part", "normal", 1, 1]]);
      expect(bomList(design([["Part", ""]]), request({ source: "Part", view })).rows).toEqual([]);
    }
  });

  it("gathers a part number, and tells one counted as two types apart", () => {
    // upstream a_row_is_named_by_its_lowest_member_not_by_its_part_number: two definitions of P are one row.
    const one = bomList(design([["A", "", "", "P"], ["B", "", "", "P"]]), request());
    expect(one.rows.map((r) => [r.partNumber, r.components, r.count])).toEqual([["P", ["A", "B"], 2]]);
    // upstream one_part_number_counted_as_two_types_is_two_rows (without its second placement): one part number, two
    // rows; rows of one part number in order of their names.
    for (const view of ["flat", "top", "all"] as const) {
      expect(rows(design([["Made", "", "normal", "P"], ["Bought", "", "purchased", "P"]]), { view })).toEqual([["1", "Bought", "purchased", 1, 1], ["2", "Made", "normal", 1, 1]]);
    }
    // group_by definition: each its own row.
    expect(rows(design([["A", "", "", "P"], ["B", "", "", "P"]]), { group: "definition" })).toEqual([["1", "A", "normal", 1, 1], ["2", "B", "normal", 1, 1]]);
  });

  it("promotes a phantom's contents and counts a reference nowhere", () => {
    // upstream a_phantom_in_a_phantom_promotes_what_it_holds_into_the_level_it_sits_in, one placement each.
    const phantoms = design([["Kit", "", "phantom"], ["Set", "Kit", "phantom"], ["Screw", "Set", "", "S-1"], ["Screw 2", "", "", "S-1"]]);
    for (const view of ["flat", "top", "all"] as const) expect(rows(phantoms, { view })).toEqual([["1", "Screw; Screw 2", "normal", 2, 2]]);
    // upstream a_reference_counts_nowhere_and_its_own_list_lists_what_it_holds.
    const fixture = design([["Fixture", "", "reference"], ["Pin", "Fixture"]]);
    for (const view of ["flat", "top", "all"] as const) {
      const list = bomList(fixture, request({ view }));
      expect([list.rows.length, list.totalOccurrences]).toEqual([0, 0]);
      expect(rows(fixture, { source: "Fixture", view })).toEqual([["1", "Pin", "normal", 1, 1]]);
    }
  });

  it("lists a folded part's contents as parts only lists them", () => {
    // upstream what_a_folded_part_holds_is_listed_as_parts_only_lists_it: the shaft placed twice is two components of SH-1.
    const d = design([["Machine", "", "", "M-1"], ["Gearbox", "Machine", "", "GB-1"], ["Shaft", "Gearbox", "", "SH-1"], ["Shaft2", "Gearbox", "", "SH-1"], ["Pin", "Gearbox"]]);
    for (const view of ["flat", "top"] as const) {
      expect(rows(d, { view, fold: true })).toEqual([["1", "Machine", "normal", 1, 1], ["1.1", "Shaft; Shaft2", "normal", 2, 2], ["1.2", "Pin", "normal", 1, 1]]);
    }
    expect(rows(d, { view: "all", fold: true })).toEqual([["1", "Machine", "normal", 1, 1], ["1.1", "Gearbox", "normal", 1, 1], ["1.1.1", "Shaft; Shaft2", "normal", 2, 2], ["1.1.2", "Pin", "normal", 1, 1]]);
  });

  it("treats purchased and inseparable parts as upstream's mixed() fixture does", () => {
    const mixed = design([
      ["Bolt", "", "purchased"], ["Nut", "Bolt"], ["Frame", "", "inseparable"], ["Plate", "Frame"], ["Clip", "Frame", "purchased"],
      ["Weld kit", "Frame", "phantom"], ["Rivet", "Weld kit"], ["Insert", "Weld kit", "purchased"], ["Fixture", "", "reference"],
      ["Pin", "Fixture"], ["Set", "", "phantom"], ["Screw", "Set"], ["Sub", "", "normal", "SUB-1"], ["Washer", "Sub"],
    ]);
    // Parts only: a purchased part is one row, an inseparable one a row with its purchased parts listed beside it, a phantom
    // promotes, a reference counts nowhere, a subassembly without bodies is listed through its parts. Numbered rows first.
    expect(rows(mixed).map((r) => r[1])).toEqual(["Bolt", "Clip", "Frame", "Insert", "Screw", "Washer"]);
    // The first level: each direct placement that counts, the phantom's screw promoted.
    expect(rows(mixed, { view: "top" }).map((r) => r[1])).toEqual(["Sub", "Bolt", "Frame", "Screw"]);
    // All levels: the subassembly's washer under it; a purchased part's contents only when asked.
    expect(rows(mixed, { view: "all" }).map((r) => r[0] + " " + r[1])).toEqual(["1 Sub", "1.1 Washer", "2 Bolt", "3 Frame", "4 Screw"]);
    expect(rows(mixed, { view: "all", purchasedContents: true }).map((r) => r[0] + " " + r[1])).toEqual(["1 Sub", "1.1 Washer", "2 Bolt", "2.1 Nut", "3 Frame", "4 Screw"]);
  });

  it("adds up quantities as pieces or lengths (upstream a_rows_quantity_adds_up_its_placements)", () => {
    const d = design([
      ["Cable", "", "", "C-1", "2.5 m"], ["Cable 2", "", "", "C-1", "2.5 m"], ["Cable 3", "", "", "C-1", "2.5 m"],
      ["Pack", "", "", "PK", "4"], ["Plate", ""], ["Hose", "", "", "H-1", "500 mm"], ["Hose B", "", "", "H-1"],
      ["Box", "", "", "K-1", "4"], ["Loose", "", "", "K-1"],
    ]);
    const q = Object.fromEntries(bomList(d, request()).rows.map((r) => [r.names.join("; "), r.quantity]));
    expect(q["Cable; Cable 2; Cable 3"]).toEqual({ kind: "length", value: 7500 });
    expect(q["Pack"]).toEqual({ kind: "pieces", value: 4 });
    expect(q["Plate"]).toEqual({ kind: "count" });
    expect(q["Hose; Hose B"]).toEqual({ kind: "unknown", why: "mixed" });
    expect(q["Box; Loose"]).toEqual({ kind: "pieces", value: 5 });
  });

  it("evaluates a quantity as pieces or a length (upstream a_quantity_is_pieces_or_a_length, without parameters)", () => {
    expect(amount("4")).toEqual({ pieces: 4 });
    expect(amount("3 * 4")).toEqual({ pieces: 12 });
    expect(amount("2.5 m")).toEqual({ length: 2500 });
    expect(amount("10 in")).toEqual({ length: 254 });
    expect(amount("2 * 100 mm + 50")).toEqual({ length: 250 });
    const why = (t: string) => ("error" in amount(t) ? (amount(t) as { error: string }).error : "");
    expect(why("90 deg")).toContain("a number of pieces or a length");
    expect(why("10 mm * 10 mm")).toContain("not supported yet: area");
    for (const t of ["50 g", "0.5 kg", "2 lb", "500 ml", "1 mm * 1 mm * 1 mm"]) expect(why(t), t).toContain("not supported yet: mass and volume");
    for (const t of ["0", "-1", "-2 m", "1e9 + 1", "1001 km"]) expect(why(t), t).toContain("above 0");
    expect(amount("1e9")).toEqual({ pieces: 1e9 });
    expect(why("cable_length")).toContain("unknown parameter `cable_length`");
    expect(why("") && why("2 *")).toBeTruthy();
  });

  it("guards a CSV field a spreadsheet would run as a formula, but not a plain number", () => {
    expect(csvQuoted("=SUM(A1)")).toBe(`"'=SUM(A1)"`);
    expect(csvQuoted(" +1")).toBe(`"' +1"`);
    expect(csvQuoted("-5")).toBe(`"-5"`);
    expect(csvQuoted('say "hi"')).toBe(`"say ""hi"""`);
    const csv = bomCsv(bomList(design([["Sub", "", "", "SUB-1"], ["Washer", "Sub", "", "", "4"]]), request({ view: "all" })));
    expect(csv.split("\n")).toEqual([
      `"item","part_number","description","revision","count","definition","material","quantity","finish"`,
      `"1","SUB-1","","","1","Sub","","",""`,
      `"1.1","","","","1","Washer","","4",""`,
      "",
    ]);
  });

  // Value: protects=upstream's name_materials for a row that stands for an assembly: the static material its parts
  // share, none when they differ, a phantom's contents read through it and a reference left out; and a quantity's JSON
  // and CSV fields (a length in mm, a mixed row as unknown); fails_when=madeOf stops walking a subassembly (the hinge row
  // loses "steel"), joins differing materials into one row, takes a phantom's or a reference's own material, or a
  // length's unit or the mixed marker drops out of the row; why_new=only typed-in materials and quantity kinds (not their
  // row fields) were covered; seam=src/ops/bom.ts bomList, rowsJson, bomCsv; no_claim=bodies' physical materials
  // (material.* is not ported).
  it("names an assembly row's material from what it holds, and writes a quantity's unit", () => {
    const tree = (parts: readonly (readonly [string, string, Record<string, unknown>])[], bodies: readonly string[]): BomDesign => {
      const components = new Map<string, ComponentState>();
      for (const [name, parent, metadata] of parts) components.set(name, { id: name, name, parent: parent || "root", frame: IDENTITY_FRAME, metadata, properties: {} });
      return { components, bodies: new Map(bodies.map((c, i) => [`B${i}`, { component: c }])), metadata: {}, rootName: "Untitled" };
    };
    const top = (d: BomDesign) => rowsJson(bomList(d, request({ view: "top" })), "top").map((r) => [r["definition"], r["material"], r["static"]]);
    expect(top(tree([["Hinge", "", {}], ["Pin", "Hinge", { material: "steel" }], ["Leaf", "Hinge", { material: "steel" }]], ["Pin", "Leaf"]))).toEqual([["Hinge", "steel", undefined]]);
    expect(top(tree([["Hinge", "", {}], ["Pin", "Hinge", { material: "steel" }], ["Leaf", "Hinge", { material: "brass" }]], ["Pin", "Leaf"]))).toEqual([["Hinge", "", undefined]]);
    expect(top(tree([["Hinge", "", {}], ["Kit", "Hinge", { bom_type: "phantom", material: "plastic" }], ["Pin", "Kit", { material: "steel" }]], ["Pin"]))).toEqual([["Hinge", "steel", undefined]]);
    expect(top(tree([["Hinge", "", {}], ["Pin", "Hinge", { material: "steel" }], ["Jig", "Hinge", { bom_type: "reference", material: "wood" }]], ["Pin", "Jig"]))).toEqual([["Hinge", "steel", undefined]]);
    // A length is written in mm; a row of pieces and a length is unknown, with no quantity.
    const cables = design([["Cable", "", "", "C-1", "2 m"], ["Mix", "", "", "M-1", "2"], ["Mix 2", "", "", "M-1", "1 m"]]);
    const list = bomList(cables, request());
    expect(rowsJson(list, "flat").map((r) => [r["part_number"], r["quantity"], r["quantity_unit"], r["quantity_unknown"]])).toEqual([["C-1", 2000, "mm", undefined], ["M-1", null, undefined, "mixed"]]);
    expect(bomCsv(list).split("\n").slice(1, 3).map((l) => l.split(",")[7])).toEqual([`"2000 mm"`, `""`]);
  });
});

// ---- the commands, as an agent calls them -----------------------------------------------------------------------------

describe("component.metadata and component.metadata.set", () => {
  // Value: protects=a component's part properties as one logged step each that replays, undoes and reads back, with
  // upstream's checks; fails_when=a call lands without its step, a step records more than it changed, a replay or an undo
  // loses a property, or a refused key lands; why_new=L5 ports component.metadata(.set); seam=cadops.ts
  // setComponentMetadata, replay.ts runComponentStep, partprops.ts; no_claim=linked components (A3).
  it("sets, reads, records only the change, and undoes and replays", () => {
    const ops = new PilotCadOps(kernel, solver);
    const plate = must(ops.component.create({ name: "Plate" }, meta(ops, "plate"))).component!;
    const r = must(ops.component.metadataSet({ component: "Plate", part_number: "PL-100", description: "Plate, 3 mm", revision: "B", properties: { finish: "zinc" } }, meta(ops, "props")));
    expect(r.part).toEqual({ component: plate, metadata: { description: "Plate, 3 mm", part_number: "PL-100", revision: "B" }, properties: { finish: "zinc" }, changed_properties: ["part_number", "description", "revision", "properties.finish"] });
    expect(r.changed?.part_properties).toEqual({ [plate]: ["description", "part_number", "properties.finish", "revision"] });
    const step = ops.entries().at(-1)!.entry;
    expect(step.kind === "op" && step.params).toEqual({ component: plate, values: { part_number: "PL-100", description: "Plate, 3 mm", revision: "B" }, properties: { finish: "zinc" } });
    // The same values again change nothing and append nothing (upstream: only a real change touches the design).
    const rev = ops.revision;
    must(ops.component.metadataSet({ component: plate, values: { part_number: "PL-100" } }, meta(ops, "same")));
    expect(ops.revision).toBe(rev);
    // Empty text removes; the step records it as null.
    must(ops.component.metadataSet({ component: plate, revision: "" }, meta(ops, "clear rev")));
    const m = read(ops, "component.metadata", { component: "Plate" });
    expect(m).toMatchObject({ component: plate, name: "Plate", part_number: "PL-100", description: "Plate, 3 mm", revision: null, material: null, finish: null, bom_type: "normal", bom_quantity: null, virtual: false, properties: { finish: "zinc" } });
    must(ops.undo(meta(ops, "undo")));
    expect(read(ops, "component.metadata", { component: plate })).toMatchObject({ revision: "B" });
    must(ops.redo(meta(ops, "redo")));
    // Saved and opened again: the same properties.
    const text = serializeLog(ops.entries(), "2026-12-20T00:00:00.000Z");
    const parsed = parseLog(text, loadableCommands(), loadedParamsError);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const again = PilotCadOps.fromEntries(kernel, solver, parsed.log.entries.map((e) => e.entry));
    expect(again.getState().components).toEqual(ops.getState().components);
    // The root is the design: its properties are document.metadata's.
    must(ops.document.metadataSet({ key: "part_number", value: "ASM-1" }, meta(ops, "design pn")));
    expect(read(ops, "component.metadata", { component: 0 })).toMatchObject({ component: "root", part_number: "ASM-1", properties: {} });
    expect(read(ops, "component.metadata", { component: "root" })).not.toHaveProperty("bom_type");
  });

  it("refuses what upstream refuses, and what NuoCAD lacks, naming why", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.component.create({ name: "A" }, meta(ops, "a")));
    const why = (p: Record<string, unknown>) => refused(ops.component.metadataSet(p, meta(ops, "x")), "BadParams").what;
    expect(why({ component: "root", part_number: "X" })).toContain("document.metadata.set");
    expect(why({ component: "A" })).toContain("give part_number, description, revision");
    expect(why({ component: "A", bom_type: "bought" })).toContain("is one of normal, phantom, reference, purchased, inseparable");
    expect(why({ component: "A", virtual: "yes" })).toContain("true or false");
    expect(why({ component: "A", bom_quantity: "2 * span" })).toContain("unknown parameter `span`");
    expect(why({ component: "A", values: { cache_level: 6 } })).toContain("design only");
    expect(why({ component: "A", values: { colour: "red" } })).toContain("is not a part property");
    expect(why({ component: "A", part_number_expression: "'A-' + n" })).toContain("parameters");
    expect(why({ component: "A", name_split: { separator: "-" } })).toContain("drawings");
    expect(why({ component: "A", properties: { "": "x" } })).toContain("property name");
    // A name a plain record answers to through its prototype would log a step that stores nothing (JSON keeps it as an
    // own key): refused.
    expect(why({ component: "A", properties: JSON.parse('{"__proto__":"x"}') as Record<string, unknown> })).toContain("is reserved");
    expect(why({ component: "A", properties: { constructor: "x" } })).toContain("is reserved");
    expect(why({ component: "nope", part_number: "X" })).toContain("no component");
    // An amend of a property step is refused: change the properties with another call.
    const step = must(ops.component.metadataSet({ component: "A", part_number: "X" }, meta(ops, "pn"))).feature;
    expect(ops.amend(step, { values: { part_number: "Y" } }, meta(ops, "amend")).ok).toBe(false);
  });

  it("takes bom_quantity and virtual on create, and keeps a virtual component empty", () => {
    const ops = new PilotCadOps(kernel, solver);
    const grease = must(ops.component.create({ name: "Grease", virtual: true, bom_quantity: "5" }, meta(ops, "grease")));
    expect(ops.activeComponent).toBe("root");
    expect(read(ops, "component.metadata", { component: "Grease" })).toMatchObject({ virtual: true, bom_quantity: "5" });
    const why = (r: ReturnType<PilotCadOps["component"]["create"]>) => refused(r, "BadParams").what;
    expect(why(ops.component.activate({ component: "Grease" }, meta(ops, "activate")))).toContain("virtual component can't be the active component");
    expect(why(ops.component.create({ name: "In", parent: "Grease" }, meta(ops, "in")))).toContain("`Grease` is a virtual component");
    expect(why(ops.component.create({ name: "V", virtual: true, activate: true }, meta(ops, "v")))).toContain("can't be the active component");
    box(ops, "Plate");
    expect(why(ops.component.moveBodies({ bodies: ["Plate"], component: grease.component }, meta(ops, "move")))).toContain("virtual component");
    // A component that holds a body can't become virtual; nor can the active one.
    const part = must(ops.component.create({ name: "Part" }, meta(ops, "part"))).component!;
    expect(why(ops.component.metadataSet({ component: part, virtual: true }, meta(ops, "v")))).toContain("the active component can't be virtual");
    box(ops, "Body", 20);
    must(ops.component.activate({ component: "root" }, meta(ops, "root")));
    expect(why(ops.component.metadataSet({ component: part, virtual: true }, meta(ops, "v")))).toContain("can't hold bodies");
    // Nor can one holding only a canvas (upstream virtual_holding counts every step it owns): a sketch framed on the
    // canvas would land in it.
    const board = must(ops.component.create({ name: "Board", activate: true }, meta(ops, "board"))).component!;
    const picture = must(ops.addAsset(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 40, 0, 0, 0, 20, 8, 6, 0, 0, 0, 0, 0, 0, 0]))).asset;
    must(ops.execute("canvas.insert", { path: picture, plane: "XY", width: 40 }, meta(ops, "a picture")));
    must(ops.component.activate({ component: "root" }, meta(ops, "root again")));
    expect(why(ops.component.metadataSet({ component: board, virtual: true }, meta(ops, "v")))).toContain("can't hold bodies");
    // Nor can one holding only a construction plane, which a sketch could be laid on.
    const shelf = must(ops.component.create({ name: "Shelf", activate: true }, meta(ops, "shelf"))).component!;
    const held = must(ops.execute("construct.plane.offset", { base: "XY", offset: 5 }, meta(ops, "a plane"))).feature;
    must(ops.component.activate({ component: "root" }, meta(ops, "root once more")));
    expect(why(ops.component.metadataSet({ component: shelf, virtual: true }, meta(ops, "v")))).toContain("construction planes");
    must(ops.retract(held, meta(ops, "no plane")));
    must(ops.component.metadataSet({ component: shelf, virtual: true }, meta(ops, "shelf virtual")));
    // What it once held doesn't count, nor do its own rename and property steps: a deleted canvas, a deleted child.
    must(ops.execute("canvas.delete", { canvas: ops.getState().canvases.find((c) => c.component === board)!.id }, meta(ops, "no picture")));
    must(ops.component.metadataSet({ component: board, virtual: true }, meta(ops, "board virtual")));
    const label = must(ops.component.create({ name: "Tag", activate: false }, meta(ops, "tag"))).component!;
    must(ops.component.create({ name: "Inner", parent: label, activate: false }, meta(ops, "inner")));
    must(ops.component.delete({ component: "Inner" }, meta(ops, "no inner")));
    must(ops.component.rename({ component: label, name: "Tag 2" }, meta(ops, "rename tag")));
    must(ops.component.metadataSet({ component: label, part_number: "T-1" }, meta(ops, "tag number")));
    must(ops.component.metadataSet({ component: label, virtual: true }, meta(ops, "tag virtual")));
  });

  // Value: protects=a virtual component never stays the active one, however it became virtual; fails_when=a redo that
  // makes the active component virtual again, or another session's active component (runtime.ts syncs it with
  // setActiveComponent) made virtual meanwhile, leaves it active, so the next sketch lands in a component that holds no
  // geometry; why_new=L5 virtual components; seam=cadops.ts setActiveComponent and the commit's active fallback;
  // no_claim=a retract that refills a virtual component.
  it("never leaves a virtual component active, after a redo or from another session", () => {
    const ops = new PilotCadOps(kernel, solver);
    const label = must(ops.component.create({ name: "Label", activate: false }, meta(ops, "label"))).component!;
    must(ops.component.metadataSet({ component: label, virtual: true }, meta(ops, "virtual")));
    must(ops.undo(meta(ops, "undo")));
    must(ops.component.activate({ component: label }, meta(ops, "activate")));
    expect(ops.activeComponent).toBe(label);
    must(ops.redo(meta(ops, "redo")));
    expect(ops.activeComponent).toBe("root");
    // Another session still names it: the sync falls back to the design.
    ops.setActiveComponent(label);
    expect(ops.activeComponent).toBe("root");
  });

  // Value: protects=a component's free properties have the part properties' limits (256 names, 256 KiB), and a call may
  // still shrink them once past; fails_when=free properties grow without a byte limit, or a removal is refused while past
  // the cap; why_new=L5 free properties; seam=partprops.ts componentMetadataCall; no_claim=upstream's exact message.
  // Value: protects=the part-only keys of component.create can't be changed by an amend (live or in a loaded file), and
  // component.move_features can't fill a virtual component; fails_when=the amend guard goes, so an amend makes a
  // component that holds bodies virtual (skipping component.metadata.set's holds check), or the virtual guard is dropped
  // from move_features and a sketch and its body land in a component that holds no geometry; why_new=the create-time
  // and move_bodies guards were covered, the amend and move_features ones were not; seam=cadops.ts amend checks,
  // loadedParamsError, moveFeaturesComponent's virtualRefusal; no_claim=a retract that refills a virtual component.
  it("refuses an amend of a create's bom_quantity or virtual, and features moved into a virtual component", () => {
    const ops = new PilotCadOps(kernel, solver);
    const part = must(ops.component.create({ name: "Part" }, meta(ops, "part")));
    box(ops, "Body");
    expect(refused(ops.amend(part.feature, { virtual: true }, meta(ops, "amend virtual")), "BadParams").what).toContain("component.metadata.set");
    expect(refused(ops.amend(part.feature, { bom_quantity: "3" }, meta(ops, "amend quantity")), "BadParams").what).toContain("component.metadata.set");
    expect(loadedParamsError("component.create", { name: "Part", virtual: true }, { virtual: true })).toMatch(/component\.metadata\.set/);
    expect(loadedParamsError("component.create", { name: "Part", bom_quantity: "3" }, { bom_quantity: "3" })).toMatch(/component\.metadata\.set/);
    expect(read(ops, "component.metadata", { component: "Part" })).toMatchObject({ virtual: false, bom_quantity: null });
    must(ops.component.activate({ component: "root" }, meta(ops, "root")));
    const label = must(ops.component.create({ name: "Label", virtual: true }, meta(ops, "label"))).component!;
    const sk = must(ops.sketch.create({ plane: "XY" }, meta(ops, "sketch"))).feature;
    must(ops.sketch.rectangleTwoPoint({ p0: [40, 0], p1: [50, 10] }, meta(ops, "rect")));
    must(ops.sketch.finish({}, meta(ops, "finish")));
    const ex = must(ops.solid.extrude({ sketch: sk, distance: 3, name: "Tag" }, meta(ops, "extrude"))).feature;
    const rev = ops.revision;
    expect(refused(ops.component.moveFeatures({ features: [sk, ex], component: label }, meta(ops, "move")), "BadParams").what).toContain("`Label` is a virtual component");
    expect(ops.revision).toBe(rev);
  });

  // Value: protects=upstream's `property` rule that a free property's number or true/false is saved as text, and that a
  // direct key (part_number) wins over the same key in `values`; fails_when=a number is saved as a number (a BOM row's
  // properties and the CSV then hold a non-string), or `values` overrides the direct key; why_new=only text properties
  // and one source per key were exercised; seam=partprops.ts callEntries and propertyValue; no_claim=upstream's float
  // formatting of a number like 1e21.
  it("saves a free property's number or true/false as text, and a direct key over `values`", () => {
    const ops = new PilotCadOps(kernel, solver);
    const a = must(ops.component.create({ name: "A" }, meta(ops, "a"))).component!;
    const r = must(ops.component.metadataSet({ component: a, values: { part_number: "FROM-VALUES" }, part_number: "DIRECT", properties: { qty: 4, coated: true, pitch: 0.5 } }, meta(ops, "mixed")));
    expect(r.part).toMatchObject({ metadata: { part_number: "DIRECT" }, properties: { coated: "true", pitch: "0.5", qty: "4" } });
    const step = ops.entries().at(-1)!.entry;
    expect(step.kind === "op" && step.params).toEqual({ component: a, values: { part_number: "DIRECT" }, properties: { qty: "4", coated: "true", pitch: "0.5" } });
    expect(read<{ rows: Row[] }>(ops, "assembly.bom", {}).rows[0]!["properties"]).toEqual({ coated: "true", pitch: "0.5", qty: "4" });
    expect(refused(ops.component.metadataSet({ component: a, properties: { qty: [4] } }, meta(ops, "a list")), "BadParams").what).toContain("takes text");
  });

  it("limits a component's free properties by names and bytes", () => {
    const ops = new PilotCadOps(kernel, solver);
    const a = must(ops.component.create({ name: "A" }, meta(ops, "a"))).component!;
    const big = "x".repeat(200 * 1024);
    must(ops.component.metadataSet({ component: a, properties: { notes: big } }, meta(ops, "big")));
    expect(refused(ops.component.metadataSet({ component: a, properties: { more: big } }, meta(ops, "more")), "BadParams").what).toContain("256 KiB");
    must(ops.component.metadataSet({ component: a, properties: { notes: null } }, meta(ops, "shrink")));
  });
});

describe("assembly.bom as an agent calls it", () => {
  // Value: protects=upstream's command-level oracle (flat counts parts through subassemblies, top counts children, one
  // subassembly's own list), the CSV and JSON text, and the refusals; fails_when=the read changes the design, a row's
  // fields or totals drift from upstream's, or mass or a path is accepted; why_new=L5 ports assembly.bom;
  // seam=src/ops/commands/assembly.bom.ts; no_claim=a plate placed three times (A1): here three plate components.
  it("lists flat, top and one subassembly (upstream flat_counts_parts_through_subassemblies_and_top_counts_children)", () => {
    const ops = new PilotCadOps(kernel, solver);
    for (const [i, name] of ["Plate", "Plate 2", "Plate 3"].entries()) {
      must(ops.component.create({ name, parent: "root" }, meta(ops, name)));
      box(ops, `${name} body`, i * 20);
      must(ops.component.metadataSet({ component: name, part_number: "PL-100", description: "Plate, 3 mm", revision: "B" }, meta(ops, "pn")));
    }
    for (const hinge of ["Hinge", "Hinge 2"]) {
      must(ops.component.create({ name: hinge, parent: "root", activate: false }, meta(ops, hinge)));
      must(ops.component.create({ name: `${hinge} pin`, parent: hinge }, meta(ops, "pin")));
      box(ops, `${hinge} pin body`, 80);
      must(ops.component.metadataSet({ component: `${hinge} pin`, part_number: "PN-040", description: "Pin 4 x 30", properties: { finish: "zinc" } }, meta(ops, "pin pn")));
    }
    const rev = ops.revision;
    const flat = read<{ rows: Row[]; total_occurrences: number }>(ops, "assembly.bom", {});
    expect(summary(flat)).toEqual([["PL-100", "Plate; Plate 2; Plate 3", 3], ["PN-040", "Hinge pin; Hinge 2 pin", 2]]);
    expect(flat.total_occurrences).toBe(5);
    expect(flat.rows[0]).toMatchObject({ item: 1, description: "Plate, 3 mm", revision: "B", bom_type: "normal", material: "", finish: "" });
    expect(flat.rows[1]).toMatchObject({ properties: { finish: "zinc" }, finish: "zinc" });
    const top = read<{ rows: Row[]; total_occurrences: number }>(ops, "assembly.bom", { levels: "top" });
    expect(summary(top)).toEqual([["PL-100", "Plate; Plate 2; Plate 3", 3], ["", "Hinge", 1], ["", "Hinge 2", 1]]);
    expect(top.total_occurrences).toBe(5);
    expect(summary(read(ops, "assembly.bom", { component: "Hinge" }))).toEqual([["PN-040", "Hinge pin", 1]]);
    expect(ops.revision).toBe(rev);
    // As CSV and JSON text, for the app to save.
    const csv = read<{ text: string; format: string }>(ops, "assembly.bom", { format: "csv" });
    expect(csv.text.split("\n")[1]).toBe(`"1","PL-100","Plate, 3 mm","B","3","Plate; Plate 2; Plate 3","","","",`.replace(/,$/, ""));
    const json = JSON.parse(read<{ text: string }>(ops, "assembly.bom", { format: "json" }).text);
    expect(json.total_occurrences).toBe(5);
    // A static material names the rows.
    must(ops.component.metadataSet({ component: "Plate", material: "5052-H32, 3 mm" }, meta(ops, "mat")));
    expect(read<{ rows: Row[] }>(ops, "assembly.bom", {}).rows[0]).toMatchObject({ material: "5052-H32, 3 mm", static: ["material"] });
    // What NuoCAD lacks is refused.
    expect(ops.read("assembly.bom", { mass: true }).ok).toBe(false);
    expect(ops.read("assembly.bom", { path: "/tmp/bom.csv" }).ok).toBe(false);
    expect(ops.read("assembly.bom", { levels: "deep" }).ok).toBe(false);
  });

  it("lists a design that is one part as one row of its own properties", () => {
    const ops = new PilotCadOps(kernel, solver);
    box(ops, "Bracket");
    must(ops.document.metadataSet({ values: { part_number: "BR-1", description: "Bracket" } }, meta(ops, "pn")));
    const bom = read<{ rows: Row[] }>(ops, "assembly.bom", {});
    expect(bom.rows).toEqual([expect.objectContaining({ item: 1, part_number: "BR-1", description: "Bracket", definition: "Untitled", count: 1, components: ["root"] })]);
  });

  // Value: protects=assembly.bom's group_by as upstream takes it (a word or a one-word list, answered as a list) and the
  // refusal of a component neither read knows; fails_when=group_by ["definition"] is read as part_number (the list's
  // first word lost), a bare word is refused, or an unknown component lists the whole design instead of refusing;
  // why_new=group_by was covered only below the command (bomList), the unknown component only for component.metadata.set;
  // seam=src/ops/commands/assembly.bom.ts and component.metadata.ts read; no_claim=group_by with two words (refused).
  it("takes group_by as a word or a list, and refuses a component it doesn't know", () => {
    const ops = new PilotCadOps(kernel, solver);
    for (const name of ["A", "B"]) {
      must(ops.component.create({ name, parent: "root" }, meta(ops, name)));
      box(ops, `${name} body`, name === "A" ? 0 : 20);
      must(ops.component.metadataSet({ component: name, part_number: "P-1" }, meta(ops, "pn")));
    }
    expect(summary(read(ops, "assembly.bom", {}))).toEqual([["P-1", "A; B", 2]]);
    for (const group_by of ["definition", ["definition"]]) {
      const bom = read<{ rows: Row[]; group_by: string[] }>(ops, "assembly.bom", { group_by });
      expect([bom.group_by, summary(bom)]).toEqual([["definition"], [["P-1", "A", 1], ["P-1", "B", 1]]]);
    }
    expect(ops.read("assembly.bom", { group_by: ["definition", "part_number"] }).ok).toBe(false);
    for (const id of ["assembly.bom", "component.metadata"]) {
      const r = ops.read(id, { component: "nope" });
      expect(r.ok, id).toBe(false);
      if (!r.ok) expect([r.error.code, r.error.what], id).toEqual(["BadParams", expect.stringContaining("no component `nope`")]);
    }
  });
});
