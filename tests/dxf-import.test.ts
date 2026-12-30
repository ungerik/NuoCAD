// The DXF reader (src/sketch/dxfRead.ts) and sketch.insert_dxf, ported with their tests from solidcraft
// crates/io/src/dxf.rs, crates/io/src/dxf/binary.rs and crates/engine/src/cmd/sketch_import.rs (at
// 0d753a903ace19a2d8c0ddee6f98d845df70b223). The reader's cases are upstream's dxf.rs and binary.rs tests, the
// command's are sketch_import.rs's tests (names cited), called through PilotCadOps as an agent would.

import { describe, expect, it } from "vitest";
import type { Vec2 } from "../src/kernel/types.js";
import { PilotCadOps, type SketchView } from "../src/ops/cadops.js";
import { MAX_ENTITIES } from "../src/sketch/model.js";
import { bsplineAt, MAX_SPLINE_POINTS } from "../src/sketch/curves.js";
import { agentCall } from "./agent-call.js";
import { expectClose, kernel, meta, must, refused, solver } from "./support.js";
import { BINARY_DXF_BASE64, binaryDxfToText, dxfPairs, dxfSection, dxfSectionStart, dxfTextFromBytes, dxfUnitNote, dxfUnitsScale, knottedPieces, readDxfDrawing, recordNumber, recordText } from "../src/sketch/dxfRead.js";
import { DrawingError, MAX_DRAWING_CHARS, type DrawingGeom } from "../src/sketch/svg.js";
import { DXF_LEAVES_PLANE } from "../src/sketch/drawing.js";
import { dxfLeavesPlane } from "../src/sketch/dxf3d.js";

const read = (text: string) => readDxfDrawing(text).geometry;
/** Upstream's `~` shorthand for a line break. */
const tilde = (s: string) => s.replace(/~/g, "\n");
const entities = (body: string) => read(tilde(`0~SECTION~2~ENTITIES~${body}0~ENDSEC~0~EOF~`));
const near = (p: Vec2, x: number, y: number, tol = 1e-12) => Math.hypot(p[0] - x, p[1] - y) < tol;
const dist = (a: Vec2, b: Vec2) => Math.hypot(a[0] - b[0], a[1] - b[1]);
/** The geometry without its sources, to compare two reads. */
const shapes = (g: readonly DrawingGeom[]) => g.map(({ source: _s, via: _v, ...rest }) => rest);
const refusal = (f: () => unknown): string => {
  try {
    f();
  } catch (e) {
    if (e instanceof DrawingError) return e.message;
    throw e;
  }
  throw new Error("not refused");
};

/** An R12-style DXF of lines, circles and arcs (upstream write_dxf's shape, enough for its round trip). */
function writeDxf(g: readonly ({ kind: "line"; a: Vec2; b: Vec2 } | { kind: "circle"; c: Vec2; r: number } | { kind: "arc"; c: Vec2; a: Vec2; b: Vec2 })[]): string {
  const deg = (v: Vec2, c: Vec2) => (Math.atan2(v[1] - c[1], v[0] - c[0]) * 180) / Math.PI;
  const body = g.map((x) => {
    if (x.kind === "line") return `0\nLINE\n8\n0\n10\n${x.a[0]}\n20\n${x.a[1]}\n11\n${x.b[0]}\n21\n${x.b[1]}\n`;
    if (x.kind === "circle") return `0\nCIRCLE\n8\n0\n10\n${x.c[0]}\n20\n${x.c[1]}\n40\n${x.r}\n`;
    return `0\nARC\n8\n0\n10\n${x.c[0]}\n20\n${x.c[1]}\n40\n${dist(x.a, x.c)}\n50\n${deg(x.a, x.c)}\n51\n${deg(x.b, x.c)}\n`;
  });
  return `0\nSECTION\n2\nENTITIES\n${body.join("")}0\nENDSEC\n0\nEOF\n`;
}

