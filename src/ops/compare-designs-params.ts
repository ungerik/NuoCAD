// The params and the sentence of inspect.compare_designs, apart from the command (commands/inspect.compare_designs.ts):
// own-commands.ts places it in the toolbar, and the app's page must not load the comparison with them.

import { flag, integer, nullable, number, object, optional, text, type Schema } from "./schema.js";

/** Surfaces closer than this (mm) are the same unless a call says otherwise: inspect.compare's. */
export const DEFAULT_TOLERANCE = 0.01;
export const COMPARE_DESIGNS_SUMMARY = "Compares two designs, each a file or a revision of the open one: which bodies were added, removed or changed (renamed, joined and split ones recognised by the steps that made them), and which steps differ.";

const tolerance: Schema<number> = {
  ...number(),
  check: (v, at) => (typeof v === "number" && v >= 0.001 && v <= 10 ? null : { pointer: at, expected: "a number from 0.001 to 10", got: v }),
  json: () => ({ type: "number", minimum: 0.001, maximum: 10, description: `mm (default ${DEFAULT_TOLERANCE}): surfaces closer than this are the same` }),
};
const side = (which: string) =>
  object(
    {
      file: optional(nullable(text(4096, "a design file (.nuocad): its path below the folder nuocad-mcp serves, or a design asset's name; absent: the open design"))),
      revision: optional(nullable(integer("the design as it was at this revision (get_history lists the open design's; 0 is empty); absent: as it is now, or as the file was saved"))),
    },
    which,
  );

export const COMPARE_DESIGNS_PARAMS = object({
  a: side("the first design, the older one: `{file}`, `{revision}` or both; `{}` is the open design now"),
  b: optional(nullable(side("the second design, the newer one; absent: the open design now"))),
  tolerance: optional(nullable(tolerance)),
  evidence: optional(nullable(flag("the differing surfaces as triangles in `pieces`, for a view to draw; large"))),
});
