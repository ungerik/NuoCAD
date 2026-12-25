// file.export_step (step X1 of docs/plans/2026-11-18-extensions-mesh-assemblies.md) and the STEP text helpers of
// src/ops/step.ts: the header upstream writes (solidcraft crates/io/src/lib.rs step_header at b01cd9515700), the strings
// as ISO 10303-21 encodes them, the body names an export gives its solids, and the gates every export passes.

import { describe, expect, it } from "vitest";
import { joinWrappedStrings } from "../src/kernel/replicad.js";
import { PilotCadOps } from "../src/ops/cadops.js";
import { headerLine, MAX_IMPORTED_TEXT_BYTES, placeholderName, readStepString, readStepText, stepBodyNames, stepPartProperties, stepString, withProductData, withStepHeader } from "../src/ops/step.js";
import { importName, stepExportBodies } from "../src/ui/stepFile.js";
import { box, kernel, meta, must, refused, solver } from "./support.js";

const bytes = (text: string) => new TextEncoder().encode(text);

/** The clock the designs here are made at: 2026-12-20T09:48:18Z, the time stamp their exports carry. */
const AT = () => Date.UTC(2026, 11, 20, 9, 48, 18);

/** A design of two boxes: Box (40 × 30 × 20) and Peg (10 × 10 × 20 beside it). */
function twoBoxes(): PilotCadOps {
  const ops = new PilotCadOps(kernel, solver, { now: AT });
  box(ops);
  box(ops, { p0: [50, 0], p1: [60, 10], name: "Peg" });
  return ops;
}

describe("STEP strings", () => {
  // Value: protects=a name or header field reaches the file as the standard encodes it: quotes and backslashes doubled,
  // every character past ASCII as \X2\ (or \X4\ past the BMP), control characters as spaces, and the reader takes each
  // back, with \X\, \S\ and \P\ besides; fails_when=a raw UTF-8 byte reaches the file (edition 2 readers refuse it), a
  // quote ends the string early, or an escape is read as text; why_new=the STEP port is new; seam=stepString,
  // readStepString; no_claim=\X2\ runs split across lines.
  it("escapes what ISO 10303-21 escapes, and reads it back", () => {
    expect(stepString("Jörg's \\ part")).toBe("'J\\X2\\00F6\\X0\\rg''s \\\\ part'");
    expect(stepString("a\tb\u0007c")).toBe("'a b c'");
    expect(stepString("Ünger 😀 ok")).toBe("'\\X2\\00DC\\X0\\nger \\X4\\0001F600\\X0\\ ok'");
    for (const s of ["Jörg's \\ part", "Ünger 😀 ok", "plain", "日本語"]) expect(readStepString(stepString(s).slice(1, -1))).toBe(s);
    expect(readStepString("caf\\X\\E9 \\S\\i \\PA\\x")).toBe("café é x");
    expect(headerLine("  two\n lines\t here ")).toBe("two lines here");
  });

  // Value: protects=an import reads the names a file gives (solids, surface models, products), a `;` or `(` inside a
  // string or a comment being no structure, in entity-number order, and the header's strings naming nothing;
  // fails_when=a name with a `;` ends its instance, a run of comments before a name hides it, the order follows the
  // text rather than the numbers, or FILE_NAME's strings are read as a name; why_new=the STEP port is new;
  // seam=readStepText; no_claim=names in STEP files that split an instance over a 200-character head.
  it("reads the names a STEP file gives its solids and products", () => {
    const text = [
      "ISO-10303-21;",
      "HEADER;",
      "FILE_NAME('x.step','',('a'),('o'),'pre','Some CAD 2.1','');",
      "ENDSEC;",
      "DATA;",
      "#12=MANIFOLD_SOLID_BREP('Second; (one)',#1);",
      "/* #13=MANIFOLD_SOLID_BREP('commented',#1); */",
      "#5=MANIFOLD_SOLID_BREP('First',#1);",
      "#7=SHELL_BASED_SURFACE_MODEL('Skin',(#2));",
      "#3=PRODUCT('W-1','Widget','',(#4));",
      "/* one */ /* two; */",
      "/* three */ #20=SHELL_BASED_SURFACE_MODEL('After comments',(#2));",
      "ENDSEC;",
      "END-ISO-10303-21;",
    ].join("\n");
    expect(readStepText(bytes(text))).toEqual({ solidNames: ["First", "Second; (one)"], named: new Map([[12, "Second; (one)"], [5, "First"], [7, "Skin"], [20, "After comments"]]), products: ["Widget"], root: { id: "W-1", name: "Widget", description: "", revision: "" } });
    expect(readStepText(bytes("hello"))).toEqual({ solidNames: [], named: new Map(), products: [], root: null });
  });

  // Value: protects=upstream's `names: auto`: a solid's own name where it says something, else the one product's, else
  // the import's name, each unique among the design's bodies with " 2", " 3"; fails_when=a placeholder ("Open CASCADE
  // STEP translator", "Solid1", "") names a body, or two bodies get one name; why_new=the STEP port is new;
  // seam=stepBodyNames, placeholderName; no_claim=which entity the kernel made each body of (tests/step-import.test.ts).
  it("names imported bodies as upstream's names: auto does", () => {
    for (const p of ["", "12", "Open CASCADE STEP translator 7.8 1", "Solid1", "body", "Part 3"]) expect(placeholderName(p), p).toBe(true);
    for (const p of ["Bracket", "Pin 6 mm", "Gehäuse"]) expect(placeholderName(p), p).toBe(false);
    const text = { solidNames: ["Bracket", "Solid2"], named: new Map([[5, "Bracket"], [9, "Solid2"]]), products: ["Widget"], root: null };
    // Paired by entity, in the kernel's order whatever the numbers are.
    expect(stepBodyNames(text, [9, 5], "Import", new Set(["Bracket"]))).toEqual(["Widget", "Bracket 2"]);
    // A body the reader names no entity for: the product names it.
    expect(stepBodyNames(text, [null, null, 5], "Import", new Set())).toEqual(["Widget", "Widget 2", "Bracket"]);
    // Two products: neither names the import; the import's name does.
    expect(stepBodyNames({ ...text, named: new Map(), products: ["A", "B"] }, [null], "Import", new Set())).toEqual(["Import"]);
    // A name longer than a body's may be is cut to 190 units, room for " 2".
    const long = "x".repeat(300);
    const [cut, again] = stepBodyNames({ solidNames: [long, long], named: new Map([[1, long], [2, long]]), products: [], root: null }, [1, 2], "Import", new Set());
    expect([cut!.length, again]).toEqual([190, `${"x".repeat(190)} 2`]);
  });
});

