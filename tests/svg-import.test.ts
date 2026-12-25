// sketch.insert_svg and sketch.drawing_bounds (the SVG half of plan P1, docs/plans/2026-12-13-plan-scans.md), ported from
// solidcraft crates/io/src/svg.rs (at 0d753a903ace19a2d8c0ddee6f98d845df70b223) and crates/engine/src/cmd/sketch_import.rs
// (at 54dafd856a4ca349dfce7ece7446447405a3a761).
// The reader's cases are upstream's svg.rs tests, the commands' are sketch_import.rs's tests (names cited), called
// through PilotCadOps as an agent would; the values are upstream's, with the tolerances named.

import { describe, expect, it } from "vitest";
import { PilotCadOps, type SketchView } from "../src/ops/cadops.js";
import { MAX_ENTITIES } from "../src/sketch/model.js";
import { MAX_GROUP_UNKNOWNS, MAX_SOLVE_UNKNOWNS } from "../src/sketch/planegcs.js";
import { boundsOf, douglasPeucker, simplifyLines, SOLVER_MAX_GROUP_UNKNOWNS, SOLVER_MAX_UNKNOWNS } from "../src/sketch/drawing.js";
import { DrawingError, MAX_DRAWING_CHARS, MAX_USE_CHARS, readSvgDrawing, svgElements, svgNothingToImport, svgSheetAt, type DrawingGeom } from "../src/sketch/svg.js";
import type { Vec2 } from "../src/kernel/types.js";
import { agentCall } from "./agent-call.js";
import { expectClose, kernel, meta, must, refused, solver } from "./support.js";

const PX_MM = 25.4 / 96;
const read = (text: string, dpi?: number) => readSvgDrawing(text, dpi).geometry;
const near = (a: Vec2, b: Vec2, tol = 1e-9) => Math.hypot(a[0] - b[0], a[1] - b[1]) < tol;
/** What a reading refuses with, or null when it reads. */
const refusal = (text: string): string | null => {
  try {
    readSvgDrawing(text);
    return null;
  } catch (e) {
    if (!(e instanceof DrawingError)) throw e;
    return e.message;
  }
};

function open(): PilotCadOps {
  const ops = new PilotCadOps(kernel, solver);
  must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
  return ops;
}
const view = (ops: PilotCadOps): SketchView => ops.sketches().at(-1)!;
const insert = (ops: PilotCadOps, params: Record<string, unknown>) => ops.execute("sketch.insert_svg", params, meta(ops, "insert a drawing"));
const bounds = (ops: PilotCadOps, params: Record<string, unknown>) => agentCall(ops, "sketch.drawing_bounds", params, meta(ops, "how big"));

/** The box round the sketch's curves (upstream `span`): lines and arcs by their ends, circles whole. */
function span(v: SketchView): [number, number, number, number] {
  const at = (id: string) => v.points.find((p) => p.id === id)!.pos;
  const pts: Vec2[] = v.curves.flatMap((c): Vec2[] => {
    if (c.type === "circle") {
      const o = at(c.center);
      return [[o[0] - c.r, o[1] - c.r], [o[0] + c.r, o[1] + c.r]];
    }
    if (c.type === "line" || c.type === "arc") return [at(c.start), at(c.end)];
    if (c.type === "spline") return c.points.map(at);
    return [at(c.center), at(c.major)];
  });
  return [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))];
}

/** A dense polyline path: `n` segments of a circle of radius `r` about the origin over `turn` radians, as upstream's tests
 *  write it ("M r 0 L …"). */
function arcPath(n: number, r: number, turn: number, digits = 6): string {
  let d = `M ${r} 0`;
  for (let k = 1; k <= n; k++) {
    const a = (turn * k) / n;
    d += ` L ${(r * Math.cos(a)).toFixed(digits)} ${(r * Math.sin(a)).toFixed(digits)}`;
  }
  return d;
}

const PLATE = '<svg xmlns="http://www.w3.org/2000/svg" width="20mm" height="10mm" viewBox="0 0 20 10"><rect x="0" y="0" width="20" height="10"/></svg>';
/** A 20 × 10 rectangle drawn at (10, 10) on a 100 × 50 sheet. */
const ON_SHEET = '<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="50mm" viewBox="0 0 100 50"><rect x="10" y="10" width="20" height="10"/></svg>';

