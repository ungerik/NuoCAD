// sketch.export_dxf (src/sketch/dxf.ts, src/ops/dxfops.ts), against upstream's crates/engine/src/cmd/sketch_import.rs
// tests at 578451de (export_dxf_default_is_byte_identical_to_before, export_dxf_layers_present,
// export_dxf_join_does_not_duplicate_holes, export_dxf_join_closed_lwpolyline_with_bulge, export_dxf_inch_design_round_trip),
// called through PilotCadOps as an agent would. NuoCAD has no DXF import yet, so the round trips read the text back with
// the small group-code reader below.

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import { exportDxf } from "../src/ops/dxfops.js";
import { addLine, addLineAt, addPoint, emptySketch } from "../src/sketch/model.js";
import { expectClose, kernel, meta, must, refused, solver } from "./support.js";

function open(): PilotCadOps {
  const ops = new PilotCadOps(kernel, solver);
  must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
  return ops;
}

/** The ENTITIES section's records: each entity's kind and its group codes in order. */
function entities(dxf: string): { kind: string; groups: [number, string][] }[] {
  const lines = dxf.split("\n");
  const pairs: [number, string][] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) pairs.push([Number(lines[i]!.trim()), lines[i + 1]!]);
  const from = pairs.findIndex(([c, v], i) => c === 2 && v === "ENTITIES" && pairs[i - 1]?.[1] === "SECTION");
  const out: { kind: string; groups: [number, string][] }[] = [];
  for (let i = from + 1; i < pairs.length && pairs[i]![1] !== "ENDSEC"; i++) {
    if (pairs[i]![0] === 0) out.push({ kind: pairs[i]![1], groups: [] });
    else out.at(-1)!.groups.push(pairs[i]!);
  }
  return out;
}
const all = (e: { groups: [number, string][] }, code: number) => e.groups.filter(([c]) => c === code).map(([, v]) => Number(v));

/** The area of a closed LWPOLYLINE: the shoelace of its vertices plus each bulged side's circular segment. */
function lwArea(e: { groups: [number, string][] }): number {
  const verts: { p: [number, number]; b: number }[] = [];
  for (const [c, v] of e.groups) {
    if (c === 10) verts.push({ p: [Number(v), 0], b: 0 });
    else if (c === 20) verts.at(-1)!.p[1] = Number(v);
    else if (c === 42) verts.at(-1)!.b = Number(v);
  }
  let a = 0;
  verts.forEach(({ p, b }, i) => {
    const q = verts[(i + 1) % verts.length]!.p;
    a += (p[0] * q[1] - q[0] * p[1]) / 2;
    if (b) {
      const sweep = 4 * Math.atan(b), chord = Math.hypot(q[0] - p[0], q[1] - p[1]), r = chord / (2 * Math.sin(Math.abs(sweep) / 2));
      a += Math.sign(sweep) * ((r * r) / 2) * (Math.abs(sweep) - Math.sin(Math.abs(sweep)));
    }
  });
  return a;
}

