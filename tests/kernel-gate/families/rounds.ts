// Rounds, bevels, walls and offsets: the second family of step KM2 (solids.ts says of which plan).

import type { FAMILIES } from "../../../src/kernel/generated/api.js";
import { made, type Rules } from "../compare.js";

type Family = (typeof FAMILIES)["rounds"][number];

export const ROUNDS: Rules<Family> = {
  fillet: made,
  fullRound: (c, a, b) => {
    made(c, a, b);
    c.mm("the radius", a.radius, b.radius);
  },
  chamfer: (c, a, b) => {
    made(c, a, b);
    c.exact("the notices", a.notices, b.notices);
  },
  shell: (c, a, b) => {
    made(c, a, b);
    c.exact("solids", a.pieces, b.pieces);
  },
  draftFaces: made,
  offsetFaces: made,
  thicken: made,
};
