// STEP files, and solids from meshes: the fifth family of step KM2 (solids.ts says of which plan).

import type { FAMILIES } from "../../../src/kernel/generated/api.js";
import { made, type Comparison, type Rules } from "../compare.js";
import { stepData } from "../step-colours.js";

type Family = (typeof FAMILIES)["exchange"][number];

/** The data of a STEP file without its header, which holds the time it was written and is replaced by the caller
 *  (src/ops/step.ts), and without the number OCCT gives a placed part, which it counts for as long as it runs. */
const data = (text: string): string => text.slice(Math.max(0, text.indexOf("DATA;"))).replace(/(NEXT_ASSEMBLY_USAGE_OCCURRENCE\(')\d+'/g, "$1'");

function sameLines(c: Comparison, x: readonly string[], y: readonly string[]): void {
  const at = x.findIndex((l, i) => l !== y[i]);
  c.exact("lines of the file's data", x.length, y.length);
  if (at >= 0) c.exact(`line ${at + 1} of the file's data`, x[at], y[at]);
}

const isStep = (c: Comparison, a: string, b: string) => c.exact("whether it is a STEP file", a.startsWith("ISO-10303-21;"), b.startsWith("ISO-10303-21;"));

/** Two STEP files of one part, line by line. */
function step(c: Comparison, a: string, b: string): void {
  isStep(c, a, b);
  sameLines(c, data(a).split(/\r?\n/), data(b).split(/\r?\n/));
}

/** Two STEP files of an assembly: line by line too, but for the order of the blocks that colour its parts. */
function assembly(c: Comparison, a: string, b: string): void {
  isStep(c, a, b);
  const x = stepData(data(a)), y = stepData(data(b));
  sameLines(c, x.lines, y.lines);
  /** `all` without one of each of `those`. */
  const without = (all: readonly string[], those: readonly string[]): string[] => {
    const left = [...all];
    for (const s of those) if (left.includes(s)) left.splice(left.indexOf(s), 1);
    return left;
  };
  c.exact("the parts' colours that the other file has not", without(x.colours, y.colours), without(y.colours, x.colours));
  c.exact("what stands behind the colours", x.others, y.others);
  c.exact("entities from the colours on", x.entities, y.entities);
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
  writeStepAssembly: assembly,
  meshToSolid: made,
};