describe("the DXF reader (upstream dxf.rs)", () => {
  it("draws nothing that group 60 hides, in the drawing or in a block (hidden_entities_are_not_drawn, #37690)", () => {
    const line = (hidden: number, y: number) => `0~LINE~8~0~60~${hidden}~10~0~20~${y}~11~10~21~${y}~`;
    const polyline = (hidden: number) => `0~POLYLINE~60~${hidden}~66~1~70~0~0~VERTEX~10~5~20~5~0~VERTEX~10~6~20~5~0~SEQEND~`;
    const drawing = (blocks: string, body: string) => readDxfDrawing(tilde(`${blocks}0~SECTION~2~ENTITIES~${body}0~ENDSEC~0~EOF~`));
    const shown = drawing("", line(0, 0));
    expect(shapes(shown.geometry)).toHaveLength(1);
    const hidden = drawing("", `${line(1, 3)}${polyline(1)}${line(0, 0)}`);
    expect(shapes(hidden.geometry)).toEqual(shapes(shown.geometry));
    expect({ ...hidden, geometry: [] }).toEqual({ ...shown, geometry: [] });
    expect(entities(`${polyline(0)}${line(0, 0)}`)).toHaveLength(2);
    const block = `0~SECTION~2~BLOCKS~0~BLOCK~2~B~10~0~20~0~${line(0, 0)}${line(1, 3)}0~ENDBLK~0~ENDSEC~`;
    expect(shapes(drawing(block, "0~INSERT~2~B~10~0~20~0~").geometry)).toEqual(shapes(shown.geometry));
    expect(drawing(block, "0~INSERT~2~B~60~1~10~0~20~0~").geometry).toEqual([]);
    // Nor does one lift a flat drawing off its plane.
    const up = (hiding: number) => tilde(`0~SECTION~2~ENTITIES~0~LINE~60~${hiding}~10~0~20~0~30~0~11~5~21~0~31~7~${line(0, 0)}0~ENDSEC~0~EOF~`);
    expect([0, 1].map((h) => dxfLeavesPlane(up(h)))).toEqual([true, false]);
  });

  // Value: protects=a hostile file is an error, never a crash or a hang; fails_when=any of upstream's hostile cases throws
  // something other than DrawingError; why_new=port of hostile_dxf_never_panics.
  it("never throws anything but a DrawingError on a hostile file (hostile_dxf_never_panics)", () => {
    const good = writeDxf([{ kind: "line", a: [0, 0], b: [10, 0] }, { kind: "circle", c: [5, 5], r: 2 }]);
    const cases = [
      "", "0", "0\n", "garbage", "0\nSECTION\n2\n", "0\nSECTION\n2\nENTITIES\n0\nEOF\n",
      "0\nSECTION\n2\nENTITIES\n0\nLWPOLYLINE\n90\n4\n10\n0\n20\n0\n0\nENDSEC\n0\nEOF\n",
      "0\nSECTION\n2\nENTITIES\n0\nLWPOLYLINE\n90\n-1\n0\nENDSEC\n0\nEOF\n",
      "0\nSECTION\n2\nENTITIES\n0\nLWPOLYLINE\n90\n99999999\n0\nENDSEC\n0\nEOF\n",
      "0\nSECTION\n2\nENTITIES\n0\nCIRCLE\n10\nnan\n20\ninf\n40\n-1\n0\nENDSEC\n0\nEOF\n",
      "0\nSECTION\n2\nENTITIES\n0\nCIRCLE\n10\n1e400\n20\n1e400\n40\n1e400\n0\nENDSEC\n0\nEOF\n",
      "0\nSECTION\n2\nENTITIES\n0\nSPLINE\n71\n255\n10\n0\n20\n0\n10\n1\n20\n1\n0\nENDSEC\n0\nEOF\n",
      "0\nSECTION\n2\nENTITIES\n0\nSPLINE\n71\n-5\n10\n0\n20\n0\n10\n1\n20\n1\n0\nENDSEC\n0\nEOF\n",
      "0\nSECTION\n2\nENTITIES\n0\nSPLINE\n71\n1e400\n10\n0\n20\n0\n0\nENDSEC\n0\nEOF\n",
      `0\nSECTION\n2\nBLOCKS\n${"0\nBLOCK\n2\nb\n0\nENDBLK\n".repeat(300)}0\nENDSEC\n0\nEOF\n`,
      "0\nSECTION\n2\nBLOCKS\n0\nBLOCK\n2\na\n1\nINSERT\n2\na\n0\nENDBLK\n0\nENDSEC\n0\nEOF\n",
      `0\nSECTION\n2\nENTITIES\n${"0\nLINE\n10\n0\n20\n0\n11\n1\n21\n1\n".repeat(5000)}0\nENDSEC\n0\nEOF\n`,
      "0\nSECTION\n2\nENTITIES\n0\nELLIPSE\n10\n0\n20\n0\n11\n5\n21\n0\n40\n0.5\n41\n99999999999\n42\n0\n0\nENDSEC\n0\nEOF\n",
      "0\nSECTION\n2\nENTITIES\n0\nELLIPSE\n10\n0\n20\n0\n11\n0\n21\n0\n40\n0\n41\n1\n42\n2\n0\nENDSEC\n0\nEOF\n",
    ];
    for (let cut = 0; cut < good.length; cut += 11) cases.push(good.slice(0, cut));
    for (const [from, to] of [["0\n", "1\n"], ["SECTION", "SECTI0N"], ["EOF", "EOFF"]] as const) {
      let s = good;
      for (let i = 0; i < 3; i++) s = s.replace(from, to);
      cases.push(s);
    }
    for (const c of cases) {
      try {
        const g = read(c);
        for (const x of g) expect(x.source).toBeGreaterThanOrEqual(0);
      } catch (e) {
        expect(e, JSON.stringify(c.slice(0, 200))).toBeInstanceOf(DrawingError);
      }
    }
  });

  // Value: protects=an elliptical arc lies on its ellipse all along, from its start to its end, in at most quarter-turn
  // pieces, and a whole turn stays one ellipse; fails_when=a piece is off the ellipse, the pieces do not join end to
  // end, or the count differs from upstream's; why_new=port of an_elliptical_arc_reads_as_exact_conic_pieces (#8155).
  it("reads an elliptical arc as exact conic pieces (an_elliptical_arc_reads_as_exact_conic_pieces)", () => {
    const c: Vec2 = [5, 2], u: Vec2 = [Math.cos(Math.PI / 6), Math.sin(Math.PI / 6)], up: Vec2 = [-u[1], u[0]];
    const ellipse = (t0: number, t1: number) => `0\nSECTION\n2\nENTITIES\n0\nELLIPSE\n10\n5\n20\n2\n11\n${10 * u[0]}\n21\n${10 * u[1]}\n40\n0.4\n41\n${t0}\n42\n${t1}\n0\nENDSEC\n0\nEOF\n`;
    const at = (t: number): Vec2 => [c[0] + u[0] * 10 * Math.cos(t) + up[0] * 4 * Math.sin(t), c[1] + u[1] * 10 * Math.cos(t) + up[1] * 4 * Math.sin(t)];
    const off = (p: Vec2) => {
      const q: Vec2 = [p[0] - c[0], p[1] - c[1]];
      return Math.abs(((q[0] * u[0] + q[1] * u[1]) / 10) ** 2 + ((q[0] * up[0] + q[1] * up[1]) / 4) ** 2 - 1);
    };
    const point = (a: Vec2, apex: Vec2, b: Vec2, rho: number, t: number): Vec2 => {
      const w = rho / (1 - rho);
      const [k0, k1, k2] = [(1 - t) * (1 - t), 2 * t * (1 - t) * w, t * t];
      const s = k0 + k1 + k2;
      return [(a[0] * k0 + apex[0] * k1 + b[0] * k2) / s, (a[1] * k0 + apex[1] * k1 + b[1] * k2) / s];
    };
    const rad = (d: number) => (d * Math.PI) / 180;
    for (const [d0, d1, pieces] of [[20, 250, 3], [0, 90, 1], [300, 40, 2], [10, 359, 4]] as const) {
      const [t0, t1] = [rad(d0), rad(d1)];
      const back = read(ellipse(t0, t1));
      expect(back).toHaveLength(pieces);
      let worst = 0, from = at(t0);
      for (const g of back) {
        if (g.kind !== "conic") throw new Error(`not a conic: ${g.kind}`);
        expect(dist(g.a, from) < 1e-9 && g.rho > 0 && g.rho < 0.5).toBe(true);
        for (let k = 0; k <= 50; k++) worst = Math.max(worst, off(point(g.a, g.apex, g.b, g.rho, k / 50)));
        from = g.b;
      }
      expect(dist(from, at(t1))).toBeLessThan(1e-9);
      expect(worst).toBeLessThan(1e-9);
    }
    for (const [t0, t1] of [[0, 2 * Math.PI], [1, 1], [1, 1 + 4 * Math.PI]] as const) {
      const back = read(ellipse(t0, t1));
      expect(back).toHaveLength(1);
      expect(back[0]!.kind === "ellipse" && Math.abs(back[0]!.minor - 4) < 1e-9).toBe(true);
    }
    expect(read(ellipse(1, 2)).length).toBe(read(ellipse(1, 2 + 6 * Math.PI)).length);
  });

  // Value: protects=a SPLINE's degree is read up to nine and held there, a missing or non-number degree is 3;
  // fails_when=a degree reads otherwise; why_new=port of a_splines_degree_is_read_up_to_nine (solidcraft#5269).
  it("reads a spline's degree up to nine (a_splines_degree_is_read_up_to_nine)", () => {
    const spline = (degree: string | null) => {
      const points = Array.from({ length: 10 }, (_, i) => `10\n${i}\n20\n${i % 3}\n`).join("");
      return `0\nSECTION\n2\nENTITIES\n0\nSPLINE\n${degree === null ? "" : `71\n${degree}\n`}${points}0\nENDSEC\n0\nEOF\n`;
    };
    for (const [given, want] of [["9", 9], ["8", 8], ["7", 7], ["10", 9], ["0", 1], ["nan", 3], ["inf", 3], [null, 3]] as const) {
      const back = read(spline(given));
      expect(back).toHaveLength(1);
      expect(back[0]).toMatchObject({ kind: "spline", control: true, degree: want });
      expect(back[0]!.kind === "spline" && back[0]!.pts.length).toBe(10);
    }
  });

  // Value: protects=lines, circles, arcs, polyline bulges in inches, blocks inserted turned, scaled and as arrays (a
  // circle under a non-uniform scale an ellipse), nested blocks, a missing block and paper space skipped, a self-inserting
  // block stopped at the depth limit; fails_when=any piece lands elsewhere; why_new=port of round_trip_and_polyline_bulges.
  it("reads a round trip, polyline bulges, blocks and arrays (round_trip_and_polyline_bulges)", () => {
    const back = read(writeDxf([{ kind: "line", a: [0, 0], b: [10, 0] }, { kind: "circle", c: [5, 5], r: 2 }, { kind: "arc", c: [0, 0], a: [3, 0], b: [0, 3] }]));
    expect(back).toHaveLength(3);
    const arc = back[2]!;
    expect(arc.kind === "arc" && near(arc.c, 0, 0, 1e-6) && near(arc.a, 3, 0, 1e-6) && near(arc.b, 0, 3, 1e-6)).toBe(true);
    const slot = "0\nSECTION\n2\nHEADER\n9\n$INSUNITS\n70\n1\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n0\nLWPOLYLINE\n90\n4\n70\n1\n10\n0\n20\n0\n10\n2\n20\n0\n42\n1\n10\n2\n20\n1\n10\n0\n20\n1\n42\n1\n0\nENDSEC\n0\nEOF\n";
    const g = read(slot);
    expect(g).toHaveLength(4);
    const a1 = g[1]!;
    expect(a1.kind === "arc" && near(a1.c, 50.8, 12.7, 1e-9) && Math.abs(dist(a1.c, a1.a) - 12.7) < 1e-9).toBe(true);
    expect(refusal(() => read("garbage"))).toMatch(/ENTITIES/);
    const blocks =
      "0\nSECTION\n2\nBLOCKS\n0\nBLOCK\n2\nSQ\n10\n0\n20\n0\n0\nLINE\n10\n0\n20\n0\n11\n1\n21\n0\n0\nCIRCLE\n10\n0\n20\n0\n40\n1\n0\nENDBLK\n0\nBLOCK\n2\nOUTER\n10\n0\n20\n0\n0\nINSERT\n2\nSQ\n10\n5\n20\n5\n0\nENDBLK\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n0\nINSERT\n2\nSQ\n10\n10\n20\n0\n50\n90\n0\nINSERT\n2\nSQ\n10\n0\n20\n20\n41\n2\n42\n1\n70\n2\n44\n10\n0\nINSERT\n2\nOUTER\n10\n100\n20\n0\n0\nINSERT\n2\nNOPE\n0\nLINE\n67\n1\n10\n0\n20\n0\n11\n1\n21\n1\n0\nENDSEC\n0\nEOF\n";
    const b = read(blocks);
    expect(b).toHaveLength(8);
    expect(b[0]!.kind === "line" && near(b[0]!.a, 10, 0, 1e-9) && near(b[0]!.b, 10, 1, 1e-9)).toBe(true);
    const e = b[5]!;
    expect(e.kind === "ellipse" && near(e.c, 10, 20, 1e-9) && near(e.major, 12, 20, 1e-9) && Math.abs(e.minor - 1) < 1e-9).toBe(true);
    const c7 = b[7]!;
    expect(c7.kind === "circle" && near(c7.c, 105, 5, 1e-9) && Math.abs(c7.r - 1) < 1e-12).toBe(true);
    // Each piece names the ENTITIES record it came from: the three inserts, 0, 1 and 2.
    expect(b.map((x) => x.source)).toEqual([0, 0, 1, 1, 1, 1, 2, 2]);
    const selfref = "0\nSECTION\n2\nBLOCKS\n0\nBLOCK\n2\nA\n0\nINSERT\n2\nA\n0\nLINE\n10\n0\n20\n0\n11\n1\n21\n0\n0\nENDBLK\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n0\nINSERT\n2\nA\n0\nENDSEC\n0\nEOF\n";
    expect(read(selfref)).toHaveLength(16);
    expect(refusal(() => read("AutoCAD Binary DXF\r\n"))).toMatch(/base64/);
  });

  // Value: protects=a DWG says it is a DWG; fails_when=it reads as a file with no ENTITIES section; why_new=port of
  // dwg_says_it_is_a_dwg (#19131).
  it("says a DWG is a DWG (dwg_says_it_is_a_dwg)", () => {
    const e = refusal(() => read("AC1018\0\0\0\0\0\ufffd\ufffd"));
    expect(e).toContain("DWG");
    expect(e).toContain("ASCII DXF");
  });

  // Value: protects=a block of self-inserts that emits nothing is refused quickly, and an empty block placed as huge arrays
  // costs nothing; fails_when=either runs away; why_new=port of empty_blocks_do_not_fan_out.
  it("does not fan out empty blocks (empty_blocks_do_not_fan_out)", () => {
    const fanout = `0\nSECTION\n2\nBLOCKS\n0\nBLOCK\n2\nA\n${"0\nINSERT\n2\nA\n".repeat(6)}0\nENDBLK\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n0\nINSERT\n2\nA\n0\nENDSEC\n0\nEOF\n`;
    expect(refusal(() => read(fanout))).toMatch(/too complex/);
    const array = `0\nSECTION\n2\nBLOCKS\n0\nBLOCK\n2\nE\n0\nENDBLK\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n${"0\nINSERT\n2\nE\n70\n10000\n71\n10000\n".repeat(1000)}0\nENDSEC\n0\nEOF\n`;
    let g: DrawingGeom[] = [];
    try {
      g = read(array);
    } catch (e) {
      expect(e).toBeInstanceOf(DrawingError);
    }
    expect(g).toEqual([]);
  });

  // Value: protects=padded section names and units, MTEXT's chunks before its tail, and \P as a line break; fails_when=a
  // value is read untrimmed or a chunk lost; why_new=port of legacy_geometry_units_section_names_and_text_paragraph_policy_stay_current.
  it("reads padded groups, units and MTEXT chunks (legacy_geometry_units_section_names_and_text_paragraph_policy_stay_current)", () => {
    const text = "0\n SECTION \n2\n HEADER \n9\n $INSUNITS \n70\n 1 \n0\n ENDSEC \n0\n SECTION \n2\n ENTITIES \n0\n LINE \n8\n CUT \n10\n 1 \n20\n 2 \n11\n 2 \n21\n 1 \n0\n MTEXT \n10\n 1 \n20\n 2 \n40\n 3 \n3\n first chunk \n1\n  a\\Pb  \n0\n ENDSEC \n0\n EOF \n";
    const p = dxfPairs(text);
    expect(dxfUnitsScale(p)).toBe(25.4);
    const recs = dxfSection(p, dxfSectionStart(p, "ENTITIES"));
    expect(recs[0]!.kind).toBe("LINE");
    expect(recordText(recs[0]!, 8)).toBe("CUT");
    expect(recordNumber(recs[0]!, 10)).toBe(1);
    expect(recordText(recs[1]!, 1)).toBe("a\\Pb");
    const g = read(text);
    expect(g).toHaveLength(2);
    expect(shapes(g.slice(0, 1))).toEqual([{ kind: "line", a: [25.4, 50.8], b: [50.8, 25.4] }]);
    expect(g[1]).toMatchObject({ kind: "text", text: "first chunk   a\nb", at: [25.4, 50.8], angle: 0 });
    expect(g[1]!.kind === "text" && Math.abs(g[1]!.height - 76.2) < 1e-12).toBe(true);
  });

  // Value: protects=a whole-turn ARC is its circle (any start, either way, more turns, a reversed Z axis, in a block, a
  // hair short of 360) and an arc short of a turn stays an arc; fails_when=a circle is dropped as a zero-length arc;
  // why_new=port of sketch_import_reads_a_whole_turn_arc_as_its_circle.
  it("reads a whole-turn arc as its circle (sketch_import_reads_a_whole_turn_arc_as_its_circle)", () => {
    const circle = [{ kind: "circle", c: [4, 2], r: 1.5 }];
    for (const arc of ["50~0~51~360~", "50~90~51~450~", "50~360~51~0~", "50~0~51~720~", "50~0~51~359.99999999999994~"]) {
      expect(shapes(entities(`0~ARC~10~4~20~2~40~1.5~${arc}`))).toEqual(circle);
    }
    expect(shapes(entities("0~ARC~10~-4~20~2~40~1.5~50~0~51~360~210~0~220~0~230~-1~"))).toEqual(circle);
    const block = "0~SECTION~2~BLOCKS~0~BLOCK~2~B~10~0~20~0~0~ARC~10~0~20~0~40~1.5~50~0~51~360~0~ENDBLK~0~ENDSEC~";
    expect(shapes(read(tilde(`${block}0~SECTION~2~ENTITIES~0~INSERT~2~B~10~4~20~2~0~ENDSEC~0~EOF~`)))).toEqual(circle);
    for (const arc of ["50~0~51~359~", "50~359.9999999999~51~0.0000000001~", "50~179.9999999999~51~180.0000000001~230~-1~"]) {
      const g = entities(`0~ARC~10~4~20~2~40~1.5~${arc}`);
      expect(g.map((x) => x.kind)).toEqual(["arc"]);
    }
  });

  // Value: protects=a circle's centre on a reversed Z axis mirrors into world X; fails_when=it does not, or a +Z one does;
  // why_new=port of sketch_import_places_reversed_ocs_circles_in_world_xy.
  it("places reversed-OCS circles in world XY (sketch_import_places_reversed_ocs_circles_in_world_xy)", () => {
    const dxf = "0\nSECTION\n2\nHEADER\n9\n$INSUNITS\n70\n5\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n0\nCIRCLE\n10\n-4\n20\n2\n40\n1\n210\n0\n220\n0\n230\n-1\n0\nCIRCLE\n10\n-6\n20\n3\n40\n2\n230\n-1\n0\nCIRCLE\n10\n-8\n20\n4\n40\n3\n230\n1\n0\nCIRCLE\n10\n-9\n20\n5\n40\n4\n0\nENDSEC\n0\nEOF\n";
    expect(shapes(read(dxf))).toEqual([
      { kind: "circle", c: [40, 20], r: 10 },
      { kind: "circle", c: [60, 30], r: 20 },
      { kind: "circle", c: [-80, 40], r: 30 },
      { kind: "circle", c: [-90, 50], r: 40 },
    ]);
  });

  // Value: protects=MTEXT reads as the text it formats and TEXT keeps its backslashes, a code the decoder does not take
  // left as read; fails_when=formatting codes reach the sketch text; why_new=port of sketch_import_reads_formatted_mtext_as_its_text.
  it("reads formatted MTEXT as its text (sketch_import_reads_formatted_mtext_as_its_text)", () => {
    const mtext = (v: string) => `0\nSECTION\n2\nENTITIES\n0\nMTEXT\n10\n1\n20\n2\n40\n3\n1\n${v}\n0\nTEXT\n10\n0\n20\n0\n40\n1\n1\n${v}\n0\nENDSEC\n0\nEOF\n`;
    const texts = (v: string) => read(mtext(v)).flatMap((g) => (g.kind === "text" ? [g.text] : []));
    expect(texts("{\\fArial|b1;Hello} \\Sx^y;\\P50%%d")).toEqual(["Hello x/y\n50\u00b0", "{\\fArial|b1;Hello} \\Sx^y;\n50%%d"]);
    expect(texts("\\Hbad\\Pnext")[0]).toBe("\\Hbad\nnext");
  });

  // Value: protects=arcs and lightweight polylines on a reversed Z axis import as their plain mirror twins; fails_when=a
  // mirrored arc or bulge turns the wrong way; why_new=port of sketch_import_places_reversed_ocs_arcs_and_polylines_in_world_xy.
  it("places reversed-OCS arcs and polylines in world XY (sketch_import_places_reversed_ocs_arcs_and_polylines_in_world_xy)", () => {
    const arc = entities("0~ARC~10~-4~20~2~40~1~50~0~51~90~210~0~220~0~230~-1~");
    expect(arc).toHaveLength(1);
    expect(arc[0]!.kind === "arc" && near(arc[0]!.c, 4, 2) && near(arc[0]!.a, 4, 3) && near(arc[0]!.b, 3, 2)).toBe(true);
    expect(shapes(arc)).toEqual(shapes(entities("0~ARC~10~4~20~2~40~1~50~90~51~180~")));
    expect(shapes(entities("0~ARC~10~-4~20~2~40~1~50~350~51~10~230~-1~"))).toEqual(shapes(entities("0~ARC~10~4~20~2~40~1~50~170~51~190~")));
    expect(shapes(entities("0~ARC~10~-4~20~2~40~1~50~0~51~90~230~1~"))).toEqual(shapes(entities("0~ARC~10~-4~20~2~40~1~50~0~51~90~")));
    const polyline = entities("0~LWPOLYLINE~90~3~70~0~10~-1~20~0~42~1~10~-3~20~0~10~-3~20~5~210~0~220~0~230~-1~");
    expect(shapes(polyline)).toEqual(shapes(entities("0~LWPOLYLINE~90~3~70~0~10~1~20~0~42~-1~10~3~20~0~10~3~20~5~")));
    const [p0, p1] = polyline;
    expect(p0!.kind === "arc" && near(p0!.c, 2, 0) && near(p0!.a, 3, 0) && near(p0!.b, 1, 0)).toBe(true);
    expect(p1!.kind === "line" && near(p1!.a, 3, 0) && near(p1!.b, 3, 5)).toBe(true);
  });

  // Value: protects=ellipses, old-style polylines and inserts on a reversed Z axis (3D polylines not mirrored, an insert's
  // turn and columns mirrored); fails_when=any lands unmirrored; why_new=port of
  // sketch_import_places_reversed_ocs_ellipses_polylines_and_inserts_in_world_xy.
  it("places reversed-OCS ellipses, polylines and inserts in world XY (sketch_import_places_reversed_ocs_ellipses_polylines_and_inserts_in_world_xy)", () => {
    const reversed = "210~0~220~0~230~-1~";
    const ellipse = entities(`0~ELLIPSE~10~0~20~0~11~2~21~0~40~0.5~41~0~42~1.5707963267948966~${reversed}`);
    expect(ellipse).toHaveLength(1);
    const e = ellipse[0]!;
    expect(e.kind === "conic" && near(e.a, 0, -1) && near(e.b, 2, 0) && e.apex[0] > 0 && e.apex[1] < 0).toBe(true);
    const whole = "0~ELLIPSE~10~1~20~2~11~2~21~0~40~0.5~";
    expect(shapes(entities(`${whole}${reversed}`))).toEqual(shapes(entities(whole)));
    const polyline = (flags: number, axis: string) => entities(`0~POLYLINE~66~1~70~${flags}~${axis}0~VERTEX~10~-1~20~0~42~1~0~VERTEX~10~-3~20~0~0~VERTEX~10~-3~20~5~0~SEQEND~`);
    expect(shapes(polyline(0, reversed))).toEqual(shapes(entities("0~LWPOLYLINE~90~3~70~0~10~1~20~0~42~-1~10~3~20~0~10~3~20~5~")));
    expect(shapes(polyline(8, reversed))).toEqual(shapes(polyline(8, "")));
    const blocks = "0~SECTION~2~BLOCKS~0~BLOCK~2~B~10~0~20~0~0~LINE~10~0~20~0~11~1~21~0~0~ARC~10~0~20~0~40~1~50~0~51~90~0~ENDBLK~0~ENDSEC~";
    const insert = (fields: string) => read(tilde(`${blocks}0~SECTION~2~ENTITIES~0~INSERT~2~B~${fields}0~ENDSEC~0~EOF~`));
    const turned = insert(`10~-4~20~2~50~90~${reversed}`);
    const [l, a] = turned;
    expect(turned).toHaveLength(2);
    expect(l!.kind === "line" && near(l!.a, 4, 2) && near(l!.b, 4, 3)).toBe(true);
    expect(a!.kind === "arc" && near(a!.c, 4, 2) && near(a!.a, 5, 2) && near(a!.b, 4, 3)).toBe(true);
    const columns = insert(`10~-4~20~2~70~2~44~10~${reversed}`);
    expect(columns.map((g) => g.kind)).toEqual(["line", "arc", "line", "arc"]);
    const [c0, , c2] = columns;
    expect(c0!.kind === "line" && near(c0!.a, 4, 2) && near(c0!.b, 3, 2)).toBe(true);
    expect(c2!.kind === "line" && near(c2!.a, -6, 2) && near(c2!.b, -7, 2)).toBe(true);
  });

  // Value: protects=the size cap is inclusive and checked before parsing; fails_when=a file at the cap is refused or one
  // past it is read; why_new=port of existing_input_byte_cap_is_inclusive_before_parsing (in characters).
  it("caps the file at MAX_DRAWING_CHARS, inclusive (existing_input_byte_cap_is_inclusive_before_parsing)", () => {
    const prefix = "0\nSECTION\n2\nENTITIES\n0\nENDSEC\n0\nEOF\n999\n";
    const text = `${prefix}${" ".repeat(MAX_DRAWING_CHARS - prefix.length - 1)}\n`;
    expect(text.length).toBe(MAX_DRAWING_CHARS);
    expect(read(text)).toEqual([]);
    expect(refusal(() => read(`${text} `))).toContain("the DXF file is too large");
  });

  // Value: protects=a mesh polyline is left out, a spline-fit polyline's frame points skipped, and a piece's source is its
  // record's index (a POLYLINE's VERTEX and SEQEND records counted, as the filter cuts them with it); fails_when=a mesh's
  // records read as one line, or the frame's points join the curve's; why_new=port of upstream's POLYLINE flag rules.
  it("leaves out a polygon mesh and a spline-fit polyline's frame points", () => {
    const vertex = (x: number, y: number, flag = 0) => `0~VERTEX~10~${x}~20~${y}~70~${flag}~`;
    expect(entities(`0~POLYLINE~70~16~${vertex(0, 0)}${vertex(1, 0)}0~SEQEND~0~LINE~10~0~20~0~11~0~21~1~`).map((g) => [g.kind, g.source])).toEqual([["line", 4]]);
    expect(entities(`0~POLYLINE~70~64~${vertex(0, 0)}${vertex(1, 0)}0~SEQEND~`)).toEqual([]);
    const fit = entities(`0~POLYLINE~70~4~${vertex(0, 0)}${vertex(5, 9, 16)}${vertex(10, 0)}0~SEQEND~`);
    expect(shapes(fit)).toEqual([{ kind: "line", a: [0, 0], b: [10, 0] }]);
  });

  // Value: protects=a POINT is a lone point and paper space is left out; fails_when=a point is dropped or paper space
  // drawn; why_new=upstream read_dxf's POINT and group 67.
  it("reads a POINT and leaves paper space out", () => {
    expect(shapes(entities("0~POINT~10~3~20~4~0~POINT~67~1~10~5~20~5~"))).toEqual([{ kind: "point", p: [3, 4] }]);
  });
});

