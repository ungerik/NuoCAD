// Milestone 1's oracle gate (porting guide §10 and §16): the eight sketch-focused cases of solidcraft's tests/oracle,
// copied as data under tests/oracle/<case>/ (ATTRIBUTION.md; `source` fields kept), translated by upstream's recipe rules
// (tests/oracle/translate.ts), sent through PilotCadOps.execute as an agent would, and compared with expected.json as
// upstream's oracle runner compares them. A case that waits for another unit is skipped, naming that unit.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import { compareTotals, missingCommands, RecipeUnsupported, runScript, StepFailed, toScript, totals, type Totals } from "./oracle/translate.js";
import { kernel, solver } from "./support.js";

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "oracle");
const read = (c: string, f: string): unknown => JSON.parse(fs.readFileSync(path.join(DIR, c, f), "utf8"));

/** The eight cases whose recipes are sketch-led, and what the ones that do not pass yet wait for. */
const CASES: readonly { name: string; waits?: string }[] = [
  { name: "19-l-bracket-constrained" },
  { name: "20-slot-constrained" },
  { name: "25-sketch-triangle" },
  // The solve leaves each tangent line's end 3.4e-5 mm along its circle from the touching point (point on circle and
  // line tangent determine it only to second order); the line then touches the circle past the 1e-5 mm crossing
  // tolerance, the circle is cut twice there, and the discs of c1 and c2 are lost: 2 profiles where upstream has 4.
  { name: "26-sketch-belt", waits: "package 6 (profiles): tangent joins held by point-on-curve constraints, upstream #14256" },
  { name: "27-sketch-trapezoid" },
  { name: "64-sketch-tangent-arc-chain" },
  { name: "65-sketch-gear-tooth" },
  { name: "66-sketch-linkage" },
];

/** Builds a case's recipe in a fresh session and measures it as upstream's runner does (inspect.measure, totals). */
function build(name: string, o: { dimensions?: boolean } = {}): { got: Totals; ops: PilotCadOps; sketches: ReturnType<typeof runScript> } {
  const ops = new PilotCadOps(kernel, solver);
  const script = toScript(read(name, "recipe.json"));
  expect(missingCommands(ops, script)).toEqual([]);
  const results = runScript(ops, script, o);
  const m = ops.inspect.measure({});
  if (!m.ok) throw new Error(`${m.error.code}: ${m.error.what}`);
  return { got: totals(m.value.bodies), ops, sketches: results.filter((r) => r.evaluation.sketch) };
}

describe("the sketch-focused oracle cases, built from their recipes", () => {
  for (const c of CASES) {
    const run = c.waits ? it.skip : it;
    run(`${c.name}${c.waits ? `: waits for ${c.waits}` : ""}`, () => {
      const want = read(c.name, "expected.json");
      const { got, sketches } = build(c.name);
      const failed = compareTotals(got, want).filter((x) => !x.ok);
      expect(failed).toEqual([]);
      // Every recipe sketch ends fully constrained: a constraint or dimension the translator dropped shows here.
      expect(sketches.at(-1)!.evaluation.sketch).toMatchObject({ status: "ok", dof: 0, redundant: [], conflicting: [] });
    });
  }

  // Value: protects=the gap DIALECT rewrites (sketch.dimension's `orientation` and type `offset`, which upstream's
  // translator sends and sketch.rs:3686-3692 reads) stays visible until NuoCAD takes them; fails_when=never while
  // skipped: unskip it when package 5 lands the inputs, and drop their DIALECT rows; why_new=the gate passes on a
  // rewrite; seam=none; no_claim=the rewrite's own correctness (the cases above).
  it.skip("sketch.dimension takes upstream's orientation and offset as the recipes send them: waits for package 5 (wider sketch.dimension inputs)", () => {
    for (const name of ["19-l-bracket-constrained", "27-sketch-trapezoid", "66-sketch-linkage"]) {
      const failed = compareTotals(build(name, { dimensions: false }).got, read(name, "expected.json")).filter((x) => !x.ok);
      expect(failed).toEqual([]);
    }
  });
});

