// What an analysis gives a picture to draw (screenshot's `analysis` and `paint`, src/view/paint.ts): bodies and faces in a
// colour, and lines and points in the design's space. Data of one picture: nothing of it is kept in the design.

import { array, integer, object, optional, point3, string, type Infer } from "../schema.js";

export const paintEntry = object({
  color: string("#rrggbb"),
  means: string("what the colour says"),
  bodies: optional(array(string("a world body"))),
  faces: optional(array(object({ body: string("its world body"), index: integer("its place in the body's order") }))),
  lines: optional(array(array(point3("mm")), {}, "lines in the design's space, each a row of points")),
  points: optional(array(point3("mm"))),
});
export const paintResult = optional(array(paintEntry, {}, "with `paint`: what a picture draws of it (screenshot's `paint`)"));
export type PaintRow = Infer<typeof paintEntry>;

/** Hues far apart, one a group, the same on a dark ground and for who does not tell red from green (Okabe and Ito's set,
 *  lightened), then the same again darker. */
const HUES = ["#56b4e9", "#e69f00", "#00b48c", "#f0e442", "#cc79a7", "#d55e00", "#4f8cc9", "#b9b9b9", "#9fd67a", "#a68ae0"];
export function hue(k: number): string {
  const base = HUES[k % HUES.length]!, round = Math.floor(k / HUES.length) % 4;
  return round === 0 ? base : `#${[1, 3, 5].map((i) => Math.round(parseInt(base.slice(i, i + 2), 16) * (1 - 0.18 * round)).toString(16).padStart(2, "0")).join("")}`;
}
