// inspect.compare_picture (upstream crates/engine/src/cmd/compare_picture.rs at b01cd9515700fedc2f2bc2051b472dc93859d65e, MIT OR Apache-2.0, taken
// under MIT; see NOTICE and ATTRIBUTION.md): the model's outline (inspect.silhouette) against the part in a reference
// picture, as an overlap score and the model's edges against the picture's in mm at nine stations a side
// (docs/plans/2026-12-18-agent-views.md, V5). The work is in ../comparePicture.ts.
//
// Where NuoCAD differs:
// - The core reads no files: `reference` names a canvas (its canvas.insert step id or its name) or an image asset of the
//   design (`assets/<sha256>.png|jpg`, as asset.add and canvas.insert name them). The read tool of a
//   server that reads files (nuocad-mcp) puts a file named there into the assets first, as it does for canvas.insert;
//   upstream has a compare_picture tool of its own.
// - `overlay: true` answers the overlay picture in `images` (a PNG in base64, which the MCP tools show as an image);
//   upstream's `overlay` is a .png path to write.
// - The camera takes degrees and `bodies` defaults to every body (inspect.silhouette says why).

import { CANVAS_ASSET } from "../canvas.js";
import { clip, fail, LISTED_CANDIDATES, ok } from "../errors.js";
import { defineCommand } from "../registry.js";
import { array, flag, integer, nullable, number, object, oneOf, optional, point2, string, text, type Infer } from "../schema.js";
import { toBase64 } from "../stl.js";
import { bestOverlap, cropPicture, decodeReference, edgeOffsets, fillHoles, findPart, fitModel, overlayPng, partFromBox, resample, STATIONS, type Fit } from "../comparePicture.js";
import { round4 } from "../silhouette.js";
import { outlineOf, outlineParams, refused } from "./inspect.silhouette.js";

const ID = "inspect.compare_picture";

const crop = (unit: string) => optional(array(number(), { min: 4, max: 4 }, `[x, y, w, h] ${unit}: one view taken off a board`));

const params = object({
  reference: text(1000, "the picture to match: a canvas (its canvas.insert step id or its name) or an image asset of the design (assets/<sha256>.png or .jpg, as asset.add names it); a PNG or JPEG"),
  ...outlineParams,
  crop_px: crop("in pixels of the picture"),
  crop_fraction: crop("as fractions 0..1 of the picture"),
  part_fills_crop: optional(flag("true: the crop box is the part itself and no background search runs, for a crop that tightly frames it (default false)")),
  fit: optional(oneOf(["width", "height", "both"] as const, "the dimension the one uniform scale comes from (default width); both scales by width and reports aspect_mismatch")),
  overlay: optional(nullable(flag("true: answer the overlay picture (model red, picture blue) in images; default false"))),
});

const edges = array(nullable(number()), { min: STATIONS, max: STATIONS });

const result = object({
  overlap: number("the model's outline over the picture's part, intersection over union, 0..1"),
  stations: integer("stations per side (9)"),
  edges: object(
    { top: edges, bottom: edges, left: edges, right: edges },
    "the model's edge against the picture's in mm at each station along that side: positive where the model reaches past the picture, null where a station misses one of the two",
  ),
  fit: oneOf(["width", "height", "both"] as const),
  aspect_mismatch: number("the picture's width over height, over the model's: 1 when the shapes agree"),
  mm_per_px: object({ x: number(), y: number() }, "the model's mm per picture pixel"),
  model: object({ width: integer(), height: integer(), box_mm: array(point2(), { min: 2, max: 2 }), bodies: integer() }, "the outline: its mask size, its view-plane box in mm, how many bodies"),
  picture: object({ width: integer(), height: integer(), source: string("the reference as given") }, "the part found, framed (and fitted into the 1024 px comparison grid)"),
  images: optional(array(object({ mimeType: string(), data: string("the PNG in base64") }), {}, "with overlay: the overlay picture, model red over picture blue")),
});

export type ComparePictureParams = Infer<typeof params>;
export type ComparedPicture = Infer<typeof result>;

