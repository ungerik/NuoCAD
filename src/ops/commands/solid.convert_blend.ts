// solid.convert_blend (upstream crates/engine/src/cmd/edit.rs at ca999a7d371d45aae4e5380d6d927442a1d949fd), several at once.
// What it does: ../agent/convertBlend.ts.

import { CONVERT_BLEND_COMMAND, MAX_ID_CHARS } from "../../log/document.js";
import { impactShape } from "../agent/impact.js";
import { defineCommand } from "../registry.js";
import { array, flag, integer, object, oneOf, openObject, optional, string, text, union, number } from "../schema.js";

const blend = oneOf(["fillet", "chamfer"]);

export const solidConvertBlend = defineCommand({
  id: CONVERT_BLEND_COMMAND,
  effects: "mutating",
  runs: "entry",
  summary: "Makes fillets chamfers, or chamfers fillets, where they stand: each keeps its id, name, place, edges and size with its expression, and later features stay on its faces.",
  params: object({
    features: array(text(MAX_ID_CHARS, "a fillet or a chamfer, by its step id or its name"), { min: 1, max: 1000 }, "the features to convert, as one change"),
    to: optional(oneOf(["fillet", "chamfer"], "what they become; default the other of the two each is")),
    allow_errors: optional(flag("make the change also where a feature then fails or a reference, joint or requirement no longer holds; default false")),
  }),
  logged: object({ steps: array(text(MAX_ID_CHARS), { min: 1, max: 1000 }), to: blend }),
  result: openObject({
    revision: integer("the design's revision after the change"),
    feature: string("the first one"),
    warnings: array(string(), {}, "what the steps warned of, and what of a chamfer a fillet has no word for"),
    converted: array(object({ feature: string(), name: string(), from: blend, to: blend, size: union([number(), string()], "a number or an expression", "a fillet's radius is the chamfer's distance, as it was written") })),
    impact: impactShape,
  }),
  supported: ["several features, some to one and some to the other when `to` is left out", "a size by an expression, which goes on following its parameters", "{all: step} for its edges"],
  rejected: ["a full round", "a chamfer by a distance and an angle or by two distances: NuoCAD's fillet has one radius (timeline.edit takes the second size away first)", "a size that does not fit as the other kind, unless allow_errors"],
});
