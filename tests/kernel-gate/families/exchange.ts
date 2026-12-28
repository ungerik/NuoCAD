// STEP files, and solids from meshes: the fifth family of step KM2 (solids.ts says of which plan).

import type { FAMILIES } from "../../../src/kernel/generated/api.js";
import { made, type Comparison, type Rules } from "../compare.js";

type Family = (typeof FAMILIES)["exchange"][number];

/** Two STEP files, line by line but for their headers, which hold the time they were written and are replaced by the
 *  caller (src/ops/step.ts), and for the number OCCT gives a placed part, which it counts for as long as it runs. */
function step(c: Comparison, a: string, b: string): void {
  const data = (text: string) => text.slice(Math.max(0, text.indexOf("DATA;"))).replace(/(NEXT_ASSEMBLY_USAGE_OCCURRENCE\(')\d+'/g, "$1'").split(/\r?\n/);
  const x = data(a), y = data(b), at = x.findIndex((l, i) => l !== y[i]);
  c.exact("whether it is a STEP file", a.startsWith("ISO-10303-21;"), b.startsWith("ISO-10303-21;"));
  c.exact("lines of the file's data", x.length, y.length);
  if (at >= 0) c.exact(`line ${at + 1} of the file's data`, x[at], y[at]);
}

export const EXCHANGE: Rules<Family> = {
  readStep: (c, a, b) => {
    c.exact("faces, edges and points in no body", a.leftOut, b.leftOut);
    if (!c.exact("bodies read", a.shapes.length, b.shapes.length)) return;
    a.shapes.forEach((x, i) => {
      const y = b.shapes[i]!;
      made(c, x, y);
      c.exact(`body ${i}, solid, valid, its entity`, [x.solid, x.valid, x.entity], [y.solid, y.valid, y.entity]);
      // A row-major 3×4 matrix: how it is turned, and in its last column how far it is moved.
      const column = (m: readonly number[], moved: boolean) => m.filter((_, k) => (k % 4 === 3) === moved);
      if (x.location && y.location) {
        c.relative(`body ${i}, how the file turns it`, column(x.location, false), column(y.location, false));
        c.mm(`body ${i}, where the file moves it`, column(x.location, true), column(y.location, true));
      }
      else c.exact(`body ${i}, whether the file places it`, !!x.location, !!y.location);
    });
  },
  writeStep: step,
  writeStepAssembly: step,
  meshToSolid: made,
};
