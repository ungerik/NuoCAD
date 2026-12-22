// BenchCAD's parts as tests: the core set, checked on every run (docs/plans/2026-12-21-benchcad-corpus.md, steps B1 and
// B2; how to add a case: tests/fixtures/benchcad/README.md). Each case's recording builds a part BenchCAD publishes as a
// STEP file, then edits it as BenchCAD's instruction says; tests/bench/checks.ts holds both to BenchCAD's files. The
// recordings are in tests/sessions/, so each also gets the recorded-session checks. The optional cases run with
// `scripts/test.sh --bench`.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { Body, GeometryKernel } from "../src/kernel/types.js";
import { PilotCadOps } from "../src/ops/cadops.js";
import type { ReplayState } from "../src/ops/replay.js";
import { casesIn, CORE, describeCase, describeScorer, FIXTURES, MAX_CORE, OPTIONAL, readCase } from "./bench/checks.js";
import { benchcadIou, exactIou, gridIou } from "./bench/score.js";
import { box, kernel, solver, type BoxOptions } from "./support.js";

describe("BenchCAD's core cases", () => {
  // Value: protects=parts NuoCAD did not design and their edits, exactly: volume, area, box, place, faces and edges
  // against BenchCAD's STEP files, and that an edit keeps every step building and every other face named;
  // fails_when=a command builds another shape than CadQuery does from the same dimensions, an amend or retract breaks a
  // later step, or a face loses its name; why_new=the recordings' golden files only hold what NuoCAD itself built;
  // seam=the project file → LogPlayer → GeometryKernel.readStep and boolean; no_claim=how an agent would edit the part (B4).
  for (const id of casesIn(CORE)) describeCase(CORE, id);
});

describe("the BenchCAD corpus", () => {
  // Value: protects=the corpus is whole and its core within the plan's limit: a folder, a recording and a line in
  // selection.md for every case; fails_when=a case is added or moved by halves; why_new=three places must agree;
  // seam=the files; no_claim=the seconds a case takes (`scripts/test.sh --bench --core` measures them).
  it("has a folder, a recording and a selection line for every case, and a core within its limit", () => {
    const core = casesIn(CORE), optional = casesIn(OPTIONAL);
    expect(core.length).toBeGreaterThan(0);
    expect(core.length, "the core is full: put the case in tests/bench/sessions/").toBeLessThanOrEqual(MAX_CORE);
    expect(core.filter((id) => optional.includes(id)), "a case is core or optional").toEqual([]);
    const folders = fs.readdirSync(FIXTURES, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
    expect(folders).toEqual([...core, ...optional].sort());
    const selection = fs.readFileSync(path.join(FIXTURES, "selection.md"), "utf8").split("\n");
    for (const id of folders) {
      expect(fs.readdirSync(path.join(FIXTURES, id)).sort(), id).toEqual(["case.json", "gt.py", "gt.step", "orig.py", "orig.step"]);
      const c = readCase(id);
      expect(c.record_id).toBe(id);
      expect(c.loosened === undefined || c.loosened.why.length > 0, `${id}: a looser check says why`).toBe(true);
      expect(selection.find((l) => l.startsWith(`| \`${id}\` |`)), "run scripts/benchcad-lift.py selection").toContain(core.includes(id) ? "| kept (core) |" : "| kept (optional) |");
    }
  });
});

describe("the BenchCAD scorer", () => {
  const boxOf = (o: BoxOptions): Body => {
    const ops = new PilotCadOps(kernel, solver);
    box(ops, { ...o, name: "B" });
    return (ops as unknown as { state: ReplayState }).state.bodies.get("B")!.body;
  };
  const cube = (x: number, size = 10) => boxOf({ p0: [x, 0], p1: [x + size, size], distance: size });

  // Value: protects=the three measures on cubes whose answers are arithmetic: moved by half its width a cube shares a third
  // of the volume the two cover; one twice as large is the same shape to BenchCAD and eight times it in place; two apart
  // score 0; fails_when=an IoU's formula, the sample points or the voxels' normalisation is wrong; why_new=the scorer is
  // new; seam=tests/bench/score.ts; no_claim=curved parts (the cases below).
  it("answers the arithmetic IoU of cubes", () => {
    const [a, half, big, apart] = [cube(0), cube(5), cube(0, 20), cube(30)];
    expect(exactIou(kernel, a, a).iou).toBeCloseTo(1, 9);
    expect(exactIou(kernel, a, half).iou).toBeCloseTo(1 / 3, 9);
    expect(exactIou(kernel, a, half).extra).toBeCloseTo(500, 6);
    expect(gridIou(kernel, a, half)).toBeCloseTo(1 / 3, 2);
    expect(exactIou(kernel, a, big).iou).toBeCloseTo(1 / 8, 9);
    // Corner on corner: the lines on the shared diagonal count like the others.
    expect(gridIou(kernel, a, big)).toBeCloseTo(1 / 8, 9);
    expect(benchcadIou(kernel, a, big)).toBe(1);
    expect(exactIou(kernel, a, apart).iou).toBe(0);
    expect(gridIou(kernel, a, apart)).toBe(0);
  });

  // Value: protects=a wrong boolean is an error, not a score: OCCT answers an empty intersection for some parts that
  // overlap (BenchCAD's bolt with and without a slot); fails_when=exactIou believes the booleans alone; why_new=found on
  // BenchCAD's records, 2026-12-22; seam=exactIou over a kernel whose booleans see no overlap; no_claim=which parts OCCT
  // fails on.
  it("refuses an IoU the sample points contradict", () => {
    // The intersection empty and the cuts taking nothing away: in agreement with each other, and wrong.
    const blind = Object.create(kernel) as GeometryKernel;
    blind.boolean = (operation, target) => ({ body: operation === "intersect" ? null : target.body, topology: { faces: [], edges: [], vertices: [] }, pieces: 1 });
    expect(() => exactIou(blind, cube(0), cube(5))).toThrow(/the booleans are wrong/);
  });

  // Value: protects=the scorer reads BenchCAD's files as BenchCAD does: its voxel IoU, re-implemented, gives the records'
  // own `iou`; fails_when=a STEP read scales or moves a part, or the voxels depart from BenchCAD's; why_new=the plan's
  // cross-check of the scorer; seam=readReference and benchcadIou; no_claim=the other cases (`--bench` checks each it runs).
  for (const id of ["topup_knob_hex_socket", "t2med_dovetail_slide"]) describeScorer(id);
});
