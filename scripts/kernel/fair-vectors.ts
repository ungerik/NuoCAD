// Writes kernel/geom/vectors/fair.json: control nets with what src/kernel/fair.ts makes of them. The commands go on using
// that file while the kernel module fairs in Rust (kernel/geom/src/fair.rs), and both are held to these numbers:
// tests/fair.test.ts and the Rust tests read them. After a meant change to the fairing, run
//
//   bun scripts/kernel/fair-vectors.ts

import { writeFileSync } from "node:fs";
import { fairNet, type ControlNet, type FairOptions } from "../../src/kernel/fair.js";
import type { Vec3 } from "../../src/kernel/types.js";

/** A clamped knot vector of `degree` whose inner knots stand unevenly. */
const knots = (degree: number, spans: number) => {
  const at = Array.from({ length: spans + 1 }, (_, i) => i + (i > 0 && i < spans ? 0.25 * Math.sin(3 * i) : 0)).map((x) => Math.round(x * 1024) / 1024);
  return [...Array<number>(degree).fill(at[0]!), ...at, ...Array<number>(degree).fill(at.at(-1)!)];
};
/** A gently curved net with rough heights, its numbers short enough to read. */
function net(degree: [number, number], spans: [number, number]): ControlNet {
  const count: [number, number] = [degree[0] + spans[0], degree[1] + spans[1]];
  const points: Vec3[] = [];
  for (let j = 0; j < count[1]; j++)
    for (let i = 0; i < count[0]; i++) {
      const rough = Math.sin(12.9898 * i + 78.233 * j) * 2;
      points.push([10 * i + rough, 8 * j - rough / 2, 0.2 * i * i - 0.1 * i * j + 1.5 * rough].map((x) => Math.round(x * 1024) / 1024) as unknown as Vec3);
    }
  return { degree, knots: [knots(degree[0], spans[0]), knots(degree[1], spans[1])], count, points };
}
const options = (strength: number, iterations: number, keepEdges: boolean, tolerance: number): FairOptions => ({ strength, iterations, keepEdges, tolerance });

const CASES: [string, ControlNet, FairOptions][] = [
  ["a bicubic net in one full step and what is left", net([3, 3], [3, 4]), options(1, 4, false, 100)],
  ["a bicubic net at half strength with its tangents held", net([3, 3], [4, 4]), options(0.5, 12, true, 100)],
  ["a bicubic net that may move by a tenth", net([3, 3], [4, 3]), options(1, 6, false, 0.1)],
  ["a net of degree 8, as OCCT's fillings are", net([8, 8], [1, 2]), options(0.7, 6, true, 5)],
  ["a net of degree 5 by 2", net([5, 2], [2, 5]), options(1, 3, false, 100)],
  ["a curve, a net one row deep", { degree: [4, 0], knots: [knots(4, 5), [0, 1]], count: [9, 1], points: net([4, 1], [5, 1]).points.slice(0, 9) }, options(0.9, 5, false, 100)],
  ["a net whose edges hold all of it", net([3, 3], [1, 1]), options(1, 10, true, 1)],
];

const said = CASES.map(([name, n, o]) => JSON.stringify({ name, net: n, options: o, fair: fairNet(n, o) }));
writeFileSync(new URL("../../kernel/geom/vectors/fair.json", import.meta.url), `[\n${said.join(",\n")}\n]\n`);