describe("sketch.export_dxf", () => {
  // Value: protects=upstream export_dxf_default_is_byte_identical_to_before: by default every drawn curve is an R12
  // LINE, ARC or CIRCLE on layer 0 in millimetres, null options are the default, and hostile options are typed
  // refusals; fails_when=the default output changes, a null is read as a value, or a bad option throws; why_new=the
  // sketch.export_dxf port; seam=none; no_claim=NuoCAD's writer bytes against upstream's (checked by hand, not here).
  it("writes every drawn curve as R12 by default, and refuses hostile options", () => {
    const ops = open();
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(ops, "a rectangle")));
    must(ops.sketch.circleCenter({ center: [15, 15], radius: 5 }, meta(ops, "a hole")));
    const out = must(ops.sketch.exportDxf({}));
    expect(out.dxf.startsWith("0\nSECTION\n2\nHEADER\n9\n$INSUNITS\n70\n4\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n")).toBe(true);
    expect(out.dxf.endsWith("0\nENDSEC\n0\nEOF\n")).toBe(true);
    const es = entities(out.dxf);
    expect(es.map((e) => e.kind)).toEqual(["LINE", "LINE", "LINE", "LINE", "CIRCLE"]);
    expect(out.entities).toBe(5);
    expect(out.dxf).toContain("\n40\n5.000000000\n");
    expect(es.every((e) => e.groups.find(([c]) => c === 8)?.[1] === "0")).toBe(true);
    for (const p of [{ units: null }, { layer: null }, { layers: null }, { join: null }, { path: null }, { units: null, layer: null, layers: null, join: null, path: null }]) {
      expect(must(ops.sketch.exportDxf(p as never)), JSON.stringify(p)).toEqual(out);
    }
    for (const p of [{ units: 123 }, { units: "unknown_unit" }, { layer: 456 }, { layers: 123 }, { layers: "all" }, { join: "true" }, { path: 123 }, { path: "/tmp/a.dxf" }, { sketch: "nope" }, { colour: "red" }]) {
      refused(ops.sketch.exportDxf(p as never), "BadParams");
    }
    // It is a read: nothing is logged, and execute refuses it.
    const revision = ops.getState().revision;
    must(ops.sketch.exportDxf({}));
    expect(ops.getState().revision).toBe(revision);
    refused(ops.execute("sketch.export_dxf", {}, meta(ops, "export")), "BadParams");
  });

  // Value: protects=upstream export_dxf_layers_present: one named layer holds everything; "roles" puts the outer outline
  // on OUTLINE and the hole on CUT, joined too; fails_when=a hole's circle lands on OUTLINE (its disc is also a profile)
  // or layer 0 keeps entities; why_new=the port; seam=profiles; no_claim=none.
  it("puts the profile on one named layer, or outer outlines on OUTLINE and holes on CUT", () => {
    const ops = open();
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [50, 50] }, meta(ops, "a square")));
    must(ops.sketch.circleCenter({ center: [25, 25], radius: 10 }, meta(ops, "a hole")));
    const cut = must(ops.sketch.exportDxf({ layer: "CUT" })).dxf;
    expect(cut).toContain("\n8\nCUT\n");
    expect(cut).not.toContain("\n8\n0\n");
    const roles = must(ops.sketch.exportDxf({ layers: "roles" }));
    const layerOf = entities(roles.dxf).map((e) => [e.kind, e.groups.find(([c]) => c === 8)?.[1]]);
    expect(layerOf).toEqual([["LINE", "OUTLINE"], ["LINE", "OUTLINE"], ["LINE", "OUTLINE"], ["LINE", "OUTLINE"], ["CIRCLE", "CUT"]]);
    const joined = must(ops.sketch.exportDxf({ join: true, layers: "roles" }));
    expect(joined.entities).toBe(2);
    expect(joined.dxf).toContain("AcDbPolyline");
    expect(joined.dxf).toContain("\n  8\nOUTLINE\n");
    expect(joined.dxf).toContain("\n  8\nCUT\n");
  });

  // Value: protects=upstream export_dxf_join_does_not_duplicate_holes: a plate with two holes joined is one outline and
  // two cuts, three LWPOLYLINEs, with or without roles; fails_when=each hole's disc is written as an outline too;
  // why_new=the port; seam=profiles; no_claim=none.
  it("joins a plate with two holes into one outline and two cuts", () => {
    const ops = open();
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [100, 80] }, meta(ops, "a plate")));
    must(ops.sketch.circleCenter({ center: [30, 40], radius: 5 }, meta(ops, "a hole")));
    must(ops.sketch.circleCenter({ center: [70, 40], radius: 8 }, meta(ops, "another")));
    for (const p of [{ join: true, layers: "roles" }, { join: true }]) {
      const out = must(ops.sketch.exportDxf(p));
      expect(out.entities, JSON.stringify(p)).toBe(3);
      const es = entities(out.dxf);
      expect(es.filter((e) => e.kind === "LWPOLYLINE"), JSON.stringify(p)).toHaveLength(3);
      // The outline's area and the holes', read back from the bulges.
      const areas = es.map(lwArea).map(Math.abs).sort((a, b) => a - b);
      expect(areas[0]).toBeCloseTo(Math.PI * 25, 6);
      expect(areas[1]).toBeCloseTo(Math.PI * 64, 6);
      expect(areas[2]).toBeCloseTo(8000, 6);
    }
  });

  // Value: protects=upstream export_dxf_join_closed_lwpolyline_with_bulge: a quarter pie joined is one closed
  // LWPOLYLINE (flags 129) whose arc side carries the bulge tan(π/8), and its area read back is the quarter disc;
  // fails_when=the bulge's sign or size is wrong (the area moves) or the loop is left open; why_new=the port; seam=none;
  // no_claim=re-import (NuoCAD has no sketch.insert_dxf; the group-code reader stands in).
  it("joins a quarter pie into one closed LWPOLYLINE with the arc's bulge", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [10, 0]] }, meta(ops, "a line")));
    must(ops.sketch.arcCenterPoint({ center: [0, 0], start: [10, 0], end: [0, 10] }, meta(ops, "a quarter arc")));
    must(ops.sketch.line({ points: [[0, 10], [0, 0]] }, meta(ops, "back")));
    const out = must(ops.sketch.exportDxf({ join: true }));
    const [poly] = entities(out.dxf);
    expect(poly?.kind).toBe("LWPOLYLINE");
    expect(all(poly!, 70)).toEqual([129]);
    expect(all(poly!, 42).some((b) => Math.abs(Math.abs(b) - Math.tan(Math.PI / 8)) < 1e-6)).toBe(true);
    expect(Math.abs(lwArea(poly!) - (Math.PI * 100) / 4)).toBeLessThan(1e-4);
    expect(out.dxf.startsWith("  0\nSECTION\n  2\nHEADER\n  9\n$ACADVER\n  1\nAC1015\n")).toBe(true);
  });

  // Value: protects=upstream export_dxf_inch_design_round_trip, in inches (NuoCAD has no document units, so "design" is
  // millimetres): a 2 in by 3 in rectangle exports as 2 and 3 with $INSUNITS 1, joined too; fails_when=the geometry is
  // not scaled or the header names millimetres; why_new=the port; seam=none; no_claim=design units (not ported).
  it("scales to inches and names the unit", () => {
    const ops = open();
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [50.8, 76.2] }, meta(ops, "2 in by 3 in")));
    const out = must(ops.sketch.exportDxf({ units: "in" }));
    expect(out.dxf).toContain("\n$INSUNITS\n70\n1\n");
    const lengths = entities(out.dxf).map((e) => Math.hypot(all(e, 11)[0]! - all(e, 10)[0]!, all(e, 21)[0]! - all(e, 20)[0]!)).sort((a, b) => a - b);
    expect(lengths).toEqual([2, 2, 3, 3]);
    const joined = must(ops.sketch.exportDxf({ join: true, units: "IN" }));
    expect(joined.dxf).toContain("\n$INSUNITS\n 70\n1\n");
    expect(Math.abs(lwArea(entities(joined.dxf)[0]!))).toBeCloseTo(6, 9);
    expect(must(ops.sketch.exportDxf({ units: "design" })).dxf).toContain("\n$INSUNITS\n70\n4\n");
    // Value: protects=upstream export_dxf's unit table for the other units: centimetres, metres and feet name $INSUNITS
    // 5, 6 and 2 and scale the 50.8 by 76.2 mm rectangle by 0.1, 0.001 and 1/304.8; fails_when=a unit's code or factor
    // is swapped or it falls back to millimetres; why_new=only inches were checked; seam=none; no_claim=none beyond protects.
    for (const [units, code, k] of [["cm", 5, 0.1], ["m", 6, 0.001], ["ft", 2, 1 / 304.8]] as const) {
      const dxf = must(ops.sketch.exportDxf({ units })).dxf;
      expect(dxf, units).toContain(`\n$INSUNITS\n70\n${code}\n`);
      const sides = entities(dxf).map((e) => Math.hypot(all(e, 11)[0]! - all(e, 10)[0]!, all(e, 21)[0]! - all(e, 20)[0]!)).sort((a, b) => a - b);
      expectClose(sides, [50.8 * k, 50.8 * k, 76.2 * k, 76.2 * k], 1e-8);
    }
  });

  // Value: protects=upstream's R12 writer (crates/io write_dxf_entities): an arc is an ARC with its centre, radius and
  // start and end angles in degrees from atan2, so a half arc from 90° counter-clockwise to 270° writes 90 and -90;
  // fails_when=the angles are radians, unwrapped (270), or start and end swap (the other half is drawn); why_new=the
  // default export was checked with lines and a circle only; seam=none; no_claim=a CAD program's reading of the file.
  it("writes an arc as an R12 ARC with its angles as upstream gives them", () => {
    const ops = open();
    must(ops.sketch.arcCenterPoint({ center: [5, 5], start: [5, 15], end: [5, -5] }, meta(ops, "a half arc, its left side")));
    const out = must(ops.sketch.exportDxf({}));
    const [arc] = entities(out.dxf);
    expect(out.entities).toBe(1);
    expect(arc?.kind).toBe("ARC");
    expect([all(arc!, 10)[0], all(arc!, 20)[0], all(arc!, 40)[0], all(arc!, 50)[0], all(arc!, 51)[0]]).toEqual([5, 5, 10, 90, -90]);
  });

  // Value: protects=upstream loop_lwpolyline_scaled and export_dxf's join: a loop with an arc past a half turn (a 270°
  // pac-man) is one closed LWPOLYLINE whose area read back is three quarters of the disc, and the curves no profile uses
  // (a stray line) are written beside it as lines, construction left out; fails_when=the split arc's middle vertex or
  // bulge is wrong (the area moves) or unused curves are dropped; why_new=the joined tests had arcs of a quarter turn
  // and no stray curve; seam=none; no_claim=re-import (the group-code reader stands in).
  it("joins a loop with an arc past a half turn, and keeps the curves no profile uses", () => {
    const ops = open();
    must(ops.sketch.arcCenterPoint({ center: [0, 0], start: [10, 0], end: [0, -10] }, meta(ops, "three quarters of a circle")));
    must(ops.sketch.line({ points: [[0, -10], [0, 0], [10, 0]] }, meta(ops, "the two radii")));
    must(ops.sketch.line({ points: [[30, 0], [40, 10]], connect: false, infer: false }, meta(ops, "a stray line")));
    must(ops.sketch.line({ points: [[30, -10], [40, -20]], connect: false, infer: false, construction: true }, meta(ops, "a construction line")));
    const out = must(ops.sketch.exportDxf({ join: true }));
    const es = entities(out.dxf);
    expect(es.map((e) => e.kind)).toEqual(["LWPOLYLINE", "LINE"]);
    expect(out.entities).toBe(2);
    expect(Math.abs(Math.abs(lwArea(es[0]!)) - 0.75 * Math.PI * 100)).toBeLessThan(1e-6);
    expect([all(es[1]!, 10)[0], all(es[1]!, 20)[0], all(es[1]!, 11)[0], all(es[1]!, 21)[0]]).toEqual([30, 0, 40, 10]);
  });

  // Value: protects=a finished sketch exports by its id or name, and nothing open with none named is a typed refusal;
  // fails_when=export only works on the open sketch (the app's Export reads finished sketches); why_new=NuoCAD's read
  // takes `sketch` as sketch.edit does; seam=none; no_claim=none.
  it("exports a finished sketch by its id or name", () => {
    const ops = new PilotCadOps(kernel, solver);
    const s = must(ops.sketch.create({ plane: "XY", name: "Plate" }, meta(ops, "a sketch")));
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [10, 10] }, meta(ops, "a square")));
    must(ops.sketch.finish({}, meta(ops, "finish")));
    refused(ops.sketch.exportDxf({}), "BadParams");
    expect(must(ops.sketch.exportDxf({ sketch: "Plate" })).entities).toBe(4);
    expect(must(ops.sketch.exportDxf({ sketch: s.feature })).entities).toBe(4);
  });

  // Value: protects=the review's three DXF fixes: a layer name with a line break is refused (it wrote records of its own:
  // QA capture 002 had 5 EOF markers), joined loops keep a disc inside a ring inside a ring, and roles or joined loops on
  // a sketch too large to trace are refused instead of silently dropped; fails_when=the control-character check, the
  // nested-hole pass or the profile-error check goes; why_new=/ship review pass 1 (security specialist, testing
  // specialist, Red Team); seam=none; no_claim=other DXF readers' handling of unusual but legal layer names.
  it("refuses a layer name that breaks the file, keeps nested loops, and refuses roles it cannot find", () => {
    const ops = open();
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [10, 10] }, meta(ops, "a square")));
    for (const layer of ["CUT\n0\nEOF", "A\r\nB", "TAB\tHERE"]) refused(ops.sketch.exportDxf({ layer }), "BadParams");
    // Upstream DxfLayer::name_refusal (#29868): characters CAD programs refuse in a layer name.
    for (const layer of ["CUT/OUTER", "A:B", "Laser*", "CUT,OUTER", "a`b"]) expect(refused(ops.sketch.exportDxf({ layer }), "BadParams").context["expected"], layer).toMatch(/holds ".+"; use letters, digits, spaces and - _ \. \$ \( \) # \+/);
    expect(must(ops.sketch.exportDxf({ layer: "Laser cut (3 mm) #2" })).dxf).toContain("\n8\nLaser cut (3 mm) #2\n");
    expect(must(ops.sketch.exportDxf({ layer: " CUT\n" })).dxf).toContain("\n8\nCUT\n"); // trimmed, as written
    expect(must(ops.sketch.exportDxf({ layer: "Ü-Kontur 2" })).dxf).toContain("\n8\nÜ-Kontur 2\n");

    const rings = open();
    for (const radius of [30, 20, 10]) must(rings.sketch.circleCenter({ center: [0, 0], radius }, meta(rings, `a circle of ${radius}`)));
    for (const p of [{ join: true }, { join: true, layers: "roles" }]) {
      const es = entities(must(rings.sketch.exportDxf(p)).dxf);
      expect(es, JSON.stringify(p)).toHaveLength(3);
      const areas = es.map(lwArea).map(Math.abs).sort((a, b) => a - b);
      for (const [a, r] of [[areas[0]!, 10], [areas[1]!, 20], [areas[2]!, 30]] as const) expect(a).toBeCloseTo(Math.PI * r * r, 6);
    }

    // Loops of the same curves that are different regions all stay: two half discs, a lens and two crescents.
    const halves = open();
    must(halves.sketch.circleCenter({ center: [0, 0], radius: 10 }, meta(halves, "a circle")));
    must(halves.sketch.line({ points: [[-10, 0], [10, 0]] }, meta(halves, "a diameter")));
    expect(entities(must(halves.sketch.exportDxf({ join: true })).dxf)).toHaveLength(2);
    const lens = open();
    must(lens.sketch.circleCenter({ center: [0, 0], radius: 10 }, meta(lens, "a circle")));
    must(lens.sketch.circleCenter({ center: [10, 0], radius: 10 }, meta(lens, "another")));
    expect(entities(must(lens.sketch.exportDxf({ join: true })).dxf)).toHaveLength(3);

    // A grid of crossing lines past the profile finder's piece cap: no profiles, so no roles and no joined loops.
    const m = emptySketch();
    for (let i = 0; i < 160; i++) {
      addLineAt(m, { pos: [-1, i + 0.5] }, { pos: [161, i + 0.5] });
      addLineAt(m, { pos: [i + 0.5, -1] }, { pos: [i + 0.5, 161] });
    }
    for (const opts of [{ join: true }, { layers: "roles" as const }]) {
      const r = exportDxf(m, opts);
      expect(r.ok, JSON.stringify(opts)).toBe(false);
      if (!r.ok) expect(r.error.what).toContain("too large");
    }
    expect(exportDxf(m, {}).ok).toBe(true); // every curve as itself needs no profiles
  });

  // Value: protects=only a length a DXF file cannot hold is refused as a /units problem; any other RangeError (a
  // dangling point reference) is thrown on, not dressed as a unit to change; fails_when=exportDxf maps every RangeError
  // to /units; why_new=/code-review finding 10; seam=none; no_claim=none.
  it("refuses only a length too large for DXF as a units problem", () => {
    // A joined triangle 10 km across: the AutoCAD 2000 writer refuses lengths past 9e6 in the file's unit.
    const far = emptySketch();
    const p = ([[0, 0], [1e7, 0], [1e7, 1e7]] as const).map((q) => addPoint(far, [q[0], q[1]]).id);
    p.forEach((q, i) => addLine(far, q, p[(i + 1) % 3]!));
    const r = exportDxf(far, { join: true });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.what).toContain("/units");
    const dangling = emptySketch();
    const l = addLineAt(dangling, { pos: [0, 0] }, { pos: [10, 0] });
    dangling.points = dangling.points.filter((q) => q.id !== l.end);
    expect(() => exportDxf(dangling, {})).toThrow(/no sketch point/);
  });

  // Value: protects=docs/design.md's export gate (failure table; open question 7, "export is gated"): a sketch's DXF
  // is refused, naming the steps, while any step of the design does not build (failed or skipped behind it), and exports
  // again once the step is repaired; fails_when=the gate is dropped or misses a skipped dependent; why_new=owner
  // decision D3 in /ship (2026-11-19); seam=none; no_claim=assertions (not ported; the gate covers steps only).
  it("refuses a sketch's DXF while any step of the design does not build, naming the steps", () => {
    const ops = new PilotCadOps(kernel, solver);
    const s = must(ops.sketch.create({ plane: "XY", name: "Plate" }, meta(ops, "a sketch")));
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(ops, "a plate")));
    must(ops.sketch.finish({}, meta(ops, "finish")));
    const extrude = must(ops.solid.extrude({ distance: 20 }, meta(ops, "a block")));
    const vertical = ["side:l1|side:l2", "side:l2|side:l3", "side:l3|side:l4", "side:l1|side:l4"];
    const corners = must(ops.solid.fillet({ edges: vertical.map((role) => ({ step: extrude.feature, role })), radius: 5 }, meta(ops, "round the corners")));
    const all = must(ops.solid.fillet({ edges: { all: corners.feature }, radius: 1 }, meta(ops, "then soften every edge")));
    expect(must(ops.sketch.exportDxf({ sketch: "Plate" })).entities).toBe(4);

    must(ops.amend(corners.feature, { radius: 50 }, meta(ops, "a radius that cannot fit")));
    const r = refused(ops.sketch.exportDxf({ sketch: "Plate" }), "Disabled");
    expect(r.what).toContain(corners.feature);
    expect(r.what).toContain("failed");
    expect(r.what).toContain(all.feature); // skipped behind it
    expect(r.what).toContain("skipped");

    must(ops.amend(corners.feature, { radius: 5 }, meta(ops, "back to a radius that fits")));
    expect(must(ops.sketch.exportDxf({ sketch: s.feature })).entities).toBe(4);
  });

  /** The length of an entity: a LINE's, an ARC's, an LWPOLYLINE's sides with their bulges. */
  const lengthOf = (e: { kind: string; groups: [number, string][] }): number => {
    if (e.kind === "LINE") return Math.hypot(all(e, 11)[0]! - all(e, 10)[0]!, all(e, 21)[0]! - all(e, 20)[0]!);
    if (e.kind === "CIRCLE") return 2 * Math.PI * all(e, 40)[0]!;
    if (e.kind === "ARC") return ((((all(e, 51)[0]! - all(e, 50)[0]!) % 360) + 360) % 360) * (Math.PI / 180) * all(e, 40)[0]!;
    const verts: { p: [number, number]; b: number }[] = [];
    for (const [c, v] of e.groups) {
      if (c === 10) verts.push({ p: [Number(v), 0], b: 0 });
      else if (c === 20) verts.at(-1)!.p[1] = Number(v);
      else if (c === 42) verts.at(-1)!.b = Number(v);
    }
    return verts.reduce((sum, { p, b }, i) => {
      const q = verts[(i + 1) % verts.length]!.p, chord = Math.hypot(q[0] - p[0], q[1] - p[1]);
      const sweep = 4 * Math.atan(Math.abs(b));
      return sum + (b ? (chord / (2 * Math.sin(sweep / 2))) * sweep : chord);
    }, 0);
  };
  const lengths = (es: ReturnType<typeof entities>, loops: boolean) => es.filter((e) => (e.kind === "LWPOLYLINE") === loops).reduce((s, e) => s + lengthOf(e), 0);

  // Upstream export_keeps_the_ends_that_run_past_an_outline (#34007): the loops hold only the pieces that bound a region,
  // so the ends that run on are written beside them.
  it("keeps the ends of lines and arcs that run past an outline", () => {
    const line = (ops: PilotCadOps, a: [number, number], b: [number, number]) => must(ops.sketch.line({ points: [a, b], infer: false, connect: false }, meta(ops, "a line")));
    const rectangle = (ops: PilotCadOps) => must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 20] }, meta(ops, "a rectangle")));
    const cases: { draw: (ops: PilotCadOps) => void; loops: number; past: number }[] = [
      // A line through the rectangle, 5 mm out below and 10 mm above, and three quarters of a circle about a point of the
      // top side, whose last quarter ends inside. Each part draws the line between them, and the half disc its half turn.
      {
        draw: (ops) => {
          rectangle(ops), line(ops, [5, -5], [5, 30]);
          must(ops.sketch.arcCenterPoint({ center: [25, 20], start: [25, 12], end: [17, 20] }, meta(ops, "three quarters")));
        },
        loops: NaN, past: 15,
      },
      // Four lines crossing 2 mm before their ends.
      { draw: (ops) => (line(ops, [-2, 0], [42, 0]), line(ops, [40, -2], [40, 22]), line(ops, [42, 20], [-2, 20]), line(ops, [0, 22], [0, -2])), loops: 120, past: 16 },
      // Nothing runs on: a line from side to side.
      { draw: (ops) => (rectangle(ops), line(ops, [10, 0], [10, 20])), loops: 160, past: 0 },
      // A side running on past its corner.
      {
        draw: (ops) => {
          must(ops.sketch.line({ points: [[0, 0], [15, 0]], infer: false }, meta(ops, "a bottom running on past the corner")));
          must(ops.sketch.line({ points: [[10, 0], [10, 10], [0, 10], [0, 0]], infer: false }, meta(ops, "the other sides")));
        },
        loops: 40, past: 5,
      },
    ];
    for (const [i, { draw, loops, past }] of cases.entries()) {
      const ops = open();
      draw(ops);
      for (const [opts, k] of [[{ join: true }, 1], [{ join: true, layers: "roles" }, 1], [{ join: true, units: "in" }, 1 / 25.4]] as const) {
        const es = entities(must(ops.sketch.exportDxf(opts)).dxf);
        if (!Number.isNaN(loops)) expect(lengths(es, true), `case ${i}`).toBeCloseTo(loops * k, 6);
        // The first case's arc runs on too where it is no region's edge: what the loops leave of its 12π.
        const arc = i === 0 ? 4 * Math.PI : 0;
        expect(lengths(es, false), `case ${i}`).toBeCloseTo((past + arc) * k, 6);
      }
    }
  });

  // Upstream export_keeps_the_ends_of_splines_and_conics_that_run_past_an_outline (#34116): the ends as LINEs along the
  // spline, as a loose spline is written.
  it("keeps the ends of splines that run past an outline", () => {
    const outside = ([x, y]: readonly number[]) => x! < -1e-6 || x! > 40 + 1e-6 || y! < -1e-6 || y! > 20 + 1e-6;
    const splineThrough = (points: [number, number][]) => (ops: PilotCadOps) => must(ops.sketch.splineFitPoint({ points }, meta(ops, "a spline")));
    for (const [draw, ends] of [
      [splineThrough([[10, -10], [15, 10], [30, 30]]), [[10, -10], [30, 30]]],
      [(ops: PilotCadOps) => must(ops.sketch.splineControlPoint({ points: [[10, -10], [12, 12], [28, 8], [30, 30]] }, meta(ops, "a control spline"))), [[10, -10], [30, 30]]],
      [splineThrough([[0, 5], [20, 12], [40, 5]]), []],
    ] as const) {
      const ops = open();
      must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 20] }, meta(ops, "a rectangle")));
      draw(ops);
      const es = entities(must(ops.sketch.exportDxf({ join: true })).dxf);
      const pts = es.filter((e) => e.kind === "LINE").flatMap((e) => [[all(e, 10)[0]!, all(e, 20)[0]!], [all(e, 11)[0]!, all(e, 21)[0]!]]);
      expect(pts.length > 0).toBe(ends.length > 0);
      for (const end of ends) expect(Math.min(...pts.map((p) => Math.hypot(p[0]! - end[0]!, p[1]! - end[1]!)))).toBeLessThan(1e-9);
      // Every point written lies outside the rectangle or on its sides, where the spline crosses them.
      expect(pts.every((p) => outside(p) || Math.min(Math.abs(p[0]!), Math.abs(p[0]! - 40), Math.abs(p[1]!), Math.abs(p[1]! - 20)) < 1e-6)).toBe(true);
    }
  });

  // Upstream export_draws_a_closed_spline_once (#34116).
  it("draws a spline that ends where it starts once, and one that crosses itself with both its ends", () => {
    const closed = open();
    must(closed.sketch.splineControlPoint({ points: [[0, 0], [30, 30], [-30, 30], [0, 0]] }, meta(closed, "a drop")));
    expect(entities(must(closed.sketch.exportDxf({ join: true })).dxf).map((e) => e.kind)).toEqual(["LWPOLYLINE"]);
    const loop = open();
    must(loop.sketch.splineControlPoint({ points: [[-10, 0], [30, 30], [-30, 30], [10, 0]] }, meta(loop, "a loop with two tails")));
    const es = entities(must(loop.sketch.exportDxf({ join: true })).dxf);
    expect(es.filter((e) => e.kind === "LWPOLYLINE")).toHaveLength(1);
    const pts = es.filter((e) => e.kind === "LINE").flatMap((e) => [[all(e, 10)[0]!, all(e, 20)[0]!], [all(e, 11)[0]!, all(e, 21)[0]!]]);
    for (const end of [[-10, 0], [10, 0]]) expect(Math.min(...pts.map((p) => Math.hypot(p[0]! - end[0]!, p[1]! - end[1]!)))).toBeLessThan(1e-9);
  });

  // Value: protects=upstream export_keeps_every_outline_of_nested_and_crossing_profiles (834ee53b8f): a joined export
  // draws every other nesting level, a hole matched by its curves and its area, so rings three and four deep and the lens
  // and crescents of crossing circles inside a rectangle all reach the file and insert again as the same regions;
  // fails_when=a hole is matched by its curves alone (the lens and crescents are lost) or a level is drawn twice or not
  // at all; why_new=the 834ee53b8f port; seam=sketch.insert_dxf reads the file back; no_claim=SVG (sketch.export_svg is
  // not ported) and `curves: exact` (refused).
  it("keeps every outline of nested profiles and of crossing circles in a hole (834ee53b8f)", () => {
    const circle = (x: number, r: number) => ["sketch.circle.center", { center: [x, 0], radius: r }] as const;
    // Two circles of radius 10, 12 apart: the lens they share and the two crescents (upstream's oracle values).
    const lens = 200 * Math.acos(0.6) - 6 * Math.sqrt(256);
    const crescent = 100 * Math.PI - lens;
    const cases: [(readonly [string, Record<string, unknown>])[], number[]][] = [
      [[circle(0, 30), circle(0, 20), circle(0, 10)], [100 * Math.PI, 300 * Math.PI, 500 * Math.PI]],
      [[circle(0, 40), circle(0, 30), circle(0, 20), circle(0, 10)], [100 * Math.PI, 300 * Math.PI, 500 * Math.PI, 700 * Math.PI]],
      [[["sketch.rectangle.two_point", { p0: [-20, -15], p1: [35, 15] }], circle(0, 10), circle(12, 10)], [lens, crescent, crescent, 55 * 30 - (lens + 2 * crescent)]],
    ];
    for (const [draw, expected] of cases) {
      const ops = open();
      for (const [cmd, params] of draw) must(ops.execute(cmd, params, meta(ops, cmd)));
      for (const params of [{ join: true }, { join: true, layers: "roles" as const }]) {
        const text = must(ops.sketch.exportDxf(params)).dxf;
        const read = new PilotCadOps(kernel, solver);
        const r = must(read.execute("sketch.insert_dxf", { text }, meta(read, "read it back")));
        const sketch = read.sketches().find((k) => k.stepId === r.sketch)!;
        const net = (l: readonly (readonly [number, number])[]) => Math.abs(l.reduce((a, q, i) => a + q[0] * l[(i + 1) % l.length]![1] - l[(i + 1) % l.length]![0] * q[1], 0)) / 2;
        const got = sketch.profiles.map((p) => net(p.outer) - p.holes.reduce((a, h) => a + net(h), 0)).sort((a, b) => a - b);
        const want = [...expected].sort((a, b) => a - b);
        expect(got, `${JSON.stringify(params)}: ${got}`).toHaveLength(want.length);
        // The sketch view's polylines follow arcs to 0.01 mm, so the areas agree to about a tenth of a mm² per loop.
        got.forEach((g, i) => expectClose(g, want[i]!, 0.5));
      }
    }
    // Under roles, the disc inside the ring inside the ring is cut out (CUT), as the same circle is without `join`.
    const rings = open();
    for (const [cmd, params] of [circle(0, 30), circle(0, 20), circle(0, 10)]) must(rings.execute(cmd, params, meta(rings, cmd)));
    const layers = entities(must(rings.sketch.exportDxf({ join: true, layers: "roles" })).dxf).map((e) => [e.groups.find(([c]) => c === 8)?.[1], Math.round(Math.abs(lwArea(e)))]);
    expect(layers.sort()).toEqual([["CUT", 1257], ["CUT", 314], ["OUTLINE", 2827]]);
  });
});