export const inspectComparePicture = defineCommand({
  id: ID,
  effects: "read-only",
  summary: "Compare the model's outline with the part in a reference picture (a concept render, a photo, one view off a board): the overlap (0..1) and the model's top, bottom, left and right edges against the picture's in mm at nine stations. Outline only: holes are not compared, both the picture's and the model's are filled.",
  params,
  result,
  supported: [
    "reference: a canvas (id or name) or an image asset of the design, PNG or JPEG, turned upright by its EXIF orientation",
    "view, camera, bodies, rows (as inspect.silhouette)",
    "crop_px, crop_fraction, part_fills_crop",
    "fit width, height, both",
    "overlay: true answers the overlay PNG in images",
  ],
  rejected: ["reference as a file path to the command itself (NuoCAD's core reads no files; the read tool of a server that reads files, nuocad-mcp, takes one and passes it on as an asset)", "overlay as a path to write (the picture comes back in images)"],
  read: (p, doc) => {
    // The picture side first: a reference that names nothing is the likelier mistake.
    const refShown = clip(p.reference);
    let bytes: Uint8Array | undefined;
    if (CANVAS_ASSET.test(p.reference)) {
      bytes = doc.assets.get(p.reference);
      if (!bytes) return fail(refused(ID, "/reference", `the design holds no image ${refShown}: put it in with asset.add, or name a canvas`, "an image asset held by the design, or a canvas", p.reference));
    } else {
      const canvas = doc.state.canvases.get(p.reference) ?? [...doc.state.canvases.values()].find((c) => c.name === p.reference);
      if (!canvas) {
        const allNames = [...doc.state.canvases.values()].map((c) => `${c.id} (${c.name})`);
        const listed = allNames.length > LISTED_CANDIDATES ? `${allNames.slice(0, LISTED_CANDIDATES).join(", ")} (and ${allNames.length - LISTED_CANDIDATES} more)` : allNames.join(", ") || "none";
        return fail(refused(ID, "/reference", `\`reference\` names a canvas (its id or name; the design has ${listed}) or an image asset (assets/<sha256>.png or .jpg); a file is read only by the read tool of a server that reads files`, "a canvas id/name or an image asset", p.reference));
      }
      bytes = doc.assets.get(canvas.asset);
      if (!bytes) return fail(refused(ID, "/reference", `the design does not hold ${clip(canvas.name)}'s image (${canvas.asset}): open the file with its assets, or insert the image again`, "a canvas whose image asset is loaded", p.reference));
    }
    const decoded = decodeReference(bytes);
    if (!decoded.ok) return fail(refused(ID, "/reference", `${refShown}: ${decoded.what}`, "a valid PNG or JPEG within the size limits", p.reference));
    const cropped = cropPicture(decoded.value, p.crop_px, p.crop_fraction);
    if (!cropped.ok) return fail(refused(ID, p.crop_px ? "/crop_px" : "/crop_fraction", cropped.what, "a valid crop box within the picture", p.crop_px ?? p.crop_fraction));
    const part = p.part_fills_crop ? partFromBox(cropped.value) : findPart(cropped.value);
    if (!part.ok) return fail(refused(ID, "/reference", p.part_fills_crop ? `the crop cannot be the part: ${part.what}` : `no part found in the picture: ${part.what}`, "a picture holding a visible part", p.reference));
    const picture = part.value;

    // The model side: the outline, fitted to the picture's scale, its holes filled, slid to the best overlap.
    const outlined = outlineOf(ID, p, doc);
    if (!outlined.ok) return outlined;
    const model = outlined.value;
    const fit: Fit = p.fit ?? "width";
    const fitted = fitModel(model, picture.width, picture.height, fit);
    const scaled = resample({ width: model.width, height: model.height, mask: model.mask }, fitted.width, fitted.height);
    fillHoles(scaled);
    const best = bestOverlap(scaled, picture);
    const [mx, my] = fitted.mmPerPx;
    const out: ComparedPicture = {
      overlap: round4(best.overlap),
      stations: STATIONS,
      edges: {
        top: edgeOffsets(scaled, best.dx, best.dy, picture, "top", my),
        bottom: edgeOffsets(scaled, best.dx, best.dy, picture, "bottom", my),
        left: edgeOffsets(scaled, best.dx, best.dy, picture, "left", mx),
        right: edgeOffsets(scaled, best.dx, best.dy, picture, "right", mx),
      },
      fit,
      aspect_mismatch: round4((picture.width * fitted.height) / (picture.height * fitted.width)),
      mm_per_px: { x: round4(mx), y: round4(my) },
      model: { width: model.width, height: model.height, box_mm: [[round4(model.lo[0]), round4(model.lo[1])], [round4(model.hi[0]), round4(model.hi[1])]], bodies: model.bodies },
      picture: { width: picture.width, height: picture.height, source: p.reference },
      ...(p.overlay ? { images: [{ mimeType: "image/png", data: toBase64(overlayPng(picture, scaled, best.dx, best.dy)) }] } : {}),
    };
    return ok(out);
  },
});