describe("a file's line ends, unit and left-out entities (upstream dxf.rs)", () => {
  // An old Mac program ends each line with a carriage return alone (#36767).
  it("reads lines that end in a carriage return alone (lines_that_end_in_a_carriage_return_alone_read_like_line_feeds)", () => {
    const lf = "0\nSECTION\n2\nHEADER\n9\n$INSUNITS\n70\n1\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n0\nCIRCLE\n10\n1\n20\n2\n40\n2\n0\nENDSEC\n0\nEOF\n";
    const mac = lf.replace(/\n/g, "\r");
    // Some tools add a line feed at the end of a file they copy.
    for (const text of [lf, mac, `${mac}\n`, lf.replace(/\n/g, "\r\n")]) expect(shapes(read(text))).toEqual([{ kind: "circle", c: [25.4, 50.8], r: 50.8 }]);
    const pairs = (text: string) => dxfPairs(text).map((p) => [p.code, p.value]);
    // In a classic Mac file a carriage return and line feed is one line end, and an empty value before one is a value.
    expect(pairs("0\rTEXT\r\n1\r\r\n0\rEOF\r")).toEqual([[0, "TEXT"], [1, ""], [0, "EOF"]]);
    // In a file with line feeds a carriage return inside a value is part of the value.
    expect(pairs("0\nTEXT\n1\na\rb\n0\nEOF\n")).toEqual([[0, "TEXT"], [1, "a\rb"], [0, "EOF"]]);
    const spatial = "0\nSECTION\n2\nENTITIES\n0\nLINE\n10\n0\n20\n0\n30\n0\n11\n1\n21\n2\n31\n3\n0\nENDSEC\n0\nEOF\n";
    expect(dxfLeavesPlane(spatial.replace(/\n/g, "\r"))).toBe(true);
  });

  it("notes a unit code the reference does not list, and reads it as millimetres (a_unit_code_the_reference_does_not_list_is_noted_and_read_as_before)", () => {
    const file = (header: string) => `0\nSECTION\n2\nHEADER\n${header}0\nENDSEC\n0\nSECTION\n2\nENTITIES\n0\nLINE\n10\n0\n20\n0\n11\n2\n21\n0\n0\nENDSEC\n0\nEOF\n`;
    const units = (code: string) => file(`9\n$INSUNITS\n70\n${code}\n`);
    const note = (text: string) => dxfUnitNote(dxfPairs(text));
    const plain = read(file(""));
    for (const code of ["25", "-1", "1.0", "nan", "32768", "x"]) {
      expect(read(units(code)), code).toEqual(plain);
      expect(note(units(code)), code).toBe(`$INSUNITS ${code} is not a unit the DXF reference lists, so lengths are read as 1 mm per unit`);
    }
    for (const code of ["0", "1", "4", "6", "24"]) expect(note(units(code)), code).toBeNull();
    // No unit, one with no value of its own, a long value shown short, and no DXF at all.
    expect(note(file(""))).toBeNull();
    expect(note(file("9\n$INSUNITS\n"))).toBeNull();
    expect(note(units("7".repeat(60)))!.length).toBeLessThan(120);
    expect(note("not a drawing")).toBeNull();
  });

  it("counts a block's attributes as left out, not the mark that ends them (a_blocks_attributes_are_left_out_without_the_mark_that_ends_them)", () => {
    const attributes = "0\nINSERT\n2\nB\n66\n1\n10\n0\n20\n0\n0\nATTRIB\n1\nA\n0\nATTRIB\n1\nB\n0\nSEQEND\n";
    expect(readDxfDrawing(tilde(`0~SECTION~2~ENTITIES~${attributes}0~HATCH~0~ENDSEC~0~EOF~`)).leftOut).toEqual([["ATTRIB", 2], ["HATCH", 1]]);
    // A stray one is an entity this reader does not know.
    expect(readDxfDrawing(tilde("0~SECTION~2~ENTITIES~0~HATCH~0~SEQEND~0~ENDSEC~0~EOF~")).leftOut).toEqual([["HATCH", 1], ["SEQEND", 1]]);
  });
});

