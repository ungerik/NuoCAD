// The Insert DXF dialog's filter set (src/sketch/dxfFilter.ts, NuoCAD's own): a DXF's entities sorted into the SVG
// filter's classes, its colours and its layers, and the text OK sends with the entities left out cut by their records.

import { describe, expect, it } from "vitest";
import { aciSwatch, classifyDxf, filteredDxf } from "../src/sketch/dxfFilter";
import { readDxfDrawing } from "../src/sketch/dxfRead";
import { DEFAULT_FILTER, filterRows, removedElements, setRow, togglePick } from "../src/sketch/svgFilter";
import { dxf, PLAN_DXF } from "./dxf-fixtures";


describe("the DXF filter", () => {
  // Value: protects=a DXF's entities land in the SVG filter's classes (text, hidden, fill, hatching, dimensions), its
  // colours (ACI, BYLAYER, true colour) and its layers, an entity's own records belonging to it; fails_when=a VERTEX,
  // SEQEND or ATTRIB becomes a unit of its own, a BYLAYER colour is not taken from the LAYER table, or a layer that is off
  // does not hide its entities; why_new=Insert DXF's dialog (the brief: the same filter set where it applies).
  it("sorts entities into classes, colours and layers", () => {
    const c = classifyDxf(PLAN_DXF);
    expect(c.error).toBeNull();
    expect(c.elements.map((e) => e.name)).toEqual(["LWPOLYLINE", "LINE", "TEXT", "LINE", "CIRCLE", "DIMENSION", "HATCH", "POLYLINE", "VERTEX", "VERTEX", "SEQEND", "INSERT", "ATTRIB", "SEQEND"]);
    expect(c.units.map((u) => u.el)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 11]);
    expect(c.units.map((u) => u.kind)).toEqual(["shape", "shape", "text", "shape", "shape", "shape", "shape", "shape", "use"]);
    expect(c.units.map((u) => u.classes)).toEqual([[], [], ["text"], ["hidden"], [], ["arrows"], ["hatching"], [], []]);
    expect(c.units.map((u) => u.colour)).toEqual(["aci:7", "aci:1", "aci:1", "aci:3", "#ff8000", "aci:1", "aci:7", "aci:7", "aci:7"]);
    expect(c.units.map((u) => u.pieces.length)).toEqual([4, 1, 1, 1, 1, 0, 0, 1, 1]);
    expect(c.layers.map((l) => l.name)).toEqual(["WALLS", "NOTES", "OFF"]);
    const rows = filterRows(c, DEFAULT_FILTER);
    const row = (label: string) => rows.find((r) => r.label === label)!;
    expect(row("Text")).toMatchObject({ count: 1, on: false });
    expect(row("Dimensions, arrowheads and ticks")).toMatchObject({ count: 1, on: false });
    expect(row("Hatching")).toMatchObject({ count: 1, on: false });
    expect(row("ACI 1 red")).toMatchObject({ group: "colour", count: 3, swatch: "#ff0000" });
    expect(row("ACI 7 white/black")).toMatchObject({ count: 4, swatch: "currentColor" });
    expect(row("#ff8000")).toMatchObject({ count: 1, swatch: "#ff8000" });
    expect(row("WALLS")).toMatchObject({ group: "layer", count: 5, help: 'the entities on layer "WALLS"' });
    // A solid HATCH is a fill, not hatching; an invisible entity and one in paper space are hidden.
    const more = classifyDxf(dxf(0, "SECTION", 2, "ENTITIES", 0, "HATCH", 8, "0", 70, 1, 0, "LINE", 8, "0", 60, 1, 10, 0, 20, 0, 11, 1, 21, 0, 0, "LINE", 8, "0", 67, 1, 10, 0, 20, 0, 11, 1, 21, 0, 0, "SOLID", 8, "0", 0, "ENDSEC", 0, "EOF"));
    expect(more.units.map((u) => u.classes)).toEqual([["fill"], ["hidden"], ["hidden"], ["fill"]]);
  });

  // Value: protects=what OK sends is the file minus the entities left out, each with its own records, and still a DXF
  // the insert reads; fails_when=a POLYLINE leaves its VERTEX records behind, an INSERT its ATTRIBs, or a cut takes a
  // neighbour's groups; why_new=Insert DXF's dialog.
  it("cuts the entities left out, with the records they own", () => {
    const c = classifyDxf(PLAN_DXF);
    const kinds = (text: string) => readDxfDrawing(text).geometry.map((g) => g.kind);
    expect(kinds(PLAN_DXF)).toEqual(["line", "line", "line", "line", "line", "text", "line", "circle", "line", "line"]);
    // Text, the hidden line, the dimension and the hatch are left out by default.
    expect(removedElements(c, DEFAULT_FILTER)).toEqual([2, 3, 5, 6]);
    const sent = filteredDxf(c, DEFAULT_FILTER);
    expect(kinds(sent)).toEqual(["line", "line", "line", "line", "line", "circle", "line", "line"]);
    expect(sent).not.toContain("DIMENSION");
    expect(sent).not.toContain("\nHi\n");
    expect(sent).toContain("VERTEX");
    // The NOTES layer off, then the polyline and the insert picked out: their VERTEX, ATTRIB and SEQEND records go too.
    let f = setRow(DEFAULT_FILTER, "layer:1", false);
    f = togglePick(c, togglePick(c, f, 7), 11);
    const cut = filteredDxf(c, f);
    expect(kinds(cut)).toEqual(["line", "line", "line", "line", "circle"]);
    expect(cut).not.toMatch(/VERTEX|ATTRIB|SEQEND|INSERT/);
    expect(classifyDxf(cut).elements.map((e) => e.name)).toEqual(["LWPOLYLINE", "CIRCLE"]);
    // Nothing left out: the file as it was.
    expect(filteredDxf(c, { ...DEFAULT_FILTER, classes: { text: true, hidden: true, arrows: true, hatching: true } })).toBe(PLAN_DXF);
  });

  // Value: protects=a file the reader refuses still opens with why, and the ACI swatches; fails_when=a DWG throws out of
  // the dialog, or the swatches drift from AutoCAD's fixed colours; why_new=Insert DXF's dialog.
  it("says why a file cannot be read, and draws ACI swatches", () => {
    const dwg = classifyDxf("AC1032\0\0\0");
    expect(dwg.error).toMatch(/DWG/);
    expect(dwg.geometry).toEqual([]);
    expect([1, 5, 7, 8, 10, 250, 255].map(aciSwatch)).toEqual(["#ff0000", "#0000ff", "currentColor", "#808080", "#ff0000", "#333333", "#ffffff"]);
    expect(aciSwatch(11)).toBe("#ff8080");
    expect(aciSwatch(90)).toBe("#00ff00");
    expect([0, 256, 1.5].map(aciSwatch)).toEqual([null, null, null]);
  });
});
