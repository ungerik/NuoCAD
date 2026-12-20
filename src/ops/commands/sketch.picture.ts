// sketch.picture, NuoCAD's own (docs/plans/2026-12-18-agent-views.md, V5; TODOS.md, "Later, for agents"): a picture of
// one sketch plane, square to it and orthographic, at a known number of mm per pixel, so an agent reads sketch
// coordinates off its pixels: the canvases on the plane at full opacity, a millimetre grid, the sketch's curves and
// points, and their ids. A region in mm zooms in (a wing tip rather than the whole sheet). The drawing is in
// ../sketchPicture.ts; the picture comes back in `images` (a PNG in base64), which the MCP read tool shows as an image.

import { canvasViews } from "../canvas.js";
import { badParams, fail, ok } from "../errors.js";
import { decodeReference, type Picture } from "../comparePicture.js";
import { defineCommand } from "../registry.js";
import { array, count, integer, length, nullable, number, object, oneOf, optional, point2, sketchRef, string, text, type Infer } from "../schema.js";
import { toBase64 } from "../stl.js";
import { encodePng } from "../../project/png.js";
import { DEFAULT_LAYERS, DEFAULT_SIZE, defaultRegion, drawSketchPicture, frameRegion, LAYERS, MAX_SIZE, MIN_SIZE, placeCanvas, sketchView, type Layer } from "../sketchPicture.js";

const ID = "sketch.picture";

const params = object({
  sketch: optional(sketchRef("the sketch: its sketch.create step id or its name; default the open sketch")),
  region: optional(
    object(
      { min: point2("the region's lower left corner, [x, y] in mm in sketch coordinates"), max: point2("its upper right corner") },
      "the part of the plane to draw (default: the sketch and the canvases on its plane, with a 5% margin)",
    ),
  ),
  mm_per_px: optional(length("the scale: mm per pixel (default: the region's long side over `size`)")),
  size: optional(count(MIN_SIZE, MAX_SIZE, `the picture's long side in pixels (default ${DEFAULT_SIZE})`)),
  layers: optional(array(oneOf(LAYERS), { min: 1, max: LAYERS.length }, `what to draw: image (the canvases on the plane, at full opacity), grid (mm), sketch (curves and points), ids (point and curve ids); default ${DEFAULT_LAYERS.join(", ")}`)),
});

const result = object({
  sketch: string("the sketch's step id"),
  width: integer(),
  height: integer(),
  mm_per_px: number("mm per pixel, the same across and down"),
  region: object({ min: point2(), max: point2() }, "the part of the plane drawn, grown to whole pixels from the region's top-left corner"),
  pixel_to_sketch: string("how a pixel converts to sketch coordinates"),
  grid: nullable(object({ minor: number("mm between the grid's thin lines"), major: number("mm between its strong lines, their values written along the top and left edges") })),
  canvases: array(object({ canvas: string("its canvas.insert step id"), name: text(), drawn: optional(string("why it is not drawn: hidden, on another plane, or its image unreadable")) }), {}, "the canvases: drawn ones without `drawn`"),
  labelled: optional(array(object({ label: string(), kind: oneOf(["point", "curve"] as const), pixel: point2("the point, or the curve's middle, in pixels") }))),
  unlabelled: optional(array(string(), {}, "ids outside the picture or with no room for their pill")),
  images: array(object({ mimeType: string(), data: string("the PNG in base64") }), { min: 1, max: 1 }),
});

export type SketchPictureParams = Infer<typeof params>;
export type SketchPictureResult = Infer<typeof result>;

export const sketchPicture = defineCommand({
  id: ID,
  own: true,
  effects: "read-only",
  summary:
    "A picture of one sketch plane, square to it at a fixed scale, so pixels convert to sketch mm: the canvases (reference images) on the plane at full opacity, a mm grid, the curves and points, and their ids; a region in mm zooms in.",
  params,
  result,
  supported: ["sketch (a step id or name; default the open sketch)", "region {min, max} in mm", "mm_per_px or size (the long side, 16 to 2048 pixels)", "layers: image, grid, sketch, ids"],
  rejected: ["mm_per_px and size together (one sets the scale)", "a picture over 2048 pixels a side (ask a smaller region or a coarser mm_per_px)", "a perspective or a 3D view (screenshot draws the model)"],
  check: (p) => {
    if (p.mm_per_px !== undefined && p.size !== undefined) return badParams(ID, "/size", "absent when mm_per_px is given: one sets the scale", p.size);
    if (p.region && !(p.region.max[0] > p.region.min[0] && p.region.max[1] > p.region.min[1])) return badParams(ID, "/region", "a region whose max is above and to the right of its min", p.region);
    return null;
  },
  read: (p, doc) => {
    const sketchId = p.sketch!;
    const state = doc.state.sketches.get(sketchId);
    if (!state) return fail(badParams(ID, "/sketch", "a sketch on the path", sketchId));
    const sk = sketchView(state);
    const views = canvasViews(doc.state.canvases.values(), (id) => {
      const s = doc.state.sketches.get(id);
      return s ? { frame: s.frame, model: s.model, name: id } : undefined;
    });
    const placed = views.map((c) => placeCanvas(c, state.frame));
    const region = p.region ?? defaultRegion(sk, placed);
    const framed = frameRegion(region, p.mm_per_px ?? null, p.size ?? DEFAULT_SIZE);
    if (!framed)
      return fail({
        ...badParams(ID, p.mm_per_px !== undefined ? "/mm_per_px" : "/region", `a picture at most ${MAX_SIZE} pixels a side`, p.mm_per_px ?? region),
        recovery: "ask a smaller region, or a larger mm_per_px",
      });
    const layers = new Set<Layer>(p.layers ?? DEFAULT_LAYERS);
    const unreadable = new Map<string, string>();
    const pictures = (id: string): Picture | null => {
      const view = views.find((v) => v.id === id)!;
      const bytes = doc.assets.get(view.asset);
      if (!bytes) {
        unreadable.set(id, `its image ${view.asset} is not in the design`);
        return null;
      }
      const pic = decodeReference(bytes);
      if (!pic.ok) {
        unreadable.set(id, pic.what);
        return null;
      }
      return pic.value;
    };
    const drawn = drawSketchPicture(sk, framed, layers, placed, pictures);
    const [mx, my] = drawn.region.min, top = drawn.region.max[1];
    const r = (v: number) => Number(v.toPrecision(12));
    return ok({
      sketch: sketchId,
      width: drawn.width,
      height: drawn.height,
      mm_per_px: r(drawn.mmPerPx),
      region: { min: [r(mx), r(my)] as const, max: [r(drawn.region.max[0]), r(top)] as const },
      pixel_to_sketch: `x = ${r(mx)} + (px + 0.5) * ${r(drawn.mmPerPx)}, y = ${r(top)} - (py + 0.5) * ${r(drawn.mmPerPx)} (px right, py down from the top-left pixel)`,
      grid: drawn.grid,
      canvases: placed.map((c) => ({ canvas: c.id, name: c.name, ...(c.why ? { drawn: c.why } : unreadable.has(c.id) ? { drawn: `unreadable: ${unreadable.get(c.id)}` } : !layers.has("image") ? { drawn: "the image layer is off" } : {}) })),
      ...(layers.has("ids") ? { labelled: drawn.labelled.map((l) => ({ ...l })), unlabelled: [...drawn.unlabelled] } : {}),
      images: [{ mimeType: "image/png", data: toBase64(encodePng(drawn.rgba, drawn.width, drawn.height)) }],
    });
  },
});
