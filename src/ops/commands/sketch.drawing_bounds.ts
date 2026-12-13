// sketch.drawing_bounds (upstream crates/engine/src/cmd/sketch_import.rs drawing_bounds, fit_simplify, and
// crates/engine/src/schema/sketch_import.rs DrawingBoundsParams, DrawingBoundsResult, at
// 54dafd856a4ca349dfce7ece7446447405a3a761): how big an SVG drawing is in its own file, its sheet, how many drawn
// elements it has, and with `fit` the smallest Simplify distance at which sketch.insert_svg takes it, read before it is
// inserted. A read of the file alone: it never looks at the document.
//
// Where NuoCAD differs: the core reads no files, so `path` is refused and the file comes as `text`; a DXF (`format:
// "dxf"` in any case) is refused until sketch.insert_dxf is ported, where upstream reads it.

import { DrawingError, MAX_DRAWING_CHARS, svgSheetAt } from "../../sketch/svg.js";
import { fitSimplify, MAX_DPI, MIN_DPI, readSvgForInsert } from "../../sketch/drawing.js";
import { badParams, fail, ok } from "../errors.js";
import { defineCommand } from "../registry.js";
import { flag, integer, literal, nullable, number, object, optional, point2, text, type Infer, type Schema } from "../schema.js";

/** A number from `min` to `max` (the schema builder has no ranged number). */
function between(min: number, max: number, description?: string): Schema<number> {
  const base = number(description);
  const expected = `a number from ${min} to ${max} (dots per inch)`;
  return {
    ...base,
    check: (v, at) => (typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? null : { pointer: at, expected, got: v }),
    json: () => ({ ...base.json(), minimum: min, maximum: max }),
  };
}

const box = (description: string) =>
  object(
    {
      min: point2("the box's lower left corner, [x, y] in mm"),
      max: point2("the box's upper right corner, [x, y] in mm"),
      width: number("max[0] - min[0]: the box's width in mm"),
      height: number("max[1] - min[1]: the box's height in mm"),
    },
    description,
  );

const params = object({
  text: text(MAX_DRAWING_CHARS, "the SVG file's text (the app reads the file and sends its text)"),
  path: optional(literal(null, "refused unless null: NuoCAD's core reads no files; the app sends the file's text as `text`")),
  // Null reads as the key left out, as upstream (dpi_of, str_, bool_) and sketch.insert_svg read it.
  format: optional(nullable(text(200), "\"svg\" (default; any text but \"dxf\" reads an SVG, as upstream); \"dxf\" in any case is refused until sketch.insert_dxf is ported; null is the default")),
  dpi: optional(nullable(between(MIN_DPI, MAX_DPI), "the dots per inch the SVG's pixels are read at, as sketch.insert_svg's `dpi` (default 96; null is the default)")),
  fit: optional(nullable(flag(), "also work out `auto_simplify`: the smallest Simplify distance (mm on the drawing, to 0.01) at which sketch.insert_svg adds it to a sketch within the sketch's and the solver's limits (null: false)")),
});

const result = object({
  min: point2("the drawn geometry's lower left corner, [x, y] in mm, y up, in the file's own size"),
  max: point2("the drawn geometry's upper right corner, [x, y] in mm"),
  width: number("max[0] - min[0] in mm"),
  height: number("max[1] - min[1] in mm"),
  sheet: optional(box("the SVG's sheet (its viewBox, else its width and height) in the same coordinates; left out when it names none")),
  edges: integer("how many drawn elements it has (lines, arcs, circles, ellipses, splines, quadratic curves and texts): about what the insert adds curves for"),
  auto_simplify: optional(number("with `fit`: the smallest Simplify distance in mm (0 when it fits as drawn); left out when no distance up to the cap (a hundredth of the drawing's span, and 100 mm) does")),
});

export type DrawingBoundsParams = Infer<typeof params>;
export type DrawingBounds = Infer<typeof result>;

export const sketchDrawingBounds = defineCommand({
  id: "sketch.drawing_bounds",
  effects: "read-only",
  summary: "How big an SVG drawing is before it is inserted: the box of its drawn geometry, its sheet, how many elements it has, and the smallest Simplify distance at which a sketch takes it.",
  params,
  result,
  supported: ["text (an SVG file's text)", "format svg", "dpi", "fit (auto_simplify)"],
  rejected: [
    "path (NuoCAD's core reads no files: the app sends the file's text as `text`)",
    "format dxf (refused until sketch.insert_dxf is ported)",
    "param_warnings (the warn parameter-check mode is not ported: bad params are refused)",
  ],
  check: (p) => (typeof p.format === "string" && p.format.toLowerCase() === "dxf" ? badParams("sketch.drawing_bounds", "/format", "\"svg\": a DXF is read once sketch.insert_dxf is ported", p.format) : null),
  read: (p) => {
    const dpi = p.dpi ?? 96;
    let drawn;
    try {
      drawn = readSvgForInsert(p.text, dpi);
    } catch (e) {
      if (!(e instanceof DrawingError)) throw e;
      return fail({ ...badParams("sketch.drawing_bounds", "/text", "an SVG drawing NuoCAD can read", `${p.text.length} characters`), what: `sketch.drawing_bounds: ${e.message}` });
    }
    const [lo, hi] = drawn.bounds;
    const boxOf = ([a, b]: readonly [readonly [number, number], readonly [number, number]]) => ({ min: [a[0], a[1]] as const, max: [b[0], b[1]] as const, width: b[0] - a[0], height: b[1] - a[1] });
    const sheet = svgSheetAt(p.text, dpi);
    const auto = p.fit === true ? fitSimplify(drawn.geom, Math.max(hi[0] - lo[0], hi[1] - lo[1])) : null;
    return ok({ ...boxOf(drawn.bounds), ...(sheet ? { sheet: boxOf(sheet) } : {}), edges: drawn.geom.length, ...(auto !== null ? { auto_simplify: auto } : {}) });
  },
});
