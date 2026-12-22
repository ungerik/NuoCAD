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
import { benchcadIou, exactIou, gridIou, readReference } from "./bench/score.js";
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
    // The intersection hands back its target, as if the two were one: the sample points send it to the cuts.
    const same = Object.create(kernel) as GeometryKernel;
    same.boolean = (operation, target, tools) => (operation === "intersect" ? { body: target.body, topology: { faces: [], edges: [], vertices: [] }, pieces: 1 } : kernel.boolean(operation, target, tools));
    expect(exactIou(same, cube(0), cube(5)).iou).toBeCloseTo(1 / 3, 9);
    // Two parts of equal volume, area, box and face count, 2% apart: a 1 mm square hole moved by 2 mm.
    const holed = (x: number) => kernel.boolean("cut", { body: cube(0), faceRoles: [] }, [{ body: boxOf({ p0: [x, 4], p1: [x + 1, 5], distance: 10 }), faceRoles: [] }]).body!;
    expect(exactIou(same, holed(3), holed(5)).iou).toBeCloseTo(980 / 1000, 9);
  });

  // Value: protects=booleans that fail or contradict each other are an error, not a score, and two that agree carry the
  // one that fails; fails_when=a single answer is believed, or a failed intersection counts as an empty one;
  // why_new=the booleans above agree with each other; seam=exactIou over a kernel with chosen booleans; no_claim=which
  // parts OCCT fails on.
  it("believes two booleans that agree, never one alone", () => {
    const failing = (fails: (operation: string) => boolean) => {
      const k = Object.create(kernel) as GeometryKernel;
      k.boolean = (operation, target, tools) => {
        if (fails(operation)) throw new Error("the kernel failed");
        return kernel.boolean(operation, target, tools);
      };
      return k;
    };
    const [a, half] = [cube(0), cube(5)];
    expect(exactIou(failing((o) => o === "intersect"), a, half).iou).toBeCloseTo(1 / 3, 9);
    expect(() => exactIou(failing((o) => o === "cut"), a, half)).toThrow(/disagree on the volume in common \([\d.]+ mm³\); by sample points the IoU is 0\.33/);
    expect(() => exactIou(failing(() => true), a, half)).toThrow(/all failed/);
  });

  // Value: protects=a reference is one closed solid or no reference: BenchCAD's image records hold some that are not;
  // fails_when=the count or the closed check goes, and a case passes against half a part; why_new=the corpus's own files
  // are all valid; seam=readReference over a kernel with a chosen STEP read; no_claim=how the kernel reads a STEP file.
  it("refuses a file that is not one closed solid", () => {
    const reading = (count: number, leftOut: number, measured: object = {}) => {
      const k = Object.create(kernel) as GeometryKernel;
      const body = cube(0);
      k.readStep = () => ({ shapes: Array.from({ length: count }, () => ({ body })), leftOut }) as unknown as ReturnType<GeometryKernel["readStep"]>;
      k.measure = (b) => ({ ...kernel.measure(b), ...measured });
      return k;
    };
    const bytes = new Uint8Array();
    // A case may say its part is several solids: exactly so many, and apart (two in one place join to one).
    expect(() => readReference(reading(1, 0), bytes, 2)).toThrow(/1 bodies and 0 loose.*not 2 solids/);
    expect(() => readReference(reading(2, 0), bytes, 2)).toThrow(/2 solids join to 1/);
    expect(readReference(reading(1, 0), bytes).measures.volume_mm3).toBeCloseTo(1000, 6);
    expect(() => readReference(reading(2, 0), bytes)).toThrow(/2 bodies and 0 loose/);
    expect(() => readReference(reading(0, 3), bytes)).toThrow(/0 bodies and 3 loose/);
    expect(() => readReference(reading(1, 1), bytes)).toThrow(/1 bodies and 1 loose/);
    expect(() => readReference(reading(1, 0, { closed: false }), bytes)).toThrow(/no closed solid/);
    expect(() => readReference(reading(1, 0, { volume_mm3: null }), bytes)).toThrow(/no closed solid/);
  });

  // Value: protects=the scorer reads BenchCAD's files as BenchCAD does: its voxel IoU, re-implemented, gives the records'
  // own `iou`; fails_when=a STEP read scales or moves a part, or the voxels depart from BenchCAD's; why_new=the plan's
  // cross-check of the scorer; seam=readReference and benchcadIou; no_claim=the other cases (`--bench` checks each it runs).
  for (const id of ["topup_knob_hex_socket", "t2med_dovetail_slide"]) describeScorer(id);
});
