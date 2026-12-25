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
  { name: "26-sketch-belt" }, // two circles and their tangent lines: needs the tangent joins of package 6 (#22)
  { name: "27-sketch-trapezoid" },
  { name: "64-sketch-tangent-arc-chain" },
  { name: "65-sketch-gear-tooth" },
  { name: "66-sketch-linkage" },
];

/** The cases whose recipes join, cut or combine bodies, or extrude past a plain distance (03 Through All, 05 a taper);
 *  54, half a filleted bracket mirrored and joined to itself (solid.mirror `combine`);
 *  85 and 86, the workshop plate whose values are parameters (step P1). */
const BOOLEAN_CASES: readonly string[] = ["03-box-through-hole", "05-taper-extrude", "13-combine-join", "18-hole-features", "22-split-body", "54-mirror-body-fillets", "57-hole-pattern-sketch-points", "85-plate-width-100", "86-plate-first-bore-12"];

/** Builds a case's recipe in a fresh session and measures it as upstream's runner does (inspect.measure, totals). */
function build(name: string): { got: Totals; ops: PilotCadOps; sketches: ReturnType<typeof runScript> } {
  const ops = new PilotCadOps(kernel, solver);
  const script = toScript(read(name, "recipe.json"));
  expect(missingCommands(ops, script)).toEqual([]);
  const results = runScript(ops, script);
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

  // Value: protects=sketch.dimension's `orientation` and type `offset` reach NuoCAD as upstream's translator sends them
  // (sketch.rs:3686-3692 reads them; no DIALECT rewrite since 2026-11-22), and the cases that send them build and measure
  // to upstream's totals; fails_when=a rewrite comes back, or NuoCAD measures them another way; why_new=the gate passed
  // on a rewrite until NuoCAD took the two inputs; seam=PilotCadOps.execute and sketchops dimensionType; no_claim=the
  // other DIALECT rows.
  it("sketch.dimension takes upstream's orientation and offset as the recipes send them", () => {
    const sent = new Set<string>();
    for (const name of ["19-l-bracket-constrained", "27-sketch-trapezoid", "66-sketch-linkage"]) {
      for (const s of toScript(read(name, "recipe.json"))) {
        if (s.command !== "sketch.dimension") continue;
        if (s.params["orientation"] !== undefined) sent.add(`orientation ${String(s.params["orientation"])}`);
        if (s.params["type"] === "offset") sent.add("type offset");
      }
      const { got, sketches } = build(name);
      expect(compareTotals(got, read(name, "expected.json")).filter((x) => !x.ok)).toEqual([]);
      expect(sketches.at(-1)!.evaluation.sketch).toMatchObject({ status: "ok", dof: 0 });
    }
    expect([...sent].sort()).toEqual(["orientation aligned", "orientation horizontal", "orientation vertical", "type offset"]);
  });
});

describe("the boolean oracle cases, built from their recipes", () => {
  // Value: protects=solid.combine join and a cut extrude reach upstream's analytic totals through the recipes upstream's
  // translator writes (recipe.rs combine and extrude with operation): one body, its volume, area, centre of mass, box and
  // face count; fails_when=a boolean keeps a tool body, cuts the wrong body, or the kernel's fuse leaves split faces
  // (SimplifyResult not run: the face count moves); why_new=the sketch cases build new bodies only; seam=PilotCadOps.execute,
  // replay's combine and applyTool, GeometryKernel.boolean; no_claim=14/15/61 (revolve), 43 (a cut that splits a body:
  // NuoCAD keeps the pieces as one body), 32 (fillet picks by point).
  for (const name of BOOLEAN_CASES) {
    it(name, () => {
      const { got } = build(name);
      expect(compareTotals(got, read(name, "expected.json")).filter((x) => !x.ok)).toEqual([]);
    });
  }
});

/** The cases that chamfer: a box's top edges, a chamfered box whose top is rounded, and the workshop plate's rounded top
 *  chamfered whole from one picked edge (step 3 of docs/plans/2026-11-14-workshop-plate-slice.md). */
const CHAMFER_CASES: readonly string[] = ["08-chamfer", "34-chamfer-then-fillet", "95-plate-rounded-top-chamfer"];

describe("the chamfer oracle cases, built from their recipes", () => {
  for (const name of CHAMFER_CASES) {
    it(name, () => {
      const { got } = build(name);
      expect(compareTotals(got, read(name, "expected.json")).filter((x) => !x.ok)).toEqual([]);
    });
  }
});

