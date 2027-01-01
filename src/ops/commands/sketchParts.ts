// What the definitions of the commands on a sketch share (sketchEdits.ts, sketchShapes.ts): the sketch they work on and
// what each answers.

import { array, integer, openObject, optional, point2, sketchRef, string, text, union } from "../schema.js";

export const sketch = optional(sketchRef("the sketch being edited, or with none open a finished one, by step id or name, which is opened and finished again around the edit (default: the sketch being edited)"));
export const revision = integer("the design's revision after the change");
const feature = string("the step's id");
export const ids = (description: string) => array(text(), {}, description);
const created = openObject({ points: ids("new points"), curves: ids("new curves"), constraints: ids("new constraints"), dimensions: ids("those of them that are dimensions") }, "what the step added, by id");
/** What a sketch edit answers beside its own keys. */
export const made = { revision, feature, created };

export const place = union([point2(), text()], "[x, y] in mm, or a point by id (`l1.end`, `p3`)", "[x, y] in mm, or a point of the sketch by id (`l1.end`, `p3`), which the curve then shares");