describe("splines and ellipses in DXF", () => {
  // Value: protects=a sketch with a spline or an ellipse exports (R12 has no SPLINE or ELLIPSE: LINEs along the curve),
  // and a joined ellipse profile is one closed LWPOLYLINE of its area; fails_when=the writer reads an arc's centre off a
  // spline or an ellipse, or drops the curve; why_new=#22's export met #21's free-form curves in the rebase; seam=none.
  it("writes them as LINEs on the curve, and a joined ellipse as one LWPOLYLINE of area pi*a*b", () => {
    const ops = open();
    must(ops.sketch.ellipse({ center: [0, 0], major: [10, 0], minor_radius: 4, axes: false }, meta(ops, "an ellipse")));
    must(ops.sketch.splineFitPoint({ points: [[20, 0], [25, 5], [30, 0]] }, meta(ops, "a spline")));
    const es = entities(must(ops.sketch.exportDxf({})).dxf);
    expect(es.length).toBeGreaterThan(20);
    expect(es.every((e) => e.kind === "LINE")).toBe(true);
    // Every vertex of the ellipse's lines (x < 15) lies on its implicit equation.
    const ends = es.flatMap((e) => [[all(e, 10)[0]!, all(e, 20)[0]!], [all(e, 11)[0]!, all(e, 21)[0]!]]).filter(([x]) => x! < 15);
    expect(Math.max(...ends.map(([x, y]) => Math.abs((x! / 10) ** 2 + (y! / 4) ** 2 - 1)))).toBeLessThan(1e-9);
    const only = open();
    must(only.sketch.ellipse({ center: [0, 0], major: [10, 0], minor_radius: 4, axes: false }, meta(only, "an ellipse")));
    const joined = entities(must(only.sketch.exportDxf({ join: true })).dxf);
    expect(joined.map((e) => e.kind)).toEqual(["LWPOLYLINE"]);
    // Inscribed in the ellipse: a hair under pi*a*b.
    const area = Math.abs(lwArea(joined[0]!));
    expect(area).toBeLessThan(40 * Math.PI);
    expect(area).toBeGreaterThan(40 * Math.PI - 0.1);
  });
});