describe("a SPLINE's knots and weights (upstream knotted_pieces, read as Bézier pieces)", () => {
  /** A point of the B-spline (de Boor) at u, rational with weights. */
  const deBoor = (p: number, ctrl: readonly Vec2[], knots: readonly number[], weights: readonly number[], u: number): Vec2 => {
    const n = ctrl.length;
    let i = p;
    while (i < n - 1 && u >= knots[i + 1]!) i++;
    const w = (j: number) => (weights.length ? weights[j]! : 1);
    const d = Array.from({ length: p + 1 }, (_, j) => {
      const q = ctrl[i - p + j]!, ww = w(i - p + j);
      return [q[0] * ww, q[1] * ww, ww];
    });
    for (let r = 1; r <= p; r++) {
      for (let j = p; j >= r; j--) {
        const k = i - p + j;
        const alpha = (u - knots[k]!) / (knots[k + p - r + 1]! - knots[k]!);
        d[j] = d[j]!.map((v, c) => (1 - alpha) * d[j - 1]![c]! + alpha * v);
      }
    }
    return [d[p]![0]! / d[p]![2]!, d[p]![1]! / d[p]![2]!];
  };
  /** A point of a piece the reader made, at t in 0..1. */
  const pieceAt = (g: ReturnType<typeof knottedPieces> extends (infer P)[] | null ? P : never, t: number): Vec2 => {
    if (g.kind === "spline" && g.control) {
      let q = g.pts.map((x) => [...x]);
      while (q.length > 1) q = q.slice(1).map((b, j) => b.map((v, c) => (1 - t) * q[j]![c]! + t * v));
      return [q[0]![0]!, q[0]![1]!];
    }
    if (g.kind === "conic") {
      const w = g.rho / (1 - g.rho);
      const [k0, k1, k2] = [(1 - t) * (1 - t), 2 * t * (1 - t) * w, t * t];
      const s = k0 + k1 + k2;
      return [(g.a[0] * k0 + g.apex[0] * k1 + g.b[0] * k2) / s, (g.a[1] * k0 + g.apex[1] * k1 + g.b[1] * k2) / s];
    }
    throw new Error(g.kind);
  };

  // Value: protects=a non-uniform or periodic spline's own curve comes in exactly, piece by piece, and the uniform
  // unweighted one and invalid knots are left to the control-spline reading; fails_when=a piece leaves the curve the
  // knots describe; why_new=NuoCAD's reading of upstream's Nurbs pieces (the sketch has no knots).
  it("cuts a spline into Bézier pieces that lie on the curve its knots describe", () => {
    const ctrl: Vec2[] = [[0, 0], [1, 2], [3, 3], [5, 1], [6, 4], [8, 0]];
    const p = 3;
    const cases: [number[], number[]][] = [
      [[0, 0, 0, 0, 1, 3, 4, 4, 4, 4], []], // clamped, uneven
      [[0, 1, 2, 3, 4, 5, 6, 7, 8, 9], []], // periodic (unclamped), its domain 3..6
      [[0, 0, 0, 0, 1, 2, 3, 3, 3, 3], [1, 2, 1, 1, 3, 1]], // rational cubic: fit pieces
    ];
    for (const [knots, weights] of cases) {
      const pieces = knottedPieces(p, ctrl, knots, weights, null);
      expect(pieces).not.toBeNull();
      const spans = [...new Set(knots.slice(p, ctrl.length + 1))];
      expect(pieces).toHaveLength(spans.length - 1);
      pieces!.forEach((g, s) => {
        const [u0, u1] = [spans[s]!, spans[s + 1]!];
        if (g.kind === "spline" && !g.control) {
          // A rational piece of degree 3: its fit points lie on the curve.
          g.pts.forEach((q, j) => expect(dist(q, deBoor(p, ctrl, knots, weights, u0 + ((u1 - u0) * j) / 32))).toBeLessThan(1e-9));
          return;
        }
        for (let k = 0; k <= 10; k++) expect(dist(pieceAt(g, k / 10), deBoor(p, ctrl, knots, weights, u0 + ((u1 - u0) * k) / 10 - (k === 10 ? 1e-12 : 0)))).toBeLessThan(1e-9);
      });
    }
    // A rational quadratic: conic pieces on the curve (the conic is in its standard form, so its parameter is not the
    // spline's: each of its points is checked against the nearest point of the spline's span).
    const [qc, qk, qw]: [Vec2[], number[], number[]] = [[[0, 0], [1, 1], [2, 0], [3, 1]], [0, 0, 0, 1, 2, 2, 2], [1, 2, 0.5, 1]];
    const quad = knottedPieces(2, qc, qk, qw, null)!;
    expect(quad.map((g) => g.kind)).toEqual(["conic", "conic"]);
    const nearest = (q: Vec2, u0: number, u1: number) => {
      let [a, b] = [u0, u1 - 1e-12];
      for (let i = 0; i < 200; i++) {
        const m1 = a + (b - a) / 3, m2 = b - (b - a) / 3;
        if (dist(q, deBoor(2, qc, qk, qw, m1)) < dist(q, deBoor(2, qc, qk, qw, m2))) b = m2;
        else a = m1;
      }
      return dist(q, deBoor(2, qc, qk, qw, (a + b) / 2));
    };
    quad.forEach((g, s) => {
      for (let k = 0; k <= 10; k++) expect(nearest(pieceAt(g, k / 10), s, s + 1)).toBeLessThan(1e-9);
    });
    // The evenly spaced unweighted spline, broken knots and decreasing knots: left to the control-spline reading.
    expect(knottedPieces(3, ctrl, [0, 0, 0, 0, 1, 2, 3, 3, 3, 3], [], null)).toBeNull();
    expect(knottedPieces(3, ctrl, [0, 0, 0, 1, 2, 3, 3, 3], [], null)).toBeNull();
    expect(knottedPieces(3, ctrl, [0, 0, 0, 0, 2, 1, 3, 3, 3, 3], [], null)).toBeNull();
    expect(knottedPieces(3, ctrl, [0, 0, 0, 0, 1, 2, 3, 3, 3, 3], [1, 1, 1, 1, 1, 0], null)).toBeNull();
  });
});

