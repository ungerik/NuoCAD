// STEP assemblies (the extensions plan's "STEP assemblies (after A1)"): file.export_step writes a design with components
// as an assembly, a product per component and a placement per occurrence (upstream crates/io/src/lib.rs
// step_assembly_with_options and crates/engine/src/cmd/file.rs export_step at b01cd9515700), and file.insert_step brings
// an assembly in as nested components with a placement per NEXT_ASSEMBLY_USAGE_OCCURRENCE, a part placed several times
// one component with several placements (upstream file.insert_step without `flatten`).

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DesignOps, type OpResult } from "../src/ops/cadops.js";
import type { ExportedStep } from "../src/ops/commands/file.export_step.js";
import { orthonormalised, rotationMat, tidyMat } from "../src/geom/placement.js";
import { kernel, meta, must, refused, solver } from "./support.js";

/** A box of `size` at the origin of the active component. */
function box(ops: DesignOps, name: string, size: [number, number, number] = [20, 10, 5]): OpResult {
  must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch for the box")));
  must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [size[0], size[1]] }, meta(ops, "the outline")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  return must(ops.solid.extrude({ distance: size[2], name }, meta(ops, "the box")));
}

/** A design of a Base (the design's own, 40 × 40 × 2) and a component Bracket (Block, 20 × 10 × 5) placed twice: at
 *  (0, 0, 2) and turned a quarter turn about Z at (100, 0, 2). */
function assembly(): DesignOps {
  const ops = new DesignOps(kernel, solver);
  box(ops, "Base", [40, 40, 2]);
  must(ops.component.create({ name: "Bracket", transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 2] }, meta(ops, "the bracket part")));
  box(ops, "Block");
  must(ops.component.activateParent({}, meta(ops, "back to the design")));
  must(ops.occurrence.copy({ component: "Bracket", transform: [0, -1, 0, 100, 1, 0, 0, 0, 0, 0, 1, 2] }, meta(ops, "a second bracket, turned")));
  return ops;
}

const exported = (ops: DesignOps, params: Record<string, unknown> = {}) => must(ops.read("file.export_step", params)) as ExportedStep;
const lines = (text: string, kind: string) => text.split("\n").filter((l) => new RegExp(`=\\s*${kind}\\(`).test(l));
const quoted = (line: string, k: number) => [...line.matchAll(/'((?:[^']|'')*)'/g)][k]?.[1];

/** The bounding boxes of the shapes a STEP text holds where the file places them, sorted. */
function placedBoxes(text: string): string[] {
  const read = kernel.take({ op: "readStep", file: new TextEncoder().encode(text), up: "z", frame: "file" });
  return read.shapes.map((s) => JSON.stringify(kernel.take({ op: "measure", body: s.body }).bbox, (_, v) => (typeof v === "number" ? Math.round(v * 1e6) / 1e6 : v))).sort();
}

