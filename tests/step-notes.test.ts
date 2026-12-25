// What the import of a STEP file says it guessed or left out (src/ops/stepNotes.ts; upstream step_in/mod.rs,
// free_curves.rs and solidcore-step's units.rs at 0b976da3bc24: #34933, #37899, #37884, #35951). Each case also checks
// that OCCT reads the file as the words say.

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import { stepNotes } from "../src/ops/stepNotes.js";
import { box, kernel, meta, must, refused, solver } from "./support.js";

const bytes = (text: string) => new TextEncoder().encode(text);

/** A box of 40 × 30 × 10 mm as file.export_step writes it. */
function boxStep(): string {
  const ops = new PilotCadOps(kernel, solver);
  box(ops, { name: "Part", distance: 10 });
  return must(ops.file.exportStep({ name: "Widget" })).data;
}

/** A frustum 10 high from radius 10 to 10 - 10·tan 20°, whose cone's semi angle the file gives in radians. */
function coneStep(): string {
  const ops = new PilotCadOps(kernel, solver);
  must(ops.sketch.create({ plane: "XY" }, meta(ops, "the base")));
  must(ops.sketch.circleCenter({ center: [0, 0], radius: 10 }, meta(ops, "a circle")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  must(ops.solid.extrude({ distance: 10, taper: -20, name: "Cone" }, meta(ops, "a frustum")));
  return must(ops.file.exportStep({ name: "Cone" })).data;
}
const CONE_MM3 = (Math.PI * 10 / 3) * (100 + 10 * (10 - 10 * Math.tan(Math.PI / 9)) + (10 - 10 * Math.tan(Math.PI / 9)) ** 2);

const LENGTH = /\( ?LENGTH_UNIT\(\) NAMED_UNIT\(\*\) SI_UNIT\(\.MILLI\.,\.METRE\.\) ?\)/u;
const ANGLE = /\( ?NAMED_UNIT\(\*\) PLANE_ANGLE_UNIT\(\) SI_UNIT\(\$,\.RADIAN\.\) ?\)/u;
const STERADIAN = "( NAMED_UNIT(*) SOLID_ANGLE_UNIT() SI_UNIT($,.STERADIAN.) )";
function swap(text: string, what: RegExp | string, by: string): string {
  const out = text.replace(what, by);
  expect(out).not.toBe(text);
  return out;
}
/** `text` with `entities` added at the end of its data. */
const added = (text: string, entities: string) => swap(text, /ENDSEC;\s*END-ISO-10303-21;/u, `${entities}ENDSEC;\nEND-ISO-10303-21;`);

/** `text` brought in by file.insert_step: the bodies' volumes and what the reply warned of. */
function imported(text: string): { volumes: number[]; warnings: readonly string[] } {
  const ops = new PilotCadOps(kernel, solver);
  const r = must(ops.execute("file.insert_step", { path: must(ops.addAsset(bytes(text))).asset, name: "F" }, meta(ops, "bring it in")));
  return { volumes: ops.getState().bodies.map((b) => b.measures.volume_mm3!), warnings: r.warnings };
}
function refusedImport(text: string): string {
  const ops = new PilotCadOps(kernel, solver);
  return refused(ops.execute("file.insert_step", { path: must(ops.addAsset(bytes(text))).asset }, meta(ops, "bring it in")), "BadParams").what;
}
const contextOf = (text: string) => /#(\d+) = \( ?GEOMETRIC_REPRESENTATION_CONTEXT\(3\)/u.exec(text)![1]!;
const unitAt = (text: string, unit: RegExp) => new RegExp(`#(\\d+) = ${unit.source}`, "u").exec(text)![1]!;

describe("what a STEP import guessed", () => {
  // Value: protects=upstream a_length_unit_the_file_cannot_state_is_named_in_the_warnings (#34933) with the size OCCT
  // reads; fails_when=a file without a length unit comes in at a guessed size and nothing says so, or a stated unit is
  // called a guess; why_new=#34933; seam=stepNotes unitNotes, the file.import_body warning.
  it("names a length unit the file does not state, and the size it was read at", () => {
    const text = boxStep(), context = contextOf(text), unit = unitAt(text, LENGTH);
    expect(imported(text)).toEqual({ volumes: [expect.closeTo(12000, 6)], warnings: [] });
    const at = (by: string, mm: number, words: string) => {
      const r = imported(swap(text, LENGTH, by));
      expect(r.warnings).toEqual([`the STEP file: representation context #${context}: ${words}`]);
      expect(r.volumes[0]! / (12000 * mm ** 3)).toBeCloseTo(1, 9);
    };
    at(STERADIAN, 1, "it names no length unit, so lengths are read as 1 mm per unit");
    at("( LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.WIBBLE.,.METRE.) )", 1000, `length unit #${unit} has an SI prefix STEP does not define (.WIBBLE.), so it is read as no prefix (1000 mm per unit)`);
    at("( LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT($,.RADIAN.) )", 1000, `length unit #${unit} names .RADIAN. in place of the metre, so lengths are read as 1000 mm per unit`);
    at("( LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.RADIAN.) )", 1, `length unit #${unit} names .RADIAN. in place of the metre, so lengths are read as 1 mm per unit`);
    at("( CONTEXT_DEPENDENT_UNIT('smoot') LENGTH_UNIT() NAMED_UNIT(*) )", 1, `length unit #${unit} has no size this reader can read, so lengths are read as 1 mm per unit`);
    // A stated conversion is none.
    const inch = added(swap(text, LENGTH, "( CONVERSION_BASED_UNIT('INCH',#9400) LENGTH_UNIT() NAMED_UNIT(*) )"), "#9400=LENGTH_MEASURE_WITH_UNIT(LENGTH_MEASURE(25.4),#9401);\n#9401=( LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.) );\n");
    expect(imported(inch).warnings).toEqual([]);
  });

  // Value: protects=upstream a_missing_angle_unit_is_named_only_where_an_angle_is_read (#37899), with what OCCT does: it
  // reads the angles as degrees (upstream: radians); fails_when=a cone of a file without an angle unit comes in misshapen
  // without a word, or a file without cones is warned of; why_new=#37899; seam=stepNotes angleNote, readsAngle.
  it("names a missing angle unit where the file holds an angle", () => {
    const cone = coneStep(), context = contextOf(cone);
    expect(imported(cone)).toEqual({ volumes: [expect.closeTo(CONE_MM3, 3)], warnings: [] });
    expect(imported(swap(boxStep(), ANGLE, STERADIAN)).warnings).toEqual([]);
    const none = swap(cone, ANGLE, STERADIAN);
    const words = `the STEP file: representation context #${context}: it names no plane angle unit, so angles are read as degrees`;
    expect(imported(none).warnings).toContain(words);
    const angle = /(CONICAL_SURFACE\('',#\d+,10\.,)0\.349065850399/u;
    expect(imported(swap(none, angle, "$120.")).volumes[0]).toBeCloseTo(CONE_MM3, 3);
    const wrong = swap(cone, ANGLE, "( NAMED_UNIT(*) PLANE_ANGLE_UNIT() SI_UNIT($,.METRE.) )");
    expect(stepNotes(bytes(wrong)).notes).toEqual([`representation context #${context}: plane angle unit #${unitAt(cone, ANGLE)} has no size this reader can read, so the file's angles may be misread`]);
  });
});

describe("what a STEP import left out", () => {
  /** Upstream's two free curves: a trimmed line with no name of its own in a set named Guides, and a line named Spine
   *  that two sets list; the set also lists a point. */
  const FREE = "#9101=CARTESIAN_POINT('',(0.,0.,0.));\n#9102=DIRECTION('',(1.,0.,0.));\n#9103=VECTOR('',#9102,1.);\n#9104=LINE('',#9101,#9103);\n#9105=TRIMMED_CURVE('',#9104,(PARAMETER_VALUE(0.)),(PARAMETER_VALUE(10.)),.T.,.PARAMETER.);\n#9106=TRIMMED_CURVE('Spine',#9104,(PARAMETER_VALUE(0.)),(PARAMETER_VALUE(20.)),.T.,.PARAMETER.);\n#9107=GEOMETRIC_CURVE_SET('Guides',(#9101,#9105,#9106));\n#9108=GEOMETRIC_SET('',(#9106));\n";
  const COUNTED = '2 free curve(s) ("Guides", "Spine")';

  // Value: protects=upstream #37884 (a_file_of_free_curves_alone_is_refused_saying_so): curves no edge uses are counted
  // once each, named, and said to be left out, also where OCCT drops them silently; a file of nothing else says that is
  // why nothing came in; fails_when=the curves are dropped without a word or counted twice; why_new=#37884;
  // seam=stepNotes freeCurves, Replayer.stepFile.
  it("counts and names the free curves", () => {
    const text = boxStep();
    const said = `the STEP file: ${COUNTED} not imported: curves that belong to no face or edge can't be imported yet`;
    const apart = added(text, `${FREE}#9109=SHAPE_REPRESENTATION('',(#9107,#9108),#${contextOf(text)});\n`);
    expect(imported(apart)).toEqual({ volumes: [expect.closeTo(12000, 6)], warnings: [said] });
    // In the part's own representation OCCT makes loose edges of them, which are not counted again.
    const beside = added(swap(text, /(ADVANCED_BREP_SHAPE_REPRESENTATION\('',\()/u, "$1#9107,"), FREE);
    expect(imported(beside).warnings).toEqual([said]);
    // The curve an edge lies on is that edge's.
    const line = /#(\d+) = LINE\(/u.exec(text)![1];
    expect(stepNotes(bytes(added(text, `#9107=GEOMETRIC_CURVE_SET('',(#${line}));\n#9109=SHAPE_REPRESENTATION('',(#9107),#${contextOf(text)});\n`))).notes.length).toBeLessThanOrEqual(1);
    const alone = `${text.slice(0, text.indexOf("DATA;") + 5)}\n${FREE}#9109=SHAPE_REPRESENTATION('',(#9107,#9108),$);\nENDSEC;\nEND-ISO-10303-21;\n`;
    expect(refusedImport(alone)).toContain(`the file holds only free curves, which can't be imported yet: ${COUNTED}`);
  });

  // Value: protects=upstream #35951 (an_assembly_cycle_with_no_top_level_product_is_said and its neighbours): products no
  // top-level product reaches are counted and the first named, a loop said only where there is one, and, as OCCT brings
  // none of their bodies in, that they are left out; fails_when=a part of the assembly is dropped without a word, or a
  // chain under a missing parent is called a loop; why_new=#35951; seam=stepNotes unreachedProducts.
  it("counts the products that no top-level product reaches", () => {
    const text = boxStep();
    const pd = /#(\d+) = PRODUCT_DEFINITION\(/u.exec(text)![1]!;
    const product = (n: number, name: string) => `#${n}=PRODUCT_DEFINITION('design','',#${n + 1},#9);\n#${n + 1}=PRODUCT_DEFINITION_FORMATION('','',#${n + 2});\n#${n + 2}=PRODUCT('${name}','${name}','',(#8));\n`;
    const usage = (n: number, parent: string | number, child: string | number) => `#${n}=NEXT_ASSEMBLY_USAGE_OCCURRENCE('${n}','','',#${parent},#${child},$);\n`;
    const notes = (extra: string) => stepNotes(bytes(added(text, extra))).notes;
    const loop = product(9200, "B") + product(9210, "Top") + usage(9300, pd, 9200) + usage(9301, 9200, pd);
    const cut = `2 product definition(s) are not reachable from any top-level product, and some of them are components of one another (first #${pd}, "Widget"): their assembly structure and the bodies they hold are left out`;
    expect(notes(loop)).toEqual([cut]);
    expect(refusedImport(added(text, loop))).toContain(cut);
    expect(notes(loop + usage(9302, 9200, 9210))[0]).toMatch(/^3 product definition\(s\) .*components of one another/u);
    // A chain under a product the file does not define is no loop.
    expect(notes(product(9200, "B") + usage(9300, 9999, pd) + usage(9301, pd, 9200))[0]).toMatch(/^2 product definition\(s\) are not reachable from any top-level product \(first/u);
    // The same loop under a top-level product is reached.
    expect(notes(loop + usage(9302, 9210, pd))).toEqual([]);
  });
});