describe("binary DXF (upstream binary.rs)", () => {
  /** A binary DXF writer (upstream's BinaryDxf test builder). */
  class BinaryDxf {
    readonly bytes: number[] = [...new TextEncoder().encode("AutoCAD Binary DXF\r\n\x1a\0")];
    constructor(readonly wide: boolean) {}
    private code(c: number) {
      const b = new Uint8Array(new Int16Array([c]).buffer);
      if (this.wide) this.bytes.push(...b);
      else if (c >= 0 && c < 255) this.bytes.push(c);
      else this.bytes.push(255, ...b);
    }
    s(c: number, v: string) {
      return this.raw(c, new TextEncoder().encode(v));
    }
    raw(c: number, v: Uint8Array | number[]) {
      this.code(c);
      this.bytes.push(...v, 0);
      return this;
    }
    d(c: number, v: number) {
      this.code(c);
      this.bytes.push(...new Uint8Array(new Float64Array([v]).buffer));
      return this;
    }
    i16(c: number, v: number) {
      this.code(c);
      this.bytes.push(...new Uint8Array(new Int16Array([v]).buffer));
      return this;
    }
    i32(c: number, v: number) {
      this.code(c);
      this.bytes.push(...new Uint8Array(new Int32Array([v]).buffer));
      return this;
    }
    chunk(c: number, v: number[]) {
      this.code(c);
      this.bytes.push(v.length, ...v);
      return this;
    }
    get u8() {
      return Uint8Array.from(this.bytes);
    }
  }
  const sample = (wide: boolean) =>
    new BinaryDxf(wide)
      .s(0, "SECTION").s(2, "HEADER").s(9, "$INSUNITS").i16(70, 1).s(0, "ENDSEC")
      .s(0, "SECTION").s(2, "ENTITIES")
      .s(0, "LINE").s(8, "0").d(10, 0).d(20, 0).d(11, 2).d(21, 0)
      .s(0, "CIRCLE").s(8, "0").chunk(310, [0xde, 0xad]).d(10, 1).d(20, 1).d(40, 0.5)
      .s(0, "LWPOLYLINE").s(8, "0").i32(90, 2).i16(70, 1).d(10, 0).d(20, 0).d(42, 1).d(10, 1).d(20, 0).d(42, 1)
      .s(0, "ENDSEC").s(0, "EOF").u8;

  // Value: protects=a binary DXF reads as the ASCII groups it stores, in both code widths, an escaped wide code and an
  // embedded object's string; fails_when=a group's value reads in the wrong form; why_new=port of
  // a_binary_dxf_reads_as_the_ascii_groups_it_stores.
  it("reads as the ASCII groups it stores (a_binary_dxf_reads_as_the_ascii_groups_it_stores)", () => {
    for (const wide of [true, false]) {
      const text = binaryDxfToText(sample(wide));
      expect(text.startsWith("0\nSECTION\n2\nHEADER\n9\n$INSUNITS\n70\n1\n")).toBe(true);
      expect(text).toContain("310\nDEAD\n10\n1.0\n20\n1.0\n40\n0.5\n");
      expect(text.endsWith("0\nEOF\n")).toBe(true);
    }
    expect(binaryDxfToText(new BinaryDxf(false).s(0, "SECTION").s(1001, "APP").s(0, "EOF").u8)).toBe("0\nSECTION\n1001\nAPP\n0\nEOF\n");
    expect(binaryDxfToText(new BinaryDxf(true).s(0, "SECTION").s(101, "Embedded Object").s(0, "EOF").u8)).toBe("0\nSECTION\n101\nEmbedded Object\n0\nEOF\n");
  });

  // Value: protects=a binary DXF imports as its ASCII twin, and its base64 is what the core takes; fails_when=its pieces
  // differ; why_new=port of a_binary_dxf_imports_like_its_ascii_twin.
  it("imports like its ASCII twin (a_binary_dxf_imports_like_its_ascii_twin)", () => {
    for (const wide of [true, false]) {
      const g = read(dxfTextFromBytes(sample(wide)));
      expect(g).toHaveLength(4);
      expect(g[0]!.kind === "line" && dist(g[0]!.a, g[0]!.b)).toBe(50.8);
      expect(g[1]!.kind === "circle" && g[1]!.r).toBe(12.7);
      expect(g.slice(2).every((x) => x.kind === "arc")).toBe(true);
      const b64 = btoa(String.fromCharCode(...sample(wide)));
      expect(b64.startsWith(BINARY_DXF_BASE64)).toBe(true);
    }
    expect(dxfTextFromBytes(new TextEncoder().encode("0\nEOF\n"))).toBe("0\nEOF\n");
  });

  // Value: protects=strings in the declared code page, UTF-8 from AC1021 on, an unknown page read as UTF-8; fails_when=a
  // name reads garbled; why_new=port of a_binary_dxf_reads_text_in_its_declared_code_page.
  it("reads text in its declared code page (a_binary_dxf_reads_text_in_its_declared_code_page)", () => {
    const versioned = (version: string | null, page: string, label: number[]) => {
      const b = new BinaryDxf(true).s(0, "SECTION").s(2, "HEADER");
      if (version) b.s(9, "$ACADVER").s(1, version);
      b.s(9, "$DWGCODEPAGE").s(3, page).s(0, "ENDSEC");
      return binaryDxfToText(b.s(0, "SECTION").s(2, "ENTITIES").s(0, "TEXT").raw(1, label).s(0, "ENDSEC").s(0, "EOF").u8);
    };
    const drawing = (page: string, label: number[]) => versioned(null, page, label);
    const utf8 = (s: string) => [...new TextEncoder().encode(s)];
    expect(drawing("ANSI_1252", [0x4d, 0xfc, 0x6c, 0x6c, 0x65, 0x72])).toContain("\n1\nMüller\n");
    expect(versioned("AC1021", "ANSI_1252", utf8("Müller"))).toContain("\n1\nMüller\n");
    expect(versioned("AC1032", "ANSI_932", utf8("ﾅｼ"))).toContain("\n1\nﾅｼ\n");
    expect(versioned("AC1018", "ANSI_932", [0xc5, 0xbc])).toContain("\n1\nﾅｼ\n");
    expect(drawing("ANSI_932", [0xc5, 0xbc])).toContain("\n1\nﾅｼ\n");
    expect(drawing("ANSI_1251", [0xcf, 0xe8, 0xf2])).toContain("\n1\nПит\n");
    expect(drawing("ANSI_932", [0x83, 0x6c, 0x83, 0x57])).toContain("\n1\nネジ\n");
    expect(drawing("DOS437", [0x4d, 0xfc, 0x6c, 0x6c, 0x65, 0x72])).toContain("\n1\nM\ufffdller\n");
  });

  // Value: protects=a damaged binary DXF is an error, never a crash; fails_when=a cut or mutated file throws anything but
  // DrawingError, or a line break in a string starts a group; why_new=port of a_damaged_binary_dxf_is_an_error_not_a_crash.
  it("is an error, not a crash, when damaged (a_damaged_binary_dxf_is_an_error_not_a_crash)", () => {
    const whole = sample(true);
    const sentinel = 22;
    const tryRead = (b: Uint8Array) => {
      try {
        binaryDxfToText(b);
        return true;
      } catch (e) {
        expect(e).toBeInstanceOf(DrawingError);
        return false;
      }
    };
    for (let cut = sentinel; cut < whole.length - 1; cut++) tryRead(whole.subarray(0, cut));
    expect(tryRead(whole.subarray(0, whole.length - 3))).toBe(false);
    expect(tryRead(whole.subarray(0, sentinel))).toBe(false);
    expect(refusal(() => binaryDxfToText(new BinaryDxf(true).s(0, "SECTION").i16(1100, 0).u8))).toContain("1100");
    expect(tryRead(new BinaryDxf(true).s(0, "SECTION").d(10, NaN).u8)).toBe(false);
    expect(binaryDxfToText(new BinaryDxf(true).s(0, "SECTION").s(1, "a\n0\nEOF").s(0, "EOF").u8)).toBe("0\nSECTION\n1\na 0 EOF\n0\nEOF\n");
    let rng = 0x2545f4914f6cdd1dn;
    const mask = (1n << 64n) - 1n;
    for (let n = 0; n < 2000; n++) {
      const b = Uint8Array.from(whole);
      for (let k = 0; k < 4; k++) {
        rng ^= (rng << 13n) & mask;
        rng ^= rng >> 7n;
        rng ^= (rng << 17n) & mask;
        const at = sentinel + Number(rng % BigInt(b.length - sentinel));
        b[at] = Number((rng >> 32n) & 0xffn);
      }
      tryRead(b);
    }
  });
});

// ---- sketch.insert_dxf and the DXF half of sketch.drawing_bounds (upstream sketch_import.rs) ---------------------------

const insertDxf = (ops: PilotCadOps, params: Record<string, unknown>) => ops.execute("sketch.insert_dxf", params, meta(ops, "insert a DXF"));
const boundsOf = (ops: PilotCadOps, params: Record<string, unknown>) => agentCall(ops, "sketch.drawing_bounds", params, meta(ops, "how big"));
const sketchOf = (ops: PilotCadOps, id: string): SketchView => ops.sketches().find((k) => k.stepId === id)!;
/** A loop's area (shoelace), its holes taken off. */
const areaOf = (k: SketchView) =>
  k.profiles.map((pr) => {
    const a = (l: readonly Vec2[]) => Math.abs(l.reduce((sum, q, i) => sum + q[0] * l[(i + 1) % l.length]![1] - l[(i + 1) % l.length]![0] * q[1], 0)) / 2;
    return a(pr.outer) - pr.holes.reduce((sum, h) => sum + a(h), 0);
  });
const dxfOf = (body: string) => `0\nSECTION\n2\nENTITIES\n${body}0\nENDSEC\n0\nEOF\n`;
const RECT_DXF = dxfOf("0\nLINE\n10\n0\n20\n0\n11\n10\n21\n0\n0\nLINE\n10\n10\n20\n0\n11\n10\n21\n10\n0\nLINE\n10\n10\n20\n10\n11\n0\n21\n10\n0\nLINE\n10\n0\n20\n10\n11\n0\n21\n0\n");

