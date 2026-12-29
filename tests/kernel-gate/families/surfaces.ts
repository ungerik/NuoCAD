// Surface bodies, and the split, which takes them as tools: the fourth family of step KM2 (solids.ts says of which plan).

import type { FAMILIES } from "../../../src/kernel/generated/api.js";
import { made, type Rules } from "../compare.js";

type Family = (typeof FAMILIES)["surfaces"][number];

export const SURFACES: Rules<Family> = {
  extrudeSheet: made,
  revolveSheet: made,
  sweepSheet: made,
  loftSheet: made,
  stitch: (c, a, b) => {
    made(c, a, b);
    c.exact("open edges, seams", [a.open, a.seams], [b.open, b.seams]);
  },
  unstitch: (c, a, b) => {
    c.fields("the result", a, b);
    made(c, a.taken, b.taken);
    if (a.rest && b.rest) made(c, a.rest, b.rest);
    else c.exact("whether anything is left", !!a.rest, !!b.rest);
  },
  reverseFaces: made,
  patchRegions: made,
  patchEdges: made,
  trim: made,
  split: (c, a, b) => c.like("the pieces", a, b, { had: "exact", size: "relative" }),
  joinLumps: made,
  untrim: made,
  extend: (c, a, b) => {
    made(c, a, b);
    c.exact("what it meets", a.meets, b.meets);
  },
  ruled: made,
  blend: made,
  boundaryLoop: made,
  boundaryNetwork: (c, a, b) => {
    made(c, a, b);
    c.exact("the curve it misses", a.off, b.off);
  },
  surfaceCorner: made,
  matchSurface: made,
  fairFaces: (c, a, b) => {
    made(c, a, b);
    c.like("the report", a.report, b.report, { steps: "exact", energyBefore: "relative", energyAfter: "relative", energyTrace: "relative" });
  },
};