describe("file.export_step of a design with components (STEP assemblies)", () => {
  // Value: protects=a design with components reaches the file as upstream writes it: a product per component holding
  // its bodies once in its own frame, a NEXT_ASSEMBLY_USAGE_OCCURRENCE per placement named `<component>:<n>`, and every
  // body back where the design shows it when the file is read; fails_when=a placed part is written once per placement
  // (no product reuse), placements are lost or applied twice, or the names drop their suffix; why_new=A1 makes
  // placements, and the export was flat; seam=file.export_step, the kernel's writeStepAssembly; no_claim=OCCT's
  // own reading of the names, posed occurrences.
  it("writes a product per component and a placement per occurrence, each body where the design shows it", () => {
    const ops = assembly();
    const r = exported(ops);
    expect(r.structure).toBe("assembly");
    expect(r.name).toBe("Untitled");
    expect(r.bodies.map((b) => b.name)).toEqual(["Base", "Block"]);
    expect(lines(r.data, "MANIFOLD_SOLID_BREP").map((l) => quoted(l, 0)).sort()).toEqual(["Base", "Block"]);
    expect(lines(r.data, "PRODUCT").map((l) => quoted(l, 1))).toContain("Bracket");
    expect(lines(r.data, "NEXT_ASSEMBLY_USAGE_OCCURRENCE").map((l) => quoted(l, 1))).toEqual(expect.arrayContaining(["Bracket:1", "Bracket:2"]));
    // Read back: the base where it was built, the bracket on top of it and turned at x 100.
    expect(placedBoxes(r.data)).toEqual(
      [
        { min: [0, 0, 0], max: [40, 40, 2] },
        { min: [0, 0, 2], max: [20, 10, 7] },
        { min: [90, 0, 2], max: [100, 20, 7] },
      ]
        .map((b) => JSON.stringify(b))
        .sort(),
    );
    expect(lines(exported(ops, { instance_suffix: false }).data, "NEXT_ASSEMBLY_USAGE_OCCURRENCE").map((l) => quoted(l, 1))).toEqual(expect.arrayContaining(["Bracket"]));
    expect(lines(exported(ops, { instance_suffix: false }).data, "NEXT_ASSEMBLY_USAGE_OCCURRENCE").map((l) => quoted(l, 1))).not.toContain("Bracket:1");
  });

  // Value: protects=upstream's other two shapes of the file: `structure: products` (a product per body, placed per
  // placement) and listed bodies (flat, each where every placement puts it, a further one named by its placement);
  // fails_when=a listed body of a part placed twice is written once at its own origin, or products drops a placement;
  // why_new=A1; seam=file.export_step; no_claim=named faces.
  it("writes a product per body with structure: products, and listed bodies flat where each placement stands", () => {
    const ops = assembly();
    const products = exported(ops, { structure: "products" });
    expect(products.structure).toBe("products");
    expect(lines(products.data, "NEXT_ASSEMBLY_USAGE_OCCURRENCE").map((l) => quoted(l, 1)).sort()).toEqual(["Base", "Block (Bracket:1)", "Block (Bracket:2)"]);
    expect(placedBoxes(products.data)).toEqual(placedBoxes(exported(ops).data));

    const flat = exported(ops, { bodies: ["Block", "Base"] });
    expect(flat.structure).toBe("flat");
    expect(flat.bodies).toEqual([
      { name: "Base", solid: true },
      { name: "Block", solid: true, placement: "Bracket:1" },
      { name: "Block", solid: true, placement: "Bracket:2" },
    ]);
    expect(lines(flat.data, "MANIFOLD_SOLID_BREP").map((l) => quoted(l, 0)).sort()).toEqual(["Base", "Block (Bracket:1)", "Block (Bracket:2)"]);
    expect(lines(flat.data, "NEXT_ASSEMBLY_USAGE_OCCURRENCE")).toEqual([]);
    expect(placedBoxes(flat.data)).toEqual(placedBoxes(exported(ops).data));

    refused(ops.read("file.export_step", { structure: "products", instance_suffix: false }), "BadParams");
    refused(ops.read("file.export_step", { structure: "tree" }), "BadParams");
  });

  // Value: protects=a design of the design's own bodies alone stays one flat product, as before A1; fails_when=every
  // export turns into an assembly; why_new=A1 changed the default for designs with components; seam=file.export_step;
  // no_claim=none.
  it("keeps a design without components flat", () => {
    const ops = new DesignOps(kernel, solver);
    box(ops, "Base");
    const r = exported(ops);
    expect(r.structure).toBe("flat");
    expect(lines(r.data, "NEXT_ASSEMBLY_USAGE_OCCURRENCE")).toEqual([]);
  });
});

const fixture = (name: string) => readFileSync(join(import.meta.dirname, "fixtures", "step", name));

/** A design holding `bytes` as an asset, and the asset's name. */
/** An inch (#999), defined by the fixtures' millimetre (#1), to add before a STEP file's ENDSEC. */
const INCH_UNIT = "#998=LENGTH_MEASURE_WITH_UNIT(LENGTH_MEASURE(25.4),#1);\n#999=( CONVERSION_BASED_UNIT('INCH',#998) LENGTH_UNIT() NAMED_UNIT(*) );\n";

function withStep(bytes: Uint8Array): { ops: DesignOps; asset: string } {
  const ops = new DesignOps(kernel, solver);
  return { ops, asset: must(ops.addAsset(bytes)).asset };
}