describe("file.export_step", () => {
  // Value: protects=the export's header as upstream writes it (file name, author, organization, NuoCAD as the
  // preprocessor and system, the description) with NuoCAD's time stamp (the UTC time of the head's log entry, owner
  // 2026-12-20), AP242 in millimetres, each body a named solid of one product named after the file, the text pure ASCII,
  // and the same design giving the same bytes; fails_when=OCCT's header (its time stamp, "Open CASCADE") stays, a name
  // reaches the file as UTF-8, the schema falls back to AP214, a body's name is lost, or the export's own clock time
  // makes two exports differ; why_new=the STEP port is new;
  // seam=file.export_step over ReplicadKernel.writeStep and withStepHeader; no_claim=how other CAD reads the file.
  it("writes upstream's header and each body as a named solid", () => {
    const ops = twoBoxes();
    must(ops.execute("document.metadata.set", { values: { author: "Jörg Ünger", organization: "Acme", description: "A test\nbracket" } }, meta(ops, "the design's properties")));
    const ex = must(ops.file.exportStep({ name: "Bracket" }));
    expect(ex).toMatchObject({ format: "Step", name: "Bracket", encoding: "text", bodies: [{ name: "Box", solid: true }, { name: "Peg", solid: true }], warnings: [] });
    expect(ex.bytes).toBe(bytes(ex.data).length);
    expect(ex.data).toMatch(/^ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION\(\('A test bracket'\),'2;1'\);\nFILE_NAME\('Bracket\.step','2026-12-20T09:48:18Z',\('J\\X2\\00F6\\X0\\rg \\X2\\00DC\\X0\\nger'\),\('Acme'\),'NuoCAD','NuoCAD',''\);\nFILE_SCHEMA/);
    expect(ex.data).toContain("AP242_MANAGED_MODEL_BASED_3D_ENGINEERING");
    expect(ex.data).toContain("MANIFOLD_SOLID_BREP('Box'");
    expect(ex.data).toContain("MANIFOLD_SOLID_BREP('Peg'");
    expect(ex.data).toContain("PRODUCT('','Bracket'");
    expect(ex.data).toMatch(/SI_UNIT\(\.MILLI\.,\.METRE\.\)/);
    expect(ex.data).not.toMatch(/[^\x00-\x7f]/);
    expect(ex.data).not.toContain("Open CASCADE");
    expect(must(ops.file.exportStep({ name: "Bracket" })).data).toBe(ex.data);
    // The kernel's reader takes the file back: two solids of the volumes written.
    const read = kernel.readStep(bytes(ex.data), "z");
    expect(read.shapes.map((s) => [s.solid, Math.round(kernel.measure(s.body).volume_mm3!)])).toEqual([[true, 24000], [true, 2000]]);
    expect(readStepText(bytes(ex.data)).solidNames).toEqual(["Box", "Peg"]);
  });

  // Value: protects=the defaults an export without params takes (every body, the one body's name, else "design", the
  // description "NuoCAD model"), `bodies` picking some, and the refusals: a path (the core writes no files), an unknown
  // body (UnresolvedReference), a design with no body; fails_when=a path is taken and ignored, an unknown body exports the rest silently, or an
  // empty design gives an empty file; why_new=the STEP port is new; seam=file.export_step's run; no_claim=surface bodies
  // (tests/step-import.test.ts brings one back).
  it("takes upstream's defaults and refuses what it cannot write", () => {
    const ops = twoBoxes();
    const all = must(ops.file.exportStep());
    expect(all.name).toBe("design");
    expect(all.data).toContain("FILE_NAME('design.step','2026-12-20T09:48:18Z',(''),(''),'NuoCAD','NuoCAD','');");
    expect(all.data).toContain("FILE_DESCRIPTION(('NuoCAD model'),'2;1');");
    const one = must(ops.file.exportStep({ bodies: ["Peg"] }));
    expect([one.name, one.bodies]).toEqual(["Peg", [{ name: "Peg", solid: true }]]);
    expect(one.data).not.toContain("'Box'");
    expect(refused(ops.read("file.export_step", { path: "out.step" }), "BadParams").context).toMatchObject({ pointer: "/path" });
    refused(ops.read("file.export_step", { bodies: ["Nope"] }), "UnresolvedReference");
    refused(new PilotCadOps(kernel, solver).read("file.export_step", {}), "Disabled");
    // Value: protects=bodies asked out of order or twice go out once each in the design's order, and a name of white space
    // alone is refused at /name; fails_when=a body asked twice is written as two solids of one name, the asked order
    // replaces the design's, or the file is named " .step"; why_new=the checks above ask each body once, by a real
    // name; seam=none; no_claim=none beyond protects.
    const twice = must(ops.file.exportStep({ bodies: ["Peg", "Box", "Peg"] }));
    expect(twice.bodies).toEqual([{ name: "Box", solid: true }, { name: "Peg", solid: true }]);
    expect(readStepText(bytes(twice.data)).solidNames).toEqual(["Box", "Peg"]);
    expect(refused(ops.read("file.export_step", { name: "   " }), "BadParams").context).toMatchObject({ pointer: "/name" });
  });

  // Value: protects=an export is refused while a step does not build, as every NuoCAD export is (docs/design.md, the
  // failure table); fails_when=a design with a failed step exports the bodies that happen to build; why_new=the STEP
  // port is new; seam=exportGateError in file.export_step; no_claim=requirements (tests/clearance-requirements tests
  // the shared gate).
  it("refuses to export while a step does not build", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { extrude } = box(ops);
    const vertical = ["side:l1|side:l2", "side:l2|side:l3", "side:l3|side:l4", "side:l1|side:l4"];
    const corners = must(ops.solid.fillet({ edges: vertical.map((role) => ({ step: extrude.feature, role })), radius: 5 }, meta(ops, "round the corners")));
    must(ops.file.exportStep());
    must(ops.amend(corners.feature, { radius: 50 }, meta(ops, "a radius that cannot fit")));
    const r = refused(ops.file.exportStep(), "Disabled");
    expect(r.what).toContain("file.export_step is not available");
    expect(r.what).toContain(`${corners.feature} ("round the corners") failed`);
    must(ops.amend(corners.feature, { radius: 5 }, meta(ops, "back to a radius that fits")));
    expect(must(ops.file.exportStep()).bodies).toEqual([{ name: "Box", solid: true }]);
  });

  // Value: protects=a body's name reaches the file whole when it is long (OCCT wraps lines inside strings, even inside
  // one UTF-8 character) and when the body's shape is a compound (a fillet's answer, on which OCCT writes no name);
  // fails_when=a long name reads back with a line break or U+FFFD in it, or a filleted body exports as an unnamed
  // MANIFOLD_SOLID_BREP(''); why_new=the 2026-12-20 outside review found both; seam=ReplicadKernel.writeStep,
  // joinWrappedStrings, readStepString; no_claim=names on the faces of a body.
  it("keeps long names and the names of filleted bodies", () => {
    const ops = new PilotCadOps(kernel, solver);
    const wide = "部".repeat(60);
    const long = "A".repeat(150);
    box(ops, { name: wide });
    box(ops, { p0: [50, 0], p1: [60, 10], name: long });
    const round = box(ops, { p0: [80, 0], p1: [100, 20], name: "Round" });
    must(ops.solid.fillet({ edges: { all: round.extrude.feature }, radius: 2 }, meta(ops, "round every edge")));
    const ex = must(ops.file.exportStep());
    expect(readStepText(bytes(ex.data)).solidNames).toEqual([wide, long, "Round"]);
    expect(ex.data).not.toContain("FFFD");
    expect(ex.data).not.toContain("MANIFOLD_SOLID_BREP('',");
    // The joiner by itself: a break inside a string goes, even inside a UTF-8 character; one outside a string, or in a
    // comment, stays.
    const enc = bytes("#1=X('ab\n\r\ncd');\n/* it's */\n#2=Y('");
    const split = new Uint8Array([...enc, 0xe9, 0x83, 0x0a, 0xa8, 0x27, 0x29, 0x3b]);
    expect(new TextDecoder().decode(joinWrappedStrings(split))).toBe("#1=X('abcd');\n/* it's */\n#2=Y('部');");
    expect(readStepString("\\X2\\90E8\n90E8\\X0\\ a\r\nb")).toBe("部部 ab");
  });

  // Value: protects=withStepHeader replaces OCCT's FILE_DESCRIPTION and FILE_NAME alone, keeps the schema line and the
  // data, and escapes wide characters after the header; fails_when=the header swap eats the schema or the data, or a
  // UTF-8 name after the header stays raw; why_new=the STEP port is new; seam=withStepHeader; no_claim=none.
  it("swaps the kernel's header for NuoCAD's and escapes the rest", () => {
    const occt = "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('Open CASCADE Model'),'2;1');\nFILE_NAME('Open CASCADE Shape Model','2026-12-20T10:00:00',('Author'),(\n    'Open CASCADE'),'Open CASCADE STEP processor 8.0','Open CASCADE 8.0'\n  ,'Unknown');\nFILE_SCHEMA(('AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF { 1 0 10303 442 1 1 4 }'));\nENDSEC;\nDATA;\n#1=MANIFOLD_SOLID_BREP('Grüße',#2);\nENDSEC;\nEND-ISO-10303-21;\n";
    const out = withStepHeader(occt, { fileName: "Part.step", author: "A", organization: undefined, description: undefined });
    expect(out).toBe("ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('NuoCAD model'),'2;1');\nFILE_NAME('Part.step','',('A'),(''),'NuoCAD','NuoCAD','');\nFILE_SCHEMA(('AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF { 1 0 10303 442 1 1 4 }'));\nENDSEC;\nDATA;\n#1=MANIFOLD_SOLID_BREP('Gr\\X2\\00FC00DF\\X0\\e',#2);\nENDSEC;\nEND-ISO-10303-21;\n");
    expect(() => withStepHeader("not step", { fileName: "x" })).toThrow();
  });
});

