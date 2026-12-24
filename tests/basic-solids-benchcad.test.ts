// Two parts of the BenchCAD corpus built again from solid.box and solid.cylinder, where their own recordings sketch and
// extrude (tests/fixtures/benchcad/README.md): held to the same BenchCAD files, before and after the same edit, so what a
// basic solid measures is what the sketched solid does. The recordings are tests/sessions/basic-solids-<part>; they are no
// cases of their own, so the core set keeps its count.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { CallsFile } from "../src/runtime/record.js";
import { build, CORE, expectReference, readCase, recordingOf } from "./bench/checks.js";
import { load } from "./sessions-recorded.js";

describe("BenchCAD's parts from basic solids", () => {
  for (const [part, id, edit] of [
    ["battery-holder", "battery_holder_cylinder_radius_f130", 4],
    ["table", "t2med_table", 7],
  ] as const) {
    it(`${id} measures what its sketched recording does, before and after the edit`, () => {
      const file = path.join(CORE, `basic-solids-${part}.nuocad`);
      const sketched = load(recordingOf(CORE, id)).golden.entries;
      const { calls } = JSON.parse(fs.readFileSync(path.join(CORE, `benchcad-${id}.calls.json`), "utf8")) as CallsFile;
      // One entry per call that lands: the original's last entry is the one before the edit's first.
      const landed = calls.slice(0, readCase(id).edit_from!).filter((c) => "call" in c && c.refused === undefined).length;
      for (const [which, mine, theirs] of [
        ["orig", build(file, { upTo: edit }), sketched[landed - 1]!],
        ["gt", build(file), sketched.at(-1)!],
      ] as const) {
        expect(mine.state.steps.filter((s) => s.status !== "ok"), which).toEqual([]);
        expectReference(id, which, mine);
        const a = mine.state.bodies[0]!.measures, b = theirs.fingerprint.bodies[0]!;
        expect(a.volume_mm3! / b.volume!).toBeCloseTo(1, 10);
        expect(a.area_mm2 / b.area).toBeCloseTo(1, 10);
        [...a.bbox.min, ...a.bbox.max].forEach((x, i) => expect(x).toBeCloseTo(b.bbox[i]!, 6));
      }
    });
  }
});
