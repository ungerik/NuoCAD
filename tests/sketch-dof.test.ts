// Milestone 1's second "done when" clause (porting guide §16): degrees of freedom and redundancy reported. The eight
// sketch-focused oracle sketches (tests/oracle/<case>/recipe.json), built by the recipe translator and read back with
// sketch.inspect as an agent reads it (agent-call.ts): fully constrained as drawn, one degree of freedom or more with
// a dimension left out, and a constraint added twice named redundant. sketch.inspect is package 5's unit (#23).

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { PilotCadOps, type Meta } from "../src/ops/cadops.js";
import { agentCall } from "./agent-call.js";
import { runScript, toScript, type Step } from "./oracle/translate.js";
import { kernel, solver } from "./support.js";

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "oracle");
const CASES = ["19-l-bracket-constrained", "20-slot-constrained", "25-sketch-triangle", "26-sketch-belt", "27-sketch-trapezoid", "64-sketch-tangent-arc-chain", "65-sketch-gear-tooth", "66-sketch-linkage"];

/** What sketch.inspect reports about the solve (package 5's SketchInspected; the rest of it is not read here). */
interface Report {
  readonly status: string;
  readonly dof: number | null;
  readonly fully_constrained: boolean;
  readonly redundant: readonly string[];
  readonly failing: readonly string[];
}

let n = 0;
const meta = (ops: PilotCadOps, intent: string): Meta => ({ intent, expected_revision: ops.getState().revision, operationId: `dof-${++n}` });

/** A case's sketch, left open (its steps up to sketch.finish), with `edit` applied to those steps first. */
function openSketch(name: string, edit: (steps: Step[]) => Step[] = (s) => s): { ops: PilotCadOps; sketch: string } {
  const script = toScript(JSON.parse(fs.readFileSync(path.join(DIR, name, "recipe.json"), "utf8")));
  const steps = edit(script.slice(0, script.findIndex((s) => s.command === "sketch.finish")));
  const ops = new PilotCadOps(kernel, solver);
  const sketch = runScript(ops, steps)[0]!.feature;
  return { ops, sketch };
}

function inspect(ops: PilotCadOps, sketch: string): Report {
  const r = agentCall(ops, "sketch.inspect", { sketch }, meta(ops, "inspect"));
  if (!r.ok) throw new Error(`${r.error.code}: ${r.error.what}`);
  return r.value as Report;
}

const ready = new PilotCadOps(kernel, solver).listCommands().some((c) => c.id === "sketch.inspect");
const run = ready ? it : it.skip;
const waits = ready ? "" : ": waits for sketch.inspect, package 5 (#23)";

describe("degrees of freedom and redundancy, reported on the oracle sketches", () => {
  // Value: protects=the solver report an agent reads says what the oracle cases' geometry already shows: every recipe
  // sketch is fully constrained, with nothing redundant or failing; fails_when=sketch.inspect miscounts DOF on arcs,
  // circles, construction or symmetry (a case whose totals pass while its report says it can move), or names a needed
  // constraint redundant; why_new=the milestone's second clause; seam=the solver; no_claim=per-entity flags.
  run(`each recipe sketch reads fully constrained${waits}`, () => {
    for (const name of CASES) {
      const { ops, sketch } = openSketch(name);
      expect(inspect(ops, sketch), name).toMatchObject({ status: "solved", dof: 0, fully_constrained: true, redundant: [], failing: [] });
    }
  });

  // Value: protects=a dimension left out shows as freedom; fails_when=the report reads 0 from the drawn positions instead
  // of the constraints; why_new=the case above only shows 0; seam=the solver; no_claim=the exact count per case.
  run(`one dimension left out leaves freedom${waits}`, () => {
    for (const name of CASES) {
      const { ops, sketch } = openSketch(name, (s) => {
        const last = s.map((x) => x.command).lastIndexOf("sketch.dimension");
        return s.filter((_, i) => i !== last);
      });
      const r = inspect(ops, sketch);
      expect(r.status, name).toBe("solved");
      expect(r.dof, name).toBeGreaterThan(0);
      expect(r.fully_constrained, name).toBe(false);
    }
  });

  // Value: protects=a constraint the sketch holds without is named redundant, and the sketch still reads fully
  // constrained; fails_when=redundancy is not reported, or a redundant constraint makes the solve fail;
  // why_new=the milestone's second clause; seam=the solver; no_claim=which of the two equal constraints is named.
  run(`a constraint added twice is named redundant${waits}`, () => {
    const { ops, sketch } = openSketch("19-l-bracket-constrained");
    const again = ops.execute("sketch.constraint.horizontal_vertical", { line: "l1", mode: "horizontal" }, meta(ops, "l1 level again"));
    if (!again.ok) throw new Error(again.error.what);
    const r = inspect(ops, sketch);
    expect(r).toMatchObject({ status: "solved", dof: 0, failing: [] });
    expect(r.redundant.length).toBeGreaterThan(0);
  });
});