describe("the app's STEP menu items", () => {
  // Value: protects=File › Export STEP… writes the bodies selected (a face or edge selects its body), every body when
  // none is, and Insert STEP names the import after the file without its extension; fails_when=a face selection exports
  // every body, or the import is named "Part.step"; why_new=the STEP port is new; seam=src/ui/stepFile.ts;
  // no_claim=the browser's save picker (tests/ui.test.ts stands in for it elsewhere).
  it("exports what is selected and names an import after its file", () => {
    const all = [{ name: "Box" }, { name: "Peg" }];
    expect(stepExportBodies([], all)).toEqual(["Box", "Peg"]);
    expect(stepExportBodies([{ kind: "face", body: "Peg", index: 2 }, { kind: "edge", body: "Peg", index: 0 }, { kind: "origin" }], all)).toEqual(["Peg"]);
    expect([importName("Gear Box.step"), importName("part.v2.STP"), importName(".step")]).toEqual(["Gear Box", "part.v2", "Import"]);
  });
});

describe("STEP product data (owner, 2026-12-20)", () => {
  // Value: protects=NuoCAD's product data in an export: PRODUCT.id the part number, PRODUCT.name the name (`name`, else
  // the design's project), PRODUCT.description the description, PRODUCT_DEFINITION_FORMATION.id the revision, encoded as
  // ISO 10303-21 strings, and read back by readStepText; without a part number the product's id is empty
  // (upstream #30509); fails_when=a property lands in the wrong field, a quote or umlaut breaks the file, the project is ignored,
  // or a design without properties writes a part number nobody gave; why_new=upstream writes a product's name
  // alone (step_out.rs at b01cd951), the owner chose the mapping on 2026-12-20; seam=file.export_step over
  // withProductData; no_claim=what another CAD system shows.
  it("writes the design's part number, project, description and revision into the product", () => {
    const ops = twoBoxes();
    expect(readStepText(bytes(must(ops.file.exportStep()).data)).root).toEqual({ id: "", name: "design", description: "", revision: "" });
    must(ops.document.metadataSet({ values: { part_number: "ASM-9 'Ü'", project: "Gearbox", description: "Two-stage\nreducer", revision: "C" } }, meta(ops, "the design's properties")));
    const ex = must(ops.file.exportStep());
    expect(ex.name).toBe("Gearbox");
    expect(ex.data).toContain("PRODUCT('ASM-9 ''\\X2\\00DC\\X0\\''','Gearbox','Two-stage reducer',(");
    expect(ex.data).toMatch(/PRODUCT_DEFINITION_FORMATION\('C','',#\d+\)/);
    expect(readStepText(bytes(ex.data)).root).toEqual({ id: "ASM-9 'Ü'", name: "Gearbox", description: "Two-stage reducer", revision: "C", partNumber: "ASM-9 'Ü'" });
    // `name` still names the product; the part number goes with it.
    expect(readStepText(bytes(must(ops.file.exportStep({ name: "Box only", bodies: ["Box"] })).data)).root).toMatchObject({ id: "ASM-9 'Ü'", name: "Box only" });
    // The kernel reads the rewritten file as before.
    expect(kernel.readStep(bytes(ex.data), "z").shapes).toHaveLength(2);
    // OCCT trims the name it writes and escapes its line breaks: the product keeps its data all the same.
    expect(readStepText(bytes(must(ops.file.exportStep({ name: "  padded  " })).data)).root).toMatchObject({ id: "ASM-9 'Ü'", revision: "C" });
    must(ops.document.metadataSet({ values: { project: "Gear\nbox" } }, meta(ops, "a project of two lines")));
    expect(readStepText(bytes(must(ops.file.exportStep()).data)).root).toMatchObject({ id: "ASM-9 'Ü'", description: "Two-stage reducer", revision: "C" });
    // A name that looks like an instance after a line separator or a `;` is text: no rewrite lands inside it.
    for (const name of ["Plate\u2028#30=PRODUCT_DEFINITION_FORMATION($,$,#7)", "Plate;#31=PRODUCT('x','Plate','',(#1))"]) {
      const ex = must(ops.file.exportStep({ name }));
      expect(readStepText(bytes(ex.data)).root).toMatchObject({ id: "ASM-9 'Ü'", revision: "C" });
      expect(kernel.readStep(bytes(ex.data), "z").shapes).toHaveLength(2);
    }
  });

  // Value: protects=an export whose bodies all lie in one component is that component's product: its name, part number,
  // description and revision (component.metadata.set), not the design's; bodies of several components are the design's
  // product; fails_when=a part exported alone carries the assembly's number, or a mixed export carries one part's;
  // why_new=components (C1) and part properties (L5) give each part its own data; seam=file.export_step's choice of the
  // product's owner; no_claim=one product per component (assemblies wait for A1).
  it("writes a component's part properties when every body is in it", () => {
    const ops = twoBoxes();
    const c = must(ops.component.create({ name: "Bracket" }, meta(ops, "a bracket"))).component!;
    box(ops, { p0: [80, 0], p1: [90, 10], name: "Tab" });
    must(ops.component.metadataSet({ component: c, part_number: "BR-20", description: "Bent bracket", revision: "A" }, meta(ops, "its properties")));
    must(ops.document.metadataSet({ values: { part_number: "ASM-1", project: "Rig" } }, meta(ops, "the design's")));
    expect(readStepText(bytes(must(ops.file.exportStep({ bodies: ["Tab"] })).data)).root).toEqual({ id: "BR-20", name: "Bracket", description: "Bent bracket", revision: "A", partNumber: "BR-20" });
    expect(readStepText(bytes(must(ops.file.exportStep({ bodies: ["Box", "Tab"] })).data)).root).toEqual({ id: "ASM-1", name: "Rig", description: "", revision: "", partNumber: "ASM-1" });
  });

  // Value: protects=a part number that equals the product's name survives a file, and a design without one, or a
  // component of an assembly without one, reads back with none whatever its name (upstream #30509,
  // step_metadata_generated_filename_is_not_a_part_number and
  // step_metadata_identifiers_survive_generated_names_and_whitespace); fails_when=the reader takes the number for the
  // writer's repeated name, or a name becomes a part number; why_new=NuoCAD lost such a number on the way through STEP;
  // seam=file.export_step to file.insert_step; no_claim=what another CAD system reads.
  it("a part number that equals the name comes back, and a name is never a part number", () => {
    for (const number of ["", "Part", "Bracket", "Body-1"]) {
      for (const name of ["Part", "Bracket", "Body-1"]) {
        const ops = twoBoxes();
        if (number) must(ops.document.metadataSet({ values: { part_number: number } }, meta(ops, "its number")));
        const ex = must(ops.file.exportStep({ name }));
        expect(stepPartProperties(readStepText(bytes(ex.data)).root)).toEqual(number ? { part_number: number } : {});
        expect(ex.data.match(/PROPERTY_DEFINITION\('part_number'/gu) ?? []).toHaveLength(number ? 1 : 0);
      }
    }
    // The kernel reads the file with the property as before.
    const ops = twoBoxes();
    must(ops.document.metadataSet({ values: { part_number: "Rig" } }, meta(ops, "its number")));
    expect(kernel.readStep(bytes(must(ops.file.exportStep({ name: "Rig" })).data), "z").shapes).toHaveLength(2);
    // In an assembly each component's product has its own number, or none.
    const c = must(ops.component.create({ name: "Bracket" }, meta(ops, "a bracket"))).component!;
    box(ops, { p0: [80, 0], p1: [90, 10], name: "Tab" });
    expect(must(ops.file.exportStep()).data).toMatch(/PRODUCT\('','Bracket',/u);
    must(ops.component.metadataSet({ component: c, part_number: "Bracket" }, meta(ops, "its number")));
    const both = must(ops.file.exportStep()).data;
    // The design's, the product of the bodies it holds itself (same name), and the component's.
    expect(both.match(/PROPERTY_DEFINITION\('part_number'/gu)).toHaveLength(3);
    expect(kernel.readStep(bytes(both), "z").shapes.length).toBeGreaterThan(0);
    expect(stepPartProperties(readStepText(bytes(both)).root)).toEqual({ part_number: "Rig" });
  });

  // Value: protects=the reader's top product (the one product no NEXT_ASSEMBLY_USAGE_OCCURRENCE places, its formation's id
  // the revision; none when two are unplaced) and the import's mapping to part properties: a part number that repeats the
  // name is none, a revision of None or ANY is none, a number alone is a part number; withProductData touches the named
  // product alone; fails_when=a placed part's number is taken for the assembly's, an exporter's filler becomes a property,
  // or a numeric part number is dropped as a placeholder; why_new=STEP import fills the import's part properties (owner,
  // 2026-12-20); seam=readStepText root, stepPartProperties, withProductData; no_claim=the import step (step-import tests).
  it("reads the top product of an assembly, and maps it to part properties", () => {
    const asm = [
      "ISO-10303-21;", "HEADER;", "ENDSEC;", "DATA;",
      "#1=PRODUCT('100234','Gearbox','Two stages',(#9));",
      "#2=PRODUCT_DEFINITION_FORMATION_WITH_SPECIFIED_SOURCE('B','',#1,.MADE.);",
      "#3=PRODUCT_DEFINITION('design','',#2,#8);",
      "#4=PRODUCT('Shaft','Shaft','',(#9));",
      "#5=PRODUCT_DEFINITION_FORMATION('None','',#4);",
      "#6=PRODUCT_DEFINITION('design','',#5,#8);",
      "#7=NEXT_ASSEMBLY_USAGE_OCCURRENCE('1','Shaft:1','',#3,#6,$);",
      "ENDSEC;", "END-ISO-10303-21;",
    ].join("\n");
    const root = readStepText(bytes(asm)).root;
    expect(root).toEqual({ id: "100234", name: "Gearbox", description: "Two stages", revision: "B" });
    expect(stepPartProperties(root)).toEqual({ part_number: "100234", description: "Two stages", revision: "B" });
    // Without the placement both products are tops: none is the file's.
    expect(readStepText(bytes(asm.replace(/#7=.*\n/u, ""))).root).toBeNull();
    expect(stepPartProperties({ id: "Shaft", name: "Shaft", description: "Shaft", revision: "ANY" })).toEqual({});
    expect(stepPartProperties({ id: "N/A", name: "x", description: "None", revision: "" })).toEqual({});
    expect(stepPartProperties(null)).toEqual({});
    // A file's value past MAX_IMPORTED_TEXT_BYTES is left out: a file is untrusted.
    expect(stepPartProperties({ id: "P".repeat(MAX_IMPORTED_TEXT_BYTES + 1), name: "x", description: "ok", revision: "" })).toEqual({ description: "ok" });
    // A quote inside a comment opens no string, and a run of open comments reads in linear time: the top product and its
    // formation are still found.
    const tricky = `ISO-10303-21;\nDATA;\n#1=PRODUCT('P-1','Part','',(#9)) /* it's */;\n#2=PRODUCT_DEFINITION_FORMATION('R',/* #7 ' */'',#1);\n#3=PRODUCT_DEFINITION('d','',#2,#4);\n#5=PRODUCT(/* ' */'${"/* ".repeat(20000)}','x','',(#9));\nENDSEC;\n`;
    const started = performance.now();
    expect(readStepText(bytes(tricky)).products).toHaveLength(2);
    expect(performance.now() - started).toBeLessThan(2000);
    expect(readStepText(bytes(tricky.replace(/#5=.*\n/u, ""))).root).toEqual({ id: "P-1", name: "Part", description: "", revision: "R" });
    // Only the named product is rewritten, and only its own formation.
    const out = withProductData(asm, { name: "Shaft", partNumber: "SH-1", description: null, revision: "2" });
    expect(out).toContain("#4=PRODUCT('SH-1','Shaft','',(#9));");
    expect(out).toContain("#5=PRODUCT_DEFINITION_FORMATION('2','',#4);");
    expect(out).toContain("#1=PRODUCT('100234','Gearbox','Two stages',(#9));");
    expect(out).toContain("#2=PRODUCT_DEFINITION_FORMATION_WITH_SPECIFIED_SOURCE('B','',#1,.MADE.);");
  });
});