describe("the SVG reader (upstream svg.rs)", () => {
  // Value: protects=the sheet the size_from option and drawing_bounds report; fails_when=the viewBox or the width and
  // height map differently from the geometry; why_new=port of the_sheet_follows_the_root_like_the_geometry; seam=none;
  // no_claim=nested svg elements' own sheets.
  it("reads the sheet through the root's transformation", () => {
    const both = svgSheetAt('<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="50mm" viewBox="0 0 200 100"/>')!;
    expectClose([...both[0], ...both[1]], [0, -50, 100, 0], 1e-9);
    const vb = svgSheetAt('<svg xmlns="http://www.w3.org/2000/svg" viewBox="10 20 200 100"/>')!;
    expectClose([...vb[0], ...vb[1]], [0, -100 * PX_MM, 200 * PX_MM, 0], 1e-9);
    const wh = svgSheetAt('<svg xmlns="http://www.w3.org/2000/svg" width="30mm" height="20mm"/>')!;
    expectClose([...wh[0], ...wh[1]], [0, -20, 30, 0], 1e-9);
    expect(svgSheetAt('<svg xmlns="http://www.w3.org/2000/svg"><rect width="3" height="4"/></svg>')).toBeNull();
    expect(svgSheetAt('<svg viewBox="0 0 0 10"/>')).toBeNull();
  });

  // Value: protects=a file nobody wrote for NuoCAD never throws past DrawingError (hostile_svg_never_panics);
  // fails_when=the tokenizer or the reader indexes past the text, recurses without end, or lets a NaN through;
  // why_new=port; seam=none; no_claim=what each case reads.
  it("never throws anything but a DrawingError on a hostile file", () => {
    const good = `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="50mm" viewBox="0 0 100 50">
            <g transform="translate(10 5)"><rect x="1" y="2" width="3" height="4"/><path d="M0 0 L5 5 Z"/></g>
        </svg>`;
    const cases = [
      "", "<svg", "<svg><", "<svg><path d=", "<svg><path d='M 1 1 L'/></svg>", "<svg><path d='M nan nan L inf inf'/></svg>",
      "<svg><path d='M 1e400 1e400 L 1 1'/></svg>", "<svg><rect width='-1' height='-1'/></svg>", "<svg><use href='#a'/><g id='a'><use href='#a'/></g></svg>",
      `<svg>${"<g>".repeat(300)}${"</g>".repeat(300)}</svg>`, `<svg>${"<g>".repeat(300)}</svg>`, "<svg><![CDATA[<g>]]></svg>",
      "<?xml version='1.0'?><!DOCTYPE svg [<!ENTITY x SYSTEM 'file:///etc/passwd'>]><svg>&x;</svg>", `<svg><path d='${"L 1 1 ".repeat(20_000)}'/></svg>`,
      "<svg></g>", "<svg><g></svg>", "<svg>a & b</svg>", "<svg><!-- open", "<svg><?pi", "<!DOCTYPE", "<!x>", "<svg a='1>",
    ];
    for (let cut = 0; cut < good.length; cut += 13) cases.push(good.slice(0, cut));
    for (const [from, to] of [["10mm", "-10mm"], ["0 0 100 50", "0 0 0 0"], ["<g ", "<x "], ["rect", "rectx"]] as const) cases.push(good.split(from).join(to));
    for (const c of cases) {
      expect(() => refusal(c), c.slice(0, 200)).not.toThrow();
      expect(() => svgNothingToImport(c)).not.toThrow();
      expect(() => svgSheetAt(c)).not.toThrow();
    }
    // As quick-xml has it: a tag, comment or reference left open, or an end tag that matches no open one, is refused.
    expect(refusal("<svg><path d='M0 0 L1 1'")).toBe("SVG: syntax error: tag not closed: `>` not found before end of input");
    expect(refusal("<svg><g></svg>")).toBe("SVG: ill-formed document: expected `</g>`, but `</svg>` was found");
    expect(refusal("<svg></g>")).toBe("SVG: ill-formed document: expected `</svg>`, but `</g>` was found");
    expect(refusal("<svg/></g>")).toBe("SVG: ill-formed document: close tag `</g>` does not match any open tag");
    expect(refusal("<svg>a & b</svg>")).toContain("reference not closed");
    // An element left open at the end reads, as upstream's reader stops at the end without a complaint.
    expect(read('<svg><line x1="0" y1="0" x2="96" y2="0"/>')).toHaveLength(1);
  });

  // Value: protects=each shape, the units and the y flip (shapes_paths_and_units); fails_when=a path command, the
  // viewBox scale or the pixel size changes; why_new=port; seam=none; no_claim=text.
  it("reads shapes, paths and units", () => {
    const g = read(`<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="50mm" viewBox="0 0 100 50">
            <rect x="10" y="10" width="20" height="10"/>
            <circle cx="50" cy="25" r="5"/>
            <g transform="translate(70 0)"><path d="M0 0 C 10 0 10 10 20 10 Q 25 20 30 10 A 5 5 0 0 1 40 10 Z"/></g>
            <ellipse cx="80" cy="40" rx="6" ry="3"/>
        </svg>`);
    // rect 4 lines, circle, cubic, quad, arc, closing line, ellipse
    expect(g).toHaveLength(10);
    expect(g.some((x) => x.kind === "circle" && near(x.c, [50, -25]) && Math.abs(x.r - 5) < 1e-9)).toBe(true);
    expect(g.some((x) => x.kind === "spline" && x.control)).toBe(true);
    expect(g.some((x) => x.kind === "conic")).toBe(true);
    expect(g.some((x) => x.kind === "arc")).toBe(true);
    expect(g.some((x) => x.kind === "ellipse" && Math.abs(x.minor - 3) < 1e-3)).toBe(true);
    expect(refusal("<svg><path d='M 1e400 0 L nan 3'/></svg>")).toBeNull();
    const px = read('<svg><line x1="0" y1="0" x2="96" y2="0"/></svg>');
    expect(px[0]!.kind === "line" && Math.abs(Math.hypot(px[0]!.a[0] - px[0]!.b[0], px[0]!.a[1] - px[0]!.b[1]) - 25.4) < 1e-9).toBe(true);
  });

  // Value: protects=a cubic within the zone tolerance (1e-5 mm) of its chord, measured after the transform, is that line
  // (a_cubic_within_the_zone_tolerance_of_its_chord_is_a_line); fails_when=the bound is measured before the transform,
  // against the chord's line rather than its segment, or with another tolerance; why_new=port; seam=none;
  // no_claim=upstream's split of a cubic its curve check refuses (not ported: kept whole, without a warning).
  it("reads a cubic within the zone tolerance of its chord as a line", () => {
    const doc = (d: string, transform = "") => read(`<svg width="10mm" height="10mm" viewBox="0 0 10 10"><path transform="${transform}" d="${d}"/></svg>`);
    const spline = (g: readonly DrawingGeom[]) => g.length === 1 && g[0]!.kind === "spline" && g[0]!.pts.length === 4 && g[0]!.degree === 3;
    expect(doc("M1 1 C1 1 1 1 1 1")).toEqual([]);
    expect(doc("M0 0 C1 0.000005 2 0.000005 3 0").map((x) => x.kind)).toEqual(["line"]);
    expect(spline(doc("M0 0 C1 0.000005 2 0.000005 3 0", "scale(10)"))).toBe(true);
    expect(spline(doc("M0 0 C1 0.0005 2 0.0005 3 0"))).toBe(true);
    expect(spline(doc("M0 0 C10 10 -10 10 0 0"))).toBe(true);
    // Collinear but overshooting its ends: off its chord segment, so a curve (upstream adds a warning; NuoCAD keeps it).
    expect(read('<svg width="10mm" height="10mm" viewBox="0 0 10 10"><path d="M0 0 L0 5 M0 0 C-10 0 20 0 1 0 M0 3 C-10 3 20 3 1 3"/></svg>').map((x) => x.kind)).toEqual(["line", "spline", "spline"]);
  });

  // Value: protects=the reasons a file with nothing to import gives (#9641); fails_when=a picture, a use of another
  // file or a web page reads as "no shapes"; why_new=port of a_drawing_with_nothing_to_import_says_why; seam=none;
  // no_claim=decode_svg (byte-order marks, UTF-16 and gzip are the app's: it reads the file).
  it("says why a drawing has nothing to import", () => {
    const picture = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="64" height="64">
            <defs><pattern id="p"><use xlink:href="#i"/></pattern><image id="i" width="64" height="64" xlink:href="data:image/png;base64,iVBORw0KGgo="/></defs>
            <rect width="0" height="0" fill="url(#p)"/></svg>`;
    expect(read(picture)).toEqual([]);
    expect(svgNothingToImport(picture)).toMatch(/embedded picture.*Canvas/);
    expect(svgNothingToImport('<svg xmlns="http://www.w3.org/2000/svg"><use href="shapes.svg#logo"/></svg>')).toContain("another file");
    expect(svgNothingToImport("<html><body>Not found</body></html>")).toContain("not an SVG drawing");
    expect(svgNothingToImport("<svg><g/></svg>")).toContain("no shapes");
    expect(svgNothingToImport("<html><body>")).toContain("not an SVG drawing");
    expect(svgNothingToImport("<x></y>")).toContain("not a readable SVG drawing");
  });

  // Value: protects=shapes only defined or hidden stay out (#11039); fails_when=defs, clipPath, mask, symbol, marker or
  // pattern contents, or display:none, are drawn; why_new=port of shapes_a_file_only_defines_or_hides_are_not_imported;
  // seam=none; no_claim=CSS from a stylesheet.
  it("leaves out shapes a file only defines or hides", () => {
    const doc = (body: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="40mm" height="40mm" viewBox="0 0 40 40"><rect x="5" y="5" width="30" height="30"/>${body}</svg>`;
    for (const body of [
      "",
      '<defs><clipPath id="c"><circle cx="20" cy="20" r="10"/></clipPath></defs>',
      '<defs><mask id="m"><circle cx="20" cy="20" r="10"/></mask></defs>',
      '<defs><symbol id="s"><circle cx="20" cy="20" r="10"/></symbol></defs>',
      '<defs><circle id="d" cx="20" cy="20" r="10"/><text x="1" y="1">A</text></defs>',
      '<clipPath id="c"><g><circle cx="20" cy="20" r="10"/></g></clipPath>',
      '<marker id="k"><path d="M0 0 L5 5"/></marker><pattern id="p"><line x1="0" y1="0" x2="5" y2="5"/></pattern>',
      '<circle cx="20" cy="20" r="10" style="display:none"/>',
      '<circle cx="20" cy="20" r="10" style="fill: red; display : none !important"/>',
      '<g display="none"><circle cx="20" cy="20" r="10"/><g><line x1="0" y1="0" x2="5" y2="5"/></g></g>',
      '<g transform="scale(1e308)" display="none"><circle r="5"/></g>',
    ]) {
      expect(read(doc(body)), body).toHaveLength(4);
    }
    expect(read(doc('<defs><circle r="1"/></defs><g style="display:inline"><circle cx="20" cy="20" r="10"/></g>'))).toHaveLength(5);
  });

  // Upstream hidden_visibility_is_not_imported_and_a_descendant_can_show_again (#34141): visibility hides an element's
  // own drawing but not its contents (SVG 1.1, 11.5), and a reference hands its value on to what it points at.
  it("leaves out what visibility hides, and reads a descendant that shows again", () => {
    const doc = (body: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="40mm" height="40mm" viewBox="0 0 40 40"><rect x="5" y="5" width="30" height="30"/><defs><circle id="d" cx="20" cy="20" r="3"/></defs>${body}</svg>`;
    for (const body of [
      '<circle cx="20" cy="20" r="10" visibility="hidden"/>',
      '<circle cx="20" cy="20" r="10" style="fill: red; visibility : collapse"/>',
      '<g visibility="hidden"><circle cx="20" cy="20" r="10" visibility="visible" style="visibility:inherit"/></g>',
      '<circle cx="20" cy="20" r="10" style="visibility:visible;visibility:hidden;visibility:nonsense"/>',
      '<g visibility="hidden"><circle cx="20" cy="20" r="10"/><g><line x1="0" y1="0" x2="5" y2="5"/></g></g>',
      '<circle cx="20" cy="20" r="10" visibility="visible" style="visibility:hidden"/>',
      '<use href="#d" visibility="hidden"/>',
      '<text x="1" y="1" visibility="hidden">A</text>',
    ]) expect(read(doc(body)), body).toHaveLength(4);
    for (const body of [
      '<g visibility="hidden"><circle cx="20" cy="20" r="10" visibility="visible"/></g>',
      '<circle cx="20" cy="20" r="10" visibility="inherit"/>',
      '<circle cx="20" cy="20" r="10" style="visibility:hidden;visibility:inherit"/>',
      '<circle cx="20" cy="20" r="10" style="visibility:visible!important;visibility:hidden"/>',
      '<g visibility="hidden"><circle cx="20" cy="20" r="10" style="visibility:hidden;visibility:visible !important"/></g>',
      '<g visibility="hidden"><use href="#d" visibility="visible"/></g>',
      '<g style="visibility:hidden"><g><circle cx="20" cy="20" r="10" style="visibility:visible"/></g></g>',
    ]) expect(read(doc(body)), body).toHaveLength(5);
  });

  // Value: protects=a shape drawn through a reference is read where the reference stands (#15538), and only then;
  // fails_when=use is ignored, placed wrong, read twice round a loop, or lets an infinite shape through; why_new=port of
  // a_shape_the_file_draws_through_a_reference_is_imported; seam=none; no_claim=preserveAspectRatio.
  it("reads a shape the file draws through a reference where the reference stands", () => {
    const doc = (body: string) => `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="100mm" height="100mm" viewBox="0 0 100 100">${body}</svg>`;
    const defs = '<defs><path id="drawn" d="M0 0 L10 10"/><circle id="only_defined" cx="50" cy="50" r="5"/></defs>';
    const line = (g: readonly DrawingGeom[], a: Vec2, b: Vec2) => g.length === 1 && g[0]!.kind === "line" && near(g[0]!.a, a) && near(g[0]!.b, b);
    expect(line(read(doc(`${defs}<g><use xlink:href="#drawn" x="20" y="30"/></g>`)), [20, -30], [30, -40])).toBe(true);
    expect(read(doc(`${defs}<use href="#drawn"/>`))).toHaveLength(1);
    expect(line(read(doc(`${defs}<g transform="translate(10 20)"><use xlink:href="#drawn"/></g>`)), [10, -20], [20, -30])).toBe(true);
    expect(read(doc('<defs><g id="group"><rect x="1" y="2" width="3" height="4"/></g></defs><use xlink:href="#group"/>'))).toHaveLength(4);
    expect(read(doc(defs))).toEqual([]);
    expect(read(doc('<use xlink:href="#nowhere"/>'))).toEqual([]);
    expect(read(doc('<defs><path id="hidden" display="none" d="M0 0 L10 10"/></defs><use xlink:href="#hidden"/>'))).toEqual([]);
    expect(read(doc('<defs><g id="loop"><use xlink:href="#loop"/><path d="M0 0 L1 1"/></g></defs><use xlink:href="#loop"/>'))).toHaveLength(1);
    expect(refusal(doc('<defs><path id="big" transform="scale(1e308)" d="M0 0 L10 10"/></defs><use xlink:href="#big"/>'))).toContain("out of range");
  });

  // Value: protects=the reference and nesting limits refuse rather than read half a drawing (#15538); fails_when=a
  // chain one deeper than MAX_USE_DEPTH reads, or the index nests without end; why_new=port of
  // a_reference_that_nests_too_deeply_is_refused and a_file_nested_too_deeply_is_refused; seam=none; no_claim=the work cap.
  it("refuses a reference chain or a file that nests too deeply", () => {
    const chain = (n: number) => {
      let defs = "";
      for (let i = 1; i < n; i++) defs += `<g id="d${i}"><use href="#d${i + 1}"/></g>`;
      defs += `<g id="d${n}"><path d="M0 0 L1 1"/></g>`;
      return `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="100mm" viewBox="0 0 100 100"><defs>${defs}</defs><use href="#d1"/></svg>`;
    };
    expect(read(chain(16))).toHaveLength(1);
    expect(refusal(chain(17))).toContain("too complex");
    expect(refusal(`<svg xmlns="http://www.w3.org/2000/svg"><use href="#nowhere"/>${"<g>".repeat(266)}</svg>`)).toContain("to index its references");
  });

  // Value: protects=a referenced symbol is drawn even when it hides itself, in the box the reference gives it, and a box
  // of no size draws nothing (#15538); fails_when=the symbol's display:none or its viewBox fit is read wrong;
  // why_new=port of a_referenced_symbol_is_drawn_even_when_it_hides_itself,
  // a_reference_without_a_size_is_drawn_in_the_containing_viewport and a_reference_in_a_box_of_no_size_draws_nothing;
  // seam=none; no_claim=preserveAspectRatio other than its default.
  it("draws a referenced symbol in the box the reference gives it", () => {
    const doc = (body: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="100mm" viewBox="0 0 100 100">${body}</svg>`;
    const hiddenSymbol = '<defs><symbol id="s" display="none"><path d="M0 0 L10 10"/></symbol></defs>';
    const g = read(doc(`${hiddenSymbol}<use href="#s"/>`));
    expect(g.length === 1 && g[0]!.kind === "line" && near(g[0]!.a, [0, 0]) && near(g[0]!.b, [10, -10])).toBe(true);
    expect(read(doc(`${hiddenSymbol}<use href="#s" display="none"/>`))).toEqual([]);
    expect(read(doc('<defs><symbol id="s"><path d="M0 0 L10 10" display="none"/><path d="M0 0 L5 5"/></symbol></defs><use href="#s"/>'))).toHaveLength(1);
    const symbol = '<defs><symbol id="s" viewBox="0 0 10 10"><path d="M0 0 L10 0"/></symbol></defs>';
    const length = (body: string) => {
      const l = read(doc(body))[0]!;
      return l.kind === "line" ? Math.hypot(l.b[0] - l.a[0], l.b[1] - l.a[1]) : NaN;
    };
    expectClose(length(`${symbol}<use href="#s"/>`), 100, 1e-9);
    expectClose(length(`${symbol}<use href="#s" width="50%"/>`), 50, 1e-9);
    expectClose(length(`${symbol}<use href="#s" width="20" height="20"/>`), 20, 1e-9);
    expect(read(doc('<defs><symbol id="s" viewBox="0 0 10 10"><path d="M0 0 L10 10"/></symbol></defs><use href="#s" width="0" height="10"/>'))).toEqual([]);
    expect(read(doc('<defs><symbol id="t" viewBox="0 0 0 10"><path d="M0 0 L10 10"/></symbol></defs><use href="#t"/>'))).toEqual([]);
  });

  // Value: protects=a transform past the range of a double is refused, never an infinite curve (solidcraft#5020);
  // fails_when=a scale(1e308) group reaches a shape or a text; why_new=port of geometry_scaled_to_infinity_is_refused;
  // seam=none; no_claim=the modelling range (the insert's own check).
  it("refuses geometry scaled to infinity", () => {
    const doc = (body: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="100mm" height="100mm">${body}</svg>`;
    for (const body of [
      '<g transform="scale(1e308)"><circle r="5"/></g>',
      '<g transform="scale(1e308)"><g transform="scale(1e308)"></g></g>',
      '<g transform="scale(1e308)"><rect width="5" height="5"/></g>',
      '<g transform="scale(1e308)"><path d="M0 0 C 1 1 2 2 5 5"/></g>',
      '<g transform="matrix(1e308 0 0 1e308 1e308 1e308)"><line x1="1" y1="1" x2="5" y2="5"/></g>',
      '<g transform="scale(1e308)"><text x="0" y="0" font-size="16">A</text></g>',
    ]) {
      expect(refusal(doc(body)), body).toContain("out of range");
    }
    const c = read(doc('<g transform="scale(1e6)"><circle r="5"/></g>'))[0]!;
    expect(c.kind === "circle" && Math.abs(c.r - 5e6) < 1e-3).toBe(true);
  });

  // Value: protects=the insert dialog (P1's UI half) can classify the drawing by element and cut elements out by span;
  // fails_when=a piece loses the element that drew it or the reference it came through, or a span misses its end tag;
  // why_new=NuoCAD's own (upstream's reader returns geometry only); seam=none; no_claim=the dialog itself.
  it("names the element each piece came from, and each element's span", () => {
    const text = '<svg viewBox="0 0 10 10"><g id="walls" stroke="red"><line x1="0" y1="0" x2="5" y2="0"/></g><defs><rect id="r" width="1" height="1"/></defs><use href="#r" x="2"/></svg>';
    const { geometry, elements } = readSvgDrawing(text);
    const line = geometry[0]!;
    expect(elements[line.source]!.name).toBe("line");
    expect(elements[elements[line.source]!.parent]!.attrs).toMatchObject({ id: "walls", stroke: "red" });
    expect(geometry.slice(1).every((g) => elements[g.source]!.name === "rect" && elements[g.via!]!.name === "use")).toBe(true);
    const g = elements.find((e) => e.name === "g")!;
    expect(text.slice(g.start, g.end)).toBe('<g id="walls" stroke="red"><line x1="0" y1="0" x2="5" y2="0"/></g>');
    // Cut out by its span, the rest still reads.
    expect(read(text.slice(0, g.start) + text.slice(g.end))).toHaveLength(4);
    expect(svgElements("<svg><g>").error).toBeUndefined();
    expect(svgElements("<svg><g").error).toContain("tag not closed");
  });

  // Value: protects=a full ellipse under a skew gets its exact axes; fails_when=the singular values or the major end are
  // computed wrong; why_new=NuoCAD's own (upstream samples 720 points); seam=none; no_claim=elliptic arcs (cubics).
  it("gives a skewed full ellipse its exact axes", () => {
    const e = read('<svg viewBox="0 0 100 100" width="100mm" height="100mm"><ellipse transform="skewX(30)" cx="0" cy="0" rx="10" ry="5"/></svg>')[0]!;
    if (e.kind !== "ellipse") throw new Error(e.kind);
    // Every point of the drawn ellipse lies on the one the axes describe.
    const a = Math.hypot(e.major[0] - e.c[0], e.major[1] - e.c[1]), u: Vec2 = [(e.major[0] - e.c[0]) / a, (e.major[1] - e.c[1]) / a];
    const k = Math.tan(Math.PI / 6);
    for (let i = 0; i < 16; i++) {
      const s = (i / 16) * 2 * Math.PI, x = 10 * Math.cos(s) + k * 5 * Math.sin(s), y = -5 * Math.sin(s);
      const along = x * u[0] + y * u[1], across = -x * u[1] + y * u[0];
      expectClose((along / a) ** 2 + (across / e.minor) ** 2, 1, 1e-9);
    }
  });

  // Value: protects=the root fits its viewBox to its width and height as preserveAspectRatio says, and the sheet goes
  // with it (upstream bf9ac422eb); fails_when=the default stretches the drawing out of shape, or slice or an alignment
  // is read wrong; why_new=port of the_root_fits_its_viewbox_as_preserve_aspect_ratio_says; seam=none;
  // no_claim=a root without both width and height (no fit).
  it("fits the root's viewBox to its width and height as preserveAspectRatio says", () => {
    // A 10 by 10 viewBox on a root 20 mm wide and 10 mm high; the line runs from (0, 0) to (10, 10).
    const line = (ratio: string): [Vec2, Vec2] => {
      const g = read(`<svg width="20mm" height="10mm" viewBox="0 0 10 10"${ratio}><line x1="0" y1="0" x2="10" y2="10"/></svg>`);
      if (g.length !== 1 || g[0]!.kind !== "line") throw new Error(`${ratio}: expected one line, got ${JSON.stringify(g)}`);
      return [g[0]!.a, g[0]!.b];
    };
    // The default: one millimetre to the unit, centred along x.
    let [a, b] = line("");
    expect(near(a, [5, 0]) && near(b, [15, -10]), "default").toBe(true);
    [a, b] = line(' preserveAspectRatio="xMinYMin"');
    expect(near(a, [0, 0]) && near(b, [10, -10]), "xMinYMin").toBe(true);
    // slice: two to the unit, the 20 high drawing cut to the box in the middle.
    [a, b] = line(' preserveAspectRatio="xMidYMid slice"');
    expect(near(a, [0, 5]) && near(b, [20, -15]), "slice").toBe(true);
    // none: two to the unit along x, one along y.
    [a, b] = line(' preserveAspectRatio="none"');
    expect(near(a, [0, 0]) && near(b, [20, -10]), "none").toBe(true);
    // The sheet is the viewBox where the drawing puts it.
    const sheet = svgSheetAt('<svg width="20mm" height="10mm" viewBox="0 0 10 10"/>')!;
    expectClose([...sheet[0], ...sheet[1]], [5, -10, 15, 0], 1e-9);
  });

  // Upstream a_root_with_a_width_or_a_height_alone_takes_the_other_from_its_viewbox (#35883): as an `auto` size does.
  it("takes the size a root leaves out from the shape of its viewBox", () => {
    const line = '<line x1="0" y1="0" x2="200" y2="100"/>';
    const ends = (svg: string): [Vec2, Vec2] => {
      const g = read(svg);
      if (g.length !== 1 || g[0]!.kind !== "line") throw new Error(`expected one line, got ${JSON.stringify(g)}`);
      return [g[0]!.a, g[0]!.b];
    };
    for (const size of ['width="100mm"', 'height="50mm"', 'width="3.937007874015748in"', 'width="377.9527559055118"']) {
      const svg = `<svg ${size} viewBox="0 0 200 100">${line}</svg>`;
      const [a, b] = ends(svg), sheet = svgSheetAt(svg)!;
      expect(near(a, [0, 0]) && near(b, [100, -50]), size).toBe(true);
      expectClose([...sheet[0], ...sheet[1]], [0, -50, 100, 0], 1e-9);
    }
    // With a size in percent, or none, there is no length to follow: a pixel to the unit.
    for (const size of ['width="100%"', ""]) expect(near(ends(`<svg ${size} viewBox="0 0 200 100">${line}</svg>`)[1], [200 * PX_MM, -100 * PX_MM]), size).toBe(true);
    // A size so large that the product of length and side overflows before the division: the ratio is 1.
    for (const size of ['width="100mm"', 'height="100mm"']) {
      expect(near(ends(`<svg ${size} viewBox="0 0 1e308 1e308"><line x1="0" y1="0" x2="1e308" y2="1e308"/></svg>`)[1], [100, -100]), size).toBe(true);
    }
    const [a, b] = ends(`<svg width="100mm" height="100mm" viewBox="0 0 200 100">${line}</svg>`);
    expect(near(a, [0, -25]) && near(b, [100, -75]), "both given").toBe(true);
    // Through the command: 80 mm wide as the file says.
    const ops = open();
    must(insert(ops, { text: '<svg xmlns="http://www.w3.org/2000/svg" width="80mm" viewBox="0 0 40 20"><rect width="40" height="20"/></svg>' }));
    expectClose(span(view(ops)), [0, -40, 80, 0], 1e-9);
  });

  // Value: protects=a rect's rx and ry round its corners, each standing in for the other and clamped to half its side,
  // in any unit or percentage (upstream c72184b940, a0c01363c2); fails_when=a rounded rect comes in square, a corner
  // starts or ends off its sides, or a radius ignores its unit; why_new=port of
  // a_rect_with_corner_radii_has_rounded_corners; seam=none; no_claim=upstream's split of a refused cubic.
  it("rounds a rect's corners by its rx and ry", () => {
    const doc = (rect: string) => read(`<svg width="100mm" height="50mm" viewBox="0 0 100 50">${rect}</svg>`);
    // The four sides in turn, each followed by the corner it ends at; y is flipped.
    const sides: [Vec2, Vec2][] = [[[15, -10], [45, -10]], [[50, -15], [50, -25]], [[45, -30], [15, -30]], [[10, -25], [10, -15]]];
    const centres: Vec2[] = [[45, -15], [45, -25], [15, -25], [15, -15]];
    const isLine = (g: DrawingGeom | undefined, from: Vec2, to: Vec2) => g?.kind === "line" && near(g.a, from) && near(g.b, to);
    for (const radii of ['rx="5"', 'ry="5"', 'rx="5" ry="5"']) {
      const g = doc(`<rect x="10" y="10" width="40" height="20" ${radii}/>`);
      expect(g, radii).toHaveLength(8);
      for (let i = 0; i < 4; i++) {
        const [from, to] = sides[i]!;
        expect(isLine(g[2 * i], from, to), `${radii}: side ${i}`).toBe(true);
        // An arc runs anticlockwise from `a` to `b`: here from the next side back to this one.
        const c = g[2 * i + 1]!, next = sides[(i + 1) % 4]![0];
        expect(c.kind === "arc" && near(c.c, centres[i]!) && near(c.a, next) && near(c.b, to), `${radii}: corner ${i}`).toBe(true);
      }
    }
    // A radius is a length like the others: it may carry a unit, and in percent rx is of the viewport's width and ry of
    // its height. Each of these is the same rectangle.
    const bare = (body: string) => read(`<svg xmlns="http://www.w3.org/2000/svg">${body}</svg>`);
    for (const g of [
      bare('<rect x="10mm" y="10mm" width="40mm" height="20mm" rx="5mm"/>'),
      bare('<rect x="1cm" y="1cm" width="4cm" height="2cm" rx="0.5cm" ry="5mm"/>'),
      doc('<rect x="10" y="10" width="40" height="20" rx="5%" ry="10%"/>'),
    ]) {
      expect(g).toHaveLength(8);
      for (let i = 0; i < 4; i++) {
        const [from, to] = sides[i]!;
        expect(isLine(g[2 * i], from, to), `side ${i}`).toBe(true);
        const c = g[2 * i + 1]!;
        expect(c.kind === "arc" && near(c.c, centres[i]!), `corner ${i}`).toBe(true);
      }
    }
    // Radii of half the sides leave no straight side: a square becomes a circle in four arcs.
    let g = doc('<rect x="10" y="10" width="20" height="20" rx="10"/>');
    expect(g).toHaveLength(4);
    expect(g.every((x) => x.kind === "arc" && near(x.c, [20, -20]) && Math.abs(Math.hypot(x.a[0] - x.c[0], x.a[1] - x.c[1]) - 10) < 1e-9)).toBe(true);
    // A radius of more than half its side is half its side: rx of 30 on a width of 40 is 20, so the top and bottom have
    // no straight part and the outline starts at the top's middle.
    g = doc('<rect x="10" y="10" width="40" height="20" rx="30" ry="4"/>');
    const lines = g.filter((x) => x.kind === "line");
    expect(lines.length === 2 && isLine(lines[0], [50, -14], [50, -26]) && isLine(lines[1], [10, -26], [10, -14])).toBe(true);
    const first = g[0]!, last = g.at(-1)!;
    expect(first.kind === "spline" && first.control && first.degree === 3 && near(first.pts[0]!, [30, -10])).toBe(true);
    expect(last.kind === "spline" && last.control && last.degree === 3 && near(last.pts.at(-1)!, [30, -10])).toBe(true);
    // No radius, a radius of nothing along one side, and a negative one (an error in SVG) leave the corners square.
    const square: [Vec2, Vec2][] = [[[10, -10], [50, -10]], [[50, -10], [50, -30]], [[50, -30], [10, -30]], [[10, -30], [10, -10]]];
    for (const radii of ["", 'rx="0" ry="5"', 'rx="5" ry="0"', 'rx="-5"']) {
      g = doc(`<rect x="10" y="10" width="40" height="20" ${radii}/>`);
      expect(g.length === 4 && square.every(([a, b], i) => isLine(g[i], a, b)), radii).toBe(true);
    }
  });

  // Value: protects=a shape's lengths with a unit are that many pixels and a percentage is of the viewport it stands in
  // (x and width of its width, y and height of its height, r of its normalised diagonal), in a nested svg or a
  // referenced symbol too (upstream 166063296f, 7538f56166, 59e1a05896, b28b7d5147); fails_when=a unit is read as user
  // units, a percentage against the wrong viewport, or a nested svg does not give its viewport back; why_new=port of
  // a_shape_keeps_the_units_its_lengths_are_given_in; seam=none; no_claim=units that depend on a font (em, ex).
  it("keeps the units a shape's lengths are given in", () => {
    const bare = (body: string) => read(`<svg xmlns="http://www.w3.org/2000/svg">${body}</svg>`);
    const one = (g: readonly DrawingGeom[]) => {
      if (g.length !== 1) throw new Error(JSON.stringify(g));
      return g[0]!;
    };
    let c = one(bare('<circle cx="50mm" cy="30mm" r="20mm"/>'));
    expect(c.kind === "circle" && near(c.c, [50, -30]) && Math.abs(c.r - 20) < 1e-9).toBe(true);
    let l = one(bare('<line x1="1cm" y1="0" x2="1in" y2="72pt"/>'));
    expect(l.kind === "line" && near(l.a, [10, 0]) && near(l.b, [25.4, -25.4])).toBe(true);
    // 2pc is a third of an inch; 96px is an inch.
    let g = bare('<rect x="1cm" y="2pc" width="100mm" height="96px"/>');
    const top = -25.4 / 3;
    expect(g).toHaveLength(4);
    expect(g[0]!.kind === "line" && near(g[0]!.a, [10, top]) && near(g[0]!.b, [110, top]) && g[1]!.kind === "line" && near(g[1]!.b, [110, top - 25.4])).toBe(true);
    const e = one(bare('<ellipse cx="1in" cy="0" rx="20mm" ry="10mm"/>'));
    expect(e.kind === "ellipse" && near(e.c, [25.4, 0]) && Math.abs(Math.hypot(e.major[0] - e.c[0], e.major[1] - e.c[1]) - 20) < 1e-3 && Math.abs(e.minor - 10) < 1e-3).toBe(true);
    const t = one(bare('<text x="10mm" y="20mm" font-size="10mm">A</text>'));
    expect(t.kind === "text" && near(t.at, [10, -20]) && Math.abs(t.height - 7) < 1e-9).toBe(true);
    const symbol = '<defs><symbol id="s" viewBox="0 0 10 10"><path d="M0 0 L10 0"/></symbol></defs>';
    l = one(bare(`${symbol}<use href="#s" x="10mm" y="1cm" width="50mm" height="50mm"/>`));
    expect(l.kind === "line" && near(l.a, [10, -10]) && near(l.b, [60, -10])).toBe(true);
    // A plain number and a number of pixels are what they were: 96 to the inch.
    for (const x2 of ["96", "96px", " 96 ", "9.6e1"]) {
      l = one(bare(`<line x1="0" y1="0" x2="${x2}" y2="0"/>`));
      expect(l.kind === "line" && near(l.a, [0, 0], 1e-12) && near(l.b, [96 * PX_MM, 0], 1e-12), x2).toBe(true);
    }
    // A unit is a number of pixels, so a viewBox scales it like any other length: here a user unit is 2 mm, and an
    // inch is 96 of them.
    c = one(read('<svg width="100mm" height="100mm" viewBox="0 0 50 50"><circle cx="25" cy="25" r="1in"/></svg>'));
    expect(c.kind === "circle" && near(c.c, [50, -50]) && Math.abs(c.r - 192) < 1e-9).toBe(true);
    // A file read at another resolution keeps the lengths that carry their own unit.
    g = read('<svg><line x1="0" y1="0" x2="1in" y2="0"/><line x1="0" y1="0" x2="0" y2="72"/></svg>', 72);
    expect(g.length === 2 && g[0]!.kind === "line" && near(g[0]!.b, [25.4, 0]) && g[1]!.kind === "line" && near(g[1]!.b, [0, -25.4])).toBe(true);
    // A percentage is of the viewport: of its width along x, of its height along y.
    const sized = (body: string) => read(`<svg width="200mm" height="100mm" viewBox="0 0 200 100">${body}</svg>`);
    g = sized('<rect x="25%" y="50%" width="50%" height="50%"/>');
    expect(g[0]!.kind === "line" && near(g[0]!.a, [50, -50]) && near(g[0]!.b, [150, -50]) && g[1]!.kind === "line" && near(g[1]!.b, [150, -100])).toBe(true);
    l = one(sized('<line x1="0%" y1="100%" x2="100%" y2="0%"/>'));
    expect(l.kind === "line" && near(l.a, [0, -100]) && near(l.b, [200, 0])).toBe(true);
    // A radius in percent is of the viewport's diagonal over the square root of two (upstream 7538f56166).
    c = one(read('<svg width="300mm" height="400mm" viewBox="0 0 300 400"><circle cx="50%" cy="50%" r="50%"/></svg>'));
    expect(c.kind === "circle" && near(c.c, [150, -200]) && Math.abs(c.r - 250 / Math.SQRT2) < 1e-9).toBe(true);
    // A nested svg is the viewport of what it holds; after it, the outer one counts again.
    g = sized('<svg width="100" height="50"><line x1="0" y1="0" x2="100%" y2="100%"/></svg><line x1="0" y1="0" x2="100%" y2="100%"/>');
    expect(g.length === 2 && g[0]!.kind === "line" && near(g[0]!.b, [100, -50]) && g[1]!.kind === "line" && near(g[1]!.b, [200, -100])).toBe(true);
    // Its own size in percent is of the viewport it stands in, and one without a size has all of that.
    l = one(sized('<svg width="25%" height="50%"><svg><line x1="0" y1="0" x2="100%" y2="100%"/></svg></svg>'));
    expect(l.kind === "line" && near(l.b, [50, -50])).toBe(true);
    // What a referenced element holds stands in the element's own user units: in a symbol whose viewBox is 10 wide,
    // drawn 20 wide, 100% is 10 of its units, which is 20 here.
    const wide = '<defs><symbol id="w" viewBox="0 0 10 10"><line x1="0" y1="0" x2="100%" y2="0"/></symbol></defs>';
    l = one(sized(`${wide}<use href="#w" width="20" height="20"/>`));
    expect(l.kind === "line" && near(l.a, [0, 0]) && near(l.b, [20, 0])).toBe(true);
  });

  // Value: protects=a nested svg is a viewport placed at its x and y, width by height, its viewBox fitted to it, and
  // one of no size draws nothing (upstream 7590399545); fails_when=a nested svg's contents keep the outer units, its
  // corner or offset is wrong, or what follows it stays in its units; why_new=port of
  // a_nested_svg_is_drawn_in_the_box_it_gives_itself; seam=none; no_claim=preserveAspectRatio other than its default.
  it("draws a nested svg in the box it gives itself", () => {
    // A user unit of the outer drawing is a millimetre; y is flipped.
    const doc = (body: string) => read(`<svg width="200mm" height="100mm" viewBox="0 0 200 100">${body}</svg>`);
    const line = (g: readonly DrawingGeom[], a: Vec2, b: Vec2) => g.length === 1 && g[0]!.kind === "line" && near(g[0]!.a, a) && near(g[0]!.b, b);
    // Placed at (10, 20), its 10 units drawn 40 wide: four to the unit.
    expect(line(doc('<svg x="10" y="20" width="40" height="40" viewBox="0 0 10 10"><line x1="0" y1="0" x2="10" y2="10"/></svg>'), [10, -20], [50, -60])).toBe(true);
    // A box wider than its viewBox keeps the shape: two to the unit, centred along x.
    expect(line(doc('<svg width="40" height="20" viewBox="0 0 10 10"><line x1="0" y1="0" x2="10" y2="0"/></svg>'), [10, 0], [30, 0])).toBe(true);
    // The viewBox's corner is drawn at the box's; x in percent is of the outer viewport.
    expect(line(doc('<svg x="50%" width="10" height="10" viewBox="5 5 10 10"><line x1="5" y1="5" x2="15" y2="5"/></svg>'), [100, 0], [110, 0])).toBe(true);
    // Without a viewBox its contents keep their units and are moved to x and y, and a nested one inside it is placed
    // from there.
    expect(line(doc('<svg x="10" y="10"><svg x="5" y="5"><line x1="0" y1="0" x2="1" y2="0"/></svg></svg>'), [15, -15], [16, -15])).toBe(true);
    // What follows it is drawn in the outer drawing's units again.
    expect(line(doc('<svg x="10" y="20" width="40" height="40" viewBox="0 0 10 10"/><line x1="0" y1="0" x2="10" y2="10"/>'), [0, 0], [10, -10])).toBe(true);
    // A box of no size, or a viewBox of no size, holds nothing.
    for (const svg of ['<svg width="0" height="40">', '<svg width="40" height="40" viewBox="0 0 0 10">']) {
      expect(doc(`${svg}<line x1="0" y1="0" x2="10" y2="10"/></svg>`), svg).toEqual([]);
    }
  });

  // Value: protects=a nested svg or a symbol fits its viewBox as its preserveAspectRatio says, an ungrammatical value
  // (two defers included) reading as the default (upstream ae08df9ba6, 88dd90d9dd); fails_when=none, meet, slice or
  // an alignment is read wrong, or a malformed value is half read; why_new=port of
  // a_viewbox_is_fitted_to_its_box_as_preserve_aspect_ratio_says; seam=none; no_claim=text in a stretched drawing
  // (upstream's text height, not ported).
  it("fits a nested svg's or a symbol's viewBox to its box as preserveAspectRatio says", () => {
    const doc = (body: string) => read(`<svg width="200mm" height="100mm" viewBox="0 0 200 100">${body}</svg>`);
    // A 10 by 10 viewBox drawn in a box 40 wide and 20 high; the line runs from (0, 5) to (10, 10).
    const nested = (ratio: string): [Vec2, Vec2] => {
      const g = doc(`<svg width="40" height="20" viewBox="0 0 10 10" preserveAspectRatio="${ratio}"><line x1="0" y1="5" x2="10" y2="10"/></svg>`);
      if (g.length !== 1 || g[0]!.kind !== "line") throw new Error(`${ratio}: expected one line, got ${JSON.stringify(g)}`);
      return [g[0]!.a, g[0]!.b];
    };
    // none: four to the unit along x, two along y.
    let [a, b] = nested("none");
    expect(near(a, [0, -10]) && near(b, [40, -20]), "none").toBe(true);
    // meet: two to the unit, at the left, the middle or the right.
    for (const [ratio, left] of [["xMinYMid meet", 0], ["xMidYMid", 10], ["xMaxYMin", 20], ["defer xMaxYMax meet", 20]] as const) {
      [a, b] = nested(ratio);
      expect(near(a, [left, -10]) && near(b, [left + 20, -20]), ratio).toBe(true);
    }
    // slice: four to the unit, the 40 high drawing cut to the box at the top, middle or bottom.
    for (const [ratio, shift] of [["xMidYMin slice", 0], ["xMidYMid slice", -10], ["xMinYMax slice", -20]] as const) {
      [a, b] = nested(ratio);
      expect(near(a, [0, -(20 + shift)]) && near(b, [40, -(40 + shift)]), ratio).toBe(true);
    }
    // A value that does not follow the grammar is the default, xMidYMid meet.
    for (const ratio of ["", "stretch", "xMidYMid fit", "xMidYMidx", "xmidymid", "none meet slice", "defer defer none"]) {
      [a, b] = nested(ratio);
      expect(near(a, [10, -10]) && near(b, [30, -20]), JSON.stringify(ratio)).toBe(true);
    }
    // A symbol says it too: drawn 20 by 10 with none, its 10 by 10 square is twice as wide.
    const g = doc('<defs><symbol id="s" viewBox="0 0 10 10" preserveAspectRatio="none"><path d="M0 0 L10 10"/></symbol></defs><use href="#s" width="20" height="10"/>');
    expect(g.length === 1 && g[0]!.kind === "line" && near(g[0]!.a, [0, 0]) && near(g[0]!.b, [20, -10])).toBe(true);
  });

  // Value: protects=the characters references read again are bounded at MAX_USE_CHARS (upstream 6b0c6d3e30, #21468:
  // MAX_USE_BYTES); fails_when=a large referenced element drawn many times over reads without end, or the bound is off
  // by one; why_new=port of use_references_bound_cumulative_reparsed_bytes; seam=none; no_claim=bytes (NuoCAD counts
  // characters).
  it("bounds the characters references read again", () => {
    expect(MAX_USE_CHARS).toBe(4 * MAX_DRAWING_CHARS);
    const pad = "a".repeat(32 * 2 ** 20);
    const big = `<g id="big"><!--${pad}--><path d="M0 0 L10 10"/></g>`;
    const doc = (defs: string, uses: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="100mm" viewBox="0 0 100 100"><defs>${defs}</defs>${uses}</svg>`;
    expect(read(doc(big, '<use href="#big"/>'))).toHaveLength(1);
    expect(refusal(doc(big, '<use href="#big"/>'.repeat(9)))).toContain("too complex");
    // The exact bound (upstream seeds the reader's count; NuoCAD's reader is private, so the spans add up to it): an
    // element of a sixteenth of the bound drawn fifteen times, then one more of the same size reads, one a character
    // longer does not.
    const spanning = (id: string, chars: number) => {
      const shell = `<g id="${id}"><!----><path d="M0 0 L1 1"/></g>`;
      return shell.replace("<!---->", `<!--${"a".repeat(chars - shell.length)}-->`);
    };
    const sixteenth = MAX_USE_CHARS / 16;
    for (const [extra, ok] of [[0, true], [1, false]] as const) {
      const text = doc(spanning("a", sixteenth) + spanning("b", sixteenth + extra), '<use href="#a"/>'.repeat(15) + '<use href="#b"/>');
      expect(refusal(text), `one ${extra} longer`).toBe(ok ? null : "the drawing is too complex");
    }
  });
});

describe("simplifying and bounding a drawing (upstream sketch_import.rs)", () => {
  const line = (a: Vec2, b: Vec2): DrawingGeom => ({ kind: "line", a, b, source: 0 });
  const shape = (g: readonly DrawingGeom[]) => g.map((x) => (x.kind === "line" ? [x.a, x.b] : x.kind));

  // Value: protects=runs of lines join and gaps or other pieces end a run (straight_runs_become_one_line_and_gaps_end_a_run);
  // fails_when=a run crosses a gap or an arc; why_new=port; seam=none; no_claim=the work budget.
  it("joins straight runs and ends a run at a gap or another piece", () => {
    const r = simplifyLines([line([0, 0], [1, 0]), line([1, 0], [2, 0]), line([2, 0], [3, 0])], 0.01, 1e-9);
    expect(r.complete).toBe(true);
    expect(shape(r.geom)).toEqual([[[0, 0], [3, 0]]]);
    const gap = [line([0, 0], [1, 0]), line([2, 0], [3, 0])];
    expect(shape(simplifyLines(gap, 0.01, 1e-9).geom)).toEqual(shape(gap));
    const arc: DrawingGeom = { kind: "arc", c: [5, 0], a: [4, 0], b: [6, 0], source: 0 };
    expect(shape(simplifyLines([line([0, 0], [1, 0]), line([1, 0], [2, 0]), arc], 0.01, 1e-9).geom)).toEqual([[[0, 0], [2, 0]], "arc"]);
  });

  // Value: protects=Douglas–Peucker keeps its ends and what the tolerance cannot reach; fails_when=the zigzag's middle
  // goes within 0.05 or stays within 0.2; why_new=port of douglas_peucker_keeps_the_ends_and_what_the_tolerance_cannot_reach;
  // seam=none; no_claim=none.
  it("keeps a run's ends and what the tolerance cannot reach", () => {
    const pts: Vec2[] = [[0, 0], [1, 0.1], [2, 0], [3, 0.1], [4, 0]];
    expect(douglasPeucker(pts, 0.05)).toEqual({ kept: pts, complete: true });
    expect(douglasPeucker(pts, 0.2)).toEqual({ kept: [pts[0], pts[4]], complete: true });
    expect(douglasPeucker(pts.slice(0, 2), 0.2).kept).toEqual(pts.slice(0, 2));
  });

  // Value: protects=an arc's box takes the extremes it passes, a quadratic's its curve and not its apex; fails_when=the
  // box takes only the ends or the apex; why_new=bounds_of had no test upstream; seam=none; no_claim=ellipses' tight box.
  it("bounds an arc by its extremes and a quadratic by its curve", () => {
    expect(boundsOf([{ kind: "arc", c: [0, 0], a: [1, 0], b: [-1, 0], source: 0 }])).toEqual([[-1, 0], [1, 1]]);
    const b = boundsOf([{ kind: "conic", a: [0, 0], apex: [1, 2], b: [2, 0], rho: 0.5, source: 0 }])!;
    expectClose([...b[0], ...b[1]], [0, 0, 2, 1], 1e-12);
    expect(boundsOf([])).toBeNull();
    // The solver's limits drawing.ts counts are planegcs.ts's.
    expect([SOLVER_MAX_UNKNOWNS, SOLVER_MAX_GROUP_UNKNOWNS]).toEqual([MAX_SOLVE_UNKNOWNS, MAX_GROUP_UNKNOWNS]);
  });
});

describe("sketch.insert_svg", () => {
  // Value: protects=a path square comes in as four curves, its text is left out and counted, the reply has upstream's
  // shape, and an empty SVG is refused (dxf_and_svg_round_trip_into_sketches, its SVG half); fails_when=the reply drops a
  // field or texts are drawn; why_new=port; seam=none; no_claim=sketch text (not ported).
  it("inserts a drawing into the open sketch and replies as upstream", () => {
    const ops = open();
    const sketch = view(ops).stepId;
    const svg = '<svg width="40mm" height="40mm" viewBox="0 0 40 40"><path d="M0 0 H40 V40 H0 Z"/><text x="5" y="20" font-size="10">Hi</text></svg>';
    const r = must(insert(ops, { text: svg }));
    expect(r).toMatchObject({ sketch, created_sketch: null, curves: 4, texts: 0, info: { solved: true, dof: 8 } });
    expect(r).not.toHaveProperty("fixed");
    expect(r.created).toMatchObject({ points: ["p1", "p2", "p3", "p4"], curves: ["l1", "l2", "l3", "l4"], constraints: [] });
    expect(r.warnings[0]).toBe("the drawing's text was left out: sketch text is not ported yet");
    expect(view(ops).profiles).toHaveLength(1);
    expect(refused(insert(ops, { text: "<svg></svg>" }), "BadParams").what).toContain("no shapes NuoCAD reads");
    expect(refused(insert(ops, { text: '<svg><text x="1" y="1">only text</text></svg>' }), "BadParams").what).toContain("sketch text is not ported");
  });

  // Value: protects=an SVG that repeats a cubic outline backwards keeps one profile of the exact area (#15408);
  // fails_when=the repeated ends do not merge, or a cubic comes in wrong; why_new=port of
  // repeated_svg_cubic_outlines_keep_their_curves_and_extrude; seam=none; no_claim=none.
  it("keeps a cubic outline drawn twice as one profile of its area", () => {
    const ops = open();
    const svg = `<svg xmlns="http://www.w3.org/2000/svg">
            <path d="M0 0 C0 5 12 4 11 -1 C10 -6 -1 -5 0 0 Z"/>
            <path d="M0 0 C-1 -5 10 -6 11 -1 C12 4 0 5 0 0 Z"/>
        </svg>`;
    expect(must(insert(ops, { text: svg })).curves).toBe(4);
    expect(view(ops).profiles).toHaveLength(1);
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 2 }, meta(ops, "a plate")));
    const area = (1353 / 20) * PX_MM ** 2;
    const volume = must(ops.inspect.measure({})).bodies[0]!.measures.volume_mm3;
    expectClose(volume, area * 2, 1e-6);
  });

  // Value: protects=sizing, turning and placing (an_inserted_drawing_takes_a_width_a_height_and_an_angle);
  // fails_when=width loses to scale, the angle turns about another point, or align center misses `at`; why_new=port;
  // seam=none; no_claim=none.
  it("takes a width, a height, an angle and a place", () => {
    const placed = (params: Record<string, unknown>) => {
      const ops = open();
      must(insert(ops, { text: PLATE, ...params }));
      return span(view(ops));
    };
    expectClose(placed({ width: 40 }), [0, -20, 40, 0]);
    expectClose(placed({ height: 5, at: [3, 4] }), [3, -1, 13, 4]);
    expectClose(placed({ width: 40, scale: 9 }), [0, -20, 40, 0]);
    expectClose(placed({ angle: 90, at: [100, 0] }), [100, 0, 110, 20]);
    expectClose(placed({ align: "center", at: [50, 50] }), [40, 45, 60, 55]);
    expectClose(placed({ align: "center", at: [50, 50], width: 40 }), [30, 40, 70, 60]);
    expectClose(placed({ align: "center", at: [50, 50], angle: 90 }), [45, 40, 55, 60]);
    // A factor outside 1e-9 to 1e6 reads as 1, as upstream.
    expectClose(placed({ scale: -2 }), [0, -10, 20, 0]);
    const ops = open();
    for (const [bad, key] of [[{ width: 0 }, "width"], [{ height: -1 }, "height"], [{ angle: "x" }, "angle"], [{ align: "left" }, "align"], [{ size_from: "sheet" }, "size_from"]] as const) {
      expect(refused(insert(ops, { text: PLATE, ...bad }), "BadParams").what).toContain(key);
    }
    expect(ops.getState().steps).toHaveLength(1);
  });

  // Value: protects=size_from viewbox sizes and centres by the sheet (an_svg_can_be_sized_by_its_sheet); fails_when=the
  // sheet is read in other coordinates than the geometry; why_new=port; seam=none; no_claim=none.
  it("can be sized by the SVG's sheet", () => {
    const placed = (params: Record<string, unknown>) => {
      const ops = open();
      must(insert(ops, { text: ON_SHEET, ...params }));
      return span(view(ops));
    };
    expectClose(placed({ width: 200 }), [100, -200, 300, -100]);
    expectClose(placed({ width: 200, size_from: "viewbox" }), [20, -40, 60, -20]);
    expectClose(placed({ size_from: "viewbox" }), [10, -20, 30, -10]);
    expectClose(placed({ size_from: "viewbox", align: "center", at: [50, 50] }), [10, 55, 30, 65]);
    const ops = open();
    expect(refused(insert(ops, { text: '<svg><rect width="20" height="10"/></svg>', size_from: "viewbox", width: 50 }), "BadParams").what).toContain("viewBox");
  });

  // Value: protects=dpi reads pixels at the size they were drawn (#20240), the sheet too, and a length with a unit keeps
  // it (an_svg_is_read_at_the_dpi_it_was_drawn_at); fails_when=dpi scales millimetres or misses the sheet;
  // why_new=port; seam=none; no_claim=DXF (not ported).
  it("reads an SVG at the dpi it was drawn at", () => {
    const px = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 144 72"><rect x="0" y="0" width="72" height="36"/></svg>';
    const size = (svg: string, params: Record<string, unknown>) => {
      const ops = open();
      must(insert(ops, { text: svg, ...params }));
      const [x0, y0, x1, y1] = span(view(ops));
      return [x1 - x0, y1 - y0];
    };
    expectClose(size(px, {}), [72 * PX_MM, 36 * PX_MM]);
    expectClose(size(px, { dpi: 96 }), [72 * PX_MM, 36 * PX_MM]);
    expectClose(size(px, { dpi: 72 }), [25.4, 12.7]);
    expectClose(size(px, { dpi: 72, scale: 2 }), [50.8, 25.4]);
    expectClose(size(px, { dpi: 72, width: 10 }), [10, 5]);
    expectClose(size(px, { dpi: 72, size_from: "viewbox" }), [25.4, 12.7]);
    expectClose(size('<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="50mm" viewBox="0 0 200 100"><rect width="200" height="100"/></svg>', { dpi: 72 }), [100, 50]);
    const ops = open();
    for (const bad of [0, 0.5, 20000, "72"]) expect(refused(insert(ops, { text: px, dpi: bad }), "BadParams").what).toContain("dpi");
  });

  // Value: protects=fixed puts a Fix on every point the drawing adds and leaves radii free
  // (an_inserted_drawing_can_come_in_fixed); fails_when=a point is missed or a radius held; why_new=port; seam=none;
  // no_claim=none.
  it("can come in fixed", () => {
    let ops = open();
    const r = must(insert(ops, { text: PLATE, fixed: true }));
    expect([r.curves, r.fixed, r.created!.constraints.length]).toEqual([4, 4, 4]);
    expect(r.info).toEqual({ solved: true, dof: 0 });
    expect(must(ops.sketch.solve({})).dof).toBe(0);
    ops = open();
    const free = must(insert(ops, { text: PLATE }));
    expect(free).not.toHaveProperty("fixed");
    expect(free.created!.constraints).toEqual([]);
    ops = open();
    const c = must(insert(ops, { text: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><circle cx="10" cy="10" r="5"/></svg>', fixed: true }));
    expect(c.fixed).toBe(1);
    expect(must(ops.sketch.solve({})).dof).toBe(1);
  });

  // Value: protects=a piece that makes no curve (a zero-length line, a circle too small for the sketch) leaves no free
  // point behind, fixed or not, and the curves kept still share their ends; fails_when=planDrawing keeps the points a
  // dropped piece placed (upstream's add_geometry does; NuoCAD's plan leaves them out); why_new=code review; seam=none;
  // no_claim=none.
  it("leaves out the points of a piece that makes no curve", () => {
    const ops = open();
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><path d="M30 30 L30 30"/><circle cx="35" cy="5" r="1e-9"/><path d="M0 0 H10 V10 Z"/></svg>';
    const r = must(insert(ops, { text: svg, fixed: true }));
    expect([r.curves, r.fixed, r.created!.points.length]).toEqual([3, 3, 3]);
    expect(view(ops).profiles).toHaveLength(1);
  });

  // Value: protects=simplify follows a dense outline within its distance, is capped at a hundredth of the drawing, keeps
  // the same edges at any scale and leaves arcs and circles as drawn (simplify_follows_a_dense_outline_within_its_distance,
  // simplify_never_takes_more_than_a_hundredth_of_the_drawing, simplify_keeps_the_same_edges_at_any_scale,
  // simplify_leaves_arcs_circles_and_splines_as_drawn); fails_when=simplify is measured after scaling, uncapped, or
  // joins through an arc; why_new=port; seam=none; no_claim=the work budget's cut.
  it("simplifies runs of lines within its distance", () => {
    const svg = (n: number, digits = 6) => `<svg xmlns="http://www.w3.org/2000/svg" width="40mm" height="20mm" viewBox="-20 0 40 20"><path d="${arcPath(n, 20, Math.PI, digits)}"/></svg>`;
    let ops = open();
    const dense = svg(2000);
    const curves = must(insert(ops, { text: dense, simplify: 0.05 })).curves!;
    expect(curves).toBeGreaterThan(1);
    expect(curves).toBeLessThan(500);
    const v = view(ops);
    const at = (id: string) => v.points.find((p) => p.id === id)!.pos;
    const lines = v.curves.flatMap((c) => (c.type === "line" ? [[at(c.start), at(c.end)] as const] : []));
    const seg = (q: Vec2, a: Vec2, b: Vec2) => {
      const d: Vec2 = [b[0] - a[0], b[1] - a[1]], t = Math.max(0, Math.min(1, ((q[0] - a[0]) * d[0] + (q[1] - a[1]) * d[1]) / (d[0] ** 2 + d[1] ** 2)));
      return Math.hypot(a[0] + t * d[0] - q[0], a[1] + t * d[1] - q[1]);
    };
    let worst = 0;
    for (let k = 0; k <= 2000; k++) {
      const a = (Math.PI * k) / 2000, q: Vec2 = [20 * Math.cos(a) + 20, -20 * Math.sin(a)];
      worst = Math.max(worst, Math.min(...lines.map(([p0, p1]) => seg(q, p0, p1))));
    }
    expect(worst).toBeLessThanOrEqual(0.05 + 1e-6); // the path's 6 decimals move a vertex by up to 1e-6
    const count = (text: string, params: Record<string, unknown>) => must(insert(open(), { text, ...params })).curves;
    const coarse = svg(400, 5);
    expect(count(coarse, { simplify: 100 })).toBe(count(coarse, { simplify: 0.4 }));
    expect(count(coarse, { simplify: 500 })).toBe(count(coarse, { simplify: 0.4 }));
    const kept = (scale: number) => {
      const o = open();
      const n = must(insert(o, { text: svg(1000), simplify: 0.05, scale })).curves;
      return { n, box: span(view(o)) };
    };
    const one = kept(1), two = kept(2);
    expect(two.n).toBe(one.n);
    expectClose(two.box, one.box.map((x) => x * 2), 1e-9);
    ops = open();
    const mixed = `<svg xmlns="http://www.w3.org/2000/svg" width="40mm" height="20mm" viewBox="0 0 40 20">
            <path d="M 0 10 L 5 10 L 5.01 10 L 10 10"/><path d="M 10 10 A 5 5 0 0 1 20 10"/><circle cx="30" cy="10" r="4"/></svg>`;
    expect(must(insert(ops, { text: mixed, simplify: 0.05 })).curves).toBe(3);
    expect(view(ops).curves.map((c) => c.type).sort()).toEqual(["arc", "circle", "line"]);
  });

  // Value: protects=a drawing past the sketch's limits is refused before anything is added, naming the count and what
  // reduces it, and goes in simplified (simplify_takes_a_drawing_past_the_sketch_limit, #10874); fails_when=the insert
  // adds part of it, throws, or lands a sketch the solver cannot take; why_new=port (NuoCAD's limits: 10000 entities,
  // 2000 unknowns, 600 in one connected group); seam=none; no_claim=none.
  it("refuses a drawing past the sketch's and the solver's limits, and takes it simplified", () => {
    const n = MAX_ENTITIES + 2000;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="40mm" height="40mm" viewBox="-20 -20 40 40"><path d="${arcPath(n, 20, 2 * Math.PI)}"/></svg>`;
    let ops = open();
    const e = refused(insert(ops, { text: svg }), "BadParams").what;
    expect(e).toContain(`${n} curves`);
    expect(e).toContain("simplify");
    expect(view(ops).curves).toEqual([]);
    const r = must(insert(ops, { text: svg, simplify: 0.05 }));
    expect(r.curves).toBeGreaterThan(0);
    expect(view(ops).profiles).toHaveLength(1);
    // Past the solver's limits (600 unknowns in one connected outline, 2000 in all) the sketch would land unsolved;
    // a Fix holds a point with two equations, it stays two unknowns, so `fixed` does not lift them.
    const chain = (n: number) => `<svg xmlns="http://www.w3.org/2000/svg" width="400mm" height="10mm" viewBox="0 0 400 10"><path d="M0 0${Array.from({ length: n }, (_, i) => ` L${i + 1} ${(i % 2) * 5}`).join("")}"/></svg>`;
    ops = open();
    for (const fixed of [false, true]) {
      const why = refused(insert(ops, { text: chain(300), fixed }), "BadParams").what;
      expect(why).toContain("602 unknowns (point coordinates and radii) in one connected outline");
      expect(why).toContain("simplify");
    }
    expect(must(insert(ops, { text: chain(299) })).curves).toBe(299);
    let lines = "";
    for (let i = 0; i < 1100; i++) lines += `<line x1="${(i % 100) * 2}" y1="${Math.floor(i / 100) * 2}" x2="${(i % 100) * 2 + 1}" y2="${Math.floor(i / 100) * 2}"/>`;
    const many = (n: number) => `<svg xmlns="http://www.w3.org/2000/svg" width="200mm" height="22mm" viewBox="0 0 200 22">${lines.split("/>").slice(0, n).join("/>")}/></svg>`;
    ops = open();
    expect(refused(insert(ops, { text: many(1100) }), "BadParams").what).toContain("4400 unknowns");
    // Each Fix is two equations, and the solver's dense diagnosis runs out of memory past about 1.7M of
    // unknowns × (equations + unknowns): measured, 230 lines inserted fixed solve and 240 abort.
    expect(refused(insert(ops, { text: many(240), fixed: true }), "BadParams").what).toContain("960 unknowns and 960 equations");
    const fixed = must(insert(ops, { text: many(200), fixed: true }));
    expect([fixed.curves, fixed.fixed]).toEqual([200, 400]);
    expect(fixed.info).toEqual({ solved: true, dof: 0 });
    ops = open();
    expect(must(insert(ops, { text: many(499) })).info).toEqual({ solved: true, dof: 1996 });
    expect(refused(insert(ops, { text: many(2) }), "BadParams").what).toContain("2004 unknowns");
    // A fixed arc's three Fixes are one equation more than its rules leave free (reported redundant, dof 0), and a
    // system with redundant equations is diagnosed again: measured, 60 such arcs solve and 70 abort.
    const arcs = (n: number) => `<svg xmlns="http://www.w3.org/2000/svg" width="300mm" height="300mm" viewBox="0 0 300 300">${Array.from({ length: n }, (_, i) => `<path d="M${(i % 100) * 3} ${Math.floor(i / 100) * 3} a1 1 0 0 1 2 0"/>`).join("")}</svg>`;
    ops = open();
    expect(refused(insert(ops, { text: arcs(62), fixed: true }), "BadParams").what).toContain("558 unknowns and 620 equations");
    expect(must(insert(ops, { text: arcs(60), fixed: true })).info).toEqual({ solved: true, dof: 0 });
  });

  // Value: protects=the one param NuoCAD refuses where upstream reads it (path); fails_when=a path is taken as a file to
  // read; why_new=NuoCAD's own; seam=none; no_claim=none.
  it("refuses path", () => {
    const ops = open();
    expect(refused(insert(ops, { text: PLATE, path: "plate.svg" }), "BadParams").what).toContain("/path");
    expect(refused(insert(ops, { path: "plate.svg" }), "BadParams").what).toContain("/text");
    must(insert(ops, { text: PLATE, path: null, plane: null, name: null }));
    // With a sketch open `plane` and `name` are not used (below); a value that could be neither is refused all the same.
    for (const [key, wrong] of [["plane", true], ["plane", { zz: 1 }], ["plane", { face: { step: "s".repeat(201), role: "top" } }], ["name", 5], ["name", ""]] as const) expect(refused(insert(ops, { text: PLATE, [key]: wrong }), "BadParams").what).toContain(`/${key}`);
  });

  // Value: protects=upstream's insert with no sketch open (insert: `s.active_sketch.is_none()` makes one on `plane`,
  // named `name`, and replies `created_sketch`; dxf_and_svg_round_trip_into_sketches) as one undo step that replays and
  // amends, and a refused insert leaving no empty sketch behind (a_drawing_with_too_many_entities_names_the_sketch_cap);
  // fails_when=the new sketch lands as a step of its own undo, survives a refusal, or an amend moves it; why_new=port of
  // upstream's plane and name (NuoCAD refused both before); seam=PilotCadOps.fromEntries; no_claim=a face plane's
  // geometry (sketch.create's own tests).
  it("makes a new sketch on plane, named name, when none is open: one undo step", () => {
    const ops = new PilotCadOps(kernel, solver);
    const before = ops.getState().revision;
    const r = must(insert(ops, { text: PLATE, plane: "XZ", name: "Plate", at: [10, 0] }));
    expect(r.created_sketch).toBeTruthy();
    expect(r.sketch).toBe(r.created_sketch);
    expect(r.curves).toBe(4);
    const created = ops.entries().find((e) => e.entry.kind === "op" && e.entry.command === "sketch.create")!.entry as { params: Record<string, unknown>; stepId: string };
    expect(created.params).toMatchObject({ plane: "XZ", name: "Plate" });
    expect(created.stepId).toBe(r.created_sketch);
    // The insert step names its sketch and records neither plane nor name.
    const step = ops.entries().find((e) => e.entry.kind === "op" && e.entry.command === "sketch.insert_svg")!.entry as { params: Record<string, unknown> };
    expect(step.params).toMatchObject({ sketch: r.created_sketch, at: [10, 0] });
    expect(step.params).not.toHaveProperty("plane");
    expect(step.params).not.toHaveProperty("name");
    // The sketch stays open, as upstream leaves it active.
    expect(ops.getState().activeSketch).toBe(r.created_sketch);
    expect(ops.sketches().at(-1)!.frame.normal.map(Math.abs)).toEqual([0, 1, 0]);
    // Replayed from the log, the same sketch.
    const again = PilotCadOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry));
    expect(again.sketches().at(-1)!.points).toEqual(view(ops).points);
    // An amend moves the drawing; the sketch's plane and name are its create step's, not the insert's.
    must(ops.amend(r.feature, { at: [20, 0] }, meta(ops, "move the plate")));
    expectClose(view(ops).points.find((p) => p.id === "p1")!.pos, [20, 0]);
    expect(refused(ops.amend(r.feature, { plane: "XY" }, meta(ops, "another plane")), "BadParams").what).toContain("sketch.create");
    expect(refused(ops.amend(r.feature, { name: "Other" }, meta(ops, "another name")), "BadParams").what).toContain("sketch.create");
    must(ops.undo(meta(ops, "no amend")));
    // One undo takes the sketch and the drawing back together.
    must(ops.undo(meta(ops, "no plate")));
    expect(ops.sketches()).toEqual([]);
    expect(ops.getState().activeSketch).toBeNull();
    must(ops.redo(meta(ops, "the plate again")));
    expect(ops.sketches().length).toBe(1);
    expect(view(ops).curves.length).toBe(4);
    // A refused insert leaves no sketch behind and nothing in the log.
    const fresh = new PilotCadOps(kernel, solver);
    expect(refused(insert(fresh, { text: "<svg></svg>", plane: "XY" }), "BadParams").what).toContain("no shapes");
    expect(fresh.sketches()).toEqual([]);
    expect(fresh.getState().revision).toBe(before);
    // A bad plane or name is refused before anything lands; a name in use is refused by the create it makes.
    expect(refused(insert(fresh, { text: PLATE, plane: "XW" }), "BadParams").what).toContain("/plane");
    expect(refused(insert(fresh, { text: PLATE, name: "" }), "BadParams").what).toContain("/name");
    must(insert(fresh, { text: PLATE, name: "Taken" }));
    must(fresh.sketch.finish({}, meta(fresh, "done")));
    refused(insert(fresh, { text: PLATE, name: "Taken" }), "BadParams");
    expect(fresh.sketches().length).toBe(1);
    // With a sketch open, plane and name are left out, as upstream ignores them there.
    const opened = open();
    const into = must(insert(opened, { text: PLATE, plane: "YZ", name: "Ignored" }));
    expect(into.created_sketch).toBeNull();
    expect(opened.sketches().length).toBe(1);
  });

  // Value: protects=the step replays from its log as it landed, an amend re-reads the file and keeps the ids, and undo
  // takes it away whole; fails_when=replay re-reads differently, an amend mints new ids, or a later step loses what it
  // named; why_new=guide §10 (amend and replay); seam=PilotCadOps.fromEntries; no_claim=none.
  it("replays as it landed, and amends in place", () => {
    const ops = open();
    const r = must(insert(ops, { text: PLATE, fixed: true }));
    must(ops.sketch.line({ points: ["p3", [40, 40]] }, meta(ops, "a line from the plate's corner")));
    const before = view(ops);
    const again = PilotCadOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry));
    expect(again.sketches().at(-1)!.points).toEqual(before.points);
    expect(again.sketches().at(-1)!.curves).toEqual(before.curves);
    must(ops.amend(r.feature, { at: [5, 5] }, meta(ops, "move the plate")));
    const moved = view(ops);
    expect(moved.curves.map((c) => c.id)).toEqual(before.curves.map((c) => c.id));
    expectClose(moved.points.find((p) => p.id === "p1")!.pos, [5, 5]);
    expect(moved.points.find((p) => p.id === "p3")!.pos).toEqual([25, -5]);
    // The amended params open again.
    const reopened = PilotCadOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry));
    expect(reopened.sketches().at(-1)!.points).toEqual(moved.points);
    expect(refused(ops.amend(r.feature, { dpi: 0 }, meta(ops, "a bad dpi")), "BadParams").what).toContain("dpi");
    must(ops.undo(meta(ops, "no line")));
    must(ops.undo(meta(ops, "no amend")));
    must(ops.undo(meta(ops, "no plate")));
    expect(view(ops).curves).toEqual([]);
  });
});

describe("sketch.drawing_bounds", () => {
  // Value: protects=the read's box, sheet, edges and dpi (an_inserted_drawing_takes_a_width_a_height_and_an_angle,
  // an_svg_can_be_sized_by_its_sheet, an_svg_is_read_at_the_dpi_it_was_drawn_at); fails_when=the box or the sheet is
  // read in other units than the insert; why_new=port; seam=agentCall (a registry read); no_claim=DXF (tests/dxf-import.test.ts reads it).
  it("reads a drawing's box, its sheet and its edges", () => {
    const ops = new PilotCadOps(kernel, solver);
    expect(must(bounds(ops, { text: PLATE, format: "svg" }))).toEqual({ min: [0, -10], max: [20, 0], width: 20, height: 10, sheet: { min: [0, -10], max: [20, 0], width: 20, height: 10 }, edges: 4 });
    const sheet = must(bounds(ops, { text: ON_SHEET })) as { width: number; sheet: { width: number; height: number } };
    expect([sheet.width, sheet.sheet.width, sheet.sheet.height]).toEqual([20, 100, 50]);
    expect(must(bounds(ops, { text: '<svg><rect width="20" height="10"/></svg>' }))).not.toHaveProperty("sheet");
    const px = must(bounds(ops, { text: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 144 72"><rect x="0" y="0" width="72" height="36"/></svg>', dpi: 72 })) as { width: number; height: number; sheet: { width: number; height: number } };
    expectClose([px.width, px.height, px.sheet.width, px.sheet.height], [25.4, 12.7, 50.8, 25.4]);
    expect(refused(bounds(ops, { text: PLATE, format: "DXF" }), "BadParams").what).toContain("ENTITIES");
    expect(refused(bounds(ops, { text: PLATE, path: "plate.svg" }), "BadParams").what).toContain("/path");
    expect(refused(bounds(ops, { text: PLATE, dpi: 0 }), "BadParams").what).toContain("dpi");
    const picture = '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><image width="64" height="64" href="data:image/png;base64,iVBORw0KGgo="/></svg>';
    expect(refused(bounds(ops, { text: picture }), "BadParams").what).toContain("embedded picture");
    expect(ops.getState().revision).toBe(0);
  });

  // Upstream a_curved_drawing_is_measured_by_its_curves_not_by_their_control_points and
  // a_curve_starting_very_far_out_is_measured_without_a_panic (#34125). Exact here, where upstream samples the curve.
  it("sizes a drawing by its curves, not by their control points", () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="100mm" viewBox="0 0 100 100"><path d="M0 0 C 0 100 100 100 100 0" fill="none"/></svg>';
    const b = must(bounds(open(), { text: svg })) as { width: number; height: number };
    expectClose([b.width, b.height], [100, 75], 1e-9);
    // Sized to a height of 30, the curve is 30 high: 40 between its ends, its handles 40 up.
    const ops = open();
    must(insert(ops, { text: svg, height: 30 }));
    expectClose(span(view(ops)), [0, -40, 40, 0], 1e-9);
    const dxf = "0\nSECTION\n2\nENTITIES\n0\nELLIPSE\n10\n0\n20\n0\n11\n10\n21\n0\n40\n0.2\n0\nENDSEC\n0\nEOF\n";
    const e = must(bounds(open(), { text: dxf, format: "dxf" })) as { width: number; height: number };
    expectClose([e.width, e.height], [20, 4], 1e-9);
    // Turned 30 degrees: half extents sqrt((10 cos)² + (2 sin)²) and sqrt((10 sin)² + (2 cos)²).
    const c = Math.cos(Math.PI / 6), s = Math.sin(Math.PI / 6);
    const t = boundsOf([{ kind: "ellipse", c: [1, 2], major: [1 + 10 * c, 2 + 10 * s], minor: 2, source: 0 }])!;
    expectClose([...t[0], ...t[1]], [1 - Math.hypot(10 * c, 2 * s), 2 - Math.hypot(10 * s, 2 * c), 1 + Math.hypot(10 * c, 2 * s), 2 + Math.hypot(10 * s, 2 * c)], 1e-9);
    for (const x of [-1e10, 1e10, -1e300]) {
      const [lo, hi] = boundsOf([{ kind: "spline", pts: [[x, 0], [0, 5], [5, 5], [10, 0]], control: true, degree: 3, source: 0 }])!;
      expect(lo[0] <= hi[0] && lo[1] <= hi[1] && hi[0] - lo[0] >= 10, String(x)).toBe(true);
    }
  });

  // Value: protects=fit's auto distance is the smallest that fits on the 0.01 grid, and none fits pieces simplify
  // leaves as drawn (bounds_fit_finds_the_smallest_distance_that_fits); fails_when=the bisection or the count drifts
  // from the insert's; why_new=port (NuoCAD's cap: MAX_ENTITIES); seam=none; no_claim=the solver's limit (fixed lifts it).
  it("finds the smallest Simplify distance that fits", () => {
    const ops = new PilotCadOps(kernel, solver);
    const square = '<svg xmlns="http://www.w3.org/2000/svg" width="10mm" height="10mm" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>';
    expect(must(bounds(ops, { text: square, fit: true }))).toMatchObject({ auto_simplify: 0 });
    const dense = `<svg xmlns="http://www.w3.org/2000/svg" width="20mm" height="10mm" viewBox="-10 0 20 10"><path d="${arcPath(40_000, 10, Math.PI)}"/></svg>`;
    const auto = (must(bounds(ops, { text: dense, fit: true })) as { auto_simplify?: number }).auto_simplify!;
    expect(auto).toBeGreaterThan(0);
    expect(Math.abs(auto * 100 - Math.round(auto * 100))).toBeLessThan(1e-9);
    expect(must(insert(open(), { text: dense, simplify: auto })).curves).toBeGreaterThan(0);
    expect(refused(insert(open(), { text: dense, simplify: Math.max(auto - 0.02, 0) }), "BadParams").what).toContain("simplify");
    // 1000 circles are 3000 unknowns, and Simplify leaves circles as drawn.
    let circles = "";
    for (let k = 0; k < 1000; k++) circles += `<circle cx="${((k % 100) * 0.2).toFixed(3)}" cy="${(Math.floor(k / 100) * 0.2).toFixed(3)}" r="0.05"/>`;
    const many = `<svg xmlns="http://www.w3.org/2000/svg" width="20mm" height="20mm" viewBox="0 0 20 20">${circles}</svg>`;
    expect(must(bounds(ops, { text: many, fit: true }))).not.toHaveProperty("auto_simplify");
  });

  // Pictures in `defs` are not drawn where they are defined, so only the one a `use` draws is counted: two drawn in place
  // and one by `use` make three (#34852).
  it("names the pictures and references it leaves out (an_svg_says_which_pictures_and_references_it_left_out)", () => {
    const svg = (body: string) => `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="40mm" height="40mm" viewBox="0 0 40 40"><path d="M0 0 H40 V40 H0 Z"/>${body}</svg>`;
    const r = must(insert(open(), {
      text: svg('<defs><image id="d" width="4" height="4" xlink:href="data:image/png;base64,iVBORw0KGgo="/></defs><image x="1" y="1" width="4" height="4" xlink:href="logo.png"/><image x="9" y="1" width="4" height="4" xlink:href="data:image/png;base64,iVBORw0KGgo="/><use xlink:href="parts.svg#bolt"/><use href="#nothing"/><use href="#d"/><use/>'),
    }));
    expect(r.curves).toBe(4);
    expect(r.warnings).toEqual([
      "3 <image> picture(s) are not outlines and were left out",
      "1 <use> element(s) point into another file, which is not followed, and were left out",
      "1 <use> element(s) point at an id the file does not hold and were left out",
    ]);
    // Hidden ones are left out with no word, and a file of outlines alone says nothing.
    for (const body of ["", '<g visibility="hidden"><image x="1" y="1" width="4" height="4" xlink:href="logo.png"/><use href="#nothing"/></g>']) expect(must(insert(open(), { text: svg(body) })).warnings).toEqual([]);
  });
});