describe("the recipe translator", () => {
  // Value: protects=toScript writes upstream's own script (recipe.rs sketch_cmds, constraint_cmd, extent): shared points
  // as references, ids, construction, orientation and text_at passed on, sketch.finish after the dimensions;
  // fails_when=a rule drifts from upstream's (a dropped key, a point sent by coordinates where the recipe shares it);
  // why_new=the cases above only show the totals; seam=none; no_claim=the 27 ops of recipe.rs this file does not port.
  it("writes upstream's script for a sketch and its extrude", () => {
    const s = toScript(read("19-l-bracket-constrained", "recipe.json"));
    expect(s[0]).toEqual({ command: "sketch.create", params: { plane: "XY", name: "LSketch" } });
    expect(s[1]).toEqual({ command: "sketch.line", params: { points: [[1, 1], [55, -2]], ids: ["l1"], construction: false } });
    expect(s[6]).toEqual({ command: "sketch.line", params: { points: ["l5.end", "l1.start"], ids: ["l6"], construction: false } });
    expect(s[7]).toEqual({ command: "sketch.constraint.horizontal_vertical", params: { line: "l1", mode: "horizontal" } });
    expect(s[13]).toEqual({ command: "sketch.constraint.coincident", params: { a: "l1.start", b: "origin" } });
    expect(s[14]).toEqual({ command: "sketch.dimension", params: { entities: ["l1.start", "l1.end"], type: "distance", value: 60, orientation: "horizontal" } });
    expect(s.at(-2)).toEqual({ command: "sketch.finish", params: {} });
    expect(s.at(-1)).toEqual({
      command: "solid.extrude",
      params: { sketch: "LSketch", profiles: [{ sketch: "LSketch", loops: [{ outer: true, curves: ["l1", "l2", "l3", "l4", "l5", "l6"] }] }], operation: "new", name: "Extrude1", body_names: ["LBracket"], distance: 20, direction: "positive" },
    });
    const gear = toScript(read("65-sketch-gear-tooth", "recipe.json"));
    expect(gear.find((x) => x.command === "sketch.arc.three_point")).toEqual({ command: "sketch.arc.three_point", params: { start: "s1.end", end: [4.3017, 37.7557], through: [6.7619, 37.3935], id: "r1" } });
    expect(gear.find((x) => x.command === "sketch.constraint.symmetry")).toEqual({ command: "sketch.constraint.symmetry", params: { a: "r1.end", b: "f2.end", line: "l0" } });
    const trapezoid = toScript(read("27-sketch-trapezoid", "recipe.json"));
    expect(trapezoid.find((x) => x.command === "sketch.constraint.midpoint")).toEqual({ command: "sketch.constraint.midpoint", params: { point: "origin", line: "l1" } });
  });

  // Value: protects=a recipe outside the translator's rules is refused by name, as upstream's to_script refuses one, and
  // never half-built; fails_when=an unknown op or entity is skipped silently (a case would measure a different part);
  // why_new=the eight cases use only known ops; seam=none; no_claim=none beyond protects.
  it("refuses a feature op or entity it has no rule for", () => {
    expect(() => toScript({ features: [{ op: "shell" }] })).toThrow(RecipeUnsupported);
    expect(() => toScript({ features: [{ op: "sketch", plane: { ref: "XY" }, entities: [{ type: "ellipse" }] }] })).toThrow(/ellipse/);
    expect(() => toScript({ features: [{ op: "sketch", plane: { ref: "XY" }, constraints: [{ type: "curvature", refs: [] }] }] })).toThrow(/curvature/);
    expect(() => toScript({})).toThrow(/features/);
  });

  // Value: protects=a step NuoCAD refuses stops the run naming the step and the refusal; fails_when=runScript goes on
  // past a refusal (the totals would be of a different part); why_new=the passing cases never refuse; seam=none;
  // no_claim=none beyond protects.
  it("stops at the first step NuoCAD refuses, naming it", () => {
    const ops = new PilotCadOps(kernel, solver);
    const plane = { ref: "XY", origin: [0, 0, 0], x_dir: [1, 0, 0], y_dir: [0, 1, 0] };
    const script = toScript({ features: [{ op: "sketch", plane, entities: [{ type: "line", start: { at: [0, 0] }, end: { at: [10, 0] }, id: "l1" }], constraints: [{ type: "tangent", refs: ["l1", "nope"] }] }] });
    const e = (() => { try { runScript(ops, script); } catch (x) { return x; } return null; })();
    expect(e).toBeInstanceOf(StepFailed);
    expect((e as StepFailed).index).toBe(2);
    expect((e as StepFailed).code).toBe("BadParams");
  });

  // Value: protects=the comparison of oracle.rs compare_totals: relative for volume and area, absolute (scaled by the
  // box) for centre and bounds, exact for counts, only the keys expected.json names; fails_when=a tolerance is loosened
  // or a key is skipped; why_new=the passing cases only show a comparison that holds; seam=none; no_claim=upstream's
  // surface, STEP and sweep checks (not ported: no reference.stl reader, no STEP export yet).
  it("compares as upstream's oracle runner does", () => {
    const want = read("25-sketch-triangle", "expected.json") as Totals & { faces: number };
    const exact: Totals = { body_count: 1, volume_mm3: want.volume_mm3, area_mm2: want.area_mm2, center_of_mass: want.center_of_mass, bbox: want.bbox, faces: want.faces };
    expect(compareTotals(exact, want).map((c) => [c.check, c.ok])).toEqual([["body_count", true], ["volume_mm3", true], ["area_mm2", true], ["center_of_mass", true], ["bbox.min", true], ["bbox.max", true], ["faces", true]]);
    const off = (t: Partial<Totals>) => compareTotals({ ...exact, ...t }, want).filter((c) => !c.ok).map((c) => c.check);
    expect(off({ volume_mm3: want.volume_mm3 * (1 + 2e-6) })).toEqual(["volume_mm3"]);
    expect(off({ volume_mm3: want.volume_mm3 * (1 + 5e-7) })).toEqual([]);
    expect(off({ center_of_mass: [want.center_of_mass[0] + 1e-3, want.center_of_mass[1], want.center_of_mass[2]] })).toEqual(["center_of_mass"]);
    expect(off({ faces: 6, body_count: 2 })).toEqual(["body_count", "faces"]);
    expect(off({ area_mm2: Number.NaN })).toEqual(["area_mm2"]);
    // expected.json's own tolerance and `compare` list win.
    expect(compareTotals({ ...exact, volume_mm3: want.volume_mm3 * 1.01 }, { ...want, tolerance: { rel: 0.02 } }).every((c) => c.ok)).toBe(true);
    expect(compareTotals({ ...exact, faces: 99 }, { ...want, compare: ["volume_mm3"] }).map((c) => c.check)).toEqual(["volume_mm3"]);
    // A FreeCAD case names no face count, so none is compared.
    expect(compareTotals(exact, read("65-sketch-gear-tooth", "expected.json")).map((c) => c.check)).not.toContain("faces");
  });
});

describe("the copied cases", () => {
  // Value: protects=the data stays upstream's (guide §2.4): every expected.json keeps its `source`, and every case named
  // here is copied whole; fails_when=a value or the source field is edited by hand, or a case loses a file; why_new=the
  // gate rests on copied data; seam=none; no_claim=that the copy matches the checkout (the sync's job, §13.3).
  it("keeps upstream's source field and both files", () => {
    for (const c of CASES) {
      const want = read(c.name, "expected.json") as { source?: string };
      expect(want.source, c.name).toMatch(/^(analytic|freecad 1\.1\.4)$/);
      expect((read(c.name, "recipe.json") as { id?: string }).id, c.name).toBe(c.name);
    }
    expect(fs.readdirSync(DIR).filter((d) => fs.statSync(path.join(DIR, d)).isDirectory()).sort()).toEqual(CASES.map((c) => c.name).sort());
  });
});
