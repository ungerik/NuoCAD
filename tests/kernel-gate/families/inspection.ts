// Exact measuring of edges and faces (docs/plans/2027-01-01-agent-cad-commands.md).

import type { FAMILIES } from "../../../src/kernel/generated/api.js";
import type { Rules } from "../compare.js";

type Family = (typeof FAMILIES)["inspection"][number];

export const INSPECTION: Rules<Family> = {
  edgeShapes: (c, a, b) => c.like("the edges", a, b, { faces: "exact", direction: "relative" }),
  faceForms: (c, a, b) => c.like("the faces", a, b, { area: "relative", normal: "relative", direction: "relative", domain: "relative", halfAngle: "relative", net: "exact", count: "exact", loops: "exact", edges: "exact", seams: "exact", vertices: "exact" }),
  sampleFaces: (c, a, b) => c.like("the places", a, b, { normal: "relative", bends: "relative" }),
  // How a spline is split into patches hangs on its knots alone; where a round surface's x points is the kernel's own affair.
  faceNets: (c, a, b) => c.like("the patches", a, b, { weights: "relative", x: "relative", y: "relative", axis: "relative", domain: "relative", degree: "exact", edge: "exact", start: "relative", end: "relative", u: "relative", v: "relative", from: "relative", to: "relative" }),
  tightest: (c, a, b) => c.like("the bends", a, b),
  seams: (c, a, b) => c.like("the seams", a, b, { faces: "exact", angle: "relative", share: "relative" }),
  rays: (c, a, b) => c.like("the hits", a, b, { face: "exact" }),
  crossings: (c, a, b) => c.like("the curves", a, b, { weights: "relative", x: "relative", y: "relative", start: "relative", end: "relative" }),
  projectOnto: (c, a, b) => c.like("the curves", a, b, { weights: "relative", x: "relative", y: "relative", start: "relative", end: "relative" }),
};