/** The cases that shell: a box open at the top, one with its corners rounded inside and out after the shell, an L whose
 *  inner corner stays sharp, a plate with a boss opened from below, a box open on two sides, and an electronics enclosure
 *  (rounded corners, then the shell, then bosses and a rib on its floor). */
const SHELL_CASES: readonly string[] = ["09-shell", "30-fillet-after-shell", "44-shell-l-bracket", "45-shell-boss-plate", "46-shell-two-open-faces", "59-enclosure-base"];

describe("the shell oracle cases, built from their recipes", () => {
  for (const name of SHELL_CASES) {
    it(name, () => {
      const { got } = build(name);
      expect(compareTotals(got, read(name, "expected.json")).filter((x) => !x.ok)).toEqual([]);
    });
  }
});

describe("the workshop plate's parameter edits (step P1's acceptance)", () => {
  // Value: protects=the acceptance of step P1 (docs/plans/2026-11-18-extensions-mesh-assemblies.md decisions, workshop
  // plate cases 85 and 86): the plate built at its starting values, then ONE parameters.change, measures as the case
  // built at its end values does; fails_when=a step freezes the number it landed with, the change misses a dimension, the
  // extrude or a hole, or a hole loses its place; why_new=upstream's oracle builds only the end state; seam=PilotCadOps
  // and the recipe translator; no_claim=deleting a bore (the workshop plan's case 87, not ported).
  for (const [name, param, from, to] of [["85-plate-width-100", "width", "80 mm", "100 mm"], ["86-plate-first-bore-12", "bore1_d", "10 mm", "12 mm"]] as const) {
    it(`${name}: ${param} ${from} → ${to} as one edit`, () => {
      const ops = new PilotCadOps(kernel, solver);
      const script = toScript(read(name, "recipe.json")).map((s) => (s.command === "parameters.change" && s.params["name"] === param ? { ...s, params: { ...s.params, expression: from } } : s));
      runScript(ops, script);
      const before = ops.getState().revision;
      const changed = ops.execute("parameters.change", { name: param, expression: to }, { intent: `${param} to ${to}`, expected_revision: before, operationId: `accept-${name}` });
      if (!changed.ok) throw new Error(`${changed.error.code}: ${changed.error.what}`);
      expect(ops.getState().revision).toBe(before + 1);
      const m = ops.inspect.measure({});
      if (!m.ok) throw new Error(`${m.error.code}: ${m.error.what}`);
      expect(compareTotals(totals(m.value.bodies), read(name, "expected.json")).filter((x) => !x.ok)).toEqual([]);
    });
  }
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
    expect(() => toScript({ features: [{ op: "draft" }] })).toThrow(RecipeUnsupported);
    expect(() => toScript({ features: [{ op: "sketch", plane: { ref: "XY" }, entities: [{ type: "ellipse" }] }] })).toThrow(/ellipse/);
    expect(() => toScript({ features: [{ op: "sketch", plane: { ref: "XY" }, constraints: [{ type: "curvature", refs: [] }] }] })).toThrow(/curvature/);
    expect(() => toScript({})).toThrow(/features/);
  });

  // Value: protects=recipe.rs's rules for what no oracle case draws: parameters, a frame that is no origin plane, the
  // `arc` entity's two forms, `point`, construction, a curve-first coincident, `fix`, a dimension's `entities` and
  // `text_at`; fails_when=a rule drifts from upstream's (a plane named that is not that plane, an arc form swapped, a
  // shared point sent by coordinates); why_new=the eight cases use XY, lines, circles and the two arc_* forms only;
  // seam=none; no_claim=that NuoCAD takes these steps (the run below sends the point and the arc).
  it("writes upstream's script for the entities, planes and parameters the cases do not use", () => {
    const sketch = (plane: unknown, more: Record<string, unknown> = {}) => toScript({ features: [{ op: "sketch", plane, ...more }] });
    const XZ = { x_dir: [1, 0, 0], y_dir: [0, 0, -1] };
    // An origin plane by name (any case, an omitted origin is the origin); any other frame as the frame.
    expect(sketch({ ref: "xz", ...XZ })[0]!.params["plane"]).toBe("XZ");
    expect(sketch({ ref: "XY", origin: [0, 0, 5], x_dir: [1, 0, 0], y_dir: [0, 1, 0] })[0]!.params["plane"]).toEqual({ origin: [0, 0, 5], x_dir: [1, 0, 0], y_dir: [0, 1, 0] });
    expect(sketch({ ref: "XZ", x_dir: [1, 0, 0], y_dir: [0, 0, 1] })[0]!.params["plane"]).toEqual({ origin: [0, 0, 0], x_dir: [1, 0, 0], y_dir: [0, 0, 1] });
    const s = sketch({ ref: "XY" }, {
      entities: [
        { type: "arc", id: "a1", center: { at: [0, 0] }, start: { at: [5, 0] }, end: { ref: "l1.end" } },
        { type: "arc", id: "a2", start: { at: [0, 0] }, end: { at: [4, 0] }, through: { ref: "pt" } },
        { type: "arc", id: "a3", start: { at: [0, 0] }, end: { at: [4, 0] }, mid: { at: [2, 1] } },
        { type: "point", id: "pt", at: [3, 4] },
        { type: "point", id: "pu", ref: "l1.start" },
        { type: "circle", id: "c1", center: { at: [9, 9] }, radius: 2, construction: true },
      ],
      constraints: [{ type: "point_on_curve", refs: ["c1", "pt"] }, { type: "fix", refs: ["pt"] }],
      dimensions: [{ entities: ["c1"], type: "radius", value: 2, text_at: [1, 2] }],
    });
    expect(s.slice(1)).toEqual([
      { command: "sketch.arc.center_point", params: { center: [0, 0], start: [5, 0], end: "l1.end", id: "a1" } },
      { command: "sketch.arc.three_point", params: { start: [0, 0], end: [4, 0], through: "pt", id: "a2" } },
      { command: "sketch.arc.three_point", params: { start: [0, 0], end: [4, 0], through: [2, 1], id: "a3" } },
      { command: "sketch.point", params: { point: [3, 4], id: "pt" } },
      { command: "sketch.point", params: { point: "l1.start", id: "pu" } },
      { command: "sketch.circle.center", params: { center: [9, 9], radius: 2, id: "c1", construction: true } },
      { command: "sketch.constraint.coincident", params: { a: "pt", b: "c1" } },
      { command: "sketch.constraint.fix", params: { entity: "pt", fixed: true } },
      { command: "sketch.dimension", params: { entities: ["c1"], type: "radius", value: 2, text_at: [1, 2] } },
      { command: "sketch.finish", params: {} },
    ]);
    expect(() => sketch({ ref: "XY" }, { entities: [{ id: "x" }] })).toThrow(/without type/);
    // Parameters come first, an expression or a value, in mm unless the recipe says otherwise.
    const p = toScript({ parameters: [{ name: "w", value: 20 }, { name: "h", expression: "w / 2", unit: "in" }], features: [] });
    expect(p).toEqual([
      { command: "parameters.change", params: { name: "w", expression: 20, unit: "mm" } },
      { command: "parameters.change", params: { name: "h", expression: "w / 2", unit: "in" } },
    ]);
  });

  // Value: protects=recipe.rs extent and profiles_of for the extents no case uses: symmetric (full length or doubled),
  // two_sides, through_all, taper, a single `profile`, no profile (all); fails_when=a branch drifts (a symmetric half
  // length not doubled, side2 read before side2_opposite) or a thin extrude is translated instead of refused;
  // why_new=every case extrudes a distance, positive; seam=none; no_claim=that NuoCAD builds these (milestone 2).
  it("writes upstream's extent keys for every extent type", () => {
    const extrude = (f: Record<string, unknown>) => toScript({ features: [{ op: "extrude", sketch: "S", ...f }] })[0]!.params;
    const base = { sketch: "S", profiles: "all", operation: "new", name: null, body_names: [] };
    expect(extrude({ distance: 7 })).toEqual({ ...base, distance: 7, direction: "positive" });
    expect(extrude({ extent: { type: "symmetric", distance: 10, is_full_length: true } })).toEqual({ ...base, direction: "symmetric", distance: 10 });
    expect(extrude({ extent: { type: "symmetric", distance: 10 } })).toMatchObject({ direction: "symmetric", distance: "(10) * 2" });
    expect(extrude({ extent: { type: "symmetric", distance: "w + 1" } })).toMatchObject({ distance: "(w + 1) * 2" });
    expect(extrude({ extent: { type: "two_sides", side1: 3, side2_opposite: 4, side2: 9 } })).toEqual({ ...base, distance: 3, distance2: 4 });
    expect(extrude({ extent: { type: "two_sides", side1: 3, side2: 9 } })).toMatchObject({ distance: 3, distance2: 9 });
    expect(extrude({ extent: { type: "through_all" } })).toEqual({ ...base, through_all: true, direction: "positive" });
    expect(extrude({ extent: { type: "through_all", direction: "negative" } })).toMatchObject({ through_all: true, direction: "negative" });
    expect(extrude({ extent: { distance: 2, taper_deg: 5 } })).toMatchObject({ distance: 2, taper: 5 });
    const profile = { sketch: "S2", loops: [] };
    expect(extrude({ profile })).toMatchObject({ sketch: "S2", profiles: [profile] });
    expect(() => extrude({ distance: 1, thin: { thickness: 1 } })).toThrow(RecipeUnsupported);
  });

  // Value: protects=a second side and a taper reach NuoCAD as upstream's translator writes them (recipe.rs extent:
  // `distance2` from side2, `taper` from taper_deg), with no rewrite: two sides of 2 and 3 mm build the plain 5 mm prism
  // moved down 3, and a 3° taper outward grows the 5 mm prism; fails_when=adapt drops or rewrites the input (the case
  // would measure a different part), or the second side goes the wrong way; why_new=these inputs were refused before the
  // extent package; seam=PilotCadOps.execute and extent.ts extrudeSpan; no_claim=the tapered volume's value (oracle 05
  // checks one against upstream's analytic total).
  it("sends a second side and a taper as upstream's script does, and NuoCAD builds them", () => {
    const recipe = read("25-sketch-triangle", "recipe.json") as { features: Record<string, unknown>[] };
    const run = (change: Record<string, unknown>) => {
      const ops = new PilotCadOps(kernel, solver);
      runScript(ops, toScript({ ...recipe, features: [recipe.features[0], { ...recipe.features[1], ...change }] }));
      return ops.getState().bodies[0]!.measures;
    };
    const plain = run({ extent: { type: "distance", distance: 5 } });
    const two = run({ extent: { type: "two_sides", side1: 2, side2: 3 } });
    expect(Math.abs(two.volume_mm3! - plain.volume_mm3!)).toBeLessThanOrEqual(1e-6 * plain.volume_mm3!);
    expect(two.bbox.min[2]).toBeCloseTo(-3, 9);
    expect(two.bbox.max[2]).toBeCloseTo(2, 9);
    const tapered = run({ extent: { type: "distance", distance: 5, taper_deg: 3 } });
    expect(tapered.volume_mm3!).toBeGreaterThan(plain.volume_mm3!);
    expect(tapered.bbox.max[2]).toBeCloseTo(5, 9);
  });

  // Value: protects=a recipe's point id names the point NuoCAD mints for sketch.point (created.points, not curves), so a
  // later constraint on it reaches that point; and NuoCAD takes the `arc` entity's centre form as translated;
  // fails_when=runScript maps a point command's ids from its curves (the constraint is refused as unresolved or lands
  // on another point); why_new=no case draws a point or an `arc`; seam=none; no_claim=other point snaps (mid:, on:).
  it("names a recipe's point by the point NuoCAD mints, and sends the arc entity as NuoCAD takes it", () => {
    const ops = new PilotCadOps(kernel, solver);
    const results = runScript(ops, toScript({
      features: [{
        op: "sketch", plane: { ref: "XY", x_dir: [1, 0, 0], y_dir: [0, 1, 0] },
        entities: [
          { type: "line", id: "l1", start: { at: [0, 0] }, end: { at: [10, 0] } },
          { type: "arc", id: "a1", center: { at: [20, 0] }, start: { at: [25, 0] }, end: { at: [20, 5] } },
          { type: "point", id: "pt", at: [5, 3] },
        ],
        constraints: [{ type: "coincident", refs: ["pt", "l1.end"] }],
      }],
    }));
    const [, line, arc, point, coincident] = results;
    expect(arc!.created?.curves).toHaveLength(1);
    expect(point!.created?.points).toHaveLength(1);
    // The point is free (2 DOF) until the coincident pins it to the line's end: the solve loses exactly those two.
    expect(coincident!.evaluation.sketch!.dof).toBe(point!.evaluation.sketch!.dof! - 2);
    expect(line!.created?.points).not.toContain(point!.created!.points[0]);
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
    const all = [...CASES.map((c) => c.name), ...BOOLEAN_CASES, ...CHAMFER_CASES, ...SHELL_CASES];
    for (const name of all) {
      const want = read(name, "expected.json") as { source?: string };
      expect(want.source, name).toMatch(/^(analytic|freecad 1\.1\.4)$/);
      expect((read(name, "recipe.json") as { id?: string }).id, name).toBe(name);
    }
    expect(fs.readdirSync(DIR).filter((d) => fs.statSync(path.join(DIR, d)).isDirectory()).sort()).toEqual(all.sort());
  });
});
