// Changing a finished body (docs/plans/2027-01-01-agent-cad-commands.md).

import type { FAMILIES } from "../../../src/kernel/generated/api.js";
import { made, type Rules } from "../compare.js";

type Family = (typeof FAMILIES)["edits"][number];

export const EDITS: Rules<Family> = {
  scale: () => undefined,
  removeFaces: made,
  moveFaces: made,
  splitFaces: made,
  carryBody: made,
  repair: (c, a, b) => {
    made(c, a, b);
    c.like("the report", a.report, b.report, { faulty: "exact", faces: "exact", open: "exact", patched: "exact", volume: "relative" });
  },
};