/** Each body where the design shows it, from component.properties of the design: its name and rounded bbox, sorted. */
function worldBoxes(ops: DesignOps): string[] {
  const all = must(ops.read("component.properties", { component: "root" })) as { bodies: { name: string; bbox: { min: number[]; max: number[] } }[] };
  const r = (v: number[]) => v.map((x) => Math.round(x * 1e4) / 1e4 + 0);
  return all.bodies.map((b) => `${b.name} ${JSON.stringify(r(b.bbox.min))} ${JSON.stringify(r(b.bbox.max))}`).sort();
}

describe("file.insert_step of a STEP assembly", () => {
  // Value: protects=a part a STEP assembly places twice comes in as one component placed twice (upstream file.insert_step
  // without flatten: "a repeated part one component with an occurrence per placement"), its body once in its own frame,
  // each placement where the file puts it; fails_when=the part comes in as two bodies, a placement is lost or applied
  // twice (the body read placed and placed again), or the turned placement's axes are crossed; why_new=A1 makes
  // placements, and the import was flat; seam=readStepAssembly, stepAssemblyPlan, file.insert_step's builder,
  // file.import_body frame: part; no_claim=colours and names other than auto.
  it("brings a part placed twice in as one component with two placements (step-conformance cylinder_twice)", () => {
    const { ops, asset } = withStep(fixture("cylinder_twice.step"));
    const r = must(ops.execute("file.insert_step", { path: asset, name: "Twice" }, meta(ops, "bring the cylinders in")));
    const st = ops.getState();
    expect(st.steps.map((s) => s.command)).toEqual(["component.create", "component.create", "file.import_body", "occurrence.copy", "file.insert_step"]);
    expect(st.steps.every((s) => s.status === "ok")).toBe(true);
    expect(st.bodies.map((b) => b.name)).toEqual(["cylinder_twice"]);
    const part = st.components!.find((c) => c.name === "cylinder_twice")!;
    expect(st.components!.find((c) => c.id === r.component)?.name).toBe("Twice");
    expect(st.occurrences!.filter((o) => o.component === part.id).map((o) => [o.name, o.parent === r.component])).toEqual([
      ["cylinder_twice:1", true],
      ["cylinder_twice:2", true],
    ]);
    // The cylinder (r 10, 30 long) upright at the origin, and turned onto X at (60, 0, 10).
    expect(worldBoxes(ops)).toEqual(["cylinder_twice [-10,-10,0] [10,10,30]", "cylinder_twice [60,-10,0] [90,10,20]"]);

    // flatten: true is the import as it was, a body per placement in the import's own component.
    const flat = withStep(fixture("cylinder_twice.step"));
    must(flat.ops.execute("file.insert_step", { path: flat.asset, name: "Twice", flatten: true }, meta(flat.ops, "flat")));
    expect(flat.ops.getState().steps.map((s) => s.command)).toEqual(["component.create", "file.import_body", "file.import_body", "file.insert_step"]);
    expect(worldBoxes(flat.ops).map((b) => b.slice(b.indexOf(" ["))).sort()).toEqual(worldBoxes(ops).map((b) => b.slice(b.indexOf(" ["))).sort());
  });

  // Value: protects=NuoCAD's own assembly export comes back as the design it was: the design's own bodies in the
  // import's component (not a sub-part of the same name), a component placed twice once with two placements, every body
  // where it stood; and Y up turns the whole import; fails_when=the export and import disagree on which representation
  // a transformation maps from, or Y up turns only the top part's bodies; why_new=A1; seam=file.export_step,
  // file.insert_step; no_claim=other CAD systems' writers (cylinder_twice stands for one).
  it("brings NuoCAD's own assembly export back as the components it was written from, Y up turning all of it", () => {
    const src = assembly();
    const data = exported(src).data;
    const { ops, asset } = withStep(new TextEncoder().encode(data));
    const r = must(ops.execute("file.insert_step", { path: asset, name: "Copy" }, meta(ops, "bring the export back")));
    const st = ops.getState();
    expect(st.steps.map((s) => s.command)).toEqual(["component.create", "file.import_body", "component.create", "file.import_body", "occurrence.copy", "file.insert_step"]);
    expect(st.components!.map((c) => c.name).sort()).toEqual(["Bracket", "Copy"]);
    expect(st.bodies.map((b) => [b.name, b.component === r.component])).toEqual([
      ["Base", true],
      ["Block", false],
    ]);
    expect(worldBoxes(ops)).toEqual(["Base [0,0,0] [40,40,2]", "Block [0,0,2] [20,10,7]", "Block [90,0,2] [100,20,7]"]);

    const turned = withStep(new TextEncoder().encode(data));
    must(turned.ops.execute("file.insert_step", { path: turned.asset, name: "Copy", up: "y" }, meta(turned.ops, "Y up")));
    // (x, y, z) → (x, −z, y): every body turned with the import.
    expect(worldBoxes(turned.ops)).toEqual(["Base [0,-2,0] [40,0,40]", "Block [0,-7,0] [20,-2,10]", "Block [90,-7,0] [100,-2,20]"]);
  });

  // Value: protects=a tree the reader cannot follow comes in flat and says why, rather than misplacing parts; an amend
  // of the import to the flat way rebuilds it; fails_when=a NAUO without a transformation places its part at the origin
  // silently, or flatten's amend leaves the components behind; why_new=A1; seam=readStepAssembly's refusals, the
  // replayer's warning, rebuildExtension with component.create and occurrence.copy among the generated steps;
  // no_claim=MAPPED_ITEM placements, which some writers use.
  it("comes in flat, with a warning, when the tree cannot be followed; an amend to flatten rebuilds it flat", () => {
    // The part's representation in inches, the assembly's in millimetres: OCCT reads the file, this reader places parts
    // in one unit only.
    const inchContext = INCH_UNIT + "#997=( GEOMETRIC_REPRESENTATION_CONTEXT(3) GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#4)) GLOBAL_UNIT_ASSIGNED_CONTEXT((#999,#2,#3)) REPRESENTATION_CONTEXT('','3D') );\n";
    const broken = fixture("cylinder_twice.step")
      .toString("latin1")
      .replace("#74=ADVANCED_BREP_SHAPE_REPRESENTATION('',(#73,#25),#5);", "#74=ADVANCED_BREP_SHAPE_REPRESENTATION('',(#73,#25),#997);")
      .replace(/^ENDSEC;\s*END-ISO-10303-21;/m, (end) => inchContext + end);
    expect(broken).toContain("(#73,#25),#997)");
    const { ops, asset } = withStep(new TextEncoder().encode(broken));
    const r = must(ops.execute("file.insert_step", { path: asset, name: "Twice" }, meta(ops, "bring the cylinders in")));
    expect(ops.getState().steps.map((s) => s.command)).toEqual(["component.create", "file.import_body", "file.import_body", "file.insert_step"]);
    expect(r.warnings.join("\n")).toContain("assembly tree could not be followed (it uses 2 length units)");

    const good = withStep(fixture("cylinder_twice.step"));
    const made = must(good.ops.execute("file.insert_step", { path: good.asset, name: "Twice" }, meta(good.ops, "bring the cylinders in")));
    const before = worldBoxes(good.ops);
    must(good.ops.amend(made.feature, { flatten: true }, meta(good.ops, "flat after all")));
    const st = good.ops.getState();
    expect(st.steps.filter((s) => s.status !== "retracted").map((s) => s.command).sort()).toEqual(["component.create", "file.import_body", "file.import_body", "file.insert_step"]);
    expect(st.steps.filter((s) => s.status !== "retracted" && s.status !== "ok")).toEqual([]);
    expect(st.components!.map((c) => c.name)).toEqual(["Twice"]);
    expect(worldBoxes(good.ops).map((b) => b.slice(b.indexOf(" ["))).sort()).toEqual(before.map((b) => b.slice(b.indexOf(" ["))).sort());
    must(good.ops.amend(made.feature, { flatten: null }, meta(good.ops, "as an assembly again")));
    expect(worldBoxes(good.ops)).toEqual(before);
    refused(good.ops.execute("file.insert_step", { path: good.asset, flatten: "yes" }, meta(good.ops, "a bad flag")), "BadParams");
  });

  // Value: protects=an assembly drawn in inches comes in nested, every length 25.4 times the file's number; fails_when=
  // the millimetre an inch is defined by counts as a second unit (every inch file then comes in flat), or placements
  // stay in inches while OCCT scales the shapes; why_new=the fixtures are all in millimetres; seam=none;
  // no_claim=units other than inch and the SI prefixes.
  it("brings an assembly drawn in inches in nested, scaled to millimetres", () => {
    const inches = fixture("cylinder_twice.step")
      .toString("latin1")
      .replace("GLOBAL_UNIT_ASSIGNED_CONTEXT((#1,", "GLOBAL_UNIT_ASSIGNED_CONTEXT((#999,")
      .replace(/^ENDSEC;\s*END-ISO-10303-21;/m, (end) => INCH_UNIT + end);
    expect(inches).toContain("GLOBAL_UNIT_ASSIGNED_CONTEXT((#999,");
    const { ops, asset } = withStep(new TextEncoder().encode(inches));
    const r = must(ops.execute("file.insert_step", { path: asset, name: "Twice" }, meta(ops, "bring the cylinders in")));
    expect(r.warnings).toEqual([]);
    const st = ops.getState();
    expect(st.steps.map((s) => s.command)).toEqual(["component.create", "component.create", "file.import_body", "occurrence.copy", "file.insert_step"]);
    expect(st.steps.every((s) => s.status === "ok")).toBe(true);
    expect(worldBoxes(ops)).toEqual(["cylinder_twice [-254,-254,0] [254,254,762]", "cylinder_twice [1524,-254,0] [2286,254,508]"]);
  });

  // Value: protects=a placement written by a writer that names the parent's representation first in the relationship
  // (and so the parent's axis first in the ITEM_DEFINED_TRANSFORMATION, which readStepAssembly says some writers do) is
  // read as OCCT's child-first order is, the part placed twice where the file puts it; fails_when=the swap for a
  // parent-first relationship is dropped or inverted, so the turned cylinder's placement is inverted and the import
  // falls back to flat; why_new=OCCT's writer and the cylinder_twice fixture both put the child first, so the swap never
  // ran; seam=none; no_claim=a relationship that names neither of the part's representations, MAPPED_ITEM placements.
  it("reads a placement whose relationship names the parent's representation first", () => {
    const parentFirst = fixture("cylinder_twice.step")
      .toString("latin1")
      .replace(/ITEM_DEFINED_TRANSFORMATION\('','',(#\d+),(#\d+)\)/g, "ITEM_DEFINED_TRANSFORMATION('','',$2,$1)")
      .replace(/REPRESENTATION_RELATIONSHIP\('','',(#\d+),(#\d+)\)/g, "REPRESENTATION_RELATIONSHIP('','',$2,$1)");
    expect(parentFirst).toContain("REPRESENTATION_RELATIONSHIP('','',#88,#74)");
    expect(parentFirst).toContain("ITEM_DEFINED_TRANSFORMATION('','',#87,#25)");
    const { ops, asset } = withStep(new TextEncoder().encode(parentFirst));
    const r = must(ops.execute("file.insert_step", { path: asset, name: "Twice" }, meta(ops, "bring the cylinders in")));
    expect(r.warnings).toEqual([]);
    expect(ops.getState().steps.map((s) => s.command)).toEqual(["component.create", "component.create", "file.import_body", "occurrence.copy", "file.insert_step"]);
    expect(worldBoxes(ops)).toEqual(["cylinder_twice [-10,-10,0] [10,10,30]", "cylinder_twice [60,-10,0] [90,10,20]"]);
  });

  // Value: protects=an assembly import stays amendable in place as a flat import was before A1 (its name changed, it
  // stays nested) and keeps a placement occurrence.move amended (amendPlacement: the builder does not own transform,
  // grounded or parent, so "its rebuild leaves them alone"); fails_when=the rebuild compares the generated
  // component.create's `activate: false` with the stored entry and amends it (refused: activate is session state), or
  // it writes the file's transform back over a moved placement; why_new=every other amend of an assembly import goes
  // through flatten, which makes the steps again instead of rebuilding them in place; seam=none; no_claim=a rebuild
  // after the file's tree changed.
  it("renames an assembly import in place and keeps a placement moved since", () => {
    const { ops, asset } = withStep(fixture("cylinder_twice.step"));
    const made = must(ops.execute("file.insert_step", { path: asset, name: "Twice" }, meta(ops, "bring the cylinders in")));
    must(ops.occurrence.move({ occurrence: "cylinder_twice:2", translate: [0, 30, 0] }, meta(ops, "move the turned cylinder")));
    const moved = worldBoxes(ops);
    expect(moved).toContain("cylinder_twice [60,20,0] [90,40,20]");
    must(ops.amend(made.feature, { name: "Renamed" }, meta(ops, "a better name")));
    const st = ops.getState();
    expect(st.components!.map((c) => c.name).sort()).toEqual(["Renamed", "cylinder_twice"]);
    expect(st.steps.filter((s) => s.status !== "ok")).toEqual([]);
    expect(worldBoxes(ops)).toEqual(moved);
  });

  // Value: protects=a name from the file's text stays a name even when it reads like the builder's own reference
  // (`$component`, `$body-1`); fails_when=the import's builder reads the name as a local and the part or body is named
  // after a raw step id; why_new=pre-landing review; seam=cadops withLocals; no_claim=other characters in names.
  it("keeps a part named like a reference to the import's own component", () => {
    const text = new TextDecoder().decode(fixture("cylinder_twice.step")).replace("#18=PRODUCT('cylinder_twice','cylinder_twice'", "#18=PRODUCT('$component','$component'");
    const { ops, asset } = withStep(new TextEncoder().encode(text));
    must(ops.execute("file.insert_step", { path: asset, name: "Twice" }, meta(ops, "bring the cylinders in")));
    expect(ops.getState().components!.map((c) => c.name).sort()).toEqual(["$component", "Twice"]);
  });

  // Value: protects=an amend to a revised file moves a part the file now places elsewhere, when the part sits at an
  // oblique turn and nobody moved it since; fails_when=the rebuild reads the placement's last-bit difference (the
  // command makes a rotation orthonormal again when it stores it, which is not exact twice) as a move the user made,
  // and keeps the old placement; why_new=pre-landing review of the in-place rebuild; seam=rebuildExtension's placement
  // keys; no_claim=placements moved on purpose (the test above).
  it("follows a revised file that moves a part placed at an oblique turn", () => {
    const r = tidyMat(orthonormalised(rotationMat([1, 2, 3], (10 * Math.PI) / 180)!));
    const version = (x: number): Uint8Array => {
      const src = new DesignOps(kernel, solver);
      box(src, "Base");
      must(src.component.create({ name: "Bracket", transform: [r[0], r[1], r[2], x, r[4], r[5], r[6], 0, r[8], r[9], r[10], 0] }, meta(src, "a turned part")));
      box(src, "Block");
      return new TextEncoder().encode(exported(src).data);
    };
    const a = withStep(version(50));
    const made = must(a.ops.execute("file.insert_step", { path: a.asset, name: "Copy" }, meta(a.ops, "bring it in")));
    const revised = must(a.ops.addAsset(version(80))).asset;
    must(a.ops.amend(made.feature, { path: revised }, meta(a.ops, "the revised file")));
    const b = withStep(version(80));
    must(b.ops.execute("file.insert_step", { path: b.asset, name: "Copy" }, meta(b.ops, "bring the revision in")));
    expect(worldBoxes(a.ops)).toEqual(worldBoxes(b.ops));
  });

  // Value: protects=an amend to a revised file moves a further placement of a part that the old file put at its
  // parent's origin; fails_when=the identity placement, left out of the stored entry, reads as a move the user made and
  // the part stays where the old file had it; why_new=pre-landing review (pass 2); seam=rebuildExtension's placement
  // keys; no_claim=a first placement at the origin (component.create leaves it out on both sides).
  it("follows a revised file that moves a further placement made at the origin", () => {
    // The fixture's two placements swapped: its second placement now stands at the origin.
    const swap = (t: string) => t.replace("#92=ITEM_DEFINED_TRANSFORMATION('','',#25,#83)", "#92=ITEM_DEFINED_TRANSFORMATION('','',#25,#87)").replace("#97=ITEM_DEFINED_TRANSFORMATION('','',#25,#87)", "#97=ITEM_DEFINED_TRANSFORMATION('','',#25,#83)");
    const v1 = swap(new TextDecoder().decode(fixture("cylinder_twice.step")));
    const v2 = v1.replace("#80=CARTESIAN_POINT('',(0.0,0.0,0.0))", "#80=CARTESIAN_POINT('',(0.0,40.0,0.0))");
    expect(v2).not.toBe(v1);
    const a = withStep(new TextEncoder().encode(v1));
    const made = must(a.ops.execute("file.insert_step", { path: a.asset, name: "Twice" }, meta(a.ops, "bring it in")));
    const revised = must(a.ops.addAsset(new TextEncoder().encode(v2))).asset;
    must(a.ops.amend(made.feature, { path: revised }, meta(a.ops, "the revised file")));
    const b = withStep(new TextEncoder().encode(v2));
    must(b.ops.execute("file.insert_step", { path: b.asset, name: "Twice" }, meta(b.ops, "bring the revision in")));
    expect(worldBoxes(a.ops)).toEqual(worldBoxes(b.ops));
  });
});

describe("a nested STEP assembly", () => {
  // Value: protects=placements compose down the tree both ways: a subassembly (Axle) placed twice holding a part (Wheel)
  // placed twice comes back as the same two components, each placed twice, the four tyres where they stood; fails_when=a
  // child's placement is applied in the wrong frame (the world's for the parent's), or a subassembly's second placement
  // copies its parts as new components; why_new=A1; seam=writeStepAssembly, readStepAssembly's composition,
  // stepAssemblyPlan; no_claim=other writers' nesting.
  it("exports and imports a subassembly placed twice that holds a part placed twice", () => {
    const ops = new DesignOps(kernel, solver);
    must(ops.component.create({ name: "Axle" }, meta(ops, "the axle subassembly")));
    must(ops.component.create({ name: "Wheel", transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 1] }, meta(ops, "a wheel on it")));
    box(ops, "Tyre", [10, 10, 4]);
    must(ops.component.activateParent({}, meta(ops, "back to the axle")));
    must(ops.occurrence.copy({ component: "Wheel", transform: [0, 0, 1, 30, 0, 1, 0, 0, -1, 0, 0, 0] }, meta(ops, "the other wheel, turned")));
    must(ops.component.activateParent({}, meta(ops, "back to the design")));
    must(ops.occurrence.copy({ component: "Axle", transform: [1, 0, 0, 0, 0, 1, 0, 50, 0, 0, 1, 0] }, meta(ops, "a second axle")));
    const before = worldBoxes(ops);
    expect(before).toHaveLength(4);

    const data = exported(ops).data;
    expect(lines(data, "NEXT_ASSEMBLY_USAGE_OCCURRENCE").map((l) => quoted(l, 1)).sort()).toEqual(["Axle:1", "Axle:2", "Wheel:1", "Wheel:2"]);
    const back = withStep(new TextEncoder().encode(data));
    must(back.ops.execute("file.insert_step", { path: back.asset, name: "Cart" }, meta(back.ops, "bring the cart back")));
    const st = back.ops.getState();
    expect(st.components!.map((c) => c.name).sort()).toEqual(["Axle", "Cart", "Wheel"]);
    expect(st.bodies.map((b) => b.name)).toEqual(["Tyre"]);
    expect(st.occurrences!.map((o) => o.name).sort()).toEqual(["Axle:1", "Axle:2", "Cart:1", "Wheel:1", "Wheel:2"]);
    expect(worldBoxes(back.ops)).toEqual(before);
  });

  it("clips long STEP product names to 128 chars on assembly import and reports flat when child components are empty", () => {
    // 1. Root body + empty child component writes a flat STEP file and reports structure: "flat".
    const ops = new DesignOps(kernel, solver);
    box(ops, "Base", [20, 10, 5]);
    must(ops.component.create({ name: "EmptyChild", activate: false }, meta(ops, "empty child")));
    const exp = exported(ops);
    expect(exp.structure).toBe("flat");
    expect(lines(exp.data, "NEXT_ASSEMBLY_USAGE_OCCURRENCE")).toHaveLength(0);

    // 2. Assembly with a 150-char product name imports as an assembly with component name clipped to <= 128 chars.
    const longProd = "P".repeat(150);
    const step = new TextDecoder().decode(fixture("cylinder_twice.step")).replaceAll("'cylinder_twice'", `'${longProd}'`);
    const imp = withStep(new TextEncoder().encode(step));
    must(imp.ops.execute("file.insert_step", { path: imp.asset, name: "LongAsm" }, meta(imp.ops, "import long product")));
    const names = imp.ops.getState().components!.map((c) => c.name);
    expect(names.some((n) => n.length === 128 && n === "P".repeat(128))).toBe(true);
  });
});
