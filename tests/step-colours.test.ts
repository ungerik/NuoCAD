// STEP colours both ways (step AP3 of docs/plans/2026-11-18-extensions-mesh-assemblies.md): file.export_step writes the
// looks the bodies and faces show as named surface colours with their opacity, and file.insert_step reads a file's colours
// back as the imported bodies' looks, outside the design's own (upstream crates/kernel-solidcore/src/step_in/mod.rs
// find_colour and dress_with, crates/doc/src/appearance.rs display_look_with_look and imported_face_colors, at
// b01cd9515700).

import { unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { DesignOps } from "../src/ops/cadops.js";
import { LIBRARY, unnamedColour } from "../src/ops/appearance.js";
import { colourName, readStepText, stepPaints, type StepText, withColourNames } from "../src/ops/step.js";
import { THREEMF_MODEL } from "../src/ops/threemf.js";
import { box, kernel, meta, must, solver } from "./support.js";

/** What the file paints its one shape `entity` with, of `faceCount` faces. */
const stepPaint = (t: StepText, entity: number | null, faceCount: number) => stepPaints(t, [{ entity, faceCount }])[0]!;

type Shown = { name: string; appearance: { name: string; color: string; opacity: number } | null; faces: { face: number; appearance: { name: string; color: string; opacity: number } }[] };
const shown = (ops: DesignOps, body: string) => (must(ops.appearance.list({ body })) as { body: Shown }).body;

/** A design of one box, `Part` (40 × 30 × 10), its body red ABS and its top a half see-through custom blue. */
function paintedBox(): { ops: DesignOps; step: string } {
  const ops = new DesignOps(kernel, solver);
  const { extrude } = box(ops, { name: "Part", distance: 10 });
  must(ops.appearance.assign({ bodies: ["Part"], appearance: "ABS - Red" }, meta(ops, "red")));
  must(ops.appearance.assign({ faces: [{ step: extrude.feature, role: "top" }], color: "#2040bf", opacity: 0.5 }, meta(ops, "a blue top")));
  return { ops, step: extrude.feature };
}

/** `text` brought into a fresh design with file.insert_step. */
function imported(text: string): { ops: DesignOps; feature: string; body: string } {
  const ops = new DesignOps(kernel, solver);
  const a = must(ops.addAsset(new TextEncoder().encode(text)));
  const r = must(ops.execute("file.insert_step", { path: a.asset, name: "Fixture" }, meta(ops, "bring it in")));
  return { ops, feature: r.generated!["body-1"]!, body: r.created_bodies![0]! };
}

describe("STEP colours (AP3)", () => {
  // Value: protects=the colours go out as the look's own sRGB values (OCCT takes linear colours and writes sRGB, so a look
  // given as is came out lighter), named with the look's name, the see-through face with its transparency; fails_when=
  // the colour is passed to OCCT unconverted (0x20 written as 0.389), the name is left empty, or the face colour lands on
  // the body; why_new=AP3; seam=the kernel's writeStep and withColourNames; no_claim=another reader's display of it.
  it("writes each look's own colour, its name and its opacity", () => {
    const { ops } = paintedBox();
    const text = must(ops.file.exportStep({})).data;
    const colours = [...text.matchAll(/COLOUR_RGB\('([^']*)',([^,]+),([^,]+),([^)]+)\)/gu)].map((m) => [m[1], ...m.slice(2).map((x) => Math.round(Number(x) * 255))]);
    const red = LIBRARY.find((l) => l.name === "ABS - Red")!.color;
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(red.slice(i, i + 2), 16));
    // The face's plain colour is a Custom look, which names nothing (upstream file_name).
    expect(colours).toEqual([["ABS - Red", r, g, b], ["", 32, 64, 191]]);
    expect(text).toMatch(/SURFACE_STYLE_TRANSPARENT\(0\.5\)/u);
    expect(text).toMatch(/OVER_RIDING_STYLED_ITEM/u);
  });

  // Value: protects=a file exported with looks comes back in them: the body in its named colour, the top face in its
  // own, the other faces in the body's, by the import's own face numbering; fails_when=faces are matched in another order
  // than the shell's, the transparency is dropped, or the name is lost; why_new=AP3; seam=stepPaints over readStepText,
  // file.import_body's paint, Replayer.resolveLooks; no_claim=files whose reader heals faces (their face colours are left
  // out).
  it("reads the colours of a file it wrote back onto the body and its face", () => {
    const { ops } = paintedBox();
    const { ops: back, body } = imported(must(ops.file.exportStep({})).data);
    const s = shown(back, body);
    expect(s.appearance).toMatchObject({ name: "ABS - Red", opacity: 1 });
    expect(s.faces).toHaveLength(1);
    expect(s.faces[0]!.appearance).toEqual({ name: "Custom(32,64,191,0.5)", color: "#2040bf", opacity: 0.5 });
    // The top is the face whose centre is highest.
    const faces = back.getState().steps.find((x) => x.command === "file.import_body")!.topology!.faces;
    const highest = faces.reduce((a, f) => (f.center[2] > a.center[2] ? f : a));
    expect(s.faces[0]!.face).toBe(highest.index);
    const listed = must(back.appearance.list({})) as { in_design: { name: string; sources: string[]; imported_bodies: string[]; imported_faces: unknown[] }[] };
    expect(listed.in_design.map((l) => [l.name, l.sources, l.imported_bodies, l.imported_faces.length])).toEqual([
      ["ABS - Red", ["imported"], [body], 0],
      ["Custom(32,64,191,0.5)", ["imported"], [], 1],
    ]);
    // Picked up, the body gives the file's colour (outside the chain, the display's fallback).
    expect((must(back.appearance.pickUp({ target: { body } })) as { look: { name: string } }).look).toMatchObject({ name: "ABS - Red" });
  });

  // Value: protects=the design's looks beat the file's: a component look hides the file's body colour but keeps its face
  // colours, a body look hides both, a face look beats the file's face colour, and the export writes what shows;
  // fails_when=imported paint outranks an assignment, or a component look clears the file's faces (upstream keeps them);
  // why_new=AP3; seam=Replayer.resolveLooks; no_claim=material looks (tests/materials.test.ts).
  it("lets the design's looks win over the file's", () => {
    const { ops } = paintedBox();
    const { ops: back, body, feature } = imported(must(ops.file.exportStep({})).data);
    const component = back.getState().bodies.find((b) => b.name === body)!.component;
    must(back.appearance.assign({ components: [component], appearance: "Brass - Polished" }, meta(back, "brass")));
    let s = shown(back, body);
    expect([s.appearance?.name, s.faces.length]).toEqual(["Brass - Polished", 1]);
    must(back.appearance.assign({ faces: [{ step: feature, role: "f1" }], appearance: "Rubber - Black" }, meta(back, "a black face")));
    s = shown(back, body);
    expect(s.faces.map((f) => f.appearance.name).sort()).toEqual(["Custom(32,64,191,0.5)", "Rubber - Black"].sort());
    must(back.appearance.assign({ bodies: [body], appearance: "Steel - Satin" }, meta(back, "steel")));
    s = shown(back, body);
    expect([s.appearance?.name, s.faces.map((f) => f.appearance.name)]).toEqual(["Steel - Satin", ["Rubber - Black"]]);
  });

  // Value: protects=imported paint follows its faces through a later step: a pocket cut into another face leaves the
  // coloured top coloured; fails_when=paint is matched by face index (which the cut renumbers) and lands on a side;
  // why_new=AP3; seam=Replayer.resolveLooks through faceLookIndices; no_claim=a face the later step split (each piece is
  // painted, as a face look's pieces are).
  it("keeps a face's colour through a later step", () => {
    const { ops } = paintedBox();
    const { ops: back, body, feature } = imported(must(ops.file.exportStep({})).data);
    const faces = back.getState().steps.find((x) => x.stepId === feature)!.topology!.faces;
    const top = faces.reduce((a, f) => (f.center[2] > a.center[2] ? f : a));
    const bottom = faces.reduce((a, f) => (f.center[2] < a.center[2] ? f : a));
    const component = back.getState().bodies.find((b) => b.name === body)!.component;
    must(back.execute("component.activate", { component }, meta(back, "work in the import")));
    must(back.sketch.create({ plane: { face: { step: feature, role: bottom.role } } } as never, meta(back, "on the bottom")));
    must(back.sketch.circleCenter({ center: [20, 15], radius: 5 } as never, meta(back, "a pocket")));
    must(back.sketch.finish({}, meta(back, "done")));
    must(back.solid.extrude({ distance: 3, direction: "negative", operation: "cut", targets: [body] } as never, meta(back, "cut it")));
    const s = shown(back, body);
    expect(s.faces).toHaveLength(1);
    const st = back.getState();
    const cut = st.steps[st.steps.length - 1]!;
    const painted = (cut.topology ?? st.steps.find((x) => x.stepId === feature)!.topology)!.faces.find((f) => f.index === s.faces[0]!.face)!;
    expect(painted.center[2]).toBeCloseTo(top.center[2], 6);
  });

  // A file's colours belong to the body it brought in: they go along when the body moves, and its copy and its image have
  // them too, the face's on the face that corresponds.
  it("carries a file's colours along with a move, a copy and a mirror", () => {
    const { ops } = paintedBox();
    const { ops: back, body } = imported(must(ops.file.exportStep({})).data);
    const component = back.getState().bodies.find((b) => b.name === body)!.component;
    must(back.execute("component.activate", { component }, meta(back, "work in the import")));
    const moved = must(back.solid.move({ bodies: [body], translate: [0, 0, 100] }, meta(back, "up"))).feature;
    const copy = must(back.solid.move({ bodies: [body], translate: [60, 0, 0], copy: true, name: "Copy" }, meta(back, "a copy"))).feature;
    const image = must(back.solid.mirror({ bodies: [body], plane: "XY", name: "Image" }, meta(back, "an image"))).feature;
    // The painted top is 110 above the origin after the move, and as far below it on the image.
    for (const [name, step, z] of [[body, moved, 110], ["Copy", copy, 110], ["Image", image, -110]] as const) {
      const s = shown(back, name);
      expect(s.appearance).toMatchObject({ name: "ABS - Red" });
      expect(s.faces.map((f) => f.appearance.name)).toEqual(["Custom(32,64,191,0.5)"]);
      expect(back.getState().steps.find((x) => x.stepId === step)!.topology!.faces.find((f) => f.index === s.faces[0]!.face)!.center[2]).toBeCloseTo(z, 6);
    }
  });

  // Value: protects=a look of one of the eight pre-defined colours keeps its name: OCCT writes #ff0000 as
  // DRAUGHTING_PRE_DEFINED_COLOUR('red') (measured 2026-12-20), which an import would call 'red'; the export writes a
  // COLOUR_RGB with the look's name, as upstream's writer does; fails_when=a pure colour's name is lost on the way out or
  // a pure white face comes back named 'white'; why_new=the 2026-12-20 ship review; seam=withColourNames;
  // no_claim=another reader's handling of pre-defined colours.
  it("names pure colours as it names the others", () => {
    const ops = new DesignOps(kernel, solver);
    const { extrude } = box(ops, { name: "Part", distance: 10 });
    must(ops.appearance.assign({ bodies: ["Part"], color: "#ff0000", name: "Brake Red" }, meta(ops, "red")));
    must(ops.appearance.assign({ faces: [{ step: extrude.feature, role: "top" }], color: "#ffffff" }, meta(ops, "white")));
    const text = must(ops.file.exportStep({})).data;
    expect(text).not.toMatch(/DRAUGHTING_PRE_DEFINED_COLOUR/u);
    expect(text).toMatch(/COLOUR_RGB\('Brake Red',1\.,0\.,0\.\)/u);
    const { ops: back, body } = imported(text);
    const s = shown(back, body);
    expect([s.appearance?.name, s.faces.map((f) => f.appearance.name)]).toEqual(["Brake Red", ["Custom(255,255,255)"]]);
  });
});

describe("reading a file's colours", () => {
  /** A STEP file of a styled cube's entities: its solid #101 in `styles`. */
  const file = (styles: string) => `ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n#101=MANIFOLD_SOLID_BREP('Cube',#102);\n#102=CLOSED_SHELL('',(#103,#104,#105));\n#103=ADVANCED_FACE('',(),#9,.T.);\n#104=ADVANCED_FACE('',(),#9,.T.);\n#105=ADVANCED_FACE('',(),#9,.T.);\n${styles}ENDSEC;\nEND-ISO-10303-21;\n`;
  const style = (id: number, item: string, colour: string, extra = "") =>
    `#${id}=STYLED_ITEM('',(#${id + 1}),${item});\n#${id + 1}=PRESENTATION_STYLE_ASSIGNMENT((#${id + 2}));\n#${id + 2}=SURFACE_STYLE_USAGE(.BOTH.,#${id + 3});\n#${id + 3}=SURFACE_SIDE_STYLE('',(#${id + 4}${extra}));\n#${id + 4}=SURFACE_STYLE_FILL_AREA(#${id + 5});\n#${id + 5}=FILL_AREA_STYLE('',(#${id + 6}));\n#${id + 6}=FILL_AREA_STYLE_COLOUR('',#${id + 7});\n#${id + 7}=${colour};\n`;
  const paint = (styles: string) => stepPaint(readStepText(new TextEncoder().encode(file(styles))), 101, 3);

  // Value: protects=upstream's colour reading, case by case from its colour_names test: COLOUR_RGB's name kept (trimmed,
  // escapes read, control characters dropped, a blank one none), a pre-defined colour called by its name, a see-through
  // style's opacity, a face's over-riding colour by its place in the shell, the first style of an item winning;
  // fails_when=any of these reads otherwise; why_new=AP3; seam=readStepText's styling and stepPaints; no_claim=complex
  // instances, which no exporter writes colours as.
  it("reads colours, names, opacity and faces as upstream does", () => {
    expect(paint(style(70, "#101", "COLOUR_RGB('Steel - Satin',1.,0.5,0.)"))).toEqual({ body: { color: "#ff8000", opacity: 1, name: "Steel - Satin" }, faces: [] });
    expect(paint(style(70, "#101", "COLOUR_RGB('  Blue  ',0.,0.,1.)"))?.body?.name).toBe("Blue");
    expect(paint(style(70, "#101", "COLOUR_RGB('   ',0.,0.,1.)"))?.body?.name).toBeNull();
    expect(paint(style(70, "#101", "COLOUR_RGB('Bl\\X2\\00E9\\X0\\',0.,0.,1.)"))?.body?.name).toBe("Blé");
    expect(paint(style(70, "#101", "DRAUGHTING_PRE_DEFINED_COLOUR('red')"))?.body).toEqual({ color: "#ff0000", opacity: 1, name: "red" });
    expect(paint(style(70, "#101", "COLOUR_RGB('Smoked',0.4,0.4,0.4)", ",#90") + "#90=SURFACE_STYLE_TRANSPARENT(0.5);\n")?.body).toEqual({ color: "#666666", opacity: 0.5, name: "Smoked" });
    expect(paint(style(70, "#101", "COLOUR_RGB('Body grey',0.5,0.5,0.5)") + style(80, "#104", "COLOUR_RGB('Accent',0.,0.,1.)"))?.faces).toEqual([[1, { color: "#0000ff", opacity: 1, name: "Accent" }]]);
    expect(paint(style(70, "#101", "COLOUR_RGB('First',1.,0.,0.)") + style(80, "#101", "COLOUR_RGB('Second',0.,1.,0.)"))?.body?.name).toBe("First");
    // A curve style's colour is the edges', not the surface's.
    expect(paint(`#70=STYLED_ITEM('',(#71),#101);\n#71=PRESENTATION_STYLE_ASSIGNMENT((#72));\n#72=CURVE_STYLE('',#73,#74,#75);\n#75=COLOUR_RGB('Edge',1.,0.,0.);\n`)).toBeNull();
    // A face list of another length than the body's: no face is painted.
    expect(stepPaint(readStepText(new TextEncoder().encode(file(style(80, "#104", "COLOUR_RGB('Accent',0.,0.,1.)")))), 101, 4)).toBeNull();
    expect(colourName("x".repeat(300))?.length).toBe(128);
  });

  // Value: protects=upstream a_face_styled_apart_on_its_two_sides_takes_its_outside (#38496): the outside's colour and
  // see-through part are the face's, whichever is listed first, the inside's only where nothing styles the outside;
  // fails_when=the walk takes the style it meets first, or the inside's transparency lands on the outside's colour;
  // why_new=#38496; seam=step.ts stepColours.
  it("takes a face's outside colour where the file styles its two sides apart", () => {
    const usage = (id: number, side: string, red: string, clear?: string) =>
      `#${id}=SURFACE_STYLE_USAGE(.${side}.,#${id + 1});\n#${id + 1}=SURFACE_SIDE_STYLE('',(#${id + 2}${clear ? `,#${id + 6}` : ""}));\n#${id + 2}=SURFACE_STYLE_FILL_AREA(#${id + 3});\n#${id + 3}=FILL_AREA_STYLE('',(#${id + 4}));\n#${id + 4}=FILL_AREA_STYLE_COLOUR('',#${id + 5});\n#${id + 5}=COLOUR_RGB('',${red},0.,0.);\n${clear ? `#${id + 6}=SURFACE_STYLE_TRANSPARENT(${clear});\n` : ""}`;
    const read = (usages: string, order: string) => {
      const faces = paint(`#70=STYLED_ITEM('',(#71),#104);\n#71=PRESENTATION_STYLE_ASSIGNMENT((${order}));\n${usages}`)!.faces;
      expect(faces.map(([k]) => k)).toEqual([1]);
      return [faces[0]![1].color, faces[0]![1].opacity];
    };
    const [outside, inside] = [usage(80, "POSITIVE", "0.6"), usage(90, "NEGATIVE", "1.", "0.5")];
    for (const order of ["#80,#90", "#90,#80"]) expect(read(outside + inside, order), order).toEqual(["#990000", 1]);
    expect(read(usage(80, "BOTH", "0.6", "0.25") + inside, "#80,#90")).toEqual(["#990000", 0.75]);
    expect(read(inside, "#90")).toEqual(["#ff0000", 0.5]);
    // The inside styled by an item of its own, after the outside's.
    const apart = "#75=STYLED_ITEM('',(#76),#104);\n#76=PRESENTATION_STYLE_ASSIGNMENT((#90));\n";
    expect(read(apart + outside + inside, "#80")).toEqual(["#990000", 1]);
  });

  // Value: protects=faces found by their place in a solid with a void (outer shell first, then the void's), through an
  // ORIENTED_FACE, in a surface model's shells, and a file whose oriented shell leads back to itself read without
  // recursing forever; fails_when=a void's faces are skipped or come first, an ORIENTED_FACE is taken for the face, or a
  // cycle overflows the stack and fails the import; why_new=the 2026-12-20 ship review; seam=stepFaces through stepPaints;
  // no_claim=OCCT's own order for such files (the round trip above checks it for a plain solid).
  it("finds faces through voids, oriented faces and surface models", () => {
    const blue = "COLOUR_RGB('Accent',0.,0.,1.)";
    const text = (data: string) => readStepText(new TextEncoder().encode(`ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n${data}ENDSEC;\nEND-ISO-10303-21;\n`));
    const faces = "#103=ADVANCED_FACE('',(),#9,.T.);\n#104=ADVANCED_FACE('',(),#9,.T.);\n#112=ADVANCED_FACE('',(),#9,.T.);\n";
    const voided = text(`#101=BREP_WITH_VOIDS('V',#102,(#110));\n#102=CLOSED_SHELL('',(#103,#120));\n#120=ORIENTED_FACE('',*,#104,.F.);\n#110=ORIENTED_CLOSED_SHELL('',*,#111,.F.);\n#111=CLOSED_SHELL('',(#112));\n${faces}${style(80, "#112", blue)}${style(90, "#104", blue)}`);
    expect(stepPaint(voided, 101, 3)?.faces.map(([k]) => k)).toEqual([1, 2]);
    const model = text(`#101=SHELL_BASED_SURFACE_MODEL('S',(#102,#111));\n#102=OPEN_SHELL('',(#103,#104));\n#111=OPEN_SHELL('',(#112));\n${faces}${style(80, "#112", blue)}`);
    expect(stepPaint(model, 101, 3)?.faces.map(([k]) => k)).toEqual([2]);
    const cyclic = text(`#101=BREP_WITH_VOIDS('V',#102,(#110));\n#102=CLOSED_SHELL('',(#103));\n#110=ORIENTED_CLOSED_SHELL('',*,#110,.F.);\n${faces}${style(70, "#101", blue)}`);
    expect(stepPaint(cyclic, 101, 1)).toEqual({ body: { color: "#0000ff", opacity: 1, name: "Accent" }, faces: [] });
  });

  // Value: protects=upstream's unnamed colour name (two decimals, a trailing zero dropped, none when opaque) and the
  // export's naming of OCCT's empty COLOUR_RGB names, a plain Custom naming none; fails_when=the format differs from
  // upstream's, so the same colour reads differently in each app; why_new=AP3; seam=unnamedColour, withColourNames;
  // no_claim=none.
  it("names colours as upstream does", () => {
    expect(unnamedColour("#c4c7cc", 1)).toBe("Custom(196,199,204)");
    expect(unnamedColour("#d2e2f0", 0.35)).toBe("Custom(210,226,240,0.35)");
    expect(unnamedColour("#d2e2f0", 0.5)).toBe("Custom(210,226,240,0.5)");
    expect(unnamedColour("#000000", 0)).toBe("Custom(0,0,0,0.0)");
    const text = file(style(80, "#101", "COLOUR_RGB('',1.,0.501960784314,\n  0.)") + style(90, "#104", "COLOUR_RGB('',0.,0.,1.)"));
    const named = withColourNames(text, [{ name: "Cube", look: { name: "Orange's" }, faces: [[1, { name: "Custom" }]] }]);
    expect(named).toContain("#87 = COLOUR_RGB('Orange''s',1.,0.501960784314,\n  0.);");
    expect(named).toContain("#97 = COLOUR_RGB('',0.,0.,1.);");
  });
});

describe("STEP colours the final review found wanting (2026-12-20)", () => {
  // Value: protects=two looks of one colour under two names (and opacities) come back each under its own name: OCCT writes
  // one COLOUR_RGB for every item of a colour, so the export gives an item whose look is named otherwise a colour of its
  // own; fails_when=the names are keyed by colour alone (all three came back `Glass`); why_new=the 2026-12-20 Codex
  // review, finding 8; seam=withColourNames; no_claim=none.
  it("keeps the names of looks that share a colour", () => {
    const ops = new DesignOps(kernel, solver);
    box(ops, { name: "A" });
    box(ops, { p0: [50, 0], p1: [60, 10], name: "B" });
    box(ops, { p0: [80, 0], p1: [90, 10], name: "C" });
    must(ops.appearance.assign({ bodies: ["A"], color: "#2040bf", name: "Glass", opacity: 0.25 }, meta(ops, "glass")));
    must(ops.appearance.assign({ bodies: ["B"], color: "#2040bf", name: "Plate" }, meta(ops, "plate")));
    must(ops.appearance.assign({ bodies: ["C"], color: "#2040bf", name: "Other" }, meta(ops, "other")));
    const back = new DesignOps(kernel, solver);
    const a = must(back.addAsset(new TextEncoder().encode(must(ops.file.exportStep({})).data)));
    const r = must(back.execute("file.insert_step", { path: a.asset }, meta(back, "bring them in")));
    expect(r.created_bodies!.map((b) => [b, shown(back, b).appearance])).toEqual([
      ["A", { name: "Glass", color: "#2040bf", opacity: 0.25 }],
      ["B", { name: "Plate", color: "#2040bf", opacity: 1 }],
      ["C", { name: "Other", color: "#2040bf", opacity: 1 }],
    ]);
  });

  // Value: protects=a body whose name holds the text of a colour instance keeps it: the export names colours instance by
  // instance from each one's head, never inside a string; fails_when=a regex over the whole text rewrites the name's inner
  // `COLOUR_RGB('',…)` and its quote ends the string early, a malformed file; why_new=the 2026-12-20 adversarial review,
  // finding 1; seam=withColourNames; no_claim=OCCT reading such a name back.
  it("leaves a colour's text inside a body's name alone", () => {
    const ops = new DesignOps(kernel, solver);
    const odd = "x COLOUR_RGB('',1.,0.,0.) y";
    box(ops, { name: odd });
    must(ops.appearance.assign({ bodies: [odd], color: "#ff0000", name: "Brake Red" }, meta(ops, "red")));
    const text = must(ops.file.exportStep({})).data;
    expect(text).toContain("'x COLOUR_RGB('''',1.,0.,0.) y'");
    // Read as NuoCAD reads it (OCCT's reader takes no body whose name holds two quotes in a row: a STEP limit of main's).
    const t = readStepText(new TextEncoder().encode(text));
    const [solid, name] = [...t.named][0]!;
    expect(name).toBe(odd);
    expect(stepPaint(t, solid, 6)?.body).toEqual({ color: "#ff0000", opacity: 1, name: "Brake Red" });
  });

  // Value: protects=comments inside a colour's and a styled item's parameters are skipped, as the reader skips them
  // between instances; fails_when=a comment is read as a parameter and shifts the colour's values or the item's styles,
  // dropping both colours; why_new=the 2026-12-20 Codex review, finding 10; seam=stepParams; no_claim=a comment between
  // a type's name and its `(`.
  it("reads colours with comments among their parameters", () => {
    const { ops } = paintedBox();
    const text = must(ops.file.exportStep({})).data.replace(/COLOUR_RGB\(/gu, "COLOUR_RGB(/*name*/").replace(/STYLED_ITEM\('color',/gu, "STYLED_ITEM('color',/* styles */");
    expect(text).toContain("/* styles */");
    const { ops: back, body } = imported(text);
    const s = shown(back, body);
    expect([s.appearance?.name, s.faces.map((f) => f.appearance.name)]).toEqual(["ABS - Red", ["Custom(32,64,191,0.5)"]]);
  });

  // Value: protects=a face colour the file gives stays outside the chain: appearance.chain reports no face look of its
  // own (the design gave none, so no clear can take it), while copy still answers the colour it shows; fails_when=the
  // chain reads the display's map and calls the file's colour the face's override; why_new=the 2026-12-20 reviews (Codex
  // 13, Claude 5); seam=chainOf; no_claim=none.
  it("keeps a file's face colour out of the chain", () => {
    const { ops } = paintedBox();
    const { ops: back, body } = imported(must(ops.file.exportStep({})).data);
    const face = shown(back, body).faces[0]!.face;
    const chain = must(back.appearance.chain({ target: { body, face } })) as { steps: { step: string; look: { name: string } | null }[]; active: string | null };
    expect(chain.steps.map((x) => [x.step, x.look?.name ?? null])).toEqual([["face", null], ["body", null], ["component", null], ["material", null]]);
    expect(chain.active).toBeNull();
    expect((must(back.appearance.copy({ target: { body, face } })) as { look: { name: string } }).look.name).toBe("Custom(32,64,191,0.5)");
  });

  // Value: protects=a hostile file's styles nested hundreds of thousands deep read as no colour, never a stack overflow
  // that fails an import of geometry that came in before colours were read; fails_when=stepParams recurses without a
  // bound (RangeError out of stepPaints); why_new=the 2026-12-20 adversarial review, finding 2; seam=stepParams'
  // PARAMS_DEPTH, stepPaints' catch; no_claim=none.
  it("reads a style nested past any depth as no colour", () => {
    const deep = "(".repeat(200_000) + ")".repeat(200_000);
    const text = `ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n#101=MANIFOLD_SOLID_BREP('Cube',#102);\n#102=CLOSED_SHELL('',(#103));\n#103=ADVANCED_FACE('',(),#9,.T.);\n#80=STYLED_ITEM('',(${deep},#81),#101);\n#81=PRESENTATION_STYLE_ASSIGNMENT((#82));\n#82=SURFACE_STYLE_USAGE(.BOTH.,#83);\n#83=SURFACE_SIDE_STYLE('',(#84));\n#84=SURFACE_STYLE_FILL_AREA(#85);\n#85=FILL_AREA_STYLE('',(#86));\n#86=FILL_AREA_STYLE_COLOUR('',#87);\n#87=COLOUR_RGB('Accent',0.,0.,1.);\nENDSEC;\nEND-ISO-10303-21;\n`;
    const t = readStepText(new TextEncoder().encode(text));
    expect(() => stepPaint(t, 101, 1)).not.toThrow();
    // The list too deep is skipped whole; the style after it still reads.
    expect(stepPaint(t, 101, 1)?.body).toEqual({ color: "#0000ff", opacity: 1, name: "Accent" });
  });

  // Value: protects=a surface model of several shells, which the kernel's reader brings in as a body per shell all with
  // the model's number, paints each body with its own shell's face colours; fails_when=each body's face count is compared
  // with all the model's faces and every face colour is dropped; why_new=the 2026-12-20 Codex review, finding 9;
  // seam=stepPaints; no_claim=a model whose shells the reader merges or reorders.
  it("paints each shell of a surface model brought in as a body of its own", () => {
    const src = new DesignOps(kernel, solver);
    must(src.sketch.create({ plane: "XY" }, meta(src, "a sketch")));
    must(src.sketch.line({ points: [[0, 40], [10, 40]] }, meta(src, "a line")));
    must(src.sketch.finish({}, meta(src, "done")));
    must(src.surface.extrude({ curves: ["l1"], distance: 5, name: "S1" }, meta(src, "a wall")));
    must(src.sketch.create({ plane: "XY" }, meta(src, "a sketch")));
    must(src.sketch.line({ points: [[0, 60], [10, 60]] }, meta(src, "a line")));
    must(src.sketch.finish({}, meta(src, "done")));
    must(src.surface.extrude({ curves: ["l1"], distance: 5, name: "S2" }, meta(src, "another wall")));
    must(src.appearance.assign({ faces: [[5, 40, 2.5]], color: "#ff0000", name: "Red" }, meta(src, "red")));
    must(src.appearance.assign({ faces: [[5, 60, 2.5]], color: "#0000ff", name: "Blue" }, meta(src, "blue")));
    const data = must(src.file.exportStep({ name: "Walls" })).data;
    const one = /#(\d+) = SHELL_BASED_SURFACE_MODEL\('S1',\((#\d+)\)\)/u.exec(data)!;
    const two = /#(\d+) = SHELL_BASED_SURFACE_MODEL\('S2',\((#\d+)\)\)/u.exec(data)!;
    // One model of both shells, the second model no longer in the shape's representation.
    const merged = data.replace(one[0], `#${one[1]} = SHELL_BASED_SURFACE_MODEL('S',(${one[2]},${two[2]}))`).replace(new RegExp(`,#${two[1]}(?![0-9])`, "u"), "");
    const read = kernel.take({ op: "readStep", file: new TextEncoder().encode(merged), up: "z", frame: "file" });
    expect(read.shapes.map((x) => x.entity)).toEqual([Number(one[1]), Number(one[1])]);
    const back = new DesignOps(kernel, solver);
    const a = must(back.addAsset(new TextEncoder().encode(merged)));
    const r = must(back.execute("file.insert_step", { path: a.asset }, meta(back, "bring it in")));
    expect(r.created_bodies!.map((b) => shown(back, b).faces.map((f) => f.appearance.name))).toEqual([["Red"], ["Blue"]]);
  });
});

describe("looks on placed parts (AP2 and AP3 with A1's placements)", () => {
  /** A design of a Base (the design's own, its top a see-through custom blue) and a component Bracket whose Block, in
   *  red ABS, is placed twice: at (0, 0, 2) and at (100, 0, 2). */
  function placedTwice(): DesignOps {
    const ops = new DesignOps(kernel, solver);
    const { extrude } = box(ops, { name: "Base", distance: 2 });
    must(ops.appearance.assign({ faces: [{ step: extrude.feature, role: "top" }], color: "#2040bf", opacity: 0.5 }, meta(ops, "a blue top")));
    must(ops.component.create({ name: "Bracket", transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 2] }, meta(ops, "the bracket part")));
    box(ops, { name: "Block", distance: 5 });
    must(ops.appearance.assign({ bodies: ["Block"], appearance: "ABS - Red" }, meta(ops, "red")));
    must(ops.component.activateParent({}, meta(ops, "back to the design")));
    must(ops.occurrence.copy({ component: "Bracket", transform: [1, 0, 0, 100, 0, 1, 0, 0, 0, 0, 1, 2] }, meta(ops, "a second bracket")));
    return ops;
  }
  const exported = (ops: DesignOps, params: Record<string, unknown> = {}) => must(ops.read("file.export_step", params)) as { data: string; structure: string };

  // Value: protects=the looks reach every shape of the file A1 writes: the assembly (the part's colour once, on the
  // product placed twice), structure: products and listed bodies flat (each placement its own solid, each in the
  // colour); and an import of the assembly brings the looks back onto the part and the face; fails_when=the assembly
  // writer drops the colour tool, a placement's solid goes out uncoloured, or the colour names are written for the flat
  // names only; why_new=the merge of AP3 with A1's XCAF writer; seam=the kernel's writeStep, file.export_step,
  // withColourNames; no_claim=another reader's display of it.
  it("writes the looks into an assembly, a product per body and a flat file of every placement", () => {
    const ops = placedTwice();
    const assembly = exported(ops);
    expect(assembly.structure).toBe("assembly");
    expect([...assembly.data.matchAll(/COLOUR_RGB\('([^']*)'/gu)].map((m) => m[1]).sort()).toEqual(["", "ABS - Red"]);
    expect(assembly.data).toMatch(/SURFACE_STYLE_TRANSPARENT\(0\.5\)/u);
    expect(exported(ops, { structure: "products" }).data).toMatch(/COLOUR_RGB\('ABS - Red'/u);

    // Listed bodies go flat, a solid per placement: both Block solids styled red.
    const flat = exported(ops, { bodies: ["Block"] }).data;
    const t = readStepText(new TextEncoder().encode(flat));
    const blocks = [...t.named].filter(([, n]) => n.startsWith("Block")).map(([id]) => id);
    expect(blocks).toHaveLength(2);
    for (const id of blocks) expect(stepPaint(t, id, 6)?.body).toMatchObject({ name: "ABS - Red", opacity: 1 });

    const { ops: back } = imported(assembly.data);
    expect(shown(back, "Block").appearance).toMatchObject({ name: "ABS - Red" });
    expect(shown(back, "Base").faces.map((f) => f.appearance.opacity)).toEqual([0.5]);
  });

  // Value: protects=file.save_mesh's 3MF gives each placement's object its body's look; fails_when=only the first
  // placement is coloured, or a placement takes the look of the body listed at its index (A1 writes more objects than
  // bodies); why_new=the merge of AP2 with A1's object per placement; seam=file.save_mesh meshObject over the placed
  // meshes; no_claim=none.
  it("colours every placement's object in a 3MF", () => {
    const ops = placedTwice();
    const r = must(ops.read("file.save_mesh", { format: "3mf" })) as { data: string };
    const xml = new TextDecoder().decode(unzipSync(Uint8Array.from(atob(r.data), (c) => c.charCodeAt(0)))[THREEMF_MODEL]!);
    const red = LIBRARY.find((l) => l.name === "ABS - Red")!.color.toUpperCase();
    const objects = [...xml.matchAll(/<object id="\d+" type="model" name="([^"]*)"( pid="1" pindex="(\d+)")?/gu)];
    const bases = [...xml.matchAll(/<base name="[^"]*" displaycolor="([^"]*)"\/>/gu)].map((m) => m[1]);
    const blockColours = objects.filter((o) => o[1]!.startsWith("Block")).map((o) => (o[3] === undefined ? null : bases[Number(o[3])]));
    expect(blockColours).toEqual([red, red]);
  });
});
