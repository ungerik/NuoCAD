// Which points a profile's loop holds (src/sketch/profiles.ts insideLoop), on the exact arcs: a polyline of one lies up to
// 0.01 mm off it, more than the sliver a hole leaves where it only just reaches over an edge.

import { describe, expect, it } from "vitest";
import { insideLoop, type ProfileLoop } from "../src/sketch/profiles.js";
import type { Vec2 } from "../src/kernel/types.js";

const at = (r: number, deg: number, c: Vec2 = [0, 0]): Vec2 => [c[0] + r * Math.cos((deg * Math.PI) / 180), c[1] + r * Math.sin((deg * Math.PI) / 180)];
const arc = (r: number, a: number, b: number, ccw: boolean) => ({ kind: "arc" as const, curveId: `a${a}`, center: [0, 0] as Vec2, from: at(r, a), to: at(r, b), ccw });
const line = (from: Vec2, to: Vec2) => ({ kind: "line" as const, curveId: "l", from, to });
const loop = (...segments: unknown[]) => ({ segments }) as unknown as ProfileLoop;

describe("insideLoop", () => {
  it("holds a point a hair inside a circle and not one a hair outside, all round", () => {
    for (const l of [loop({ kind: "circle", curveId: "c", center: [0, 0], r: 4 }), loop(arc(4, 10, 200, true), arc(4, 200, 370, true)), loop(arc(4, 10, 200, false), arc(4, 200, 10, false))]) {
      const holds = insideLoop(l);
      for (let deg = 0; deg < 360; deg += 7.5) {
        expect(holds(at(4 - 1e-6, deg)), `in ${deg}`).toBe(true);
        expect(holds(at(4 + 1e-6, deg)), `out ${deg}`).toBe(false);
      }
      expect(holds([0, 0])).toBe(true);
    }
  });

  it("tells the two sides of a slice's chord, for less and more than half a circle", () => {
    for (const [a, b] of [[-60, 60], [60, 300], [20, 50], [100, 101], [-90, 90], [45, 405 - 1]] as const) {
      const holds = insideLoop(loop(arc(4, a, b, true), line(at(4, b), at(4, a))));
      const mid = (a + b) / 2, chord = 4 * Math.cos(((b - a) / 2) * (Math.PI / 180));
      expect(holds(at(4 - 1e-6, mid)), `${a} to ${b}`).toBe(true);
      expect(holds(at(chord + 1e-6, mid))).toBe(true);
      expect(holds(at(chord - 1e-6, mid))).toBe(false);
      expect(holds(at(4 + 1e-6, mid))).toBe(false);
    }
  });
});