describe("sketch.insert_dxf (upstream sketch_import.rs)", () => {
  // Value: protects=a sketch exported as DXF inserts again as the same profiles, into a new sketch when none is open; a
  // path is refused; ends a hair apart close within the tolerance and not past it; fails_when=a profile is lost or the
  // tolerance is not the join's; why_new=port of dxf_and_svg_round_trip_into_sketches (its DXF half).
  it("round-trips a sketch through DXF and joins ends within the tolerance (dxf_and_svg_round_trip_into_sketches)", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    must(ops.execute("sketch.rectangle.two_point", { p0: [0, 0], p1: [30, 20] }, meta(ops, "a plate")));
    must(ops.execute("sketch.circle.center", { center: [10, 10], radius: 4 }, meta(ops, "a hole")));
    const dxf = must(ops.sketch.exportDxf({})).dxf;
    must(ops.sketch.finish({}, meta(ops, "done")));
    const r = must(insertDxf(ops, { text: dxf, at: [100, 0] }));
    expect(r.curves).toBe(5);
    expect(r.created_sketch).toBe(r.sketch);
    const areas = areaOf(sketchOf(ops, r.sketch!)).sort((a, b) => a - b);
    expect(areas).toHaveLength(2);
    expectClose(areas[1]!, 600 - Math.PI * 16, 1e-3);
    must(ops.sketch.finish({}, meta(ops, "done")));
    expect(refused(insertDxf(ops, { path: "/nonexistent.dxf" }), "BadParams").what).toContain("/text");
    expect(refused(insertDxf(ops, { text: RECT_DXF, path: "/nonexistent.dxf" }), "BadParams").what).toContain("/path");
    const gappy = dxfOf("0\nLINE\n10\n0\n20\n0\n11\n10\n21\n0\n0\nLINE\n10\n10.00005\n20\n0\n11\n10\n21\n10\n0\nLINE\n10\n10\n20\n10\n11\n0\n21\n10\n0\nLINE\n10\n0\n20\n10.00003\n11\n0\n21\n0.00004\n");
    // Upstream counts profiles (1, then 0); NuoCAD's profile finder closes a gap this small on its own, so the join is
    // read off the points (the sketch's origin aside): the square's four corners shared, or the three gaps kept.
    for (const [tol, n] of [[1e-4, 4], [1e-6, 7]] as const) {
      const g = must(insertDxf(ops, { text: gappy, tolerance: tol }));
      expect(sketchOf(ops, g.sketch!).points.filter((q) => q.id !== "origin").length).toBe(n);
      must(ops.sketch.finish({}, meta(ops, "done")));
    }
  });

  // Value: protects=a degree-9 SPLINE with fewer control points than its degree needs comes in whole, as one spline;
  // fails_when=it is refused or split; why_new=port of a_degree_nine_spline_with_few_control_points_comes_in_whole.
  it("takes a degree-nine spline with few control points whole (a_degree_nine_spline_with_few_control_points_comes_in_whole)", () => {
    const ops = new PilotCadOps(kernel, solver);
    for (let n = 2; n <= 10; n++) {
      const points = Array.from({ length: n }, (_, i) => `10\n${i}\n20\n${i % 2}\n`).join("");
      const r = must(insertDxf(ops, { text: dxfOf(`0\nSPLINE\n71\n9\n${points}`) }));
      expect(r.curves).toBe(1);
      must(ops.sketch.finish({}, meta(ops, "done")));
    }
  });

  // Value: protects=a closed SPLINE with more control points than a sketch spline holds keeps its whole loop and makes a
  // profile; fails_when=its tail is cut off; why_new=port of a_closed_spline_with_too_many_control_points_still_closes (#11119).
  it("keeps a closed spline over the point cap closed (a_closed_spline_with_too_many_control_points_still_closes)", () => {
    const n = MAX_SPLINE_POINTS * 3;
    const points = Array.from({ length: n + 1 }, (_, i) => {
      const a = (2 * Math.PI * (i % n)) / n;
      return `10\n${30 * Math.cos(a)}\n20\n${30 * Math.sin(a)}\n`;
    }).join("");
    const ops = new PilotCadOps(kernel, solver);
    const r = must(insertDxf(ops, { text: dxfOf(`0\nSPLINE\n70\n11\n71\n3\n${points}`), simplify: 0 }));
    const k = sketchOf(ops, r.sketch!);
    expect(k.profiles).toHaveLength(1);
    expect(Math.abs(areaOf(k)[0]! - Math.PI * 900)).toBeLessThan(Math.PI * 900 * 0.01);
  });

  /** A DXF SPLINE of `degree` over `ctrl` with `knots` and `weights` (upstream spline_dxf). */
  const splineDxf = (flags: number, degree: number, ctrl: readonly Vec2[], knots: readonly number[], weights: readonly number[]) =>
    `0\nSPLINE\n70\n${flags}\n71\n${degree}\n72\n${knots.length}\n73\n${ctrl.length}\n${knots.map((x) => `40\n${x}\n`).join("")}${weights.map((w) => `41\n${w}\n`).join("")}${ctrl.map(([x, y]) => `10\n${x}\n20\n${y}\n30\n0\n`).join("")}`;
  /** The curves sketch.insert_dxf makes of `entities`, as the sketch has them, and its points by id. */
  const imported = (entities: string) => {
    const ops = new PilotCadOps(kernel, solver);
    const r = must(insertDxf(ops, { text: dxfOf(entities) }));
    const k = sketchOf(ops, r.sketch!);
    const pos = (id: string) => k.points.find((q) => q.id === id)!.pos;
    return { k, pos, ops, r };
  };

  // Value: protects=a SPLINE's own knots and weights give its curve: a rational quadratic quarter circle lies on the
  // circle (within the cubic that stands for its conic), and a triple knot keeps its sharp corner; evenly spaced knots
  // stay one control spline; fails_when=the knots are dropped and the curve rounds off; why_new=port of
  // a_spline_keeps_its_knots_and_weights (#9355), read as Bézier pieces (NuoCAD's sketch splines have no knots).
  it("keeps a spline's knots and weights as its curve (a_spline_keeps_its_knots_and_weights)", () => {
    const w = Math.SQRT1_2;
    const quarter = imported(splineDxf(8, 2, [[10, 0], [10, 10], [0, 10]], [0, 0, 0, 1, 1, 1], [1, w, 1]));
    expect(quarter.r.curves).toBe(1);
    // The conic comes in as its cubic (conicCubic): its ends on the circle, its inner points where λ = 4w/(3(1 + w)) puts
    // them, so the curve stays within 2.7e-4 of the radius of the circle.
    const q = quarter.k.curves[0]!;
    const qp = q.type === "spline" ? q.points.map(quarter.pos) : [];
    expect(qp).toHaveLength(4);
    const lambda = (4 * w) / (3 * (1 + w));
    expectClose(qp[0]!, [10, 0], 1e-9);
    expectClose(qp[1]!, [10, 10 * lambda], 1e-9);
    expectClose(qp[3]!, [0, 10], 1e-9);
    const ctrl: Vec2[] = [[0, 0], [10, 0], [20, 0], [20, 0], [20, 10], [20, 20], [10, 30]];
    const knots = [0, 0, 0, 0, 0.5, 0.5, 0.5, 1, 1, 1, 1];
    const cornered = imported(splineDxf(8, 3, ctrl, knots, []));
    // Two Bézier pieces meeting at the corner (20, 0), the fourth control point.
    expect(cornered.r.curves).toBe(2);
    const splines = cornered.k.curves.filter((c) => c.type === "spline");
    expect(splines).toHaveLength(2);
    const ends = splines.map((c) => (c.type === "spline" ? [cornered.pos(c.points[0]!), cornered.pos(c.points.at(-1)!)] : []));
    expectClose(ends[0]![1]!, [20, 0], 1e-9);
    expectClose(ends[1]![0]!, [20, 0], 1e-9);
    const plain = imported(splineDxf(8, 3, ctrl.slice(3), [0, 0, 0, 0, 1, 1, 1, 1], []));
    expect(plain.k.curves).toHaveLength(1);
    expect(plain.k.curves[0]).toMatchObject({ type: "spline", degree: 3 });
    expect(plain.k.curves[0]!.type === "spline" && plain.k.curves[0]!.points.length).toBe(4);
  });

  // Value: protects=a periodic SPLINE comes in as the same closed curve and closes into a profile; fails_when=its open
  // knots read as a clamped spline over all its points, or its pieces do not close; why_new=port of
  // a_periodic_spline_comes_in_closed_with_clamped_knots (#9355).
  const LONG: readonly Vec2[] = Array.from({ length: 1200 }, (_, i) => [i, (i % 7) * 3] as const);
  const splinesIn = (entities: string) => {
    const { k, pos, r } = imported(entities);
    return { r, splines: k.curves.flatMap((c) => (c.type === "spline" ? [{ pts: c.points.map(pos), control: c.control }] : [])) };
  };

  // It was thinned to 500 of its points over evenly spaced knots, which pulled the outline off its own curve (#32880).
  it("splits an evenly spaced spline past the point cap along its own curve (a_spline_past_the_point_cap_comes_in_on_its_own_curve)", () => {
    // 700 points are within the solver's limits as several splines; 1200 points are read the same way.
    const whole = LONG.slice(0, 700), { splines, r } = splinesIn(splineDxf(8, 3, whole, [], []));
    expect(r.warnings.join(" ")).not.toContain("thinned");
    expect(splines.length).toBe(2);
    // The pieces follow on along the curve of all the points: the first over the spans its points leave.
    let from = 0;
    for (const s of splines) {
      expect(s.pts.length).toBeLessThanOrEqual(MAX_SPLINE_POINTS);
      const spans = s.pts.length - 3;
      for (let i = 0; i <= 60; i++) expect(dist(bsplineAt(s.pts, 3, i / 60), bsplineAt(whole, 3, (from + (spans * i) / 60) / 697))).toBeLessThan(1e-9);
      from += spans;
    }
    expect(from).toBe(697);
    // Weights without valid knots describe no curve, and broken ones neither: they are left out.
    for (const weights of [LONG.map((_, i) => 1 + (i % 5)), [0, 0, 0]]) {
      const { geometry, longSplines } = readDxfDrawing(dxfOf(splineDxf(8, 3, LONG, [], weights)));
      expect([geometry.length, longSplines]).toEqual([3, 1]);
    }
    // Any degree is split so.
    for (const degree of [1, 2, 5, 9]) {
      let at = 0;
      for (const g of readDxfDrawing(dxfOf(splineDxf(8, degree, LONG, [], []))).geometry) {
        if (g.kind !== "spline") throw new Error(g.kind);
        const spans = g.pts.length - degree;
        for (let i = 0; i <= 20; i++) expect(dist(bsplineAt(g.pts, degree, i / 20), bsplineAt(LONG, degree, (at + (spans * i) / 20) / (1200 - degree)))).toBeLessThan(1e-9);
        at += spans;
      }
      expect(at).toBe(1200 - degree);
    }
  });

  it("draws a long spline through its fit points, and takes flat knots as none (a_long_spline_with_fit_points_uses_them_and_flat_knots_count_as_none)", () => {
    const ctrl = Array.from({ length: 601 }, (_, i) => [i, i % 5] as const);
    const even = [0, 0, 0, ...Array.from({ length: 599 }, (_, i) => i), 598, 598, 598];
    const flat = Array.from({ length: 605 }, () => 0);
    for (const knots of [even, [], flat]) {
      const { splines } = splinesIn(`${splineDxf(8, 3, ctrl, knots, [])}11\n0\n21\n0\n11\n300\n21\n40\n11\n600\n21\n0\n`);
      expect(splines.map((s) => [s.pts.length, s.control])).toEqual([[3, false]]);
    }
    expect(splinesIn(splineDxf(8, 3, ctrl, flat, [])).splines).toHaveLength(2);
  });

  it("thins a long spline whose weights are broken (valid_knots_with_broken_weights_come_in_thinned)", () => {
    const n = 601, ctrl = Array.from({ length: n }, (_, i) => [i, i % 5] as const);
    const knots = [0, 0, 0, ...Array.from({ length: n - 2 }, (_, i) => i), n - 3, n - 3, n - 3];
    const good = ctrl.map(() => 1);
    for (const weights of [good.slice(1), good.map((w, i) => (i === 17 ? 0 : w)), good.map((w, i) => (i === n - 1 ? -2 : w)), [...good, 1, 1, 1]]) {
      const { splines } = splinesIn(splineDxf(8, 3, ctrl, knots, weights));
      expect(splines).toHaveLength(1);
      expect(splines[0]!.pts.length).toBeLessThanOrEqual(MAX_SPLINE_POINTS);
    }
    expect(splinesIn(splineDxf(8, 3, ctrl, knots, good)).splines).toHaveLength(2);
  });

  // An INSERT array of a block with a long spline passes the reader's work limit with the spline whole and not with it
  // thinned; no spacing puts every copy on the same points, so the sketch takes them.
  it("reads thinned what it can only read so, and says so (a_drawing_only_readable_thinned_is_read_thinned)", () => {
    const knots = [0, 0, 0, ...Array.from({ length: 1198 }, (_, i) => i * (1 + i / 1e4)), ...Array.from({ length: 3 }, () => 1197 * 1.1197)];
    const text = `0\nSECTION\n2\nBLOCKS\n0\nBLOCK\n2\nB\n10\n0\n20\n0\n${splineDxf(8, 3, LONG, knots, [])}0\nENDBLK\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n0\nINSERT\n2\nB\n10\n0\n20\n0\n70\n2000\n71\n1\n44\n0\n45\n0\n0\nENDSEC\n0\nEOF\n`;
    const whole = refusal(() => readDxfDrawing(text));
    expect(readDxfDrawing(text, true).geometry).toHaveLength(2000);
    const ops = new PilotCadOps(kernel, solver);
    must(boundsOf(ops, { text, format: "dxf" }));
    const r = must(insertDxf(ops, { text }));
    expect(r.warnings).toContain(`the drawing could not be read with its long SPLINEs kept whole (${whole}), so each SPLINE with more than 500 control points was thinned to 500, as before`);
  });

  // A sketch with no room for the pieces takes the spline as it did before, and the reply says why it was thinned.
  it("adds a long spline thinned when the sketch does not take it whole", () => {
    const ops = new PilotCadOps(kernel, solver);
    const longer = Array.from({ length: MAX_ENTITIES }, (_, i) => [i / 10, (i % 7) * 3] as const);
    const r = must(insertDxf(ops, { text: dxfOf(splineDxf(8, 3, longer, [], [])) }));
    expect(r.created!.curves).toHaveLength(1);
    const said = r.warnings.filter((w) => w.includes("thinned"));
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/^the drawing could not be added with its long SPLINEs kept whole \(.*\), so each SPLINE with more than 500 control points was thinned to 500, as before$/);
    // Simplify's Auto counts what the insert would add: nothing to simplify, thinned.
    expect(must(boundsOf(ops, { text: dxfOf(splineDxf(8, 3, longer, [], [])), format: "dxf", fit: true }))).toMatchObject({ auto_simplify: 0 });
  });

  it("closes a periodic spline (a_periodic_spline_comes_in_closed_with_clamped_knots)", () => {
    const ring: Vec2[] = Array.from({ length: 6 }, (_, i) => [20 * Math.cos((2 * Math.PI * i) / 6), 20 * Math.sin((2 * Math.PI * i) / 6)] as const);
    const ctrl = [...ring, ...ring.slice(0, 3)];
    const knots = Array.from({ length: 13 }, (_, i) => i);
    const { k, pos } = imported(splineDxf(11, 3, ctrl, knots, []));
    expect(k.profiles).toHaveLength(1);
    // The uniform cubic B-spline over the ring passes through (p0 + 4 p1 + p2) / 6 at each knot: the pieces' ends.
    const ends = k.curves.flatMap((c) => (c.type === "spline" ? [pos(c.points[0]!)] : []));
    expect(ends).toHaveLength(6);
    for (let i = 0; i < 6; i++) {
      const [p0, p1, p2] = [ring[i]!, ring[(i + 1) % 6]!, ring[(i + 2) % 6]!];
      const want: Vec2 = [(p0[0] + 4 * p1[0] + p2[0]) / 6, (p0[1] + 4 * p1[1] + p2[1]) / 6];
      expect(ends.some((e) => dist(e, want) < 1e-9)).toBe(true);
    }
  });

  // Value: protects=a knot repeated more than the degree breaks the curve into pieces that jump there, and decreasing
  // knots come in as before, one spline over all the points; fails_when=the break is bridged or bad knots are refused;
  // why_new=port of a_broken_or_invalid_knotted_spline_still_comes_in (#9355).
  it("takes a broken or invalid knotted spline (a_broken_or_invalid_knotted_spline_still_comes_in)", () => {
    const ctrl: Vec2[] = [[0, 0], [10, 5], [20, 0], [30, 10], [40, 0], [50, 5]];
    const broken = imported(splineDxf(8, 2, ctrl, [0, 0, 0, 0.5, 0.5, 0.5, 1, 1, 1], []));
    const pieces = broken.k.curves.filter((c) => c.type === "spline");
    expect(pieces).toHaveLength(2);
    const pts = pieces.map((c) => (c.type === "spline" ? c.points.map(broken.pos) : []));
    expect(pts.every((q) => q.length === 3)).toBe(true);
    expectClose(pts[0]![2]!, [20, 0], 1e-9);
    expectClose(pts[1]![0]!, [30, 10], 1e-9);
    const decreasing = imported(splineDxf(8, 2, ctrl, [0, 0, 0, 0.7, 0.3, 0.5, 1, 1, 1], []));
    expect(decreasing.k.curves).toHaveLength(1);
    expect(decreasing.k.curves[0]!.type === "spline" && [decreasing.k.curves[0]!.degree, decreasing.k.curves[0]!.points.length]).toEqual([2, 6]);
  });

  // Value: protects=a drawing with more entities than a sketch holds is refused naming the cap and that scale does not
  // help, and leaves no empty sketch behind; fails_when=it lands partly or leaves a sketch; why_new=port of
  // a_drawing_with_too_many_entities_names_the_sketch_cap (#10874), NuoCAD's cap.
  it("refuses a drawing past the sketch's cap and leaves no sketch (a_drawing_with_too_many_entities_names_the_sketch_cap)", () => {
    const n = MAX_ENTITIES + 1;
    const dxf = dxfOf(Array.from({ length: n }, (_, i) => `0\nLINE\n10\n${i}\n20\n0\n11\n${i + 1}\n21\n1\n`).join(""));
    const ops = new PilotCadOps(kernel, solver);
    const e = JSON.stringify(refused(insertDxf(ops, { text: dxf }), "BadParams"));
    expect(e).toContain(String(MAX_ENTITIES));
    expect(e).toContain("simplify");
    expect(e).toContain("split it across sketches");
    expect(ops.sketches()).toEqual([]);
    expect(ops.getState().activeSketch).toBeNull();
  });

  // Value: protects=a binary DXF's bytes in base64 insert their drawing; fails_when=they are refused or read as text;
  // why_new=port of a_binary_dxf_file_inserts_its_drawing (NuoCAD's core takes no path: base64 in `text`).
  it("inserts a binary DXF given as base64 (a_binary_dxf_file_inserts_its_drawing)", () => {
    const bytes: number[] = [...new TextEncoder().encode("AutoCAD Binary DXF\r\n\x1a\0")];
    const text = (code: number, v: string) => bytes.push(...new Uint8Array(new Int16Array([code]).buffer), ...new TextEncoder().encode(v), 0);
    const double = (code: number, v: number) => bytes.push(...new Uint8Array(new Int16Array([code]).buffer), ...new Uint8Array(new Float64Array([v]).buffer));
    for (const [c, v] of [[0, "SECTION"], [2, "ENTITIES"], [0, "LINE"], [8, "0"]] as const) text(c, v);
    for (const [c, v] of [[10, 0], [20, 0], [11, 10], [21, 0]] as const) double(c, v);
    for (const [c, v] of [[0, "ENDSEC"], [0, "EOF"]] as const) text(c, v);
    const ops = new PilotCadOps(kernel, solver);
    expect(must(insertDxf(ops, { text: btoa(String.fromCharCode(...bytes)) })).curves).toBe(1);
    // The same bytes read as text (not base64) say how to send them.
    expect(refused(insertDxf(ops, { text: String.fromCharCode(...bytes) }), "BadParams").what).toContain("base64");
  });

  // Value: protects=an elliptical arc's size is its own (not its conics' apexes'), and it comes in as one curve that stays
  // near the ellipse; fails_when=the box takes the apex or the arc is lost; why_new=port of
  // an_elliptical_arc_comes_in_as_conics_at_its_own_size (#8155), the conic a cubic in NuoCAD.
  it("measures and inserts an elliptical arc at its own size (an_elliptical_arc_comes_in_as_conics_at_its_own_size)", () => {
    const dxf = dxfOf(`0\nELLIPSE\n10\n0\n20\n0\n11\n10\n21\n0\n40\n0.5\n41\n${-Math.PI / 4}\n42\n${Math.PI / 4}\n`);
    const ops = new PilotCadOps(kernel, solver);
    const b = must(boundsOf(ops, { text: dxf, format: "dxf" })) as { width: number; height: number; sheet?: unknown };
    const half = Math.SQRT1_2;
    expect(Math.abs(b.width - 10 * (1 - half))).toBeLessThan(1e-3);
    expect(Math.abs(b.height - 10 * half)).toBeLessThan(1e-3);
    expect(b.sheet).toBeUndefined();
    const r = must(insertDxf(ops, { text: dxf }));
    expect(r.curves).toBe(1);
    const k = sketchOf(ops, r.sketch!);
    expect(k.curves[0]!.type).toBe("spline");
    // Its ends are on the ellipse exactly, the cubic between them within 3e-4 of its size.
    const c = k.curves[0]!;
    const ends = c.type === "spline" ? [c.points[0]!, c.points.at(-1)!].map((id) => k.points.find((q) => q.id === id)!.pos) : [];
    for (const e of ends) expect(Math.abs((e[0] / 10) ** 2 + (e[1] / 5) ** 2 - 1)).toBeLessThan(1e-9);
  });

  // Value: protects=drawing_bounds counts the drawing's pieces (a block's ellipses, a line welded away, a text) and the
  // insert adds the curves that survive, leaving the text out with a warning; fails_when=the counts drift; why_new=port
  // of dxf_block_ellipse_arcs_text_and_welded_lines_account_for_bounds (texts 0: sketch text is not ported).
  it("counts a block's pieces in its bounds (dxf_block_ellipse_arcs_text_and_welded_lines_account_for_bounds)", () => {
    const dxf =
      "0\nSECTION\n2\nBLOCKS\n0\nBLOCK\n2\nPROFILE\n10\n0\n20\n0\n" +
      `0\nELLIPSE\n10\n0\n20\n0\n11\n10\n21\n0\n40\n0.5\n41\n0\n42\n${Math.PI / 2}\n` +
      `0\nELLIPSE\n10\n30\n20\n0\n11\n10\n21\n0\n40\n0.5\n41\n0\n42\n${2 * Math.PI}\n` +
      "0\nLINE\n10\n50\n20\n0\n11\n50.00001\n21\n0\n0\nTEXT\n10\n60\n20\n0\n40\n2\n1\nNote\n" +
      "0\nENDBLK\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n0\nINSERT\n2\nPROFILE\n10\n7\n20\n9\n0\nENDSEC\n0\nEOF\n";
    const ops = new PilotCadOps(kernel, solver);
    expect((must(boundsOf(ops, { text: dxf, format: "DXF" })) as { edges: number }).edges).toBe(4);
    const r = must(insertDxf(ops, { text: dxf }));
    expect(r.curves).toBe(2);
    expect(r.texts).toBe(0);
    expect(r.warnings.join()).toMatch(/text was left out/);
    const kinds = sketchOf(ops, r.sketch!).curves.map((c) => c.type).sort();
    expect(kinds).toEqual(["ellipse", "spline"]);
  });

  // Value: protects=a DXF has no pixels and no sheet, so `dpi` and `size_from: viewbox` are refused for it, in the insert
  // and in drawing_bounds; fails_when=either is taken; why_new=port of an_svg_is_read_at_the_dpi_it_was_drawn_at's DXF
  // line, and upstream insert's size_from refusal.
  it("names the entity kinds and empty shapes it leaves out, and the unit it assumed (a_flat_dxf_import_names_the_entity_kinds_it_leaves_out, a_dxf_says_which_shapes_have_nothing_to_draw_and_which_unit_it_assumed)", () => {
    const LINE = "0\nLINE\n10\n0\n20\n0\n11\n10\n21\n0\n", circle = (r: string) => `0\nCIRCLE\n10\n0\n20\n0\n40\n${r}\n`;
    const said = (body: string, header = "") => {
      const r = must(insertDxf(new PilotCadOps(kernel, solver), { text: `0\nSECTION\n2\nHEADER\n${header}0\nENDSEC\n${dxfOf(body)}` }));
      expect(r.created!.curves).toHaveLength(1);
      return r.warnings;
    };
    const kinds = (list: string) => `${list} entities are not read (a flat import takes lines, arcs, circles, polylines, ellipses, splines and points in model space)`;
    expect(said(LINE)).toEqual([]);
    expect(said(`0\nHATCH\n${LINE}0\nSOLID\n0\nHATCH\n`)).toEqual([kinds("2 HATCH and 1 SOLID")]);
    expect(said(`0\nHATCH\n${LINE}0\nSOLID\n0\nDIMENSION\n${circle("0")}`, "9\n$INSUNITS\n70\n99\n")).toEqual([
      kinds("1 DIMENSION, 1 HATCH and 1 SOLID"),
      "$INSUNITS 99 is not a unit the DXF reference lists, so lengths are read as 1 mm per unit",
      "1 circle(s) with no length or size to draw were left out",
    ]);
    // A circle beyond what a sketch holds has a size, so it is not counted with the one that has none.
    expect(said(`${LINE}${circle("1e9")}${circle("0")}`)).toEqual([
      "1 circle(s) with no length or size to draw were left out",
      "1 circle(s) the sketch would not take (a size beyond its range) were left out",
    ]);
    expect(refused(insertDxf(new PilotCadOps(kernel, solver), { text: dxfOf("0\nHATCH\n") }), "BadParams").what).toContain("no entities NuoCAD reads");
  });

  it("refuses dpi and a sheet for a DXF (an_svg_is_read_at_the_dpi_it_was_drawn_at)", () => {
    const ops = new PilotCadOps(kernel, solver);
    expect(refused(insertDxf(ops, { text: RECT_DXF, dpi: 72 }), "BadParams").what).toContain("DXF");
    expect(refused(insertDxf(ops, { text: RECT_DXF, size_from: "viewbox" }), "BadParams").what).toContain("DXF");
    expect(refused(boundsOf(ops, { text: RECT_DXF, format: "dxf", dpi: 72 }), "BadParams").what).toContain("DXF");
    must(insertDxf(ops, { text: RECT_DXF, dpi: null, size_from: "geometry" }));
  });

  // Value: protects=the insert is one step a replay builds again from its text, an amend re-reads it, a refused file
  // leaves nothing behind, a DWG says it is one; fails_when=replay or amend differs; why_new=guide §10 (amend and replay).
  it("replays and amends, and a refused file leaves nothing", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    const r = must(insertDxf(ops, { text: RECT_DXF, align: "center", at: [5, 5], fixed: true }));
    expect(r.created_sketch).toBeNull();
    expect(r.fixed).toBe(4);
    const again = PilotCadOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry));
    expect(again.sketches().at(-1)!.points).toEqual(ops.sketches().at(-1)!.points);
    must(ops.amend(r.feature, { at: [20, 20] }, meta(ops, "further")));
    const xs = ops.sketches().at(-1)!.points.map((q) => q.pos[0]);
    expect(Math.min(...xs.filter((x) => x !== 0))).toBeCloseTo(15, 9);
    const revision = ops.getState().revision;
    expect(refused(insertDxf(ops, { text: "AC1018 not a dxf" }), "BadParams").what).toContain("DWG");
    expect(refused(insertDxf(ops, { text: dxfOf("0\nFOO\n") }), "BadParams").what).toContain("no entities");
    expect(ops.getState().revision).toBe(revision);
  });
});

