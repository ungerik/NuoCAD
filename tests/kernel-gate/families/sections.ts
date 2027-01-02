// Sections and outlines: the sixth family of step KM2 (solids.ts says of which plan).

import type { FAMILIES } from "../../../src/kernel/generated/api.js";
import type { Rules } from "../compare.js";
import { CURVE, PIECE } from "./solids.js";

type Family = (typeof FAMILIES)["sections"][number];

export const SECTIONS: Rules<Family> = {
  section: (c, a, b) => c.like("the curves", a, b, CURVE),
  sectionPieces: (c, a, b) => c.like("the curves", a, b, PIECE),
  sectionRegions: (c, a, b) => c.like("the regions", a, b, { area_mm2: "relative", holes: "exact" }),
  silhouette: (c, a, b) => c.like("the curves", a, b, CURVE),
};