// ---- a flat insert of a drawing that leaves one plane (upstream 4bcd94bf28, crates/io/src/dxf3d.rs spans_z) ----------

describe("a DXF that leaves one plane (upstream 4bcd94bf28)", () => {
  // Upstream's drawing in a_dxf_that_leaves_the_plane_comes_in_as_a_3d_sketch_when_asked: a line rising to z 7, a 3D
  // polyline from z 7 to -3, and a point at z 5.
  const RISING = dxfOf(
    "0\nLINE\n10\n0\n20\n0\n30\n0\n11\n10\n21\n0\n31\n7\n" +
      "0\nPOLYLINE\n70\n8\n0\nVERTEX\n10\n10\n20\n0\n30\n7\n70\n32\n0\nVERTEX\n10\n10\n20\n10\n30\n-3\n70\n32\n0\nSEQEND\n" +
      "0\nPOINT\n10\n5\n20\n5\n30\n5\n",
  );

  // Value: protects=upstream's flat insert of a drawing whose Z spreads says it was flattened (its words, the `three_d`
  // hint left out since NuoCAD refuses `three_d`), and a flat drawing says nothing; fails_when=the warning is lost, names
  // three_d, or fires on a flat drawing; why_new=the 4bcd94bf28 port; seam=sketch.insert_dxf's reply; no_claim=3D
  // sketches (not ported).
  it("warns on a flat insert of a drawing whose Z spreads, without the three_d hint", () => {
    const ops = new PilotCadOps(kernel, solver);
    const r = must(insertDxf(ops, { text: RISING }));
    expect(r.warnings).toContain(DXF_LEAVES_PLANE);
    expect(r.warnings.join(" ")).not.toContain("three_d");
    must(ops.sketch.finish({}, meta(ops, "done")));
    // A flat drawing (upstream a_flat_drawing_does_not_span_z), and one lifted whole to z 5, are on one plane.
    for (const text of [RECT_DXF, dxfOf("0\nLINE\n10\n0\n20\n0\n30\n5\n11\n10\n21\n0\n31\n5\n0\nCIRCLE\n10\n5\n20\n5\n30\n5\n40\n2\n")]) {
      const flat = must(insertDxf(ops, { text }));
      expect(flat.warnings).not.toContain(DXF_LEAVES_PLANE);
      must(ops.sketch.finish({}, meta(ops, "done")));
    }
  });

  // Value: protects=what upstream's 3D reader counts toward the spread: world Z through an entity's extrusion (a circle
  // standing on its side), an LWPOLYLINE's elevation and a bulged side's arc, the file's units, the ENTITIES section only,
  // and the 1e-6 mm tolerance; fails_when=a tilted circle or a lifted polyline reads as flat, a block's contents count,
  // or the units are not applied; why_new=the 4bcd94bf28 port (spans_z, read_dxf_3d, ocs_to_world, arc_extremes).
  it("reads Z as upstream's 3D reader does", () => {
    const body = (s: string, header = "") => `${header}0\nSECTION\n2\nENTITIES\n${s}0\nENDSEC\n0\nEOF\n`;
    const lw = (z: number, bulge = "") => `0\nLWPOLYLINE\n38\n${z}\n70\n1\n10\n0\n20\n0\n${bulge}10\n10\n20\n0\n10\n10\n20\n10\n`;
    const inches = "0\nSECTION\n2\nHEADER\n9\n$INSUNITS\n70\n1\n0\nENDSEC\n";
    const cases: [string, boolean][] = [
      [body("0\nCIRCLE\n10\n0\n20\n0\n30\n0\n40\n5\n"), false],
      // A circle in the plane x = 0 rises and falls by its radius.
      [body("0\nCIRCLE\n10\n0\n20\n0\n30\n0\n40\n5\n210\n1\n220\n0\n230\n0\n"), true],
      // Reversed OCS (0, 0, -1): mirrored in x, still flat.
      [body("0\nARC\n10\n3\n20\n0\n30\n0\n40\n5\n50\n0\n51\n90\n230\n-1\n"), false],
      [body(lw(5)), false],
      [body(lw(5) + "0\nLINE\n10\n0\n20\n0\n11\n1\n21\n0\n"), true],
      // A closed polyline with a bulged side, on its side (extrusion along y): its arc and corners spread in Z.
      [body(lw(0, "42\n1\n") + "210\n0\n220\n1\n230\n0\n"), true],
      // 1e-7 drawing units apart: under the tolerance in millimetres, over it in inches (2.54e-6 mm).
      [body("0\nPOINT\n10\n0\n20\n0\n30\n0\n0\nPOINT\n10\n1\n20\n0\n30\n0.0000001\n"), false],
      [body("0\nPOINT\n10\n0\n20\n0\n30\n0\n0\nPOINT\n10\n1\n20\n0\n30\n0.0000001\n", inches), true],
      // A block's contents are not read; neither is a polygon mesh.
      [`0\nSECTION\n2\nBLOCKS\n0\nBLOCK\n2\nB\n10\n0\n20\n0\n0\nLINE\n10\n0\n20\n0\n30\n9\n11\n1\n21\n0\n31\n0\n0\nENDBLK\n0\nENDSEC\n` + body("0\nINSERT\n2\nB\n10\n0\n20\n0\n0\nLINE\n10\n0\n20\n0\n11\n1\n21\n0\n"), false],
      [body("0\nPOLYLINE\n70\n16\n0\nVERTEX\n10\n0\n20\n0\n30\n0\n0\nVERTEX\n10\n1\n20\n0\n30\n4\n0\nSEQEND\n"), false],
      [body("0\nLINE\n10\n0\n20\n0\n30\ninf\n11\n1\n21\n0\n31\n0\n"), false],
      ["no entities at all", false],
    ];
    for (const [text, leaves] of cases) expect(dxfLeavesPlane(text), text).toBe(leaves);
  });
});
